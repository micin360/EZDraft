// A collaborator's change shows at once wherever the focus is (#696, D-246): two devices (SyncEngine, as
// controller.ts), the focus on a button or in another field of the workspace. What has the focus stays the very
// same element – its caret, its unsaved text, its click – and all around it is drawn from the project.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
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
const { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } = await import('../src/cloud/engine');
const { newItem } = await import('../src/budget');
const { newEntity } = await import('../src/bible');
const { addShot } = await import('../src/shots');
const { newBeat } = await import('../src/story');
const { addNote } = await import('../src/research');
const { followProject, onClash } = await import('../src/livefield');
const { saveAsAlt, altsFor } = await import('../src/alts');
const { holdScroll, redrawKeeping, seenItems, twinOf } = await import('../src/redraw');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const div = () => document.body.appendChild(document.createElement('div'));
const mouse = (el: Element, t: string) => el.dispatchEvent(new Event(t, { bubbles: true }));
const type = (el: HTMLInputElement | HTMLTextAreaElement, v: string, at = v.length) => {
  el.value = v;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.setSelectionRange(at, at);
};
const caret = (el: HTMLInputElement | HTMLTextAreaElement) => [el.value, el.selectionStart, document.activeElement === el];
const button = (root: ParentNode, text: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;

/** This device (`p`, the views) and a collaborator's one. */
let p: Project = newProject();
let theirs: Project = p;
let [here, there] = [new SyncEngine(), new SyncEngine()];
const start = (q: Project) => {
  [here, there] = [new SyncEngine(), new SyncEngine()];
  here.seed(q);
  p = here.read(q);
  Y.applyUpdate(there.doc, Y.encodeStateAsUpdate(here.doc), REMOTE_ORIGIN);
  theirs = there.read(newProject());
};
const send = (from: typeof here, to: typeof here, act: () => void) => {
  const out: Uint8Array[] = [];
  const f = (u: Uint8Array, o: unknown) => void (o === LOCAL_ORIGIN && out.push(u));
  from.doc.on('update', f);
  act();
  from.doc.off('update', f);
  for (const u of out) Y.applyUpdate(to.doc, u, REMOTE_ORIGIN);
};
/** What is saved here goes to the other device. */
const change = () => {
  send(here, there, () => here.pushData(p));
  theirs = there.read(theirs);
};
/** The collaborator's edit arrives (main.ts applyRemoteProject: the sections of the same project replaced). */
const remote = async (edit: (q: Project) => void, refresh: () => void) => {
  const next = clone(theirs);
  edit(next);
  theirs = next;
  send(there, here, () => there.pushData(theirs));
  const now = here.read(p) as unknown as Record<string, unknown>;
  for (const k of ['schedule', 'bible', 'budget', 'shots', 'research'] as const) (p as unknown as Record<string, unknown>)[k] = now[k];
  refresh();
  await settle();
};
const blocks = () => [
  { id: 's1', type: 'scene' as const, text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action' as const, text: 'Jana pije kávu.' },
  { id: 's2', type: 'scene' as const, text: 'EXT. LES - NOC' },
  { id: 'a2', type: 'action' as const, text: 'Prší.' },
];
const scenes = () => getScenes(p.blocks);
let ro = false;

// ---- Natáčení
{
  const { Stripboard } = await import('../src/stripboard');
  const q = newProject(blocks());
  const day = (n: number) => ({ id: `d${n}`, date: `2027-01-0${n}`, title: `Den ${n}`, callTime: '07:00', notes: `Pozn. ${n}`, items: [] });
  q.schedule.days = [day(1), day(2), day(3)] as Project['schedule']['days'];
  q.schedule.days[1].items.push({ id: 'st1', sceneId: 's1' } as never);
  start(q);
  const root = div();
  const pdf: unknown[] = [];
  const v = new Stripboard(root, { project: () => p, scenes, change, readOnly: () => ro, openScene: () => {}, exportPdf: (d) => pdf.push(d) }, div());
  v.setVisible(true);
  const refresh = () => v.refresh();
  const sec = (id: string) => root.querySelector<HTMLElement>(`.sched-day[data-day="${id}"]`)!;
  const title = (id: string, i = 0) => sec(id).querySelectorAll<HTMLInputElement>('.sched-day-title')[i];
  const titles = () => [...root.querySelectorAll<HTMLElement>('.sched-day')].map((x) => x.querySelector<HTMLInputElement>('.sched-day-title')!.value);

  // The focus on „PDF“ of a day (the call sheet).
  const b = button(sec('d2'), 'PDF');
  b.focus();
  const was = b.getAttribute('aria-label');
  await remote((x) => {
    x.schedule.days[0].title = 'Od kolegy';
    x.schedule.days[1].title = 'Týž den od kolegy';
    x.schedule.days.unshift({ ...clone(x.schedule.days[0]), id: 'd0', title: 'Nový den', items: [] });
  }, refresh);
  eq('Natáčení, the focus on „PDF“ of a day: the change shows at once', titles(), ['Nový den', 'Od kolegy', 'Týž den od kolegy', 'Den 3']);
  eq('… the very same button has the focus, its day has another number now', [button(sec('d2'), 'PDF') === b, document.activeElement === b, was, b.getAttribute('aria-label')], [true, true, 'Call sheet dne 2 do PDF', 'Call sheet dne 3 do PDF']);
  b.click();
  eq('… and it still exports its day', pdf, ['d2']);

  // On the bar's „Export PDF“ and on „+ Oběd“ (#680).
  const all = button(root, 'Export PDF') ?? button(document, 'Export PDF');
  all.focus();
  await remote((x) => (x.schedule.days[1].notes = 'Mlha'), refresh);
  eq('… on „Export PDF“', [title('d1', 1).value, all.isConnected, document.activeElement === all], ['Mlha', true, true]);
  const lunch = button(sec('d1'), '+ Oběd');
  lunch.focus();
  await remote((x) => (x.schedule.days[1].notes = 'Slunce'), refresh);
  eq('… on „+ Oběd“', [title('d1', 1).value, lunch.isConnected, document.activeElement === lunch], ['Slunce', true, true]);
  lunch.click();
  await settle();
  const lunches = () => p.schedule.days.find((d) => d.id === 'd1')!.items.length;
  const now = document.activeElement as HTMLElement;
  eq('… pressed: one lunch, the focus on it in the same day', [lunches(), now.textContent, now.closest<HTMLElement>('.sched-day')?.dataset.day], [1, '+ Oběd', 'd1']);
  const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  now.dispatchEvent(held);
  await remote((x) => (x.schedule.days[1].notes = 'Déšť'), refresh);
  const held2 = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(held2);
  eq('… Enter held down adds no other, also after a collaborator\'s change', [held.defaultPrevented, held2.defaultPrevented, title('d1', 1).value], [true, true, 'Déšť']);

  // In a field: the search, a day's title half written.
  const search = root.querySelector<HTMLInputElement>('.sched-search')!;
  search.focus();
  type(search, 'les', 1);
  await remote((x) => (x.schedule.days[1].title = 'Zase jinak'), refresh);
  eq('… in the search: the change shows, the text and the caret stay', [title('d1').value, search.isConnected, ...caret(search)], ['Zase jinak', true, 'les', 1, true]);
  type(search, '');
  const t = title('d2');
  t.focus();
  type(t, 'Rozepsaný název', 4);
  await remote((x) => {
    x.schedule.days[2].notes = 'Vítr';
    x.schedule.days[2].callTime = '09:15';
    x.schedule.days[1].title = 'Potřetí';
  }, refresh);
  eq('… in the title of a day: its other fields and the other days at once', [title('d2', 1).value, sec('d2').querySelector<HTMLInputElement>('.sched-call')!.value, title('d1').value], ['Vítr', '09:15', 'Potřetí']);
  eq('… the unsaved title and its caret stay', [title('d2') === t, ...caret(t)], [true, 'Rozepsaný název', 4, true]);
  t.dispatchEvent(new Event('change', { bubbles: true }));
  t.blur();
  await settle();
  eq('… and it is saved when left, on both devices', [p, theirs].map((x) => x.schedule.days.find((d) => d.id === 'd2')?.title), ['Rozepsaný název', 'Rozepsaný název']);

  // Never under a press, an open menu.
  const b2 = button(sec('d2'), 'PDF');
  b2.focus();
  mouse(b2, 'pointerdown');
  await remote((x) => (x.schedule.days[1].title = 'Při stisku'), refresh);
  const under = title('d1').value;
  mouse(b2, 'pointerup');
  b2.click();
  await settle();
  eq('… a button being pressed: drawn after its click', [under, pdf.length, title('d1').value, document.activeElement === b2], ['Potřetí', 2, 'Při stisku', true]);
  const more = sec('d2').querySelector<HTMLElement>('[aria-haspopup="menu"]')!;
  more.focus();
  more.click();
  await settle();
  const menu = document.querySelector('[role="menu"]');
  await remote((x) => (x.schedule.days[1].title = 'Při nabídce'), refresh);
  eq('… an open menu stays open', [!!menu?.isConnected, menu?.contains(document.activeElement)], [true, true]);
  document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
  eq('… closed: the change shows, the focus on its button', [title('d1').value, document.activeElement === more], ['Při nabídce', true]);

  // A strip being dragged: nothing drawn until it is dropped.
  const dnd = (v as unknown as { dnd: { isDragging(): boolean } }).dnd;
  const real = dnd.isDragging;
  dnd.isDragging = () => true;
  await remote((x) => (x.schedule.days[1].title = 'Při tažení'), refresh);
  const during = title('d1').value;
  dnd.isDragging = real;
  await new Promise((r) => setTimeout(r, 260));
  eq('… a strip being dragged: drawn after it', [during, title('d1').value], ['Při nabídce', 'Při tažení']);

  // The length of a strip being written.
  sec('d2').querySelector('.strip')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => x.textContent!.includes('Nastavit délku'))!.click();
  await settle();
  const len = root.querySelector<HTMLInputElement>('.strip-pages-input')!;
  type(len, '2 3', 1);
  await remote((x) => {
    x.schedule.days[1].title = 'Při délce';
    x.schedule.days[2].items.unshift({ id: 'st2', sceneId: 's2', rank: 0.5 } as never);
  }, refresh);
  eq('… its name for a screen reader too', [len.getAttribute('aria-label')?.startsWith('Délka scény'), !!len.title], [true, true]);
  eq('… a length being written: stays in its strip', [title('d1').value, len.closest<HTMLElement>('.strip')?.dataset.id, ...caret(len), [...sec('d2').querySelectorAll<HTMLElement>('.strip')].map((x) => x.dataset.id)], ['Při délce', 'st1', '2 3', 1, true, p.schedule.days.find((d) => d.id === 'd2')!.items.map((x) => x.id)]);
  eq('(both strips there)', p.schedule.days.find((d) => d.id === 'd2')!.items.map((x) => x.id), ['st2', 'st1']);
  len.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();

  // The button is no more (read-only now): the focus stays in its day.
  button(sec('d2'), '+ Oběd').focus();
  ro = true;
  refresh();
  await settle();
  eq('… read-only now: the button gone, the focus on its day', [button(sec('d2'), '+ Oběd') ?? null, document.activeElement === sec('d2')], [null, true]);
  ro = false;
  refresh();
  root.remove();
}

// ---- Rozpočet
{
  const { BudgetView } = await import('../src/budgetview');
  const q = newProject(blocks());
  const mk = (id: string, rate: number) => ({ ...newItem('crew', { unit: 'day', rate, quantity: 1, description: id }), id });
  q.budget.items.push(mk('R1', 10), mk('R2', 20));
  start(q);
  const [root, bar] = [div(), div()];
  let budgetRo = false;
  const v = new BudgetView(root, { project: () => p, scenes, change, readOnly: () => budgetRo, openInBible: () => {}, openSchedule: () => {} }, bar);
  v.setVisible(true);
  const refresh = () => v.refresh();
  const row = (id: string) => root.querySelector<HTMLElement>(`[data-row="${id}"]`)!;
  const nums = (id: string) => [...row(id).querySelectorAll<HTMLInputElement>('.budget-num')];
  const desc = row('R1').querySelector<HTMLInputElement>('.budget-desc')!;
  desc.focus();
  type(desc, 'R1 moje', 2);
  await remote((x) => {
    Object.assign(x.budget.items.find((i) => i.id === 'R1')!, { rate: 111, quantity: 5 });
    x.budget.items.find((i) => i.id === 'R2')!.description = 'R2 od kolegy';
  }, refresh);
  eq('Rozpočet: the neighbouring fields of the same row and another row at once', [nums('R1').map((x) => x.value), row('R2').querySelector<HTMLInputElement>('.budget-desc')!.value], [['5', '111'], 'R2 od kolegy']);
  eq('… the field written in stays', [row('R1').contains(desc), ...caret(desc)], [true, 'R1 moje', 2, true]);
  const del = row('R1').querySelector<HTMLButtonElement>('button:last-of-type')!;
  del.focus();
  await remote((x) => (x.budget.items.find((i) => i.id === 'R1')!.rate = 222), refresh);
  eq('… the focus on a button of the row', [nums('R1')[1].value, del.isConnected, document.activeElement === del], ['222', true, true]);

  // A choice the collaborator changed under the focus, seen, and changed here after it: no conflict (its value was seen).
  const clashes: unknown[] = [];
  onClash({ value: () => undefined, keep: (c) => void clashes.push(c) });
  const unit = row('R2').querySelector<HTMLSelectElement>('select')!;
  unit.focus();
  await remote((x) => (x.budget.items.find((i) => i.id === 'R2')!.unit = 'week'), refresh);
  eq('… a choice follows under the focus', [unit.isConnected, unit.value], [true, 'week']);
  unit.value = 'flat';
  unit.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… and another one chosen after it is no conflict', [p.budget.items.find((i) => i.id === 'R2')?.unit, clashes.length], ['flat', 0]);
  onClash(null);
  unit.blur();
  await settle();

  // The bar's list with the focus, read-only now: off as all the rest.
  const cur = bar.querySelector<HTMLSelectElement>('select')!;
  cur.focus();
  budgetRo = true;
  refresh();
  await settle();
  eq('… read-only under a list of the bar: it is off too, the focus in the workspace', [bar.querySelector<HTMLSelectElement>('select')?.disabled ?? true, document.activeElement === root], [true, true]);
  budgetRo = false;
  root.remove();
}

// ---- Záběry
{
  const { ShotView } = await import('../src/shotview');
  const q = newProject(blocks());
  const [z1, z2] = ['Z1', 'Z2'].map((name) => addShot(q, 's1', undefined, { name, description: name }).id);
  start(q);
  const root = div();
  const v = new ShotView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => {}, say: () => {} }, div());
  v.setVisible(true);
  const refresh = () => v.refresh();
  const f = <T extends HTMLElement = HTMLInputElement>(id: string, k: string) => root.querySelector<T>(`[data-shot="${id}"] [data-field="${k}"]`)!;
  const d = f<HTMLTextAreaElement>(z1, 'description');
  d.focus();
  type(d, 'moje práce', 3);
  await remote((x) => {
    Object.assign(x.shots!.find((s) => s.id === z1)!, { name: 'Z1 od kolegy', size: 'cu' });
    x.shots!.find((s) => s.id === z2)!.name = 'Z2 od kolegy';
  }, refresh);
  eq('Záběry: beside the description written in, all at once', [f(z1, 'name').value, f<HTMLSelectElement>(z1, 'size').value, f(z2, 'name').value, f(z1, 'description') === (d as unknown), ...caret(d)], ['Z1 od kolegy', 'cu', 'Z2 od kolegy', true, 'moje práce', 3, true]);
  const b = root.querySelector<HTMLButtonElement>(`[data-shot="${z2}"] .shot-acts button:not([disabled])`)!;
  b.focus();
  await remote((x) => (x.shots!.find((s) => s.id === z1)!.name = 'Potřetí'), refresh);
  eq('… the focus on a button of a shot', [f(z1, 'name').value, b.isConnected, document.activeElement === b], ['Potřetí', true, true]);
  root.remove();
}

