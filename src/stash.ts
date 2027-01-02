/**
 * The stash of discarded material and omitted scenes (#355, D-173). Pure logic (no DOM), testable in Node.
 *
 * Any selection of the script – part of a paragraph up to whole scenes – can be moved into the stash as an item
 * with an optional title; an item is a small document of its own (paragraphs with their types) and goes back
 * into the script at the caret (or where it is dropped), leaving the stash. „Vypustit scénu“ moves a scene's
 * content into the stash and leaves its heading in the script as OMITTED: the heading keeps its id, so its
 * number (also a locked one), its Beat Board cards, shots, strips, breakdown and notes stay with it (D-173 Q1 a);
 * „Obnovit scénu“ puts the heading's text and the content back.
 *
 * Whole paragraphs moved into the stash keep their ids (marks anchored to them – ScriptNotes, citations,
 * revisions, formatting – are back when they are); a paragraph that is back in the script meanwhile (a
 * merge kept both) gets a new id when it returns – never two paragraphs with one id.
 *
 * A missing section is UNKNOWN (an older file): nothing is deleted on its behalf; the first item creates it
 * and marks it partial (stashPartial) until the shared document's stash is applied.
 *
 * History (as alternates', D-172): the stash is flattened into entries, a step remembers only the ones it
 * changed; undo / redo never loses anything – an entry a collaborator changed meanwhile stays as it is (`kept`).
 */
import { cleanStashItem, cleanStashPara, STASH_ITEMS_MAX, STASH_PARAS_MAX, STASH_REV, STASH_TITLE_MAX, stashPartial, uid, type Block, type BlockRevision, type MarkedBlock, type Project, type ProjectStash, type StashItem, type StashPara } from './types';
import { stableOrder, stableStringify } from './cloud/engine';
import type { TextMove, TextPiece } from './anchormove';
import { applyEdit } from './revisions';
import { getScenes, isOmittedHeading, OMITTED } from './scenes';
import { cleanShortText, clipText } from './shorttext';
import { flatMarks, groupMarks, joinSpans, noteIds, renewNotes, sameSpans, sliceSpans, spansKey, spansRecord, tidy, type Span, type TextMark } from './textmarks';

/**
 * A paragraph with its formatting (#353) and footnotes (#359) as it moves between the script and the stash: the
 * spans go with it (`StashPara.fm`) and come back with it.
 */
export type MBlock = MarkedBlock & {
  /** Its revision marks (#835); the key with undefined = it has none. */
  rev?: BlockRevision;
};

/**
 * The revision marks of what is in the stash (#835) wait among the project's (`revisions.marks`) under a key of their own –
 * by the id of the paragraph, of a scene left out (its heading) by the id of the item: the same id may be in the script too.
 */
export const stashRevKey = (id: string): string => `${STASH_REV}${id}`;
type WithRevs = Partial<Pick<Project, 'revisions'>>;

/** The marks on the characters `s`–`e`, for a paragraph of its own (the line's flag stays with the rest). */
function sliceRev(br: BlockRevision | undefined, s: number, e: number): BlockRevision | undefined {
  const m = (br?.m ?? []).map(([a, b, r]): [number, number, string] => [Math.max(a, s) - s, Math.min(b, e) - s, r]).filter(([a, b]) => b > a);
  return m.length ? { m } : undefined;
}
/** … of a whole text of this length. */
function fitRev(br: BlockRevision | undefined, length: number): BlockRevision | undefined {
  const m = sliceRev(br, 0, length)?.m ?? [];
  return m.length || br?.l ? { m, ...(br?.l ? { l: br.l } : {}) } : undefined;
}
/** Keeps the marks of a paragraph / an item in the stash (none: removed); true = they changed. */
function keepRev(p: Project, id: string, rev: BlockRevision | undefined): boolean {
  const marks = p.revisions?.marks;
  const key = stashRevKey(id);
  if (!marks || JSON.stringify(marks[key]) === JSON.stringify(rev)) return false;
  if (rev) marks[key] = JSON.parse(JSON.stringify(rev)) as BlockRevision;
  else delete marks[key];
  return true;
}

/** What is kept of marks `rev`: that there are none, where some were (those under the paragraph's own id may be another one's). */
export const orNone = (rev: BlockRevision | undefined, was: BlockRevision | undefined): BlockRevision | undefined => rev ?? (was ? { m: [] } : undefined);

/** The text of a paragraph / a scene's heading in the stash changed (a conflict decided): its marks stay on their letters. */
export function stashTextChanged(p: Project, id: string, was: string, now: string): void {
  const marks: Record<string, BlockRevision | undefined> = p.revisions.marks;
  const own = marks[stashRevKey(id)];
  // (A file from before #835 has them under the paragraph's own id.)
  const br = own ?? (p.blocks.some((b) => b.id === id) ? undefined : marks[id]);
  keepRev(p, id, orNone(applyEdit(br, was, now, null), br));
}

