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
import { cleanSpans, clearMarks, diffText, flatMarks, groupMarks, keepNotes, mergeSpans, noteIds, sameSpans, shiftMany as shiftMarks, Span, spansKey, spansRecord, tidy } from '../textmarks';
import { CONFLICT_LIMITS, LINES_LEVEL, type BlockRevision, type BranchLink, type ConflictPlace, type MergeConflict, type Project } from '../types';
import { addConflicts, conflictId, copySentence, findMarkers, lineLabel, unionConflicts, valueConflictId, valueHash } from '../conflicts';
import { alignVersions, mergeMarked, mergeShort, mergeTyped } from './mergetext';
import { APP_LEVEL, contentLevel, LV_NARROW_MARKERS, levelOf, mergedStamp, NewerVersion, nextRev, tooNew, writeLevelOf } from '../caps';
import { applyPlan, mergeOrder, restructurePlan, type Src } from './mergesplit';
import { applyEdit, carryEdit, mergeRevisions } from '../revisions';
import { orNone, stashOf, stashRevKey } from '../stash';
import { CONFLICT_COLLECTIONS, docEntries, hasStablePlaces, orderOf, projectEntries, stableStringify, SyncEngine } from '../cloud/engine';
import { imageKey, keptImages, sameImage, type BlockImage } from '../scriptimages';
import { notePictures } from '../notedoc';
import { chatDeletionsWin } from '../chatdata';

// ------------------------------------------------------------------ text

/** 3-way merge of a longer text (D-063): conflicts kept as markers after their sentence. */
export function mergeText(base: string, local: string, remote: string): { text: string; conflict: boolean } {
  const m = mergeMarked(base, local, remote);
  return { text: m.text, conflict: m.found.length > 0 };
}

// ------------------------------------------------------------------ values

const same = (a: unknown, b: unknown) => stableStringify(a) === stableStringify(b);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasIds = (v: unknown): v is { id: string }[] =>
  Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === 'string');

const isPrim = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
const isPrimList = (v: unknown): v is unknown[] => Array.isArray(v) && v.every(isPrim);

/** How a field is merged (D-063): by collection and field, not only the field's name. */
type FieldKind = 'long' | 'short' | 'value' | 'silent' | 'image';
/** Text fields holding citation marks and links (#286, D-194; D-176): `<collection>.<field>`. */
const MARK_FIELDS = new Set(['beats.text', 'bible.description', 'rnote.text']);
const FIELDS: Record<string, Record<string, FieldKind>> = {
  blocks: { type: 'value', color: 'value' },
  beats: { text: 'long', title: 'short', image: 'image', start: 'silent', laneId: 'silent', length: 'silent', sceneId: 'silent' },
  comments: { text: 'long', author: 'silent', at: 'silent' },
  notes: { text: 'long', quote: 'silent', blockId: 'silent', start: 'silent', end: 'silent', author: 'silent' },
  replies: { text: 'long', author: 'silent', at: 'silent' },
  bible: { description: 'long', name: 'short', category: 'short', kind: 'value', bd: 'value', src: 'silent', o: 'silent' },
  blinks: { note: 'long' },
  // Scene breakdown (D-171): a mark's anchor is silent (as a citation's), its item a value; an own category's name a short text.
  bmark: { blockId: 'silent', start: 'silent', end: 'silent', quote: 'silent', entityId: 'value' },
  bcat: { name: 'short', o: 'silent' },
  sdays: { notes: 'long', title: 'short', callTime: 'value', date: 'value', o: 'silent' },
  strips: { label: 'short', day: 'silent', o: 'silent' },
  budget: { note: 'long', description: 'short', o: 'silent' },
  // Shots (D-144): the description merges as a longer text, the image is an image conflict.
  shots: { description: 'long', name: 'short', move: 'short', image: 'image', sceneId: 'value', size: 'value', angle: 'value', o: 'silent' },
  // Research (D-149): a note's text and quotation merge as a longer text; its links are a set (silent);
  // a source's fields are short texts; a citation's anchor is silent (as a ScriptNote's). The formatting of a
  // note's text (#352 part B) follows the merged text afterwards (noteMarks).
  rnote: { text: 'long', quote: 'long', title: 'short', page: 'short', ref: 'value', kind: 'value', tpl: 'value', readme: 'value', readmeAt: 'value', aka: 'value', fm: 'silent', created: 'silent', updated: 'silent', o: 'silent', zotero: 'silent' },
  links: { k: 'silent', id: 'silent' },
  // Identifiers and dates as whole values (a merged DOI / URL nobody wrote would be wrong); authors and editors
  // are lists without ids – compared as a whole value too (both changed = a conflict, nothing lost). A link to
  // Zotero (D-193) is one silent value (never mixed of two sides; another content than its hash = an edit here).
  rref: { o: 'silent', type: 'value', doi: 'value', url: 'value', isbn: 'value', year: 'value', accessed: 'value', lang: 'value', key: 'value', zotero: 'silent' },
  rcite: { blockId: 'silent', start: 'silent', end: 'silent', quote: 'silent', ref: 'value', locator: 'short', o: 'silent' },
  // Places of research items (D-149): the local side's – never a conflict (order only, nothing lost).
  rord: { o: 'silent' },
  pord: { o: 'silent' },
  // Assignments, statuses and tasks (D-174): a task's text and a status' name are short texts; who, when and
  // what it points at are whole values (both changed = the local one, a person never mixed of two); places as research's.
  wtask: { text: 'short', done: 'value', a: 'silent', due: 'value', ref: 'silent', created: 'silent', by: 'silent' },
  wst: { name: 'short', color: 'value' },
  word: { o: 'silent' },
  // Paragraph alternates (D-172): the text merges as a longer text, the type is a value; anchor, place,
  // time and origin silently.
  // (The formatting and footnotes of these copies follow their merged text: copyMarks, #631.)
  alt: { text: 'long', type: 'value', b: 'silent', o: 'silent', at: 'silent', src: 'silent', fm: 'silent' },
  // Stash (D-173): a title merges as a short text, a paragraph's text as a longer one, its type as a value;
  // places, its item, times and an omitted scene's heading id silently (the heading's old text as a longer text).
  stash: { title: 'short', heading: 'long', omit: 'silent', at: 'silent', o: 'silent', hfm: 'silent' },
  sblk: { text: 'long', type: 'value', s: 'silent', o: 'silent', synopsis: 'long', color: 'value', dual: 'value', fm: 'silent' },
  // Branches (D-179): a name as a short text; state and times silently (no conflict record for a state).
  brn: { name: 'short', state: 'silent', st: 'silent', at: 'silent', m: 'silent' },
  // A TV season (D-180): when an episode was made, a card's episode and the bases of the exchange silently –
  // the next exchange compares them again, nothing is lost; the season's name as an episode sees it as a short text.
  sep: { at: 'silent' },
  scard: { e: 'silent', t: 'silent', x: 'silent', ot: 'silent', ox: 'silent' },
  ecard: { s: 'silent', t: 'silent', x: 'silent', ot: 'silent', ox: 'silent' },
  season: { id: 'silent' },
  episode: { sid: 'silent', eid: 'silent', name: 'silent' },
  // Translations (D-181): the text merges as a longer text (both versions kept, never lost); its paragraph,
  // language and the original's fingerprint silently.
  tr: { text: 'long', b: 'silent', l: 'silent', h: 'silent' },
  acts: { name: 'short', o: 'silent', length: 'silent' },
  // Sequences (D-142): a name edited on both sides is reported like an act's, the span merges silently.
  bseq: { n: 'short', a: 'silent', s: 'silent', l: 'silent' },
  lanes: { name: 'short', o: 'silent' },
  // pid: the project's id (D-163) keys only device preferences – two sides' ids never make a conflict record.
  // Intro pages are text merged as text; „i na první straně“ is a switch (#344).
  meta: { title: 'short', credit: 'short', author: 'short', source: 'short', contact: 'short', draftDate: 'value', pid: 'silent', intro: 'long', hfFirst: 'value' },
  plotLines: { name: 'short' },
  noteTags: { name: 'short' },
};
/** Whole collections that are positions / derived data – never reported (local). */
// bedge: causal links (D-111), a concurrent edit of one link is merged silently; hrule / ccol: a heading rule and a
// character's colour (D-147) – cosmetic: rules of both sides united, one changed on both sides = the local one, no record
// chat (D-182): a message is never edited, only deleted – one side's deletion wins over the other's unchanged copy
// (3-way), a deletion on both sides is the same; never a conflict record (nothing of a message is merged in parts).
const SILENT_COLS = new Set(['bpos', 'revmarks', 'bedge', 'bscn', 'hrule', 'ccol', 'chat']);
/**
 * Collections merged field by field, every field silently (local wins only where both sides changed it):
 * the chronology (D-119) – one side's first ordering must not drop the other side's label; the tags of a
 * card (D-143) – one side's value must not drop the other side's characters; its lists (further lines,
 * characters and places) are united like sets (additions of both sides kept).
 */
const SILENT_FIELD_COLS = new Set(['bchr', 'btag', 'wmark', 'bwork']);
/** Whole collections whose items are one value (scene numbers, card types) – never merged in parts. */
const VALUE_COLS = new Set(['scenenums', 'btype']);

