/**
 * Where two texts differ (pure, no imports): the common start `p`, and the end of the changed part in the old
 * (`oldEnd`) and the new text (`newEnd`). Shared by the revision marks, the locked pages' anchors (#345) and
 * the sync engine – a module of its own so that pagination code needn't load the revisions' UI module.
 */
export function textDiff(a: string, b: string): { p: number; oldEnd: number; newEnd: number } {
  const max = Math.min(a.length, b.length);
  let p = 0;
  while (p < max && a.charCodeAt(p) === b.charCodeAt(p)) p++;
  let s = 0;
  while (s < max - p && a.charCodeAt(a.length - 1 - s) === b.charCodeAt(b.length - 1 - s)) s++;
  return { p, oldEnd: a.length - s, newEnd: b.length - s };
}
