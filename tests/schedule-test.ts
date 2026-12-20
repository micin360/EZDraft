import * as Y from 'yjs';
import { addBanner, addDay, BANK, bankScenes, daySummary, formatEighths, formatScreenTime, moveStrip, nextDate, parseEighths, removeDay, sceneEighths, sceneFacts, stripCodes, stripTone } from '../src/schedule';
import { getScenes } from '../src/scenes';
import { newProject, normalizeProject, Block, Project } from '../src/types';
import { newEntity } from '../src/bible';
import { SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

const long = 'Slovo '.repeat(400).trim(); // ~2400 chars = 40 lines
const p = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Ahoj.'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('a2', 'action', long),
  B('c2', 'character', 'JANA (V.O.)'),
  B('d2', 'dialogue', 'Kde jsi?'),
  B('s3', 'scene', 'GAMEPLAY. RUINY - ÚSVIT'),
  B('a3', 'action', 'Hráč běží.'),
]);
const scenes = getScenes(p.blocks);

// Eighths
eq('format eighths', [1, 3, 8, 11, 16, 19].map(formatEighths), ['1/8', '3/8', '1', '1 3/8', '2', '2 3/8']);
eq('parse eighths', ['1 3/8', '3/8', '2', '1,5', '0.25', 'x'].map(parseEighths), [11, 3, 16, 12, 2, null]);
eq('screen time', [8, 12, 3, 8 * 75].map(formatScreenTime), ['1 min', '1:30 min', '0:23 min', '1 h 15 min']);
const e1 = sceneEighths(p.blocks, scenes[0], 'a4');
const e2 = sceneEighths(p.blocks, scenes[1], 'a4');
eq('short scene = 1/8 minimum', e1, 1);
eq('long scene ~ 47 lines of 58 -> 6/8', e2, 6);

// Strip colours / codes
eq('ÚSVIT is twilight, NOCLEHÁRNA is not night', [stripTone('EXT. POLE - ÚSVIT'), stripTone('INT. NOCLEHÁRNA - DEN'), stripTone('INT. BYT - POZDĚ VEČER')], ['twilight', 'int-day', 'int-night']);
eq('tones', ['INT. KAVÁRNA - DEN', 'EXT. LES - NOC', 'INT. BYT - NOC', 'EXT. POLE - DEN', 'GAMEPLAY. RUINY - ÚSVIT', 'CINEMATIC. INTRO', 'EXT. MOST - SOUMRAK', 'KAVÁRNA'].map(stripTone), [
  'int-day',
  'ext-night',
  'int-night',
  'ext-day',
  'game',
  'cine',
  'twilight',
  'other',
]);
eq('codes', [stripCodes('INT. KAVÁRNA - DEN'), stripCodes('INT./EXT. AUTO - NOC'), stripCodes('GAMEPLAY. LES'), stripCodes('GAMEPLAY. RUINY - ÚSVIT'), stripCodes('EXT. MOST - SOUMRAK')], [
  { ie: 'INT', dn: 'D' },
  { ie: 'I/E', dn: 'N' },
  { ie: 'GAME', dn: '' },
  { ie: 'GAME', dn: 'S' },
  { ie: 'EXT', dn: 'S' },
]);

// Bank & moving
{
  const s = clone(p).schedule;
  const d1 = addDay(s, '2026-11-20');
  const d2 = addDay(s);
  eq('next date', d2.date, '2026-11-21');
  eq('all in bank', bankScenes(scenes, s).map((x) => x.id), ['s1', 's2', 's3']);
  moveStrip(s, 's2', d1.id, 0);
  moveStrip(s, 's1', d1.id, 1);
  eq('bank -> day', [bankScenes(scenes, s).map((x) => x.id), d1.items.map((i) => i.sceneId)], [['s3'], ['s2', 's1']]);
  const lunch = addBanner(d1, 'lunch', 'Oběd');
  eq('banner at end', d1.items.map((i) => i.sceneId ?? i.bannerKind), ['s2', 's1', 'lunch']);
  eq('reorder within day (lunch to middle)', [moveStrip(s, lunch.id, d1.id, 1), d1.items.map((i) => i.sceneId ?? i.bannerKind)], [true, ['s2', 'lunch', 's1']]);
  eq('reorder: first to last', [moveStrip(s, d1.items[0].id, d1.id, 2), d1.items.map((i) => i.sceneId ?? i.bannerKind)], [true, ['lunch', 's1', 's2']]);
  eq('same place = no change', moveStrip(s, d1.items[0].id, d1.id, 0), false);
  const stripId = d1.items[1].id;
  moveStrip(s, stripId, d2.id, 0);
  eq('day -> day keeps strip id', [d2.items[0].id, d2.items[0].sceneId, d1.items.length], [stripId, 's1', 2]);
  eq('banner cannot go to bank', moveStrip(s, lunch.id, BANK, 0), false);
  eq('scene back to bank', [moveStrip(s, stripId, BANK, 0), bankScenes(scenes, s).map((x) => x.id)], [true, ['s1', 's3']]);
  moveStrip(s, 's3', d2.id, 0);
  removeDay(s, d2.id);
  eq('deleted day returns scenes to bank', bankScenes(scenes, s).map((x) => x.id), ['s1', 's3']);
}

