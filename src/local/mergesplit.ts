/**
 * Split and joined script elements in a 3-way merge (#32).
 *
 * `merge3` merges the content of elements by id. An element split with Enter on one side moves the
 * end of its text to a new element (a new id); merged by id, the other side's edit of that end looked
 * like a conflict with a deletion, and the end ended up twice. Here consecutive elements of the base
 * whose borders a side changed are taken as one text – a REGION – and the borders between elements
 * are merged 3-way as a set of cuts in that text:
 *  - a border of the base stays only when both sides kept it (joined with Backspace / Delete on one
 *    side -> joined, J1); a new border (split with Enter) is there when either side made it (A1);
 *    both made the same one -> one element (A8, the smaller id stays – the same on every device);
 *  - every part between the cuts is then merged as an element of its own with the usual rules, so an
 *    edit lands in the part it belongs to, once (A1, A9, J1);
 *  - a split-off part the other side deleted -> deleted, with a record (A15); a split element deleted
 *    whole on the other side -> its split-off parts too, one record (A14).
 * Whenever the places are not certain, nothing is planned and the merge is as before. Pure functions,
 * deterministic, symmetric (the same plan whichever side is local).
 */
import type { Block, Project } from '../types';
import { isMarker } from '../conflicts';
import { matchMap, tokens } from './mergetext';
import { imageKey } from '../scriptimages';

type Side = 'local' | 'remote';

/** One part of a planned element: the texts the per-element merge uses. */
export interface SegView {
  id: string;
  base: Block;
  local: Block;
  remote: Block;
  /** A side's element that becomes this part too (both split at the same place): removed (A8). */
  drop?: string;
  /** The part one side deleted whole (A15): removed; the other side's text is recorded. */
  gone?: { other: string; loser: Side; splitOnly: boolean };
  /** Where each version's text comes from (for the revision marks). */
  src: { base: Src[]; local: Src[]; remote: Src[] };
}
/** A piece of a part's text: `len` characters of element `id` from `from`, at `at` in the part. */
export interface Src {
  id: string;
  from: number;
  len: number;
  at: number;
}
/** Adds a piece (joined with the one before when it continues it). */
function addSrc(list: Src[], x: Src): void {
  if (x.len <= 0) return;
  const p = list[list.length - 1];
  if (p && p.id === x.id && p.from + p.len === x.from && p.at + p.len === x.at) p.len += x.len;
  else list.push(x);
}
/** Consecutive elements of the base merged as one text. */
export interface Region {
  k: string;
  segs: SegView[];
  /** Elements of the base joined into the part before them (a border removed). */
  absorbed: string[];
  /** For each joined element: the part it was joined into (what pointed to it points there). */
  into: Record<string, string>;
  /**
   * A side's own new elements between its parts (#108): not parts, kept right after the part they
   * follow on that side ('' = before the first part).
   */
  after?: Record<string, string[]>;
}
/** An element deleted on one side and split on the other (A14). */
export interface Deleted {
  k: string;
  ids: string[];
  side: Side;
  /** The split side's whole text (its parts joined as in the base). */
  text: string;
  splitOnly: boolean;
}
export interface RestructurePlan {
  regions: Region[];
  deleted: Deleted[];
}

const SEP = '\u0000';
const WS = /^\s+$/;
const WORD = /[\p{L}\p{N}]/u;
const isBlank = (t: string) => !t.trim();
/** Text compared without its white space layout (a split moves only white space). */
const flat = (t: string) => t.normalize('NFC').replace(/\s+/g, ' ').trim();
const trimEnd = (t: string) => t.replace(/\s+$/, '');
const trimStart = (t: string) => t.replace(/^\s+/, '');

/**
 * `matchMap` over the tokens that are not white space (mapped back to the full token lists): a cut
 * moves white space, which must never decide how the words align.
 */
function solidMap(a: string[], b: string[]): Int32Array {
  const ai: number[] = [];
  const bi: number[] = [];
  a.forEach((t, i) => {
    if (!WS.test(t)) ai.push(i);
  });
  b.forEach((t, i) => {
    if (!WS.test(t)) bi.push(i);
  });
  const m = matchMap(
    ai.map((i) => a[i]),
    bi.map((i) => b[i]),
  );
  const out = new Int32Array(a.length).fill(-1);
  ai.forEach((i, k) => {
    if (m[k] >= 0) out[i] = bi[m[k]];
  });
  return out;
}

/** Last non-white-space token before index `at` (-1 = none). */
function headOf(t: string[], at: number): number {
  for (let i = at - 1; i >= 0; i--) if (!WS.test(t[i])) return i;
  return -1;
}

/**
 * Cuts a text that covers base tokens [lo, hi) at the given base cuts (all inside the range): the
 * same places in this text. A part the text deleted is ''. Text typed right at a cut: what is glued
 * to the word before it stays with it, the rest goes with the next part – never twice, never lost.
 */
function project(base: string[], lo: number, hi: number, text: string, cuts: number[]): string[] | null {
  if (!cuts.length) return [text];
  const range = base.slice(lo, hi);
  const t = tokens(text);
  const m = solidMap(range, t);
  const out: string[] = [];
  let from = 0;
  for (const c of cuts) {
    const at = c - lo;
    const hb = headOf(range, at);
    let p = -1;
    for (let i = hb; i >= 0; i--) {
      if (m[i] >= 0) {
        p = m[i];
        break;
      }
    }
    let q = t.length;
    for (let i = at; i < range.length; i++) {
      if (m[i] >= 0) {
        q = m[i];
        break;
      }
    }
    if (q <= p) return null;
    let cut = q;
    for (let j = p + 1; j < q; j++) {
      if (WS.test(t[j]) && j + 1 < q && !WS.test(t[j + 1])) {
        cut = j + 1;
        break;
      }
    }
    cut = Math.max(cut, from);
    out.push(t.slice(from, cut).join(''));
    from = cut;
  }
  out.push(t.slice(from).join(''));
  return out;
}

