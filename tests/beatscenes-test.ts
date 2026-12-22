// Cards and the script (Beat Board stage 3, D-110 / D-112): logic, validation, sync, history, merge.
import * as Y from 'yjs';
import { cpuMs } from './cputime';
import {
  addMoreScene,
  beatsOfScene,
  bibleCharacterOf,
  beatsWithCharacter,
  cardsForScenes,
  charactersOfBeat,
  coverage,
  dimReason,
  highlightSet,
  moreScenes,
  namesOfCharacter,
  removeMoreScene,
  sceneLabelOf,
  scenesOfBeat,
  setMainScene,
  setMoreScenes,
} from '../src/beatscenes';
import { addLink } from '../src/links';
import { setEntity } from '../src/beattags';
import type { BibleEntity } from '../src/types';
import { deleteBeats, newBeat, scriptTimeline, setCardTypes, totalLength } from '../src/story';
import { BeatBoardData, cleanSceneList, emptyBoard, newProject, normalizeProject, Project, SCENE_LIST_MAX } from '../src/types';
import type { SceneInfo } from '../src/scenes';
import { applyEntries, boardEntries, BoardHistory, canvasKey } from '../src/boardhistory';
import { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** A board with three cards A (1 min), B (5 min), C (9 min). */
function board(): { b: BeatBoardData; A: string; B: string; C: string } {
  const b = emptyBoard();
  const A = newBeat(b, 'lane1', 1, { title: 'A' }).id;
  const B = newBeat(b, 'lane1', 5, { title: 'B' }).id;
  const C = newBeat(b, 'lane2', 9, { title: 'C' }).id;
  return { b, A, B, C };
}
const scene = (id: string, label: string, index: number): SceneInfo =>
  ({ index, number: index + 1, label, id, heading: `INT. ${id.toUpperCase()} - DEN`, start: 0, end: 0, location: '', time: '', characters: [], synopsis: '', preview: '' }) as unknown as SceneInfo;
const beatOf = (b: BeatBoardData, id: string) => b.beats.find((x) => x.id === id)!;

// ------------------------------------------------------------------ logic
{
  const { b, A, B, C } = board();
  eq('a card without scenes', [scenesOfBeat(b, beatOf(b, A)), moreScenes(b, A)], [[], []]);
  eq('add: the first scene becomes the main one (Beat.sceneId)', [addMoreScene(b, A, 's1'), beatOf(b, A).sceneId, 'A' in (b.canvas.scenes ?? {})], [true, 's1', false]);
  eq('add: further scenes go to the canvas section', [addMoreScene(b, A, 's3'), addMoreScene(b, A, 's5'), b.canvas.scenes![A]], [true, true, ['s3', 's5']]);
  eq('add: the main scene again or a repeat -> refused', [addMoreScene(b, A, 's1'), addMoreScene(b, A, 's3'), addMoreScene(b, A, ''), addMoreScene(b, 'nope', 's9')], [false, false, false, false]);
  eq('every scene of a card: the main one first', scenesOfBeat(b, beatOf(b, A)), ['s1', 's3', 's5']);
  // A list that holds the main scene too (e.g. from a colleague) shows it once.
  b.canvas.scenes![B] = ['s2', 's1'];
  beatOf(b, B).sceneId = 's2';
  eq('the main scene in the list is shown once', [scenesOfBeat(b, beatOf(b, B)), moreScenes(b, B)], [['s2', 's1'], ['s1']]);
  eq('set: the main scene and repeats are dropped', [setMoreScenes(b, B, ['s2', 's4', 's4', '']), b.canvas.scenes![B]], [true, ['s4']]);
  eq('set: an empty list removes the entry', [setMoreScenes(b, B, []), B in b.canvas.scenes!], [true, false]);
  eq('set: a missing card -> false', setMoreScenes(b, 'nope', ['s1']), false);
  eq('remove: a further scene', [removeMoreScene(b, A, 's3'), b.canvas.scenes![A]], [true, ['s5']]);
  eq('remove: not a further scene -> false', [removeMoreScene(b, A, 's1'), removeMoreScene(b, A, 'zz')], [false, false]);
  eq('remove: the last one removes the entry', [removeMoreScene(b, A, 's5'), A in b.canvas.scenes!], [true, false]);
  // An unknown section (a file of an older version) becomes known only by an addition.
  delete b.canvas.scenes;
  eq('unknown section: reading and removing keep it unknown', [moreScenes(b, A), removeMoreScene(b, A, 's1'), setMoreScenes(b, A, []), b.canvas.scenes], [[], false, true, undefined]);
  eq('unknown section: an addition makes it known', [addMoreScene(b, A, 's7'), b.canvas.scenes], [true, { [A]: ['s7'] }]);
  // The limit validation keeps: no 51st further scene (it would be lost on the next load).
  {
    const { b: q, A: a } = board();
    addMoreScene(q, a, 'main');
    for (let i = 0; i < SCENE_LIST_MAX; i++) addMoreScene(q, a, `m${i}`);
    eq('limit: 50 further scenes, the 51st refused', [addMoreScene(q, a, 'over'), q.canvas.scenes![a].length], [false, SCENE_LIST_MAX]);
    eq('limit: set with more than 50 refused, the list unchanged', [setMoreScenes(q, a, Array.from({ length: SCENE_LIST_MAX + 1 }, (_, i) => `n${i}`)), q.canvas.scenes![a][0]], [false, 'm0']);
    const p = newProject();
    p.beatBoard = q;
    eq('limit: what is in memory survives a save and load', normalizeProject(JSON.parse(JSON.stringify(p))).beatBoard.canvas.scenes, q.canvas.scenes);
  }

  // Cards of a scene, in story order (C before A when C starts earlier).
  beatOf(b, C).sceneId = 's7';
  beatOf(b, C).start = 0;
  eq('cards of a scene: main and further, in story order', beatsOfScene(b, 's7').map((x) => x.id), [C, A]);
  eq('cards of a scene: none', beatsOfScene(b, 'zz'), []);

  // Labels: only scenes that exist, in the card's order.
  const labels = new Map([['s1', '1'], ['s7', '5']]);
  eq('label: "Sc. 1, 5" (deleted scenes left out)', sceneLabelOf(b, beatOf(b, A), labels), 'Sc. 1, 5');
  eq('label: no existing scene -> empty', sceneLabelOf(b, beatOf(b, B), labels), '');
}

// ------------------------------------------------------------------ main scene (owner's decision 2026-12-16)
{
  const { b, A, B } = board();
  addMoreScene(b, A, 's1');
  addMoreScene(b, A, 's2');
  addMoreScene(b, A, 's3');
  const before = clone(b.canvas.scenes);
  setMainScene(b, beatOf(b, A), '');
  eq('main unlinked: the first further scene becomes main, shown once, the canvas untouched', [beatOf(b, A).sceneId, scenesOfBeat(b, beatOf(b, A)), moreScenes(b, A), b.canvas.scenes], ['s2', ['s2', 's3'], ['s3'], before]);
  eq('main unlinked: the label follows', sceneLabelOf(b, beatOf(b, A), new Map([['s2', '2'], ['s3', '3']])), 'Sc. 2, 3');
  setMainScene(b, beatOf(b, A), 's9');
  eq('main changed: the former main further scene is further again', [beatOf(b, A).sceneId, moreScenes(b, A)], ['s9', ['s2', 's3']]);
  setMainScene(b, beatOf(b, A), 's3');
  eq('main set to a further scene: shown once', scenesOfBeat(b, beatOf(b, A)), ['s3', 's2']);
  addMoreScene(b, B, 's5');
  setMainScene(b, beatOf(b, B), '');
  eq('main unlinked without further scenes: no scene', 'sceneId' in beatOf(b, B), false);
}

// ------------------------------------------------------------------ coverage
{
  const { b, A, B, C } = board();
  setCardTypes(b, [A, B], 'scene');
  setCardTypes(b, [C], 'note');
  beatOf(b, B).sceneId = 'gone'; // a scene deleted from the script meanwhile
  const scenes = [scene('s1', '1', 0), scene('s2', '2', 1), scene('s3', '3', 2)];
  addMoreScene(b, C, 's2'); // a note card covers s2 (its main scene)
  const cov = coverage(b, scenes);
  eq('coverage: "scene" cards without an existing scene (deleted scene counts as none)', cov.cards.map((x) => x.id), [A, B]);
  const D = newBeat(b, 'lane1', 3, { title: 'D' }).id;
  const E = newBeat(b, 'lane1', 4, { title: 'E' }).id;
  setCardTypes(b, [D], 'note');
  setCardTypes(b, [E], 'turn');
  eq('coverage: notes and turns without a scene are left out', coverage(b, scenes).cards.map((x) => x.id), [A, B]);
  eq('coverage: scenes without a card', cov.scenes.map((s) => s.id), ['s1', 's3']);
  addMoreScene(b, B, 's3');
  eq('coverage: a further scene that exists covers the card and the scene', [coverage(b, scenes).cards.map((x) => x.id), coverage(b, scenes).scenes.map((s) => s.id)], [[A], ['s1']]);
}

// ------------------------------------------------------------------ deleting cards
{
  const { b, A, B } = board();
  addMoreScene(b, A, 's1');
  addMoreScene(b, A, 's2');
  addMoreScene(b, B, 's1');
  addMoreScene(b, B, 's3');
  deleteBeats(b, [A]);
  eq('delete: the card takes its scenes along, other cards keep theirs', b.canvas.scenes, { [B]: ['s3'] });
}

// ------------------------------------------------------------------ validation (file / collaborators)
const project = (): Project => {
  const p = newProject();
  p.beatBoard = board().b;
  return p;
};
{
  const p = project();
  const [A, B, C] = p.beatBoard.beats.map((x) => x.id);
  const raw = clone(p) as unknown as { beatBoard: { canvas: { scenes: unknown } } };
  raw.beatBoard.canvas.scenes = {
    [A]: ['s1', 's1', 's2', 7, '', 'x'.repeat(65)],
    [B]: [],
    [C]: 'not a list',
    ghost: ['s1'],
  };
  const json = JSON.stringify(raw).replace('"ghost":', `"__proto__":["s9"],"constructor":["s9"],"ghost":`);
  const n = normalizeProject(JSON.parse(json));
  eq('validation: lists cleaned (repeats, non-strings, empty, too long), empty lists and missing cards dropped', n.beatBoard.canvas.scenes, { [A]: ['s1', 's2'] });
  eq('validation: prototype keys never become entries', [Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.scenes, '__proto__'), Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.scenes, 'constructor')], [false, false]);
  eq('validation: at most 50 scenes, the first ones', cleanSceneList(Array.from({ length: 80 }, (_, i) => `s${i}`)), Array.from({ length: 50 }, (_, i) => `s${i}`));
  eq('validation: repeats do not count towards the limit', cleanSceneList(['a', 'a', ...Array.from({ length: 60 }, (_, i) => `s${i}`)]).length, 50);
  const huge = Array.from({ length: 200_000 }, (_, i) => `s${i}`);
  // Ten runs, the limit per run: the processor time is counted in ticks of ~16 ms on Windows (#363).
  const t0 = cpuMs();
  for (let k = 0; k < 10; k++) cleanSceneList(huge);
  eq('validation: a huge list from a collaborator is cut quickly', (cpuMs() - t0) / 10 < 50, true);
  const none = clone(p) as unknown as { beatBoard: { canvas: Record<string, unknown> } };
  delete none.beatBoard.canvas.scenes;
  eq('validation: a file without the section -> it stays unknown', normalizeProject(JSON.parse(JSON.stringify(none))).beatBoard.canvas.scenes, undefined);
  eq('validation: a new project knows the section', newProject().beatBoard.canvas.scenes, {});
}

