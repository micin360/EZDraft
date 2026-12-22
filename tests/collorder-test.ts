// Stable order of the Bible, shots, budget, acts, lanes, heading rules, shooting days and breakdown categories
// in the shared document (#287, D-192 – as research's, D-149): places apart from the records (`pord`), so a
// deletion or a move by one collaborator never rewrites a record – a concurrent edit of any item (also of the
// moved one) is never lost; old documents (o = 0, 1, 2 … in the record) are read as they are and nothing is
// rewritten; files and file merges keep o = 0, 1, 2 …; a write raises the format number (older apps read-only).
import * as Y from 'yjs';
import { LOCAL_ORIGIN, REMOTE_ORIGIN, SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL } from '../src/caps';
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

/** Two collaborators on one document seeded from `start` (a document as every app so far wrote it). */
const pair = (start: Project, first: string) => {
  const a = new SyncEngine('inline');
  const b = new SyncEngine('inline');
  a.doc.clientID = first === 'a' ? 2 : 1;
  b.doc.clientID = first === 'a' ? 1 : 2;
  a.seed(start);
  exchange(a, b);
  return { a, b, pa: a.read(start), pb: b.read(project()) };
};
const both = (c: Col, a: SyncEngine, b: SyncEngine, start: Project) => [view(c, a.read(start)), view(c, b.read(project()))];

