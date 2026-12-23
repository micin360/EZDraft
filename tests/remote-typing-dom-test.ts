// What is written in a view while a collaborator's edit arrives (#572, after #564): the edit replaces the
// project's sections (main.ts applyRemoteProject) under a view whose redraw waits for the field – the text goes
// into the item as the project has it now (found by id), never into the object of the last render. One pattern
// for every view: a field focused, the other side deletes / moves / renames another item, the text written.
// (Natáčení: schedule-remote-dom-test.ts.)
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { applySharedBoard, newBeat } = await import('../src/story');
const { newItem } = await import('../src/budget');
const { newEntity } = await import('../src/bible');
const { addShot } = await import('../src/shots');
const { newRule, applyColorStep } = await import('../src/scriptcolors');
const { addTask, editTask, ensureWork, editWork, deleteTask } = await import('../src/work');
const { setAuthor } = await import('../src/identity');
const { setPalette, paletteOf, nextRevision } = await import('../src/revpalette');
const { ScriptEditor } = await import('../src/editor');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
setAuthor('Tester B');

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
]);
const scenes = () => getScenes(p.blocks);
let changes = 0;
const change = () => void changes++;
/** A collaborator's edit as main.ts applies it: every section a new object in the same project, the view told. */
const remote = (edit: (q: Project) => void, refresh: () => void) => {
  const next = clone(p);
  edit(next);
  applySharedBoard(p.beatBoard, next.beatBoard);
  for (const k of ['meta', 'noteTags', 'notes', 'revisions', 'bible', 'budget', 'shots', 'scriptColors', 'research', 'work'] as const) (p as unknown as Record<string, unknown>)[k] = next[k];
  refresh();
};
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** Leaves a field as a browser does after typing: change, then blur. */
const leave = async (el: HTMLElement) => {
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.blur();
  await settle();
};
const div = () => document.body.appendChild(document.createElement('div'));

// ---- Rozpočet
{
  const { BudgetView } = await import('../src/budgetview');
  const mk = (id: string) => ({ ...newItem('crew', { unit: 'day', rate: 10, quantity: 1, description: id }), id });
  p.budget.items.push(mk('R1'), mk('R2'), mk('R3'));
  const root = div();
  const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {} });
  v.setVisible(true);
  const row = (id: string) => root.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
  const item = (id: string) => p.budget.items.find((x) => x.id === id);
  const desc = row('R3').querySelector<HTMLInputElement>('.budget-desc')!;
  desc.focus();
  type(desc, 'R3 první');
  remote((q) => (q.budget.items = q.budget.items.filter((x) => x.id !== 'R1')), () => v.refresh());
  eq('Rozpočet: the redraw waits', desc.isConnected, true);
  type(desc, 'R3 první druhá');
  const [qty, rate] = [...row('R3').querySelectorAll<HTMLInputElement>('.budget-num')];
  type(qty, '4');
  type(rate, '250');
  eq('Rozpočet: description, quantity and rate into the current item', [item('R3')?.description, item('R3')?.quantity, item('R3')?.rate], ['R3 první druhá', 4, 250]);
  const cb = row('R3').querySelector<HTMLInputElement>('input[type=checkbox]')!;
  remote((q) => void q.budget.items.reverse(), () => v.refresh());
  cb.checked = true;
  cb.dispatchEvent(new Event('change', { bubbles: true }));
  eq('Rozpočet: „× natáčecí dny“ too', item('R3')?.perShootDay, true);
  await settle();
  const unit = row('R2').querySelector<HTMLSelectElement>('select')!;
  unit.focus();
  remote((q) => (q.budget.items.find((x) => x.id === 'R2')!.perShootDay = true), () => v.refresh());
  unit.value = 'flat';
  unit.dispatchEvent(new Event('change', { bubbles: true }));
  eq('Rozpočet: the unit, with the current „× dny“ off', [item('R2')?.unit, item('R2')?.perShootDay], ['flat', undefined]);
  await settle();
  const d2 = row('R2').querySelector<HTMLInputElement>('.budget-desc')!;
  d2.focus();
  remote((q) => (q.budget.items = q.budget.items.filter((x) => x.id !== 'R2')), () => v.refresh());
  const before = changes;
  type(d2, 'pozdě');
  eq('Rozpočet: a deleted item is not brought back, nothing saved', [p.budget.items.map((x) => x.id), changes === before], [['R3'], true]);
  root.remove();
}

