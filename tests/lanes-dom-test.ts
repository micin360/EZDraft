// Story lines on the Beat Board everywhere (#195), the real BeatBoard in a DOM: the lane filter holds in
// every view (a filter left on from the acts never lets Delete / „+ Beat“ act on a hidden card), the lane
// of several cards at once (inspector, „Linka ▸“), one undo step, the filter turned off when the cards go
// to a hidden lane, ↑ ↓ on the timeline told to screen readers, the lane's menu (order, show only, delete).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { MenuItem } from '../src/contextmenu';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BeatBoard } = await import('../src/beatboard');
const { emptyBoard } = await import('../src/types');
const { newBeat } = await import('../src/story');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const host = document.createElement('div');
const bar = document.createElement('div');
bar.id = 'context-bar';
document.body.append(bar, host);
let changes = 0;
const board = new BeatBoard(host, { change: () => changes++, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 0, { title: 'A', length: 5 });
const B = newBeat(data, 'lane1', 10, { title: 'B', length: 5 });
const C = newBeat(data, 'lane2', 20, { title: 'C', length: 5 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const d = () => board['data'] as typeof data;
const laneOf = (id: string) => d().beats.find((b) => b.id === id)?.laneId;
const live = () => host.querySelector('.bb-sr[aria-live]')?.textContent ?? '';
const rows = () => [...host.querySelectorAll<HTMLElement>('.tl-lane')].map((r) => r.dataset.lane);
const filter = () => bar.querySelector<HTMLSelectElement>('.bb-lane-filter') ?? host.querySelector<HTMLSelectElement>('.bb-lane-filter');
const key = (k: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, altKey: k.startsWith('Arrow') }));

// ---- The filter in every view: chosen on the timeline, only its lane has a row.
eq('timeline: the lane filter is offered', !!filter(), true);
eq('timeline: every lane without a filter', rows(), ['lane1', 'lane2', 'lane3']);
filter()!.value = 'lane2';
filter()!.dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('timeline: only the filtered lane has a row', rows(), ['lane2']);
eq('timeline: a hidden lane’s card is not drawn', [...host.querySelectorAll<HTMLElement>('.tl-beat')].map((e) => e.dataset.beat), [C.id]);
eq('timeline: the filter stays chosen after the render', filter()!.value, 'lane2');

// ---- Changing the lane to a hidden one turns the filter off (the card never vanishes).
board['select']({ kind: 'beat', id: C.id });
await settle();
key('ArrowUp');
await settle();
eq('↑ on the timeline: the card goes one lane up', laneOf(C.id), 'lane1');
eq('↑ to a lane hidden by the filter: the filter is off', board['laneFilter'], '');
eq('↑: every lane shown again', rows(), ['lane1', 'lane2', 'lane3']);
eq('↑: told to screen readers', live(), 'Linka: A-linka – filtr linky zrušen, zobrazeny všechny linky.');
key('ArrowDown');
await settle();
eq('↓: back in B-linka, told', [laneOf(C.id), live()], ['lane2', 'Linka: B-linka']);
board['undo']();
await settle();
eq('undo: the ↓ step back', laneOf(C.id), 'lane1');
board['undo']();
await settle();
eq('undo: the ↑ step back', laneOf(C.id), 'lane2');

// ---- Several cards at once: the inspector of a multi-selection, one undo step.
board['setMode']('acts');
await settle();
board['selectBeats']([A.id, C.id], 'replace');
await settle();
const multiLane = [...host.querySelectorAll<HTMLSelectElement>('.bb-inspector select, select.bb-field')].find((s) => [...s.options].some((o) => o.textContent === 'různé linky'));
eq('several cards in different lanes: „různé linky“ shown', multiLane?.value, '');
multiLane!.value = 'lane3';
multiLane!.dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('several cards: both moved to the lane', [laneOf(A.id), laneOf(C.id)], ['lane3', 'lane3']);
eq('several cards: told how many', live(), '2 kartičky v lince Postavy');
board['undo']();
await settle();
eq('several cards: one undo step takes both back', [laneOf(A.id), laneOf(C.id)], ['lane1', 'lane2']);

// ---- „Linka ▸“ of a card's menu: ✓ at the shared lane, a choice moves all the selected cards.
const menu = board['laneMenu']([A.id, B.id]) as MenuItem;
eq('„Linka ▸“: every lane, ✓ at the lane of both cards', menu.submenu!.map((x) => x.label), ['✓ A-linka', 'B-linka', 'Postavy']);
menu.submenu![1].action!();
await settle();
eq('„Linka ▸“: both cards in B-linka', [laneOf(A.id), laneOf(B.id)], ['lane2', 'lane2']);
board['undo']();
await settle();
const mixed = board['laneMenu']([A.id, C.id]) as MenuItem;
eq('„Linka ▸“: no ✓ for cards in different lanes', mixed.submenu!.map((x) => x.label), ['A-linka', 'B-linka', 'Postavy']);
board['readOnly'] = true;
eq('„Linka ▸“: off when read-only', (board['laneMenu']([A.id]) as MenuItem).disabled, true);
board['readOnly'] = false;

// ---- A filter left on from the acts: on the timeline Delete acts on the shown cards only, never on
// none (before #195 the timeline drew every lane, but the selection dropped the hidden ones).
board['laneFilter'] = 'lane1';
board['setMode']('timeline');
await settle();
eq('a filter from the acts holds on the timeline', rows(), ['lane1']);
board['select']({ kind: 'beat', id: A.id });
await settle();
eq('a shown card selected: Delete has a card to delete', [...board['selectedBeats']()], [A.id]);

// ---- The lane's menu: order and „show only this lane“.
board['laneFilter'] = '';
board['render']();
await settle();
board['moveLane']('lane3', -1);
await settle();
eq('lane menu: „Posunout výš“ moves the lane', d().lanes.map((l) => l.id), ['lane1', 'lane3', 'lane2']);
board['moveLane']('lane1', -1);
eq('lane menu: the first lane goes no higher', d().lanes.map((l) => l.id), ['lane1', 'lane3', 'lane2']);
board['undo']();
await settle();
eq('lane order: undo', d().lanes.map((l) => l.id), ['lane1', 'lane2', 'lane3']);
board['setLaneFilter']('lane2');
await settle();
eq('lane menu: „Zobrazit jen tuto linku“', [board['laneFilter'], rows()], ['lane2', ['lane2']]);
// Deleting the filtered lane: the filter goes with it (never a filter for a lane that is gone).
board['dropLane']('lane2', 'lane1');
await settle();
eq('the filtered lane deleted: the filter is off, its cards moved', [board['laneFilter'], laneOf(C.id), rows()], ['', 'lane1', ['lane1', 'lane3']]);
board['undo']();
await settle();
eq('lane delete: undo brings the lane and its card back', [d().lanes.map((l) => l.id), laneOf(C.id)], [['lane1', 'lane2', 'lane3'], 'lane2']);

// ---- The lane's name by the keyboard (a button: Enter = click without a pointer) selects the lane.
board['select'](null);
await settle();
const head = host.querySelector<HTMLButtonElement>('[data-lane-head="lane3"]')!;
head.dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
await settle();
eq('Enter on a lane name: the lane in the inspector', board['sel'], { kind: 'lane', id: 'lane3' });
await new Promise((r) => setTimeout(r, 5));
eq('Enter on a lane name: the focus in the inspector’s name', document.activeElement?.classList.contains('bb-title-input'), true);

// ---- A filter that hides the selection deselects it (keys and „+ Beat“ never act on hidden cards).
board['select']({ kind: 'beat', id: A.id });
board['setLaneFilter']('lane2');
await settle();
eq('filter hiding the selected card: deselected, told', [board['sel'], live()], [null, 'Zobrazena jen linka B-linka.']);
eq('filter: „+ Beat“ goes to the shown lane', board['laneForNew'](), 'lane2');
board['sel'] = { kind: 'beat', id: A.id }; // set directly (as a collaborator's change might leave it)
const startA = d().beats.find((b) => b.id === A.id)!.start;
key('ArrowRight');
key('ArrowDown');
await settle();
eq('a hidden card selected: ← → ↑ ↓ change nothing', [d().beats.find((b) => b.id === A.id)!.start, laneOf(A.id)], [startA, 'lane1']);
board['select']({ kind: 'lane', id: 'lane1' });
board['setLaneFilter']('lane2');
eq('filter hiding the selected lane: deselected', board['sel'], null);
// „+ Linka“ with a filter on: the new lane is shown.
board['addLaneUI']();
await settle();
const added = d().lanes[3].id;
eq('„+ Linka“ under a filter: the filter is off, the new lane selected', [board['laneFilter'], board['sel']], ['', { kind: 'lane', id: added }]);
eq('the filter’s options follow the lanes', [...filter()!.options].map((o) => o.value), ['', 'lane1', 'lane2', 'lane3', added]);
board['undo']();
await settle();
eq('undo of „+ Linka“: the option is gone too', [...filter()!.options].map((o) => o.value), ['', 'lane1', 'lane2', 'lane3']);

// ---- A filter for a lane that is gone (a collaborator deleted it) shows everything.
board['setLaneFilter']('lane3');
d().lanes = d().lanes.filter((l) => l.id !== 'lane3');
board['renderMain']();
await settle();
eq('filtered lane deleted by a collaborator: every lane shown', [board['laneFilter'], rows(), filter()!.value], ['', ['lane1', 'lane2'], '']);
// Deleting a lane into a target that is gone meanwhile: nothing happens (no cards in a missing lane).
board['dropLane']('lane2', 'lane3');
eq('delete into a lane that is gone: refused', [d().lanes.map((l) => l.id), laneOf(C.id)], [['lane1', 'lane2'], 'lane2']);
// Another project: the filter never carries over (lane ids repeat across projects).
board['setLaneFilter']('lane2');
const other = emptyBoard();
newBeat(other, 'lane1', 0, { title: 'O' });
board.load(other);
await settle();
eq('another project: the filter is off', [board['laneFilter'], rows()], ['', ['lane1', 'lane2', 'lane3']]);

// ---- Menus by the pointer and by the menu key (the event reaches the focused board).
const menuItems = () => [...document.querySelectorAll('.ctx-menu .ctx-item')].map((x) => x.textContent);
const { closeContextMenu } = await import('../src/contextmenu');
const headEl = host.querySelector<HTMLElement>('[data-lane-head="lane2"]')!;
headEl.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 200 }));
await settle();
eq('right click on a lane name: the lane’s menu', menuItems().slice(0, 3), ['Upravit linkuEnter', 'Nová kartička v lince', 'Zobrazit jen tuto linku']);
closeContextMenu();
const O = d().beats[0];
board['select']({ kind: 'beat', id: O.id });
await settle();
const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 600, clientY: 400 });
host.dispatchEvent(ev);
await settle();
eq('the menu key on the board with a card selected: the card’s menu', [ev.defaultPrevented, menuItems().slice(0, 2)], [true, ['Upravit v inspektoru', 'Linka▸']]);
closeContextMenu();

