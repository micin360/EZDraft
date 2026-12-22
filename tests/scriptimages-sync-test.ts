// Image paragraphs in the shared document (#359, D-177): the element carries only the reference (`img`), the
// picture is once in `img/<address>` (D-084) – written in the same update as an inserted paragraph, never sent
// again for a caption edit, read back into the project, repaired from the local copy, never removed while a
// paragraph shows it, removed after the grace period once nothing shows it.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { GONE_MAP, IMG_GRACE_MS, IMG_MAP, imageAddress } from '../src/cloud/doclayout';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { keptImages, type BlockImage } from '../src/scriptimages';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 400)}\n     exp ${JSON.stringify(b)?.slice(0, 400)}`}`);
};

let seed = 23;
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const pic = (n = 200_000) => {
  let s = 'data:image/jpeg;base64,';
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    s += B64[seed & 63];
  }
  return s;
};
const P1 = pic();
const P2 = pic();
const H1 = imageAddress(P1);
const H2 = imageAddress(P2);
const ref = (src: string, size?: 50): BlockImage => ({ src, w: 1600, h: 900, ...(size ? { size } : {}) });
const blk = (id: string, type: Block['type'], text: string, img?: BlockImage): Block => ({ id, type, text, ...(img ? { img } : {}) });
const project = (blocks: Block[], images?: Record<string, string>): Project => {
  const p = newProject(blocks);
  if (images) p.scriptImages = images;
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const sync = (...ds: { doc: Y.Doc }[]) => {
  for (const a of ds) for (const b of ds) if (a !== b) Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)));
};
const bytesOf = (d: Y.Doc, fn: () => void) => {
  let n = 0;
  let k = 0;
  const on = (u: Uint8Array) => {
    n += u.length;
    k++;
  };
  d.on('update', on);
  fn();
  d.off('update', on);
  return { bytes: n, updates: k };
};
/** A phase-2 engine of a project whose owner runs this version (D-084: the cleanup runs). */
const splitEngine = () => {
  const e = new SyncEngine('split');
  e.doc.getMap('layout').set('img', 1);
  return e;
};

const P = project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('i', 'image', 'Mapa', ref(H1)), blk('a', 'action', 'Text')], { [H1]: P1 });

// ---- seed and read
{
  const a = new SyncEngine('split');
  a.seed(P);
  const m = a.blocks.get(1) as Y.Map<unknown>;
  eq('seed: the element carries the reference only, the picture once in img/<address>', [typeof m.get('img'), String(m.get('img')).includes('data:'), a.doc.getMap(IMG_MAP).get(H1) === P1], ['string', false, true]);
  const b = new SyncEngine('split');
  sync(a, b);
  const r = b.read(project([blk('x', 'action', '')]));
  eq('a collaborator reads the image paragraph and its picture', [r.blocks.map((x) => [x.type, x.text, x.img?.src]), Object.keys(r.scriptImages ?? {})], [[['scene', 'INT. DŮM - DEN', undefined], ['image', 'Mapa', H1], ['action', 'Text', undefined]], [H1]]);
}

// ---- inserting, editing the caption, the width
{
  const a = new SyncEngine('split');
  a.seed(project([blk('s', 'scene', 'INT. DŮM - DEN'), blk('a', 'action', 'Text')]));
  const base = a.read(project([blk('x', 'action', '')]));
  // The picture as the view gives it: in the project's map (the session's copy is filled by keptImages / inserts).
  const withPic = [base.blocks[0], blk('i', 'image', '', ref(H2)), base.blocks[1]];
  const ins = bytesOf(a.doc, () => {
    a.pushBlocks(withPic);
    a.pushData({ ...base, blocks: withPic, scriptImages: { [H2]: P2 } });
  });
  eq('an inserted paragraph: its picture written (in the document)', a.doc.getMap(IMG_MAP).get(H2) === P2, true);
  eq('… sent once (about its size)', ins.bytes > P2.length && ins.bytes < P2.length * 1.1, true);
  a.read(base);
  const cap = bytesOf(a.doc, () => a.pushBlocks([withPic[0], { ...withPic[1], text: 'Mapa okolí' }, withPic[2]]));
  eq('a caption edited: the picture is not sent again', [cap.updates, cap.bytes < 1000], [1, true]);
  const size = bytesOf(a.doc, () => a.pushBlocks([withPic[0], { ...withPic[1], text: 'Mapa okolí', img: ref(H2, 50) }, withPic[2]]));
  const r = a.read(base);
  eq('the width changed: one small update, read back', [size.bytes < 1000, r.blocks[1].img?.size], [true, 50]);
}