/** A side's elements over a region, aligned to the region's base text. */
interface Chain {
  blocks: Block[];
  /** Where each element starts in the region's tokens (the first: 0). */
  at: number[];
  /** The elements' tokens joined with SEP, and for every region token its index there (or -1). */
  joined: string[];
  m: Int32Array;
}

/**
 * Aligns a side's elements to the region's base tokens. A new element must carry a word of the base
 * (a copy is not a split: the alignment keeps the words where they were); an element of the base the
 * side emptied starts where it starts in the base.
 */
function align(region: string[], starts: Map<string, number>, blocks: Block[], shared?: Set<string>, otherLacks?: (id: string) => boolean): Chain | null {
  if (blocks.some((b) => b.text.includes(SEP))) return null;
  const joined = tokens(blocks.map((b) => b.text).join(SEP));
  const m = solidMap(region, joined);
  const inv = new Int32Array(joined.length).fill(-1);
  m.forEach((j, i) => {
    if (j >= 0) inv[j] = i;
  });
  const seps: number[] = [];
  joined.forEach((t, j) => {
    if (t === SEP) seps.push(j);
  });
  if (seps.length !== blocks.length - 1) return null;
  const bounds = [-1, ...seps, joined.length];
  const at = [0];
  for (let p = 1; p < blocks.length; p++) {
    let first = -1;
    let words = 0;
    let long = 0;
    let typed = 0;
    for (let j = bounds[p] + 1; j < bounds[p + 1]; j++) {
      // (a word the other side has too is no typing of this side's own – merged before)
      if (WORD.test(joined[j]) && inv[j] < 0 && !shared?.has(joined[j])) typed++;
      if (inv[j] < 0 || WS.test(joined[j])) continue;
      if (first < 0) first = inv[j];
      if (WORD.test(joined[j])) {
        words++;
        if ([...joined[j]].length >= 3) long++;
      }
    }
    const fixed = starts.get(blocks[p].id);
    if (fixed !== undefined && (first < 0 || fixed < first)) first = fixed;
    if (first < 0 || (fixed === undefined && !words)) return null;
    // A new element starting inside a base element this side doesn't have (a border moved): only when
    // most of its words are the base's – a new element that happens to share a word is not a part. Two
    // longer ones (as in `mostly`) are enough when the other side lacks that element too (joined on both,
    // #110); else a rewrite sharing two words stays a deletion (D-035).
    if (fixed === undefined) {
      let inside = '';
      let from = -1;
      for (const [id, s] of starts) {
        if (s <= first && s > from) {
          from = s;
          inside = id;
        }
      }
      if (!blocks.some((b) => b.id === inside) && words < typed && (long < 2 || !otherLacks?.(inside))) return null;
    }
    if (first <= at[at.length - 1]) return null;
    at.push(first);
  }
  return { blocks, at, joined, m };
}

/** Where each element is in a project's list (computed once per list: a merge reads it often). */
const positions = new WeakMap<Block[], Map<string, number>>();
function posOf(p: Project): Map<string, number> {
  let m = positions.get(p.blocks);
  if (!m) {
    m = new Map();
    p.blocks.forEach((b, i) => {
      if (!m!.has(b.id)) m!.set(b.id, i);
    });
    positions.set(p.blocks, m);
  }
  return m;
}

/**
 * Whether most of an element's words (at least one; a conflict marker is none) are in `words`, or two
 * longer ones are in `joined` (words of a base element both sides lack – joined into a new element
 * with new text typed before it, #110). A short common word such as „a“ alone never makes a part, nor
 * do names a new text shares with a part both sides still have.
 */
function mostly(words: Set<string>, b: Block, joined?: Set<string>): boolean {
  const w = tokens(b.text).filter((t) => WORD.test(t) && !isMarker(t));
  const shared = w.filter((t) => words.has(t));
  return w.length > 0 && (2 * shared.length >= w.length || (!!joined && w.filter((t) => joined.has(t) && [...t].length >= 3).length >= 2));
}

/**
 * Two sides' orders of the same kind of elements merged (#107): the elements both have are anchors
 * (null when the sides order them differently); between two anchors each side's own stay in its order
 * and the side whose first id is smaller goes first – the same whichever side is local.
 */
export function mergeOrder(ls: string[], rs: string[]): string[] | null {
  const lset = new Set(ls);
  const rset = new Set(rs);
  const common = ls.filter((id) => rset.has(id));
  if (common.join(SEP) !== rs.filter((id) => lset.has(id)).join(SEP)) return null;
  const ids: string[] = [];
  let li = 0;
  let ri = 0;
  for (let k = 0; k <= common.length; k++) {
    const stop = common[k];
    const l: string[] = [];
    const r: string[] = [];
    for (; li < ls.length && ls[li] !== stop; li++) l.push(ls[li]);
    for (; ri < rs.length && rs[ri] !== stop; ri++) r.push(rs[ri]);
    if (l.length && r.length && r[0] < l[0]) ids.push(...r, ...l);
    else ids.push(...l, ...r);
    if (stop !== undefined) {
      ids.push(stop);
      li++;
      ri++;
    }
  }
  return ids;
}
/** At most this many elements of another type between two parts. */
const OWN_MAX = 30;

/** A side's own new element between the parts of a chain (#108), and the chain elements before it. */
interface Own {
  id: string;
  before: string[];
  /** The side's next chain element after it (none: it follows the side's last one). */
  next?: string;
}

/**
 * A side's elements from `o` on: `o`, then (in the side's order) new elements and the region's next
 * members; its own new texts between them aside. `other`: words of the other side's parts (a text
 * both have there is no text of one side's own).
 */
