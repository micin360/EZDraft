// Versions of Drive projects on the owner's Drive too (#184, D-125): the outbox handler against a Drive
// with state (tests/fakes/drive.ts) – one file per version also after retries, the marks, the tree apart
// from the projects, only the owner's own project, the account, the limit and the reserve, a full Drive
// without a loop, the queue counted apart.
import './offline-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
import { FakeDrive } from './fakes/drive';
const { setCurrentAccount, db } = await import('../src/local/db');
const { scaleDriveTimeouts, listDriveProjects, createDriveProject, createVersionFile, DriveTimeout, readVersionFile, versionFileMeta, DriveVersionTooLarge, DriveVersionNotText } = await import('../src/cloud/drive');
const { addVersion, driveCopy, driveCopiesOf, listVersions, nameVersion, readVersion, retryDriveCopy, retryNamedCopies, setDriveCopy } = await import('../src/local/versions');
const { deliverVersion, VERSIONS_LIMIT_BYTES, reserveOf, versionId, versionFileName, drivePrunePlan, nameMark, DRIVE_PRUNE_MAX, cleanDriveVersion, driveListing, forgetListing, readDriveVersion, trashDriveVersion } = await import('../src/cloud/driveversions');
const { NotReady, SyncQueue } = await import('../src/local/syncqueue');
const { connectivity } = await import('../src/local/connectivity');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

setCurrentAccount('u1');
localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'u1' }));
scaleDriveTimeouts(0.002);

const IMG = 'data:image/png;base64,iVBORw0KGgo' + 'A'.repeat(3989);
const project = (text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ format: 'aidraft', rev: { updatedAt: 1, version: 1 }, blocks: [{ id: 'a', type: 'action', text }], bible: { entries: [{ images: [IMG] }] }, ...extra });

let drive = new FakeDrive();
const fresh = () => {
  drive = new FakeDrive();
  drive.install();
  drive.add({ id: 'aidraft', name: 'AIDraft', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] });
  drive.add({ id: 'P1', name: 'Film.aidraft.json', parents: ['aidraft'], appProperties: { aidraft: 'project' }, content: project('x') });
  return drive;
};

/** Keeps a version of drive:P1 queued for Drive (the item as the outbox would hold it). */
async function keep(text: string, o: { kind?: 'named' | 'auto'; name?: string; owner?: string; proj?: string; at?: number; extra?: Record<string, unknown> } = {}) {
  let item: { kind: 'drive-version'; key: string; payload: string; uid: string; timestamp: number; attempts: number } | null = null;
  const proj = o.proj ?? 'drive:P1';
  const owner = o.owner ?? 'u1';
  const r = await addVersion(
    { proj, title: 'Film', name: o.name ?? 'Verze', kind: o.kind ?? 'named', reason: 'manual', content: project(text, o.extra), stats: { pages: 1, scenes: 1, words: 1 }, owner },
    o.at ?? Date.now(),
    {
      enqueue: async (key, write) => {
        await db.transaction('rw', db.docs, write);
        item = { kind: 'drive-version', key, payload: proj, uid: owner, timestamp: Date.now(), attempts: 0 };
        return true;
      },
    },
  );
  if (r.kind !== 'added' || !item) throw new Error('not queued');
  return item as unknown as { kind: 'drive-version'; key: string; payload: string; uid: string; timestamp: number; attempts: number };
}
const on = { enabled: () => true };
type Item = { kind: 'drive-version'; key: string; payload: string; uid: string; timestamp: number; attempts: number };
/** The outbox as the app gives it to versions.ts: the guard written in one transaction, the item caught. */
const catcher = () => {
  const items: Item[] = [];
  return {
    items,
    to: (proj = 'drive:P1') => ({
      enqueue: async (key: string, write: () => Promise<boolean>) => {
        let ok = false;
        await db.transaction('rw', db.docs, async () => (ok = await write()));
        if (ok) items.push({ kind: 'drive-version', key, payload: proj, uid: 'u1', timestamp: Date.now(), attempts: 0 });
        return ok;
      },
    }),
  };
};
/** Renames a version as the dialog does; the item it queued (or null). */
async function rename(key: string, name: string): Promise<Item | null> {
  const seen = (await listVersions('u1', 'drive:P1')).find((v) => v.key === key)!.updatedAt;
  const c = catcher();
  await nameVersion(key, seen, name, 'u1', Date.now(), c.to());
  return c.items[0] ?? null;
}
const outcome = (p: Promise<unknown>) => p.then((v) => v, (e: unknown) => (e instanceof NotReady ? 'notReady' : e instanceof Error ? `error:${e.constructor.name}` : 'error'));

