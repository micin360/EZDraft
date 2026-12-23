/**
 * Concurrent edits of one item in the shared document (#562, D-198). An item of the document is one value (a card, a
 * sequence, a shot, one metadata field, an element's synopsis …): two devices changing it at once leave one version,
 * the other was replaced without a word. Two ways it happens, both handled here (hooks of `SyncEngine.concurrent`,
 * set by a session that may write – file merges and temporary engines have none):
 *
 * - **Both versions written before either device saw the other** (one device offline, or both at the same moment):
 *   when the other device's edits arrive, a version that the shown one does not descend from (each version of a key
 *   points at the version its writer saw – `origin`) was replaced concurrently. It is kept (its value read before
 *   Yjs drops it) and turned into conflict records on the engine's next read: every field that differs from the
 *   value shown then (kind 'value': kept = shown, other = replaced), the same record on every device that reads the
 *   same state (valueConflictId). A replaced version that a later one of the same device was written over (an
 *   offline device's edits arriving one update at a time) is no edit of its own – only the latest counts.
 * - **A local edit pushed over a collaborator's edit not read yet** (`merge`): merged with it against the version
 *   this session saw, as a file merge does (fields changed on one side taken, the same field changed on both sides
 *   reported) – never written over it.
 *
 * Script text is a shared text (merged by characters) and needs none of this. Records too long are written without
 * their versions (`cut`), as a merge's.
 */
import * as Y from 'yjs';
import { CONFLICT_COLLECTIONS, COLLECTIONS, stableStringify, type ConcurrentHooks, type SyncEngine } from './engine';
import { mergeItem, overwrittenFields, type Candidate } from '../local/merge';
import { valueConflictId } from '../conflicts';
import { CONFLICT_LIMITS } from '../types';

/** Collections whose items are checked: the project's data (not the records' own collections). */
const CHECKED = new Set<string>([...COLLECTIONS.filter((c) => !(CONFLICT_COLLECTIONS as readonly string[]).includes(c)), 'f']);
/** Keys of an element of the script (outside its text) whose replaced version is an edit to report. */
const BLOCK_KEYS = new Set(['type', 'synopsis', 'color']);
/**
 * Settings in `f` that are no edit of their own: the write level (D-185), the old list of plot lines (a mirror of
 * the lines – their own items, `lanes`, carry the edits, D-132) and locked pages (anchors moved by typing, merged
 * on their own – #345).
 */
const F_SKIP = new Set(['rw', 'plotLines', 'pageLock']);
/** Steps followed back through the versions of one key (a long offline session writes many). */
const CHAIN_MAX = 2_000;

interface Where {
  col: string;
  item: string;
  /** A field of the metadata, one item per field (`meta/<field>`, #419). */
  metaField?: string;
  /** The value is a JSON string (a collection's item); else a plain value (an element's key). */
  json: boolean;
  /** An element's key (type, synopsis, colour). */
  field?: string;
}

/** A version replaced concurrently, waiting for the next read. */
interface Replaced {
  type: Y.AbstractType<unknown>;
  key: string;
  where: Where;
  other: unknown;
}

