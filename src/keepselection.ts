/**
 * What is selected in the script stays selected when a colleague's change arrives (#823, D-270): both ends stay at their
 * words. Pure: a paragraph is anything that is the same object before and after the change.
 */
import { lis } from './lis';
import { movedCaret, movedRange } from './livefield';
import { inPair, sameEnd, sameStart, textDiff } from './textdiff';

export interface Place<T> {
  el: T;
  offset: number;
}

/** Where a place in a text is after the text changed: moved by an edit before it, never inside an emoji (#614). */
export const offsetAfter = (was: string, text: string, at: number): number => {
  const { p } = textDiff(was, text);
  const to = Math.min(text.length, at <= p ? at : Math.max(p, at + text.length - was.length));
  return inPair(text, to) ? to - 1 : to;
};

/**
 * The selection `s`–`e` (in the order of the script; the same place = a caret) after the paragraphs `was` with `texts`
 * became `now`. An end whose paragraph is gone, or was moved away from the rest, goes to the nearest text still selected –
 * the selection gets shorter, it never takes in text that was not in it. All of it gone: a caret where it was. A paragraph
 * split or joined to the one above it keeps its words, so the selection goes with them. Null = not known.
 */
export function movedSelection<T>(was: readonly T[], texts: readonly string[], now: readonly T[], textNow: (x: T) => string, s: Place<T>, e: Place<T>): { s: Place<T>; e: Place<T> } | null {
  const i = was.indexOf(s.el);
  const j = was.indexOf(e.el);
  if (i < 0 || j < i || !now.length) return null;
  const caret = i === j && s.offset === e.offset;
  const first = now.indexOf(was[i]);
  if (caret && first >= 0) {
    const at = { el: s.el, offset: offsetAfter(texts[i], textNow(s.el), s.offset) };
    return { s: at, e: at };
  }

  // Mostly the selected paragraphs are all there, one after another.
  let part: [number, number] | null = first >= 0 ? [i, j] : null;
  for (let k = i; part && k <= j; k++) if (now[first + k - i] !== was[k]) part = null;
  const place = part ? null : new Map(now.map((x, k) => [x, k]));
  if (place) part = largest(was, texts, now, place, s.offset, e.offset, i, j);

  /** Paragraph `k` is gone and its end from `o` is at the end of the one above it now (joined): that place. */
  const joined = (k: number, o: number): Place<T> | null => {
    let u = k - 1;
    while (u >= 0 && !place!.has(was[u])) u--;
    const tail = texts[k].slice(o);
    if (u < 0 || !tail) return null;
    const text = textNow(was[u]);
    return text !== texts[u] && text.length - sameStart(texts[u], text) >= tail.length && text.endsWith(tail) ? { el: was[u], offset: text.length - tail.length } : null;
  };
  /** The end of paragraph `k` is in a new one under it now (split): how its places move there, and from which one on. */
  const split = (k: number): { el: T; by: number; from: number; to: number } | null => {
    const [old, text] = [texts[k], textNow(was[k])];
    if (text === old) return null;
    const lost = old.startsWith(text) ? old.slice(text.length).trimStart() : '';
    for (let n = now.indexOf(was[k]) + 1; n < now.length && !was.includes(now[n]); n++) {
      const t = textNow(now[n]);
      let rest = lost && t.endsWith(lost) ? lost : '';
      if (!rest) {
        // Written into at the same time: the whole words at the end of both.
        const same = old.slice(old.length - sameEnd(old, t));
        rest = same.length === old.length || /\s$/.test(old.slice(0, old.length - same.length)) ? same.trimStart() : same.replace(/^\S*\s*/, '');
        if (!rest || text.endsWith(rest)) continue;
      }
      return { el: now[n], by: t.length - old.length, from: old.slice(0, old.length - rest.length).trimEnd().length, to: t.length - rest.length };
    }
    return null;
  };

  if (!part) {
    // None of the selected paragraphs is there.
    const a = caret ? null : joined(i, s.offset);
    if (a) {
      if (i === j) return { s: a, e: { el: a.el, offset: a.offset + e.offset - s.offset } };
      const b = joined(j, e.offset);
      return { s: a, e: b?.el === a.el && b.offset >= a.offset ? b : a };
    }
    const next = was.slice(j + 1).find((x) => place!.has(x));
    const prev = next === undefined ? was.slice(0, i).reverse().find((x) => place!.has(x)) : undefined;
    const el = next ?? prev ?? now[0];
    const at = { el, offset: prev === undefined ? 0 : textNow(el).length };
    return { s: at, e: at };
  }

  const [a, b] = part;
  let from: Place<T> = { el: was[a], offset: 0 };
  let to: Place<T> = { el: was[b], offset: 0 };
  if (a === i) {
    const [old, text, o] = [texts[i], textNow(was[i]), s.offset];
    const cut = split(i);
    if (cut && o >= cut.from) from = { el: cut.el, offset: Math.max(cut.to, o + cut.by) };
    // (At the very end of its paragraph: what is written there goes before the selection – unless the next one was joined to it.)
    else from.offset = o === old.length ? movedCaret(old, text, o, i === j || !place || place.has(was[i + 1])) : movedRange(old, text, o, i === j ? e.offset : old.length)[0];
  } else if (!place!.has(was[i])) {
    // The start's paragraph joined to the one above, which is right above the selection still there.
    const up = joined(i, s.offset);
    if (up && between(was, now, place!.get(up.el)!, place!.get(was[a])!)) from = up;
  }
  if (b === j) {
    const [old, text, o] = [texts[j], textNow(was[j]), e.offset];
    const cut = split(j);
    if (cut && o > cut.from) to = { el: cut.el, offset: Math.max(cut.to, o + cut.by) };
    else to.offset = movedRange(old, text, i === j ? s.offset : 0, o)[1];
  } else {
    const up = place!.has(was[j]) ? null : joined(j, e.offset);
    const cut = split(b);
    if (up?.el === was[b]) to = up;
    else if (cut) to = { el: cut.el, offset: textNow(cut.el).length };
    else to.offset = movedRange(texts[b], textNow(was[b]), 0, texts[b].length)[1];
  }
  if (from.el === to.el && to.offset < from.offset) to = from;
  return { s: from, e: to };
}

