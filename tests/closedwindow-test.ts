// #788: what a closed window left beside the copy (`tails.ts`, D-264) is taken over by another window of the account that
// has the project open: shown, queued, sent once – connected or not. A window only hidden goes on and loses nothing; another
// account, another project or a window only to be read takes nothing over; what can't be shown whole yet stays.
// #833: what it did get into the queue is shown there too without a connection – only shown, sent from the queue as before.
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
/**
 * A project of one part of the test only (#803): what a session leaves on the device when it is stopped – beside the copy,
 * in the queue – depends on the moment, and the next one to open the project rightly takes it over.
 */
const used = new Set<string>();
const fresh = (pid: string) => {
  if (used.has(pid)) throw new Error(`The project ${pid} is used by another part of the test.`);
  used.add(pid);
  return pid;
};
const copy = (pid: string) => putDoc({ key: `y:u1:${fresh(pid)}`, state: seed, version: 'x', updatedAt: Date.now() } as never);
const said = new Map<Session, number>();
async function opened(pid: string, server: Server, role: Role = 'editor') {
  if (!used.has(pid)) throw new Error(`The project ${pid} is no part's own (\`copy\`, \`fresh\`).`);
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
  await wait(2_200);
  eq('another account\'s, another project\'s: nothing taken over, sent nor counted', [text(b), await queued(pid), server.sent.length, await waits(b), left(pid, 'u2').length, left('p788other').length], ['Petr jde.', 0, 0, 0, 1, 1]);
  await b.stop();
  localStorage.removeItem(left('p788other')[0]);
  // Only to be read: neither shown nor sent, but said to wait – not what only came from the server.
  const v = await opened(pid, server, 'viewer');
  await v.start();
  putTail({ ...t, key: tailKey('u1', pid, 'w') });
  putTail({ ...t, key: tailKey('u1', pid, 'w2'), unqueued: false });
  news(pid);
  await wait(2_200);
  eq('a window only to be read takes nothing over, and says it waits', [text(v), await queued(pid), server.sent.length, left(pid).length, await waits(v)], ['Petr jde.', 0, 0, 2, 1]);
  await v.stop();
  // Stopped: nothing any more.
  news(pid);
  await wait(1_700);
  eq('… left: nothing is looked for any more', [await waits(v), left(pid).length], [0, 2]);
  left(pid).forEach((k) => localStorage.removeItem(k));
  // The access was lost: the same; given back, it is taken over.
  const l = await opened(pid, server);
  await l.start();
  l.noAccess = 'pryč';
  putTail({ ...t, key: tailKey('u1', pid, 'w') });
  news(pid);
  await wait(2_200);
  eq('without access: it waits', [text(l), await waits(l)], ['Petr jde.', 1]);
  l.noAccess = '';
  eq('… given back: taken over by itself', await until(() => text(l) === 'Cizí text.'), true);
  await l.stop();
}

{
  // Left while it is taking it over: it stays beside the copy, and the next window has it once.
  const pid = 'p803';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  let stored: Promise<boolean> | undefined;
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    return (stored = gate.then(() => real.apply(this, x)));
  } as typeof real;
  news(pid);
  await until(() => text(b) === 'Petr jde. Konec.' && !!stored);
  const stopping = b.stop();
  go();
  await Promise.all([stopping, stored]);
  syncQueue.enqueueAll = real;
  await wait(50);
  eq('left while taking it over: stays beside the copy, not sent', [left(pid).length, server.sent.length], [1, 0]);
  const c = await opened(pid, server);
  eq('… opened again: once', text(c), 'Petr jde. Konec.');
  await c.start();
  eq('… sent, nothing stays', [await until(async () => (await queued(pid)) === 0 && server.sent.length > 0), server.shows.blocks[1].text, await until(() => !left(pid).length)], [true, 'Petr jde. Konec.', true]);
  await c.stop();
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
  await wait(2_200);
  eq('it goes on from what isn\'t here yet: stays, nothing broken', [text(b), b.incomplete, await queued(pid), left(pid).length, await waits(b)], ['Petr jde.', false, 0, 2, 1]);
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
  eq('refused by the queue: said to wait', await waits(b), 1);
  eq('no room for it: shown, and it stays beside the copy', [text(b), left(pid).length], ['Petr jde. Konec.', 1]);
  db.docs.hook('updating').unsubscribe(refuse);
  syncQueue.enqueueAll = real;
  eq('… some room: in the copy', await until(() => !left(pid).length), true);
  await b.start();
  eq('… and sent, once', [await until(async () => (await queued(pid)) === 0 && server.sent.length > 0), server.shows.blocks[1].text], [true, 'Petr jde. Konec.']);
  await b.stop();
}