// ---- A double click / tap on an empty row adds a card there (the first press redraws the row).
const track = () => host.querySelector<HTMLElement>('.tl-lane[data-lane="lane2"] .tl-track')!;
// The test DOM stamps an event with the real time (its init's timeStamp is ignored): each event gets
// the given time instead, so the double-press window is checked on these times, not on how fast a
// busy machine runs the test (#363).
const at = <E extends Event>(e: E, t: number): E => Object.defineProperty(e, 'timeStamp', { value: t });
const press = (el: HTMLElement, t: number) => el.dispatchEvent(at(new PointerEvent('pointerdown', { bubbles: true, button: 0, clientX: 400, clientY: 10 }), t));
const n0 = d().beats.length;
press(track(), 1000);
await settle();
press(track(), 1200);
await settle();
eq('double press on an empty row: a card in that lane', [d().beats.length, d().beats.at(-1)?.laneId], [n0 + 1, 'lane2']);
board['undo']();
await settle();
press(track(), 5000);
await settle();
press(track(), 9000);
await settle();
eq('two presses far apart in time: no card', d().beats.length, n0);
// In the acts: a double click on a card opens the inspector (its first click redraws the card).
board['setMode']('acts');
await settle();
const card = () => host.querySelector<HTMLElement>(`.ab-card[data-id="${O.id}"]`)!;
card().dispatchEvent(at(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 50 }), 20_000));
await settle();
card().dispatchEvent(at(new MouseEvent('click', { bubbles: true, clientX: 50, clientY: 50 }), 20_200));
await new Promise((r) => setTimeout(r, 5));
eq('acts: a double click on a card focuses the inspector', document.activeElement?.classList.contains('bb-title-input'), true);
board['setMode']('timeline');
await settle();

// ---- Read-only: nothing changes the lane.
board['readOnly'] = true;
board['setLane']([O.id], 'lane2');
eq('read-only: the lane stays', laneOf(O.id), 'lane1');
board['readOnly'] = false;

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