/** Nothing but new paragraphs is between two places in the script. */
const between = <T>(was: readonly T[], now: readonly T[], a: number, b: number): boolean => a < b && !now.slice(a + 1, b).some((x) => was.includes(x));

/**
 * The selected paragraphs still there and still together (`was[a]`–`was[b]`); of more such parts one that was not moved,
 * then the longest. New paragraphs may be between them, one that was there and not selected never: cutting would take it.
 */
function largest<T>(was: readonly T[], texts: readonly string[], now: readonly T[], place: ReadonlyMap<T, number>, so: number, eo: number, i: number, j: number): [number, number] | null {
  const here = was.flatMap((x, k) => (place.has(x) ? [k] : []));
  const at = (k: number) => place.get(was[k])!;
  const stays = new Set([...lis(here.map(at))].map((n) => here[n]));
  const old = new Set(was);
  const together = (x: number, y: number): boolean => {
    if (at(x) > at(y)) return false;
    for (let n = at(x) + 1; n < at(y); n++) if (old.has(now[n])) return false;
    return true;
  };
  let best: [number, number] | null = null;
  let score = [-1, -1];
  let run: number[] = [];
  const done = () => {
    if (!run.length) return;
    const size = run.reduce((n, k) => n + (k === j ? eo : texts[k].length) - (k === i ? so : 0), 0);
    const s = [size && run.some((k) => stays.has(k)) ? 1 : 0, size];
    if (s[0] > score[0] || (s[0] === score[0] && s[1] > score[1])) [best, score] = [[run[0], run[run.length - 1]], s];
  };
  for (const k of here) {
    if (k < i || k > j) continue;
    if (run.length && !together(run[run.length - 1], k)) {
      done();
      run = [];
    }
    run.push(k);
  }
  done();
  return best;
}
