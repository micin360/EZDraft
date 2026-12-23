/**
 * Colours of the script (#278, D-147): scene headings coloured by rules (a part of the heading contains a
 * text) and, when „Zvýraznit postavy“ is on (a device preference), every character's dialogue tinted with
 * its colour. A character's colour is automatic (a fixed palette; distinct while it lasts and stable –
 * charIndex) until set by hand; only colours set by hand are stored (`Project.scriptColors`; a Bible
 * character's under its entity id, so a rename keeps it). Pure logic – the editor, the print and the
 * dialogs (scriptcolorsview.ts) draw from `colorMap`.
 */
import { parseHeading } from './scenes';
import { entityKeys, matchKey } from './bible';
import {
  cleanCharKey,
  cleanColor,
  CHAR_COLORS_MAX,
  HEADING_RULE_TEXT_MAX,
  HEADING_RULES_MAX,
  colorsPartial,
  uid,
  type Block,
  type HeadingField,
  type HeadingRule,
  type Project,
  type ProjectBible,
  type ScriptColors,
} from './types';
import { cleanShortText } from './shorttext';

export const HEADING_FIELD_LABELS: Record<HeadingField, string> = {
  any: 'Kdekoli v záhlaví',
  prefix: 'INT/EXT',
  location: 'Místo',
  time: 'Denní doba',
};

/** Automatic colours of characters: distinct hues that stay readable as a light tint on the white page. */
export const CHAR_PALETTE = [
  '#e5484d',
  '#3e8ef7',
  '#46a758',
  '#f5a524',
  '#8e4ec6',
  '#12a594',
  '#d6409f',
  '#e5734d',
  '#3e63dd',
  '#30a46c',
  '#b18cf0',
  '#2ec4b6',
] as const;

/** A new rule's colour: the palette in turn. */
export const ruleColor = (n: number): string => CHAR_PALETTE[n % CHAR_PALETTE.length];

