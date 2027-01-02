/**
 * Real-time sync engine on top of Yjs (CRDT).
 *
 * Document layout:
 *  - `blocks`: Y.Array of Y.Map { id, type, text: Y.Text, synopsis, color, dual, img } – the script itself
 *    (`img`: an image paragraph's picture reference, the picture in `img/<address>` – #359, D-177);
 *    text is merged character by character, so two people can type in the same line.
 *  - `f`: shared settings (meta, plot lines, page size, note tags, revision list, scene lock flag)
 *  - `beats`, `acts`, `lanes`, `notes`, `revmarks`, `scenenums`, …: one JSON value per item (last writer wins per item)
 *  - `pord`: places of the items of the Bible, shots, budget, acts, lanes, heading rules, days and breakdown
 *    categories, apart from the records (#287, D-192; `rord` / `word` for research and tasks, D-149 / D-174)
 *
 *  - images of Bible items and beats may be stored apart from their item (`bimg`, `beatimg`, `img` –
 *    doclayout.ts, D-084); `read` joins them back, so the project never sees that layout
 *
 * The editor DOM stays the source of truth locally. A "shadow" copy remembers what was last
 * synchronised, so a local push only sends what the writer actually changed and never reverts
 * a collaborator's edit that has not been shown yet.
 */
import * as Y from 'yjs';
import { OMITTED } from '../scenes';
import type { Gone, PutAway, watchParagraphs } from './paragraphs';
import { putAlts, type PutFrom } from './putalts';
import { boardWorkPartial, workPartial } from '../workdata';
import { chatPartial } from '../chatdata';
import { cleanBlockImage, imageKey, rememberedImage, rememberImage, usedAddresses } from '../scriptimages';
import { keptNoteImages, notePictures } from '../notedoc';
import { type Alt, Block, cleanAlt, DEFAULT_CARD_TYPE, ElementType, ELEMENT_TYPES, LINES_LEVEL, normalizeProject, plotMirror, Project, RW_UNREADABLE, ShootingSchedule, shotsPartial, colorsPartial, researchPartial, altsPartial, stashPartial, branchesPartial, translationsPartial, trId, type Translation, StripItem, CONFLICT_LIMITS, uid } from '../types';
import { valueConflictId, valueHash } from '../conflicts';
import { textDiff } from '../revisions';
import { stashRevKey } from '../stash';
import { shiftStashMarks } from './stashmarks';
import { soundBlock, wellFormed } from '../shorttext';
import { lockToSend } from '../pagelock';
import { flatMarks, groupMarks, noteIds, sameSpans, shift as shiftMarks, shiftMany, sliceSpans, Span, spansRecord } from '../textmarks';
import { insertRuns, newText, placeNotes, pushFormat, readSpans, unionFormat } from './textfmt';
import { charIds, charKey, type CharId, type CharRun, charRuns, convertAll, convertNotes, hasOrphans, leaveNote, type NoteContext, type NoteIndex, noteIndex, notesOfText, rehomeNotes, removeNote, settleOrphans } from './noterecords';
import { carried, type Edits, editsSince } from './twocopies';
import { APP_LEVEL, withWriteLevel, writeLevelOf } from '../caps';
import {
  DEFAULT_IMAGE_MODE,
  IMG_MAP,
  imageAddress,
  imagesByAddress,
  isAddress,
  isImageData,
  REF_COLLECTIONS,
  IMAGE_COLLECTIONS,
  isImageCollection,
  type ImageCollection,
  refCollection,
  refList,
  rotateAddresses,
  validImage,
  type ImageMode,
  GONE_MAP,
  IMG_GRACE_MS,
  LAYOUT_MAP,
  MAX_JOIN_BYTES,
  reinsert,
} from './doclayout';

export const LOCAL_ORIGIN = { local: true };

/** Concurrent edits of one item in a session (#562, D-198) – see `overwrites.ts`. */
export interface ConcurrentHooks {
  /** The conflict records of versions replaced by another device's concurrent edit, against the values shown now. */
  peek(): Map<string, string>;
  /** Merges those versions and writes the records (inside a transaction of the caller's); true = something written. */
  settle(): boolean;
  /**
   * A local edit (`local`) of an item a collaborator changed (`there`) since this session saw it (`seen`; undefined =
   * new on both sides): merged. `done` = called once `value` is written (its records, what the version holds).
   */
  merge(col: string, key: string, seen: string | undefined, local: string, there: string): { value: string; done(): void } | null;
  /**
   * Whether a version of a place waits to be merged with the one shown (no read since): a local edit is merged then even
   * when the value there is the very one this session saw – another version may have the same (a word put back, #695).
   */
  waits(place: string): boolean;
  /**
   * Merges the versions of the paragraph `m` (`id`) not merged yet, before it is moved (#769): the copy is made of
   * what the document has, and what waits here would go with the old one. (Inside the engine's transaction.)
   */
  settleAt(m: Y.Map<unknown>, id: string): void;
  /** The same for a text of an element (`field`, plain): changes at different places of it are both kept (#695). */
  mergeText(m: Y.Map<unknown>, id: string, field: string, seen: string, local: string, there: string): { value: string; done(): void } | null;
  /** Merges the texts of footnotes written at once and not read yet (#791), before their paragraph is put away. */
  mergeNotes(): boolean;
  /** A footnote deleted by the user, who saw `text`: this session's own version of it waiting to be merged is no news. */
  noteDeleted(key: string, text: string): void;
  /** The same for the text of a footnote (`key`, noterecords.ts, #791); null = nothing to merge. */
  mergeNote(key: string, seen: string, local: string, there: string): { value: string; done(): void } | null;
  /** An element's key (`field`) written here over a collaborator's value: called before the write, the result after it. */
  clash(m: Y.Map<unknown>, id: string, field: string, local: string, there: string): () => void;
  /** The records of an edit (`was` -> `now`) of an item the other side deleted (#571, D-199); none = nothing to tell. */
  deletedEdits(col: string, key: string, was: string, now: string): Map<string, string>;
  /** Paragraphs of the script deleted, moved or written over by one who had not seen an edit of them (#577, D-200). */
  paras: ReturnType<typeof watchParagraphs>;
  /** Whether an edit of an item is only a silent one (a position): it brings no deleted item back. */
  silentEdit(col: string, key: string, was: string, now: string): boolean;
  /** Whether a collaborator moved the part deleted here to another whole (a strip to another day) that is there. */
  moved(col: string, seen: string, there: string): boolean;
  /** The records of a value (a metadata field, a setting) cleared here over a collaborator's edit not read yet. */
  cleared(col: string, key: string, seen: string, there: string): Map<string, string>;
  /** Whether a value (an item) missing in the document was only written over by one that has not come yet (#748). */
  awaited(col: string, key: string): boolean;
  /** Marks the fields a local step cleared (merging carries a clearing over to a moved paragraph too, #757). */
  markCleared(tr: Y.Transaction): void;
  /** What the project goes on showing where a text is awaited, by the document's map and key (#757); `commit` = a read. */
  still(commit: boolean): { type: Y.AbstractType<unknown>; key: string; value: unknown }[];
  /**
   * An awaited value about to be cleared here (an item deleted), nothing in the document to delete: the one shown is
   * written first, so that its deletion is one as any other – with its mark, and its parts back with it (#757).
   */
  clearedAwaited(place: string): void;
  /**
   * Marks what a local step deleted, and wrote over a deletion it knew (at its end, inside its transaction).
   * `returned` = the items (`<collection>/<id>`) deleted here since the last read and written again now.
   */
  marks(tr: Y.Transaction, returned?: ReadonlySet<string>): void;
}
export const REMOTE_ORIGIN = { remote: true };

/**
 * Merge conflicts (D-037): the record (`conflicts/<id>`) and its state as marks that are only ever
 * added – `cres/<id>` resolved, `cgone/<id>` deleted. Concurrent writes can't move a state back, and
 * a missing record never deletes anything (they are never in a push's deletions).
 */
export const CONFLICT_COLLECTIONS = ['conflicts', 'cres', 'cgone'] as const;
export const COLLECTIONS = ['beats', 'acts', 'lanes', 'laka', 'bpos', 'btype', 'bedge', 'bscn', 'bchr', 'bseq', 'btag', 'bwork', 'notes', 'revmarks', 'scenenums', 'bible', 'blinks', 'bmark', 'bcat', 'sdays', 'strips', 'budget', 'shots', 'hrule', 'ccol', 'rnote', 'rref', 'rcite', 'rord', 'pord', 'alt', 'wst', 'wmark', 'wtask', 'word', 'stash', 'sblk', 'meta', 'brn', 'tr', 'chat', 'sep', 'scard', 'ecard', ...CONFLICT_COLLECTIONS] as const;

/**
 * The project's metadata in the shared document (#419): one item per field (`meta/title`, `meta/intro` …,
 * the value the field's JSON string) instead of the one value `f/meta`, so concurrent edits of different
 * fields never overwrite each other (the same field: one wins, as any item). Files, merges and
 * `projectEntries` keep `f/meta`; only the document has this layout. An empty optional field = no item.
 */
export function docEntries(e: Map<string, string>, m: object): Map<string, string> {
  if (!e.has('f/meta')) return e;
  const out = new Map(e);
  out.delete('f/meta');
  for (const [k, v] of Object.entries(m)) if (typeof v === 'string') out.set(`meta/${k}`, JSON.stringify(v));
  return out;
}

/** Collections whose entries go with another item: places, links, parts of a whole. */
export const WITH_ITEM = new Set(['laka', 'blinks', 'bmark', 'rcite', 'sblk', 'bpos', 'btype', 'bscn', 'bchr', 'btag', 'bwork', 'bedge', 'bseq', 'strips', 'rord', 'word', 'pord']);
/** Parts naming their item: its collection and the field with its id. */
const PART_OF: Record<string, [string, string]> = { bseq: ['acts', 'a'], strips: ['sdays', 'day'], blinks: ['bible', 'entityId'], bmark: ['bible', 'entityId'], rcite: ['rref', 'ref'], sblk: ['stash', 's'] };
/** The items (`<collection>/<id>`) such an entry goes with. */
export function itemsOf(col: string, key: string, raw: string): string[] {
  const id = key.slice(key.indexOf(':') + 1);
  if (col === 'pord') return [key.replace(':', '/')];
  if (col === 'rord') return [`${key[0] === 'n' ? 'rnote' : key[0] === 'r' ? 'rref' : 'rcite'}/${id}`];
  if (col === 'word') return [`${key[0] === 's' ? 'wst' : 'wtask'}/${id}`];
  if (col === 'bwork') return [`${key[0] === 'c' ? 'beats' : key[0] === 'a' ? 'acts' : 'bseq'}/${id}`];
  if (col === 'laka') return [`lanes/${key}`];
  const by = PART_OF[col];
  if (!by && col !== 'bedge') return [`beats/${key}`];
  try {
    const x = JSON.parse(raw) as Record<string, unknown>;
    return by ? [`${by[0]}/${String(x[by[1]])}`] : [`beats/${String(x.f)}`, ...(x.t === undefined ? [] : [`beats/${String(x.t)}`])];
  } catch {
    return [];
  }
}
/** Whether the scene of the strip `raw` has another strip among `strips` (a scene is in one day). */
export function sceneIn(strips: Iterable<unknown>, raw: string): boolean {
  const scene = (v: unknown): unknown => {
    try {
      return typeof v === 'string' ? (JSON.parse(v) as { sceneId?: unknown }).sceneId : undefined;
    } catch {
      return undefined;
    }
  };
  const id = scene(raw);
  if (typeof id !== 'string' || !id) return false;
  for (const v of strips) if (scene(v) === id) return true;
  return false;
}
/** A split item with the addresses of its pictures (only to compare two versions). */
function withRefs(raw: string, refs: string): string {
  if (!refs) return raw;
  try {
    const list: unknown = JSON.parse(refs);
    return JSON.stringify({ ...(JSON.parse(raw) as object), ...(Array.isArray(list) ? { images: list } : list ? { image: list } : {}) });
  } catch {
    return raw;
  }
}

function blockToMap(b: Block, spans?: readonly Span[]): Y.Map<unknown> {
  const m = new Y.Map<unknown>();
  m.set('id', b.id);
  // Formatting (#353) as attributes of the text (footnotes: `placeNotes` once it is in the document).
  // (Before the type: that way what is typed right after never continues the ids of these characters, `editsSince`.)
  m.set('text', newText(b.text, spans));
  m.set('type', b.type);
  if (b.synopsis) m.set('synopsis', b.synopsis);
  if (b.color) m.set('color', b.color);
  if (b.dual === 1) m.set('dual', 1);
  // An image paragraph's picture (#359, D-177): only the reference – the picture is in `img/<address>`.
  if (b.img && b.type === 'image') m.set('img', stableStringify(b.img));
  return m;
}

/** An element's picture reference as stored (a JSON string); a broken one = none. */
function imgOf(v: unknown): Block['img'] {
  if (typeof v !== 'string') return undefined;
  try {
    return cleanBlockImage(JSON.parse(v));
  } catch {
    return undefined;
  }
}

/** The footnotes of a script (of the elements `of`): id -> text. */
function notesOf(marks: ReadonlyMap<string, readonly Span[]>, of?: readonly Block[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const l of of ? of.map((b) => marks.get(b.id) ?? []) : marks.values()) for (const m of l) if (m.k === 'footnote' && m.n) out.set(m.n.id, m.n.text);
  return out;
}

/** Id of an element of the script array; '' for anything that isn't a proper element (written by a faulty client). */
function blockId(m: unknown): string {
  if (!(m instanceof Y.Map)) return '';
  const id = m.get('id');
  return typeof id === 'string' ? id : '';
}

/** An image paragraph's picture as one comparable string ('' = none). */
function mapImage(m: Y.Map<unknown>): string {
  const img = imgOf(m.get('img'));
  return img ? stableStringify(img) : '';
}

/** The plain text of an element of the script array. */
function mapText(m: Y.Map<unknown>): string {
  const t = m.get('text');
  return t instanceof Y.Text ? t.toString() : typeof t === 'string' ? t : '';
}

function mapToBlock(m: Y.Map<unknown>, still?: ReadonlyMap<string, unknown>): Block {
  const get = (k: string) => m.get(k) ?? still?.get(k);
  const t = get('type') as ElementType;
  const text = m.get('text');
  const b: Block = {
    id: blockId(m),
    type: ELEMENT_TYPES.includes(t) ? t : 'action',
    text: text instanceof Y.Text ? text.toString() : typeof text === 'string' ? text : '',
  };
  const syn = get('synopsis');
  const col = get('color');
  if (typeof syn === 'string' && syn) b.synopsis = syn;
  if (typeof col === 'string' && col) b.color = col;
  // Dual dialogue (#350, D-170): only on a cue.
  if (m.get('dual') === 1 && b.type === 'character') b.dual = 1;
  const img = b.type === 'image' ? imgOf(m.get('img')) : undefined;
  if (img) b.img = img;
  return b;
}

/**
 * JSON with sorted object keys: the same data always gives the same string on every client,
 * otherwise peers would keep "correcting" each other with identical content.
 */
export function stableStringify(v: unknown): string {
  return JSON.stringify(v, (_k, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(
          Object.keys(val as Record<string, unknown>)
            .sort()
            .filter((k) => (val as Record<string, unknown>)[k] !== undefined)
            .map((k) => [k, (val as Record<string, unknown>)[k]]),
        )
      : val,
  );
}

/**
 * Collections of places kept stable (#284, D-149): `rord/<n|r|c>:<id>` = `{ o }` – the place of a research note,
 * source or citation, apart from its record (a move never rewrites a record's content, nor a neighbour's).
 */
export const STABLE_ORDER = ['rord', 'word', 'pord'] as const;
/**
 * Lists kept in a stable order apart from their records (#287, D-192 – as research's): `pord/<col>:<id>` = `{ o }`.
 * A document written before has the place in the record (`o` = 0, 1, 2 …): read as it is and never rewritten –
 * the record keeps its old `o`, a place of its own is written only for an item added or moved (so opening an
 * old document writes nothing, a deletion only the deletion, a move only one place, never a record).
 */
export const RECORD_ORDER = ['bible', 'shots', 'budget', 'acts', 'lanes', 'hrule', 'sdays', 'bcat'] as const;
export type RecordOrderCol = (typeof RECORD_ORDER)[number];
const isRecordOrder = (col: string): col is RecordOrderCol => (RECORD_ORDER as readonly string[]).includes(col);
/** Whether a collection's items have places kept stable: apart (`rord`, `word`, `pord`) or, written before, in the record. */
export const hasStablePlaces = (col: string): boolean => (STABLE_ORDER as readonly string[]).includes(col) || isRecordOrder(col);
/** The key prefix of a research collection's places in `rord`. */
const RORD = { rnote: 'n', rref: 'r', rcite: 'c' } as const;
/** The key prefix of a status' and a task's place in `word` (#348, D-174 – kept stable as research's). */
const WORD = { wst: 's', wtask: 't' } as const;

/**
 * `col/id` -> the item's `o` as the shared document has it (what stable orders keep); for RECORD_ORDER both the
 * place apart (`pord/<col>:<id>`) and the old place in the record (`<col>/<id>`).
 */
export type PrevOrder = ReadonlyMap<string, number>;

/**
 * Of places in a list (-1 = none) those that may stay: the longest run already in order (their indexes) – O(n log n).
 * Of runs of the same length the one that comes first in the new order: of two neighbours that changed places the one
 * now below has moved (#580 – merging a branch counts on it).
 */
function inOrder(at: readonly number[]): Set<number> {
  const tails: number[] = [];
  const link = new Array<number>(at.length).fill(-1);
  for (let i = at.length - 1; i >= 0; i--) {
    const x = at[i];
    if (x < 0) continue;
    let [lo, hi] = [0, tails.length];
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (at[tails[mid]] > x) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) link[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const out = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = link[i]) out.add(i);
  return out;
}

/**
 * Places (`o`) for a list in its order that keep every place they can from `prev` (D-149): the longest run of
 * items whose previous places are still in order keeps them; the others (new, moved, or without a place) get
 * a place between their kept neighbours – so a move rewrites only the moved item, a deletion none, an item
 * added at the end only itself. Ties of equal places are ordered by id (as the document is read). When there
 * is no room between two neighbours (equal or too close), the whole list is numbered again (0, 1, 2 …).
 */
export function stableOrder(col: string, ids: readonly string[], prev?: PrevOrder): number[] {
  const n = ids.length;
  const plain = ids.map((_, i) => i);
  if (!prev || !n) return plain;
  const at = ids.map((id) => prev.get(`${col}/${id}`));
  const before = (i: number, j: number) => at[i]! < at[j]! || (at[i] === at[j] && ids[i] < ids[j]);
  // Longest increasing subsequence (by place, then id) of the items that have a place – O(n log n).
  const tails: number[] = [];
  const link = new Array<number>(n).fill(-1);
  for (let i = 0; i < n; i++) {
    if (at[i] === undefined) continue;
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (before(tails[mid], i)) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) link[i] = tails[lo - 1];
    tails[lo] = i;
  }
  const keep = new Set<number>();
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = link[i]) keep.add(i);
  const out = new Array<number>(n);
  let i = 0;
  while (i < n) {
    if (keep.has(i)) {
      out[i] = at[i]!;
      i++;
      continue;
    }
    let j = i;
    while (j < n && !keep.has(j)) j++;
    const m = j - i;
    const lo = i > 0 ? out[i - 1] : undefined;
    const hi = j < n ? at[j]! : undefined;
    for (let k = 0; k < m; k++) {
      const v = lo !== undefined && hi !== undefined ? lo + ((hi - lo) * (k + 1)) / (m + 1) : lo !== undefined ? lo + k + 1 : hi !== undefined ? hi - (m - k) : k;
      if (!Number.isFinite(v) || (lo !== undefined && !(v > lo)) || (hi !== undefined && !(v < hi)) || (k > 0 && !(v > out[i + k - 1]))) return plain;
      out[i + k] = v;
    }
    i = j;
  }
  return out;
}

