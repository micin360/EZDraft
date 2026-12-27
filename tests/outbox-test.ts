// Issue #49: several windows of one device share the `sync_queue` outbox. Two windows delivering the
// same shared project must never lose an edit on the server, never block the queue (the update log
// only allows `create`, firestore.rules) and never bring back rows another window removed. The local
// copy `y:<pid>` written by two windows keeps the edits of both.
import './offline-setup';
import * as Y from 'yjs';
import { NotReady, Refused, SyncQueue, syncQueue, type QueueStatus } from '../src/local/syncqueue';
import { CollabSession, LiveSessions, yjsDelivery, type LiveSession } from '../src/cloud/session';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { connectivity } from '../src/local/connectivity';
import { currentAccount, db, deleteDocs, getDoc, putDoc, setCurrentAccount, shareKey } from '../src/local/db';
import { lockName } from '../src/local/projectlock';
import { newProject, type Block, type Project } from '../src/types';
import { NoAccessError, type Transport, type TransportHandlers } from '../src/cloud/transport';
import { FakeLockHub } from './fakes/locks';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 2_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(5);
  }
  return false;
}

// ------------------------------------------------------------------ Firestore `updates` (create-only)
class FakeFS {
  docs = new Map<string, Uint8Array>();
  log: string[] = [];
  calls = 0;
  /** The next sendBatch waits for this promise (the window "stops inside" the write). */
  gateNext: Promise<void> | null = null;
  /** The next sendBatch commits, then reports a timeout (written, not confirmed). */
  commitThenTimeoutNext = false;
  /** The next sendBatch fails with a network error after its gate (nothing written). */
  failNext = false;
  async write(items: { id: string; update: Uint8Array }[]) {
    const n = ++this.calls;
    const g = this.gateNext;
    this.gateNext = null;
    if (g) await g;
    if (this.failNext) {
      this.failNext = false;
      throw new Error('network offline');
    }
    // firestore.rules: /updates/{u} allows create only – a set on an existing id is an update: denied.
    if (items.some((i) => this.docs.has(i.id))) {
      this.log.push(`#${n} DENIED`);
      throw new Error('Missing or insufficient permissions.');
    }
    for (const it of items) this.docs.set(it.id, it.update);
    this.log.push(`#${n} create ${items.length}`);
    if (this.commitThenTimeoutNext) {
      this.commitThenTimeoutNext = false;
      throw new Error('network timeout – server did not confirm the write');
    }
  }
  text(): string {
    const d = new Y.Doc();
    for (const u of this.docs.values()) Y.applyUpdate(d, u);
    return d.getText('t').toString();
  }
}

const transport = (fs: FakeFS): Transport =>
  ({
    queued: true,
    async start() {},
    send() {},
    presence() {},
    async stop() {},
    sendBatch: (items: { id: string; update: Uint8Array }[]) => fs.write(items),
  }) as unknown as Transport;

// A "window": its own queue instance (shared IndexedDB), its own connected session and document.
interface Win {
  q: SyncQueue;
  doc: Y.Doc;
  live: Map<string, LiveSession>;
}
const hub = new FakeLockHub();
function win(id: string, fs: FakeFS, pid: string, locks = true): Win {
  const q = new SyncQueue({ locks: locks ? hub.client(id) : null, busyMs: () => 20 });
  const doc = new Y.Doc();
  const live = new Map<string, LiveSession>([[pid, { t: transport(fs), doc, canWrite: true, uid: 'u1' }]]);
  q.register('yjs', yjsDelivery(live, id), { exclusive: true });
  return { q, doc, live };
}

// Real Yjs updates of one author per scenario: "e<i> " appended, one update per edit.
let author = new Y.Doc();
let last: Uint8Array = new Uint8Array();
const newAuthor = () => {
  author = new Y.Doc();
  author.on('update', (u: Uint8Array) => (last = u));
};
const edit = (i: number) => {
  author.getText('t').insert(author.getText('t').length, `e${i} `);
  return last;
};
const drained = async (pid: string) => until(async () => (await queued(pid)).length === 0);
const add = (pid: string, payload: Uint8Array) => db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: Date.now(), attempts: 0 });
const queued = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).map((i) => i.seq);
const upto = (n: number) => Array.from({ length: n }, (_, k) => `e${k + 1} `).join('');

// The items below have no account (as written by earlier versions): they belong to the account that
// claimed the earlier data on this device (#63) – the sessions here are that account's.
localStorage.setItem('aidraft.cloud.legacyUid', 'u1');
setCurrentAccount('u1'); // the account signed in in these windows
connectivity.report(true);
await wait(700); // the constructors' own timers pass with an empty queue

// 1. Two windows, Web Locks: A is inside the write of 1..5, 6..7 are queued, B tries meanwhile.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A', fs, 'p1');
  const B = win('B', fs, 'p1');
  await wait(600); // the new queues' own start-up timers pass before the race is set up
  for (let i = 1; i <= 5; i++) await add('p1', edit(i));
  let open!: () => void;
  fs.gateNext = new Promise<void>((r) => (open = r));
  const pA = A.q.flush();
  await until(() => fs.calls === 1);
  for (let i = 6; i <= 7; i++) await add('p1', edit(i));
  const t0 = Date.now();
  await B.q.flush();
  eq('1 lock: B does not wait for the window that delivers', Date.now() - t0 < 200, true);
  eq('1 lock: B sent nothing while A held the target', fs.calls, 1);
  eq('1 lock: B kept its items without counting a failure', (await db.sync_queue.where('key').equals('p1').toArray()).every((i) => i.attempts === 0), true);
  open();
  await pA;
  // B gets A's document from the server (another window's client id: not skipped by its listener).
  for (const u of fs.docs.values()) Y.applyUpdate(B.doc, u);
  // B tries again by its own timer (busy -> busyMs) and delivers 6, 7 – no manual flush.
  eq('1 lock: queue drains by itself', await until(async () => (await queued('p1')).length === 0), true);
  eq('1 lock: server has every edit', fs.text(), upto(7));
  eq('1 lock: nothing denied, each item sent once', fs.log, ['#1 create 1', '#2 create 1']);
  eq('1 lock: B shows the edits A queued and B delivered', B.doc.getText('t').toString().includes('e6 e7'), true);
  eq('1 lock: released', hub.holder(lockName.outbox('yjs', 'p1')), undefined);
}

// 2. Without Web Locks (old web view, separate processes): both deliver, ids differ – nothing denied.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A2', fs, 'p2', false);
  const B = win('B2', fs, 'p2', false);
  await wait(600); // the new queues' own start-up timers pass before the race is set up
  for (let i = 1; i <= 5; i++) await add('p2', edit(i));
  let open!: () => void;
  fs.gateNext = new Promise<void>((r) => (open = r));
  const pA = A.q.flush();
  await until(() => fs.calls === 1);
  await add('p2', edit(6));
  await B.q.flush(); // B delivers 1..6 and removes them
  open();
  await pA; // A's older chunk 1..5 under its own id
  eq('2 no locks: nothing denied', fs.log.some((l) => l.includes('DENIED')), false);
  eq('2 no locks: server has every edit', fs.text(), upto(6));
  eq('2 no locks: queue empty', await queued('p2'), []);
  await add('p2', edit(7));
  await A.q.flush();
  await drained('p2');
  for (const u of fs.docs.values()) Y.applyUpdate(A.doc, u); // what B delivered comes from the server
  eq('2 no locks: a later edit still reaches the server', fs.text(), upto(7));
  eq('2 no locks: A shows what it delivered', A.doc.getText('t').toString(), upto(7));
}