/** Where a merge is in the project, and what it found. */
interface JsonCtx {
  /** Collection (or 'f') and item id / key – the place of a record. */
  col: string;
  item: string;
  /** The innermost named list the value is in ('notes' → 'replies' …), for the field rules. */
  scope: string;
  /** Path of the field inside the item, e.g. 'replies[r3].text'. */
  path: string;
  out: Candidate[];
  check: (kind: string, place: ConflictPlace, kept: string, other: string) => 'skip' | 'report';
  /** Whether a conflict of these versions has a record already, in any state (D-098). */
  seen?: (kind: string, place: ConflictPlace, kept: string, other: string) => boolean;
  /** Narrow markers allowed: both sides written by an app that has them (D-098, #112). */
  narrow?: boolean;
  /** The base may not be the remote version's ancestor (MergeOptions.unsure, #548). */
  unsure?: boolean;
  /** Silent values taken from the remote version over a different local one (counted for the message, #554). */
  taken?: { n: number };
  /**
   * Two versions of the shared document (#571, D-199): a field changed on both sides is kept whole and recorded as
   * a value (never a marker in the text).
   */
  whole?: boolean;
  /** Two people writing at once (#695, D-248): a longer text without markers, the other text whole in a value record. */
  unmarked?: boolean;
}
/** A field's value as a record holds it ('' = none). */
export const fieldText = (v: unknown): string => (v === undefined || v === NONE ? '' : typeof v === 'string' ? v : stableStringify(v));
/** A conflict found by a merge, before it becomes a record. */
export interface Candidate {
  kind: 'text' | 'value' | 'image';
  place: ConflictPlace;
  kept: string;
  other: string;
  /** The script line the change was on, in words (#618): it is gone, the record is one of a deleted item (D-199). */
  gone?: string;
}

function fieldKind(ctx: JsonCtx | undefined, key: string, v: unknown): FieldKind {
  if (!ctx) return typeof v === 'string' ? 'short' : 'value';
  if (SILENT_COLS.has(ctx.col)) return 'silent';
  // The status of the script / a scene with a base that may not be the remote version's ancestor (#554, the owner's
  // decision 2026-12-23): a value as any other – this side's kept, the other one recorded (never taken silently).
  if (ctx.unsure && ctx.col === 'wmark' && ctx.path === 's') return 'value';
  // A card's lists of further lines and Bible entries (D-143) are sets: both sides' additions kept.
  if (SILENT_FIELD_COLS.has(ctx.col)) return ctx.path ? (ctx.col === 'btag' && isPrimList(v) ? 'value' : 'silent') : 'value';
  if (VALUE_COLS.has(ctx.col)) return 'value';
  const k = FIELDS[ctx.scope]?.[key];
  if (k) return k;
  // Order and edit times are not work (every edit stamps updatedAt).
  if (key === 'o' || key === 'rank' || key === 'updatedAt') return 'silent';
  return typeof v === 'string' ? 'short' : 'value';
}

/** The kind of a record's field: the innermost list or section and the name in it. */
const kindAt = (p: ConflictPlace): FieldKind | undefined => {
  const m = /(?:([^.[\]]+)\[[^\]]*\]\.)?([^.[\]]+)$/.exec(p.field);
  return m ? FIELDS[m[1] ?? (p.col === 'f' ? p.item : p.col)]?.[m[2]] : undefined;
};
/** Whether the place holds a text merged by words (`other` = when its kind isn't known). */
export const isTextPlace = (p: ConflictPlace, other: boolean): boolean => ((k) => (k ? k === 'long' || k === 'short' : other))(kindAt(p));

/** Max new conflict records per merge (D-062); the rest is one summary record. */
export const CONFLICT_RECORD_LIMIT = 200;

/** Marker for "absent" (a key / list item that isn't there). */
const NONE = Symbol('none');

/**
 * 3-way merge of a JSON value (D-063): objects field by field, lists of objects with an `id` united
 * by id, sets of simple values united; longer texts with markers, short texts merged where certain;
 * a real conflict keeps the local value and (with `ctx`) is reported. Absent on one side: deleted
 * there (if the other side didn't change it) or added on the other; deleted vs changed: the change.
 * A base that may not be the remote version's ancestor (`ctx.unsure`, #548): only a remote value equal to the
 * base's is known to be unchanged there; any other – absent too – is not taken for the remote side's deletion
 * or change of the base: absent there -> the local one, different -> both kept as if new on both sides.
 */
export function mergeJson(base: unknown, local: unknown, remote: unknown, key = '', ctx?: JsonCtx): unknown {
  if (same(local, remote)) return local;
  /** The base of the parts (fields, items of a list): each part decides against its own base again. */
  const partsBase = base;
  if (ctx?.unsure) {
    if (same(remote, base)) return local;
    base = NONE;
  }
  // Sentences with markers aligned first (#32): another order of the same versions is not an edit.
  if (typeof local === 'string' && typeof remote === 'string') {
    // (once: no recursion – the aligned texts are merged as they are)
    [local, remote] = alignVersions(typeof base === 'string' ? base : '', local, remote);
    if (same(local, remote)) return local;
  }
  if (same(local, base)) return remote;
  if (same(remote, base)) return local;
  if (local === NONE || remote === NONE) return local === NONE ? remote : local;
  const at = (k: string) => (ctx ? { ...ctx, path: ctx.path ? `${ctx.path}.${k}` : k } : undefined);
  const report = (kind: Candidate['kind'], kept: string, other: string) => {
    if (!ctx) return;
    const place = { col: ctx.col, item: ctx.item, field: ctx.path || key };
    if (ctx.check(kind, place, kept, other) === 'report') ctx.out.push({ kind, place, kept, other });
  };
  // A silent value (positions, links, marks – no record) with a base that may not be the remote version's
  // ancestor (#548): decided against the base as with any base – only the remote side's absence is no deletion.
  const silent = () => {
    if (!(ctx?.unsure && local !== NONE && remote !== NONE && same(local, partsBase))) return local;
    if (ctx.taken) ctx.taken.n++; // taken from the other version: the message says so (#554)
    return remote;
  };
  // A whole record of a field-by-field silent collection that is not an object on both sides: the local one.
  if (ctx && SILENT_FIELD_COLS.has(ctx.col) && !ctx.path && !(isObj(local) && isObj(remote))) return silent();
  const fk = fieldKind(ctx, key, local);
  if (fk === 'silent') return silent();
  if (ctx?.whole && !(isObj(local) && isObj(remote)) && !(isPrimList(local) && isPrimList(remote)) && !(hasIds(local) && hasIds(remote))) {
    if (typeof local === 'string' && typeof remote === 'string' && (fk === 'long' || fk === 'short')) {
      const b = typeof base === 'string' ? base : '';
      const marks = MARK_FIELDS.has(`${ctx.col}.${ctx.path || key}`);
      const m = fk === 'long' ? mergeMarked(b, local, remote, undefined, { narrow: true, marks }) : null;
      const s = fk === 'short' ? mergeShort(b, local, remote) : null;
      if (m && !m.found.length) return m.text;
      if (s && !s.conflict) return s.text;
      // The same place changed: the local text there, what the other one changed elsewhere in it too (#695).
      const t = mergeTyped(b, local, remote, marks);
      if (t.other !== undefined) report('value', t.text, t.other);
      return t.text;
    }
    report('value', fieldText(local), fieldText(remote));
    return local;
  }
  if (typeof local === 'string' && typeof remote === 'string') {
    const b = typeof base === 'string' ? base : '';
    if (fk === 'long') {
      const place = ctx ? { col: ctx.col, item: ctx.item, field: ctx.path || key } : undefined;
      const m = mergeMarked(b, local, remote, ctx && place ? (k, o) => ctx.check('text', place, k, o) : undefined, {
        narrow: !!ctx?.narrow,
        // Citations and links merge whole in the fields that have them (#286, D-194; D-176).
        marks: !!ctx && MARK_FIELDS.has(`${ctx.col}.${ctx.path || key}`),
        seen: ctx?.seen && place ? (k, o) => ctx.seen!('text', place, k, o) : undefined,
      });
      if (ctx?.unmarked && m.found.length) {
        const t = mergeTyped(b, local, remote, MARK_FIELDS.has(`${ctx.col}.${ctx.path || key}`));
        if (t.other !== undefined) report('value', t.text, t.other);
        return t.text;
      }
      for (const f of m.found) if (ctx) ctx.out.push({ kind: 'text', place: { col: ctx.col, item: ctx.item, field: ctx.path || key }, kept: f.kept, other: f.other });
      return m.text;
    }
    if (fk === 'short') {
      if (ctx?.unmarked) {
        const t = mergeTyped(b, local, remote);
        if (t.other !== undefined) report('value', t.text, t.other);
        return t.text;
      }
      const m = mergeShort(b, local, remote);
      if (m.conflict) report('value', m.conflict.kept, m.conflict.other);
      return m.text;
    }
    report(fk === 'image' ? 'image' : 'value', local, remote);
    return local;
  }
  if (isObj(local) && isObj(remote)) {
    const b = isObj(partsBase) ? partsBase : {};
    const own = (o: Record<string, unknown>, k: string) => Object.prototype.hasOwnProperty.call(o, k);
    const out: Record<string, unknown> = {};
    for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      const v = mergeJson(own(b, k) ? b[k] : NONE, own(local, k) ? local[k] : NONE, own(remote, k) ? remote[k] : NONE, k, at(k));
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
    const B = byId(hasIds(partsBase) ? partsBase : []);
    const L = byId(local);
    const R = byId(remote);
    const out: unknown[] = [];
    // Local order, then what only the remote side has (in its order).
    for (const id of [...L.keys(), ...[...R.keys()].filter((id) => !L.has(id))]) {
      // The list's name is already the last part of the path (from the object field it is in).
      const head = ctx?.path && key && (ctx.path === key || ctx.path.endsWith('.' + key)) ? ctx.path : `${ctx?.path ? ctx.path + '.' : ''}${key}`;
      const sub = ctx ? { ...ctx, scope: key || ctx.scope, path: `${head}[${id}]` } : undefined;
      const v = mergeJson(B.has(id) ? B.get(id) : NONE, L.has(id) ? L.get(id) : NONE, R.has(id) ? R.get(id) : NONE, '', sub);
      if (v !== NONE) out.push(v);
    }
    return out;
  }
  report('value', stableStringify(local), stableStringify(remote));
  return local; // a really conflicting other value
}

/**
 * The place of a mark of the script's text (a ScriptNote, a citation, a breakdown mark; #790) is one whole: when only one
 * version moved it to another paragraph (or each to another), its offsets and words are that version's too – never mixed.
 */
function wholeAnchor(col: string, value: unknown, local: unknown, remote: unknown) {
  if (!['notes', 'rcite', 'bmark'].includes(col) || !isObj(value) || !isObj(local) || !isObj(remote) || local.blockId === remote.blockId) return;
  const { start, end, quote } = value.blockId === local.blockId ? local : remote;
  Object.assign(value, { start, end, quote });
}

