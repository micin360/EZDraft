import * as Y from 'yjs';
import { actIndexAt, actRanges, addAct, applySharedBoard, applyTemplate, beatsByAct, cardTypeOf, deleteBeats, dropIntoAct, newBeat, removeAct, removeLane, resizeAct, sceneInsertIndex, scriptTimeline, setCardTypes, STRUCTURE_TEMPLATES, totalLength } from '../src/story';
import { getScenes } from '../src/scenes';
import { emptyBoard, newProject, normalizeProject, normalizeBoard, BeatBoardData, Block, Project } from '../src/types';
import { SyncEngine, stableStringify } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { teamReport } from '../src/report';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(p: T): T => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

// Default structure
{
  const b = emptyBoard();
  eq('default acts', actRanges(b).map((r) => [r.act.name, r.start, r.end]), [['Akt 1', 0, 25], ['Akt 2', 25, 75], ['Akt 3', 75, 100]]);
  eq('default ids fixed', [b.acts.map((a) => a.id), b.lanes.map((l) => l.id)], [['act1', 'act2', 'act3'], ['lane1', 'lane2', 'lane3']]);
  eq('game lanes', emptyBoard('game').lanes.map((l) => l.name), ['Příběh', 'Gameplay', 'Postavy']);
  eq('act at time', [0, 24.9, 25, 74, 99, 130].map((t) => actIndexAt(b, t)), [0, 0, 1, 1, 2, 2]);
}

// Beats per act in story order
const board = emptyBoard();
const [A, Bl] = board.lanes;
const b1 = newBeat(board, A.id, 10, { title: 'b1' });
const b2 = newBeat(board, Bl.id, 10, { title: 'b2' }); // same time, lower lane
const b3 = newBeat(board, A.id, 30, { title: 'b3' });
const b4 = newBeat(board, A.id, 80, { title: 'b4' });
const titles = (bb = board) => beatsByAct(bb).map((g) => g.beats.map((x) => x.title).join(','));
eq('beats by act (time, then lane)', titles(), ['b1,b2', 'b3', 'b4']);
eq('lane filter', beatsByAct(board, (x) => x.laneId === Bl.id).map((g) => g.beats.length), [1, 0, 0]);

// Acts view drops
{
  const b = clone(board);
  const g = beatsByAct(b);
  dropIntoAct(b, b.beats.find((x) => x.title === 'b4')!.id, 0, 1, g[0].beats); // between b1/b2 (both at 10) -> spread
  eq('drop between equal times: order kept', titles(b), ['b1,b4,b2', 'b3', '']);
  const g2 = beatsByAct(b);
  dropIntoAct(b, b.beats.find((x) => x.title === 'b1')!.id, 1, 1, g2[1].beats); // after b3 in act 2
  eq('drop to another act, after', titles(b), ['b4,b2', 'b3,b1', '']);
  const g3 = beatsByAct(b);
  dropIntoAct(b, b.beats.find((x) => x.title === 'b2')!.id, 2, 0, g3[2].beats); // empty act 3
  eq('drop into empty act', [titles(b), b.beats.find((x) => x.title === 'b2')!.start], [['b4', 'b3,b1', 'b2'], 76]);
  const g4 = beatsByAct(b);
  dropIntoAct(b, b.beats.find((x) => x.title === 'b1')!.id, 1, 0, g4[1].beats); // to the top of act 2
  eq('drop to top of act', titles(b), ['b4', 'b1,b3', 'b2']);
  eq('all beats stay inside their act', b.beats.every((x) => x.start >= 0 && x.start < totalLength(b)), true);
}

