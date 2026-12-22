// The project's metadata in the shared document, one item per field (#419): concurrent edits of different
// fields never overwrite each other; an old document with the one value `f/meta` is read whole, opening it
// writes nothing and the first real edit converts it in one transaction.
import * as Y from 'yjs';
import { docEntries, projectEntries, SyncEngine } from '../src/cloud/engine';
import { newProject, normalizeProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
/** Fields in a fixed order (the document's items come in their own). */
const sorted = (m: object) => Object.fromEntries(Object.entries(m).sort(([a], [b]) => (a < b ? -1 : 1)));
const project = (): Project => {
  const p = newProject([{ id: 'a', type: 'action', text: 'Text.' }]);
  Object.assign(p.meta, { title: 'Film', author: 'Jana', intro: 'Motto', hdrR: '{{pg}}.' });
  (p.meta as unknown as Record<string, string>).pid = 'p-1'; // another feature's field (D-163)
  return p;
};
const sync = (from: SyncEngine, to: SyncEngine) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)));
const both = (a: SyncEngine, b: SyncEngine) => {
  const ua = Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc));
  const ub = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc));
  Y.applyUpdate(b.doc, ua);
  Y.applyUpdate(a.doc, ub);
};
const metaKeys = (e: SyncEngine) => [...e.doc.getMap('meta').keys()].sort();
const hasOld = (e: SyncEngine) => e.doc.getMap('f').has('meta');

// ---- the layout
{
  const e = docEntries(projectEntries(project()), project().meta);
  eq('no f/meta in the document entries', e.has('f/meta'), false);
  eq('one item per field, the value its JSON string', [e.get('meta/title'), e.get('meta/intro'), e.get('meta/pid')], ['"Film"', '"Motto"', '"p-1"']);
  eq('an empty optional field has no item', e.has('meta/subtitle'), false);
  eq('files and merges keep f/meta', projectEntries(project()).has('f/meta'), true);
  const a = new SyncEngine('inline');
  a.seed(project());
  eq('a new document: field items, no f/meta', [hasOld(a), metaKeys(a).includes('title'), metaKeys(a).includes('hdrR')], [false, true, true]);
  eq('read back whole (pid kept)', sorted(a.read(project()).meta), sorted(normalizeProject(project()).meta));
}

// ---- concurrent edits of different fields: both kept (online and offline)
{
  const a = new SyncEngine('inline');
  a.seed(project());
  const b = new SyncEngine('inline');
  sync(a, b);
  const pa = clone(a.read(project()));
  const pb = clone(b.read(project()));
  pa.meta.intro = 'Motto od Jany';
  pb.meta.subtitle = 'Podtitul od Petra';
  pb.meta.hdrR = '';
  delete pb.meta.hdrR;
  a.pushData(pa);
  b.pushData(pb);
  both(a, b); // exchanged only after both wrote (offline)
  const ra = a.read(project()).meta;
  const rb = b.read(project()).meta;
  eq('different fields at once: all kept on both sides', [ra.intro, ra.subtitle, 'hdrR' in ra, rb.intro, rb.subtitle, 'hdrR' in rb], ['Motto od Jany', 'Podtitul od Petra', false, 'Motto od Jany', 'Podtitul od Petra', false]);
  eq('…the other fields unchanged', [ra.title, ra.author, (ra as unknown as Record<string, string>).pid], ['Film', 'Jana', 'p-1']);

  // The same field at once: one version wins, the same on both sides (no conflict record).
  const qa = clone(a.read(project()));
  const qb = clone(b.read(project()));
  qa.meta.title = 'A';
  qb.meta.title = 'B';
  a.pushData(qa);
  b.pushData(qb);
  both(a, b);
  const ta = a.read(project()).meta.title;
  eq('the same field at once: one wins, both sides agree', [['A', 'B'].includes(ta), ta === b.read(project()).meta.title, (a.read(project()).mergeConflicts ?? []).length], [true, true, 0]);

  // Cleared on one side, edited on the other: the edit stays.
  const ca = clone(a.read(project()));
  const cb = clone(b.read(project()));
  delete ca.meta.intro;
  cb.meta.intro = 'Nové motto';
  a.pushData(ca);
  b.pushData(cb);
  both(a, b);
  eq('cleared against edited: the edit stays', [a.read(project()).meta.intro, b.read(project()).meta.intro], ['Nové motto', 'Nové motto']);
}

