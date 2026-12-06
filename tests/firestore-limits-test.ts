// Issues #61, #30 (D-083): the shared project's outbox never blocks on Firestore's size limits. The
// real yjsDelivery, SyncQueue and FirestoreTransport against an in-memory Firestore that enforces the
// limits (tests/fakes/firebase.ts `limits`): a document ≤ 1 MiB, a commit ≤ 10 MiB.
import './offline-setup';
import * as Y from 'yjs';
import { bytes, commitHook, commits, limits, store } from './fakes/firebase';
import { createCloudProject, FirestoreTransport } from '../src/cloud/firestore';
import { yjsDelivery, type LiveSession } from '../src/cloud/session';
import { SyncQueue } from '../src/local/syncqueue';
import { connectivity } from '../src/local/connectivity';
import { db, setCurrentAccount } from '../src/local/db';
import { DOC_BYTES } from '../src/cloud/updatelog';
import type { TransportHandlers } from '../src/cloud/transport';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean | Promise<boolean>, ms = 5_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await c()) return true;
    await wait(5);
  }
  return false;
}

// Incompressible "image" data as a data: URL (deterministic).
let seed = 99;
const b64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const image = (n: number) => {
  let s = 'data:image/jpeg;base64,';
  for (let i = 0; i < n; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    s += b64[seed & 63];
  }
  return s;
};

const user = { uid: 'u1', name: 'Eva', email: '', photo: null } as never;
function project(pid: string) {
  store.set(`projects/${pid}`, { owner: 'u1', link: 'edit', visitors: [], stateVersion: '' });
}
/** A reader connected to the project: its document, how many updates it got, its statuses. */
async function reader(pid: string) {
  const doc = new Y.Doc();
  const st: string[] = [];
  let n = 0;
  const h: TransportHandlers = {
    update: (u) => {
      n++;
      Y.applyUpdate(doc, u);
    },
    peers() {},
    status: (s, m) => st.push(m ? `${s}: ${m}` : s),
  };
  const t = new FirestoreTransport(pid, user, true);
  await t.start(h, () => Y.encodeStateAsUpdate(doc));
  return { doc, t, count: () => n, st };
}
const val = (d: Y.Doc, k: string) => d.getMap('m').get(k);
const keys = (pid: string, sub: string) => [...store.keys()].filter((k) => k.startsWith(`projects/${pid}/${sub}/`));
/** Every commit recorded so far respected the limits (the fake throws otherwise – this checks it saw them). */
const within = () => commits.every((c) => c.bytes <= limits.commitBytes && c.writes <= limits.commitWrites);

limits.on = true;
localStorage.setItem('aidraft.cloud.legacyUid', 'u1');
setCurrentAccount('u1');
connectivity.report(true);

