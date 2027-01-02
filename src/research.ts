/**
 * Research notes, sources and citations (#284, D-149): edits, links between notes, the Bible and scenes,
 * anchoring citations in the script and the history of Zpět / Znovu by items. Pure logic (no DOM), testable
 * in Node.
 *
 * Research is a section of the project (`research`). A missing section is UNKNOWN (an older app's file):
 * nothing is deleted on its behalf; the first edit creates it and marks it partial (researchPartial) until
 * the shared document's research is applied.
 *
 * A citation is anchored like a ScriptNote: the id of a script element, offsets and the cited text – the
 * script's text never changes. Its place goes with every edit of the element (`markfollow.ts`, #805); what could not be
 * followed is worked out when shown (`anchorCite`).
 *
 * History (like the shots', D-144): research is flattened into entries – one per note, source and citation,
 * the order of notes and of sources, the style. A step remembers only the entries it changed; undone only
 * where every entry still has the step's value (all or nothing, D-140); an order is rebased onto a
 * collaborator's additions / removals.
 */
import {
  cleanCitation,
  cleanReference,
  cleanResearchNote,
  isCiteStyle,
  REF_TYPES,
  RESEARCH_CITES_MAX,
  RESEARCH_NOTES_MAX,
  RESEARCH_REFS_MAX,
  researchPartial,
  uid,
  type Citation,
  type CiteStyle,
  type Project,
  type ProjectResearch,
  type Reference,
  type ResearchLink,
  type ResearchNote,
  NOTE_KINDS,
  type NoteKind,
} from './types';
import { stableStringify } from './cloud/engine';
import { formatBibliography, formatInText, yearLetters, type Run } from './citations';
import { rebaseOrder } from './shots';
import { fold, isLive, textBacklinks } from './notelinks';
import { mergeSpans, shiftMany, type Span } from './textmarks';
import { isDone, noteDone, rebaseFields } from './undorebase';

const EMPTY: ProjectResearch = Object.freeze({ notes: [], refs: [], cites: [] }) as unknown as ProjectResearch;

/** The project's research; an empty one (read-only) when unknown. */
export const researchOf = (p: Pick<Project, 'research'>): ProjectResearch => p.research ?? EMPTY;

/** The project's research, made known when it was unknown (an older app's file – D-149). */
export function ensureResearch(p: Project): ProjectResearch {
  if (!p.research) {
    p.research = { notes: [], refs: [], cites: [] };
    researchPartial.add(p);
  }
  return p.research;
}

/** The project's citation style (absent = ČSN ISO 690). */
export const citeStyleOf = (p: Pick<Project, 'research'>): CiteStyle => p.research?.style ?? 'iso690';

export { fold };

export function refTypeLabel(type: string): string {
  return REF_TYPES.find((t) => t.id === type)?.label ?? 'Jiný';
}

// ------------------------------------------------------------------ notes

export function newNote(patch: Partial<ResearchNote> = {}, now = new Date().toISOString()): ResearchNote {
  return { id: uid(), title: '', text: '', links: [], created: now, updated: now, ...patch };
}

export const notesFull = (p: Project): boolean => researchOf(p).notes.length >= RESEARCH_NOTES_MAX;
export const refsFull = (p: Project): boolean => researchOf(p).refs.length >= RESEARCH_REFS_MAX;
export const citesFull = (p: Project): boolean => researchOf(p).cites.length >= RESEARCH_CITES_MAX;

/** Adds a note at the end of the list (or after `after`); returns it. */
export function addNote(p: Project, patch: Partial<ResearchNote> = {}, after?: string): ResearchNote {
  const r = ensureResearch(p);
  const n = cleanResearchNote(newNote(patch)) ?? newNote();
  const at = after ? r.notes.findIndex((x) => x.id === after) : -1;
  r.notes.splice(at < 0 ? r.notes.length : at + 1, 0, n);
  return n;
}

export const noteById = (p: Pick<Project, 'research'>, id: string): ResearchNote | undefined => researchOf(p).notes.find((n) => n.id === id);
export const refById = (p: Pick<Project, 'research'>, id: string): Reference | undefined => researchOf(p).refs.find((r) => r.id === id);

