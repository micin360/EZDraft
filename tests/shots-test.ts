// Shot list and storyboard (#271, D-144): validation, numbering, edits, Zpět / Znovu (also with a
// collaborator's changes), deleted scenes, the shared document (split images), file merges, the write level,
// nothing lost after a restart, the export (table, CSV, storyboard pages) and the workspace's keys.
import * as Y from 'yjs';
import {
  addShot,
  angleLabel,
  applyShotStep,
  assignShot,
  deleteGoneScenesShots,
  deleteShot,
  diffShots,
  ensureShots,
  moveShot,
  orphanMode,
  orphanShots,
  rebaseOrder,
  removeSceneShots,
  setOrphanMode,
  ShotHistory,
  shotsFull,
  shotEntries,
  shotGroups,
  shotLetters,
  shotNumbers,
  sizeLabel,
} from '../src/shots';
import { shotCsv, shotRows, storyboardPages, SB_PER_PAGE, shotFacts } from '../src/shotreport';
import { shotKey, SHOT_KEYS } from '../src/shotview';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { imageAddress } from '../src/cloud/doclayout';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, contentLevel, copyRev, droppedParts, nextRev } from '../src/caps';
import { olderNoticeText } from '../src/notices';
import { getScenes } from '../src/scenes';
import { historyOwner, printTarget, workspaceForKey, WORKSPACES } from '../src/workspaces';
import { workspaceStatus } from '../src/workspacestatus';
import { cleanShot, cleanShots, newProject, normalizeProject, SHOT_ANGLES, SHOT_SIZES, SHOTS_LEVEL, SHOTS_MAX, shotsPartial, type Block, type Project, type Shot } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const IMG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const IMG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

function project(): Project {
  return newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Ráno.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.'), B('s3', 'scene', 'INT. AUTO - NOC')]);
}
const shot = (id: string, sceneId: string, patch: Partial<Shot> = {}): Shot => ({ id, sceneId, name: '', size: '', angle: '', move: '', description: '', ...patch });
const ids = (p: Project) => (p.shots ?? []).map((s) => s.id);

// ---- validation
{
  eq('cleanShot: valid fields kept', cleanShot(shot('x', 's1', { name: 'Příjezd', size: 'ms', angle: 'low', move: 'švenk', description: 'Auto přijede.', image: IMG })), shot('x', 's1', { name: 'Příjezd', size: 'ms', angle: 'low', move: 'švenk', description: 'Auto přijede.', image: IMG }));
  eq('cleanShot: a well-formed unknown size / angle kept (a newer app), a broken one emptied', [cleanShot(shot('x', 's', { size: 'mws', angle: 'dutch' }))!.size, cleanShot(shot('x', 's', { size: 'MS!' }))!.size], ['mws', '']);
  eq('cleanShot: no id / unsafe id / not an object -> null', [cleanShot({ sceneId: 's' }), cleanShot({ id: '__proto__' }), cleanShot([1]), cleanShot('x')], [null, null, null, null]);
  eq('cleanShot: an image only embedded (never a URL)', [cleanShot(shot('x', 's', { image: 'https://x.example/a.png' }))!.image, cleanShot(shot('x', 's', { image: IMG }))!.image], [undefined, IMG]);
  eq('cleanShot: name one line, invisible characters out', cleanShot(shot('x', 's', { name: 'A\u202Eb\nc' }))!.name, 'Ab c');
  eq('cleanShots: no list = unknown (undefined), never empty', [cleanShots(undefined), cleanShots({}), cleanShots([])], [undefined, undefined, []]);
  eq('cleanShots: duplicates out', cleanShots([shot('a', 's'), shot('a', 's'), shot('b', 's')])!.map((s) => s.id), ['a', 'b']);
  eq('cleanShot is idempotent', cleanShot(cleanShot(shot('x', 's', { name: '  a  b ', size: 'cu' }))), cleanShot(shot('x', 's', { name: '  a  b ', size: 'cu' })));
  eq('the sizes and angles of the brief are there', [SHOT_SIZES.map((x) => x.label).join(' '), ['eye', 'shoulder', 'hip', 'knee', 'ground', 'high', 'low', 'drone'].every((k) => SHOT_ANGLES.some((a) => a.id === k))], ['ECU CU MCU MS WS EWS', true]);
  eq('labels: known, newer, none', [sizeLabel('ews'), sizeLabel('xyz'), sizeLabel(''), angleLabel('drone', true), angleLabel('xyz'), angleLabel('')], ['EWS', 'Jiná', '', 'Dron', 'Jiný', '']);
}