/** The places of the stable-order items in parsed entries (`col/id` -> `o`). */
export function orderOf(values: Iterable<[string, unknown]>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [k, v] of values) {
    const col = k.slice(0, k.indexOf('/'));
    if (!hasStablePlaces(col) || !isObj(v)) continue;
    const o = (v as { o?: unknown }).o;
    if (typeof o === 'number' && Number.isFinite(o)) out.set(k, o);
  }
  return out;
}

/**
 * Flattens the non-script project data into "collection/key" -> JSON entries. `prev`: the places the shared
 * document has for the stable-order collections (a sync engine; files and merges number them 0, 1, 2 …).
 */
export function projectEntries(p: Project, prev?: PrevOrder): Map<string, string> {
  const e = new Map<string, string>();
  const s = stableStringify;
  /**
   * A list in a stable order (#287, D-192). Without `prev` (files, merges, a new document) as ever: `o` = 0, 1, 2 …
   * in the record. With it: the record keeps the old `o` the document has (none for a new item), the place is
   * kept stable apart – written only where it is the document's already or differs from the old `o`.
   */
  const ordered = <T extends { id: string }>(col: RecordOrderCol, list: readonly T[], rec: (x: T) => object = (x) => x) => {
    if (!prev) {
      list.forEach((x, i) => e.set(`${col}/${x.id}`, s({ ...rec(x), o: i })));
      return;
    }
    const keys = list.map((x) => `${col}:${x.id}`);
    const at = new Map<string, number>();
    for (const k of keys) {
      const v = prev.get(`pord/${k}`) ?? prev.get(`${col}/${k.slice(col.length + 1)}`);
      if (v !== undefined) at.set(`pord/${k}`, v);
    }
    const o = stableOrder('pord', keys, at);
    list.forEach((x, i) => {
      const old = prev.get(`${col}/${x.id}`);
      e.set(`${col}/${x.id}`, s(old === undefined ? rec(x) : { ...rec(x), o: old }));
      if (prev.has(`pord/${keys[i]}`) || o[i] !== old) e.set(`pord/${keys[i]}`, s({ o: o[i] }));
    });
  };
  const { marks, ...revRest } = p.revisions;
  e.set('f/meta', s(p.meta));
  // The old list of plot lines: derived from the lines (D-132), for older apps (read-only for them).
  e.set('f/plotLines', s(plotMirror(p.beatBoard.lanes)));
  e.set('f/pageSize', s(p.pageSize));
  e.set('f/noteTags', s(p.noteTags));
  e.set('f/rev', s(revRest));
  e.set('f/lock', s(p.sceneLock.locked));
  // Beat Board: every beat, act and lane is its own item (beats are positioned by start / lane).
  for (const b of p.beatBoard.beats) e.set(`beats/${b.id}`, s(b));
  ordered('acts', p.beatBoard.acts);
  // A line's aliases (D-132) apart from the line: an older app rewriting the line (it drops fields it
  // doesn't know) never takes them away. Only for lines that exist – deleting a line deletes them too.
  ordered('lanes', p.beatBoard.lanes, ({ aka: _aka, ...l }) => l);
  for (const l of p.beatBoard.lanes) if (l.aka?.length) e.set(`laka/${l.id}`, s({ a: l.aka }));
  // Canvas: position and card type of a beat are separate items (moving a card, editing its text and
  // changing its type never overwrite each other). Only for beats that exist, so deleting a beat
  // deletes them too, in the same transaction. The default type is never stored.
  const ids = new Set(p.beatBoard.beats.map((b) => b.id));
  const { pos, type } = p.beatBoard.canvas ?? {};
  if (pos) for (const [id, v] of Object.entries(pos)) if (ids.has(id)) e.set(`bpos/${id}`, s({ x: v.x, y: v.y }));
  if (type) for (const [id, t] of Object.entries(type)) if (ids.has(id) && t !== DEFAULT_CARD_TYPE) e.set(`btype/${id}`, s({ t }));
  // Causal links (D-111): only links whose cards exist – deleting a card deletes its links.
  const links = p.beatBoard.canvas?.links;
  if (links) for (const [id, l] of Object.entries(links)) if (ids.has(l.f) && (l.t === undefined || ids.has(l.t))) e.set(`bedge/${id}`, s(l));
  // Further scenes of a card (D-112): apart from the beat; only for cards that exist.
  const more = p.beatBoard.canvas?.scenes;
  if (more) for (const [id, list] of Object.entries(more)) if (ids.has(id) && list.length) e.set(`bscn/${id}`, s({ s: list }));
  // Chronology of the story (D-119): a card's order key and label, apart from the beat; only for cards that exist.
  const chrono = p.beatBoard.canvas?.chrono;
  if (chrono) for (const [id, c] of Object.entries(chrono)) if (ids.has(id)) e.set(`bchr/${id}`, s(c.l ? { o: c.o, l: c.l } : { o: c.o }));
  // Sequences of acts (D-142): one item each, apart from the acts; only for acts that exist – deleting an
  // act deletes its sequences too.
  const actIds = new Set(p.beatBoard.acts.map((a) => a.id));
  const seq = p.beatBoard.canvas?.seq;
  if (seq) for (const [id, q] of Object.entries(seq)) if (actIds.has(q.a)) e.set(`bseq/${id}`, s(q.n ? { a: q.a, s: q.s, l: q.l, n: q.n } : { a: q.a, s: q.s, l: q.l }));
  // Tags of cards (D-143): one item per card, apart from the beat; only for cards that exist.
  const tags = p.beatBoard.canvas?.tags;
  if (tags) for (const [id, t] of Object.entries(tags)) if (ids.has(id)) e.set(`btag/${id}`, s(t));
  // Marks of cards, acts and sequences (#348, D-174): one item each; only for items that exist (as tags).
  const work = p.beatBoard.canvas?.work;
  if (work) {
    for (const [k, m] of Object.entries(work)) {
      const id = k.slice(2);
      const there = k[0] === 'c' ? ids.has(id) : k[0] === 'a' ? actIds.has(id) : !!seq?.[id] && actIds.has(seq[id].a);
      if (there) e.set(`bwork/${k}`, s(m));
    }
  }
  for (const n of p.notes) e.set(`notes/${n.id}`, s(n));
  for (const [id, m] of Object.entries(marks)) e.set(`revmarks/${id}`, s(m));
  for (const [id, n] of Object.entries(p.sceneLock.numbers)) e.set(`scenenums/${id}`, s(n));
  ordered('bible', p.bible.entities);
  for (const l of p.bible.links) e.set(`blinks/${l.id}`, s(l));
  // Scene breakdown (D-171): a mark of text one item each, an own category one item each (its place in `o`).
  for (const m of p.bible.marks ?? []) e.set(`bmark/${m.id}`, s(m));
  ordered('bcat', p.bible.cats ?? []);
  e.set('f/budgetCur', s(p.budget.currency));
  ordered('budget', p.budget.items);
  // Shot list (#271, D-144): one item per shot, its position in `o`; an unknown list writes nothing.
  ordered('shots', p.shots ?? []);
  if (p.shotOpts) e.set('f/shotOpts', s(p.shotOpts));
  // Target page count and fitted layout (#281, D-148): one setting; none = no target, the standard.
  if (p.pageLayout) e.set('f/pageLayout', s(p.pageLayout));
  // Locked pages (#345, D-169): one setting; none = unlocked.
  if (p.pageLock) e.set('f/pageLock', s(p.pageLock));
  // Colours of the script (#278, D-147): a heading rule one item each (its place in `o` – two people adding
  // rules never overwrite each other), a character's own colour one item each; unknown colours write nothing.
  ordered('hrule', p.scriptColors?.rules ?? []);
  for (const [k, c] of Object.entries(p.scriptColors?.chars ?? {})) e.set(`ccol/${k}`, s({ c }));
  // Research (#284, D-149): a note, a source, a citation one item each; its place one item of `rord`, kept
  // stable (a move or a deletion never rewrites a record – a collaborator's edit of any note stays; at most
  // the places of moved items are written); the style one setting; unknown research writes nothing.
  const r = p.research;
  if (r) {
    for (const [col, list] of [['rnote', r.notes], ['rref', r.refs], ['rcite', r.cites]] as const) {
      const keys = list.map((x) => `${RORD[col]}:${x.id}`);
      const o = stableOrder('rord', keys, prev);
      list.forEach((x, i) => {
        e.set(`${col}/${x.id}`, s(x));
        e.set(`rord/${keys[i]}`, s({ o: o[i] }));
      });
    }
    if (r.style) e.set('f/rstyle', s(r.style));
  }
  // Assignments, statuses and tasks (#348, D-174): a status, a mark, a task one item each; the places of
  // statuses and tasks kept stable in `word` (as research's); an unknown section writes nothing.
  const w = p.work;
  if (w) {
    for (const [col, list] of [['wst', w.statuses], ['wtask', w.tasks]] as const) {
      const keys = list.map((x) => `${WORD[col]}:${x.id}`);
      const o = stableOrder('word', keys, prev);
      list.forEach((x, i) => {
        const { id: _id, ...rest } = x;
        e.set(`${col}/${x.id}`, s(rest));
        e.set(`word/${keys[i]}`, s({ o: o[i] }));
      });
    }
    for (const [k, m] of Object.entries(w.marks)) e.set(`wmark/${k}`, s(m));
  }
  // Paragraph alternates (#346, D-172): one item each (its place among the paragraph's in `o`); switching
  // rewrites only the alternate taken in; unknown alternates write nothing.
  for (const a of p.alts ?? []) e.set(`alt/${a.id}`, s(a));
  // Stash (#355, D-173): an item one record, each of its paragraphs one record (`s` = its item, `o` = its
  // place) – two people editing different paragraphs of one item never overwrite each other; unknown writes nothing.
  for (const x of p.stash?.items ?? []) e.set(`stash/${x.id}`, s(x));
  for (const x of p.stash?.paras ?? []) e.set(`sblk/${x.id}`, s(x));
  // Branches of the project (#358, D-179): one record each; unknown branches write nothing.
  for (const x of p.branches ?? []) e.set(`brn/${x.id}`, s(x));
  // A TV season / an episode (#361, D-180): the ids once, one record per made episode and per linked card.
  if (p.season) {
    e.set('f/season', s({ id: p.season.id }));
    for (const [k, at] of Object.entries(p.season.eps)) e.set(`sep/${k}`, s({ at }));
    for (const [k, c] of Object.entries(p.season.cards)) e.set(`scard/${k}`, s(c));
  }
  if (p.episode) {
    const { cards, ...link } = p.episode;
    e.set('f/episode', s(link));
    for (const [k, c] of Object.entries(cards)) e.set(`ecard/${k}`, s(c));
  }
  // Translations (#360, D-181): one record per paragraph and language (`<lang>:<paragraph id>`) – two people
  // translating different paragraphs never overwrite each other; unknown translations write nothing.
  for (const x of p.translations ?? []) e.set(`tr/${x.id}`, s(x));
  // The chat (#357, D-182): a message one record; the options one setting; an unknown chat writes nothing.
  for (const x of p.chat ?? []) e.set(`chat/${x.id}`, s(x));
  if (p.chatOpts) e.set('f/chatOpts', s(p.chatOpts));
  // Schedule: days and strips are separate items (strip = its day + position), so two people
  // moving different strips at the same time never overwrite each other.
  ordered('sdays', p.schedule.days, (d) => ({ id: d.id, date: d.date, title: d.title, callTime: d.callTime, notes: d.notes }));
  p.schedule.days.forEach((d) => {
    d.items.forEach((it, j) => {
      const { rank, ...rest } = it;
      e.set(`strips/${it.id}`, s({ ...rest, day: d.id, o: rank ?? j + 1 }));
    });
  });
  for (const c of p.mergeConflicts ?? []) {
    if (c.state === 'gone') {
      e.set(`cgone/${c.id}`, s({}));
      // The chosen version of a deleted record (D-065) – in its resolved mark (marks only added).
      if (c.res?.chosen) e.set(`cres/${c.id}`, s({ chosen: c.res.chosen }));
      continue;
    }
    const { id: _id, state, res, ...content } = c;
    e.set(`conflicts/${c.id}`, s(content));
    if (state === 'resolved') e.set(`cres/${c.id}`, s(res ?? {}));
  }
  return e;
}

type DayEntry = { id: string; date: string; title: string; callTime?: string; notes?: string; o?: number };

function readSchedule(days: DayEntry[], strips: (StripItem & { day: string; o?: number })[]): ShootingSchedule {
  const byOrder = (a: { o?: number; id: string }, b: { o?: number; id: string }) => (a.o ?? 0) - (b.o ?? 0) || (a.id < b.id ? -1 : 1);
  const seen = new Set<string>();
  return {
    days: days.sort(byOrder).map((d) => ({
      id: d.id,
      date: d.date ?? '',
      title: d.title ?? '',
      callTime: d.callTime ?? '',
      notes: d.notes ?? '',
      items: strips
        .filter((x) => x.day === d.id)
        .sort(byOrder)
        .map(({ day: _d, o, ...it }) => ({ ...it, rank: o }) as StripItem)
        // the same scene moved into two days by two people at once: keep it once
        .filter((it) => !it.sceneId || (!seen.has(it.sceneId) && !!seen.add(it.sceneId))),
    })),
  };
}

/**
 * Reading the shared document failed for a reason other than a broken entry (those are skipped).
 * Thrown instead of being swallowed; the engine keeps its previous synchronised state, so the next
 * read / push works from consistent data.
 */