function chainOf(
  p: Project,
  o: Block,
  members: Block[],
  base: Map<string, Block>,
  other?: Set<string>,
  joined?: Set<string>,
): { blocks: Block[]; stray: boolean; own: Own[] } {
  const pos = posOf(p);
  const i = pos.get(o.id) ?? -1;
  const blocks = [p.blocks[i]];
  const own: Own[] = [];
  // Elements of another type (a character and dialogue typed in between): the side's own only when a
  // part follows them; else the chain ends before them (as before).
  let pending: Own[] = [];
  const took = (id: string) => {
    own.push(...pending);
    pending = [];
    for (const x of own) x.next ??= id;
  };
  const words = new Set(members.flatMap((m) => tokens(m.text).filter((t) => WORD.test(t))));
  for (const t of other ?? []) words.add(t);
  // Words of the members this side doesn't have (joined somewhere on this side).
  const lacks = new Set(members.filter((m) => !pos.has(m.id)).flatMap((m) => tokens(m.text).filter((t) => WORD.test(t))));
  let next = 1;
  for (let j = i + 1; j < p.blocks.length; j++) {
    const b = p.blocks[j];
    if (base.has(b.id)) {
      // The next member of the region (members it doesn't have are joined on this side).
      const k = members.findIndex((x) => x.id === b.id);
      if (k < next) break;
      blocks.push(b);
      took(b.id);
      next = k + 1;
      continue;
    }
    // An empty element (Enter at the end) is not a part: kept where it is among them.
    if (isBlank(b.text)) {
      pending.push({ id: b.id, before: blocks.map((x) => x.id) });
      continue;
    }
    if (b.type !== o.type && (b.type === 'scene' || pending.length >= OWN_MAX)) break;
    // Another type: a part when most of its words are the region's and it carries words of a member
    // this side doesn't have (joined into a new element of another type, #110), else the side's own
    // (a line of dialogue naming the characters of the action is no part of it).
    if (b.type !== o.type && !(mostly(words, b, joined) && tokens(b.text).some((t) => lacks.has(t)))) {
      pending.push({ id: b.id, before: blocks.map((x) => x.id) });
      continue;
    }
    // A new text most of whose words are not the region's: the side's own, not a part (stays after
    // the part before it).
    if (!mostly(words, b, joined)) {
      // (elements of another type before it stay before it)
      own.push(...pending, { id: b.id, before: blocks.map((x) => x.id) });
      pending = [];
      continue;
    }
    blocks.push(b);
    took(b.id);
  }
  // A member this side has, but not in this chain (moved elsewhere): the region is not certain.
  const ids = new Set(blocks.map((b) => b.id));
  const stray = members.some((x) => !ids.has(x.id) && pos.has(x.id));
  return { blocks, stray, own };
}

/**
 * Where the sides' own elements go: after the part the last chain element before them landed in. At
 * the same part each side's stay in its order, the side whose first id is smaller first (#107: the
 * same whichever side is local); one both sides have (merged before) once, where the local side has it.
 */
function placeOwn(g: Region, ownL: Own[], ownR: Own[]): Region {
  if (!ownL.length && !ownR.length) return g;
  const back = (s: number) => {
    while (s >= 0 && g.segs[s].gone) s--;
    return s >= 0 ? g.segs[s].id : '';
  };
  const keyOf = (x: Own) => {
    // Right before the part the side's next element starts (a part may cover more of the other side's
    // parts); after the side's last element: after the last part.
    if (x.next) {
      const s = g.segs.findIndex((v) => v.id === x.next || v.drop === x.next);
      if (s >= 0) return back(s - 1);
      // (the next one left out of the chain – only trailing ones are: after the last part)
      if (!g.into[x.next]) return back(g.segs.length - 1);
    } else if (x.before.some((e) => g.segs.some((v) => v.id === e || v.drop === e))) return back(g.segs.length - 1);
    for (let k = x.before.length - 1; k >= 0; k--) {
      const e = x.before[k];
      let s = g.segs.findIndex((v) => v.id === e || v.drop === e);
      if (s < 0 && g.into[e]) s = g.segs.findIndex((v) => v.id === g.into[e]);
      if (s < 0) continue;
      while (s >= 0 && g.segs[s].gone) s--;
      return s >= 0 ? g.segs[s].id : '';
    }
    return '';
  };
  const keyL = new Map(ownL.map((x) => [x.id, keyOf(x)]));
  const by = new Map<string, { l: string[]; r: string[] }>();
  const add = (id: string, k: string, side: 'l' | 'r') => {
    if (!by.has(k)) by.set(k, { l: [], r: [] });
    by.get(k)![side].push(id);
  };
  ownL.forEach((x) => add(x.id, keyL.get(x.id)!, 'l'));
  // (one both sides have goes where the local side has it, in both lists – an anchor of the order)
  ownR.forEach((x) => add(x.id, keyL.get(x.id) ?? keyOf(x), 'r'));
  const after: Record<string, string[]> = {};
  for (const [k, { l, r }] of by) after[k] = mergeOrder(l, r) ?? [...l, ...r.filter((id) => !l.includes(id))];
  return { ...g, after };
}

/** The words of elements' texts. */
const wordSet = (bs: Block[]) => new Set(bs.flatMap((b) => tokens(b.text).filter((t) => WORD.test(t))));

/** Aligns a chain; trailing new elements that carry nothing of the base are left out of it. */
function alignChain(
  region: string[],
  starts: Map<string, number>,
  blocks: Block[],
  base: Map<string, Block>,
  other?: Set<string>,
  otherLacks?: (id: string) => boolean,
): Chain | null {
  let bs = blocks;
  // Words the other side has that are not the base's (typed on both: merged before).
  const inRegion = new Set(region);
  const shared = other && new Set([...other].filter((t) => !inRegion.has(t)));
  // Trailing new elements without a single word of the base are left out at once (a long paste).
  const words = new Set(region.filter((t) => WORD.test(t)));
  while (bs.length > 1 && !base.has(bs[bs.length - 1].id) && !tokens(bs[bs.length - 1].text).some((t) => words.has(t))) bs = bs.slice(0, -1);
  for (;;) {
    const c = align(region, starts, bs, shared, otherLacks);
    if (c) return c;
    if (bs.length < 2 || base.has(bs[bs.length - 1].id)) return null;
    bs = bs.slice(0, -1);
  }
}

/** Whether a side kept a word of a member's base text (tokens [lo, hi) of the region). */
function keptWord(c: Chain, region: string[], lo: number, hi: number): boolean {
  for (let i = lo; i < hi; i++) if (c.m[i] >= 0 && WORD.test(region[i])) return true;
  return false;
}

