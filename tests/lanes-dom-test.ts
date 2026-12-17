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
const key = (k: string) => host.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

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
const mixed = board['laneMenu']([A.id, C.id, B.id]) as MenuItem;
eq('„Linka ▸“: no ✓ for cards in different lanes… (all in B now)', mixed.submenu!.map((x) => x.label), ['A-linka', '✓ B-linka', 'Postavy']);
board['undo']();
await settle();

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

// ---- Read-only: nothing changes the lane.
board['readOnly'] = true;
board['setLane']([A.id], 'lane3');
eq('read-only: the lane stays', laneOf(A.id), 'lane1');
board['readOnly'] = false;

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
