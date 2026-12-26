// #675 (D-239): the server doesn't answer for a while though the device keeps its network (no `online` event ever
// comes). Whatever is done with the shared project meanwhile, the edits go as soon as the server is back – and nobody
// asks when there is nothing to wait for. The real CloudController, session and outbox over the in-memory Firestore; the
// suite moves the clock itself (./clock).
import './dom-setup';
import { readdirSync, readFileSync } from 'node:fs';
import { startClock } from './clock';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { answer, auth, bytes, cachedFirst, commitHook, failListeners, net, outage, rules, serverAsks, store } from './fakes/firebase';
import { FakeLockHub } from './fakes/locks';
import type { Project } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clock = startClock();
const { go } = clock;
const alerts: string[] = [];
for (const t of [globalThis, window] as unknown as Record<string, unknown>[]) {
  t.alert = (m: unknown) => void alerts.push(String(m));
  t.confirm = () => true;
}
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
const secs = (s: number) => clock.advance(s * 1000);
/** Seconds until `f`, at most `max` (-1 = never). */
const until = async (f: () => boolean, max: number) => {
  for (let i = 0; i <= max * 2; i++) {
    if (f()) return i / 2;
    await secs(0.5);
  }
  return -1;
};
const within = async (f: () => boolean, max: number) => (await until(f, max)) >= 0;

// The channel the windows of this device tell each other of edits by (#682): what this one says, and another one speaking.
const said: Record<string, unknown>[] = [];
let hear: (m: Record<string, unknown>) => void = () => undefined;
(globalThis as unknown as Record<string, unknown>).BroadcastChannel = class {
  onmessage: ((e: { data: unknown }) => void) | null = null;
  constructor(name: string) {
    if (name === 'aidraft-edits') hear = (data) => this.onmessage?.({ data });
  }
  postMessage(m: Record<string, unknown>) {
    if (m.t === 'edits') said.push(m);
  }
  close() {}
};

// Web Locks of this window and another one.
const lockHub = new FakeLockHub();
Object.assign(globalThis, { isSecureContext: true });
Object.defineProperty(globalThis.navigator, 'locks', { value: lockHub.client('toto'), configurable: true });

const { connectivity } = await import('../src/local/connectivity');
const { lockName } = await import('../src/local/projectlock');
const { db, putDoc, shareKey } = await import('../src/local/db');
const { syncQueue, SyncQueue, NotReady, Refused } = await import('../src/local/syncqueue');
const { SyncEngine } = await import('../src/cloud/engine');
const { NoAccessError } = await import('../src/cloud/transport');
const { downText, waitingText } = await import('../src/statuswords');
const { newProject } = await import('../src/types');
const { CloudController } = await import('../src/cloud/controller');

const person = (uid: string, name: string) => ({ uid, name, email: `${uid}@example.com`, photo: null, verified: true, password: true, google: false });
const ME = person('uM', 'Marie');
const OTHER = person('uO', 'Otto');
rules.getMissing = true;
Object.defineProperty(globalThis.navigator, 'onLine', { value: true, configurable: true });
const network = (on: boolean) => {
  Object.defineProperty(globalThis.navigator, 'onLine', { value: on, configurable: true });
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
};
network(true);

