// #788: what a closed window left beside the copy (`tails.ts`, D-264) is taken over by another window of the account that
// has the project open: shown, queued, sent once – connected or not. A window only hidden goes on and loses nothing; another
// account, another project or a window only to be read takes nothing over; what can't be shown whole yet stays.
import './offline-setup';
import * as Y from 'yjs';
import { FakeLockHub } from './fakes/locks';
import type { CollabSession as Session } from '../src/cloud/session';
import type { Role } from '../src/cloud/firestore';
import type { Transport, TransportHandlers } from '../src/cloud/transport';
import type { Block, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const { setTimeout: later } = globalThis;
const wait = (ms: number) => new Promise((r) => later(r, ms));
async function until(cond: () => boolean | Promise<boolean>, ms = 6_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return true;
    await wait(10);
  }
  return false;
}
/** The window's own events, sent by hand: a browser tells of localStorage only in the other windows. */
const heard: [string, (e: unknown) => void][] = [];
(globalThis as unknown as { addEventListener: unknown }).addEventListener = (type: string, fn: (e: unknown) => void) => void heard.push([type, fn]);
const fire = (type: string, e: unknown = {}) => heard.filter(([t]) => t === type).forEach(([, fn]) => fn(e));
const hub = new FakeLockHub();
Object.defineProperty(globalThis.navigator, 'locks', { value: hub.client('okno'), configurable: true });
(globalThis as unknown as { isSecureContext: boolean }).isSecureContext = true;

const { CollabSession } = await import('../src/cloud/session');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { putTail, readTails, tailKey } = await import('../src/cloud/tails');
const { syncQueue } = await import('../src/local/syncqueue');
const { connectivity } = await import('../src/local/connectivity');
const { db, getDoc, putDoc, setCurrentAccount } = await import('../src/local/db');
const { newProject } = await import('../src/types');

setCurrentAccount('u1');
const me = { uid: 'u1', name: 'Eva', photo: null, color: '#000' };
const p0 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Petr jde.' }] as Block[]);
p0.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '', notes: '', items: [] });
const first = new SyncEngine();
first.seed(p0);
const seed = Y.encodeStateAsUpdate(first.doc);

