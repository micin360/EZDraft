// Copies kept on this device only (#115, #35, D-097): keys, never writing over, who sees them, deleting.
import './offline-setup';
import { copyConflictId, valueHash } from '../src/conflicts';
import { db, resetPersistenceForTests } from '../src/local/db';
import {
  addProjectCopy,
  copiesForRecords,
  deleteDeviceCopy,
  imageCopyKey,
  legacyCopyOwners,
  listDeviceCopies,
  META,
  parseCopyKey,
  projectCopyKey,
  putImageCopies,
  readDeviceCopy,
} from '../src/local/devicecopies';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const row = (k: string) => db.docs.get(k);
const keys = async (prefix: string) => (await db.docs.where('key').startsWith(prefix).primaryKeys()) as string[];
const clear = async () => db.docs.clear();

// navigator.storage.persist spy (absent in Node).
let persistCalls: { key: string; seen: boolean }[] = [];
let lastKey = '';
const nav = globalThis.navigator as unknown as { storage?: unknown };
const setPersist = (impl: (() => Promise<boolean>) | undefined) => {
  Object.defineProperty(globalThis.navigator, 'storage', {
    configurable: true,
    value: impl
      ? {
          persisted: async () => false,
          persist: async () => {
            persistCalls.push({ key: lastKey, seen: !!(await row(lastKey)) });
            return impl();
          },
        }
      : undefined,
  });
  resetPersistenceForTests();
};
void nav;

const T = 1765800000000;
const P = (title: string, extra: Record<string, unknown> = {}) => JSON.stringify({ title, blocks: [], ...extra });