// ---- numbering and groups
{
  eq('shotLetters: A … Z, AA, AB, BA', [0, 1, 25, 26, 27, 52].map(shotLetters), ['A', 'B', 'Z', 'AA', 'AB', 'BA']);
  const p = project();
  p.shots = [shot('a', 's2'), shot('b', 's1'), shot('c', 's2'), shot('d', 'gone')];
  const scenes = getScenes(p.blocks, p.sceneLock);
  const n = shotNumbers(p.shots, scenes);
  eq('numbers: scene number + letter in the scene, shots without a scene „—A“', ['a', 'b', 'c', 'd'].map((x) => n.get(x)), ['2A', '1A', '2B', '—A']);
  eq('groups: script order, orphans last', shotGroups(p.shots, scenes).map((g) => [g.scene?.id ?? null, g.shots.map((s) => s.id)]), [['s1', ['b']], ['s2', ['a', 'c']], [null, ['d']]]);
  eq('groups withEmpty: every scene', shotGroups(p.shots, scenes, true).map((g) => g.scene?.id ?? null), ['s1', 's2', 's3', null]);
  eq('orphanShots', orphanShots(p.shots, new Set(['s1', 's2'])).map((s) => s.id), ['d']);
  // Locked numbers (12A …) are the scene's label.
  const q = project();
  q.sceneLock = { locked: true, numbers: { s1: '12', s2: '12A', s3: '13' } };
  q.shots = [shot('x', 's2'), shot('y', 's2')];
  eq('numbers follow locked scene numbers (a letter of the scene: a hyphen)', [...shotNumbers(q.shots, getScenes(q.blocks, q.sceneLock)).values()], ['12A-A', '12A-B']);
}

// ---- edits
{
  const p = project();
  const a = addShot(p, 's1');
  const b = addShot(p, 's2');
  const c = addShot(p, 's1');
  eq('addShot: last of its scene', ids(p), [a.id, c.id, b.id]);
  const d = addShot(p, 's1', a.id);
  eq('addShot after a shot', ids(p), [a.id, d.id, c.id, b.id]);
  eq('moveShot down within the scene', [moveShot(p, a.id, 1), ids(p)], [true, [d.id, a.id, c.id, b.id]]);
  eq('moveShot: the last of the scene stays (never into another scene)', [moveShot(p, c.id, 1), ids(p)], [false, [d.id, a.id, c.id, b.id]]);
  eq('moveShot up', [moveShot(p, c.id, -1), ids(p)], [true, [d.id, c.id, a.id, b.id]]);
  eq('assignShot: last of the other scene', [assignShot(p, d.id, 's2'), ids(p), p.shots!.find((s) => s.id === d.id)!.sceneId], [true, [c.id, a.id, b.id, d.id], 's2']);
  eq('deleteShot', [deleteShot(p, a.id), deleteShot(p, 'nope'), ids(p)], [true, false, [c.id, b.id, d.id]]);
  eq('removeSceneShots', [removeSceneShots(p, new Set(['s2'])), ids(p)], [2, [c.id]]);
  eq('orphan option: default keep, delete, back', [orphanMode(p), (setOrphanMode(p, 'delete'), orphanMode(p)), (setOrphanMode(p, 'keep'), p.shotOpts)], ['keep', 'delete', undefined]);
  const old = normalizeProject({ blocks: [B('s1', 'scene', 'INT. X')] });
  eq('an older file: unknown list, made known (and partial) by the first shot', [old.shots, (ensureShots(old), old.shots), shotsPartial.has(old)], [undefined, [], true]);
}

