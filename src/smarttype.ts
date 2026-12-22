/**
 * Smart typing in the script (#299): the first letter of a sentence capitalised and straight quotes /
 * `--` replaced with typographic ones while typing. Pure logic – the editor asks for the replacement of
 * one typed character and records it as a step of its own (Zpět gives back the character as typed).
 * Only new typing: existing text and pasted text are never changed.
 */
import type { ElementType } from './types';
import type { ScriptLang } from './scriptlang';

/** The script's language for the typography (quotes, dash) – the one type of the project setting (#303, D-156). */
export type { ScriptLang };

export interface SmartOptions {
  capitalize: boolean;
  punctuation: boolean;
  lang: ScriptLang;
}

/** Replace `before.slice(from)` + the typed character with `text` (the caret goes after it). */
export interface SmartEdit {
  from: number;
  text: string;
}

interface Marks {
  open: string;
  close: string;
  sopen: string;
  sclose: string;
  dash: string;
}

/** Czech „ “ ‚ ‘ and the spaced en dash (ČSN 01 6910); English “ ” ‘ ’ and the em dash. */
export const MARKS: Record<ScriptLang, Marks> = {
  cs: { open: '\u201E', close: '\u201C', sopen: '\u201A', sclose: '\u2018', dash: '\u2013' },
  en: { open: '\u201C', close: '\u201D', sopen: '\u2018', sclose: '\u2019', dash: '\u2014' },
};
const APOSTROPHE = '\u2019';

/** Elements written as sentences (headings, characters and transitions are capitals anyway; parentheticals start small). */
const SENTENCE_TYPES: ReadonlySet<ElementType> = new Set<ElementType>(['action', 'dialogue']);
/**
 * Elements whose text is a name (a character, a location in a heading): quotes and apostrophes stay as
 * typed, so a name typed now matches the same name typed before (O'BRIEN, "U KOCOURA"). The dash applies.
 */
const NAME_TYPES: ReadonlySet<ElementType> = new Set<ElementType>(['character', 'scene']);

/** Words ending with a full stop that don't end a sentence (lower case, without the stop). */
const ABBREVIATIONS = new Set([
  // Czech
  'např', 'tzv', 'tzn', 'atd', 'apod', 'tj', 'resp', 'popř', 'příp', 'př', 'vč', 'zejm', 'č', 'str', 'obr', 'stol', 'tel', 'mil', 'tis', 'ing', 'mgr', 'bc', 'mudr', 'judr', 'phdr', 'doc', 'prof', 'sv', 'ul', 'nám', 'kap', 'odst', 'mj', 'cca', 'hod', 'pí', 'sl', 'a.s', 's.r.o',
  // English
  'mr', 'mrs', 'ms', 'dr', 'st', 'jr', 'sr', 'vs', 'etc', 'e.g', 'i.e', 'a.m', 'p.m', 'cf', 'incl', 'approx', 'lt', 'sgt', 'capt', 'col', 'gen', 'rev', 'mt',
]);

const isLower = (ch: string) => ch !== ch.toUpperCase() && ch === ch.toLowerCase();

/** The text before the caret is the start of a sentence (or of the element). */
export function sentenceStart(before: string): boolean {
  // Opening quotes / brackets right before the letter: „Ahoj / (Ano.
  const rest = before.replace(/[„“‚‘"'(\[«‹]+$/u, '');
  if (rest.trim() === '') return true;
  if (!/\s$/u.test(rest)) return false;
  const m = /([.!?…]+)[)\]»›”“’‘"']*\s+$/u.exec(rest);
  if (!m) return false;
  const stops = m[1];
  // An ellipsis continues the sentence (Já… nevím. / I don't... know).
  if (stops.includes('…') || stops.startsWith('..')) return false;
  // A quoted question or exclamation goes on („Jdeš?“ zeptal se. / "Stop!" she said.).
  if (stops !== '.') return !/[”“’‘"']/u.test(m[0]);
  const word = /([\p{L}\p{N}.]+)\.$/u.exec(rest.slice(0, m.index + 1))?.[1] ?? '';
  if (/^\p{N}+$/u.test(word)) return false; // 1. května
  if (/^[IVXLCDM]+$/.test(word)) return false; // Karel IV. se / XX. století (an initial I. too)
  if (/^\p{L}$/u.test(word)) return false; // J. Novák
  return !ABBREVIATIONS.has(word.toLowerCase());
}

/** A quote typed after this character opens (start, space, bracket, dash or another opening quote). */
function opens(prev: string | undefined, q: Marks): boolean {
  return prev === undefined || /[\s(\[{\u2013\u2014\-/]/u.test(prev) || prev === q.open || prev === q.sopen;
}

/**
 * What typing `ch` after `before` (the element's text up to the caret) should give instead; null = the
 * character as typed. Only one rule applies to one character.
 */
export function smartType(before: string, ch: string, type: ElementType, o: SmartOptions): SmartEdit | null {
  if ([...ch].length !== 1) return null;
  const at = before.length;
  if (o.capitalize && SENTENCE_TYPES.has(type) && isLower(ch) && sentenceStart(before)) {
    const up = ch.toUpperCase();
    return up === ch ? null : { from: at, text: up };
  }
  if (!o.punctuation) return null;
  const q = MARKS[o.lang] ?? MARKS.cs;
  const prev = at ? before[at - 1] : undefined;
  if ((ch === '"' || ch === "'") && NAME_TYPES.has(type)) return null;
  if (ch === '"') return { from: at, text: opens(prev, q) ? q.open : q.close };
  if (ch === "'") {
    if (opens(prev, q)) return { from: at, text: q.sopen };
    // Inside a single quote (Czech ‚…‘) it closes it; otherwise an apostrophe (don’t, rock’n’roll).
    const unclosed = q.sclose !== APOSTROPHE && before.split(q.sopen).length > before.split(q.sclose).length;
    return { from: at, text: unclosed ? q.sclose : APOSTROPHE };
  }
  if (ch === '-' && prev === '-' && before[at - 2] !== '-') return { from: at - 1, text: q.dash };
  return null;
}