// ---- Project Bible
{
  const { BibleView } = await import('../src/bibleview');
  const q = newProject(blocks());
  const [e1, e2] = [newEntity('character', 'Jana'), newEntity('character', 'Adam')];
  q.bible.entities.push(e1, e2);
  start(q);
  const root = div();
  let bibleRo = false;
  const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => bibleRo });
  v.setVisible(true);
  await v.focus(e1.id);
  const refresh = () => v.refresh();
  const f = <T extends HTMLElement = HTMLInputElement>(k: string) => root.querySelector<T>(`.bible-detail [data-field="${k}"]`)!;
  const name = f('name');
  name.focus();
  type(name, 'Jana N', 5);
  await remote((x) => {
    x.bible.entities.find((e) => e.id === e1.id)!.description = 'Popis od kolegy';
    x.bible.entities.find((e) => e.id === e2.id)!.name = 'Adam od kolegy';
  }, refresh);
  eq('Bible: beside the name written in, the description and the list at once', [f<HTMLTextAreaElement>('description').value, root.querySelector(`.bible-item[data-id="${e2.id}"]`)?.textContent?.includes('Adam od kolegy'), f('name') === name, ...caret(name), v.isDirty()], ['Popis od kolegy', true, true, 'Jana N', 5, true, true]);
  v.save();
  eq('… saved: both there', [p.bible.entities.find((e) => e.id === e1.id)?.name, p.bible.entities.find((e) => e.id === e1.id)?.description], ['Jana N', 'Popis od kolegy']);
  // The very field a collaborator changes too (#688): put together in it, the caret in its place, nothing lost.
  const theirsOf = (x: Project) => x.bible.entities.find((e) => e.id === e1.id)!;
  const mine = () => p.bible.entities.find((e) => e.id === e1.id)!;
  const desc = f<HTMLTextAreaElement>('description');
  desc.focus();
  type(desc, 'Popis od kolegy a ode mě', 10);
  await remote((x) => {
    theirsOf(x).description = 'Dlouhý popis od kolegy';
    theirsOf(x).category = 'Hlavní';
  }, refresh);
  eq('… the description changed by both: put together in the same field', [f('description') === (desc as unknown), ...caret(desc), f('category').value], [true, 'Dlouhý popis od kolegy a ode mě', 17, true, 'Hlavní']);
  type(desc, `${desc.value}!`);
  await remote((x) => (theirsOf(x).description = 'Velmi dlouhý popis od kolegy'), refresh);
  eq('… and again after more typing', desc.value, 'Velmi dlouhý popis od kolegy a ode mě!');
  const aliases = f('aliases');
  aliases.focus();
  type(aliases, 'Janička, Ja', 11);
  await remote((x) => (theirsOf(x).aliases = ['Johana']), refresh);
  eq('… names half written stay as typed', [f('aliases') === aliases, ...caret(aliases)], [true, 'Janička, Ja', 11, true]);
  type(aliases, 'Janička, Jana');
  // A composition in the description when another change comes: not broken off, nothing lost.
  const d2 = f<HTMLTextAreaElement>('description');
  d2.focus();
  d2.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  type(d2, 'Velmi dlouhý popis od kolegy a ode mě!あ');
  await remote((x) => (theirsOf(x).description = 'Zcela nový dlouhý popis od kolegy'), refresh);
  const under = [d2.isConnected, d2.value];
  d2.dispatchEvent(new Event('compositionend', { bubbles: true }));
  await settle();
  eq('… a composition is not broken off', under, [true, 'Velmi dlouhý popis od kolegy a ode mě!あ']);
  v.save();
  eq('… all saved: both sides\' names and texts', [[...mine().aliases].sort(), mine().description.includes('Zcela nový'), mine().description.endsWith('a ode mě!あ')], [['Jana', 'Janička', 'Johana'], true, true]);
  const tab = root.querySelector<HTMLButtonElement>('.bible-tab')!;
  tab.focus();
  const said = tab.textContent;
  await remote((x) => void x.bible.entities.push(newEntity('character', 'Nová')), refresh);
  eq('… the focus on a tab: its count follows in the same button', [said !== tab.textContent, tab.isConnected, document.activeElement === tab], [true, true, true]);

  // Read-only for a while with the caret in a field nothing was written in: what is written after it is saved.
  f('name').focus();
  bibleRo = true;
  refresh();
  await settle();
  eq('… read-only: the field is off at once', f('name').disabled, true);
  bibleRo = false;
  refresh();
  await settle();
  f('name').focus();
  type(f('name'), 'Jana po zámku');
  eq('… and back: what is written is an edit', v.isDirty(), true);
  v.save();
  eq('… and is saved', mine().name, 'Jana po zámku');

  const PIC = (x: string) => `data:image/png;base64,${x.repeat(8)}`;
  // The category with the focus, not changed here: the collaborator's shows in it and is what is chosen.
  const cats = f<HTMLSelectElement>('bd');
  const [was, next] = [cats.value, 'extras'];
  cats.focus();
  await remote((x) => (theirsOf(x).bd = next), refresh);
  eq('… a category of the collaborator under the focus', [was !== next, f<HTMLSelectElement>('bd').value, document.activeElement === cats, v.isDirty()], [true, next, true, false]);

  // „×“ of a picture, the collaborator put another before it: it stays of its picture.
  await remote((x) => (theirsOf(x).images = [PIC('A'), PIC('B')]), refresh);
  const thumbs = () => [...root.querySelectorAll<HTMLElement>('.bible-thumb.img')];
  thumbs()[1].querySelector<HTMLButtonElement>('.del')!.focus();
  await remote((x) => (theirsOf(x).images = [PIC('B'), PIC('A')]), refresh);
  eq('… „×“ of a picture moved by the collaborator', thumbs().findIndex((x) => x.contains(document.activeElement)), 0);
  await remote((x) => (theirsOf(x).images = [PIC('C'), PIC('A')]), refresh);
  eq('… its picture gone: on no other one', [thumbs().length, thumbs().some((x) => x.contains(document.activeElement)), root.contains(document.activeElement)], [2, false, true]);
  root.remove();
}

