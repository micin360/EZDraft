// D-084 (variant A): images of Bible items and beats stored once by content address in the shared
// document. Phase 1 (follow) reads and keeps the split layout, writes inline otherwise; phase 2 (split,
// WRITE_SPLIT on; converts once the owner's version wrote – layout/img) writes it and removes unused
// images after a grace period (imggone). The frozen engine of the
// previous release (tests/fixtures/engine-v2.ts) is the "old client".
import * as Y from 'yjs';
import { createHash } from 'node:crypto';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { SyncEngine as OldEngine } from './fixtures/engine-v2';
import { DEFAULT_IMAGE_MODE, imageAddress, MAX_JOIN_BYTES, reinsert, validImage, WRITE_SPLIT } from '../src/cloud/doclayout';
import { sha256, sha256Text } from '../src/cloud/sha256';
import { merge3 } from '../src/local/merge';
import { newProject, normalizeProject, type BibleEntity, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a).slice(0, 400)}\n     exp ${JSON.stringify(b).slice(0, 400)}`}`);
};

// Deterministic incompressible "images".
let seed = 11;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const image = (n = 300_000) => {
  let s = 'data:image/jpeg;base64,';
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    s += B64[seed & 63];
  }
  return s;
};
const I1 = image();
const I2 = image();
const I3 = image();
const I4 = image(1000);

const entity = (id: string, images: string[], description = 'popis'): BibleEntity => ({
  id,
  kind: 'character',
  name: id.toUpperCase(),
  description,
  category: '',
  aliases: [],
  images,
  updatedAt: 1,
});
function project(): Project {
  const p = newProject();
  const lane = p.beatBoard.lanes[0]?.id ?? '';
  p.bible.entities = [entity('e1', [I1, I2, I1]), entity('e2', [I3]), entity('e3', [])];
  p.beatBoard.beats = [
    { id: 'b1', title: 'B1', text: 'beat', color: '', laneId: lane, start: 0, length: 5, image: I4, comments: [] },
    { id: 'b2', title: 'B2', text: 'beat', color: '', laneId: lane, start: 5, length: 5, comments: [] },
  ];
  return normalizeProject(JSON.parse(JSON.stringify(p)));
}
const P = project();
/** A phase-2 engine in a project whose owner runs this version (layout/img set, D-084). */
function splitEngine() {
  const e = new SyncEngine('split');
  e.doc.getMap('layout').set('img', 1);
  return e;
}
const logical = (p: Project) => [...projectEntries(p)].filter(([k]) => k.startsWith('bible/') || k.startsWith('beats/')).map(([k, v]) => `${k}=${v.length}:${sha256Text(v).slice(0, 12)}`);
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const keys = (d: Y.Doc, name: string) => [...d.getMap(name).keys()].sort();
const sync = (...ds: { doc: Y.Doc }[]) => {
  for (const a of ds) for (const b of ds) if (a !== b) Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)));
};
/** Bytes of the updates a call produces on `d`. */
const bytesOf = (d: Y.Doc, fn: () => void) => {
  let n = 0;
  const on = (u: Uint8Array) => (n += u.length);
  d.on('update', on);
  fn();
  d.off('update', on);
  return n;
};
const ent = (p: Project, id: string) => p.bible.entities.find((e) => e.id === id)!;
const beat = (p: Project, id: string) => p.beatBoard.beats.find((b) => b.id === id)!;
const withEntity = (p: Project, id: string, f: (e: BibleEntity) => void) => {
  const q = clone(p);
  f(ent(q, id));
  return q;
};

eq('0 this release writes phase 2 (WRITE_SPLIT on)', WRITE_SPLIT, true);
eq('0 a session engine writes split (phase 2)', [DEFAULT_IMAGE_MODE, new SyncEngine().mode], ['split', 'split']);

