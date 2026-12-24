/**
 * Short texts of the user (#172, D-120): labels of links and of the chronology, names of cards, lanes,
 * acts and characters. Pure logic (no DOM, testable in Node); imports nothing of the app.
 *
 * Every default-ignorable character (Unicode `Default_Ignorable_Code_Point`: nothing shown) is removed:
 * the bidirectional controls (U+202A–202E, U+2066–2069, U+200E, U+200F, U+061C) can turn a label around
 * on screen ("Trojan Source") and spill into the text next to it; zero-width characters, fillers (Hangul
 * U+3164), the soft hyphen, tag characters and selectors make a label look empty, make two labels look the
 * same or hide text in it. Kept only where they do their job: ZWJ inside an emoji sequence (👨‍👩‍👧) and
 * ZWJ / ZWNJ between two letters of a script written with them (Arabic, Persian, Indic scripts …); an
 * emoji variation selector after an emoji, a symbol or a keycap digit (❤️, 1️⃣); one ideographic
 * variation selector after a Han ideograph (Japanese names); the tags of a flag (🏴 + tags + cancel tag, England); a Mongolian
 * variation selector after a Mongolian letter.
 */

/**
 * Default-ignorable characters, the interlinear annotation marks (U+FFF9–FFFB) and the blank braille
 * pattern (U+2800, the classic "invisible name") – they hide text or look empty.
 */
const IGNORABLE = /[\p{Default_Ignorable_Code_Point}\uFFF9-\uFFFB\u2800]/u;
/** Line breaks and other control characters: a short text is one line. */
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;
const PICTO = /\p{Extended_Pictographic}/u;
/** An emoji part a ZWJ may follow: a pictograph, a skin tone or the emoji presentation selector. */
const PICTO_END = /[\p{Extended_Pictographic}\u{1F3FB}-\u{1F3FF}\uFE0F]/u;
const MARK = /\p{M}/u;
/** Letters of scripts that are written with ZWJ / ZWNJ (joining or conjunct forms). */
const JOINING =
  /[\p{Script=Arabic}\p{Script=Syriac}\p{Script=Nko}\p{Script=Mongolian}\p{Script=Devanagari}\p{Script=Bengali}\p{Script=Gurmukhi}\p{Script=Gujarati}\p{Script=Oriya}\p{Script=Tamil}\p{Script=Telugu}\p{Script=Kannada}\p{Script=Malayalam}\p{Script=Sinhala}\p{Script=Khmer}\p{Script=Myanmar}\p{Script=Tibetan}]/u;
