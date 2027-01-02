/**
 * Undo / redo of the script next to collaborators (#248, D-140). A step of the editor's history is a
 * snapshot of the script before it ("mine") and, once anything else happened, of the script right
 * after it ("base"). Undo / redo puts back only the difference between the two, onto the script as it
 * is now ("theirs" – with collaborators' changes since): their new elements stay, the ones they deleted
 * stay deleted, their text in another place of the same element stays.
 *
 * A step is all or nothing: when any part of it meets a collaborator's change (the same place of an
 * element's text, the same field, an element they deleted or wrote into …) the whole step is skipped
 * (null) – never half of a split / joined element (duplicated text) or a merged scene without its links.
 * Pure (no DOM), never changes its inputs.
 */
import { hasOwn, type Block } from './types';
import { textDiff } from './revisions';
import { imageFromKey, imageKey } from './scriptimages';
import { changedPlaces, keepNotes, noteIds, shiftMany, sameSpans, tidy, type Span } from './textmarks';
import { stableStringify } from './cloud/engine';

/** Said when Zpět / Znovu skips a step (the Beat Board's words, D-057). */
export const UNDO_SKIPPED_MSG = 'Tuto změnu mezitím upravil kolega – zůstala beze změny.';

type Field = 'type' | 'synopsis' | 'color' | 'dual' | 'img';
const FIELDS: Field[] = ['type', 'synopsis', 'color', 'dual', 'img'];

// An image paragraph's picture (#359, D-177) is one field: its reference as one string.
const fieldOf = (b: Block, f: Field): string => (f === 'img' ? imageKey(b.img) : String(b[f] ?? ''));

function sameBlock(a: Block, b: Block): boolean {
  return a.id === b.id && a.text === b.text && FIELDS.every((f) => fieldOf(a, f) === fieldOf(b, f));
}

/** Whether two scripts are the same (ids, order, type, text, synopsis, colour, dual dialogue). */
export function sameBlocks(a: readonly Block[], b: readonly Block[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameBlock(a[i], b[i])) return false;
  return true;
}

const copy = (b: Block): Block => {
  const c: Block = { id: b.id, type: b.type, text: b.text };
  if (b.synopsis) c.synopsis = b.synopsis;
  if (b.color) c.color = b.color;
  if (b.dual === 1) c.dual = 1;
  if (b.img) c.img = { ...b.img };
  return c;
};

/** The one changed region a -> b (whole characters – `textDiff`). */
function region(a: string, b: string) {
  const { p, oldEnd, newEnd } = textDiff(a, b);
  return { p, oldEnd, ins: b.slice(p, newEnd) };
}

/**
 * Text of one element: `base` -> `mine` (the step's change) put onto `theirs` (`base` changed by
 * collaborators). null = the two changes meet (overlap or touch) – the step can't be applied here.
 */
export function mergeText(base: string, mine: string, theirs: string): string | null {
  if (mine === base) return theirs;
  if (theirs === base || theirs === mine) return mine;
  const L = region(base, mine);
  const R = region(base, theirs);
  if (L.p <= R.oldEnd && R.p <= L.oldEnd) return null;
  const [first, second] = L.p < R.p ? [L, R] : [R, L];
  return base.slice(0, first.p) + first.ins + base.slice(first.oldEnd, second.p) + second.ins + base.slice(second.oldEnd);
}

interface Place {
  at: number;
  end: number;
  ins: string;
}

/** The places `base` and `text` differ in. */
function placesOf(base: string, text: string): Place[] {
  const many = changedPlaces(base, text);
  if (many) return many.map((h) => ({ at: h.a, end: h.ae, ins: text.slice(h.b, h.be) }));
  const { p, oldEnd, ins } = region(base, text);
  return [{ at: p, end: oldEnd, ins }];
}

/**
 * Everywhere the change may have been made with the same result (one of two same lines deleted: either of them). A
 * difference is always found at the last such place.
 */
function reach(base: string, { at, end, ins }: Place): [number, number] {
  if (ins && at < end) return [at, end];
  const x = ins || base.slice(at, end);
  let l = 0;
  while (l < at && base[at - 1 - l] === x[x.length - 1 - (l % x.length)]) l++;
  return [at - l, end];
}