// ---- Rešerše
{
  const { ResearchView } = await import('../src/researchview');
  const q = newProject(blocks());
  const n1 = addNote(q, { title: 'První', quote: 'Citát' }).id;
  addNote(q, { title: 'Druhá' });
  start(q);
  const [root, bar] = [div(), div()];
  const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, say: () => {}, openScene: () => {}, openEntity: () => {}, openCite: () => {} }, bar);
  v.setVisible(true);
  v.focusNote(n1);
  await settle();
  const refresh = () => v.refresh();
  const f = <T extends HTMLElement = HTMLInputElement>(k: string) => root.querySelector<T>(`[data-field="${k}"]`)!;
  const names = () => [...root.querySelectorAll('.rs-item-name')].map((x) => x.textContent);
  const page = f('page');
  page.focus();
  type(page, 's. 12', 2);
  await remote((x) => {
    Object.assign(x.research!.notes.find((n) => n.id === n1)!, { quote: 'Citát od kolegy' });
    addNote(x, { title: 'Od kolegy' });
  }, refresh);
  eq('Rešerše: beside the field written in, the quotation and the list at once', [f<HTMLTextAreaElement>('quote').value, names().includes('Od kolegy'), f('page') === page, ...caret(page)], ['Citát od kolegy', true, true, 's. 12', 2, true]);
  // In the note's text, when another note links to it for the first time: the detail has one more part.
  const text = f<HTMLElement>('text');
  text.focus();
  await remote((x) => {
    x.research!.notes.find((n) => n.title === 'Druhá')!.links = [{ k: 'note', id: n1 }] as never;
    addNote(x, { title: 'Ještě jedna' });
  }, refresh);
  eq('… in the note\'s text: the list and the detail at once', [names().includes('Ještě jedna'), root.textContent!.includes('Odkazují sem'), f('text') === (text as unknown), document.activeElement === text], [true, true, true, true]);
  root.remove();
}

