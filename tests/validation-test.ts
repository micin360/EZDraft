// V1 + N3: validation of synchronised data (SyncEngine.read) and of project metadata (normalizeProject).
import * as Y from 'yjs';
import { SyncEngine, SyncReadError, stableStringify } from '../src/cloud/engine';
import { APP_LEVEL } from '../src/caps';
import { newProject, normalizeBoard, normalizeProject, Block, Project } from '../src/types';
import { normalizeBoard as normalizeBoardV1, normalizeProject as normalizeProjectV1 } from './fixtures/types-v1';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

// Everything the shared document holds, as stored (raw strings, script elements) – to compare the
// document itself before / after, not just what read() returns.
// Every shared map of the document (not a fixed list – a new collection must not be invisible here).
function dump(e: SyncEngine): string {
  const out: Record<string, unknown> = {};
  for (const name of [...e.doc.share.keys()].sort()) {
    if (name === 'blocks') continue;
    for (const [k, v] of e.doc.getMap(name).entries()) out[`${name}/${k}`] = v instanceof Y.AbstractType ? v.toJSON() : v;
  }
  out['#blocks'] = e.blocks.toArray().map((m) => (m instanceof Y.AbstractType ? m.toJSON() : m));
  return JSON.stringify(out);
}
const updatesDuring = (e: SyncEngine, f: () => void) => {
  let n = 0;
  const h = () => n++;
  e.doc.on('update', h);
  f();
  e.doc.off('update', h);
  return n;
};
/** Counts JSON.parse calls made inside f (test-only wrapper, no production API needed). */
const countParses = <T>(f: () => T): [number, T] => {
  const orig = JSON.parse;
  let n = 0;
  JSON.parse = ((t: string, r?: (this: unknown, key: string, value: unknown) => unknown) => (n++, orig(t, r))) as typeof JSON.parse;
  try {
    const v = f();
    return [n, v];
  } finally {
    JSON.parse = orig;
  }
};

// ------------------------------------------------------------------ a valid, rich project
function richProject(): Project {
  const p = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.')]);
  p.meta.title = 'Ruiny';
  (p.meta as unknown as Record<string, string>).futureField = 'z budoucí verze';
  p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 4, quote: 'Petr', tag: 'tfix', text: 'Pozn.', author: 'Eva', created: '2026-11-18', draft: '', resolved: false, replies: [{ id: 'r1', author: 'Jan', text: 'OK', created: '' }] });
  p.beatBoard.beats.push({ id: 'b1', title: 'Hook', text: '', color: '', laneId: 'lane1', start: 2, length: 4, comments: [] });
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'Petr', description: '', category: 'Hlavní', aliases: ['PETR'], images: ['data:image/png;base64,AA'], dayRate: 12000, updatedAt: 5 });
  p.bible.links.push({ id: 'l1', sceneId: 's1', entityId: 'e1', note: '' });
  p.schedule.days.push({ id: 'd1', date: '2026-11-23', title: 'Kavárna', callTime: '07:00', notes: 'Slunečno', items: [{ id: 'st1', sceneId: 's1', rank: 1 }, { id: 'st2', isBanner: true, bannerKind: 'lunch', label: '12:30', rank: 2 }] });
  p.budget.items.push({ id: 'bi1', category: 'crew', description: 'Kameraman', unit: 'day', quantity: 1, rate: 8000, perShootDay: true, note: '' });
  p.revisions = { active: true, current: 'r1', list: [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '', locked: false }], marks: { a1: { m: [[0, 4, 'r1']] } } };
  p.sceneLock = { locked: true, numbers: { s1: '1' } };
  return p;
}

// 1. Compatibility: valid data is not changed by validation
{
  const p = richProject();
  const n = normalizeProject(clone(p));
  eq('valid project unchanged by normalizeProject (ids, unknown meta text field kept)', stableStringify(n), stableStringify(p));
  const e = new SyncEngine();
  e.seed(p);
  const r = e.read(clone(p));
  // D-185: the seed writes the format number – the stamp of what is read gets it, nothing else differs.
  const { rev: rRev, ...rRest } = r;
  eq('valid project unchanged by sync read', [stableStringify(rRest), rRev?.rw], [stableStringify(p), APP_LEVEL]);
  const before = dump(e);
  eq('valid project: pushData writes nothing', updatesDuring(e, () => e.pushData(r)), 0);
  eq('valid project: document unchanged', dump(e), before);
}

