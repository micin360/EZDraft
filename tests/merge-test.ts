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

// 6. Revision stamps
{
  const l = bumpRev(clone(base));
  const r = bumpRev(bumpRev(clone(base)));
  eq('bumpRev', [l.rev?.version, r.rev?.version], [1, 2]);
  eq('merged rev is newer', merge3(base, l, r).rev?.version, 3);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