// T2. The address: "1." + the first 128 bits of SHA-256 (golden values from Node's crypto).
{
  const s = 'data:image/png;base64,iVBORw0KGgo=';
  eq('T2 address = 1. + sha256[0..32]', imageAddress(s), '1.' + createHash('sha256').update(s).digest('hex').slice(0, 32));
  eq('T2 sha256 of "abc" (FIPS 180-4)', sha256Text('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // Padding boundaries (one / two final blocks), the two-block FIPS vector, multi-byte UTF-8, 300 kB.
  const lens = [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 300_000];
  const bad = lens.filter((n) => {
    const u = new Uint8Array(n).map((_, i) => (i * 31 + n) & 255);
    return sha256(u) !== createHash('sha256').update(u).digest('hex');
  });
  eq('T2 sha256 = node:crypto at every padding boundary', bad, []);
  eq('T2 sha256 two-block FIPS vector', sha256Text('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
  eq('T2 sha256 of UTF-8 text', sha256Text('Žluťoučký kůň 🐴'), createHash('sha256').update('Žluťoučký kůň 🐴', 'utf8').digest('hex'));
  eq('T2 validImage only for the matching content', [validImage(imageAddress(s), s), validImage(imageAddress(s), s + 'x'), validImage('1.zz', s)], [true, false, false]);
}

// T1. Phase 2 writes split; every version of the reader joins it back to the same project.
const F2 = splitEngine();
F2.seed(P);
{
  eq('T1 split: references and each image once', [keys(F2.doc, 'bimg'), keys(F2.doc, 'beatimg'), keys(F2.doc, 'img').length], [['e1', 'e2'], ['b1'], 4]);
  eq('T1 split: items without their images', [JSON.parse(F2.doc.getMap<string>('bible').get('e1')!).images, JSON.parse(F2.doc.getMap<string>('beats').get('b1')!).image], [undefined, undefined]);
  eq('T1 split: e1 references in order, with the duplicate', JSON.parse(F2.doc.getMap<string>('bimg').get('e1')!), [imageAddress(I1), imageAddress(I2), imageAddress(I1)]);
  eq('T1 split: an item without images stays inline (no reference)', F2.doc.getMap('bimg').has('e3'), false);
  const f1 = new SyncEngine('follow');
  Y.applyUpdate(f1.doc, Y.encodeStateAsUpdate(F2.doc));
  eq('T1 phase 1 reads the same project', logical(f1.read(newProject())), logical(P));
  const f2 = splitEngine();
  Y.applyUpdate(f2.doc, Y.encodeStateAsUpdate(F2.doc));
  eq('T1 phase 2 reads the same project', logical(f2.read(newProject())), logical(P));
  eq('T15 workPrint input: projectEntries equal from split and inline documents', [...projectEntries(f1.read(newProject()))].join(), (() => {
    const o = new SyncEngine('inline');
    o.seed(P);
    return [...projectEntries(o.read(newProject()))].join();
  })());
}

// T3. Phase 1 on an inline document: never creates the split layout; the document is what the
// previous release writes for the same edit.
{
  const old = new OldEngine();
  old.seed(P);
  const f1 = new SyncEngine('follow');
  Y.applyUpdate(f1.doc, Y.encodeStateAsUpdate(old.doc));
  const o2 = new OldEngine();
  Y.applyUpdate(o2.doc, Y.encodeStateAsUpdate(old.doc));
  const p1 = f1.read(newProject());
  o2.read(newProject());
  const edited = withEntity(p1, 'e1', (e) => (e.description = 'nový popis'));
  f1.pushData(edited);
  o2.pushData(edited);
  eq('T3 phase 1: no bimg / beatimg / img', [keys(f1.doc, 'bimg'), keys(f1.doc, 'beatimg'), keys(f1.doc, 'img')], [[], [], []]);
  eq('T3 phase 1 writes the item exactly as the previous release', f1.doc.getMap('bible').get('e1'), o2.doc.getMap('bible').get('e1'));
}

// T4. The first push after loading writes nothing (inline document, split document; both phases).
for (const [name, src] of [['inline', (() => { const o = new OldEngine(); o.seed(P); return o.doc; })()], ['split', F2.doc]] as const) {
  for (const mode of ['follow', 'split'] as const) {
    const e = new SyncEngine(mode);
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(src));
    const p = e.read(newProject());
    // D-132: a document of an older app gets the join of the story lines once (aliases, f/rw – no image).
    const first = bytesOf(e.doc, () => e.pushData(p));
    eq(`T4 ${name} document, ${mode}: first push writes only the join of the lines, the next nothing`, [first < 300, e.writeLevel(), bytesOf(e.doc, () => e.pushData(e.read(p)))], [true, 5, 0]);
  }
}

// T5 / T21. Phase 2: editing a description, reordering images – a few bytes, no image data.
{
  const e = splitEngine();
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(F2.doc));
  const p = e.read(newProject());
  const d1 = bytesOf(e.doc, () => e.pushData(withEntity(p, 'e1', (x) => (x.description = 'jinak'))));
  const p2 = e.read(newProject());
  const d2 = bytesOf(e.doc, () => e.pushData(withEntity(p2, 'e1', (x) => (x.images = [x.images[1], x.images[0], x.images[2]]))));
  eq('T5 edit of a description with 3 × 300 kB images: < 5 kB', d1 < 5_000, true);
  eq('T21 reordering images: < 5 kB, order kept', [d2 < 5_000, ent(e.read(newProject()), 'e1').images.map(imageAddress)], [true, [I2, I1, I1].map(imageAddress)]);
  // Phase 1 on a split item: same – the item stays split, no image travels.
  const f1 = new SyncEngine('follow');
  Y.applyUpdate(f1.doc, Y.encodeStateAsUpdate(F2.doc));
  const q = f1.read(newProject());
  eq('T5 phase 1 edits a split item split: < 5 kB', bytesOf(f1.doc, () => f1.pushData(withEntity(q, 'e1', (x) => (x.description = 'f1')))) < 5_000, true);
  eq('T5 phase 1: the item stays split, images kept', [f1.doc.getMap('bimg').has('e1'), ent(f1.read(newProject()), 'e1').images.length], [true, 3]);
}

// T6 / T7. The old client and a split item: editing it keeps the images; an image it adds is joined
// (in order after the referenced ones), then converted by phase 2's next edit.
{
  const a = splitEngine();
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(F2.doc));
  a.read(newProject());
  const old = new OldEngine();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(F2.doc));
  const op = old.read(newProject());
  eq('T6 precondition: the old client sees the item without images', ent(op, 'e1').images, []);
  old.pushData(withEntity(op, 'e1', (x) => (x.description = 'starý')));
  sync(a, old);
  const r = a.read(newProject());
  eq('T6 old client edited the description: images kept', [ent(r, 'e1').description, ent(r, 'e1').images.length], ['starý', 3]);
  const op2 = old.read(newProject());
  old.pushData(withEntity(op2, 'e1', (x) => (x.images = [I4])));
  sync(a, old);
  const r2 = a.read(newProject());
  eq('T7 old client added an image: joined after the referenced ones', ent(r2, 'e1').images.map(imageAddress), [I1, I2, I1, I4].map(imageAddress));
  a.pushData(withEntity(r2, 'e1', (x) => (x.description = 'převedeno')));
  eq('T7 phase 2 edit converts: 4 references, the item without images', [JSON.parse(a.doc.getMap<string>('bimg').get('e1')!).length, JSON.parse(a.doc.getMap<string>('bible').get('e1')!).images], [4, undefined]);
}

