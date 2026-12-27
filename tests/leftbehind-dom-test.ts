// An item a collaborator deletes while the caret is in it (#620): Tab moves the caret into another field of the same
// item, where the view used to wait on – the deleted day stayed on the screen and could be written into. Every
// surface with fields: the item goes once the field is left, the focus is on its neighbour (or the view itself),
// what was written is in „Konflikty sloučení“ and it is said once.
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
const { addNote, addRef } = await import('../src/research');
const { addTask, addStatus, ensureWork, editWork, deleteTask, deleteStatus } = await import('../src/work');
const { setAuthor } = await import('../src/identity');
const { keepGone } = await import('../src/goneedit');
const { DELETED_EDIT_MSG } = await import('../src/conflicts');
const { GONE_UNDER_CARET } = await import('../src/leftbehind');
const { showContextMenu } = await import('../src/contextmenu');
const { startAnnouncer, SAY_DELAY, SAY_REPEAT } = await import('../src/announce');
const { captureFocus, releaseFocus, restoreFocus } = await import('../src/focusreturn');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
setAuthor('Tester B');
startAnnouncer();

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
]);
const scenes = () => getScenes(p.blocks);
const change = () => {};
const told: string[] = [];
const lost: import('../src/goneedit').LostEdit = (...a) => void keepGone({ project: () => p, change, readOnly: () => false, say: (t) => told.push(t) }, ...a);
/** A collaborator's edit as main.ts applies it: every section a new object in the same project, the view told. */
const remote = (edit: (q: Project) => void, refresh: () => void) => {
  const next = clone(p);
  edit(next);
  applySharedBoard(p.beatBoard, next.beatBoard);
  for (const k of ['schedule', 'bible', 'budget', 'shots', 'research', 'work'] as const) (p as unknown as Record<string, unknown>)[k] = next[k];
  refresh();
};
const type = (el: HTMLElement, v: string) => {
  (el as HTMLInputElement).value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
};
/** Tab (a click) from one field into another: change, then the focus moves. */
const tab = async (from: HTMLElement, to: HTMLElement) => {
  from.dispatchEvent(new Event('change', { bubbles: true }));
  to.focus();
  await settle();
};
const div = () => document.body.appendChild(document.createElement('div'));
const kept = () => (p.mergeConflicts ?? []).filter((c) => c.kind === 'deleted').map((c) => [c.place?.col, c.place?.field, c.other]);
/** The lines read, counted as they come (each leaves its region after a while). */
let saidLines = 0;
new MutationObserver((ms) => {
  for (const m of ms) for (const n of m.addedNodes) if ((m.target as Element).hasAttribute?.('aria-live') && n.textContent === GONE_UNDER_CARET) saidLines++;
}).observe(document.body, { subtree: true, childList: true });
const saidCount = () => saidLines;
/** How many times it was said since `n`. */
const saidSince = async (n: number) => {
  await wait(SAY_DELAY * 2 + 60);
  return saidCount() - n;
};

interface Surface {
  name: string;
  /** Two fields of the item `i` (0 = the first one). */
  fields(i: number): [HTMLElement, HTMLElement];
  /** The collaborator deletes the item `i`. */
  drop(i: number): void;
  /** The item is on the screen. */
  shown(i: number): boolean;
  /** The focus is where it belongs once the item `i` is gone. */
  at(i: number): boolean;
  /** The kept record of the text „text od B“. */
  record: [string, string];
  /** Another field of the view, outside the item (none: the panel shows one item). */
  other?(): HTMLElement;
}

/** Three items each: 0 = Tab after writing, 1 = Tab after nothing, 2 = the last one (nothing beside it is left). */
async function check(s: Surface) {
  p.mergeConflicts = [];
  told.length = 0;
  await wait(SAY_REPEAT); // (what the section before said is out)
  let n = saidCount();
  {
    const [a, b] = s.fields(0);
    a.focus();
    s.drop(0);
    eq(`${s.name}: the field being written in stays`, [a.isConnected, document.activeElement === a], [true, true]);
    type(a, 'text od B');
    await tab(a, b);
    eq('… Tab into the next field of the deleted item: it is gone', [s.shown(0), b.isConnected && s.shown(0)], [false, false]);
    eq('… the caret is on its neighbour', s.at(0), true);
    eq('… the text is in the conflicts', kept(), [[...s.record, 'text od B']]);
    eq('… said once, by the message about the text', [told, await saidSince(n)], [[DELETED_EDIT_MSG], 0]);
  }
  p.mergeConflicts = [];
  told.length = 0;
  await wait(SAY_REPEAT);
  n = saidCount();
  {
    const [a, b] = s.fields(1);
    a.focus();
    s.drop(1);
    b.focus();
    await settle();
    eq('… nothing written: gone too, the caret beside', [s.shown(1), s.at(1)], [false, true]);
    eq('… nothing kept, said once', [kept(), told, await saidSince(n)], [[], [], 1]);
  }
  if (s.other) {
    await wait(SAY_REPEAT);
    n = saidCount();
    const [a] = s.fields(2);
    a.focus();
    s.drop(2);
    const o = s.other();
    await tab(a, o);
    eq('… left for another field: gone, that field keeps the caret, said once', [s.shown(2), document.activeElement === o || (document.activeElement as HTMLElement)?.className === o.className, await saidSince(n)], [false, true, 1]);
  }
}

