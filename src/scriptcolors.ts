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

/** The part of a heading a rule looks at. */
export function headingPart(heading: string, field: HeadingField): string {
  if (field === 'any') return heading;
  const h = parseHeading(heading);
  return field === 'prefix' ? h.prefix : field === 'location' ? h.location : h.time;
}

/** Whether a rule matches a heading: its part contains the rule's text (an empty text matches nothing). */
export function ruleMatches(rule: Pick<HeadingRule, 'field' | 'text'>, heading: string): boolean {
  const t = fold(rule.text);
  return !!t && fold(headingPart(heading, rule.field)).includes(t);
}

/** The colour of a heading: the first rule that matches; undefined = none. */
export function headingColor(heading: string, rules: readonly HeadingRule[]): string | undefined {
  return rules.find((r) => ruleMatches(r, heading))?.color;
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

/**
 * Character keys of cues: the cue without extensions (matchKey); a Bible character's alias goes to the
 * character's own key (its name, else its first alias) – one colour for „PETR“ and „PETŘÍK“.
 */
export function charKeys(bible: ProjectBible | undefined): (cue: string) => string {
  const to = new Map<string, string>();
  for (const e of bible?.entities ?? []) {
    if (e.kind !== 'character') continue;
    const keys = [e.name, ...e.aliases].map(matchKey).filter(Boolean);
    const main = keys[0];
    if (!main) continue;
    for (const k of entityKeys(e)) if (!to.has(k)) to.set(k, main);
  }
  return (cue) => {
    const k = matchKey(cue);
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
  const rules = colors?.rules ?? [];
  if (!rules.length && !opts.characters) return out;
  const keyOf = opts.characters ? charKeys(opts.bible) : null;
  let cur: string | undefined;
  for (const b of blocks) {
    if (b.type === 'scene') {
      cur = undefined;
      const c = rules.length ? headingColor(b.text, rules) : undefined;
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
    const k = [e.name, ...e.aliases].map(matchKey).find(Boolean);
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

/** A step of Zpět / Znovu: the rules before and after, or one character's colour before and after ('' = automatic). */
export type ColorStep = { kind: 'rules'; before: HeadingRule[]; after: HeadingRule[] } | { kind: 'char'; key: string; before: string; after: string };

/** The project's colours, made known when they were unknown (an older app's file – D-147). */
export function ensureColors(p: Project): ScriptColors {
  if (!p.scriptColors) {
    p.scriptColors = { rules: [], chars: {} };
    colorsPartial.add(p);
  }
  return p.scriptColors;
}

/** Puts a step's side onto the project; false = nothing to change (already so). */
export function applyColorStep(p: Project, step: ColorStep, dir: 'undo' | 'redo'): boolean {
  const c = ensureColors(p);
  if (step.kind === 'rules') {
    const want = dir === 'undo' ? step.before : step.after;
    if (JSON.stringify(c.rules) === JSON.stringify(want)) return false;
    c.rules = want.map((r) => ({ ...r }));
    return true;
  }
  const want = dir === 'undo' ? step.before : step.after;
  if ((c.chars[step.key] ?? '') === want) return false;
  if (want) c.chars[step.key] = want;
  else delete c.chars[step.key];
  return true;
}

/** A new rule (the text cleaned like a stored one). */
export function newRule(field: HeadingField, text: string, color: string): HeadingRule {
  return { id: 'r' + uid(), field, text: cleanShortText(text, HEADING_RULE_TEXT_MAX), color: cleanColor(color) || CHAR_PALETTE[0] };
}

/** The rules with one changed / added / removed / moved: a step, or null when nothing changes or a limit is hit. */
export function rulesStep(rules: readonly HeadingRule[], change: { add: HeadingRule } | { set: string; patch: Partial<Omit<HeadingRule, 'id'>> } | { remove: string } | { move: string; by: -1 | 1 }): ColorStep | null {
  const before = rules.map((r) => ({ ...r }));
  let after = rules.map((r) => ({ ...r }));
  if ('add' in change) {
    if (after.length >= HEADING_RULES_MAX) return null;
    after.push({ ...change.add });
  } else if ('set' in change) {
    const r = after.find((x) => x.id === change.set);
    if (!r) return null;
    const { field, text, color } = change.patch;
    if (field !== undefined) r.field = field;
    if (text !== undefined) r.text = cleanShortText(text, HEADING_RULE_TEXT_MAX);
    if (color !== undefined && cleanColor(color)) r.color = cleanColor(color);
  } else if ('remove' in change) {
    after = after.filter((x) => x.id !== change.remove);
  } else {
    const i = after.findIndex((x) => x.id === change.move);
    const j = i + change.by;
    if (i < 0 || j < 0 || j >= after.length) return null;
    [after[i], after[j]] = [after[j], after[i]];
  }
  return JSON.stringify(before) === JSON.stringify(after) ? null : { kind: 'rules', before, after };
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