async function run() {
  // ---------------------------------------------------------------- keys
  eq('new project key', projectCopyKey('u1', 'p1', T), `ccopy:u1:p1:${T.toString(36)}`);
  eq('no account, no project', projectCopyKey(null, null, T), `ccopy:~:local:${T.toString(36)}`);
  eq('parse: old key with a pid', parseCopyKey('ccopy:p1:abc'), { kind: 'project', legacy: true, pid: 'p1' });
  eq('parse: old local', parseCopyKey('ccopy:local:abc'), { kind: 'project', legacy: true, pid: null });
  eq('parse: new', [parseCopyKey('ccopy:u1:p1:abc'), parseCopyKey('ccopy:~:local:abc-x2')], [
    { kind: 'project', legacy: false, uid: 'u1', pid: 'p1' },
    { kind: 'project', legacy: false, uid: null, pid: null },
  ]);
  // An old key whose pid held ':' must never give an account (security N4).
  eq('parse: odd old key = no owner, no project', parseCopyKey('ccopy:a:b:c:d'), { kind: 'project', legacy: true, pid: null });
  eq('parse: images', [parseCopyKey('cimg:mcabc'), parseCopyKey('cimg:mcabc:h1')], [
    { kind: 'image', legacy: true, rec: 'mcabc' },
    { kind: 'image', legacy: false, rec: 'mcabc', hash: 'h1' },
  ]);
  eq('parse: other keys', [parseCopyKey('y:u1:p1'), parseCopyKey('cimg:a:b:c')], [null, null]);
  eq('legacy owner order', [
    legacyCopyOwners('p1', ['u2', 'u1', 'u2'], 'u9', 'u3'),
    legacyCopyOwners('p1', [], 'u9', 'u3'),
    legacyCopyOwners(null, ['u1'], null, 'u3'),
    legacyCopyOwners(null, [], null, null),
  ], [['u1', 'u2'], ['u9'], ['u3'], null]);

  // ---------------------------------------------------------------- D1–D8 project copies
  await clear();
  persistCalls = [];
  setPersist(async () => true);
  lastKey = projectCopyKey('u1', 'p1', T);
  const k1 = await addProjectCopy({ uid: 'u1', pid: 'p1', title: 'Film (konflikt)', content: P('A'), rec: 'mcr1' }, T);
  const r1 = await row(k1 ?? '');
  eq('D1 key, content and description', [k1, r1?.content, r1?.version, r1?.info], [lastKey, P('A'), 'Film (konflikt)', { title: 'Film (konflikt)', pid: 'p1', at: T, rec: 'mcr1' }]);
  eq('D1 description row', (await row(META + k1))?.info, { kind: 'project', title: 'Film (konflikt)', at: T, size: P('A').length, owners: ['u1'], pid: 'p1', rec: 'mcr1' });
  eq('D7 persistence asked once, after the row existed', persistCalls, [{ key: lastKey, seen: true }]);

  const k2 = await addProjectCopy({ uid: null, pid: null, title: 'Lokální', content: P('L') }, T);
  eq('D2 no account / no project', k2, `ccopy:~:local:${T.toString(36)}`);

  // D3 a clash in the same millisecond: the existing row is untouched, the new one gets a suffix.
  await db.docs.put({ key: projectCopyKey('u1', 'p3', T), content: 'OLD', updatedAt: 5 });
  const k3 = await addProjectCopy({ uid: 'u1', pid: 'p3', title: 'Nová', content: P('N') }, T);
  const old3 = await row(projectCopyKey('u1', 'p3', T));
  eq('D3 existing row kept as it was', [old3?.content, old3?.updatedAt], ['OLD', 5]);
  eq('D3 new copy under a suffixed key', [k3 !== projectCopyKey('u1', 'p3', T), k3?.startsWith(projectCopyKey('u1', 'p3', T) + '-'), (await row(k3 ?? ''))?.content], [true, true, P('N')]);

  // D4 three copies at once in the same ms.
  const many = await Promise.all(['x', 'y', 'z'].map((t) => addProjectCopy({ uid: 'u1', pid: 'p4', title: t, content: P(t) }, T)));
  const manyRows = await Promise.all(many.map((k) => row(k ?? '')));
  eq('D4 three keys, each with its own content', [new Set(many).size, manyRows.map((r) => r?.content)], [3, [P('x'), P('y'), P('z')]]);

  // D6 storage full: nothing stored, no persistence asked.
  persistCalls = [];
  setPersist(async () => true);
  const origAdd = db.docs.add.bind(db.docs);
  (db.docs as unknown as { add: unknown }).add = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
  const k6 = await addProjectCopy({ uid: 'u1', pid: 'p6', title: 'Plno', content: P('F') }, T + 6);
  (db.docs as unknown as { add: unknown }).add = origAdd;
  eq('D6 full storage: null, no row, no persist', [k6, (await keys('ccopy:u1:p6:')).length, persistCalls.length], [null, 0, 0]);

  // D5 the key always taken: gives up (no endless retry).
  (db.docs as unknown as { add: unknown }).add = () => Promise.reject(Object.assign(new Error('taken'), { name: 'ConstraintError' }));
  const started = Date.now();
  const k5 = await addProjectCopy({ uid: 'u1', pid: 'p5', title: 'X', content: P('X') }, T);
  (db.docs as unknown as { add: unknown }).add = origAdd;
  eq('D5 key always taken: null within a second', [k5, Date.now() - started < 1000], [null, true]);

  // D8 persist that never settles / rejects / is missing: saving still ends.
  for (const [name, impl] of [
    ['never settles', () => new Promise<boolean>(() => undefined)],
    ['rejects', () => Promise.reject(new Error('no'))],
    ['missing', undefined],
  ] as const) {
    setPersist(impl as (() => Promise<boolean>) | undefined);
    const t0 = Date.now();
    const k = await addProjectCopy({ uid: 'u1', pid: 'p8', title: name, content: P(name) }, T + 8 + name.length);
    eq(`D8 persist ${name}: stored, not waited for`, [!!k && !!(await row(k)), Date.now() - t0 < 200], [true, true]);
  }
  setPersist(async () => true);

  // ---------------------------------------------------------------- D10–D15 who sees what
  await clear();
  localStorage.removeItem('aidraft.cloud.legacyUid');
  await addProjectCopy({ uid: 'u1', pid: 'p1', title: 'A1', content: P('a1') }, T + 1);
  await addProjectCopy({ uid: 'u2', pid: 'p1', title: 'B1', content: P('b1') }, T + 2);
  await addProjectCopy({ uid: 'u10', pid: 'p1', title: 'U10', content: P('u10') }, T + 3);
  await addProjectCopy({ uid: null, pid: null, title: 'Všem', content: P('all') }, T + 4);
  const titles = async (v: string | null) => (await listDeviceCopies(v)).map((c) => c.title);
  eq('D10 account u1: its own + everyone\'s', await titles('u1'), ['Všem', 'A1']);
  eq('D10 account u2', await titles('u2'), ['Všem', 'B1']);
  eq('D11 u1 never sees u10', (await titles('u1')).includes('U10'), false);
  eq('no sign-in: only everyone\'s', await titles(null), ['Všem']);

  // D12 an earlier version's copy: the account that knows the project here.
  await clear();
  localStorage.setItem('aidraft.cloud.legacyUid', 'u2');
  await db.docs.put({ key: 'share:u1:p7', content: '{}', updatedAt: 1 });
  await db.docs.put({ key: 'ccopy:p7:abc', content: P('old7'), version: 'Starý (konflikt)', updatedAt: 70 });
  eq('D12 known by u1 (share row): u1 sees it, u2 not', [await titles('u1'), await titles('u2')], [['Starý (konflikt)'], []]);
  eq('D12 its owner was stored once', (await row(META + 'ccopy:p7:abc'))?.info, {
    kind: 'project',
    title: 'Starý (konflikt)',
    at: 70,
    size: P('old7').length,
    owners: ['u1'],
    pid: 'p7',
    rec: copyConflictId('shared', 'p7', valueHash(P('old7'))),
    legacy: true,
  });
  // The owner never changes later (sharing ended: the share row forgotten).
  await db.docs.delete('share:u1:p7');
  eq('D12 owner kept after the sharing ended', [await titles('u1'), await titles('u2')], [['Starý (konflikt)'], []]);

  await clear();
  await db.docs.put({ key: 'y:u1:p8', state: new Uint8Array([1]), updatedAt: 1 });
  await db.docs.put({ key: 'ccopy:p8:abc', content: P('old8'), updatedAt: 80 });
  eq('D12 known by u1 (local copy row)', [(await titles('u1')).length, (await titles('u2')).length], [1, 0]);

  // D13 nobody knows the project: the owner of the earlier data.
  await clear();
  localStorage.setItem('aidraft.cloud.legacyUid', 'u2');
  await db.docs.put({ key: 'ccopy:p9:abc', content: P('old9'), updatedAt: 90 });
  eq('D13 the earlier data\'s owner sees it, u1 not', [(await titles('u1')).length, (await titles('u2')).length], [0, 1]);

  // D14 no owner known: the signed-in account; without sign-in everyone.
  await clear();
  localStorage.removeItem('aidraft.cloud.legacyUid');
  await db.docs.put({ key: 'ccopy:local:abc', content: P('oldL'), updatedAt: 100 });
  eq('D14 decided for the signed-in account (u1)', [(await titles('u1')).length, (await titles('u2')).length], [1, 0]);
  await clear();
  await db.docs.put({ key: 'ccopy:local:abd', content: P('oldN'), updatedAt: 101 });
  eq('D14 nobody signed in: shown to everyone', [(await titles(null)).length, (await titles('u2')).length], [1, 1]);

  // D15 no migration: the earlier rows keep key and content.
  eq('D15 old row unchanged', [(await row('ccopy:local:abd'))?.content, (await row('ccopy:local:abd'))?.updatedAt], [P('oldN'), 101]);
  eq('D15 only a description row was added', (await keys('')).sort(), ['ccopy:local:abd', META + 'ccopy:local:abd']);

  // A description without its content is never shown.
  await clear();
  await db.docs.put({ key: META + 'ccopy:u1:p1:zz', info: { kind: 'project', title: 'Sirotek', at: 1, size: 1, owners: ['u1'] }, updatedAt: 1 });
  eq('a description without content is not listed', await titles('u1'), []);

  // ---------------------------------------------------------------- D16 reading
  await clear();
  const kr = await addProjectCopy({ uid: 'u1', pid: 'p1', title: 'Čti', content: P('r', { share: { pid: 'p1' } }) }, T);
  eq('D16 read by its account', (await readDeviceCopy(kr!, 'u1'))?.content, P('r', { share: { pid: 'p1' } }));
  eq('D16 not by another account', await readDeviceCopy(kr!, 'u2'), null);
  eq('D16 missing row = null', await readDeviceCopy('ccopy:u1:p1:nope', 'u1'), null);

  // ---------------------------------------------------------------- D17–D19 deleting
  const kd = await addProjectCopy({ uid: 'u1', pid: 'p1', title: 'Smaž', content: P('d') }, T + 50);
  const at = (await row(kd!))!.updatedAt;
  eq('D19 another account may not delete', await deleteDeviceCopy(kd!, at, 'u2'), 'denied');
  eq('D17 a different version is not deleted', await deleteDeviceCopy(kd!, at + 1, 'u1'), 'changed');
  eq('D17 …and stays as it was', (await row(kd!))?.content, P('d'));
  // D18 another window rewrote it after this one listed it.
  await db.docs.update(kd!, { content: P('d2'), updatedAt: at + 7 });
  eq('D18 rewritten meanwhile: not deleted', [await deleteDeviceCopy(kd!, at, 'u1'), (await row(kd!))?.content], ['changed', P('d2')]);
  eq('D17 the shown version is deleted with its description', [await deleteDeviceCopy(kd!, at + 7, 'u1'), await row(kd!), await row(META + kd!)], ['deleted', undefined, undefined]);
  eq('D17 already gone', await deleteDeviceCopy(kd!, at + 7, 'u1'), 'gone');
  eq('a key that is no copy is never deleted', await deleteDeviceCopy('y:u1:p1', 0, 'u1'), 'denied');
  // G4 Z4: an old row rewritten by an earlier version (`put`, a new time) after it was described:
  // the list shows the content's time, so deleting what is shown works (never "changed" for ever).
  await db.docs.put({ key: 'cimg:mcold', content: 'data:image/png;base64,AAAA', info: { rec: 'mcold', at: T }, updatedAt: T + 1 });
  await listDeviceCopies(null);
  await db.docs.put({ key: 'cimg:mcold', content: 'data:image/png;base64,BBBB', info: { rec: 'mcold', at: T }, updatedAt: T + 9 });
  const shown = (await listDeviceCopies(null)).find((d) => d.key === 'cimg:mcold');
  eq('Z4 an old row rewritten: listed with its own time, deleted when shown', [shown?.updatedAt, await deleteDeviceCopy('cimg:mcold', shown!.updatedAt, null)], [T + 9, 'deleted']);

  // ---------------------------------------------------------------- D20–D25 images
  await clear();
  persistCalls = [];
  setPersist(async () => true);
  const place = { col: 'beats', item: 'k1', field: 'image' };
  const IMG = 'data:image/png;base64,AAAA';
  lastKey = imageCopyKey('mcimg1', IMG);
  await putImageCopies([{ rec: 'mcimg1', value: IMG, place, keptHash: 'kh', loc: 'drive:uT:f1', title: 'Film', uid: 'uT' }], T);
  const ir = await row(lastKey);
  eq('D20 key by record and content hash', lastKey, `cimg:mcimg1:${valueHash(IMG)}`);
  eq('D20 content and info', [ir?.content, ir?.info], [IMG, { rec: 'mcimg1', place, keptHash: 'kh', loc: 'drive:uT:f1', uid: 'uT', at: T }]);
  eq('D7 persistence after the image row', persistCalls, [{ key: lastKey, seen: true }]);

  await putImageCopies([{ rec: 'mcimg2', value: IMG + 'B', place, keptHash: 'kh2', loc: 'local:C:/a.json', title: 'Film' }], T);
  eq('D21 local file: no account in info', 'uid' in ((await row(imageCopyKey('mcimg2', IMG + 'B')))?.info as object), false);

  // D22 the same version again: one row, kept as it was (no throw).
  await putImageCopies([{ rec: 'mcimg1', value: IMG, place, keptHash: 'other', title: 'Jiný' }], T + 99);
  eq('D22 same value again: one row, unchanged', [(await keys('cimg:mcimg1:')).length, ((await row(lastKey))?.info as { keptHash: string }).keptHash, (await row(lastKey))?.updatedAt], [1, 'kh', T]);
  // Another value of the same record (sides swapped in a copy of the project): a row of its own.
  await putImageCopies([{ rec: 'mcimg1', value: IMG + 'X', place, keptHash: 'kx', uid: 'uT' }], T + 1);
  eq('Z6 another value never writes over the first', [(await keys('cimg:mcimg1:')).length, (await row(lastKey))?.content], [2, IMG]);

  // D23 full storage: throws, nothing stored, no persistence.
  persistCalls = [];
  setPersist(async () => true);
  const origPut = db.docs.put.bind(db.docs);
  (db.docs as unknown as { put: unknown }).put = () => Promise.reject(Object.assign(new Error('full'), { name: 'QuotaExceededError' }));
  let threw = false;
  try {
    await putImageCopies([{ rec: 'mcfull', value: IMG + 'F', place, keptHash: 'k' }], T);
  } catch {
    threw = true;
  }
  (db.docs as unknown as { put: unknown }).put = origPut;
  eq('D23 full: throws, no row, no persist', [threw, (await keys('cimg:mcfull')).length, persistCalls.length], [true, 0, 0]);

  // D24 records with a common beginning.
  await db.docs.put({ key: 'cimg:mcabc', content: IMG + 'old', updatedAt: 3 });
  await putImageCopies([{ rec: 'mcabcd', value: IMG + 'D', place, keptHash: 'k' }], T);
  await putImageCopies([{ rec: 'mcabc', value: IMG + 'C', place, keptHash: 'k' }], T);
  const by = await copiesForRecords(['mcabc'], null);
  eq('D24 only the record\'s rows (new + earlier)', (by.get('mcabc') ?? []).map((c) => c.key).sort(), ['cimg:mcabc', imageCopyKey('mcabc', IMG + 'C')].sort());
  eq('D24 the earlier image row described, kept', [(await row('cimg:mcabc'))?.content, ((await row(META + 'cimg:mcabc'))?.info as { legacy?: boolean }).legacy], [IMG + 'old', true]);

  // D25 an account's image row.
  eq('D25 another account never finds it', [(await copiesForRecords(['mcimg1'], 'u2')).size, (await copiesForRecords(['mcimg1'], 'uT')).get('mcimg1')?.length], [0, 2]);
  eq('D25 rows without account seen by all', (await copiesForRecords(['mcimg2'], 'u2')).get('mcimg2')?.length, 1);

  // D40 list for the Hub: descriptions with title / time; nothing = [].
  const list = await listDeviceCopies('uT');
  eq('D40 list items carry kind, title, at, size', list.every((c) => (c.kind === 'image' || c.kind === 'project') && typeof c.at === 'number' && typeof c.size === 'number'), true);
  await clear();
  eq('D40 nothing kept = empty list', await listDeviceCopies('u1'), []);
}

run()
  .catch((e) => {
    fails++;
    console.log('FAIL crashed', e);
  })
  .finally(() => {
    console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
    process.exit(fails ? 1 : 0);
  });