/** Changes fields of a note (validated as a file would be); false = no such note or nothing changed. */
export function updateNote(p: Project, id: string, patch: Partial<Omit<ResearchNote, 'id'>>, now = new Date().toISOString()): boolean {
  const list = p.research?.notes;
  const i = list ? list.findIndex((n) => n.id === id) : -1;
  if (i < 0) return false;
  const cur = list![i];
  const next = cleanResearchNote({ ...cur, ...patch, updated: cur.updated });
  if (!next) return false;
  for (const k of ['ref', 'quote', 'page', 'kind', 'tpl', 'readme', 'readmeAt', 'aka', 'fm'] as const) if (k in patch && patch[k] === undefined) delete next[k];
  if (stableStringify(next) === stableStringify(cur)) return false;
  next.updated = now;
  list![i] = next;
  return true;
}

export function deleteNote(p: Project, id: string): boolean {
  const list = p.research?.notes;
  const i = list ? list.findIndex((n) => n.id === id) : -1;
  if (i < 0) return false;
  list!.splice(i, 1);
  return true;
}

/** Moves a note one place up / down; false = it is first / last already. */
export function moveNote(p: Project, id: string, dir: -1 | 1): boolean {
  const list = p.research?.notes;
  const i = list ? list.findIndex((n) => n.id === id) : -1;
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list!.length) return false;
  [list![i], list![j]] = [list![j], list![i]];
  return true;
}

const linkKey = (l: ResearchLink) => `${l.k}:${l.id}`;

/** Links a note to a Bible entity, a scene or another note (never to itself); false = already linked. */
export function addLink(p: Project, noteId: string, link: ResearchLink): boolean {
  const n = noteById(p, noteId);
  if (!n || (link.k === 'note' && link.id === noteId)) return false;
  if (n.links.some((l) => linkKey(l) === linkKey(link))) return false;
  return updateNote(p, noteId, { links: [...n.links, { k: link.k, id: link.id }] });
}

export function removeLink(p: Project, noteId: string, link: ResearchLink): boolean {
  const n = noteById(p, noteId);
  if (!n) return false;
  const links = n.links.filter((l) => linkKey(l) !== linkKey(link));
  return links.length !== n.links.length && updateNote(p, noteId, { links });
}

/**
 * Notes that link to the item (the Bible's „Poznámky rešerše“, a note's „Odkazují sem“): by a link of the
 * note or by `[[…]]` in its text (D-176), in the list's order; templates never.
 */
export function backlinks(p: Pick<Project, 'research'> & Partial<Pick<Project, 'bible'>>, k: ResearchLink['k'], id: string): ResearchNote[] {
  const byText = p.bible ? new Set(textBacklinks({ research: p.research, bible: p.bible }, k, id)) : new Set<ResearchNote>();
  return researchOf(p).notes.filter((n) => isLive(n) && (byText.has(n) || n.links.some((l) => l.k === k && l.id === id)));
}

/**
 * A link as shown: its label, or null when what it points to is gone (a deleted scene, Bible entry or note –
 * only hidden, the data stay: a collaborator may have deleted it and Zpět brings it back, D-149).
 */
export function linkLabel(
  p: Pick<Project, 'research' | 'bible'>,
  l: ResearchLink,
  scenes: readonly { id: string; label: string; heading: string }[],
): string | null {
  if (l.k === 'ent') {
    const e = p.bible.entities.find((x) => x.id === l.id);
    return e ? e.name || 'Bez jména' : null;
  }
  if (l.k === 'scene') {
    const s = scenes.find((x) => x.id === l.id);
    return s ? `Sc. ${s.label}${s.heading ? ` – ${s.heading}` : ''}` : null;
  }
  const n = noteById(p, l.id);
  return n ? n.title || 'Bez názvu' : null;
}

/** Which notes the list shows (D-176): all notes, one kind, or the templates (which „all“ never shows). */
export type NoteFilter = 'all' | 'tpl' | NoteKind | 'research';

