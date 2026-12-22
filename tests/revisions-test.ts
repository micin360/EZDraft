// Revisions (#345, D-169): „Označit jako revidované“ / „Zrušit označení revize“ on spans, and the steps of
// Zpět / Znovu for every change of the revisions and locked pages (only what a step changed, skipped when
// changed meanwhile – D-140).
import { applyEdit, applyRevStep, markRange, revStep, startRevision, unmarkRange } from '../src/revisions';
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
  // Another element's marks or the script don't block an undo.
  const p = project();
  const s = revStep(p, ['a'], () => {
    startRevision(p);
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
