/**
 * Marks of the script's text go with it (#790): a ScriptNote, a citation and a mark of the scene breakdown hold an
 * element, a place in it and the words there. When an edit moves text to another element – Enter, a join, a paste into
 * the middle – the step of the editor says exactly which characters went where, and the marks on them follow in the
 * same step of Zpět / Znovu. Never a search for similar text around: what is in doubt stays where it is.
 *
 * Pure logic (no DOM).
 */
import { stableStringify } from './cloud/engine';
import { anchorCite, placeOf, rememberPlaces, type Place } from './research';
import { changedPlaces, diffText } from './textmarks';
import { textDiff } from './textdiff';
import type { Block, Project } from './types';

/** The characters `start`–`end` of the element `from` are now in `to`, from `at` on. */
export interface TextPiece {
  from: string;
  start: number;
  end: number;
  to: string;
  at: number;
}
/** An edit that moved text: the texts of the elements it touched before and after it, and what stayed of them, in the script's order. */
export interface TextMove {
  was: ReadonlyMap<string, string>;
  now: ReadonlyMap<string, string>;
  pieces: readonly TextPiece[];
}

export type Mark = Place & { id: string };

/** Where a mark of a text `was` is after the move; null = nothing of its words is left, or it is not known where they are. */
export function placeAfter(m: Place, was: ReadonlyMap<string, string>, pieces: readonly TextPiece[]): Place | null {
  const text = was.get(m.blockId);
  const at = text === undefined ? null : anchorCite(text, m);
  if (text === undefined || !at) return null;
  const parts: Place[] = [];
  for (const x of pieces) {
    if (x.from !== m.blockId) continue;
    const [start, end] = [Math.max(at.start, x.start), Math.min(at.end, x.end)];
    if (start > end) continue;
    parts.push({ blockId: x.to, start: x.at + start - x.start, end: x.at + end - x.start, quote: text.slice(start, end) });
  }
  // Of a mark cut in two the part that has more of it, the first of two the same: it never covers any other words.
  const best = parts.reduce<Place | null>((a, b) => (a && a.end - a.start >= b.end - b.start ? a : b), null);
  if (!best || (m.quote && !best.quote.trim())) return null;
  return m.quote ? best : { ...best, quote: '' };
}

/**
 * A mark of the text `a` in the text `b`, which differs in one place (what a collaborator wrote since). A mark in the changed
 * place, or one whose words are not there: left as it is.
 */
