// #742: a shared project opened again right after writing – the local copy (`y:<uid>:<pid>`) is written a moment after
// the edits, the queue of the device has them all. What waits there is shown at once, compared with what others wrote
// meanwhile, never of another account, never sent twice; an unreadable item stops nothing.
import './offline-setup';
import * as Y from 'yjs';
import { CollabSession, PERSIST_MAX_MS, windowRuns } from '../src/cloud/session';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { deviceHas, readHeld, toHeld } from '../src/cloud/heldstate';
import type { Role } from '../src/cloud/firestore';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import { syncQueue } from '../src/local/syncqueue';
import { connectivity } from '../src/local/connectivity';
import { db, getDoc, putDoc, setCurrentAccount } from '../src/local/db';
import { newProject, type Block, type Project } from '../src/types';
import { cpuMs } from './cputime';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 3_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(5);
  }
  return false;
}

setCurrentAccount('u1');
const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
const ev = { remote() {}, peers() {}, status() {} };
const p0 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Petr jde.' }] as Block[]);
p0.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '', notes: '', items: [] });
const first = new SyncEngine();
first.seed(p0);
const seed = Y.encodeStateAsUpdate(first.doc);

/** The server: one document; what was sent to it. */
class Server {
  doc = new Y.Doc();
  sends = 0;
  constructor(state: Uint8Array = seed) {
    Y.applyUpdate(this.doc, state);
  }
  transport(): Transport {
    return {
      queued: true,
      start: async (h: TransportHandlers) => {
        h.update(Y.encodeStateAsUpdate(this.doc));
        h.status('online');
      },
      send() {},
      presence() {},
      async stop() {},
      sendBatch: async (items: { id: string; update: Uint8Array }[], sent?: (ids: string[]) => unknown) => {
        for (const i of items) (this.sends++, Y.applyUpdate(this.doc, i.update));
        await sent?.(items.map((i) => i.id));
      },
    } as unknown as Transport;
  }
  /** A collaborator edits what the server has. */
  edits(change: (p: Project) => void) {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(this.doc));
    const p = e.read(p0);
    change(p);
    e.pushBlocks(p.blocks);
    e.pushData(p);
    const update = Y.encodeStateAsUpdate(e.doc, Y.encodeStateVector(this.doc));
    Y.applyUpdate(this.doc, update);
    return update;
  }
}
const copy = (pid: string, state = seed, version = 'x') => putDoc({ key: `y:u1:${pid}`, state, version, updatedAt: Date.now() } as never);
const queued = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).length;
async function opened(pid: string, server: Server, role: Role = 'editor') {
  const s = new CollabSession(server.transport(), role, me, ev, pid);
  const there = await s.loadPersisted();
  s.markReady();
  return { s, there };
}
function write(s: CollabSession, change: (p: Project) => void) {
  const p = s.read(p0);
  change(p);
  s.pushBlocks(p.blocks);
  s.pushData(p);
}
/** The window is gone at once: its copy is not written any more. Its edits are in the queue. */
async function gone(s: CollabSession) {
  await until(() => s.stored);
  const x = s as unknown as { stopped: boolean; persistTimer: number; lookTimer: number; hasState: boolean };
  clearTimeout(x.persistTimer);
  clearTimeout(x.lookTimer);
  x.stopped = true;
  x.hasState = false;
}
const text = (s: CollabSession) => s.peek(p0).blocks.find((b) => b.id === 'a1')?.text;
const day = (s: CollabSession) => s.peek(p0).schedule.days[0];
const told = (s: CollabSession) => (s.peek(p0).mergeConflicts ?? []).map((c) => [c.kind, c.other]);