class Server {
  doc = new Y.Doc();
  sent: Uint8Array[] = [];
  constructor() {
    Y.applyUpdate(this.doc, seed);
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
        for (const i of items) (this.sent.push(i.update), Y.applyUpdate(this.doc, i.update));
        await sent?.(items.map((i) => i.id));
      },
    } as unknown as Transport;
  }
  /** What a collaborator sees. */
  get shows(): Project {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(this.doc));
    return e.read(p0);
  }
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
const queued = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).length;
const copy = (pid: string) => putDoc({ key: `y:u1:${pid}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
const said = new Map<Session, number>();
async function opened(pid: string, server: Server, role: Role = 'editor') {
  const s: Session = new CollabSession(server.transport(), role, me, { remote() {}, peers() {}, status() {}, waits: () => void said.set(s, (said.get(s) ?? 0) + 1) } as never, pid);
  await s.loadPersisted();
  s.markReady();
  s.read(p0);
  return s;
}
function write(s: Session, change: (p: Project) => void) {
  const p = s.read(p0);
  change(p);
  s.pushBlocks(p.blocks);
  s.pushData(p);
}
const more = (t: string) => (p: Project) => void (p.blocks[1].text += t);
const text = (s: Session) => s.peek(p0).blocks.find((b) => b.id === 'a1')?.text;
const notes = (s: Session) => s.peek(p0).schedule.days[0].notes;
const told = (s: Session) => (s.peek(p0).mergeConflicts ?? []).map((c) => c.other);
/** What waits taken over by nobody, as the status counts it. */
const waits = (s: Session) => (s as unknown as { tailsWaiting?(): Promise<number> }).tailsWaiting?.() ?? Promise.resolve(-1);
/** The window is gone in this very step. */
function cut(s: Session) {
  const x = s as unknown as { stopped: boolean; persistTimer: number; lookTimer: number; hasState: boolean };
  clearTimeout(x.persistTimer);
  clearTimeout(x.lookTimer);
  x.stopped = true;
  x.hasState = false;
}
const real = syncQueue.enqueueAll;
/** Edits that don't get into the queue before the window is gone. */
const busy = (f: () => void) => {
  syncQueue.enqueueAll = () => new Promise(() => undefined);
  f();
  syncQueue.enqueueAll = real;
};
const left = (pid: string, uid = 'u1') => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k.startsWith(`aidraft.ytail:${uid}:${pid}:`));
const news = (pid: string) => left(pid).forEach((key) => fire('storage', { key }));
const bus = new BroadcastChannel('aidraft-tails');
const own = (s: Session) => (s as unknown as { tagBase: string }).tagBase;
connectivity.report(true);

// ------------------------------------------------------------------ closed, the other one open
for (const role of ['editor', 'owner'] as const) for (const online of [true, false]) {
  const name = `${role}, ${online ? 'connected' : 'offline'}`;
  const pid = `p788${role}${online}`;
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server, role);
  const b = await opened(pid, server, role);
  if (online) await b.start();
  write(a, more(' Rychle'));
  await until(() => a.stored);
  busy(() => {
    write(a, more(' píše'));
    write(a, more(' a zavře.'));
    a.storeNow();
    cut(a);
  });
  eq(`${name}: left beside the copy, and counted as waiting`, [left(pid).length, await waits(b)], [1, 1]);
  news(pid);
  eq(`${name}: the other window shows it`, [await until(() => text(b) === 'Petr jde. Rychle píše a zavře.'), text(b), told(b)], [true, 'Petr jde. Rychle píše a zavře.', []]);
  eq(`${name}: taken over, nothing waits beside the copy, the status is told`, [await until(async () => !left(pid).length && (await waits(b)) === 0), (said.get(b) ?? 0) >= 2], [true, true]);
  if (!online) {
    eq(`${name}: it waits in the queue`, [(await queued(pid)) > 1, server.sent.length], [true, 0]);
    await b.start();
  }
  eq(`${name}: sent, the collaborator has it once`, [await until(async () => (await queued(pid)) === 0), server.shows.blocks.map((x) => x.text), server.shows.mergeConflicts?.length ?? 0], [true, ['INT. BYT - DEN', 'Petr jde. Rychle píše a zavře.'], 0]);
  await b.persistNow();
  await b.stop();
  const c = await opened(pid, server, role);
  eq(`${name}: opened again: once`, text(c), 'Petr jde. Rychle píše a zavře.');
  await c.stop();
}

// ------------------------------------------------------------------ in the database: no event tells of it
for (const how of ['said', 'came back'] as const) {
  const pid = `p788d${how[0]}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  const set = localStorage.setItem;
  localStorage.setItem = () => {
    throw new Error('plno');
  };
  busy(() => {
    write(a, more(' Dlouhý konec.'));
    a.storeNow();
    cut(a);
  });
  localStorage.setItem = set;
  const key = tailKey('u1', pid, own(a));
  if (how === 'said') bus.postMessage(key);
  else {
    await until(async () => !!(await getDoc(key)));
    fire('focus');
  }
  eq(`too long for localStorage, ${how}: taken over from the database`, [await until(() => text(b) === 'Petr jde. Dlouhý konec.'), await until(async () => !(await getDoc(key)))], [true, true]);
  eq('… sent', await until(() => server.shows.blocks[1].text === 'Petr jde. Dlouhý konec.'), true);
  await b.stop();
}

// ------------------------------------------------------------------ only hidden, it goes on
{
  const pid = 'p788h';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  busy(() => {
    write(a, more(' Jedna'));
    a.storeNow();
  });
  news(pid);
  await until(async () => text(b) === 'Petr jde. Jedna' && !left(pid).length);
  // (The first write of the queue never ended: as on a computer that slept.)
  Object.assign(a, { storing: 0 });
  write(a, more(' dvě'));
  await until(() => a.stored);
  eq('hidden, shown again and written on: nothing lost, nothing twice', [text(a), await a.persistNow()], ['Petr jde. Jedna dvě', true]);
  busy(() => {
    write(a, more(' tři.'));
    a.storeNow();
    cut(a);
  });
  news(pid);
  eq('… closed then: the other one has all of it once', [await until(() => text(b) === 'Petr jde. Jedna dvě tři.'), text(b)], [true, 'Petr jde. Jedna dvě tři.']);
  eq('… the collaborator too', [await until(async () => (await queued(pid)) === 0 && server.shows.blocks[1].text === 'Petr jde. Jedna dvě tři.'), server.shows.blocks[1].text], [true, 'Petr jde. Jedna dvě tři.']);
  await b.stop();
}
{
  // Its own is nothing to take over; one written there while the other window is taking over the first one stays.
  const pid = 'p788i';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  busy(() => {
    write(a, more(' Jedna'));
    a.storeNow();
  });
  eq('the own one isn\'t counted in its window', [await waits(a), await waits(b)], [0, 1]);
  const at = (s: Session) => readTails('u1', pid).then((l) => l.find((t) => t.key.endsWith(own(s)))?.at ?? 0);
  const was = await at(a);
  let again = 0;
  syncQueue.enqueueAll = async function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    if (!again) {
      syncQueue.enqueueAll = () => new Promise(() => undefined);
      await wait(5);
      write(a, more(' dvě.'));
      a.storeNow();
      again = await at(a);
    }
    syncQueue.enqueueAll = real;
    return real.apply(this, x);
  } as typeof real;
  news(pid);
  await until(() => text(b) === 'Petr jde. Jedna' && again > 0);
  await until(async () => text(b) === 'Petr jde. Jedna dvě.' && !left(pid).length);
  eq('… written there meanwhile: not removed unread', [again > was, text(b), left(pid).length], [true, 'Petr jde. Jedna dvě.', 0]);
  cut(a);
  await until(async () => (await queued(pid)) === 0);
  eq('… sent once', server.shows.blocks[1].text, 'Petr jde. Jedna dvě.');
  await b.stop();
}