// 3. A failure never brings back rows another window delivered and removed meanwhile.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A3', fs, 'p3', false);
  const B = win('B3', fs, 'p3', false);
  await wait(600); // the new queues' own start-up timers pass before the race is set up
  for (let i = 1; i <= 3; i++) await add('p3', edit(i));
  let open!: () => void;
  fs.gateNext = new Promise<void>((r) => (open = r));
  const pA = A.q.flush();
  await until(() => fs.calls === 1);
  // B delivers 1..3 and removes them while A is inside its write
  await B.q.flush();
  fs.failNext = true; // A's write now fails (network)
  open();
  await pA;
  eq('3 failure: rows removed by another window stay removed', await queued('p3'), []);
  eq('3 failure: server has every edit', fs.text(), upto(3));
  connectivity.report(true); // the network error marked the device offline
}

// 4. One window: written but not confirmed (timeout) -> the retry is a new document, never denied.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A4', fs, 'p4');
  await add('p4', edit(1));
  fs.commitThenTimeoutNext = true;
  // Another test window may hold the target's lock for a moment (busy): until A's write happened.
  await until(async () => (await A.q.flush(), fs.calls === 1));
  eq('4 timeout: the item stays queued', (await queued('p4')).length, 1);
  connectivity.report(true); // the timeout marked the device offline; the connection is back
  await add('p4', edit(2));
  await A.q.flush();
  await drained('p4');
  eq('4 timeout: retry not denied', fs.log.some((l) => l.includes('DENIED')), false);
  eq('4 timeout: server has both edits', fs.text(), upto(2));
  eq('4 timeout: queue drains', await queued('p4'), []);
  eq('4 timeout: a duplicate document at most', fs.docs.size, 2);
}

// 5. Old queue rows (written by the previous version) and an id an earlier database already used:
// the new ids never collide with it.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A5', fs, 'p5');
  const seq = await add('p5', edit(1));
  fs.docs.set(`${localStorage.getItem('aidraft.device')}-${seq}`, new Uint8Array([0, 0])); // old-style id
  await A.q.flush();
  await drained('p5');
  eq('5 old id on the server: not denied', fs.log.some((l) => l.includes('DENIED')), false);
  eq('5 old id on the server: queue drains', await queued('p5'), []);
}

// 6. Not connected in this window: NotReady – kept, not counted, delivered by the connected window.
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A6', fs, 'p6');
  A.live.clear();
  await wait(600); // the new queue's own start-up timer passes (it would hold the lock during the check)
  await add('p6', edit(1));
  await A.q.flush();
  const rows = await db.sync_queue.where('key').equals('p6').toArray();
  eq('6 not connected: kept', rows.length, 1);
  eq('6 not connected: not counted as a failure', rows[0].attempts, 0);
  eq('6 not connected: lock released', hub.holder(lockName.outbox('yjs', 'p6')), undefined);
  const B = win('B6', fs, 'p6'); // a window connected to p6 opens
  await B.q.flush();
  eq('6 not connected: the connected window delivers', await drained('p6'), true);
}

// 9. The session is reopened while its window delivers: the new session gets what was sent
// (the transport skips the documents it sent itself, so nothing else would bring it).
{
  newAuthor();
  const fs = new FakeFS();
  const A = win('A9', fs, 'p9');
  await wait(600); // the new queue's own start-up passes go first (the gate is for the flush below)
  await add('p9', edit(1));
  let open!: () => void;
  fs.gateNext = new Promise<void>((r) => (open = r));
  const pA = A.q.flush();
  await until(() => fs.calls === 1);
  const reopened = new Y.Doc();
  A.live.set('p9', { t: transport(fs), doc: reopened, canWrite: true, uid: 'u1' });
  open();
  await pA;
  eq('9 reopened: the new session shows what was delivered', reopened.getText('t').toString(), upto(1));
  eq('9 reopened: the stopped one is left alone', A.doc.getText('t').toString(), '');
}

// 10. The items are read again under the lock: B read the queue, was held up by another target, and
// meanwhile A delivered the second one – B must not send its stale selection again.
{
  newAuthor();
  const fsX = new FakeFS();
  const fsY = new FakeFS();
  const mk = (id: string) => {
    const q = new SyncQueue({ locks: hub.client(id), busyMs: () => 20 });
    const live = new Map<string, LiveSession>([
      ['pX', { t: transport(fsX), doc: new Y.Doc(), canWrite: true, uid: 'u1' }],
      ['pY', { t: transport(fsY), doc: new Y.Doc(), canWrite: true, uid: 'u1' }],
    ]);
    q.register('yjs', yjsDelivery(live, id), { exclusive: true });
    return q;
  };
  const qA = mk('A10');
  const qB = mk('B10');
  await wait(600);
  await add('pX', edit(1));
  await add('pY', edit(2));
  let open!: () => void;
  fsX.gateNext = new Promise<void>((r) => (open = r));
  const pB = qB.flush(); // B: groups pX, pY – held up inside pX
  await until(() => fsX.calls === 1);
  await qA.flush(); // A: pX busy, delivers pY and removes it
  eq('10 re-read: A delivered the second target', fsY.calls, 1);
  open();
  await pB;
  eq('10 re-read: B does not send what A delivered meanwhile', fsY.calls, 1);
  eq('10 re-read: queue empty', [...(await queued('pX')), ...(await queued('pY'))], []);
}

// 11. A viewer's window (issue #59): never delivers – the items stay, uncounted, for a window that may write.
{
  newAuthor();
  const fs = new FakeFS();
  const V = win('V11', fs, 'p11');
  V.live.get('p11')!.canWrite = false;
  await wait(600); // the new queue's own start-up timer passes
  await add('p11', edit(1));
  await add('p11', edit(2));
  await V.q.flush();
  const rows = await db.sync_queue.where('key').equals('p11').toArray();
  eq('11 viewer: the queued edits are kept', rows.length, 2);
  eq('11 viewer: not counted as a failure', rows.every((i) => i.attempts === 0), true);
  eq('11 viewer: nothing written', fs.calls, 0);
  eq("11 viewer: nothing applied to the viewer's document", V.doc.getText('t').toString(), '');
  let st = { pending: 0, waiting: 0 };
  const off = V.q.subscribe((s) => (st = s));
  eq('11 viewer: shown as waiting, not as being sent', st.waiting >= 2 && st.waiting <= st.pending, true);
  off();
  eq('11 viewer: lock released', hub.holder(lockName.outbox('yjs', 'p11')), undefined);
  const E = win('E11', fs, 'p11'); // a window with the right to edit opens the project
  await E.q.flush();
  eq('11 viewer: the editing window delivers them', await drained('p11'), true);
  eq('11 viewer: server has both edits', fs.text(), upto(2));
}

