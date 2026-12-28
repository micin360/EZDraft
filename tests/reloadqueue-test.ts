// #742: a shared project opened again right after writing – the local copy (`y:<uid>:<pid>`) is written a moment after
// the edits, the queue of the device has them all. What waits there is shown at once, compared with what others wrote
// meanwhile, never of another account, never sent twice; an unreadable item stops nothing.
import './offline-setup';
import * as Y from 'yjs';
import { CollabSession, PERSIST_MAX_MS, windowRuns } from '../src/cloud/session';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { deviceHas, reachOf, readHeld, toHeld } from '../src/cloud/heldstate';
import { dropTails, forgetTails, putTail, readTails, TAIL_MAX, tailKey } from '../src/cloud/tails';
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
const { setTimeout: later } = globalThis;
const wait = (ms: number) => new Promise((r) => later(r, ms));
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
  edits(change: (p: Project) => void, client = 0) {
    const e = new SyncEngine();
    if (client) e.doc.clientID = client;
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
/** What closed windows left in localStorage. */
const kept = (pid: string) => Object.fromEntries(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(`aidraft.ytail:u1:${pid}:`)).map((k) => [k, localStorage.getItem(k)]));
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
  // Written just before the connection, the queue slow: in it once, not found missing.
  const all = syncQueue.enqueueAll;
  syncQueue.enqueueAll = async function (this: typeof syncQueue, ...a: Parameters<typeof all>) {
    await wait(60);
    return all.apply(this, a);
  } as typeof all;
  const { s: slow } = await opened(pid, server);
  write(slow, (p) => (p.schedule.days[0].title = 'Den první'));
  again = 0;
  syncQueue.enqueue = function (this: typeof syncQueue, ...a: Parameters<typeof enqueue>) {
    again++;
    return enqueue.apply(this, a);
  } as typeof enqueue;
  await slow.start();
  syncQueue.enqueue = enqueue;
  syncQueue.enqueueAll = all;
  eq('… an edit on its way into the queue isn\'t queued twice either', again, 0);
  await until(async () => (await queued(pid)) === 0);
  // Two writes of the copy at once: one after the other, nothing taken for another window's.
  await Promise.all([slow.persistNow(), slow.persistNow()]);
  const row = (await getDoc(`y:u1:${pid}`))!;
  eq('two writes of the copy at once: one after another', [row.info, (slow as unknown as { rowTag: string | null }).rowTag === row.version], [undefined, true]);
  await slow.stop();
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
  for (const client of [3, 4294967290]) {
    const pid = `p742z${client}`;
    await copy(pid);
    const server = new Server();
    const { s: a } = await opened(pid, server);
    a.read(p0);
    const { s: b } = await opened(pid, server);
    write(b, (p) => (p.schedule.days[0].notes = 'Zavřené okno'));
    await gone(b);
    server.edits((p) => (p.schedule.days[0].notes = 'Kolegovo'), client);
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
  const last = (await db.sync_queue.where('key').equals(pid).last())!; // the last edit never got into the queue
  await db.sync_queue.delete(last.seq!);
  await db.sync_queue.add({ kind: 'yjs', key: pid, payload: last.payload, timestamp: 1, attempts: 0, uid: 'u2' }); // (another account's isn't it)
  const { s } = await opened(pid, server);
  const all = (asked: boolean) => [h0, h1, h2, null, `p742g|${h1!.split('|').slice(1).join('|')}`, `${pid}|***`].map((h) => s.relation(h, asked));
  eq('content against the shared copy: older, the very same, with the last words only it has; another project\'s, unreadable: not known', all(false), ['older', 'level', 'newer', null, null, null]);
  eq('… what the device has of it with its queue', [await deviceHas('u1', pid, h1), await deviceHas('u1', pid, h2), await deviceHas('u2', pid, h1), await deviceHas('u1', pid, null)], [true, false, false, false]);
  // The server is known to have them: only it can fill them in.
  const [client, clock] = [...readHeld(h2, pid)!.sv].find(([c, n]) => n !== readHeld(h1, pid)!.sv.get(c))!;
  await gone(s);
  await putDoc({ key: `ysent:u1:${pid}`, info: { [client]: clock } } as never);
  const { s: s2 } = await opened(pid, server);
  eq('… the words were sent: the server is asked first', [s2.relation(h2, false), s2.relation(h2, true)], ['server', 'newer']);
  await gone(s2);
  // A deletion was sent since the copy was written: not made again before the server answers.
  await putDoc({ key: `ysent:u1:${pid}`, info: { d: Date.now() + 1_000 } } as never);
  const { s: s4 } = await opened(pid, server);
  const more4 = { ...reachOf(s4.engine.doc), del: 99 };
  eq('… a deletion was sent: the server is asked first', [s4.relation(toHeld(pid, more4), false), s4.relation(toHeld(pid, more4), true)], ['server', 'newer']);
  await gone(s4);
  await db.docs.delete(`ysent:u1:${pid}`);
  // Somebody else's words this device doesn't have; edits of both sides.
  const { s: s3 } = await opened(pid, server);
  const r1 = readHeld(h1, pid)!;
  const theirs = { ...r1, sv: new Map(r1.sv).set(4242, 7) };
  eq('… a collaborator\'s: the server is asked', s3.relation(toHeld(pid, theirs), false), 'server');
  const h3 = toHeld(pid, reachOf(s3.engine.doc));
  // A collaborator deletes something: not in what is shown before it is read.
  s3.read(p0);
  const seen = readHeld(s3.held(), pid)!.del;
  Y.applyUpdate(s3.engine.doc, new Server(Y.encodeStateAsUpdate(s3.engine.doc)).edits((p) => (p.blocks[1].text = 'Petr.')), REMOTE_ORIGIN);
  const unseen = readHeld(s3.held(), pid)!.del;
  s3.read(p0);
  eq('… what a collaborator deleted counts once it is shown', [unseen - seen, readHeld(s3.held(), pid)!.del > seen], [0, true]);
  const less = toHeld(pid, { ...reachOf(s3.engine.doc), del: reachOf(s3.engine.doc).del + 3 });
  eq('… only a deletion it lacks; deleted here meanwhile', [s3.relation(less, true), s3.relation(toHeld(pid, { ...reachOf(s3.engine.doc), del: 0 }), false), s3.relation(h3, false), s3.relation(toHeld(pid, reachOf(s3.engine.doc)), false)], ['newer', 'older', 'older', 'level']);
  eq('… the device doesn\'t have that deletion', [await deviceHas('u1', pid, h1), await deviceHas('u1', pid, less)], [true, false]);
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
  const counts = syncQueue as unknown as { status: { pending: number }; refreshCount(): Promise<void> };
  const waiting = () => counts.status.pending;
  await counts.refreshCount();
  const before = waiting();
  const type = (t: string) => write(s, (p) => (p.blocks[1].text += t));
  for (const t of 'abcdef') type(t);
  await until(() => s.stored);
  eq('what is typed while the queue is being written goes in the next write, all at once', [writes, await queued(pid), waiting() - before], [[1, 5], 6, 6]);
  // The window closed with edits not in the queue: what they are is written in that very step, nothing after it may run.
  const cutOff = (x: CollabSession) => {
    const c = x as unknown as { stopped: boolean; persistTimer: number; hasState: boolean };
    clearTimeout(c.persistTimer);
    c.stopped = true;
    c.hasState = false;
  };
  syncQueue.enqueueAll = () => new Promise(() => undefined);
  for (const t of 'ghi') type(t);
  const none = Object.keys(kept(pid)).length;
  s.storeNow();
  const [there, at] = [Object.keys(kept(pid)).length, JSON.stringify(kept(pid))];
  s.storeNow(); // (the next event of the closing)
  eq('… closed: not said to be stored, written beside the copy at once', [s.stored, none, there, JSON.stringify(kept(pid)) === at], [false, 0, 1, true]);
  cutOff(s);
  const { s: z } = await opened(pid, server);
  eq('… cut off: everything is there the next time', [text(z), z.incomplete, await queued(pid)], ['Petr jde.abcdefghi', false, 6]);
  // No room in localStorage: in the database at least.
  z.read(p0);
  await z.persistNow();
  const set = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('plno');
  };
  for (const t of 'jkl') write(z, (p) => (p.blocks[1].text += t));
  z.storeNow();
  cutOff(z);
  localStorage.setItem = set;
  await until(async () => (await db.docs.where('key').startsWith(`ytail:u1:${pid}:`).count()) === 1);
  syncQueue.enqueueAll = all;
  const { s: q } = await opened(pid, server);
  eq('… no room there: from the database', [Object.keys(kept(pid)).length, text(q)], [0, 'Petr jde.abcdefghijkl']);
  // The queue has no room: said, and what comes later is written.
  q.read(p0);
  let failed!: (ok: boolean) => void;
  syncQueue.enqueueAll = () => new Promise((r) => (failed = r));
  write(q, (p) => (p.blocks[1].text += 'm'));
  write(q, (p) => (p.blocks[1].text += 'n'));
  syncQueue.enqueueAll = all;
  failed(false);
  eq('… the queue refused one: not stored, the next one is there', [await until(async () => (await queued(pid)) === 7), q.stored], [true, false]);
  await q.start();
  await until(async () => (await queued(pid)) === 0);
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(server.doc));
  eq('… connected: the server gets all of it, once', e.read(p0).blocks[1].text, 'Petr jde.abcdefghijklmn');
  const sent = (await getDoc(`ysent:u1:${pid}`))?.info as Record<string, number>;
  eq('sent: how far the server has it is noted', [Object.keys(sent).length >= 2, q.relation(toHeld(pid, { sv: new Map(Object.entries(sent).map(([c, n]) => [Number(c), n])), del: 0 }), false)], [true, 'older']);
  await q.stop();
}

