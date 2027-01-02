/**
 * A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200).
 * The script is a shared text: characters written at once merge. But a paragraph that is deleted takes the characters
 * nobody had seen with it, and a move (in the script, to the stash, joined to its neighbour) is a deletion and a copy
 * made without them; an alternate taken into the script, or a text cleared or written over whole, throws the text away
 * in the same way.
 *
 * - **The one who throws the text away says what it knew** (map `pd` of the document, in the same transaction): the ids
 *   of its characters, how far it had seen every writer – and the ids of the same characters in the place they went to.
 *   Only numbers: no text of the project is kept there.
 * - **A device that has more** keeps the paragraph as it was here before (`Shot`, stored on the device: it may be
 *   restarted, and the document may say what was known only later). On the engine's next read it puts what the other one
 *   had not seen where the characters are now – between the same ones as before, exactly as the shared text would.
 *   Several devices may do so at once: a mark says which characters were put in, the copies of the higher client go.
 * - **An alternate taken into the script is a new shared text** (#619, D-219), never new characters in the old one: of two
 *   taken at once one is shown, the same one everywhere – never both joined. The entry says which characters it brought
 *   and which alternate the old text became; whoever sees that one lost puts its version among the alternates again (what
 *   both put there is shown once, the engine's read). What was typed into it goes the same way as into any text thrown away.
 * - **A paragraph really deleted stays deleted**; the device that wrote into it puts its last text into the conflict
 *   list. If the paragraph comes back (Zpět, the stash written a moment later), the record gives way to the edit.
 * - **Written over by two at once** (#750): neither has seen the other's text – both stay there, one after the other, and
 *   somebody deletes the one too many (`withoutNew`).
 */
import * as Y from 'yjs';
import { versionHash } from '../alts';
import { conflictId, deletedRecord, lineLabel, valueHash } from '../conflicts';
import { cleanSpans, fromRuns, noteIds, shiftMany, spansRecord, tidy, toRuns, type Format, type Run, type Span } from '../textmarks';
import { mergeTyped } from '../local/mergetext';
import { OMITTED } from '../scenes';
import { clipText, wellFormed } from '../shorttext';
import { textDiff } from '../textdiff';
import { type Alt, ALT_TEXT_MAX, type Block, CONFLICT_LIMITS } from '../types';
import { stableStringify, type SyncEngine } from './engine';
import type { Ancestors } from './overwrites';
import { besides, conflictRecord, isBesides, MERGED_MAP, mergeRecords } from './overwrites';
import { carryNote, type CharRun, FN_ATTR, forgetText, goneNotes, leaveNote, type NoteAt, noteIndex, noteNow, notesAt, noteWriters, placedNotes, strayIn, unseenText } from './noterecords';
import { GONE_PARAS, idsPut, metId, type PutFrom, restoredId } from './putalts';
import { shiftStashMarks } from './stashmarks';
import { attrsFormat, readSpans } from './textfmt';
import { redo, untouched } from './twocopies';

export { GONE_PARAS };
/** Kept at most: entries, characters of them all (numbers and ids), days. The oldest go first. */
const KEEP = { n: 4_000, chars: 1_500_000, days: 90 };
/** One entry, one mark: characters read at most; pieces of a text written at most. */
const RAW = 200_000;
/** Of the entries let go of, how far their writers had seen is kept for this many more. */
const STUBS = 4_000;
const PIECES = 5_000;
const DAY_MS = 86_400_000;
/** How long an alternate may come after the text it was taken for. */
const ALT_MS = 15_000;
/** How long a deletion without a word of what it knew is waited for while the document waits for an update. */
const WAIT_MS = DAY_MS;
/** After this time another device tells what its writer's one has not. */
const LATE_MS = 60_000;
/** A text shorter than this is looked for as whole words only. */
const SHORT = 12;
/** Characters the marks speak of, read at most. */
const COPIES = 200_000;
/** Marks of letters taken away for somebody else (`w:<the paragraph's map>|cut|<client>|<clock>`, #703): kept at most. */
const CUT = '|cut|';
const CUTS = 400;
/** What this device keeps of a text somebody may have cut not knowing that its letters are back (#703), at most. */
const HELD = 'u';
const HELDS = 200;
/** Marks of the alternates put back (`l:<entry>`): once – thrown away by the user, one never comes again. */
const BACK = 'l:';
/** The values of a paragraph beside its text. */
const KEYS = ['type', 'synopsis', 'color', 'dual', 'img'] as const;
/** … whose versions written at once are merged (`watchOverwrites`). */
const MERGED: ReadonlySet<Key> = new Set<Key>(['type', 'synopsis', 'color']);
/** Values of a line that are told when the line is gone (#624). */
const SETTINGS = ['color', 'dual'] as const;
export type Setting = (typeof SETTINGS)[number];
type Key = (typeof KEYS)[number];

/** Characters by their ids: client, clock, how many. */
type Ids = [number, number, number][];

/** What the one who threw a text away knew (stored as JSON). Key: `<the paragraph's map>|<client>|<clock>`. */
interface Entry {
  /** The paragraph's id and the minute (UTC). */
  i: string;
  d: number;
  /** Its characters and a hash of the text. */
  r: Ids;
  h: string;
  /** How far the writers of the paragraph were seen: client -> its next clock. */
  k: Record<string, number>;
  /** The versions of its other values. */
  v: Partial<Record<Key, string>>;
  /** The same characters where they are now (a move, a join, a deletion taken back). */
  n?: Ids;
  /** The paragraph stays, its text went: 1 = into an alternate, 2 = cleared or written over. */
  a?: 1 | 2;
  /** The shared text it was (`<client>:<clock>`); none = not the one shown to the user. */
  o?: string;
  /** The alternate taken into the script instead (#619): a shared text of its own. */
  s?: Switch;
  /** What waited to be merged in its values was merged first (#769). None = not said, an older version of the app. */
  w?: 1;
  /** (Never written: made up here for one let go of – only how far its writer had seen is known.) */
  u?: true;
}

/** An alternate taken into the script (#619). */
interface Switch {
  /** Its shared text and the end of the step: clocks of its writer. */
  y: number;
  x: number;
  /** Its characters, a hash of the text and of the whole version (`versionHash`). */
  t: Ids;
  q: string;
  g: string;
  /** What it was as an alternate: its type, place, time and source. */
  ty: string;
  o: number;
  at: number;
  src?: { k: string; l?: string };
  /** The alternate the text of the script became. */
  p?: string;
  /** The version of the paragraph's type written with it. */
  z?: number;
  /** The text of the script was among the alternates too, saved by the user: `p` took its place. */
  c?: 1;
}
/** Characters as they were here: ids, text, attributes with the version that set each. */
interface Piece {
  c: number;
  k: number;
  s: string;
  f?: Record<string, [value: unknown, client: number, clock: number]>;
}
/** A paragraph as this device had it when its text went. */
interface Shot {
  /** Its map (`<client>:<clock>`). */
  m: string;
  id: string;
  type: string;
  scene: string;
  run: Piece[];
  /** What this device had: client -> its next clock. */
  sv: Record<string, number>;
  /** Its shared text (`<client>:<clock>`). */
  y?: string;
  /** A switch that lost (#619): the map of the paragraph it lost in, when it was moved meanwhile. */
  to?: string;
  /** Its footnotes (#596). */
  fn?: NoteAt[];
  /** Characters taken away from it here (seen as deleted): client, clock, how many. */
  x?: Ids;
  /** Its other values: now ('' and `del` = cleared), its versions from the newest one; `apart` = the ones it was written without. */
  v: Partial<Record<Key, Had>>;
  at: number;
  /** Told already: the record's ids. */
  told?: string[];
  /** Its words put into a copy that went meanwhile are kept by themselves (`passedOn`). */
  passed?: true;
  /** Its footnotes (`<id> <text>`) told and then standing somewhere again: never told once more (#631). */
  back?: string[];
  /** Written here into a paragraph gone from the document: what it was, and its text now. */
  over?: string;
  text?: string;
  /** Something was written there, not only taken away. */
  ins?: boolean;
}
/**
 * A value as this device had it (`Shot.v`). `by` (#769) = what each version was made from, runs of one writer joined (each
 * from the one before), also of the versions that came with the deletion; `h` = the versions written at the same time as the
 * one shown, which nobody has written over or merged yet: without the deletion they would be merged with it.
 */
interface Had {
  now: string;
  del?: true;
  ch: Version[];
  apart?: number[];
  by?: [client: number, from: number, to: number, made: string[]][];
  h?: string[];
}
/** A value the other one had not seen. */
interface News {
  now: string;
  id: string;
  base: string | null;
  free: boolean;
  apart?: boolean;
}
/** What the versions of the document say (`watchOverwrites`): what each holds, and whether a field's one was cleared knowingly. */
export interface VersionLinks {
  from(id: string): string[] | null;
  isCleared(item: string, field: string, id: string): boolean;
  /** Whether a version is only a merge of others, nothing written in it. */
  onlyMerge(id: string): boolean;
  /** Merges the texts of footnotes written at once (#791): a paragraph taken elsewhere takes them along; true = written. */
  mergeNotes(): boolean;
}
/** Versions of one value looked through at most. */
const VERSIONS = 5_000;
/** One version of a value (several joined into one: from–to); null = its value is not known any more. */
type Version = [client: number, from: number, to: number, value: string | null];
/** This device's last text of a paragraph and how far it wrote into it. */
interface Own {
  t: string;
  w: Record<string, number>;
}
/** Letters somebody had deleted, taken away here from where the paragraph went (#703, D-249). Numbers and a hash, no text. */
interface Cut {
  /** Which (as the paragraph had them), a hash of the text that had gone there, the entry that says where. */
  c: Ids;
  h: string;
  e: string;
  /** How far the one who cut had seen the writers of the paragraph. */
  k: Entry['k'];
  /** The minute (UTC). */
  d: number;
}
/** The text before a cut, or with the letters somebody has put back (kept on the device). */
interface Held {
  m: string;
  id: string;
  type: string;
  scene: string;
  /** Where it was, and the whole text. */
  col: 'blocks' | 'sblk' | 'alt' | 'stash';
  item: string;
  text: string;
  /** The own cut it is of; else `ids` = the letters put back, `src` = the deleted ones they are for. */
  key?: string;
  ids?: Ids;
  src?: Ids;
  /** Since when a cut is known to have been one too many (0 = dealt with). */
  since?: Record<string, number>;
}
/** A split of a paragraph, a text taken back: which of its characters went on, and where. */
interface Split {
  key: string;
  went: Map<string, [number, number]>;
}
/** What a deletion just written knew, to say where the characters went (`placed`). */
export interface Gone {
  key: string;
  text: string;
  /** What stood there was another alternate, not read here yet: it lost (#619). */
  lost?: true;
}
/** Where a text of this device went without a word in the script or in the conflict list (#619): it is said once. */
export type PutAway = 'text' | 'switch' | 'gone';

