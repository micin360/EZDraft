// The marks of revisions of what is in the stash (#835) stay on their letters when a merge changes the text there: a
// colleague writing at the same time (the shared document, both orders) and two versions of a file.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { resolveConflict } from '../src/conflicts';
import { merge3 } from '../src/local/merge';
import { marksOf, omitScene, plainBlocks, removeItem, itemRevBlocks, setItemBlocks, stashRevKey, takeSelection, withMarks, type ScriptResult } from '../src/stash';
import { groupMarks, type Span } from '../src/textmarks';
import { newProject, normalizeProject, stashPartial, type Block, type BlockRevision, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
/** The letters of each colour. */
const words = (text: string, br: BlockRevision | undefined) => (br?.m ?? []).map(([s, e, r]) => `${r}:${text.slice(s, e)}`).concat(br?.l ? [`*${br.l}`] : []);
const inStash = (p: Project) => (p.stash?.paras ?? []).map((x) => [x.text, ...words(x.text, p.revisions.marks[stashRevKey(x.id)])]);
const heads = (p: Project) => (p.stash?.items ?? []).map((x) => [x.heading, ...words(x.heading ?? '', p.revisions.marks[stashRevKey(x.id)])]);

const start = (): Project => {
  const p = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a', 'action', 'Petr vaří.'), B('b', 'action', 'Venku prší a hřmí.'), B('z', 'action', 'Konec.')]);
  p.revisions = { active: true, current: 'r3', list: ['r1', 'r2', 'r3'].map((id, i) => ({ id, name: id, date: '', colorIndex: i + 1, locked: i < 2 })), marks: { b: { m: [[6, 10, 'r2']], l: 'r1' }, s1: { m: [[5, 8, 'r1']] } } };
  return normalizeProject(p);
};
const put = (p: Project, r: ScriptResult) => {
  if ('error' in r) throw new Error(r.error);
  p.blocks = plainBlocks(r.script);
  p.textMarks = marksOf(r.script);
  for (const id of r.revs?.away?.keys() ?? []) delete p.revisions.marks[id];
};
const script = (p: Project) => withMarks(p.blocks, groupMarks(p.textMarks), p.revisions.marks);
const stash = (p: Project) => put(p, takeSelection(p, script(p), { id: 'b', offset: 0 }, { id: 'b', offset: 18 }, '', 1, () => 'i1'));
/** The item's paragraph written into, its colours on their letters. */
const write = (p: Project, text: string, m: BlockRevision['m']) => setItemBlocks(p, 'i1', itemRevBlocks(p, 'i1').map((x) => (x.id === 'b' ? { ...x, text, rev: { m, l: 'r1' } } : x)));

class Person {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  constructor(client: number) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  read() {
    this.p = clone(this.e.read(this.p));
  }
  push() {
    const marks: Map<string, readonly Span[]> = groupMarks(this.p.textMarks);
    this.e.pushBlocks(this.p.blocks, marks, () => this.p.alts);
    this.e.pushData(this.p);
  }
}
const give = (from: Person, to: Person) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const settle = (all: Person[]) => {
  for (let i = 0; i < 6; i++) {
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    for (const x of all) x.read();
  }
};
const people = (clients: number[], stashed: boolean): Person[] => {
  const all = clients.map((c) => new Person(c));
  const p = start();
  if (stashed) stash(p);
  all[0].e.seed(p);
  all[0].e.pushData(p);
  for (const x of all.slice(1)) give(all[0], x);
  for (const x of all) x.read();
  return all;
};
const coloured = (p: Project) => inStash(p).map(([, ...x]) => x.filter((y) => String(y).startsWith('r2')));

for (const [one, two] of [[1, 2], [2, 1]]) {
  const m = ` (${one} × ${two})`;
  // Both change the marks with the text; all at once, or one merges first and the other hears of both the edit and the merge.
  for (const way of ['at once', 'one merges first', 'the other merges first', 'the text first, the marks after']) {
    const [a, b] = people([one, two], true);
    write(a.p, 'Venku prší a hřmí. Celou noc.', [[6, 10, 'r2'], [18, 29, 'r3']]);
    a.push();
    if (way === 'the text first, the marks after') {
      b.p.stash!.paras[0].text = 'Dnes venku prší a hřmí.';
      b.push();
      b.p.revisions.marks[stashRevKey('b')] = { m: [[0, 6, 'r3'], [11, 15, 'r2']], l: 'r1' };
    } else write(b.p, 'Dnes venku prší a hřmí.', [[0, 6, 'r3'], [11, 15, 'r2']]);
    b.push();
    if (way === 'one merges first') (give(b, a), a.read());
    if (way === 'the other merges first') (give(a, b), b.read());
    settle([a, b]);
    eq(`both write in it in the revision mode, ${way}${m}`, [inStash(a.p)[0]?.[0], coloured(a.p), inStash(b.p)], ['Dnes venku prší a hřmí. Celou noc.', [['r2:prší']], inStash(a.p)]);
  }
  {
    // One changes the places of the marks, the other only the flag of the line: the merge has both.
    const [a, b] = people([one, two], true);
    write(a.p, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
    setItemBlocks(b.p, 'i1', itemRevBlocks(b.p, 'i1').map((x) => ({ ...x, text: 'Venku prší a hřmí celou noc.', rev: { m: [[6, 10, 'r2']], l: 'r2' } })));
    a.push();
    b.push();
    settle([a, b]);
    eq(`both write in it, one flags the line${m}`, [inStash(a.p)[0]?.[0], coloured(a.p), inStash(b.p)], ['Dnes venku prší a hřmí celou noc.', [['r2:prší']], inStash(a.p)]);
  }
  {
    // None in the stash, others under its own id (of the same paragraph once in the script): still none after a merge.
    const [a, b] = people([one, two], true);
    a.p.revisions.marks[stashRevKey('b')] = { m: [] };
    a.p.revisions.marks.b = { m: [[0, 5, 'r1']] };
    a.push();
    settle([a, b]);
    a.p.stash!.paras[0].text = 'Dnes venku prší a hřmí.';
    b.p.stash!.paras[0].text = 'Venku prší a hřmí celou noc.';
    a.push();
    b.push();
    settle([a, b]);
    eq(`none in the stash stays none${m}`, [a, b].map((x) => itemRevBlocks(x.p, 'i1').map((y) => [y.text, y.rev ?? null])), [[['Dnes venku prší a hřmí celou noc.', null]], [['Dnes venku prší a hřmí celou noc.', null]]]);
  }
  {
    // Deleted by one, the text alone written over by the other: the marks come back to their word.
    const [a, b] = people([one, two], true);
    b.p.stash!.paras[0].text = 'Dnes venku prší a hřmí.';
    b.push();
    removeItem(a.p, 'i1');
    a.push();
    settle([a, b]);
    eq(`deleted by one, only the text written by the other${m}`, [inStash(a.p), inStash(b.p)], [[['Dnes venku prší a hřmí.', 'r2:prší', '*r1']], inStash(a.p)]);
  }
  // The item deleted by one, written into by the other: it stays, with its colours.
  for (const unread of [true, false]) {
    const [a, b] = people([one, two], true);
    write(b.p, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
    b.push();
    if (unread) give(b, a);
    removeItem(a.p, 'i1');
    a.push();
    settle([a, b]);
    eq(`deleted by one, written into by the other${unread ? ', not read yet' : ''}${m}`, [inStash(a.p), inStash(b.p)], [[['Dnes venku prší a hřmí.', 'r2:prší', '*r1']], inStash(a.p)]);
  }
  {
    // … only at its end: its marks are as they were.
    const [a, b] = people([one, two], true);
    write(b.p, 'Venku prší a hřmí celou noc.', [[6, 10, 'r2']]);
    b.push();
    removeItem(a.p, 'i1');
    a.push();
    settle([a, b]);
    eq(`deleted by one, its end written by the other${m}`, [inStash(a.p), inStash(b.p)], [[['Venku prší a hřmí celou noc.', 'r2:prší', '*r1']], inStash(a.p)]);
  }
  {
    const [a, b] = people([one, two], false);
    stash(a.p);
    a.push();
    b.p.blocks.find((x) => x.id === 'b')!.text = 'Dnes venku prší a hřmí.';
    b.p.revisions.marks.b = { m: [[11, 15, 'r2']], l: 'r1' };
    b.push();
    settle([a, b]);
    eq(`put into the stash while a colleague writes in it: the colour stays on its word${m}`, [inStash(a.p)[0]?.[0], coloured(a.p), inStash(b.p)], ['Dnes venku prší a hřmí.', [['r2:prší']], inStash(a.p)]);
  }
  {
    const [a, b] = people([one, two], true);
    write(a.p, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
    write(b.p, 'Venku prší a hřmí celou noc.', [[6, 10, 'r2']]);
    a.push();
    b.push();
    settle([a, b]);
    eq(`both write in it in the stash${m}`, [inStash(a.p)[0]?.[0], coloured(a.p), inStash(b.p)], ['Dnes venku prší a hřmí celou noc.', [['r2:prší']], inStash(a.p)]);
  }
  for (const marked of [true, false]) {
    // The colleague's edit is in the document, not read here yet.
    const [a, b] = people([one, two], true);
    write(b.p, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
    b.push();
    give(b, a);
    write(a.p, 'Venku prší a hřmí celou noc.', [[6, 10, marked ? 'r1' : 'r2']]);
    a.push();
    settle([a, b]);
    eq(`written over an edit not read yet${marked ? ', marked too' : ''}${m}`, [inStash(a.p)[0]?.[0], inStash(a.p)[0]?.slice(1), inStash(b.p)], ['Dnes venku prší a hřmí celou noc.', [marked ? 'r1:prší' : 'r2:prší', '*r1'], inStash(a.p)]);
  }
}

// An older file joined to the project: its stash is unknown, the marks of what is in the shared one stay.
{
  const [a, b] = people([1, 2], true);
  stashPartial.add(b.p);
  b.p.stash = { items: [], paras: [] };
  delete b.p.revisions.marks[stashRevKey('b')];
  b.push();
  settle([a, b]);
  eq('an unknown stash takes no marks away', inStash(a.p), [['Venku prší a hřmí.', 'r2:prší', '*r1']]);
}

// ---- two versions of a file
{
  const base = start();
  stash(base);
  const l = clone(base);
  const r = clone(base);
  write(l, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
  write(r, 'Venku prší a hřmí celou noc.', [[6, 10, 'r2']]);
  for (const [name, x, y] of [['', l, r], [', the other way round', r, l]] as const) eq(`a file merge: both wrote in the stash${name}`, inStash(merge3(base, x, y).project), [['Dnes venku prší a hřmí celou noc.', 'r2:prší', '*r1']]);
  // Marked by the other side only.
  const mark = clone(base);
  mark.revisions.marks[stashRevKey('b')] = { m: [[0, 5, 'r1']] };
  for (const [name, x, y] of [['', l, mark], [', the other way round', mark, l]] as const) {
    eq(`a file merge: marked in one, written in the other${name}`, inStash(merge3(base, x, y).project)[0][0], 'Dnes venku prší a hřmí.');
  }
}
{
  // The coloured word deleted in one, the other writes before it: nothing else is coloured.
  const base = start();
  stash(base);
  const l = clone(base);
  const r = clone(base);
  write(l, 'Venku a hřmí.', []);
  write(r, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
  for (const [name, x, y] of [['', l, r], [', the other way round', r, l]] as const) {
    const [got] = inStash(merge3(base, x, y).project);
    eq(`a file merge: the coloured word deleted in one${name}`, got.filter((w) => String(w).startsWith('r') && w !== 'r2:prší'), []);
  }
}
{
  // None in the stash, others under its own id: a file merge and a conflict decided leave it so. An older file has only those.
  const base = start();
  stash(base);
  for (const old of [false, true]) {
    const b0 = clone(base);
    b0.revisions.marks = { ...(old ? {} : { [stashRevKey('b')]: { m: [] } }), b: { m: [[6, 10, 'r2']] } };
    const l = clone(b0);
    const r = clone(b0);
    l.stash!.paras[0].text = 'Dnes venku prší a hřmí.';
    r.stash!.paras[0].text = 'Předevčírem venku prší a hřmí.';
    if (old) [l.revisions.marks.b, r.revisions.marks.b] = [{ m: [[11, 15, 'r2']] }, { m: [[18, 22, 'r2']] }];
    const { project } = merge3(b0, l, r);
    for (const c of project.mergeConflicts ?? []) resolveConflict(project, c.id, 'other');
    eq(old ? 'an older file, merged, the conflict decided: the colour is on its word' : 'none in the stash, merged, the conflict decided: still none', itemRevBlocks(normalizeProject(clone(project)), 'i1').map((x) => [x.text, ...words(x.text, x.rev)]), [['Předevčírem venku prší a hřmí.', ...(old ? ['r2:prší'] : [])]]);
  }
}
{
  // The base is not the other version's ancestor: its marks go with its text.
  const base = start();
  delete base.revisions.marks.b;
  stash(base);
  const l = clone(base);
  l.stash!.paras[0].text = 'Venku prší a moc hřmí.';
  const r = clone(base);
  r.revisions.marks[stashRevKey('b')] = { m: [[13, 17, 'r1']] };
  const [got] = inStash(merge3(base, l, r, { unsure: true }).project);
  eq('a file merge without a sure base: the marks of the other version on their word', got, ['Venku prší a moc hřmí.', 'r1:hřmí']);
}
{
  // A conflict decided: the other version put in the stash.
  const base = start();
  stash(base);
  const l = clone(base);
  const r = clone(base);
  write(l, 'Dnes venku prší a hřmí.', [[11, 15, 'r2']]);
  write(r, 'Předevčírem venku prší a hřmí.', [[18, 22, 'r2']]);
  const { project } = merge3(base, l, r);
  const open = (project.mergeConflicts ?? []).filter((c) => c.state === 'open');
  eq('a conflict of a text in the stash', open.map((c) => c.place?.col), ['sblk']);
  for (const c of open) resolveConflict(project, c.id, 'other');
  eq('… the other version used: the colour is on its word', inStash(project), [['Předevčírem venku prší a hřmí.', 'r2:prší', '*r1']]);
}
{
  // The heading of a scene left out.
  const base = start();
  put(base, omitScene(base, script(base), 's1', 1, () => 'i1'));
  const l = clone(base);
  const r = clone(base);
  l.stash!.items[0].heading = 'INT. VELKÝ BYT - DEN';
  l.revisions.marks[stashRevKey('i1')] = { m: [[11, 14, 'r1']] };
  r.stash!.items[0].heading = 'INT. BYT - DEN A NOC';
  const got = [merge3(base, l, r).project, merge3(base, r, l).project].map(heads);
  eq('a file merge: the heading of a scene left out', got.map(([x]) => x.slice(1)), [['r1:BYT'], ['r1:BYT']]);
}
{
  // Put into the stash in one, the paragraph written into in the script of the other; none of the marks is off its word.
  const base = start();
  const l = clone(base);
  stash(l);
  const r = clone(base);
  r.blocks.find((x) => x.id === 'b')!.text = 'Dnes venku prší a hřmí.';
  r.revisions.marks.b = { m: [[11, 15, 'r2']], l: 'r1' };
  for (const [name, x, y] of [['', l, r], [', the other way round', r, l]] as const) {
    const { project } = merge3(base, x, y);
    eq(`a file merge: put into the stash × written into${name}`, inStash(project).flatMap(([, ...w]) => w), ['r2:prší', '*r1']);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