// ---- history (Zpět / Znovu)
{
  let t = 0;
  const h = new ShotHistory(() => t);
  const p = project();
  const rec = (f: () => void, group?: string) => {
    const before = shotEntries(p);
    f();
    h.record(before, p, group);
  };
  let a!: Shot;
  rec(() => (a = addShot(p, 's1')));
  rec(() => (p.shots![0].name = 'P'), `name:${a.id}`);
  t += 500;
  rec(() => (p.shots![0].name = 'Př'), `name:${a.id}`);
  t += 500;
  rec(() => (p.shots![0].name = 'Příjezd'), `name:${a.id}`);
  eq('typing is one step', [h.undo(p), p.shots![0].name], ['ok', '']);
  eq('redo', [h.redo(p), p.shots![0].name], ['ok', 'Příjezd']);
  t += 5000;
  rec(() => (p.shots![0].image = IMG));
  rec(() => (p.shots![0].size = 'cu'));
  eq('undo size, image, name, add', [h.undo(p), p.shots![0].size, h.undo(p), p.shots![0].image, h.undo(p), h.undo(p), p.shots], ['ok', '', 'ok', undefined, 'ok', 'ok', []]);
  eq('redo all back', [h.redo(p), h.redo(p), h.redo(p), h.redo(p), clone(p.shots)], ['ok', 'ok', 'ok', 'ok', [{ ...shot(a.id, 's1', { name: 'Příjezd', size: 'cu' }), image: IMG }]]);
  eq('nothing more to redo', h.redo(p), 'none');
  // Delete + undo: the same place in the scene.
  let b!: Shot;
  rec(() => (b = addShot(p, 's1')));
  rec(() => moveShot(p, b.id, -1));
  rec(() => deleteShot(p, b.id));
  eq('undo a delete: back at its place', [h.undo(p), ids(p)], ['ok', [b.id, a.id]]);
  eq('undo a move', [h.undo(p), ids(p)], ['ok', [a.id, b.id]]);
  // A collaborator changed the same shot meanwhile: the step is skipped, nothing half undone.
  rec(() => (p.shots![1].description = 'moje'));
  p.shots![1].description = 'kolegova';
  eq('a collaborator changed the field: skipped, their text stays', [h.undo(p), p.shots![1].description], ['skipped', 'kolegova']);
  // A collaborator added a shot to the scene: undoing my add still works (the order is rebased).
  let c!: Shot;
  rec(() => (c = addShot(p, 's1')));
  p.shots!.push(shot('theirs', 's1'));
  eq('undo my add next to a collaborator’s new shot', [h.undo(p), ids(p)], ['ok', [a.id, b.id, 'theirs']]);
  eq('redo it', [h.redo(p), ids(p)], ['ok', [a.id, b.id, c.id, 'theirs']]);
  // The project option is a step too.
  rec(() => setOrphanMode(p, 'delete'));
  eq('undo the option', [h.undo(p), orphanMode(p)], ['ok', 'keep']);
  h.clear();
  eq('cleared: nothing to undo', h.undo(p), 'none');
  // Typing does not join across a collaborator's edit of the same shot (Zpět never takes theirs back).
  rec(() => (p.shots![0].name = 'Au'), `name:${a.id}`);
  p.shots![0].description = 'kolega';
  t += 300;
  rec(() => (p.shots![0].name = 'Auto'), `name:${a.id}`);
  eq('typing after their edit: a step of its own – Zpět keeps their text', [h.undo(p), p.shots![0].name, p.shots![0].description], ['ok', 'Au', 'kolega']);
  eq('… the step before it touches the same shot they changed: skipped (all or nothing)', [h.undo(p), p.shots![0].name, p.shots![0].description], ['skipped', 'Au', 'kolega']);
  t += 300;
  rec(() => (p.shots![0].name = 'X'), `name:${a.id}`);
  t += 1600;
  rec(() => (p.shots![0].name = 'XY'), `name:${a.id}`);
  eq('a pause over 1.5 s starts a new step', [h.undo(p), p.shots![0].name], ['ok', 'X']);
  h.clear();
  // Zpět of one shot leaves the others exactly as they are (no tidying of their text).
  p.shots![1].name = 'Dva  mezery ';
  rec(() => deleteShot(p, c.id));
  eq('undo a delete: other shots untouched', [h.undo(p), p.shots![1].name, ids(p).includes(c.id)], ['ok', 'Dva  mezery ', true]);
  h.clear();
}

