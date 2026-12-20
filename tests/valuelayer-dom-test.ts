// The story value layer on the Beat Board timeline in a DOM (#258, D-143): „Vrstva: hodnota příběhu“ in the
// bar, a mark per card with a value (shape + sign) at the height of the running sum, the step line, what a
// screen reader hears, the tooltip, the playhead readout, a change by H (and undo) redrawn, the device
// preference kept. The real BeatBoard with fake events.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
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
const { setValue } = await import('../src/beattags');
const { getSetting } = await import('../src/settings');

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
const A = newBeat(data, 'lane1', 10, { title: 'A', length: 5 });
const B = newBeat(data, 'lane1', 40, { title: 'B', length: 5 });
const C = newBeat(data, 'lane2', 70, { title: 'C', length: 5 });
setValue(data, A.id, '+');
setValue(data, B.id, '+-');
board.load(data);
board.setVisible(true);
await settle();

const layer = () => bar.querySelector<HTMLSelectElement>('.bb-layer')!;
const row = () => host.querySelector<HTMLElement>('.tl-value');
const marks = () => [...host.querySelectorAll<HTMLElement>('.tl-value-mark')].map((m) => [m.dataset.beat, m.dataset.v, m.textContent]);
const tops = () => [...host.querySelectorAll<HTMLElement>('.tl-value-mark')].map((m) => parseFloat(m.style.top));
const aria = () => row()?.querySelector('.tl-track')!.getAttribute('aria-label');
const key = (el: Element, k: string, extra: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));

eq('select: the option is offered, nothing on by default', [[...layer().options].map((o) => o.value).includes('value'), row()], [true, null]);
layer().value = 'value';
layer().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('on: kept as the device preference', getSetting('timelineLayer'), 'value');
eq('on: a row with a mark per card with a value (shape + sign in data)', marks(), [[A.id, '+', '▲'], [B.id, '+-', '◆']]);
eq('on: the head and its legend', [row()!.querySelector('.tl-heat-what')!.textContent, row()!.querySelector('.tl-heat-legend')!.textContent], ['Hodnota příběhu', '▲ + ▼ − ◆ ±, čára = součet']);
eq('screen reader: counts, the end, highest and lowest', aria(), 'Hodnota příběhu: kladná 1, záporná 0, smíšená 1; průběh končí na +1; nejvýš +1 v 10 min („A“), nejníž +1 v 10 min („A“).');
eq('tooltip of a mark', host.querySelector<HTMLElement>('.tl-value-mark')!.title, '10 min · A: hodnota + (kladná) · průběh +1');
eq('line: steps to every mark, along the whole timeline', host.querySelector('.tl-value-line')!.getAttribute('d')!.split(' ').filter((p) => p.startsWith('H')).length, 3);
eq('marks: ± keeps the height of the sum', tops()[0], tops()[1]);
eq('marks: placed at the card start', host.querySelector<HTMLElement>('.tl-value-mark')!.style.left, host.querySelector<HTMLElement>(`.tl-beat[data-beat="${A.id}"]`)!.style.left);

// H on C (no value → +, then −): redrawn, a mark lower than A's; Ctrl+Z back.
const cEl = host.querySelector<HTMLElement>(`.tl-beat[data-beat="${C.id}"]`)!;
board['select']({ kind: 'beat', id: C.id });
await settle();
key(host.querySelector<HTMLElement>(`.tl-beat[data-beat="${C.id}"]`) ?? cEl, 'h');
await settle();
key(host.querySelector<HTMLElement>(`.tl-beat[data-beat="${C.id}"]`)!, 'h');
await settle();
eq('H twice on C: − mark at the end, lower than the start', [marks().map((m) => m[2]), tops()[2] > tops()[0]], [['▲', '◆', '▼'], true]);
eq('H: the summary follows', aria(), 'Hodnota příběhu: kladná 1, záporná 1, smíšená 1; průběh končí na 0; nejvýš +1 v 10 min („A“), nejníž 0 v 70 min („C“).');
board['undo']();
await settle();
eq('undo: back to + on C', marks().map((m) => m[2]), ['▲', '◆', '▲']);

// The playhead readout says the sum at its place.
board['playhead'] = 45;
board['updatePlayhead']();
eq('playhead readout: the value layer in words', /Hodnota příběhu: B ±; průběh \+1$/.test(host.querySelector('.tl-ph-text')!.textContent!), true);

// No values: the row stays with a sentence where to add them.
const empty = emptyBoard();
newBeat(empty, 'lane1', 0, { title: 'X', length: 5 });
board.load(empty);
await settle();
eq('no values: no mark, said where to add one', [marks().length, aria()], [0, 'Hodnota příběhu: žádná kartička zatím nemá hodnotu (dáte ji v inspektoru kartičky nebo klávesou H).']);

// Back to none: the row is gone.
layer().value = 'none';
layer().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('none: no row', row(), null);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
