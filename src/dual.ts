/**
 * Dual dialogue (#350, D-170): two speeches side by side. The data is one mark on the cue of the second
 * speech (`Block.dual = 1`, Fountain's „^“): it stands in the right column next to the speech right before
 * it. A mark that has no such speech before it (or would make a third column) is ignored – the speech is
 * shown as usual, nothing is deleted. Working notes (#341, D-165) never break a speech: one inside or right
 * after a speech belongs to its column, as the pagination leaves them out.
 *
 * Pure (no DOM): the pairs, what „Udělat / Zrušit dvojitý“ changes and the geometry of the columns. The
 * pagination (paginate.ts), the editor and the print lay them out.
 */
import type { Block, ElementType } from './types';

/** A pair: the left speech [start, mid), the right one [mid, end) – `mid` is the marked cue. */
export interface DualPair {
  start: number;
  mid: number;
  end: number;
}

/**
 * The columns inside the 6″ text column (inches from its left edge): the left one from 0, the right one from
 * DUAL_RIGHT, each DUAL_COL wide; the elements of a speech indented inside their column.
 */
export const DUAL_COL = 2.9;
export const DUAL_RIGHT = 3.1;
export const DUAL_GEOMETRY: Readonly<Record<'character' | 'parenthetical' | 'dialogue', { indent: number; width: number }>> = {
  character: { indent: 0.9, width: 2.0 },
  parenthetical: { indent: 0.3, width: 2.2 },
  dialogue: { indent: 0, width: 2.8 },
};

/** Characters on a line of an element in a column (10 per inch). */
export function dualWidth(t: ElementType): number {
  const g = (DUAL_GEOMETRY as Record<string, { width: number } | undefined>)[t];
  return Math.floor((g?.width ?? DUAL_COL) * 10);
}

/** Inside a speech after its cue: parentheticals, dialogue and working notes. */
const inSpeech = (t: ElementType): boolean => t === 'parenthetical' || t === 'dialogue' || t === 'note';

/** The index after the speech whose cue is at `c`. */
export function speechEnd(blocks: readonly Pick<Block, 'type'>[], c: number): number {
  let e = c + 1;
  while (e < blocks.length && inSpeech(blocks[e].type)) e++;
  return e;
}

/** The speech the element at `i` is part of ([start, end), start = its cue); none = null. */
export function speechAt(blocks: readonly Pick<Block, 'type'>[], i: number): { start: number; end: number } | null {
  if (i < 0 || i >= blocks.length) return null;
  let c = i;
  while (c >= 0 && inSpeech(blocks[c].type)) c--;
  if (c < 0 || blocks[c].type !== 'character') return null;
  return { start: c, end: speechEnd(blocks, c) };
}

/** The pairs of the script, in order. */
export function dualPairs(blocks: readonly Pick<Block, 'type' | 'dual'>[]): DualPair[] {
  const out: DualPair[] = [];
  let prev: { start: number; end: number; right: boolean } | null = null;
  for (let i = 0; i < blocks.length; ) {
    if (blocks[i].type !== 'character') {
      i++;
      continue;
    }
    const end = speechEnd(blocks, i);
    const right: boolean = blocks[i].dual === 1 && !!prev && prev.end === i && !prev.right;
    if (right) out.push({ start: prev!.start, mid: i, end });
    prev = { start: i, end, right };
    i = end;
  }
  return out;
}

/** The column of every element of a pair ('l' / 'r'), the rest undefined. */
export function dualSides(blocks: readonly Pick<Block, 'type' | 'dual'>[], pairs = dualPairs(blocks)): ('l' | 'r' | undefined)[] {
  const out: ('l' | 'r' | undefined)[] = new Array(blocks.length);
  for (const p of pairs) for (let i = p.start; i < p.end; i++) out[i] = i < p.mid ? 'l' : 'r';
  return out;
}

/**
 * What „Udělat dvojitý“ / „Zrušit dvojitý“ does for the caret or a selection from element `a` to `b`: in a
 * pair = break it; across two speeches one right after the other = pair them; in one speech = pair it with
 * the speech right before it (it goes right), else with the one right after it. `cue` = the index of the
 * cue whose mark changes; nothing possible = null.
 */
export function dualToggle(blocks: readonly Pick<Block, 'type' | 'dual'>[], a: number, b = a): { cue: number; make: boolean } | null {
  if (b < a) [a, b] = [b, a];
  const pairs = dualPairs(blocks);
  const pairOf = (i: number) => pairs.find((p) => i >= p.start && i < p.end);
  const pa = pairOf(a) ?? pairOf(b);
  if (pa) return { cue: pa.mid, make: false };
  const sa = speechAt(blocks, a);
  if (!sa) return null;
  const sb = speechAt(blocks, b);
  if (sb && sb.start !== sa.start) return sb.start === sa.end ? { cue: sb.start, make: true } : null;
  if (b >= sa.end) return null; // the selection goes on beyond the speech into other text
  const before = sa.start > 0 ? speechAt(blocks, sa.start - 1) : null;
  // Never a third column: a speech already in a pair takes no other.
  if (before && before.end === sa.start && !pairOf(before.start)) return { cue: sa.start, make: true };
  if (sa.end < blocks.length && blocks[sa.end].type === 'character' && !pairOf(sa.end)) return { cue: sa.end, make: true };
  return null;
}

/** Why „Udělat dvojitý“ can't be used here (the tooltip of the disabled button). */
export const DUAL_HINT = 'Kurzor dejte do repliky, která má těsně před sebou nebo za sebou další repliku, nebo vyberte dvě repliky za sebou.';