/**
 * The white space a side put where a border of the base was (it joined there). When the last word
 * before the border is not found as it was (changed or deleted) but the first one after it is: the
 * white space before that one (none when something is glued to it), not `sure` – the side edited the
 * seam; else null (not known – glued, or nothing of the side before it). Text between the two that
 * the side `other` (which kept the border) has too, part at the end of the element before it and the
 * rest at the start of the next (#109): the seam is where `other` has the border – the white space
 * before the first word after it.
 */
function joinSpace(c: Chain, region: string[], at: number, other?: Chain): { ws: string; sure: boolean } | null {
  const h = headOf(region, at);
  let i = at;
  while (i < region.length && WS.test(region[i])) i++;
  const nx = i < region.length ? c.m[i] : -1;
  if (other && h >= 0 && c.m[h] >= 0 && nx > c.m[h] && other.m[h] >= 0 && other.m[i] > other.m[h]) {
    const typed = c.joined.slice(c.m[h] + 1, nx);
    const o = other.joined.slice(other.m[h] + 1, other.m[i]);
    const sep = o.indexOf(SEP);
    const words = (t: string[]) => t.filter((x) => WORD.test(x));
    const before = words(o.slice(0, sep));
    const all = [...before, ...words(o.slice(sep + 1))];
    const tw = words(typed);
    if (!typed.includes(SEP) && sep >= 0 && before.length && tw.join(' ') === all.join(' ')) {
      // (the first word after the border: after the typed words `other` has before it)
      let at = typed.length;
      for (let k = 0, n = 0; k < typed.length; k++) {
        if (WORD.test(typed[k]) && n++ === before.length) {
          at = k;
          break;
        }
      }
      let ws = '';
      for (let j = at - 1; j >= 0 && WS.test(typed[j]); j--) ws = typed[j] + ws;
      return { ws, sure: true };
    }
  }
  if (h >= 0 && c.m[h] < 0) {
    if (i >= region.length || c.m[i] < 0) return null;
    let ws = '';
    let j = c.m[i] - 1;
    for (; j >= 0 && WS.test(c.joined[j]); j--) ws = c.joined[j] + ws;
    // Nothing of the side before it (it deleted all of the text before the seam): not known.
    return j < 0 || c.joined[j] === SEP ? null : { ws, sure: false };
  }
  const p = h >= 0 ? c.m[h] : -1;
  let ws = '';
  for (let j = p + 1; j < c.joined.length && WS.test(c.joined[j]); j++) ws += c.joined[j];
  return { ws, sure: true };
}

/** A cut of the merge: where in the region, and the element each side starts there. */
interface Cut {
  at: number;
  l?: string;
  r?: string;
  /** A border of the base (both sides kept it). */
  member?: number;
}

/** A region starting at base element `i`: its plan, or null (merged as before). */
function planRegion(i: number, base: Project, local: Project, remote: Project, B: Map<string, Block>): { region: Region; next: number } | null {
  const bl = base.blocks;
  const o = bl[i];
  const L = posOf(local);
  const R = posOf(remote);
  // Members: `o` and the base elements after it that a side does not have (joined there – checked
  // below by the words it kept), of the same type.
  let n = 1;
  while (i + n < bl.length && bl[i + n].type === o.type && !(L.has(bl[i + n].id) && R.has(bl[i + n].id))) n++;
  for (; n >= 1; n--) {
    const members = bl.slice(i, i + n);
    const region: string[] = [];
    const starts = new Map<string, number>();
    const sepAt: number[] = [];
    members.forEach((b, j) => {
      if (j) {
        sepAt.push(region.length);
        region.push(' ');
      }
      starts.set(b.id, region.length);
      region.push(...tokens(b.text));
    });
    const memberStart = (j: number) => starts.get(members[j].id)!;
    const memberEnd = (j: number) => (j + 1 < n ? sepAt[j] : region.length);
    // (twice: a text in the other side's parts is no text of this side's own – merged before)
    // (words of the members both sides lack: joined on both)
    const joined = wordSet(members.filter((m) => !L.has(m.id) && !R.has(m.id)));
    const ql0 = chainOf(local, o, members, B, undefined, joined);
    const qr0 = chainOf(remote, o, members, B, undefined, joined);
    const ql = chainOf(local, o, members, B, wordSet(qr0.blocks), joined);
    const qr = chainOf(remote, o, members, B, wordSet(ql0.blocks), joined);
    if (ql.stray || qr.stray) continue;
    // Nothing after it on either side (the common case): not a region – no alignment needed.
    if (n === 1 && ql.blocks.length === 1 && qr.blocks.length === 1) return null;
    const cl = alignChain(region, starts, ql.blocks, B, wordSet(qr.blocks), (id) => !R.has(id));
    const cr = alignChain(region, starts, qr.blocks, B, wordSet(ql.blocks), (id) => !L.has(id));
    if (!cl || !cr) continue;
    // A member a side doesn't have: joined there only when that side kept a word of it, and the other
    // side kept the member's type, synopsis and colour (they would be lost in the join).
    const has = (c: Chain, id: string) => c.blocks.some((b) => b.id === id);
    const sameFields = (c: Chain, m: Block) => {
      const x = c.blocks.find((b) => b.id === m.id);
      return !x || (x.type === m.type && (x.synopsis ?? '') === (m.synopsis ?? '') && (x.color ?? '') === (m.color ?? '') && (x.dual ?? 0) === (m.dual ?? 0) && imageKey(x.img) === imageKey(m.img));
    };
    let bad = -1;
    for (let j = 1; j < n && bad < 0; j++) {
      for (const [c, d] of [
        [cl, cr],
        [cr, cl],
      ] as const) {
        if (!has(c, members[j].id) && (!keptWord(c, region, memberStart(j), memberEnd(j)) || !sameFields(d, members[j]))) bad = j;
      }
    }
    if (bad > 0) {
      n = bad + 1; // the loop's n-- makes it `bad`
      continue;
    }
    // Nothing changed in the borders: not a region.
    const newL = cl.blocks.slice(1).filter((b) => !B.has(b.id));
    const newR = cr.blocks.slice(1).filter((b) => !B.has(b.id));
    if (n === 1 && !newL.length && !newR.length) return null;
    // A new element of one chain that the other side has outside its chain: not certain.
    const lids = new Set(cl.blocks.map((b) => b.id));
    const rids = new Set(cr.blocks.map((b) => b.id));
    if (newL.some((b) => R.has(b.id) && !rids.has(b.id)) || newR.some((b) => L.has(b.id) && !lids.has(b.id))) continue;
    const plan = mergeCuts(o, members, region, starts, sepAt, cl, cr, B);
    if (!plan || goneElsewhere(plan, ql.blocks, cl, qr.blocks, cr)) continue;
    return { region: placeOwn(plan, ql.own, qr.own), next: i + n };
  }
  return null;
}