// ------------------------------------------------------------------ local copy y:<pid> from two windows
const B_ = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const texts = (p: Project) => p.blocks.map((b) => b.text);
const base = newProject([B_('s1', 'scene', 'INT. BYT - DEN'), B_('a1', 'action', 'jedna'), B_('a2', 'action', 'dva'), B_('a3', 'action', 'tři')]);
const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
const ev = { remote() {}, peers() {}, status() {} };
// Rows of a project not opened any more (#571): cleaned at the first session of the start (checked at the end).
const OLD_ROWS: [string, number][] = [['1:1', 100], ['1:2', 1], ['c1', 100]];
for (const [id, days] of OLD_ROWS) await db.docs.put({ key: `anc:u9:old:${id}`, info: { id, t: 1 }, updatedAt: Date.now() - days * 86_400_000 } as never);
{
  const seed = new SyncEngine();
  seed.seed(base);
  await putDoc({ key: 'y:p7', state: Y.encodeStateAsUpdate(seed.doc) }); // written by an older version (no tag)
  const offline = { ...transport(new FakeFS()), sendBatch: undefined } as unknown as Transport;
  const wA = new CollabSession(offline, 'owner', me, ev, 'p7');
  const wB = new CollabSession(offline, 'owner', me, ev, 'p7');
  await wA.loadPersisted();
  await wB.loadPersisted();
  wA.markReady();
  wB.markReady();
  const domA = wA.read(base).blocks.map((b) => ({ ...b }));
  domA[1].text = 'jedna (okno A)';
  wA.pushBlocks(domA.filter((b) => b.id !== 'a2')); // A also deletes "dva"
  const domB = wB.read(base).blocks.map((b) => ({ ...b }));
  domB[3].text = 'tři (okno B)';
  wB.pushBlocks(domB);
  eq('7 copy: A stored', await wA.persistNow(), true);
  eq('7 copy: B stored', await wB.persistNow(), true);
  const r = new CollabSession(offline, 'owner', me, ev, 'p7');
  await r.loadPersisted();
  r.markReady();
  eq('7 copy: holds the edits of both windows, the deletion kept', texts(r.read(base)), ['INT. BYT - DEN', 'jedna (okno A)', 'tři (okno B)']);
  // Both at once (one transaction each: no write in between).
  domA[0].text = 'INT. BYT - NOC';
  wA.pushBlocks(domA.filter((b) => b.id !== 'a2'));
  await Promise.all([wA.persistNow(), wB.persistNow()]);
  const r2 = new CollabSession(offline, 'owner', me, ev, 'p7');
  await r2.loadPersisted();
  r2.markReady();
  eq('7 copy: concurrent writes keep both', texts(r2.read(base)), ['INT. BYT - NOC', 'jedna (okno A)', 'tři (okno B)']);
  // A writes again after the merge: what only B has must stay (the merged copy is not "A's own").
  domA[0].text = 'INT. BYT - RÁNO';
  wA.pushBlocks(domA.filter((b) => b.id !== 'a2'));
  await wA.persistNow();
  await wA.persistNow();
  const r3 = new CollabSession(offline, 'owner', me, ev, 'p7');
  await r3.loadPersisted();
  r3.markReady();
  eq('7 copy: later writes of the same window keep the other window\'s edits', texts(r3.read(base)), ['INT. BYT - RÁNO', 'jedna (okno A)', 'tři (okno B)']);
  await r3.stop();
  // A stopped session never writes its copy again: deleted after stop() (sharing ended, dropCopy) = stays deleted.
  const late = new CollabSession(offline, 'owner', me, ev, 'p8');
  await late.loadPersisted();
  late.markReady();
  const stopping = late.stop();
  const other = new SyncEngine();
  other.seed(base);
  Y.applyUpdate(late.engine.doc, Y.encodeStateAsUpdate(other.doc), REMOTE_ORIGIN); // arrives while stopping
  await stopping;
  await deleteDocs('y:u1:p8');
  await wait(600);
  eq('8 stopped: the deleted copy is not written back', await getDoc('y:u1:p8'), undefined);
  // The same window writing again: its own row is simply replaced (no merge needed).
  const before = (await getDoc('y:u1:p7'))!.version;
  await wA.persistNow();
  const after = (await getDoc('y:u1:p7'))!.version;
  eq('7 copy: writer tag changes with each write', before !== after && !!after, true);
  // An unreadable stored copy never blocks writing.
  await putDoc({ key: 'y:u1:p7', state: new Uint8Array([255, 255, 255]), version: 'other' });
  eq('7 copy: unreadable stored copy – still stored', await wB.persistNow(), true);
  for (const s of [wA, wB, r, r2]) await s.stop();
}