// ---- a move undone after a collaborator reordered the same scene: skipped, their order stays
{
  const h = new ShotHistory(() => 0);
  const p = project();
  p.shots = [shot('a', 's1'), shot('b', 's1'), shot('c', 's1')];
  const before = shotEntries(p);
  moveShot(p, 'a', 1);
  h.record(before, p);
  p.shots = [p.shots[2], p.shots[0], p.shots[1]].reverse();
  const theirs = ids(p);
  eq('undo a move they reordered too: skipped, nothing changed', [h.undo(p), ids(p)], ['skipped', theirs]);
}

// ---- the limit of shots
{
  const p = project();
  p.shots = Array.from({ length: SHOTS_MAX - 1 }, (_, i) => shot(`x${i}`, 's1'));
  eq('below the limit: room for one more', shotsFull(p), false);
  addShot(p, 's1');
  eq('at the limit: full (the view adds no more)', shotsFull(p), true);
}

// ---- rebaseOrder
{
  eq('rebase: unchanged order', rebaseOrder(['a', 'b'], ['a', 'b', 'c'], ['a', 'b']), ['a', 'b', 'c']);
  eq('rebase: addition next to theirs', rebaseOrder(['a', 'b'], ['a', 'x', 'b'], ['a', 'b', 'z']), ['a', 'x', 'b', 'z']);
  eq('rebase: removal with theirs kept', rebaseOrder(['a', 'x', 'b'], ['a', 'b'], ['z', 'a', 'x', 'b']), ['z', 'a', 'b']);
  eq('rebase: a move with their addition elsewhere', rebaseOrder(['a', 'b', 'c'], ['b', 'a', 'c'], ['a', 'b', 'c', 'z']), ['b', 'a', 'c', 'z']);
  eq('rebase: a move they reordered too -> null', rebaseOrder(['a', 'b', 'c'], ['b', 'a', 'c'], ['c', 'b', 'a']), null);
}

// ---- deleted scenes: the step of the script undoes the shots too (main.ts uses applyShotStep as its side)
{
  const p = project();
  p.shots = [shot('a', 's1'), shot('b', 's2'), shot('c', 's2')];
  setOrphanMode(p, 'delete');
  const was = shotEntries(p);
  removeSceneShots(p, new Set(['s2']));
  const step = diffShots(was, shotEntries(p))!;
  eq('deleted with the scene', ids(p), ['a']);
  eq('undo of the scene step brings them back in order', [applyShotStep(p, step, 'undo'), ids(p)], [true, ['a', 'b', 'c']]);
  eq('redo deletes them again', [applyShotStep(p, step, 'redo'), ids(p)], [true, ['a']]);
}

// ---- the option „Smazat se scénou“ after a local edit of the script (main.ts: scenesEdited)
{
  const p = project();
  p.shots = [shot('a', 's1'), shot('b', 's2'), shot('c', 's2')];
  const all = new Set(['s1', 'x1', 's2', 'x2']);
  eq('keep (default): nothing deleted', [deleteGoneScenesShots(p, all, new Set(['s1', 'x1'])), ids(p)], [null, ['a', 'b', 'c']]);
  setOrphanMode(p, 'delete');
  eq('a heading turned into another element keeps its id: nothing deleted', deleteGoneScenesShots(p, all, all), null);
  eq('another element deleted: nothing deleted', deleteGoneScenesShots(p, all, new Set(['s1', 's2', 'x2'])), null);
  const r = deleteGoneScenesShots(p, all, new Set(['s1', 'x1', 'x2']))!;
  eq('the heading gone: its shots deleted, counted', [r.count, ids(p)], [2, ['a']]);
  eq('the script\'s Zpět side brings them back', [applyShotStep(p, r.step, 'undo'), ids(p)], [true, ['a', 'b', 'c']]);
}

