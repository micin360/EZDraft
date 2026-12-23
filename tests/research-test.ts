// Research notes, sources and citations (#284, D-149): validation, edits, links and backlinks, deleting a
// source with its citations, anchoring citations, Zpět / Znovu (also with a collaborator's changes), nothing
// lost after a restart, the write level, the shared document, file merges and the conflict list's labels.
import * as Y from 'yjs';
import { readFileSync } from 'node:fs';
import {
  addCite,
  addLink,
  addNote,
  addRef,
  anchorCite,
  applyResearchStep,
  backlinks,
  citedRefs,
  citeStyleOf,
  deleteCite,
  deleteNote,
  deleteRef,
  diffResearch,
  ensureResearch,
  filterNotes,
  filterRefs,
  linkLabel,
  moveNote,
  refUsage,
  removeLink,
  ResearchHistory,
  researchEntries,
  researchOf,
  researchSkippedMsg,
  SCRIPT_UNDO_IN_RESEARCH_MSG,
  setCiteStyle,
  updateCite,
  updateNote,
  updateRef,
} from '../src/research';
import { LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine, projectEntries, stableOrder } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, contentLevel, copyRev, droppedParts, nextRev } from '../src/caps';
import { olderNoticeText } from '../src/notices';
import { placeLabel, resolveConflict, withoutMarkers } from '../src/conflicts';
import { getScenes } from '../src/scenes';
import {
  cleanCitation,
  cleanReference,
  cleanResearch,
  cleanResearchNote,
  hasResearch,
  newProject,
  normalizeProject,
  RESEARCH_LEVEL,
  RESEARCH_NOTES_MAX,
  researchPartial,
  RNOTE_TITLE_MAX,
  type Block,
  type Project,
  type Reference,
  type ResearchNote,
} from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

function project(): Project {
  const p = newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Ráno přijde dopis z roku 1968.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.')]);
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'PETR', description: '', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  return p;
}
const note = (id: string, patch: Partial<ResearchNote> = {}): ResearchNote => ({ id, title: '', text: '', links: [], created: 't', updated: 't', ...patch });
const ref = (id: string, patch: Partial<Reference> = {}): Reference => ({ id, type: 'book', title: `Kniha ${id}`, authors: [{ family: 'Novák', given: 'Jan' }], year: '2020', ...patch });
const noteIds = (p: Project) => researchOf(p).notes.map((n) => n.id);
const refIds = (p: Project) => researchOf(p).refs.map((r) => r.id);
const citeIds = (p: Project) => researchOf(p).cites.map((c) => c.id);

// ---- validation
{
  eq('a note: fields kept', cleanResearchNote(note('n', { title: 'Dopis', text: 'A\nB', links: [{ k: 'ent', id: 'e1' }], ref: 'r', quote: 'Q', page: '5' })), note('n', { title: 'Dopis', text: 'A\nB', links: [{ k: 'ent', id: 'e1' }], ref: 'r', quote: 'Q', page: '5' }));
  eq('a note: no id = dropped, a bad link kind dropped, a duplicate link once', [cleanResearchNote({ title: 'x' }), cleanResearchNote(note('n', { links: [{ k: 'x', id: 'a' }, { k: 'scene', id: 's' }, { k: 'scene', id: 's' }] as never }))!.links], [null, [{ k: 'scene', id: 's' }]]);
  eq('a title is one line, cut', cleanResearchNote(note('n', { title: `a\nb ${'x'.repeat(500)}` }))!.title.length <= RNOTE_TITLE_MAX && !cleanResearchNote(note('n', { title: 'a\nb' }))!.title.includes('\n'), true);
  eq('invisible characters out of a note’s text (D-120)', cleanResearchNote(note('n', { text: 'A\u202EB\u200B' }))!.text, 'AB');
  eq('a source: unknown well-formed type kept, broken → other; empty fields left out', [cleanReference(ref('r', { type: 'dataset' }))!.type, cleanReference(ref('r', { type: 'Kniha!' }))!.type, 'doi' in cleanReference(ref('r', { doi: '  ' }))!], ['dataset', 'other', false]);
  eq('a source: a name without anything dropped', cleanReference(ref('r', { authors: [{}, { literal: 'ČT' }] }))!.authors, [{ literal: 'ČT' }]);
  eq('a citation needs an id, a source and an element; offsets sane', [cleanCitation({ id: 'c', ref: 'r' }), cleanCitation({ id: 'c', ref: 'r', blockId: 'a1', start: 5, end: 2, quote: 'x' })], [null, { id: 'c', blockId: 'a1', start: 5, end: 5, quote: 'x', ref: 'r' }]);
  eq('unknown section stays unknown; idempotent', [cleanResearch(undefined), JSON.stringify(cleanResearch(cleanResearch({ notes: [note('a')], refs: [ref('r')], cites: [], style: 'apa' })))], [undefined, JSON.stringify(cleanResearch({ notes: [note('a')], refs: [ref('r')], cites: [], style: 'apa' }))]);
  eq('the default style is not stored', cleanResearch({ notes: [], refs: [], cites: [], style: 'iso690' })!.style, undefined);
  eq('duplicate ids: the first kept', cleanResearch({ notes: [note('a', { title: '1' }), note('a', { title: '2' })], refs: [ref('r'), ref('r')], cites: [] })!.notes.map((n) => n.title).concat(String(cleanResearch({ notes: [], refs: [ref('r'), ref('r')], cites: [] })!.refs.length)), ['1', '1']);
  eq('a list longer than the limit is cut', cleanResearch({ notes: Array.from({ length: RESEARCH_NOTES_MAX + 3 }, (_, i) => note(`n${i}`)) })!.notes.length, RESEARCH_NOTES_MAX);
  eq('a new project knows research (empty)', newProject().research, { notes: [], refs: [], cites: [] });
}