// ==== Views whose changes are applied straight to the project here.
const near = async (edit: () => void, refresh: () => void) => {
  edit();
  refresh();
  await settle();
};

// ---- Překlad
{
  const { TranslationView } = await import('../src/translationview');
  localStorage.setItem('aidraft.trLang', 'en');
  p = newProject(blocks());
  const root = div();
  const v = new TranslationView(root, { project: () => p, scenes, change: () => {}, status: () => {}, readOnly: () => false, skipped: () => {}, say: () => {}, sourceLang: () => 'cs', openBlock: () => {}, exportTranslation: () => {}, projectKey: () => 'local:t' }, div());
  v.setVisible(true);
  const row = (id: string) => root.querySelector<HTMLElement>(`.tr-row[data-id="${id}"]`)!;
  const ta = row('a1').querySelector('textarea')!;
  ta.focus();
  type(ta, 'Jana drinks', 4);
  await near(() => (p.blocks = p.blocks.map((b) => (b.id === 'a2' ? { ...b, text: 'Sněží.' } : b))), () => v.refresh());
  eq('Překlad: another paragraph\'s original at once, the translation written stays', [row('a2').querySelector('.tr-orig')!.textContent!.includes('Sněží.'), row('a1').contains(ta), ...caret(ta)], [true, true, 'Jana drinks', 4, true]);
  root.remove();
}

// ---- Překlad: rows are laid out only in view (content-visibility), a new one has an estimated height (#713)
{
  const { TranslationView } = await import('../src/translationview');
  localStorage.setItem('aidraft.trLang', 'en');
  const N = 400;
  p = newProject(Array.from({ length: N }, (_, i) => ({ id: `r${i + 1}`, type: 'action' as const, text: `Odstavec ${i + 1}.` })));
  const root = div();
  const v = new TranslationView(root, { project: () => p, scenes, change: () => {}, status: () => {}, readOnly: () => false, skipped: () => {}, say: () => {}, sourceLang: () => 'cs', openBlock: () => {}, exportTranslation: () => {}, projectKey: () => 'local:t' }, div());
  // The page as the browser lays it out: a row not painted yet has its estimate, unless it is said to be laid out.
  const VIEW = 600;
  const painted = new Set<Element>();
  const forced = new Set<Element>();
  let top = 0;
  let rows: { el: HTMLElement; at: number; h: number; vis: boolean }[] = [];
  let of = new Map<HTMLElement, (typeof rows)[number]>();
  const all = () => [...root.querySelectorAll<HTMLElement>('.tr-row')];
  // (As in translation.css: one line has 45 px, less than the estimate.)
  const EDGES = 13;
  const style = document.head.appendChild(document.createElement('style'));
  style.textContent = '.tr-row { padding-top: 6px; padding-bottom: 6px; border-bottom-width: 1px; border-bottom-style: solid; }';
  const real = (x: HTMLElement) => EDGES + 12.5 + 20 * Math.ceil(((x.querySelector('.tr-src')!.textContent ?? '').length + x.querySelector('textarea')!.value.length * 2) / 40);
  const css = (x: HTMLElement, n: string) => x.style.getPropertyValue(n);
  const measure = () => {
    let at = 0;
    rows = all().map((el) => {
      const vis = css(el, 'content-visibility') === 'visible';
      const now = vis || painted.has(el);
      if (vis) forced.add(el);
      const h = now ? real(el) : Number(/[\d.]+(?=px)/.exec(css(el, 'contain-intrinsic-size'))?.[0] ?? 48) + EDGES;
      at += h;
      return { el, at: at - h, h, vis };
    });
    of = new Map(rows.map((x) => [x.el, x]));
  };
  const paint = () => {
    measure();
    for (const r of rows) if (r.at + r.h > top && r.at < top + VIEW) painted.add(r.el);
    measure();
  };
  const rect = (y: number, height: number) => ({ top: y, bottom: y + height, height, left: 0, right: 10, width: 10 }) as DOMRect;
  Object.defineProperty(root, 'scrollTop', { configurable: true, get: () => top, set: (n: number) => void (top = Math.max(0, n)) });
  root.getBoundingClientRect = () => rect(0, VIEW);
  const proto = HTMLElement.prototype;
  const was = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const row = root.contains(this) ? this.closest<HTMLElement>('.tr-row') : null;
    if (!row) return was.call(this);
    // (Laid out once for a run of reads of the rows, as a browser does.)
    if (this !== row || !row.previousElementSibling || of.get(row)?.vis !== (css(row, 'content-visibility') === 'visible')) measure();
    const r = of.get(row)!;
    return rect(r.at - top, r.h);
  };
  const { setTranslation } = await import('../src/translation');
  const theirsOf = (n: number, text: string) => {
    p = clone(p); // (another device's version read)
    setTranslation(p, 'en', p.blocks[n - 1], text);
  };
  v.setVisible(true);
  eq('Překlad: opened, no row is laid out but by the browser', all().filter((x) => x.hasAttribute('style')).length, 0);
  const long = 'A long translation of it. '.repeat(12);
  /** Scrolled there as one does: all the rows above were seen. */
  const goTo = (n: number, above: number) => {
    for (top = 0; ; top += VIEW / 2) {
      paint();
      if (rows[n - 1].at + VIEW < top || top > 400 * 60) break;
    }
    top = Math.max(0, rows[n - 1].at - above);
    paint();
  };
  for (const [n, others] of [[5, [7]], [5, [2]], [10, [3, 14]], [60, [58]], [60, [63, 4]], [200, [205]]] as const) {
    goTo(n < 20 ? 1 : n, 200);
    const ta = all()[n - 1].querySelector('textarea')!;
    ta.focus();
    type(ta, 'mine', 2);
    paint();
    const y0 = ta.getBoundingClientRect().top;
    const top0 = top;
    const moved: number[] = [];
    forced.clear();
    for (let i = 0; i < 10; i++) {
      await near(() => theirsOf(others[i % others.length], `${i % 3 === 1 ? long : 'x'} ${i}`), () => v.refresh());
      paint();
      moved.push(Math.round(ta.getBoundingClientRect().top - y0));
    }
    eq(`Překlad: paragraph ${n}, ten changes in ${others.join(' and ')}: the field stays in its place`, [moved.filter((x) => x), ...caret(ta)], [[], 'mine', 2, true]);
    // (What is above it has the heights it had: the page is not scrolled at all.)
    if (others.every((x) => x > n)) eq('… nothing above it changed: not scrolled', top, top0);
    eq('… only the rows around it are laid out', [forced.size > 0, forced.size <= 10 * 121, all().some((x) => css(x, 'content-visibility'))], [true, true, false]);
    ta.blur();
  }
  // What holds the place is what is seen: no focus, the focus far off the screen, the first row seen gone.
  const y = (id: string) => {
    paint();
    return Math.round(of.get(root.querySelector<HTMLElement>(`.tr-row[data-id="${id}"]`)!)!.at - top);
  };
  for (const [name, focus] of [['no focus', 0], ['the focus off the screen', 5]] as const) {
    if (focus) all()[focus - 1].querySelector('textarea')!.focus();
    goTo(200, -5);
    const y0 = y('r200');
    const moved: number[] = [];
    for (let i = 0; i < 4; i++) {
      await near(() => theirsOf(199, `${i % 2 ? 'x' : long} ${name} ${i}`), () => v.refresh());
      moved.push(y('r200') - y0);
    }
    eq(`Překlad: ${name}, the row just above changes: the first one seen stays`, moved, [0, 0, 0, 0]);
    goTo(200, -5);
    const y1 = y('r201');
    await near(() => {
      theirsOf(199, `${long} joined`);
      p.blocks = p.blocks.filter((b) => b.id !== 'r200');
    }, () => v.refresh());
    eq('… it is gone: the next one stays', y('r201') - y1, 0);
    p.blocks.splice(199, 0, { id: 'r200', type: 'action', text: 'Odstavec 200.' });
    await near(() => theirsOf(199, 'x'), () => v.refresh());
    (document.activeElement as HTMLElement | null)?.blur();
  }
  // Two changes before the page is painted; a paragraph above deleted.
  goTo(60, 200);
  const ta = all()[59].querySelector('textarea')!;
  ta.focus();
  const y2 = y('r60');
  await near(() => theirsOf(58, long), () => v.refresh());
  await near(() => theirsOf(57, `${long} too`), () => v.refresh());
  eq('Překlad: two changes before it is painted: the field stays', y('r60') - y2, 0);
  await near(() => (p.blocks = p.blocks.filter((b) => b.id !== 'r57')), () => v.refresh());
  eq('… a paragraph above it deleted', [y('r60') - y2, document.activeElement === ta], [0, true]);
  ta.blur();
  // Past the rows drawn first (300): another language, paragraphs added at the very beginning.
  root.dispatchEvent(new Event('scroll'));
  const placeOf = (id: string) => (root.querySelector(`.tr-row[data-id="${id}"]`) ? y(id) : null);
  goTo(350, -5);
  const id = all()[349].dataset.id!;
  const y3 = placeOf(id);
  v.setLang('de');
  eq('Překlad: another language past the first rows drawn: the place stays', [y3 !== null, placeOf(id)], [true, y3]);
  goTo(385, -5);
  const last = all()[384].dataset.id!;
  const y4 = placeOf(last);
  await near(() => (p.blocks = [...Array.from({ length: 30 }, (_, i) => ({ id: `z${i}`, type: 'action' as const, text: 'Nový.' })), ...p.blocks]), () => v.refresh());
  eq('… thirty paragraphs added at the beginning', [y4 !== null, placeOf(last), all().length >= 410], [true, y4, true]);
  // The paragraph being written in deleted: nothing is drawn until it is left, the rest still comes as it is scrolled.
  p = newProject(Array.from({ length: 315 }, (_, i) => ({ id: `q${i + 1}`, type: 'action' as const, text: `Odstavec ${i + 1}.` })));
  v.load();
  goTo(285, 200);
  const gone = all()[284].querySelector('textarea')!;
  gone.focus();
  await near(() => (p.blocks = p.blocks.filter((b) => b.id !== 'q285')), () => v.refresh());
  root.dispatchEvent(new Event('scroll'));
  eq('Překlad: the paragraph written in deleted: it stays, the last ones still come', [gone.isConnected, !!root.querySelector('.tr-row[data-id="q315"]')], [true, true]);
  gone.blur();
  proto.getBoundingClientRect = was;
  style.remove();
  root.remove();
}

