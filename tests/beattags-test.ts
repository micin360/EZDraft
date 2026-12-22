// Tags of Beat Board cards (#256, D-143): validation, logic (further lines, characters and places, story
// value, structural role), deleting cards and lines, Zpět / Znovu, the shared document (also with the app
// before it, frozen in tests/fixtures/*-v6), file merges, the write level and nothing lost after a restart.
import * as Y from 'yjs';
import { cardEntities, editTags, extraLines, hasLine, nextValue, roleLabel, setEntity, setExtraLine, setRole, setValue, tagsOf, tagsText, valueLabel, valueSign } from '../src/beattags';
import { deleteBeats, newBeat, removeLane } from '../src/story';
import { applyEntries, boardEntries, BoardHistory, canvasKey } from '../src/boardhistory';
import { SyncEngine, projectEntries, stableStringify } from '../src/cloud/engine';
import { SyncEngine as EngineV6 } from './fixtures/engine-v6';
import * as v6 from './fixtures/types-v6';
import * as caps6 from './fixtures/caps-v6';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, contentLevel, copyRev, droppedParts, nextRev } from '../src/caps';
import { olderNoticeText } from '../src/notices';
import { BeatBoardData, BibleEntity, cleanTags, emptyBoard, newProject, normalizeProject, Project, STORY_ROLES, TAG_ENTITIES_MAX, TAG_LINES_MAX, TAGS_LEVEL } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Lanes lane1 (A-linka), lane2 (B-linka), lane3 (Postavy). */
const board = (): BeatBoardData => emptyBoard();
const ent = (id: string, kind: BibleEntity['kind'], name: string): BibleEntity => ({ id, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0 });
const BIBLE = [ent('anna', 'character', 'Anna'), ent('petr', 'character', 'Petr'), ent('byt', 'location', 'Byt'), ent('noz', 'prop', 'Nůž')];

// ---- validation
{
  eq('cleanTags: all fields valid', cleanTags({ l: ['lane2'], e: ['anna'], v: '+', r: 'midpoint' }), { l: ['lane2'], e: ['anna'], v: '+', r: 'midpoint' });
  eq('cleanTags: the three values, nothing else', ['+', '-', '+-', 1, '±', 'x'].map((v) => cleanTags({ v })?.v ?? null), ['+', '-', '+-', null, null, null]);
  eq('cleanTags: duplicates, non-strings, too long and unsafe ids left out', cleanTags({ l: ['a', 'a', 3, '', 'x'.repeat(65), '__proto__', 'b'] }), { l: ['a', 'b'] });
  eq('cleanTags: a well-formed unknown role kept (a newer app), a broken one left out', [cleanTags({ r: 'pinch-1' })?.r, cleanTags({ r: 'Střed' }), cleanTags({ r: 'x'.repeat(40) })], ['pinch-1', null, null]);
  eq('cleanTags: empty / broken -> null (never stored)', [cleanTags({}), cleanTags({ l: [], e: [] }), cleanTags(null), cleanTags([1]), cleanTags('x')], [null, null, null, null, null]);
  const many = Array.from({ length: 500 }, (_, i) => `i${i}`);
  eq('cleanTags: limits of lines and entities', [cleanTags({ l: many })!.l!.length, cleanTags({ e: many })!.e!.length], [TAG_LINES_MAX, TAG_ENTITIES_MAX]);
  eq('cleanTags is idempotent', JSON.stringify(cleanTags(cleanTags({ l: ['a', 'a'], e: ['x'], v: '-', r: 'climax' }))), JSON.stringify(cleanTags({ l: ['a'], e: ['x'], v: '-', r: 'climax' })));
  const raw = (tags: unknown) => {
    const b = { ...emptyBoard(), beats: [{ id: 'c1', title: '', text: '', color: '', laneId: 'lane1', start: 0, length: 4, comments: [] }], canvas: { tags } };
    return { blocks: [], beatBoard: b };
  };
  eq('missing section = unknown (a file of an older app)', 'tags' in normalizeProject({ blocks: [], beatBoard: { ...emptyBoard(), canvas: {} } }).beatBoard.canvas, false);
  eq('empty section = known', normalizeProject(raw({})).beatBoard.canvas.tags, {});
  eq('a new project knows the section', newProject([]).beatBoard.canvas.tags, {});
  eq('tags of a card that is gone, unsafe keys and empty records left out locally', normalizeProject(raw({ c1: { v: '+' }, gone: { v: '-' }, constructor: { v: '+' }, c2: {} })).beatBoard.canvas.tags, { c1: { v: '+' } });
  eq('roles: eight, distinct keys', [STORY_ROLES.length, new Set(STORY_ROLES.map((r) => r.id)).size], [8, 8]);
}