// ---- ScriptNotes: the note dialog, a reply, the tags
{
  const { ScriptNotes } = await import('../src/scriptnotes');
  const wrap = div();
  const er = wrap.appendChild(document.createElement('div'));
  const ed = new ScriptEditor(er, { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  const [t0, t1, t2] = p.noteTags;
  const note = (id: string) => ({ id, blockId: 'a1', start: 0, end: 4, quote: 'Jana', tag: t0.id, text: id, author: 'A', created: '2026-12-23T10:00:00Z', draft: '', resolved: false, replies: [] });
  p.notes.push(note('N1'), note('N2'));
  const panel = div();
  const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change, showPanel: () => {}, count: () => {} });
  v.open(true);
  const n = (id: string) => p.notes.find((x) => x.id === id);
  const btnOf = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.startsWith(text))!;
  const itemEl = (id: string) => panel.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const [noteDlg, tagDlg] = [...document.querySelectorAll<HTMLDialogElement>('dialog.sn-dialog')];
  const save = () => {
    const e = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'submitter', { value: noteDlg.querySelector('button[value="save"]') });
    noteDlg.querySelector('form')!.dispatchEvent(e);
    noteDlg.close();
  };
  btnOf(itemEl('N2'), 'Upravit').click();
  const ta = noteDlg.querySelector('textarea')!;
  type(ta, 'N2 od B');
  remote((q) => {
    q.notes = q.notes.filter((x) => x.id !== 'N1');
    q.notes[0].tag = t1.id;
  }, () => v.refresh());
  save();
  eq('ScriptNotes: the note\'s text into the current note, the collaborator\'s tag stays', [p.notes.map((x) => x.id), n('N2')?.text, n('N2')?.tag], [['N2'], 'N2 od B', t1.id]);

  btnOf(itemEl('N2'), 'Diskuse').click();
  const reply = () => itemEl('N2').querySelector<HTMLTextAreaElement>('.thread-input')!;
  reply().focus();
  type(reply(), 'rozepsaná odpověď');
  reply().setSelectionRange(3, 3);
  remote((q) => q.notes.push({ ...note('N3'), text: 'nová od A' }), () => v.refresh());
  eq('ScriptNotes: a reply being written keeps its text, the focus and the caret', [reply().value, document.activeElement === reply(), reply().selectionStart], ['rozepsaná odpověď', true, 3]);
  btnOf(itemEl('N2'), 'Přidat komentář').closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  eq('… sent into the current note, the field empty', [n('N2')?.replies.map((r) => r.text), reply().value], [['rozepsaná odpověď'], '']);

  btnOf(panel, 'Štítky').click();
  const names = () => [...tagDlg.querySelectorAll<HTMLInputElement>('.sn-tag-row input[type=text]')];
  const nm = names()[1];
  nm.focus();
  remote((q) => {
    q.noteTags = q.noteTags.filter((x) => x.id !== t0.id);
    q.noteTags.push({ id: 'tA', name: 'Od A', color: '#112233' });
  }, () => v.refresh());
  type(nm, 'Přejmenováno B');
  eq('ScriptNotes: a tag\'s name into the current tag', p.noteTags.find((x) => x.id === t1.id)?.name, 'Přejmenováno B');
  nm.blur();
  v.refresh();
  eq('… the rows as the project has them once the field is left', names().map((x) => x.value), p.noteTags.map((x) => x.name));
  // A tag deleted in the rows drawn before a collaborator's new tag: the new one stays.
  names()[0].focus();
  const row2 = names().findIndex((x) => x.value === t2.name);
  const del = tagDlg.querySelectorAll<HTMLElement>('.sn-tag-row')[row2].querySelector<HTMLButtonElement>('button')!;
  remote((q) => q.noteTags.push({ id: 'tB', name: 'Druhý od A', color: '#112233' }), () => v.refresh());
  del.click();
  await settle();
  eq('… deleting a tag keeps the one a collaborator added meanwhile', [p.noteTags.some((x) => x.id === t2.id), p.noteTags.some((x) => x.id === 'tB')], [false, true]);
  tagDlg.close();
  panel.remove();
  wrap.remove();
}