const seed = new SyncEngine();
seed.seed(newProject([{ id: 'b1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]));
const state = Y.encodeStateAsUpdate(seed.doc);
let made = 0;
/** A colleague's project ME may edit. */
const shared = (owner = 'uX') => {
  const pid = `pOutage675${String(++made).padStart(2, '0')}`;
  store.set(`projects/${pid}`, { owner, ownerName: 'Ota', ownerEmail: 'ota@example.com', link: 'edit', visitors: [ME.uid, OTHER.uid], title: `Film ${made}`, stateVersion: 'v0', updatedAt: 5 });
  store.set(`projects/${pid}/state/v0_0`, { v: 'v0', i: 0, n: 1, data: bytes(state) });
  return pid;
};
/** The text the server has. */
const onServer = (pid: string) => {
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, state);
  for (const [k, d] of store) if (k.startsWith(`projects/${pid}/updates/`)) Y.applyUpdate(e.doc, (d.u as { toUint8Array(): Uint8Array }).toUint8Array());
  return e.read(newProject()).blocks.map((b) => b.text).join(' | ');
};
const has = (pid: string, ...words: string[]) => words.every((w) => onServer(pid).includes(w));

for (const id of ['account', 'presence', 'cloud-status']) {
  const e = document.createElement('div');
  e.id = id;
  document.body.append(e);
}
let open: Project = newProject();
const host = {
  editor: { getBlocks: () => open.blocks, selectionInfo: () => null },
  paperWrap: document.createElement('div'),
  project: () => open,
  loadShared(p: Project) {
    open = p;
    ctrl.noteLoaded(p);
  },
  applyRemote: (p: Project) => void (open = p),
  setReadOnly() {},
  stateChanged() {},
  setShare() {},
  openHub() {},
  keepUnsaved() {},
  saveConflictCopy: async () => true,
  locKey: () => null,
  currentFile: () => null,
  fileChanged() {},
  saveCurrent: async () => true,
};
const ctrl = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
const priv = ctrl as unknown as { setStatus(s: string, ...a: unknown[]): void; setUser(u: unknown): void; session: { accessChanged(e: Error): Promise<void>; listenAgain(): Promise<void>; isConnected: boolean } | null };
const signIn = (u: typeof ME | null) => {
  auth.uid = u?.uid ?? '';
  auth.email = u?.email ?? '';
  priv.setUser(u);
};
signIn(ME);
let queue!: import('../src/local/syncqueue').QueueStatus;
syncQueue.subscribe((s) => (queue = s));
/** What the outbox does with a Drive save. */
const drive = { how: 'ok' as 'ok' | 'down' | 'mixed' | 'hang' | 'busy', sent: [] as string[], tries: 0, at: [] as number[], held: [] as (() => void)[] };
syncQueue.register('drive-save', async (items) => {
  if (items[0].uid !== auth.uid) throw new NotReady('Jiný účet');
  drive.tries++;
  drive.at.push(clock.now());
  if (drive.how === 'hang') await new Promise<void>((r) => drive.held.push(r));
  if (items[0].key.endsWith('plný')) throw new Refused('Disk je plný.', 30 * 60_000, 'plný Disk', 'drive-full');
  if (drive.how === 'busy') throw new Error('Google Disk: 503');
  if (drive.how === 'down' || (drive.how === 'mixed' && drive.tries % 2)) throw new Error('error sending request');
  if (drive.how === 'mixed') throw new Error('Google Disk: 503');
  drive.sent.push(items[0].key);
});
// (The versions below belong to queues of their own; as in the app, this one has somebody for every kind.)
syncQueue.register('drive-version', async () => {
  throw new NotReady('Jiná zkouška');
});
const save = (key: string) => syncQueue.enqueue('drive-save', key, 'x', true, auth.uid);

const type = async (word: string) => {
  open.blocks = [...open.blocks, { id: `b-${word}`, type: 'action', text: word }];
  ctrl.localEdit();
  await secs(1);
};
/** Another project of this device opened, as main.ts does. */
const another = async () => {
  await go(ctrl.leaveForSwitch());
  open = newProject([{ id: 'x1', type: 'scene', text: 'INT. JINDE - DEN' }]);
  ctrl.noteLoaded(open);
};
/** The project open and in step, then the server stops answering and a word is typed: „Offline“. */
const cut = async (word: string, pid = shared(), own = false) => {
  eq(`${word}: opened`, await go(ctrl.openCloud(pid, own)), true);
  await type(`${word}-před`);
  await secs(5);
  eq(`${word}: sent while connected`, has(pid, `${word}-před`), true);
  outage(true);
  await type(`${word}-výpadek`);
  await secs(40);
  eq(`${word}: the server doesn't answer – offline, the edit waits`, [connectivity.online, connectivity.browser, queue.pending > 0, has(pid, `${word}-výpadek`)], [false, true, true, false]);
  return pid;
};
const statusText = () => document.getElementById('cloud-status')!.textContent!;
const done = async (word: string) => {
  await another();
  await secs(5);
  eq(`${word}: nothing waits any more, online`, [queue.pending, connectivity.online], [0, true]);
};
await secs(2);

// ---- stays open (also under the Projects page): it goes by itself
{
  const pid = await cut('A');
  outage(false);
  eq('A: left open – sent within a minute', await within(() => has(pid, 'A-výpadek'), 60), true);
  await done('A');
}

// ---- the issue: another project, the server back, then returned to
{
  const pid = await cut('B');
  await another();
  eq('B: another project open – the closed one’s report is taken back', await within(() => connectivity.online, 60), true);
  commitHook.n = 0;
  commitHook.fn = () => 'ok'; // (counts)
  const asked = serverAsks.n + serverAsks.vain;
  await secs(600);
  eq('B: nothing to connect – the server is not asked, nothing written', [serverAsks.n + serverAsks.vain - asked, commitHook.n], [0, 0]);
  commitHook.fn = null;
  outage(false);
  eq('B: returned to', await go(ctrl.openCloud(pid)), true);
  await type('B-návrat');
  eq('B: all of it goes at once', await within(() => has(pid, 'B-výpadek', 'B-návrat'), 10), true);
  await done('B');
}

// ---- returned to at once, before the outbox tried again
{
  const pid = await cut('C');
  await another();
  outage(false);
  await go(ctrl.openCloud(pid));
  eq('C: returned to at once – connected and sent at once', await within(() => has(pid, 'C-výpadek'), 10), true);
  await done('C');
}

// ---- returned to while the server still doesn't answer
{
  const pid = await cut('D');
  await another();
  // (Every state the account shows, also for a moment.)
  const told: string[] = [];
  const set = priv.setStatus;
  priv.setStatus = (s, ...a) => (told.push(s), set.call(ctrl, s, ...a));
  eq('D: opened from the device', [await go(ctrl.openCloud(pid)), open.blocks.some((b) => b.text === 'D-výpadek')], [true, true]);
  eq('D: … never said to be in step before the server answered', [told.includes('online'), statusText().includes('offline')], [false, true]);
  priv.setStatus = set;
  await type('D-návrat');
  await secs(120);
  eq('D: still offline', statusText().includes('offline'), true);
  const asked = serverAsks.n;
  await secs(600);
  const n = serverAsks.n - asked;
  eq('D: asked about once a minute', n >= 5 && n <= 11 ? 'ok' : n, 'ok');
  const before = serverAsks.n;
  for (let i = 0; i < 20; i++) {
    connectivity.report(false, told);
    connectivity.release(told);
    await secs(0.5);
  }
  eq('D: others’ reports taken back don’t make it ask sooner', serverAsks.n - before <= 1, true);
  outage(false);
  eq('D: the server back – sent without the user', await within(() => has(pid, 'D-výpadek', 'D-návrat'), 90), true);
  eq('D: … and no more offline', statusText().includes('offline'), false);
  await done('D');
}

// ---- signed out, another account
{
  const pid = await cut('E');
  signIn(null);
  open = newProject();
  ctrl.noteLoaded(open);
  await secs(70);
  eq('E: signed out – nobody’s report is left', connectivity.online, true);
  signIn(OTHER);
  outage(false);
  const own = shared();
  await go(ctrl.openCloud(own));
  await type('E-druhý');
  eq('E: another account connects and sends its own', await within(() => has(own, 'E-druhý'), 10), true);
  await secs(60);
  eq('E: … never the first one’s', has(pid, 'E-výpadek'), false);
  await another();
  signIn(null);
  signIn(ME);
  await go(ctrl.openCloud(pid));
  eq('E: signed in again and returned to: sent', await within(() => has(pid, 'E-výpadek'), 10), true);
  await done('E');
}

// ---- the access lost while offline: the others don't wait half an hour for it
{
  const pid = await cut('F');
  await go(priv.session!.accessChanged(new NoAccessError()));
  await save('F-disk');
  eq('F: no access – a Drive save goes', await within(() => drive.sent.includes('F-disk'), 10), true);
  outage(false);
  eq('F: the access back – connected again and sent', await within(() => has(pid, 'F-výpadek'), 90), true);
  await done('F');
}

// ---- edits of a window closed meanwhile, the project open in this one too
{
  const pid = await cut('G');
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, state);
  const sv = Y.encodeStateVector(e.doc);
  const p = e.read(newProject());
  e.pushBlocks([...p.blocks, { id: 'b-okno', type: 'action', text: 'G-zavřené' }]);
  await db.sync_queue.add({ kind: 'yjs', key: pid, payload: Y.encodeStateAsUpdate(e.doc, sv), timestamp: Date.now(), attempts: 0, uid: ME.uid });
  outage(false);
  eq('G: both windows’ edits go from the one left', await within(() => has(pid, 'G-výpadek', 'G-zavřené'), 60), true);
  await done('G');
}

// ---- Drive doesn't answer: the shared project is another server
{
  drive.how = 'down';
  await save('H-disk');
  await secs(5);
  eq('H: Drive reported down', connectivity.online, false);
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await type('H-text');
  eq('H: the shared project connects and sends', await within(() => has(pid, 'H-text'), 10), true);
  await another();
  eq('H: down again for Drive', await within(() => !connectivity.online, 70), true);
  await go(ctrl.openCloud(pid));
  await type('H-znovu');
  eq('H: returned to – connects and sends all the same', await within(() => has(pid, 'H-znovu'), 10), true);
  await secs(120);
  const tries = drive.tries;
  await secs(600);
  const n = drive.tries - tries;
  eq('H: Drive asked about once a minute', n >= 5 && n <= 14 ? 'ok' : n, 'ok');
  drive.how = 'ok';
  eq('H: Drive back – saved', await within(() => drive.sent.includes('H-disk'), 70), true);
  await done('H');
}

// ---- the write on its way finds the server down, not the listeners: the outbox reports it
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  let writes = 0;
  commitHook.fn = (_n, paths) => (paths.some((p) => p.includes('/updates/')) ? (writes++, 'network') : 'ok');
  await type('K-výpadek');
  eq('K: reported down by the outbox, asked again with gaps', await within(() => !connectivity.online, 10), true);
  await secs(300);
  eq('K: … about once a minute at the end', writes >= 6 && writes <= 12 ? 'ok' : writes, 'ok');
  await another();
  eq('K: the project closed – taken back', await within(() => connectivity.online, 70), true);
  writes = 0;
  await secs(300);
  eq('K: … nothing asked', writes, 0);
  commitHook.fn = null;
  await go(ctrl.openCloud(pid));
  eq('K: returned to – sent at once', await within(() => has(pid, 'K-výpadek'), 10), true);
  await done('K');
}

// ---- Drive fails once for the network, once by itself: a report taken back never makes the gaps short again
{
  drive.how = 'mixed';
  drive.tries = 0;
  await save('L-disk');
  await secs(600);
  eq('L: the gaps grow to a minute', drive.tries >= 10 && drive.tries <= 16 ? 'ok' : drive.tries, 'ok');
  drive.how = 'ok';
  eq('L: Drive back – saved', await within(() => drive.sent.includes('L-disk'), 70), true);
  await done('L');
}

// ---- the outbox can't be read just when it should ask again: it asks a while later
{
  drive.how = 'down';
  await save('M-disk');
  await secs(1);
  eq('M: down', connectivity.online, false);
  const table = db.sync_queue as unknown as { orderBy: unknown };
  const real = table.orderBy;
  let failed = 0;
  table.orderBy = () => {
    failed++;
    table.orderBy = real;
    throw new Error('IndexedDB');
  };
  drive.how = 'ok';
  eq('M: one failed reading – still sent by itself', [await within(() => drive.sent.includes('M-disk'), 20), failed], [true, 1]);
  await done('M');
}

// ---- edits of two shared projects wait: the open one waits for the server, the closed one for being opened
{
  const first = await cut('N');
  await another();
  outage(false);
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  outage(true);
  await secs(40);
  await another();
  await secs(70);
  await go(ctrl.openCloud(pid));
  await type('N-druhý');
  await secs(20);
  eq('N: both wait', queue.waitingFor.map((w) => w.key).sort(), [first, pid].sort());
  outage(false);
  eq('N: the open one’s go by themselves', await within(() => has(pid, 'N-druhý'), 90), true);
  await another();
  await go(ctrl.openCloud(first));
  eq('N: the other’s when it is opened', await within(() => has(first, 'N-výpadek'), 10), true);
  await done('N');
}

// ---- the listeners end while the server doesn't answer: nobody of the closed ones is left to say it down
{
  const pid = await cut('O');
  await go(priv.session!.listenAgain());
  await save('O-disk');
  eq('O: connecting again in vain – a Drive save goes', await within(() => drive.sent.includes('O-disk'), 10), true);
  outage(false);
  eq('O: the server back – sent', await within(() => has(pid, 'O-výpadek'), 90), true);
  await done('O');
}

// ---- an own shared project: left offline, it isn't opened again under the user's hands
{
  const pid = shared(ME.uid);
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, state);
  open = { ...e.read(newProject()), share: { pid, owner: ME.uid } };
  ctrl.noteLoaded(open);
  await cut('P', pid, true);
  const file = open;
  eq('P: opened as the own one', [file.share?.pid, ctrl.info?.role], [pid, 'owner']);
  const real = ctrl.openCloud;
  let opened = 0;
  ctrl.openCloud = (...a) => (opened++, real.apply(ctrl, a));
  await go(ctrl.leaveForSwitch());
  open = newProject([{ id: 'x1', type: 'scene', text: 'INT. JINDE - DEN' }]);
  ctrl.noteLoaded(open);
  await secs(70);
  eq('P: own project left – taken back, never opened again by itself', [connectivity.online, opened], [true, 0]);
  outage(false);
  open = file;
  ctrl.noteLoaded(open);
  // Its live copy isn't open: joined when a server answered, not for a report only taken back.
  ctrl.openCloud = async () => (opened++, true);
  connectivity.report(false, file);
  connectivity.release(file);
  const guessed = opened;
  connectivity.report(true);
  eq('P: not live – joined by itself once a server answers only', [guessed, opened], [0, 1]);
  ctrl.openCloud = real;
  await go(ctrl.openCloud(pid, true));
  eq('P: returned to – sent at once', await within(() => has(pid, 'P-výpadek'), 10), true);
  await done('P');
}