// ---- after a restart: a saved file gives the same shots
{
  const p = project();
  p.shots = [shot('a', 's1', { name: 'N', size: 'ecu', angle: 'drone', move: 'jeřáb', description: 'D\nE', image: IMG })];
  setOrphanMode(p, 'delete');
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('file round trip keeps shots and the option', [back.shots, back.shotOpts], [p.shots, { orphans: 'delete' }]);
  eq('a project without shots has no option either', normalizeProject(JSON.parse(JSON.stringify(project()))).shotOpts, undefined);
}

// ---- write level (D-114, D-144)
{
  const p = project();
  eq('no shot: the format number anyway (D-185)', contentLevel(p), APP_LEVEL);
  p.shots = [shot('a', 's1')];
  eq('a shot: the format number (shots were level 8)', [contentLevel(p), SHOTS_LEVEL, APP_LEVEL >= SHOTS_LEVEL], [APP_LEVEL, 8, true]);
  eq('saved at the format number (an older app opens it read-only)', nextRev(p).rw, APP_LEVEL);
  eq('a copy too', copyRev(p)?.rw, APP_LEVEL);
  const opt = project();
  setOrphanMode(opt, 'delete');
  eq('the option alone: the format number as any project', contentLevel(opt), APP_LEVEL);
  const base = JSON.stringify(p);
  const older = JSON.stringify({ ...JSON.parse(base), shots: undefined });
  eq('an older app’s save without shots: named as missing', droppedParts(base, older).includes('shots'), true);
  eq('an empty list is known (nothing missing)', droppedParts(base, JSON.stringify({ ...JSON.parse(base), shots: [] })).includes('shots'), false);
  eq('the notice names the shots', olderNoticeText('local:x', ['shots']).includes('záběry scén'), true);
}

// ---- shared document
{
  const p = project();
  p.shots = [shot('a', 's1', { name: 'A', size: 'ms' }), shot('b', 's1', { image: IMG })];
  const a = new SyncEngine('inline');
  a.seed(p);
  eq('entries: one per shot, its position in o', [...projectEntries(p).keys()].filter((k) => k.startsWith('shots/')), ['shots/a', 'shots/b']);
  eq('the document gets the format number', a.doc.getMap('f').get('rw'), String(APP_LEVEL));
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const r = b.read(project());
  eq('read back', r.shots, p.shots);
  // A collaborator moves a shot and edits another: the order and fields arrive.
  const q = clone(r);
  q.shots = [q.shots![1], q.shots![0]];
  q.shots[1].description = 'kolega';
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('a collaborator’s move and edit arrive', a.read(p).shots!.map((s) => [s.id, s.description]), [['b', ''], ['a', 'kolega']]);
  // An unknown list (a file of an older app) deletes nothing.
  const old = clone(r);
  delete old.shots;
  a.pushData(old);
  eq('an unknown list deletes nothing', ids(a.read(p)), ['b', 'a']);
  // A partial list (first shot made before the shared list was shown) deletes nothing either.
  const part = clone(old);
  ensureShots(part);
  part.shots!.push(shot('new', 's2'));
  a.pushData(part);
  eq('a partial list adds, never deletes', ids(a.read(p)).sort(), ['a', 'b', 'new']);
  // Deleting a shot really deletes it.
  const del = a.read(p);
  del.shots = del.shots!.filter((s) => s.id !== 'new');
  a.pushData(del);
  eq('deleting a shot', ids(a.read(p)).sort(), ['a', 'b']);
  // The project option goes with the list: an unknown list never resets it.
  const opt = a.read(p);
  setOrphanMode(opt, 'delete');
  a.pushData(opt);
  const noList = a.read(p);
  delete noList.shots;
  delete noList.shotOpts;
  a.pushData(noList);
  eq('an unknown list keeps the option', a.doc.getMap('f').get('shotOpts') !== undefined, true);
  setOrphanMode(opt, 'keep');
  a.pushData(opt);
  eq('a known list resets it', a.doc.getMap('f').get('shotOpts'), undefined);
}

