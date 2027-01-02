/**
 * Merge conflict records (D-036, D-037): ids from the content and the union of two lists.
 *
 * A conflict's state only moves forward (open → resolved → gone). Two lists are combined record by
 * record: the later state wins, content comes from whichever side has it. This is what keeps a
 * resolved conflict resolved when an older file or a device that was offline brings it back.
 */
import { flatMarks, groupMarks, shift as shiftMarks, shiftMany, type Span } from './textmarks';
import { Block, cleanPageLayout, CONFLICT_LIMITS, ConflictKind, ConflictPlace, ELEMENT_LABELS, laneOf, laterState, MergeConflict, normalizeConflicts, Project, STANDARD_GEOMETRY } from './types';
import { checkImageDataUrl } from './imagedata';
import { clipText } from './shorttext';
import { stashTextChanged } from './stash';
import { inPair, textDiff } from './textdiff';
import { resizeAct } from './story';
import { catInfo, setCategory } from './breakdowntags';

/** cyrb53 – a small, fast 53-bit string hash (public domain). Not cryptographic; ids only. */
export function hash53(str: string, seed = 0): number {
  return new Hash53(seed).add(str).value();
}

/** `hash53` of a text that comes in pieces. */
export class Hash53 {
  private h1: number;
  private h2: number;
  constructor(seed = 0) {
    this.h1 = 0xdeadbeef ^ seed;
    this.h2 = 0x41c6ce57 ^ seed;
  }
  add(str: string): this {
    let { h1, h2 } = this;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    this.h1 = h1;
    this.h2 = h2;
    return this;
  }
  value(): number {
    let { h1, h2 } = this;
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }
}

/** Short hash of a value (e.g. the version chosen when resolving). */
export function valueHash(v: string): string {
  return hash53(v.normalize('NFC')).toString(36);
}

/** Id of a conflict from its parts (NFC, so the same text typed differently gives the same id). */
export function conflictId(parts: unknown[]): string {
  const s = JSON.stringify(parts, (_k, v: unknown) => (typeof v === 'string' ? v.normalize('NFC') : v));
  return 'mc' + hash53(s).toString(36);
}

/**
 * A text / value / image conflict: the two versions sorted, so two devices that find the same conflict
 * (each with the other side as its own) make one record.
 */
export function valueConflictId(kind: ConflictKind, place: ConflictPlace, a: string, b: string): string {
  return conflictId([kind, place.col, place.item, place.field, [a, b].map((x) => x.normalize('NFC')).sort()]);
}

/** A conflict copy of a whole project: the same version kept twice is one record. */
export function copyConflictId(src: 'drive' | 'shared' | 'file', key: string, version: string): string {
  return conflictId(['copy', src, key, version]);
}

/** Ends the id of a local file's copy record (generated ids never contain '-'). */
export const FILE_COPY_SUFFIX = '-file';

/** Record of a conflict copy of a local project file (the file's other version kept as its own project, #29). */
export function fileCopyConflict(path: string, file: string, copyContent: string, by?: string): MergeConflict {
  // The id says it is a local file's copy: an older version that rewrites the source to 'drive' keeps the id (#29).
  return { id: copyConflictId('file', path, valueHash(copyContent)) + FILE_COPY_SUFFIX, state: 'open', kind: 'copy', copy: { file, src: 'file' }, at: new Date().toISOString(), ...(by ? { by } : {}) };
}

/** Ends the id of a record of another device's save overwritten on Drive and not found there any more (#641, D-230). */
export const OVERWRITTEN_SUFFIX = '-over';
export const isOverwritten = (c: Pick<MergeConflict, 'id' | 'kind'>): boolean => c.kind === 'copy' && c.id.endsWith(OVERWRITTEN_SUFFIX);
/** Where that save is and what to do – said at once and in the conflict list. */
export const OVERWRITTEN_WHERE =
  'Přepsané uložení se v historii souboru na Google Disku nepodařilo najít. Zůstalo v zařízení, které ho uložilo: otevřete v něm tento projekt a EZDraft jeho úpravy doplní. Dokud to neuděláte, mohou v projektu chybět.';
/** Record of that save (a kind of copy record, so that every version of the app keeps it). */
export function overwrittenConflict(fileId: string, h: string, file: string, by?: string): MergeConflict {
  return { id: conflictId(['copy', 'over', fileId, h]) + OVERWRITTEN_SUFFIX, state: 'open', kind: 'copy', copy: { file: clipText(file, 200), src: 'drive' }, at: new Date().toISOString(), ...(by ? { by } : {}) };
}

/** Conflict copies a device already knows (#29): announced or made here; `since` = when it started keeping them. */
export interface SeenCopies {
  since: string;
  ids: string[];
}

/**
 * Conflict-copy records of a list this device doesn't know yet (#29): not announced or made here, and
 * found after the device started keeping them (older ones were there before – never announced late).
 * A deleted record's trace has no kind: never counted. Resolved ones count – this device never saw them (but not an
 * overwritten save brought back since: nothing is missing).
 */
export function unseenCopies(list: MergeConflict[] | undefined, seen: SeenCopies): MergeConflict[] {
  const known = new Set(seen.ids);
  return (list ?? []).filter((c) => c.kind === 'copy' && c.state !== 'gone' && !known.has(c.id) && !(c.state === 'resolved' && isOverwritten(c)) && !!c.at && c.at >= seen.since);
}

/**
 * Where a conflict copy made on a device is (#115): a local file's only in the app (Documents); a shared
 * project's in the app there, in a browser kept in it (the Hub). Said of the device that made it – not this one.
 */
export function deviceCopyWhere(src: string | undefined): string {
  return src === 'file' ? 'v zařízení, kde vznikla, ve složce Dokumenty › AIDraft' : 'v zařízení, kde vznikla (v aplikaci ve složce Dokumenty › AIDraft, v prohlížeči na úvodní stránce)';
}

/** Records of overwritten saves the project contains by now (`hs` = what it was made from): resolved by themselves. */
export function closeOverwritten(p: Project, fileId: string, hs: string[]): void {
  const open = (p.mergeConflicts ?? []).filter((c) => c.state === 'open' && isOverwritten(c));
  if (!open.length) return;
  const ids = new Set(hs.map((h) => conflictId(['copy', 'over', fileId, h]) + OVERWRITTEN_SUFFIX));
  for (const c of open) if (ids.has(c.id)) Object.assign(c, { state: 'resolved', res: { how: 'edited', at: new Date().toISOString() } });
}

/** Where a conflict copy is (as the conflict panel says it). */
function copyPlace(src: string | undefined): string {
  return src === 'shared' || src === 'file' ? deviceCopyWhere(src) : 'na Google Disku vedle projektu';
}

/** How many copy names a message lists; the rest are counted. */
const COPY_NAMES = 3;

/**
 * The sentence about conflict copies another device made (#29): their names and where they are – the
 * project may lack what is in them ("nothing was lost" is never said about it). '' = none.
 */
export function copySentence(all: MergeConflict[]): string {
  if (!all.length) return '';
  const copies = all.filter((c) => !isOverwritten(c));
  // An overwritten save another device couldn't find (D-230): no copy of it exists.
  const lost = copies.length < all.length ? `Dvě zařízení uložila projekt na Google Disk ve stejnou chvíli. ${OVERWRITTEN_WHERE}` : '';
  if (!copies.length) return lost;
  const names = copies.slice(0, COPY_NAMES).map((c) => (c.copy?.file ? `„${c.copy.file}“` : 'konfliktní kopie'));
  const rest = copies.length - names.length;
  const list = rest > 0 ? `${names.join(', ')} a ${rest} ${rest === 1 ? 'další' : 'dalších'}` : names.length > 1 ? `${names.slice(0, -1).join(', ')} a ${names[names.length - 1]}` : names[0];
  const srcs = new Set(copies.map((c) => (c.copy?.src === 'shared' || c.copy?.src === 'file' ? 'device' : 'drive')));
  const where = srcs.size === 1 ? ` ${copyPlace(copies[0].copy?.src)}` : ' (kde je najdete, ukazuje seznam konfliktů)';
  const what = copies.length === 1 ? `jednu verzi projektu jako samostatný projekt ${list}${where}` : `verze projektu jako samostatné projekty ${list}${where}`;
  return `Jiné zařízení při slučování uložilo ${what}. Pokud vám v projektu něco chybí, najdete to tam.${lost ? ` ${lost}` : ''}`;
}

