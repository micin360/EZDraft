// Assignments, statuses and tasks (#348, D-174): validation, people and „mine“, marks of the script, scenes,
// cards, acts and sequences, statuses and tasks, filters, Zpět / Znovu of the section (also with a collaborator's
// change) and of the Beat Board, nothing lost after a restart, older files opened without loss, the shared
// document (also an unknown / partial section), file merges, the conflict list's labels and the Hub's memory.
import * as Y from 'yjs';
import {
  addStatus,
  addSuggestedStatuses,
  addTask,
  applyWorkStep,
  boardMark,
  deleteStatus,
  deleteTask,
  editStatus,
  editTask,
  editWork,
  ensureWork,
  filterTasks,
  initials,
  isMine,
  knownPeople,
  moveStatus,
  moveTask,
  overdue,
  passesStatus,
  pickStatus,
  personKey,
  personOf,
  samePerson,
  sceneMark,
  scriptMark,
  setBoardMark,
  setWorkMark,
  statusOf,
  statusUses,
  workOf,
  type WorkStep,
} from '../src/work';
import { actKey, cardKey, cleanDue, cleanMark, cleanPerson, cleanTask, cleanWork, sceneKey, seqKey, WORK_NAME_MAX, WORK_STATUSES_MAX, WORK_TASKS_MAX, workPartial } from '../src/workdata';
import { BoardHistory, boardEntries } from '../src/boardhistory';
import { beatsWithWork, highlightSet } from '../src/beatscenes';
import { LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { placeLabel } from '../src/conflicts';
import { statusItems, type WorkUi } from '../src/workmenus';
import type { MenuItem } from '../src/contextmenu';
import { HUB_STATUS_MAX, hubStatusNames, parseHubStatus, withHubStatus } from '../src/hubstatus';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Object keys in a fixed order (stored marks are sorted; insertion order is not data). */
const sorted = <T extends object>(x: T | undefined): T | undefined => x && (Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as T);
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const restart = (p: Project): Project => normalizeProject(JSON.parse(JSON.stringify(p)));

function project(): Project {
  const p = newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Ráno.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.')]);
  p.beatBoard.beats.push(
    { id: 'b1', title: 'Dopis', text: '', color: '', laneId: p.beatBoard.lanes[0].id, start: 0, length: 4, comments: [] },
    { id: 'b2', title: 'Les', text: '', color: '', laneId: p.beatBoard.lanes[0].id, start: 5, length: 4, comments: [] },
  );
  p.beatBoard.canvas.seq = { q1: { a: p.beatBoard.acts[0].id, s: 0, l: 5, n: 'Úvod' } };
  return p;
}
const JANA = { n: 'Jana Nováková', u: 'uidJana' };
const PETR = { n: 'Petr' };

// ---- validation
{
  eq('a person: name and uid', cleanPerson({ n: '  Jana  ', u: 'abc_1-2' }), { n: 'Jana', u: 'abc_1-2' });
  eq('a person: a bad uid is dropped, no name = none', [cleanPerson({ n: 'X', u: 'a/b' }), cleanPerson({ n: ' ', u: 'abc' })], [{ n: 'X' }, null]);
  eq('a person: name cut to the limit, invisible characters out', cleanPerson({ n: 'a\u200Bb' + 'x'.repeat(200) })!.n.length, WORK_NAME_MAX);
  eq('a mark: empty = none; unknown fields dropped', [cleanMark({}), cleanMark({ a: { n: 'J' }, s: 'st1', z: 1 })], [null, { a: { n: 'J' }, s: 'st1' }]);
  eq('a due date: real dates only', [cleanDue('2026-02-28'), cleanDue('2026-02-30'), cleanDue('28.2.2026')], ['2026-02-28', '', '']);
  eq('a task: valid fields kept, bad ones dropped', cleanTask({ id: 't', text: ' Napsat ', done: 'yes', due: 'x', ref: { k: 'scene', id: 's1' }, created: '2026-12-22T10:00:00.000Z', a: { n: 'P' } }), {
    id: 't',
    text: 'Napsat',
    created: '2026-12-22T10:00:00.000Z',
    a: { n: 'P' },
    ref: { k: 'scene', id: 's1' },
  });
  eq('the section: unknown stays unknown', cleanWork(undefined), undefined);
  const w = cleanWork({ statuses: [{ id: 'x', name: 'A', color: '#ABCDEF' }, { id: 'x', name: 'dup' }, { id: '', name: 'no id' }], marks: { p: { s: 'x' }, 's:s1': { a: { n: 'J' } }, 'c:b1': { s: 'x' }, '__proto__': {} }, tasks: [{ id: 't', text: 'a', created: 'bad' }] });
  eq('the section: statuses deduplicated, colour normalised, board keys refused here', w, { statuses: [{ id: 'x', name: 'A', color: '#abcdef' }], marks: { p: { s: 'x' }, 's:s1': { a: { n: 'J' } } }, tasks: [{ id: 't', text: 'a', created: '' }] });
  eq('the section: idempotent', cleanWork(w), w);
  const many = cleanWork({ tasks: Array.from({ length: WORK_TASKS_MAX + 5 }, (_, i) => ({ id: `t${i}`, text: 'x' })) })!;
  eq('the section: at most WORK_TASKS_MAX tasks', many.tasks.length, WORK_TASKS_MAX);
}

// ---- people and „mine“
{
  eq('the same person by the account even with another name', samePerson({ n: 'Jana', u: 'u1' }, { n: 'J. N.', u: 'u1' }), true);
  eq('two people of one name with accounts are two', samePerson({ n: 'Jana', u: 'u1' }, { n: 'Jana', u: 'u2' }), false);
  eq('without an account: by the name (case, spaces)', samePerson({ n: 'jana  nováková' }, { n: 'Jana Nováková', u: 'u1' }), true);
  eq('mine: nothing when I have no name', [isMine(PETR, null), isMine(PETR, personOf('petr'))], [false, true]);
  eq('initials', [initials('Jana Nováková'), initials('Petr'), initials('')], ['JN', 'PE', '']);
  const p = project();
  ensureWork(p);
  setWorkMark(p.work!, sceneKey('s1'), { a: { n: 'Petr' } });
  setBoardMark(p.beatBoard, cardKey('b1'), { a: JANA });
  p.notes.push({ id: 'n', blockId: 'a1', start: 0, end: 1, quote: 'R', tag: 't', text: 'x', author: 'Eva', created: '', draft: '', resolved: false, replies: [{ id: 'r', author: 'Jana Nováková', text: 'y', created: '' }] } as never);
  const people = knownPeople(p, personOf('Jana Nováková', 'uidJana'), [[{ n: 'Karel', u: 'k' }]]);
  eq('known people: me first, connected, assigned, authors – each once', people.map((x) => x.n), ['Jana Nováková', 'Karel', 'Petr', 'Eva']);
  eq('person keys', [personKey(JANA), personKey(PETR)], ['u:uidJana', 'n:petr']);
}

// ---- marks, statuses, tasks
{
  const p = project();
  delete p.work;
  const w = ensureWork(p);
  eq('an unknown section made known is partial (its pushes never delete)', workPartial.has(p), true);
  const st = addStatus(w, 'K revizi', '#3e8ef7');
  const done = addStatus(w, 'Hotovo', '#2fbf71');
  eq('statuses in order', w.statuses.map((s) => s.name), ['K revizi', 'Hotovo']);
  eq('script mark', [setWorkMark(w, 'p', { s: st }), scriptMark(p)], [true, { s: st }]);
  eq('the same again changes nothing', setWorkMark(w, 'p', { s: st }), false);
  setWorkMark(w, sceneKey('s1'), { a: JANA, s: done });
  setWorkMark(w, sceneKey('s1'), { a: null });
  eq('scene mark: person removed, status kept', sceneMark(p, 's1'), { s: done });
  setWorkMark(w, sceneKey('s1'), { s: '' });
  eq('an empty mark is not stored', 's:s1' in w.marks, false);
  eq('board marks: card, act, sequence', [setBoardMark(p.beatBoard, cardKey('b1'), { a: JANA, s: st }), setBoardMark(p.beatBoard, actKey(p.beatBoard.acts[0].id), { s: done }), setBoardMark(p.beatBoard, seqKey('q1'), { a: PETR })], [true, true, true]);
  eq('status uses (script, card, act)', statusUses(p, st) + statusUses(p, done), 3);
  eq('filter by status', [passesStatus(w, boardMark(p.beatBoard, cardKey('b1')), st), passesStatus(w, boardMark(p.beatBoard, cardKey('b2')), st), passesStatus(w, boardMark(p.beatBoard, cardKey('b2')), '-'), passesStatus(w, undefined, '')], [true, false, true, true]);
  // Deleting a status: the marks keep its id (shown as nothing, „Bez stavu“ filter shows them).
  deleteStatus(w, done);
  eq('a deleted status counts as none', [passesStatus(w, boardMark(p.beatBoard, actKey(p.beatBoard.acts[0].id)), '-'), boardMark(p.beatBoard, actKey(p.beatBoard.acts[0].id))?.s], [true, done]);
  eq('move a status', [moveStatus(w, st, -1), moveStatus(w, st, 1)], [false, false]);
  // Tasks
  const t1 = addTask(w, { text: 'Přepsat scénu 1', a: JANA, ref: { k: 'scene', id: 's1' }, now: '2026-12-22T09:00:00.000Z', by: 'Jana Nováková' });
  const t2 = addTask(w, { text: 'Dopsat konec', due: '2026-12-01' });
  eq('an empty task is not added', addTask(w, { text: '   ' }), '');
  eq('new tasks first', w.tasks.map((t) => t.id), [t2, t1]);
  eq('edit: done, text; an empty text refused', [editTask(w, t1, { done: true }), editTask(w, t1, { text: ' ' }), editTask(w, t1, { text: 'Přepsat scénu 1 znovu' })], [true, false, true]);
  eq('filters', [filterTasks(w.tasks, 'mine', JANA).map((t) => t.id), filterTasks(w.tasks, 'open', null).map((t) => t.id), filterTasks(w.tasks, 'done', null).map((t) => t.id)], [[t1], [t2], [t1]]);
  eq('overdue only when not done', [overdue(w.tasks[0], '2026-12-22'), overdue(w.tasks[1], '2026-12-22')], [true, false]);
  eq('move and delete a task', [moveTask(w, t1, -1), w.tasks[0].id, deleteTask(w, t2), w.tasks.length], [true, t1, true, 1]);
  // Restart: nothing lost (the file as saved and read again).
  const back = restart(p);
  eq('after a restart: the section and the board marks are the same', [back.work, sorted(back.beatBoard.canvas.work)], [p.work, sorted(p.beatBoard.canvas.work)]);
}

// ---- older files open without loss; marks of items that are gone are dropped when read
{
  const old = clone(project()) as Partial<Project>;
  delete old.work;
  delete (old.beatBoard!.canvas as { work?: unknown }).work;
  const p = normalizeProject(old);
  eq('a file without the section: unknown, nothing else changes', [p.work, p.beatBoard.canvas.work, p.beatBoard.beats.length], [undefined, undefined, 2]);
  const q = project();
  q.beatBoard.canvas.work = { 'c:b1': { s: 'x' }, 'c:gone': { s: 'x' }, 'q:q1': { s: 'x' }, 'q:nope': { s: 'x' }, 'z:1': { s: 'x' } };
  eq('board marks only for items that exist', Object.keys(normalizeProject(clone(q)).beatBoard.canvas.work!).sort(), ['c:b1', 'q:q1']);
}

// ---- Zpět / Znovu of the section (editor history sides)
{
  const p = project();
  const s1 = editWork(p, (w) => addStatus(w, 'K revizi', '#3e8ef7'))!;
  const id = p.work!.statuses[0].id;
  const s2 = editWork(p, (w) => setWorkMark(w, 'p', { s: id }))!;
  const s3 = editWork(p, (w) => addTask(w, { text: 'A' }))!;
  const tid = p.work!.tasks[0].id;
  eq('nothing changed = no step', editWork(p, (w) => setWorkMark(w, 'p', { s: id })), null);
  eq('undo the task, the mark, the status', [applyWorkStep(p, s3, 'undo'), applyWorkStep(p, s2, 'undo'), applyWorkStep(p, s1, 'undo'), workOf(p)], ['applied', 'applied', 'applied', { statuses: [], marks: {}, tasks: [] }]);
  eq('redo all', [applyWorkStep(p, s1, 'redo'), applyWorkStep(p, s2, 'redo'), applyWorkStep(p, s3, 'redo'), workOf(p).tasks[0].id, scriptMark(p)], ['applied', 'applied', 'applied', tid, { s: id }]);
  eq('redo again = already so', applyWorkStep(p, s3, 'redo'), 'noop');
  // A collaborator edits the task meanwhile: undoing its creation is skipped (never deletes their work).
  editTask(p.work!, tid, { text: 'A – kolega' });
  eq('a collaborator changed the entry: skipped, nothing changed', [applyWorkStep(p, s3, 'undo'), workOf(p).tasks[0].text], ['skipped', 'A – kolega']);
  // Order: a step moving a task is rebased onto a collaborator's added task.
  const t2 = addTask(p.work!, { text: 'B' });
  const mv = editWork(p, (w) => moveTask(w, tid, -1))!;
  addTask(p.work!, { text: 'C (kolega)' });
  eq('undo a move with a collaborator’s task added', [applyWorkStep(p, mv, 'undo'), workOf(p).tasks.map((t) => t.text)], ['applied', ['C (kolega)', 'B', 'A – kolega']]);
  void t2;
  // Deleting a status and undoing it brings it back to its place.
  addStatus(p.work!, 'Hotovo', '#2fbf71');
  const del = editWork(p, (w) => deleteStatus(w, id))!;
  eq('undo a deleted status: back in its place', [applyWorkStep(p, del, 'undo'), workOf(p).statuses.map((s) => s.name)], ['applied', ['K revizi', 'Hotovo']]);
  // Renaming (no order in the step): undo and redo keep the status in its place (G4).
  addStatus(p.work!, 'Třetí', '#123456');
  const ren = editWork(p, (w) => editStatus(w, id, { name: 'Ke kontrole' }))!;
  eq('undo / redo a rename: the status keeps its place', [applyWorkStep(p, ren, 'undo'), workOf(p).statuses.map((s) => s.name), applyWorkStep(p, ren, 'redo'), workOf(p).statuses.map((s) => s.name)], ['applied', ['K revizi', 'Hotovo', 'Třetí'], 'applied', ['Ke kontrole', 'Hotovo', 'Třetí']]);
}

// ---- a suggested status picked in a menu: added with the mark in one step; full lists refuse
{
  const p = project();
  delete p.work;
  const one = editWork(p, (w) => setWorkMark(w, 'p', { s: pickStatus(w, { name: 'Hotovo', color: '#2fbf71' }) }))!;
  const id = workOf(p).statuses[0]?.id;
  eq('a suggested status and the mark: one step', [workOf(p).statuses.length, scriptMark(p), applyWorkStep(p, one, 'undo'), workOf(p).statuses.length, scriptMark(p)], [1, { s: id }, 'applied', 0, undefined]);
  eq('an existing status is picked as is', pickStatus(workOf(p), 'stX'), 'stX');
  const w = workOf(p);
  while (w.statuses.length < WORK_STATUSES_MAX) addStatus(w, `S${w.statuses.length}`, '#000000');
  eq('statuses full: none added', [addStatus(w, 'Navíc', '#000000'), pickStatus(w, { name: 'Navíc', color: '#000000' }), w.statuses.length], ['', '', WORK_STATUSES_MAX]);
  while (w.tasks.length < WORK_TASKS_MAX) addTask(w, { text: 'T' });
  eq('tasks full: none added', [addTask(w, { text: 'Navíc' }), w.tasks.length], ['', WORK_TASKS_MAX]);
}

// ---- Zpět / Znovu on the Beat Board (marks of cards, acts, sequences)
{
  const p = project();
  const b = p.beatBoard;
  const h = new BoardHistory();
  h.reset(boardEntries(b));
  h.record();
  setBoardMark(b, cardKey('b1'), { a: JANA });
  setBoardMark(b, actKey(b.acts[0].id), { s: 'st' });
  h.commit(boardEntries(b));
  eq('one step for marks of several items', h.canUndo, true);
  h.undo(b);
  eq('undone', b.canvas.work, {});
  h.redo(b);
  eq('redone', [boardMark(b, cardKey('b1')), boardMark(b, actKey(b.acts[0].id))], [{ a: JANA }, { s: 'st' }]);
  // Deleting a card takes its mark along; undoing the deletion brings it back.
  h.record();
  b.beats = b.beats.filter((x) => x.id !== 'b1');
  delete b.canvas.work!['c:b1'];
  h.commit(boardEntries(b));
  h.undo(b);
  eq('undoing a card deletion brings its mark back', [b.beats.some((x) => x.id === 'b1'), boardMark(b, cardKey('b1'))], [true, { a: JANA }]);
  // The canvas lock freezes marks too (the shared section may hold more – D-090).
  h.record();
  setBoardMark(b, cardKey('b2'), { s: 'st' });
  h.commit(boardEntries(b));
  eq('a frozen canvas refuses undoing a mark', h.undo(b, (k) => /^(pos|type|link|scn|chr|seq|tag|wrk):/.test(k))?.refused, true);
}

// ---- Beat Board without statuses: „Přidat navržené stavy“ (editor's step), then the pick (canvas' step) – two
// actions, each one Zpět (owner's decision 2026-12-22, variant b)
{
  const p = project();
  delete p.work;
  const b = p.beatBoard;
  const editorSteps: WorkStep[] = []; // the editor's history (its side steps)
  const ui: WorkUi = {
    work: () => workOf(p),
    me: () => null,
    people: () => [],
    askName: () => Promise.resolve(null),
    setMyName: () => {},
    addSuggested: () => {
      const st = editWork(p, (w) => addSuggestedStatuses(w));
      if (st) editorSteps.push(st);
      return !!st;
    },
    manageStatuses: () => {},
  };
  const picked: unknown[] = [];
  const labels = (items: MenuItem[]) => items.filter((i) => !i.separator).map((i) => i.label);
  const first = statusItems(ui, undefined, (c) => picked.push(c), true);
  eq('board menu without statuses: one item adds the suggested ones, none to pick yet', labels(first), ['Přidat navržené stavy (Rozpracováno, K revizi, Hotovo)', '✓ Bez stavu', 'Upravit stavy…']);
  first[0].action!();
  eq('… it adds them (one editor step), picks nothing', [workOf(p).statuses.map((s) => s.name), editorSteps.length, picked, b.canvas.work], [['Rozpracováno', 'K revizi', 'Hotovo'], 1, [], {}]);
  // The menu now offers them; picking one is a step of the canvas' history.
  const h = new BoardHistory();
  h.reset(boardEntries(b));
  const second = statusItems(ui, undefined, (c) => {
    h.record();
    setBoardMark(b, cardKey('b1'), { s: c as string });
    h.commit(boardEntries(b));
  }, true);
  eq('then the statuses to pick', labels(second).slice(0, 3), ['Rozpracováno', 'K revizi', 'Hotovo']);
  second[1].action!();
  const kRevizi = workOf(p).statuses[1].id;
  eq('the pick marks the card', boardMark(b, cardKey('b1')), { s: kRevizi });
  h.undo(b);
  eq('Zpět on the board: the mark goes, the statuses stay', [boardMark(b, cardKey('b1')), workOf(p).statuses.length], [undefined, 3]);
  h.redo(b);
  eq('Znovu on the board: the mark is back', boardMark(b, cardKey('b1')), { s: kRevizi });
  h.undo(b);
  eq('Zpět in the editor: the added statuses go (one step)', [applyWorkStep(p, editorSteps[0], 'undo'), workOf(p).statuses.length], ['applied', 0]);
  eq('Znovu in the editor: they are back', [applyWorkStep(p, editorSteps[0], 'redo'), workOf(p).statuses.map((s) => s.id)[1]], ['applied', kRevizi]);
  // Elsewhere (the section's own marks) a suggested status is still picked directly – one step with its mark.
  const direct: unknown[] = [];
  const q = project();
  delete q.work;
  const ui2: WorkUi = { ...ui, work: () => workOf(q) };
  const items = statusItems(ui2, undefined, (c) => direct.push(c));
  items[2].action!();
  eq('outside the board: the suggestions themselves to pick', [labels(items).slice(0, 3), direct], [['Rozpracováno (navržený)', 'K revizi (navržený)', 'Hotovo (navržený)'], [{ name: 'Hotovo', color: '#2fbf71' }]]);
}

// ---- Zpět of adding a sequence (or an act) a collaborator has assigned meanwhile: kept with its mark (G4, D-057)
{
  const p = project();
  const b = p.beatBoard;
  const act = b.acts[0].id;
  const h = new BoardHistory();
  h.reset(boardEntries(b));
  h.record();
  b.canvas.seq!.q2 = { a: act, s: 6, l: 3, n: 'Nová' };
  h.commit(boardEntries(b));
  setBoardMark(b, seqKey('q2'), { a: PETR, s: 'st' }); // the collaborator
  h.undo(b);
  eq('the sequence and the collaborator’s mark stay', ['q2' in b.canvas.seq!, boardMark(b, seqKey('q2'))], [true, { a: PETR, s: 'st' }]);
  // An act added in one step with its sequence; the collaborator marks the sequence: the act stays too.
  const h2 = new BoardHistory();
  h2.reset(boardEntries(b));
  h2.record();
  b.acts.push({ ...b.acts[0], id: 'actN', name: 'Nový akt' });
  b.canvas.seq!.q3 = { a: 'actN', s: 0, l: 2, n: 'V novém aktu' };
  h2.commit(boardEntries(b));
  setBoardMark(b, seqKey('q3'), { s: 'st' });
  h2.undo(b);
  eq('the act and its marked sequence stay', [b.acts.some((a) => a.id === 'actN'), 'q3' in b.canvas.seq!, boardMark(b, seqKey('q3'))], [true, true, { s: 'st' }]);
  // An act added in a step; the collaborator assigns the act itself: it stays with the mark.
  const h4 = new BoardHistory();
  h4.reset(boardEntries(b));
  h4.record();
  b.acts.push({ ...b.acts[0], id: 'actM', name: 'Označený akt' });
  h4.commit(boardEntries(b));
  setBoardMark(b, actKey('actM'), { a: JANA });
  h4.undo(b);
  eq('the act assigned by the collaborator stays', [b.acts.some((a) => a.id === 'actM'), boardMark(b, actKey('actM'))], [true, { a: JANA }]);
  // Without a collaborator's mark the undo goes through.
  const h3 = new BoardHistory();
  h3.reset(boardEntries(b));
  h3.record();
  b.canvas.seq!.q4 = { a: act, s: 9, l: 1, n: 'Bez značky' };
  h3.commit(boardEntries(b));
  h3.undo(b);
  eq('an unmarked sequence is undone', 'q4' in b.canvas.seq!, false);
}

// ---- highlight „mine“ and by status
{
  const p = project();
  setBoardMark(p.beatBoard, cardKey('b1'), { a: { n: 'Jana Nováková' }, s: 'st' });
  setBoardMark(p.beatBoard, cardKey('b2'), { a: { n: 'Petr', u: 'p' } });
  eq('mine: by the name when the card has no account', [...beatsWithWork(p.beatBoard, { kind: 'person', p: JANA, mine: true })], ['b1']);
  eq('by status', [...beatsWithWork(p.beatBoard, { kind: 'status', id: 'st' })], ['b1']);
  eq('highlight set', [...highlightSet(p.beatBoard, [], { kind: 'person', p: { n: 'Petr', u: 'p' } })!.ids], ['b2']);
}

// ---- the shared document
{
  const p = project();
  const w = ensureWork(p);
  workPartial.delete(p);
  const st = addStatus(w, 'K revizi', '#3e8ef7');
  setWorkMark(w, 'p', { s: st });
  setWorkMark(w, sceneKey('s1'), { a: JANA });
  addTask(w, { text: 'Úkol 1' });
  setBoardMark(p.beatBoard, cardKey('b1'), { a: JANA, s: st });
  const keys = [...projectEntries(p).keys()].filter((k) => /^(wst|wmark|wtask|word|bwork)\//.test(k)).map((k) => k.split('/')[0]);
  eq('entries: status, marks, task, places, card mark', [...new Set(keys)].sort(), ['bwork', 'wmark', 'word', 'wst', 'wtask']);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('read back', [got.work, got.beatBoard.canvas.work], [p.work, p.beatBoard.canvas.work]);
  // A collaborator adds a task and changes the script's status.
  const q = clone(got);
  addTask(q.work!, { text: 'Kolega' });
  setWorkMark(q.work!, 'p', { s: '' });
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  const seen = a.read(p);
  eq('a collaborator’s task (first) and status arrive', [seen.work!.tasks.map((t) => t.text), scriptMark(seen)], [['Kolega', 'Úkol 1'], undefined]);
  // A file without the section (from before it) deletes nothing.
  const old = clone(seen);
  delete old.work;
  delete old.beatBoard.canvas.work;
  a.pushData(old);
  const after = a.read(p);
  eq('an unknown section deletes nothing', [after.work!.tasks.length, after.beatBoard.canvas.work], [2, p.beatBoard.canvas.work]);
  // An older file without the board's marks: the first mark makes them known but partial – its push only adds (G4 of the gate:
  // no canvas lock for them, D-185).
  const older = clone(old);
  eq('an older file: no board marks', older.beatBoard.canvas.work, undefined);
  setBoardMark(older.beatBoard, cardKey('b2'), { a: PETR });
  a.pushData(older);
  eq('a mark made on an older file adds, deletes none of the shared ones', [a.doc.getMap('bwork').has('c:b1'), a.doc.getMap('bwork').has('c:b2')], [true, true]);
  // A partial section (first task made before the shared one was shown) only adds.
  const part = clone(old);
  ensureWork(part);
  addTask(part.work!, { text: 'Nový' });
  a.pushData(part);
  eq('a partial section adds, never deletes', a.read(p).work!.tasks.length, 3);
  // Deleting really deletes; deleting a card deletes its mark.
  const del = a.read(p);
  del.work!.tasks = del.work!.tasks.filter((t) => t.text !== 'Nový');
  del.beatBoard.beats = del.beatBoard.beats.filter((x) => x.id !== 'b1');
  a.pushData(del);
  eq('deleting a task and a card (with its mark)', [a.read(p).work!.tasks.length, a.doc.getMap('bwork').has('c:b1')], [2, false]);
  // A file without the board's marks deletes a card: its mark goes too (the other marks stay).
  setBoardMark(p.beatBoard, cardKey('b2'), { a: PETR });
  setBoardMark(p.beatBoard, seqKey('q1'), { s: st });
  a.pushData(p);
  const gone = a.read(p);
  delete gone.beatBoard.canvas.work;
  gone.beatBoard.beats = gone.beatBoard.beats.filter((x) => x.id !== 'b2');
  a.pushData(gone);
  eq('an unknown board section: a deleted card’s mark goes, others stay', [a.doc.getMap('bwork').has('c:b2'), a.doc.getMap('bwork').has('q:q1')], [false, true]);
}

// ---- two collaborators at once: one deletes a task while the other edits another one; marks of different fields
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
  ensureWork(start);
  workPartial.delete(start);
  for (const t of ['A', 'B', 'C', 'D']) addTask(start.work!, { text: t });
  const a = new SyncEngine('inline');
  const b = new SyncEngine('inline');
  const net = link(a, b);
  a.seed(start);
  net();
  const pa = a.read(start);
  const pb = b.read(project());
  const id = (p: Project, t: string) => p.work!.tasks.find((x) => x.text === t)!.id;
  deleteTask(pa.work!, id(pa, 'A'));
  moveTask(pa.work!, id(pa, 'D'), -1);
  editTask(pb.work!, id(pb, 'C'), { text: 'C – kolega' });
  a.pushData(pa);
  b.pushData(pb);
  net();
  eq('a deletion and a move by one keep the other’s edit', a.read(start).work!.tasks.map((t) => t.text), b.read(project()).work!.tasks.map((t) => t.text));
  eq('… and the edit is there', a.read(start).work!.tasks.some((t) => t.text === 'C – kolega'), true);
}

// ---- the suggested statuses added on two devices at the same time (#348): their own ids – no status twice,
// every pick kept (a shared project, then two copies of a file)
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
  ensureWork(start);
  workPartial.delete(start);
  const a = new SyncEngine('inline');
  const b = new SyncEngine('inline');
  const net = link(a, b);
  a.seed(start);
  net();
  const pa = a.read(start);
  const pb = b.read(project());
  // Offline at the same time: A adds them on the Beat Board and picks one for a card; B picks „Hotovo (navržený)“
  // for the script and adds the rest for another card.
  const addA = editWork(pa, (w) => addSuggestedStatuses(w))!;
  eq('A adds the suggested statuses (one step)', [!!addA, pa.work!.statuses.length], [true, 3]);
  const aReview = pa.work!.statuses.find((s) => s.name === 'K revizi')!.id;
  setBoardMark(pa.beatBoard, cardKey('b1'), { s: aReview });
  const bDone = pickStatus(pb.work!, { name: 'Hotovo', color: '#2fbf71' });
  setWorkMark(pb.work!, 'p', { s: bDone });
  eq('B: one more suggestion picked = the same status, not a second one', [pickStatus(pb.work!, { name: 'Hotovo', color: '#2fbf71' }), pb.work!.statuses.length], [bDone, 1]);
  const bWip = pickStatus(pb.work!, { name: 'Rozpracováno', color: '#f5a524' });
  setBoardMark(pb.beatBoard, cardKey('b2'), { s: bWip });
  a.pushData(pa);
  b.pushData(pb);
  net();
  for (const [who, p] of [['A', a.read(start)], ['B', b.read(project())]] as const) {
    const w = p.work!;
    eq(`${who}: each suggested status once`, w.statuses.map((s) => s.name).sort(), ['Hotovo', 'K revizi', 'Rozpracováno']);
    eq(`${who}: the same order on both devices`, w.statuses.map((s) => s.id), a.read(start).work!.statuses.map((s) => s.id));
    eq(`${who}: every pick kept and shown`, [statusOf(w, boardMark(p.beatBoard, cardKey('b1'))?.s)?.name, statusOf(w, boardMark(p.beatBoard, cardKey('b2'))?.s)?.name, statusOf(w, w.marks.p?.s)?.name], ['K revizi', 'Rozpracováno', 'Hotovo']);
  }
  eq('the shared document: each suggested status one item', [...a.doc.getMap('wst').keys()].sort(), ['st-sug-done', 'st-sug-review', 'st-sug-wip']);
  // Zpět of A's addition after B added the same ones (the same items now): they go on both devices – the marks
  // keep their ids (shown „Bez stavu“), the suggested statuses added again show them again (known, D-174).
  const pa2 = a.read(start);
  eq('A: Zpět of the addition', applyWorkStep(pa2, addA, 'undo'), 'applied');
  a.pushData(pa2);
  net();
  const pb2 = b.read(project());
  eq('… B: no statuses, its marks keep their ids', [pb2.work!.statuses.length, pb2.work!.marks.p?.s, boardMark(pb2.beatBoard, cardKey('b2'))?.s], [0, 'st-sug-done', 'st-sug-wip']);
  addSuggestedStatuses(pb2.work!);
  eq('… added again: B\'s picks shown again', [statusOf(pb2.work!, pb2.work!.marks.p?.s)?.name, statusOf(pb2.work!, boardMark(pb2.beatBoard, cardKey('b2'))?.s)?.name], ['Hotovo', 'Rozpracováno']);
  // Two copies of a file (merge of files): the same.
  const base = project();
  delete base.work;
  const local = clone(base);
  const remote = clone(base);
  addSuggestedStatuses(ensureWork(local));
  setBoardMark(local.beatBoard, cardKey('b1'), { s: local.work!.statuses[1].id });
  addSuggestedStatuses(ensureWork(remote));
  setBoardMark(remote.beatBoard, cardKey('b2'), { s: remote.work!.statuses[2].id });
  const m = merge3(base, local, remote).project;
  eq('files: each suggested status once, both picks shown, no conflict', [m.work!.statuses.map((s) => s.name), statusOf(m.work!, boardMark(m.beatBoard, cardKey('b1'))?.s)?.name, statusOf(m.work!, boardMark(m.beatBoard, cardKey('b2'))?.s)?.name, m.mergeConflicts?.length ?? 0], [['Rozpracováno', 'K revizi', 'Hotovo'], 'K revizi', 'Hotovo', 0]);
  // A status the user adds stays its own (a new id each time), even with a suggested status' name.
  const own = project();
  const w = ensureWork(own);
  eq('own statuses: a new id each, never a suggested one', new Set([addStatus(w, 'Hotovo', '#2fbf71'), addStatus(w, 'Hotovo', '#2fbf71')]).size, 2);
}