/**
 * A 3-way merge of one item of the shared document (#562): a local edit pushed over a collaborator's edit not read
 * yet, against the version this session saw – as a file merge merges an entry (`key`: the setting's name in `f`, else
 * ''). The conflicts found (the local value kept) as candidates of records. `base` undefined = the item is new on
 * both sides; `whole`: two versions of the shared document (JsonCtx.whole); `unmarked`: JsonCtx.unmarked.
 */
export function mergeItem(col: string, item: string, key: string, base: unknown, local: unknown, remote: unknown, whole = false, unmarked = false): { value: unknown; found: Candidate[] } {
  const found: Candidate[] = [];
  const ctx: JsonCtx = { col, item, scope: col === 'f' ? item : col, path: '', out: found, check: () => 'report', whole, unmarked };
  const value = mergeJson(base === undefined ? NONE : base, local, remote, key, ctx);
  // A research note's formatting follows its merged text, as in a file merge.
  if (col === 'rnote' && isObj(value)) noteMarks(value, base ?? null, local, remote);
  wholeAnchor(col, value, local, remote);
  if (COPY_MARKS[col] && isObj(value)) found.push(...copyMarks(col, value, base ?? null, local, remote));
  return { value, found };
}

/**
 * The fields of one item where a version overwritten by a concurrent edit in the shared document (#562) differs
 * from the one kept: each as a value record (kept / other), by the merge's field rules – silent fields
 * (positions, order, stamps) are no edit to report. No base is known (a version replaced in the document is
 * gone), so every differing field is reported; nothing is merged or written here.
 */
export function overwrittenFields(col: string, item: string, kept: unknown, other: unknown): Candidate[] {
  const out: Candidate[] = [];
  const top: JsonCtx = { col, item, scope: col === 'f' ? item : col, path: '', out, check: () => 'report' };
  const enc = (v: unknown) => (v === NONE ? '' : typeof v === 'string' ? v : stableStringify(v));
  const walk = (k: unknown, o: unknown, key: string, ctx: JsonCtx) => {
    if (k === o || (k !== NONE && o !== NONE && same(k, o))) return;
    if (SILENT_FIELD_COLS.has(col) && ctx.path) return;
    if (fieldKind(ctx, key, k === NONE ? o : k) === 'silent') return;
    const at = (x: string) => ({ ...ctx, path: ctx.path ? `${ctx.path}.${x}` : x });
    if (isObj(k) && isObj(o)) {
      const own = (v: Record<string, unknown>, x: string) => Object.prototype.hasOwnProperty.call(v, x);
      for (const x of new Set([...Object.keys(k), ...Object.keys(o)])) walk(own(k, x) ? k[x] : NONE, own(o, x) ? o[x] : NONE, x, at(x));
      return;
    }
    if (hasIds(k) && hasIds(o)) {
      const K = new Map(k.map((x) => [x.id, x]));
      const O = new Map(o.map((x) => [x.id, x]));
      const head = ctx.path && key && (ctx.path === key || ctx.path.endsWith('.' + key)) ? ctx.path : `${ctx.path ? ctx.path + '.' : ''}${key}`;
      for (const id of new Set([...K.keys(), ...O.keys()])) walk(K.has(id) ? K.get(id) : NONE, O.has(id) ? O.get(id) : NONE, '', { ...ctx, scope: key || ctx.scope, path: `${head}[${id}]` });
      return;
    }
    // A field left out on one side is an empty one (a name, a text); another value cleared is no edit to offer.
    if (o === NONE && typeof k !== 'string') return;
    ctx.out.push({ kind: 'value', place: { col, item, field: ctx.path || key }, kept: enc(k), other: enc(o) });
  };
  walk(kept, other, col === 'f' ? item : '', top);
  out.push(...otherNotes(col, kept, other));
  return out;
}

/** The copies of the script's text (an alternate, the stash): their fields with the text and with its formatting and footnotes. */
const COPY_MARKS: Record<string, readonly [text: string, marks: string] | undefined> = { alt: ['text', 'fm'], sblk: ['text', 'fm'], stash: ['heading', 'hfm'] };
const copyOf = (col: string, side: unknown): { text: string; marks: Span[] } => {
  const at = COPY_MARKS[col];
  const x = at && isObj(side) ? side : {};
  const text = at && typeof x[at[0]] === 'string' ? (x[at[0]] as string) : '';
  return { text, marks: at ? cleanSpans(x[at[1]], text.length) : [] };
};
const noteRecord = (id: string, kept: string, other: string): Candidate => ({ kind: 'value', place: { col: 'footnote', item: id, field: 'text' }, kept, other });
/** The footnotes of a copy of the script's text `other` that `kept` has not, or with another text (#631): each as a record of its own. */
export function otherNotes(col: string, kept: unknown, other: unknown): Candidate[] {
  if (!COPY_MARKS[col]) return [];
  const had = new Map(copyOf(col, kept).marks.flatMap((m) => (m.n ? [[m.n.id, m.n.text] as const] : [])));
  return copyOf(col, other).marks.flatMap((m) => (m.n?.text && had.get(m.n.id) !== m.n.text ? [noteRecord(m.n.id, had.get(m.n.id) ?? '', m.n.text)] : []));
}
/** The text of one of its footnotes; undefined = it has none such. */
export const noteTextIn = (col: string, side: unknown, id: string): string | undefined => copyOf(col, side).marks.find((m) => m.n?.id === id)?.n?.text;
/** Whether two versions of such a copy differ in the formatting (its footnotes aside). */
export function otherFormat(col: string, a: unknown, b: unknown): boolean {
  const of = (x: unknown) => copyOf(col, x).marks.filter((m) => m.k !== 'footnote');
  return !!COPY_MARKS[col] && !sameSpans(of(a), of(b));
}

/**
 * The formatting and footnotes of a copy of the script's text (`COPY_MARKS`) both sides changed (#631): the styles as in
 * the script (per character against the base), a footnote by its id – one added or edited on one side always stays, at
 * its character or the nearest one of the merged text; one deleted there and not edited here goes. Edited on both sides
 * differently (or no character left for it): the other text is returned as a record. `unsure` (JsonCtx): a footnote missing or
 * other than the base's in the remote version is neither its deletion nor its edit – what is here stays, the other text is told.
 */