export function shifted(m: Place, a: string | undefined, b: string | undefined): Place {
  if (a === undefined || b === undefined || a === b) return m;
  const at = anchorCite(a, m);
  if (!at) return m;
  const most = Math.min(a.length, b.length);
  let [pre, suf] = [0, 0];
  while (pre < most && a[pre] === b[pre]) pre++;
  while (suf < most - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  if (at.end <= pre) return { ...m, ...at };
  const d = b.length - a.length;
  return at.start >= a.length - suf ? { ...m, start: at.start + d, end: at.end + d } : m;
}

/** Where the words of a mark are after an edit. */
export interface Carried {
  start: number;
  /** The edit could as well be at the other side of them (the same words written beside them): then they are here. */
  alt?: number;
  /** One place of the text was edited, not beside the words. */
  sure: boolean;
}

/**
 * The words of a mark (`quote`, at `start` of the text `a`) in the text `b` (#805): moved by what was written or deleted
 * before them, never looked for. `caret` = where the caret is in `b` after an edit made at it: it tells two same places
 * apart (asked for only then). null = the edit reached the words themselves.
 */
export function carry(start: number, end: number, quote: string, a: string, b: string, caret?: () => number | undefined): Carried | null {
  const d = b.length - a.length;
  const side = (p: number, oldEnd: number): number | null => {
    const to = oldEnd <= start ? start + d : p >= end ? start : null;
    return to !== null && b.startsWith(quote, to) ? to : null;
  };
  // The same edit may sit further to the left among repeated characters.
  const g = textDiff(a, b);
  let k = 0;
  while (k < g.p && a[g.p - k - 1] === a[g.oldEnd - k - 1] && b[g.p - k - 1] === b[g.newEnd - k - 1]) k++;
  if (k && caret) {
    const c = caret();
    const at = diffText(a, b, c);
    const to = at.newEnd === c ? side(at.p, at.oldEnd) : null;
    if (to !== null) return { start: to, sure: true };
  }
  const found = [...new Set([side(g.p, g.oldEnd), side(g.p - k, g.oldEnd - k)])].filter((x): x is number => x !== null);
  if (found.length === 2) return { start, alt: found.find((x) => x !== start), sure: false };
  if (found.length) return { start: found[0], sure: true };
  // Edited in more places at once (a step of Zpět, a replacement, a collaborator): between two of them.
  let to = start;
  for (const h of changedPlaces(a, b) ?? [{ a: 0, ae: a.length, b: 0, be: b.length }]) {
    const x = textDiff(a.slice(h.a, h.ae), b.slice(h.b, h.be));
    if (h.a + x.oldEnd <= start) to += h.be - h.b - (h.ae - h.a);
    else if (h.a + x.p < end) return null;
  }
  return b.startsWith(quote, to) ? { start: to, sure: false } : null;
}

/** Every mark of the project put where `f` says (null = left as it is). */
export function putMarks(p: Project, f: (key: string, m: Mark) => Place | null): boolean {
  let changed = false;
  const next = <T extends Mark>(kind: string, m: T): T => {
    const to = f(`${kind}:${m.id}`, m);
    if (!to || stableStringify(to) === stableStringify(placeOf(m))) return m;
    changed = true;
    return { ...m, ...to };
  };
  // (A note is written into, as when it is found again after an edit of its paragraph: its open dialog holds it.)
  for (const n of p.notes) Object.assign(n, next('note', n));
  // (Lists of their own: steps of other histories may hold the old ones.)
  if (p.research?.cites.length) p.research.cites = p.research.cites.map((c) => next('cite', c));
  if (p.bible.marks?.length) p.bible.marks = p.bible.marks.map((m) => next('mark', m));
  return changed;
}

/** The script when a step is made and after it. */
export interface Scripts {
  now: readonly Block[];
  next: readonly Block[];
}
/** A move done: takes it back (true = a mark changed). */
export type MoveBack = (p: Project, on?: Scripts) => boolean;

/**
 * The marks follow a move of text. The result takes them back with it: each exactly where it was, one made since on the
 * moved text goes back with that text; one changed meanwhile (a collaborator) stays. `on`: the scripts of a step of Znovu /
 * Zpět – what a collaborator wrote into the paragraphs since then is counted with.
 */
export function moveMarks(p: Project, move: TextMove, on?: Scripts): { changed: boolean; back: MoveBack; placed: Set<string> } {
  /** The marks whose place is for the text after the last move (or the last one taken back). */
  const placed = new Set<string>();
  const put = (f: (key: string, m: Mark) => Place | null) => (q: Project) => {
    placed.clear();
    return putMarks(q, (key, m) => {
      const to = f(key, m);
      if (to) placed.add(key);
      return to;
    });
  };
  const log = new Map<string, { was: Place; now: Place; stays: boolean; slid: boolean }>();
  /** Only the end of these paragraphs is left, at their start (#804): its marks did move. */
  const slid = new Set(move.pieces.filter((x) => x.from === x.to && x.at === 0 && x.start > 0 && x.end > x.start).map((x) => x.from));
  const text = (blocks: readonly Block[] | undefined, id: string) => blocks?.find((b) => b.id === id)?.text;
  /** A mark through the pieces, from the texts `a` to the texts `b`. */
  const through = (m: Place, a: ReadonlyMap<string, string>, pieces: readonly TextPiece[], b: ReadonlyMap<string, string>, s?: Scripts): Place | null => {
    const to = placeAfter(shifted(placeOf(m), text(s?.now, m.blockId), a.get(m.blockId)), a, pieces);
    return to && shifted(to, b.get(to.blockId), text(s?.next, to.blockId));
  };
  /** A mark on such an end in a step of Zpět / Znovu: as far from the end of the paragraph as it is now, whatever a collaborator wrote there. */
  const slide = (m: Place, s?: Scripts): Place | null => {
    const [a, b] = [text(s?.now, m.blockId), text(s?.next, m.blockId)];
    if (!slid.has(m.blockId) || a === undefined || b === undefined || !(b.endsWith(a) || a.endsWith(b))) return null;
    const [start, end] = [m.start + b.length - a.length, m.end + b.length - a.length];
    return start >= 0 && a.slice(m.start, m.end) === m.quote ? { ...placeOf(m), start, end } : null;
  };
  const changed = put((key, m) => {
    if (!move.was.has(m.blockId)) return null;
    const end = slide(m, on);
    const to = end ?? through(m, move.was, move.pieces, move.now, on);
    // Whole in its paragraph: its text did not move – a step taken back or made again does not touch the mark. (The first
    // time only its place is made exact: a citation's may be from before what was typed, and the same words joined there now.)
    const whole = to?.blockId === m.blockId && to.quote === m.quote;
    const stays = whole && !slid.has(m.blockId);
    log.set(key, { was: placeOf(m), now: to ?? placeOf(m), stays, slid: whole && !stays });
    // (A collaborator wrote before the cut as well: it goes on with its text, `markfollow.ts`.)
    if (stays || (whole && on && !end)) return on ? null : to;
    if (to && to.blockId !== m.blockId) rememberPlaces(m.id, placeOf(m), to);
    return to;
  })(p);
  const back = move.pieces.map((x) => ({ from: x.to, start: x.at, end: x.at + x.end - x.start, to: x.from, at: x.start }));
  // (What the paragraphs were when the marks of the log were put.)
  const was = (id: string) => text(on?.now, id) ?? move.was.get(id);
  return {
    changed,
    placed,
    back: (q, s) =>
      put((key, m) => {
        const l = log.get(key);
        const end = l?.slid ? slide(m, s) : null;
        if (end) return end;
        if (!l) return move.now.has(m.blockId) ? through(m, move.now, back, move.was, s) : null;
        const next = text(s?.next, l.was.blockId);
        const to = !l.stays && m.blockId === l.now.blockId && m.quote === l.now.quote ? shifted(l.was, was(l.was.blockId), next) : null;
        // (Written on both sides of it since: it goes on with its text, `markfollow.ts`.)
        return to && l.slid && next !== undefined && next.slice(to.start, to.end) !== to.quote ? null : to;
      })(q),
  };
}