/** A note's kind ('research' when it has none). */
export const noteKindOf = (n: Pick<ResearchNote, 'kind'>): NoteKind | 'research' => n.kind ?? 'research';

export const noteKindLabel = (n: Pick<ResearchNote, 'kind' | 'tpl'>): string =>
  `${n.tpl ? 'Šablona · ' : ''}${NOTE_KINDS.find((k) => k.id === noteKindOf(n))?.label ?? 'Rešerše'}`;

/** Notes matching a search (title, text, quotation, the source's title and authors) and the filter; empty = all. */
export function filterNotes(p: Pick<Project, 'research'>, query: string, filter: NoteFilter = 'all'): ResearchNote[] {
  const q = fold(query.trim());
  const notes = researchOf(p).notes.filter((n) => (filter === 'tpl' ? !!n.tpl : !n.tpl && (filter === 'all' || noteKindOf(n) === filter)));
  if (!q) return notes;
  return notes.filter((n) => {
    const r = n.ref ? refById(p, n.ref) : undefined;
    return fold([n.title, n.text, n.quote ?? '', r ? refSearchText(r) : ''].join('\n')).includes(q);
  });
}

// ------------------------------------------------------------------ README and templates (D-176)

/**
 * The project's README: of the notes marked (or unmarked) the newest mark counts – an unmark = no README; ties
 * and marks without a time (no `readmeAt`) by the list's order (the same on every device).
 */
export function readmeNote(p: Pick<Project, 'research'>): ResearchNote | undefined {
  let best: ResearchNote | undefined;
  for (const n of researchOf(p).notes) {
    if (n.tpl || !(n.readme || n.readmeAt)) continue;
    if (!best || (n.readmeAt ?? '') > (best.readmeAt ?? '')) best = n;
  }
  return best?.readme ? best : undefined;
}

/** Makes a note the project's README (or not): one README in the project, the mark taken from any other. */
export function setReadme(p: Project, id: string, on: boolean, shared = false, now = new Date().toISOString()): boolean {
  const n = noteById(p, id);
  if (!n || n.tpl) return false;
  // Unmarking a note that is not the README (an older mark): nothing (it would end the project's README).
  if (!on && readmeNote(p)?.id !== id) return false;
  let changed = false;
  // Another note's mark is cleared only in a project that is not shared (there its record would win over a
  // colleague's edits of that note): the newest mark counts anyway.
  if (on && !shared) for (const x of researchOf(p).notes) if (x.id !== id && (x.readme || x.readmeAt)) changed = updateNote(p, x.id, { readme: undefined, readmeAt: undefined }, x.updated) || changed;
  return updateNote(p, id, { readme: on ? true : undefined, readmeAt: now }, now) || changed;
}

/** What a new note starts with: a built-in template or a project's own (D-176). */
export interface NoteSeed {
  title: string;
  text: string;
  kind?: NoteKind;
  /** The text's formatting (#352 part B). */
  fm?: Span[];
}

/** A new note from a template, after `after` (or at the end); null when the research is full. */
export function addFromTemplate(p: Project, seed: NoteSeed, after?: string): ResearchNote | null {
  if (notesFull(p)) return null;
  return addNote(p, { title: seed.title, text: seed.text, ...(seed.kind ? { kind: seed.kind } : {}), ...(seed.fm?.length ? { fm: seed.fm } : {}) }, after);
}

/** A note saved as a template of the project (a copy: title, text with its formatting and kind – no links, source or quotation). */
export function saveAsTemplate(p: Project, id: string): ResearchNote | null {
  const n = noteById(p, id);
  if (!n || n.tpl || notesFull(p)) return null;
  return addNote(p, { title: n.title, text: n.text, ...(n.kind ? { kind: n.kind } : {}), ...(n.fm?.length ? { fm: n.fm } : {}), tpl: true });
}

// ------------------------------------------------------------------ sources

const refSearchText = (r: Reference) =>
  [r.title, r.container ?? '', r.year ?? '', r.key ?? '', ...r.authors.map((a) => [a.family, a.given, a.literal].filter(Boolean).join(' '))].join('\n');

