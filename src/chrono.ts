/**
 * Story chronology (#167, D-119) – pure logic (no DOM, testable in Node).
 *
 * The order in which things happen in the story's world (flashbacks, non-linear telling) against the
 * order of the script (the timeline). Kept apart from the beats in `beatBoard.canvas.chrono`
 * (synchronised as the `bchr` collection): `{ [beatId]: { o: order key, l?: label } }`. A missing
 * section is UNKNOWN (a file of an older app version): nothing is deleted on its behalf (D-056).
 *
 * Order keys are fractional: a string between its neighbours, so a move writes one card only and two
 * people moving different cards never renumber each other. No card has a key until the user first
 * orders the chronology: until then it is the story order (nothing saved).
 *
 * This module imports nothing of story.ts / links.ts (they import it).
 */
import type { Beat, BeatBoardData, ChronoEntry } from './types';
import { cleanChronoLabel, hasOwn, KEY_DIGITS, safeKey } from './types';

export { CHRONO_LABEL_MAX, cleanChrono, cleanChronoLabel, isKey, KEY_DIGITS, KEY_MAX } from './types';
const BASE = KEY_DIGITS.length;


const digit = (c: string | undefined) => (c === undefined ? 0 : KEY_DIGITS.indexOf(c));

/**
 * A key strictly between `a` and `b` (null = no bound). Keys never end with the lowest digit, so there
 * is always room between two of them. Throws when a ≥ b (a broken order – callers never pass one).
 */
export function keyBetween(a: string | null, b: string | null): string {
  if (a !== null && b !== null && a >= b) throw new Error(`keyBetween: ${a} >= ${b}`);
  return mid(a ?? '', b);
}

