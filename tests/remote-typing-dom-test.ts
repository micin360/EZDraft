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
const { newProject, BEAT_COLORS } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { applySharedBoard, newBeat } = await import('../src/story');
const { linksOfBeat } = await import('../src/links');
const { moreScenes } = await import('../src/beatscenes');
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
  for (const k of ['meta', 'noteTags', 'notes', 'revisions', 'schedule', 'bible', 'budget', 'shots', 'scriptColors', 'research', 'work'] as const) (p as unknown as Record<string, unknown>)[k] = next[k];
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

  btnOf(itemEl('N2'), 'Upravit').click();
  btnOf(noteDlg.querySelector('.sn-dlg-tags')!, t2.name).click();
  remote((q) => (q.notes[0].text = 'N2 od A'), () => v.refresh());
  save();
  eq('… and the other way: the tag chosen here, the collaborator\'s text stays', [n('N2')?.text, n('N2')?.tag], ['N2 od A', t2.id]);

  btnOf(itemEl('N2'), 'Diskuse').click();
  const reply = () => itemEl('N2').querySelector<HTMLTextAreaElement>('.thread-input')!;
  reply().focus();
  type(reply(), 'rozepsaná odpověď');
  reply().setSelectionRange(3, 3);
  remote((q) => q.notes.push({ ...note('N3'), text: 'nová od A' }), () => v.refresh());
  eq('ScriptNotes: a reply being written keeps its text, the focus and the caret', [reply().value, document.activeElement === reply(), reply().selectionStart], ['rozepsaná odpověď', true, 3]);
  reply().setSelectionRange(3, 9, 'backward');
  remote((q) => (q.notes.find((x) => x.id === 'N3')!.text = 'jiná od A'), () => v.refresh());
  eq('… what is selected in it, also backwards (#823)', [reply().selectionStart, reply().selectionEnd, reply().selectionDirection], [3, 9, 'backward']);
  remote((q) => (q.notes.find((x) => x.id === 'N2')!.resolved = true), () => v.refresh());
  eq('… also when the collaborator resolves the note: it stays in the list while written to', [reply()?.value, document.activeElement === reply()], ['rozepsaná odpověď', true]);
  remote((q) => (q.notes.find((x) => x.id === 'N2')!.resolved = false), () => v.refresh());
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
  remote((q) => (q.noteTags.find((x) => x.id === t2.id)!.name = 'Jméno od A'), () => v.refresh());
  const nm2 = names()[1]; // (the deleted one is gone from the rows at once – #696)
  nm2.focus();
  eq('ScriptNotes: another tag\'s name entered shows the collaborator\'s', nm2.value, 'Jméno od A');
  eq('ScriptNotes: a tag\'s name into the current tag', p.noteTags.find((x) => x.id === t1.id)?.name, 'Přejmenováno B');
  nm2.blur();
  v.refresh();
  eq('… the rows as the project has them once the field is left', names().map((x) => x.value), p.noteTags.map((x) => x.name));
  // A tag deleted in the rows drawn before a collaborator's new tag: the new one stays.
  names()[0].focus();
  const row2 = names().findIndex((x) => x.value === 'Jméno od A');
  const del = tagDlg.querySelectorAll<HTMLElement>('.sn-tag-row')[row2].querySelector<HTMLButtonElement>('button')!;
  remote((q) => q.noteTags.push({ id: 'tB', name: 'Druhý od A', color: '#112233' }), () => v.refresh());
  window.confirm = () => true; // the tag has a note: it asks first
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
  remote((q) => {
    q.revisions.list[0].name = 'Přejmenoval A';
    q.revisions.list.push(rev('r3', 'Třetí'));
  }, () => v.refresh());
  eq('Revize: around a focused name the new one shows at once, the name only stood in follows (#696)', [names().length, names()[0].value, document.activeElement === names()[0]], [2, 'Přejmenoval A', true]);
  names()[0].blur();
  await settle();
  eq('… and is done after it', names().map((x) => x.value), ['Přejmenoval A', 'Třetí']);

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
  /** Out of the dialog's fields (its redraw after a change puts the focus back). */
  const out = async () => {
    (document.activeElement as HTMLElement | null)?.blur();
    await settle();
    v.refresh();
  };
  // Colours just added share one paper: the next one is never renamed instead of the deleted one.
  setPalette(p.revisions, [...was.slice(0, 2).map((name, i) => ({ ...paletteOf(p.revisions)[i], name })), ...['Barva 3', 'Barva 4'].map((name) => ({ name, mark: '#8b8d98', paper: '#e0e0e0' }))] as never);
  await out();
  const c2 = pal()[2];
  eq('(the list as set)', c2.value, 'Barva 3');
  c2.focus();
  type(c2, 'Šedá');
  remote((q) => setPalette(q.revisions, paletteOf(q.revisions).filter((x) => x.name !== 'Barva 3')), () => v.refresh());
  await leave(c2);
  eq('Revize: a deleted colour\'s name never goes to its neighbour', paletteOf(p.revisions).map((c) => c.name), [was[0], was[1], 'Barva 4']);
  await out();
  const c1 = pal()[2];
  c1.focus();
  type(c1, 'Moje šedá');
  remote((q) => setPalette(q.revisions, paletteOf(q.revisions).map((x) => (x.name === 'Barva 4' ? { ...x, name: 'Od A' } : x))), () => v.refresh());
  await leave(c1);
  eq('… renamed by the collaborator at its place: it is still that colour', paletteOf(p.revisions).map((c) => c.name), [was[0], was[1], 'Moje šedá']);
  setPalette(p.revisions, [...paletteOf(p.revisions), { name: 'Barva 5', mark: '#8b8d98', paper: '#e0e0e0' }] as never);
  await out();
  pal()[0].focus();
  const gone = dlg.querySelector<HTMLButtonElement>('[data-key="px2"]')!;
  remote((q) => setPalette(q.revisions, paletteOf(q.revisions).filter((x) => x.name !== 'Moje šedá')), () => v.refresh());
  gone.click();
  await settle();
  eq('… × of a colour already deleted takes no other', paletteOf(p.revisions).map((c) => c.name), [was[0], was[1], 'Barva 5']);
  await out();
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
  let lockedWhy: string | null = null;
  const v = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => lockedWhy,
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
  f(`text-${u2}`).focus();
  f(`text-${u2}`).setSelectionRange(0, 2, 'backward');
  remote((q) => void editTask(q.work!, u1, { done: false }), () => v.refresh());
  eq('Úkoly: the text selected backwards in a field only entered stays so (#823)', [f(`text-${u2}`).selectionStart, f(`text-${u2}`).selectionEnd, f(`text-${u2}`).selectionDirection], [0, 2, 'backward']);
  const t2 = f(`text-${u2}`);
  t2.focus();
  type(t2, 'U2 od B');
  remote((q) => void deleteTask(q.work!, u1), () => v.refresh());
  eq('Úkoly: a task\'s text being written is not taken away', t2.isConnected, true);
  eq('… all around it is drawn at once: the deleted task gone, the counts (#572)', [f(`done-${u1}`), f('tab-tasks').textContent, v.dlg.querySelector('.wk-count')!.textContent, t2.value, document.activeElement === t2], [null, 'Úkoly (3 otevřené)', '3 úkoly', 'U2 od B', true]);
  await leave(t2);
  eq('… and goes to its task', p.work!.tasks.map((t) => t.text), ['rozepsaný', 'U3', 'U2 od B']);
  // „Přidat“ pressed while another task's text is written: both are saved (the blur sends the browser's change).
  type(f('new-task'), 'další');
  const dirty = f(`text-${u3}`);
  dirty.focus();
  type(dirty, 'U3 od B');
  dirty.addEventListener('blur', () => dirty.dispatchEvent(new Event('change', { bubbles: true })), { once: true });
  [...v.dlg.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Přidat')!.click();
  eq('Úkoly: „Přidat“ saves the text written in another task too', [p.work!.tasks.some((t) => t.text === 'další'), p.work!.tasks.find((t) => t.id === u3)?.text, f('new-task').value], [true, 'U3 od B', '']);
  const t3 = f(`text-${u3}`);
  t3.focus();
  type(t3, 'U3 x');
  remote((q) => void editTask(q.work!, u2, { done: true }), () => v.refresh());
  eq('… and at once around it', [f(`done-${u2}`).checked, t3.isConnected, t3.value], [true, true, 'U3 x']);
  t3.value = 'U3 od B'; // written back: no change event, only the blur
  t3.blur();
  await settle();
  eq('Úkoly: what waited is drawn once the field is left', f(`done-${u2}`).checked, true);
  // The empty „Nový úkol“ with the caret in it: a colleague's new task, the same field; „Přidat“ still works with it.
  const nt = f('new-task');
  nt.focus();
  remote((q) => void addTask(q.work!, { text: 'Úkol kolegy', by: 'A' }), () => v.refresh());
  eq('Úkoly: a colleague\'s new task shows under the caret in „Nový úkol“', [f(`text-${id('Úkol kolegy')}`)?.value, f('new-task') === nt, document.activeElement === nt], ['Úkol kolegy', true, true]);
  type(nt, 'po změně');
  [...v.dlg.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Přidat')!.click();
  eq('… and „Přidat“ adds what is written there', [p.work!.tasks.filter((t) => t.text === 'po změně').length, f('new-task').value], [1, '']);
  // Typed and put back, the colleague renamed it meanwhile: their text once the field is left.
  const back = f(`text-${u3}`);
  const had = back.value;
  back.focus();
  type(back, `${had}!`);
  remote((q) => void editTask(q.work!, u3, { text: 'U3 od A' }), () => v.refresh());
  type(back, had);
  back.blur();
  await settle();
  eq('Úkoly: typed and put back – the colleague\'s text', f(`text-${u3}`).value, 'U3 od A');
  // The task being written in is deleted meanwhile: the field stays until it is left.
  const gone = f(`text-${u3}`);
  gone.focus();
  type(gone, 'U3 y');
  remote((q) => void deleteTask(q.work!, u3), () => v.refresh());
  eq('Úkoly: the text of a deleted task is not taken away while written', [gone.isConnected, gone.value], [true, 'U3 y']);
  await leave(gone);
  eq('… drawn after it', f(`text-${u3}`), null);
  // Read-only meanwhile: „Nový úkol“ can't be written in any more; what was written is there when it may be again.
  f('new-task').focus();
  type(f('new-task'), 'nedopsaný');
  lockedWhy = 'Projekt je jen pro čtení.';
  v.refresh();
  const off = [f('new-task').disabled, f('new-task').value];
  lockedWhy = null;
  v.refresh();
  eq('Úkoly: read-only meanwhile – „Nový úkol“ is off, its text stays', [...off, f('new-task').disabled, f('new-task').value], [true, 'nedopsaný', false, 'nedopsaný']);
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
  const seqLen = host.querySelectorAll<HTMLInputElement>('.bb-inspector input[type=number]')[1];
  seqLen.focus();
  swap((q) => (q.beatBoard.canvas.seq!.q1.s = 6));
  seqLen.value = '9';
  seqLen.dispatchEvent(new Event('change', { bubbles: true }));
  eq('Beat Board: a sequence\'s length keeps the start a collaborator set', p.beatBoard.canvas.seq?.q1.s, 6);
  swap((q) => (q.beatBoard.canvas.seq!.q1.s = 4));
  seqLen.blur();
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
  // Another field entered while the first one holds the focus: the collaborator's text first, edits here stay.
  await v.focus(e2.id);
  const g = <T extends HTMLElement = HTMLInputElement>(f: string) => root.querySelector<T>(`.bible-detail [data-field="${f}"]`)!;
  const cat = g('category');
  cat.focus();
  type(cat, 'moje');
  remote((q) => Object.assign(q.bible.entities[0], { description: 'popis A', category: 'jejich', name: 'Jana A' }), () => v.refresh());
  const [name, desc] = [g('name'), g<HTMLTextAreaElement>('description')];
  eq('Bible: a collaborator\'s texts beside the field written in show at once (#696)', [name.value, desc.value, cat.isConnected, document.activeElement === cat], ['Jana A', 'popis A', true, true]);
  desc.focus();
  type(desc, `${desc.value} + B`);
  name.focus();
  cat.focus();
  eq('Bible: a field entered shows the collaborator\'s text, an edited one stays', [name.value, cat.value, desc.value], ['Jana A', 'moje', 'popis A + B']);
  v.save();
  eq('… saved so', p.bible.entities.map((x) => [x.name, x.category, x.description]), [['Jana A', 'moje', 'popis A + B']]);
  const again = () => root.querySelector<HTMLTextAreaElement>('.bible-detail textarea')!;
  root.querySelector<HTMLInputElement>('.bible-detail input[name="name"]')!.focus();
  remote((q) => (q.bible.entities[0].description = 'popis A 2'), () => v.refresh());
  again().focus();
  eq('… only entered: shown, nothing to save', [again().value, v.isDirty()], ['popis A 2', false]);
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

// ==== Another field of the same item, changed by the other side while the redraw waits: entering it shows the
// project's text first, so what is typed there never writes the old one back over the collaborator's.
/** Enters `el` and writes ` + B` after what it shows; returns what it showed. */
const enter = async (el: HTMLInputElement | HTMLTextAreaElement, saveOnLeave = false) => {
  el.focus();
  const was = el.value;
  type(el, `${was} + B`);
  if (saveOnLeave) el.dispatchEvent(new Event('change', { bubbles: true }));
  return was;
};

const { followProject, movedCaret, syncActive } = await import('../src/livefield');
// ---- the helper itself
{
  const box = div();
  const mk = (saves: 'input' | 'change' | null, start: string) => {
    const el = box.appendChild(document.createElement('input'));
    const st: { v: string | undefined } = { v: start };
    el.value = start;
    if (saves) el.addEventListener(saves, () => (st.v = el.value.trim()));
    let shown = 0;
    followProject(el, () => st.v, () => shown++);
    return { el, st, shown: () => shown };
  };
  const other = box.appendChild(document.createElement('input'));
  const a = mk('change', 'A');
  a.st.v = 'A od kolegy';
  a.el.focus();
  eq('entered: the project\'s text, what else shows it told', [a.el.value, a.shown()], ['A od kolegy', 1]);
  type(a.el, 'A moje ');
  other.focus();
  a.el.dispatchEvent(new Event('change'));
  a.el.focus();
  eq('… own text saved: left as typed', a.el.value, 'A moje ');
  other.focus();
  a.st.v = 'A znovu';
  a.el.focus();
  eq('… and a later change shown again', a.el.value, 'A znovu');
  const n = mk(null, '10');
  n.el.focus();
  type(n.el, '12x');
  other.focus();
  n.st.v = '20';
  n.el.focus();
  eq('a text not saved is never replaced', [n.el.value, n.shown()], ['12x', 0]);
  type(n.el, '12xy');
  other.focus();
  n.st.v = '30';
  n.el.focus();
  eq('… nor after more typing and another change', n.el.value, '12xy');
  // Saved normalized (names, a cut title): the browser's `change` after it saves nothing more – it is saved.
  const nn = { el: box.appendChild(document.createElement('input')), st: { v: 'x' } };
  nn.el.value = 'x';
  nn.el.addEventListener('input', () => (nn.st.v = nn.el.value.replace(',', ', ')));
  followProject(nn.el, () => nn.st.v);
  nn.el.focus();
  type(nn.el, 'Novák,Jan');
  nn.el.dispatchEvent(new Event('change'));
  other.focus();
  nn.st.v = 'Nová, Eva';
  nn.el.focus();
  eq('a text saved in another form is no unsaved one', nn.el.value, 'Nová, Eva');
  const back = mk('change', 'A');
  back.el.focus();
  type(back.el, 'B');
  back.st.v = 'C';
  type(back.el, 'A');
  other.focus();
  back.el.focus();
  eq('typed and put back: the collaborator\'s text', back.el.value, 'C');
  // Only standing in the field when the edit comes: shown at once, the caret where it was; typed in: never.
  const w = mk('input', 'Popis karty');
  w.el.focus();
  w.el.setSelectionRange(7, 7);
  w.st.v = 'Popis nové karty';
  syncActive(box);
  eq('a field stood in, not typed in: follows, the caret with its place', [w.el.value, w.el.selectionStart], ['Popis nové karty', 12]);
  type(w.el, 'Popis nové karty X');
  w.el.setSelectionRange(18, 18);
  w.st.v = 'Celý popis nové karty X';
  syncActive(box);
  eq('… typed in and saved: follows too, the caret with its place (#679)', [w.el.value, w.el.selectionStart], ['Celý popis nové karty X', 23]);
  eq('the caret: before, after and inside the changed part', [movedCaret('abcd', 'abXcd', 1), movedCaret('abcd', 'abXcd', 3), movedCaret('abcdef', 'aZf', 3)], [1, 4, 2]);
  const g = mk('input', 'G');
  g.st.v = undefined;
  g.el.focus();
  eq('a deleted item: the field stays', g.el.value, 'G');
  const s = box.appendChild(document.createElement('select'));
  for (const v of ['x', 'y']) s.append(new Option(v, v));
  let sv = 'y';
  s.value = 'x';
  sv = 'x';
  followProject(s, () => sv);
  sv = 'y';
  s.focus();
  eq('a list: the current choice', s.value, 'y');
  other.focus();
  sv = 'z';
  s.focus();
  eq('… a choice it doesn\'t have: left', s.value, 'y');
  const all = mk('input', 'abc');
  all.el.setSelectionRange(0, 3);
  all.st.v = 'abcdef';
  all.el.focus();
  eq('entered by Tab: the whole text stays selected', [all.el.selectionStart, all.el.selectionEnd], [0, 6]);
  box.remove();
}

// ---- a citation removed by its label from a field not entered since the change
{
  const { citeField } = await import('../src/textrefsview');
  const ta = div().appendChild(document.createElement('textarea'));
  let text = 'Hrad [@Novák, 2020|r9] stojí.';
  ta.value = text;
  ta.addEventListener('input', () => (text = ta.value));
  const cf = citeField(ta, { project: () => p, readOnly: () => false, say: () => {}, openRef: () => {}, openResearch: () => {} });
  followProject(ta, () => text);
  document.body.append(cf.row);
  text = 'Starý hrad [@Novák, 2020|r9] stojí dál.';
  cf.row.querySelector<HTMLButtonElement>('.tcite-chip')!.click();
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent!.includes('Odstranit citaci'))!.click();
  eq('a citation removed by its label: from the collaborator\'s text', text, 'Starý hrad stojí dál.');
}

// ---- Rozpočet
{
  const { BudgetView } = await import('../src/budgetview');
  p.budget.items = [{ ...newItem('crew', { unit: 'day', rate: 10, quantity: 1, description: 'Kamera' }), id: 'K' }];
  const e = newEntity('character', 'Herec');
  e.dayRate = 100;
  p.bible.entities = [e];
  const root = div();
  const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {} });
  v.setVisible(true);
  const it = () => p.budget.items[0];
  const nums = () => [...root.querySelectorAll<HTMLInputElement>('[data-row="K"] .budget-num')];
  const [qty] = nums();
  const desc = () => root.querySelector<HTMLInputElement>('[data-row="K"] .budget-desc')!;
  const unit = () => root.querySelector<HTMLSelectElement>('[data-row="K"] select')!;
  qty.focus();
  remote((q) => {
    Object.assign(q.budget.items[0], { description: 'Kamera A', rate: 99, unit: 'week' });
    q.bible.entities[0].dayRate = 1500;
  }, () => v.refresh());
  eq('Rozpočet: the neighbours of the field with the focus show the collaborator\'s at once (#696)', [desc().value, nums()[1].value, unit().value, nums()[0] === qty, document.activeElement === qty], ['Kamera A', '99', 'week', true, true]);
  await enter(desc());
  eq('Rozpočet: the description entered = the collaborator\'s, written after it', it().description, 'Kamera A + B');
  const rate = nums()[1];
  rate.focus();
  type(rate, '12x');
  remote((q) => Object.assign(q.budget.items[0], { rate: 98 }), () => v.refresh());
  eq('… a rate half written stays', [nums()[1] === rate, rate.value, it().rate], [true, '12x', 98]);
  unit().focus();
  eq('… the unit', unit().value, 'week');
  remote((q) => Object.assign(q.budget.items[0], { unit: 'day' }), () => v.refresh());
  const auto = root.querySelector<HTMLInputElement>('.budget-auto .budget-num')!;
  auto.focus();
  eq('… and its change under the focus', unit().value, 'day');
  eq('… the day rate of a Bible entry', auto.value.replace(/\s/g, ' '), '1 500');
  remote((q) => (q.budget.items[0].perShootDay = true), () => v.refresh());
  const box = () => root.querySelector<HTMLInputElement>('[data-row="K"] .budget-perday input')!;
  eq('… „× natáčecí dny“ set by the collaborator: shown, the quantity locked', [box().checked, nums()[0].disabled], [true, true]);
  remote((q) => Object.assign(q.budget.items[0], { perShootDay: undefined, quantity: 3 }), () => v.refresh());
  eq('… and taken off: the quantity as set, free', [box().checked, nums()[0].disabled, nums()[0].value], [false, false, '3']);
  // The same number written otherwise is no edit (#695).
  remote((q) => void Object.assign(q.budget.items[0], { rate: 1000, quantity: 2000 }), () => v.refresh());
  for (const [i, key] of [[1, 'rate'], [0, 'quantity']] as const) for (const [k, left] of [[0, true], [1, false]] as const) {
    const el = nums()[i];
    el.focus();
    type(el, String(it()[key]));
    if (left) el.blur();
    remote((q) => void (q.budget.items[0][key] = 3000 + k), () => v.refresh());
    if (!left) el.blur();
    await settle(); // (a field just left: drawn once the focus is where it goes)
    eq(`… the ${key} written another way, ${left ? 'left' : 'the caret in it'}: the collaborator's shows`, [nums()[i].value.replace(/\s/g, ' '), it()[key]], [`3 00${k}`, 3000 + k]);
  }
  root.remove();
}