{
  // Connected all the time, the queue refuses it once: tried again, sent without opening anything.
  const pid = 'p788f';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  let tries = 0;
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    return tries++ ? real.apply(this, x) : Promise.resolve(false);
  } as typeof real;
  news(pid);
  await until(() => tries > 0);
  await b.persistNow();
  eq('the queue refused it once: it stays, and waits', [text(b), left(pid).length, await waits(b)], ['Petr jde. Konec.', 1, 1]);
  eq('… tried again and sent, once', [await until(() => server.shows.blocks[1].text === 'Petr jde. Konec.', 8_000), await until(() => !left(pid).length), tries], [true, true, 2]);
  syncQueue.enqueueAll = real;
  await b.stop();
  // What this window's own queue refused is left for the other one.
  const [c, d] = [await opened(pid, server), await opened(pid, server)];
  await d.start();
  syncQueue.enqueueAll = () => Promise.resolve(false);
  write(c, more(' Odmítnuto.'));
  await until(() => !c.stored && (c as unknown as { unqueued: number }).unqueued === 1);
  syncQueue.enqueueAll = real;
  await c.persistNow();
  c.storeNow();
  cut(c);
  news(pid);
  eq('refused in the window that closed: the other one sends it', await until(() => server.shows.blocks[1].text === 'Petr jde. Konec. Odmítnuto.'), true);
  await d.stop();
}
{
  // A collaborator's words left there too: shown, never queued as this device's; the windows' clients are known.
  const pid = 'p788j';
  await copy(pid);
  const server = new Server();
  const [c, a, b] = [await opened(pid, server), await opened(pid, server), await opened(pid, server)];
  busy(() => {
    write(c, more(' Třetí.'));
    c.storeNow();
    cut(c);
  });
  syncQueue.enqueueAll = () => Promise.resolve(false); // (what `a` takes over gets no further than its document)
  news(pid);
  await until(() => text(a) === 'Petr jde. Třetí.' || text(b) === 'Petr jde. Třetí.');
  syncQueue.enqueueAll = real;
  await until(() => !left(pid).length);
  const jana = server.edits((p) => (p.schedule.days[0].title = 'Jana'));
  const who = [...Y.parseUpdateMeta(jana).to.keys()][0];
  Y.applyUpdate(a.engine.doc, jana, REMOTE_ORIGIN);
  a.read(p0);
  busy(() => {
    write(a, (p) => (p.schedule.days[0].notes = 'Moje'));
    a.storeNow();
    cut(a);
  });
  const mine = (await readTails('u1', pid))[0]?.mine ?? [];
  news(pid);
  await until(() => notes(b) === 'Moje');
  await until(() => !left(pid).length);
  const from = (await db.sync_queue.where('key').equals(pid).toArray()).flatMap((i) => [...Y.parseUpdateMeta(i.payload as Uint8Array).to.keys()]);
  const isMine = (n: number) => (b as unknown as { ancestors: { isMine(k: string): boolean } }).ancestors.isMine(`${n}:0`);
  eq('a collaborator\'s words in it: shown, not queued, not taken for this device\'s', [b.peek(p0).schedule.days[0].title, from.includes(who), from.includes(a.engine.doc.clientID), isMine(who), isMine(a.engine.doc.clientID), isMine(c.engine.doc.clientID), mine.includes(who)], ['Jana', false, true, false, true, true, false]);
  await b.start();
  eq('… sent', await until(() => server.shows.schedule.days[0].notes === 'Moje'), true);
  await b.stop();
}
{
  // The whole too big for localStorage: what the copy lacks stays there for sure, the whole in the database.
  const pid = 'p788b';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  const big = ' ' + 'x'.repeat(260_000);
  busy(() => write(a, (p) => (p.schedule.days[0].notes = big)));
  await a.persistNow();
  busy(() => {
    write(a, more(' Slovo.'));
    a.storeNow();
    cut(a);
  });
  const sure = left(pid).map((k) => localStorage.getItem(k)!.length < 100_000);
  await until(async () => !!(await getDoc(tailKey('u1', pid, own(a)))));
  news(pid);
  eq('too big with what only the queue lacks: the last word is surely kept, and all is taken over', [sure, await until(() => text(b) === 'Petr jde. Slovo.' && notes(b) === big), await until(async () => !left(pid).length && !(await getDoc(tailKey('u1', pid, own(a)))))], [[true], true, true]);
  await b.stop();
}
{
  // … the database never got the whole: what the copy lacks alone is not taken for all of it, it waits.
  const pid = 'p788g';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  const big = ' ' + 'y'.repeat(260_000);
  busy(() => write(a, (p) => (p.schedule.days[0].notes = big)));
  await a.persistNow();
  Y.applyUpdate(a.engine.doc, server.edits((p) => (p.blocks[0].text = 'INT. DUM - DEN')), REMOTE_ORIGIN);
  a.storeNow();
  cut(a);
  const key = tailKey('u1', pid, own(a));
  await until(async () => !!(await getDoc(key)));
  await db.docs.delete(key);
  news(pid);
  await wait(2_200);
  eq('only a part of it there: stays and waits', [left(pid).length, await waits(b), notes(b)], [1, 1, '']);
  await b.stop();
  const c = await opened(pid, server);
  eq('… opened again: all is there', notes(c), big);
  await c.start();
  eq('… and sent', await until(() => server.shows.schedule.days[0].notes === big), true);
  await c.stop();
}
{
  // Loaded again and closed before it was connected: the copy has it, the queue still doesn't.
  const pid = 'p788l';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  const b = await opened(pid, server);
  await b.start();
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  const again = await opened(pid, server);
  await until(() => !left(pid).length);
  again.storeNow();
  cut(again);
  eq('loaded again, closed before it was connected: left again', [left(pid).length, await waits(b)], [1, 1]);
  news(pid);
  eq('… taken over', [await until(() => server.shows.blocks[1].text === 'Petr jde. Konec.'), await until(() => !left(pid).length)], [true, true]);
  // Refused by the queue, connected then: all of it was sent, nothing is left any more. Left the project instead: it is.
  const [c, d] = [await opened(pid, server), await opened(pid, server)];
  for (const [s, t] of [[c, ' Dva.'], [d, ' Tři.']] as const) {
    syncQueue.enqueueAll = () => Promise.resolve(false);
    write(s, more(t));
    await until(() => (s as unknown as { unqueued: number }).unqueued === 1);
    syncQueue.enqueueAll = real;
  }
  await c.start();
  await until(async () => (await queued(pid)) === 0);
  await c.persistNow();
  c.storeNow();
  eq('refused, then connected: nothing is left', left(pid).length, 0);
  await c.stop();
  await d.stop();
  eq('refused, the project left: beside the copy for the other window', left(pid).length, 1);
  news(pid);
  eq('… which takes it and queues it', [await until(() => !left(pid).length), text(b)?.includes('Tři.'), await queued(pid)], [true, true, 1]);
  await b.stop();
  // (Of one process: the session that ended took the connection from the queue, too.)
  const e = await opened(pid, server);
  await e.start();
  eq('… sent', await until(() => server.shows.blocks[1].text.split('Tři.').length === 2), true);
  await e.stop();
}
{
  // The closing window waits till its edits are on the device (#787), the other one takes over what the queue had no room for.
  const pid = 'p788w';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  const refuse = async (s: Session, change: (p: Project) => void) => {
    const refused = () => (s as unknown as { unqueued: number }).unqueued;
    const before = refused();
    syncQueue.enqueueAll = () => Promise.resolve(false);
    write(s, change);
    await until(() => refused() > before);
    syncQueue.enqueueAll = real;
  };
  const noCopy = (s: Session) => Object.assign(s, { persist: async () => false, persistNow: async () => false });
  await refuse(a, more(' Kopie.'));
  eq('no room in the queue, the copy has it: may be closed', [await a.onDevice(), left(pid).length], [true, 0]);
  a.storeNow();
  eq('… and leaves it for the other window', left(pid).length, 1);
  cut(a);
  news(pid);
  eq('… which sends it', await until(() => server.shows.blocks[1].text === 'Petr jde. Kopie.' && !left(pid).length), true);
  // No room in the copy either: beside it. Taken over while this window is still there, it has nothing to ask about.
  const c = await opened(pid, server);
  noCopy(c);
  await refuse(c, more(' Vedle.'));
  eq('no room in the copy either: beside it', [await c.onDevice(), left(pid).length], [true, 1]);
  news(pid);
  eq('… taken over from a window still open', await until(() => server.shows.blocks[1].text === 'Petr jde. Kopie. Vedle.' && !left(pid).length), true);
  eq('… which may still be closed', [await c.onDevice(), c.storingEdits], [true, false]);
  c.storeNow();
  eq('… and leaves nothing again', left(pid).length, 0);
  cut(c);
  await wait(300);
  eq('… once in both', [server.shows.blocks[1].text, text(b)], ['Petr jde. Kopie. Vedle.', 'Petr jde. Kopie. Vedle.']);
  // The whole too big for localStorage: what the copy lacks is there, the rest the copy has.
  const d = await opened(pid, server);
  await refuse(d, (p) => (p.schedule.days[0].notes = 'y'.repeat(260_000)));
  await d.persistNow();
  noCopy(d);
  await refuse(d, more(' Část.'));
  eq('only what the copy lacks fits: may be closed', await d.onDevice(), true);
  cut(d);
  await b.stop();
}
{
  // Only switched to: all is in the queue, the other window does nothing.
  const pid = 'p788n';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  await b.start();
  await until(() => !(b as unknown as { persisting: unknown }).persisting);
  write(a, more(' Ve frontě.'));
  await until(() => a.stored);
  a.storeNow();
  cut(a);
  await until(async () => (await queued(pid)) === 0);
  await wait(700); // (sent: the other window has it, and writes its copy)
  const version = (await getDoc(`y:u1:${pid}`))!.version;
  const waiting = await waits(b);
  news(pid);
  await wait(2_000);
  eq('all of it in the queue: nothing to take over, nothing written', [waiting, (await getDoc(`y:u1:${pid}`))!.version === version, left(pid).length], [0, true, 1]);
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
  await wait(2_200);
  syncQueue.enqueueAll = real;
  eq('three windows: queued by one of them only', adds, [1]);
  eq('… the collaborator has it once', [await until(async () => (await queued(pid)) === 0), server.shows.blocks[1].text], [true, 'Petr jde. Konec.']);
  await Promise.all([b.stop(), c.stop()]);
}
{
  // Left (not only cut) before it was connected: what it loaded from beside the copy lies there again, for the other window.
  const pid = 'p788s';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  const again = await opened(pid, server);
  await until(() => !left(pid).length);
  await again.stop();
  eq('loaded again and left before it was connected: beside the copy', left(pid).length, 1);
  // The next window has it from the copy already; closed before it was connected, it leaves it, too.
  await wait(20);
  const key = left(pid)[0];
  const state = localStorage.getItem(key)!;
  localStorage.removeItem(key);
  const b = await opened(pid, server);
  localStorage.setItem(key, state);
  news(pid);
  eq('… known from the copy: taken over', [text(b), await until(() => !left(pid).length)], ['Petr jde. Konec.', true]);
  b.storeNow();
  cut(b);
  eq('… and left again, never connected', left(pid).length, 1);
  // The queue has it: nothing to leave.
  for (const k of left(pid)) localStorage.removeItem(k);
  const c = await opened(pid, server);
  await syncQueue.enqueueAll('yjs', pid, [Y.encodeStateAsUpdate(c.engine.doc)], 'u1');
  localStorage.setItem(key, state);
  news(pid);
  await until(() => !left(pid).length);
  c.storeNow();
  cut(c);
  eq('… not when the queue has it', left(pid).length, 0);
}
{
  // The queue refuses an edit of a connected window: said, tried again, and nothing waits any more.
  const pid = 'p788r2';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  await a.start();
  const { setTimeout: slow } = window;
  window.setTimeout = ((f: () => void, ms: number) => slow(f, ms === 30_000 ? 400 : ms)) as never;
  let tries = 0;
  syncQueue.enqueueAll = () => (tries++, Promise.resolve(false));
  write(a, more(' Konec.'));
  await until(() => tries > 1);
  const [n, before] = [said.get(a) ?? 0, server.shows.blocks[1].text];
  eq('refused: waits, tried again', [await waits(a), before, n > 0], [1, 'Petr jde.', true]);
  a.storeNow();
  syncQueue.enqueueAll = real;
  eq('… room again: sent, nothing waits, told', [await until(() => server.shows.blocks[1].text === 'Petr jde. Konec.'), await until(async () => !(await waits(a))), (said.get(a) ?? 0) > n], [true, true, true]);
  eq('… nothing stays beside the copy', await until(() => !left(pid).length), true);
  await a.stop();
  // Refused while connecting: the same.
  const b = await opened(pid, server);
  write(b, more(' Dál.'));
  await until(() => b.stored);
  await db.sync_queue.where('key').equals(pid).delete();
  const one = syncQueue.enqueue;
  syncQueue.enqueue = () => Promise.resolve(false);
  await b.start();
  syncQueue.enqueue = one;
  eq('refused while connecting: waits', await waits(b), 1);
  eq('… tried again', [await until(() => server.shows.blocks[1].text === 'Petr jde. Konec. Dál.'), await until(async () => !(await waits(b)))], [true, true]);
  window.setTimeout = slow;
  await b.stop();
}
{
  // It goes on from an edit that is only in the queue; the closing window says so to the others itself.
  const pid = 'p788q2';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, more(' První.'));
  await until(async () => (await queued(pid)) === 1);
  await a.persistNow();
  const keys: unknown[] = [];
  bus.onmessage = (e) => void keys.push((e as MessageEvent).data);
  busy(() => {
    write(a, more(' Druhá.'));
    a.storeNow();
    cut(a);
  });
  const key = tailKey('u1', pid, own(a));
  eq('the closing window tells the others', await until(() => keys.includes(key)), true);
  bus.onmessage = null;
  // The copy can't be written: it stays there until it can.
  const { persist } = b as unknown as { persist(): Promise<boolean> };
  Object.assign(b, { persist: async () => false });
  news(pid);
  eq('goes on from what only the queue has: shown whole', await until(() => text(b) === 'Petr jde. První. Druhá.'), true);
  await wait(300);
  eq('… the copy not written: stays', left(pid).length, 1);
  Object.assign(b, { persist });
  news(pid);
  eq('… written: gone', await until(() => !left(pid).length), true);
  await b.start();
  eq('… sent once', await until(() => server.shows.blocks[1].text === 'Petr jde. První. Druhá.'), true);
  await b.stop();
}
{
  // Loaded, not connected, hidden twice: the copy took what lay there, it is left again.
  const pid = 'p788h2';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  busy(() => {
    write(a, more(' Konec.'));
    a.storeNow();
    cut(a);
  });
  const b = await opened(pid, server);
  await until(() => !left(pid).length);
  const n: number[] = [];
  b.storeNow();
  n.push(left(pid).length);
  await b.persistNow();
  n.push(left(pid).length);
  b.storeNow();
  n.push(left(pid).length);
  eq('hidden, written, hidden again: left again', n, [1, 0, 1]);
  cut(b);
}
{
  // In the copy from who knows which window; refused while connecting: tried again with it, too.
  const pid = 'p788u2';
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, seed);
  const p = e.read(p0);
  p.blocks[1].text += ' Dávno.';
  e.pushBlocks(p.blocks);
  await putDoc({ key: `y:u1:${fresh(pid)}`, state: Y.encodeStateAsUpdate(e.doc), version: 'x', updatedAt: Date.now() } as never);
  const server = new Server();
  const b = await opened(pid, server);
  const { setTimeout: slow } = window;
  window.setTimeout = ((f: () => void, ms: number) => slow(f, ms === 30_000 ? 400 : ms)) as never;
  const one = syncQueue.enqueue;
  syncQueue.enqueue = () => Promise.resolve(false);
  await b.start();
  syncQueue.enqueue = one;
  eq('of an unknown window, refused while connecting: sent, too', await until(() => server.shows.blocks[1].text === 'Petr jde. Dávno.'), true);
  window.setTimeout = slow;
  await b.stop();
}
{
  // The queue refused one edit and took the next: a window that knows both from the copy leaves them, too.
  const pid = 'p788v';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  syncQueue.enqueueAll = () => Promise.resolve(false);
  write(a, more(' První.'));
  await until(() => (a as unknown as { unqueued: number }).unqueued === 1);
  syncQueue.enqueueAll = real;
  write(a, more(' Druhá.'));
  await until(async () => (await queued(pid)) === 1);
  await a.persistNow();
  const b = await opened(pid, server);
  a.storeNow();
  cut(a);
  news(pid);
  eq('one refused, the next in the queue: known from the copy', [text(b), await until(() => !left(pid).length)], ['Petr jde. První. Druhá.', true]);
  b.storeNow();
  cut(b);
  eq('… left again', left(pid).length, 1);
}

