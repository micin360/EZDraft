/**
 * Split and joined script elements in a 3-way merge (#32).
 *
 * `merge3` merges the content of elements by id. An element split with Enter on one side moves the
 * end of its text to a new element (a new id); merged by id, the other side's edit of that end looked
 * like a conflict with a deletion, and the end ended up twice. Here a split (and a join with
 * Backspace / Delete) is recognised, the base and the other side are cut at the same places, and
 * every part is merged as an element of its own with the usual rules – the edit lands in the part it
 * belongs to, once:
 *  - one side split, the other edited (A1); both split at the same place -> one element (A8, the
 *    smaller id stays, the same on every device); both split at other places -> all cuts (A9);
 *  - a split-off part the other side deleted -> deleted, with a record (A15); the whole element
 *    deleted on the other side -> the split-off parts too, one record (A14);
 *  - joined on one side, the joined element edited on the other -> the edit in the joined text (J1).
 * Whenever the places are not certain (an edit right at a cut, the element changed in another way),
 * nothing is planned and the merge is as before. Pure functions, deterministic.
 */
import type { Block, Project } from '../types';
import { matchMap, tokens } from './mergetext';

/** A part of one version of an element: its fields and its text. */
export interface Piece {
  blk: Block;
}
/** One part of a planned element: the texts the per-element merge uses. */
export interface SegView {
  id: string;
  base: Block;
  local: Block;
  remote: Block;
  /** A side's block that becomes this part too (both split at the same place): removed (A8). */
  drop?: string;
  /** The part one side deleted whole (A15): removed; the other side's text is recorded. */
  gone?: { other: string; loser: 'local' | 'remote'; splitOnly: boolean };
}
export interface Group {
  k: string;
  segs: SegView[];
}
/** An element deleted on one side and split on the other (A14). */
export interface Deleted {
  k: string;
  ids: string[];
  side: 'local' | 'remote';
  /** The split side's whole text (its parts joined as in the base). */
  text: string;
  splitOnly: boolean;
}
/** An element joined into its predecessor on one side, edited on the other (J1). */
export interface Join {
  k: string;
  absorbed: string;
  view: SegView;
}
export interface RestructurePlan {
  groups: Group[];
  deleted: Deleted[];
  joins: Join[];
}

const SEP = '\u0000';
const WS = /^\s+$/;
const WORD = /[\p{L}\p{N}]/u;

type Side = 'local' | 'remote';

/** A split on one side: its element ids in order and the cuts (token index in the base text). */
interface SideSplit {
  ids: string[];
  cuts: number[];
}

/** Last non-white-space token before index `at` (-1 = none). */
function headOf(t: string[], at: number): number {
  for (let i = at - 1; i >= 0; i--) if (!WS.test(t[i])) return i;
  return -1;
}

/**
 * Where the parts of a split lie in the base: the token index of each cut, or null when not certain.
 * Each cut: the first kept token after it and the last kept token before it are neighbours in the
 * base (only white space between them – nothing deleted or rewritten at the cut), and every part
 * kept at least one word and at least half of its tokens.
 */
function cutsOf(base: string[], parts: string[]): number[] | null {
  if (parts.some((p) => p.includes(SEP))) return null;
  const joined = tokens(parts.join(SEP));
  const m = matchMap(base, joined);
  const inv = new Int32Array(joined.length).fill(-1);
  m.forEach((j, i) => {
    if (j >= 0) inv[j] = i;
  });
  // Part boundaries in the joined tokens.
  const seps: number[] = [];
  joined.forEach((t, j) => {
    if (t === SEP) seps.push(j);
  });
  if (seps.length !== parts.length - 1) return null;
  const bounds = [-1, ...seps, joined.length];
  for (let p = 0; p < parts.length; p++) {
    let solid = 0;
    let kept = 0;
    let word = false;
    for (let j = bounds[p] + 1; j < bounds[p + 1]; j++) {
      if (WS.test(joined[j])) continue;
      solid++;
      if (inv[j] >= 0) {
        kept++;
        if (WORD.test(joined[j])) word = true;
      }
    }
    if (!word || kept * 2 < solid) return null;
  }
  const cuts: number[] = [];
  for (const s of seps) {
    let hb = -1;
    for (let j = s - 1; j >= 0 && joined[j] !== SEP; j--) {
      if (!WS.test(joined[j]) && inv[j] >= 0) {
        hb = inv[j];
        break;
      }
    }
    let at = -1;
    for (let j = s + 1; j < joined.length && joined[j] !== SEP; j++) {
      if (!WS.test(joined[j]) && inv[j] >= 0) {
        at = inv[j];
        break;
      }
    }
    if (hb < 0 || at < 0 || at <= hb) return null;
    for (let i = hb + 1; i < at; i++) if (!WS.test(base[i])) return null;
    if (cuts.length && at <= cuts[cuts.length - 1]) return null;
    cuts.push(at);
  }
  return cuts;
}