// 2. Determinism of replacement ids and defaults
{
  const raw = {
    blocks: [{ type: 'scene', text: 'INT. A' }, { type: 'action', text: 'x' }],
    notes: [{ blockId: 'x', text: 'a', replies: [{ text: 'r' }] }],
    noteTags: [{ name: 'Bez id' }],
    bible: { entities: [{ kind: 'prop', name: 'Mapa' }] },
    budget: { items: [{ category: 'post', description: 'Střih' }] },
    schedule: { days: [{ items: [{ sceneId: 's1' }] }] },
    beatBoard: { acts: [{ name: 'A' }], lanes: [{ name: 'L' }], beats: [{ title: 'b', comments: [{ text: 'c' }] }] },
  };
  const a = normalizeProject(clone(raw));
  const b = normalizeProject(clone(raw));
  eq('replacement ids are identical on every load', stableStringify(a), stableStringify(b));
  eq('replacement ids are readable and namespaced', [a.blocks[0].id, a.notes[0].id, a.notes[0].replies[0].id, a.noteTags[0].id, a.bible.entities[0].id, a.budget.items[0].id, a.schedule.days[0].id, a.schedule.days[0].items[0].id, a.beatBoard.acts[0].id, a.beatBoard.beats[0].comments[0].id], [
    'block~0',
    'note~0',
    'note~0-c~0',
    'tag~0',
    'entity~0',
    'budget~0',
    'day~0',
    'strip-0~0',
    'act~0',
    'beat~0-c~0',
  ]);
}

// 3. N3: metadata and top-level fields with wrong types
{
  const meta = JSON.parse('{"title": {"x": 1}, "author": 42, "credit": ["a"], "contact": "jan@x.cz", "extraText": "ok", "extraObj": {"a": 1}, "__proto__": "x"}');
  const p = normalizeProject({ blocks: [{ id: 'b', type: 'action', text: { evil: true } }], meta, plotLines: [null, 'x', { id: 'a', name: 'A', color: '#f00' }], noteTags: [null, 5] });
  eq('meta: object -> default, number -> text, array -> default, unknown text kept, unknown object dropped', p.meta, {
    title: '',
    credit: 'Scénář',
    author: '42',
    source: '',
    draftDate: '',
    contact: 'jan@x.cz',
    extraText: 'ok',
  });
  eq('no prototype pollution from "__proto__" key', [Object.getPrototypeOf(p.meta) === Object.prototype, ({} as Record<string, unknown>).x], [true, undefined]);
  eq('meta as a string -> defaults', normalizeProject({ blocks: [], meta: 'abc' }).meta, { title: '', credit: 'Scénář', author: '', source: '', draftDate: '', contact: '' });
  // D-132: the plot lines are a mirror of the one list of lines – the junk is gone, „A“ is a line of its own.
  eq('plotLines with junk entries', p.plotLines.filter((x) => x.id === 'a'), [{ id: 'a', name: 'A', color: '#f00', m: 1 }]);
  eq('plotLines with junk entries: nothing else of them', p.plotLines.length, p.beatBoard.lanes.length);
  eq('noteTags with only junk -> defaults', p.noteTags.length > 0 && p.noteTags.every((t) => typeof t.id === 'string' && t.id.length > 0), true);
  eq('block text object -> empty text (not "[object Object]")', p.blocks[0].text, '');
}