/** What a move into the stash or back does to the revision marks of the script (`Revisions.stashed`). */
export interface StashMarks {
  /** What stayed of the paragraphs changed. */
  move?: TextMove;
  /** The paragraphs put aside whole, with their texts. */
  away?: ReadonlyMap<string, string>;
  /** The paragraphs back in the script, with the marks they were put aside with. */
  back?: readonly { id: string; text: string; rev?: BlockRevision }[];
  /** What is there whole on both sides: the paragraph, its text and the id its marks have in the stash. */
  same?: readonly StashSame[];
}
export interface StashSame {
  id: string;
  text: string;
  key: string;
}

/**
 * The paragraphs that go (back) into the stash by Zpět / Znovu of a step take the marks they have in the script then (a
 * collaborator's may be among them): `now` = the script before it. What it gives is put on them once they are there.
 */
export function marksToStash(p: Project, same: readonly StashSame[], now: readonly Block[]): () => void {
  const text = new Map(now.map((b) => [b.id, b.text]));
  const marks: Readonly<Record<string, BlockRevision | undefined>> = p.revisions.marks;
  const revs = new Map(same.filter((x) => text.get(x.id) === x.text).map((x) => [x.key, { text: x.text, rev: fitRev(marks[x.id], x.text.length) }]));
  return () => {
    const put = (id: string, its: string) => {
      const x = revs.get(id);
      if (x?.text === its) keepRev(p, id, orNone(x.rev, marks[stashRevKey(id)] ?? marks[id]));
    };
    for (const it of stashOf(p).items) if (it.omit) put(it.id, it.heading ?? '');
    for (const x of stashOf(p).paras) put(x.id, x.text);
  };
}

/** Script paragraphs with their formatting (the editor's, by element) and their revision marks (`revs`). */
export function withMarks(blocks: readonly Block[], by: ReadonlyMap<string, readonly Span[]>, revs?: Readonly<Record<string, BlockRevision>>): MBlock[] {
  return blocks.map((b) => {
    const fm = spansRecord(by.get(b.id), b.text.length);
    return { ...b, ...(fm ? { fm } : {}), ...(revs ? { rev: revs[b.id] } : {}) };
  });
}

/** The formatting of paragraphs as the project keeps it (the editor takes exactly this). */
export const marksOf = (blocks: readonly MBlock[]): TextMark[] => flatMarks(new Map(blocks.filter((b) => b.fm?.length).map((b) => [b.id, b.fm!])), blocks);

/**
 * What a paragraph says – its text with its formatting and footnotes (#359) – for knowing whether text exists
 * somewhere already.
 */
export const versionKey = (text: string, fm: readonly Span[] | undefined): string =>
  // A footnote by its text and place (its id may be renewed where the text went back).
  `${text}\u0000${spansKey(tidy(fm ?? [], text.length).map((m) => (m.n ? { ...m, n: { id: 'x', text: m.n.text } } : m)))}`;

/** The versions (versionKey) of the script's and the stash's paragraphs. */
export function knownVersions(p: Pick<Project, 'blocks' | 'textMarks' | 'stash'>): Set<string> {
  const by = groupMarks(p.textMarks);
  return new Set([...p.blocks.map((b) => versionKey(b.text, by.get(b.id))), ...stashOf(p).paras.map((x) => versionKey(x.text, x.fm))]);
}

/** Paragraphs without their formatting and revision marks (what the project's script keeps). */
export const plainBlocks = (blocks: readonly MBlock[]): Block[] =>
  blocks.map((b) => {
    const { fm: _fm, rev: _rev, ...rest } = b;
    return rest;
  });

/** A paragraph's formatting set (none: removed). */
function setFmOf(b: MBlock, fm: readonly Span[] | undefined) {
  const r = spansRecord(fm, b.text.length);
  if (r) b.fm = r;
  else delete b.fm;
}

/** Shortcuts (tooltips, menus, the palette). */
export const STASH_KEYS = { take: 'Ctrl+Shift+E' } as const;

/** A place in the script: a paragraph and a character offset in it. */
export interface Point {
  id: string;
  offset: number;
}

const EMPTY: ProjectStash = Object.freeze({ items: Object.freeze([]) as unknown as StashItem[], paras: Object.freeze([]) as unknown as StashPara[] });

/** The project's stash; an empty one (read-only) when unknown. */
export const stashOf = (p: Pick<Project, 'stash'>): ProjectStash => p.stash ?? EMPTY;

/** The project's stash, made known when it was unknown (an older file). */
export function ensureStash(p: Project): ProjectStash {
  if (!p.stash) {
    p.stash = { items: [], paras: [] };
    stashPartial.add(p);
  }
  return p.stash;
}

const byOrder = <T extends { o: number; id: string }>(a: T, b: T) => a.o - b.o || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The items in their order (the newest first – a new item goes on top). */
export const stashItems = (p: Pick<Project, 'stash'>): StashItem[] => [...stashOf(p).items].sort(byOrder);

