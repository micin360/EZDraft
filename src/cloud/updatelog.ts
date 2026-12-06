/**
 * Size limits of the Firestore update log (issues #61, #30, D-083) – pure logic, no Firebase.
 *
 * Firestore rejects a document over 1 MiB and a request (commit) over 10 MiB; such a write fails for
 * ever and would block the project's outbox. So:
 *  - a Yjs update ≤ DOC_BYTES travels as one document of `updates` (unchanged format, any version
 *    of the app reads it);
 *  - a larger one is split into parts of ≤ DOC_BYTES, stored in `state` as `{ y: 'part', group, part,
 *    parts, len, data }` WITHOUT the field `v`: earlier versions only read and delete snapshot chunks by
 *    `v`, so they never see a part (no torn update) and never delete one. A reader applies a group
 *    only when all its parts are there;
 *  - documents are packed into commits of ≤ COMMIT_BYTES payload and ≤ COMMIT_DOCS documents (the
 *    limit of 500 writes is gone, the 10 MiB request limit is not – Bytes travel base64, plus indexes).
 */

export const DOC_BYTES = 900_000;
export const COMMIT_BYTES = 4 * 1024 * 1024;
export const COMMIT_DOCS = 200;
/** A group never has more parts than this (≈ 9 GB) – anything above is damaged metadata. */
const MAX_PARTS = 10_000;

export type Outgoing = { id: string; update: Uint8Array };
export type PlannedDoc =
  | { kind: 'update'; id: string; u: Uint8Array }
  | { kind: 'part'; id: string; group: string; part: number; parts: number; len: number; data: Uint8Array };
export interface Commit {
  docs: PlannedDoc[];
  /** Ids of the outgoing items whose LAST document is in this commit (delivered once it is confirmed). */
  completes: string[];
  /** Payload bytes of the commit. */
  bytes: number;
}
export interface Limits {
  doc: number;
  commit: number;
  docs: number;
}

/** Document id of a part (in `state`; the prefix never collides with a snapshot chunk `v…_i`). */
export const partId = (group: string, i: number) => `yp-${group}-${i}`;

/** The documents and commits that deliver `items` in their order within Firestore's limits. */
export function planCommits(items: Outgoing[], lim: Limits = { doc: DOC_BYTES, commit: COMMIT_BYTES, docs: COMMIT_DOCS }): Commit[] {
  const out: Commit[] = [];
  let cur: Commit = { docs: [], completes: [], bytes: 0 };
  const add = (d: PlannedDoc, size: number) => {
    if (cur.docs.length && (cur.bytes + size > lim.commit || cur.docs.length >= lim.docs)) {
      out.push(cur);
      cur = { docs: [], completes: [], bytes: 0 };
    }
    cur.docs.push(d);
    cur.bytes += size;
  };
  for (const it of items) {
    if (it.update.length <= lim.doc) add({ kind: 'update', id: it.id, u: it.update }, it.update.length);
    else {
      const n = Math.ceil(it.update.length / lim.doc);
      for (let i = 0; i < n; i++) {
        const data = it.update.subarray(i * lim.doc, (i + 1) * lim.doc);
        add({ kind: 'part', id: partId(it.id, i), group: it.id, part: i, parts: n, len: it.update.length, data }, data.length);
      }
    }
    cur.completes.push(it.id);
  }
  if (cur.docs.length) out.push(cur);
  return out;
}

type Group = { n: number; len: number; parts: Map<number, Uint8Array>; ids: Set<string>; state: 'open' | 'done' | 'bad' };

/**
 * Collects the parts of large updates as they arrive (in any order, over several snapshots) and returns
 * a group's whole update exactly once, when every part is there. Inconsistent metadata (another part
 * count or length, an index out of range, a wrong total) marks the group bad: it is never applied.
 */
export class PartAssembler {
  private groups = new Map<string, Group>();

  add(docId: string, d: Record<string, unknown>): Uint8Array | null {
    const group = typeof d.group === 'string' ? d.group : '';
    const part = d.part;
    const n = d.parts;
    const len = d.len;
    const data = toBytes(d.data);
    if (!group || !Number.isInteger(part) || !Number.isInteger(n) || !Number.isInteger(len) || !data) return null;
    let g = this.groups.get(group);
    if (!g) {
      g = { n: n as number, len: len as number, parts: new Map(), ids: new Set(), state: 'open' };
      this.groups.set(group, g);
    }
    g.ids.add(docId);
    if (g.state !== 'open') return null;
    const i = part as number;
    if (g.n !== n || g.len !== len || g.n < 1 || g.n > MAX_PARTS || i < 0 || i >= g.n || docId !== partId(group, i)) {
      g.state = 'bad';
      g.parts.clear();
      return null;
    }
    const had = g.parts.get(i);
    if (had) {
      if (!same(had, data)) {
        g.state = 'bad';
        g.parts.clear();
      }
      return null;
    }
    g.parts.set(i, data);
    if (g.parts.size < g.n) return null;
    const all = new Uint8Array(g.len);
    let o = 0;
    for (let k = 0; k < g.n; k++) {
      const p = g.parts.get(k)!;
      if (o + p.length > g.len) {
        g.state = 'bad';
        g.parts.clear();
        return null;
      }
      all.set(p, o);
      o += p.length;
    }
    g.parts.clear();
    if (o !== g.len) {
      g.state = 'bad';
      return null;
    }
    g.state = 'done';
    return all;
  }

  /** Marks a complete group whose update could not be applied: it is never reported as delivered. */
  reject(docId: string) {
    for (const g of this.groups.values()) if (g.ids.has(docId)) g.state = 'bad';
  }

  /**
   * The documents of every complete, applied group, one array per group – the only parts a compaction
   * may delete (all parts of a group in one batch, so no reader ever sees half a group deleted).
   */
  completedGroups(): string[][] {
    return [...this.groups.values()].filter((g) => g.state === 'done').map((g) => [...g.ids]);
  }
}

const toBytes = (v: unknown): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;
  if (v && typeof (v as { toUint8Array?: unknown }).toUint8Array === 'function') return (v as { toUint8Array(): Uint8Array }).toUint8Array();
  return null;
};

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** How long a commit of `bytes` may take before it counts as unconfirmed (20 s + 1 s per 25 kB, ≤ 5 min). */
export const commitTimeoutMs = (bytes: number) => Math.min(300_000, 20_000 + Math.ceil(bytes / 25_000) * 1_000);

/** Splits delete lists into batches of ≤ `max` ids without splitting a group (`groups` = one array each). */
export function deleteBatches<T>(singles: T[], groups: T[][], max = 400): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  const flush = () => {
    if (cur.length) out.push(cur);
    cur = [];
  };
  for (const g of groups) {
    if (cur.length + g.length > max) flush();
    cur.push(...g);
  }
  for (const id of singles) {
    if (cur.length >= max) flush();
    cur.push(id);
  }
  flush();
  return out;
}