/** The collaborator deletes the item while a menu clicked from its field is open (#763): said and gone once the field is left. */
async function underMenu(name: string, [a, b]: HTMLElement[], drop: () => void, shown: () => boolean) {
  p.mergeConflicts = [];
  await wait(SAY_REPEAT);
  const n = saidCount();
  const button = document.body.appendChild(document.createElement('button'));
  a.focus();
  button.dispatchEvent(new Event('pointerdown', { bubbles: true }));
  button.focus();
  button.dispatchEvent(new Event('pointerup', { bubbles: true }));
  showContextMenu(0, 0, [{ label: 'Nic' }], { opener: button });
  await settle();
  drop();
  await settle();
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  eq(`${name}: deleted under a menu, closed: the focus back in the field`, [a.isConnected, document.activeElement === a], [true, true]);
  b.focus();
  await settle();
  eq('… left: gone, the focus not lost, said once', [shown(), document.activeElement === document.body, await saidSince(n)], [false, false, 1]);
  button.remove();
}

const q$ = <T extends HTMLElement = HTMLElement>(root: ParentNode, sel: string) => root.querySelector<T>(sel)!;
const within = (sel: string) => !!document.activeElement?.closest(sel);

// ---- Natáčení
{
  const { Stripboard } = await import('../src/stripboard');
  const day = (n: number) => ({ id: `d${n}`, date: `2027-01-0${n}`, title: `T${n}`, callTime: '07:00', notes: `D${n}`, items: [] as Project['schedule']['days'][number]['items'] });
  p.schedule.days.push(day(0 + 1), day(2), day(3), day(4));
  const root = div();
  const v = new Stripboard(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => false, exportPdf: () => {}, say: (t) => told.push(t) });
  v.setVisible(true);
  const f = (id: string) => [...root.querySelectorAll<HTMLInputElement>(`[data-day="${id}"] .sched-day-title`)];
  const ids = ['d2', 'd3', 'd1'];
  await check({
    name: 'Natáčení',
    fields: (i) => [f(ids[i])[1], f(ids[i])[0]],
    drop: (i) => remote((q) => (q.schedule.days = q.schedule.days.filter((d) => d.id !== ids[i])), () => v.refresh()),
    shown: (i) => !!q$(root, `[data-day="${ids[i]}"]`),
    at: (i) => within(`[data-day="${i === 0 ? 'd3' : 'd4'}"]`),
    record: ['sdays', 'notes'],
    other: () => f('d4')[0],
  });
  // The last day: nothing beside it – the view itself.
  const [title, notes] = f('d4');
  title.focus();
  remote((q) => (q.schedule.days = []), () => v.refresh());
  notes.focus();
  await settle();
  eq('Natáčení: the last day gone: the focus on the view, named', [document.activeElement === root, root.getAttribute('aria-label'), !!q$(root, '[data-day]')], [true, 'Natáčení', false]);

  // The window left and back (the field is still the focused one), the palette over the field: nothing goes.
  p.schedule.days.push(day(5), day(6), day(7));
  v.refresh();
  v.setVisible(true);
  const [t5, n5] = f('d5');
  const dropDay = (id: string) => remote((q) => (q.schedule.days = q.schedule.days.filter((d) => d.id !== id)), () => v.refresh());
  t5.focus();
  dropDay('d5');
  t5.dispatchEvent(new FocusEvent('blur'));
  await settle();
  eq('another window and back: still there, the caret in it', [t5.isConnected, document.activeElement === t5], [true, true]);
  const back = captureFocus();
  const pal = document.body.appendChild(document.createElement('dialog'));
  const palIn = pal.appendChild(document.createElement('input'));
  pal.setAttribute('open', '');
  palIn.focus();
  await settle();
  eq('the palette over the field: still there', t5.isConnected, true);
  restoreFocus(back);
  pal.remove();
  eq('… and the focus comes back to it', document.activeElement === t5, true);
  // The button of the mouse pressed: the click is never lost, the day goes after it.
  document.dispatchEvent(new Event('pointerdown'));
  n5.focus();
  await settle();
  eq('a press in progress: nothing drawn under the pointer', n5.isConnected, true);
  document.dispatchEvent(new Event('pointerup'));
  await settle();
  eq('… after it the day is gone, the caret on its neighbour', [t5.isConnected, within('[data-day="d6"]')], [false, true]);
  // Brought back before the field is left (a collaborator's Zpět): it stays.
  const [t6, n6] = f('d6');
  t6.focus();
  const d6 = clone(p.schedule.days.find((d) => d.id === 'd6')!);
  dropDay('d6');
  remote((q) => q.schedule.days.unshift(d6), () => v.refresh());
  n6.focus();
  await settle();
  eq('brought back meanwhile: it stays, with the caret', [!!q$(root, '[data-day="d6"]'), within('[data-day="d6"]')], [true, true]);
  // A button of the deleted day focused (nothing being written): the day goes at once.
  q$<HTMLButtonElement>(root, '[data-day="d6"] button').focus();
  dropDay('d6');
  eq('a button in the deleted day: gone at once, the focus beside', [!!q$(root, '[data-day="d6"]'), within('[data-day="d7"]')], [false, true]);
  // A banner's text written in a day deleted whole: kept under the banner, said once.
  p.schedule.days.unshift({ ...day(5), id: 'dB', items: [{ id: 'ob', isBanner: true, bannerKind: 'note', label: 'Oběd' } as never] });
  v.setVisible(true);
  {
    p.mergeConflicts = [];
    told.length = 0;
    await wait(SAY_REPEAT);
    const n = saidCount();
    const label = q$<HTMLInputElement>(root, '[data-id="ob"] input');
    label.focus();
    dropDay('dB');
    type(label, 'Oběd od B');
    await tab(label, f('dB')[0]);
    eq('a banner of a deleted day: gone with the day, its text kept, said once', [!!q$(root, '[data-day="dB"]'), kept(), told, await saidSince(n)], [false, [['strips', 'label', 'Oběd od B']], [DELETED_EDIT_MSG], 0]);
  }
  // „+ Oběd“ of another day clicked from a field of a deleted one (#680): the lunch is there, the focus on the button.
  {
    p.schedule.days.unshift({ ...day(5), id: 'dL' });
    v.setVisible(true);
    f('dL')[0].focus();
    dropDay('dL');
    const lunch = () => [...root.querySelectorAll<HTMLButtonElement>('[data-day="d7"] button')].find((b) => b.textContent === '+ Oběd')!;
    const pressed = lunch();
    pressed.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    pressed.focus();
    await settle();
    pressed.dispatchEvent(new Event('pointerup', { bubbles: true }));
    pressed.click();
    await settle();
    eq('#680 „+ Oběd“ from a deleted day: added once, the day gone, the focus on the button', [q$(root, '[data-day="d7"]').querySelectorAll('.strip').length, pressed.isConnected, !!q$(root, '[data-day="dL"]'), document.activeElement === lunch()], [1, false, false, true]);
    // … also when nothing was deleted (the view is drawn again either way).
    p.schedule.days.unshift({ ...day(5), id: 'd0' });
    v.setVisible(true);
    lunch().click();
    eq('#680 … and again', [q$(root, '[data-day="d7"]').querySelectorAll('.strip').length, document.activeElement === lunch()], [2, true]);
    const key = (repeat: boolean) => lunch().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', repeat, bubbles: true, cancelable: true }));
    eq('#680 Enter held down adds no more of them', [key(false), key(true)], [true, false]);
    p.schedule.days.shift();
    p.schedule.days.find((d) => d.id === 'd7')!.items = [];
    v.setVisible(true);
  }
  p.schedule.days.unshift({ ...day(5), id: 'dM' });
  v.setVisible(true);
  await underMenu('Natáčení', f('dM'), () => dropDay('dM'), () => !!q$(root, '[data-day="dM"]'));
  // … an item of a day's menu chosen instead: the new strip shows, said too. Deleted under the menu, or before it.
  for (const before of [false, true]) {
    p.schedule.days.unshift({ ...day(5), id: 'dN' });
    v.setVisible(true);
    await wait(SAY_REPEAT);
    const n = saidCount();
    const more = () => q$(root, '[data-day="d7"] [aria-haspopup="menu"]');
    f('dN')[0].focus();
    if (before) dropDay('dN');
    more().dispatchEvent(new Event('pointerdown', { bubbles: true }));
    more().focus();
    more().dispatchEvent(new Event('pointerup', { bubbles: true }));
    more().click();
    await settle();
    if (!before) dropDay('dN');
    q$(document, '[role="menuitem"]').click();
    await settle();
    eq(`… an item chosen in the menu (deleted ${before ? 'before' : 'under'} it): the strip shows, the deleted day gone, the focus on the button, said once`, [root.querySelectorAll('[data-day="d7"] .banner').length, !!q$(root, '[data-day="dN"]'), document.activeElement === more(), await saidSince(n)], [1, false, true, 1]);
    p.schedule.days.find((x) => x.id === 'd7')!.items = [];
    v.setVisible(true);
  }
  // From one deleted day into another deleted one.
  p.schedule.days.push(day(8), day(9));
  v.setVisible(true);
  f('d7')[0].focus();
  remote((q) => (q.schedule.days = q.schedule.days.filter((d) => d.id === 'd9')), () => v.refresh());
  f('d8')[0].focus();
  await settle();
  eq('into another deleted day: both gone, the caret in the one that is there', [root.querySelectorAll('[data-day]').length, within('[data-day="d9"]')], [1, true]);
  root.remove();
}

