/**
 * Concurrent overwrites in the shared document (#562, D-198). An item of the document is one value (a card, a
 * sequence, a shot, one metadata field, an element's synopsis …): two devices changing it at once – one of them
 * offline – leave one version, the other is replaced without a word. This finds such a replacement when the
 * other device's edits arrive and turns every field that differs into a conflict record (`conflicts/<id>`,
 * kind 'value': kept = the version the document shows, other = the replaced one), the same on every device
 * (valueConflictId) – the user sees it in „Konflikty sloučení“ and can take the other version back.
 *
 * Concurrent = the shown version does not descend from the replaced one: each version of a key points at the
 * version its writer saw (`origin`), so a version written after seeing the other is an ordinary later edit.
 * Found on the device that saw the replaced version (it held it before) and on one that gets both at once;
 * written on the engine's next read (`SyncEngine.overwrites`). Script text is a shared text (merged by
 * characters) and needs none of this.
 */
import * as Y from 'yjs';
import { CONFLICT_COLLECTIONS, COLLECTIONS, stableStringify, type SyncEngine } from './engine';
import { overwrittenFields } from '../local/merge';
import { valueConflictId } from '../conflicts';
import { CONFLICT_LIMITS } from '../types';

/** Collections whose items are checked: the project's data (not the records' own collections). */
const CHECKED = new Set<string>([...COLLECTIONS.filter((c) => !(CONFLICT_COLLECTIONS as readonly string[]).includes(c)), 'f']);
/** Keys of an element of the script (outside its text) whose replaced version is an edit to report. */
const BLOCK_KEYS = new Set(['type', 'synopsis', 'color']);
/** Settings in `f` that are no user's edit (the write level, D-185). */
const F_SKIP = new Set(['rw']);

/** The value a version holds (undefined: deleted earlier, its content dropped). */
function valueOf(it: Y.Item): unknown {
  if (it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
}

/** Where a key of a map is in the project: col / item / how its value is read. */
function placeOf(blocks: unknown, names: Map<unknown, string>, type: Y.Map<unknown>, key: string): { col: string; item: string; json: boolean } | null {
  const name = names.get(type);
  if (name !== undefined) {
    if (name === 'meta') return { col: 'f', item: 'meta', json: true };
    if (!CHECKED.has(name) || (name === 'f' && F_SKIP.has(key))) return null;
    return { col: name, item: key, json: true };
  }
  if (type._item?.parent === blocks && BLOCK_KEYS.has(key)) {
    const id = type.get('id');
    return typeof id === 'string' && id ? { col: 'blocks', item: id, json: false } : null;
  }
  return null;
}

/**
 * The records for the versions a transaction of `origins` replaced concurrently (keyed by record id). The first
 * load of a document (nothing in it before) finds none: what was replaced there was found when it happened.
 */
export function findOverwrites(engine: SyncEngine, tr: Y.Transaction): Map<string, string> {
  const out = new Map<string, string>();
  const doc = engine.doc;
  if (![...tr.beforeState.values()].some((n) => n > 0)) return out;
  // The versions this transaction brought, by key.
  const fresh = new Map<Y.Map<unknown>, Map<string, Y.Item[]>>();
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
      if (!(s instanceof Y.Item) || s.parentSub === null || !(s.parent instanceof Y.Map) || s.id.clock < before) continue;
      const byKey = fresh.get(s.parent) ?? new Map<string, Y.Item[]>();
      fresh.set(s.parent, byKey);
      const list = byKey.get(s.parentSub) ?? [];
      list.push(s);
      byKey.set(s.parentSub, list);
    }
  }
  if (!fresh.size) return out;
  const names = new Map<unknown, string>();
  for (const [n, t] of doc.share) names.set(t, n);
  const blocks: unknown = engine.blocks;
  const isNew = (it: Y.Item) => it.id.clock >= (tr.beforeState.get(it.id.client) ?? 0);
  const now = new Date().toISOString();
  for (const [type, byKey] of fresh) {
    for (const [key, added] of byKey) {
      const where = placeOf(blocks, names, type, key);
      if (!where) continue;
      const cur = type._map.get(key);
      if (!cur || cur.deleted) continue; // the key deleted: no version shown to keep
      // The version shown before: the rightmost one older than this transaction, if it was shown then.
      let prev: Y.Item | null = null;
      for (let it: Y.Item | null = cur; it; it = it.left) {
        if (isNew(it)) continue;
        if (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)) prev = it;
        break;
      }
      // Versions another one of this transaction (or the shown one) was written over – no tip of an edit.
      const fromHere = new Set<Y.Item>(added);
      const over = new Set<Y.Item>();
      for (const it of added) {
        for (let o = it.origin, n = 0; o && n < 10_000; n++) {
          let x: Y.AbstractStruct;
          try {
            x = Y.getItem(doc.store, o);
          } catch {
            break;
          }
          if (!(x instanceof Y.Item)) break;
          over.add(x);
          if (!fromHere.has(x)) break;
          o = x.origin;
        }
      }
      const tips = [...added, ...(prev ? [prev] : [])].filter((it) => it !== cur && !over.has(it));
      if (!tips.length || over.has(cur)) continue;
      const kept = valueOf(cur);
      for (const t of tips) {
        const other = valueOf(t);
        if (other === undefined || kept === undefined) continue;
        for (const c of fieldsOf(where, key, kept, other)) {
          if (c.kept.length > CONFLICT_LIMITS.value || c.other.length > CONFLICT_LIMITS.value) continue;
          const id = valueConflictId('value', c.place, c.kept, c.other);
          out.set(id, stableStringify({ kind: 'value', place: c.place, kept: c.kept, other: c.other, at: now }));
        }
      }
    }
  }
  return out;
}

function fieldsOf(where: { col: string; item: string; json: boolean }, key: string, kept: unknown, other: unknown) {
  if (!where.json) {
    const s = (v: unknown) => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
    return s(kept) === s(other) ? [] : [{ kind: 'value' as const, place: { col: 'blocks', item: where.item, field: key }, kept: s(kept), other: s(other) }];
  }
  const parse = (v: unknown) => {
    if (typeof v !== 'string') return undefined;
    try {
      return JSON.parse(v) as unknown;
    } catch {
      return undefined;
    }
  };
  const k = parse(kept);
  const o = parse(other);
  if (k === undefined || o === undefined) return [];
  // One metadata field is one item (`meta/<field>`): its value is the field of `f/meta`.
  if (where.col === 'f' && where.item === 'meta') return overwrittenFields('f', 'meta', { [key]: k }, { [key]: o });
  return overwrittenFields(where.col, where.item, k, o);
}

/**
 * Watches the transactions of `origins` (the other devices' edits, the local copy loaded) and keeps what they
 * replaced concurrently for the engine's next read (`SyncEngine.overwrites`).
 */
export function watchOverwrites(engine: SyncEngine, origins: readonly unknown[]): void {
  engine.doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (!origins.includes(tr.origin)) return;
    try {
      for (const [id, rec] of findOverwrites(engine, tr)) engine.overwrites.set(id, rec);
    } catch {
      /* never in the way of applying the other device's edits */
    }
  });
}
