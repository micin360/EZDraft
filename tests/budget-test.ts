import * as Y from 'yjs';
import { budgetCsv, budgetLines, entityDays, newItem, parseAmount, shootingDayCount, summarize, formatMoney } from '../src/budget';
import { addDay, moveStrip, removeDay } from '../src/schedule';
import { newEntity, link } from '../src/bible';
import { getScenes } from '../src/scenes';
import { newProject, normalizeProject, Block, Project } from '../src/types';
import { SyncEngine, stableStringify } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

const p = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Ahoj.'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('c2', 'character', 'JANA (V.O.)'),
  B('d2', 'dialogue', 'Kde jsi?'),
  B('s3', 'scene', 'INT. KAVÁRNA - VEČER'),
  B('c3', 'character', 'PETR'),
  B('d3', 'dialogue', 'Zase já.'),
]);
p.meta.title = 'Ruiny';
const scenes = getScenes(p.blocks);
const petr = newEntity('character', 'Petr Novák', { aliases: ['PETR'], dayRate: 12000 });
const jana = newEntity('character', 'Jana', { aliases: ['JANA'], dayRate: 9000 });
const kav = newEntity('location', 'Kavárna', { aliases: ['KAVÁRNA'], dayRate: 5000 });
const noRate = newEntity('character', 'Karel', { aliases: ['KAREL'] });
p.bible.entities.push(petr, jana, kav, noRate);
const d1 = addDay(p.schedule, '2026-11-23');
const d2 = addDay(p.schedule);
const d3 = addDay(p.schedule);
moveStrip(p.schedule, 's1', d1.id, 0);
moveStrip(p.schedule, 's2', d2.id, 0);
moveStrip(p.schedule, 's3', d3.id, 0);

eq('parse amount', ['12 500', '12\u00a0500,50', '1 250 Kč', '', 'abc', '3.5'].map(parseAmount), [12500, 12500.5, 1250, 0, null, 3.5]);
eq('money format', formatMoney(1234567, 'CZK').replace(/\u00a0/g, ' '), '1 234 567 Kč');

// Days per entity (cues, headings, Breakdown links)
eq('Petr in days 1 and 3', entityDays(petr, p, scenes), [1, 3]);
eq('Kavárna in days 1 and 3', entityDays(kav, p, scenes), [1, 3]);
eq('Jana in day 2', entityDays(jana, p, scenes), [2]);
link(p.bible, 's2', petr.id); // assigned in the Scene Breakdown without a cue
eq('Breakdown link counts', entityDays(petr, p, scenes), [1, 2, 3]);
p.bible.links = [];

// Lines
p.budget.items.push(newItem('crew', { description: 'Kameraman', unit: 'day', rate: 8000, perShootDay: true }));
p.budget.items.push(newItem('atl', { description: 'Scénář', unit: 'flat', quantity: 1, rate: 150000 }));
p.budget.items.push(newItem('equipment', { description: 'Dron', unit: 'day', quantity: 2, rate: 3500 }));
let lines = budgetLines(p, scenes);
eq(
  'lines in category order, auto first',
  lines.map((l) => `${l.category}:${l.description}:${l.quantity}×${l.rate}=${l.total}`),
  ['atl:Scénář:1×150000=150000', 'cast:Petr Novák:2×12000=24000', 'cast:Jana:1×9000=9000', 'crew:Kameraman:3×8000=24000', 'locations:Kavárna:2×5000=10000', 'equipment:Dron:2×3500=7000'],
);
eq('no rate -> no line', lines.some((l) => l.description === 'Karel'), false);
let sum = summarize(lines, shootingDayCount(p));
eq('summary', [sum.total, sum.shootingDays, sum.perDay, sum.byCategory], [
  224000,
  3,
  74666.67,
  { atl: 150000, cast: 33000, crew: 24000, wardrobe: 0, locations: 10000, equipment: 7000, post: 0 },
]);

// Dynamic: schedule changes -> budget changes
moveStrip(p.schedule, d3.items[0].id, d1.id, 1); // s3 to day 1 -> Petr and Kavárna now only day 1
removeDay(p.schedule, d3.id);
lines = budgetLines(p, scenes);
sum = summarize(lines, shootingDayCount(p));
eq('after moving s3 and deleting day 3', lines.map((l) => `${l.description}:${l.quantity}`), ['Scénář:1', 'Petr Novák:1', 'Jana:1', 'Kameraman:2', 'Kavárna:1', 'Dron:2']);
eq('total recalculated', [sum.total, sum.perDay], [150000 + 12000 + 9000 + 16000 + 5000 + 7000, 99500]);
eq('no days -> perDay 0', summarize(lines, 0).perDay, 0);

