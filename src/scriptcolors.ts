/**
 * Colours of the script (#278, D-147): scene headings coloured by rules (a part of the heading contains a
 * text) and, when „Zvýraznit postavy“ is on (a device preference), every character's dialogue tinted with
 * its colour. A character's colour is automatic (a fixed palette by its name) until set by hand; only
 * colours set by hand are stored (`Project.scriptColors`). Pure logic – the editor, the print and the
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

/** A stable colour for a key from the palette (FNV-1a; the same on every device and every run). */
export function autoColor(key: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return CHAR_PALETTE[h % CHAR_PALETTE.length];
}

/** A cue's key: matchKey in one Unicode form (NFC – „Š“ typed or pasted in parts is the same character). */
export const charKey = (cue: string): string => matchKey(cue).normalize('NFC');

/**
 * Character keys of cues: the cue without extensions (matchKey); a Bible character's alias goes to the
 * character's own key (its name, else its first alias) – one colour for „PETR“ and „PETŘÍK“.
 */
export function charKeys(bible: ProjectBible | undefined): (cue: string) => string {
  const to = new Map<string, string>();
  for (const e of bible?.entities ?? []) {
    if (e.kind !== 'character') continue;
    const keys = [e.name, ...e.aliases].map(charKey).filter(Boolean);
    const main = keys[0];
    if (!main) continue;
    for (const k of entityKeys(e)) if (!to.has(k.normalize('NFC'))) to.set(k.normalize('NFC'), main.normalize('NFC'));
  }
  return (cue) => {
    const k = charKey(cue);
    return to.get(k) ?? k;
  };
}

/** A character's colour: its own (set by hand), else the automatic one. */
export const charColor = (key: string, colors: ScriptColors | undefined): string => colors?.chars[key] ?? autoColor(key);

/**
 * The colour of every coloured block of the script (by id): a heading by the rules; with `characters` a
 * cue, its parentheticals and dialogue by the character's colour (a run of them ends at any other element).
 */
export function colorMap(blocks: readonly Block[], colors: ScriptColors | undefined, opts: { characters: boolean; bible?: ProjectBible }): Map<string, string> {
  const out = new Map<string, string>();
  const rules = prepare(colors?.rules ?? []);
  if (!rules.length && !opts.characters) return out;
  const keyOf = opts.characters ? charKeys(opts.bible) : null;
  let cur: string | undefined;
  for (const b of blocks) {
    if (b.type === 'scene') {
      cur = undefined;
      const c = firstMatch(b.text, rules);
      if (c) out.set(b.id, c);
    } else if (b.type === 'character') {
      const key = keyOf?.(b.text);
      cur = key ? charColor(key, colors) : undefined;
      if (cur) out.set(b.id, cur);
    } else if (b.type === 'parenthetical' || b.type === 'dialogue') {
      if (cur) out.set(b.id, cur);
    } else cur = undefined;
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

export function scriptCharacters(blocks: readonly Block[], colors: ScriptColors | undefined, bible?: ProjectBible): ScriptCharacter[] {
  const keyOf = charKeys(bible);
  const names = new Map<string, string>();
  for (const e of bible?.entities ?? []) {
    if (e.kind !== 'character') continue;
    const k = [e.name, ...e.aliases].map(charKey).find(Boolean);
    if (k && !names.has(k)) names.set(k, e.name.trim() || k);
  }
  const by = new Map<string, ScriptCharacter>();
  for (const b of blocks) {
    if (b.type !== 'character') continue;
    const key = keyOf(b.text);
    if (!key) continue;
    const c = by.get(key);
    if (c) c.cues++;
    else by.set(key, { key, name: names.get(key) ?? key, cues: 1, color: charColor(key, colors), own: !!colors?.chars[key] });
  }
  // A character with a colour of its own that no longer speaks stays listed (its colour can be reset).
  for (const [key, color] of Object.entries(colors?.chars ?? {})) if (!by.has(key)) by.set(key, { key, name: names.get(key) ?? key, cues: 0, color, own: true });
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
 * character's colour before and after ('' = automatic). A step changes only what it names (D-140).
 */
export type ColorStep = { kind: 'rule'; id: string; before: PlacedRule | null; after: PlacedRule | null } | { kind: 'char'; key: string; before: string; after: string };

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
  if (s.kind === 'char') return s.before === s.after;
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
    const from = dir === 'undo' ? step.after : step.before;
    const to = dir === 'undo' ? step.before : step.after;
    const cur = c.chars[step.key] ?? '';
    if (cur === to) return 'noop';
    if (!force && cur !== from) return 'skipped';
    if (to) c.chars[step.key] = to;
    else delete c.chars[step.key];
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

/** A character's colour set ('' = back to automatic): a step, or null when nothing changes or a limit is hit. */
export function charStep(colors: ScriptColors | undefined, key: string, color: string): ColorStep | null {
  const k = cleanCharKey(key);
  if (!k) return null;
  const before = colors?.chars[k] ?? '';
  // The automatic colour picked by hand is the automatic one: nothing stored.
  const c = cleanColor(color);
  const after = c && c !== autoColor(k) ? c : '';
  if (before === after) return null;
  if (after && !before && Object.keys(colors?.chars ?? {}).length >= CHAR_COLORS_MAX) return null;
  return { kind: 'char', key: k, before, after };
}