// T11. The old client sets a beat's image inside the item: it wins over the reference.
{
  const a = splitEngine();
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(F2.doc));
  a.read(newProject());
  const old = new OldEngine();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(F2.doc));
  const op = old.read(newProject());
  const q = clone(op);
  beat(q, 'b1').image = I3;
  old.pushData(q);
  sync(a, old);
  eq('T11 the image the old client set wins', imageAddress(beat(a.read(newProject()), 'b1').image!), imageAddress(I3));
}

// T8. The old client deletes a split item: phase 2 removes its references and the images nobody
// else uses – an image another item uses stays.
{
  const p = project();
  ent(p, 'e2').images = [I3, I1]; // I1 also used by e1
  const a = splitEngine();
  a.seed(p);
  const old = new OldEngine();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(a.doc));
  const op = old.read(newProject());
  const q = clone(op);
  q.bible.entities = q.bible.entities.filter((e) => e.id !== 'e2');
  old.pushData(q);
  sync(a, old);
  const r = a.read(newProject());
  let now = 1_000_000;
  a.clock = () => now;
  a.pushData(r);
  eq('T8 references of the deleted item removed', a.doc.getMap('bimg').has('e2'), false);
  eq('T8 the unused image only marked at first (grace period)', [a.doc.getMap('img').has(imageAddress(I3)), a.doc.getMap('imggone').get(imageAddress(I3))], [true, now]);
  now += 23 * 3600_000;
  a.pushData(withEntity(a.read(newProject()), 'e1', (x) => (x.description = 'po 23 h')));
  eq('T8 still there before 24 h', a.doc.getMap('img').has(imageAddress(I3)), true);
  now += 3600_000;
  a.pushData(withEntity(a.read(newProject()), 'e1', (x) => (x.description = 'po 24 h')));
  eq('T8 its unused image removed, the shared one kept', [a.doc.getMap('img').has(imageAddress(I3)), a.doc.getMap('img').has(imageAddress(I1))], [false, true]);
  eq('T8 e1 still complete', ent(a.read(newProject()), 'e1').images.length, 3);
}

