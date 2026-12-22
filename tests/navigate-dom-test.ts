// "Ukázat v …" in the target windows (#193): the Natáčení shows a strip hidden by its search (the
// field cleared too), the Nástěnka its card, both focused and highlighted; the Beat Board moves its
// playhead to the scene and selects the scene's card – or none, never an unrelated one.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { focused, settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { Stripboard } = await import('../src/stripboard');
const { Board } = await import('../src/board');
const { BeatBoard } = await import('../src/beatboard');
const { emptyBoard, newProject } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { getScenes } = await import('../src/scenes');
const { addDay, moveStrip } = await import('../src/schedule');
const { BudgetView } = await import('../src/budgetview');
const { newEntity } = await import('../src/bible');
const { setRevealer } = await import('../src/navigate');
const { SceneBreakdown } = await import('../src/breakdown');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana čeká.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 'a2', type: 'action', text: 'Petr běží.' },
  { id: 's3', type: 'scene', text: 'INT. BYT - NOC' },
  { id: 'a3', type: 'action', text: 'Ticho.' },
];
const scenes = getScenes(blocks);

{
  const project = newProject(blocks);
  const root = document.createElement('div');
  const bar = document.createElement('div');
  document.body.append(bar, root);
  const sb = new Stripboard(root, { project: () => project, scenes: () => scenes, change: () => {}, openScene: () => {}, readOnly: () => false, exportPdf: () => {} }, bar);
  sb.setVisible(true);
  const search = root.querySelector<HTMLInputElement>('.sched-search')!;
  search.value = 'kavárna';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  const strip = (id: string) => [...root.querySelectorAll<HTMLElement>('.strip')].find((x) => x.dataset.scene === id)!;
  eq('schedule: the search hides the strip', strip('s2').hidden, true);
  sb.revealScene('s2');
  eq('schedule: shown – search cleared (the field too), all strips back', [search.value, strip('s2').hidden, strip('s3').hidden], ['', false, false]);
  eq('schedule: the strip focused and highlighted', [focused().startsWith('div.strip'), strip('s2').classList.contains('reveal-flash')], [true, true]);
  sb.revealScene('nothing'); // no such strip: nothing happens, no error
  const sproto = (globalThis as unknown as { HTMLElement: { prototype: HTMLElement } }).HTMLElement.prototype;
  const sorig = sproto.scrollIntoView;
  const sscrolled: string[] = [];
  sproto.scrollIntoView = function (this: HTMLElement) {
    sscrolled.push(this.dataset.scene ?? this.dataset.day ?? '?');
  };
  const marked = () => [...root.querySelectorAll<HTMLElement>('[aria-current]')].map((x) => [x.dataset.scene, x.classList.contains('strip-current')]);
  sb.follow('s3');
  eq('schedule follow: the strip marked and scrolled to', [marked(), sscrolled], [[['s3', true]], ['s3']]);
  sb.follow('s3');
  sb.setVisible(true); // re-rendered
  eq('schedule follow: the same scene – no scroll; the mark survives a re-render', [marked(), sscrolled], [[['s3', true]], ['s3']]);
  sb.follow('s1');
  eq('schedule follow: only the current one', marked(), [['s1', true]]);
  search.value = 'les';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  sb.follow('s2'); // hidden by the search: marked, not scrolled to
  eq('schedule follow: a strip hidden by the search – marked, not scrolled', [marked(), sscrolled.length], [[['s2', true]], 2]);
  search.value = '';
  search.dispatchEvent(new Event('input', { bubbles: true }));
  sproto.scrollIntoView = sorig;

  // Days (from the budget, #193): the first one focused, every one highlighted, unknown ones skipped.
  const d1 = addDay(project.schedule);
  const d2 = addDay(project.schedule);
  const d3 = addDay(project.schedule);
  sb.refresh();
  (document.activeElement as HTMLElement | null)?.blur();
  sb.setVisible(true);
  const day = (id: string) => [...root.querySelectorAll<HTMLElement>('.sched-day')].find((x) => x.dataset.day === id)!;
  sb.revealDays([d3.id, 'gone', d1.id]);
  eq('days: the first focused, all asked for highlighted, the others not', [document.activeElement === day(d3.id), day(d3.id).classList.contains('reveal-flash'), day(d1.id).classList.contains('reveal-flash'), day(d2.id).classList.contains('reveal-flash')], [true, true, true, false]);
  sb.revealDays(['gone']); // none there: nothing happens
}

