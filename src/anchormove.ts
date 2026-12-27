/**
 * Marks of the script's text go with it (#790): a ScriptNote, a citation and a mark of the scene breakdown hold an
 * element, a place in it and the words there. When an edit moves text to another element – Enter, a join, a paste into
 * the middle – the step of the editor says exactly which characters went where, and the marks on them follow in the
 * same step of Zpět / Znovu. Never a search for similar text around: what is in doubt stays where it is.
 *
 * Pure logic (no DOM).
 */
import { stableStringify } from './cloud/engine';
import { anchorCite, placeOf, type Place } from './research';
import type { Project } from './types';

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

type Mark = Place & { id: string };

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
    const part: Place = { blockId: x.to, start: x.at + start - x.start, end: x.at + end - x.start, quote: text.slice(start, end) };
    const last = parts[parts.length - 1];
    // (A few words deleted inside it: what was before and after them is together.)
    if (last && last.blockId === part.blockId && last.end === part.start) Object.assign(last, { end: part.end, quote: last.quote + part.quote });
    else parts.push(part);
  }
  // Of a mark cut in two the part that has more of it, the first of two the same: it never covers any other words.
  const best = parts.reduce<Place | null>((a, b) => (a && a.end - a.start >= b.end - b.start ? a : b), null);
  if (!best || (m.quote && !best.quote.trim())) return null;
  return m.quote ? best : { ...best, quote: '' };
}

/** Every mark of the project put where `f` says (null = left as it is). */
function putMarks(p: Project, f: (key: string, m: Mark) => Place | null): boolean {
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

/** A move done: takes it back (true = a mark changed). */
export type MoveBack = (p: Project) => boolean;

/**
 * The marks follow a move of text. The result takes them back with it: each exactly where it was, one made since on the
 * moved text goes back with that text; one changed meanwhile (a collaborator) stays.
 */
export function moveMarks(p: Project, move: TextMove): { changed: boolean; back: MoveBack } {
  const log = new Map<string, { was: Place; now: Place }>();
  const changed = putMarks(p, (key, m) => {
    if (!move.was.has(m.blockId)) return null;
    const to = placeAfter(m, move.was, move.pieces);
    log.set(key, { was: placeOf(m), now: to ?? placeOf(m) });
    return to;
  });
  const back = move.pieces.map((x) => ({ from: x.to, start: x.at, end: x.at + x.end - x.start, to: x.from, at: x.start }));
  return {
    changed,
    back: (q) =>
      putMarks(q, (key, m) => {
        const l = log.get(key);
        if (!l) return move.now.has(m.blockId) ? placeAfter(m, move.now, back) : null;
        return m.blockId === l.now.blockId && m.quote === l.now.quote ? l.was : null;
      }),
  };
}