// ------------------------------------------------------------------ sync (Yjs)
function link(a: SyncEngine, b: SyncEngine) {
  const qa: Uint8Array[] = [];
  const qb: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qb.push(u));
  b.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qa.push(u));
  return () => {
    while (qa.length || qb.length) {
      for (const u of qa.splice(0)) Y.applyUpdate(a.doc, u, REMOTE_ORIGIN);
      for (const u of qb.splice(0)) Y.applyUpdate(b.doc, u, REMOTE_ORIGIN);
    }
  };
}
const keys = (e: SyncEngine) => [...e.doc.getMap<string>('bscn').keys()].sort();
{
  const p0 = project();
  const [A, B, C] = p0.beatBoard.beats.map((x) => x.id);
  p0.beatBoard.canvas.scenes = { [A]: ['s1', 's2'], [B]: ['s3'] };
  const a = new SyncEngine();
  const b = new SyncEngine();
  const s = link(a, b);
  a.seed(p0);
  s();
  eq('sync: stored as { s: list } per card', a.doc.getMap<string>('bscn').get(A), JSON.stringify({ s: ['s1', 's2'] }));
  const pb = b.read(clone(p0));
  eq('sync: the replica reads the scenes', pb.beatBoard.canvas.scenes, p0.beatBoard.canvas.scenes);
  // Concurrent: A gives C a scene, B changes the list of A -> both kept.
  const pa = a.read(clone(p0));
  setMoreScenes(pa.beatBoard, C, ['s9']);
  setMoreScenes(pb.beatBoard, A, ['s1']);
  a.pushData(pa);
  b.pushData(pb);
  s();
  const ra = a.read(clone(p0)).beatBoard.canvas.scenes!;
  const rb = b.read(clone(p0)).beatBoard.canvas.scenes!;
  eq('sync: concurrent edits converge, both kept', [JSON.stringify(ra) === JSON.stringify(rb), ra[A], ra[C]], [true, ['s1'], ['s9']]);

  // An unknown section (a file of an older version replayed) deletes nothing …
  const old = clone(a.read(clone(p0)));
  delete (old.beatBoard.canvas as { scenes?: unknown }).scenes;
  const before = keys(a);
  a.pushData(old);
  eq('sync: unknown section -> nothing deleted', keys(a), before);
  // … but a card it deletes takes its scenes along.
  const del = clone(old);
  deleteBeats(del.beatBoard, [A]);
  a.pushData(del);
  eq('sync: a card deleted from an unknown section takes its scenes along', [keys(a).includes(A), keys(a).length], [false, before.length - 1]);
  // A colleague's entry for a card this window never saw stays (orphan, hidden locally).
  a.doc.getMap<string>('bscn').set('ghost', JSON.stringify({ s: ['s1'] }));
  const r2 = a.read(clone(p0));
  eq('sync: an entry of a missing card is hidden locally', 'ghost' in r2.beatBoard.canvas.scenes!, false);
  a.pushData(r2);
  eq('sync: … and not deleted by a push', a.doc.getMap('bscn').has('ghost'), true);
  // A known, empty section deletes every entry of the cards it knows.
  const empty = clone(r2);
  empty.beatBoard.canvas.scenes = {};
  a.pushData(empty);
  eq('sync: known and empty -> entries deleted (the orphan stays)', keys(a), ['ghost']);
  // A document without the collection (an older version shared it) reads as known and empty.
  const fresh = new SyncEngine();
  const q = project();
  delete (q.beatBoard.canvas as { scenes?: unknown }).scenes;
  fresh.seed(q);
  eq('sync: no entries written for an unknown section', fresh.doc.getMap('bscn').size, 0);
  // A colleague's entry over the limit: read cut locally, a push writes nothing (the entry stays as it is).
  const c = new SyncEngine();
  const p1 = project();
  c.seed(p1);
  const A1 = p1.beatBoard.beats[0].id;
  const long = JSON.stringify({ s: Array.from({ length: 60 }, (_, i) => `x${i}`) });
  c.doc.getMap<string>('bscn').set(A1, long);
  const r3 = c.read(clone(p1));
  let writes = 0;
  c.doc.on('update', () => writes++);
  c.pushData(r3);
  // Broken entries from a collaborator: skipped when read, never rewritten or deleted by a push.
  const d = new SyncEngine();
  const p2 = project();
  d.seed(p2);
  const [A2, B2] = p2.beatBoard.beats.map((x) => x.id);
  const bm = d.doc.getMap<string>('bscn');
  d.doc.transact(() => {
    bm.set(A2, '{"s":"x"}');
    bm.set(B2, '{"s":[1,""]}');
    bm.set('nojson', 'nope');
    bm.set('__proto__', '{"s":["s1"]}');
  });
  const before2 = JSON.stringify([...bm.entries()].sort());
  const r4 = d.read(clone(p2));
  let w2 = 0;
  d.doc.on('update', () => w2++);
  d.pushData(r4);
  eq('sync: broken entries skipped locally, a push leaves them as they are', [r4.beatBoard.canvas.scenes, w2, JSON.stringify([...bm.entries()].sort()) === before2], [{}, 0, true]);
  eq('sync: an entry over the limit is read cut, a push leaves it unchanged', [r3.beatBoard.canvas.scenes![A1].length, writes, c.doc.getMap('bscn').get(A1) === long], [50, 0, true]);
}

