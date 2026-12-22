// The Nástěnka keeps the focus of a key user across its redraw (#195): a plot line chip (Space / Enter),
// ◀ ▶ (the scene moves – the focus follows the scene, not its place), the synopsis with its caret, the
// legend's name field; a scene gone with the focus = no focus forced anywhere. The real Board in a DOM.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { Board } = await import('../src/board');
const { getScenes } = await import('../src/scenes');
const { DEFAULT_PLOTLINES } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
}

let blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a', synopsis: 'Čekání' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 's3', type: 'scene', text: 'INT. BYT - NOC' },
];
const lines = DEFAULT_PLOTLINES.map((p) => ({ ...p }));
const host = document.createElement('div');
document.body.append(host);
const noop = () => {};
const board = new Board(host, {
  open: noop,
  move: noop,
  synopsis: noop,
  color: noop,
  renamePlotLine: noop,
  addPlotLine: () => 'x',
  insert: noop,
  removePlotLine: noop,
  setPlotLineColor: noop,
  remove: noop,
});
const draw = () => board.render(getScenes(blocks), lines);
draw();
await settle();
const card = (id: string) => [...host.querySelectorAll<HTMLElement>('.card')].find((c) => getScenes(blocks)[Number(c.dataset.index)]?.id === id)!;
const active = () => {
  const a = document.activeElement as HTMLElement;
  const c = a.closest<HTMLElement>('.card');
  return [c ? getScenes(blocks)[Number(c.dataset.index)]?.id : null, a.className, a.dataset.plot ?? null];
};

// A chip of scene 2 pressed by a key: its line set, the board redrawn – the focus stays on that chip.
card('s2').querySelector<HTMLElement>('.chip[data-plot="b"]')!.focus();
blocks = blocks.map((b) => (b.id === 's2' ? { ...b, color: 'b' } : b));
draw();
eq('chip: the focus stays on the same chip of the same scene', active(), ['s2', 'chip', 'b']);
eq('chip: it says it is pressed now', (document.activeElement as HTMLElement).getAttribute('aria-pressed'), 'true');

// ◀ on scene 2: the scene moves before scene 1 – the focus follows the scene.
card('s2').querySelector<HTMLElement>('.left')!.focus();
blocks = [blocks[1], blocks[0], blocks[2]];
draw();
eq('◀: the focus stays on ◀ of the moved scene', active(), ['s2', 'left', null]);

// The synopsis with its caret.
const syn = card('s1').querySelector<HTMLTextAreaElement>('.synopsis')!;
syn.focus();
syn.setSelectionRange(2, 4);
draw();
const a = document.activeElement as HTMLTextAreaElement;
eq('synopsis: focus and caret kept', [active()[0], a.className, a.selectionStart, a.selectionEnd], ['s1', 'synopsis', 2, 4]);

// The legend's name field of a line.
host.querySelector<HTMLInputElement>('.board-legend input[data-plot="c"]')!.focus();
draw();
eq('legend: the line’s name field keeps the focus', [(document.activeElement as HTMLElement).tagName, (document.activeElement as HTMLElement).dataset.plot], ['INPUT', 'c']);

// The scene with the focus is gone (deleted elsewhere): the focus isn't forced onto another card.
card('s3').querySelector<HTMLElement>('.right')!.focus();
blocks = blocks.filter((b) => b.id !== 's3');
draw();
eq('scene gone: no other card gets the focus', !!document.activeElement?.closest('.card'), false);

// The focus outside the Nástěnka (a field of another panel): a redraw (a collaborator) never takes it.
const other = document.createElement('input');
other.dataset.plot = 'c';
document.body.append(other);
other.focus();
draw();
eq('focus outside the board: kept there', [document.activeElement === other, (document.activeElement as HTMLElement).closest('.board-legend') !== null], [true, false]);

// An omitted scene (#355, D-173): its card is marked; marking it re-renders the board.
{
  blocks = [...blocks, { id: 's9', type: 'scene', text: 'OMITTED' }];
  draw();
  await settle();
  eq('omitted scene: card class and tag', [card('s9').classList.contains('omitted'), card('s9').querySelector('.omit-tag')?.textContent], [true, 'vypuštěno · v odkladišti']);
  eq('…an ordinary card has neither', [card('s1').classList.contains('omitted'), !!card('s1').querySelector('.omit-tag')], [false, false]);
  // A transition under it: no preview, cast nor heading change – only the omitted mark (update must re-render).
  blocks = [...blocks, { id: 'x9', type: 'transition', text: 'STŘIH NA:' }];
  board.update(getScenes(blocks), lines);
  await settle();
  eq('…text written under it: an ordinary scene again', [card('s9').classList.contains('omitted'), !!card('s9').querySelector('.omit-tag')], [false, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