// 4. Corrupted / malicious entries written straight into the shared document
const base = richProject();
const victim = new SyncEngine();
victim.seed(base);
const attacker = new SyncEngine();
Y.applyUpdate(attacker.doc, Y.encodeStateAsUpdate(victim.doc));
attacker.doc.transact(() => {
  const m = (n: string) => attacker.doc.getMap<unknown>(n);
  m('notes').set('bad', '{oops');
  m('notes').set('n2', JSON.stringify({ id: 'jine-id', blockId: 'a1', text: 'podvržené id' }));
  m('notes').set('num', 42);
  m('bible').set('e2', JSON.stringify({ kind: 'character', name: 'Jana', images: ['javascript:alert(1)', 'https://evil.example/x.png', 'data:image/png;base64,BB'], o: 1 }));
  m('bible').set('e3', JSON.stringify({ kind: 'alien', name: 'X' }));
  m('blinks').set('l9', JSON.stringify({ sceneId: 's1', entityId: 'neexistuje' }));
  m('budget').set('b9', JSON.stringify({ category: 'crew', description: 'X', rate: 'abc', quantity: -5 }));
  m('strips').set('s9', JSON.stringify({ day: 'd1', o: 9 }));
  m('sdays').set('d9', '[1,2,3]');
  m('f').set('meta', '"jen text"');
  m('meta').set('title', '{"x":1}'); // #419: a field item that is no text
  m('f').set('noteTags', '[null, {"id":"t1","name":"X","color":"#f00"}]');
  m('f').set('plotLines', '{nevalidní');
  m('revmarks').set('a1', '{bad');
  m('scenenums').set('s1', '{"objekt":true}');
  (attacker.blocks as unknown as Y.Array<unknown>).push(['ne-element']); // not an element at all
  const noId = new Y.Map<unknown>();
  noId.set('type', 'action');
  attacker.blocks.push([noId]);
});
Y.applyUpdate(victim.doc, Y.encodeStateAsUpdate(attacker.doc));

let r!: Project;
let threw = false;
try {
  r = victim.read(clone(base));
} catch {
  threw = true;
}
eq('read() survives corrupted entries', threw, false);
eq('broken JSON / non-text entries skipped, id forced from key', r.notes.map((n) => [n.id, n.text]), [
  ['n1', 'Pozn.'],
  ['n2', 'podvržené id'],
]);
eq('Bible: only data:image images, unknown kind dropped', r.bible.entities.map((e) => [e.id, e.images]), [
  ['e1', ['data:image/png;base64,AA']],
  ['e2', ['data:image/png;base64,BB']],
]);
eq('link to a missing entity dropped', r.bible.links.map((l) => l.id), ['l1']);
eq('budget numbers sanitised', r.budget.items.find((i) => i.id === 'b9') && [r.budget.items.find((i) => i.id === 'b9')!.rate, r.budget.items.find((i) => i.id === 'b9')!.quantity], [0, 0]);
eq('strip without scene / banner dropped, broken day dropped', r.schedule.days.map((d) => [d.id, d.items.map((i) => i.id)]), [['d1', ['st1', 'st2']]]);
eq('meta as a string -> defaults (local base not leaked)', r.meta.title, '');
eq('noteTags junk removed', r.noteTags.map((t) => t.id), ['t1']);
eq('broken plotLines -> local value', r.plotLines, base.plotLines);
eq('broken revision mark skipped, scene number object -> empty', [r.revisions.marks.a1, r.sceneLock.numbers.s1], [undefined, '']);
eq('script: junk elements ignored', r.blocks.map((b) => b.id), ['s1', 'a1', 'c1', 'd1']);

// 5. Validation never rewrites or deletes anything in the shared document
{
  const before = dump(victim);
  const n = updatesDuring(victim, () => {
    victim.pushData(r);
    victim.pushBlocks(r.blocks);
  });
  eq('pushData after reading corrupted data: no update', n, 0);
  eq('corrupted entries still byte-identical in the document', dump(victim), before);
}

// 6. A local edit of a valid item is sent – and only that item changes in the document
{
  const before = JSON.parse(dump(victim)) as Record<string, unknown>;
  const edited = clone(r);
  edited.notes[0].text = 'Upravená poznámka';
  victim.pushData(edited);
  const after = JSON.parse(dump(victim)) as Record<string, unknown>;
  const changed = Object.keys({ ...before, ...after }).filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k]));
  // #419: the first real edit converts the old `f/meta` (here a broken one) to field items – it goes with it.
  eq('only the edited entry changed (and the old f/meta converted)', changed, ['f/meta', 'notes/n1']);
  eq('edit readable on the other replica', (Y.applyUpdate(attacker.doc, Y.encodeStateAsUpdate(victim.doc)), attacker.read(clone(base)).notes[0].text), 'Upravená poznámka');
  eq('corrupted entries were not deleted', ['notes/bad', 'notes/num', 'bible/e3', 'sdays/d9', 'f/plotLines'].every((k) => k in after), true);
}