const LETTER = /\p{L}/u;
const MONGOLIAN = /\p{Script=Mongolian}/u;
/** Ideographic variation sequences (a kanji's form in a Japanese name). */
const HAN = /\p{Script=Han}/u;
const KEYCAP = /[0-9#*]/;
/** A symbol may take a text or emoji presentation selector (↓︎ in the app's own buttons). */
const SYMBOL = /\p{S}/u;
const TAG_FLAG = 0x1f3f4;
const isTag = (cp: number) => cp >= 0xe0020 && cp <= 0xe007e;
/** The tags of a flag (UTS #51): a region (2 small letters) and a subdivision (1–4 small letters or digits). */
const FLAG_TAGS = /^[\u{E0061}-\u{E007A}]{2}[\u{E0061}-\u{E007A}\u{E0030}-\u{E0039}]{1,4}$/u;

const joins = (c: string | undefined) => !!c && LETTER.test(c) && JOINING.test(c);

/**
 * Removes default-ignorable characters (kept where they do their job, see above). Nothing else changes –
 * safe while the user types (no trimming, no limit).
 */
export function stripInvisible(s: string): string {
  // Fast path: nothing invisible at all (the usual text).
  if (!IGNORABLE.test(s)) return s;
  const cps = Array.from(s);
  let out = '';
  /** The last character kept and the last kept one that is not a combining mark (the letter it sits on). */
  let prev: string | undefined;
  let base: string | undefined;
  /** The previous kept character was a selector or joiner (never two in a row). */
  let afterIgnorable = false;
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i];
    if (!IGNORABLE.test(c)) {
      out += c;
      prev = c;
      if (!MARK.test(c)) base = c;
      afterIgnorable = false;
      continue;
    }
    const cp = c.codePointAt(0)!;
    let keep = false;
    if (prev !== undefined && !afterIgnorable) {
      const next = cps[i + 1];
      if (c === '\u200D') keep = (PICTO_END.test(prev) && !!next && PICTO.test(next)) || (joins(base) && joins(next));
      else if (c === '\u200C') keep = joins(base) && joins(next);
      else if (cp === 0xfe0e || cp === 0xfe0f) keep = PICTO.test(prev) || KEYCAP.test(prev) || SYMBOL.test(prev);
      else if ((cp >= 0xfe00 && cp <= 0xfe0d) || (cp >= 0xe0100 && cp <= 0xe01ef)) keep = HAN.test(prev);
      else if ((cp >= 0x180b && cp <= 0x180d) || cp === 0x180f) keep = MONGOLIAN.test(prev) && LETTER.test(prev);
    }
    // A ZWJ after a selector of an emoji (❤️‍🔥): the selector was kept, the joiner may follow it.
    if (!keep && c === '\u200D' && prev === '\uFE0F') {
      const next = cps[i + 1];
      keep = !!next && PICTO.test(next);
    }
    // A flag of tags: 🏴 + region and subdivision tags + the cancel tag, whole or not at all.
    if (!keep && isTag(cp) && prev !== undefined && prev.codePointAt(0) === TAG_FLAG) {
      let j = i;
      while (j < cps.length && isTag(cps[j].codePointAt(0)!)) j++;
      const whole = j < cps.length && cps[j].codePointAt(0) === 0xe007f && FLAG_TAGS.test(cps.slice(i, j).join(''));
      if (whole) out += cps.slice(i, j + 1).join('');
      // Not a flag: the whole run of tags goes (with its cancel tag), never a part of it.
      else if (j >= cps.length || cps[j].codePointAt(0) !== 0xe007f) j--;
      if (whole) prev = cps[j];
      afterIgnorable = whole;
      i = j;
      continue;
    }
    if (!keep) continue;
    out += c;
    prev = c;
    afterIgnorable = c !== '\uFE0F' && c !== '\uFE0E';
  }
  return out;
}

/** At most `max` code units of a text, never half of an emoji at the end (#614). */
export const clipText = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, /[\ud800-\udbff]/.test(s[max - 1] ?? '') && /[\udc00-\udfff]/.test(s[max]) ? max - 1 : max));

/**
 * Halves of an emoji standing alone (an older damage, a file) as „�“, as any writing to UTF-8 makes them – the same
 * length, everything else untouched. A shared text must hold what the others get; encodeURIComponent throws on them.
 */