// ---- Rozpis scény: the first change after it was opened (#713)
{
  const { SceneBreakdown } = await import('../src/breakdown');
  p = newProject(blocks());
  let cur = 0;
  const panel = div();
  const v = new SceneBreakdown(panel, {
    project: () => p, scenes, currentScene: () => cur, step: () => false, openInBible: () => {}, showPanel: () => {}, readOnly: () => ro, say: () => {}, modeActive: () => false, toggleMode: () => {}, tag: () => {}, exportSheet: () => {}, prompt: async () => null,
  });
  const theirs1 = (name: string) => near(() => {
    const e = newEntity('prop', name);
    p.bible.entities.push(e);
    p.bible.links.push({ sceneId: scenes()[cur].id, entityId: e.id } as never);
  }, () => v.refresh());
  const writing = (text: string) => {
    const x = panel.querySelector<HTMLInputElement>('.bd-add input')!;
    x.focus();
    type(x, text);
    return x;
  };
  v.open(true);
  const a = writing('Rozeps');
  await theirs1('Lucerna');
  eq('Rozpis scény: opened, a name being written – the first item of the collaborator at once', [panel.textContent!.includes('Lucerna'), panel.contains(a), ...caret(a)], [true, true, 'Rozeps', 6, true]);
  a.blur();
  v.open(false);
  cur = 1;
  v.refresh();
  v.open(true);
  const b = writing('Jin');
  await theirs1('Deštník');
  eq('… closed and opened in another scene: the same', [panel.textContent!.includes('Deštník'), panel.contains(b), ...caret(b)], [true, true, 'Jin', 3, true]);
  // Another scene while a name is written: still only once it is left.
  cur = 0;
  v.refresh();
  await settle();
  eq('… another scene now: the name stays with the one drawn', [panel.textContent!.includes('EXT. LES'), panel.contains(b)], [true, true]);
  b.blur();
  await settle();
  eq('… drawn once it is left', panel.textContent!.includes('INT. KAVÁRNA'), true);
  // The suggested marks of a scene are not shown when it is opened in another one.
  p.blocks[1].text = 'Jana nastartuje auto a pije kávu.';
  p.blocks[3].text = 'Prší na auto.';
  v.refresh(true);
  const shownTo: string[] = [];
  const into = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    shownTo.push(this.className);
  };
  button(panel, 'Navrhnout značky ve scéně').click();
  Element.prototype.scrollIntoView = into;
  eq('… the suggestions asked for are brought into view', shownTo, ['bd-section bd-sugg']);
  const offered = !!panel.querySelector('.bd-sugg');
  v.open(false);
  cur = 1;
  v.open(true);
  eq('… opened in another scene: no suggestions of the one before', [offered, !!panel.querySelector('.bd-sugg')], [true, false]);
  panel.remove();
}

