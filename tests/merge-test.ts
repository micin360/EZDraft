import { merge3, mergeJson, mergeText, sameContent, bumpRev } from '../src/local/merge';
import { newProject, normalizeProject, Block, Project } from '../src/types';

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

// ==================================================================== D-035: no duplicated text, nothing lost
const one = (t: string) => newProject([B('x', 'action', t)]);
const m3 = (b: string, l: string, r: string) => merge3(one(b), one(l), one(r)).blocks[0].text;
eq('T1: the same insertion on both sides counts once', m3('Ahoj ', 'Ahoj XYZ', 'Ahoj XYZ'), 'Ahoj XYZ');
eq('T2: one change contains the other -> the longer (both orders)', [m3('Ahoj ', 'Ahoj XYZW', 'Ahoj XYZ'), m3('Ahoj ', 'Ahoj XYZ', 'Ahoj XYZW')], ['Ahoj XYZW', 'Ahoj XYZW']);
eq('T3: the same replacement / the same deletion on both sides', [m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Jano'), m3('Ahoj Petře!', 'Ahoj!', 'Ahoj!')], ['Ahoj Jano', 'Ahoj!']);
eq('T4: replacement + insertion at its end', m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Petře!'), 'Ahoj Jano!');
eq('T5: several edits in one element', m3('A B C', 'a B c', 'A b C'), 'a b c');
{
  const runs = new Set<string>();
  for (let i = 0; i < 50; i++) runs.add(m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Evo'));
  eq('T6: really different changes in the same place -> both, local first, the same every time', [...runs], ['Ahoj JanoEvo']);
}
{
  const l = clone(base);
  const r = clone(base);
  const [a1] = l.blocks.splice(1, 1);
  l.blocks.push(a1); // local moves a1 to the end
  r.blocks[1].text = 'Petr sedí u okna – opraveno.'; // remote edits a1
  const m = merge3(base, l, r);
  eq('T7: element moved on one side, its text edited on the other -> moved AND edited', texts(m), ['s1:INT. KAVÁRNA - DEN', 'c1:PETR', 'd1:Ahoj.', 'a1:Petr sedí u okna – opraveno.']);
}
{
  const l = clone(base);
  const r = clone(base);
  const [d1] = l.blocks.splice(3, 1);
  l.blocks.unshift(d1); // last element to the start
  r.blocks[1].text = 'Petr sedí u okna a pije kávu.'; // an element that wasn't moved
  eq('T8: a move on one side keeps an edit of another element on the other', merge3(base, l, r).blocks.find((b) => b.id === 'a1')!.text, 'Petr sedí u okna a pije kávu.');
}
{
  const l = clone(base);
  const r = clone(base);
  l.blocks.push(B('n1', 'action', 'Tex'));
  r.blocks.push(B('n1', 'action', 'Text'));
  const m = merge3(base, l, r);
  eq('T9: the same new element on both sides (other states) -> once, the longer text', m.blocks.filter((b) => b.id === 'n1').map((b) => b.text), ['Text']);
  const m2 = merge3(base, r, l); // the other way round
  eq('T9: … whichever side has the longer one', m2.blocks.filter((b) => b.id === 'n1').map((b) => b.text), ['Text']);
}
{
  const orders = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const l = clone(base);
    const r = clone(base);
    l.blocks.splice(2, 0, B('nl', 'action', 'Nový lokálně.'));
    r.blocks.splice(2, 0, B('nr', 'action', 'Nový na disku.'));
    orders.add(merge3(base, l, r).blocks.map((b) => b.id).join(','));
  }
  eq('two new elements at the same place on both sides: both, always in the same order', [orders.size, [...orders][0].includes('nl') && [...orders][0].includes('nr')], [1, true]);
}
eq('T10: the same insertion plus another edit elsewhere in the element', m3('Ahoj Petře, jak se máš?', 'Ahoj XYZ Petře, jak se máš!', 'Ahoj XYZ Petře, jak se máš?'), 'Ahoj XYZ Petře, jak se máš!');
{
  const t = m3('A😀', 'A😁', 'A😂');
  eq('T11: emoji are never split (no lone surrogate), both kept', [/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t), t], [false, 'A😁😂']);
}
{
  const b0 = one('x');
  b0.blocks[0].synopsis = 'Petr čeká.';
  const l = clone(b0);
  const r = clone(b0);
  l.blocks[0].synopsis = 'Petr čeká na Janu.';
  r.blocks[0].synopsis = 'Petr čeká na Janu.';
  const l2 = clone(b0);
  const r2 = clone(b0);
  l2.blocks[0].synopsis = 'Petr spí.';
  r2.blocks[0].synopsis = 'Petr čte.';
  l2.blocks[0].type = 'dialogue';
  r2.blocks[0].color = '#e5484d';
  const m2 = merge3(b0, l2, r2).blocks[0];
  eq('T12: synopsis once when equal; both when different; type / colour from the side that changed it', [merge3(b0, l, r).blocks[0].synopsis, m2.synopsis, m2.type, m2.color], ['Petr čeká na Janu.', 'Petr spíčte.', 'dialogue', '#e5484d']);
}
{
  // T14: other items field by field
  const b0 = clone(base);
  b0.meta.author = 'Eva';
  b0.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'poznámka', author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  b0.bible.entities.push({ id: 'e1', kind: 'character', name: 'Petr', description: 'Hlavní hrdina.' } as never, { id: 'e2', kind: 'character', name: 'Jana', description: 'Kamarádka.' } as never, { id: 'e3', kind: 'character', name: 'Karel', description: 'Soused.' } as never);
  const nb = normalizeProject(clone(b0)); // as every project in the app
  const l = clone(nb);
  const r = clone(nb);
  l.meta.title = 'Film – nový název';
  r.meta.author = 'Eva Nová';
  l.notes[0].replies.push({ id: 'rl', author: 'Eva', text: 'odpověď A', created: '' } as never);
  r.notes[0].replies.push({ id: 'rr', author: 'Jan', text: 'odpověď B', created: '' } as never);
  l.bible.entities.splice(0, 1); // local deletes Petr (shifts the order of the others)
  (r.bible.entities[2] as { description: string }).description = 'Soused odvedle.'; // remote edits Karel
  const m = merge3(nb, l, r);
  eq('T14: title page – title and author changed on different sides -> both', [m.meta.title, m.meta.author], ['Film – nový název', 'Eva Nová']);
  eq('T14: replies to the same note on both sides -> both', m.notes[0].replies.map((x) => (x as { id: string }).id).sort(), ['rl', 'rr']);
  eq('T14: a Bible item deleted on one side, another edited on the other -> both happen', [m.bible.entities.map((e) => e.id), (m.bible.entities.find((e) => e.id === 'e3') as { description: string } | undefined)?.description], [['e2', 'e3'], 'Soused odvedle.']);
}
{
  // mergeJson rules
  eq('mergeJson: deleted on one side, changed on the other -> the change; deleted and unchanged -> deleted', [
    mergeJson({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 3 }),
    mergeJson({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 2 }),
  ], [{ a: 1, b: 3 }, { a: 1 }]);
  eq('mergeJson: a really conflicting number -> local', mergeJson({ x: 1 }, { x: 2 }, { x: 3 }), { x: 2 });
  eq('mergeJson: a text field changed on both sides is merged like text', mergeJson({ text: 'Ahoj ' }, { text: 'Ahoj XYZ' }, { text: 'Ahoj XYZW' }), { text: 'Ahoj XYZW' });
}
{
  // Fuzz (seeded): identities, nothing inserted is lost, valid UTF-16, deterministic
  let seed = 12345;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  const alpha = ['a', 'b', 'č', ' ', '😀', 'X'];
  const word = (n: number) => Array.from({ length: n }, () => alpha[Math.floor(rnd() * alpha.length)]).join('');
  const edit = (t: string) => {
    const c = Array.from(t);
    for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) {
      const at = Math.floor(rnd() * (c.length + 1));
      const del = Math.floor(rnd() * 3);
      c.splice(at, del, ...Array.from(word(Math.floor(rnd() * 4))));
    }
    return c.join('');
  };
  let bad = 0;
  let lostInsert = 0;
  for (let i = 0; i < 500; i++) {
    const b0 = word(5 + Math.floor(rnd() * 15));
    const l = edit(b0);
    const r = edit(b0);
    const x = mergeText(b0, l, r).text;
    if (mergeText(b0, l, l).text !== l || mergeText(b0, l, b0).text !== l || mergeText(b0, b0, r).text !== r) bad++;
    if (/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(x)) bad++;
    if (mergeText(b0, l, r).text !== x) bad++;
    // every character added on either side (a code point not in the base) is in the result
    const added = (t: string) => Array.from(t).filter((ch) => !b0.includes(ch));
    for (const ch of [...added(l), ...added(r)]) if (!x.includes(ch)) lostInsert++;
  }
  eq('fuzz 500: identities, valid UTF-16, deterministic', bad, 0);
  eq('fuzz 500: no added character is lost', lostInsert, 0);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
