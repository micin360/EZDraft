/**
 * Script check (#180, D-123) – pure logic: format mistakes and inconsistencies in the script, each with
 * the place to jump to. The format findings have a one-click fix (#241), applied by the caller as one
 * undoable step; nothing else in the project is changed. Findings hidden by the user are kept only on
 * this device (`aidraft.check.ignored`), keyed by an id that changes when the checked text changes.
 */
import { cleanPageLayout, ELEMENT_LABELS, uid, type Block, type Project } from './types';
import { characterName, isOmittedHeading, parseHeading, SCENE_RE, sceneLabels } from './scenes';
import { entityKeys } from './bible';
import { iso, stripInvisible } from './shorttext';
import { hash53 } from './conflicts';

export type CheckKind =
  | 'dup-number'
  | 'dup-heading'
  | 'cue-no-dialogue'
  | 'paren-no-dialogue'
  | 'dialogue-no-cue'
  | 'blank-line'
  | 'leading-space'
  | 'empty-scene'
  | 'heading-prefix'
  | 'similar-character'
  | 'similar-location'
  | 'heading-time'
  | 'bible-unused'
  | 'shot-no-scene';

export type Severity = 'error' | 'warn' | 'tip';

/**
 * Groups in the panel, in this order. `fix` = the label of the one-click fix (#241), only the format
 * checks have one.
 */