/** A sender window: real transport, real delivery handler, its own queue. */
function sender(pid: string, win: string) {
  const doc = new Y.Doc();
  const t = new FirestoreTransport(pid, user, true);
  const live = new Map<string, LiveSession>([[pid, { t, doc, canWrite: true, uid: 'u1' }]]);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  q.register('yjs', yjsDelivery(live, win), { exclusive: true });
  return { doc, t, live, q, deliver: yjsDelivery(live, win) };
}
const queued = async (pid: string) => db.sync_queue.where('key').equals(pid).toArray();
const enqueueAll = (pid: string, us: Uint8Array[]) =>
  db.sync_queue.bulkAdd(us.map((payload) => ({ kind: 'yjs' as const, key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' })));
const enqueue = (pid: string, payload: Uint8Array) => db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0, uid: 'u1' });

await wait(700); // the constructors' own timers pass with an empty queue

// L1. One update of 1.5 MB (one image): parts, never a document over the limit; a live reader and a
// later one both get it; the sender's own transport does not apply its own parts.
{
  project('pL1');
  const R = await reader('pL1');
  const S = sender('pL1', 'W');
  await S.t.start({ update: () => fails++ && undefined, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
  const author = new Y.Doc();
  let u: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (u = x));
  const img = image(1_500_000);
  author.getMap('m').set('img', img);
  eq('L1 precondition: the update is over 1 MiB', u.length > 1_048_576, true);
  commits.length = 0;
  await enqueue('pL1', u);
  await S.q.flush();
  eq('L1 delivered: queue empty', (await queued('pL1')).length, 0);
  eq('L1 written as parts in state, no update document', [keys('pL1', 'updates').length, keys('pL1', 'state').filter((k) => k.includes('/yp-')).length], [0, 2]);
  eq('L1 parts have no `v` (earlier versions never read nor delete them)', keys('pL1', 'state').every((k) => !('v' in store.get(k)!)), true);
  eq('L1 within the limits', within(), true);
  eq('L1 live reader has it', await until(() => val(R.doc, 'img') === img), true);
  eq('L1 live reader applied it once', R.count(), 1);
  const R2 = await reader('pL1');
  eq('L1 a later reader has it', val(R2.doc, 'img') === img, true);
  await Promise.all([R.t.stop(), R2.t.stop(), S.t.stop()]);
}

// L2. 12 MB in one update: several commits; between them a reader has nothing of it (never a torn update).
{
  project('pL2');
  const R = await reader('pL2');
  const S = sender('pL2', 'W');
  const author = new Y.Doc();
  let u: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (u = x));
  const img = image(12_000_000);
  author.getMap('m').set('img', img);
  commits.length = 0;
  const between: unknown[] = [];
  commitHook.n = 0;
  commitHook.fn = (n) => {
    if (n > 1) between.push(val(R.doc, 'img') === undefined);
    return 'ok';
  };
  await S.deliver([{ kind: 'yjs', key: 'pL2', payload: u, timestamp: 0, attempts: 0, seq: 1 }], async () => {});
  commitHook.fn = null;
  eq('L2 several commits, each within the limits', [commits.length >= 3, within()], [true, true]);
  eq('L2 between commits the reader has nothing of it', between.length >= 2 && between.every((x) => x === true), true);
  eq('L2 then the whole update, applied once', [await until(() => val(R.doc, 'img') === img), R.count()], [true, 1]);
  await R.t.stop();
}

// L3. 40 × 700 kB distinct edits (28 MB): delivered in several commits within the limits.
{
  project('pL3');
  const S = sender('pL3', 'W');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 40; i++) author.getMap('m').set(`k${i}`, image(700_000));
  commits.length = 0; // before queueing: the queue's own timer may start delivering at once
  await enqueueAll('pL3', us);
  await S.q.flush();
  eq('L3 queue empty', (await queued('pL3')).length, 0);
  eq('L3 several commits within the limits', [commits.length >= 5, within()], [true, true]);
  const R = await reader('pL3');
  eq('L3 the server has every edit', Array.from({ length: 40 }, (_, i) => val(R.doc, `k${i}`) === author.getMap('m').get(`k${i}`)).every(Boolean), true);
  await R.t.stop();
}

// L3b. A connection error in the middle: the items of the confirmed commits leave the queue at once,
// the rest stays (counted once); the retry sends only the rest, the server ends up complete.
{
  project('pL3b');
  const S = sender('pL3b', 'W');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 20; i++) author.getMap('m').set(`k${i}`, image(700_000));
  commitHook.n = 0;
  commitHook.fn = (n) => (n === 2 ? 'network' : 'ok');
  await enqueueAll('pL3b', us);
  await S.q.flush();
  commitHook.fn = null;
  const left = await queued('pL3b');
  eq('L3b the first commit left the queue, the rest stays', left.length > 0 && left.length < 20, true);
  eq('L3b the rest counted one failed attempt', left.every((i) => i.attempts === 1), true);
  connectivity.report(true);
  await S.q.flush();
  eq('L3b retry: queue empty', (await queued('pL3b')).length, 0);
  const R = await reader('pL3b');
  eq('L3b the server has every edit', Array.from({ length: 20 }, (_, i) => val(R.doc, `k${i}`) === author.getMap('m').get(`k${i}`)).every(Boolean), true);
  await R.t.stop();
}