/** The paragraphs of an item in their order. */
export const itemParas = (p: Pick<Project, 'stash'>, itemId: string): StashPara[] => stashOf(p).paras.filter((x) => x.s === itemId).sort(byOrder);

/** The paragraphs of an item as script paragraphs. */
export function itemBlocks(p: Pick<Project, 'stash'>, itemId: string): MBlock[] {
  return itemParas(p, itemId).map(toBlock);
}

/** … with the revision marks they were put aside with (a file from before #835 has them under their ids only). */
export function itemRevBlocks(p: Project, itemId: string): MBlock[] {
  const marks: Readonly<Record<string, BlockRevision | undefined>> = p.revisions.marks;
  const script = new Set(p.blocks.map((b) => b.id));
  return itemBlocks(p, itemId).map((b) => ({ ...b, rev: fitRev(marks[stashRevKey(b.id)] ?? (script.has(b.id) ? undefined : marks[b.id]), b.text.length) }));
}

function toBlock(x: StashPara): MBlock {
  const b: MBlock = { id: x.id, type: x.type, text: x.text };
  if (x.synopsis) b.synopsis = x.synopsis;
  if (x.color) b.color = x.color;
  if (x.dual === 1) b.dual = 1;
  if (x.img && x.type === 'image') b.img = { ...x.img };
  setFmOf(b, x.fm);
  return b;
}

function toPara(b: MBlock, item: string, o: number): StashPara {
  const x: StashPara = { id: b.id, s: item, type: b.type, text: b.text, o };
  if (b.synopsis) x.synopsis = b.synopsis;
  if (b.color) x.color = b.color;
  if (b.dual === 1 && b.type === 'character') x.dual = 1;
  // An image paragraph's picture (#359, D-177) goes with it (the project keeps its data while it is here).
  if (b.img && b.type === 'image') x.img = { ...b.img };
  // Its formatting and footnotes (#359) go with it – a copy differing in them is another copy.
  const fm = spansRecord(b.fm, b.text.length);
  if (fm) x.fm = fm;
  return x;
}

/** The heading ids of omitted scenes -> their items. */
export function omittedScenes(p: Pick<Project, 'stash'>): Map<string, StashItem> {
  const out = new Map<string, StashItem>();
  for (const it of stashOf(p).items) if (it.omit) out.set(it.omit, it);
  return out;
}

/** Lower case without diacritics – for the filter. */
const fold = (s: string): string => s.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('cs');

/** What an item is called in the list: its title, the omitted scene's heading, or its first words. */
export function itemLabel(p: Pick<Project, 'stash'>, it: StashItem): string {
  if (it.title) return it.title;
  if (it.omit) return `Vypuštěná scéna: ${it.heading?.trim() || '(bez záhlaví)'}`;
  const first = itemParas(p, it.id).find((x) => x.text.trim());
  const t = (first?.text ?? '').replace(/\s+/g, ' ').trim();
  return t ? (t.length > 60 ? `${clipText(t, 59)}…` : t) : '(prázdná položka)';
}

/** Items whose title, heading or text contains the query (without regard to case and diacritics); empty = all. */
export function searchStash(p: Pick<Project, 'stash'>, query: string): StashItem[] {
  const q = fold(query.trim());
  const list = stashItems(p);
  if (!q) return list;
  return list.filter((it) => fold([it.title, it.heading ?? '', ...itemParas(p, it.id).map((x) => x.text)].join('\n')).includes(q));
}

function newOrder(p: Pick<Project, 'stash'>): number {
  const items = stashOf(p).items;
  return items.length ? Math.min(...items.map((x) => x.o)) - 1 : 0;
}

function roomFor(p: Pick<Project, 'stash'>, paras: number): string | null {
  const s = stashOf(p);
  if (s.items.length >= STASH_ITEMS_MAX) return `Odkladiště má už ${STASH_ITEMS_MAX.toLocaleString('cs')} položek – nějaké nejdřív smažte.`;
  if (s.paras.length + paras > STASH_PARAS_MAX) return `Odkladiště má příliš mnoho odstavců (nejvýš ${STASH_PARAS_MAX.toLocaleString('cs')}) – nějaké položky nejdřív smažte.`;
  return null;
}

/**
 * A new item from paragraphs (already out of the script). Its id, or an error (the limits – nothing changed).
 * `force`: text that would be lost otherwise (Z6) goes in over the limits (validation keeps twice as many).
 */
export function addItem(p: Project, blocks: readonly MBlock[], title = '', now = Date.now(), id = uid(), force = false): { item: StashItem } | { error: string } {
  const err = force ? null : roomFor(p, blocks.length);
  if (err) return { error: err };
  const s = ensureStash(p);
  const item: StashItem = { id, title: cleanShortText(title, STASH_TITLE_MAX), at: now, o: newOrder(p) };
  s.items.push(item);
  // An id the stash has already (a paragraph moved again after an undo kept its edited copy, a merge) or twice
  // among these: a new one – two paragraphs with one id would be one record (one of them lost).
  const used = new Set(s.paras.map((x) => x.id));
  blocks.forEach((b, i) => {
    const x = toPara(b, id, i);
    if (used.has(x.id)) x.id = uid();
    used.add(x.id);
    s.paras.push(x);
    keepRev(p, x.id, b.rev);
  });
  return { item };
}