{
  // The copy has it, the queue doesn't: before the window is closed, and before more is written.
  for (const then of ['', ' A dál.']) {
    const pid = `p788c${then.length}`;
    await copy(pid);
    const server = new Server();
    const [a, b] = [await opened(pid, server), await opened(pid, server)];
    await b.start();
    busy(() => write(a, more(' V kopii.')));
    eq('the copy has what the queue doesn\'t', [await a.persistNow(), left(pid).length], [true, 0]);
    if (then) busy(() => write(a, more(then)));
    a.storeNow();
    if (!then) eq('… hidden: beside the copy, also after it is written again', [await a.persistNow(), left(pid).length], [true, 1]);
    cut(a);
    news(pid);
    eq(`… closed${then ? ' after more was written' : ''}: taken over whole`, [await until(() => text(b) === `Petr jde. V kopii.${then}`), text(b)], [true, `Petr jde. V kopii.${then}`]);
    eq('… sent once', [await until(async () => server.shows.blocks[1].text === `Petr jde. V kopii.${then}`), await until(() => !left(pid).length)], [true, true]);
    await b.stop();
  }
  // Alone: once the queue has it, nothing stays beside the copy.
  const pid = 'p788q';
  await copy(pid);
  const a = await opened(pid, new Server());
  let go!: (ok: boolean) => void;
  syncQueue.enqueueAll = () => new Promise((r) => (go = r));
  write(a, more(' Sám.'));
  syncQueue.enqueueAll = real;
  a.storeNow();
  await a.persistNow();
  const kept = left(pid).length;
  go(true);
  eq('hidden, the queue slow: beside the copy until the queue has it', [kept, await until(() => !left(pid).length)], [1, true]);
  await a.stop();
}

// ------------------------------------------------------------------ whose it is
{
  const pid = 'p788u';
  await copy(pid);
  await copy('p788other');
  const server = new Server();
  const b = await opened(pid, server);
  await b.start();
  const theirs = new SyncEngine();
  Y.applyUpdate(theirs.doc, seed);
  const p = theirs.read(p0);
  p.blocks[1].text = 'Cizí text.';
  theirs.pushBlocks(p.blocks);
  const t = { state: Y.encodeStateAsUpdate(theirs.doc), bases: ['x'], at: Date.now(), client: theirs.doc.clientID };
  putTail({ ...t, key: tailKey('u2', pid, 'w') });
  putTail({ ...t, key: tailKey('u1', 'p788other', 'w') });
  for (const key of ['aidraft.' + tailKey('u2', pid, 'w'), 'aidraft.' + tailKey('u1', 'p788other', 'w'), 'aidraft.recent', null]) fire('storage', { key });
  fire('focus');
  await wait(1_500);
  eq('another account\'s, another project\'s: nothing taken over, sent nor counted', [text(b), await queued(pid), server.sent.length, await waits(b), left(pid, 'u2').length, left('p788other').length], ['Petr jde.', 0, 0, 0, 1, 1]);
  await b.stop();
  localStorage.removeItem(left('p788other')[0]);
  // Only to be read: neither shown nor sent, but said to wait – not what only came from the server.
  const v = await opened(pid, server, 'viewer');
  await v.start();
  putTail({ ...t, key: tailKey('u1', pid, 'w') });
  putTail({ ...t, key: tailKey('u1', pid, 'w2'), client: 12345 });
  news(pid);
  await wait(1_500);
  eq('a window only to be read takes nothing over, and says it waits', [text(v), await queued(pid), server.sent.length, left(pid).length, await waits(v)], ['Petr jde.', 0, 0, 2, 1]);
  await v.stop();
  // Stopped: nothing any more.
  news(pid);
  await wait(1_200);
  eq('… left: nothing is looked for any more', [await waits(v), left(pid).length], [0, 2]);
  left(pid).forEach((k) => localStorage.removeItem(k));
  // The access was lost: the same; given back, it is taken over.
  const l = await opened(pid, server);
  await l.start();
  l.noAccess = 'pryč';
  putTail({ ...t, key: tailKey('u1', pid, 'w') });
  news(pid);
  await wait(1_500);
  eq('without access: it waits', [text(l), await waits(l)], ['Petr jde.', 1]);
  l.noAccess = '';
  eq('… given back: taken over by itself', await until(() => text(l) === 'Cizí text.'), true);
  await l.stop();
}