// ------------------------------------------------------------------ one window
{
  const pid = 'p742a';
  await copy(pid);
  const server = new Server();
  const { s: w } = await opened(pid, server);
  for (const t of ['Petr jde ven.', 'Petr jde ven a', 'Petr jde ven a čeká.']) write(w, (p) => (p.blocks[1].text = t));
  await gone(w);
  const n = await queued(pid);
  eq('the copy is behind the queue', [(await getDoc(`y:u1:${pid}`))!.version, n], ['x', 3]);
  const { s, there } = await opened(pid, server);
  eq('opened offline: what waits in the queue is there at once', [there, text(s), s.incomplete, told(s)], [true, 'Petr jde ven a čeká.', false, []]);
  eq('… nothing is queued again', [await queued(pid), s.queuedCount], [n, 0]);
  s.read(p0);
  eq('… and the copy gets it', await until(async () => {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, (await getDoc(`y:u1:${pid}`))!.state!);
    return e.read(p0).blocks[1].text === 'Petr jde ven a čeká.';
  }), true);
  // Connected: what waits is sent once, nothing of it is queued a second time.
  const enqueue = syncQueue.enqueue;
  let again = 0;
  syncQueue.enqueue = function (this: typeof syncQueue, ...a: Parameters<typeof enqueue>) {
    again++;
    return enqueue.apply(this, a);
  } as typeof enqueue;
  connectivity.report(true);
  await s.start();
  syncQueue.enqueue = enqueue;
  eq('connected: what is in the queue isn\'t queued again', again, 0);
  eq('… it is sent', await until(async () => (await queued(pid)) === 0), true);
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(server.doc));
  eq('… and the server has it', e.read(p0).blocks[1].text, 'Petr jde ven a čeká.');
  await s.stop();
  // A lost queue entry is still found.
  const { s: z } = await opened(pid, server);
  write(z, (p) => (p.blocks[1].text = 'Petr jde ven a čeká. Dlouho.'));
  await until(() => z.stored);
  await db.sync_queue.clear();
  await z.start();
  eq('an edit the queue lost is sent when connected', await until(() => {
    const d = new SyncEngine();
    Y.applyUpdate(d.doc, Y.encodeStateAsUpdate(server.doc));
    return d.read(p0).blocks[1].text === 'Petr jde ven a čeká. Dlouho.';
  }), true);
  await until(async () => (await queued(pid)) === 0);
  await z.stop();
}

