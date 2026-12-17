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

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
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
const sys = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
el(A.id).dispatchEvent(sys);
eq('… a system contextmenu of the same press: not a second menu', [sys.defaultPrevented, document.querySelectorAll('.ctx-menu').length], [true, 1]);
await reset();

ptr(el(B.id), 'pointerdown', { x: 50 });
ptr(window, 'pointermove', { x: 70 });
await wait(450);
ptr(window, 'pointerup', { x: 70 });
eq('timeline: a finger that moved (a drag): no menu', !!menu(), false);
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
await wait(300); // the card glides back
eq('acts: lifted without moving: its menu, nothing moved', [!!menu(), board['sel']?.id, data.beats.find((b) => b.id === A.id)!.start, board['actsDnd'].isDragging()], [true, A.id, 2, false]);
await reset();

ptr(el(A.id), 'pointerdown', { kind: 'pen', id: 4 });
await wait(450);
eq('acts: a pen held: the menu', [!!menu(), board['sel']?.id], [true, A.id]);
ptr(window, 'pointerup', { kind: 'pen', id: 4 });
await reset();

ptr(el(A.id), 'pointerdown', { y: 50 });
await wait(400);
ptr(window, 'pointermove', { y: 90 });
ptr(window, 'pointerup', { y: 90 });
await settle();
eq('acts: picked up and moved: a drop, no menu', !!menu(), false);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
