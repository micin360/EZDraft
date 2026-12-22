import * as Y from 'yjs';
import { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } from '../src/cloud/engine';
import { APP_LEVEL } from '../src/caps';
import { newProject, Block, Project } from '../src/types';
import { SyncEngine as SyncEngineV1, LOCAL_ORIGIN as LOCAL_V1 } from './fixtures/engine-v1';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// Two peers connected through an in-memory "network" we can pause.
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

const blocks = (...t: [string, Block['type'], string][]): Block[] => t.map(([id, type, text]) => ({ id, type, text }));
const texts = (p: Project) => p.blocks.map((b) => `${b.id}:${b.text}`);

const base = newProject(blocks(['s1', 'scene', 'INT. KAVÁRNA - DEN'], ['a1', 'action', 'Petr sedí u okna.'], ['c1', 'character', 'PETR'], ['d1', 'dialogue', 'Ahoj.']));
const A = new SyncEngine();
const B = new SyncEngine();
const sync = link(A, B);
A.seed(base);
sync();
let pa = A.read(base);
let pb = B.read(newProject());
eq('B received seed', texts(pb), texts(pa));

// 1. Concurrent typing in the SAME line at different places (no network in between)
let domA = pa.blocks.map((b) => ({ ...b }));
let domB = pb.blocks.map((b) => ({ ...b }));
domA[1].text = 'Petr tiše sedí u okna.'; // A inserts "tiše " after "Petr "
domB[1].text = 'Petr sedí u okna a čeká.'; // B appends
A.pushBlocks(domA);
B.pushBlocks(domB);
sync();
pa = A.read(pa);
pb = B.read(pb);
eq('concurrent same-line merge A', pa.blocks[1].text, 'Petr tiše sedí u okna a čeká.');
eq('concurrent same-line merge B', pb.blocks[1].text, 'Petr tiše sedí u okna a čeká.');

// 2. Remote edit arrives while local has an unpushed edit in the same line (shadow logic)
domA = pa.blocks.map((b) => ({ ...b }));
domB = pb.blocks.map((b) => ({ ...b }));
domB[3].text = 'Ahoj, Jano.';
B.pushBlocks(domB);
sync(); // A's Y now has B's edit, A's DOM not yet
domA[3].text = 'Ahoj!'; // A typed "!" replacing "." based on old text
A.pushBlocks(domA);
sync();
pa = A.read(pa);
pb = B.read(pb);
eq('unpushed local + remote same line', [pa.blocks[3].text, pb.blocks[3].text], ['Ahoj, Jano!', 'Ahoj, Jano!']);

// 3. Structure: A inserts a block, B deletes another, concurrently
domA = pa.blocks.map((b) => ({ ...b }));
domB = pb.blocks.map((b) => ({ ...b }));
domA.splice(2, 0, { id: 'a2', type: 'action', text: 'Vejde Jana.' });
domB.splice(0, 1); // B deletes the scene heading
A.pushBlocks(domA);
B.pushBlocks(domB);
sync();
pa = A.read(pa);
pb = B.read(pb);
eq('concurrent insert+delete', texts(pa), ['a1:Petr tiše sedí u okna a čeká.', 'a2:Vejde Jana.', 'c1:PETR', 'd1:Ahoj, Jano!']);
eq('peers converge', texts(pb), texts(pa));

// 4. Remote-only block must not be deleted by a local structural push before it is shown
domA = pa.blocks.map((b) => ({ ...b }));
domB = pb.blocks.map((b) => ({ ...b }));
domB.push({ id: 'd2', type: 'action', text: 'Konec.' });
B.pushBlocks(domB);
sync(); // A's DOM doesn't have d2 yet
domA.splice(1, 1); // A deletes a2 (structural push)
A.pushBlocks(domA);
sync();
pa = A.read(pa);
pb = B.read(pb);
eq('remote-only block survives', texts(pa), ['a1:Petr tiše sedí u okna a čeká.', 'c1:PETR', 'd1:Ahoj, Jano!', 'd2:Konec.']);
eq('converged again', texts(pb), texts(pa));