// ---- Záběry
{
  const { ShotView } = await import('../src/shotview');
  p.shots = [];
  const id = addShot(p, 's1', undefined, { name: 'Z1', description: 'popis', move: 'jízda' }).id;
  const root = div();
  const v = new ShotView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => {}, say: () => {} });
  v.setVisible(true);
  const f = <T extends HTMLElement>(k: string) => root.querySelector<T>(`[data-shot="${id}"] [data-field="${k}"]`)!;
  f('name').focus();
  remote((q) => Object.assign(q.shots![0], { name: 'Z1 A', description: 'popis A', move: 'jeřáb A', size: 'cu' }), () => v.refresh());
  await enter(f<HTMLTextAreaElement>('description'));
  await enter(f<HTMLInputElement>('move'));
  f('size').focus();
  await enter(f<HTMLInputElement>('name'));
  eq('Záběry: every field entered goes on from the collaborator\'s text', [p.shots[0].name, p.shots[0].description, p.shots[0].move, f<HTMLSelectElement>('size').value], ['Z1 A + B', 'popis A + B', 'jeřáb A + B', p.shots[0].size]);
  root.remove();
}

// ---- Natáčení
{
  const { Stripboard } = await import('../src/stripboard');
  p.schedule.days = [{ id: 'd1', date: '2026-01-05', title: 'Hrad', notes: 'Slunce', callTime: '07:00', items: [{ id: 'b1', isBanner: true, bannerKind: 'note', label: 'Přesun' }, { id: 'st1', sceneId: 's1' }] }];
  const root = div();
  const v = new Stripboard(root, { project: () => p, scenes, change, readOnly: () => false, openScene: () => {}, exportPdf: () => {} });
  v.setVisible(true);
  const day = () => p.schedule.days[0];
  const at = (s: string, i = 0) => root.querySelectorAll<HTMLInputElement>(s)[i];
  const title = at('.sched-day-title');
  title.focus();
  remote((q) => {
    Object.assign(q.schedule.days[0], { title: 'Hrad A', notes: 'Déšť A', date: '2026-02-06', callTime: '08:30' });
    q.schedule.days[0].items[0].label = 'Přesun A';
  }, () => v.refresh());
  eq('Natáčení: the day\'s other fields show the collaborator\'s at once, the focus stays in its field (#696)', [at('.sched-day-title', 1).value, at('.banner-label').value, at('.sched-date').value, at('.sched-call').value, at('.sched-day-title') === title, document.activeElement === title], ['Déšť A', 'Přesun A', '2026-02-06', '08:30', true, true]);
  await enter(at('.sched-day-title', 1), true);
  await enter(at('.banner-label'), true);
  at('.sched-date').focus();
  at('.sched-call').focus();
  await enter(at('.sched-day-title'), true);
  eq('Natáčení: notes, banner and title go on from the collaborator\'s text', [day().title, day().notes, day().items[0].label], ['Hrad A + B', 'Déšť A + B', 'Přesun A + B']);
  eq('… the date and the call time shown', [at('.sched-date').value, at('.sched-call').value], ['2026-02-06', '08:30']);
  const wd = document.createElement('i');
  wd.textContent = new Date('2026-02-06T12:00:00').toLocaleDateString('cs', { weekday: 'long' }).slice(0, 2);
  eq('… with its weekday', root.querySelector('.sched-weekday')!.textContent!.toLowerCase().startsWith(wd.textContent), true);
  // A strip's length written by hand: opened with the current one, left untouched nothing is written.
  const old = day().items[1];
  const pages = (it: typeof old) => (v as unknown as { editPages(c: HTMLElement, i: unknown, f: unknown): void }).editPages(root.querySelector<HTMLElement>('.strip:not(.banner)')!.appendChild(document.createElement('span')), it, { eighths: 1 });
  const len = () => root.querySelector<HTMLInputElement>('.strip-pages-input')!;
  remote((q) => (q.schedule.days[0].items[1].pageCountEighths = 5), () => v.refresh());
  pages(old);
  eq('… a strip\'s length as the collaborator set it', len().value, '5/8');
  remote((q) => (q.schedule.days[0].items[1].pageCountEighths = 7), () => v.refresh());
  len().blur();
  await settle();
  eq('… left untouched, a later change stays', day().items[1].pageCountEighths, 7);
  root.remove();
}