// ---- file merges
{
  const base = project();
  ensureWork(base);
  const st = addStatus(base.work!, 'K revizi', '#3e8ef7');
  const tid = addTask(base.work!, { text: 'Úkol' });
  const local = clone(base);
  const remote = clone(base);
  setBoardMark(local.beatBoard, cardKey('b1'), { a: JANA });
  setBoardMark(remote.beatBoard, cardKey('b1'), { s: st });
  editTask(local.work!, tid, { done: true });
  editTask(remote.work!, tid, { due: '2027-01-15' });
  addTask(remote.work!, { text: 'Druhý' });
  setWorkMark(local.work!, sceneKey('s1'), { a: PETR });
  setWorkMark(remote.work!, sceneKey('s1'), { a: JANA });
  const m = merge3(base, local, remote);
  eq('merge: a card’s person and status from both sides', boardMark(m.project.beatBoard, cardKey('b1')), { a: JANA, s: st });
  eq('merge: a task’s fields from both sides, the other’s new task kept', [m.project.work!.tasks.find((t) => t.id === tid), m.project.work!.tasks.length], [{ id: tid, text: 'Úkol', created: base.work!.tasks[0].created, done: true, due: '2027-01-15' }, 2]);
  eq('merge: the same field on both sides = the local one, silently (a person never mixed)', [sceneMark(m.project, 's1'), m.project.mergeConflicts?.length ?? 0], [{ a: PETR }, 0]);
  const u = clone(base) as Partial<Project>;
  delete u.work;
  const u2 = clone(u);
  eq('merge: a section neither side knows stays unknown', merge3(u as Project, u as Project, u2 as Project).project.work, undefined);
  // A task's text changed differently on both sides: reported in the conflict list with a label.
  const l2 = clone(base);
  const r2 = clone(base);
  editTask(l2.work!, tid, { text: 'Úkol – moje verze' });
  editTask(r2.work!, tid, { text: 'Úplně jiný text druhé strany' });
  const m2 = merge3(base, l2, r2).project;
  const c = (m2.mergeConflicts ?? []).find((x) => x.place?.col === 'wtask');
  eq('merge: a task’s text conflict has a label', c ? placeLabel(m2, c).startsWith('Úkol') : 'no conflict', true);
  // A status renamed differently on both sides: a conflict named after the status.
  const l3 = clone(base);
  const r3 = clone(base);
  editStatus(l3.work!, st, { name: 'Ke kontrole' });
  editStatus(r3.work!, st, { name: 'Pro režiséra' });
  const m3 = merge3(base, l3, r3).project;
  const c3 = (m3.mergeConflicts ?? []).find((x) => x.place?.col === 'wst');
  eq('merge: a status’ name conflict has a label', c3 ? placeLabel(m3, c3).startsWith('Stav') : 'no conflict', true);
}