for (const c of COLS) {
  const start = project(c);
  const base = (x: Project) => view(c, x).map((s) => s.slice(0, s.indexOf(':') + 1));
  const v0 = Object.fromEntries(view(c, start).map((s) => s.split(':') as [string, string]));
  const P = (id: string) => `${c.col}:${id}`;
  for (const first of ['a', 'b']) {
    const t = `${c.col} (${first})`;
    // ---- A deletes kb and moves ke before kd; B edits kc and kd at the same time
    {
      const { a, b, pa, pb } = pair(start, first);
      eq(`${t}: both read the same list`, view(c, pb), view(c, pa));
      const recA = watch(a, c.col);
      const placeA = watch(a, 'pord');
      reorder(c, pa, ['ka', 'kc', 'ke', 'kd']);
      edit(c, pb, 'kc', 'C – kolegyně');
      edit(c, pb, 'kd', 'D – kolegyně');
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const ra = a.read(start);
      const rb = b.read(project());
      eq(`${t}: both edits kept, the deletion and the move too`, view(c, ra), [`ka:${v0.ka}`, 'kc:C – kolegyně', `ke:${v0.ke}`, 'kd:D – kolegyně']);
      eq(`${t}: both sides the same`, view(c, rb), view(c, ra));
      eq(`${t}: A's push – of the records only the deletion, of the places only the moved item's`, [[...new Set(recA)], [...new Set(placeA)]], [['kb'], [P('ke')]]);
      eq(`${t}: nothing more to send on either side`, [a.differsFromRead(ra), b.differsFromRead(rb)], [false, false]);
      // After reading (the moved item's place is between two others): the next edit writes only its record.
      const recB = watch(b, c.col);
      const placeB = watch(b, 'pord');
      edit(c, rb, 'ka', 'A – znovu');
      b.pushData(rb);
      eq(`${t}: the next edit after reading writes only its record`, [[...new Set(recB)], placeB], [['ka'], []]);
      exchange(a, b);
      // An item put right after the moved one lands there on both sides (the document's places, not a count).
      const rb2 = b.read(project());
      const list = c.list(rb2);
      const nl = [...list];
      nl.splice(list.findIndex((x) => x.id === 'ke') + 1, 0, c.make('k0') as { id: string });
      c.set(rb2, nl);
      b.pushData(rb2);
      exchange(a, b);
      eq(`${t}: put after the moved item, on both sides`, [base(a.read(start)), base(b.read(project()))], [['ka:', 'kc:', 'ke:', 'k0:', 'kd:'], ['ka:', 'kc:', 'ke:', 'k0:', 'kd:']]);
    }
    // ---- a move of an item while a collaborator edits that very item – twice (an old place, then its own)
    {
      const { a, b, pa, pb } = pair(start, first);
      const recA = watch(a, c.col);
      reorder(c, pa, ['kd', 'ka', 'kb', 'kc', 'ke']);
      edit(c, pb, 'kd', 'D – kolega');
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const exp1 = ['kd:D – kolega', `ka:${v0.ka}`, `kb:${v0.kb}`, `kc:${v0.kc}`, `ke:${v0.ke}`];
      eq(`${t}: moved × edited (old place): both kept, both sides alike, no record written by the move`, [...both(c, a, b, start), recA], [exp1, exp1, []]);
      const qa = a.read(start);
      const qb = b.read(project());
      reorder(c, qa, ['ka', 'kb', 'kc', 'ke', 'kd']);
      edit(c, qb, 'kd', 'D – podruhé');
      a.pushData(qa);
      b.pushData(qb);
      exchange(a, b);
      const exp2 = [`ka:${v0.ka}`, `kb:${v0.kb}`, `kc:${v0.kc}`, `ke:${v0.ke}`, 'kd:D – podruhé'];
      eq(`${t}: moved × edited (its own place): both kept, both sides alike`, both(c, a, b, start), [exp2, exp2]);
    }
    // ---- one step down (Alt+↓) while a collaborator edits both neighbours: no record rewritten, one place
    {
      const { a, b, pa, pb } = pair(start, first);
      const recA = watch(a, c.col);
      const placeA = watch(a, 'pord');
      reorder(c, pa, ['ka', 'kc', 'kb', 'kd', 'ke']);
      edit(c, pb, 'kb', 'B – kolega');
      edit(c, pb, 'kc', 'C – kolega');
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const exp = [`ka:${v0.ka}`, 'kc:C – kolega', 'kb:B – kolega', `kd:${v0.kd}`, `ke:${v0.ke}`];
      eq(`${t}: one step down × both neighbours edited: all kept, both sides alike; one place, no record written`, [...both(c, a, b, start), recA, placeA.length], [exp, exp, [], 1]);
    }
    // ---- a deletion of an item while a collaborator moves it: it stays deleted, its place cleaned up
    {
      const { a, b, pa, pb } = pair(start, first);
      reorder(c, pa, ['ka', 'kb', 'kd', 'ke']);
      reorder(c, pb, ['ka', 'kb', 'kd', 'ke', 'kc']);
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const ra = a.read(start);
      const rb = b.read(project());
      eq(`${t}: deleted × moved: deleted on both sides, nothing to send`, [base(ra), base(rb), a.differsFromRead(ra), b.differsFromRead(rb)], [['ka:', 'kb:', 'kd:', 'ke:'], ['ka:', 'kb:', 'kd:', 'ke:'], false, false]);
      // Opening (a push without an edit) writes nothing – not even the cleanup (it would raise the format number).
      const idle = watch(a, 'pord');
      a.pushData(ra);
      eq(`${t}: …a push without an edit leaves the place left of it`, [idle, a.doc.getMap('pord').has(P('kc'))], [[], true]);
      const rec = watch(a, c.col);
      edit(c, ra, 'ka', 'A – úprava');
      a.pushData(ra);
      exchange(a, b);
      eq(`${t}: …removed with the next edit (only the edited record written), both sides alike`, [a.doc.getMap('pord').has(P('kc')), b.doc.getMap('pord').has(P('kc')), [...new Set(rec)], base(b.read(project()))], [false, false, ['ka'], ['ka:', 'kb:', 'kd:', 'ke:']]);
    }
    // ---- a deletion while a collaborator moves the item, and an edit pushed before the next read: the place
    // is neither written again nor deleted (a read is to come); after it, the next edit removes it
    {
      const { a, b, pa, pb } = pair(start, first);
      reorder(c, pa, ['ka', 'kb', 'kd', 'ke']);
      reorder(c, pb, ['ka', 'kb', 'kd', 'ke', 'kc']);
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      // B has not read yet: its project still has kc (deleted by A).
      const place = watch(b, 'pord');
      edit(c, pb, 'ka', 'A – před čtením');
      b.pushData(pb);
      b.pushData(pb);
      eq(`${t}: an edit pushed before reading leaves the place of the deleted item alone`, [place, b.doc.getMap('pord').has(P('kc'))], [[], true]);
      const rb = b.read(project());
      eq(`${t}: …after reading: deleted, nothing to send`, [base(rb), b.differsFromRead(rb)], [['ka:', 'kb:', 'kd:', 'ke:'], false]);
      edit(c, rb, 'kb', 'B – po čtení');
      b.pushData(rb);
      eq(`${t}: …the next edit removes the place`, b.doc.getMap('pord').has(P('kc')), false);
    }
    // ---- three clients: B (an older app, before the format number was raised) adds an item with its place in the
    // record, C moves it (its first place apart); A gets C's move before B's record – an edit of A's keeps the
    // place (the record is still on its way), so the item lands where C put it on every side
    {
      const a = new SyncEngine('inline');
      const b = new SyncEngine('inline');
      const cc = new SyncEngine('inline');
      a.doc.clientID = first === 'a' ? 3 : 1;
      b.doc.clientID = 2;
      cc.doc.clientID = first === 'a' ? 1 : 3;
      a.seed(start);
      exchange(a, b);
      exchange(a, cc);
      const pa = a.read(start);
      b.doc.getMap<string>(c.col).set('k0', JSON.stringify({ ...c.make('k0'), o: 5 }));
      Y.applyUpdate(cc.doc, Y.encodeStateAsUpdate(b.doc), REMOTE_ORIGIN);
      const pc = cc.read(project());
      const fromC: Uint8Array[] = [];
      cc.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && fromC.push(u));
      reorder(c, pc, ['ka', 'k0', 'kb', 'kc', 'kd', 'ke']);
      cc.pushData(pc);
      for (const u of fromC) Y.applyUpdate(a.doc, u, REMOTE_ORIGIN);
      eq(`${t}: C's place arrived before B's record`, [a.doc.getMap('pord').has(P('k0')), a.doc.getMap(c.col).has('k0')], [true, false]);
      edit(c, pa, 'ka', 'A – úprava');
      a.pushData(pa);
      a.read(start);
      edit(c, pa, 'kb', 'B – úprava');
      a.pushData(pa);
      exchange(a, b);
      exchange(a, cc);
      exchange(b, cc);
      const exp = ['ka:', 'k0:', 'kb:', 'kc:', 'kd:', 'ke:'];
      eq(`${t}: …the place kept: where C put it, on every side`, [base(a.read(start)), base(b.read(project())), base(cc.read(project()))], [exp, exp, exp]);
    }
    // ---- an edit of an item while a collaborator deletes it: the edit keeps it, at its old place
    {
      const { a, b, pa, pb } = pair(start, first);
      reorder(c, pa, ['ka', 'kb', 'kd', 'ke']);
      edit(c, pb, 'kc', 'C – kolega');
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const ra = a.read(start);
      const rb = b.read(project());
      const exp = [`ka:${v0.ka}`, `kb:${v0.kb}`, 'kc:C – kolega', `kd:${v0.kd}`, `ke:${v0.ke}`];
      eq(`${t}: edited × deleted: kept with the edit, both sides alike, nothing to send`, [view(c, ra), view(c, rb), a.differsFromRead(ra), b.differsFromRead(rb)], [exp, exp, false, false]);
    }
    // ---- an item added by this version (a place of its own, no old one in the record): deleted while a
    // collaborator edits it – kept with the edit, last (its place went), nothing to send, nothing rewritten
    {
      const { a, b, pa } = pair(start, first);
      const l = c.list(pa);
      c.set(pa, [...l.slice(0, 1), c.make('k0') as { id: string }, ...l.slice(1)]);
      a.pushData(pa);
      exchange(a, b);
      const qa = a.read(start);
      const qb = b.read(project());
      eq(`${t}: added – a place of its own, no old one in the record`, [a.doc.getMap('pord').has(P('k0')), 'o' in (JSON.parse(a.doc.getMap<string>(c.col).get('k0')!) as object), base(qb)], [true, false, ['ka:', 'k0:', 'kb:', 'kc:', 'kd:', 'ke:']]);
      const rec = watch(a, c.col);
      const place = watch(a, 'pord');
      c.set(qa, c.list(qa).filter((x) => x.id !== 'k0'));
      edit(c, qb, 'k0', 'N – kolega');
      a.pushData(qa);
      eq(`${t}: …its deletion writes its record and its place, nothing else`, [[...new Set(rec)], [...new Set(place)]], [['k0'], [P('k0')]]);
      b.pushData(qb);
      exchange(a, b);
      const ra = a.read(start);
      const rb = b.read(project());
      const exp = [`ka:${v0.ka}`, `kb:${v0.kb}`, `kc:${v0.kc}`, `kd:${v0.kd}`, `ke:${v0.ke}`, 'k0:N – kolega'];
      eq(`${t}: …edited × deleted: kept with the edit, last, both sides alike, nothing to send`, [view(c, ra), view(c, rb), a.differsFromRead(ra), b.differsFromRead(rb), a.doc.getMap('pord').has(P('k0'))], [exp, exp, false, false, false]);
      const rec2 = watch(b, c.col);
      const place2 = watch(b, 'pord');
      edit(c, rb, 'ka', 'A – znovu');
      b.pushData(rb);
      eq(`${t}: …the next edit writes only its record`, [[...new Set(rec2)], place2], [['ka'], []]);
    }
    // ---- both move one item at once (to the start and to the end): the same on both sides, no record written
    {
      const { a, b, pa, pb } = pair(start, first);
      const recA = watch(a, c.col);
      const recB = watch(b, c.col);
      reorder(c, pa, ['kd', 'ka', 'kb', 'kc', 'ke']);
      reorder(c, pb, ['ka', 'kb', 'kc', 'ke', 'kd']);
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const [va, vb] = both(c, a, b, start);
      eq(`${t}: both move one item: the same on both sides, one of the two places, no record written`, [va, [['kd:', 'ka:', 'kb:', 'kc:', 'ke:'], ['ka:', 'kb:', 'kc:', 'ke:', 'kd:']].some((x) => JSON.stringify(x) === JSON.stringify(base(a.read(start)))), recA, recB], [vb, true, [], []]);
    }
    // ---- both add an item at the same place: both kept, in one order on both sides (a tie by id)
    {
      const { a, b, pa, pb } = pair(start, first);
      const add = (p: Project, id: string) => {
        const l = c.list(p);
        c.set(p, [...l.slice(0, 2), c.make(id) as { id: string }, ...l.slice(2)]);
      };
      add(pa, 'kx');
      add(pb, 'kw');
      a.pushData(pa);
      b.pushData(pb);
      exchange(a, b);
      const exp = ['ka:', 'kb:', 'kw:', 'kx:', 'kc:', 'kd:', 'ke:'];
      eq(`${t}: both add at one place: both kept, the same order on both sides`, [base(a.read(start)), base(b.read(project()))], [exp, exp]);
    }
  }

  // ---- an old document (o = 0, 1, 2 … as every app so far wrote it): read as it is, nothing rewritten;
  // a deletion writes only the deletion
  {
    const a = new SyncEngine('inline');
    a.seed(start);
    const got = a.read(start);
    const rec = watch(a, c.col);
    const place = watch(a, 'pord');
    a.pushData(got);
    eq(`${c.col}: an old document – read, nothing written`, [base(got), rec, place], [IDS.map((id) => `${id}:`), [], []]);
    reorder(c, got, ['ka', 'kc', 'kd', 'ke']);
    a.pushData(got);
    eq(`${c.col}: an old document – a deletion writes only the deletion`, [[...new Set(rec)], place], [['kb'], []]);
  }

  // ---- the format number (D-185): a document of the format before – opening writes nothing and raises nothing;
  // the first write of a place raises it, so an app of the format before opens the project read-only
  {
    const a = new SyncEngine('inline');
    a.seed(start);
    a.doc.getMap('f').set('rw', JSON.stringify(APP_LEVEL - 1));
    const got = a.read(start);
    a.pushData(got);
    eq(`${c.col}: a document of the format before – opening raises nothing`, [a.writeLevel(), a.doc.getMap('pord').size], [APP_LEVEL - 1, 0]);
    reorder(c, got, ['ke', 'ka', 'kb', 'kc', 'kd']);
    a.pushData(got);
    eq(`${c.col}: …a move writes its place and raises the format number`, [a.doc.getMap('pord').has(P('ke')), a.writeLevel()], [true, APP_LEVEL]);
  }

  // ---- an old document with two equal places (an older app added two at once): a move between them numbers
  // the places again – apart; no record rewritten, the same on both sides
  {
    const a = new SyncEngine('inline');
    const b = new SyncEngine('inline');
    a.seed(start);
    const m = a.doc.getMap<string>(c.col);
    m.set('kc', JSON.stringify({ ...(JSON.parse(m.get('kc')!) as object), o: 1 }));
    exchange(a, b);
    const pa = a.read(start);
    eq(`${c.col}: equal old places – read by id`, base(pa), IDS.map((id) => `${id}:`));
    const rec = watch(a, c.col);
    reorder(c, pa, ['ka', 'kb', 'ke', 'kc', 'kd']);
    a.pushData(pa);
    exchange(a, b);
    const exp = ['ka:', 'kb:', 'ke:', 'kc:', 'kd:'];
    eq(`${c.col}: …a move between them: numbered again apart, no record written, both sides alike`, [base(a.read(start)), base(b.read(project())), rec], [exp, exp, []]);
  }

  // ---- an unknown list (a file of an app before shots / colours): its places are never deleted
  if (c.col === 'shots' || c.col === 'hrule') {
    const a = new SyncEngine('inline');
    a.seed(start);
    const pa = a.read(start);
    reorder(c, pa, ['ke', 'ka', 'kb', 'kc', 'kd']);
    a.pushData(pa);
    const unknown = a.read(start);
    if (c.col === 'shots') delete unknown.shots;
    else delete unknown.scriptColors;
    unknown.meta = { ...unknown.meta, title: 'Jiný název' };
    a.pushData(unknown);
    eq(`${c.col}: an unknown list keeps its places (an edit elsewhere)`, [a.doc.getMap('pord').has(P('ke')), base(a.read(start))], [true, ['ke:', 'ka:', 'kb:', 'kc:', 'kd:']]);
  }

  // ---- files: o = 0, 1, 2 … in the record, no places apart (the file's shape unchanged); a file merge keeps both sides
  {
    const e = projectEntries(start);
    eq(`${c.col}: a file's entries number 0, 1, 2 …, no places apart`, [IDS.map((id) => (JSON.parse(e.get(`${c.col}/${id}`)!) as { o: number }).o), [...e.keys()].some((k) => k.startsWith('pord/'))], [[0, 1, 2, 3, 4], false]);
    const local = clone(start);
    reorder(c, local, ['ka', 'kc', 'kd', 'ke']);
    const remote = clone(start);
    edit(c, remote, 'kd', 'D – druhé zařízení');
    reorder(c, remote, ['ke', 'ka', 'kb', 'kc', 'kd']);
    const m = merge3(start, local, remote);
    eq(`${c.col}: file merge – a deletion and a move against an edit: all kept, no conflict`, [base(m.project), view(c, m.project).find((s) => s.startsWith('kd:')), (m.project.mergeConflicts ?? []).length], [['ke:', 'ka:', 'kc:', 'kd:'], 'kd:D – druhé zařízení', 0]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
