/**
 * Footnotes in the shared document (#596, D-209). The mark in the text (the attribute `fn` of one character) carries
 * only the footnote's id; what the footnote is lives in records of the document, so typing next to the mark, which
 * makes Yjs copy or move attributes, can neither bring a deleted footnote back nor move a living one:
 *
 * - `fna/<key>` – the character it stands after: `[client, clock, element id, offset]`, the character's own id in the
 *   shared text. Written by whoever adds the footnote or whose edit takes its character elsewhere (a split, a join, a move).
 * - `fnt/<key>` – its text. Rewritten by several people at once: merged, the same place changed twice is told (#791).
 * - `fngone/<key>` – deleted. Only ever added, so a deletion wins over any concurrent edit and over any mark left.
 *
 * `<key>` is the footnote's id; put back after a deletion (Zpět) it is a new issue of it: `<id>~2`, `<id>~3` …
 *
 * A document written before has everything in the attribute (`{ id, text }`) and no records: read as before. The first
 * edit of an element converts its footnotes into records under `<key>|0` – apart from the ones an edit writes, which
 * have priority: two devices converting at once write the same, and never over the other one's edit.
 *
 * A footnote whose character is gone although nobody deleted the footnote stays in its element, at the nearest character.
 * Records come from collaborators: anything malformed counts as none.
 */
import * as Y from 'yjs';
import { cleanFootNote, diffText, MARK_LIMITS, noteIdFor, type FootNote } from '../textmarks';

/** The attribute of a footnote's mark. */
export const FN_ATTR = 'fn';
const ANCHORS = 'fna';
const TEXTS = 'fnt';
const GONE = 'fngone';
/** The records of a converted footnote. */
const BASE = '|0';

/** A character of a shared text: who wrote it and its number (stable on every device). */
export type CharId = readonly [client: number, clock: number];
/** Characters written in one go: [client, first clock, how many]. */
export type CharRun = readonly [client: number, clock: number, len: number];

const anchors = (doc: Y.Doc) => doc.getMap<unknown>(ANCHORS);
const texts = (doc: Y.Doc) => doc.getMap<unknown>(TEXTS);
const gone = (doc: Y.Doc) => doc.getMap<unknown>(GONE);
const idOf = (key: string) => key.split('~')[0];
const count = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;

const itemsOf = (yt: Y.Text): Y.Item[] => {
  const out: Y.Item[] = [];
  for (let it = (yt as unknown as Y.AbstractType<unknown>)._start; it; it = it.right) out.push(it);
  return out;
};
const isText = (it: Y.Item): boolean => !it.deleted && it.content instanceof Y.ContentString;

/** The characters of a shared text, in order. */
export function charRuns(yt: Y.Text): CharRun[] {
  const out: [number, number, number][] = [];
  for (const it of itemsOf(yt)) {
    if (!isText(it)) continue;
    const last = out[out.length - 1];
    if (last && last[0] === it.id.client && last[1] + last[2] === it.id.clock) last[2] += it.length;
    else out.push([it.id.client, it.id.clock, it.length]);
  }
  return out;
}

/** The runs one character each. */
export const charIds = (runs: readonly CharRun[]): CharId[] => runs.flatMap(([c, k, n]) => Array.from({ length: n }, (_, i): CharId => [c, k + i]));
/** One character as text (a key of a map). */
export const charKey = (c: CharId): string => `${c[0]}:${c[1]}`;

/** The element (`Y.Map` of the script) a text belongs to; '' = none. */
function blockOf(yt: Y.Text): string {
  const m = yt.parent;
  const id = m instanceof Y.Map ? (m as Y.Map<unknown>).get('id') : undefined;
  return typeof id === 'string' ? id : '';
}

/** The script's texts as shown (of duplicated elements the first), by element id. */
function shownTexts(doc: Y.Doc): Map<string, Y.Text> {
  const out = new Map<string, Y.Text>();
  const seen = new Set<string>();
  for (const m of doc.getArray<unknown>('blocks').toArray()) {
    if (!(m instanceof Y.Map)) continue;
    const id: unknown = m.get('id');
    if (typeof id !== 'string' || !id || seen.has(id)) continue;
    seen.add(id);
    const yt: unknown = m.get('text');
    if (yt instanceof Y.Text) out.set(id, yt);
  }
  return out;
}