// L4. #30: one entity with 3 images saved 30 times offline (27 MB queued) – sent as what the document
// holds now: about one version, not thirty.
{
  project('pL4');
  const S = sender('pL4', 'W');
  const us: Uint8Array[] = [];
  const author = S.doc; // the window's own document (as the session's)
  const onU = (x: Uint8Array) => us.push(x);
  author.on('update', onU);
  const imgs = [image(300_000), image(300_000), image(300_000)];
  for (let i = 0; i < 30; i++) author.getMap('m').set('bible/e1', JSON.stringify({ name: 'Eva', notes: `verze ${i}`, images: imgs }));
  author.off('update', onU);
  commits.length = 0;
  await enqueueAll('pL4', us);
  const total = us.reduce((n, u) => n + u.length, 0);
  await S.q.flush();
  const sent = commits.reduce((n, c) => n + c.bytes, 0);
  eq('L4 precondition: over 20 MB queued', total > 20_000_000, true);
  eq('L4 queue empty', (await queued('pL4')).length, 0);
  eq('L4 sent about one version (< 3 MB on the wire)', sent < 3_000_000, true);
  const R = await reader('pL4');
  eq('L4 the reader has the last version with its images', val(R.doc, 'bible/e1'), JSON.stringify({ name: 'Eva', notes: 'verze 29', images: imgs }));
  await R.t.stop();
}

// L5. Parts written by others: in any order, incomplete, inconsistent, undecodable.
{
  project('pL5');
  const author = new Y.Doc();
  let u: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (u = x));
  author.getMap('m').set('a', image(2_000_000));
  const n = Math.ceil(u.length / DOC_BYTES);
  const part = (g: string, i: number, over: Record<string, unknown> = {}) =>
    store.set(`projects/pL5/state/yp-${g}-${i}`, { y: 'part', group: g, part: i, parts: n, len: u.length, data: bytes(u.subarray(i * DOC_BYTES, (i + 1) * DOC_BYTES)), by: 'u2', client: 'x', at: 1, ...over });
  for (let i = n - 1; i >= 0; i--) part('G', i); // reversed order
  part('H', 0); // incomplete group
  part('B', 0);
  part('B', 1, { parts: n + 5 }); // inconsistent
  for (let i = 1; i < n; i++) part('B', i + 1);
  const junk = new Uint8Array(1_200_000).fill(7);
  store.set('projects/pL5/state/yp-J-0', { y: 'part', group: 'J', part: 0, parts: 2, len: junk.length, data: bytes(junk.subarray(0, 600_000)), by: 'u2' });
  store.set('projects/pL5/state/yp-J-1', { y: 'part', group: 'J', part: 1, parts: 2, len: junk.length, data: bytes(junk.subarray(600_000)), by: 'u2' });
  // Hostile: a tiny document announcing a huge length (security A1) – never an exception or allocation.
  store.set('projects/pL5/state/yp-X-0', { y: 'part', group: 'X', part: 0, parts: 1, len: 2 ** 40, data: bytes(new Uint8Array(1)), by: 'u2' });
  const small = new Y.Doc();
  small.getMap('m').set('b', 'malý');
  store.set('projects/pL5/updates/old-1', { u: bytes(Y.encodeStateAsUpdate(small)), by: 'u2', client: 'x', at: 1 });
  const R = await reader('pL5').catch(() => null);
  eq('L5 connects (never hangs on a bad document)', !!R, true);
  if (R) {
    eq('L5 the complete group applied (reversed order)', val(R.doc, 'a') === author.getMap('m').get('a'), true);
    eq('L5 an old update document applied', val(R.doc, 'b'), 'malý');
    eq('L5 incomplete / inconsistent groups not applied: 3 updates in all (G, J tried, old)', R.count() <= 3, true);
    eq('L5 the undecodable group is reported', R.st.some((s) => s.startsWith('error')), true);
    await R.t.stop();
  }
}

