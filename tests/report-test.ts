import { buildReport, DEFAULT_REPORT_OPTIONS, formatCreated, formatLongDate } from '../src/schedulereport';
import { addBanner, addDay, moveStrip } from '../src/schedule';
import { getScenes } from '../src/scenes';
import { teamReport } from '../src/report';
import { newProject, Block } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

const p = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('a1', 'action', 'Petr čeká u okna.'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Ahoj.'),
  B('c1b', 'character', 'JANA'),
  B('d1b', 'dialogue', 'Ahoj.'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('a2', 'action', 'Tma.'),
  B('c2', 'character', 'JANA (V.O.)'),
  B('d2', 'dialogue', 'Kde jsi?'),
  B('s3', 'scene', 'GAMEPLAY. RUINY - ÚSVIT'),
  B('a3', 'action', 'Hráč běží.'),
]);
p.meta.title = 'Ruiny';
p.blocks[0].synopsis = 'Setkání v kavárně';
const scenes = getScenes(p.blocks);
const d1 = addDay(p.schedule, '2026-11-23');
d1.callTime = '07:00';
d1.notes = 'Polojasno, 8 °C';
d1.title = 'Kavárna';
const d2 = addDay(p.schedule);
moveStrip(p.schedule, 's1', d1.id, 0);
moveStrip(p.schedule, 's2', d1.id, 1);
addBanner(d1, 'lunch', '12:30', 1);
d1.items.push({ id: 'gone', sceneId: 'deleted' });
const ctx = { project: p, scenes };

eq('long date', formatLongDate('2026-11-23'), 'pondělí 23. 11. 2026');
eq('created stamp', formatCreated(new Date(2026, 10, 16, 9, 5)), '16. 11. 2026 09:05');

// Call sheets
{
  const docs = buildReport(ctx, { ...DEFAULT_REPORT_OPTIONS });
  eq('one doc per day', docs.map((d) => d.heading), ['Natáčecí den 1 z 2', 'Natáčecí den 2 z 2']);
  const d = docs[0];
  eq('header', [d.subheading, d.notes, d.lines], ['pondělí 23. 11. 2026', 'Polojasno, 8 °C', ['Kavárna', 'Lokace: Kavárna, Les']]);
  eq('call time inherited by next day', d2.callTime, '07:00');
  eq('facts', d.facts, [
    ['Sraz štábu', '07:00'],
    ['Scény', '2'],
    ['Stránky', '2/8'],
    ['Stopáž', '≈ 0:15 min'],
    ['Lokace', '2'],
    ['Postavy', '2'],
  ]);
  const rows = d.sections[0].rows;
  eq('row kinds', rows.map((r) => r.kind), ['scene', 'banner', 'scene', 'missing', 'total']);
  eq('scene row', rows[0], { kind: 'scene', num: '1', ie: 'INT', location: 'Kavárna', time: 'DEN', desc: 'Setkání v kavárně', cast: 'Petr, Jana', pages: '1/8', dur: '0:08 min', tone: 'int-day' });
  eq('preview used when no synopsis', rows[2].kind === 'scene' && rows[2].desc, 'Tma.');
  eq('banner row', rows[1], { kind: 'banner', label: 'Oběd', text: '12:30' });
  eq('total row', rows[4], { kind: 'total', text: 'Konec dne 1: 2 scény · 2/8 str. · stopáž ≈ 0:15 min' });
  eq('cast list', d.sections[1].rows, [
    { kind: 'cast', idx: '1', name: 'Petr', scenes: '1' },
    { kind: 'cast', idx: '2', name: 'Jana', scenes: '1, 2' },
  ]);
  eq('empty day', [docs[1].sections[0].rows.length, docs[1].sections[0].empty, docs[1].subheading], [0, 'V tento den nejsou naplánované žádné scény.', 'úterý 24. 11. 2026']);
  eq('selected days only', buildReport(ctx, { ...DEFAULT_REPORT_OPTIONS, dayIds: [d2.id] }).map((x) => x.heading), ['Natáčecí den 2 z 2']);
}

// Overview
{
  const [o] = buildReport(ctx, { ...DEFAULT_REPORT_OPTIONS, mode: 'overview', unscheduled: true });
  eq('overview facts', o.facts, [
    ['Natáčecí dny', '2'],
    ['Naplánováno', '2 z 3 scén'],
    ['Stránky', '2/8'],
    ['Stopáž', '≈ 0:15 min'],
  ]);
  eq('period', o.subheading, 'pondělí 23. 11. 2026 – úterý 24. 11. 2026');
  eq('overview rows', o.sections[0].rows.map((r) => r.kind), ['daysep', 'scene', 'banner', 'scene', 'missing', 'total', 'daysep', 'total']);
  eq('day separator', o.sections[0].rows[0], { kind: 'daysep', text: 'Den 1 · pondělí 23. 11. 2026', sub: 'sraz 07:00 · Kavárna' });
  eq('unscheduled section', [o.sections[1].title, o.sections[1].rows.map((r) => r.kind === 'scene' && r.num)], ['Nenaplánované scény (1)', ['3']]);
  eq('no unscheduled section by default', buildReport(ctx, { ...DEFAULT_REPORT_OPTIONS, mode: 'overview' })[0].sections.length, 1);
}

// ---- a conflict's value in words (#618)
{
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
  p.beatBoard.lanes[0] = { ...p.beatBoard.lanes[0], id: 'a', name: 'Pomsta' };
  p.mergeConflicts = [
    { id: 'mcw1', state: 'open', kind: 'deleted', place: { col: 'blocks', item: 'x', field: 'color' }, kept: 'Hlavička scény „INT. B“ · dějová linka', other: 'a' },
    { id: 'mcw2', state: 'open', kind: 'value', place: { col: 'blocks', item: 's1', field: 'type' }, kept: 'scene', other: 'action' },
    { id: 'mcw3', state: 'open', kind: 'value', place: { col: 'f', item: 'lock', field: 'lock' }, kept: 'false', other: 'true' },
  ];
  const md = teamReport(p, getScenes(p.blocks), new Map([['s1', 0]]));
  eq('#618 report: the line that is gone and its plot line by name', [md.includes('Hlavička scény „INT. B“ · dějová linka'), md.includes('Nepřenesená změna: „Dějová linka: Pomsta“')], [true, true]);
  p.blocks.push({ id: 'x', type: 'scene', text: 'INT. B', color: 'a' });
  eq('#618 report: the line back in the script – said', [md.includes('ve scénáři zase je'), teamReport(p, getScenes(p.blocks), new Map([['s1', 0]])).includes('spojen s jiným, ve scénáři zase je')], [false, true]);
  eq('#618 report: a type and a lock in words', [md.includes('Ponecháno: „Scéna“'), md.includes('Druhá verze: „Akce“'), md.includes('Ponecháno: „odemčeno“'), md.includes('Druhá verze: „zamčeno“')], [true, true, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