// 5. Moving blocks (scene reorder)
domA = pa.blocks.map((b) => ({ ...b }));
const moved = [domA[2], domA[3], domA[0], domA[1]];
A.pushBlocks(moved);
sync();
pb = B.read(pb);
eq('reorder', pb.blocks.map((b) => b.id), ['d1', 'd2', 'a1', 'c1']);

// 6. Data (beats / notes): each side edits a different beat – both survive; deletion propagates
pa = A.read(pa);
pa.beatBoard.beats = [
  { id: 'x', title: 'Hook', text: '', color: '', laneId: 'lane1', start: 0, length: 4, comments: [] },
  { id: 'y', title: 'Idea', text: '', color: '', laneId: 'lane2', start: 5, length: 4, comments: [] },
];
A.pushData(pa);
sync();
pb = B.read(pb);
pa = A.read(pa);
pa.beatBoard.beats[0].title = 'Hook A';
pb.beatBoard.beats[1].title = 'Idea B';
A.pushData(pa);
B.pushData(pb);
sync();
eq('beats merged A', A.read(pa).beatBoard.beats.map((b) => b.title), ['Hook A', 'Idea B']);
eq('beats merged B', B.read(pb).beatBoard.beats.map((b) => b.title), ['Hook A', 'Idea B']);
pa = A.read(pa);
pa.beatBoard.beats = pa.beatBoard.beats.filter((b) => b.id !== 'x');
A.pushData(pa);
sync();
eq('beat deletion', B.read(pb).beatBoard.beats.map((b) => b.id), ['y']);

// 7. Notes, revisions, lock, meta round-trip
pa = A.read(pa);
pa.meta.title = 'Společný scénář';
pa.notes = [{ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'x', author: 'Eva', created: '', draft: 'Koncept', resolved: false, replies: [] }];
pa.revisions = { active: true, current: 'r1', list: [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '', locked: false }], marks: { a1: { m: [[5, 10, 'r1']] } } };
pa.sceneLock = { locked: true, numbers: { s1: '1' } };
A.pushData(pa);
sync();
pb = B.read(pb);
eq('meta/notes/revisions/lock', [pb.meta.title, pb.notes.length, pb.revisions.current, pb.revisions.marks.a1, pb.sceneLock], ['Společný scénář', 1, 'r1', { m: [[5, 10, 'r1']] }, { locked: true, numbers: { s1: '1' } }]);

// 7b. Revision colours and locked pages (#345, D-169): shared; unlocking deletes the lock on the other side.
pa = A.read(pa);
pa.revisions.palette = [{ name: 'Bílá', paper: '#ffffff', mark: '#8b8d98' }, { name: 'Fialová', paper: '#e8d8ff', mark: '#7c3aed' }];
pa.revisions.list[0].color = { name: 'Fialová', paper: '#e8d8ff', mark: '#7c3aed' };
pa.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'd1', o: 2, p: 2 }] };
A.pushData(pa);
sync();
pb = B.read(pb);
eq('revision colours and locked pages shared', [pb.revisions.palette?.[1].name, pb.revisions.list[0].color?.name, pb.pageLock], ['Fialová', 'Fialová', { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'd1', o: 2, p: 2 }] }]);
pa = A.read(pa);
delete pa.pageLock;
A.pushData(pa);
sync();
pb = B.read(pb);
eq('unlocked pages shared', 'pageLock' in pb, false);

// 7c. Locked pages and typing (#345): an anchor moved here before a colleague's change is read never brings back
// pages they unlocked, and goes onto their anchors when both moved some.
pa = A.read(pa);
pa.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 3, p: 2 }, { b: 'd1', o: 2, p: 3 }] };
A.pushData(pa);
sync();
pb = B.read(pb);
pa = A.read(pa);
delete pa.pageLock;
A.pushData(pa);
sync();
pb.pageLock!.pages[1].o = 6; // B typed before the anchor, before reading A's unlock
B.pushData(pb);
sync();
eq('an anchor moved after a colleague unlocked: stays unlocked on both', ['pageLock' in A.read(pa), 'pageLock' in B.read(pb)], [false, false]);
pa = A.read(pa);
pa.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 3, p: 2 }, { b: 'd1', o: 2, p: 3 }] };
A.pushData(pa);
sync();
pb = B.read(pb);
pa = A.read(pa);
pa.pageLock!.pages[2].o = 4; // A moved the third page's anchor
A.pushData(pa);
sync();
pb.pageLock!.pages[1].o = 6; // B the second one, before reading A's change
B.pushData(pb);
sync();
eq('anchors moved on both sides: both moves kept', [A.read(pa).pageLock?.pages.map((x) => x.o), B.read(pb).pageLock?.pages.map((x) => x.o)], [[0, 6, 4], [0, 6, 4]]);