export function filterRefs(p: Pick<Project, 'research'>, query: string): Reference[] {
  const q = fold(query.trim());
  const refs = researchOf(p).refs;
  return q ? refs.filter((r) => fold(refSearchText(r)).includes(q)) : refs;
}

export function newRef(patch: Partial<Reference> = {}): Reference {
  return { id: uid(), type: 'book', title: '', authors: [], ...patch };
}

export function addRef(p: Project, patch: Partial<Reference> = {}): Reference {
  const r = ensureResearch(p);
  const x = cleanReference(newRef(patch)) ?? newRef();
  r.refs.push(x);
  return x;
}

/** Changes fields of a source (validated); a field set to undefined / '' is removed. */
export function updateRef(p: Project, id: string, patch: Partial<Omit<Reference, 'id'>>): boolean {
  const list = p.research?.refs;
  const i = list ? list.findIndex((r) => r.id === id) : -1;
  if (i < 0) return false;
  const merged: Record<string, unknown> = { ...list![i], ...patch };
  for (const [k, v] of Object.entries(patch)) if (v === undefined) delete merged[k];
  const next = cleanReference(merged);
  if (!next || stableStringify(next) === stableStringify(list![i])) return false;
  list![i] = next;
  return true;
}

/** What deleting a source touches: its citations in the script (deleted) and the notes quoting it (kept, unlinked). */
export function refUsage(p: Pick<Project, 'research'>, id: string): { cites: Citation[]; notes: ResearchNote[] } {
  const r = researchOf(p);
  return { cites: r.cites.filter((c) => c.ref === id), notes: r.notes.filter((n) => n.ref === id) };
}

/**
 * Deletes a source with its citations in the script (D-149 – asked first, one step of Zpět). Notes quoting it
 * stay with their text and quotation, only without the source: they may hold the user's own writing.
 */
export function deleteRef(p: Project, id: string): boolean {
  const r = p.research;
  if (!r || !r.refs.some((x) => x.id === id)) return false;
  r.refs = r.refs.filter((x) => x.id !== id);
  r.cites = r.cites.filter((c) => c.ref !== id);
  r.notes = r.notes.map((n) => {
    if (n.ref !== id) return n;
    const { ref: _gone, ...rest } = n;
    return rest;
  });
  return true;
}

export function setCiteStyle(p: Project, style: CiteStyle): boolean {
  if (!isCiteStyle(style) || citeStyleOf(p) === style) return false;
  const r = ensureResearch(p);
  if (style === 'iso690') delete r.style;
  else r.style = style;
  return true;
}

// ------------------------------------------------------------------ citations in the script

export function addCite(p: Project, anchor: { blockId: string; start: number; end: number; quote: string }, ref: string, locator?: string): Citation | null {
  const c = cleanCitation({ id: uid(), ...anchor, ref, ...(locator ? { locator } : {}) });
  if (!c) return null;
  ensureResearch(p).cites.push(c);
  return c;
}

export function updateCite(p: Project, id: string, patch: { ref?: string; locator?: string }): boolean {
  const list = p.research?.cites;
  const i = list ? list.findIndex((c) => c.id === id) : -1;
  if (i < 0) return false;
  const merged: Record<string, unknown> = { ...list![i], ...patch };
  if ('locator' in patch && !patch.locator) delete merged.locator;
  const next = cleanCitation(merged);
  if (!next || stableStringify(next) === stableStringify(list![i])) return false;
  list![i] = next;
  return true;
}

export function deleteCite(p: Project, id: string): boolean {
  const r = p.research;
  if (!r) return false;
  const n = r.cites.length;
  r.cites = r.cites.filter((c) => c.id !== id);
  return r.cites.length !== n;
}

/**
 * Where a citation is in its element's text now: the stored offsets while they still hold the cited text,
 * else the occurrence of the text nearest to them; null = the text is gone (shown as „bez ukotvení“).
 */