// ---- Rešerše
{
  const { ResearchView } = await import('../src/researchview');
  const { addNote, addRef } = await import('../src/research');
  const { editorOf } = await import('../src/noteeditor');
  p.research = undefined;
  const id = addNote(p, { title: 'Pozn', text: 'Text', quote: 'Citát', page: '1' }).id;
  const rid = addRef(p, { title: 'Kniha', authors: [{ family: 'Novák', given: 'Jan' }], publisher: 'Host' } as never).id;
  const root = div();
  const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {} });
  v.setVisible(true);
  v.focusNote(id);
  await settle();
  const f = <T extends HTMLElement = HTMLInputElement>(k: string) => root.querySelector<T>(`[data-field="${k}"]`)!;
  const n = () => p.research!.notes[0];
  f('title').focus();
  remote((q) => Object.assign(q.research!.notes[0], { title: 'Pozn A', text: 'Text A', quote: 'Citát A', page: '2' }), () => v.refresh());
  eq('Rešerše: the note\'s text follows while another field is written in', editorOf(f('text'))?.value, 'Text A');
  remote((q) => (q.research!.notes[0].fm = [{ s: 0, e: 4, k: 'bold' }]), () => v.refresh());
  eq('… its formatting alone too', editorOf(f('text'))?.spans.length, 1);
  remote((q) => delete q.research!.notes[0].fm, () => v.refresh());
  await enter(f('quote'));
  await enter(f('page'));
  await enter(f('title'));
  eq('… quotation, page and title go on from the collaborator\'s text', [n().title, n().text, n().quote, n().page], ['Pozn A + B', 'Text A', 'Citát A + B', '2 + B']);
  v.focusRef(rid);
  await settle();
  const r = () => p.research!.refs[0];
  f('title').focus();
  remote((q) => Object.assign(q.research!.refs[0], { authors: [{ family: 'Nová', given: 'Eva' }], title: 'Kniha A', publisher: 'Host A' }), () => v.refresh());
  await enter(f('publisher'));
  f('authors').focus();
  eq('… a source\'s publisher and authors', [r().publisher, f('authors').value], ['Host A + B', 'Nová, Eva']);
  root.remove();
}

