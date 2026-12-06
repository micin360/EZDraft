/**
 * Size limits of the Firestore update log (issues #61, #30, D-083) – pure logic, no Firebase.
 *
 * Firestore rejects a document over 1 MiB and a request (commit) over 10 MiB; such a write fails for
 * ever and would block the project's outbox. So:
 *  - a Yjs update ≤ UPDATE_BYTES travels as one document of `updates` (unchanged format, any version
 *    of the app reads it at once);
 *  - a larger one is split into parts of ≤ DOC_BYTES, stored in `state` as `{ y: 'part', group, part,
 *    parts, len, data }` WITHOUT the field `v`: earlier versions only read and delete snapshot chunks by
 *    `v`, so they never see a part (no torn update) and never delete one. A reader applies a group
 *    only when all its parts are there;
 *  - documents are packed into commits of ≤ COMMIT_BYTES payload and ≤ COMMIT_DOCS documents (the
 *    limit of 500 writes is gone, the 10 MiB request limit is not – Bytes travel base64, plus indexes).
 */

export const DOC_BYTES = 900_000;
/** Largest update sent whole (as earlier versions did – they read only whole ones): 1 MiB less room for the fields. */
export const UPDATE_BYTES = 1_000_000;
export const COMMIT_BYTES = 4 * 1024 * 1024;
export const COMMIT_DOCS = 200;
/** A group never has more parts than this (≈ 1 GiB, the free storage quota) – anything above is damaged. */
const MAX_PARTS = 1_200;
/** Firestore's document limit: no part read from the server can be larger (a later version may use other part sizes). */
const DOC_LIMIT = 1_048_576;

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
  /** Largest update sent as one document (default: `doc`). */
  update?: number;
  commit: number;
  docs: number;
}

/** Document id of a part (in `state`; the prefix never collides with a snapshot chunk `v…_i`). */
export const partId = (group: string, i: number) => `yp-${group}-${i}`;

/** The documents and commits that deliver `items` in their order within Firestore's limits. */
export function planCommits(items: Outgoing[], lim: Limits = { doc: DOC_BYTES, update: UPDATE_BYTES, commit: COMMIT_BYTES, docs: COMMIT_DOCS }): Commit[] {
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
    if (it.update.length <= (lim.update ?? lim.doc)) add({ kind: 'update', id: it.id, u: it.update }, it.update.length);
    else {
      const n = Math.ceil(it.update.length / lim.doc);
      // A group that fits one commit starts one rather than being split over two: a failure between
      // them would leave an incomplete group on the server for good (data-sync G4 C3).
      if (cur.docs.length && it.update.length <= lim.commit && n <= lim.docs && (cur.bytes + it.update.length > lim.commit || cur.docs.length + n > lim.docs)) {
        out.push(cur);
        cur = { docs: [], completes: [], bytes: 0 };
      }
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

type Group = { n: number; len: number; parts: Map<number, Uint8Array>; ids: Set<string>; state: 'open' | 'done' | 'bad'; last: number };

/** An incomplete group nothing was added to for this long is abandoned: its writer sends again with a new one. */
export const STALE_GROUP_MS = 7 * 24 * 3600_000;

/** Milliseconds of a document's `at` (a Firestore Timestamp, or a number); 0 when unknown. */
const millis = (v: unknown): number => {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  const f = (v as { toMillis?: unknown } | null)?.toMillis;
  if (typeof f === 'function') {
    const n = Number((f as () => unknown).call(v));
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
};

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
    const i = part as number;
    // A document that is not the part it claims to be (its id, its own range) belongs to no group: it
    // can neither damage a group nor be deleted with one.
    if (i < 0 || i >= (n as number) || docId !== partId(group, i)) return null;
    // A group is its author's (the rules make `by` the writing account): another account's document
    // naming the same group never joins it, so it can't damage it (security G4b).
    const key = `${typeof d.by === 'string' ? d.by : ''}|${group}`;
    let g = this.groups.get(key);
    if (!g) {
      g = { n: n as number, len: len as number, parts: new Map(), ids: new Set(), state: 'open', last: 0 };
      this.groups.set(key, g);
    }
    g.ids.add(docId);
    // A part without a time (not written by the server yet) keeps the group fresh.
    g.last = Math.max(g.last, millis(d.at) || Infinity);
    if (g.state !== 'open') return null;
    // Never trusted for an allocation: a part is ≤ 1 MiB (a document), the length fits the parts.
    const sane = g.n >= 1 && g.n <= MAX_PARTS && g.len >= g.n && g.len <= g.n * DOC_LIMIT && data.length <= DOC_LIMIT;
    if (!sane || g.n !== n || g.len !== len) {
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
    // Allocated only for exactly the bytes received.
    let sum = 0;
    for (const p of g.parts.values()) sum += p.length;
    if (sum !== g.len) {
      g.state = 'bad';
      g.parts.clear();
      return null;
    }
    const all = new Uint8Array(g.len);
    let o = 0;
    for (let k = 0; k < g.n; k++) {
      const p = g.parts.get(k)!;
      all.set(p, o);
      o += p.length;
    }
    g.parts.clear();
    g.state = 'done';
    return all;
  }

  /** A group was found damaged (never applied; its parts stay for a version that may read them). */
  hasBad(): boolean {
    return [...this.groups.values()].some((g) => g.state === 'bad');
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

  /**
   * Incomplete groups no part was added to for `STALE_GROUP_MS` (a write interrupted for good – its
   * items stayed queued and went again as a new group): a compaction deletes them, all parts together.
   * Never a damaged group (a newer version may read it), never a complete one (`completedGroups`).
   */
  staleGroups(now: number, maxAge = STALE_GROUP_MS): string[][] {
    return [...this.groups.values()].filter((g) => g.state === 'open' && g.last + maxAge < now).map((g) => [...g.ids]);
  }
}

const toBytes = (v: unknown): Uint8Array | null => {
  if (v instanceof Uint8Array) return v;
  if (v && typeof (v as { toUint8Array?: unknown }).toUint8Array === 'function') return (v as { toUint8Array(): Uint8Array }).toUint8Array();
  return null;
};

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * A commit up to this size that the server never confirms while it still answers a read is not a slow
 * link: Firestore's SDK retries an exhausted quota silently (RESOURCE_EXHAUSTED never fails a write).
 */
export const STALL_PROBE_BYTES = 100_000;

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
