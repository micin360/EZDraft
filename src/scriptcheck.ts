/**
 * Script check (#180, D-123) – pure logic: format mistakes and inconsistencies in the script, each with
 * the place to jump to. Nothing in the project is changed; findings hidden by the user are kept only on
 * this device (`aidraft.check.ignored`), keyed by an id that changes when the checked text changes.
 */
import type { Block, Project } from './types';
import { characterName, parseHeading, SCENE_RE, sceneLabels } from './scenes';
import { entityKeys } from './bible';
import { iso, stripInvisible } from './shorttext';
import { hash53 } from './conflicts';

export type CheckKind =
  | 'dup-number'
  | 'cue-no-dialogue'
  | 'dialogue-no-cue'
  | 'empty-scene'
  | 'heading-prefix'
  | 'similar-character'
  | 'similar-location'
  | 'heading-time'
  | 'bible-unused';

export type Severity = 'error' | 'warn' | 'tip';

/** Groups in the panel, in this order. */
export const CHECKS: { kind: CheckKind; title: string; severity: Severity; hint?: string }[] = [
  { kind: 'dup-number', title: 'Opakované číslo scény', severity: 'error' },
  { kind: 'cue-no-dialogue', title: 'Postava bez repliky', severity: 'warn' },
  { kind: 'dialogue-no-cue', title: 'Replika bez postavy', severity: 'warn' },
  { kind: 'empty-scene', title: 'Prázdná scéna', severity: 'warn' },
  { kind: 'heading-prefix', title: 'Záhlaví bez INT./EXT.', severity: 'warn' },
  { kind: 'similar-character', title: 'Podobná jména postav', severity: 'warn', hint: 'Jde-li o jednu postavu, opravte jméno, nebo přidejte druhý zápis jako přezdívku postavy v Bibli.' },
  { kind: 'similar-location', title: 'Různé zápisy místa', severity: 'warn', hint: 'Jde-li o jedno místo, sjednoťte záhlaví, nebo přidejte druhý zápis jako přezdívku lokace v Bibli.' },
  { kind: 'heading-time', title: 'Záhlaví bez denní doby', severity: 'tip' },
  { kind: 'bible-unused', title: 'Postava z Bible bez repliky', severity: 'tip' },
];

export interface Finding {
  /** Stable while the checked text stays the same (used to hide a finding). */
  id: string;
  kind: CheckKind;
  severity: Severity;
  /** Script element to jump to. */
  blockId?: string;
  /** Bible entity to open (bible-unused). */
  entityId?: string;
  /** "Scéna 12" – where it is, '' before the first scene / in the Bible. */
  where: string;
  /** What is wrong (names isolated, D-120). */
  text: string;
}

export interface CheckResult {
  findings: Finding[];
  /** Too many distinct names / locations: the similarity checks were skipped. */
  similarSkipped: boolean;
  /** Similar pairs over SIMILAR_MAX per kind, not listed. */
  similarMore: number;
}

/** Distinct names (or locations) above which the similarity checks are skipped (pairs grow quadratically). */
export const NAME_CAP = 1000;

const severityOf = (k: CheckKind) => CHECKS.find((c) => c.kind === k)!.severity;
const h36 = (s: string) => hash53(s.normalize('NFC')).toString(36);
const blank = (b: Block) => !stripInvisible(b.text).trim();
const GAME_RE = /^(?:GAMEPLAY|CINEMATIC)\b/i;

/** Without diacritics, upper case (PETŘ → PETR, KUCHYNĚ → KUCHYNE). */
export function fold(s: string): string {
  return s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleUpperCase('cs');
}

/**
 * Edit distance with swapped neighbours as one typo (insert, delete, substitute, transpose – optimal string
 * alignment), or `max + 1` as soon as it is surely above `max`. Only the band |i − j| ≤ max is computed
 * (O(n · max), long texts never freeze the panel – G4 security).
 */
export function editDistance(a: string, b: string, max: number): number {
  const x = Array.from(a);
  const y = Array.from(b);
  const n = x.length;
  const m = y.length;
  const BIG = max + 1;
  if (Math.abs(n - m) > max) return BIG;
  // Row i keeps only columns j = i − max … i + max, at index k = j − i + max.
  const W = 2 * max + 1;
  const at = (row: number[], k: number) => (k >= 0 && k < W ? row[k] : BIG);
  let prev2 = new Array<number>(W).fill(BIG);
  let prev = new Array<number>(W).fill(BIG);
  for (let j = 0; j <= Math.min(max, m); j++) prev[j + max] = j;
  for (let i = 1; i <= n; i++) {
    const cur = new Array<number>(W).fill(BIG);
    let best = BIG;
    for (let j = Math.max(0, i - max); j <= Math.min(m, i + max); j++) {
      const k = j - i + max;
      let v: number;
      if (j === 0) v = i;
      else {
        v = Math.min(at(prev, k + 1) + 1, at(cur, k - 1) + 1, at(prev, k) + (x[i - 1] === y[j - 1] ? 0 : 1));
        if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, at(prev2, k) + 1);
      }
      cur[k] = Math.min(v, BIG);
      if (cur[k] < best) best = cur[k];
    }
    if (best > max) return BIG;
    prev2 = prev;
    prev = cur;
  }
  return at(prev, m - n + max);
}

