import { merge3, sameContent, bumpRev } from '../src/local/merge';
import { newProject, Block, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const texts = (p: Project) => p.blocks.map((b) => `${b.id}:${b.text}`);

const base = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí u okna.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.')]);
base.meta.title = 'Film';

// 1. Different blocks edited on each side
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr sedí u okna a čeká.';
  r.blocks[3].text = 'Ahoj, Jano.';
  const m = merge3(base, l, r);
  eq('different blocks', texts(m), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna a čeká.', 'c1:PETR', 'd1:Ahoj, Jano.']);
}

// 2. Same line, different places
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr tiše sedí u okna.';
  r.blocks[1].text = 'Petr sedí u okna a čeká.';
  eq('same line merged', merge3(base, l, r).blocks[1].text, 'Petr tiše sedí u okna a čeká.');
}

// 3. Structure: local adds a block, remote deletes another
{
  const l = clone(base);
  const r = clone(base);
  l.blocks.splice(2, 0, B('a2', 'action', 'Vejde Jana.'));
  r.blocks.splice(3, 1);
  eq('insert + delete', texts(merge3(base, l, r)), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna.', 'a2:Vejde Jana.', 'c1:PETR']);
}

// 4. Data: beats / notes / meta changed on different sides
{
  const b0 = clone(base);
  // Current Beat Board model: beats sit in a lane at a time on the timeline (default lanes lane1–lane3).
  b0.beatBoard.beats = [
    { id: 'x', title: 'Hook', text: '', color: '', laneId: 'lane1', start: 0, length: 4, comments: [] },
    { id: 'y', title: 'Idea', text: '', color: '', laneId: 'lane2', start: 30, length: 4, comments: [] },
  ];
  const l = clone(b0);
  const r = clone(b0);
  l.beatBoard.beats[0].title = 'Hook L';
  r.beatBoard.beats[1].title = 'Idea R';
  r.meta.author = 'Eva';
  l.notes = [{ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'x', author: 'Jan', created: '', draft: '', resolved: false, replies: [] }];
  const m = merge3(b0, l, r);
  eq('beats merged', m.beatBoard.beats.map((b) => b.title), ['Hook L', 'Idea R']);
  eq('meta from remote', m.meta.author, 'Eva');
  eq('note from local', m.notes.map((n) => n.id), ['n1']);
}

// 5. Nothing changed on one side -> other side as is
{
  const l = clone(base);
  const r = clone(base);
  r.blocks[0].text = 'EXT. ULICE - NOC';
  const m = merge3(base, l, r);
  eq('one-sided change', texts(m), texts(r));
  eq('sameContent', sameContent(m, r), true);
}

// 7. Beat Board canvas (positions, card types)
{
  const b0 = clone(base);
  for (const id of ['x', 'y', 'z']) b0.beatBoard.beats.push({ id, title: id, text: '', color: '', laneId: 'lane1', start: 1, length: 4, comments: [] });
  b0.beatBoard.canvas = { pos: { x: { x: 0, y: 0 }, y: { x: 10, y: 10 } }, type: { x: 'note' } };
  {
    const l = clone(b0);
    const r = clone(b0);
    l.beatBoard.canvas.pos!.x = { x: 50, y: 5 };
    r.beatBoard.beats[0].text = 'text R';
    const m = merge3(b0, l, r);
    eq('canvas merge: move (local) + text (remote) of the same card', [m.beatBoard.canvas.pos!.x, m.beatBoard.beats[0].text], [{ x: 50, y: 5 }, 'text R']);
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    l.beatBoard.canvas.pos!.x = { x: 70, y: 7 };
    delete (r.beatBoard as { canvas?: unknown }).canvas; // saved by an old version
    r.beatBoard.beats[1].text = 'ze staré verze';
    const m = merge3(b0, l, r);
    eq('canvas merge: remote from an old version (no canvas) deletes nothing', [m.beatBoard.canvas, m.beatBoard.beats[1].text], [{ pos: { x: { x: 70, y: 7 }, y: { x: 10, y: 10 } }, type: { x: 'note' } }, 'ze staré verze']);
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    delete (l.beatBoard as { canvas?: unknown }).canvas;
    r.beatBoard.canvas.pos!.z = { x: 3, y: 3 };
    r.beatBoard.canvas.type!.y = 'turn';
    const m = merge3(b0, l, r);
    eq('canvas merge: local from an old version, remote moved and typed -> remote kept, nothing lost', m.beatBoard.canvas, { pos: { x: { x: 0, y: 0 }, y: { x: 10, y: 10 }, z: { x: 3, y: 3 } }, type: { x: 'note', y: 'turn' } });
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    delete l.beatBoard.canvas.pos!.y; // local: back to the automatic layout
    delete l.beatBoard.canvas.type!.x; // local: back to the default type
    const m = merge3(b0, l, r);
    eq('canvas merge: removing a position / type on one side is a real deletion', m.beatBoard.canvas, { pos: { x: { x: 0, y: 0 } }, type: {} });
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    l.beatBoard.canvas.pos!.y = { x: 1, y: 1 };
    r.beatBoard.canvas.pos!.y = { x: 2, y: 2 };
    // Like any item moved on both sides: one of the two wins (Yjs client order), the other card is untouched.
    const m = merge3(b0, l, r).beatBoard.canvas.pos!;
    eq('canvas merge: same card moved on both sides -> one of the two positions, others untouched', [[1, 2].includes(m.y.x), m.x], [true, { x: 0, y: 0 }]);
  }
  {
    const a = clone(b0);
    const c = clone(b0);
    c.beatBoard.view.canvas = { x: 100, y: 100, zoom: 2 };
    eq('canvas: only the local canvas view differs -> same content', sameContent(a, c), true);
    c.beatBoard.canvas.pos!.x = { x: 1, y: 0 };
    eq('canvas: a moved card is a content change', sameContent(a, c), false);
  }
}

// 6. Revision stamps
{
  const l = bumpRev(clone(base));
  const r = bumpRev(bumpRev(clone(base)));
  eq('bumpRev', [l.rev?.version, r.rev?.version], [1, 2]);
  eq('merged rev is newer', merge3(base, l, r).rev?.version, 3);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
