// The story's chronology in a DOM (#167, D-119): „Řadit: podle scénáře | podle děje“ in the bar of the
// timeline and the acts, the timeline in the order of the story's world (no playhead, no time axis), the
// ↶ / ↷ marks with words, keys, drag, the inspector (↑ ↓, label), undo, read-only and the locked canvas
// (nothing written then). The real BeatBoard with fake events.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { focused, settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// happy-dom has no `Option` constructor (the browser's `new Option(text, value, defaultSelected, selected)`).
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
const { chronoOrder } = await import('../src/chrono');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
let changes = 0;
const board = new BeatBoard(host, { change: () => changes++, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 0, { title: 'A', length: 5 });
const B = newBeat(data, 'lane1', 10, { title: 'B', length: 5 });
const N = newBeat(data, 'lane2', 20, { title: 'N', length: 5 });
board.load(data);
board.setVisible(true);
await settle();

const d = () => board['data'] as typeof data;
const order = () => chronoOrder(d()).map((x) => x.title);
const orderBtns = () => [...bar.querySelectorAll<HTMLButtonElement>('.bb-order button')];
const pressed = () => orderBtns().map((b) => b.getAttribute('aria-pressed'));
const live = () => host.querySelector('.bb-sr[aria-live]')?.textContent ?? '';
const notice = () => (host.querySelector<HTMLElement>('.bb-notice')!.hidden ? '' : host.querySelector('.bb-notice')!.textContent);
const card = (id: string) => host.querySelector<HTMLElement>(`.tl-beat[data-beat="${id}"]`)!;
const key = (el: Element, k: string, extra: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
const clickOrder = async (i: number) => {
  orderBtns()[i].click();
  await settle();
};

// ---------------------------------------------------------------- the switch
eq('switch: in the bar of the timeline, the script order pressed', [orderBtns().map((b) => b.textContent), pressed()], [['podle scénáře', 'podle děje'], ['true', 'false']]);
eq('switch: a named group', bar.querySelector('.bb-order')!.getAttribute('aria-label'), 'Řadit kartičky');
await clickOrder(1);
eq('děj: pressed, the chronology shown, no playhead / acts / script row / layer / zoom', [pressed(), !!host.querySelector('.tl-chrono'), !!host.querySelector('.tl-ph'), !!host.querySelector('.tl-acts'), !!host.querySelector('.tl-script'), !!bar.querySelector('.bb-layer'), !!bar.querySelector('[aria-label^="Oddálit"]')], [['false', 'true'], true, false, false, false, false, false]);
eq('děj: no chronology yet – the story order, one place per card, said', [[A, B, N].map((x) => card(x.id).style.left), /Zatím ve stejném pořadí/.test(host.querySelector('.tl-chrono-info')!.textContent!)], [['0px', '136px', '272px'], true]);
eq('děj: no clear button without a chronology', bar.querySelector<HTMLElement>('.bb-chrono-clear')?.hidden, true);
eq('děj: nothing written by just looking', [d().canvas.chrono, changes], [{}, 0]);
board['setMode']('canvas');
await settle();
eq('canvas: no switch (its layout is its own)', orderBtns().length, 0);
board['setMode']('timeline');
await settle();
eq('back on the timeline: still „podle děje“', pressed(), ['false', 'true']);

// ---------------------------------------------------------------- keys
board['select']({ kind: 'beat', id: B.id });
await settle();
key(host, 'ArrowLeft');
await settle();
eq('← : the card happens one place earlier, every card keyed, saved, told', [order(), Object.keys(d().canvas.chrono!).length, changes, live()], [['B', 'A', 'N'], 3, 1, 'V ději: 1. z 3']);
eq('← : the time in the script stays', d().beats.find((x) => x.id === B.id)!.start, 10);
eq('A told before its place: ↷ with words', [card(A.id).querySelector('.tl-jump')?.textContent, card(A.id).querySelector('.tl-jump')?.getAttribute('aria-label'), card(A.id).classList.contains('jump')], ['↷', 'skok do budoucnosti (flash-forward)', true]);
eq('the tooltip: the place in the story and in the script', card(A.id).title.split('\n')[0], 'V ději 2. · ve scénáři 1. · skok do budoucnosti (flash-forward)');
eq('a chronology: the clear button is there', bar.querySelector<HTMLElement>('.bb-chrono-clear')?.hidden, false);
key(host, 'ArrowLeft');
await settle();
eq('← at the start: nothing, nothing saved', [order(), changes], [['B', 'A', 'N'], 1]);
key(host, 'ArrowUp');
await settle();
eq('↑ on the timeline: still the lane (as in the script order)', [d().beats.find((x) => x.id === B.id)!.laneId, order()], ['lane1', ['B', 'A', 'N']]);

// ---------------------------------------------------------------- undo
key(host, 'z', { ctrlKey: true });
await settle();
eq('Ctrl+Z: the chronology as before (none)', [order(), d().canvas.chrono], [['A', 'B', 'N'], {}]);
key(host, 'y', { ctrlKey: true });
await settle();
eq('Ctrl+Y: again', order(), ['B', 'A', 'N']);

// ---------------------------------------------------------------- the inspector
const ins = () => host.querySelector<HTMLElement>('.bb-chrono-sec')!;
eq('inspector: the place, ↑ disabled at the start', [ins().querySelector('.bb-chrono-pos')!.textContent, ins().querySelector<HTMLButtonElement>('.bb-chrono-up')!.disabled], ['V ději: 1. z 3', true]);
ins().querySelector<HTMLButtonElement>('.bb-chrono-down')!.click();
await settle();
eq('↓ Později: one place later, the focus stays on it, told', [order(), focused(), live()], [['A', 'B', 'N'], 'button.btn.small-btn.bb-chrono-down "↓ Později"', 'V ději: 2. z 3']);
const label = ins().querySelector<HTMLInputElement>('.bb-chrono-label')!;
eq('label: limited to 40', label.maxLength, 40);
label.focus();
label.value = 'o  10 let dříve ';
label.dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('label: cleaned, shown on the card', [d().canvas.chrono![B.id].l, card(B.id).querySelector('.tl-chrono-label')?.textContent], ['o 10 let dříve', 'o 10 let dříve']);
key(host, 'z', { ctrlKey: true });
await settle();
eq('label: one undo step', d().canvas.chrono![B.id].l, undefined);

// ---------------------------------------------------------------- drag on the timeline
board['select']({ kind: 'beat', id: N.id });
await settle();
const pe = (type: string, x: number, target: EventTarget) => target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 10, button: 0, bubbles: true, cancelable: true, pointerId: 1 }));
pe('pointerdown', 500, card(N.id).querySelector('.tl-beat-title')!);
pe('pointermove', 500 - 136 * 2 - 10, window);
pe('pointerup', 500 - 136 * 2 - 10, window);
await settle();
eq('drag two places to the left: first in the story', order(), ['N', 'A', 'B']);
eq('drag: the time and lane in the script stay', [d().beats.find((x) => x.id === N.id)!.start, d().beats.find((x) => x.id === N.id)!.laneId], [20, 'lane2']);
key(host, 'z', { ctrlKey: true });
await settle();
eq('drag: one undo step', order(), ['A', 'B', 'N']);
const c0 = changes;
host.querySelector('.tl-chrono')!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: 300, clientY: 10 }));
eq('double click: no new card on the chronology (no time axis)', [d().beats.length, changes], [3, c0]);