/** Record of a conflict copy of a shared project (the own version kept as its own project). */
export function sharedCopyConflict(pid: string, file: string, copyContent: string, by?: string): MergeConflict {
  return { id: copyConflictId('shared', pid, valueHash(copyContent)), state: 'open', kind: 'copy', copy: { file, src: 'shared' }, at: new Date().toISOString(), ...(by ? { by } : {}) };
}

/**
 * Union of two conflict lists: every record of either side; the same id -> the later state, content
 * from the first side that has it. Commutative in the states, idempotent. Undefined when both are empty.
 */
export function unionConflicts(a: MergeConflict[] | undefined, b: MergeConflict[] | undefined): MergeConflict[] | undefined {
  if (!a?.length && !b?.length) return undefined;
  const out = new Map<string, MergeConflict>();
  for (const c of [...(a ?? []), ...(b ?? [])]) {
    const prev = out.get(c.id);
    if (!prev) {
      out.set(c.id, { ...c });
      continue;
    }
    const state = laterState(prev.state, c.state);
    // The same id with different content (found on two devices): the same choice everywhere, in any
    // order – otherwise each device would write its own back on every push.
    const merged: MergeConflict = { ...canonical(prev, c), state };
    if (state === 'resolved' || state === 'gone') {
      // A trace keeps only the chosen version; picked the same way everywhere.
      const trim = (r: MergeConflict['res']) => (state === 'gone' && r ? (r.chosen ? { chosen: r.chosen } : undefined) : r);
      const res = [trim(prev.res), trim(c.res)].filter((r): r is NonNullable<MergeConflict['res']> => !!r && Object.keys(r).length > 0);
      if (res.length) merged.res = res.sort((x, y) => (key(x) < key(y) ? -1 : 1))[0];
      else delete merged.res;
    }
    out.set(c.id, merged);
  }
  return normalizeConflicts([...out.values()]);
}