// ------------------------------------------------------------------ history (D-057)
{
  const { b, A, B } = board();
  addMoreScene(b, A, 's1');
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const change = (f: () => void) => {
    h.record('');
    f();
    h.commit(boardEntries(b));
  };
  change(() => addMoreScene(b, A, 's2'));
  h.undo(b);
  eq('history: undo removes the further scene', A in (b.canvas.scenes ?? {}), false);
  h.redo(b);
  eq('history: redo brings it back', b.canvas.scenes![A], ['s2']);
  change(() => deleteBeats(b, [A]));
  eq('history: deleting the card removed its scenes', A in b.canvas.scenes!, false);
  h.undo(b);
  eq('history: undoing the deletion brings the card and its scenes back', [b.beats.some((x) => x.id === A), b.canvas.scenes![A]], [true, ['s2']]);
  // The canvas locked (D-090 (4)): a change of the scenes is refused, deleting a card stays undoable.
  const frozen = canvasKey; // what the Beat Board uses while the canvas is locked
  eq('locked canvas: positions, types, links and scenes frozen; cards not', ['pos:a', 'type:a', 'link:a', 'scn:a', 'beat:a', 'img:a'].map(frozen), [true, true, true, true, false, false]);
  change(() => addMoreScene(b, A, 's3'));
  eq('history: a change of the scenes is refused on the locked canvas', h.undo(b, frozen)?.refused, true);
  h.undo(b);
  change(() => deleteBeats(b, [A]));
  const r = h.undo(b, frozen);
  eq('history: undoing a deletion of a card takes its scenes along also when locked', [r?.refused ?? false, b.canvas.scenes![A]], [false, ['s2']]);
  // Scenes put back for a card a colleague deleted meanwhile are not restored.
  change(() => setMoreScenes(b, A, []));
  b.beats = b.beats.filter((x) => x.id !== A);
  h.undo(b);
  eq('history: scenes of a card deleted meanwhile are not put back', A in b.canvas.scenes!, false);
  // Undoing a card's creation is blocked when a colleague gave it scenes meanwhile (their work stays).
  {
    const { b: q } = board();
    const hq = new BoardHistory(100);
    hq.reset(boardEntries(q));
    hq.record('');
    const N = newBeat(q, 'lane1', 2, { title: 'N' }).id;
    hq.commit(boardEntries(q));
    q.canvas.scenes = { [N]: ['s2'] }; // the colleague's change
    hq.external(boardEntries(q), false);
    hq.undo(q);
    eq('history: a card the colleague gave scenes meanwhile is not removed by undo', [q.beats.some((x) => x.id === N), q.canvas.scenes![N]], [true, ['s2']]);
  }
  // applyEntries
  applyEntries(b, new Map([[`scn:${B}`, JSON.stringify(['s4'])], ['scn:__proto__', JSON.stringify(['s9'])], ['scn:ghost', JSON.stringify(['s9'])]]));
  eq('applyEntries: written for an existing card only, prototype key ignored', b.canvas.scenes, { [B]: ['s4'] });
  applyEntries(b, new Map([[`scn:${B}`, undefined]]));
  eq('applyEntries: removed', b.canvas.scenes, {});
  delete b.canvas.scenes;
  applyEntries(b, new Map([[`scn:${B}`, undefined]]));
  eq('applyEntries: a removal keeps an unknown section unknown', b.canvas.scenes, undefined);
}