// ---- further lines
{
  const b = board();
  const c = newBeat(b, 'lane1', 1);
  eq('the main line is never a further one', [setExtraLine(b, c.id, 'lane1', true), tagsOf(b, c.id)], [false, undefined]);
  eq('a further line added', [setExtraLine(b, c.id, 'lane2', true), tagsOf(b, c.id)], [true, { l: ['lane2'] }]);
  eq('added again: no change', setExtraLine(b, c.id, 'lane2', true), false);
  eq('a line that does not exist: no change', setExtraLine(b, c.id, 'nope', true), false);
  setExtraLine(b, c.id, 'lane3', true);
  eq('extraLines in tag order; hasLine for main and further lines', [extraLines(b, c).map((l) => l.id), hasLine(b, c, 'lane1'), hasLine(b, c, 'lane3')], [['lane2', 'lane3'], true, true]);
  // The card moved into one of its further lines: shown once, as the main line.
  c.laneId = 'lane2';
  eq('a further line that became the main one is not shown twice', extraLines(b, c).map((l) => l.id), ['lane3']);
  c.laneId = 'lane1';
  eq('removed', [setExtraLine(b, c.id, 'lane2', false), tagsOf(b, c.id)], [true, { l: ['lane3'] }]);
  setExtraLine(b, c.id, 'lane3', false);
  eq('the last tag removed: no record', b.canvas.tags && c.id in b.canvas.tags, false);
  // Deleting a line with „move to X“: the line becomes X's alias (D-132) – a tag naming it resolves to X.
  setExtraLine(b, c.id, 'lane2', true);
  const d = newBeat(b, 'lane3', 2);
  setExtraLine(b, d.id, 'lane2', true);
  removeLane(b, 'lane2', 'lane3');
  eq('line deleted with its cards moved: the tag resolves to the target (d: target is its main line)', [extraLines(b, c).map((l) => l.id), extraLines(b, d).map((l) => l.id), hasLine(b, c, 'lane3')], [['lane3'], [], true]);
  eq('… the data is not rewritten (an undo brings the line back as it was)', tagsOf(b, c.id), { l: ['lane2'] });
  eq('adding the target then replaces the alias key (one line, one key)', [setExtraLine(b, c.id, 'lane3', true), tagsOf(b, c.id)], [false, { l: ['lane2'] }]);
  setExtraLine(b, c.id, 'lane3', false);
  eq('removing the target removes the alias key', tagsOf(b, c.id), undefined);
  // A line deleted without a target: the tag shows nothing.
  const e = board();
  const x = newBeat(e, 'lane1', 0);
  setExtraLine(e, x.id, 'lane2', true);
  removeLane(e, 'lane2', null);
  eq('line deleted with its cards: the tag of another card shows nothing', extraLines(e, x), []);
}