// ---- Alternativy
{
  const { AltsView } = await import('../src/altsview');
  const { ScriptEditor } = await import('../src/editor');
  p = newProject(blocks());
  const b = () => p.blocks.find((x) => x.id === 'a1')!;
  saveAsAlt(p, { ...b(), text: 'Jana pije čaj.' });
  saveAsAlt(p, { ...b(), text: 'Jana pije vodu.' });
  const [wrap, panel] = [div(), div()];
  const ed = new ScriptEditor(wrap.appendChild(document.createElement('div')), { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  const v: InstanceType<typeof AltsView> = new AltsView(panel, { editor: ed, paperWrap: wrap, project: () => p, scenes, refused: () => false, readOnly: () => ro, sync: () => {}, changed: () => v.refresh(), say: () => {}, caretBlockId: () => 'a1', showPanel: () => {}, restoreCaret: () => {}, showScript: () => {} });
  v.open(true);
  const fields = () => [...panel.querySelectorAll<HTMLTextAreaElement>('.alt-edit')];
  const [first] = fields();
  first.focus();
  type(first, 'Jana pije kakao.', 5);
  const other = altsFor(p, 'a1').find((x) => !x.text.includes('kakao'))!;
  await near(() => (other.text = 'Od kolegy'), () => v.refresh());
  eq('Alternativy: another one at once, the one written in stays', [fields().map((x) => x.value).includes('Od kolegy'), fields().includes(first), ...caret(first)], [true, true, 'Jana pije kakao.', 5, true]);
  const use = panel.querySelector<HTMLButtonElement>('[data-focus^="use:"]')!;
  use.focus();
  await near(() => (other.text = 'Znovu od kolegy'), () => v.refresh());
  eq('… the focus on a button', [fields().map((x) => x.value).includes('Znovu od kolegy'), use.isConnected, document.activeElement === use], [true, true, true]);
  // Read-only while written in: the text stays to be seen until the field is left.
  fields()[0].focus();
  ro = true;
  v.refresh();
  await settle();
  const seen = fields()[0].isConnected;
  fields()[0].blur();
  await settle();
  eq('… read-only meanwhile: drawn so once left', [seen, fields().every((x) => x.readOnly)], [true, true]);
  ro = false;
  for (const x of [wrap, panel]) x.remove();
}

// ---- Štítky ScriptNotes: a colour being picked
{
  const { ScriptNotes } = await import('../src/scriptnotes');
  const { ScriptEditor } = await import('../src/editor');
  p = newProject(blocks());
  const [wrap, panel] = [div(), div()];
  const ed = new ScriptEditor(wrap.appendChild(document.createElement('div')), { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change: () => {}, showPanel: () => {}, count: () => {} });
  v.open(true);
  [...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.startsWith('Štítky'))!.click();
  const dlg = [...document.querySelectorAll<HTMLDialogElement>('dialog.sn-dialog')].find((d) => d.querySelector('.sn-tag-row'))!;
  const rows = () => [...dlg.querySelectorAll<HTMLElement>('.sn-tag-row')];
  const color = rows()[0].querySelector<HTMLInputElement>('input[type=color]')!;
  color.focus();
  await near(() => {
    p.noteTags[1].name = 'Od kolegy';
    p.noteTags[0].color = '#123456';
  }, () => v.refresh());
  eq('Štítky: beside a colour being picked, another tag\'s name at once', [rows()[1].querySelector<HTMLInputElement>('input[type=text]')!.value, color.isConnected, document.activeElement === color], ['Od kolegy', true, true]);
  color.blur();
  await settle();
  eq('… left: its own colour as the project has it', rows()[0].querySelector<HTMLInputElement>('input[type=color]')!.value, '#123456');
  // A button of a note in the panel: its list is drawn again, the focus goes to the same one.
  dlg.close();
  p.notes.push({ id: 'N1', blockId: 'a1', start: 0, end: 4, quote: 'Jana', tag: p.noteTags[0].id, text: 'Pozn.', author: 'A', created: '2026-12-23T10:00:00Z', draft: '', resolved: false, replies: [] });
  v.refresh();
  button(panel, 'Vyřešit').focus();
  await near(() => (p.notes[0].text = 'Od kolegy'), () => v.refresh());
  eq('ScriptNotes: the focus on a button of a note stays on it', [panel.querySelector('.sn-text')?.textContent, document.activeElement === button(panel, 'Vyřešit')], ['Od kolegy', true]);
  [...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent!.startsWith('Štítky'))!.click();
  // The focused „Smazat“ of a tag deleted by the collaborator.
  rows()[2].querySelector<HTMLButtonElement>('button')!.focus();
  const n = rows().length;
  await near(() => void p.noteTags.splice(2, 1), () => v.refresh());
  eq('… a tag gone under its „Smazat“: gone, the focus in the dialog', [rows().length, dlg.contains(document.activeElement)], [n - 1, true]);
  dlg.close();
  for (const x of [wrap, panel]) x.remove();
}

// ---- Revize: a field of the colour list while the list is another one
{
  const { RevisionsView } = await import('../src/revisionsview');
  const { paletteOf, setPalette, nextRevision } = await import('../src/revpalette');
  p = newProject(blocks());
  for (const [id, name] of [['r1', 'První'], ['r2', 'Druhá']]) p.revisions.list.push({ ...nextRevision(p.revisions), id, name });
  p.revisions.current = 'r2';
  const v: InstanceType<typeof RevisionsView> = new RevisionsView({ project: () => p, revisions: { currentRevision: () => p.revisions.list.find((r) => r.id === p.revisions.current) } as never, step: (f) => (f(), true), readOnly: () => false, lockPages: () => {}, unlockPages: async () => {}, markKeys: '', changed: () => v.refresh() });
  v.open();
  const dlg = [...document.querySelectorAll<HTMLDialogElement>('dialog.rev-dialog')].pop()!;
  const key = (k: string) => dlg.querySelector<HTMLInputElement>(`[data-key="${k}"]`)!;
  const c = key('pn1');
  c.focus();
  await near(() => (p.revisions.list[0].name = 'Od kolegy'), () => v.refresh());
  eq('Revize: in a colour\'s name, a revision\'s name at once', [key('rn-r1').value, key('pn1') === c, document.activeElement === c], ['Od kolegy', true, true]);
  const names = paletteOf(p.revisions).map((x) => x.name);
  await near(() => setPalette(p.revisions, paletteOf(p.revisions).filter((_, i) => i !== 1)), () => v.refresh());
  eq('… its own colour deleted: the list waits for the field', [c.isConnected, key('pn2').value], [true, names[2]]);
  c.blur();
  await settle();
  eq('… and is drawn once it is left', key('pn1').value, names[2]);
  // A colour renamed here and left by Tab: the focus stays where Tab went.
  const named = key('pn2');
  named.focus();
  const up = key('pu2');
  Object.defineProperty(document, 'activeElement', { configurable: true, get: () => document.body });
  named.value = 'Přejmenovaná';
  named.dispatchEvent(new Event('change', { bubbles: true }));
  named.dispatchEvent(new FocusEvent('blur'));
  named.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  delete (document as unknown as { activeElement?: unknown }).activeElement;
  up.focus();
  await settle();
  eq('… a colour renamed and left by Tab: the focus on its button', [paletteOf(p.revisions)[2].name, (document.activeElement as HTMLElement).dataset.key, key('pn2').value], ['Přejmenovaná', 'pu2', 'Přejmenovaná']);
  // „×“ of a colour: another one deleted by the collaborator before it, then itself.
  const pal = () => paletteOf(p.revisions).map((x) => x.name);
  const third = pal()[3];
  key('px3').focus();
  await near(() => setPalette(p.revisions, paletteOf(p.revisions).filter((_, i) => i !== 1)), () => v.refresh());
  eq('… „×“ of a colour: still of the same one', [pal()[2], (document.activeElement as HTMLElement).dataset.key], [third, 'px2']);
  await near(() => setPalette(p.revisions, paletteOf(p.revisions).filter((_, i) => i !== 2)), () => v.refresh());
  eq('… its colour gone: on no other one', (document.activeElement as HTMLElement).dataset.key, 'palette');
  key('pd1').focus();
  const moved = pal()[1];
  key('pd1').click();
  await settle();
  eq('… moved here: the list and the focus as before', [pal()[2], (document.activeElement as HTMLElement).dataset.key], [moved, 'pd1']);
  // The space bar held on a button.
  const held = key('pd0');
  held.focus();
  held.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
  await near(() => (p.revisions.list[0].name = 'Při mezerníku'), () => v.refresh());
  const still = held.isConnected;
  held.dispatchEvent(new KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true }));
  await settle();
  eq('… the space bar held on a button: drawn after its release', [still, key('rn-r1').value], [true, 'Při mezerníku']);
  const lock = key('lock');
  lock.focus();
  await near(() => (p.revisions.list[0].name = 'Znovu'), () => v.refresh());
  eq('… the focus on a button', [key('rn-r1').value, lock.isConnected, document.activeElement === lock], ['Znovu', true, true]);
  dlg.close();
}