export function anchorCite(text: string, c: Pick<Citation, 'start' | 'end' | 'quote'>): { start: number; end: number } | null {
  if (!c.quote) return c.start <= text.length ? { start: c.start, end: Math.min(c.end, text.length) } : null;
  if (text.slice(c.start, c.end) === c.quote) return { start: c.start, end: c.end };
  let best = -1;
  let bestD = Infinity;
  for (let i = text.indexOf(c.quote); i >= 0; i = text.indexOf(c.quote, i + 1)) {
    const d = Math.abs(i - c.start);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best >= 0 ? { start: best, end: best + c.quote.length } : null;
}

/**
 * Where a ScriptNote is shown in its element's text (#849): on its words, else on the nearest same ones, as a citation; `lost` =
 * they are not there, the note is on the whole line. The place in the project is not changed by that: only an edit does.
 */
export function notePlace(text: string, n: Pick<Place, 'start' | 'end' | 'quote'>): { start: number; end: number; lost?: true } {
  if (text.slice(n.start, n.end) === n.quote) return { start: n.start, end: n.end };
  return (n.quote ? anchorCite(text, n) : null) ?? { start: 0, end: text.length, lost: true };
}

/** The notes in the order of the script, each where it is shown. */
export function notesInOrder<T extends Place>(notes: readonly T[], blocks: readonly { id: string; text: string }[]): T[] {
  const at = new Map(blocks.map((b, i) => [b.id, { i, text: b.text }]));
  const key = (n: T): [number, number] => {
    const b = at.get(n.blockId);
    return b ? [b.i, notePlace(b.text, n).start] : [1e9, n.start];
  };
  return notes.map((n) => ({ n, k: key(n) })).sort((a, b) => a.k[0] - b.k[0] || a.k[1] - b.k[1]).map((x) => x.n);
}

/**
 * Sources cited in the script, in the order of their first citation in it (for the „Zdroje“ page). Only
 * citations still anchored count – the same ones the page lists (a citation whose text is gone does not).
 */
export function citedRefs(p: Pick<Project, 'research' | 'blocks'>): Reference[] {
  const r = researchOf(p);
  const order = new Map(p.blocks.map((b, i) => [b.id, i]));
  const at = (c: Citation) => anchorCite(p.blocks[order.get(c.blockId)!].text, c)?.start;
  const cites = r.cites
    .flatMap((c) => {
      const start = order.has(c.blockId) ? at(c) : undefined;
      return start === undefined ? [] : [{ ref: c.ref, i: order.get(c.blockId)!, start }];
    })
    .sort((a, b) => a.i - b.i || a.start - b.start);
  const seen = new Set<string>();
  const out: Reference[] = [];
  for (const c of cites) {
    if (seen.has(c.ref)) continue;
    seen.add(c.ref);
    const ref = r.refs.find((x) => x.id === c.ref);
    if (ref) out.push(ref);
  }
  return out;
}

// ------------------------------------------------------------------ history (Zpět / Znovu)

/** key -> value: `note:<id>`, `ref:<id>`, `cite:<id>` (JSON), `norder` / `rorder` (ids), `style`. */
export type ResearchEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface ResearchStep {
  before: Change;
  after: Change;
}

export function researchEntries(p: Pick<Project, 'research'>): ResearchEntries {
  const e: ResearchEntries = new Map();
  const r = p.research;
  if (!r) return e;
  for (const n of r.notes) e.set(`note:${n.id}`, stableStringify(n));
  for (const x of r.refs) e.set(`ref:${x.id}`, stableStringify(x));
  for (const c of r.cites) e.set(`cite:${c.id}`, stableStringify(c));
  if (r.notes.length) e.set('norder', JSON.stringify(r.notes.map((n) => n.id)));
  if (r.refs.length) e.set('rorder', JSON.stringify(r.refs.map((x) => x.id)));
  if (r.style) e.set('style', r.style);
  return e;
}

export function diffResearch(a: ResearchEntries, b: ResearchEntries): ResearchStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

const parseIds = (v: string | undefined): string[] => {
  if (v === undefined) return [];
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : [];
  } catch {
    return [];
  }
};

