/**
 * Three-way merge of two versions of a project that diverged from a common base
 * (the same project saved on two devices, a file changed by another program …) – D-035.
 *
 * The structure of the script (order, new / deleted / moved elements) is merged by replaying both
 * versions as edits on top of the base in two CRDT replicas. The CONTENT is then decided per item
 * against the base, never by replaying both edits (that duplicated text typed on both sides):
 *  - script elements by id: text and synopsis with a 3-way text merge (`mergeText`), type and colour
 *    "the side that changed it";
 *  - every other item (notes, Bible, budget, schedule, Beat Board, title page …) field by field
 *    (`mergeJson`): lists of objects with an `id` are united, strings merged like text.
 * One side changed something -> that change; both the same -> once; one change contains the other
 * -> the longer one; really different changes in the same place -> both, local first (nothing is
 * lost, the user fixes it by hand); a really conflicting non-text value -> the local one.
 * The result is deterministic (fixed replica ids).
 */
import * as Y from 'yjs';
import type { Project } from '../types';
import { CONFLICT_COLLECTIONS, projectEntries, stableStringify, SyncEngine } from '../cloud/engine';

// ------------------------------------------------------------------ text

/** A change of the base: code points [s, e) replaced by `t`. */
interface Hunk {
  s: number;
  e: number;
  t: string[];
  side: 0 | 1;
}

/** Edits base -> other as hunks (Myers diff on code points; very different texts = one hunk). */
function hunks(a: string[], b: string[], side: 0 | 1, overSpace = true, maxD = 500): Hunk[] {
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let q = 0;
  while (q < a.length - p && q < b.length - p && a[a.length - 1 - q] === b[b.length - 1 - q]) q++;
  const A = a.slice(p, a.length - q);
  const B = b.slice(p, b.length - q);
  const n = A.length;
  const m = B.length;
  if (!n && !m) return [];
  if (!n || !m) return [{ s: p, e: p + n, t: B, side }];
  const max = Math.min(n + m, maxD);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  if (found < 0) return [{ s: p, e: p + n, t: B, side }];
  // Backtrack: one edit per step (insert one code point of B, or delete one of A).
  const edits: Omit<Hunk, 'side'>[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const w = trace[d];
    const k = x - y;
    const down = k === -d || (k !== d && w[off + k - 1] < w[off + k + 1]);
    const pk = down ? k + 1 : k - 1;
    const px = w[off + pk];
    const py = px - pk;
    edits.push(down ? { s: p + px, e: p + px, t: [B[py]] } : { s: p + px, e: p + px + 1, t: [] });
    x = px;
    y = py;
  }
  // Adjacent single edits -> one hunk.
  const out: Hunk[] = [];
  for (const h of edits.reverse()) {
    const last = out[out.length - 1];
    if (last && h.s <= last.e) {
      last.e = Math.max(last.e, h.e);
      last.t.push(...h.t);
    } else out.push({ s: h.s, e: h.e, t: [...h.t], side });
  }
  return slideRight(a, overSpace ? joinOverSpace(a, out) : out);
}

/**
 * Changes separated only by white space are one change: otherwise the space between them could be
 * "kept" by one diff and replaced by the other (both equally short), splitting the same edit
 * differently on the two sides.
 */
function joinOverSpace(a: string[], hs: Hunk[]): Hunk[] {
  const out: Hunk[] = [];
  for (const h of hs) {
    const last = out[out.length - 1];
    if (last && a.slice(last.e, h.s).every((t) => /^\s+$/.test(t))) {
      last.t.push(...a.slice(last.e, h.s), ...h.t);
      last.e = h.e;
    } else out.push(h);
  }
  return out;
}

/**
 * A pure insertion / deletion that could sit at several places (inserting " x" before or after a
 * space that is already there) is moved as far right as it goes – so the same edit made on both
 * sides is always at the same place, whichever way each diff happened to align it.
 */
function slideRight(a: string[], hs: Hunk[]): Hunk[] {
  for (let i = 0; i < hs.length; i++) {
    const h = hs[i];
    const limit = i + 1 < hs.length ? hs[i + 1].s : a.length;
    if (h.s === h.e && h.t.length) {
      while (h.s < limit && a[h.s] === h.t[0]) {
        h.t.push(h.t.shift()!);
        h.s++;
        h.e++;
      }
    } else if (!h.t.length) {
      while (h.e < limit && a[h.s] === a[h.e]) {
        h.s++;
        h.e++;
      }
    }
  }
  return hs;
}

