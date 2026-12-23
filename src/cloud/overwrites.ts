/**
 * Concurrent edits of one item in the shared document (#562, D-198; #571, D-199). An item of the document is one value
 * (a card, a sequence, a shot, one metadata field, an element's synopsis …): two devices changing it at once leave one
 * version, the other was replaced without a word. Two ways it happens, both handled here (hooks of
 * `SyncEngine.concurrent`, set by a session that may write – file merges and temporary engines have none):
 *
 * - **Both versions written before either device saw the other** (one device offline, or both at the same moment):
 *   every device keeps the version its own edit wrote over (`Ancestors`, stored on the device as reliably as the
 *   outbox). When the other device's edits arrive, a version that the shown one does not descend from (each version
 *   of a key points at the version its writer saw – `origin`) is merged with it on the engine's next read, against
 *   the last version both come from: a field changed on one side is taken, the same field changed on both keeps the
 *   shown value and leaves a record (kind 'value': kept = shown, other = replaced) – the same merge and the same
 *   record on every device. Without that version (`base`) every differing field is a record, nothing is merged.
 *   Only a device that wrote one of the two versions acts (a third one has no ancestor and nothing to add).
 * - **A version of a series still arriving** (an offline device's first letter delivered before the rest): when the
 *   next one comes, written without seeing the merge, the records of the earlier one are replaced by its own.
 * - **A local edit pushed over a collaborator's edit not read yet** (`merge`): merged with it against the version
 *   this session saw, as a file merge does – never written over it.
 * - **An edit of an item the other side deleted**: the edit wins, as in a file merge, and a record says so
 *   (kind 'deleted'); a part of a deleted whole (a banner of a deleted day) leaves its text in the record.
 *
 * Script text is a shared text (merged by characters) and needs none of this. Records too long are written without
 * their versions (`cut`), as a merge's.
 */
import * as Y from 'yjs';
import { CONFLICT_COLLECTIONS, COLLECTIONS, stableStringify, type ConcurrentHooks, type SyncEngine } from './engine';
import { fieldText, mergeItem, overwrittenFields, type Candidate } from '../local/merge';
import { conflictId, deletedRecord, valueConflictId } from '../conflicts';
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
/** The id of a local edit being written (it holds what this device wrote before). */
const EDIT = 'edit';
/** Steps followed back through the versions of one key (a long offline session writes many). */
const CHAIN_MAX = 5_000;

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
  /** The replaced version: its id and value. */
  id: string;
  other: unknown;
  /** The last version both sides come from: its id, null = the item is new on both, undefined = not known. */
  base: string | null | undefined;
  /** How far the base is from the item's first version (the nearest common version is merged first). */
  depth: number;
  /** The version that arrived, and its value: with a base this device had merged already, it continues that one. */
  came: { id: string; value: unknown };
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

/** The versions `id` was written over, itself first; `whole` = followed to the item's first version. */
function chainOf(doc: Y.Doc, id: Y.ID | null, max = CHAIN_MAX): { ids: string[]; whole: boolean } {
  const ids: string[] = [];
  for (let o = id; ids.length < max; ) {
    if (!o) return { ids, whole: true };
    const x = structAt(doc, o);
    if (!x) return { ids, whole: false };
    ids.push(idKey(o));
    o = o.clock > x.id.clock ? Y.createID(o.client, o.clock - 1) : x.origin;
  }
  return { ids, whole: false };
}

/**
 * What a version of a key holds: of each client the last of its versions `id` was written over (`<client>` -> clock).
 * A version also holds the earlier ones of its own client (`continued` – a collaborator's version may have been shown
 * in between, so it need not point at them), and so do the versions it was written over (an earlier session of a
 * restarted device).
 */