// ---- characters and places, value, role
{
  const b = board();
  const c = newBeat(b, 'lane1', 1);
  setEntity(b, c.id, 'petr', true);
  setEntity(b, c.id, 'byt', true);
  setEntity(b, c.id, 'gone', true);
  setEntity(b, c.id, 'noz', true);
  eq('cardEntities: characters and places that exist, in tag order (props and missing ones left out)', cardEntities(b, c, BIBLE).map((x) => x.id), ['petr', 'byt']);
  eq('an entity removed', [setEntity(b, c.id, 'byt', false), tagsOf(b, c.id)?.e], [true, ['petr', 'gone', 'noz']]);
  eq('an unsafe entity id refused', setEntity(b, c.id, '__proto__', true), false);
  eq('value: set, the same again = no change, none', [setValue(b, c.id, '-'), setValue(b, c.id, '-'), tagsOf(b, c.id)?.v, setValue(b, c.id, ''), tagsOf(b, c.id)?.v], [true, false, '-', true, undefined]);
  eq('the key H goes none -> + -> − -> ± -> none; Shift+H back', [nextValue(undefined), nextValue('+'), nextValue('-'), nextValue('+-'), nextValue(undefined, -1), nextValue('+', -1)], ['+', '-', '+-', '', '+-', '']);
  eq('signs and words', [valueSign('+'), valueSign('-'), valueSign('+-'), valueSign(''), valueLabel('+-'), valueLabel(undefined)], ['+', '\u2212', '\u00b1', '', 'hodnota ± (smíšená)', '']);
  eq('role: set and none', [setRole(b, c.id, 'climax'), tagsOf(b, c.id)?.r, roleLabel('climax'), roleLabel('pinch-1'), roleLabel(undefined)], [true, 'climax', 'Vyvrcholení', 'Jiná role', '']);
  setValue(b, c.id, '+-');
  setExtraLine(b, c.id, 'lane2', true);
  eq('tagsText: what the card says', tagsText(b, c, BIBLE), 'role Vyvrcholení; hodnota ± (smíšená); další linky B-linka; postavy Petr');
  // The same tags in another key order (a record put back by Zpět): no change, no step.
  b.canvas.tags![c.id] = { v: '+-', l: ['lane2'], r: 'climax', e: ['petr', 'gone', 'noz'] };
  eq('the same tags in another key order: no change', setRole(b, c.id, 'climax'), false);
  eq('a card that does not exist: nothing written', [editTags(b, 'nope', (t) => (t.v = '+')), tagsOf(b, 'nope')], [false, undefined]);
  // Deleting the card takes its tags along (also with the canvas' other parts).
  deleteBeats(b, [c.id]);
  eq('a deleted card takes its tags along', b.canvas.tags, {});
  // An unknown section (a file of an older app): a deletion keeps it unknown.
  const u = board();
  const y = newBeat(u, 'lane1', 0);
  delete u.canvas.tags;
  deleteBeats(u, [y.id]);
  eq('deleting a card keeps an unknown section unknown', 'tags' in u.canvas, false);
}

// ---- Zpět / Znovu
{
  const b = board();
  const c = newBeat(b, 'lane1', 1);
  const hist = new BoardHistory(100);
  hist.reset(boardEntries(b));
  const step = (fn: () => void) => {
    hist.record();
    fn();
    hist.commit(boardEntries(b));
  };
  step(() => setValue(b, c.id, '+'));
  step(() => setExtraLine(b, c.id, 'lane2', true));
  step(() => setEntity(b, c.id, 'anna', true));
  step(() => setRole(b, c.id, 'midpoint'));
  eq('four edits', tagsOf(b, c.id), { l: ['lane2'], e: ['anna'], v: '+', r: 'midpoint' });
  hist.undo(b);
  eq('undo: the role goes', tagsOf(b, c.id), { e: ['anna'], l: ['lane2'], v: '+' });
  hist.undo(b);
  hist.undo(b);
  hist.undo(b);
  eq('undo all: no record', b.canvas.tags && c.id in b.canvas.tags, false);
  hist.redo(b);
  hist.redo(b);
  eq('redo: value and line back', tagsOf(b, c.id), { l: ['lane2'], v: '+' });
  eq('tags are canvas entries (frozen while the canvas is locked, D-090)', [canvasKey(`tag:${c.id}`), canvasKey(`beat:${c.id}`)], [true, false]);
  // Undoing a card's creation is skipped when its tags changed since (D-057: nothing of a colleague lost).
  const b2 = board();
  const h2 = new BoardHistory(100);
  h2.reset(boardEntries(b2));
  h2.record();
  const n = newBeat(b2, 'lane1', 0);
  h2.commit(boardEntries(b2));
  // A colleague's tag arrives (not a step of this history).
  setValue(b2, n.id, '-');
  h2.absorb(boardEntries(b2));
  h2.undo(b2);
  eq('undoing the card is skipped when a colleague tagged it meanwhile', [b2.beats.length, tagsOf(b2, n.id)], [1, { v: '-' }]);
  const g = board();
  applyEntries(g, new Map([['tag:gone', JSON.stringify({ v: '+' })]]));
  const unk = board();
  delete unk.canvas.tags;
  applyEntries(unk, new Map([['tag:z', undefined]]));
  eq('applyEntries: not for a card that is gone; a removal keeps an unknown section unknown', [g.canvas.tags, 'tags' in unk.canvas], [{}, false]);
}