// ---- the Hub's memory of the script's status
{
  let map = parseHubStatus('{"local:/a/b.json":{"n":"Hotovo","c":"#2FBF71"},"x":{"n":""},"__proto__":{"n":"x"}}')!;
  eq('parsed: valid entries only, colour normalised', map, { 'local:/a/b.json': { n: 'Hotovo', c: '#2fbf71' } });
  eq('damaged = default', parseHubStatus('{'), undefined);
  const same = withHubStatus(map, 'local:/a/b.json', { n: 'Hotovo', c: '#2fbf71' });
  eq('the same status = the same object (nothing written)', same === map, true);
  map = withHubStatus(map, 'drive:1', { n: 'K revizi', c: '#3e8ef7' });
  eq('names for the filter', hubStatusNames(map), ['Hotovo', 'K revizi']);
  eq('none = the entry goes', Object.keys(withHubStatus(map, 'drive:1', null)), ['local:/a/b.json']);
  let big: Record<string, { n: string; c: string }> = {};
  for (let i = 0; i < HUB_STATUS_MAX + 3; i++) big = withHubStatus(big, `k${i}`, { n: 'A', c: '#000000' });
  eq('at most HUB_STATUS_MAX, the oldest go', [Object.keys(big).length, 'k0' in big, `k${HUB_STATUS_MAX + 2}` in big], [HUB_STATUS_MAX, false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
