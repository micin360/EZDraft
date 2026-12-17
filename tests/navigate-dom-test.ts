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

await settle();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