// ---- Rozpočet
{
  const { BudgetView } = await import('../src/budgetview');
  const mk = (id: string) => ({ ...newItem('crew', { unit: 'day', rate: 10, quantity: 1, description: id }), id });
  p.budget.items.push(mk('R1'), mk('R2'), mk('R3'), mk('R4'));
  const root = div();
  const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {}, lost });
  v.setVisible(true);
  const row = (id: string) => q$(root, `[data-row="${id}"]`);
  const ids = ['R2', 'R3', 'R1'];
  await check({
    name: 'Rozpočet',
    fields: (i) => [q$(row(ids[i]), '.budget-desc'), q$(row(ids[i]), '.budget-num')],
    drop: (i) => remote((q) => (q.budget.items = q.budget.items.filter((x) => x.id !== ids[i])), () => v.refresh()),
    shown: (i) => !!row(ids[i]),
    at: (i) => within(`[data-row="${i === 0 ? 'R3' : 'R4'}"]`),
    record: ['budget', 'description'],
    other: () => q$(row('R4'), '.budget-desc'),
  });
  p.budget.items.unshift(mk('R5'));
  v.setVisible(true);
  await underMenu('Rozpočet', [q$(row('R5'), '.budget-desc'), q$(row('R5'), '.budget-num')], () => remote((q) => (q.budget.items = q.budget.items.filter((x) => x.id !== 'R5')), () => v.refresh()), () => !!row('R5'));
  // A line from the Bible: its entry deleted.
  const e = newEntity('character', 'Jana', { dayRate: 500 } as never);
  p.bible.entities.push(e);
  v.setVisible(true);
  const rate = q$<HTMLInputElement>(root, `[data-entity="${e.id}"] input`);
  rate.focus();
  remote((q) => (q.budget.items[0].rate = 11), () => v.refresh());
  const r4 = q$(row('R4'), '.budget-desc');
  await wait(SAY_REPEAT);
  const n = saidCount();
  r4.focus();
  await settle();
  eq('a line from the Bible whose entry is there stays, nothing is said', [!!q$(root, `[data-entity="${e.id}"]`), await saidSince(n)], [true, 0]);
  q$<HTMLInputElement>(root, `[data-entity="${e.id}"] input`).focus();
  remote((q) => (q.bible.entities = []), () => v.refresh());
  q$(row('R4'), '.budget-desc').focus();
  await settle();
  eq('… its entry deleted: gone once left', [!!q$(root, '[data-entity]'), within('[data-row="R4"]')], [false, true]);
  root.remove();
}