// T9. A removes the last reference to an image while B adds the same image to another item: the image
// survives with its data in both orders of delivery.
for (const order of ['AB', 'BA']) {
  const p = project();
  const a = splitEngine();
  a.seed(p);
  const b = splitEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = a.read(newProject());
  const pb = b.read(newProject());
  a.pushData(withEntity(pa, 'e2', (x) => (x.images = []))); // I3 unused for A → removed
  b.pushData(withEntity(pb, 'e3', (x) => (x.images = [I3])));
  if (order === 'AB') sync(a, b);
  else sync(b, a);
  for (const e of [a, b]) {
    const r = e.read(newProject());
    e.pushData(r);
  }
  sync(a, b);
  const ra = a.read(newProject());
  eq(`T9 ${order}: e3 has the image, data present`, [ent(ra, 'e3').images.map(imageAddress), validImage(imageAddress(I3), a.doc.getMap('img').get(imageAddress(I3)))], [[imageAddress(I3)], true]);
}

// T10. Two clients change the same beat's image at once: both end up with the same image; the loser's
// image is removed by the next phase-2 push.
{
  const a = splitEngine();
  a.seed(project());
  const b = splitEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = clone(a.read(newProject()));
  const pb = clone(b.read(newProject()));
  beat(pa, 'b1').image = I1;
  beat(pb, 'b1').image = I2;
  a.pushData(pa);
  b.pushData(pb);
  sync(a, b);
  const ra = a.read(newProject());
  const rb = b.read(newProject());
  eq('T10 both show the same image', imageAddress(beat(ra, 'b1').image!), imageAddress(beat(rb, 'b1').image!));
  a.pushData(ra);
  b.pushData(rb);
  sync(a, b);
  const win = imageAddress(beat(a.read(newProject()), 'b1').image!);
  const lose = win === imageAddress(I1) ? imageAddress(I2) : imageAddress(I1);
  eq('T10 the losing image is removed, the winner kept', [a.doc.getMap('img').has(lose) && !ent(a.read(newProject()), 'e1').images.map(imageAddress).includes(lose), a.doc.getMap('img').has(win)], [false, true]);
}

// T16. A deletes an item while B edits its description: the item survives with its images.
{
  const a = splitEngine();
  a.seed(project());
  const b = splitEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = clone(a.read(newProject()));
  const pb = b.read(newProject());
  pa.bible.entities = pa.bible.entities.filter((e) => e.id !== 'e2');
  a.pushData(pa); // marks I3 unused (removed only after the grace period)
  const qb = withEntity(pb, 'e2', (x) => (x.description = 'upraveno'));
  b.pushData(qb);
  sync(a, b);
  // Each reads against its open project (as the controller does): B still has I3 and writes it back.
  const ra0 = a.read(pa);
  const rb0 = b.read(qb);
  eq('T16 the image is still in the document (only marked)', [ent(rb0, 'e2').images.map(imageAddress), b.doc.getMap('imggone').has(imageAddress(I3))], [[imageAddress(I3)], true]);
  a.pushData(ra0);
  b.pushData(rb0);
  sync(a, b);
  const r = a.read(ra0);
  eq('T16 the edited item survives with its image', [ent(r, 'e2')?.description, ent(r, 'e2')?.images.map(imageAddress)], ['upraveno', [imageAddress(I3)]]);
  // Used again: the next push removes the mark – a later grace period never deletes it (D-084, G4b C6).
  a.clock = () => Date.now() + 48 * 3600_000;
  a.pushData(withEntity(r, 'e1', (x) => (x.description = 'později')));
  eq('T16 the mark goes, the image stays', [a.doc.getMap('imggone').has(imageAddress(I3)), a.doc.getMap('img').has(imageAddress(I3))], [false, true]);
}

