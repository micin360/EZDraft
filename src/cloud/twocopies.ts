/**
 * Two copies of one paragraph (returned from the stash by two people at once, #772): whether one of them has exactly the
 * text it was put into the script with, and what was done to the other one since. Only from the ids of the characters in
 * the shared text – a text is written whole when it is put there, its characters have the ids right after its own.
 */
import * as Y from 'yjs';

/** What was done to a text since it was `start` (all by the place in it). */
export interface Edits {
  /** Its characters deleted since. */
  dead: number[];
  /** Written in after the character `p` (-1 = before the first one), in order: ids and words. */
  put: { p: number; c: number; k: number; s: string }[];
}

const items = (yt: Y.Text): Y.Item[] => {
  const out: Y.Item[] = [];
  for (let it = (yt as unknown as Y.AbstractType<unknown>)._start; it; it = it.right) out.push(it);
  return out;
};

/** What was done to `yt` since it was put there as `start`; null = that is not (known to be) what it began as. */
export function editsSince(yt: Y.Text, start: string): Edits | null {
  const own = yt._item?.id;
  if (!own) return null;
  const list = items(yt);
  // Its first characters by their clocks: the place of each in `start`.
  const place = new Map<number, number>();
  const dead: number[] = [];
  let clock = own.clock + 1;
  for (const it of list.filter((x) => x.id.client === own.client).sort((a, b) => a.id.clock - b.id.clock)) {
    if (place.size + dead.length >= start.length) break;
    if (it.id.clock !== clock) return null;
    clock += it.length;
    const str = it.content instanceof Y.ContentString && !it.deleted ? it.content.str : null;
    if (str === null && !it.deleted) continue; // (formatting)
    for (let i = 0; i < it.length && place.size + dead.length < start.length; i++) {
      const p = place.size + dead.length;
      if (str === null) dead.push(p);
      else if (str[i] === start[p]) place.set(it.id.clock + i, p);
      else return null;
    }
  }
  if (place.size + dead.length < start.length) return null;
  const put: Edits['put'] = [];
  let at = -1;
  for (const it of list) {
    if (it.deleted || !(it.content instanceof Y.ContentString)) continue;
    let last: Edits['put'][number] | null = null;
    for (let i = 0; i < it.length; i++) {
      const p = it.id.client === own.client ? place.get(it.id.clock + i) : undefined;
      if (p === undefined) {
        if (last) last.s += it.content.str[i];
        else put.push((last = { p: at, c: it.id.client, k: it.id.clock + i, s: it.content.str[i] }));
        continue;
      }
      if (p <= at) return null;
      at = p;
      last = null;
    }
  }
  return { dead, put };
}

/**
 * Whether `yt` has the very text it was put there with. Something deleted in it may have been a part of that text:
 * then only when `known` (its text is known to be the one the paragraph had before).
 */
export function isUntouched(yt: Y.Text, known: (text: string) => boolean): boolean {
  const text = yt.toString();
  const e = editsSince(yt, text);
  return !!e && !e.dead.length && !e.put.length && (!items(yt).some((x) => x.deleted) || known(text));
}

/**
 * Does the same to `yt` (its text now is what the other one began as; in a transaction). Returns the characters put in:
 * of which ones (client, clock, how many) and their first clock here.
 */
export function redo(yt: Y.Text, { dead, put }: Edits): [number, number, number, number][] {
  const doc = yt.doc!;
  const done: [number, number, number, number][] = [];
  const gone = [...dead];
  // From the end: the places before stay as they are.
  const cutAfter = (p: number) => {
    while (gone.length && gone[gone.length - 1] > p) {
      const to = gone.pop()!;
      let from = to;
      while (gone.length && gone[gone.length - 1] === from - 1 && from - 1 > p) from = gone.pop()!;
      yt.delete(from, to + 1 - from); // (whole runs: never half of an emoji alone)
    }
  };
  for (const x of [...put].reverse()) {
    cutAfter(x.p);
    let k = Y.getState(doc.store, doc.clientID);
    yt.insert(x.p + 1, x.s, {}); // (its formatting comes after: `unionFormat`)
    for (const end = Y.getState(doc.store, doc.clientID); k < end; ) {
      const it = Y.getItem(doc.store, Y.createID(doc.clientID, k)) as Y.Item;
      if (it.content instanceof Y.ContentString) {
        done.push([x.c, x.k, x.s.length, k]);
        break;
      }
      k = it.id.clock + it.length;
    }
  }
  cutAfter(-1);
  return done;
}
