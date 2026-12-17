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
 * alignment), or `max + 1` as soon as it is surely above `max`.
 */
export function editDistance(a: string, b: string, max: number): number {
  const x = Array.from(a);
  const y = Array.from(b);
  if (Math.abs(x.length - y.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= y.length; j++) {
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && x[i - 1] === y[j - 2] && x[i - 2] === y[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[y.length];
}

const commonPrefix = (a: string[], b: string[]) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
};

/**
 * Two character names that look like one name written twice: the same without diacritics (PETR × PETŘ),
 * or a typo of 1 character (2 for names of 8+ characters). Not: names differing only in digits
 * (POLICISTA 1 × 2) or only at the end (PETR × PETRA, STRÁŽNÝ × STRÁŽNÁ – usually two people).
 */
export function similarNames(a: string, b: string): boolean {
  if (a === b) return false;
  const fa = fold(a);
  const fb = fold(b);
  if (fa === fb) return true;
  if (fa.replace(/\d+/g, '#') === fb.replace(/\d+/g, '#')) return false;
  const x = Array.from(fa);
  const y = Array.from(fb);
  const n = Math.min(x.length, y.length);
  if (n < 4) return false;
  // Differs only in the last character (or one is the other + a letter) – not two swapped last letters.
  const swapped = x.length === y.length && x.length >= 2 && x[x.length - 1] === y[y.length - 2] && x[x.length - 2] === y[y.length - 1];
  if (!swapped && commonPrefix(x, y) >= Math.max(x.length, y.length) - 1) return false;
  return editDistance(fa, fb, n >= 8 ? 2 : 1) <= (n >= 8 ? 2 : 1);
}

/**
 * Two locations that look like one place written twice: the same without diacritics, or the same stem
 * with a different ending of up to 2 characters (KUCHYŇ × KUCHYNĚ). Not: a different word after a space
 * (DŮM A × DŮM B) or only digits (POKOJ 1 × POKOJ 2).
 */
export function similarPlaces(a: string, b: string): boolean {
  if (a === b) return false;
  const fa = fold(a);
  const fb = fold(b);
  if (fa === fb) return true;
  if (fa.replace(/\d+/g, '#') === fb.replace(/\d+/g, '#')) return false;
  const x = Array.from(fa);
  const y = Array.from(fb);
  if (Math.min(x.length, y.length) < 5) return false;
  const p = commonPrefix(x, y);
  if (p < Math.max(x.length, y.length) - 2) return false;
  // The stem must not end at a word boundary: the differing part is an ending, not another word.
  return /\p{L}/u.test(x[p - 1] ?? '') && !/\s/.test(x[p] ?? '') && !/\s/.test(y[p] ?? '');
}

interface Seen {
  name: string;
  count: number;
  first: string;
  where: string;
}

/** Names that one Bible entity (name + aliases) covers are never reported as similar. */
function sameEntity(p: Project, kind: 'character' | 'location', a: string, b: string): boolean {
  const ka = characterName(a);
  const kb = characterName(b);
  return p.bible.entities.some((e) => {
    if (e.kind !== kind) return false;
    const keys = entityKeys(e);
    return keys.has(ka) && keys.has(kb);
  });
}

function pairs(p: Project, kind: 'character' | 'location', seen: Map<string, Seen>, out: Finding[]) {
  const list = [...seen.values()];
  const like = kind === 'character' ? similarNames : similarPlaces;
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const [a, b] = [list[i], list[j]];
      if (!like(a.name, b.name) || sameEntity(p, kind, a.name, b.name)) continue;
      // Jump to the rarer spelling – more likely the typo.
      const [more, less] = a.count >= b.count ? [a, b] : [b, a];
      const k: CheckKind = kind === 'character' ? 'similar-character' : 'similar-location';
      const what = kind === 'character' ? 'Postava' : 'Místo';
      out.push({
        id: `${k}:${h36([a.name, b.name].sort().join('\n'))}`,
        kind: k,
        severity: severityOf(k),
        blockId: less.first,
        where: less.where,
        text: `${what} ${iso(less.name)} (${less.count}×) a ${iso(more.name)} (${more.count}×) – překlep, nebo ${kind === 'character' ? 'dvě postavy' : 'dvě místa'}?`,
      });
    }
  }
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

  const closeScene = () => {
    if (sceneHead && !sceneHasContent) add('empty-scene', sceneHead, where, 'Scéna nemá žádný obsah.');
  };

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    const prev = blocks[i - 1];
    if (b.type === 'scene') {
      closeScene();
      const label = labels.get(b.id) ?? '';
      where = `Scéna ${label}`;
      sceneHead = b;
      sceneHasContent = false;
      const text = stripInvisible(b.text).trim();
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
      const name = characterName(b.text);
      if (!name) continue; // an empty cue being typed
      note(names, name, b.id, where);
      let j = i + 1;
      while (j < blocks.length && blocks[j].type === 'parenthetical') j++;
      if (!(j < blocks.length && blocks[j].type === 'dialogue')) add('cue-no-dialogue', b, where, `Postava ${iso(name)} nemá repliku.`);
    } else if ((b.type === 'dialogue' || b.type === 'parenthetical') && !blank(b)) {
      // In a dialogue: after a named cue, or after another part of the dialogue (reported once, at its start).
      const inDialogue = prev && ((prev.type === 'character' && !!characterName(prev.text)) || prev.type === 'parenthetical' || prev.type === 'dialogue');
      if (!inDialogue) add('dialogue-no-cue', b, where, b.type === 'dialogue' ? 'Replika nemá jméno postavy.' : 'Poznámka v závorce je mimo dialog.');
    }
  }
  closeScene();

  const similarSkipped = names.size > NAME_CAP || places.size > NAME_CAP;
  if (!similarSkipped) {
    pairs(p, 'character', names, out);
    pairs(p, 'location', places, out);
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
  return { findings: out, similarSkipped };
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

/** Saves the hidden findings of a project (newest kept within the limits); false = not saved. */
export function saveIgnored(storage: StorageLike, proj: string, ids: Iterable<string>, now = Date.now()): boolean {
  const all = readAll(storage);
  const list = [...ids].filter((x) => x.length <= 200).slice(-IGNORED_PER_PROJECT);
  if (list.length) all[proj] = { t: now, ids: list };
  else delete all[proj];
  const keep = Object.entries(all)
    .sort((a, b) => b[1].t - a[1].t)
    .slice(0, IGNORED_PROJECTS);
  try {
    storage.setItem(IGNORED_KEY, JSON.stringify(Object.fromEntries(keep)));
    return true;
  } catch {
    return false; // storage full or blocked: the finding stays hidden until the panel is drawn again
  }
}