// ------------------------------------------------------------------ 3-way merge of files
{
  const base = project();
  const [A, B, C] = base.beatBoard.beats.map((x) => x.id);
  base.beatBoard.canvas.scenes = { [A]: ['s1'] };
  const l = clone(base);
  const r = clone(base);
  setMoreScenes(l.beatBoard, B, ['s2']);
  setMoreScenes(r.beatBoard, A, ['s1', 's3']);
  const m = merge3(base, l, r).project;
  eq('merge: scenes from both sides', m.beatBoard.canvas.scenes, { [A]: ['s1', 's3'], [B]: ['s2'] });
  const l2 = clone(base);
  const r2 = clone(base);
  setMoreScenes(l2.beatBoard, C, ['s5']);
  setMoreScenes(r2.beatBoard, C, ['s6']);
  const m2 = merge3(base, l2, r2);
  eq('merge: the same card changed on both sides -> local, no conflict record', [m2.project.beatBoard.canvas.scenes![C], (m2.project.mergeConflicts ?? []).length], [['s5'], 0]);
  const old = (p: Project) => {
    const c = clone(p);
    delete (c.beatBoard.canvas as { scenes?: unknown }).scenes;
    return c;
  };
  eq('merge: no side knows the scenes -> they stay unknown', merge3(old(base), old(base), old(base)).project.beatBoard.canvas.scenes, undefined);
  eq('merge: one side unknown -> the known side kept', merge3(old(base), old(base), r).project.beatBoard.canvas.scenes, { [A]: ['s1', 's3'] });
  // The local file saved by an older version (no section), the other side changed it -> the change kept;
  // a card the local side deleted takes its scenes along.
  eq('merge: local unknown, remote changed -> remote', merge3(base, old(base), r).project.beatBoard.canvas.scenes, { [A]: ['s1', 's3'] });
  const ld = old(base);
  deleteBeats(ld.beatBoard, [A]);
  eq('merge: local unknown and the card deleted -> its scenes gone', merge3(base, ld, r).project.beatBoard.canvas.scenes, {});
}

