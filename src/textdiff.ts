/** Whether `i` is inside a character of two code units (an emoji): a text is never cut there. */
export const inPair = (t: string, i: number): boolean => i > 0 && i < t.length && (t.charCodeAt(i) & 0xfc00) === 0xdc00 && (t.charCodeAt(i - 1) & 0xfc00) === 0xd800;

/** How many of the first `max` characters of two texts are the same (whole pieces first: long texts, #756). */
export function sameStart(a: string, b: string, max = Math.min(a.length, b.length)): number {
  let p = 0;
  while (p + PIECE <= max && a.slice(p, p + PIECE) === b.slice(p, p + PIECE)) p += PIECE;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  return p;
}
/** The same from the end: how many of the last `max` characters are the same. */
export function sameEnd(a: string, b: string, max = Math.min(a.length, b.length)): number {
  let s = 0;
  while (s + PIECE <= max && a.slice(a.length - s - PIECE, a.length - s) === b.slice(b.length - s - PIECE, b.length - s)) s += PIECE;
  while (s < max && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return s;
}
const PIECE = 256;

/**
 * Where two texts differ (pure, no imports): the common start `p`, and the end of the changed part in the old
 * (`oldEnd`) and the new text (`newEnd`) – always whole characters, never half of an emoji (#614: 😀 -> 😁 differ
 * only in their second code unit). Shared by the revision marks, the locked pages' anchors (#345), the formatting and
 * the sync engine – a module of its own so that pagination code needn't load the revisions' UI module.
 */
export function textDiff(a: string, b: string): { p: number; oldEnd: number; newEnd: number } {
  const max = Math.min(a.length, b.length);
  let p = sameStart(a, b, max);
  // Before the end is looked for: an emoji put before another one stays an insertion, the other one untouched.
  if (inPair(a, p) || inPair(b, p)) p--;
  let s = sameEnd(a, b, max - p);
  if (inPair(a, a.length - s) || inPair(b, b.length - s)) s--;
  return { p, oldEnd: a.length - s, newEnd: b.length - s };
}