// ---- shared document: split images (D-084) – a shot's image apart, like a beat's
{
  const owner = new SyncEngine('split');
  owner.doc.getMap('layout').set('img', 1);
  const p = project();
  p.shots = [shot('a', 's1', { image: IMG }), shot('b', 's1')];
  owner.seed(p);
  eq('the shot is written split: reference + image', [JSON.parse(owner.doc.getMap<string>('shotimg').get('a')!), owner.doc.getMap('img').has(imageAddress(IMG)), JSON.parse(owner.doc.getMap<string>('shots').get('a')!).image], [imageAddress(IMG), true, undefined]);
  const guest = new SyncEngine('split');
  Y.applyUpdate(guest.doc, Y.encodeStateAsUpdate(owner.doc));
  const r = guest.read(newProject());
  eq('read back with its image', r.shots!.map((s) => s.image ?? null), [IMG, null]);
  // Another image, then none.
  const q = clone(r);
  q.shots![0].image = IMG2;
  guest.pushData(q);
  Y.applyUpdate(owner.doc, Y.encodeStateAsUpdate(guest.doc));
  eq('a changed image arrives', owner.read(p).shots![0].image, IMG2);
  const z = clone(q);
  delete z.shots![0].image;
  guest.pushData(z);
  Y.applyUpdate(owner.doc, Y.encodeStateAsUpdate(guest.doc));
  eq('a removed image is gone', owner.read(p).shots![0].image, undefined);
  // Deleting the shot takes its reference along.
  const d = clone(z);
  d.shots = d.shots!.filter((s) => s.id !== 'a');
  guest.pushData(d);
  eq('a deleted shot takes its reference along', guest.doc.getMap('shotimg').has('a'), false);
}

// ---- file merges (D-035, D-063)
{
  const base = project();
  base.shots = [shot('a', 's1', { name: 'A', description: 'Jedna věta.' }), shot('b', 's2')];
  base.rev = { updatedAt: 1, version: 1, lv: 8, rw: 8 };
  const local = clone(base);
  const remote = clone(base);
  local.shots![0].size = 'cu';
  remote.shots![0].angle = 'low';
  remote.shots!.push(shot('c', 's2', { name: 'C' }));
  local.shots = local.shots!.filter((s) => s.id !== 'b');
  const m = merge3(base, local, remote).project;
  eq('fields of both sides, their new shot, my deletion', m.shots!.map((s) => [s.id, s.size, s.angle]), [['a', 'cu', 'low'], ['c', '', '']]);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.shots![0].description = 'Jedna věta. Moje.';
  r2.shots![0].description = 'Jedna věta. Jejich.';
  const m2 = merge3(base, l2, r2);
  eq('a description edited on both sides: both kept, reported', [m2.project.shots![0].description.includes('Moje') && m2.project.shots![0].description.includes('Jejich'), m2.report.found.some((c) => c.place?.col === 'shots')], [true, true]);
  const noBase = project();
  delete noBase.shots;
  const nl = clone(noBase);
  const nr = clone(noBase);
  eq('neither side knows shots: stays unknown', merge3(noBase, nl, nr).project.shots, undefined);
  const known = clone(noBase);
  known.shots = [shot('k', 's1')];
  eq('one side unknown (an older app): the other side’s shots kept', ids(merge3(noBase, nl, known).project), ['k']);
}