// D-082: a network error while delivering marks the connection down – the outbox probes again after
// its backoff (no browser `online` event comes while the device stays connected, e.g. only Drive in use).
// Reported down by someone else (no failed delivery of its own): it waits, as before.
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let tries = 0;
  const delivered: string[] = [];
  q.register('drive-save', async (items) => {
    // Other tests' items are not this queue's (all queues of the test share the outbox).
    if (!items[0].key.startsWith('probe') || items[0].key === 'probe3') throw new NotReady('jiný test');
    tries++;
    if (tries === 1) throw new Error('error sending request');
    delivered.push(...items.map((i) => i.payload as string));
  });
  await db.sync_queue.add({ kind: 'drive-save', key: 'probe1', payload: 'P1', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  eq('probe: the network error marked the connection down', [tries, connectivity.online, delivered], [1, false, []]);
  // The whole delivery: the handler, the item removed, then the connection reported back (after an
  // IndexedDB write – a loaded machine shows the moment in between).
  const back = await until(async () => delivered.length === 1 && connectivity.online && (await queued('probe1')).length === 0, 6_000);
  eq('probe: retried after the backoff without an online event – delivered, connection back', [back, tries, connectivity.online, await queued('probe1')], [true, 2, true, []]);

  // Down by another report (not this queue's failure): nothing is tried until the connection is back
  connectivity.report(false);
  await db.sync_queue.add({ kind: 'drive-save', key: 'probe2', payload: 'P2', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  await wait(2_500);
  eq('probe: reported down by someone else – waits (nothing tried)', [tries, (await queued('probe2')).length], [2, 1]);
  connectivity.report(true);
  await until(() => delivered.length === 2, 3_000);
  eq('probe: connection back – delivered', delivered, ['P1', 'P2']);

  // #675: what it reported about is gone – nobody is left to find out the server is back: the report is taken back
  tries = 0;
  await db.sync_queue.add({ kind: 'drive-save', key: 'probe4', payload: 'P4', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  eq('probe: down again', [tries, connectivity.online], [1, false]);
  await q.discard('drive-save', 'probe4');
  eq('probe: nothing left to send – not down for good, nothing asked', [await until(() => connectivity.online, 6_000), tries], [true, 1]);
}

// D-082: targets are delivered side by side – a long Drive upload never holds up another target (the
// live collaboration); one target's groups (accounts, #63) stay one after another, in order.
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let open!: () => void;
  const gate = new Promise<void>((r) => (open = r));
  const done: string[] = [];
  let active = 0;
  let maxSame = 0;
  q.register('drive-save', async (items) => {
    const it = items[0];
    if (!it.key.startsWith('lane-')) throw new NotReady('jiný test');
    if (it.key === 'lane-slow') await gate;
    if (it.key === 'lane-same') {
      active++;
      maxSame = Math.max(maxSame, active);
      await wait(30);
      active--;
    }
    done.push(`${it.key}:${it.uid ?? ''}`);
  });
  await db.sync_queue.add({ kind: 'drive-save', key: 'lane-slow', payload: 'S', timestamp: Date.now(), attempts: 0 });
  await db.sync_queue.add({ kind: 'drive-save', key: 'lane-fast', payload: 'F', timestamp: Date.now(), attempts: 0 });
  await db.sync_queue.add({ kind: 'drive-save', key: 'lane-same', payload: 'A', timestamp: Date.now(), attempts: 0, uid: 'uA' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'lane-same', payload: 'B', timestamp: Date.now(), attempts: 0, uid: 'uB' });
  void q.flush();
  const fast = await until(() => done.includes('lane-fast:'), 2_000);
  eq('lanes: a stuck upload of one project does not hold up another target', [fast, done.includes('lane-slow:')], [true, false]);
  // C1 (G4): queued while the long delivery runs – delivered at once, not after it
  await q.enqueue('drive-save', 'lane-late', 'L');
  const late = await until(() => done.includes('lane-late:'), 2_000);
  eq('lanes: an item queued during a long delivery goes at once', [late, done.includes('lane-slow:')], [true, false]);
  open();
  await until(() => done.includes('lane-slow:') && done.filter((d) => d.startsWith('lane-same')).length === 2, 3_000);
  eq('lanes: one target\'s groups one after another, in order', [done.filter((d) => d.startsWith('lane-same')), maxSame], [['lane-same:uA', 'lane-same:uB'], 1]);
  await db.sync_queue.where('key').anyOf('lane-slow', 'lane-fast', 'lane-same', 'lane-late').delete();
}

// D-082: at most LANES (4) targets at once; the others wait for a free lane and all are delivered
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let running = 0;
  let most = 0;
  const done: string[] = [];
  q.register('drive-save', async (items) => {
    if (!items[0].key.startsWith('cap-')) throw new NotReady('jiný test');
    running++;
    most = Math.max(most, running);
    await wait(40);
    running--;
    done.push(items[0].key);
  });
  for (let i = 0; i < 7; i++) await db.sync_queue.add({ kind: 'drive-save', key: `cap-${i}`, payload: 'x', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  await until(() => done.length === 7, 3_000);
  // Other tests' items share the outbox (they take a lane for a moment): side by side, never above 4.
  eq('lanes: side by side, at most 4 at once, all 7 delivered', [most >= 2 && most <= 4, done.length], [true, 7]);
}

// Z2 (G4): the probe gets NotReady (e.g. the project is being opened) – the next probe still comes,
// no `online` event needed
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let tries = 0;
  const got: string[] = [];
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'probe3') throw new NotReady('jiný test');
    tries++;
    if (tries === 1) throw new Error('error sending request');
    if (tries === 2) throw new NotReady('Projekt se právě otevírá.');
    got.push(items[0].payload as string);
  });
  await db.sync_queue.add({ kind: 'drive-save', key: 'probe3', payload: 'P3', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  const back = await until(async () => got.length === 1 && connectivity.online, 10_000); // the connection reported after the item is removed
  eq('probe: NotReady on the probe – probed again, delivered without an online event', [back, tries, connectivity.online], [true, 3, true]);
}

// C1 (G4): a failed target waits for its own backoff – a write to another target (e.g. the live
// collaboration) never makes it try the failing one again at once
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let triesA = 0;
  const got: string[] = [];
  q.register('drive-save', async (items) => {
    const k = items[0].key;
    if (!k.startsWith('gate-')) throw new NotReady('jiný test');
    if (k === 'gate-a') {
      triesA++;
      throw new Error('Google Disk: chyba serveru');
    }
    got.push(k);
  });
  await wait(600); // the new queue's own start-up passes go first
  await db.sync_queue.add({ kind: 'drive-save', key: 'gate-a', payload: 'A', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  const after = triesA;
  await q.enqueue('drive-save', 'gate-b', 'B');
  await until(() => got.includes('gate-b'), 2_000);
  await wait(100);
  eq('backoff per target: another target delivered, the failed one not tried again before its backoff', [after, triesA, got], [1, 1, ['gate-b']]);
  await db.sync_queue.where('key').anyOf('gate-a', 'gate-b').delete();
}

// #78: a handler's lasting refusal (a damaged Drive file): online, nothing removed, its own retry
// delay, the target named in the status; gone after a delivery or when its items are discarded
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let refuse = true;
  let tries = 0;
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'ref-a') throw new NotReady('jiný test');
    tries++;
    if (refuse) throw new Refused('Soubor je poškozený – podrobnosti.', 300_000, 'soubor je poškozený');
  });
  type St = { refused: { kind: string; key: string; short: string; detail: string } | null; online: boolean; lastError: string | null };
  let st: St | null = null;
  q.subscribe((x) => (st = x as St));
  const now = () => st as unknown as St;
  await wait(600);
  await db.sync_queue.add({ kind: 'drive-save', key: 'ref-a', payload: 'A', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  const row = (await db.sync_queue.where('key').equals('ref-a').toArray())[0];
  eq('#78 refused: kept (attempt counted), online, named with its short text and detail', [row?.attempts, now().online, now().refused, now().lastError], [1, true, { kind: 'drive-save', key: 'ref-a', short: 'soubor je poškozený', detail: 'Soubor je poškozený – podrobnosti.', code: '' }, 'Soubor je poškozený – podrobnosti.']);
  await wait(300);
  eq('#78 refused: not retried before its delay by a scheduled pass', tries, 1);
  refuse = false;
  q.flushSoon();
  await until(async () => (await db.sync_queue.where('key').equals('ref-a').count()) === 0);
  await wait(20);
  eq('#78 refused, then delivered: the refusal is gone', now().refused, null);
  refuse = true;
  await db.sync_queue.add({ kind: 'drive-save', key: 'ref-a', payload: 'B', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  eq('#78 refused again: named', now().refused?.key, 'ref-a');
  await q.discard('drive-save', 'ref-a');
  eq('#78 refused, then discarded: the refusal is gone', now().refused, null);
  // items removed by another window (straight from the shared queue): gone with the next pass here
  await db.sync_queue.add({ kind: 'drive-save', key: 'ref-a', payload: 'C', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  eq('#78 refused once more', now().refused?.key, 'ref-a');
  await db.sync_queue.where('key').equals('ref-a').delete();
  q.flushSoon();
  await until(() => now().refused === null);
  eq('#78 removed by another window: the refusal is gone after the next pass', now().refused, null);
}

// #185 follow-up: the connection back keeps a refused target's retry (the target answered – the
// connection was never the reason), a failed one is tried at once. Back in the app (retryRefused): a
// refusal with a code is tried again now, at most once per gap; one without a code (#78): nothing.
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let code = 'drive-full';
  let refuse = true;
  const tries = { b: 0, c: 0 };
  q.register('drive-save', async (items) => {
    const k = items[0].key;
    if (k === 'ref-c') {
      tries.c++;
      throw new Error('server 503');
    }
    if (k !== 'ref-b') throw new NotReady('jiný test');
    tries.b++;
    if (refuse) throw new Refused('Disk je plný.', 300_000, 'plný', code);
  });
  type St = { refused: { key: string; code: string } | null; online: boolean };
  let st: St | null = null;
  q.subscribe((x) => (st = x as unknown as St));
  await wait(600);
  await db.sync_queue.add({ kind: 'drive-save', key: 'ref-b', payload: 'A', timestamp: Date.now(), attempts: 0 });
  await db.sync_queue.add({ kind: 'drive-save', key: 'ref-c', payload: 'C', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  eq('#185 refused with a code, the other failed', [(st as unknown as St).refused?.code, tries.b, tries.c], ['drive-full', 1, 1]);
  connectivity.report(false);
  await wait(20);
  eq('#185 offline: no try back in the app', q.retryRefused(0), false);
  const retryAt = (q as unknown as { retryAt: Map<string, number> }).retryAt;
  const refusedAt = retryAt.get('drive-save\u0000ref-b');
  connectivity.report(true);
  eq('#185 connection back: the failed target\'s wait dropped, the refused one\'s kept', [retryAt.has('drive-save\u0000ref-c'), retryAt.get('drive-save\u0000ref-b') === refusedAt && !!refusedAt], [false, true]);
  await until(() => tries.c >= 2, 1_500);
  await wait(200);
  eq('#185 connection back: the failed target tried at once, the refused one keeps its retry', [tries.c >= 2, tries.b], [true, 1]);
  eq('#185 back in the app: the refused target tried again now', q.retryRefused(60_000), true);
  await until(() => tries.b === 2, 1_500);
  eq('#185 … tried', tries.b, 2);
  eq('#185 back in the app again within the gap: not tried', q.retryRefused(60_000), false);
  await wait(200);
  eq('#185 … no try', tries.b, 2);
  // Only refusals with a code are tried: a failed target's backoff stands
  const cBefore = tries.c;
  const retryRefusedAgain = (q as unknown as { refusedRetried: number });
  retryRefusedAgain.refusedRetried = 0;
  eq('#185 back in the app (the default gap): tried', q.retryRefused(), true);
  eq('#185 … at once again (within 90 s): not', q.retryRefused(), false);
  await until(() => tries.b === 3, 1_500);
  await wait(100);
  eq('#185 … only the refused target with a code tried (the failed one waits for its backoff)', [tries.b, tries.c], [3, cBefore]);
  // A refusal without a code (a damaged file, #78): the app coming back starts nothing
  code = '';
  await q.flush();
  eq('#185 a refusal without a code: no try back in the app', [(st as unknown as St).refused?.key, (st as unknown as St).refused?.code, q.retryRefused(0)], ['ref-b', '', false]);
  // Fixed meanwhile: delivered on the next try, nothing refused any more
  code = 'drive-denied';
  await q.flush();
  refuse = false;
  eq('#185 fixed: back in the app tries it', q.retryRefused(0), true);
  await until(async () => (await db.sync_queue.where('key').equals('ref-b').count()) === 0, 1_500);
  await db.sync_queue.where('key').equals('ref-c').delete();
  q.flushSoon();
  await until(() => (st as unknown as St).refused === null, 1_500);
  eq('#185 … delivered, no refusal: back in the app starts nothing', [(st as unknown as St).refused, q.retryRefused(0)], [null, false]);
}

let accountNow = false;
// #168: NotReady while nothing of this account is pending (another account's save, nobody signed in) –
// tried again later, never at once (it used to loop every ~1 ms, reading the whole queue each time).
{
  setCurrentAccount(null);
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let calls = 0;
  const got: string[] = [];
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'spin1') throw new NotReady('jiný test');
    calls++;
    // The item is uX's: delivered only once uX is signed in.
    if (!accountNow) throw new NotReady('Uložení jiného účtu');
    got.push(items[0].payload as string);
  });
  await wait(600); // the constructor's first pass is over (as #78)
  await db.sync_queue.add({ kind: 'drive-save', key: 'spin1', payload: 'x', timestamp: Date.now(), attempts: 0, uid: 'uX' });
  await q.flush();
  const c0 = calls;
  await wait(300);
  eq('NotReady with nothing of this account pending: not retried at once (no busy loop)', calls - c0 <= 1, true);
  const kept = await db.sync_queue.where('key').equals('spin1').toArray();
  eq('… the item is kept as it was (nothing deleted, no attempt counted)', kept.map((x) => [x.payload, x.uid, x.attempts]), [['x', 'uX', 0]]);
  // The account it belongs to signs in: the queue wakes at once (not after the 5 s).
  accountNow = true;
  setCurrentAccount('uX');
  const t0 = Date.now();
  q.accountChanged();
  const done = await until(async () => got.length === 1, 3_000);
  eq('… the account change wakes it at once and delivers', [done, Date.now() - t0 < 3_000, await db.sync_queue.where('key').equals('spin1').count()], [true, true, 0]);
  setCurrentAccount('u1');
}

// #172: a wake-up (here flushSoon – the project finished opening) that comes WHILE the target is being
// delivered finds it busy; the delivery then ends NotReady. It is tried again at once, not after the 5 s.
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let ready = false;
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const got: string[] = [];
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'wake1') throw new NotReady('jiný test');
    calls++;
    // The first delivery: the project is still opening (it finishes while this one runs).
    if (calls === 1) {
      await gate;
      throw new NotReady('Projekt se právě otevírá.');
    }
    if (!ready) throw new NotReady('Projekt se právě otevírá.');
    got.push(items[0].payload as string);
  });
  await wait(600); // the constructor's first pass is over
  await db.sync_queue.add({ kind: 'drive-save', key: 'wake1', payload: 'w', timestamp: Date.now(), attempts: 0, uid: 'u1' });
  q.flushSoon();
  eq('#172 the delivery has started', await until(() => calls === 1), true);
  ready = true;
  q.flushSoon(); // while it is being delivered
  await wait(20);
  const t0 = Date.now();
  release();
  const done = await until(() => got.length === 1, 4_000);
  eq('#172 a wake-up during a delivery that ends NotReady: delivered at once, not after 5 s', [done, Date.now() - t0 < 1_500, calls], [true, true, 2]);
  eq('… and removed from the queue', await db.sync_queue.where('key').equals('wake1').count(), 0);
  // Without a wake-up during the delivery it still waits (no busy loop, #168).
  let calls2 = 0;
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'wake2') throw new NotReady('jiný test');
    calls2++;
    throw new NotReady('Uložení jiného účtu');
  });
  await wait(50);
  await db.sync_queue.add({ kind: 'drive-save', key: 'wake2', payload: 'w', timestamp: Date.now(), attempts: 0, uid: 'u1' });
  q.flushSoon();
  await until(() => calls2 >= 1);
  await wait(400);
  eq('#172 NotReady with no wake-up meanwhile: not retried at once', calls2, 1);
  await db.sync_queue.where('key').equals('wake2').delete();
}