// ---- Záběry
{
  const { ShotView } = await import('../src/shotview');
  p.shots = [];
  const ids = ['Z1', 'Z2', 'Z3', 'Z4'].map((name) => addShot(p, 's1', undefined, { name, description: '', move: '' }).id);
  const root = div();
  const v = new ShotView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => {}, say: () => {}, lost });
  v.setVisible(true);
  const order = [ids[1], ids[2], ids[0]];
  const shot = (id: string) => q$(root, `[data-shot="${id}"]`);
  await check({
    name: 'Záběry',
    fields: (i) => [q$(shot(order[i]), '[data-field="description"]'), q$(shot(order[i]), '.shot-name')],
    drop: (i) => remote((q) => (q.shots = q.shots!.filter((x) => x.id !== order[i])), () => v.refresh()),
    shown: (i) => !!shot(order[i]),
    at: (i) => within(`[data-shot="${i === 0 ? ids[2] : ids[3]}"]`),
    record: ['shots', 'description'],
    other: () => q$(shot(ids[3]), '.shot-name'),
  });
  const z5 = addShot(p, 's1', undefined, { name: 'Z5', description: '', move: '' }).id;
  v.setVisible(true);
  await underMenu('Záběry', [q$(shot(z5), '[data-field="description"]'), q$(shot(z5), '.shot-name')], () => remote((q) => (q.shots = q.shots!.filter((x) => x.id !== z5)), () => v.refresh()), () => !!shot(z5));
  root.remove();
}

