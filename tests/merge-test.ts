import { merge3, mergeJson, mergeText, sameContent, bumpRev } from '../src/local/merge';
import { stripMarkers } from '../src/conflicts';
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
  const m = merge3(base, l, r).project;
  eq('different blocks', texts(m), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna a čeká.', 'c1:PETR', 'd1:Ahoj, Jano.']);
}

// 2. Same line, different places
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr tiše sedí u okna.';
  r.blocks[1].text = 'Petr sedí u okna a čeká.';
  eq('same line merged', merge3(base, l, r).project.blocks[1].text, 'Petr tiše sedí u okna a čeká.');
}

// 3. Structure: local adds a block, remote deletes another
{
  const l = clone(base);
  const r = clone(base);
  l.blocks.splice(2, 0, B('a2', 'action', 'Vejde Jana.'));
  r.blocks.splice(3, 1);
  eq('insert + delete', texts(merge3(base, l, r).project), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna.', 'a2:Vejde Jana.', 'c1:PETR']);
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
  const m = merge3(b0, l, r).project;
  eq('beats merged', m.beatBoard.beats.map((b) => b.title), ['Hook L', 'Idea R']);
  eq('meta from remote', m.meta.author, 'Eva');
  eq('note from local', m.notes.map((n) => n.id), ['n1']);
}

// 5. Nothing changed on one side -> other side as is
{
  const l = clone(base);
  const r = clone(base);
  r.blocks[0].text = 'EXT. ULICE - NOC';
  const m = merge3(base, l, r).project;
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
    const m = merge3(b0, l, r).project;
    eq('canvas merge: move (local) + text (remote) of the same card', [m.beatBoard.canvas.pos!.x, m.beatBoard.beats[0].text], [{ x: 50, y: 5 }, 'text R']);
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    l.beatBoard.canvas.pos!.x = { x: 70, y: 7 };
    delete (r.beatBoard as { canvas?: unknown }).canvas; // saved by an old version
    r.beatBoard.beats[1].text = 'ze staré verze';
    const m = merge3(b0, l, r).project;
    eq('canvas merge: remote from an old version (no canvas) deletes nothing', [m.beatBoard.canvas, m.beatBoard.beats[1].text], [{ pos: { x: { x: 70, y: 7 }, y: { x: 10, y: 10 } }, type: { x: 'note' } }, 'ze staré verze']);
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    delete (l.beatBoard as { canvas?: unknown }).canvas;
    r.beatBoard.canvas.pos!.z = { x: 3, y: 3 };
    r.beatBoard.canvas.type!.y = 'turn';
    const m = merge3(b0, l, r).project;
    eq('canvas merge: local from an old version, remote moved and typed -> remote kept, nothing lost', m.beatBoard.canvas, { pos: { x: { x: 0, y: 0 }, y: { x: 10, y: 10 }, z: { x: 3, y: 3 } }, type: { x: 'note', y: 'turn' } });
  }
  {
    // #31 (1): a window whose base has no canvas (its file was saved by an old version) saves a known
    // but incomplete canvas while another window wrote the complete one -> union, nothing deleted.
    const old = clone(b0);
    delete (old.beatBoard as { canvas?: unknown }).canvas;
    const l = clone(b0);
    l.beatBoard.canvas = { pos: { x: { x: 90, y: 9 } } };
    const r = clone(b0);
    const m = merge3(old, l, r).project;
    eq('canvas merge: base without canvas + incomplete local + complete remote -> union, nothing lost', m.beatBoard.canvas, { pos: { x: { x: 90, y: 9 }, y: { x: 10, y: 10 } }, type: { x: 'note' } });
  }
  {
    // D-087 (5): a canvas part neither side knows stays unknown (never a known, empty / incomplete one)
    const old = (p: Project, ...parts: ('pos' | 'type')[]) => {
      const c = clone(p);
      if (!parts.length) delete (c.beatBoard as { canvas?: unknown }).canvas;
      for (const part of parts) delete c.beatBoard.canvas[part];
      return c;
    };
    const both = merge3(old(b0), old(b0), old(b0)).project;
    eq('canvas merge: no side knows the canvas -> both parts stay unknown', [both.beatBoard.canvas.pos, both.beatBoard.canvas.type], [undefined, undefined]);
    const known = merge3(b0, old(b0), old(b0)).project;
    eq('canvas merge: only the base knows it -> still unknown (the shared document may hold more)', [known.beatBoard.canvas.pos, known.beatBoard.canvas.type], [undefined, undefined]);
    const l = clone(b0);
    l.beatBoard.canvas.pos!.x = { x: 5, y: 5 };
    const r = clone(b0);
    r.beatBoard.canvas = { pos: { y: { x: 10, y: 10 } } };
    const half = merge3(old(b0), old(l, 'type'), r).project;
    eq('canvas merge: types unknown on both sides, positions known -> positions merged, types unknown', [half.beatBoard.canvas.pos, half.beatBoard.canvas.type], [{ x: { x: 5, y: 5 }, y: { x: 10, y: 10 } }, undefined]);
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    delete l.beatBoard.canvas.pos!.y; // local: back to the automatic layout
    delete l.beatBoard.canvas.type!.x; // local: back to the default type
    const m = merge3(b0, l, r).project;
    eq('canvas merge: removing a position / type on one side is a real deletion', m.beatBoard.canvas, { pos: { x: { x: 0, y: 0 } }, type: {} });
  }
  {
    const l = clone(b0);
    const r = clone(b0);
    l.beatBoard.canvas.pos!.y = { x: 1, y: 1 };
    r.beatBoard.canvas.pos!.y = { x: 2, y: 2 };
    // Like any item moved on both sides: one of the two wins (Yjs client order), the other card is untouched.
    const m = merge3(b0, l, r).project.beatBoard.canvas.pos!;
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
  eq('merged rev is newer', merge3(base, l, r).project.rev?.version, 3);
}

// ==================================================================== D-035: no duplicated text, nothing lost
const one = (t: string) => newProject([B('x', 'action', t)]);
const m3 = (b: string, l: string, r: string) => merge3(one(b), one(l), one(r)).project.blocks[0].text;
eq('T1: the same insertion on both sides counts once', m3('Ahoj ', 'Ahoj XYZ', 'Ahoj XYZ'), 'Ahoj XYZ');
eq('T2: one change contains the other -> the longer (both orders)', [m3('Ahoj ', 'Ahoj XYZW', 'Ahoj XYZ'), m3('Ahoj ', 'Ahoj XYZ', 'Ahoj XYZW')], ['Ahoj XYZW', 'Ahoj XYZW']);
eq('T3: the same replacement / the same deletion on both sides', [m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Jano'), m3('Ahoj Petře!', 'Ahoj!', 'Ahoj!')], ['Ahoj Jano', 'Ahoj!']);
eq('T4: replacement + insertion right after it -> a marker (D-063, neighbouring)', m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Petře!'), 'Ahoj Jano ⟦druhá verze: Ahoj Petře!⟧');
eq('T5: neighbouring words changed on each side -> a marker (D-063)', m3('A B C', 'a B c', 'A b C'), 'a B c ⟦druhá verze: A b C⟧');
eq('T5b: edits apart (an unchanged word between) -> both', m3('A x B y C', 'a x B y C', 'A x B y c'), 'a x B y c');
{
  const runs = new Set<string>();
  for (let i = 0; i < 50; i++) runs.add(m3('Ahoj Petře', 'Ahoj Jano', 'Ahoj Evo'));
  eq('T6: really different changes in the same place -> local + marker, the same every time', [...runs], ['Ahoj Jano ⟦druhá verze: Ahoj Evo⟧']);
}
{
  const l = clone(base);
  const r = clone(base);
  const [a1] = l.blocks.splice(1, 1);
  l.blocks.push(a1); // local moves a1 to the end
  r.blocks[1].text = 'Petr sedí u okna – opraveno.'; // remote edits a1
  const m = merge3(base, l, r).project;
  eq('T7: element moved on one side, its text edited on the other -> moved AND edited', texts(m), ['s1:INT. KAVÁRNA - DEN', 'c1:PETR', 'd1:Ahoj.', 'a1:Petr sedí u okna – opraveno.']);
}
{
  const l = clone(base);
  const r = clone(base);
  const [d1] = l.blocks.splice(3, 1);
  l.blocks.unshift(d1); // last element to the start
  r.blocks[1].text = 'Petr sedí u okna a pije kávu.'; // an element that wasn't moved
  eq('T8: a move on one side keeps an edit of another element on the other', merge3(base, l, r).project.blocks.find((b) => b.id === 'a1')!.text, 'Petr sedí u okna a pije kávu.');
}
{
  const l = clone(base);
  const r = clone(base);
  l.blocks.push(B('n1', 'action', 'Tex'));
  r.blocks.push(B('n1', 'action', 'Text'));
  const m = merge3(base, l, r).project;
  eq('T9: the same new element on both sides (other states) -> once, the longer text', m.blocks.filter((b) => b.id === 'n1').map((b) => b.text), ['Text']);
  const m2 = merge3(base, r, l).project; // the other way round
  eq('T9: … whichever side has the longer one', m2.blocks.filter((b) => b.id === 'n1').map((b) => b.text), ['Text']);
}
{
  const orders = new Set<string>();
  for (let i = 0; i < 30; i++) {
    const l = clone(base);
    const r = clone(base);
    l.blocks.splice(2, 0, B('nl', 'action', 'Nový lokálně.'));
    r.blocks.splice(2, 0, B('nr', 'action', 'Nový na disku.'));
    orders.add(merge3(base, l, r).project.blocks.map((b) => b.id).join(','));
  }
  eq('two new elements at the same place on both sides: both, always in the same order', [orders.size, [...orders][0].includes('nl') && [...orders][0].includes('nr')], [1, true]);
}
eq('T10: the same insertion plus another edit elsewhere in the element', m3('Ahoj Petře, jak se máš?', 'Ahoj XYZ Petře, jak se máš!', 'Ahoj XYZ Petře, jak se máš?'), 'Ahoj XYZ Petře, jak se máš!');
{
  const t = m3('A😀', 'A😁', 'A😂');
  eq('T11: emoji are never split (no lone surrogate), both kept', [/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(t), t], [false, 'A😁 ⟦druhá verze: A😂⟧']);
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
  const m2 = merge3(b0, l2, r2).project.blocks[0];
  eq('T12: synopsis once when equal; both when different; type / colour from the side that changed it', [merge3(b0, l, r).project.blocks[0].synopsis, m2.synopsis, m2.type, m2.color], ['Petr čeká na Janu.', 'Petr spí. ⟦druhá verze: Petr čte.⟧', 'dialogue', '#e5484d']);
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
  const m = merge3(nb, l, r).project;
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

// ==================================================================== G4 review: adjacent edits, values, fuzz with exact oracles
{
  const cases: [string, string, string, string][] = [
    ['jde domů.', 'jde rychle domů.', 'Petr jde rychle domů.', 'Petr jde rychle domů.'],
    // D-063: changed differently in the same / a neighbouring place -> a conflict ('!'): the local
    // version stays, the other is in a marker – never glued, never duplicated.
    ['Ahoj.', 'Ahoj Petře', 'Ahoj Petře.', '!'],
    ['Ahoj,', 'Ahoj Petře', 'Ahoj, Petře', '!'],
    ['Ahoj.', 'Ahoj Petře, jak se máš?', 'Ahoj Petře.', '!'],
    ['Ahoj Petře', 'Ahoj Jano', 'Ahoj pane Petře', '!'],
    ['aaa x', 'aa x', 'aaa y', '!'],
  ];
  const got = cases.map(([b, l, r]) => [mergeText(b, l, r).text, mergeText(b, r, l).text]);
  eq('adjacent / overlapping edits: merged when certain, else a marker (both orders)', got, cases.map(([, l, r, x]) => (x === '!' ? [`${l} ⟦druhá verze: ${r}⟧`, `${r} ⟦druhá verze: ${l}⟧`] : [x, x])));
  eq('the same space deleted on one side, the word rewritten on the other: nothing lost', mergeText('Jde  domů.', 'Jde domů.', 'Šel domů.').text.includes('Šel'), true);
  eq('an emoji deleted on one side, text added after it on the other: both happen, no lone surrogate', mergeText('Ahoj 😀', 'Ahoj ', 'Ahoj 😀!').text, 'Ahoj ⟦druhá verze: Ahoj 😀!⟧ ');
}
{
  // Values that are not free text: one value, a conflict -> local (never a mix)
  const b0 = clone(base);
  b0.schedule.days.push({ id: 'd1', date: '2026-11-19', title: 'Den 1', callTime: '06:00', notes: '', items: [{ id: 's1', sceneId: 's1' } as never] }, { id: 'd2', date: '2026-11-20', title: 'Den 2', callTime: '07:00', notes: '', items: [] }, { id: 'd3', date: '2026-11-21', title: 'Den 3', callTime: '08:00', notes: '', items: [] });
  b0.bible.entities.push({ id: 'e1', kind: 'character', name: 'Petr', description: 'Hrdina.', aliases: ['Péťa'], images: [] } as never);
  const nb = normalizeProject(clone(b0));
  const l = clone(nb);
  const r = clone(nb);
  // the same strip moved to different days on each side
  l.schedule.days[1].items.push(l.schedule.days[0].items.shift()!);
  r.schedule.days[2].items.push(r.schedule.days[0].items.shift()!);
  l.schedule.days[0].date = '2026-11-22';
  r.schedule.days[0].date = '2026-11-23';
  l.schedule.days[0].callTime = '05:30';
  r.schedule.days[0].callTime = '09:15';
  (l.bible.entities[0] as { kind: string }).kind = 'location';
  (r.bible.entities[0] as { kind: string }).kind = 'prop';
  (l.bible.entities[0] as { aliases: string[] }).aliases.push('Petrík');
  (r.bible.entities[0] as { aliases: string[] }).aliases.push('Pepa');
  const m = normalizeProject(merge3(nb, l, r).project);
  const where = m.schedule.days.filter((d) => d.items.some((x) => x.id === 's1')).map((d) => d.id);
  eq('strip moved to different days on both sides: in exactly one day (local)', where, ['d2']);
  eq('date and call time: the local value, valid (not a mix, not emptied)', [m.schedule.days[0].date, m.schedule.days[0].callTime], ['2026-11-22', '05:30']);
  eq('Bible kind changed on both sides: the item stays, local kind', [m.bible.entities.length, m.bible.entities[0]?.kind], [1, 'location']);
  eq('aliases added on both sides: both kept', [...((m.bible.entities[0] as { aliases?: string[] })?.aliases ?? [])].sort(), ['Pepa', 'Petrík', 'Péťa']);
}
{
  // Nested list item deleted on one side, another added on the other; local order first
  const b0 = clone(base);
  b0.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'x', author: 'Eva', created: '', draft: '', resolved: false, replies: [{ id: 'r1', author: 'A', text: '1', created: '' }, { id: 'r2', author: 'A', text: '2', created: '' }] as never });
  const nb = normalizeProject(clone(b0));
  const l = clone(nb);
  const r = clone(nb);
  l.notes[0].replies = l.notes[0].replies.filter((x) => (x as { id: string }).id !== 'r1');
  r.notes[0].replies.push({ id: 'r3', author: 'B', text: '3', created: '' } as never);
  l.notes[0].text = 'změněno lokálně';
  const m = merge3(nb, l, r).project;
  eq('replies: deleted on one side, added on the other -> [r2, r3]', m.notes[0].replies.map((x) => (x as { id: string }).id), ['r2', 'r3']);
  eq('mergeJson merges a free-text field against its base', mergeJson({ text: 'A B C' }, { text: 'a B C' }, { text: 'A B c' }), { text: 'a B c' });
  eq('mergeJson: a non-text string (id, date) is one value – local', mergeJson({ day: 'd1' }, { day: 'd2' }, { day: 'd3' }), { day: 'd2' });
  eq('mergeJson: a list of simple values – removed on one side, added on the other', mergeJson({ aliases: ['a', 'b'] }, { aliases: ['b'] }, { aliases: ['a', 'b', 'c'] }), { aliases: ['b', 'c'] });
  eq('mergeJson: … and removed on the remote side while local added', mergeJson({ aliases: ['a', 'b'] }, { aliases: ['a', 'b', 'x'] }, { aliases: ['b'] }), { aliases: ['b', 'x'] });
}
{
  // Element type / colour changed differently on both sides -> local; new on both sides with other types -> local
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].type = 'dialogue';
  r.blocks[1].type = 'character';
  l.blocks[1].color = '#111111';
  r.blocks[1].color = '#222222';
  l.blocks.push(B('nn', 'action', 'Nový.'));
  r.blocks.push(B('nn', 'dialogue', 'Nový.'));
  const m = merge3(base, l, r).project;
  eq('type / colour changed differently on both sides -> local; new on both with other types -> local', [m.blocks[1].type, m.blocks[1].color, m.blocks.find((b) => b.id === 'nn')?.type], ['dialogue', '#111111', 'action']);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.blocks.splice(1, 1); // local deletes a1
  r2.blocks[1].text = 'Petr sedí u okna – upraveno.';
  eq('an element deleted on one side and edited on the other: deleted (D-035)', merge3(base, l2, r2).project.blocks.some((b) => b.id === 'a1'), false);
}
{
  // Long texts: a big rewrite on one side and a small fix on the other – nothing lost, fast
  const words = (n: number, w: string) => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ');
  const b0 = words(800, 'slovo');
  const l = words(800, 'nove'); // everything rewritten (more than 500 changed tokens)
  const r = b0.replace('slovo799', 'slovo799!');
  const t0 = performance.now();
  const x = mergeText(b0, l, r);
  const dt = performance.now() - t0;
  eq('very different long texts: the local rewrite is kept (nothing silently dropped)', x.text.includes('nove0') && x.text.includes('nove799'), true);
  eq('very different long texts: fast (< 500 ms)', dt < 500, true);
}
{
  // Fuzz with exact oracles: every token unique (private-use code points) -> each inserted token must
  // be in the result exactly once; a base token kept by both sides at least once (exactly once w/o conflict).
  let seed = 777;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let next = 0xe000;
  const fresh = () => String.fromCodePoint(next++);
  const sep = () => [' ', ' ', '\n', ', '][Math.floor(rnd() * 4)];
  const mk = (n: number) => Array.from({ length: n }, () => fresh() + sep());
  const editOf = (b: string[], inserts: string[]) => {
    const c = [...b];
    for (let k = 0; k < 1 + Math.floor(rnd() * 3); k++) {
      const at = Math.floor(rnd() * (c.length + 1));
      const del = rnd() < 0.4 ? Math.floor(rnd() * 2) : 0;
      const ins = Array.from({ length: Math.floor(rnd() * 3) }, () => {
        const t = fresh();
        inserts.push(t);
        return t + ' ';
      });
      c.splice(at, del, ...ins);
    }
    return c;
  };
  const count = (t: string, ch: string) => t.split(ch).length - 1;
  let lost = 0;
  let dup = 0;
  let baseLost = 0;
  let asym = 0;
  for (let i = 0; i < 600; i++) {
    const b = mk(4 + Math.floor(rnd() * 12));
    const li: string[] = [];
    const ri: string[] = [];
    // half of the cases: the remote side is an intermediate state of the local typing
    const r = editOf(b, ri);
    const l = rnd() < 0.5 ? editOf(r, li) : editOf(b, li);
    const inserted = l === r ? li : [...li, ...ri];
    const B0 = b.join('');
    const L0 = l.join('');
    const R0 = r.join('');
    const res = mergeText(B0, L0, R0);
    const res2 = mergeText(B0, R0, L0);
    for (const t of new Set([...li, ...ri])) {
      const inL = L0.includes(t);
      const inR = R0.includes(t);
      if (!inL && !inR) continue; // deleted again on the side that typed it (intermediate state)
      const c = count(res.text, t);
      if (c === 0) lost++;
      // D-063: the text outside markers (the kept version) never repeats a typed token.
      if (count(stripMarkers(res.text), t) > 1) dup++;
    }
    for (const tok of b) {
      const ch = tok[0];
      if (L0.includes(ch) && R0.includes(ch)) {
        const c = count(res.text, ch);
        if (c === 0 || (!res.conflict && c > 1)) baseLost++;
      }
    }
    if (res.conflict !== res2.conflict || (!res.conflict && res.text !== res2.text)) asym++;
    void inserted;
  }
  eq('fuzz 600 (unique tokens): no inserted token lost', lost, 0);
  // D-063: conflicts are markers – the kept text never repeats a typed token (the old known limit is gone).
  eq('fuzz 600: a typed token never repeated in the kept text', dup, 0);
  eq('fuzz 600: a base token kept by both sides is there (once without a conflict)', baseLost, 0);
  eq('fuzz 600: symmetric (same conflict flag; same result without a conflict)', asym, 0);
}

// ==================================================================== G4 round 2: proofreading, deletions, whole words (both orders)
{
  const cases: [string, string, string, string][] = [
    // D-063: '!' = changed differently in the same / a neighbouring place -> marker, local first.
    ['Petrr jde domů', 'Petr jde domů', 'Petrr, jde domů', '!'],
    ['Petr jdee', 'Petr jde', 'Petr jdee domů.', '!'],
    ['Ptr šl domů.', 'Petr šel domů.', 'Petr šl domů.', 'Petr šel domů.'],
    ['Ptr šl domů.', 'Petr šel domů.', 'Ptr šel domů.', 'Petr šel domů.'],
    ['Ptr jdee domů.', 'Petr jde domů.', 'Petr jdee domů.', 'Petr jde domů.'],
    ['Petr přijde a sedne si.', 'Petr přijde. Sedne si.', 'Petr vejde a sedne si.', '!'],
    ['Petr velmi rychle běží.', 'Petr rychle běží.', 'Petr velmi běží.', '!'],
    ['a b c d', 'a c d', 'a b d', '!'],
    ['Petr velmi rychle běží.', 'Petr rychle běží.', 'Petr velmi pomalu běží.', '!'],
    ['Jde', 'Jde domů', 'Jdeme', '!'],
    ['Petr', 'Petr Novák', 'Petra', '!'],
    ['Petr', 'Petr rád jde rychle domů.', 'Petr jde domů.', 'Petr rád jde rychle domů.'],
    ['Petr', 'Pavel Novák', 'Petr Novák', '!'],
    ['', 'Petr jde domů', 'Petr jde ven', '!'],
    ['', 'Jde domů.', 'Běží domů.', '!'],
  ];
  const got = cases.map(([b, l, r]) => [mergeText(b, l, r).text, mergeText(b, r, l).text]);
  eq('round 2: merged when certain, else a marker with the other version – both orders', got, cases.map(([, l, r, x]) => (x === '!' ? [`${l} ⟦druhá verze: ${r}⟧`, `${r} ⟦druhá verze: ${l}⟧`] : [x, x])));
  eq('no part of a word is glued to another (e.g. "do" -> "k" vs "domů")', mergeText('Petr jde do', 'Petr jde k', 'Petr jde domů').text, 'Petr jde k ⟦druhá verze: Petr jde domů⟧');
  eq('a number is never made up from two (Den 1 -> 12 vs 3)', mergeText('Den 1', 'Den 12', 'Den 3').text, 'Den 12 ⟦druhá verze: Den 3⟧');
}
{
  // __proto__ in data never changes the prototype of the result
  const m = mergeJson({ a: 1 }, JSON.parse('{"__proto__":{"p":1},"a":2}'), { a: 3 }) as Record<string, unknown>;
  eq('mergeJson: a "__proto__" key is ignored', [Object.getPrototypeOf(m) === Object.prototype, (m as { p?: number }).p, m.a], [true, undefined, 2]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