// ---- edits, links, backlinks
{
  const p = project();
  delete p.research;
  const n = addNote(p, { title: 'První' });
  eq('the first note in an unknown section: known now, partial', [!!p.research, researchPartial.has(p), noteIds(p)], [true, true, [n.id]]);
  const m = addNote(p, { title: 'Druhá' }, n.id);
  eq('added after', noteIds(p), [n.id, m.id]);
  eq('move up / first already', [moveNote(p, m.id, -1), noteIds(p), moveNote(p, m.id, -1)], [true, [m.id, n.id], false]);
  eq('update: changed / nothing changed', [updateNote(p, n.id, { text: 'Text' }, 'later'), updateNote(p, n.id, { text: 'Text' }, 'later2'), researchOf(p).notes[1].updated], [true, false, 'later']);
  eq('links: added once, never to itself', [addLink(p, n.id, { k: 'ent', id: 'e1' }), addLink(p, n.id, { k: 'ent', id: 'e1' }), addLink(p, n.id, { k: 'note', id: n.id }), addLink(p, n.id, { k: 'scene', id: 's2' }), addLink(p, m.id, { k: 'note', id: n.id })], [true, false, false, true, true]);
  eq('backlinks of a Bible entity / of a note', [backlinks(p, 'ent', 'e1').map((x) => x.id), backlinks(p, 'note', n.id).map((x) => x.id)], [[n.id], [m.id]]);
  const scenes = getScenes(p.blocks, p.sceneLock);
  eq('link labels', researchOf(p).notes.find((x) => x.id === n.id)!.links.map((l) => linkLabel(p, l, scenes)), ['PETR', 'Sc. 2 – EXT. LES - NOC']);
  // A deleted scene / entity: only hidden, the link stays in the data (D-149).
  p.bible.entities = [];
  eq('a deleted entity: hidden, the link kept', [linkLabel(p, { k: 'ent', id: 'e1' }, scenes), researchOf(p).notes.find((x) => x.id === n.id)!.links.length], [null, 2]);
  eq('remove a link', [removeLink(p, n.id, { k: 'scene', id: 's2' }), removeLink(p, n.id, { k: 'scene', id: 's2' })], [true, false]);
  eq('delete a note', [deleteNote(p, m.id), deleteNote(p, m.id), noteIds(p)], [true, false, [n.id]]);
}