const key = (v: unknown) => JSON.stringify(v, (_k, x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
const contentKey = ({ id: _i, state: _s, res: _r, ...content }: MergeConflict) => key(content);

/**
 * Of two records with the same id: the one with content; both -> the smaller content. The same order
 * as merge3 compares what the shared document stores (deterministic on every device).
 */
export function canonical(a: MergeConflict, b: MergeConflict): MergeConflict {
  const ka = contentKey(a);
  const kb = contentKey(b);
  if (ka === '{}') return kb === '{}' ? (ka <= kb ? a : b) : b;
  if (kb === '{}') return a;
  return ka <= kb ? a : b;
}

/** Adds conflict records to a project (union – nothing already there goes back). */
export function addConflicts(p: Project, add: MergeConflict[]): void {
  const u = unionConflicts(p.mergeConflicts, add);
  if (u) p.mergeConflicts = u;
  else delete p.mergeConflicts;
}

/**
 * The shared list onto the open project (like applySharedBoard): a union, so records the local project
 * has and the shared document doesn't yet are kept (the next push sends them).
 */
export function applySharedConflicts(dst: Project, src: Project): void {
  addConflicts(dst, src.mergeConflicts ?? []);
}

// ------------------------------------------------------------------ markers in text (D-037, D-063)

/**
 * A conflict marker in a text: `⟦druhá verze: …⟧` (also `{{druhá verze: …}}`, any case, NFD).
 * Group 1 / 2: the other version. The ⟦ form never contains ⟧ (formatMarker picks the other form).
 */
const MARKER_SRC = '⟦\\s*druh(?:á|a\\u0301|a)\\s+verze\\s*:\\s*([^⟧]*?)\\s*⟧|\\{\\{\\s*druh(?:á|a\\u0301|a)\\s+verze\\s*:\\s*([\\s\\S]*?)\\s*\\}\\}';
export const markerRe = (): RegExp => new RegExp(MARKER_SRC, 'giu');
/** A marker with the space before it (one token when merging: it stays with its sentence). */
export const markerTokenRe = (): RegExp => new RegExp(`[ \\t]?(?:${MARKER_SRC})`, 'giu');
const MARKER_ONE = new RegExp(`^[ \\t]?(?:${MARKER_SRC})$`, 'iu');

/** Whether a token is one whole marker. */
export function isMarker(t: string): boolean {
  // (Asked about every word of a merged text: its last character says no at once.)
  return (t.endsWith('⟧') || t.endsWith('}')) && MARKER_ONE.test(t);
}

/** The markers of a text: where, and the other version each holds. */
export function findMarkers(text: string): { start: number; end: number; other: string }[] {
  const out: { start: number; end: number; other: string }[] = [];
  for (const m of text.matchAll(markerRe())) out.push({ start: m.index!, end: m.index! + m[0].length, other: m[1] ?? m[2] ?? '' });
  return out;
}

/** The other version of one marker token. */
export function markerOther(t: string): string {
  const m = MARKER_ONE.exec(t);
  return m ? (m[1] ?? m[2] ?? '') : '';
}

/** A marker holding `other` (empty = the other side deleted it). */
export function formatMarker(other: string): string {
  if (!other.includes('⟧')) return `⟦druhá verze: ${other}⟧`;
  if (!other.includes('}}') && !other.endsWith('}')) return `{{druhá verze: ${other}}}`;
  return `⟦druhá verze: ${other.replace(/⟧/g, ']')}⟧`; // both brackets in it: only the marker loses one (the record keeps it)
}

/** The text without its markers (and the space before each) – what is printed / exported. */
export function stripMarkers(text: string): string {
  return text.replace(new RegExp(`[ \\t]?(?:${MARKER_SRC})`, 'giu'), '');
}

/** Text compared as the same version (NFC, white space). */
export function sameVersion(a: string, b: string): boolean {
  const n = (s: string) => s.normalize('NFC').replace(/\s+/g, ' ').trim();
  return n(a) === n(b);
}

/**
 * The project as printed / exported (D-063): markers left out of every longer text – the kept
 * version only. Revision marks of a script element follow its text. The project itself is unchanged.
 */
export function withoutMarkers(p: Project, shift?: (marks: unknown, from: string, to: string) => unknown): Project {
  const has = (t: string | undefined) => !!t && /⟦|\{\{/.test(t) && findMarkers(t).length > 0;
  const out = JSON.parse(JSON.stringify(p)) as Project;
  const strip = (t: string) => stripMarkers(t);
  // The formatting of the text (#353) moves with each removed span too.
  const fm = out.textMarks ? groupMarks(out.textMarks) : null;
  for (const b of out.blocks) {
    if (has(b.text)) {
      // One marker at a time, so the revision marks move with each removed span.
      let text = b.text;
      for (let m = findMarkers(text)[0]; m; m = findMarkers(text)[0]) {
        const start = m.start > 0 && /[ \t]/.test(text[m.start - 1]) ? m.start - 1 : m.start;
        const next = text.slice(0, start) + text.slice(m.end);
        if (shift && out.revisions.marks[b.id]) {
          const moved = shift(out.revisions.marks[b.id], text, next);
          if (moved) out.revisions.marks[b.id] = moved as never;
          else delete out.revisions.marks[b.id];
        }
        const spans = fm?.get(b.id);
        if (spans) fm!.set(b.id, shiftMarks(spans, text, next));
        text = next;
      }
      b.text = text;
    }
    if (has(b.synopsis)) b.synopsis = strip(b.synopsis!);
  }
  if (fm) {
    const marks = flatMarks(fm, out.blocks);
    if (marks.length) out.textMarks = marks;
    else delete out.textMarks;
  }
  for (const k of out.beatBoard.beats) {
    if (has(k.text)) k.text = strip(k.text);
    for (const c of k.comments ?? []) if (has(c.text)) c.text = strip(c.text);
  }
  for (const n of out.notes as unknown as { text?: string; replies?: { text?: string }[] }[]) {
    if (has(n.text)) n.text = strip(n.text!);
    for (const r of n.replies ?? []) if (has(r.text)) r.text = strip(r.text!);
  }
  for (const e of out.bible.entities as unknown as { description?: string }[]) if (has(e.description)) e.description = strip(e.description!);
  for (const l of out.bible.links as unknown as { note?: string }[]) if (has(l.note)) l.note = strip(l.note!);
  for (const i of out.budget.items as unknown as { note?: string }[]) if (has(i.note)) i.note = strip(i.note!);
  for (const x of out.shots ?? []) if (has(x.description)) x.description = strip(x.description);
  for (const x of out.research?.notes ?? []) {
    if (has(x.text)) {
      const was = x.text;
      x.text = strip(x.text);
      // A note's formatting (#352 part B) moves with the removed markers.
      if (x.fm?.length) x.fm = shiftMany(x.fm, was, x.text);
    }
    if (x.quote && has(x.quote)) x.quote = strip(x.quote);
  }
  for (const d of out.schedule.days as unknown as { notes?: string }[]) if (has(d.notes)) d.notes = strip(d.notes!);
  for (const x of out.alts ?? []) if (has(x.text)) x.text = strip(x.text);
  for (const x of out.stash?.paras ?? []) if (has(x.text)) x.text = strip(x.text);
  for (const x of out.stash?.items ?? []) if (has(x.heading)) x.heading = strip(x.heading!);
  // The intro pages (#344, D-168) merge as a longer text: printed without markers.
  const intro = (out.meta as { intro?: string }).intro;
  if (has(intro)) (out.meta as { intro?: string }).intro = strip(intro!);
  return out;
}

// ------------------------------------------------------------------ the list in the app (D-064, K3)

const BLOCK_NAMES: Record<string, string> = {
  scene: 'Hlavička scény',
  action: 'Akce',
  character: 'Postava',
  dialogue: 'Dialog',
  parenthetical: 'Poznámka v závorce',
  transition: 'Přechod',
  shot: 'Záběr',
  general: 'Obecný text',
  act: 'Nový akt',
  note: 'Pracovní poznámka',
  image: 'Obrázek',
};
const FIELD_NAMES: Record<string, string> = {
  text: 'text',
  fm: 'formátování',
  resolved: 'vyřešená',
  tag: 'štítek',
  aliases: 'přezdívky',
  dayRate: 'denní sazba',
  // The scene breakdown (D-171)
  bd: 'kategorie rozpisu',
  kind: 'druh položky',
  entityId: 'položka rozpisu',
  // The page layout (D-148)
  target: 'cílový počet stran',
  top: 'horní okraj',
  bottom: 'dolní okraj',
  lpi: 'řádkování',
  std: 'zachovat standard',
  // The rules of the pages (#298)
  width: 'šířka řádku',
  breakAnywhere: 'dělení přes stranu',
  // The format template (#356, D-178)
  format: 'šablona formátu',
  title: 'název',
  name: 'jméno',
  description: 'popis',
  note: 'poznámka',
  notes: 'poznámky',
  synopsis: 'synopse',
  type: 'typ',
  color: 'barva',
  // A dual dialogue mark of a joined / deleted element (#350): its record names it.
  dual: 'dvojitý dialog',
  label: 'popisek',
  date: 'datum',
  callTime: 'čas srazu',
  category: 'kategorie',
  credit: 'titulek',
  author: 'autor',
  source: 'předloha',
  contact: 'kontakt',
  draftDate: 'datum verze',
  // Title page, intro pages, header and footer (#344).
  subtitle: 'podtitul',
  contactR: 'kontakt vpravo',
  intro: 'úvodní strany',
  hdrL: 'záhlaví vlevo',
  hdrC: 'záhlaví uprostřed',
  hdrR: 'záhlaví vpravo',
  ftrL: 'zápatí vlevo',
  ftrC: 'zápatí uprostřed',
  ftrR: 'zápatí vpravo',
  hfFirst: 'záhlaví na první straně',
  // Tasks (D-174)
  due: 'termín',
  done: 'hotovo',
  image: 'obrázek',
  pageCountEighths: 'délka v osminách strany',
  rate: 'sazba',
  quantity: 'množství',
  size: 'velikost',
  angle: 'úhel',
  move: 'pohyb',
  sceneId: 'scéna',
  laneId: 'linka',
  start: 'začátek',
  length: 'délka',
  images: 'obrázky',
  unit: 'jednotka',
  perShootDay: 'na natáčecí den',
  // Research (D-149)
  quote: 'citát',
  page: 'strana',
  ref: 'zdroj',
  locator: 'místo ve zdroji',
  authors: 'autoři',
  editors: 'editoři',
  year: 'rok',
  container: 'časopis / sborník',
  publisher: 'nakladatel',
  place: 'místo vydání',
  edition: 'vydání',
  volume: 'ročník',
  issue: 'číslo',
  pages: 'strany',
  doi: 'DOI',
  url: 'URL',
  isbn: 'ISBN',
  accessed: 'datum citování',
  lang: 'jazyk',
  key: 'citační klíč',
};

type Seg = { key: string; id?: string };
function segments(path: string): Seg[] {
  if (!path) return [];
  return path.split('.').map((s) => {
    const m = /^([^[\]]*)\[([^\]]*)\]$/.exec(s);
    return m ? { key: m[1], id: m[2] } : { key: s };
  });
}

// ------------------------------------------------------------------ an edit of a deleted item (#571, D-199)

/** What the collections are called in a label of an item that is no longer in the project. */
const ITEM_NAMES: Record<string, string> = {
  beats: 'Kartička',
  acts: 'Akt',
  lanes: 'Linka',
  bseq: 'Sekvence',
  notes: 'Poznámka ve scénáři',
  bible: 'Položka Bible',
  blinks: 'Vazba v Bibli',
  bmark: 'Rozpis scény · značka',
  bcat: 'Rozpis scény · kategorie',
  budget: 'Položka rozpočtu',
  shots: 'Záběr',
  rnote: 'Poznámka rešerše',
  rref: 'Zdroj',
  rcite: 'Citace',
  wtask: 'Úkol',
  wst: 'Stav',
  alt: 'Alternativa odstavce',
  stash: 'Položka odkladiště',
  sblk: 'Odstavec v odkladišti',
  tr: 'Překlad odstavce',
  brn: 'Větev',
  sdays: 'Natáčecí den',
  strips: 'Natáčecí plán · pruh',
  footnote: 'Poznámka pod čarou',
};

/** A field of a script line in words: its colour is the plot line of the scene (D-132). */
const lineField = (f: string): string => (f === 'color' ? 'dějová linka' : FIELD_NAMES[f] ?? f);

/** The fields of a sequence (one-letter names, D-143). */
const SEQ_FIELDS: Record<string, string> = { n: 'název', a: 'akt', s: 'začátek', l: 'délka' };

/** Said when a text was written into an item a collaborator deleted meanwhile (`keepDeletedEdit` returned true). */
export const DELETED_EDIT_MSG = 'Položka, do které jste psali, byla mezitím smazána. Váš text najdete v seznamu Konflikty sloučení.';

/** An item in words from its data as it was, e.g. „Natáčecí den „Hrad“ · poznámky“ (it may be gone from the project). */
function deletedLabel(col: string, was: unknown, field: string): string {
  const x = (was && typeof was === 'object' ? was : {}) as Record<string, unknown>;
  // A paragraph of the script (#577): its kind and its scene.
  if (col === 'blocks') {
    const scene = typeof x.scene === 'string' && x.type !== 'scene' ? x.scene.replace(/\s+/g, ' ').trim() : '';
    return `${BLOCK_NAMES[String(x.type)] ?? 'Odstavec'}${scene ? ` ve scéně „${scene.length > 60 ? `${clipText(scene, 59)}…` : scene}“` : ''} · ${FIELD_NAMES[field] ?? field}`;
  }
  const raw = [x.title, x.name, x.n, x.description, x.label, x.date, col === 'footnote' ? x.text : undefined].find((v): v is string => typeof v === 'string' && !!v.trim()) ?? '';
  const name = raw.replace(/\s+/g, ' ').trim();
  const f = field.replace(/^.*\./, '').replace(/\[.*$/, '');
  const sub = /^replies\[/.test(field) ? 'odpověď' : /^comments\[/.test(field) ? 'komentář' : col === 'bseq' ? SEQ_FIELDS[f] ?? f : FIELD_NAMES[f] ?? f;
  return `${ITEM_NAMES[col] ?? col}${name ? ` „${name.length > 60 ? `${clipText(name, 59)}…` : name}“` : ''} · ${sub}`;
}

/**
 * The record of an edit of an item a collaborator deleted (kind 'deleted', D-199): `kept` = the item in words,
 * `other` = the edited text. `salt` = a part of the id beside the place (a text with no item to be read from).
 */
export function deletedRecord(place: ConflictPlace, was: unknown, text: string, salt?: string, at = new Date().toISOString()): MergeConflict {
  const c: MergeConflict = { id: conflictId(['deleted', place.col, place.item, place.field, ...(salt === undefined ? [] : [salt])]), state: 'open', kind: 'deleted', place, kept: deletedLabel(place.col, was, place.field), at };
  if (text.length <= CONFLICT_LIMITS.value) c.other = text;
  else c.cut = true;
  return c;
}

/** Whether a record's item is in the project (whatever its field). */
export function itemThere(p: Project, place: ConflictPlace): boolean {
  return locate(p, { ...place, field: place.col === 'bseq' ? 'n' : 'id' }) !== null;
}

/** The fields of a script line whose change has a record when the line itself is gone (#350, #618). */
const LINE_FIELDS = new Set(['color', 'dual']);

/** A change of a script line's plot line / dual mark that the line took along (joined with another one or deleted). */
export const isLineChange = (c: MergeConflict): boolean => c.kind === 'deleted' && c.place?.col === 'blocks' && LINE_FIELDS.has(c.place.field);

/** The same plot line (by its id or an alias, D-132) / a dual mark (recorded as „ano“, kept as 1). */
function sameSetting(p: Project, field: string, now: string, was: string): boolean {
  if (field === 'dual') return now === '1' && was === 'ano';
  const line = laneOf(p.beatBoard.lanes, now);
  return !!line && line === laneOf(p.beatBoard.lanes, was);
}

/** A line that is no longer in the script in words (#618), e.g. „Postava „BOB“ ve scéně „INT. BYT – DEN“ · dvojitý dialog“. */
export function lineLabel(blocks: readonly Block[], id: string, field: string): string {
  const at = blocks.findIndex((b) => b.id === id);
  const quote = (b: Block) => {
    const t = [...stripMarkers(b.text).replace(/\s+/g, ' ').trim()];
    return t.length ? ` „${t.length > 60 ? `${t.slice(0, 59).join('')}…` : t.join('')}“` : '';
  };
  const b = blocks[at];
  const what = b ? `${BLOCK_NAMES[b.type] ?? ELEMENT_LABELS[b.type] ?? 'Řádek'}${quote(b)}` : 'Řádek scénáře';
  const head = b && b.type !== 'scene' ? blocks.slice(0, at).reverse().find((x) => x.type === 'scene') : undefined;
  return `${what}${head && quote(head) ? ` ve scéně${quote(head)}` : ''} · ${lineField(field)}`;
}

/** Fields of a date / time input (their `change` comes with each part typed). */
const STEP_FIELDS = new Set(['date', 'callTime']);

/**
 * A text written into a field of an item a collaborator deleted meanwhile (#571, D-199): never dropped without a
 * word – it goes into „Konflikty sloučení“. For any view: `place` = collection, item id and field as the shared
 * document has them (e.g. `{ col: 'sdays', item: id, field: 'notes' }`), `was` = the item as the view last showed
 * it (its name for the label, the field's old value). True = recorded (the caller saves the project and says
 * DELETED_EDIT_MSG); false = nothing to keep (the item is there, the text empty or unchanged).
 * A footnote (no item of its own in the shared document, it goes with the script's text): `place` =
 * `{ col: 'footnote', item: <the footnote's id>, field: 'text' }`, `was` = the FootNote (`{ id, text }`). It is there
 * also when its paragraph moved to an alternate or the stash.
 */
export function keepDeletedEdit(p: Project, place: ConflictPlace, was: unknown, text: string, by?: string): boolean {
  if (!text.trim() || itemThere(p, place)) return false;
  const old = was && typeof was === 'object' ? (was as Record<string, unknown>)[place.field] : undefined;
  if (typeof old === 'string' && old === text) return false;
  // A date / time field reports every digit typed: one open record with the last value.
  const last = p.mergeConflicts?.find((c) => c.state === 'open' && c.kind === 'deleted' && STEP_FIELDS.has(place.field) && c.place?.col === place.col && c.place.item === place.item && c.place.field === place.field);
  if (last && Date.now() - Date.parse(last.at ?? '') < 60_000) {
    if (last.other === text) return false;
    // (A new record – the content of one never changes under its id.)
    p.mergeConflicts = p.mergeConflicts!.map((c) => (c === last ? { id: c.id, state: 'gone' } : c));
  }
  // (Longer than a record may be: several of them – nothing of the text is left out.)
  const max = CONFLICT_LIMITS.value;
  const parts: string[] = [];
  for (let at = 0; at < text.length; at += parts[parts.length - 1].length) parts.push(clipText(text.slice(at), max));
  const n = parts.length;
  for (let i = 0; i < n; i++) {
    const rec = deletedRecord(place, was, parts[i], valueHash(text) + (n > 1 ? `:${i}` : ''));
    if (n > 1) rec.kept += ` (část ${i + 1} z ${n})`;
    // (The same text again after its record gave way to another: a new record, a gone one never opens.)
    while (p.mergeConflicts?.some((c) => c.id === rec.id && c.state === 'gone')) rec.id = conflictId([rec.id, 'again']);
    addConflicts(p, [{ ...rec, ...(by ? { by } : {}) }]);
  }
  return true;
}

/** Records the shared document withdrew when this project's edit was sent (a later one took their place, #695). */
export function dropReplaced(p: Project, ids: readonly string[]): void {
  if (!ids.length || !p.mergeConflicts) return;
  const gone = new Set(ids);
  p.mergeConflicts = p.mergeConflicts.map((c) => (gone.has(c.id) && c.state === 'open' ? { id: c.id, state: 'gone' } : c));
}

/** The value at a place of the project as a record has it (undefined = the place is gone). */
export const placeValue = (p: Project, place: ConflictPlace): string | undefined => current(p, { place } as MergeConflict)?.repr;

/** Said when a text or a value was written over the one a collaborator had set at the same place meanwhile (#679). */
export const CLASH_MSG = 'Totéž místo mezitím změnil kolega. V poli zůstala vaše verze, jeho najdete v seznamu Konflikty sloučení.';
/** … the collaborator's is there, or it is not known whose (both wrote on in it). */
export const CLASH_THEIRS_MSG = 'Totéž místo mezitím změnil kolega. V poli je teď jeho verze, vaši najdete v seznamu Konflikty sloučení.';
export const CLASH_OTHER_MSG = 'Totéž místo jste s kolegou měnili zároveň. Verzi, která není v poli, najdete v seznamu Konflikty sloučení.';

/** Characters around the difference kept in a record of a text too long for it. */
const AROUND = 200;

/** Two versions too long for one record: only the part where they differ; null = that is too long as well. */
export function aroundDifference(kept: string, other: string): [string, string] | null {
  const d = textDiff(kept, other);
  const part = (t: string, end: number) => {
    const at = (i: number) => (inPair(t, i) ? i - 1 : i);
    return t.slice(at(Math.max(0, d.p - AROUND)), at(Math.min(t.length, end + AROUND)));
  };
  const [k, o] = [part(kept, d.oldEnd), part(other, d.newEnd)];
  return k.length <= CONFLICT_LIMITS.value && o.length <= CONFLICT_LIMITS.value ? [k, o] : null;
}

/**
 * Two versions of one place met in a field being written in (#679, D-240): `kept` is in the project now, `other` was
 * there from a collaborator. An open record of kind 'value' (as the shared document's, D-198); the same one once.
 * `instead` = the versions of the record this one replaces. Longer than a record may be: only where they differ, in several records if need be – nothing of theirs is left out.
 */
export function keepOverwritten(p: Project, place: ConflictPlace, kept: string, other: string, instead?: { kept: string; other: string }): boolean {
  // (The content of a record never changes under its id: the new one takes its place.)
  const same = (c: MergeConflict) => c.place?.col === place.col && c.place.item === place.item && c.place.field === place.field;
  if (instead) p.mergeConflicts = p.mergeConflicts?.map((c) => (c.state === 'open' && c.kind === 'value' && same(c) && c.kept === instead.kept && c.other === instead.other ? { id: c.id, state: 'gone' } : c));
  if (kept === other) return !!instead;
  const max = CONFLICT_LIMITS.value;
  const pairs: [string, string][] = [];
  if (kept.length <= max && other.length <= max) pairs.push([kept, other]);
  else {
    const d = textDiff(kept, other);
    const whole = (t: string, i: number) => (inPair(t, i) ? i - 1 : i);
    const from = whole(kept, Math.max(0, d.p - AROUND));
    const mine = clipText(kept.slice(from, whole(kept, Math.min(kept.length, d.oldEnd + AROUND))), max);
    const theirs = other.slice(from, whole(other, Math.min(other.length, d.newEnd + AROUND)));
    for (let at = 0; at < theirs.length || !pairs.length; at += pairs[pairs.length - 1][1].length || 1) pairs.push([mine, clipText(theirs.slice(at), max)]);
  }
  let added = false;
  const used = new Set<string>();
  const now = Date.now(); // parts of one text stay in their order in the list
  for (const [i, [k, o]] of pairs.entries()) {
    let id = valueConflictId('value', place, k, o);
    if (used.has(id)) id = conflictId([id, 'part', i]); // two parts of a long text may be the same
    used.add(id);
    const has = () => p.mergeConflicts?.find((c) => c.id === id);
    // (A resolved or deleted record never opens again: the same versions met once more are a new one.)
    for (let c = has(); c && c.state !== 'open'; c = has()) id = conflictId([id, 'again']);
    if (has()) continue;
    addConflicts(p, [{ id, state: 'open', kind: 'value', place, kept: k, other: o, at: new Date(now + i).toISOString() }]);
    added = true;
  }
  return added || !!instead;
}

/** A footnote by its id: in the script, else with a paragraph put away (an alternate, the stash). */
function footnoteOf(p: Project, id: string) {
  const inScript = p.textMarks?.find((m) => m.note?.id === id)?.note;
  if (inScript) return inScript;
  for (const x of [...(p.alts ?? []), ...(p.stash?.paras ?? [])]) {
    const n = x.fm?.find((s) => s.n?.id === id)?.n;
    if (n) return n;
  }
  return undefined;
}

/** Numbers left out of the project when there is none (a rate, a target, a length by the script). */
const OPTIONAL_NUMBERS: ReadonlySet<string> = new Set(['bible.dayRate', 'strips.pageCountEighths', 'f.target']);
/** … and the other values that may be missing: their place is there all the same (#688). */
const OPTIONAL: ReadonlySet<string> = new Set([...OPTIONAL_NUMBERS, 'rcite.locator', 'rnote.quote', 'rnote.page', 'bible.bd', 'wtask.due']);

/** Where a record points in a project: the object holding the value and its key (or null: gone). */
function locate(p: Project, place: ConflictPlace): { obj: Record<string, unknown>; key: string } | null {
  const byId = <T extends { id: string }>(list: T[] | undefined, id: string) => list?.find((x) => x.id === id) as Record<string, unknown> | undefined;
  let root: Record<string, unknown> | undefined;
  const { col, item } = place;
  const days = p.schedule.days;
  if (col === 'blocks') root = byId(p.blocks, item);
  else if (col === 'beats') root = byId(p.beatBoard.beats, item);
  else if (col === 'acts') root = byId(p.beatBoard.acts, item);
  else if (col === 'lanes') root = byId(p.beatBoard.lanes, item);
  else if (col === 'notes') root = byId(p.notes, item);
  else if (col === 'bible') root = byId(p.bible.entities, item);
  else if (col === 'blinks') root = byId(p.bible.links, item);
  else if (col === 'bmark') root = byId(p.bible.marks, item);
  else if (col === 'bcat') root = byId(p.bible.cats, item);
  else if (col === 'budget') root = byId(p.budget.items, item);
  else if (col === 'shots') root = byId(p.shots, item);
  else if (col === 'rnote') root = byId(p.research?.notes, item);
  else if (col === 'rref') root = byId(p.research?.refs, item);
  else if (col === 'rcite') root = byId(p.research?.cites, item);
  else if (col === 'wtask') root = byId(p.work?.tasks, item);
  else if (col === 'wst') root = byId(p.work?.statuses, item);
  else if (col === 'alt') root = byId(p.alts, item);
  else if (col === 'stash') root = byId(p.stash?.items, item);
  else if (col === 'sblk') root = byId(p.stash?.paras, item);
  else if (col === 'brn') root = byId(p.branches, item);
  else if (col === 'tr') root = byId(p.translations, item);
  else if (col === 'sdays') root = byId(days, item);
  else if (col === 'footnote') root = footnoteOf(p, item) as unknown as Record<string, unknown> | undefined;
  else if (col === 'strips') {
    for (const d of days) root ??= byId(d.items as unknown as { id: string }[], item);
  } else if (col === 'scenenums') return { obj: p.sceneLock.numbers as unknown as Record<string, unknown>, key: item };
  else if (col === 'btype') return p.beatBoard.canvas?.type ? { obj: p.beatBoard.canvas.type as Record<string, unknown>, key: item } : null;
  else if (col === 'wmark') {
    // The status of the script / a scene (#554): the mark's `s` (a status id).
    const m = p.work?.marks && Object.prototype.hasOwnProperty.call(p.work.marks, item) ? p.work.marks[item] : undefined;
    return m && place.field === 's' ? { obj: m as unknown as Record<string, unknown>, key: 's' } : null;
  } else if (col === 'bseq') {
    // A sequence's name (D-142): a missing name is an empty one (the field is left out when empty).
    const q = p.beatBoard.canvas?.seq && Object.prototype.hasOwnProperty.call(p.beatBoard.canvas.seq, item) ? p.beatBoard.canvas.seq[item] : undefined;
    return q && place.field === 'n' ? { obj: q as unknown as Record<string, unknown>, key: 'n' } : null;
  }
  else if (col === 'f') {
    if (item === 'meta') root = p.meta as unknown as Record<string, unknown>;
    else if (item === 'lock') return { obj: p.sceneLock as unknown as Record<string, unknown>, key: 'locked' };
    else if (item === 'rev') root = p.revisions as unknown as Record<string, unknown>;
    else if (item === 'budgetCur') return { obj: p.budget as unknown as Record<string, unknown>, key: 'currency' };
    else if (item === 'pageSize') return { obj: p as unknown as Record<string, unknown>, key: 'pageSize' };
    else if (item === 'rstyle') return p.research ? { obj: p.research as unknown as Record<string, unknown>, key: 'style' } : null;
    else if (item === 'pageLayout') root = (p.pageLayout ?? (place.field === 'target' ? {} : undefined)) as unknown as Record<string, unknown> | undefined; // (no target = no layout at all)
    else if (item === 'plotLines') {
      // A record of the old list of plot lines (D-132): that list is only a mirror now – the line it names
      // (by id or alias) is changed, never the mirror (rebuilt from the lines on the next validation).
      const segs = segments(place.field);
      const lane = segs.length === 2 && segs[0].key === 'plotLines' && segs[0].id !== undefined ? laneOf(p.beatBoard.lanes, segs[0].id) : undefined;
      const key = segs[1]?.key;
      return lane && (key === 'name' || key === 'color') ? { obj: lane as unknown as Record<string, unknown>, key } : null;
    } else root = p as unknown as Record<string, unknown>;
  }
  if (!root) return null;
  const segs = segments(place.field);
  if (!segs.length) return null;
  let obj: Record<string, unknown> = root;
  for (let i = 0; i < segs.length - 1; i++) {
    const s = segs[i];
    const next = obj[s.key];
    const v = s.id !== undefined ? (Array.isArray(next) ? (next as { id: string }[]).find((x) => x?.id === s.id) : undefined) : next;
    if (!v || typeof v !== 'object') return null;
    obj = v as Record<string, unknown>;
  }
  const last = segs[segs.length - 1];
  if (last.id !== undefined) {
    const list = obj[last.key];
    const v = Array.isArray(list) ? (list as { id: string }[]).find((x) => x?.id === last.id) : undefined;
    return v ? { obj: v as unknown as Record<string, unknown>, key: '' } : null;
  }
  // (A cleared title-page field is left out of the project: its place is still there.)
  const cleared = col === 'f' && item === 'meta' && segs.length === 1 && Object.prototype.hasOwnProperty.call(FIELD_NAMES, last.key);
  return Object.prototype.hasOwnProperty.call(obj, last.key) || col === 'blocks' || cleared || (segs.length === 1 && OPTIONAL.has(`${col}.${last.key}`)) ? { obj, key: last.key } : null;
}

/** A record's place in words (Czech), e.g. „Scéna 12 · Akce“, „Bible · Petr · popis“. */
export function placeLabel(p: Project, c: MergeConflict): string {
  if (isOverwritten(c)) return `Přepsané uložení projektu „${c.copy?.file ?? ''}“ z jiného zařízení`;
  if (c.kind === 'copy') return `Konfliktní kopie projektu „${c.copy?.file ?? ''}“`;
  if (c.kind === 'summary') return 'Další místa (nad limit seznamu)';
  const pl = c.place;
  if (!pl) return 'Místo není známé';
  // An edit of a deleted item (#571): in words as it was when it is gone.
  if (c.kind === 'deleted' && c.kept && (pl.col === 'footnote' || !itemThere(p, pl) || !locate(p, pl))) return c.kept;
  const field = (f: string) => FIELD_NAMES[f.replace(/^.*\./, '').replace(/\[.*$/, '')] ?? f;
  if (pl.col === 'blocks') {
    const i = p.blocks.findIndex((b) => b.id === pl.item);
    if (i < 0) return 'Místo už v projektu není (smazaný blok scénáře)';
    let scene = 0;
    for (let j = 0; j <= i; j++) if (p.blocks[j].type === 'scene') scene++;
    const b = p.blocks[i];
    const what = pl.field === 'text' ? BLOCK_NAMES[b.type] ?? 'Text' : `${BLOCK_NAMES[b.type] ?? 'Blok'} · ${lineField(pl.field)}`;
    return scene ? `Scéna ${scene} · ${what}` : what;
  }
  if (!locate(p, pl)) return 'Místo už v projektu není';
  const name = (list: { id: string; title?: string; name?: string; description?: string }[] | undefined) => {
    const x = list?.find((y) => y.id === pl.item);
    return x?.title || x?.name || x?.description || '';
  };
  const sub = /^replies\[/.test(pl.field) ? 'odpověď' : /^comments\[/.test(pl.field) ? 'komentář' : field(pl.field);
  switch (pl.col) {
    case 'footnote':
      return 'Poznámka pod čarou';
    case 'beats':
      return `Kartička „${name(p.beatBoard.beats)}“ · ${sub}`;
    case 'acts':
      return `Akt „${name(p.beatBoard.acts)}“ · ${sub}`;
    case 'lanes':
      return `Linka „${name(p.beatBoard.lanes)}“ · ${sub}`;
    case 'notes':
      return `Poznámka ve scénáři · ${sub}`;
    case 'bible':
      return `Bible · ${name(p.bible.entities as never)} · ${sub}`;
    case 'blinks':
      return 'Bible · vazba · poznámka';
    case 'bmark':
      return 'Rozpis scény · značka v textu';
    case 'bcat':
      return `Rozpis scény · vlastní kategorie „${name(p.bible.cats)}“`;
    case 'budget':
      return `Rozpočet · ${name(p.budget.items as never)} · ${sub}`;
    case 'shots':
      return `Záběr${name(p.shots as never) ? ` „${name(p.shots as never)}“` : ''} · ${sub}`;
    case 'rnote':
      return `Poznámka rešerše${name(p.research?.notes) ? ` „${name(p.research?.notes)}“` : ''} · ${sub}`;
    case 'rref':
      return `Zdroj${name(p.research?.refs) ? ` „${name(p.research?.refs)}“` : ''} · ${sub}`;
    case 'rcite':
      return `Citace ve scénáři · ${sub}`;
    case 'wtask': {
      const t = p.work?.tasks.find((x) => x.id === pl.item)?.text ?? '';
      return `Úkol${t ? ` „${t.length > 40 ? clipText(t, 40) + '…' : t}“` : ''} · ${sub}`;
    }
    case 'wst':
      return `Stav „${name(p.work?.statuses)}“ · ${sub}`;
    case 'alt':
      return `Alternativa odstavce · ${sub}`;
    case 'stash':
      return `Položka odkladiště · ${sub}`;
    case 'sblk':
      return `Odstavec v odkladišti · ${pl.field === 'color' ? lineField(pl.field) : sub}`;
    case 'tr':
      return `Překlad odstavce · ${sub}`;
    case 'brn':
      return `Větev „${name(p.branches)}“ · ${sub}`;
    case 'sdays':
      return `Natáčecí den „${name(p.schedule.days as never)}“ · ${sub}`;
    case 'strips':
      return `Natáčecí plán · pruh · ${sub}`;
    case 'scenenums':
      return 'Číslo scény';
    case 'btype':
      return 'Typ kartičky';
    case 'wmark': {
      // The status of the script / a scene (#554): „Scénář · stav“, „Scéna 3 · stav“.
      if (pl.item === 'p') return 'Scénář · stav';
      const id = pl.item.startsWith('s:') ? pl.item.slice(2) : '';
      let n = 0;
      for (const b of p.blocks) {
        if (b.type === 'scene') n++;
        if (b.id === id) return `Scéna ${n} · stav`;
      }
      return 'Scéna · stav';
    }
    case 'bseq':
      return `Sekvence „${p.beatBoard.canvas.seq?.[pl.item]?.n || 'Bez názvu'}“ · ${SEQ_FIELDS[pl.field] ?? sub}`;
    case 'f':
      if (pl.item === 'meta') return `Titulní strana · ${sub}`;
      if (pl.item === 'lock') return 'Zámek scén';
      if (pl.item === 'rev') return 'Revize · nastavení';
      if (pl.item === 'budgetCur') return 'Rozpočet · měna';
      if (pl.item === 'shotOpts') return 'Záběry · nastavení projektu';
      if (pl.item === 'pageSize') return 'Formát stránky';
      if (pl.item === 'rstyle') return 'Rešerše · citační styl';
      if (pl.item === 'pageLayout') return `Rozvržení stránek · ${sub}`;
      if (pl.item === 'plotLines') return `Dějová linka · ${sub}`;
      if (pl.item === 'noteTags') return `Štítek poznámek · ${sub}`;
      return `Nastavení · ${sub}`;
    default:
      return `${pl.col} · ${sub}`;
  }
}

/** The value at a record's place as the record writes it (text as is, other values as JSON). */
function current(p: Project, c: MergeConflict): { at: { obj: Record<string, unknown>; key: string }; repr: string; raw: unknown } | null {
  if (!c.place) return null;
  const at = locate(p, c.place);
  if (!at) return null;
  const raw = at.key ? at.obj[at.key] : at.obj;
  return { at, raw, repr: typeof raw === 'string' ? raw : raw === undefined ? '' : stableKey(raw) };
}
const stableKey = (v: unknown): string =>
  JSON.stringify(v, (_k, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x as Record<string, unknown>).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
      : x,
  );

/** What a record means in this project now (D-064). */
export interface ConflictView {
  /** The version that is in the project here (mine) and the other one. */
  mine: string;
  other: string;
  /** The version kept at the merge, when neither it nor the other one is there any more (#728): to be copied. */
  was?: string;
  /** 'marker': a text with its marker; 'value': a value / short text; 'stale': the marker is no longer
   * in the text; 'gone': the place is no longer in the project; 'info': nothing to apply (copy, summary). */
  status: 'marker' | 'value' | 'stale' | 'gone' | 'info';
  /** "Use the other" is possible. */
  canUseOther: boolean;
  /** Why not (shown to the user). */
  why?: string;
}

/** A text record's marker in its text: the marker, and whether the record's versions are swapped here. */
function markerOf(text: string, c: MergeConflict): { start: number; end: number; swapped: boolean } | null {
  // Whether the text right before a marker (its sentence, other markers between) ends with `s`.
  const after = (start: number, s: string) => !s || stripMarkers(text.slice(0, start)).trimEnd().endsWith(s.trim());
  const found: { start: number; end: number; swapped: boolean; fits: boolean }[] = [];
  for (const m of findMarkers(text)) {
    if (c.other !== undefined && sameVersion(m.other, c.other)) found.push({ start: m.start, end: m.end, swapped: false, fits: after(m.start, c.kept ?? '') });
    else if (c.kept !== undefined && sameVersion(m.other, c.kept)) found.push({ start: m.start, end: m.end, swapped: true, fits: after(m.start, c.other ?? '') });
    // A version too long for the record (cut): the marker right after the kept sentence.
    else if (c.cut && c.other === undefined && c.kept && after(m.start, c.kept)) found.push({ start: m.start, end: m.end, swapped: false, fits: true });
  }
  // Several markers with the same other version (e.g. two deleted sentences): the one after its sentence.
  const best = found.find((f) => f.fits) ?? found[0];
  return best ? { start: best.start, end: best.end, swapped: best.swapped } : null;
}

/** Where a record's marker is in its text (to go to it), or null. */
export function markerRange(p: Project, c: MergeConflict): { start: number; end: number } | null {
  const cur = current(p, c);
  if (!cur || typeof cur.raw !== 'string') return null;
  const m = markerOf(cur.raw, c);
  return m ? { start: m.start, end: m.end } : null;
}

/** A resolved record whose marker is back in the text (undo after resolving): its marker removed. */
export function removeLeftoverMarker(p: Project, id: string): boolean {
  const c = p.mergeConflicts?.find((x) => x.id === id);
  if (!c || c.state === 'open' || c.kind !== 'text') return false;
  const cur = current(p, c);
  if (!cur || typeof cur.raw !== 'string') return false;
  const m = markerOf(cur.raw, c);
  if (!m) return false;
  const text = cur.raw;
  const before = m.start > 0 && /[ \t]/.test(text[m.start - 1]) ? m.start - 1 : m.start;
  cur.at.obj[cur.at.key] = text.slice(0, before) + text.slice(m.end);
  followText(cur.at, text);
  followMarks(p, c, cur);
  return true;
}

/** A text in the stash changed here (`by`: first to this one): its revision marks follow the change (#835). */
function followMarks(p: Project, c: MergeConflict, { at, raw }: { at: { obj: Record<string, unknown>; key: string }; raw: unknown }, by?: string) {
  const now = at.obj[at.key];
  if (at.key !== (c.place?.col === 'sblk' ? 'text' : c.place?.col === 'stash' ? 'heading' : '')) return;
  const was = typeof raw === 'string' ? raw : '';
  if (by !== undefined) stashTextChanged(p, c.place!.item, was, by);
  stashTextChanged(p, c.place!.item, by ?? was, typeof now === 'string' ? now : '');
}

/** A research note's text changed here (#352 part B): its formatting (`fm`) follows the change. */
function followText(at: { obj: Record<string, unknown>; key: string }, was: unknown) {
  const now = at.obj[at.key];
  const fm = at.obj.fm;
  if (at.key !== 'text' || typeof was !== 'string' || typeof now !== 'string' || was === now || !Array.isArray(fm) || !fm.length) return;
  at.obj.fm = shiftMany(fm as Span[], was, now);
}

/** The image at a record's place now (a card's image), or undefined (#35: shown next to the other version). */
export function currentImage(p: Project, c: MergeConflict): string | undefined {
  if (c.kind !== 'image') return undefined;
  const cur = current(p, c);
  return cur && typeof cur.raw === 'string' && cur.raw ? cur.raw : undefined;
}

/** The other version of an image kept on this device (#35): its value and the hash of "my" version then. */
export interface DeviceOther {
  value: string;
  /** Missing = kept by an earlier version (the record id is checked instead). */
  keptHash?: string;
}

/** How long after an image record a conflict copy may still be the one its other version was kept in. */
const COPY_NEAR_MS = 10 * 60_000;

/**
 * The conflict copy an image's other version may be in (G4 C4): when it couldn't be stored on the device,
 * the version it comes from was kept whole as a copy right after the merge – a copy record made then.
 * Only a hint (the records aren't linked): the panel says "or in the copy".
 */
export function imageCopyOf(p: Project, c: MergeConflict): MergeConflict | undefined {
  if (c.kind !== 'image' || !c.onDevice || !c.at) return undefined;
  const t = Date.parse(c.at);
  if (!Number.isFinite(t)) return undefined;
  let best: MergeConflict | undefined;
  let bestAt = Infinity;
  for (const x of p.mergeConflicts ?? []) {
    const at = x.kind === 'copy' && !isOverwritten(x) && x.state !== 'gone' && x.copy?.file && x.at ? Date.parse(x.at) : NaN;
    // The nearest one made then (a later copy of another merge is not it).
    if (at >= t && at - t <= COPY_NEAR_MS && at < bestAt) [best, bestAt] = [x, at];
  }
  return best;
}

/**
 * Whether the other version kept on this device may replace what is on the card now (#35): only a Beat
 * Board card's image, only an accepted image, and only while the card still has "my" version – never
 * over an image changed since, a card deleted, or a conflict found again ("again" ids can't be checked).
 */
export function deviceOtherFits(p: Project, c: MergeConflict, dev: DeviceOther): { ok: true; current: string } | { ok: false; why: string } {
  if (c.kind !== 'image' || !c.onDevice || c.place?.col !== 'beats' || c.place.field !== 'image') return { ok: false, why: 'Druhou verzi odtud použít nejde.' };
  if (!checkImageDataUrl(dev.value)) return { ok: false, why: 'Uloženou druhou verzi nejde zobrazit ani použít (není to podporovaný obrázek).' };
  const cur = current(p, c);
  if (!cur || !cur.at.key) return { ok: false, why: 'Kartička už v projektu není.' };
  const now = typeof cur.raw === 'string' ? cur.raw : '';
  if (!now) return { ok: false, why: 'Na kartičce už obrázek není – druhou verzi si můžete stáhnout.' };
  if (now === dev.value) return { ok: false, why: 'Na kartičce už je druhá verze.' };
  const mine = dev.keptHash !== undefined ? valueHash(now) === dev.keptHash : valueConflictId('image', c.place, now, dev.value) === c.id;
  if (!mine) return { ok: false, why: 'Obrázek na kartičce se mezitím změnil – druhou verzi si můžete stáhnout.' };
  return { ok: true, current: now };
}

/** The value of an edit in words: yes / no, a list of names. */
function inWords(v: string): string {
  if (v === 'true') return 'ano';
  if (v === 'false') return 'ne';
  if (!v.startsWith('["')) return v;
  try {
    const list = JSON.parse(v) as unknown[];
    return list.every((x) => typeof x === 'string') ? list.join(', ') : v;
  } catch {
    return v;
  }
}

export function viewConflict(p: Project, c: MergeConflict, dev?: DeviceOther): ConflictView {
  const mine0 = c.kept ?? '';
  const other0 = c.other ?? '';
  if (c.kind === 'copy' || c.kind === 'summary') return { mine: '', other: '', status: 'info', canUseOther: false };
  if (c.kind === 'deleted') {
    // The item came back with the edit – or without it (deleted and returned later, edited again): the record keeps
    // the text of the edit, and says when the item has another one now.
    const back = !!c.place && itemThere(p, c.place);
    const now = back ? current(p, c) : null;
    const same = c.cut || (now !== null && (now.repr === other0 || (isLineChange(c) && sameSetting(p, c.place!.field, now.repr, other0)))) || other0 === '(obrázek)' || other0 === '(formátování)' || other0 === '(poznámka pod čarou)';
    // A line of the script whose plot line / dual mark was set while the other side joined or deleted it (#618).
    if (isLineChange(c)) {
      return {
        mine: '',
        other: other0,
        status: 'info',
        canUseOther: false,
        why: back
          ? same
            ? 'Řádek je zpátky ve scénáři i s touto změnou.'
            : 'Řádek je zpátky ve scénáři, ale bez téhle změny – když ji chcete, nastavte ji tam znovu.'
          : 'Řádek byl mezitím smazán nebo spojen s jiným, proto se tahle změna nepřenesla. Když ji chcete, nastavte ji znovu.',
      };
    }
    return {
      mine: '',
      other: inWords(c.cut && now ? now.repr : other0),
      status: 'info',
      canUseOther: false,
      why: back
        ? same
          ? 'Položka byla smazána ve chvíli, kdy ji někdo jiný upravoval. Úprava se neztratila: položka se s ní vrátila do projektu. Jestli ji nechcete, smažte ji znovu.'
          : 'Položka byla smazána ve chvíli, kdy ji někdo jiný upravoval. V projektu zase je, ale teď je v ní něco jiného než tahle úprava – můžete ji odsud zkopírovat.'
        : other0 === '(obrázek)' || (c.cut && !other0)
          ? `Položka byla smazána ve chvíli, kdy ji někdo jiný upravoval. ${c.cut ? 'Text úpravy byl pro seznam příliš dlouhý a nezachoval se' : 'Obrázek z úpravy se nezachoval'}.`
          : 'Položka byla smazána ve chvíli, kdy ji někdo jiný upravoval. Text úpravy zůstal jen tady – můžete ho odsud zkopírovat.',
    };
  }
  const cur = current(p, c);
  if (!cur) return { mine: mine0, other: other0, status: 'gone', canUseOther: false, why: 'Místo už v projektu není.' };
  const cut = c.cut ? 'Druhá verze se do seznamu nevešla – použít ji odtud nejde.' : undefined;
  if (c.kind === 'text') {
    const text = typeof cur.raw === 'string' ? cur.raw : '';
    const m = markerOf(text, c);
    if (!m) return { mine: mine0, other: other0, status: 'stale', canUseOther: false, why: 'Značka už v textu není.' };
    const [mine, other] = m.swapped ? [other0, mine0] : [mine0, other0];
    return { mine, other, status: 'marker', canUseOther: !cut && c.other !== undefined && c.kept !== undefined, why: cut };
  }
  if (c.kind !== 'value' && c.kind !== 'image') return { mine: mine0, other: other0, status: 'info', canUseOther: false };
  // A value: which version is here now; changed since (neither) -> never overwritten from here
  const swapped = c.other !== undefined && cur.repr === c.other && cur.repr !== c.kept;
  const [mine, other] = swapped ? [other0, mine0] : [mine0, other0];
  if (c.kept && cur.repr.length > CONFLICT_LIMITS.value && c.kept.length < cur.repr.length && cur.repr.includes(c.kept))
    return { mine: mine0, other: other0, status: 'value', canUseOther: false, why: 'Text je delší, než se vejde do seznamu. Záznam ukazuje jen část, kde se verze liší – druhou verzi vložte do textu ručně.' };
  if (c.kept !== undefined && cur.repr !== c.kept && cur.repr !== (c.other ?? null)) {
    const was = c.kept && !(['text', 'heading', 'synopsis'].includes(cur.at.key) && cur.repr.includes(c.kept)) ? { was: c.kept } : {};
    return { mine: cur.repr, other, ...was, status: 'value', canUseOther: false, why: 'Hodnota se mezitím změnila – použít druhou verzi odtud nejde.' };
  }
  if (c.onDevice) {
    if (!dev) return { mine, other, status: 'value', canUseOther: false, why: 'Druhá verze je uložená jen v zařízení, kde konflikt vznikl.' };
    const fit = deviceOtherFits(p, c, dev);
    return fit.ok ? { mine, other: dev.value, status: 'value', canUseOther: true, why: 'Druhá verze je uložená v tomto zařízení.' } : { mine, other: dev.value, status: 'value', canUseOther: false, why: fit.why };
  }
  return { mine, other, status: 'value', canUseOther: !cut && c.other !== undefined && !!cur.at.key, why: cut };
}

/**
 * Resolves a record in a project (D-064): 'kept' – the version here stays, its marker goes; 'other' –
 * the other version replaces it (sentence or value), the marker goes; 'done' – only marked resolved
 * (the marker was already removed by hand). Mutates `p`; false + why when it can't be done.
 */
export function resolveConflict(p: Project, id: string, how: 'kept' | 'other' | 'done', who?: { by?: string; now?: string }, dev?: DeviceOther): { ok: boolean; why?: string } {
  const c = p.mergeConflicts?.find((x) => x.id === id);
  if (!c) return { ok: false, why: 'Záznam už v seznamu není.' };
  if (c.state !== 'open') return { ok: false, why: 'Konflikt už je vyřešený.' };
  // The other version kept on this device (#35): checked again here, on the project being changed.
  const v = viewConflict(p, c, c.onDevice ? dev : undefined);
  // "Use the other" only where it can be applied – never a record marked as if it had been (place gone, marker gone).
  if (how === 'other' && !v.canUseOther) return { ok: false, why: v.why ?? 'Druhou verzi tady použít nejde.' };
  let chosen = v.mine;
  if (how !== 'done' && (v.status === 'marker' || v.status === 'value')) {
    const cur = current(p, c)!;
    /** The text without the marker only. */
    let plain: string | undefined;
    if (v.status === 'marker') {
      const text = cur.raw as string;
      const m = markerOf(text, c)!;
      const before = m.start > 0 && /[ \t]/.test(text[m.start - 1]) ? m.start - 1 : m.start;
      plain = text.slice(0, before) + text.slice(m.end);
      if (how === 'kept') {
        cur.at.obj[cur.at.key] = text.slice(0, before) + text.slice(m.end);
      } else {
        if (!v.canUseOther) return { ok: false, why: v.why };
        // The kept sentence ends right before the marker (other markers of it may sit between).
        const head = text.slice(0, before);
        const idx = v.mine ? head.lastIndexOf(v.mine) : head.length;
        const between = idx >= 0 ? stripMarkers(head.slice(idx + v.mine.length)) : 'x';
        if (idx < 0 || between.trim()) return { ok: false, why: 'Věta se mezitím změnila – upravte ji ručně.' };
        const rest = head.slice(idx + v.mine.length);
        const lead = !v.mine && v.other && idx > 0 && !/\s$/.test(head) ? ' ' : '';
        cur.at.obj[cur.at.key] = head.slice(0, idx) + lead + v.other + rest + text.slice(m.end);
        chosen = v.other;
      }
    } else if (how === 'other') {
      if (!v.canUseOther) return { ok: false, why: v.why };
      const optional = OPTIONAL_NUMBERS.has(`${c.place?.col}.${cur.at.key}`);
      const cat = c.place?.col === 'bible' && cur.at.key === 'bd' && !!v.other;
      if (cat && !catInfo(v.other, p.bible)) return { ok: false, why: 'Kategorie už v projektu není.' };
      if (c.place?.col === 'rcite' && cur.at.key === 'ref' && !p.research?.refs.some((r) => r.id === v.other)) return { ok: false, why: 'Zdroj už v projektu není.' };
      let next: unknown;
      try {
        if (optional) next = Number(v.other) || undefined;
        else next = typeof cur.raw === 'string' || cur.raw === undefined ? v.other : JSON.parse(v.other);
      } catch {
        return { ok: false, why: 'Druhou verzi nejde přečíst.' };
      }
      if (!cur.at.key) return { ok: false, why: 'Hodnotu odtud nejde nastavit.' };
      // An act's length moves the cards after it, as when it is typed on the board (#679).
      const act = c.place?.col === 'acts' && cur.at.key === 'length' && typeof next === 'number' ? p.beatBoard.acts.findIndex((a) => a.id === c.place!.item) : -1;
      if (act >= 0) resizeAct(p.beatBoard, act, next as number);
      else if (cat) setCategory(p.bible, c.place!.item, v.other); // (the kind follows, as in the entry)
      else if (c.place?.col === 'f' && c.place.item === 'pageLayout' && optional) {
        const layout = cleanPageLayout({ ...STANDARD_GEOMETRY, ...p.pageLayout, target: next });
        if (layout) p.pageLayout = layout;
        else delete p.pageLayout;
      }
      else if (!next && OPTIONAL.has(`${c.place?.col}.${cur.at.key}`)) delete cur.at.obj[cur.at.key];
      else cur.at.obj[cur.at.key] = next;
      chosen = v.other;
    }
    if (c.place?.col === 'rnote') followText(cur.at, cur.raw);
    followMarks(p, c, cur, plain);
  }
  c.state = 'resolved';
  c.res = { how: how === 'other' ? 'other' : how === 'kept' ? 'kept' : 'edited', chosen: valueHash(chosen), ...(who?.now ? { at: who.now } : {}), ...(who?.by ? { by: who.by } : {}) };
  return { ok: true };
}

/**
 * Whether a record can be deleted (D-065): only a resolved one, and not while its marker is back in
 * the text (undo after resolving) – deleting it would leave a marker no record explains.
 */
export function canDeleteConflict(p: Project, c: MergeConflict): boolean {
  return c.state === 'resolved' && !(c.kind === 'text' && markerRange(p, c));
}

/**
 * Deletes resolved records (D-065): each becomes a trace – id, state 'gone' and the chosen version, so
 * the same conflict found again with that version stays decided. Never reversible (state only forward).
 * Mutates `p`; returns the ids deleted (others skipped).
 */
export function deleteConflicts(p: Project, ids: readonly string[]): string[] {
  const done: string[] = [];
  const want = new Set(ids);
  p.mergeConflicts = (p.mergeConflicts ?? []).map((c) => {
    if (!want.has(c.id) || !canDeleteConflict(p, c)) return c;
    done.push(c.id);
    return { id: c.id, state: 'gone', ...(c.res?.chosen ? { res: { chosen: c.res.chosen } } : {}) };
  });
  return done;
}

/** Bulk actions of the conflict panel (D-065). */
export type BulkAction = 'keep' | 'stale' | 'delete';

/**
 * The records a bulk action applies to, of the given ones: 'keep' – open ones whose versions are both
 * here (marker in the text / a value); 'stale' – open ones that can only be marked resolved (marker
 * gone, place gone, a copy / summary, a setting of a line that is gone – not an edit of a deleted item: its text may be only there); 'delete' – resolved ones that can be deleted.
 */
export function bulkTargets(p: Project, list: readonly MergeConflict[], action: BulkAction): MergeConflict[] {
  return list.filter((c) => {
    if (action === 'delete') return canDeleteConflict(p, c);
    if (c.state !== 'open') return false;
    const st = viewConflict(p, c).status;
    return action === 'keep' ? st === 'marker' || st === 'value' : (st === 'stale' || st === 'gone' || st === 'info') && (c.kind !== 'deleted' || isLineChange(c));
  });
}

/**
 * Resolves several records at once ('keep' -> keep mine, 'stale' -> mark resolved). Mutates `p`;
 * returns how many were resolved and which could not be (left unchanged).
 */
export function bulkResolve(p: Project, ids: readonly string[], action: 'keep' | 'stale', who?: { by?: string; now?: string }): { done: string[]; failed: string[] } {
  const done: string[] = [];
  const failed: string[] = [];
  for (const id of ids) {
    const r = resolveConflict(p, id, action === 'keep' ? 'kept' : 'done', who);
    (r.ok ? done : failed).push(id);
  }
  return { done, failed };
}
