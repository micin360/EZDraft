// The Natáčení's search and the scene breakdown (#525, D-171 „pruh Natáčení vypíše položky scény po kategoriích
// (hledání je najde)“): the strip's tooltip lists the scene's items by category and the search finds the strip
// by an item. The search is the bank's („Hledat v bance scén“, since the first version): it narrows the scenes
// left to plan; the days are the plan itself and keep all their strips (a scene in a day has its items in its
// tooltip and in the day's PDF). Nothing is written.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { Stripboard } = await import('../src/stripboard');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { link, newEntity } = await import('../src/bible');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 'a2', type: 'action', text: 'Petr nese kávu.' },
  { id: 's3', type: 'scene', text: 'INT. BYT - NOC' },
  { id: 'a3', type: 'action', text: 'Ticho.' },
  { id: 's4', type: 'scene', text: 'EXT. LES - DEN' },
  { id: 'a4', type: 'action', text: 'Vítr.' },
];
const p = newProject(blocks);
const scenes = getScenes(p.blocks);
// „Kávu“ – a prop of the breakdown in scenes 1 (in the bank) and 2 (in a shooting day).
const coffee = newEntity('prop', 'Kávu');
p.bible.entities.push(coffee);
link(p.bible, 's1', coffee.id);
link(p.bible, 's2', coffee.id);
p.schedule.days.push({ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's2' }, { id: 'i2', sceneId: 's4' }] } as (typeof p.schedule.days)[number]);
const before = JSON.stringify(p);

const root = document.createElement('div');
document.body.append(root);
const sb = new Stripboard(root, { project: () => p, scenes: () => scenes, change: () => {}, openScene: () => {}, readOnly: () => false, exportPdf: () => {} });
sb.setVisible(true);
await settle();
const strip = (id: string) => root.querySelector<HTMLElement>(`.strip[data-scene="${id}"]`)!;
const inBank = (id: string) => !!strip(id).closest('.sched-bank-list');

eq('the scene in the bank and the scene in the day', [inBank('s1'), inBank('s2'), inBank('s3'), inBank('s4')], [true, false, true, false]);
eq('the tooltip lists the items by category – in the bank and in the day', [strip('s1').title.includes('Rekvizity: Kávu'), strip('s2').title.includes('Rekvizity: Kávu')], [true, true]);

const search = root.querySelector<HTMLInputElement>('.sched-search')!;
eq('the search is the bank\'s', search.getAttribute('aria-label'), 'Hledat v bance scén');
search.value = 'kávu';
search.dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('„kávu“: the bank\'s strip with the item stays, the other is hidden', [strip('s1').hidden, strip('s3').hidden], [false, true]);
eq('„kávu“: the day keeps all its strips, also one without the item (the plan is never narrowed)', [strip('s2').hidden, strip('s4').hidden], [false, false]);
search.value = 'KÁVU';
search.dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('the search ignores the case', [strip('s1').hidden, strip('s3').hidden], [false, true]);
search.value = '';
search.dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('an empty search shows the whole bank', [strip('s1').hidden, strip('s3').hidden], [false, false]);

eq('nothing written to the project', JSON.stringify(p), before);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