// ---- sources, citations, deleting a source (D-149: asked, then its citations and quotations go too)
{
  const p = project();
  const r = addRef(p, { title: 'Dějiny', authors: [{ family: 'Svoboda', given: 'Petr' }], year: '1999' });
  const r2 = addRef(p, { title: 'Jiná' });
  eq('a source added (validated)', [refIds(p), researchOf(p).refs[0].title], [[r.id, r2.id], 'Dějiny']);
  eq('update: a field removed with undefined', [updateRef(p, r.id, { year: undefined, publisher: 'Academia' }), researchOf(p).refs[0].year, researchOf(p).refs[0].publisher], [true, undefined, 'Academia']);
  const c = addCite(p, { blockId: 'a1', start: 17, end: 23, quote: 'dopis' }, r.id, '12')!;
  addNote(p, { title: 'Citát', quote: 'Věta.', ref: r.id });
  addNote(p, { title: 'Vlastní' });
  eq('a citation: locator changed / removed', [updateCite(p, c.id, { locator: 's. 3' }), researchOf(p).cites[0].locator, updateCite(p, c.id, { locator: '' }), 'locator' in researchOf(p).cites[0]], [true, 's. 3', true, false]);
  eq('usage of the source', [refUsage(p, r.id).cites.length, refUsage(p, r.id).notes.length], [1, 1]);
  eq('search: notes by the source’s author, sources by title (diacritics ignored)', [filterNotes(p, 'svoboda').map((n) => n.title), filterRefs(p, 'dejiny').map((x) => x.id)], [['Citát'], [r.id]]);
  const before = researchEntries(p);
  eq('delete the source: its citation goes, the quoting note stays without the source', [deleteRef(p, r.id), refIds(p), citeIds(p), researchOf(p).notes.map((n) => [n.title, n.quote ?? '', 'ref' in n])], [true, [r2.id], [], [['Citát', 'Věta.', false], ['Vlastní', '', false]]]);
  const step = diffResearch(before, researchEntries(p))!;
  eq('one step of Zpět brings all back', [applyResearchStep(p, step, 'undo'), refIds(p), citeIds(p), researchOf(p).notes.map((n) => n.title).sort()], [true, [r.id, r2.id], [c.id], ['Citát', 'Vlastní']]);
  eq('delete a citation', [deleteCite(p, c.id), deleteCite(p, c.id)], [true, false]);
  eq('style: default ČSN ISO 690, set / back', [citeStyleOf(p), setCiteStyle(p, 'apa'), citeStyleOf(p), setCiteStyle(p, 'apa'), setCiteStyle(p, 'iso690'), 'style' in researchOf(p)], ['iso690', true, 'apa', false, true, false]);
}

// ---- anchoring a citation (as a ScriptNote, never written back)
{
  const c = { start: 6, end: 11, quote: 'dopis' };
  eq('in place', anchorCite('Ráno dopis přijde.', { start: 5, end: 10, quote: 'dopis' }), { start: 5, end: 10 });
  eq('moved: the nearest occurrence', anchorCite('Dopis. Ráno přijde dopis.', c), { start: 19, end: 24 });
  eq('the text gone: no anchor', anchorCite('Ráno přijde.', c), null);
  // Two occurrences: in place wins over a nearer-looking one; moved, the nearer of the two (G4 T1).
  eq('two occurrences: the stored place wins', anchorCite('dopis a dopis a dopis', { start: 8, end: 13, quote: 'dopis' }), { start: 8, end: 13 });
  eq('two occurrences, text moved: the nearest one, not the first', anchorCite('xx dopis yyyyyyyyyyyyyy dopis', { start: 22, end: 27, quote: 'dopis' }), { start: 24, end: 29 });
  eq('no quotation stored: the place itself (clamped)', [anchorCite('Krátké.', { start: 2, end: 99, quote: '' }), anchorCite('Kr', { start: 5, end: 9, quote: '' })], [{ start: 2, end: 7 }, null]);
  const p = project();
  const r1 = addRef(p, { title: 'B' });
  const r2 = addRef(p, { title: 'A' });
  addCite(p, { blockId: 'a2', start: 0, end: 3, quote: 'Tma' }, r1.id);
  addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Ráno' }, r2.id);
  addCite(p, { blockId: 'gone', start: 0, end: 4, quote: 'x' }, r1.id);
  eq('cited sources in the order of the script', citedRefs(p).map((r) => r.title), ['A', 'B']);
}

// ---- Zpět / Znovu
{
  let now = 0;
  const h = new ResearchHistory(() => now);
  const p = project();
  let before = researchEntries(p);
  const n = addNote(p, { title: 'A' });
  h.record(before, p);
  // Typing: keystrokes within 1.5 s are one step.
  for (const t of ['T', 'Te', 'Tex']) {
    before = researchEntries(p);
    updateNote(p, n.id, { text: t }, `u${t}`);
    h.record(before, p, `text:${n.id}`);
    now += 500;
  }
  eq('typing is one step', [h.undo(p), researchOf(p).notes[0].text], ['ok', '']);
  eq('redo', [h.redo(p), researchOf(p).notes[0].text], ['ok', 'Tex']);
  eq('undo the adding', [h.undo(p), h.undo(p), noteIds(p)], ['ok', 'ok', []]);
  eq('redo twice', [h.redo(p), h.redo(p), researchOf(p).notes[0].text], ['ok', 'ok', 'Tex']);
  // A collaborator changes the same note: the step is skipped (all or nothing, D-140).
  updateNote(p, n.id, { text: 'kolega' }, 'x');
  eq('changed by a collaborator: skipped, nothing changed', [h.undo(p), researchOf(p).notes[0].text], ['skipped', 'kolega']);
  // The order is rebased onto a collaborator's addition.
  const q = project();
  const h2 = new ResearchHistory(() => 0);
  const a = addNote(q, { title: 'a' });
  const b = addNote(q, { title: 'b' }, a.id);
  before = researchEntries(q);
  moveNote(q, b.id, -1);
  h2.record(before, q);
  researchOf(q).notes.push({ ...researchOf(q).notes[0], id: 'kol', title: 'kolegova' });
  eq('a move undone over a collaborator’s new note', [h2.undo(q), noteIds(q)], ['ok', [a.id, b.id, 'kol']]);
  eq('nothing to undo', new ResearchHistory().undo(project()), 'none');
  // Only the items a step names are rebuilt (others untouched).
  const r = project();
  const x = addNote(r, { title: 'x' });
  const y = addNote(r, { title: 'y' });
  before = researchEntries(r);
  updateNote(r, x.id, { title: 'x2' });
  const s = diffResearch(before, researchEntries(r))!;
  const yObj = researchOf(r).notes.find((n) => n.id === y.id);
  applyResearchStep(r, s, 'undo');
  eq('an item the step doesn’t name stays the same object', researchOf(r).notes.find((n) => n.id === y.id) === yObj, true);
}

