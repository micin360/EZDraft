/**
 * Concurrent edits of one item in the shared document (#562, D-198; #571, D-199). An item of the document is one value
 * (a card, a sequence, a shot, one metadata field, an element's synopsis …): two devices changing it at once leave one
 * version, the other was replaced without a word. Handled here (hooks of `SyncEngine.concurrent`, set by a session
 * that may write – file merges and temporary engines have none):
 *
 * - **What a version holds.** Each version of a key points at the version its writer saw (`origin`). A version made by
 *   a merge also holds the versions merged into it: that is written with it (`mv`: `<version> > <version>`). So for
 *   any two versions it is known – never guessed from their values – whether one holds the other and which last
 *   versions both hold (their base; more of them after crossed merges: merged themselves).
 * - **Versions replaced** (one device offline, both at the same moment, a series still arriving): on the engine's next
 *   read each version nobody holds is merged with the shown one against their base: a field changed on one side is
 *   taken, the same field changed on both keeps the shown value and leaves a record (kind 'value': kept = shown,
 *   other = replaced) – the same on every device. Without the base's value every differing field is a record. Only a
 *   device that wrote one of the versions concerned acts.
 * - **A record of a part of a series** (the first letter delivered before the rest): each record knows its two versions
 *   (`mv`: `r:<record>`); a later version holding one of them and not the other was written without knowing of the
 *   conflict – its value takes the place of the earlier one. A version holding both never withdraws a record.
 * - **A local edit pushed over a collaborator's edit not read yet** (`merge`): merged with it against what the
 *   project here has, never written over it.
 * - **An edit of an item the other side deleted**: the edit wins, as in a file merge, and a record says so
 *   (kind 'deleted'); a silent change alone (a position) does not bring the item back; a part of a deleted whole
 *   (a banner of a deleted day) leaves its text in the record.
 *
 * The values of the versions come from `Ancestors` (the document drops a replaced value), stored on the device as
 * reliably as the outbox. Script text is a shared text (merged by characters) and needs none of this. Records too
 * long are written without their versions (`cut`), as a merge's.
 */
import * as Y from 'yjs';
import { CONFLICT_COLLECTIONS, COLLECTIONS, stableStringify, type ConcurrentHooks, type SyncEngine } from './engine';
import { fieldText, mergeItem, overwrittenFields, type Candidate } from '../local/merge';
import { conflictId, deletedRecord, valueConflictId, valueHash } from '../conflicts';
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
/** Versions of one key followed back at most (a long offline session writes many). */
const CHAIN_MAX = 20_000;
/** The document's map of what merged versions hold (and which versions a record is about) – no data of the project. */
export const MERGED_MAP = 'mv';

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

/** The versions of one key replaced concurrently, waiting for the next read (by id: their values). */
interface Replaced {
  type: Y.AbstractType<unknown>;
  key: string;
  where: Where;
  others: Map<string, unknown>;
}