// ---- Beat Board
{
  const { BeatBoard } = await import('../src/beatboard');
  const host = div();
  const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, div());
  const id = newBeat(p.beatBoard, 'lane1', 0, { title: 'Karta', text: 'Popis', length: 2 }).id;
  board.load(p.beatBoard);
  board.setVisible(true);
  await settle();
  const swap = (edit: (q: Project) => void) => {
    board.beforeExternal();
    remote(edit, () => board.refreshExternal());
  };
  board.revealBeat(id);
  await settle();
  const b = () => p.beatBoard.beats.find((x) => x.id === id)!;
  const f = <T extends HTMLElement>(s: string) => host.querySelector<T>(`.bb-inspector ${s}`)!;
  f('.bb-title-input').focus();
  swap((q) => Object.assign(q.beatBoard.beats.find((x) => x.id === id)!, { title: 'Karta A', text: 'Popis A', length: 7 }));
  await enter(f<HTMLTextAreaElement>('.bb-area'));
  board.workChanged();
  const area = f<HTMLTextAreaElement>('.bb-area');
  swap((q) => (q.beatBoard.beats.find((x) => x.id === id)!.text = 'Popis A + B'));
  eq('Beat Board: a text stood in follows once left and entered', area.value, 'Popis A + B');
  area.blur();
  area.focus();
  swap((q) => (q.beatBoard.beats.find((x) => x.id === id)!.text = 'Popis A2'));
  const stood = [area.value];
  swap((q) => (q.beatBoard.beats.find((x) => x.id === id)!.text = 'Popis A + B'));
  eq('Beat Board: a text only stood in follows at once', [...stood, area.value], ['Popis A2', 'Popis A + B']);
  // All around the field is as the project has it: the line, the type, the length – the field is the same one.
  area.setSelectionRange(3, 3);
  swap((q) => {
    const x = q.beatBoard.beats.find((y) => y.id === id)!;
    x.length = 5;
    x.color = '#112233';
    q.beatBoard.canvas.type = { ...q.beatBoard.canvas.type, [id]: 'note' };
  });
  const lens = () => host.querySelectorAll<HTMLInputElement>('.bb-inspector .bb-time input');
  eq('Beat Board: all around the field written in is drawn again (#572)', [lens()[1].value, f('.bb-type[aria-pressed="true"]').textContent, f('.bb-area') === area, document.activeElement === area, area.selectionStart], ['5', 'Poznámka', true, true, 3]);
  type(area, 'Popis A + B');
  eq('… and what is written there goes on into the card', b().text, 'Popis A + B');
  swap((q) => (q.beatBoard.beats.find((x) => x.id === id)!.length = 7));
  const len = host.querySelectorAll<HTMLInputElement>('.bb-inspector .bb-time input')[1];
  len.focus();
  await enter(f<HTMLInputElement>('.bb-title-input'));
  eq('Beat Board: a card\'s title, text and length go on from the collaborator\'s', [b().title, b().text, len.value], ['Karta A + B', 'Popis A + B', '7']);
  // Choices and the button that uses them stay together: a new link, a further scene, a comment with its name (#572).
  const other = newBeat(p.beatBoard, 'lane1', 20, { title: 'Druhá' }).id;
  p.beatBoard.beats.find((x) => x.id === id)!.sceneId = 's1';
  p.blocks.push({ id: 's2', type: 'scene', text: 'EXT. LES - NOC' });
  board.setContext({ ...(board as unknown as { ctx: Parameters<typeof board.setContext>[0] }).ctx, scenes: scenes() });
  setAuthor('');
  board.setVisible(true);
  await settle();
  const color = (c: string) => swap((q) => (q.beatBoard.beats.find((x) => x.id === id)!.color = c));
  const swatch = () => host.querySelector('.bb-inspector .bb-swatches [aria-pressed="true"]')?.getAttribute('aria-label') ?? '';
  const choice = (label: string) => f<HTMLSelectElement>(`select[aria-label="${label}"]`);
  const press = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('.bb-inspector button')].find((x) => x.textContent === text)!;
  const [kind, to] = [choice('Druh nové vazby'), choice('Kartička na druhém konci')];
  kind.value = 'setup';
  kind.dispatchEvent(new Event('change'));
  to.focus();
  to.value = other;
  const before = swatch();
  color(BEAT_COLORS[0]);
  eq('Beat Board: a link being chosen stays, all around it is drawn', [choice('Druh nové vazby').value, choice('Kartička na druhém konci').value, swatch() !== before], ['setup', other, true]);
  press('Přidat vazbu').focus();
  color(BEAT_COLORS[1]);
  eq('… with the focus on its button too', [choice('Druh nové vazby').value, choice('Kartička na druhém konci').value, document.activeElement === press('Přidat vazbu')], ['setup', other, true]);
  swap((q) => void newBeat(q.beatBoard, 'lane1', 30, { title: 'Třetí od A' }));
  to.focus();
  eq('… a colleague\'s new card is offered, the choice stays', [[...to.options].some((o) => o.text === 'Třetí od A'), to.value], [true, other]);
  press('Přidat vazbu').click();
  eq('… and „Přidat vazbu“ makes what is chosen', linksOfBeat(p.beatBoard, id).setsUp.map((l) => l.to), [other]);
  eq('… the focus stays in the row of the links', document.activeElement === choice('Druh nové vazby'), true);
  const more = choice('Další scéna ke kartičce');
  more.focus();
  more.value = 's2';
  color(BEAT_COLORS[0]);
  eq('Beat Board: a further scene being chosen stays', choice('Další scéna ke kartičce').value, 's2');
  press('+ Další scéna').click();
  eq('… and is added', moreScenes(p.beatBoard, id), ['s2']);
  swap((q) => delete q.beatBoard.canvas.scenes);
  press('+ Další scéna').focus();
  swap((q) => Object.assign(q.beatBoard.beats.find((x) => x.id === id)!, { sceneId: undefined, color: BEAT_COLORS[1] }));
  eq('… its row gone (the scene unlinked by a colleague): all is drawn again', [!!choice('Další scéna ke kartičce'), swatch()], [false, `Barva ${BEAT_COLORS[1]}`]);
  color(BEAT_COLORS[0]);
  const [who, say] = [f<HTMLInputElement>('.thread-name'), f<HTMLTextAreaElement>('.thread-input')];
  type(say, 'Komentář B');
  who.focus();
  type(who, 'Tester B');
  color(BEAT_COLORS[1]);
  swap((q) => q.beatBoard.beats.find((x) => x.id === id)!.comments.push({ id: 'kA', author: 'A', text: 'Komentář A', created: '2026-12-24T10:00:00.000Z' }));
  eq('Beat Board: a comment and its name stay together, a colleague\'s comment shows', [f<HTMLTextAreaElement>('.thread-input') === say, f<HTMLInputElement>('.thread-name') === who, host.querySelectorAll('.bb-inspector .thread-item').length], [true, true, 1]);
  who.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  eq('… sent once, signed, both comments there', b().comments.map((c) => [c.author, c.text]), [['A', 'Komentář A'], ['Tester B', 'Komentář B']]);
  setAuthor('Tester B');
  const sel = (kind: string, sid: string) => (board as unknown as { select(s: unknown): void }).select({ kind, id: sid });
  sel('act', p.beatBoard.acts[0].id);
  await settle();
  const alen = f<HTMLInputElement>('input[type=number]');
  alen.focus();
  swap((q) => (q.beatBoard.acts[0].name = 'Akt A'));
  await enter(f<HTMLInputElement>('.bb-title-input'));
  eq('… an act\'s name', p.beatBoard.acts[0].name, 'Akt A + B');
  host.remove();
}