/**
 * An item's small document saved over what the project has meanwhile (a collaborator, a merge): only what was
 * changed since `base` (the document as loaded / last saved) is written – a paragraph edited, added or removed
 * here; a paragraph a collaborator changed and nobody here stays theirs, one they added stays (after these).
 * False = no such item or nothing changed.
 */
export function saveItemDoc(p: Project, itemId: string, base: readonly MBlock[], mine: readonly MBlock[]): boolean {
  const s = p.stash;
  if (!s || !s.items.some((x) => x.id === itemId)) return false;
  const was = new Map(base.map((b) => [b.id, stableStringify(toPara(b, itemId, 0))]));
  const now = new Map(itemParas(p, itemId).map((x) => [x.id, x]));
  const mineIds = new Set(mine.map((b) => b.id));
  const out: MBlock[] = [];
  for (const b of mine) {
    const theirs = now.get(b.id);
    // Unchanged here but changed there: theirs. Removed there, unchanged here: stays removed.
    const same = was.get(b.id) === stableStringify(toPara(b, itemId, 0));
    if (same && theirs) out.push(toBlock(theirs));
    else if (same && was.has(b.id)) continue;
    else out.push(b);
  }
  // Added there (not in the base): kept, after these; removed here (in the base, not mine) and unchanged there: removed.
  for (const x of itemParas(p, itemId)) {
    if (mineIds.has(x.id)) continue;
    const old = was.get(x.id);
    if (old === undefined || old !== stableStringify({ ...x, o: 0 })) out.push(toBlock(x));
  }
  return setItemBlocks(p, itemId, out);
}

/** An item and its paragraphs removed; false = no such item. */
export function removeItem(p: Project, itemId: string): boolean {
  const s = p.stash;
  if (!s || !s.items.some((x) => x.id === itemId)) return false;
  for (const id of [itemId, ...itemParas(p, itemId).map((x) => x.id)]) keepRev(p, id, undefined);
  s.items = s.items.filter((x) => x.id !== itemId);
  s.paras = s.paras.filter((x) => x.s !== itemId);
  return true;
}

/** An item renamed; false = no such item or the same title. */
export function renameItem(p: Project, itemId: string, title: string): boolean {
  const it = p.stash?.items.find((x) => x.id === itemId);
  const t = cleanShortText(title, STASH_TITLE_MAX);
  if (!it || it.title === t) return false;
  it.title = t;
  return true;
}

/**
 * An item's paragraphs become exactly these (its small document edited): ids kept, places 0, 1, 2 … Paragraphs
 * of other items are never touched. The revision marks of a paragraph are changed only when it says them (`rev`).
 * False = no such item or nothing changed.
 */
export function setItemBlocks(p: Project, itemId: string, blocks: readonly MBlock[]): boolean {
  const s = p.stash;
  if (!s || !s.items.some((x) => x.id === itemId)) return false;
  // An id another item has (never by the editor – by a paste of the same id) or twice here: a new one.
  const used = new Set(s.paras.filter((x) => x.s !== itemId).map((x) => x.id));
  const list = blocks.map((b) => {
    const out = used.has(b.id) ? { ...b, id: uid() } : b;
    used.add(out.id);
    return out;
  });
  // Places kept where they can be (a paragraph added or moved gets one between its neighbours): a record whose
  // content did not change is never rewritten – a collaborator's edit of it stays (D-173, as research D-149).
  const now = itemParas(p, itemId);
  const prev = new Map(now.map((x) => [`sblk/${x.id}`, x.o]));
  const o = stableOrder('sblk', list.map((b) => b.id), prev);
  const next = list.map((b, i) => toPara(b, itemId, o[i]));
  const ids = new Set(list.map((b) => b.id));
  const script = new Set(p.blocks.map((b) => b.id));
  const known = (id: string): boolean => !!(p.revisions?.marks as Record<string, BlockRevision | undefined> | undefined)?.[stashRevKey(id)];
  /** Marks under the paragraph's own id (a file from before #835) are read from there no more. */
  const moved = (id: string): boolean => !script.has(id) && !known(id) && !!(p.revisions?.marks as Record<string, BlockRevision | undefined> | undefined)?.[id] && delete p.revisions.marks[id];
  const revs = [
    // (None while the script has or had a paragraph of the same id: that is kept too – its marks are not these.)
    ...list.map((b) => 'rev' in b && [moved(b.id), keepRev(p, b.id, fitRev(b.rev, b.text.length) ?? (script.has(b.id) || known(b.id) ? { m: [] } : undefined))].includes(true)),
    ...now.map((x) => !ids.has(x.id) && keepRev(p, x.id, undefined)),
  ].includes(true);
  if (stableStringify(now) === stableStringify(next)) return revs;
  s.paras = [...s.paras.filter((x) => x.s !== itemId), ...next];
  return true;
}