// T12. A damaged image: taken from the local project (repair, written back); without it the reference
// stays unresolved – kept at its position by later edits, never deleted. Another schema is kept too.
{
  const a = splitEngine();
  a.seed(project());
  const h2 = imageAddress(I2);
  const damaged = splitEngine();
  Y.applyUpdate(damaged.doc, Y.encodeStateAsUpdate(a.doc));
  damaged.doc.getMap('img').set(h2, I3); // another image under I2's address
  // With the image in the local project: shown and written back.
  const r = damaged.read(project());
  eq('T12 damaged image: the local copy is used', ent(r, 'e1').images.map(imageAddress), [I1, I2, I1].map(imageAddress));
  eq('T12 repair pending', damaged.hasRepairs(), true);
  damaged.pushData(r);
  eq('T12 repaired in the document', damaged.doc.getMap('img').get(h2) === I2, true);
  // Without it: unresolved, not shown; an edit keeps the reference where it was.
  const c = splitEngine();
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  c.doc.getMap('img').delete(h2);
  c.doc.getMap('bimg').set('e2', JSON.stringify([imageAddress(I3), '2.budouci-schema']));
  const rc = c.read(newProject());
  eq('T12 unresolved: not shown', ent(rc, 'e1').images.map(imageAddress), [I1, I1].map(imageAddress));
  c.pushData(withEntity(rc, 'e1', (x) => (x.description = 'bez obrázku')));
  c.pushData(withEntity(c.read(newProject()), 'e2', (x) => (x.description = 'jiný')));
  eq('T12 the unresolved reference kept at its position', JSON.parse(c.doc.getMap<string>('bimg').get('e1')!), [imageAddress(I1), h2, imageAddress(I1)]);
  eq("T12 another schema's reference kept", JSON.parse(c.doc.getMap<string>('bimg').get('e2')!), [imageAddress(I3), '2.budouci-schema']);
}

// T13. Phase 1 never deletes an image (removing one from a split item only changes its references).
{
  const f1 = new SyncEngine('follow');
  Y.applyUpdate(f1.doc, Y.encodeStateAsUpdate(F2.doc));
  const before = keys(f1.doc, 'img').length;
  const p = f1.read(newProject());
  f1.pushData(withEntity(p, 'e2', (x) => (x.images = [])));
  const q = clone(f1.read(newProject()));
  q.bible.entities = q.bible.entities.filter((e) => e.id !== 'e1');
  f1.pushData(q);
  eq('T13 phase 1 deletes no image', keys(f1.doc, 'img').length, before);
  eq('T13 phase 1 deleted the item with its references', [f1.doc.getMap('bible').has('e1'), f1.doc.getMap('bimg').has('e1')], [false, false]);
}

// T14. Merges stay inline (never meet references) and give the same result as before.
{
  const local = withEntity(P, 'e1', (x) => (x.description = 'lokální'));
  const remote = withEntity(P, 'e2', (x) => (x.images = [I3, I4]));
  const m = merge3(P, local, remote);
  eq('T14 merge with images', [ent(m.project, 'e1').description, ent(m.project, 'e1').images.length, ent(m.project, 'e2').images.map(imageAddress)], ['lokální', 3, [I3, I4].map(imageAddress)]);
}

// T20. A peek changes nothing (no repair taken over, the next push still sees the last read state).
{
  const a = splitEngine();
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(F2.doc));
  a.read(newProject());
  a.doc.getMap('img').delete(imageAddress(I3));
  a.peek(project());
  eq('T20 peek takes over no repair', a.hasRepairs(), false);
}

// T17. Offline: an edit's update carries the item, its references and the new image together.
{
  const a = new SyncEngine('split'); // F2's document has the owner mark
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(F2.doc));
  const p = a.read(newProject());
  const ups: Uint8Array[] = [];
  const on = (u: Uint8Array) => ups.push(u);
  a.doc.on('update', on);
  a.pushData(withEntity(p, 'e3', (x) => (x.images = [I4])));
  a.doc.off('update', on);
  const other = new SyncEngine('follow');
  Y.applyUpdate(other.doc, Y.encodeStateAsUpdate(F2.doc));
  eq('T17 one update', ups.length, 1);
  Y.applyUpdate(other.doc, ups[0]);
  eq('T17 it alone brings the image to another client', ent(other.read(newProject()), 'e3').images.map(imageAddress), [imageAddress(I4)]);
}