// #172 G4: a wake-up during a delivery that stays NotReady – one more attempt, then quiet (no loop).
{
  connectivity.report(true);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let calls = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  q.register('drive-save', async (items) => {
    if (items[0].key !== 'wake3') throw new NotReady('jiný test');
    calls++;
    if (calls === 1) await gate;
    throw new NotReady('Uložení jiného účtu');
  });
  await wait(600);
  await db.sync_queue.add({ kind: 'drive-save', key: 'wake3', payload: 'w', timestamp: Date.now(), attempts: 0, uid: 'u1' });
  q.flushSoon();
  await until(() => calls === 1);
  q.flushSoon(); // while it is being delivered
  await wait(20);
  release();
  await until(() => calls === 2, 1_500);
  await wait(1_000);
  eq('#172 still NotReady after the wake-up: exactly one more attempt, then the 5 s wait', calls, 2);
  await db.sync_queue.where('key').equals('wake3').delete();
}

{
  // A refused or failed target is never free to be started again before its retry time is set: the queue
  // tells its state (emit) only when the target is no longer being delivered AND its retry is known – a
  // pass in between (a timer, a new item) would otherwise try it again at once (a refused one not after
  // its 30 min, a failed one without its backoff; seen as a flaky store test, #185).
  connectivity.report(true);
  await db.sync_queue.clear();
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  const seen = new Set<string>();
  const inner = q as unknown as { active: Map<string, unknown>; retryAt: Map<string, number>; refreshCount: () => Promise<void> };
  const gaps: string[] = [];
  // Where a lane ends it awaits refreshCount (storage): checked at that moment – a target already free
  // there with no retry time is open to any pass meanwhile.
  const refresh = inner.refreshCount.bind(q);
  inner.refreshCount = () => {
    for (const key of ['gap-r', 'gap-f']) {
      const t = `drive-save\u0000${key}`;
      if (seen.has(key) && !inner.active.has(t) && !inner.retryAt.has(t) && !gaps.includes(key)) gaps.push(key);
    }
    return refresh();
  };
  const tries: Record<string, number> = {};
  q.register('drive-save', async (items) => {
    seen.add(items[0].key);
    tries[items[0].key] = (tries[items[0].key] ?? 0) + 1;
    if (items[0].key === 'gap-r') throw new Refused('Disk je plný.', 30 * 60_000, 'plný', 'drive-full');
    throw new Error('server 503');
  });
  await db.sync_queue.add({ kind: 'drive-save', key: 'gap-r', payload: 'R', timestamp: Date.now(), attempts: 0 });
  await db.sync_queue.add({ kind: 'drive-save', key: 'gap-f', payload: 'F', timestamp: Date.now(), attempts: 0 });
  await q.flush();
  await wait(300);
  // (flush itself tries a refused target again on purpose – force; the gap is about every other pass)
  eq('refused / failed: never free with no retry time (no gap for a pass to start it again at once)', [[...seen].sort(), gaps], [['gap-f', 'gap-r'], []]);
  // What the queue holds: both kept; the refused one tried by no pass but the flush after it (30 min)
  const rows = (await db.sync_queue.toArray()).sort((x, y) => x.key.localeCompare(y.key));
  const before = tries['gap-r'];
  await wait(300);
  eq('… both still queued, the refused one not tried again by any pass (its 30 min)', [rows.map((r) => [r.key, r.payload]), tries['gap-r'] === before, inner.retryAt.get('drive-save\u0000gap-r')! - Date.now() > 29 * 60_000], [[['gap-f', 'F'], ['gap-r', 'R']], true, true]);
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ #562: the connection back flushes the outbox
// An edit queued offline (or a delivery that failed while the connection came back) goes when the transport reports
// it is connected again – not after its backoff, while the status already says „synchronizováno“. Only on the change
// to online, only once the session is live; a role that can write watches concurrent overwrites (a viewer never writes).
{
  type H = Parameters<Transport['start']>[0];
  let h: H | null = null;
  const t = { ...transport(new FakeFS()), async start(handlers: H) { h = handlers; handlers.status('online'); } } as unknown as Transport;
  const flushes: number[] = [];
  const orig = syncQueue.flushSoon.bind(syncQueue);
  syncQueue.flushSoon = () => {
    flushes.push(1);
  };
  try {
    const s = new CollabSession(t, 'editor', me, ev, 'p562');
    await s.start();
    const atStart = flushes.length;
    eq('#562 start: one flush (the session became live)', atStart, 1);
    h!.status('online');
    eq('#562 online again without a change: no flush', flushes.length, atStart);
    h!.status('offline');
    h!.status('online');
    eq('#562 back online: the outbox flushed', flushes.length, atStart + 1);
    h!.status('error', 'x');
    h!.status('online');
    eq('#562 online after an error: flushed', flushes.length, atStart + 2);
    await s.stop();
    eq('#562 a role that writes watches concurrent edits', s.engine.concurrent !== null, true);
    const v = new CollabSession(t, 'viewer', me, ev, 'p562v');
    eq('#562 a viewer (writes nothing) does not', v.engine.concurrent, null);
  } finally {
    syncQueue.flushSoon = orig;
    await db.sync_queue.clear();
  }
}

// ------------------------------------------------------------------ #571: the common versions survive a restart
// What a device's edit wrote over is stored with the outbox: a restarted device still merges its offline edit with
// the collaborator's edit of another field; the shared copy's end removes the rows (another project's stay).
{
  const rowsOf = (pid: string) => db.docs.where('key').startsWith(`anc:u1:${pid}:`).toArray();
  const p0 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p0.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '', notes: '', items: [] });
  const server = new SyncEngine();
  server.seed(p0);
  const seed = Y.encodeStateAsUpdate(server.doc);
  const s = new CollabSession(transport(new FakeFS()), 'editor', me, ev, 'p571');
  await s.loadPersisted();
  Y.applyUpdate(s.engine.doc, seed, REMOTE_ORIGIN);
  const mine = s.engine.read(p0);
  mine.schedule.days[0].notes = 'Offline poznámka';
  s.engine.pushData(mine);
  const kept = await until(async () => (await rowsOf('p571')).some((r) => (r.info as { k?: string }).k === 'sdays/d1/'));
  eq('#571 the version written over is stored on the device', kept, true);
  const local = Y.encodeStateAsUpdate(s.engine.doc);
  await s.stop();
  // The collaborator, meanwhile.
  const theirs = server.read(p0);
  theirs.schedule.days[0].title = 'Nový název';
  server.pushData(theirs);
  // The restarted device: the stored versions, its local copy, then the collaborator's edit.
  await putDoc({ key: 'y:u1:p571', state: local, updatedAt: Date.now() } as never);
  const s2 = new CollabSession(transport(new FakeFS()), 'editor', me, ev, 'p571');
  eq('#571 the local copy is there after a restart', await s2.loadPersisted(), true);
  s2.engine.read(p0);
  Y.applyUpdate(s2.engine.doc, Y.encodeStateAsUpdate(server.doc), REMOTE_ORIGIN);
  const got = s2.engine.read(p0);
  eq('#571 after a restart: both fields, no record', [got.schedule.days[0].title, got.schedule.days[0].notes, got.mergeConflicts ?? []], ['Nový název', 'Offline poznámka', []]);
  await s2.stop();
  await putDoc({ key: 'anc:u1:p571x:1:1', info: { id: '1:1', k: 'x', v: '1', t: 1 }, updatedAt: 1 } as never);
  await CollabSession.forget('p571', 'u1');
  eq('#571 the copy forgotten: its rows gone, another project\'s stay', [(await rowsOf('p571')).length, (await rowsOf('p571x')).length], [0, 1]);
  await deleteDocs('anc:u1:p571x:1:1');
  eq('#571 rows of a project not opened for 90 days go, who wrote what stays', (await db.docs.where('key').startsWith('anc:u9:old:').primaryKeys()).sort(), ['anc:u9:old:1:2', 'anc:u9:old:c1']);
  // Edits waiting to be sent say who this device is, though it has no rows of it (an earlier version made them).
  {
    const doc = new Y.Doc();
    doc.clientID = 777;
    doc.getMap('beats').set('k', '{}');
    await syncQueue.enqueue('yjs', 'p571q', Y.encodeStateAsUpdate(doc), false, 'u1');
    const q = new CollabSession(transport(new FakeFS()), 'editor', me, ev, 'p571q');
    await q.loadPersisted();
    eq('#571 the clients of the queue are this device', (q as unknown as { ancestors: { isMine(id: string): boolean } }).ancestors.isMine('777:0'), true);
    await q.stop();
    await db.sync_queue.clear();
  }
  // Two windows, both offline: one deleted a day, the other wrote into it. Opened again: the day with the text, told.
  for (const last of ['deleting', 'writing']) {
    const pid = `p571w${last}`;
    const off = { ...transport(new FakeFS()), sendBatch: undefined } as unknown as Transport;
    await putDoc({ key: `y:u1:${pid}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
    const [x, y] = [new CollabSession(off, 'editor', me, ev, pid), new CollabSession(off, 'editor', me, ev, pid)];
    for (const w of [x, y]) (await w.loadPersisted(), w.markReady());
    const [px, py] = [x.engine.read(p0), y.engine.read(p0)];
    px.schedule.days = [];
    x.engine.pushData(px);
    py.schedule.days[0].notes = 'Druhé okno';
    y.engine.pushData(py);
    for (const w of last === 'deleting' ? [y, x] : [x, y]) await w.persistNow();
    await until(async () => (await rowsOf(pid)).filter((r) => /^c[1-9]/.test((r.info as { id: string }).id)).length >= 2);
    await until(async () => (await rowsOf(pid)).some((r) => (r.info as { id: string }).id.startsWith('d')));
    for (const w of last === 'deleting' ? [y, x] : [x, y]) await w.stop();
    const z = new CollabSession(off, 'editor', me, ev, pid);
    await z.loadPersisted();
    const pz = z.engine.read(p0);
    eq(`#571 two windows offline, the ${last} one stored last: the day back with the text, told`, [pz.schedule.days.map((d) => d.notes), (pz.mergeConflicts ?? []).map((c) => [c.kind, c.other])], [['Druhé okno'], [['deleted', 'Druhé okno']]]);
    await z.stop();
  }
  // What the queue brings from another window of this device counts as this device's (known before it is applied).
  {
    const fs = new FakeFS();
    const got: [number, number][] = [];
    const doc = new Y.Doc();
    const l = new Map<string, LiveSession>([['p571d', { t: transport(fs), doc, canWrite: true, uid: 'u1', wrote: (c) => got.push([c, doc.store.clients.size]) }]]);
    const other = new Y.Doc();
    other.clientID = 778;
    other.getMap('beats').set('k', '{}');
    await yjsDelivery(l, 'w571')([{ seq: 1, kind: 'yjs', key: 'p571d', uid: 'u1', payload: Y.encodeStateAsUpdate(other), timestamp: 1, attempts: 0 } as never], async () => undefined);
    eq('#571 the clients of a delivery are this device', [got[0], got.every(([c]) => c === 778), doc.getMap('beats').has('k')], [[778, 0], true, true]);
    // … also when the delivery is large and goes as what the document holds (#600).
    const big = new Y.Doc();
    big.clientID = 779;
    const ups: Uint8Array[] = [];
    big.on('update', (u: Uint8Array) => ups.push(u));
    for (let i = 0; i < 4; i++) big.getMap('beats').set('b', `${i}`.repeat(400_000));
    got.length = 0;
    let before: boolean | null = null;
    l.get('p571d')!.wrote = () => (before ??= doc.getMap('beats').has('b'));
    await yjsDelivery(l, 'w571')(ups.map((payload, i) => ({ seq: i + 2, kind: 'yjs', key: 'p571d', uid: 'u1', payload, timestamp: 1, attempts: 0 }) as never), async () => undefined);
    eq('#600 … of a large one too, before it is applied', [before, String(doc.getMap('beats').get('b')).length], [false, 400_000]);
  }
  // No room for the window's own state beside the merged one (#600): the copy stored stays, this window's edit comes
  // from the queue – both fields are there. (The merged copy alone would hide one of them without a word.)
  {
    const off = { ...transport(new FakeFS()), sendBatch: undefined } as unknown as Transport;
    await putDoc({ key: 'y:u1:p571f', state: seed, version: 'x', updatedAt: Date.now() } as never);
    const w = new CollabSession(off, 'editor', me, ev, 'p571f');
    await w.loadPersisted();
    w.markReady();
    const p = w.engine.read(p0);
    const sv = Y.encodeStateVector(w.engine.doc);
    p.schedule.days[0].notes = 'Toto okno';
    w.engine.pushData(p);
    const theirs2 = new SyncEngine();
    Y.applyUpdate(theirs2.doc, seed);
    const q = theirs2.read(p0);
    q.schedule.days[0].title = 'Druhé okno';
    theirs2.pushData(q);
    await putDoc({ key: 'y:u1:p571f', state: Y.encodeStateAsUpdate(theirs2.doc), version: 'y', updatedAt: Date.now() } as never);
    const put = db.docs.put;
    (db.docs as { put: unknown }).put = function (this: unknown, row: { info?: { own?: unknown } }) {
      if (row.info?.own) throw new Error('quota');
      return (put as (r: unknown) => unknown).call(db.docs, row);
    };
    eq('#600 no room for both states: not stored, the copy stays', [await w.persistNow(), (await getDoc('y:u1:p571f'))!.version], [false, 'y']);
    const queuedEdit = Y.encodeStateAsUpdate(w.engine.doc, sv);
    await until(async () => (await rowsOf('p571f')).some((r) => (r.info as { id: string }).id === `c${w.engine.doc.clientID}`));
    await w.stop();
    // … not even the queue has room: the merged copy alone, nothing is thrown away.
    const v = new CollabSession(off, 'editor', me, ev, 'p571f');
    await v.loadPersisted();
    v.markReady();
    const add0 = db.sync_queue.add;
    (db.sync_queue as { add: unknown }).add = () => {
      throw new Error('quota');
    };
    await putDoc({ key: 'y:u1:p571f', state: Y.encodeStateAsUpdate(theirs2.doc), version: 'z', updatedAt: Date.now() } as never);
    const pv = v.engine.read(p0);
    pv.schedule.days[0].callTime = '05:00';
    v.engine.pushData(pv);
    // (Stored right after the edit: whether the queue took it is waited for.)
    eq('#600 … nor for the queue: the merged copy is stored alone', await v.persistNow(), true);
    (db.sync_queue as { add: unknown }).add = add0;
    const alone = new Y.Doc();
    Y.applyUpdate(alone, (await getDoc('y:u1:p571f'))!.state!);
    eq('#600 … with the edits of both', [alone.store.clients.has(v.engine.doc.clientID), alone.store.clients.has(theirs2.doc.clientID)], [true, true]);
    await v.stop();
    await putDoc({ key: 'y:u1:p571f', state: Y.encodeStateAsUpdate(theirs2.doc), version: 'y', updatedAt: Date.now() } as never);
    (db.docs as { put: unknown }).put = put;
    const z = new CollabSession(off, 'editor', me, ev, 'p571f');
    await z.loadPersisted();
    Y.applyUpdate(z.engine.doc, queuedEdit, REMOTE_ORIGIN);
    const d = z.engine.read(p0).schedule.days[0];
    eq('#600 … opened again, the queue delivered: the edits of both windows', [d.title, d.notes], ['Druhé okno', 'Toto okno']);
    await z.stop();
  }
  // #672: the access lost while listening again: no longer a window that sends (told to the others by its lock).
  {
    const told: boolean[] = [];
    const set = LiveSessions.prototype.set;
    LiveSessions.prototype.set = function (pid, l) {
      if (pid === 'p672l') told.push(l.canWrite);
      return set.call(this, pid, l);
    };
    let refuse = false;
    let h!: TransportHandlers;
    const t = Object.assign(transport(new FakeFS()), {
      async start(x: TransportHandlers) {
        if (refuse) throw new NoAccessError('Bez přístupu.');
        h = x;
      },
    });
    connectivity.report(true);
    const s = new CollabSession(t, 'editor', me, ev, 'p672l');
    await s.start(newProject());
    const before = [...told];
    refuse = true;
    h.reconnect!();
    await until(() => !!s.noAccess);
    eq('#672 the access lost while listening again: the window sends no more', [before, told], [[true], [true, false]]);
    await s.stop();
    LiveSessions.prototype.set = set;
  }
  // The rows cannot be read: who wrote what is not known – every replaced version counts.
  const where = db.docs.where;
  (db.docs as { where: unknown }).where = () => {
    throw new Error('storage');
  };
  const s3 = new CollabSession(transport(new FakeFS()), 'editor', me, ev, 'p571y');
  await s3.loadPersisted().catch(() => false);
  (db.docs as { where: unknown }).where = where;
  eq('#571 rows unreadable: nothing is taken for certain', (s3 as unknown as { ancestors: { unknown: boolean } }).ancestors.unknown, true);
  await s3.stop();
}

// #645: which project the waiting edits are of – named only to the account they belong to.
{
  const was = currentAccount();
  await db.sync_queue.clear();
  setCurrentAccount('u1');
  await putDoc({ key: shareKey('u1', 'p645'), info: { info: { title: 'Film „A“' }, role: 'viewer' } });
  const V = win('V645', new FakeFS(), 'p645');
  V.live.get('p645')!.canWrite = false;
  await wait(600);
  await add('p645', new Uint8Array([0, 0]));
  await db.sync_queue.toCollection().modify({ uid: 'u1' });
  await V.q.flush();
  let st: QueueStatus | null = null;
  const all: QueueStatus[] = [];
  const off = V.q.subscribe((s) => all.push((st = s)));
  const now = () => st && [st.waiting, st.waitingFor.map((w) => [w.kind, w.key, w.title])];
  await until(() => st?.waitingFor[0]?.title === 'Film „A“');
  eq('#645 the waiting edits: their project named', now(), [1, [['yjs', 'p645', 'Film „A“']]]);
  all.length = 0;
  setCurrentAccount('u2');
  V.q.accountChanged(); // (the app's one is told by the controller)
  eq('#645 another account: the name gone at once', [all.length > 0, all.some((s) => s.waitingFor.some((w) => w.title))], [true, false]);
  await wait(50);
  await V.q.flush();
  await wait(50);
  eq('#645 … and never told to it later', [all.some((s) => s.waitingFor.some((w) => w.title)), now()], [false, [0, []]]);
  setCurrentAccount('u1');
  await V.q.flush();
  await until(() => st?.waitingFor[0]?.title === 'Film „A“');
  eq('#645 the account back: named again', now(), [1, [['yjs', 'p645', 'Film „A“']]]);
  // A slow reading of the names never replaces a later one; what waits no more is not named.
  {
    const table = db.docs as unknown as { get: unknown };
    const real = db.docs.get.bind(db.docs) as (k: string) => Promise<unknown>;
    const Q = V.q as unknown as { nameWaiting(): Promise<void>; emit(): void; waitingBy: Map<string, unknown> };
    let slow: (v: unknown) => void = () => undefined;
    table.get = () => new Promise((r) => (slow = r));
    const first = Q.nameWaiting();
    table.get = real;
    await Q.nameWaiting();
    slow({ info: { info: { title: 'Starý název' } } });
    await first;
    delete (table as { get?: unknown }).get;
    Q.emit();
    eq('#645 an older reading of the names comes late: not used', now(), [1, [['yjs', 'p645', 'Film „A“']]]);
    const had = new Map(Q.waitingBy);
    Q.waitingBy.clear();
    Q.emit();
    eq('#645 it waits no more: not named', now()?.[1], []);
    for (const [k, n] of had) Q.waitingBy.set(k, n);
  }
  await deleteDocs(shareKey('u1', 'p645'));
  await V.q.flush();
  await until(() => st?.waitingFor[0]?.title === null);
  eq('#645 no name known here: none', now(), [1, [['yjs', 'p645', null]]]);
  // #672: what they wait for, and how many of them.
  const why = () => st!.waitingFor.map((w) => [w.key, w.why, w.n]);
  await add('p645', new Uint8Array([0, 0]));
  await db.sync_queue.toCollection().modify({ uid: 'u1' });
  await V.q.flush();
  await until(() => st?.waitingFor[0]?.n === 2);
  eq('#672 read-only here: they wait for the right to edit', [st!.waiting, why()], [2, [['p645', 'project', 2]]]);
  // … the project open with it in another window: that one sends them (e.g. after its daily limit), never „open it“.
  {
    const other = new LiveSessions('O672', hub.client('O672'));
    const mine = new LiveSessions('M672', hub.client('M672'));
    const item = [{ seq: 1, kind: 'yjs', key: 'p645', uid: 'u1', payload: new Uint8Array([0, 0]), timestamp: 1, attempts: 0 }] as never;
    const told = () => yjsDelivery(mine, 'M672', hub.client('M672'))(item, async () => undefined).then(() => 'sent', (e: { why?: string }) => e.why);
    const s = (canWrite: boolean) => ({ t: transport(new FakeFS()), doc: new Y.Doc(), canWrite, uid: 'u1' });
    const got = [await told()];
    other.set('p645', s(true));
    await wait(5);
    got.push(await told());
    mine.set('p645', s(false));
    got.push(await told());
    other.set('p645', s(false)); // its right taken away
    await wait(5);
    got.push(await told());
    other.set('p645', s(true));
    other.set('p645', s(true)); // connected again
    await wait(5);
    got.push(await told());
    setCurrentAccount('u2');
    got.push(await told());
    setCurrentAccount('u1');
    other.delete('p645');
    await wait(5);
    got.push(await told());
    mine.set('p645', s(true));
    await wait(5);
    got.push(await told());
    mine.set('p645', { ...s(true), t: { queued: false } as never }); // this window's own lock is no other window
    await wait(5);
    got.push(await told());
    mine.delete('p645');
    await wait(5);
    got.push(await told());
    eq('#672 the project in another window', got, ['project', 'window', 'window', 'project', 'window', 'project', 'project', 'sent', 'project', 'project']);
  }
  let reason: 'merge' | 'window' = 'merge';
  V.q.register('drive-save', () => Promise.reject(new NotReady('x', reason)));
  await db.sync_queue.add({ kind: 'drive-save', key: 'd672', payload: 'x', timestamp: Date.now(), attempts: 0, uid: 'u1' });
  await V.q.flush();
  await until(() => st?.waitingFor.length === 2);
  eq('#672 another target: its own reason', [st!.waiting, why()], [3, [['p645', 'project', 2], ['d672', 'merge', 1]]]);
  reason = 'window';
  await V.q.flush();
  await until(() => !!st?.waitingFor.some((w) => w.why === 'window'));
  eq('#672 … told as it is after the next attempt', why(), [['p645', 'project', 2], ['d672', 'window', 1]]);
  off();
  await db.sync_queue.clear();
  setCurrentAccount(was);
}

// #706: this window could not send, another one did (the project handed over) – what this one says is put right.
{
  const row = (kind: 'drive-save' | 'yjs', key: string) => db.sync_queue.add({ kind, key, payload: 'x', timestamp: Date.now(), attempts: 0, uid: 'u1' });
  const mk = async (fn: () => Promise<void>) => {
    const q = new SyncQueue({ locks: null });
    let s!: QueueStatus;
    q.subscribe((x) => (s = { ...x }));
    q.register('drive-save', fn);
    await wait(600); // its own start-up timers
    let reads = 0;
    const read = (q as unknown as { refreshCount(): Promise<void> }).refreshCount.bind(q);
    (q as unknown as { refreshCount(): Promise<void> }).refreshCount = () => (reads++, read());
    return { q, now: () => s, reads: () => reads };
  };
  await db.sync_queue.clear();
  let tries = 0;
  const a = await mk(async () => {
    tries++;
    throw new Error('Google Disk odpověděl chybou 500.');
  });
  await row('drive-save', 'd706');
  await a.q.flush();
  eq('#706 not sent: said', [a.now().pending, !!a.now().lastError], [1, true]);
  await db.sync_queue.clear(); // the other window sent it
  const [t0, r0] = [tries, a.reads()];
  a.q.recount('drive-save:jiny');
  await wait(1_200);
  eq('#706 news of another target: nothing read', a.reads() - r0, 0);
  for (let i = 0; i < 5; i++) a.q.recount('drive-save:d706');
  eq('#706 sent by another window: the status is right within a few seconds', [await until(() => a.now().pending === 0, 4_000), a.now().lastError], [true, null]);
  eq('#706 … read once for more of its news, nothing sent again', [a.reads() - r0, tries - t0], [1, 0]);
  const r1 = a.reads();
  (a.q as unknown as { recountedAt: number }).recountedAt = -Infinity; // (otherwise the gap after the last one hides it)
  a.q.recount();
  await wait(1_300);
  eq('#706 nothing said to be waiting: the queue is not read at all', a.reads() - r1, 0);

  // Refused for good, or no connection: over too once nothing waits
  const b = await mk(async () => {
    throw new Refused('Soubor je poškozený.', 60_000, 'soubor je poškozený', 'drive-gone');
  });
  await row('drive-save', 'd706b');
  await b.q.flush();
  eq('#706 refused: said', b.now().refused?.key, 'd706b');
  await db.sync_queue.clear();
  b.q.recount();
  eq('#706 … sent by another window: said no more', await until(() => b.now().refused === null && b.now().pending === 0, 4_000), true);
  // Something else still waits: that one stays said
  const d = await mk(async () => {
    throw new Refused('Soubor je poškozený.', 60_000, 'soubor je poškozený', 'drive-gone');
  });
  await row('drive-save', 'd706d');
  await row('drive-save', 'd706e');
  await d.q.flush();
  await db.sync_queue.where('key').equals('d706d').delete();
  d.q.recount();
  eq('#706 another project still waits: its refusal stays', [await until(() => d.now().pending === 1, 4_000), d.now().refused?.key, d.q.refusedAs('drive-save', 'd706e')], [true, 'd706e', 'drive-gone']);
  await db.sync_queue.clear();

  // Who sent it tells it – only once it is out of the queue
  let left = -1;
  const e = await mk(async () => undefined);
  const told: string[] = [];
  e.q.onSent = (kind, key) => {
    told.push(`${kind} ${key}`);
    void db.sync_queue.count().then((n) => (left = n));
  };
  await row('drive-save', 'd706f');
  await e.q.flush();
  await until(() => left >= 0);
  eq('#706 the window that sent it tells the others, once it is sent', [told, left], [['drive-save d706f'], 0]);
  // No connection (last: its queue would report it down again)
  const c = await mk(async () => {
    throw new Error('network offline');
  });
  await row('drive-save', 'd706c');
  await c.q.flush();
  eq('#706 no connection: said', c.now().down, ['drive']);
  await db.sync_queue.clear();
  await (c.q as unknown as { refreshCount(): Promise<void> }).refreshCount(); // what recount() does
  eq('#706 … sent by another window: said no more', [c.now().down, c.now().pending], [[], 0]);
  connectivity.report(true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