// ---- Revize: a revision's name, a colour's name
{
  const { RevisionsView } = await import('../src/revisionsview');
  const rev = (id: string, name: string) => ({ ...nextRevision(p.revisions), id, name });
  p.revisions.list.push(rev('r1', 'První'), rev('r2', 'Druhá'));
  p.revisions.current = 'r2';
  const v = new RevisionsView({
    project: () => p,
    revisions: { currentRevision: () => p.revisions.list.find((r) => r.id === p.revisions.current) } as never,
    step: (f) => (f(), true),
    readOnly: () => false,
    lockPages: () => {},
    unlockPages: async () => {},
    markKeys: '',
    changed: () => v.refresh(),
  });
  v.open();
  const dlg = document.querySelector<HTMLDialogElement>('dialog.rev-dialog')!;
  const names = () => [...dlg.querySelectorAll<HTMLInputElement>('.rev-list .rev-name')];
  const nm = names()[1];
  nm.focus();
  type(nm, 'Druhá od B');
  remote((q) => (q.revisions.list = q.revisions.list.filter((r) => r.id !== 'r1')), () => v.refresh());
  eq('Revize: the name being written is not taken away', [nm.isConnected, nm.value], [true, 'Druhá od B']);
  await leave(nm);
  eq('… and goes to its revision, not to the place it had', p.revisions.list.map((r) => [r.id, r.name]), [['r2', 'Druhá od B']]);
  eq('… the dialog drawn again after it', names().length, 1);

  // Only focused, nothing written (no change event): what waited is drawn once the field is left.
  names()[0].focus();
  remote((q) => (q.revisions.list[0].name = 'Přejmenoval A'), () => v.refresh());
  eq('Revize: under a focused name the drawing waits', names()[0].value, 'Druhá od B');
  names()[0].blur();
  await settle();
  eq('… and is done after it', names()[0].value, 'Přejmenoval A');

  const pal = () => [...dlg.querySelectorAll<HTMLInputElement>('.rev-pal-list .rev-name')];
  const was = paletteOf(p.revisions).map((c) => c.name);
  const c3 = pal()[3];
  c3.focus();
  type(c3, 'Moje');
  remote((q) => {
    const l = paletteOf(q.revisions);
    setPalette(q.revisions, [l[0], l[2], l[1], ...l.slice(3, 5), { ...l[5], name: 'Od A' }, ...l.slice(6)]);
    setPalette(q.revisions, paletteOf(q.revisions).filter((_, i) => i !== 1));
  }, () => v.refresh());
  await leave(c3);
  eq('Revize: a colour\'s name onto the current list (moved, renamed and removed ones of the other side stay)', paletteOf(p.revisions).map((c) => c.name), [was[0], was[1], 'Moje', was[4], 'Od A', ...was.slice(6)]);
  const col = dlg.querySelector<HTMLInputElement>('.rev-list input[type=color]')!;
  remote((q) => q.revisions.list.unshift(rev('r0', 'Od A')), () => {});
  col.value = '#123456';
  col.dispatchEvent(new Event('change', { bubbles: true }));
  eq('Revize: a colour picked goes to its revision', [p.revisions.list[0].color?.paper !== '#123456', p.revisions.list[1].color?.paper], [true, '#123456']);
  dlg.close();
}