// ------------------------------------------------------------------ cards for scenes without one (#157)
{
  const sc = (id: string, i: number, location = '', synopsis = ''): SceneInfo => ({ ...scene(id, String(i + 1), i), location, synopsis }) as SceneInfo;
  // Ten scenes evenly along a 100 min timeline (spans as scriptTimeline gives them).
  const scenes = Array.from({ length: 10 }, (_, i) => sc('s' + i, i, i === 2 ? '' : 'MÍSTO ' + i, i === 1 ? 'Synopse' : ''));
  const spans = scenes.map((_, i) => ({ start: i * 10, length: 10 }));
  const pick = (cs: ReturnType<typeof cardsForScenes>) => cs.map((c) => [c.sceneId, c.start, c.length]);

  const empty = emptyBoard();
  const total = totalLength(empty);
  eq('cards: total of the default board', total, 100);
  const all = cardsForScenes(empty, scenes, spans, total);
  eq('cards: no card at all -> the script positions', pick(all), scenes.map((s, i) => [s.id, i * 10, 10]));
  eq('cards: title = location, else the heading; text = synopsis', [all[0].title, all[2].title, all[1].text, all[0].text], ['MÍSTO 0', 'INT. S2 - DEN', 'Synopse', '']);

  // Covered: s3 by a card at 40, s6 by a card at 50 (further scene), s7 by a card at 80.
  const b = emptyBoard();
  newBeat(b, 'lane1', 40, { sceneId: 's3' });
  const x = newBeat(b, 'lane2', 50, { sceneId: 'zz' });
  addMoreScene(b, x.id, 's6');
  newBeat(b, 'lane1', 80, { sceneId: 's7' });
  const cs = cardsForScenes(b, scenes, spans, total);
  eq('cards: only uncovered scenes, in script order', cs.map((c) => c.sceneId), ['s0', 's1', 's2', 's4', 's5', 's8', 's9']);
  // s0–s2 before the card of s3 (0..40, scenes at 0/10/20 of 30), s4–s5 between 40 and 50 (u = 1/3, 2/3),
  // s8–s9 between 80 and the end (u = 1/3, 2/3 of 70..100).
  eq('cards: times between the neighbouring cards', pick(cs), [
    ['s0', 0, 10],
    ['s1', 13.33, 10],
    ['s2', 26.67, 10],
    ['s4', 43.33, 3.34],
    ['s5', 46.67, 3.33],
    ['s8', 86.67, 6.66],
    ['s9', 93.33, 6.67],
  ]);
  eq('cards: nothing written', b.beats.length, 3);
  const ordered = cs.every((c, i) => i === 0 || c.start > cs[i - 1].start);
  eq('cards: strictly increasing times', ordered, true);

  // Neighbours out of order (the card of a later scene lies earlier): right after the previous card.
  const o = emptyBoard();
  newBeat(o, 'lane1', 60, { sceneId: 's3' });
  newBeat(o, 'lane1', 20, { sceneId: 's6' });
  const oc = cardsForScenes(o, scenes, spans, total).filter((c) => c.sceneId === 's4' || c.sceneId === 's5');
  eq('cards: neighbours out of order -> after the previous card', pick(oc), [['s4', 60.01, 0.5], ['s5', 60.02, 0.5]]);

  // Neighbours at the same time.
  const same = emptyBoard();
  newBeat(same, 'lane1', 30, { sceneId: 's3' });
  newBeat(same, 'lane1', 30, { sceneId: 's5' });
  eq('cards: neighbours at the same time', pick(cardsForScenes(same, scenes, spans, total).filter((c) => c.sceneId === 's4')), [['s4', 30.01, 0.5]]);

  // A covered last card at the very end: new cards stay within the timeline.
  const end = emptyBoard();
  newBeat(end, 'lane1', 99.99, { sceneId: 's7' });
  const ec = cardsForScenes(end, scenes, spans, total).filter((c) => c.sceneId === 's8' || c.sceneId === 's9');
  eq('cards: never beyond the timeline, never before the previous card', pick(ec), [['s8', 99.99, 0.5], ['s9', 99.99, 0.5]]);
  // No room before the next card: pulled back before it, 0.01 apart (too little room -> ties the previous card).
  const tight = emptyBoard();
  newBeat(tight, 'lane1', 40, { sceneId: 's3' });
  newBeat(tight, 'lane1', 40.02, { sceneId: 's6' });
  eq('cards: no room between two cards -> pulled back before the next one (may tie the previous card)', pick(cardsForScenes(tight, scenes, spans, total).filter((c) => c.sceneId === 's4' || c.sceneId === 's5')), [['s4', 40, 0.5], ['s5', 40.01, 0.5]]);
  // Three scenes in a gap of 0.02 min: none goes before the previous card.
  const t3 = emptyBoard();
  newBeat(t3, 'lane1', 40, { sceneId: 's3' });
  newBeat(t3, 'lane1', 40.02, { sceneId: 's7' });
  eq('cards: no room for three -> never before the previous card', pick(cardsForScenes(t3, scenes, spans, total).filter((c) => ['s4', 's5', 's6'].includes(c.sceneId))), [['s4', 40, 0.5], ['s5', 40, 0.5], ['s6', 40.01, 0.5]]);
  // The next card right at the start: the cards before it stay at 0.
  const t0 = emptyBoard();
  newBeat(t0, 'lane1', 0.01, { sceneId: 's3' });
  eq('cards: next card near the start -> not below 0', pick(cardsForScenes(t0, scenes, spans, total).filter((c) => ['s0', 's1', 's2'].includes(c.sceneId))), [['s0', 0, 0.5], ['s1', 0, 0.5], ['s2', 0, 0.5]]);
  // Scenes of no length (all spans at one place): still strictly in order.
  const flat = scenes.map(() => ({ start: 0, length: 0 }));
  eq('cards: zero-length scenes, no card -> 0.01 apart', pick(cardsForScenes(emptyBoard(), scenes.slice(0, 3), flat.slice(0, 3), total)), [['s0', 0, 0.5], ['s1', 0.01, 0.5], ['s2', 0.02, 0.5]]);
  // Neighbours in the script at one place (s1 == s0): evenly spread between their cards.
  const ev = emptyBoard();
  newBeat(ev, 'lane1', 10, { sceneId: 's3' });
  newBeat(ev, 'lane1', 40, { sceneId: 's6' });
  eq('cards: neighbours at one script place -> evenly spread', pick(cardsForScenes(ev, scenes, flat, total).filter((c) => c.sceneId === 's4' || c.sceneId === 's5')), [['s4', 20, 0.5], ['s5', 30, 0.5]]);
  // The previous scene of no length: the next card goes right after its card, not onto it.
  const z = emptyBoard();
  newBeat(z, 'lane1', 30, { sceneId: 's3' });
  newBeat(z, 'lane1', 60, { sceneId: 's6' });
  const zs = spans.map((x, i) => (i === 3 || i === 4 ? { start: 30, length: 0 } : x));
  eq('cards: next to a scene of no length -> after its card', pick(cardsForScenes(z, scenes, zs, total).filter((c) => c.sceneId === 's4')), [['s4', 30.01, 0.5]]);
  // A neighbour card beyond the timeline: the new cards stay on it.
  const far = emptyBoard();
  newBeat(far, 'lane1', 150, { sceneId: 's7' });
  eq('cards: previous card beyond the timeline -> new ones at its end, in order', pick(cardsForScenes(far, scenes, spans, total).filter((c) => c.sceneId === 's8' || c.sceneId === 's9')), [['s8', 99.98, 0.5], ['s9', 99.99, 0.5]]);
  // Any card type covers a scene and anchors it; several cards of a scene -> the earliest one.
  const kinds = emptyBoard();
  const note = newBeat(kinds, 'lane2', 30, { sceneId: 's3' });
  setCardTypes(kinds, [note.id], 'note');
  newBeat(kinds, 'lane1', 70, { sceneId: 's5' });
  newBeat(kinds, 'lane1', 50, { sceneId: 's5' });
  const kc = cardsForScenes(kinds, scenes, spans, total);
  eq('cards: a note covers its scene', kc.some((c) => c.sceneId === 's3'), false);
  eq('cards: the earliest card of a scene is its anchor', pick(kc.filter((c) => c.sceneId === 's4')), [['s4', 40, 10]]);

  // Everything covered / no scenes.
  const full = emptyBoard();
  scenes.forEach((s, i) => newBeat(full, 'lane1', i * 10, { sceneId: s.id }));
  eq('cards: all covered -> none', cardsForScenes(full, scenes, spans, total), []);
  eq('cards: no scenes -> none', cardsForScenes(empty, [], [], total), []);

  // With the real script timeline (an empty / short script): positions inside the timeline.
  const blocks = [
    { id: 'h1', type: 'scene', text: 'INT. A - DEN' },
    { id: 'a1', type: 'action', text: 'Něco.' },
    { id: 'h2', type: 'scene', text: 'EXT. B - NOC' },
  ] as unknown as Parameters<typeof scriptTimeline>[0];
  const real = [
    { ...sc('h1', 0, 'A'), start: 0, end: 2 },
    { ...sc('h2', 1, 'B'), start: 2, end: 3 },
  ] as SceneInfo[];
  const rc = cardsForScenes(empty, real, scriptTimeline(blocks, real, 'a4', total), total);
  eq('cards: real script spans -> two cards in order within the timeline', [rc.length, rc[0].start, rc[1].start > rc[0].start, rc[1].start < 100], [2, 0, true, true]);
}