{
  const host = document.createElement('div');
  document.body.append(host);
  const noop = () => {};
  const board = new Board(host, { open: noop, move: noop, synopsis: noop, color: noop, renamePlotLine: noop, addPlotLine: () => '', insert: noop, removePlotLine: noop, setPlotLineColor: noop, remove: noop });
  board.render(scenes, []);
  board.revealScene('s3');
  const card = host.querySelector<HTMLElement>('.card[data-index="2"]')!;
  eq('board: the card focused and highlighted', [document.activeElement === card, card.classList.contains('reveal-flash'), card.tabIndex], [true, true, -1]);

  // The scene of the script's caret (#193): marked, scrolled to only when it is another scene.
  const scrolled: string[] = [];
  const proto = (globalThis as unknown as { HTMLElement: { prototype: HTMLElement } }).HTMLElement.prototype;
  const orig = proto.scrollIntoView;
  proto.scrollIntoView = function (this: HTMLElement) {
    scrolled.push(this.dataset.index ?? this.dataset.scene ?? '?');
  };
  const current = () => [...host.querySelectorAll<HTMLElement>('[aria-current]')].map((c) => [c.dataset.index, c.classList.contains('card-current')]);
  board.follow('s2');
  eq('follow: the card marked (aria-current) and scrolled to', [current(), scrolled], [[['1', true]], ['1']]);
  board.follow('s2');
  board.render(scenes, []);
  eq('follow: the same scene again – no scroll; the mark survives a re-render', [current(), scrolled], [[['1', true]], ['1']]);
  board.follow(undefined);
  eq('follow: no scene – nothing marked', current(), []);
  proto.scrollIntoView = orig;
}

{
  const host = document.createElement('div');
  const bar = document.createElement('div');
  bar.id = 'context-bar';
  document.body.append(bar, host);
  const bb = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
  const data = emptyBoard();
  const late = newBeat(data, 'lane1', 80, { title: 'Pozdě', length: 5 });
  late.sceneId = 's2';
  const early = newBeat(data, 'lane1', 5, { title: 'Brzy', length: 5 });
  early.sceneId = 's2';
  bb.load(data);
  bb.setContext({ scenes, blocks, pageSize: 'A4' as never });
  bb.setVisible(true);
  await settle();
  const selected = () => [...host.querySelectorAll<HTMLElement>('.selected[data-beat], [data-beat].selected')].map((e) => e.dataset.beat);
  const ph = () => host.querySelector('.tl-ph-text')?.textContent ?? '';
  bb.showScene('s2');
  await settle();
  eq('beats: the scene\'s first card in story order selected', selected().includes(early.id) && !selected().includes(late.id), true);
  eq('beats: the playhead on the scene (after the selection)', ph().includes('Sc. 2'), true);
  bb.followScene('s2'); // the playhead followed the editor to scene 2 before …
  bb.revealBeat(late.id); // … and the user moved it away (a card selected)
  await settle();
  const away = ph();
  bb.showScene('s2');
  await settle();
  eq('beats: asked for again – the playhead goes back to the scene', [away.includes('Sc. 2'), ph().includes('Sc. 2')], [false, true]);
  bb.showScene('s3');
  await settle();
  eq('beats: a scene without a card – nothing selected', [selected().length, ph().includes('Sc. 3')], [0, true]);
}

