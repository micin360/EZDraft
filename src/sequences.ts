/**
 * Sequences of acts on the Beat Board (#253, D-142) – pure logic (no DOM, testable in Node).
 *
 * A sequence is a named section of one act (`beatBoard.canvas.seq`, synchronised as the `bseq`
 * collection): `s` minutes from the act's start, `l` minutes long. Anchored to the act, so resizing,
 * adding or moving acts never rewrites it; an act shorter than its sequence clips it (shown), a sequence
 * beyond the act's end is "outside" until the act grows again. A card belongs to a sequence by time:
 * its start in `[act start + s, act start + min(s + l, act length))`.
 *
 * Own edits never make sequences overlap (the UI refuses or clips to the free gap); an overlap made by two
 * people at once is allowed in the data, marked and fixed by hand – a card in both belongs to the earlier
 * one (by start, then id). A section that is unknown (`seq` undefined – a file of an older app) is never
 * written here: nothing in it is deleted on its behalf.
 */
import type { Beat, BeatBoardData, SeqEntry } from './types';
import { cleanSeqName, hasOwn, safeKey, SEQ_MAX, SEQ_MIN_LENGTH, uid } from './types';
import { actIndexAt, actRanges, sortBeats } from './story';

export interface SeqRange {
  id: string;
  entry: SeqEntry;
  actIndex: number;
  /** Absolute minutes on the timeline, clipped to the act. */
  start: number;
  end: number;
  /** The sequence lies beyond its (shortened) act's end: not shown on the timeline. */
  outside: boolean;
  /** Overlaps another sequence of its act (made by two people at once): marked, fixed by hand. */
  overlap: boolean;
}

const round = (n: number) => Math.round(n * 100) / 100 + 0;

/** The name shown for a sequence. */
export const seqName = (q: SeqEntry | undefined): string => q?.n || 'Bez názvu';