/**
 * Text as tokens: runs of letters / digits (a word), runs of white space, every other code point
 * on its own (an emoji is never split). Diffing words aligns the same edit the same way on both
 * sides – characters can be matched in many equally short ways.
 */
function tokens(t: string): string[] {
  return t.match(/\s+|[\p{L}\p{M}\p{N}_]+|[\s\S]/gu) ?? [];
}

/** `a` is `b` with only tokens left out (every token of `a`, in order, is in `b`). */
function isSubsequence(a: string[], b: string[]): boolean {
  let j = 0;
  for (const t of b) if (j < a.length && a[j] === t) j++;
  return j === a.length;
}

/** For every token of `a`: its index in `b` (kept unchanged), or -1 (deleted / replaced). */
function matchMap(a: string[], b: string[], overSpace = true): Int32Array {
  const m = new Int32Array(a.length).fill(-1);
  let delta = 0;
  let i = 0;
  for (const h of hunks(a, b, 0, overSpace)) {
    for (; i < h.s; i++) m[i] = i + delta;
    i = h.e;
    delta += h.t.length - (h.e - h.s);
  }
  for (; i < a.length; i++) m[i] = i + delta;
  return m;
}

/**
 * 3-way text merge (diff3 on words, see `tokens`). The text both sides left
 * unchanged is kept; for every region between such text: changed on one side only -> that side;
 * the same on both -> once; one contains the other -> the longer one; else both, local first
 * (`conflict`). Changes are compared as whole regions, so the same edit made on both sides never
 * counts twice, however the two diffs happen to align it.
 */
export function mergeText(base: string, local: string, remote: string): { text: string; conflict: boolean } {
  return merge3Text(base, local, remote, true);
}

/**
 * `overSpace`: changes separated only by white space count as one (the same edit then lines up the same
 * way on both sides); a region that still conflicts is tried once more without it (separate fixes
 * of neighbouring words are then seen as such).
 */
function merge3Text(base: string, local: string, remote: string, overSpace: boolean): { text: string; conflict: boolean } {
  if (local === remote || remote === base) return { text: local, conflict: false };
  if (local === base) return { text: remote, conflict: false };
  const B = tokens(base);
  const L = tokens(local);
  const R = tokens(remote);
  const mL = matchMap(B, L, overSpace);
  const mR = matchMap(B, R, overSpace);
  let out = '';
  let conflict = false;
  // One region where both sides changed something (whole tokens only – never glues parts of words).
  const resolve = (b: string, l: string, r: string) => {
    if (l === r || r === b) return l;
    if (l === b) return r;
    const bt = tokens(b);
    const lt = tokens(l);
    const rt = tokens(r);
    const join = (t: string[]) => t.join('');
    // A side that only deleted (kept tokens of the base, in order): the other side's version without
    // the base tokens it deleted – a typo fix / an edit of the other side survives, and so do both deletions.
    const minus = (keep: string[], other: string[]) => {
      const kept = matchMap(bt, keep);
      const om = matchMap(bt, other);
      const drop = new Set<number>();
      bt.forEach((_t, i) => kept[i] < 0 && om[i] >= 0 && drop.add(om[i]));
      return join(other.filter((_t, j) => !drop.has(j)));
    };
    if (isSubsequence(lt, bt)) return minus(lt, rt);
    if (isSubsequence(rt, bt)) return minus(rt, lt);
    // One side only added whole tokens before / after the base the other side rewrote -> both.
    const starts = (x: string[], y: string[]) => y.length <= x.length && y.every((t, i) => x[i] === t);
    const ends = (x: string[], y: string[]) => y.length <= x.length && y.every((t, i) => x[x.length - y.length + i] === t);
    // One contains the other (the same typing, further on one side, also with more in between) -> the longer.
    if (isSubsequence(rt, lt)) return l;
    if (isSubsequence(lt, rt)) return r;
    // One side only added whole tokens before / after the base that the other side rewrote -> both
    // (unless the rewriting side has that addition already).
    if (bt.length) {
      const add = (x: string[], y: string[], yText: string): string | null => {
        if (starts(x, bt) && !starts(y, bt)) {
          const tail = x.slice(bt.length);
          return ends(y, tail) ? yText : yText + join(tail);
        }
        if (ends(x, bt) && !ends(y, bt)) {
          const head = x.slice(0, x.length - bt.length);
          return starts(y, head) ? yText : join(head) + yText;
        }
        return null;
      };
      const a = add(rt, lt, l) ?? add(lt, rt, r);
      if (a !== null) return a;
    }
    // Both only typed here, one further than the other (a word still being written) -> the longer.
    if (!b) {
      if (l.startsWith(r) || l.endsWith(r)) return l;
      if (r.startsWith(l) || r.endsWith(l)) return r;
    }
    // Neighbouring words changed separately on each side (seen as one region over the space)?
    if (overSpace && bt.length > 1) {
      const finer = merge3Text(b, l, r, false);
      if (!finer.conflict) return finer.text;
    }
    // Really different: both, local first – what they have in common at the start / end once.
    conflict = true;
    let p = 0;
    while (p < lt.length && p < rt.length && lt[p] === rt[p]) p++;
    let q = 0;
    while (q < lt.length - p && q < rt.length - p && lt[lt.length - 1 - q] === rt[rt.length - 1 - q]) q++;
    return join(lt.slice(0, p)) + join(lt.slice(p, lt.length - q)) + join(rt.slice(p, rt.length - q)) + join(lt.slice(lt.length - q));
  };
  let i = 0;
  let l = 0;
  let r = 0;
  for (;;) {
    // The next base token both sides kept.
    let k = i;
    while (k < B.length && !(mL[k] >= 0 && mR[k] >= 0)) k++;
    if (k === i && k < B.length && mL[k] === l && mR[k] === r) {
      out += B[i];
      i++;
      l++;
      r++;
      continue;
    }
    const le = k < B.length ? mL[k] : L.length;
    const re = k < B.length ? mR[k] : R.length;
    out += resolve(B.slice(i, k).join(''), L.slice(l, le).join(''), R.slice(r, re).join(''));
    if (k >= B.length) break;
    i = k;
    l = le;
    r = re;
  }
  return { text: out, conflict };
}

