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
 * - **Two people writing at one place at once** (#695, D-248): one record. A later form of the same two versions, each by
 *   the one who wrote it before, takes the place of the earlier record; in doubt both stay. The text is what the
 *   ordinary merge against the last common version gives; only where that found the same place changed on both sides,
 *   the version of the user writing there (`WatchOptions.writing`) stays and the collaborator's is the record's other
 *   one. For the common versions to be exact, a version of its own is written whenever the one shown lacks an edit.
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
import { CONFLICT_COLLECTIONS, COLLECTIONS, itemsOf, sceneIn, stableStringify, WITH_ITEM, type ConcurrentHooks, type SyncEngine } from './engine';
import { fieldText, mergeItem, otherFormat, otherNotes, noteTextIn, overwrittenFields, type Candidate } from '../local/merge';
import { aroundDifference, conflictId, deletedRecord, valueConflictId, valueHash } from '../conflicts';
import { allIn, lettersApart, mergeTyped, writtenOn } from '../local/mergetext';
import { FOOTNOTE_MAX, shiftMany, type Span } from '../textmarks';
import { CONFLICT_LIMITS, type ConflictPlace } from '../types';
import { samePlace } from '../writingplace';
import { textDiff } from '../textdiff';
import { REF_COLLECTIONS } from './doclayout';
import { convertedText, isNoteGone, liveKey, NOTE_TEXTS, noteOfText, noteTextNow, placedNotes } from './noterecords';
import { watchParagraphs } from './paragraphs';
import { shiftStashMarks } from './stashmarks';
import { stashRevKey } from '../stash';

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
/**
 * Records told besides what the merging tells (#703, D-249) begin with this. Nothing that decides about an edit may
 * look at them: whatever would be told or kept without them is told and kept with them.
 */
const BESIDES = 'mc-';
export const besides = (id: string) => BESIDES + id.slice(2);
export const isBesides = (id: string) => id.startsWith(BESIDES);
/** The records the merging goes by. */
export const mergeRecords = (doc: Y.Doc): [string, string][] => [...doc.getMap<string>('conflicts').entries()].filter(([id]) => !isBesides(id));

interface Where {
  col: string;
  item: string;
  /** A field of the metadata, one item per field (`meta/<field>`, #419). */
  metaField?: string;
  /** The value is a JSON string (a collection's item); else a plain value (an element's key). */
  json: boolean;
  /** An element's key (type, synopsis, colour); the text of a footnote. */
  field?: string;
  /** A footnote of the script (#791): the key of its text's record (`item` = its id). */
  note?: string;
}

/** The versions of one key replaced concurrently, waiting for the next read (by id: their values). */
interface Replaced {
  type: Y.AbstractType<unknown>;
  key: string;
  where: Where;
  others: Map<string, unknown>;
}

/** A version's id as text (`<client>:<clock>`). */
const VERSION = /^\d{1,16}:\d{1,16}$/;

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

/** The text of a footnote of the script (`key` = of its record); null = the record of a conversion. */
const noteAt = (key: string): Where | null => {
  const item = noteOfText(key);
  return item === null ? null : { col: 'footnote', item, field: 'text', json: false, note: key };
};
/** Where a key of a map is in the project. */
function placeOf(blocks: unknown, names: Map<unknown, string>, type: Y.AbstractType<unknown>, key: string): Where | null {
  const name = names.get(type);
  if (name !== undefined) {
    if (name === 'meta') return { col: 'f', item: 'meta', metaField: key, json: true };
    if (name === NOTE_TEXTS) return noteAt(key);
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
  // (A footnote the version kept has not, #631: told as one deleted.)
  if (c.place.col === 'footnote' && !c.kept) {
    const { id, state: _s, ...rec } = deletedRecord(c.place, { id: c.place.item, text: c.other }, c.other, valueHash(c.other), at);
    return [id, stableStringify(rec)];
  }
  const id = valueConflictId(c.kind, c.place, c.kept, c.other);
  const rec: Record<string, unknown> = { kind: c.kind, place: c.place, at };
  // (A long text: the part where the versions differ, so the list has the other one's words.)
  const part = c.kind === 'value' && (c.kept.length > limit || c.other.length > limit) ? aroundDifference(c.kept, c.other) : null;
  if (part) [rec.kept, rec.other] = part;
  if (part) return [id, stableStringify(rec)];
  if (c.kept.length <= limit) rec.kept = c.kept;
  if (c.other.length <= limit) rec.other = c.other;
  if (c.kept.length > limit || c.other.length > limit) rec.cut = true;
  return [id, stableStringify(rec)];
}

/** A kept version (`anc:<uid>:<pid>:<id>` on the device). */
export interface AncestorRow {
  /**
   * `<client>:<clock>` of the version; `c<client>` = a client this device wrote as (`v` 0 = what it wrote last was not
   * looked at since, #809); `d<version>` = deleted here; `s…`, `t…`, `w…`: `kept`.
   */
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
export const ANC_DAYS = 90;
/** Versions of one item written over within this time of each other are one series of edits (typing). */
const SERIES_MS = 60_000;
/** How many times in a row the user's text goes back over the collaborator's without another letter typed. */
const BACK_MAX = 3;
/** Texts of one writing whose other side is remembered at most. */
const OTHERS_MAX = 500;
/** What a window wrote so long before its last edit it had looked at itself (`QUIET_MS` of sameplace.ts and more). */
const LEFT_MS = 60_000;
/** … and so many of its last versions are gone through at most. */
const LEFT_VERSIONS = 5_000;
/** … and so many of them back for one whose value is known. */
const LEFT_STEPS = 50;
/** A record older than this is about another writing: a new one never takes its place. */
const WRITING_AGE_MS = 10 * 60_000;

/**
 * The versions this device's edits wrote over (the common ancestors of a later concurrent edit, D-199) and the
 * clients it wrote as. Over the limits, the versions inside a series of this device's own edits go first (typing –
 * the one the series started from stays: an offline session's common version), then its other ones, then the oldest.
 */
export class Ancestors {
  private rows = new Map<string, AncestorRow>();
  private mine = new Set<string>();
  /** Clients of this device's windows whose last writing nobody looked at since (`LeftAt`). */
  private left = new Set<string>();
  /** Versions this device deleted itself. */
  private removed = new Set<string>();
  /** What `paragraphs.ts` keeps: `t<paragraph>` this device's last text of it, `s<…>` a paragraph whose text went, `u<…>` a text somebody may cut. */
  private extra = new Map<string, AncestorRow>();
  private chars = 0;
  /** The device's rows could not be read: who wrote what is not known (every replaced version counts). */
  unknown = false;

  constructor(private store?: AncestorStore) {}

  load(rows: readonly AncestorRow[]) {
    const old: string[] = [];
    for (const r of [...rows].sort((a, b) => a.t - b.t)) {
      // (Who wrote what is known for good: without it an edit made long offline would be nobody's.)
      if (r.id.startsWith('c')) {
        this.mine.add(r.id.slice(1));
        if (r.v === 0) this.left.add(r.id.slice(1));
      }
      else if (r.t < Date.now() - ANC_DAYS * 86_400_000) old.push(r.id);
      else if (r.id.startsWith('d')) this.removed.add(r.id.slice(1));
      else if (/^[nstuw]/.test(r.id)) this.extra.set(r.id, r);
      else if (!this.rows.has(r.id)) this.add(r);
    }
    if (old.length) this.store?.del(old);
    this.trim();
  }

  /**
   * After `load`, with the local copy there: `queued` = the clients of the edits waiting to be sent. A copy without
   * any row of a client is an earlier version's: this session cannot tell which versions are its own.
   */
  opened(copy: boolean, queued: Iterable<number>) {
    if (copy && !this.mine.size) this.unknown = true;
    this.wroteAs(0); // (no client: „the rows are kept here“)
    for (const c of queued) this.wroteAs(c);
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
    // The version an own edit started from (the other's one before it) is no part of a series.
    const start = new Set<string>();
    const before = new Map<string, string>();
    for (const [id, r] of this.rows) {
      const was = before.get(r.k ?? '');
      if (was !== undefined && !this.isMine(was) && this.isMine(id)) start.add(was);
      before.set(r.k ?? '', id);
    }
    for (const id of before.values()) if (!this.isMine(id)) start.add(id);
    for (const pass of ['typing', 'own', 'any'] as const) { // (a series is one edit, whoever wrote it)
      const last = new Map<string, number>();
      for (const [id, r] of this.rows) {
        if (!over()) break;
        const last0 = last.get(r.k ?? '');
        last.set(r.k ?? '', r.t);
        if (pass === 'own' && !this.isMine(id)) continue;
        if (pass === 'typing' && (last0 === undefined || r.t - last0 > SERIES_MS || start.has(id) || id.startsWith('p'))) continue;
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
    if (client) this.left.add(String(client));
    this.store?.put([{ id: `c${client}`, t: Date.now(), ...(client ? { v: 0 } : {}) }]);
  }
  notLooked(): string[] {
    return [...this.left];
  }
  /** What these clients wrote last is there, or told. */
  looked(clients: readonly string[]) {
    const now = clients.filter((c) => this.left.delete(c));
    if (now.length) this.store?.put(now.map((c) => ({ id: `c${c}`, t: Date.now(), v: 1 })));
  }
  deleted(id: string) {
    if (this.removed.has(id)) return;
    this.removed.add(id);
    this.store?.put([{ id: `d${id}`, t: Date.now() }]);
    if (this.removed.size <= ANC_MAX) return;
    const old = [...this.removed].slice(0, ANC_MAX / 10);
    for (const x of old) this.removed.delete(x);
    this.store?.del(old.map((x) => `d${x}`));
  }
  kept(prefix: string): [string, unknown][] {
    return [...this.extra].filter(([id]) => id.startsWith(prefix)).map(([id, r]) => [id, r.v]);
  }
  keptAt(id: string): unknown {
    return this.extra.get(id)?.v;
  }
  keepAt(id: string, v: unknown) {
    const r: AncestorRow = { id, v, t: Date.now() };
    this.extra.delete(id); // (the last written last)
    this.extra.set(id, r);
    this.store?.put([r]);
    if (this.extra.size <= ANC_MAX || this.extra.size - this.kept('u').length <= ANC_MAX) return;
    const old = [...this.extra.keys()].filter((x) => x.startsWith('t')).slice(0, ANC_MAX / 10);
    for (const x of old) this.extra.delete(x);
    this.store?.del(old);
  }
  dropAt(id: string) {
    if (this.extra.delete(id)) this.store?.del([id]);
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
  /** When a version was kept, about when the next one was written over it. */
  timeOf(id: string | null): number | undefined {
    return id === null ? undefined : this.rows.get(id)?.t;
  }
}

/** Items whose edit is told when a collaborator deleted them (parts and positions go with their whole). */
const TOLD = new Set(['beats', 'acts', 'lanes', 'bseq', 'notes', 'bible', 'blinks', 'bcat', 'sdays', 'strips', 'budget', 'shots', 'rnote', 'rref', 'rcite', 'wtask', 'wst', 'stash', 'sblk', 'tr', 'brn']);
/** Parts shown only in their whole: the collection of the whole and the part's field naming it. */
const WHOLE: Record<string, { col: string; field: string }> = { strips: { col: 'sdays', field: 'day' }, bseq: { col: 'acts', field: 'a' } };

/** A picture's field: a record says only that there was one. */
const IMAGE_FIELD = /(^|\.)images?(\[|$)/;

/** What a record says of an edit of the formatting only. */
const FORMAT = '(formátování)';
/** … of footnotes of a paragraph that came back with them. */
const NOTES = '(poznámka pod čarou)';

/** The fields an edit (`was` -> `now`) of an item changed; one it added counts too (a first comment, a picture). */
function editedFields(col: string, item: string, was: unknown, now: unknown): Candidate[] {
  // The footnotes of a copy of the script's text (an alternate, the stash) one by one (#631), its formatting as a whole.
  const notes = otherNotes(col, was, now).map((c): Candidate => ({ ...c, kept: c.other, other: c.kept }));
  if (otherFormat(col, was, now)) notes.push({ kind: 'value', place: { col, item, field: 'fm' }, kept: FORMAT, other: '' });
  const rest = (list: Candidate[]) => [...list.filter((c) => c.place.col !== 'footnote'), ...notes];
  if (!was || !now || typeof was !== 'object' || typeof now !== 'object' || Array.isArray(was) || Array.isArray(now)) return rest(overwrittenFields(col, item, now, was));
  const w: Record<string, unknown> = { ...was };
  for (const [k, v] of Object.entries(now)) {
    if (w[k] === undefined && typeof v !== 'string') w[k] = Array.isArray(v) ? [] : null;
    const had = w[k];
    if (!Array.isArray(v) || !Array.isArray(had)) continue;
    // A new element with a text (a comment, a reply): its text is what the edit adds.
    const ids = new Set(had.map((x) => (x as { id?: unknown } | null)?.id));
    const added = (v as { id?: unknown; text?: unknown }[]).filter((x) => typeof x?.id === 'string' && typeof x.text === 'string' && x.text && !ids.has(x.id));
    if (added.length) w[k] = [...had, ...added.map((x) => ({ ...x, text: '' }))];
  }
  return rest(overwrittenFields(col, item, now, w));
}

/** Values cleared (a setting, a scene's number, a card's type, a mark) while the other side changed them: told, not brought back. */
const CLEARED = new Set(['f', 'scenenums', 'btype', 'bmark']);
/** Where a breakdown mark is in the script: it goes there with its text, nobody's edit of the mark (#790). */
const MARK_PLACE = ['blockId', 'start', 'end', 'quote'];
/** All a breakdown mark has but its place. */
const placeless = (mark: unknown) => stableStringify(Object.fromEntries(Object.entries((parse(mark) as object | null | undefined) ?? {}).filter(([k]) => !MARK_PLACE.includes(k))));
/** The fields of a cleared value the other side changed (`was` = what both had). */
function clearedFields(where: Where, was: unknown, other: unknown): Candidate[] {
  const o = where.json && where.metaField === undefined ? parse(other) : undefined;
  const parts = !!o && typeof o === 'object' && !Array.isArray(o);
  const list = fieldsOf(where, where.json ? (parts ? '{}' : '""') : '', other);
  return was === undefined || !parts ? list : list.filter((c) => fieldOf(where, was, c.place.field) !== c.other);
}

/** Whether a part went to another whole (a strip to another day). */
const movedPart = (col: string, was: unknown, now: unknown): boolean => {
  const w = WHOLE[col];
  return !!w && (was as Record<string, unknown> | undefined)?.[w.field] !== (now as Record<string, unknown> | undefined)?.[w.field];
};
const itemOf = (w: Where): string | undefined => (w.json && w.metaField === undefined && TOLD.has(w.col) ? `${w.col}/${w.item}` : undefined);
/** A record read from the document – another device's word: undefined unless its place is one versions are compared at. */
const recordOf = (raw: unknown): (RecordLike & { place: Candidate['place'] }) | undefined => {
  const rec = parse(raw) as RecordLike | null | undefined;
  const p: Partial<Record<'col' | 'item' | 'field', unknown>> | null | undefined = rec && typeof rec === 'object' ? rec.place : undefined;
  if (!p || typeof p !== 'object' || typeof p.col !== 'string' || typeof p.item !== 'string' || typeof p.field !== 'string') return undefined;
  return p.col === 'blocks' || CHECKED.has(p.col) ? (rec as RecordLike & { place: Candidate['place'] }) : undefined;
};
/** The same of a footnote of a copy of the script's text (#631). */
const noteRecordOf = (raw: unknown): (RecordLike & { place: Candidate['place'] }) | undefined => {
  const rec = typeof raw === 'string' && raw.includes('"footnote"') ? (parse(raw) as RecordLike | null | undefined) : null;
  return rec?.place?.col === 'footnote' && typeof rec.place.item === 'string' && rec.place.field === 'text' ? (rec as RecordLike & { place: Candidate['place'] }) : undefined;
};
/** The field of a record as stored. */
const placeField = (rec: string): string => ((p) => (p ? fieldAt(p) : ''))((parse(rec) as RecordLike | undefined)?.place);
const placeKey = (w: Where) => `${w.col}/${w.note ?? w.item}/${w.metaField ?? w.field ?? ''}`;

/** A footnote of a copy of the script's text (an alternate, the stash) as a field of it: its record has a place of its own (#631). */
const NOTE = 'footnote:';
const fieldAt = (p: Candidate['place']): string => (p.col === 'footnote' ? `${NOTE}${p.item}` : p.field);
/** The value of a record's field in a version of an item, as the record writes it; undefined = the version has no such place. */
function fieldOf(where: Where, raw: unknown, field: string): string | undefined {
  if (raw === undefined) return undefined; // (not known – never taken for an empty one)
  if (!where.json) return fieldText(raw);
  let v = parse(raw);
  // (A footnote of a copy of the script's text, `fieldAt`.)
  if (field.startsWith(NOTE)) return noteTextIn(where.col, v, field.slice(NOTE.length));
  if (!field || where.metaField !== undefined || (where.col === 'f' && field === where.item)) return fieldText(v);
  // A setting's own list (`noteTags[<id>].name`): its value is the list itself.
  if (where.col === 'f' && (field.startsWith(`${where.item}[`) || field.startsWith(`${where.item}.`))) v = { [where.item]: v };
  for (const part of field.split('.')) {
    const m = /^([^[\]]*)\[([^\]]*)\]$/.exec(part);
    const o = v as Record<string, unknown> | undefined;
    v = o && typeof o === 'object' ? o[m ? m[1] : part] : undefined;
    if (m) v = Array.isArray(v) ? (v as { id?: unknown }[]).find((x) => x?.id === m[2]) : undefined;
    if (m && v === undefined) return undefined;
  }
  return fieldText(v);
}

/** The version `raw` with another text in a record's field (its formatting moved with it). */
function withText(where: Where, raw: unknown, field: string, text: string): unknown {
  if (!where.json) return text;
  if (where.metaField !== undefined || (where.col === 'f' && field === where.item)) return JSON.stringify(text);
  const from = parse(raw);
  const own = where.col === 'f' && (field.startsWith(`${where.item}[`) || field.startsWith(`${where.item}.`));
  let o: unknown = own ? { [where.item]: from } : from;
  const parts = field.split('.');
  for (const part of parts.slice(0, -1)) {
    const m = /^([^[\]]*)\[([^\]]*)\]$/.exec(part);
    const v: unknown = (o as Record<string, unknown> | undefined)?.[m ? m[1] : part];
    o = m ? (Array.isArray(v) ? (v as { id?: unknown }[]).find((x) => x?.id === m[2]) : undefined) : v;
  }
  const key = parts[parts.length - 1];
  if (!o || typeof o !== 'object' || key.includes('[')) return undefined;
  const at = o as Record<string, unknown>;
  const marks = key === 'heading' ? 'hfm' : key === 'text' ? 'fm' : '';
  if (marks && Array.isArray(at[marks]) && typeof at[key] === 'string') at[marks] = shiftMany(at[marks] as Span[], at[key], text);
  at[key] = text;
  return stableStringify(from);
}

/** Two versions of an item merged against the one both come from; the same field changed on both = `found`. */
function mergeVersions(where: Where, base: unknown, shown: unknown, other: unknown): { value: unknown; found: Candidate[] } | null {
  if (!where.json) {
    const [b, s, o] = [fieldText(base), fieldText(shown), fieldText(other)];
    if (s === o || o === b) return { value: shown, found: [] };
    if (s === b) return { value: other, found: [] };
    if (where.note !== undefined) {
      // A footnote's text (#791): an empty one says nothing; both together may be longer than it can be.
      if (!s || !o) return { value: s || o, found: [] };
      const m = b ? mergeTyped(b, s, o) : null;
      return m && m.text.length <= FOOTNOTE_MAX ? { value: m.text, found: m.other !== undefined ? fieldsOf(where, m.text, m.other) : [] } : { value: shown, found: fieldsOf(where, shown, other) };
    }
    // (A text of an element: changes at different places of it are both there, as in any other one.)
    // (One cleared and written anew has nothing in common with the other: never taken for a part of it.)
    const m = where.field === 'synopsis' && b ? mergeTyped(b, s, o) : null;
    if (m) return { value: m.text, found: m.other !== undefined ? fieldsOf(where, m.text, m.other) : [] };
    return { value: shown, found: fieldsOf(where, shown, other) };
  }
  const [b, s, o] = [base === undefined ? undefined : parse(base), parse(shown), parse(other)];
  if (s === undefined || o === undefined || (base !== undefined && b === undefined)) return null;
  const m = where.metaField !== undefined ? mergeItem('f', 'meta', where.metaField, b, s, o, true) : mergeItem(where.col, where.item, where.col === 'f' ? where.item : '', b, s, o, true);
  return { value: stableStringify(m.value), found: m.found };
}

/** Merges a local edit with a collaborator's not read yet (`ConcurrentHooks.merge`); `seen` undefined = new on both. */
function mergeConcurrent(col: string, key: string, seen: string | undefined, local: string, there: string, unmarked = true): { value: string; found: Candidate[] } | null {
  if (col === 'f' && F_SKIP.has(key)) return null;
  if (!CHECKED.has(col) && col !== 'meta') return null;
  const b = parse(seen);
  const l = parse(local);
  const r = parse(there);
  if ((seen !== undefined && b === undefined) || l === undefined || r === undefined) return null;
  // The metadata in the document: one item per field (`meta/<field>`) – a field of `f/meta` for the rules.
  const m = col === 'meta' ? mergeItem('f', 'meta', key, b, l, r, false, unmarked) : mergeItem(col, key, col === 'f' ? key : '', b, l, r, false, unmarked);
  // (Texts too long for a record: the other version stays in the text, as markers.)
  if (unmarked && m.found.some((c) => c.kind === 'value' && conflictRecord(c, '')[1].includes('"cut":true'))) return mergeConcurrent(col, key, seen, local, there, false);
  return { value: stableStringify(m.value), found: m.found };
}

/** What the next read does with the versions found (computed from the document as it is then). */
interface Settled {
  /** Records to write; `of` = the two versions a 'value' record is about (kept, other; a third item =
   * written without knowing their common version), `about` = the edit and
   * the deletion (`<version> <version> <item deleted>`) a 'deleted' one is about. */
  records: Map<string, { rec: string; of?: string[]; about?: string }>;
  /** Records of an earlier version of a series still arriving. */
  gone: Set<string>;
  writes: { map: Y.Map<unknown>; key: string; value: unknown; holds: string[]; item?: string; blind?: boolean; typing?: string; renew?: string }[];
  /** Records that came, not decided yet (the item does not have the right value so far). */
  again: Set<string>;
  /** Items to delete again: only a silent change (a position) was made to them when they were deleted. */
  deletes: { map: Y.Map<unknown>; key: string; over: string; item: string }[];
  /** The parts deleted together with an item that comes back (its version deleted). */
  parts: Set<string>;
  /** Parts whose whole is gone with no word yet of who deleted it. */
  later: Set<string>;
}

/** A conflict record as the document has it. */
interface RecordLike {
  kind?: unknown;
  place?: Candidate['place'];
  kept?: unknown;
  other?: unknown;
  at?: unknown;
}

/**
 * The value of a base: `value` undefined = the item is new on both sides; null = not known. `other` = the same with the
 * other side where two crossed merges met at one place.
 */
type Base = { value: unknown; other?: unknown } | null;
/** Steps of looking for a common version at most (crossed merges of several people); more = not known. */
const BASE_STEPS = 2_000;
/** Common versions remembered at most, and versions in the sets of what each holds. */
const BASES_MAX = 2_000;
const CLOSED_MAX = 400_000;

export interface WatchOptions {
  /** The place the user of this device is writing in right now and since when: their version stays there (#695). */
  writing?: () => { place: ConflictPlace; since: number } | undefined;
  /** Whether the writing a record is about is over (#782): a new one takes its place only with all of both its texts. */
  over?: (record: string) => boolean;
}

export interface Watch {
  ancestors: Ancestors;
  replaced(): string[];
  /** Whether both who wrote the two texts of a record wrote over this device's `text` there knowing it (#800). */
  knew(record: string, place: ConflictPlace, text: string): boolean;
  /** What this device's windows closed since wrote last, and their clients: is all of it there? (#809) `running`: clients of those still open. */
  left(running?: ReadonlySet<string>): { clients: string[]; at: LeftAt[] };
  looked(clients: readonly string[]): void;
  /**
   * Whether what is missing of the version `v` was taken out by an edit of somebody who had it before them – nothing
   * lost. `has` = whether a value of the place has it; in doubt false.
   */
  ordinary(place: ConflictPlace, v: string, has: (value: string) => boolean): boolean;
  /** The user decided about the records of a place: what was written there before is not looked at any more. */
  decided(place: ConflictPlace): void;
}

/** What one window wrote last at a place, edit by edit (#809). */
export interface LeftAt {
  place: ConflictPlace;
  /** What was there before it. */
  base: string;
  /** The version of each edit, what it was written over and what it made of it. */
  edits: { v: string; was: string; now: string }[];
  /** The open records there made since it began. */
  records: string[];
}

/**
 * Watches the document's transactions: keeps the versions this device's edits write over, and in those of `origins`
 * (the other devices' edits, the local copy loaded) looks for versions replaced concurrently. Sets the engine's hooks
 * (`SyncEngine.concurrent`). `store`: where the kept versions are stored on the device.
 */
export function watchOverwrites(engine: SyncEngine, origins: readonly unknown[], store?: AncestorStore, opts: WatchOptions = {}): ConcurrentHooks & Watch {
  const doc = engine.doc;
  const anc = new Ancestors(store);
  /** Paragraphs of the script deleted or moved over an edit (#577, D-200). */
  const paras = watchParagraphs(engine, anc, origins, { from: (id) => from(id), isCleared: (item, field, id) => isCleared({ col: 'blocks', item, field, json: false }, id), onlyMerge: (id) => onlyMerge(id), mergeNotes: () => mergeNotes() });
  /** By `placeKey`. */
  const pending = new Map<string, Replaced>();
  /**
   * Items edited over their deletion: the version deleted (raw) and the first one after it, by `<collection>/<item>`;
   * `near`: the version deleted is not known here, `was` is one before it.
   */
  const revived = new Map<string, { col: string; item: string; was: unknown; by: string; over: string; here: boolean; near?: boolean }>();
  /** Parts whose whole may be gone: by `<collection>/<item>`; `*<collection>/<item>` = every part of that whole. */
  const parts = new Set<string>();
  /** Breakdown marks that came, or were deleted by somebody: one deleted there and only moved here stays deleted (#782). */
  const tags = new Set<string>();

  // ---------------------------------------------------------------- what a version holds

  /** `mv` by the holding version; kept up to date by the observer (it runs before `afterTransaction`). */
  let holds: Map<string, string[]> | null = null;
  let without = new Map<string, string>();
  /**
   * The marks of `mv` by kind and `<collection>/<item>`: what the document itself does not say about a version. One key
   * per item and session (`<kind>:<item>|<client>`, written over; older ones of other sessions go with a new one):
   * - `g` = "<version> [<version>…]": the item deleted knowing that version (and own ones not merged with it yet),
   * - `b` = "<version> <version deleted>": written by the user over a deletion they knew (Zpět),
   * - `a` = "<version> <edits…>": written by a merge from these edits; "<version> p": a part put back with its item.
   */
  const MARKS = ['g', 'b', 'a'] as const;
  type Mark = (typeof MARKS)[number];
  /**
   * `n:<place>|<client>` = "<version>": a value written where it was cleared before – it holds nothing of the one
   * cleared (the same text typed again is an edit too). By the mark and by the version.
   */
  const renewedBy = new Map<string, string>();
  /**
   * `c:<place>|<client>` = "<version> [<version>…]": the last versions of a field of the script or a metadata field (a
   * setting) the user cleared, and all they held; of an item deleted once more by a merge. An item the user deleted has
   * `g`. Without them a version gone with nothing in its place was written over by one still to come (#748, #757).
   */
  const isField = (where: Where) => where.col === 'blocks' || (where.col === 'f' && (where.item !== 'meta' || where.metaField !== undefined));
  const isCleared = (where: Where, id: string): boolean => {
    const knows = (v: string) => v === id || closure([v]).set.has(id);
    if (TOLD.has(where.col) && marksOf('g', `${where.col}/${where.item}`).some((m) => m.v.some(knows))) return true;
    const prefix = `c:${placeKey(where)}|`;
    for (const client of doc.store.clients.keys()) {
      const raw: unknown = mv().get(prefix + client);
      if (typeof raw === 'string' && raw.length <= 1_000 && raw.split(' ').some((v) => VERSION.test(v) && knows(v))) return true;
    }
    return false;
  };
  const setCleared = (where: Where, id: string) => {
    const k = `c:${placeKey(where)}|${doc.clientID}`;
    mv().set(k, [id, ...(mv().get(k)?.split(' ') ?? [])].slice(0, 10).join(' '));
  };
  /** Whether a deletion there has its word (`c`, of an item `g`): a place of the script, a setting, an item. */
  const isTold = (where: Where) => isField(where) || TOLD.has(where.col);
  /** Versions gone since the document is open. */
  const away = new Set<string>();
  /** … still with no word of who deleted them (it may come later than the deletion): the text to come is waited for. */
  const isAway = (where: Where, id: string) => away.has(id) && isTold(where) && !isCleared(where, id);
  /** The same of what the document has now, also gone before it was opened. */
  const isAwaited = (where: Where) => {
    const it = doc.getMap(where.metaField !== undefined ? 'meta' : where.col)._map.get(where.metaField ?? where.item);
    return !!it?.deleted && isTold(where) && !isCleared(where, idKey(verId(it)));
  };
  /**
   * The version the project here has, by its place – where the document has another one since the last read, or none until
   * the text written over it comes: the project goes on showing it (`still`, #757).
   */
  const had = new Map<string, { id: string; where: Where; type: Y.AbstractType<unknown>; key: string }>();
  const waitsFor = (h: { where: Where; type: Y.AbstractType<unknown>; key: string }) => {
    const it = h.type._item?.deleted ? undefined : h.type._map.get(h.key);
    return !!it?.deleted && isAway(h.where, idKey(verId(it)));
  };
  /** Versions of fields that came and were never shown here; the fields they came to since the last read. */
  const unseen = new Set<string>();
  const came = new Map<string, { type: Y.AbstractType<unknown>; key: string }>();
  const renewed = new Set<string>();
  let marks: Record<Mark, Map<string, Set<string>>> = { g: new Map(), b: new Map(), a: new Map() };
  /** Versions merges wrote on this device in this session (their marks are written over). */
  const ownMerges = new Set<string>();
  /** A mark or a record came: records and merged items may have lost their reason. */
  let marked = false;
  const mv = () => doc.getMap<string>(MERGED_MAP);
  const addKey = (k: string) => {
    if (k.startsWith('n:')) {
      const old = renewedBy.get(k);
      if (old !== undefined) {
        renewed.delete(old);
        forget(old);
      }
      renewedBy.delete(k);
      const it = mv()._map.get(k);
      const v: unknown = mv().get(k);
      // (Only the version's own writer may say it.)
      const by = `${it?.id.client}`;
      if (typeof v !== 'string' || !VERSION.test(v) || !v.startsWith(`${by}:`) || !k.endsWith(`|${by}`)) return;
      renewedBy.set(k, v);
      renewed.add(v);
      forget(v);
      return;
    }
    const kind = MARKS.find((x) => k.startsWith(`${x}:`));
    if (kind) {
      const at = k.lastIndexOf('|');
      if (at < 0) return;
      const item = k.slice(2, at);
      const list = marks[kind].get(item) ?? new Set<string>();
      if (mv().has(k)) list.add(k);
      else list.delete(k);
      if (list.size) marks[kind].set(item, list);
      else marks[kind].delete(item);
      marked = true;
      return;
    }
    // `<version>!<version>`: brought back over a version whose content its writer did not know – not a part of it.
    const no = k.indexOf('!');
    if (no > 0 && VERSION.test(k.slice(0, no)) && VERSION.test(k.slice(no + 1))) {
      without.set(k.slice(0, no), k.slice(no + 1));
      forget(k.slice(0, no));
      return;
    }
    const at = k.indexOf('>');
    if (at <= 0 || !VERSION.test(k.slice(0, at)) || !VERSION.test(k.slice(at + 1))) return;
    const [v, h] = [k.slice(0, at), k.slice(at + 1)];
    // (Only the version's own writer may say it: an older app says it of a version whose text has nothing of it, #695.)
    if (!v.startsWith(`${mv()._map.get(k)?.id.client}:`)) return;
    const list = holds!.get(v);
    if (list?.includes(h)) return;
    if (list) list.push(h);
    else holds!.set(v, [h]);
    forget(v);
  };
  const readKeys = () => {
    if (holds) return;
    holds = new Map();
    without = new Map();
    marks = { g: new Map(), b: new Map(), a: new Map() };
    renewedBy.clear();
    renewed.clear();
    for (const k of mv().keys()) addKey(k);
  };
  mv().observe((e) => {
    if (holds) for (const k of e.keysChanged) addKey(k);
  });
  const merged = (id: string): readonly string[] => {
    readKeys();
    return holds!.get(id) ?? [];
  };
  /** Whether `id` is a version of the item in the document (a mark is another device's word: never taken as it is). */
  const isVersion = (item: string, id: string): boolean => {
    if (!VERSION.test(id)) return false;
    const [client, clock] = id.split(':').map(Number);
    if (!Number.isSafeInteger(client) || !Number.isSafeInteger(clock)) return false;
    const at = item.indexOf('/');
    if (!TOLD.has(item.slice(0, at))) return false;
    // (The map first: opened for the first time, it becomes the parent of its versions only then.)
    const map: unknown = doc.getMap(item.slice(0, at));
    const x = structAt(doc, Y.createID(client, clock));
    return !!x && x.parentSub === item.slice(at + 1) && x.parent === map;
  };
  /** The valid marks of an item: who wrote each (the document says so) and its versions. */
  const marksOf = (kind: Mark, item: string): { key: string; client: string; v: string[] }[] => {
    readKeys();
    const out: { key: string; client: string; v: string[] }[] = [];
    for (const key of marks[kind].get(item) ?? []) {
      const it = mv()._map.get(key);
      const raw: unknown = mv().get(key);
      const client = key.slice(key.lastIndexOf('|') + 1);
      if (!it || String(it.id.client) !== client || typeof raw !== 'string' || raw.length > 1_000) continue;
      const v = raw.split(' ');
      if (!isVersion(item, v[0])) continue;
      if (kind === 'g' ? !v.every((x) => isVersion(item, x)) : kind === 'b' ? v.length !== 2 || !isVersion(item, v[1]) : v.length < 2 || (v[1] !== 'p' && !v.slice(1).every((x) => isVersion(item, x)))) continue;
      out.push({ key, client, v });
    }
    return out;
  };
  const setMark = (kind: Mark, item: string, value: string) => {
    const own = `${kind}:${item}|${doc.clientID}`;
    const known = closure([value.split(' ')[0]]).set;
    for (const m of marksOf(kind, item)) if (m.key !== own && (kind === 'g' ? m.v : m.v.slice(0, 1)).every((x) => known.has(x))) mv().delete(m.key);
    if (value.length <= 1_000 && mv().get(own) !== value) mv().set(own, value);
  };
  /** Everything the deletions of an item knew. */
  const discarded = (item: string): ReadonlySet<string> => closure(marksOf('g', item).flatMap((m) => m.v)).set;
  /** Whether every deletion of the version `d` was taken back by the one who deleted it. */
  const takenBack = (item: string, d: string): boolean => {
    const by = marksOf('g', item).filter((m) => m.v[0] === d);
    return by.length > 0 && by.every((g) => marksOf('b', item).some((m) => m.client === g.client && m.v[1] === d));
  };
  /** Whether the version `id` comes from a deletion of (at least) `over` taken back, or knowingly written over. */
  const knewDeletion = (item: string, id: string, over: string): boolean => {
    const set = closure([id]).set;
    return marksOf('b', item).some((m) => set.has(m.v[0]) && closure([m.v[1]]).set.has(over));
  };
  /** Whether `id` has a deletion taken back that `over`, deleted by a merge only (no user deleted it), did not have. */
  const backSince = (item: string, id: string, over: string): boolean => {
    if (discarded(item).has(over)) return false;
    const [now, then] = [closure([id]).set, closure([over]).set];
    return marksOf('b', item).some((m) => now.has(m.v[0]) && !then.has(m.v[0]));
  };
  /** The user's edits a version is made of (itself, unless a merge wrote it). */
  const editsIn = (item: string, ids: readonly string[]): string[] => {
    const by = new Map(marksOf('a', item).map((m) => [m.v[0], m.v.slice(1).filter((x) => x !== 'p')]));
    return [...new Set(ids.flatMap((id) => by.get(id) ?? [id]))];
  };
  /** `by`: 'm' = a merge, '1' = the user's edit written over a version not read yet. */
  const hold = (version: string, held: Iterable<string>, by: 'm' | '1' = 'm') => {
    for (const h of held) if (h !== version && !merged(version).includes(h)) mv().set(`${version}>${h}`, by);
  };
  /** Whether a version is only a merge of others: whoever has those knows all it says. */
  const onlyMerge = (id: string): boolean => {
    const list = merged(id);
    return list.length > 0 && !list.some((h) => mv().get(`${id}>${h}`) !== 'm');
  };

  /** The versions a version was made from: the one written over, and those merged into it; null = not in the document. */
  const from = (id: string): string[] | null => {
    const [client, clock] = id.split(':').map(Number);
    const x = structAt(doc, Y.createID(client, clock));
    if (!x) return null;
    const o = clock > x.id.clock ? `${client}:${clock - 1}` : x.origin ? idKey(x.origin) : null;
    const more = merged(id);
    return o === null || without.get(id) === o || renewed.has(id) ? [...more] : [o, ...more];
  };
  /** The version a version was written over, whether it holds its content or not. */
  const writtenOver = (id: string): string | null => {
    const [client, clock] = id.split(':').map(Number);
    const x = structAt(doc, Y.createID(client, clock));
    return !x ? null : clock > x.id.clock ? `${client}:${clock - 1}` : x.origin ? idKey(x.origin) : null;
  };
  /**
   * What each version holds and the common versions found, kept while nothing about them changes (`forget`): a version
   * never changes, and with several people writing at once the same ones are asked for with every letter.
   */
  const closed = new Map<string, { set: Set<string>; whole: boolean }>();
  let closedSize = 0;
  /** Every version that was in one of those sets ever (most of them may have been dropped meanwhile). */
  const asked = new Set<string>();
  let dropped = false;
  const bases = new Map<string, NonNullable<Base>>();
  /** What the version `v` holds has changed. */
  const forget = (v: string) => {
    if (!asked.has(v)) return;
    // (Those of the sets dropped can't be told any more; the ones found from now on have their sets again.)
    if (dropped) bases.clear();
    dropped = false;
    const old = [...closed].filter(([, x]) => x.set.has(v)).map(([id, x]) => (closed.delete(id), (closedSize -= x.set.size), id));
    if (old.length) for (const pair of bases.keys()) if (pair.split(/[ |]/).some((id) => old.includes(id))) bases.delete(pair);
  };
  const closureOf = (id: string): { set: Set<string>; whole: boolean } => {
    const had = closed.get(id);
    if (had) return had;
    const set = new Set<string>();
    let whole = true;
    // (The nearest first: of a very long history the latest versions are what counts.)
    const left = [id];
    for (const x of left) {
      if (set.has(x)) continue;
      if (set.size > CHAIN_MAX) return { set, whole: false };
      const c = closed.get(x);
      if (c) for (const y of c.set) set.add(y);
      else {
        set.add(x);
        const f = from(x);
        if (f) left.push(...f);
        else whole = false;
      }
    }
    const out = { set, whole };
    // (Not one with a version that has not come yet.)
    if (whole) {
      if (closedSize > CLOSED_MAX) {
        closed.clear();
        closedSize = 0;
        dropped = true;
      }
      closed.set(id, out);
      closedSize += set.size;
      for (const x of set) asked.add(x);
    }
    return out;
  };
  /** Whether `id` was written over `over`, straight or by more steps (whether it holds its content or not). */
  const writtenAfter = (id: string, over: string): boolean => {
    let n = 0;
    for (let x: string | null = id; x && n < CHAIN_MAX; x = writtenOver(x), n++) if (x === over) return true;
    return false;
  };
  /** Everything the versions `ids` hold, themselves too (never changed by the caller); `whole` = followed to the item's first versions. */
  const closure = (ids: readonly string[]): { set: ReadonlySet<string>; whole: boolean } => {
    if (ids.length === 1) return closureOf(ids[0]);
    const all = ids.map(closureOf);
    return { set: new Set(all.flatMap((x) => [...x.set])), whole: all.every((x) => x.whole) };
  };

  /** Versions by their place among those of their key, the shown one first – the same order on every device. */
  const byPlace = (type: Y.AbstractType<unknown>, key: string, ids: Iterable<string>): string[] => {
    const left = new Set(ids);
    if (left.size < 2) return [...left];
    const by = new Map<number, number[]>();
    for (const id of left) {
      const [client, clock] = id.split(':').map(Number);
      const list = by.get(client);
      if (list) list.push(clock);
      else by.set(client, [clock]);
    }
    const out: string[] = [];
    for (let it = type._map.get(key) ?? null; it && left.size; it = it.left) {
      const { client, clock } = it.id;
      const here = (by.get(client) ?? []).filter((c) => c >= clock && c < clock + it!.length).sort((a, b) => b - a);
      for (const c of here) {
        out.push(`${client}:${c}`);
        left.delete(`${client}:${c}`);
      }
    }
    return [...out, ...[...left].sort()];
  };

  /** The last versions both `a` (more of them merged) and `b` hold, as one value. */
  const baseOf = (r: Pick<Replaced, 'type' | 'key' | 'where'>, a: readonly string[], b: string, known = new Map<string, Base>()): Base => {
    // (Each pair once: with three people writing the same ones are met over and over.)
    const pair = `${a.join(' ')}|${b}`;
    const had = bases.get(pair) ?? known.get(pair);
    if (had !== undefined) return had;
    if (known.size > BASE_STEPS) return null;
    known.set(pair, null);
    const out = findBase(r, a, b, known);
    known.set(pair, out);
    if (out && closure([...a, b]).whole) {
      // (The later ones stay: without them the way back may lead to versions whose value is not kept any more.)
      if (bases.size > BASES_MAX) for (const x of [...bases.keys()].slice(0, BASES_MAX / 2)) bases.delete(x);
      bases.set(pair, out);
    }
    return out;
  };
  const findBase = (r: Pick<Replaced, 'type' | 'key' | 'where'>, a: readonly string[], b: string, known: Map<string, Base>): Base => {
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
    if (!hits.size) {
      if (!whole) return null;
      // (A footnote converted from an old document: the text it had then, #791.)
      if (r.where.note !== undefined) return { value: convertedText(doc, r.where.note) };
      // A metadata field made of the old one value on both sides (#419): what it was there.
      const old = r.where.metaField !== undefined && ![...A.set, ...seen].some((x) => renewed.has(x)) ? doc.getMap('f')._map.get('meta') : undefined;
      const v = old && (parse(old.deleted ? anc.get(idKey(verId(old))) : valueOf(old)) as Record<string, unknown> | undefined)?.[r.where.metaField!];
      return { value: v === undefined ? undefined : stableStringify(v) };
    }
    // One held by another of them is no last one.
    if (hits.size > 1) for (const h of [...hits]) if ([...hits].some((x) => x !== h && closureOf(x).set.has(h))) hits.delete(h);
    const [first, ...rest] = byPlace(r.type, r.key, hits);
    let value = anc.get(first);
    if (value === undefined) return null;
    // Crossed merges: their bases merged as the devices merged them.
    let other: unknown;
    const got = [first];
    for (const h of rest) {
      const v = anc.get(h);
      const base = baseOf(r, got, h, known);
      const m = v === undefined || !base ? null : mergeVersions(r.where, base.value, value, v);
      if (!m) return null;
      if (m.found.length) other = mergeVersions(r.where, base!.value, v, value)?.value;
      else if (other !== undefined) other = mergeVersions(r.where, base!.value, other, v)?.value;
      value = m.value;
      got.push(h);
    }
    return other === undefined ? { value } : { value, other };
  };

  // ---------------------------------------------------------------- records

  /** The versions a 'value' record is about (kept, other, '?' = their common one not known), [] = not known. */
  const versionsOf = (id: string): string[] => {
    const raw: unknown = mv().get(`r:${id}`);
    const v = typeof raw === 'string' && raw.length <= 100 ? raw.split(' ') : [];
    return (v.length === 2 || (v.length === 3 && v[2] === '?')) && VERSION.test(v[0]) && VERSION.test(v[1]) ? v : [];
  };
  /**
   * A record's id. One withdrawn automatically (a part of a series) makes no later conflict of the same values silent,
   * nor does one resolved or deleted: `of` = the versions now – written by someone who had seen that conflict.
   */
  const recordId = (id: string, of?: readonly string[]): string => {
    /** Whether the writer of the version `v` had seen all of `ids` (also what it does not hold). */
    const saw = (v: string, ids: readonly string[]): boolean => {
      const set = new Set([v]);
      for (const x of set) {
        if (set.size > CHAIN_MAX) break;
        for (const y of [writtenOver(x), ...merged(x)]) if (y) set.add(y);
      }
      return ids.every((x) => set.has(x));
    };
    const later = (): boolean => {
      const [kv, ov] = versionsOf(id);
      return !!kv && !!of && !(of[0] === kv && of[1] === ov) && of.slice(0, 2).some((v) => saw(v, [kv, ov]));
    };
    for (let n = 0; n < 50; n++) {
      const gone = doc.getMap('cgone').has(id);
      if (!(gone && mv().has(`x:${id}`)) && !((gone || doc.getMap('cres').has(id)) && later())) break;
      id = conflictId([id, 'again']);
    }
    return id;
  };
  /** The version that brought a field's value (one that only took it over from another says nothing about it). */
  const originOf = (where: Where, id: string, field: string, value?: unknown, text?: string): string => {
    let v = text ?? fieldOf(where, value ?? anc.get(id), field);
    for (let n = 0; v !== undefined && n < CHAIN_MAX; n++) {
      const p = from(id)?.find((x) => fieldOf(where, anc.get(x), field) === v);
      if (!p) break;
      id = p;
      v = fieldOf(where, anc.get(id), field);
    }
    return id;
  };
  const versionId = (map: Y.Map<unknown>, key: string): string | null => {
    const it = map._map.get(key);
    return it ? idKey(verId(it)) : null;
  };
  /** An edited text of a footnote that is in the script now with that very text (its paragraph or alternate is back there, #631): nothing to tell or bring back. */
  const stands = (c: Candidate): boolean => c.place.col === 'footnote' && placedNotes(doc).has(c.place.item) && noteTextNow(doc, c.place.item) === c.kept;
  /** The records of an edit of a deleted item (`by` = the version that brought it back: the same on every device). */
  const toldEdits = (col: string, item: string, was: unknown, now: unknown, by: string, at: string) => {
    const out = new Map<string, string>();
    const list = editedFields(col, item, was, now).filter((c) => !stands(c));
    // (A footnote stands in the paragraph the edit brings back: its text is told only when that one does not come back, #631.)
    const comes = !(col === 'sblk' && blockIds().has(item));
    const rest = list.filter((c) => !comes || c.place.col !== 'footnote');
    if (rest.length < list.length) rest.push({ kind: 'value', place: { col, item, field: 'fm' }, kept: NOTES, other: '' });
    // (The formatting is told only when there is nothing else to say.)
    for (const c of rest.length > 1 ? rest.filter((x) => x.kept !== FORMAT) : rest) {
      const { id, state: _s, ...rec } = deletedRecord(c.place, c.place.col === 'footnote' ? { id: c.place.item, text: c.kept } : was, IMAGE_FIELD.test(c.place.field) ? '(obrázek)' : c.kept, by, at);
      out.set(id, stableStringify(rec));
    }
    return out;
  };

  // ---------------------------------------------------------------- one writing at one place (#695, D-248)

  /** Records withdrawn by an edit of this device since the last `replaced()`: the project here still has them. */
  let replaced: string[] = [];
  /** Written in this session – what another window of the same person wrote is not in the text here. */
  const isOwn = (id: string) => id.startsWith(`${doc.clientID}:`);
  const mapOf = (where: Where): Y.Map<unknown> | undefined =>
    where.note !== undefined ? doc.getMap<unknown>(NOTE_TEXTS) : where.json ? doc.getMap<unknown>(where.metaField !== undefined ? 'meta' : where.col) : engine.blocks.toArray().find((m) => m instanceof Y.Map && m.get('id') === where.item);
  const keyOf = (where: Where) => where.note ?? where.metaField ?? where.field ?? where.item;
  /** The value of a version: kept, or still in the document. */
  const rawAt = (id: string): unknown => {
    const v = anc.get(id);
    if (v !== undefined) return v;
    const [client, clock] = id.split(':').map(Number);
    const x = structAt(doc, Y.createID(client, clock));
    return x ? valueOf(x) : undefined;
  };
  /** Where the text of a footnote is that the version `v` is of; undefined = of a copy of the script's text (#631). */
  const noteOf = (v: string): Where | undefined => {
    const [client, clock] = v.split(':').map(Number);
    const map: unknown = doc.getMap(NOTE_TEXTS);
    const x = structAt(doc, Y.createID(client, clock));
    return (x && x.parent === map && x.parentSub !== null && noteAt(x.parentSub)) || undefined;
  };
  const whereOf = (p: Candidate['place']): Where =>
    p.col === 'footnote' ? noteAt(liveKey(doc, p.item))! : p.col === 'blocks' ? { col: 'blocks', item: p.item, json: false, field: p.field } : p.col === 'f' && p.item === 'meta' ? { col: 'f', item: 'meta', metaField: p.field, json: true } : { col: p.col, item: p.item, json: true };
  /** One side of a record: its text and the version that has it. */
  interface Side {
    text: string;
    v: string;
  }
  type Sides = readonly [kept: Side, other: Side];
  const sidesOf = (where: Where, field: string, of: readonly string[], kept: unknown, other: unknown): Sides | null => {
    const side = (v: string, text: unknown): Side | null => {
      // (The version's own text: a record of a long one has only a part of it.)
      const own = fieldOf(where, rawAt(v), field);
      const t = own !== undefined && (typeof text !== 'string' || own.length > CONFLICT_LIMITS.value) ? own : text;
      return typeof t === 'string' ? { text: t, v } : null;
    };
    const [k, o] = [side(of[0], kept), side(of[1], other)];
    return k && o ? [k, o] : null;
  };
  /** Whether `set` (what a version holds) has a merge the version `v` has not: another side's text may have come with it. */
  const mergedSince = (where: Where, set: ReadonlySet<string>, v: string): boolean => {
    const made = new Set(marksOf('a', `${where.col}/${where.item}`).map((m) => m.v[0]));
    const before = closureOf(v).set;
    return [...set].some((x) => !before.has(x) && (ownMerges.has(x) || made.has(x) || merged(x).length > 0));
  };
  /** Whether `b` has all letters of `a`, but a word of it in pieces, and a merge may have put another's text between them (#800). */
  const parted = (where: Where, a: Side, b: Side): boolean => writtenOn(a.text, b.text) === 'whole' && !allIn(a.text, b.text) && mergedSince(where, closureOf(b.v).set, a.v);
  /**
   * Whether `now` are later forms of the two versions `was`, in either order: each side the same, or written on by the
   * one who wrote it. Anything else (a third person, a text rewritten, one edited into the other) is in doubt: false.
   * `word`: also with the one word rewritten that is being typed.
   */
  const sameWriting = (where: Where, field: string, was: Sides, now: Sides, word: boolean): boolean => {
    const known = closure([now[0].v, now[1].v]).set;
    if (!was.every((x) => known.has(x.v))) return false;
    const common = (a: string, b: string) => ((d) => d.p + b.length - d.newEnd)(textDiff(a, b));
    const goesOn = (a: Side, b: Side, rest: Side): boolean => {
      if (a.text === b.text) return true;
      // (A version that has another text there says nothing about who wrote this one.)
      const known = [a, b].map((x) => fieldOf(where, rawAt(x.v), field));
      if (known.some((t, i) => t !== undefined && t !== [a, b][i].text)) return false;
      // (… and never an earlier one: another device would withdraw this record for that one.)
      const [from, to] = [a, b].map((x) => originIn(where, field, x));
      if (from[0] !== to[0] || Number(to[1]) < Number(from[1]) || parted(where, a, b)) return false;
      const how = writtenOn(a.text, b.text);
      return how === 'whole' || (word && how === 'word' && known.every((t) => t !== undefined) && writtenOn(rest.text, b.text) !== 'whole' && common(a.text, b.text) >= common(rest.text, b.text));
    };
    const [k, o] = was;
    return (goesOn(k, now[0], o) && goesOn(o, now[1], k)) || (goesOn(k, now[1], o) && goesOn(o, now[0], k));
  };
  /** The two versions of a record in the order of its texts (two devices may have told it each the other way round). */
  const versionsIn = (where: Where, field: string, id: string, rec: { kept?: unknown; other?: unknown }): string[] => {
    const v = versionsOf(id);
    if (v.length < 2) return v;
    const [k, o] = v.slice(0, 2).map((x) => fieldOf(where, rawAt(x), field));
    return k !== rec.kept && o !== rec.other && ((k !== undefined && k === rec.other) || (o !== undefined && o === rec.kept)) ? [v[1], v[0], ...v.slice(2)] : v;
  };
  const originIn = (where: Where, field: string, x: Side) => originOf(where, x.v, field, rawAt(x.v), x.text).split(':');
  /** Whether both texts are one session's, one of them written on from the other (the versions may be another device's). */
  const ownForm = (where: Where, field: string, a: Side, b: Side): boolean => {
    return originIn(where, field, a)[0] === originIn(where, field, b)[0] && (writtenOn(a.text, b.text) !== null || writtenOn(b.text, a.text) !== null) && !parted(where, a, b) && !parted(where, b, a);
  };
  /** … and `kept` is the later one: nothing of `other` is missing in it. */
  const laterForm = (where: Where, field: string, kept: Side, other: Side): boolean =>
    ownForm(where, field, kept, other) && Number(originIn(where, field, kept)[1]) >= Number(originIn(where, field, other)[1]);
  interface Told {
    c: Candidate;
    of: readonly string[];
  }
  /**
   * A new record `id` among the open ones of its place (the document's but for `gone`, and `batch` = others being
   * written now): `skip` = one of them tells it already, `gone` = those it takes the place of. A record is only ever
   * withdrawn for one that has both its versions, and of two with the very same ones each device picks the same – two
   * devices at once never withdraw each other's last one.
   */
  const among = (n: Told, id: string, batch: ReadonlyMap<string, Told>, gone?: ReadonlySet<string>): { skip: boolean; gone: string[] } => {
    const p = n.c.place;
    const out = { skip: false, gone: [] as string[] };
    if (n.c.kind !== 'value' || n.of.length !== 2 || n.of[0] === n.of[1]) return out;
    const where = p.col === 'footnote' ? noteOf(n.of[0]) : whereOf(p);
    if (!where) return out;
    const now = sidesOf(where, p.field, n.of, n.c.kept, n.c.other);
    if (!now) return out;
    const check = (x: string, was: Sides | null, old = false) => {
      if (!was || out.skip) return;
      const typing = !opts.over?.(x); // (another word there now is an edit of its own, #782)
      const texts = (y: Sides) => JSON.stringify([y[0].text, y[1].text].sort());
      if (texts(was) === texts(now) ? !doc.getMap('conflicts').has(id) || x < id : !old && sameWriting(where, p.field, now, was, typing)) out.skip = true;
      else if (!old && sameWriting(where, p.field, was, now, typing)) out.gone.push(x);
    };
    for (const [x, raw] of mergeRecords(doc)) {
      if (x === id || gone?.has(x) || typeof raw !== 'string' || !raw.includes(JSON.stringify(p.item)) || doc.getMap('cgone').has(x) || doc.getMap('cres').has(x)) continue;
      const rec = p.col === 'footnote' ? noteRecordOf(raw) : recordOf(raw);
      if (rec?.kind !== 'value' || !samePlace(rec.place, p)) continue;
      const old = !(Math.abs(Date.now() - Date.parse(String(rec.at))) < WRITING_AGE_MS); // (another writing, days ago)
      const v = versionsIn(where, p.field, x, rec);
      check(x, v.length === 2 ? sidesOf(where, p.field, v, rec.kept, rec.other) : null, old);
    }
    for (const [x, o] of batch) if (x !== id && o.of.length === 2 && samePlace(o.c.place, p)) check(x, sidesOf(where, p.field, o.of, o.c.kept, o.c.other));
    if (out.skip) out.gone = [];
    return out;
  };
  const withdraw = (ids: Iterable<string>) => {
    for (const id of ids) {
      doc.getMap('conflicts').delete(id);
      doc.getMap<string>('cgone').set(id, '{}');
      mv().set(`x:${id}`, '1');
      if (mv().has(`t:${id}`)) mv().delete(`t:${id}`);
    }
  };
  /**
   * The user's writing in one place (`WatchOptions.writing`): its last version here (`v`) and text (`own`). `other`:
   * where the ordinary merge found the same place changed on both sides, the user's text stays there and the
   * collaborator's is in a record – for each text of the user's since, the same text with the collaborator's there.
   */
  interface Burst {
    place: ConflictPlace;
    since: number;
    own: string;
    v: string;
    /** How many times it went back over the collaborator's with nothing written on either side. */
    back: number;
    other: Map<string, string>;
  }
  let burst: Burst | null = null;
  const inWhere = (where: Where, p: ConflictPlace) => samePlace(p, { col: where.col, item: where.item, field: where.metaField ?? where.field ?? p.field });
  const burstAt = (where: Where): Burst | null => {
    const w = opts.writing?.();
    return w && burst && burst.since === w.since && samePlace(burst.place, w.place) && inWhere(where, w.place) ? burst : null;
  };
  const setOther = (b: Burst, text: string, other: string) => {
    b.other.delete(text);
    if (text !== other) b.other.set(text, other);
    if (b.other.size > OTHERS_MAX) for (const k of [...b.other.keys()].slice(0, OTHERS_MAX / 10)) b.other.delete(k);
  };
  /** The text `was` became `now` without a new conflict: what `now` is with the collaborator's side. */
  const goesOn = (b: Burst, was: string | undefined, now: string | undefined) => {
    const other = was === undefined ? undefined : b.other.get(was);
    if (other !== undefined && now !== undefined && now !== was) setOther(b, now, mergeTyped(was!, other, now).text);
  };
  /** This device wrote `now` (its version `v`, '' = not written yet) over `was`. */
  const typed = (where: Where, was: unknown, now: unknown, v: string) => {
    const w = opts.writing?.();
    if (!w || !inWhere(where, w.place)) return;
    const [before, own] = [fieldOf(where, was, w.place.field), fieldOf(where, now, w.place.field)];
    let b = burstAt(where);
    if (own === undefined || (!b && (before === undefined || before === own))) {
      burst = null;
      return;
    }
    if (!b) b = burst = { place: w.place, since: w.since, own, v, back: 0, other: new Map() };
    else if (b.own !== own) b.back = 0;
    goesOn(b, before, own);
    [b.own, b.v] = [own, v];
  };
  /**
   * The user's version `mine` merged with the collaborator's `theirs` against their last common one, as any two
   * versions. Only where the same place was changed on both sides before (`Burst.other`) the common version has the
   * user's text or the collaborator's: theirs is compared with the one it is nearer to – the one shown to them
   * (`putBack`: their device put their text back over the user's; else they saw the user's and it is an ordinary edit).
   */
  const meet = (where: Where, b: Burst | null, base: NonNullable<Base>, mine: unknown, theirs: unknown, putBack: boolean, merge: (base: unknown, mine: unknown, theirs: unknown) => { value: unknown; found: Candidate[] } | null) => {
    if (!b) return merge(base.value, mine, theirs);
    const f = b.place.field;
    const text = (v: unknown) => fieldOf(where, v, f);
    const [was, own, there] = [text(base.value), text(mine), text(theirs)];
    let from = base.value;
    if ((putBack || base.other !== undefined) && was !== undefined && there !== undefined && was !== there) {
      let [least, near] = [lettersApart(was, there), was];
      const crossed = base.other === undefined ? undefined : text(base.other);
      for (const x of [b.other.get(was), crossed, crossed === undefined ? undefined : b.other.get(crossed)]) {
        if (x === undefined || x === was) continue;
        const n = lettersApart(x, there);
        if (n <= least) [least, near] = [n, x];
      }
      if (near !== was) from = withText(where, base.value, f, near) ?? base.value;
      // (Neither of them wrote since: only the two devices, each putting its user's text back.)
      if (near === there && was === own) b.back++;
    }
    const m = merge(from, mine, theirs);
    const now = m ? text(m.value) : undefined;
    if (!m || now === undefined) return m;
    if (from !== base.value || m.found.some((c) => samePlace(c.place, b.place))) {
      const other = text(merge(base.value, theirs, mine)?.value);
      if (other !== undefined) setOther(b, now, other);
    } else goesOn(b, own, now);
    return m;
  };

  /** Whether a merge (or an edit written over a version not read) is among what the version `id` has and `known` has not. */
  const putBack = (id: string, known: ReadonlySet<string>): boolean => [...closureOf(id).set].some((v) => !known.has(v) && merged(v).length > 0);
  /**
   * Two versions whose common ones met at one place already (`Base.other`): each device merged those in its own order,
   * so either side may be the one that „changed“ it since. What was really written on wins (`X`, `Y`: the versions of
   * the two); else every device takes the same one of the two, whichever it has shown – several of them would go on for
   * ever, each writing its own again.
   */
  const crossed = (where: Where, base: NonNullable<Base>, x: unknown, y: unknown, X: ReadonlySet<string>, Y: ReadonlySet<string>, merge = (b: unknown, l: unknown, r: unknown) => mergeVersions(where, b, l, r)) => {
    const news = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((v) => !b.has(v) && !onlyMerge(v));
    const [xNew, yNew] = [news(X, Y), news(Y, X)];
    if (xNew !== yNew) return { value: xNew ? x : y, found: [] as Candidate[] };
    const [m, n] = [base.value, base.other].map((z) => merge(z, x, y));
    if (!m || !n || (m.found.length && n.found.length)) return m;
    // (Both written on: one of the two ways is a conflict – told rather than guessed.)
    if (m.found.length || n.found.length) return m.found.length > 0 === xNew ? m : n;
    // (Both written on: the one of the two they had before them.)
    const far = (z: unknown) => lettersApart(fieldText(z), fieldText(x)) + lettersApart(fieldText(z), fieldText(y));
    const by = xNew ? far(base.value) - far(base.other) : 0;
    return (by || (fieldText(m.value) < fieldText(n.value) ? -1 : 1)) < 0 ? m : n;
  };

  /** Items with a record in the document (kept until the records change). */
  let places: Set<string> | null = null;
  /** Records that came from other devices: one written without knowing the common version may be no conflict. */
  const arrived = new Set<string>();
  doc.getMap('conflicts').observe((e, tr) => {
    if ([...e.keysChanged].every((id) => isBesides(String(id)))) return;
    places = null;
    // (Not the first load of the document: those were seen before.)
    if (!tr.local && [...tr.beforeState.values()].some((n) => n > 0)) for (const id of e.keysChanged) if (!isBesides(id)) arrived.add(id);
    if (!tr.local) marked = true;
  });
  const recorded = (): Set<string> => {
    if (!places) {
      places = new Set();
      for (const [, raw] of mergeRecords(doc)) {
        const p = (recordOf(raw) ?? noteRecordOf(raw))?.place;
        if (p) places.add(`${p.col}/${p.item}`);
      }
    }
    return places;
  };

  // ---------------------------------------------------------------- on the next read

  /**
   * What a version of a breakdown mark goes on from (#782): `back` = a deletion taken back that nobody deleted again,
   * else `gone` = the version somebody deleted, if any; `path` = the versions on the way there.
   */
  const goesOnFrom = (where: Where, id: string): { back: boolean; gone: string | null; path: string[] } => {
    const path: string[] = [];
    // (Whatever the way to it: a merge may have been written over a move that was deleted for that very deletion.)
    const all = closure([id]).set;
    if ([...renewedBy].some(([k, x]) => k.startsWith(`n:${placeKey(where)}|`) && all.has(x) && !onlyMerge(x) && !isCleared(where, x))) return { back: true, gone: null, path };
    let v: string | null = id;
    let by = false;
    for (let n = 0; v && !isCleared(where, v) && n < CHAIN_MAX; n++) {
      // (Taken back by a merge: as the one it took over.)
      const back: boolean = renewed.has(v) || (by && onlyMerge(v));
      if (back && !onlyMerge(v)) return { back, gone: null, path };
      v = back ? merged(v)[0] : writtenOver(v);
      by = back;
      if (v) path.push(v);
    }
    return { back: false, gone: v && v !== id && isCleared(where, v) ? v : null, path };
  };
  /** The version of a breakdown mark deleted by somebody that `id` (`value`) only moved to another place; null = none (#782). */
  const onlyMoved = (where: Where, id: string, value: unknown): string | null => {
    const { gone, path } = goesOnFrom(where, id);
    // (Edited on the way, even if it was put back since: no mere move.)
    return gone && rawAt(gone) !== undefined && path.every((x) => rawAt(x) === undefined || placeless(rawAt(x)) === placeless(value)) ? gone : null;
  };

  const settle = (): Settled => {
    const out: Settled = { records: new Map(), gone: new Set(), writes: [], deletes: [], parts: new Set(), later: new Set(), again: new Set() };
    const at = new Date().toISOString();
    const recs = doc.getMap<string>('conflicts');
    const goneMap = doc.getMap<string>('cgone');
    const resolved = doc.getMap<string>('cres');
    /** The records in the document by their item. */
    let index: Map<string, [string, RecordLike][]> | null = null;
    const recordsAt = (col: string, item: string): [string, RecordLike][] => {
      if (!index) {
        index = new Map();
        for (const [id, raw] of mergeRecords(doc)) {
          const rec = recordOf(raw);
          const k = `${rec?.place.col}/${rec?.place.item}`;
          if (rec) index.set(k, [...(index.get(k) ?? []), [id, rec]]);
        }
      }
      return index.get(`${col}/${item}`) ?? [];
    };
    /** Those of the footnotes of copies of the script's text: whose they are, their versions say. */
    let ofNotes: [string, RecordLike][] | null = null;
    const noteRecords = (): [string, RecordLike][] =>
      (ofNotes ??= mergeRecords(doc).flatMap(([id, raw]): [string, RecordLike][] => {
        const rec = noteRecordOf(raw);
        return rec ? [[id, rec]] : [];
      }));
    /** Whether the edit `origin` of the field is told as one of a deleted item already. */
    const toldAs = (col: string, item: string, field: string, origin: string): boolean =>
      (field.startsWith(NOTE) ? noteRecords() : recordsAt(col, item)).some(([x, had]) => had.kind === 'deleted' && !!had.place && fieldAt(had.place) === field && !out.gone.has(x) && aboutOf(x, `${col}/${item}`)[0] === origin);
    const wholeOf = (col: string, v: unknown): boolean => {
      const w = WHOLE[col];
      const id = w && (v as Record<string, unknown> | undefined)?.[w.field];
      return !w || (typeof id === 'string' && (doc.getMap(w.col).has(id) || isAwaited({ col: w.col, item: id, json: true })));
    };
    /** The edit and the deletion a 'deleted' record is about ([] = not known, or not of the item). */
    const aboutOf = (id: string, item: string): string[] => {
      const about: unknown = mv().get(`t:${id}`);
      const [e, d] = typeof about === 'string' && about.length < 1_000 ? about.split(' ') : [];
      return e && d && isVersion(item, e) && VERSION.test(d) ? [e, d] : [];
    };
    /** Whether a part was changed here since the last version its whole's deletion knew (else it goes with the whole). */
    const editedPart = (col: string, item: string, tip: string, raw: unknown): boolean => {
      const known = discarded(`${col}/${item}`);
      const back = new Set(marksOf('a', `${col}/${item}`).filter((m) => m.v[1] === 'p').map((m) => m.v[0]));
      let [id, value] = [tip, raw];
      for (let n = 0; n < CHAIN_MAX; n++) {
        if (known.has(id) || back.has(id)) return false;
        const o = from(id)?.[0];
        const was = o === undefined ? undefined : anc.get(o);
        if (o === undefined || was === undefined) return true;
        if (editedFields(col, item, parse(was), parse(value)).length || movedPart(col, parse(was), parse(value))) return true;
        [id, value] = [o, was];
      }
      return true;
    };
    /** Whether a record of an edit of a deleted item has lost its reason (in doubt: no). */
    const reasonGone = (rec: RecordLike | undefined, about: string): boolean => {
      const p = rec?.place;
      const m = /^(\S+) (\S+) (.+)$/s.exec(about);
      if (rec?.kind !== 'deleted' || !p || !m) return false;
      const [, e0, d, whole] = m;
      const item = `${p.col}/${p.item}`;
      // (In the script again: taken out of the stash without the edit, whoever did it.)
      if (p.col === 'sblk' && blockIds().has(p.item)) return false;
      if (!isVersion(item, e0)) return false;
      // (Told by a device that knew only the merge it came in: the edit itself.)
      const e = originOf({ col: p.col, item: p.item, json: true }, e0, p.field, undefined, typeof rec.other === 'string' ? rec.other : undefined);
      // Its own device deleted the item afterwards (and did not take that back).
      if (marksOf('g', item).some((g) => g.client === e.slice(0, e.indexOf(':')) && !takenBack(item, g.v[0]) && closure(g.v).set.has(e))) return true;
      // The deletion taken back, the edit in the item shown.
      const now = doc.getMap<unknown>(p.col).get(p.item);
      return isVersion(whole, d) && takenBack(whole, d) && now !== undefined && wholeOf(p.col, parse(now)) && rec.other !== undefined && (rec.other === FORMAT || rec.other === NOTES || fieldOf({ col: p.col, item: p.item, json: true }, now, p.field) === rec.other);
    };
    /** A part merged into a whole that is gone stays in the one of `other` that is there. */
    const inWhole = (where: Where, m: { value: unknown; found: Candidate[] } | null, ...sides: unknown[]) => {
      const w = where.json ? WHOLE[where.col] : undefined;
      const v = m && parse(m.value);
      if (!w || !m || !v || wholeOf(where.col, v)) return m;
      const there = sides.map(parse).find((x) => x && wholeOf(where.col, x)) as Record<string, unknown> | undefined;
      return there ? { ...m, value: stableStringify({ ...(v as object), [w.field]: there[w.field] }) } : m;
    };
    /** A record withdrawn, the item there for another edit made without knowing the deletion: that one told instead. */
    const tellRest = (rec: RecordLike, about: string) => {
      const p = rec.place!;
      const item = `${p.col}/${p.item}`;
      const [e, d] = about.split(' ');
      const map = doc.getMap<unknown>(p.col);
      const tip = map.has(p.item) ? versionId(map, p.item) : null;
      if (!tip || !isVersion(item, d) || takenBack(item, d)) return;
      const where: Where = { col: p.col, item: p.item, json: true };
      const known = discarded(item);
      const w = out.writes.find((x) => x.map === map && x.key === p.item);
      for (const x of editsIn(item, [tip, ...(w?.holds ?? [])])) {
        if (known.has(x) || marksOf('b', item).some((m) => m.v[0] === x)) continue;
        // (Written after the item came back was seen: an ordinary edit.)
        const held = closure([x]).set;
        if ((held.has(e) && x.split(':')[0] !== e.split(':')[0]) || [...held].some((z) => merged(z).length > 0 && writtenOver(z) === d)) continue;
        const value = x === tip ? map.get(p.item) : anc.get(x);
        const was = parse(baseOf({ type: map as unknown as Y.AbstractType<unknown>, key: p.item, where }, [d], x)?.value);
        const now = parse(value);
        if (was === undefined || now === undefined) continue;
        for (const [id, next] of toldEdits(p.col, p.item, was, now, x, at)) {
          const field = placeField(next);
          const origin = originOf(where, x, field, value);
          if (toldAs(p.col, p.item, field, origin)) continue;
          // (No reason for it any more either: written, it would only be withdrawn again.)
          if (reasonGone(parse(next) as RecordLike, `${origin} ${d} ${item}`)) continue;
          // (Withdrawn before only as told twice: told again – or being withdrawn in this very step.)
          const own = recordId(id);
          out.records.set(out.gone.has(own) ? conflictId([own, 'again']) : own, { rec: next, about: `${origin} ${d} ${item}` });
        }
      }
    };
    /** Whether an edit merged into an item keeps it from a deletion of it no more: deleted knowingly, or silent. */
    const leftOut = (map: Y.Map<unknown>, col: string, key: string, x: string): boolean => {
      const item = `${col}/${key}`;
      // (A deletion taken back counts no more.)
      const dels = marksOf('g', item).filter((g) => !takenBack(item, g.v[0]));
      if (closure(dels.flatMap((g) => g.v)).set.has(x)) return true;
      const v = parse(anc.get(x));
      if (v === undefined || marksOf('b', item).some((m) => m.v[0] === x)) return false;
      return dels.some((g) => {
        const base = parse(baseOf({ type: map as unknown as Y.AbstractType<unknown>, key, where: { col, item: key, json: true } }, [x], g.v[0])?.value);
        return base !== undefined && !editedFields(col, key, base, v).length && !movedPart(col, base, v);
      });
    };
    for (const r of pending.values()) {
      const { type, key, where } = r;
      const cur = type._map.get(key);
      // (Cleared by one who knew them: the word of it came later than they did.)
      if (isField(where)) for (const id of [...r.others.keys()]) if (isCleared(where, id)) r.others.delete(id);
      if (!cur || (cur.deleted && !r.others.size)) continue;
      const curId = idKey(verId(cur));
      if (cur.deleted && isAway(where, curId)) continue; // (nobody deleted it: it waits for the text to come)
      if (where.note !== undefined && (cur.deleted || isNoteGone(doc, where.note))) {
        // Deleted meanwhile (#631): the text it has now is told by `paras`, the others written at once here (#791).
        // (Only gone: the one written over it is still to come.)
        if (isNoteGone(doc, where.note)) for (const [id, other] of r.others) {
          const base = baseOf(r, [curId], id);
          if (typeof other !== 'string' || !other || (base && fieldText(base.value) === other)) continue;
          const { id: own, state: _s, ...rec } = deletedRecord({ col: 'footnote', item: where.item, field: 'text' }, { id: where.item, text: other }, other, `${where.note}:${valueHash(other)}`, at);
          out.records.set(recordId(own), { rec: stableStringify(rec) });
        }
        continue;
      }
      // (A collection's map is taken by its name: the one a transaction showed may be a plain type not opened yet.)
      const map = where.note !== undefined ? doc.getMap<unknown>(NOTE_TEXTS) : where.json ? doc.getMap<unknown>(where.metaField !== undefined ? 'meta' : where.col) : (type as Y.Map<unknown>);
      const others = byPlace(type, key, r.others.keys());
      let found: { c: Candidate; of: string[]; old?: string }[] = [];
      let got = [curId];
      const at1 = (id: string): unknown => r.others.get(id) ?? (id === curId && !cur.deleted ? valueOf(cur) : anc.get(id));
      /** Which of the versions merged so far has the value. */
      const holder = (c: Candidate, v: string): string => got.find((x) => fieldOf(where, at1(x), fieldAt(c.place)) === v) ?? got[0];
      if (cur.deleted) {
        // The item (a field) changed and then deleted on the other side, edited here before knowing either.
        const last = anc.get(curId);
        if (where.json && where.metaField === undefined) {
          let value: unknown;
          if (where.col === 'alt') {
            // An alternate (D-172): an edit of it stays without a record, whoever took it into the script or threw it away.
            for (const id of others) {
              const other = r.others.get(id);
              const base = baseOf(r, got, id);
              const same = (v: unknown) => v !== undefined && !editedFields(where.col, where.item, parse(v), parse(other)).length;
              if (same(base ? base.value : last) || same(last)) continue;
              const m = value !== undefined && base ? mergeVersions(where, base.value, value, other) : null;
              for (const c of m ? m.found : value === undefined ? [] : fieldsOf(where, value, other)) found.push({ c, of: [got.length > 1 ? holder(c, c.kept) : curId, id] });
              value = m ? m.value : (value ?? other);
              got.push(id);
            }
            if (value !== undefined) out.writes.push({ map, key, value, holds: got.slice(1) });
          }
          if (where.col === 'bmark') {
            // The deletion taken back on one device while the other one deleted its moved mark for it: it stays taken back.
            const back = others.find((id) => goesOnFrom(where, id).back);
            // (Also with its entity gone: it is not shown, and it is back with it.)
            if (back) {
              value = r.others.get(back);
              got.push(back);
              // An edit of it by somebody else is merged with it as into a mark that is there.
              for (const id of others) {
                if (id === back || closure([back]).set.has(id) || isCleared(where, id) || onlyMoved(where, id, r.others.get(id))) continue;
                const other = r.others.get(id);
                const base = baseOf(r, got, id);
                const m = base ? mergeVersions(where, base.value, value, other) : null;
                for (const c of m ? m.found : fieldsOf(where, value, other)) found.push({ c, of: [holder(c, c.kept), id] });
                if (m) value = m.value;
                got.push(id);
              }
              out.writes.push({ map, key, value, holds: got.slice(1), renew: placeKey(where) });
              others.length = 0;
            }
            // (Only moved: nobody's edit of it.)
            for (const id of [...others]) if (isCleared(where, id) || onlyMoved(where, id, r.others.get(id))) others.splice(others.indexOf(id), 1);
          }
          if (CLEARED.has(where.col) && (where.col === 'f' || (where.col === 'scenenums' ? blockIds().has(where.item) : true))) {
            for (const id of others) {
              const other = r.others.get(id);
              if (WITH_ITEM.has(where.col) && !itemsOf(where.col, key, String(other)).every((x) => doc.getMap(x.slice(0, x.indexOf('/'))).has(x.slice(x.indexOf('/') + 1)))) continue;
              const base = baseOf(r, got, id);
              for (const c of clearedFields(where, base ? base.value : undefined, other)) if (!base || fieldText(base.value) !== fieldText(other)) found.push({ c, of: [curId, id] });
            }
          }
          if (!TOLD.has(where.col) || value !== undefined) {
            for (const { c, of } of found) {
              const [id, rec] = conflictRecord(c, at);
              out.records.set(recordId(id, of), { rec, of });
            }
            continue;
          }
          const item = `${where.col}/${where.item}`;
          const out0 = discarded(item);
          for (const id of others) {
            // (Deleted by its own device afterwards.)
            if (out0.has(id)) continue;
            const other = r.others.get(id);
            const base = baseOf(r, got, id);
            const was = base?.value ?? last;
            const told = toldEdits(where.col, where.item, parse(was) ?? {}, parse(other), id, at);
            // A silent change only – unless it moved the part to a whole that is there.
            // (Taken back by the device that deleted it, after it was deleted here only for that.)
            const back = backSince(item, id, curId);
            if (!told.size && !back && !(movedPart(where.col, parse(was), parse(other)) && wholeOf(where.col, parse(other)))) continue;
            // (A stash paragraph returned to the script meanwhile: the edit only in the list, never the paragraph twice, #631.)
            const twice = where.col === 'sblk' && blockIds().has(where.item);
            if (!back || twice) for (const [rid, rec] of told) out.records.set(rid, { rec, about: `${originOf(where, id, placeField(rec), other)} ${curId} ${item}` });
            if (twice) continue;
            const m = inWhole(where, value === undefined ? (last !== undefined && base ? mergeVersions(where, base.value, other, last) : null) : base ? mergeVersions(where, base.value, value, other) : null, other, value);
            value = m ? m.value : (value ?? other);
            if (m) for (const c of m.found) found.push({ c, of: got.length > 1 ? [holder(c, c.kept), id] : [id, curId] });
            got.push(id);
          }
          // (The deleted version not known here: brought back without it – the device that deleted it adds what it had.)
          if (value !== undefined) {
            out.writes.push({ map, key, value, holds: got.slice(1), item, blind: last === undefined });
            out.parts.add(curId);
          }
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
          out.records.set(recordId(id, of), { rec, of });
        }
        continue;
      }
      const shown = valueOf(cur);
      if (shown === undefined) continue;
      let value: unknown = shown;
      const mergeAll = (order: readonly string[], b: Burst | null) => {
        [found, got, value] = [[], [order[0]], at1(order[0])];
        for (const id of order.slice(1)) {
          const other = at1(id);
          const base = baseOf(r, got, id);
          const m = inWhole(where, !base ? null : b || base.other === undefined ? meet(where, b, base, value, other, !!b && putBack(id, closure(got).set), (x, y, z) => mergeVersions(where, x, y, z)) : crossed(where, base, value, other, closure(got).set, closureOf(id).set), value, other);
          for (const c of m ? m.found : fieldsOf(where, value, other)) found.push({ c, of: [holder(c, c.kept), id, ...(m ? [] : ['?'])] });
          // Not merged (their common version not known here): only told, never written as holding it – a device that
          // knows it merges them.
          if (!m) continue;
          value = m.value;
          got.push(id);
        }
      };
      // The user is writing here (#695): their version first – the one a place changed on both sides keeps. (Theirs may be
      // written over it already: they kept their own there too. Shown again a few times at most without another letter:
      // two devices would go on for ever.)
      const b = burstAt(where);
      const all = [curId, ...others];
      const lead = b && b.back < BACK_MAX && at1(b.v) !== undefined && (all.includes(b.v) || (b.other.has(b.own) && closure(all).set.has(b.v))) ? b.v : null;
      if (lead) mergeAll([lead, ...all.filter((x) => x !== lead)], b);
      if (!lead || !got.includes(curId)) mergeAll(all, null);
      const held = closure([curId]).set;
      /** The versions merged that the shown one does not hold. */
      const more = got.filter((x) => !held.has(x));
      const mine = !!lead && got[0] === lead;
      // A record about a version of a series, continued by its own device without knowing of the conflict: the later
      // value in place of the earlier one.
      const tips = [curId, ...others].map((id) => ({ id, set: closure([id]).set, v: id === curId ? shown : r.others.get(id) }));
      for (const [id, rec] of [...recordsAt(where.col, where.item), ...(where.note !== undefined ? noteRecords().filter(([, x]) => x.place?.item === where.item) : []), ...(where.col === 'alt' || where.col === 'sblk' || where.col === 'stash' ? noteRecords() : [])]) {
        if (goneMap.has(id) || resolved.has(id)) continue;
        const p = rec.place;
        if (versionsOf(id).length < 2) continue;
        if (rec.kind !== 'value' || !p || typeof rec.kept !== 'string' || typeof rec.other !== 'string') continue;
        if (p.col !== 'footnote' && (p.col !== where.col || p.item !== where.item || (where.metaField ?? where.field ?? p.field) !== p.field)) continue;
        const [kv, ov] = versionsIn(where, fieldAt(p), id, rec);
        for (const t of tips) {
          const [hk, ho] = [t.set.has(kv), t.set.has(ov)];
          if (hk === ho) continue;
          const [x, opposite, ver] = hk ? [rec.kept, rec.other, ov] : [rec.other, rec.kept, kv];
          const now = fieldOf(where, t.v, fieldAt(p));
          if (now === undefined || now === x) continue;
          if (now.length > CONFLICT_LIMITS.value) continue; // (its record has only a part of it)
          // (A merge since then may have put another side's text there: then nothing continues this one, which may be in
          // the record only – unless all of it is there, or its own writer rewrote the word being typed, #695.)
          const on = !mergedSince(where, t.set, hk ? kv : ov) || allIn(x, now) ? 'whole' : writtenOn(x, now) === 'word' ? 'word' : null;
          if (on !== 'whole' && !(on === 'word' && ownForm(where, fieldAt(p), { text: now, v: t.id }, { text: x, v: hk ? kv : ov }))) continue;
          if (ownForm(where, fieldAt(p), { text: now, v: t.id }, { text: opposite, v: ver })) continue;
          out.gone.add(id);
          if (now === opposite) break;
          const theirs = fieldOf(where, value, fieldAt(p)) === opposite;
          found.push({ c: { kind: 'value', place: p, kept: theirs ? opposite : now, other: theirs ? now : opposite }, of: theirs ? [ver, t.id] : [t.id, ver], old: id });
          break;
        }
      }
      let fresh = false;
      // One writing at one place: one record, the latest form of both versions (#695).
      const told = new Map<string, Told>();
      for (const { c, of, old } of found) {
        const [own, rec] = conflictRecord(c, at);
        // (The versions that brought the two values: another device may have the same conflict in other merged ones.)
        const at0 = (v: string) => originOf(where, v, fieldAt(c.place), v === curId ? shown : r.others.get(v));
        const versions = of[2] ? of : [at0(of[0]), at0(of[1])];
        // (An earlier form of what one device wrote is no conflict.)
        if (versions.length === 2 && laterForm(where, fieldAt(c.place), { text: c.kept, v: versions[0] }, { text: c.other, v: versions[1] })) {
          if (old) out.gone.delete(old);
          continue;
        }
        const id = out.gone.has(own) ? conflictId([own, 'again']) : recordId(own, versions);
        if (goneMap.has(id)) {
          if (old) out.gone.delete(old);
          continue;
        }
        const n = among({ c, of: versions }, id, told, out.gone);
        for (const x of n.gone) {
          if (!told.delete(x) || recs.has(x)) out.gone.add(x);
          out.records.delete(x);
        }
        if (n.skip) {
          if (recs.has(id)) out.gone.add(id);
          continue;
        }
        told.set(id, { c, of: versions });
        if (recs.has(id)) continue;
        out.records.set(id, { rec, of: versions });
        fresh = true;
      }
      // A new version also when only a record is new: what is written over it has seen the conflict, what is not has not.
      // And when the shown one has all of the others: a version of its own says so (#695) – the shown one may have been
      // written on by its device, which had not seen them, so nothing may be said about it afterwards. (The same value may
      // be another edit: a word changed and put back. A merge of edits it has says nothing new: three devices would
      // answer each other's merges for ever.)
      const unknown = more.some((id) => [...closureOf(id).set].some((x) => !held.has(x) && !onlyMerge(x) && rawAt(x) !== shown));
      if (value !== shown || (fresh && more.length) || unknown) out.writes.push({ map, key, value, holds: more, item: itemOf(where), ...(mine ? { typing: fieldOf(where, value, b!.place.field) } : {}) });
    }

    for (const id of arrived) {
      const rec = recordOf(recs.get(id)) ?? noteRecordOf(recs.get(id));
      const p = rec?.place;
      if (rec?.kind === 'deleted' && p?.field && p.col !== 'blocks' && !goneMap.has(id) && !resolved.has(id)) {
        // Told by the other device while this one wrote on without knowing of the deletion: the last value in place of
        // the part of it. (What is written here until the record comes was written without it.)
        // (A footnote's: the copy of the script's text it was in.)
        const about: unknown = p.col === 'footnote' ? mv().get(`t:${id}`) : null;
        const [, , col, key] = p.col === 'footnote' ? /^(\S+ ){2}(sblk|alt|stash)\/(.+)$/s.exec(typeof about === 'string' && about.length < 1_000 ? about : '') ?? [] : ['', '', p.col, p.item];
        if (!col || !key) continue;
        const item = `${col}/${key}`;
        const [e, d] = aboutOf(id, item);
        const map = doc.getMap<unknown>(col);
        const tip = versionId(map, key);
        if (!e || !tip || !anc.isMine(e)) continue;
        const where: Where = { col, item: key, json: true };
        const merges = new Set(marksOf('a', item).map((m) => m.v[0]));
        const [client, clock] = e.split(':');
        const all = closure([tip, ...(pending.get(placeKey(where))?.others.keys() ?? [])]).set;
        const last = [...all].filter((x) => x.split(':')[0] === client && Number(x.split(':')[1]) > Number(clock) && !merges.has(x) && !ownMerges.has(x)).sort((x, y) => Number(y.split(':')[1]) - Number(x.split(':')[1])).find((x) => closure([x]).set.has(e));
        const value = last && (anc.get(last) ?? (last === tip ? map.get(key) : undefined));
        const now = value === undefined ? undefined : fieldOf(where, value, fieldAt(p));
        if (!last || now === undefined || now === rec.other) continue;
        out.gone.add(id);
        if (!closure([d]).set.has(e) && now === fieldOf(where, anc.get(d), fieldAt(p))) continue; // back as it was
        const origin = originOf(where, last, fieldAt(p), value);
        const { id: own, state: _s, ...next } = deletedRecord(p, undefined, now, origin, at);
        out.records.set(recordId(own), { rec: stableStringify({ ...next, kept: rec.kept }), about: `${origin} ${d} ${item}` });
        continue;
      }
      const [kv, ov, unsure] = versionsOf(id);
      const note = p?.col === 'footnote' && kv ? noteOf(kv) : undefined;
      if (rec?.kind !== 'value' || !p || !kv || !ov || !unsure || p.col === 'blocks' || (p.col === 'footnote' && !note) || goneMap.has(id) || resolved.has(id)) continue;
      const meta = p.col === 'f' && p.item === 'meta' && !doc.getMap('f').has('meta');
      const where: Where = note ?? (meta ? { col: 'f', item: 'meta', metaField: p.field, json: true } : { col: p.col, item: p.item, json: true });
      const type = doc.getMap<unknown>(note ? NOTE_TEXTS : meta ? 'meta' : p.col);
      const key = note?.note ?? (meta ? p.field : p.item);
      const value = (v: string): unknown => anc.get(v) ?? (versionId(type, key) === v ? type.get(key) : undefined);
      const [k, o] = [value(kv), value(ov)];
      if (k === undefined || o === undefined || fieldOf(where, k, p.field) !== rec.kept || fieldOf(where, o, p.field) !== rec.other) continue;
      // One written over the other: the later value. Else what the two merge to, if they do.
      let right = closure([kv]).set.has(ov) ? rec.kept : closure([ov]).set.has(kv) ? rec.other : undefined;
      if (right === undefined) {
        const base = baseOf({ type: type as Y.AbstractType<unknown>, key, where }, [kv], ov);
        const m = base && mergeVersions(where, base.value, k, o);
        if (m && !m.found.some((c) => c.place.field === p.field)) right = fieldOf(where, m.value, p.field);
      }
      if (right === undefined) continue;
      // (Only when that is what the item has: else the other value would be nowhere.)
      const w = out.writes.find((x) => (x.map as unknown) === type && x.key === key);
      if ((fieldOf(where, w ? w.value : type.get(key), p.field) ?? '') === right) out.gone.add(id);
      else out.again.add(id);
    }

    for (const { col, item, was, by, over, here, near } of revived.values()) {
      const map = doc.getMap<unknown>(col);
      const curId = versionId(map, item);
      const w = out.writes.find((x) => x.map === map && x.key === item);
      const value = w ? w.value : map.get(item);
      const now = parse(value);
      if (now === undefined || !curId || !map.has(item) || !wholeOf(col, now)) continue;
      // An edit is what it adds to everything the version deleted held: a value the other device merged from there
      // is none. (The deleted version not known here, though the shown one holds it: the device that deleted it tells.)
      const tips = [curId, ...(w?.holds ?? [])];
      const base = baseOf({ type: map as unknown as Y.AbstractType<unknown>, key: item, where: { col, item, json: true } }, tips, over);
      const b = parse(base?.value ?? (closure(tips).set.has(over) ? undefined : was));
      if (b === undefined) continue;
      // (The deletion taken back, then edited: an ordinary edit.)
      const undone = knewDeletion(`${col}/${item}`, curId, over) || backSince(`${col}/${item}`, curId, over);
      const edits = toldEdits(col, item, b, now, by, at);
      for (const [id, rec] of undone ? [] : edits) {
        const field = placeField(rec);
        const origin = originOf({ col, item, json: true }, curId, field, value);
        // (Told already by the device that merged it.)
        if (field.startsWith(NOTE) ? toldAs(col, item, field, origin) : recordsAt(col, item).some(([x, had]) => had.kind === 'deleted' && had.place?.field === field && aboutOf(x, `${col}/${item}`)[0] === origin)) continue;
        out.records.set(id, { rec, about: `${origin} ${over} ${col}/${item}` });
      }
      if (col === 'sblk' && !undone && blockIds().has(item)) {
        if (w) out.writes.splice(out.writes.indexOf(w), 1);
        out.deletes.push({ map, key: item, over, item: `${col}/${item}` });
        continue;
      }
      // It stays: with what went with it at the deletion here. A mere move is deleted again.
      if (!here) continue;
      // (Another edit merged into it, its value only in a record: told as an edit of the deleted item.)
      const more = !undone && !edits.size && editsIn(`${col}/${item}`, tips).filter((x) => x !== curId && x !== over && !leftOut(map, col, item, x));
      if (more && more.length) tellRest({ place: { col, item, field: '' } }, `${over} ${over}`);
      // (Compared with an older version than the one deleted, no edit found says nothing: it stays.)
      if (undone || edits.size || movedPart(col, b, now) || (more && more.length) || (near && !base)) out.parts.add(over);
      else {
        if (w) out.writes.splice(out.writes.indexOf(w), 1);
        out.deletes.push({ map, key: item, over, item: `${col}/${item}` });
      }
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
      const tip = versionId(map, item);
      // (Its whole is gone, but nobody has said yet who deleted it: looked at again once it is known.)
      if (now !== undefined && !doc.getMap(WHOLE[col].col).has(String((now as Record<string, unknown>)[WHOLE[col].field])) && wholeOf(col, now)) out.later.add(k);
      if (now === undefined || !tip || wholeOf(col, now) || !anc.isMine(tip) || !editedPart(col, item, tip, map.get(item))) continue;
      const w = WHOLE[col];
      const whole = String((now as Record<string, unknown>)[w.field]);
      const gone = versionId(doc.getMap(w.col), whole);
      // Merged into a whole deleted since: back in the one an edit left it in.
      const left = editsIn(`${col}/${item}`, [tip]).filter((x) => x !== tip).map((x) => parse(anc.get(x)) as Record<string, unknown> | undefined).find((v) => v && wholeOf(col, v));
      // Else back in the one it was moved from (a scene stays in the schedule); `was` = what the deletion knew.
      const known = discarded(`${col}/${item}`);
      let was: Record<string, unknown> | undefined;
      let from0: Record<string, unknown> | undefined;
      for (let n = 0, id = tip; !left && n < CHAIN_MAX; n++) {
        const o = from(id)?.[0];
        const v = o === undefined ? undefined : (parse(anc.get(o)) as Record<string, unknown> | undefined);
        if (o === undefined || !v) break;
        was = v;
        if (wholeOf(col, v)) from0 = v;
        if (from0 || known.has(o)) break;
        id = o;
      }
      const to = left ?? from0;
      if (to) {
        if (!out.writes.some((x) => x.map === map && x.key === item)) out.writes.push({ map, key: item, value: stableStringify({ ...(now as object), [w.field]: to[w.field] }), holds: [], item: `${col}/${item}` });
        continue;
      }
      // (A scene's length set by hand is no text, yet an edit.)
      const length = (now as Record<string, unknown>).pageCountEighths;
      const hand: Candidate[] = col === 'strips' && typeof length === 'number' && length !== was?.pageCountEighths ? [{ kind: 'value', place: { col, item, field: 'pageCountEighths' }, kept: fieldText(length), other: '' }] : [];
      for (const c of [...overwrittenFields(col, item, now, {}).filter((x) => x.place.field !== 'pageCountEighths'), ...hand]) {
        if (!['label', 'n', 'pageCountEighths'].includes(c.place.field) || !c.kept.trim()) continue;
        const { id: own, state: _s, ...rec } = deletedRecord(c.place, now, c.kept, valueHash(c.kept), at);
        const id = recordId(own);
        // Told already (any state, also by the device that deleted it); an open one with a part of the text gives way.
        let told = goneMap.has(id);
        const older: string[] = [];
        for (const [x, r] of recordsAt(c.place.col, c.place.item)) {
          if (r.kind !== 'deleted' || r.place?.field !== c.place.field || goneMap.has(x)) continue;
          if (r.other === rec.other) told = true;
          else if (!resolved.has(x)) older.push(x);
        }
        if (told) continue;
        for (const x of older) out.gone.add(x);
        out.records.set(id, { rec: stableStringify(rec), ...(gone ? { about: `${originOf({ col, item, json: true }, tip, c.place.field, map.get(item))} ${gone} ${w.col}/${whole}` } : {}) });
      }
    }

    // A breakdown mark deleted by somebody while its text was moved to another paragraph: the move does not bring it back.
    for (const key of tags) {
      const where: Where = { col: 'bmark', item: key, json: true };
      const map = doc.getMap<unknown>('bmark');
      // (Most of them nobody ever deleted.)
      const cleared = [...doc.store.clients.keys()].some((client) => mv().has(`c:${placeKey(where)}|${client}`));
      const tip = cleared && map.has(key) ? versionId(map, key) : null;
      const v = tip && onlyMoved(where, tip, map.get(key));
      // (Taken back by the one who deleted it, and not deleted again since: it stays.)
      if (!tip || !v || [...renewedBy].some(([k, x]) => k.startsWith(`n:${placeKey(where)}|`) && !isCleared(where, x) && writtenAfter(x, v))) continue;
      out.deletes.push({ map, key, over: v, item: `bmark/${key}` });
    }

    // One edit told twice (by its own device and by the one that merged it, each naming the version it knew): once.
    const told = new Map<string, string>();
    const same = (rec: RecordLike | undefined) => (rec?.kind === 'deleted' && rec.place && typeof rec.other === 'string' ? JSON.stringify([rec.place.col, rec.place.item, rec.place.field, rec.other]) : '');
    for (const [id, raw] of mergeRecords(doc)) {
      if (goneMap.has(id) || resolved.has(id) || out.gone.has(id) || !(arrived.size || out.records.size)) continue;
      const k = same(recordOf(raw));
      const had = told.get(k);
      if (k && had) out.gone.add(had < id ? id : had);
      if (k) told.set(k, had && had < id ? had : id);
    }
    for (const [id, x] of [...out.records]) {
      const k = same(recordOf(x.rec));
      if (k && told.has(k) && told.get(k) !== id) out.records.delete(id);
      else if (k) told.set(k, id);
    }

    // What the marks say since: a record of an edit whose own device then deleted the item, or of a deletion taken back.
    for (const [id, x] of [...out.records]) if (x.about && reasonGone(parse(x.rec) as RecordLike, x.about)) out.records.delete(id);
    if (marked) {
      for (const [id, raw] of mergeRecords(doc)) {
        const about: unknown = mv().get(`t:${id}`);
        if (typeof about === 'string' && !goneMap.has(id) && !resolved.has(id) && reasonGone(recordOf(raw), about)) {
          out.gone.add(id);
          tellRest(recordOf(raw)!, about);
        }
      }
      // … and an item a merge brought back, all its edits deleted by their devices meanwhile.
      readKeys();
      for (const item of [...marks.a.keys()]) {
        const [col, key] = [item.slice(0, item.indexOf('/')), item.slice(item.indexOf('/') + 1)];
        if (!TOLD.has(col)) continue;
        const map = doc.getMap<unknown>(col);
        const tip = map.has(key) ? versionId(map, key) : null;
        const mine = tip && marksOf('a', item).find((m) => m.v[0] === tip && m.v[1] !== 'p');
        if (!tip || !mine || out.writes.some((w) => w.map === map && w.key === key) || out.deletes.some((d) => d.map === map && d.key === key)) continue;
        if (mine.v.slice(1).every((x) => leftOut(map, col, key, x))) out.deletes.push({ map, key, over: tip, item });
      }
    }
    return out;
  };

  /** What was deleted in one step with an item (its version `id`), which now comes back: as it was then. */
  const restoreParts = (id: string, deep = 0) => {
    const list = parse(anc.get(`p${id}`));
    if (!Array.isArray(list)) return;
    for (const [col, key, v, version] of list as [string, string, string, string][]) {
      const map = doc.getMap<unknown>(col);
      if (map.has(key) || (col === 'sblk' && blockIds().has(key))) continue;
      // (A scene put into another day meanwhile stays there.)
      if (col === 'strips' && sceneIn(map.values(), v)) continue;
      map.set(key, v);
      if (col === 'revmarks') {
        // The marks of a text in the stash (#835): moved to how it reads now.
        const at = key.slice(stashRevKey('').length);
        const of = doc.getMap('sblk').has(at) ? 'sblk' : 'stash';
        shiftStashMarks(doc, of, at, rawAt(id), doc.getMap(of).get(at));
      }
      if (TOLD.has(col)) setMark('a', `${col}/${key}`, `${versionId(map, key)} p`);
      if (deep < 3) restoreParts(version, deep + 1); // its own parts (the marks of a sequence)
    }
  };
  const blockIds = () => new Set(engine.blocks.toArray().map((m) => (m instanceof Y.Map ? m.get('id') : undefined)));

  const writeRecords = (records: Settled['records']) => {
    for (const [id, { about }] of records) if (about && !doc.getMap('conflicts').has(id) && !doc.getMap('cgone').has(id)) mv().set(`t:${id}`, about);
    for (const [id, { of }] of records) if (of && !doc.getMap('conflicts').has(id) && !doc.getMap('cgone').has(id)) mv().set(`r:${id}`, of.join(' '));
    engine.addRecords(new Map([...records].map(([id, { rec }]) => [id, rec])));
  };

  /**
   * The revision marks of a text in the stash (#835) moved with the merge `w` of it: from the version of the text they were
   * written for – that of the device whose marks they are (the text shown may be of another one that left them as they were).
   */
  const stashShift = (w: Settled['writes'][number], writes: Settled['writes']): (() => void) | null => {
    const col = ['sblk', 'stash'].find((c) => w.map === doc.getMap(c));
    if (!col) return null;
    const map = doc.getMap<unknown>('revmarks');
    const key = stashRevKey(w.key);
    const merged = writes.find((x) => x.map === map && x.key === key);
    const places = (v: unknown) => stableStringify((parse(v) as { m?: unknown } | undefined)?.m ?? null);
    const its = places(merged ? merged.value : map.get(key));
    const shown = versionId(map, key);
    const by = [...(shown ? [shown] : []), ...(merged?.holds ?? [])].find((v) => places(v === shown ? map.get(key) : rawAt(v)) === its)?.split(':')[0];
    const was = versionId(w.map, w.key)!;
    const clock = (v: string) => Number(v.split(':')[1]);
    const of = [was, ...w.holds].filter((v) => v.split(':')[0] === by).sort((x, y) => clock(y) - clock(x))[0];
    const from = (of && of !== was ? rawAt(of) : undefined) ?? w.map.get(w.key);
    return () => shiftStashMarks(doc, col, w.key, from, w.value);
  };

  /** What a merge gives, as versions that hold the merged ones. */
  const writeValues = (writes: Settled['writes']) => {
    // (Once all is written: a merge of the marks themselves may be among these.)
    const shifts = writes.map((w) => stashShift(w, writes));
    for (const w of writes) {
      const was = versionId(w.map, w.key)!;
      const edits = w.item ? editsIn(w.item, w.blind ? w.holds : [was, ...w.holds]) : [];
      w.map.set(w.key, w.value);
      const now = versionId(w.map, w.key)!;
      ownMerges.add(now);
      // (Beside the word of this session's own user, which it goes by.)
      if (w.renew) mv().set(`n:${w.renew}|m|${doc.clientID}`, now);
      // (The user's text put back over a version that has it already: a merge all the same.)
      hold(now, w.typing !== undefined && burst && !w.holds.length ? [burst.v] : w.holds);
      if (w.typing !== undefined && burst) [burst.v, burst.own] = [now, w.typing];
      if (w.blind) mv().set(`${now}!${was}`, '1');
      if (w.item) setMark('a', w.item, [now, ...edits].join(' '));
    }
    for (const f of shifts) f?.();
  };

  /**
   * `ConcurrentHooks.settleAt`: only what waits at that paragraph, everything else goes on waiting for the read. Also what
   * others wrote at once and only they would merge: who of them comes back is not known, and the old paragraph goes.
   */
  const settleAt = (m: Y.Map<unknown>, id: string) => {
    const here = [...pending].filter(([, r]) => (r.type as unknown) === m && r.others.size > 0);
    for (const { key, others } of paras.apartAt(m, id)) {
      const where: Where = { col: 'blocks', item: id, json: false, field: key };
      const k = placeKey(where);
      const had = here.find(([x]) => x === k)?.[1];
      if (!had) here.push([k, { type: m as unknown as Y.AbstractType<unknown>, key, where, others }]);
      else for (const [x, v] of others) if (![...had.others.keys()].some((y) => closure([y]).set.has(x))) had.others.set(x, v);
    }
    if (here.length) settleOnly(here);
  };
  /** Merges only these of the versions waiting; true = something written. */
  const settleOnly = (here: [string, Replaced][]): boolean => {
    const rest = { pending: [...pending], revived: [...revived], parts: [...parts], arrived: [...arrived], marked };
    for (const x of [pending, revived, parts, arrived]) x.clear();
    marked = false;
    for (const [k, r] of here) pending.set(k, r);
    try {
      const s = settle();
      anc.keep(here.flatMap(([k, r]) => [...r.others].map(([id, v]) => ({ id, k, v }))));
      writeValues(s.writes);
      withdraw(s.gone);
      replaced.push(...s.gone);
      writeRecords(s.records);
      return s.writes.length + s.records.size + s.gone.size > 0;
    } finally {
      pending.clear();
      for (const [k, r] of rest.pending) if (!here.some(([, x]) => x === r)) pending.set(k, r);
      for (const [k, r] of rest.revived) revived.set(k, r);
      for (const k of rest.parts) parts.add(k);
      for (const k of rest.arrived) arrived.add(k);
      marked = rest.marked;
    }
  };

  /** Whether a footnote's text is only gone: the one written over it is still to come. */
  const awaitsNote = (r: Replaced) => r.where.note !== undefined && !!r.type._map.get(r.key)?.deleted && !isNoteGone(doc, r.where.note);
  /** `VersionLinks.mergeNotes` */
  const mergeNotes = (): boolean => {
    const here = [...pending].filter(([, r]) => r.where.note !== undefined && r.others.size > 0 && !awaitsNote(r));
    // (Never in the way of what is being done with the paragraph: tried again on the next read.)
    try {
      return here.length > 0 && settleOnly(here);
    } catch (e) {
      for (const [k, r] of here) pending.set(k, r);
      console.error('EZDraft: souběžné úpravy poznámky se nepodařilo sloučit', e);
      return false;
    }
  };

  /** This device's own version waiting to be merged with the one shown (a local edit continues it). */
  const ownTip = (k: string): string | null => {
    const r = pending.get(k);
    return r ? byPlace(r.type, r.key, [...r.others.keys()].filter((id) => anc.isMine(id)))[0] ?? null : null;
  };
  /**
   * A local edit written over the version `there`: it holds this device's version `own` too. `seen`: the one the project
   * here had – written without having read `there` (its text may be put back over that one's).
   */
  const written = (k: string, own: string | null, found: readonly Candidate[], map: Y.Map<unknown>, key: string, there: string | null, seen?: string) => {
    const it = map._map.get(key);
    if (!it) return;
    // (Cleared: no version of its own – nothing is written about what it holds; its record is about the one cleared.)
    const now = it.deleted ? null : idKey(verId(it));
    if (now && seen) hold(now, [seen], '1');
    if (own) {
      if (now) hold(now, [own], '1');
      const r = pending.get(k);
      const v = r?.others.get(own);
      if (r && v !== undefined) anc.keep([{ id: own, k, v }]);
      r?.others.delete(own);
      if (r && !r.others.size) pending.delete(k);
    }
    const at = new Date().toISOString();
    const records: Settled['records'] = new Map();
    const told = new Map<string, Told>();
    const drop: string[] = [];
    for (const c of found) {
      const [own, rec] = conflictRecord(c, at);
      const of = there ? [now ?? there, there] : undefined;
      const id = recordId(own, of);
      const n = among({ c, of: of ?? [] }, id, told);
      drop.push(...n.gone);
      for (const x of n.gone) if (told.delete(x)) records.delete(x);
      if (n.skip) continue;
      told.set(id, { c, of: of ?? [] });
      records.set(id, { rec, ...(of ? { of } : {}) });
    }
    writeRecords(records);
    replaced.push(...drop);
    withdraw(drop);
  };

  const writeAbout = (told: ReadonlyMap<string, string>, col: string, key: string, by: string, now: string) => {
    for (const [id, rec] of told) if (!doc.getMap('conflicts').has(id) && !doc.getMap('cgone').has(id)) mv().set(`t:${id}`, `${originOf({ col, item: key, json: true }, by, placeField(rec), now)} ${by} ${col}/${key}`);
  };

  /**
   * A record this device's fields made (`keepOverwritten`: a value written over the collaborator's) names no versions:
   * they are found here, so that it takes the place of an earlier one of the same writing as any other.
   */
  const nameVersions = (id: string) => {
    if (mv().has(`r:${id}`)) return;
    const raw = doc.getMap('conflicts').get(id);
    const rec = recordOf(raw) ?? noteRecordOf(raw);
    const p = rec?.place;
    if (rec?.kind !== 'value' || !p || typeof rec.kept !== 'string' || typeof rec.other !== 'string') return;
    const where = whereOf(p);
    const tip = ((m) => m && versionId(m, keyOf(where)))(mapOf(where));
    if (!tip || fieldOf(where, rawAt(tip), p.field) !== rec.kept) return;
    // (The latest first.)
    const there = [...closure([tip]).set].find((v) => v !== tip && !isOwn(v) && fieldOf(where, rawAt(v), p.field) === rec.other);
    if (!there) return;
    mv().set(`r:${id}`, `${tip} ${there}`);
    const n = among({ c: { kind: 'value', place: p, kept: rec.kept, other: rec.other }, of: [tip, there] }, id, new Map());
    const gone = n.skip ? [id] : n.gone;
    withdraw(gone);
    replaced.push(...gone);
  };

  /** `ConcurrentHooks.merge` of any key: a local edit (`seen` -> `local`) over the collaborator's `there`, not read yet. */
  const over = (where: Where, map: Y.Map<unknown>, key: string, seen: string | undefined, local: string, there: string, merge: (base: unknown, mine: unknown, theirs: unknown) => { value: unknown; found: Candidate[] } | null) => {
    const k = placeKey(where);
    const tip = versionId(map, key);
    // This device's own version was replaced by the one shown and they are not merged yet (no read since): the
    // edit continues the own one (which may hold a merge the project here has not read), then both are compared
    // with the last version they both come from.
    const r = pending.get(k);
    // (… or the collaborator's version the project here has read: the edit was written over that one.)
    // (… or one that a version waiting here has already and the one shown has not.)
    const shown = tip ? closureOf(tip).set : new Set<string>();
    const own = ownTip(k) ?? [...(r?.others ?? [])].find(([, v]) => v === seen)?.[0] ?? [...closure([...(r?.others.keys() ?? [])]).set].find((v) => !shown.has(v) && rawAt(v) === seen) ?? null;
    typed(where, seen, local, '');
    const b = burstAt(where);
    const mid = own && r ? (r.others.get(own) ?? rawAt(own)) : undefined;
    const base = own && r && tip ? baseOf(r, [tip], own) : null;
    if (typeof mid !== 'string' || !base || !(base.value === undefined || typeof base.value === 'string')) {
      // (What came since the version the project here has.)
      const known = b && tip ? [...shown].find((v) => v !== tip && rawAt(v) === seen) : undefined;
      const m = meet(where, b, { value: seen }, local, there, !!b && !!tip && (!known || putBack(tip, closureOf(known).set)), merge);
      return m && { value: m.value, done: () => written(k, null, m.found, map, key, tip, known) };
    }
    const mine = mid === seen ? { value: local as unknown, found: [] } : merge(seen, local, mid);
    if (!mine) return null;
    // (With what the own version has and the project has not read.)
    if (b) goesOn(b, fieldOf(where, mid, b.place.field), fieldOf(where, mine.value, b.place.field));
    const m = !b && base.other !== undefined ? crossed(where, base, mine.value, there, new Set([...closureOf(own!).set, 'new']), closureOf(tip!).set, merge) : meet(where, b, base, mine.value, there, putBack(tip!, closureOf(own!).set), merge);
    return m && { value: m.value, done: () => written(k, own, [...mine.found, ...m.found], map, key, tip) };
  };

  /**
   * A local edit written over `o`, which nobody cleared: it goes on from it – unless `o` was never shown here: then from
   * the version the project here has and this device's one still waiting, and it has nothing of `o`: merged with it too.
   */
  const continues = (where: Where, type: Y.AbstractType<unknown>, key: string, cur: Y.Item, o: string, isNew: (id: Y.ID) => boolean) => {
    if (!unseen.has(o)) return;
    const k = placeKey(where);
    const tip = ownTip(k);
    const own = tip && !unseen.has(tip) ? tip : null; // (another window's one waits on)
    const from = [had.get(k)?.id, own].filter((x): x is string => !!x);
    let first = cur;
    for (let x: Y.Item | null = cur; x?.origin && isNew(x.origin); ) if ((x = structAt(doc, x.origin))) first = x;
    const now = idKey(first.id);
    mv().set(`${now}!${o}`, '1');
    hold(now, from, '1');
    const { others } = pending.get(k) ?? { others: new Map<string, unknown>() };
    if (own) others.delete(own);
    const v = rawAt(o);
    if (v !== undefined) others.set(o, v); // (the text to come may have nothing of it either)
    pending.set(k, { type, key, where, others });
  };

  /** Marks the fields a local step cleared (`c`). */
  const markCleared = (tr: Y.Transaction) => {
    const names = new Map<unknown, string>();
    for (const [n, t] of doc.share) names.set(t, n);
    for (const [type, keys] of [...tr.changed]) {
      if (type._item?.deleted) continue;
      for (const key of keys) {
        const cur = key === null ? undefined : (type as unknown as Y.AbstractType<unknown>)._map.get(key);
        if (key === null || !cur?.deleted) continue;
        const where = placeOf(engine.blocks, names, type as unknown as Y.AbstractType<unknown>, key);
        // (A breakdown mark gone with its entity: back with it as well, nobody deleted the mark.)
        const tag = where?.col === 'bmark' && doc.getMap('bible').has(String((parse(valueOf(cur) ?? anc.get(idKey(verId(cur)))) as { entityId?: unknown } | undefined)?.entityId));
        if (where && (isField(where) || tag) && !isCleared(where, idKey(verId(cur)))) setCleared(where, idKey(verId(cur)));
      }
    }
  };

  // ---------------------------------------------------------------- what closed windows wrote last (#809)

  const placeId = (p: ConflictPlace) => `w${JSON.stringify([p.col, p.item, p.field])}`;
  /** What the window `client` wrote in its last minute (and before that without such a pause), by place. */
  const leftBy = (client: string): LeftAt[] => {
    const structs = doc.store.clients.get(Number(client)) ?? [];
    const names = new Map<unknown, string>();
    for (const [n, t] of doc.share) names.set(t, n);
    const made = new Map<string, ReadonlySet<string>>();
    const madeAt = (item: string) => made.get(item) ?? made.set(item, new Set(marksOf('a', item).map((m) => m.v[0]))).get(item)!;
    /** `from` = its earliest edit is no older than that; `by` = nor later than that. */
    const out = new Map<string, LeftAt & { first: string; from: number; by: number }>();
    /** When the last one was made (0 = not known yet), and by when the one looked at was. */
    let end = 0;
    let by = Infinity;
    let more = LEFT_VERSIONS;
    for (let i = structs.length - 1; i >= 0; i--) {
      const s = structs[i];
      if (!(s instanceof Y.Item) || s.parentSub === null || !(s.parent instanceof Y.AbstractType)) continue;
      const where = placeOf(engine.blocks, names, s.parent, s.parentSub);
      if (!where) continue;
      for (let clock = s.id.clock + s.length - 1; clock >= s.id.clock; clock--) {
        if (!more--) return [...out.values()];
        const v = `${client}:${clock}`;
        const over = writtenOver(v);
        // (Its own version was kept when this one was written over it; somebody else's when it came, maybe long before.)
        const own = over !== null && over.startsWith(`${client}:`);
        const kept = anc.timeOf(over);
        if (own && kept !== undefined) by = Math.min(by, kept);
        if (by < Infinity) end ||= by;
        if (end - by > WRITING_AGE_MS) return [...out.values()];
        if (onlyMerge(v) || madeAt(`${where.col}/${where.item}`).has(v)) continue;
        const now = rawAt(v);
        if (now === undefined) continue;
        let there = over === null ? undefined : rawAt(over);
        // (Not kept – the window was gone in that very moment: the last one known that only this window wrote on from.)
        for (let x = over, n = 0; n < LEFT_STEPS && there === undefined && x !== null && x.startsWith(`${client}:`) && !merged(x).length; n++) there = (x = writtenOver(x)) === null ? undefined : rawAt(x);
        // (Written over a version not read yet: made of the one the window had, and merged with that one.)
        const seen = merged(v).filter((h) => mv().get(`${v}>${h}`) === '1' && rawAt(h) !== undefined).sort((x, y) => Number(anc.isMine(x)) - Number(anc.isMine(y)) || Number(x.split(':')[1]) - Number(y.split(':')[1])).pop();
        const was = seen === undefined ? there : rawAt(seen);
        if (was === undefined && (where.json || over !== null)) continue;
        // (That one and what the window had merged: what the user's edit made of it is their part.)
        const base = seen === undefined ? null : baseOf({ type: s.parent as unknown as Replaced['type'], key: s.parentSub, where }, [over!], seen);
        const both = seen === undefined ? undefined : (base && mergeVersions(where, base.value, there, was)?.value) ?? there;
        for (const { place } of fieldsOf(where, now, was ?? '')) {
          const texts = [was ?? '', now].map((x) => fieldOf(where, x, fieldAt(place)));
          if (texts[0] === undefined || texts[1] === undefined) continue;
          const before = seen === undefined ? undefined : fieldOf(where, both, fieldAt(place));
          if (before !== undefined) texts[1] = mergeTyped(before, texts[1], texts[0]).text;
          if (texts[0] === texts[1]) continue;
          const k = placeId(place);
          const had = out.get(k);
          // (Somebody's version it does not go on from came only after it.)
          const til = Math.min(by, had?.from ?? Infinity);
          const last = had ? had.by : end;
          if (last && last < Infinity && last - til > LEFT_MS) continue;
          if (clock < Number((anc.keptAt(k) as Record<string, number> | undefined)?.[client] ?? 0)) continue;
          out.set(k, { place, base: texts[0], edits: had?.edits ?? [], records: [], first: over ?? '', from: own ? til : (kept ?? 0) || til, by: til });
          out.get(k)!.edits.push({ v, was: texts[0], now: texts[1] }); // (the last one first, turned round at the end)
        }
      }
    }
    return [...out.values()];
  };
  const left: Watch['left'] = (running) => {
    const clients = anc.notLooked().filter((c) => c !== String(doc.clientID) && !running?.has(c));
    const at = clients.flatMap(leftBy) as (LeftAt & { first: string })[];
    for (const l of at) l.edits.reverse();
    if (at.length) for (const [id, raw] of mergeRecords(doc)) {
      const rec = recordOf(raw) ?? noteRecordOf(raw);
      if (rec?.kind !== 'value' || doc.getMap('cgone').has(id) || doc.getMap('cres').has(id)) continue;
      for (const l of at) if (samePlace(rec.place, l.place) && versionsOf(id).slice(0, 2).some((v) => !l.first || !closureOf(l.first).set.has(v))) l.records.push(id);
    }
    // (There as it was written, and nobody's version to be merged with it: nothing to put right.)
    // (All the paragraphs at once: a long script put in has a place in each of them.)
    const paragraphs = new Map<unknown, Y.Map<unknown>>();
    if (at.length) for (const m of engine.blocks.toArray()) if (m instanceof Y.Map && !paragraphs.has(m.get('id'))) paragraphs.set(m.get('id'), m);
    const there = (l: LeftAt) => {
      const where = l.place.col === 'footnote' ? undefined : whereOf(l.place);
      // (Somebody's version came in between: what was written before it may be gone, though the last text is there.)
      if (l.edits.some((e, i) => i > 0 && e.was !== l.edits[i - 1].now)) return false;
      const map = where && (where.col === 'blocks' ? paragraphs.get(where.item) : mapOf(where));
      const tip = map && versionId(map, keyOf(where));
      return !!tip && !pending.get(placeKey(where))?.others.size && fieldOf(where, rawAt(tip), fieldAt(l.place)) === l.edits[l.edits.length - 1].now;
    };
    return { clients, at: at.filter((l) => l.records.length || !there(l)) };
  };
  const ordinary: Watch['ordinary'] = (place, v, has) => {
    const where = place.col === 'footnote' ? noteOf(v) : whereOf(place);
    const map = where && mapOf(where);
    const tip = map && versionId(map, keyOf(where));
    if (!where || !tip) return false;
    const all = closure([tip, ...(pending.get(placeKey(where))?.others.keys() ?? [])]).set;
    if (!all.has(v)) return false;
    const field = fieldAt(place);
    const known = new Map<string, boolean | undefined>();
    const hasIt = (x: string) => {
      if (!known.has(x)) known.set(x, ((t) => (t === undefined ? undefined : has(t)))(fieldOf(where, rawAt(x), field)));
      return known.get(x);
    };
    // (One go through them: a text written for long has thousands of versions.)
    const next = new Map<string, string[]>();
    for (const x of all) for (const y of from(x) ?? []) next.set(y, [...(next.get(y) ?? []), x]);
    const since = new Set([v]);
    for (const x of since) for (const y of next.get(x) ?? []) since.add(y);
    const made = new Set(marksOf('a', `${where.col}/${where.item}`).map((m) => m.v[0]));
    const later = [...all].filter((x) => x !== v && since.has(x));
    const merges = later.filter((x) => merged(x).length > 0 || ownMerges.has(x) || made.has(x));
    const about = [...mv().entries()].flatMap(([k, x]) => (k.startsWith('r:') ? [{ id: k.slice(2), v: String(x).split(' ').slice(0, 2) }] : [])).filter((x) => x.v.some((y) => all.has(y)));
    // (Its record was decided about and is not in the list any more – one only taken out or replaced has no such mark.)
    if (about.some((x) => doc.getMap('cgone').has(x.id) && doc.getMap('cres').has(x.id) && x.v.some((y) => since.has(y) && hasIt(y)))) return true;
    // (One that a window put right has no versions named: known by its id, made of the two texts.)
    const decided = (id: string) => doc.getMap('cgone').has(id) && doc.getMap('cres').has(id);
    const text = fieldOf(where, rawAt(v), field);
    if (text !== undefined && [...doc.getMap('cres').keys()].some(decided)) {
      // (Both texts were there before already: that may have been decided then, and this is the same thing written once more.)
      // (Also what was there before the place was cleared; a version whose text is not known any more may have been either.)
      const line = new Set([v]);
      for (const x of line) for (const y of [writtenOver(x), ...merged(x)]) if (y) line.add(y);
      const before = new Set([...line].flatMap((x) => (x === v ? [] : [fieldOf(where, rawAt(x), field)])));
      const was = (x: string) => before.has(x) || before.has(undefined);
      for (const t of new Set(later.map((x) => fieldOf(where, rawAt(x), field)))) {
        if (t === undefined || t === text || (was(text) && was(t))) continue;
        let id = valueConflictId('value', place, t, text);
        for (let n = 0; n < 50 && doc.getMap('cgone').has(id) && !decided(id); n++) id = conflictId([id, 'again']);
        if (decided(id)) return true;
      }
    }
    // (Taken out by a merge: nobody did it – but where one of its versions was made by somebody who had it before them.)
    if (merges.some((x) => hasIt(x) === false && ((f) => f.some(hasIt) && !f.some((y) => since.has(y) && hasIt(y) === false))(from(x) ?? []))) return false;
    // The last ones known to have it: only edits since, or merges that found no conflict.
    const looked = new Set<string>();
    for (const y of [...later, v]) {
      if (looked.has(y) || !hasIt(y)) continue;
      const { set } = closureOf(y);
      if (!merges.some((x) => !set.has(x) && hasIt(x) === undefined) || about.every((x) => x.v.every((z) => set.has(z)))) return true;
      for (const z of set) looked.add(z);
    }
    return false;
  };

  const hooks: ConcurrentHooks & Watch = {
    left,
    looked: (clients) => anc.looked(clients),
    ordinary,
    // (All that the windows of this device wrote till now.)
    decided: (place) => anc.keepAt(placeId(place), Object.fromEntries([...anc.notLooked(), String(doc.clientID)].map((c) => [c, Y.getState(doc.store, Number(c))]))),
    ancestors: anc,
    replaced: () => {
      const out = replaced;
      replaced = [];
      return out;
    },
    knew: (record, place, text) => {
      const where = whereOf(place);
      const v = versionsOf(record);
      const map = mapOf(where);
      const tip = map && versionId(map, keyOf(where));
      // (One of the two is this device's: that is its user's own conflict.)
      if (v.length !== 2 || !tip || v.some((x) => anc.isMine(x))) return false;
      const [a, b] = v.map((x) => closureOf(x).set);
      const part = JSON.stringify(text).slice(1, -1); // (cheap to look for: there may be many versions)
      const wrote = [...closure([tip, ...(pending.get(placeKey(where))?.others.keys() ?? [])]).set].filter((x) => {
        const raw = anc.isMine(x) ? rawAt(x) : undefined;
        return typeof raw === 'string' && (!where.json || raw.includes(part)) && fieldOf(where, raw, place.field) === text;
      });
      // (Written, taken back and written again: the last one counts. Not where a merge came after it: that one may have
      // dropped the text, not its reader.)
      return wrote.every((x) => a.has(x) && b.has(x)) && wrote.some((x) => !mergedSince(where, a, x) && !mergedSince(where, b, x));
    },
    paras,
    peek: () => {
      const b = burst && { ...burst, other: new Map(burst.other) }; // (only looked at: the writing goes on as it was)
      const out = new Map([...settle().records].map(([id, { rec }]) => [id, rec]));
      burst = b;
      return out;
    },
    settle: () => {
      for (const { type, key } of came.values()) {
        const it = type._map.get(key);
        if (it && !it.deleted) unseen.delete(idKey(verId(it)));
      }
      came.clear();
      readKeys();
      const script = paras.settle();
      if (!pending.size && !revived.size && !parts.size && !arrived.size && !tags.size && !marked) return paras.tellCuts() || script;
      const s = settle();
      // The versions merged stay known: they are a later concurrent edit's common versions.
      const keep: { id: string; k: string; v: unknown }[] = [];
      for (const [k, r] of pending) {
        for (const [id, v] of r.others) keep.push({ id, k, v });
        const cur = r.type._map.get(r.key);
        if (cur && !cur.deleted) keep.push({ id: idKey(verId(cur)), k, v: valueOf(cur) });
      }
      anc.keep(keep);
      // (A field only written over by a text still to come: its versions wait for it.)
      for (const [k, r] of [...pending]) {
        const cur = r.type._map.get(r.key);
        if (!r.others.size || !cur?.deleted || !(isAway(r.where, idKey(verId(cur))) || awaitsNote(r))) pending.delete(k);
      }
      revived.clear();
      parts.clear();
      tags.clear();
      for (const k of s.later) parts.add(k);
      arrived.clear();
      for (const id of s.again) arrived.add(id);
      marked = false;
      writeValues(s.writes);
      for (const d of s.deletes) {
        // What went with it at the first deletion goes with this one too: back with it when a later edit comes.
        const ver = versionId(d.map, d.key);
        const list = [d.over, ...closure([d.over]).set].map((v) => anc.get(`p${v}`)).find((v) => v !== undefined);
        if (ver) setCleared({ col: d.item.slice(0, d.item.indexOf('/')), item: d.key, json: true }, ver);
        d.map.delete(d.key);
        if (ver && list !== undefined) anc.keep([{ id: `p${ver}`, k: 'parts', v: list }]);
      }
      withdraw(s.gone);
      for (const d of s.parts) restoreParts(d);
      writeRecords(s.records);
      const cuts = paras.tellCuts(s.writes.length + s.deletes.length + s.gone.size > 0);
      return script || cuts || s.writes.length + s.deletes.length + s.records.size + s.gone.size > 0;
    },
    merge: (col, key, seen, local, there) => {
      const where: Where = col === 'meta' ? { col: 'f', item: 'meta', metaField: key, json: true } : { col, item: key, json: true };
      const m = over(where, doc.getMap<unknown>(col), key, seen, local, there, (b, l, r) => mergeConcurrent(col, key, b as string | undefined, l as string, r as string));
      return m && { value: m.value as string, done: m.done };
    },
    settleAt,
    mergeNotes,
    noteDeleted: (key, text) => {
      const where = noteAt(key);
      const r = where && pending.get(placeKey(where));
      for (const [id, v] of r ? [...r.others] : []) if (isOwn(id) && v === text) r!.others.delete(id);
    },
    waits: (place) => pending.has(place) && pending.get(place)!.others.size > 0,
    mergeText: (m, id, field, seen, local, there) => {
      const where: Where = { col: 'blocks', item: id, field, json: false };
      const got = over(where, m, field, seen, local, there, (b, l, r) => mergeVersions(where, b, l, r));
      return got && { value: got.value as string, done: got.done };
    },
    mergeNote: (key, seen, local, there) => {
      const where = noteAt(key);
      if (!where || (seen === there && !(pending.get(placeKey(where))?.others.size ?? 0))) return null;
      const got = over(where, doc.getMap<unknown>(NOTE_TEXTS), key, seen, local, there, (b, l, r) => mergeVersions(where, b, l, r));
      return got && { value: got.value as string, done: got.done };
    },
    clash: (m, id, field, local, there) => {
      const k = `blocks/${id}/${field}`;
      const at = m._map.get(field);
      if (at?.deleted && isAway({ col: 'blocks', item: id, field, json: false }, idKey(verId(at)))) return () => {}; // (nobody cleared it: the other text is still to come)
      const [tip, over] = [ownTip(k), versionId(m, field)];
      // (Only what this very session wrote was seen by the one writing: another window's version still waits, #600.)
      const own = tip?.startsWith(`${doc.clientID}:`) ? tip : null;
      return () => written(k, own, [{ kind: 'value', place: { col: 'blocks', item: id, field }, kept: local, other: there }], m, field, over);
    },
    deletedEdits: (col, key, was, now) => {
      const n = parse(now);
      let w = parse(was);
      const by = versionId(doc.getMap(col), key);
      // (Deleted while this device's own version waits to be merged: what the other one changed since their common one.)
      const k = placeKey({ col, item: key, json: true });
      const own = doc.getMap(col).has(key) ? ownTip(k) : null;
      const common = own && by ? parse(baseOf(pending.get(k)!, [by], own)?.value) : undefined;
      if (common && typeof common === 'object' && w && typeof w === 'object') {
        // (A split item's pictures beside its value – `withRefs` of the engine.)
        const { image, images } = w as Record<string, unknown>;
        w = { ...(image === undefined ? {} : { image }), ...(images === undefined ? {} : { images }), ...common };
      }
      if (!TOLD.has(col) || w === undefined || n === undefined || !by) return new Map();
      const told = toldEdits(col, key, w, n, by, new Date().toISOString());
      // (Deleted here over an edit not read yet: the item stays.)
      if (doc.getMap(col).has(key)) writeAbout(told, col, key, by, now);
      return told;
    },
    silentEdit: (col, key, was, now) => {
      const [w, n] = [parse(was), parse(now)];
      if (col === 'bmark') {
        // (Its text was moved, #782; one only written over by a version still to come, or by an older app: written.)
        const it = doc.getMap(col)._map.get(key);
        return placeless(was) === placeless(now) && !!it?.deleted && isCleared({ col, item: key, json: true }, idKey(verId(it)));
      }
      return TOLD.has(col) && w !== undefined && n !== undefined && !movedPart(col, w, n) && !editedFields(col, '', w, n).length;
    },
    moved: (col, was, there) => {
      const [w, n] = [parse(was), parse(there)];
      const whole = WHOLE[col];
      return !!whole && w !== undefined && n !== undefined && movedPart(col, w, n) && doc.getMap(whole.col).has(String((n as Record<string, unknown>)[whole.field]));
    },
    marks: (tr, returned) => {
      for (const id of [...(tr.changed.get(doc.getMap('conflicts') as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? [])]) if (id !== null && !isBesides(id) && doc.getMap('conflicts').has(id)) nameVersions(id);
      const isNew = (id: Y.ID) => id.clock >= (tr.beforeState.get(id.client) ?? 0);
      /** The version deleted before this step (not by it: an ordinary edit) that `cur` is written over. */
      const overDeleted = (cur: Y.Item): Y.ID | null => {
        if (!isNew(verId(cur))) return null;
        let o = cur.origin;
        while (o && isNew(o)) {
          const x = structAt(doc, o);
          o = !x ? null : o.clock > x.id.clock ? Y.createID(o.client, o.clock - 1) : x.origin;
        }
        const at = o;
        if (!at || !structAt(doc, at)?.deleted || tr.deleteSet.clients.get(at.client)?.some((d) => at.clock >= d.clock && at.clock < d.clock + d.len)) return null;
        return at;
      };
      for (const col of TOLD) {
        const map = doc.getMap<unknown>(col);
        for (const key of tr.changed.get(map as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? []) {
          const cur = key === null ? undefined : map._map.get(key);
          if (!cur || key === null) continue;
          if (cur.deleted) {
            // (With it the version of this very session waiting to be merged: deleted knowingly too. Not another window's
            // one, nor one of before a restart: whether it was seen here is not known – told rather than lost.)
            const k = placeKey({ col, item: key, json: true });
            const r = pending.get(k);
            const own = [...(r?.others.keys() ?? [])].filter((id) => id.startsWith(`${doc.clientID}:`));
            setMark('g', `${col}/${key}`, [idKey(verId(cur)), ...own].join(' '));
            for (const id of own) r!.others.delete(id);
            if (r && !r.others.size) pending.delete(k);
            continue;
          }
          // (Taken back over a collaborator's edit that came meanwhile: the deletion is taken back all the same.)
          const item = `${col}/${key}`;
          const o = overDeleted(cur);
          const where: Where = { col, item: key, json: true };
          if (o && isAway(where, idKey(o))) {
            continues(where, map as unknown as Y.AbstractType<unknown>, key, cur, idKey(o), isNew);
            continue;
          }
          const over = o ? idKey(o) : returned?.has(item) ? marksOf('g', item).find((m) => m.client === String(doc.clientID))?.v[0] : undefined;
          if (over) setMark('b', item, `${idKey(verId(cur))} ${over}`);
        }
      }
      markCleared(tr);
      // A value typed again where it was cleared (a metadata field, a setting, a synopsis): a new one, not the old one kept.
      const names = new Map<unknown, string>();
      for (const [n, t] of doc.share) names.set(t, n);
      for (const [type, keys] of tr.changed) {
        for (const key of keys) {
          const cur = key === null ? undefined : (type as unknown as Y.AbstractType<unknown>)._map.get(key);
          if (key === null || !cur) continue;
          const where = placeOf(engine.blocks, names, type as unknown as Y.AbstractType<unknown>, key);
          if (!where || cur.deleted || (where.json && !CLEARED.has(where.col))) continue;
          const o = overDeleted(cur);
          // (Back with its item, whose deletion is taken back: nothing typed. A breakdown mark deleted by itself before
          // is taken back all the same.)
          if (!(where.col === 'bmark' && o && isCleared(where, idKey(o))) && WITH_ITEM.has(where.col) && itemsOf(where.col, key, String(valueOf(cur))).some((x) => {
            const it = doc.getMap(x.slice(0, x.indexOf('/')))._map.get(x.slice(x.indexOf('/') + 1));
            return !!returned?.has(x) || (!!it && !it.deleted && !!overDeleted(it));
          })) continue;
          if (!o) continue;
          if (isAway(where, idKey(o))) {
            continues(where, type as unknown as Y.AbstractType<unknown>, key, cur, idKey(o), isNew);
            continue;
          }
          if (where.note !== undefined) continue; // (a footnote's text is written again only when it is deleted for good)
          readKeys();
          const prefix = `n:${placeKey(where)}|`;
          const older = closure([idKey(o)]).set;
          for (const [k, v] of [...renewedBy]) if (k.startsWith(prefix) && older.has(v)) mv().delete(k);
          mv().set(prefix + doc.clientID, idKey(verId(cur)));
        }
      }
    },
    awaited: (col, key) => isAwaited(col === 'meta' ? { col: 'f', item: 'meta', metaField: key, json: true } : { col, item: key, json: true }),
    markCleared,
    still: (commit) => {
      if (commit) for (const [k, h] of [...had]) if (!waitsFor(h)) had.delete(k);
      const out: { type: Y.AbstractType<unknown>; key: string; value: unknown }[] = [];
      for (const h of had.values()) {
        const value = waitsFor(h) ? rawAt(h.id) : undefined;
        if (value !== undefined) out.push({ type: h.type, key: h.key, value });
      }
      return out;
    },
    clearedAwaited: (place) => {
      const h = had.get(place);
      const cur = h && h.type._map.get(h.key);
      const value = h && waitsFor(h) ? rawAt(h.id) : undefined;
      if (!h || !cur || value === undefined) return;
      const map = h.where.json ? doc.getMap<unknown>(h.where.metaField !== undefined ? 'meta' : h.where.col) : (h.type as Y.Map<unknown>);
      map.set(h.key, value);
      continues(h.where, h.type, h.key, map._map.get(h.key)!, idKey(verId(cur)), () => false);
    },
    cleared: (col, key, seen, there) => {
      const out = new Map<string, string>();
      if (col !== 'meta' && (!CLEARED.has(col) || F_SKIP.has(key) || (col === 'scenenums' && !blockIds().has(key)))) return out;
      if (WITH_ITEM.has(col) && !itemsOf(col, key, there).every((x) => doc.getMap(x.slice(0, x.indexOf('/'))).has(x.slice(x.indexOf('/') + 1)))) return out;
      const where: Where = col === 'meta' ? { col: 'f', item: 'meta', metaField: key, json: true } : { col, item: key, json: true };
      const by = versionId(doc.getMap(col), key);
      for (const c of clearedFields(where, seen, there)) {
        const [own, rec] = conflictRecord(c, new Date().toISOString());
        const id = recordId(own, by ? [by, by] : undefined);
        out.set(id, rec);
        // (Inside the engine's transaction.)
        if (by && !doc.getMap('conflicts').has(id) && !doc.getMap('cgone').has(id)) mv().set(`r:${id}`, `${by} ${by}`);
      }
      return out;
    },
  };

  /**
   * Versions replaced by one that waits for an earlier message (several of them come at once, in the order of their
   * names, not of their making): for that moment they look deleted. A real deletion has its mark (`g`).
   */
  const early = new Set<string>();

  // ---------------------------------------------------------------- what a transaction brought

  /**
   * Deletions of another window of this device (met in the stored copy, or in the edits sent for a window closed
   * since): nobody else sees to an edit made here without knowing one – the window that deleted the item is gone.
   */
  const otherWindow = (tr: Y.Transaction) => {
    for (const k of tr.changed.get(mv() as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? []) {
      if (k === null || !k.startsWith('g:')) continue;
      const item = k.slice(2, k.lastIndexOf('|'));
      const m = marksOf('g', item).find((x) => x.key === k);
      if (!m || m.client === String(doc.clientID) || !anc.isMine(`${m.client}:0`)) continue;
      const [col, key] = [item.slice(0, item.indexOf('/')), item.slice(item.indexOf('/') + 1)];
      const map = doc.getMap<unknown>(col);
      const tip = map.has(key) ? versionId(map, key) : null;
      const over = m.v[0];
      const exact = anc.get(over);
      // (A version only that window had: what it was made from.)
      const was = exact ?? [...closure([over]).set].map((x) => anc.get(x)).find((v) => v !== undefined);
      if (!tip || tip === over || was === undefined || revived.has(item) || knewDeletion(item, tip, over)) continue;
      const { set } = closure([tip]);
      // Its last value there is merged too; the first version written without knowing it names the record.
      if (exact !== undefined && !set.has(over)) {
        const where: Where = { col, item: key, json: true };
        const k0 = placeKey(where);
        const r = pending.get(k0) ?? { type: map as unknown as Y.AbstractType<unknown>, key, where, others: new Map<string, unknown>() };
        if (![...r.others.keys()].some((x) => closure([x]).set.has(over))) r.others.set(over, was);
        pending.set(k0, r);
      }
      const known = closure([over]).set;
      let by = tip;
      for (let n = 0; n < CHAIN_MAX; n++) {
        const o = writtenOver(by);
        if (!o || known.has(o)) break;
        by = o;
      }
      revived.set(item, { col, item: key, was, by, over, here: true, ...(exact === undefined ? { near: true } : {}) });
    }
  };

  /**
   * This device's versions that waited with `id`, gone too, for the text written over them when the window was closed: the
   * nearest ones before it that it does not hold (none told in a record, none of this very session: `pending` has those).
   */
  const waited = (it: Y.Item, id: string): string[] => {
    const { set, whole } = closure([id]);
    let out: string[] = [];
    let n = 0;
    for (let x = whole ? it.left : null; x?.deleted && n < CHAIN_MAX; x = x.left, n++) {
      const v = idKey(verId(x));
      if (!set.has(v)) {
        if (x.id.client !== doc.clientID && anc.isMine(v) && anc.get(v) !== undefined) out.push(v);
      } else if (out.length) break;
    }
    if (!out.length) return out;
    for (const [k, raw] of mv().entries()) {
      if (!k.startsWith('r:') && !k.startsWith('t:')) continue;
      const about = String(raw).split(' ');
      out = out.filter((v) => !about.includes(v));
    }
    return out;
  };

  /** What a transaction brought into the document, by item and key. */
  const look = (tr: Y.Transaction) => {
    // The first load of a document (nothing in it before) finds nothing: what was replaced there was found when it
    // happened (and a big first load stays cheap). Two windows' work met in the stored copy: loaded in two steps.
    if (![...tr.beforeState.values()].some((n) => n > 0)) return;
    const watched = origins.includes(tr.origin);
    if (watched) for (const k of tr.changed.get(mv() as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? []) if (k?.startsWith('c:bmark/')) tags.add(k.slice(8, k.lastIndexOf('/')));
    // (A paragraph deleted or moved by the other device: its versions go on where it went, `paras` – never merged here too, #769.)
    if (watched) for (const [k, r] of [...pending]) if (r.where.col === 'blocks' && r.type._item?.deleted && Y.isDeleted(tr.deleteSet, r.type._item.id)) pending.delete(k);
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
    const goneItems = new Map<string, string>();
    /** Collection, key, value and version. */
    const goneParts: [string, string, string, string][] = [];
    // Items deleted (not written over): their last version – an edit made without knowing continues it.
    Y.iterateDeletedStructs(tr, tr.deleteSet, (x) => {
      if (!(x instanceof Y.Item) || x.parentSub === null || !(x.parent instanceof Y.AbstractType) || x.parent._map.get(x.parentSub) !== x) return;
      const name = names.get(x.parent);
      if (name !== undefined && (WITH_ITEM.has(name) || (REF_COLLECTIONS as readonly string[]).includes(name) || (name === 'revmarks' && x.parentSub.startsWith(stashRevKey(''))))) {
        const v = valueOf(x);
        if (typeof v === 'string') goneParts.push([name, x.parentSub, v, idKey(verId(x))]);
      }
      const where = placeOf(blocks, names, x.parent, x.parentSub);
      if (!where) return;
      if (!tr.local && doc.store.pendingStructs) early.add(idKey(verId(x)));
      if (!tr.local && isTold(where)) away.add(idKey(verId(x)));
      if (!tr.local && isTold(where) && !isNew(x) && !had.has(placeKey(where)) && !unseen.has(idKey(verId(x)))) had.set(placeKey(where), { id: idKey(verId(x)), where, type: x.parent, key: x.parentSub });
      if (where.json && TOLD.has(where.col)) goneItems.set(`${where.col}/${where.item}`, idKey(verId(x)));
      keep.push({ id: idKey(verId(x)), k: placeKey(where), v: valueOf(x) });
      if (tr.local && where.json) anc.deleted(idKey(verId(x)));
      if (Object.values(WHOLE).some((w) => w.col === where.col)) parts.add(`*${where.col}/${where.item}`);
    });
    // … and items another window of this device deleted, here since written over without knowing it.
    for (const k of watched ? tr.changed.get(mv() as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? [] : []) {
      if (k === null || !k.startsWith('g:')) continue;
      const item = k.slice(2, k.lastIndexOf('|'));
      const m = marksOf('g', item).find((x) => x.key === k);
      if (m && m.client !== String(doc.clientID) && anc.isMine(`${m.client}:0`) && !goneItems.has(item)) goneItems.set(item, m.v[0]);
    }
    // What went with an item in the same step: back with it when its edit brings it back.
    const withItem = new Map<string, typeof goneParts>();
    for (const part of goneParts) {
      const [col, key, v] = part;
      const stashed = col === 'revmarks' ? key.slice(stashRevKey('').length) : '';
      const of = stashed ? [`sblk/${stashed}`, `stash/${stashed}`] : (REF_COLLECTIONS as readonly string[]).includes(col) ? [`${col === 'bimg' ? 'bible' : col === 'beatimg' ? 'beats' : 'shots'}/${key}`] : itemsOf(col, key, v);
      for (const x of of) {
        const id = goneItems.get(x);
        if (id) withItem.set(id, [...(withItem.get(id) ?? []), part]);
      }
    }
    for (const [id, list] of withItem) keep.push({ id: `p${id}`, k: 'parts', v: JSON.stringify(list) });
    for (const [type, byKey] of fresh) {
      for (const [key, added] of byKey) {
        const where = placeOf(blocks, names, type, key);
        if (!where) continue;
        const k = placeKey(where);
        if (WHOLE[where.col]) parts.add(`${where.col}/${where.item}`);
        if (tr.local) {
          for (const it of added) {
            const o = it.origin && structAt(doc, it.origin);
            const v = idKey(verId(it));
            if (o && !ownMerges.has(v)) typed(where, valueOf(o), valueOf(it), v);
            if (o) keep.push({ id: idKey(it.origin!), k, v: valueOf(o) });
          }
        }
        const cur = type._map.get(key);
        if (tr.local && cur && !cur.deleted && had.has(k)) had.set(k, { id: idKey(verId(cur)), where, type, key });
        if (!watched) continue;
        if (!cur) continue;
        if (where.col === 'bmark') tags.add(where.item);
        const curId = idKey(verId(cur));
        if (!tr.local && isTold(where)) {
          for (const it of added) unseen.add(idKey(verId(it)));
          came.set(k, { type, key });
        }
        // The version shown before: the last one older than this transaction, if it was shown then.
        let prev: Y.Item | null = null;
        let left: string[] = [];
        for (let it: Y.Item | null = cur; it; it = it.left) {
          if (isNew(it)) continue;
          const id = idKey(verId(it));
          // (… or it is gone, but nobody deleted it: written over by one that had not come yet.)
          // (A footnote deleted has its word too, `fngone`.)
          const lost = () => (where.note !== undefined ? !isNoteGone(doc, where.note) && !writtenAfter(curId, id) : isField(where) ? !writtenAfter(curId, id) : TOLD.has(where.col) ? !isCleared(where, id) : early.has(id));
          const here = !it.deleted || Y.isDeleted(tr.deleteSet, it.id);
          if (here && !tr.local && isTold(where) && !had.has(k) && !unseen.has(id)) had.set(k, { id, where, type, key });
          if (here || lost()) prev = it;
          if (!here && (where.note !== undefined ? !isNoteGone(doc, where.note) : isTold(where) && !isCleared(where, id))) left = waited(it, id);
          break;
        }
        const marked = pending.get(k);
        const waiting = marked?.others.size ? marked : undefined;
        // An ordinary later edit: written over the version shown.
        if (prev && !waiting && !left.length && added.length === 1 && cur === added[0] && cur.origin && Y.compareIDs(cur.origin, verId(prev))) {
          // An item with a record: it may be the rest of a series the record has a part of.
          if (recorded().has(`${where.col}/${where.item}`)) pending.set(k, { type, key, where, others: new Map() });
          // (Kept: a later concurrent edit of a third device may start from it.)
          keep.push({ id: idKey(verId(prev)), k, v: rawAt(idKey(verId(prev))) });
          continue;
        }
        const held = closure([curId]).set;
        let deletedVersion: [string, unknown] | null = null;
        if (!prev && !cur.deleted && where.json && TOLD.has(where.col)) {
          // Nothing shown before, yet written over an older version: that one was deleted – an edit made without
          // knowing it. (The deletion taken back has its mark.)
          let first: Y.Item | null = cur;
          let by = curId;
          let was: unknown;
          let here = false;
          let over = '';
          for (let id = cur.origin; first; ) {
            const o: Y.Item | null = id && structAt(doc, id);
            if (!o || !id) break;
            if (id.clock < (tr.beforeState.get(id.client) ?? 0)) {
              was = anc.get(idKey(id));
              here = anc.deletedHere(idKey(id));
              over = idKey(id);
              break;
            }
            by = idKey(id);
            first = o;
            id = id.clock > o.id.clock ? Y.createID(id.client, id.clock - 1) : o.origin;
          }
          // The version the other side had when it deleted the item may be a later one than the edit started from: what
          // it changed there is merged too, and its parts are the ones that went with it.
          let tail: Y.Item | null = cur;
          while (tail && isNew(tail)) tail = tail.left;
          const had = tail && idKey(verId(tail));
          if (had && was !== undefined && (had !== over || !held.has(had))) {
            over = had;
            here = anc.deletedHere(had);
            const last = anc.get(had);
            if (last !== undefined) deletedVersion = [had, last];
          }
          // (Deleted by the other device and back again before a read: what counts is the deletion here.)
          const before = revived.get(`${where.col}/${where.item}`);
          if (was !== undefined && !(before?.here && before.over !== over && held.has(before.over))) revived.set(`${where.col}/${where.item}`, { col: where.col, item: where.item, was, by, over, here });
        }
        // Every version nobody shown holds: those waiting, the one shown before, those that arrived – the last ones.
        const cand = new Map<string, unknown>(waiting?.others);
        if (prev) cand.set(idKey(verId(prev)), valueOf(prev) ?? rawAt(idKey(verId(prev))));
        if (deletedVersion) cand.set(...deletedVersion);
        for (const id of left) cand.set(id, rawAt(id));
        for (const it of added) cand.set(idKey(verId(it)), valueOf(it));
        // (All kept, also one replaced within this delivery: a later concurrent edit may start from it.)
        for (const [id, v] of cand) keep.push({ id, k, v });
        const others = new Map<string, unknown>();
        const covered = new Set(held);
        for (const id of byPlace(type, key, cand.keys())) {
          const v = cand.get(id);
          if (v !== undefined && !covered.has(id) && !(isField(where) && isCleared(where, id))) others.set(id, v);
        }
        if (others.size > 1) {
          // One held by another of them is no edit of its own.
          for (const id of [...others.keys()]) if (others.has(id)) for (const x of closure([id]).set) if (x !== id) others.delete(x);
        }
        // Only versions concerning this device: it wrote one of those the two sides do not share.
        for (const id of [...others.keys()]) {
          if (anc.unknown) break;
          const theirs = closure([id]).set;
          const mine = (a: ReadonlySet<string>, b: ReadonlySet<string>) => [...a].some((x) => !b.has(x) && anc.isMine(x));
          if (!mine(theirs, held) && !mine(held, theirs)) others.delete(id); // the devices that wrote them see to it
        }
        // The types of two alternates taken in at once (#619): each goes with its text, nothing to choose from.
        if (where.field === 'type' && paras.isSwitchType(type as Y.Map<unknown>, curId)) for (const id of [...others.keys()]) if (paras.isSwitchType(type as Y.Map<unknown>, id)) others.delete(id);
        if (!others.size) {
          if (recorded().has(`${where.col}/${where.item}`)) pending.set(k, { type, key, where, others });
          else pending.delete(k);
          continue;
        }
        pending.set(k, { type, key, where, others });
      }
    }
    if (watched) otherWindow(tr);
    if (!doc.store.pendingStructs) early.clear();
    anc.keep(keep);
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    if (tr.local && [...tr.afterState].some(([c, n]) => c === doc.clientID && n > (tr.beforeState.get(c) ?? 0))) anc.wroteAs(doc.clientID);
    if (!tr.local && !origins.includes(tr.origin)) return;
    try {
      look(tr);
    } catch (e) {
      // Never in the way of applying the other device's edits.
      console.error('EZDraft: souběžné úpravy se nepodařilo porovnat', e);
    }
  });
  engine.concurrent = hooks;
  return hooks;
}