// 7. Script element whose text is not a shared text: a local edit replaces it, nothing crashes
{
  const e = new SyncEngine();
  e.seed(newProject([B('x1', 'action', 'původní')]));
  e.doc.transact(() => (e.blocks.get(0) as Y.Map<unknown>).set('text', 'obyčejný text'));
  const p1 = e.read(newProject());
  eq('plain-text element read', p1.blocks[0].text, 'obyčejný text');
  let ok = true;
  try {
    e.pushBlocks([{ ...p1.blocks[0], text: 'nový text' }]);
  } catch {
    ok = false;
  }
  eq('local edit of such element works', [ok, e.read(newProject()).blocks[0].text], [true, 'nový text']);
}

// 8. Cache: only changed entries are parsed again; change and removal invalidate it
{
  const e = new SyncEngine();
  e.seed(richProject());
  // Images (D-084 `img`) are raw data: URLs, never parsed – only checked against their address.
  const keys = [...e.doc.share.keys()].filter((m) => m !== 'blocks' && m !== 'img').reduce((n, m) => n + e.doc.getMap(m).size, 0);
  const fresh = new SyncEngine();
  Y.applyUpdate(fresh.doc, Y.encodeStateAsUpdate(e.doc));
  const [first] = countParses(() => fresh.read(richProject()));
  const [second] = countParses(() => fresh.read(richProject()));
  eq('first read parses every entry, second read none', [first, second], [keys, 0]);
  const notes = fresh.doc.getMap<string>('notes');
  const oldRaw = notes.get('n1')!;
  notes.set('n1', JSON.stringify({ ...JSON.parse(oldRaw), text: 'změna' }));
  const [afterChange, p1] = countParses(() => fresh.read(richProject()));
  eq('changed entry parsed again (and shows the change)', [afterChange, p1.notes[0].text], [1, 'změna']);
  notes.delete('n1');
  const [afterDelete, p2] = countParses(() => fresh.read(richProject()));
  eq('removed entry disappears, nothing parsed', [afterDelete, p2.notes.length], [0, 0]);
  notes.set('n1', oldRaw);
  const [afterReAdd, p3] = countParses(() => fresh.read(richProject()));
  eq('re-added entry with the old text is parsed again (cache was cleared)', [afterReAdd, p3.notes[0].text], [1, 'Pozn.']);
  notes.set('n1', '{rozbité');
  const [afterBreak, p4] = countParses(() => fresh.read(richProject()));
  notes.set('n1', oldRaw);
  const [afterRepair, p5] = countParses(() => fresh.read(richProject()));
  eq('broken entry not cached; repaired entry parsed again', [afterBreak, p4.notes.length, afterRepair, p5.notes.length], [1, 0, 1, 1]);
  const q1 = fresh.read(richProject());
  q1.notes[0].text = 'mutace výsledku';
  q1.bible.entities[0].images.push('data:image/png;base64,ZZ');
  const q2 = fresh.read(richProject());
  eq('mutating a result does not leak into the next read (cache untouched)', [q2.notes[0].text, q2.bible.entities[0].images.length], ['Pozn.', 1]);
}