const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
const obj = (raw: unknown): Record<string, unknown> | null => {
  try {
    const x: unknown = typeof raw === 'string' ? JSON.parse(raw) : null;
    return x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isIds = (v: unknown): v is Ids => Array.isArray(v) && v.every((p) => Array.isArray(p) && p.length === 3 && p.every(count) && p[2] > 0);
const total = (r: Ids) => r.reduce((n, p) => n + p[2], 0);
/** The longest paragraph an entry is believed about. */
const LONGEST = 1_000_000;
/** An entry from the document (another device's word): null = not a valid one. */
function entryOf(raw: unknown): Entry | null {
  const x = str(raw).length <= RAW ? obj(raw) : null;
  if (!x || typeof x.i !== 'string' || !x.i || !count(x.d) || typeof x.h !== 'string' || !isIds(x.r) || total(x.r) > LONGEST) return null;
  const k = x.k && typeof x.k === 'object' && !Array.isArray(x.k) ? Object.entries(x.k) : null;
  if (!k || !k.every(([, v]) => count(v))) return null;
  const v: Entry['v'] = {};
  if (x.v && typeof x.v === 'object') for (const key of KEYS) if (typeof (x.v as Record<string, unknown>)[key] === 'string') v[key] = (x.v as Record<string, string>)[key];
  const n = isIds(x.n) && x.n.length > 0 && total(x.n) === total(x.r) ? x.n : undefined;
  const s = x.a === 1 ? switchOf(x.s) : null;
  return { i: x.i, d: x.d, h: x.h, r: x.r, k: Object.fromEntries(k) as Record<string, number>, v, ...(n ? { n } : {}), ...(x.a === 1 || x.a === 2 ? { a: x.a } : {}), ...(/^\d{1,16}:\d{1,16}$/.test(str(x.o)) ? { o: str(x.o) } : {}), ...(s ? { s } : {}), ...(x.w === 1 ? { w: 1 as const } : {}) };
}
function switchOf(v: unknown): Switch | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const x = v as Record<string, unknown>;
  if (!count(x.y) || !count(x.x) || x.x <= x.y || !isIds(x.t) || total(x.t) > LONGEST || typeof x.q !== 'string' || typeof x.g !== 'string') return null;
  const src = x.src && typeof x.src === 'object' ? (x.src as Record<string, unknown>) : null;
  return {
    y: x.y,
    x: x.x,
    t: x.t,
    q: x.q,
    g: x.g,
    ty: str(x.ty) || 'action',
    o: typeof x.o === 'number' && Number.isFinite(x.o) ? x.o : 0,
    at: count(x.at) ? x.at : 0,
    ...(src && typeof src.k === 'string' ? { src: { k: src.k, ...(typeof src.l === 'string' ? { l: src.l } : {}) } } : {}),
    ...(typeof x.p === 'string' && x.p ? { p: x.p } : {}),
    ...(count(x.z) ? { z: x.z } : {}),
    ...(x.c === 1 ? { c: 1 as const } : {}),
  };
}

/** A cut from the document (another device's word): null = not a valid one. */
function cutOf(raw: unknown): Cut | null {
  const x = str(raw).length <= RAW ? obj(raw) : null;
  const k = x?.k && typeof x.k === 'object' && !Array.isArray(x.k) ? Object.entries(x.k) : null;
  if (!x || !k || !k.every(([c, v]) => /^\d{1,16}$/.test(c) && count(v)) || !count(x.d) || !isIds(x.c) || !x.c.length || total(x.c) > LONGEST) return null;
  if (typeof x.h !== 'string' || !/^[\da-z]{1,14}$/.test(x.h) || typeof x.e !== 'string' || !/^(\d{1,16}:\d{1,16}\|\d{1,16}\|\d{1,16})?$/.test(x.e)) return null;
  return { c: x.c, h: x.h, e: x.e, k: Object.fromEntries(k) as Cut['k'], d: x.d };
}
/** The place of a character among `ids`, -1 = not there. */
const placeIn = (ids: Ids, client: number, clock: number): number => {
  let at = 0;
  for (const [c, from, len] of ids) {
    if (c === client && clock >= from && clock < from + len) return at + clock - from;
    at += len;
  }
  return -1;
};
const idAt = (ids: Ids, p: number): [number, number] | null => {
  for (const [c, from, len] of ids) {
    if (p < len) return [c, from + p];
    p -= len;
  }
  return null;
};
/** One by one. */
const each = (ids: Ids): [number, number][] => ids.flatMap(([c, from, len]) => Array.from({ length: len }, (_, i): [number, number] => [c, from + i]));
const addId = (ids: Ids, client: number, clock: number, len: number) => {
  const last = ids[ids.length - 1];
  if (last && last[0] === client && last[1] + last[2] === clock) last[2] += len;
  else ids.push([client, clock, len]);
};

/** Numbers in order as runs: from, how many. */
const runsOf = (list: Iterable<number>): [number, number][] => {
  const out: [number, number][] = [];
  for (const i of [...new Set(list)].sort((a, b) => a - b)) {
    const last = out[out.length - 1];
    if (last && last[0] + last[1] === i) last[1]++;
    else out.push([i, 1]);
  }
  return out;
};
const within = (ids: Ids, c: number, k: number) => ids.some(([x, from, len]) => x === c && k >= from && k < from + len);

const keyOf = (id: Y.ID) => `${id.client}:${id.clock}`;
const verOf = (it: Y.Item) => `${it.id.client}:${it.id.clock + it.length - 1}`;
const lastOf = (it: Y.Item | null | undefined): unknown => {
  if (!it || it.content instanceof Y.ContentDeleted) return undefined;
  const c = it.content.getContent();
  return c[c.length - 1];
};
const plain = (yt: Y.Text) => yt as unknown as Y.AbstractType<unknown>;
const itemsOf = (yt: Y.Text): Y.Item[] => {
  const out: Y.Item[] = [];
  for (let it = plain(yt)._start; it; it = it.right) out.push(it);
  return out;
};
/** The visible characters of a shared text. */
const idsOf = (yt: Y.Text): Ids => {
  const out: Ids = [];
  for (const it of itemsOf(yt)) if (!it.deleted && it.content instanceof Y.ContentString) addId(out, it.id.client, it.id.clock, it.length);
  return out;
};
const formats = (text: string, spans: readonly Span[]): Format[] => toRuns(text, spans).flatMap((r) => Array.from({ length: r.t.length }, () => r.f));

/** What of a paragraph as it was here goes where the other one's characters are (by their place in `e.r`; -1 = first). */
interface Merge {
  put: Map<number, { c: number; k: number; s: string; a: Record<string, unknown> }[]>;
  cut: number[];
  /** Characters written here again for ones of `e.r` (split and joined back): which. */
  same: Map<string, number>;
  /** The ones `apply` wrote where the others are now. */
  done: Set<string>;
  fmt: Map<number, Record<string, unknown>>;
}

export function watchParagraphs(engine: SyncEngine, anc: Ancestors, origins: readonly unknown[], links: VersionLinks) {
  const doc = engine.doc;
  const pd = () => doc.getMap<string>(GONE_PARAS);

  // ---------------------------------------------------------------- the entries

  /** The entries read, by key, by the map of their paragraph and by its id. */
  const known = new Map<string, { raw: unknown; e: Entry | null }>();
  const byMap = new Map<string, Set<string>>();
  const byId = new Map<string, Set<string>>();
  /** Maps of the paragraphs an alternate was taken into. */
  const withSwitch = new Set<string>();
  let chars = 0;
  /** Characters put in arrived, or anything a shot waits for. */
  let marked = true;
  /** Characters put in (`copies`), as read last; null = to be read again. */
  let marks: { root: (key: string) => string; list: Map<string, [number, number][]>; again: Set<string>; into: Map<string, string>; from: Map<string, string> } | null = null;
  const clockOf = (key: string) => Number(key.slice(key.lastIndexOf('|') + 1));
  const mapOf = (key: string) => key.slice(0, key.indexOf('|'));
  /** Of every writer: where its characters are in the entries (null = to be read again). */
  let index: Map<number, [from: number, to: number, key: string][]> | null = null;
  /** By paragraph's map: its splits and texts taken back (`splitsOf`). */
  const splits = new Map<string, Split[]>();
  /** The paragraphs with more of them than one (or a heading written over more than once), not looked at yet. */
  const crossed = new Set<string>();
  /** The ones some of whose characters are still to come. */
  const partial = new Set<string>();
  /** Something a kept text may wait for has come (`tellCuts`), or its time has. */
  let asked = true;
  let askAt = Infinity;
  /** Records of a paragraph's text withdrawn just now (since when), its edit put where the paragraph is (`tellLeft`). */
  const unlisted = new Map<string, { raw: string; at: number; /** The record that tells it, and whether it was with the paragraph, when looked at last. */ told?: string; there?: boolean; /** Merged since then; since when the paragraph is nowhere. */ merged?: boolean; gone?: number; /** Only these words of it are looked for (#778), put into this version of that alternate. */ words?: string[]; alt?: string; ver?: string }>();
  /** Something was merged, here or by another device, since that was looked at. */
  let merged = false;
  /** … looked at in this very transaction, at its end. */
  let lookedNow = false;
  /** When something here waits no longer, though nothing comes (`nextLook`); Infinity = nothing waits. */
  let due = Infinity;
  /** … of these texts. */
  let leftAt = Infinity;
  const learn = (key: string) => {
    asked = true;
    if (key.startsWith('w:') && key.includes(CUT)) return;
    if (key.startsWith('w:')) {
      marked = true;
      marks = null;
      return;
    }
    if (key.startsWith('z:') || key.startsWith(BACK)) return;
    const had = known.get(key);
    const raw: unknown = pd().get(key);
    if (had && had.raw === raw) return;
    index = null;
    splits.delete(mapOf(key));
    if (had) {
      chars -= str(had.raw).length;
      known.delete(key);
      byMap.get(mapOf(key))?.delete(key);
      if (had.e) byId.get(had.e.i)?.delete(key);
    }
    if (raw === undefined) return;
    const e = /^\d{1,16}:\d{1,16}\|\d{1,16}\|\d{1,16}$/.test(key) ? entryOf(raw) : null;
    known.set(key, { raw, e });
    chars += str(raw).length;
    if (!e) return;
    byMap.set(mapOf(key), (byMap.get(mapOf(key)) ?? new Set()).add(key));
    byId.set(e.i, (byId.get(e.i) ?? new Set()).add(key));
    if (e.s) withSwitch.add(mapOf(key));
    if (e.a && (e.n || (e.a === 2 && mapAt(mapOf(key))?.get('type') === 'scene')) && byMap.get(mapOf(key))!.size > 1) {
      crossed.add(mapOf(key));
      marked = true;
    }
  };
  /** Texts of this device that went to the alternates since they were told (by the paragraph's id). */
  const said = new Map<string, PutAway>();
  let read = false;
  const readAll = () => {
    if (read) return;
    read = true;
    for (const key of pd().keys()) learn(key);
  };
  // (What a read wrote itself is known to it: `tellLeft` has looked since.)
  const byOthers = (tr: Y.Transaction) => {
    if (!tr.local || !lookedNow) merged = true;
  };
  doc.getMap(MERGED_MAP).observe((_, tr) => byOthers(tr));
  pd().observe((ev, tr) => {
    if ([...ev.keysChanged].some((key) => key.startsWith('w:'))) byOthers(tr);
    if (read) for (const key of ev.keysChanged) learn(key);
  });
  const entriesOf = (map: string): Entry[] => {
    readAll();
    return [...(byMap.get(map) ?? [])].map((key) => known.get(key)!.e!).filter(Boolean);
  };
  /**
   * The paragraph `m` split, or cleared and put back, by more people at once: each of them took the same characters
   * elsewhere. They stay in one place only – the same one on every device, whatever came first: the first of these (it
   * took the most of the text, then by its key).
   */
  const splitsOf = (m: string): Split[] => {
    readAll();
    const had = splits.get(m);
    if (had) return had;
    const out: Split[] = [];
    let size = 0;
    let whole = true;
    for (const key of [...(byMap.get(m) ?? [])].sort()) {
      const e = known.get(key)!.e!;
      if (!e.a || !e.n) continue;
      // (Another device's word: only of characters there are – looked at again when they come –, and not endlessly many.)
      if ([...e.r, ...e.n].some(([c, from, len]) => from + len > Y.getState(doc.store, c))) {
        whole = false;
        continue;
      }
      if ((size += total(e.r)) > RAW) continue;
      // (Only what the writer of the entry put in itself: nobody has the text of others taken away by it.)
      const by = pd()._map.get(key)?.id.client;
      const [r, n] = [each(e.r), each(e.n)];
      const went = new Map<string, [number, number]>();
      r.forEach(([c, k], p) => n[p][0] === by && (n[p][0] !== c || n[p][1] !== k) && went.set(`${c}:${k}`, n[p]));
      if (went.size) out.push({ key, went });
    }
    out.sort((x, y) => y.went.size - x.went.size || (x.key < y.key ? -1 : 1));
    splits.set(m, out);
    if (!whole) partial.add(m);
    return out;
  };
  /** Where a character of the paragraph was taken to, the place it stays in first. */
  const placesOf = (list: Split[], id: string): [number, number][] => list.filter((x) => x.went.has(id)).map((x) => x.went.get(id)!);
  /** The entries (written since `s` was as it is) about its paragraph: what it knew of an earlier one is in its text. */
  const newTo = (s: Shot): Entry[] => {
    readAll();
    return [...(byMap.get(s.m) ?? [])].filter((key) => clockOf(key) >= (s.sv[Number(key.split('|')[1])] ?? 0)).map((key) => known.get(key)!.e!);
  };
  /** The deletions of the paragraph (its texts put elsewhere) the character was in (the document may not know its place any more). */
  const goneWith = (client: number, clock: number): Entry[] => {
    readAll();
    if (!index) {
      index = new Map();
      for (const [key, { e }] of known) if (e && (!e.a || e.n)) for (const [c, from, len] of e.r) index.set(c, [...(index.get(c) ?? []), [from, from + len, key]]);
    }
    return (index.get(client) ?? []).filter(([from, to]) => clock >= from && clock < to).map(([, , key]) => known.get(key)!.e!);
  };
  const seenTo = (raw: unknown): Entry['k'] | null => {
    const x = str(raw).length <= RAW ? obj(raw) : null;
    return x && Object.entries(x).every(([c, k]) => /^\d{1,16}$/.test(c) && count(k)) ? (x as Entry['k']) : null;
  };
  const stubOf = (raw: unknown): { d: number; k: Entry['k'] } | null => {
    const x = str(raw).length <= RAW ? obj(raw) : null;
    const k = x && seenTo(JSON.stringify(x.k));
    return x && k && count(x.d) ? { d: x.d, k } : null;
  };
  /** What the entry of the paragraph `m` let go of knew – of the oldest ones all together; null = none was. */
  const evicted = (m: string): Entry['k'] | null => {
    let out: Entry['k'] | null = null;
    const all = [...pd().entries()];
    for (const [key, raw] of all) {
      const k = key.startsWith(`z:${m}|`) ? stubOf(raw)?.k : null;
      // (Thrown away more than once: whoever had seen the least.)
      if (k) out = out ? Object.fromEntries(Object.entries<number>(out).filter(([c]) => k[c]).map(([c, n]) => [c, Math.min(n, k[c])])) : k;
    }
    if (out) return out;
    for (const [key, raw] of all) {
      const k = key.startsWith('z:') && !key.includes('|') ? seenTo(raw) : null;
      if (k) for (const [c, n] of Object.entries(k)) (out ??= {})[c] = Math.max(out?.[c] ?? 0, n);
    }
    return out;
  };
  const put = (key: string, e: Entry) => {
    pd().set(key, stableStringify(e));
    learn(key);
  };
  const trim = () => {
    if (known.size <= KEEP.n * 1.1 && chars <= KEEP.chars * 1.1) return;
    trimCuts();
    const now = Math.floor(Date.now() / 60_000);
    // (A clock ahead of this one is no reason to stay longer. Within a minute: one device's entries by its clock.)
    const when = (x: { e: Entry | null }) => Math.min(x.e?.d ?? 0, now);
    const list = [...known].sort(([a, x], [b, y]) => when(y) - when(x) || clockOf(b) - clockOf(a));
    const saw: Entry['k'] = {};
    let [n, sum] = [0, 0];
    for (const [key, x] of list) {
      const size = str(x.raw).length;
      if (x.e && n < KEEP.n && sum + size <= KEEP.chars && when(x) >= now - KEEP.days * 1440) {
        n++;
        sum += size;
        continue;
      }
      if (x.e) pd().set(`z:${key}`, stableStringify({ d: when(x), k: x.e.k }));
      pd().delete(key);
      learn(key);
    }
    // How far the writers of those let go of had seen: enough to tell an edit they did not know from one they did. Of
    // the oldest ones only together.
    const stubs = [...pd().entries()].flatMap<{ key: string; d: number; k: Entry['k'] }>(([key, raw]) => (key.startsWith('z:') && key.includes('|') ? [{ key, ...(stubOf(raw) ?? { d: 0, k: {} }) }] : []));
    if (stubs.length > STUBS * 1.1) {
      for (const x of stubs.sort((a, b) => Math.min(b.d, now) - Math.min(a.d, now) || clockOf(b.key) - clockOf(a.key)).slice(STUBS)) {
        for (const [c, k] of Object.entries(x.k)) saw[c] = Math.max(saw[c] ?? 0, k);
        pd().delete(x.key);
      }
    }
    if (!Object.keys(saw).length) return tidyMarks();
    const z = `z:${doc.clientID}`;
    for (const [c, k] of Object.entries(seenTo(pd().get(z)) ?? {})) saw[c] = Math.max(saw[c] ?? 0, k);
    pd().set(z, stableStringify(saw));
    tidyMarks();
  };
  /** (Of the cuts the oldest go, by day and by number and size.) */
  const trimCuts = () => {
    const now = Math.floor(Date.now() / 60_000);
    const list = [...pd().entries()].flatMap(([key, raw]) => (key.startsWith('w:') && key.includes(CUT) ? [{ key, d: Math.min(cutOf(raw)?.d ?? 0, now), n: str(raw).length }] : []));
    let sum = 0;
    list.sort((a, b) => b.d - a.d || (a.key < b.key ? -1 : 1)).forEach((x, i) => {
      if (i >= CUTS || (sum += x.n) > RAW || x.d < now - KEEP.days * 1440) pd().delete(x.key);
    });
  };
  /** (The marks of a paragraph go with its last entry.) */
  const tidyMarks = () => {
    for (const key of [...pd().keys()]) if ((key.startsWith('w:') || key.startsWith(BACK)) && !byMap.get(key.slice(2, key.indexOf('|')))?.size) pd().delete(key);
  };

  // ---------------------------------------------------------------- the one who throws a text away

  /**
   * Called in the transaction, before the paragraph `m` is deleted; `a`: before its text goes (1 = for an alternate,
   * 2 = cleared, written over whole). Where the characters go is said afterwards (`placed`). `over`: an alternate a
   * collaborator took in meanwhile, not shown here (`unseen`), loses to the one taken here (#619); `shown` = the text here.
   */
  const gone = (m: Y.Map<unknown>, id: string, a?: 1 | 2, over: string | null = null, shown?: string): Gone | null => {
    const yt = m.get('text');
    if (!m._item || !(yt instanceof Y.Text) || !id) return null;
    readAll();
    const k: Entry['k'] = {};
    const saw = (client: number) => (k[client] ??= Y.getState(doc.store, client));
    for (const it of itemsOf(yt)) saw(it.id.client);
    const v: Entry['v'] = {};
    let many = false;
    for (const [key, last] of m._map) {
      let n = 0;
      for (let it: Y.Item | null = last; it; it = it.left) saw(it.id.client), (n += it.length);
      if (n > VERSIONS) many = true;
      if (!last.deleted && (KEYS as readonly string[]).includes(key)) v[key as Key] = verOf(last);
    }
    // (Its footnotes are records of their own: which versions of them were seen.)
    const r0 = idsOf(yt);
    // (Also one shown here at another character than its own, #631.)
    const stray = strayIn(doc, yt, id);
    for (const n of notesAt(doc, (c, block) => within(r0, ...c) || stray(c, block))) for (const by of noteWriters(doc, n.key)) saw(by);
    const text = yt.toString();
    const key = `${keyOf(m._item.id)}|${doc.clientID}|${Y.getState(doc.store, doc.clientID)}`;
    const other = a === 1 ? over : null;
    if (other) {
      // (An alternate taken in here before: put away by the user now, it did not lose.)
      const own = shown && switchBy(keyOf(m._item.id), shown);
      if (own) left.add(own);
      const [client] = writerOf(other);
      k[client] = Math.min(k[client], known.get(other)!.e!.s!.y);
      keepLost(other, shoot(m, null));
    }
    const r = other ? [] : r0;
    // (Still not merged: the text of one is not known here, or the merging failed. Merged in this very step: only
    // the document says so yet. More versions than are looked through: not known.)
    const isWhole = !a && !many && [...MERGED].every((x) => {
      const it = m._map.get(x);
      // (Said by whoever wrote that version: an older app said so of another one's it had never seen, #695.)
      const merged = (y: string) => ((x) => !!x && !x.deleted && x.id.client === it!.id.client)(doc.getMap(MERGED_MAP)._map.get(`${verOf(it!)}>${y}`));
      return !it || !madeOf(m, x, id, it, () => true).h?.some((y) => !merged(y));
    });
    // (A text in too many pieces: only what was known, not where they went.)
    put(key, { i: id, d: Math.floor(Date.now() / 60_000), r: r.length > PIECES ? [] : r, h: valueHash(text), k, v, ...(a ? { a } : {}), ...(isWhole ? { w: 1 as const } : {}), ...(other ? {} : { o: keyOf(m._map.get('text')!.id) }) });
    trim();
    return { key, text, ...(other ? { lost: true as const } : {}) };
  };
  /**
   * After the paragraph `m` got the alternate `alt` as its text (at the end of the step, in its transaction); `p` = the
   * alternate its old text became, `since` = this device's clock before the step, `saved` = that text was saved before too.
   */
  const took = (g: Gone | null, m: Y.Map<unknown>, alt: Pick<Alt, 'type' | 'text' | 'fm' | 'o' | 'at' | 'src'>, p: string | undefined, since: number, saved = false) => {
    const e = g && known.get(g.key)?.e;
    const it = m._map.get('text');
    const yt = lastOf(it);
    if (!e || !it || !(yt instanceof Y.Text) || it.id.client !== doc.clientID) return;
    const z = m._map.get('type');
    const t = idsOf(yt);
    const s: Switch = {
      y: it.id.clock,
      x: Y.getState(doc.store, doc.clientID),
      t: t.length > PIECES ? [] : t,
      q: valueHash(yt.toString()),
      g: versionHash(alt.type, alt.text, alt.fm),
      ty: alt.type,
      o: alt.o,
      at: alt.at,
      ...(alt.src ? { src: { ...alt.src } } : {}),
      ...(p ? { p } : {}),
      ...(z && !z.deleted && z.id.client === doc.clientID && z.id.clock >= since ? { z: z.id.clock } : {}),
      ...(p && saved ? { c: 1 as const } : {}),
    };
    // (Whoever wrote its footnotes is known here too.)
    const k = { ...e.k };
    for (const n of notesAt(doc, ([c, at]) => within(t, c, at))) for (const by of noteWriters(doc, n.key)) k[by] ??= Y.getState(doc.store, by);
    put(g.key, { ...e, k, s });
  };
  /** Where the text of `g` is now: `yt` holds it (from `from`, else as its whole text). */
  const placed = (g: Gone | null, yt: unknown, from = 0) => {
    const e = g && known.get(g.key)?.e;
    if (!e || !g.text || !(yt instanceof Y.Text) || yt.toString().slice(from, from + g.text.length) !== g.text) return;
    const n: Ids = [];
    let at = 0;
    for (const [c, k, len] of idsOf(yt)) {
      const [s, x] = [Math.max(from, at), Math.min(from + g.text.length, at + len)];
      if (x > s) addId(n, c, k + s - at, x - s);
      at += len;
    }
    if (total(n) === total(e.r)) put(g.key, { ...e, n });
  };
  /** Whether the paragraph's map `at` was written right after the entry `key`, by the same one: moved in that very step. */
  const isCopyBy = (key: string, at: Y.ID) => ((w) => w[0] === at.client && w[1] === at.clock - 1)(writerOf(key));
  /**
   * Of two copies of the paragraph `id` (moved by two people at once, #769), the first and the second one: the one whose
   * value only came with the move, while whoever made the other copy knew it – the other one's value is the later one.
   * Null = each has changed it, or it is not known: the two to choose from.
   */
  const olderCopy = (id: string, copies: readonly [Y.Map<unknown>, Y.Map<unknown>], key: string): 0 | 1 | null => {
    readAll();
    // (Written right before the copy, by the same one: where the paragraph was moved from. Any other copy – one back from the
    // stash – has a value of its own.)
    const [a, b] = copies.map((m) => {
      const at = m._item!.id;
      const key = [...(byId.get(id) ?? [])].find((x) => isCopyBy(x, at) && !known.get(x)!.e!.a);
      return key ? { map: mapOf(key), e: known.get(key)!.e! } : null;
    });
    if (!a || !b || a.map !== b.map) return null;
    const [va, vb] = [a.e.v[key as Key], b.e.v[key as Key]];
    const as = (m: Y.Map<unknown>, v: string | undefined) => ((it) => (it ? !!v && !it.deleted && !it.left : !v))(m._map.get(key));
    // (Knew, and had it in its own: a version seen may have waited to be merged.)
    const knew = (e: Entry, v: string | undefined) => !!v && e.w === 1 && !unread(e, ...(v.split(':').map(Number) as [number, number]));
    if (as(copies[0], va) && (va === vb || knew(b.e, va))) return 0;
    if (as(copies[1], vb) && (va === vb || knew(a.e, vb))) return 1;
    return null;
  };
  /** Joined to a neighbour: its text is a part of `yt` now, written in this transaction. */
  const joined = (g: Gone | null, yt: unknown, since: number) => {
    if (!g?.text || !(yt instanceof Y.Text)) return;
    const text = yt.toString();
    const ids = idsOf(yt);
    // (A letter at its edge may be one that was there: the place with the most characters just written.)
    let best = -1;
    let most = 0;
    for (let at = text.indexOf(g.text), n = 0; at >= 0 && n < 100; at = text.indexOf(g.text, at + 1), n++) {
      let fresh = 0;
      for (let i = at; i < at + g.text.length; i++) {
        const x = idAt(ids, i);
        if (x?.[0] === doc.clientID && x[1] >= since) fresh++;
      }
      if (fresh > most) [best, most] = [at, fresh];
    }
    if (best >= 0) placed(g, yt, best);
  };
  /** Called before the paragraph `m` is split: its text from `at` is the end of `yt` now. */
  const split = (m: Y.Map<unknown>, id: string, at: number, yt: unknown) => {
    const g = yt instanceof Y.Text ? gone(m, id, 2) : null;
    const e = g && known.get(g.key)?.e;
    if (!g || !e) return;
    const there = idsOf(yt as Y.Text);
    const from = total(there) - (g.text.length - at);
    const n: Ids = [];
    for (let i = 0; i < g.text.length; i++) {
      const x = i < at ? idAt(e.r, i) : idAt(there, from + i - at);
      if (!x) return;
      addId(n, x[0], x[1], 1);
    }
    if (total(n) === total(e.r)) put(g.key, { ...e, n });
  };
  /** The paragraph `id` has the text of `yt` again (a deletion taken back, the first version taken in again: `alt` = the alternate it was). */
  const back = (id: string, yt: unknown, alt?: string) => {
    readAll();
    if (!byId.get(id)?.size || !(yt instanceof Y.Text)) return;
    const text = yt.toString();
    const h = valueHash(text);
    // (The one that put away the very alternate first: several may have thrown away the same words.)
    const isIt = (key: string) => (alt && known.get(key)?.e?.s?.p === alt ? 1 : 0);
    for (const key of [...byId.get(id)!].sort((a, b) => isIt(b) - isIt(a) || clockOf(b) - clockOf(a))) {
      const e = known.get(key)?.e;
      // (Joined to a neighbour and taken back at once: the characters are still there now – not in this paragraph.)
      const to = e?.n && spot(...idAt(e.n, 0)!)?.yt;
      if (!e || e.h !== h || total(e.r) !== text.length || (to && str(paraOf(to)?.get('id')) === id)) continue;
      // (Cleared by two people: each of them says it of their own.)
      const r = JSON.stringify(e.r);
      const own = [...byId.get(id)!].find((x) => x.split('|')[1] === String(doc.clientID) && known.get(x)?.e?.h === h && !known.get(x)!.e!.n && JSON.stringify(known.get(x)!.e!.r) === r);
      placed({ key: own ?? key, text }, yt);
      return;
    }
  };

  // ---------------------------------------------------------------- one paragraph returned by two people at once (#772)

  /**
   * Whether the paragraph `id` had this very text when it was deleted (put into the stash) – and no other one of its
   * length (up to `most`) whenever it was: which of them a copy with something deleted began as is not known, both texts
   * are kept then.
   */
  const hadText = (id: string, text: string, most: number): boolean => {
    readAll();
    const same = [...(byId.get(id) ?? [])].map((key) => known.get(key)!.e!).filter((e) => !e.a && total(e.r) >= text.length && total(e.r) <= most);
    const h = valueHash(text);
    return same.length > 0 && same.every((e) => e.h === h);
  };
  /**
   * Whether `m` was moved in the script (its going is told right before it, `gone`), a part of it was split off or a
   * neighbour joined to it: its text alone says too little.
   */
  const inParts = (m: Y.Map<unknown>): boolean => {
    const yt = m.get('text');
    const at = m._item?.id;
    if (!at || !(yt instanceof Y.Text)) return true;
    const id = str(m.get('id'));
    if (entriesOf(keyOf(at)).some((e) => e.a && e.n) || [...(byId.get(id) ?? [])].some((key) => key.endsWith(`|${at.client}|${at.clock - 1}`))) return true;
    const ids = idsOf(yt);
    return [...known.values()].some(({ e }) => !!e?.n && e.i !== id && e.n.some(([c, from, len]) => ids.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len)));
  };
  /** The text `m` was returned with when nobody has written into it (but what `other` has too); null = somebody has, or it is not known. */
  const asReturned = (m: Y.Map<unknown>, other: Y.Map<unknown>): string | null => {
    const [yt, to] = [m.get('text'), other.get('text')];
    if (!(yt instanceof Y.Text) || !(to instanceof Y.Text) || inParts(m) || inParts(other)) return null;
    return untouched(yt, to, copies().root);
  };
  /**
   * What was written into `copy` since it was put there as `start` goes into `kept`, where nobody has written. Marked as
   * anything put in from elsewhere: done by several devices at once, one of them stays. False = it can't be.
   */
  const takeOver = (copy: Y.Map<unknown>, kept: Y.Map<unknown>, start: string): boolean => {
    const [from, to] = [copy.get('text'), kept.get('text')];
    const w = copy._item && kept._item && from instanceof Y.Text && to instanceof Y.Text ? redo(from, to, start, copies().root) : null;
    if (w?.length) pd().set(`w:${keyOf(copy._item!.id)}|${doc.clientID}|${w[0][3]}`, JSON.stringify({ w, m: keyOf(kept._item!.id) }));
    marks = null;
    return !!w;
  };

  /**
   * An omitted scene restored by several people at once: each of them wrote its heading over „OMITTED“. The one of the
   * lowest client stays – the same one for everybody, so it is never left out by all of them (written over since by
   * somebody who saw it: that one, in its place); another text of the others
   * is told (`text` = the one of `s`, when it is of this device). One of which nothing is left was left out already: what
   * was typed there since stays, only what its writer had put into it before hearing of that goes with it. False = none
   * is there.
   */
  const oneHeading = (s: Shot, text: string): boolean => {
    const m = mapAt(s.m);
    const yt = m?.get('text');
    if (!m || !(yt instanceof Y.Text)) return false;
    const letters = (it: Y.Item) => !it.deleted && it.content instanceof Y.ContentString;
    const all = [...(byMap.get(s.m) ?? [])].filter((key) => known.get(key)!.e!.a === 2 && !known.get(key)!.e!.n).map((key) => ({ at: writerOf(key), e: known.get(key)!.e! }));
    /** Whose heading over „OMITTED“ the character is of (of one written over it: that one's); none = of no heading there. */
    const ranks = new Map<Entry, number>();
    const rankOf = (c: number, k: number): number => {
      const e = all.filter((x) => x.at[0] === c && x.at[1] < k).sort((x, y) => y.at[1] - x.at[1])[0]?.e;
      if (!e) return Infinity;
      if (!ranks.has(e)) {
        ranks.set(e, Infinity); // (one that speaks of itself)
        ranks.set(e, e.h === valueHash(OMITTED) ? c : Math.min(...e.r.map(([c2, k2]) => rankOf(c2, k2))));
      }
      return ranks.get(e)!;
    };
    /** Of each writer: the heading there, whether something of it is deleted; where its characters are (clocks). */
    const texts = new Map<number, { text: string; short: boolean; rank: number }>();
    const put = new Map<number, [from: number, to: number, rank: number]>();
    for (const c of new Set(all.map((x) => x.at[0]))) {
      const starts = all.filter((x) => x.at[0] === c && rankOf(c, x.at[1] + 1) < Infinity).map((x) => x.at[1]).sort((x, y) => x - y);
      if (!starts.length) continue;
      const since = starts[0];
      const own = itemsOf(yt).filter((it) => it.id.client === c && it.id.clock > since);
      const inOrder = [...own].sort((x, y) => x.id.clock - y.id.clock);
      // The heading itself: put there at once, each of its characters after the one before it – or another one over it.
      for (const k of starts) {
        const next = starts.find((x) => x > k) ?? Infinity;
        const run: Y.Item[] = [];
        for (const it of inOrder) {
          const last = run[run.length - 1];
          if (it.id.clock < k || it.id.clock > next) continue;
          if (last && (it.id.clock !== last.id.clock + last.length || it.origin?.client !== c || it.origin.clock !== it.id.clock - 1)) break;
          run.push(it);
        }
        if (!run.length) continue;
        const end = run[run.length - 1];
        put.set(c, [run[0].id.clock, end.id.clock + end.length, rankOf(c, k + 1)]);
        if (run.some(letters)) texts.set(c, { text: own.filter(letters).map((it) => (it.content as Y.ContentString).str).join(''), short: run.some((it) => it.deleted), rank: rankOf(c, k + 1) });
      }
    }
    const list = [...texts].sort(([c, x], [d, y]) => x.rank - y.rank || c - d);
    const there = each(idsOf(yt));
    // (Nothing left of the lowest one, which nobody here leaves out: written over bit by bit, what is there instead stays.)
    const gone = [...put].filter(([c, x]) => !texts.has(c) && x[2] < (list[0]?.[1].rank ?? Infinity)).sort(([, x], [, y]) => x[2] - y[2])[0]?.[0];
    const instead = gone !== undefined && there.some(([c]) => !texts.has(c));
    const stays = instead ? gone : list[0]?.[0];
    if (stays === undefined) return false;
    const rest = list.filter(([c]) => c !== stays);
    const own = s.run.some((p) => p.c === stays) ? [] : s.run.filter((p) => isOwn(p.c)).map((p) => p.c);
    const mine = own.find((c) => put.has(c)) ?? (instead ? undefined : own[0]);
    const inShot = (c: number, k: number) => mine !== undefined && s.run.some((p) => p.c === c && k >= p.k && k < p.k + p.s.length);
    const goes = there.filter(([c, k]) => rest.some(([x]) => x === c) || inShot(c, k));
    if (goes.length === there.length) return !!goes.length; // (never empty)
    if (goes.length) erase(goes);
    const kept = yt.toString();
    const others: { text: string; short: boolean }[] = rest.filter(([c]) => c !== mine).map(([, x]) => x);
    if (mine !== undefined) {
      const [from, to] = put.get(mine) ?? [0, 1];
      others.push({ text, short: Array.from({ length: to - from }, (_, i) => from + i).some((k) => !inShot(mine, k)) });
    }
    for (const { text: other, short } of others) {
      if (!other.trim() || kept === other || (!short && kept.includes(other))) continue;
      const [id, rec] = conflictRecord({ kind: 'value', place: { col: 'blocks', item: str(m.get('id')), field: 'text' }, kept, other }, new Date().toISOString());
      engine.addRecords(new Map([[id, rec]]));
    }
    return true;
  };

  // ---------------------------------------------------------------- alternates taken in at once (#619)

  /** The writer of an entry and its clock. */
  const writerOf = (key: string): [client: number, clock: number] => {
    const [, c, k] = key.split('|');
    return [Number(c), Number(k)];
  };
  /** The key of the switch that made the shared text `client:clock` of the paragraph's map `map`. */
  const switchBy = (map: string, y: string): string | null => {
    readAll();
    const [c, k] = y.split(':').map(Number);
    for (const key of byMap.get(map) ?? []) if (known.get(key)!.e!.s?.y === k && writerOf(key)[0] === c) return key;
    return null;
  };
  /** … of the text the paragraph shows. */
  const switchOn = (m: Y.Map<unknown>): string | null => {
    const it = m._map.get('text');
    return m._item && it && !it.deleted ? switchBy(keyOf(m._item.id), keyOf(it.id)) : null;
  };
  /** Whether whoever wrote `e` had the switch `key`. */
  const knew = (e: Entry, key: string) => (e.k[writerOf(key)[0]] ?? 0) > known.get(key)!.e!.s!.y;
  const switches = (map: string): string[] => {
    readAll();
    return [...(byMap.get(map) ?? [])].filter((key) => known.get(key)!.e!.s);
  };
  /** The shared text the switch `key` made. */
  const textBy = (key: string) => `${writerOf(key)[0]}:${known.get(key)!.e!.s!.y}`;
  /**
   * The switch of the text the paragraph `m` has when that is another version than the one shown here (`was`, of the type
   * `type`; `item` = its shared text): a collaborator took an alternate in, the next read shows it. Null = no such one.
   */
  const unseen = (m: Y.Map<unknown>, item: string | undefined, was: string, type: string): string | null => {
    const it = m._map.get('text');
    if (!m._item || !item || !it || it.deleted || keyOf(it.id) === item) return null;
    const key = switchOn(m);
    if (!key) return null;
    const { g, q, ty } = known.get(key)!.e!.s!;
    const mine = switchBy(keyOf(m._item.id), item);
    return (q === valueHash(was) && ty === type) || (mine && known.get(mine)!.e!.s!.g === g) ? null : key;
  };
  /** Switches of this device the user put away here before they were known to have lost: nothing to tell. */
  const left = new Set<string>();
  /** Another alternate was taken in instead of it, its text put away: nothing was lost. (Only that says so – a device may know of a switch that lost, never having seen its text.) */
  const isOver = (key: string) => switches(mapOf(key)).some((x) => known.get(x)!.e!.o === textBy(key));
  /** Kept until the next read: the switch `key` lost, `s` = its text. */
  const keepLost = (key: string, s: Shot | null) => {
    if (!s) return;
    if (!anc.keptAt(`sV${key}`)) anc.keepAt(`sV${key}`, s);
    if (!anc.keptAt(`s${s.m}|v${key}`)) anc.keepAt(`s${s.m}|v${key}`, s);
    marked = true;
  };
  const mapAt = (map: string): Y.Map<unknown> | null => {
    const [c, k] = map.split(':').map(Number);
    const it = itemAt(c, k);
    const m = it && !it.deleted && it.content instanceof Y.ContentType ? it.content.type : null;
    return m instanceof Y.Map ? (m as Y.Map<unknown>) : null;
  };
  /** The switch whose text the paragraph `map` had when it was moved or joined to another one. */
  const wentWith = (map: string): string | null => {
    for (const e of entriesOf(map)) {
      const key = !e.a && e.o ? switchBy(map, e.o) : null;
      if (key) return key;
    }
    return null;
  };
  /** The switch shown instead of `key` (itself: it did not lose); null = none (its paragraph is gone, its text is no alternate). */
  const shownBy = (key: string, to?: string): string | null => {
    const m = mapAt(to ?? mapOf(key));
    return m ? switchOn(m) : wentWith(to ?? mapOf(key));
  };
  /** The switch the lost one `key` lost to. */
  const winner = (key: string, to?: string): string | null => {
    const w = shownBy(key, to);
    return w === key ? null : w;
  };
  /** A lost switch as if its text had been thrown away by someone who had only the switch itself. */
  const asThrown = (key: string, to?: string): Entry => {
    const { s, ...e } = known.get(key)!.e!;
    const w = winner(key, to);
    const n = w ? known.get(w)!.e!.s! : null;
    return { i: e.i, d: e.d, v: e.v, r: s!.t, h: s!.q, k: { ...e.k, [writerOf(key)[0]]: s!.x }, a: 1, ...(n && n.g === s!.g && n.t.length && total(n.t) === total(s!.t) ? { n: n.t } : {}) };
  };
  /**
   * The switches that lost (inside the engine's transaction): the version of each is an alternate again, always as one
   * of its own – nothing is taken away here, a version there twice is shown once (the engine's read).
   */
  const settleLost = (): boolean => {
    let wrote = false;
    for (const [row, v] of anc.kept('sV')) {
      const key = row.slice(2);
      const s = v as Shot;
      const e = known.get(key)?.e;
      const m = mapAt(s.to ?? s.m);
      anc.dropAt(row);
      const words = s.run.map((p) => p.s).join('');
      if (!e?.s) {
        // (What it was is not known any more, very many of them later: its text is told.)
        const there = [...engine.blocks.toArray().map((x) => String((x as Y.Map<unknown>).get('text') ?? '')), ...[...doc.getMap<string>('alt').values()].map((x) => str(obj(x)?.text))];
        if (words.trim() && !there.includes(words)) {
          engine.addRecords(new Map(tell(s.id, s.type, s.scene, 'text', words, key)));
          wrote = true;
        }
        continue;
      }
      // (Shown after all, or written over by someone who had it.)
      if (shownBy(key, s.to) === key || isOver(key)) continue;
      const wk = winner(key, s.to);
      const w = wk ? known.get(wk)!.e!.s! : null;
      const yt = m?.get('text');
      const shown = w ? w.g : m && yt instanceof Y.Text ? versionHash(str(m.get('type')), yt.toString(), spansRecord(readSpans(yt), yt.length)) : '';
      if (e.s.g !== shown && !pd().has(BACK + key)) {
        // Its version, with what was typed into it. (A footnote of the text put away before it goes with that one, #631.)
        const fn = notStanding((s.fn ?? []).filter((n) => !n.lone));
        const put = new Map([[-1, s.run.map((p) => ({ c: p.c, k: p.k, s: p.s, a: Object.fromEntries(Object.entries(p.f ?? {}).map(([x, [value]]) => [x, value])) }))]]);
        const c = compose('', [], { put, cut: [], same: new Map(), done: new Set(), fmt: new Map() }, fn);
        const fm = spansRecord(c.spans, c.text.length);
        const id = restoredId(key);
        if (c.text.length > ALT_TEXT_MAX) engine.addRecords(new Map(tell(s.id, e.s.ty, s.scene, 'text', c.text, key)));
        else if (c.text.trim()) doc.getMap<string>('alt').set(id, stableStringify({ id, b: s.id, type: e.s.ty, text: c.text, at: e.s.at, o: e.s.o, ...(e.s.src ? { src: e.s.src } : {}), ...(fm ? { fm } : {}) }));
        leave(fn);
        putNotes(`alt/${id}`, fn);
        pd().set(BACK + key, '1');
        wrote = true;
      }
      if (e.s.g === shown && !pd().has(BACK + key)) {
        pd().set(BACK + key, '1'); // (it is in the script)
        wrote = true;
      }
      // (Only while it is there: whoever saw it may have thrown it away since.)
      const alts = doc.getMap<string>('alt');
      const there = alts.has(restoredId(key)) || [...alts.values()].some((raw) => isVersion(obj(raw), s.id, e.s!.g));
      if (e.s.g !== shown && there && words.trim() && isMine(writerOf(key)[0]) && !left.has(key)) said.set(s.id, engine.blocks.toArray().some((x) => str((x as Y.Map<unknown>).get('id')) === s.id) ? 'switch' : 'gone');
      // The type written with the alternate that lost.
      const z = m?._map.get('type');
      if (m && w && z && !z.deleted && str(lastOf(z)) !== w.ty && isSwitchType(m, verOf(z))) {
        m.set('type', w.ty);
        wrote = true;
      }
    }
    return wrote;
  };
  /** The alternates of the paragraph `id` that switches put away or gave back – not saved by the user, nor edited into another. */
  const putIds = (id: string): Map<string, PutFrom[]> => {
    readAll();
    return idsPut([...(byId.get(id) ?? [])].flatMap((key) => {
      const e = known.get(key)!.e!;
      return e.s ? [[key, e.s.p, e.o, e.h, e.s.c === 1] as const] : [];
    }));
  };
  /** Before words are written into the alternate `alt` (`raw`): the version the user had saved stays as one of its own. */
  const keepSaved = (id: string, alt: string, raw: string) => {
    const a = obj(raw);
    const h = valueHash(wellFormed(str(a?.text)));
    // (The paragraph may have moved on since: the entry that put those very words away.)
    // (Or another device, of the very text: only that one had it saved.)
    const list = [...(byId.get(id) ?? [])].filter((key) => known.get(key)!.e!.s);
    const texts = new Set(list.filter((key) => known.get(key)!.e!.s!.p === alt).map((key) => known.get(key)!.e!.o));
    const from = list.filter((key) => known.get(key)!.e!.s!.c && texts.has(known.get(key)!.e!.o) && known.get(key)!.e!.h === h).sort()[0];
    if (!from) return;
    const of = known.get(from)!.e!.o ?? alt;
    const mark = `${BACK}${mapOf(from)}|c|${of}`;
    if (pd().has(mark)) return;
    const own = conflictId(['saved', id, of]).replace(/^mc/, 'as');
    doc.getMap<string>('alt').set(own, stableStringify({ ...a, id: own }));
    pd().set(mark, '1');
  };
  /** Whether the alternate `a` is that version of the paragraph `id` (`g` = `versionHash`). */
  const isVersion = (a: Record<string, unknown> | null, id: string, g: string) => a?.b === id && versionHash(str(a.type), str(a.text), a.fm) === g;
  /**
   * Alternates taken in where the paragraph had been moved, joined or deleted before – that text never came here, the one
   * who took it in may not be back for long: the alternate is there again. `seen` = the entries as read last.
   */
  const giveBack = (seen: ReadonlyMap<string, string>): boolean => {
    const alts = doc.getMap<string>('alt');
    const gone = [...seen].filter(([k]) => k.startsWith('alt/') && !alts.has(k.slice(4))).map(([, raw]) => obj(raw));
    readAll();
    let wrote = false;
    for (const map of withSwitch) {
      if (mapAt(map)) continue;
      for (const key of switches(map)) {
        const e = known.get(key)!.e!;
        const s = e.s!;
        if (pd().has(BACK + key) || isOver(key) || wentWith(map) === key) continue;
        // (In the script where the paragraph is now, or taken in by another one too and given back already: thrown away
        // later, it never comes for this one.)
        const put = putIds(e.i);
        const now = engine.blocks.toArray().find((x) => str((x as Y.Map<unknown>).get('id')) === e.i) as Y.Map<unknown> | undefined;
        const yt = now?.get('text');
        const here = now && yt instanceof Y.Text ? versionHash(str(now.get('type')), yt.toString(), spansRecord(readSpans(yt), yt.length)) : '';
        const taken = [...(byId.get(e.i) ?? [])].some((x) => x !== key && known.get(x)!.e!.s?.g === s.g && shownBy(x) === x && mapAt(mapOf(x)));
        if (taken || here === s.g || [...alts.entries()].some(([x, raw]) => put.has(x) && isVersion(obj(raw), e.i, s.g))) {
          pd().set(BACK + key, '1');
          wrote = true;
          continue;
        }
        const a = gone.find((x) => x?.b === e.i && str(x.type) === s.ty && valueHash(wellFormed(str(x.text))) === s.q);
        if (!a) continue;
        const id = restoredId(key);
        alts.set(id, stableStringify({ ...a, id }));
        pd().set(BACK + key, '1');
        wrote = true;
      }
    }
    // Taken in again meanwhile by who did not know the new text of its footnote, written there (#631): the footnote in the
    // script has it, the alternate is that very version – never both.
    const byPara = new Map<string, [string, Record<string, unknown>][]>();
    for (const [x, raw] of withSwitch.size ? alts.entries() : []) {
      const a = str(raw).includes('"footnote"') ? obj(raw) : null;
      if (a) byPara.set(str(a.b), [...(byPara.get(str(a.b)) ?? []), [x, a]]);
    }
    for (const map of byPara.size ? withSwitch : []) {
      const m = mapAt(map);
      const key = m && m.parent === engine.blocks ? switchOn(m) : null;
      const yt = m?.get('text');
      if (!m || !key || !(yt instanceof Y.Text)) continue;
      const { q, ty, g } = known.get(key)!.e!.s!;
      const id = str(m.get('id'));
      let here: string | undefined;
      for (const [x, a] of byPara.get(id) ?? []) {
        const put = str(a.type) === ty && valueHash(wellFormed(str(a.text))) === q && !isVersion(a, id, g) ? putIds(id).get(x) : undefined;
        if (!put || put.some((f) => f.c)) continue;
        here ??= versionHash(str(m.get('type')), yt.toString(), spansRecord(readSpans(yt), yt.length));
        if (!isVersion(a, id, here)) continue;
        alts.delete(x);
        wrote = true;
      }
    }
    return wrote;
  };
  /**
   * Of the paragraphs whose text is an alternate taken in: whether an alternate is that very version, put away by
   * someone else's switch at the same time (none beside the script; one the user saved is).
   */
  const shownAs = (): Map<string, (id: string, a: Record<string, unknown>) => boolean> => {
    readAll();
    const out = new Map<string, (id: string, a: Record<string, unknown>) => boolean>();
    for (const map of withSwitch) {
      const m = mapAt(map);
      const key = m && m.parent === engine.blocks ? switchOn(m) : null;
      if (!m || !key) continue;
      const id = str(m.get('id'));
      let put: ReadonlyMap<string, PutFrom[]> | undefined;
      const { g } = known.get(key)!.e!.s!;
      out.set(id, (x, a) => versionHash(str(a.type), str(a.text), a.fm) === g && (put ??= putIds(id)).has(x));
    }
    return out;
  };
  /**
   * Written here (`was` -> `text`) into a paragraph where a collaborator took in an alternate meanwhile, not shown here
   * yet (`unseen`): the words belong to the version it put away – else into the conflict list, never into the other one.
   */
  const typedAway = (m: Y.Map<unknown>, id: string, was: string, text: string, spans: readonly Span[] | undefined, type: string, scene: string, seen: ReadonlyMap<string, string>) => {
    const alts = doc.getMap<string>('alt');
    const find = () => {
      const put = putIds(id);
      return [...alts.entries()].find(([x, raw]) => {
        const a = obj(raw);
        return a?.b === id && put.has(x) && wellFormed(str(a.text)) === was;
      });
    };
    let at = find();
    // (What was typed before it came belongs there too, that is seen to first.)
    if (!at && shots().length) {
      marked = true;
      settle();
      at = find();
    }
    if (!at || text.length > ALT_TEXT_MAX) {
      // (Its footnotes written here have no text to stand at either, #631.)
      const mine = (spans ?? []).flatMap((x) => (x.n?.text && seen.get(x.n.id) !== x.n.text ? [x.n] : []));
      if (mine.length) droppedNotes(id, mine);
      const there = keyOf(m._map.get('text')!.id);
      if (text.length > CONFLICT_LIMITS.value) engine.addRecords(new Map(tell(id, type, scene, 'text', text, there)));
      else if (text.trim()) {
        // (Typed on before the next read: the one record has all of it.)
        const [, rec] = conflictRecord({ kind: 'value', place: { col: 'blocks', item: id, field: 'text' }, kept: String(m.get('text') ?? ''), other: text }, new Date().toISOString());
        doc.getMap<string>('conflicts').set(conflictId(['typed', there, String(doc.clientID)]), rec);
      }
      return;
    }
    const { fm: had, ...rest } = obj(at[1])!;
    // (A collaborator's footnote or its new text there, not read here yet, stays; its word deleted here: told, #631.)
    const later = cleanSpans(had, was.length).filter((x) => x.k === 'footnote' && x.n?.text && seen.get(x.n.id) !== x.n.text);
    // (Its text written here too: this one, the other one told.)
    const own = new Set((spans ?? []).flatMap((x) => (x.n && seen.has(x.n.id) && seen.get(x.n.id) !== x.n.text ? [x.n.id] : [])));
    const stays = later.filter((x) => !own.has(x.n!.id));
    const ids = noteIds([stays]);
    const fm = spansRecord(spans ? [...spans.filter((x) => !x.n || !ids.has(x.n.id)), ...shiftMany(stays, was, text)] : shiftMany(cleanSpans(had, was.length), was, text), text.length);
    const kept = noteIds([fm ?? []]);
    const unread = later.flatMap((x) => (kept.has(x.n!.id) && !own.has(x.n!.id) ? [] : [x.n!]));
    if (unread.length) droppedNotes(id, unread);
    keepSaved(id, at[0], at[1]);
    alts.set(at[0], stableStringify({ ...rest, text, ...(fm ? { fm } : {}) }));
    if (!said.has(id)) said.set(id, 'text');
  };
  /** Those that stand nowhere in the script (a collaborator who was shown one elsewhere may have given it a place there, #631). */
  const notStanding = (list: readonly NoteAt[]): NoteAt[] => {
    if (!list.length) return [];
    const stand = new Set(notesAt(doc, (c) => !!alive(...c)).map((n) => n.key));
    return list.filter((n) => !stand.has(n.key));
  };
  /**
   * Whether a footnote that stands nowhere went into another alternate or stash paragraph already, put there by someone
   * who was shown it at another text (`but`: the one it is to go into).
   */
  /** (Put away by a switch: a copy the user saved is theirs to throw away, it says nothing about the footnote.) */
  const isAway = (col: string, id: string, x: Record<string, unknown>): boolean => col !== 'alt' || !!putIds(str(x.b)).get(id)?.every((f) => !f.c);
  const isHeld = (n: NoteAt, but = ''): boolean => {
    const now = placedNotes(doc).has(n.key.split('~')[0]) ? null : noteNow(doc, n.key, n.text);
    return !!now?.text && ['alt', 'sblk'].some((col) => [...doc.getMap<string>(col).entries()].some(([id, raw]) => {
      const x = `${col}/${id}` !== but && str(raw).includes(JSON.stringify(now.id)) ? obj(raw) : null;
      return !!x && isAway(col, id, x) && cleanSpans(x.fm, str(x.text).length).some((m) => m.n?.id === now.id && m.n.text === now.text);
    }));
  };
  /**
   * The footnotes put into an alternate or a stash paragraph here (`n<collection>/<id>|<footnote>`): one a collaborator
   * gave a place in the script at the same time stands there, and goes from here (#631).
   */
  const PUT = 'n';
  const putNotes = (at: string, list: readonly NoteAt[]) => {
    for (const n of list) anc.keepAt(`${PUT}${at}|${n.key.split('~')[0]}`, 1);
    for (const [k] of anc.kept(PUT).slice(0, -200)) anc.dropAt(k);
  };
  const takeBack = (): boolean => {
    let wrote = false;
    const rows = anc.kept(PUT);
    if (!rows.length) return false;
    const stand = new Map(notesAt(doc, (c) => !!alive(...c)).map((n) => [n.key.split('~')[0], noteNow(doc, n.key, n.text)?.text]));
    for (const [k] of rows) {
      const [at, id] = [k.slice(PUT.length, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)];
      const [col, item] = [at.slice(0, at.indexOf('/')), at.slice(at.indexOf('/') + 1)];
      const map = doc.getMap<string>(col);
      const x = obj(map.get(item));
      const fm = cleanSpans(x?.fm, str(x?.text).length);
      const n = fm.find((m) => m.n?.id === id);
      if (!x || !n) anc.dropAt(k);
      if (!x || !n || stand.get(id) !== n.n!.text) continue;
      const { fm: _f, ...rest } = x;
      const left = fm.filter((m) => m !== n);
      map.set(item, stableStringify({ ...rest, ...(left.length ? { fm: left } : {}) }));
      anc.dropAt(k);
      wrote = true;
    }
    return wrote;
  };
  /** The footnotes are in an alternate now – unless they stand in the script too. */
  const leave = (list: readonly NoteAt[]) => {
    if (!list.length) return;
    for (const n of notStanding(list)) leaveNote(doc, n.key.split('~')[0]);
  };
  /** Whether this version of a paragraph's type was written with an alternate taken in. */
  const isSwitchType = (m: Y.Map<unknown>, version: string): boolean => {
    if (!m._item) return false;
    const [c, k] = version.split(':').map(Number);
    return switches(keyOf(m._item.id)).some((x) => known.get(x)!.e!.s!.z === k && writerOf(x)[0] === c);
  };
  /** Of the switches one after another up to `key` the one that put away the shared text `y`; null = none did. */
  const putAway = (key: string, y: string | undefined): Entry | null => {
    for (let at: string | null = key, n = 0; at && y && n < 200; n++) {
      const e: Entry = known.get(at)!.e!;
      if (e.o === y) return e;
      at = e.o ? switchBy(mapOf(at), e.o) : null;
    }
    return null;
  };
  /**
   * The text `x` put away, moved meanwhile by the one who wrote `e` (to `to`): what was written into it – before the move,
   * not seen here, or after it – belongs to the alternate it became. Writes it there; `by` = for one of its own.
   */
  const putWords = (id: string, x: Entry, e: Entry, map: string, to: Y.Map<unknown>): ((by: string) => void) => {
    const there = shoot(to, null);
    const yt = to.get('text');
    if (!there || !(yt instanceof Y.Text)) return () => undefined;
    const back = (c: number, k: number): [number, number] => {
      const p = e.n ? placeIn(e.n, c, k) : -1;
      return p < 0 ? [c, k] : idAt(e.r, p)!;
    };
    const run: Piece[] = [];
    const has = new Set<string>();
    for (const p of there.run) {
      for (let j = 0; j < p.s.length; j++) {
        const [c, k] = back(p.c, p.k + j);
        const last = run[run.length - 1];
        has.add(`${c}:${k}`);
        if (last && j > 0 && last.c === c && last.k + last.s.length === k) last.s += p.s[j];
        else run.push({ ...p, c, k, s: p.s[j] });
      }
    }
    const cut: Ids = [];
    for (const [c, k] of each(x.r)) if (!unread(e, c, k) && !has.has(`${c}:${k}`)) addId(cut, c, k, 1);
    const { x: _x, fn, ...rest } = there;
    const s: Shot = { ...rest, m: map, run, ...(cut.length ? { x: cut } : {}), ...(fn ? { fn: fn.map((n) => ({ ...n, c: back(...n.c), ...(n.p ? { p: back(...n.p) } : {}) })) } : {}) };
    const m = mergeOf(s, x);
    // (One of another text – of the alternate taken in here, by the one who also moves it now – is none of its own, #631.)
    const notes = newNotes(s, x).filter((n) => !n.lone);
    const [text, type, all] = [yt.toString(), str(to.get('type')) || 'action', readSpans(yt)];
    return (by) => {
      const alts = doc.getMap<string>('alt');
      const p = x.s?.p;
      const holds = (raw: string | undefined) => raw !== undefined && valueHash(wellFormed(str(obj(raw)?.text))) === x.h;
      // (Thrown away or written anew by a collaborator who had that version in the script: from there it goes among the alternates now.)
      // (Never read here, put away by another one: whoever threw it away may have had it in the script.)
      // (Of all those the version was put away as: switched there and back, or by another one at once too.)
      const thrown = [...(byId.get(id) ?? [])].some((k) => {
        const e = known.get(k)!.e!;
        return !!e.s?.p && e.h === x.h && !holds(alts.get(e.s.p)) && (holds(engine.sawAlt(e.s.p)) || (!engine.knewAlt(e.s.p) && !isMine(writerOf(k)[0])));
      });
      if (!thrown && !m.put.size && !m.cut.length && !m.fmt.size && !notes.length) return;
      const a = p ? obj(alts.get(p)) : null;
      const was = wellFormed(str(a?.text));
      if (p && a?.b === id && valueHash(was) === x.h && was.length === total(x.r)) {
        const c = compose(was, cleanSpans(a.fm, was.length), m, notes, x.r, (n) => around(s, x, n));
        const { fm: _f, ...rest } = a;
        const fm = spansRecord(c.spans, c.text.length);
        const v = stableStringify({ ...rest, text: c.text, ...(fm ? { fm } : {}) });
        if (c.text.length <= ALT_TEXT_MAX) {
          if (v !== alts.get(p)) {
            keepSaved(id, p, alts.get(p)!);
            alts.set(p, v);
          }
          return;
        }
      }
      if (!thrown && !m.put.size && !notes.length) return;
      // (That alternate was taken in again since, or edited: one of its own.)
      const fm = spansRecord(all, text.length);
      const own = metId(by);
      if (text.length > ALT_TEXT_MAX) engine.addRecords(new Map(tell(id, type, there.scene, 'text', text, by)));
      else if (text.trim()) alts.set(own, stableStringify({ id: own, b: id, type, text, at: Date.now(), o: x.s?.o ?? 0, ...(fm ? { fm } : {}) }));
    };
  };
  /** An alternate taken in here (`x` put away the text that was moved), its paragraph moved by one who had not seen that (`by`): taken in there. Gives the key of that switch. */
  const replay = (key: string, s: Shot, to: Y.Map<unknown>, x: Entry, by: Entry): string | null => {
    const yt = to.get('text');
    if (!(yt instanceof Y.Text)) return null;
    const words = putWords(s.id, x, by, mapOf(key), to);
    const spans = readSpans(yt);
    const since = Y.getState(doc.store, doc.clientID);
    const g = gone(to, s.id, 1);
    const lone = new Set((noteIndex(doc).get(yt) ?? []).flatMap((n) => (n.orphan ? [n.n.id] : [])));
    for (const n of spans) if (n.n && !lone.has(n.n.id)) leaveNote(doc, n.n.id);
    const now = new Y.Text();
    to.set('text', now);
    let at = 0;
    const ids = new Map<string, [number, number]>();
    for (const p of s.run) {
      now.insert(at, p.s, Object.fromEntries(Object.entries(p.f ?? {}).map(([k, [value]]) => [k, value])));
      at += p.s.length;
    }
    const there = idsOf(now);
    let i = 0;
    for (const p of s.run) for (let j = 0; j < p.s.length; j++, i++) ids.set(`${p.c}:${p.k + j}`, idAt(there, i)!);
    for (const n of s.fn ?? []) {
      const c = ids.get((n.p ?? n.c).join(':'));
      if (c) carryNote(doc, n.key, n.c, now, c, n.text);
    }
    const w = known.get(key)!.e!.s!;
    const same = valueHash(now.toString()) === w.q;
    took(g, to, { type: w.ty as Alt['type'], text: now.toString(), at: w.at, o: w.o, ...(w.src ? { src: w.src } : {}), fm: spansRecord(readSpans(now), now.length) }, x.s!.p, since, x.s!.c === 1);
    const mine = g && known.get(g.key)?.e;
    if (g && same && mine?.s) put(g.key, { ...mine, s: { ...mine.s, g: w.g } });
    words(g?.key ?? key);
    // (It stands here now: that alternate, given back by a device that had not heard of this, is no more needed – unless edited.)
    const alts = doc.getMap<string>('alt');
    for (const x of byId.get(s.id) ?? []) {
      const id = restoredId(x);
      if (known.get(x)!.e!.s?.g === w.g && isVersion(obj(alts.get(id)), s.id, w.g)) alts.delete(id);
    }
    pd().set(BACK + key, '1');
    return g?.key ?? key;
  };

  // ---------------------------------------------------------------- where a character is now

  const itemAt = (client: number, clock: number): Y.Item | null => {
    try {
      const x: Y.AbstractStruct = Y.getItem(doc.store, Y.createID(client, clock));
      return x instanceof Y.Item ? x : null;
    } catch {
      return null;
    }
  };
  /** The character itself ('' = not known any more). */
  const charAt = (client: number, clock: number): string => {
    const it = itemAt(client, clock);
    return it && it.content instanceof Y.ContentString ? it.content.str[clock - it.id.clock] ?? '' : '';
  };
  /** The paragraph's map a shared text is the text of. */
  const paraOf = (yt: unknown): Y.Map<unknown> | null => {
    const m = yt instanceof Y.Text && yt._item?.parentSub === 'text' ? yt._item.parent : null;
    return m instanceof Y.Map && m.parent === engine.blocks ? (m as Y.Map<unknown>) : null;
  };
  /** The text of the paragraph whose map is at `client:clock`. */
  const textOf = (client: number, clock: number): string => {
    const c = itemAt(client, clock)?.content;
    const m = c instanceof Y.ContentType ? c.type : null;
    return m instanceof Y.Map ? String((m as Y.Map<unknown>).get('text') ?? '') : '';
  };
  /** The shared text a character is in now, followed through the moves of its paragraph; null = nowhere. */
  const spot = (client: number, clock: number): { yt: Y.Text; c: number; k: number } | null => {
    for (let n = 0; n < 100; n++) {
      const it = itemAt(client, clock);
      const m = paraOf(it?.parent);
      if (it && !m && it.parent instanceof Y.AbstractType && !it.deleted) return null; // (no text of the script)
      // (A character deleted alone keeps its place; one thrown away with the whole text went with it.)
      if (it && m && !it.deleted && !m._item!.deleted) return { yt: it.parent as Y.Text, c: client, k: clock };
      const went = m ? entriesOf(keyOf(m._item!.id)).filter((e) => placeIn(e.r, client, clock) >= 0) : goneWith(client, clock);
      // (A split leaves a part where it was. Taken to several places at once: to one where it still is.)
      const ranked = m ? placesOf(splitsOf(keyOf(m._item!.id)), `${client}:${clock}`) : [];
      const on = ranked.length ? ranked : went.flatMap((e) => (e.n ? [idAt(e.n, placeIn(e.r, client, clock))!] : [])).filter(([c, k]) => c !== client || k !== clock);
      if (!on.length) return !it || !m || went.length || m._item!.deleted ? null : { yt: it.parent as Y.Text, c: client, k: clock };
      const stays = (x: Y.Item | null) => !!x && !x.deleted && !paraOf(x.parent)?._item?.deleted;
      [client, clock] = on.find(([c, k]) => stays(itemAt(c, k))) ?? on[0];
    }
    return null;
  };

  // ---------------------------------------------------------------- the device that has more

  /** (`sP…` = kept only until what the document waits for comes.) */
  const shots = (): [string, Shot][] => (anc.kept('s') as [string, Shot][]).filter(([key]) => !key.startsWith('sP') && !key.startsWith('sV'));
  const ownOf = (id: string) => anc.keptAt(`t${id}`) as Own | undefined;
  const unread = (e: Entry | undefined, c: number, k: number) => !e || k >= (e.k[c] ?? 0);

  /** What the versions of a value were made from, and the ones nobody merged with the one shown (`Had`). */
  const madeOf = (m: Y.Map<unknown>, key: Key, id: string, shown: Y.Item, had: (it: Y.Item) => boolean): Pick<Had, 'by' | 'h'> => {
    const by: NonNullable<Had['by']> = [];
    const tops: string[] = [];
    // (Whoever wrote over a version saw it, whether the new one holds it or not.)
    const over = new Set<string>();
    let n = 0;
    for (let y: Y.Item | null = m._map.get(key) ?? null; y; y = y.left) {
      const { client, clock } = y.id;
      const to = clock + y.length - 1;
      if ((n += y.length) > VERSIONS) break; // (older ones: as if not known)
      // (One of versions not here before `had` says takes nobody's place: what it went over was still waiting.)
      const counts = had(y);
      if (counts && y.origin) over.add(keyOf(y.origin));
      for (let k = clock, from = clock; k <= to; k++) {
        const made = links.from(`${client}:${k}`);
        if (!made) break;
        if (counts) for (const x of made) over.add(x);
        if (k > clock && made.length === 1 && made[0] === `${client}:${k - 1}`) by[by.length - 1][2] = k;
        else by.push([client, (from = k), from, made]);
      }
      if (counts && y !== shown) tops.push(`${client}:${to}`);
    }
    // (Merged by two devices at once: one of the two same merges stays aside, nothing in it is missing in the other.)
    const v: Had = { now: '', ch: [], by };
    let held: Set<string> | null | undefined;
    const isAside = (x: string) => links.onlyMerge(x) && !!(held ??= heldBy(v, verOf(shown))) && isOnlyMerge(v, x, (y) => held!.has(y));
    const h = tops.filter((x) => !over.has(x) && !links.isCleared(id, key, x) && !(key === 'type' && isSwitchType(m, x)) && !isAside(x));
    return { by, ...(h.length ? { h } : {}) };
  };
  /** What the version `id` was made from; null = not known. */
  const madeFrom = (v: Had, id: string): string[] | null => {
    const [c, k] = id.split(':').map(Number);
    const x = v.by?.find((y) => y[0] === c && k >= y[1] && k <= y[2]);
    return !x ? null : k > x[1] ? [`${c}:${k - 1}`] : x[3];
  };
  /** Everything the version `id` holds, itself too, the nearest first; `stop` = not beyond these. Null = not known. */
  const heldBy = (v: Had, id: string, stop?: (id: string) => boolean): Set<string> | null => {
    const out = new Set([id]);
    for (const x of out) {
      if (out.size > VERSIONS) return null;
      if (stop?.(x)) continue;
      const made = madeFrom(v, x);
      if (!made) return null;
      for (const y of made) out.add(y);
    }
    return out;
  };
  /** Whether the version `id` is only a merge of ones `knows` says yes to. */
  const isOnlyMerge = (v: Had, id: string, knows: (id: string) => boolean): boolean => {
    const line = links.onlyMerge(id) ? heldBy(v, id, knows) : null;
    return !!line && [...line].every((x) => knows(x) || links.onlyMerge(x));
  };
  const valueAt = (v: Had, id: string): string | null => {
    const [c, k] = id.split(':').map(Number);
    const x = v.ch.find((y) => y[0] === c && k === y[2]);
    if (x && x[3] !== null) return x[3];
    const kept = anc.get(id);
    return kept === undefined ? null : str(kept);
  };

  /** The paragraph `m` as it was before `tr` (null: as it is); `brought` = with this text of it, which came only now and lost. */
  const shoot = (m: Y.Map<unknown>, tr: Y.Transaction | null, brought?: Y.Item): Shot | null => {
    const had = (it: Y.Item) => !tr || it.id.clock < (tr.beforeState.get(it.id.client) ?? 0);
    const visible = (it: Y.Item) => had(it) && (!it.deleted || (!!tr && Y.isDeleted(tr.deleteSet, it.id)));
    const inText = (it: Y.Item) => (brought ? !it.deleted || Y.isDeleted(tr!.deleteSet, it.id) : visible(it));
    const shown = (map: Y.Map<unknown>, key: string): Y.Item | null => {
      for (let it: Y.Item | null = map._map.get(key) ?? null; it; it = it.left) if (visible(it)) return it;
      return null;
    };
    const textItem = brought ?? shown(m, 'text');
    const yt = lastOf(textItem);
    const id = str(lastOf(shown(m, 'id')));
    if (!m._item || !id || !(yt instanceof Y.Text)) return null;
    const run: Piece[] = [];
    const active: NonNullable<Piece['f']> = {};
    const old: NoteAt[] = [];
    for (const it of itemsOf(yt)) {
      if (!inText(it)) continue;
      if (it.content instanceof Y.ContentFormat) {
        const { key, value } = it.content as unknown as { key: string; value: unknown };
        if (key === FN_ATTR) {
          // (Its records say where it is; one of a document from before them has its text here.)
          const v = value as { id?: unknown; text?: unknown } | null;
          if (v && typeof v.id === 'string' && typeof v.text === 'string') old.push({ key: v.id, c: [0, -1], text: v.text, by: [it.id.client, it.id.clock] });
          continue;
        }
        if (value === null) delete active[key];
        else active[key] = [value, it.id.client, it.id.clock];
      } else if (it.content instanceof Y.ContentString) {
        for (const n of old) if (n.c[1] < 0) n.c = [it.id.client, it.id.clock];
        run.push({ c: it.id.client, k: it.id.clock, s: it.content.str, ...(Object.keys(active).length ? { f: { ...active } } : {}) });
      }
    }
    const x: Ids = [];
    for (const it of itemsOf(yt)) if (brought ? it.content instanceof Y.ContentDeleted : had(it) && !visible(it)) addId(x, it.id.client, it.id.clock, it.length);
    // (The texts alternates were taken in for: their characters went with them.)
    const map = keyOf(m._item.id);
    for (const key of brought ? [] : switches(map)) if (!tr || clockOf(key) < (tr.beforeState.get(writerOf(key)[0]) ?? 0)) for (const [c, k, len] of known.get(key)!.e!.r) addId(x, c, k, len);
    const here = (c: number, k: number) => run.some((p) => p.c === c && k >= p.k && k < p.k + p.s.length);
    // (A footnote whose character somebody deleted not knowing it is shown at the nearest one: it goes with this text too, #631.)
    const stray = brought ? () => false : strayIn(doc, yt, id, visible);
    const fn = notesAt(doc, (c, block) => here(...c) || stray(c, block), brought ? undefined : visible);
    const chars = fn.every((n) => here(...n.c)) ? [] : run.flatMap((p) => [...p.s.split('').keys()].map((i) => ({ at: [p.c, p.k + i] as [number, number], blank: /[\s\ud800-\udbff]/.test(p.s[i]) })));
    for (const n of fn) {
      if (here(...n.c) || !chars.length) continue;
      // (Gone with the text the paragraph had before: the place it was at.)
      let to = n.at ?? 0;
      let len = 0;
      n.lone = true;
      for (const it of itemsOf(yt)) {
        if (it.id.client === n.c[0] && n.c[1] >= it.id.clock && n.c[1] < it.id.clock + it.length) {
          to = len - 1;
          delete n.lone;
          break;
        }
        if (inText(it) && it.content instanceof Y.ContentString) len += it.length;
      }
      // (As it is shown, `notesIn`: never after a space when there is a letter.)
      to = Math.min(Math.max(to, 0), chars.length - 1);
      let i = to;
      while (i >= 0 && chars[i].blank) i--;
      while ((i < 0 || chars[i]?.blank) && i < chars.length) i = Math.max(i, to) + 1;
      n.p = (chars[i] ?? chars[to]).at;
    }
    for (const n of old) if (n.c[1] >= 0 && !fn.some((x) => x.key === n.key)) fn.push(n);
    const v: Shot['v'] = {};
    for (const key of KEYS) {
      const it = shown(m, key);
      const ch: Version[] = [];
      for (let y: Y.Item | null = it ?? m._map.get(key) ?? null; y && ch.length < 200; y = y.left) {
        if (!had(y)) continue;
        const value = lastOf(y) ?? anc.get(verOf(y));
        ch.push([y.id.client, y.id.clock, y.id.clock + y.length - 1, value === undefined ? null : str(value)]);
      }
      // (Each one says which it was written over: a collaborator's one written at the same time is none of those.)
      // (Up to which one, too: later versions of the same writer may have been joined to it since.)
      const over = new Map<string, number>();
      for (let y = it, to = y ? y.id.clock + y.length - 1 : 0; y && over.size < 200; ) {
        over.set(`${y.id.client}:${y.id.clock}`, to);
        const o: Y.ID | null = y.origin;
        [y, to] = [o && itemAt(o.client, o.clock), o?.clock ?? 0];
      }
      const apart = it ? ch.flatMap(([c, k, to], i) => ((over.get(`${c}:${k}`) ?? -1) >= to ? [] : [i])) : [];
      if (ch.length) v[key] = it ? { now: str(lastOf(it)), ch, ...(apart.length ? { apart } : {}), ...(MERGED.has(key) ? madeOf(m, key, id, it, had) : {}) } : { now: '', del: true, ch, ...(MERGED.has(key) && m._map.get(key) ? madeOf(m, key, id, m._map.get(key)!, had) : {}) };
    }
    let scene = '';
    for (let it: Y.Item | null = m._item.left; it && !scene; it = it.left) {
      const x = visible(it) && it.content instanceof Y.ContentType ? it.content.type : null;
      if (!(x instanceof Y.Map) || lastOf(shown(x as Y.Map<unknown>, 'type')) !== 'scene') continue;
      const t = lastOf(shown(x as Y.Map<unknown>, 'text'));
      if (t instanceof Y.Text) scene = clipText(itemsOf(t).filter((y) => visible(y) && y.content instanceof Y.ContentString).map((y) => (y.content as Y.ContentString).str).join(''), 80) || ' ';
    }
    const sv: Shot['sv'] = {};
    for (const [client, clock] of tr?.beforeState ?? Y.decodeStateVector(Y.encodeStateVector(doc))) sv[client] = clock;
    return { m: map, y: keyOf(textItem!.id), id, type: v.type?.now ?? '', scene: scene.trim(), run, ...(fn.length ? { fn } : {}), ...(x.length ? { x } : {}), sv, v, at: Date.now() };
  };

  /**
   * `s` without a new text (#750): nothing there is of the text `e` threw away, nor known to `e` at all – it was written over
   * without knowing of `e`, and stays where it is. Letters taken back (Zpět) are the old ones. (A text split or taken back was
   * not thrown away, and one no entry tells of is not known to be.) In the heading of a
   * scene left out only „OMITTED“ stays, the heading is in the stash.
   */
  const withoutNew = (s: Shot, e: Entry): Shot => {
    // (A heading written over „OMITTED“ by several people: one of them stays, `oneHeading`.)
    if (s.over !== undefined || e.a !== 2 || e.u || e.h === valueHash(OMITTED) || !s.run.some((p) => p.s.trim())) return s;
    const [mc, mk] = s.m.split(':').map(Number);
    if (s.type === 'scene' && textOf(mc, mk).toUpperCase().includes(OMITTED)) {
      const run = s.run.filter((p) => p.s.trim().toUpperCase() !== OMITTED);
      return run.length < s.run.length ? { ...s, run } : s;
    }
    // (Of an omitted scene restored by several: somebody split another one's heading, this one is not in the parts, #772.)
    if (e.n && (isBack(e) || !entriesOf(s.m).some((x) => x.a === 2 && !x.n && x.h === valueHash(OMITTED)))) return s;
    const backs = entriesOf(s.m).filter(isBack);
    const seen = new Set<string>();
    const isOld = (c: number, k: number): boolean =>
      !unread(e, c, k) || (seen.size < seen.add(`${c}:${k}`).size && backs.some((x) => ((at) => at >= 0 && isOld(...idAt(x.r, at)!))(placeIn(x.n!, c, k))));
    return s.run.some((p) => isOld(p.c, p.k)) ? s : { ...s, run: [] };
  };
  /** Whether `s` has anything `e` did not know. */
  const has = (shot: Shot, e: Entry): boolean => {
    const s = withoutNew(shot, e);
    if (s.over !== undefined) return true;
    if (s.run.some((p) => unread(e, p.c, p.k + p.s.length - 1) || Object.values(p.f ?? {}).some(([, c, k]) => unread(e, c, k)))) return true;
    if (s !== shot) return false; // (what was taken away there was, for the new text)
    // (Only what was taken away here: characters of elsewhere an entry speaks of are none of this paragraph's.)
    if ((s.x ?? []).some(([c, from, len]) => e.r.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len))) return true;
    // (Of a text thrown away: its footnotes stay in the paragraph, if anything is written there – and if it does not go on.)
    if (newNotes(s, e).length) return true;
    return !e.a && KEYS.some((key) => newValues(s, e, key).length > 0);
  };
  /**
   * The words of `s` somebody put into another copy of the paragraph (`takeOver`, `e` says where), which went meanwhile
   * with nobody having seen them there (#772): that copy as it was with them, as if it had been read here before it went.
   * Whoever put them there tells them, or this device after a while – both the same way. Null = there are none.
   */
  const passedOn = (s: Shot, e: Entry): Shot | null => {
    if (!e.n || !copies().into.size) return null;
    const { root, list, into } = copies();
    const to = each(e.n);
    const lost = to.find(([c, k]) => {
      const [key, map] = [`${c}:${k}`, into.get(`${c}:${k}`)];
      const went = map && itemAt(c, k)?.deleted !== false ? entriesOf(map) : [];
      return went.length > 0 && went.every((x) => unread(x, c, k)) && !(list.get(root(key)) ?? []).some((x) => alive(...x));
    });
    if (!lost) return null;
    const at = new Map(each(e.r).map((x, p) => [x.join(':'), to[p]] as const));
    const run: Piece[] = [];
    for (const p of s.run) {
      for (let i = 0; i < p.s.length; i++) {
        const x = at.get(`${p.c}:${p.k + i}`);
        const last = run[run.length - 1];
        if (!x) continue;
        if (last && i > 0 && last.c === x[0] && last.k + last.s.length === x[1]) last.s += p.s[i];
        else run.push({ c: x[0], k: x[1], s: p.s[i] });
      }
    }
    const fn = s.fn?.map((n) => ({ ...n, c: at.get(n.c.join(':')) ?? n.c }));
    return { m: into.get(lost.join(':'))!, id: s.id, type: s.type, scene: s.scene, run, sv: {}, v: {}, at: s.at, ...(fn ? { fn } : {}) };
  };
  const newNotes = (s: Shot, e: Entry) => (s.fn ?? []).filter((n) => unread(e, ...n.by) || (!!n.textBy && unread(e, ...n.textBy)));
  /**
   * A value written (cleared) here the deletion had not seen: `base` = the last version both had (null = its value is
   * not known), `free` = the other one has not changed it since; `apart` = this one was written
   * without knowing it (or after the two were merged: what a merge holds is not asked here – told once more rather than lost).
   */
  const newValue = (s: Shot, e: Entry, key: Key): News | null => {
    const v = s.v[key];
    if (!v?.ch.length) return null;
    const [at, k] = (e.v[key] ?? ':').split(':').map((x) => (x ? Number(x) : -1));
    const holds = (y: Version | undefined) => !!y && y[0] === at && k >= y[1] && k <= y[2];
    const id = `${v.ch[0][0]}:${v.ch[0][2]}`;
    if (v.del) {
      const was = v.ch.find(holds);
      // (Cleared without knowing that one: the change stays, #769.)
      if (was && heldBy(v, id)?.has(e.v[key]!) === false) return null;
      return was ? { now: '', id, base: was[3], free: true } : null;
    }
    if (!unread(e, v.ch[0][0], v.ch[0][2])) return null;
    const seen = v.ch.find(([c, from]) => !unread(e, c, from));
    const base = seen ? seen[3] : '';
    return base === v.now ? null : { now: v.now, id, base, free: !!e.u || (seen ? holds(seen) : at < 0), apart: !!seen && !!v.apart?.includes(v.ch.indexOf(seen)) };
  };

  const idOf = (id: string) => id.split(':').map(Number) as [number, number];
  /** What the one who wrote `e` had in its version of a value: null = what it knew says only its clocks. */
  const inIts = (v: Had, e: Entry, key: Key) => (e.v[key] ? heldBy(v, e.v[key]) : null);
  /** Whether this device wrote one of the versions `its` and the version `id` do not share: the others are seen to by who did. */
  const isOurs = (v: Had, its: ReadonlySet<string>, id: string): boolean => {
    const held = heldBy(v, id);
    // (Which versions are this device's is not known: as if all were.)
    if (anc.unknown) return true;
    return !!held && ([...held].some((x) => !its.has(x) && anc.isMine(x)) || [...its].some((x) => !held.has(x) && anc.isMine(x)));
  };
  /**
   * … and those nobody had merged with the one shown (#769): written at the same time, they would be merged had the
   * paragraph stayed. Also one the other one had, but not in the version that went on, when this device wrote either.
   */
  const newValues = (s: Shot, e: Entry, key: Key): News[] => {
    const first = newValue(s, e, key);
    const v = s.v[key];
    if (!v?.by || e.u) return [...(first ? [first] : []), ...(v?.h ?? []).flatMap((id) => ((now) => (now ? [{ now, id, base: null, free: false }] : []))(valueAt(v!, id)))];
    const out: News[] = v.del && first ? [first] : [];
    const shown = `${v.ch[0][0]}:${v.ch[0][2]}`;
    const its = inIts(v, e, key);
    for (const id of [...(v.del ? [] : [shown]), ...(v.h ?? [])]) {
      const [c, k] = id.split(':').map(Number);
      if (!unread(e, c, k) && (!its || its.has(id) || !isOurs(v, its, id))) continue;
      const now = id === shown ? v.now : valueAt(v, id);
      // (Only a merge of what the other one had and merged too: nothing new, whatever became of it there. One made from the
      // very version that went on is a later one: a text put back over it, #695.)
      if ((its || e.w) && isOnlyMerge(v, id, (x) => (its ? its.has(x) : !unread(e, ...idOf(x)))) && !heldBy(v, id)?.has(e.v[key] ?? '')) continue;
      // (Written, and nothing changed by it since the version both know.)
      const base = commonValue(s, e, key, id, null, () => false);
      if (now && base?.value !== now) out.push({ now, id, base: null, free: false });
    }
    return out;
  };
  /**
   * The last version of a value both the new one `id` and the paragraph where it went have: `put` = versions put there
   * already, `now` = the value there as it came with the move (null = not that). `value` null = not known; undefined = nothing is known about how they were made.
   */
  const commonValue = (s: Shot, e: Entry, key: Key, id: string, now: string | null, put: (id: string) => boolean): { value: string | null; free: boolean; put?: boolean } | undefined => {
    const v = s.v[key];
    if (!v?.by || e.u) return undefined;
    const its = inIts(v, e, key);
    const isKnown = (x: string) => put(x) || (its ? its.has(x) : !unread(e, ...idOf(x)));
    const line = heldBy(v, id, isKnown);
    if (!line) return { value: null, free: false };
    let known = [...line].filter(isKnown);
    if (!known.length) return { value: '', free: !e.v[key] };
    if (known.includes(e.v[key] ?? '') && !known.some(put)) known = [e.v[key]!];
    if (known.length === 1) return { value: valueAt(v, known[0]), free: known[0] === e.v[key], put: put(known[0]) };
    // (Merged on both sides already: the new one goes on from the very text that stands there.)
    const same = now !== null && !!e.v[key] && links.onlyMerge(e.v[key]) && known.some((x) => valueAt(v, x) === now);
    return { value: same ? now : null, free: false };
  };
  /** The versions of the paragraph's values nobody has merged with the ones shown yet, whoever wrote them (#769). */
  const apartAt = (m: Y.Map<unknown>, id: string): { key: string; others: Map<string, string> }[] =>
    [...MERGED].flatMap((key) => {
      const it = m._map.get(key);
      if (!it || it.deleted || !it.left) return [];
      const v: Had = { now: str(lastOf(it)), ch: [], ...madeOf(m, key, id, it, () => true) };
      const others = new Map((v.h ?? []).flatMap((x): [string, string][] => ((now) => (now ? [[x, now]] : []))(valueAt(v, x))));
      return others.size ? [{ key, others }] : [];
    });

  /** Where the character of the paragraph `m` was taken to (a split, a join after it), as far as the entries (but one) say: the ends. */
  const trails = (m: string, but: Entry, c: number, k: number): [number, number][] => {
    const on = (list: Entry[], x: number, y: number) => list.flatMap((e) => (e.n && placeIn(e.r, x, y) >= 0 ? [idAt(e.n, placeIn(e.r, x, y))!] : [])).filter(([a, b]) => a !== x || b !== y);
    return on([...entriesOf(m), ...goneWith(c, k)].filter((e) => e !== but), c, k).map((from) => {
      let at = from;
      for (let n = 0; n < 100; n++) {
        const to = on([...goneWith(...at), ...entriesOf(m)].filter((e) => e !== but), ...at)[0];
        if (!to) break;
        at = to;
      }
      return at;
    });
  };
  const mergeOf = (s: Shot, e: Entry): Merge => {
    const out: Merge = { put: new Map(), cut: [], same: new Map(), done: new Set(), fmt: new Map() };
    // Characters taken away from here and brought back (split and joined again): they are the ones the other one had.
    // Taken to a place that is gone without a word: not known to be deleted, never cut out. (Taken away from here
    // after they were back: deleted.)
    const { same } = out;
    const stay = new Set<number>();
    // (In the stash or nowhere: put into a text that has them all.)
    const inScript = !!s.x && !!e.n && each(e.r).some((_, p) => !!spot(...nowAt(s.m, e, p)));
    for (const [c, from, len] of s.x ?? []) {
      for (let k = from; k < from + len; k++) {
        const p = placeIn(e.r, c, k);
        const to = p < 0 ? [] : trails(s.m, e, c, k);
        // (Neither here any more, its paragraph is gone, nor there: written like any other, it would be lost.)
        const here = to.filter(([a, b]) => s.run.some((x) => x.c === a && b >= x.k && b < x.k + x.s.length) && (!inScript || !!alive(a, b) || !!alive(...nowAt(s.m, e, p))));
        for (const x of here) same.set(x.join(':'), p);
        if (here.length || (to.length && to.every((x) => !within(s.x!, ...x) && !spot(...x) && !goneWith(...x).length))) stay.add(p);
      }
    }
    let at = -1;
    for (const p of s.run) {
      for (let j = 0; j < p.s.length; j++) {
        const own = placeIn(e.r, p.c, p.k + j);
        const place = own >= 0 ? own : same.get(`${p.c}:${p.k + j}`) ?? -1;
        if (place >= 0) {
          at = place;
          const f = Object.entries(p.f ?? {}).filter(([, [, c, k]]) => unread(e, c, k));
          if (f.length) out.fmt.set(place, Object.fromEntries(f.map(([key, [value]]) => [key, value])));
        } else if (unread(e, p.c, p.k + j)) {
          const list = out.put.get(at) ?? [];
          const last = list[list.length - 1];
          if (last && j > 0 && last.c === p.c && last.k + last.s.length === p.k + j) last.s += p.s[j];
          else list.push({ c: p.c, k: p.k + j, s: p.s[j], a: Object.fromEntries(Object.entries(p.f ?? {}).map(([key, [value]]) => [key, value])) });
          out.put.set(at, list);
        }
      }
    }
    // (Taken away as one of two copies put in at once, the other one is here: that is no word taken away.)
    // (Nor a copy put in elsewhere again from here: of the two places it is in `settle` chooses – cut out in one of
    // them, taken for the second copy in the other one, it would be nowhere. A character written here is no copy:
    // `settle` does not know its place, it is cut out.)
    const { root, list, again } = s.x ? copies() : { root: (x: string) => x, list: new Map<string, unknown>(), again: new Set<string>() };
    const twin = new Set(list.size ? s.run.flatMap((p) => Array.from({ length: p.s.length }, (_, j) => root(`${p.c}:${p.k + j}`))) : []);
    // (Taken elsewhere by a split known here before: no word deleted. Which of the two places it stays in: `settle`.)
    const before = s.x && e.a && e.n ? splitsOf(s.m).filter((x) => known.get(x.key)!.e !== e && clockOf(x.key) < (s.sv[Number(x.key.split('|')[1])] ?? 0)) : [];
    const went = new Set(before.flatMap((x) => [...x.went.keys()]));
    // (With it the space at the split: it stood between the two parts, here they are together.)
    for (const x of before) {
      const r = each(known.get(x.key)!.e!.r);
      for (let i = r.findIndex((y) => x.went.has(y.join(':'))) - 1; i >= 0; i--) {
        const p = placeIn(e.r, ...r[i]);
        const at = p < 0 ? null : alive(...nowAt(s.m, e, p));
        if (!at || charAt(at.c, at.k).trim()) break;
        went.add(r[i].join(':'));
      }
    }
    const first = (c: number, k: number) => went.has(`${c}:${k}`);
    let n = 0;
    for (const [c, from, len] of e.r) for (let k = from; k < from + len; k++, n++) if (s.x && within(s.x, c, k) && !twin.has(root(`${c}:${k}`)) && !(again.has(`${c}:${k}`) && root(`${c}:${k}`) !== `${c}:${k}`) && !first(c, k) && !stay.has(n)) out.cut.push(n);
    return out;
  };

  /**
   * Characters put in from elsewhere: of the first source (`root`, `<client>:<clock>`; a copy may be put in again
   * after another move) -> where each copy of it is.
   */
  const copies = () => {
    if (marks) return marks;
    const from = new Map<string, string>();
    const put: [string, [number, number]][] = [];
    const into = new Map<string, string>();
    for (const [key, raw] of pd().entries()) {
      if (!key.startsWith('w:') || put.length > COPIES) continue;
      // (Only what the mark's own writer put in, only characters there are.)
      const by = pd()._map.get(key)?.id.client;
      const mark = str(raw).length <= RAW ? obj(raw) : null;
      const list = mark?.w;
      if (!Array.isArray(list) || by === undefined) continue;
      for (const x of list as unknown[]) {
        if (!Array.isArray(x) || x.length !== 4 || !x.every(count)) continue;
        const [c, k, len, to] = x as number[];
        if (k + len > Y.getState(doc.store, c) || to + len > Y.getState(doc.store, by) || put.length + len > COPIES) continue;
        for (let i = 0; i < len; i++) {
          const copy = `${by}:${to + i}`;
          if (from.has(copy)) continue;
          from.set(copy, `${c}:${k + i}`);
          into.set(copy, str(mark!.m));
          put.push([copy, [by, to + i]]);
        }
      }
    }
    const root = (key: string) => {
      for (let n = 0, up = from.get(key); up !== undefined && n < 100; n++, up = from.get(key)) key = up;
      return key;
    };
    const list = new Map<string, [number, number][]>();
    for (const [copy, at] of put) {
      const src = root(copy);
      const had = list.get(src);
      if (had) had.push(at);
      else list.set(src, [at]);
    }
    return (marks = { root, list, again: new Set(from.values()), into, from });
  };
  /** The copies one after another by which a character put in came there, itself the last. */
  const wayOf = (at: [number, number]): [number, number][] => {
    const { from } = copies();
    const out: [number, number][] = [];
    for (let key: string | undefined = at.join(':'); key !== undefined && from.has(key) && out.length < 100; key = from.get(key)) out.unshift(key.split(':').map(Number) as [number, number]);
    return out;
  };
  const byWay = (x: [number, number][], y: [number, number][]): number => {
    for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i][0] !== y[i][0] || x[i][1] !== y[i][1]) return x[i][0] - y[i][0] || x[i][1] - y[i][1];
    return x.length - y.length;
  };
  /** Where a character is if it is still in the script. */
  const alive = (client: number, clock: number) => {
    const x = spot(client, clock);
    const it = x && itemAt(x.c, x.k);
    return it && !it.deleted ? x : null;
  };

  /** Where the character at `p` of `e` (an entry of the paragraph `m`) is now: of several places the one it stays in. */
  const nowAt = (m: string, e: Entry, p: number): [number, number] => {
    const at = idAt(e.r, p)!;
    const list = e.a ? placesOf(splitsOf(m), at.join(':')) : [];
    return list.find((x) => alive(...x)) ?? list[0] ?? idAt(e.n!, p)!;
  };

  /** Whether the paragraph `m` the character was put into was thrown away by someone who had seen it gone. */
  const takenAway = (c: number, k: number, m: string) => entriesOf(m).some((e) => e.r.length > 0 && !unread(e, c, k) && placeIn(e.r, c, k) < 0);
  /** Put in by another device already: there, or taken away again by someone who saw it. */
  const had = (e: Entry, c: number, k: number): boolean => {
    const { root, list, again, into } = copies();
    // (One put in elsewhere again was taken away by that; of several at once only the first one stays – `twice`: that
    // the others are gone says nothing.)
    const last = (list.get(root(`${c}:${k}`)) ?? []).filter(([a, b]) => !again.has(`${a}:${b}`)).sort((x, y) => byWay(wayOf(x), wayOf(y)));
    const other = ([a, b]: [number, number]) => !(a === c && b === k);
    const first = last[0];
    return last.some((x) => other(x) && (!unread(e, ...x) || !!alive(...x))) || (!!first && other(first) && (!!spot(...first) || goneWith(...first).some((x) => !x.n) || takenAway(...first, into.get(first.join(':')) ?? '')));
  };

  /** Where in the visible text of `yt` the characters are: the index of each (of a deleted one, where it was). */
  const indexes = (yt: Y.Text): ((c: number, k: number) => { at: number; there: boolean } | null) => {
    const list: { c: number; k: number; len: number; at: number; there: boolean }[] = [];
    let at = 0;
    for (const it of itemsOf(yt)) {
      if (!it.countable && !(it.content instanceof Y.ContentDeleted)) continue;
      list.push({ c: it.id.client, k: it.id.clock, len: it.length, at, there: !it.deleted });
      if (!it.deleted) at += it.length;
    }
    return (c, k) => {
      const x = list.find((y) => y.c === c && k >= y.k && k < y.k + y.len);
      return x ? { at: x.there ? x.at + k - x.k : x.at, there: x.there } : null;
    };
  };
  /** Deletes the characters still there (`ids`), wherever their paragraph went. */
  const erase = (ids: readonly [number, number][]): boolean => {
    const by = new Map<Y.Text, number[]>();
    const index = new Map<Y.Text, ReturnType<typeof indexes>>();
    for (const [c, k] of ids) {
      const x = spot(c, k);
      if (!x) continue;
      if (!index.has(x.yt)) index.set(x.yt, indexes(x.yt));
      const i = index.get(x.yt)!(x.c, x.k);
      if (i?.there) by.set(x.yt, [...(by.get(x.yt) ?? []), i.at]);
    }
    // (Whole runs: an emoji is two characters, taken apart it would be broken.)
    for (const [yt, list] of by) for (const [from, len] of runsOf(list).reverse()) yt.delete(from, len);
    return by.size > 0;
  };

  // ---------------------------------------------------------------- letters cut that were back already (#703, D-249)

  /** Kept on this device (the last ones). */
  const hold = (key: string, x: Held) => {
    anc.keepAt(`${HELD}${key}`, x);
    for (const [k] of anc.kept(HELD).slice(0, -HELDS)) anc.dropAt(k);
    asked = true;
  };
  const cutBy = (s: Shot, e: Entry, places: readonly number[]): Cut => {
    const c: Ids = [];
    for (const p of places) addId(c, ...idAt(e.r, p)!, 1);
    // (Of the writers it had anything of there: whoever else has a letter there was not seen.)
    const k = Object.fromEntries([...new Set([...s.run.map((p) => p.c), ...(s.x ?? []).map((x) => x[0])])].map((x) => [x, s.sv[x] ?? 0]));
    return { c, h: e.h, e: [...(byMap.get(s.m) ?? [])].find((key) => known.get(key)!.e!.r === e.r) ?? '', k, d: Math.floor(Date.now() / 60_000) };
  };
  /** Cut here, `text` = all of it before: said in the document, the text stays on this device until it is known not to be missed. */
  const heldCut = (s: Shot, e: Entry, places: readonly number[], col: Held['col'], item: string, text: string) => {
    const raw = stableStringify(cutBy(s, e, places));
    if (!cutOf(raw)) return;
    const key = `w:${s.m}${CUT}${doc.clientID}|${Y.getState(doc.store, doc.clientID)}`;
    hold(key, { m: s.m, id: s.id, type: s.type, scene: s.scene, col, item, text, key });
    pd().set(key, raw);
    trimCuts();
  };
  /** Deleted, and written again here (`ids`, for the places `places` of `e`): a third one may have seen only that they were deleted. */
  const heldBack = (s: Shot, e: Entry, places: Iterable<number>, ids: Iterable<string>, col: Held['col'], item: string, text: string) => {
    const [src, own]: [Ids, Ids] = [[], []];
    for (const p of new Set(places)) addId(src, ...idAt(e.r, p)!, 1);
    for (const id of ids) {
      const [c, k] = id.split(':').map(Number);
      if (unread(e, c, k)) addId(own, c, k, 1);
    }
    if (src.length && own.length) hold(`${s.m}|${col}|${item}|${own[0].join()}`, { m: s.m, id: s.id, type: s.type, scene: s.scene, col, item, text, ids: own, src });
  };
  /** The cuts of the paragraph (all of them: by its map). */
  const cutsOf = (m: string, list: Iterable<[string, string]> = pd().entries()): [string, Cut][] => [...list].flatMap(([key, raw]): [string, Cut][] => {
    if (!key.startsWith(`w:${m}${CUT}`)) return [];
    // (Only its own writer's word, only of characters there are.)
    const x = key.endsWith(`|${clockOf(key)}`) && key.slice(key.indexOf(CUT) + CUT.length).startsWith(`${pd()._map.get(key)?.id.client}|`) ? cutOf(raw) : null;
    return x && x.c.every(([c, from, len]) => from + len <= Y.getState(doc.store, c)) ? [[key, x]] : [];
  });
  /** The paragraph has the text of `e` again: all of its characters written anew. */
  const isBack = (e: Entry) => !!e.a && !!e.n && !e.r.some(([c, from, len]) => e.n!.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len));
  /** What says that the letters `x` cut were back – the one who cut had not seen it; null = nothing. The same on every device. */
  const wasBack = (m: string, x: Cut): string | null => {
    const news = (ids: Ids) => ids.some(([c, from, len]) => from + len > (x.k[c] ?? 0));
    const out: string[] = [];
    // (Put where the paragraph went, and the text there was the whole one again.)
    for (const [key, raw] of pd().entries()) {
      const at = key.startsWith(`w:${m}|text|`) ? /^(\d{1,16}):(\d{1,16})$/.exec(key.slice(m.length + 8)) : null;
      if (at && Number(at[2]) >= (x.k[at[1]] ?? 0) && Number(at[2]) < Y.getState(doc.store, Number(at[1])) && obj(raw)?.h === x.h) out.push(key);
    }
    for (const key of byMap.get(m) ?? []) {
      const e = known.get(key)!.e!;
      if (key === x.e) continue;
      // (Taken back in the paragraph; or that one, whole again, deleted.)
      if (isBack(e) ? news(e.n!) && x.c.some(([c, k]) => placeIn(e.r, c, k) >= 0) : x.e && e.h === x.h && news(e.r) && !x.c.some(([c, k]) => placeIn(e.r, c, k) >= 0)) out.push(key);
    }
    return out.sort()[0] ?? null;
  };
  /** The value it is in now (its paragraph, should it have gone from there), its text; null = nowhere. */
  const placeOfHeld = (n: Held, live: ReadonlyMap<string, Y.Map<unknown>>): { col: string; item: string; field: string; text: string } | null => {
    const field = n.col === 'stash' ? 'heading' : 'text';
    const x = n.col === 'blocks' ? null : obj(doc.getMap<string>(n.col).get(n.item));
    if (x) return { col: n.col, item: n.item, field, text: wellFormed(str(x[field])) };
    for (const id of [n.item, n.id]) if (live.has(id)) return { col: 'blocks', item: id, field: 'text', text: String(live.get(id)!.get('text') ?? '') };
    const y = obj(doc.getMap<string>('sblk').get(n.id));
    return y && { col: 'sblk', item: n.id, field: 'text', text: wellFormed(str(y.text)) };
  };
  /** Whether nothing of `n` is missing after the cut `x`: the text is there, or each of the letters somewhere in the script. */
  const isWhole = (n: Held, x: Cut, live: ReadonlyMap<string, Y.Map<unknown>>): boolean => {
    const texts = [placeOfHeld(n, live)?.text, live.get(n.id)?.get('text'), obj(doc.getMap<string>('sblk').get(n.id))?.text, ...[...doc.getMap<string>('alt').values()].map(obj).filter((a) => a?.b === n.id).map((a) => a!.text)];
    // (In one piece: a short word's letters are in any long text.)
    if (texts.some((t) => t !== undefined && wellFormed(String(t)).includes(n.text))) return true;
    if (n.col !== 'blocks') return false;
    const { root, list } = copies();
    return each(x.c).filter(([c, k]) => !n.src || within(n.src, c, k)).every(([c, k]) => [[c, k] as [number, number], ...placesOf(splitsOf(n.m), `${c}:${k}`)].some((to) => !!alive(...to) || (list.get(root(to.join(':'))) ?? []).some((y) => !!alive(...y))));
  };
  /** The list shows exactly this text of `items` now: the other version of a value (never the kept one – the list shows what is there now). Should that be withdrawn for another cut, that one has its own mark. */
  const isTold = (items: string[], text: string) => [...doc.getMap<string>('conflicts').entries()].some(([id, raw]) => {
    const r = doc.getMap('cres').has(id) || doc.getMap('cgone').has(id) ? null : obj(raw);
    const at = r?.place as { item?: unknown; field?: unknown } | undefined;
    return r?.kind === 'value' && items.includes(str(at?.item)) && (at?.field === 'text' || at?.field === 'heading') && r.other === text;
  });
  /**
   * After everything is merged (also the values): a text cut by who did not know that its letters were back is told
   * whole, once – by whoever put them back, else after a while by any device that has it. Writes records only.
   */
  const tellCuts = (): boolean => {
    if (!asked && Date.now() < askAt) return false;
    [asked, askAt] = [false, Infinity];
    const rows = anc.kept(HELD) as [string, Held][];
    if (!rows.length) return false;
    readAll();
    let wrote = false;
    const conflicts = doc.getMap<string>('conflicts');
    const live = new Map<string, Y.Map<unknown>>();
    for (const m of engine.blocks.toArray()) if (m instanceof Y.Map && !live.has(str(m.get('id')))) live.set(str(m.get('id')), m as Y.Map<unknown>);
    const cuts = [...pd().entries()].filter(([key]) => key.includes(CUT));
    for (const [row, n] of rows) {
      const since = { ...n.since };
      for (const [key, x] of cutsOf(n.m, cuts)) {
        if (n.key ? key !== n.key : since[key] === 0 || !x.c.some(([c, from, len]) => n.src!.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len))) continue;
        const [c, from, len] = n.ids?.find((y) => y[1] + y[2] > (x.k[y[0]] ?? 0)) ?? [0, 0, 0];
        const by = wasBack(n.m, x) ?? (len && n.col !== 'blocks' ? `${c}:${from + len - 1}` : null);
        if (!by && n.key) continue; // (it may still come)
        if (by) {
          // (There now, versions written at once may still be merged without it; missing, whoever put it back says so.)
          const whole = isWhole(n, x, live);
          const told = isTold([n.id, n.item], n.text);
          since[key] ??= Date.now();
          if (!told && (whole || !(len && isMine(c))) && Math.abs(Date.now() - since[key]) < LATE_MS) {
            askAt = Math.min(askAt, since[key] + LATE_MS);
            continue;
          }
          const to = placeOfHeld(n, live);
          let id = besides(conflictId(['cut', n.m, x.h, by]));
          // (The user has taken it from the list back into the text, then it was cut once more by somebody else.)
          const res = obj(doc.getMap('cres').get(id));
          if (res?.how === 'other') id = besides(conflictId([id, key]));
          if (!whole && !told && !conflicts.has(id) && !doc.getMap('cgone').has(id)) {
            // (A paragraph it only went into – a neighbour, a part split off – is no other version of it: to be copied.)
            const from = { blocks: '', sblk: ' (z odkladiště)', stash: ' (z odkladiště)', alt: ' (z alternativy)' }[n.col];
            const recs = !to || (to.col === 'blocks' && to.item !== n.id) || Math.max(n.text.length, to.text.length) > CONFLICT_LIMITS.value ? tell(n.id, n.type, n.scene, 'text', n.text, id).map(([, raw]) => stableStringify({ ...obj(raw), kept: `${str(obj(raw)!.kept)}${from}` })) : [conflictRecord({ kind: 'value', place: { col: to.col, item: to.item, field: to.field }, kept: to.text, other: n.text }, new Date().toISOString())[1]];
            engine.addRecords(new Map(recs.map((rec, i) => [i ? besides(conflictId([id, i])) : id, rec])));
            wrote = true;
          }
        }
        since[key] = 0;
      }
      if (n.key && since[n.key] === 0) anc.dropAt(row);
      else if (stableStringify(since) !== stableStringify(n.since ?? {})) anc.keepAt(row, { ...n, since });
    }
    return wrote;
  };

  /**
   * A record withdrawn because its edit went where the paragraph is now – but the text is not there: the one who wrote
   * it over had it cut from there as well (#728). Told besides, unless it is with the paragraph or in the list. Looked at
   * for a while: what another device merged at the same time may take it from there yet. Once there and gone with nothing
   * merged since, somebody wrote it over who saw it.
   */
  const tellLeft = (): boolean => {
    let wrote = false;
    const byMerge = merged;
    [merged, lookedNow, leftAt] = [false, true, Infinity];
    if (!unlisted.size) return false;
    const blocks = new Map(engine.blocks.toArray().flatMap((m): [string, Y.Map<unknown>][] => (m instanceof Y.Map ? [[str(m.get('id')), m as Y.Map<unknown>]] : [])).reverse());
    const values = (col: string) => [...doc.getMap<string>(col).entries()].map(([id, raw]) => ({ id, x: obj(raw) }));
    const [alts, stash] = [values('alt'), values('stash')];
    /** Not the letters of a short one in another word („Ne“ in „Nevím“). */
    const holds = (all: unknown, text: string, part = false): boolean => {
      const t = wellFormed(str(all));
      const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
      for (let i = t.indexOf(text); i >= 0; i = t.indexOf(text, i + 1)) if (part || text.length >= SHORT || !((letter(text[0]) && letter(t[i - 1])) || (letter(text[text.length - 1]) && letter(t[i + text.length])))) return true;
      return false;
    };
    const conflicts = doc.getMap<string>('conflicts');
    /** Of a long text, by its paragraph: whether the part before was found. */
    const found = new Map<string, boolean>();
    for (const [was, had] of [...unlisted]) {
      unlisted.delete(was);
      const r = obj(had.raw);
      const at = r?.place as { col?: unknown; item?: unknown; field?: unknown } | undefined;
      const [item, text] = [str(at?.item), wellFormed(str(r?.other))];
      const id = besides(conflictId(['left', was]));
      if (!text.trim() || at?.field !== 'text' || (at.col !== 'blocks' && at.col !== 'sblk') || conflicts.has(id) || doc.getMap('cgone').has(id)) continue;
      // (In the list meanwhile, and the user is done with it.)
      if (had.told && (doc.getMap('cres').has(had.told) || (doc.getMap('cgone').has(had.told) && !doc.getMap(MERGED_MAP).has(`x:${had.told}`)))) continue;
      // (A part of a long one may begin and end within a word.)
      const part = / \(část \d+ z \d+\)$/.test(str(r!.kept));
      const stashed = obj(doc.getMap<string>('sblk').get(item));
      const out = stash.find((y) => y.x?.omit === item);
      const of = alts.filter((y) => y.x?.b === item);
      const now = blocks.has(item) ? String(blocks.get(item)!.get('text') ?? '') : null;
      const places = new Set([item, out?.id, ...of.map((y) => y.id)]);
      // (The last few letters of a long one would be found anywhere: they are where the part before them is.)
      const tail = part && text.length < SHORT ? found.get(item) : undefined;
      const texts = [now, stashed?.text, out?.x!.heading, ...of.map((y) => y.x!.text)];
      const find = had.words ?? [text];
      const missing = find.filter((w) => !texts.some((t) => holds(t, w, part)));
      const told = tail === false ? undefined : [...conflicts.entries()].find(([id, raw]) => {
        const x = doc.getMap('cres').has(id) || doc.getMap('cgone').has(id) ? null : obj(raw);
        return !!x && places.has(str((x.place as { item?: unknown } | undefined)?.item)) && (missing.length ? missing : find).every((w) => holds(x.other, w, part));
      })?.[0];
      const there = tail ?? !missing.length;
      if (part) found.set(item, !!told || there || (!!had.there && !byMerge && !had.merged));
      if (told || there) {
        // (Its time over: this was the last look.)
        if (Math.abs(Date.now() - had.at) <= LATE_MS) unlisted.set(was, { raw: had.raw, at: had.at, told: told ?? had.told, there, ...(had.words ? { words: had.words, alt: had.alt, ver: there ? altVer(had.alt!) : had.ver } : {}) });
        continue;
      }
      const by = byMerge || !!had.merged;
      // (Put into the stash, a scene left out: the script comes first, the stash a moment after it.)
      const gone = had.gone ?? Date.now();
      if (!out && !stashed && (now === null || now.trim().toUpperCase() === OMITTED) && Math.abs(Date.now() - gone) < ALT_MS) {
        unlisted.set(was, { ...had, merged: by, gone });
        leftAt = Math.min(leftAt, gone + ALT_MS);
        continue;
      }
      // (Words: whoever wrote the alternate, or threw it away, saw them there.)
      if (had.words ? altSaw(had.alt!, had.ver!) : had.there && !by) continue;
      // (Where the text is now: the heading of a scene left out is in the stash. A long one – also a part of it – or one of
      // a paragraph that is no more: as it was told, to be copied.)
      const [col, to, field, kept] = out ? ['stash', out.id, 'heading', wellFormed(str(out.x!.heading))] : now !== null ? ['blocks', item, 'text', now] : ['sblk', item, 'text', stashed && wellFormed(str(stashed.text))];
      const fits = typeof kept === 'string' && Math.max(kept.length, text.length) <= CONFLICT_LIMITS.value && !part;
      engine.addRecords(new Map([[id, fits ? conflictRecord({ kind: 'value', place: { col: str(col), item: str(to), field: str(field) }, kept, other: text }, new Date().toISOString())[1] : had.raw]]));
      wrote = true;
    }
    return wrote;
  };

  /** Puts `m` where the characters of `e` are now (it had none: into `empty`); false = they are nowhere in the script. */
  const apply = (s: Shot, e: Entry, m: Merge, empty?: Y.Text): boolean => {
    const len = total(e.r);
    const now = (p: number) => {
      return p >= 0 && p < len ? spot(...nowAt(s.m, e, p)) : null;
    };
    if (empty ? len || empty.length : !e.n || !len) return false;
    interface Op {
      yt: Y.Text;
      at: number;
      len: number;
      p: number;
      put?: { c: number; k: number; s: string; a: Record<string, unknown> };
      fmt?: Record<string, unknown>;
    }
    const ops: Op[] = [];
    const index = new Map<Y.Text, ReturnType<typeof indexes>>();
    const find = (p: number) => {
      const x = now(p);
      if (!x) return null;
      if (!index.has(x.yt)) index.set(x.yt, indexes(x.yt));
      const i = index.get(x.yt)!(x.c, x.k);
      return i && { yt: x.yt, ...i };
    };
    const stood = (p: number) => !empty && nowAt(s.m, e, p).join() === idAt(e.r, p)!.join();
    const standsIn = (yt: Y.Text, c: number, k: number) => {
      const it = itemAt(c, k);
      return !!it && !it.deleted && it.parent === (yt as unknown);
    };
    for (const [p, list] of m.put) {
      let to: { yt: Y.Text; at: number } | null = empty ? { yt: empty, at: 0 } : null;
      let by = -1;
      for (let q = p; q >= 0 && !to; q--) {
        const x = find(q);
        if (x) [to, by] = [{ yt: x.yt, at: x.at + (x.there ? 1 : 0) }, q];
      }
      for (let q = Math.max(0, p + 1); q < len && !to; q++) {
        const x = find(q);
        if (x) [to, by] = [{ yt: x.yt, at: x.at }, q];
      }
      if (!to) return false;
      // (Next to a character that stays where it was: what was written there is in its place already, never written again
      // – someone may be taking it on just now.)
      if (by >= 0 && stood(by)) {
        for (const x of list) for (let i = 0; i < x.s.length; i++) if (standsIn(to.yt, x.c, x.k + i)) m.same.set(`${x.c}:${x.k + i}`, by);
      }
      list.forEach((x, n) => {
        let from = 0;
        for (let i = 0; i <= x.s.length; i++) {
          if (i < x.s.length && !m.same.has(`${x.c}:${x.k + i}`) && !had(e, x.c, x.k + i)) continue;
          if (i > from) ops.push({ ...to!, len: 0, p: p + n / (list.length + 1), put: { ...x, k: x.k + from, s: x.s.slice(from, i) } });
          from = i + 1;
        }
      });
    }
    // (What goes on in the text goes on in one step: an emoji is two characters, taken apart it would be broken.)
    const more = (list: Iterable<[number, Record<string, unknown> | undefined]>) => {
      const by = new Map<string, { yt: Y.Text; fmt?: Record<string, unknown>; at: Map<number, number> }>();
      for (const [p, fmt] of list) {
        const x = find(p);
        if (!x?.there) continue;
        const key = `${keyOf(x.yt._item!.id)} ${fmt ? stableStringify(fmt) : ''}`;
        const o = by.get(key) ?? { yt: x.yt, fmt, at: new Map<number, number>() };
        by.set(key, o);
        o.at.set(x.at, p);
      }
      for (const o of by.values()) {
        for (const [from, n] of runsOf(o.at.keys())) {
          // (Something is put in between: taken away around it.)
          const stops = o.fmt ? [] : ops.filter((x) => x.put && x.yt === o.yt && x.at > from && x.at < from + n).map((x) => x.at);
          let at = from;
          for (const to of [...new Set(stops)].sort((a, b) => a - b).concat(from + n)) {
            ops.push({ yt: o.yt, at, len: to - at, p: o.at.get(at)!, ...(o.fmt ? { fmt: o.fmt } : {}) });
            at = to;
          }
        }
      }
    };
    more(m.cut.map((p) => [p, undefined]));
    more(m.fmt);
    if (!empty && !m.put.size && !ops.length && !now(0) && !now(len - 1)) return false;
    const cut = m.cut.map((p) => ({ p, x: find(p) })).filter(({ x }) => x?.there);
    const touched = [...new Set(ops.map((o) => o.yt))];
    const before = touched.map((yt) => yt.toString()).join('');
    const wholeText = () => {
      const texts = new Map<Y.Text, string>();
      return each(e.r).map((_, p) => {
        const x = find(p);
        if (x && !texts.has(x.yt)) texts.set(x.yt, x.yt.toString());
        return x?.there ? texts.get(x.yt)![x.at] : '';
      }).join('');
    };
    // (Written over and taken back by both, the paragraph where it was: everyday work, nothing more is written, #703.)
    const isElse = !empty && !isBack(e);
    const all = isElse && (cut.length || m.same.size) ? wholeText() : '';
    // The formatting first (it moves nothing), then from the end – the places before stay as they are.
    for (const o of ops) if (o.fmt) o.yt.format(o.at, o.len, o.fmt);
    const w = new Map<Y.Text, [number, number, number, number][]>();
    for (const o of ops.filter((x) => !x.fmt).sort((a, b) => b.at - a.at || b.p - a.p)) {
      if (!o.put) {
        o.yt.delete(o.at, o.len);
        continue;
      }
      const before = Y.getState(doc.store, doc.clientID);
      o.yt.insert(o.at, o.put.s, o.put.a);
      for (let k = before; k < Y.getState(doc.store, doc.clientID); ) {
        const it = itemAt(doc.clientID, k);
        if (!it) break;
        if (it.content instanceof Y.ContentString) {
          w.set(o.yt, [...(w.get(o.yt) ?? []), [o.put.c, o.put.k, o.put.s.length, k]]);
          for (let i = 0; i < o.put.s.length; i++) m.done.add(`${o.put.c}:${o.put.k + i}`);
          break;
        }
        k = it.id.clock + it.length;
      }
    }
    for (const [yt, list] of w) {
      pd().set(`w:${s.m}|${doc.clientID}|${list[0][3]}`, JSON.stringify({ w: list, m: keyOf(paraOf(yt)!._item!.id) }));
      marks = null;
    }
    if (isElse && cut.length && !touched.map((yt) => yt.toString()).join('').includes(before)) heldCut(s, e, cut.map(({ p }) => p), 'blocks', str(paraOf(cut[0].x!.yt)?.get('id')), all);
    else if (isElse) heldBack(s, e, m.same.values(), m.same.keys(), 'blocks', s.id, all);
    return true;
  };
  /** The other one's characters (their places in `e.r`) around the one of a footnote, the nearest first: that one was deleted. */
  const around = (s: Shot, e: Entry, n: NoteAt): number[] => {
    const all: [number, number][] = s.run.flatMap((p) => Array.from({ length: p.s.length }, (_, j): [number, number] => [p.c, p.k + j]));
    const [nc, nk] = n.p ?? n.c;
    const i = all.findIndex(([c, k]) => c === nc && k === nk);
    if (i < 0) return [];
    return all.map(([c, k], j) => ({ at: placeIn(e.r, c, k), d: j <= i ? i - j : j - i + all.length })).filter((x) => x.at >= 0).sort((a, b) => a.d - b.d).map((x) => x.at);
  };
  /** The footnotes written there stand after the same characters again (where `apply` left them). */
  const carry = (s: Shot, e: Entry, m?: Merge): NoteAt[] => {
    const left: NoteAt[] = [];
    for (const n of newNotes(s, e)) {
      if (m?.same.has(n.c.join(':')) || isHeld(n)) continue; // (it stays where it is)
      const own = n.p ?? n.c;
      const p = placeIn(e.r, ...own);
      const { root, list } = copies();
      const at: [number, number][] = p >= 0 && e.n ? [nowAt(s.m, e, p)] : list.get(root(own.join(':'))) ?? [];
      const to = at.map((c) => alive(...c)).find(Boolean) ?? (e.n ? around(s, e, n).map((q) => alive(...nowAt(s.m, e, q))).find(Boolean) : null);
      if (to) carryNote(doc, n.key, n.c, to.yt, [to.c, to.k], n.text);
      else left.push(n);
    }
    return left; // (nothing of the paragraph is left)
  };
  /** The same into a text kept as a value (a stash paragraph, an alternate): `text` is still the one that went. */
  const compose = (text: string, spans: readonly Span[], m: Merge, notes: NoteAt[] = [], r: Ids = [], by: (n: NoteAt) => number[] = () => []): { text: string; spans: Span[]; left: NoteAt[] } => {
    const f = formats(text, spans);
    const runs: Run[] = [];
    /** Where in the new text each of the footnotes is. */
    const at = new Map<NoteAt, number>();
    const len = () => runs.reduce((n, x) => n + x.t.length, 0);
    const add = (p: number) => {
      for (const x of m.put.get(p) ?? []) {
        for (const n of notes) {
          const [c, k] = n.p ?? n.c;
          if (c === x.c && k >= x.k && k < x.k + x.s.length) at.set(n, len() + k - x.k);
        }
        runs.push({ t: x.s, f: attrsFormat(x.a) });
      }
    };
    const cut = new Set(m.cut);
    add(-1);
    const index: number[] = [];
    for (let p = 0; p < text.length; p++) {
      index.push(len());
      for (const n of notes) if (placeIn(r, ...n.c) === p) at.set(n, len());
      if (!cut.has(p)) runs.push({ t: text[p], f: m.fmt.has(p) ? { ...f[p], ...attrsFormat(m.fmt.get(p)) } : f[p] });
      add(p);
    }
    const now = runs.map((r) => r.t).join('');
    const out = tidy(fromRuns(runs), now.length);
    // The footnotes: one already there gets its text, another one its character – or the nearest free one.
    const free = (i: number) => i >= 0 && i < now.length && !/[\s\ud800-\udbff]/.test(now[i]) && !out.some((x) => x.k === 'footnote' && x.s === i);
    const left: NoteAt[] = [];
    for (const n of notes) {
      if (!at.has(n)) for (const p of by(n).slice(0, 1)) at.set(n, index[p]);
      const fn = noteNow(doc, n.key, n.text);
      const has = fn && out.findIndex((x) => x.k === 'footnote' && x.n?.id === fn.id);
      if (!fn) continue;
      if (typeof has === 'number' && has >= 0) {
        out[has] = { ...out[has], n: fn };
        continue;
      }
      let [i, j] = [at.get(n) ?? 0, at.get(n) ?? 0];
      if (/[\ud800-\udbff]/.test(now[i] ?? '')) i = j = i + 1;
      while (i >= 0 && !free(i)) i--;
      while (j < now.length && !free(j)) j++;
      const to = i >= 0 ? i : j;
      if (to < now.length) out.push({ s: to, e: to + 1, k: 'footnote', n: fn });
      else left.push(n);
    }
    return { left, text: now, spans: tidy(out, now.length) };
  };

  /** The same words put away as another alternate too (#619: shown once, taken in as one): as if `e` had said where they went. */
  const alike = (e: Entry, id: string): Entry[] =>
    [...(byId.get(id) ?? [])].map((key) => known.get(key)!.e!).filter((x) => x.a === 1 && x.h === e.h && total(x.r) === total(e.r)).map((x) => ({ ...x, r: e.r, k: e.k }));
  /**
   * The text `e` threw away, taken in again since (`e.n`), written into and put away once more (#619): as if `e` had
   * thrown away that one – its characters by the ids they have in `e`.
   */
  const putAgain = (e: Entry, id: string): Entry[] => {
    const out: Entry[] = [];
    let last = e;
    for (let i = 0; i < 20 && last.n; i++) {
      const { r, n } = last;
      const q: Entry | undefined = [...(byId.get(id) ?? [])].map((key) => known.get(key)!.e!).find((x) => x.a === 1 && x.r.some(([c, from, len]) => n.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len)));
      if (!q) break;
      const ids: Ids = [];
      for (const [c, from, len] of q.r) for (let k = from; k < from + len; k++) {
        const p = placeIn(n, c, k);
        addId(ids, ...(p < 0 ? [c, k] as [number, number] : idAt(r, p)!), 1);
      }
      out.push((last = { ...q, r: ids, k: e.k }));
    }
    return out;
  };

  /** (Not known who wrote what: told rather than lost – by every such device the same record.) */
  const isOwn = (client: number) => anc.unknown || anc.isMine(`${client}:0`);
  /** … and that is known: only then the user is told of it. */
  const isMine = (client: number) => !anc.unknown && anc.isMine(`${client}:0`);

  /** (Thrown away more than once since the last read: one edit, one place for it.) */
  const isKept = (s: Shot, e: Entry): boolean => {
    const loose = s.run.filter((p) => unread(e, p.c, p.k + p.s.length - 1));
    const same = (o: Shot) => stableStringify([o.run, o.x]) === stableStringify([s.run, s.x]);
    return shots().some(([k, o]) => k.startsWith(`s${s.m}|`) && !o.told && (loose.length > 0 || same(o)) && loose.every((p) => o.run.some((q) => q.c === p.c && q.k <= p.k && q.k + q.s.length >= p.k + p.s.length)));
  };
  /** A paragraph that went after its text was thrown away, both heard of at once: two shots, as if one after the other. */
  const takeApart = () => {
    for (const [key, s] of shots()) {
      if (key.includes('|') || s.over !== undefined || s.told) continue;
      const before = [...(byMap.get(s.m) ?? [])].filter((k) => known.get(k)!.e!.a && clockOf(k) >= (s.sv[Number(k.split('|')[1])] ?? 0)).sort((a, b) => clockOf(a) - clockOf(b));
      for (const k of before) {
        const e = known.get(k)!.e!;
        const old = withoutNew(s, e);
        if (!anc.keptAt(`s${s.m}|${k}`) && isOf(s, e) && has(s, e) && !isKept(old, e)) anc.keepAt(`s${s.m}|${k}`, old);
      }
      const run = notThrown(s);
      if (total(run.map((p) => [p.c, p.k, p.s.length])) < total(s.run.map((p) => [p.c, p.k, p.s.length]))) anc.keepAt(key, { ...s, run });
    }
    // A footnote has one place (#631): it stayed in the paragraph when its text was cleared or written over, and went with
    // the first text put away as an alternate – or with the paragraph.
    const owners = new Map<string, string>();
    const list = shots().flatMap(([key, s]) => {
      const e = key.includes('|') ? known.get(key.slice(s.m.length + 2))?.e : null;
      return s.fn?.length && s.over === undefined && (e || !key.includes('|')) ? [{ key, s, e }] : [];
    });
    const rank = (x: (typeof list)[number], n: NoteAt) => (x.e ? (x.e.a === 1 && newNotes(x.s, x.e).includes(n) ? (n.p ? 1 : 0) : 3) : 2);
    for (const x of list) for (const n of x.s.fn!) {
      const k = `${x.s.m} ${n.key}`;
      const had = list.find((y) => y.key === owners.get(k));
      const than = had ? rank(had, had.s.fn!.find((y) => y.key === n.key)!) - rank(x, n) || clockOf(had.key) - clockOf(x.key) : 1;
      if (than > 0) owners.set(k, x.key);
    }
    for (const { key, s, e } of list) {
      // (Of several texts written over one after another each says it alike.)
      const fn = s.fn!.filter((n) => {
        const own = owners.get(`${s.m} ${n.key}`)!;
        return own === key || (!!e && e.a !== 1 && list.some((x) => x.key === own && x.e && x.e.a !== 1));
      });
      if (fn.length < s.fn!.length) anc.keepAt(key, { ...s, fn });
    }
  };
  /**
   * What of the paragraph `s` is no part of a text thrown away before it went (not read in between): that edit has a
   * shot of its own, it never goes into the new text.
   */
  const notThrown = (s: Shot): Piece[] => {
    readAll();
    const before = shots().flatMap(([key, o]) => {
      const e = key.startsWith(`s${s.m}|`) ? known.get(key.slice(s.m.length + 2))?.e : null;
      return e ? [{ e, run: o.run }] : [];
    });
    if (!before.length) return s.run;
    const isIn = (c: number, k: number) => before.some(({ e, run }) => unread(e, c, k) && run.some((p) => p.c === c && k >= p.k && k < p.k + p.s.length));
    return s.run.flatMap((p) => {
      const parts: Piece[] = [];
      for (let j = 0; j < p.s.length; j++) {
        if (isIn(p.c, p.k + j)) continue;
        const last = parts[parts.length - 1];
        if (last && last.k + last.s.length === p.k + j) last.s += p.s[j];
        else parts.push({ ...p, k: p.k + j, s: p.s[j] });
      }
      return parts;
    });
  };

  /** Whether the text `e` threw away is the one `s` shows – not an alternate taken in at the same time (#619). */
  const isOf = (s: Shot, e: Entry): boolean => !s.y || (e.o ? s.y === e.o : !switchBy(s.m, s.y));

  const look = (tr: Y.Transaction) => {
    if (!tr.local) {
      asked = true;
      marks = null; // (a mark may speak of characters that came only now – and so may a split)
      for (const m of partial) {
        splits.delete(m);
        crossed.add(m);
        marked = true;
      }
      partial.clear();
    }
    if (tr.local) {
      // This device's text of a paragraph, as a whole: a record about it tells no loose pieces. (Also what it merged: a
      // deletion that has not seen that has not seen the edit. Words only taken away change it too.)
      const from = tr.beforeState.get(doc.clientID) ?? 0;
      for (const [type] of tr.changed) {
        const yt: unknown = type;
        const m = paraOf(yt);
        if (!m || !(yt instanceof Y.Text) || m._item!.deleted || m._item!.id.clock >= (tr.beforeState.get(m._item!.id.client) ?? 0)) continue;
        let last = -1;
        for (const it of itemsOf(yt)) if (!it.deleted && it.id.client === doc.clientID && it.id.clock + it.length > from && it.content instanceof Y.ContentString) last = Math.max(last, it.id.clock + it.length - 1);
        const id = str(m.get('id'));
        const own = ownOf(id);
        if (last >= 0 && id) anc.keepAt(`t${id}`, { t: yt.toString(), w: { ...own?.w, [doc.clientID]: last } });
        else if (own && own.t !== yt.toString()) anc.keepAt(`t${id}`, { ...own, t: yt.toString() });
      }
      return;
    }
    if (!origins.includes(tr.origin) || ![...tr.beforeState.values()].some((n) => n > 0)) return;
    if (shots().length) marked = true;
    const keep = (key: string, s: Shot | null) => {
      if (s && !anc.keptAt(key)) anc.keepAt(key, s);
      marked = true;
    };
    // Paragraphs deleted: kept, unless the deletion says it knew everything.
    Y.iterateDeletedStructs(tr, tr.deleteSet, (it) => {
      const m = it instanceof Y.Item && it.parent === (engine.blocks as unknown) && it.content instanceof Y.ContentType ? it.content.type : null;
      if (!(m instanceof Y.Map)) return;
      const s = shoot(m as Y.Map<unknown>, tr);
      const list = s ? newTo(s) : [];
      if (s && (!list.length || list.some((e) => has(s, e) || withoutNew(s, e) !== s || passedOn(s, e)))) keep(`s${s.m}`, s);
    });
    // Characters go at once, what says why may still be on its way (updates come in any order): as it was before.
    const waiting = doc.store.pendingStructs !== null;
    // Alternates taken in at once (#619): the one shown here before, or one that came now, lost.
    for (const [type, keys] of tr.changed) {
      const t: unknown = type;
      if (!keys.has('text') || !(t instanceof Y.Map) || t.parent !== engine.blocks || !t._item || t._item.deleted) continue;
      const m = t as Y.Map<unknown>;
      const cur = m._map.get('text');
      for (let it: Y.Item | null = cur ?? null; it; it = it.left) {
        if (it === cur || !(lastOf(it) instanceof Y.Text) || !Y.isDeleted(tr.deleteSet, it.id)) continue;
        const key = switchBy(keyOf(m._item!.id), keyOf(it.id));
        if (!key || isOver(key)) continue;
        const isNew = it.id.clock >= (tr.beforeState.get(it.id.client) ?? 0);
        keepLost(key, shoot(m, tr, isNew ? it : undefined));
      }
    }
    if (waiting) {
      for (const [type] of tr.changed) {
        const yt: unknown = type;
        const m = paraOf(yt);
        if (!m || !(yt instanceof Y.Text) || m._item!.deleted || anc.keptAt(`sP${keyOf(m._item!.id)}`)) continue;
        if (itemsOf(yt).some((x) => x.deleted && Y.isDeleted(tr.deleteSet, x.id))) keep(`sP${keyOf(m._item!.id)}`, shoot(m, tr));
      }
      // (The text as a whole, the one taken in instead still on its way.)
      for (const [type, keys] of tr.changed) {
        const m: unknown = type;
        if (!keys.has('text') || !(m instanceof Y.Map) || m.parent !== engine.blocks || !m._item || m._item.deleted) continue;
        const it = m._map.get('text');
        if (it?.deleted && Y.isDeleted(tr.deleteSet, it.id)) keep(`sP${keyOf(m._item.id)}`, shoot(m as Y.Map<unknown>, tr));
      }
    }
    // Texts thrown away, their paragraph there.
    for (const key of tr.changed.get(pd() as unknown as Y.AbstractType<Y.YEvent<Y.AbstractType<unknown>>>) ?? []) {
      const e = key === null ? null : known.get(key)?.e ?? (readAll(), known.get(key)?.e);
      if (!key || !e?.a) continue;
      const [c, k] = mapOf(key).split(':').map(Number);
      const it = itemAt(c, k);
      const m = it && !it.deleted && it.content instanceof Y.ContentType ? it.content.type : null;
      const s = m instanceof Y.Map && m.parent === engine.blocks ? ((anc.keptAt(`sP${mapOf(key)}`) as Shot | undefined) ?? shoot(m as Y.Map<unknown>, tr)) : null;
      if (!s) continue;
      if (!isOf(s, e) || !has(s, e)) continue;
      const old = withoutNew(s, e);
      if (!isKept(old, e)) keep(`s${s.m}|${key}`, old);
    }
    if (!waiting) for (const [key] of anc.kept('sP')) anc.dropAt(key);
  };

  // ---------------------------------------------------------------- written here meanwhile

  /**
   * Written here (`base` -> `text`) into a paragraph gone from the document (its deletion not read yet).
   */
  const lost = (id: string, type: string, scene: string, base: string, text: string) => {
    const key = `sL${id}`;
    const had = anc.keptAt(key) as Shot | undefined;
    const over = had?.over !== undefined && had.text === base ? had.over : base;
    readAll();
    // As the deletion knew it: the characters are known, so the edit goes where they went.
    const at = [...(byId.get(id) ?? [])].sort((a, b) => clockOf(b) - clockOf(a)).find((k) => known.get(k)!.e!.h === valueHash(over) && total(known.get(k)!.e!.r) === over.length);
    const e = at === undefined ? undefined : known.get(at)!.e!;
    const s: Shot = { m: at === undefined ? 'L' : mapOf(at), id, type, scene, run: [], sv: {}, v: {}, at: Date.now(), over, text, ...(had?.told ? { told: had.told } : {}) };
    {
      const { p, oldEnd, newEnd } = textDiff(over, text);
      let n = 0;
      const ins = text.slice(p, newEnd);
      s.ins = ins.trim() !== '';
      const x: Ids = [];
      const typed = () => ins && s.run.push({ c: doc.clientID, k: 2 ** 40 + (Date.now() % 2 ** 40), s: ins });
      for (const [c, from, len] of e?.r ?? []) {
        for (let i = 0; i < len; i++, n++) {
          if (n === p) typed();
          if (n < p || n >= oldEnd) {
            // (Whole pieces: never half of an emoji alone.)
            const last = s.run[s.run.length - 1];
            if (last && last.c === c && last.k + last.s.length === from + i) last.s += over[n];
            else s.run.push({ c, k: from + i, s: over[n] });
          } else addId(x, c, from + i, 1);
        }
        s.sv[c] = Math.max(s.sv[c] ?? 0, from + len);
      }
      if (n === p) typed();
      if (x.length) s.x = x;
    }
    anc.keepAt(key, s);
    marked = true;
  };
  /** A collaborator's text (synopsis), not read yet, of the paragraph `m` deleted here: told by this device. */
  const dropped = (m: Y.Map<unknown> | null, id: string, type: string, scene: string, text: string, field: 'text' | 'synopsis' = 'text') => {
    if (!text.trim()) return;
    readAll();
    // (No map: written here into one whose deletion is not read yet.)
    engine.addRecords(new Map(tell(id, type, scene, field, text, m?._item ? keyOf(m._item.id) : [...(byId.get(id) ?? [])].join())));
  };

  /**
   * The record of a plot line / dual mark set on a line that is no more (#624) – in words and with the value as a
   * merge of files has it (D-218); `text` = the line's text, `by` = which deletion.
   */
  const setting = (id: string, type: string, scene: string, text: string, field: Setting, v: string, by: string): [string, string] => {
    const value = field === 'dual' ? 'ano' : v;
    const { id: rid, state: _s, ...rec } = deletedRecord({ col: 'blocks', item: id, field }, null, value, `${by}:${valueHash(value)}`);
    const head = type !== 'scene' && scene ? [{ id: '', type: 'scene', text: scene } as Block] : [];
    return [rid, stableStringify({ ...rec, kept: lineLabel([...head, { id, type, text } as Block], id, field) })];
  };
  /** Set by this device's user and not carried over: told on the screen, once (`notCarried`). */
  const missed = new Map<string, { id: string; field: Setting }>();
  const miss = (id: string, field: Setting) => void missed.set(`${field}|${id}`, { id, field });
  /** One set over a deletion not read yet (`m` = null: by this user), or a collaborator's one not read yet deleted here. */
  const droppedSetting = (m: Y.Map<unknown> | null, id: string, type: string, scene: string, text: string, field: Setting, v: string) => {
    if (!v || (field === 'dual' && type !== 'character')) return;
    readAll();
    if (!m) miss(id, field);
    engine.addRecords(new Map([setting(id, type, scene, text, field, v, m?._item ? keyOf(m._item.id) : [...(byId.get(id) ?? [])].join())]));
  };
  const notCarried = (): { id: string; field: Setting }[] => {
    const list = [...missed.values()];
    missed.clear();
    return list;
  };

  // (One withdrawn because the paragraph was back, not by the user: told again under another id – the same one on every
  // device, as the records of `overwrites`.)
  const idNow = (id: string): string => {
    for (let n = 0; n < 50 && doc.getMap('cgone').has(id) && doc.getMap(MERGED_MAP).has(`x:${id}`); n++) id = conflictId([id, 'again']);
    return id;
  };
  /** A record withdrawn, not by the user. */
  const withdrawn = (id: string) => {
    doc.getMap('conflicts').delete(id);
    doc.getMap<string>('cgone').set(id, '{}');
    doc.getMap<string>(MERGED_MAP).set(`x:${id}`, '1');
  };
  /** Footnotes of a paragraph that is no more, which its deletion or whoever wrote them did not know: told by this device. */
  const droppedNotes = (id: string, list: readonly { id: string; text: string }[]) => {
    readAll();
    const by = [...(byId.get(id) ?? [])].map(mapOf).sort().pop() ?? '';
    // (Told already with that text – deleted, taken back and deleted again: this one in its place, that one may be being
    // withdrawn by who saw it back.)
    const conflicts = doc.getMap<string>('conflicts');
    const again = new Map<string, string>();
    for (const [id, raw] of [...conflicts.entries()]) {
      const x = str(raw).includes('"footnote"') && !doc.getMap('cres').has(id) ? obj(raw) : null;
      const item = (x?.place as { item?: unknown } | undefined)?.item;
      if (x?.kind !== 'deleted' || !list.some((n) => n.id === item && n.text === x.other)) continue;
      withdrawn(id);
      again.set(`${str(item)} ${str(x.other)}`, id); // (under the id whoever told it comes to as well)
    }
    engine.addRecords(new Map(list.map((n) => {
      const { id: rid, state: _s, ...rec } = deletedRecord({ col: 'footnote', item: n.id, field: 'text' }, n, n.text, `${by}:${valueHash(n.text)}`);
      return [idNow(again.get(`${n.id} ${n.text}`) ?? rid), stableStringify(rec)] as [string, string];
    })));
  };

  // ---------------------------------------------------------------- on the next read

  /** The records of a text written into a deleted paragraph (a long one in several parts); `by` = which deletion. */
  const tell = (id: string, type: string, scene: string, field: string, text: string, by: string): [string, string][] => {
    const at = new Date().toISOString();
    const parts: string[] = [];
    for (let from = 0; from < text.length; from += parts[parts.length - 1].length) parts.push(clipText(text.slice(from), CONFLICT_LIMITS.value));
    const n = parts.length;
    return parts.map((part, i): [string, string] => {
      const { id: rid, state: _s, ...rec } = deletedRecord({ col: 'blocks', item: id, field }, { type, scene }, part, `${by}:${valueHash(text)}${n > 1 ? `:${i}` : ''}`, at);
      if (n > 1) rec.kept += ` (část ${i + 1} z ${n})`;
      return [rid, stableStringify(rec)];
    });
  };

  /** The merging leaves nothing in an alternate (`alt`) of a paragraph: what was put away or written there is told, unless it is somewhere (`tellLeft`). */
  const emptied = (item: string, type: string, alt: string, texts: readonly string[], words?: string[]) => {
    for (const t of texts) if (t.trim()) for (const [id, rec] of tell(item, type, '', 'text', t, alt)) unlisted.set(id, { raw: rec, at: Date.now(), ...(words ? { words, alt, ver: altVer(alt) } : {}) });
  };
  /** The version of an alternate there is now (also of one deleted). */
  const altVer = (alt: string): string => {
    const it = doc.getMap('alt')._map.get(alt);
    return it ? verOf(it) : '';
  };
  /** Whether who wrote (or deleted) the alternate as it is now had seen its version `ver`. */
  const altSaw = (alt: string, ver: string): boolean => {
    const [c, k] = ver.split(':').map(Number);
    const last = doc.getMap('alt')._map.get(alt);
    // (Versions written one after another are one item, once written over: which of them was seen says the clock.)
    for (let at: Y.ID | null = last ? Y.createID(last.id.client, last.id.clock + last.length - 1) : null; at; ) {
      const it: Y.Item | null = itemAt(at.client, at.clock);
      if (it && c === at.client && k >= it.id.clock && k <= at.clock) return true;
      at = it?.origin ?? null;
    }
    return false;
  };
  /** The pieces `written` into a text, each with the whole words it is in (what is no word is not looked for). */
  const wordsOf = (run: readonly Piece[], written: readonly Piece[]): string[] => {
    const all = run.map((p) => p.s).join('');
    const letter = (c: string | undefined) => !!c && /[\p{L}\p{N}]/u.test(c);
    const out = new Set<string>();
    let at = 0;
    for (const p of run) {
      let [from, to] = [at, (at += p.s.length)];
      if (!written.includes(p)) continue;
      while (letter(all[from]) && letter(all[from - 1])) from--;
      while (letter(all[to - 1]) && letter(all[to])) to++;
      const t = wellFormed(all.slice(from, to)).trim();
      if (/[\p{L}\p{N}]/u.test(t)) out.add(t);
    }
    return [...out];
  };

  /** New texts of footnotes deleted meanwhile by someone who did not know them (#631), since when known here. */
  const unseenTexts = new Map<string, number>();
  const deleted = goneNotes(doc);
  const learnNote = (key: string) => {
    if (unseenTexts.has(key) || !unseenText(doc, key)) return;
    unseenTexts.set(key, Date.now());
    marked = true;
  };
  // (Left there from before this session – by an older version, too: only the one who wrote it tells it, opening a document
  // writes nothing for others.)
  const learnOwn = (key: string) => {
    const x = unseenText(doc, key);
    if (x && isMine(x.client)) learnNote(key);
  };
  for (const map of deleted.maps) map.observe((ev, tr) => ev.keysChanged.forEach([...tr.beforeState.values()].some((n) => n > 0) ? learnNote : learnOwn));
  /** A footnote, its text or a record of one came or went: one told may be somewhere again (Zpět, a paragraph moved meanwhile, #631). */
  let recheck = false;
  for (const map of [deleted.anchors, ...deleted.maps, doc.getMap('conflicts'), doc.getMap('sblk'), doc.getMap('alt')]) map.observe((ev, tr) => {
    if (!(map === doc.getMap('conflicts') && [...ev.keysChanged].every((id) => isBesides(String(id)))) && [...tr.beforeState.values()].some((n) => n > 0)) recheck = true;
  });
  /** `<id> <text>` of the footnotes shown in the script, in the stash and in alternates put away by a switch. */
  const notesThere = (): Set<string> => {
    const there = new Set<string>();
    const add = (n: { id: string; text: string } | undefined) => void (n && there.add(`${n.id} ${n.text}`));
    for (const [yt, list] of noteIndex(doc)) if (yt.length) for (const x of list) add(x.n);
    const ids = new Set(engine.blocks.toArray().map((m) => (m instanceof Y.Map ? str(m.get('id')) : '')));
    for (const col of ['sblk', 'alt']) for (const [id, raw] of doc.getMap<string>(col).entries()) {
      const x = str(raw).includes('"footnote"') && !(col === 'sblk' && ids.has(id)) ? obj(raw) : null;
      if (x && isAway(col, id, x)) for (const m of cleanSpans(x.fm, str(x.text).length)) add(m.n);
    }
    return there;
  };
  /** The records of deleted footnotes that stand with that very text in the script, the stash or an alternate: withdrawn. */
  const withdraw = (): boolean => {
    if (!recheck) return false;
    recheck = false;
    const wrote = takeBack();
    const conflicts = doc.getMap<string>('conflicts');
    const told = [...conflicts.entries()].flatMap(([id, raw]) => {
      const x = str(raw).includes('"footnote"') ? obj(raw) : null;
      const at = x?.place as { col?: unknown; item?: unknown } | undefined;
      return x?.kind === 'deleted' && at?.col === 'footnote' && !doc.getMap('cres').has(id) ? [{ id, is: `${str(at.item)} ${str(x.other)}` }] : [];
    });
    if (!told.length) return wrote;
    const there = notesThere();
    // (One in a cleared text: shown as soon as something is written there.)
    if ([...noteIndex(doc)].some(([yt, list]) => !yt.length && list.some((x) => told.some((y) => y.is === `${x.n.id} ${x.n.text}`)))) recheck = true;
    const gone = told.filter((x) => there.has(x.is));
    for (const { id } of gone) withdrawn(id);
    return wrote || gone.length > 0;
  };
  let looked = false;
  /** The deletion holds, the text is in the list: told by the device that wrote it, not heard of for a while by another one. */
  const tellTexts = (): boolean => {
    let wrote = false;
    for (const [key, since] of unseenTexts) {
      const x = unseenText(doc, key);
      if (x?.text && !isOwn(x.client) && Date.now() - since <= LATE_MS) {
        marked = true;
        due = Math.min(due, since + LATE_MS + 1);
        continue;
      }
      unseenTexts.delete(key);
      if (!x) continue;
      if (x.text) {
        const { id, state: _s, ...rec } = deletedRecord({ col: 'footnote', item: x.id, field: 'text' }, x, x.text, `${key}:${valueHash(x.text)}`);
        engine.addRecords(new Map([[id, stableStringify(rec)]]));
      }
      forgetText(doc, key);
      wrote = true;
    }
    return wrote;
  };

  /** Inside a transaction of the engine; true = something written. */
  const settle = (): boolean => {
    const notes = links.mergeNotes();
    const wrote = settleAll();
    if (wrote) merged = true;
    return withdraw() || wrote || notes;
  };
  const settleAll = (deep = 0): boolean => {
    if (!looked) {
      looked = true;
      deleted.keys().forEach(learnOwn);
    }
    if (!marked && Date.now() < due) return false;
    marked = false;
    due = Infinity;
    let wrote = false;
    readAll();
    // The same characters put in by two devices: those of the lowest client stay.
    const twice = new Map<string, { at: [number, number]; stays: [number, number] }>();
    for (const list of copies().list.values()) {
      if (list.length < 2) continue;
      // (Only those still there, each place once: a copy moved on is the same one.)
      const at = new Map<string, [number, number]>();
      // (By the way each came there: one put in elsewhere again stands where the one it is of stood. Put in again by two
      // at once, the two are chosen from – where that one went is said by both, in no order, #772.)
      const ways = list.map((x) => ({ x, way: wayOf(x) }));
      for (const { x: [c, k], way } of ways.sort((x, y) => byWay(x.way, y.way))) {
        const x = alive(c, k);
        if (x && (x.c !== c || x.k !== k) && ways.some((y) => y.x[0] === x.c && y.x[1] === x.k && y.way.length > way.length && way.every((z, i) => z.join() === y.way[i].join()))) continue;
        if (x && !at.has(`${x.c}:${x.k}`)) at.set(`${x.c}:${x.k}`, [x.c, x.k]);
      }
      const [stays, ...rest] = at.values();
      const home = rest.length ? paraOf(spot(...stays)?.yt) : null;
      for (const x of rest) {
        // (In two copies of one paragraph, not read yet: the engine makes one of them, words gone from one would be an edit, #772.)
        const other = paraOf(spot(...x)?.yt);
        if (home && other && home !== other && home.get('id') === other.get('id')) continue;
        twice.set(x.join(':'), { at: x, stays });
      }
    }
    // The same characters taken elsewhere by two people at once (`splitsOf`): they stay in the first place
    // where they still are. (Only a second one goes, never the last: who deleted the first is not known.)
    for (const m of crossed) {
      const list = splitsOf(m);
      if (list.length < 2) continue;
      const [src, ids]: [Ids, Ids] = [[], []];
      const from = new Set<Y.Text>();
      for (const id of new Set(list.slice(1).flatMap((x) => [...x.went.keys()]))) {
        const to = placesOf(list, id);
        if (to.length < 2) continue;
        const at = new Map<string, [number, number]>();
        for (const c of to) {
          const x = alive(...c);
          if (x) at.set(`${x.c}:${x.k}`, [x.c, x.k]);
        }
        const [stays, ...rest] = at.values();
        for (const x of rest) {
          twice.set(x.join(':'), { at: x, stays });
          addId(src, ...(id.split(':').map(Number) as [number, number]), 1);
          addId(ids, ...x, 1);
          const yt = spot(...x)?.yt;
          if (yt) from.add(yt);
        }
      }
      // (Of a text taken back: the one that stays may be cut by somebody who does not know that, #703.)
      const back = list.filter((x) => isBack(known.get(x.key)!.e!)).length;
      const p = back && back < list.length ? paraOf([...from][0]) : null;
      if (p) hold(`${m}|${ids[0].join()}`, { m, id: known.get(list[0].key)!.e!.i, type: str(p.get('type')), scene: '', col: 'blocks', item: str(p.get('id')), text: [...from].map((yt) => yt.toString()).join(''), ids, src });
    }
    // (A scene left out by several people at once: one „OMITTED“ of those that stay, of the lowest client, #778.)
    for (const m of crossed) {
      const yt = mapAt(m)?.get('text');
      if (mapAt(m)?.get('type') !== 'scene' || !(yt instanceof Y.Text)) continue;
      const text = yt.toString();
      const left = text.length > OMITTED.length ? each(idsOf(yt)).map((id, i) => ({ id, s: text[i] })).filter((x) => !twice.has(x.id.join(':'))) : [];
      // (Also beside what somebody else wrote into the heading: that goes to the stash, or it stays.)
      const words = [...left.map((x) => x.s).join('').matchAll(new RegExp(OMITTED, 'g'))].map((x) => left.slice(x.index, x.index + OMITTED.length).map((y) => y.id)).sort(([a], [b]) => a[0] - b[0] || a[1] - b[1]);
      // (Written twice by one device, it is that person's text.)
      for (const w of words.slice(1)) if (w[0][0] !== words[0][0][0]) w.forEach((at, i) => twice.set(at.join(':'), { at, stays: words[0][i] }));
    }
    crossed.clear();
    if (twice.size) {
      // (A footnote on one that goes stands on the one that stays.)
      for (const n of notesAt(doc, (c) => twice.has(c.join(':')))) {
        const to = spot(...twice.get(n.c.join(':'))!.stays);
        if (to) carryNote(doc, n.key, n.c, to.yt, [to.c, to.k], n.text);
      }
      if (erase([...twice.values()].map((x) => x.at))) wrote = true;
    }
    if (tellTexts()) wrote = true;
    if (settleLost()) wrote = true;
    takeApart();
    const all = shots();
    if (!all.length) return wrote;
    const live = new Map<string, Y.Map<unknown>>();
    for (const m of engine.blocks.toArray()) if (m instanceof Y.Map && str(m.get('id')) && !live.has(str(m.get('id')))) live.set(str(m.get('id')), m as Y.Map<unknown>);
    for (const [key, s] of all) if (settleOne(key, s, live)) wrote = true;
    // (An alternate that lost where its paragraph was moved to.)
    if (deep < 3 && anc.kept('sV').length && settleAll(deep + 1)) wrote = true;
    return wrote;
  };

  const settleOne = (key: string, shot: Shot, live: ReadonlyMap<string, Y.Map<unknown>>): boolean => {
    const conflicts = doc.getMap<string>('conflicts');
    let wrote = false;
    // (A footnote shown in an alternate that lost, of the text put away before it: it goes with that one, #631.)
    const s: Shot = key.startsWith(`s${shot.m}|v`) && shot.fn?.some((n) => n.lone) ? { ...shot, fn: shot.fn.filter((n) => !n.lone) } : shot;
    /** Records this very step says are needed: never withdrawn by it (a footnote's told before, #631). */
    const needed = new Set<string>();
    const set = (list: [string, string][]) => {
      const recs = list.map(([id, rec]): [string, string] => [idNow(id), rec]);
      for (const [id] of recs) needed.add(id);
      const fresh = recs.filter(([id]) => !conflicts.has(id) && !doc.getMap('cgone').has(id));
      if (!fresh.length) return;
      engine.addRecords(new Map(fresh));
      wrote = true;
    };
    /** `anew` = told in another record by this very step, as it is now: no text of these is missing. */
    const drop = (ids: readonly string[] = [], anew = false) => {
      for (const id of ids) {
        // (Nor one another edit of the paragraph has told: a footnote that went on with it.)
        if (!conflicts.has(id) || needed.has(id) || shots().some(([k, o]) => k !== key && o.told?.includes(id))) continue;
        if (!anew) unlisted.set(id, { raw: str(conflicts.get(id)), at: Date.now() });
        conflicts.delete(id);
        doc.getMap<string>('cgone').set(id, '{}');
        doc.getMap<string>(MERGED_MAP).set(`x:${id}`, '1');
        wrote = true;
      }
    };
    const end = () => {
      anc.dropAt(key);
      return wrote;
    };
    /** A record of the text of a deleted paragraph. */
    const isDeleted = (raw: unknown): boolean => {
      const x = obj(raw);
      return x?.kind === 'deleted' && (x.place as { col?: unknown } | undefined)?.col === 'blocks';
    };
    // Resolved or deleted by the user: decided.
    // (Not one withdrawn because its footnote stands somewhere again, the others still told: `withdraw`.)
    const missing = (s.told ?? []).filter((id) => !conflicts.has(id));
    if (s.told?.some((id) => doc.getMap('cres').has(id)) || (missing.length > 0 && (missing.length === s.told!.length || missing.some((id) => !doc.getMap(MERGED_MAP).has(`x:${id}`))))) return end();
    const [mc, mk] = s.m === 'L' ? [-1, -1] : s.m.split(':').map(Number);
    const it = mc < 0 ? null : itemAt(mc, mk);
    const there = !!it && !it.deleted;
    const thrown = key.includes('|');
    /** An alternate taken in that lost (#619). */
    const lostKey = key.startsWith(`s${s.m}|v`) ? key.slice(s.m.length + 3) : null;
    if (lostKey && !known.get(lostKey)?.e?.s) return end();
    const after = lostKey ? [asThrown(lostKey, s.to)] : s.over === undefined ? newTo(s).filter((e) => !!e.a === thrown) : entriesOf(s.m);
    const list = after.filter((e) => (!thrown || e.a) && has(s, e));
    const passed = !thrown && !s.told && !s.passed && s.over === undefined ? after.map((e) => passedOn(s, e)).find(Boolean) : null;
    if (passed) {
      const to = `s${passed.m}${anc.keptAt(`s${passed.m}`) ? `+${s.m}` : ''}`;
      anc.keepAt(to, passed);
      if (settleOne(to, passed, live)) wrote = true;
      if (!list.length) return end();
      // (Something else of it is new too: that goes on from here.)
      s.passed = true;
      anc.keepAt(key, s);
    }
    if (!list.length && s.over === undefined) {
      if (after.length) return end();
      // What the deletion knew comes later – or was let go of (very many deletions since): only how far it had seen.
      const [waiting, k] = [doc.store.pendingStructs !== null, evicted(s.m)];
      if (waiting && Date.now() - s.at < WAIT_MS) {
        due = Math.min(due, s.at + WAIT_MS);
        return wrote;
      }
      const gone: Entry = { i: s.id, d: 0, r: [], h: '', k: k ?? {}, v: {}, u: true, ...(thrown ? { a: 2 as const } : {}) };
      if ((!waiting && !k) || !has(s, gone)) return end();
      list.push(gone);
    }
    // Which of them threw away the text the edit is in: the one with the characters around it.
    // (Typed on at once: the words known there and those that are not may be one piece.)
    const near = (e: Entry): boolean => s.run.some((p, i) => unread(e, p.c, p.k) && [s.run[i - 1], s.run[i + 1]].some((x) => x && [0, x.s.length - 1].some((j) => placeIn(e.r, x.c, x.k + j) >= 0)))
      || s.run.some((p) => !unread(e, p.c, p.k) && unread(e, p.c, p.k + p.s.length - 1) && placeIn(e.r, p.c, e.k[p.c] - 1) >= 0)
      || s.run.some((p) => Object.values(p.f ?? {}).some(([, c, k]) => unread(e, c, k)) && placeIn(e.r, p.c, p.k) >= 0)
      || (s.x ?? []).some(([c, from, len]) => e.r.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len));
    const lives = (e: Entry) => !!e.n?.length && !!spot(...idAt(e.n, 0)!);
    // (First those that name the very text that was here.)
    const named = thrown && s.y ? list.filter((x) => x.o === s.y && near(x)) : [];
    const found = named.find(lives) ?? named[0] ?? list.find((x) => near(x) && lives(x)) ?? list.find(near) ?? list.find(lives) ?? list.find((x) => !x.a) ?? list[0];
    const twins = thrown && !lostKey && found?.a === 1 && found.s && found.r.length ? alike(found, s.id) : [];
    const e = twins.length && !lives(found) && !doc.getMap('alt').has(found.s!.p ?? '') ? twins.find(lives) ?? found : found;
    // (What someone else wrote is told by their device; not heard of from it for a while, by this one.)
    const late = Date.now() - s.at > LATE_MS;
    const may = (client: number) => late || isOwn(client);
    const written = s.run.filter((p) => p.s.trim() && (s.over !== undefined ? p.k >= 2 ** 40 : unread(e, p.c, p.k + p.s.length - 1)));
    const mine = ownOf(s.id);
    const text = s.text ?? (mine && Object.entries(mine.w).some(([c, k]) => unread(e, Number(c), k)) && written.every((p) => mine.t.includes(p.s.trim())) ? mine.t : s.run.map((p) => p.s).join(''));
    const heard = () => !s.told && mergeRecords(doc).some(([, raw]) => {
      const x = obj(raw);
      return (x?.place as { item?: unknown } | undefined)?.item === s.id && written.every((p) => str(x?.other).includes(p.s.trim()));
    });
    const IN_TEXT = `w:${s.m}|text|`;
    /** Whether all that was written there was put into a text kept as a value by another device (a mark: its last character, how many). */
    const isPut = (): boolean => {
      const ranges: Ids = [];
      for (const [k, raw] of written.length ? pd().entries() : []) {
        const n = k.startsWith(IN_TEXT) ? obj(raw)?.n : null;
        const [c, last] = k.slice(IN_TEXT.length).split(':').map(Number);
        if (count(n) && count(c) && count(last) && n > 0 && n <= last + 1) ranges.push([c, last + 1 - n, n]);
      }
      return written.length > 0 && written.every((p) => [...p.s.split('').keys()].every((j) => !unread(e, p.c, p.k + j) || within(ranges, p.c, p.k + j)));
    };
    // (The text the other one had, typed again; or put in by another device already: nothing to tell.)
    // (Of a split or a text taken back that stands nowhere any more: it is here only.)
    const nowhere = !!e?.a && !!e.n && !each(e.r).some((_, p) => alive(...nowAt(s.m, e, p)));
    const same = !!e && !s.told && ((!nowhere && valueHash(text) === e.h && valueHash(s.run.map((p) => p.s).join('')) === e.h)
      || (s.over === undefined && written.length > 0 && written.every((p) => Array.from(p.s).length > 0 && [...p.s.split('').keys()].every((j) => !unread(e, p.c, p.k + j) || had(e, p.c, p.k + j)))));
    let own = !same && (s.over !== undefined ? !!s.ins : written.some((p) => isOwn(p.c)) || (late && written.length > 0 && !heard()));
    /** Deleted and back here, and cut there by one who did not know that (#703): also a word whose letters are there elsewhere. */
    const isCutOut = (texts: string[]) => !texts.some((x) => x.includes(text)) && cutsOf(s.m).some(([, y]) => y.c.some(([c, from, len]) => (s.x ?? []).some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len)) && written.some((p) => isOwn(p.c) && p.k + p.s.length > (y.k[p.c] ?? 0)));
    const tellBesides = (col: string, item: string, kept: string) => {
      const field = col === 'stash' ? 'heading' : 'text';
      const recs = Math.max(text.length, kept.length) > CONFLICT_LIMITS.value ? tell(s.id, s.type, s.scene, field, text, key) : [conflictRecord({ kind: 'value', place: { col, item, field }, kept, other: text }, new Date().toISOString())];
      const fresh = isTold([s.id, item], text) ? [] : recs.map(([id, rec]): [string, string] => [besides(conflictId([id, s.m])), rec]).filter(([id]) => !conflicts.has(id) && !doc.getMap('cgone').has(id));
      engine.addRecords(new Map(fresh));
      if (fresh.length) wrote = true;
    };
    const wait = () => {
      marked = true;
      due = Math.min(due, s.at + LATE_MS + 1);
      return wrote;
    };
    // Moved by one who had not seen the alternate taken in here (#619): taken in there – or it lost there to another one.
    const mineIn = !thrown && s.y ? switchBy(s.m, s.y) : null;
    const dst = mineIn && e && !e.u && e.o !== s.y ? live.get(s.id) : undefined;
    // (Joined to a neighbour, put into the stash or deleted with the version before: never both of them in one text there –
    // the one taken in here is an alternate.)
    let replayed: string | null = null;
    let gaveWay = !!mineIn && !!e && !e.u && e.o !== s.y && !live.has(s.id);
    if (mineIn && e && dst) {
      const other = switchOn(dst);
      const holds = e.n && [...Array(total(e.n)).keys()].some((p) => paraOf(alive(...idAt(e.n!, p)!)?.yt) === dst);
      // (What was moved is the text taken away here, not another alternate taken in at the same time.)
      const x = putAway(mineIn, e.o);
      if (!x || other || knew(e, mineIn) || !(holds || (!e.r.length && !String(dst.get('text') ?? '')))) gaveWay = true;
      else {
        replayed = replay(mineIn, s, dst, x, e);
        if (replayed) wrote = true;
      }
    }
    const m = e && mergeOf(s, e);
    // Thrown away: where the paragraph is now with its new text (it may have moved on since).
    const on = thrown && !there ? live.get(s.id) : undefined;
    const away = thrown && !there && !on ? obj(doc.getMap<string>('sblk').get(s.id)) : null;
    const homeText = () => (there ? textOf(mc, mk) : on ? String(on.get('text') ?? '') : wellFormed(str(away?.text)));
    const home = thrown && (there || on || away) ? { col: away ? 'sblk' : 'blocks', text: homeText() } : null;
    const asItWas = !!away && !!e && valueHash(wellFormed(str(away.text))) === e.h;
    /** Whether anything is written there beside the edit itself (its letters go from there, `clear`). */
    const hasText = (): boolean => {
      const c = there ? it.content : null;
      const yt = c instanceof Y.ContentType && c.type instanceof Y.Map ? (c.type as Y.Map<unknown>).get('text') : null;
      if (!(yt instanceof Y.Text)) return !!home?.text;
      return idsOf(yt).some(([c, from, len]) => Array.from({ length: len }, (_, i) => from + i).some((k) => !unread(e, c, k) || !s.run.some((p) => p.c === c && k >= p.k && k < p.k + p.s.length)));
    };
    // The other way round: written over here, moved there with an edit not seen here. The new text goes there, all of the
    // other one into the list.
    const over = e && m && !thrown ? entriesOf(s.m).filter((x) => x.a && !x.n && e.r.some(([c, from, len]) => x.r.some(([c2, from2, len2]) => c === c2 && from < from2 + len2 && from2 < from + len)) && !s.run.some((p) => placeIn(x.r, p.c, p.k) >= 0)) : [];
    const stands = (p: number) => (e?.n ? alive(...idAt(e.n, p)!) : null);
    const first = over.length && e?.n ? [...Array(total(e.n)).keys()].find(stands) : undefined;
    const dest = first === undefined ? null : paraOf(stands(first)!.yt);
    if (over.length && !dest && !doc.getMap('sblk').has(s.id)) over.length = 0;
    const theirs: number[] = [];
    /** All of the text there, also what was typed into it after the move (joined to a neighbour: its part, from its first to its last character). */
    let whole: [number, number][] = [];
    let was = '';
    if (over.length) {
      let n = 0;
      for (const [c, from, len] of e!.r) for (let k = from; k < from + len; k++, n++) if (over.every((x) => unread(x, c, k)) && !s.run.some((p) => p.c === c && k >= p.k && k < p.k + p.s.length)) theirs.push(n);
      // (What a split took on from there stays: only the text the new one takes the place of is told.)
      if (dest) theirs.splice(0, theirs.length, ...theirs.filter((p) => stands(p)?.yt === dest.get('text')));
      if (dest) {
        const yt = dest.get('text') as Y.Text;
        const added = new Set(theirs);
        const there = [...Array(n).keys()].map((p) => ({ p, x: stands(p) })).filter(({ x }) => x?.yt === yt);
        // (Joined to it by the other one and read here after it was written over: no part of the old text, it stays.)
        const kept = new Set(there.filter(({ p }) => within(s.run.map((x): Ids[number] => [x.c, x.k, x.s.length]), ...idAt(e!.r, p)!)).map(({ x }) => `${x!.c}:${x!.k}`));
        const old = there.filter(({ p, x }) => !added.has(p) && !kept.has(`${x!.c}:${x!.k}`));
        // (Its old text still stands there: nobody put the new one in yet.)
        if (old.length) {
          whole = idsOf(yt).flatMap(([c, from, len]) => Array.from({ length: len }, (_, i): [number, number] => [c, from + i]));
          if (str(dest.get('id')) !== s.id) {
            const part = new Set(there.map(({ x }) => `${x!.c}:${x!.k}`));
            const isPart = whole.map((c) => part.has(c.join(':')));
            whole = whole.slice(isPart.indexOf(true), isPart.lastIndexOf(true) + 1);
          }
          whole = whole.filter((c) => !kept.has(c.join(':')));
          if (whole.length > old.length) was = yt.toString();
        } else {
          // (Put in with an earlier edit of it, a split: the rest there took nobody's place.)
          theirs.length = 0;
        }
      }
      m!.cut = [...new Set([...m!.cut, ...theirs])].sort((a, b) => a - b);
    }
    /** `was` = the text with the edit there, before the new one took its place. */
    const tellOver = (col: string, item: string, was: string, now: string) => {
      if (was === now) return;
      const [, rec] = conflictRecord({ kind: 'value', place: { col, item, field: 'text' }, kept: now, other: was }, new Date().toISOString());
      set([[conflictId(['over', s.m, valueHash(was)]), rec]]);
    };
    // A footnote written into it is no text of the paragraph. (`others`: someone else's edit only – their device has the
    // time to tell it.)
    const notes: [string, string][] = [];
    /** Of which footnote each of the records is. */
    const noteOf = new Map<string, { id: string; text: string }>();
    let others = !same && !own && !late && s.over === undefined && written.length > 0;
    // (Of a text thrown away: the footnote stays in the paragraph, at the nearest place – unless nothing is written there.)
    const noteRecord = (x: NoteAt): [string, string][] => {
      const n = noteNow(doc, x.key, x.text);
      if (!n) return [];
      const { id, state: _s, ...rec } = deletedRecord({ col: 'footnote', item: n.id, field: 'text' }, n, n.text, `${s.m}:${valueHash(n.text)}`);
      return [[id, stableStringify(rec)]];
    };
    // (In the stash: it stands there already with this text, or the shot of the paragraph's going puts it there.)
    const inStash = (x: Record<string, unknown>, n: { id: string; text: string } | null | undefined) => !!n && cleanSpans(x.fm, str(x.text).length).some((y) => y.k === 'footnote' && y.n?.id === n.id && y.n.text === n.text);
    const goesOn = (x: NoteAt) => {
      const o = anc.keptAt(`s${s.m}`) as Shot | undefined;
      return !!o && !o.told && !!o.fn?.some((y) => y.key === x.key);
    };
    // (One with no place any more – only its text is new, put away with its alternate – stays nowhere, #631.)
    const placed = placedNotes(doc);
    const isPlaced = (key: string) => placed.has(key.split('~')[0]);
    const inPlace = !!home && !away && hasText();
    const untold = !e || asItWas ? [] : newNotes(s, e).filter((x) => inPlace ? !isPlaced(x.key) : !away || !(inStash(away, noteNow(doc, x.key, x.text)) || goesOn(x)));
    const standing = untold.length && missing.length ? notesThere() : null;
    for (const x of untold) {
      const now = noteNow(doc, x.key, x.text);
      if (!now) continue;
      const is = `${now.id} ${now.text}`;
      if (standing?.has(is) && !s.back?.includes(is)) s.back = [...(s.back ?? []), is];
      if (s.back?.includes(is)) continue;
      // (Who wrote what is not known there: the footnote, or only its text.)
      if (!may((unread(e, ...x.by) ? x.by : x.textBy!)[0])) {
        others ||= !own;
        continue;
      }
      for (const r of noteRecord(x)) {
        notes.push(r);
        noteOf.set(r[0], now);
      }
    }
    /** What was put elsewhere (told) goes from the text it was written into, if that one is there. */
    const clear = (all: boolean, applied = false) => {
      if (!home) return;
      const ids: [number, number][] = [];
      // (One written here again for a character the other one had was put nowhere: it stays, or `settle` takes it.)
      // (Of a text written over there the other one has none: they go too.)
      const stands = (c: number, k: number) => !e?.n || !m?.same.has(`${c}:${k}`);
      // (Put in here before, by another device now also where the others are: which of the two stays is for `settle` to
      // say – this one may have been moved on, and there the other one is the second copy. The other one gone already
      // and nothing written by `apply` (`applied`): it was that choice that took it, this one is the last.)
      const { root, list } = copies();
      const chosen = (c: number, k: number) => {
        const key = `${c}:${k}`;
        if (root(key) === key || m?.done.has(key)) return true;
        const at = alive(c, k);
        if (!at) return true;
        if (!(list.get(root(key)) ?? []).map((x) => alive(...x)).some((x) => !!x && !(x.c === at.c && x.k === at.k))) return !applied;
        marked = true;
        due = Math.min(due, Date.now() + 1); // (that choice is made at once, not when somebody writes)
        return false;
      };
      for (const p of s.run) for (let j = 0; j < p.s.length; j++) if (unread(e, p.c, p.k + j) && (all || may(p.c)) && stands(p.c, p.k + j) && chosen(p.c, p.k + j)) ids.push([p.c, p.k + j]);
      if (erase(ids)) wrote = true;
    };
    const taken = e && (!thrown || asItWas || e.a === 1) ? newNotes(s, e) : [];
    const merges = !!m && (m.put.size > 0 || m.cut.length > 0 || m.fmt.size > 0 || taken.length > 0);

    /** The value was written (`done`), and the paragraph it went into is there – or whoever threw that one away knew it. */
    const isDone = (done: string, k: Key, del: boolean): boolean => {
      if (!pd().has(done)) return false;
      const x = obj(pd().get(done));
      const [m, at] = [str(x?.m), str(x?.at).split(':').map(Number)];
      if (!/^\d{1,16}:\d{1,16}$/.test(m)) return true;
      const [c, n] = m.split(':').map(Number);
      const it = itemAt(c, n);
      if (it && !it.deleted) return true;
      return entriesOf(m).some((e) => !unread(e, at[0], at[1]) && (!del || e.v[k] !== str(x?.at)));
    };
    /** The other values, into the copy `cur` / `write` show (none: a deleted paragraph – its synopsis is told). */
    const values = (place: { col: string; item: string }, cur: (k: Key) => string, write: (k: Key, v: string) => void, fresh: (k: Key) => boolean, y?: Y.Map<unknown>) => {
      if (!e || thrown) return;
      // (Made by the very step `e` tells of – not another one's copy of the paragraph.)
      const from = [...(byMap.get(s.m) ?? [])].find((key) => known.get(key)!.e === e);
      const isCopy = !!from && !!y?._item && isCopyBy(from, y._item.id);
      // (One with no version to come from was written there since.)
      const came = (k: Key) => isCopy && fresh(k) && (!!e.v[k] || !y?._map.get(k));
      for (const k of KEYS) for (const v of newValues(s, e, k)) {
        // (The type of an alternate taken in goes with it – not one chosen after that.)
        if (gaveWay && k === 'type' && v.id === `${writerOf(mineIn!)[0]}:${known.get(mineIn!)!.e!.s!.z}`) continue;
        // (Written there by another device already: whatever it is now, someone saw it.)
        const done = `w:${s.m}|${k}|${v.id}${v.now ? '' : '|del'}`;
        if (isDone(done, k, !v.now)) continue;
        const now = cur(k);
        if (now === v.now) continue;
        const last = y?._map.get(k);
        const mark = (id: string) => obj(pd().get(`w:${s.m}|${k}|${id}`));
        /** Whether the value there goes on from the version `at`. */
        const goesOn = (at: string): boolean => {
          const [c, n] = at.split(':').map(Number);
          let it: Y.Item | null | undefined = last;
          for (let i = 0; it && i < 200; i++, it = it.origin && itemAt(it.origin.client, it.origin.clock)) if (it.id.client === c && n >= it.id.clock && n < it.id.clock + it.length) return true;
          return false;
        };
        const put = (text: string) => {
          write(k, text);
          const it = y?._map.get(k);
          pd().set(done, it && y?._item ? stableStringify({ m: keyOf(y._item.id), at: verOf(it) }) : '{}');
          wrote = true;
        };
        const tellIt = (kept: string, other: string) => {
          const [id, rec] = conflictRecord({ kind: 'value', place: { ...place, field: k }, kept, other }, new Date().toISOString());
          // (The same one as the merging where the paragraph was before writes. Decided already: this is another conflict.)
          const decided = doc.getMap('cres').has(id) || (doc.getMap('cgone').has(id) && !doc.getMap(MERGED_MAP).has(`x:${id}`));
          set([[decided ? conflictId([id, v.id]) : id, rec]]);
        };
        // (An earlier version of the same edit, put there by another device: what this one goes on from.)
        const isPutIn = (id: string) => ((x) => !!x && (typeof x.at === 'string' ? goesOn(x.at) : valueAt(s.v[k]!, id) === now))(mark(id));
        const common = v.now ? commonValue(s, e, k, v.id, came(k) ? now : null, isPutIn) : undefined;
        if (common) {
          if (common.value === v.now) continue;
          // (No version went with the paragraph, yet something is there: brought while a text to come was awaited, or typed anew
          // after a clearing. What it was made from is not known.)
          if (now && !e.v[k] && !common.put) common.value = null;
          // Not changed by the other one – neither before the move nor since; or nothing is there. (In the stash nothing says
          // whether it was: with the last common text not known here, only a text that holds all of that one takes its place.)
          if (!now || (common.value === null ? common.free && (y ? came(k) : fresh(k) && !!e.v[k] && v.now.includes(now)) : now === common.value)) {
            put(v.now);
            continue;
          }
          // Both changed it: merged as if the paragraph had never moved (#769).
          const m = k === 'synopsis' && common.value ? mergeTyped(common.value, now, v.now) : null;
          if (m) {
            if (m.text !== now) put(m.text);
            else pd().set(done, '{}');
            if (m.other !== undefined) tellIt(m.text, m.other);
            wrote = true;
            continue;
          }
        } else {
          // (Cleared: only what nobody has touched since gives way to that. Or kept by an older version of the app: how the versions were made is not known.)
          const earlier = s.v[k]!.ch.some(([c, , to, value]) => ((x) => !!x && (last && x.at ? x.at === verOf(last) : value === now))(mark(`${c}:${to}`)));
          // (Both written at once, both heard of only now: the two to choose from – unless they are in the list already.)
          const chosen = !v.apart || mergeRecords(doc).some(([, raw]) => {
            const x = obj(raw);
            const at = x?.place as { col?: unknown; item?: unknown; field?: unknown } | undefined;
            return x?.kind === 'value' && at?.col === 'blocks' && at.item === s.id && at.field === k && [x.kept, x.other].includes(now) && [x.kept, x.other].includes(v.now);
          });
          if (!now || (v.free && chosen && (earlier || (v.base === null ? fresh(k) : now === v.base)))) {
            put(v.now);
            continue;
          }
        }
        if (k === 'dual' || k === 'img') continue;
        tellIt(now, v.now);
        pd().set(done, '{}');
      }
      // (Written with the alternate taken in here: should that lose there, its type goes with it.)
      const by = replayed ? known.get(replayed)?.e : undefined;
      const z = y?._map.get('type');
      if (by?.s && by.s.z === undefined && replayed !== mineIn && z && !z.deleted && z.id.client === doc.clientID && z.id.clock >= by.s.y && str(lastOf(z)) === by.s.ty) put(replayed!, { ...by, s: { ...by.s, z: z.id.clock } });
    };

    /** A value of the paragraph's map as it came with the move, not written since. */
    const moved = (y: Y.Map<unknown>) => (k: Key) => !y._map.get(k)?.left;
    /** The synopsis written into a paragraph that is no more (joined, deleted). */
    const synopsis = (): [string, string][] => {
      const list = e && !thrown ? newValues(s, e, 'synopsis').filter((v) => v.now.trim()) : [];
      return list.flatMap((v) => tell(s.id, s.type, s.scene, 'synopsis', v.now, s.m));
    };
    /** … and its plot line and dual mark (#624); one only taken away needs no word. */
    const settings = (): [string, string][] => {
      const out: [string, string][] = [];
      for (const k of e && !thrown ? SETTINGS : []) for (const v of newValues(s, e!, k)) {
        // (Put where the paragraph had gone, and that one deleted by someone who saw it: told to nobody.)
        if (!v.now || (k === 'dual' && s.type !== 'character') || isDone(`w:${s.m}|${k}|${v.id}`, k, false)) continue;
        if (!s.told && anc.isMine(v.id)) miss(s.id, k);
        out.push(setting(s.id, s.type, s.scene, text, k, v.now, s.m));
      }
      return out;
    };

    /** … into the paragraph in the stash (`x`). */
    const stashed = (x: Record<string, unknown>, next: Record<string, unknown>, asIs: boolean) =>
      values(
        { col: 'sblk', item: s.id },
        (k) => (k === 'img' ? (next.img ? stableStringify(next.img) : '') : str(next[k])),
        (k, v) => {
          if (!v) delete next[k];
          else next[k] = k === 'dual' ? 1 : k === 'img' ? obj(v) : v;
        },
        (k) => asIs && next[k] === x[k],
      );
    // The alternate taken in here gave way to the paragraph as the other one has it: only its other values go there.
    if (gaveWay && !dst) {
      const x = obj(doc.getMap<string>('sblk').get(s.id));
      if (x) {
        const next = { ...x };
        stashed(x, next, valueHash(wellFormed(str(x.text))) === e!.h);
        if (stableStringify(next) !== stableStringify(x)) doc.getMap<string>('sblk').set(s.id, stableStringify(next));
        drop(s.told);
      } else {
        const recs = [...synopsis(), ...settings()];
        set(recs);
        drop((s.told ?? []).filter((id) => !recs.some(([y]) => idNow(y) === id)));
      }
      keepLost(mineIn!, s);
      return end();
    }
    if (gaveWay) keepLost(mineIn!, { ...s, to: keyOf(dst!._item!.id) });
    if (dst) {
      values({ col: 'blocks', item: s.id }, (k) => str(dst.get(k)), (k, v) => (v ? dst.set(k, k === 'dual' ? 1 : v) : dst.delete(k)), moved(dst), dst);
      drop(s.told);
      return end();
    }
    // In the script: where its characters are now.
    if (m && e && apply(s, e, m)) {
      wrote = true;
      if (whole.length) erase(whole);
      if (was && dest) tellOver('blocks', str(dest.get('id')), was, String(dest.get('text') ?? ''));
      const left = carry(s, e, m);
      if (!live.has(s.id)) set(left.flatMap(noteRecord)); // (else they stand in the paragraph)
      clear(true, true);
      const to = paraOf(spot(...idAt(e.n!, 0)!)?.yt);
      if (to && str(to.get('id')) === s.id) values({ col: 'blocks', item: s.id }, (k) => str(to.get(k)), (k, v) => (v ? to.set(k, k === 'dual' ? 1 : v) : to.delete(k)), moved(to), to);
      else set([...synopsis(), ...settings()]);
      drop(s.told);
      return end();
    }
    /** A text kept as a value: merged in, or the two to choose from. */
    const into = (col: 'sblk' | 'alt' | 'stash', item: string, x: Record<string, unknown>, by = e, mine = by && by !== e ? mergeOf(s, by) : m): boolean => {
      const [T, F] = col === 'stash' ? ['heading', 'hfm'] : ['text', 'fm'];
      // (As the script held it: a value may have half of an emoji, from a file – #614.)
      const was = wellFormed(str(x[T]));
      const asIs = !!by && valueHash(was) === by.h && was.length === total(by.r);
      if (!asIs && others && was !== text) return false;
      const next: Record<string, unknown> = { ...x };
      let words: string[] = [];
      if (mine && merges && asIs) {
        const free = notStanding(taken).filter((n) => !isHeld(n, `${col}/${item}`));
        if (col !== 'stash') putNotes(`${col}/${item}`, free);
        const cut = mine.cut.filter((p) => !theirs.includes(p));
        const c = compose(was, cleanSpans(x[F], was.length), mine, free, by!.r, (n) => around(s, by!, n));
        if (mine.cut.length > theirs.length && !c.text.includes(was)) heldCut(s, by!, cut, col, item, was);
        heldBack(s, by!, [...cut, ...mine.same.values()], [...[...mine.put.values()].flat().flatMap((p) => each([[p.c, p.k, p.s.length]]).map((y) => y.join(':'))), ...mine.same.keys()], col, item, c.text);
        // (They stand in the stash now: deleted there, they never come back with the paragraph.)
        leave(free.filter((n) => !c.left.includes(n)));
        set(c.left.flatMap(noteRecord));
        // (Which words are in it now: whoever wrote them needs not tell them.)
        if (col === 'alt' && mine.put.size && written.some((p) => isMine(p.c)) && !said.has(s.id)) said.set(s.id, 'text');
        for (const list of mine.put.values()) for (const p of list) pd().set(`${IN_TEXT}${p.c}:${p.k + p.s.length - 1}`, JSON.stringify({ n: p.s.length, h: valueHash(c.text) }));
        if (theirs.length) tellOver(col, item, was, c.text);
        if (col === 'alt' && !c.text.trim()) emptied(s.id, s.type, item, [was, text]);
        // (A new text no record tells, #750: another device may be writing the same alternate without it. Whoever wrote it, #778.)
        else if (col === 'alt' && s.run.every((p) => !p.s || unread(e, p.c, p.k))) emptied(s.id, s.type, item, [text]);
        // (Nor words written into the old one.)
        else if (col === 'alt') words = wordsOf(s.run, written);
        const fm = spansRecord(c.spans, c.text.length);
        next[T] = c.text;
        if (fm) next[F] = fm;
        else delete next[F];
      } else if (!asIs) {
        const rest = notes.filter(([id]) => col === 'stash' || !inStash(x, noteOf.get(id)));
        if (rest.length) set(rest);
        // (In the list now: never there again with the paragraph taken back from the stash, #631.)
        const listed = new Set(rest.map(([id]) => noteOf.get(id)?.id));
        if (col === 'sblk') leave((s.fn ?? []).filter((n) => listed.has(n.key.split('~')[0])));
        // (Typed again as it was, but there it is no more: another device took it away with an older edit.)
        const again = same && valueHash(text) === e!.h && written.some((p) => isOwn(p.c) && !was.includes(p.s.trim()));
        if (was !== text && (own || again) && !isPut()) {
          const [id, rec] = conflictRecord({ kind: 'value', place: { col, item, field: 'text' }, kept: was, other: text }, new Date().toISOString());
          set([[conflictId([id, s.m]), rec]]);
        } else if (isCutOut([was])) tellBesides(col, item, was);
      }
      if (col === 'sblk') stashed(x, next, asIs);
      if (stableStringify(next) !== stableStringify(x)) {
        if (col === 'alt' && next.text !== x.text) keepSaved(s.id, item, stableStringify(x));
        shiftStashMarks(doc, col, item, doc.getMap<string>(col).get(item), stableStringify(next));
        doc.getMap<string>(col).set(item, stableStringify(next));
        wrote = true;
      }
      if (words.length) emptied(s.id, s.type, item, [text], words);
      return true;
    };
    /** The text was put away as an alternate, by the one who threw it away or after it was taken in or moved: the edit belongs there. */
    const inAlt = (): 'wait' | 'done' | null => {
      if (!e) return null;
      const alts = doc.getMap<string>('alt');
      const list = [...alts.entries()].sort(([x], [y]) => (x < y ? -1 : 1));
      const ids = putIds(s.id);
      // (The one it was put away as, then another of the same put away; one the user saved is no such place.)
      const places = (by: Entry) => {
        const own = by.s?.p;
        const rank = (x: string) => (x === own ? 0 : ids.has(x) ? 1 : 2);
        return list.filter(([x]) => !own || rank(x) < 2).sort(([x], [y]) => rank(x) - rank(y));
      };
      for (const by of [...(thrown ? [e] : []), ...[e, ...twins].flatMap((x) => putAgain(x, s.id))]) for (const [id, raw] of places(by)) {
        const a = obj(raw);
        const was = wellFormed(str(a?.text));
        // (Written over, not put away by a switch: an alternate of that text was saved by the user and stays as it is, #778.)
        if (a?.b !== s.id || (valueHash(was) === by.h ? by.a === 2 && !ids.get(id)?.some((f) => !f.c) : was !== text)) continue;
        if (!into('alt', id, a, by)) return 'wait';
        // (Put away by two at once: the same version twice, the edit belongs to both.)
        const version = versionHash(str(a.type), str(a.text), a.fm);
        const put = putIds(s.id);
        if (alts.get(id) !== raw) for (const [x, r] of [...alts.entries()]) {
          // (One the user had saved before stays as it was.)
          const y = x === id || !put.has(x) || put.get(x)!.some((f) => f.c) ? null : obj(r);
          if (y?.b === s.id && versionHash(str(y.type), str(y.text), y.fm) === version) alts.delete(x);
        }
        return 'done';
      }
      return null;
    };
    // The paragraph is there again (another way than its characters say): as it was, or the two texts to choose from.
    const copy = thrown || there ? undefined : live.get(s.id);
    const yt = copy?.get('text');
    if (copy && yt instanceof Y.Text) {
      const asIs = !!e && !!m && valueHash(yt.toString()) === e.h && yt.length === total(e.r);
      // (Another alternate was taken in there after the move: the edit belongs to the one put away.)
      const put = asIs || yt.toString() === text ? null : inAlt();
      if (asIs) {
        const to = e.r.length ? { ...e, n: idsOf(yt) } : e;
        apply(s, to, m, e.r.length ? undefined : yt);
        carry(s, to);
        wrote = true;
      } else if (put === 'done') wrote = true;
      else if (put || (others && yt.toString() !== text)) return wait();
      else if (yt.toString() !== text) {
        const loose = notes.filter(([id]) => !yt.length || !isPlaced(noteOf.get(id)!.id));
        if (loose.length) set(loose); // (else it stands in the paragraph)
        if (own) {
          const [id, rec] = conflictRecord({ kind: 'value', place: { col: 'blocks', item: s.id, field: 'text' }, kept: yt.toString(), other: text }, new Date().toISOString());
          set([[conflictId([id, s.m]), rec]]);
        }
      }
      values({ col: 'blocks', item: s.id }, (k) => str(copy.get(k)), (k, v) => (v ? copy.set(k, k === 'dual' ? 1 : v) : copy.delete(k)), moved(copy), copy);
      drop(s.told);
      return end();
    }
    const x = thrown ? null : obj(doc.getMap<string>('sblk').get(s.id));
    if (x) {
      if (!into('sblk', s.id, x)) return wait();
      drop(s.told);
      return end();
    }
    // (Taken back and then put into the stash.)
    if (asItWas) {
      if (!into('sblk', s.id, away)) return wait();
      drop(s.told);
      return end();
    }
    // (Another device put the edit in there already.)
    if (away && !s.told && isPut()) {
      set(notes);
      return end();
    }
    // (Put away as an alternate by a switch, or there already as it is now: the edit belongs there.)
    if (thrown && e) {
      if (there && e.a === 2 && !s.told && e.h === valueHash(OMITTED) && oneHeading(s, text)) {
        const loose = notes.filter(([id]) => !isPlaced(noteOf.get(id)!.id));
        if (loose.length) set(loose); // (else it stands there)
        wrote = true;
        return end();
      }
      const put = inAlt();
      if (put === 'wait') return wait();
      if (put) {
        clear(true);
        drop(s.told);
        return end();
      }
      // A heading of a scene left out waits with its content in the stash.
      const left = there && str(textOf(mc, mk)).trim().toUpperCase() === OMITTED;
      for (const [id, raw] of left ? doc.getMap<string>('stash').entries() : []) {
        const x = obj(raw);
        if (x?.omit !== s.id || (valueHash(wellFormed(str(x.heading))) !== e.h && wellFormed(str(x.heading)) !== text)) continue;
        if (!into('stash', id, x)) return wait();
        clear(true);
        drop(s.told);
        return end();
      }
      if ((e.a === 1 || left) && home && Date.now() - s.at < ALT_MS) {
        marked = true; // (the alternate comes right after the text)
        due = Math.min(due, s.at + ALT_MS);
        return wrote;
      }
    }
    // (Typed again as it was, but the alternate has it no more: a part of the paragraph split and joined again meanwhile.)
    if (same && e?.a === 1 && home) {
      const places = [...engine.blocks.toArray().map((x) => String((x as Y.Map<unknown>).get('text') ?? '')), ...['alt', 'sblk'].flatMap((col) => [...doc.getMap<string>(col).values()].map((x) => wellFormed(str(obj(x)?.text))))];
      own = written.some((p) => isOwn(p.c) && !places.some((x) => x.includes(p.s.trim())));
      if (!own && isCutOut(places)) tellBesides(home.col, s.id, homeText());
    }
    if (home) {
      // Cleared or written over: the paragraph has the other text, this one is in the list.
      // (Told as deleted, and it is there – in the stash, written a moment later: told as what it is.)
      if (s.told && !s.told.some((id) => isDeleted(conflicts.get(id)))) return wrote;
      if (others) return wait();
      if (!own && !notes.length) {
        // (The heading of a scene left out stands whole in the stash: somebody may cut it there yet, #703.)
        const left = m && [...doc.getMap<string>('stash').entries()].find(([, raw]) => obj(raw)?.omit === s.id);
        if (left) heldBack(s, e!, [...m.cut, ...m.same.values()], written.map((p) => `${p.c}:${p.k + p.s.length - 1}`), 'stash', left[0], text);
        clear(true); // (typed again as it was: its letters are no part of the new text)
        return end();
      }
      clear(written.every((p) => text.includes(p.s.trim())));
      const noted = notes.map(([id]) => idNow(id));
      if (!own) {
        set(notes);
        anc.keepAt(key, { ...s, told: noted });
        return wrote;
      }
      // (Named by which time it was thrown away: taken back, merged and thrown away again it is told again.)
      const [id, rec] = conflictRecord({ kind: 'value', place: { col: home.col, item: s.id, field: 'text' }, kept: homeText(), other: text }, new Date().toISOString());
      const recs: [string, string][] = text.length > CONFLICT_LIMITS.value ? tell(s.id, s.type, s.scene, 'text', text, key).map(([id, x]): [string, string] => [idNow(id), x]) : [[idNow(conflictId([id, key, valueHash(text)])), rec]];
      drop((s.told ?? []).filter((x) => !noted.includes(x) && !recs.some(([y]) => x === y)), true);
      set([...recs, ...notes]);
      anc.keepAt(key, { ...s, text, told: [...recs.map(([x]) => x), ...noted] });
      return wrote;
    }
    // Deleted: it stays deleted, what was written here is in the list.
    const recs = own || (thrown && s.told && written.length) ? tell(s.id, s.type, s.scene, 'text', text, s.m) : [];
    if (!s.told && others) return wait();
    const anew = recs.length > 0;
    if (e && !thrown) recs.push(...synopsis(), ...settings());
    recs.push(...notes);
    if (!recs.length) return end();
    const ids = recs.map(([id]) => idNow(id));
    drop((s.told ?? []).filter((id) => !ids.includes(id)), anew);
    set(recs);
    anc.keepAt(key, { ...s, text, told: ids });
    return wrote;
  };

  doc.on('afterTransaction', (tr: Y.Transaction) => {
    lookedNow = false;
    try {
      look(tr);
    } catch (e) {
      // Never in the way of applying the other device's edits.
      console.error('EZDraft: úpravu smazaného odstavce se nepodařilo přečíst', e);
    }
  });
  /** (Whatever goes wrong here is in nobody's way.) */
  const tellMore = (mergedHere = false): boolean => {
    let wrote = false;
    if (mergedHere) merged = true;
    for (const tell of [tellLeft, tellCuts])
      try {
        if (tell()) wrote = true;
      } catch (e) {
        console.error('EZDraft: chybějící text se nepodařilo ohlásit', e);
      }
    return wrote;
  };
  /**
   * When what waits here for a while is to be looked at (by the next read), though nobody writes anything (#703): a text
   * another device may still tell, a place still to come. Infinity = nothing waits.
   */
  const nextLook = () => Math.min(due, askAt, leftAt);
  return { settle, nextLook, tellCuts: tellMore, waits: () => marked && (shots().length > 0 || anc.kept('sV').length > 0), lost, dropped, droppedSetting, notCarried, droppedNotes, gone, took, unseen, typedAway, placed, olderCopy, apartAt, split, joined, back, isSwitchType, shownAs, putIds, giveBack, said, hadText, asReturned, takeOver };
}