async function main() {
  // ---- a named version: one standalone file in AIDraft/Verze projektů/<project>, marked, never a project
  {
    fresh();
    await db.docs.clear();
    const it = await keep('jedna', { name: 'Pro produkci', extra: { share: { pid: 'p', role: 'owner' } } });
    eq('delivered: sent', await deliverVersion(it, on), 'sent');
    const files = drive.marked({ aidraftVer: 'v' });
    eq('one version file', files.length, 1);
    const f = files[0];
    const folder = drive.files.get(f.parents[0])!;
    const root = drive.files.get(folder.parents[0])!;
    eq('in „AIDraft – verze projektů“/<project> in My Drive, apart from AIDraft (marked folders)', [root.name, root.appProperties.aidraftVer, root.parents, folder.name, folder.appProperties], ['AIDraft – verze projektů', 'root', ['root'], 'Film', { aidraftVer: 'folder', of: 'P1' }]);
    eq('its marks: of, vid, kind, at, SHA-256 – never `aidraft`', [f.appProperties.of, f.appProperties.vid, f.appProperties.kind, 'aidraft' in f.appProperties, /^[0-9a-f]{64}$/.test(f.appProperties.sha)], ['P1', versionId(it.key), 'named', false, true]);
    const body = JSON.parse(f.content!) as { share?: unknown; bible: { entries: { images: string[] }[] } };
    eq('standalone: images inside, no `share`', [body.share, body.bible.entries[0].images[0] === IMG], [undefined, true]);
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(f.content!)))].map((b) => b.toString(16).padStart(2, '0')).join('');
    eq('the SHA-256 mark is the content\'s', f.appProperties.sha, sha);
    eq('its name says the project, when and the version\'s name', /^Film – \d{4}-\d\d-\d\d \d\d\.\d\d – Pro produkci\.aidraft\.json$/.test(f.name), true);
    eq('the copy row: sent, with the file', await driveCopy(it.key).then((c) => c && [c.state, c.fileId]), ['sent', f.id]);
    eq('never listed as a project', (await listDriveProjects()).map((p) => p.id), ['P1']);
    eq('delivered again: nothing more (gone from the queue\'s view)', [await deliverVersion(it, on), drive.marked({ aidraftVer: 'v' }).length], ['gone', 1]);
    // A second version of the project: the same folder
    const it2 = await keep('dvě');
    await deliverVersion(it2, on);
    eq('a second version: the same folder, no second tree', [drive.folders({ aidraftVer: 'folder' }).length, drive.folders({ aidraftVer: 'root' }).length, drive.marked({ aidraftVer: 'v' }).length], [1, 1, 2]);
    eq('the file name helper', versionFileName({ title: '', name: '', at: Date.UTC(2026, 0, 2, 3, 4) }).endsWith('.aidraft.json'), true);
  }

  // ---- retries never make a second file: offline, the answer lost after Drive made it, 409 for the ID
  {
    fresh();
    await db.docs.clear();
    const it = await keep('offline');
    drive.intercept = () => {
      throw new TypeError('Failed to fetch');
    };
    eq('offline: an error (the outbox retries), nothing on Drive', [await outcome(deliverVersion(it, on)), drive.marked({ aidraftVer: 'v' }).length], ['error:TypeError', 0]);
    drive.intercept = null;
    connectivity.report(true);
    // Drive makes the file but the answer is lost (a timeout)
    let lose = true;
    drive.intercept = (m, u) => (lose && m === 'POST' && u.pathname.startsWith('/upload/') ? undefined : undefined);
    drive.afterCreate = (f) => {
      if (lose && f.appProperties.aidraftVer === 'v') {
        lose = false;
        throw new DriveTimeout(60_000);
      }
    };
    eq('the answer lost after Drive made the file: an error', await outcome(deliverVersion(it, on)), 'error:DriveTimeout');
    drive.afterCreate = null;
    drive.intercept = null;
    eq('… the next attempt finds it by its version ID (no second file)', [await deliverVersion(it, on), drive.marked({ aidraftVer: 'v' }).length], ['found', 1]);
    // Another window's (or an earlier build's) file of this version, its ID not kept here: found by its marks
    const ow = await keep('other window');
    drive.add({ id: 'byOther', name: 'x', parents: [drive.folders({ aidraftVer: 'folder' })[0].id], appProperties: { aidraftVer: 'v', of: 'P1', vid: versionId(ow.key) }, content: '{}' });
    eq('a file of the version already there (ID not kept here): found, no second one', [await deliverVersion(ow, on), (await driveCopy(ow.key))?.fileId, drive.marked({ aidraftVer: 'v', vid: versionId(ow.key) }).length], ['found', 'byOther', 1]);
    // The ID generated once and kept: a file made under it (not found by the list yet) answers 409 → taken
    const it2 = await keep('id');
    const c0 = await driveCopy(it2.key);
    eq('no ID before the first attempt', c0?.id, undefined);
    let hideList = true;
    drive.intercept = (m, u) => (hideList && m === 'GET' && u.pathname === '/drive/v3/files' && /vid/.test(u.searchParams.get('q') ?? '') ? new Response(JSON.stringify({ files: [] })) : undefined);
    drive.afterCreate = (f) => {
      if (f.appProperties.aidraftVer === 'v') throw new DriveTimeout(60_000);
    };
    await outcome(deliverVersion(it2, on));
    drive.afterCreate = null;
    const id = (await driveCopy(it2.key))?.id;
    eq('the generated ID is kept before uploading', typeof id === 'string' && drive.files.has(id!), true);
    eq('… the retry (the list not showing it yet) finds that file under the kept ID, before the limit counts it', [await deliverVersion(it2, on), drive.marked({ aidraftVer: 'v', vid: versionId(it2.key) }).length, (await driveCopy(it2.key))?.fileId], ['found', 1, id]);
    hideList = false;
    drive.intercept = null;
    // Something else under the ID (another file): never taken, a new ID next time
    const folder = drive.folders({ aidraftVer: 'folder' })[0].id;
    drive.add({ id: 'same', name: 'moje', parents: [folder], appProperties: { aidraftVer: 'v', vid: 'mine3' }, content: '{}' });
    eq('an upload answered 409 for the account\'s own file of the same version in the folder: that file', (await createVersionFile(folder, 'same', 'n', 'd', { of: 'P1', vid: 'mine3', sha: 's', kind: 'named', at: '1' }, '{}')).id, 'same');
    drive.add({ id: 'taken', name: 'cizí', parents: [folder], appProperties: { aidraftVer: 'v', vid: 'other' }, content: 'x' });
    drive.add({ id: 'theirs', name: 'cizí', parents: [folder], appProperties: { aidraftVer: 'v', vid: 'mine2' }, content: 'x', ownedByMe: false });
    eq('a file under the ID with the same marks but not the account\'s own: refused (409), never taken', await outcome(createVersionFile(folder, 'theirs', 'n', 'd', { of: 'P1', vid: 'mine2', sha: 's', kind: 'named', at: '1' }, '{}')), 'error:DriveError');
    eq('another file under the ID: refused (409), never taken', await outcome(createVersionFile(folder, 'taken', 'n', 'd', { of: 'P1', vid: 'mine', sha: 's', kind: 'named', at: '1' }, '{}')), 'error:DriveError');
  }

  // ---- only the owner's own project, only the version's account
  {
    fresh();
    await db.docs.clear();
    const it = await keep('host');
    drive.files.get('P1')!.ownedByMe = false;
    eq('a project the account does not own (shared with it): kept on the device', [await deliverVersion(it, on), (await driveCopy(it.key))?.state, drive.marked({ aidraftVer: 'v' }).length], ['local', 'local', 0]);
    drive.files.get('P1')!.ownedByMe = true;
    const gone = await keep('gone', { proj: 'drive:NOPE' });
    eq('a project gone from Drive (404): kept on the device', [await deliverVersion(gone, on), drive.marked({ aidraftVer: 'v' }).length], ['local', 0]);
    drive.files.get('P1')!.trashed = true;
    const tr = await keep('trash');
    eq('#731 the own project in the trash: its version goes on to its folder of versions', await deliverVersion(tr, on), 'sent');
    for (const f of drive.marked({ aidraftVer: 'v' })) drive.files.delete(f.id);
    drive.files.get('P1')!.trashed = false;
    // Another account signed in: waits for its own
    const other = await keep('other', { owner: 'u2' });
    eq('another account\'s version: NotReady (waits for it)', await outcome(deliverVersion(other, on)), 'notReady');
    setCurrentAccount(null);
    eq('nobody signed in: NotReady', await outcome(deliverVersion(other, on)), 'notReady');
    setCurrentAccount('u1');
    // The account changes during the delivery: stopped, nothing under the new account
    const sw = await keep('switch');
    drive.intercept = (m, u) => {
      if (u.pathname === '/drive/v3/about') setCurrentAccount('u2');
      return undefined;
    };
    eq('the account changed mid-delivery: NotReady, nothing uploaded', [await outcome(deliverVersion(sw, on)), drive.marked({ aidraftVer: 'v' }).length, (await driveCopy(sw.key))?.state], ['notReady', 0, 'pending']);
    drive.intercept = null;
    setCurrentAccount('u1');
    eq('… back: delivered', await deliverVersion(sw, on), 'sent');
    // The account changes while the content is hashed (the last wait before the upload): nothing uploaded
    const sw2 = await keep('switch while hashing');
    let armed = false;
    drive.intercept = (m, u) => {
      if (u.pathname === '/drive/v3/files/generateIds') armed = true;
      return undefined;
    };
    const subtle = crypto.subtle as unknown as { digest: (a: string, d: BufferSource) => Promise<ArrayBuffer> };
    const digest = subtle.digest.bind(crypto.subtle);
    subtle.digest = async (a, d) => {
      const r = await digest(a, d);
      if (armed) {
        // A real switch: the other account signed in with its own token
        setCurrentAccount('u2');
        localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token-2', exp: Date.now() + 3_600_000, uid: 'u2' }));
      }
      return r;
    };
    const ups = drive.log.length;
    eq('the account changed while hashing: NotReady, no upload, still waiting', [await outcome(deliverVersion(sw2, on)), drive.log.slice(ups).some((l) => /upload/.test(l)), (await driveCopy(sw2.key))?.state], ['notReady', false, 'pending']);
    subtle.digest = digest;
    drive.intercept = null;
    setCurrentAccount('u1');
    localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'u1' }));
    eq('… back: delivered', await deliverVersion(sw2, on), 'sent');
    // A version of project A is never marked as B's
    eq('every version file is its own project\'s', drive.marked({ aidraftVer: 'v' }).every((f) => f.appProperties.of === 'P1'), true);
    // Drive versions turned off meanwhile: what waits stays on the device
    const off = await keep('off');
    eq('turned off: kept on the device', [await deliverVersion(off, { enabled: () => false }), (await driveCopy(off.key))?.state], ['local', 'local']);
    // Deleted on the device before it went: nothing to send
    const del = await keep('deleted');
    await db.docs.where('key').startsWith('vdrv:' + del.key).delete();
    eq('deleted on the device: nothing sent', [await deliverVersion(del, on), drive.marked({ aidraftVer: 'v', vid: versionId(del.key) }).length], ['gone', 0]);
  }

  // ---- room: the project's limit, the reserve, a full Drive – kept on the device, never in a loop
  {
    fresh();
    await db.docs.clear();
    // The project's versions near the limit already
    const folder = drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    drive.add({ id: 'old', name: 'old', parents: [folder.id], appProperties: { aidraftVer: 'v', of: 'P1', vid: 'x' }, content: 'z'.repeat(1000) });
    const big = drive.files.get('old')!;
    const sizeOf = (s: string) => new TextEncoder().encode(s).length;
    const it = await keep('limit');
    const mine = (await readVersion(it.key, 'u1'))!;
    const need = sizeOf(JSON.stringify(JSON.parse(mine.content)));
    big.content = 'z'.repeat(VERSIONS_LIMIT_BYTES - need + 1);
    eq('over the project\'s 200 MB: kept on the device (limit), nothing uploaded', [await deliverVersion(it, on), (await driveCopy(it.key))?.state, drive.marked({ aidraftVer: 'v' }).length], ['limit', 'limit', 1]);
    big.content = 'z'.repeat(VERSIONS_LIMIT_BYTES - need - 10);
    const it2 = await keep('fits');
    eq('… just under: uploaded', await deliverVersion(it2, on), 'sent');
    drive.files.delete('old');
    // The reserve: never below max(500 MB, 5 %) of free space
    drive.limit = 15 * 1024 ** 3;
    drive.otherUsage = drive.limit - reserveOf(drive.limit) - 100;
    const it3 = await keep('reserve');
    eq('the reserve: kept on the device (full), nothing uploaded', [reserveOf(drive.limit) === 0.05 * 15 * 1024 ** 3 ? 'share' : 'min', await deliverVersion(it3, on), drive.marked({ aidraftVer: 'v', vid: versionId(it3.key) }).length], ['share', 'full', 0]);
    eq('reserve of a small and a large Drive', [reserveOf(1024 ** 3), reserveOf(1024 ** 4)], [500 * 1024 * 1024, Math.ceil(1024 ** 4 * 0.05)]);
    // Drive full anyway (the quota said nothing): storageQuotaExceeded → kept on the device, no retry
    drive.limit = null;
    drive.otherUsage = 0;
    drive.intercept = (m, u) =>
      m === 'POST' && u.pathname.startsWith('/upload/')
        ? new Response(JSON.stringify({ error: { code: 403, message: 'full', errors: [{ reason: 'storageQuotaExceeded' }] } }), { status: 403 })
        : undefined;
    const it4 = await keep('full');
    eq('storageQuotaExceeded on upload: kept on the device (full), no error (no retry loop)', [await deliverVersion(it4, on), (await driveCopy(it4.key))?.state], ['full', 'full']);
    // No permission (403 with a reason): kept on the device; a rate limit: an error (tried again)
    drive.intercept = (m, u) =>
      m === 'POST' && u.pathname.startsWith('/upload/')
        ? new Response(JSON.stringify({ error: { code: 403, message: 'no', errors: [{ reason: 'insufficientFilePermissions' }] } }), { status: 403 })
        : undefined;
    eq('no permission: kept on the device', await deliverVersion(await keep('denied'), on), 'local');
    drive.intercept = (m, u) =>
      m === 'POST' && u.pathname.startsWith('/upload/')
        ? new Response(JSON.stringify({ error: { code: 403, message: 'slow', errors: [{ reason: 'userRateLimitExceeded' }] } }), { status: 403 })
        : undefined;
    const rl = await keep('rate');
    eq('a rate limit: an error (the outbox tries again), still pending', [await outcome(deliverVersion(rl, on)), (await driveCopy(rl.key))?.state], ['error:DriveError', 'pending']);
    drive.intercept = null;
  }

  // ---- folders made once: versions of several projects at once, a folder made but its answer lost, refused
  {
    fresh();
    await db.docs.clear();
    drive.add({ id: 'P2', name: 'Druhý.aidraft.json', parents: ['aidraft'], appProperties: { aidraft: 'project' }, content: project('y') });
    const its = [await keep('a1'), await keep('a2'), await keep('b1', { proj: 'drive:P2' })];
    const rs = await Promise.all(its.map((i) => deliverVersion(i, on)));
    eq('three at once (two projects, no folders yet): one root, one folder per project, three files', [rs, drive.folders({ aidraftVer: 'root' }).length, drive.folders({ aidraftVer: 'folder', of: 'P1' }).length, drive.folders({ aidraftVer: 'folder', of: 'P2' }).length, drive.marked({ aidraftVer: 'v' }).length], [['sent', 'sent', 'sent'], 1, 1, 1, 3]);

    fresh();
    await db.docs.clear();
    const t1 = await keep('t1');
    const folderQuery = /mimeType = 'application\/vnd\.google-apps\.folder'/;
    drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && folderQuery.test(u.searchParams.get('q') ?? '') ? new Response(JSON.stringify({ files: [] })) : undefined);
    let once = true;
    drive.afterCreate = (f) => {
      if (once && f.appProperties.aidraftVer === 'root') {
        once = false;
        throw new DriveTimeout(60_000);
      }
    };
    eq('the versions folder made but its answer lost: an error (tried again)', String(await outcome(deliverVersion(t1, on))).startsWith('error'), true);
    drive.afterCreate = null;
    eq('… the retry (the list not showing it yet) takes it under its kept ID: one root folder', [await deliverVersion(t1, on), drive.folders({ aidraftVer: 'root' }).length], ['sent', 1]);
    drive.intercept = null;

    // The kept folder ID taken by something else (here a project file): never taken as the folder
    fresh();
    await db.docs.clear();
    const tk = await keep('taken folder id');
    await db.docs.put({ key: 'vfid:u1:root', info: { id: 'P1' }, updatedAt: 1 });
    eq('a kept folder ID taken by another file: an error, the ID dropped', [String(await outcome(deliverVersion(tk, on))).startsWith('error'), await db.docs.get('vfid:u1:root')], [true, undefined]);
    eq('… next time a new folder: sent into it, the project file untouched', [await deliverVersion(tk, on), drive.folders({ aidraftVer: 'root' }).length, drive.files.get('P1')!.appProperties], ['sent', 1, { aidraft: 'project' }]);

    fresh();
    await db.docs.clear();
    const den = await keep('refused folder');
    drive.intercept = (m, u, body) =>
      m === 'POST' && u.pathname === '/drive/v3/files' && /google-apps\.folder/.test(String(body))
        ? new Response(JSON.stringify({ error: { code: 403, message: 'no', errors: [{ reason: 'insufficientFilePermissions' }] } }), { status: 403 })
        : undefined;
    eq('a folder refused for good: kept on the device (no retry loop)', [await deliverVersion(den, on), (await driveCopy(den.key))?.state], ['local', 'local']);
    const n = drive.log.length;
    eq('… delivered again: nothing asked of Drive', [await deliverVersion(den, on), drive.log.length - n], ['gone', 0]);
    drive.intercept = null;
  }

  // ---- reading on the device: a storage error is tried again, a damaged row never sent, a deleted one dropped
  {
    // An image missing on the device: never a partial backup on Drive
    fresh();
    await db.docs.clear();
    const mi = await keep('missing image');
    for (const k of await db.docs.where('key').startsWith('vimg:').primaryKeys()) await db.docs.delete(k);
    eq('an image missing on the device: kept on the device, nothing uploaded', [await deliverVersion(mi, on), drive.marked({ aidraftVer: 'v' }).length], ['local', 0]);

    fresh();
    await db.docs.clear();
    const tr = await keep('transient');
    const docs = db.docs as unknown as { get: (k: unknown) => Promise<unknown> };
    const get = docs.get.bind(db.docs);
    let fail = true;
    docs.get = async (k: unknown) => {
      if (fail && k === tr.key) {
        fail = false;
        throw new Error('UnknownError');
      }
      return get(k);
    };
    eq('a storage error while reading: an error (tried again), still waiting', [String(await outcome(deliverVersion(tr, on))).startsWith('error'), (await driveCopy(tr.key))?.state], [true, 'pending']);
    docs.get = get;
    eq('… then sent', await deliverVersion(tr, on), 'sent');
    const dm = await keep('damaged');
    await db.docs.put({ key: dm.key, state: new Uint8Array([1, 2, 3, 4]), updatedAt: 1 } as never);
    eq('a damaged row: kept on the device, never sent', [await deliverVersion(dm, on), drive.marked({ aidraftVer: 'v', vid: versionId(dm.key) }).length], ['local', 0]);
    const gn = await keep('gone');
    await db.docs.delete('vinf:' + gn.key);
    eq('its description gone: nothing sent, the copy row dropped', [await deliverVersion(gn, on), await db.docs.get('vdrv:' + gn.key)], ['gone', undefined]);
  }

  // ---- the kept ID taken by another file; an upload Drive never lets start; the reserve counts the version
  {
    fresh();
    await db.docs.clear();
    const it = await keep('occupied');
    await deliverVersion(await keep('first'), on); // the folders
    const folder = drive.folders({ aidraftVer: 'folder' })[0].id;
    drive.add({ id: 'occupied', name: 'cizí', parents: [folder], appProperties: { aidraftVer: 'v', vid: 'someone' }, content: 'x' });
    await setDriveCopy(it.key, { id: 'occupied' });
    eq('the kept ID taken by another file: an error, the ID dropped', [String(await outcome(deliverVersion(it, on))).startsWith('error'), (await driveCopy(it.key))?.id], [true, undefined]);
    eq('… next time a new ID: sent, the other file untouched', [await deliverVersion(it, on), (await driveCopy(it.key))?.fileId !== 'occupied', drive.files.get('occupied')!.content], ['sent', true, 'x']);

    const big = await keep('y'.repeat(5 * 1024 * 1024));
    drive.intercept = (m, u) => (m === 'POST' && u.searchParams.get('uploadType') === 'resumable' ? new Response('', { status: 200 }) : undefined);
    eq('no upload session (large): an error the first times', String(await outcome(deliverVersion(big, on))).startsWith('error'), true);
    eq('… and from the third attempt kept on the device (never for ever)', await deliverVersion({ ...big, attempts: 2 }, on), 'local');
    drive.intercept = null;

    // A Drive account's files of another owner marked as the project's versions: never counted, never found
    drive.add({ id: 'theirsBig', name: 'x', parents: [folder], appProperties: { aidraftVer: 'v', of: 'P1', vid: 'zz' }, content: 'q'.repeat(VERSIONS_LIMIT_BYTES), ownedByMe: false });
    eq('another owner\'s files with the marks: not counted in the limit', await deliverVersion(await keep('not theirs'), on), 'sent');
    drive.files.delete('theirsBig');

    const rv = await keep('reserve');
    const size = new TextEncoder().encode(JSON.stringify(JSON.parse((await readVersion(rv.key, 'u1'))!.content))).length;
    drive.limit = 15 * 1024 ** 3;
    const set = (free: number) => (drive.otherUsage = drive.limit! - free - (drive.usage() - drive.otherUsage));
    set(reserveOf(drive.limit) + Math.floor(size / 2));
    eq('free space above the reserve, but not with the version: kept on the device (full)', await deliverVersion(rv, on), 'full');
    const rv2 = await keep('reserve 2');
    set(reserveOf(drive.limit) + size + 1000);
    eq('… with room for it: sent', await deliverVersion(rv2, on), 'sent');
    drive.limit = null;
    drive.otherUsage = 0;
  }

  // ---- reading a version file from Drive (part 2): never past the cap, SHA-256 of the raw bytes, UTF-8 only
  {
    fresh();
    await db.docs.clear();
    const it = await keep('stáhnout');
    await deliverVersion(it, on);
    const f = drive.marked({ aidraftVer: 'v' })[0];
    drive.chunk = 1000;
    const got = await readVersionFile(f.id, 10 * 1024 * 1024);
    eq('read back: the same text, its SHA-256 the mark\'s and Drive\'s', [got.text === f.content, got.sha256 === f.appProperties.sha, got.sha256 === (await versionFileMeta(f.id))?.sha256Checksum], [true, true, true]);
    const size = new TextEncoder().encode(f.content!).length;
    eq('past the cap: refused (DriveVersionTooLarge)', await readVersionFile(f.id, size - 1).then(() => 'read', (e: unknown) => (e instanceof DriveVersionTooLarge ? 'too large' : String(e))), 'too large');
    eq('… exactly the cap: read', (await readVersionFile(f.id, size)).text === f.content, true);
    drive.intercept = (m, u) => (u.searchParams.get('alt') === 'media' ? new Response(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])) : undefined);
    eq('not UTF-8: refused', await readVersionFile(f.id, 1000).then(() => 'read', (e: unknown) => (e instanceof DriveVersionNotText ? 'not text' : String(e))), 'not text');
    drive.intercept = null;
    eq('an ID that is not Drive\'s: never asked', [await versionFileMeta('../x?alt=media'), await readVersionFile('a/b', 10).then(() => 'read', (e: unknown) => (e instanceof DriveVersionNotText ? 'refused' : String(e)))], [undefined, 'refused']);
    eq('metadata read again: owner, trash, type, created, checksum', await versionFileMeta(f.id).then((m) => m && [m.ownedByMe, m.trashed, m.mimeType, typeof m.createdTime, /^[0-9a-f]{64}$/.test(m.sha256Checksum ?? '')]), [true, false, 'application/json', 'string', true]);
    eq('a file gone: undefined', await versionFileMeta('nonexistent'), undefined);
    drive.chunk = 64 * 1024;
  }

  // ---- part 2: names on Drive (2A, 8A) – a new file's marks, a rename through the outbox, files moved or gone
  {
    fresh();
    await db.docs.clear();
    const long = 'Ž'.repeat(100); // 200 bytes
    const it = await keep('jména', { name: long });
    await deliverVersion(it, on);
    const f = drive.marked({ aidraftVer: 'v' })[0];
    const bytes = (s: string) => new TextEncoder().encode(s).length;
    eq('a named file: its name and pages/scenes/words marked, the name clipped to fit 124 bytes', [f.appProperties.nm === 'Ž'.repeat(60), f.appProperties.st, bytes('nm') + bytes(f.appProperties.nm) <= 124], [true, '1/1/1', true]);
    eq('nameMark keeps whole characters', [nameMark('ab'), nameMark('😀'.repeat(40)).length, bytes(nameMark('😀'.repeat(40)))], ['ab', 60, 120]);
    // Renamed on the device: the item goes through the outbox, the file gets the name
    const r1 = await rename(it.key, 'Druhý draft');
    eq('renamed: queued, the copy still sent', [r1?.key, (await driveCopy(it.key))?.state], [it.key, 'sent']);
    const v0 = f.version;
    eq('delivered: its file renamed (name, mark, description), its content untouched', [await deliverVersion(r1!, on), /– Druhý draft\.aidraft\.json$/.test(f.name), f.appProperties.nm, f.appProperties.kind, /Druhý draft/.test(f.description ?? ''), f.version > v0, f.parents.length], ['renamed', true, 'Druhý draft', 'named', true, true, 1]);
    eq('… the copy knows the name its file has', (await driveCopy(it.key))?.sentName, 'Druhý draft');
    const n = drive.log.length;
    eq('… the same item again (another of the same rename): nothing asked of Drive', [await deliverVersion(r1!, on), drive.log.length - n], ['gone', 0]);
    // Offline: the rename waits in the outbox (an error = tried again), then goes
    const r2 = await rename(it.key, 'Třetí');
    drive.intercept = () => {
      throw new TypeError('Failed to fetch');
    };
    eq('offline: an error (tried again), the name waits', [await outcome(deliverVersion(r2!, on)), f.appProperties.nm], ['error:TypeError', 'Druhý draft']);
    drive.intercept = null;
    eq('… online: renamed', [await deliverVersion(r2!, on), f.appProperties.nm], ['renamed', 'Třetí']);
    // An automatic version sent, then named: kind and name on Drive
    const au = await keep('auto', { kind: 'auto', name: '', at: Date.now() - 3 * 24 * 3600_000 });
    await deliverVersion(au, on);
    const fa = drive.marked({ aidraftVer: 'v', vid: versionId(au.key) })[0];
    eq('an automatic file: kind auto, no name mark', [fa.appProperties.kind, 'nm' in fa.appProperties], ['auto', false]);
    eq('… named later: the same file named (never a second one)', [await deliverVersion((await rename(au.key, 'Ponechaná'))!, on), fa.appProperties.kind, fa.appProperties.nm, drive.marked({ aidraftVer: 'v', vid: versionId(au.key) }).length], ['renamed', 'named', 'Ponechaná', 1]);
    // Moved out of the versions folder by the user: read only – never renamed
    fa.parents = ['root'];
    const nm = fa.name;
    eq('a file moved out of the versions folder: not renamed (read only)', [await deliverVersion((await rename(au.key, 'Jinde'))!, on), fa.name, fa.appProperties.nm], ['sent', nm, 'Ponechaná']);
    // In the Drive trash (pruned elsewhere) with this very content: taken back and renamed (decision 1)
    f.trashed = true;
    eq('its file in the Drive trash, the same content: back from the trash, renamed, no second file', [await deliverVersion((await rename(it.key, 'Čtvrtá'))!, on), f.trashed, f.appProperties.nm, drive.marked({ aidraftVer: 'v', vid: versionId(it.key) }, true).length, (await driveCopy(it.key))?.fileId === f.id], ['restored', false, 'Čtvrtá', 1, true]);
    // In the trash with other content (changed there): never taken back – sent anew as a new file
    f.trashed = true;
    f.content = f.content!.replace('jména', 'jinak');
    const r5 = await deliverVersion((await rename(it.key, 'Pátá'))!, on);
    const fresh5 = drive.marked({ aidraftVer: 'v', vid: versionId(it.key) });
    eq('in the trash with other content: left there, the version sent anew (a new file with its name)', [r5, f.trashed, fresh5.length, fresh5[0]?.id !== f.id, fresh5[0]?.appProperties.nm, (await driveCopy(it.key))?.fileId === fresh5[0]?.id], ['sent', true, 1, true, 'Pátá', true]);
    // Deleted on Drive for good: sent anew
    const it2b = await keep('smazaná');
    await deliverVersion(it2b, on);
    drive.files.delete((await driveCopy(it2b.key))!.fileId!);
    eq('deleted on Drive: sent anew', [await deliverVersion((await rename(it2b.key, 'Znovu'))!, on), drive.marked({ aidraftVer: 'v', vid: versionId(it2b.key) }).length], ['sent', 1]);
    // Someone else's file under the kept file ID: never touched
    const it3 = await keep('cizí');
    await deliverVersion(it3, on);
    const f3 = drive.marked({ aidraftVer: 'v', vid: versionId(it3.key) })[0];
    f3.appProperties.vid = 'jiná-verze';
    eq('a file that is not this version\'s any more: never renamed (the version sent anew)', [await deliverVersion((await rename(it3.key, 'X'))!, on), f3.appProperties.nm, (await driveCopy(it3.key))?.fileId !== f3.id], ['sent', 'Verze', true]);
    // Turned off: a rename stays on the device
    const it4 = await keep('vypnuto');
    await deliverVersion(it4, on);
    eq('Drive versions off: a rename is not sent', [await deliverVersion((await rename(it4.key, 'Y'))!, { enabled: () => false }), drive.marked({ aidraftVer: 'v', vid: versionId(it4.key) })[0].appProperties.nm], ['gone', 'Verze']);
    // Found from an earlier attempt and named meanwhile: the found file gets the name
    const it5 = await keep('nalezená', { name: 'Stará' });
    await deliverVersion(it5, on);
    await setDriveCopy(it5.key, { state: 'pending', fileId: undefined });
    const seen = (await listVersions('u1', 'drive:P1')).find((v) => v.key === it5.key)!.updatedAt;
    await nameVersion(it5.key, seen, 'Nová', 'u1');
    eq('found again (an earlier attempt\'s file) after a rename: that file named', [await deliverVersion(it5, on), drive.marked({ aidraftVer: 'v', vid: versionId(it5.key) }).map((x) => x.appProperties.nm)], ['found', ['Nová']]);
  }

  // ---- part 2: why a copy stays on the device; asking again; once a run for named ones (7A)
  {
    fresh();
    await db.docs.clear();
    const why = async (it: Item) => (await driveCopy(it.key))?.why;
    const off = await keep('off');
    await deliverVersion(off, { enabled: () => false });
    drive.files.get('P1')!.ownedByMe = false;
    const host = await keep('host');
    await deliverVersion(host, on);
    drive.files.get('P1')!.ownedByMe = true;
    const mi = await keep('mi');
    for (const k of await db.docs.where('key').startsWith('vimg:').primaryKeys()) await db.docs.delete(k);
    await deliverVersion(mi, on);
    eq('why: turned off, not the own project, an image missing', [await why(off), await why(host), await why(mi)], ['off', 'not-own', 'missing-image']);
    drive.limit = 1;
    const fu = await keep('full', { extra: { bible: {} } });
    eq('why: a full Drive', [await deliverVersion(fu, on), await why(fu)], ['full', 'full']);
    drive.limit = null;
    // Asked again by the user: queued (pending, why gone); one queued or sent: not again
    const c = catcher();
    eq('retry: queued, pending, why gone', [await retryDriveCopy(fu.key, 'u1', c.to()), (await driveCopy(fu.key))?.state, (await driveCopy(fu.key))?.why, c.items.length], [true, 'pending', undefined, 1]);
    eq('… sent then', await deliverVersion(c.items[0], on), 'sent');
    eq('a sent one: never asked again', await retryDriveCopy(fu.key, 'u1', c.to()), false);
    eq('another account\'s: never', await retryDriveCopy(off.key, 'u2', c.to()), false);
    // Once a run: named ones kept for a full Drive or the limit go again; others (turned off, auto) not
    await setDriveCopy(host.key, { state: 'limit', why: 'limit' });
    const au = await keep('auto', { kind: 'auto', name: '' });
    await setDriveCopy(au.key, { state: 'full', why: 'full' });
    const c2 = catcher();
    eq('once a run: the named ones kept for full/limit queued again', [await retryNamedCopies('u1', () => c2.to()), c2.items.map((i) => i.key)], [1, [host.key]]);
    eq('… nobody signed in: none', await retryNamedCopies(null, () => c2.to()), 0);
    eq('the dialog\'s copies: this account\'s of this project', [...(await driveCopiesOf('u1', 'drive:P1')).keys()].length, 5);
  }

  // ---- part 2: pruning on Drive (1A) – 3 newest, one a day for 30 days, one a week for 6 months; room for the new one
  {
    const D = 24 * 3600_000;
    const T = Date.UTC(2026, 5, 15, 12);
    const plan = (ages: number[], used = 0, need = 0) => drivePrunePlan(ages.map((a, i) => ({ id: `f${i}`, at: T - a, size: 1 })), used, need, T);
    eq('plan: the 3 newest stay (even of one day)', plan([1, 2, 3].map((h) => h * 3600_000)), []);
    eq('plan: a 4th of the same day goes', plan([1, 2, 3, 4].map((h) => h * 3600_000)), ['f3']);
    eq('plan: then one a day (the newest of it)', plan([1e3, 2e3, 3e3, 2 * D, 2 * D + 3600_000, 3 * D]), ['f4']);
    eq('plan: after 30 days one a week, after 6 months none', plan([1e3, 2e3, 3e3, 40 * D, 40 * D + 3600_000, 200 * D]), ['f5', 'f4']);
    const five = [{ id: 'a', at: T - 1, size: 10 }, { id: 'b', at: T - 2, size: 10 }, { id: 'c', at: T - 3, size: 10 }, { id: 'd', at: T - 5 * D, size: 50 }, { id: 'e', at: T - 9 * D, size: 50 }];
    eq('plan: over the limit the oldest kept go (never the 3 newest)', drivePrunePlan(five, 130, 30, T, true, 120), ['e']);
    eq('plan: … until it fits', drivePrunePlan(five, 170, 30, T, true, 120), ['e', 'd']);
    eq('plan: never the newest 3 when nothing else is there', drivePrunePlan([{ id: 'a', at: T - 1, size: 100 }, { id: 'b', at: T - 2, size: 100 }, { id: 'c', at: T - 3, size: 100 }], 300, 30, T, true, 120), []);
    eq('plan: room only when it then fits (else nothing trashed for it)', drivePrunePlan(five, 250, 30, T, true, 120), []);
    eq('plan: no room on the Drive: nothing trashed for room', drivePrunePlan(five, 130, 30, T, false, 120), []);
    eq('plan: room needing more files than a run may trash: nothing for room', drivePrunePlan(five, 170, 30, T, true, 120, 1), []);
    eq('plan: exactly at the limit fits (nothing for room)', drivePrunePlan(five, 90, 30, T, true, 120), []);
    // Boundaries: days in UTC, 30 days, weeks Monday–Sunday (UTC), 6 months
    const B = Date.UTC(2026, 5, 10); // a midnight 5 days before T
    const at = (list: number[]) => drivePrunePlan(list.map((t, i) => ({ id: `x${i}`, at: t, size: 1 })), 0, 0, T);
    eq('plan: 23:59:59.999 and the next 00:00 UTC are two days (both kept)', at([T - 1e3, T - 2e3, T - 3e3, B - 1, B]), []);
    eq('plan: 30 days less 1 ms is daily, the day after in the weekly part', at([T - 1e3, T - 2e3, T - 3e3, T - (30 * D - 1), T - (31 * D), T - (32 * D)]), ['x5']);
    eq('plan: a Sunday and the next Monday (36 and 35 days) are two weeks (both kept)', at([T - 1e3, T - 2e3, T - 3e3, T - 35 * D, T - 36 * D]), []);
    eq('plan: 6 months less an hour kept, an hour past it goes', at([T - 1e3, T - 2e3, T - 3e3, T - (183 * D - 3600_000), T - (183 * D + 3600_000)]), ['x4']);

    fresh();
    await db.docs.clear();
    const folder = drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    let n = 0;
    const auto = (age: number, more: Partial<{ kind: string; parents: string[]; ownedByMe: boolean; vid: string; reportedSize: string }> = {}) =>
      drive.add({
        id: `A${n}`,
        name: `a${n}`,
        parents: more.parents ?? [folder.id],
        appProperties: { aidraftVer: 'v', of: 'P1', vid: more.vid ?? `t${n++}-x`, kind: more.kind ?? 'auto', at: String(T - age) },
        content: '{}',
        ownedByMe: more.ownedByMe ?? true,
        ...(more.reportedSize ? { reportedSize: more.reportedSize } : {}),
      }).id;
    const h1 = auto(3600_000);
    const h2 = auto(2 * 3600_000);
    const h3 = auto(3 * 3600_000);
    const h4 = auto(4 * 3600_000); // a 4th of the day: goes
    const d2 = auto(2 * D);
    const d2b = auto(2 * D + 3600_000); // goes
    const w = auto(40 * D);
    const wb = auto(40 * D + 3600_000); // goes
    const old = auto(200 * D); // goes
    const named = auto(300 * D, { kind: 'named' }); // never
    const outside = auto(250 * D, { parents: ['root'] }); // moved out: never
    const theirs = auto(260 * D, { ownedByMe: false }); // not the account's: never
    // Named on this device (its Drive file still says auto, the rename not sent yet): never
    const kept = await keep('named here', { name: 'Ponechaná' });
    const protectedId = auto(210 * D, { vid: versionId(kept.key) });
    const it = await keep('nová', { kind: 'auto', name: '', at: T });
    eq('delivered with pruning: sent', await deliverVersion(it, { ...on, now: () => T }), 'sent');
    const trashed = (id: string) => drive.files.get(id)!.trashed;
    eq('pruned into the trash: the 4th of the day, the older of a day, of a week, past 6 months', [h4, d2b, wb, old].map(trashed), [true, true, true, true]);
    eq('kept: the newest, one a day, one a week', [h1, h2, h3, d2, w].map(trashed), [false, false, false, false, false]);
    eq('never: a named file, one moved out, another owner\'s, one named on this device', [named, outside, theirs, protectedId].map(trashed), [false, false, false, false]);
    eq('nothing deleted (trash only)', drive.log.some((l) => l.startsWith('DELETE')), false);

    // At most DRIVE_PRUNE_MAX a delivery
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    const many = Array.from({ length: 15 }, (_, i) => auto((200 + i) * D));
    await deliverVersion(await keep('n', { kind: 'auto', name: '', at: T }), { ...on, now: () => T });
    eq(`at most ${DRIVE_PRUNE_MAX} a delivery (the oldest first)`, [many.filter(trashed).length, trashed(many[14]), trashed(many[0])], [DRIVE_PRUNE_MAX, true, false]);

    // Changed since listed (another window): left; named in the moment it was trashed: back from the trash
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    auto(1e3); // the newest ones always stay
    auto(2e3);
    auto(3e3);
    const ch = auto(300 * D);
    const race = auto(301 * D);
    let listed = false;
    drive.intercept = (m, u, body) => {
      if (m === 'GET' && u.pathname === '/drive/v3/files') listed = true;
      if (listed && m === 'GET' && u.pathname === `/drive/v3/files/${ch}` && !u.searchParams.get('alt')) drive.files.get(ch)!.version++;
      if (m === 'PATCH' && u.pathname === `/drive/v3/files/${race}` && /"trashed":true/.test(body)) drive.files.get(race)!.appProperties.kind = 'named';
      return undefined;
    };
    await deliverVersion(await keep('r', { kind: 'auto', name: '', at: T }), { ...on, now: () => T });
    drive.intercept = null;
    eq('changed since listed: left; named in the moment: back from the trash', [trashed(ch), trashed(race), drive.files.get(race)!.appProperties.kind], [false, false, 'named']);

    // Room for the new one: the oldest kept automatic one goes; only named ones there: the limit
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    const r1 = auto(1e3);
    const r2 = auto(2e3);
    const r3 = auto(3e3);
    const bigOld = auto(5 * D, { reportedSize: String(VERSIONS_LIMIT_BYTES - 100) });
    const it2 = await keep('místo', { name: 'Pojmenovaná' });
    eq('over the limit: the oldest automatic one (not the 3 newest) to the trash, the version sent', [await deliverVersion(it2, { ...on, now: () => T }), trashed(bigOld), [r1, r2, r3].map(trashed)], ['sent', true, [false, false, false]]);
    drive.add({ id: 'bigNamed', name: 'n', parents: ['VF'], appProperties: { aidraftVer: 'v', of: 'P1', vid: 'zz-z', kind: 'named', at: String(T) }, content: '{}', reportedSize: String(VERSIONS_LIMIT_BYTES) });
    const it3 = await keep('limit');
    eq('only named ones fill it: kept on the device (limit, why limit), nothing named trashed', [await deliverVersion(it3, { ...on, now: () => T }), (await driveCopy(it3.key))?.why, trashed('bigNamed')], ['limit', 'limit', false]);

    // Room that would not help (named ones fill it, one kept automatic one too small): nothing trashed for it
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    [1e3, 2e3, 3e3].forEach((a) => auto(a));
    const small = auto(5 * D, { reportedSize: '10' });
    drive.add({ id: 'named195', name: 'n', parents: ['VF'], appProperties: { aidraftVer: 'v', of: 'P1', vid: 'zz-z', kind: 'named', at: String(T) }, content: '{}', reportedSize: String(VERSIONS_LIMIT_BYTES - 50) });
    const it4 = await keep('nevejde');
    eq('the trash would not make room: kept on the device (limit), the automatic one stays', [await deliverVersion(it4, { ...on, now: () => T }), trashed(small)], ['limit', false]);
    // A full Drive: the trash frees no quota – nothing trashed for room
    drive.files.delete('named195');
    const bigAuto = auto(6 * D, { reportedSize: String(VERSIONS_LIMIT_BYTES - 100) });
    drive.limit = 15 * 1024 ** 3;
    drive.otherUsage = drive.limit - reserveOf(drive.limit);
    const it5 = await keep('plný');
    // (over the project's limit too: that is said first)
    eq('a full Drive: kept on the device, nothing trashed for room', [await deliverVersion(it5, { ...on, now: () => T }), trashed(bigAuto)], ['limit', false]);
    drive.limit = null;
    drive.otherUsage = 0;
    // Exactly at the limit: sent
    drive.files.delete(bigAuto);
    const it6 = await keep('přesně');
    const need6 = new TextEncoder().encode(JSON.stringify(JSON.parse((await readVersion(it6.key, 'u1'))!.content))).length;
    const usedNow = drive.marked({ aidraftVer: 'v' }).reduce((n, f) => n + Number(drive.view(f).size), 0);
    drive.files.get(small)!.reportedSize = String(Number(drive.files.get(small)!.reportedSize) + VERSIONS_LIMIT_BYTES - usedNow - need6);
    eq('the project\'s versions exactly at 200 MB with it: sent', [await deliverVersion(it6, { ...on, now: () => T }), trashed(small)], ['sent', false]);

    // The device's storage failing while checking "named here": never pruned
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    [1e3, 2e3, 3e3].forEach((a) => auto(a));
    const unsure = auto(300 * D);
    const docs = db.docs as unknown as { get: (k: unknown) => Promise<unknown> };
    const get = docs.get.bind(db.docs);
    docs.get = async (k: unknown) => {
      if (typeof k === 'string' && k.startsWith('vinf:ver:u1:t')) throw new Error('UnknownError');
      return get(k);
    };
    await deliverVersion(await keep('chyba', { kind: 'auto', name: '', at: T }), { ...on, now: () => T });
    docs.get = get;
    eq('the device not readable: never pruned (may be named here)', trashed(unsure), false);
    // A damaged description here (may be a named one): never pruned
    await db.docs.put({ key: `vinf:ver:u1:${drive.files.get(unsure)!.appProperties.vid}`, info: { nonsense: true }, updatedAt: 1 });
    await deliverVersion(await keep('chyba2', { kind: 'auto', name: '', at: T + D }), { ...on, now: () => T + D });
    eq('a damaged description here: never pruned', trashed(unsure), false);

    // The device's clock a year ahead: pruning goes by Drive's clock (nothing more goes)
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    const R = Date.now();
    const real = (age: number) => {
      const id = auto(0);
      drive.files.get(id)!.appProperties.at = String(R - age);
      return id;
    };
    const recent = [real(1e3), real(2e3), real(3e3), real(2 * D), real(40 * D)];
    const ahead = auto(0);
    drive.files.get(ahead)!.appProperties.at = String(R + 400 * D); // kept by a device whose clock ran ahead
    await deliverVersion(await keep('hodiny', { kind: 'auto', name: '', at: R }), { ...on, now: () => R + 365 * D });
    eq('a clock a year ahead: nothing pruned that the right clock keeps', recent.map(trashed), [false, false, false, false, false]);
    eq('a time ahead of Drive\'s clock: never pruned, never one of the newest', trashed(ahead), false);

    // Named in another window, or shared, between listing and trashing: never trashed
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    [1e3, 2e3, 3e3].forEach((a) => auto(a));
    const namedThen = auto(300 * D);
    const sharedThen = auto(301 * D);
    const vinfNamed = { proj: 'drive:P1', title: 'Film', name: 'Jinde', kind: 'named', reason: 'manual', at: 1, size: 1, fp: '', owner: 'u1', imgs: [], pages: 1, scenes: 1, words: 1 };
    // The older one is checked first: in that moment it is shared and the other one named here
    let namedNow = false;
    drive.intercept = (m, u) => {
      if (m === 'GET' && u.pathname === `/drive/v3/files/${sharedThen}`) {
        drive.files.get(sharedThen)!.shared = true;
        namedNow = true;
      }
      return undefined;
    };
    const vidNamed = drive.files.get(namedThen)!.appProperties.vid;
    const docs2 = db.docs as unknown as { get: (k: unknown) => Promise<unknown> };
    const get2 = docs2.get.bind(db.docs);
    docs2.get = async (k: unknown) => (k === `vinf:ver:u1:${vidNamed}` && namedNow ? { key: k, info: vinfNamed, updatedAt: 1 } : get2(k));
    await deliverVersion(await keep('mezitím', { kind: 'auto', name: '', at: T }), { ...on, now: () => T });
    docs2.get = get2;
    drive.intercept = null;
    eq('named here or shared right before trashing: never trashed', [trashed(namedThen), trashed(sharedThen)], [false, false]);

    // The account changes while pruning: stopped, nothing trashed under the other account
    fresh();
    await db.docs.clear();
    drive.add({ id: 'VF', name: 'Film', mimeType: 'application/vnd.google-apps.folder', parents: ['aidraft'], appProperties: { aidraftVer: 'folder', of: 'P1' } });
    [1e3, 2e3, 3e3].forEach((a) => auto(a));
    const sw = auto(300 * D);
    drive.intercept = (m, u) => {
      if (m === 'GET' && u.pathname === `/drive/v3/files/${sw}`) setCurrentAccount('u2');
      return undefined;
    };
    eq('the account changed while pruning: NotReady, nothing trashed', [await outcome(deliverVersion(await keep('účet', { kind: 'auto', name: '', at: T }), { ...on, now: () => T })), trashed(sw)], ['notReady', false]);
    drive.intercept = null;
    setCurrentAccount('u1');
  }

  // ---- part 2: the dialog's view of Drive – checked items, the listing kept a minute, reading checked, the trash
  {
    fresh();
    await db.docs.clear();
    forgetListing();
    const a = await keep('seznam', { name: 'Na Disku' });
    await deliverVersion(a, on);
    const f = drive.marked({ aidraftVer: 'v' })[0];
    const folder = f.parents[0];
    const T = Date.now();
    const base = { id: 'X1', name: 'x', size: '10', parents: [folder], appProperties: { aidraftVer: 'v', of: 'P1', vid: 'ab-cd', kind: 'auto', at: String(T - 1000) } };
    const clean = (more: Record<string, unknown> = {}, ap: Record<string, string | undefined> = {}) =>
      cleanDriveVersion({ ...base, ...more, appProperties: { ...base.appProperties, ...ap } as Record<string, string> } as never, 'P1', [folder], T);
    eq('a checked item', clean({}, { nm: 'Jméno\u202E', st: '1/2/3' }), { fileId: 'X1', vid: 'ab-cd', name: 'Jméno', kind: 'auto', at: T - 1000, size: 10, stats: { pages: 1, scenes: 2, words: 3 }, inFolder: true });
    eq('refused: another project\'s, not a version, a bad ID, a bad vid, a time ahead, no time', [clean({}, { of: 'P2' }), clean({}, { aidraftVer: 'folder' }), clean({ id: 'a/b' }), clean({}, { vid: '../x' }), clean({}, { at: String(T + 3 * 24 * 3600_000) }), clean({}, { at: 'x' })], [null, null, null, null, null, null]);
    eq('an unknown kind is named; bad stats none; a bad size 0; elsewhere = not in the folder', [clean({}, { kind: 'x' })?.kind, clean({}, { st: '1/2' })?.stats, clean({ size: '-5' })?.size, clean({ parents: ['root'] })?.inFolder], ['named', null, 0, false]);
    const l1 = await driveListing('P1');
    eq('the listing: the project\'s version, the bytes used', [l1.files.map((x) => [x.fileId, x.name, x.inFolder]), l1.used], [[[f.id, 'Na Disku', true]], Number(drive.view(f).size)]);
    const n = drive.log.length;
    await driveListing('P1');
    eq('… kept a minute (nothing asked again)', drive.log.length - n, 0);
    await deliverVersion(await keep('další'), on);
    eq('… a version sent: listed again', (await driveListing('P1')).files.length, 2);
    // Another account signs in while the listing loads: its answer is never this one's
    forgetListing();
    drive.intercept = (m, u) => {
      if (u.pathname === '/drive/v3/files') setCurrentAccount('u2');
      return undefined;
    };
    eq('the account changed while listing: refused', await outcome(driveListing('P1')), 'notReady');
    drive.intercept = null;
    setCurrentAccount('u1');
    // Reading: checked against the mark and Drive's checksum
    const item = (await driveListing('P1', true)).files.find((x) => x.fileId === f.id)!;
    const r = await readDriveVersion(item, 'P1');
    eq('read from Drive: verified', typeof r === 'object' && [r.verified, r.text === f.content], [true, true]);
    f.content = f.content!.replace('seznam', 'změněno');
    const r2 = await readDriveVersion(item, 'P1');
    eq('changed on Drive: not verified (only „as it is“)', typeof r2 === 'object' && r2.verified, false);
    f.reportedSize = String(VERSIONS_LIMIT_BYTES + 1);
    let media = 0;
    drive.intercept = (m, u) => {
      if (u.searchParams.get('alt') === 'media') media++;
      return undefined;
    };
    eq('over 200 MB: never downloaded', [await readDriveVersion(item, 'P1'), media], ['Verze na Google Disku je větší než 200 MB – nestahuje se.', 0]);
    drive.intercept = null;
    f.reportedSize = undefined;
    f.appProperties.vid = 'jina-verze';
    eq('no longer this version: refused', await readDriveVersion(item, 'P1'), 'Soubor na Google Disku už není touto verzí – nic se nestalo.');
    f.appProperties.vid = item.vid;
    // The trash: only the account's own file in the versions folder
    f.parents = ['root'];
    eq('moved out of the folder: never trashed', [await trashDriveVersion(item, 'P1'), f.trashed], ['Soubor je mimo složku verzí – na Disku ho aplikace nemění.', false]);
    f.parents = [folder];
    f.ownedByMe = false;
    eq('not the account\'s: never trashed', [typeof (await trashDriveVersion(item, 'P1')), f.trashed], ['string', false]);
    f.ownedByMe = true;
    eq('trashed (never deleted)', [await trashDriveVersion(item, 'P1'), f.trashed, drive.files.has(f.id)], [null, true, true]);
    eq('… gone from the listing', (await driveListing('P1')).files.some((x) => x.fileId === f.id), false);
    eq('in the trash: reading refused', await readDriveVersion(item, 'P1'), 'Verze na Google Disku už není (je v koši nebo smazaná).');
  }

  // ---- after G4: shared items never used (8B), Drive's own checksum required (5A), names caught up (2A),
  // a copy gone from Drive sent anew (4A), a rename while the version is being sent, rows of part 1
  {
    fresh();
    await db.docs.clear();
    forgetListing();
    const a = await keep('sdílení');
    await deliverVersion(a, on);
    const root = drive.folders({ aidraftVer: 'root' })[0];
    const folder = drive.folders({ aidraftVer: 'folder' })[0];
    // The versions folder shared (with someone, or handed over): a new one of the account's own
    folder.shared = true;
    const b = await keep('nová složka');
    // Its kept ID is the shared folder's: refused once (a new ID kept), then a new folder
    eq('the kept folder ID is a shared folder\'s: refused once', String(await outcome(deliverVersion(b, on))).startsWith('error'), true);
    await deliverVersion(b, on);
    const fb = drive.marked({ aidraftVer: 'v', vid: versionId(b.key) })[0];
    eq('a shared versions folder: never used, the version in a new folder', [fb.parents[0] !== folder.id, drive.folders({ aidraftVer: 'folder' }).filter((x) => !x.shared).length], [true, 1]);
    folder.shared = false;
    root.shared = true;
    drive.files.delete(drive.folders({ aidraftVer: 'folder' }).find((x) => x.id !== folder.id)?.id ?? '');
    for (const x of drive.folders({ aidraftVer: 'folder' })) x.shared = true;
    const c = await keep('nový kořen');
    await outcome(deliverVersion(c, on));
    await outcome(deliverVersion(c, on));
    await deliverVersion(c, on);
    const fc = drive.marked({ aidraftVer: 'v', vid: versionId(c.key) })[0];
    eq('a shared root and folder: never used', [!!drive.files.get(fc.parents[0])!.shared, !!drive.files.get(drive.files.get(fc.parents[0])!.parents[0])!.shared], [false, false]);
    // A shared version file: never found as the version's, never listed, renamed, trashed or read
    const fa = drive.marked({ aidraftVer: 'v', vid: versionId(a.key) })[0];
    fa.shared = true;
    forgetListing();
    eq('a shared version file: not listed', (await driveListing('P1')).files.some((x) => x.fileId === fa.id), false);
    const itemA = { fileId: fa.id, vid: versionId(a.key), name: '', kind: 'named' as const, at: 1, size: 1, stats: null, inFolder: true };
    eq('… never read or trashed', [await readDriveVersion(itemA, 'P1'), await trashDriveVersion(itemA, 'P1'), fa.trashed], ['Soubor na Google Disku je sdílený s někým dalším – aplikace ho jako verzi nepoužije.', 'Soubor na Google Disku je sdílený s někým dalším – aplikace ho jako verzi nepoužije.', false]);
    eq('… never renamed (the version sent anew, its own file)', [await deliverVersion((await rename(a.key, 'Sdílená'))!, on), fa.appProperties.nm, drive.marked({ aidraftVer: 'v', vid: versionId(a.key) }).some((x) => x.id !== fa.id && !x.shared)], ['sent', 'Verze', true]);

    // No checksum from Drive: never verified (only "as it is")
    const d = await keep('bez otisku');
    await deliverVersion(d, on);
    const fd = drive.marked({ aidraftVer: 'v', vid: versionId(d.key) })[0];
    fd.noChecksum = true;
    const rd = await readDriveVersion({ fileId: fd.id, vid: versionId(d.key), name: '', kind: 'named', at: 1, size: 1, stats: null, inFolder: true }, 'P1');
    eq('no SHA-256 from Drive: not verified', typeof rd === 'object' && rd.verified, false);

    // Names caught up once a run: a copy sent before names went to Drive (part 1's row), still auto there
    fresh();
    await db.docs.clear();
    const old = await keep('část 1', { kind: 'auto', name: '' });
    await deliverVersion(old, on);
    const fo = drive.marked({ aidraftVer: 'v' })[0];
    const seen = (await listVersions('u1', 'drive:P1'))[0].updatedAt;
    await nameVersion(old.key, seen, 'Pojmenovaná dřív', 'u1'); // named then without names going to Drive
    await db.docs.put({ key: `vdrv:${old.key}`, info: { state: 'sent', proj: 'drive:P1', owner: 'u1', kind: 'auto', at: 1, day: '', fp: '', fileId: fo.id }, updatedAt: 1 });
    const cu = catcher();
    eq('once a run: a named version whose file is still auto there queued', [await retryNamedCopies('u1', () => cu.to()), cu.items.map((i) => i.key)], [1, [old.key]]);
    eq('… delivered: its file named on Drive', [await deliverVersion(cu.items[0], on), fo.appProperties.kind, fo.appProperties.nm], ['renamed', 'named', 'Pojmenovaná dřív']);
    const cu2 = catcher();
    eq('… the next run: nothing (caught up)', await retryNamedCopies('u1', () => cu2.to()), 0);

    // A copy gone from Drive (the dialog's listing says so): sent anew on asking
    fo.trashed = true;
    const cg = catcher();
    eq('sent, still there: not asked again', await retryDriveCopy(old.key, 'u1', cg.to()), false);
    eq('sent, gone from Drive: queued anew (pending, no old file or ID)', [await retryDriveCopy(old.key, 'u1', cg.to(), Date.now(), true), await driveCopy(old.key).then((x) => x && [x.state, x.fileId, x.id])], [true, ['pending', undefined, undefined]]);
    eq('… delivered: a new file', [await deliverVersion(cg.items[0], on), drive.marked({ aidraftVer: 'v' }).length], ['sent', 1]);

    // Renamed while it is being sent: the delivery sends the old name, the next item the new one
    fresh();
    await db.docs.clear();
    const rv = await keep('souběh', { name: 'Před' });
    let next: Item | null = null;
    drive.intercept = (m, u) => {
      if (m === 'POST' && u.pathname.startsWith('/upload/') && !next) void rename(rv.key, 'Po').then((i) => (next = i));
      return undefined;
    };
    eq('renamed while being sent: sent with the name it read', await deliverVersion(rv, on), 'sent');
    drive.intercept = null;
    await new Promise((r) => setTimeout(r, 50));
    const fr = drive.marked({ aidraftVer: 'v' })[0];
    eq('… the rename\'s own item then renames the file', [next !== null, await deliverVersion(next!, on), fr.appProperties.nm], [true, 'renamed', 'Po']);
  }

  // ---- large content: the resumable upload
  {
    fresh();
    await db.docs.clear();
    const it = await keep('x'.repeat(5 * 1024 * 1024));
    eq('over 4 MB: uploaded (resumable), one file', [await deliverVersion(it, on), drive.log.some((l) => l === 'POST /upload/drive/v3/files?resumable'), drive.marked({ aidraftVer: 'v' }).length], ['sent', true, 1]);

    // #654: the connection cut in the middle, and still away when Drive is asked: the next delivery sends the rest
    /** One try whose connection is cut after `n` bytes and stays away for the rest of the call. */
    const cut = async (n: number, run: () => Promise<unknown>) => {
      drive.cuts = [n];
      drive.parts = [];
      let away = false;
      drive.intercept = (_m, u) => {
        if (drive.parts.length) away = true;
        if (away) throw new TypeError(`error sending request for url (${u.href})`);
        return undefined;
      };
      const e = await run().then(() => null, (x: unknown) => x as Error);
      drive.intercept = null;
      const parts = drive.parts;
      drive.parts = [];
      return { e, parts };
    };
    for (const [n, rest] of [[1_500_000, ['?', '1500000']], [99_000_000, []]] as [number, string[]][]) {
      fresh();
      await db.docs.clear();
      const v = await keep('ž'.repeat(1024 * 1024));
      const first = await cut(n, () => deliverVersion(v, on));
      eq(`#654 version: cut after ${n} bytes – an error without the upload's address`, [first.parts, !!first.e, /upload_id|upload\/drive/.test(`${first.e?.message} ${first.e?.stack}`)], [['0'], true, false]);
      const again = await deliverVersion(v, on);
      const made = drive.marked({ aidraftVer: 'v' });
      eq('… the next delivery sends only the rest (or finds the file that was finished), one file, whole', [again, drive.parts, drive.log.filter((l) => l.endsWith('?resumable')).length, made.length, made[0]?.content?.includes('ž'.repeat(1024 * 1024))], [n > 10_000_000 ? 'found' : 'sent', rest, 1, 1, true]);
    }

    // A new project: the same IDs = the same upload; one folder, one file
    fresh();
    const text = project('ř'.repeat(1024 * 1024));
    let ids: { folder: string; file: string } | undefined;
    let sum = '';
    const pend = (i: { folder: string; file: string }, x: string) => void ([ids, sum] = [i, x]);
    const p1 = await cut(1_000_000, () => createDriveProject('Velký', text, undefined, { onPending: pend }));
    const p2 = await createDriveProject('Velký', text, undefined, { ids, known: [sum], onPending: pend });
    eq('#654 new project: cut, the next call sends only the rest – one folder, one file, whole', [!!p1.e, drive.parts, p2.name, drive.files.get(p2.file.id)?.content === text, [...drive.files.values()].filter((f) => f.name.startsWith('Velký')).length], [true, ['?', '1000000'], 'Velký', true, 2]);

    // All of it arrived, the answer didn't: the file is looked at before it is taken – trashed or changed since = left alone
    for (const since of ['nothing', 'trashed', 'edited'] as const) {
      fresh();
      ids = undefined;
      const c1 = await cut(99_000_000, () => createDriveProject('Velký', text, undefined, { onPending: pend }));
      const f = drive.files.get(ids!.file)!;
      if (since === 'trashed') f.trashed = true;
      if (since === 'edited') f.content = project('jinde');
      const was = JSON.stringify(f);
      const c2 = await createDriveProject('Velký', text, undefined, { ids, known: [sum], onPending: pend });
      eq(
        `#654 new project: arrived whole, ${since} since`,
        [!!c1.e, c2.file.id === f.id, c2.name, JSON.stringify(f) === was, drive.files.get(c2.file.id)?.content === text, drive.parts.filter((x) => x !== '?').length],
        since === 'nothing' ? [true, true, 'Velký', true, true, 0] : [true, false, 'Velký (2)', true, true, 1],
      );
    }
    fresh();
    const made = (t?: string) => createVersionFile('aidraft', 'ver1', 'v', '', { of: 'P1', vid: 'v', sha: 's', kind: 'named', at: '1' }, t ?? text);
    await cut(99_000_000, () => made());
    drive.files.get('ver1')!.trashed = true;
    const tr = await made().then(() => null, (x: unknown) => x as { status?: number });
    eq('#654 version: arrived whole but trashed since – not taken for sent', [tr?.status, drive.parts], [409, ['?']]);
  }

  // ---- the outbox: versions counted apart from changes; a full Drive for versions never refuses the target
  {
    fresh();
    await db.docs.clear();
    await db.sync_queue.clear();
    connectivity.report(true);
    const q = new SyncQueue({ locks: null, busyMs: () => 20 });
    type St = { pending: number; versions: number; refused: unknown };
    let st: St | null = null;
    q.subscribe((s) => (st = s as unknown as St));
    q.register('drive-save', async () => {
      throw new NotReady('nic');
    });
    const { versionDelivery } = await import('../src/cloud/driveversions');
    drive.limit = 1; // full
    q.register('drive-version', versionDelivery(on), { exclusive: true });
    const r = await addVersion(
      { proj: 'drive:P1', title: 'Film', name: 'Q', kind: 'named', reason: 'manual', content: project('queue'), stats: { pages: 1, scenes: 1, words: 1 }, owner: 'u1' },
      Date.now(),
      { enqueue: (key, write) => q.enqueue('drive-version', key, 'drive:P1', false, 'u1', write) },
    );
    eq('a version queued: counted as a version, not a change', [(st as unknown as St).pending, (st as unknown as St).versions], [0, 1]);
    await q.enqueue('drive-save', 'P1', project('save'), true, 'u1');
    eq('queued: one change and one version, counted apart', [(st as unknown as St).pending, (st as unknown as St).versions], [1, 1]);
    await q.flush();
    const key = r.kind === 'added' ? r.key : '';
    eq('a full Drive: the version kept on the device, its item done, the target never refused', [(await driveCopy(key))?.state, (st as unknown as St).versions, (st as unknown as St).refused], ['full', 0, null]);
    eq('the project\'s change still waits (unaffected)', (st as unknown as St).pending, 1);
    await db.sync_queue.clear();
    // Versions take one lane: several long uploads never hold back the project's own saves. The same queue
    // (a second one on the same table would deliver this one's items from its own timers).
    const q2 = q;
    let active = 0;
    let most = 0;
    const order: string[] = [];
    // A version may start before the save is even queued (each enqueue wakes the queue): it waits for the
    // save's delivery – at most 10 s, so a save held behind the versions still ends with "v" first – and
    // the order is checked on deliveries, not on how fast a busy machine queues the items (#363).
    let saved = () => undefined as void;
    const save = new Promise<void>((r) => (saved = r));
    q2.register(
      'drive-version',
      async () => {
        most = Math.max(most, ++active);
        await Promise.race([save, new Promise((r) => setTimeout(r, 10_000))]);
        await new Promise((r) => setTimeout(r, 20));
        order.push('v');
        active--;
      },
      { lanes: 1 },
    );
    q2.register('drive-save', async () => {
      order.push('s');
      saved();
    });
    for (let i = 0; i < 5; i++) await q2.enqueue('drive-version', `ver:u1:lane${i}`, 'drive:P1', false, 'u1');
    await q2.enqueue('drive-save', 'P1', project('save'), true, 'u1');
    await q2.flush();
    await q2.flush();
    eq('versions one at a time, the save delivered first (not behind them), every one delivered', [most, order[0], order.length], [1, 's', 6]);
    await db.sync_queue.clear();
    eq('nothing is ever deleted on Drive (no DELETE request in any scenario)', drive.log.some((l) => l.startsWith('DELETE')), false);
  }
}

main()
  .catch((e) => {
    fails++;
    console.log('FAIL crashed', e);
  })
  .finally(() => {
    console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
    process.exit(fails ? 1 : 0);
  });
