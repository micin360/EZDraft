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
import { projectEntries, stableStringify, SyncEngine } from '../cloud/engine';

// ------------------------------------------------------------------ text

/** A change of the base: code points [s, e) replaced by `t`. */
interface Hunk {
  s: number;
  e: number;
  t: string[];
  side: 0 | 1;
}

/** Edits base -> other as hunks (Myers diff on code points; very different texts = one hunk). */
function hunks(a: string[], b: string[], side: 0 | 1, maxD = 500): Hunk[] {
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
  return out;
}

/**
 * 3-way text merge (code points – an emoji is never split). The same change on both sides counts
 * once; one region containing the other -> the larger one; really different changes in the same
 * place -> both, local first (`conflict`).
 */
export function mergeText(base: string, local: string, remote: string): { text: string; conflict: boolean } {
  if (local === remote || remote === base) return { text: local, conflict: false };
  if (local === base) return { text: remote, conflict: false };
  const b = Array.from(base);
  // Sorted by start; at the same start insertions (empty range) before replacements, local first.
  const all = [...hunks(b, Array.from(local), 0), ...hunks(b, Array.from(remote), 1)].sort(
    (x, y) => x.s - y.s || x.e - x.s - (y.e - y.s) || x.side - y.side,
  );
  let out = '';
  let pos = 0;
  let conflict = false;
  for (let i = 0; i < all.length; ) {
    const s = all[i].s;
    let e = all[i].e;
    const g = [all[i++]];
    // A cluster: overlapping changes, or two insertions at the very same point.
    while (i < all.length && (all[i].s < e || (all[i].s === e && s === e && all[i].e === e))) {
      e = Math.max(e, all[i].e);
      g.push(all[i++]);
    }
    const region = (side: 0 | 1) => {
      let t = '';
      let p = s;
      for (const h of g) {
        if (h.side !== side) continue;
        t += b.slice(p, h.s).join('') + h.t.join('');
        p = h.e;
      }
      return t + b.slice(p, e).join('');
    };
    const hasL = g.some((h) => h.side === 0);
    const hasR = g.some((h) => h.side === 1);
    const lr = region(0);
    const rr = region(1);
    let pick: string;
    if (!hasR || lr === rr) pick = lr;
    else if (!hasL) pick = rr;
    else if (lr.includes(rr)) pick = lr;
    else if (rr.includes(lr)) pick = rr;
    else {
      pick = lr + rr;
      conflict = true;
    }
    out += b.slice(pos, s).join('') + pick;
    pos = e;
  }
  return { text: out + b.slice(pos).join(''), conflict };
}

// ------------------------------------------------------------------ values

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasIds = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === 'string');

/** Marker for "absent" (a key / list item that isn't there). */
const NONE = Symbol('none');

/**
 * 3-way merge of a JSON value: objects field by field, lists of objects with an `id` united by id,
 * strings like text; a really conflicting other value -> local. Absent on one side: deleted there
 * (if the other side didn't change it) or added on the other.
 */
export function mergeJson(base: unknown, local: unknown, remote: unknown): unknown {
  if (same(local, remote)) return local;
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  if (local === NONE || remote === NONE) return local === NONE ? remote : local; // deleted vs changed: the change
  if (typeof local === 'string' && typeof remote === 'string') {
    return mergeText(typeof base === 'string' ? base : '', local, remote).text;
  }
  if (isObj(local) && isObj(remote)) {
    const b = isObj(base) ? base : {};
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      const v = mergeJson(k in b ? b[k] : NONE, k in local ? local[k] : NONE, k in remote ? remote[k] : NONE);
      if (v !== NONE) out[k] = v;
    }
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
  const pick = <T>(o: T, l: T, r: T): T => (same(l, o) ? r : l);
  for (const m of merged.blocks) {
    const l = L.get(m.id);
    const r = R.get(m.id);
    if (!l || !r) continue; // only on one side: its content, as replayed
    const o = B.get(m.id); // absent = new on both sides (e.g. a collaborator's element in both files)
    m.text = mergeText(o?.text ?? '', l.text, r.text).text;
    const syn = mergeText(o?.synopsis ?? '', l.synopsis ?? '', r.synopsis ?? '').text;
    if (syn) m.synopsis = syn;
    else delete m.synopsis;
    m.type = pick(o?.type ?? l.type, l.type, r.type);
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

/** Same shared content (script + board + notes + settings) – what the live session synchronises. */
export function sameShared(a: Project, b: Project): boolean {
  const blocks = (p: Project) => stableStringify(p.blocks.map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '']));
  if (blocks(a) !== blocks(b)) return false;
  const ea = projectEntries(a);
  const eb = projectEntries(b);
  if (ea.size !== eb.size) return false;
  for (const [k, v] of ea) if (eb.get(k) !== v) return false;
  return true;
}

/** Next revision stamp for a save. */
export function bumpRev(p: Project): Project {
  p.rev = { updatedAt: Date.now(), version: (p.rev?.version ?? 0) + 1 };
  return p;
}