// ---- Úkoly a stavy: the open dialog follows, a text being written stays
{
  const { WorkView } = await import('../src/workview');
  const w = ensureWork(p);
  for (const text of ['U1', 'U2', 'U3']) addTask(w, { text, by: '' });
  const id = (text: string) => p.work!.tasks.find((t) => t.text.startsWith(text))!.id;
  const [u1, u2, u3] = [id('U1'), id('U2'), id('U3')];
  const v = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => null,
    edit: (f) => !!editWork(p, f),
    undo: () => {},
    redo: () => {},
    scenes: () => [],
    cards: () => [],
    refName: () => '',
    openRef: () => {},
    say: () => {},
  });
  v.open();
  const f = (key: string) => v.dlg.querySelector<HTMLInputElement>(`[data-key="${key}"]`)!;
  eq('Úkoly: the dialog opens in „Nový úkol“', document.activeElement === f('new-task'), true);
  type(f('new-task'), 'rozepsaný');
  f('new-task').setSelectionRange(2, 2);
  remote((q) => void editTask(q.work!, u1, { done: true }), () => v.refresh());
  eq('Úkoly: a task done by a collaborator shows at once', [f(`done-${u1}`).checked, f('tab-tasks').textContent], [true, 'Úkoly (2 otevřené)']);
  eq('… the new task being written, the focus and the caret stay', [f('new-task').value, document.activeElement === f('new-task'), f('new-task').selectionStart], ['rozepsaný', true, 2]);
  f('new-task').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('… Enter adds it once, the field is empty', [p.work!.tasks.filter((t) => t.text === 'rozepsaný').length, f('new-task').value], [1, '']);
  const t2 = f(`text-${u2}`);
  t2.focus();
  type(t2, 'U2 od B');
  remote((q) => void deleteTask(q.work!, u1), () => v.refresh());
  eq('Úkoly: a task\'s text being written is not taken away', t2.isConnected, true);
  await leave(t2);
  eq('… and goes to its task', p.work!.tasks.map((t) => t.text), ['rozepsaný', 'U3', 'U2 od B']);
  const t3 = f(`text-${u3}`);
  t3.focus();
  type(t3, 'U3 x');
  remote((q) => void editTask(q.work!, u2, { done: true }), () => v.refresh());
  t3.value = 'U3'; // written back: no change event, only the blur
  t3.blur();
  await settle();
  eq('Úkoly: what waited is drawn once the field is left', f(`done-${u2}`).checked, true);
  v.dlg.close();
}

// ---- Barvy záhlaví: a rule's text put back after a redraw is saved when the field is left
{
  const { ScriptColorsView } = await import('../src/scriptcolorsview');
  p.scriptColors = { rules: [newRule('location', 'les', '#3e63dd'), newRule('time', 'noc', '#e5484d')], chars: {} };
  let steps = 0;
  const v = new ScriptColorsView({ project: () => p, blocks: () => p.blocks, locked: () => null, step: (s) => (steps++, applyColorStep(p, s, 'redo') === 'applied'), restep: () => {}, forget: () => {}, undo: () => {}, redo: () => {} });
  v.openRules();
  const field = () => [...v.rulesDlg.querySelectorAll<HTMLInputElement>('input[data-text]')];
  const old = field()[1];
  old.focus();
  type(old, 'noční');
  // Chromium sends `blur` to a focused field taken out of the page (happy-dom doesn't): no save by that.
  const list = old.closest('.hr-row')!.parentElement!;
  const replace = list.replaceChildren.bind(list);
  list.replaceChildren = (...n: (Node | string)[]) => {
    (document.activeElement as HTMLElement | null)?.dispatchEvent(new Event('blur'));
    replace(...n);
  };
  remote((q) => void q.scriptColors!.rules.shift(), () => v.refresh());
  eq('Barvy: the text being written stays after the redraw, nothing saved yet', [field().map((x) => x.value), document.activeElement === field()[0], steps], [['noční'], true, 0]);
  field()[0].blur(); // no typing since the redraw: the browser sends no change
  eq('… and is saved into its rule when the field is left', [p.scriptColors!.rules.map((r) => r.text), steps], [['noční'], 1]);
  v.rulesDlg.close();
}

