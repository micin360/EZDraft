// Issue #649 (D-233): the text never waits behind the positions of the cursor, at most one position is on its way,
// alone none is written, and the daily limit is told only when the server confirms no write at all. The real
// transport, delivery and queue against an in-memory Firestore that confirms the writes one after another, slowly.
import './offline-setup';
import * as Y from 'yjs';
import { commitHook, livePresence, pipe, put, store } from './fakes/firebase';
import { FirestoreTransport, renameCloudProject } from '../src/cloud/firestore';
import { clientId, type Peer, type PresenceInfo, type TransportHandlers } from '../src/cloud/transport';
import { yjsDelivery, type LiveSession } from '../src/cloud/session';
import { writes } from '../src/cloud/writes';
import { SyncQueue, syncQueue, type QueueStatus } from '../src/local/syncqueue';
import { connectivity } from '../src/local/connectivity';
import { db, setCurrentAccount } from '../src/local/db';

// The window's events (offline-setup.ts has none).
const handlers = new Map<string, Set<() => void>>();
Object.assign(window, {
  addEventListener: (t: string, fn: () => void) => void (handlers.get(t) ?? handlers.set(t, new Set()).get(t)!).add(fn),
  removeEventListener: (t: string, fn: () => void) => void handlers.get(t)?.delete(fn),
});

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** Within limits (the numbers are printed when they are not). */
const within = (name: string, x: number, min: number, max: number) => eq(`${name} (${min}–${max})`, x >= min && x <= max ? 'ok' : x, 'ok');
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(c: () => boolean | Promise<boolean>, ms = 5_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await c()) return true;
    await wait(5);
  }
  return false;
}

localStorage.setItem('aidraft.cloud.legacyUid', 'u1');
setCurrentAccount('u1');
connectivity.report(true);
livePresence.on = true;

const user = { uid: 'u1', name: 'Eva', email: '', photo: null } as never;
const me = (n: number): PresenceInfo => ({ uid: 'u1', name: 'Eva', photo: null, color: '#e5484d', view: 'editor', cursor: { blockId: 'b1', start: n, end: n } });
const mine = (pid: string) => `projects/${pid}/presence/${clientId}`;
const at = (pid: string) => (store.get(mine(pid))?.cursor as { start: number } | undefined)?.start;
/** The colleague's announcement (another device). */
const colleague = (pid: string, when = Date.now()) => put(`projects/${pid}/presence/kolega`, { ...me(0), uid: 'u2', name: 'Petr', at: when });
const sentTo = (path: string) => pipe.log.filter((w) => w.paths.includes(path));
const queued = (pid: string) => db.sync_queue.where('key').equals(pid).count();

/** A window with the project open. */
async function open(pid: string) {
  store.set(`projects/${pid}`, { owner: 'u1', link: 'edit', visitors: [], stateVersion: '', updatedAt: Date.now() });
  const doc = new Y.Doc();
  const t = new FirestoreTransport(pid, user, true);
  const live = new Map<string, LiveSession>([[pid, { t, doc, canWrite: true, uid: 'u1' }]]);
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  const off = writes.onConfirmed(() => q.limitOver());
  let peers: Peer[] = [];
  const st: QueueStatus[] = [];
  q.subscribe((s) => st.push({ ...s }));
  q.register('yjs', yjsDelivery(live, 'W'), { exclusive: true });
  await t.start({ update() {}, peers: (p) => (peers = p), status() {} } as TransportHandlers, () => new Uint8Array());
  let n = 0;
  doc.on('update', (u: Uint8Array, origin: unknown) => {
    if (origin === 'typed') void q.enqueue('yjs', pid, u, false, 'u1');
  });
  return {
    t,
    q,
    st,
    peers: () => peers,
    /** A letter typed: the text and the cursor after it, as the session sends them. */
    type() {
      n++;
      doc.transact(() => doc.getText('t').insert(doc.getText('t').length, 'a'), 'typed');
      t.presence(me(n));
      return n;
    },
    async close() {
      await t.stop();
      off();
      await db.sync_queue.where('key').equals(pid).delete();
    },
  };
}
const landed = (pid: string) => {
  const d = new Y.Doc();
  for (const [k, x] of store) if (k.startsWith(`projects/${pid}/updates/`)) Y.applyUpdate(d, (x.u as { toUint8Array(): Uint8Array }).toUint8Array());
  return d.getText('t').length;
};
/** Waits of 20 s and more take a hundredth (the limits of a commit), intervals of 15 s a fiftieth. */
async function fast(run: () => Promise<void>) {
  const { setTimeout: timeout, setInterval: interval } = window;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => timeout(f, ms >= 20_000 ? ms / 100 : ms);
  (window as { setInterval: unknown }).setInterval = (f: () => void, ms = 0) => interval(f, ms >= 15_000 ? ms / 50 : ms);
  try {
    await run();
  } finally {
    (window as { setTimeout: unknown }).setTimeout = timeout;
    (window as { setInterval: unknown }).setInterval = interval;
    pipe.ms = 0;
    pipe.gate = null;
    commitHook.fn = null;
  }
}