// ---------------------------------------------------------------- the acts
board['setMode']('acts');
await settle();
const list = () => host.querySelector<HTMLElement>('.ab-list[data-chrono]');
eq('acts „podle děje“: one list, numbered, with the act', [!!list(), [...list()!.querySelectorAll('.ab-chrono-no')].map((e) => e.textContent), !!list()!.querySelector('.ab-actchip')], [true, ['1.', '2.', '3.'], true]);
board['select']({ kind: 'beat', id: N.id });
await settle();
key(host, 'ArrowUp');
await settle();
eq('acts: ↑ moves in the story', order(), ['A', 'N', 'B']);
key(host, 'ArrowRight');
await settle();
eq('acts: → does nothing here (the time is not shown)', [order(), d().beats.find((x) => x.id === N.id)!.start], [['A', 'N', 'B'], 20]);
board['laneFilter'] = 'lane2';
board['renderMain']();
await settle();
eq('acts: the lane filter hides cards, the numbers stay those of the whole story', [...list()!.querySelectorAll('.ab-chrono-no')].map((e) => e.textContent), ['2.']);
board['laneFilter'] = '';
board['setMode']('timeline');
await settle();

// ---------------------------------------------------------------- locked canvas and read-only: nothing written
const before = JSON.stringify(d().canvas.chrono);
const c1 = changes;
board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
await settle();
board['select']({ kind: 'beat', id: B.id });
await settle();
key(host, 'ArrowLeft');
await settle();
eq('locked: ← writes nothing, said', [JSON.stringify(d().canvas.chrono), changes, /zamčené/.test(notice()!)], [before, c1, true]);
eq('locked: the label field disabled, the reason in the inspector', [ins().querySelector<HTMLInputElement>('.bb-chrono-label')!.disabled, /zamčené/.test(ins().textContent!)], [true, true]);
ins().querySelector<HTMLButtonElement>('.bb-chrono-down')!.click();
await settle();
eq('locked: ↓ writes nothing', [JSON.stringify(d().canvas.chrono), changes], [before, c1]);
pe('pointerdown', 500, card(B.id).querySelector('.tl-beat-title')!);
pe('pointermove', 900, window);
pe('pointerup', 900, window);
await settle();
eq('locked: a drag writes nothing', [JSON.stringify(d().canvas.chrono), changes], [before, c1]);
board.setCanvasLock(null);
board.setReadOnly(true);
await settle();
key(host, 'ArrowLeft');
await settle();
eq('read-only: no ↑ ↓, the label disabled, keys write nothing', [!!ins().querySelector('.bb-chrono-up'), ins().querySelector<HTMLInputElement>('.bb-chrono-label')!.disabled, JSON.stringify(d().canvas.chrono), changes], [false, true, before, c1]);
eq('read-only: no clear button', !!bar.querySelector('.bb-chrono-clear'), false);
board.setReadOnly(false);
await settle();

// ---------------------------------------------------------------- back to the script order
await clickOrder(0);
eq('podle scénáře: the timeline with its playhead again', [pressed(), !!host.querySelector('.tl-chrono'), !!host.querySelector('.tl-ph')], [['true', 'false'], false, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