// ---- two Drive saves fail, one is given up: the other still says it down; the network back is tried at once
{
  drive.how = 'down';
  await save('R-jeden');
  await save('R-druhý');
  await secs(130);
  eq('R: down', connectivity.online, false);
  await syncQueue.discard('drive-save', 'R-jeden');
  const seen = new Set<boolean>();
  const off = connectivity.onChange('drive', (on) => seen.add(on));
  await secs(150);
  off();
  eq('R: one of them gone – still down for the other', [connectivity.online, [...seen]], [false, []]);
  const tries = drive.tries;
  await within(() => drive.tries > tries, 70); // just tried: the next one would be in a minute
  network(false);
  await secs(1);
  drive.how = 'ok';
  network(true);
  eq('R: the network back – saved at once', await within(() => drive.sent.includes('R-druhý'), 5), true);
  await done('R');
}

// ---- it failed here, then another window delivers it: nothing new is known, still down
{
  let held = false;
  const locks = { request: async (_n: string, _o: unknown, cb: (l: unknown) => unknown) => cb(held ? null : {}), query: async () => ({}) };
  const q = new SyncQueue({ locks, busyMs: () => 1_000 });
  let tries = 0;
  q.register('drive-version', async (items) => {
    if (items[0].key !== 'S-okno') throw new NotReady('Jiná zkouška'); // this queue goes on living
    if (++tries === 1) throw new Error('error sending request');
  }, { exclusive: true });
  await db.sync_queue.add({ kind: 'drive-version', key: 'S-okno', payload: 'x', timestamp: Date.now(), attempts: 0, uid: ME.uid });
  await go(q.flush());
  eq('S: down', [tries, connectivity.online], [1, false]);
  held = true;
  const seen: boolean[] = [];
  const off = connectivity.onChange('drive', (on) => seen.push(on));
  await secs(20);
  off();
  eq('S: the other window delivers – still down', [tries, seen], [1, []]);
  held = false;
  eq('S: … free again: delivered', [await within(() => connectivity.online, 5), tries], [true, 2]);
  await done('S');
}

