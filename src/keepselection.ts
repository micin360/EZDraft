/**
 * What is selected in the script stays selected when a colleague's change arrives (#823, D-270): both ends stay at their
 * words. Pure: a paragraph is anything that is the same object before and after the change.
 */
import { lis } from './lis';
import { movedRange } from './livefield';
import { inPair, sameEnd, sameStart, textDiff } from './textdiff';

/** The most text (in characters, before and after) looked through for the words of paragraphs that are gone. */
const LONG = 40000;
/** A letter or a digit. */
const WORD = /[\p{L}\p{N}]/u;
const WORDS = /[\p{L}\p{N}]+/gu;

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
 * Where the paragraphs `i`–`j` of `was`, all gone, were: right before the next one that is still there, else right `after` the
 * last one (or after the empty one a script with nothing left has). As a caret: its start, or its end.
 */
export function gonePlace<T>(was: readonly T[], now: readonly T[], textNow: (x: T) => string, i: number, j: number): Place<T> & { after: boolean } {
  const there = new Set(now);
  const next = was.slice(j + 1).find((p) => there.has(p));
  const prev = next === undefined ? was.slice(0, i).reverse().find((p) => there.has(p)) : undefined;
  const el = next ?? prev ?? now[0];
  const after = prev !== undefined || (next === undefined && textNow(el) === '');
  return { el, offset: after ? textNow(el).length : 0, after };
}

/**
 * The selection `s`–`e` (in the order of the script; the same place = a caret) after the paragraphs `was` with `texts`
 * became `now`. An end whose paragraph is gone, or was moved away from the rest, goes to the nearest text still selected –
 * the selection gets shorter, it never takes in text that was not in it. All of it gone: a caret where it was. Null = not known.
 */
export function movedSelection<T>(was: readonly T[], texts: readonly string[], now: readonly T[], textNow: (x: T) => string, s: Place<T>, e: Place<T>): { s: Place<T>; e: Place<T> } | null {
  const i = was.indexOf(s.el);
  const j = was.indexOf(e.el);
  if (i < 0 || j < i || !now.length) return null;
  const first = now.indexOf(was[i]);
  const caret = i === j && s.offset === e.offset;
  if (caret && first >= 0) {
    const at = { el: s.el, offset: offsetAfter(texts[i], textNow(s.el), s.offset) };
    return { s: at, e: at };
  }

  // Mostly the selected paragraphs are all there, one after another, and the same one is after them.
  let whole = first >= 0;
  for (let k = i; whole && k <= j + 1; k++) whole = now[first + k - i] === was[k];
  const place = whole ? null : new Map(now.map((x, k) => [x, k]));
  const old = whole ? null : new Set(was);
  const there = (k: number) => !place || place.has(was[k]);

  /**
   * The stretch of the script paragraph `k` is in: one that is still there (`h`; -1 = the start of the script) with those gone
   * under it, and the same place now, with the new ones. As one text: a paragraph split, joined to the one above or deleted
   * from its middle is only a change of it.
   */
  const stretch = (k: number) => {
    let h = k;
    while (h >= 0 && !there(h)) h--;
    let m = h + 1;
    if (place) while (m < was.length && !place.has(was[m])) m++;
    const els: T[] = h < 0 ? [] : [was[h]];
    let next = h < 0 ? 0 : place ? place.get(was[h])! + 1 : -1;
    if (place) while (next < now.length && !old!.has(now[next])) els.push(now[next++]);
    const from = Math.max(h, 0);
    const before = texts.slice(from, m).join('\n');
    const after = els.map(textNow).join('\n');
    const same = before === after;
    // (Most of the script is another one: nothing of it is looked for.)
    if (!same && before.length + after.length > LONG && (m - from > 1 || els.length > 1)) {
      const mine = h >= 0 && i <= h && textNow(was[h]) === texts[h];
      const to = h < 0 ? 0 : textNow(was[h]).length;
      const [a, b] = mine ? [i === h ? s.offset : 0, j === h ? e.offset : to] : [to, to];
      return { h, m, next, same, a, b, end: to, find: (offset: number): Place<T> => ({ el: h < 0 ? now[0] : was[h], offset }) };
    }
    const at = (n: number, o: number) => texts.slice(from, n).reduce((x, t) => x + t.length + 1, 0) + o;
    // The part of the selection in it.
    const [x, y] = [i >= from && i < m ? at(i, s.offset) : 0, j >= from && j < m ? at(j, e.offset) : before.length];
    let [a, b] = movedRange(before, after, x, y);
    // Selected from a paragraph that is gone (or from the end of the one above it): only what is surely left of it. A new text
    // that looks like it, or one that was not selected, is never taken for it.
    const under = before.slice(h < 0 ? 0 : texts[h].length + 1);
    const joined = h >= 0 && after.startsWith(texts[h]) && after.endsWith(under) && after.length >= before.length - 1;
    if (!same && !joined && m - from > 1 && i >= from && i < m && (i > h || x === texts[h].length)) {
      const f = Math.max(x, leftFrom(before, after, x));
      if (f < y) [a, b] = [f, y].map((o) => after.length - before.length + o);
      // Nothing: from the text below on – or still from the end of the one above, when it was selected from there.
      else a = b = i > h ? after.length : movedRange(texts[h], after, x, x)[0];
    }
    const find = (o: number): Place<T> => {
      let n = 0;
      for (; n < els.length - 1 && o > textNow(els[n]).length; n++) o -= textNow(els[n]).length + 1;
      return { el: els[n], offset: o };
    };
    return { h, m, next, same, a, b, end: after.length, find };
  };

  const part = whole ? was.slice(i, j + 1).map((_, k) => i + k) : largest(was, texts, now, place!, s.offset, e.offset, i, j);
  if (!part) {
    // None of the selected paragraphs is there: maybe their words, in the one above or in new ones.
    const x = caret ? null : stretch(i);
    if (x && (x.a < x.b || x.a < x.end)) return { s: x.find(x.a), e: x.find(x.b) };
    const { el, offset } = gonePlace(was, now, textNow, i, j);
    const at = { el, offset };
    return { s: at, e: at };
  }

  const [a, b] = [part[0], part[part.length - 1]];
  const z = stretch(b);
  let from: Place<T> = { el: was[a], offset: 0 };
  // (An end whose paragraph is there, but was moved away: only what is left.)
  if (a === i || !there(i)) {
    const x = stretch(i);
    // Its paragraph joined to one above that is still right above the rest.
    const by = a === i || (x.h < i && x.next === place!.get(was[a]));
    if (by && x.same && a === i) from = s;
    else if (by && (a === i || x.a < x.end || (x.same && x.end))) from = x.find(x.a);
  }
  const to = z.same && b === j ? e : z.find(z.b);
  return from.el === to.el && to.offset < from.offset ? { s: from, e: from } : { s: from, e: to };
}