// Act resizing / adding / removing keeps beats in their act
{
  const b = clone(board);
  resizeAct(b, 0, 35); // act 1: 25 -> 35
  eq('resize act shifts later beats', [b.beats.map((x) => x.start), titles(b)], [[10, 10, 40, 90], ['b1,b2', 'b3', 'b4']]);
  resizeAct(b, 0, 8); // shrink under b1/b2 (at 10)
  eq('shrink act: beats stay in it', titles(b), ['b1,b2', 'b3', 'b4']);
  const c = clone(board);
  addAct(c, 0, 10); // new act after act 1
  eq('add act in the middle', [c.acts.map((a) => a.length), titles(c)], [[25, 10, 50, 25], ['b1,b2', '', 'b3', 'b4']]);
  removeAct(c, 1);
  eq('remove act: later beats move back', [c.beats.map((x) => x.start), titles(c)], [[10, 10, 30, 80], ['b1,b2', 'b3', 'b4']]);
}

// Lanes
{
  const b = clone(board);
  removeLane(b, b.lanes[0].id, b.lanes[1].id);
  eq('remove lane, move beats', [b.lanes.length, b.beats.length, b.beats.every((x) => x.laneId === b.lanes[0].id)], [2, 4, true]);
  const c = clone(board);
  removeLane(c, c.lanes[0].id, null);
  eq('remove lane with beats', c.beats.map((x) => x.title), ['b2']);
}

// Templates
{
  const b = clone(board);
  const lane = applyTemplate(b, STRUCTURE_TEMPLATES.find((t) => t.id === 'stc')!);
  eq('save the cat: 4 acts, 15 beats in Struktura lane', [b.acts.map((a) => a.name), b.lanes[0].name, b.beats.filter((x) => x.laneId === lane.id).length, b.beats.length], [['Akt 1', 'Akt 2A', 'Akt 2B', 'Akt 3'], 'Struktura', 15, 19]);
  eq('midpoint in act 2B', actIndexAt(b, b.beats.find((x) => x.title === 'Střed (Midpoint)')!.start), 2);
  for (const t of STRUCTURE_TEMPLATES) {
    const x = emptyBoard();
    applyTemplate(x, t);
    eq(`template ${t.id}: every beat inside the timeline`, x.beats.every((y) => y.start >= 0 && y.start < totalLength(x)), true);
  }
}

// Script on the timeline + where a new scene goes
{
  const blocks = [B('s1', 'scene', 'INT. A - DEN'), B('a1', 'action', 'x'), B('s2', 'scene', 'EXT. B - NOC'), B('a2', 'action', 'y '.repeat(300)), B('s3', 'scene', 'INT. C - DEN')];
  const scenes = getScenes(blocks);
  const spans = scriptTimeline(blocks, scenes, 'a4', 100);
  eq('scenes fill the timeline in order', [spans.map((s) => s.scene.id), spans[0].start, Math.round(spans[2].start + spans[2].length)], [['s1', 's2', 's3'], 0, 100]);
  eq('long scene is longest', spans[1].length > spans[0].length && spans[1].length > spans[2].length, true);
  const b = emptyBoard();
  const x1 = newBeat(b, 'lane1', 10, { sceneId: 's1' });
  newBeat(b, 'lane1', 60, { sceneId: 's3' });
  const mid = newBeat(b, 'lane1', 30);
  const first = newBeat(b, 'lane1', 2);
  const last = newBeat(b, 'lane1', 90);
  eq('insert after earlier linked scene', sceneInsertIndex(b, mid, scenes, blocks.length), scenes[0].end);
  eq('insert before later linked scene', sceneInsertIndex(b, first, scenes, blocks.length), scenes[0].start);
  eq('insert after last linked scene', sceneInsertIndex(b, last, scenes, blocks.length), scenes[2].end);
  x1.sceneId = undefined;
  b.beats.forEach((y) => delete y.sceneId);
  eq('nothing linked -> end', sceneInsertIndex(b, mid, scenes, blocks.length), blocks.length);
}

