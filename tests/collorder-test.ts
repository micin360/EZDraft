// Stable order of the Bible, shots, budget, acts, lanes, heading rules, shooting days and breakdown categories
// in the shared document (#287, D-192 – as research's, D-149): a deletion or a move by one collaborator never
// rewrites the other items, so a concurrent edit of another item is never lost; old documents (o = 0, 1, 2 …)
// are read as they are and nothing is rewritten; files and file merges keep o = 0, 1, 2 ….
import * as Y from 'yjs';
import { LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

/** A collection with o = index: how to make an item, where its list is and which text field an edit changes. */
interface Col {
  col: string;
  make: (id: string) => Record<string, unknown>;
  list: (p: Project) => { id: string }[];
  set: (p: Project, list: { id: string }[]) => void;
  field: string;
}
const COLS: Col[] = [
  {
    col: 'bible',
    make: (id) => ({ id, kind: 'character', name: id.toUpperCase(), description: '', category: '', aliases: [], images: [], updatedAt: 1 }),
    list: (p) => p.bible.entities,
    set: (p, l) => (p.bible.entities = l as Project['bible']['entities']),
    field: 'description',
  },
  {
    col: 'shots',
    make: (id) => ({ id, sceneId: 's1', name: id, size: '', angle: '', move: '', description: '' }),
    list: (p) => p.shots ?? [],
    set: (p, l) => (p.shots = l as NonNullable<Project['shots']>),
    field: 'description',
  },
  {
    col: 'budget',
    make: (id) => ({ id, category: 'crew', description: id, unit: 'flat', quantity: 1, rate: 0, note: '' }),
    list: (p) => p.budget.items,
    set: (p, l) => (p.budget.items = l as Project['budget']['items']),
    field: 'note',
  },
  {
    col: 'acts',
    make: (id) => ({ id, name: id, color: '#336699', length: 10 }),
    list: (p) => p.beatBoard.acts,
    set: (p, l) => (p.beatBoard.acts = l as Project['beatBoard']['acts']),
    field: 'name',
  },
  {
    col: 'lanes',
    make: (id) => ({ id, name: id, color: '#336699' }),
    list: (p) => p.beatBoard.lanes,
    set: (p, l) => (p.beatBoard.lanes = l as Project['beatBoard']['lanes']),
    field: 'name',
  },
  {
    col: 'hrule',
    make: (id) => ({ id, field: 'any', text: id, color: '#336699' }),
    list: (p) => p.scriptColors?.rules ?? [],
    set: (p, l) => (p.scriptColors = { rules: l as NonNullable<Project['scriptColors']>['rules'], chars: p.scriptColors?.chars ?? {} }),
    field: 'text',
  },
  {
    col: 'sdays',
    make: (id) => ({ id, date: '', title: id, callTime: '', notes: '', items: [] }),
    list: (p) => p.schedule.days,
    set: (p, l) => (p.schedule.days = l as Project['schedule']['days']),
    field: 'notes',
  },
  {
    col: 'bcat',
    make: (id) => ({ id, name: id }),
    list: (p) => p.bible.cats ?? [],
    set: (p, l) => (p.bible.cats = l as NonNullable<Project['bible']['cats']>),
    field: 'name',
  },
];

const IDS = ['ka', 'kb', 'kc', 'kd', 'ke'];
function project(c?: Col): Project {
  const p = newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Ráno.')]);
  if (c) c.set(p, IDS.map(c.make) as { id: string }[]);
  return p;
}
/** The test's items (`k…`) in their order with the edited field (other items – defaults of a project – left out). */
const view = (c: Col, p: Project) =>
  c
    .list(p)
    .filter((x) => x.id.startsWith('k'))
    .map((x) => `${x.id}:${String((x as unknown as Record<string, unknown>)[c.field])}`);
const edit = (c: Col, p: Project, id: string, v: string) => {
  const x = c.list(p).find((y) => y.id === id) as unknown as Record<string, unknown>;
  x[c.field] = v;
};
const reorder = (c: Col, p: Project, ids: string[]) => {
  const all = c.list(p);
  const others = all.filter((x) => !x.id.startsWith('k'));
  c.set(p, [...others, ...ids.map((id) => all.find((x) => x.id === id)!)]);
};
const exchange = (x: SyncEngine, y: SyncEngine) => {
  Y.applyUpdate(y.doc, Y.encodeStateAsUpdate(x.doc), REMOTE_ORIGIN);
  Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(y.doc), REMOTE_ORIGIN);
};
/** Keys written to a collection's map by local pushes from now on. */
const watch = (e: SyncEngine, col: string) => {
  const keys: string[] = [];
  e.doc.getMap(col).observe((ev) => ev.transaction.origin === LOCAL_ORIGIN && keys.push(...ev.keysChanged));
  return keys;
};

