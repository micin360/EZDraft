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
const { chronoOrder, moveInChrono } = await import('../src/chrono');
const { addLink } = await import('../src/links');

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
eq('switch: a named group', bar.querySelector('.bb-order')!.getAttribute('aria-label'), 'Řadit');
await clickOrder(1);
eq('děj: pressed, the chronology shown, no playhead / acts / script row / layer / zoom', [pressed(), !!host.querySelector('.tl-chrono'), !!host.querySelector('.tl-ph'), !!host.querySelector('.tl-acts'), !!host.querySelector('.tl-script'), !!bar.querySelector('.bb-layer'), !!bar.querySelector('[aria-label^="Oddálit"]')], [['false', 'true'], true, false, false, false, false, false]);
eq('děj: no chronology yet – the story order, one place per card, said', [[A, B, N].map((x) => card(x.id).style.left), /Zatím ve stejném pořadí/.test(host.querySelector('.tl-chrono-help')!.textContent!)], [['0px', '136px', '272px'], true]);
eq('děj: no clear button without a chronology', bar.querySelector<HTMLElement>('.bb-chrono-clear')?.hidden, true);
eq('děj: nothing written by just looking', [d().canvas.chrono, changes], [{}, 0]);
board['setMode']('canvas');
await settle();
eq('canvas: no switch (its layout is its own)', orderBtns().length, 0);
// D-134 on the canvas: Ctrl+A by the layout's letter (Russian „ф“ = the key at A); AltGr never.
{
  const cv = host.querySelector<HTMLElement>('.cv')!;
  cv.focus();
  board['selectBeats']([], 'replace');
  cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'ą', code: 'KeyA', ctrlKey: true, altKey: true, bubbles: true, cancelable: true }));
  await settle();
  const afterAltGr = board['selectedBeats']().size;
  cv.dispatchEvent(new KeyboardEvent('keydown', { key: 'ф', code: 'KeyA', ctrlKey: true, bubbles: true, cancelable: true }));
  await settle();
  eq('canvas: AltGr + A (ą) selects nothing; Ctrl + „ф“ (Russian, the key at A) selects every card', [afterAltGr, board['selectedBeats']().size], [0, 3]);
  board['select'](null);
}
board['setMode']('timeline');
await settle();
eq('back on the timeline: still „podle děje“', pressed(), ['false', 'true']);

// ---------------------------------------------------------------- keys
board['select']({ kind: 'beat', id: A.id });
await settle();
key(host, 'ArrowLeft', { altKey: true });
await settle();
eq('← on the first card before any chronology: nothing made, nothing saved (G4 B1)', [d().canvas.chrono, changes], [{}, 0]);
board['select']({ kind: 'beat', id: B.id });
await settle();
key(host, 'ArrowLeft', { altKey: true });
await settle();
eq('← : the card happens one place earlier, every card keyed, saved, told', [order(), Object.keys(d().canvas.chrono!).length, changes, live()], [['B', 'A', 'N'], 3, 1, 'V ději: 1. z 3']);
eq('← : the time in the script stays', d().beats.find((x) => x.id === B.id)!.start, 10);
eq('B told after A but happening before: ↶ with words, A unmarked', [card(B.id).querySelector('.tl-jump')?.textContent, card(B.id).querySelector('.tl-jump')?.getAttribute('aria-label'), card(B.id).classList.contains('jump'), !!card(A.id).querySelector('.tl-jump')], ['↶', 'návrat do minulosti (flashback)', true, false]);
eq('the tooltip: the place in the story and in the script', card(B.id).title.split('\n')[0], 'V ději 1. · ve scénáři 2. · návrat do minulosti (flashback)');
eq('a chronology: the clear button is there', bar.querySelector<HTMLElement>('.bb-chrono-clear')?.hidden, false);
key(host, 'ArrowLeft', { altKey: true });
await settle();
eq('← at the start: nothing, nothing saved', [order(), changes], [['B', 'A', 'N'], 1]);
key(host, 'ArrowUp', { altKey: true });
await settle();
eq('↑ on the timeline: still the lane (as in the script order)', [d().beats.find((x) => x.id === B.id)!.laneId, order()], ['lane1', ['B', 'A', 'N']]);