// ---- after a restart: a saved file gives the same research
{
  const p = project();
  const r = addRef(p, { title: 'Kniha', authors: [{ family: 'Novák', given: 'Jan' }, { literal: 'ČT' }], year: '2020', doi: '10.1/x' });
  const n = addNote(p, { title: 'N', text: 'A\nB', ref: r.id, quote: 'Q', page: '5', links: [{ k: 'scene', id: 's1' }] });
  addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Ráno' }, r.id, '12');
  setCiteStyle(p, 'chicago');
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('file round trip keeps notes, sources, citations and the style', back.research, p.research);
  eq('…and the note', back.research!.notes[0].id, n.id);
  const old = clone(p) as Partial<Project>;
  delete old.research;
  eq('an older file: research unknown', normalizeProject(JSON.parse(JSON.stringify(old))).research, undefined);
}

// ---- write level (D-114, D-149)
{
  const p = project();
  eq('nothing: no research – the format number anyway (D-185)', [hasResearch(p), contentLevel(p)], [false, APP_LEVEL]);
  addNote(p);
  eq('a note: the format number (research was level 11)', [contentLevel(p), RESEARCH_LEVEL, APP_LEVEL >= RESEARCH_LEVEL], [APP_LEVEL, 11, true]);
  eq('saved at the format number (older apps open it read-only); a copy too', [nextRev(p).rw, copyRev(p)?.rw], [APP_LEVEL, APP_LEVEL]);
  const st = project();
  setCiteStyle(st, 'mla');
  // D-185: every saved project is at the format number, a style alone too.
  eq('the style alone: the format number as any project', [contentLevel(st), nextRev(st).rw], [APP_LEVEL, APP_LEVEL]);
  const base = JSON.stringify(p);
  const older = JSON.stringify({ ...JSON.parse(base), research: undefined });
  eq('an older app’s save without research: named as missing', droppedParts(base, older).includes('research'), true);
  eq('an empty section is known', droppedParts(base, JSON.stringify({ ...JSON.parse(base), research: { notes: [], refs: [], cites: [] } })).includes('research'), false);
  eq('the notice names research', olderNoticeText('local:x', ['research']).includes('poznámky rešerše, zdroje a citace'), true);
}