// ---- two targets failed; one is refused by its server while the other fails again and then has nobody to send it
{
  const q = new SyncQueue({ locks: null, busyMs: () => 1_000 });
  let step = 0;
  let tries = 0;
  let answered!: () => void;
  const slow = new Promise<void>((r) => (answered = r));
  let others = 0;
  q.register('drive-version', async (items) => {
    if (!items[0].key.startsWith('T-')) throw new NotReady('Jiná zkouška');
    if (items[0].key === 'T-odmítnutý') {
      tries++;
      if (!step) throw new Error('error sending request');
      await slow;
      throw new Refused('Disk je plný.', 30 * 60_000, 'plný Disk');
    }
    others++;
    if (step < 2) throw new Error('error sending request');
    throw new NotReady('Jinde');
  });
  for (const key of ['T-odmítnutý', 'T-jiný']) await db.sync_queue.add({ kind: 'drive-version', key, payload: 'x', timestamp: Date.now(), attempts: 0, uid: ME.uid });
  await go(q.flush());
  eq('T: both failed – down', [tries, others, connectivity.online], [1, 1, false]);
  step = 1;
  eq('T: one on its way, the other failed again', [await within(() => tries === 2 && others >= 2, 10), connectivity.online], [true, false]);
  answered();
  await secs(3);
  step = 2;
  others = 0;
  eq('T: nobody asks for half an hour – not said to be down', await within(() => connectivity.online, 70), true);
  await secs(120);
  eq('T: … the refused one waits its time, both kept', [connectivity.online, tries, others > 0, await db.sync_queue.where('key').startsWith('T-').count()], [true, 2, true, 2]);
  await q.discard('drive-version', 'T-odmítnutý');
  await q.discard('drive-version', 'T-jiný');
  await done('T');
}

// ---- a report another answer took back at once is forgotten: it never holds back taking back a later one
{
  const q = new SyncQueue({ locks: null, busyMs: () => 1_000 });
  let first = 0;
  let parts = 0;
  q.register('drive-version', async (items) => {
    if (!items[0].key.startsWith('V-')) throw new NotReady('Jiná zkouška');
    if (items[0].key === 'V-první') {
      if (++first === 1) throw new Error('error sending request');
      return;
    }
    if (++parts > 2) return;
    throw new Error(parts === 1 ? 'error sending request' : 'Google Disk: 503'); // two accounts' parts of one file
  });
  // Another server answers in the very moment the first one fails.
  const off = connectivity.onChange('drive', (on) => {
    if (on) return;
    off();
    connectivity.report(true);
  });
  const add = (key: string, uid: string) => db.sync_queue.add({ kind: 'drive-version', key, payload: 'x', timestamp: Date.now(), attempts: 0, uid });
  await add('V-první', ME.uid);
  await go(q.flush());
  eq('V: failed, another server answered', [first, connectivity.online], [1, true]);
  await add('V-druhý', ME.uid);
  await add('V-druhý', OTHER.uid);
  // Woken without flush(): the first one waits for its time.
  q.register('yjs', async () => {
    throw new NotReady('Jiná zkouška');
  });
  eq('V: a file of two accounts: no network, then an answer', [await within(() => parts === 2, 1), first], [true, 1]);
  eq('V: all goes by itself', await within(() => connectivity.online && first >= 2 && parts >= 4, 70), true);
  eq('V: … delivered', await db.sync_queue.where('key').startsWith('V-').count(), 0);
  await done('V');
}

// ---- one file, changes of two accounts: the other account's wait for it, this one's failed – down all the same
{
  drive.how = 'down';
  await save('U-společný');
  await syncQueue.enqueue('drive-save', 'U-společný', 'y', false, OTHER.uid);
  await secs(1);
  const seen: boolean[] = [];
  await until(() => !connectivity.online, 5);
  const off = connectivity.onChange('drive', (on) => seen.push(on));
  await secs(60);
  off();
  eq('U: still down', [connectivity.online, seen], [false, []]);
  drive.how = 'ok';
  eq('U: Drive back – this account’s saved', await within(() => drive.sent.includes('U-společný'), 70), true);
  await syncQueue.discard('drive-save', 'U-společný');
  await done('U');
}

