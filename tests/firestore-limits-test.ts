// Issues #61, #30 (D-083): the shared project's outbox never blocks on Firestore's size limits. The
// real yjsDelivery, SyncQueue and FirestoreTransport against an in-memory Firestore that enforces the
// limits (tests/fakes/firebase.ts `limits`): a document ≤ 1 MiB, a commit ≤ 10 MiB.
import './offline-setup';
import * as Y from 'yjs';
import { afterGetFromServer, auth as fakeAuth, bytes, cache, commitHook, commits, firebase, held, limits, oldRules, store, unavailable } from './fakes/firebase';
import { answerInvite, createCloudProject, deleteCloudProject, FirestoreTransport, InviteGoneError, joinCloudProject, leaveProject, listCloudProjects, listInvites, sweepAbandoned, OpenCancelledError, readTeam, roleOf, StopSharingError, updatePeople } from '../src/cloud/firestore';
import { reinvited, restorePerson, withoutPerson, withPerson, withRole } from '../src/cloud/people';
import { NoAccessError, SharedGoneError } from '../src/cloud/transport';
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
  store.set(`projects/${pid}`, { owner: 'u1', link: 'edit', visitors: [], stateVersion: '', updatedAt: Date.now() });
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

// L4b. Whole updates stay whole: when the compacted form would need parts (which earlier versions read
// only after a compaction) and every item fits one document, the items go as they are (data-sync G4).
{
  project('pL4b');
  const S = sender('pL4b', 'W');
  const us: Uint8Array[] = [];
  const onU = (x: Uint8Array) => us.push(x);
  S.doc.on('update', onU);
  for (let i = 0; i < 5; i++) {
    S.doc.getMap('m').set('a', image(600_000));
    S.doc.getMap('m').set('b', image(600_000));
  }
  S.doc.off('update', onU);
  commits.length = 0;
  await enqueueAll('pL4b', us);
  await S.q.flush();
  eq('L4b precondition: each item fits one document', us.every((u) => u.length <= 1_000_000), true);
  eq('L4b delivered as whole update documents, no parts', [(await queued('pL4b')).length, keys('pL4b', 'state').filter((k) => k.includes('/yp-')).length, keys('pL4b', 'updates').length > 0], [0, 0, true]);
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
  store.set('projects/pL7/state/yp-H-0', { y: 'part', group: 'H', part: 0, parts: 2, len: 2_000_000, data: bytes(big.subarray(0, DOC_BYTES)), by: 'u2', at: Date.now() - 3_600_000 });
  // Abandoned 8 days ago (a write interrupted for good): removed with the compaction.
  store.set('projects/pL7/state/yp-S-0', { y: 'part', group: 'S', part: 0, parts: 2, len: 2_000_000, data: bytes(big.subarray(0, DOC_BYTES)), by: 'u2', at: { toMillis: () => Date.now() - 8 * 24 * 3_600_000 } });
  const R = await reader('pL7');
  eq('L7 compacted: new version, updates and the complete group deleted', await until(() => store.get('projects/pL7')!.stateVersion !== '' && keys('pL7', 'updates').length === 0 && !store.has('projects/pL7/state/yp-G-0')), true);
  eq('L7 a recent incomplete group stays, an abandoned one is removed', [store.has('projects/pL7/state/yp-H-0'), store.has('projects/pL7/state/yp-S-0')], [true, false]);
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
  await sweepAbandoned('u1'); // removed in the background (#597)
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
  const retry = [...(S.q as unknown as { retryAt: Map<string, number> }).retryAt.values()];
  eq(`L9 ${how}: next try in about 30 minutes (not the short backoff)`, retry.some((t) => t - Date.now() > 29 * 60_000), true);
  await db.sync_queue.where('key').equals(`pL9${how}`).delete();
}