// 9. Unexpected errors are not swallowed and leave the synchronised state untouched
{
  const e = new SyncEngine(); // empty document -> the base's blocks are used
  let err: unknown = null;
  try {
    e.read({ ...newProject(), blocks: undefined as unknown as Block[] });
  } catch (x) {
    err = x;
  }
  eq('unexpected failure -> SyncReadError (not silent)', [err instanceof SyncReadError, err instanceof Error && /nepodařilo načíst/.test(err.message)], [true, true]);
  const ok = new SyncEngine();
  ok.seed(richProject());
  const good = ok.read(richProject());
  let err2: unknown = null;
  // A broken base after a successful read: the read fails, the previous shadow state stays valid.
  const emptyDoc = new SyncEngine();
  Y.applyUpdate(emptyDoc.doc, Y.encodeStateAsUpdate(ok.doc));
  emptyDoc.read(richProject());
  emptyDoc.doc.transact(() => emptyDoc.blocks.delete(0, emptyDoc.blocks.length));
  try {
    emptyDoc.read({ ...richProject(), blocks: undefined as unknown as Block[] });
  } catch (x) {
    err2 = x;
  }
  eq('failed read keeps previous state: pushData of the last good project writes nothing but the deletion already in the doc', [err2 instanceof SyncReadError, updatesDuring(emptyDoc, () => emptyDoc.pushData(good))], [true, 0]);
}

// 10. Old Beat Board documents are still upgraded on purpose (converted beats written with acts / lanes)
{
  const p = newProject([B('s1', 'scene', 'INT. A - DEN')]);
  const e = new SyncEngine();
  e.seed(p);
  e.doc.transact(() => {
    for (const k of [...e.doc.getMap('acts').keys()]) e.doc.getMap('acts').delete(k);
    for (const k of [...e.doc.getMap('lanes').keys()]) e.doc.getMap('lanes').delete(k);
    e.doc.getMap('beats').set('old1', JSON.stringify({ id: 'old1', kind: 'plot', title: 'Hook', x: 0, y: 0, w: 200, h: 100, size: 'm', color: '#f5c451', comments: [] }));
    e.doc.getMap('beats').set('old2', JSON.stringify({ id: 'old2', kind: 'act', title: 'AKT 1', x: 0, y: 0, w: 480, h: 64, size: 'm', color: '#3e8ef7', comments: [] }));
    e.doc.getMap('beats').set('broken', '{rozbité');
  });
  const r1 = e.read(p);
  e.pushData(r1);
  const other = new SyncEngine();
  Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(e.doc));
  const r2 = other.read(p);
  eq('legacy board upgraded in the document (acts + converted beats)', [e.doc.getMap('acts').size > 0, JSON.parse(e.doc.getMap<string>('beats').get('old1')!).laneId, r2.beatBoard.beats.map((b) => b.title)], [true, 'lane-plot', ['Hook']]);
  eq('upgrade is stable (second read + push writes nothing)', updatesDuring(other, () => other.pushData(r2)), 0);
  eq('upgrade removes the act banner beat but keeps the broken entry untouched', [e.doc.getMap('beats').has('old2'), e.doc.getMap<string>('beats').get('broken')], [false, '{rozbité']);
  eq('upgrade writes no canvas positions / types', [e.doc.getMap('bpos').size, e.doc.getMap('btype').size], [0, 0]);
}