// L6. Compatibility: every update document written by the new code is a whole Yjs update on its own
// (what an earlier version applies), so a reader that knows only `updates` never gets a torn one.
{
  let ok = true;
  for (const k of [...store.keys()].filter((k) => /\/updates\//.test(k))) {
    try {
      Y.applyUpdate(new Y.Doc(), (store.get(k)!.u as { toUint8Array(): Uint8Array }).toUint8Array());
    } catch {
      ok = false;
    }
  }
  eq('L6 every update document decodes alone', ok, true);
  // An earlier version's compaction deletes `updates` and the chunks `v == base` only: the parts stay.
  const parts = keys('pL1', 'state').filter((k) => k.includes('/yp-'));
  for (const k of keys('pL1', 'updates')) store.delete(k);
  for (const k of keys('pL1', 'state').filter((k) => store.get(k)!.v === '')) store.delete(k);
  eq("L6 an earlier version's compaction leaves the parts", parts.every((k) => store.has(k)), true);
}

// L7. Compaction with groups: complete groups go into the snapshot and are deleted (all parts in one
// batch); an incomplete group stays.
{
  project('pL7');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL7/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  let big: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (big = x));
  author.getMap('m').set('big', image(1_500_000));
  const n = Math.ceil(big.length / DOC_BYTES);
  for (let i = 0; i < n; i++) store.set(`projects/pL7/state/yp-G-${i}`, { y: 'part', group: 'G', part: i, parts: n, len: big.length, data: bytes(big.subarray(i * DOC_BYTES, (i + 1) * DOC_BYTES)), by: 'u2' });
  store.set('projects/pL7/state/yp-H-0', { y: 'part', group: 'H', part: 0, parts: 2, len: 2_000_000, data: bytes(big.subarray(0, DOC_BYTES)), by: 'u2' });
  const R = await reader('pL7');
  eq('L7 compacted: new version, updates and the complete group deleted', await until(() => store.get('projects/pL7')!.stateVersion !== '' && keys('pL7', 'updates').length === 0 && !store.has('projects/pL7/state/yp-G-0')), true);
  eq('L7 the incomplete group stays', store.has('projects/pL7/state/yp-H-0'), true);
  await R.t.stop();
  const R2 = await reader('pL7');
  eq('L7 a later reader has everything from the snapshot', [val(R2.doc, 's150'), val(R2.doc, 'big') === author.getMap('m').get('big')], [150, true]);
  await R2.t.stop();
}

// L8. Sharing a project of 25 MB: the snapshot in several commits; the version is set only after the
// last one. A failure in the middle leaves no project pointing at a missing snapshot.
{
  const doc = new Y.Doc();
  doc.getMap('m').set('big', image(25_000_000));
  const state = Y.encodeStateAsUpdate(doc);
  commits.length = 0;
  const seenVersions: string[] = [];
  commitHook.n = 0;
  commitHook.fn = (_n, paths) => {
    const p = paths.find((x) => /^projects\/[^/]+\/state\//.test(x));
    if (p) seenVersions.push(String(store.get(p.split('/').slice(0, 2).join('/'))?.stateVersion));
    return 'ok';
  };
  const pid = await createCloudProject(user, 'Velký', state);
  commitHook.fn = null;
  eq('L8 several commits within the limits', [commits.length >= 6, within()], [true, true]);
  eq('L8 no version set while chunks were being written', seenVersions.every((v) => v === ''), true);
  const R = await reader(pid);
  eq('L8 a reader gets the whole project', val(R.doc, 'big') === doc.getMap('m').get('big'), true);
  await R.t.stop();

  const before = new Set([...store.keys()].filter((k) => /^projects\/[^/]+$/.test(k)));
  commitHook.n = 0;
  commitHook.fn = (n) => (n === 3 ? 'network' : 'ok');
  const err = await createCloudProject(user, 'Velký 2', state).then(() => null, (e: unknown) => e);
  commitHook.fn = null;
  const added = [...store.keys()].filter((k) => /^projects\/[^/]+/.test(k) && !before.has(k.split('/').slice(0, 2).join('/')));
  eq('L8 failure in the middle: an error, nothing of the new project left', [err instanceof Error, added], [true, []]);
}

// L9. A rejection the server repeats (too large / daily quota): never "offline", nothing removed,
// a clear message, retried after a long pause.
for (const [how, word] of [['invalid', 'příliš velký'], ['quota', 'limit']] as const) {
  project(`pL9${how}`);
  const S = sender(`pL9${how}`, 'W');
  const author = new Y.Doc();
  let u: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (u = x));
  author.getMap('m').set('a', 'x');
  await enqueue(`pL9${how}`, u);
  const statuses: { online: boolean; lastError: string | null }[] = [];
  S.q.subscribe((s) => statuses.push({ online: s.online, lastError: s.lastError }));
  commitHook.fn = () => how;
  await S.q.flush();
  commitHook.fn = null;
  const left = await queued(`pL9${how}`);
  eq(`L9 ${how}: the item stays, bytes unchanged`, [left.length, left[0] && (left[0].payload as Uint8Array).length === u.length], [1, true]);
  eq(`L9 ${how}: not reported offline`, connectivity.online, true);
  eq(`L9 ${how}: a clear message`, statuses.some((s) => (s.lastError ?? '').includes(word)), true);
  await db.sync_queue.where('key').equals(`pL9${how}`).delete();
}

limits.on = false;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