export const CHECKS: { kind: CheckKind; title: string; severity: Severity; hint?: string; fix?: string; fixHint?: string }[] = [
  { kind: 'dup-number', title: 'Opakované číslo scény', severity: 'error' },
  { kind: 'dup-heading', title: 'Duplicitní záhlaví scén', severity: 'warn', fix: 'Sloučit', fixHint: 'Smazat druhé záhlaví – obsah i vazby připojit k předchozí scéně' },
  { kind: 'cue-no-dialogue', title: 'Postava bez repliky', severity: 'warn', fix: 'Přidat repliku', fixHint: 'Vložit za jméno prázdnou repliku' },
  { kind: 'paren-no-dialogue', title: 'Poznámka v závorce mimo dialog', severity: 'warn', fix: 'Na akci', fixHint: 'Změnit poznámku na akci' },
  { kind: 'dialogue-no-cue', title: 'Replika bez postavy', severity: 'warn' },
  { kind: 'blank-line', title: 'Prázdné řádky navíc', severity: 'warn', hint: 'Mezery mezi prvky dělá editor sám.', fix: 'Smazat', fixHint: 'Smazat prázdný řádek' },
  { kind: 'leading-space', title: 'Úvodní mezery', severity: 'warn', fix: 'Odstranit mezery', fixHint: 'Odstranit mezery na začátku řádků' },
  { kind: 'empty-scene', title: 'Prázdná scéna', severity: 'warn' },
  { kind: 'heading-prefix', title: 'Záhlaví bez INT./EXT.', severity: 'warn' },
  { kind: 'similar-character', title: 'Podobná jména postav', severity: 'warn', hint: 'Jde-li o jednu postavu, opravte jméno, nebo přidejte druhý zápis jako přezdívku postavy v Bibli.' },
  { kind: 'similar-location', title: 'Různé zápisy místa', severity: 'warn', hint: 'Jde-li o jedno místo, sjednoťte záhlaví, nebo přidejte druhý zápis jako přezdívku lokace v Bibli.' },
  { kind: 'heading-time', title: 'Záhlaví bez denní doby', severity: 'tip' },
  { kind: 'bible-unused', title: 'Postava z Bible bez repliky', severity: 'tip' },
  { kind: 'shot-no-scene', title: 'Záběr před první scénou', severity: 'tip', hint: 'Záběr patří do scény – před ním chybí záhlaví scény.', fix: 'Na akci', fixHint: 'Změnit záběr na akci' },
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
/** Empty – also a parenthetical of only its brackets, as the editor takes it (`()`). */
const blank = (b: Block) => {
  // An image paragraph is content, its caption or not (#359, D-177).
  if (b.type === 'image') return false;
  const t = stripInvisible(b.text).trim();
  return !t || (b.type === 'parenthetical' && /^\(\s*\)$/.test(t));
};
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

/** White space (not a line break) at the start of a line. */
const LEAD = /^[^\S\n]+/;
const blankLine = (l: string) => !stripInvisible(l).trim();
/** A heading compared with another: case, spacing and invisible characters aside. */
const headingKey = (t: string) => stripInvisible(t).trim().replace(/\s+/g, ' ').normalize('NFC').toLocaleUpperCase('cs');

/** Lines of a non-empty element that start with white space before their text. */
export function hasLeadingSpace(text: string): boolean {
  return text.split('\n').some((l) => LEAD.test(l) && !blankLine(l));
}

/** Empty lines (Shift+Enter) inside a non-empty element. */
export function innerBlankLines(text: string): number {
  const ls = text.split('\n');
  return ls.length > 1 ? ls.filter(blankLine).length : 0;
}

const snippet = (t: string) => {
  const l = t.split('\n').find((x) => !blankLine(x))?.trim() ?? '';
  const a = Array.from(l);
  return a.length > 40 ? a.slice(0, 40).join('') + '…' : l;
};

/**
 * `caretBlockId`: the element with the caret (the script focused) – an empty one is being written, not
 * an extra line yet: reported once the caret leaves it (#245).
 */
export function checkScript(p: Project, opts: { caretBlockId?: string | null } = {}): CheckResult {
  // Working notes (#341, D-165) are not part of the script: the check reads it as if they weren't there.
  const blocks = p.blocks.filter((b) => b.type !== 'note');
  const out: Finding[] = [];
  const mk = (kind: CheckKind, b: Block, where: string, text: string): Finding =>
    ({ id: `${kind}:${b.id}:${h36(b.type + '\n' + b.text)}`, kind, severity: severityOf(kind), blockId: b.id, where, text });
  const add = (kind: CheckKind, b: Block, where: string, text: string) => out.push(mk(kind, b, where, text));

  // A stage play (#356, D-178): its scenes are „1. OBRAZ“, „DRUHÉ DĚJSTVÍ“ – no INT./EXT., no time of day.
  const stage = !!cleanPageLayout(p.pageLayout)?.format;
  const labels = sceneLabels(blocks, p.sceneLock);
  const names = new Map<string, Seen>();
  const places = new Map<string, Seen>();
  const byLabel = new Map<string, Block>();
  let where = '';
  let sceneHead: Block | null = null;
  let sceneHasContent = false;
  /** Inside a dialogue (after a named cue, or after a reported line without one). */
  let inDialogue = false;
  /** Right after a named cue and its parentheticals: an empty reply there is the one being written. */
  let afterCue = false;
  /** Empty elements of the scene: extra lines – unless the whole scene is empty (its own finding). */
  let blanks: Finding[] = [];
  /** The previous heading and whether only empty elements followed it (a heading repeated at once). */
  let prevKey = '';
  let onlyBlankSince = false;
  /** An empty script has no extra lines (a new project's first empty element). */
  const anyText = blocks.some((b) => !blank(b));
  /** A scene heading came already (a shot before the first one is a tip, #297). */
  let seenScene = false;

  const textChecks = (b: Block) => {
    const label = ELEMENT_LABELS[b.type];
    const n = innerBlankLines(b.text);
    if (n) add('blank-line', b, where, `${label} obsahuje ${n === 1 ? 'prázdný řádek' : `prázdné řádky (${n})`}: ${iso(snippet(b.text))}`);
    if (hasLeadingSpace(b.text)) add('leading-space', b, where, `${label} začíná mezerou: ${iso(snippet(b.text))}`);
  };

  const closeScene = () => {
    if (sceneHead && !sceneHasContent) add('empty-scene', sceneHead, where, 'Scéna nemá žádný obsah.');
    else if (anyText) out.push(...blanks);
    blanks = [];
  };

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === 'scene') {
      seenScene = true;
      closeScene();
      inDialogue = false;
      afterCue = false;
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
      // An omitted scene (#355, D-173): OMITTED without content is the standard – nothing to report.
      if (isOmittedHeading(b)) {
        sceneHasContent = true;
        prevKey = '';
        continue;
      }
      const key = headingKey(b.text);
      if (key && prevKey === key && onlyBlankSince) add('dup-heading', b, where, `Záhlaví ${iso(text)} se opakuje hned po předchozí scéně.`);
      prevKey = key;
      onlyBlankSince = true;
      if (!text) {
        add('heading-prefix', b, where, 'Záhlaví scény je prázdné.');
        continue;
      }
      textChecks(b);
      if (!stage && !SCENE_RE.test(text)) add('heading-prefix', b, where, `Záhlaví ${iso(text)} nezačíná INT., EXT. ani jinou předponou.`);
      const h = parseHeading(text);
      if (!stage && !h.time && !GAME_RE.test(text)) add('heading-time', b, where, `Záhlaví ${iso(text)} nemá denní dobu (např. „– DEN“).`);
      if (h.location) note(places, h.location, b.id, where);
      continue;
    }
    if (b.type === 'act') {
      // An act break (#297, D-153) ends the scene before it: it is no content of that scene.
      closeScene();
      sceneHead = null;
      inDialogue = false;
      afterCue = false;
      prevKey = '';
      if (!blank(b)) textChecks(b);
      else if (b.id !== opts.caretBlockId) blanks.push(mk('blank-line', b, where, `Prázdný řádek (${ELEMENT_LABELS[b.type]}).`));
      continue;
    }
    if (b.type === 'shot' && !seenScene && !blank(b)) add('shot-no-scene', b, where, `Záběr ${iso(snippet(b.text))} je před první scénou.`);
    if (blank(b)) {
      if (!(b.type === 'dialogue' && afterCue) && b.id !== opts.caretBlockId) blanks.push(mk('blank-line', b, where, `Prázdný řádek (${ELEMENT_LABELS[b.type]}).`));
    } else {
      sceneHasContent = true;
      onlyBlankSince = false;
      textChecks(b);
    }
    if (b.type === 'character') {
      // NFC: "PETŘ" typed with a combining caron is the same name (never two lines that look the same).
      const name = characterName(b.text).normalize('NFC');
      inDialogue = !!name;
      afterCue = !!name;
      if (!name) continue; // an empty cue being typed
      note(names, name, b.id, where);
      let j = i + 1;
      while (j < blocks.length && blocks[j].type === 'parenthetical') j++;
      if (!(j < blocks.length && blocks[j].type === 'dialogue')) add('cue-no-dialogue', b, where, `Postava ${iso(name)} nemá repliku.`);
    } else if (b.type === 'dialogue' || b.type === 'parenthetical') {
      // In a dialogue: after a named cue and its parts (also empty ones). A reply without one: reported once,
      // at its start; a parenthetical outside a dialogue each (#241: its own fix).
      if (!inDialogue && !blank(b)) {
        if (b.type === 'parenthetical') add('paren-no-dialogue', b, where, `Poznámka v závorce ${iso(snippet(b.text))} je mimo dialog.`);
        else {
          add('dialogue-no-cue', b, where, 'Replika nemá jméno postavy.');
          inDialogue = true;
        }
      }
      if (b.type === 'dialogue') afterCue = false;
    } else {
      inDialogue = false;
      afterCue = false;
    }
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

// ------------------------------------------------------------------ one-click fixes (#241)

export interface FixResult {
  blocks: Block[];
  /**
   * Element to put the caret in, at its end (#290): the new reply, or the element fixed in place; none when
   * the element is deleted (blank line, merged heading).
   */
  focus?: string;
  /** A repeated heading merged: the scene gone (`from`, its heading's id) and the one it joined (`to`). */
  merged?: { from: string; to: string };
}

/** Whether a finding has a one-click fix. */
export const fixable = (f: Finding) => !!f.blockId && !!CHECKS.find((c) => c.kind === f.kind)?.fix;

/**
 * The script with one finding fixed (a new array, the other elements untouched), or null when there is
 * nothing to fix any more (the script changed meanwhile – the finding is stale). Never leaves an empty
 * script. Applied as one undoable step by the caller.
 */
export function fixFinding(blocks: Block[], f: Finding): FixResult | null {
  const i = blocks.findIndex((b) => b.id === f.blockId);
  if (i < 0) return null;
  const b = blocks[i];
  const put = (nb: Block) => blocks.map((x, k) => (k === i ? nb : x));
  switch (f.kind) {
    case 'blank-line': {
      if (blank(b)) {
        if (b.type === 'scene' || blocks.length < 2) return null;
        return { blocks: blocks.filter((_, k) => k !== i) };
      }
      if (!innerBlankLines(b.text)) return null;
      return { blocks: put({ ...b, text: b.text.split('\n').filter((l) => !blankLine(l)).join('\n') }), focus: b.id };
    }
    case 'leading-space': {
      if (blank(b) || !hasLeadingSpace(b.text)) return null;
      return { blocks: put({ ...b, text: b.text.replace(/^[^\S\n]+/gm, '') }), focus: b.id };
    }
    case 'cue-no-dialogue': {
      if (b.type !== 'character') return null;
      let j = i + 1;
      // Working notes (D-165) are passed over, as the check does.
      while (j < blocks.length && (blocks[j].type === 'parenthetical' || blocks[j].type === 'note')) j++;
      if (j < blocks.length && blocks[j].type === 'dialogue') return null;
      const reply: Block = { id: uid(), type: 'dialogue', text: '' };
      return { blocks: [...blocks.slice(0, j), reply, ...blocks.slice(j)], focus: reply.id };
    }
    case 'paren-no-dialogue': {
      if (b.type !== 'parenthetical') return null;
      // As the editor changes the type (Ctrl+2): the brackets around the whole text go.
      const m = /^\s*\(([\s\S]*)\)\s*$/.exec(b.text);
      return { blocks: put({ ...b, type: 'action', text: m ? m[1].trim() : b.text }), focus: b.id };
    }
    case 'shot-no-scene': {
      if (b.type !== 'shot') return null;
      return { blocks: put({ ...b, type: 'action' }) };
    }
    case 'dup-heading': {
      if (b.type !== 'scene') return null;
      let h = i - 1;
      while (h >= 0 && blocks[h].type !== 'scene' && (blank(blocks[h]) || blocks[h].type === 'note')) h--;
      const first = blocks[h];
      if (!first || first.type !== 'scene' || !headingKey(b.text) || headingKey(first.text) !== headingKey(b.text)) return null;
      // The second heading and the empty elements between go; its content joins the first scene. Its
      // synopsis is kept (added to the first's), its plot line only where the first has none.
      const synopsis = [first.synopsis, b.synopsis].filter(Boolean).join('\n');
      const merged: Block = { ...first, ...(synopsis ? { synopsis } : {}), ...(first.color || b.color ? { color: first.color || b.color } : {}) };
      // Working notes between them stay (D-165), under the first heading.
      const notes = blocks.slice(h + 1, i).filter((x) => x.type === 'note' && !blank(x));
      return { blocks: [...blocks.slice(0, h), merged, ...notes, ...blocks.slice(i + 1)], merged: { from: b.id, to: first.id } };
    }
    default:
      return null;
  }
}

/**
 * Fixes a finding of the project as it is now: only while the same finding is still reported (the same id
 * – the element's text unchanged – and its context too: a parenthetical that got a cue before it meanwhile
 * is in a dialogue, G4). Null = stale, nothing changes.
 */
export function applyFix(p: Project, f: Finding): FixResult | null {
  if (!fixable(f) || !checkScript(p).findings.some((x) => x.id === f.id)) return null;
  return fixFinding(p.blocks, f);
}

// ------------------------------------------------------------------ next / previous finding (#241)

/**
 * The finding to go to with F8 (`dir` 1) / Shift+F8 (-1): `list` in script order (only findings with a
 * place in the script), `pos` = index of a finding's element, `caret` = index of the caret's element,
 * `last` = the finding gone to last. From the last one while the caret is still on it, else from the caret;
 * round the end. Null = nothing to go to.
 */
export function stepFinding(list: { id: string; pos: number }[], caret: number, last: string | null, dir: 1 | -1): string | null {
  if (!list.length) return null;
  const at = last ? list.findIndex((x) => x.id === last) : -1;
  if (at >= 0 && list[at].pos === caret) return list[(at + dir + list.length) % list.length].id;
  if (dir > 0) return (list.find((x) => x.pos > caret) ?? list[0]).id;
  for (let k = list.length - 1; k >= 0; k--) if (list[k].pos < caret) return list[k].id;
  return list[list.length - 1].id;
}

/** Findings with a place in the script, in its order (a group's order on one element). */
export function scriptOrder(blocks: Block[], findings: Finding[]): { id: string; pos: number }[] {
  const pos = new Map(blocks.map((b, i) => [b.id, i]));
  const order = new Map(CHECKS.map((c, i) => [c.kind, i]));
  return findings
    .filter((f) => f.blockId && pos.has(f.blockId))
    .map((f) => ({ id: f.id, pos: pos.get(f.blockId!)!, k: order.get(f.kind)! }))
    .sort((a, b) => a.pos - b.pos || a.k - b.k)
    .map(({ id, pos }) => ({ id, pos }));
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