/** Puts entries into the project's research (undefined = remove); only the items the change names are rebuilt. */
function writeResearch(p: Project, set: Change) {
  const r = ensureResearch(p);
  const cur = researchEntries(p);
  for (const [k, v] of set) {
    if (v === undefined) cur.delete(k);
    else cur.set(k, v);
  }
  const rebuild = <T extends { id: string }>(prefix: string, list: T[], clean: (v: unknown) => T | null, orderKey?: string): T[] => {
    const kept = new Map(list.map((x) => [x.id, x] as const));
    const byId = new Map<string, T>();
    for (const [k, v] of cur) {
      if (!k.startsWith(prefix)) continue;
      const id = k.slice(prefix.length);
      const old = kept.get(id);
      if (old && !set.has(k)) {
        byId.set(id, old);
        continue;
      }
      try {
        const x = clean(JSON.parse(v));
        if (x) byId.set(x.id, x);
      } catch {
        /* unreadable: left out */
      }
    }
    const out: T[] = [];
    const placed = new Set<string>();
    const order = orderKey ? parseIds(cur.get(orderKey)) : list.map((x) => x.id);
    for (const id of order) {
      const x = byId.get(id);
      if (x && !placed.has(id)) (out.push(x), placed.add(id));
    }
    for (const x of byId.values()) if (!placed.has(x.id)) (out.push(x), placed.add(x.id));
    return out;
  };
  r.notes = rebuild('note:', r.notes, cleanResearchNote, 'norder');
  r.refs = rebuild('ref:', r.refs, cleanReference, 'rorder');
  r.cites = rebuild('cite:', r.cites, cleanCitation);
  const style = cur.get('style');
  if (isCiteStyle(style) && style !== 'iso690') r.style = style;
  else delete r.style;
}

/**
 * Undoes / redoes a step on the project as it is now. All or nothing: false (nothing changed) when an entry
 * of the step was changed meanwhile (a collaborator) – an order is rebased instead (rebaseOrder), so is a note or
 * a source changed at another place (rebaseEntry).
 */
/**
 * Said when Zpět / Znovu skips a step of the research changed meanwhile (#486): a colleague only in a shared
 * project – else another edit of this window did it (a source deleted in Rešerše with its citations, a citation
 * taken back in the script); `from` = whose history the step is in.
 */
export function researchSkippedMsg(shared: boolean, from: 'script' | 'research'): string {
  if (from === 'script')
    return shared
      ? 'Citaci mezitím změnil kolega nebo úprava v Rešerši – tento krok zůstal beze změny. Úpravy Rešerše vrací její Zpět (Alt+9, Ctrl+Z).'
      : 'Citaci mezitím změnila úprava v Rešerši (třeba smazaný zdroj) – tento krok zůstal beze změny. Vrátíte ji Zpět v Rešerši (Alt+9, Ctrl+Z).';
  return shared
    ? 'Tuto změnu mezitím upravil kolega nebo úprava ve scénáři – zůstala beze změny.'
    : 'Tuto změnu mezitím změnila úprava ve scénáři (třeba citace vrácená Zpět) – zůstala beze změny.';
}

/** Said by Zpět in the script with nothing to undo there while Rešerše's next Zpět changes citations (#520). */
export const SCRIPT_UNDO_IN_RESEARCH_MSG = 'Ve scénáři není co vrátit. Poslední změnu citací (třeba smazaný zdroj) vrátíte Zpět v Rešerši (Alt+9, Ctrl+Z).';

/** Written texts, put together by the place changed (their limits: `clean` below); any other field is one value. */
const TEXTS = { text: Infinity, quote: Infinity, title: Infinity, note: Infinity };

/**
 * The step's change `from` -> `to` of one note / source put onto it as it is now (`rebaseFields`), the formatting of a
 * note too. null = it can't be (added or deleted by the step or meanwhile, the same field or place changed).
 */
