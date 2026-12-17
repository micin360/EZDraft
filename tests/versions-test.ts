// Versions kept on this device (#176, D-121): writing, the same content, images once, accounts, pruning,
// deleting only the row seen, naming, moving with the project, a full storage, damaged rows.
import './offline-setup';
import { db } from '../src/local/db';
import {
  addVersion,
  AUTO_MAX,
  deleteVersion,
  listVersions,
  moveVersions,
  nameVersion,
  prepare,
  pruneAuto,
  readVersion,
  restoreImages,
  VIMG,
  VINF,
  type AddVersion,
} from '../src/local/versions';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const keys = async (prefix: string) => (await db.docs.where('key').startsWith(prefix).primaryKeys()) as string[];

const H = 3600_000;
const T = 1765800000000;
const IMG = 'data:image/png;base64,' + 'A'.repeat(4000);
const IMG2 = 'data:image/png;base64,' + 'B'.repeat(4000);
const project = (text: string, img = IMG, rev = 1) => JSON.stringify({ format: 'aidraft', rev: { updatedAt: rev, version: rev }, blocks: [{ id: 'a', type: 'action', text }], bible: { entries: [{ images: [img, 'data:image/png;base64,small'] }] } });
const add = (o: Partial<AddVersion> & { content: string }, at = T) =>
  addVersion({ proj: 'local:C:/p.aidraft.json', title: 'P', name: '', kind: 'auto', reason: 'hourly', stats: { pages: 1, scenes: 2, words: 3 }, owner: null, ...o }, at);