// ------------------------------------------------------------------ closed, the copy behind: what it lacks beside it
{
  const tailsOf = (pid: string) => readTails('u1', pid);
  type In = { stopped: boolean; persistTimer: number; lookTimer: number; hasState: boolean };
  /** Written into the shared document, the copy not yet: its timer is off. */
  const only = (s: CollabSession, change: (p: Project) => void) => {
    write(s, change);
    clearTimeout((s as unknown as In).persistTimer);
  };
  const cut = (s: CollabSession) => {
    const x = s as unknown as In;
    clearTimeout(x.persistTimer);
    clearTimeout(x.lookTimer);
    x.stopped = true;
    x.hasState = false;
  };
  {
    const pid = 'p742t';
    await copy(pid);
    const server = new Server();
    const { s } = await opened(pid, server);
    s.read(p0);
    await s.start();
    await s.persistNow();
    eq('the copy up to date: nothing beside it', (s.storeNow(), (await tailsOf(pid)).length), 0);
    only(s, (p) => (p.blocks[1].text = 'Petr jde domů.'));
    // Sent, gone from the queue; a collaborator's words came.
    await until(async () => s.stored && (await queued(pid)) === 0);
    Y.applyUpdate(s.engine.doc, server.edits((p) => (p.schedule.days[0].notes = 'Kolegovo')), REMOTE_ORIGIN);
    only(s, (p) => (p.blocks[1].text += ' Prší.'));
    clearTimeout((s as unknown as In).persistTimer);
    s.storeNow();
    s.storeNow();
    await until(() => s.stored);
    cut(s);
    const lacks = (await tailsOf(pid)).length;
    // Only what is in the device: the queue is empty.
    await db.sync_queue.clear();
    const { s: a } = await opened(pid, server);
    eq('sent and gone from the queue, the copy behind: whole when opened again, nothing told', [lacks, text(a), day(a).notes, a.incomplete, told(a)], [1, 'Petr jde domů. Prší.', 'Kolegovo', false, []]);
    eq('… the copy has it then, nothing stays beside it', [await until(async () => !(await tailsOf(pid)).length), (await getDoc(`y:u1:${pid}`))!.version !== 'x'], [true, true]);
    // The tab stays after all: written into the copy.
    a.read(p0);
    only(a, (p) => (p.blocks[1].text += ' Dál.'));
    a.storeNow();
    await until(async () => (await tailsOf(pid)).length === 1);
    await a.persistNow();
    eq('… the tab stayed: in the copy, nothing beside it', (await tailsOf(pid)).length, 0);
    // Sharing ended: kept with the rest, then forgotten.
    only(a, (p) => (p.blocks[1].text += ' Konec.'));
    a.storeNow();
    await until(async () => (await tailsOf(pid)).length === 1);
    await until(() => a.stored);
    cut(a);
    await db.sync_queue.clear();
    const kept = new SyncEngine();
    Y.applyUpdate(kept.doc, (await CollabSession.rescue(pid, 'u1', 'x'))!);
    await CollabSession.forget(pid, 'u1');
    eq('… the sharing ended: kept with the rest, then removed', [kept.read(p0).blocks[1].text, (await tailsOf(pid)).length], ['Petr jde domů. Prší. Dál. Konec.', 0]);
    await db.docs.delete(`gone:u1:${pid}`);
  }
  {
    // Another window wrote the copy meanwhile, the same field in both: one is shown, the other told.
    for (const client of [3, 4294967290]) {
    const pid = `p742u${client}`;
    await copy(pid);
    const { s } = await opened(pid, new Server());
    only(s, (p) => (p.schedule.days[0].notes = 'Toto okno'));
    await until(async () => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).count()) >= 1);
    s.storeNow();
    await until(async () => (await tailsOf(pid)).length === 1);
    await until(() => s.stored);
    cut(s);
    const other = new SyncEngine();
    other.doc.clientID = client;
    Y.applyUpdate(other.doc, seed);
    const p = other.read(p0);
    p.schedule.days[0].notes = 'Druhé okno';
    other.pushData(p);
    await putDoc({ key: `anc:u1:${pid}:c${client}`, info: { id: `c${client}`, t: Date.now() }, updatedAt: Date.now() } as never);
    await copy(pid, Y.encodeStateAsUpdate(other.doc), 'z');
    const { s: a } = await opened(pid, new Server());
    a.read(p0);
    eq('another window wrote the copy meanwhile, the same field: one shown, the other told once', [[day(a).notes, ...told(a).map((t) => t[1])].sort(), told(a).length], [['Druhé okno', 'Toto okno'], 1]);
    await gone(a);
    await db.sync_queue.clear();
    }
  }
  for (const client of [3, 4294967290]) {
    // Two windows closed at once, the copy written by neither: the same field in both is still found.
    const pid = `p742d${client}`;
    await copy(pid);
    const left: CollabSession[] = [];
    for (const [id, notes] of [[50_000, 'První okno'], [client, 'Druhé okno']] as const) {
      const { s } = await opened(pid, new Server());
      s.engine.doc.clientID = id;
      s.read(p0);
      left.push(s);
      only(s, (p) => (p.schedule.days[0].notes = notes));
    }
    await until(async () => (await db.docs.where('key').startsWith(`anc:u1:${pid}:c`).count()) >= 2);
    for (const s of left) s.storeNow();
    await until(async () => (await tailsOf(pid)).length === 2);
    await until(() => left.every((s) => s.stored));
    left.forEach(cut);
    const { s: a } = await opened(pid, new Server());
    a.read(p0);
    eq('two windows closed at once, the same field: one shown, the other told once', [[day(a).notes, ...told(a).map((t) => t[1])].sort(), told(a).length], [['Druhé okno', 'První okno'], 1]);
    await gone(a);
    await db.sync_queue.clear();
  }
  {
    // The very first edit of a window, nothing else of it got anywhere; a collaborator wrote the same field meanwhile.
    const pid = 'p742x';
    await copy(pid);
    await db.docs.put({ key: `anc:u1:${pid}:c77`, info: { id: 'c77', t: Date.now() }, updatedAt: Date.now() }); // (edited here before)
    const server = new Server();
    const { s } = await opened(pid, server);
    only(s, (p) => (p.schedule.days[0].notes = 'Zavřené okno'));
    s.storeNow();
    await until(() => s.stored);
    await wait(20);
    cut(s);
    await db.sync_queue.clear();
    await db.docs.delete(`anc:u1:${pid}:c${s.engine.doc.clientID}`);
    server.edits((p) => (p.schedule.days[0].notes = 'Kolegovo'));
    const { s: a } = await opened(pid, server);
    a.read(p0);
    eq('the edits left at closing are this device\'s', (a as unknown as { ancestors: { isMine(k: string): boolean } }).ancestors.isMine(`${s.engine.doc.clientID}:0`), true);
    await a.start();
    a.read(p0);
    eq('… a collaborator wrote the same: one shown, the other told once', [[day(a).notes, ...told(a).map((t) => t[1])].sort(), told(a).length], [['Kolegovo', 'Zavřené okno'], 1]);
    await until(async () => (await queued(pid)) === 0);
    // Another window took what was there; the first one, still running, has written more since.
    const [one] = [{ key: tailKey('u1', pid, 'w'), state: seed, bases: [], at: 100 }];
    putTail(one);
    putTail({ ...one, at: 200 });
    await dropTails([one]);
    const newer = (await readTails('u1', pid)).map((t) => t.at);
    // One too big for localStorage goes to the database, the older one stays until then.
    putTail({ ...one, state: new Uint8Array(TAIL_MAX), at: 300 });
    const older = JSON.parse(Object.values(kept(pid)).find((v) => v && JSON.parse(v).at < 300)!).at;
    await until(async () => !!(await getDoc(one.key)));
    const both = (await readTails('u1', pid)).map((t) => t.at);
    await dropTails([{ key: one.key, at: 299 }]);
    const left = (await readTails('u1', pid)).map((t) => t.at);
    await forgetTails('u1', pid);
    eq('… only what was read is removed; the newest is read, an older one stays until it is there', [newer, older, both, left, (await readTails('u1', pid)).length], [[200], 200, [300], [300], 0]);
    // The other window writes a newer one right between the read of the older one and its removal (#807).
    for (const legacy of [false, true]) {
      if (legacy) localStorage.setItem(`aidraft.${one.key}`, JSON.stringify({ state: btoa('x'), bases: [], at: 100 }));
      else putTail(one);
      const get = localStorage.getItem;
      let once = 0;
      localStorage.getItem = (k: string) => {
        const v = get.call(localStorage, k);
        if (k.includes(one.key) && !once++) putTail({ ...one, at: 200 });
        return v;
      };
      await dropTails([one]);
      localStorage.getItem = get;
      eq(`#807: a newer one written while the older${legacy ? ' (an earlier version\'s)' : ''} is being removed stays`, [once > 0, (await readTails('u1', pid)).map((t) => t.at), Object.keys(kept(pid)).length], [true, [200], 1]);
      await forgetTails('u1', pid);
    }
    {
      // No room for two: the newer one takes the place of the older one.
      putTail(one);
      const set = localStorage.setItem;
      localStorage.setItem = (k: string, v: string) => {
        if (get0(k) === null) throw new Error('plno');
        set.call(localStorage, k, v);
      };
      const get0 = (k: string) => localStorage.getItem(k);
      const put = putTail({ ...one, at: 200 });
      localStorage.setItem = set;
      eq('… no room for both: the newer one instead of the older one', [put, (await readTails('u1', pid)).map((t) => t.at), Object.keys(kept(pid)).length], ['there', [200], 1]);
      await dropTails([{ key: one.key, at: 100 }]);
      eq('… and only it is removed by its time', (await readTails('u1', pid)).map((t) => t.at), [200]);
      await forgetTails('u1', pid);
      eq('… nothing left', Object.keys(kept(pid)).length, 0);
    }
    // The copy could not be written, nothing typed since: still left at closing.
    await a.persistNow();
    only(a, (p) => (p.blocks[1].text = 'Neuloženo.'));
    await until(() => a.stored);
    const refuse = () => {
      throw new Error('plno');
    };
    db.docs.hook('updating', refuse);
    const wrote = await a.persistNow();
    db.docs.hook('updating').unsubscribe(refuse);
    a.storeNow();
    eq('… the copy could not be written: left at closing', [wrote, (await readTails('u1', pid)).length], [false, 1]);
    await a.stop();
  }
  {
    // No copy yet (a project just joined): from what was left at closing alone; never another account's.
    const pid = 'p742w';
    const { s } = await opened(pid, new Server());
    await s.start();
    s.read(p0);
    await s.persistNow();
    await db.docs.delete(`y:u1:${pid}`);
    (s as unknown as { savedSv: undefined }).savedSv = undefined;
    only(s, (p) => (p.blocks[1].text = 'Bez kopie.'));
    s.storeNow();
    await until(async () => (await tailsOf(pid)).length === 1);
    await until(() => s.stored);
    cut(s);
    await db.sync_queue.clear();
    putTail({ key: tailKey('u2', pid, 'x'), state: Y.encodeStateAsUpdate(first.doc), bases: [], at: 1 });
    await db.docs.where('key').startsWith(`y:u1:${pid}`).delete();
    const { s: a, there } = await opened(pid, new Server());
    eq('no copy yet: opened from what was left at closing', [there, text(a)], [true, 'Bez kopie.']);
    await a.persistNow();
    eq('… another account\'s stays', (await readTails('u2', pid)).length, 1);
    await forgetTails('u2', pid);
    await a.stop();
  }
}