// ---- the device really disconnected: nothing is asked, its return is used at once
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  network(false);
  outage(true);
  await type('I-bez sítě');
  await another();
  await go(ctrl.openCloud(pid));
  const asked = serverAsks.n;
  await secs(600);
  eq('I: no network – offline, not asked', [connectivity.online, serverAsks.n - asked], [false, 0]);
  outage(false);
  network(true);
  eq('I: the network back – sent at once', await within(() => has(pid, 'I-bez sítě'), 10), true);
  await done('I');
}

// ---- the daily limit (D-233) is no lost connection
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  let writes = 0;
  commitHook.fn = (_n, paths) => (paths.some((p) => p.includes('/updates/')) ? (writes++, 'quota') : 'ok');
  await type('J-limit');
  await secs(5);
  const refused = () => syncQueue.refusedAs('yjs', pid);
  eq('J: the limit is said, online', [refused(), connectivity.online], ['resource-exhausted', true]);
  writes = 0;
  await secs(600);
  eq('J: … not tried before its half hour', [writes, refused()], [0, 'resource-exhausted']);
  commitHook.fn = null;
  syncQueue.limitOver();
  eq('J: over – sent', await within(() => has(pid, 'J-limit'), 10), true);
  await done('J');
}

// ---- #682 (1): each service by itself – only Firebase doesn't answer
{
  const pid = await cut('W');
  eq('W: only the sharing is said to be down, with what waits for it', [connectivity.up('drive'), connectivity.up('firebase'), /^⏸ Živé sdílení neodpovídá · \d+ změn[ay]? (čeká|čekají) na odeslání$/.test(downText(queue))], [true, false, true]);
  await save('W-disk');
  eq('W: a Drive save goes at once', await within(() => drive.sent.includes('W-disk'), 3), true);
  eq('W: … and says nothing about the sharing', [connectivity.up('firebase'), statusText().includes('offline'), has(pid, 'W-výpadek')], [false, true, false]);
  outage(false);
  eq('W: the sharing back', await within(() => has(pid, 'W-výpadek'), 60), true);
  await done('W');
}

// ---- #682 (1): only Drive doesn't answer, or never ends: the shared project's edits go at once
{
  drive.how = 'down';
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await save('X-disk');
  await secs(100); // the gaps have grown to a minute
  eq('X: only Drive is said to be down, with what waits for it', [connectivity.up('drive'), connectivity.up('firebase'), downText(queue), statusText().includes('offline')], [false, true, '⏸ Google Disk neodpovídá · 1 změna čeká na odeslání', false]);
  let worst = 0;
  for (let i = 0; i < 20; i++) {
    await type(`X-${i}`);
    worst = Math.max(worst, await until(() => has(pid, `X-${i}`), 70));
  }
  eq('X: every edit is sent at once', worst <= 1 ? 'ok' : worst, 'ok');
  eq('X: … Drive still down', [connectivity.up('drive'), drive.sent.includes('X-disk')], [false, false]);
  eq('X: … and why, though the sharing goes', queue.lastError?.startsWith('Nepodařilo se spojit'), true);
  drive.how = 'hang';
  for (let i = 0; i < 6; i++) await save(`X-visí-${i}`);
  await secs(70);
  eq('X: Drive saves that never end', drive.held.length >= 4, true);
  await type('X-vedle');
  eq('X: … don’t hold up the sharing', await within(() => has(pid, 'X-vedle'), 2), true);
  drive.how = 'ok';
  for (const end of drive.held.splice(0)) end();
  eq('X: Drive back – all saved', await within(() => ['X-disk', 'X-visí-0', 'X-visí-5'].every((k) => drive.sent.includes(k)), 70), true);
  await done('X');
}

// ---- #682 (1): the device without a network: both wait, both go at once after its return
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  network(false);
  outage(true);
  await type('Y-text');
  await save('Y-disk');
  const tries = drive.tries;
  await secs(300);
  eq('Y: no network – offline, nothing tried', [drive.tries - tries, /^⏸ Offline · \d+ změn[ay]? (čeká|čekají) na odeslání$/.test(downText(queue))], [0, true]);
  outage(false);
  network(true);
  eq('Y: back – both at once', await within(() => drive.sent.includes('Y-disk') && has(pid, 'Y-text'), 5), true);
  await done('Y');
}

// ---- #682 (5): a colleague's project with edits not sent yet, the page loaded again: what the status bar and the sharing say
{
  const pid = await cut('AM');
  const kept = open;
  await go(ctrl.leaveForSwitch());
  // Shown from the backup, the project to join known – as main.ts does at the start.
  open = { ...kept, share: undefined };
  ctrl.noteLoaded(open);
  let readOnly = true; // the text from the backup, until its session is opened
  const setReadOnly = host.setReadOnly;
  (host as { setReadOnly(on: boolean): void }).setReadOnly = (on) => void (readOnly = on);
  outage(false);
  cachedFirst.ms = 800;
  const bar: string[] = [];
  const line: string[] = [];
  const look = () => {
    if (queue.down.length) bar.push(downText(queue));
    else if (queue.waiting) bar.push(waitingText(queue, [ctrl.info?.pid, open.share?.pid, null], !readOnly, ctrl.connectingPid));
    if (statusText().includes('synchronizováno') && !document.getElementById('cloud-status')!.hidden && !has(pid, 'AM-výpadek')) line.push(statusText());
  };
  await within(() => queue.waiting > 0, 70);
  eq('AM: not being opened: it waits for that', waitingText(queue, [null], false, ctrl.connectingPid), `⏸ ${queue.waiting === 1 ? '1 změna' : `${queue.waiting} změny`} v jiném projektu „${ctrl.info ? '' : queue.waitingFor[0].title}“ ${queue.waiting === 1 ? 'čeká – odešle' : 'čekají – odešlou'} se, až ho otevřete s právem úprav`);
  const off = syncQueue.subscribe(look);
  bar.length = 0;
  const render = (ctrl as unknown as { renderStatus(): void }).renderStatus;
  (ctrl as unknown as { renderStatus(): void }).renderStatus = () => (render.call(ctrl), look());
  ctrl.pendingShared = pid;
  eq('AM: the bar is told at once', bar.length > 0, true);
  await secs(6); // the queue looks again meanwhile
  await go(ctrl.reconnect());
  const sent = await within(() => (look(), has(pid, 'AM-výpadek')), 20);
  await secs(5);
  off();
  host.setReadOnly = setReadOnly;
  delete (ctrl as unknown as { renderStatus?: () => void }).renderStatus;
  cachedFirst.ms = 0;
  eq('AM: … only that it waits for the connection, never another project nor offline', [sent, [...new Set(bar)].filter((t) => !/^⏸ \d+ změn[ay]? (čeká|čekají) – odešl(e|ou) se, až se sdílený projekt připojí$/.test(t))], [true, []]);
  eq('AM: never „synchronizováno“ before the edits are sent', line, []);
  eq('AM: … then it is', [statusText().includes('synchronizováno'), ctrl.connectingPid], [true, null]);
  await done('AM');
}