// ---- Nástěnka: a button of the inspector the collaborator's change takes away
{
  const { BeatBoard } = await import('../src/beatboard');
  p = newProject(blocks());
  const id = newBeat(p.beatBoard, 'lane1', 0, { title: 'K1' }).id;
  const host = div();
  const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, div());
  board.load(p.beatBoard);
  board.setContext({ scenes: scenes(), blocks: p.blocks, pageSize: 'a4' as never });
  board.setVisible(true);
  await settle();
  board.revealBeat(id);
  await settle();
  const ins = host.querySelector<HTMLElement>('.bb-inspector')!;
  const labels = () => [...ins.querySelectorAll<HTMLButtonElement>('button')].map((b) => `${b.className}|${b.getAttribute('aria-label') ?? b.textContent}`);
  const beat = p.beatBoard.beats.find((b) => b.id === id)!;
  const without = labels();
  beat.sceneId = 's1';
  board.refreshExternal();
  await settle();
  const at = [...ins.querySelectorAll<HTMLButtonElement>('button')].findIndex((x, i) => !x.disabled && !without.includes(labels()[i]));
  eq('(a linked card has a button of its own)', at >= 0, true);
  // Something added above the field being written in: it stays at its height.
  const field = host.querySelector<HTMLInputElement>('.bb-title-input')!;
  const linked = labels().length;
  delete beat.sceneId;
  board.refreshExternal();
  await settle();
  field.focus();
  const box = (at: number, height: number) => ({ top: at, bottom: at + height, height, left: 0, right: 10, width: 10 }) as DOMRect;
  ins.getBoundingClientRect = () => box(0, 500);
  const title = host.querySelector<HTMLInputElement>('.bb-title-input')!;
  title.getBoundingClientRect = () => box(100 + (labels().length === linked ? 40 : 0) - ins.scrollTop, 30);
  title.focus();
  beat.sceneId = 's1';
  board.refreshExternal();
  await settle();
  eq('Nástěnka: a row added in the inspector: the field written in stays in its place', [labels().length === linked, title.isConnected, title.getBoundingClientRect().top], [true, true, 100]);
  // The focus elsewhere: the first row seen stays.
  title.blur();
  const proto = HTMLElement.prototype;
  const was = proto.getBoundingClientRect;
  const height = (x: Element) => 50 + 40 * x.querySelectorAll('button').length;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const rows = [...ins.querySelectorAll<HTMLElement>('.bb-row')];
    if (!rows.includes(this)) return was.call(this);
    return box(rows.slice(0, rows.indexOf(this)).reduce((n, x) => n + height(x), 0) - ins.scrollTop, height(this));
  };
  const image = () => [...ins.querySelectorAll<HTMLElement>('.bb-row')].find((x) => x.firstElementChild?.textContent === 'Obrázek')!;
  ins.scrollTop = 0;
  ins.scrollTop = image().getBoundingClientRect().top;
  const top0 = ins.scrollTop;
  delete beat.sceneId;
  board.refreshExternal();
  await settle();
  eq('… no focus in it: the first row seen stays', [image().getBoundingClientRect().top, ins.scrollTop < top0], [0, true]);
  proto.getBoundingClientRect = was;
  beat.sceneId = 's1';
  board.refreshExternal();
  await settle();
  ins.scrollTop = 0;
  ins.querySelectorAll<HTMLButtonElement>('button')[at].focus();
  const b = document.activeElement as HTMLButtonElement;
  delete beat.sceneId;
  beat.title = 'K1 od kolegy';
  board.refreshExternal();
  await settle();
  eq('Nástěnka: the button gone – the inspector is drawn, the focus stays in it', [b?.isConnected, host.querySelector<HTMLInputElement>('.bb-title-input')!.value, ins.contains(document.activeElement)], [false, 'K1 od kolegy', true]);
  host.remove();
}

