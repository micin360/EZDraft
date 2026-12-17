// Versions of Drive projects on the owner's Drive too (#184, D-125): the outbox handler against a Drive
// with state (tests/fakes/drive.ts) – one file per version also after retries, the marks, the tree apart
// from the projects, only the owner's own project, the account, the limit and the reserve, a full Drive
// without a loop, the queue counted apart.
import './offline-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
import { FakeDrive } from './fakes/drive';
const { setCurrentAccount, db } = await import('../src/local/db');
const { scaleDriveTimeouts, listDriveProjects, createVersionFile, DriveTimeout } = await import('../src/cloud/drive');
const { addVersion, driveCopy, readVersion } = await import('../src/local/versions');
const { deliverVersion, VERSIONS_LIMIT_BYTES, reserveOf, versionId, versionFileName } = await import('../src/cloud/driveversions');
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
    eq('in AIDraft/Verze projektů/<project> (marked folders)', [root.name, root.appProperties.aidraftVer, drive.files.get(root.parents[0])!.name, folder.name, folder.appProperties], ['Verze projektů', 'root', 'AIDraft', 'Film', { aidraftVer: 'folder', of: 'P1' }]);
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
    eq('… the retry (the list not showing it yet) gets 409 for the ID and takes that file', [await deliverVersion(it2, on), drive.marked({ aidraftVer: 'v', vid: versionId(it2.key) }).length], ['sent', 1]);
    hideList = false;
    drive.intercept = null;
    // Something else under the ID (another file): never taken, a new ID next time
    const folder = drive.folders({ aidraftVer: 'folder' })[0].id;
    drive.add({ id: 'taken', name: 'cizí', parents: [folder], appProperties: { aidraftVer: 'v', vid: 'other' }, content: 'x' });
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
    eq('a project in the trash: kept on the device', await deliverVersion(tr, on), 'local');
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

  // ---- large content: the resumable upload
  {
    fresh();
    await db.docs.clear();
    const it = await keep('x'.repeat(5 * 1024 * 1024));
    eq('over 4 MB: uploaded (resumable), one file', [await deliverVersion(it, on), drive.log.some((l) => l === 'POST /upload/drive/v3/files?resumable'), drive.marked({ aidraftVer: 'v' }).length], ['sent', true, 1]);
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
    await q.enqueue('drive-save', 'P1', project('save'), true, 'u1');
    eq('queued: one change and one version, counted apart', [(st as unknown as St).pending, (st as unknown as St).versions], [1, 1]);
    await q.flush();
    const key = r.kind === 'added' ? r.key : '';
    eq('a full Drive: the version kept on the device, its item done, the target never refused', [(await driveCopy(key))?.state, (st as unknown as St).versions, (st as unknown as St).refused], ['full', 0, null]);
    eq('the project\'s change still waits (unaffected)', (st as unknown as St).pending, 1);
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