/**
 * A part one side deleted whole, but that side has a word of it in an element left out of its chain
 * (after a new text of its own): the deletion is not certain.
 */
function goneElsewhere(plan: Region, ql: Block[], cl: Chain, qr: Block[], cr: Chain): boolean {
  const left = (q: Block[], c: Chain) =>
    new Set(q.filter((b) => !c.blocks.includes(b)).flatMap((b) => tokens(b.text).filter((t) => WORD.test(t))));
  let wl: Set<string> | undefined;
  let wr: Set<string> | undefined;
  return plan.segs.some((s) => {
    if (!s.gone) return false;
    // `loser` is the side that kept the part: the other side deleted it.
    const w = s.gone.loser === 'remote' ? (wl ??= left(ql, cl)) : (wr ??= left(qr, cr));
    return tokens(s.base.text).some((t) => WORD.test(t) && w.has(t));
  });
}

/** The cuts of both sides merged 3-way, and the parts between them. */
function mergeCuts(
  o: Block,
  members: Block[],
  region: string[],
  starts: Map<string, number>,
  sepAt: number[],
  cl: Chain,
  cr: Chain,
  B: Map<string, Block>,
): Region | null {
  const atOf = (c: Chain) => new Map(c.blocks.map((b, j) => [b.id, c.at[j]]));
  const al = atOf(cl);
  const ar = atOf(cr);
  const cuts: Cut[] = [];
  const absorbed: string[] = [];
  // Borders of the base: kept only when both sides kept them.
  members.forEach((m, j) => {
    if (!j) return;
    if (al.has(m.id) && ar.has(m.id)) cuts.push({ at: starts.get(m.id)!, l: m.id, r: m.id, member: j });
    else absorbed.push(m.id);
  });
  // New borders: there when either side made one; the same element on both sides is one; two new
  // elements at the same place are one (A8).
  for (const [id, at] of al) {
    if (B.has(id)) continue;
    cuts.push(ar.has(id) ? { at: Math.min(at, ar.get(id)!), l: id, r: id } : { at, l: id });
  }
  for (const [id, at] of ar) {
    if (B.has(id) || al.has(id)) continue;
    const same = cuts.find((c) => c.at === at && c.l && !c.r && !B.has(c.l));
    if (same) same.r = id;
    else cuts.push({ at, r: id });
  }
  cuts.sort((x, y) => x.at - y.at);
  for (let j = 1; j < cuts.length; j++) if (cuts[j].at <= cuts[j - 1].at) return null;
  for (const [key, c] of [
    ['l', cl],
    ['r', cr],
  ] as const) {
    const mine = cuts.map((x) => x[key]).filter((x): x is string => !!x);
    const chain = c.blocks.slice(1).map((b) => b.id).filter((id) => mine.includes(id));
    if (mine.join() !== chain.join()) return null;
  }
  // The white space at a removed border: the side that joined decides (both joined: none in the base).
  const wsAt = new Map<number, string>();
  members.forEach((m, j) => {
    if (!j || !absorbed.includes(m.id)) return;
    const jl = !al.has(m.id);
    const jr = !ar.has(m.id);
    const at = starts.get(m.id)!;
    if (jl && jr) {
      // Both joined: the same space on both is the base's; different ones are each side's own. A side
      // that edited the seam (did not keep the word before it) decides only when the other did too.
      const known = [joinSpace(cl, region, at), joinSpace(cr, region, at)].filter((x) => x !== null);
      const sure = known.filter((x) => x.sure);
      const use = sure.length ? sure : known;
      wsAt.set(j, use.length === 1 || (use.length === 2 && use[0].ws === use[1].ws) ? use[0].ws : '');
    } else wsAt.set(j, joinSpace(jl ? cl : cr, region, at, jl ? cr : cl)?.ws ?? '');
  });
  const segAt = [0, ...cuts.map((c) => c.at), region.length];
  const nseg = cuts.length + 1;
  // Base parts: the region's tokens, a removed border's separator as the joining side's space.
  const baseText: string[] = [];
  const baseSrc: Src[][] = [];
  // Each region token: its member and where it is in the member's text.
  const tokMember: number[] = [];
  const tokOff: number[] = [];
  {
    let j = 0;
    let off = 0;
    region.forEach((t, x) => {
      if (sepAt[j] === x) {
        j++;
        off = 0;
        tokMember.push(-1);
        tokOff.push(0);
        return;
      }
      tokMember.push(j);
      tokOff.push(off);
      off += t.length;
    });
  }
  for (let s = 0; s < nseg; s++) {
    let t = '';
    const src: Src[] = [];
    for (let x = segAt[s]; x < segAt[s + 1]; x++) {
      const j = sepAt.indexOf(x);
      if (j >= 0) t += wsAt.get(j + 1) ?? '';
      else {
        addSrc(src, { id: members[tokMember[x]].id, from: tokOff[x], len: region[x].length, at: t.length });
        t += region[x];
      }
    }
    baseText.push(t);
    baseSrc.push(src);
  }
  // A side's parts: its elements cut at the other cuts; an element whose border was removed goes on
  // the part before it.
  const sidePieces = (c: Chain, key: 'l' | 'r'): { text: string; own?: Block; src: Src[] }[] | null => {
    const out: { text: string; own?: Block; src: Src[] }[] = Array.from({ length: nseg }, () => ({ text: '', src: [] }));
    const segOf = (id: string) => cuts.findIndex((x) => x[key] === id) + 1;
    const ownIds = new Set(c.blocks.map((b) => b.id));
    let cur = 0;
    for (let b = 0; b < c.blocks.length; b++) {
      const blk = c.blocks[b];
      const lo = c.at[b];
      const hi = b + 1 < c.blocks.length ? c.at[b + 1] : region.length;
      const inner = cuts.filter((x) => x.at > lo && x.at < hi && !(x[key] && ownIds.has(x[key]!)));
      const parts = project(region, lo, hi, blk.text, inner.map((x) => x.at));
      if (!parts) return null;
      let start = b === 0 ? 0 : segOf(blk.id);
      // A border this side kept, removed by the other side, which started a new element there.
      if (b > 0 && start === 0) {
        const at = cuts.findIndex((x) => x.at === lo && !(x[key] && ownIds.has(x[key]!)));
        if (at >= 0) start = at + 1;
      }
      if (start > 0) cur = start;
      let off = 0;
      parts.forEach((text, k) => {
        if (k > 0) cur = cuts.indexOf(inner[k - 1]) + 1;
        const seg = out[cur];
        if (k === 0 && b > 0 && start === 0) {
          // A border this side kept but the other removed: joined with the joining side's space.
          const j = members.findIndex((m) => m.id === blk.id);
          const left = trimEnd(seg.text);
          const right = trimStart(text);
          let ws = wsAt.get(j) ?? ' ';
          // Joined without a space, but this side changed the word at the seam: two words never glue.
          const before = region[headOf(region, sepAt[j - 1])] ?? '';
          const last = tokens(left).filter((t) => !WS.test(t)).pop() ?? '';
          if (!ws && WORD.test(left.slice(-1)) && WORD.test(right.charAt(0)) && last !== before) ws = ' ';
          seg.src = seg.src.filter((x) => x.at < left.length).map((x) => ({ ...x, len: Math.min(x.len, left.length - x.at) }));
          addSrc(seg.src, { id: blk.id, from: off + text.length - right.length, len: right.length, at: left.length + ws.length });
          seg.text = left + ws + right;
        } else {
          addSrc(seg.src, { id: blk.id, from: off, len: text.length, at: seg.text.length });
          seg.text += text;
          if (k === 0) seg.own = blk;
        }
        off += text.length;
      });
    }
    return out;
  };
  const pl = sidePieces(cl, 'l');
  const pr = sidePieces(cr, 'r');
  if (!pl || !pr) return null;
  const segs: SegView[] = [];
  const idOf = (s: number) => {
    const c = s ? cuts[s - 1] : { at: 0, l: o.id, r: o.id };
    return c.l && c.r ? (c.l < c.r ? c.l : c.r) : (c.l ?? c.r)!;
  };
  // A split-off part one side deleted whole (it has no element of its own there).
  const goneSide = (s: number) => {
    if (!s || B.has(idOf(s)) || isBlank(baseText[s])) return null;
    const le = !pl[s].own && isBlank(pl[s].text);
    const re = !pr[s].own && isBlank(pr[s].text);
    return le || re ? { le, re } : null;
  };
  for (let s = 0; s < nseg; s++) {
    const c = s ? cuts[s - 1] : { at: 0, l: o.id, r: o.id };
    const id = idOf(s);
    const drop = c.l && c.r && c.l !== c.r ? (c.l < c.r ? c.r : c.l) : undefined;
    const bm = B.get(id);
    // The base of a split-off part: the element's type, no synopsis / colour.
    const bt = baseText[s];
    const vb0: Block = bm ? { ...bm, text: bt } : { id, type: o.type, text: bt };
    // White space at the end of a part before a new border (where Enter left it or not) is never a
    // change: the side that made the border decides it (both did, differently: none). The borders
    // after it up to the next part that stays count (a deleted part between: its borders are gone).
    const next = s < nseg - 1 ? cuts[s] : undefined;
    let tail: string | undefined;
    if (next && !(next.l && next.l === next.r && B.has(next.l))) {
      const ws = (t: string) => t.slice(trimEnd(t).length);
      const run = [next];
      let g = s + 1;
      for (; g < nseg && goneSide(g); g++) if (g < nseg - 1) run.push(cuts[g]);
      const tl = run.some((x) => x.l) ? ws(pl[s].text) : undefined;
      const tr = run.some((x) => x.r) ? ws(pr[s].text) : undefined;
      // (all the parts after it deleted: no new border left – its text as each side has it)
      if (g < nseg) tail = tl !== undefined && tr !== undefined ? (tl === tr ? tl : '') : (tl ?? tr);
    }
    const norm = (t: string) => (tail === undefined || isBlank(t) ? t : trimEnd(t) + tail);
    const vb: Block = { ...vb0, text: norm(bt) };
    const side = (p: { text: string; own?: Block }): Block => (p.own ? { ...p.own, id, text: norm(p.text) } : { ...vb, text: norm(p.text) });
    const v: SegView = { id, base: vb, local: side(pl[s]), remote: side(pr[s]), src: { base: baseSrc[s], local: pl[s].src, remote: pr[s].src } };
    if (drop) v.drop = drop;
    const gs = goneSide(s);
    if (gs) {
      const kept = gs.le ? pr[s].text : pl[s].text;
      v.gone = { other: gs.le && gs.re ? '' : kept, loser: gs.le ? 'remote' : 'local', splitOnly: flat(kept) === flat(baseText[s]) };
    }
    segs.push(v);
  }
  if (new Set(segs.map((x) => x.id)).size !== segs.length) return null;
  const into: Record<string, string> = {};
  for (const id of absorbed) {
    const at = starts.get(id)!;
    let s = nseg - 1;
    while (s > 0 && segAt[s] > at) s--;
    while (s > 0 && segs[s].gone) s--;
    into[id] = segs[s].id;
  }
  return { k: o.id, segs, absorbed, into };
}

