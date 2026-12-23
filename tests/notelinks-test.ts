// Linked notes (#352, D-176): `[[…]]` links in a note's text (parse, the link under the caret, the
// suggestion, inserting, resolving, backlinks, rewriting on rename), the history of visited notes, kinds and
// the filter, templates and the README – and the new fields kept: validation, a restart (file round trip),
// the shared document and file merges. Also what the device remembers (visits, README read).
import './offline-setup';
import * as Y from 'yjs';
import { insertLink, linkAt, linkResolver, openLink, plainLinks, rememberName, renameLinks, suggest, textBacklinks, textLinks, VisitHistory, VISITS_MAX } from '../src/notelinks';
import { addFromTemplate, addNote, backlinks, filterNotes, noteKindLabel, noteKindOf, readmeNote, researchOf, ResearchHistory, researchEntries, saveAsTemplate, setReadme, updateNote } from '../src/research';
import { NOTE_TEMPLATES } from '../src/notetemplates';
import { noteMemo, readmeDue, setNoteMemo, NOTE_MEMO_MAX } from '../src/notememo';
import { SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { cleanResearchNote, newProject, normalizeProject, NOTE_KINDS, RNOTE_AKA_MAX, RNOTE_TEXT_MAX, type Block, type Project, type ResearchNote } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
function project(): Project {
  const p = newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Ráno.')]);
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'PETR', description: '', category: '', aliases: ['Péťa'], images: [], updatedAt: 1 } as never);
  p.bible.entities.push({ id: 'e2', kind: 'location', name: 'Kuchyně', description: '', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  return p;
}
const note = (id: string, patch: Partial<ResearchNote> = {}): ResearchNote => ({ id, title: '', text: '', links: [], created: 't', updated: 't', ...patch });
const titles = (ns: readonly ResearchNote[]) => ns.map((n) => n.title);

// ---- parsing links
{
  const t = 'Viz [[Dopis z roku 1968]] a [[ Petr ]].\n[[]] není, [[ ]] také ne, [[a\nb]] přes řádek ne.';
  eq('links of a text: names as written, offsets', textLinks(t).map((l) => [l.name, t.slice(l.start, l.end)]), [['Dopis z roku 1968', '[[Dopis z roku 1968]]'], [' Petr ', '[[ Petr ]]']]);
  const first = textLinks(t)[0];
  eq('the link under the caret: inside, at its start and its end', [linkAt(t, first.start + 5)?.name, linkAt(t, first.start)?.name, linkAt(t, first.end)?.name], ['Dopis z roku 1968', 'Dopis z roku 1968', 'Dopis z roku 1968']);
  eq('…not between links', linkAt(t, first.end + 2), null);
  eq('plain text for exports: brackets dropped, an empty pair kept', plainLinks('A [[Petr]] a [[ ]].'), 'A Petr a [[ ]].');
  eq('a name of 201 characters is not a link', textLinks(`[[${'x'.repeat(201)}]]`).length, 0);
}

// ---- the suggestion: an open `[[`, inserting the chosen name
{
  eq('an open [[ before the caret', openLink('Viz [[Do', 8), { start: 4, query: 'Do' });
  eq('…just typed', openLink('Viz [[', 6), { start: 4, query: '' });
  eq('…closed already: none', openLink('Viz [[Dopis]] a', 15), null);
  eq('…on another line: none', openLink('[[Dopis\nNový', 12), null);
  eq('…a single [: none', openLink('Viz [Do', 7), null);
  eq('…inside a link written already: none (Enter stays a new line)', [openLink('A [[Petr]] b', 5), openLink('A [[Petr]] b', 4), openLink('[[Petr]]', 2)], [null, null, null]);
  eq('…a [[ before another link on the line still suggests', openLink('[[Do a [[Petr]]', 4), { start: 0, query: 'Do' });
  const a = insertLink('Viz [[Do a dál', { start: 4 }, 8, 'Dopis');
  eq('inserting: [[query becomes [[Název]], the caret after it', a, { text: 'Viz [[Dopis]] a dál', caret: 13 });
  const b = insertLink('Viz [[Do]] a', { start: 4 }, 8, 'Dopis');
  eq('…a ]] typed after the caret is used, not doubled', b, { text: 'Viz [[Dopis]] a', caret: 13 });
  eq('…brackets and line breaks in a name never break the link', insertLink('[[', { start: 0 }, 2, 'A]]\nB').text, '[[A   B]]');
}

// ---- resolving names, backlinks, the suggestion's list
{
  const p = project();
  const a = addNote(p, { title: 'Dopis', text: 'Píše [[petr]] a [[Péťa]], pak [[Kuchyne]] a [[Neznámá]].' });
  const b = addNote(p, { title: 'Dopis', text: 'Druhý se stejným názvem.' });
  const c = addNote(p, { title: 'Kronika', text: 'Odkaz na [[DOPIS]].', kind: 'location' });
  const t = addNote(p, { title: 'Šablona dopisu', text: '[[Kronika]]', tpl: true });
  const r = linkResolver(p);
  eq('a note by its title (case and diacritics ignored); two of one name = the first in the list', [r('dopis'), r(' DOPIS ')], [{ k: 'note', id: a.id }, { k: 'note', id: a.id }]);
  eq('a Bible entry by its name or alias', [r('Petr'), r('péťa'), r('kuchyně')], [{ k: 'ent', id: 'e1' }, { k: 'ent', id: 'e1' }, { k: 'ent', id: 'e2' }]);
  const q = project();
  const petr = addNote(q, { title: 'Petr' });
  eq('a note and a Bible entry of one name: the note', linkResolver(q)('PETR'), { k: 'note', id: petr.id });
  eq('a template is never a link target; an unknown name = nothing', [r('Šablona dopisu'), r('Neznámá')], [null, null]);
  eq('text backlinks of a note: the notes linking to it (templates never)', textBacklinks(p, 'note', a.id).map((n) => n.id), [c.id]);
  eq('…of the second note of the same name: none', textBacklinks(p, 'note', b.id), []);
  eq('…of a Bible entry (also by an alias)', textBacklinks(p, 'ent', 'e1').map((n) => n.id), [a.id]);
  eq('backlinks join the hand-made links and the text', backlinks(p, 'note', a.id).map((n) => n.id), [c.id]);
  eq('…a template linking by hand is not a backlink', (t.links.push({ k: 'note', id: c.id }), backlinks(p, 'note', c.id).map((n) => n.id)), []);
  const kl = (n: ResearchNote) => noteKindLabel(n);
  const el = (k: string) => `Bible · ${k}`;
  eq('suggestion: names starting with the text first, then containing it; the note itself, templates and duplicates not', suggest(p, 'k', a.id, kl, el).map((s) => s.name), ['Kronika', 'Kuchyně']);
  eq('…by an alias of a Bible entry', suggest(p, 'péť', null, kl, el).map((s) => [s.k, s.name, s.sub]), [['ent', 'PETR', 'Bible · character']]);
  eq('…an empty text = the first ones, notes before the Bible, at most the limit', suggest(p, '', null, kl, el, 3).map((s) => s.name), ['Dopis', 'Kronika', 'PETR']);
  eq('…the kind shown with a note', suggest(p, 'kro', null, kl, el)[0].sub, 'Místo');
}

// ---- renaming rewrites links (only when the old name meant this note)
{
  const p = project();
  const a = addNote(p, { title: 'Dopis' });
  const c = addNote(p, { title: 'C', text: 'Viz [[dopis]], [[Dopis]] i [[Jiný]].' });
  const d = addNote(p, { title: 'D', text: 'Nic.' });
  updateNote(p, a.id, { title: 'Dopis z Prahy' });
  const changed = renameLinks(p, a.id, 'Dopis', 'Dopis z Prahy', 'now');
  eq('renamed: links to the old name rewritten, others untouched', [changed, researchOf(p).notes.find((n) => n.id === c.id)!.text, researchOf(p).notes.find((n) => n.id === d.id)!.text], [[c.id], 'Viz [[Dopis z Prahy]], [[Dopis z Prahy]] i [[Jiný]].', 'Nic.']);
  eq('…the changed note is stamped', researchOf(p).notes.find((n) => n.id === c.id)!.updated, 'now');
  // Two notes of one name: renaming the second one changes nothing (the links meant the first).
  const q = project();
  addNote(q, { title: 'Dopis' });
  const second = addNote(q, { title: 'Dopis' });
  const e = addNote(q, { title: 'E', text: '[[Dopis]]' });
  updateNote(q, second.id, { title: 'Jiný dopis' });
  eq('renaming the second of two notes of one name: links stay', [renameLinks(q, second.id, 'Dopis', 'Jiný dopis'), researchOf(q).notes.find((n) => n.id === e.id)!.text], [[], '[[Dopis]]']);
  // A later note of the same old name: the links meant this one – rewritten.
  const later = project();
  const first = addNote(later, { title: 'Dopis' });
  addNote(later, { title: 'Dopis' });
  const l = addNote(later, { title: 'L', text: '[[Dopis]]' });
  updateNote(later, first.id, { title: 'Dopis 1' });
  eq('renaming the first of two notes of one name: links follow it', [renameLinks(later, first.id, 'Dopis', 'Dopis 1').length, researchOf(later).notes.find((n) => n.id === l.id)!.text], [1, '[[Dopis 1]]']);
  // A template renamed: never (links never meant it).
  const tq = project();
  const tp = addNote(tq, { title: 'Šablona', tpl: true });
  addNote(tq, { title: 'M', text: '[[Šablona]]' });
  updateNote(tq, tp.id, { title: 'Jiná' });
  eq('renaming a template rewrites nothing', renameLinks(tq, tp.id, 'Šablona', 'Jiná'), []);
  // A text at its limit keeps its link (never cut).
  const full = project();
  const f = addNote(full, { title: 'A' });
  const g = addNote(full, { title: 'G', text: `[[A]]${'x'.repeat(RNOTE_TEXT_MAX - 5)}` });
  eq('a text the longer name would push over the limit: kept', [renameLinks(full, f.id, 'A', 'Delší název'), researchOf(full).notes.find((n) => n.id === g.id)!.text.startsWith('[[A]]')], [[], true]);
  // One step of Zpět with the title (the workspace joins them).
  const h = project();
  const x = addNote(h, { title: 'Stará' });
  addNote(h, { title: 'Y', text: '[[Stará]]' });
  // The clock moves past the typing pause: only `join` keeps the links in the title's step.
  let clock = 0;
  const hist = new ResearchHistory(() => (clock += 5000));
  let before = researchEntries(h);
  updateNote(h, x.id, { title: 'Nová' });
  hist.record(before, h, `title:${x.id}`);
  before = researchEntries(h);
  renameLinks(h, x.id, 'Stará', 'Nová');
  hist.record(before, h, `title:${x.id}`, true);
  hist.undo(h);
  eq('one Zpět: the title and the rewritten links back', researchOf(h).notes.map((n) => n.title + '|' + n.text), ['Stará|', 'Y|[[Stará]]']);
}

// ---- a shared project's rename (D-176): only the note changes, its former titles keep the links
{
  const p = project();
  const a = addNote(p, { title: 'Dopis' });
  const c = addNote(p, { title: 'C', text: 'Viz [[dopis]].' });
  const before = JSON.stringify(researchOf(p).notes.find((n) => n.id === c.id));
  updateNote(p, a.id, { title: 'Dopis z Prahy' });
  eq('former title kept, newest first; no other note touched', [rememberName(p, a.id, 'Dopis', 'now'), researchOf(p).notes.find((n) => n.id === a.id)!.aka, JSON.stringify(researchOf(p).notes.find((n) => n.id === c.id)) === before], [true, ['Dopis'], true]);
  eq('…the old link leads to it, as a backlink too', [linkResolver(p)('Dopis'), textBacklinks(p, 'note', a.id).map((n) => n.id)], [{ k: 'note', id: a.id }, [c.id]]);
  updateNote(p, a.id, { title: 'Dopis' });
  rememberName(p, a.id, 'Dopis z Prahy');
  eq('renamed back: the title is not a former title', researchOf(p).notes.find((n) => n.id === a.id)!.aka, ['Dopis z Prahy']);
  const b = addNote(p, { title: 'Dopis z Prahy' });
  eq('a title wins over another note’s former title', linkResolver(p)('dopis z prahy'), { k: 'note', id: b.id });
  const d = addNote(p, { title: 'D', aka: ['Stará'] });
  const e = addNote(p, { title: 'E', aka: ['Stará'] });
  eq('two notes with one former title: the first in the list (the same on every device)', [linkResolver(p)('Stará'), e.id !== d.id], [{ k: 'note', id: d.id }, true]);
  const many = addNote(p, { title: 'X0' });
  for (let i = 1; i <= RNOTE_AKA_MAX + 3; i++) {
    updateNote(p, many.id, { title: `X${i}` });
    rememberName(p, many.id, `X${i - 1}`);
  }
  const aka = researchOf(p).notes.find((n) => n.id === many.id)!.aka!;
  eq('at most RNOTE_AKA_MAX former titles, newest first', [aka.length, aka[0]], [RNOTE_AKA_MAX, `X${RNOTE_AKA_MAX + 2}`]);
  const t = addNote(p, { title: 'Šablona', tpl: true });
  eq('a template keeps no former titles; nothing to keep for the same name', [rememberName(p, t.id, 'Jiná'), rememberName(p, a.id, ' dopis ')], [false, false]);
  eq('validation keeps former titles (unique, at most 10), drops junk', [cleanResearchNote(note('z', { aka: ['A', 'a', ' ', 'B'] }))?.aka, cleanResearchNote({ ...note('y'), aka: 'A' } as never)?.aka, cleanResearchNote(note('x', { aka: Array.from({ length: 15 }, (_, i) => `n${i}`) }))?.aka?.length], [['A', 'B'], undefined, RNOTE_AKA_MAX]);
}

// ---- two clients of a shared project: one former title on two notes, the list reordered meanwhile –
// once the document is settled both resolve `[[Stará]]` to the same note (the shared order decides)
{
  const p = project();
  const d = addNote(p, { title: 'D' });
  const e = addNote(p, { title: 'E' });
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = a.read(project());
  const pb = b.read(project());
  // A: D renamed (keeps „Stará“); B at the same time: E renamed (keeps „Stará“) and moved before D.
  updateNote(pa, d.id, { title: 'D2' });
  rememberName(pa, d.id, 'Stará');
  updateNote(pb, e.id, { title: 'E2' });
  rememberName(pb, e.id, 'Stará');
  const nb = researchOf(pb).notes;
  nb.unshift(nb.splice(1, 1)[0]);
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(pa);
  const rb = b.read(pb);
  eq('two clients: the same order and the same target of [[Stará]]', [researchOf(ra).notes.map((n) => n.id), linkResolver(ra)('Stará')], [researchOf(rb).notes.map((n) => n.id), linkResolver(rb)('Stará')]);
  eq('…both former titles kept', [researchOf(ra).notes.find((n) => n.id === d.id)!.aka, researchOf(ra).notes.find((n) => n.id === e.id)!.aka], [['Stará'], ['Stará']]);
}

// ---- README in a shared project: the newest mark counts, another note is never rewritten
{
  const p = project();
  const a = addNote(p, { title: 'A' });
  const b = addNote(p, { title: 'B' });
  setReadme(p, a.id, true, true, '2026-01-01T00:00:00.000Z');
  const aRec = JSON.stringify(researchOf(p).notes.find((n) => n.id === a.id));
  setReadme(p, b.id, true, true, '2026-01-02T00:00:00.000Z');
  eq('shared: B marked later is the README; A’s record untouched', [readmeNote(p)?.id, JSON.stringify(researchOf(p).notes.find((n) => n.id === a.id)) === aRec], [b.id, true]);
  eq('…unmarking an older mark: nothing', setReadme(p, a.id, false, true, '2026-01-03T00:00:00.000Z'), false);
  setReadme(p, b.id, false, true, '2026-01-03T00:00:00.000Z');
  eq('…unmarking the README: none (A’s older mark does not come back)', readmeNote(p), undefined);
  setReadme(p, a.id, true, true, '2026-01-04T00:00:00.000Z');
  eq('…marked again: it counts', readmeNote(p)?.id, a.id);
  const q = project();
  addNote(q, { title: 'Stará 1', readme: true });
  const s2 = addNote(q, { title: 'Stará 2', readme: true });
  eq('marks without a time (two devices at once): the first in the list', readmeNote(q)?.title, 'Stará 1');
  setReadme(q, s2.id, true, false);
  eq('not shared: the other marks are cleared', researchOf(q).notes.map((n) => !!n.readme), [false, true]);
}

// ---- visited notes (Alt+← / Alt+→), kept on the device
{
  const v = new VisitHistory();
  const all = new Set(['a', 'b', 'c', 'd']);
  const ok = (id: string) => all.has(id);
  for (const id of ['a', 'b', 'c']) v.visit(id);
  v.visit('c');
  eq('back, back, forward', [v.goBack(ok), v.goBack(ok), v.goForward(ok)], ['b', 'a', 'b']);
  v.visit('d');
  eq('a new visit drops the forward list', [v.canForward(ok), v.goBack(ok)], [false, 'b']);
  all.delete('a');
  eq('deleted notes are skipped; nothing more = null', [v.goBack(ok), v.canBack(ok)], [null, false]);
  const w = VisitHistory.load(JSON.parse(JSON.stringify(v.save())));
  eq('restored after a restart', [w.current, w.goForward(() => true)], ['b', 'd']);
  const long = new VisitHistory();
  for (let i = 0; i < VISITS_MAX + 20; i++) long.visit(`n${i}`);
  eq('at most VISITS_MAX back', long.save().b.length, VISITS_MAX);
  eq('damaged data: an empty history', [VisitHistory.load('x').current, VisitHistory.load({ b: [1, 'a'], c: 5 }).save()], [null, { b: ['a'], f: [], c: null }]);
  // After a crash the newest visit may lead to a note the project file never got (#501).
  const there = (id: string) => id === 'a' || id === 'b';
  const r = VisitHistory.load({ b: ['a', 'b', 'x'], f: [], c: 'y' });
  eq('resume: the last visited note still there (the gone ones dropped)', [r.resume(there), r.current, r.goBack(there)], ['b', 'b', 'a']);
  eq('resume: the current one when it is there', VisitHistory.load({ b: ['a'], f: [], c: 'b' }).resume(there), 'b');
  eq('resume: none left = null', [VisitHistory.load({ b: ['x'], f: [], c: 'y' }).resume(there), VisitHistory.load(null).resume(there)], [null, null]);
}

// ---- kinds and the filter, templates, the README
{
  const p = project();
  const r = addNote(p, { title: 'Rešerše bez druhu' });
  const ch = addNote(p, { title: 'Hana', kind: 'character' });
  const t = saveAsTemplate(p, ch.id)!;
  eq('kinds: missing = research; every kind has a label', [noteKindOf(r), noteKindOf(ch), NOTE_KINDS.every((k) => !!k.label && !!k.plural)], ['research', 'character', true]);
  eq('the filter: all (no templates), by kind, research = without a kind, templates', [titles(filterNotes(p, '', 'all')), titles(filterNotes(p, '', 'character')), titles(filterNotes(p, '', 'research')), titles(filterNotes(p, '', 'tpl'))], [['Rešerše bez druhu', 'Hana'], ['Hana'], ['Rešerše bez druhu'], ['Hana']]);
  eq('a saved template: a copy of title, text and kind, marked', [t.tpl, t.kind, t.id !== ch.id, noteKindLabel(t)], [true, 'character', true, 'Šablona · Postava']);
  eq('a template is not saved as a template again', saveAsTemplate(p, t.id), null);
  const made = addFromTemplate(p, { title: t.title, text: t.text, kind: t.kind })!;
  eq('a note from a template: a note (not a template) of its kind', [made.tpl, made.kind, made.title], [undefined, 'character', 'Hana']);
  eq('built-in templates: names, every one with text; the character one has the kind', [NOTE_TEMPLATES.every((x) => !!x.name && !!x.text), NOTE_TEMPLATES.find((x) => x.kind === 'character')?.text.includes('# ')], [true, true]);
  eq('the README: one per project', [setReadme(p, r.id, true), readmeNote(p)?.id], [true, r.id]);
  const stamp = researchOf(p).notes.find((n) => n.id === r.id)!.updated;
  setReadme(p, ch.id, true);
  eq('…set on another: moved, the first one keeps its stamp', [readmeNote(p)?.id, researchOf(p).notes.find((n) => n.id === r.id)!.readme, researchOf(p).notes.find((n) => n.id === r.id)!.updated], [ch.id, undefined, stamp]);
  eq('…never a template', [setReadme(p, t.id, true), readmeNote(p)?.id], [false, ch.id]);
  eq('…off', [setReadme(p, ch.id, false), readmeNote(p)], [true, undefined]);
  eq('README due: content and a stamp not seen here', [readmeDue({ title: 'R', text: '', updated: 'a' }, undefined), readmeDue({ title: 'R', text: '', updated: 'a' }, 'a'), readmeDue({ title: ' ', text: '', updated: 'b' }, 'a'), readmeDue(undefined, undefined)], [true, false, false, false]);
}

// ---- the new fields kept: validation, a restart, the shared document, file merges
{
  eq('validation keeps kind, template, README; drops unknown values', [cleanResearchNote(note('a', { kind: 'location', readme: true })), cleanResearchNote({ ...note('b'), kind: 'xyz', tpl: 'yes', readme: 1 } as never)], [note('a', { kind: 'location', readme: true }), note('b')]);
  eq('…a template is never the README', cleanResearchNote(note('c', { tpl: true, readme: true })), note('c', { tpl: true }));
  const p = project();
  addNote(p, { title: 'Hana', kind: 'character', readme: true });
  addNote(p, { title: 'Šablona', tpl: true, kind: 'location' });
  addNote(p, { title: 'Stará' });
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('a restart: the file read back with kinds, template and README', researchOf(back).notes.map((n) => [n.title, n.kind, n.tpl, n.readme]), researchOf(p).notes.map((n) => [n.title, n.kind, n.tpl, n.readme]));
  const old = clone(p);
  for (const n of old.research!.notes) delete (n as Partial<ResearchNote>).kind;
  eq('an older file (no kinds): opens, notes are research', researchOf(normalizeProject(old)).notes.map((n) => noteKindOf(n)), ['research', 'research', 'research']);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('the shared document: the fields arrive', researchOf(got).notes.map((n) => [n.kind, n.tpl, n.readme]), researchOf(p).notes.map((n) => [n.kind, n.tpl, n.readme]));
  const q = clone(got);
  q.research!.notes[2].kind = 'general';
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…a collaborator’s change of the kind arrives', researchOf(a.read(p)).notes[2].kind, 'general');
  const base = clone(p);
  base.rev = { updatedAt: 1, version: 1, lv: 11, rw: 11 };
  const local = clone(base);
  const remote = clone(base);
  local.research!.notes[2].kind = 'location';
  remote.research!.notes[2].text = 'Jejich text';
  remote.research!.notes[1].aka = ['Dřívější'];
  delete remote.research!.notes[0].readme;
  const m = merge3(base, local, remote).project;
  eq('a file merge: the kind from here, the text, the README off and a former title from there', [researchOf(m).notes[2].kind, researchOf(m).notes[2].text, researchOf(m).notes[0].readme, researchOf(m).notes[1].aka], ['location', 'Jejich text', undefined, ['Dřívější']]);
}

// ---- what the device remembers (never in the project)
{
  setNoteMemo('test:proj', { readme: 'x' }, 1);
  setNoteMemo('test:proj', { visits: { b: [], f: [], c: 'n1' } }, 2);
  eq('per project, merged', [noteMemo('test:proj').readme, noteMemo('test:proj').visits], ['x', { b: [], f: [], c: 'n1' }]);
  for (let i = 0; i < NOTE_MEMO_MAX + 5; i++) setNoteMemo(`test:p${i}`, { readme: 'r' }, 10 + i);
  eq('at most NOTE_MEMO_MAX projects, the oldest dropped', [Object.keys(JSON.parse(localStorage.getItem('aidraft.noteMemo')!)).length, noteMemo('test:proj')], [NOTE_MEMO_MAX, {}]);
  localStorage.setItem('aidraft.noteMemo', '{"test:bad": null, "x": 5}');
  setNoteMemo('test:ok', { readme: 'r' }, 1);
  eq('damaged memory: a write still works', [noteMemo('test:ok').readme, noteMemo('test:bad')], ['r', {}]);
  localStorage.setItem('aidraft.noteMemo', JSON.stringify(Object.fromEntries(Array.from({ length: NOTE_MEMO_MAX + 2 }, (_, i) => [`test:n${i}`, { at: i === 0 ? 'x' : i }]))));
  setNoteMemo('test:new', { readme: 'r' }, 1000);
  eq('a non-numeric stamp is the oldest (dropped first)', [noteMemo('test:n0'), noteMemo('test:new').readme], [{}, 'r']);
  localStorage.setItem('aidraft.noteMemo', 'not json');
  eq('…unreadable: empty', noteMemo('test:ok'), {});
  localStorage.removeItem('aidraft.noteMemo');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