// ------------------------------------------------------------------ characters of a card (#165)
{
  const { b, A, B, C } = board();
  const who = (id: string, label: string, i: number, characters: string[]) => ({ ...scene(id, label, i), characters }) as SceneInfo;
  const scenes = [who('s1', '1', 0, ['JANA', 'PETR']), who('s2', '2', 1, ['PETR']), who('s3', '3', 2, ['ADAM']), who('s4', '4', 3, [])];
  beatOf(b, A).sceneId = 's1';
  setMoreScenes(b, A, ['s2', 'gone']);
  beatOf(b, B).sceneId = 'gone';
  beatOf(b, C).sceneId = 's4';
  eq('characters: from all scenes of the card, most scenes first, then alphabetically', charactersOfBeat(b, beatOf(b, A), scenes), ['PETR', 'JANA']);
  eq('characters: a deleted scene / a scene without dialogue -> none', [charactersOfBeat(b, beatOf(b, B), scenes), charactersOfBeat(b, beatOf(b, C), scenes)], [[], []]);
  eq('characters: ties alphabetically (Czech order)', charactersOfBeat(b, { ...beatOf(b, A), sceneId: 's9' }, [who('s9', '9', 0, ['ŠÁRKA', 'CYRIL', 'ČENĚK'])]), ['CYRIL', 'ČENĚK', 'ŠÁRKA']);
  eq('characters: Czech order – CH after H', charactersOfBeat(b, { ...beatOf(b, A), sceneId: 's8' }, [who('s8', '8', 0, ['IVAN', 'CHARLIE', 'HANA'])]), ['HANA', 'CHARLIE', 'IVAN']);
  eq('with a character: cards whose scenes have them', [...beatsWithCharacter(b, scenes, 'PETR')], [A]);
  eq('with a character: nobody of that name / only in a further scene', [beatsWithCharacter(b, scenes, 'NIKDO').size, [...beatsWithCharacter(b, [who('s2', '2', 1, ['EVA'])], 'EVA')]], [0, [A]]);
}