/** A split of `o` on the one side that has it (the other deleted it, A14). */
function deletedSplit(i: number, bl: Block[], p: Project, side: Side, B: Map<string, Block>): Deleted | null {
  const o = bl[i];
  const region = tokens(o.text);
  const starts = new Map([[o.id, 0]]);
  const q = chainOf(p, o, [o], B);
  const c = alignChain(region, starts, q.blocks, B);
  if (!c || c.blocks.length < 2) return null;
  // A part that also carries a following element of the base (joined on this side): not only `o`'s
  // split.
  const own = posOf(p);
  const others = new Set<string>();
  for (let k = i + 1; k < bl.length && !own.has(bl[k].id); k++) for (const t of tokens(bl[k].text)) if (WORD.test(t)) others.add(t);
  const matched = new Set<number>();
  c.m.forEach((j) => {
    if (j >= 0) matched.add(j);
  });
  if (c.joined.some((t, j) => !matched.has(j) && WORD.test(t) && others.has(t))) return null;
  let text = trimEnd(c.blocks[0].text);
  for (let b = 1; b < c.blocks.length; b++) {
    const at = c.at[b];
    const ws = region.slice(headOf(region, at) + 1, at).join('') || ' ';
    text += ws + trimEnd(trimStart(c.blocks[b].text));
  }
  return { k: o.id, ids: c.blocks.slice(1).map((b) => b.id), side, text, splitOnly: flat(text) === flat(o.text) };
}

