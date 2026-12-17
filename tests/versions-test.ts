// Versions kept on this device (#176, D-121): writing, the same content, images once, accounts, pruning,
// deleting only the row seen, naming, moving with the project, a full storage, damaged rows.
import './offline-setup';
import { db } from '../src/local/db';
import {
  addVersion,
  AUTO_MAX,
  cleanMeta,
  compress,
  decompress,
  driveCopy,
  HOLD_MAX,
  keepDriveId,
  setDriveCopy,
  VDRV,
  deleteVersion,
  listVersions,
  moveVersions,
  nameVersion,
  prepare,
  pruneAll,
  pruneAuto,
  pruneProject,
  readVersion,
  removeRows,
  restoreImages,
  VIMG,
  VINF,
  type AddVersion,
  type DriveCopy,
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
// Real PNG headers (D-125: a version's image is given back only as a raster image with its print).
const IMG = 'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(3989);
const IMG2 = 'data:image/png;base64,iVBORw0KGgo' + 'B'.repeat(3989);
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
    const many = JSON.stringify({ a: Array(5).fill(JSON.parse(p.body).bible.entries[0].images[0]) });
    eq('references to images past the cap: an error, never a huge string', (() => { try { return restoreImages(many, p.images, 3 * IMG.length); } catch (e) { return (e as Error).message; } })(), 'Verze je větší, než může být.');
    eq('… within it: all put back', JSON.parse(restoreImages(many, p.images, 5 * IMG.length)).a.every((x: string) => x === IMG), true);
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
    if (r1.kind === 'added') eq('read back byte for byte', await readVersion(r1.key, null).then((r) => r && { content: r.content, missing: r.missing, kind: r.meta.kind }), { content: project('one'), missing: 0, kind: 'auto' });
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
    eq('the remaining version reads with its image', (await readVersion(r3.key, null))?.content.includes(IMG2), true);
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
    eq('at most the limit of the last day', pruneAuto(many, now), ['k60', 'k61', 'k62', 'k63', 'k64']);
    // A busy day (70 versions) never takes the daily history of the last 30 days.
    const daily = Array.from({ length: 28 }, (_, i) => v(`d${i}`, now - (i + 2) * D));
    const busy = Array.from({ length: 70 }, (_, i) => v(`b${i}`, now - i * 10 * 60_000));
    const dropped = pruneAuto([...daily, ...busy], now);
    eq('a busy day: only its own oldest go, the daily ones stay', [dropped.length, dropped.every((k) => k.startsWith('b'))], [10, true]);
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

  // ---- pruning never takes a version named meanwhile (only rows still automatic and unchanged)
  {
    await db.docs.clear();
    const D = 24 * H;
    const x = await add({ content: project('stale') }, T);
    if (x.kind !== 'added') throw new Error('not added');
    const seenAt = (await listVersions(null)).find((m) => m.key === x.key)!.updatedAt;
    // Named in another window after the pruning read the list, before it removed anything.
    await nameVersion(x.key, seenAt, 'Ponechat', null, T + 41 * D);
    await removeRows([x.key], new Map([[x.key, seenAt]]));
    eq('a version named meanwhile is not removed', (await listVersions(null)).some((m) => m.key === x.key && m.name === 'Ponechat'), true);
    await removeRows([x.key]);
    eq('(without the guard it would be)', (await listVersions(null)).some((m) => m.key === x.key), false);
  }

  // ---- all projects pruned once per run, also projects not opened any more; named never
  {
    await db.docs.clear();
    const D = 24 * H;
    await add({ content: project('m1'), proj: 'mem:a' }, T);
    await add({ content: project('m2'), proj: 'mem:b' }, T + 1);
    await add({ content: project('keep'), proj: 'mem:c', kind: 'named', name: 'N', reason: 'manual' }, T + 2);
    await add({ content: project('new'), proj: 'mem:d' }, T + 39 * D);
    eq('old automatic versions of every project removed', [await pruneAll(T + 40 * D), (await listVersions(null)).map((m) => m.proj).sort()], [2, ['mem:c', 'mem:d']]);
    eq('their images went with them only if nobody uses them', (await keys(VIMG)).length, 1);
  }

  // ---- a missing image is counted (the restore asks), never invented
  {
    await db.docs.clear();
    const r = await add({ content: project('img') });
    if (r.kind !== 'added') throw new Error('not added');
    for (const k of await keys(VIMG)) await db.docs.delete(k);
    const back = await readVersion(r.key, null);
    eq('missing image counted, reference kept', [back?.missing, back?.content.includes('ezver-img:')], [1, true]);
  }

  // ---- without CompressionStream / crypto.subtle: plain JSON, the same print
  {
    await db.docs.clear();
    const p1 = await prepare(project('x'));
    const cs = globalThis.CompressionStream;
    const subtle = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, writable: true, value: undefined });
    Object.defineProperty(globalThis.crypto, 'subtle', { configurable: true, value: undefined });
    try {
      eq('the same print without crypto.subtle', (await prepare(project('x'))).fp, p1.fp);
      const r = await add({ content: project('plain') });
      const row = r.kind === 'added' ? await db.docs.get(r.key) : undefined;
      eq('stored as plain JSON', [row?.state, typeof row?.content], [undefined, 'string']);
      eq('reads back', r.kind === 'added' ? (await readVersion(r.key, null))?.content : null, project('plain'));
    } finally {
      Object.defineProperty(globalThis, 'CompressionStream', { configurable: true, writable: true, value: cs });
      if (subtle) Object.defineProperty(globalThis.crypto, 'subtle', subtle);
    }
  }

  // ---- moving with the project
  {
    await db.docs.clear();
    await add({ content: project('q'), proj: 'local:C:/q.aidraft.json' }, T);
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

  // ---- D-125: reading is never trusted – descriptions checked, unpacking capped, images by print and type
  {
    await db.docs.clear();
    const m = cleanMeta({ proj: 'p', at: 5, title: 'A\u202Eb\n c', name: 7, kind: 'evil', reason: 'x', size: -3, fp: 'nothex', owner: '', imgs: ['zz', 'a'.repeat(64), 3], pages: 'many', scenes: Infinity, words: 2.7 });
    eq('a description checked field by field (texts cleaned, unknown kind = named, numbers, prints)', m, {
      proj: 'p', title: 'Ab c', name: '', kind: 'named', reason: 'manual', at: 5, size: 0, fp: '', owner: null, imgs: ['a'.repeat(64)], pages: 0, scenes: 0, words: 2,
    });
    eq('not a description: null', [cleanMeta(null), cleanMeta({ proj: '', at: 1 }), cleanMeta({ proj: 'p', at: NaN }), cleanMeta({ proj: 'p'.repeat(5000), at: 1 })], [null, null, null, null]);
    await db.docs.put({ key: VINF + 'ver:~:odd', info: { proj: 'p', at: 2, title: 5, kind: 'auto', imgs: 'x' }, updatedAt: 1 });
    eq('an odd description still lists (cleaned), never breaks the list', (await listVersions(null)).map((v) => [v.title, v.imgs.length, v.kind]), [['', 0, 'auto']]);
    // A gzip that unpacks beyond the cap: an error, never a huge string
    const big = await compress('x'.repeat(3 * 1024 * 1024));
    if (big) {
      eq('unpacking stops at the cap', await decompress(big, 1024 * 1024).then(() => 'read', (e: unknown) => (e as Error).message), 'Verze je větší, než může být.');
      eq('… within the cap: read', (await decompress(big, 4 * 1024 * 1024)).length, 3 * 1024 * 1024);
    }
    // Images: a row whose content is not its print, or not a raster image (SVG), is counted missing
    const r = await add({ content: project('img') });
    const h = r.kind === 'added' ? ((await db.docs.get(VINF + r.key))?.info as { imgs: string[] }).imgs[0] : '';
    await db.docs.put({ key: VIMG + h, content: IMG2, updatedAt: 1 });
    eq('an image whose content is not its print: missing, the reference stays', r.kind === 'added' ? (await readVersion(r.key, null))?.missing : -1, 1);
    await db.docs.put({ key: VIMG + h, content: 'data:image/svg+xml;base64,' + btoa('<svg onload="x()">' + ' '.repeat(2000) + '</svg>'), updatedAt: 1 });
    const SVG = 'data:image/svg+xml;base64,' + btoa('<svg xmlns="http://www.w3.org/2000/svg">' + ' '.repeat(3000) + '</svg>');
    const rs = await add({ content: project('svg', SVG) }, T + 5 * H);
    const rsr = rs.kind === 'added' ? await readVersion(rs.key, null) : null;
    eq('an SVG image of the project itself (its own print): given back as the project had it (D-125)', [rsr?.missing, rsr && JSON.parse(rsr.content).bible.entries[0].images[0] === SVG], [0, true]);
    await db.docs.put({ key: VIMG + h, content: 'xyz-not-an-image', updatedAt: 1 });
    eq('a row that is not an image at all: missing', r.kind === 'added' ? (await readVersion(r.key, null))?.missing : -1, 1);
    eq('an SVG under the print: missing', r.kind === 'added' ? (await readVersion(r.key, null))?.missing : -1, 1);
  }

  // ---- #184: a version of a Drive project goes to the outbox in the same transaction
  {
    await db.docs.clear();
    const DP = 'drive:F1';
    const queued: string[] = [];
    let accept = true;
    const toDrive = {
      enqueue: async (key: string, write: () => Promise<boolean>) => {
        if (!accept) return false;
        await db.transaction('rw', db.docs, write);
        queued.push(key);
        return true;
      },
    };
    const addD = (o: Partial<AddVersion> & { content: string }, at: number) => addVersion({ proj: DP, title: 'D', name: '', kind: 'auto', reason: 'hourly', stats: { pages: 1, scenes: 1, words: 1 }, owner: 'u1', ...o }, at, toDrive);
    const day0 = Date.UTC(2026, 11, 17, 8);
    const a1 = await addD({ content: project('d1') }, day0);
    const a2 = await addD({ content: project('d2') }, day0 + 2 * H);
    const n1 = await addD({ content: project('d3'), kind: 'named', name: 'Pojmenovaná', reason: 'manual' }, day0 + 3 * H);
    const a3 = await addD({ content: project('d4') }, day0 + 24 * H);
    const keyOf = (r: { kind: string; key?: string }) => (r.kind === 'added' ? (r as { key: string }).key : '');
    eq('to Drive: the first automatic of a day, every named one, the next day\'s first', queued, [keyOf(a1), keyOf(n1), keyOf(a3)]);
    eq('… the second of the day only on the device (kept, no copy row)', [a2.kind, await driveCopy(keyOf(a2))], ['added', null]);
    eq('a generated Drive ID kept: the first one wins (another window\'s later one is not)', [await keepDriveId(keyOf(a1), 'first'), await keepDriveId(keyOf(a1), 'second'), (await driveCopy(keyOf(a1)))?.id], ['first', 'first', 'first']);
    await setDriveCopy(keyOf(a1), { id: undefined });
    eq('a queued version has its copy row (pending, its project, account, day)', await driveCopy(keyOf(a1)).then((c) => c && [c.state, c.proj, c.owner, c.kind, c.day]), ['pending', DP, 'u1', 'auto', '2026-12-17']);
    // Same content as the newest sent or queued: not again (a new day)
    const same = await addD({ content: project('d4') }, day0 + 48 * H);
    eq('an automatic one with the newest queued content: not kept at all (same)', same.kind, 'same');
    // A local project or no account: never queued
    queued.length = 0;
    await addVersion({ proj: 'local:C:/x', title: 'L', name: 'N', kind: 'named', reason: 'manual', stats: { pages: 1, scenes: 1, words: 1 }, content: project('L'), owner: null }, day0, toDrive);
    await addVersion({ proj: DP, title: 'L', name: 'N', kind: 'named', reason: 'manual', stats: { pages: 1, scenes: 1, words: 1 }, content: project('L2'), owner: null }, day0, toDrive);
    eq('a local project, or no account: never queued', queued, []);
    // The outbox can't be written: the version is still kept on the device (no copy row)
    accept = false;
    const kept = await addD({ content: project('d9'), kind: 'named', name: 'X', reason: 'manual' }, day0 + 50 * H);
    eq('the outbox refused: kept on the device anyway, no copy row', [kept.kind, await driveCopy(keyOf(kept))], ['added', null]);
    accept = true;
    // Pruning keeps versions waiting for Drive (the newest HOLD_MAX)
    await db.docs.clear();
    queued.length = 0;
    const old = Date.UTC(2026, 9, 1, 8); // months ago: pruned unless held
    const w = await addD({ content: project('w1') }, old);
    await addD({ content: project('w2') }, old + 24 * H); // pruned by its own add? kept as the day's
    const removed = await pruneAll(day0);
    eq('pruning keeps an automatic version still waiting for Drive', [await driveCopy(keyOf(w)).then((c) => c?.state), (await listVersions('u1', DP)).some((v) => v.key === keyOf(w)), removed >= 0], ['pending', true, true]);
    eq('HOLD_MAX', HOLD_MAX, 30);
    // Deleted on the device: its copy row goes too (a queued copy then finds nothing to send)
    await removeRows([keyOf(w)]);
    eq('removed: its copy row goes too', [await driveCopy(keyOf(w)), (await keys(VDRV + keyOf(w))).length], [null, 0]);
    // The newest HOLD_MAX automatic ones are held; named ones waiting never take a place
    await db.docs.clear();
    const waiting: string[] = [];
    for (let i = 0; i <= HOLD_MAX; i++) waiting.push(keyOf(await addD({ content: project(`h${i}`) }, old + i * 24 * H)));
    for (let i = 0; i < 3; i++) await addD({ content: project(`hn${i}`), kind: 'named', name: `N${i}`, reason: 'manual' }, old + (HOLD_MAX + 1 + i) * 24 * H);
    await pruneAll(day0);
    const left = new Set((await listVersions('u1', DP)).map((v) => v.key));
    eq('31 automatic ones waiting (+ named ones waiting): only the oldest automatic one pruned', [left.has(waiting[0]), waiting.slice(1).every((k) => left.has(k))], [false, true]);
    // pruneProject holds them too
    await db.docs.clear();
    const wp = await addD({ content: project('p1') }, old);
    await addD({ content: project('p2') }, old + 24 * H);
    await pruneProject(DP, 'u1', day0);
    eq('pruneProject keeps an automatic version waiting for Drive', (await listVersions('u1', DP)).some((v) => v.key === keyOf(wp)), true);
    // The content of the newest one queued or sent: an automatic one of a new day with it is not queued again
    await db.docs.clear();
    queued.length = 0;
    const f1 = await addD({ content: project('fA') }, day0);
    await addD({ content: project('fB') }, day0 + 2 * H); // the same day: only on the device
    const f3 = await addD({ content: project('fA') }, day0 + 24 * H); // differs from the newest on the device (fB)
    eq('a new day\'s automatic one with the newest queued content: kept on the device, not queued', [f3.kind, queued, await driveCopy(keyOf(f3))], ['added', [keyOf(f1)], null]);
    // At most one try a day: the day's automatic one kept on the device (limit, full Drive…) still counts
    await setDriveCopy(keyOf(f1), { state: 'full' });
    queued.length = 0;
    await addD({ content: project('fC') }, day0 + 5 * H);
    eq('the day\'s automatic one kept on the device: no second try that day', queued, []);
    // An automatic one named later: queued for Drive like every named one
    const f4 = await addD({ content: project('fD') }, day0 + 6 * H);
    const seen = (await listVersions('u1', DP)).find((v) => v.key === keyOf(f4))!.updatedAt;
    eq('named later: queued for Drive (named, pending)', [await nameVersion(keyOf(f4), seen, 'Teď pojmenovaná', 'u1', day0 + 7 * H, toDrive), queued, (await driveCopy(keyOf(f4)))?.kind, (await driveCopy(keyOf(f4)))?.state], ['done', [keyOf(f4)], 'named', 'pending']);
    const seen2 = (await listVersions('u1', DP)).find((v) => v.key === keyOf(f4))!.updatedAt;
    queued.length = 0;
    // A delivery running now may have read the old name: another item (the copy stays one, pending)
    eq('… renamed again while queued: queued again, the copy still pending and named', [await nameVersion(keyOf(f4), seen2, 'Jinak', 'u1', day0 + 8 * H, toDrive), queued, (await driveCopy(keyOf(f4)))?.state], ['done', [keyOf(f4)], 'pending']);
    // Sent already: renamed = queued (its new name goes to its file), the copy stays sent with its file
    await setDriveCopy(keyOf(f4), { state: 'sent', fileId: 'F4', sentName: 'Jinak', sentKind: 'named' });
    queued.length = 0;
    const seen2b = (await listVersions('u1', DP)).find((v) => v.key === keyOf(f4))!.updatedAt;
    const c4 = [await nameVersion(keyOf(f4), seen2b, 'Potřetí', 'u1', day0 + 8 * H + 1, toDrive), queued, await driveCopy(keyOf(f4))];
    eq('a sent version renamed: queued, still sent with its file and the name it has on Drive', [c4[0], c4[1], (c4[2] as DriveCopy).state, (c4[2] as DriveCopy).fileId, (c4[2] as DriveCopy).sentName], ['done', [keyOf(f4)], 'sent', 'F4', 'Jinak']);
    // One of the day kept on the device and named: tried again (why and the old file forgotten)
    queued.length = 0;
    await setDriveCopy(keyOf(f1), { state: 'full', why: 'full' });
    const seen3 = (await listVersions('u1', DP)).find((v) => v.key === keyOf(f1))!.updatedAt;
    eq('a version kept on the device (full Drive) named later: queued again', [await nameVersion(keyOf(f1), seen3, 'Teď', 'u1', day0 + 9 * H, toDrive), queued, (await driveCopy(keyOf(f1)))?.state], ['done', [keyOf(f1)], 'pending']);
    eq('… its reason gone', (await driveCopy(keyOf(f1)))?.why, undefined);
    // A local project's version named: never queued
    queued.length = 0;
    const loc = await addVersion({ proj: 'local:C:/y', title: 'L', name: '', kind: 'auto', reason: 'hourly', stats: { pages: 1, scenes: 1, words: 1 }, content: project('loc'), owner: 'u1' }, day0, toDrive);
    const seen4 = (await listVersions('u1', 'local:C:/y'))[0].updatedAt;
    eq('a local project\'s version named: never queued', [await nameVersion(keyOf(loc), seen4, 'X', 'u1', day0 + H, toDrive), queued], ['done', []]);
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