// ---- shared document
{
  const p = project();
  const r = addRef(p, { title: 'Kniha' });
  addNote(p, { title: 'A' });
  addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Ráno' }, r.id);
  setCiteStyle(p, 'apa');
  const a = new SyncEngine('inline');
  a.seed(p);
  const keys = [...projectEntries(p).keys()].filter((k) => /^(rnote|rref|rcite)\//.test(k) || k === 'f/rstyle');
  eq('entries: one per note, source, citation; the style', keys.map((k) => k.split('/')[0]).sort(), ['f', 'rcite', 'rnote', 'rref']);
  eq('the document gets the format number', a.doc.getMap('f').get('rw'), String(APP_LEVEL));
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('read back', got.research, p.research);
  // A collaborator adds a note and edits a source.
  const q = clone(got);
  q.research!.notes.unshift(note('kol', { title: 'Kolega' }));
  q.research!.refs[0].title = 'Kniha 2';
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  const seen = a.read(p);
  eq('a collaborator’s note (first) and edit arrive', [seen.research!.notes.map((n) => n.id)[0], seen.research!.refs[0].title], ['kol', 'Kniha 2']);
  // Unknown research (an older app's file) deletes nothing and keeps the style.
  const old = clone(seen);
  delete old.research;
  const placesBefore = a.doc.getMap('rord').size;
  a.pushData(old);
  eq('unknown research deletes nothing (nor the places)', [a.read(p).research!.notes.length, a.read(p).research!.style, a.doc.getMap('rord').size], [2, 'apa', placesBefore]);
  // A partial section (first note made before the shared one was shown) only adds.
  const part = clone(old);
  ensureResearch(part);
  addNote(part, { title: 'nová' });
  a.pushData(part);
  eq('a partial section adds, never deletes', a.read(p).research!.notes.length, 3);
  // Deleting really deletes.
  const del = a.read(p);
  del.research!.notes = del.research!.notes.filter((n) => n.title !== 'nová');
  setCiteStyle(del, 'iso690');
  a.pushData(del);
  eq('deleting a note and resetting the style', [a.read(p).research!.notes.length, a.doc.getMap('f').get('rstyle')], [2, undefined]);
}

// ---- stable order (Q3 of the owner, D-149): a move or a deletion never rewrites the other items
{
  const prev = new Map([['rnote/a', 0], ['rnote/b', 1], ['rnote/c', 2], ['rnote/d', 3]]);
  eq('unchanged: every place kept', stableOrder('rnote', ['a', 'b', 'c', 'd'], prev), [0, 1, 2, 3]);
  eq('deleted: the others keep theirs', stableOrder('rnote', ['a', 'c', 'd'], prev), [0, 2, 3]);
  eq('added at the end: only it gets a place', stableOrder('rnote', ['a', 'b', 'c', 'd', 'e'], prev), [0, 1, 2, 3, 4]);
  eq('moved up: only the moved one changes (between its neighbours)', stableOrder('rnote', ['a', 'c', 'b', 'd'], prev), [0, 0.5, 1, 3]);
  eq('added first and in between', stableOrder('rnote', ['x', 'a', 'y', 'b'], prev), [-1, 0, 0.5, 1]);
  eq('no places known: 0, 1, 2', stableOrder('rnote', ['p', 'q'], prev), [0, 1]);
  eq('ties (two added at the end at once) ordered by id, kept', stableOrder('rnote', ['a', 'e', 'f'], new Map([['rnote/a', 0], ['rnote/e', 1], ['rnote/f', 1]])), [0, 1, 1]);
  eq('no room between a tie: all numbered again', stableOrder('rnote', ['e', 'z', 'f'], new Map([['rnote/e', 1], ['rnote/f', 1]])), [0, 1, 2]);
  const big = Array.from({ length: 2000 }, (_, i) => `n${i}`);
  const bigPrev = new Map(big.map((id, i) => [`rnote/${id}`, i]));
  const moved = [...big];
  moved.splice(1500, 0, moved.splice(10, 1)[0]);
  const o = stableOrder('rnote', moved, bigPrev);
  eq('2000 notes, one moved: exactly one place changes, the order holds', [o.filter((v, i) => bigPrev.get(`rnote/${moved[i]}`) !== v).length, o.every((v, i) => i === 0 || v > o[i - 1])], [1, true]);
}

// ---- two collaborators at once (live): a deletion / a move by one never loses the other's edit of another note
{
  const link = (x: SyncEngine, y: SyncEngine) => {
    const qx: Uint8Array[] = [];
    const qy: Uint8Array[] = [];
    x.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qy.push(u));
    y.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qx.push(u));
    return () => {
      while (qx.length || qy.length) {
        for (const u of qx.splice(0)) Y.applyUpdate(x.doc, u, REMOTE_ORIGIN);
        for (const u of qy.splice(0)) Y.applyUpdate(y.doc, u, REMOTE_ORIGIN);
      }
    };
  };
  const start = project();
  for (const t of ['A', 'B', 'C', 'D', 'E']) addNote(start, { title: t, text: `${t} text` });
  // Both orders of applying (Yjs picks a winner of one key by client id): run with A first and B first.
  for (const order of ['ab', 'ba']) {
    const a = new SyncEngine('inline');
    const b = new SyncEngine('inline');
    const net = link(a, b);
    a.seed(start);
    net();
    const pa = a.read(start);
    const pb = b.read(project());
    const id = (p: Project, t: string) => researchOf(p).notes.find((n) => n.title === t)!.id;
    const writes: string[] = [];
    const places: string[] = [];
    b.doc.getMap('rnote').observe((ev) => ev.transaction.origin === REMOTE_ORIGIN && writes.push(...ev.keysChanged));
    b.doc.getMap('rord').observe((ev) => ev.transaction.origin === REMOTE_ORIGIN && places.push(...ev.keysChanged));
    // Offline at the same time: A deletes B and moves E up; B edits the text of D and C.
    deleteNote(pa, id(pa, 'B'));
    moveNote(pa, id(pa, 'E'), -1);
    updateNote(pb, id(pb, 'D'), { text: 'D – kolegyně' });
    updateNote(pb, id(pb, 'C'), { text: 'C – kolegyně' });
    if (order === 'ab') {
      a.pushData(pa);
      b.pushData(pb);
    } else {
      b.pushData(pb);
      a.pushData(pa);
    }
    net();
    const ra = a.read(start);
    const rb = b.read(project());
    const view = (p: Project) => researchOf(p).notes.map((n) => `${n.title}:${n.text}`);
    eq(`${order}: both edits kept, the deletion and the move too`, view(ra), ['A:A text', 'C:C – kolegyně', 'E:E text', 'D:D – kolegyně']);
    eq(`${order}: both sides the same`, view(rb), view(ra));
    eq(`${order}: A's push: of the records only the deleted one; of the places the deleted and the moved one`, [[...new Set(writes)], [...new Set(places)].sort()], [[id(start, 'B')], [`n:${id(start, 'B')}`, `n:${id(start, 'E')}`].sort()]);
    // After reading the document (the moved note's place is now between two others): B's next edit of one
    // note writes only that note – the places read from the document are kept, nothing renumbered.
    const seenA: string[] = [];
    a.doc.getMap('rnote').observe((ev) => ev.transaction.origin === REMOTE_ORIGIN && seenA.push(...ev.keysChanged));
    updateNote(rb, id(rb, 'A'), { text: 'A – znovu' });
    b.pushData(rb);
    net();
    eq(`${order}: the next edit after reading writes only its note`, seenA, [id(start, 'A')]);
    // A note put right after the moved one (its place read from the document, between two others) lands
    // there on both sides – B uses the document's places, never its own count (an id sorting first on a tie).
    addNote(rb, { id: '0vlozena', title: 'X' }, id(rb, 'E'));
    b.pushData(rb);
    net();
    eq(`${order}: put after the moved note, on both sides`, [researchOf(a.read(start)).notes.map((n) => n.title), researchOf(b.read(project())).notes.map((n) => n.title)], [['A', 'C', 'E', 'X', 'D'], ['A', 'C', 'E', 'X', 'D']]);
  }
}

