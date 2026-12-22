// A long press on a card of the timeline / acts and on a lane's head opens its menu (#195): WebKit on the
// iPad sends no contextmenu. Timeline (finger, pen) and acts (pen): 400 ms held without moving, the menu
// while held, the press's drag ends, its click after the lift doesn't redraw under the menu. Acts (finger):
// multisort picks the card up – lifted without moving = its menu, moved = a drop. Never with the mouse,
// never after moving; the system's contextmenu of the same press (Android) is not a second menu.
// The real BeatBoard in a DOM. The app's modules are imported after the DOM is installed.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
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
const { closeContextMenu } = await import('../src/contextmenu');
const { LONG_PRESS_MS } = await import('../src/gesture');

// The long press's timer (LONG_PRESS_MS) runs on the test's own clock (#363): it fires once the test's
// waits add up to its time – never because a busy machine ran the test slowly (a short tap lifted
// after 100 ms of the test, but later in real time). Other timers stay Node's, as in holdLongTimers.
let clock = 0;
let nextLong = -1;
const longTimers = new Map<number, { f: () => void; due: number }>();
const nodeSet = globalThis.setTimeout;
const nodeClear = globalThis.clearTimeout;
const setT = (f: (...x: unknown[]) => void, ms = 0, ...a: unknown[]): unknown => {
  if (ms !== LONG_PRESS_MS) return nodeSet(f, ms, ...a);
  const id = nextLong--;
  longTimers.set(id, { f: () => f(...a), due: clock + ms });
  return id;
};
const clearT = (id: unknown) => {
  if (typeof id === 'number' && id < 0) longTimers.delete(id);
  else nodeClear(id as Parameters<typeof clearTimeout>[0]);
};
for (const t of [window as unknown as Record<string, unknown>, globalThis as unknown as Record<string, unknown>]) {
  t.setTimeout = setT;
  t.clearTimeout = clearT;
}

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 4 });
const B = newBeat(data, 'lane1', 10, { title: 'Zrada', length: 4 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

/** Waits ms of real time, then moves the test's clock on by ms: the long presses due by then fire. */
const wait = async (ms: number) => {
  await new Promise((r) => nodeSet(r, ms));
  clock += ms;
  for (const [id, t] of [...longTimers]) {
    if (t.due > clock || !longTimers.has(id)) continue;
    longTimers.delete(id);
    t.f();
  }
};
const el = (id: string) => host.querySelector<HTMLElement>(`.tl:not([hidden]) .tl-beat[data-beat="${id}"], .ab:not([hidden]) .ab-card[data-id="${id}"]`)!;
const menu = () => document.querySelector<HTMLElement>('.ctx-menu');
const menuLabels = () => [...(menu()?.querySelectorAll('[role="menuitem"]') ?? [])].map((m) => m.textContent?.trim()).slice(0, 1);
const ptr = (target: EventTarget, type: string, o: { kind?: string; id?: number; x?: number; y?: number } = {}) =>
  target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType: o.kind ?? 'touch', pointerId: o.id ?? 1, clientX: o.x ?? 50, clientY: o.y ?? 50, button: 0, isPrimary: true }));
const reset = async () => {
  closeContextMenu();
  await wait(1100); // past the window in which a system contextmenu counts as the same press
  board['select'](null);
  await settle();
};