// ---- the shared document
const project = (): Project => {
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
  newBeat(p.beatBoard, 'lane1', 1, { id: 'c1' });
  newBeat(p.beatBoard, 'lane2', 3, { id: 'c2' });
  return p;
};
const items = (doc: Y.Doc) => Object.fromEntries([...doc.getMap<string>('btag').entries()].sort());
{
  const a = new SyncEngine();
  const pa = project();
  a.seed(pa);
  eq('seeded: the document at the format number (D-185)', a.doc.getMap('f').get('rw'), String(APP_LEVEL));
  setValue(pa.beatBoard, 'c1', '+');
  setEntity(pa.beatBoard, 'c1', 'anna', true);
  a.pushData(pa);
  eq('a card\'s tags are one item; the document\'s write level the format number (D-185)', [items(a.doc), a.doc.getMap('f').get('rw')], [{ c1: '{"e":["anna"],"v":"+"}' }, String(APP_LEVEL)]);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pb = b.read(project());
  eq('the other client reads them', pb.beatBoard.canvas.tags, { c1: { e: ['anna'], v: '+' } });
  // Concurrent edits of different cards both survive.
  setRole(pb.beatBoard, 'c2', 'climax');
  b.pushData(pb);
  setExtraLine(pa.beatBoard, 'c1', 'lane3', true);
  a.pushData(pa);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(pa);
  eq('concurrent edits of different cards: both kept, both clients the same', [ra.beatBoard.canvas.tags, stableStringify(b.read(pb).beatBoard.canvas.tags) === stableStringify(ra.beatBoard.canvas.tags)], [{ c1: { l: ['lane3'], e: ['anna'], v: '+' }, c2: { r: 'climax' } }, true]);
  // Deleting a card deletes its tags in the document.
  deleteBeats(ra.beatBoard, ['c2']);
  a.pushData(ra);
  eq('deleting a card deletes its tags from the document', Object.keys(items(a.doc)), ['c1']);
  // An unknown section (a file of an older app loaded) deletes nothing – except the tags of a card it deletes.
  const unk = a.read(ra);
  delete unk.beatBoard.canvas.tags;
  newBeat(unk.beatBoard, 'lane1', 5, { id: 'c3' });
  a.pushData(unk);
  eq('unknown section: nothing deleted', Object.keys(items(a.doc)), ['c1']);
  deleteBeats(unk.beatBoard, ['c1']);
  a.pushData(unk);
  eq('unknown section: a card it deletes takes its tags along', Object.keys(items(a.doc)), []);
}
// The app before (level 6): a document with tags is read-only for it.
{
  const a = new SyncEngine();
  const pa = project();
  a.seed(pa);
  setValue(pa.beatBoard, 'c1', '-');
  a.pushData(pa);
  const old = new EngineV6();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the app before sees a write level above its own (read-only, #140)', [old.writeLevel(), old.writeLevel() > caps6.APP_LEVEL], [APP_LEVEL, true]);
  // Even if it wrote (it may not): editing the card never touches its tag item.
  const po = old.read(v6.newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]));
  po.beatBoard.beats.find((x) => x.id === 'c1')!.title = 'Přejmenovaná';
  old.pushData(po);
  eq('an older client rewriting the card leaves the tag item alone', items(old.doc), { c1: '{"v":"-"}' });
}