for (const c of COLS) {
  const start = project(c);
  const base = (x: Project) => view(c, x).map((s) => s.slice(0, s.indexOf(':') + 1));
  // ---- two collaborators at once, both orders (Yjs picks the winner of one key by client id)
  for (const first of ['a', 'b']) {
    const a = new SyncEngine('inline');
    const b = new SyncEngine('inline');
    a.doc.clientID = first === 'a' ? 2 : 1;
    b.doc.clientID = first === 'a' ? 1 : 2;
    a.seed(start);
    exchange(a, b);
    const pa = a.read(start);
    const pb = b.read(project());
    eq(`${c.col} (${first}): both read the same list`, view(c, pb), view(c, pa));
    const v0 = Object.fromEntries(view(c, pa).map((s) => s.split(':') as [string, string]));
    // Offline at the same time: A deletes kb and moves ke before kd; B edits kc and kd.
    const wroteA = watch(a, c.col);
    reorder(c, pa, ['ka', 'kc', 'ke', 'kd']);
    edit(c, pb, 'kc', 'C – kolegyně');
    edit(c, pb, 'kd', 'D – kolegyně');
    a.pushData(pa);
    b.pushData(pb);
    exchange(a, b);
    const ra = a.read(start);
    const rb = b.read(project());
    eq(`${c.col} (${first}): both edits kept, the deletion and the move too`, view(c, ra), [`ka:${v0.ka}`, 'kc:C – kolegyně', `ke:${v0.ke}`, 'kd:D – kolegyně']);
    eq(`${c.col} (${first}): both sides the same`, view(c, rb), view(c, ra));
    eq(`${c.col} (${first}): A's push wrote only the deleted and the moved item`, [...new Set(wroteA)].sort(), ['kb', 'ke']);
    eq(`${c.col} (${first}): nothing more to send on either side`, [a.differsFromRead(ra), b.differsFromRead(rb)], [false, false]);
    // After reading (the moved item's place is between two others): the next edit writes only its item.
    const wroteB = watch(b, c.col);
    edit(c, rb, 'ka', 'A – znovu');
    b.pushData(rb);
    eq(`${c.col} (${first}): the next edit after reading writes only its item`, [...new Set(wroteB)], ['ka']);
    exchange(a, b);
    // An item put right after the moved one lands there on both sides (the document's places, not a count).
    const rb2 = b.read(project());
    const list = c.list(rb2);
    const at = list.findIndex((x) => x.id === 'ke');
    const nl = [...list];
    nl.splice(at + 1, 0, c.make('k0') as { id: string });
    c.set(rb2, nl);
    b.pushData(rb2);
    exchange(a, b);
    eq(`${c.col} (${first}): put after the moved item, on both sides`, [base(a.read(start)), base(b.read(project()))], [['ka:', 'kc:', 'ke:', 'k0:', 'kd:'], ['ka:', 'kc:', 'ke:', 'k0:', 'kd:']]);
  }

  // ---- an old document (o = 0, 1, 2 … as every app so far wrote it): read as it is, nothing rewritten;
  // a deletion writes only the deleted item
  {
    const a = new SyncEngine('inline');
    a.seed(start);
    const got = a.read(start);
    const wrote = watch(a, c.col);
    a.pushData(got);
    eq(`${c.col}: an old document – read, nothing written`, [base(got), wrote], [IDS.map((id) => `${id}:`), []]);
    reorder(c, got, ['ka', 'kc', 'kd', 'ke']);
    a.pushData(got);
    eq(`${c.col}: an old document – a deletion writes only the deleted item`, [...new Set(wrote)], ['kb']);
  }

  // ---- files: o = 0, 1, 2 … (never a place of the shared document); a file merge keeps both sides
  {
    const e = projectEntries(start);
    eq(`${c.col}: a file's entries number 0, 1, 2 …`, IDS.map((id) => (JSON.parse(e.get(`${c.col}/${id}`)!) as { o: number }).o), [0, 1, 2, 3, 4]);
    const local = clone(start);
    reorder(c, local, ['ka', 'kc', 'kd', 'ke']);
    const remote = clone(start);
    edit(c, remote, 'kd', 'D – druhé zařízení');
    const m = merge3(start, local, remote);
    eq(`${c.col}: file merge – a deletion on one side, an edit on the other: both kept, no conflict`, [base(m.project), view(c, m.project).find((s) => s.startsWith('kd:')), (m.project.mergeConflicts ?? []).length], [['ka:', 'kc:', 'kd:', 'ke:'], 'kd:D – druhé zařízení', 0]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