// ------------------------------------------------------------------ two windows, a collaborator
{
  for (const same of [false, true]) {
    const pid = `p742w${same}`;
    await copy(pid);
    const server = new Server();
    const [{ s: a }, { s: b }] = [await opened(pid, server), await opened(pid, server)];
    write(a, (p) => (p.schedule.days[0].notes = 'První okno'));
    write(b, (p) => (same ? (p.schedule.days[0].notes = 'Druhé okno') : (p.schedule.days[0].title = 'Druhé okno')));
    await until(async () => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).count()) >= 2);
    for (const w of [a, b]) await gone(w);
    const { s } = await opened(pid, server);
    s.read(p0);
    const d = day(s);
    if (!same) eq('two windows closed: the edits of both, nothing to tell', [d.notes, d.title, told(s)], ['První okno', 'Druhé okno', []]);
    else eq('two windows wrote the same: one is shown, the other one told', [[d.notes, ...told(s).map((t) => t[1])].sort(), told(s).length], [['Druhé okno', 'První okno'], 1]);
    const [shown, before] = [d.notes, JSON.stringify(told(s))];
    await gone(s);
    const { s: s2 } = await opened(pid, server);
    s2.read(p0);
    eq(`… opened again: told no more (${same})`, [day(s2).notes, JSON.stringify(told(s2))], [shown, before]);
    await s2.start();
    await until(async () => (await queued(pid)) === 0);
    s2.read(p0);
    eq(`… nor when it is sent (${same})`, [day(s2).notes, JSON.stringify(told(s2))], [shown, before]);
    await s2.stop();
  }
  // One window open all the time, another one opened later, written in and closed; a collaborator wrote the same.
  {
    const pid = 'p742z';
    await copy(pid);
    const server = new Server();
    const { s: a } = await opened(pid, server);
    a.read(p0);
    const { s: b } = await opened(pid, server);
    write(b, (p) => (p.schedule.days[0].notes = 'Zavřené okno'));
    await gone(b);
    server.edits((p) => (p.schedule.days[0].notes = 'Kolegovo'));
    await a.start();
    a.read(p0);
    eq('the edit of a window closed since, a collaborator wrote the same: one shown, the other told', [[day(a).notes, ...told(a).map((t) => t[1])].sort(), told(a).length], [['Kolegovo', 'Zavřené okno'], 1]);
    await until(async () => (await queued(pid)) === 0);
    await a.stop();
  }
  // Closed before anything was read (the opening waited for the server): the copy isn't written merged, still told.
  {
    const pid = 'p742n';
    await copy(pid);
    const server = new Server();
    const { s: w } = await opened(pid, server);
    write(w, (p) => (p.schedule.days[0].notes = 'Toto okno'));
    await until(async () => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).count()) >= 1);
    await gone(w);
    const other = new SyncEngine();
    Y.applyUpdate(other.doc, seed);
    const q = other.read(p0);
    q.schedule.days[0].notes = 'Druhé okno';
    other.pushData(q);
    await putDoc({ key: `anc:u1:${pid}:c${other.doc.clientID}`, info: { id: `c${other.doc.clientID}`, t: Date.now() }, updatedAt: Date.now() } as never);
    await copy(pid, Y.encodeStateAsUpdate(other.doc), 'y');
    const { s: unread } = await opened(pid, server);
    await unread.stop();
    eq('stopped before anything was read: the copy stays as it was', (await getDoc(`y:u1:${pid}`))!.version, 'y');
    const { s } = await opened(pid, server);
    s.read(p0);
    eq('… opened again: both told as before', [[day(s).notes, ...told(s).map((t) => t[1])].sort(), told(s).length], [['Druhé okno', 'Toto okno'], 1]);
    eq('… and the copy is written then', await until(async () => (await getDoc(`y:u1:${pid}`))!.version !== 'y'), true);
    await gone(s);
    await db.sync_queue.clear();
  }
  for (const same of [false, true]) {
    const pid = `p742c${same}`;
    await copy(pid);
    const server = new Server();
    const { s: w } = await opened(pid, server);
    write(w, (p) => (p.schedule.days[0].notes = 'Moje'));
    await gone(w);
    server.edits((p) => (same ? (p.schedule.days[0].notes = 'Kolegovo') : (p.schedule.days[0].title = 'Kolegovo')));
    const { s } = await opened(pid, server);
    eq(`a collaborator meanwhile: the own edit first (${same})`, day(s).notes, 'Moje');
    await s.start();
    s.read(p0);
    if (!same) eq('… then both fields, nothing told', [day(s).notes, day(s).title, told(s)], ['Moje', 'Kolegovo', []]);
    else eq('… the same field: one shown, the other told once', [[day(s).notes, ...told(s).map((t) => t[1])].sort(), told(s).length], [['Kolegovo', 'Moje'], 1]);
    await until(async () => (await queued(pid)) === 0);
    s.read(p0);
    eq(`… still so once it is sent (${same})`, told(s).length, same ? 1 : 0);
    await s.stop();
  }
  // The copy is the other window's, this one's edit only in the queue (no room for both, #600).
  const pid = 'p742q';
  await copy(pid);
  const server = new Server();
  const { s: w } = await opened(pid, server);
  write(w, (p) => (p.schedule.days[0].notes = 'Toto okno'));
  await until(async () => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).count()) >= 1);
  await gone(w);
  const other = new SyncEngine();
  Y.applyUpdate(other.doc, seed);
  const q = other.read(p0);
  q.schedule.days[0].title = 'Druhé okno';
  other.pushData(q);
  await copy(pid, Y.encodeStateAsUpdate(other.doc), 'y');
  const { s } = await opened(pid, server);
  s.read(p0);
  eq('the copy another window\'s, the edit from the queue: both', [day(s).title, day(s).notes, told(s)], ['Druhé okno', 'Toto okno', []]);
  await gone(s);
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ whose edits, unreadable ones, a viewer
{
  const pid = 'p742u';
  await copy(pid);
  const server = new Server();
  const { s: w } = await opened(pid, server);
  write(w, (p) => (p.blocks[1].text = 'Petr jde domů.'));
  await until(() => w.stored);
  for (const bad of [new Uint8Array([255, 255, 255]), 'text']) await db.sync_queue.add({ kind: 'yjs', key: pid, payload: bad, timestamp: 1, attempts: 0, uid: 'u1' } as never);
  write(w, (p) => (p.blocks[1].text = 'Petr jde domů spát.'));
  await gone(w);
  const theirs = new SyncEngine();
  Y.applyUpdate(theirs.doc, seed);
  const tp = theirs.read(p0);
  tp.schedule.days[0].notes = 'Cizí účet';
  theirs.pushData(tp);
  await db.sync_queue.add({ kind: 'yjs', key: pid, payload: Y.encodeStateAsUpdate(theirs.doc), timestamp: 1, attempts: 0, uid: 'u2' });
  const { s, there } = await opened(pid, server);
  eq('unreadable items are skipped, another account\'s edits never shown', [there, text(s), day(s).notes], [true, 'Petr jde domů spát.', '']);
  await gone(s);
  // Only to be read: shown, nothing queued nor sent.
  const n = await queued(pid);
  const { s: v } = await opened(pid, server, 'viewer');
  eq('a viewer sees the own edits that wait', text(v), 'Petr jde domů spát.');
  await v.start();
  await wait(50);
  eq('… and sends nothing', [server.sends, await queued(pid), day(v).notes], [0, n, '']);
  await v.stop();
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ what only the server has
{
  const pid = 'p742d';
  await copy(pid);
  const server = new Server();
  const { s: w } = await opened(pid, server);
  // A collaborator's words come, the next ones follow them; the copy isn't written any more.
  Y.applyUpdate(w.engine.doc, server.edits((p) => (p.blocks[1].text = 'Petr jde. Jana')), REMOTE_ORIGIN);
  write(w, (p) => (p.blocks[1].text = 'Petr jde. Jana spí.'));
  await gone(w);
  const { s } = await opened(pid, server);
  eq('an edit that follows up on what only the server has: known, the rest is shown', [s.incomplete, text(s)], [true, 'Petr jde.']);
  await s.start();
  eq('… there once the server answers', [s.incomplete, text(s)], [false, 'Petr jde. Jana spí.']);
  await until(async () => (await queued(pid)) === 0);
  await s.stop();
  // … a deletion alone too.
  {
    const id = 'p742e';
    await copy(id);
    const at = new Server();
    const { s: x } = await opened(id, at);
    Y.applyUpdate(x.engine.doc, at.edits((p) => (p.blocks[1].text = 'Petr jde. Jana')), REMOTE_ORIGIN);
    write(x, (p) => (p.blocks[1].text = 'Petr jde.'));
    await gone(x);
    const { s: y } = await opened(id, at);
    eq('a deletion of what only the server has: known', [y.incomplete, text(y)], [true, 'Petr jde.']);
    await y.start();
    eq('… done once the server answers', [y.incomplete, text(y)], [false, 'Petr jde.']);
    await until(async () => (await queued(id)) === 0);
    await y.stop();
  }
  // No copy in the device: not taken for one, its edits come with the server's content.
  const { s: w2 } = await opened(pid, server);
  write(w2, (p) => (p.blocks[1].text = 'Petr jde. Jana spí doma.'));
  await gone(w2);
  await db.docs.delete(`y:u1:${pid}`);
  const { s: s2, there } = await opened(pid, server);
  eq('no copy: not opened from the queue alone', there, false);
  await s2.start();
  eq('… the server\'s content with the edits that wait', text(s2), 'Petr jde. Jana spí doma.');
  await until(async () => (await queued(pid)) === 0);
  await s2.stop();
}

// ------------------------------------------------------------------ a version kept when the sharing looked ended (#60)
{
  const pid = 'p742g';
  const kept = new SyncEngine();
  Y.applyUpdate(kept.doc, seed);
  await putDoc({ key: `gone:u1:${pid}`, state: Y.encodeStateAsUpdate(kept.doc), info: { title: 'Uchovaný', at: 1 }, updatedAt: 5 } as never);
  const p = kept.read(p0);
  const ups: Uint8Array[] = [];
  kept.doc.on('update', (u: Uint8Array) => ups.push(u));
  p.blocks[1].text = 'Petr jde pryč.';
  kept.pushBlocks(p.blocks);
  for (const payload of ups) await db.sync_queue.add({ kind: 'yjs', key: pid, payload, timestamp: 1, attempts: 0, uid: 'u1' });
  const { s, there } = await opened(pid, new Server());
  eq('a kept version taken back, with the edits that wait', [there, text(s)], [true, 'Petr jde pryč.']);
  await gone(s);
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ how far some content goes
{
  const pid = 'p742f';
  await copy(pid);
  const server = new Server();
  const { s: w } = await opened(pid, server);
  eq('nothing read yet: not known how far it goes', w.held(), null);
  w.read(p0);
  const h0 = w.held();
  const at = (t: string) => (write(w, (p) => (p.blocks[1].text = t)), w.held());
  const [h1, h2] = [at('Petr jde po ulici.'), at('Petr jde po ulici sám.')];
  await gone(w);
  await db.sync_queue.where('key').equals(pid).last((x) => db.sync_queue.delete(x!.seq!)); // the last edit never got into the queue
  const { s } = await opened(pid, server);
  const all = (asked: boolean) => [h0, h1, h2, null, `jiny|${h1!.split('|')[1]}`, `${pid}|***`].map((h) => s.relation(h, asked));
  eq('content against the shared copy: older, the same, with the last words only it has; another project\'s, unreadable: not known', all(false), ['older', 'older', 'newer', null, null, null]);
  eq('… what the device has of it with its queue', [await deviceHas('u1', pid, h1), await deviceHas('u1', pid, h2), await deviceHas('u2', pid, h1), await deviceHas('u1', pid, null)], [true, false, false, false]);
  // The server is known to have them: only it can fill them in.
  const [client, clock] = [...readHeld(h2, pid)!].find(([c, n]) => n !== readHeld(h1, pid)!.get(c))!;
  await gone(s);
  await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: clock } } as never);
  const { s: s2 } = await opened(pid, server);
  eq('… the words were sent: the server is asked first', [s2.relation(h2, false), s2.relation(h2, true)], ['server', 'newer']);
  await gone(s2);
  await db.docs.delete(`ysent:u1:${pid}`);
  // Somebody else's words this device doesn't have; edits of both sides.
  const { s: s3 } = await opened(pid, server);
  const theirs = new Map(readHeld(h1, pid)!).set(4242, 7);
  eq('… a collaborator\'s: the server is asked', s3.relation(toHeld(pid, theirs), false), 'server');
  write(s3, (p) => (p.schedule.days[0].notes = 'dál'));
  eq('… each has something the other one doesn\'t', [s3.relation(h2, false), s3.relation(toHeld(pid, theirs), true)], ['apart', 'apart']);
  await gone(s3);
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ writes of the queue
{
  const pid = 'p742s';
  await copy(pid);
  const server = new Server();
  const { s } = await opened(pid, server);
  s.read(p0);
  const all = syncQueue.enqueueAll;
  const writes: number[] = [];
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...a: Parameters<typeof all>) {
    writes.push(a[2].length);
    return all.apply(this, a);
  } as typeof all;
  const type = (t: string) => write(s, (p) => (p.blocks[1].text += t));
  for (const t of 'abcdef') type(t);
  await until(() => s.stored);
  eq('what is typed while the queue is being written goes in the next write, all at once', [writes, await queued(pid)], [[1, 5], 6]);
  // The window closed with edits not in the queue: written in that very step; nothing after it may run.
  writes.length = 0;
  for (const t of 'ghi') type(t);
  s.storeNow();
  s.storeNow(); // (the next event of the closing)
  eq('… closed: not said to be stored before it is', s.stored, false);
  await until(() => s.stored);
  await wait(30);
  eq('… the tab stayed after all: nothing is there twice', [writes, await queued(pid)], [[1], 9]);
  // … the running write is cut off with the window.
  syncQueue.enqueueAll = () => new Promise(() => undefined);
  for (const t of 'jkl') type(t);
  s.storeNow();
  await until(async () => (await queued(pid)) === 12);
  (s as unknown as { unstored: unknown[]; closing: number }).unstored = [];
  (s as unknown as { closing: number }).closing = 0;
  const x = s as unknown as { stopped: boolean; persistTimer: number; hasState: boolean };
  clearTimeout(x.persistTimer);
  x.stopped = true;
  x.hasState = false;
  syncQueue.enqueueAll = all;
  const { s: z } = await opened(pid, server);
  eq('… cut off: everything is there the next time', [text(z), z.incomplete], ['Petr jde.abcdefghijkl', false]);
  // Not possible now (no room): they stay on their way as before.
  const now = syncQueue.enqueueNow;
  syncQueue.enqueueNow = () => Promise.resolve(null);
  z.read(p0);
  for (const t of 'mno') write(z, (p) => (p.blocks[1].text += t));
  z.storeNow();
  await until(() => z.stored);
  syncQueue.enqueueNow = now;
  eq('… no room in that step: written as before, in order', [await queued(pid), z.stored], [15, true]);
  // The write that was running fails after all, the one of the closing didn't: nothing is taken out.
  let failed!: (ok: boolean) => void;
  syncQueue.enqueueAll = () => new Promise((r) => (failed = r));
  for (const t of 'pq') write(z, (p) => (p.blocks[1].text += t));
  z.storeNow();
  await until(async () => (await queued(pid)) === 17);
  syncQueue.enqueueAll = all;
  failed(false);
  eq('… the write before it failed: they are there once, all stored', [await until(() => z.stored), await queued(pid)], [true, 17]);
  await gone(z);
  const { s: q } = await opened(pid, server);
  eq('… all of it', text(q), 'Petr jde.abcdefghijklmnopq');
  await q.start();
  await until(async () => (await queued(pid)) === 0);
  const sent = (await getDoc(`ysent:u1:${pid}`))?.info as Record<string, number>;
  eq('sent: how far the server has it is noted', [Object.keys(sent).length >= 2, q.relation(toHeld(pid, new Map(Object.entries(sent).map(([c, n]) => [Number(c), n]))), false)], [true, 'older']);
  await q.stop();
}