{
  // Rozpočet → the days of a Bible line in the Natáčení (#193), as the plan is when clicked.
  const bl: Block[] = [
    { id: 'k1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'k2', type: 'character', text: 'JANA' },
    { id: 'k3', type: 'dialogue', text: 'Ahoj.' },
    { id: 'k4', type: 'scene', text: 'EXT. LES - NOC' },
    { id: 'k5', type: 'scene', text: 'INT. BYT - NOC' },
    { id: 'k6', type: 'character', text: 'JANA' },
    { id: 'k7', type: 'dialogue', text: 'Ne.' },
  ];
  const sc = getScenes(bl);
  const project = newProject(bl);
  const jana = newEntity('character', 'Jana', { dayRate: 1000 });
  project.bible.entities.push(jana);
  const [d1, d2, d3] = [addDay(project.schedule), addDay(project.schedule), addDay(project.schedule)];
  moveStrip(project.schedule, 'k1', d1.id, 0);
  moveStrip(project.schedule, 'k4', d2.id, 0);
  moveStrip(project.schedule, 'k5', d3.id, 0);
  const went: unknown[] = [];
  let opened = 0;
  setRevealer((t, place) => went.push([t, place]));
  const root = document.createElement('div');
  document.body.append(root);
  const bv = new BudgetView(root, { project: () => project, scenes: () => sc, change: () => {}, readOnly: () => true, openInBible: () => {}, openSchedule: () => opened++ });
  bv.setVisible(true);
  const daysBtn = () => root.querySelector<HTMLButtonElement>('.budget-auto .c-qty button')!;
  eq('budget: the line says 2 days, the button is named by its text', [daysBtn().textContent, daysBtn().getAttribute('aria-label')], ['2 dny', null]);
  daysBtn().click();
  eq('budget: its days in the Natáčení (first, then the rest)', went, [[{ kind: 'day', id: d1.id, more: [d3.id] }, 'schedule']]);
  // The plan changes after the row was drawn (a collaborator): the click goes by the plan as it is now.
  const btn = daysBtn();
  project.schedule.days.reverse();
  btn.click();
  eq('budget: the days as the plan is now', went[1], [{ kind: 'day', id: d3.id, more: [d1.id] }, 'schedule']);
  project.schedule.days.forEach((d) => (d.items = []));
  btn.click();
  eq('budget: no days any more – the Natáčení opened', [went.length, opened], [2, 1]);
  setRevealer(null);
}

await settle();
// Rozpis scény: the days the scene is planned on lead to that day in the Natáčení (D-129).
{
  const project = newProject(blocks);
  const panel = document.createElement('div');
  document.body.append(panel);
  let cur = 1;
  const bd = new SceneBreakdown(panel, { project: () => project, scenes: () => scenes, currentScene: () => cur, step: () => false, say: () => {}, modeActive: () => false, toggleMode: () => {}, tag: () => {}, exportSheet: () => {}, prompt: async () => null, openInBible: () => {}, showPanel: () => {}, readOnly: () => true });
  const went: unknown[] = [];
  setRevealer((t, place) => went.push([t, place]));
  bd.open(true);
  bd.refresh(); // settles its key – a later plan change alone must re-render
  eq('breakdown: an unplanned scene – no days row', panel.querySelector('.bd-days'), null);
  const [d1, d2, d3] = [addDay(project.schedule), addDay(project.schedule), addDay(project.schedule)];
  d2.date = '2026-03-05';
  moveStrip(project.schedule, 's2', d3.id, 0);
  moveStrip(project.schedule, 's1', d1.id, 0);
  d2.items.push({ ...d3.items[0], id: 'split' }); // a scene shot over two days
  bd.refresh();
  const links = () => [...panel.querySelectorAll<HTMLButtonElement>('.bd-days button')];
  eq('breakdown: the days of the scene, in plan order, refreshed on a plan change', links().map((b) => b.textContent), ['Den 2 (5. 3.)', 'Den 3']);
  links()[1].click();
  eq('breakdown: a day leads to that day in the Natáčení', went, [[{ kind: 'day', id: d3.id }, 'schedule']]);
  eq('breakdown: the button names the whole date', links()[0].getAttribute('aria-label'), 'Den 2, 5. března 2026 – ukázat v Natáčení');
  d3.date = '2026-03-09';
  bd.refresh();
  eq('breakdown: a changed date alone re-renders', links().map((b) => b.textContent), ['Den 2 (5. 3.)', 'Den 3 (9. 3.)']);
  project.schedule.days.splice(1, 1); // day 2 removed – day 3 becomes day 2
  bd.refresh();
  eq('breakdown: a removed day – the rest renumbered', links().map((b) => b.textContent), ['Den 2 (9. 3.)']);
  links()[0].click();
  eq('breakdown: the first button too', went[1], [{ kind: 'day', id: d3.id }, 'schedule']);
  cur = 0;
  bd.refresh();
  eq('breakdown: another scene – its own day', links().map((b) => b.textContent), ['Den 1']);
  eq('breakdown: nothing in the project changed by showing or clicking', [project.schedule.days.length, d1.items.length, d3.items.length], [2, 1, 1]);
  setRevealer(null);
  panel.remove();
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
