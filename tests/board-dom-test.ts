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

// Drawn only when something on it differs (#773) – or may: a card dragged, a name typed that the app refused, another
// width of the paper. A real drag by the handle (the places are made up: 100 px a card).
{
  const PointerEv = (window as unknown as { PointerEvent?: typeof MouseEvent }).PointerEvent ?? MouseEvent;
  // (The cards glide aside: nothing to see here.)
  Element.prototype.animate = (() => ({})) as never;
  Element.prototype.getAnimations = (() => []) as never;
  const h = document.body.appendChild(document.createElement('div'));
  let ro = false;
  let list = getScenes([1, 2, 3, 4].map((i) => ({ id: `k${i}`, type: 'scene', text: `INT. MÍSTO ${i} - DEN` }) as Block));
  const moves: string[] = [];
  const b = new Board(h, {
    open: noop, synopsis: noop, color: noop, renamePlotLine: noop, addPlotLine: () => 'x', insert: noop, removePlotLine: noop, setPlotLineColor: noop, remove: noop,
    readOnly: () => ro,
    move: (id: string, to: string, after: boolean) => void moves.push(`${id} ${after ? 'za' : 'před'} ${to}`),
  });
  const grid = h.querySelector<HTMLElement>('.board-grid')!;
  const cards = () => [...h.querySelectorAll<HTMLElement>('.card')];
  const shown = () => cards().map((c) => c.querySelector('.card-title')!.textContent!.slice(5, 12)).join(' ');
  const rect = (x: number) => ({ left: x, right: x + 90, top: 0, bottom: 90, width: 90, height: 90, x, y: 0 }) as DOMRect;
  const place = (e: Element) => Math.max(0, [...grid.children].filter((x) => x.matches('.sort-placeholder, .card:not(.drag-floating)')).indexOf(e)) * 100;
  const HP = HTMLElement.prototype;
  Object.defineProperty(HP, 'offsetLeft', { configurable: true, get(this: HTMLElement) { return place(this); } });
  for (const k of ['offsetWidth', 'offsetHeight']) Object.defineProperty(HP, k, { configurable: true, get: () => 90 });
  HP.getBoundingClientRect = function (this: HTMLElement) {
    return rect(place(this));
  };
  const update = () => b.update(list, lines);
  update();
  const first = cards()[0];
  update();
  eq('nothing changed: the same cards stay', cards()[0] === first, true);
  const send = (t: EventTarget, type: string, x: number) => t.dispatchEvent(new PointerEv(type, { bubbles: true, cancelable: true, clientX: x, clientY: 45, button: 0 }));
  /** All in the grid: the cards, their „+“ slots and the row breaks. */
  const all = () => [...grid.children].map((e) => `${e.className}${(e as HTMLElement).dataset.index ?? ''}`).join('|');
  const drag = async (i: number, to: number, esc = false) => {
    send(cards()[i].querySelector('.drag-handle')!, 'pointerdown', i * 100 + 45);
    send(window, 'pointermove', i * 100 + 55);
    send(window, 'pointermove', to);
    const during = cards()[1];
    b.update(list, lines);
    const kept = cards()[1] === during;
    if (esc) window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    send(window, 'pointerup', to);
    await new Promise((r) => setTimeout(r, 400));
    return kept;
  };
  const order = shown();
  const grown = all();
  const kept = await drag(0, 260);
  eq('a move the app refused: the card is back at once, during the drag nothing is drawn', [moves.length, kept, shown(), all() === grown], [1, true, order, true]);
  await drag(1, 260, true);
  eq('Esc while dragging: the card and the „+“ slots as they were', [moves.length, shown(), all() === grown], [1, order, true]);
  // A colleague's change during the drag waits for its end.
  const newer = list.map((s, i) => (i === 3 ? { ...s, heading: 'INT. MÍSTO 9 - DEN' } : s));
  const mine = list;
  list = newer;
  const waited = await drag(0, 260);
  eq('… a change that came meanwhile: only then', [waited, shown().endsWith('MÍSTO 9')], [true, true]);
  list = mine;
  update();
  // What says the same stays in the page (D-257), the scene of the caret marked or not.
  b.follow('k3');
  const old = cards();
  const start = list;
  const [s1, s2, ...rest] = start;
  list = [{ ...s2, index: 0, label: '1' }, { ...s1, index: 1, label: '2' }, ...rest];
  update();
  eq('two scenes swapped: only their cards are new', [shown(), cards().map((c) => old.includes(c)), cards()[2].getAttribute('aria-current')], [order.replace('MÍSTO 1 MÍSTO 2', 'MÍSTO 2 MÍSTO 1'), [false, false, true, true], 'true']);
  cards()[2].querySelector<HTMLElement>('.right')!.click();
  eq('… a button of a card that stayed: its scene', moves[moves.length - 1], 'k3 za k4');
  list = start;
  update();
  eq('… and back', [shown(), all() === grown.replace('|card2', '|card card-current2'), cards().map((c) => old.includes(c))], [order, true, [false, false, true, true]]);
  list = start.slice(1).map((s, i) => ({ ...s, index: i, label: String(i + 1) }));
  b.follow(undefined);
  update();
  eq('the first one deleted: the others say their new numbers', [...h.querySelectorAll('.card .num')].map((n) => n.textContent), ['1', '2', '3']);
  list = start;
  update();
  // The card pressed is drawn anew before the drag begins: none begins, the next one does.
  const said1 = moves.length;
  send(cards()[0].querySelector('.drag-handle')!, 'pointerdown', 45);
  list = start.map((s, i) => (i === 0 ? { ...s, synopsis: 'Jiná' } : s));
  update();
  // (Begun anyway, it would fail at the very start: the place of a card that is gone.)
  let begun = false;
  const insert = grid.insertBefore;
  grid.insertBefore = function (this: Node, n: Node, at: Node | null) {
    begun ||= (n as Element).className === 'sort-placeholder';
    return insert.call(this, n, at);
  } as never;
  send(window, 'pointermove', 260);
  grid.insertBefore = insert;
  send(window, 'pointerup', 260);
  await new Promise((r) => setTimeout(r, 400));
  const none = moves.length === said1;
  list = start;
  update();
  await drag(0, 260);
  eq('the card pressed drawn anew: no drag of it, the next one works', [begun, none, moves.length - said1], [false, true, 1]);
  // A card shown from elsewhere has the focus itself; the „+“ of a row's start isn't the one of the row's end.
  const third = cards()[2];
  third.tabIndex = -1;
  third.focus();
  list = start.map((s, i) => (i === 0 ? { ...s, synopsis: 'Jiná' } : s));
  update();
  eq('a card with the focus itself: the focus stays on it', (document.activeElement as HTMLElement).dataset.scene, 'k3');
  (document.activeElement as HTMLElement).blur();
  const row = h.querySelector<HTMLElement>('.card-ins-row:not(:first-child) .card-add') ?? h.querySelector<HTMLElement>('.card-ins-row .card-add')!;
  row.focus();
  list = start;
  update();
  eq('… a „+“ that stayed too', document.activeElement === row, true);
  row.blur();
  // The name of a line typed: in all that says it, and nothing is drawn again.
  const name = () => h.querySelector<HTMLInputElement>('.board-legend input')!;
  const said = (sel: string) => h.querySelector(`${sel}[data-plot="${lines[0].id}"]`)!.getAttribute('aria-label');
  const was = lines[0].name;
  const typedIn = name();
  name().value = lines[0].name = 'Áčko';
  name().dispatchEvent(new Event('input', { bubbles: true }));
  update();
  eq('a line renamed: its chips and buttons say it at once', [said('.chip'), h.querySelector<HTMLElement>(`.chip[data-plot="${lines[0].id}"]`)!.title, said('.swatch'), said('.legend-del'), name() === typedIn], ['Áčko', 'Áčko', 'Barva linky Áčko', 'Smazat linku Áčko', true]);
  name().value = lines[0].name = was;
  name().dispatchEvent(new Event('input', { bubbles: true }));
  // A name the app doesn't take (read-only).
  ro = true;
  name().value = 'X';
  name().dispatchEvent(new Event('input', { bubbles: true }));
  update();
  eq('a line’s name refused: the project’s one with the next update', [name().value, said('.chip')], [was, was]);
  // Another paper: another number of cards in a row.
  Object.defineProperty(grid, 'clientWidth', { configurable: true, get: () => 2000 });
  const rows = () => h.querySelectorAll('.card-break').length;
  document.body.style.setProperty('--page-w', '300px');
  update();
  const narrow = rows();
  document.body.style.setProperty('--page-w', '900px');
  update();
  eq('a wider paper: more cards in a row', [narrow > 0, rows() < narrow], [true, true]);
  list = [];
  update();
  h.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