// T22. Repeated references never multiply one image beyond the budget (security G4 Z1): the rest stays
// unresolved – not shown, kept by later edits, never deleted – and the read never throws.
{
  const big = image(1_000_000);
  const h = imageAddress(big);
  const a = new SyncEngine('follow');
  a.doc.getMap('img').set(h, big);
  for (let i = 0; i < 200; i++) {
    a.doc.getMap('bible').set(`x${i}`, JSON.stringify({ kind: 'character', name: `X${i}`, description: '', category: '', aliases: [], updatedAt: 1 }));
    a.doc.getMap('bimg').set(`x${i}`, JSON.stringify(Array(10).fill(h)));
  }
  let threw: unknown = null;
  let r: Project | null = null;
  try {
    r = a.read(newProject());
  } catch (e) {
    threw = e;
  }
  const joined = r ? r.bible.entities.reduce((n, e) => n + e.images.reduce((m, s) => m + s.length, 0), 0) : -1;
  eq('T22 read within the budget (first occurrence free), no exception', [threw, joined > 0 && joined <= MAX_JOIN_BYTES + big.length], [null, true]);
  eq('T22 references beyond it are not shown', joined < 2_000 * big.length, true);
  if (r) {
    const last = r.bible.entities.find((e) => e.id === 'x199')!;
    a.pushData(withEntity(r, 'x199', (x) => (x.description = 'upraveno')));
    eq('T22 an edit keeps the unshown references', [last.images.length, JSON.parse(a.doc.getMap<string>('bimg').get('x199')!).length], [0, 10]);
  }
  // Over the budget, an item the local project has with that image keeps it (nothing the user had
  // disappears from the open project nor from the owner's file; G4b C2).
  const mine = newProject();
  mine.bible.entities = [entity('x199', [big, big])];
  const r2 = a.read(normalizeProject(clone(mine)));
  eq('T22 beyond the budget the local item keeps its own images', r2.bible.entities.find((e) => e.id === 'x199')!.images.length, 2);
}

// T23. Many unresolved references: an edit stays linear (security G4 Z3); reinsert keeps positions.
{
  eq('T23 reinsert: positions, repeated unseen kept, one the user has not added again', reinsert(['a', 'b'], [{ pos: 0, h: 'x' }, { pos: 1, h: 'a' }, { pos: 2, h: 'y' }, { pos: 3, h: 'x' }, { pos: 9, h: 'z' }]), ['x', 'a', 'y', 'x', 'b', 'z']);
  const a = new SyncEngine('follow');
  const many = Array.from({ length: 100_000 }, (_, i) => `1.${i.toString(16).padStart(32, '0')}`);
  a.doc.getMap('bible').set('e9', JSON.stringify({ kind: 'character', name: 'E9', description: '', category: '', aliases: [], updatedAt: 1 }));
  a.doc.getMap('bimg').set('e9', JSON.stringify(many));
  const r = a.read(newProject());
  const t0 = Date.now();
  a.pushData(withEntity(r, 'e9', (x) => (x.description = 'rychle')));
  const ms = Date.now() - t0;
  eq('T23 100 000 unresolved references: edit in under 2 s, all kept in order', [ms < 2_000, a.doc.getMap<string>('bimg').get('e9') === JSON.stringify(many)], [true, true]);
}

// T24. A repair is written once per address and session: a collaborator deleting it again never makes
// this editor upload it again and again (security G4 Z5); it is still shown from the local copy.
{
  const a = splitEngine();
  a.seed(project());
  const h1 = imageAddress(I1);
  const b = new SyncEngine('follow');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  b.doc.getMap('img').delete(h1);
  const r1 = b.read(project());
  eq('T24 first time: repair pending', b.hasRepairs(), true);
  b.pushData(r1);
  eq('T24 written back', b.doc.getMap('img').get(h1) === I1, true);
  b.doc.getMap('img').delete(h1);
  const r2 = b.read(project());
  eq('T24 deleted again: shown, no second repair', [ent(r2, 'e1').images.map(imageAddress), b.hasRepairs()], [[I1, I2, I1].map(imageAddress), false]);
  b.pushData(r2);
  eq('T24 not written again', b.doc.getMap('img').has(h1), false);
}