// ------------------------------------------------------------------ highlight (#165 / #166)
{
  const { b, A, B, C } = board();
  const who = (id: string, i: number, characters: string[]) => ({ ...scene(id, id, i), characters }) as SceneInfo;
  const scenes = [who('s1', 0, ['JANA']), who('s2', 1, ['PETR'])];
  beatOf(b, A).sceneId = 's1';
  beatOf(b, B).sceneId = 's2';
  const D = newBeat(b, 'lane1', 12, { title: 'D' }).id; // no scene
  beatOf(b, D).sceneId = 's1';
  const ab = addLink(b, A, B, 'cause')!;
  const ad = addLink(b, A, D, 'cause')!;
  const openA = addLink(b, A, undefined, 'setup')!;
  const openB = addLink(b, B, undefined, 'setup')!;
  const jana = highlightSet(b, scenes, { kind: 'character', name: 'JANA' })!;
  eq('highlight: character – cards, links with both cards lit and their open setups', [[...jana.ids].sort(), [...jana.links].sort()], [[A, D].sort(), [ad, openA].sort()]);
  eq('highlight: none / a chain whose card is gone -> null', [highlightSet(b, scenes, null), highlightSet(b, scenes, { kind: 'chain', id: 'gone' })], [null, null]);
  const ch = highlightSet(b, scenes, { kind: 'chain', id: B })!;
  eq('highlight: chain – the card, its causes and effects; walked links and links between its cards', [[...ch.ids].sort(), [...ch.links].sort()], [[A, B].sort(), [ab, openB].sort()]);
  const cd = addLink(b, D, B, 'cause')!; // D -> B: D becomes a cause of B, A -> D a link between chain cards
  const ch2 = highlightSet(b, scenes, { kind: 'chain', id: B })!;
  eq('highlight: chain lights a link between two of its cards', [ch2.links.has(ad), ch2.links.has(cd), ch2.links.has(openA)], [true, true, false]);
  eq('dim reason: lit / not speaking / no existing scene / not in the chain / no highlight', [
    dimReason(b, scenes, { kind: 'character', name: 'JANA' }, jana, beatOf(b, A)),
    dimReason(b, scenes, { kind: 'character', name: 'JANA' }, jana, beatOf(b, B)),
    dimReason(b, scenes, { kind: 'character', name: 'JANA' }, jana, beatOf(b, C)),
    dimReason(b, scenes, { kind: 'chain', id: B }, ch2, beatOf(b, C)),
    dimReason(b, scenes, null, null, beatOf(b, C)),
  ], ['', 'not-speaking', 'no-scene', 'not-in-chain', '']);
  beatOf(b, C).sceneId = 'deleted';
  eq('dim reason: a deleted scene = no existing scene', dimReason(b, scenes, { kind: 'character', name: 'JANA' }, jana, beatOf(b, C)), 'no-scene');
}