export class SyncReadError extends Error {
  constructor(cause: unknown) {
    super(`Synchronizovaná data se nepodařilo načíst: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'SyncReadError';
    (this as { cause?: unknown }).cause = cause;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function splitKey(k: string): [string, string] {
  const i = k.indexOf('/');
  return [k.slice(0, i), k.slice(i + 1)];
}

/** What a read learned about the split images (committed with the read). */
interface ImageState {
  /** Item key ('bible/<id>', 'beats/<id>') -> its references as the document has them. */
  refs: Map<string, string[]>;
  /** References that could not be resolved (no valid image, not in the local project), with their position. */
  unresolved: Map<string, { pos: number; h: string }[]>;
  /** Images the document lacks (or has damaged), taken from the local project – written back by the next push. */
  repairs: Map<string, string>;
  /** Seen unused at this read (phase 2 removes them when still unused at its write). */
  orphanImgs: Set<string>;
  orphanRefs: Set<string>;
}
const noImages = (): ImageState => ({ refs: new Map(), unresolved: new Map(), repairs: new Map(), orphanImgs: new Set(), orphanRefs: new Set() });

/**
 * The lowest app level that may write a shared document (#140: `f/rw`, a JSON integer 1…1000; missing = 1,
 * anything else = RW_UNREADABLE – a newer app's).
 */
/** An element's type, synopsis and colour as one value (#140). */
const metaOf = (b: Block) => `${b.type}\u0000${b.synopsis ?? ''}\u0000${b.color ?? ''}\u0000${b.dual === 1 ? '1' : ''}\u0000${imageKey(b.img)}`;

export function docWriteLevel(doc: Y.Doc): number {
  const f = doc.getMap<unknown>('f');
  if (!f.has('rw')) return 1;
  const v = f.get('rw');
  // Not the JSON text this app writes (a faulty client): as damaged – read() sees it the same (G4).
  if (typeof v !== 'string') return RW_UNREADABLE;
  try {
    return levelValue(JSON.parse(v));
  } catch {
    return RW_UNREADABLE; // damaged
  }
}

/** A parsed `f/rw` as a write level (see docWriteLevel). */
const levelValue = (n: unknown): number => (typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 1000 ? n : RW_UNREADABLE);

/** Of two copies of a paragraph the one written into (`copy` = the second one) since both were `start`. */
interface Written {
  copy: boolean;
  start: string;
  edits: Edits;
  /** Nothing of `start` is missing but what the user deleted: it is known to be the same text. */
  sure: boolean;
}

export class SyncEngine {
  readonly doc = new Y.Doc();
  private img: ImageState = noImages();
  /** Validated images by address; an image is checked again only when its stored string changed. */
  private checked = new Map<string, string>();
  /** Addresses this engine already wrote back once (repairs are not repeated). */
  private repaired = new Set<string>();
  /** Time for the image cleanup's grace period (tests set it). */
  clock: () => number = () => Date.now();

  /** `mode`: how images are written (doclayout.ts) – merges always inline. */
  constructor(readonly mode: ImageMode = DEFAULT_IMAGE_MODE) {}
  private shadowText = new Map<string, string>();
  /** The shared text each of them was read from (its id): another one there = a collaborator took an alternate in (#619). */
  private shadowItem = new Map<string, string>();
  /**
   * Formatting of each element (#353) as the local editor last agreed with it (read or pushed), with the text it
   * fits: only what the user changed against it is written, so a collaborator's formatting is never reverted. `r`: the
   * ids of the characters of that text (a character is found by them whatever collaborators typed around it).
   */
  private shadowFmt = new Map<string, { t: string; s: Span[]; r?: readonly CharRun[] }>();
  /** The footnotes the local project had when it last agreed with the document (#596): id -> text. */
  private shadowNotes = new Map<string, string>();
  /** Footnotes that left the local project with their paragraph, not deleted themselves (Zpět may bring them back). */
  private awayNotes = new Map<string, string>();
  /** Whether the last read found footnotes known only by their place (`settleOrphans`). */
  private orphans = false;
  /** Type, synopsis and colour of each element as last read or pushed (#140: `differsFromRead`). */
  private shadowMeta = new Map<string, string>();
  /**
   * Nothing is written here any more (#140: a newer app writes the document): reading doesn't remove
   * duplicated elements either – that would be a write of this session.
   */
  noWrites = false;
  /** Concurrent edits of one item (#562): set by a session that may write (`watchOverwrites`); none = as before. */
  concurrent: ConcurrentHooks | null = null;
  /** The raw value of each item as the project here last had it – read or pushed (#562: has a collaborator changed it since?). */
  private docSeen = new Map<string, string>();
  /** The same of the items deleted here since that read (taken back before the next one, they are merged against it). */
  private goneSeen = new Map<string, string>();
  /**
   * Entries this session wrote since its last read (#573): they are its project's own, so their absence is a deletion
   * also in a section still marked partial (its first item was made here, in a project that had none).
   */
  private wrote = new Set<string>();
  private shadowOrder = '';
  private shadowIds = new Set<string>();
  private shadowKV = new Map<string, string>();
  /** Places of the stable-order items in the shadow (parsed once per changed entry). */
  private shadowO = new Map<string, { raw: string; o: number | undefined }>();
  /**
   * Records of the stable lists this session has seen in the document (#287, D-192): only the place of one of them
   * can be left over from a deletion – a record not seen yet may still be on its way (its place came first).
   */
  private seenRec = new Set<string>();
  /** Parsed entries by key; an entry is parsed again only when its JSON text changed. */
  private parsed = new Map<string, { raw: string; value: unknown }>();
  /**
   * D-132: a document below one list of lines – the entries only the join (as read here) differs in from
   * it. They are written (with `f/rw` 5) only along with the first real edit of this session.
   */
  private joinOnly = new Map<string, string>();
  /**
   * #419: a document with the old one-value `f/meta` – the field items its conversion writes. Written (and
   * `f/meta` deleted) in one transaction only along with the first real edit: opening writes nothing.
   */
  private metaJoin: Map<string, string> | null = null;
  /** Whether the user's script edits were written in this session (pushBlocks). */
  private edited = false;

  get blocks(): Y.Array<Y.Map<unknown>> {
    return this.doc.getArray<Y.Map<unknown>>('blocks');
  }

  private map(name: string): Y.Map<string> {
    return this.doc.getMap<string>(name);
  }

  /** Fills an empty document from a local project (creating a cloud project / hosting a session). */
  seed(p: Project) {
    this.doc.transact(() => {
      this.raiseWriteLevel(p); // #140, D-185: the format number of this app
      const marks = groupMarks(p.textMarks);
      this.blocks.push(p.blocks.map((b) => blockToMap(soundBlock(b), marks.get(b.id))));
      if (p.textMarks?.some((m) => m.kind === 'footnote')) this.blocks.forEach((m) => placeNotes(m.get('text'), marks.get(blockId(m))));
      this.writeScriptImages([...p.blocks, ...(p.stash?.paras ?? []), ...notePictures(p.research?.notes)], p.scriptImages, true);
      for (const [k, v] of docEntries(projectEntries(p), p.meta)) {
        const [col, key] = splitKey(k);
        if (isImageCollection(col) && this.writeSplit(col, key, v)) continue;
        this.map(col).set(key, v);
      }
    }, LOCAL_ORIGIN);
    this.read(p);
  }

  isEmpty(): boolean {
    return this.blocks.length === 0;
  }

  /**
   * Parses the JSON of every entry. Unchanged entries come from the cache (big entries such as
   * Bible images are not parsed again on every remote update); changed ones are parsed again and
   * removed keys leave the cache. An entry whose JSON is broken is left out (`undefined`).
   */
  private parseEntries(kv: Map<string, string>): Map<string, unknown> {
    const out = new Map<string, unknown>();
    for (const [k, raw] of kv) {
      const hit = this.parsed.get(k);
      if (hit && hit.raw === raw) {
        out.set(k, hit.value);
        continue;
      }
      try {
        const value: unknown = JSON.parse(raw);
        this.parsed.set(k, { raw, value });
        out.set(k, value);
      } catch {
        // A single broken entry (e.g. written by a faulty or malicious client) is skipped.
        this.parsed.delete(k);
      }
    }
    for (const k of [...this.parsed.keys()]) if (!kv.has(k)) this.parsed.delete(k);
    return out;
  }

  /**
   * Builds the project from the shared document, validates it like a project file
   * (`normalizeProject`) and marks it as synchronised.
   *
   * Collaborators' data is never trusted: broken JSON entries are skipped, the id of every item is
   * the key it is stored under, and everything goes through the same validation as a file from disk.
   * Validation only affects the local copy – it never rewrites or deletes entries in the shared
   * document (see `shadowKV` below). Unexpected errors throw `SyncReadError` and leave the previous
   * synchronised state untouched.
   */
  read(base: Project, commit = true): Project {
    // A peek (commit false) changes nothing: no dedupe, the synchronised state stays as it was.
    if (commit && !this.noWrites) {
      this.dedupe();
      this.writeOverwrites();
    }
    // Elements without an id are left out (an id made up here would differ on every device).
    // Duplicates left in the document (read-only, nothing removed there, #140): only the first is shown.
    const seenIds = new Set<string>();
    const fmt = new Map<string, Span[]>();
    const chars = new Map<string, readonly CharRun[]>();
    const items = new Map<string, string>();
    const notes = noteIndex(this.doc);
    // (Nobody cleared these: what the project had stays there until the text written over it comes, #757.)
    const still = this.stillShown(commit);
    const blocks = this.blocks
      .toArray()
      .filter((m) => {
        const id = blockId(m);
        if (!id || seenIds.has(id)) return false;
        seenIds.add(id);
        return true;
      })
      .map((m) => {
        const b = mapToBlock(m, still.get(m));
        const yt = m.get('text');
        fmt.set(b.id, readSpans(yt, notes));
        if (commit && yt instanceof Y.Text) chars.set(b.id, charRuns(yt));
        if (commit) items.set(b.id, itemKey(yt));
        return b;
      });

    const kv = new Map<string, string>();
    const f = this.map('f');
    for (const [k, v] of f.entries()) if (typeof v === 'string') kv.set(`f/${k}`, v);
    for (const col of [...COLLECTIONS, ...REF_COLLECTIONS]) for (const [k, v] of this.map(col).entries()) if (typeof v === 'string') kv.set(`${col}/${k}`, v);
    if (still.size) for (const col of ['f', ...COLLECTIONS]) for (const [k, v] of still.get(this.map(col)) ?? []) if (typeof v === 'string' && !kv.has(`${col}/${k}`)) kv.set(`${col}/${k}`, v);

    let result: Project;
    let twins: { shown: Twins; inScript: Twins };
    let hasActsOrLanes: boolean;
    let values: Map<string, unknown>;
    let images: ImageState;
    let places = new Map<string, number>();
    let entries = new Map<string, string>();
    let level = 1;
    try {
      values = this.parseEntries(kv);
      twins = this.hideTwins(kv, values);
      images = this.joinImages(kv, values, base);
      const get = (k: string, d: unknown): unknown => (values.has(k) ? values.get(k) : d);
      /** Items of a collection; the id is always the key the item is stored under. */
      const items = <T>(col: string): T[] => {
        const out: T[] = [];
        for (const [k, v] of values) if (k.startsWith(col + '/') && isObj(v)) out.push({ ...v, id: k.slice(col.length + 1) } as T);
        return out;
      };
      /**
       * The place of an item of a stable list (#287, D-192): its own (`pord`), else the old one in the record (a
       * document written before); none (edited while a collaborator deleted it – the place went) = last.
       */
      const placeIn = (col: RecordOrderCol, x: { id: string; o?: unknown }) => {
        const own = (values.get(`pord/${col}:${x.id}`) as { o?: unknown } | undefined)?.o;
        const o = typeof own === 'number' && Number.isFinite(own) ? own : x.o;
        return typeof o === 'number' && Number.isFinite(o) ? o : Infinity;
      };
      const ordered = <T extends { id: string; o?: unknown }>(col: RecordOrderCol) =>
        items<T>(col)
          .map((x) => ({ x, o: placeIn(col, x) }))
          .sort((a, b) => (a.o === b.o ? 0 : a.o < b.o ? -1 : 1) || (a.x.id < b.x.id ? -1 : 1))
          .map(({ x: { o: _o, ...x } }) => x);
      /**
       * Research items in their places (`rord`, D-149). An item without a place (edited while a collaborator
       * deleted it – the edit keeps it, its place went) comes last, by id: never jumping to the top.
       */
      const placeOf = (v: unknown) => {
        const o = (v as { o?: unknown } | undefined)?.o;
        return typeof o === 'number' && Number.isFinite(o) ? o : Infinity;
      };
      const placed = <T extends { id: string }>(col: keyof typeof RORD | keyof typeof WORD) =>
        items<T>(col)
          .map((x) => ({ x, o: placeOf(values.get(col in WORD ? `word/${WORD[col as keyof typeof WORD]}:${x.id}` : `rord/${RORD[col as keyof typeof RORD]}:${x.id}`)) }))
          .sort((a, b) => (a.o === b.o ? 0 : a.o < b.o ? -1 : 1) || (a.x.id < b.x.id ? -1 : 1))
          .map(({ x }) => { const { o: _o, ...rest } = x as T & { o?: unknown }; return rest as T; });
      const acts = ordered<Project['beatBoard']['acts'][number] & { o?: unknown }>('acts');
      const aliases = new Map(items<{ id: string; a?: unknown }>('laka').map((x) => [x.id, x.a]));
      const lanes = ordered<Project['beatBoard']['lanes'][number] & { o?: unknown }>('lanes').map((l) =>
        aliases.has(l.id) ? { ...l, aka: aliases.get(l.id) as string[] } : l,
      );
      hasActsOrLanes = acts.length > 0 || lanes.length > 0;
      const beats = items<Project['beatBoard']['beats'][number]>('beats').sort(
        (a, b) => (typeof a.start === 'number' ? a.start : 0) - (typeof b.start === 'number' ? b.start : 0) || (a.id < b.id ? -1 : 1),
      );
      const marks: Record<string, unknown> = {};
      const numbers: Record<string, unknown> = {};
      for (const [k, v] of values) {
        if (k.startsWith('revmarks/')) marks[k.slice(9)] = v;
        else if (k.startsWith('scenenums/')) numbers[k.slice(10)] = v;
      }
      const rev = get('f/rev', null);
      const days = items<DayEntry>('sdays');
      // Conflicts: a record, plus marks of its later states (the latest mark wins).
      const cids = new Set<string>();
      // A record counts when it can be read; a state mark by being there at all.
      for (const k of values.keys()) if (k.startsWith('conflicts/')) cids.add(k.slice(10));
      for (const k of kv.keys()) for (const col of ['cres', 'cgone']) if (k.startsWith(col + '/')) cids.add(k.slice(col.length + 1));
      const mergeConflicts = [...cids].map((id) => {
        const rec = values.get(`conflicts/${id}`);
        const res = values.get(`cres/${id}`);
        // A mark counts by being there (even if its value can't be read).
        const state = kv.has(`cgone/${id}`) ? 'gone' : kv.has(`cres/${id}`) ? 'resolved' : 'open';
        return { ...(isObj(rec) ? rec : {}), id, state, ...(state !== 'open' && isObj(res) ? { res } : {}) };
      });
      const strips = items<StripItem & { day: string; o?: number }>('strips').filter((s) => typeof s.day === 'string');

      // Raw project in the same shape as a project file -> the same validation as a file from disk.
      // The document's write level (#140), from the entries already parsed (missing = 1, unreadable = newer).
      level = !f.has('rw') ? 1 : values.has('f/rw') ? levelValue(values.get('f/rw')) : RW_UNREADABLE;
      // One list of lines (D-132): joined the same way on every client – how only by the document's level.
      const linesMigrated = level >= LINES_LEVEL;
      result = normalizeProject({
        format: 'aidraft',
        version: 1,
        blocks: blocks.length ? blocks : base.blocks,
        // Formatting (#353): validated like a file's (`cleanTextMarks`).
        textMarks: blocks.length ? flatMarks(fmt, blocks) : base.textMarks,
        // #419: the field items over the old one value (a document not converted yet has only `f/meta`).
        meta: ((fields) => (fields.length ? { ...((x) => (isObj(x) ? x : {}))(get('f/meta', null)), ...Object.fromEntries(fields) } : get('f/meta', base.meta)))(
          [...values].filter(([k, v]) => k.startsWith('meta/') && typeof v === 'string').map(([k, v]) => [k.slice(5), v]),
        ),
        // Never the local project's (G4): the join must come out the same on every client – none = the defaults.
        plotLines: get('f/plotLines', []),
        pageSize: get('f/pageSize', base.pageSize),
        noteTags: get('f/noteTags', base.noteTags),
        notes: items('notes'),
        // Old documents (freeform canvas, no acts / lanes) are converted the same way on every client.
        beatBoard: {
          acts: acts.length ? acts : undefined,
          lanes: lanes.length ? lanes : undefined,
          beats,
          // Always known here (objects, possibly empty): the document is the shared truth.
          canvas: {
            pos: Object.fromEntries(items<{ id: string }>('bpos').map(({ id, ...v }) => [id, v])),
            type: Object.fromEntries(items<{ id: string; t?: unknown }>('btype').map((x) => [x.id, x.t])),
            links: Object.fromEntries(items<{ id: string }>('bedge').map(({ id, ...v }) => [id, v])),
            scenes: Object.fromEntries(items<{ id: string; s?: unknown }>('bscn').map((x) => [x.id, x.s])),
            chrono: Object.fromEntries(items<{ id: string }>('bchr').map(({ id, ...v }) => [id, v])),
            seq: Object.fromEntries(items<{ id: string }>('bseq').map(({ id, ...v }) => [id, v])),
            tags: Object.fromEntries(items<{ id: string }>('btag').map(({ id, ...v }) => [id, v])),
            work: Object.fromEntries(items<{ id: string }>('bwork').map(({ id, ...v }) => [id, v])),
          },
          view: base.beatBoard.view,
        },
        revisions: { ...(isObj(rev) ? rev : {}), marks },
        sceneLock: { locked: get('f/lock', false) === true, numbers },
        bible: {
          entities: ordered('bible'),
          links: items('blinks'),
          marks: items<{ id: string }>('bmark').sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)), // one order on every replica
          cats: ordered('bcat'),
        },
        budget: { currency: get('f/budgetCur', base.budget.currency), items: ordered('budget') },
        // Always known here (the document is the shared truth – D-144).
        shots: ordered('shots'),
        shotOpts: get('f/shotOpts', undefined),
        pageLayout: get('f/pageLayout', undefined),
        pageLock: get('f/pageLock', undefined),
        // Always known here (the document is the shared truth – D-147).
        scriptColors: {
          rules: ordered<{ id: string; o?: unknown }>('hrule'),
          chars: Object.fromEntries(items<{ id: string; c?: unknown }>('ccol').map((x) => [x.id, x.c])),
        },
        // Always known here (the document is the shared truth – D-149).
        research: {
          notes: placed('rnote'),
          refs: placed('rref'),
          cites: placed('rcite'),
          style: get('f/rstyle', undefined),
        },
        // Always known here (the document is the shared truth – D-174).
        work: {
          statuses: placed('wst'),
          marks: Object.fromEntries(items<{ id: string }>('wmark').map(({ id, ...v }) => [id, v])),
          tasks: placed('wtask'),
        },
        // Known here (the document is the shared truth – D-172); a project that never had any stays without the section.
        alts: ((a) => (a.length || base.alts ? a : undefined))(items('alt')),
        // The pictures of the image paragraphs (#359, D-177): from `img/<address>`, else this window's own copy.
        // Research notes' pictures (#352 part B) too: one map of the project's pictures.
        scriptImages: this.scriptImagesOf([...blocks, ...items<Pick<Block, 'type' | 'img'>>('sblk'), ...notePictures(items<{ text?: unknown }>('rnote'))], base, images.repairs),
        // The stash (D-173): known here as alternates are; a project that never had one stays without it.
        stash: ((it, pa) => (it.length || pa.length || base.stash ? { items: it, paras: pa } : undefined))(items('stash'), items('sblk')),
        // Branches (D-179): known here as alternates are; a project that never had one stays without them.
        branches: ((b) => (b.length || base.branches ? b : undefined))(items('brn')),
        // A season / an episode (D-180): known when the document has its ids.
        season: ((f) => (isObj(f) ? { ...f, eps: Object.fromEntries(items<{ id: string; at?: unknown }>('sep').map((x) => [x.id, x.at])), cards: Object.fromEntries(items<{ id: string }>('scard').map(({ id, ...c }) => [id, c])) } : undefined))(get('f/season', undefined)),
        episode: ((f) => (isObj(f) ? { ...f, cards: Object.fromEntries(items<{ id: string }>('ecard').map(({ id, ...c }) => [id, c])) } : undefined))(get('f/episode', undefined)),
        // Translations (D-181): known here as alternates are; a project that never had one stays without them.
        // Only a record stored under its own key (`<lang>:<paragraph>`) – never two of one paragraph – by key.
        translations: ((t) => (t.length || base.translations ? t : undefined))(
          items<Translation>('tr')
            .filter((x) => typeof x.l === 'string' && typeof x.b === 'string' && x.id === trId(x.l, x.b))
            .sort((a, b) => (a.id < b.id ? -1 : 1)),
        ),
        // The chat (D-182): known here as branches are; a project that never had any stays without it.
        chat: ((c) => (c.length || base.chat ? c : undefined))(items('chat')),
        chatOpts: get('f/chatOpts', undefined),
        schedule: readSchedule(
          days.map((d) => ({ ...d, o: placeIn('sdays', d) })),
          strips.map((s) => ({ ...s, o: typeof s.o === 'number' && Number.isFinite(s.o) ? s.o : undefined })),
        ),
        mergeConflicts,
        // Local, never synchronised: where the project lives and its revision stamp – raised to the
        // document's write level (#140), so a file saved from it keeps it.
        share: base.share,
        // This project as a branch of another (D-179): the file's own, never synchronised.
        branch: base.branch,
        rev: withWriteLevel(base.rev, level),
      }, { linesMigrated });
      // Inside the try: a project too large to serialise is a read error, never an uncaught one (G4 Z1).
      if (commit) entries = docEntries(projectEntries(result, (places = orderOf(values))), result.meta);
    } catch (e) {
      throw new SyncReadError(e);
    }

    if (!commit) return result;
    // Commit the synchronised state only after everything above succeeded.
    this.altTwins = twins.shown;
    this.altInScript = twins.inScript;
    this.img = images;
    rotateAddresses();
    this.shadowText = new Map(blocks.map((b) => [b.id, b.text]));
    this.shadowItem = items;
    // The VALIDATED formatting (what the editor gets): over the limits the rest stays in the document untouched.
    const kept = groupMarks(result.textMarks);
    this.shadowFmt = new Map(blocks.map((b) => [b.id, { t: b.text, s: kept.get(b.id) ?? [], r: chars.get(b.id) }]));
    this.shadowNotes = notesOf(kept);
    this.orphans = hasOrphans(notes);
    this.shadowMeta = new Map(blocks.map((b) => [b.id, metaOf(b)]));
    this.shadowIds = new Set(blocks.map((b) => b.id));
    this.shadowOrder = blocks.map((b) => b.id).join('\n');
    // Shadow = the VALIDATED value of every entry the document has. pushData writes only what the
    // local user changed compared to it, so validation never rewrites a collaborator's entry and an
    // entry that was left out (broken / invalid) is neither rewritten nor deleted. Entries missing
    // in the document are not in the shadow and get written, as before.
    const shadow = new Map<string, string>();
    // (One whose text is still to come too: the empty value shown meanwhile is nobody's edit, #748.)
    for (const [k, v] of entries) if (kv.has(k) || this.concurrent?.awaited(...splitKey(k))) shadow.set(k, v);
    // A research item without its place (a concurrent deletion of the place, D-149): its place as read here
    // counts as the document's – nothing is written for it and nothing is reported as not sent.
    for (const [k, v] of entries) {
      if (k.startsWith('pord/') && !kv.has(k)) {
        // … as an item of a stable list without its place (#287, D-192).
        if (kv.has(k.slice(5).replace(':', '/'))) shadow.set(k, v);
        continue;
      }
      if (!(k.startsWith('rord/') || k.startsWith('word/')) || kv.has(k)) continue;
      const [kind, id] = [k.slice(5, 6), k.slice(7)];
      const col = k.startsWith('word/') ? (kind === 's' ? 'wst' : 'wtask') : kind === 'n' ? 'rnote' : kind === 'r' ? 'rref' : 'rcite';
      if (kv.has(`${col}/${id}`)) shadow.set(k, v);
    }
    // Exception: an old document (freeform Beat Board, no acts / lanes yet) is upgraded on purpose,
    // identically on every client: its old beats keep their old value in the shadow, so the converted
    // beats are written, and act banners (now acts, no longer beats) are removed. Only entries that
    // really are old-format beats – a broken entry is still neither rewritten nor deleted.
    if (!hasActsOrLanes) {
      for (const [k, v] of values) if (k.startsWith('beats/') && isObj(v) && 'kind' in v) shadow.set(k, kv.get(k)!);
    }
    // #419: an old `f/meta` stays in the shadow (the conversion deletes it); the field items are its conversion.
    this.metaJoin = null;
    if (kv.has('f/meta')) {
      shadow.set('f/meta', kv.get('f/meta')!);
      this.metaJoin = new Map([...entries].filter(([k]) => k.startsWith('meta/') && !kv.has(k)));
    }
    this.shadowKV = shadow;
    this.docSeen = new Map(kv);
    for (const id of this.map('alt').keys()) this.altsRead.add(id);
    this.goneSeen.clear();
    this.wrote.clear();
    // The places in the records as just parsed (#287, D-192): the next push parses no record again.
    for (const [k, raw] of shadow) {
      const col = k.slice(0, k.indexOf('/'));
      if (isRecordOrder(col)) this.shadowO.set(k, { raw, o: places.get(k) });
    }
    for (const k of kv.keys()) if (isRecordOrder(k.slice(0, k.indexOf('/')))) this.seenRec.add(k);
    this.joinOnly = new Map(level < LINES_LEVEL ? [...entries].filter(([k, v]) => shadow.get(k) !== v) : []);
    return result;
  }

  /** Alternates of the same version as the one shown (its id -> theirs, as read): they go with it. */
  private altTwins: Twins = new Map();
  /** Those not shown because that version is in the script, by their paragraph. */
  private altInScript: Twins = new Map();
  /**
   * Two people switching a paragraph at once put its version away twice (#619): shown once – one the user saved first,
   * else the one with the lowest id, the same everywhere –, and none of the version that is in the script by such a
   * switch. Only what switches put away is ever left out (never one saved by the user, or from a branch). Nothing is
   * removed from the document for that: whoever takes one of them away at that moment never takes the only one.
   */
  private hideTwins(kv: Map<string, string>, values: Map<string, unknown>): { shown: Twins; inScript: Twins } {
    const out: Twins = new Map();
    const gone: Twins = new Map();
    const by = new Map<string, { id: string; a: Record<string, unknown> }[]>();
    for (const [k, a] of values) {
      if (!k.startsWith('alt/') || !isObj(a) || typeof a.b !== 'string') continue;
      const list = by.get(a.b);
      if (list) list.push({ id: k.slice(4), a });
      else by.set(a.b, [{ id: k.slice(4), a }]);
    }
    const hide = (id: string, to: Twins, of: string) => {
      to.set(of, [...(to.get(of) ?? []), [id, kv.get(`alt/${id}`)!]]);
      kv.delete(`alt/${id}`);
      values.delete(`alt/${id}`);
    };
    const paras = this.concurrent?.paras;
    const inScript = by.size ? paras?.shownAs() : undefined;
    // (A device that only reads: the entries are read when there is anything to look for.)
    let all: Map<string, Map<string, PutFrom[]>> | undefined;
    for (const [b, whole] of by) {
      const isShown = inScript?.get(b);
      const list = whole.filter((x) => !isShown?.(x.id, x.a) || void hide(x.id, gone, b));
      if (list.length < 2) continue;
      const put = paras ? paras.putIds(b) : (all ??= putAlts(this.doc)).get(b);
      if (!put?.size) continue;
      // (As it was put away, nothing written into it since.)
      const now = new Map(list.map((x) => [x.id, valueHash(wellFormed(typeof x.a.text === 'string' ? x.a.text : ''))]));
      const asPut = (x: (typeof list)[number]) => !!put.get(x.id)?.length && put.get(x.id)!.every((f) => f.o && f.h === now.get(x.id));
      const rank = (x: (typeof list)[number]) => (put.has(x.id) ? (asPut(x) ? 4 : 2) : 0) + (x.a.src ? 0 : 1);
      const shown: typeof list = [];
      for (const x of list.sort((x, y) => rank(x) - rank(y) || (x.id < y.id ? -1 : 1))) {
        // (The same words of the same text put away by both: what came to one of them since makes it the newer version – but the one the user had saved stays.)
        const newer = (y: (typeof list)[number]) => asPut(x) && !put.get(x.id)!.some((f) => f.c) && !asPut(y) && !!put.get(y.id)?.some((f) => put.get(x.id)!.some((g) => f.o === g.o && f.h === g.h));
        const first = put.has(x.id) && shown.find((y) => (y.a.type === x.a.type && y.a.text === x.a.text && stableStringify(y.a.fm ?? []) === stableStringify(x.a.fm ?? [])) || newer(y));
        if (first) hide(x.id, out, first.id);
        else shown.push(x);
      }
    }
    return { shown: out, inScript: gone };
  }
  /** The version of an alternate went or was edited here: so did the others of the same (unless a collaborator edited one). */
  private dropTwins(id: string) {
    for (const [x, raw] of this.altTwins.get(id) ?? []) if (this.map('alt').get(x) === raw) this.map('alt').delete(x);
    const gone = new Set((this.altTwins.get(id) ?? []).map(([x]) => x));
    for (const [b, list] of this.altInScript) this.altInScript.set(b, list.filter(([x]) => !gone.has(x)));
    this.altTwins.delete(id);
  }

  /** Alternates this session has read or put away. */
  private altsRead = new Set<string>();
  /** Whether the alternate was ever here (else nobody here can say who threw it away). */
  knewAlt(id: string): boolean {
    return this.altsRead.has(id);
  }
  /** The alternate as it was at the last read (shown or as the same as another one), or written since; undefined = none, or thrown away here. */
  sawAlt(id: string): string | undefined {
    return this.docSeen.get(`alt/${id}`) ?? [this.altTwins, this.altInScript].flatMap((twins) => [...twins.values()].flat()).find(([x]) => x === id)?.[1];
  }
  /** The alternate shown instead of `id` when a colleague's switch put the same version away too (#619); null = none (never one the user saved). */
  altTwin(id: string): string | null {
    for (const [x, list] of this.altTwins) {
      if (!list.some(([y]) => y === id)) continue;
      const b = /"b":("(?:[^"\\]|\\.)*")/.exec(this.docSeen.get(`alt/${x}`) ?? '')?.[1];
      return b && this.concurrent?.paras.putIds(JSON.parse(b) as string).has(x) ? x : null;
    }
    return null;
  }

  /** What stays shown while a text is awaited: by the map of the document and its key (#757). */
  private stillShown(commit: boolean): Map<unknown, Map<string, unknown>> {
    const out = new Map<unknown, Map<string, unknown>>();
    for (const { type, key, value } of this.concurrent?.still(commit) ?? []) out.set(type, (out.get(type) ?? new Map<string, unknown>()).set(key, value));
    return out;
  }

  /** The shared content now, without any effect (the next push still sees the last read state). */
  peek(base: Project): Project {
    return this.read(base, false);
  }

  /**
   * The lowest app level that may write this shared project (#140, `f/rw`, as `rev.rw` of a file): 1 when
   * missing, RW_UNREADABLE when damaged (as if newer – never taken for "anyone may write").
   */
  writeLevel(): number {
    return docWriteLevel(this.doc);
  }

  /** The places (`o`) of the stable-order items as the shadow has them (D-149). */
  private prevOrder(): Map<string, number> {
    const out = new Map<string, number>();
    const seen = new Set<string>();
    for (const [k, raw] of this.shadowKV) {
      const col = k.slice(0, k.indexOf('/'));
      if (!hasStablePlaces(col)) continue;
      seen.add(k);
      let hit = this.shadowO.get(k);
      if (!hit || hit.raw !== raw) {
        let o: number | undefined;
        try {
          const v = (JSON.parse(raw) as { o?: unknown }).o;
          if (typeof v === 'number' && Number.isFinite(v)) o = v;
        } catch {
          /* unreadable: no place */
        }
        hit = { raw, o };
        this.shadowO.set(k, hit);
      }
      if (hit.o !== undefined) out.set(k, hit.o);
    }
    for (const k of [...this.shadowO.keys()]) if (!seen.has(k)) this.shadowO.delete(k);
    return out;
  }

  /**
   * The marks of the script's text (#805) that differ from the shared ones by their place only, and `hold` keeps back:
   * as they are in the shared document. (Every device moves a place with the text itself.)
   */
  private holdPlaces(cur: Map<string, string>, hold: (k: string) => boolean): Map<string, string> {
    const rest = (v: string) => stableStringify({ ...(JSON.parse(v) as object), start: 0, end: 0 });
    for (const [k, v] of cur) {
      if (!/^(notes|rcite|bmark)\//.test(k)) continue;
      const was = this.shadowKV.get(k);
      if (was !== undefined && was !== v && hold(k) && rest(was) === rest(v)) cur.set(k, was);
    }
    return cur;
  }

  /**
   * Who wrote the item `k` (a mark of the text of the element `block`) last: this device ('mine') or another one –
   * after all it wrote into the element ('fresh'), or before some of it ('stale': its place is of an older text);
   * 'apart' = after all it wrote, but without knowing all that was written there here.
   */
  placeRecord(k: string, block: string): 'mine' | 'fresh' | 'stale' | 'apart' | null {
    const [col, key] = splitKey(k);
    const it = this.map(col)._map.get(key);
    if (!it || it.deleted) return null;
    const { client, clock } = it.id;
    const me = this.doc.clientID;
    if (client === me) return 'mine';
    // The last version written here that its writer saw: it knows all written here before that.
    let known = -1;
    for (let id = it.origin, i = 0; id && i < 50; i++) {
      if (id.client === me) {
        known = id.clock;
        break;
      }
      const was: unknown = Y.getItem(this.doc.store, id);
      id = was instanceof Y.Item ? was.origin : null;
    }
    let apart = false;
    for (const m of this.blocks) {
      if (blockId(m) !== block) continue;
      const yt: unknown = m.get('text');
      if (yt instanceof Y.Text)
        for (let x = yt._start; x; x = x.right) {
          if (x.id.client === client && x.id.clock > clock) return 'stale';
          if (x.id.client === me && x.id.clock > known) apart = true;
        }
      break;
    }
    return apart ? 'apart' : 'fresh';
  }

  /** Whether `p` has something the last read shared state doesn't (#140: edits not sent yet). */
  differsFromRead(p: Project): boolean {
    p = { ...p, blocks: p.blocks.map(soundBlock) };
    if (p.blocks.map((b) => b.id).join('\n') !== this.shadowOrder) return true;
    if (p.blocks.some((b) => this.shadowText.get(b.id) !== b.text || this.shadowMeta.get(b.id) !== metaOf(b))) return true;
    const marks = groupMarks(p.textMarks);
    if (p.blocks.some((b) => !sameSpans(shiftMarks(marks.get(b.id) ?? [], b.text, b.text), this.shadowFmt.get(b.id)?.s ?? []))) return true;
    // The conversion of an old `f/meta` (#419) is no edit of the user's.
    const cur = this.holdPlaces(docEntries(projectEntries(p, this.prevOrder()), p.meta), () => true);
    for (const [k, v] of cur) if (this.shadowKV.get(k) !== v && this.metaJoin?.get(k) !== v) return true;
    for (const k of this.shadowKV.keys()) if (!cur.has(k) && !(k === 'f/meta' && this.metaJoin)) return true;
    for (const k of this.metaJoin?.keys() ?? []) if (!cur.has(k)) return true; // a field cleared
    return false;
  }

  /**
   * Raises `f/rw` (#140) to this app's format number (D-185 – before it the level the project's content
   * needed), or the project's own level when higher: in the transaction of this app's own write, so an older
   * client never sees what it writes before the lock. Never lowered or deleted.
   */
  private raiseWriteLevel(p?: Project) {
    const rw = Math.max(APP_LEVEL, writeLevelOf(p));
    if (rw >= 2 && rw < RW_UNREADABLE && rw > this.writeLevel()) this.map('f').set('rw', JSON.stringify(rw));
  }

  /**
   * Two documents seeded independently with the same content (e.g. two windows hosting the same
   * room) merge into duplicated elements. Keep the first occurrence of every element id.
   *
   * One of two copies has the very text it was returned with and the other one was written into (#772): the script has
   * what was written, wherever the copies stand, and there is no record. The first one stays all the same (devices that
   * have not heard of everything never delete both) and takes over what was written into the other one.
   *
   * Any other copy whose text differs from the kept one (one stash item returned on two devices at once and then
   * written into – #355 Z4, or an alternate taken in twice) is never lost: its text goes into the conflict
   * list as the other version of the kept paragraph (kind 'value', blocks/<id>/text – the same record on every
   * device, valueConflictId); a copy too long for a record, or with another picture (an image paragraph),
   * stays in the script under a new id instead. A copy with the same text but other formatting or footnotes
   * (#457) goes, its formatting and footnotes onto the kept one (unionFormat) – nothing lost, never twice.
   */
  private dedupe() {
    const arr = this.blocks;
    const first = new Map<string, Y.Map<unknown>>();
    const dup: number[] = [];
    const renew: Y.Map<unknown>[] = [];
    let index: NoteIndex | undefined;
    /** One after another: what the kept text gets of each copy. */
    const joins: (() => void)[] = [];
    /** The element whose text the kept one will have (#772). */
    const now = new Map<string, Y.Map<unknown>>();
    const values: (() => unknown)[] = [];
    const records = new Map<string, string>();
    // Its values too (#577): one only the copy has goes onto the kept one, another one into the conflict list.
    // (Moved by two people at once, only one of them having changed it: that value, no record, #769.)
    const copyValues = (id: string, kept: Y.Map<unknown>, m: Y.Map<unknown>) => {
      // (What waits to be merged in either of them first: the copy goes, and one of its versions with it.)
      values.push(() => [kept, m].forEach((x) => this.settleAt(x, id)));
      for (const key of ['synopsis', 'type', 'color', 'dual'] as const) values.push(() => {
        const [k, c] = [kept.get(key), m.get(key)];
        if (c === undefined || c === k) return;
        const older = k === undefined ? 0 : (this.concurrent?.paras.olderCopy(id, [kept, m], key) ?? null);
        if (older === 1) return;
        if (older === 0) kept.set(key, c);
        else if (typeof k === 'string' && typeof c === 'string') {
          const place = { col: 'blocks', item: id, field: key };
          records.set(valueConflictId('value', place, k, c), stableStringify({ kind: 'value', place, kept: k, other: c, at: new Date().toISOString() }));
        }
      });
    };
    const tellText = (id: string, kept: string, other: string) => {
      const place = { col: 'blocks', item: id, field: 'text' };
      records.set(valueConflictId('value', place, kept, other), stableStringify({ kind: 'value', place, kept, other, at: new Date().toISOString() }));
    };
    let one: Written | null = null;
    arr.toArray().forEach((m, i) => {
      const id = blockId(m);
      if (!id) return; // not a proper element: left alone (read() ignores it)
      const kept = first.get(id);
      if (!kept) {
        first.set(id, m as Y.Map<unknown>);
        return;
      }
      const has = now.get(id) ?? kept;
      const a = mapText(has);
      const b = mapText(m as Y.Map<unknown>);
      const [kt, ct] = [kept.get('text'), m.get('text')];
      /** The formatting and footnotes only the copy has (`to` = its characters in the kept text, else the same ones). */
      const unite = (to?: Edits, always = !!to) => {
        index ??= noteIndex(this.doc);
        const spans = readSpans(ct, index);
        const cs = to ? carried(spans, to) : spans;
        const differs = always || !sameSpans(readSpans(has.get('text'), index), cs);
        joins.push(() => {
          rehomeNotes(ct, kt);
          if (differs && kt instanceof Y.Text) unionFormat(kt, readSpans(kt), cs);
        });
      };
      // A different picture of an image paragraph (its address, size or width) is a difference too: a
      // conflict record holds only text, so that copy stays in the script under a new id (#441).
      if (mapImage(kept) !== mapImage(m as Y.Map<unknown>)) renew.push(m as Y.Map<unknown>);
      else if (a === b) {
        dup.push(i);
        copyValues(id, kept, m as Y.Map<unknown>);
        unite();
      } else if ((one = this.writtenOne(id, has, m as Y.Map<unknown>))) {
        dup.push(i);
        copyValues(id, kept, m as Y.Map<unknown>);
        const { copy, sure, start } = one;
        if (copy) {
          now.set(id, m as Y.Map<unknown>);
          joins.push(() => {
            // (Never without a word, should it not be possible after all.)
            if (!this.concurrent!.paras.takeOver(m as Y.Map<unknown>, kept, start)) tellText(id, mapText(kept), b);
          });
          unite(undefined, true);
        } else unite(one.edits);
        // (Something of them deleted, and nothing says it was the same text: the untouched one is told.)
        if (!sure) tellText(id, copy ? b : a, start);
      } else if (a.length > CONFLICT_LIMITS.value || b.length > CONFLICT_LIMITS.value) renew.push(m as Y.Map<unknown>);
      else {
        dup.push(i);
        copyValues(id, kept, m as Y.Map<unknown>);
        joins.push(() => rehomeNotes(ct, kt));
        tellText(id, a, b);
      }
    });
    if (!dup.length && !renew.length) return;
    this.doc.transact(() => {
      for (const m of renew) m.set('id', uid());
      for (const f of values) f();
      // Read again for each copy: a third copy sees what the second one brought.
      for (const f of joins) f();
      // Before the copies go: a record already there (found on another device) or deleted stays as it is.
      for (const [id, rec] of records) if (!this.map('conflicts').has(id) && !this.map('cgone').has(id)) this.map('conflicts').set(id, rec);
      for (const i of dup.reverse()) {
        const copy = arr.get(i) as Y.Map<unknown>;
        const id = blockId(copy); // (read before it goes)
        const g = this.concurrent?.paras.gone(copy, id);
        arr.delete(i, 1);
        if (g) this.concurrent!.paras.placed(g, first.get(id)?.get('text'));
      }
    }, LOCAL_ORIGIN);
  }

  /** Which of two copies of a paragraph was written into when the other one has the very text it was returned with (#772); null = both, or not known. */
  private writtenOne(id: string, kept: Y.Map<unknown>, m: Y.Map<unknown>): Written | null {
    const paras = this.concurrent?.paras;
    if (!paras) return null;
    for (const [still, other, copy] of [[kept, m, true], [m, kept, false]] as const) {
      const start = paras.asReturned(still, other);
      const edits = start === null ? null : editsSince(other.get('text') as Y.Text, start);
      if (start === null || !edits) continue;
      const sure = !edits.at.includes(-1) || paras.hadText(id, start, edits.most);
      if (sure || Math.max(start.length, edits.now.length) <= CONFLICT_LIMITS.value) return { copy, sure, start, edits };
    }
    return null;
  }

  /** Versions replaced concurrently merged, their records written (#562, #571 – `overwrites`). */
  private writeOverwrites() {
    const hooks = this.concurrent;
    if (!hooks) return;
    this.doc.transact((tr) => {
      // The format number with it, as with any write (D-185; below one list of lines it comes with the join).
      // (Never in the way of reading what the collaborators wrote: a value nobody expected ends only the merging.)
      try {
        const settled = hooks.settle();
        const back = hooks.paras.giveBack(this.docSeen);
        hooks.markCleared(tr);
        if ((back || settled) && this.writeLevel() >= LINES_LEVEL) this.raiseWriteLevel();
      } catch (e) {
        console.error('EZDraft: souběžné úpravy se nepodařilo sloučit', e);
      }
    }, LOCAL_ORIGIN);
  }

  /** (Never in the way of writing or reading: a value nobody expected ends only the merging.) */
  private settleAt(m: Y.Map<unknown>, id: string) {
    try {
      this.concurrent?.settleAt(m, id);
    } catch (e) {
      console.error('EZDraft: souběžné úpravy se nepodařilo sloučit', e);
    }
  }

  /** Texts of this device that went among the alternates since it was asked last (#619), by the paragraph's id. */
  takePutAway(): Map<string, PutAway> {
    const said = this.concurrent?.paras.said;
    const out = new Map(said);
    said?.clear();
    return out;
  }

  /** Conflict records into the document (in a transaction): one already there, or deleted, stays as it is. */
  addRecords(recs: ReadonlyMap<string, string>) {
    for (const [id, rec] of recs) if (!this.map('conflicts').has(id) && !this.map('cgone').has(id)) this.map('conflicts').set(id, rec);
  }

  /** Whether `cur` changes something beyond the join of lines not written yet (D-132). */
  private userChanged(cur: Map<string, string>): boolean {
    for (const [k, v] of cur) if (this.shadowKV.get(k) !== v && this.joinOnly.get(k) !== v && this.metaJoin?.get(k) !== v) return true;
    for (const k of this.shadowKV.keys()) if (!cur.has(k) && !(k === 'f/meta' && this.metaJoin)) return true;
    for (const k of this.metaJoin?.keys() ?? []) if (!cur.has(k)) return true; // a field cleared
    return false;
  }

  /**
   * Pushes local script edits (call synchronously on every editor change). `marks`: the formatting of the elements
   * (#353) – without it the formatting in the document is left as it is. `alts`: the project's alternates now (#577).
   */
  pushBlocks(dom: Block[], marks?: ReadonlyMap<string, readonly Span[]>, alts?: () => readonly Alt[] | undefined) {
    // Half of an emoji standing alone goes as the others would get it – and is remembered so: else it would look like
    // a collaborator's change with every next edit (#614).
    dom = dom.map(soundBlock);
    const arr = this.blocks;
    // Footnotes (#596): which the project had and has now, wherever in the script they are.
    let nowNotes: Set<string> | undefined;
    const removed = new Set<string>();
    const ctx: NoteContext = { removed, known: new Map([...this.awayNotes, ...this.shadowNotes]), now: () => (nowNotes ??= new Set(notesOf(marks ?? new Map(), dom).keys())), unread: (b, n) => this.concurrent?.paras.droppedNotes(b, [n]), merge: (key, seen, local, there) => this.concurrent?.mergeNote(key, seen, local, there) ?? null, dropped: (key, text) => this.concurrent?.noteDeleted(key, text) };
    this.doc.transact((tr) => {
      // Image paragraphs new or changed here (#359, D-177): their pictures go with them.
      const fresh = dom.filter((b) => b.img && this.shadowMeta.get(b.id) !== metaOf(b));
      const order = dom.map((b) => b.id).join('\n');
      const paras = this.concurrent?.paras;
      const since = tr.beforeState.get(this.doc.clientID) ?? 0;
      // An edit of a paragraph moved elsewhere, not merged there yet (#577): first, so this one continues it.
      // (Never in the way of writing: a value nobody expected ends only the merging.)
      try {
        if (paras?.waits()) paras.settle();
      } catch (e) {
        console.error('EZDraft: souběžné úpravy se nepodařilo sloučit', e);
      }
      if (this.orphans && (order !== this.shadowOrder || dom.some((b) => this.shadowText.get(b.id) !== b.text))) {
        settleOrphans(this.doc);
        this.orphans = false;
      }
      const newAlts = paras ? this.newAlts(alts) : null;
      if (order !== this.shadowOrder || newAlts?.size) this.concurrent?.mergeNotes();
      const { joins, added, moved } = order !== this.shadowOrder ? this.pushStructure(dom, marks, ctx) : { joins: [], added: new Set<string>(), moved: new Set<string>() };
      // Looked up only when a paragraph changed here (#715: this runs with every key).
      let byId: Map<string, Y.Map<unknown>> | null = null;
      const inDoc = (id: string) => {
        if (!byId) {
          byId = new Map();
          for (const m of arr.toArray()) {
            const x = blockId(m);
            // (Returned by two at once and not read yet: the copy shown here, #772.)
            if (x && (!byId.has(x) || itemKey((m as Y.Map<unknown>).get('text')) === this.shadowItem.get(x))) byId.set(x, m as Y.Map<unknown>);
          }
        }
        return byId.get(id);
      };
      /** The paragraphs with a dual mark: always looked at (one left on an element that is no cue is removed). */
      const dual = new Set<string>();
      for (const m of arr.toArray()) if (m instanceof Y.Map && m.has('dual')) dual.add(blockId(m));
      const clashes: (() => void)[] = [];
      /** Alternates put away again under the id they had (Zpět). */
      const returned = new Set<string>();
      let scene = '';
      for (const b of dom) {
        if (b.type === 'scene') scene = b.text;
        if (!dual.has(b.id) && !newAlts?.has(b.id) && this.asShadow(b, marks)) continue;
        const m = inDoc(b.id);
        if (!m) {
          // Written into a paragraph a collaborator deleted, not read yet (#577): never dropped without a word.
          const had = this.shadowText.get(b.id);
          if (paras && had !== undefined && had !== b.text) {
            paras.lost(b.id, b.type, scene, had, b.text);
            this.shadowText.set(b.id, b.text);
          }
          const meta = this.shadowMeta.get(b.id);
          if (paras && meta !== undefined && meta !== metaOf(b)) {
            const [, synopsis, color, dual] = meta.split('\u0000');
            if (b.synopsis && synopsis !== b.synopsis) paras.dropped(null, b.id, b.type, scene, b.synopsis, 'synopsis');
            if (b.color && color !== b.color) paras.droppedSetting(null, b.id, b.type, scene, b.text, 'color', b.color);
            if (b.dual === 1 && dual !== '1') paras.droppedSetting(null, b.id, b.type, scene, b.text, 'dual', '1');
            this.shadowMeta.set(b.id, metaOf(b));
          }
          const fmt = this.shadowFmt.get(b.id);
          const now = paras && fmt ? marks?.get(b.id) : undefined;
          if (now) {
            const added = now.filter((x) => x.k === 'footnote' && x.n?.text && !fmt!.s.some((y) => y.n?.id === x.n!.id && y.n.text === x.n!.text)).map((x) => x.n!);
            if (added.length) paras!.droppedNotes(b.id, added);
            this.shadowFmt.set(b.id, { ...fmt!, s: [...now] });
          }
          continue;
        }
        // Only what the user changed since the last sync (#249): a collaborator's type / synopsis / colour
        // not shown here yet is never written back (as the text, `applyLocalEdit`).
        const was = this.shadowMeta.get(b.id)?.split('\u0000');
        const mine = (i: number, v: string, cur: unknown) => (was ? was[i] !== v : true) && (cur ?? '') !== v;
        // Changed here and by a collaborator since the last read (#562): the local value is written, the other one
        // goes into the conflict list (never replaced without a word).
        const clash = (i: number, field: string, v: string, cur: unknown) => {
          const there = typeof cur === 'string' ? cur : '';
          if (this.concurrent && was && was[i] !== there && was[i] !== v && there !== v) {
            clashes.push(this.concurrent.clash(m, b.id, field, v, there));
          }
        };
        const typed = !!was && was[0] !== b.type;
        const typeAt = clashes.length;
        clash(0, 'type', b.type, m.get('type'));
        const typeTold = clashes.length > typeAt;
        // (The synopsis is a text: merged, also when the two are the same now – a version of its own then, as an item's;
        // one of the two cleared is a value written over the other.)
        const [syn, synThere] = [b.synopsis ?? '', m.get('synopsis')];
        const met = this.concurrent && was && syn && typeof synThere === 'string' && synThere && was[1] !== syn && (was[1] !== synThere || this.concurrent.waits(`blocks/${b.id}/synopsis`)) ? this.concurrent.mergeText(m, b.id, 'synopsis', was[1], syn, synThere) : null;
        if (met) clashes.push(met.done);
        else clash(1, 'synopsis', syn, synThere);
        clash(2, 'color', b.color ?? '', m.get('color'));
        // (Cleared where the text shown is awaited: nothing in the document to delete, #757.)
        const has = metaOf(b).split('\u0000');
        for (const [i, field] of [[1, 'synopsis'], [2, 'color']] as const) if (was?.[i] && !has[i] && !m.has(field)) {
          this.concurrent?.clearedAwaited(`blocks/${b.id}/${field}`);
          m.delete(field);
        }
        if (mine(0, b.type, m.get('type'))) m.set('type', b.type);
        if (met) m.set('synopsis', met.value);
        else if (mine(1, syn, synThere)) syn ? m.set('synopsis', syn) : m.delete('synopsis');
        if (mine(2, b.color ?? '', m.get('color'))) b.color ? m.set('color', b.color) : m.delete('color');
        // Dual dialogue (#350): the mark as '1' / '' (stored as the number 1).
        if (mine(3, b.dual === 1 ? '1' : '', m.get('dual') === 1 ? '1' : '')) b.dual === 1 ? m.set('dual', 1) : m.delete('dual');
        // A mark left on an element that is no cue now (a type and a mark changed at once, D-170): removed.
        else if (b.type !== 'character' && m.get('type') === b.type && m.has('dual')) m.delete('dual');
        // An image paragraph's picture (#359, D-177): the reference as one value (the last writer wins).
        if (mine(4, imageKey(b.img), imageKey(imgOf(m.get('img'))))) b.img ? m.set('img', stableStringify(b.img)) : m.delete('img');
        this.shadowMeta.set(b.id, metaOf(b));
        const spans = marks ? marks.get(b.id) ?? [] : undefined;
        const shadow = this.shadowText.get(b.id);
        if (shadow === undefined) continue;
        // An alternate taken into the script, its text put away as another one (#619).
        const old = m.get('text');
        const sw = paras && old instanceof Y.Text && (shadow !== b.text || newAlts?.has(b.id)) ? this.switched(b, shadow, spans, typed, newAlts?.get(b.id), alts) : null;
        let g: Gone | null = null;
        // A collaborator's alternate there, not shown here yet.
        const unseen = old instanceof Y.Text ? paras?.unseen(m, this.shadowItem.get(b.id), shadow, was?.[0] ?? b.type) ?? null : null;
        if (sw && old instanceof Y.Text) {
          this.edited = true;
          // A text of its own: of two taken in at once one is shown, never both joined (#619).
          const there = old.toString();
          g = paras!.gone(m, b.id, 1, unseen, this.shadowItem.get(b.id));
          // (The type goes with the version, no change of its own.)
          if (g?.lost && typeTold) clashes.splice(typeAt, 1);
          if (there !== shadow && !g?.lost) clashes.push(this.concurrent!.clash(m, b.id, 'text', b.text, there));
          convertNotes(old);
          // (A collaborator's footnote or its new text there, not read here yet: it goes with that text, into its alternate, #631.)
          const known = new Map((this.shadowFmt.get(b.id)?.s ?? []).map((x) => [x.n?.id, x.n?.text]));
          // (That one's switch lost here: it goes with its version, `gone`.)
          const later = g?.lost ? [] : readSpans(old, noteIndex(this.doc)).filter((x) => x.k === 'footnote' && x.n?.text && known.get(x.n.id) !== x.n.text && !ctx.now?.().has(x.n.id));
          if (later.length) {
            // (Saved by the user before: that one stays as it was.)
            const p = sw.p && !this.map('alt').has(sw.p.id) ? sw.p : undefined;
            const put = p?.text ?? '';
            const ids = noteIds([later]);
            const fm = spansRecord([...(p?.fm ?? []).filter((x) => !x.n || !ids.has(x.n.id)), ...shiftMany(later, there, put)], put.length);
            const has = noteIds([fm ?? []]);
            if (p && fm) sw.put = stableStringify({ ...p, fm });
            const rest = later.filter((x) => !p || !has.has(x.n!.id)).map((x) => x.n!);
            if (rest.length) paras!.droppedNotes(b.id, rest);
            for (const id of ids) leaveNote(this.doc, id);
          }
          const yt = new Y.Text();
          m.set('text', yt);
          if (spans) insertRuns(yt, 0, b.text, spans);
          else if (b.text) yt.insert(0, b.text);
          placeNotes(yt, spans, ctx);
          paras!.back(b.id, yt, sw.taken.id);
          this.moveChars(b, yt, shadow, 0);
          this.shadowText.set(b.id, b.text);
          this.shadowItem.set(b.id, itemKey(yt));
        } else if (unseen && !writtenOver(shadow, b.text)) {
          // (The next read shows it: what is written or formatted here until then belongs to the version it put away.)
          const fmt = this.shadowFmt.get(b.id);
          if (shadow !== b.text || (spans && fmt && !sameSpans(spans, fmt.s))) {
            this.edited = true;
            paras!.typedAway(m, b.id, shadow, b.text, spans, was?.[0] ?? b.type, scene, new Map((fmt?.s ?? []).flatMap((x) => (x.n ? [[x.n.id, x.n.text] as const] : []))));
            this.shadowText.set(b.id, b.text);
            if (fmt) this.shadowFmt.set(b.id, { t: b.text, s: spans ? [...spans] : shiftMarks(fmt.s, fmt.t, b.text) });
          }
          continue;
        } else if (shadow !== b.text) {
          this.edited = true;
          const yt = m.get('text');
          if (yt instanceof Y.Text) {
            // A text cleared or written over whole: what a collaborator writes into the old one meanwhile is no part of the new one (#577).
            const cut = paras && yt.toString() === shadow ? splitOff(shadow, dom, dom.indexOf(b), added, moved) : null;
            if (cut) paras!.split(m, b.id, cut.at, inDoc(cut.id)?.get('text'));
            const wrapped = bracketed(shadow, b.text);
            const thrown = !paras || cut || wrapped ? 0 : writtenOver(shadow, b.text) ? 2 : 0;
            if (thrown) {
              const there = yt.toString();
              paras!.gone(m, b.id, thrown);
              if (there !== shadow) clashes.push(this.concurrent!.clash(m, b.id, 'text', b.text, there));
            }
            let p = 0;
            if (thrown) {
              // (All of it, also a letter both have: no character of the old text stands in the new one.)
              convertNotes(yt);
              yt.delete(0, yt.length);
              if (spans) insertRuns(yt, 0, b.text, spans);
              else if (b.text) yt.insert(0, b.text);
              // (Its footnotes stand on the new letters.)
              placeNotes(yt, spans, ctx);
              paras!.back(b.id, yt);
            } else {
              const there = yt.toString();
              const unseen = this.concurrent && there !== shadow ? this.unseenChars(b.id, yt, shadow) : [];
              if (wrapped) applyLocalEdit(yt, shadow, wrapped, spans);
              p = applyLocalEdit(yt, wrapped ?? shadow, b.text, spans);
              // (The text it had before it was cleared or written over put back.)
              paras?.back(b.id, yt);
              // A collaborator's words not read here yet, taken away with the ones around them: told.
              if (unseen.length) {
                const now = new Set(charIds(charRuns(yt)).map(charKey));
                if (unseen.some((c) => !now.has(c))) clashes.push(this.concurrent!.clash(m, b.id, 'text', yt.toString(), there));
              }
              const chars = this.shadowFmt.get(b.id);
              if (wrapped && chars && yt.toString() !== b.text) chars.r = undefined;
            }
            this.moveChars(b, yt, shadow, p);
            // What the user has – never a collaborator's text not read here yet: the next push would take it for deleted (#577, #614).
            this.shadowText.set(b.id, b.text);
          } else {
            // The element's text was not a shared text (faulty client): the local edit replaces it.
            m.set('text', newText(b.text, spans));
            this.shadowItem.set(b.id, itemKey(m.get('text')));
            placeNotes(m.get('text'), spans, ctx);
            this.shadowText.set(b.id, b.text);
            if (spans) this.shadowFmt.set(b.id, { t: b.text, s: [...spans] });
          }
        }
        // (Footnotes that went with the text into an alternate are not deleted: a collaborator's edit of one belongs there, #631.)
        if (spans) this.pushFmt(b, m.get('text'), spans, ctx, sw ? noteIds((alts?.() ?? []).filter((a) => a.b === b.id).map((a) => a.fm ?? [])) : undefined);
        if (sw) {
          const fm = spans ? spansRecord(spans, b.text.length) : sw.taken.fm;
          const { fm: _fm, ...taken } = sw.taken;
          paras!.took(g, m, { ...taken, type: b.type, ...(fm ? { fm } : {}) }, sw.p?.id, since, sw.saved);
          this.swapAlts(sw, returned);
        }
      }
      for (const [g, id] of joins) paras!.joined(g, inDoc(id)?.get('text'), since);
      // The pictures the elements now show and the document lacks – in the same update as the reference.
      if (fresh.length) this.writeScriptImages(fresh, undefined, true);
      if (tr.changed.size) {
        this.edited = true; // structure, type, synopsis or colour (D-132)
        // D-185 (as D-153 G4 for the new element types): the format number in the same update as the edit –
        // an older client never sees it before the lock. Only in a document already at one list of lines:
        // below it the level comes with the join (pushData).
        if (this.writeLevel() >= LINES_LEVEL) this.raiseWriteLevel();
      }
      for (const done of clashes) done();
      this.concurrent?.marks(tr, returned);
    }, LOCAL_ORIGIN);
    if (!marks) return;
    const now = notesOf(marks, dom);
    for (const [id, text] of this.shadowNotes) {
      if (now.has(id)) continue;
      // (With its paragraph: also one a collaborator deleted, not read here yet – Zpět never brings that one back.)
      if (removed.has(id)) this.awayNotes.delete(id);
      else this.awayNotes.set(id, text);
    }
    for (const id of now.keys()) this.awayNotes.delete(id);
    this.shadowNotes = now;
  }

  /** The paragraph is here exactly as at the last sync – its text, meta and formatting: there is nothing to push (#715). */
  private asShadow(b: Block, marks?: ReadonlyMap<string, readonly Span[]>): boolean {
    if (this.shadowText.get(b.id) !== b.text || this.shadowMeta.get(b.id) !== metaOf(b)) return false;
    if (!marks) return true;
    const was = this.shadowFmt.get(b.id);
    return !!was && was.t === b.text && sameSpans(was.s, marks.get(b.id));
  }

  /** The characters of the shared text the project here has not read yet (`shadow` = what it has). */
  private unseenChars(id: string, yt: Y.Text, shadow: string): string[] {
    const was = this.shadowFmt.get(id);
    const there = yt.toString();
    const R = textDiff(shadow, there);
    const read = was?.r && was.t === shadow ? new Set(charIds(was.r).map(charKey)) : null;
    return charIds(charRuns(yt)).map(charKey).filter((c, i) => there[i].trim() !== '' && (read ? !read.has(c) : i >= R.p && i < R.newEnd));
  }

  /** The ids of an element's characters after its text was edited here (`p` = where the shared text got what was typed). */
  private moveChars(b: Block, yt: Y.Text, shadow: string, p: number) {
    const was = this.shadowFmt.get(b.id);
    if (!was) return;
    if (yt.toString() === b.text) was.r = charRuns(yt);
    else if (was.r && was.t === shadow) {
      const d = textDiff(shadow, b.text);
      const old = charIds(was.r);
      const typed = charIds(charRuns(yt)).slice(p, p + d.newEnd - d.p);
      was.r = [...old.slice(0, d.p), ...typed, ...old.slice(d.oldEnd)].map(([c, k]): CharRun => [c, k, 1]);
    } else was.r = undefined;
  }

  /** The alternates the project has and had not when it last agreed with the document, by their paragraph. */
  private newAlts(alts?: () => readonly Alt[] | undefined): Map<string, Alt[]> {
    const out = new Map<string, Alt[]>();
    for (const a of alts?.() ?? []) if (!this.shadowKV.has(`alt/${a.id}`)) out.set(a.b, [...(out.get(a.b) ?? []), a]);
    return out;
  }

  /**
   * The alternate that became the text of the paragraph `b` here (gone from the project's list, #577, #619) and the one
   * its text (`shadow`) was put away as; null = the text was changed in another way.
   */
  private switched(b: Block, shadow: string, spans: readonly Span[] | undefined, typed: boolean, added: readonly Alt[] | undefined, alts?: () => readonly Alt[] | undefined): { taken: Alt; p?: Alt; saved?: boolean; put?: string } | null {
    // (Saved before the switch: it was there already.)
    const p = added?.find((a) => wellFormed(a.text) === shadow) ?? (shadow === b.text ? undefined : alts?.()?.find((a) => a.b === b.id && wellFormed(a.text) === shadow));
    // (The same text in both: only its type or formatting tells the switch.)
    if (shadow === b.text && !(p && (typed || (spans && !sameSpans(spans, this.shadowFmt.get(b.id)?.s ?? []))))) return null;
    const have = new Set((alts?.() ?? []).map((a) => a.id));
    // (As the project had it: a collaborator may have taken it or edited it meanwhile, not read here yet.)
    const raws = new Map<string, unknown>();
    if (p) for (const [k, raw] of this.shadowKV) if (k.startsWith('alt/')) raws.set(k.slice(4), raw);
    // (Never one it does not show: that version is there already, typed again it is no switch.)
    for (const [k, raw] of this.map('alt').entries()) if (!raws.has(k) && (this.docSeen.has(`alt/${k}`) || this.shadowKV.has(`alt/${k}`))) raws.set(k, raw);
    let near: Alt | null = null;
    let exact: Alt | null = null;
    // (That very version saved before by the user, the one put away took its place.)
    let saved = false;
    for (const [id, raw] of raws) {
      if (have.has(id) || typeof raw !== 'string' || !raw.includes(JSON.stringify(b.id))) continue;
      let a: Alt | null = null;
      try {
        a = cleanAlt(JSON.parse(raw));
        // (As the script holds it: half of an emoji an alternate from a file has is „\ufffd“ there, #614.)
        if (a) a = { ...a, text: wellFormed(a.text) };
      } catch {
        /* unreadable: none */
      }
      // (In the project it is an alternate still: only the same text typed again.)
      if (p && a?.b === b.id && a.type === p.type && a.text === wellFormed(p.text) && sameSpans(a.fm ?? [], p.fm ?? [])) saved = true;
      if (exact || !a || a.b !== b.id || a.text !== b.text) continue;
      if (a.type === b.type && (!spans || sameSpans(a.fm ?? [], spansRecord(spans, b.text.length) ?? []))) exact = a;
      else near ??= a;
    }
    const taken = exact ?? (shadow !== b.text ? near : null);
    return taken && { taken, ...(p ? { p } : {}), ...(saved ? { saved } : {}) };
  }

  /**
   * The two alternates of a switch in the same update as the text (#619): nobody ever sees one without the other. What
   * a collaborator changed there meanwhile is left to `pushData`.
   */
  private swapAlts(sw: { taken: Alt; p?: Alt; put?: string }, returned: Set<string>) {
    if (!sw.p) return; // (only the text says so)
    const map = this.map('alt');
    const put = `alt/${sw.p.id}`;
    if (!map.has(sw.p.id)) {
      const v = stableStringify(sw.p);
      if (!this.docSeen.has(put) && this.goneSeen.has(put)) returned.add(put);
      // (`put`: with a collaborator's footnotes – to this session an edit of theirs, the next read brings it.)
      map.set(sw.p.id, sw.put ?? v);
      this.wrote.add(put);
      this.docSeen.set(put, v);
      this.shadowKV.set(put, v);
      this.altsRead.add(sw.p.id);
      // (One of the same version left there by a switch that lost: thrown away with this one.)
      const same = (this.altInScript.get(sw.p.b) ?? []).filter(([, raw]) => altVersion(raw) === altVersion(v));
      if (same.length) this.altTwins.set(sw.p.id, same);
    }
    const k = `alt/${sw.taken.id}`;
    const seen = this.docSeen.get(k);
    this.dropTwins(sw.taken.id);
    if (seen === undefined || map.get(sw.taken.id) !== seen) return;
    map.delete(sw.taken.id);
    this.shadowKV.delete(k);
    this.wrote.delete(k);
    this.goneSeen.set(k, seen);
    this.docSeen.delete(k);
  }

  /** Writes what the user changed in the formatting of an element (#353) since the shadow. */
  private pushFmt(b: Block, yt: unknown, spans: readonly Span[], ctx: NoteContext, put?: ReadonlySet<string>) {
    const was = this.shadowFmt.get(b.id);
    this.shadowFmt.set(b.id, { t: b.text, s: [...spans], r: was?.r });
    if (!was || !(yt instanceof Y.Text)) return;
    const base = shiftMarks(was.s, was.t, b.text);
    // A footnote whose character the user deleted goes with it (D-177): deleted for good, never on the next character (#596).
    const left = new Set([...base, ...spans].map((m) => m.n?.id));
    for (const m of was.s) {
      if (m.k !== 'footnote' || !m.n || left.has(m.n.id)) continue;
      if (put?.has(m.n.id)) {
        if (!ctx.now?.().has(m.n.id)) leaveNote(this.doc, m.n.id);
        continue;
      }
      if (removeNote(yt, m.n, ctx)) this.edited = true;
    }
    if (!sameSpans(base, shiftMarks(spans, b.text, b.text)) && pushFormat(yt, base, spans, b.text, this.idsOf(was.r, b.text), ctx)) this.edited = true;
  }

  /** The ids of the characters of `text`, when they are known. */
  private idsOf(runs: readonly CharRun[] | undefined, text: string): CharId[] | undefined {
    const ids = runs && charIds(runs);
    return ids?.length === text.length ? ids : undefined;
  }

  /** The paragraphs joined to a neighbour (its id) and the new ones are returned. */
  private pushStructure(dom: Block[], marks: ReadonlyMap<string, readonly Span[]> | undefined, ctx: NoteContext): { joins: [Gone, string][]; added: Set<string>; moved: Set<string> } {
    const joins: [Gone, string][] = [];
    const added = new Set<string>();
    const moved = new Set<string>();
    const paras = this.concurrent?.paras;
    const arr = this.blocks;
    const domIds = new Set(dom.map((b) => b.id));
    /**
     * The elements before the deletions, with the nearest one that stays on either side – looked up once: a whole script
     * may be deleted in one step.
     */
    let around: { prev: string[]; next: string[]; texts: Map<string, string>; scenes: string[] } | null = null;
    const near = () => {
      if (around) return around;
      const list = arr.toArray();
      const stays = list.map((m) => (domIds.has(blockId(m)) ? blockId(m) : ''));
      const [prev, next, scenes] = [[] as string[], [] as string[], [] as string[]];
      for (let j = 0, last = '', scene = ''; j < list.length; j++) {
        prev.push(last);
        if (stays[j]) last = stays[j];
        if (list[j] instanceof Y.Map && list[j].get('type') === 'scene') scene = mapText(list[j]);
        scenes.push(scene);
      }
      for (let j = list.length - 1, last = ''; j >= 0; j--) {
        next[j] = last;
        if (stays[j]) last = stays[j];
      }
      return (around = { prev, next, scenes, texts: new Map(dom.map((b) => [b.id, b.text])) });
    };
    /** The neighbour that took the text of the element at `i` over (joined by Backspace / Delete). */
    const joinedTo = (i: number, text: string): string | undefined => {
      if (!text.trim()) return undefined;
      for (const id of [near().prev[i], near().next[i]]) {
        const now = id && near().texts.get(id);
        if (now && now.includes(text) && !(this.shadowText.get(id) ?? '').includes(text)) return id;
      }
      return undefined;
    };
    convertAll(this.doc);
    let index: NoteIndex | undefined;
    // 1. elements deleted locally (known before, gone now)
    for (let i = arr.length - 1; i >= 0; i--) {
      const id = blockId(arr.get(i));
      if (!id || domIds.has(id) || !this.shadowIds.has(id)) continue;
      if (paras) {
        const m = arr.get(i) as Y.Map<unknown>;
        const had = this.shadowText.get(id);
        const there = mapText(m);
        const scene = near().scenes[i];
        const to = had === undefined ? undefined : joinedTo(i, had);
        const seen = new Map((this.shadowFmt.get(id)?.s ?? []).flatMap((x) => (x.k === 'footnote' && x.n ? [[x.n.id, x.n.text] as const] : [])));
        // (Also one a cleared text cannot show, #631.)
        const unseen = notesOfText(m.get('text'), (index ??= noteIndex(this.doc))).filter((n) => n.text && seen.get(n.id) !== n.text && !ctx.now?.().has(n.id));
        const apart = paras.apartAt(m, id);
        const g = paras.gone(m, id);
        if (g && to) joins.push([g, to]);
        if (unseen.length) paras.droppedNotes(id, unseen);
        for (const n of unseen) leaveNote(this.doc, n.id); // (in the list now: never there again with the paragraph)
        // A collaborator's edit of it not read yet (#577): told.
        if (had !== undefined && had !== there) paras.dropped(m, id, String(m.get('type') ?? ''), scene, there);
        const synopsis = String(m.get('synopsis') ?? '');
        if (synopsis !== (this.shadowMeta.get(id)?.split('\u0000')[1] ?? synopsis)) paras.dropped(m, id, String(m.get('type') ?? ''), scene, synopsis, 'synopsis');
        const [, , color, dual] = this.shadowMeta.get(id)?.split('\u0000') ?? [];
        const [c, d] = [String(m.get('color') ?? ''), m.get('dual') === 1 ? '1' : ''];
        if (color !== undefined && c !== color) paras.droppedSetting(m, id, String(m.get('type') ?? ''), scene, there, 'color', c);
        if (dual !== undefined && d !== dual) paras.droppedSetting(m, id, String(m.get('type') ?? ''), scene, there, 'dual', d);
        // (… and the ones waiting to be merged with it, #769.)
        const [, seenSynopsis] = this.shadowMeta.get(id)?.split('\u0000') ?? [];
        for (const { key, others } of apart) for (const v of new Set(others.values())) {
          if (key === 'synopsis' && v !== synopsis && v !== seenSynopsis) paras.dropped(m, id, String(m.get('type') ?? ''), scene, v, 'synopsis');
          if (key === 'color' && v !== c && v !== color) paras.droppedSetting(m, id, String(m.get('type') ?? ''), scene, there, 'color', v);
        }
      }
      for (const m of this.shadowFmt.get(id)?.s ?? []) if (m.k === 'footnote' && m.n && !ctx.now?.().has(m.n.id)) leaveNote(this.doc, m.n.id);
      arr.delete(i, 1);
    }
    // 2. new local elements are inserted after their predecessor; moved ones are re-inserted
    // (`ids` = the document's elements as they are being changed: looked up without going through the document.)
    const ids = arr.toArray().map(blockId);
    const first = new Map<string, number>();
    ids.forEach((id, i) => !first.has(id) && first.set(id, i));
    const stays = inOrder(dom.map((b) => first.get(b.id) ?? -1));
    let prev = -1;
    for (const [n, b] of dom.entries()) {
      let idx = ids[prev + 1] === b.id ? prev + 1 : ids.indexOf(b.id);
      // Sent before and gone from the document: a collaborator deleted it (not shown here yet) – never
      // brought back (#249). An element this user brings back (Zpět) was deleted by them: not in the shadow.
      if (idx === -1 && this.shadowIds.has(b.id)) continue;
      if (idx === -1) {
        const spans = marks?.get(b.id);
        arr.insert(prev + 1, [blockToMap(b, spans)]);
        idx = prev + 1;
        ids.splice(idx, 0, b.id);
        added.add(b.id);
        const yt = arr.get(idx).get('text');
        placeNotes(yt, spans, ctx);
        if (spans?.some((m) => m.k === 'footnote')) index = undefined; // they stand here now
        paras?.back(b.id, yt);
        this.shadowText.set(b.id, b.text);
        this.shadowItem.set(b.id, itemKey(yt));
        this.shadowFmt.set(b.id, { t: b.text, s: [...(spans ?? [])], r: yt instanceof Y.Text ? charRuns(yt) : undefined });
      } else if (!stays.has(n) || idx <= prev) {
        // (Only what really moved: a scene taken past others never writes those again, #577.)
        const old = arr.get(idx);
        moved.add(b.id);
        this.settleAt(old, b.id);
        const cur = mapToBlock(old, this.stillShown(false).get(old)); // (with what it has shown while a text is awaited, #757)
        // Its formatting as the document has it (#353) – moving never loses it.
        const curSpans = readSpans(old.get('text'), (index ??= noteIndex(this.doc)));
        const g = paras?.gone(old, b.id);
        arr.delete(idx, 1);
        ids.splice(idx, 1);
        if (idx <= prev) prev--;
        // As the document has it (a collaborator's type not shown here yet stays, #249); a change of one's own
        // is written by pushBlocks after this.
        arr.insert(prev + 1, [blockToMap(cur, curSpans)]);
        idx = prev + 1;
        ids.splice(idx, 0, b.id);
        const yt = arr.get(idx).get('text');
        // Its footnotes as the document has them: only their characters are new.
        placeNotes(yt, curSpans, { known: notesOf(new Map([[b.id, curSpans]])) });
        if (curSpans.some((m) => m.k === 'footnote')) index = undefined;
        const had = this.shadowFmt.get(b.id);
        if (had) had.r = yt instanceof Y.Text && cur.text === had.t ? charRuns(yt) : undefined;
        if (g) paras!.placed(g, yt);
      }
      prev = idx;
    }
    this.shadowIds = new Set(dom.map((b) => b.id));
    this.shadowOrder = dom.map((b) => b.id).join('\n');
    return { joins, added, moved };
  }

  /**
   * Pushes local changes of everything except the script text (board, notes, revisions …).
   * `keepCanvas`: canvas collections whose local section is known but may be incomplete – the owner's
   * file was loaded without the canvas (saved by an older app version) and cards were moved / typed
   * before the shared document was shown (D-060 (1)). Like an unknown section: written, nothing deleted.
   * `heldPlace`: marks of the text whose new place is not to be written now (#805).
   */
  pushData(p: Project, keepCanvas?: ReadonlySet<CanvasCollection>, heldPlace?: (k: string) => boolean) {
    let cur = docEntries(projectEntries(p, this.prevOrder()), p.meta);
    if (heldPlace) cur = this.holdPlaces(cur, heldPlace);
    // #419: the old `f/meta` is converted to field items only along with a real edit (opening, collaborators'
    // updates and leaving write nothing); then all of it in this transaction.
    const join = this.metaJoin;
    const changed = this.userChanged(cur);
    if (join && !changed) {
      cur = new Map([...cur].filter(([k]) => !join.has(k)));
      cur.set('f/meta', this.shadowKV.get('f/meta')!);
    } else if (join && this.map('meta').size) {
      // A collaborator converted it meanwhile: only the fields this user changed are written (a cleared one
      // deleted), never the rest of an old state over theirs.
      for (const k of join.keys()) if (!cur.has(k)) this.shadowKV.set(k, join.get(k)!);
      cur = new Map([...cur].filter(([k, v]) => join.get(k) !== v));
    }
    // D-132: merely having a document of an older app open (remote updates, leaving) never joins its
    // lines – that would make it read-only for the older app. The join goes with the first real edit.
    if (this.writeLevel() < LINES_LEVEL && !this.edited && !changed) return;
    // A canvas section that is unknown (project last saved by an app version without the canvas,
    // e.g. in a merge or a file replayed by the owner) deletes nothing: its absence is not a deletion.
    const canvas = p.beatBoard.canvas;
    const keep = new Set<string>(keepCanvas);
    // A section started here without knowing the document's (partial) deletes what this session wrote itself (#573 –
    // the alternate taken into the script again, a stash item returned), never anything else.
    const partial = new Set<string>();
    const hold = (known: boolean, ...cols: string[]) => {
      for (const c of cols) {
        keep.add(c);
        if (known) partial.add(c);
      }
    };
    if (!canvas?.pos) keep.add('bpos');
    if (!canvas?.type) keep.add('btype');
    if (!canvas?.links) keep.add('bedge');
    if (!canvas?.scenes) keep.add('bscn');
    if (!canvas?.chrono) keep.add('bchr');
    if (!canvas?.seq) keep.add('bseq');
    if (!canvas?.tags) keep.add('btag');
    if (!canvas?.work || boardWorkPartial.has(canvas.work)) hold(!!canvas?.work, 'bwork');
    // An unknown shot list (a file of an app before shots, D-144) deletes nothing either.
    if (!p.shots || shotsPartial.has(p)) hold(!!p.shots, 'shots');
    // Unknown colours of the script (an app before colours, D-147) delete nothing either.
    if (!p.scriptColors || colorsPartial.has(p)) hold(!!p.scriptColors, 'hrule', 'ccol');
    // Unknown research (an app before research, D-149) deletes nothing either – nor resets the style.
    if (!p.research || researchPartial.has(p)) hold(!!p.research, 'rnote', 'rref', 'rcite', 'rord');
    // An unknown section of assignments, statuses and tasks (a file from before it, D-174) deletes nothing either.
    if (!p.work || workPartial.has(p)) hold(!!p.work, 'wst', 'wmark', 'wtask', 'word');
    // Unknown alternates (an older file, D-172) delete nothing either.
    if (!p.alts || altsPartial.has(p)) hold(!!p.alts, 'alt');
    // An unknown stash (an older file, D-173) deletes nothing either.
    if (!p.stash || stashPartial.has(p)) hold(!!p.stash, 'stash', 'sblk');
    // Unknown branches (an older file, D-179) delete nothing either.
    if (!p.branches || branchesPartial.has(p)) hold(!!p.branches, 'brn');
    // Not a season / an episode here (D-180): their records are never deleted on that account.
    if (!p.season) {
      keep.add('sep');
      keep.add('scard');
    }
    if (!p.episode) keep.add('ecard');
    // Unknown translations (an older file, D-181) delete nothing either.
    if (!p.translations || translationsPartial.has(p)) hold(!!p.translations, 'tr');
    // An unknown chat (an older file, D-182) deletes nothing either.
    if (!p.chat || chatPartial.has(p)) hold(!!p.chat, 'chat');
    // Conflict records are never deleted because one is missing (an older file, an offline device).
    for (const col of CONFLICT_COLLECTIONS) keep.add(col);
    // A beat this push deletes takes its canvas records along – also from an unknown / protected
    // section: a missing beat is a deletion, not an unknown (#31). Only records this window has seen
    // (the shadow); a colleague's concurrent write stays.
    const goneBeats = new Set<string>();
    if (keep.has('bpos') || keep.has('btype') || keep.has('bedge') || keep.has('bscn') || keep.has('bchr') || keep.has('btag') || keep.has('bwork')) {
      for (const k of this.shadowKV.keys()) if (k.startsWith('beats/') && !cur.has(k)) goneBeats.add(k.slice(6));
    }
    /** Links (as seen by this window) of a deleted beat – they go with it, also from a protected section. */
    const goneLinks = new Set<string>();
    if (keep.has('bedge') && goneBeats.size) {
      for (const [k, v] of this.shadowKV) {
        if (!k.startsWith('bedge/')) continue;
        try {
          const l = JSON.parse(v) as { f?: unknown; t?: unknown };
          if (goneBeats.has(l.f as string) || goneBeats.has(l.t as string)) goneLinks.add(k.slice(6));
        } catch {
          /* unreadable: kept */
        }
      }
    }
    /** Sequences (as seen by this window) of an act this push deletes – they go with it, also from an unknown section. */
    const goneSeq = new Set<string>();
    if (keep.has('bseq')) {
      const goneActs = new Set<string>();
      for (const k of this.shadowKV.keys()) if (k.startsWith('acts/') && !cur.has(k)) goneActs.add(k.slice(5));
      if (goneActs.size) {
        for (const [k, v] of this.shadowKV) {
          if (!k.startsWith('bseq/')) continue;
          try {
            if (goneActs.has((JSON.parse(v) as { a?: unknown }).a as string)) goneSeq.add(k.slice(5));
          } catch {
            /* unreadable: kept */
          }
        }
      }
    }
    /** Addresses an item stopped referencing in this push (candidates of phase 2's cleanup). */
    const dropped = new Set<string>();
    /** Research notes whose records this push writes (their pictures go with them – #352 part B). */
    const notesWritten = new Set<string>();
    /** Items deleted here since the last read and back now. */
    const returned = new Set<string>();
    /** Revision marks written by this push: they fit the texts as they are here (they go before the stash's). */
    const marksWritten = new Set<string>();
    this.doc.transact((tr) => {
      for (const [k, v] of cur) {
        if (this.shadowKV.get(k) === v) continue;
        const [col, key] = splitKey(k);
        if (col === 'revmarks') marksWritten.add(key);
        if (col === 'alt' && this.altTwins.has(key) && altVersion(v) !== altVersion(this.shadowKV.get(k))) this.dropTwins(key);
        if (col === 'rnote') notesWritten.add(key);
        // A record already deleted in the document (an older list sent again) isn't written back.
        if (col === 'conflicts' && this.map('cgone').has(key)) continue;
        // … nor its resolved mark replaced; written only as a trace's (the chosen version – no name / time).
        if (col === 'cres' && this.map('cgone').has(key)) {
          if (this.map('cres').has(key)) continue;
          let chosen: unknown;
          try {
            chosen = (JSON.parse(v) as { chosen?: unknown }).chosen;
          } catch {
            /* unreadable */
          }
          if (typeof chosen !== 'string') continue;
          const trace = JSON.stringify({ chosen });
          this.map(col).set(key, trace);
          this.shadowKV.set(k, trace);
          continue;
        }
        // Locked pages (#345): anchors moved by typing never undo a colleague's unlock nor overwrite their anchors.
        if (k === 'f/pageLock') {
          const send = lockToSend(this.shadowKV.get(k), v, this.map('f').get('pageLock') as string | undefined, stableStringify);
          if (send === null) continue;
          this.map(col).set(key, send);
          this.shadowKV.set(k, send);
          continue;
        }
        // Deleted in the document since this session saw it, edited here (#571, D-199): the edit wins, as in a file
        // merge – and the conflict list says that the item was deleted.
        const had = this.shadowKV.get(k);
        const back = this.concurrent && had !== undefined && this.docSeen.has(k) && !this.map(col).has(key) && !this.concurrent.awaited(col, key);
        // A silent change alone (a position) brings nothing back: the next read takes the item away here too.
        if (back && this.concurrent!.silentEdit(col, key, had, v)) {
          this.shadowKV.set(k, v);
          continue;
        }
        // (Told once it is written: the record is named after the version that brought the item back.)
        const tell = () => {
          if (back) this.addRecords(this.concurrent!.deletedEdits(col, key, had, v));
        };
        if (!this.docSeen.has(k) && this.goneSeen.has(k)) returned.add(k);
        this.wrote.add(k);
        if (isImageCollection(col) && this.writeSplit(col, key, v, dropped)) {
          this.shadowKV.set(k, v);
          tell();
          continue;
        }
        // Changed in the document since this session saw it – a collaborator's edit not read yet (#562): merged with
        // it against the version seen, never written over it (the shadow keeps the local value: the next read brings
        // the merge, a push before it writes nothing again).
        const there = this.map(col).get(key);
        // (A metadata field from the old one value, #419: seen there.)
        const seen = this.docSeen.get(k) ?? this.goneSeen.get(k) ?? join?.get(k);
        const m = this.concurrent && typeof there === 'string' && (there !== seen || this.concurrent.waits(col === 'meta' ? `f/meta/${key}` : `${k}/`)) && !(CONFLICT_COLLECTIONS as readonly string[]).includes(col) ? this.concurrent.merge(col, key, seen, v, there) : null;
        if (m) {
          shiftStashMarks(this.doc, col, key, marksWritten.has(stashRevKey(key)) ? v : there, m.value);
          this.map(col).set(key, m.value);
          m.done();
          // The project here still has its own value: the next push before a read merges against it again – against
          // the merged one the collaborator's fields would look changed back here (#571).
          this.docSeen.set(k, v);
          this.shadowKV.set(k, v);
          continue;
        }
        this.map(col).set(key, v);
        this.docSeen.set(k, v);
        this.shadowKV.set(k, v);
        tell();
      }
      /** Items deleted here that a collaborator edited meanwhile: they stay (with their place). */
      const stay = new Set<string>();
      let strips: string[] | null = null;
      const stripsNow = () => (strips ??= [...cur].filter(([x]) => x.startsWith('strips/')).map((x) => x[1]));
      // (What goes with another item – its place, links, parts – after all the items.)
      const gone = [...this.shadowKV.keys()].filter((k) => !cur.has(k));
      const stashRevs = (k: string) => k.startsWith(`revmarks/${stashRevKey('')}`);
      for (const k of [...gone.filter((k) => !WITH_ITEM.has(splitKey(k)[0]) && !stashRevs(k)), ...gone.filter((k) => WITH_ITEM.has(splitKey(k)[0])), ...gone.filter(stashRevs)]) {
        // The shots' project option goes with the list: an unknown / partial list never resets it (D-144).
        if (k === 'f/shotOpts' && keep.has('shots')) continue;
        if (k === 'f/rstyle' && keep.has('rnote')) continue;
        // A season's / an episode's ids go with their records (D-180).
        if ((k === 'f/season' && keep.has('sep')) || (k === 'f/episode' && keep.has('ecard'))) continue;
        const [col, key] = splitKey(k);
        // The place of an item of an unknown list (#287, D-192) is kept with the list.
        const own = this.wrote.has(k);
        // (A stash paragraph returned to the script goes: never twice.)
        const of = stay.size && WITH_ITEM.has(col) && !(col === 'sblk' && p.blocks.some((b) => b.id === key)) && !(col === 'strips' && sceneIn(stripsNow(), this.shadowKV.get(k)!)) ? itemsOf(col, key, this.shadowKV.get(k)!) : [];
        if (of.some((x) => stay.has(x)) && of.every((x) => stay.has(x) || cur.has(x))) {
          stay.add(k);
          this.shadowKV.delete(k);
          continue;
        }
        // The marks of an unknown stash (#835) stay with it, those of what stays in it too.
        if (stashRevs(k)) {
          const id = key.slice(stashRevKey('').length);
          if (keep.has('sblk') && !own) continue;
          if (stay.has(`sblk/${id}`) || stay.has(`stash/${id}`)) {
            this.shadowKV.delete(k);
            continue;
          }
        }
        if (col === 'pord' && ((keep.has(key.slice(0, key.indexOf(':'))) && !(own && partial.has(key.slice(0, key.indexOf(':'))))))) continue;
        if (keep.has(col) && !(own && partial.has(col)) && !((col === 'bpos' || col === 'btype' || col === 'bscn' || col === 'bchr' || col === 'btag') && goneBeats.has(key)) && !(col === 'bwork' && key.startsWith('c:') && goneBeats.has(key.slice(2))) && !(col === 'bedge' && goneLinks.has(key)) && !(col === 'bseq' && goneSeq.has(key))) continue;
        // Edited by a collaborator since this session saw it (#571, D-199): the edit wins over the deletion, as in a
        // file merge – the next read brings the item back, and the conflict list says why.
        const there = this.map(col).get(key);
        const seen = this.docSeen.get(k) ?? join?.get(k);
        if (col === 'alt') this.dropTwins(key);
        // (A split item's pictures are apart: a picture changed there is an edit too.)
        const [refsWas, refsNow] = this.concurrent && isImageCollection(col) ? this.refsChanged(col, key) : ['', ''];
        if (this.concurrent && typeof there === 'string' && seen !== undefined && (there !== seen || refsWas !== refsNow)) {
          const told = this.concurrent.deletedEdits(col, key, withRefs(seen, refsWas), withRefs(there, refsNow));
          // A metadata field (a setting) cleared here, edited there: cleared, the other version in the list.
          this.addRecords(this.concurrent.cleared(col, key, seen, there));
          // (An alternate a collaborator edited stays without a record – D-172: it is there to be read. So does a part
          // moved to another whole.)
          // (A stash paragraph returned to the script: the edit is in the list only, never the paragraph twice, #631.)
          if (told.size && col === 'sblk' && p.blocks.some((b) => b.id === key)) this.addRecords(told);
          else if (told.size || col === 'alt' || this.concurrent.moved(col, seen, there)) {
            this.addRecords(told);
            this.shadowKV.delete(k);
            stay.add(k);
            continue;
          }
        }
        this.concurrent?.clearedAwaited(col === 'meta' ? `f/meta/${key}` : `${k}/`);
        this.map(col).delete(key);
        this.shadowKV.delete(k);
        this.wrote.delete(k);
        if (seen !== undefined) this.goneSeen.set(k, seen);
        this.docSeen.delete(k);
        // A split item goes with its references (its images: phase 2's cleanup below).
        if (isImageCollection(col)) {
          this.map(refCollection(col)).delete(key);
          for (const h of this.img.refs.get(k) ?? []) dropped.add(h);
          this.img.refs.delete(k);
          this.img.unresolved.delete(k);
        }
      }
      // A place whose item is gone (moved while a collaborator deleted it, #287 D-192): removed with a real edit –
      // only of a record this session saw deleted (not one still on its way) and not of an item this project
      // still has (a read is to come; removing it now would only be written again by the next push).
      if (changed) {
        for (const key of [...this.map('pord').keys()]) {
          const at = key.indexOf(':');
          const rec = `${key.slice(0, at)}/${key.slice(at + 1)}`;
          if (at > 0 && isRecordOrder(key.slice(0, at)) && this.seenRec.has(rec) && !cur.has(`pord/${key}`) && !this.map(key.slice(0, at)).has(key.slice(at + 1))) {
            this.map('pord').delete(key);
            this.shadowKV.delete(`pord/${key}`);
          }
        }
      }
      this.repairImages(p);
      // A research note's picture (#352 part B) goes with the note's record when this update writes it (its
      // reference is in the note's text – a picture the document has already costs nothing); the pictures of
      // notes not written are repairs (once per session, as D-084, G4 Z5).
      const notes = p.research?.notes ?? [];
      this.writeScriptImages([...p.blocks, ...(p.stash?.paras ?? []), ...notePictures(notes.filter((n) => !notesWritten.has(n.id)))], p.scriptImages, false);
      this.writeScriptImages(notePictures(notes.filter((n) => notesWritten.has(n.id))), p.scriptImages, true);
      if (this.converting) this.cleanImages(p, dropped);
      // A deleted conflict's record is dropped on purpose (its `cgone` mark stays and wins).
      for (const c of p.mergeConflicts ?? []) {
        if (c.state !== 'gone' || !this.map('conflicts').has(c.id)) continue;
        this.map('conflicts').delete(c.id);
        this.shadowKV.delete(`conflicts/${c.id}`);
      }
      // D-185: a write of this app raises the level to its format number, in the same update (#140); merely
      // having the document open writes nothing and raises nothing. A project of a higher level (a newer
      // app's state – in tests, a newer client) carries its level as before.
      if (tr.changed.size || writeLevelOf(p) > APP_LEVEL) this.raiseWriteLevel(p);
      this.concurrent?.marks(tr, returned);
      // The owner's first real write says its version reads the split layout (never a write of its own:
      // opening a project writes nothing). Conversion starts with the next push.
      if (this.owner && !this.converting && tr.changed.size) this.doc.getMap<unknown>(LAYOUT_MAP).set('img', 1);
    }, LOCAL_ORIGIN);
    // #419: converted (the old `f/meta` deleted with this write) – from now on only field items.
    if (!cur.has('f/meta')) this.metaJoin = null;
  }

  // ------------------------------------------------------------------ images (D-084)

  /** Phase 2 converts items only once the owner's version reads the split layout (D-084). */
  private get converting(): boolean {
    return this.mode === 'split' && this.doc.getMap<unknown>(LAYOUT_MAP).get('img') === 1;
  }

  /** The owner's session (a version that reads the split layout): its first write lets phase 2 convert. */
  ownerReady() {
    if (this.mode === 'split') this.owner = true;
  }
  private owner = false;

  /** Images the last read took from the local project: the next push writes them back. */
  hasRepairs(): boolean {
    return this.img.repairs.size > 0;
  }

  /** The valid image stored under `h` (its content gives `h`), or undefined. */
  private image(h: string): string | undefined {
    const raw = this.doc.getMap<unknown>(IMG_MAP).get(h);
    if (typeof raw !== 'string') return undefined;
    if (this.checked.get(h) === raw) return raw;
    if (!validImage(h, raw)) return undefined;
    this.checked.set(h, raw);
    return raw;
  }

  /**
   * Joins split images back into their items (in `values`, never in the parse cache): Bible images in
   * the order of `bimg`, then images still inside the item that no reference has (added by an earlier
   * version); a beat's image inside its item wins (an earlier version set it last), else `beatimg`. A
   * reference without a valid image takes the image from the local project (a repair) or stays
   * unresolved – never shown, never deleted.
   */
  private joinImages(kv: Map<string, string>, values: Map<string, unknown>, base: Project): ImageState {
    const st = noImages();
    let local: Map<string, string> | null = null;
    const resolve = (h: string): string | undefined => {
      const d = this.image(h);
      if (d) return d;
      if (!isAddress(h)) return undefined;
      local ??= imagesByAddress(base);
      const own = local.get(h);
      // Once per address and session: a collaborator deleting an image over and over never makes every
      // editor upload it again each time (G4 Z5) – it is still shown from the local copy.
      if (own && !this.repaired.has(h)) st.repairs.set(h, own);
      return own;
    };
    // A picture an image paragraph shows (#359, D-177) is no orphan.
    const used = this.scriptRefs();
    /** Addresses joined once already: a first occurrence costs nothing (its bytes are in the document). */
    const once = new Set<string>();
    let joined = 0;
    /** How often each address appears in the local project's own version of an item (its fallback). */
    const baseOf = (col: ImageCollection, id: string): Map<string, number> => {
      const list =
        col === 'bible'
          ? (base.bible.entities.find((e) => e.id === id)?.images ?? [])
          : [(col === 'beats' ? base.beatBoard.beats : (base.shots ?? [])).find((b) => b.id === id)?.image].filter((x): x is string => typeof x === 'string');
      const m = new Map<string, number>();
      for (const x of list) if (isImageData(x)) m.set(imageAddress(x), (m.get(imageAddress(x)) ?? 0) + 1);
      return m;
    };
    for (const col of IMAGE_COLLECTIONS) {
      const refCol = refCollection(col);
      for (const [k] of this.map(refCol).entries()) if (!kv.has(`${col}/${k}`)) st.orphanRefs.add(k);
      for (const [k, v] of values) {
        if (!k.startsWith(col + '/') || !isObj(v)) continue;
        const id = k.slice(col.length + 1);
        if (!kv.has(`${refCol}/${id}`)) continue; // inline item
        const refs = refList(refCol, values.get(`${refCol}/${id}`));
        st.refs.set(k, refs);
        for (const h of refs) used.add(h);
        const unresolved: { pos: number; h: string }[] = [];
        const found: string[] = [];
        let fallback: Map<string, number> | null = null;
        refs.forEach((h, pos) => {
          const d = resolve(h);
          if (!d) return void unresolved.push({ pos, h });
          // Repeated references count against a budget: a few bytes of them never multiply one image
          // into hundreds of megabytes (G4 Z1). Beyond it an image the local project has in this very
          // item is still shown (as often as it is there) – nothing the user had ever disappears (G4b C2);
          // others stay unresolved (not shown, never removed).
          if (!once.has(h)) once.add(h);
          else if (joined + d.length <= MAX_JOIN_BYTES) joined += d.length;
          else {
            fallback ??= baseOf(col, id);
            const n = fallback.get(h) ?? 0;
            if (!n) return void unresolved.push({ pos, h });
            fallback.set(h, n - 1);
          }
          found.push(d);
        });
        if (unresolved.length) st.unresolved.set(k, unresolved);
        if (col === 'bible') {
          // Images inside the item that no RESOLVED reference shows stay (an earlier version added them,
          // or the reference's image is missing – this copy is then the only one; G4b C7).
          const known = new Set(found.map(imageAddress));
          const inner = Array.isArray(v.images) ? v.images.filter((x) => !isImageData(x) || !known.has(imageAddress(x))) : [];
          values.set(k, { ...v, images: [...found, ...inner] });
        } else if (!isImageData(v.image) && found.length) {
          values.set(k, { ...v, image: found[0] });
        }
      }
    }
    const imgs = this.doc.getMap<unknown>(IMG_MAP);
    for (const h of imgs.keys()) if (isAddress(h) && !used.has(h)) st.orphanImgs.add(h);
    for (const h of [...this.checked.keys()]) if (!imgs.has(h)) this.checked.delete(h);
    return st;
  }

  /**
   * Writes a Bible item / beat split when the document has it split (both phases) or – phase 2 – when
   * it has a data: URL image. Always the item AND its references (a concurrent delete of the item then
   * loses against this edit, images included); an image only for an address new to the item, in the
   * same transaction (a concurrent cleanup can't orphan it). False = written inline by the caller.
   */
  private writeSplit(col: ImageCollection, key: string, v: string, dropped?: Set<string>): boolean {
    if (this.mode === 'inline') return false;
    const refCol = refCollection(col);
    const split = this.map(refCol).has(key);
    if (!split && !this.converting) return false;
    let item: Record<string, unknown>;
    try {
      const x: unknown = JSON.parse(v);
      if (!isObj(x)) return false;
      item = { ...x };
    } catch {
      return false;
    }
    const k = `${col}/${key}`;
    const pairs: [string, string][] = [];
    if (col === 'bible') {
      const list = Array.isArray(item.images) ? item.images : [];
      for (const s of list) if (isImageData(s)) pairs.push([imageAddress(s), s]);
      const rest = list.filter((s) => !isImageData(s));
      if (!split && !pairs.length) return false;
      if (rest.length) item.images = rest;
      else delete item.images;
    } else {
      if (isImageData(item.image)) {
        pairs.push([imageAddress(item.image), item.image]);
        delete item.image;
      } else if (!split) return false;
    }
    let refs = pairs.map(([h]) => h);
    // References the user never saw (no image here) go back to where they were: never removed unseen.
    // A beat (a shot) has one image: an unseen one stays only while no image is set locally.
    const unseen = this.img.unresolved.get(k) ?? [];
    if (unseen.length && !(col !== 'bible' && refs.length)) refs = reinsert(refs, unseen);
    const before = this.img.refs.get(k) ?? [];
    const known = new Set(before);
    const imgs = this.doc.getMap<string>(IMG_MAP);
    for (const [h, s] of pairs) if (!known.has(h) || !this.image(h)) imgs.set(h, s);
    // Changed by a collaborator since this session saw it (#562): merged as any item (its images are apart).
    const mine = stableStringify(item);
    let own = mine;
    const there = this.map(col).get(key);
    const seen = this.docSeen.get(k) ?? this.goneSeen.get(k);
    const m = this.concurrent && typeof there === 'string' && (there !== seen || this.concurrent.waits(`${k}/`)) ? this.concurrent.merge(col, key, seen, own, there) : null;
    if (m) own = m.value;
    this.map(col).set(key, own);
    m?.done();
    this.docSeen.set(k, mine); // (what the project here has – as in pushData)
    // Pictures not changed here: a collaborator's picture not read yet stays.
    const theirs = this.concurrent && split && JSON.stringify(refs) === JSON.stringify(before) ? this.map(refCol).get(key) : undefined;
    this.map(refCol).set(key, theirs ?? (col === 'bible' ? JSON.stringify(refs) : JSON.stringify(refs[0] ?? null)));
    const kept = new Set(refs);
    for (const h of before) if (!kept.has(h)) dropped?.add(h);
    this.img.refs.set(k, refs);
    return true;
  }

  /** The pictures of a split item as this session saw them and as the document has them now (the same = '' twice). */
  private refsChanged(col: ImageCollection, key: string): [string, string] {
    const raw = this.map(refCollection(col)).get(key);
    const known = this.img.refs.get(`${col}/${key}`);
    if (typeof raw !== 'string' || !known) return ['', ''];
    const was = col === 'bible' ? JSON.stringify(known) : JSON.stringify(known[0] ?? null);
    return raw === was ? ['', ''] : [was, raw];
  }

  /** Addresses of the pictures the script's elements in the document show (#359, D-177). */
  private scriptRefs(): Set<string> {
    const out = new Set<string>();
    // Image paragraphs in the stash (D-173) keep their pictures too.
    for (const raw of this.map('sblk').values()) {
      try {
        const x = JSON.parse(raw) as { type?: unknown; img?: { src?: unknown } };
        const src = x.img?.src;
        if (x.type === 'image' && isAddress(src)) out.add(src);
      } catch {
        /* no address */
      }
    }
    // Pictures research notes show (#352 part B): the addresses in their texts.
    for (const raw of this.map('rnote').values()) {
      if (typeof raw !== 'string' || !raw.includes('![')) continue;
      try {
        const x = JSON.parse(raw) as { text?: unknown };
        if (typeof x.text === 'string') for (const h of keptNoteImages(x.text)) out.add(h);
      } catch {
        /* no address */
      }
    }
    for (const m of this.blocks) if (m instanceof Y.Map && m.get('type') === 'image') {
      // The address even of a reference otherwise unreadable (a faulty client): never cleaned up under it.
      const raw = m.get('img');
      try {
        const src = typeof raw === 'string' ? (JSON.parse(raw) as { src?: unknown }).src : undefined;
        if (isAddress(src)) out.add(src);
      } catch {
        /* no address */
      }
    }
    return out;
  }

  /**
   * The pictures of a script read from the document (#359, D-177): each a valid `img/<address>` (its content
   * gives the address), else the open project's or this window's own copy (written back by the next push).
   * Undefined = none.
   */
  private scriptImagesOf(blocks: readonly Pick<Block, 'type' | 'img'>[], base: Project, repairs: Map<string, string>): Record<string, string> | undefined {
    const out: Record<string, string> = {};
    let n = 0;
    for (const h of usedAddresses(blocks)) {
      let d = this.image(h);
      if (!d) {
        // Only a copy whose content gives the address (a damaged file never spreads it, G4).
        const own = base.scriptImages?.[h];
        d = own && imageAddress(own) === h ? own : rememberedImage(h);
        if (!d) continue;
        // The document lacks it: written back by the controller on its own (D-084), once per session.
        if (!this.repaired.has(h)) repairs.set(h, d);
      }
      rememberImage(h, d);
      out[h] = d;
      n++;
    }
    return n ? out : undefined;
  }

  /**
   * Writes the pictures `blocks` show that the document lacks (#359, D-177) – from `images` or this window's
   * own copy, only when the content gives the address. `always`: an element just inserted or changed (the
   * reference and the picture in one update); otherwise (a repair) once per address and session – a
   * collaborator deleting it over and over never makes every editor upload it again (as D-084, G4 Z5).
   */
  private writeScriptImages(blocks: readonly Pick<Block, 'type' | 'img'>[], images: Readonly<Record<string, string>> | undefined, always: boolean) {
    const imgs = this.doc.getMap<string>(IMG_MAP);
    const gone = this.doc.getMap<unknown>(GONE_MAP);
    for (const h of usedAddresses(blocks)) {
      const have = this.image(h);
      if (have) {
        // Shown again while marked for the cleanup: written again with the reference, so a cleanup running
        // meanwhile elsewhere never leaves the element without it (as `writeSplit`, D-084).
        if (always && gone.has(h)) {
          imgs.set(h, have);
          gone.delete(h);
        }
        continue;
      }
      if (!always && this.repaired.has(h)) continue;
      const given = images?.[h];
      const d = given && imageAddress(given) === h ? given : rememberedImage(h);
      if (!d || imageAddress(d) !== h) continue;
      if (!always) this.repaired.add(h);
      imgs.set(h, d);
      if (gone.has(h)) gone.delete(h);
    }
  }

  /** Images the document lacks that the local project still has (taken by the last read) are written back. */
  private repairImages(p: Project) {
    if (!this.img.repairs.size) return;
    const local = imagesByAddress(p);
    const imgs = this.doc.getMap<string>(IMG_MAP);
    for (const [h, s] of this.img.repairs) {
      this.repaired.add(h);
      if (local.has(h) && !this.image(h) && imageAddress(s) === h) imgs.set(h, s);
    }
    this.img.repairs.clear();
  }

  /**
   * Phase 2: unused images are removed in two steps (D-084). An image no existing item references (in
   * the document now, after this push's writes and with collaborators' changes applied) that this device
   * saw dropped or unused – and that the local project does not have – is first only marked
   * `imggone/<h>` = now; a later push removes it when it is still unused and the mark is `IMG_GRACE_MS`
   * old. Used again meanwhile (a concurrent edit kept its item, someone added it again) – the mark goes.
   * References whose item is gone are removed at once. Never an address of another schema.
   */
  private cleanImages(p: Project, dropped: Set<string>) {
    const gone = this.doc.getMap<unknown>(GONE_MAP);
    const candidates = new Set([...dropped, ...this.img.orphanImgs, ...gone.keys()]);
    const orphanRefs = this.img.orphanRefs;
    this.img.orphanImgs = new Set();
    this.img.orphanRefs = new Set();
    for (const col of IMAGE_COLLECTIONS) {
      const refs = this.map(refCollection(col));
      for (const key of orphanRefs) if (refs.has(key) && !this.map(col).has(key) && !this.concurrent?.awaited(col, key)) refs.delete(key);
    }
    if (!candidates.size) return;
    // Pictures of the script's image paragraphs (#359, D-177) are used while an element shows them.
    const used = this.scriptRefs();
    for (const col of IMAGE_COLLECTIONS) {
      const refCol = refCollection(col);
      for (const [key, raw] of this.map(refCol).entries()) {
        if (!this.map(col).has(key) && !this.concurrent?.awaited(col, key)) continue;
        try {
          for (const h of refList(refCol, JSON.parse(raw))) used.add(h);
        } catch {
          /* unreadable references: nothing counted – but nothing they might name is deleted either */
          return;
        }
      }
    }
    const local = imagesByAddress(p);
    const imgs = this.doc.getMap<unknown>(IMG_MAP);
    const now = this.clock();
    for (const h of candidates) {
      const mark = gone.get(h);
      if (!isAddress(h) || !imgs.has(h) || used.has(h) || local.has(h)) {
        if (mark !== undefined) gone.delete(h);
        continue;
      }
      if (typeof mark !== 'number' || !Number.isFinite(mark)) gone.set(h, now);
      else if (now - mark >= IMG_GRACE_MS) {
        imgs.delete(h);
        gone.delete(h);
      }
    }
  }
}

/** Shared collections of the Beat Board canvas (positions, card types, causal links, further scenes, chronology, sequences, tags). */
export type CanvasCollection = 'bpos' | 'btype' | 'bedge' | 'bscn' | 'bchr' | 'bseq' | 'btag';

/** The id of a shared text ('' = none). */
const itemKey = (yt: unknown): string => (yt instanceof Y.Text && yt._item ? `${yt._item.id.client}:${yt._item.id.clock}` : '');
/** Alternates not shown (id, as read), by the one shown instead of them. */
type Twins = Map<string, [id: string, raw: string][]>;

/** An alternate's version (its type, text, formatting and footnotes) in its record. */
function altVersion(raw: string | undefined): string {
  try {
    const a = JSON.parse(raw ?? '') as Record<string, unknown>;
    return stableStringify([a.type, a.text, a.fm ?? []]);
  } catch {
    return '';
  }
}

/**
 * The paragraph `dom[i]` (`was` in the document) split: the end of its text is the end of one of the new paragraphs right
 * after it (one cut elsewhere and pasted between them was `moved` there, #804). `at` = where that end starts.
 */
function splitOff(was: string, dom: readonly Block[], i: number, added: ReadonlySet<string>, moved: ReadonlySet<string>): { id: string; at: number } | null {
  const now = dom[i].text;
  const { p } = textDiff(was, now); // (never inside an emoji: its place goes into `pd`, #614)
  let q = p;
  while (q < was.length && !was[q].trim()) q++;
  // (The space at the split: with the end, or gone. First one that is just that end – a pasted one may end with the same words.)
  for (const [at, whole] of [[p, true], [q, true], [p, false], [q, false]] as const) {
    const end = was.slice(at);
    if (!end.trim() || now.endsWith(end)) continue;
    for (let j = i + 1; j < dom.length && (added.has(dom[j].id) || moved.has(dom[j].id)); j++) if (added.has(dom[j].id) && (whole ? dom[j].text === end : dom[j].text.endsWith(end))) return { id: dom[j].id, at };
  }
  return null;
}

/**
 * Only the brackets around the text put there or taken away (Tab to a parenthetical and back): the text with the first one
 * done, null = another edit. Written as two edits, the words between them stay the same ones.
 */
function bracketed(was: string, now: string): string | null {
  if (was.trim() && now === `(${was})`) return `(${was}`;
  const inside = /^\s*\(([\s\S]*)\)\s*$/.exec(was)?.[1];
  return inside?.trim() && inside === now ? was.slice(was.indexOf('(') + 1) : null;
}

/** Whether nearly nothing of `was` stays in `now`: a new text, not an edit of the old one. */
function writtenOver(was: string, now: string): boolean {
  if (!was.trim()) return false;
  const L = textDiff(was, now);
  const stays = L.p + was.length - L.oldEnd;
  // (A scene restored: a heading may have a letter of „OMITTED“ at its end, #772.)
  return stays === 0 || (was.length >= 8 && stays * 5 <= was.length) || (was === OMITTED && stays * 2 < was.length);
}

/**
 * Applies the local change shadow -> local onto the shared text. If a collaborator edited the
 * same line meanwhile (shared text != shadow), positions are shifted past their edit. Returns where
 * the inserted text is.
 */
export function applyLocalEdit(yt: Y.Text, shadow: string, local: string, spans?: readonly Span[]): number {
  convertNotes(yt);
  const L = textDiff(shadow, local);
  const shared = yt.toString();
  let p = L.p;
  let end = L.oldEnd;
  if (shared !== shadow) {
    // R = what collaborators changed since our last sync (in shadow coordinates).
    const R = textDiff(shadow, shared);
    const delta = shared.length - shadow.length;
    // Text after R's change moves by delta; a start inside / at R's change goes after it,
    // an end exactly at R's start stays before it (so we never delete their insertion).
    const mapStart = (x: number) => (x < R.p ? x : x >= R.oldEnd ? x + delta : R.newEnd);
    const mapEnd = (x: number) => (x <= R.p ? x : x >= R.oldEnd ? x + delta : R.newEnd);
    p = mapStart(p);
    end = Math.max(p, mapEnd(end));
  }
  if (end > p) yt.delete(p, end - p);
  const ins = local.slice(L.p, L.newEnd);
  // With the local formatting (#353): the inserted text gets exactly its own, never the neighbour's.
  if (ins && spans) insertRuns(yt, p, ins, sliceSpans(spans, L.p, L.newEnd));
  else if (ins) yt.insert(p, ins);
  return p;
}