/**
 * An element both sides deleted, each keeping split-off parts of it as new elements: the parts made at
 * the same place on both are one (A8 – never twice); a part only one side kept is deleted with a record
 * (A15). Only for new elements mostly of its words, and never when a side has a word of a deleted part
 * elsewhere there (else as before).
 */
function bothDeletedSplit(i: number, base: Project, local: Project, remote: Project, B: Map<string, Block>): Region | null {
  const bl = base.blocks;
  const o = bl[i];
  // A side's new elements where `o` was: after the nearest earlier element of the base it has. Only
  // elements most of whose words are words of `o` (a new text that shares a word is not a part).
  const own = new Set(tokens(o.text).filter((t) => WORD.test(t)));
  const fromO = (b: Block) => mostly(own, b, own);
  const after = (p: Project): { out: Block[]; all: Block[]; own: Own[] } => {
    const pos = posOf(p);
    let k = 0;
    for (let j = i - 1; j >= 0; j--) {
      const at = pos.get(bl[j].id);
      if (at !== undefined) {
        k = at + 1;
        break;
      }
    }
    // `all`: every new element there, up to the next element of the base.
    // `own`: new texts of the side's own between the parts (#108) – not parts, kept where they are.
    const out: Block[] = [];
    const all: Block[] = [];
    const own: Own[] = [];
    let open = true;
    for (; k < p.blocks.length; k++) {
      const b = p.blocks[k];
      if (B.has(b.id)) break;
      all.push(b);
      if (!open) continue;
      if (isBlank(b.text)) {
        own.push({ id: b.id, before: [o.id, ...out.map((x) => x.id)] });
        continue;
      }
      // Another type (a character and dialogue typed in between): the side's own (only between parts).
      if (b.type !== o.type && (b.type === 'scene' || own.length >= OWN_MAX)) open = false;
      else if (b.type !== o.type && !fromO(b)) own.push({ id: b.id, before: [o.id, ...out.map((x) => x.id)] });
      else if (fromO(b)) {
        out.push(b);
        for (const x of own) x.next ??= b.id;
      }
      else own.push({ id: b.id, before: [o.id, ...out.map((x) => x.id)] });
    }
    // Own texts after the last part are not between parts: left where they are.
    const last = out.length ? all.indexOf(out[out.length - 1]) : -1;
    return { out, all, own: own.filter((x) => all.findIndex((b) => b.id === x.id) < last) };
  };
  const { out: nl, all: al, own: ol } = after(local);
  const { out: nr, all: ar, own: or } = after(remote);
  if (!nl.length || !nr.length) return null;
  const v: Block = { ...o, text: '' };
  const region = tokens(o.text);
  const starts = new Map([[o.id, 0]]);
  const cl = alignChain(region, starts, [v, ...nl], B, wordSet(nr));
  const cr = alignChain(region, starts, [v, ...nr], B, wordSet(nl));
  if (!cl || !cr || cl.blocks.length < 2 || cr.blocks.length < 2) return null;
  const plan = mergeCuts(v, [v], region, starts, [], cl, cr, B);
  // A new element of one chain that the other side has outside its chain: not certain.
  const L = posOf(local);
  const R = posOf(remote);
  const inC = (c: Chain, id: string) => c.blocks.some((b) => b.id === id);
  if (cl.blocks.some((b) => R.has(b.id) && !inC(cr, b.id)) || cr.blocks.some((b) => L.has(b.id) && !inC(cl, b.id))) return null;
  if (!plan || goneElsewhere(plan, al, cl, ar, cr)) return null;
  // The deleted element itself is not a part (both deleted it).
  const segs = plan.segs.slice(1);
  const first = segs.find((x) => !x.gone);
  if (!first) return null;
  return placeOwn({ k: first.id, segs, absorbed: [], into: {} }, ol, or);
}

