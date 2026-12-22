// The breakdown sheet (#349, D-171): one sheet per scene (heading, synopsis, shooting days, items by
// category in the categories' order), CSV for Excel, the print documents.
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { breakdownCsv, breakdownDocs, breakdownSheets } = await import('../src/breakdownreport');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { link, newEntity } = await import('../src/bible');
const { addMark } = await import('../src/breakdowntags');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p = newProject([
  { id: 's1', type: 'scene', text: 'INT. GARÁŽ - NOC' },
  { id: 'a1', type: 'action', text: 'Petr nastartuje auto.' },
  { id: 'c1', type: 'character', text: 'PETR' },
  { id: 'd1', type: 'dialogue', text: 'Jedeme.' },
  { id: 's2', type: 'scene', text: 'EXT. LES - DEN' },
  { id: 'a2', type: 'action', text: 'Ticho.' },
]);
const scenes = getScenes(p.blocks);
const petr = newEntity('character', 'Petr', { aliases: ['PETR'] });
const auto = newEntity('prop', 'Auto', { bd: 'vehicles' });
const kabat = newEntity('prop', 'Kabát; "dlouhý"', { bd: 'wardrobe' });
p.bible.entities.push(petr, auto, kabat);
addMark(p.bible, { blockId: 'a1', start: 16, end: 20, quote: 'auto' }, auto.id);
link(p.bible, 's1', kabat.id);
p.schedule.days.push({ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [] }, { id: 'd2', date: '', title: '', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's1' }] } as (typeof p.schedule.days)[number]);

const all = breakdownSheets(p, scenes);
eq('a sheet per scene, in order', all.map((s) => [s.label, s.heading]), [['1', 'INT. GARÁŽ - NOC'], ['2', 'EXT. LES - DEN']]);
eq('items by category in the categories’ order; the shooting day', [all[0].cats.map((c) => [c.label, c.names]), all[0].days], [[['Postavy', ['Petr']], ['Kostýmy', ['Kabát; "dlouhý"']], ['Vozidla', ['Auto']]], [2]]);
eq('an empty scene has an empty sheet', [all[1].cats, all[1].days], [[], []]);
eq('one scene only', breakdownSheets(p, scenes, 's2').map((s) => s.sceneId), ['s2']);
const csv = breakdownCsv(all).split(/\r?\n/).filter(Boolean);
eq('CSV: a header and a row per item (an empty scene has one row)', csv.length, 1 + 3 + 1);
eq('CSV: a name with ; and quotes is quoted', csv.some((l) => l.includes('"Kabát; ""dlouhý"""')), true);
const docs = breakdownDocs('Film', all);
await settle();
eq('print: one document, a table per scene with its day', [docs.length, docs[0].blocks.length, (docs[0].blocks[0] as { title: string }).title], [1, 2, 'Scéna 1 – INT. GARÁŽ - NOC · natáčecí den 2']);
eq('print: an empty scene says so', ((docs[0].blocks[1] as { rows: HTMLTableRowElement[] }).rows[0].textContent ?? '').includes('Nic rozepsáno'), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
