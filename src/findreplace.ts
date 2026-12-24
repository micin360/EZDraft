/**
 * Najít a nahradit ve scénáři (#340, D-166) – the logic without the DOM (tested in Node): where a query
 * occurs in the script's elements and the scenes' synopses, with the options of the find bar (case,
 * whole words, without diacritics, element types, areas), and what a replacement becomes when it keeps
 * the case of the replaced text. Offsets are those of the element's text (as ScriptNotes and citations –
 * the page-break marks of the editor have no text).
 */
import { ELEMENT_ORDER, type Block, type ElementType } from './types';
import { inPair } from './textdiff';

/** Where a match is: the element's text or its synopsis (scene headings). */
export type FindField = 'text' | 'synopsis';

export interface FindOptions {
  /** Velká/malá písmena: „Petr“ does not find „PETR“. */
  matchCase: boolean;
  /** Celá slova: „Jan“ does not find „Jana“. */
  wholeWord: boolean;
  /** Bez diakritiky: „kocka“ finds „kočka“ (and the other way round). */
  ignoreDiacritics: boolean;
  /** Zachovat velikost: the replacement takes the case of the replaced text (PETR → JAN, Petr → Jan). */
  preserveCase: boolean;
  /** The element types searched in the script; an empty list = all (a type added later is searched too). */
  types: ElementType[];
  /** Areas: the script's text and the scenes' synopses. */
  script: boolean;
  synopsis: boolean;
}

export const DEFAULT_FIND_OPTIONS: Readonly<FindOptions> = Object.freeze({
  matchCase: false,
  wholeWord: false,
  ignoreDiacritics: false,
  preserveCase: true,
  types: [],
  script: true,
  synopsis: true,
});

export interface FindMatch {
  blockId: string;
  field: FindField;
  /** Offsets in the field's text. */
  start: number;
  end: number;
}

/** The most matches counted (the counter shows „5000+“ beyond): a long script stays responsive. */
export const MATCH_LIMIT = 5000;

/** The types an option lists: all, or exactly the chosen ones. */
export function typeSearched(o: Pick<FindOptions, 'types'>, t: ElementType): boolean {
  return o.types.length === 0 || o.types.includes(t);
}

interface Folded {
  text: string;
  /** Folded offset -> offset in the original (length = text.length + 1). */
  map: number[];
}

/**
 * The text as it is compared: every letter decomposed (NFD – „č“ typed and „c“ + háček pasted from macOS
 * or an import are the same), lower case (Czech rules) without `matchCase`, the marks dropped with
 * `ignoreDiacritics`; `map` leads every folded offset back to the original.
 */
export function fold(s: string, o: Pick<FindOptions, 'matchCase' | 'ignoreDiacritics'>): Folded {
  let text = '';
  const map: number[] = [];
  for (let i = 0; i < s.length; ) {
    const cp = s.codePointAt(i) ?? 0;
    const ch = String.fromCodePoint(cp);
    let f = (o.matchCase ? ch : ch.toLocaleLowerCase('cs')).normalize('NFD');
    if (o.ignoreDiacritics) f = f.replace(/\p{M}/gu, '');
    for (let k = 0; k < f.length; k++) map.push(i);
    text += f;
    i += ch.length;
  }
  map.push(s.length);
  return { text, map };
}

const WORD = /[\p{L}\p{N}\p{M}_]/u;
const MARK = /\p{M}/u;
/** The code point that ends just before `at` / starts at `at` ('' outside the text). */
const cpBefore = (s: string, at: number) => (at <= 0 ? '' : String.fromCodePoint(s.codePointAt(at >= 2 && /[\uDC00-\uDFFF]/.test(s[at - 1]) ? at - 2 : at - 1) ?? 0));
const cpAt = (s: string, at: number) => (at >= s.length ? '' : String.fromCodePoint(s.codePointAt(at) ?? 0));
const isWord = (c: string) => c !== '' && WORD.test(c);

/**
 * Celá slova: a match that starts with a letter (digit) has none just before it, one that ends with a letter
 * none just after it („Jan“ is not in „Jana“; „Jan.“ is a whole word before a space too).
 */
export function wholeWordAt(s: string, start: number, end: number): boolean {
  if (isWord(cpAt(s, start)) && isWord(cpBefore(s, start))) return false;
  if (isWord(cpBefore(s, end)) && isWord(cpAt(s, end))) return false;
  return true;
}

/** The spans of one text where the (already folded) query occurs; none overlap. */
export function matchesIn(s: string, q: string, o: FindOptions, limit = MATCH_LIMIT): [number, number][] {
  const out: [number, number][] = [];
  if (!q || !s) return out;
  const f = fold(s, o);
  for (let k = f.text.indexOf(q); k >= 0 && out.length < limit; ) {
    const start = f.map[k];
    const end = f.map[k + q.length];
    // A match ending inside a letter (its háček follows) or starting on a mark is no match: „koc“ is not in „koč…“.
    const split = MARK.test(f.text[k + q.length] ?? '') || MARK.test(f.text[k] ?? '') || (k > 0 && f.map[k - 1] === start);
    if (end > start && !split && (!o.wholeWord || wholeWordAt(s, start, end))) {
      out.push([start, end]);
      k = f.text.indexOf(q, k + q.length);
    } else k = f.text.indexOf(q, k + 1);
  }
  return out;
}