await wait(700); // the constructors' own timers pass with an empty queue

// P1. Alone: 4 s of typing is one announcement, no positions; whoever comes gets the position at once.
{
  const A = await open('p1');
  pipe.log.length = 0;
  for (let i = 0; i < 40; i++) {
    A.type();
    await wait(100);
  }
  eq('P1 alone: only the announcement', sentTo(mine('p1')).length, 1);
  eq('P1 alone: … with the first text, not a write of its own', sentTo(mine('p1'))[0].paths.length > 1, true);
  eq('P1 the time of the project once, not with every text', sentTo('projects/p1').length, 1);
  await until(async () => (await queued('p1')) === 0);
  const before = at('p1');
  colleague('p1');
  eq('P1 a colleague comes: the newest position within half a second', [before !== 40, await until(() => at('p1') === 40, 500)], [true, true]);
  // Away again: no positions.
  put('projects/p1/presence/kolega', null);
  const n = sentTo(mine('p1')).length;
  for (let i = 0; i < 15; i++) {
    A.t.presence(me(100 + i));
    await wait(100);
  }
  eq('P1 the colleague left: no positions again', sentTo(mine('p1')).length, n);
  await A.close();
  eq('P1 closed: nobody stays there', store.has(mine('p1')), false);
}

// P2. 15 s of typing in two with a slow server (every write confirmed 350 ms after the one before it).
{
  const A = await open('p2');
  colleague('p2');
  await wait(50);
  pipe.log.length = 0;
  pipe.ms = 350;
  const seen: { t: number; at: number; text: number }[] = [];
  const begin = performance.now();
  let beat = begin;
  let last = 0;
  while (performance.now() - begin < 15_000) {
    last = A.type();
    await wait(80);
    if (performance.now() - beat > 10_000) colleague('p2', ((beat = performance.now()), Date.now()));
    if (seen.at(-1)?.at !== at('p2')) seen.push({ t: performance.now(), at: at('p2') ?? -1, text: landed('p2') });
  }
  const end = performance.now();
  eq('P2 after the typing: all text is there within 2 s', await until(() => landed('p2') === last, 2_000), true);
  eq('P2 … the queue empty, never taken for the limit nor offline', [await until(async () => (await queued('p2')) === 0, 1_000), A.st.some((s) => s.lastError || s.refused || !s.online)], [true, false]);
  eq('P2 … and the last position too', await until(() => at('p2') === last, 2_500), true);
  const texts = pipe.log.filter((w) => w.paths.some((p) => p.includes('/updates/')) && w.at < end);
  within('P2 the text goes all the time: commits', texts.length, 18, 45);
  const gaps = (l: number[]) => Math.max(...l.slice(1).map((x, i) => x - l[i]));
  within('P2 … the longest pause between them, ms', gaps([begin, ...texts.map((w) => w.done)]), 1, 1_500);
  within('P2 the cursor keeps moving at the colleague: the longest pause, ms', gaps([begin, ...seen.map((x) => x.t)]), 1, 2_600);
  const places = sentTo(mine('p2')).filter((w) => w.at < end);
  within('P2 positions in 15 s', places.length, 8, 16);
  eq('P2 one position on its way at most', places.every((w, i) => !i || w.at >= places[i - 1].done), true);
  eq('P2 a text waits for one write before it at most', texts.every((w) => pipe.log.filter((x) => x.at < w.at && x.done > w.at).length <= 1), true);
  within('P2 the time of the project in 15 s', sentTo('projects/p2').length, 1, 3);
  pipe.ms = 0;
  await A.close();
}