/** For matching: upper case, without diacritics and extra spaces („Kavárna“ = „KAVARNA“). */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** The part of a heading a rule looks at ('' for a part of a newer app this one doesn't know). */
export function headingPart(heading: string, field: HeadingRule['field']): string {
  if (field === 'any') return heading;
  const h = parseHeading(heading);
  return field === 'prefix' ? h.prefix : field === 'location' ? h.location : field === 'time' ? h.time : '';
}

/** Whether a rule matches a heading: its part contains the rule's text (an empty text matches nothing). */
export function ruleMatches(rule: Pick<HeadingRule, 'field' | 'text'>, heading: string): boolean {
  const t = fold(rule.text);
  return !!t && fold(headingPart(heading, rule.field)).includes(t);
}

/** Rules ready for many headings: their texts folded once (an empty one never matches). */
function prepare(rules: readonly HeadingRule[]): { field: HeadingRule['field']; t: string; color: string }[] {
  return rules.map((r) => ({ field: r.field, t: fold(r.text), color: r.color })).filter((r) => r.t);
}

function firstMatch(heading: string, rules: ReturnType<typeof prepare>): string | undefined {
  if (!rules.length) return undefined;
  const h = parseHeading(heading);
  const parts: Record<string, string> = { any: fold(heading), prefix: fold(h.prefix), location: fold(h.location), time: fold(h.time) };
  return rules.find((r) => (parts[r.field] ?? '').includes(r.t))?.color;
}

/** The colour of a heading: the first rule that matches; undefined = none. */
export function headingColor(heading: string, rules: readonly HeadingRule[]): string | undefined {
  return firstMatch(heading, prepare(rules));
}

/** FNV-1a of a string (the same on every device and every run). */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** A colour from the palette for a key alone (a character the script no longer has). */
export function autoColor(key: string): string {
  return CHAR_PALETTE[hash(key) % CHAR_PALETTE.length];
}

/** A cue's key: matchKey in one Unicode form (NFC – „Š“ typed or pasted in parts is the same character). */
export const charKey = (cue: string): string => matchKey(cue).normalize('NFC');

/**
 * The key of a Bible character: its entity id (lower case – never a cue's key, those are upper case), so its
 * colour stays when it is renamed in the Bible or gets an alias (#278).
 */
export const ENTITY_KEY = 'ent:';
const entityKey = (id: string): string => cleanCharKey(ENTITY_KEY + id);

/**
 * Character keys of cues: a Bible character's name or alias goes to the character's entity key (one colour
 * for „PETR“ and „PETŘÍK“, kept on renaming); any other cue is its own key (the cue without extensions).
 */
export function charKeys(bible: ProjectBible | undefined): (cue: string) => string {
  const to = new Map<string, string>();
  for (const e of bible?.entities ?? []) {
    if (e.kind !== 'character') continue;
    const main = entityKey(e.id) || [e.name, ...e.aliases].map(charKey).find(Boolean);
    if (!main) continue;
    for (const k of entityKeys(e)) if (!to.has(k.normalize('NFC'))) to.set(k.normalize('NFC'), main);
  }
  return (cue) => {
    const k = charKey(cue);
    return to.get(k) ?? k;
  };
}

/** The time a block was created, from its id (uid(): Date.now() in base 36 first); 0 = not known. */
function created(id: string): number {
  const m = /^[0-9a-z]{8}/.exec(id);
  const t = m ? parseInt(m[0], 36) : 0;
  // Between 2015 and 2100 – anything else is an id of another form.
  return t > 1.42e12 && t < 4.1e12 ? t : 0;
}

/** The characters of a script: how cues map to keys, the automatic colours, names and older keys. */
export interface CharIndex {
  keyOf: (cue: string) => string;
  /** Automatic colour of every character that speaks. */
  auto: Map<string, string>;
  /** The name shown for a Bible character's key. */
  names: Map<string, string>;
  /** A Bible character's names as keys – a colour set before it was in the Bible (or had the alias). */
  older: Map<string, string[]>;
}

/**
 * Automatic colours: no two characters share one while the palette lasts, and a colour never moves when
 * a character is added or renamed. Characters take colours in the order they came into the script (the
 * creation time of their earliest cue; then the place in the script); each wants a colour of its own (by
 * that cue's id) and gets the next free one when it is taken. A new character comes last, so it only takes
 * a free colour; a rename keeps the cues and so the colour.
 * The colours are taken by the names of the cues as written, before the Bible joins them (#510): a name that
 * becomes an alias of another character (or a character added to the Bible) keeps its place in the order,
 * so nobody after it moves; a Bible character has the colour of its earliest name.
 */
export function charIndex(blocks: readonly Block[], bible: ProjectBible | undefined): CharIndex {
  const keyOf = charKeys(bible);
  const names = new Map<string, string>();
  const older = new Map<string, string[]>();
  for (const e of bible?.entities ?? []) {
    if (e.kind !== 'character') continue;
    const first = [e.name, ...e.aliases].map(charKey).find(Boolean);
    if (!first) continue;
    const key = keyOf(first);
    if (!names.has(key)) names.set(key, e.name.trim() || first);
    if (key.startsWith(ENTITY_KEY)) older.set(key, [...entityKeys(e)].map((k) => k.normalize('NFC')).filter((k) => keyOf(k) === key));
  }
  // The earliest cue of every name as written (`charKey`), and the character (`keyOf`) it belongs to now.
  const firstCue = new Map<string, { t: number; pos: number; id: string; key: string }>();
  blocks.forEach((b, pos) => {
    if (b.type !== 'character') return;
    const key = keyOf(b.text);
    if (!key) return;
    const name = charKey(b.text) || key;
    const t = created(b.id);
    const was = firstCue.get(name);
    if (!was || t < was.t) firstCue.set(name, { t, pos, id: b.id, key });
  });
  const order = [...firstCue.values()].sort((a, b) => a.t - b.t || a.pos - b.pos);
  const auto = new Map<string, string>();
  const n = CHAR_PALETTE.length;
  let used = new Set<number>();
  for (const c of order) {
    if (used.size === n) used = new Set();
    let i = hash(c.id) % n;
    while (used.has(i)) i = (i + 1) % n;
    used.add(i);
    // A character of several names: the colour of the earliest (the order is by time, so the first one set).
    if (!auto.has(c.key)) auto.set(c.key, CHAR_PALETTE[i]);
  }
  return { keyOf, auto, names, older };
}

/** A character's colour set by hand: under its key, else (a Bible character) under one of its names. */
export function ownColor(key: string, colors: ScriptColors | undefined, ix?: CharIndex): string | undefined {
  const chars = colors?.chars;
  if (!chars) return undefined;
  if (chars[key]) return chars[key];
  for (const k of ix?.older.get(key) ?? []) if (chars[k]) return chars[k];
  return undefined;
}

/** A character's colour: its own (set by hand), else the automatic one. */
export const charColor = (key: string, colors: ScriptColors | undefined, ix?: CharIndex): string =>
  ownColor(key, colors, ix) ?? ix?.auto.get(key) ?? autoColor(key);

/**
 * The colour of every coloured block of the script (by id): a heading by the rules; with `characters` a
 * cue, its parentheticals and dialogue by the character's colour (a run of them ends at any other element).
 */
export function colorMap(blocks: readonly Block[], colors: ScriptColors | undefined, opts: { characters: boolean; bible?: ProjectBible }): Map<string, string> {
  const out = new Map<string, string>();
  const rules = prepare(colors?.rules ?? []);
  if (!rules.length && !opts.characters) return out;
  const ix = opts.characters ? charIndex(blocks, opts.bible) : null;
  const byKey = new Map<string, string>();
  let cur: string | undefined;
  for (const b of blocks) {
    if (b.type === 'scene') {
      cur = undefined;
      const c = firstMatch(b.text, rules);
      if (c) out.set(b.id, c);
    } else if (b.type === 'character') {
      const key = ix?.keyOf(b.text);
      cur = undefined;
      if (key && ix) {
        cur = byKey.get(key) ?? charColor(key, colors, ix);
        byKey.set(key, cur);
      }
      if (cur) out.set(b.id, cur);
    } else if (b.type === 'parenthetical' || b.type === 'dialogue') {
      if (cur) out.set(b.id, cur);
    } else if (b.type !== 'note') cur = undefined; // a speech goes on past a working note (D-165)
  }
  return out;
}

/** `#rrggbb` as rgba() with the alpha (the tint behind a heading or a dialogue). */
export function tint(hex: string, alpha: number): string {
  const c = cleanColor(hex) || '#9a9ca8';
  const n = parseInt(c.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Characters of the script for the colour dialog: key, the name shown, the number of cues, the colour. */
export interface ScriptCharacter {
  key: string;
  name: string;
  cues: number;
  color: string;
  /** Set by hand (stored), not automatic. */
  own: boolean;
}

/** The name of a removed Bible character whose colour is still stored. */
export const GONE_ENTITY = 'Postava odebraná z Bible';

export function scriptCharacters(blocks: readonly Block[], colors: ScriptColors | undefined, bible?: ProjectBible, ix = charIndex(blocks, bible)): ScriptCharacter[] {
  const by = new Map<string, ScriptCharacter>();
  const covered = new Set<string>();
  const add = (key: string, cues: number) => {
    const own = ownColor(key, colors, ix);
    by.set(key, { key, name: ix.names.get(key) ?? (key.startsWith(ENTITY_KEY) ? GONE_ENTITY : key), cues, color: own ?? ix.auto.get(key) ?? autoColor(key), own: !!own });
    covered.add(key);
    for (const k of ix.older.get(key) ?? []) covered.add(k);
  };
  for (const b of blocks) {
    if (b.type !== 'character') continue;
    const key = ix.keyOf(b.text);
    if (!key) continue;
    const c = by.get(key);
    if (c) c.cues++;
    else add(key, 1);
  }
  // A character with a colour of its own that no longer speaks stays listed (its colour can be reset); a
  // name's colour that now belongs to a Bible character is that character's.
  for (const key of Object.keys(colors?.chars ?? {})) {
    if (covered.has(key)) continue;
    const to = ix.keyOf(key);
    if (to !== key && (ix.older.get(to) ?? []).includes(key)) add(to, 0);
    else add(key, 0);
  }
  return [...by.values()].sort((a, b) => a.name.localeCompare(b.name, 'cs'));
}

// ------------------------------------------------------------------ edits (the caller records the history)

/** A rule and its place in the list. */
export interface PlacedRule {
  rule: HeadingRule;
  i: number;
}

/**
 * A step of Zpět / Znovu: one rule before and after (null = not there; its place in the list), or one
 * character's colour before and after ('' = automatic) – with `drop`, the colours under a Bible character's
 * names (set before it was in the Bible) that the step removes. A step changes only what it names (D-140).
 */
export type ColorStep =
  | { kind: 'rule'; id: string; before: PlacedRule | null; after: PlacedRule | null }
  | { kind: 'char'; key: string; before: string; after: string; drop?: Record<string, string> };

/** The project's colours, made known when they were unknown (an older app's file – D-147). */
export function ensureColors(p: Project): ScriptColors {
  if (!p.scriptColors) {
    p.scriptColors = { rules: [], chars: {} };
    colorsPartial.add(p);
  }
  return p.scriptColors;
}

const sameRule = (a: HeadingRule | undefined, b: HeadingRule | undefined) => !!a && !!b && a.field === b.field && a.text === b.text && a.color === b.color;

/** Whether a step changes nothing (e.g. a colour picked back while its picker was open). */
export function emptyStep(s: ColorStep): boolean {
  if (s.kind === 'char') return s.before === s.after && !Object.keys(s.drop ?? {}).length;
  if (!s.before || !s.after) return !s.before && !s.after;
  return sameRule(s.before.rule, s.after.rule) && s.before.i === s.after.i;
}

/**
 * Puts a step's side onto the project. 'applied' = changed; 'noop' = already so; 'skipped' = what it names
 * was changed meanwhile (a collaborator – D-140: never overwritten, the step is used up and it is said).
 * `force`: set it whatever is there (a colour picked again while its picker is open – the same step).
 */
export function applyColorStep(p: Project, step: ColorStep, dir: 'undo' | 'redo', force = false): 'applied' | 'noop' | 'skipped' {
  const c = ensureColors(p);
  if (step.kind === 'char') {
    // A side: the key's colour and, before the step, the dropped names' colours (after it, none of them).
    const drop = Object.entries(step.drop ?? {});
    const is = (key: string, names: boolean) => (c.chars[step.key] ?? '') === key && drop.every(([k, v]) => (c.chars[k] ?? '') === (names ? v : ''));
    const [from, fromNames, to, toNames] = dir === 'undo' ? [step.after, false, step.before, true] : [step.before, true, step.after, false];
    if (is(to, toNames)) return 'noop';
    if (!force && !is(from, fromNames)) return 'skipped';
    if (to) c.chars[step.key] = to;
    else delete c.chars[step.key];
    for (const [k, v] of drop) {
      if (toNames) c.chars[k] = v;
      else delete c.chars[k];
    }
    return 'applied';
  }
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const at = c.rules.findIndex((r) => r.id === step.id);
  const cur = at < 0 ? undefined : c.rules[at];
  // Already so: the rule as wanted (where it is wanted, as far as the list allows), or gone.
  const rest = c.rules.filter((r) => r.id !== step.id);
  if (to ? sameRule(cur, to.rule) && at === Math.min(to.i, rest.length) : !cur) return 'noop';
  if (!force && (from ? !sameRule(cur, from.rule) : !!cur)) return 'skipped';
  if (to) rest.splice(Math.min(to.i, rest.length), 0, { ...to.rule, id: step.id });
  c.rules = rest;
  return 'applied';
}

/** A new rule (the text cleaned like a stored one). */
export function newRule(field: HeadingField, text: string, color: string): HeadingRule {
  return { id: 'r' + uid(), field, text: cleanShortText(text, HEADING_RULE_TEXT_MAX), color: cleanColor(color) || CHAR_PALETTE[0] };
}

/** A rule added / changed / removed / moved: a step, or null when nothing changes or a limit is hit. */
export function rulesStep(rules: readonly HeadingRule[], change: { add: HeadingRule } | { set: string; patch: Partial<Omit<HeadingRule, 'id'>> } | { remove: string } | { move: string; by: -1 | 1 }): ColorStep | null {
  if ('add' in change) {
    if (rules.length >= HEADING_RULES_MAX || rules.some((r) => r.id === change.add.id)) return null;
    return { kind: 'rule', id: change.add.id, before: null, after: { rule: { ...change.add }, i: rules.length } };
  }
  const id = 'set' in change ? change.set : 'remove' in change ? change.remove : change.move;
  const i = rules.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const r = rules[i];
  const before = { rule: { ...r }, i };
  if ('remove' in change) return { kind: 'rule', id, before, after: null };
  if ('move' in change) {
    const j = i + change.by;
    if (j < 0 || j >= rules.length) return null;
    return { kind: 'rule', id, before, after: { rule: { ...r }, i: j } };
  }
  const next = { ...r };
  const { field, text, color } = change.patch;
  if (field !== undefined) next.field = field;
  if (text !== undefined) next.text = cleanShortText(text, HEADING_RULE_TEXT_MAX);
  if (color !== undefined && cleanColor(color)) next.color = cleanColor(color);
  return sameRule(r, next) ? null : { kind: 'rule', id, before, after: { rule: next, i } };
}

/**
 * A character's colour set ('' = back to automatic): a step, or null when nothing changes or a limit is hit.
 * A Bible character's colour still stored under one of its names moves to its own key (`drop`).
 */
export function charStep(colors: ScriptColors | undefined, key: string, color: string, ix?: CharIndex): ColorStep | null {
  const k = cleanCharKey(key);
  if (!k) return null;
  const chars = colors?.chars ?? {};
  const before = chars[k] ?? '';
  const drop: Record<string, string> = {};
  for (const n of ix?.older.get(k) ?? []) if (n !== k && chars[n]) drop[n] = chars[n];
  // The automatic colour picked by hand is the automatic one: nothing stored.
  const c = cleanColor(color);
  const after = c && c !== (ix?.auto.get(k) ?? autoColor(k)) ? c : '';
  const dropped = Object.keys(drop).length;
  if (before === after && !dropped) return null;
  if (after && !before && Object.keys(chars).length - dropped >= CHAR_COLORS_MAX) return null;
  return dropped ? { kind: 'char', key: k, before, after, drop } : { kind: 'char', key: k, before, after };
}