// ------------------------------------------------------------------ one character: scenes OR tags (#296)
{
  const { b, A, B, C } = board();
  const who = (id: string, i: number, characters: string[]) => ({ ...scene(id, id, i), characters }) as SceneInfo;
  // „Petr“ speaks as PETR in s1 and as PEŤA (an alias) in s2; JANA is no Bible character.
  const scenes = [who('s1', 0, ['PETR']), who('s2', 1, ['PEŤA', 'JANA'])];
  const ent = (id: string, name: string, kind: 'character' | 'location', aliases: string[] = []): BibleEntity => ({ id, kind, name, description: '', category: '', aliases, images: [], updatedAt: 0 });
  // A place of the same name first: never taken for the character.
  const ents = [ent('eByt', 'Petr', 'location'), ent('ePetr', 'Petr', 'character', ['Peťa']), ent('eEva', 'Eva', 'character')];
  beatOf(b, A).sceneId = 's1';
  beatOf(b, B).sceneId = 's2';
  setEntity(b, C, 'ePetr', true); // C: no scene, only the tag
  eq('#296 a script name is its Bible character (name or alias, any case), never a place', [bibleCharacterOf('PETR', ents)?.id, bibleCharacterOf('PEŤA (V.O.)', ents)?.id, bibleCharacterOf('JANA', ents), bibleCharacterOf('', ents)], ['ePetr', 'ePetr', undefined, undefined]);
  eq('#296 the names of a Bible character in the script', [...namesOfCharacter({ name: 'PETR', id: 'ePetr' }, scenes, ents)].sort(), ['PETR', 'PEŤA'].sort());
  const petr = highlightSet(b, scenes, { kind: 'character', name: 'PETR', id: 'ePetr' }, ents)!;
  eq('#296 a Bible character lights its scenes (every name) and its tags', [...petr.ids].sort(), [A, B, C].sort());
  eq('#296 without the Bible: only the scenes of that name (as before)', [...highlightSet(b, scenes, { kind: 'character', name: 'PETR' })!.ids], [A]);
  const onlyTag = highlightSet(b, scenes, { kind: 'character', name: '', id: 'eEva' }, ents)!;
  eq('#296 a character only on tags (no card yet) lights nothing, dims with the scene reasons', [onlyTag.ids.size, dimReason(b, scenes, { kind: 'character', name: '', id: 'eEva' }, onlyTag, beatOf(b, A)), dimReason(b, scenes, { kind: 'character', name: '', id: 'eEva' }, onlyTag, beatOf(b, C))], [0, 'not-speaking', 'no-scene']);
  setEntity(b, A, 'eEva', true);
  eq('#296 … and its tagged card once tagged', [...highlightSet(b, scenes, { kind: 'character', name: '', id: 'eEva' }, ents)!.ids], [A]);
  eq('#296 a Bible character deleted: its script name still lights', [...highlightSet(b, scenes, { kind: 'character', name: 'PETR', id: 'gone' }, ents)!.ids], [A]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
