/**
 * Short texts of the user (#172, D-120): labels of links and of the chronology, names of cards, lanes,
 * acts and characters. Pure logic (no DOM, testable in Node); imports nothing of the app.
 *
 * Bidirectional controls (U+202A–202E, U+2066–2069, U+200E, U+200F, U+061C) can turn a label around
 * on screen ("Trojan Source") and spill into the text next to it; zero-width characters (U+200B, U+FEFF,
 * U+2060–2064) make a label look empty or two labels look the same. Both are removed. The joiners
 * U+200C (ZWNJ) and U+200D (ZWJ) have a legitimate use and stay where they join something: ZWJ inside an
 * emoji sequence (👨‍👩‍👧) and both between two letters of a script that is written with them (Arabic,
 * Persian, Indic scripts) – not in Latin, Greek or Cyrillic text, where they only hide.
 */

/** Removed wherever they are. */
const INVISIBLE = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C\u200B\uFEFF\u2060-\u2064]/g;
/** Line breaks and other control characters: a short text is one line. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const PICTO = /\p{Extended_Pictographic}/u;
/** An emoji part a ZWJ may follow: a pictograph, a skin tone or the emoji presentation selector. */
const PICTO_END = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F]/u;
const LETTER = /[\p{L}\p{M}]/u;
const NO_JOINERS = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}]/u;

const joins = (c: string | undefined) => !!c && LETTER.test(c) && !NO_JOINERS.test(c);

/**
 * Removes bidirectional controls and zero-width characters (a joiner stays where it joins, see above).
 * Nothing else changes – safe while the user types (no trimming, no limit).
 */
export function stripInvisible(s: string): string {
  const t = s.replace(INVISIBLE, '');
  if (!/[\u200C\u200D]/.test(t)) return t;
  const cps = Array.from(t);
  let out = '';
  let prev: string | undefined;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (c === '\u200C' || c === '\u200D') {
      const next = cps[i + 1];
      const keep =
        prev !== undefined &&
        prev !== '\u200C' &&
        prev !== '\u200D' &&
        ((c === '\u200D' && PICTO_END.test(prev) && !!next && PICTO.test(next)) || (joins(prev) && joins(next)));
      if (!keep) continue;
    }
    out += c;
    prev = c;
  }
  return out;
}

interface Segmenter {
  segment(s: string): Iterable<{ segment: string }>;
}
type SegmenterCtor = new (locale?: string, opts?: { granularity: 'grapheme' }) => Segmenter;

let segmenter: Segmenter | null | undefined;
function graphemeSegmenter(): Segmenter | null {
  if (segmenter === undefined) {
    const Ctor = (globalThis.Intl as unknown as { Segmenter?: SegmenterCtor } | undefined)?.Segmenter;
    try {
      segmenter = Ctor ? new Ctor(undefined, { granularity: 'grapheme' }) : null;
    } catch {
      segmenter = null;
    }
  }
  return segmenter;
}

/** The characters as the user sees them (grapheme clusters); without Intl.Segmenter code points. */
export function graphemes(s: string): string[] {
  const seg = graphemeSegmenter();
  return seg ? Array.from(seg.segment(s), (x) => x.segment) : Array.from(s);
}

/** UTF-16 units allowed per character of the limit: a long emoji sequence fits, an endless one does not. */
export const UNITS_PER_CHAR = 10;

/**
 * At most `max` characters as the user sees them (never half an emoji) and at most
 * `max * UNITS_PER_CHAR` UTF-16 units (one cluster with endless combining marks is not a character).
 */
export function clipGraphemes(s: string, max: number): string {
  if (s.length <= max) return s; // every cluster is at least one unit
  const cap = max * UNITS_PER_CHAR;
  let out = '';
  let n = 0;
  for (const g of graphemes(s)) {
    if (n >= max || out.length + g.length > cap) break;
    out += g;
    n++;
  }
  return out;
}

/** Characters of a text as the user sees them. */
export const graphemeCount = (s: string): number => (s.length ? graphemes(s).length : 0);

/**
 * A short text as stored: one line, no bidirectional controls or zero-width characters, single spaces,
 * no spaces at the ends, at most `max` characters as the user sees them (see clipGraphemes).
 */
export function cleanShortText(s: string, max: number): string {
  const one = stripInvisible(s.replace(CONTROLS, ' ')).replace(/\s+/g, ' ').trim();
  // Clipping may end on a joiner (code points without Intl.Segmenter): stripped once more.
  return stripInvisible(clipGraphemes(one, max)).trim();
}