// ---- an old document (the one value f/meta, written before #419)
const oldDoc = (): SyncEngine => {
  const e = new SyncEngine('inline');
  e.seed(project());
  e.doc.transact(() => {
    const m = e.doc.getMap('meta');
    for (const k of [...m.keys()]) m.delete(k);
    e.doc.getMap('f').set('meta', projectEntries(project()).get('f/meta')!);
  });
  return e;
};
{
  const host = oldDoc();
  const a = new SyncEngine('inline');
  sync(host, a);
  eq('an old document read whole', sorted(a.read(project()).meta), sorted(normalizeProject(project()).meta));
  const before = Y.encodeStateVector(a.doc).toString();
  a.pushData(a.read(project())); // a collaborator's update, leaving: nothing of ours changed
  eq('opening (and pushing nothing new) writes nothing', Y.encodeStateVector(a.doc).toString(), before);
  eq('…the old value stays, no field items', [hasOld(a), metaKeys(a).length], [true, 0]);
  eq('nothing to send', a.differsFromRead(a.read(project())), false);

  // An edit of something else converts it, in one transaction.
  const p = clone(a.read(project()));
  p.pageSize = p.pageSize === 'a4' ? 'letter' : 'a4';
  let updates = 0;
  a.doc.on('update', () => updates++);
  a.pushData(p);
  eq('the first real edit converts it: field items, f/meta deleted, one update', [hasOld(a), metaKeys(a).includes('intro'), metaKeys(a).includes('pid'), updates], [false, true, true, 1]);
  sync(a, host);
  eq('…read the same by the other side', sorted(host.read(project()).meta), sorted(normalizeProject(project()).meta));
}
{
  // A field cleared in an old document is an edit: converted without it.
  const a = oldDoc();
  const p = clone(a.read(project()));
  delete p.meta.hdrR;
  eq('a cleared field counts as an edit', a.differsFromRead(p), true);
  a.pushData(p);
  eq('…converted without the field', [hasOld(a), metaKeys(a).includes('hdrR'), 'hdrR' in a.read(project()).meta], [false, false, false]);
}
{
  // Two sides of an old document edit different fields at once: one converts, the other's field stays.
  const host = oldDoc();
  const a = new SyncEngine('inline');
  const b = new SyncEngine('inline');
  sync(host, a);
  sync(host, b);
  const pa = clone(a.read(project()));
  const pb = clone(b.read(project()));
  pa.meta.subtitle = 'Od Jany';
  pa.meta.title = 'Název od Jany';
  pb.meta.author = 'Petr';
  a.pushData(pa);
  sync(a, b); // b sees the conversion before it sends its own edit
  b.pushData(pb);
  sync(b, a);
  eq('converted meanwhile: only the changed field is written over it', [a.read(project()).meta.subtitle, a.read(project()).meta.author, b.read(project()).meta.subtitle], ['Od Jany', 'Petr', 'Od Jany']);
  eq('…the old state of the other fields never goes over the conversion', [a.read(project()).meta.title, b.read(project()).meta.title], ['Název od Jany', 'Název od Jany']);
}
{
  // An older app writes its own `f/meta` into a converted document (read-only for it in the app, D-185): the field items win.
  const a = new SyncEngine('inline');
  a.seed(project());
  a.doc.getMap('f').set('meta', JSON.stringify({ ...project().meta, title: 'Starý', subtitle: 'Jen ve starém' }));
  const r = a.read(project()).meta;
  eq('field items over a stale f/meta; a field only it has is still read', [r.title, r.subtitle], ['Film', 'Jen ve starém']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