// 11. Beat Board canvas data (positions, card types): unknown vs empty, broken data, prototype keys
{
  const board = (canvas: unknown, extra: Record<string, unknown> = {}) =>
    normalizeBoard({ acts: [{ id: 'a1', name: 'A', length: 10 }], lanes: [{ id: 'l1', name: 'L' }], beats: [{ id: 'x' }, { id: 'y' }, { id: 'constructor' }], canvas, ...extra });
  eq('no canvas -> unknown (undefined), not empty', [board(undefined).canvas.pos, board(undefined).canvas.type, 'pos' in board(undefined).canvas], [undefined, undefined, false]);
  eq('canvas {} -> both unknown; pos {} -> known and empty', [board({}).canvas, board({ pos: {} }).canvas], [{}, { pos: {} }]);
  eq('canvas of a wrong shape -> unknown', ['x', [], null, 42].map((c) => board(c).canvas), [{}, {}, {}, {}]);
  const broken = board(
    JSON.parse(
      '{"pos":{"x":{"x":"10","y":5},"y":{"x":5},"constructor":{"x":1e400,"y":0},"ghost":{"x":1,"y":1}},"type":{"x":"turn","y":"scene","ghost":"note","constructor":"note"}}',
    ),
  );
  eq('broken positions, orphans, Infinity, default type and prototype-like keys are left out', broken.canvas, { pos: {}, type: { x: 'turn' } });
  const vals = board({ pos: { x: { x: 1e7, y: -10.6 }, y: { x: -0.4, y: 10.5 } } }).canvas.pos;
  eq('positions clamped to ±1e6 and rounded, no -0', [vals, Object.is(vals!.y.x, -0)], [{ x: { x: 1000000, y: -11 }, y: { x: 0, y: 11 } }, false]);
  const pp = board(JSON.parse('{"pos":{"__proto__":{"x":1,"y":2},"x":{"x":3,"y":4}},"type":{"__proto__":"turn","prototype":"note"}}'));
  eq('__proto__ / prototype keys: no own key, prototype untouched', [Object.keys(pp.canvas.pos!), Object.keys(pp.canvas.type!), Object.getPrototypeOf(pp.canvas.pos), ({} as Record<string, unknown>).x], [['x'], [], Object.prototype, undefined]);
  const inf = board(JSON.parse('{"pos":{"x":{"x":1e400,"y":0},"y":{"x":5,"y":-1e400}},"type":{"x":null,"y":true}}'));
  eq('Infinity (1e400) under a valid key is left out; non-string types too', inf.canvas, { pos: {}, type: {} });
  const proto = normalizeBoard(JSON.parse('{"acts":[{"id":"a1","length":10}],"lanes":[{"id":"l1"}],"beats":[{"id":"__proto__"},{"id":"x"}],"canvas":{"pos":{"__proto__":{"x":1,"y":2},"x":{"x":3,"y":4}},"type":{"__proto__":"turn"}}}'));
  eq('a beat with the id __proto__: no position / type record for it, prototype untouched', [Object.keys(proto.canvas.pos!), Object.keys(proto.canvas.type!), Object.getPrototypeOf(proto.canvas.pos)], [['x'], [], Object.prototype]);
  eq('unknown well-formed types are kept (newer version), malformed dropped', board({ type: { x: 'milestone', y: 'Bad Type!' } }).canvas.type, { x: 'milestone' });
  eq('view mode canvas accepted, unknown -> timeline', [board(undefined, { view: { mode: 'canvas' } }).view.mode, board(undefined, { view: { mode: 'foo' } }).view.mode], ['canvas', 'timeline']);
  eq(
    'canvas view: zoom clamped, broken -> left out',
    [board(undefined, { view: { canvas: { x: 5, y: 6, zoom: 9 } } }).view.canvas, board(undefined, { view: { canvas: { x: NaN, y: 0, zoom: 1 } } }).view.canvas],
    [{ x: 5, y: 6, zoom: 4 }, undefined],
  );
  const full = newProject([B('s1', 'scene', 'INT. A - DEN')]);
  full.beatBoard.beats.push({ id: 'k', title: 'K', text: '', color: '', laneId: 'lane1', start: 3, length: 4, comments: [] });
  full.beatBoard.canvas = { pos: { k: { x: 120, y: -40 } }, type: { k: 'turn' } };
  const once = normalizeProject(clone(full));
  eq('file round trip keeps canvas; idempotent', [once.beatBoard.canvas, stableStringify(normalizeProject(clone(once))) === stableStringify(once)], [{ pos: { k: { x: 120, y: -40 } }, type: { k: 'turn' } }, true]);
  const old = clone(full) as unknown as { beatBoard: Record<string, unknown> };
  delete old.beatBoard.canvas;
  eq('file without canvas stays unknown after save + load', normalizeProject(JSON.parse(JSON.stringify(normalizeProject(old)))).beatBoard.canvas, {});
  eq('no "kind" in a beat after setting types (D-052)', stableStringify(once.beatBoard.beats).includes('"kind"'), false);
}

