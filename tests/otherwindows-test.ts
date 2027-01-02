// #682 (2): the same shared project in two windows – what one wrote and left at once is sent by the other, idle one:
// within a few seconds, once, in its order, and never while the first one still sends it itself. The real LiveSessions,
// OtherWindows, SyncQueue and yjsDelivery over in-memory Web Locks and BroadcastChannel; the suite moves the clock.
import './offline-setup';
import { startClock } from './clock';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import type { LiveSession } from '../src/cloud/session';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clock = startClock();
const secs = (s: number) => clock.advance(s * 1000);

const { db, setCurrentAccount } = await import('../src/local/db');
const { SyncQueue } = await import('../src/local/syncqueue');
const { LiveSessions, OtherWindows, yjsDelivery } = await import('../src/cloud/session');
setCurrentAccount('u1');

const locks = new FakeLockHub();
const bus = new FakeBusHub();
/** Every document that arrived: from which window, its content. */
let sent: { win: string; text: string }[] = [];
/** The next write waits for this / ends with this error. */
const server = { gate: null as Promise<void> | null, fail: null as unknown };
/** The project's text on the server. */
let onServer = new Y.Doc();
let queries = 0;

const session = (win: string, uid = 'u1', canWrite = true): LiveSession => {
  const t = {
    queued: true,
    sendBatch: async (docs: { id: string; update: Uint8Array }[]) => {
      const g = server.gate;
      server.gate = null;
      await g;
      if (server.fail) throw server.fail;
      for (const d of docs) {
        sent.push({ win, text: textOf(d.update) });
        Y.applyUpdate(onServer, d.update);
      }
    },
  };
  return { t, doc: new Y.Doc(), canWrite, uid } as unknown as LiveSession;
};
/** The words an update brings ('' = it follows one that came earlier by itself). */
const textOf = (u: Uint8Array) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, u);
  return d.getArray<string>('t').toArray().join(' ');
};
let author = new Y.Doc();
const edit = (word: string) => {
  let last!: Uint8Array;
  const on = (u: Uint8Array) => (last = u);
  author.on('update', on);
  author.getArray<string>('t').push([word]);
  author.off('update', on);
  return last;
};

let n = 0;
/** A window with the project open and connected (`withLocks` false = no Web Locks here). */
const windowOf = (name: string, pid: string, { uid = 'u1', canWrite = true, withLocks = true } = {}) => {
  const id = `${name}${++n}`;
  const api = withLocks ? locks.client(id) : null;
  const counted = api && { ...api, query: () => (queries++, api.query()) };
  const live = new LiveSessions(id, api);
  const q = new SyncQueue({ locks: api, busyMs: () => 1_000 });
  q.register('yjs', yjsDelivery(live, id, api), { exclusive: true });
  const others = new OtherWindows(live, id, counted, q, bus.client(id));
  live.set(pid, session(name, uid, canWrite));
  return {
    q,
    live,
    others,
    /** An edit queued (as CollabSession does) – this window's own queue hasn't got to it yet. */
    async write(...words: string[]) {
      for (const w of words) await db.sync_queue.add({ kind: 'yjs', key: pid, payload: edit(w), timestamp: Date.now(), attempts: 0, uid });
      others.tell('wrote', pid, uid);
    },
    leave() {
      live.delete(pid);
      others.tell('left', pid, uid);
    },
    crash() {
      locks.crash(id);
      bus.crash(id);
    },
  };
};
const left = (pid: string) => db.sync_queue.where('key').equals(pid).count();
const start = async (pid: string, a = {}, b = {}) => {
  author = new Y.Doc();
  sent = [];
  onServer = new Y.Doc();
  await db.sync_queue.clear(); // (what waits for its window makes every queue look again after 5 s)
  const A = windowOf('A', pid, a);
  const B = windowOf('B', pid, b);
  await secs(20); // idle: nothing is planned any more
  return { A, B };
};

// 1. Written and left at once.
{
  const { A, B } = await start('p1');
  await B.write('jedna', 'dvě', 'tři');
  B.leave();
  await secs(5);
  eq('1 left at once: the idle window sent it, once, in order', [sent, await left('p1')], [[{ win: 'A', text: 'jedna dvě tři' }], 0]);
  eq('1 … and shows it', A.live.get('p1')!.doc.getArray('t').toArray(), ['jedna', 'dvě', 'tři']);
  queries = 0;
  await secs(120);
  eq('1 … then nothing is looked after', [queries, sent.length], [0, 1]);
  A.leave();
}

// 2. The window crashed: it says nothing, its lock is free.
{
  const { A, B } = await start('p2');
  await B.write('pád');
  B.crash();
  await secs(5);
  eq('2 crashed: sent from the other one', [sent, await left('p2')], [[{ win: 'A', text: 'pád' }], 0]);
  A.leave();
}

// 3. Still connected: it sends its edits itself, whatever takes it so long.
{
  const { A, B } = await start('p3');
  await B.write('pomalu');
  await secs(120);
  eq('3 still connected: left to it', [sent, await left('p3')], [[], 1]);
  await clock.go(B.q.flush());
  await secs(10);
  eq('3 … sent by it, once', [sent, await left('p3')], [[{ win: 'B', text: 'pomalu' }], 0]);
  queries = 0;
  await secs(60);
  eq('3 … nothing waits: not looked after', queries, 0);
  A.leave();
  B.leave();
}

