// The script's plot line of a scene shown where the scene is (#195): a dot by the number of its strip in
// the Natáčení (with the words for a screen reader, in the tooltip, found by the search), and the line in
// the title of Rozpis scény. Nothing is written. A scene without a line, or with a deleted line, shows none.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { Stripboard } = await import('../src/stripboard');
const { SceneBreakdown } = await import('../src/breakdown');
const { newProject } = await import('../src/types');
const { getScenes, scenePlotLine } = await import('../src/scenes');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a' },
  { id: 'a1', type: 'action', text: 'Jana čeká.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 'a2', type: 'action', text: 'Petr odchází.' },
  { id: 's3', type: 'scene', text: 'INT. BYT - NOC', color: 'gone' },
];
const p = newProject(blocks);
const scenes = getScenes(p.blocks);
const before = JSON.stringify(p);

// ---- The helper.
eq('scenePlotLine: the line of the heading’s colour', scenePlotLine(scenes[0], p.plotLines)?.name, 'A-linka');
eq('scenePlotLine: no colour = no line', scenePlotLine(scenes[1], p.plotLines), undefined);
eq('scenePlotLine: a deleted line = no line', scenePlotLine(scenes[2], p.plotLines), undefined);

// ---- Natáčení: the strips in the bank (no day yet).
const root = document.createElement('div');
document.body.append(root);
const sb = new Stripboard(root, { project: () => p, scenes: () => scenes, change: () => {}, openScene: () => {}, readOnly: () => false, exportPdf: () => {} });
sb.setVisible(true);
await settle();
const strip = (id: string) => root.querySelector<HTMLElement>(`.strip[data-id="${id}"]`)!;
eq('strip: a stripe of the line’s colour', [strip('s1').classList.contains('has-line'), strip('s1').style.getPropertyValue('--line')], [true, p.plotLines[0].color]);
eq('strip: the number, then the line for screen readers', strip('s1').querySelector('.strip-num')?.textContent, '1, dějová linka A-linka');
eq('strip: the line in the tooltip', strip('s1').title.split('\n').slice(0, 2), ['INT. KAVÁRNA - DEN', 'Dějová linka: A-linka']);
eq('strip: the search finds the line', strip('s1').dataset.search?.includes('a-linka'), true);
eq('strip without a line: no stripe, no words, no line in the tooltip', [strip('s2').classList.contains('has-line'), strip('s2').querySelector('.strip-num')?.textContent, strip('s2').title.includes('Dějová linka')], [false, '2', false]);
eq('strip of a deleted line: no stripe', strip('s3').classList.contains('has-line'), false);
// A line without a name: the fallback words.
p.plotLines[0].name = '';
sb.refresh();
await settle();
eq('strip of an unnamed line: „Dějová linka“', strip('s1').title.split('\n')[1], 'Dějová linka: Dějová linka');
eq('the search: an unnamed line is found as „dějová linka“', strip('s1').dataset.search?.includes('dějová linka'), true);
p.plotLines[0].name = 'A-linka';

// ---- Rozpis scény: the line in the title of the scene at the caret.
const panel = document.createElement('div');
document.body.append(panel);
let at = 0;
const bd = new SceneBreakdown(panel, {
  project: () => p,
  scenes: () => scenes,
  currentScene: () => at,
  step: () => false, say: () => {}, modeActive: () => false, toggleMode: () => {}, tag: () => {}, exportSheet: () => {}, prompt: async () => null,
  openInBible: () => {},
  showPanel: () => {},
  readOnly: () => false,
});
bd.open(true);
await settle();
const line = () => panel.querySelector<HTMLElement>('.bd-title .bd-line');
eq('breakdown: the scene’s line in its title', [line()?.textContent, line()?.style.getPropertyValue('--c')], ['A-linka', p.plotLines[0].color]);
eq('breakdown: the words for screen readers', line()?.getAttribute('aria-label'), 'Dějová linka scény: A-linka');
// A collaborator renames the line / changes the scene's line: the title follows (refresh without force).
p.plotLines[0].name = 'Hlavní';
bd.refresh();
await settle();
eq('breakdown: a renamed line follows', line()?.textContent, 'Hlavní');
p.plotLines[0].name = 'A-linka';
p.blocks[0].color = 'b';
scenes.splice(0, scenes.length, ...getScenes(p.blocks));
bd.refresh();
await settle();
eq('breakdown: another line of the scene follows', line()?.textContent, 'B-linka');
p.blocks[0].color = 'a';
scenes.splice(0, scenes.length, ...getScenes(p.blocks));
at = 1;
bd.refresh(true);
await settle();
eq('breakdown: a scene without a line shows none', line(), null);

eq('nothing written to the project', JSON.stringify(p), before);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