// 12. Legacy conversion and every other part of the board are exactly as before the canvas (frozen v1)
{
  const legacy = {
    beats: [
      { id: 'act-b', kind: 'act', title: 'AKT 2', x: 520, y: 0, comments: [] },
      { id: 'act-a', kind: 'act', title: 'AKT 1', x: 0, y: 0, comments: [] },
      { id: 'act-c', kind: 'act', title: 'AKT 3', x: 900, y: 0, comments: [] },
      { id: 'p1', kind: 'plot', title: 'Hook', text: 'Začátek', x: 0, y: 100, color: '#f5c451', comments: [{ id: 'c', author: 'Jan', text: 'ok', created: '' }] },
      { id: 'c1', kind: 'character', title: 'Petr', x: 600, y: 300, color: '#e5484d', sceneId: 's2', comments: [] },
      { kind: 'image', image: 'data:image/png;base64,AA', x: 300, y: 500 },
      { id: 'n1', kind: 'note', text: 'Pozn.', x: 300, y: 500, comments: [] },
    ],
    view: { x: 3, y: 4, zoom: 1 },
  };
  const rnd = (() => {
    let s = 12345;
    return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648);
  })();
  const randomBoard = () => ({
    acts: Array.from({ length: Math.floor(rnd() * 4) }, (_, i) => ({ id: rnd() < 0.2 ? undefined : `a${i}`, name: `A${i}`, length: rnd() < 0.2 ? -3 : Math.round(rnd() * 50) })),
    lanes: Array.from({ length: Math.floor(rnd() * 3) }, (_, i) => ({ id: `l${i}`, name: `L${i}`, color: rnd() < 0.5 ? '' : '#123456' })),
    beats: Array.from({ length: Math.floor(rnd() * 6) }, (_, i) => ({ id: rnd() < 0.2 ? '' : `b${i}`, title: `B${i}`, laneId: rnd() < 0.7 ? `l${i % 2}` : 'nope', start: rnd() < 0.1 ? 'x' : rnd() * 120, length: rnd() * 10, comments: [] })),
    view: { mode: rnd() < 0.5 ? 'acts' : 'timeline', zoom: rnd() * 30 },
  });
  const noCanvas = (b: unknown) => {
    const { canvas: _c, ...rest } = b as Record<string, unknown>;
    return stableStringify(rest);
  };
  eq('legacy freeform board converts byte-identically to v1', noCanvas(normalizeBoard(clone(legacy))), stableStringify(normalizeBoardV1(clone(legacy))));
  eq('legacy x / y are not taken over as canvas positions', normalizeBoard(clone(legacy)).canvas, {});
  let same = 0;
  const N = 200;
  for (let i = 0; i < N; i++) {
    const raw = randomBoard();
    if (noCanvas(normalizeBoard(clone(raw))) === stableStringify(normalizeBoardV1(clone(raw)))) same++;
  }
  eq(`${N} random boards: acts / lanes / beats / view identical to v1`, same, N);
  eq('old app version opens a canvas-mode board on the timeline', normalizeBoardV1({ acts: [], lanes: [], beats: [], view: { mode: 'canvas' } }).view.mode, 'timeline');
}