/** The value a version holds (undefined: deleted earlier, its content dropped). */
function valueOf(it: Y.Item): unknown {
  if (it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
}

const idKey = (id: Y.ID) => `${id.client}:${id.clock}`;

/** Where a key of a map is in the project. */
function placeOf(blocks: unknown, names: Map<unknown, string>, type: Y.AbstractType<unknown>, key: string): Where | null {
  const name = names.get(type);
  if (name !== undefined) {
    if (name === 'meta') return { col: 'f', item: 'meta', metaField: key, json: true };
    if (!CHECKED.has(name) || (name === 'f' && F_SKIP.has(key))) return null;
    return { col: name, item: key, json: true };
  }
  if (type instanceof Y.Map && type._item?.parent === blocks && BLOCK_KEYS.has(key)) {
    const id = type.get('id');
    return typeof id === 'string' && id ? { col: 'blocks', item: id, json: false, field: key } : null;
  }
  return null;
}

const parse = (v: unknown): unknown => {
  if (typeof v !== 'string') return undefined;
  try {
    return JSON.parse(v) as unknown;
  } catch {
    return undefined;
  }
};

/** The fields of an item where `other` differs from `kept`, as candidates of records. */
function fieldsOf(where: Where, kept: unknown, other: unknown): Candidate[] {
  if (!where.json) {
    const s = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
    return s(kept) === s(other) ? [] : [{ kind: 'value', place: { col: where.col, item: where.item, field: where.field ?? '' }, kept: s(kept), other: s(other) }];
  }
  const k = parse(kept);
  const o = parse(other);
  if (k === undefined || o === undefined) return [];
  // One metadata field is one item (`meta/<field>`): its value is that field of `f/meta`.
  if (where.metaField !== undefined) return overwrittenFields('f', 'meta', { [where.metaField]: k }, { [where.metaField]: o });
  return overwrittenFields(where.col, where.item, k, o);
}

/** A record as stored (`conflicts/<id>`): versions too long left out (`cut`), as a merge's are. */
export function conflictRecord(c: Candidate, at: string): [string, string] {
  const limit = c.kind === 'text' ? CONFLICT_LIMITS.text : CONFLICT_LIMITS.value;
  const id = valueConflictId(c.kind, c.place, c.kept, c.other);
  const rec: Record<string, unknown> = { kind: c.kind, place: c.place, at };
  if (c.kept.length <= limit) rec.kept = c.kept;
  if (c.other.length <= limit) rec.other = c.other;
  if (c.kept.length > limit || c.other.length > limit) rec.cut = true;
  return [id, stableStringify(rec)];
}

/**
 * The versions a transaction replaced concurrently, keyed by the replaced version's id (the caller keeps them for the
 * next read). `superseded`: versions some version of this transaction was written over – kept from an earlier
 * transaction, they are no edit of their own any more. The first load of a document (nothing in it before) finds
 * none: what was replaced there was found when it happened (and a big first load stays cheap). `deep`: versions
 * are kept from earlier transactions – older versions followed back too (else only to the first older one).
 */
export function findOverwrites(engine: SyncEngine, tr: Y.Transaction, deep = true): { found: Map<string, Replaced>; superseded: Set<string> } {
  const found = new Map<string, Replaced>();
  const superseded = new Set<string>();
  const doc = engine.doc;
  if (![...tr.beforeState.values()].some((n) => n > 0)) return { found, superseded };
  const isNew = (it: Y.Item) => it.id.clock >= (tr.beforeState.get(it.id.client) ?? 0);
  // The versions this transaction brought, by key (a root map not opened yet is still a plain type).
  const fresh = new Map<Y.AbstractType<unknown>, Map<string, Y.Item[]>>();
  for (const [client, after] of tr.afterState) {
    const before = tr.beforeState.get(client) ?? 0;
    if (after <= before) continue;
    const structs = doc.store.clients.get(client);
    if (!structs) continue;
    let i: number;
    try {
      i = Y.findIndexSS(structs, before);
    } catch {
      continue;
    }
    for (; i < structs.length && structs[i].id.clock < after; i++) {
      const s = structs[i];
      if (!(s instanceof Y.Item) || s.parentSub === null || !(s.parent instanceof Y.AbstractType) || s.id.clock < before) continue;
      const byKey = fresh.get(s.parent) ?? new Map<string, Y.Item[]>();
      fresh.set(s.parent, byKey);
      const list = byKey.get(s.parentSub) ?? [];
      list.push(s);
      byKey.set(s.parentSub, list);
    }
  }
  if (!fresh.size) return { found, superseded };
  const names = new Map<unknown, string>();
  for (const [n, t] of doc.share) names.set(t, n);
  const blocks: unknown = engine.blocks;
  for (const [type, byKey] of fresh) {
    for (const [key, added] of byKey) {
      const where = placeOf(blocks, names, type, key);
      if (!where) continue;
      // Versions some version of this transaction was written over (followed back through older ones too: a
      // version replaced in an earlier transaction and kept since may be one of them) – no tip of an edit.
      const over = new Set<Y.Item>();
      for (const it of added) {
        for (let o = it.origin, n = 0; o && n < CHAIN_MAX; n++) {
          let x: Y.AbstractStruct;
          try {
            x = Y.getItem(doc.store, o);
          } catch {
            break;
          }
          if (!(x instanceof Y.Item) || over.has(x)) break;
          over.add(x);
          superseded.add(idKey(x.id));
          if (!deep && !isNew(x)) break;
          o = x.origin;
        }
      }
      const cur = type._map.get(key);
      if (!cur || cur.deleted) continue; // the key deleted: no version shown to keep
      // The version shown before: the rightmost one older than this transaction, if it was shown then.
      let prev: Y.Item | null = null;
      for (let it: Y.Item | null = cur; it; it = it.left) {
        if (isNew(it)) continue;
        if (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)) prev = it;
        break;
      }
      const tips = [...added, ...(prev ? [prev] : [])].filter((it) => it !== cur && !over.has(it));
      for (const t of tips) {
        const other = valueOf(t);
        if (other !== undefined) found.set(idKey(t.id), { type, key, where, other });
      }
    }
  }
  return { found, superseded };
}