// ---- redrawAround: the field stays, all else is the new drawing's; what works with it stays with it
{
  const { keepWith, redrawAround } = await import('../src/livefield');
  const { captureFocus, releaseFocus } = await import('../src/focusreturn');
  const mk = (n: string, extra = false) => {
    const r = document.createElement('div');
    r.innerHTML = `<h3>${n}</h3>${extra ? '<p>nový</p>' : ''}<div class="row ${n}"><label><span>Název</span><input type="text"></label><button>Přidat</button><i>${n}</i></div><footer>${n}</footer>`;
    keepWith(r.querySelector('input')!, r.querySelector('button')!);
    return r;
  };
  const live = document.body.appendChild(mk('a'));
  const [inp, add] = [live.querySelector('input')!, live.querySelector('button')!];
  inp.focus();
  inp.value = 'psáno';
  eq('redrawAround: drawn', redrawAround(live, mk('b', true), inp), true);
  eq('… all but the field and what works with it', [live.innerHTML.replace(/<input[^>]*>/, '<input>'), live.querySelector('input') === inp, inp.value, live.querySelector('button') === add, document.activeElement === inp], ['<h3>b</h3><p>nový</p><div class="row b"><label><span>Název</span><input></label><button>Přidat</button><i>b</i></div><footer>b</footer>', true, 'psáno', true, true]);
  const none = document.createElement('div');
  none.innerHTML = '<p>nic</p>';
  eq('… a drawing without the field: nothing done', [redrawAround(live, none, inp), live.querySelector('h3')!.textContent], [false, 'b']);
  const two = mk('c');
  two.append(mk('d'));
  eq('… nor when it can\'t be told which one it is', [redrawAround(live, two, inp), live.querySelector('h3')!.textContent], [false, 'b']);
  // The open palette holds the field: the tables wait as while it is written in.
  const { BudgetView } = await import('../src/budgetview');
  const root = div();
  const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {} });
  p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 1, quantity: 1, description: 'Paleta' }), id: 'RP' });
  v.setVisible(true);
  const desc = root.querySelector<HTMLInputElement>('[data-row="RP"] .budget-desc')!;
  desc.focus();
  captureFocus();
  const dlg = document.body.appendChild(document.createElement('dialog'));
  dlg.setAttribute('open', '');
  const search = dlg.appendChild(document.createElement('input'));
  search.focus();
  await settle();
  remote((q) => (q.budget.items.find((x) => x.id === 'RP')!.rate = 7), () => v.refresh());
  await settle();
  remote((q) => (q.budget.items.find((x) => x.id === 'RP')!.description = 'Paleta od A'), () => v.refresh());
  eq('Rozpočet: with the palette open over a field the field stays and follows', [desc.isConnected, desc.value], [true, 'Paleta od A']);
  releaseFocus();
  dlg.remove();
  root.remove();
}