// ---- Alt+↓ while a collaborator edits the neighbour (G4 data-sync): which one moved can't be told from the
// result – the places live apart from the records, so the neighbour's text is never rewritten either way
{
  const link2 = (x: SyncEngine, y: SyncEngine) => () => {
    Y.applyUpdate(y.doc, Y.encodeStateAsUpdate(x.doc), REMOTE_ORIGIN);
    Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(y.doc), REMOTE_ORIGIN);
  };
  const start = project();
  for (const t of ['P', 'X', 'Y', 'Q']) addNote(start, { title: t, text: t });
  for (const first of ['a', 'b']) {
    const a = new SyncEngine('inline');
    const b = new SyncEngine('inline');
    a.doc.clientID = first === 'a' ? 2 : 1;
    b.doc.clientID = first === 'a' ? 1 : 2;
    a.seed(start);
    const net = link2(a, b);
    net();
    const pa = a.read(start);
    const pb = b.read(project());
    const id = (p: Project, t: string) => researchOf(p).notes.find((n) => n.title === t)!.id;
    moveNote(pa, id(pa, 'X'), 1); // Alt+↓ on X: P Y X Q
    updateNote(pb, id(pb, 'Y'), { text: 'Y – kolega' });
    a.pushData(pa);
    b.pushData(pb);
    net();
    const view = (p: Project) => researchOf(p).notes.map((n) => `${n.title}:${n.text}`);
    eq(`Alt+↓ (${first} wins a tie): the neighbour's edit kept, the move too, both sides alike`, [view(a.read(start)), view(b.read(project()))], [['P:P', 'Y:Y – kolega', 'X:X', 'Q:Q'], ['P:P', 'Y:Y – kolega', 'X:X', 'Q:Q']]);
  }
}