// ------------------------------------------------------------------ writing without a pause
{
  const pid = 'p742m';
  await copy(pid);
  const { s } = await opened(pid, new Server());
  const from = Date.now();
  let at = 0;
  for (let i = 0; !at && Date.now() - from < PERSIST_MAX_MS + 2_000; i++) {
    write(s, (p) => (p.blocks[1].text += `${i % 10}`));
    await wait(100);
    if ((await getDoc(`y:u1:${pid}`))!.version !== 'x') at = Date.now() - from;
  }
  const version = (await getDoc(`y:u1:${pid}`))!.version;
  for (let i = 0; i < 6; i++) {
    write(s, (p) => (p.blocks[1].text += '.'));
    await wait(100);
  }
  eq('… the next one not at once', (await getDoc(`y:u1:${pid}`))!.version, version);
  eq('written on and on: the copy is written all the same, not with every key', [at > PERSIST_MAX_MS - 500, at > 0 && at < PERSIST_MAX_MS + 1_500], [true, true]);
  await s.stop();
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ a long script, thousands of edits waiting
{
  const pid = 'p742v';
  const long = newProject(Array.from({ length: 3_000 }, (_, i) => ({ id: `b${i}`, type: 'action', text: `Odstavec číslo ${i} s delším textem.` })) as Block[]);
  const e = new SyncEngine();
  e.seed(long);
  await copy(pid, Y.encodeStateAsUpdate(e.doc));
  const out: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array) => out.push(u));
  for (let i = 0; i < 2_000; i++) (e.doc.getArray<Y.Map<unknown>>('blocks').get(7).get('text') as Y.Text).insert(0, `${i % 10}`);
  await syncQueue.enqueueAll('yjs', pid, out, 'u1');
  const from = cpuMs();
  const { s } = await opened(pid, new Server());
  const took = cpuMs() - from;
  eq('a long script with 2,000 edits waiting: whole, opened quickly', [s.read(long).blocks[7].text.length, took < 4_000 || Math.round(took)], [2_000 + long.blocks[7].text.length, true]);
  await s.stop();
  await db.sync_queue.clear();
}

// ------------------------------------------------------------------ one window's edits as one update
{
  const by = (id: number) => {
    const d = new Y.Doc();
    d.clientID = id;
    const out: Uint8Array[] = [];
    d.on('update', (u: Uint8Array) => out.push(u));
    return { d, out };
  };
  const [a, b] = [by(1), by(2)];
  a.d.getText('t').insert(0, 'abc');
  a.d.getText('t').delete(0, 1);
  a.d.getText('t').insert(0, 'x');
  b.d.getText('t').insert(0, 'y');
  const [ins, del, more] = a.out;
  eq('runs: one window together (a deletion with it), another one apart', [windowRuns([ins, del, more]).length, windowRuns([ins, del, b.out[0], more]).map((r) => r.length), windowRuns([]).length], [1, [2, 1, 1], 0]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
