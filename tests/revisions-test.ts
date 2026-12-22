// Revisions (#345, D-169): „Označit jako revidované“ / „Zrušit označení revize“ on spans, and the steps of
// Zpět / Znovu for every change of the revisions and locked pages (only what a step changed, skipped when
// changed meanwhile – D-140).
import { applyEdit, applyRevStep, markRange, markSpansIn, revStep, startRevision, unmarkRange } from '../src/revisions';
import { normalizeProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// Marking by hand.
eq('mark a span', markRange(undefined, 2, 5, 'r1'), { m: [[2, 5, 'r1']] });
eq('mark over an older revision: the newer wins there', markRange({ m: [[0, 10, 'r1']] }, 3, 6, 'r2'), { m: [[0, 3, 'r1'], [3, 6, 'r2'], [6, 10, 'r1']] });
eq('mark next to the same revision: joined', markRange({ m: [[0, 3, 'r1']] }, 3, 6, 'r1'), { m: [[0, 6, 'r1']] });
eq('mark an empty element: its line flagged', markRange(undefined, 0, 0, 'r1'), { m: [], l: 'r1' });
eq('a line flag stays when text is marked', markRange({ m: [], l: 'r1' }, 0, 2, 'r2'), { m: [[0, 2, 'r2']], l: 'r1' });
eq('unmark a part', unmarkRange({ m: [[0, 10, 'r1']] }, 2, 4, false), { m: [[0, 2, 'r1'], [4, 10, 'r1']] });
eq('unmark all of it: nothing left', unmarkRange({ m: [[0, 10, 'r1']] }, 0, 10, false), undefined);
eq('unmark the whole element: the line flag too', unmarkRange({ m: [[0, 4, 'r1']], l: 'r2' }, 0, 10, true), undefined);
eq('unmark a part keeps the line flag', unmarkRange({ m: [[0, 4, 'r1']], l: 'r2' }, 0, 2, false), { m: [[2, 4, 'r1']], l: 'r2' });
eq('unmark nothing', unmarkRange(undefined, 0, 3, true), undefined);
eq('marks move with later typing', applyEdit(markRange(undefined, 4, 8, 'r1'), 'Ahoj světe', 'Nové Ahoj světe', null), { m: [[9, 13, 'r1']] });

// Steps of Zpět / Znovu.
const project = (): Project =>
  normalizeProject({
    format: 'aidraft',
    version: 1,
    blocks: [
      { id: 'a', type: 'action', text: 'Ahoj světe.' },
      { id: 'b', type: 'action', text: 'Druhý řádek.' },
    ],
  });
{
  const p = project();
  const s = revStep(p, ['a'], () => {
    startRevision(p);
    p.revisions.marks.a = markRange(undefined, 0, 4, p.revisions.current!)!;
  })!;
  eq('a step: started a revision and marked', [p.revisions.list.length, p.revisions.marks.a?.m.length], [1, 1]);
  eq('undo: both gone', [applyRevStep(p, s, 'undo'), p.revisions.list.length, p.revisions.marks.a], ['applied', 0, undefined]);
  eq('redo: back', [applyRevStep(p, s, 'redo'), p.revisions.list[0]?.name, p.revisions.marks.a?.m[0][0]], ['applied', 'Modrá', 0]);
  // A collaborator changed the same element's marks meanwhile: skipped, nothing changed.
  p.revisions.marks.a = { m: [[0, 11, p.revisions.current!]] };
  eq('changed meanwhile: skipped', [applyRevStep(p, s, 'undo'), p.revisions.list.length], ['skipped', 1]);
  eq('nothing changed: no step', revStep(p, ['b'], () => undefined), null);
}
{
  // Another element's marks or the script don't block an undo (the revision was open before the step).
  const p = project();
  startRevision(p);
  const s = revStep(p, ['a'], () => {
    p.revisions.marks.a = markRange(undefined, 0, 4, p.revisions.current!)!;
  })!;
  p.revisions.marks.b = { m: [[0, 3, p.revisions.current!]] };
  p.blocks[1].text = 'Jiný text.';
  eq('other marks changed: undo still applies', [applyRevStep(p, s, 'undo'), p.revisions.marks.b?.m.length], ['applied', 1]);
}
{
  // Locked pages: lock / unlock as steps.
  const p = project();
  const lock = revStep(p, [], () => (p.pageLock = { pages: [{ b: 'a', o: 0, p: 1 }] }))!;
  eq('undo the lock', [applyRevStep(p, lock, 'undo'), 'pageLock' in p], ['applied', false]);
  eq('redo the lock', [applyRevStep(p, lock, 'redo'), p.pageLock?.pages.length], ['applied', 1]);
  const unlock = revStep(p, [], () => delete p.pageLock)!;
  eq('undo the unlock', [applyRevStep(p, unlock, 'undo'), p.pageLock?.pages[0].b], ['applied', 'a']);
  // Revision mode toggled meanwhile: a lock step still applies (only its own part is compared).
  p.revisions.active = true;
  eq('another part changed: still applies', applyRevStep(p, unlock, 'redo'), 'applied');
}

{
  // „Vymazat revize“ (the dialog's steps take every element's marks): undo brings the marks back too.
  const p = project();
  startRevision(p);
  p.revisions.marks.a = { m: [[0, 4, p.revisions.current!]] };
  p.revisions.marks.b = { m: [[0, 3, p.revisions.current!]] };
  const clear = revStep(p, 'all', () => (p.revisions = { active: false, current: null, list: [], marks: {} }))!;
  eq('cleared', [p.revisions.list.length, Object.keys(p.revisions.marks).length], [0, 0]);
  eq('undo the clearing: the revisions and their marks', [applyRevStep(p, clear, 'undo'), p.revisions.list.length, Object.keys(p.revisions.marks).sort()], ['applied', 1, ['a', 'b']]);
  eq('redo: cleared again', [applyRevStep(p, clear, 'redo'), Object.keys(p.revisions.marks).length], ['applied', 0]);
  // A step marking a new element with 'all': undo removes the new marks.
  const mark = revStep(p, 'all', () => {
    startRevision(p);
    p.revisions.marks.b = { m: [[0, 2, p.revisions.current!]] };
  })!;
  eq('undo a new element’s marks (all)', [applyRevStep(p, mark, 'undo'), p.revisions.marks.b], ['applied', undefined]);
}
{
  // Typing moved an anchor inside its element after the lock: undoing the lock still applies.
  const p = project();
  const lock = revStep(p, [], () => (p.pageLock = { pages: [{ b: 'a', o: 0, p: 1 }, { b: 'b', o: 5, p: 2 }] }))!;
  p.pageLock!.pages[1].o = 9;
  eq('an anchor moved by typing: the lock still undoes', [applyRevStep(p, lock, 'undo'), 'pageLock' in p], ['applied', false]);
  // Pages locked anew meanwhile (another page): skipped.
  const lock2 = revStep(p, [], () => (p.pageLock = { pages: [{ b: 'a', o: 0, p: 1 }] }))!;
  p.pageLock = { pages: [{ b: 'b', o: 0, p: 1 }] };
  eq('locked anew meanwhile: skipped', applyRevStep(p, lock2, 'undo'), 'skipped');
}

{
  // A collaborator writes in a revision someone started meanwhile: undoing the start would drop their marks – skipped.
  const p = project();
  const s = revStep(p, ['a'], () => {
    startRevision(p);
  })!;
  p.revisions.marks.b = { m: [[0, 3, p.revisions.current!]] };
  eq('undo a start used by other text: skipped', [applyRevStep(p, s, 'undo'), p.revisions.list.length, p.revisions.marks.b?.m.length], ['skipped', 1, 1]);
  delete p.revisions.marks.b;
  eq('… unused: applies', applyRevStep(p, s, 'undo'), 'applied');
  // Revision mode toggled by someone else: a step changing the same settings is skipped (the meta check).
  const t = revStep(p, [], () => (p.revisions.active = true))!;
  p.revisions.list.push({ id: 'x', colorIndex: 1, name: 'Modrá', date: '', locked: false });
  eq('the revisions’ settings changed meanwhile: skipped', applyRevStep(p, t, 'undo'), 'skipped');
}

{
  // Marking spans: a revision started when none is open; a working note never marked; unmarking the whole element.
  const p = project();
  p.blocks.push({ id: 'n', type: 'note', text: 'Poznámka.' });
  const len = (id: string) => p.blocks.find((b) => b.id === id)?.text.length;
  eq('only a note: nothing, no revision started', [markSpansIn(p, [{ blockId: 'n', start: 0, end: 9 }], true, len), p.revisions.list.length], [false, 0]);
  eq('text and a note: the text marked, a revision started', [markSpansIn(p, [{ blockId: 'a', start: 0, end: 4 }, { blockId: 'n', start: 0, end: 9 }], true, len), p.revisions.list.length, p.revisions.marks.a?.m, p.revisions.marks.n], [true, 1, [[0, 4, p.revisions.current]], undefined]);
  p.revisions.marks.a = { m: [[0, 4, p.revisions.current!]], l: p.revisions.current! };
  eq('unmark a part: the line flag stays', [markSpansIn(p, [{ blockId: 'a', start: 0, end: 2 }], false, len), p.revisions.marks.a?.l], [true, p.revisions.current]);
  eq('unmark the whole element: all gone', [markSpansIn(p, [{ blockId: 'a', start: 0, end: 11 }], false, len), p.revisions.marks.a], [true, undefined]);
  eq('nothing to unmark: no change', markSpansIn(p, [{ blockId: 'b', start: 0, end: 3 }], false, len), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