// ---- an edit against a concurrent deletion; an item without its place; sources and citations (G4 data-sync)
{
  const start = project();
  for (const t of ['P', 'X', 'Q']) addNote(start, { title: t, text: t });
  const r1 = addRef(start, { title: 'R1' });
  const r2 = addRef(start, { title: 'R2' });
  addCite(start, { blockId: 'a1', start: 0, end: 4, quote: 'Ráno' }, r1.id);
  for (const first of ['a', 'b']) {
    const a = new SyncEngine('inline');
    const b = new SyncEngine('inline');
    a.doc.clientID = first === 'a' ? 2 : 1;
    b.doc.clientID = first === 'a' ? 1 : 2;
    a.seed(start);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE_ORIGIN);
    const pa = a.read(start);
    const pb = b.read(project());
    const x = researchOf(pa).notes[1].id;
    deleteNote(pa, x);
    updateNote(pb, x, { text: 'X – kolega' });
    a.pushData(pa);
    b.pushData(pb);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE_ORIGIN);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), REMOTE_ORIGIN);
    const titles = (p: Project) => researchOf(p).notes.map((n) => n.title);
    const ra = a.read(start);
    const rb = b.read(project());
    // Yjs: a concurrent set survives a delete of the same key – the edited note stays (its place went with the
    // deletion): last, the same on both sides – never lost, never jumping to the top.
    eq(`edit × deletion (${first} first): the edited note stays, last, the same on both sides`, [titles(ra), titles(rb)], [['P', 'Q', 'X'], ['P', 'Q', 'X']]);
    eq(`… and nothing more to send on either side`, [a.differsFromRead(ra), b.differsFromRead(rb)], [false, false]);
  }
  // A document with an item but without its place (deleted meanwhile): read, nothing to send, nothing written.
  const a = new SyncEngine('inline');
  a.seed(start);
  const n0 = researchOf(start).notes[0].id;
  a.doc.getMap('rord').delete(`n:${n0}`);
  const got = a.read(start);
  let wrote = 0;
  a.doc.on('update', (_u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && wrote++);
  a.pushData(got);
  eq('an item without its place: shown last, nothing to send, nothing written', [researchOf(got).notes[researchOf(got).notes.length - 1].id, a.differsFromRead(got), wrote], [n0, false, 0]);
  // Sources and citations have their places too (r:, c:).
  const keys = [...a.doc.getMap('rord').keys()];
  eq('places of sources and citations', [keys.includes(`r:${r1.id}`), keys.includes(`r:${r2.id}`), keys.some((k) => k.startsWith('c:'))], [true, true, true]);
  const moved = clone(got);
  moved.research!.refs.reverse();
  const writes: string[] = [];
  a.doc.getMap('rref').observe((ev) => writes.push(...ev.keysChanged));
  a.pushData(moved);
  eq('sources reordered: no source record written, the order read back', [writes, researchOf(a.read(start)).refs.map((r) => r.title)], [[], ['R2', 'R1']]);
}

// ---- file merges with stable places (G4 data-sync): one side deletes the first notes, the other edits the last
{
  const base = project();
  base.rev = { updatedAt: 1, version: 1, lv: 11, rw: 11 };
  base.research = { notes: ['p1', 'p2', 'p3', 'z', 'c'].map((x) => note(x, { title: x, text: x })), refs: [], cites: [] };
  const local = clone(base);
  local.research!.notes = local.research!.notes.slice(3);
  const remote = clone(base);
  remote.research!.notes[4].text = 'c – jejich';
  const m = merge3(base, local, remote).project;
  eq('merged: the order as on both sides, the edit kept', researchOf(m).notes.map((n) => `${n.id}:${n.text}`), ['z:z', 'c:c – jejich']);
  const r2 = clone(base);
  moveNote(r2, 'c', -1);
  const m2 = merge3(base, local, r2).project;
  eq('merged: a deletion here, a move there – both kept', researchOf(m2).notes.map((n) => n.id), ['c', 'z']);
}

// ---- file merges (D-035, D-063): by fields, a text edited on both sides = a conflict in the list
{
  const base = project();
  base.research = { notes: [note('n', { title: 'Poznámka', text: 'Jedna věta.' })], refs: [ref('r')], cites: [] };
  base.rev = { updatedAt: 1, version: 1, lv: 11, rw: 11 };
  const local = clone(base);
  const remote = clone(base);
  local.research!.refs[0].publisher = 'Academia';
  remote.research!.refs[0].year = '2021';
  remote.research!.notes.push(note('m', { title: 'Jejich' }));
  const m = merge3(base, local, remote).project;
  eq('fields of both sides, their new note', [m.research!.refs[0].publisher, m.research!.refs[0].year, m.research!.notes.map((n) => n.id)], ['Academia', '2021', ['n', 'm']]);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.research!.notes[0].text = 'Jedna věta. Moje.';
  r2.research!.notes[0].text = 'Jedna věta. Jejich.';
  const m2 = merge3(base, l2, r2);
  const t = m2.project.research!.notes[0].text;
  const found = m2.report.found.find((c) => c.place?.col === 'rnote');
  eq('a note’s text edited on both sides: both kept, in the conflict list', [t.includes('Moje') && t.includes('Jejich'), !!found], [true, true]);
  eq('…its place in words', found ? placeLabel(m2.project, found) : '', 'Poznámka rešerše „Poznámka“ · text');
  const l3 = clone(base);
  const r3 = clone(base);
  l3.research!.refs[0].doi = '10.1000/abc';
  r3.research!.refs[0].doi = '10.2000/xyz';
  const m3 = merge3(base, l3, r3);
  eq('a DOI changed on both sides: one whole value kept, the other in the conflict list (never a mix)', [m3.project.research!.refs[0].doi, m3.report.found.some((c) => c.place?.col === 'rref')], ['10.1000/abc', true]);
  // Resolving in the conflict list (G4): „the other version“ is written into the research.
  const dc = m3.project.mergeConflicts!.find((c) => c.place?.col === 'rref')!;
  eq('…the place in words, „Použít druhou“ writes it', [placeLabel(m3.project, dc), resolveConflict(m3.project, dc.id, 'other').ok, m3.project.research!.refs[0].doi], ['Zdroj „Kniha r“ · DOI', true, '10.2000/xyz']);
  const tc = m2.project.mergeConflicts!.find((c) => c.place?.col === 'rnote')!;
  eq('a note’s text conflict: „Ponechat“ resolves it, the marker leaves the text', [resolveConflict(m2.project, tc.id, 'kept').ok, /Jejich/.test(withoutMarkers(m2.project).research!.notes[0].text)], [true, false]);
  const noBase = project();
  delete noBase.research;
  eq('neither side knows research: stays unknown', merge3(noBase, clone(noBase), clone(noBase)).project.research, undefined);
  const known = clone(noBase);
  known.research = { notes: [note('k')], refs: [], cites: [] };
  eq('one side unknown (an older app): the other side’s research kept', merge3(noBase, clone(noBase), known).project.research!.notes.map((n) => n.id), ['k']);
}