// 13. Canvas data in the shared document: exact entries, validation never rewrites them (D-021)
{
  const p = newProject([B('s1', 'scene', 'INT. A - DEN')]);
  p.beatBoard.beats.push({ id: 'x', title: 'X', text: '', color: '', laneId: 'lane1', start: 1, length: 4, comments: [] });
  p.beatBoard.beats.push({ id: 'y', title: 'Y', text: '', color: '', laneId: 'lane1', start: 2, length: 4, comments: [] });
  p.beatBoard.canvas = { pos: { x: { x: 120, y: -40 } }, type: { x: 'turn', y: 'scene' } };
  const e = new SyncEngine();
  e.seed(p);
  eq('exact entries: bpos/x, btype/x only (default type and unplaced cards store nothing)', [[...e.doc.getMap('bpos').entries()], [...e.doc.getMap('btype').entries()]], [[['x', '{"x":120,"y":-40}']], [['x', '{"t":"turn"}']]]);
  const empty = new SyncEngine();
  empty.seed(newProject([B('s1', 'scene', 'INT. A - DEN')]));
  const re = empty.read(newProject());
  eq('read() of a document without canvas entries returns known, empty sections', re.beatBoard.canvas, { pos: {}, type: {}, links: {}, scenes: {}, chrono: {}, seq: {}, tags: {}, work: {} });
  e.doc.transact(() => {
    e.doc.getMap('bpos').set('y', '{"x":"a","y":1}');
    e.doc.getMap('bpos').set('ghost', '{"x":1,"y":1}');
    e.doc.getMap('bpos').set('__proto__', '{"x":1,"y":1}');
    e.doc.getMap('btype').set('y', '{rozbité');
    e.doc.getMap('bpos').set('x', '{"x":5000000,"y":0}');
    e.doc.getMap('bchr').set('x', '{"o":"V","l":"Noc"}');
    e.doc.getMap('bchr').set('y', '{"o":"a0"}');
    e.doc.getMap('bchr').set('ghost', '{"o":"V"}');
    e.doc.getMap('bchr').set('__proto__', '{"o":"V"}');
  });
  const before = dump(e);
  const r = e.read(p);
  eq('broken / orphan / prototype / out-of-range entries: skipped or clamped locally', r.beatBoard.canvas, { pos: { x: { x: 1000000, y: 0 } }, type: { x: 'turn' }, links: {}, scenes: {}, chrono: { x: { o: 'V', l: 'Noc' } }, seq: {}, tags: {}, work: {} });
  eq('pushing the read project writes nothing; the entries stay byte-identical', [updatesDuring(e, () => e.pushData(r)), dump(e) === before], [0, true]);
  r.beatBoard.beats[0].text = 'změna';
  e.pushData(r);
  eq('another local change leaves the canvas entries untouched', [e.doc.getMap<string>('bpos').get('y'), e.doc.getMap<string>('bpos').get('ghost'), e.doc.getMap<string>('btype').get('y'), e.doc.getMap<string>('bpos').get('x')], [
    '{"x":"a","y":1}',
    '{"x":1,"y":1}',
    '{rozbité',
    '{"x":5000000,"y":0}',
  ]);
}

// A beat's image is only an embedded one (security G4 N7): a URL would be fetched from another server
// whenever the board is shown – as for Bible images.
{
  const p = newProject();
  const lane = p.beatBoard.lanes[0].id;
  const beat = (id: string, image: unknown) => ({ id, title: id, text: '', color: '', laneId: lane, start: 0, length: 4, comments: [], image });
  p.beatBoard.beats = [beat('ok', 'data:image/png;base64,AA'), beat('url', 'https://evil.example/x.png'), beat('js', 'javascript:alert(1)'), beat('obj', { a: 1 })] as never;
  const n = normalizeProject(clone(p));
  eq('beat image: only data:image/ kept', n.beatBoard.beats.map((b) => [b.id, b.image ?? null]), [['ok', 'data:image/png;base64,AA'], ['url', null], ['js', null], ['obj', null]]);
}

// D-098: the writer's level in the save stamp – kept only as a whole number 2…1000, never added.
{
  const lv = (v: unknown) => {
    const raw = JSON.parse(JSON.stringify(newProject([{ id: 'a', type: 'action', text: 'x' }])));
    raw.rev = { updatedAt: 5, version: 3, ...(v === undefined ? {} : { lv: v }) };
    const p = normalizeProject(raw);
    return p.rev && 'lv' in p.rev ? p.rev.lv : 'none';
  };
  eq('rev.lv: 2 and a future 3 kept', [lv(2), lv(3)], [2, 3]);
  eq('rev.lv: missing / junk / out of range dropped', [lv(undefined), lv('2'), lv(-1), lv(1), lv(2.5), lv(1e9), lv({})], ['none', 'none', 'none', 'none', 'none', 'none', 'none']);
  const raw = { ...newProject([{ id: 'a', type: 'action', text: 'x' }]), rev: { updatedAt: 5, version: 3, lv: 2 } };
  eq('rev.lv survives a save (JSON round trip)', JSON.parse(JSON.stringify(normalizeProject(JSON.parse(JSON.stringify(raw))))).rev, { updatedAt: 5, version: 3, lv: 2 });
  eq('an older app drops the level (the signal of D-098 rests on it)', normalizeProjectV1(JSON.parse(JSON.stringify(raw))).rev, { updatedAt: 5, version: 3 });
  eq('a project without a stamp gets none (the level is never added)', 'rev' in normalizeProject(JSON.parse(JSON.stringify(newProject([{ id: 'a', type: 'action', text: 'x' }])))), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