// ------------------------------------------------------------------ the script (pure: blocks in, blocks out)

/**
 * Blocks to go into the script: an id already there (or twice among them) gets a new one; so does a footnote
 * (#359) – one id = one footnote; its new id comes from where it goes (the same on every device, so two devices
 * putting back one item make one copy, never two).
 */
function freshIds(blocks: readonly MBlock[], script: readonly MBlock[], newId: () => string): MBlock[] {
  const used = new Set(script.map((b) => b.id));
  const notes = noteIds(script.map((b) => b.fm ?? []));
  return blocks.map((b) => {
    const out = { ...b };
    if (!out.id || used.has(out.id)) out.id = newId();
    used.add(out.id);
    if (out.fm) setFmOf(out, renewNotes(out.fm, notes, out.id));
    return out;
  });
}

/**
 * Cuts a selection out of the script: from `a` to `b` (either order). A collapsed selection takes its whole
 * paragraph. Paragraphs selected whole leave the script with their ids; a part of a paragraph leaves as a new
 * paragraph of its type (the rest stays in the paragraph). A selection ending at the very start of a
 * paragraph does not take it. Null = nothing but blank text selected.
 */
export function cutRange(script: readonly MBlock[], a: Point, b: Point, newId: () => string = uid): { script: MBlock[]; taken: MBlock[]; focus: Point; revs: StashMarks } | null {
  let ia = script.findIndex((x) => x.id === a.id);
  let ib = script.findIndex((x) => x.id === b.id);
  if (ia < 0 || ib < 0) return null;
  let sa = a.offset;
  let sb = b.offset;
  if (ia > ib || (ia === ib && sa > sb)) [ia, ib, sa, sb] = [ib, ia, sb, sa];
  if (ia === ib && sa === sb) {
    sa = 0;
    sb = script[ia].text.length;
  }
  if (ib > ia && sb === 0) {
    ib--;
    sb = script[ib].text.length;
  }
  const out: MBlock[] = script.slice(0, ia).map((x) => ({ ...x }));
  const taken: MBlock[] = [];
  let focus: Point | null = null;
  const away = new Map<string, string>();
  const was = new Map<string, string>();
  const now = new Map<string, string>();
  const pieces: TextPiece[] = [];
  for (let i = ia; i <= ib; i++) {
    const x = script[i];
    const s = i === ia ? Math.max(0, Math.min(sa, x.text.length)) : 0;
    const e = i === ib ? Math.max(s, Math.min(sb, x.text.length)) : x.text.length;
    if (s === 0 && e === x.text.length) {
      taken.push({ ...x });
      away.set(x.id, x.text);
      continue;
    }
    // A part: its formatting and footnotes go with it, the rest keeps its own (#359).
    if (e > s) {
      const part: MBlock = { id: newId(), type: x.type, text: x.text.slice(s, e) };
      setFmOf(part, sliceSpans(x.fm ?? [], s, e));
      part.rev = sliceRev(x.rev, s, e);
      taken.push(part);
    }
    const rest: MBlock = { ...x, text: x.text.slice(0, s) + x.text.slice(e) };
    setFmOf(rest, joinSpans(sliceSpans(x.fm ?? [], 0, s), s, sliceSpans(x.fm ?? [], e, x.text.length), x.text.length - e));
    out.push(rest);
    was.set(x.id, x.text);
    now.set(x.id, rest.text);
    pieces.push({ from: x.id, start: 0, end: s, to: x.id, at: 0 }, { from: x.id, start: e, end: x.text.length, to: x.id, at: s });
    focus ??= { id: rest.id, offset: s };
  }
  out.push(...script.slice(ib + 1).map((x) => ({ ...x })));
  if (!taken.some((x) => x.text.trim())) return null;
  if (!out.length) out.push({ id: newId(), type: 'action', text: '' });
  if (!focus) {
    const next = out[Math.min(ia, out.length - 1)];
    focus = { id: next.id, offset: 0 };
  }
  return { script: out, taken, focus, revs: { move: { was, now, pieces }, away } };
}

/**
 * Paragraphs put into the script at a place: in front of the paragraph when the place is at its start, after
 * it at its end, else the paragraph is split there (its rest after them, as Enter does). An empty paragraph at
 * the place is replaced. Ids already in the script are renewed. The caret goes to the end of the last one.
 */