// P3. Only the cursor moves (no text): at most one position a second, the first one soon, the last one always.
{
  const A = await open('p3');
  colleague('p3');
  await until(() => A.peers().length === 1);
  A.t.presence(me(0));
  await until(() => at('p3') === 0);
  await wait(1_100);
  pipe.log.length = 0;
  A.t.presence(me(1));
  eq('P3 a move after a while: there within half a second', await until(() => at('p3') === 1, 500), true);
  for (let i = 2; i <= 30; i++) {
    A.t.presence(me(i));
    await wait(100);
  }
  within('P3 positions in 3 s', sentTo(mine('p3')).length, 3, 4);
  eq('P3 the last position is there', await until(() => at('p3') === 30, 1_400), true);
  const n = sentTo(mine('p3')).length;
  A.t.presence(me(30));
  await wait(1_300);
  eq('P3 the same position is not written again', sentTo(mine('p3')).length, n);
  await A.close();
}

// P4. A slow line is no limit: other writes of the app before the text, all of them confirmed, just slowly.
await fast(async () => {
  const A = await open('p4');
  pipe.ms = 150;
  for (let i = 0; i < 5; i++) void renameCloudProject('p4', `N${i}`);
  A.type();
  await A.q.flush();
  eq('P4 slow writes before the text: waited for, delivered', [landed('p4'), await queued('p4'), A.st.some((s) => s.lastError || s.refused || !s.online)], [1, 0, false]);
  await A.close();
});

// P5. The real limit: nothing is confirmed. It is told with the reason, also when other writes stood before the text;
// once anything is confirmed, everything goes at once.
for (const before of [false, true])
  await fast(async () => {
    const pid = before ? 'p5b' : 'p5';
    const A = await open(pid);
    let free!: () => void;
    pipe.gate = new Promise((r) => (free = r));
    if (before) void renameCloudProject(pid, 'N');
    A.type();
    await A.q.flush();
    const s = A.st.at(-1)!;
    eq(`P5 ${pid} the limit: told why, online, the text kept`, [s.refused?.code, /denní limit/.test(s.refused?.short ?? ''), /denní limit/.test(s.lastError ?? ''), s.online, await queued(pid)], ['resource-exhausted', true, true, true, 1]);
    const wake = [...(A.q as unknown as { retryAt: Map<string, number> }).retryAt.values()][0];
    eq(`P5 ${pid} … a long pause`, wake - Date.now() > 29 * 60_000, true);
    A.type(); // typed meanwhile: waits too
    await wait(400);
    eq(`P5 ${pid} typed meanwhile: waits, the reason stays`, [await queued(pid), A.st.at(-1)!.refused?.code], [2, 'resource-exhausted']);
    // Tried again by hand: still the limit.
    await A.q.flush();
    eq(`P5 ${pid} tried again: still the limit, never offline`, [A.st.at(-1)!.refused?.code, connectivity.online], ['resource-exhausted', true]);
    pipe.gate = null;
    free();
    eq(`P5 ${pid} confirmed at last: all goes within a second, no reason left`, [await until(async () => (await queued(pid)) === 0, 1_000), landed(pid), A.st.at(-1)!.refused, A.st.at(-1)!.lastError], [true, 2, null, null]);
    await A.close();
  });

// P6. The confirmation comes just as the delivery is being refused: not missed.
{
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let tries = 0;
  q.register('yjs', async () => {
    if (++tries > 1) return;
    setTimeout(() => q.limitOver(), 0);
    throw Object.assign(new Error('x'), { code: 'resource-exhausted' });
  });
  await q.enqueue('yjs', 'p6', new Uint8Array([1]), false, 'u1');
  eq('P6 tried again at once', [await until(async () => (await queued('p6')) === 0, 1_500), tries], [true, 2]);
  // A refusal of another kind stands, whatever is confirmed.
  let st: QueueStatus | null = null;
  q.subscribe((s) => (st = s));
  tries = 0;
  q.register('yjs', () => (tries++, Promise.reject(Object.assign(new Error('x'), { code: 'invalid-argument' }))));
  await q.enqueue('yjs', 'p6', new Uint8Array([1]), false, 'u1');
  await until(() => !!st?.refused);
  q.limitOver();
  await wait(300);
  eq('P6 too large a change: its own reason, stands', [tries, st!.refused?.code, /odmítl/.test(st!.refused?.short ?? '')], [1, '', true]);
  await db.sync_queue.where('key').equals('p6').delete();
}