/** The key of the living issue of a footnote. */
export function liveKey(doc: Y.Doc, id: string): string {
  const g = gone(doc);
  let key = id;
  for (let n = 2; g.has(key); n++) key = `${id}~${n}`;
  return key;
}

const hasRecords = (doc: Y.Doc, key: string): boolean => anchorOf(doc, key) !== null;
/** Whether anything of this issue is in the document (one of a deleted paragraph has only its text). */
const known = (doc: Y.Doc, key: string): boolean => hasRecords(doc, key) || textOf(doc, key) !== undefined;

interface Anchor {
  c: CharId;
  block: string;
  at: number;
}
function anchorOf(doc: Y.Doc, key: string): Anchor | null {
  for (const k of [key, key + BASE]) {
    const a = anchorFrom(anchors(doc).get(k));
    if (a) return a;
  }
  return null;
}
function anchorFrom(v: unknown): Anchor | null {
  if (typeof v !== 'string') return null;
  try {
    const a: unknown = JSON.parse(v);
    if (Array.isArray(a) && count(a[0]) && count(a[1]) && typeof a[2] === 'string' && count(a[3])) return { c: [a[0], a[1]], block: a[2], at: a[3] };
  } catch {
    /* malformed: none */
  }
  return null;
}
function textOf(doc: Y.Doc, key: string): string | undefined {
  for (const k of [key, key + BASE]) {
    const v = texts(doc).get(k);
    if (typeof v === 'string') return v;
  }
  return undefined;
}

/** The item of a character still known in the document (deleted ones too; null = dropped with its element). */
function itemOf(doc: Y.Doc, c: CharId): Y.Item | null {
  if (c[1] >= Y.getState(doc.store, c[0])) return null;
  try {
    const it: unknown = Y.getItem(doc.store, Y.createID(c[0], c[1]));
    return it instanceof Y.Item ? it : null;
  } catch {
    return null;
  }
}

/** A footnote of one text: where it stands; `exact` = on its own character, else that one is gone (the nearest place). */
interface Placed {
  key: string;
  n: FootNote;
  pos: number;
  exact: boolean;
  /** Its character went with its element (moved by a collaborator who didn't know the footnote): only the place is known. */
  orphan?: boolean;
}
/** The footnotes with a record, by the text they are in. */
export type NoteIndex = ReadonlyMap<Y.Text, Placed[]>;

/** Where every footnote with a record is. Read once for the whole script (`readSpans` of each text takes it). */
export function noteIndex(doc: Y.Doc): NoteIndex {
  const out = new Map<Y.Text, Placed[]>();
  if (!anchors(doc).size) return out;
  const shown = shownTexts(doc);
  const keys = new Set([...anchors(doc).keys()].map((k) => (k.endsWith(BASE) ? k.slice(0, -BASE.length) : k)));
  for (const key of keys) {
    if (gone(doc).has(key)) continue;
    const a = anchorOf(doc, key);
    const n = a && cleanFootNote({ id: idOf(key), text: textOf(doc, key) ?? '' });
    if (!a || !n) continue;
    const it = itemOf(doc, a.c);
    let yt = it?.parent instanceof Y.Text && !it.parent._item?.deleted ? it.parent : null;
    // A text of the script that isn't shown (a copy of an element): the shown one.
    const m = yt?.parent as Y.Map<unknown> | null | undefined;
    if (yt && m && (m._item?.deleted || (m.parent === doc.getArray('blocks') && shown.get(blockOf(yt)) !== yt))) yt = null;
    let pos = a.at;
    let exact = false;
    let orphan = false;
    if (yt && it) {
      pos = 0;
      for (const x of itemsOf(yt)) {
        if (x === it) break;
        if (isText(x)) pos += x.length;
      }
      exact = isText(it);
      // Gone: the place it was at – right after the text before it.
      pos = exact ? pos + a.c[1] - it.id.clock : Math.max(0, pos - 1);
    } else {
      yt = shown.get(a.block) ?? null;
      orphan = true;
    }
    if (!yt) continue;
    const l = out.get(yt) ?? [];
    if (l.length >= MARK_LIMITS.perText) continue;
    l.push({ key, n, pos, exact, ...(orphan ? { orphan } : {}) });
    out.set(yt, l);
  }
  return out;
}