// ---- the picture in the same update as the paragraph (the session's copy, D-084 order)
{
  const a = new SyncEngine('split');
  a.seed(project([blk('a', 'action', 'Text')]));
  const base = a.read(project([blk('x', 'action', '')]));
  // An inserted picture is in the session's copy (scriptimageview remembers it) – the paragraph's push takes it along.
  const P3 = pic(5000);
  const H3 = imageAddress(P3);
  // keptImages remembers what it keeps: as the app does (currentProject) before the push.
  keptImages([blk('i', 'image', '', ref(H3))], { [H3]: P3 });
  const peer = new SyncEngine('split');
  sync(a, peer);
  const updates: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array) => updates.push(u));
  a.pushBlocks([base.blocks[0], blk('i', 'image', '', ref(H3))]);
  eq('pushBlocks alone: the reference and the picture in one update', updates.length, 1);
  Y.applyUpdate(peer.doc, updates[0]);
  eq('… a collaborator gets both at once', [peer.doc.getMap(IMG_MAP).get(H3) === P3, peer.read(base).blocks[1].img?.src], [true, H3]);
}

// ---- the cleanup (phase 2): never while a paragraph shows it, after the grace once none does
{
  const owner = splitEngine();
  let now = 1_000_000;
  owner.clock = () => now;
  owner.seed(P);
  const base = owner.read(P);
  // Something else changes (a title): the cleanup runs, the shown picture stays.
  owner.pushData({ ...base, meta: { ...base.meta, title: 'A' } });
  now += IMG_GRACE_MS * 2;
  owner.read(base);
  owner.pushData({ ...base, meta: { ...base.meta, title: 'B' } });
  eq('a picture a paragraph shows is never cleaned up', [owner.doc.getMap(IMG_MAP).has(H1), owner.doc.getMap(GONE_MAP).has(H1)], [true, false]);
  // The paragraph removed (the project no longer holds the picture – currentProject keeps only shown ones).
  const without = { ...base, blocks: base.blocks.filter((b) => b.id !== 'i'), scriptImages: undefined, meta: { ...base.meta, title: 'C' } };
  owner.pushBlocks(without.blocks);
  owner.read(without); // the next read sees it unused (D-084: candidates come from reads)
  owner.pushData(without);
  eq('… removed: first only marked', [owner.doc.getMap(IMG_MAP).has(H1), owner.doc.getMap(GONE_MAP).has(H1)], [true, true]);
  now += IMG_GRACE_MS + 1;
  owner.read(without);
  owner.pushData({ ...without, meta: { ...without.meta, title: 'D' } });
  eq('… removed after the grace period', owner.doc.getMap(IMG_MAP).has(H1), false);
  // Zpět brings the paragraph back: its picture is written again (the session's copy).
  const back = { ...without, blocks: base.blocks, scriptImages: { [H1]: P1 } };
  owner.read(without);
  owner.pushBlocks(back.blocks);
  owner.pushData(back);
  eq('… brought back by Zpět: the picture is there again, unmarked', [owner.doc.getMap(IMG_MAP).get(H1) === P1, owner.doc.getMap(GONE_MAP).has(H1)], [true, false]);
}

// ---- a picture missing in the document: repaired from the local copy, a broken one never used
{
  const a = new SyncEngine('split');
  a.seed(P);
  a.doc.getMap(IMG_MAP).delete(H1);
  const r = a.read(P);
  eq('read: a picture the document lacks comes from the open project', r.scriptImages?.[H1] === P1, true);
  a.pushData(r);
  eq('… and is written back', a.doc.getMap(IMG_MAP).get(H1) === P1, true);
  const b = new SyncEngine('split');
  b.seed(P);
  b.doc.getMap(IMG_MAP).set(H1, P2); // another picture under the address
  const other = project([blk('x', 'action', '')]);
  const got = b.read(other).scriptImages?.[H1];
  eq('a picture whose content does not give its address is never used (this window\'s own copy is)', [got === P2, got === P1], [false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