const commonPrefix = (a: string[], b: string[]) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

/** Longer names / locations are not compared (no real name is that long; keeps the check fast). */
export const SIM_LEN_MAX = 60;
/** Similar pairs reported per kind; the rest is summed up in a note. */
export const SIMILAR_MAX = 200;

/** Both already folded (fold()). */
function namesLike(fa: string, fb: string): boolean {
  if (fa === fb) return true;
  if (fa.replace(/\d+/g, '#') === fb.replace(/\d+/g, '#')) return false;
  const x = Array.from(fa);
  const y = Array.from(fb);
  const n = Math.min(x.length, y.length);
  if (n < 4) return false;
  // Differs only in the shorter name's last character and what follows: an ending, usually another person
  // (PETR × PETRA, STRÁŽNÝ × STRÁŽNÁ, POLICISTA × POLICISTKA, PRODAVAČ × PRODAVAČKA, POLICISTA × POLICISTA 2).
  if (commonPrefix(x, y) >= n - 1) return false;
  const max = n >= 8 ? 2 : 1;
  return editDistance(fa, fb, max) <= max;
}

/** Endings of one Czech word in other cases (KUCHYŇ × KUCHYNĚ × KUCHYNI, KAVÁRNA × KAVÁRNĚ). */
const ENDING = /^[AEIOUYM]{0,2}$/;

/** Both already folded (fold()). */
function placesLike(fa: string, fb: string): boolean {
  if (fa === fb) return true;
  if (fa.replace(/\d+/g, '#') === fb.replace(/\d+/g, '#')) return false;
  const x = Array.from(fa);
  const y = Array.from(fb);
  if (Math.min(x.length, y.length) < 5) return false;
  const p = commonPrefix(x, y);
  if (p < Math.max(x.length, y.length) - 2) return false;
  // The stem must not end at a word boundary, and what differs is a case ending (not ŠKOLA × ŠKOLKA,
  // SKLAD × SKLEP, DŮM A × DŮM B).
  if (!/\p{L}/u.test(x[p - 1] ?? '')) return false;
  return ENDING.test(x.slice(p).join('')) && ENDING.test(y.slice(p).join(''));
}

/**
 * Two character names that look like one name written twice: the same without diacritics (PETR × PETŘ),
 * or a typo of 1 character (2 for names of 8+ characters; swapped neighbours = 1). Not: names differing
 * only in digits or only in an ending (see namesLike).
 */
export function similarNames(a: string, b: string): boolean {
  return a !== b && namesLike(fold(a), fold(b));
}

/**
 * Two locations that look like one place written twice: the same without diacritics, or the same stem
 * with another case ending of up to 2 vowels / M (KUCHYŇ × KUCHYNĚ). Not: another word after a space,
 * only digits, another word with the same beginning (ŠKOLA × ŠKOLKA, SKLAD × SKLEP).
 */
export function similarPlaces(a: string, b: string): boolean {
  return a !== b && placesLike(fold(a), fold(b));
}

interface Seen {
  name: string;
  count: number;
  first: string;
  where: string;
}

/**
 * Similar pairs of one kind. Names one Bible entity covers (name + aliases) are never reported; at most
 * SIMILAR_MAX pairs (returns how many more there were).
 */