function copyMarks(col: string, merged: Record<string, unknown>, base: unknown, local: unknown, remote: unknown, unsure = false): Candidate[] {
  if (!isObj(local) || !isObj(remote)) return [];
  const [T, F] = COPY_MARKS[col]!;
  const text = typeof merged[T] === 'string' ? (merged[T] as string) : '';
  const [B, L, R] = [copyOf(col, base), copyOf(col, local), copyOf(col, remote)];
  if (!B.marks.length && !L.marks.length && !R.marks.length) return [];
  const markers = /⟦|\{\{/.test(text) ? findMarkers(text) : [];
  const styles = (x: typeof L) => shiftMarks(x.marks.filter((m) => m.k !== 'footnote'), x.text, text);
  let spans = mergeSpans(unsure && !sameSpans(B.marks, R.marks) ? [] : styles(B), styles(L), styles(R), text);
  for (const k of markers) spans = clearMarks(spans, text.length, k.start, k.end);
  const notes = (x: typeof L) => new Map(x.marks.flatMap((m) => (m.k === 'footnote' && m.n ? [[m.n.id, { side: x, m, text: m.n.text }] as const] : [])));
  const [b, l, r] = [notes(B), notes(L), notes(R)];
  const found: Candidate[] = [];
  const taken = new Set<number>();
  const inMarker = (i: number) => markers.some((k) => i >= k.start && i < k.end);
  const free = (i: number) => i >= 0 && i < text.length && !taken.has(i) && !inMarker(i) && !/[\s\ud800-\udbff]/.test(text[i]);
  for (const id of new Set([...l.keys(), ...r.keys()])) {
    const [was, mine, theirs] = [b.get(id), l.get(id), r.get(id)];
    const at = mine ?? theirs!;
    // Deleted on the other side, not edited on this one.
    if (was && !(mine && theirs) && at.text === was.text && !(unsure && mine)) continue;
    let now = at.text;
    if (mine && theirs && mine.text !== theirs.text) {
      if (was?.text === mine.text && !unsure) now = theirs.text;
      else if (was?.text !== theirs.text) found.push(noteRecord(id, mine.text, theirs.text));
    }
    // Its character in the merged text; gone there: the place it was at.
    const [there] = shiftMarks([at.m], at.side.text, text);
    const { p, oldEnd, newEnd } = diffText(at.side.text, text);
    const from = there ? there.s : at.m.s < p ? at.m.s : at.m.s >= oldEnd ? at.m.s + newEnd - oldEnd : Math.max(0, p - 1);
    let i = Math.min(from, text.length - 1);
    let j = i;
    while (i >= 0 && !free(i)) i--;
    while (i < 0 && j < text.length && !free(j)) j++;
    const pos = i >= 0 ? i : j;
    if (pos < 0 || pos >= text.length) {
      if (now) found.push(noteRecord(id, '', now));
      continue;
    }
    taken.add(pos);
    spans = [...spans, { s: pos, e: pos + 1, k: 'footnote', n: { id, text: now } }];
  }
  const out = spansRecord(spans, text.length);
  if (out) merged[F] = out;
  else delete merged[F];
  return found;
}

/**
 * A research note's formatting (#352 part B, D-176) after both sides changed the note: each side's spans moved
 * onto the merged text and merged per character against the base (as a script element's, #353); conflict
 * markers stay unformatted. Only the kinds a note has.
 */
function noteMarks(merged: Record<string, unknown>, base: unknown, local: unknown, remote: unknown) {
  const text = typeof merged.text === 'string' ? merged.text : '';
  const fit = (side: unknown): Span[] => {
    if (!isObj(side)) return [];
    const t = typeof side.text === 'string' ? side.text : '';
    const fm = cleanSpans(side.fm, t.length);
    return fm.length ? shiftMarks(fm, t, text) : [];
  };
  let spans = mergeSpans(fit(base), fit(local), fit(remote), text);
  if (/⟦|\{\{/.test(text)) for (const k of findMarkers(text)) spans = clearMarks(spans, text.length, k.start, k.end);
  const out = spansRecord(spans.filter((m) => m.k === 'bold' || m.k === 'italic' || m.k === 'underline'), text.length);
  if (out) merged.fm = out;
  else delete merged.fm;
}

// ------------------------------------------------------------------ project

/** What a merge message says besides the number of conflicts (#29); left out = as before. */
export interface NoticeDetail {
  /** Conflict copies another device made, new here (MergeReport.copies). */
  copies?: MergeConflict[];
  /** Of the conflicts: records of elements edited here that the other version deleted (MergeReport.lostEdits). */
  lostEdits?: number;
  /** How many elements those are (MergeReport.lostBlocks); default = lostEdits. */
  lostBlocks?: number;
  /** Of those elements: only split here, not otherwise edited (MergeReport.splitBlocks, #32). */
  splitBlocks?: number;
  /** Of the conflicts: a colour / dual mark of a joined or deleted element (MergeReport.lostFields). */
  lostFields?: { here: number; there: number; records: number; color: boolean; dual: boolean };
  /** Of the conflicts: texts with the other version in a marker (MergeReport.marked). */
  marked?: number;
  /** The merge brought copies this device was already told about: never "nothing was lost" (#29). */
  hadCopies?: boolean;
  /** Merged cautiously (MergeReport.careful, #554): what the other version deleted may be back. */
  careful?: boolean;
  /** Silent values taken from the other version in a cautious merge (MergeReport.takenSilent, #554). */
  takenSilent?: number;
}

/** Said after a cautious merge (#554): nothing was taken for a deletion. */
export const CAREFUL_SENTENCE = 'Nedalo se ověřit, že druhá verze navazuje na vaše poslední uložení, proto se do projektu mohlo vrátit i to, co v ní bylo smazané.';
/** Said when a cautious merge took silent values from the other version (#554): no "nothing was lost". */
export const TAKEN_SENTENCE = 'Některé údaje, které seznam konfliktů nevede (např. pozice kartiček), se převzaly z druhé verze – zkontrolujte je.';

/**
 * The message after a merge (D-063): with conflicts it says where the other versions are; never
 * "nothing was lost" when an other version is only on this device, or when another device kept a
 * version as a conflict copy (#29 – what is missing here may be only there).
 */
export function mergeNotice(where: 'file' | 'drive', conflicts: number, deviceOnly = 0, d: NoticeDetail = {}): string {
  const head =
    where === 'file' ? 'Soubor projektu mezitím změnil jiný program nebo zařízení.' : 'Projekt na Google Disku mezitím upravilo jiné zařízení.';
  const copies = copySentence(d.copies ?? []);
  const taken = !!d.takenSilent && d.takenSilent > 0;
  const careful = (d.careful ? ` ${CAREFUL_SENTENCE}` : '') + (taken ? ` ${TAKEN_SENTENCE}` : '');
  if (!conflicts) return `${head} ${copies || (d.hadCopies || taken ? 'Obě verze byly sloučeny.' : 'Obě verze byly sloučeny – nic se neztratilo.')}${careful}`;
  // A colour / dual mark of a joined or deleted element (#350): told on its own, never as a text kept.
  const fRecs = Math.min(Math.max(d.lostFields?.records ?? 0, 0), conflicts);
  const fHere = fRecs ? Math.max(d.lostFields?.here ?? 0, 0) : 0;
  const fThere = fRecs ? Math.max(d.lostFields?.there ?? 0, 0) : 0;
  const lost = Math.min(Math.max(d.lostEdits ?? 0, 0), conflicts - fRecs);
  const kept = conflicts - lost - fRecs;
  const parts: string[] = [head];
  if (kept) {
    const at = kept === 1 ? 'na 1 místě' : `na ${kept} místech`;
    // The marker is named only when a text has one (a value / image record has none); unknown = as before.
    const marker = d.marked === undefined || d.marked > 0 ? ' (v textu za větou jako „⟦druhá verze: …⟧“)' : '';
    parts.push(`Sloučení nebylo ${at} jednoznačné: zůstala vaše verze, druhou najdete v seznamu konfliktů${marker}.`);
  }
  if (lost) {
    const blocks = Math.min(Math.max(d.lostBlocks ?? lost, 1), lost);
    // Elements only split here (#32) are named as split, the others as edited.
    const split = Math.min(Math.max(d.splitBlocks ?? 0, 0), blocks);
    const edited = blocks - split;
    if (edited)
      parts.push(
        edited === 1
          ? 'Blok, který jste upravili, druhá verze smazala: zůstal smazaný, váš upravený text najdete v seznamu konfliktů.'
          : `${edited} ${edited < 5 ? 'bloky, které jste upravili, druhá verze smazala: zůstaly smazané' : 'bloků, které jste upravili, druhá verze smazala: zůstaly smazané'}, váš upravený text najdete v seznamu konfliktů.`,
      );
    if (split)
      parts.push(
        split === 1
          ? 'Text bloku, který jste rozdělili, druhá verze smazala: zůstal smazaný, najdete ho v seznamu konfliktů.'
          : `Text ${split} bloků, které jste rozdělili, druhá verze smazala: zůstal smazaný, najdete ho v seznamu konfliktů.`,
      );
  }
  if (fHere || fThere) {
    const what = d.lostFields?.color && d.lostFields?.dual ? 'barvu nebo dvojitý dialog' : d.lostFields?.dual ? 'dvojitý dialog' : 'barvu';
    const rows = (n: number) => (n === 1 ? 'u 1 řádku' : `u ${n} řádků`);
    if (fThere) parts.push(`Druhá verze změnila ${what} ${rows(fThere)}, ${fThere === 1 ? 'který jste ale mezitím spojili s jiným řádkem nebo smazali' : 'které jste ale mezitím spojili s jinými řádky nebo smazali'} – změna se nepřenesla, najdete ji v seznamu konfliktů.`);
    if (fHere) parts.push(`Změnili jste ${what} ${rows(fHere)}, ${fHere === 1 ? 'který ale druhá verze mezitím spojila s jiným řádkem nebo smazala' : 'které ale druhá verze mezitím spojila s jinými řádky nebo smazala'} – změna se nepřenesla, najdete ji v seznamu konfliktů.`);
  }
  if (copies) parts.push(copies);
  if (deviceOnly) parts.push('Druhá verze obrázku je uložená jen v tomto zařízení.');
  else if (!copies && !d.hadCopies && !fHere && !fThere && !taken) parts.push('Nic se neztratilo, ale zkontrolujte to.');
  if (d.careful) parts.push(CAREFUL_SENTENCE);
  if (taken) parts.push(TAKEN_SENTENCE);
  return parts.join(' ');
}


/** The same in a project shared live (#624): said on the device where the colour / dual mark was set. */
export function notCarriedNotice(what: readonly { id: string; field: 'color' | 'dual' }[]): string {
  const has = (f: string) => what.some((x) => x.field === f);
  const name = has('color') && has('dual') ? 'barvu nebo dvojitý dialog' : has('dual') ? 'dvojitý dialog' : 'barvu';
  const n = new Set(what.map((x) => x.id)).size;
  return `Změnili jste ${name} u ${n} ${n === 1 ? 'řádku, který ale kolega mezitím spojil s jiným řádkem nebo smazal' : 'řádků, které ale kolega mezitím spojil s jinými řádky nebo smazal'} – změna se nepřenesla, najdete ji v seznamu konfliktů.`;
}

/** A part's revision marks on one side: the marks of the elements its text comes from (#32). */
function partMarks(p: Project, src: Src[], id: string): BlockRevision | undefined {
  const m: [number, number, string][] = [];
  for (const x of src) {
    for (const [a, b, r] of p.revisions.marks[x.id]?.m ?? []) {
      const s = Math.max(a, x.from);
      const e = Math.min(b, x.from + x.len);
      if (e > s) m.push([s - x.from + x.at, e - x.from + x.at, r]);
    }
  }
  m.sort((a, b) => a[0] - b[0]);
  const out: [number, number, string][] = [];
  for (const x of m) {
    const last = out[out.length - 1];
    if (last && last[2] === x[2] && last[1] >= x[0]) last[1] = Math.max(last[1], x[1]);
    else out.push(x);
  }
  const l = p.revisions.marks[id]?.l;
  if (!out.length && !l) return undefined;
  return l ? { m: out, l } : { m: out };
}

/** Marks cut to a text's length. */
function clipMarks(br: BlockRevision, n: number): BlockRevision | undefined {
  const m = br.m.filter(([a, b]) => a < n && b > a).map(([a, b, r]) => [a, Math.min(b, n), r] as [number, number, string]);
  if (!m.length && !br.l) return undefined;
  return br.l ? { m, l: br.l } : { m };
}

/** What a merge found (D-063), besides the merged project. */
export interface MergeReport {
  /** Records of this merge new to the project (already in `project.mergeConflicts`). */
  found: MergeConflict[];
  /** All conflict places found (also over the limit). */
  total: number;
  /**
   * Images over the size limit: kept on the device only (the caller stores them, #35) – with their place
   * and the hash of "my" version, so the other one may later replace only that (in memory, never in the file).
   */
  deviceOnly: { id: string; value: string; place: ConflictPlace; keptHash: string }[];
  /** More conflicts than records allow: some non-text other values have no record (K2c keeps a copy). */
  overflow: boolean;
  /**
   * Conflict-copy records the other side brought, new here (in neither the base nor the local list,
   * #29): another device kept a version as its own project – what this merge drops may be only there.
   */
  copies: MergeConflict[];
  /** Of `found`: records of elements edited here that the other side deleted (they stay deleted, #29). */
  lostEdits: number;
  /** How many elements those records are (text and synopsis of one element = one). */
  lostBlocks: number;
  /** Of `lostBlocks`: elements only split here, not otherwise edited (#32). */
  splitBlocks?: number;
  /**
   * Of `found`: a colour or a dual dialogue mark set on an element the other side joined with another one
   * or deleted (#350, the owner's decision 2026-12-22): the join / deletion wins, the change is told and
   * kept as a record. `here` / `there` = elements set in this / the other version, `records` = their
   * records (an element with both: two); never in `lostEdits`.
   */
  lostFields?: { here: number; there: number; records: number; color: boolean; dual: boolean };
  /** Of `found`: texts whose other version is in a marker. */
  marked: number;
  /** Merged cautiously (MergeOptions.unsure, #554): nothing the other version lacks taken for a deletion. */
  careful?: boolean;
  /**
   * Of a cautious merge: silent values (positions of cards, links … – no record) the other version has otherwise
   * than this side's last save, taken from it (it may have changed them later, #548) – the message never says
   * "nothing was lost" then (#554).
   */
  takenSilent?: number;
}
export interface MergeResult {
  project: Project;
  report: MergeReport;
}
export interface MergeOptions {
  /** Time of the records (ISO); default now. */
  now?: string;
  /** Max new records per merge (D-062: 200). */
  limit?: number;
  /** Who merged (the author's name on this device, K5); not part of a record's id. */
  by?: string;
  /**
   * The base may not be the remote version's ancestor (#548): a file another program or device replaced with a
   * copy that went its own way, or a version without the record of its ancestors (`follows`, #554). Nothing the remote version lacks or has otherwise than the base is
   * taken for its deletion or change: what only this side has stays, a difference is kept as both versions.
   */
  unsure?: boolean;
}

/**
 * The remote version with the base's script elements it lacks and the local one still has (#548, `unsure`):
 * put back after the element before them in the base (with their formatting and revision marks) – unchanged
 * against the base, so the local side's text decides. Never a deletion of the remote side's taken for one.
 */
function withBaseBlocks(base: Project, local: Project, remote: Project): Project {
  const there = new Set(remote.blocks.map((x) => x.id));
  const here = new Set(local.blocks.map((x) => x.id));
  const add = new Set(base.blocks.filter((x) => !there.has(x.id) && here.has(x.id)).map((x) => x.id));
  if (!add.size) return remote;
  const blocks = [...remote.blocks];
  base.blocks.forEach((x, i) => {
    if (!add.has(x.id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = blocks.findIndex((y) => y.id === base.blocks[j].id);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    blocks.splice(at, 0, { ...x });
  });
  const marks = { ...remote.revisions.marks };
  for (const id of add) if (base.revisions.marks[id]) marks[id] = base.revisions.marks[id];
  const textMarks = [...(remote.textMarks ?? []), ...(base.textMarks ?? []).filter((m) => add.has(m.blockId))];
  return { ...remote, blocks, revisions: { ...remote.revisions, marks }, ...(textMarks.length ? { textMarks } : {}) };
}

/** The revision marks of what is in the stash (#835) follow its merged texts, as those of the script do (#297). */
function stashMarks(merged: Project, local: Project, remote: Project) {
  const script = new Set(merged.blocks.map((b) => b.id));
  const { marks } = merged.revisions;
  /** The texts of a version by the ids of their marks; a paragraph's own id for one from a file before #835. */
  const texts = (p: Project) => {
    const { items, paras } = stashOf(p);
    return new Map([...p.blocks, ...paras].map((x): [string, string] => [x.id, x.text]).concat(paras.map((x) => [stashRevKey(x.id), x.text]), items.map((x) => [stashRevKey(x.id), x.heading ?? ''])));
  };
  const [L, R] = [texts(local), texts(remote)];
  const { items, paras } = stashOf(merged);
  for (const { id, text } of [...paras, ...items.map((x) => ({ id: x.id, text: x.heading ?? '' }))]) {
    const own = stashRevKey(id);
    const key = marks[own] || script.has(id) ? own : id;
    const br = marks[key];
    const [l, r] = [L.get(key), R.get(key)];
    // From the text of the version these marks are of.
    const has = (p: Project) => same(p.revisions.marks[key]?.m ?? null, br?.m ?? null);
    const from = l === undefined || (r !== undefined && has(remote) && !has(local)) ? r : l;
    if (!br || from === undefined || from === text) continue;
    marks[key] = orNone(applyEdit(br, from, text, null), br)!;
  }
}

/**
 * New elements both sides inserted at the same place (#107): the replay orders them by replica, i.e. by
 * which side is local. In every run of elements new to the base, the elements both sides have are kept
 * as anchors (in their order, when the sides agree on it); between two anchors each side's own
 * elements stay in its order and the side whose first id is smaller goes first – the same on every
 * device, whichever side is local, and merging the result again changes nothing.
 */
function sameSpotOrder<T extends { id: string }>(blocks: T[], base: Project, local: Project, remote: Project): T[] {
  const inB = new Set(base.blocks.map((b) => b.id));
  const out: T[] = [];
  for (let i = 0; i < blocks.length; ) {
    if (inB.has(blocks[i].id)) {
      out.push(blocks[i++]);
      continue;
    }
    const run: T[] = [];
    for (; i < blocks.length && !inB.has(blocks[i].id); i++) run.push(blocks[i]);
    out.push(...orderRun(run, local, remote));
  }
  return out;
}
function orderRun<T extends { id: string }>(run: T[], local: Project, remote: Project): T[] {
  if (run.length < 2) return run;
  const byId = new Map(run.map((b) => [b.id, b]));
  const ls = local.blocks.map((b) => b.id).filter((id) => byId.has(id));
  const rs = remote.blocks.map((b) => b.id).filter((id) => byId.has(id));
  const ids = mergeOrder(ls, rs);
  if (!ids || ids.length !== run.length || new Set(ids).size !== run.length) return run;
  return ids.map((id) => byId.get(id)!);
}

export function merge3(base: Project, local: Project, remote: Project, opts: MergeOptions = {}): MergeResult {
  // A version of a newer app (#128, D-099): never merged here – the result would lose what this app can't keep.
  if (tooNew(base) || tooNew(local) || tooNew(remote)) throw new NewerVersion();
  const unsure = !!opts.unsure;
  if (unsure) remote = withBaseBlocks(base, local, remote);
  // Always inline (D-084): the merge's own documents never have split images, and its direct writes of
  // whole items must never meet references.
  const a = new SyncEngine('inline');
  const b = new SyncEngine('inline');
  // Fixed replica ids: the merge comes out the same on every device and in every run.
  a.doc.clientID = 2;
  b.doc.clientID = 1;
  a.seed(base);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  b.read(base);

  // Formatting (#353) as the text: each side writes only its own changes against the base.
  a.pushBlocks(local.blocks, groupMarks(local.textMarks));
  a.pushData(local);
  b.pushBlocks(remote.blocks, groupMarks(remote.textMarks));
  b.pushData(remote);

  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));

  // Conflicts already known (resolved / deleted): a conflict found again is decided against them.
  const known = new Map<string, MergeConflict>();
  for (const c of unionConflicts(unionConflicts(base.mergeConflicts, local.mergeConflicts), remote.mergeConflicts) ?? []) known.set(c.id, c);
  const check = (kind: string, place: ConflictPlace, kept: string, other: string): 'skip' | 'report' => {
    // Resolved with the version this side has -> already decided; else (rejected / deleted) reported.
    // Along the chain of records of the same conflict found again (as recordConflicts names them).
    let id = valueConflictId(kind, place, kept, other);
    for (let n = 0; n < 8; n++) {
      const k = known.get(id);
      if (!k || k.state === 'open') return 'report';
      if (k.res?.chosen === valueHash(kept)) return 'skip';
      id = conflictId([id, 'again', k.res?.chosen ?? k.state]);
    }
    return 'report';
  };
  const seen = (kind: string, place: ConflictPlace, kept: string, other: string) => known.has(valueConflictId(kind, place, kept, other));
  // Narrow markers (D-098): only when both versions were written by an app that writes them – the same
  // on both devices, whichever side is local.
  // (Never above this app's own level: it can't vouch for what a newer one writes.)
  const lv = Math.min(levelOf(local), levelOf(remote), APP_LEVEL);
  const narrow = lv >= LV_NARROW_MARKERS;
  const cands: Candidate[] = [];
  /** Silent values a cautious merge took from the remote version (#554). */
  const taken = { n: 0 };

  // Items changed differently on both sides: merged field by field instead of one side winning.
  // Stable places (D-149, #287 D-192) as both pushes above wrote them: from the base the merge documents were seeded with.
  const placesOf = orderOf([...projectEntries(base)].map(([k, v]): [string, unknown] => [k, hasStablePlaces(k.slice(0, k.indexOf('/'))) ? JSON.parse(v) : null]));
  const eb = projectEntries(base, placesOf);
  const el = projectEntries(local, placesOf);
  const er = projectEntries(remote, placesOf);
  a.doc.transact(() => {
    for (const [k, lv] of el) {
      const rv = er.get(k);
      const bv = eb.get(k);
      if (lv === rv || rv === bv) continue;
      // Absent on the remote side: deleted there – unless the base may not be its ancestor (#548): then it never
      // had it, and this side's stays (written back over the replay's deletion).
      if (rv === undefined && (!unsure || bv === undefined)) continue;
      // Changed only on the remote side – not known when the base may not be its ancestor (both kept below).
      if (lv === bv && !unsure) continue;
      // The old list of plot lines is derived from the lines (D-132): merged there (and reported once), never here.
      if (k === 'f/plotLines') {
        if (rv === undefined) a.doc.getMap<string>('f').set('plotLines', lv);
        continue;
      }
      // Locked pages (#345, D-169): one whole value – changed on both sides, this side's (they are where pages
      // start, not text: never merged anchor by anchor).
      if (k === 'f/pageLock') {
        a.doc.getMap<string>('f').set('pageLock', lv);
        continue;
      }
      const slash = k.indexOf('/');
      const col = k.slice(0, slash);
      // Conflict records: never merged field by field (their state lives in marks that are only
      // ever added); the same record with different content -> the same choice on every device
      // (the smaller one), as in unionConflicts.
      if ((CONFLICT_COLLECTIONS as readonly string[]).includes(col)) {
        // (never deleted because one side lacks it – the replay kept it)
        if (rv === undefined) continue;
        const id = k.slice(slash + 1);
        // A deleted record's mark: only the chosen versions compared (as unionConflicts trims a trace).
        if (col === 'cres' && (el.has(`cgone/${id}`) || er.has(`cgone/${id}`))) {
          const chosen = (v: string) => {
            try {
              const c = (JSON.parse(v) as { chosen?: unknown }).chosen;
              return typeof c === 'string' ? c : undefined;
            } catch {
              return undefined;
            }
          };
          const both = [chosen(lv), chosen(rv)].filter((c): c is string => c !== undefined).sort();
          if (both.length) {
            a.doc.getMap<string>(col).set(id, JSON.stringify({ chosen: both[0] }));
            continue;
          }
        }
        a.doc.getMap<string>(col).set(id, lv <= rv ? lv : rv);
        continue;
      }
      const item = k.slice(slash + 1);
      // Settings in `f`: the item is the setting (meta …); its fields follow that name's rules.
      const ctx: JsonCtx = { col, item, scope: col === 'f' ? item : col, path: '', out: cands, check, seen, narrow, unsure, taken };
      const merged = rv === undefined ? JSON.parse(lv) : mergeJson(bv === undefined ? NONE : JSON.parse(bv), JSON.parse(lv), JSON.parse(rv), col === 'f' ? item : '', ctx);
      // The metadata is one item per field in the document (#419): the merged fields written there.
      if (k === 'f/meta') {
        const fields = docEntries(new Map([[k, '']]), isObj(merged) ? merged : {});
        const m = a.doc.getMap<string>('meta');
        for (const [fk, fv] of fields) m.set(fk.slice(5), fv);
        for (const key of [...m.keys()]) if (!fields.has(`meta/${key}`)) m.delete(key);
        continue;
      }
      if (col === 'rnote' && isObj(merged) && rv !== undefined) noteMarks(merged, bv === undefined ? null : JSON.parse(bv), JSON.parse(lv), JSON.parse(rv));
      if (rv !== undefined) wholeAnchor(col, merged, JSON.parse(lv), JSON.parse(rv));
      if (COPY_MARKS[col] && isObj(merged) && rv !== undefined) {
        for (const c of copyMarks(col, merged, bv === undefined ? null : JSON.parse(bv), JSON.parse(lv), JSON.parse(rv), unsure)) if (check(c.kind, c.place, c.kept, c.other) === 'report') cands.push(c);
      }
      a.doc.getMap<string>(col).set(item, stableStringify(merged));
    }
  });

  // Locked pages (#345): unlocked on one side while the other only moved anchors inside their elements (typing)
  // – the unlock wins (a write would otherwise beat the delete).
  const lockPagesKey = (v: string) => JSON.stringify((JSON.parse(v) as { pages?: { b: string; p: number }[] }).pages?.map((x) => [x.b, x.p]) ?? null);
  const bl = eb.get('f/pageLock');
  const lockKept = el.get('f/pageLock') ?? er.get('f/pageLock');
  // (Not the remote side's when the base may not be its ancestor, #548: it never had the lock.)
  if (bl !== undefined && lockKept !== undefined && (el.get('f/pageLock') === undefined) !== (er.get('f/pageLock') === undefined) && !(unsure && er.get('f/pageLock') === undefined) && lockPagesKey(lockKept) === lockPagesKey(bl)) {
    a.doc.getMap<string>('f').delete('pageLock');
  }

  // Per-user things that are not part of the shared document (board view …) come from local.
  const merged = a.read(local);
  // … but a branch's base moved by a later merge into the main version (D-179, #507) is never put back.
  const link = laterBranchLink(local, remote);
  if (link) merged.branch = link;
  // A canvas part neither side knows (both saved by a version without the canvas) stays unknown: the
  // merge never turns it into a known but possibly incomplete one (D-090 (5), #31).
  for (const part of ['pos', 'type', 'links', 'scenes', 'chrono', 'seq', 'tags', 'work'] as const) {
    if (!local.beatBoard.canvas?.[part] && !remote.beatBoard.canvas?.[part]) delete merged.beatBoard.canvas[part];
  }
  // A shot list neither side knows (both saved by an app before shots) stays unknown (D-144).
  if (!local.shots && !remote.shots) delete merged.shots;
  // Colours of the script neither side knows (both saved by an app before colours) stay unknown (D-147).
  if (!local.scriptColors && !remote.scriptColors) delete merged.scriptColors;
  // Research neither side knows (both saved by an app before research) stays unknown (D-149).
  if (!local.research && !remote.research) delete merged.research;
  // Assignments, statuses and tasks neither side knows stay unknown (D-174).
  if (!local.work && !remote.work) delete merged.work;
  // Alternates neither side knows (both older files) stay unknown (D-172).
  if (!local.alts && !remote.alts) delete merged.alts;
  // A stash neither side knows (both older files) stays unknown (D-173).
  if (!local.stash && !remote.stash) delete merged.stash;
  // Branches neither side knows stay unknown (D-179).
  if (!local.branches && !remote.branches) delete merged.branches;
  // Translations neither side knows (both older files) stay unknown (D-181).
  if (!local.translations && !remote.translations) delete merged.translations;
  // A chat neither side knows stays unknown (D-182).
  if (!local.chat && !remote.chat) delete merged.chat;
  else if (merged.chat) merged.chat = chatDeletionsWin(merged.chat, local.chat, remote.chat);
  a.doc.destroy();
  b.doc.destroy();
  // Formatting as merged in the document (#353), with the text it fits there (the texts are decided again below).
  const fmtMerged = groupMarks(merged.textMarks);
  const fmtText = new Map(merged.blocks.map((x) => [x.id, x.text]));
  merged.blocks = sameSpotOrder(merged.blocks, base, local, remote);

  // Split / joined elements (#32): the base and the other side cut at the same places, every part
  // merged as an element of its own (duplicates and deleted parts removed first).
  const ap = applyPlan(merged, restructurePlan(base, local, remote));

  // Script elements: the content decided per element against the base (never replayed twice).
  const byId = (p: Project) => new Map(p.blocks.map((x) => [x.id, x]));
  const B = byId(base);
  const L = byId(local);
  const R = byId(remote);
  const M = byId(merged);
  const blockCtx = (item: string, field: string): JsonCtx => ({ col: 'blocks', item, scope: 'blocks', path: field, out: cands, check, seen, narrow, unsure });
  /** Image paragraphs added by the merge (#359, D-177): put in after the loop, under `after`. */
  const extraImages: { after: string | null; block: Project['blocks'][number] }[] = [];
  for (const m of merged.blocks) {
    const v = ap.views.get(m.id);
    const l = v ? v.local : L.get(m.id);
    const r = v ? v.remote : R.get(m.id);
    if (!l || !r) continue; // only on one side: its content, as replayed
    const o = v ? v.base : B.get(m.id); // absent = new on both sides (e.g. a collaborator's element in both files)
    // Text: a marker only in action, general text (#297, D-153 – free text like action) and dialogue;
    // headings, characters, transitions, parentheticals, shots and act breaks are short labels read by the
    // app – the local text stays, the other is a record.
    m.type = mergeJson(o ? o.type : NONE, l.type, r.type, 'type', blockCtx(m.id, 'type')) as typeof m.type;
    const long = m.type === 'action' || m.type === 'general' || m.type === 'note' || m.type === 'dialogue';
    const t = mergeJson(o?.text ?? '', l.text, r.text, long ? 'text' : 'short', { ...blockCtx(m.id, 'text'), scope: long ? 'beats' : '' });
    m.text = typeof t === 'string' ? t : l.text;
    // Revision marks follow the merged text (inserted text and markers are not attributed to a
    // revision) – moved from the text of the side whose marks were taken: the other side's when only
    // it changed them (they already fit its text), else the local side's.
    // A part of a split / joined element: each version's marks taken from the elements its text
    // comes from (#32: an edit that lands in another part keeps its revision colour).
    const lm = v ? partMarks(local, v.src.local, m.id) : local.revisions.marks[m.id];
    const rm = v ? partMarks(remote, v.src.remote, m.id) : remote.revisions.marks[m.id];
    const bm = v ? partMarks(base, v.src.base, m.id) : base.revisions.marks[m.id];
    // (The base may not be the remote side's ancestor, #548: its marks only for its own text.)
    const fromRemote = same(lm ?? null, bm ?? null) && !same(rm ?? null, bm ?? null) && (!unsure || m.text === r.text);
    // (Not the replay's when the base may not be the remote side's ancestor, #548: it dropped this side's.)
    const br = fromRemote ? rm : v || unsure ? lm : merged.revisions.marks[m.id];
    const from = fromRemote ? r.text : l.text;
    // Both changed them – also by writing before the coloured words: each letter keeps its own (#846).
    if (!unsure && !same(lm ?? null, bm ?? null) && !same(rm ?? null, bm ?? null)) {
      const wins = !v && same(br ?? null, rm ?? null) && !same(lm ?? null, rm ?? null) ? 'remote' : 'local';
      const both = mergeRevisions(o && { text: o.text, br: bm }, { text: l.text, br: lm }, { text: r.text, br: rm }, m.text, wins);
      if (both) merged.revisions.marks[m.id] = both;
      else delete merged.revisions.marks[m.id];
    } else if (!br) {
      if (v) delete merged.revisions.marks[m.id];
    } else if (m.text !== from || v) {
      const moved = m.text !== from ? carryEdit(br, from, m.text) : clipMarks(br, m.text.length);
      if (moved) merged.revisions.marks[m.id] = moved;
      else delete merged.revisions.marks[m.id];
    }
    const syn = mergeJson(o?.synopsis ?? '', l.synopsis ?? '', r.synopsis ?? '', 'text', { ...blockCtx(m.id, 'synopsis'), scope: 'beats' });
    if (typeof syn === 'string' && syn) m.synopsis = syn;
    else delete m.synopsis;
    const col = mergeJson(o?.color ?? '', l.color ?? '', r.color ?? '', 'color', blockCtx(m.id, 'color')) as string;
    if (col) m.color = col;
    else delete m.color;
    // Dual dialogue (#350, D-170): the side that changed the mark wins (a yes / no – both changing it agree).
    // (The base may not be the remote side's ancestor, #548, and it differs there: a mark set on either side stays.)
    const dual = unsure && (r.dual ?? 0) !== (o?.dual ?? 0) ? (l.dual === 1 || r.dual === 1 ? 1 : 0) : (l.dual ?? 0) !== (o?.dual ?? 0) ? l.dual : r.dual;
    if (dual === 1 && m.type === 'character') m.dual = 1;
    else delete m.dual;
    // An image paragraph's picture (#359, D-177): the picture (address and size in pixels) and its width
    // each from the side that changed it. Both replacing it with different pictures: the local one here,
    // the other in an image paragraph of its own right under it – no picture is lost.
    // The base may not be the remote side's ancestor (#548) and its picture differs there: both pictures kept.
    const oi = unsure && !same(r.img ?? null, o?.img ?? null) ? undefined : o?.img;
    const img = mergeImage(oi, l.img, r.img);
    if (img && m.type === 'image') {
      m.img = img;
      if (l.img && r.img && l.img.src !== r.img.src && (oi ? l.img.src !== oi.src && r.img.src !== oi.src : unsure)) {
        extraImages.push({ after: m.id, block: { id: `${m.id}.${r.img.src.slice(2, 10)}`, type: 'image', text: '', img: r.img } });
      }
    } else delete m.img;
  }
  stashMarks(merged, local, remote);
  // Formatting follows the final texts (#353): the merged one where the document had the element, else the side's
  // whose element it is (a split-off part) – moved by the change of the text (markers stay unformatted).
  {
    const sides: [Map<string, Span[]>, Map<string, string>][] = [
      [fmtMerged, fmtText],
      [groupMarks(local.textMarks), new Map(local.blocks.map((x) => [x.id, x.text]))],
      [groupMarks(remote.textMarks), new Map(remote.blocks.map((x) => [x.id, x.text]))],
    ];
    const fitted = new Map<string, Span[]>();
    const fmtBase = groupMarks(base.textMarks);
    for (const m of merged.blocks) {
      // An element both sides have whose text at most one of them changed: the formatting merged per character
      // against the base – also when it was moved (the document re-inserts a moved element with one side's).
      // Both changed the text: the document's merge of it, which follows every edit.
      const o = B.get(m.id);
      const l = L.get(m.id);
      const r = R.get(m.id);
      // (Not by the local side's text when the base may not be the remote side's ancestor, #548.)
      if (!ap.views.has(m.id) && o && l && r && (r.text === o.text || (!unsure && l.text === o.text))) {
        const fit = (by: Map<string, Span[]>, from: string) => shiftMarks(by.get(m.id) ?? [], from, m.text);
        const bs = fit(fmtBase, o.text);
        const rs = fit(sides[2][0], r.text);
        // Formatting the remote side has otherwise than the base that may not be its ancestor (#548): both
        // sides' kept (nothing either side has is taken for the other's removal).
        const spans = mergeSpans(unsure && spansKey(bs) !== spansKey(rs) ? [] : bs, fit(sides[1][0], l.text), rs, m.text);
        if (spans.length) fitted.set(m.id, spans);
        continue;
      }
      // Both texts kept when the base may not be the remote side's ancestor (#548): this side's formatting
      // moved onto the merged text (the other version's text is in a marker, unformatted) – never the replay's.
      if (unsure && !ap.views.has(m.id) && l && r && (sides[1][0].has(m.id) || l.text === r.text)) {
        const fit = (by: Map<string, Span[]>, from: string) => shiftMarks(by.get(m.id) ?? [], from, m.text);
        // (The same text on both sides: both sides' formatting.)
        const spans = l.text === r.text ? mergeSpans([], fit(sides[1][0], l.text), fit(sides[2][0], r.text), m.text) : fit(sides[1][0], l.text);
        if (spans.length) fitted.set(m.id, spans);
        continue;
      }
      const src = sides.find(([, t]) => t.has(m.id));
      const spans = src?.[0].get(m.id);
      if (src && spans?.length) fitted.set(m.id, shiftMarks(spans, src[1].get(m.id)!, m.text));
    }
    // Conflict markers themselves have no formatting (D-175).
    for (const m of merged.blocks) {
      const spans = fitted.get(m.id);
      if (!spans || !/⟦|\{\{/.test(m.text)) continue;
      // A footnote (#359) is never cleared by clearMarks: one inside a marker goes out of it here and is put
      // back before it below (keepNotes) – never on the other version's text.
      const ks = findMarkers(m.text);
      const cleared = ks.reduce((acc, k) => clearMarks(acc, m.text.length, k.start, k.end), spans);
      fitted.set(m.id, cleared.filter((x) => x.k !== 'footnote' || !ks.some((k) => x.s >= k.start && x.s < k.end)));
    }
    // Footnotes (#359) the texts merged lost – their stretch went into a conflict marker, or the change of the
    // text moved them off their character: put back on their character where its words are, else at the end of
    // the stretch in conflict (keepNotes). Never one a side removed on purpose (its mark gone, the words before
    // it still there), nor one whose text a side deleted without a conflict; never one the script has elsewhere.
    {
      const sideNotes = (p: Project) => noteIds(groupMarks(p.textMarks).values());
      const localNotes = sideNotes(local);
      const remoteNotes = sideNotes(remote);
      const skip = noteIds(fitted.values());
      for (const m of merged.blocks) {
        const l = L.get(m.id);
        const r = R.get(m.id);
        const o = B.get(m.id);
        const sources: [Span[] | undefined, string | undefined][] = [
          [fmtMerged.get(m.id), fmtText.get(m.id)],
          [sides[1][0].get(m.id), l?.text],
          [sides[2][0].get(m.id), r?.text],
        ];
        if (!sources.some(([s]) => s?.some((x) => x.k === 'footnote' && x.n && !skip.has(x.n.id)))) continue;
        const gone = new Set(skip);
        for (const n of fmtBase.get(m.id) ?? []) {
          if (n.k !== 'footnote' || !n.n || !o) continue;
          // Its character with the words around it (at least 8 characters – near the start of the text too).
          const ctx = o.text.slice(Math.max(0, n.s - 7), Math.max(n.s + 1, 8));
          if (!ctx.trim()) continue;
          // (Never the remote side's lack of it when the base may not be its ancestor, #548.)
          if ((l && !localNotes.has(n.n.id) && l.text.includes(ctx)) || (!unsure && r && !remoteNotes.has(n.n.id) && r.text.includes(ctx))) gone.add(n.n.id);
        }
        const markers = /⟦|\{\{/.test(m.text) ? findMarkers(m.text) : [];
        let spans = fitted.get(m.id) ?? [];
        for (const [src, srcText] of sources) if (src?.length && srcText !== undefined) spans = keepNotes(spans, src, srcText, m.text, gone, { markers });
        for (const id of noteIds([spans])) skip.add(id);
        if (spans.length) fitted.set(m.id, spans);
      }
    }
    const marks = flatMarks(fitted, merged.blocks);
    if (marks.length) merged.textMarks = marks;
    else delete merged.textMarks;
  }
  // An element deleted on one side and edited on the other: stays deleted, the edited text is kept as
  // a record (D-063).
  // Kept whole as a value record (up to 16 kB – no marker can hold it, the element is gone).
  /** Elements edited here that the other side deleted (#29: the message says they stayed deleted). */
  const lostHere = new Set<string>();
  /** Of those: elements only split here (no other edit) – the message says so (#32). */
  const splitHere = new Set<string>();
  /** Colour / dual mark records of joined or deleted elements (#350): the side that set it. */
  const fieldSide = new Map<string, 'local' | 'remote'>();
  const record = (id: string, field: 'text' | 'synopsis' | 'color' | 'dual', v: string) => {
    const place = { col: 'blocks', item: id, field };
    if (check('value', place, '', v) === 'report') cands.push({ kind: 'value', place, kept: '', other: v, ...(field === 'color' || field === 'dual' ? { gone: lineLabel(base.blocks, id, field) } : {}) });
  };
  for (const [id, o] of B) {
    if (M.has(id) || ap.absorbed.has(id)) continue;
    // Split on one side, deleted on the other (A14): the split side's whole text is the record –
    // also when it was only split (#32: the message says it was split).
    const split = ap.deletedText.get(id);
    if (split) {
      if (split.side === 'local') {
        lostHere.add(id);
        if (split.splitOnly) splitHere.add(id);
      }
      if (split.text.trim()) record(id, 'text', split.text);
      const x = split.side === 'local' ? L.get(id) : R.get(id);
      if (x?.synopsis && x.synopsis !== (o.synopsis ?? '')) record(id, 'synopsis', x.synopsis);
      continue;
    }
    // Only a colour or a dual mark set on the side that kept it (#350 – the other side joined it with
    // another element or deleted it): the join / deletion wins, the change is told and kept as a record.
    for (const [x, side] of [[L.get(id), 'local'], [R.get(id), 'remote']] as const) {
      if (!x) continue;
      if (x.color && x.color !== (o.color ?? '')) {
        record(id, 'color', x.color);
        fieldSide.set(id, side);
      }
      if (x.type === 'character' && x.dual === 1 && o.dual !== 1) {
        record(id, 'dual', 'ano');
        fieldSide.set(id, side);
      }
    }
    // An image paragraph deleted on one side whose picture the other side replaced (#359, D-177): no record
    // can hold a picture – the paragraph stays (with the other side's picture), deleting it again is one step.
    const kept = [L.get(id), R.get(id)].find((x) => x?.type === 'image' && x.img && o.type === 'image' && x.img.src !== o.img?.src);
    if (kept) {
      const order = (kept === L.get(id) ? local : remote).blocks;
      const at = order.findIndex((x) => x.id === id);
      let after: string | null = null;
      for (let k = at - 1; k >= 0; k--) if (M.has(order[k].id)) {
        after = order[k].id;
        break;
      }
      extraImages.push({ after, block: { ...kept } });
      continue;
    }
    const edited = [L.get(id), R.get(id)].find((x) => x && (x.text !== o.text || (x.synopsis ?? '') !== (o.synopsis ?? '')));
    if (!edited) continue;
    if (edited === L.get(id)) lostHere.add(id);
    for (const field of ['text', 'synopsis'] as const) {
      const v = edited[field] ?? '';
      if (v === (o[field] ?? '') || !v) continue; // unchanged, or emptied (nothing to keep)
      record(id, field, v);
    }
  }
  // A split-off part one side deleted (A15): removed; the other side's text is the record.
  for (const g of ap.gone) {
    if (!g.other.trim()) continue;
    if (g.loser === 'local') {
      lostHere.add(g.id);
      if (g.splitOnly) splitHere.add(g.id);
    }
    record(g.id, 'text', g.other);
  }

  for (const { after, block } of extraImages) {
    if (merged.blocks.some((x) => x.id === block.id)) continue;
    const at = after === null ? 0 : merged.blocks.findIndex((x) => x.id === after) + 1;
    merged.blocks.splice(at, 0, block);
  }
  // The pictures the merged script and research notes show (#359, D-177; #352): from either version (one address = one picture).
  const pics = keptImages([...merged.blocks, ...(merged.stash?.paras ?? []), ...notePictures(merged.research?.notes)], { ...remote.scriptImages, ...local.scriptImages, ...merged.scriptImages });
  if (pics) merged.scriptImages = pics;
  else delete merged.scriptImages;
  const report = recordConflicts(merged, cands, opts, known);
  // Conflict copies another device made, new here (#29): in neither the base nor the local list.
  const had = new Set([...(base.mergeConflicts ?? []), ...(local.mergeConflicts ?? [])].map((c) => c.id));
  report.copies = (merged.mergeConflicts ?? []).filter((c) => c.kind === 'copy' && c.state !== 'gone' && !had.has(c.id));
  const fieldRec = (c: MergeConflict) => c.place?.col === 'blocks' && (c.place.field === 'color' || c.place.field === 'dual') && fieldSide.has(c.place.item);
  const lostRecs = report.found.filter((c) => c.place?.col === 'blocks' && lostHere.has(c.place.item) && !fieldRec(c));
  const fieldRecs = report.found.filter(fieldRec);
  if (fieldRecs.length) {
    const items = (side: 'local' | 'remote') => new Set(fieldRecs.filter((c) => fieldSide.get(c.place!.item) === side).map((c) => c.place!.item)).size;
    report.lostFields = { here: items('local'), there: items('remote'), records: fieldRecs.length, color: fieldRecs.some((c) => c.place!.field === 'color'), dual: fieldRecs.some((c) => c.place!.field === 'dual') };
  }
  report.lostEdits = lostRecs.length;
  report.lostBlocks = new Set(lostRecs.map((c) => c.place!.item)).size;
  report.splitBlocks = new Set(lostRecs.map((c) => c.place!.item).filter((id) => splitHere.has(id))).size;
  // At least one list of lines (D-132): the merge is written by this app – older apps open it read-only.
  // A merged project with a sequence (D-142) or a tagged card (D-143) is written at its level.
  const rw = Math.max(writeLevelOf(local), writeLevelOf(remote), LINES_LEVEL, contentLevel(merged));
  merged.rev = {
    updatedAt: Date.now(),
    version: Math.max(local.rev?.version ?? 0, remote.rev?.version ?? 0) + 1,
    // The lower level of the two (D-098): a merge with an older app's version never passes for a newer
    // one (a merge of this result again, e.g. with what was typed meanwhile, writes no narrow markers).
    ...(lv >= 2 ? { lv } : {}),
    // The higher write level of the two (D-099): a change only apps from that level keep stays protected.
    ...(rw >= 2 ? { rw } : {}),
    // A save of its own coming from both versions (#554): a later merge knows both lines are in it.
    ...mergedStamp(local.rev, remote.rev),
  };
  if (unsure) report.careful = true;
  if (taken.n) report.takenSilent = taken.n;
  return { project: merged, report };
}

/**
 * Candidates -> records in the project (D-062, D-063): deterministic order (values and images first –
 * text has its marker), at most `limit` new records + one summary of the rest.
 */
function recordConflicts(p: Project, cands: Candidate[], opts: MergeOptions, known: Map<string, MergeConflict>): MergeReport {
  const now = opts.now ?? new Date().toISOString();
  const limit = opts.limit ?? CONFLICT_RECORD_LIMIT;
  const have = new Set((p.mergeConflicts ?? []).map((c) => c.id));
  const rank = { image: 0, value: 1, text: 2 } as const;
  const placeKey = (c: Candidate) => `${c.place.col}\u0000${c.place.item}\u0000${c.place.field}`;
  const fresh = new Map<string, MergeConflict & { deviceValue?: string; deviceKeptHash?: string }>();
  for (const c of [...cands].sort((x, y) => rank[x.kind] - rank[y.kind] || (placeKey(x) < placeKey(y) ? -1 : placeKey(x) > placeKey(y) ? 1 : 0))) {
    let id = valueConflictId(c.kind, c.place, c.kept, c.other);
    // Found again after it was resolved the other way / deleted (D-063): a new record, never hidden
    // under the old one (the same id on every device).
    for (let n = 0; n < 8; n++) {
      const k = known.get(id);
      if (!k || k.state === 'open') break;
      id = conflictId([id, 'again', k.res?.chosen ?? k.state]);
    }
    if (have.has(id) && known.get(id)?.state === 'open') continue;
    if (fresh.has(id)) continue;
    const rec: MergeConflict & { deviceValue?: string; deviceKeptHash?: string } = { id, state: 'open', kind: c.gone ? 'deleted' : c.kind, place: c.place, kept: c.gone ?? c.kept, other: c.other, at: now, ...(opts.by ? { by: opts.by } : {}) };
    if (c.kind === 'image' && c.other.length > CONFLICT_LIMITS.image) {
      delete rec.other;
      rec.onDevice = true;
      rec.deviceValue = c.other;
      // Before `kept` may be dropped below: the version the other one may replace (#35).
      rec.deviceKeptHash = valueHash(c.kept);
    }
    if (c.kind === 'image' && c.kept.length > CONFLICT_LIMITS.image) delete rec.kept;
    fresh.set(id, rec);
  }
  const all = [...fresh.values()];
  const kept = all.slice(0, limit);
  const over = all.slice(limit);
  const deviceOnly = kept.filter((r) => r.deviceValue !== undefined).map((r) => ({ id: r.id, value: r.deviceValue!, place: r.place!, keptHash: r.deviceKeptHash! }));
  const records: MergeConflict[] = kept.map(({ deviceValue: _d, deviceKeptHash: _h, ...r }) => r);
  if (over.length) {
    records.push({
      id: conflictId(['summary', ...over.map((r) => r.id).sort()]),
      state: 'open',
      kind: 'summary',
      other: JSON.stringify({ n: over.length }),
      at: now,
      ...(opts.by ? { by: opts.by } : {}),
    });
  }
  if (records.length) addConflicts(p, records);
  return { found: records, total: all.length, deviceOnly, overflow: over.some((r) => r.kind !== 'text'), copies: [], lostEdits: 0, lostBlocks: 0, marked: all.filter((r) => r.kind === 'text').length };
}

/** Content equality of two projects (ignores the revision stamp). */
export function sameContent(a: Project, b: Project): boolean {
  const strip = (p: Project) => stableStringify({ ...p, rev: undefined, beatBoard: { ...p.beatBoard, view: undefined } });
  return strip(a) === strip(b);
}

/** The same project apart from its revision stamp (the Beat Board view counts – it is uploaded as before, D-096). */
export function sameExceptRev(a: Project, b: Project): boolean {
  return stableStringify({ ...a, rev: undefined }) === stableStringify({ ...b, rev: undefined });
}

/**
 * A branch's link the other side has from a later merge into the main version (D-179, #507): the base that merge
 * moved – written into the branch file while a window (another device) had the branch open with the link before.
 * Only the same branch's and only a later merge's (never an earlier one: that would hide changes); null = none.
 */
export function laterBranchLink(mine: Pick<Project, 'branch'>, other: Pick<Project, 'branch'>): BranchLink | null {
  const a = mine.branch;
  const b = other.branch;
  if (!a || !b || a.id !== b.id || b.mt === undefined || b.mt <= (a.mt ?? -Infinity)) return null;
  return JSON.parse(JSON.stringify(b)) as BranchLink;
}

/**
 * The project shown takes a merge's later branch link (#507) – the merge shown in a window replaces its content,
 * never its own link otherwise – so its next save keeps the moved base. True = taken.
 */
export function takeLaterBranchLink(shown: Project, merged: Pick<Project, 'branch'>): boolean {
  const link = laterBranchLink(shown, merged);
  if (link) shown.branch = link;
  return !!link;
}

/** Same shared content (script + board + notes + settings + conflict list) – what the live session synchronises. */
export function sameShared(a: Project, b: Project): boolean {
  // The formatting (#353) and an image paragraph's picture (#359) of an element count only when it has some,
  // so plain projects compare as before.
  const blocks = (p: Project) => {
    const fmt = groupMarks(p.textMarks);
    return stableStringify(
      p.blocks.map((x) => {
        const fk = spansKey(tidy(fmt.get(x.id) ?? [], x.text.length));
        return [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '', x.dual ?? 0, ...(fk ? [fk] : []), ...(x.img ? [imageKey(x.img)] : [])];
      }),
    );
  };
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
  p.rev = nextRev(p);
  return p;
}

/**
 * An image paragraph's reference merged (#359, D-177): the picture (address, size in pixels) and the width
 * each from the side that changed it against the base (both: the local one).
 */
function mergeImage(o: BlockImage | undefined, l: BlockImage | undefined, r: BlockImage | undefined): BlockImage | undefined {
  if (!l || !r) return sameImage(l, o) ? r : l;
  const pic = o && l.src === o.src && l.w === o.w && l.h === o.h ? r : l;
  const size = (l.size ?? 100) !== (o?.size ?? 100) ? l.size : r.size;
  return { src: pic.src, w: pic.w, h: pic.h, ...(size ? { size } : {}) };
}
