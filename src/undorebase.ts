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
import type { Block } from './types';
import { textDiff } from './revisions';
import { imageFromKey, imageKey } from './scriptimages';
import { keepNotes, noteIds, shiftMany, sameSpans, tidy, type Span } from './textmarks';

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

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The one changed region a -> b, widened to whole code points (never half of an emoji). */
function region(a: string, b: string) {
  let { p, oldEnd, newEnd } = textDiff(a, b);
  if (p > 0 && isLow(a.charCodeAt(p)) && isHigh(a.charCodeAt(p - 1))) p--;
  else if (p > 0 && p < b.length && isLow(b.charCodeAt(p)) && isHigh(b.charCodeAt(p - 1))) p--;
  if (oldEnd < a.length && isLow(a.charCodeAt(oldEnd)) && oldEnd > 0 && isHigh(a.charCodeAt(oldEnd - 1))) {
    oldEnd++;
    newEnd++;
  }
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