function pairs(p: Project, kind: 'character' | 'location', seen: Map<string, Seen>, out: Finding[]): number {
  const list = [...seen.values()].filter((s) => Array.from(s.name).length <= SIM_LEN_MAX);
  const folded = list.map((s) => fold(s.name));
  const like = kind === 'character' ? namesLike : placesLike;
  // Bible: name key → entities covering it.
  const owners = new Map<string, Set<string>>();
  for (const e of p.bible.entities) {
    if (e.kind !== kind) continue;
    for (const k of entityKeys(e)) {
      let set = owners.get(k);
      if (!set) owners.set(k, (set = new Set()));
      set.add(e.id);
    }
  }
  const keys = list.map((s) => owners.get(characterName(s.name)));
  const k: CheckKind = kind === 'character' ? 'similar-character' : 'similar-location';
  const what = kind === 'character' ? 'Postava' : 'Místo';
  let more = 0;
  let shown = 0;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      if (!like(folded[i], folded[j])) continue;
      const [ki, kj] = [keys[i], keys[j]];
      if (ki && kj && [...ki].some((id) => kj.has(id))) continue;
      if (shown >= SIMILAR_MAX) {
        more++;
        continue;
      }
      shown++;
      const [a, b] = [list[i], list[j]];
      // Jump to the rarer spelling – more likely the typo.
      const [often, rare] = a.count >= b.count ? [a, b] : [b, a];
      out.push({
        id: `${k}:${h36([a.name, b.name].sort().join('\n'))}`,
        kind: k,
        severity: severityOf(k),
        blockId: rare.first,
        where: rare.where,
        text: `${what} ${iso(rare.name)} (${rare.count}×) a ${iso(often.name)} (${often.count}×) – překlep, nebo ${kind === 'character' ? 'dvě postavy' : 'dvě místa'}?`,
      });
    }
  }
  return more;
}

function note(seen: Map<string, Seen>, name: string, blockId: string, where: string) {
  const s = seen.get(name);
  if (s) s.count++;
  else seen.set(name, { name, count: 1, first: blockId, where });
}

export function checkScript(p: Project): CheckResult {
  const blocks = p.blocks;
  const out: Finding[] = [];
  const add = (kind: CheckKind, b: Block, where: string, text: string) =>
    out.push({ id: `${kind}:${b.id}:${h36(b.type + '\n' + b.text)}`, kind, severity: severityOf(kind), blockId: b.id, where, text });

  const labels = sceneLabels(blocks, p.sceneLock);
  const names = new Map<string, Seen>();
  const places = new Map<string, Seen>();
  const byLabel = new Map<string, Block>();
  let where = '';
  let sceneHead: Block | null = null;
  let sceneHasContent = false;
  /** Inside a dialogue (after a named cue, or after a reported line without one). */
  let inDialogue = false;

  const closeScene = () => {
    if (sceneHead && !sceneHasContent) add('empty-scene', sceneHead, where, 'Scéna nemá žádný obsah.');
  };

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'scene') {
      closeScene();
      inDialogue = false;
      const label = labels.get(b.id) ?? '';
      where = `Scéna ${label}`;
      sceneHead = b;
      sceneHasContent = false;
      const text = stripInvisible(b.text).trim().normalize('NFC');
      if (p.sceneLock.locked) {
        const other = byLabel.get(label);
        if (other) {
          out.push({
            id: `dup-number:${b.id}:${h36(label)}`,
            kind: 'dup-number',
            severity: 'error',
            blockId: b.id,
            where,
            text: `Číslo scény ${iso(label)} už má jiná scéna – zamčená čísla se opakují.`,
          });
        } else byLabel.set(label, b);
      }
      if (!text) {
        add('heading-prefix', b, where, 'Záhlaví scény je prázdné.');
        continue;
      }
      if (!SCENE_RE.test(text)) add('heading-prefix', b, where, `Záhlaví ${iso(text)} nezačíná INT., EXT. ani jinou předponou.`);
      const h = parseHeading(text);
      if (!h.time && !GAME_RE.test(text)) add('heading-time', b, where, `Záhlaví ${iso(text)} nemá denní dobu (např. „– DEN“).`);
      if (h.location) note(places, h.location, b.id, where);
      continue;
    }
    if (!blank(b)) sceneHasContent = true;
    if (b.type === 'character') {
      // NFC: "PETŘ" typed with a combining caron is the same name (never two lines that look the same).
      const name = characterName(b.text).normalize('NFC');
      inDialogue = !!name;
      if (!name) continue; // an empty cue being typed
      note(names, name, b.id, where);
      let j = i + 1;
      while (j < blocks.length && blocks[j].type === 'parenthetical') j++;
      if (!(j < blocks.length && blocks[j].type === 'dialogue')) add('cue-no-dialogue', b, where, `Postava ${iso(name)} nemá repliku.`);
    } else if (b.type === 'dialogue' || b.type === 'parenthetical') {
      // In a dialogue: after a named cue and its parts (also empty ones). Without one: reported once, at its start.
      if (!inDialogue && !blank(b)) {
        add('dialogue-no-cue', b, where, b.type === 'dialogue' ? 'Replika nemá jméno postavy.' : 'Poznámka v závorce je mimo dialog.');
        inDialogue = true;
      }
    } else inDialogue = false;
  }
  closeScene();

  const similarSkipped = names.size > NAME_CAP || places.size > NAME_CAP;
  let similarMore = 0;
  if (!similarSkipped) {
    similarMore += pairs(p, 'character', names, out);
    similarMore += pairs(p, 'location', places, out);
  }

  // Bible characters without a single line – unless assigned to a scene on purpose (a silent role).
  const cueKeys = new Set(names.keys());
  for (const e of p.bible.entities) {
    if (e.kind !== 'character') continue;
    const keys = entityKeys(e);
    if (!keys.size || [...keys].some((k) => cueKeys.has(k))) continue;
    if (p.bible.links.some((l) => l.entityId === e.id)) continue;
    out.push({
      id: `bible-unused:${e.id}:${h36([...keys].join('\n'))}`,
      kind: 'bible-unused',
      severity: 'tip',
      entityId: e.id,
      where: 'Bible',
      text: `Postava ${iso(e.name || 'Bez jména')} je v Bibli, ale ve scénáři nemá repliku ani přiřazenou scénu.`,
    });
  }

  const order = new Map(CHECKS.map((c, i) => [c.kind, i]));
  const pos = new Map(blocks.map((b, i) => [b.id, i]));
  out.sort((a, b) => order.get(a.kind)! - order.get(b.kind)! || (pos.get(a.blockId ?? '') ?? 1e9) - (pos.get(b.blockId ?? '') ?? 1e9));
  return { findings: out, similarSkipped, similarMore };
}