// ---- Rešerše: a note, a source
{
  const { ResearchView } = await import('../src/researchview');
  const notes = ['A', 'B', 'C', 'D'].map((t) => addNote(p, { title: `Poznámka ${t}` })!.id);
  const root = div();
  let v!: InstanceType<typeof ResearchView>;
  const told2: string[] = [];
  // (As in the app: a change made here draws the view again.)
  v = new ResearchView(root, { project: () => p, scenes, change: () => v.refresh(), readOnly: () => false, skipped: () => {}, say: (t) => told2.push(t), openScene: () => {}, openEntity: () => {}, openCite: () => {}, lost });
  v.setVisible(true);
  const pane = (id: string) => q$(root, `[data-note="${id}"]`);
  const items = () => [...root.querySelectorAll<HTMLElement>('.rs-item')].map((x) => x.dataset.id!);
  const near = new Map<string, string>();
  await check({
    name: 'Rešerše (poznámka)',
    fields: (i) => {
      v.focusNote(notes[i]);
      const l = items();
      const at = l.indexOf(notes[i]);
      near.set(notes[i], l[at + 1] ?? l[at - 1]);
      return [q$(pane(notes[i]), '[data-field="quote"]'), q$(pane(notes[i]), '[data-field="title"]')];
    },
    drop: (i) => remote((q) => (q.research!.notes = q.research!.notes.filter((x) => x.id !== notes[i])), () => v.refresh()),
    shown: (i) => !!pane(notes[i]) || items().includes(notes[i]),
    at: (i) => (document.activeElement as HTMLElement).dataset.id === near.get(notes[i]),
    record: ['rnote', 'quote'],
  });
  const e5 = addNote(p, { title: 'Poznámka E' })!.id;
  v.focusNote(e5);
  await underMenu('Rešerše', [q$(pane(e5), '[data-field="quote"]'), q$(pane(e5), '[data-field="title"]')], () => remote((q) => (q.research!.notes = q.research!.notes.filter((x) => x.id !== e5)), () => v.refresh()), () => !!pane(e5) || items().includes(e5));
  // Deleted here: never said as a collaborator's.
  await wait(SAY_REPEAT);
  const n = saidCount();
  v.focusNote(notes[2]);
  await settle();
  q$(pane(notes[2]), '[data-field="title"]').focus();
  const del = [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => /^Smazat/.test(b.getAttribute('aria-label') ?? b.title ?? '') && pane(notes[2]).contains(b));
  if (del) {
    del.focus();
    del.click();
    await settle();
    eq('Rešerše: an own deletion is only said as such', [!!pane(notes[2]), told2.some((t) => t.includes('smazána')), await saidSince(n)], [false, true, 0]);
  } else eq('(the button that deletes the note)', false, true);
  const refs = ['X', 'Y', 'Z'].map((title) => addRef(p, { type: 'book', title } as never)!.id);
  const rp = (id: string) => q$(root, `[data-ref="${id}"]`);
  await check({
    name: 'Rešerše (zdroj)',
    fields: (i) => {
      v.focusRef(refs[i]);
      const l = items();
      const at = l.indexOf(refs[i]);
      near.set(refs[i], l[at + 1] ?? l[at - 1]);
      const f = [...rp(refs[i]).querySelectorAll<HTMLElement>('input[data-field], textarea[data-field]')];
      const t = f.find((x) => x.dataset.field === 'title')!;
      return [t, f.find((x) => x !== t)!];
    },
    drop: (i) => remote((q) => (q.research!.refs = q.research!.refs.filter((x) => x.id !== refs[i])), () => v.refresh()),
    shown: (i) => !!rp(refs[i]) || items().includes(refs[i]),
    at: (i) => (document.activeElement as HTMLElement).dataset.id === near.get(refs[i]),
    record: ['rref', 'title'],
  });
  root.remove();
}