// ---- the first documents come from the device's cache and the server's answer never does: an outage after all
{
  const pid = shared();
  cachedFirst.ms = 600_000;
  await go(ctrl.openCloud(pid));
  await secs(1);
  eq('AO: not known yet', connectivity.up('firebase'), true);
  await secs(5);
  eq('AO: said to be offline', [connectivity.up('firebase'), statusText().includes('offline')], [false, true]);
  await another();
  // … or its answer is that the listening ends: that is no outage.
  await go(ctrl.openCloud(pid));
  await secs(1);
  failListeners('internal');
  await secs(5);
  eq('AO: an error is not an outage', [connectivity.up('firebase'), statusText().includes('chyba')], [true, true]);
  cachedFirst.ms = 0;
  outage(false);
  await done('AO');
}

// ---- #682 (4): long without a network, then the first try fails: the next one comes from the shortest gap
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  await another();
  network(false);
  outage(true);
  await go(ctrl.openCloud(pid));
  await type('AJ-text');
  await secs(600);
  network(true);
  await secs(5);
  outage(false);
  eq('AJ: the network only just back – connected in a few seconds', await within(() => has(pid, 'AJ-text'), 12), true);
  await done('AJ');
}

// ---- #682 (4): typing all the time while only Drive doesn't answer: its gaps grow all the same
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  drive.how = 'down';
  drive.at.length = 0;
  for (let i = 0; i < 300; i++) {
    await save('Z-disk');
    await type(`Z-${i}`);
    // The sharing's own connection coming and going says nothing about Drive.
    if (i % 20 === 19) connectivity.report(false, drive, 'firebase'), connectivity.report(true, drive, 'firebase');
  }
  const gaps = drive.at.slice(1).map((t, i) => Math.round((t - drive.at[i]) / 1000));
  eq('Z: the gaps grow to a minute, typing never makes them shorter', [gaps.every((g, i) => !i || g + 1 >= gaps[i - 1]), gaps[0] <= 3, gaps.at(-1)! >= 58, gaps.length <= 9 ? 'ok' : gaps], [true, true, true, 'ok']);
  eq('Z: … and the typing goes', has(pid, 'Z-0', 'Z-298'), true);
  drive.how = 'ok';
  eq('Z: Drive back – saved', await within(() => drive.sent.includes('Z-disk'), 70), true);
  // After a success and after the network's return the gaps start again from the shortest.
  drive.how = 'down';
  drive.at.length = 0;
  await save('Z-disk');
  await secs(4);
  eq('Z: after a success from the shortest gap', drive.at.length, 2);
  await secs(200);
  network(false);
  await secs(1);
  drive.at.length = 0;
  network(true);
  await secs(4);
  eq('Z: after the network’s return at once, then from the shortest gap', drive.at.length, 2);
  drive.how = 'ok';
  drive.sent.length = 0;
  await within(() => drive.sent.includes('Z-disk'), 70);
  await done('Z');
}

// ---- #682 (1): both services fail for the outbox itself: each has its own reason, count, refusal and end
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  // Drive answers with an error: the sharing asking to be sent now is no reason to ask Drive again.
  drive.how = 'busy';
  await save('AK-disk');
  await secs(100);
  let tries = drive.tries;
  for (let i = 0; i < 4; i++) {
    syncQueue.flushSoon('firebase');
    await secs(1);
  }
  eq('AK: the sharing’s own try doesn’t hurry Drive', drive.tries - tries <= 1, true);
  commitHook.fn = (_n, paths) => (paths.some((p) => p.includes('/updates/')) ? 'network' : 'ok');
  await type('AK-text');
  await within(() => !connectivity.up('firebase'), 10);
  await secs(20);
  eq('AK: only the sharing is down: its reason, its count', [connectivity.up('drive'), queue.pendingOf, queue.lastError?.startsWith('Nepodařilo se spojit') || queue.lastError?.startsWith('Server sdílených')], [true, { firebase: 1, drive: 1 }, true]);
  drive.how = 'down';
  await within(() => !connectivity.up('drive'), 70);
  eq('AK: both down', downText(queue), '⏸ Offline · 2 změny čekají na odeslání');
  // The sharing answers for a moment, then fails again; then nothing is left for Drive: only its report is taken back.
  connectivity.report(true, drive, 'firebase');
  await within(() => !connectivity.up('firebase'), 70);
  await syncQueue.discard('drive-save', 'AK-disk');
  eq('AK: nothing left for Drive – not said to be down, the sharing still is', [await within(() => connectivity.up('drive'), 70), connectivity.up('firebase')], [true, false]);
  // Drive refuses one file and doesn't answer for another; the sharing refuses for its limit: that is what is said.
  drive.how = 'down';
  await save('AK-plný');
  await secs(1);
  eq('AK: refused by Drive', queue.refused?.key, 'AK-plný');
  await save('AK-druhý');
  await within(() => !connectivity.up('drive'), 10);
  commitHook.fn = (_n, paths) => (paths.some((p) => p.includes('/updates/')) ? 'quota' : 'ok');
  await within(() => !!syncQueue.refusedAs('yjs', pid), 70);
  eq('AK: Drive down, the sharing refused: the refusal of the one that answers', [queue.down, queue.refused?.kind], [['drive'], 'yjs']);
  drive.how = 'ok';
  commitHook.fn = null;
  syncQueue.limitOver();
  await syncQueue.discard('drive-save', 'AK-plný');
  eq('AK: all goes', await within(() => drive.sent.includes('AK-druhý') && has(pid, 'AK-text'), 70), true);
  // A failed save given up: its reason is over with it.
  drive.how = 'busy';
  await save('AK-vzdaný');
  await secs(1);
  const why = queue.lastError;
  await syncQueue.discard('drive-save', 'AK-vzdaný');
  await secs(1);
  eq('AK: a save given up leaves no reason', [why, queue.lastError], ['Google Disk: 503', null]);
  drive.how = 'ok';
  await done('AK');
}