// P7. Closed in the middle of a write: nobody stays there.
{
  const A = await open('p7');
  colleague('p7');
  await until(() => A.peers().length === 1);
  pipe.ms = 200;
  A.t.presence(me(1));
  await until(() => sentTo(mine('p7')).length > 0);
  A.t.presence(me(2));
  await A.t.stop();
  await wait(1_500);
  eq('P7 closed during a position: gone, not written again', [store.has(mine('p7')), sentTo(mine('p7')).length], [false, 2]);
  await A.close();
  // Closed before the first announcement went.
  const B = await open('p7b');
  B.t.presence(me(1));
  void B.t.stop();
  await wait(700);
  eq('P7 closed before the announcement: none', store.has(mine('p7b')), false);
  await B.close();
  // Closed with a text and the position on their way together.
  const C = await open('p7c');
  C.type();
  await until(() => sentTo(mine('p7c')).length > 0);
  await C.t.stop();
  await wait(700);
  eq('P7 closed during a text: the text is there, the presence not', [landed('p7c'), store.has(mine('p7c'))], [1, false]);
  pipe.ms = 0;
  await C.close();
}

// P8. The window closing: the presence goes; when it stays open after all, it comes back.
{
  const A = await open('p8');
  A.t.presence(me(1));
  await until(() => at('p8') === 1);
  handlers.get('beforeunload')!.forEach((fn) => fn());
  await wait(20);
  A.type();
  await wait(500);
  eq('P8 closing: gone, a text sent meanwhile does not bring it back', [store.has(mine('p8')), landed('p8')], [false, 1]);
  eq('P8 the window stayed open: back', await until(() => store.has(mine('p8')), 1_500), true);
  await A.close();
}

// P9. A colleague whose app ended without a word disappears, though nothing else changes; one with a wrong clock gets
// the positions.
await fast(async () => {
  const A = await open('p9');
  colleague('p9', Date.now() - 44_000);
  await until(() => A.peers().length === 1);
  eq('P9 the colleague is here', A.peers().map((p) => p.id), ['kolega']);
  eq('P9 gone after the time', await until(() => A.peers().length === 0, 2_500), true);
  A.t.presence(me(1));
  await until(() => at('p9') === 1);
  A.t.presence(me(2));
  await wait(1_400);
  eq('P9 alone then: no position', at('p9'), 1);
  colleague('p9', Date.now() - 600_000);
  eq('P9 a colleague with a slow clock writes: gets the position', await until(() => at('p9') === 2, 1_500), true);
  await A.close();
});

// P10. The presence refused with the text: the text goes without it, and the next ones too.
{
  const A = await open('p10');
  let refused = 0;
  commitHook.n = 0;
  commitHook.fn = (_n, paths) => (paths.includes(mine('p10')) ? (refused++, 'denied') : 'ok');
  A.type();
  await A.q.flush();
  eq('P10 the text is there', [landed('p10'), await queued('p10'), refused], [1, 0, 1]);
  colleague('p10');
  await wait(1_500);
  A.type();
  await A.q.flush();
  eq('P10 the next text goes alone', [landed('p10'), refused, commitHook.n], [2, 1, 3]);
  eq('P10 the position goes by itself', await until(() => at('p10') === 2, 1_500), true);
  commitHook.fn = null;
  await A.close();
}

// P11. The app's own queue hears of every confirmed write (session.ts).
{
  let tries = 0;
  syncQueue.register('yjs', () => (++tries === 1 ? Promise.reject(Object.assign(new Error('x'), { code: 'resource-exhausted' })) : Promise.resolve()));
  await syncQueue.enqueue('yjs', 'p11', new Uint8Array([1]), false, 'u1');
  await until(() => syncQueue.refusedAs('yjs', 'p11') === 'resource-exhausted');
  await wait(300);
  eq('P11 refused for the limit: waits', tries, 1);
  await writes.follow(Promise.resolve());
  eq('P11 any write confirmed: goes at once', [await until(async () => (await queued('p11')) === 0, 1_000), tries], [true, 2]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