// ------------------------------------------------------------------ what the other window has in the queue (#833)
/** The other window says so, as `OtherWindows.tell` does (one process: its own channel never hears itself). */
const edits = new BroadcastChannel('aidraft-edits');
const wrote = (pid: string, uid = 'u1', what = 'wrote') => edits.postMessage({ t: 'edits', what, pid, uid, win: 'jine' });
/** How many edits are put into the queue meanwhile. */
async function adding(f: () => Promise<unknown>): Promise<number> {
  const one = syncQueue.enqueue;
  let n = 0;
  syncQueue.enqueueAll = function (this: typeof syncQueue, ...x: Parameters<typeof real>) {
    n += x[2].length;
    return real.apply(this, x);
  } as typeof real;
  syncQueue.enqueue = function (this: typeof syncQueue, ...x: Parameters<typeof one>) {
    n++;
    return one.apply(this, x);
  } as typeof one;
  await f();
  syncQueue.enqueueAll = real;
  syncQueue.enqueue = one;
  return n;
}
const mineIn = (s: Session, client: number) => (s as unknown as { ancestors: { isMine(k: string): boolean } }).ancestors.isMine(`${client}:0`);
const seqs = async (pid: string) => (await db.sync_queue.where('key').equals(pid).primaryKeys()).join();
const put = (pid: string, u: Uint8Array, uid = 'u1') => db.sync_queue.add({ kind: 'yjs', key: pid, payload: u, timestamp: Date.now(), attempts: 0, uid });