// ------------------------------------------------------------------ writing without a pause
{
  for (const [cost, only] of [[0, 0], [50, 0], [50, 1]]) {
  const pid = `p742m${cost}${only}`;
  await copy(pid);
  const { s } = await opened(pid, new Server());
  Object.assign(s, { persistCost: cost, unqueued: only }); // (`unqueued`: an edit that is only here)
  const now = Date.now; // (a clock of its own: 100 ms with every key, however busy the computer is)
  let clock = now();
  Date.now = () => clock;
  const real = window.setTimeout;
  const timers = new Map<number, { fn: () => void; at: number }>();
  let tid = 1_000_000;
  window.setTimeout = ((fn: () => void, ms = 0) => (timers.set(++tid, { fn, at: clock + ms }), tid)) as never;
  const clear = globalThis.clearTimeout;
  globalThis.clearTimeout = ((t: never) => (timers.delete(t) ? undefined : clear(t))) as never;
  const tick = async (ms: number) => {
    clock += ms;
    for (const [id, t] of [...timers]) if (t.at <= clock) (timers.delete(id), t.fn());
    await wait(5);
    await until(() => !(s as unknown as { persisting: unknown }).persisting);
  };
  const from = Date.now();
  let at = 0;
  for (let i = 0; !at && Date.now() - from < PERSIST_MAX_MS + 4_000; i++) {
    write(s, (p) => (p.blocks[1].text += `${i % 10}`));
    await tick(100);
    if ((await getDoc(`y:u1:${pid}`))!.version !== 'x') at = Date.now() - from;
  }
  const version = (await getDoc(`y:u1:${pid}`))!.version;
  for (let i = 0; i < 6; i++) {
    write(s, (p) => (p.blocks[1].text += '.'));
    await tick(100);
  }
  Date.now = now;
  window.setTimeout = real;
  globalThis.clearTimeout = clear;
  eq('… the next one not at once', (await getDoc(`y:u1:${pid}`))!.version, version);
  eq(`written on and on: the copy is written all the same, not with every key${cost ? ', a big one less often' : ''}${only ? ', unless it is the only place' : ''}`, at, cost && !only ? cost * 100 : PERSIST_MAX_MS);
  await s.stop();
  await db.sync_queue.clear();
  }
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