// ---- Bible
{
  const { BibleView } = await import('../src/bibleview');
  p.bible.entities = ['Adam', 'Bára', 'Cyril', 'Dana'].map((n) => newEntity('character', n));
  const ids = p.bible.entities.map((e) => e.id);
  const root = div();
  const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => false, lost } as ConstructorParameters<typeof BibleView>[1], div());
  v.setVisible(true);
  const order = [ids[1], ids[2]];
  await v.focus(order[0]);
  await settle();
  const list = (id: string) => q$(root, `.bible-item[data-id="${id}"]`);
  const fields = (): [HTMLTextAreaElement, HTMLInputElement] => [q$<HTMLTextAreaElement>(root, '.bible-detail textarea'), q$<HTMLInputElement>(root, '.bible-detail input[name="name"]')];
  const drop = (i: number) => remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== order[i])), () => v.refresh());
  const shown = (i: number) => !!q$(root, '.bible-detail input[name="name"]') || !!list(order[i]);
  const at = (i: number) => document.activeElement === list(ids[i + 2]);
  const open = async () => {
    await v.focus(order[1]);
    await settle();
  };
  {
    p.mergeConflicts = [];
    told.length = 0;
    const n = saidCount();
    const [a, b] = fields();
    a.focus();
    drop(0);
    type(a, 'text od B');
    await tab(a, b);
    eq('Bible: Tab into the next field of the deleted entry: it is gone, the caret on its neighbour in the list', [shown(0), at(0)], [false, true]);
    eq('… the text is in the conflicts, said once', [kept(), told, await saidSince(n)], [[['bible', 'description', 'text od B']], [DELETED_EDIT_MSG], 0]);
  }
  {
    p.mergeConflicts = [];
    told.length = 0;
    await wait(SAY_REPEAT);
    await open();
    const n = saidCount();
    const [a, b] = fields();
    a.focus();
    drop(1);
    b.focus();
    await settle();
    eq('… nothing written: gone too, said once', [shown(1), at(1), kept(), await saidSince(n)], [false, true, [], 1]);
  }
  // Enter in the deleted entry saves it into the conflicts: the caret on the neighbour, not lost.
  {
    const e = newEntity('character', 'Adéla');
    p.bible.entities.push(e);
    await v.focus(e.id);
    await settle();
    p.mergeConflicts = [];
    const name = fields()[1];
    name.focus();
    remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== e.id)), () => v.refresh());
    type(name, 'Adéla od B');
    name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    await settle();
    eq('… Enter in the deleted entry: kept once, the caret in the list', [kept(), document.activeElement?.className.includes('bible-item'), !!q$(root, '.bible-detail input[name="name"]')], [[['bible', 'name', 'Adéla od B']], true, false]);
    p.mergeConflicts = [];
  }
  // Another entry chosen from the list: no question about the deleted one, its text is kept.
  {
    await v.focus(ids[0]);
    await settle();
    const [a] = fields();
    a.focus();
    remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== ids[0])), () => v.refresh());
    type(a, 'psáno do smazané');
    list(ids[3]).focus();
    list(ids[3]).click();
    await settle();
    eq('… another entry clicked: shown without a question, the text kept', [q$<HTMLInputElement>(root, '.bible-detail input[name="name"]')?.value, !!document.querySelector('dialog[open]'), kept()], ['Dana', false, [['bible', 'description', 'psáno do smazané']]]);
  }
  // The open entry deleted with the caret elsewhere, another one opened and left: nothing is said about it.
  {
    const e = newEntity('character', 'Filip');
    p.bible.entities.push(e);
    await v.focus(e.id);
    await settle();
    await wait(SAY_REPEAT);
    const n = saidCount();
    list(ids[3]).focus();
    remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== e.id)), () => v.refresh());
    list(ids[3]).click();
    await settle();
    const [a, b] = fields();
    a.focus();
    b.focus();
    await settle();
    eq('… deleted with the caret elsewhere: nothing said later', [document.activeElement === b, await saidSince(n)], [true, 0]);
  }
  // Left through the palette (a command goes elsewhere: no field is left then), then another entry opened and left.
  {
    const e = newEntity('character', 'Gita');
    p.bible.entities.push(e);
    await v.focus(e.id);
    await settle();
    fields()[0].focus();
    remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== e.id)), () => v.refresh());
    captureFocus();
    const pal = document.body.appendChild(document.createElement('dialog'));
    const palIn = pal.appendChild(document.createElement('input'));
    pal.setAttribute('open', '');
    palIn.focus();
    await settle();
    releaseFocus();
    list(ids[3]).focus();
    pal.remove();
    v.refresh();
    list(ids[3]).click();
    await wait(SAY_REPEAT);
    const n = saidCount();
    const [a, b] = fields();
    a.focus();
    b.focus();
    await settle();
    eq('… left through the palette: nothing said in another entry', [document.activeElement === b, await saidSince(n)], [true, 0]);
  }
  // Nothing written, another entry clicked: said too.
  {
    const e = newEntity('character', 'Eva');
    p.bible.entities.push(e);
    await v.focus(e.id);
    await settle();
    await wait(SAY_REPEAT);
    const n = saidCount();
    fields()[0].focus();
    remote((q) => (q.bible.entities = q.bible.entities.filter((x) => x.id !== e.id)), () => v.refresh());
    document.dispatchEvent(new Event('pointerdown'));
    list(ids[3]).focus();
    document.dispatchEvent(new Event('pointerup'));
    list(ids[3]).click();
    await settle();
    eq('… nothing written, another entry clicked: shown, said once', [q$<HTMLInputElement>(root, '.bible-detail input[name="name"]')?.value, await saidSince(n)], ['Dana', 1]);
  }
  root.remove();
}

