import * as Y from 'yjs';
import { detectInScene, findByName, link, linkAllDetected, newEntity, removeEntity, scenesOf, titleCase, unknownInScript, unlink, isLinked } from '../src/bible';
import { getScenes } from '../src/scenes';
import { newProject, normalizeProject, Block, Project } from '../src/types';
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

const p = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Ahoj.'),
  B('c2', 'character', 'JANA (V.O.)'),
  B('d2', 'dialogue', 'Ahoj.'),
  B('s2', 'scene', 'GAMEPLAY. LES - NOC'),
  B('c3', 'character', 'PETR (CONT\'D)'),
  B('d3', 'dialogue', 'Kde jsem?'),
  B('s3', 'scene', 'EXT. KAVÁRNA - NOC'),
  B('a3', 'action', 'Prázdná ulice.'),
]);
const scenes = getScenes(p.blocks);

// Defaults
eq('new project has empty bible', p.bible, { entities: [], links: [] });
eq('titleCase', [titleCase('PETR'), titleCase('JAN-PETR'), titleCase('KAVÁRNA')], ['Petr', 'Jan-Petr', 'Kavárna']);

// Detection
{
  const b = clone(p).bible;
  const d = detectInScene(scenes[0], b, 'character');
  eq('unknown chars scene 1 (V.O. stripped)', d.unknown, ['PETR', 'JANA']);
  const petr = newEntity('character', 'Petr Novák', { aliases: ['PETR'] });
  b.entities.push(petr);
  eq('alias match', detectInScene(scenes[1], b, 'character').matched.map((e) => e.id), [petr.id]);
  eq('findByName case-insensitive', findByName(b, 'character', 'petr novák')?.id, petr.id);
  eq('findByName kind-specific', findByName(b, 'location', 'PETR'), undefined);
  eq('unknownInScript chars', unknownInScript(scenes, b, 'character'), ['JANA']);
  eq('unknownInScript locations', unknownInScript(scenes, b, 'location'), ['KAVÁRNA', 'LES']);
}

// linkAllDetected
{
  const b = clone(p).bible;
  const r = linkAllDetected(b, scenes);
  eq('created entities', b.entities.map((e) => `${e.kind}:${e.name}`).sort(), ['character:Jana', 'character:Petr', 'location:Kavárna', 'location:Les']);
  eq('counts', r, { created: 4, linked: 6 });
  eq('idempotent', linkAllDetected(b, scenes), { created: 0, linked: 0 });
  const kav = findByName(b, 'location', 'KAVÁRNA')!;
  eq('scenesOf location', scenesOf(kav, b, scenes).map((x) => [x.scene.id, x.linked, x.detected]), [['s1', true, true], ['s3', true, true]]);
  unlink(b, 's3', kav.id);
  eq('scenesOf after unlink (still detected)', scenesOf(kav, b, scenes).map((x) => [x.scene.id, x.linked, x.detected]), [['s1', true, true], ['s3', false, true]]);
  const gun = newEntity('prop', 'Pistole');
  b.entities.push(gun);
  eq('link prop', [link(b, 's2', gun.id), link(b, 's2', gun.id)], [true, false]);
  eq('scenesOf prop (only linked)', scenesOf(gun, b, scenes).map((x) => [x.scene.id, x.linked, x.detected]), [['s2', true, false]]);
  removeEntity(b, gun.id);
  eq('removeEntity drops links', [b.entities.some((e) => e.id === gun.id), isLinked(b, 's2', gun.id)], [false, false]);
}

// normalizeProject: old files, bad data
{
  const old = clone(p) as Partial<Project>;
  delete old.bible;
  eq('old file gets empty bible', normalizeProject(old).bible, { entities: [], links: [] });
  const bad = clone(p);
  const e = newEntity('character', 'X', { images: ['data:image/png;base64,AA', 'javascript:alert(1)', 'https://x/y.png'] });
  bad.bible.entities.push(e, { id: 'q', kind: 'alien' } as never);
  bad.bible.links.push({ id: 'l1', sceneId: 's1', entityId: e.id, note: '' }, { id: 'l2', sceneId: 's1', entityId: 'missing', note: '' });
  const n = normalizeProject(bad).bible;
  eq('invalid kind dropped', n.entities.map((x) => x.id), [e.id]);
  eq('only data:image images kept', n.entities[0].images, ['data:image/png;base64,AA']);
  eq('dangling links dropped', n.links.map((l) => l.id), ['l1']);
}

// Sync engine: bible round-trips and merges between two replicas
{
  const base = clone(p);
  linkAllDetected(base.bible, scenes);
  const a = new SyncEngine();
  a.seed(base);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('replica reads bible', b.read(clone(p)).bible.entities.map((e) => e.name), base.bible.entities.map((e) => e.name));

  const pa = a.read(clone(base));
  const pb = b.read(clone(base));
  pa.bible.entities[0].description = 'Hlavní hrdina';
  const prop = newEntity('prop', 'Mapa');
  pb.bible.entities.push(prop);
  link(pb.bible, 's2', prop.id);
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(clone(base)).bible;
  const rb = b.read(clone(base)).bible;
  eq('concurrent edits converge', JSON.stringify(ra), JSON.stringify(rb));
  eq('both edits kept', [ra.entities[0].description, ra.entities.some((e) => e.name === 'Mapa'), isLinked(ra, 's2', prop.id)], ['Hlavní hrdina', true, true]);
}

// 3-way merge of project files (offline edits on two devices)
{
  const base = clone(p);
  linkAllDetected(base.bible, scenes);
  const l = clone(base);
  const r = clone(base);
  l.bible.entities[1].category = 'Vedlejší';
  const hat = newEntity('prop', 'Klobouk');
  r.bible.entities.push(hat);
  r.bible.links.push({ id: 'lh', sceneId: 's1', entityId: hat.id, note: '' });
  const m = merge3(base, l, r).project;
  eq('merge3 keeps both bible edits', [m.bible.entities[1].category, m.bible.entities.some((e) => e.id === hat.id), m.bible.links.some((x) => x.id === 'lh')], ['Vedlejší', true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