/**
 * Cuts a text that covers base tokens [lo, hi) at the given base cuts (all inside the range): the
 * same places in this text, or null when an edit sits right at a cut. A part the text deleted is ''.
 */
function project(base: string[], lo: number, hi: number, text: string, cuts: number[]): string[] | null {
  if (!cuts.length) return [text];
  const range = base.slice(lo, hi);
  const t = tokens(text);
  const m = matchMap(range, t);
  const out: string[] = [];
  let from = 0;
  for (const c of cuts) {
    const at = c - lo;
    const hb = headOf(range, at);
    // Image of the last kept token at / before the head, and of the first kept token at / after the cut.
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
    for (let j = p + 1; j < q; j++) if (!WS.test(t[j])) return null;
    const cut = Math.max(q, from);
    out.push(t.slice(from, cut).join(''));
    from = cut;
  }
  out.push(t.slice(from).join(''));
  return out;
}

/** Blocks right after `k` in `p` that are new on this side only (not in the base or the other side). */
function newRun(p: Project, k: string, base: Map<string, Block>, other: Map<string, Block>): Block[] {
  const i = p.blocks.findIndex((b) => b.id === k);
  const run: Block[] = [];
  for (let j = i + 1; j < p.blocks.length; j++) {
    const b = p.blocks[j];
    if (base.has(b.id) || other.has(b.id) || !b.text.trim()) break;
    run.push(b);
  }
  return run;
}

/** A split of base element `o` on side `p` (the longest run of new elements that fits), or null. */
function sideSplit(o: Block, p: Project, own: Block, base: Map<string, Block>, other: Map<string, Block>): SideSplit | null {
  if (!own.text.trim()) return null;
  const run = newRun(p, o.id, base, other).filter((b) => b.type === own.type);
  const bt = tokens(o.text);
  for (let n = run.length; n >= 1; n--) {
    const parts = [own, ...run.slice(0, n)];
    const cuts = cutsOf(
      bt,
      parts.map((b) => b.text),
    );
    if (cuts) return { ids: parts.map((b) => b.id), cuts };
  }
  return null;
}

/** The parts of one side over the union of cuts: per segment its owner id (if it starts one) and text. */
function sidePieces(o: Block, bt: string[], own: Map<string, Block>, sp: SideSplit | null, cuts: number[]): { id?: string; blk?: Block; text: string }[] | null {
  const mine = sp ? sp.cuts : [];
  const ids = sp ? sp.ids : [o.id];
  const bounds = [0, ...mine, bt.length];
  const out: { id?: string; blk?: Block; text: string }[] = [];
  for (let b = 0; b < ids.length; b++) {
    const lo = bounds[b];
    const hi = bounds[b + 1];
    const blk = own.get(ids[b])!;
    const inner = cuts.filter((c) => c > lo && c < hi);
    const parts = project(bt, lo, hi, blk.text, inner);
    if (!parts) return null;
    parts.forEach((text, i) => out.push(i === 0 ? { id: blk.id, blk, text } : { text }));
  }
  return out;
}

const isBlank = (t: string) => !t.trim();
/** Text compared without its white space layout (a split moves only white space). */
const flat = (t: string) => t.normalize('NFC').replace(/\s+/g, ' ').trim();