// ---------------------------------------------------------------- undo
key(host, 'z', { ctrlKey: true });
await settle();
eq('Ctrl+Z: the chronology as before (none)', [order(), d().canvas.chrono], [['A', 'B', 'N'], {}]);
key(host, 'y', { ctrlKey: true });
await settle();
eq('Ctrl+Y: again', order(), ['B', 'A', 'N']);
// D-134: by the layout's letter – Czech QWERTZ (Z at KeyY), Russian (the physical key); AltGr never.
key(host, 'ż', { ctrlKey: true, altKey: true, code: 'KeyZ' });
key(host, 'Ω', { ctrlKey: true, altKey: true, code: 'KeyZ' }); // Option + Z on a Mac types Ω (a Greek letter)
await settle();
eq('AltGr + Z (ż), Option + Z (Ω): nothing undone', order(), ['B', 'A', 'N']);
key(host, 'z', { ctrlKey: true, code: 'KeyY' });
await settle();
eq('Czech QWERTZ: Ctrl + the key labelled Z (KeyY) undoes', order(), ['A', 'B', 'N']);
key(host, 'н', { ctrlKey: true, code: 'KeyY' });
await settle();
eq('Russian: Ctrl + the key at Y redoes', order(), ['B', 'A', 'N']);

// ---------------------------------------------------------------- the inspector
const ins = () => host.querySelector<HTMLElement>('.bb-chrono-sec')!;
eq('inspector: the place, ↑ disabled at the start', [ins().querySelector('.bb-chrono-pos')!.textContent, ins().querySelector<HTMLButtonElement>('.bb-chrono-up')!.disabled], ['V ději: 1. z 3 · ↶ návrat do minulosti (flashback)', true]);
ins().querySelector<HTMLButtonElement>('.bb-chrono-down')!.click();
await settle();
eq('↓ Později: one place later, the focus stays on it, told', [order(), focused(), live()], [['A', 'B', 'N'], 'button.btn.small-btn.bb-chrono-down "\u2193\uFE0E Později"', 'V ději: 2. z 3']);
const label = ins().querySelector<HTMLInputElement>('.bb-chrono-label')!;
// #172, D-120: 40 characters as the user sees them (an emoji family is one), maxLength only a size cap.
eq('label: maxLength is only the size cap (40 × 10 units)', label.maxLength, 400);
label.focus();
label.value = '👨\u200D👩\u200D👧'.repeat(45);
label.dispatchEvent(new Event('input', { bubbles: true }));
eq('label: 45 family emoji typed – the field keeps 40 whole ones', label.value, '👨\u200D👩\u200D👧'.repeat(40));
await settle();
// Typed in the middle of a full label: what was typed is cut at the caret (as maxLength), the end stays.
label.value = 'a'.repeat(5) + 'XYZ' + 'b'.repeat(33); // 41 characters
label.setSelectionRange(8, 8);
label.dispatchEvent(new Event('input', { bubbles: true }));
eq('label: over the limit in the middle – the end kept, the caret after what fits', [label.value, label.selectionStart], ['aaaaaXY' + 'b'.repeat(33), 7]);
await settle();
// An IME composition is never cut in the middle; when it ends, the label is clipped.
label.value = 'あ'.repeat(42);
label.setSelectionRange(42, 42);
label.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
eq('label: during an IME composition nothing is cut', label.value.length, 42);
label.dispatchEvent(new Event('compositionend', { bubbles: true }));
eq('label: the composition ended – clipped to 40', label.value, 'あ'.repeat(40));
await settle();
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
(document.activeElement as HTMLElement | null)?.blur();
pe('pointerdown', 500, card(A.id).querySelector('.tl-beat-title')!);
pe('pointerup', 500, window);
await settle();
eq('a press on a card: the board takes the focus (its keys work after a mouse pick)', document.activeElement === host, true);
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
(document.activeElement as HTMLElement | null)?.blur();
list()!.querySelector<HTMLElement>(`.ab-card[data-id="${N.id}"]`)!.click();
await settle();
eq('acts: a click on a card selects it and gives the board the focus', [board['sel']?.id, document.activeElement === host], [N.id, true]);
key(host, 'ArrowUp', { altKey: true });
await settle();
eq('acts: ↑ moves in the story', order(), ['A', 'N', 'B']);
key(host, 'ArrowRight', { altKey: true });
await settle();
eq('acts: → does nothing here (the time is not shown)', [order(), d().beats.find((x) => x.id === N.id)!.start], [['A', 'N', 'B'], 20]);
board['laneFilter'] = 'lane2';
board['renderMain']();
await settle();
eq('acts: the lane filter hides cards, the numbers stay those of the whole story', [...list()!.querySelectorAll('.ab-chrono-no')].map((e) => e.textContent), ['2.']);
board['laneFilter'] = 'lane1';
board['select']({ kind: 'beat', id: A.id });
await settle();
key(host, 'ArrowDown', { altKey: true });
await settle();
eq('acts with a filter: ↓ goes past the next SHOWN card (B), not just the hidden N', order(), ['N', 'B', 'A']);
key(host, 'ArrowUp', { altKey: true });
await settle();
eq('acts with a filter: ↑ back before B', order(), ['N', 'A', 'B']);
// A drop in the list (multisort's onDrop): index 0 of the shown cards without B ([A]) -> right before A (after the hidden N).
board['dropChrono'](B.id, 0);
await settle();
eq('acts with a filter: a drop at the top of the shown cards goes right before the first shown one', order(), ['N', 'B', 'A']);
board['dropChrono'](B.id, 1);
await settle();
eq('acts with a filter: a drop at the end goes right after the last shown one', order(), ['N', 'A', 'B']);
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
key(host, 'ArrowLeft', { altKey: true });
await settle();
eq('locked: ← writes nothing, said', [JSON.stringify(d().canvas.chrono), changes, /zamčené/.test(notice()!)], [before, c1, true]);
eq('locked: the label field disabled, the reason in the inspector', [ins().querySelector<HTMLInputElement>('.bb-chrono-label')!.disabled, /zamčené/.test(ins().textContent!)], [true, true]);
const lf = ins().querySelector<HTMLInputElement>('.bb-chrono-label')!;
lf.value = 'přesto';
lf.dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('locked: an input event on the label (disabled field bypassed) writes nothing', [JSON.stringify(d().canvas.chrono), changes], [before, c1]);
ins().querySelector<HTMLButtonElement>('.bb-chrono-down')!.click();
await settle();
eq('locked: ↓ writes nothing', [JSON.stringify(d().canvas.chrono), changes], [before, c1]);
pe('pointerdown', 500, card(B.id).querySelector('.tl-beat-title')!);
pe('pointermove', 900, window);
pe('pointerup', 900, window);
await settle();
eq('locked: a drag writes nothing', [JSON.stringify(d().canvas.chrono), changes], [before, c1]);
board.setCanvasLock(null);
await settle();
// G4: the lock comes DURING the drag (other windows' marks are read late) – what it moved is taken back.
board['select']({ kind: 'beat', id: B.id });
await settle();
pe('pointerdown', 500, card(B.id).querySelector('.tl-beat-title')!);
pe('pointermove', 500 - 136 * 2, window);
const moved = JSON.stringify(d().canvas.chrono) !== before;
const atLock = JSON.stringify(d().canvas.chrono);
board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
pe('pointermove', 500 + 136 * 3, window);
const afterLockMove = JSON.stringify(d().canvas.chrono);
pe('pointerup', 500 + 136 * 3, window);
const redoNow = JSON.stringify(d().canvas.chrono);
await settle();
eq('locked during a drag: no further moves once locked', afterLockMove, atLock);
eq('locked during a drag: it had moved, now taken back, nothing went out', [moved, redoNow, changes], [true, before, c1]);
// A drag that wrote nothing (the card already at the end) takes back nothing else when locked.
board.setCanvasLock(null);
await settle();
pe('pointerdown', 500, card(B.id).querySelector('.tl-beat-title')!);
pe('pointermove', 900, window);
board.setCanvasLock({ text: 'x' });
pe('pointerup', 900, window);
await settle();
eq('locked during a drag that wrote nothing: the earlier steps untouched', JSON.stringify(d().canvas.chrono), before);
board.setCanvasLock(null);
board.setReadOnly(true);
await settle();
key(host, 'ArrowLeft', { altKey: true });
await settle();
eq('read-only: no ↑ ↓, the label disabled, keys write nothing', [!!ins().querySelector('.bb-chrono-up'), ins().querySelector<HTMLInputElement>('.bb-chrono-label')!.disabled, JSON.stringify(d().canvas.chrono), changes], [false, true, before, c1]);
eq('read-only: no clear button', !!bar.querySelector('.bb-chrono-clear'), false);
board.setReadOnly(false);
await settle();

// ---------------------------------------------------------------- back to the script order
await clickOrder(0);
eq('podle scénáře: the timeline with its playhead again', [pressed(), !!host.querySelector('.tl-chrono'), !!host.querySelector('.tl-ph')], [['true', 'false'], false, true]);

// ---------------------------------------------------------------- effect before cause: by the chronology
{
  const dd = d();
  addLink(dd, A.id, B.id, 'cause');
  dd.canvas.chrono = {};
  moveInChrono(dd, B.id, 0); // B happens before A, A causes B: the effect happens first
  board['setMode']('canvas');
  await settle();
  const link = host.querySelector('.cv-link');
  eq('canvas: the link warned, by the chronology', [link?.classList.contains('warn'), /v ději obráceně/.test(link?.querySelector('title')?.textContent ?? '')], [true, true]);
  dd.canvas.chrono = {};
  board['renderMain']();
  await settle();
  eq('canvas: no chronology -> the timeline decides (A before B: no warning)', host.querySelector('.cv-link')?.classList.contains('warn'), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