// ==== src/redraw.ts itself
{
  const box = (html: string) => {
    const x = document.createElement('div');
    x.innerHTML = html;
    return x;
  };
  const root = div();
  const set = (html: string) => void root.replaceChildren(...box(html).childNodes);
  const at = <T extends HTMLElement = HTMLElement>(s: string, r: ParentNode = root) => r.querySelector<T>(s)!;

  // Two buttons of the same words: found in their items, by their order in the same one.
  set('<p data-id="a"><button>×</button></p><p data-id="b"><button>×</button><button>×</button></p>');
  const fresh = box('<p data-id="b"><button>×</button><button id="x">×</button></p><p data-id="a"><button id="y">×</button></p>');
  const bs = [...root.querySelectorAll('button')];
  eq('redraw: a control is found in its item', [twinOf(bs[2], root, fresh)?.id, twinOf(bs[0], root, fresh)?.id], ['x', 'y']);
  eq('… not known when there is another number of them', twinOf(bs[1], root, box('<p data-id="b"><button>×</button></p>')), null);
  bs[0].focus();
  eq('… its item moved: the same element', [redrawKeeping(root, fresh), at('[data-id="a"] button') === bs[0], document.activeElement === bs[0], root.children.length], [true, true, true, 2]);

  // A button that is gone or off: to its item, else home.
  set('<p data-id="a"><button data-key="k">A</button><input></p>');
  at('button').focus();
  redrawKeeping(root, box('<p data-id="a"><button data-key="k" disabled>A</button><input class="n"><button>×</button></p>'));
  eq('… a button off now: the focus on its item, on no other button or field of it', [at<HTMLButtonElement>('button').disabled, document.activeElement === at('p')], [true, true]);
  set('<p data-id="a"><button>A</button></p><button class="h">H</button>');
  at('button').focus();
  redrawKeeping(root, box('<button class="h">H</button>'), () => at('.h').focus());
  eq('… its item gone: home', [root.textContent, document.activeElement === at('.h')], ['H', true]);

  // The item itself has the focus: the fields in it are the new ones (their text is not in the HTML).
  set('<p data-id="a" tabindex="-1"><input></p>');
  at('p').focus();
  const other = box('<p data-id="a"><input></p>');
  at<HTMLInputElement>('input', other).value = 'nové';
  const p0 = at('p');
  eq('… the focus on an item: what is in it is new', [redrawKeeping(root, other), at('p') === p0, document.activeElement === p0, at<HTMLInputElement>('input').value], [true, true, true, 'nové']);

  // A field whose item is gone or that is off now: nothing is done.
  set('<p data-id="a"><input value="x"></p>');
  at('input').focus();
  eq('… a field with no place: false, all as it was', [redrawKeeping(root, box('<p data-id="b"><input></p>')), redrawKeeping(root, box('<p data-id="a"><input disabled></p>')), root.querySelectorAll('p[data-id="a"] input').length], [false, false, 1]);

  // A list: new choices, the project's one chosen.
  set('<select data-key="s"><option value="1" selected>1</option></select>');
  const s = at<HTMLSelectElement>('select');
  s.focus();
  redrawKeeping(root, box('<select data-key="s"><option value="1">1</option><option value="2" selected>2</option></select>'));
  eq('… a list: the new choices in the same element', [at('select') === s, s.options.length, s.value], [true, 2, '2']);

  // … a choice the list didn't have: the project's, so another one made after it is written over nothing unseen.
  set('<select data-key="s"><option value="1" selected>1</option></select>');
  const s2 = at<HTMLSelectElement>('select');
  let kept = '1';
  s2.addEventListener('change', () => (kept = s2.value));
  followProject(s2, () => kept);
  let told = 0;
  onClash({ value: () => undefined, keep: () => void told++ });
  s2.focus();
  kept = '2';
  redrawKeeping(root, box('<select data-key="s"><option value="1">1</option><option value="2" selected>2</option></select>'));
  s2.value = '1';
  s2.dispatchEvent(new Event('change', { bubbles: true }));
  eq('… its new choice was seen: no conflict', [kept, told], ['1', 0]);
  onClash(null);

  // A group is kept whole; a part whose buttons know what is drawn beside them is new.
  set('<form class="g" data-together=""><input value="moje"><i>1</i></form>');
  at('input').focus();
  redrawKeeping(root, box('<b>nové</b><form class="g" data-together=""><input value=""><i>2</i></form>'));
  eq('… a group whole', [root.textContent, at<HTMLInputElement>('input').value], ['nové1', 'moje']);
  set('<p data-fresh=""><button data-key="z">1</button></p>');
  const z = at('button');
  z.focus();
  redrawKeeping(root, box('<p data-fresh=""><button data-key="z">2</button></p>'));
  eq('… `data-fresh`: another button, the focus on it', [z.isConnected, at('button').textContent, document.activeElement === at('button')], [false, '2', true]);

  // The place: what has the focus stays at its height when something is added above it.
  let top = 40;
  const list = div();
  Object.defineProperty(list, 'scrollTop', { configurable: true, get: () => top, set: (n: number) => void (top = n) });
  const rect = (y: number, height: number) => ({ top: y, bottom: y + height, height, left: 0, right: 10, width: 10 }) as DOMRect;
  list.getBoundingClientRect = () => rect(0, 60);
  const fill = (ids: string[]) =>
    list.replaceChildren(
      ...ids.map((id) => {
        const x = document.createElement('p');
        x.dataset.id = id;
        x.getBoundingClientRect = () => rect([...list.children].indexOf(x) * 20 - top, 20);
        return x;
      }),
    );
  fill(['a', 'b', 'c', 'd', 'e', 'f']);
  let back = holdScroll(list, '', 'p');
  fill(['n1', 'n2', 'a', 'b', 'c', 'd', 'e', 'f']);
  back();
  eq('… the first item seen stays where it was', top, 80);
  back = holdScroll(list, '', 'p');
  fill(['b', 'c', 'd', 'e', 'f']);
  back();
  eq('… also when some above it went', top, 20);
  top = 0;
  back = holdScroll(list, '', 'p');
  fill(['n', 'b', 'c']);
  back();
  eq('… at the very top it stays at the top', top, 0);
  // A head that sticks at the top (#713): what is under it is not seen – the first one whose start is.
  {
    const heights = new Map<string, number>();
    const h = (id: string) => heights.get(id) ?? 20;
    const head = document.createElement('div');
    let headAt: () => DOMRect = () => rect(0, 30);
    head.style.cssText = 'position: sticky; top: 0px;';
    head.getBoundingClientRect = () => headAt();
    const under = (ids: string[]) => {
      fill(ids);
      const rows = [...list.children] as HTMLElement[];
      rows.forEach((x, i) => (x.getBoundingClientRect = () => rect(rows.slice(0, i).reduce((n, y) => n + h(y.dataset.id!), 30) - top, h(x.dataset.id!))));
      list.prepend(head);
    };
    const all = ['a', 'b', 'c', 'd', 'e', 'f'];
    const grown = (id: string, by: number) => {
      const done = holdScroll(list, '', 'p');
      heights.set(id, h(id) + by);
      under(all);
      done();
    };
    // At 60: „c“ (70–90, on the screen 10–30) is all under the head, „d“ is the first one seen.
    top = 60;
    under(all);
    grown('c', 53);
    eq('#713: an item under the sticking head grew: what is seen stays', top, 113);
    grown('c', -53);
    eq('… and back', top, 60);
    // At 70: „d“ is half under it (20–40): the one after it, whose start is seen, is held.
    top = 70;
    grown('d', 20);
    eq('… one that is half under it grew: the next one stays', top, 90);
    grown('d', -20);
    // One over the whole screen: it is held itself.
    heights.set('d', 200);
    top = 150;
    under(all);
    grown('b', 10);
    eq('… one over the whole screen: held by its start', top, 160);
    heights.clear();
    // The head not stuck yet (something is above it): it covers nothing.
    headAt = () => rect(50, 30);
    top = 65;
    under(all);
    const first = holdScroll(list, '', 'p');
    heights.set('b', 40);
    under(all);
    first();
    eq('… a head further down is not at the top', top, 85);
    heights.clear();
    // Only a button in the corner: it covers no text.
    headAt = () => ({ ...rect(0, 30), left: 8, right: 10, width: 2 }) as DOMRect;
    top = 60;
    under(all);
    eq('… a small one in the corner covers nothing: the first one on the screen is seen', seenItems(list, 'p')[0].dataset.id, 'b');
    headAt = () => rect(0, 30);
    eq('… the head does', seenItems(list, 'p')[0].dataset.id, 'd');
    // A field half under the head is held too, one all under it is not.
    const field = document.createElement('input');
    let fieldAt = 25;
    field.getBoundingClientRect = () => rect(fieldAt - (top - 60), 20);
    list.children[2].append(field);
    list.children[2].getBoundingClientRect = () => rect(5 - (top - 60), 45);
    field.focus();
    const held = holdScroll(list, '', 'p');
    fieldAt = 40;
    held();
    eq('… the field written in, half under the head: held', top, 75);
    top = 60;
    fieldAt = 5;
    const not = holdScroll(list, '', 'p');
    fieldAt = 15;
    not();
    eq('… all under it: what is seen is held', top, 60);
    field.blur();
    head.remove();
  }
  // Items known by their heading or a control's name; two of the same name by neither.
  const named = (ids: string[]) => {
    fill(ids);
    [...list.children].forEach((x, i) => {
      delete (x as HTMLElement).dataset.id;
      x.innerHTML = ids[i].startsWith('k') ? `<input data-field="${ids[i]}">` : `<b>${ids[i]} (${i})</b>`;
    });
  };
  named(['A', 'B', 'kc', 'D', 'E']);
  top = 40;
  back = holdScroll(list, '', 'p');
  named(['N', 'A', 'B', 'kc', 'D', 'E']);
  back();
  eq('… known by a control in it', top, 60);
  back = holdScroll(list, '', 'p');
  named(['A', 'B', 'kc', 'D', 'E']);
  back();
  eq('… and by a heading with another number', top, 40);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