/** The plan for a merge: groups of split elements, elements deleted vs split, joins. */
export function restructurePlan(base: Project, local: Project, remote: Project): RestructurePlan {
  const B = new Map(base.blocks.map((b) => [b.id, b]));
  const L = new Map(local.blocks.map((b) => [b.id, b]));
  const R = new Map(remote.blocks.map((b) => [b.id, b]));
  const groups: Group[] = [];
  const deleted: Deleted[] = [];
  const joins: Join[] = [];
  for (const o of base.blocks) {
    const lk = L.get(o.id);
    const rk = R.get(o.id);
    if (!lk && !rk) continue;
    const sl = lk ? sideSplit(o, local, lk, B, R) : null;
    const sr = rk ? sideSplit(o, remote, rk, B, L) : null;
    if (!sl && !sr) continue;
    const bt = tokens(o.text);
    if (!lk || !rk) {
      // A14: the other side deleted the element: its split-off parts go too, one record.
      const sp = (sl ?? sr)!;
      const side: Side = lk ? 'local' : 'remote';
      const own = side === 'local' ? L : R;
      const bounds = [...sp.cuts];
      const texts = sp.ids.map((id) => own.get(id)!.text);
      // Joined with the base's white space at each cut.
      let text = texts[0].replace(/\s+$/, '');
      bounds.forEach((c, i) => {
        const ws = bt.slice(headOf(bt, c) + 1, c).join('') || ' ';
        text += ws + texts[i + 1].replace(/^\s+/, '').replace(/\s+$/, '');
      });
      deleted.push({ k: o.id, ids: sp.ids.slice(1), side, text, splitOnly: flat(text) === flat(o.text) });
      continue;
    }
    const cuts = [...new Set([...(sl?.cuts ?? []), ...(sr?.cuts ?? [])])].sort((a, b) => a - b);
    const lp = sidePieces(o, bt, L, sl, cuts);
    const rp = sidePieces(o, bt, R, sr, cuts);
    if (!lp || !rp || lp.length !== cuts.length + 1 || rp.length !== cuts.length + 1) continue;
    const bounds = [0, ...cuts, bt.length];
    const segs: SegView[] = [];
    let ok = true;
    for (let i = 0; i <= cuts.length; i++) {
      const bText = bt.slice(bounds[i], bounds[i + 1]).join('');
      const li = lp[i];
      const ri = rp[i];
      const idL = li.id;
      const idR = ri.id;
      const id = idL && idR ? (idL < idR ? idL : idR) : (idL ?? idR);
      if (!id) {
        ok = false;
        break;
      }
      const drop = idL && idR && idL !== idR ? (idL < idR ? idR : idL) : undefined;
      // The base of a split-off part: the element's type, no synopsis / colour.
      const vb: Block = i === 0 ? { ...o, text: bText } : { id, type: o.type, text: bText };
      const side = (pc: { id?: string; blk?: Block; text: string }): Block => (pc.blk ? { ...pc.blk, id, text: pc.text } : { ...vb, text: pc.text });
      const v: SegView = { id, base: vb, local: side(li), remote: side(ri) };
      if (drop) v.drop = drop;
      if (i > 0 && !isBlank(bText)) {
        const le = isBlank(li.text);
        const re = isBlank(ri.text);
        if (le || re) {
          const keptText = le ? ri.text : li.text;
          v.gone = { other: le && re ? '' : keptText, loser: le ? 'remote' : 'local', splitOnly: flat(keptText) === flat(bText) };
        }
      }
      segs.push(v);
    }
    if (ok) groups.push({ k: o.id, segs });
  }
  // J1: joined on one side (the next base element gone, its text appended), edited on the other.
  for (let i = 0; i + 1 < base.blocks.length; i++) {
    const o = base.blocks[i];
    const d = base.blocks[i + 1];
    for (const [side, X, Y, yp] of [
      ['local', L, R, remote],
      ['remote', R, L, local],
    ] as const) {
      const xk = X.get(o.id);
      const yk = Y.get(o.id);
      const yd = Y.get(d.id);
      if (!xk || !yk || !yd || X.has(d.id) || o.type !== d.type) continue;
      if (yd.text === d.text) continue; // nothing to carry over: deleted as before
      if (yd.type !== d.type || (yd.synopsis ?? '') !== (d.synopsis ?? '') || (yd.color ?? '') !== (d.color ?? '')) continue;
      const yi = yp.blocks.findIndex((b) => b.id === o.id);
      if (yp.blocks[yi + 1]?.id !== d.id) continue;
      const bt = tokens(o.text.replace(/\s+$/, '') + SEP + d.text.replace(/^\s+/, ''));
      const xt = tokens(xk.text);
      const m = matchMap(bt, xt);
      const s = bt.indexOf(SEP);
      let p = -1;
      let q = -1;
      let kept = 0;
      let solid = 0;
      for (let j = s - 1; j >= 0; j--) if (!WS.test(bt[j]) && m[j] >= 0) {
        p = m[j];
        break;
      }
      for (let j = s + 1; j < bt.length; j++) {
        if (WS.test(bt[j])) continue;
        solid++;
        if (m[j] >= 0) {
          if (q < 0) q = m[j];
          kept++;
        }
      }
      if (p < 0 || q < 0 || q <= p || kept * 2 < solid) continue;
      if (xt.slice(p + 1, q).some((t) => !WS.test(t))) continue;
      const ws = xt.slice(p + 1, q).join('');
      const join = (a: string, b: string) => a.replace(/\s+$/, '') + ws + b.replace(/^\s+/, '');
      const vb: Block = { ...o, text: join(o.text, d.text) };
      const vy: Block = { ...yk, text: join(yk.text, yd.text) };
      const view: SegView = side === 'local' ? { id: o.id, base: vb, local: xk, remote: vy } : { id: o.id, base: vb, local: vy, remote: xk };
      joins.push({ k: o.id, absorbed: d.id, view });
    }
  }
  return dropCollisions({ groups, deleted, joins });
}