// ---- #682 (2): another window wrote and left at once – this one, idle, sends it
{
  const pid = shared();
  await go(ctrl.openCloud(pid));
  await secs(5);
  said.length = 0;
  await type('AA-moje');
  eq('AA: the other windows are told of this one’s edits', said.map((m) => [m.what, m.pid, m.uid]), [['wrote', pid, ME.uid]]);
  await secs(5);
  const e = new SyncEngine();
  Y.applyUpdate(e.doc, state);
  const p = e.read(newProject());
  e.pushBlocks([...p.blocks, { id: 'b-jiné', type: 'action', text: 'AA-jiné' }]);
  const row = { kind: 'yjs' as const, key: pid, payload: Y.encodeStateAsUpdate(e.doc, Y.encodeStateVectorFromUpdate(state)), timestamp: Date.now(), attempts: 0, uid: ME.uid };
  let leave!: () => void;
  void lockHub.client('jiné').request(lockName.live(ME.uid, pid, 'jiné'), {}, () => new Promise<void>((r) => (leave = r)));
  await db.sync_queue.add(row);
  hear({ t: 'edits', what: 'wrote', pid, uid: ME.uid, win: 'jiné' });
  await secs(30);
  eq('AA: written there, connected there: left to it', has(pid, 'AA-jiné'), false);
  leave();
  hear({ t: 'edits', what: 'left', pid, uid: ME.uid, win: 'jiné' });
  eq('AA: it left – sent from here within a few seconds', await within(() => has(pid, 'AA-jiné'), 5), true);
  eq('AA: … and shown here', open.blocks.some((b) => b.text === 'AA-jiné'), true);
  said.length = 0;
  await another();
  eq('AA: leaving is told', said.map((m) => [m.what, m.pid]), [['left', pid]]);
  await done('AA');
}