export function insertAt(script: readonly MBlock[], at: Point, blocks: readonly MBlock[], newId: () => string = uid): { script: MBlock[]; focus: Point; move?: TextMove; revs?: StashMarks; fresh: MBlock[] } {
  const out = script.map((x) => ({ ...x }));
  let i = out.findIndex((x) => x.id === at.id);
  if (i < 0) i = out.length - 1;
  const x = out[i];
  const fresh = freshIds(blocks, out, newId);
  if (!fresh.length) return { script: out, focus: { id: x.id, offset: Math.min(at.offset, x.text.length) }, fresh };
  const off = Math.max(0, Math.min(at.offset, x.text.length));
  const before = x.text.slice(0, off);
  const after = x.text.slice(off);
  let move: TextMove | undefined;
  if (!x.text.trim() && !isOmittedHeading(x)) out.splice(i, 1, ...fresh);
  else if (!before.trim()) out.splice(i, 0, ...fresh);
  else if (!after.trim()) out.splice(i + 1, 0, ...fresh);
  else {
    // Split: each part keeps the formatting of its own text (#359).
    const lead = after.length - after.replace(/^ +/, '').length;
    const tail: MBlock = { id: newId(), type: x.type, text: after.slice(lead) };
    setFmOf(tail, sliceSpans(x.fm ?? [], off + lead, x.text.length));
    const head = sliceSpans(x.fm ?? [], 0, off);
    move = {
      was: new Map([[x.id, x.text]]),
      now: new Map([[x.id, before], [tail.id, tail.text]]),
      pieces: [
        { from: x.id, start: 0, end: off, to: x.id, at: 0 },
        { from: x.id, start: off + lead, end: x.text.length, to: tail.id, at: 0 },
      ],
    };
    x.text = before;
    setFmOf(x, head);
    out.splice(i + 1, 0, ...fresh, tail);
  }
  const last = fresh[fresh.length - 1];
  return { script: out, focus: { id: last.id, offset: last.text.length }, ...(move ? { move } : {}), revs: { back: fresh }, fresh };
}

/** `move`: text of the script that went to another paragraph (#790); `revs`: what the revision marks do (#835). */
export type ScriptResult = { script: MBlock[]; focus: Point; move?: TextMove; revs?: StashMarks } | { error: string };

/** The paragraphs an item was just made of, with the ids they have in it. */
const sameIn = (p: Project, itemId: string, blocks: readonly MBlock[]): StashSame[] => itemParas(p, itemId).map((x, i) => ({ id: blocks[i].id, text: x.text, key: x.id }));

/** The selection moved into a new item of the stash. */
export function takeSelection(p: Project, script: readonly MBlock[], a: Point, b: Point, title = '', now = Date.now(), newId: () => string = uid): (ScriptResult & { item?: StashItem }) {
  const cut = cutRange(script, a, b, newId);
  if (!cut) return { error: 'Není co odložit – označte text ve scénáři.' };
  const r = addItem(p, cut.taken, title, now, newId());
  if ('error' in r) return r;
  return { script: cut.script, focus: cut.focus, item: r.item, revs: { ...cut.revs, same: sameIn(p, r.item.id, cut.taken).filter((x) => cut.revs.away?.has(x.id)) } };
}

/**
 * A scene omitted: its content (up to the next heading or act break) becomes a new item of the stash; its
 * heading stays with its id and reads OMITTED.
 */
export function omitScene(p: Project, script: readonly MBlock[], headingId: string, now = Date.now(), newId: () => string = uid): ScriptResult & { item?: StashItem } {
  const s = getScenes([...script]).find((x) => x.id === headingId);
  if (!s) return { error: 'Scéna už ve scénáři není.' };
  const head = script[s.start];
  if (isOmittedHeading(head)) return { error: 'Scéna už je vypuštěná.' };
  if (p.stash?.items.some((x) => x.omit === headingId)) return { error: 'Scéna už je vypuštěná.' };
  const body = script.slice(s.start + 1, s.end).map((x) => ({ ...x }));
  const r = addItem(p, body, '', now, newId());
  if ('error' in r) return r;
  r.item.omit = headingId;
  r.item.heading = head.text;
  // The heading's formatting and footnotes (#359) wait with it.
  const hfm = spansRecord(head.fm, head.text.length);
  if (hfm) r.item.hfm = hfm;
  keepRev(p, r.item.id, head.rev);
  const revs: StashMarks = { move: { was: new Map([[headingId, head.text]]), now: new Map([[headingId, OMITTED]]), pieces: [] }, away: new Map(body.map((x) => [x.id, x.text])), same: [{ id: headingId, text: head.text, key: r.item.id }, ...sameIn(p, r.item.id, body)] };
  const omitted: MBlock = { ...head, text: OMITTED };
  delete omitted.fm;
  const out = [...script.slice(0, s.start).map((x) => ({ ...x })), omitted, ...script.slice(s.end).map((x) => ({ ...x }))];
  return { script: out, focus: { id: headingId, offset: OMITTED.length }, item: r.item, revs };
}

/**
 * An item back into the script, leaving the stash (D-173 Q3 a). An omitted scene whose heading is in the
 * script is restored there (its heading's text and its content after it – „Obnovit scénu“); else the item goes
 * to `at` (an omitted scene with its heading first, the heading's id when it is free).
 */