// 8. A late joiner gets everything from the full state
const C = new SyncEngine();
Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A.doc), REMOTE_ORIGIN);
eq('late joiner', texts(C.read(newProject())), texts(A.read(pa)));

// 9. Two independently seeded copies of the same project merge -> duplicates are removed on read
{
  const P = new SyncEngine();
  const Q = new SyncEngine();
  P.seed(base);
  Q.seed(base);
  Y.applyUpdate(P.doc, Y.encodeStateAsUpdate(Q.doc), REMOTE_ORIGIN);
  eq('duplicates before', P.blocks.length, base.blocks.length * 2);
  eq('dedupe on read', P.read(base).blocks.map((b) => b.id), base.blocks.map((b) => b.id));
  eq('dedupe persisted', P.blocks.length, base.blocks.length);
}

// 10. Same data with different key order -> no push (no ping-pong)
{
  const E = new SyncEngine();
  const p0 = newProject(blocks(['s1', 'scene', 'INT. A - DEN']));
  p0.beatBoard.beats = [{ id: 'b', title: 'T', text: '', color: '#fff', laneId: 'lane1', start: 1, length: 3, comments: [], sceneId: 's1' }];
  E.seed(p0);
  let n = 0;
  E.doc.on('update', () => n++);
  const reordered = E.read(p0);
  const b0 = reordered.beatBoard.beats[0];
  reordered.beatBoard.beats = [{ sceneId: b0.sceneId, comments: [], length: 3, start: 1, laneId: 'lane1', color: '#fff', text: '', title: 'T', id: 'b' }];
  E.pushData(reordered);
  eq('no update for reordered keys', n, 0);
}