// ---- export
{
  const p = project();
  p.shots = [shot('a', 's1', { name: 'Detail', size: 'ecu', angle: 'eye', move: 'statický', description: '=1+1' }), shot('b', 's2', { image: IMG }), shot('c', 'gone')];
  const scenes = getScenes(p.blocks, p.sceneLock);
  const all = shotRows(p, scenes);
  eq('table: sections by scene, orphans last', all.map((s) => [s.title, s.rows.map((r) => r.num)]), [['Scéna 1 – INT. KUCHYNĚ - DEN', ['1A']], ['Scéna 2 – EXT. LES - NOC', ['2A']], ['Záběry bez scény', ['—A']]]);
  eq('table: labels', [all[0].rows[0].size, all[0].rows[0].angle, shotFacts(all[0].rows[0])], ['ECU', 'Úroveň očí', 'ECU · Úroveň očí · statický']);
  eq('one scene only', shotRows(p, scenes, { sceneId: 's2' }).map((s) => s.title), ['Scéna 2 – EXT. LES - NOC']);
  const csv = shotCsv(all);
  eq('CSV: header, a row per shot, a formula is never run', [csv.split('\r\n').filter(Boolean).length, csv.includes("'=1+1"), csv.startsWith('\uFEFFScéna;Záběr;Název')], [1 + p.shots.length, true, true]);
  const many = project();
  const n = SB_PER_PAGE * 2 + 1;
  many.shots = Array.from({ length: n }, (_, i) => shot(`x${i}`, i < SB_PER_PAGE + 2 ? 's1' : 's3'));
  const pages = storyboardPages(shotRows(many, getScenes(many.blocks, many.sceneLock)));
  eq('storyboard: frames run on, every page full but the last', [pages.length, pages.map((pg) => pg.frames.length)], [Math.ceil(n / SB_PER_PAGE), [SB_PER_PAGE, SB_PER_PAGE, n - 2 * SB_PER_PAGE]]);
  eq('storyboard: every page names its scenes', pages.map((pg) => pg.scenes.length), [1, 2, 1]);
}

// ---- the workspace: keys, Alt+8, Ctrl+P, history, status
{
  const k = (key: string, m: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; code: string }> = {}) =>
    shotKey({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...m });
  eq('keys', [k('Enter', { ctrlKey: true }), k('Enter', { metaKey: true }), k('ArrowUp', { altKey: true }), k('ArrowDown', { altKey: true }), k('Delete', { altKey: true }), k('PageUp', { altKey: true }), k('PageDown', { altKey: true }), k('B', { ctrlKey: true, shiftKey: true, code: 'KeyB' })], ['add', 'add', 'up', 'down', 'del', 'prevScene', 'nextScene', 'mode']);
  eq('Zpět / Znovu: Z / Y, also a Czech QWERTZ key; never with Alt (AltGr)', [k('z', { ctrlKey: true, code: 'KeyY' }), k('Z', { ctrlKey: true, shiftKey: true, code: 'KeyY' }), k('y', { metaKey: true, code: 'KeyZ' }), k('z', { ctrlKey: true, altKey: true, code: 'KeyZ' })], ['undo', 'redo', 'redo', null]);
  eq('not ours: plain keys, Enter, Alt+Shift', [k('a'), k('Enter'), k('ArrowUp'), k('ArrowUp', { altKey: true, shiftKey: true })], [null, null, null, null]);
  eq('every key has its hint', Object.keys(SHOT_KEYS).every((x) => typeof (SHOT_KEYS as Record<string, string>)[x] === 'string'), true);
  const w = WORKSPACES.find((x) => x.id === 'shots')!;
  eq('the Záběry workspace: Alt+8, its position', [w.key, WORKSPACES.indexOf(w) + 1, w.label], [8, 8, 'Záběry']);
  eq('Alt+8 opens it', workspaceForKey({ code: 'Digit8', altKey: true, ctrlKey: false, metaKey: false, shiftKey: false }), 'shots');
  eq('Ctrl+P there = the shots’ PDF; Zpět / Znovu its own', [printTarget('shots'), historyOwner('shots')], ['shots', 'shots']);
  const p = project();
  p.shots = [shot('a', 's1'), shot('b', 's1'), shot('c', 'gone')];
  eq('status bar', workspaceStatus('shots', p, getScenes(p.blocks, p.sceneLock)), '3 záběry · 1 z 3 scén se záběry · 1 bez scény');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