// L10. A commit the server does not confirm in time stays "in flight": the next one waits for it – as
// long as ITS size allows – and never adds a second copy while it is still being sent (D-083).
{
  project('pL10');
  const S = sender('pL10', 'W');
  await S.t.start({ update() {}, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
  const realTimeout = window.setTimeout;
  // Commit time limits 1000× shorter (21 s → 21 ms; 3 MB → ~140 ms).
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => realTimeout(f, ms >= 20_000 ? ms / 1000 : ms);
  try {
    const one = (k: string, v: unknown) => {
      const d = new Y.Doc();
      d.getMap('m').set(k, v);
      return Y.encodeStateAsUpdate(d);
    };
    commitHook.n = 0;
    commitHook.fn = (n) => (n === 1 ? 'hang' : 'ok');
    unavailable.add('projects/pL10'); // a lost connection
    const acked: string[] = [];
    const e1 = await S.t.sendBatch([{ id: 'big', update: one('big', image(3_000_000)) }], (ids) => void acked.push(...ids)).then(() => null, (e: Error) => e.message);
    eq('L10 unconfirmed: an error, nothing acknowledged', [/timeout/.test(e1 ?? ''), acked], [true, []]);
    // Still being sent: a small write waits; nothing new is committed meanwhile.
    const e2 = await S.t.sendBatch([{ id: 's1', update: one('s', 1) }]).then(() => null, (e: Error) => e.message);
    eq('L10 while in flight: refused, no second commit', [/earlier write/.test(e2 ?? ''), commitHook.n], [true, 1]);
    // Confirmed later than a small write's own limit (21 ms) but within the large one's: its items are
    // acknowledged then, and the waiting delivery stops (it may hold the same items) – no copy sent.
    unavailable.clear();
    realTimeout(() => held.release(), 60);
    const e3 = await S.t.sendBatch([{ id: 's2', update: one('s', 2) }]).then(() => null, (e: Error) => e.name);
    eq('L10 waits by the large write size; late confirmation acknowledges it', [e3, acked, store.has('projects/pL10/updates/s2')], ['EarlierWriteArrived', ['big'], false]);
    const e4 = await S.t.sendBatch([{ id: 's3', update: one('s', 3) }]).then(() => null, (e: Error) => e.message);
    eq('L10 then sends normally', [e4, store.has('projects/pL10/updates/s3')], [null, true]);
  } finally {
    (window as { setTimeout: unknown }).setTimeout = realTimeout;
    commitHook.fn = null;
  }
  await S.t.stop();
}

// L10b. A slow link through the real queue: every commit confirmed only after its time limit. The queue
// still empties, and the content reaches the server at most twice (data-sync G4 C1).
{
  project('pL10b');
  const S = sender('pL10b', 'W');
  await S.t.start({ update() {}, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
  const realTimeout = window.setTimeout;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => realTimeout(f, ms >= 20_000 ? ms / 1000 : ms);
  try {
    commitHook.n = 0;
    commitHook.fn = () => {
      realTimeout(() => held.release(), 40); // later than its 21 ms limit
      return 'hang';
    };
    const d = new Y.Doc();
    d.getMap('m').set('pomalu', 'ano');
    await enqueue('pL10b', Y.encodeStateAsUpdate(d));
    for (let i = 0; i < 6 && (await queued('pL10b')).length; i++) {
      connectivity.report(true);
      await S.q.flush();
      await wait(80);
    }
    eq('L10b slow link: the queue empties', (await queued('pL10b')).length, 0);
    eq('L10b at most two copies on the server', keys('pL10b', 'updates').length <= 2, true);
  } finally {
    (window as { setTimeout: unknown }).setTimeout = realTimeout;
    commitHook.fn = null;
    connectivity.report(true);
  }
  await S.t.stop();
}

// L11. A document that cannot be read never stops compaction for good, and is never deleted by it (its
// bytes may be read by a newer version).
{
  project('pL11');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL11/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  store.set('projects/pL11/updates/zz-junk', { u: bytes(new Uint8Array([255, 255, 255, 255, 1, 2, 3])), by: 'u2', client: 'x', at: 1 });
  const R = await reader('pL11');
  await wait(300);
  eq('L11 the readable ones applied, error shown', [val(R.doc, 's150'), R.st.some((s) => s.startsWith('error'))], [150, true]);
  eq('L11 compacted, the unreadable document kept', await until(() => store.get('projects/pL11')!.stateVersion !== '' && keys('pL11', 'updates').length === 1), true);
  eq('L11 the one kept is the unreadable one', keys('pL11', 'updates'), ['projects/pL11/updates/zz-junk']);
  await R.t.stop();
  const R2 = await reader('pL11');
  eq('L11 a later reader: everything from the snapshot, the error still shown', [val(R2.doc, 's150'), R2.st.some((s) => s.startsWith('error'))], [150, true]);
  await R2.t.stop();
}
// L11b (#566 b). The same transport connected again (the session's reconnection): a document it could not read at
// the first connection is still never deleted by the compaction the second one makes.
{
  project('pL11b');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 161; i++) author.getMap('m').set(`s${i}`, i);
  us.slice(0, 100).forEach((u, i) => store.set(`projects/pL11b/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  store.set('projects/pL11b/updates/zz-junk', { u: bytes(new Uint8Array([255, 255, 255, 255, 1, 2, 3])), by: 'u2', client: 'x', at: 1 });
  const doc = new Y.Doc();
  const h: TransportHandlers = { update: (u) => Y.applyUpdate(doc, u), peers() {}, status() {} };
  const t = new FirestoreTransport('pL11b', user, true);
  await t.start(h, () => Y.encodeStateAsUpdate(doc));
  await wait(100);
  eq('L11b first connection: 101 documents – no compaction', [store.get('projects/pL11b')!.stateVersion, keys('pL11b', 'updates').length], ['', 101]);
  // More came meanwhile (over 150 now); the same transport connects again.
  us.slice(100).forEach((u, i) => store.set(`projects/pL11b/updates/p${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: 100 + i }));
  await t.stop();
  await t.start(h, () => Y.encodeStateAsUpdate(doc));
  eq('L11b connected again: compacted, the unreadable document kept', await until(() => store.get('projects/pL11b')!.stateVersion !== '' && keys('pL11b', 'updates').length === 1), true);
  eq('L11b … the one kept is the unreadable one', keys('pL11b', 'updates'), ['projects/pL11b/updates/zz-junk']);
  await t.stop();
}

// L12. Writing the compaction's snapshot fails halfway: none of its chunks stays, nothing is deleted.
{
  project('pL12');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL12/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  let big: Uint8Array = new Uint8Array();
  author.on('update', (x: Uint8Array) => (big = x));
  author.getMap('m').set('big', image(9_000_000));
  const n = Math.ceil(big.length / DOC_BYTES);
  for (let i = 0; i < n; i++) store.set(`projects/pL12/state/yp-G-${i}`, { y: 'part', group: 'G', part: i, parts: n, len: big.length, data: bytes(big.subarray(i * DOC_BYTES, (i + 1) * DOC_BYTES)), by: 'u2' });
  let snaps = 0;
  commitHook.n = 0;
  commitHook.fn = (_n, paths) => (paths.some((p) => /\/state\/(?!yp-)/.test(p)) && paths.every((p) => !p.endsWith('pL12') || true) && ++snaps === 2 ? 'network' : 'ok');
  const R = await reader('pL12');
  await until(() => snaps >= 3, 3_000);
  await wait(100);
  commitHook.fn = null;
  const chunks = keys('pL12', 'state').filter((k) => !k.includes('/yp-'));
  eq('L12 failed snapshot: no chunk left, version unchanged, nothing deleted', [chunks, store.get('projects/pL12')!.stateVersion, keys('pL12', 'updates').length, store.has('projects/pL12/state/yp-G-0')], [[], '', 151, true]);
  await R.t.stop();
}

// L13. A part named like an update document never hides that update (one "seen" set per collection –
// otherwise a compaction would delete an update this reader never applied; security G4 Z2).
{
  project('pL13');
  const R = await reader('pL13');
  const { F } = await firebase();
  const d = new Y.Doc();
  d.getMap('m').set('kolega', 'změna');
  await F.setDoc(F.doc({}, 'projects', 'pL13', 'state', 'same-id'), { y: 'part', group: 'g', part: 0, parts: 1, len: 1, data: bytes(new Uint8Array(1)), by: 'u3' });
  await F.setDoc(F.doc({}, 'projects', 'pL13', 'updates', 'same-id'), { u: bytes(Y.encodeStateAsUpdate(d)), by: 'u2', client: 'x', at: 1 });
  eq('L13 the update is applied', await until(() => val(R.doc, 'kolega') === 'změna', 1_000), true);
  await R.t.stop();
}

// L14. Offline wins over a damaged document: the status says offline, not an error (security G4 Z6).
{
  project('pL14');
  store.set('projects/pL14/state/yp-B-0', { y: 'part', group: 'B', part: 0, parts: 2, len: 2, data: bytes(new Uint8Array(1)), by: 'u2' });
  store.set('projects/pL14/state/yp-B-1', { y: 'part', group: 'B', part: 1, parts: 3, len: 2, data: bytes(new Uint8Array(1)), by: 'u2' });
  const R = await reader('pL14');
  eq('L14 online: the damaged group is reported', R.st.some((s) => s.startsWith('error')), true);
  cache.on = true;
  const { F } = await firebase();
  const d = new Y.Doc();
  d.getMap('m').set('x', 1);
  await F.setDoc(F.doc({}, 'projects', 'pL14', 'updates', 'n1'), { u: bytes(Y.encodeStateAsUpdate(d)), by: 'u2', client: 'x', at: 1 });
  cache.on = false;
  eq('L14 from the cache: offline', R.st[R.st.length - 1], 'offline');
  await R.t.stop();
}

// L15. Presence documents go through readPresence: a collaborator's photo URL on another host and a
// colour that is CSS never reach the page (security G4 N6).
{
  project('pL15');
  store.set('projects/pL15/presence/c9', { uid: 'u9', name: 'Cizí', photo: 'https://evil.example/p.png', color: 'url(https://evil.example/c)', cursor: null, view: 'editor', at: Date.now() });
  let seen: { photo: unknown; color: unknown }[] = [];
  const t = new FirestoreTransport('pL15', user, true);
  await t.start({ update() {}, peers: (p) => (seen = p.map((x) => ({ photo: x.photo, color: x.color }))), status() {} } as TransportHandlers, () => new Uint8Array());
  await until(() => seen.length > 0, 1_000);
  eq('L15 the peer arrives with no foreign photo and a palette colour', seen.map((x) => [x.photo, typeof x.color === 'string' && (x.color as string).startsWith('#')]), [[null, true]]);
  await t.stop();
}

// L16. The daily quota as the real SDK shows it: a small write is never confirmed (the SDK retries
// RESOURCE_EXHAUSTED in silence) while the server answers reads – a clear message, not "offline",
// nothing removed, a long pause. A large unconfirmed write is still a slow link (D-083, G4).
{
  project('pL16');
  const S = sender('pL16', 'W');
  await S.t.start({ update() {}, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
  const realTimeout = window.setTimeout;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => realTimeout(f, ms >= 20_000 ? ms / 1000 : ms);
  try {
    commitHook.n = 0;
    commitHook.fn = () => 'hang';
    const d = new Y.Doc();
    d.getMap('m').set('kvota', 1);
    await enqueue('pL16', Y.encodeStateAsUpdate(d));
    const statuses: (string | null)[] = [];
    S.q.subscribe((st) => statuses.push(st.lastError));
    connectivity.report(true);
    await S.q.flush();
    const retry = [...(S.q as unknown as { retryAt: Map<string, number> }).retryAt.values()];
    eq('L16 small write unconfirmed, server answers: the quota message, online, kept, long pause', [statuses.some((m) => (m ?? '').includes('nepřijímá')), connectivity.online, (await queued('pL16')).length, retry.some((t) => t - Date.now() > 29 * 60_000)], [true, true, 1, true]);
    // While refused: the next try waiting for it is still the quota, never "offline" (G4b C8).
    const again = await S.t.sendBatch([{ id: 'dalsi', update: new Uint8Array(10).fill(1) }]).then(() => null, (x: { code?: string }) => x.code ?? null);
    eq('L16 waiting for the refused write: still the quota', again, 'resource-exhausted');
    held.release();
    await wait(50);
    eq('L16 the write arrives later: the queue is acknowledged then', (await queued('pL16')).length, 0);
    const big = sender('pL16', 'X');
    await big.t.start({ update() {}, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
    unavailable.add('projects/pL16');
    const e = await big.t.sendBatch([{ id: 'velky', update: new Uint8Array(500_000).fill(1) }]).then(() => null, (x: { code?: string; message: string }) => x.code ?? x.message);
    eq('L16 a large unconfirmed write, the server does not answer: a network timeout, not the quota', /timeout/.test(String(e)), true);
    // The small one after it waits for it – a timeout, not the quota (it queued behind the large one).
    const e2 = await big.t.sendBatch([{ id: 'maly', update: new Uint8Array(10).fill(1) }]).then(() => null, (x: { code?: string; message: string }) => x.code ?? x.message);
    eq('L16 behind a large write: still not the quota', /timeout/.test(String(e2)), true);
    unavailable.clear();
    held.release();
    await big.t.stop();
  } finally {
    (window as { setTimeout: unknown }).setTimeout = realTimeout;
    commitHook.fn = null;
    connectivity.report(true);
  }
  await S.t.stop();
}

// L17. A share that failed halfway (no version, link off, created over an hour ago) is never listed and
// is removed; a fresh one (maybe still being written), a shared one and someone else's stay (G4).
{
  const now = Date.now();
  const proj = (pid: string, d: Record<string, unknown>) => store.set(`projects/${pid}`, { title: pid, owner: 'u1', link: 'off', visitors: [], stateVersion: '', creating: true, createdAt: now - 2 * 3_600_000, updatedAt: now, ...d });
  proj('pL17old', {});
  store.set('projects/pL17old/state/v1_0', { v: 'v1', i: 0, n: 2, data: bytes(new Uint8Array(3)) });
  proj('pL17fresh', { createdAt: now - 60_000 });
  proj('pL17linked', { link: 'edit' });
  proj('pL17done', { stateVersion: 'v1' });
  proj('pL17other', { owner: 'u2', visitors: ['u1'] });
  // An editor emptied the version of a shared project, and the owner switched the link off: never removed
  // (no `creating` – only a copy this app started and never finished is; security G4b).
  proj('pL17emptied', { creating: undefined });
  proj('pL17visited', { visitors: ['u3'] });
  // Finished on another device meanwhile: the server says so – never removed (G4b C5).
  proj('pL17elsewhere', {});
  afterGetFromServer.fn = () => store.set('projects/pL17elsewhere', { ...store.get('projects/pL17elsewhere')!, stateVersion: 'v2', creating: false });
  const list = (await listCloudProjects(user)).map((p) => p.id).filter((id) => id.startsWith('pL17')).sort();
  eq('L17 the unfinished share is not listed', list, ['pL17done', 'pL17emptied', 'pL17fresh', 'pL17linked', 'pL17other', 'pL17visited']);
  eq('L17 one the server says is finished stays', await until(() => !store.has('projects/pL17old')).then(() => store.has('projects/pL17elsewhere')), true);
  eq('L17 ...and removed with its chunks', await until(() => !store.has('projects/pL17old') && !store.has('projects/pL17old/state/v1_0'), 1_000), true);
}

// L17b. Shared by e-mail (D-183): the people are the project's team (teams/{pid}); a verified account
// finds the project through its team before it ever opened it; with the rules older than D-183 (query
// refused) the rest of the list stays as it was.
{
  store.set('projects/pL17bNamed', { title: 'n', owner: 'u2', link: 'off', visitors: [], stateVersion: 'v1', createdAt: Date.now(), updatedAt: Date.now() });
  store.set('teams/pL17bNamed', { people: ['eva@example.com'], roles: { 'eva@example.com': 'viewer' }, joined: ['eva@example.com'] });
  // A team whose project is gone (sharing ended meanwhile): never listed.
  store.set('teams/pL17bGone', { people: ['eva@example.com'], roles: { 'eva@example.com': 'editor' }, joined: ['eva@example.com'] });
  // Invited, not accepted yet (D-191): never listed, no role.
  store.set('projects/pL17bWait', { title: 'w', owner: 'u2', link: 'off', visitors: [], stateVersion: 'v1', createdAt: Date.now(), updatedAt: Date.now() });
  store.set('teams/pL17bWait', { people: ['eva@example.com'], roles: { 'eva@example.com': 'editor' } });
  fakeAuth.email = 'eva@example.com';
  const eva = { uid: 'u1', name: 'Eva', email: 'Eva@Example.com', photo: null, verified: true, password: true, google: false } as never;
  const unverified = { ...(eva as object), verified: false } as never;
  const ids = async (u: never) => (await listCloudProjects(u)).map((p) => p.id).filter((id) => id.startsWith('pL17'));
  const all = await listCloudProjects(eva);
  const named = all.find((p) => p.id === 'pL17bNamed');
  eq('L17b verified: listed with the role and the people', [named?.member, named?.people], ['viewer', [{ email: 'eva@example.com', role: 'viewer', status: 'joined' }]]);
  eq('D-191 invited, not accepted: not listed', all.some((p) => p.id === 'pL17bWait'), false);
  eq('L17b a team without its project: not listed', all.some((p) => p.id === 'pL17bGone'), false);
  eq('L17b not verified: not listed', (await ids(unverified)).includes('pL17bNamed'), false);
  oldRules.on = true;
  const before = await ids(eva).catch((e: Error) => e.message);
  oldRules.on = false;
  eq('L17b rules before D-183: the rest listed, nothing thrown', Array.isArray(before) && before.includes('pL17done') && !before.includes('pL17bNamed'), true);
  eq('L17b readTeam: a member reads it, a stranger gets none', [(await readTeam('pL17bNamed')).people, await ((fakeAuth.email = 'x@example.com'), readTeam('pL17bNamed'))], [['eva@example.com'], {}]);
  fakeAuth.email = '';
  store.delete('projects/pL17bNamed');
  store.delete('teams/pL17bNamed');
  store.delete('teams/pL17bGone');
  store.delete('projects/pL17bWait');
  store.delete('teams/pL17bWait');
}

// L17c. The role by e-mail (D-183) and the people's writes: the higher of the link and the listed role; a
// Správce edits; only a verified e-mail counts; the team written apart from the project, removed with it.
{
  const d = { owner: 'u2', link: 'off', people: ['a@example.com', 'e@example.com', 'v@example.com'], roles: { 'a@example.com': 'admin', 'e@example.com': 'editor', 'v@example.com': 'viewer' }, joined: ['a@example.com', 'e@example.com', 'v@example.com'] };
  const u = (email: string, verified = true) => ({ uid: 'u1', email, verified });
  eq('L17c roleOf: Správce / Editor / Čtenář / not listed', [roleOf(d, u('A@Example.com')), roleOf(d, u('e@example.com')), roleOf(d, u('v@example.com')), roleOf(d, u('x@example.com'))], ['editor', 'editor', 'viewer', null]);
  eq('L17c roleOf: unverified e-mail = no role', roleOf(d, u('a@example.com', false)), null);
  eq('L17c roleOf: the higher of link and role', [roleOf({ ...d, link: 'edit', visitors: ['u1'] }, u('v@example.com')), roleOf({ ...d, link: 'view', visitors: ['u1'] }, u('e@example.com'))], ['editor', 'editor']);
  eq('D-191 roleOf: the link counts only for a visitor (a confirmed opening)', [roleOf({ owner: 'u2', link: 'edit', visitors: [] }, u('x@example.com')), roleOf({ owner: 'u2', link: 'edit', visitors: ['u1'] }, u('x@example.com')), roleOf({ ...d, link: 'edit' }, u('v@example.com'))], [null, 'editor', 'viewer']);
  eq('L17c roleOf: the owner stays the owner', roleOf(d, { uid: 'u2', email: 'v@example.com', verified: true }), 'owner');
  eq('D-191 roleOf: invited or declined, not accepted = no role', [roleOf({ ...d, joined: ['a@example.com'], declined: ['v@example.com'] }, u('e@example.com')), roleOf({ ...d, joined: ['a@example.com'], declined: ['v@example.com'] }, u('v@example.com'))], [null, null]);
  eq('D-191 roleOf: the link still counts for an invited person who confirmed it', roleOf({ ...d, joined: [], link: 'view', visitors: ['u1'] }, u('e@example.com')), 'viewer');
  store.set('projects/pL17cP', { title: 'P', owner: 'u1', link: 'off', visitors: [], stateVersion: 'v1', createdAt: 1, updatedAt: 1 });
  const written = await updatePeople('pL17cP', (l) => [...l, { email: 'n@example.com', role: 'editor' }], 'u1@example.com');
  const t = store.get('teams/pL17cP')!;
  eq('L17c updatePeople: the team written (both fields), the project untouched, the list returned', [t.people, t.roles, (t.updatedAt as number) > 0, store.get('projects/pL17cP')!.people, written.map((p) => p.email)], [['n@example.com'], { 'n@example.com': 'editor' }, true, undefined, ['n@example.com']]);
  store.set('teams/pL17cP', { ...t, updatedAt: 1 });
  await updatePeople('pL17cP', (l) => l);
  eq('L17c updatePeople: nothing changed – nothing written', store.get('teams/pL17cP')!.updatedAt, 1);
  eq('D-191 updatePeople: the person added is invited (title + the inviter)', store.get('invites/pL17cP~n@example.com'), { pid: 'pL17cP', to: 'n@example.com', from: 'u1@example.com', title: 'P', createdAt: store.get('invites/pL17cP~n@example.com')?.createdAt });
  await deleteCloudProject('pL17cP');
  eq('L17c ending the share removes the team too', [store.has('projects/pL17cP'), store.has('teams/pL17cP')], [false, false]);
  eq('D-191 ending the share removes the waiting invitations (nothing left to accept)', store.has('invites/pL17cP~n@example.com'), false);
  eq('L17c updatePeople: the share ended', await updatePeople('pL17cP', (l) => l).then(() => 'written', (e: unknown) => e instanceof SharedGoneError), true);
}

// D-191. Invitations: written with the team, gone with the person; only the invited account answers;
// leaving; a link opened only after the question; ending sharing ends access first and can be run again.
{
  const eva = { uid: 'u1', name: 'Eva', email: 'Eva@Example.com', photo: null, verified: true, password: true, google: false } as never;
  const base = { owner: 'u2', ownerName: 'Ota', ownerEmail: 'ota@example.com', link: 'off', visitors: [], stateVersion: 'v1', createdAt: 1, updatedAt: 1 };
  store.set('projects/pI1', { ...base, title: 'Smlouva\u202e' });
  const team = () => store.get('teams/pI1') ?? {};
  const has = (e: string) => store.has(`invites/pI1~${e}`);
  await updatePeople('pI1', (l) => withPerson(withPerson(l, 'eva@example.com', 'editor'), 'jan@example.com', 'viewer'), 'ota@example.com');
  eq('D-191 two invited: both waiting, both have an invitation, nobody accepted', [team().people, team().joined, team().declined, has('eva@example.com'), has('jan@example.com')], [['eva@example.com', 'jan@example.com'], [], [], true, true]);
  eq('D-191 the invitation: plain title, the inviter, nothing else', Object.keys(store.get('invites/pI1~eva@example.com')!).sort(), ['createdAt', 'from', 'pid', 'title', 'to']);
  eq('D-191 the invitation: the title without invisible characters', store.get('invites/pI1~eva@example.com')!.title, 'Smlouva');
  eq('D-191 inviting without the inviter’s verified e-mail: refused, nothing written', await updatePeople('pI1', (l) => withPerson(l, 'x@example.com', 'viewer')).then(() => 'written', () => 'refused'), 'refused');
  eq('D-191 …nothing written', [team().people, has('x@example.com')], [['eva@example.com', 'jan@example.com'], false]);
  // The invited account (fake rules: a verified e-mail).
  fakeAuth.email = 'eva@example.com';
  store.set('invites/pI1~bad', { pid: 'pI1', to: 'eva@example.com', from: 'ota@example.com', title: 'x', createdAt: 1 });
  store.set('invites/zz~eva@example.com', { pid: 'pI1', to: 'eva@example.com', from: 'ota@example.com', title: 'x', createdAt: 1 });
  eq('D-191 listInvites: only well-formed ones, the title and who invites', (await listInvites(eva)).map((v) => [v.pid, v.title, v.from]), [['pI1', 'Smlouva', 'ota@example.com']]);
  store.delete('invites/pI1~bad');
  store.delete('invites/zz~eva@example.com');
  eq('D-191 before accepting: not in Sdíleno se mnou', (await listCloudProjects(eva)).some((p) => p.id === 'pI1'), false);
  await answerInvite(eva, 'pI1', 'joined');
  eq('D-191 accepted: in joined, the invitation gone', [team().joined, has('eva@example.com')], [['eva@example.com'], false]);
  const listed = (await listCloudProjects(eva)).find((p) => p.id === 'pI1');
  eq('D-191 accepted: listed with the role', [listed?.member, listed?.ownerEmail], ['editor', 'ota@example.com']);
  // The owner changes roles and removes Jan (waiting): his invitation goes with him; Eva keeps her status.
  fakeAuth.email = '';
  await updatePeople('pI1', (l) => withRole(l, 'eva@example.com', 'admin'), 'ota@example.com');
  eq('D-191 a role changed: the status kept', [team().joined, (team().roles as Record<string, string>)['eva@example.com']], [['eva@example.com'], 'admin']);
  await updatePeople('pI1', (l) => withoutPerson(l, 'jan@example.com'), 'ota@example.com');
  eq('D-191 revoked: the person and the invitation gone', [team().people, has('jan@example.com')], [['eva@example.com'], false]);
  // Put back (Vrátit) a person who had accepted: invited again (only they accept).
  await updatePeople('pI1', (l) => withoutPerson(l, 'eva@example.com'), 'ota@example.com');
  await updatePeople('pI1', (l) => restorePerson(l, { email: 'eva@example.com', role: 'admin', status: 'joined' }, 0), 'ota@example.com');
  eq('D-191 put back: invited again, not accepted', [team().people, team().joined, has('eva@example.com')], [['eva@example.com'], [], true]);
  // Declined, then invited again.
  fakeAuth.email = 'eva@example.com';
  await answerInvite(eva, 'pI1', 'declined');
  eq('D-191 declined: in declined, the invitation gone, no role', [team().declined, has('eva@example.com'), roleOf({ ...store.get('projects/pI1')!, ...team() }, { uid: 'u1', email: 'eva@example.com', verified: true })], [['eva@example.com'], false, null]);
  fakeAuth.email = '';
  await updatePeople('pI1', (l) => reinvited(l, 'eva@example.com'), 'ota@example.com');
  eq('D-191 invited again: waiting, a new invitation', [team().declined, has('eva@example.com')], [[], true]);
  // „Poslat znovu“: an invitation that went missing is written again; an existing one is left alone.
  store.delete('invites/pI1~eva@example.com');
  await updatePeople('pI1', (l) => l, 'ota@example.com', ['eva@example.com']);
  eq('D-191 sent again: the invitation is back', has('eva@example.com'), true);
  store.set('invites/pI1~eva@example.com', { ...store.get('invites/pI1~eva@example.com')!, createdAt: 1 });
  await updatePeople('pI1', (l) => l, 'ota@example.com', ['eva@example.com']);
  eq('D-191 sent again while waiting: never written over', store.get('invites/pI1~eva@example.com')!.createdAt, 1);
  await updatePeople('pI1', (l) => withRole(l, 'eva@example.com', 'viewer'), 'ota@example.com');
  eq('D-191 a waiting person’s role changed: the invitation untouched', store.get('invites/pI1~eva@example.com')!.createdAt, 1);
  // Leaving.
  fakeAuth.email = 'eva@example.com';
  await answerInvite(eva, 'pI1', 'joined');
  // „Poslat znovu“ in a race with the answer: nothing for someone who accepted (the rules would refuse it all).
  fakeAuth.email = '';
  await updatePeople('pI1', (l) => l, 'ota@example.com', ['eva@example.com']);
  eq('D-191 sent again after accepting: no invitation', has('eva@example.com'), false);
  // An accepted person opens it: never asked, never added to the visitors (D-191).
  fakeAuth.email = 'eva@example.com';
  store.set('projects/pI1', { ...store.get('projects/pI1')!, link: 'edit' });
  const askedA: unknown[] = [];
  const opened = await joinCloudProject(eva, 'pI1', async (q) => (askedA.push(q), false));
  eq('D-191 accepted: opened without the question, not among the visitors', [opened.role, askedA.length, store.get('projects/pI1')!.visitors], ['viewer', 0, []]);
  store.set('projects/pI1', { ...store.get('projects/pI1')!, link: 'off' });
  store.set('projects/pI1', { ...store.get('projects/pI1')!, visitors: ['u1', 'u9'] });
  await leaveProject(eva, 'pI1');
  eq('D-191 left: out of people, roles, joined and visitors (others kept)', [team().people, team().roles, team().joined, store.get('projects/pI1')!.visitors], [[], {}, [], ['u9']]);
  // Sharing ended before the answer: never accepted; the invitation left over is cleaned up.
  store.set('teams/pI1', { people: ['eva@example.com'], roles: { 'eva@example.com': 'viewer' } });
  store.set('invites/pI1~eva@example.com', { pid: 'pI1', to: 'eva@example.com', from: 'ota@example.com', title: 'S', createdAt: 1 });
  store.delete('teams/pI1');
  eq('D-191 sharing ended: InviteGoneError', await answerInvite(eva, 'pI1', 'joined').then(() => 'accepted', (e: unknown) => e instanceof InviteGoneError), true);
  eq('D-191 sharing ended: nothing created, the invitation cleaned up', [store.has('teams/pI1'), has('eva@example.com')], [false, false]);
  fakeAuth.email = '';
  store.delete('projects/pI1');
}

// D-191. A project opened through its link for the first time: asked with the title and the owner's verified
// e-mail; declined, unanswerable or without that e-mail = nothing opened, nothing written.
{
  const eva = { uid: 'u1', name: 'Eva', email: 'eva@example.com', photo: null, verified: true, password: true, google: false } as never;
  const link = (pid: string, over: Record<string, unknown> = {}) => store.set(`projects/${pid}`, { owner: 'u2', ownerName: 'Banka', ownerEmail: 'ota@example.com', link: 'edit', visitors: [], stateVersion: 'v1', title: 'Výplata', createdAt: 1, updatedAt: 1, ...over });
  const kind = (e: unknown) => (e instanceof OpenCancelledError ? 'cancelled' : e instanceof NoAccessError ? 'noAccess' : 'other');
  const asked: unknown[] = [];
  link('pLk1');
  eq('D-191 link declined: cancelled', await joinCloudProject(eva, 'pLk1', async (q) => (asked.push(q), false)).then(() => 'joined', kind), 'cancelled');
  eq('D-191 link: asked with the title and the owner’s verified e-mail (never the chosen name)', asked, [{ title: 'Výplata', ownerEmail: 'ota@example.com' }]);
  eq('D-191 link declined: not among the visitors', store.get('projects/pLk1')!.visitors, []);
  eq('D-191 link without a question: nothing opened', await joinCloudProject(eva, 'pLk1').then(() => 'joined', kind), 'noAccess');
  eq('D-191 …not among the visitors', store.get('projects/pLk1')!.visitors, []);
  link('pLk2', { ownerEmail: undefined });
  asked.length = 0;
  eq('D-191 link without the owner’s e-mail: nothing opened, not asked', [await joinCloudProject(eva, 'pLk2', async (q) => (asked.push(q), true)).then(() => 'joined', kind), asked.length, store.get('projects/pLk2')!.visitors], ['noAccess', 0, []]);
  eq('D-191 link confirmed: opened, among the visitors', [await joinCloudProject(eva, 'pLk1', async () => true).then((r) => r.role, kind), store.get('projects/pLk1')!.visitors], ['editor', ['u1']]);
  asked.length = 0;
  eq('D-191 link visited before: not asked again', [await joinCloudProject(eva, 'pLk1', async (q) => (asked.push(q), false)).then((r) => r.role, kind), asked.length], ['editor', 0]);
  // The owner's own: its verified e-mail written (once, or after it changed).
  link('pLk3', { owner: 'u1', ownerEmail: undefined });
  await joinCloudProject(eva, 'pLk3');
  eq('D-191 the owner opens it: its verified e-mail written', store.get('projects/pLk3')!.ownerEmail, 'eva@example.com');
  for (const p of ['pLk1', 'pLk2', 'pLk3']) store.delete(`projects/${p}`);
}

// D-191. Ending sharing: the access first (link off, invitations, people), then the rest; a failure says
// whether the access had ended; running it again finishes it.
{
  const setup = () => {
    store.set('projects/pS1', { owner: 'u1', ownerEmail: 'u1@example.com', link: 'edit', visitors: ['u5'], stateVersion: 'v1', title: 'S', createdAt: 1, updatedAt: 1 });
    store.set('projects/pS1/updates/a', { u: bytes(new Uint8Array(1)), by: 'u5' });
    store.set('teams/pS1', { people: ['w@example.com', 'j@example.com'], roles: { 'w@example.com': 'viewer', 'j@example.com': 'editor' }, joined: ['j@example.com'] });
    store.set('invites/pS1~w@example.com', { pid: 'pS1', to: 'w@example.com', from: 'u1@example.com', title: 'S', createdAt: 1 });
  };
  const state = () => [store.get('projects/pS1')?.link ?? null, store.has('invites/pS1~w@example.com'), store.has('teams/pS1'), store.has('projects/pS1/updates/a'), store.has('projects/pS1')];
  const fail = (n: number) => {
    commitHook.n = 0;
    commitHook.fn = (i) => (i === n ? 'network' : 'ok');
  };
  setup();
  fail(2); // the invitations' commit (after the link's)
  const e1 = await deleteCloudProject('pS1').then(() => null, (e: unknown) => e);
  commitHook.fn = null;
  eq('D-191 failed before the people were removed: access not ended', [e1 instanceof StopSharingError, (e1 as StopSharingError).accessEnded], [true, false]);
  eq('D-191 …the link is off, the people and their invitation still there', state(), ['off', true, true, true, true]);
  setup();
  fail(4); // the updates' commit – after the link, the invitations and the team
  const e2 = await deleteCloudProject('pS1').then(() => null, (e: unknown) => e);
  commitHook.fn = null;
  eq('D-191 failed after: access ended (link off, no invitation, no team), the rest left', [(e2 as StopSharingError).accessEnded, ...state()], [true, 'off', false, false, true, true]);
  await deleteCloudProject('pS1');
  eq('D-191 run again: the rest deleted', state(), [null, false, false, false, false]);
  await deleteCloudProject('pS1');
  eq('D-191 run once more (all gone): fine', state(), [null, false, false, false, false]);
}

// L18. Compaction decides on the server's answer, never on the device's cache (which may hold only some
// parts of a group finished meanwhile – taken for abandoned and deleted; data-sync G4b C3).
{
  project('pL18');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL18/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  cache.on = true;
  const R = await reader('pL18');
  await wait(200);
  eq('L18 from the cache: never compacted', [store.get('projects/pL18')!.stateVersion, keys('pL18', 'updates').length], ['', 151]);
  cache.on = false;
  const { F } = await firebase();
  const d = new Y.Doc();
  d.getMap('m').set('dalsi', 1);
  await F.setDoc(F.doc({}, 'projects', 'pL18', 'updates', 'zz-new'), { u: bytes(Y.encodeStateAsUpdate(d)), by: 'u2', client: 'x', at: 1 });
  await F.setDoc(F.doc({}, 'projects', 'pL18', 'state', 'yp-q-0'), { y: 'part', group: 'q', part: 0, parts: 2, len: 2, data: bytes(new Uint8Array(1)), by: 'u2', at: Date.now() });
  eq('L18 the server answered: compacted', await until(() => store.get('projects/pL18')!.stateVersion !== ''), true);
  await R.t.stop();
}

// L19. A late confirmation never acknowledges an item spread over several commits (its earlier parts
// may have been removed meanwhile as abandoned): it is sent again (data-sync G4b C4).
{
  project('pL19');
  const S = sender('pL19', 'W');
  await S.t.start({ update() {}, peers() {}, status() {} } as TransportHandlers, () => new Uint8Array());
  const realTimeout = window.setTimeout;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => realTimeout(f, ms >= 20_000 ? ms / 1000 : ms);
  try {
    commitHook.n = 0;
    commitHook.fn = (n) => (n === 2 ? 'hang' : 'ok');
    unavailable.add('projects/pL19'); // a lost connection
    const acked: string[] = [];
    const e = await S.t.sendBatch([{ id: 'small', update: new Uint8Array(10).fill(1) }, { id: 'huge', update: new Uint8Array(6_000_000).fill(2) }], (ids) => void acked.push(...ids)).then(() => null, (x: Error) => x.message);
    unavailable.clear();
    held.release();
    await wait(50);
    eq('L19 spread over two commits: not acknowledged late', [/timeout/.test(e ?? ''), acked], [true, ['small']]);
  } finally {
    (window as { setTimeout: unknown }).setTimeout = realTimeout;
    commitHook.fn = null;
  }
  await S.t.stop();
}

// L20. An abandoned group is aged by the server's clock (the project's last write), never only by the
// device's: a group 8 days old on the device's clock but newer than the project's last write + 7 days
// is still being written – never deleted (security G4b).
{
  const now = Date.now();
  store.set('projects/pL20', { owner: 'u1', link: 'edit', visitors: [], stateVersion: '', updatedAt: now - 2 * 24 * 3_600_000 });
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL20/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  store.set('projects/pL20/state/yp-S-0', { y: 'part', group: 'S', part: 0, parts: 2, len: 2, data: bytes(new Uint8Array(1)), by: 'u2', at: now - 8 * 24 * 3_600_000 });
  const R = await reader('pL20');
  eq('L20 compacted', await until(() => store.get('projects/pL20')!.stateVersion !== ''), true);
  eq('L20 the group newer than the server time limit stays', store.has('projects/pL20/state/yp-S-0'), true);
  await R.t.stop();
}

// L21. A small write behind this session's compaction (small too), nothing confirmed for two waits while the server
// answers: the daily quota, never "offline" (#649; behind a large one: firestore-presence P5e).
{
  project('pL21');
  const author = new Y.Doc();
  const us: Uint8Array[] = [];
  author.on('update', (x: Uint8Array) => us.push(x));
  for (let i = 0; i < 151; i++) author.getMap('m').set(`s${i}`, i);
  us.forEach((u, i) => store.set(`projects/pL21/updates/o${String(i).padStart(3, '0')}`, { u: bytes(u), by: 'u2', client: 'x', at: i }));
  const realTimeout = window.setTimeout;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => realTimeout(f, ms >= 20_000 ? ms / 1000 : ms);
  try {
    commitHook.n = 0;
    commitHook.fn = () => 'hang';
    const R = await reader('pL21');
    await wait(100);
    const e = await R.t.sendBatch([{ id: 'maly', update: new Uint8Array(10).fill(1) }]).then(() => null, (x: { code?: string; message: string }) => x.code ?? x.message);
    eq('L21 behind the compaction: the quota', [commitHook.n >= 2, e], [true, 'resource-exhausted']);
    commitHook.fn = null;
    held.release();
    await wait(50);
    await R.t.stop();
  } finally {
    (window as { setTimeout: unknown }).setTimeout = realTimeout;
    commitHook.fn = null;
  }
}

limits.on = false;
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
