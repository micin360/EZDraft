import * as Y from 'yjs';
import { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } from '../src/cloud/engine';
import { newProject, Block, Project } from '../src/types';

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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
