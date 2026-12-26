// #675 (D-239): the server doesn't answer for a while though the device keeps its network (no `online` event ever
// comes). Whatever is done with the shared project meanwhile, the edits go as soon as the server is back – and nobody
// asks when there is nothing to wait for. The real CloudController, session and outbox over the in-memory Firestore; the
// suite moves the clock itself (./clock).
import './dom-setup';
import { readdirSync, readFileSync } from 'node:fs';
import { startClock } from './clock';
import 'fake-indexeddb/auto';
import * as Y from 'yjs';
import { auth, bytes, commitHook, outage, rules, serverAsks, store } from './fakes/firebase';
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

const { connectivity } = await import('../src/local/connectivity');
const { db } = await import('../src/local/db');
const { syncQueue, SyncQueue, NotReady, Refused } = await import('../src/local/syncqueue');
const { SyncEngine } = await import('../src/cloud/engine');
const { NoAccessError } = await import('../src/cloud/transport');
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
const drive = { how: 'ok' as 'ok' | 'down' | 'mixed', sent: [] as string[], tries: 0 };
syncQueue.register('drive-save', async (items) => {
  if (items[0].uid !== auth.uid) throw new NotReady('Jiný účet');
  drive.tries++;
  if (drive.how === 'down' || (drive.how === 'mixed' && drive.tries % 2)) throw new Error('error sending request');
  if (drive.how === 'mixed') throw new Error('Google Disk: 503');
  drive.sent.push(items[0].key);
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
  eq('D: … and the edits wait for the connection', await within(() => ctrl.waitsForServer(queue), 6), true);
  await type('D-návrat');
  await secs(120);
  eq('D: said to wait for the connection, not for the project to be opened', [ctrl.waitsForServer(queue), statusText().includes('offline')], [true, true]);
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
  eq('D: … and no more said to wait', ctrl.waitsForServer(queue), false);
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
  eq('N: only the closed one’s wait – it is to be opened', [queue.waiting > 0, ctrl.waitsForServer(queue)], [true, false]);
  await another();
  await secs(70);
  await go(ctrl.openCloud(pid));
  await type('N-druhý');
  await secs(20);
  eq('N: the open one’s too – no connection is what it waits for', [queue.waitingFor.length, ctrl.waitsForServer(queue)], [2, true]);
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

// ---- the right to edit taken away while its edits wait: the server answers, no connection is what they wait for
{
  const pid = await cut('Q');
  await another();
  outage(false);
  store.set(`projects/${pid}`, { ...store.get(`projects/${pid}`)!, link: 'view' });
  await go(ctrl.openCloud(pid));
  await secs(20);
  eq('Q: read only – not said to wait for the server', [queue.waitingFor.map((w) => w.key), ctrl.waitsForServer(queue)], [[pid], false]);
  await another();
  await syncQueue.discard('yjs', pid);
  await done('Q');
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
  const off = connectivity.onChange((on) => seen.add(on));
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
  const off = connectivity.onChange((on) => seen.push(on));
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
  const off = connectivity.onChange((on) => {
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
  const off = connectivity.onChange((on) => seen.push(on));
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

// ---- the reports themselves
{
  const told: string[] = [];
  const off = connectivity.onChange((on, sure) => told.push(`${on}${sure ? '' : '?'}`));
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
  const nobody = src('src').filter((f) => f !== 'src/local/connectivity.ts' && /connectivity\.report\((?!true\))[^,()]*\)/.test(readFileSync(f, 'utf8')));
  eq('the app never reports a server down without saying who asks again', nobody, []);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