// Old freeform canvas -> timeline
{
  const legacy = {
    beats: [
      { id: 'act-b', kind: 'act', title: 'AKT 2', x: 520, y: 0, w: 480, h: 64, size: 'm', color: '#3e8ef7', comments: [] },
      { id: 'act-a', kind: 'act', title: 'AKT 1', x: 0, y: 0, w: 480, h: 64, size: 'm', color: '#3e8ef7', comments: [] },
      { id: 'p1', kind: 'plot', title: 'Hook', text: 'Začátek', x: 0, y: 100, w: 220, h: 130, size: 'm', color: '#f5c451', comments: [{ id: 'c', author: 'Jan', text: 'ok', created: '' }] },
      { id: 'c1', kind: 'character', title: 'Petr se zlomí', x: 600, y: 300, w: 220, h: 130, size: 'm', color: '#e5484d', sceneId: 's2', comments: [] },
      { id: 'n1', kind: 'note', title: '', text: 'Pozn.', x: 300, y: 500, w: 200, h: 110, size: 'm', color: '#9a9ca8', comments: [] },
    ],
    links: [{ id: 'l', from: 'p1', to: 'c1', label: '' }],
    view: { x: 0, y: 0, zoom: 1 },
  };
  const m = normalizeBoard(legacy);
  eq('acts from act banners, left to right', m.acts.map((a) => [a.id, a.name, a.length]), [['act-a', 'AKT 1', 50], ['act-b', 'AKT 2', 50]]);
  eq('lanes by kind (stable ids)', m.lanes.map((l) => [l.id, l.name]), [['lane-plot', 'Děj'], ['lane-note', 'Poznámky'], ['lane-character', 'Postavy']]);
  eq('beats keep order, text, comments, scene, own colour', m.beats.map((b) => [b.id, b.title, b.start, b.color, b.sceneId ?? '', b.comments.length]), [
    ['p1', 'Hook', 0, '', '', 1],
    ['n1', '', 46, '', '', 0],
    ['c1', 'Petr se zlomí', 92, '#e5484d', 's2', 0],
  ]);
  eq('conversion is deterministic', JSON.stringify(normalizeBoard(clone(legacy))), JSON.stringify(m));
  const p = normalizeProject({ blocks: [B('s1', 'scene', 'INT. A - DEN')], beatBoard: legacy });
  eq('old project file loads', [p.beatBoard.acts.length, p.beatBoard.beats.length], [2, 3]);
  eq('empty old board -> default structure', normalizeBoard({ beats: [], links: [], view: {} }).acts.map((a) => a.id), ['act1', 'act2', 'act3']);
}

// Sync: concurrent edits on two replicas, view not synchronised
{
  const p = newProject([B('s1', 'scene', 'INT. A - DEN')]);
  const x = newBeat(p.beatBoard, 'lane1', 5, { title: 'X' });
  const a = new SyncEngine();
  a.seed(p);
  const bE = new SyncEngine();
  Y.applyUpdate(bE.doc, Y.encodeStateAsUpdate(a.doc));
  eq('replica reads the board', stableStringify(bE.read(clone(p)).beatBoard), stableStringify(p.beatBoard));
  const pa = a.read(clone(p));
  const pb = bE.read(clone(p));
  pa.beatBoard.beats[0].start = 40; // A moves X
  resizeAct(pa.beatBoard, 0, 30);
  newBeat(pb.beatBoard, 'lane2', 70, { title: 'Y' }); // B adds Y and renames a lane
  pb.beatBoard.lanes[2].name = 'Petr';
  pb.beatBoard.view.mode = 'acts';
  a.pushData(pa);
  bE.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(bE.doc));
  Y.applyUpdate(bE.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(clone(p)).beatBoard;
  const rb = bE.read(clone(p)).beatBoard;
  eq('converge', stableStringify({ ...ra, view: null }), stableStringify({ ...rb, view: null }));
  eq('both edits kept', [ra.beats.find((y) => y.id === x.id)!.start, ra.acts[0].length, ra.beats.some((y) => y.title === 'Y'), ra.lanes[2].name], [45, 30, true, 'Petr']);
  eq('view mode stays local', ra.view.mode, 'timeline');

  const l = clone(p);
  const r = clone(p);
  newBeat(l.beatBoard, 'lane1', 50, { title: 'L' });
  r.beatBoard.acts[1].name = 'Konfrontace';
  const merged = merge3(p, l, r).project;
  eq('merge3 keeps both', [merged.beatBoard.beats.some((y) => y.title === 'L'), merged.beatBoard.acts[1].name], [true, 'Konfrontace']);
}