// ------------------------------------------------------------------ Beat Board canvas (positions, card types)
{
  const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
  const board0 = newProject(blocks(['s1', 'scene', 'INT. A - DEN']));
  for (let i = 0; i < 60; i++) board0.beatBoard.beats.push({ id: `k${i}`, title: `K${i}`, text: '', color: '', laneId: 'lane1', start: i, length: 4, comments: [] });
  board0.beatBoard.canvas = { pos: { k0: { x: 0, y: 0 }, k1: { x: 10, y: 10 } }, type: { k1: 'note' } };
  const pair = () => {
    const a = new SyncEngine();
    const b = new SyncEngine();
    const s = link(a, b);
    a.seed(board0);
    s();
    return { a, b, s, pa: a.read(clone(board0)), pb: b.read(clone(board0)) };
  };
  const entries = (e: SyncEngine, col: string) => JSON.stringify([...e.doc.getMap<string>(col).entries()].sort());
  const beat = (p: Project, id: string) => p.beatBoard.beats.find((x) => x.id === id)!;
  const updates = (e: SyncEngine, f: () => void) => {
    let n = 0;
    const h = (_u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && n++;
    e.doc.on('update', h);
    f();
    e.doc.off('update', h);
    return n;
  };

  // Move vs text of the same card, at the same time
  {
    const { a, b, s, pa, pb } = pair();
    pa.beatBoard.canvas.pos!.k0 = { x: 300, y: 40 };
    beat(pb, 'k0').text = 'Nový text';
    a.pushData(pa);
    b.pushData(pb);
    s();
    const ra = a.read(pa);
    const rb = b.read(pb);
    eq('canvas: move (A) and text (B) of the same card both kept', [ra.beatBoard.canvas.pos!.k0, beat(ra, 'k0').text, rb.beatBoard.canvas.pos!.k0, beat(rb, 'k0').text], [{ x: 300, y: 40 }, 'Nový text', { x: 300, y: 40 }, 'Nový text']);
  }
  // Type (A) vs move (B) of the same card; moves of different cards
  {
    const { a, b, s, pa, pb } = pair();
    pa.beatBoard.canvas.type!.k0 = 'turn';
    pa.beatBoard.canvas.pos!.k1 = { x: 1, y: 2 };
    pb.beatBoard.canvas.pos!.k0 = { x: 7, y: 8 };
    a.pushData(pa);
    b.pushData(pb);
    s();
    const r = b.read(pb).beatBoard.canvas;
    eq('canvas: type and move of the same card both kept; different cards both moved', [r.type!.k0, r.pos!.k0, r.pos!.k1], ['turn', { x: 7, y: 8 }, { x: 1, y: 2 }]);
  }
  // Both move the same card: converge, no ping-pong
  {
    const { a, b, s, pa, pb } = pair();
    pa.beatBoard.canvas.pos!.k0 = { x: 100, y: 0 };
    pb.beatBoard.canvas.pos!.k0 = { x: 200, y: 0 };
    a.pushData(pa);
    b.pushData(pb);
    s();
    const ra = a.read(pa);
    const rb = b.read(pb);
    eq('canvas: same card moved by both converges to one of the two', [JSON.stringify(ra.beatBoard.canvas.pos!.k0) === JSON.stringify(rb.beatBoard.canvas.pos!.k0), [100, 200].includes(ra.beatBoard.canvas.pos!.k0.x)], [true, true]);
    eq('canvas: after converging, read + push writes nothing', [updates(a, () => a.pushData(ra)), updates(b, () => b.pushData(rb))], [0, 0]);
  }
  // Delete (A) vs move (B): the beat is gone, the position stays as an invisible orphan nobody rewrites
  {
    const { a, b, s, pa, pb } = pair();
    pa.beatBoard.beats = pa.beatBoard.beats.filter((x) => x.id !== 'k0');
    delete pa.beatBoard.canvas.pos!.k0;
    pb.beatBoard.canvas.pos!.k0 = { x: 55, y: 55 };
    a.pushData(pa);
    b.pushData(pb);
    s();
    const ra = a.read(pa);
    const rb = b.read(pb);
    eq('canvas: delete vs move -> beat gone, orphan position kept in the document, not shown', [a.doc.getMap('beats').has('k0'), entries(a, 'bpos').includes('"k0"'), 'k0' in ra.beatBoard.canvas.pos!, 'k0' in rb.beatBoard.canvas.pos!], [false, true, false, false]);
    eq('canvas: nobody rewrites or deletes the orphan', [updates(a, () => a.pushData(ra)), updates(b, () => b.pushData(rb)), entries(a, 'bpos') === entries(b, 'bpos')], [0, 0, true]);
  }
  // Deleting a beat deletes its position and type in the same update
  {
    const { a, b, s, pa } = pair();
    pa.beatBoard.beats = pa.beatBoard.beats.filter((x) => x.id !== 'k1');
    delete pa.beatBoard.canvas.pos!.k1;
    delete pa.beatBoard.canvas.type!.k1;
    eq('canvas: delete beat = 1 update removing beats/k1, bpos/k1, btype/k1', updates(a, () => a.pushData(pa)), 1);
    s();
    eq('canvas: replica has none of them', [b.doc.getMap('beats').has('k1'), b.doc.getMap('bpos').has('k1'), b.doc.getMap('btype').has('k1')], [false, false, false]);
  }
  // A position / type left in the local data for a beat that no longer exists is never sent
  {
    const { a, pa } = pair();
    pa.beatBoard.beats = pa.beatBoard.beats.filter((x) => x.id !== 'k1'); // canvas entries left behind on purpose
    a.pushData(pa);
    eq('canvas: positions / types of a beat that is gone are removed from the document, not sent', [a.doc.getMap('bpos').has('k1'), a.doc.getMap('btype').has('k1'), 'k1' in pa.beatBoard.canvas.pos!], [false, false, true]);
  }
  // Moving 50 cards is one update that changes exactly those 50 positions
  {
    const { a, b, s, pa } = pair();
    const before = entries(b, 'beats') + entries(b, 'btype');
    for (let i = 10; i < 60; i++) pa.beatBoard.canvas.pos![`k${i}`] = { x: i * 10, y: 5 };
    eq('canvas: 50 cards moved = 1 local update', updates(a, () => a.pushData(pa)), 1);
    s();
    eq('canvas: replica got exactly 52 positions (2 + 50), nothing else changed', [b.doc.getMap('bpos').size, entries(b, 'beats') + entries(b, 'btype') === before, b.doc.getMap<string>('bpos').get('k33')], [52, true, '{"x":330,"y":5}']);
  }
  // Unknown sections (project saved by an old version) delete nothing; known ones do
  {
    const { a, pa } = pair();
    const old = clone(pa);
    (old.beatBoard as { canvas: unknown }).canvas = {};
    beat(old, 'k5').text = 'ze staré verze';
    const bp = entries(a, 'bpos');
    const bt = entries(a, 'btype');
    a.pushData(old);
    eq('canvas unknown: positions and types untouched, other changes sent', [entries(a, 'bpos') === bp, entries(a, 'btype') === bt, beat(a.read(pa), 'k5').text], [true, true, 'ze staré verze']);
    const half = clone(pa);
    half.beatBoard.canvas = { pos: { k0: { x: 9, y: 9 } } };
    a.pushData(half);
    eq('canvas: known positions + unknown types -> positions updated (k1 removed), types untouched', [entries(a, 'bpos'), entries(a, 'btype') === bt], [JSON.stringify([['k0', '{"x":9,"y":9}']]), true]);
    const none = clone(a.read(pa));
    none.beatBoard.canvas = { pos: {}, type: {} };
    a.pushData(none);
    eq('canvas: known and empty -> positions and types deleted', [a.doc.getMap('bpos').size, a.doc.getMap('btype').size], [0, 0]);
  }
  // keepCanvas (D-060 (1)): the owner's file loaded without the canvas, one card moved -> a KNOWN but
  // incomplete section; replayed with keepCanvas it deletes nothing of the shared canvas
  {
    const { a, b, s, pa } = pair();
    const bpAll = [...a.doc.getMap<string>('bpos').keys()].sort();
    const bt = entries(a, 'btype');
    eq('keepCanvas: precondition – the document has positions of several cards', bpAll.length >= 2, true);
    const partial = clone(pa);
    partial.beatBoard.canvas = { pos: { k0: { x: 70, y: 80 } } }; // only the moved card; types unknown
    const ctl = clone(partial);
    a.pushData(partial, new Set(['bpos']));
    s();
    eq('keepCanvas: every other position stays, the moved one is written (also in the replica)', [
      [...a.doc.getMap<string>('bpos').keys()].sort(),
      a.doc.getMap<string>('bpos').get('k0'),
      [...b.doc.getMap<string>('bpos').keys()].sort(),
      b.doc.getMap<string>('bpos').get('k0'),
      entries(a, 'btype') === bt,
    ], [bpAll, '{"x":70,"y":80}', bpAll, '{"x":70,"y":80}', true]);
    // Control: the same push WITHOUT keepCanvas deletes the others – the bug this guards against
    const { a: a2, pa: pa2 } = pair();
    const partial2 = clone(pa2);
    partial2.beatBoard.canvas = ctl.beatBoard.canvas;
    a2.pushData(partial2);
    eq('keepCanvas control: without it the other positions are deleted', [...a2.doc.getMap<string>('bpos').keys()], ['k0']);
    // Only the canvas is protected: deleting a beat and a note still goes through
    const { a: a3, pa: pa3 } = pair();
    const p3 = clone(pa3);
    p3.beatBoard.canvas = { pos: { k0: { x: 1, y: 1 } } };
    p3.beatBoard.beats = p3.beatBoard.beats.filter((x) => x.id !== 'k5');
    p3.beatBoard.beats.find((x) => x.id === 'k6')!.title = 'změněno';
    a3.pushData(p3, new Set(['bpos', 'btype']));
    eq('keepCanvas: other collections are not protected (beat deleted, beat changed as usual)', [a3.doc.getMap('beats').has('k5'), beat(a3.read(pa3), 'k6').title], [false, 'změněno']);
    // #31: a beat deleted by the same push takes its position and type along, also under protection
    const { a: a4, pa: pa4 } = pair();
    const bp4 = [...a4.doc.getMap<string>('bpos').keys()].sort();
    const bt4 = [...a4.doc.getMap<string>('btype').keys()].sort();
    eq('keepCanvas + deleted beat: precondition – k1 has a position and a type', [bp4.includes('k1'), bt4.includes('k1')], [true, true]);
    const p4 = clone(pa4);
    p4.beatBoard.canvas = { pos: { k0: { x: 2, y: 2 } } };
    p4.beatBoard.beats = p4.beatBoard.beats.filter((x) => x.id !== 'k1');
    a4.pushData(p4, new Set(['bpos', 'btype']));
    eq('keepCanvas + deleted beat: its position and type are deleted, all others kept', [
      [...a4.doc.getMap<string>('bpos').keys()].sort(),
      [...a4.doc.getMap<string>('btype').keys()].sort(),
    ], [bp4.filter((k) => k !== 'k1'), bt4.filter((k) => k !== 'k1')]);
    // … the same from an unknown section (a file of an older version)
    const { a: a5, pa: pa5 } = pair();
    const bp5 = [...a5.doc.getMap<string>('bpos').keys()].sort();
    const p5 = clone(pa5);
    (p5.beatBoard as { canvas: unknown }).canvas = {};
    p5.beatBoard.beats = p5.beatBoard.beats.filter((x) => x.id !== 'k1');
    a5.pushData(p5);
    eq('unknown canvas + deleted beat: its position and type are deleted, all others kept', [
      [...a5.doc.getMap<string>('bpos').keys()].sort(),
      a5.doc.getMap('btype').has('k1'),
    ], [bp5.filter((k) => k !== 'k1'), false]);
    // … but a colleague's concurrent move of the deleted card stays (an orphan, as without protection)
    const { a: a6, b: b6, s: s6, pa: pa6, pb: pb6 } = pair();
    const p6 = clone(pa6);
    p6.beatBoard.canvas = { pos: {} };
    p6.beatBoard.beats = p6.beatBoard.beats.filter((x) => x.id !== 'k0');
    pb6.beatBoard.canvas.pos!.k0 = { x: 77, y: 77 };
    a6.pushData(p6, new Set(['bpos', 'btype']));
    b6.pushData(pb6);
    s6();
    eq('keepCanvas + deleted beat vs concurrent move: the colleague\'s position stays as an orphan', [a6.doc.getMap('beats').has('k0'), a6.doc.getMap<string>('bpos').get('k0')], [false, '{"x":77,"y":77}']);
  }
  // Old app version (frozen v1) in the same document
  {
    const n = new SyncEngine();
    const o = new SyncEngineV1();
    // The frozen engine has its own origin objects: forward every update not applied by this link.
    const MIX = { mix: true };
    const qn: Uint8Array[] = [];
    const qo: Uint8Array[] = [];
    n.doc.on('update', (u: Uint8Array, org: unknown) => org !== MIX && qo.push(u));
    o.doc.on('update', (u: Uint8Array, org: unknown) => org !== MIX && qn.push(u));
    const s = () => {
      while (qn.length || qo.length) {
        for (const u of qn.splice(0)) Y.applyUpdate(n.doc, u, MIX);
        for (const u of qo.splice(0)) Y.applyUpdate(o.doc, u, MIX);
      }
    };
    const oldUpdates = (f: () => void) => {
      let c = 0;
      const h = (_u: Uint8Array, org: unknown) => org === LOCAL_V1 && c++;
      o.doc.on('update', h);
      f();
      o.doc.off('update', h);
      return c;
    };
    n.seed(board0);
    s();
    const po = o.read(clone(board0) as never);
    eq('old version reads a document with canvas entries without errors', po.beatBoard.beats.length, 60);
    // #419: the project's metadata is one item per field now; an old version (read-only for it in the app, D-185)
    // doesn't know them and writes its own `f/meta` – nothing else, and the field items stay as they are.
    const metaBefore = JSON.stringify([...n.doc.getMap('meta').entries()]);
    eq('old version: reading + pushing its project writes only its f/meta', [oldUpdates(() => o.pushData(po)), o.doc.getMap('f').has('meta')], [1, true]);
    eq('old version: the field items untouched', JSON.stringify([...o.doc.getMap('meta').entries()]), metaBefore);
    const pn = n.read(clone(board0));
    pn.beatBoard.canvas.pos!.k3 = { x: 33, y: 33 };
    pn.beatBoard.canvas.type!.k3 = 'turn';
    n.pushData(pn);
    po.beatBoard.beats.find((x) => x.id === 'k3')!.text = 'starý klient';
    eq('old version: its text edit is one write', oldUpdates(() => o.pushData(po)), 1);
    s();
    const r = n.read(pn);
    eq('old version edits a card the new one moved and typed: text, position and type all kept', [beat(r, 'k3').text, r.beatBoard.canvas.pos!.k3, r.beatBoard.canvas.type!.k3], ['starý klient', { x: 33, y: 33 }, 'turn']);
    const po2 = o.read(po);
    po2.beatBoard.beats = po2.beatBoard.beats.filter((x) => x.id !== 'k3');
    o.pushData(po2);
    s();
    const r2 = n.read(r);
    eq('old version deletes the card: position / type stay as orphans, the new version writes nothing', [o.doc.getMap('bpos').has('k3'), 'k3' in r2.beatBoard.canvas.pos!, updates(n, () => n.pushData(r2))], [true, false, 0]);
    const old = new SyncEngineV1();
    old.seed(clone(board0) as never);
    const fresh = new SyncEngine();
    Y.applyUpdate(fresh.doc, Y.encodeStateAsUpdate(old.doc));
    const rf = fresh.read(clone(board0));
    // D-132: without an edit nothing is written (no join of the story lines); the first edit takes it along in
    // its one transaction (with f/rw 5), then nothing.
    const firstPush = updates(fresh, () => fresh.pushData(rf));
    const editPush = updates(fresh, () => fresh.pushData({ ...rf, pageSize: 'letter' }));
    const againPush = updates(fresh, () => fresh.pushData(fresh.read({ ...rf, pageSize: 'letter' })));
    eq('document of an old version: new version reads, writes nothing until an edit, which takes the join of the lines along once', [firstPush, editPush, againPush, fresh.writeLevel(), rf.beatBoard.canvas], [0, 1, 0, APP_LEVEL, { pos: {}, type: {}, links: {}, scenes: {}, chrono: {}, seq: {}, tags: {}, work: {} }]);
    const relay = new Y.Doc();
    Y.applyUpdate(relay, Y.encodeStateAsUpdate(n.doc));
    const again = new SyncEngine();
    Y.applyUpdate(again.doc, Y.encodeStateAsUpdate(relay));
    eq('canvas entries survive a document re-encoded by a client that never opens them', again.read(clone(board0)).beatBoard.canvas.pos!.k0, { x: 0, y: 0 });
  }
  // Size: 300 cards x 50 moves (each its own transaction)
  {
    const p = newProject(blocks(['s1', 'scene', 'INT. A - DEN']));
    for (let i = 0; i < 300; i++) p.beatBoard.beats.push({ id: `c${i}`, title: '', text: '', color: '', laneId: 'lane1', start: 0, length: 4, comments: [] });
    const e = new SyncEngine();
    e.seed(p);
    const size0 = Y.encodeStateAsUpdate(e.doc).length;
    let cur = e.read(p);
    for (let m = 0; m < 50; m++) {
      for (let i = 0; i < 300; i++) cur.beatBoard.canvas.pos![`c${i}`] = { x: m * 13 + i, y: i * 7 };
      e.pushData(cur);
      cur = e.read(cur);
    }
    const grow = Y.encodeStateAsUpdate(e.doc).length - size0;
    console.log(`     (document growth for 300 cards x 50 moves: ${grow} B)`);
    eq('document growth for 300 cards x 50 moves stays under 256 kB', grow < 256 * 1024, true);
  }
}

{
  // F6b: peek shows the shared content now without moving the synchronised state – the next push still
  // knows a collaborator's new entry as unseen and never deletes it
  const a = new SyncEngine();
  const p0 = newProject([{ id: 'b1', type: 'action', text: 'Text.' } as Block]);
  a.seed(p0);
  const mine = a.read(newProject());
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const theirs = b.read(newProject());
  theirs.notes.push({ id: 'n1', blockId: 'b1', start: 0, end: 4, quote: 'Text', tag: 'tfix', text: 'poznámka', author: 'Jan', created: '', draft: '', resolved: false, replies: [] });
  b.pushData(theirs);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), REMOTE_ORIGIN);
  const peeked = a.peek(newProject());
  a.pushData(mine); // what was shown before the peek
  eq('F6b peek: the new note seen, and not deleted by the next push', [peeked.notes.length, a.read(newProject()).notes.length], [1, 1]);
}
// #249: a collaborator's type / synopsis / colour (set or removed) and their deleted element are never sent
// back by a push of a state that doesn't show them yet (the remote handler pushes before it reads).
{
  const p0 = newProject([{ id: 'x', type: 'action', text: 'X', synopsis: 'S', color: 'c' } as Block, { id: 'y', type: 'action', text: 'Y' }, { id: 'z', type: 'action', text: 'Z' }]);
  const a = new SyncEngine();
  const b = new SyncEngine();
  const net = link(a, b);
  a.seed(p0);
  net();
  const pa = a.read(p0);
  const pb = b.read(newProject());
  const stale = pa.blocks.map((x) => ({ ...x }));
  b.pushBlocks([{ id: 'x', type: 'character', text: 'X' }, { id: 'y', type: 'action', text: 'Y', synopsis: 'Nová', color: 'd' }, ...pb.blocks.slice(2).filter((x) => x.id !== 'z')]);
  net();
  // A shows the old state still; its push (+ an element of its own) must not undo B's changes.
  a.pushBlocks([...stale, { id: 'n', type: 'action', text: 'N' }]);
  net();
  const ra = a.read(pa).blocks;
  const rb = b.read(pb).blocks;
  eq('#249 B\'s type and removed synopsis / colour stay (both)', [ra[0], rb[0]], [{ id: 'x', type: 'character', text: 'X' }, { id: 'x', type: 'character', text: 'X' }]);
  eq('#249 B\'s new synopsis / colour stay', [ra[1].synopsis, ra[1].color, rb[1].synopsis, rb[1].color], ['Nová', 'd', 'Nová', 'd']);
  eq('#249 the element B deleted never comes back, A\'s new one arrives', [texts({ blocks: ra } as Project), texts({ blocks: rb } as Project)], [['x:X', 'y:Y', 'n:N'], ['x:X', 'y:Y', 'n:N']]);
  // A's own change of a field is still sent (and only that one).
  a.pushBlocks(ra.map((x) => (x.id === 'y' ? { ...x, color: 'e' } : x)));
  net();
  eq('#249 a change of one\'s own still goes out', [b.read(pb).blocks[1].color, b.read(pb).blocks[1].synopsis], ['e', 'Nová']);
}
// #249 (G4): a move pushed on a state that doesn't show a collaborator's type yet keeps their type.
{
  const p0 = newProject([{ id: 'x', type: 'action', text: 'X' }, { id: 'y', type: 'dialogue', text: 'Y' }, { id: 'z', type: 'action', text: 'Z' }]);
  const a = new SyncEngine();
  const b = new SyncEngine();
  const net = link(a, b);
  a.seed(p0);
  net();
  const pa = a.read(p0);
  const pb = b.read(newProject());
  b.pushBlocks(pb.blocks.map((x) => (x.id === 'y' ? { ...x, type: 'action' as const } : x)));
  net();
  const [x, y, z] = pa.blocks;
  a.pushBlocks([x, z, y]); // y moved after z, with its old type
  net();
  const show = (e: SyncEngine, p: Project) => e.read(p).blocks.map((q) => `${q.id}:${q.type}`);
  eq('#249 a move keeps their type, the order is mine', [show(a, pa), show(b, pb)], [['x:action', 'z:action', 'y:action'], ['x:action', 'z:action', 'y:action']]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