// ---- Zpět in the script after the cited source was deleted in Rešerše (#486): never „a colleague“ when alone
{
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }, { id: 'a1', type: 'action', text: 'Hana čte dopis.' }]);
  const r = addRef(p, { title: 'Kronika' });
  const before = researchEntries(p);
  addCite(p, { blockId: 'a1', start: 10, end: 15, quote: 'dopis' }, r.id);
  const citeInScript = diffResearch(before, researchEntries(p))!;
  deleteRef(p, r.id);
  eq('the script’s step of the citation is skipped (the source and the citation are gone)', applyResearchStep(p, citeInScript, 'undo'), false);
  const alone = researchSkippedMsg(false, 'script');
  eq('…said truly in a project not shared: Rešerše did it, its Zpět brings it back', [alone.includes('kolega'), alone.includes('v Rešerši'), alone.includes('Zpět')], [false, true, true]);
  eq('…shared: a colleague or Rešerše', researchSkippedMsg(true, 'script').includes('kolega'), true);
  eq('Rešerše’s own skipped step: a colleague only when shared', [researchSkippedMsg(false, 'research').includes('kolega'), researchSkippedMsg(true, 'research').includes('kolega')], [false, true]);
  const main = readFileSync('src/main.ts', 'utf8');
  eq('the app says these (the script’s citation step and the Rešerše workspace)', [main.includes("researchSkippedMsg(!!state.project.share, 'script')"), main.includes("researchSkippedMsg(!!state.project.share, 'research')")], [true, true]);
}

// ---- Zpět in the script with nothing there after a cited source was deleted in Rešerše (#520): said where it is
{
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' }, { id: 'a1', type: 'action', text: 'Hana čte dopis.' }]);
  const h = new ResearchHistory(() => 0);
  eq('#520 nothing in Rešerše’s history: nothing to say', h.undoesCites, false);
  let before = researchEntries(p);
  const r = addRef(p, { title: 'Kronika' });
  addNote(p, { title: 'Dopis', ref: r.id });
  h.record(before, p);
  eq('#520 a source and a note added: no citation in the step', h.undoesCites, false);
  addCite(p, { blockId: 'a1', start: 10, end: 15, quote: 'dopis' }, r.id);
  before = researchEntries(p);
  deleteRef(p, r.id);
  h.record(before, p);
  eq('#520 the source deleted with its citation: Rešerše’s Zpět brings the citation back', h.undoesCites, true);
  eq('#520 … and it does', [h.undo(p), researchOf(p).cites.length, h.undoesCites], ['ok', 1, false]);
  eq('#520 the message: nothing in the script, Zpět in Rešerše (Alt+9), no colleague', [SCRIPT_UNDO_IN_RESEARCH_MSG.includes('Ve scénáři není co vrátit'), SCRIPT_UNDO_IN_RESEARCH_MSG.includes('Zpět v Rešerši (Alt+9'), SCRIPT_UNDO_IN_RESEARCH_MSG.includes('kolega')], [true, true, false]);
  const main = readFileSync('src/main.ts', 'utf8').replace(/\s+/g, ' ');
  eq('#520 the script’s empty Zpět says it when Rešerše’s next Zpět changes citations', main.includes('nothingToUndo: () => { if (researchView.history.undoesCites) showNotice(SCRIPT_UNDO_IN_RESEARCH_MSG, 0); }'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