// ---- files: merge, write level, older apps
{
  const base = normalizeProject(clone(project()));
  base.rev = { updatedAt: 1, version: 1, lv: 7, rw: 5 };
  const local = clone(base);
  const remote = clone(base);
  setValue(local.beatBoard, 'c1', '+');
  setEntity(remote.beatBoard, 'c1', 'anna', true);
  setRole(remote.beatBoard, 'c2', 'setup');
  remote.rev = { updatedAt: 2, version: 2, lv: 7, rw: 5 };
  const m = merge3(base, local, remote).project;
  eq('merge: different fields of one card and another card all kept; written at the format number', [m.beatBoard.canvas.tags, m.rev?.rw], [{ c1: { e: ['anna'], v: '+' }, c2: { r: 'setup' } }, APP_LEVEL]);
  // The same field on both sides: the local one, silently (no conflict record).
  const l2 = clone(m);
  const r2 = clone(m);
  setValue(l2.beatBoard, 'c1', '-');
  setValue(r2.beatBoard, 'c1', '+-');
  r2.rev = { ...r2.rev!, version: 9, updatedAt: 9 };
  const mr = merge3(clone(m), l2, r2);
  eq('merge: the same field on both sides -> the local one, nothing reported', [mr.project.beatBoard.canvas.tags!.c1.v, mr.report.found.filter((c) => c.place?.col === 'btag').length], ['-', 0]);
  // Lists are sets (G4): characters added on both sides both kept; a removal holds where the other side kept the item.
  const l3 = clone(m);
  const r3 = clone(m);
  setEntity(l3.beatBoard, 'c1', 'petr', true);
  setEntity(r3.beatBoard, 'c1', 'byt', true);
  setEntity(r3.beatBoard, 'c1', 'anna', false);
  setExtraLine(r3.beatBoard, 'c2', 'lane3', true);
  r3.rev = { ...r3.rev!, version: 10, updatedAt: 10 };
  const mm3 = merge3(clone(m), l3, r3);
  const m3 = mm3.project.beatBoard.canvas.tags!;
  eq('merge: characters added on both sides united, a removal on one side kept, nothing reported', [[...m3.c1.e!].sort(), m3.c2.l, mm3.report.found.filter((c) => c.place?.col === 'btag').length], [['byt', 'petr'], ['lane3'], 0]);
  // The other side saved without the section (an older app): nothing of ours is lost.
  const older = clone(m);
  delete (older.beatBoard.canvas as { tags?: unknown }).tags;
  older.rev = { updatedAt: 5, version: 5, lv: 6, rw: 6 };
  eq('merge: the other side without the section keeps ours', merge3(m, m, older).project.beatBoard.canvas.tags, m.beatBoard.canvas.tags);
  const none = clone(base);
  delete (none.beatBoard.canvas as { tags?: unknown }).tags;
  eq('merge: a section neither side knows stays unknown', 'tags' in merge3(none, none, clone(none)).project.beatBoard.canvas, false);
  eq('merge: merging the result again changes nothing', stableStringify(projectEntries(merge3(m, m, m).project)) === stableStringify(projectEntries(m)), true);
  const saved = JSON.stringify({ ...m, rev: nextRev(m) });
  eq('a saved project with tags: the format number, read-only for the app before', [JSON.parse(saved).rev.rw, caps6.tooNewJson(saved), contentLevel(m), APP_LEVEL >= TAGS_LEVEL, TAGS_LEVEL], [APP_LEVEL, true, APP_LEVEL, true, 7]);
  const plain = JSON.stringify({ ...base, rev: nextRev(base) });
  eq('without tags: the format number too – read-only for the app before (D-185)', [JSON.parse(plain).rev.rw, caps6.tooNewJson(plain)], [APP_LEVEL, true]);
  const copy = JSON.stringify({ ...m, rev: copyRev(m) });
  eq('a copy (download, conflict copy, version) with tags: read-only for the app before', caps6.tooNewJson(copy), true);
  // An older app saved the project since: the tags are named in the notice (D-114).
  const lost = droppedParts(JSON.stringify(m), JSON.stringify(older));
  eq('an older app dropped the section: named in the notice', [lost, olderNoticeText('local:x', lost).includes('linky, postavy a hodnoty kartiček')], [['tags'], true]);
}

// ---- nothing lost after a restart: the saved file (JSON) read again = the same tags
{
  const p = project();
  setValue(p.beatBoard, 'c1', '+-');
  setRole(p.beatBoard, 'c1', 'turn2');
  setExtraLine(p.beatBoard, 'c1', 'lane3', true);
  setEntity(p.beatBoard, 'c2', 'byt', true);
  const file = JSON.stringify({ ...p, rev: nextRev(p) });
  const back = normalizeProject(JSON.parse(file));
  eq('saved and opened again: the tags are there, the same', back.beatBoard.canvas.tags, { c1: { l: ['lane3'], v: '+-', r: 'turn2' }, c2: { e: ['byt'] } });
  eq('… and the project stays at the format number', back.rev?.rw, APP_LEVEL);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