/** The plan for a merge: regions of split / joined elements, elements deleted vs split. */
export function restructurePlan(base: Project, local: Project, remote: Project): RestructurePlan {
  const B = new Map(base.blocks.map((b) => [b.id, b]));
  const L = new Set(local.blocks.map((b) => b.id));
  const R = new Set(remote.blocks.map((b) => b.id));
  const regions: Region[] = [];
  const deleted: Deleted[] = [];
  for (let i = 0; i < base.blocks.length; ) {
    const o = base.blocks[i];
    const inL = L.has(o.id);
    const inR = R.has(o.id);
    if (inL && inR) {
      const r = planRegion(i, base, local, remote, B);
      if (r) {
        regions.push(r.region);
        i = r.next;
        continue;
      }
    } else if (inL || inR) {
      const d = deletedSplit(i, base.blocks, inL ? local : remote, inL ? 'local' : 'remote', B);
      if (d) deleted.push(d);
    } else {
      const r = bothDeletedSplit(i, base, local, remote, B);
      if (r) regions.push(r);
    }
    i++;
  }
  // An element in two entries: the later entry dropped (merged as before).
  const seen = new Set<string>();
  const fresh = (ids: string[]) => {
    if (ids.some((id) => seen.has(id))) return false;
    ids.forEach((id) => seen.add(id));
    return true;
  };
  const rs = regions.filter((r) => fresh([r.k, ...r.absorbed, ...r.segs.flatMap((s) => [s.id, ...(s.drop ? [s.drop] : [])])]));
  const ds = deleted.filter((d) => fresh([d.k, ...d.ids]));
  return { regions: rs, deleted: ds };
}

/** What `applyPlan` did to the merged project, for the per-element merge and the records. */
export interface Applied {
  views: Map<string, SegView>;
  /** Joined into the element before them: never "deleted vs edited". */
  absorbed: Set<string>;
  /** Parts removed (A15): their id and the text to record. */
  gone: { id: string; other: string; loser: Side; splitOnly: boolean }[];
  /** Elements deleted vs split (A14): the split side's whole text, and whether it was only split. */
  deletedText: Map<string, { text: string; splitOnly: boolean; side: Side }>;
  /** Ids removed from the merged project (dropped duplicates, gone parts, parts of deleted elements). */
  removed: Set<string>;
}

/** Removes an element and what only it had (revision marks, scene number). */
function removeBlock(p: Project, id: string, keep?: string): void {
  p.blocks = p.blocks.filter((b) => b.id !== id);
  delete p.revisions.marks[id];
  const numbers = p.sceneLock?.numbers?.[id];
  if (p.sceneLock?.numbers) delete p.sceneLock.numbers[id];
  if (!keep) return;
  // Became a part of `keep` (A8, a join): what pointed to it points to the element that stays.
  for (const n of p.notes ?? []) if (n.blockId === id) n.blockId = keep;
  for (const b of p.beatBoard?.beats ?? []) if (b.sceneId === id) b.sceneId = keep;
  // Further scenes of a card (D-112): the same, never twice, never the card's main scene again.
  const more = p.beatBoard?.canvas?.scenes;
  if (more) {
    for (const beatId of Object.keys(more)) {
      const main = p.beatBoard.beats.find((b) => b.id === beatId)?.sceneId;
      const list = [...new Set(more[beatId].map((x) => (x === id ? keep : x)))].filter((x) => x !== main);
      if (list.length) more[beatId] = list;
      else delete more[beatId];
    }
  }
  if (p.bible?.links) {
    const has = new Set(p.bible.links.filter((l) => l.sceneId === keep).map((l) => l.entityId));
    p.bible.links = p.bible.links.filter((l) => l.sceneId !== id || !has.has(l.entityId));
    for (const l of p.bible.links) if (l.sceneId === id) l.sceneId = keep;
  }
  for (const d of p.schedule?.days ?? []) {
    const planned = p.schedule.days.some((x) => x.items.some((it) => it.sceneId === keep));
    d.items = d.items.filter((it) => it.sceneId !== id || !planned);
    for (const it of d.items) if (it.sceneId === id) it.sceneId = keep;
  }
  if (p.sceneLock?.numbers && numbers !== undefined && p.sceneLock.numbers[keep] === undefined) p.sceneLock.numbers[keep] = numbers;
}

/**
 * Applies the plan's structure to the merged project (after the replay, before the per-element merge):
 * duplicates, joined and deleted parts removed, the parts of a region together in their order where
 * its first element is. A region whose parts are not all there (the replay decided otherwise) is
 * left out.
 */
export function applyPlan(merged: Project, plan: RestructurePlan): Applied {
  const has = (id: string) => merged.blocks.some((b) => b.id === id);
  const out: Applied = { views: new Map(), absorbed: new Set(), gone: [], deletedText: new Map(), removed: new Set() };
  for (const g of plan.regions) {
    const ids = g.segs.filter((s) => !s.gone).map((s) => s.id);
    if (!ids.every(has)) continue;
    for (const id of g.absorbed) {
      // (also when the replay already removed it: what pointed to it moves)
      removeBlock(merged, id, g.into[id]);
      out.absorbed.add(id);
    }
    for (const s of g.segs) {
      if (s.drop) {
        removeBlock(merged, s.drop, s.gone ? undefined : s.id);
        out.removed.add(s.drop);
      }
      if (s.gone) {
        if (has(s.id)) removeBlock(merged, s.id);
        out.removed.add(s.id);
        out.gone.push({ id: s.id, ...s.gone });
        continue;
      }
      out.views.set(s.id, s);
    }
    // Order: the parts together where the first one is, in the order of the text; a side's own
    // elements between them right after the part they follow (#108).
    const own = g.after ?? {};
    const find = (id: string) => merged.blocks.find((b) => b.id === id);
    const ownOf = (key: string) => (own[key] ?? []).map(find).filter((b): b is Block => !!b);
    const ownIds = new Set(Object.values(own).flat());
    const parts = [...ownOf(''), ...ids.flatMap((id) => [find(id)!, ...ownOf(id)])];
    const rest = merged.blocks.filter((b) => (!ids.includes(b.id) || b.id === g.k) && (!ownIds.has(b.id) || b.id === g.k));
    rest.splice(
      rest.findIndex((b) => b.id === g.k),
      1,
      ...parts,
    );
    merged.blocks = rest;
  }
  for (const d of plan.deleted) {
    if (has(d.k)) continue; // the deletion did not win in the replay
    // The script never ends up empty (merged as before).
    if (merged.blocks.every((b) => d.ids.includes(b.id))) continue;
    for (const id of d.ids) {
      if (has(id)) removeBlock(merged, id);
      out.removed.add(id);
    }
    out.deletedText.set(d.k, { text: d.text, splitOnly: d.splitOnly, side: d.side });
  }
  return out;
}