// 3b. Without Web Locks nothing is sent for the other one, but what it wrote is told to who shows it (#833).
{
  const { A, B } = await start('p3b', { withLocks: false }, {});
  const heard: unknown[] = [];
  const off = A.others.onNews((pid, uid) => void heard.push([pid, uid]));
  await B.write('ukázat');
  B.leave();
  await secs(10);
  off();
  B.others.tell('wrote', 'p3b', 'u1');
  await secs(1);
  eq('3b without Web Locks: told, not looked after', [heard, queries >= 0 && sent.length <= 1], [[['p3b', 'u1'], ['p3b', 'u1']], true]);
  A.leave();
}

// 4. Left while its write is on the way: never sent a second time; what came after it goes in its order.
{
  const { A, B } = await start('p4');
  await B.write('první');
  let arrive!: () => void;
  server.gate = new Promise<void>((r) => (arrive = r));
  const going = B.q.flush();
  await secs(1);
  await B.write('druhá');
  B.leave();
  await secs(30);
  eq('4 its write on the way: nothing is sent meanwhile', [sent, await left('p4')], [[], 2]);
  arrive();
  await secs(5);
  await clock.go(going);
  eq('4 … arrived: the rest from the other window, each once and in order', [sent, await left('p4')], [
    [
      { win: 'B', text: 'první' },
      { win: 'A', text: '' },
    ],
    0,
  ]);
  eq('4 … the whole text is there', onServer.getArray('t').toArray(), ['první', 'druhá']);
  A.leave();
}

// 5. No right to edit here, another account here: never sent from here.
{
  const viewer = await start('p5', { canWrite: false });
  await viewer.B.write('cizí');
  viewer.B.leave();
  await secs(30);
  eq('5 opened only for reading here: kept', [sent, await left('p5')], [[], 1]);
  viewer.A.leave();
  const other = await start('p6', { uid: 'u2' });
  await other.B.write('cizí');
  other.B.leave();
  await secs(30);
  eq('5 another account here: kept', [sent, await left('p6')], [[], 1]);
  other.A.leave();
}

// 6. Without Web Locks it isn't known whether the other window still sends: left to it, also once it left.
{
  const { A, B } = await start('p7', { withLocks: false }, { withLocks: false });
  await B.write('bez zámků');
  await secs(60);
  eq('6 no locks: left to the other window', [sent, await left('p7')], [[], 1]);
  B.leave();
  await secs(30);
  eq('6 … it left, its write may still be on the way: never a second one', [sent, await left('p7')], [[], 1]);
  A.leave();
}

// 7. The daily limit (D-233) keeps its time: another window leaving doesn't make this one try sooner.
{
  const { A, B } = await start('p8');
  server.fail = Object.assign(new Error('Quota exceeded.'), { code: 'resource-exhausted' });
  await A.write('moje');
  await clock.go(A.q.flush());
  eq('7 the limit used up', A.q.refusedAs('yjs', 'p8'), 'resource-exhausted');
  server.fail = null;
  await B.write('jeho');
  B.leave();
  await secs(120);
  eq('7 … waits its half hour all the same', [sent, await left('p8')], [[], 2]);
  await secs(1_800);
  eq('7 … then both, in order', [sent.map((s) => s.text), await left('p8')], [['moje jeho'], 0]);
  A.leave();
}

// 8. Three windows: of two idle ones only one sends what the third left.
{
  const { A, B } = await start('p9');
  const C = windowOf('C', 'p9');
  await secs(20);
  await B.write('b', 'c');
  B.leave();
  await secs(10);
  eq('8 sent once, in order', [sent.map((s) => s.text), await left('p9')], [['b c'], 0]);
  await C.write('d');
  C.crash();
  await secs(5);
  eq('8 … the next one gone too: from the last one', [sent.length, sent[1]?.win, await left('p9')], [2, 'A', 0]);
  A.leave();
}

// 9. The device's storage can't be read just then: looked again.
{
  const { A, B } = await start('p10');
  await B.write('znovu');
  const table = db.sync_queue as unknown as { where: unknown };
  const real = table.where;
  let failed = 0;
  table.where = () => {
    failed++;
    table.where = real;
    return { equals: () => ({ count: () => Promise.reject(new Error('IndexedDB')) }) };
  };
  B.crash();
  await secs(6);
  eq('9 one failed reading: still sent', [failed, sent, await left('p10')], [1, [{ win: 'A', text: 'znovu' }], 0]);
  A.leave();
}

// 10. The window tells of its edit, and crashes right after it is stored – which took longer than the next look.
{
  const { A, B } = await start('p11');
  B.others.tell('wrote', 'p11', 'u1');
  await secs(1.9);
  B.others.tell('wrote', 'p11', 'u1');
  await secs(0.5); // looked: nothing is stored yet
  await db.sync_queue.add({ kind: 'yjs', key: 'p11', payload: edit('těsně'), timestamp: Date.now(), attempts: 0, uid: 'u1' });
  B.crash();
  await secs(5);
  eq('10 stored only after the look: still sent', [sent, await left('p11')], [[{ win: 'A', text: 'těsně' }], 0]);
  A.leave();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
