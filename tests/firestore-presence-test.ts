// Issue #649 (D-233): the text never waits behind the positions of the cursor, at most one position is on its way,
// alone none is written, and the daily limit is told only when the server confirms no write at all. The real
// transport, delivery and queue against an in-memory Firestore that confirms the writes one after another, slowly.
import './offline-setup';
import * as Y from 'yjs';
import { afterGetFromServer, auth, commitHook, denyRead, firebase, held, livePresence, pipe, put, rules, store, unavailable } from './fakes/firebase';
import { FirestoreTransport } from '../src/cloud/firestore';
import { clientId, type Peer, type PresenceInfo, type TransportHandlers } from '../src/cloud/transport';
import { yjsDelivery, type LiveSession } from '../src/cloud/session';
import { writes } from '../src/cloud/writes';
import { NotReady, Refused, SyncQueue, syncQueue, type QueueStatus } from '../src/local/syncqueue';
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
  const off = writes.onSettled(() => q.limitOver());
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
/** Waits of 20 s and more (the limits of a commit) take `by` times less, intervals of 15 s a fiftieth;
 * `clock`: how many times faster the clock runs. */
async function fast(run: () => Promise<void>, by = 100, clock = 1) {
  const real = performance.now.bind(performance);
  const start = real();
  if (clock > 1) performance.now = () => start + (real() - start) * clock;
  const { setTimeout: timeout, setInterval: interval } = window;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => timeout(f, ms >= 20_000 ? ms / by : ms);
  (window as { setInterval: unknown }).setInterval = (f: () => void, ms = 0) => interval(f, ms >= 15_000 ? ms / 50 : ms);
  try {
    await run();
  } finally {
    performance.now = real;
    writes.resumed(); // by this clock again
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
  eq('P1 the time of the project once, not with every text', sentTo('projects/p1').length, 1);
  await until(async () => (await queued('p1')) === 0);
  const before = at('p1');
  colleague('p1');
  eq('P1 a colleague comes: the newest position at once', [before !== 40, await until(() => at('p1') === 40, 3_000)], [true, true]);
  // A letter now and then: its position goes with it, not by itself.
  await wait(1_100);
  pipe.log.length = 0;
  for (let i = 0; i < 5; i++) {
    A.type();
    await wait(1_300);
  }
  within('P1 positions going with their text, of 5', sentTo(mine('p1')).filter((w) => w.paths.length > 1).length, 3, 5);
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
  let stall = 0;
  while (performance.now() - begin < 15_000) {
    last = A.type();
    const from = performance.now();
    await wait(80);
    stall = Math.max(stall, performance.now() - from - 80); // (a busy machine)
    if (performance.now() - beat > 10_000) colleague('p2', ((beat = performance.now()), Date.now()));
    if (seen.at(-1)?.at !== at('p2')) seen.push({ t: performance.now(), at: at('p2') ?? -1, text: landed('p2') });
  }
  const end = performance.now();
  eq('P2 after the typing: all text is there within 2 s', await until(() => landed('p2') === last, 3_000), true);
  eq('P2 … the queue empty, never taken for the limit nor offline', [await until(async () => (await queued('p2')) === 0, 1_000), A.st.some((s) => s.lastError || s.refused || !s.online)], [true, false]);
  eq('P2 … and the last position too', await until(() => at('p2') === last, 5_000), true);
  const texts = pipe.log.filter((w) => w.paths.some((p) => p.includes('/updates/')) && w.at < end);
  within('P2 the text goes all the time: commits', texts.length, 12, 45);
  const gaps = (l: number[]) => Math.max(...l.slice(1).map((x, i) => x - l[i]));
  within('P2 … the longest pause between them, ms', gaps([begin, ...texts.map((w) => w.done)]) - 2 * stall, 1, 2_000);
  within('P2 the cursor keeps moving at the colleague: the longest pause, ms', gaps([begin, ...seen.map((x) => x.t)]) - 2 * stall, 1, 3_000);
  const places = sentTo(mine('p2')).filter((w) => w.at < end);
  within('P2 positions in 15 s', places.length, 5, 16);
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
  const from = performance.now();
  eq('P3 a move after a while: there at once', await until(() => at('p3') === 1, 3_000), true);
  for (let i = 2; i <= 30; i++) {
    A.t.presence(me(i));
    await wait(100);
  }
  within('P3 positions in 3 s', sentTo(mine('p3')).length, 2, Math.floor((performance.now() - from) / 1_000) + 1);
  eq('P3 the last position is there', await until(() => at('p3') === 30, 4_000), true);
  const n = sentTo(mine('p3')).length;
  A.t.presence(me(30));
  await wait(1_300);
  eq('P3 the same position is not written again', sentTo(mine('p3')).length, n);
  await A.close();
}

// P3b. A very slow server: one position on its way at most, none while a text is.
{
  const A = await open('p3b');
  colleague('p3b');
  await until(() => A.peers().length === 1);
  pipe.log.length = 0;
  pipe.ms = 2_000;
  for (let i = 1; i <= 45; i++) {
    A.t.presence(me(i));
    await wait(100);
  }
  const places = sentTo(mine('p3b'));
  eq('P3b one position on its way at most', [places.length > 1, places.every((w, i) => !i || (places[i - 1].done > 0 && w.at >= places[i - 1].done))], [true, true]);
  await until(() => pipe.log.every((w) => w.done));
  await wait(1_100);
  pipe.log.length = 0;
  A.type();
  await until(() => pipe.log.length > 0);
  const text = pipe.log[0];
  for (let i = 0; !text.done; i++) {
    A.t.presence(me(100 + i));
    await wait(100);
  }
  eq('P3b nothing sent after a text until it is there', pipe.log.filter((w) => w !== text && w.at < text.done).length, 0);
  pipe.ms = 0;
  await A.close();
}

const { F, db: cloud } = await firebase();
/** Another write of the app, in the same line. */
const otherWrite = (pid: string, title: string) => void writes.follow(F.updateDoc(F.doc(cloud, 'projects', pid), { title }));

// P4. A slow line is no limit: other writes of the app before the text, all of them confirmed, just slowly.
await fast(async () => {
  const A = await open('p4');
  pipe.ms = 150;
  for (let i = 0; i < 5; i++) otherWrite('p4', `N${i}`);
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
    if (before) otherWrite(pid, 'N');
    A.type();
    await A.q.flush();
    const s = A.st.at(-1)!;
    eq(`P5 ${pid} the limit: told why, online, the text kept`, [s.refused?.code, /denní limit/.test(s.refused?.short ?? ''), /denní limit/.test(s.lastError ?? ''), s.online, await queued(pid)], ['resource-exhausted', true, true, true, 1]);
    const wake = [...(A.q as unknown as { retryAt: Map<string, number> }).retryAt.values()][0];
    eq(`P5 ${pid} … a long pause`, wake - Date.now() > 29 * 60_000, true);
    A.type(); // typed meanwhile: waits too
    await wait(600);
    eq(`P5 ${pid} typed meanwhile: waits, the reason stays`, [await queued(pid), A.st.at(-1)!.refused?.code], [2, 'resource-exhausted']);
    // Tried again by hand: still the limit.
    await A.q.flush();
    eq(`P5 ${pid} tried again: still the limit, never offline`, [A.st.at(-1)!.refused?.code, connectivity.online], ['resource-exhausted', true]);
    pipe.gate = null;
    const before2 = A.st.length;
    free();
    eq(`P5 ${pid} confirmed at last: all goes at once, no reason left`, [await until(async () => (await queued(pid)) === 0, 1_000), landed(pid), A.st.at(-1)!.refused, A.st.at(-1)!.lastError], [true, 2, null, null]);
    eq(`P5 ${pid} … never said to wait for the project`, A.st.slice(before2).some((x) => x.waiting > 0), false);
    await A.close();
  });

// P5c. Other writes before the text and nothing confirmed for a while: not the limit yet.
await fast(async () => {
  const A = await open('p5c');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  otherWrite('p5c', 'N');
  A.type();
  setTimeout(() => ((pipe.gate = null), free()), 3_000);
  await A.q.flush();
  eq('P5c a wait of one and a half: delivered, no limit told', [landed('p5c'), A.st.some((s) => s.lastError || s.refused || !s.online)], [1, false]);
  await A.close();
}, 10);

// P5k. The limit with nothing else in the line is told after one wait (here 2 s), the next try too.
await fast(async () => {
  const A = await open('p5k');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  A.type();
  for (const name of ['the first try', 'the next one']) {
    const from = performance.now();
    await A.q.flush();
    within(`P5k ${name}, ms`, A.st.at(-1)!.refused?.code === 'resource-exhausted' ? performance.now() - from : -1, 1_900, 4_000);
  }
  // Any confirmed write takes the reason away at once.
  A.q.limitOver();
  eq('P5k over: no reason, no error', [A.st.at(-1)!.refused, A.st.at(-1)!.lastError], [null, null]);
  pipe.gate = null;
  free();
  await A.close();
}, 10);

// P5l. The device slept, or the connection came back, while a text was on its way: one more wait before the limit.
for (const how of ['slept', 'back'])
  await fast(async () => {
    const A = await open(`p5l${how}`);
    let free!: () => void;
    pipe.gate = new Promise((r) => (free = r));
    A.type();
    const real = performance.now.bind(performance);
    setTimeout(() => (how === 'back' ? writes.resumed() : (performance.now = () => real() + 3_600_000)), 1_000);
    const from = Date.now();
    await A.q.flush();
    within(`P5l ${how}: told after two waits, ms`, A.st.at(-1)!.refused ? Date.now() - from : -1, 3_900, 9_000);
    performance.now = real;
    pipe.gate = null;
    free();
    await A.close();
  }, 10);

// P5o. The access taken away meanwhile: the read is refused – an answer, never „offline“.
await fast(async () => {
  const A = await open('p5o');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  denyRead.add('projects/p5o');
  A.type();
  await A.q.flush();
  eq('P5o the read refused: online, the text kept', [A.st.some((s) => !s.online), await queued('p5o')], [false, 1]);
  denyRead.clear();
  pipe.gate = null;
  free();
  await A.close();
});

// P5d. No answer to a read either: the connection, not the limit.
await fast(async () => {
  const A = await open('p5d');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  unavailable.add('projects/p5d');
  A.type();
  await A.q.flush();
  const s = A.st.at(-1)!;
  eq('P5d the server does not answer: offline, kept, no limit', [connectivity.online, s.refused, await queued('p5d')], [false, null, 1]);
  unavailable.clear();
  pipe.gate = null;
  free();
  connectivity.report(true);
  await A.close();
});

// P5e. The line may move without a confirmation of this window: a large write in it, of another project.
await fast(async () => {
  const A = await open('p5e');
  let free!: () => void;
  const big = new Promise<void>((r) => (free = r));
  pipe.gate = big;
  void writes.follow(big, 200_000);
  const from = performance.now();
  A.type();
  void A.q.flush();
  await wait(5_000);
  eq('P5e behind a large write of another project: no limit, online', [A.st.some((s) => s.refused || !s.online), await queued('p5e')], [false, 1]);
  // Its own time (28 s for 200 kB, here 7) and two waits passed and nothing is confirmed: the limit after all.
  eq('P5e … for longer than the large one may take: the limit, told', await until(() => A.st.at(-1)!.refused?.code === 'resource-exhausted', 25_000), true);
  within('P5e … not before its time and two waits of the text, ms', performance.now() - from, 55_000, 120_000);
  pipe.gate = null;
  free();
  eq('P5e … then it goes', await until(async () => (await queued('p5e')) === 0, 3_000), true);
  await A.close();
}, 4, 4);

// P5n. A large write gets its whole time again once the connection is back.
{
  let free!: () => void;
  const real = performance.now.bind(performance);
  void writes.follow(new Promise<void>((r) => (free = r)), 200_000);
  performance.now = () => real() + 3_600_000;
  const was = writes.large;
  const A = await open('p5n');
  let open2!: () => void;
  pipe.gate = new Promise((r) => (open2 = r));
  unavailable.add('projects/p5n');
  await fast(async () => {
    A.type();
    await A.q.flush();
  });
  eq('P5n past its time, then the server does not answer: its time from then on', [was, writes.large], [false, true]);
  performance.now = real;
  writes.resumed(); // by this clock again
  unavailable.clear();
  free();
  open2();
  connectivity.report(true);
  await A.close();
}

// P5m. A large text of its own that is never confirmed: the limit too, not „offline“.
await fast(async () => {
  const A = await open('p5m');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  const big = new Y.Doc();
  big.getMap('m').set('i', new Uint8Array(150_000));
  await A.q.enqueue('yjs', 'p5m', Y.encodeStateAsUpdate(big), false, 'u1');
  const from = performance.now();
  const flushed = A.q.flush();
  eq('P5m counted as a large one', await until(() => writes.large, 1_000), true);
  await flushed;
  within('P5m after two waits of its own size, ms', performance.now() - from, 50_000, 200_000); // (27 s each)
  eq('P5m the limit, online, kept', [A.st.at(-1)!.refused?.code, A.st.some((s) => !s.online), await queued('p5m')], ['resource-exhausted', false, 1]);
  pipe.gate = null;
  free();
  eq('P5m confirmed at last: gone from the queue', await until(async () => (await queued('p5m')) === 0, 3_000), true);
  await A.close();
}, 20, 20);

// P5f. Another window's writes; a text refused by the rules while the server is asked.
await fast(async () => {
  const B = await open('p5f');
  let free2!: () => void;
  pipe.gate = new Promise((r) => (free2 = r));
  await writes.follow(Promise.resolve()); // (the clock of the blocks above ran ahead)
  const other = new BroadcastChannel('aidraft:writes');
  let asked = 0;
  other.onmessage = (e) => {
    const m = e.data as { ask?: string };
    if (m.ask && ++asked <= 2) other.postMessage({ reply: m.ask });
  };
  B.type();
  void B.q.flush();
  await until(() => asked >= 2, 8_000);
  eq('P5f another window’s writes are confirmed: no limit', [B.st.some((s) => s.refused), await queued('p5f')], [false, 1]);
  eq('P5f none any more: the limit', await until(() => B.st.at(-1)!.refused?.code === 'resource-exhausted', 8_000), true);
  // This window answers another one the same way.
  let replies = 0;
  other.onmessage = (e) => void ((e.data as { reply?: string }).reply === 'q1' && replies++);
  other.postMessage({ ask: 'q1', uid: 'u1', ms: 1 });
  await wait(200);
  eq('P5f asked by another window: nothing settled lately – no answer', replies, 0);
  await writes.follow(Promise.resolve());
  other.postMessage({ ask: 'q1', uid: 'u2', ms: 60_000 });
  await wait(200);
  eq('P5f … another account’s window: no answer', replies, 0);
  other.postMessage({ ask: 'q1', uid: 'u1', ms: 60_000 });
  eq('P5f … settled lately: answered', await until(() => replies === 1), true);
  other.close();
  pipe.gate = null;
  free2();
  await B.close();

  const C = await open('p5g');
  rules.getMissing = true;
  commitHook.fn = () => 'hang';
  afterGetFromServer.fn = () => {
    store.delete('projects/p5g');
    held.release(); // refused: the project is gone
  };
  const e = await C.t.sendBatch([{ id: 'x', update: new Uint8Array([0, 0]) }]).then(() => null, (x: { code?: string }) => x.code ?? x);
  eq('P5g refused while the server is asked: its own reason, not the limit', e, 'not-found');
  rules.getMissing = false;
  commitHook.fn = null;
  await C.close();
});

// P5h. Another account signed in while a text is on its way: the delivery ends (the SDK never tells how the write
// ended), though the new account's writes are confirmed all the time.
await fast(async () => {
  const A = await open('p5h');
  let free!: () => void;
  pipe.gate = new Promise((r) => (free = r));
  A.type();
  const done = A.q.flush().then(() => true);
  await until(() => pipe.log.some((w) => w.paths.some((p) => p.includes('p5h/updates/'))));
  auth.uid = 'u2';
  const beat = setInterval(() => void writes.follow(Promise.resolve()), 50);
  eq('P5h ends, the text kept, neither offline nor the limit', [await Promise.race([done, wait(4_000).then(() => false)]), await queued('p5h'), A.st.some((s) => s.refused || s.lastError || !s.online)], [true, 1, false]);
  clearInterval(beat);
  auth.uid = 'u1';
  pipe.gate = null;
  free();
  await A.close();
});

// P5i. The announcements: every 15 s with a colleague, every 30 s alone (the clock 20 times faster).
{
  const real = performance.now.bind(performance);
  const timeout = window.setTimeout;
  const start = real();
  performance.now = () => start + (real() - start) * 20;
  (window as { setTimeout: unknown }).setTimeout = (f: () => void, ms = 0) => timeout(f, ms / 20);
  const sleep = (ms: number) => new Promise((r) => timeout(r, ms));
  const middle = async (pid: string) => {
    pipe.log.length = 0;
    await sleep(6_500);
    const l = sentTo(mine(pid)).map((w) => w.at);
    const gaps = l.slice(1).map((x, i) => (x - l[i]) / 1_000).sort((a, b) => a - b);
    return gaps[Math.floor(gaps.length / 2)] ?? -1;
  };
  try {
    const A = await open('p5i');
    A.t.presence(me(1));
    within('P5i alone: announced every … s', await middle('p5i'), 29, 38);
    colleague('p5i', Date.now() + 60_000);
    await sleep(50);
    within('P5i with a colleague: every … s', await middle('p5i'), 14, 20);
    await A.close();
  } finally {
    performance.now = real;
    (window as { setTimeout: unknown }).setTimeout = timeout;
  }
}

// P5j. The limit, then the project closed: it waits for the project, not for the limit any more.
{
  let shut = false;
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  q.register('yjs', () => Promise.reject(shut ? new NotReady() : Object.assign(new Error('x'), { code: 'resource-exhausted' })));
  await q.enqueue('yjs', 'p5j', new Uint8Array([1]), false, 'u1');
  await q.flush();
  const was = q.refusedAs('yjs', 'p5j');
  shut = true;
  await q.flush();
  eq('P5j closed: the limit no more the reason', [was, q.refusedAs('yjs', 'p5j')], ['resource-exhausted', undefined]);
  shut = false;
  q.register('yjs', () => Promise.reject(shut ? new NotReady() : Object.assign(new Error('x'), { code: 'invalid-argument' })));
  await q.flush();
  const large = q.refusedAs('yjs', 'p5j');
  shut = true;
  await q.flush();
  eq('P5j … nor too large a change', [large, q.refusedAs('yjs', 'p5j')], ['', undefined]);
  q.register('yjs', () => Promise.reject(Object.assign(new Error('x'), { code: 'resource-exhausted' })));
  // Drive's refusal, which the user can do something about, is told before the limit.
  shut = false;
  q.register('drive-save', () => Promise.reject(new Refused('Disk je plný.', 60_000, 'plný', 'drive-full')));
  await q.flush();
  await q.enqueue('drive-save', 'p5j', 'x', false, 'u1');
  await q.flush();
  let st: QueueStatus | null = null;
  q.subscribe((s) => (st = s))();
  eq('P5j Drive full too: that is told', [q.refusedAs('yjs', 'p5j'), st!.refused?.code], ['resource-exhausted', 'drive-full']);
  await db.sync_queue.where('key').equals('p5j').delete();
}

// P6. The confirmation comes just as the delivery is being refused: not missed.
{
  const q = new SyncQueue({ locks: null, busyMs: () => 20 });
  let tries = 0;
  q.register('yjs', async () => {
    if (++tries > 1) return;
    setImmediate(() => q.limitOver()); // before the queue has written the refusal down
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
  A.type();
  await until(() => landed('p8') === 1);
  eq('P8 closing: gone, a text sent meanwhile does not bring it back', [store.has(mine('p8')), landed('p8')], [false, 1]);
  eq('P8 the window stayed open: back', await until(() => store.has(mine('p8')), 4_000), true);
  await A.close();
}

// P9. A colleague whose app ended without a word disappears, though nothing else changes; one with a wrong clock gets
// the positions.
await fast(async () => {
  const A = await open('p9');
  colleague('p9', Date.now() - 44_000);
  await until(() => A.peers().length === 1);
  eq('P9 the colleague is here', A.peers().map((p) => p.id), ['kolega']);
  eq('P9 gone after the time', await until(() => A.peers().length === 0, 5_000), true);
  A.t.presence(me(1));
  await until(() => at('p9') === 1);
  A.t.presence(me(2));
  await wait(1_400);
  eq('P9 alone then: no position', at('p9'), 1);
  colleague('p9', Date.now() - 600_000);
  eq('P9 a colleague with a slow clock writes: gets the position', await until(() => at('p9') === 2, 4_000), true);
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
  eq('P10 the position refused with it comes by itself', await until(() => at('p10') === 1, 5_000), true);
  await wait(1_200);
  A.type();
  await A.q.flush();
  eq('P10 the next text goes alone', [landed('p10'), refused, commitHook.n], [2, 1, 3]);
  eq('P10 the position goes by itself', await until(() => at('p10') === 2, 4_000), true);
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