for (const role of ['editor', 'owner'] as const) for (const how of ['closed', 'crashed', 'open'] as const) {
  const name = `in the queue, offline, ${role}, the other window ${how}`;
  const pid = `p833${role}${how}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server, role), await opened(pid, server, role)];
  write(a, more(' Jedno'));
  write(a, more(' slovo.'));
  await until(() => a.stored);
  if (how === 'closed') await a.stop();
  if (how === 'crashed') cut(a);
  const had = await seqs(pid);
  const n = await adding(async () => {
    wrote(pid, 'u1', how === 'closed' ? 'left' : 'wrote');
    eq(`${name}: shown`, [await until(() => text(b) === 'Petr jde. Jedno slovo.', 4_000), text(b), told(b)], [true, 'Petr jde. Jedno slovo.', []]);
    await wait(100);
  });
  eq(`${name}: only shown – not queued again, nothing sent or removed`, [n, (await seqs(pid)) === had, server.sent.length], [0, true, 0]);
  eq(`${name}: it is this device's own`, mineIn(b, a.engine.doc.clientID), true);
  const again = await adding(async () => {
    await (how === 'open' ? Promise.all([a.start(), b.start()]) : b.start());
    await until(async () => (await queued(pid)) === 0);
  });
  eq(`${name}: connected: sent once, everybody has it once`, [again, server.sent.length, server.shows.blocks[1].text, text(b), told(b), how === 'open' ? text(a) : text(b)], [0, 1, 'Petr jde. Jedno slovo.', 'Petr jde. Jedno slovo.', [], 'Petr jde. Jedno slovo.']);
  if (how === 'open') await a.stop();
  await b.stop();
  const c = await opened(pid, server, role);
  eq(`${name}: opened again: once`, [text(c), told(c)], ['Petr jde. Jedno slovo.', []]);
  await c.stop();
}
{
  // A part in the queue, the rest only beside the copy.
  const pid = 'p833half';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, more(' Fronta'));
  await until(() => a.stored);
  wrote(pid);
  eq('a part of it in the queue: shown before the rest is there', await until(() => text(b) === 'Petr jde. Fronta'), true);
  busy(() => {
    write(a, more(' a konec.'));
    a.storeNow();
    cut(a);
  });
  news(pid);
  eq('… the rest beside the copy: whole', [await until(() => text(b) === 'Petr jde. Fronta a konec.'), told(b), await until(() => !left(pid).length)], [true, [], true]);
  await b.start();
  eq('… everybody has it once', [await until(async () => (await queued(pid)) === 0), server.shows.blocks[1].text, text(b)], [true, 'Petr jde. Fronta a konec.', 'Petr jde. Fronta a konec.']);
  await b.stop();
}
{
  // Nobody says anything: found when the user comes back to the window, at once.
  const pid = 'p833focus';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  write(a, more(' Potichu.'));
  await until(() => a.stored);
  fire('focus');
  eq('back in the window: shown at once', await until(() => text(b) === 'Petr jde. Potichu.', 700), true);
  cut(a);
  cut(b);
}
{
  // Both open and written in: each shows the other's, the paragraph in progress keeps its words; then crashed in between.
  const pid = 'p833both';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(b, (p) => void (p.blocks[1].text = `Ráno ${p.blocks[1].text}`));
  write(a, more(' Konec.'));
  await until(() => a.stored && b.stored);
  wrote(pid);
  const all = 'Ráno Petr jde. Konec.';
  eq('both write into one paragraph: each shows both, no conflict', [await until(() => text(a) === all && text(b) === all), text(a), text(b), told(a), told(b)], [true, all, all, [], []]);
  write(a, (p) => (p.schedule.days[0].notes = 'První'));
  await until(() => a.stored);
  wrote(pid);
  await until(() => notes(b) === 'První');
  write(b, (p) => (p.schedule.days[0].notes = 'Druhá'));
  await until(() => b.stored);
  wrote(pid);
  eq('one field after the other: the later one, no conflict', [await until(() => notes(a) === 'Druhá'), notes(b), told(a), told(b)], [true, 'Druhá', [], []]);
  cut(b); // (between what it showed and the sending)
  const n = await adding(async () => {
    await a.start();
    await until(async () => (await queued(pid)) === 0);
  });
  eq('… one crashed, the other connected: all of it once, no conflict', [n, server.shows.blocks[1].text, server.shows.schedule.days[0].notes, server.shows.mergeConflicts?.length ?? 0, text(a)], [0, all, 'Druhá', 0, all]);
  await a.stop();
  const c = await opened(pid, server);
  eq('… the crashed one opened again', [text(c), notes(c), told(c)], [all, 'Druhá', []]);
  await c.stop();
}
{
  // The very same field at once, neither knowing of the other: one is shown, the other one told once – never lost silently.
  const pid = 'p833same';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, (p) => (p.schedule.days[0].notes = 'Okno A'));
  write(b, (p) => (p.schedule.days[0].notes = 'Okno B'));
  await until(() => a.stored && b.stored);
  wrote(pid);
  const both = (s: Session) => (s.read(p0), [notes(s), ...told(s)].sort().join());
  eq('the same field at the same moment: both versions are there, in both windows', [await until(() => both(a) === 'Okno A,Okno B' && both(b) === 'Okno A,Okno B'), notes(a) === notes(b)], [true, true]);
  await Promise.all([a.start(), b.start()]);
  await until(async () => (await queued(pid)) === 0);
  b.read(p0);
  eq('… still one record once connected', told(b).length, 1);
  await Promise.all([a.stop(), b.stop()]);
}
{
  // A collaborator changed another field of the same day meanwhile: both are there.
  const pid = 'p833jana';
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, (p) => (p.schedule.days[0].notes = 'Moje'));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => notes(b) === 'Moje');
  server.edits((p) => (p.schedule.days[0].title = 'Jana'));
  await b.start();
  const day = b.read(p0).schedule.days[0];
  eq('a collaborator changed another field of it meanwhile: both are there, no conflict', [day.notes, day.title, told(b)], ['Moje', 'Jana', []]);
  await b.stop();
}
{
  // Only being opened: nothing is put into it under its hands, and nothing is missed.
  const pid = 'p833load';
  await copy(pid);
  const server = new Server();
  const a = await opened(pid, server);
  const b = new CollabSession(server.transport(), 'editor', me, { remote() {}, peers() {}, status() {} } as never, pid);
  await b.loadPersisted();
  write(a, more(' Mezitím.'));
  await until(() => a.stored);
  wrote(pid);
  await wait(1_400);
  eq('being opened: waits', text(b), 'Petr jde.');
  b.markReady();
  b.read(p0);
  eq('… opened: shown', await until(() => text(b) === 'Petr jde. Mezitím.'), true);
  cut(a);
  cut(b);
}
{
  // Whose it is, and who may take nothing.
  const pid = 'p833who';
  await copy(pid);
  await copy('p833elsewhere');
  const server = new Server();
  const [a, v, l, b] = [await opened(pid, server), await opened(pid, server, 'viewer'), await opened(pid, server), await opened(pid, server)];
  l.noAccess = 'pryč';
  const theirs = new SyncEngine();
  Y.applyUpdate(theirs.doc, seed);
  const p = theirs.read(p0);
  p.blocks[1].text = 'Cizí text.';
  theirs.pushBlocks(p.blocks);
  const foreign = Y.encodeStateAsUpdate(theirs.doc, Y.encodeStateVector(first.doc));
  await put(pid, foreign, 'u2');
  await put('p833elsewhere', foreign);
  wrote(pid, 'u2');
  wrote('p833elsewhere');
  write(a, more(' Moje.'));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => text(b) === 'Petr jde. Moje.');
  await wait(300);
  eq('another account\'s and another project\'s: never shown', [text(b), mineIn(b, theirs.doc.clientID)], ['Petr jde. Moje.', false]);
  eq('only to be read, without access: as before', [text(v), text(l)], ['Petr jde.', 'Petr jde.']);
  [v, l, b].forEach(cut);
  await db.sync_queue.clear();
}
for (const stored of [true, false]) {
  // The other window was connected a moment longer: what it wrote goes on from a collaborator's words.
  const pid = `p833more${stored}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  const jana = server.edits(more(' Jana'));
  Y.applyUpdate(a.engine.doc, jana, REMOTE_ORIGIN);
  a.read(p0);
  write(a, more(' spí.'));
  await until(() => a.stored);
  await a.persistNow();
  cut(a);
  if (!stored) await db.docs.delete(`y:u1:${pid}`);
  wrote(pid);
  const n = await adding(async () => {
    if (stored) eq('it goes on from what isn\'t here yet, the copy has it: shown whole', [await until(() => text(b) === 'Petr jde. Jana spí.'), b.incomplete, told(b)], [true, false, []]);
    else {
      await wait(1_500);
      eq('… nowhere on the device: waits, nothing broken', [text(b), b.incomplete], ['Petr jde.', false]);
    }
    if (stored) eq('… the collaborator\'s words aren\'t taken for this device\'s', [mineIn(b, [...Y.parseUpdateMeta(jana).to.keys()][0]), mineIn(b, a.engine.doc.clientID)], [false, true]);
    await b.start();
    await until(async () => (await queued(pid)) === 0);
  });
  eq('… connected: everybody has it once, nothing queued again', [n, text(b), server.shows.blocks[1].text, server.sent.length], [0, 'Petr jde. Jana spí.', 'Petr jde. Jana spí.', 1]);
  await b.stop();
}
{
  // Refused at first, so the queue has it after the one that goes on from it.
  const pid = 'p833order';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  const made: Uint8Array[] = [];
  a.engine.doc.on('update', (u: Uint8Array) => void made.push(u));
  busy(() => {
    write(a, more(' Dřív'));
    write(a, more(' potom.'));
  });
  cut(a);
  for (const u of made.reverse()) await put(pid, u);
  await put(pid, new Uint8Array([9, 9, 9]));
  wrote(pid);
  eq('in another order, one unreadable: shown whole', [await until(() => text(b) === 'Petr jde. Dřív potom.'), b.incomplete], [true, false]);
  cut(b);
  await db.sync_queue.clear();
}
for (const confirmed of [true, false]) {
  // Both connect at once: the other window sends everything between the server's content and the look at the queue.
  const pid = `p833race${confirmed}`;
  await copy(pid);
  const server = new Server();
  const [a, b] = [await opened(pid, server), await opened(pid, server)];
  write(a, more(' Naráz.'));
  write(a, (p) => void (p.blocks[1].text = p.blocks[1].text.replace('Petr ', '')));
  await until(() => a.stored);
  cut(a);
  wrote(pid);
  await until(() => text(b) === 'jde. Naráz.');
  const t = (b as unknown as { transport: Transport }).transport;
  const start = t.start.bind(t);
  t.start = (async (h: TransportHandlers, state: () => Uint8Array) => {
    await start(h, state);
    const rows = await db.sync_queue.where('key').equals(pid).toArray();
    for (const r of rows) Y.applyUpdate(server.doc, r.payload as Uint8Array);
    if (confirmed) await putDoc({ key: `ysent:u1:${pid}`, info: { [a.engine.doc.clientID]: Y.getState(server.doc.store, a.engine.doc.clientID), d: Date.now() }, updatedAt: Date.now() } as never);
    await db.sync_queue.bulkDelete(rows.map((r) => r.seq!));
  }) as Transport['start'];
  const n = await adding(() => b.start());
  eq(confirmed ? 'sent by the other one while this one was connecting: not queued again' : '… not known to have arrived: queued rather than lost', [n, text(b), server.shows.blocks[1].text], [confirmed ? 0 : 1, 'jde. Naráz.', 'jde. Naráz.']);
  await b.stop();
  await db.sync_queue.clear();
}
{
  // Written in the other window on and on: read at most once a second, each edit once, and never for its own typing.
  const pid = 'p833reads';
  await copy(pid);
  const [a, b] = [await opened(pid, new Server()), await opened(pid, new Server())];
  const get = db.sync_queue.bulkGet.bind(db.sync_queue);
  const reads: number[] = [];
  (a as unknown as { offTails(): void }).offTails(); // (of one process: the messages would come to it, too)
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = (k: number[]) => (reads.push(k.length), get(k));
  write(b, more(' Sama'));
  await until(() => b.stored);
  await wait(1_200);
  eq('its own typing: the queue isn\'t read', reads.length, 0);
  const end = Date.now() + 2_500;
  let n = 0;
  while (Date.now() < end) {
    write(a, more('x'));
    n++;
    wrote(pid);
    await wait(20);
  }
  await until(() => a.stored);
  const during = reads.length;
  eq('the other one writes on and on: shown meanwhile, read once a second at most', [during >= 1 && during <= 3, (text(b) ?? '').includes('xx')], [true, true]);
  await until(() => (text(b) ?? '').split('x').length === n + 1);
  eq('… each edit read once', [(text(b) ?? '').split('x').length === n + 1, reads.reduce((x, y) => x + y, 0) <= n + 1], [true, true]);
  (db.sync_queue as unknown as { bulkGet: unknown }).bulkGet = get;
  cut(a);
  cut(b);
  await db.sync_queue.clear();
}
{
  // Whether an update shows whole is told without trying it – the same as Yjs does.
  const { reachWith } = await import('../src/cloud/session');
  const rnd = ((x) => () => (x = (x * 48271) % 2147483647) / 2147483647)(833);
  const docs = [1, 2, 3].map((id) => Object.assign(new Y.Doc(), { clientID: id }));
  const ups: Uint8Array[] = [];
  for (const d of docs) d.on('update', (u: Uint8Array, o: unknown) => void (o !== 'in' && ups.push(u)));
  for (let i = 0; i < 300; i++) {
    const d = docs[Math.floor(rnd() * 3)];
    const t = d.getText('t');
    const at = Math.floor(rnd() * (t.length + 1));
    if (rnd() < 0.25 && t.length > at) t.delete(at, 1);
    else if (rnd() < 0.2) d.getMap('m').set('k', new Y.Map([['v', i]]));
    else t.insert(at, 'ab');
    if (rnd() < 0.3) Y.applyUpdate(docs[Math.floor(rnd() * 3)], Y.encodeStateAsUpdate(d), 'in');
  }
  let same = 0;
  let whole = 0;
  for (let i = 0; i < 400; i++) {
    const d = new Y.Doc();
    for (const u of ups.slice(0, Math.floor(rnd() * ups.length))) if (rnd() < 0.995) Y.applyUpdate(d, u);
    const clean = new Y.Doc();
    Y.applyUpdate(clean, Y.encodeStateAsUpdate(docs[0], undefined));
    const base = rnd() < 0.5 && !d.store.pendingStructs && !d.store.pendingDs ? d : clean;
    const from = Math.floor(rnd() * ups.length);
    const u = rnd() < 0.5 ? ups[from] : Y.mergeUpdates(ups.slice(from, from + 1 + Math.floor(rnd() * 8)).filter(() => rnd() < 0.9).concat(ups[from]));
    const says = reachWith(Y.decodeStateVector(Y.encodeStateVector(base)), u);
    Y.applyUpdate(base, u);
    const is = !base.store.pendingStructs && !base.store.pendingDs;
    if (!!says === is) same++;
    if (is) whole++;
  }
  eq('whether an update shows whole: as Yjs decides', [same, whole > 50 && whole < 350], [400, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