// ------------------------------------------------------------------ values

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasIds = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === 'string');

const isPrim = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isPrimList = (v: unknown): v is unknown[] => Array.isArray(v) && v.every(isPrim);

/** Fields with free text written by people – merged like text (D-035); every other string is one value. */
const FREE_TEXT = new Set([
  // Not: quote (a note's anchor in the script), draft (a filter label), author (who wrote it), ids,
  // enums, dates, times, colours, images.
  'text', 'title', 'name', 'description', 'note', 'notes', 'label', 'synopsis', 'credit', 'source', 'contact',
]);

/** Marker for "absent" (a key / list item that isn't there). */
const NONE = Symbol('none');

/**
 * 3-way merge of a JSON value: objects field by field, lists of objects with an `id` united by id,
 * strings like text; a really conflicting other value -> local. Absent on one side: deleted there
 * (if the other side didn't change it) or added on the other.
 */
export function mergeJson(base: unknown, local: unknown, remote: unknown, key = ''): unknown {
  if (same(local, remote)) return local;
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  if (local === NONE || remote === NONE) return local === NONE ? remote : local; // deleted vs changed: the change
  if (typeof local === 'string' && typeof remote === 'string') {
    // Only free text is merged as text; ids, dates, times, types, colours, images … are one value.
    return FREE_TEXT.has(key) ? mergeText(typeof base === 'string' ? base : '', local, remote).text : local;
  }
  if (isObj(local) && isObj(remote)) {
    const b = isObj(base) ? base : {};
    const own = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const v = mergeJson(own(b, k) ? b[k] : NONE, own(local, k) ? local[k] : NONE, own(remote, k) ? remote[k] : NONE, k);
      if (v !== NONE) out[k] = v;
    }
    return out;
  }
  if (isPrimList(local) && isPrimList(remote)) {
    // A set of simple values (aliases, image refs …): both sides' additions kept, a removal only
    // when the other side still had it as in the base.
    const b = isPrimList(base) ? base : [];
    const has = (list: unknown[], v: unknown) => list.some((x) => same(x, v));
    const out = local.filter((v) => has(remote, v) || !has(b, v));
    for (const v of remote) if (!has(out, v) && !has(b, v)) out.push(v);
    return out;
  }
  if (hasIds(local) && hasIds(remote)) {
    const byId = (list: { id: string }[]) => new Map(list.map((x) => [x.id, x]));
    const B = byId(hasIds(base) ? base : []);
    const L = byId(local);
    const R = byId(remote);
    const out: unknown[] = [];
    // Local order, then what only the remote side has (in its order).
    for (const id of [...L.keys(), ...[...R.keys()].filter((id) => !L.has(id))]) {
      const v = mergeJson(B.has(id) ? B.get(id) : NONE, L.has(id) ? L.get(id) : NONE, R.has(id) ? R.get(id) : NONE);
      if (v !== NONE) out.push(v);
    }
    return out;
  }
  return local; // a really conflicting other value
}