// CSV
const csv = budgetCsv(lines, sum, 'CZK', 'Ruiny');
eq('csv BOM + separator', [csv.charCodeAt(0), csv.split('\r\n')[3]], [0xfeff, 'Kategorie;Položka;Jednotka;Množství;Sazba;Celkem;Zdroj;Poznámka']);
eq('csv auto row', csv.split('\r\n').find((r) => r.includes('Petr Novák')), 'Herci (Cast);Petr Novák;den;1;12000;12000;Bible – denní sazba × dny (1);');
eq('csv per-day avg uses decimal comma', csv.split('\r\n').find((r) => r.includes('Průměr')), ';Průměr na natáčecí den;;2;;99500;;');
const q = budgetCsv([{ ...lines[0], description: 'Práva; "Kniha"' }], sum, 'CZK', 'X');
eq('csv quoting', q.split('\r\n').find((r) => r.includes('Kniha')), 'Above-the-line;"Práva; ""Kniha""";paušál;1;150000;150000;ručně;');
// D-124: a text a spreadsheet would run as a formula stays text; amounts stay numbers.
const f = budgetCsv([{ ...lines[0], description: '=HYPERLINK("http://x";"klik")', note: '@SUM(A1)' }], sum, 'CZK', '+Film');
eq('csv: formulas never run (description, note, title)', [f.split('\r\n').find((r) => r.includes('HYPERLINK')), f.split('\r\n')[0]], [`Above-the-line;"'=HYPERLINK(""http://x"";""klik"")";paušál;1;150000;150000;ručně;'@SUM(A1)`, '\uFEFFRozpočet: +Film']);

// Normalize
{
  const old = clone(p) as Partial<Project>;
  delete old.budget;
  eq('old file gets empty budget', normalizeProject(old).budget, { currency: 'CZK', items: [] });
  const bad = clone(p) as unknown as { budget: unknown; bible: { entities: { dayRate?: unknown }[] } };
  bad.budget = { currency: 'XXX', items: [{ id: 'x', category: 'nope', unit: 'parsec', quantity: -3, rate: 'abc', perShootDay: 1 }] };
  bad.bible.entities[0].dayRate = -5;
  const n = normalizeProject(bad);
  eq('normalized budget', n.budget, { currency: 'CZK', items: [{ id: 'x', category: 'atl', description: '', unit: 'flat', quantity: 0, rate: 0, note: '', perShootDay: true }] });
  eq('negative day rate dropped', 'dayRate' in n.bible.entities[0], false);
  // Costumes and make-up have their own group (owner after G4 of #349): a manual line in it is kept.
  const w = clone(p);
  w.budget.items = [newItem('wardrobe', { description: 'Paruky', rate: 1500 })];
  const nw = normalizeProject(w);
  eq('a line of „Kostýmy a masky“ stays in its group', nw.budget.items[0].category, 'wardrobe');
  const wl = budgetLines(nw, getScenes(nw.blocks));
  const ws = summarize(wl, 0);
  eq('… and its sum is the group’s, not the crew’s', [ws.byCategory.wardrobe >= 1500, budgetCsv(wl, ws, 'CZK', 'X').includes('Kostýmy a masky')], [true, true]);
}

// Sync + merge
{
  const base = clone(p);
  const a = new SyncEngine();
  a.seed(base);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('replica reads budget', stableStringify(b.read(clone(p)).budget), stableStringify(base.budget));
  const pa = a.read(clone(base));
  const pb = b.read(clone(base));
  pa.budget.items[0].rate = 9000;
  pb.budget.items.push(newItem('post', { description: 'Střih', unit: 'week', quantity: 4, rate: 30000 }));
  pb.bible.entities[1].dayRate = 10000;
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(clone(base));
  eq('concurrent budget edits converge', JSON.stringify(ra.budget), JSON.stringify(b.read(clone(base)).budget));
  eq('both kept', [ra.budget.items[0].rate, ra.budget.items.some((i) => i.description === 'Střih'), ra.bible.entities[1].dayRate], [9000, true, 10000]);

  const l = clone(base);
  const r = clone(base);
  l.budget.currency = 'EUR';
  r.budget.items.push(newItem('post', { description: 'Hudba', rate: 50000 }));
  const m = merge3(base, l, r).project;
  eq('merge3 keeps both', [m.budget.currency, m.budget.items.some((i) => i.description === 'Hudba')], ['EUR', true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