/** The marks in a text: the key and text (of a document before records) of each, at its first character. */
function marksIn(yt: Y.Text): { key: string; text?: string; pos: number }[] {
  const out: { key: string; text?: string; pos: number }[] = [];
  const seen = new Set<string>();
  let p = 0;
  for (const op of yt.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
    if (typeof op.insert !== 'string') continue;
    const v = op.attributes?.[FN_ATTR] as { id?: unknown; text?: unknown } | null | undefined;
    if (v && typeof v === 'object' && typeof v.id === 'string' && cleanFootNote({ id: idOf(v.id), text: '' }) && !seen.has(v.id)) {
      seen.add(v.id);
      // (A mark on an emoji is on both its halves: the footnote stands after the second one.)
      out.push({ key: v.id, pos: op.insert.length > 1 && /[\ud800-\udbff]/.test(op.insert[0]) ? p + 1 : p, ...(typeof v.text === 'string' ? { text: v.text } : {}) });
    }
    p += op.insert.length;
  }
  return out;
}

/**
 * The footnotes of a text: the ones with a record where the record says, and those of a document before records at their
 * mark. Two never share a character: the second one goes to the nearest free one (never lost).
 */
export function notesIn(yt: Y.Text, index?: NoteIndex): { key: string; n: FootNote; pos: number }[] {
  const doc = yt.doc;
  const text = yt.toString();
  if (!doc || !text) return [];
  const list: Placed[] = [...((index ?? noteIndex(doc)).get(yt) ?? [])];
  for (const m of marksIn(yt)) {
    if (gone(doc).has(m.key) || hasRecords(doc, m.key)) continue;
    const n = cleanFootNote({ id: idOf(m.key), text: textOf(doc, m.key) ?? m.text ?? '' });
    if (n) list.push({ key: m.key, n, pos: m.pos, exact: true });
  }
  list.sort((a, b) => Number(b.exact) - Number(a.exact) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const taken = new Set<number>();
  const free = (i: number, blank: boolean) => i >= 0 && i < text.length && !taken.has(i) && !/[\ud800-\udbff]/.test(text[i]) && (blank || !/\s/.test(text[i]));
  const near = (from: number, blank: boolean) => {
    for (let i = from; i >= 0; i--) if (free(i, blank)) return i;
    for (let i = from + 1; i < text.length; i++) if (free(i, blank)) return i;
    return -1;
  };
  const out: { key: string; n: FootNote; pos: number }[] = [];
  // Each at its own character first: nobody else's collision moves a footnote away from it.
  // (A mark on the first half of an emoji, e.g. from a file: after the whole of it.)
  const whole = (i: number) => (/[\ud800-\udbff]/.test(text[i] ?? '') && /[\udc00-\udfff]/.test(text[i + 1] ?? '') ? i + 1 : i);
  const own = (x: Placed) => x.exact && !taken.has(whole(x.pos)) && !!taken.add(whole(x.pos));
  const home = new Set(list.filter(own));
  for (const x of list) {
    if (home.has(x)) {
      out.push({ key: x.key, n: x.n, pos: whole(x.pos) });
      continue;
    }
    const from = Math.min(x.pos, text.length - 1);
    let pos = near(from, false);
    if (pos < 0) pos = near(from, true);
    if (pos < 0) continue; // more footnotes than characters
    taken.add(pos);
    out.push({ key: x.key, n: x.n, pos });
  }
  return out;
}

/** All the footnotes of a text, also those it has no character to show at (a cleared one, #631). */
export function notesOfText(yt: unknown, index: NoteIndex): FootNote[] {
  const doc = yt instanceof Y.Text ? yt.doc : null;
  if (!doc || !(yt instanceof Y.Text)) return [];
  const old = marksIn(yt).filter((m) => !gone(doc).has(m.key) && !hasRecords(doc, m.key)).map((m) => cleanFootNote({ id: idOf(m.key), text: textOf(doc, m.key) ?? m.text ?? '' }));
  return [...(index.get(yt) ?? []).map((x) => x.n), ...old.filter((n) => n !== null)];
}

function setAnchor(doc: Y.Doc, key: string, c: CharId, block: string, at: number) {
  const v = JSON.stringify([c[0], c[1], block, at]);
  if (anchors(doc).get(key) !== v) anchors(doc).set(key, v);
}

/** Whether the document has a footnote known only by its place in an element (`settleOrphans`). */
export const hasOrphans = (index: NoteIndex): boolean => [...index.values()].some((l) => l.some((x) => x.orphan));

/** Before an edit (in its transaction): footnotes known only by their place get the character standing there now. */
export function settleOrphans(doc: Y.Doc) {
  const index = noteIndex(doc);
  for (const [yt, l] of index) {
    if (!l.some((x) => x.orphan)) continue;
    const ids = charIds(charRuns(yt));
    const at = new Map(notesIn(yt, index).map((x) => [x.key, x.pos]));
    for (const x of l) {
      const pos = at.get(x.key);
      if (x.orphan && pos !== undefined) setAnchor(doc, x.key, ids[pos], blockOf(yt), pos);
    }
  }
}

/** A copy of an element goes, `kept` stays: the footnotes standing in the copy move to the same place of the kept text. */
export function rehomeNotes(copy: unknown, kept: unknown) {
  if (!(copy instanceof Y.Text) || !(kept instanceof Y.Text) || !copy.doc) return;
  const doc = copy.doc;
  const from = new Map(charIds(charRuns(copy)).map((c, i) => [charKey(c), i]));
  const to = charIds(charRuns(kept));
  const text = kept.toString();
  if (!to.length) return;
  const { p, oldEnd, newEnd } = diffText(copy.toString(), kept.toString());
  for (const k of [...anchors(doc).keys()]) {
    const key = k.endsWith(BASE) ? k.slice(0, -BASE.length) : k;
    const a = gone(doc).has(key) ? null : anchorOf(doc, key);
    const i = a ? from.get(charKey(a.c)) : undefined;
    if (i === undefined) continue;
    const at = Math.max(0, Math.min(to.length - 1, i < p ? i : i >= oldEnd ? i + newEnd - oldEnd : newEnd - 1));
    const j = at + 1 < to.length && /[\ud800-\udbff]/.test(text[at]) ? at + 1 : at; // after a whole emoji
    setAnchor(doc, key, to[j], blockOf(kept), j);
  }
}

/**
 * Before an edit of a document from before the records (in its transaction): the footnotes of the script get theirs. One
 * mark in more elements (two copies of a paragraph kept): the first keeps the id, each other one the id validation
 * shows it with.
 */
export function convertAll(doc: Y.Doc, also?: Y.Text) {
  const first = new Set<string>();
  const todo: { yt: Y.Text; key: string; as: string; c: CharId; block: string; pos: number; text: string }[] = [];
  const shown = [...shownTexts(doc)];
  if (also && !shown.some(([, t]) => t === also)) shown.push([blockOf(also), also]);
  for (const [block, yt] of shown) {
    const old = marksIn(yt).filter((m) => !gone(doc).has(m.key) && !hasRecords(doc, m.key));
    if (!old.length) continue;
    const ids = charIds(charRuns(yt));
    for (const m of old) {
      const as = first.has(m.key) ? noteIdFor(m.key, `${block}:${m.pos}`, new Set([m.key])) : m.key;
      first.add(m.key);
      if (ids[m.pos] && !gone(doc).has(as)) todo.push({ yt, key: m.key, as, c: ids[m.pos], block, pos: m.pos, text: m.text ?? textOf(doc, m.key) ?? '' });
    }
  }
  for (const x of todo) {
    setAnchor(doc, x.as + BASE, x.c, x.block, x.pos);
    if (textOf(doc, x.as) === undefined) texts(doc).set(x.as + BASE, x.text);
    // Its mark with its own id: left with the first one's, it would show that one here once that one has no place.
    if (x.as !== x.key) {
      mark(x.yt, x.key, -1);
      mark(x.yt, x.as, x.pos);
    }
  }
}

/** As `convertAll`, when this text has such a footnote. */
export function convertNotes(yt: Y.Text) {
  const doc = yt.doc;
  if (doc && marksIn(yt).some((m) => !gone(doc).has(m.key) && !hasRecords(doc, m.key))) convertAll(doc, yt);
}

/** The shared texts of the footnotes, for telling apart who wrote what (overwrites.ts, #791). */
export const NOTE_TEXTS = TEXTS;
/** The footnote a text's record is of; null = the one of a conversion (every device writes the same). */
export const noteOfText = (key: string): string | null => (key.endsWith(BASE) ? null : idOf(key));
/** The text a footnote had when it was converted: the one its first edits go from. */
export const convertedText = (doc: Y.Doc, key: string): unknown => texts(doc).get(key + BASE);
/** Whether this issue of a footnote was deleted. */
export const isNoteGone = (doc: Y.Doc, key: string): boolean => gone(doc).has(key);

export interface NoteContext {
  /**
   * A new text of the user's (`local`) about to be written over `there` (`key` = the issue, `seen` = the text the project
   * here had): what to write, both of them merged; `done` = called after that (#791). null = nothing to merge.
   */
  merge?: (key: string, seen: string, local: string, there: string) => { value: string; done(): void } | null;
  /** The footnotes the local user's project had when it last agreed with the document, or that left it with their paragraph (id -> text). */
  known?: ReadonlyMap<string, string>;
  /** The footnotes the local user's project has now, anywhere (a footnote taken to another element isn't deleted). */
  now?: () => ReadonlySet<string>;
  /** The footnotes the user removed in this step (`removeNote`); the others gone went with their paragraph. */
  removed?: Set<string>;
  /** A footnote removed (`removeNote`), `text` = what the user saw of it (#791). */
  dropped?: (key: string, text: string) => void;
  /** A footnote removed (`removeNote`) with a collaborator's new text the user had not seen yet (#631). */
  unread?: (block: string, n: FootNote) => void;
}

/**
 * The mark (its id only) on the character at `pos`, and on no other one of this text. On both halves of an emoji: Yjs
 * replaces a pair split by an attribute with „\ufffd\ufffd“.
 */
function mark(yt: Y.Text, key: string, pos: number) {
  const text = yt.toString();
  const pair = (i: number) => i >= 0 && i + 1 < text.length && /[\ud800-\udbff]/.test(text[i]) && /[\udc00-\udfff]/.test(text[i + 1]);
  const from = pair(pos - 1) ? pos - 1 : pos;
  const to = pair(pos) ? pos + 2 : pos + 1;
  let p = 0;
  const off: [number, number][] = [];
  for (const op of yt.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
    const len = typeof op.insert === 'string' ? op.insert.length : 1;
    const v = op.attributes?.[FN_ATTR] as { id?: unknown } | null | undefined;
    if (v && (v.id === key || (pos >= p && pos < p + len))) off.push([p, len]);
    p += len;
  }
  // Taken away first: Yjs leaves a value that is only replaced behind its character.
  for (const [i, len] of off) yt.format(i, len, { [FN_ATTR]: null });
  if (pos >= 0) yt.format(from, to - from, { [FN_ATTR]: { id: key } });
}

/**
 * A footnote of the local user written: a new one, one whose character is now `c` (at `pos` of the text; -1 = a
 * collaborator deleted that character meanwhile, `place` = where it was) or one with a new text.
 */
export function placeNote(yt: Y.Text, n: FootNote, c: CharId | null, pos: number, had: FootNote | undefined, moved: boolean, ctx: NoteContext, place = pos): boolean {
  const doc = yt.doc;
  if (!doc) return false;
  const key = liveKey(doc, n.id);
  const seen = had?.text ?? ctx.known?.get(n.id);
  const write = (k: string) => {
    const there: unknown = texts(doc).get(k);
    const met = typeof there === 'string' && n.text ? ctx.merge?.(k, seen ?? '', n.text, there) : null;
    texts(doc).set(k, met ? met.value : n.text);
    met?.done();
  };
  // Deleted by a collaborator, not read here yet: the deletion wins. (One the user hadn't, put back: a new issue.)
  // (The new text written for it is told, `unseenText`.)
  if (seen !== undefined && key !== n.id && !known(doc, key)) {
    if (seen === n.text || !n.text) return false;
    write(n.id);
    return true;
  }
  let wrote = false;
  if (seen === undefined ? textOf(doc, key) !== n.text : seen !== n.text) {
    write(key);
    wrote = true;
  }
  if (moved && c) {
    setAnchor(doc, key, c, blockOf(yt), Math.max(0, place));
    if (textOf(doc, key) === undefined) texts(doc).set(key + BASE, n.text);
    mark(yt, key, pos);
    wrote = true;
  }
  return wrote;
}

/**
 * A paragraph deleted with a footnote: it stands nowhere now, so the paragraph put back without it (from the stash, its
 * words deleted there) never shows it on another character. Its text stays: Zpět brings the footnote back with the
 * paragraph, with a collaborator's edit of it, and a copy of the paragraph moved at the same time has its mark.
 */
export function leaveNote(doc: Y.Doc, id: string) {
  const key = liveKey(doc, id);
  const text = textOf(doc, key);
  if (!hasRecords(doc, key)) return;
  if (text === undefined) texts(doc).set(key + BASE, '');
  for (const k of [key, key + BASE]) anchors(doc).delete(k);
}

/** A footnote standing in some text: its key, character and text, and the versions of the two records that say so. */
export interface NoteAt {
  key: string;
  c: CharId;
  text: string;
  by: CharId;
  /** (none: the text has no record of its own) */
  textBy?: CharId;
  /** Its place in the element when it was put there. */
  at?: number;
  /** Its character is gone: the one it is shown at (#631). */
  p?: CharId;
  /** … that one went with another text: only the place in the element is known. */
  lone?: boolean;
}
/**
 * The footnotes whose character is among `of` (#577); `seen` = which versions of the records count (a deletion just
 * read: the state before it), else the living ones.
 */
export function notesAt(doc: Y.Doc, of: (c: CharId, block: string) => boolean, seen: (it: Y.Item) => boolean = (it) => !it.deleted): NoteAt[] {
  const out: NoteAt[] = [];
  if (!anchors(doc)._map.size) return out;
  const last = (m: Y.Map<unknown>, key: string): [string, CharId] | null => {
    for (const k of [key, key + BASE]) {
      for (let it: Y.Item | null = m._map.get(k) ?? null; it; it = it.left) {
        if (!seen(it) || it.content instanceof Y.ContentDeleted) continue;
        const v: unknown = it.content.getContent()[it.length - 1];
        if (typeof v === 'string') return [v, [it.id.client, it.id.clock]];
        break;
      }
    }
    return null;
  };
  for (const key of new Set([...anchors(doc)._map.keys()].map((k) => (k.endsWith(BASE) ? k.slice(0, -BASE.length) : k)))) {
    const a = last(anchors(doc), key);
    const at = a && anchorFrom(a[0]);
    if (!a || !at || !of(at.c, at.block)) continue;
    const c = at.c;
    const t = last(texts(doc), key);
    out.push({ key, c, text: t?.[0] ?? '', by: a[1], ...(t ? { textBy: t[1] } : {}), at: at.at });
  }
  return out;
}
/**
 * Whether a footnote is shown in the text `yt` of the element `id` though its character is not there any more: deleted by
 * someone who did not know the footnote, or gone with the text the element had before (as `noteIndex` has it; `seen` as above).
 */
export const strayIn = (doc: Y.Doc, yt: Y.Text, id: string, seen: (it: Y.Item) => boolean = (it) => !it.deleted) => (c: CharId, block: string): boolean => {
  const it = itemOf(doc, c);
  if (it?.parent === yt) return !(seen(it) && it.content instanceof Y.ContentString);
  const own = it?.parent instanceof Y.Text ? it.parent._item : null;
  return block === id && !(own && seen(own));
};
/**
 * The text of a footnote deleted by someone who did not know this version of it (#631): the deletion took only the ones
 * it knew. Null = none such (a converted footnote's own record says nothing: written by any device again).
 */
export function unseenText(doc: Y.Doc, key: string): { id: string; text: string; client: number } | null {
  const it = gone(doc).has(key) ? texts(doc)._map.get(key) : undefined;
  const text = it && !it.deleted ? texts(doc).get(key) : undefined;
  return it && typeof text === 'string' ? { id: idOf(key), text: cleanFootNote({ id: idOf(key), text })?.text ?? '', client: it.id.client } : null;
}
/** … it has been seen to. */
export const forgetText = (doc: Y.Doc, key: string) => texts(doc).delete(key);
/** The two maps that say so, and all the keys deleted. */
export const goneNotes = (doc: Y.Doc) => ({ maps: [gone(doc), texts(doc)], anchors: anchors(doc), keys: () => [...gone(doc).keys()] });
/** The ids of the footnotes that have a place. */
export const placedNotes = (doc: Y.Doc): Set<string> => new Set([...anchors(doc).keys()].map((k) => (k.endsWith(BASE) ? k.slice(0, -BASE.length) : k)).filter((k) => !gone(doc).has(k)).map(idOf));
/** Everyone who wrote a version of the footnote's records. */
export function noteWriters(doc: Y.Doc, key: string): Set<number> {
  const out = new Set<number>();
  for (const m of [anchors(doc), texts(doc)]) for (const k of [key, key + BASE]) for (let it: Y.Item | null = m._map.get(k) ?? null; it; it = it.left) out.add(it.id.client);
  return out;
}
/** The footnote of a key as it is now; null = deleted. */
export function noteNow(doc: Y.Doc, key: string, text: string): FootNote | null {
  return gone(doc).has(key) ? null : cleanFootNote({ id: idOf(key), text: textOf(doc, key) ?? text });
}
/** The text of a footnote by its id, whichever issue of it is living now. */
export const noteTextNow = (doc: Y.Doc, id: string): string | undefined => textOf(doc, liveKey(doc, id));
/** The character of a footnote is another one now (its paragraph was moved, #577); not when someone placed it since. */
export function carryNote(doc: Y.Doc, key: string, from: CharId, yt: Y.Text, to: CharId, text: string) {
  if (gone(doc).has(key)) return;
  // (No record: a footnote of a document from before them, or let go of with its paragraph.)
  const a = anchorOf(doc, key) ?? { c: from };
  if (textOf(doc, key) === undefined) texts(doc).set(key + BASE, text);
  const pos = charIds(charRuns(yt)).findIndex((c) => charKey(c) === charKey(to));
  if (charKey(a.c) !== charKey(from) || pos < 0) return;
  setAnchor(doc, key, to, blockOf(yt), pos);
  mark(yt, key, pos);
}

/** A footnote the local user removed from this text (`pos` = where it stood). */
export function removeNote(yt: Y.Text, n: FootNote, ctx: NoteContext): boolean {
  const doc = yt.doc;
  if (!doc) return false;
  const key = liveKey(doc, n.id);
  if (ctx.now?.().has(n.id)) return false; // taken to another element (its record follows from there)
  ctx.removed?.add(n.id);
  if (!known(doc, key)) return false; // deleted by a collaborator already
  const text = textOf(doc, key);
  if (text && text !== n.text) ctx.unread?.(blockOf(yt), { id: n.id, text });
  ctx.dropped?.(key, n.text);
  gone(doc).set(key, '1');
  for (const k of [key, key + BASE]) {
    anchors(doc).delete(k);
    texts(doc).delete(k);
  }
  mark(yt, key, -1);
  return true;
}