function mid(a: string, b: string | null): string {
  if (b !== null) {
    // A common prefix (a padded with the lowest digit) stays.
    let n = 0;
    while (n < b.length && (a[n] ?? KEY_DIGITS[0]) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + mid(a.slice(n), b.slice(n));
  }
  const da = digit(a[0]);
  const db = b !== null ? digit(b[0]) : BASE;
  if (db - da > 1) return KEY_DIGITS[Math.round((da + db) / 2)];
  // Neighbouring digits: b's first digit alone fits if b goes on; else a's digit and something above a's rest.
  if (b !== null && b.length > 1) return b[0];
  return KEY_DIGITS[da] + mid(a.slice(1), null);
}

/** `n` keys in order between `a` and `b`, as short as possible (by halving, not one after another). */
export function keysBetween(a: string | null, b: string | null, n: number): string[] {
  if (n <= 0) return [];
  if (n === 1) return [keyBetween(a, b)];
  const m = keyBetween(a, b);
  const left = Math.floor((n - 1) / 2);
  return [...keysBetween(a, m, left), m, ...keysBetween(m, b, n - 1 - left)];
}

/** Story order (as story.ts sortBeats – not imported, story.ts imports this module). */
function storyOrder(b: BeatBoardData): Beat[] {
  const lane = new Map(b.lanes.map((l, i) => [l.id, i]));
  return [...b.beats].sort((x, y) => x.start - y.start || (lane.get(x.laneId) ?? 0) - (lane.get(y.laneId) ?? 0) || (x.id < y.id ? -1 : 1));
}

const entryOf = (b: BeatBoardData, id: string): ChronoEntry | undefined => {
  const c = b.canvas.chrono;
  return c && safeKey(id) && hasOwn(c, id) ? c[id] : undefined;
};

/** The project has a chronology: at least one card of it has an order key. */
export function hasChrono(b: BeatBoardData): boolean {
  return b.beats.some((x) => !!entryOf(b, x.id));
}

/**
 * The cards in the order of the story's world. Cards with a key by their key (equal keys – two people
 * put a card at the same place – by story order); a card without one (new since) right after the card
 * before it in the story order; with no chronology at all, the story order.
 */
export function chronoOrder(b: BeatBoardData): Beat[] {
  const story = storyOrder(b);
  const rank = new Map(story.map((x, i) => [x.id, i]));
  const keyed = story.filter((x) => entryOf(b, x.id)).sort((x, y) => {
    const kx = entryOf(b, x.id)!.o;
    const ky = entryOf(b, y.id)!.o;
    return kx < ky ? -1 : kx > ky ? 1 : rank.get(x.id)! - rank.get(y.id)!;
  });
  const out = [...keyed];
  for (let i = 0; i < story.length; i++) {
    const x = story[i];
    if (entryOf(b, x.id)) continue;
    const prev = i > 0 ? out.findIndex((y) => y.id === story[i - 1].id) : -1;
    out.splice(prev + 1, 0, x);
  }
  return out;
}

/** Position of every card in the chronology (1 = first). */
export function chronoRanks(b: BeatBoardData): Map<string, number> {
  return new Map(chronoOrder(b).map((x, i) => [x.id, i + 1]));
}

/** The label of a card in the chronology ('' = none). */
export const chronoLabel = (b: BeatBoardData, id: string): string => entryOf(b, id)?.l ?? '';

/**
 * Moves a card to `index` (0-based) of the chronology. The first move gives every card a key (the
 * order shown until then); later ones write the moved card – and keys for cards added since, so the
 * order shown stays. Returns the ids written (for undo / sync), [] when nothing changes.
 */
export function moveInChrono(b: BeatBoardData, id: string, index: number): string[] {
  const order = chronoOrder(b);
  const from = order.findIndex((x) => x.id === id);
  if (from < 0 || !safeKey(id)) return [];
  const to = Math.max(0, Math.min(order.length - 1, Math.round(index)));
  const written = fillKeys(b, order);
  if (from === to) return written;
  const rest = order.filter((x) => x.id !== id);
  const before = to > 0 ? entryOf(b, rest[to - 1].id)!.o : null;
  // Equal keys (two people put cards at one place) can't take a key between them: the moved card goes
  // right after the group – before the first card with a greater key.
  let after: string | null = null;
  for (let k = to; k < rest.length; k++) {
    const o = entryOf(b, rest[k].id)!.o;
    if (before === null || o > before) {
      after = o;
      break;
    }
  }
  const key = keyBetween(before, after);
  setEntry(b, id, { ...entryOf(b, id), o: key });
  return written.includes(id) ? written : [...written, id];
}

/** Gives the cards without a key one that keeps the order shown; returns their ids. */
function fillKeys(b: BeatBoardData, order: Beat[]): string[] {
  const written: string[] = [];
  let i = 0;
  while (i < order.length) {
    if (entryOf(b, order[i].id)) {
      i++;
      continue;
    }
    let j = i;
    while (j < order.length && !entryOf(b, order[j].id)) j++;
    const lo = i > 0 ? entryOf(b, order[i - 1].id)!.o : null;
    let hi = j < order.length ? entryOf(b, order[j].id)!.o : null;
    // A run before a card whose key is not above the previous one (equal keys): keys above `lo`.
    if (lo !== null && hi !== null && lo >= hi) hi = null;
    const keys = keysBetween(lo, hi, j - i);
    for (let k = i; k < j; k++) {
      setEntry(b, order[k].id, { o: keys[k - i] });
      written.push(order[k].id);
    }
    i = j;
  }
  return written;
}

function setEntry(b: BeatBoardData, id: string, e: ChronoEntry) {
  const c = (b.canvas.chrono ??= {});
  c[id] = e.l ? { o: e.o, l: e.l } : { o: e.o };
}

/** Moves a card one place earlier (-1) or later (+1); returns the ids written. */
export function stepInChrono(b: BeatBoardData, id: string, dir: -1 | 1): string[] {
  const i = chronoOrder(b).findIndex((x) => x.id === id);
  return i < 0 ? [] : moveInChrono(b, id, i + dir);
}

/**
 * Sets a card's label in the chronology (cleaned; '' removes it). The card gets a key first when it has
 * none (the order shown). Returns the ids written.
 */
export function setChronoLabel(b: BeatBoardData, id: string, label: string): string[] {
  if (!b.beats.some((x) => x.id === id) || !safeKey(id)) return [];
  const l = cleanChronoLabel(label);
  if (l === chronoLabel(b, id)) return [];
  const written = entryOf(b, id) ? [] : fillKeys(b, chronoOrder(b));
  const e = entryOf(b, id)!;
  setEntry(b, id, l ? { o: e.o, l } : { o: e.o });
  return written.includes(id) ? written : [...written, id];
}

/** Removes the chronology (every card back to the story order). Returns the ids removed. */
export function clearChrono(b: BeatBoardData): string[] {
  const c = b.canvas.chrono;
  if (!c) return [];
  const ids = Object.keys(c);
  for (const id of ids) delete c[id];
  return ids;
}

export type ChronoJump = 'back' | 'forward';

/**
 * Cards told out of their chronological place: the longest run of cards that the script tells in
 * the order they happen is the main line; another card happening before the main-line card told
 * before it is a flashback ('back'), else a flash-forward ('forward').
 */
export function chronoJumps(b: BeatBoardData): Map<string, ChronoJump> {
  const out = new Map<string, ChronoJump>();
  if (!hasChrono(b)) return out;
  const ranks = chronoRanks(b);
  const story = storyOrder(b);
  const seq = story.map((x) => ranks.get(x.id)!);
  // Longest increasing subsequence (patience sorting), its members kept.
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (seq[tails[m]] < seq[i]) lo = m + 1;
      else hi = m;
    }
    if (lo > 0) prev[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const main = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = prev[i]) main.add(i);
  let lastMain = 0; // chronological rank of the main-line card told last (0 = none yet)
  for (let i = 0; i < seq.length; i++) {
    if (main.has(i)) {
      lastMain = seq[i];
      continue;
    }
    out.set(story[i].id, seq[i] < lastMain ? 'back' : 'forward');
  }
  return out;
}

/**
 * A card dropped at `index` of a shown part of the chronology (`shown` = ids in chronological order,
 * cards hidden by a lane filter left out; `index` counted without the card): it goes before the shown
 * card at `index`, or right after the last shown one. Returns the ids written.
 */
export function dropInChrono(b: BeatBoardData, id: string, shown: readonly string[], index: number): string[] {
  const rest = chronoOrder(b)
    .map((x) => x.id)
    .filter((x) => x !== id);
  const vis = shown.filter((x) => x !== id && rest.includes(x));
  const i = Math.max(0, Math.round(index));
  const to = i < vis.length ? rest.indexOf(vis[i]) : vis.length ? rest.indexOf(vis[vis.length - 1]) + 1 : rest.length;
  return moveInChrono(b, id, to);
}

/** Words for a jump (always with the shape – never colour alone). */
export const JUMP_TEXT: Record<ChronoJump, { mark: string; text: string }> = {
  back: { mark: '↶', text: 'návrat do minulosti (flashback)' },
  forward: { mark: '↷', text: 'skok do budoucnosti (flash-forward)' },
};