// ------------------------------------------------------------------ project

export function merge3(base: Project, local: Project, remote: Project): Project {
  const a = new SyncEngine();
  const b = new SyncEngine();
  // Fixed replica ids: the merge comes out the same on every device and in every run.
  a.doc.clientID = 2;
  b.doc.clientID = 1;
  a.seed(base);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  b.read(base);

  a.pushBlocks(local.blocks);
  a.pushData(local);
  b.pushBlocks(remote.blocks);
  b.pushData(remote);

  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));

  // Items changed differently on both sides: merged field by field instead of one side winning.
  const eb = projectEntries(base);
  const el = projectEntries(local);
  const er = projectEntries(remote);
  a.doc.transact(() => {
    for (const [k, lv] of el) {
      const rv = er.get(k);
      const bv = eb.get(k);
      if (rv === undefined || lv === rv || lv === bv || rv === bv) continue;
      const slash = k.indexOf('/');
      // Conflict records: never merged field by field (their state lives in marks that are only
      // ever added); the same record with different content -> the same choice on every device
      // (the smaller one), as in unionConflicts.
      if ((CONFLICT_COLLECTIONS as readonly string[]).includes(k.slice(0, slash))) {
        a.doc.getMap<string>(k.slice(0, slash)).set(k.slice(slash + 1), lv <= rv ? lv : rv);
        continue;
      }
      const merged = mergeJson(bv === undefined ? NONE : JSON.parse(bv), JSON.parse(lv), JSON.parse(rv));
      a.doc.getMap<string>(k.slice(0, slash)).set(k.slice(slash + 1), stableStringify(merged));
    }
  });

  // Per-user things that are not part of the shared document (board view …) come from local.
  const merged = a.read(local);
  a.doc.destroy();
  b.doc.destroy();

  // Script elements: the content decided per element against the base (never replayed twice).
  const byId = (p: Project) => new Map(p.blocks.map((x) => [x.id, x]));
  const B = byId(base);
  const L = byId(local);
  const R = byId(remote);
  const pick = <T>(o: T, l: T, r: T): T => (same(l, o) ? r : l); // one side changed -> it; both -> local
  for (const m of merged.blocks) {
    const l = L.get(m.id);
    const r = R.get(m.id);
    if (!l || !r) continue; // only on one side: its content, as replayed
    const o = B.get(m.id); // absent = new on both sides (e.g. a collaborator's element in both files)
    m.text = mergeText(o?.text ?? '', l.text, r.text).text;
    const syn = mergeText(o?.synopsis ?? '', l.synopsis ?? '', r.synopsis ?? '').text;
    if (syn) m.synopsis = syn;
    else delete m.synopsis;
    m.type = o ? pick(o.type, l.type, r.type) : l.type; // new on both sides: local, like every conflict
    const col = pick(o?.color ?? '', l.color ?? '', r.color ?? '');
    if (col) m.color = col;
    else delete m.color;
  }

  merged.rev = {
    updatedAt: Date.now(),
    version: Math.max(local.rev?.version ?? 0, remote.rev?.version ?? 0) + 1,
  };
  return merged;
}

/** Content equality of two projects (ignores the revision stamp). */
export function sameContent(a: Project, b: Project): boolean {
  const strip = (p: Project) => stableStringify({ ...p, rev: undefined, beatBoard: { ...p.beatBoard, view: undefined } });
  return strip(a) === strip(b);
}

/** Same shared content (script + board + notes + settings + conflict list) – what the live session synchronises. */
export function sameShared(a: Project, b: Project): boolean {
  const blocks = (p: Project) => stableStringify(p.blocks.map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '']));
  if (blocks(a) !== blocks(b)) return false;
  const ea = projectEntries(a);
  const eb = projectEntries(b);
  if (ea.size !== eb.size) return false;
  for (const [k, v] of ea) if (eb.get(k) !== v) return false;
  return true;
}

/**
 * Same work: the shared content without the conflict list. Deciding whether two versions need a
 * conflict copy, a difference only in the list is no reason for one (it is merged as a union).
 */
export function sameWork(a: Project, b: Project): boolean {
  const strip = (p: Project): Project => ({ ...p, mergeConflicts: undefined });
  return sameShared(strip(a), strip(b));
}

/** Next revision stamp for a save. */
export function bumpRev(p: Project): Project {
  p.rev = { updatedAt: Date.now(), version: (p.rev?.version ?? 0) + 1 };
  return p;
}