function rebaseEntry(from: string | undefined, to: string | undefined, cur: string | undefined, clean: (v: unknown) => ResearchNote | Reference | null): string | null {
  if (from === undefined || to === undefined || cur === undefined) return null;
  const [f, t, c] = [from, to, cur].map((x) => JSON.parse(x) as Record<string, unknown>);
  const out = rebaseFields(f, t, c, TEXTS, ['updated', 'fm']);
  if (!out) return null;
  // The formatting goes with the text (all three moved onto it).
  const text = String(out.text ?? '');
  const spans = (x: Record<string, unknown>) => shiftMany((x.fm as Span[] | undefined) ?? [], String(x.text ?? ''), text);
  if (f.fm || t.fm || c.fm) {
    const fm = mergeSpans(spans(f), spans(t), spans(c), text);
    if (fm.length) out.fm = fm;
    else delete out.fm;
  }
  // Over the limit the end would be cut off – maybe theirs: not done.
  const kept = clean(out) as unknown as Record<string, unknown> | null;
  const joined = (k: string) => [f[k], t[k], c[k]].every((v) => (out[k] ?? '') !== (v ?? ''));
  if (!kept || Object.keys(TEXTS).some((k) => joined(k) && (kept[k] ?? '') !== (out[k] ?? ''))) return null;
  return stableStringify(out);
}

/** Where a mark of the script's text is: its element, the place in it and the words there. */
export interface Place {
  blockId: string;
  start: number;
  end: number;
  quote: string;
}
export const placeOf = ({ blockId, start, end, quote }: Place): Place => ({ blockId, start, end, quote });

/**
 * The value a step of Zpět / Znovu of citations or breakdown marks puts back when only the place of the mark changed
 * since (its text was moved to another element): the step's change with the place as it is now. null = more changed.
 */
export function stepOverMove(from: string | undefined, want: string | undefined, cur: string | undefined): { value: string | undefined } | null {
  if (from === undefined || cur === undefined) return null;
  const rest = (v: string): string => stableStringify({ ...(JSON.parse(v) as object), blockId: '', start: 0, end: 0, quote: '' });
  if (rest(from) !== rest(cur)) return null;
  if (want === undefined) return { value: undefined };
  const at = (v: string) => stableStringify(placeOf(JSON.parse(v) as Place));
  if (at(from) !== at(want)) return null;
  return { value: stableStringify({ ...(JSON.parse(want) as object), ...placeOf(JSON.parse(cur) as Place) }) };
}

/** Where the marks were before and after their text was moved to another element (#790), by the mark's id – as long as the app runs. */
const places = new Map<string, Place[]>();
export function rememberPlaces(id: string, ...at: Place[]) {
  const known = places.get(id) ?? [];
  for (const x of at) if (!known.some((y) => stableStringify(y) === stableStringify(x))) known.push(x);
  places.set(id, known.slice(-20));
}
/** Where a mark is now, or would be while it is not in the project (#805, `markfollow.ts`); null = another project is open. */
const followed = new Map<string, Place>();
export const followTo = (id: string | null, at?: Place) => void (id === null ? followed.clear() : at && followed.set(id, at));
/** A mark a step puts back: its text may have been moved to another element (or back) while the mark was not in the project. */
export function backInText(p: Project, value: string): string {
  const m = JSON.parse(value) as Place & { id: string };
  const holds = (x: Place) => p.blocks.some((b) => b.id === x.blockId && b.text.slice(x.start, x.end) === x.quote);
  const since = followed.get(m.id);
  if (since && since.blockId === m.blockId && since.quote === m.quote && holds(since)) return stableStringify({ ...m, ...placeOf(since) });
  const known = places.get(m.id);
  if (!known) return value;
  const now = holds(m) ? null : known.find(holds);
  return now ? stableStringify({ ...m, ...placeOf(now) }) : value;
}