// ---- #682 (3): an own shared project this device has no copy of, opened during an outage
{
  const own = (pid: string): Project => {
    const e = new SyncEngine();
    Y.applyUpdate(e.doc, state);
    return { ...e.read(newProject()), share: { pid, owner: ME.uid } };
  };
  const start = async (p: Project) => {
    open = p;
    ctrl.noteLoaded(p);
    alerts.length = 0;
    return go(ctrl.openCloud(p.share!.pid, true));
  };
  const real = ctrl.openCloud;
  let tries: number[] = [];
  ctrl.openCloud = (...a) => (tries.push(clock.now()), real.apply(ctrl, a));
  const shown = () => (document.getElementById('cloud-status')!.hidden ? '' : statusText());
  const WAITS = '👥 Sdíleno živě · offline – připojí se samo, až server odpoví';

  outage(true);
  const pid = shared(ME.uid);
  eq('AB: not opened, said once', [await start(own(pid)), alerts.length, shown()], [false, 1, WAITS]);
  tries = [];
  await type('AB-psané');
  await secs(600);
  eq('AB: tried again with gaps up to a minute, without another message', [tries.length >= 10 && tries.length <= 15 ? 'ok' : tries.length, alerts.length, shown()], ['ok', 1, WAITS]);
  outage(false);
  eq('AB: the server back – connected by itself, the edits sent', [await within(() => ctrl.active && has(pid, 'AB-psané'), 70), shown().includes('offline')], [true, false]);
  tries = [];
  await secs(300);
  eq('AB: … not opened again', tries.length, 0);
  await done('AB');

  // Another project opened meanwhile, another account: it is not waited for any more.
  outage(true);
  await start(own(shared(ME.uid)));
  await another();
  eq('AC: another project – not said at once', shown(), '');
  tries = [];
  let asked = serverAsks.n + serverAsks.vain;
  await secs(300);
  eq('AC: another project – nobody asks, nothing said', [tries.length, serverAsks.n + serverAsks.vain - asked, shown()], [0, 0, '']);
  await start(own(shared(ME.uid)));
  signIn(null);
  eq('AC: signed out – not said at once', shown(), '');
  tries = [];
  asked = serverAsks.n + serverAsks.vain;
  await secs(300);
  eq('AC: signed out – the same', [tries.length, serverAsks.n + serverAsks.vain - asked, shown()], [0, 0, '']);
  open = newProject();
  ctrl.noteLoaded(open);
  signIn(ME);
  outage(false);
  await done('AC');

  // No network at all: nothing is asked, its return is used at once.
  network(false);
  outage(true);
  const far = shared(ME.uid);
  await start(own(far));
  eq('AD: no network – said, waiting', [alerts.length, shown()], [1, WAITS]);
  tries = [];
  await secs(300);
  eq('AD: … nothing tried', tries.length, 0);
  outage(false);
  network(true);
  eq('AD: back – connected at once', await within(() => ctrl.active, 5), true);
  await done('AD');

  // The project's info is known here, only its content isn't (the server went silent in between); Firestore's error then
  // says nothing of „offline“.
  outage(true);
  const half = shared(ME.uid);
  await putDoc({ key: shareKey(ME.uid, half), info: { info: { id: half, title: 'Film', owner: ME.uid, ownerName: 'Marie', ownerEmail: '', link: 'edit', updatedAt: 5, people: [], member: null }, role: 'owner' } });
  eq('AN: not opened, waiting', [await start(own(half)), alerts.length, shown()], [false, 1, WAITS]);
  outage(false);
  eq('AN: connected by itself', await within(() => ctrl.active && ctrl.info?.pid === half, 70), true);
  await done('AN');

  // The gaps have grown, then the network drops for a moment and the first try fails: from the shortest gap again.
  outage(true);
  const again = shared(ME.uid);
  await start(own(again));
  await secs(300);
  network(false);
  await secs(5);
  network(true);
  await secs(1);
  outage(false);
  eq('AL: the network only just back – connected in a few seconds', await within(() => ctrl.active && ctrl.info?.pid === again, 5), true);
  await done('AL');

  // Another shared project opened in vain meanwhile: the own one, still open, is waited for all the same.
  const foreign = (link = 'off') => {
    const other = shared();
    store.set(`projects/${other}`, { ...store.get(`projects/${other}`)!, link, visitors: [] });
    return other;
  };
  outage(true);
  const kept = shared(ME.uid);
  await start(own(kept));
  await secs(3);
  eq('AF: another one can’t be opened: said', [await go(ctrl.openCloud(foreign())), alerts.length, shown()], [false, 2, WAITS]);
  // Asked for by the user: always answered.
  await go(ctrl.reconnect());
  eq('AF: asked for by hand – its failure is said again', [alerts.length, shown()], [3, WAITS]);
  outage(false);
  eq('AF: the own one still connects by itself', await within(() => ctrl.active && ctrl.info?.pid === kept, 70), true);
  await done('AF');

  // The same while the own one is just being tried: its attempt is given up, not the waiting.
  outage(true);
  const midway = shared(ME.uid);
  await start(own(midway));
  outage(false);
  net.how = 'silent';
  tries = [];
  await within(() => tries.length > 0, 10);
  await secs(3);
  eq('AG: tried by itself without a word', document.body.textContent!.includes('Otevírám sdílený projekt'), false);
  const vain = ctrl.openCloud(foreign());
  await secs(1);
  answer();
  eq('AG: refused by its server', await go(vain), false);
  eq('AG: the own one connects by itself', await within(() => ctrl.active && ctrl.info?.pid === midway, 70), true);
  await done('AG');

  // Its sharing ended elsewhere meanwhile: nothing is promised any more.
  outage(true);
  const ended = shared(ME.uid);
  await start(own(ended));
  for (const k of [...store.keys()]) if (k.startsWith(`projects/${ended}`)) store.delete(k);
  outage(false);
  await secs(70);
  tries = [];
  await secs(300);
  eq('AH: the sharing ended – not waited for', [tries.length, shown()], [0, '']);
  await another();
  await done('AH');

  // Another window took over the editing.
  outage(true);
  await start(own(shared(ME.uid)));
  (host as { mayOpenOwn?: () => boolean }).mayOpenOwn = () => false;
  await go(ctrl.leave()); // (as main.ts does when it is taken over)
  eq('AI: nothing promised at once', shown(), '');
  tries = [];
  await secs(300);
  eq('AI: edited in another window – not tried from here, nothing promised', [tries.length, shown()], [0, '']);
  // … which failed after all: edited here again, connected by itself.
  delete (host as { mayOpenOwn?: () => boolean }).mayOpenOwn;
  outage(false);
  eq('AI: the handover failed – connected by itself', await within(() => ctrl.active, 70), true);
  await done('AI');

  // The server refuses it (no outage): said, not tried again.
  const gone = shared(ME.uid);
  store.set(`projects/${gone}`, { ...store.get(`projects/${gone}`)!, owner: 'uX', link: 'off', visitors: [] });
  await start(own(gone));
  tries = [];
  await secs(300);
  eq('AE: refused by the server – not tried again, not said to be offline', [tries.length, shown().includes('offline')], [0, false]);
  await another();
  ctrl.openCloud = real;
  await done('AE');
}

// ---- the reports themselves
{
  const told: string[] = [];
  const off = connectivity.onChange('firebase', (on, sure) => told.push(`${on}${sure ? '' : '?'}`));
  const [a, b] = [{}, {}];
  connectivity.report(false, a);
  connectivity.report(false, b);
  connectivity.release(a);
  eq('two report it down: one taken back is not enough', [connectivity.online, connectivity.mayAsk], [false, true]);
  connectivity.release(b);
  connectivity.release(b);
  connectivity.report(true);
  connectivity.report(true);
  eq('taken back = unknown, told as such; the first answer is told too', told, ['false', 'true?', 'true']);
  connectivity.report(false);
  eq('the whole device: nobody asks', connectivity.mayAsk, false);
  connectivity.report(true);
  off();
  const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? src(`${dir}/${f.name}`) : f.name.endsWith('.ts') ? [`${dir}/${f.name}`] : []));
  const reports = src('src').filter((f) => f !== 'src/local/connectivity.ts').flatMap((f) => readFileSync(f, 'utf8').match(/connectivity\.report\(.*/g) ?? []);
  eq('the app always says which service answered or not, and who asks again', [reports.length > 0, reports.filter((l) => !/^connectivity\.report\([^,]+, this, (service|'firebase')\);$/.test(l.trimEnd()))], [true, []]);
  // One service says nothing about the other (#682).
  const each: string[] = [];
  const offs = (['drive', 'firebase'] as const).map((k) => connectivity.onChange(k, (on, sure) => each.push(`${k} ${on}${sure ? '' : '?'}`)));
  const now = () => [connectivity.up('drive'), connectivity.up('firebase'), connectivity.online, connectivity.mayAsk];
  connectivity.report(false, a, 'drive');
  eq('Drive down: Firebase is not', now(), [false, true, false, true]);
  connectivity.report(true, b, 'firebase');
  connectivity.release(a, 'firebase');
  eq('… an answer of Firebase or its report taken back changes nothing about Drive', now(), [false, true, false, true]);
  connectivity.report(false, a, 'firebase');
  connectivity.report(true, b, 'drive');
  eq('Drive answers: Firebase still down', now(), [true, false, false, true]);
  connectivity.release(a);
  eq('… each told only of itself', each, ['drive false', 'firebase false', 'drive true', 'firebase true?']);
  connectivity.report(false);
  connectivity.report(true, b, 'drive');
  eq('an answer of one: the device has its network', now(), [true, true, true, true]);
  for (const o of offs) o();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
