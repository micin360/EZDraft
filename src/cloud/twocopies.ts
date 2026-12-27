/**
 * Two copies of one paragraph (returned from the stash by two people at once, #772): whether one of them has exactly the
 * text it was put into the script with, and what was done to the other one since. Only from the ids of the characters in
 * the shared text – a text is written whole when it is put there: its characters have the ids right after its own, and
 * something else is written after them (`blockToMap`), so what is typed later never goes on from there.
 */
import * as Y from 'yjs';
import type { Span } from '../textmarks';

/** Of a character put in from elsewhere (`w:` marks): the first one it is a copy of; of any other one itself. */
export type Root = (id: string) => string;

interface Letter {
  c: number;
  k: number;
  s: string;
}
/** What was done to a text since it was `start`. */
export interface Edits {
  /** Where its characters are in the text now, -1 = deleted. */
  at: number[];
  /** The text now: the place of each character in `start`, -1 = written in since. */
  now: (Letter & { p: number })[];
  /** How long the text it was put there with may have been (more than `start`: something after it is deleted, its formatting or text). */
  most: number;
}

const items = (yt: Y.Text): Y.Item[] => {
  const out: Y.Item[] = [];
  for (let it = (yt as unknown as Y.AbstractType<unknown>)._start; it; it = it.right) out.push(it);
  return out;
};
const lettersOf = (yt: Y.Text): Letter[] =>
  items(yt).flatMap((it) => {
    const str = !it.deleted && it.content instanceof Y.ContentString ? it.content.str : '';
    return Array.from({ length: str.length }, (_, i) => ({ c: it.id.client, k: it.id.clock + i, s: str[i] }));
  });

/** What was done to `yt` since it was put there as `start`; null = that is not (known to be) what it began as. */
export function editsSince(yt: Y.Text, start: string): Edits | null {
  const own = yt._item?.id;
  if (!own) return null;
  // Its first characters by their clocks: the place of each in `start`. No other one may follow them.
  const place = new Map<number, number>();
  let n = 0;
  let clock = own.clock + 1;
  for (const it of items(yt).filter((x) => x.id.client === own.client).sort((a, b) => a.id.clock - b.id.clock)) {
    if (it.id.clock !== clock) break;
    clock += it.length;
    const str = it.content instanceof Y.ContentString && !it.deleted ? it.content.str : null;
    if (str === null && !it.deleted) continue; // (formatting)
    for (let i = 0; i < it.length; i++, n++) {
      if (str !== null && (n >= start.length || str[i] !== start[n])) return null;
      if (str !== null) place.set(it.id.clock + i, n);
    }
  }
  if (n < start.length) return null;
  const at = Array.from({ length: start.length }, () => -1);
  const now = lettersOf(yt).map((x) => ({ ...x, p: x.c === own.client ? place.get(x.k) ?? -1 : -1 }));
  let last = -1;
  for (const [i, x] of now.entries()) {
    if (x.p < 0) continue;
    if (x.p <= last) return null;
    at[(last = x.p)] = i;
  }
  return { at, now, most: n };
}

/** The characters of `yt`, also the deleted ones, by what they are copies of: whether each is there. */
const lettersIn = (yt: Y.Text, root: Root): Map<string, boolean> => {
  const out = new Map<string, boolean>();
  for (const it of items(yt)) {
    if (!(it.content instanceof Y.ContentString) && !it.deleted) continue;
    for (let i = 0; i < it.length; i++) {
      const id = root(`${it.id.client}:${it.id.clock + i}`);
      out.set(id, !it.deleted || !!out.get(id));
    }
  }
  return out;
};

/**
 * The very text `yt` was put there with when nobody has written into it – but what `other` has too (put into both of
 * them from a third copy). Null = somebody has.
 */
export function untouched(yt: Y.Text, other: Y.Text, root: Root): string | null {
  const there = lettersIn(other, root);
  // (Something the other one has too deleted here.)
  for (const [id, is] of lettersIn(yt, root)) if (!is && there.get(id)) return null;
  const own = lettersOf(yt).filter((x) => root(`${x.c}:${x.k}`) === `${x.c}:${x.k}` || !there.has(root(`${x.c}:${x.k}`)));
  const start = own.map((x) => x.s).join('');
  const e = editsSince(yt, start);
  if (!e || e.at.includes(-1) || e.at.length !== own.length || own.some((x, i) => e.now[e.at[i]].k !== x.k)) return null;
  return start;
}

/** The formatting of the text `start`, over the text it is now. */
export function carried(spans: readonly Span[], { at }: Edits): Span[] {
  return spans.flatMap((m) => {
    const out: Span[] = [];
    for (let p = m.s; p < Math.min(m.e, at.length); p++) {
      const last = out[out.length - 1];
      if (at[p] < 0) continue;
      if (last && last.e === at[p]) last.e++;
      else out.push({ ...m, s: at[p], e: at[p] + 1 });
    }
    return out;
  });
}

/**
 * What was done to `from` since it was `start` is done to `to`, put there with the same text (in a transaction). Returns
 * the characters put in: of which ones (client, clock, how many) and their first clock here; null = it can't be.
 */
export function redo(from: Y.Text, to: Y.Text, start: string, root: Root): [number, number, number, number][] | null {
  const [a, b] = [editsSince(from, start), editsSince(to, start)];
  if (!a || !b || b.at.includes(-1)) return null;
  const doc = to.doc!;
  const there = new Map(b.now.flatMap((x, i) => (x.p < 0 ? [[root(`${x.c}:${x.k}`), i] as const] : [])));
  // The ones missing there, each after the one before it.
  const put = new Map<number, Letter[]>();
  let at = -1;
  for (const x of a.now) {
    const i = x.p >= 0 ? b.at[x.p] : there.get(root(`${x.c}:${x.k}`));
    if (i !== undefined) at = Math.max(at, i);
    else put.set(at, [...(put.get(at) ?? []), x]);
  }
  const has = lettersIn(from, root);
  const goes = b.now.map((x) => (x.p >= 0 ? a.at[x.p] < 0 : has.get(root(`${x.c}:${x.k}`)) === false));
  const done: [number, number, number, number][] = [];
  // From the end: the places before stay as they are.
  for (let i = b.now.length - 1; i >= -1; i--) {
    const runs: Letter[] = [];
    for (const x of put.get(i) ?? []) {
      const last = runs[runs.length - 1];
      if (last && last.c === x.c && last.k + last.s.length === x.k) last.s += x.s;
      else runs.push({ c: x.c, k: x.k, s: x.s });
    }
    for (const x of runs.reverse()) {
      let k = Y.getState(doc.store, doc.clientID);
      to.insert(i + 1, x.s, {}); // (its formatting comes after: `unionFormat`)
      for (const end = Y.getState(doc.store, doc.clientID); k < end; ) {
        const it = Y.getItem(doc.store, Y.createID(doc.clientID, k)) as Y.Item;
        if (it.content instanceof Y.ContentString) {
          done.push([x.c, x.k, x.s.length, k]);
          break;
        }
        k = it.id.clock + it.length;
      }
    }
    if (i < 0 || !goes[i]) continue;
    // (Whole runs: never half of an emoji alone.)
    const last = i;
    while (i > 0 && goes[i - 1] && !put.has(i - 1)) i--;
    to.delete(i, last + 1 - i);
  }
  return done;
}
