import { laterBranchLink, merge3, CAREFUL_SENTENCE, TAKEN_SENTENCE, takeLaterBranchLink, mergeJson, mergeNotice, mergeText, sameContent, bumpRev } from '../src/local/merge';
import { cpuMs } from './cputime';
import { stripMarkers, isMarker, markerOther, valueConflictId, valueHash, placeLabel, resolveConflict } from '../src/conflicts';
import { shownVersion } from '../src/conflictwords';
import { mergeMarked } from '../src/local/mergetext';
import { mergeMarked as mergeMarkedV1 } from './fixtures/mergetext-v1';
import { newProject, normalizeProject, Block, Project } from '../src/types';
import { APP_LEVEL, copyRev, follows, NewerVersion, nextRev } from '../src/caps';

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
    // D-090 (5): a canvas part neither side knows stays unknown (never a known, empty / incomplete one)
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
  const t0 = cpuMs();
  const x = mergeText(b0, l, r);
  const dt = cpuMs() - t0;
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

// ==================================================================== #32: split / joined elements
{
  const P = (bs: Block[]) => newProject(bs);
  const run = (b: Project, l: Project, r: Project) => {
    const m = merge3(b, l, r);
    return { t: texts(m.project), rec: m.report.found.map((f) => `${f.place?.item}=${f.other}`), lost: m.report.lostBlocks, split: m.report.splitBlocks ?? 0, m };
  };
  // Both orders of the sides, the same result; merging the result again changes nothing.
  const both = (name: string, b: Project, x: Project, y: Project, t: string[], rec: string[] = []) => {
    const a = run(b, x, y);
    const c = run(b, y, x);
    eq(`${name}: X local`, [a.t, a.rec], [t, rec]);
    eq(`${name}: Y local`, [c.t, c.rec], [t, rec]);
    for (const [k, l, r] of [
      ['M,X', a.m.project, x],
      ['M,Y', a.m.project, y],
      ['X,M', x, a.m.project],
      ['Y,M', y, a.m.project],
    ] as const) {
      const again = run(b, l, r);
      eq(`${name}: merged again (${k}) changes nothing`, [again.t, again.rec.length], [t, 0]);
    }
    return a;
  };
  const base = P([B('a1', 'action', 'Petr sedí u okna. Pak vstane a odejde.'), B('z', 'action', 'Konec.')]);
  const split = (p: Project, head: string, id: string, tail: string, type: Block['type'] = 'action') => {
    const q = clone(p);
    q.blocks[0].text = head;
    q.blocks.splice(1, 0, B(id, type, tail));
    return q;
  };
  const edit = (p: Project, text: string) => {
    const q = clone(p);
    q.blocks[0].text = text;
    return q;
  };
  const x = split(base, 'Petr sedí u okna.', 'a2', 'Pak vstane a odejde.');
  // A1: the other side's edit of the end lands in the split-off element, once.
  both('A1 split + end edited', base, x, edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.'), ['a1:Petr sedí u okna.', 'a2:Pak vstane a rychle odejde.', 'z:Konec.']);
  // A2: the cursor after the space (white space at the end of a part is the splitting side's).
  both('A2 split after the space', base, split(base, 'Petr sedí u okna. ', 'a2', 'Pak vstane a odejde.'), edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.'), [
    'a1:Petr sedí u okna. ',
    'a2:Pak vstane a rychle odejde.',
    'z:Konec.',
  ]);
  // A3: split in the middle of a sentence.
  const b3 = P([B('a1', 'action', 'Petr sedí u okna a čeká.')]);
  const x3 = clone(b3);
  x3.blocks[0].text = 'Petr sedí u ';
  x3.blocks.push(B('a2', 'action', 'okna a čeká.'));
  const y3 = clone(b3);
  y3.blocks[0].text = 'Petr sedí u okna a netrpělivě čeká.';
  both('A3 split mid-sentence', b3, x3, y3, ['a1:Petr sedí u ', 'a2:okna a netrpělivě čeká.']);
  // A5 / A6: the start edited, both parts edited.
  both('A5 split + start edited', base, x, edit(base, 'Petr tiše sedí u okna. Pak vstane a odejde.'), ['a1:Petr tiše sedí u okna.', 'a2:Pak vstane a odejde.', 'z:Konec.']);
  both('A6 split + both parts edited', base, x, edit(base, 'Petr tiše sedí u okna. Pak vstane a rychle odejde.'), [
    'a1:Petr tiše sedí u okna.',
    'a2:Pak vstane a rychle odejde.',
    'z:Konec.',
  ]);
  // A7: the split-off part edited at the same place differently on both sides: a marker there.
  const x7 = split(base, 'Petr sedí u okna.', 'a2', 'Pak vstane a pomalu odejde.');
  const r7 = run(base, x7, edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.'));
  eq('A7 conflict in the split-off part: marker in it, one record there', [r7.t, r7.rec], [
    ['a1:Petr sedí u okna.', 'a2:Pak vstane a pomalu odejde. ⟦druhá verze: Pak vstane a rychle odejde.⟧', 'z:Konec.'],
    ['a2=Pak vstane a rychle odejde.'],
  ]);
  // A11: dialogue.
  const bd = P([B('d1', 'dialogue', 'Ahoj. Jak se máš?')]);
  const xd = clone(bd);
  xd.blocks[0].text = 'Ahoj.';
  xd.blocks.push(B('d2', 'dialogue', 'Jak se máš?'));
  const yd = clone(bd);
  yd.blocks[0].text = 'Ahoj. Jak se dnes máš?';
  both('A11 dialogue', bd, xd, yd, ['d1:Ahoj.', 'd2:Jak se dnes máš?']);
  // A12: the split-off element's type changed (Tab) on the splitting side: merged as before (not a
  // part), nothing lost – the other side's edit in the element or its record.
  const x12 = clone(xd);
  x12.blocks[1].type = 'parenthetical';
  const r12 = run(bd, x12, yd);
  const all12 = JSON.stringify([r12.t, r12.m.project.mergeConflicts]);
  eq('A12 split + type changed: the other side\'s edit kept somewhere', all12.includes('dnes'), true);
  // A8: both split at the same place: one element (the smaller id), nothing twice, no record.
  const b8 = P([B('a1', 'action', 'A1. A2.')]);
  const x8 = clone(b8);
  x8.blocks[0].text = 'A1.';
  x8.blocks.push(B('x2', 'action', 'A2.'));
  const y8 = clone(b8);
  y8.blocks[0].text = 'A1.';
  y8.blocks.push(B('y2', 'action', 'A2.'));
  x8.notes = [{ id: 'n1', blockId: 'y2', start: 0, end: 2, quote: 'A2', text: 'pozn.' } as Project['notes'][number]];
  y8.notes = [{ id: 'n2', blockId: 'y2', start: 0, end: 2, quote: 'A2', text: 'jiná' } as Project['notes'][number]];
  const r8 = both('A8 both split at the same place', b8, x8, y8, ['a1:A1.', 'x2:A2.']);
  eq('A8: a note on the dropped element points to the one that stays', r8.m.project.notes.map((n) => n.blockId).sort(), ['x2', 'x2']);
  // A9: both split at other places: all cuts, in the order of the text.
  const b9 = P([B('a1', 'action', 'A1. A2. A3.')]);
  const x9 = clone(b9);
  x9.blocks[0].text = 'A1.';
  x9.blocks.push(B('x2', 'action', 'A2. A3.'));
  const y9 = clone(b9);
  y9.blocks[0].text = 'A1. A2.';
  y9.blocks.push(B('y2', 'action', 'A3.'));
  both('A9 both split at other places', b9, x9, y9, ['a1:A1.', 'x2:A2.', 'y2:A3.']);
  // A10: split into three, the middle sentence edited on the other side.
  const b10 = P([B('a1', 'action', 'S1. S2. S3.')]);
  const x10 = clone(b10);
  x10.blocks[0].text = 'S1.';
  x10.blocks.push(B('a2', 'action', 'S2.'), B('a3', 'action', 'S3.'));
  const y10 = clone(b10);
  y10.blocks[0].text = 'S1. S2 upraveno. S3.';
  both('A10 three parts, middle edited', b10, x10, y10, ['a1:S1.', 'a2:S2 upraveno.', 'a3:S3.']);
  // A14: split on one side, the element deleted on the other: deleted, one record with the whole text.
  const y14 = clone(base);
  y14.blocks.splice(0, 1);
  const r14 = run(base, x, y14);
  const r14b = run(base, y14, x);
  eq('A14 split vs deleted: both parts gone, one record (both orders)', [r14.t, r14.rec, r14b.t, r14b.rec], [
    ['z:Konec.'],
    ['a1=Petr sedí u okna. Pak odejde.'.replace('Pak odejde', 'Pak vstane a odejde')],
    ['z:Konec.'],
    ['a1=Petr sedí u okna. Pak vstane a odejde.'],
  ]);
  const n14 = mergeNotice('drive', r14.m.report.total, 0, { lostEdits: r14.m.report.lostEdits, lostBlocks: r14.lost, splitBlocks: r14.split });
  eq('A14: the message says it was split (here), not edited', [n14.includes('který jste rozdělili'), n14.includes('upravili')], [true, false]);
  eq('A14: the message for several', [2, 5].map((k) => mergeNotice('drive', k, 0, { lostEdits: k, lostBlocks: k, splitBlocks: k }).includes(`Text ${k} bloků, které jste rozdělili`)), [true, true]);
  eq('A14: split + edited in one merge: both said', ['upravili', 'rozdělili'].map((w) => mergeNotice('drive', 3, 0, { lostEdits: 3, lostBlocks: 3, splitBlocks: 1 }).includes(w)), [true, true]);
  // The split side's parts are all that is left: the script never empty (merged as before).
  const b0 = P([B('a1', 'action', 'Jde. Sedne.')]);
  const x0 = clone(b0);
  x0.blocks = [B('a1', 'action', 'Jde.'), B('a2', 'action', 'Sedne.')];
  const y0 = clone(b0);
  y0.blocks = [];
  eq('A14: the split parts are all that is left – kept (both orders)', [run(b0, x0, y0).t.length > 0, run(b0, y0, x0).t.length > 0], [true, true]);
  const x14e = split(base, 'Petr sedí u okna.', 'a2', 'Pak vstane a rychle odejde.');
  const r14e = run(base, x14e, y14);
  eq('A14: split and edited -> named as edited', [r14e.rec, r14e.split, r14e.lost], [['a1=Petr sedí u okna. Pak vstane a rychle odejde.'], 0, 1]);
  // A15: the second sentence deleted on the other side: the split-off part goes, with a record.
  both('A15 split vs the end deleted', base, x, edit(base, 'Petr sedí u okna.'), ['a1:Petr sedí u okna.', 'z:Konec.'], ['a2=Pak vstane a odejde.']);
  const r15 = run(base, x, edit(base, 'Petr sedí u okna.'));
  eq('A15: local split -> counted as split only', [r15.lost, r15.split], [1, 1]);
  // J1: joined on one side, the joined element edited on the other: the edit in the joined text.
  const bj = P([B('a1', 'action', 'A.'), B('a2', 'action', 'B.')]);
  const xj = clone(bj);
  xj.blocks[0].text = 'A.B.';
  xj.blocks.splice(1, 1);
  const yj = clone(bj);
  yj.blocks[1].text = 'B upraveno.';
  both('J1 joined vs edited', bj, xj, yj, ['a1:A.B upraveno.']);
  const xj2 = clone(xj);
  xj2.blocks[0].text = 'A. B.';
  both('J1 joined with a space', bj, xj2, yj, ['a1:A. B upraveno.']);
  both('J2 joined vs start edited', bj, xj, (() => {
    const q = clone(bj);
    q.blocks[0].text = 'A upraveno.';
    return q;
  })(), ['a1:A upraveno.B.']);
  const yj3 = clone(yj);
  yj3.blocks[1].type = 'dialogue';
  eq('J1: the other side changed the type -> as before (deleted, record)', run(bj, xj, yj3).rec, ['a2=B upraveno.']);
  // Not a split: merged as before.
  eq('A16a a copy of the end (the element unchanged) is not a split', run(base, (() => {
    const q = clone(base);
    q.blocks.splice(1, 0, B('c', 'action', 'Pak vstane a odejde.'));
    return q;
  })(), edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.')).t, ['a1:Petr sedí u okna. Pak vstane a rychle odejde.', 'c:Pak vstane a odejde.', 'z:Konec.']);
  const r16b = run(base, edit(base, 'Petr sedí u okna.'), edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.'));
  eq('A16b the end only deleted (no new element): a marker as before', r16b.rec.length, 1);
  // An edit right at the cut: what is glued to the word before stays there, the rest goes with the
  // next part (once, nothing lost).
  both('an edit right at the cut', base, x, edit(base, 'Petr sedí u okna, pak vstane a odejde.'), ['a1:Petr sedí u okna,', 'a2:pak vstane a odejde.', 'z:Konec.']);
  // Revision marks of a split-off element follow its merged text.
  const xr = clone(x);
  xr.revisions.marks.a2 = { m: [[0, 3, 'r1']] };
  const rr = run(base, xr, edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.'));
  eq('split-off element: its revision marks stay on its text', rr.m.project.revisions.marks.a2, { m: [[0, 3, 'r1']] });
  // Joined without a space, the other side wrote a word at the end of the first element: never glued.
  const bg = P([B('a1', 'action', 'Petr sedí.'), B('a2', 'action', 'Jana stojí.')]);
  const xg = clone(bg);
  xg.blocks = [B('a1', 'action', 'Petr sedí.Jana stojí.')];
  const yg = clone(bg);
  yg.blocks[0].text = 'Petr sedí. Pak';
  both('a join without a space, a word typed at its end: two words never glue', bg, xg, yg, ['a1:Petr sedí. Pak Jana stojí.']);
  // A new element that only shares a word with an element the side deleted is not a part of it.
  const bn = P([B('c1', 'action', 'Společný začátek.'), B('c2', 'action', 'Druhý blok.'), B('c3', 'action', 'Třetí blok.')]);
  const xn = clone(bn);
  xn.blocks[1].text = 'Druhý blok, upravený na B.';
  const yn = clone(bn);
  yn.blocks = [B('c1', 'action', 'Společný začátek.'), B('ca', 'action', 'Nový blok od A.')];
  const rn = run(bn, xn, yn);
  eq('a new element sharing a word with a deleted one: not its part (deleted vs edited, recorded)', [rn.t, rn.rec, rn.lost], [['c1:Společný začátek.', 'ca:Nový blok od A.'], ['c2=Druhý blok, upravený na B.'], 1]);
  // Split and joined with the next element on one side, deleted on the other: the script never empty.
  const be = P([B('b0', 'action', 'Jde. Sedne.'), B('b1', 'action', 'Spí.')]);
  const xe = clone(be);
  xe.blocks = [B('b0', 'action', 'Jde.'), B('x1', 'action', 'Sedne.Spí.')];
  const ye = clone(be);
  ye.blocks.splice(0, 1);
  const re = [run(be, xe, ye), run(be, ye, xe)];
  eq('split + joined vs deleted: the script never empty, the joined text kept', re.map((r) => r.t.some((t) => t.includes('Spí.'))), [true, true]);
  // … with more elements after it: the joined element's text (the other side kept it) stays visible.
  const be2 = P([B('b0', 'action', 'Jde. Sedne.'), B('b1', 'action', 'Spí.'), B('z', 'scene', 'INT. BYT - NOC')]);
  const xe2 = clone(be2);
  xe2.blocks = [B('b0', 'action', 'Jde.'), B('x1', 'action', 'Sedne.Spí.'), B('z', 'scene', 'INT. BYT - NOC')];
  const ye2 = clone(be2);
  ye2.blocks.splice(0, 1);
  eq('split + joined vs deleted: what the other side kept stays visible (both orders)', [run(be2, xe2, ye2), run(be2, ye2, xe2)].map((r) => r.t.some((t) => t.includes('Spí.'))), [true, true]);
  // The other side's revision marks follow its edit into the split-off part (both orders).
  const ym = edit(base, 'Petr sedí u okna. Pak vstane a rychle odejde.');
  const at = ym.blocks[0].text.indexOf('rychle');
  ym.revisions.marks.a1 = { m: [[at, at + 7, 'r1']] };
  eq('revision marks of an edit move into the part it landed in (both orders)', [run(base, x, ym), run(base, ym, x)].map((r) => [r.m.project.revisions.marks.a1 ?? null, r.m.project.revisions.marks.a2]), [
    [null, { m: [[13, 20, 'r1']] }],
    [null, { m: [[13, 20, 'r1']] }],
  ]);
  // Dialogue without a full stop joined (Backspace glues the texts), the other side wrote at its end.
  const bq = P([B('a1', 'dialogue', 'Petr sedí'), B('a2', 'dialogue', 'Jana stojí.')]);
  const xq = clone(bq);
  xq.blocks = [B('a1', 'dialogue', 'Petr sedíJana stojí.')];
  const yq = clone(bq);
  yq.blocks[0].text = 'Petr sedí dlouho';
  const yq2 = clone(bq);
  yq2.blocks[1].text = 'Jana stojí dlouho.';
  eq('a glued join, the other side edits after the seam: the join as its side made it (both orders)', [run(bq, xq, yq2).t, run(bq, yq2, xq).t], [['a1:Petr sedíJana stojí dlouho.'], ['a1:Petr sedíJana stojí dlouho.']]);
  const yq3 = clone(bq);
  yq3.blocks[1].text = 'Janička stojí.';
  eq('a glued join, the word after the seam changed there: no conflict (both orders)', [run(bq, xq, yq3), run(bq, yq3, xq)].map((r) => [r.t, r.rec]), [
    [['a1:Petr sedíJanička stojí.'], []],
    [['a1:Petr sedíJanička stojí.'], []],
  ]);
  eq('a glued join, a word typed at the seam: never glued to it (both orders)', [run(bq, xq, yq).t, run(bq, yq, xq).t], [['a1:Petr sedí dlouho Jana stojí.'], ['a1:Petr sedí dlouho Jana stojí.']]);
  // What pointed to an element that became a part of another points to the element that stays.
  const bh = P([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Jde. Sedne.')]);
  const xh = clone(bh);
  xh.blocks = [B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Jde.'), B('x2', 'action', 'Sedne.')];
  const yh = clone(bh);
  yh.blocks = [B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Jde.'), B('y2', 'action', 'Sedne.')];
  yh.notes = [{ id: 'n1', blockId: 'y2', quote: 'Sedne', text: 'Poznámka', author: '', at: '', replies: [], resolved: false } as any];
  const rh = run(bh, xh, yh);
  eq('A8: a note on the dropped element points to the one that stays', [rh.t, rh.m.project.notes.map((n) => n.blockId)], [['s1:INT. BYT - DEN', 'a1:Jde.', 'x2:Sedne.'], ['x2']]);
  // Scene headings split the same way on both sides: Bible links, the schedule and the scene number
  // of the dropped heading move to the one that stays.
  const bs = P([B('s1', 'scene', 'INT. BYT - DEN EXT. LES - NOC')]);
  const xs = clone(bs);
  xs.blocks = [B('s1', 'scene', 'INT. BYT - DEN'), B('s2', 'scene', 'EXT. LES - NOC')];
  const ys = clone(bs);
  ys.blocks = [B('s1', 'scene', 'INT. BYT - DEN'), B('s3', 'scene', 'EXT. LES - NOC')];
  ys.bible.entities = [{ id: 'e1', kind: 'character', name: 'Petr' } as any];
  ys.bible.links = [{ id: 'l1', sceneId: 's3', entityId: 'e1', note: '' }];
  ys.schedule.days = [{ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's3' }] }];
  ys.sceneLock.numbers = { s3: '2' };
  ys.beatBoard.beats = [{ id: 'k1', title: 'K', text: '', color: '', laneId: 'x', start: 0, length: 5, comments: [], sceneId: 's3' } as any];
  const rs = run(bs, xs, ys);
  const ps = rs.m.project;
  eq('A8 on headings: links, schedule, scene number, beat moved to the kept heading', [rs.t, ps.bible.links.map((l) => l.sceneId), ps.schedule.days[0]?.items.map((i) => i.sceneId), ps.sceneLock.numbers, ps.beatBoard.beats.map((b) => b.sceneId)], [
    ['s1:INT. BYT - DEN', 's2:EXT. LES - NOC'],
    ['s2'],
    ['s2'],
    { s2: '2' },
    ['s2'],
  ]);
  // Further scenes of cards (D-112) move to the kept heading too: never twice, never the main scene again.
  const yt = clone(ys);
  yt.beatBoard.beats.push(
    { id: 'k2', title: 'K2', text: '', color: '', laneId: 'x', start: 1, length: 5, comments: [], sceneId: 's1' } as any,
    { id: 'k3', title: 'K3', text: '', color: '', laneId: 'x', start: 2, length: 5, comments: [], sceneId: 's2' } as any,
    { id: 'k4', title: 'K4', text: '', color: '', laneId: 'x', start: 3, length: 5, comments: [], sceneId: 's3' } as any,
  );
  yt.beatBoard.canvas.scenes = { k2: ['s3', 's2', 's9'], k3: ['s3'], k4: ['s2', 's8'] };
  const pt = run(bs, xs, yt).m.project;
  eq('A8 on headings: further scenes of cards moved, repeats and the main scene dropped (also when the main scene moved)', [pt.beatBoard.canvas.scenes, pt.beatBoard.beats.find((b) => b.id === 'k4')?.sceneId], [{ k2: ['s2', 's9'], k4: ['s8'] }, 's2']);
  // Both sides deleted the head and kept the same split-off part (each its own new element): once.
  const bd2 = P([B('b0', 'action', 'Hlava věta. Pak tělo. Konec bloku.'), B('b1', 'action', 'Další.')]);
  const xd2 = clone(bd2);
  xd2.blocks.splice(0, 1, B('x5', 'action', 'Pak tělo. Konec bloku.'));
  const yd2 = clone(bd2);
  yd2.blocks.splice(0, 1, B('y6', 'action', 'Pak tělo navíc. Konec bloku.'));
  yd2.notes = [{ id: 'n3', blockId: 'y6', quote: 'Pak', text: 'Poznámka', author: '', at: '', replies: [], resolved: false } as any];
  const rd2 = both('both deleted the head, the same part kept: once, edits merged', bd2, xd2, yd2, ['x5:Pak tělo navíc. Konec bloku.', 'b1:Další.']);
  eq('… a note on the dropped one points to the one that stays', rd2.m.project.notes.map((n) => n.blockId), ['x5']);
  // Joined on one side, the sentence before the seam deleted on the other (fuzz seed 21): merged
  // again, both joined – the side without the word before the seam never decides its space.
  const bSeam = P([B('s1', 'action', 'Jde. Sedne.'), B('s2', 'action', 'Pak vstane. Odejde.')]);
  const xSeam = clone(bSeam);
  xSeam.blocks = [B('s1', 'action', 'Jde. Sedne. Pak vstane. Odejde.')];
  const ySeam = clone(bSeam);
  ySeam.blocks[0].text = 'Jde.';
  both('joined vs the sentence before the seam deleted', bSeam, xSeam, ySeam, ['s1:Jde. Pak vstane. Odejde.']);
  // Both joined, one also changed the words on both sides of the seam: the other side's space.
  const yBoth = clone(bSeam);
  yBoth.blocks = [B('s1', 'action', 'Jde. Potom vstane. Odejde.')];
  both('both joined, the words at the seam changed on one side', bSeam, xSeam, yBoth, ['s1:Jde. Potom vstane. Odejde.']);
  // Both joined, one deleted all the text before the seam: it says nothing about the space (G4).
  const bLead = P([B('s1', 'action', 'Sedne.'), B('s2', 'action', 'Pak vstane.')]);
  const xLead = clone(bLead);
  xLead.blocks = [B('s1', 'action', 'Pak vstane.')];
  const yLead = clone(bLead);
  yLead.blocks = [B('s1', 'action', 'Sedne. Pak vstane.')];
  both('both joined, all the text before the seam deleted on one side', bLead, xLead, yLead, ['s1:Pak vstane.']);
  // Both deleted an element and each typed its own new text sharing a word with it: two elements,
  // never one with a conflict (G4).
  const bOwn = P([B('a', 'action', 'Úvod.'), B('o', 'action', 'Petr se zvedl.')]);
  const xOwn = clone(bOwn);
  xOwn.blocks.splice(1, 1, B('x5', 'action', 'Karel se vrátil.'));
  const yOwn = clone(bOwn);
  yOwn.blocks.splice(1, 1, B('y6', 'action', 'Marie se usmála.'));
  const rOwn = run(bOwn, xOwn, yOwn);
  eq('both deleted, each typed its own text sharing a word: both kept, no conflict', [[...rOwn.t].sort(), rOwn.rec], [['a:Úvod.', 'x5:Karel se vrátil.', 'y6:Marie se usmála.'], []]);
  // G4: both deleted an element in the middle and kept the same part: once.
  const aMid = B('a', 'scene', 'INT. DŮM - DEN'); // another type before: not a region of `a`
  const zMid = B('z', 'action', 'Další.');
  const bMid = P([aMid, B('o', 'action', 'Hlava věta. Pak tělo. Konec bloku.'), zMid]);
  const xMid = P([aMid, B('x5', 'action', 'Pak tělo. Konec bloku.'), zMid]);
  const yMid = P([aMid, B('y6', 'action', 'Pak tělo navíc. Konec bloku.'), zMid]);
  both('both deleted an element in the middle, the same part kept: once', bMid, xMid, yMid, ['a:INT. DŮM - DEN', 'x5:Pak tělo navíc. Konec bloku.', 'z:Další.']);
  // … one kept a part before the common one, the other deleted it (A15): the common one stays.
  const bAbc = P([aMid, B('o', 'action', 'Áčko. Béčko. Céčko.'), zMid]);
  const xAbc = P([aMid, B('x1', 'action', 'Béčko.'), B('x2', 'action', 'Céčko.'), zMid]);
  const yAbc = P([aMid, B('y2', 'action', 'Céčko.'), zMid]);
  both('both deleted, one kept a part the other deleted before the common one', bAbc, xAbc, yAbc, ['a:INT. DŮM - DEN', 'x2:Céčko.', 'z:Další.'], ['x1=Béčko.']);
  // … one kept two parts in one element, the other only the second: the second once, the first recorded.
  const xBc = P([aMid, B('x1', 'action', 'Béčko. Céčko.'), zMid]);
  const yC = P([aMid, B('y1', 'action', 'Céčko.'), zMid]);
  const rBc = run(bAbc, xBc, yC);
  eq('both deleted, parts overlapping: no word twice', [rBc.t, rBc.rec.length], [['a:INT. DŮM - DEN', 'y1:Céčko.', 'z:Další.'], 1]);
  // #108: a new text of its own between the parts on one side – the parts once, the text where it was.
  const xOwnMid = P([aMid, B('x1', 'action', 'Pak tělo.'), B('xf', 'action', 'Úplně jiný nový text.'), B('x2', 'action', 'Konec bloku.'), zMid]);
  const yTwo = P([aMid, B('y1', 'action', 'Pak tělo navíc.'), B('y2', 'action', 'Konec bloku.'), zMid]);
  both('#108: both deleted, a new text of its own between the parts', bMid, xOwnMid, yTwo, ['a:INT. DŮM - DEN', 'x1:Pak tělo navíc.', 'xf:Úplně jiný nový text.', 'x2:Konec bloku.', 'z:Další.']);
  // … the text of its own after a part the other side deleted (A15): kept, before the next part.
  const xGoneOwn = P([aMid, B('x1', 'action', 'Béčko.'), B('xf', 'action', 'Úplně jiný nový text.'), B('x2', 'action', 'Céčko.'), zMid]);
  const rGoneOwn = run(bAbc, xGoneOwn, yAbc);
  eq('#108: a text of its own after a deleted part: never lost', [rGoneOwn.t, rGoneOwn.rec], [['a:INT. DŮM - DEN', 'xf:Úplně jiný nový text.', 'x2:Céčko.', 'z:Další.'], ['x1=Béčko.']]);
  // … a text of its own after a part that covers more of the other side's parts: after all of it (G4).
  const bCov = P([aMid, B('o', 'action', 'Áčko jde. Béčko sedí. Céčko stojí.'), zMid]);
  const xCov = P([aMid, B('o', 'action', 'Áčko jde. '), B('x2', 'action', 'Béčko sedí. Céčko stojí.'), B('n', 'action', 'Nové cosi.'), zMid]);
  const yCov = P([aMid, B('o', 'action', 'Áčko jde. Béčko sedí. '), B('y2', 'action', 'Céčko stojí.'), zMid]);
  both('#108: a text of its own after a part covering more parts: after all of them', bCov, xCov, yCov, ['a:INT. DŮM - DEN', 'o:Áčko jde. ', 'x2:Béčko sedí. ', 'y2:Céčko stojí.', 'n:Nové cosi.', 'z:Další.']);
  // A part with a conflict marker is still a part (the marker is no word of its own; fuzz seed 33).
  const b33 = P([B('b0', 'action', 'qabnw qabnx qabny. qabnz.'), B('b1', 'action', 'qaboa qabob.')]);
  const x33 = P([B('b0', 'action', 'qabnw qabnx qabny.'), B('x97', 'action', 'qabom qabnz.'), B('b1', 'action', 'qaboa qabob.')]);
  const y33 = P([B('b0', 'action', 'qabnw qabnx qabny. qabon qabnz.'), B('b1', 'action', 'qaboa qabob.')]);
  const m33 = run(b33, x33, y33);
  const a33 = run(b33, m33.m.project, y33);
  eq('a part with a marker merged again: unchanged, nothing recorded', [a33.t, a33.rec], [m33.t, []]);
  // … the same new id a part on one side, a text of its own on the other: not certain, nothing lost (G4).
  const xSame = P([aMid, B('x1', 'action', 'Béčko sedí.'), B('s', 'action', 'Céčko stojí.'), zMid]);
  const ySame = P([aMid, B('y1', 'action', 'Béčko sedí. Céčko'), B('s', 'action', 'Úplně jiný text tady.'), zMid]);
  const has = (q: { m: { project: Project } }, t: string) => q.m.project.blocks.map((b) => b.text).join(' ').includes(t);
  eq('#108: the same id a part on one side, its own on the other: nothing lost (both orders)', [has(run(bCov, xSame, ySame), 'Úplně jiný text tady.'), has(run(bCov, ySame, xSame), 'Úplně jiný text tady.')], [true, true]);
  // … the same after an element of the same type (a region of it), split on one side, edited on the other.
  const aAct = B('a', 'action', 'Úvod.');
  const bAct = P([aAct, B('o', 'action', 'Hlava věta. Pak tělo. Konec bloku.'), zMid]);
  const xAct = P([aAct, B('o', 'action', 'Hlava věta. '), B('xf', 'action', 'Úplně jiný nový text.'), B('x2', 'action', 'Pak tělo. Konec bloku.'), zMid]);
  const yAct = P([aAct, B('o', 'action', 'Hlava věta. Pak tělo navíc. Konec bloku.'), zMid]);
  both('#108: split, a new text of its own after the first part, edited on the other side', bAct, xAct, yAct, ['a:Úvod.', 'o:Hlava věta. ', 'xf:Úplně jiný nový text.', 'x2:Pak tělo navíc. Konec bloku.', 'z:Další.']);
  // … both split at different places, each with a text of its own.
  const yAct2 = P([aAct, B('o', 'action', 'Hlava věta. Pak tělo. '), B('yf', 'action', 'Zcela cizí řádek.'), B('y2', 'action', 'Konec bloku.'), zMid]);
  both('#108: both split differently, each with a text of its own', bAct, xAct, yAct2, ['a:Úvod.', 'o:Hlava věta. ', 'xf:Úplně jiný nový text.', 'x2:Pak tělo. ', 'yf:Zcela cizí řádek.', 'y2:Konec bloku.', 'z:Další.']);
  // G4 (#108): split / both-deleted with texts of one's own – common words, another type, both sides.
  const sA = B('a', 'scene', 'INT. DŮM - DEN');
  const sZ = B('z', 'scene', 'EXT. ULICE - NOC');
  const oP = B('o', 'action', 'Petr sedí u okna. Pak vstane a odejde.');
  const bP = P([sA, oP, sZ]);
  const oHead = B('o', 'action', 'Petr sedí u okna. ');
  const yEdit = P([sA, B('o', 'action', 'Petr sedí u okna. Pak vstane rychle a odejde.'), sZ]);
  both('#108: own text sharing a common word („a“) between split parts', bP, P([sA, oHead, B('xf', 'action', 'Jana a Karel tančí.'), B('x2', 'action', 'Pak vstane a odejde.'), sZ]), yEdit, ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'xf:Jana a Karel tančí.', 'x2:Pak vstane rychle a odejde.', 'z:EXT. ULICE - NOC']);
  both('#108: a character and dialogue typed between split action parts', bP, P([sA, oHead, B('c', 'character', 'PETR'), B('d', 'dialogue', 'Ahoj.'), B('x2', 'action', 'Pak vstane a odejde.'), sZ]), yEdit, ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'c:PETR', 'd:Ahoj.', 'x2:Pak vstane rychle a odejde.', 'z:EXT. ULICE - NOC']);
  const bH = P([sA, B('h', 'action', 'Hlava věta. Pak tělo. Konec bloku.'), sZ]);
  both('#108: both deleted, a character and dialogue between the parts on one side', bH, P([sA, B('x1', 'action', 'Pak tělo.'), B('c', 'character', 'PETR'), B('d', 'dialogue', 'Ahoj.'), B('x2', 'action', 'Konec bloku.'), sZ]), P([sA, B('y1', 'action', 'Pak tělo navíc.'), B('y2', 'action', 'Konec bloku.'), sZ]), ['a:INT. DŮM - DEN', 'x1:Pak tělo navíc.', 'c:PETR', 'd:Ahoj.', 'x2:Konec bloku.', 'z:EXT. ULICE - NOC']);
  both('#108: both sides\' own texts after the same part, the smaller first id first', bP, P([sA, oHead, B('xf', 'action', 'Jana zpívá.'), B('x2', 'action', 'Pak vstane a odejde.'), sZ]), P([sA, oHead, B('yf', 'action', 'Karel tančí.'), B('y2', 'action', 'Pak vstane rychle a odejde.'), sZ]), ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'xf:Jana zpívá.', 'yf:Karel tančí.', 'x2:Pak vstane rychle a odejde.', 'z:EXT. ULICE - NOC']);
  both('#108: own texts after an element left out of the chain go after the last part', bP, P([sA, oHead, B('a2', 'action', 'Pak vstane a odejde.'), sZ]), P([sA, oP, B('n1', 'action', 'Marie zpívá.'), B('n2', 'action', 'Jana a Karel tančí.'), sZ]), ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'a2:Pak vstane a odejde.', 'n1:Marie zpívá.', 'n2:Jana a Karel tančí.', 'z:EXT. ULICE - NOC']);
  // … a text of its own after an element the chain leaves out (a copy – not a part): after the last part.
  const bCopy = P([sA, oP, sZ]);
  both('#108: own text followed by a copy of a sentence: after the last part', bCopy, P([sA, oHead, B('a2', 'action', 'Pak vstane a odejde.'), sZ]), P([sA, oP, B('n1', 'action', 'Marie zpívá.'), B('n2', 'action', 'Petr sedí u okna.'), sZ]), ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'a2:Pak vstane a odejde.', 'n1:Marie zpívá.', 'n2:Petr sedí u okna.', 'z:EXT. ULICE - NOC']);
  // #107: new elements both sides inserted at the same place – the same order whichever side is local.
  const bIns = P([B('b0', 'action', 'Jde.'), B('b1', 'action', 'Sedne.')]);
  const xIns = P([B('b0', 'action', 'Jde.'), B('x14', 'action', 'Karel mává.'), B('x15', 'action', 'Karel odchází.'), B('b1', 'action', 'Sedne.')]);
  const yIns = P([B('b0', 'action', 'Jde.'), B('y16', 'action', 'Marie se směje.'), B('b1', 'action', 'Sedne.')]);
  both('#107: both inserted at the same place, each side in its order, the smaller id first', bIns, xIns, yIns, ['b0:Jde.', 'x14:Karel mává.', 'x15:Karel odchází.', 'y16:Marie se směje.', 'b1:Sedne.']);
  const yIns2 = P([B('b0', 'action', 'Jde.'), B('a9', 'action', 'Marie se směje.'), B('b1', 'action', 'Sedne.')]);
  both('#107: … the other side\'s id smaller: that side first', bIns, xIns, yIns2, ['b0:Jde.', 'a9:Marie se směje.', 'x14:Karel mává.', 'x15:Karel odchází.', 'b1:Sedne.']);
  both('#107: … by the first id of each side (not the last)', bIns, P([B('b0', 'action', 'Jde.'), B('c1', 'action', 'Jedna.'), B('z9', 'action', 'Dvě.'), B('b1', 'action', 'Sedne.')]), P([B('b0', 'action', 'Jde.'), B('d5', 'action', 'Tři.'), B('b1', 'action', 'Sedne.')]), ['b0:Jde.', 'c1:Jedna.', 'z9:Dvě.', 'd5:Tři.', 'b1:Sedne.']);
  // A new element with the next one joined into it on one side, that one edited on the other (fuzz
  // seed 19): merged again, the other side's words in it are no typing of its own – no record.
  const bNew = P([B('b0', 'action', 'Jde domů. Pak sedne.'), B('b1', 'action', 'Karel mává.')]);
  const xNew = P([B('b0', 'action', 'Jde domů. Pak sedne.'), B('b1', 'action', 'Karel mává. Odchází.')]);
  const yNew = P([B('b0', 'action', 'Jde domů. Pak sedne.'), B('y53', 'action', 'Marie běží.Karel mává.')]);
  both('a new element with the next joined into it vs that one edited', bNew, xNew, yNew, ['b0:Jde domů. Pak sedne.', 'y53:Marie běží.Karel mává. Odchází.']);
  // Merged again with either side (#109, #110): the result stays as it is, nothing recorded, both orders.
  const again = (name: string, b0: Project, x0: Project, y0: Project, exp: string[]) => {
    const m0 = run(b0, x0, y0);
    const rs = [x0, y0].flatMap((q) => [run(b0, m0.m.project, q), run(b0, q, m0.m.project)]);
    // (the first merge with the other side local: the same text)
    eq(name, [m0.t, run(b0, y0, x0).t, ...rs.flatMap((r) => [r.t, r.rec])], [exp, exp, ...rs.flatMap(() => [exp, []])]);
  };
  // Both joined the same element, one into a new element after its own text, the other into the
  // previous one with a word deleted (fuzz seed 2024): the part has fewer base words than its own.
  const bJ2 = P([B('b0', 'action', 'Jde ke dveřím.'), B('b1', 'action', 'Karel otevírá okno dokořán.')]);
  const xJ2 = P([B('b0', 'action', 'Jde ke dveřím.'), B('x44', 'action', 'Marie a Jana tančí.Karel otevírá okno dokořán.')]);
  const yJ2 = P([B('b0', 'action', 'Jde ke dveřím.Karel otevírá dokořán.')]);
  again('#110: joined into a new element vs into the previous one, merged again: unchanged', bJ2, xJ2, yJ2, ['b0:Jde ke dveřím.', 'x44:Marie a Jana tančí.Karel otevírá dokořán.']);
  // #110 as reported: one side joined b1 into a new element, the other into a part split off b0.
  const b110 = P([B('b0', 'action', 'Áčko. Béčko. Céčko.'), B('b1', 'action', 'Dé jde ven.')]);
  const x110 = P([B('b0', 'action', 'Áčko. Béčko. Céčko.'), B('x1', 'action', 'Gé hraje. Dé jde ven.')]);
  const y110 = P([B('b0', 'action', 'Áčko. Béčko. '), B('y1', 'action', 'Céčko.Dé jde ven.')]);
  again('#110: joined into different new elements: its text once, merged again unchanged', b110, x110, y110, ['b0:Áčko. Béčko. ', 'y1:Céčko.', 'x1:Gé hraje. Dé jde ven.']);
  // An empty element typed between split parts (fuzz seed 87): kept where it was.
  // #109: white space at a seam merged again stays as it is.
  // … text added at the end of an element on one side, the next one glued to it on the other.
  const b109 = P([B('b0', 'action', 'Alfa beta. Gama delta.'), B('b1', 'action', 'Ema má. Mísu.')]);
  again('#109: text added at the end, the next element glued to it: merged again, no space added', b109, P([B('b0', 'action', 'Alfa beta. Gama delta. Nové slovo.'), B('b1', 'action', 'Ema má. Mísu.')]), P([B('b0', 'action', 'Alfa beta. Gama delta.Ema má. Mísu.')]), ['b0:Alfa beta. Gama delta. Nové slovo.Ema má. Mísu.']);
  // … text added at the start of the next element on one side, glued to the previous on the other.
  again('#109: text added at the start, glued to the previous element: merged again, no space added', b109, P([B('b0', 'action', 'Alfa beta. Gama delta.'), B('b1', 'action', 'Nové slovo. Ema má. Mísu.')]), P([B('b0', 'action', 'Alfa beta. Gama delta.Ema má. Mísu.')]), ['b0:Alfa beta. Gama delta.Nové slovo. Ema má. Mísu.']);
  // … split at different places, the part between deleted on one side: its border gone, its space too.
  const b109s = P([B('b0', 'action', 'Alfa beta. Gama delta věta.'), B('b1', 'action', 'Ema má.')]);
  again('#109: split at different places, the part between deleted: no space left at the end', b109s, P([B('b0', 'action', 'Alfa beta.'), B('x1', 'action', 'delta věta.'), B('b1', 'action', 'Ema má.')]), P([B('b0', 'action', 'Alfa beta. '), B('y1', 'action', 'Gama delta věta.'), B('b1', 'action', 'Ema má.')]), ['b0:Alfa beta.', 'x1:delta věta.', 'b1:Ema má.']);
  // … text added at the end of the element and at the start of the next on one side, the two glued on
  // the other: the seam stays where the first side has the border (G4).
  again('#109: text added on both sides of a border, glued on the other side: merged again unchanged', b109, P([B('b0', 'action', 'Alfa beta. Gama delta. Nové.'), B('b1', 'action', 'Další Ema má. Mísu.')]), P([B('b0', 'action', 'Alfa beta. Gama delta.Ema má. Mísu.')]), ['b0:Alfa beta. Gama delta. Nové.Další Ema má. Mísu.']);
  // A new text sharing two names with a split part both sides still have: its own, not a part – the
  // other side's edit of the part goes into the part (G4).
  const bNm = P([sA, B('o', 'action', 'Karel sedí u okna. Marie stojí u dveří.'), sZ]);
  const yNm = P([sA, B('o', 'action', 'Karel sedí u okna. Marie stojí tiše u dveří.'), sZ]);
  both('a new text sharing two names with a part: its own, the edit in the part', bNm, P([sA, B('o', 'action', 'Karel sedí u okna. '), B('x1', 'action', 'Karel a Marie se pak dlouho líbají.'), B('x2', 'action', 'Marie stojí u dveří.'), sZ]), yNm, ['a:INT. DŮM - DEN', 'o:Karel sedí u okna. ', 'x1:Karel a Marie se pak dlouho líbají.', 'x2:Marie stojí tiše u dveří.', 'z:EXT. ULICE - NOC']);
  // … a line of dialogue of only those names: the side's own too (another type is a part only with
  // words of an element joined into it).
  both('a line of dialogue naming the characters of a split action: its own', bNm, P([sA, B('o', 'action', 'Karel sedí u okna. '), B('c', 'character', 'PETR'), B('x1', 'dialogue', 'Karel? Marie?'), B('x2', 'action', 'Marie stojí u dveří.'), sZ]), yNm, ['a:INT. DŮM - DEN', 'o:Karel sedí u okna. ', 'c:PETR', 'x1:Karel? Marie?', 'x2:Marie stojí tiše u dveří.', 'z:EXT. ULICE - NOC']);
  // #110 with a dialogue: one side joined an action into a new line of dialogue, the other into a part
  // split off the element before (fuzz seed 1): the action's text once.
  const bDl = P([B('b0', 'action', 'Alfa beta. Gama.'), B('b1', 'action', 'Ema má. Ota je.')]);
  again('#110: an action joined into a new dialogue vs into a split-off part: once, merged again unchanged', bDl, P([B('b0', 'action', 'Alfa beta. Gama.'), B('x1', 'dialogue', 'Nový text. Ema má. Ota je.')]), P([B('b0', 'action', 'Alfa beta.'), B('y1', 'action', 'Gama.Ema má. Ota je.')]), ['b0:Alfa beta.', 'y1:Gama.', 'x1:Nový text. Ema má. Ota je.']);
  // A dialogue and an action of one side around an element the other side joined into the previous one
  // (fuzz seed 2): in that side's order, merged again unchanged.
  const bAr = P([B('b0', 'action', 'Úvod.'), B('b1', 'action', 'Jde ven.'), B('b2', 'action', 'Sedne si.')]);
  again('an element joined on one side, a dialogue before it and an action after it on the other: their order kept', bAr, P([B('b0', 'action', 'Úvod.'), B('b1', 'action', 'Jde ven.Sedne si. Hned.')]), P([B('b0', 'action', 'Úvod.'), B('b1', 'action', 'Jde ven.'), B('yd', 'dialogue', 'Ahoj.'), B('b2', 'action', 'Sedne si.'), B('ya', 'action', 'Zívne.')]), ['b0:Úvod.', 'b1:Jde ven.Sedne si. Hned.', 'yd:Ahoj.', 'ya:Zívne.']);
  // … the last part split off on one side, deleted with its words on the other: no border left, no
  // space kept at the end (G4).
  const bLast = P([B('b0', 'action', 'Alfa beta. Gama.'), B('b1', 'action', 'Ema má.')]);
  const xLast = P([B('b0', 'action', 'Alfa beta.'), B('b1', 'action', 'Ema má.')]);
  const yLast = P([B('b0', 'action', 'Alfa beta. '), B('y1', 'action', 'Gama.'), B('b1', 'action', 'Ema má.')]);
  const mLast = run(bLast, xLast, yLast);
  const tLast = ['b0:Alfa beta.', 'b1:Ema má.'];
  eq('#109: the last split-off part deleted on the other side: no space left, merged again unchanged', [mLast.t, ...[run(bLast, mLast.m.project, xLast), run(bLast, xLast, mLast.m.project), run(bLast, mLast.m.project, yLast)].map((r) => r.t)], [tLast, tLast, tLast, tLast]);
  // A deleted element rewritten as a new one sharing two longer words, edited on the other side: the
  // other side still has it – a deletion with a record (D-035), not one text with a marker (G4).
  const bRw = P([B('b0', 'action', 'Úvod.'), B('b1', 'action', 'Karel otevírá okno.')]);
  const xRw = P([B('b0', 'action', 'Úvod.'), B('x1', 'action', 'Karel otevírá dveře dokořán a hlasitě.')]);
  const yRw = P([B('b0', 'action', 'Úvod.'), B('b1', 'action', 'Karel otevírá okno pomalu.')]);
  const tRw = ['b0:Úvod.', 'x1:Karel otevírá dveře dokořán a hlasitě.'];
  eq('a rewrite sharing two words vs an edit: the rewrite, the edit recorded (both orders)', [run(bRw, xRw, yRw), run(bRw, yRw, xRw)].map((r) => [r.t, r.rec.length]), [[tRw, 1], [tRw, 1]]);
  again('an empty element between split parts: kept in place, merged again unchanged', bP, P([sA, oHead, B('xe', 'action', ''), B('x2', 'action', 'Pak vstane a odejde.'), sZ]), yEdit, ['a:INT. DŮM - DEN', 'o:Petr sedí u okna. ', 'xe:', 'x2:Pak vstane rychle a odejde.', 'z:EXT. ULICE - NOC']);
  // Both joined, one deleted the sentence before the seam and glued the words: its edit, no conflict.
  const xGlue = clone(bSeam);
  xGlue.blocks = [B('s1', 'action', 'Jde.Pak vstane. Odejde.')];
  both('both joined, one deleted the sentence before the seam and glued', bSeam, xGlue, xSeam, ['s1:Jde.Pak vstane. Odejde.']);
  // J1: a note on the joined element points to the element it was joined into.
  const bk = P([B('a1', 'action', 'Jde.'), B('a2', 'action', 'Sedne.')]);
  const xk = clone(bk);
  xk.blocks = [B('a1', 'action', 'Jde. Sedne.')];
  const yk = clone(bk);
  yk.notes = [{ id: 'n2', blockId: 'a2', quote: 'Sedne', text: 'Poznámka', author: '', at: '', replies: [], resolved: false } as any];
  const rk = run(bk, xk, yk);
  eq('J1: a note on the joined element points to the joined one', [rk.t, rk.m.project.notes.map((n) => n.blockId)], [['a1:Jde. Sedne.'], ['a1']]);
}
{
  // Fuzz (#32): elements split / joined / edited / deleted on both sides. Every word is unique, so:
  // no word twice in the visible text, no word lost (text, marker or record), the same result in both
  // orders without a conflict, merging the result again changes nothing.
  let seed = 4242;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  // Unique words of letters (a split is recognised by its words).
  let next = 0;
  const w = () => {
    let n = next++;
    let t = '';
    do {
      t = String.fromCharCode(97 + (n % 26)) + t;
      n = Math.floor(n / 26);
    } while (n);
    return 'q' + t.padStart(4, 'a');
  };
  const sentence = () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, w).join(' ') + '.';
  const para = () => Array.from({ length: 1 + Math.floor(rnd() * 3) }, sentence).join(' ');
  let ids = 0;
  const side = (b: Project, tag: string): Project => {
    const p = clone(b);
    const ops = 1 + Math.floor(rnd() * 2);
    for (let k = 0; k < ops; k++) {
      if (!p.blocks.length) break;
      const i = Math.floor(rnd() * p.blocks.length);
      const blk = p.blocks[i];
      const op = rnd();
      if (op < 0.35) {
        // split after a sentence (as Enter does)
        const parts = blk.text.split(/(?<=\.) /);
        if (parts.length < 2) continue;
        const at = 1 + Math.floor(rnd() * (parts.length - 1));
        blk.text = parts.slice(0, at).join(' ') + (rnd() < 0.5 ? ' ' : '');
        p.blocks.splice(i + 1, 0, B(`${tag}${ids++}`, blk.type, parts.slice(at).join(' ')));
      } else if (op < 0.5 && i + 1 < p.blocks.length) {
        // join with the next element (as Backspace does)
        blk.text = blk.text + (rnd() < 0.5 ? ' ' : '') + p.blocks[i + 1].text;
        p.blocks.splice(i + 1, 1);
      } else if (op < 0.77) {
        // a new element of its own (new words, sometimes a common one; sometimes dialogue) after this one
        // (#107, #108)
        const common = rnd() < 0.5 ? ' a' : '';
        p.blocks.splice(i + 1, 0, B(`${tag}${ids++}`, rnd() < 0.3 ? 'dialogue' : blk.type, `${w()}${common} ${w()}.`));
      } else if (op < 0.85) {
        // insert a word somewhere
        const t = blk.text.split(' ');
        t.splice(Math.floor(rnd() * (t.length + 1)), 0, w());
        blk.text = t.join(' ');
      } else if (op < 0.92) {
        // (the editor always keeps one element)
        if (p.blocks.length > 1) p.blocks.splice(i, 1);
      } else {
        // delete a word
        const t = blk.text.split(' ');
        if (t.length > 1) t.splice(Math.floor(rnd() * t.length), 1);
        blk.text = t.join(' ');
      }
    }
    return p;
  };
  // Words are exactly 'q' + four letters: two glued together by a join without a space still count.
  const words = (t: string) => t.match(/q[a-z]{4}/g) ?? [];
  let dup = 0;
  let lost = 0;
  let asym = 0;
  let checked = 0;
  let idem = 0;
  const bad: string[] = [];
  for (let n = 0; n < 400; n++) {
    const b = newProject(Array.from({ length: 2 + Math.floor(rnd() * 3) }, (_, i) => B(`b${i}`, 'action', para())));
    const x = side(b, 'x');
    const y = side(b, 'y');
    const m = merge3(b, x, y);
    const m2 = merge3(b, y, x);
    const vis = m.project.blocks.map((k) => stripMarkers(k.text)).join(' ');
    const all = m.project.blocks.map((k) => k.text).join(' ') + ' ' + (m.project.mergeConflicts ?? []).map((c) => `${c.kept ?? ''} ${c.other ?? ''}`).join(' ');
    const seen = new Map<string, number>();
    for (const c of words(vis)) seen.set(c, (seen.get(c) ?? 0) + 1);
    if ([...seen.values()].some((v) => v > 1)) {
      dup++;
      if (bad.length < 3) bad.push(JSON.stringify({ b: texts(b), x: texts(x), y: texts(y), m: texts(m.project) }));
    }
    // A word typed on one side (not in the base) and kept there is somewhere.
    const inBase = new Set(b.blocks.flatMap((k) => words(k.text)));
    const allW = new Set(words(all));
    for (const p of [x, y]) for (const c of p.blocks.flatMap((k) => words(k.text))) if (!inBase.has(c) && !allW.has(c)) lost++;
    // A word of the base both sides kept is there too.
    const inY = new Set(y.blocks.flatMap((k) => words(k.text)));
    for (const c of x.blocks.flatMap((k) => words(k.text))) if (inBase.has(c) && inY.has(c) && !allW.has(c)) lost++;
    // (both sides deleted everything between them: the one element kept so the script is never empty
    // depends on the order)
    const keptOnly = m.project.blocks.every((k) => !x.blocks.some((q) => q.id === k.id) || !y.blocks.some((q) => q.id === k.id));
    if (!keptOnly && !m.report.total && !m2.report.total) {
      checked++;
      if (JSON.stringify(texts(m.project)) !== JSON.stringify(texts(m2.project))) asym++;
    }
    // Merged again (the result as either side; without a conflict also with the other side local):
    // nothing changes, white space neither (#109).
    const T = (q: Project) => JSON.stringify(texts(q));
    const agains = [merge3(b, m.project, x), merge3(b, m.project, y)];
    if (!keptOnly && !m.report.total && !m2.report.total) agains.push(merge3(b, x, m.project), merge3(b, y, m.project));
    if (agains.some((g) => T(g.project) !== T(m.project) || g.report.found.length)) idem++;
  }
  eq('fuzz 400 (#32): no word twice in the visible text', [dup, bad], [0, []]);
  eq('fuzz 400 (#32): no typed word lost', lost, 0);
  eq('fuzz 400 (#32): symmetric without a conflict', asym, 0);
  eq('fuzz 400 (#32): … checked in most cases', checked >= 200, true);
  eq('fuzz 400 (#32): merging the result again changes nothing', idem, 0);
}

// ==================================================================== #112 / #111: narrow markers (D-098)
{
  const N = { narrow: true };
  const mm = (b: string, l: string, r: string) => mergeMarked(b, l, r, undefined, N);
  const narrowT0 = 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.';
  // [name, base, X, Y, result with X local, result with Y local]
  const cases: [string, string, string, string, string, string][] = [
    ['#112 T1: both inserted a sentence at the start', 'Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.', 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.', 'Há spí. ⟦druhá verze: Gé hraje.⟧ Dé jde ven.'],
    ['#112 T2: … at the end', 'Dé jde ven.', 'Dé jde ven. Gé hraje.', 'Dé jde ven. Há spí.', 'Dé jde ven. Gé hraje. ⟦druhá verze: Há spí.⟧', 'Dé jde ven. Há spí. ⟦druhá verze: Gé hraje.⟧'],
    ['#112 T3: … in the middle', 'Áčko. Dé jde ven.', 'Áčko. Gé hraje. Dé jde ven.', 'Áčko. Há spí. Dé jde ven.', 'Áčko. Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.', 'Áčko. Há spí. ⟦druhá verze: Gé hraje.⟧ Dé jde ven.'],
    ['#112 T5: ?! and …', 'Dé jde ven.', 'Gé hraje?! Dé jde ven.', 'Há spí… Dé jde ven.', 'Gé hraje?! ⟦druhá verze: Há spí…⟧ Dé jde ven.', 'Há spí… ⟦druhá verze: Gé hraje?!⟧ Dé jde ven.'],
    ['#112 T6: a line break after the sentence (#111)', 'Dé jde ven.', 'Gé hraje.\nDé jde ven.', 'Há spí.\nDé jde ven.', 'Gé hraje. ⟦druhá verze: Há spí.⟧\nDé jde ven.', 'Há spí. ⟦druhá verze: Gé hraje.⟧\nDé jde ven.'],
    ['#112 T7: before a line break', 'Dé jde ven.\nKonec.', 'Dé jde ven. Gé hraje.\nKonec.', 'Dé jde ven. Há spí.\nKonec.', 'Dé jde ven. Gé hraje. ⟦druhá verze: Há spí.⟧\nKonec.', 'Dé jde ven. Há spí. ⟦druhá verze: Gé hraje.⟧\nKonec.'],
    ['#112: quotes after the full stop', 'Dé jde ven.', '„Gé hraje.“ Dé jde ven.', '„Há spí.“ Dé jde ven.', '„Gé hraje.“ ⟦druhá verze: „Há spí.“⟧ Dé jde ven.', '„Há spí.“ ⟦druhá verze: „Gé hraje.“⟧ Dé jde ven.'],
    ['#112 N6: two conflicts = two markers', 'Dé jde ven.', 'Gé hraje. Dé jde domů.', 'Há spí. Dé jde pryč.', 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde domů. ⟦druhá verze: Dé jde pryč.⟧', 'Há spí. ⟦druhá verze: Gé hraje.⟧ Dé jde pryč. ⟦druhá verze: Dé jde domů.⟧'],
    // The whole sentence as before (D-063): not one whole sentence on each side.
    ['#112 T4: more sentences on one side: as before', 'Dé jde ven.', 'Gé hraje. Ef zpívá. Dé jde ven.', 'Há spí. Dé jde ven.', 'Gé hraje. Ef zpívá. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', 'Há spí. Dé jde ven. ⟦druhá verze: Gé hraje. Ef zpívá. Dé jde ven.⟧'],
    ['#112 N1: an abbreviation is no sentence end', 'Dé jde ven.', 'Gé hraje atd. Dé jde ven.', 'Há spí. Dé jde ven.', 'Gé hraje atd. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', 'Há spí. Dé jde ven. ⟦druhá verze: Gé hraje atd. Dé jde ven.⟧'],
    ['#112 N1: … a number', 'Dé jde ven.', 'Kapitola 3. Dé jde ven.', 'Há spí. Dé jde ven.', 'Kapitola 3. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', 'Há spí. Dé jde ven. ⟦druhá verze: Kapitola 3. Dé jde ven.⟧'],
    ['#112 N2: only one side a whole sentence', 'Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí a Dé jde ven.', 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí a Dé jde ven.⟧', 'Há spí a Dé jde ven. ⟦druhá verze: Gé hraje. Dé jde ven.⟧'],
    ['#112 N3: glued to the next sentence', 'Dé jde ven.', 'Gé hraje.Dé jde ven.', 'Há spí.Dé jde ven.', 'Gé hraje.Dé jde ven. ⟦druhá verze: Há spí.Dé jde ven.⟧', 'Há spí.Dé jde ven. ⟦druhá verze: Gé hraje.Dé jde ven.⟧'],
    ['#112 N4: one side deleted', 'Áčko. Dé jde ven.', 'Áčko bečko. Dé jde ven.', 'Dé jde ven.', 'Áčko bečko. Dé jde ven. ⟦druhá verze: Dé jde ven.⟧', 'Dé jde ven. ⟦druhá verze: Áčko bečko. Dé jde ven.⟧'],
    // Older text with a wide marker (K1): unchanged, nothing reported; the other side keeps its version.
    ['#112 K1: an older wide marker stays as it is', 'Dé jde ven.', 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', 'Há spí. Dé jde ven.', 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', 'Há spí. Dé jde ven. ⟦druhá verze: Gé hraje. Dé jde ven.⟧'],
  ];
  cases.forEach(([name, b, x, y, ex, ey], ci) => {
    const mx = mm(b, x, y);
    const my = mm(b, y, x);
    eq(`${name}: X local, Y local`, [mx.text, my.text], [ex, ey]);
    // Merged again with either side as the other one, or itself: unchanged, nothing reported.
    const again = [mm(b, mx.text, x), mm(b, mx.text, y), mm(b, x, mx.text), mm(b, mx.text, mx.text)];
    eq(`${name}: merged again unchanged`, again.map((a) => [a.text, a.found.length]), again.map(() => [ex, 0]));
    // Both devices' results merged: the same text, nothing reported (narrow markers); the wide scope
    // as before (with several sentences in a marker the two results do not converge – as before).
    const c1 = mm(b, mx.text, my.text);
    const c2 = mm(b, my.text, mx.text);
    if (ci < 8) eq(`${name}: both results converge`, [c1.text === c2.text, c1.found.length, c2.found.length, /⟦druhá verze: \s/.test(c1.text)], [true, 0, 0, false]);
    else eq(`${name}: both results merged as before`, [c1.text, c2.text], [mergeMarkedV1(b, mx.text, my.text).text, mergeMarkedV1(b, my.text, mx.text).text]);
    // Without narrow markers: exactly as before (the frozen old merge).
    eq(`${name}: not allowed -> as the older app`, [mergeMarked(b, x, y).text, mergeMarked(b, y, x).text], [mergeMarkedV1(b, x, y).text, mergeMarkedV1(b, y, x).text]);
  });
  eq('#112 T1: the record holds only the sentences', mm('Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.').found, [{ kept: 'Gé hraje.', other: 'Há spí.' }]);
  // Z1: the older wide text comes from the other side: as before (no marker with the own version).
  eq('#112 Z1: an older wide marker on the other side: as before', mm('Dé jde ven.', 'Há spí. Dé jde ven.', 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧').text, 'Há spí. Dé jde ven. ⟦druhá verze: Gé hraje. Dé jde ven.⟧');
  // The wide conflict known (a record in any state) or resolved: the wide scope as before.
  const wideSeen = mergeMarked('Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.', undefined, { narrow: true, seen: (k, o) => k === 'Gé hraje. Dé jde ven.' && o === 'Há spí. Dé jde ven.' });
  eq('#112: a record of the wide conflict -> the wide marker', wideSeen.text, 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧');
  const wideSkip = mergeMarked('Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.', (k) => (k === 'Gé hraje. Dé jde ven.' ? 'skip' : 'report'), N);
  eq('#112: resolved with the wide versions -> nothing reported', [wideSkip.text, wideSkip.found.length], ['Gé hraje. Dé jde ven.', 0]);
  // Three devices: a third sentence at the same place merged into a narrow result.
  const m2 = mm('Dé jde ven.', 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.').text;
  const m3x = mm('Dé jde ven.', m2, 'Ix běží. Dé jde ven.');
  eq('#112: three devices: each sentence once, its own marker', [m3x.text, m3x.found], ['Gé hraje. ⟦druhá verze: Há spí.⟧ ⟦druhá verze: Ix běží.⟧ Dé jde ven.', [{ kept: 'Gé hraje.', other: 'Ix běží.' }]]);
  // An older app merging a narrow marker: nothing lost, no marker inside a marker.
  const v1 = mergeMarkedV1('Dé jde ven.', 'Há spí. Dé jde ven.', m2).text;
  eq('#112: an older app merges a narrow marker: every sentence kept', ['Gé hraje.', 'Há spí.', 'Dé jde ven.'].every((w) => v1.includes(w)) && !/⟦[^⟧]*⟦/.test(v1), true);

  // G4: a new line both sides added at the same place (#111, no full stop – a song): the marker holds
  // only that line; edge cases that keep the whole sentence; an emoji never split.
  const lineCases: [string, string, string, string, string][] = [
    ['#111: a new line at the end', 'Hej hou\nhej hou', 'Hej hou\nhej hou\ndo práce jdu', 'Hej hou\nhej hou\ndo školy jdu', 'Hej hou\nhej hou\ndo práce jdu ⟦druhá verze: do školy jdu⟧'],
    ['#111: a new line at the start', 'hej hou\ndo práce jdu', 'Ahoj hou\nhej hou\ndo práce jdu', 'Nazdar hou\nhej hou\ndo práce jdu', 'Ahoj hou ⟦druhá verze: Nazdar hou⟧\nhej hou\ndo práce jdu'],
    ['#111: a new line in the middle', 'Hej hou\ndo práce jdu', 'Hej hou\nhej hola\ndo práce jdu', 'Hej hou\nhej haló\ndo práce jdu', 'Hej hou\nhej hola ⟦druhá verze: hej haló⟧\ndo práce jdu'],
    ['G4: glued to the sentence before on one side: as before', 'Dé jde ven.', 'Dé jde ven.Gé hraje.', 'Dé jde ven. Há spí.', mergeMarkedV1('Dé jde ven.', 'Dé jde ven.Gé hraje.', 'Dé jde ven. Há spí.').text],
    ['G4: an abbreviation before the new sentence: as before', 'Řekl atd. Dé jde ven.', 'Řekl atd. Gé hraje. Dé jde ven.', 'Řekl atd. Há spí. Dé jde ven.', mergeMarkedV1('Řekl atd. Dé jde ven.', 'Řekl atd. Gé hraje. Dé jde ven.', 'Řekl atd. Há spí. Dé jde ven.').text],
    ['G4: a single letter before the new sentence: as before', 'Plán B. Dé jde ven.', 'Plán B. Gé hraje. Dé jde ven.', 'Plán B. Há spí. Dé jde ven.', mergeMarkedV1('Plán B. Dé jde ven.', 'Plán B. Gé hraje. Dé jde ven.', 'Plán B. Há spí. Dé jde ven.').text],
    ['G4: a line break inside one side: as before', 'Dé jde ven.', 'Gé\nhraje. Dé jde ven.', 'Há spí. Dé jde ven.', mergeMarkedV1('Dé jde ven.', 'Gé\nhraje. Dé jde ven.', 'Há spí. Dé jde ven.').text],
    ['G4: an emoji in the sentences', 'Dé jde ven.', 'Gé hraje 😀. Dé jde ven.', 'Há spí 👨‍👩‍👧. Dé jde ven.', 'Gé hraje 😀. ⟦druhá verze: Há spí 👨‍👩‍👧.⟧ Dé jde ven.'],
  ];
  for (const [name, b, x, y, ex] of lineCases) {
    const m = mm(b, x, y);
    const again = [mm(b, m.text, x), mm(b, m.text, y), mm(b, x, m.text)];
    eq(`${name}: X local, merged again unchanged`, [m.text, ...again.map((q) => [q.text, q.found.length])], [ex, ...again.map(() => [ex, 0])]);
  }
  eq('#111: a new line: without narrow markers as the older app', mergeMarked('Hej hou\nhej hou', 'Hej hou\nhej hou\ndo práce jdu', 'Hej hou\nhej hou\ndo školy jdu').text, 'Hej hou\nhej hou\ndo práce jdu ⟦druhá verze: hej hou\ndo školy jdu⟧');
  // G4 Z3: a narrow marker already there, merged with a side of an older app (narrow ones may not be
  // written): kept as it is, not moved after the next sentence or reported again.
  const z3 = mergeMarked('Dé jde ven.', narrowT0, 'Há spí. Dé jde ven.');
  eq('G4: an existing narrow marker vs an older side: unchanged, nothing reported', [z3.text, z3.found.length], [narrowT0, 0]);
  // Two devices' markers aligned after another marker (Z5 of the plan, also without narrow markers): one
  // space in the marker, never two (the older app wrote "⟦druhá verze:  D.⟧").
  const zb = 'A. ⟦druhá verze: B.⟧ C.';
  const zl = 'A. ⟦druhá verze: B.⟧ D. ⟦druhá verze: C.⟧';
  const zr = 'A. ⟦druhá verze: B.⟧ C. ⟦druhá verze: D.⟧';
  eq('D-098: a canonical form after a marker has one space in its marker (both orders)', [mergeMarked(zb, zl, zr).text, mergeMarked(zb, zr, zl).text, mergeMarkedV1(zb, zl, zr).text], ['A. ⟦druhá verze: B.⟧ C. ⟦druhá verze: D.⟧', 'A. ⟦druhá verze: B.⟧ C. ⟦druhá verze: D.⟧', 'A. ⟦druhá verze: B.⟧ C. ⟦druhá verze:  D.⟧']);
  // #111: a line break ends a marker's scope like a sentence end (unchanged behaviour), with and
  // without narrow markers; edits on different lines merge without a conflict.
  const song = 'Hej hou\nhej hou\ndo práce jdu';
  for (const opt of [{}, N]) {
    const tag = opt === N ? ' (narrow)' : '';
    const m111 = (l: string, r: string) => mergeMarked(song, l, r, undefined, opt).text;
    eq(`#111 L1: the first line${tag}`, m111('Ahoj hou\nhej hou\ndo práce jdu', 'Nazdar hou\nhej hou\ndo práce jdu'), 'Ahoj hou ⟦druhá verze: Nazdar hou⟧\nhej hou\ndo práce jdu');
    eq(`#111 L2: the middle line${tag}`, m111('Hej hou\nhej hola\ndo práce jdu', 'Hej hou\nhej haló\ndo práce jdu'), 'Hej hou\nhej hola ⟦druhá verze: hej haló⟧\ndo práce jdu');
    eq(`#111 L3: the last line${tag}`, m111('Hej hou\nhej hou\ndo školy jdu', 'Hej hou\nhej hou\ndo dílny jdu'), 'Hej hou\nhej hou\ndo školy jdu ⟦druhá verze: do dílny jdu⟧');
    eq(`#111 L4: different lines merge${tag}`, [m111('Ahoj hou\nhej hou\ndo práce jdu', 'Hej hou\nhej hou\ndo školy jdu'), m111('Hej hou\nhej hou\ndo školy jdu', 'Ahoj hou\nhej hou\ndo práce jdu')], ['Ahoj hou\nhej hou\ndo školy jdu', 'Ahoj hou\nhej hou\ndo školy jdu']);
    eq(`#111 L5: neighbouring lines merge${tag}`, m111('Hej hola\nhej hou\ndo práce jdu', 'Hej hou\nahoj hou\ndo práce jdu'), 'Hej hola\nahoj hou\ndo práce jdu');
  }

  // merge3: narrow markers only when both sides were written at level 2 (D-098).
  const P = (lv: number | undefined, bs: Block[]) => {
    const p = newProject(bs);
    if (lv) p.rev = { updatedAt: 1, version: 1, lv };
    return p;
  };
  const b0 = [B('b0', 'action', 'Áčko.'), B('b1', 'action', 'Dé jde ven.')];
  const xs = [B('b0', 'action', 'Áčko.'), B('x1', 'action', 'Gé hraje. Dé jde ven.')];
  const ys = [B('b0', 'action', 'Áčko.'), B('y1', 'action', 'Há spí. Dé jde ven.')];
  const narrowT = 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.';
  const wideT = 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧';
  const g = (bl: number | undefined, xl: number | undefined, yl: number | undefined) => {
    const r = merge3(P(bl, b0), P(xl, xs), P(yl, ys));
    return [texts(r.project).join('|'), r.project.rev?.lv ?? null];
  };
  eq('#112 merge3: both sides level 2 -> narrow (as reported: new elements)', g(undefined, 2, 2), [`b0:Áčko.|x1:${narrowT}`, 2]);
  eq('#112 merge3: one side older -> wide, the result at the lower level', [g(2, 2, undefined), g(2, undefined, 2), g(undefined, undefined, undefined)], [[`b0:Áčko.|x1:${wideT}`, null], [`b0:Áčko.|x1:${wideT}`, null], [`b0:Áčko.|x1:${wideT}`, null]]);
  eq('#112 merge3: a higher level on one side -> the lower one', g(undefined, 3, 2), [`b0:Áčko.|x1:${narrowT}`, 2]);
  eq('G4: both sides at a higher level -> the result at this app\'s level (never above it)', g(undefined, APP_LEVEL + 1, APP_LEVEL + 1), [`b0:Áčko.|x1:${narrowT}`, APP_LEVEL]);
  // In one element.
  const one2 = (t: string) => P(2, [B('x', 'action', t)]);
  eq('#112 merge3: in one element', merge3(one2('Dé jde ven.'), one2('Gé hraje. Dé jde ven.'), one2('Há spí. Dé jde ven.')).project.blocks[0].text, narrowT);
  // A record of the wide conflict already in the project (any state): the wide marker, no new record.
  const wideRec = (state: 'open' | 'resolved') => {
    const place = { col: 'blocks', item: 'x', field: 'text' };
    const id = valueConflictId('text', place, 'Gé hraje. Dé jde ven.', 'Há spí. Dé jde ven.');
    const l = one2('Gé hraje. Dé jde ven.');
    l.mergeConflicts = [{ id, state, kind: 'text', place, kept: 'Gé hraje. Dé jde ven.', other: 'Há spí. Dé jde ven.', at: '2026-12-01T00:00:00.000Z', ...(state === 'resolved' ? { res: { chosen: valueHash('Gé hraje. Dé jde ven.') } } : {}) }] as Project['mergeConflicts'];
    return merge3(one2('Dé jde ven.'), l, one2('Há spí. Dé jde ven.'));
  };
  const ro = wideRec('open');
  eq('#112 merge3: an open wide record -> the wide marker, no new record', [ro.project.blocks[0].text, ro.report.found.length], [wideT, 0]);
  const rr = wideRec('resolved');
  eq('#112 merge3 K4: resolved before the update -> stays resolved, nothing reported', [rr.project.blocks[0].text, rr.report.found.length], ['Gé hraje. Dé jde ven.', 0]);
  // The save stamp: this app's level; merged = the lower of the two.
  eq('D-098: bumpRev writes the level', bumpRev(clone(base)).rev?.lv, APP_LEVEL);

  // Fuzz: whole sentences inserted / replaced at sentence borders (narrow markers) – nothing lost, the
  // result merged again unchanged, both devices converge, an unchanged sentence never in a marker, an
  // older app merging the result loses nothing.
  let seed = 112;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let w = 0;
  const sentence = () => {
    const n = 1 + Math.floor(rnd() * 3);
    const ws = Array.from({ length: n }, () => `Slovo${++w}`);
    return ws.join(' ') + (rnd() < 0.15 ? ' atd.' : rnd() < 0.5 ? '.' : rnd() < 0.5 ? '!' : '?');
  };
  /** A side: a new sentence inserted at `k` (or a sentence of the base replaced). */
  const edit = (ss: string[], k: number) => {
    const o = [...ss];
    if (rnd() < 0.8 || !o.length) o.splice(k, 0, sentence());
    else o[Math.min(k, o.length - 1)] = sentence();
    return o;
  };
  const glue = (o: string[], nl: Set<string>) => o.map((x, i) => x + (i < o.length - 1 ? (nl.has(x) ? '\n' : ' ') : '')).join('');
  let lost = 0;
  let idem = 0;
  let asV1 = 0;
  let conv = 0;
  let inMarker = 0;
  let oldLost = 0;
  let narrowSeen = 0;
  const words = (t: string) => new Set(t.match(/Slovo\d+/g) ?? []);
  const markerWords = (t: string) => new Set((t.match(/⟦[^⟧]*⟧/g) ?? []).join(' ').match(/Slovo\d+/g) ?? []);
  /** One sentence (no sentence end inside). */
  const single = (t: string) => /^[^.!?…]*[.!?…]+$/.test(t.trim());
  for (let i = 0; i < 400; i++) {
    const ss = Array.from({ length: 1 + Math.floor(rnd() * 4) }, sentence);
    // Line breaks after some sentences of the base (#111).
    const nl = new Set(ss.filter(() => rnd() < 0.2));
    const k = Math.floor(rnd() * (ss.length + 1));
    const xs = edit(ss, k);
    const ys = edit(ss, rnd() < 0.7 ? k : Math.floor(rnd() * (ss.length + 1)));
    const b = glue(ss, nl);
    const x = glue(xs, nl);
    const y = glue(ys, nl);
    const mx = mm(b, x, y);
    const my = mm(b, y, x);
    const narrowed = mx.text !== mergeMarked(b, x, y).text || my.text !== mergeMarked(b, y, x).text;
    if (narrowed) narrowSeen++;
    const typed = [...new Set([...words(x), ...words(y)])].filter((v) => !words(b).has(v));
    for (const t of [mx.text, my.text]) if (typed.some((v) => !words(t).has(v))) lost++;
    const again = [mm(b, mx.text, x), mm(b, mx.text, y), mm(b, x, mx.text)];
    // No narrow marker: the first merge exactly as the older app's.
    if (!narrowed && mx.text !== mergeMarkedV1(b, x, y).text) asV1++;
    // Merged again with either side (the old base, #134): unchanged, nothing reported.
    if (again.some((q) => q.text !== mx.text || q.found.length)) idem++;
    // Converge when every conflict was one sentence against one sentence (narrow; the wide scope with
    // more sentences in a marker did not converge before either).
    if (narrowed && [...mx.found, ...my.found].every((f) => single(f.kept) && single(f.other))) {
      const c1 = mm(b, mx.text, my.text);
      const c2 = mm(b, my.text, mx.text);
      if (c1.text !== c2.text || c1.found.length || c2.found.length) conv++;
    }
    // A sentence of the base both sides kept whole (no abbreviation around: the wide scope): never in a
    // narrow marker.
    if (narrowed && ![x, y].some((t) => t.includes('atd.'))) {
      const mw = markerWords(mx.text);
      if (ss.filter((t) => xs.includes(t) && ys.includes(t)).some((t) => [...words(t)].some((v) => mw.has(v)))) inMarker++;
    }
    for (const t of [mergeMarkedV1(b, mx.text, y).text, mergeMarkedV1(b, y, mx.text).text]) if (typed.some((v) => !words(t).has(v)) || /⟦[^⟧]*⟦/.test(t)) oldLost++;
  }
  eq('fuzz #112: no word lost', lost, 0);
  eq('fuzz #112: merged again unchanged', idem, 0);
  eq('fuzz #112: without a narrow marker the first merge is as before', asV1, 0);
  eq('fuzz #112: both devices converge', conv, 0);
  eq('fuzz #112: a sentence both sides kept is never in a marker', inMarker, 0);
  eq('fuzz #112: an older app merging the result loses nothing', oldLost, 0);
  eq('fuzz #112: … narrow markers in many cases', narrowSeen >= 60, true);
  void isMarker;
  void markerOther;
}

// #128 / D-099: a version a newer app wrote (`rev.rw` above this app's level) is never merged – whichever
// side it is; a write level up to this app's is carried by the result (the higher of the two).
{
  const at = (text: string, rw?: number) => {
    const p = newProject([{ id: 'a', type: 'action', text }]);
    p.rev = { updatedAt: 1, version: 1, lv: 2, ...(rw ? { rw } : {}) };
    return p;
  };
  const tries = [
    [at('A.', APP_LEVEL + 1), at('A. B.'), at('A. C.')],
    [at('A.'), at('A. B.', APP_LEVEL + 1), at('A. C.')],
    [at('A.'), at('A. B.'), at('A. C.', APP_LEVEL + 1)],
  ] as const;
  eq('#128 merge3: a newer app\'s version on any side -> refused', tries.map(([b, l, r]) => {
    try {
      merge3(b, l, r);
      return 'merged';
    } catch (e) {
      return e instanceof NewerVersion ? 'refused' : String(e);
    }
  }), ['refused', 'refused', 'refused']);
  // D-185: a merge is written by this app – at its format number, whatever the levels of the sides.
  eq('#128 merge3: a write level up to this app\'s -> the format number (D-185)', [merge3(at('A.'), at('A. B.', 2), at('A. C.')).project.rev?.rw, merge3(at('A.'), at('A. B.'), at('A. C.')).project.rev?.rw ?? null, merge3(at('A.'), at('A. B.', 5), at('A. C.')).project.rev?.rw], [APP_LEVEL, APP_LEVEL, APP_LEVEL]);
}

// #134: a result merged again with one of its sides against the old base (a queue / a second window
// delivering again) – unchanged, never a sentence or a marker twice, nothing reported.
{
  const again = (b: string, x: string, y: string) => {
    const m = mergeMarked(b, x, y);
    return [m.text, ...[mergeMarked(b, m.text, x), mergeMarked(b, m.text, y), mergeMarked(b, x, m.text)].map((q) => (q.found.length ? '!' : q.text))];
  };
  const m1 = 'Slovo32. Slovo34?\nSlovo35?';
  eq('#134: a sentence typed on a new line, merged again with either side', again('Slovo32. Slovo33?', 'Slovo32. Slovo34?', 'Slovo32. Slovo33?\nSlovo35?'), [m1, m1, m1, m1]);
  const m2 = 'Petr jde. Jana spí. Karel přijde.';
  eq('#134: a sentence added after an edited one, merged again', again('Petr jde. Jana čeká.', 'Petr jde. Jana spí.', 'Petr jde. Jana čeká. Karel přijde.'), [m2, m2, m2, m2]);
  const m3 = 'Slovo579. Slovo577 Slovo578.';
  eq('#134: the whole text replaced, a sentence added on the other side, merged again', again('Slovo576 atd.', 'Slovo576 atd. Slovo577 Slovo578.', 'Slovo579.'), [m3, m3, m3, m3]);
  // After a conflict: the marker never twice; the other side merging it keeps its own version first.
  const cb = 'Slovo85!\nSlovo86 Slovo87 atd.';
  const cx = 'Slovo88 Slovo89 atd. Slovo86 Slovo87 atd.';
  const cy = 'Slovo90 Slovo91! Slovo85!\nSlovo86 Slovo87 atd.';
  const cm = mergeMarked(cb, cx, cy).text;
  eq('#134: a conflict merged again with either side: one marker, unchanged', [mergeMarked(cb, cm, cy).text, mergeMarked(cb, cm, cx).text, mergeMarked(cb, cx, cm).text], [cm, cm, cm]);
  eq('… the other side merging it: as merging the two sides that way', mergeMarked(cb, cy, cm).text, mergeMarked(cb, cy, cx).text);
  // A remote marker is left out only when it holds the local side's version of its own sentence –
  // never because its version happens to be somewhere else in the local text (G4).
  eq('#134: a marker whose version is elsewhere in the local text stays', [
    mergeMarked('Jana čeká. Petr spí.', 'Jana čeká. Petr spí. Pak řekla, že Jana přišla.', 'Jana odešla. ⟦druhá verze: Jana přišla.⟧ Petr spí.').text,
    mergeMarked('Jana čeká. Petr spí.', 'Jana čeká. Petr spí. Ano.', 'Jana odešla. ⟦druhá verze: Ano.⟧ Petr spí.').text,
  ], ['Jana odešla. ⟦druhá verze: Jana přišla.⟧ Petr spí. Pak řekla, že Jana přišla.', 'Jana odešla. ⟦druhá verze: Ano.⟧ Petr spí. Ano.']);
  // A side is taken as it is only when it really has the other's edits (G4): never through a full stop
  // the two diffs align differently, a marker version the side added itself, or an edit next to it.
  eq('#134: a deleted sentence is not "had" by a side that edited the one before', mergeText('Petr jde. Jana spí.', 'Karel jde. Jana spí.', 'Petr jde.').text, 'Karel jde.');
  eq('#134: a marker the local side added itself never stands for a deleted line', mergeMarked('jde atd. prší.\n„domů!“ řekl.', 'jde atd. prší. ⟦druhá verze: Jana Q402x?⟧\n„domů!“ řekl.', 'jde atd. prší.').text, 'jde atd. prší. ⟦druhá verze: Jana Q402x?⟧');
  eq('#134: a marker with the other side\'s sentence, that side edited more: its edit kept', mergeMarked('Dé jde ven.', 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.', 'Há spí. Dé jde domů.').text, 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde domů.');
  eq('#134: a marker with a version of the base stays', mergeMarked('Jana čeká. Petr jde.', 'Jana čeká. Petr jde domů.', 'Jana spí. ⟦druhá verze: Jana čeká.⟧ Petr jde domů.').text, 'Jana spí. ⟦druhá verze: Jana čeká.⟧ Petr jde domů.');
  eq('… also when the local side has the other\'s edits elsewhere', mergeMarked('Jana čeká. Petr jde. Ema sedí.', 'Jana čeká. Petr běží. Ema sedí. Karel.', 'Jana spí. ⟦druhá verze: Jana čeká.⟧ Petr jde. Ema sedí. Karel.').text, 'Jana spí. ⟦druhá verze: Jana čeká.⟧ Petr běží. Ema sedí. Karel.');
  eq('#134: lines without full stops are sentences too: edits in two lines merge', mergeText('Petr prší\nčeká Jana pak domů\nčeká prší čeká pak', 'Petr prší\ndomů čeká venku Nové300\nčeká prší čeká pak', 'Petr prší\nčeká Jana pak domů\nvenku čeká prší Nové301'), { text: 'Petr prší\ndomů čeká venku Nové300\nvenku čeká prší Nové301', conflict: false });
  // An unchanged sentence is never pulled apart to match words of an edited one next to it.
  eq('#134: edits in two different sentences merge, no marker mixing them', mergeText('Petr prší. čeká Jana pak domů. čeká prší čeká pak.', 'Petr prší. domů čeká venku Nové300. čeká prší čeká pak.', 'Petr prší. čeká Jana pak domů. venku čeká prší Nové301'), { text: 'Petr prší. domů čeká venku Nové300. venku čeká prší Nové301', conflict: false });
  // Still a conflict where it is one: neighbouring edits, an edit undone by the other side.
  eq('#134: neighbouring deletions stay a conflict', mergeText('Petr velmi rychle běží.', 'Petr rychle běží.', 'Petr velmi běží.').conflict, true);

  // Fuzz: a sentence edited, added or replaced on each side (sometimes on a new line; the remote side
  // sometimes edits the local one further); every result merged again with every side.
  let seed = 134;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  // Every word once (a word repeated from elsewhere is another matter: matching it to the wrong
  // sentence is the alignment's, not merging again – cautious-test covers that with few words).
  let fresh = 0;
  let wn = 0;
  const sent = () => Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => `Slovo${wn++}`).join(' ') + (rnd() < 0.7 ? '.' : rnd() < 0.5 ? '!' : '?');
  const edit = (t: string) => {
    const ss = t.split(/(?<=[.!?])\s/);
    const i = Math.floor(rnd() * ss.length);
    const k = rnd();
    if (k < 0.35) ss[i] = sent().replace(/[.!?]$/, ` Nové${fresh++}.`);
    else if (k < 0.7) ss.splice(i + (rnd() < 0.5 ? 0 : 1), 0, `Nové${fresh++} ${sent()}`);
    else ss[i] = ss[i].replace(/[.!?]$/, ` Nové${fresh++}$&`);
    const j = rnd() < 0.15 ? Math.floor(rnd() * ss.length) : -1;
    return ss.map((v, q) => v + (q < ss.length - 1 ? (q === j ? '\n' : ' ') : '')).join('');
  };
  const flat = (t: string) => t.replace(/\s+/g, ' ');
  const typedIn = (t: string) => t.match(/Nové\d+/g) ?? [];
  const twice = (t: string) => {
    const ws = typedIn(stripMarkers(t));
    return new Set(ws).size !== ws.length;
  };
  let bad = 0;
  let dup = 0;
  let lostW = 0;
  let clean = 0;
  for (let i = 0; i < 400; i++) {
    const b = Array.from({ length: 2 + Math.floor(rnd() * 4) }, sent).join(' ');
    const x = edit(b);
    const y = rnd() < 0.3 ? edit(x) : edit(b);
    const m = mergeMarked(b, x, y);
    const again = [mergeMarked(b, m.text, x), mergeMarked(b, m.text, y), mergeMarked(b, x, m.text), mergeMarked(b, y, m.text)];
    // Merged without a conflict: merged again with any side, the same text (white space aside – a line
    // break one side typed where the other a space is a separate, older matter) and nothing reported.
    if (!m.found.length) {
      clean++;
      if (again.some((q) => flat(q.text) !== flat(m.text) || q.found.length)) bad++;
    }
    const typed = new Set([...typedIn(x), ...typedIn(y)]);
    for (const q of again) {
      if ([...typed].some((v) => !q.text.includes(v))) lostW++;
      if (!twice(m.text) && twice(q.text)) dup++;
    }
  }
  eq('#134 fuzz 400: merged again unchanged, no word lost, none twice in the kept text', [bad, lostW, dup, clean > 150], [0, 0, 0, true]);
}

// #143: the same words typed on both sides, white space different – a line break is never dropped for
// the other side's space, whichever side merges; different words stay a conflict.
{
  const b = 'Petr pak spí. Jana spí.';
  const x = 'Nové domů jde. Petr pak spí. Jana spí.';
  const y = 'Nové domů jde.\nPetr pak spí. Jana spí. Pak odejde.';
  const want = 'Nové domů jde.\nPetr pak spí. Jana spí. Pak odejde.';
  eq('#143: a line break typed on one side, a space on the other: kept (both orders)', [mergeText(b, x, y), mergeText(b, y, x)], [{ text: want, conflict: false }, { text: want, conflict: false }]);
  eq('#143: only white space changed on both: the line break wins, the same both ways', [mergeText('A B C', 'A  B C', 'A\nB C').text, mergeText('A B C', 'A\nB C', 'A  B C').text], ['A\nB C', 'A\nB C']);
  eq('#143: spaces only, no line break: the wider space kept, the same both ways', [mergeText('A B C', 'A  B C', 'A   B C').text, mergeText('A B C', 'A   B C', 'A  B C').text], ['A   B C', 'A   B C']);
  eq('#143: different words still a conflict', mergeText('Jde.', 'Jde domů.', 'Jde\nven.').conflict, true);
}

// #142: a sentence one side typed, the other typed it too and rewrote the sentence after it – the
// words of the new sentence are never matched with the rewritten one (never repeated); #145: a marker
// holding the own sentence with the other side's certain edits is the own version (never a second
// marker when that side merges the result again).
{
  const b = 'Jana jde jde venku čeká. spí čeká čeká domů domů. pak čeká spí spí? Jana čeká pak pak Petr. Petr Petr.';
  const x = 'Jana jde jde venku čeká. spí čeká čeká domů domů. Nové604 rychle Petr pak Jana? pak čeká spí spí? Jana čeká pak pak Petr. Petr Petr.';
  const y = 'Jana jde jde venku čeká. spí čeká čeká domů domů. Nové604 rychle Petr pak Jana? čeká prší Nové605. Jana čeká pak pak Petr. Petr Petr.';
  eq('#142: the typed sentence once, the rewrite kept (both orders, no conflict)', [mergeMarked(b, x, y), mergeMarked(b, y, x)], [{ text: y, found: [] }, { text: y, found: [] }]);
  eq('#142: a sentence both typed at the end, a deleted one before it: no conflict', mergeText('A1 A2 A3 A4! S5 S6 S7 S8. S9 S10 S11 S12.', 'A1 A2 A3 A4! S5 S6 S7 S8. T1 T2 T3 T4 N6.', 'A1 A2 A3 A4! S5 S6 S7 S8 N7.\nT1 T2 T3 T4 N6.'), { text: 'A1 A2 A3 A4! S5 S6 S7 S8 N7.\nT1 T2 T3 T4 N6.', conflict: false });
  // G4: a sentence end is the only mark not judged when a deletion is weighed – a comma still counts; the
  // same words deleted with a full stop more on one side -> that side, whichever is local.
  eq('#142 G4: a comma deleted against a rewrite stays a conflict', mergeText('Jana, Petr spí.', 'Jana, Eva spí.', 'Jana spí.').conflict, true);
  eq('#142 G4: the same words deleted, a full stop more on one side: that side both ways', [mergeText('Petr jde domů.', 'Petr jde.', 'Petr jde'), mergeText('Petr jde domů.', 'Petr jde', 'Petr jde.')], [{ text: 'Petr jde', conflict: false }, { text: 'Petr jde', conflict: false }]);
  // A conflict after a sentence both typed: each side keeps its own white space (the kept text as it was).
  eq('#142 G4: a conflict next to the agreed sentences keeps the local text exactly (both orders)', [mergeMarked('Xx.', 'N1 N2. M1 M2.', 'N1 N2. Xx Y1. M1 M2.').text, mergeMarked('Xx.', 'N1 N2. Xx Y1. M1 M2.', 'N1 N2. M1 M2.').text], ['N1 N2. M1 M2. ⟦druhá verze: N1 N2. Xx Y1. M1 M2.⟧', 'N1 N2. Xx Y1. M1 M2. ⟦druhá verze: N1 N2. M1 M2.⟧']);
  // The new sentence is a part of a longer base sentence (not where a sentence starts): still never repeated.
  {
    const xb = 'Jana jde jde venku čeká. spí čeká čeká domů domů. pak pak Petr. pak čeká spí spí? Jana čeká pak pak Petr. Petr Petr.';
    const yb = 'Jana jde jde venku čeká. spí čeká čeká domů domů. pak pak Petr. čeká prší Nové605. Jana čeká pak pak Petr. Petr Petr.';
    const r = mergeMarked(b, xb, yb).text;
    eq('#142 G4: a new sentence that is a part of a base sentence: once', r.split('pak pak Petr.').length - 1, 2);
  }
  // A marker the first merge added right next to the other side's edit (a pure insertion) does not keep
  // the result from being the side that holds all changes (D-113 (1)): merged again, unchanged.
  {
    const mb = 'rychle Jana! prší rychle spí prší pak. Jana domů. čeká čeká domů Jana rychle. domů čeká čeká čeká rychle.';
    const mx = 'Jana Jana rychle Nové304. prší rychle spí prší pak. Jana domů. čeká čeká domů Jana rychle. domů čeká čeká čeká rychle.';
    const my = 'Nové305 domů prší jde Petr Petr. rychle Jana! prší rychle spí prší pak. Jana domů. čeká čeká domů Jana rychle. domů čeká čeká čeká rychle.';
    const m = mergeMarked(mb, mx, my).text;
    eq('#142: a marker next to the other side\'s edit: merged again unchanged', [mergeMarked(mb, m, mx), mergeMarked(mb, m, my), mergeMarked(mb, mx, m)].every((q) => q.text === m && !q.found.length), true);
  }
  eq('#142: a new sentence with base words in it, typed only on one side: as before', mergeText('Petr jde. Jana spí.', 'Petr jde. Jana jde domů. Jana spí.', 'Petr běží. Jana spí.'), { text: 'Petr běží. Jana jde domů. Jana spí.', conflict: false });

  const b2 = 'Petr rychle. pak Jana. Jana Jana čeká Jana.';
  const x2 = 'Petr rychle. spí jde rychle Jana Jana Nové502. Jana Jana čeká Jana.';
  const y2 = 'Petr rychle. pak Jana Nové503. Jana Jana čeká Jana.';
  const m2 = mergeMarked(b2, x2, y2).text;
  eq('#145: the first merge: one marker with the other version (certain edits in it)', m2, 'Petr rychle. spí jde rychle Jana Jana Nové502. ⟦druhá verze: spí jde rychle Jana Nové503.⟧ Jana Jana čeká Jana.');
  const ym = mergeMarked(b2, y2, m2);
  eq('#145: the other side merging it: one marker, as merging the two sides that way', [ym.text, (ym.text.match(/⟦/g) ?? []).length], [mergeMarked(b2, y2, x2).text, 1]);
  eq('#145: merged again with either side as the other: unchanged, nothing reported', [mergeMarked(b2, m2, x2), mergeMarked(b2, m2, y2), mergeMarked(b2, x2, m2)], [{ text: m2, found: [] }, { text: m2, found: [] }, { text: m2, found: [] }]);
  // A marker with a version the own side never had stays (only the own version with certain edits goes).
  const other = 'Petr rychle. spí jde rychle Jana Jana Nové502. ⟦druhá verze: spí jde rychle Jana Nové999.⟧ Jana Jana čeká Jana.';
  eq('#145: a marker with a version the own side never had stays', mergeMarked(b2, y2, other).text.includes('Nové999'), true);

  // Fuzz with few words (each repeated – the alignment can pair them wrongly): nothing typed is lost,
  // a typed word is never twice in the visible text of the first merge.
  let seed = 142;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const W = ['Petr', 'jde', 'domů', 'Jana', 'čeká', 'venku', 'prší', 'rychle', 'pak', 'spí'];
  let fresh = 0;
  const sent = () => Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => W[Math.floor(rnd() * W.length)]).join(' ') + (rnd() < 0.7 ? '.' : rnd() < 0.5 ? '!' : '?');
  const edit = (t: string) => {
    const ss = t.split(/(?<=[.!?])\s/);
    const i = Math.floor(rnd() * ss.length);
    const k = rnd();
    if (k < 0.35) ss[i] = sent().replace(/[.!?]$/, ` Nové${fresh++}.`);
    else if (k < 0.7) ss.splice(i + (rnd() < 0.5 ? 0 : 1), 0, `Nové${fresh++} ${sent()}`);
    else ss[i] = ss[i].replace(/[.!?]$/, ` Nové${fresh++}$&`);
    const j = rnd() < 0.15 ? Math.floor(rnd() * ss.length) : -1;
    return ss.map((v, q) => v + (q < ss.length - 1 ? (q === j ? '\n' : ' ') : '')).join('');
  };
  const typedIn = (t: string) => t.match(/Nové\d+/g) ?? [];
  let lost = 0;
  let twice = 0;
  let nested = 0;
  let asym = 0;
  let changed = 0;
  for (let i = 0; i < 500; i++) {
    const b = Array.from({ length: 2 + Math.floor(rnd() * 4) }, sent).join(' ');
    const x = edit(b);
    const y = rnd() < 0.3 ? edit(x) : edit(b);
    const typed = new Set([...typedIn(x), ...typedIn(y)]);
    const mx = mergeMarked(b, x, y);
    if (!mx.found.length && mx.text !== mergeMarked(b, y, x).text) asym++;
    if ([mergeMarked(b, mx.text, x), mergeMarked(b, mx.text, y), mergeMarked(b, x, mx.text)].some((q) => q.text !== mx.text || q.found.length)) changed++;
    for (const m of [mx.text, mergeMarked(b, y, x).text]) {
      if ([...typed].some((v) => !m.includes(v))) lost++;
      const vis = typedIn(stripMarkers(m));
      if (new Set(vis).size !== vis.length) twice++;
      for (const q of [mergeMarked(b, m, x).text, mergeMarked(b, m, y).text, mergeMarked(b, y, m).text, mergeMarked(b, x, m).text]) {
        if ([...typed].some((v) => !q.includes(v))) lost++;
        if (/⟦[^⟧]*⟦/.test(q)) nested++;
      }
    }
  }
  eq('#142 fuzz 500 (few words): nothing lost, no typed word twice in the visible text, no nested marker, symmetric without a conflict', [lost, twice, nested, asym], [0, 0, 0, 0]);
  // Merged again with a side (D-113): a few cases still change with few, repeated words (measured 2 of 500; bound 5).
  console.log('  #142 fuzz: merged again changed in', changed);
  eq('#142 fuzz 500: merged again changes at most as measured', changed <= 5, true);
}

// Locked pages (#345, D-169): one whole value; an unlock wins over anchors only moved by typing.
{
  const b0 = clone(base);
  b0.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'a1', o: 5, p: 2 }] };
  const moved = (p: Project) => (p.pageLock!.pages[1].o = 9);
  const l = clone(b0);
  delete l.pageLock;
  const r = clone(b0);
  moved(r);
  eq('unlocked here, anchor moved there: unlocked', 'pageLock' in merge3(b0, l, r).project, false);
  eq('… the other way round too', 'pageLock' in merge3(b0, r, l).project, false);
  const relocked = clone(b0);
  relocked.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'c1', o: 0, p: 2 }] };
  eq('unlocked here, locked anew there: the new lock stays', merge3(b0, l, relocked).project.pageLock?.pages[1].b, 'c1');
  const l2 = clone(b0);
  l2.pageLock = { pages: [{ b: 's1', o: 0, p: 1 }, { b: 'd1', o: 0, p: 2 }] };
  const m = merge3(b0, l2, relocked);
  eq('locked differently on both sides: this side’s whole lock, no conflict record', [m.project.pageLock?.pages[1].b, m.project.pageLock?.pages.length, (m.project.mergeConflicts ?? []).length], ['d1', 2, 0]);
  const none = merge3(base, clone(base), clone(base)).project;
  eq('no lock anywhere: none', 'pageLock' in none, false);
}

// #507: a branch's link is this window's (D-179) – except a later merge's moved base from the other side.
{
  const L = (mt?: number, id = 'b1') => ({ id, name: 'V', of: 'F', at: 1, base: mt ? `AT${mt}` : 'FIRST', ...(mt ? { mt, ob: 'FIRST' } : {}) });
  const withLink = (link?: ReturnType<typeof L>) => {
    const p = newProject([B('x', 'action', 'Text.')]);
    if (link) p.branch = link;
    return p;
  };
  eq('#507 later link: the other side\'s later merge / none here yet', [laterBranchLink(withLink(L(10)), withLink(L(20)))?.mt, laterBranchLink(withLink(L()), withLink(L(20)))?.base], [20, 'AT20']);
  eq('#507 later link: never an earlier or the same merge, another branch, none there', [laterBranchLink(withLink(L(20)), withLink(L(10))), laterBranchLink(withLink(L(20)), withLink(L(20))), laterBranchLink(withLink(L(10)), withLink(L(20, 'b2'))), laterBranchLink(withLink(L(10)), withLink()), laterBranchLink(withLink(), withLink(L(20)))], [null, null, null, null, null]);
  const b0 = withLink(L());
  const mine = withLink(L());
  mine.blocks.push(B('m', 'action', 'Moje.'));
  const theirs = withLink(L(30));
  eq('#507 merge3: the moved base from the other side, this side\'s text too', [merge3(b0, mine, theirs).project.branch, merge3(b0, mine, theirs).project.blocks.some((b) => b.id === 'm')], [L(30), true]);
  const shown = withLink(L(10));
  eq('#507 the window takes a merge\'s later link (its own content untouched)', [takeLaterBranchLink(shown, withLink(L(20))), shown.branch, shown.blocks.length], [true, L(20), 1]);
  eq('#507 …never an earlier one or another branch\'s', [takeLaterBranchLink(shown, withLink(L(15))), takeLaterBranchLink(shown, withLink(L(30, 'b2'))), shown.branch?.mt], [false, false, 20]);
  eq('#507 merge3: this side\'s later link stays; another branch\'s never taken', [merge3(b0, withLink(L(40)), theirs).project.branch?.mt, merge3(b0, mine, withLink(L(30, 'b2'))).project.branch?.id], [40, 'b1']);
}

// #548: a copy of the file that went its own way (made before this side's last save) replaced the file. The base
// (this side's last save) is not the copy's ancestor: nothing the copy lacks or has otherwise is its deletion / change.
{
  const p0 = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí u okna.'), B('s2', 'scene', 'EXT. ULICE - NOC'), B('a2', 'action', 'Prší.')]);
  p0.meta.title = 'Film';
  const P = (version: number) => {
    const p = clone(p0);
    p.rev = { updatedAt: version * 1000, version };
    return p;
  };
  const DONE = { id: 'st-sug-done', name: 'Hotovo', color: '#2fbf71' };
  const SUG = [{ id: 'st-sug-wip', name: 'Rozpracováno', color: '#f5a524' }, { id: 'st-sug-review', name: 'K revizi', color: '#3e8ef7' }, DONE];
  // The copy: the first save (v1) copied, then its own save (v2) – statuses added, scene 1 "K revizi", a scene deleted
  const copy = P(2);
  copy.work = { statuses: SUG.map((x) => ({ ...x })), marks: { 's:s1': { s: 'st-sug-review' } }, tasks: [] };
  copy.blocks.push(B('k1', 'action', 'Z kopie.'));
  // This side's save (v2): the script's status "Hotovo", an author, a paragraph
  const base = P(2);
  base.work = { statuses: [{ ...DONE }], marks: { p: { s: 'st-sug-done' } }, tasks: [] };
  base.meta.author = 'Jana';
  base.blocks.splice(2, 0, B('m1', 'action', 'Uloženo tady.'));
  // … then typed here
  const local = clone(base);
  local.blocks.push(B('m2', 'action', 'Psáno potom.'));
  // The cause: taken for the base's descendant, the copy "deleted" everything it never had
  const old = merge3(base, local, copy).project;
  eq('#548 cause: as a descendant the script\'s status, the author and the saved paragraph are gone', [old.work?.marks.p, old.meta.author ?? '', old.blocks.some((b) => b.id === 'm1')], [undefined, '', false]);
  const r = merge3(base, local, copy, { unsure: true });
  const m = r.project;
  eq('#548: the script\'s status set only here stays; the copy\'s scene status and statuses come too (each once)', [m.work?.marks.p, m.work?.marks['s:s1'], (m.work?.statuses ?? []).map((x) => x.id).sort()], [{ s: 'st-sug-done' }, { s: 'st-sug-review' }, ['st-sug-done', 'st-sug-review', 'st-sug-wip']]);
  eq('#548: a single value set only here stays (the author)', m.meta.author, 'Jana');
  eq('#548: the script – what this side saved before, typed after, the copy\'s paragraph, each once in place', texts(m), ['s1:INT. KAVÁRNA - DEN', 'a1:Petr sedí u okna.', 'm1:Uloženo tady.', 's2:EXT. ULICE - NOC', 'a2:Prší.', 'k1:Z kopie.', 'm2:Psáno potom.']);
  eq('#548: nothing to report (only additions on each side)', r.report.total, 0);
  // Both directions: the copy as the local side and this side's save as the remote one (another window merging)
  const back = merge3(copy, clone(copy), local, { unsure: true }).project;
  eq('#548 swapped: the same content', [back.work?.marks.p, back.work?.marks['s:s1'], back.meta.author, back.blocks.length], [{ s: 'st-sug-done' }, { s: 'st-sug-review' }, 'Jana', 7]);
}
{
  // #548: a value the copy has otherwise than the base, unchanged here since: not known who changed it – both kept.
  const base = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Jana čte dopis.'), B('a2', 'action', 'Venku prší.')]);
  base.meta.title = 'Film';
  base.meta.author = 'Jana';
  base.rev = { updatedAt: 2000, version: 2 };
  const copy = clone(base);
  copy.blocks[1].text = 'Petr spí.';
  copy.meta.author = 'Petr';
  copy.blocks.splice(2, 1); // the copy lacks a paragraph this side has (and hasn't touched since the base)
  const local = clone(base);
  local.blocks[0].text = 'INT. BYT - NOC';
  local.meta.title = 'Film 2';
  const r = merge3(base, local, copy, { unsure: true });
  const t = r.project.blocks.find((b) => b.id === 'a1')?.text ?? '';
  eq('#548: a text the copy has otherwise – both versions in it (a conflict), never only one', [t.includes('Jana čte dopis.'), t.includes('Petr spí.'), r.report.total > 0], [true, true, true]);
  eq('#548: a single value the copy has otherwise – this side\'s kept, the other one recorded', [r.project.meta.author, (r.project.mergeConflicts ?? []).some((c) => c.place?.field === 'author')], ['Jana', true]);
  eq('#548: a field the copy has as the base (the title) – this side\'s change, no record', [r.project.meta.title, (r.project.mergeConflicts ?? []).some((c) => c.place?.field === 'title')], ['Film 2', false]);
  eq('#548: a paragraph the copy lacks stays; this side\'s own edit too', [r.project.blocks.some((b) => b.id === 'a2'), r.project.blocks[0].text], [true, 'INT. BYT - NOC']);
  // A real later save (not unsure): its deletion and change are the other side's – as before
  const later = merge3(base, local, copy).project;
  eq('#548 a later save: its deletion and its edit win as before', [later.blocks.some((b) => b.id === 'a2'), later.blocks[1].text, later.meta.author], [false, 'Petr spí.', 'Petr']);
  // What this side deleted after its save stays deleted (this side does follow its base)
  const del = clone(base);
  del.blocks.splice(2, 1);
  const copy2 = clone(base);
  copy2.blocks.push(B('k', 'action', 'Z kopie.'));
  eq('#548: this side\'s own deletion stays; the copy\'s addition comes', texts(merge3(base, del, copy2, { unsure: true }).project), ['s1:INT. BYT - DEN', 'a1:Jana čte dopis.', 'k:Z kopie.']);
}
{
  // #554 (the owner's decision 2026-12-23, replaces #548's silent rule for statuses): the status of the script / a scene
  // the copy has otherwise than this side's last save is a value as any other – this side's kept, the copy's recorded
  // (it may be older: the copy may come from before this side's change); this side's own change stays, a status the
  // copy has as the base too.
  const base = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Jana čte dopis.'), B('s2', 'scene', 'EXT. DVŮR - DEN')]);
  base.rev = { updatedAt: 2000, version: 2 };
  base.work = { statuses: [{ id: 'st-sug-wip', name: 'Rozpracováno', color: '#f5a524' }, { id: 'st-sug-review', name: 'K revizi', color: '#3e8ef7' }], marks: { 's:s1': { s: 'st-sug-wip' }, 's:s2': { s: 'st-sug-wip' } }, tasks: [] };
  const copy = clone(base);
  copy.work!.marks['s:s1'] = { s: 'st-sug-review' };
  const local = clone(base);
  local.work!.marks['s:s2'] = { s: 'st-sug-review' };
  base.work!.marks.p = { s: 'st-sug-review' };
  copy.work!.marks.p = { s: 'st-sug-wip' };
  local.work!.marks.p = { s: 'st-sug-review' };
  const r = merge3(base, local, copy, { unsure: true });
  const m = r.project;
  eq('#554 status: this side\'s status stays (scene and script); its own change too', [m.work?.marks['s:s1'], m.work?.marks['s:s2'], m.work?.marks.p], [{ s: 'st-sug-wip' }, { s: 'st-sug-review' }, { s: 'st-sug-review' }]);
  const recs = (m.mergeConflicts ?? []).filter((c) => c.place?.col === 'wmark');
  eq('#554 status: the copy\'s statuses recorded', recs.map((c) => [c.place?.item, c.place?.field, c.kept, c.other]).sort(), [['p', 's', 'st-sug-review', 'st-sug-wip'], ['s:s1', 's', 'st-sug-wip', 'st-sug-review']]);
  const sc = recs.find((c) => c.place?.item === 'p')!;
  const s1 = recs.find((c) => c.place?.item === 's:s1')!;
  eq('#554 status: readable – place and versions by name', [placeLabel(m, sc), placeLabel(m, s1), shownVersion(m, sc, sc.kept!), shownVersion(m, sc, sc.other!)], ['Scénář · stav', 'Scéna 1 · stav', 'K revizi', 'Rozpracováno']);
  const back = JSON.parse(JSON.stringify(m)) as Project;
  eq('#554 status: the other one can be used', [resolveConflict(back, s1.id, 'other').ok, back.work?.marks['s:s1']], [true, { s: 'st-sug-review' }]);
  eq('#554 status: no silent value taken – no word of it', r.report.takenSilent, undefined);
  // A later save (lineage known): statuses merge as before (D-174) – the copy's change of a status untouched here comes.
  const later = merge3(base, local, copy).project;
  eq('#554 status, a later save: as before (silent)', [later.work?.marks['s:s1'], (later.mergeConflicts ?? []).some((c) => c.place?.col === 'wmark')], [{ s: 'st-sug-review' }, false]);
  const both = clone(local);
  both.work!.marks['s:s1'] = { s: 'st-sug-done' };
  const lb = merge3(base, both, copy).project;
  eq('#554 status, a later save: changed on both sides = this side\'s, silently (D-174)', [lb.work?.marks['s:s1'], (lb.mergeConflicts ?? []).some((c) => c.place?.col === 'wmark')], [{ s: 'st-sug-done' }, false]);
}
{
  // #554: other silent values (a card's position) still decided against the base – taken from the copy, and the message
  // then never says "nothing was lost".
  const base = newProject([B('s1', 'scene', 'INT. BYT - DEN')]);
  base.rev = { updatedAt: 2000, version: 2 };
  base.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: base.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
  base.beatBoard.canvas = { ...base.beatBoard.canvas, pos: { k1: { x: 10, y: 10 } } };
  const copy = clone(base);
  copy.beatBoard.canvas.pos!.k1 = { x: 300, y: 10 };
  const local = clone(base);
  const r = merge3(base, local, copy, { unsure: true });
  eq('#554 silent: a position the copy has otherwise is taken, counted', [r.project.beatBoard.canvas.pos?.k1, r.report.takenSilent], [{ x: 300, y: 10 }, 1]);
  eq('#554 silent: none taken in a merge with known lineage', merge3(base, local, copy).report.takenSilent, undefined);
}
{
  // #548: formatting and revision marks this side has – never taken for the copy's removal
  const base = newProject([B('a1', 'action', 'Jana čte dopis.'), B('a2', 'action', 'Venku prší.')]);
  base.rev = { updatedAt: 2000, version: 2 };
  base.textMarks = [{ blockId: 'a1', start: 0, end: 4, kind: 'bold' }];
  base.revisions = { ...base.revisions, marks: { a2: { m: [[0, 5, 'r1']] } } };
  const copy = clone(base);
  delete copy.textMarks;
  copy.revisions = { ...copy.revisions, marks: {} };
  copy.blocks[1].text = 'Venku sněží.';
  copy.textMarks = [{ blockId: 'a1', start: 5, end: 8, kind: 'italic' }];
  const local = clone(base);
  const m = merge3(base, local, copy, { unsure: true }).project;
  const fmt = (m.textMarks ?? []).filter((x) => x.blockId === 'a1').map((x) => `${x.kind}:${x.start}-${x.end}`).sort();
  eq('#548 formatting: this side\'s bold stays, the copy\'s italic comes', fmt, ['bold:0-4', 'italic:5-8']);
  eq('#548 revision marks: this side\'s stay on its text (the copy\'s text kept beside it)', [!!m.revisions.marks.a2, m.blocks[1].text.includes('prší'), m.blocks[1].text.includes('sněží')], [true, true, true]);
}

// #554: a save's record of the saves it comes from (a version vector) – whether a version follows another one or went its own way
{
  const p0 = newProject([B('a1', 'action', 'Text.')]);
  const s1 = { rev: nextRev(p0) };
  const s2 = { rev: nextRev(s1) };
  const copy = { rev: nextRev(s1) }; // a copy of the first save, saved on its own
  const copy3 = { rev: nextRev({ rev: nextRev({ rev: nextRev(copy) }) }) }; // … more often and later than s2
  const w = (r: { rev: NonNullable<Project['rev']> }) => (r.rev.id ?? '').split('.')[0];
  eq('#554 nextRev: an id of its own; the writer\'s next save goes on its line, one made from another save starts a new writer', [/^[a-z0-9]{10}\.\d+$/.test(s2.rev.id ?? ''), w(s2) === w(s1), s2.rev.id !== s1.rev.id, w(copy) !== w(s1), s2.rev.anc?.[w(s1)]], [true, true, true, true, 2]);
  eq('#554 follows: a later save of it yes; a copy that went its own way never, however often or late saved', [follows(s1, s2), follows(s1, copy3), follows(s2, copy3), follows(s2, s2)], [true, true, false, false]);
  eq('#554 follows: without the record (an older file) – not known, no', [follows({ rev: { updatedAt: 1, version: 1 } }, s2), follows(s1, { rev: { updatedAt: 9, version: 9 } })], [false, false]);
  // A merge comes from both lines: a later merge against either of them knows it
  const mk = (rev: Project['rev']) => Object.assign(clone(p0), { rev });
  const mr = merge3(mk(s1.rev), mk(s2.rev), mk(copy3.rev)).project.rev;
  eq('#554 merge3: a save of its own coming from both versions', [!!mr?.id && mr.id !== s2.rev.id && mr.id !== copy3.rev.id, follows(s2, { rev: mr }), follows(copy3, { rev: mr }), follows(copy, { rev: mr }), follows({ rev: mr }, s2)], [true, true, true, true, false]);
  // A writer's later save on the other side wins, whichever side has it first in its record
  nextRev(null);
  const r2 = { rev: nextRev(s2) }; // a new writer coming from s2: its record {r2: 1, s: 2}
  const mr2 = merge3(mk(s1.rev), mk(s1.rev), mk(r2.rev)).project.rev;
  eq('#554 merge3: each writer\'s later save kept (the local side has an earlier one first)', [follows(s2, { rev: mr2 }), follows(r2, { rev: mr2 })], [true, true]);
  // Autosave: a window idle while another one saves on and on – its save is still known (one writer, one entry)
  let far: { rev: NonNullable<Project['rev']> } = s2;
  for (let i = 0; i < 2000; i++) far = { rev: nextRev(far) };
  eq('#554 a long line of saves: one entry per writer (its line and the one it came from); the first save still known', [Object.keys(far.rev.anc ?? {}).length, follows(s1, far), follows(s2, far)], [2, true, true]);
  // At most REV_ANC_MAX writers: a writer dropped (more others advanced since) is not known – merged cautiously
  let many: { rev: NonNullable<Project['rev']> } = s2;
  for (let i = 0; i < 230; i++) {
    nextRev(null); // another project saved in between: the next save starts a new writer
    many = { rev: nextRev(many) };
  }
  eq('#554 cut: at most 200 writers, the latest advanced kept; a dropped one not known', [Object.keys(many.rev.anc ?? {}).length, follows(s2, many), follows({ rev: { ...many.rev, id: `${Object.keys(many.rev.anc!)[5]}.1` } }, many)], [200, false, true]);
  // A copy (conflict copy, web „Uložit jako“): a save id of its own coming from the version – and the window's line goes on
  const line = { rev: nextRev(null) };
  const cr = copyRev(mk(line.rev))!;
  const after = { rev: nextRev(line) };
  eq('#554 copyRev: an id of its own coming from the version; never claimed by the window\'s next save, which goes on its line', [!!cr.id && cr.id !== line.rev.id, follows(line, { rev: cr }), follows({ rev: cr }, after), w(after) === w(line)], [true, true, false, true]);
  // Read back: kept when readable, unreadable entries left out
  const back = normalizeProject({ ...p0, rev: { updatedAt: 5, version: 2, id: 'abc123def.4', anc: { abc123def: 4, zzzzzz1: 2, BAD: 3, xxxxxxx: 0, yyyyyyy: 1.5, wwwwwww: '3' } } }).rev;
  eq('#554 read back: the id and readable entries kept', [back?.id, back?.anc], ['abc123def.4', { abc123def: 4, zzzzzz1: 2 }]);
  eq('#554 read back: an unreadable id / a list left out', [normalizeProject({ ...p0, rev: { updatedAt: 5, version: 2, id: 'abc123def' } }).rev?.id, normalizeProject({ ...p0, rev: { updatedAt: 5, version: 2, anc: ['abc123def'] } }).rev?.anc], [undefined, undefined]);
  eq('#554 follows: never by an inherited property', follows({ rev: { updatedAt: 1, version: 1, id: 'constructor.1' } }, s2), false);
  const wide = Object.fromEntries(Array.from({ length: 250 }, (_, i) => [`writer${String(i).padStart(3, '0')}`, 1]));
  eq('#554 read back: at most 200 writers (the first ones)', Object.keys(normalizeProject({ ...p0, rev: { updatedAt: 5, version: 2, anc: wide } }).rev?.anc ?? {}).slice(-1), ['writer199']);
}
{
  // #554 (c): a cautious merge is told – what the other version deleted may be back
  const b0 = newProject([B('a1', 'action', 'Text.')]);
  const l = clone(b0);
  l.blocks.push(B('a2', 'action', 'Tady.'));
  const r = clone(b0);
  eq('#554 report: careful only when merged cautiously', [merge3(b0, l, r, { unsure: true }).report.careful, merge3(b0, l, r).report.careful], [true, undefined]);
  eq('#554 notice: nothing lost, and what the other version deleted may be back', mergeNotice('file', 0, 0, { careful: true }), `Soubor projektu mezitím změnil jiný program nebo zařízení. Obě verze byly sloučeny – nic se neztratilo. ${CAREFUL_SENTENCE}`);
  eq('#554 notice: with conflicts too; never without a cautious merge', [mergeNotice('file', 2, 0, { careful: true, marked: 1 }).endsWith(CAREFUL_SENTENCE), mergeNotice('file', 2, 0, { marked: 1 }).includes(CAREFUL_SENTENCE), mergeNotice('file', 0).includes(CAREFUL_SENTENCE)], [true, false, false]);
  eq('#554 notice: silent values taken – never "nothing was lost", said what', [mergeNotice('file', 0, 0, { careful: true, takenSilent: 2 }), mergeNotice('drive', 1, 0, { careful: true, takenSilent: 1, marked: 0 }).includes('Nic se neztratilo'), mergeNotice('drive', 1, 0, { careful: true, takenSilent: 1, marked: 0 }).endsWith(TAKEN_SENTENCE)], [`Soubor projektu mezitím změnil jiný program nebo zařízení. Obě verze byly sloučeny. ${CAREFUL_SENTENCE} ${TAKEN_SENTENCE}`, false, true]);
  eq('#554 notice: the sentence', CAREFUL_SENTENCE, 'Nedalo se ověřit, že druhá verze navazuje na vaše poslední uložení, proto se do projektu mohlo vrátit i to, co v ní bylo smazané.');
}

{
  // A mark's place is one whole (#790): moved to another paragraph on one side, its old one written into on the other.
  const b0 = clone(base);
  const mark = { id: 'n790', blockId: 'a1', start: 5, end: 9, quote: 'sedí', tag: 't', text: 'Pozn.', author: 'Eva', created: '', draft: '', resolved: false, replies: [] };
  b0.notes = [mark];
  const l = clone(b0);
  l.notes[0] = { ...mark, start: 12, end: 16 };
  const r = clone(b0);
  r.notes[0] = { ...mark, blockId: 'c1', start: 0, end: 4 };
  for (const m of [merge3(b0, l, r), merge3(b0, r, l)]) {
    const n = m.project.notes[0];
    eq('#790 a note moved on one side: its place whole, no conflict', [n.blockId, n.start, n.end, n.quote, m.project.mergeConflicts?.length ?? 0], ['c1', 0, 4, 'sedí', 0]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