// ------------------------------------------------------------------ the timeline
ptr(el(A.id), 'pointerdown');
await wait(450);
eq('timeline, finger held 400 ms on a card: its menu, the card selected', [!!menu(), board['sel']?.id], [true, A.id]);
const dragAfter = board['drag'];
ptr(window, 'pointermove', { x: 120 });
eq('… the press drags nothing after the menu', [dragAfter, data.beats.find((b) => b.id === A.id)!.start], [null, 2]);
ptr(window, 'pointerup', { x: 120 });
const clicked = !el(A.id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
eq('… the click of the lift is swallowed, the menu stays', [clicked, !!menu()], [true, true]);
const m0 = menu();
const sys = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
el(A.id).dispatchEvent(sys);
eq('… a system contextmenu of the same press: not a second menu (the same one stays)', [sys.defaultPrevented, menu() === m0], [true, true]);
await reset();

ptr(el(B.id), 'pointerdown', { x: 50 });
ptr(window, 'pointermove', { x: 70 });
await wait(450);
ptr(window, 'pointerup', { x: 70 });
eq('timeline: a finger that moved (a drag): no menu', !!menu(), false);
await reset();

ptr(el(B.id), 'pointerdown', { x: 50 });
ptr(window, 'pointermove', { x: 56 });
await wait(450);
ptr(window, 'pointerup', { x: 56 });
eq('timeline: 6 px on a card is a drag already (4 px): no menu', !!menu(), false);
await reset();

ptr(el(B.id), 'pointerdown');
await wait(200);
const early = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
el(B.id).dispatchEvent(early);
eq('timeline: the system’s contextmenu while the finger is held (Android): no menu yet', [early.defaultPrevented, !!menu()], [true, false]);
await wait(300);
eq('… the long press opens it, the press’s drag ended', [!!menu(), board['drag']], [true, null]);
ptr(window, 'pointerup');
await reset();

ptr(el(B.id), 'pointerdown');
await wait(100);
ptr(window, 'pointercancel');
await wait(400);
eq('timeline: the press cancelled (the system took it): no menu', !!menu(), false);
await reset();

ptr(el(B.id), 'pointerdown');
await wait(100);
ptr(host.querySelector('.tl-scroll')!, 'pointerdown', { id: 2 });
await wait(400);
ptr(window, 'pointerup', { id: 2 });
ptr(window, 'pointerup');
eq('timeline: a second finger: the first press makes no menu', !!menu(), false);
await reset();

ptr(el(B.id), 'pointerdown', { kind: 'mouse' });
await wait(450);
ptr(window, 'pointerup', { kind: 'mouse' });
eq('timeline: the mouse held: no menu (its right button is the menu)', !!menu(), false);
await reset();

ptr(el(B.id), 'pointerdown', { kind: 'pen', id: 3 });
await wait(450);
eq('timeline: a pen held: the menu', [!!menu(), board['sel']?.id], [true, B.id]);
ptr(window, 'pointerup', { kind: 'pen', id: 3 });
await reset();

ptr(el(B.id), 'pointerdown');
await wait(100);
ptr(window, 'pointerup');
await wait(400);
eq('timeline: a short tap: no menu', !!menu(), false);
await reset();

ptr(host.querySelector<HTMLElement>('.tl-lane-head[data-lane-head="lane2"]')!, 'pointerdown', { y: 50 });
ptr(window, 'pointermove', { y: 70 });
await wait(450);
ptr(window, 'pointerup', { y: 70 });
eq('timeline: a lane head held but moved 20 px (no drag there): no menu', !!menu(), false);
await reset();

const head = host.querySelector<HTMLElement>('.tl-lane-head[data-lane-head="lane2"]')!;
ptr(head, 'pointerdown');
await wait(450);
eq('timeline: a lane head held: the lane’s menu', menuLabels()[0]?.startsWith('Upravit linku'), true);
ptr(window, 'pointerup');
await reset();

// ------------------------------------------------------------------ the acts
board['setMode']('acts');
await settle();
ptr(el(A.id), 'pointerdown');
await wait(450);
eq('acts, finger held: the card picked up (a drag), no menu yet', [!!menu(), board['actsDnd'].isDragging()], [false, true]);
ptr(window, 'pointerup');
const swallowed = !el(A.id).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
await wait(300); // the card glides back
eq('acts: lifted without moving: its menu, nothing moved, the click of the lift swallowed', [swallowed, !!menu(), board['sel']?.id, data.beats.find((b) => b.id === A.id)!.start, board['actsDnd'].isDragging()], [true, true, A.id, 2, false]);
await reset();

ptr(el(A.id), 'pointerdown', { kind: 'pen', id: 4 });
await wait(450);
eq('acts: a pen held: the menu', [!!menu(), board['sel']?.id], [true, A.id]);
ptr(window, 'pointermove', { kind: 'pen', id: 4, y: 90 });
ptr(window, 'pointerup', { kind: 'pen', id: 4, y: 90 });
await settle();
eq('… the pen moved after the menu: no drag, nothing moved, the menu stays', [board['actsDnd'].isDragging(), data.beats.find((b) => b.id === A.id)!.start, !!menu()], [false, 2, true]);
await reset();

ptr(el(A.id), 'pointerdown', { y: 50 });
await wait(400);
ptr(window, 'pointermove', { y: 90 });
ptr(window, 'pointerup', { y: 90 });
await settle();
eq('acts: picked up and moved: a drop, no menu', !!menu(), false);

// ------------------------------------------------------------------ multisort without onHold (the Natáčení)
{
  const { enableMultiSort } = await import('../src/multisort');
  const root = document.createElement('div');
  root.innerHTML = '<div class="l"><div class="i" id="i1">1</div><div class="i" id="i2">2</div></div>';
  document.body.append(root);
  const drops: number[] = [];
  const dnd = enableMultiSort(root, { item: '.i', list: '.l', scrollers: () => [], onDrop: (_i, _f, _t, index) => drops.push(index) });
  ptr(root.querySelector('#i1')!, 'pointerdown', { id: 9 });
  await wait(350);
  const picked = dnd.isDragging();
  ptr(window, 'pointerup', { id: 9 });
  await wait(300);
  eq('multisort without onHold: a finger held and lifted ends the drag as before, no menu (happy-dom has no layout: no drop target)', [picked, drops.length, dnd.isDragging(), !!menu()], [true, 0, false, false]);
  root.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