// ---- Beat Board (its inspector)
{
  const { BeatBoard } = await import('../src/beatboard');
  const host = div();
  const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, lost, conflicts: () => p.mergeConflicts }, div());
  const ids = [newBeat(p.beatBoard, 'lane1', 40, { title: 'K1' }).id, newBeat(p.beatBoard, 'lane1', 60, { title: 'K2' }).id];
  board.load(p.beatBoard);
  board.setVisible(true);
  for (const id of ids) {
    board.revealBeat(id);
    await settle();
    const wrote = id === ids[0];
    p.mergeConflicts = [];
    told.length = 0;
    await wait(SAY_REPEAT);
    const n = saidCount();
    const title = q$<HTMLInputElement>(host, '.bb-title-input');
    const next = q$<HTMLElement>(host, 'textarea.bb-area');
    title.focus();
    board.beforeExternal();
    remote((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.id !== id)), () => board.refreshExternal());
    eq('Beat Board: the field being written in stays', title.isConnected, true);
    if (wrote) type(title, 'text od B');
    await tab(title, next);
    eq(`… Tab: the panel is closed, the focus on the board (${wrote ? 'written' : 'nothing written'})`, [!!q$(host, '.bb-title-input'), host.classList.contains('has-inspector'), document.activeElement === host], [false, false, true]);
    eq('… the text in the conflicts, said once', [kept(), told, await saidSince(n)], wrote ? [[['beats', 'title', 'text od B']], [DELETED_EDIT_MSG], 0] : [[], [], 1]);
  }
  // Brought back before the field is left: it stays, chosen, and what is written goes into it.
  {
    const id = newBeat(p.beatBoard, 'lane1', 80, { title: 'K3' }).id;
    board.load(p.beatBoard);
    board.revealBeat(id);
    await settle();
    p.mergeConflicts = [];
    await wait(SAY_REPEAT);
    const n = saidCount();
    const title = q$<HTMLInputElement>(host, '.bb-title-input');
    title.focus();
    const was = clone(p.beatBoard.beats.find((b) => b.id === id)!);
    const swap = (edit: (q: Project) => void) => {
      board.beforeExternal();
      remote(edit, () => board.refreshExternal());
    };
    swap((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.id !== id)));
    swap((q) => void q.beatBoard.beats.push(was));
    const now = q$<HTMLInputElement>(host, '.bb-title-input');
    type(now, 'K3 od B');
    await tab(now, q$<HTMLElement>(host, 'textarea.bb-area'));
    eq('Beat Board: a card brought back meanwhile stays open, the text goes into it', [host.classList.contains('has-inspector'), p.beatBoard.beats.find((b) => b.id === id)?.title, kept(), await saidSince(n)], [true, 'K3 od B', [], 0]);
    eq('… and it is the chosen one again', (board as unknown as { sel: { id: string } | null }).sel?.id, id);
  }
  host.remove();
}

