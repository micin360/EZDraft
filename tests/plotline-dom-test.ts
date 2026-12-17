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
const dot = strip('s1').querySelector<HTMLElement>('.strip-num .strip-line');
eq('strip: a dot of the line by the number', [dot?.style.getPropertyValue('--c'), dot?.getAttribute('aria-label')], [p.plotLines[0].color, 'Dějová linka A-linka']);
eq('strip: the number stays the number', strip('s1').querySelector('.strip-num')?.textContent, '1');
eq('strip: the line in the tooltip', strip('s1').title.split('\n').slice(0, 2), ['INT. KAVÁRNA - DEN', 'Dějová linka: A-linka']);
eq('strip: the search finds the line', strip('s1').dataset.search?.includes('a-linka'), true);
eq('strip without a line: no dot, no line in the tooltip', [!!strip('s2').querySelector('.strip-line'), strip('s2').title.includes('Dějová linka')], [false, false]);
eq('strip of a deleted line: no dot', !!strip('s3').querySelector('.strip-line'), false);

// ---- Rozpis scény: the line in the title of the scene at the caret.
const panel = document.createElement('div');
document.body.append(panel);
let at = 0;
const bd = new SceneBreakdown(panel, {
  project: () => p,
  scenes: () => scenes,
  currentScene: () => at,
  change: () => {},
  openInBible: () => {},
  showPanel: () => {},
  readOnly: () => false,
});
bd.open(true);
await settle();
const line = () => panel.querySelector<HTMLElement>('.bd-title .bd-line');
eq('breakdown: the scene’s line in its title', [line()?.textContent, line()?.style.getPropertyValue('--c')], ['A-linka', p.plotLines[0].color]);
at = 1;
bd.refresh(true);
await settle();
eq('breakdown: a scene without a line shows none', line(), null);

eq('nothing written to the project', JSON.stringify(p), before);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