/**
 * The selected paragraphs still there and still together (their places in `was`, in the order they have now); of more such
 * parts one that was not moved, then the longest. New paragraphs may be among them, one that was there and not selected
 * never: cutting would take it. So one selected only from (up to) its middle is always the first (the last) of its part.
 */
function largest<T>(was: readonly T[], texts: readonly string[], now: readonly T[], place: ReadonlyMap<T, number>, so: number, eo: number, i: number, j: number): number[] | null {
  const here = was.flatMap((x, k) => (place.has(x) ? [k] : []));
  const stays = new Set([...lis(here.map((k) => place.get(was[k])!))].map((n) => here[n]));
  const old = new Map(was.map((x, k) => [x, k]));
  let best: number[] | null = null;
  let score = [-1, -1];
  let run: number[] = [];
  const done = () => {
    const size = run.reduce((n, k) => n + (k === j ? eo : texts[k].length) - (k === i ? so : 0), 0);
    const s = [size && run.some((k) => stays.has(k)) ? 1 : 0, size];
    if (run.length && (s[0] > score[0] || (s[0] === score[0] && s[1] > score[1]))) [best, score] = [run, s];
    run = [];
  };
  for (const x of now) {
    const k = old.get(x);
    if (k === undefined) continue;
    const selected = k >= i && k <= j;
    if (!selected || (k === i && so > 0)) done();
    if (selected) run.push(k);
    if (k === j && eo < texts[k].length) done();
  }
  done();
  return best;
}

/**
 * From where the end of `before` (of which nothing before `x` was selected) is surely still the end of `after`: whole words
 * that can't be those from before `x`.
 */
function leftFrom(before: string, after: string, x: number): number {
  const by = before.length - after.length;
  let f = before.length - sameEnd(before, after);
  let start = sameStart(before, after);
  // Only deleted from one place to another: all up to there is what was before it.
  const deleted = by >= 0 && start >= f - by;
  if (deleted) {
    // (A word that only starts the same is another one.)
    const same = /[\p{L}\p{N}]*$/u.exec(after.slice(0, start))![0].length;
    if (WORD.test((before[start] ?? '') + (after[start] ?? '')) && by + start - same >= f) start -= same;
    f = by + start;
  } else {
    // Written there too: nothing up to the last word here that was before it as well.
    const old = new Set(before.slice(0, x).toLowerCase().match(WORDS));
    const last = [...after.matchAll(WORDS)].reverse().find((w) => old.has(w[0].toLowerCase()));
    if (last) f = Math.max(f, by + last.index + last[0].length);
  }
  if (!deleted && WORD.test(after[f - by - 1] ?? '')) f += /^[\p{L}\p{N}]*/u.exec(before.slice(f))![0].length;
  return f + /^[^\p{L}\p{N}]*/u.exec(before.slice(f))![0].length;
}