// Card types, deleting beats, taking over shared data (canvas)
{
  const b = emptyBoard();
  const k1 = newBeat(b, 'lane1', 1);
  const k2 = newBeat(b, 'lane2', 2);
  const k3 = newBeat(b, 'lane2', 3);
  eq('card type: no entry = Scéna', [cardTypeOf(b, k1.id), cardTypeOf(b, 'constructor'), cardTypeOf(b, 'nope')], ['scene', 'scene', 'scene']);
  setCardTypes(b, [k1.id, k2.id, 'ghost', '__proto__'], 'turn');
  eq('setCardTypes: only existing beats, no prototype keys', [b.canvas.type, Object.getPrototypeOf(b.canvas.type)], [{ [k1.id]: 'turn', [k2.id]: 'turn' }, Object.prototype]);
  setCardTypes(b, [k2.id], 'scene');
  eq('back to the default type = entry removed', b.canvas.type, { [k1.id]: 'turn' });
  b.canvas.type![k3.id] = 'milestone';
  eq('unknown type (newer version) shown as default, kept in data', [cardTypeOf(b, k3.id), b.canvas.type![k3.id]], ['scene', 'milestone']);
  b.canvas.pos = { [k1.id]: { x: 1, y: 1 }, [k2.id]: { x: 2, y: 2 }, [k3.id]: { x: 3, y: 3 } };
  deleteBeats(b, [k1.id]);
  eq('deleteBeats removes the beat, its position and type', [b.beats.map((x) => x.id), Object.keys(b.canvas.pos), Object.keys(b.canvas.type!)], [[k2.id, k3.id], [k2.id, k3.id], [k3.id]]);
  removeLane(b, 'lane2', null);
  eq('removeLane (with its beats) cleans their positions / types', [b.beats.length, b.canvas.pos, b.canvas.type], [0, {}, {}]);
  const u: BeatBoardData = { ...emptyBoard(), canvas: {} };
  deleteBeats(u, ['x']);
  eq('deleteBeats on unknown canvas sections keeps them unknown', u.canvas, {});

  const dst = emptyBoard();
  dst.view = { mode: 'canvas', zoom: 7, canvas: { x: 1, y: 2, zoom: 3 } };
  const ref = dst;
  const src = emptyBoard();
  newBeat(src, 'lane1', 5, { title: 'od kolegy' });
  src.canvas = { pos: { [src.beats[0].id]: { x: 9, y: 9 } }, type: { [src.beats[0].id]: 'note' } };
  src.view = { mode: 'acts', zoom: 1 };
  applySharedBoard(dst, src);
  eq('applySharedBoard: same object, shared content (incl. canvas) taken, local view kept', [ref === dst, stableStringify({ ...dst, view: 0 }) === stableStringify({ ...src, view: 0 }), dst.view], [true, true, { mode: 'canvas', zoom: 7, canvas: { x: 1, y: 2, zoom: 3 } }]);
}

// Team report
{
  const p = newProject([B('s1', 'scene', 'INT. A - DEN')]);
  newBeat(p.beatBoard, 'lane1', 30, { title: 'Zvrat', text: 'Velký', sceneId: 's1' });
  const md = teamReport(p, getScenes(p.blocks), new Map());
  eq('report: act heading + beat line', [md.includes('### Akt 2 _(25–75 min)_'), md.includes('- **Zvrat** [A-linka, 30 min] _(scéna 1: INT. A - DEN)_ – Velký')], [true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