// ---- Beat Board: the inspector of a card and of a sequence
{
  const { BeatBoard } = await import('../src/beatboard');
  const host = div();
  const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, div());
  const b1 = newBeat(p.beatBoard, 'lane1', 0, { title: 'K1' }).id;
  const b2 = newBeat(p.beatBoard, 'lane1', 6, { title: 'K2' }).id;
  p.beatBoard.canvas.seq = { q1: { a: 'act1', s: 2, l: 5 } };
  board.load(p.beatBoard);
  board.setVisible(true);
  await settle();
  const swap = (edit: (q: Project) => void) => {
    board.beforeExternal();
    remote(edit, () => board.refreshExternal());
  };
  board.revealBeat(b2);
  await settle();
  const title = host.querySelector<HTMLInputElement>('.bb-title-input')!;
  title.focus();
  swap((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.id !== b1)));
  type(title, 'K2 od B');
  eq('Beat Board: a card\'s title into the current card', p.beatBoard.beats.map((b) => b.title), ['K2 od B']);
  title.blur();
  const comment = () => host.querySelector<HTMLTextAreaElement>('.thread-input')!;
  type(comment(), 'rozepsaný komentář');
  swap((q) => (q.beatBoard.beats[0].color = '#112233'));
  eq('Beat Board: a comment being written stays when the inspector is drawn again', comment().value, 'rozepsaný komentář');
  (board as unknown as { select(s: unknown): void }).select({ kind: 'seq', id: 'q1' });
  await settle();
  const start = host.querySelector<HTMLInputElement>('.bb-inspector input[type=number]')!;
  start.focus();
  swap((q) => (q.beatBoard.canvas.seq!.q1.l = 9));
  start.value = '4';
  await leave(start);
  eq('Beat Board: a sequence\'s start keeps the length a collaborator set meanwhile', [p.beatBoard.canvas.seq?.q1.s, p.beatBoard.canvas.seq?.q1.l], [4, 9]);
  host.remove();
}

// ---- Záběry, Bible, Rešerše: found by id already – kept so
{
  const { ShotView } = await import('../src/shotview');
  const root = div();
  const s1 = addShot(p, 's1', undefined, { name: 'Z1' }).id;
  const s2 = addShot(p, 's1', undefined, { name: 'Z2' }).id;
  const v = new ShotView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => {}, say: () => {} });
  v.setVisible(true);
  const f = root.querySelector<HTMLTextAreaElement>(`[data-shot="${s2}"] .shot-desc`)!;
  f.focus();
  remote((q) => (q.shots = q.shots!.filter((x) => x.id !== s1)), () => v.refresh());
  type(f, 'popis od B');
  eq('Záběry: the description into the current shot', p.shots!.map((x) => [x.name, x.description]), [['Z2', 'popis od B']]);
  root.remove();
}
{
  const { BibleView } = await import('../src/bibleview');
  const root = div();
  const e1 = newEntity('character', 'Adam');
  const e2 = newEntity('character', 'Jana');
  p.bible.entities.push(e1, e2);
  const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => false });
  v.setVisible(true);
  await v.focus(e2.id);
  const f = root.querySelector<HTMLTextAreaElement>('.bible-detail textarea')!;
  f.focus();
  type(f, 'od');
  remote((q) => {
    q.bible.entities = q.bible.entities.filter((x) => x.id !== e1.id);
    q.bible.entities[0].name = 'Jana Nová';
  }, () => v.refresh());
  type(f, 'od B');
  v.save();
  eq('Bible: the description into the current entry, its new name stays', p.bible.entities.map((x) => [x.name, x.description]), [['Jana Nová', 'od B']]);
  root.remove();
}
{
  const { ResearchView } = await import('../src/researchview');
  const { addNote } = await import('../src/research');
  const root = div();
  const n1 = addNote(p, { title: 'P1' })!.id;
  const n2 = addNote(p, { title: 'P2' })!.id;
  const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {} });
  v.setVisible(true);
  v.focusNote(n2);
  await settle();
  const f = root.querySelector<HTMLTextAreaElement>('[data-field="quote"]')!;
  f.focus();
  remote((q) => (q.research!.notes = q.research!.notes.filter((x) => x.id !== n1)), () => v.refresh());
  type(f, 'citát od B');
  eq('Rešerše: the quotation into the current note', p.research!.notes.map((x) => [x.title, x.quote]), [['P2', 'citát od B']]);
  root.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