const blank = (c: string | undefined) => c !== undefined && /\s/.test(c);
/** Start of the word `i` is in or right after. */
function wordStart(s: string, i: number): number {
  while (i > 0 && !blank(s[i - 1])) i--;
  return i;
}
/** End of the word `i` is in or right before. */
function wordEnd(s: string, i: number): number {
  while (i < s.length && !blank(s[i])) i++;
  return i;
}

/** Whether two changes can't be put together for certain: one may be where the other is, or both are in one number. */
function meet(base: string, a: Place, b: Place): boolean {
  const [[a1, a2], [b1, b2]] = [reach(base, a), reach(base, b)];
  if (a1 <= b2 && b1 <= a2) return true;
  const [l, r] = a.at < b.at ? [a, b] : [b, a];
  const number = (x: Place) => /\d/.test(base.slice(wordStart(base, x.at), wordEnd(base, x.end)) + x.ins);
  // („10 000“, „1 3/8“, „1h 30m“: one number with spaces – no word of letters only stands between.)
  const words = base.slice(l.end, r.at).split(/\s+/).slice(1, -1);
  return number(l) && number(r) && words.every((w) => /\d/.test(w) || !/\p{L}/u.test(w));
}

/**
 * `mergeText` also where a side changed several places (a collaborator wrote before and after the step's one). Then the
 * nearest word on each side of the step's places (or the rest of the word it is in) must be there too, else it isn't
 * certain where the step belongs. Two changes of one number (a time, a shot's number, a sum) are never put together
 * into a third one.
 */
function mergePlaces(base: string, mine: string, theirs: string): string | null {
  if (mine === base) return theirs;
  if (theirs === base || theirs === mine) return mine;
  const one = mergeText(base, mine, theirs);
  const places = (t: string): Place[] => {
    if (one === null) return placesOf(base, t);
    const { p, oldEnd, ins } = region(base, t);
    return [{ at: p, end: oldEnd, ins }];
  };
  const [L, R] = [places(mine), places(theirs)];
  for (const l of L) {
    if (R.some((r) => meet(base, l, r))) return null;
    if (one !== null) continue;
    let [from, to] = [l.at, l.end];
    while (from > 0 && blank(base[from - 1])) from--;
    while (to < base.length && blank(base[to])) to++;
    [from, to] = [wordStart(base, from), wordEnd(base, to)];
    if (R.some((r) => from <= r.end && r.at <= to)) return null;
  }
  return one ?? [...L, ...R].sort((a, b) => b.at - a.at).reduce((s, x) => s.slice(0, x.at) + x.ins + s.slice(x.end), base);
}

/** An item (a card, a shot, a translation, a day …) as its fields. */
export type Fields = Record<string, unknown>;

/**
 * Zpět / Znovu of one item of the workspaces' histories (D-278): the step's change `from` -> `to` put onto the item as it
 * is now, field by field. `texts` = the written texts with their longest length, put together by the places changed; any
 * other field is one value. Fields of `skip` stay as they are now. null = it can't be (the same field or the same place
 * of a text changed meanwhile, or together they are too long).
 */
