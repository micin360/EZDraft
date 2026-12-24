// The panel of scenes (#195): its scene menu sets the scene's plot line where the Nástěnka isn't shown
// (Editor, Beat Board) – the lines with ✓ at the scene's one, „Bez linky“; a line that is gone counts as
// none; choosing the current one writes nothing. The real Sidebar in a DOM, events recorded.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// happy-dom has no `Option` constructor (the browser's `new Option(text, value, defaultSelected, selected)`).
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { Sidebar } = await import('../src/sidebar');
const { getScenes } = await import('../src/scenes');
const { DEFAULT_PLOTLINES } = await import('../src/types');
const { closeContextMenu } = await import('../src/contextmenu');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 's3', type: 'scene', text: 'INT. BYT - NOC', color: 'gone' },
];
const scenes = getScenes(blocks);
const lines = DEFAULT_PLOTLINES.map((p) => ({ ...p }));
const host = document.createElement('div');
document.body.append(host);
const calls: [string, string | undefined][] = [];
const sb = new Sidebar(host, {
  select: () => {},
  move: () => {},
  remove: () => {},
  insert: () => {},
  plotLine: (id, line) => calls.push([id, line]),
});
sb.update(scenes, lines, 0);
await settle();

const open = (id: string) => {
  closeContextMenu();
  const li = [...host.querySelectorAll<HTMLElement>('.scene-item')].find((x) => scenes[Number(x.dataset.index)]?.id === id)!;
  li.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
};
const items = () => [...document.querySelectorAll('.ctx-menu .ctx-item')].map((x) => x.textContent);
const sub = () => {
  const it = [...document.querySelectorAll<HTMLElement>('.ctx-menu .ctx-item')].find((x) => x.textContent?.startsWith('Dějová linka'))!;
  it.click();
  const menus = document.querySelectorAll('.ctx-menu');
  return [...menus[menus.length - 1].querySelectorAll<HTMLElement>('.ctx-item')];
};

open('s1');
// The menu is shared (other features add entries – D-138): these entries, in this order, delete last.
const menuWant = ['Přejít na scénu', 'Ukázat v▸', 'Dějová linka▸', 'Smazat scénu'];
const menuNow = items();
eq('scene menu: „Dějová linka ▸“ after „Ukázat v ▸“, before delete', [menuNow.filter((x) => menuWant.includes(x)), menuNow[menuNow.length - 1]], [menuWant, 'Smazat scénu']);
let s = sub();
eq('the lines, ✓ at the scene’s, then „Bez linky“', s.map((x) => x.textContent), ['✓ A-linka', 'B-linka', 'C-linka', 'D-linka', 'Motiv', 'Flashback', 'Bez linky']);
s[1].click();
eq('choosing a line sets it', calls, [['s1', 'b']]);
open('s1');
sub()[0].click();
eq('choosing the current line writes nothing', calls.length, 1);
open('s1');
sub().at(-1)!.click();
eq('„Bez linky“ clears the line', calls[1], ['s1', null]);

open('s2');
s = sub();
eq('a scene without a line: ✓ at „Bez linky“', s.map((x) => x.textContent).at(-1), '✓ Bez linky');
s.at(-1)!.click();
eq('„Bez linky“ on a scene without one writes nothing', calls.length, 2);
open('s3');
eq('a deleted line counts as none', sub().map((x) => x.textContent).at(-1), '✓ Bez linky');

// Without the event (or without lines) the menu is as before.
closeContextMenu();
const host2 = document.createElement('div');
document.body.append(host2);
const sb2 = new Sidebar(host2, { select: () => {}, move: () => {}, remove: () => {}, insert: () => {}, plotLine: () => {} });
sb2.update(scenes, [], 0);
host2.querySelector<HTMLElement>('.scene-item')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
eq('no plot lines: no submenu', items(), ['Přejít na scénu', 'Ukázat v▸', 'Smazat scénu']);
closeContextMenu();

// A viewer's project (#575): the changes are offered as unavailable.
{
  const h3 = document.createElement('div');
  document.body.append(h3);
  const s3 = new Sidebar(h3, { select: () => {}, move: () => {}, remove: () => {}, insert: () => {}, plotLine: () => {}, readOnly: () => true });
  s3.update(scenes, lines, 0);
  h3.querySelector<HTMLElement>('.scene-item')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  const off = [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu .ctx-item')].filter((x) => x.disabled || x.getAttribute('aria-disabled') === 'true').map((x) => x.textContent!.replace('▸', ''));
  eq('read-only: the scene can\'t be deleted nor given a line', off, ['Dějová linka', 'Smazat scénu']);
  closeContextMenu();
  h3.remove();
}

// An omitted scene (#355, D-173): marked in the list, the others not.
{
  const om = getScenes([...blocks, { id: 's4', type: 'scene', text: 'OMITTED' }]);
  sb.update(om, lines, 0);
  await settle();
  const li = (id: string) => [...host.querySelectorAll<HTMLElement>('.scene-item')].find((x) => om[Number(x.dataset.index)]?.id === id)!;
  eq('omitted scene: class and tag „vypuštěno“', [li('s4').classList.contains('omitted'), li('s4').querySelector('.omit-tag')?.textContent], [true, 'vypuštěno · v odkladišti']);
  eq('…an ordinary scene has neither', [li('s1').classList.contains('omitted'), !!li('s1').querySelector('.omit-tag')], [false, false]);
  sb.update(scenes, lines, 0);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