/** Every match in the script's order (an element's text, then its synopsis); at most `limit`. */
export function findMatches(blocks: readonly Block[], query: string, o: FindOptions, limit = MATCH_LIMIT): FindMatch[] {
  const out: FindMatch[] = [];
  const q = fold(query, o).text;
  if (!q) return out;
  for (const b of blocks) {
    if (out.length >= limit) break;
    if (o.script && typeSearched(o, b.type)) for (const [start, end] of matchesIn(b.text, q, o, limit - out.length)) out.push({ blockId: b.id, field: 'text', start, end });
    // A synopsis belongs to a scene heading (shown only there); one left on another element is not searched.
    if (o.synopsis && b.synopsis && b.type === 'scene') for (const [start, end] of matchesIn(b.synopsis, q, o, limit - out.length)) out.push({ blockId: b.id, field: 'synopsis', start, end });
  }
  return out;
}

const isUpper = (c: string) => c !== c.toLocaleLowerCase('cs') && c === c.toLocaleUpperCase('cs');
const isLower = (c: string) => c !== c.toLocaleUpperCase('cs') && c === c.toLocaleLowerCase('cs');

/**
 * The replacement with the case of the replaced text (Zachovat velikost): all capitals (at least two
 * letters) → capitals; the first letter capital → the replacement's first letter capital; all small →
 * small; anything else (mixed, no letters) → as typed.
 */
export function keepCase(found: string, replacement: string): string {
  const letters = [...found].filter((c) => isUpper(c) || isLower(c));
  if (!letters.length || !replacement) return replacement;
  if (letters.length > 1 && letters.every(isUpper)) return replacement.toLocaleUpperCase('cs');
  if (letters.every(isLower)) return replacement.toLocaleLowerCase('cs');
  if (isUpper(letters[0]) && letters.slice(1).every(isLower)) {
    const first = [...replacement][0];
    return first.toLocaleUpperCase('cs') + replacement.slice(first.length);
  }
  return replacement;
}

/** What one match becomes. */
export function replacementFor(found: string, replacement: string, o: Pick<FindOptions, 'preserveCase'>): string {
  return o.preserveCase ? keepCase(found, replacement) : replacement;
}

/** One change of a span – the editor applies it only while the span still says `expect`. */
export interface SpanEdit {
  blockId: string;
  field: FindField;
  start: number;
  end: number;
  /** The text the span had when the match was found (a changed one is left as it is). */
  expect: string;
  text: string;
}

/** The text of a match's field in the blocks. */
export function fieldText(b: Block | undefined, field: FindField): string {
  return (field === 'text' ? b?.text : b?.synopsis) ?? '';
}

/** The edits that replace the given matches (all of them = Nahradit vše; one = Nahradit). */
export function replaceEdits(blocks: readonly Block[], matches: readonly FindMatch[], replacement: string, o: Pick<FindOptions, 'preserveCase'>): SpanEdit[] {
  const byId = new Map(blocks.map((b) => [b.id, b]));
  return matches.map((m) => {
    const found = fieldText(byId.get(m.blockId), m.field).slice(m.start, m.end);
    return { ...m, expect: found, text: replacementFor(found, replacement, o) };
  });
}

/**
 * Applies edits to a text (pure; the editor uses it): spans that overlap an earlier one or no longer say
 * what they expect are left out. Returns the new text and how many edits were applied.
 */
export function applyEdits(text: string, edits: readonly Pick<SpanEdit, 'start' | 'end' | 'expect' | 'text'>[]): { text: string; applied: number } {
  const sorted = [...edits].sort((a, b) => a.start - b.start);
  let out = '';
  let at = 0;
  let applied = 0;
  for (const e of sorted) {
    if (e.start < at || e.end > text.length || text.slice(e.start, e.end) !== e.expect) continue;
    out += text.slice(at, e.start) + e.text;
    at = e.end;
    applied++;
  }
  return { text: out + text.slice(at), applied };
}

/** The index of the match the bar shows first: the first at or after the caret (the script's order). */
export function matchFrom(matches: readonly FindMatch[], order: ReadonlyMap<string, number>, caret: { blockId: string; offset: number } | null): number {
  if (!matches.length) return -1;
  if (!caret) return 0;
  const at = order.get(caret.blockId) ?? -1;
  const i = matches.findIndex((m) => {
    const o = order.get(m.blockId) ?? -1;
    return o > at || (o === at && (m.field === 'synopsis' || m.start >= caret.offset));
  });
  return i < 0 ? 0 : i;
}

/** A short piece of text around a match (a synopsis in the bar): before, the match, after. */
export function excerpt(s: string, start: number, end: number, around = 30): [string, string, string] {
  let from = Math.max(0, start - around);
  let to = Math.min(s.length, end + around);
  // Never half of an emoji at the ends.
  if (inPair(s, from)) from++;
  if (inPair(s, to)) to--;
  return [(from > 0 ? '…' : '') + s.slice(from, start), s.slice(start, end), s.slice(end, to) + (to < s.length ? '…' : '')];
}

/** The options stored on the device (D-067): validated, anything unknown dropped. */
export function parseFindOptions(raw: string): FindOptions | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const r = v as Record<string, unknown>;
  const bool = (k: keyof FindOptions) => (typeof r[k] === 'boolean' ? (r[k] as boolean) : (DEFAULT_FIND_OPTIONS[k] as boolean));
  const types = Array.isArray(r.types) ? ELEMENT_ORDER.filter((t) => (r.types as unknown[]).includes(t)) : [];
  const o: FindOptions = {
    matchCase: bool('matchCase'),
    wholeWord: bool('wholeWord'),
    ignoreDiacritics: bool('ignoreDiacritics'),
    preserveCase: bool('preserveCase'),
    // Every type chosen = all (a type added later is searched too).
    types: types.length === ELEMENT_ORDER.length ? [] : types,
    script: bool('script'),
    synopsis: bool('synopsis'),
  };
  // No area at all would find nothing and look broken: the script then.
  if (!o.script && !o.synopsis) o.script = true;
  return o;
}

export const writeFindOptions = (o: FindOptions): string => JSON.stringify(o);