/** An element in two entries of the plan: both entries dropped (merged as before). */
function dropCollisions(p: RestructurePlan): RestructurePlan {
  const ids = (x: Group | Deleted | Join) =>
    'segs' in x ? x.segs.flatMap((s) => [s.id, ...(s.drop ? [s.drop] : [])]).concat(x.k) : 'ids' in x ? [x.k, ...x.ids] : [x.k, x.absorbed];
  const count = new Map<string, number>();
  for (const x of [...p.groups, ...p.deleted, ...p.joins]) for (const id of new Set(ids(x))) count.set(id, (count.get(id) ?? 0) + 1);
  const single = (x: Group | Deleted | Join) => [...new Set(ids(x))].every((id) => count.get(id) === 1);
  return { groups: p.groups.filter(single), deleted: p.deleted.filter(single), joins: p.joins.filter(single) };
}

/** What `applyPlan` did to the merged project, for the per-element merge and the records. */
export interface Applied {
  views: Map<string, SegView>;
  /** Joined into the predecessor: never "deleted vs edited". */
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
  if (p.sceneLock?.numbers) delete p.sceneLock.numbers[id];
  if (!keep) return;
  // A duplicate of `keep` (A8): what pointed to it points to the element that stays.
  for (const n of p.notes ?? []) if (n.blockId === id) n.blockId = keep;
  for (const b of p.beatBoard?.beats ?? []) if (b.sceneId === id) b.sceneId = keep;
}

/**
 * Applies the plan's structure to the merged project (after the replay, before the per-element merge):
 * duplicates and deleted parts removed, the parts of a group together in their order where the
 * element is. A group whose elements are not all there (the replay decided otherwise) is left out.
 */
export function applyPlan(merged: Project, plan: RestructurePlan): Applied {
  const has = (id: string) => merged.blocks.some((b) => b.id === id);
  const out: Applied = { views: new Map(), absorbed: new Set(), gone: [], deletedText: new Map(), removed: new Set() };
  for (const g of plan.groups) {
    const need = g.segs.filter((s) => !s.gone).map((s) => s.id);
    if (!need.every(has) || !has(g.k)) continue;
    for (const s of g.segs) {
      if (s.drop && has(s.drop)) {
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
    // Order: the parts right after the element, in the order of the text.
    const ids = g.segs.filter((s) => !s.gone).map((s) => s.id);
    const parts = ids.map((id) => merged.blocks.find((b) => b.id === id)!);
    const rest = merged.blocks.filter((b) => !ids.includes(b.id) || b.id === g.k);
    const at = rest.findIndex((b) => b.id === g.k);
    rest.splice(at, 1, ...parts);
    merged.blocks = rest;
  }
  for (const d of plan.deleted) {
    if (has(d.k)) continue; // the deletion did not win in the replay
    for (const id of d.ids) {
      if (has(id)) removeBlock(merged, id);
      out.removed.add(id);
    }
    out.deletedText.set(d.k, { text: d.text, splitOnly: d.splitOnly, side: d.side });
  }
  for (const j of plan.joins) {
    if (!has(j.k) || has(j.absorbed)) continue;
    delete merged.revisions.marks[j.absorbed];
    out.absorbed.add(j.absorbed);
    out.views.set(j.k, j.view);
  }
  return out;
}
