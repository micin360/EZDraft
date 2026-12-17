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
import { cleanChronoLabel, hasOwn, isKey, KEY_DIGITS, safeKey } from './types';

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
  // O(n log n) (#172): a card without a key follows the card before it in the story order, so every
  // keyed card carries the run of cards without a key told right after it; the run at the start of the
  // story comes first.
  const key = story.map((x) => entryOf(b, x.id)?.o);
  const keyed: number[] = [];
  for (let i = 0; i < story.length; i++) if (key[i] !== undefined) keyed.push(i);
  keyed.sort((i, j) => (key[i]! < key[j]! ? -1 : key[i]! > key[j]! ? 1 : i - j));
  const out: Beat[] = [];
  const run = (from: number) => {
    for (let i = from; i < story.length && key[i] === undefined; i++) out.push(story[i]);
  };
  run(0);
  for (const i of keyed) {
    out.push(story[i]);
    run(i + 1);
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
  if (!safeKey(id)) return [];
  const order = chronoOrder(b);
  const from = order.findIndex((x) => x.id === id);
  if (from < 0) return [];
  const card = order[from];
  const rest = order.filter((x) => x.id !== id);
  const to = Math.max(0, Math.min(rest.length, Math.round(index)));
  // The same place (an arrow at either end): nothing written – no chronology made by it (D-119).
  if (from === to && rest.length === order.length - 1) return [];
  const written = fillKeys(b, order);
  // The neighbours' keys (a card that can have none – an unsafe id – is passed over).
  let before: string | null = null;
  for (let k = to - 1; k >= 0 && before === null; k--) before = entryOf(b, rest[k].id)?.o ?? null;
  // Equal keys (two people put cards at one place) can't take a key between them: the moved card goes
  // right after the group – before the first card with a greater key.
  let after: string | null = null;
  for (let k = to; k < rest.length; k++) {
    const o = entryOf(b, rest[k].id)?.o;
    if (o !== undefined && (before === null || o > before)) {
      after = o;
      break;
    }
  }
  const key = keyBetween(before, after);
  // A key too long for the format (D-119: other apps would drop it): the whole chronology is numbered anew.
  if (!isKey(key)) return union(written, rebalance(b, [...rest.slice(0, to), card, ...rest.slice(to)]));
  setEntry(b, id, { ...entryOf(b, id), o: key });
  return union(written, [id]);
}

const union = (a: string[], b: string[]) => [...new Set([...a, ...b])];

/** Cards that can carry a key: a safe id, each id once. */
function keyable(order: Beat[]): Beat[] {
  const seen = new Set<string>();
  return order.filter((x) => safeKey(x.id) && !seen.has(x.id) && !!seen.add(x.id));
}

/**
 * Gives the cards without a key one that keeps the order shown; returns their ids. When no key fits
 * (equal keys around them, or one too long), the whole chronology is numbered anew in the order shown.
 */
function fillKeys(b: BeatBoardData, order: Beat[]): string[] {
  const cards = keyable(order);
  const plan: [string, string][] = [];
  let i = 0;
  while (i < cards.length) {
    if (entryOf(b, cards[i].id)) {
      i++;
      continue;
    }
    let j = i;
    while (j < cards.length && !entryOf(b, cards[j].id)) j++;
    const lo = i > 0 ? entryOf(b, cards[i - 1].id)!.o : null;
    const hi = j < cards.length ? entryOf(b, cards[j].id)!.o : null;
    if (lo !== null && hi !== null && lo >= hi) return rebalance(b, cards);
    const keys = keysBetween(lo, hi, j - i);
    if (!keys.every(isKey)) return rebalance(b, cards);
    for (let k = i; k < j; k++) plan.push([cards[k].id, keys[k - i]]);
    i = j;
  }
  for (const [id, o] of plan) setEntry(b, id, { o });
  return plan.map(([id]) => id);
}

/** Every card a new, short key in the given order (labels kept); returns the ids written. */
function rebalance(b: BeatBoardData, order: Beat[]): string[] {
  const cards = keyable(order);
  const keys = keysBetween(null, null, cards.length);
  cards.forEach((x, k) => setEntry(b, x.id, { ...entryOf(b, x.id), o: keys[k] }));
  return cards.map((x) => x.id);
}

function setEntry(b: BeatBoardData, id: string, e: ChronoEntry) {
  if (!safeKey(id)) return;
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
  // The main line: a longest run of cards told in the order they happen – of several such runs the one
  // with the cards told first (present, flashback, present: the flashback is marked, not the present).
  // The length of the longest run starting at each card (patience sorting from the end), then greedily.
  const n = seq.length;
  const startLen: number[] = new Array(n).fill(0);
  const tails: number[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const v = -seq[i];
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (tails[m] < v) lo = m + 1;
      else hi = m;
    }
    tails[lo] = v;
    startLen[i] = lo + 1;
  }
  const main = new Set<number>();
  let need = tails.length;
  let last = 0;
  for (let i = 0; i < n && need > 0; i++) {
    if (startLen[i] === need && seq[i] > last) {
      main.add(i);
      last = seq[i];
      need--;
    }
  }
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
  const known = new Set(rest);
  const vis = shown.filter((x) => x !== id && known.has(x));
  const i = Math.max(0, Math.round(index));
  const to = i < vis.length ? rest.indexOf(vis[i]) : vis.length ? rest.indexOf(vis[vis.length - 1]) + 1 : rest.length;
  return moveInChrono(b, id, to);
}

/** Words for a jump (always with the shape – never colour alone). */
export const JUMP_TEXT: Record<ChronoJump, { mark: string; text: string }> = {
  back: { mark: '↶', text: 'návrat do minulosti (flashback)' },
  forward: { mark: '↷', text: 'skok do budoucnosti (flash-forward)' },
};