// ---- Beat Board: Zpět of a sequence a colleague was assigned to meanwhile says why it stays (#377 point 9)
{
  const { BeatBoard } = await import('../src/beatboard');
  const { setBoardMark } = await import('../src/work');
  const host = div();
  const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, div());
  delete p.beatBoard.canvas.seq;
  board.load(p.beatBoard);
  board.setVisible(true);
  await settle();
  const inner = board as unknown as { record(): void; changed(): void };
  inner.record();
  p.beatBoard.canvas.seq = { qz: { a: p.beatBoard.acts[0].id, s: 0, l: 5 } };
  inner.changed();
  board.beforeExternal();
  remote((q) => void setBoardMark(q.beatBoard, 'q:qz', { a: { n: 'Kolega' } }), () => board.refreshExternal());
  board.undo();
  const note = host.querySelector<HTMLElement>('.bb-notice');
  eq('Beat Board: Zpět leaves a sequence a colleague changed, and says so', [!!p.beatBoard.canvas.seq?.qz, note?.hidden, note?.textContent], [true, false, 'Tuto změnu mezitím upravil kolega – zůstala beze změny.']);
  host.remove();
}

// ---- What is written into an item a collaborator deletes meanwhile goes into „Konflikty sloučení“ (#571, #572)
{
  const { keepGone } = await import('../src/goneedit');
  const { DELETED_EDIT_MSG } = await import('../src/conflicts');
  const told: string[] = [];
  let ro = false;
  const lost: import('../src/goneedit').LostEdit = (...a) => void keepGone({ project: () => p, change, readOnly: () => ro, say: (t) => told.push(t) }, ...a);
  const kept = () => (p.mergeConflicts ?? []).filter((c) => c.kind === 'deleted').map((c) => [c.place?.col, c.place?.field.replace(/\[.*/, ''), c.other]);
  const fresh = () => {
    p.mergeConflicts = [];
    told.length = 0;
  };
  fresh();
  p.shots = [];
  const sid = addShot(p, 's1', undefined, { name: 'Z', description: 'popis', move: '' }).id;
  lost('shots', p.shots![0], 'name', 'Z od B');
  eq('an item that is there: nothing kept', [kept(), told], [[], []]);
  ro = true;
  lost('shots', { id: 'pryč' }, 'name', 'X');
  ro = false;
  eq('read-only: nothing written', kept(), []);

  // Beat Board: a title, a sequence's name, a comment.
  {
    const { BeatBoard } = await import('../src/beatboard');
    const host = div();
    const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, lost }, div());
    const make = (title: string) => newBeat(p.beatBoard, 'lane1', 40, { title }).id;
    const [x, y] = [make('Mizí'), make('Mizí 2')];
    p.beatBoard.canvas.seq = { qg: { a: p.beatBoard.acts[0].id, s: 0, l: 5, n: 'Sekv' } };
    board.load(p.beatBoard);
    board.setVisible(true);
    const swap = (edit: (q: Project) => void) => {
      board.beforeExternal();
      remote(edit, () => board.refreshExternal());
    };
    const drop = (id: string) => swap((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.id !== id)));
    board.revealBeat(x);
    await settle();
    const title = host.querySelector<HTMLInputElement>('.bb-title-input')!;
    title.focus();
    drop(x);
    type(title, 'Mizí od B');
    await leave(title);
    eq('Beat Board: the title of a deleted card is kept and said', [kept(), told], [[['beats', 'title', 'Mizí od B']], [DELETED_EDIT_MSG]]);
    fresh();
    board.revealBeat(y);
    await settle();
    const ta = host.querySelector<HTMLTextAreaElement>('.thread-input')!;
    ta.focus();
    type(ta, 'komentář B');
    drop(y);
    ta.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    eq('… a comment sent to it', kept(), [['beats', 'comments', 'komentář B']]);
    fresh();
    (board as unknown as { select(s: unknown): void }).select({ kind: 'seq', id: 'qg' });
    await settle();
    const nm = host.querySelector<HTMLInputElement>('.bb-title-input')!;
    nm.focus();
    swap((q) => delete q.beatBoard.canvas.seq);
    type(nm, 'Sekv od B');
    await leave(nm);
    eq('… the name of a sequence', kept(), [['bseq', 'n', 'Sekv od B']]);
    host.remove();
  }
  // A comment only being written: taken for the list once nobody writes in it.
  {
    const { clearDrafts, goneDrafts, renderThread, unsentDraft } = await import('../src/thread');
    clearDrafts(); // (written above and left)
    const box = div();
    renderThread(box, { comments: [], onChange: () => {}, draftKey: 'note:nx' });
    const ta = box.querySelector<HTMLTextAreaElement>('.thread-input')!;
    ta.focus();
    type(ta, '  ');
    const blank = unsentDraft();
    type(ta, 'rozepsaná odpověď');
    const other = (k: string) => k !== 'note:nx';
    const unsent = unsentDraft();
    const writing = goneDrafts(other);
    ta.blur();
    eq('a comment being written: left alone while written in, then handed over once', [writing, goneDrafts(() => true), goneDrafts(other), goneDrafts(other), ta.value], [[], [], [{ key: 'note:nx', text: 'rozepsaná odpověď' }], [], '']);
    eq('#680 a comment not sent is known until it is handed over (spaces are none)', [blank, unsent, unsentDraft()], [false, true, false]);
    box.remove();
  }
  // Rozpočet, Záběry
  {
    const { BudgetView } = await import('../src/budgetview');
    const { ShotView } = await import('../src/shotview');
    fresh();
    const root = div();
    p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 1, quantity: 1, description: 'Mizí' }), id: 'GB' });
    const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {}, lost });
    v.setVisible(true);
    const desc = root.querySelector<HTMLInputElement>('[data-row="GB"] .budget-desc')!;
    desc.focus();
    remote((q) => (q.budget.items = q.budget.items.filter((i) => i.id !== 'GB')), () => v.refresh());
    type(desc, 'Mizí od B');
    await leave(desc);
    eq('Rozpočet: the description of a deleted item', kept(), [['budget', 'description', 'Mizí od B']]);
    fresh();
    p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 1, quantity: 1, description: 'Mizí' }), id: 'GC' });
    v.refresh();
    const rate = [...root.querySelectorAll<HTMLInputElement>('[data-row="GC"] .budget-num')][1];
    rate.focus();
    remote((q) => (q.budget.items = q.budget.items.filter((i) => i.id !== 'GC')), () => v.refresh());
    for (const n of ['1', '12', '125']) type(rate, n);
    await leave(rate);
    eq('… its rate once, as it was left', kept(), [['budget', 'rate', '125']]);
    root.remove();
    fresh();
    const r2 = div();
    const s = new ShotView(r2, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => {}, say: () => {}, lost });
    s.setVisible(true);
    const d2 = r2.querySelector<HTMLTextAreaElement>(`[data-shot="${sid}"] [data-field="description"]`)!;
    d2.focus();
    remote((q) => (q.shots = []), () => s.refresh());
    type(d2, 'popis od B');
    await leave(d2);
    eq('Záběry: the description of a deleted shot', kept(), [['shots', 'description', 'popis od B']]);
    r2.remove();
  }
  // Bible: an entry being edited, the deletion arrives with the focus in it (saved after) and outside it.
  {
    const { BibleView } = await import('../src/bibleview');
    for (const inside of [true, false]) {
      fresh();
      const root = div();
      const e = newEntity('character', 'Mizí');
      p.bible.entities.push(e);
      const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => false, lost } as ConstructorParameters<typeof BibleView>[1], div());
      v.setVisible(true);
      await v.focus(e.id);
      const desc = root.querySelector<HTMLTextAreaElement>('.bible-detail textarea')!;
      desc.focus();
      type(desc, 'popis od B');
      if (!inside) desc.blur();
      remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== e.id)), () => v.refresh());
      if (inside) {
        v.save();
        eq('Bible: … kept before the window may close', kept().length, 1);
      }
      await settle();
      eq(`Bible: the description of a deleted entry (${inside ? 'saved after' : 'drawn again'})`, [kept(), v.isDirty()], [[['bible', 'description', 'popis od B']], false]);
      root.remove();
    }
  }
  // Rešerše
  {
    const { ResearchView } = await import('../src/researchview');
    const { addNote } = await import('../src/research');
    fresh();
    const root = div();
    const id = addNote(p, { title: 'Mizí' })!.id;
    const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {}, lost });
    v.setVisible(true);
    v.focusNote(id);
    await settle();
    const f = root.querySelector<HTMLTextAreaElement>('[data-field="quote"]')!;
    f.focus();
    remote((q) => (q.research!.notes = q.research!.notes.filter((x) => x.id !== id)), () => v.refresh());
    type(f, 'citát od B');
    await leave(f);
    eq('Rešerše: the quotation of a deleted note', kept(), [['rnote', 'quote', 'citát od B']]);
    root.remove();
  }
  // Úkoly
  {
    const { WorkView } = await import('../src/workview');
    fresh();
    p.work = ensureWork(p);
    const t = addTask(p.work!, { text: 'Mizí', by: '' })!;
    const id = (t as unknown as { id?: string }).id ?? p.work!.tasks.find((x) => x.text === 'Mizí')!.id;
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
      lost,
    });
    v.open();
    const f = v.dlg.querySelector<HTMLInputElement>(`[data-key="text-${id}"]`)!;
    f.focus();
    type(f, 'Mizí od B');
    remote((q) => void deleteTask(q.work!, id), () => v.refresh());
    await leave(f);
    eq('Úkoly: the text of a deleted task', kept(), [['wtask', 'text', 'Mizí od B']]);
    v.dlg.close();
  }
  fresh();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