/** The value a version holds (undefined: deleted earlier, its content dropped). */
function valueOf(it: Y.Item): unknown {
  if (it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
}

const idKey = (id: Y.ID) => `${id.client}:${id.clock}`;
/** A version's id as the versions written over it point at it. */
const verId = (it: Y.Item): Y.ID => Y.createID(it.id.client, it.id.clock + it.length - 1);

/** The struct holding `id` (versions replaced long ago are joined into one); null = not there. */
function structAt(doc: Y.Doc, id: Y.ID): Y.Item | null {
  try {
    const x: Y.AbstractStruct = Y.getItem(doc.store, id);
    return x instanceof Y.Item ? x : null;
  } catch {
    return null;
  }
}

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

/** A kept version (`anc:<uid>:<pid>:<id>` on the device). */
export interface AncestorRow {
  /** `<client>:<clock>` of the version; `c<client>` = a client this device wrote as; `d<version>` = deleted here. */
  id: string;
  /** The item (`<collection>/<item>`). */
  k?: string;
  /** Its value (a collection's item: JSON). */
  v?: unknown;
  /** When it was kept (Unix ms) – the oldest go first. */
  t: number;
}

/** Where the kept versions are stored; none = only in memory. */
export interface AncestorStore {
  put(rows: AncestorRow[]): void;
  del(ids: string[]): void;
}

/** Versions kept at most, and the characters of them all; one longer than ANC_VALUE is not kept. */
const ANC_MAX = 4_000;
const ANC_CHARS = 8_000_000;
const ANC_VALUE = 300_000;
const ANC_DAYS = 90;
/** Versions of one item written over within this time of each other are one series of edits (typing). */
const SERIES_MS = 60_000;

/**
 * The versions this device's edits wrote over (the common ancestors of a later concurrent edit, D-199) and the
 * clients it wrote as. Over the limits, the versions inside a series of this device's own edits go first (typing –
 * the one the series started from stays: an offline session's common version), then its other ones, then the oldest.
 */
export class Ancestors {
  private rows = new Map<string, AncestorRow>();
  private mine = new Set<string>();
  /** Versions this device deleted itself. */
  private removed = new Set<string>();
  private chars = 0;
  /** The device's rows could not be read: who wrote what is not known (every replaced version counts). */
  unknown = false;

  constructor(private store?: AncestorStore) {}

  load(rows: readonly AncestorRow[]) {
    const old: string[] = [];
    for (const r of [...rows].sort((a, b) => a.t - b.t)) {
      if (r.t < Date.now() - ANC_DAYS * 86_400_000) old.push(r.id);
      else if (r.id.startsWith('c')) this.mine.add(r.id.slice(1));
      else if (r.id.startsWith('d')) this.removed.add(r.id.slice(1));
      else if (!this.rows.has(r.id)) this.add(r);
    }
    if (old.length) this.store?.del(old);
    this.trim();
  }

  private add(r: AncestorRow) {
    this.chars += (typeof r.v === 'string' ? r.v.length : 0) - this.size(r.id);
    this.rows.set(r.id, r);
  }
  private size(id: string): number {
    const v = this.rows.get(id)?.v;
    return typeof v === 'string' ? v.length : 0;
  }

  keep(list: readonly { id: string; k: string; v: unknown }[]) {
    const put: AncestorRow[] = [];
    for (const { id, k, v } of list) {
      if (v === undefined || (typeof v === 'string' && v.length > ANC_VALUE) || this.rows.has(id)) continue;
      const r: AncestorRow = { id, k, v, t: Date.now() };
      this.add(r);
      put.push(r);
    }
    if (!put.length) return;
    this.store?.put(put);
    this.trim();
  }

  private trim() {
    if (this.rows.size <= ANC_MAX && this.chars <= ANC_CHARS) return;
    const gone: string[] = [];
    // Down to nine tenths, so a full store is not trimmed at every edit.
    const over = () => this.rows.size > ANC_MAX * 0.9 || this.chars > ANC_CHARS * 0.9;
    for (const pass of ['typing', 'own', 'any'] as const) {
      const last = new Map<string, number>();
      for (const [id, r] of this.rows) {
        if (!over()) break;
        const before = last.get(r.k ?? '');
        last.set(r.k ?? '', r.t);
        if (pass !== 'any' && !this.isMine(id)) continue;
        if (pass === 'typing' && (before === undefined || r.t - before > SERIES_MS)) continue;
        this.chars -= this.size(id);
        this.rows.delete(id);
        gone.push(id);
      }
    }
    if (gone.length) this.store?.del(gone);
  }

  wroteAs(client: number) {
    if (this.mine.has(String(client))) return;
    this.mine.add(String(client));
    this.store?.put([{ id: `c${client}`, t: Date.now() }]);
  }
  deleted(id: string) {
    if (this.removed.has(id)) return;
    this.removed.add(id);
    this.store?.put([{ id: `d${id}`, t: Date.now() }]);
  }
  /** Whether this device deleted the item at the version `id` (else its return may be the deletion taken back). */
  deletedHere(id: string): boolean {
    return this.removed.has(id);
  }
  isMine(id: string): boolean {
    return this.mine.has(id.slice(0, id.indexOf(':')));
  }
  get(id: string): unknown {
    return this.rows.get(id)?.v;
  }
}

/** Items whose edit is told when a collaborator deleted them (parts and positions go with their whole). */
const TOLD = new Set(['beats', 'acts', 'lanes', 'bseq', 'notes', 'bible', 'blinks', 'bcat', 'sdays', 'strips', 'budget', 'shots', 'rnote', 'rref', 'rcite', 'wtask', 'wst', 'stash', 'sblk', 'tr', 'brn']);
/** Parts shown only in their whole: the collection of the whole and the part's field naming it. */
const WHOLE: Record<string, { col: string; field: string }> = { strips: { col: 'sdays', field: 'day' }, bseq: { col: 'acts', field: 'a' } };

/** A picture's field: a record says only that there was one. */
const IMAGE_FIELD = /(^|\.)images?(\[|$)/;

/** The fields an edit (`was` -> `now`) of an item changed; one it added counts too (a first comment, a picture). */
function editedFields(col: string, item: string, was: unknown, now: unknown): Candidate[] {
  if (!was || !now || typeof was !== 'object' || typeof now !== 'object' || Array.isArray(was) || Array.isArray(now)) return overwrittenFields(col, item, now, was);
  const w: Record<string, unknown> = { ...was };
  for (const [k, v] of Object.entries(now)) if (w[k] === undefined && typeof v !== 'string') w[k] = Array.isArray(v) ? [] : null;
  return overwrittenFields(col, item, now, w);
}

const placeKey = (w: Where) => `${w.col}/${w.item}/${w.metaField ?? w.field ?? ''}`;

/** The value of a record's field in a version of an item, as the record writes it. */
function fieldOf(where: Where, raw: unknown, field: string): string {
  if (!where.json) return fieldText(raw);
  let v = parse(raw);
  if (where.metaField !== undefined || (where.col === 'f' && field === where.item)) return fieldText(v);
  for (const part of field.split('.')) {
    const m = /^([^[\]]*)\[([^\]]*)\]$/.exec(part);
    const o = v as Record<string, unknown> | undefined;
    v = o && typeof o === 'object' ? o[m ? m[1] : part] : undefined;
    if (m) v = Array.isArray(v) ? (v as { id?: unknown }[]).find((x) => x?.id === m[2]) : undefined;
  }
  return fieldText(v);
}

/** Two versions of an item merged against the one both come from; the same field changed on both = `found`. */
function mergeVersions(where: Where, base: unknown, shown: unknown, other: unknown): { value: unknown; found: Candidate[] } | null {
  if (!where.json) {
    const [b, s, o] = [fieldText(base), fieldText(shown), fieldText(other)];
    if (s === o || o === b) return { value: shown, found: [] };
    if (s === b) return { value: other, found: [] };
    return { value: shown, found: fieldsOf(where, shown, other) };
  }
  const [b, s, o] = [base === undefined ? undefined : parse(base), parse(shown), parse(other)];
  if (s === undefined || o === undefined || (base !== undefined && b === undefined)) return null;
  const m = where.metaField !== undefined ? mergeItem('f', 'meta', where.metaField, b, s, o, true) : mergeItem(where.col, where.item, where.col === 'f' ? where.item : '', b, s, o, true);
  return { value: stableStringify(m.value), found: m.found };
}

/** Merges a local edit with a collaborator's not read yet (`ConcurrentHooks.merge`); `seen` undefined = new on both. */
function mergeConcurrent(col: string, key: string, seen: string | undefined, local: string, there: string): { value: string; found: Candidate[] } | null {
  if (col === 'f' && F_SKIP.has(key)) return null;
  if (!CHECKED.has(col) && col !== 'meta') return null;
  const b = parse(seen);
  const l = parse(local);
  const r = parse(there);
  if ((seen !== undefined && b === undefined) || l === undefined || r === undefined) return null;
  // The metadata in the document: one item per field (`meta/<field>`) – a field of `f/meta` for the rules.
  const m = col === 'meta' ? mergeItem('f', 'meta', key, b, l, r) : mergeItem(col, key, col === 'f' ? key : '', b, l, r);
  return { value: stableStringify(m.value), found: m.found };
}

/** What the next read does with the versions found (computed from the document as it is then). */
interface Settled {
  /** Records to write; `of` = the two versions a 'value' record is about (kept, other). */
  records: Map<string, { rec: string; of?: [string, string] }>;
  /** Records of an earlier version of a series still arriving. */
  gone: Set<string>;
  writes: { map: Y.Map<unknown>; key: string; value: unknown; holds: string[] }[];
  /** Versions the shown one holds already (nothing to write for them): shown -> them. */
  held: [string, string][];
  /** Items to delete again: only a silent change (a position) was made to them when they were deleted. */
  deletes: { map: Y.Map<unknown>; key: string }[];
  /** Records whose text is brought up to date (a part of a deleted whole, edited again). */
  update: Set<string>;
}

/** The value of a base: `value` undefined = the item is new on both sides; null = not known. */
type Base = { value: unknown } | null;

/**
 * Watches the document's transactions: keeps the versions this device's edits write over, and in those of `origins`
 * (the other devices' edits, the local copy loaded) looks for versions replaced concurrently. Sets the engine's hooks
 * (`SyncEngine.concurrent`). `store`: where the kept versions are stored on the device.
 */
export function watchOverwrites(engine: SyncEngine, origins: readonly unknown[], store?: AncestorStore): ConcurrentHooks & { ancestors: Ancestors } {
  const doc = engine.doc;
  const anc = new Ancestors(store);
  /** By `placeKey`. */
  const pending = new Map<string, Replaced>();
  /** Items edited over their deletion: the version deleted (raw) and the first one after it, by `<collection>/<item>`. */
  const revived = new Map<string, { col: string; item: string; was: unknown; by: string; undone: boolean; here: boolean }>();
  /** Parts whose whole may be gone: by `<collection>/<item>`; `*<collection>/<item>` = every part of that whole. */
  const parts = new Set<string>();

  // ---------------------------------------------------------------- what a version holds

  /** `mv` by the holding version; kept up to date by the observer (it runs before `afterTransaction`). */
  let holds: Map<string, string[]> | null = null;
  const mv = () => doc.getMap<string>(MERGED_MAP);
  const addHold = (k: string) => {
    const at = k.indexOf('>');
    if (at <= 0) return;
    const [v, h] = [k.slice(0, at), k.slice(at + 1)];
    const list = holds!.get(v);
    if (!list) holds!.set(v, [h]);
    else if (!list.includes(h)) list.push(h);
  };
  mv().observe((e) => {
    if (holds) for (const k of e.keysChanged) addHold(k);
  });
  const merged = (id: string): readonly string[] => {
    if (!holds) {
      holds = new Map();
      for (const k of mv().keys()) addHold(k);
    }
    return holds.get(id) ?? [];
  };
  const hold = (version: string, held: Iterable<string>) => {
    for (const h of held) if (h !== version && !merged(version).includes(h)) mv().set(`${version}>${h}`, '1');
  };

  /** The versions a version was made from: the one written over, and those merged into it; null = not in the document. */
  const from = (id: string): string[] | null => {
    const [client, clock] = id.split(':').map(Number);
    const x = structAt(doc, Y.createID(client, clock));
    if (!x) return null;
    const o = clock > x.id.clock ? `${client}:${clock - 1}` : x.origin ? idKey(x.origin) : null;
    return o === null ? [...merged(id)] : [o, ...merged(id)];
  };
  /** Everything the versions `ids` hold, themselves too; `whole` = followed to the item's first versions. */
  const closure = (ids: readonly string[]): { set: Set<string>; whole: boolean } => {
    const set = new Set(ids);
    let whole = true;
    // (A Set takes additions while it is walked.)
    for (const id of set) {
      if (set.size > CHAIN_MAX) return { set, whole: false };
      const f = from(id);
      if (f) for (const x of f) set.add(x);
      else whole = false;
    }
    return { set, whole };
  };

  /** A version's place among those of its key: the last one is shown – the same order on every device. */
  const placeIn = (type: Y.AbstractType<unknown>, key: string, id: string): number => {
    const [client, clock] = id.split(':').map(Number);
    let n = 0;
    for (let it = type._map.get(key) ?? null; it; it = it.left) {
      if (it.id.client === client && clock >= it.id.clock && clock < it.id.clock + it.length) return n + (it.id.clock + it.length - 1 - clock);
      n += it.length;
    }
    return Number.MAX_SAFE_INTEGER;
  };
  const byPlace = (type: Y.AbstractType<unknown>, key: string, ids: Iterable<string>): string[] =>
    [...ids]
      .map((id) => [id, placeIn(type, key, id)] as const)
      .sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))
      .map((x) => x[0]);

  /** The last versions both `a` (more of them merged) and `b` hold, as one value. */
  const baseOf = (r: Pick<Replaced, 'type' | 'key' | 'where'>, a: readonly string[], b: string, deep = 0): Base => {
    const A = closure(a);
    const hits = new Set<string>();
    const seen = new Set([b]);
    let whole = A.whole;
    for (const id of seen) {
      if (A.set.has(id)) {
        hits.add(id);
        continue;
      }
      const f = seen.size > CHAIN_MAX ? null : from(id);
      if (f) for (const x of f) seen.add(x);
      else whole = false;
    }
    if (!hits.size) return whole ? { value: undefined } : null;
    // One held by another of them is no last one.
    if (hits.size > 1) for (const h of [...hits]) for (const x of closure([h]).set) if (x !== h) hits.delete(x);
    const [first, ...rest] = byPlace(r.type, r.key, hits);
    let value = anc.get(first);
    if (value === undefined || deep > 8) return null;
    // Crossed merges: their bases merged as the devices merged them.
    const got = [first];
    for (const h of rest) {
      const v = anc.get(h);
      const base = baseOf(r, got, h, deep + 1);
      const m = v === undefined || !base ? null : mergeVersions(r.where, base.value, value, v);
      if (!m) return null;
      value = m.value;
      got.push(h);
    }
    return { value };
  };

  // ---------------------------------------------------------------- records

  /** A record's id: one withdrawn automatically (a part of a series) makes no later conflict of the same values silent. */
  const recordId = (id: string): string => {
    for (let n = 0; n < 50 && doc.getMap('cgone').has(id) && mv().has(`x:${id}`); n++) id = conflictId([id, 'again']);
    return id;
  };
  const versionId = (map: Y.Map<unknown>, key: string): string | null => {
    const it = map._map.get(key);
    return it ? idKey(verId(it)) : null;
  };
  /** The records of an edit of a deleted item (`by` = the version that brought it back: the same on every device). */
  const toldEdits = (col: string, item: string, was: unknown, now: unknown, by: string, at: string) => {
    const out = new Map<string, string>();
    for (const c of editedFields(col, item, was, now)) {
      const { id, state: _s, ...rec } = deletedRecord(c.place, was, IMAGE_FIELD.test(c.place.field) ? '(obrázek)' : c.kept, by, at);
      out.set(id, stableStringify(rec));
    }
    return out;
  };

  // ---------------------------------------------------------------- on the next read

  const settle = (): Settled => {
    const out: Settled = { records: new Map(), gone: new Set(), writes: [], held: [], deletes: [], update: new Set() };
    const at = new Date().toISOString();
    const recs = doc.getMap<string>('conflicts');
    const goneMap = doc.getMap<string>('cgone');
    const resolved = doc.getMap<string>('cres');
    for (const r of pending.values()) {
      const { type, key, where } = r;
      const cur = type._map.get(key);
      if (!cur || !r.others.size) continue;
      const curId = idKey(verId(cur));
      // (A collection's map is taken by its name: the one a transaction showed may be a plain type not opened yet.)
      const map = where.json ? doc.getMap<unknown>(where.metaField !== undefined ? 'meta' : where.col) : (type as Y.Map<unknown>);
      const others = byPlace(type, key, r.others.keys());
      const found: { c: Candidate; of: [string, string] }[] = [];
      const got = [curId];
      if (cur.deleted) {
        // The item (a field) changed and then deleted on the other side, edited here before knowing either.
        const last = anc.get(curId);
        if (where.json && where.metaField === undefined) {
          if (!TOLD.has(where.col)) continue;
          let value: unknown;
          for (const id of others) {
            const other = r.others.get(id);
            const base = baseOf(r, got, id);
            const was = base?.value ?? last;
            const told = toldEdits(where.col, where.item, parse(was) ?? {}, parse(other), id, at);
            if (!told.size) continue; // a silent change only
            for (const [rid, rec] of told) out.records.set(rid, { rec });
            const m = value === undefined ? (last !== undefined && base ? mergeVersions(where, base.value, other, last) : null) : base ? mergeVersions(where, base.value, value, other) : null;
            value = m ? m.value : (value ?? other);
            if (m) for (const c of m.found) found.push({ c, of: [id, curId] });
            got.push(id);
          }
          if (value !== undefined) out.writes.push({ map, key, value, holds: got.slice(1) });
        } else {
          for (const id of others) {
            const other = r.others.get(id);
            const base = baseOf(r, got, id);
            if (base && fieldText(base.value) === fieldText(other)) continue;
            for (const c of fieldsOf(where, where.json ? '""' : '', other)) found.push({ c, of: [curId, id] });
          }
        }
        for (const { c, of } of found) {
          const [id, rec] = conflictRecord(c, at);
          out.records.set(recordId(id), { rec, of });
        }
        continue;
      }
      const shown = valueOf(cur);
      if (shown === undefined) continue;
      let value: unknown = shown;
      for (const id of others) {
        const other = r.others.get(id);
        const base = baseOf(r, got, id);
        const m = base ? mergeVersions(where, base.value, value, other) : null;
        if (m) value = m.value;
        for (const c of m ? m.found : fieldsOf(where, value, other)) found.push({ c, of: [curId, id] });
        got.push(id);
      }
      // A record about a version of a series, continued by its own device without knowing of the conflict: the later
      // value in place of the earlier one.
      const tips = got.map((id) => ({ id, set: closure([id]).set, v: id === curId ? shown : r.others.get(id) }));
      for (const [id, raw] of recs.entries()) {
        if (goneMap.has(id) || resolved.has(id)) continue;
        const [kv, ov] = (mv().get(`r:${id}`) ?? '').split(' ');
        if (!kv || !ov) continue;
        const rec = parse(raw) as { kind?: unknown; place?: Candidate['place']; kept?: unknown; other?: unknown } | undefined;
        const p = rec?.place;
        if (rec?.kind !== 'value' || !p || typeof rec.kept !== 'string' || typeof rec.other !== 'string') continue;
        if (p.col !== where.col || p.item !== where.item || (where.metaField ?? where.field ?? p.field) !== p.field) continue;
        for (const t of tips) {
          const [hk, ho] = [t.set.has(kv), t.set.has(ov)];
          if (hk === ho) continue;
          const [x, opposite, ver] = hk ? [rec.kept, rec.other, ov] : [rec.other, rec.kept, kv];
          const now = fieldOf(where, t.v, p.field);
          if (now === x) continue;
          out.gone.add(id);
          if (now === opposite) break;
          const theirs = fieldOf(where, value, p.field) === opposite;
          found.push({ c: { kind: 'value', place: p, kept: theirs ? opposite : now, other: theirs ? now : opposite }, of: theirs ? [ver, t.id] : [t.id, ver] });
          break;
        }
      }
      let fresh = false;
      for (const { c, of } of found) {
        const [own, rec] = conflictRecord(c, at);
        const id = out.gone.has(own) ? conflictId([own, 'again']) : recordId(own);
        if (recs.has(id) || goneMap.has(id)) continue;
        out.records.set(id, { rec, of });
        fresh = true;
      }
      // A new version also when only a record is new: what is written over it has seen the conflict, what is not has not.
      if (value !== shown || fresh || out.gone.size) out.writes.push({ map, key, value, holds: got.slice(1) });
      else for (const id of got.slice(1)) if (r.others.get(id) !== shown) out.held.push([curId, id]);
    }

    const wholeOf = (col: string, v: unknown): boolean => {
      const w = WHOLE[col];
      const id = w && (v as Record<string, unknown> | undefined)?.[w.field];
      return !w || (typeof id === 'string' && doc.getMap(w.col).has(id));
    };
    for (const { col, item, was, by, undone, here } of revived.values()) {
      const map = doc.getMap<unknown>(col);
      const now = parse(map.get(item));
      const b = parse(was);
      if (now === undefined || b === undefined || !wholeOf(col, now)) continue;
      const told = toldEdits(col, item, b, now, by, at);
      for (const [id, rec] of told) out.records.set(id, { rec });
      if (!told.size && !undone && here && !out.writes.some((w) => w.map === map && w.key === item)) out.deletes.push({ map, key: item });
    }
    const items = new Set<string>();
    for (const k of parts) {
      if (!k.startsWith('*')) {
        items.add(k);
        continue;
      }
      const [wcol, wid] = [k.slice(1, k.indexOf('/')), k.slice(k.indexOf('/') + 1)];
      for (const [col, w] of Object.entries(WHOLE)) {
        if (w.col !== wcol) continue;
        for (const [id, raw] of doc.getMap<string>(col).entries()) if ((parse(raw) as Record<string, unknown> | undefined)?.[w.field] === wid) items.add(`${col}/${id}`);
      }
    }
    for (const k of items) {
      const [col, item] = [k.slice(0, k.indexOf('/')), k.slice(k.indexOf('/') + 1)];
      const map = doc.getMap<unknown>(col);
      const now = parse(map.get(item));
      // The device that wrote it tells it (it always gets the deletion of the whole).
      if (now === undefined || wholeOf(col, now) || !anc.isMine(versionId(map, item) ?? '')) continue;
      for (const c of overwrittenFields(col, item, now, {})) {
        if (!['label', 'n'].includes(c.place.field) || !c.kept.trim()) continue;
        const { id: own, state: _s, ...rec } = deletedRecord(c.place, now, c.kept, undefined, at);
        // One resolved or deleted before: another text is another event.
        const done = (x: string) => goneMap.has(x) || resolved.has(x);
        const id = done(own) && (parse(recs.get(own)) as { other?: unknown } | undefined)?.other !== rec.other ? conflictId([own, valueHash(c.kept)]) : own;
        const old = parse(recs.get(id)) as { other?: unknown } | undefined;
        if (done(id) || (old && old.other === rec.other)) continue;
        if (old) out.update.add(id);
        out.records.set(id, { rec: stableStringify(rec) });
      }
    }
    return out;
  };

  const writeRecords = (records: Settled['records']) => {
    for (const [id, { of }] of records) if (of && !doc.getMap('conflicts').has(id) && !doc.getMap('cgone').has(id)) mv().set(`r:${id}`, of.join(' '));
    engine.addRecords(new Map([...records].map(([id, { rec }]) => [id, rec])));
  };

  /** This device's own version waiting to be merged with the one shown (a local edit continues it). */
  const ownTip = (k: string): string | null => {
    const r = pending.get(k);
    return r ? byPlace(r.type, r.key, [...r.others.keys()].filter((id) => anc.isMine(id)))[0] ?? null : null;
  };
  /** A local edit written over the version `there`: it holds this device's version `own` too. */
  const written = (k: string, own: string | null, found: readonly Candidate[], map: Y.Map<unknown>, key: string, there: string | null) => {
    const now = versionId(map, key);
    if (!now) return;
    if (own) {
      hold(now, [own]);
      const r = pending.get(k);
      const v = r?.others.get(own);
      if (r && v !== undefined) anc.keep([{ id: own, k, v }]);
      r?.others.delete(own);
      if (r && !r.others.size) pending.delete(k);
    }
    const at = new Date().toISOString();
    const records: Settled['records'] = new Map();
    for (const c of found) {
      const [id, rec] = conflictRecord(c, at);
      records.set(recordId(id), { rec, ...(there ? { of: [now, there] as [string, string] } : {}) });
    }
    writeRecords(records);
  };

  const hooks: ConcurrentHooks & { ancestors: Ancestors } = {
    ancestors: anc,
    peek: () => new Map([...settle().records].map(([id, { rec }]) => [id, rec])),
    settle: () => {
      if (!pending.size && !revived.size && !parts.size) return false;
      const s = settle();
      // The versions merged stay known: they are a later concurrent edit's common versions.
      const keep: { id: string; k: string; v: unknown }[] = [];
      for (const [k, r] of pending) {
        for (const [id, v] of r.others) keep.push({ id, k, v });
        const cur = r.type._map.get(r.key);
        if (cur && !cur.deleted) keep.push({ id: idKey(verId(cur)), k, v: valueOf(cur) });
      }
      anc.keep(keep);
      pending.clear();
      revived.clear();
      parts.clear();
      for (const w of s.writes) {
        w.map.set(w.key, w.value);
        hold(versionId(w.map, w.key)!, w.holds);
      }
      for (const [v, h] of s.held) hold(v, [h]);
      for (const d of s.deletes) d.map.delete(d.key);
      const recs = doc.getMap<string>('conflicts');
      for (const id of s.gone) {
        recs.delete(id);
        doc.getMap<string>('cgone').set(id, '{}');
        mv().set(`x:${id}`, '1');
      }
      for (const id of s.update) recs.delete(id);
      writeRecords(s.records);
      return s.writes.length + s.held.length + s.deletes.length + s.records.size + s.gone.size > 0;
    },
    merge: (col, key, seen, local, there) => {
      const where: Where = col === 'meta' ? { col: 'f', item: 'meta', metaField: key, json: true } : { col, item: key, json: true };
      const k = placeKey(where);
      const map = doc.getMap<unknown>(col);
      const over = versionId(map, key);
      // This device's own version was replaced by the one shown and they are not merged yet (no read since): the
      // edit continues the own one (which may hold a merge the project here has not read), then both are compared
      // with the last version they both come from.
      const r = pending.get(k);
      const own = ownTip(k);
      const mid = own && r ? r.others.get(own) : undefined;
      const base = own && r && over ? baseOf(r, [over], own) : null;
      if (typeof mid !== 'string' || !base || !(base.value === undefined || typeof base.value === 'string')) {
        const m = mergeConcurrent(col, key, seen, local, there);
        return m && { value: m.value, done: () => written(k, null, m.found, map, key, over) };
      }
      const mine = mid === seen ? null : mergeConcurrent(col, key, seen, local, mid);
      const both = mergeConcurrent(col, key, base.value as string | undefined, mine?.value ?? local, there);
      return both && { value: both.value, done: () => written(k, own, [...(mine?.found ?? []), ...both.found], map, key, over) };
    },
    clash: (m, id, field, local, there) => {
      const k = `blocks/${id}/${field}`;
      const [own, over] = [ownTip(k), versionId(m, field)];
      return () => written(k, own, [{ kind: 'value', place: { col: 'blocks', item: id, field }, kept: local, other: there }], m, field, over);
    },
    deletedEdits: (col, key, was, now) => {
      const [w, n] = [parse(was), parse(now)];
      const by = versionId(doc.getMap(col), key);
      if (!TOLD.has(col) || w === undefined || n === undefined || !by) return new Map();
      return toldEdits(col, key, w, n, by, new Date().toISOString());
    },
    silentEdit: (col, was, now) => {
      const [w, n] = [parse(was), parse(now)];
      return TOLD.has(col) && w !== undefined && n !== undefined && !editedFields(col, '', w, n).length;
    },
    cleared: (key, there) => {
      const c = fieldsOf({ col: 'f', item: 'meta', metaField: key, json: true }, '""', there)[0];
      if (!c) return new Map();
      const [id, rec] = conflictRecord(c, new Date().toISOString());
      return new Map([[recordId(id), rec]]);
    },
  };

  // ---------------------------------------------------------------- what a transaction brought

  /** What a transaction brought into the document, by item and key. */
  const look = (tr: Y.Transaction) => {
    // The first load of a document (nothing in it before) finds nothing: what was replaced there was found when it
    // happened (and a big first load stays cheap).
    if (![...tr.beforeState.values()].some((n) => n > 0)) return;
    const watched = origins.includes(tr.origin);
    const isNew = (it: Y.Item) => it.id.clock >= (tr.beforeState.get(it.id.client) ?? 0);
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
        const list = byKey.get(s.parentSub);
        if (list) list.push(s);
        else byKey.set(s.parentSub, [s]);
      }
    }
    const names = new Map<unknown, string>();
    for (const [n, t] of doc.share) names.set(t, n);
    const blocks: unknown = engine.blocks;
    const keep: { id: string; k: string; v: unknown }[] = [];
    // Items deleted (not written over): their last version – an edit made without knowing continues it.
    Y.iterateDeletedStructs(tr, tr.deleteSet, (x) => {
      if (!(x instanceof Y.Item) || x.parentSub === null || !(x.parent instanceof Y.AbstractType) || x.parent._map.get(x.parentSub) !== x) return;
      const where = placeOf(blocks, names, x.parent, x.parentSub);
      if (!where) return;
      keep.push({ id: idKey(verId(x)), k: placeKey(where), v: valueOf(x) });
      if (tr.local && where.json) anc.deleted(idKey(verId(x)));
      if (Object.values(WHOLE).some((w) => w.col === where.col)) parts.add(`*${where.col}/${where.item}`);
    });
    for (const [type, byKey] of fresh) {
      for (const [key, added] of byKey) {
        const where = placeOf(blocks, names, type, key);
        if (!where) continue;
        const k = placeKey(where);
        if (WHOLE[where.col]) parts.add(`${where.col}/${where.item}`);
        if (tr.local) {
          for (const it of added) {
            const o = it.origin && structAt(doc, it.origin);
            if (o) keep.push({ id: idKey(it.origin!), k, v: valueOf(o) });
          }
        }
        if (!watched) continue;
        const cur = type._map.get(key);
        if (!cur) continue;
        // The version shown before: the last one older than this transaction, if it was shown then.
        let prev: Y.Item | null = null;
        for (let it: Y.Item | null = cur; it; it = it.left) {
          if (isNew(it)) continue;
          if (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)) prev = it;
          break;
        }
        const waiting = pending.get(k);
        // An ordinary later edit: written over the version shown.
        if (prev && !waiting && added.length === 1 && cur === added[0] && cur.origin && Y.compareIDs(cur.origin, verId(prev))) continue;
        const curId = idKey(verId(cur));
        const held = closure([curId]).set;
        if (!prev && !cur.deleted && where.json && TOLD.has(where.col)) {
          // Nothing shown before, yet written over an older version: that one was deleted – an edit made without
          // knowing it. (The same content again is the deletion taken back, no edit.)
          let first: Y.Item | null = cur;
          let by = curId;
          let undone = false;
          let was: unknown;
          let here = false;
          for (let id = cur.origin; first; ) {
            const o: Y.Item | null = id && structAt(doc, id);
            if (!o || !id) break;
            if (id.clock < (tr.beforeState.get(id.client) ?? 0)) {
              was = anc.get(idKey(id));
              here = anc.deletedHere(idKey(id));
              break;
            }
            by = idKey(id);
            first = o;
            id = id.clock > o.id.clock ? Y.createID(id.client, id.clock - 1) : o.origin;
          }
          const [client, clock] = by.split(':').map(Number);
          const firstItem = structAt(doc, Y.createID(client, clock));
          const v = firstItem && valueOf(firstItem);
          undone = v === undefined || v === was;
          if (was !== undefined) revived.set(`${where.col}/${where.item}`, { col: where.col, item: where.item, was, by, undone, here });
        }
        // Every version nobody shown holds: those waiting, the one shown before, those that arrived – the last ones.
        const cand = new Map<string, unknown>(waiting?.others);
        if (prev) cand.set(idKey(verId(prev)), valueOf(prev));
        for (const it of added) cand.set(idKey(verId(it)), valueOf(it));
        const others = new Map<string, unknown>();
        const covered = new Set(held);
        for (const id of byPlace(type, key, cand.keys())) {
          const v = cand.get(id);
          if (v !== undefined && !covered.has(id)) others.set(id, v);
        }
        if (others.size > 1) {
          // One held by another of them is no edit of its own.
          for (const id of [...others.keys()]) if (others.has(id)) for (const x of closure([id]).set) if (x !== id) others.delete(x);
        }
        // Only versions concerning this device: it wrote one of those the two sides do not share.
        for (const id of [...others.keys()]) {
          if (anc.unknown) break;
          const theirs = closure([id]).set;
          const mine = (a: Set<string>, b: Set<string>) => [...a].some((x) => !b.has(x) && anc.isMine(x));
          if (!mine(theirs, held) && !mine(held, theirs)) others.delete(id); // the devices that wrote them see to it
        }
        if (!others.size) {
          pending.delete(k);
          continue;
        }
        pending.set(k, { type, key, where, others });
        for (const [id, v] of cand) keep.push({ id, k, v });
      }
    }
    anc.keep(keep);
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.local && [...tr.afterState].some(([c, n]) => c === doc.clientID && n > (tr.beforeState.get(c) ?? 0))) anc.wroteAs(doc.clientID);
    if (!tr.local && !origins.includes(tr.origin)) return;
    try {
      look(tr);
    } catch {
      /* never in the way of applying the other device's edits */
    }
  });
  engine.concurrent = hooks;
  return hooks;
}