/** Every sequence of an act that exists, in time order (start, then id). */
export function seqRanges(b: BeatBoardData): SeqRange[] {
  const seq = b.canvas.seq;
  if (!seq) return [];
  const acts = actRanges(b);
  const index = new Map(acts.map((r) => [r.act.id, r]));
  const out: SeqRange[] = [];
  for (const id of Object.keys(seq)) {
    const q = seq[id];
    const r = index.get(q.a);
    if (!r) continue;
    const start = Math.min(r.end, r.start + q.s);
    const end = Math.min(r.end, r.start + q.s + q.l);
    out.push({ id, entry: q, actIndex: r.index, start, end, outside: end <= start, overlap: false });
  }
  out.sort((x, y) => x.start - y.start || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  for (let i = 0; i < out.length; i++)
    for (let j = i + 1; j < out.length; j++) {
      const a = out[i];
      const c = out[j];
      if (a.actIndex !== c.actIndex || a.outside || c.outside) continue;
      if (c.start < a.end && a.start < c.end) a.overlap = c.overlap = true;
    }
  return out;
}

/** The sequence a card belongs to (null = none): the earliest of its act's sequences covering its start. */
export function seqOfBeat(b: BeatBoardData, beat: Beat, ranges = seqRanges(b)): string | null {
  const act = actIndexAt(b, beat.start);
  for (const r of ranges) if (r.actIndex === act && !r.outside && beat.start >= r.start && beat.start < r.end) return r.id;
  return null;
}

export interface SeqGroup {
  /** null = cards directly under the act (outside any sequence). */
  id: string | null;
  name: string | null;
  beats: Beat[];
}

/**
 * The cards of act `actIndex` (`beats`, any order) in groups by time: each sequence of the act (also an
 * empty one) and the runs of cards outside sequences, in story order.
 */
export function groupBySequence(b: BeatBoardData, actIndex: number, beats: Beat[], ranges = seqRanges(b)): SeqGroup[] {
  const seqs = ranges.filter((r) => r.actIndex === actIndex && !r.outside);
  const groups: SeqGroup[] = [];
  const byId = new Map<string, SeqGroup>();
  let next = 0;
  const emitUpTo = (t: number) => {
    while (next < seqs.length && seqs[next].start <= t) {
      const g: SeqGroup = { id: seqs[next].id, name: seqName(seqs[next].entry), beats: [] };
      groups.push(g);
      byId.set(g.id!, g);
      next++;
    }
  };
  for (const beat of sortBeats(b, beats)) {
    emitUpTo(beat.start);
    const sid = seqOfBeat(b, beat, ranges);
    const g = sid ? byId.get(sid) : undefined;
    if (g) g.beats.push(beat);
    else {
      const last = groups[groups.length - 1];
      if (last && last.id === null) last.beats.push(beat);
      else groups.push({ id: null, name: null, beats: [beat] });
    }
  }
  emitUpTo(Infinity);
  return groups;
}

/**
 * The free gap of act `actId` around `t` (minutes from the act's start), ignoring sequence `except`:
 * [lo, hi] between the neighbouring sequences (overlapping ones aside) and the act's ends; null when `t`
 * lies inside another sequence or beyond the act.
 */
export function freeGap(b: BeatBoardData, actId: string, t: number, except?: string): [number, number] | null {
  const act = b.acts.find((a) => a.id === actId);
  if (!act || t < 0 || t >= act.length) return null;
  let lo = 0;
  let hi = act.length;
  for (const [id, q] of Object.entries(b.canvas.seq ?? {})) {
    if (id === except || q.a !== actId) continue;
    const e = q.s + q.l;
    if (t >= q.s && t < e) return null;
    if (e <= t) lo = Math.max(lo, e);
    else if (q.s > t) hi = Math.min(hi, q.s);
  }
  return [lo, hi];
}

/**
 * Adds a sequence to act `actId` from `start` (minutes from the act's start), at most `length` long – clipped
 * to the free gap. Returns its id, or null: the section is unknown, the limit is reached, the act is gone or
 * there is no room (inside another sequence, less than the minimum length left).
 */
export function addSequence(b: BeatBoardData, actId: string, start: number, length: number, name = ''): string | null {
  // A file of an older app has no section: the first sequence makes it known (as links, chronology). A shared
  // project with an unknown section is protected by the canvas lock (the board never edits then, D-090).
  const seq = b.canvas.seq ?? {};
  if (Object.keys(seq).length >= SEQ_MAX) return null;
  const s = round(Math.max(0, start));
  const gap = freeGap(b, actId, s);
  if (!gap) return null;
  const l = round(Math.min(length, gap[1] - s));
  if (l < SEQ_MIN_LENGTH) return null;
  const id = 'q' + uid();
  const n = cleanSeqName(name);
  seq[id] = n ? { a: actId, s, l, n } : { a: actId, s, l };
  b.canvas.seq = seq; // made known only by a sequence really added
  return id;
}

/**
 * Moves / resizes a sequence within its act: start and end clipped to the free gap it is in now (its
 * non-overlapping neighbours and the act's ends), at least the minimum length. The same length = a move
 * (the length is kept, the start stops at a neighbour). A sequence reaching past the end of a shortened act
 * keeps its stored length: it is never moved back or cut by a step towards the end (#253 G4) – it only
 * moves / shrinks the other way. False when nothing changed.
 */
export function setSeqSpan(b: BeatBoardData, id: string, start: number, length: number): boolean {
  const q = b.canvas.seq && safeKey(id) && hasOwn(b.canvas.seq, id) ? b.canvas.seq[id] : undefined;
  const act = q && b.acts.find((a) => a.id === q.a);
  if (!q || !act) return false;
  const A = act.length;
  let lo = 0;
  let hiN = Infinity; // the next neighbour's start
  for (const [oid, o] of Object.entries(b.canvas.seq!)) {
    if (oid === id || o.a !== q.a) continue;
    const e = o.s + o.l;
    if (e <= q.s) lo = Math.max(lo, e);
    else if (o.s >= q.s + q.l) hiN = Math.min(hiN, o.s);
    // an overlapping one (made by two people at once) is left aside: marked, fixed by hand
  }
  if (Math.min(hiN, A) - lo < SEQ_MIN_LENGTH) return false;
  const clamp = (v: number, a: number, z: number) => Math.max(a, Math.min(v, z));
  let s: number;
  let l: number;
  if (length === q.l) {
    // A move keeps the length (as far as the gap allows): the start stops at the neighbour or where the
    // end meets the act's end – or stays, when it already lies past it.
    l = round(Math.min(q.l, hiN - lo));
    s = round(clamp(start, lo, Math.min(hiN - l, Math.max(q.s, A - l), A - SEQ_MIN_LENGTH)));
  } else {
    s = round(clamp(start, lo, Math.min(hiN, A) - SEQ_MIN_LENGTH));
    l = round(clamp(length, SEQ_MIN_LENGTH, Math.min(hiN - s, Math.max(q.l, A - s))));
  }
  if (s === q.s && l === q.l) return false;
  q.s = s;
  q.l = l;
  return true;
}

/** Renames a sequence (empty = no name). False when nothing changed. */
export function renameSequence(b: BeatBoardData, id: string, name: string): boolean {
  const q = b.canvas.seq && safeKey(id) && hasOwn(b.canvas.seq, id) ? b.canvas.seq[id] : undefined;
  if (!q) return false;
  const n = cleanSeqName(name);
  if ((q.n ?? '') === n) return false;
  if (n) q.n = n;
  else delete q.n;
  return true;
}

/** Deletes a sequence (its cards stay). False when there was none. */
export function removeSequence(b: BeatBoardData, id: string): boolean {
  if (!b.canvas.seq || !safeKey(id) || !hasOwn(b.canvas.seq, id)) return false;
  delete b.canvas.seq[id];
  return true;
}