// ------------------------------------------------------------------ what can't be shown yet, unreadable, no room
{
  const pid = 'p788p';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await a.start();
  Y.applyUpdate(a.engine.doc, server.edits(more(' Jana')), REMOTE_ORIGIN);
  a.read(p0);
  await a.persistNow(); // (what is left goes on from the copy)
  busy(() => {
    write(a, more(' spí.'));
    a.storeNow();
    cut(a);
  });
  localStorage.setItem('aidraft.' + tailKey('u1', pid, 'bad'), JSON.stringify({ state: btoa('nesmysl'), bases: [], at: 1 }));
  news(pid);
  await wait(1_500);
  eq('it goes on from what isn\'t here yet: stays, nothing broken', [text(b), b.incomplete, await queued(pid), left(pid).length, await waits(b)], ['Petr jde.', false, 0, 2, 2]);
  await b.start();
  eq('… taken over once it is here, an unreadable one never', [await until(() => text(b) === 'Petr jde. Jana spí.'), await until(() => left(pid).length === 1)], [true, true]);
  eq('… sent', await until(() => server.shows.blocks[1].text === 'Petr jde. Jana spí.'), true);
  await b.stop();
}
{
  const pid = 'p788r';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  // Neither the queue nor the copy can be written: it stays.
  syncQueue.enqueueAll = () => Promise.resolve(false);
  const refuse = () => {
    throw new Error('plno');
  };
  db.docs.hook('updating', refuse);
  news(pid);
  await until(() => text(b) === 'Petr jde. Konec.');
  await wait(300);
  eq('no room for it: shown, and it stays beside the copy', [text(b), left(pid).length], ['Petr jde. Konec.', 1]);
  db.docs.hook('updating').unsubscribe(refuse);
  syncQueue.enqueueAll = real;
  eq('… some room: in the copy', await until(() => !left(pid).length), true);
  await b.start();
  eq('… and sent, once', [await until(async () => (await queued(pid)) === 0 && server.sent.length > 0), server.shows.blocks[1].text], [true, 'Petr jde. Konec.']);
  await b.stop();
}

// ------------------------------------------------------------------ written at once, three windows
for (const client of [3, 4294967290]) {
  const pid = `p788s${client}`;
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  a.engine.doc.clientID = client;
  const b = await opened(pid, server);
  await b.start();
  write(b, (p) => (p.schedule.days[0].notes = 'Druhé okno'));
  busy(() => {
    write(a, (p) => (p.schedule.days[0].notes = 'Zavřené okno'));
    a.storeNow();
    cut(a);
  });
  news(pid);
  await until(() => !left(pid).length);
  b.read(p0);
  eq('the same field in both: one shown, the other told once', [[notes(b), ...told(b)].sort(), told(b).length], [['Druhé okno', 'Zavřené okno'], 1]);
  await until(async () => (await queued(pid)) === 0);
  b.read(p0);
  eq('… still so once it is sent', told(b).length, 1);
  await b.stop();
}
{
  const pid = 'p788t';
  await copy(pid);
  const server = new Server();
  const [a, b, c] = [await opened(pid, server), await opened(pid, server), await opened(pid, server)];
  await b.start();
  const adds: number[] = [];
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    adds.push(x[2].length);
    return real.apply(this, x);
  } as typeof real;
  news(pid);
  await until(() => !left(pid).length);
  await wait(1_500);
  syncQueue.enqueueAll = real;
  eq('three windows: queued by one of them only', adds, [1]);
  eq('… the collaborator has it once', [await until(async () => (await queued(pid)) === 0), server.shows.blocks[1].text], [true, 'Petr jde. Konec.']);
  await Promise.all([b.stop(), c.stop()]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