function heldBy(doc: Y.Doc, id: string): Map<string, number> {
  const out = new Map<string, number>();
  const [client, clock] = id.split(':').map(Number);
  for (const x of [id, ...chainOf(doc, Y.createID(client, clock)).ids]) {
    const [c, n] = x.split(':');
    if (Number(n) > (out.get(c) ?? -1)) out.set(c, Number(n));
  }
  return out;
}
/** Whether a version is held by the one `held` describes (heldBy), itself (`self`) left out. */
const isHeld = (held: ReadonlyMap<string, number>, self: string, id: string): boolean => {
  const [c, n] = id.split(':');
  return id !== self && Number(n) <= (held.get(c) ?? -1);
};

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
  /** `<client>:<clock>` of the version; `c<client>` = a client this device wrote as. */
  id: string;
  /** The item (`<collection>/<item>`). */
  k?: string;
  /** Its value (a collection's item: JSON). */
  v?: unknown;
  /** Merged into a version of this device already. */
  a?: 1;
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
  private chars = 0;
  private loaded = new Set<string>();
  /** The device's rows could not be read: who wrote what is not known (every replaced version counts). */
  unknown = false;

  constructor(private store?: AncestorStore) {}

  load(rows: readonly AncestorRow[]) {
    const old: string[] = [];
    for (const r of [...rows].sort((a, b) => a.t - b.t)) {
      if (r.t < Date.now() - ANC_DAYS * 86_400_000) old.push(r.id);
      else if (r.id.startsWith('c')) this.mine.add(r.id.slice(1));
      else if (!this.rows.has(r.id)) {
        this.add(r);
        this.loaded.add(r.id);
      }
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

  keep(list: readonly { id: string; k: string; v: unknown; a?: 1 }[]) {
    const put: AncestorRow[] = [];
    for (const { id, k, v, a } of list) {
      const had = this.rows.get(id);
      if (v === undefined || (typeof v === 'string' && v.length > ANC_VALUE) || (had && (had.a || !a))) continue;
      const r: AncestorRow = { id, k, v, t: Date.now(), ...(a ? { a } : {}) };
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
        if (pass !== 'any' && (r.a || !this.isMine(id))) continue;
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
  isMine(id: string): boolean {
    return this.mine.has(id.slice(0, id.indexOf(':')));
  }
  get(id: string): unknown {
    return this.rows.get(id)?.v;
  }
  absorbed(id: string): boolean {
    return this.rows.get(id)?.a === 1;
  }
  /** A version of an earlier session of this device, written over in it. */
  earlier(id: string): boolean {
    return this.loaded.has(id) && this.isMine(id);
  }
  /** The kept versions of one item. */
  of(k: string): AncestorRow[] {
    return [...this.rows.values()].filter((r) => r.k === k);
  }
}

/** Items whose edit is told when a collaborator deleted them (parts and positions go with their whole). */
const TOLD = new Set(['beats', 'acts', 'lanes', 'bseq', 'notes', 'bible', 'blinks', 'bcat', 'sdays', 'strips', 'budget', 'shots', 'rnote', 'rref', 'rcite', 'wtask', 'wst', 'stash', 'sblk', 'tr', 'brn']);
/** Parts shown only in their whole: the collection of the whole and the part's field naming it. */
const WHOLE: Record<string, { col: string; field: string }> = { strips: { col: 'sdays', field: 'day' }, bseq: { col: 'acts', field: 'a' } };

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
function mergeVersions(where: Where, base: unknown, shown: unknown, other: unknown, later: (field: string, a: string, b: string) => -1 | 0 | 1): { value: unknown; found: Candidate[] } | null {
  if (!where.json) {
    const [b, s, o] = [fieldText(base), fieldText(shown), fieldText(other)];
    if (s === o || o === b) return { value: shown, found: [] };
    if (s === b) return { value: other, found: [] };
    const l = later(where.field ?? '', s, o);
    if (l) return { value: l > 0 ? other : shown, found: [] };
    return { value: shown, found: fieldsOf(where, shown, other) };
  }
  const [b, s, o] = [base === undefined ? undefined : parse(base), parse(shown), parse(other)];
  if (s === undefined || o === undefined || (base !== undefined && b === undefined)) return null;
  const m = where.metaField !== undefined ? mergeItem('f', 'meta', where.metaField, b, s, o, { later }) : mergeItem(where.col, where.item, where.col === 'f' ? where.item : '', b, s, o, { later });
  return { value: stableStringify(m.value), found: m.found };
}

/** Merges a local edit with a collaborator's not read yet (`ConcurrentHooks.merge`); null = written as it is. */
export function mergeConcurrent(col: string, key: string, seen: string, local: string, there: string, later: (field: string, a: string, b: string) => -1 | 0 | 1 = () => 0, at = new Date().toISOString()): { value: string; records: Map<string, string> } | null {
  if (col === 'f' && F_SKIP.has(key)) return null;
  if (!CHECKED.has(col) && col !== 'meta') return null;
  const b = parse(seen);
  const l = parse(local);
  const r = parse(there);
  if (b === undefined || l === undefined || r === undefined) return null;
  // The metadata in the document: one item per field (`meta/<field>`) – a field of `f/meta` for the rules.
  const whole = { later, mark: true } as const;
  const m = col === 'meta' ? mergeItem('f', 'meta', key, b, l, r, whole) : mergeItem(col, key, col === 'f' ? key : '', b, l, r, whole);
  const records = new Map<string, string>();
  for (const c of m.found) {
    const [id, rec] = conflictRecord(c, at);
    records.set(id, rec);
  }
  return { value: stableStringify(m.value), records };
}

/** What the next read does with the versions found (computed from the document as it is then). */
interface Settled {
  records: Map<string, string>;
  /** Records of an earlier version of a series still arriving. */
  gone: Set<string>;
  writes: { map: Y.Map<unknown>; key: string; value: unknown }[];
  /** Records whose text is brought up to date (a part of a deleted whole, edited again). */
  update: Set<string>;
}

/**
 * Watches the document's transactions: keeps the versions this device's edits write over, and in those of `origins`
 * (the other devices' edits, the local copy loaded) looks for versions replaced concurrently. Sets the engine's hooks
 * (`SyncEngine.concurrent`). `store`: where the kept versions are stored on the device.
 */
export function watchOverwrites(engine: SyncEngine, origins: readonly unknown[], store?: AncestorStore): ConcurrentHooks & { ancestors: Ancestors } {
  const doc = engine.doc;
  const anc = new Ancestors(store);
  const pending = new Map<string, Replaced>();
  /** Items edited over their deletion: the version deleted (raw), by `<collection>/<item>`. */
  const revived = new Map<string, { col: string; item: string; was: unknown }>();
  /** Parts whose whole may be gone: by `<collection>/<item>`; `*<collection>/<item>` = every part of that whole. */
  const parts = new Set<string>();

  /** Which of two values of a field one device wrote over the other itself (see JsonCtx.whole). */
  const laterIn = (where: Where, tips: { id: string; value: unknown }[]) => {
    let all: { id: string; v: unknown }[] | null = null;
    return (field: string, a: string, b: string): -1 | 0 | 1 => {
      all ??= [...anc.of(placeKey(where)).map((r) => ({ id: r.id, v: r.v })), ...tips.map((t) => ({ id: t.id, v: t.value }))];
      // Its own value only: one already in the version it was written over is the collaborator's (taken in a merge the
      // project here may not have read) – writing over that one is never silent.
      const wrote = (id: string, x: string): boolean => {
        const [client, clock] = id.split(':').map(Number);
        const from = id === EDIT ? undefined : chainOf(doc, Y.createID(client, clock), 2).ids[1];
        const v = from === undefined ? undefined : anc.get(from);
        return v === undefined || fieldOf(where, v, field) !== x;
      };
      const over = (x: string, y: string): boolean => {
        const old = all!.filter((r) => fieldOf(where, r.v, field) === x && wrote(r.id, x));
        return old.length > 0 && all!.some((r) => {
          if (fieldOf(where, r.v, field) !== y) return false;
          if (r.id === EDIT) return old.some((o) => o.id.startsWith(`${doc.clientID}:`) || anc.earlier(o.id));
          const held = heldBy(doc, r.id);
          return old.some((o) => isHeld(held, r.id, o.id));
        });
      };
      const [ab, ba] = [over(a, b), over(b, a)];
      return ab === ba ? 0 : ab ? 1 : -1;
    };
  };

  /** The id of a 'deleted' record: one deleted or resolved before is another event. */
  const freeId = (id: string): string => {
    for (let n = 0; n < 8 && (doc.getMap('cgone').has(id) || doc.getMap('cres').has(id)); n++) id = conflictId([id, 'again']);
    return id;
  };

  const settle = (): Settled => {
    const out: Settled = { records: new Map(), gone: new Set(), writes: [], update: new Set() };
    const at = new Date().toISOString();
    const recs = doc.getMap<string>('conflicts');
    const goneMap = doc.getMap<string>('cgone');
    const resolved = doc.getMap<string>('cres');
    const byKey = new Map<string, Replaced[]>();
    for (const r of pending.values()) {
      const k = placeKey(r.where);
      byKey.set(k, [...(byKey.get(k) ?? []), r]);
    }
    for (const list of byKey.values()) {
      const { type, key, where } = list[0];
      const cur = type._map.get(key);
      if (!cur || cur.deleted) continue;
      const shown = valueOf(cur);
      if (shown === undefined) continue;
      const later = laterIn(where, [{ id: idKey(verId(cur)), value: shown }, ...list.flatMap((r) => [r.came, { id: r.id, value: r.other }])]);
      const found: Candidate[] = [];
      let value: unknown = shown;
      for (const r of [...list].sort((a, b) => b.depth - a.depth)) {
        const b = typeof r.base === 'string' ? anc.get(r.base) : undefined;
        const known = r.base === null || b !== undefined;
        const m = known ? mergeVersions(where, r.base === null ? undefined : b, value, r.other, later) : null;
        if (m) {
          value = m.value;
          found.push(...m.found);
        } else found.push(...fieldsOf(where, value, r.other).filter((c) => !later(c.place.field, c.kept, c.other)));
      }
      const records = new Map(found.map((c) => conflictRecord(c, at)));
      // Versions merged here before, continued by their own device that had not seen the merge: the records of the
      // earlier ones are not its edit any more – the same conflict with the later one instead. (The later one holding
      // a value another device wrote is that device's merge, not its edit: the record stays.)
      for (const r of list) {
        const rows = anc.of(placeKey(where));
        const held = heldBy(doc, r.came.id);
        const olds = rows.filter((o) => o.a && isHeld(held, r.came.id, o.id));
        if (!olds.length) continue;
        const client = r.came.id.split(':')[0];
        const others = [...rows, { id: r.id, v: r.other }, { id: idKey(verId(cur)), v: shown }].filter((o) => o.id.split(':')[0] !== client);
        for (const [id, raw] of recs.entries()) {
          if (goneMap.has(id) || resolved.has(id)) continue;
          const rec = parse(raw) as { kind?: unknown; place?: Candidate['place']; kept?: unknown; other?: unknown } | undefined;
          const p = rec?.place;
          if (rec?.kind !== 'value' || !p || p.col !== where.col || p.item !== where.item || (where.metaField ?? where.field ?? p.field) !== p.field) continue;
          const now = fieldOf(where, r.came.value, p.field);
          if (others.some((o) => fieldOf(where, o.v, p.field) === now)) continue;
          const old = new Set(olds.map((o) => fieldOf(where, o.v, p.field)));
          if (typeof rec.kept !== 'string' || typeof rec.other !== 'string' || rec.kept === now || rec.other === now || old.has(rec.kept) === old.has(rec.other)) continue;
          const opposite = old.has(rec.kept) ? rec.other : rec.kept;
          out.gone.add(id);
          const kept = fieldOf(where, value, p.field) === opposite ? opposite : now;
          records.set(...conflictRecord({ kind: 'value', place: p, kept, other: kept === now ? opposite : now }, at));
        }
      }
      for (const id of out.gone) records.delete(id);
      const fresh = [...records].filter(([id]) => !recs.has(id) && !goneMap.has(id));
      for (const [id, rec] of fresh) out.records.set(id, rec);
      // Written also when only a record is new: what is written over this version has then seen both.
      // (A collection's map is taken by its name: the one a transaction showed may be a plain type not opened yet.)
      const map = where.json ? doc.getMap<unknown>(where.metaField !== undefined ? 'meta' : where.col) : (type as Y.Map<unknown>);
      if (value !== shown || fresh.length) out.writes.push({ map, key, value });
    }
    const told = (place: Candidate['place'], was: unknown, text: string, update: boolean) => {
      const { id: own, state: _s, ...rec } = deletedRecord(place, was, text, undefined, at);
      const id = freeId(own);
      const old = parse(recs.get(id)) as { other?: unknown } | undefined;
      if (old && (!update || old.other === rec.other)) return;
      if (old) out.update.add(id);
      out.records.set(id, stableStringify(rec));
    };
    const wholeOf = (col: string, v: unknown): boolean => {
      const w = WHOLE[col];
      const id = w && (v as Record<string, unknown> | undefined)?.[w.field];
      return !w || (typeof id === 'string' && doc.getMap(w.col).has(id));
    };
    for (const { col, item, was } of revived.values()) {
      const now = parse(doc.getMap<string>(col).get(item));
      const b = parse(was);
      if (now === undefined || b === undefined || !wholeOf(col, now)) continue;
      for (const c of overwrittenFields(col, item, now, b)) told(c.place, b, c.kept, false);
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
      const now = parse(doc.getMap<string>(col).get(item));
      if (now === undefined || wholeOf(col, now)) continue;
      for (const c of overwrittenFields(col, item, now, {})) if (['label', 'n'].includes(c.place.field) && c.kept.trim()) told(c.place, now, c.kept, true);
    }
    return out;
  };

  /**
   * A local edit continues this device's own version (with `value` given: only that one), which waits to be merged
   * with the one shown: it waits no more (the edit takes its place). That version and the one both sides come from,
   * when it is known; else null – it goes on waiting.
   */
  const continued = (k: string, value?: string): { own: unknown; base: unknown } | null => {
    for (const [id, r] of pending) {
      if (placeKey(r.where) !== k || !anc.isMine(id) || (value !== undefined && r.other !== value)) continue;
      const base = typeof r.base === 'string' ? anc.get(r.base) : undefined;
      if (base === undefined) return null;
      pending.delete(id);
      // (Kept: a collaborator may have merged it, and then the later one arrives there and here.)
      anc.keep([{ id, k, v: r.other, a: 1 }]);
      return { own: r.other, base };
    }
    return null;
  };

  const hooks: ConcurrentHooks & { ancestors: Ancestors } = {
    ancestors: anc,
    peek: () => settle().records,
    settle: () => {
      if (!pending.size && !revived.size && !parts.size) return false;
      const s = settle();
      // Every version compared is merged here now: what a device writes over one of them later, without having seen
      // the merge, continues that version (its ancestor).
      const merged: { id: string; k: string; v: unknown; a: 1 }[] = [];
      for (const [id, r] of pending) {
        const k = placeKey(r.where);
        merged.push({ id, k, v: r.other, a: 1 }, { id: r.came.id, k, v: r.came.value, a: 1 });
        const cur = r.type._map.get(r.key);
        if (cur && !cur.deleted) merged.push({ id: idKey(verId(cur)), k, v: valueOf(cur), a: 1 });
      }
      anc.keep(merged);
      pending.clear();
      revived.clear();
      parts.clear();
      for (const w of s.writes) w.map.set(w.key, w.value);
      const recs = doc.getMap<string>('conflicts');
      for (const id of s.gone) {
        recs.delete(id);
        doc.getMap<string>('cgone').set(id, '{}');
      }
      for (const id of s.update) recs.delete(id);
      engine.addRecords(s.records);
      return s.writes.length + s.records.size + s.gone.size > 0;
    },
    merge: (col, key, seen, local, there) => {
      // This device's own version was replaced by the one shown and they are not merged yet (no read since): the
      // edit continues the own one (which may hold a merge the project here has not read), then both are compared
      // with the version they come from – against the own one the collaborator's fields would look changed back.
      const c = continued(col === 'meta' ? `f/meta/${key}` : `${col}/${key}/`);
      const where: Where = col === 'meta' ? { col: 'f', item: 'meta', metaField: key, json: true } : { col, item: key, json: true };
      // (The edit is the latest version of this device.)
      const later = laterIn(where, [{ id: EDIT, value: local }]);
      if (!c || typeof c.own !== 'string' || typeof c.base !== 'string') return mergeConcurrent(col, key, seen, local, there, later);
      const mine = c.own === seen ? null : mergeConcurrent(col, key, seen, local, c.own, later);
      const both = mergeConcurrent(col, key, c.base, mine?.value ?? local, there, later);
      return both && { value: both.value, records: new Map([...(mine?.records ?? []), ...both.records]) };
    },
    continued: (id, field, value) => void continued(`blocks/${id}/${field}`, value),
    deletedEdits: (col, key, was, now) => {
      const out = new Map<string, string>();
      const [w, n] = [parse(was), parse(now)];
      if (!TOLD.has(col) || w === undefined || n === undefined) return out;
      const at = new Date().toISOString();
      for (const c of overwrittenFields(col, key, n, w)) {
        const { id, state: _s, ...rec } = deletedRecord(c.place, w, c.kept, undefined, at);
        out.set(freeId(id), stableStringify(rec));
      }
      return out;
    },
  };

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
        byKey.set(s.parentSub, [...(byKey.get(s.parentSub) ?? []), s]);
      }
    }
    const names = new Map<unknown, string>();
    for (const [n, t] of doc.share) names.set(t, n);
    const blocks: unknown = engine.blocks;
    const keep: { id: string; k: string; v: unknown; a?: 1 }[] = [];
    // Items deleted (not written over): their last version – an edit made without knowing continues it.
    Y.iterateDeletedStructs(tr, tr.deleteSet, (x) => {
      if (!(x instanceof Y.Item) || x.parentSub === null || !(x.parent instanceof Y.AbstractType) || x.parent._map.get(x.parentSub) !== x) return;
      const where = placeOf(blocks, names, x.parent, x.parentSub);
      if (!where?.json) return;
      keep.push({ id: idKey(verId(x)), k: placeKey(where), v: valueOf(x) });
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
        // (`over`: versions some version of this transaction was written over – no edit of their own any more.)
        const cur = type._map.get(key);
        if (!cur || cur.deleted) continue; // the key deleted: no version shown to keep
        // A version continuing one that arrived before (a series, not read between): the pending comparison is with
        // the later one.
        for (const r of pending.values()) {
          if (r.type !== type || r.key !== key) continue;
          for (const it of added) {
            const [id, value] = [idKey(verId(it)), valueOf(it)];
            if (value !== undefined && isHeld(heldBy(doc, id), id, r.came.id)) r.came = { id, value };
          }
        }
        // The version shown before: the last one older than this transaction, if it was shown then.
        let prev: Y.Item | null = null;
        for (let it: Y.Item | null = cur; it; it = it.left) {
          if (isNew(it)) continue;
          if (!it.deleted || Y.isDeleted(tr.deleteSet, it.id)) prev = it;
          break;
        }
        // An ordinary later edit: written over the version shown.
        if (prev && added.length === 1 && cur === added[0] && cur.origin && Y.compareIDs(cur.origin, verId(prev))) {
          pending.delete(idKey(cur.origin));
          for (const r of [...pending.values()]) if (r.type === type && r.key === key && isHeld(heldBy(doc, idKey(verId(cur))), idKey(verId(cur)), r.id)) pending.delete(r.id);
          continue;
        }
        const over = new Set<string>();
        for (const it of added) for (const id of chainOf(doc, it.origin).ids) over.add(id);
        // (… and the earlier ones of the same device: its later version holds them – heldBy.)
        const ids = added.map((it) => idKey(verId(it)));
        const held = ids.map((n) => [n, heldBy(doc, n)] as const);
        for (const id of [...ids, ...[...pending.values()].filter((r) => r.type === type && r.key === key).map((r) => r.id)]) if (held.some(([n, h]) => isHeld(h, n, id))) over.add(id);
        for (const id of over) pending.delete(id);
        const curId = idKey(verId(cur));
        const curChain = chainOf(doc, verId(cur));
        if (!prev && where.json && TOLD.has(where.col)) {
          // Nothing shown before, yet written over an older version: that one was deleted – an edit made without
          // knowing it. (The same content again is the deletion taken back, no edit.)
          const first = curChain.ids.findIndex((id) => {
            const [client, clock] = id.split(':').map(Number);
            return clock < (tr.beforeState.get(client) ?? 0);
          });
          const was = first > 0 ? anc.get(curChain.ids[first]) : undefined;
          const [client, clock] = (curChain.ids[first - 1] ?? '0:0').split(':').map(Number);
          const back = first > 0 ? structAt(doc, Y.createID(client, clock)) : null;
          if (was !== undefined && (!back || valueOf(back) !== was)) revived.set(`${where.col}/${where.item}`, { col: where.col, item: where.item, was });
        }
        for (const t of [...added, ...(prev ? [prev] : [])]) {
          const id = idKey(verId(t));
          if (t === cur || over.has(id)) continue;
          const other = valueOf(t);
          if (other === undefined) continue;
          // The side that arrived continues some version the other side has: the nearest one – in its own line, or
          // merged into it here before.
          const old = isNew(cur) ? t : cur;
          const came = isNew(cur) && !isNew(t) ? cur : t;
          const line = came === cur ? curChain : chainOf(doc, verId(t));
          const against = came === cur ? chainOf(doc, verId(old)) : curChain;
          const known = new Set(against.ids);
          const at = line.ids.findIndex((x, i) => i > 0 && (known.has(x) || anc.absorbed(x)));
          const met = at < 0 ? -1 : against.ids.indexOf(line.ids[at]);
          const both = [...(at < 0 ? line.ids : line.ids.slice(0, at)), ...(met < 0 ? against.ids : against.ids.slice(0, met))];
          if (!anc.unknown && !both.some((x) => anc.isMine(x))) continue; // the devices that wrote them see to it
          pending.set(id, {
            id,
            type,
            key,
            where,
            other,
            base: at >= 0 ? line.ids[at] : line.whole && against.whole ? null : undefined,
            depth: at >= 0 ? line.ids.length - at : 0,
            came: { id: came === cur ? curId : id, value: valueOf(came) },
          });
        }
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