// Day summary
{
  const pr = clone(p);
  pr.bible.entities.push(newEntity('character', 'Jana Malá', { aliases: ['JANA'] }));
  const s = pr.schedule;
  const d = addDay(s, '2026-11-20');
  moveStrip(s, 's1', d.id, 0);
  moveStrip(s, 's2', d.id, 1);
  addBanner(d, 'lunch', 'Oběd', 1);
  const byId = new Map(scenes.map((x) => [x.id, x]));
  const facts = (it: { sceneId?: string; pageCountEighths?: number }) => {
    const sc = it.sceneId ? byId.get(it.sceneId) : undefined;
    return sc ? sceneFacts(sc, pr.blocks, pr.pageSize, pr.bible, it.pageCountEighths) : null;
  };
  const sum = daySummary(d, facts);
  eq('summary', sum, { scenes: 2, eighths: 7, stdEighths: 7, time: '0:53 min', locations: ['Kavárna', 'Les'], cast: ['Petr', 'Jana Malá'] });
  d.items[0].pageCountEighths = 9;
  eq('manual length counts', daySummary(d, facts).eighths, 15);
  // a scene deleted from the script is ignored
  d.items.push({ id: 'x', sceneId: 'gone' });
  eq('missing scene ignored', daySummary(d, facts).scenes, 2);
}

// Normalize: old files, duplicates, junk
{
  const old = clone(p) as Partial<Project>;
  delete old.schedule;
  eq('old file gets empty schedule', normalizeProject(old).schedule, { days: [] });
  const bad = clone(p) as unknown as { schedule: unknown };
  bad.schedule = {
    days: [
      { id: 'a', date: '2026-11-20', title: 'Kavárna', items: [{ id: 'i1', sceneId: 's1', pageCountEighths: 3 }, { id: 'i2' }, { id: 'i3', isBanner: true, bannerKind: 'xx', label: 'L' }] },
      { id: 'b', date: 'zítra', items: [{ id: 'i4', sceneId: 's1' }, { id: 'i5', sceneId: 's2', pageCountEighths: -1 }] },
    ],
  };
  const n = normalizeProject(bad).schedule;
  eq('normalized', n, {
    days: [
      { id: 'a', date: '2026-11-20', title: 'Kavárna', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's1', pageCountEighths: 3 }, { id: 'i3', isBanner: true, bannerKind: 'note', label: 'L' }] },
      { id: 'b', date: '', title: '', callTime: '', notes: '', items: [{ id: 'i5', sceneId: 's2' }] },
    ],
  });
}

// Sync: concurrent moves on two replicas
{
  const base = clone(p);
  const d1 = addDay(base.schedule, '2026-11-20');
  const d2 = addDay(base.schedule);
  moveStrip(base.schedule, 's1', d1.id, 0);
  moveStrip(base.schedule, 's2', d1.id, 1);
  const a = new SyncEngine();
  a.seed(base);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('replica reads schedule', JSON.stringify(b.read(clone(p)).schedule), JSON.stringify(base.schedule));

  const pa = a.read(clone(base));
  const pb = b.read(clone(base));
  // A: moves s1 to day 2 and adds lunch; B: adds s3 to day 1 and renames day 1
  moveStrip(pa.schedule, pa.schedule.days[0].items[0].id, d2.id, 0);
  addBanner(pa.schedule.days[1], 'lunch', 'Oběd');
  moveStrip(pb.schedule, 's3', d1.id, 0);
  pb.schedule.days[0].title = 'Kavárna + les';
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(clone(base)).schedule;
  const rb = b.read(clone(base)).schedule;
  eq('replicas converge', JSON.stringify(ra), JSON.stringify(rb));
  const desc = ra.days.map((d) => `${d.title}:` + d.items.map((i) => i.sceneId ?? i.bannerKind).join(','));
  eq('both edits kept', desc, ['Kavárna + les:s3,s2', ':s1,lunch']);

  // same scene moved into two different days at once -> appears once
  const pc = a.read(clone(base));
  const pd = b.read(clone(base));
  const s3c = pc.schedule.days[0].items.find((i) => i.sceneId === 's3')!;
  moveStrip(pc.schedule, s3c.id, pc.schedule.days[1].id, 0);
  pd.schedule.days[0].items = pd.schedule.days[0].items.filter((i) => i.sceneId !== 's3');
  pd.schedule.days[1].items.push({ id: 'dup', sceneId: 's3' });
  a.pushData(pc);
  b.pushData(pd);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const r2 = a.read(clone(base)).schedule;
  eq('scene scheduled once after conflict', r2.days.flatMap((d) => d.items).filter((i) => i.sceneId === 's3').length, 1);
}

// 3-way merge (offline edits on two devices)
{
  const base = clone(p);
  const d1 = addDay(base.schedule, '2026-11-20');
  moveStrip(base.schedule, 's1', d1.id, 0);
  const l = clone(base);
  const r = clone(base);
  addBanner(l.schedule.days[0], 'move', 'Do lesa');
  addDay(r.schedule);
  moveStrip(r.schedule, 's2', r.schedule.days[1].id, 0);
  const m = merge3(base, l, r).project;
  eq('merge3 keeps both', m.schedule.days.map((d) => d.items.map((i) => i.sceneId ?? i.bannerKind).join(',')), ['s1,move', 's2']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