async function main() {
  // ---- prepare / restore
  {
    const p = await prepare(project('x'));
    eq('big images go to their own rows, small ones stay', [p.images.size, p.body.includes('ezver-img:'), p.body.includes('small')], [1, true, true]);
    eq('restored body equals the original', restoreImages(p.body, p.images), project('x'));
    const q = await prepare(project('x', IMG, 99));
    eq('the print ignores the save stamp', q.fp, p.fp);
    eq('a different text: a different print', (await prepare(project('y'))).fp === p.fp, false);
    eq('a reference without its image stays as it is', JSON.parse(restoreImages(p.body, new Map())).bible.entries[0].images[0].startsWith('ezver-img:'), true);
  }

  // ---- add, the same content, read back
  {
    await db.docs.clear();
    const r1 = await add({ content: project('one') });
    eq('an automatic version is kept', r1.kind, 'added');
    eq('the same content again: not kept', (await add({ content: project('one', IMG, 5) }, T + H)).kind, 'same');
    const r2 = await add({ content: project('two') }, T + 2 * H);
    eq('another content: kept', r2.kind, 'added');
    const named = await add({ content: project('two'), kind: 'named', name: 'Draft 2', reason: 'manual' }, T + 3 * H);
    eq('a named version is kept even with the same content', named.kind, 'added');
    eq('one image row for all versions', (await keys(VIMG)).length, 1);
    const list = await listVersions(null, 'local:C:/p.aidraft.json');
    eq('listed newest first', list.map((v) => v.name || v.kind), ['Draft 2', 'auto', 'auto']);
    eq('stats kept', [list[0].pages, list[0].scenes, list[0].words], [1, 2, 3]);
    if (r1.kind === 'added') eq('read back byte for byte', await readVersion(r1.key, null), project('one'));
    const row = await db.docs.get(r1.kind === 'added' ? r1.key : '');
    eq('stored compressed', [row?.version, row?.state instanceof Uint8Array, row?.content], ['gzip', true, undefined]);
    eq('unknown key: null', await readVersion('ver:~:nope', null), null);
  }

  // ---- accounts
  {
    await db.docs.clear();
    const a = await add({ content: project('a'), owner: 'uidA', proj: 'drive:F1' });
    await add({ content: project('local'), proj: 'drive:F1' }, T + 1);
    eq('account A sees its own and everybody’s', (await listVersions('uidA', 'drive:F1')).length, 2);
    eq('account B sees only everybody’s', (await listVersions('uidB', 'drive:F1')).length, 1);
    eq('no sign-in sees only everybody’s', (await listVersions(null)).length, 1);
    if (a.kind === 'added') {
      eq('B cannot read A’s version', await readVersion(a.key, 'uidB'), null);
      const seen = (await listVersions('uidA')).find((v) => v.key === a.key)!.updatedAt;
      eq('B cannot delete A’s version', await deleteVersion(a.key, seen, 'uidB'), 'gone');
      eq('B cannot name A’s version', await nameVersion(a.key, seen, 'x', 'uidB'), 'gone');
    }
  }

  // ---- deleting and naming only the row seen; images go with the last version
  {
    await db.docs.clear();
    const r1 = await add({ content: project('one', IMG) });
    const r2 = await add({ content: project('two', IMG2) }, T + H);
    const r3 = await add({ content: project('three', IMG2) }, T + 2 * H);
    if (r1.kind !== 'added' || r2.kind !== 'added' || r3.kind !== 'added') throw new Error('not added');
    eq('two image rows', (await keys(VIMG)).length, 2);
    const seen = (k: string) => listVersions(null).then((l) => l.find((v) => v.key === k)!.updatedAt);
    const s1 = await seen(r1.key);
    eq('named', await nameVersion(r1.key, s1, 'První', null, T + 5), 'done');
    eq('a stale view cannot delete', await deleteVersion(r1.key, s1, null), 'changed');
    eq('… nor rename', await nameVersion(r1.key, s1, 'x', null), 'changed');
    const named = (await listVersions(null)).find((v) => v.key === r1.key)!;
    eq('named version is kind named', [named.kind, named.name], ['named', 'První']);
    eq('deleted with the row seen', await deleteVersion(r1.key, named.updatedAt, null), 'done');
    eq('its own image went', (await keys(VIMG)).map((k) => k.length > VIMG.length), [true]);
    eq('deleted again: gone', await deleteVersion(r1.key, named.updatedAt, null), 'gone');
    eq('a shared image stays while a version uses it', [await deleteVersion(r2.key, await seen(r2.key), null), (await keys(VIMG)).length], ['done', 1]);
    eq('the remaining version reads with its image', (await readVersion(r3.key, null))?.includes(IMG2), true);
    eq('the last one takes the image with it', [await deleteVersion(r3.key, await seen(r3.key), null), (await keys(VIMG)).length, (await keys(VINF)).length], ['done', 0, 0]);
  }

  // ---- pruning (pure)
  {
    const D = 24 * H;
    const now = T + 100 * D;
    const v = (key: string, at: number) => ({ key, at });
    eq('all of the last day kept', pruneAuto([v('a', now - H), v('b', now - 2 * H), v('c', now - 23 * H)], now), []);
    const days = pruneAuto([v('a', now - 2 * D), v('b', now - 2 * D - H), v('c', now - 3 * D)], now);
    eq('one per older day', days, ['b']);
    eq('older than 30 days go', pruneAuto([v('a', now - 31 * D), v('b', now - H)], now), ['a']);
    const many = Array.from({ length: AUTO_MAX + 5 }, (_, i) => v(`k${i}`, now - i * 60_000));
    eq('at most the limit', pruneAuto(many, now), ['k60', 'k61', 'k62', 'k63', 'k64']);
  }

  // ---- pruning when adding: named never
  {
    await db.docs.clear();
    const D = 24 * H;
    await add({ content: project('old named'), kind: 'named', name: 'Keep', reason: 'manual' }, T);
    await add({ content: project('old auto') }, T + 1);
    await add({ content: project('new auto') }, T + 40 * D);
    eq('an old automatic version pruned, the named one kept', (await listVersions(null)).map((v) => v.name || v.kind), ['auto', 'Keep']);
    // Another project's versions are not touched.
    await add({ content: project('other'), proj: 'local:C:/q.aidraft.json' }, T);
    await add({ content: project('x2') }, T + 41 * D);
    eq('another project’s old version is not pruned by this one', (await listVersions(null, 'local:C:/q.aidraft.json')).length, 1);
  }

  // ---- moving with the project
  {
    eq('versions follow a rename', await moveVersions('local:C:/q.aidraft.json', 'local:C:/r.aidraft.json'), 1);
    eq('found under the new name', [(await listVersions(null, 'local:C:/q.aidraft.json')).length, (await listVersions(null, 'local:C:/r.aidraft.json')).length], [0, 1]);
  }

  // ---- full storage: automatic versions pause, named are still kept
  {
    await db.docs.clear();
    Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: { estimate: async () => ({ usage: 90, quota: 100 }) } });
    eq('nearly full: no automatic version', (await add({ content: project('f') })).kind, 'full');
    eq('nearly full: a named version still kept', (await add({ content: project('f'), kind: 'named', name: 'N', reason: 'manual' })).kind, 'added');
    Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: undefined });
  }

  // ---- damaged rows and input
  {
    await db.docs.clear();
    eq('not JSON: failed, nothing stored', [(await add({ content: '{broken' })).kind, (await keys('v')).length], ['failed', 0]);
    await db.docs.put({ key: VINF + 'ver:~:bad', info: 'nonsense', updatedAt: 1 });
    await db.docs.put({ key: VINF + 'ver:~:bad2', info: { proj: 1 }, updatedAt: 1 });
    eq('damaged descriptions are skipped', (await listVersions(null)).length, 0);
    await db.docs.put({ key: VINF + 'ver:~:x', info: { proj: 'p', at: 1, owner: null, imgs: [] }, updatedAt: 1 });
    eq('a description without content reads as null', await readVersion('ver:~:x', null), null);
  }
}

main()
  .catch((e) => {
    fails++;
    console.log('FAIL crashed', e);
  })
  .finally(() => {
    console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
    process.exit(fails ? 1 : 0);
  });