export const wellFormed = (s: string): string => s.replace(/[\ud800-\udfff]/gu, '\ufffd');
/** The first letters of the first two words of a name (a whole emoji), in capitals. */
export const initialsOf = (name: string): string =>
  name
    .split(/\s+/)
    .map((w) => [...w][0] ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
/** An element of the script with its texts `wellFormed` (the same object when they are). */
export function soundBlock<T extends { text: string; synopsis?: string }>(b: T): T {
  const text = wellFormed(b.text);
  const synopsis = b.synopsis && wellFormed(b.synopsis);
  return text === b.text && synopsis === b.synopsis ? b : { ...b, text, synopsis };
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
function* segments(s: string): Iterable<string> {
  const seg = graphemeSegmenter();
  if (seg) for (const x of seg.segment(s)) yield x.segment;
  else yield* s;
}

export const graphemes = (s: string): string[] => Array.from(segments(s));

/** UTF-16 units allowed per character of the limit: a long emoji sequence fits, an endless one does not. */
export const UNITS_PER_CHAR = 10;

/**
 * At most `max` characters as the user sees them (never half an emoji) and at most
 * `max * UNITS_PER_CHAR` UTF-16 units (one cluster with endless combining marks is not a character).
 * Stops at the limit – a huge text is never split up whole.
 */
export function clipGraphemes(s: string, max: number): string {
  if (s.length <= max) return s; // every cluster is at least one unit
  const cap = max * UNITS_PER_CHAR;
  let out = '';
  let n = 0;
  let ri = 0; // regional indicators at the end (without Intl.Segmenter: a flag is two code points)
  let cut = false;
  for (const g of segments(s)) {
    if (n >= max || out.length + g.length > cap) {
      cut = true;
      break;
    }
    out += g;
    n++;
    ri = /^[\u{1F1E6}-\u{1F1FF}]$/u.test(g) ? ri + 1 : 0;
  }
  // Never half a flag cut off: an odd regional indicator at the cut goes.
  return cut && ri % 2 ? out.slice(0, -2) : out;
}

/**
 * A path or a file name as shown or saved: control characters removed (not turned into spaces) and the
 * invisible ones of stripInvisible – a name can't pretend another extension or folder.
 */
export const stripHidden = (s: string): string => stripInvisible(wellFormed(s).replace(CONTROLS, ''));

/** Characters of a text as the user sees them. */
export const graphemeCount = (s: string): number => (s.length ? graphemes(s).length : 0);

/**
 * A short text as stored: one line, no bidirectional controls or zero-width characters, single spaces,
 * no spaces at the ends, at most `max` characters as the user sees them (see clipGraphemes).
 */
export function cleanShortText(s: string, max: number): string {
  // A huge text (a pasted book, a crafted file) is cut first: far more than can ever be kept.
  const limit = max * UNITS_PER_CHAR * 4;
  if (s.length > limit) s = s.slice(0, /[\uD800-\uDBFF]/.test(s[limit - 1]) ? limit - 1 : limit);
  const one = stripInvisible(wellFormed(s).replace(CONTROLS, ' ')).replace(/\s+/g, ' ').trim();
  // Clipping may end on a joiner (code points without Intl.Segmenter): stripped once more.
  return stripInvisible(clipGraphemes(one, max)).trim();
}

const FSI = '\u2068';
const PDI = '\u2069';

/**
 * A name inside a composed text (a dialog, a tooltip): without invisible characters and isolated
 * (FSI … PDI), so a right-to-left name never reorders the words or numbers around it (D-120).
 */
export const iso = (name: string): string => FSI + stripInvisible(name).replace(/[\r\n\u0085\u001c-\u001e\u2028\u2029]+/g, ' ') + PDI;

const LRM = '\u200E';
const LRE = '\u202A';
const RLE = '\u202B';
const PDF = '\u202C';
/** The first letter decides a name's direction (as FSI does); a right-to-left script = right to left. */
const RTL_FIRST = /^[^\p{L}]*(?=\p{L})[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Samaritan}\p{Script=Mandaic}\p{Script=Adlam}\p{Script=Hanifi_Rohingya}]/u;

/**
 * The text of a system dialog (Windows draws FSI and PDI there as visible boxes – #542): invisible characters
 * removed (stripInvisible) – only balanced FSI … PDI pairs of `iso` count, each written as an embedding in its
 * name's direction (LRE / RLE … PDF) between left-to-right marks, which the system dialogs never draw and which
 * keep the words and numbers around the name in their order.
 */
export function dialogText(s: string): string {
  const parts = wellFormed(s).split(/([\u2068\u2069])/);
  const pair = new Array<number>(parts.length).fill(-1);
  let open: number[] = [];
  parts.forEach((p, i) => {
    if (p === FSI) open.push(i);
    else if (p === PDI && open.length) {
      const o = open.pop()!;
      pair[o] = i;
      pair[i] = o;
    }
    // An isolate ends with its paragraph: one still open at a paragraph break is not a pair.
    else if (/[\r\n\u0085\u001c-\u001e\u2029]/.test(p)) open = [];
  });
  return parts
    .map((p, i) => {
      if (p !== FSI && p !== PDI) return stripInvisible(p);
      if (pair[i] < 0) return '';
      if (p === PDI) return PDF + LRM;
      const name = parts.slice(i + 1, pair[i]).filter((x) => x !== FSI && x !== PDI).join('');
      return LRM + (RTL_FIRST.test(name) ? RLE : LRE);
    })
    .join('');
}