// ---- Úkoly a stavy
{
  const { WorkView } = await import('../src/workview');
  const w = ensureWork(p);
  w.tasks = [];
  w.statuses = [];
  for (const text of ['U1', 'U2', 'U3', 'U4']) addTask(w, { text, by: '' });
  for (const name of ['S1', 'S2', 'S3', 'S4']) addStatus(w, name, '#112233');
  const v = new WorkView({
    project: () => p,
    ui: { work: () => p.work!, me: () => null, people: () => [], askName: async () => null, setMyName: () => {}, addSuggested: () => false, manageStatuses: () => {} },
    locked: () => null,
    // (As workapp.ts: the dialog is told of its own change too.)
    edit: (f) => {
      if (!editWork(p, f)) return false;
      v.refresh();
      return true;
    },
    undo: () => {},
    redo: () => {},
    scenes: () => [],
    cards: () => [],
    refName: () => '',
    openRef: () => {},
    say: () => {},
    lost,
  });
  const w0 = () => p.work!;
  const key = (k: string) => q$<HTMLInputElement>(v.dlg, `[data-key="${CSS.escape(k)}"]`);
  const li = (kind: string, id: string) => q$(v.dlg, `[data-item="${kind}:${id}"]`);
  const one = async (name: string, kind: 'task' | 'status', field: string, next: string, drop: (q: Project, id: string) => void, record: [string, string]) => {
    v.open(kind === 'task' ? 'tasks' : 'statuses');
    const l = [...v.dlg.querySelectorAll<HTMLElement>('[data-item]')].map((x) => x.dataset.item!.slice(kind.length + 1));
    p.mergeConflicts = [];
    told.length = 0;
    await wait(SAY_REPEAT);
    let n = saidCount();
    const a = key(`${field}-${l[1]}`);
    a.focus();
    type(a, 'text od B');
    remote((q) => drop(q, l[1]), () => v.refresh());
    eq(`${name}: the field being written in stays`, [a.isConnected, document.activeElement === a], [true, true]);
    await tab(a, key(`${next}-${l[1]}`));
    eq('… Tab into the next field of the deleted item: gone, the caret on its neighbour', [!!li(kind, l[1]), !!li(kind, l[2])?.contains(document.activeElement)], [false, true]);
    eq('… the text in the conflicts, said once', [kept(), told, await saidSince(n)], [[[...record, 'text od B']], [DELETED_EDIT_MSG], 0]);
    // Only stood in: gone at once.
    await wait(SAY_REPEAT);
    n = saidCount();
    key(`${field}-${l[2]}`).focus();
    remote((q) => drop(q, l[2]), () => v.refresh());
    await settle();
    eq('… nothing written: gone at once, the caret beside, said once', [!!li(kind, l[2]), !!li(kind, l[3])?.contains(document.activeElement), await saidSince(n)], [false, true, 1]);
    // The last ones: the field of a new one.
    key(`${field}-${l[3]}`).focus();
    remote((q) => [l[0], l[3]].forEach((id) => drop(q, id)), () => v.refresh());
    await settle();
    eq('… none left: the caret in the field / on the button of a new one', (document.activeElement as HTMLElement).dataset.key, kind === 'task' ? 'new-task' : 'add-status');
    v.dlg.close();
  };
  // Deleted here by its ×: never said as a collaborator's.
  for (const kind of ['task', 'status'] as const) {
    v.open(kind === 'task' ? 'tasks' : 'statuses');
    await wait(SAY_REPEAT);
    const n = saidCount();
    const l = [...v.dlg.querySelectorAll<HTMLElement>('[data-item]')];
    const x = [...l[0].querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '×')!;
    x.focus();
    x.click();
    await settle();
    eq(`Úkoly a stavy: an own deletion (${kind}) is not a collaborator's`, [v.dlg.querySelectorAll('[data-item]').length, await saidSince(n)], [l.length - 1, 0]);
    v.dlg.close();
  }
  addTask(w0(), { text: 'U5', by: '' });
  addStatus(w0(), 'S5', '#112233');
  await one('Úkoly', 'task', 'text', 'done', (q, id) => void deleteTask(q.work!, id), ['wtask', 'text']);
  await one('Stavy', 'status', 'name', 'color', (q, id) => void deleteStatus(q.work!, id), ['wst', 'name']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