export function returnItem(p: Project, script: readonly MBlock[], itemId: string, at: Point | null, newId: () => string = uid): ScriptResult {
  const it = p.stash?.items.find((x) => x.id === itemId);
  if (!it) return { error: 'Položka už v odkladišti není.' };
  const blocks = itemRevBlocks(p, itemId);
  const keys = blocks.map((b) => b.id);
  const same = (fresh: readonly MBlock[]): StashSame[] => fresh.map((b, i) => ({ id: b.id, text: b.text, key: keys[i] }));
  if (it.omit) {
    const rev = fitRev((p.revisions.marks as Record<string, BlockRevision | undefined>)[stashRevKey(itemId)], (it.heading ?? '').length);
    const i = script.findIndex((x) => x.id === it.omit);
    // Restored in place only while the heading reads OMITTED – a heading rewritten meanwhile is never overwritten
    // (the scene goes to the place with its old heading as a new one, freshIds).
    if (i >= 0 && isOmittedHeading(script[i])) {
      const out = script.map((x) => ({ ...x }));
      out[i].text = it.heading ?? out[i].text;
      // Its formatting back (a footnote whose id is in the script meanwhile renewed).
      const notes = noteIds(out.filter((_, j) => j !== i).map((b) => b.fm ?? []));
      setFmOf(out[i], it.hfm ? renewNotes(it.hfm, notes, out[i].id) : undefined);
      const fresh = freshIds(blocks, out, newId);
      out.splice(i + 1, 0, ...fresh);
      removeItem(p, itemId);
      const last = fresh[fresh.length - 1] ?? out[i];
      return { script: out, focus: { id: last.id, offset: last.text.length }, revs: { back: [{ id: out[i].id, text: out[i].text, rev }, ...fresh], same: [{ id: out[i].id, text: out[i].text, key: itemId }, ...same(fresh)] } };
    }
    const head: MBlock = { id: it.omit, type: 'scene', text: it.heading ?? '', rev };
    setFmOf(head, it.hfm);
    blocks.unshift(head);
    keys.unshift(itemId);
  }
  if (!at) return { error: 'Klikněte do scénáře na místo, kam se má položka vrátit.' };
  if (!blocks.length) {
    removeItem(p, itemId);
    return { script: script.map((x) => ({ ...x })), focus: at };
  }
  const r = insertAt(script, at, blocks, newId);
  removeItem(p, itemId);
  return { ...r, revs: { ...r.revs, same: same(r.fresh) } };
}

/** The omitted scene restored: its item returned (its heading must be in the script). */
export function unomitScene(p: Project, script: readonly MBlock[], headingId: string, newId: () => string = uid): ScriptResult {
  const it = p.stash?.items.find((x) => x.omit === headingId);
  if (!it) return { error: 'Obsah vypuštěné scény v odkladišti není – záhlaví OMITTED můžete přepsat ručně.' };
  return returnItem(p, script, it.id, null, newId);
}

// ------------------------------------------------------------------ history (Zpět / Znovu)

/** key -> value: `i:<id>` an item, `p:<id>` a paragraph, `r:<id>` the revision marks of either (JSON). */
export type StashEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface StashStep {
  before: Change;
  after: Change;
}

export function stashEntries(p: Pick<Project, 'stash'> & WithRevs): StashEntries {
  const e: StashEntries = new Map();
  const s = stashOf(p);
  for (const x of s.items) e.set(`i:${x.id}`, stableStringify(x));
  for (const x of s.paras) e.set(`p:${x.id}`, stableStringify(x));
  for (const { id } of [...s.items, ...s.paras]) {
    const rev = p.revisions?.marks[stashRevKey(id)];
    if (rev) e.set(`r:${id}`, JSON.stringify(rev));
  }
  return e;
}

export function diffStash(a: StashEntries, b: StashEntries): StashStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

function parse(k: string, v: string): StashItem | StashPara | null {
  try {
    const raw = JSON.parse(v) as unknown;
    return k.startsWith('i:') ? cleanStashItem(raw) : cleanStashPara(raw);
  } catch {
    return null;
  }
}

/**
 * Undoes / redoes a step on the stash as it is now. Never loses anything: an entry changed meanwhile (a
 * collaborator, a merge) stays as it is – the step leaves it out (`kept`). 'applied' = exactly the step.
 */