/** Merges a local edit with a collaborator's not read yet (`ConcurrentHooks.merge`); null = written as it is. */
export function mergeConcurrent(col: string, key: string, seen: string, local: string, there: string, at = new Date().toISOString()): { value: string; records: Map<string, string> } | null {
  if (col === 'f' && F_SKIP.has(key)) return null;
  if (!CHECKED.has(col) && col !== 'meta') return null;
  const b = parse(seen);
  const l = parse(local);
  const r = parse(there);
  if (b === undefined || l === undefined || r === undefined) return null;
  // The metadata in the document: one item per field (`meta/<field>`) – a field of `f/meta` for the rules.
  const m = col === 'meta' ? mergeItem('f', 'meta', key, b, l, r) : mergeItem(col, key, col === 'f' ? key : '', b, l, r);
  const records = new Map<string, string>();
  for (const c of m.found) {
    const [id, rec] = conflictRecord(c, at);
    records.set(id, rec);
  }
  return { value: stableStringify(m.value), records };
}

/**
 * Watches the transactions of `origins` (the other devices' edits, the local copy loaded) for versions replaced
 * concurrently, and sets the engine's hooks (`SyncEngine.concurrent`).
 */
export function watchOverwrites(engine: SyncEngine, origins: readonly unknown[]): ConcurrentHooks {
  const pending = new Map<string, Replaced>();
  const records = (): Map<string, string> => {
    const out = new Map<string, string>();
    const at = new Date().toISOString();
    for (const r of pending.values()) {
      const cur = r.type._map.get(r.key);
      if (!cur || cur.deleted) continue;
      const kept = valueOf(cur);
      if (kept === undefined) continue;
      for (const c of fieldsOf(r.where, kept, r.other)) {
        const [id, rec] = conflictRecord(c, at);
        out.set(id, rec);
      }
    }
    return out;
  };
  const hooks: ConcurrentHooks = {
    peek: records,
    take: () => {
      const out = records();
      pending.clear();
      return out;
    },
    merge: (col, key, seen, local, there) => mergeConcurrent(col, key, seen, local, there),
  };
  engine.doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (!origins.includes(tr.origin)) return;
    try {
      const { found, superseded } = findOverwrites(engine, tr, pending.size > 0);
      for (const id of superseded) pending.delete(id);
      for (const [id, r] of found) pending.set(id, r);
    } catch {
      /* never in the way of applying the other device's edits */
    }
  });
  engine.concurrent = hooks;
  return hooks;
}