export function rebaseFields(from: Fields, to: Fields, cur: Fields, texts: Readonly<Record<string, number>>, skip: readonly string[] = []): Fields | null {
  const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null);
  const out: Fields = { ...cur };
  for (const k of new Set([...Object.keys(from), ...Object.keys(to)])) {
    const [f, t, c] = [from[k], to[k], cur[k]];
    if (skip.includes(k) || same(f, t) || same(c, t)) continue;
    let v = t;
    if (!same(c, f)) {
      const [a, b, now] = [f ?? '', t ?? '', c ?? ''];
      if (!hasOwn(texts, k) || typeof a !== 'string' || typeof b !== 'string' || typeof now !== 'string') return null;
      // (Spaces at the ends are tidied away by loading and sharing: no change of theirs.)
      const text = now.trim() === a.trim() ? b : mergePlaces(a, b, now);
      if (text === null || text.length > texts[k]) return null;
      v = text || typeof t === 'string' ? text : undefined;
    }
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

/** `rebaseFields` of entries kept as JSON; also null when the item was added or deleted, by the step or meanwhile. */
export function rebaseJson(from: string | undefined, to: string | undefined, cur: string | undefined, texts: Readonly<Record<string, number>>): string | null {
  if (from === undefined || to === undefined || cur === undefined) return null;
  const [f, t, c] = [from, to, cur].map((x) => JSON.parse(x) as Fields);
  const out = rebaseFields(f, t, c, texts);
  return out && stableStringify(out);
}

/** Whether somebody did the same already: nothing to do. */
export const isDone = (cur: ReadonlyMap<string, string>, set: ReadonlyMap<string, string | undefined>): boolean => [...set].every(([k, v]) => cur.get(k) === v);

/**
 * The step remembers what was really done to the entries a collaborator had changed too: `was` (the entries before) ->
 * `set`. The opposite direction then takes back just that, never a field or an item left to them.
 */
export function noteDone(from: Map<string, string | undefined>, to: Map<string, string | undefined>, was: ReadonlyMap<string, string>, set: ReadonlyMap<string, string | undefined>, only: RegExp): void {
  for (const [k, v] of set) {
    if (!only.test(k) || (was.get(k) === from.get(k) && v === to.get(k))) continue;
    from.set(k, was.get(k));
    to.set(k, v);
  }
}

/** One element in all three: the step's change of each field put onto theirs; null = they meet. */
function mergeBlock(b: Block, m: Block, t: Block): Block | null {
  const text = mergeText(b.text, m.text, t.text);
  if (text === null) return null;
  const out: Block = { id: t.id, type: t.type, text };
  for (const f of FIELDS) {
    const bv = fieldOf(b, f);
    const mv = fieldOf(m, f);
    const tv = fieldOf(t, f);
    let v: string;
    if (mv === bv) v = tv;
    else if (tv === bv || tv === mv) v = mv;
    else return null;
    if (f === 'type') out.type = v as Block['type'];
    else if (f === 'dual') {
      if (v === '1') out.dual = 1;
    } else if (f === 'img') {
      const img = imageFromKey(v);
      if (img) out.img = img;
    } else if (v) out[f] = v;
  }
  // A dual dialogue's mark only on a cue (D-170): a collaborator made it another type meanwhile – none.
  if (out.dual && out.type !== 'character') delete out.dual;
  if (out.img && out.type !== 'image') delete out.img;
  return out;
}

function byId(list: readonly Block[]): Map<string, Block> | null {
  const m = new Map<string, Block>();
  for (const b of list) {
    if (m.has(b.id)) return null; // duplicated ids: nothing is guessed
    m.set(b.id, b);
  }
  return m;
}

/** Whether the ids kept in both lists are in another relative order. */
function reordered(a: readonly Block[], b: readonly Block[], keep: (id: string) => boolean): boolean {
  const x = a.filter((e) => keep(e.id));
  const y = b.filter((e) => keep(e.id));
  return x.some((e, i) => e.id !== y[i].id);
}

/**
 * The script with the step `base` -> `mine` applied onto `theirs`; null = it can't be (skipped whole).
 * Without collaborators' changes (`theirs` is `base`) it is exactly `mine`.
 */
export function rebaseStep(base: readonly Block[], mine: readonly Block[], theirs: readonly Block[]): Block[] | null {
  if (sameBlocks(base, theirs)) return mine.map(copy);
  const B = byId(base);
  const M = byId(mine);
  const T = byId(theirs);
  if (!B || !M || !T) return null;

  // Content of every element of the result.
  const out = new Map<string, Block>();
  const ids = new Set([...B.keys(), ...M.keys(), ...T.keys()]);
  for (const id of ids) {
    const b = B.get(id);
    const m = M.get(id);
    const t = T.get(id);
    if (b && m && t) {
      const r = mergeBlock(b, m, t);
      if (!r) return null;
      out.set(id, r);
    } else if (b && m) {
      // Deleted by a collaborator: stays deleted – unless the step changes it (then it can't be applied).
      if (!sameBlock(b, m)) return null;
    } else if (b && t) {
      // Added by the step (it goes away again) – unless a collaborator wrote into it meanwhile.
      if (!sameBlock(b, t)) return null;
    } else if (m && t) {
      // Not in base, in both others (never by the editor): only when they agree.
      if (!sameBlock(m, t)) return null;
      out.set(id, copy(t));
    } else if (b) {
      // Added by the step, deleted by a collaborator: its text may have come from another element (a split,
      // a paste) and would come back there – unless it was empty.
      if (b.text || b.synopsis || b.color) return null;
    } else if (m) {
      out.set(id, copy(m)); // deleted by the step: back
    } else if (t) {
      out.set(id, copy(t)); // added by a collaborator: stays
    }
  }

  // Order: the side that reordered the elements all three have decides; both = can't be applied.
  const common = (id: string) => B.has(id) && M.has(id) && T.has(id);
  const mineMoved = reordered(base, mine, common);
  const theirsMoved = reordered(base, theirs, common);
  if (mineMoved && theirsMoved) return null;
  const [primary, other] = mineMoved ? [mine, theirs] : [theirs, mine];
  const order: string[] = primary.filter((b) => out.has(b.id)).map((b) => b.id);
  const placed = new Set(order);
  // The rest (in the other's order) right after the nearest element before it that is placed already.
  for (let i = 0; i < other.length; i++) {
    const id = other[i].id;
    if (placed.has(id) || !out.has(id)) continue;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = order.indexOf(other[j].id);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    order.splice(at, 0, id);
    placed.add(id);
  }
  return order.map((id) => out.get(id)!);
}

/** The formatting of a script by element (#353, D-175) with the texts it fits. */
export interface MarkedScript {
  blocks: readonly Block[];
  marks: ReadonlyMap<string, readonly Span[]>;
}

/** Whether two scripts' formatting is the same (element by element). */
export function sameMarks(a: ReadonlyMap<string, readonly Span[]>, b: ReadonlyMap<string, readonly Span[]>): boolean {
  for (const [id, s] of a) if (s.length && !sameSpans(s as Span[], (b.get(id) ?? []) as Span[])) return false;
  for (const [id, s] of b) if (s.length && !a.get(id)?.length) return false;
  return true;
}

/** Where the character `i` of `a` is in `b` (aligned character by character); -1 = it isn't there. */
function follow(a: string, b: string, i: number): number {
  const { p, oldEnd, newEnd } = textDiff(a, b);
  if (i < p) return i;
  if (i >= oldEnd) return i + newEnd - oldEnd;
  const [n, m] = [oldEnd - p, newEnd - p];
  if (!m || n * m > 250_000) return -1;
  // The longest common run of characters of the changed middle, from its end.
  const w = m + 1;
  const L = new Uint16Array((n + 1) * w);
  for (let x = n - 1; x >= 0; x--) for (let y = m - 1; y >= 0; y--) L[x * w + y] = a[p + x] === b[p + y] ? L[(x + 1) * w + y + 1] + 1 : Math.max(L[(x + 1) * w + y], L[x * w + y + 1]);
  // Most of it must be there still: a few equal letters of another text are no trace of the character.
  if (L[0] * 3 < n * 2) return -1;
  for (let x = 0, y = 0; x < n && y < m; ) {
    if (a[p + x] === b[p + y]) {
      if (p + x === i) return p + y;
      x++;
      y++;
    } else if (L[(x + 1) * w + y] >= L[x * w + y + 1]) x++;
    else y++;
  }
  return -1;
}

/** `shiftMany`, a footnote staying at its character even when a word was changed on both sides of it (#596). */
function shiftNotes(spans: readonly Span[], from: string, to: string): Span[] {
  const out = shiftMany(spans, from, to);
  const have = noteIds([out]);
  const lost = spans.filter((m) => m.k === 'footnote' && m.n && !have.has(m.n.id));
  for (const m of lost) {
    const at = follow(from, to, m.s);
    if (at >= 0 && !out.some((x) => x.k === 'footnote' && x.s === at)) out.push({ ...m, s: at, e: at + 1 });
  }
  return lost.length ? tidy(out, to.length) : out;
}

/**
 * The formatting of the script `result` (what rebaseStep made of the step `base` -> `mine` put onto `theirs`):
 * an element's formatting the step changed goes with the step (moved with the text it has now), one only the
 * collaborators changed stays theirs. Both changed the formatting of one element differently: null – the step
 * is skipped whole (D-140), as with the text.
 */
export function rebaseMarks(base: MarkedScript, mine: MarkedScript, theirs: MarkedScript, result: readonly Block[]): Map<string, Span[]> | null {
  const texts = (s: MarkedScript) => new Map(s.blocks.map((b) => [b.id, b.text]));
  const B = texts(base);
  const M = texts(mine);
  const T = texts(theirs);
  const of = (s: MarkedScript, id: string, text: string) => tidy((s.marks.get(id) ?? []) as Span[], text.length);
  const out = new Map<string, Span[]>();
  // Footnotes wherever in the script they are (#596): one the step didn't add that a collaborator deleted meanwhile
  // never comes back with it, one whose text only they changed keeps their text.
  const notes = (s: MarkedScript) => new Map(s.blocks.flatMap((b) => (s.marks.get(b.id) ?? []).filter((m) => m.k === 'footnote' && m.n).map((m): [string, string] => [m.n!.id, m.n!.text])));
  const [bn, mn, tn] = [notes(base), notes(mine), notes(theirs)];
  const settled = (spans: readonly Span[]): Span[] =>
    spans.flatMap((m) => {
      if (m.k !== 'footnote' || !m.n || !bn.has(m.n.id)) return [m];
      const there = tn.get(m.n.id);
      if (there === undefined) return [];
      return [mn.get(m.n.id) === bn.get(m.n.id) ? { ...m, n: { id: m.n.id, text: there } } : m];
    });
  // Footnotes the step added or changed (#359), by element: never lost to a collaborator's edit around them.
  const stepNotes = new Map<string, { spans: Span[]; text: string }>();
  for (const r of result) {
    const id = r.id;
    const bt = B.get(id);
    const mt = M.get(id);
    const tt = T.get(id);
    let spans: Span[];
    // Moved with the text – every changed place on its own (formatting between them stays on its words).
    if (mt === undefined) spans = tt === undefined ? [] : shiftNotes(of(theirs, id, tt), tt, r.text);
    else if (bt === undefined || tt === undefined) spans = shiftNotes(of(mine, id, mt), mt, r.text);
    else {
      const bm = of(base, id, bt);
      const mm = of(mine, id, mt);
      const tm = of(theirs, id, tt);
      const mineChanged = !sameSpans(shiftNotes(bm, bt, mt), mm);
      const theirsChanged = !sameSpans(shiftNotes(bm, bt, tt), tm);
      if (mineChanged && theirsChanged && !(mt === tt && sameSpans(mm, tm))) return null;
      spans = mineChanged ? shiftNotes(mm, mt, r.text) : shiftNotes(tm, tt, r.text);
      if (mineChanged) {
        const was = new Map(bm.filter((x) => x.k === 'footnote' && x.n).map((x) => [x.n!.id, x.n!.text]));
        const added = mm.filter((x) => x.k === 'footnote' && x.n && was.get(x.n.id) !== x.n.text);
        if (added.length) stepNotes.set(id, { spans: added, text: mt });
      }
    }
    if (bt === undefined && mt !== undefined) {
      const added = of(mine, id, mt).filter((x) => x.k === 'footnote');
      if (added.length) stepNotes.set(id, { spans: added, text: mt });
    }
    spans = settled(spans);
    if (spans.length) out.set(id, spans);
  }
  // Lost (the collaborator's edit took the words before it): on its character where they are, else on the last
  // character of the element – the step's footnote stays.
  if (stepNotes.size) {
    const skip = noteIds(out.values());
    for (const r of result) {
      const s = stepNotes.get(r.id);
      if (!s || !r.text.trim()) continue;
      const spans = keepNotes(out.get(r.id) ?? [], settled(s.spans), s.text, r.text, skip, { last: true });
      if (spans.length) out.set(r.id, spans);
    }
  }
  return out;
}