export function applyStashStep(p: Project, step: StashStep, dir: 'undo' | 'redo'): 'applied' | 'kept' {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const s = ensureStash(p);
  const cur = stashEntries(p);
  let kept = false;
  const remove = new Set<string>();
  const put = new Map<string, StashItem | StashPara>();
  const stay = new Set<string>();
  for (const [k, want] of to) {
    if (k.startsWith('r:')) continue;
    const now = cur.get(k);
    if (now === want) continue;
    if (now !== from.get(k)) {
      kept = true;
      stay.add(k.slice(2));
      continue;
    }
    if (want === undefined) remove.add(k);
    else {
      const x = parse(k, want);
      if (x) put.set(k, x);
    }
  }
  const apply = <T extends { id: string }>(list: T[], pre: string): T[] => {
    const out = list.filter((x) => !remove.has(pre + x.id)).map((x) => (put.get(pre + x.id) as unknown as T | undefined) ?? x);
    for (const [k, x] of put) if (k.startsWith(pre) && !list.some((y) => pre + y.id === k)) out.push(x as unknown as T);
    return out;
  };
  s.items = apply(s.items, 'i:');
  s.paras = apply(s.paras, 'p:');
  // The revision marks go with what they are on; ones changed meanwhile (the revisions cleared) do not come back.
  for (const [k, want] of to) {
    const id = k.slice(2);
    if (!k.startsWith('r:') || stay.has(id) || (want !== undefined && cur.get(k) !== from.get(k))) continue;
    keepRev(p, id, want === undefined ? undefined : (JSON.parse(want) as BlockRevision));
  }
  // (Also a „none“ kept since the step.)
  for (const k of remove) keepRev(p, k.slice(2), undefined);
  // Paragraphs kept (changed meanwhile) whose item the step removed: the item stays – never hidden text.
  for (const id of new Set(s.paras.map((x) => x.s))) {
    if (s.items.some((x) => x.id === id)) continue;
    const was = [from.get(`i:${id}`), to.get(`i:${id}`)].map((v) => (v ? parse(`i:${id}`, v) : null)).find(Boolean) as StashItem | undefined;
    s.items.push(was ?? { id, title: '', at: Date.now(), o: newOrder(p) });
    // (With the marks of its heading.)
    const rev = cur.get(`r:${id}`);
    if (rev) keepRev(p, id, JSON.parse(rev) as BlockRevision);
    kept = true;
  }
  // … and it may be in the script again: that it has no marks here is kept too (those under its own id are not its).
  for (const x of s.paras) if (stay.has(x.id) && p.revisions && !(stashRevKey(x.id) in p.revisions.marks)) keepRev(p, x.id, { m: [] });
  return kept ? 'kept' : 'applied';
}

// ------------------------------------------------------------------ around the stash (#355 follow-ups)

/** Title of the item that keeps text typed into paragraphs a collaborator moved into the stash meanwhile. */
export const TYPED_TITLE = 'Psáno během odložení';
export const TYPED_MSG = 'Kolega mezitím přesunul do odkladiště odstavec, do kterého jste psali – vaše znění je v odkladišti jako položka „Psáno během odložení“.';

/**
 * Paragraphs this device was typing into while a collaborator moved them into the stash (shared work, Z6):
 * gone from the incoming script, newly in the incoming stash (not in `before`'s), and their text here differs
 * from the stashed one. Nothing is merged or overwritten – the caller keeps them as a new item.
 */
export function typedIntoStashed(mine: readonly MBlock[], before: Pick<Project, 'stash'>, next: Pick<Project, 'stash' | 'blocks'>): MBlock[] {
  const inScript = new Set(next.blocks.map((b) => b.id));
  const had = new Set(stashOf(before).paras.map((x) => x.id));
  const stashed = new Map(stashOf(next).paras.map((x) => [x.id, x]));
  const out: MBlock[] = [];
  for (const b of mine) {
    if (inScript.has(b.id) || had.has(b.id)) continue;
    const x = stashed.get(b.id);
    // Typed here: its text, or only its formatting / footnotes (#359) – a change too.
    if (x && (x.text !== b.text || !sameSpans(x.fm, spansRecord(b.fm, b.text.length))) && b.text.trim()) out.push({ ...b });
  }
  return out;
}

/** The export dialog's line about the stash (it is never exported); '' = nothing to say. */
export function stashExportNote(p: Pick<Project, 'stash' | 'blocks'>): string {
  const n = stashOf(p).items.length;
  const omitted = p.blocks.some((b) => isOmittedHeading(b));
  if (!n && !omitted) return '';
  const parts: string[] = [];
  if (n) parts.push(`Odkladiště (${n} ${n === 1 ? 'položka' : n < 5 ? 'položky' : 'položek'}) se neexportuje – zůstává jen v projektu.`);
  if (omitted) parts.push('Vypuštěné scény mají ve výstupu jen řádek s číslem a „OMITTED“.');
  return parts.join(' ');
}

/** The delete-scene question's explanation: what happens to the content (an omitted scene's is in the stash). */
export function deleteSceneNote(p: Pick<Project, 'stash' | 'blocks'>, headingId: string): string {
  const omitted = omittedScenes(p).has(headingId) && p.blocks.some((b) => b.id === headingId && isOmittedHeading(b));
  return omitted
    ? 'Smaže se jen záhlaví OMITTED. Obsah scény zůstane v odkladišti jako položka a půjde vrátit do scénáře na místo kurzoru.'
    : 'Smaže se záhlaví i celý obsah scény (do odkladiště se nepřesune – k tomu slouží „Vypustit scénu“).';
}