export function applyResearchStep(p: Project, step: ResearchStep, dir: 'undo' | 'redo'): boolean {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = researchEntries(p);
  const set: Change = new Map();
  for (const [k, want] of to) {
    if (k === 'norder' || k === 'rorder') {
      const o = rebaseOrder(parseIds(from.get(k)), parseIds(want), parseIds(cur.get(k)));
      if (!o) return false;
      set.set(k, o.length ? JSON.stringify(o) : undefined);
      continue;
    }
    if (cur.get(k) === from.get(k)) {
      set.set(k, want !== undefined && !cur.has(k) && k.startsWith('cite:') ? backInText(p, want) : want);
      continue;
    }
    // A citation whose text was moved to another element meanwhile (#790) is still the one of the step.
    const moved = k.startsWith('cite:') ? stepOverMove(from.get(k), want, cur.get(k)) : null;
    if (moved) {
      set.set(k, moved.value);
      continue;
    }
    // A note / source written in by a collaborator too (#679): only the step's own change, theirs stays.
    const v = /^(note|ref):/.test(k) ? rebaseEntry(from.get(k), want, cur.get(k), k.startsWith('note:') ? cleanResearchNote : cleanReference) : null;
    if (v === null) return false;
    set.set(k, v);
  }
  if (isDone(cur, set)) return false;
  writeResearch(p, set);
  noteDone(from, to, cur, set, /^(note|ref):/);
  return true;
}

interface HistStep extends ResearchStep {
  /** Typing into one field of one item: later keystrokes within GROUP_MS join the step. */
  group?: string;
  at: number;
}
const GROUP_MS = 1500;
const LIMIT = 200;

/** Zpět / Znovu of the Rešerše workspace (one per project; cleared when another project is loaded). */
export class ResearchHistory {
  private undoStack: HistStep[] = [];
  private redoStack: HistStep[] = [];
  constructor(private clock: () => number = () => Date.now()) {}

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  /**
   * Whether the next Zpět of Rešerše changes citations in the script (a cited source deleted with its
   * citations, #520) – the script's own Zpět never does (its own history, D-149), so it says where it is.
   */
  get undoesCites(): boolean {
    const top = this.undoStack[this.undoStack.length - 1];
    return !!top && [...top.before.keys()].some((k) => k.startsWith('cite:'));
  }

  /**
   * After an edit: `before` = the entries before it. `group`: typing that may join the last step; `join`:
   * joins the last step of the same group however long ago (a rename's rewritten links – D-176).
   */
  record(before: ResearchEntries, p: Project, group?: string, join = false): ResearchStep | null {
    const d = diffResearch(before, researchEntries(p));
    if (!d) return null;
    const now = this.clock();
    const top = this.undoStack[this.undoStack.length - 1];
    this.redoStack = [];
    // `updated` stamps change with every keystroke: typing joins only when nothing else changed between.
    const joins = !!group && !!top && top.group === group && (join || now - top.at < GROUP_MS) && [...d.before].every(([k, v]) => !top.after.has(k) || top.after.get(k) === v);
    if (joins && top) {
      for (const [k, v] of d.before) if (!top.before.has(k)) top.before.set(k, v);
      for (const [k, v] of d.after) top.after.set(k, v);
      top.at = now;
      return top;
    }
    const step: HistStep = { ...d, group, at: now };
    this.undoStack.push(step);
    if (this.undoStack.length > LIMIT) this.undoStack.shift();
    return step;
  }

  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.group = undefined;
  }

  undo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.undoStack.pop();
    if (!s) return 'none';
    if (!applyResearchStep(p, s, 'undo')) return 'skipped';
    this.redoStack.push({ ...s, group: undefined });
    return 'ok';
  }

  redo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.redoStack.pop();
    if (!s) return 'none';
    if (!applyResearchStep(p, s, 'redo')) return 'skipped';
    this.undoStack.push({ ...s, group: undefined });
    return 'ok';
  }
}

// ------------------------------------------------------------------ citations in the project's style

/** „2020a“ / „2020b“ of the project's sources (all of them – the same letters everywhere). */
export const lettersOf = (p: Pick<Project, 'research'>): Map<string, string> => yearLetters(researchOf(p).refs, citeStyleOf(p));

/** A citation in the text in the project's style („(Novák, 2020b, s. 12)“). */
export const citeOf = (p: Pick<Project, 'research'>, r: Reference, locator?: string, letters = lettersOf(p)): string =>
  formatInText(r, citeStyleOf(p), locator, letters.get(r.id) ?? '');

/** A source's entry of the bibliography in the project's style. */
export const entryOf = (p: Pick<Project, 'research'>, r: Reference): Run[] => formatBibliography(r, citeStyleOf(p), lettersOf(p).get(r.id) ?? '');