// ------------------------------------------------------------------ hidden findings (this device only)

export const IGNORED_KEY = 'aidraft.check.ignored';
/** Hidden findings kept per project … */
export const IGNORED_PER_PROJECT = 2000;
/** … for this many projects (the least recently changed go first). */
export const IGNORED_PROJECTS = 50;

type IgnoredStore = Record<string, { t: number; ids: string[] }>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function readAll(storage: StorageLike): IgnoredStore {
  try {
    const raw: unknown = JSON.parse(storage.getItem(IGNORED_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: IgnoredStore = Object.create(null) as IgnoredStore;
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const e = v as { t?: unknown; ids?: unknown };
      if (!e || typeof e !== 'object' || !Array.isArray(e.ids)) continue;
      const ids = e.ids.filter((x): x is string => typeof x === 'string' && x.length <= 200).slice(-IGNORED_PER_PROJECT);
      out[k] = { t: typeof e.t === 'number' && Number.isFinite(e.t) ? e.t : 0, ids };
    }
    return out;
  } catch {
    return {};
  }
}

/** Ids of the findings hidden in a project on this device. */
export function loadIgnored(storage: StorageLike, proj: string): Set<string> {
  const all = readAll(storage);
  return new Set(Object.prototype.hasOwnProperty.call(all, proj) ? all[proj].ids : []);
}

/**
 * Key of a project's hidden findings: the signed-in account (`~` = none) and the project's place, so another
 * account on a shared computer never sees them (like device copies and versions, D-078).
 */
export function ignoredKey(account: string | null | undefined, proj: string): string {
  return `${account || '~'}|${proj}`;
}

/**
 * The project moved (Save As of an unsaved project, rename): the hidden findings of every account on this
 * device go with it, as versions do (D-121). One write – a full storage changes nothing; false = not moved.
 */
export function moveIgnored(storage: StorageLike, fromPlace: string, toPlace: string, now = Date.now()): boolean {
  if (fromPlace === toPlace) return true;
  const all = readAll(storage);
  let moved = false;
  for (const key of Object.keys(all)) {
    const bar = key.indexOf('|');
    if (bar < 0 || key.slice(bar + 1) !== fromPlace) continue;
    const to = key.slice(0, bar + 1) + toPlace;
    const ids = [...new Set([...(Object.prototype.hasOwnProperty.call(all, to) ? all[to].ids : []), ...all[key].ids])].slice(-IGNORED_PER_PROJECT);
    all[to] = { t: now, ids };
    delete all[key];
    moved = true;
  }
  if (!moved) return true;
  return writeAll(storage, all);
}

/** Saves the hidden findings of a project (newest kept within the limits); false = not saved. */
export function saveIgnored(storage: StorageLike, proj: string, ids: Iterable<string>, now = Date.now()): boolean {
  const all = readAll(storage);
  const list = [...ids].filter((x) => x.length <= 200).slice(-IGNORED_PER_PROJECT);
  if (list.length) all[proj] = { t: now, ids: list };
  else delete all[proj];
  return writeAll(storage, all);
}

/** Everything back to the storage, the least recently changed projects over the limit dropped. */
function writeAll(storage: StorageLike, all: IgnoredStore): boolean {
  const keep = Object.entries(all)
    .sort((a, b) => b[1].t - a[1].t)
    .slice(0, IGNORED_PROJECTS);
  try {
    storage.setItem(IGNORED_KEY, JSON.stringify(Object.fromEntries(keep)));
    return true;
  } catch {
    return false; // storage full or blocked: nothing changed there
  }
}