// T25. Phase 2 converts only once the owner's version wrote to the project (layout/img, D-084): before,
// an owner with an earlier version would lose the images of converted items. Opening writes nothing.
{
  const e = new SyncEngine('split');
  e.seed(project());
  eq('T25 no owner mark: written inline (as phase 1)', [e.doc.getMap('bimg').size, e.doc.getMap('layout').has('img')], [0, false]);
  const owner = new SyncEngine('split');
  Y.applyUpdate(owner.doc, Y.encodeStateAsUpdate(e.doc));
  owner.ownerReady();
  const p0 = owner.read(project());
  let n = 0;
  owner.doc.on('update', () => n++);
  owner.pushData(p0);
  eq('T25 the owner opening: nothing written', [n, owner.doc.getMap('layout').has('img')], [0, false]);
  owner.pushData(withEntity(p0, 'e3', (x) => (x.description = 'vlastník')));
  eq('T25 the first owner write marks the layout', owner.doc.getMap('layout').get('img'), 1);
  const p1 = owner.read(project());
  owner.pushData(withEntity(p1, 'e1', (x) => (x.description = 'převedeno')));
  eq('T25 then items with images are converted', JSON.parse(owner.doc.getMap<string>('bimg').get('e1') ?? 'null'), [I1, I2, I1].map(imageAddress));
  const viewer = new SyncEngine('split');
  Y.applyUpdate(viewer.doc, Y.encodeStateAsUpdate(owner.doc));
  eq('T25 every version reads the same project', logical(viewer.read(newProject())).length, logical(owner.read(newProject())).length);
}

// T26. The only copy of an image inside a split item (an earlier version put it there) while its
// reference's image is missing: shown, and an edit stores it again – never dropped (G4b C7).
{
  const a = splitEngine();
  a.seed(project());
  const h = imageAddress(I3);
  a.doc.getMap('img').delete(h);
  const v = JSON.parse(a.doc.getMap<string>('bible').get('e2')!);
  a.doc.getMap('bible').set('e2', JSON.stringify({ ...v, images: [I3] }));
  const r = a.read(newProject());
  eq('T26 the inner copy is shown', ent(r, 'e2').images.map(imageAddress), [h]);
  a.pushData(withEntity(r, 'e2', (x) => (x.description = 'upraveno')));
  eq('T26 an edit stores it under its address again', a.doc.getMap('img').get(h) === I3, true);
}

// T27. A beat whose item holds text instead of an image (an earlier version, a hostile editor) never
// hides its valid split image – which phase 2 would then delete (G4b C1).
{
  const a = splitEngine();
  a.seed(project());
  const h = imageAddress(I4);
  const v = JSON.parse(a.doc.getMap<string>('beats').get('b1')!);
  a.doc.getMap('beats').set('b1', JSON.stringify({ ...v, image: 'https://x.example/a.png' }));
  const r = a.read(newProject());
  eq('T27 the split image is shown', imageAddress(beat(r, 'b1').image ?? ''), h);
  a.clock = () => Date.now() + 48 * 3600_000;
  a.pushData(JSON.parse(JSON.stringify({ ...r, beatBoard: { ...r.beatBoard, beats: r.beatBoard.beats.map((b) => (b.id === 'b1' ? { ...b, start: b.start + 1 } : b)) } })));
  a.pushData(a.read(newProject()));
  eq('T27 moving the beat keeps it', [a.doc.getMap('img').get(h) === I4, a.doc.getMap<string>('beatimg').get('b1')], [true, JSON.stringify(h)]);
}

// T28. Unique images never count against the budget (their bytes are in the document): a project with
// more than MAX_JOIN_BYTES of different images shows them all (G4b C2).
{
  const a = splitEngine();
  const base = image(1_000_000);
  const n = Math.ceil(MAX_JOIN_BYTES / 1_000_000) + 4;
  for (let i = 0; i < n; i++) {
    const s = base + i.toString(36);
    const h = imageAddress(s);
    a.doc.getMap('img').set(h, s);
    a.doc.getMap('bible').set(`u${i}`, JSON.stringify({ kind: 'character', name: `U${i}`, description: '', category: '', aliases: [], updatedAt: 1 }));
    a.doc.getMap('bimg').set(`u${i}`, JSON.stringify([h]));
  }
  const r = a.read(newProject());
  eq('T28 every unique image shown', r.bible.entities.filter((e) => e.images.length === 1).length, n);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
