// Project lock between windows (#48, D-070, D-071): a Google Drive project is edited by ONE window;
// another window with the same project is read-only and writes nothing (device copy, base, outbox),
// the outbox of a project is delivered only by the window that edits it (a leftover of a window that
// is gone by any window), taking over is negotiated (the holder saves first) and forced only when the
// user confirms it (#53: the lock stolen, a new lock generation refuses every write of the old holder).
//
// Several "windows" = ProjectStore + its own SyncQueue + its own lock client over ONE fake IndexedDB,
// in-memory Web Locks and BroadcastChannel (tests/fakes/locks.ts) and a fake Drive (no network).
// The outbox is driven by hand (`deliver`) – the queues stay offline so nothing runs on its own.
import './offline-setup';
import { newProject, normalizeProject, Project } from '../src/types';
import { FakeBusHub, FakeLockHub, lateAnswers } from './fakes/locks';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const dialogs: string[] = [];
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: { message?: string }) {
    if (cmd === 'plugin:dialog|message') return void dialogs.push(String(args.message));
    throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
  },
};
let network = 0;
globalThis.fetch = (() => {
  network++;
  return Promise.reject(new Error('síť je v testu zakázaná'));
}) as typeof fetch;

const { connectivity } = await import('../src/local/connectivity');
const { db, getDoc, putDoc } = await import('../src/local/db');
// Drive rows and saves are an account's (D-080): the tests run signed in as a test account.
(await import('../src/local/db')).setCurrentAccount('uT');
const { NotReady, SyncQueue } = await import('../src/local/syncqueue');
const { IoBusy, localLockKey, lockApiFrom, lockName, NO_ANSWER, NO_GEN, ProjectLocks, TAKEN } = await import('../src/local/projectlock');
const { driveHas, ProjectStore, StaleOpen } = await import('../src/store');
type DriveIO = import('../src/store').DriveIO;
type QueueItem = import('../src/local/db').QueueItem;
type LockTimes = import('../src/local/projectlock').LockTimes;
connectivity.report(false); // no queue delivers on its own – `deliver` does it by hand

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Until a state is reached (a step waits for what it needs, never for a fixed time – a loaded machine is slow). */
async function until(what: string, cond: () => boolean | Promise<boolean>) {
  const end = Date.now() + 20_000;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error(`never reached: ${what}`);
    await wait(1);
  }
}
/**
 * Everything already started that runs on promises alone has run (a macrotask comes after all microtasks) –
 * for a check that something did NOT happen when nothing is left that could make it happen later.
 */
const drained = () => new Promise<void>((r) => setImmediate(r));
/** A delivery in the middle of its upload (it holds the project's io lock). */
function nextUpload(): Promise<void> {
  return new Promise<void>((r) => (atUpload = () => {
    atUpload = null;
    r();
  }));
}

// ------------------------------------------------------------------ fake Drive (per file)
type DFile = { content: string; version: number; uploads: { by: string; content: string }[] };
const drive = new Map<string, DFile>();
let driveOffline = false;
let uploadGate: Promise<void> | null = null;
/** Called when an upload starts (test-only: a step waits for the delivery to be in the middle, not for a fixed time). */
let atUpload: (() => void) | null = null;
/** The upload ends like gfetch after its deadline (D-082) – test-only. */
let uploadTimesOut = false;
/** Reading Drive's content waits for it (test-only: an opening runs in the middle of a delivery). */
let readGate: Promise<void> | null = null;
/** Called when reading Drive's content starts (test-only, like atUpload). */
let atRead: (() => void) | null = null;
const io = (by: string): DriveIO => ({
  version: async (id) => String(drive.get(id)!.version),
  read: async (id) => {
    atRead?.();
    if (readGate) await readGate;
    return drive.get(id)!.content;
  },
  upload: async (id, content) => {
    atUpload?.();
    if (uploadGate) await uploadGate;
    if (uploadTimesOut) throw new Error('Google Disk neodpověděl do 60 s – zkusí se to znovu.');
    const f = drive.get(id)!;
    f.content = content;
    f.version++;
    f.uploads.push({ by, content });
    return { version: String(f.version) };
  },
  open: async (id) => {
    if (driveOffline) throw new Error('offline');
    const f = drive.get(id)!;
    return { file: { name: 'Projekt.aidraft.json', modifiedTime: new Date().toISOString(), version: String(f.version) }, content: f.content, folderId: 'f' };
  },
});

const proj = (...texts: string[]): Project => {
  const p = newProject();
  p.blocks = texts.map((text, i) => ({ id: `b${i + 1}`, type: 'action', text }) as Project['blocks'][number]);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const onDrive = (id: string, p: Project) => drive.set(id, { content: JSON.stringify(p), version: 1, uploads: [] });
const texts = (c: string | undefined) => (c ? (JSON.parse(c) as Project).blocks.map((b) => b.text) : []);
const has = (c: string | undefined, t: string) => texts(c).includes(t);

// ------------------------------------------------------------------ windows
const hub = new FakeLockHub();
const bus = new FakeBusHub();
/**
 * A window's lock timers. A timer the test only waits out when a window doesn't answer (ackMs) is short only
 * in those steps (`unanswered`); everywhere else it is long, so that a loaded machine never runs it out
 * while the answer is on its way. settleMs is how long a lock that fell free must stay free before a
 * read-only window offers to continue: a window taking over must take it within that time.
 */
const TIMES: LockTimes = { ackMs: 10_000, readyMs: 10_000, acquireMs: 10_000, settleMs: 300 };
/** Asks a window that never answers (muted): the asking window's wait for the answer is short meanwhile. */
async function unanswered<T>(asking: Win, fn: () => Promise<T>): Promise<T> {
  const ack = asking.times.ackMs;
  asking.times.ackMs = 100;
  try {
    return await fn();
  } finally {
    asking.times.ackMs = ack;
  }
}
type Win = {
  id: string;
  shown: Project;
  merges: number;
  lockChanges: number;
  veto: string | null;
  /** Conflict copies kept (only a window made `withCopies`), and whether keeping one fails. */
  copies: string[];
  copyFails: boolean;
  /** Live sessions ended (host.afterHandOver – the last step of handing over and of losing the lock). */
  leaves: number;
  /** Every lock state this window showed, in order (lockChanged). */
  states: string[];
  /** … and as it was said to the user. */
  said: string[];
  /** The window's lock timers (read when used: a step may shorten one, see `unanswered`). */
  times: LockTimes;
  queue: InstanceType<typeof SyncQueue>;
  locks: InstanceType<typeof ProjectLocks>;
  store: InstanceType<typeof ProjectStore>;
};
function win(id: string, withCopies = false, api = hub.client(id)): Win {
  const w = { id, shown: newProject(), merges: 0, lockChanges: 0, veto: null, copies: [], copyFails: false, leaves: 0, states: [], said: [], times: { ...TIMES } } as unknown as Win;
  w.queue = new SyncQueue();
  w.locks = new ProjectLocks(api, bus.client(id), w.times);
  w.store = new ProjectStore(
    {
      project: () => w.shown,
      changed() {},
      setRev(rev) {
        w.shown.rev = rev;
      },
      applyMerged(_s, merged) {
        w.merges++;
        w.shown = merged;
      },
      lockChanged() {
        w.lockChanges++;
        if (w.store) w.states.push(w.store.lockState), w.said.push(w.store.lockSaid);
      },
      mergeNotice() {},
      prepareHandOver: () => w.veto,
      afterHandOver: async () => void w.leaves++,
      ...(withCopies
        ? {
            saveConflictCopy: async (p: Project) => {
              if (w.copyFails) return { error: 'plné úložiště' };
              w.copies.push(JSON.stringify(p));
              return { name: 'kopie', content: JSON.stringify(p) };
            },
          }
        : {}),
    },
    io(id),
    { locks: w.locks, queue: w.queue },
  );
  return w;
}
/** main.ts: a project opened in a window (store first, then shown). */
async function openIn(w: Win, fileId: string, still?: () => boolean) {
  const c = await w.store.openDrive(fileId, '', still);
  w.shown = normalizeProject(JSON.parse(c));
  return c;
}
function typeIn(w: Win, text: string) {
  w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'action', text } as Project['blocks'][number]] };
  w.store.changed();
}
const queued = async (fileId: string) => (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => i.kind === 'drive-save').sort((a, b) => a.seq! - b.seq!);
/** What SyncQueue.run does for one group: the handler, then the items removed. Returns the error. */
async function deliver(w: Win, fileId: string): Promise<unknown> {
  const items: QueueItem[] = await queued(fileId);
  if (!items.length) return 'empty';
  try {
    await w.store.deliverQueued(items);
    await db.sync_queue.bulkDelete(items.map((i) => i.seq!));
    return null;
  } catch (e) {
    return e;
  }
}
async function rows(fileId: string) {
  const base = await getDoc(`base:drive:uT:${fileId}`);
  return {
    cache: (await getDoc(`cache:drive:uT:${fileId}`))?.content ?? null,
    base: base?.content ?? null,
    baseVersion: base?.version ?? null,
    queue: (await queued(fileId)).map((i) => [i.seq, i.payload, i.attempts]),
  };
}
const uploads = (id: string, by?: string) => drive.get(id)!.uploads.filter((u) => !by || u.by === by);

// ==================================================================== fakes and the lock module
{
  const h = new FakeLockHub();
  const a = h.client('a');
  const b = h.client('b');
  let release!: () => void;
  void a.request('L', { ifAvailable: true }, () => new Promise<void>((r) => (release = r)));
  await until('a holds L', () => h.holder('L') === 'a');
  const got = await b.request('L', { ifAvailable: true }, (l) => l);
  eq('FL1: ifAvailable while held -> the callback gets null', got, null);
  const order: string[] = [];
  const pb = b.request('L', {}, () => void order.push('b'));
  const pc = h.client('c').request('L', {}, () => void order.push('c'));
  release();
  await Promise.all([pb, pc]);
  eq('FL2: waiting requests are granted in order (FIFO)', order, ['b', 'c']);
  void a.request('M', {}, () => new Promise(() => undefined));
  await until('a holds M', () => h.holder('M') === 'a');
  const waited = b.request('M', {}, () => 'b got M');
  h.crash('a');
  eq('FL3: a crashed tab releases its locks – the next one gets them', [await waited, h.holder('M')], ['b got M', undefined]);
  const ctrl = new AbortController();
  void h.client('d').request('N', {}, () => new Promise(() => undefined));
  await until('d holds N', () => h.holder('N') === 'd');
  const aborted = b.request('N', { signal: ctrl.signal }, () => 'no').catch((e: Error) => e.name);
  ctrl.abort();
  eq('FL4: abort while waiting -> AbortError', await aborted, 'AbortError');
}
{
  const fake = { request: async () => undefined, query: async () => ({}) };
  eq('PL1: lockApiFrom – none / no secure context / secure context', [lockApiFrom({}), lockApiFrom({ isSecureContext: false, navigator: { locks: fake } }), lockApiFrom({ isSecureContext: true, navigator: { locks: fake } }) === fake], [null, null, true]);
  eq('PL2: lock names', [lockName.edit('drive:x'), lockName.io('drive:x')], ['aidraft:edit:drive:x', 'aidraft:io:drive:x']);
  const x = new ProjectLocks(hub.client('px'), bus.client('px'));
  const y = new ProjectLocks(hub.client('py'), bus.client('py'));
  const first = await x.acquire('k');
  const again = await x.acquire('k');
  eq('PL3: taken once, taken again by the same window', [first, again, await y.acquire('k')], [true, true, false]);
  eq('PL4: heldElsewhere – own / other / nobody', [await x.heldElsewhere('k'), await y.heldElsewhere('k'), await y.heldElsewhere('k2')], [false, true, false]);
  x.release('k');
  x.release('k');
  await until('the lock released', () => hub.holder(lockName.edit('k')) === undefined);
  eq('PL5: released (twice is harmless) – nobody holds it', [hub.holder(lockName.edit('k')), await y.heldElsewhere('k')], [undefined, false]);
  await x.withIo('k', async () => {
    throw new Error('x');
  }).catch(() => undefined);
  const ioAfter = [hub.holder(lockName.io('k')), await x.withIo('k', async () => 'ran', 10_000).catch((e) => (e instanceof IoBusy ? 'blocked' : String(e)))];
  eq('PL6: an error under the io lock releases it', ioAfter, [undefined, 'ran']);
  const none = new ProjectLocks(null, null);
  eq('PL7: no Web Locks -> not supported, everything allowed', [none.supported, await none.acquire('k'), await none.heldElsewhere('k')], [false, true, false]);
}

// ==================================================================== LA (#706): the browser's answer comes late
{
  /** The browser's answers reach the window long after the waiting (250–300 ms) is over. */
  const LATE = 500;
  const edit = (id: string) => lockName.edit(`drive:${id}`);
  const slow = (id: string, ms: () => number = () => LATE) => win(id, false, lateAnswers(hub.client(id), ms));

  onDrive('dLA1', proj('LA.'));
  const a = slow('la1');
  await openIn(a, 'dLA1');
  eq('LA1: nobody has the project, the answer comes after the waiting -> opened for editing', [a.store.lockState, a.store.readOnly, hub.holder(edit('dLA1'))], ['own', false, 'la1']);
  // The other one asks while it is held: read-only, nothing taken, nothing left waiting but its watching
  const b = slow('la2');
  await openIn(b, 'dLA1');
  eq('LA2: another window really edits it -> read-only, nothing taken from it', [b.store.lockState, b.store.readOnly, b.locks.holds('drive:dLA1'), a.store.lockState, hub.holder(edit('dLA1'))], ['elsewhere', true, false, 'own', 'la1']);
  b.locks.stopWatch('drive:dLA1');

  // The request itself reaches the browser late (the page was busy before sending it)
  onDrive('dLA3', proj('LA3.'));
  const hubC = hub.client('la3');
  const c = win('la3', false, { query: () => hubC.query(), request: (n, o, cb) => wait(n === edit('dLA3') ? LATE : 0).then(() => hubC.request(n, o, cb)) });
  await openIn(c, 'dLA3');
  eq('LA3: the request reached the browser after the waiting -> opened for editing', [c.store.lockState, hub.holder(edit('dLA3'))], ['own', 'la3']);

  // Two windows at once; whichever gets its answer late, one edits and the other knows it
  for (const [n, msA, msB] of [[1, LATE, 0], [2, 0, LATE], [3, LATE, LATE + 200], [4, LATE + 200, LATE]] as const) {
    const id = `dLA4${n}`;
    onDrive(id, proj('LA4.'));
    const x = slow(`la4x${n}`, () => msA);
    const y = slow(`la4y${n}`, () => msB);
    const both: number[] = [];
    const seen = setInterval(() => both.push([x, y].filter((w) => w.locks.holds(`drive:${id}`)).length), 5);
    await Promise.all([openIn(x, id), openIn(y, id)]);
    await wait(LATE + 300); // an answer still on its way would change it now
    clearInterval(seen);
    const states = [x, y].map((w) => [w.store.lockState, w.locks.holds(`drive:${id}`), w.store.readOnly]);
    eq(`LA4.${n}: two windows at once (answers after ${msA} / ${msB} ms) -> exactly one edits, never both`, [states.map((s) => s.join()).sort(), Math.max(...both)], [['elsewhere,false,true', 'own,true,false'], 1]);
    x.locks.stopWatch(`drive:${id}`);
    y.locks.stopWatch(`drive:${id}`);
  }

  // The lock itself, for all who wait for it (a new project, renaming, a shared folder, taking the lock again)
  const raw = (id: string, times: LockTimes = {}, api = lateAnswers(hub.client(id), () => LATE)) => new ProjectLocks(api, bus.client(id), times);
  const l1 = raw('la5');
  eq('LA5: acquire with a short waiting -> held', [await l1.acquire('kLA5', 50), hub.holder(lockName.edit('kLA5'))], [true, 'la5']);
  // Let go and taken again at once: this window's own lock on its way out is nobody else's
  l1.release('kLA5');
  eq('LA6: released and taken again at once -> held', [await l1.acquire('kLA5', 50), l1.holds('kLA5')], [true, true]);
  // Taking over: the holder hands over, the answer about its lock comes late
  const l2 = raw('la7', { acquireMs: 50, ackMs: 5000 });
  eq('LA7: taken over with a late answer -> held here only', [await l2.takeOver('kLA5'), l2.holds('kLA5'), l1.holds('kLA5'), hub.holder(lockName.edit('kLA5'))], [{ ok: true }, true, false, 'la7']);
  // Its own request is on its way: nobody is asked to hand over
  const l3 = raw('la8', { acquireMs: 50, ackMs: 100 });
  const own = l3.acquire('kLA8', 50);
  eq('LA8: taking over while its own request is on its way -> held, no "doesn’t answer"', [await l3.takeOver('kLA8'), await own], [{ ok: true }, true]);

  // Only watched by a read-only window (it takes the lock for a moment): never taken for an editor
  let letGo!: () => void;
  const gate = new Promise<void>((r) => (letGo = r));
  const slowWatch = raw('la9', {}, lateAnswers(hub.client('la9'), () => gate, () => 0));
  slowWatch.watchFree('kLA9', () => undefined);
  await until('the watching window has it for a moment', () => hub.holder(lockName.edit('kLA9')) === 'la9');
  const l4 = raw('la10', {}, hub.client('la10'));
  const seen9 = [await l4.heldElsewhere('kLA9'), [...(await l4.editedElsewhere())].includes('kLA9')];
  const got9 = l4.acquire('kLA9', 20);
  await wait(60);
  letGo();
  eq('LA9: another window only learns whether it is free -> not edited elsewhere, taken once it lets go', [...seen9, await got9], [false, false, true]);
  slowWatch.stopWatch('kLA9');

  // Its own lock granted, only the answer is late: the browser says this window holds it
  const l5 = raw('la14', { lateMs: 20 }, lateAnswers(hub.client('la14'), () => LATE, () => 0));
  await l5.acquire('kLA14a', 5); // (it knows its own id from now on)
  eq('LA14: the answer about its own lock much later than the checks -> waited for', await l5.acquire('kLA14', 5), true);
  // A window that watches and doesn't run has it: nobody edits, yet it never comes – it can be forced (#53)
  const stuck = raw('la15', {}, lateAnswers(hub.client('la15'), () => new Promise<void>(() => undefined), () => 0));
  stuck.watchFree('kLA15', () => undefined);
  await until('the stuck window has it', () => hub.holder(lockName.edit('kLA15')) === 'la15');
  const l6 = raw('la16', { lateMs: 1, acquireMs: 5, ackMs: 50 }, hub.client('la16'));
  l6.setGenStore({ read: async () => null, write: async () => undefined }, () => undefined);
  eq('LA15: a window that only watches doesn’t answer -> not taken, "doesn’t answer"', [await l6.acquire('kLA15', 5), await l6.takeOver('kLA15'), l6.holds('kLA15')], [false, { ok: false, why: NO_ANSWER }, false]);
  eq('LA16: … and forced once the user confirms it', [await l6.forceTakeOver('kLA15'), l6.holds('kLA15')], [{ ok: true }, true]);

  // Forced here while an earlier request of this window still waits: that one ends too, and leaves nothing behind
  hub.client('la17h').request(lockName.edit('kLA17'), {}, () => new Promise(() => undefined)).catch(() => undefined); // (forced away)
  await until('another window holds it', () => hub.holder(lockName.edit('kLA17')) === 'la17h');
  const l7 = raw('la17', { ackMs: 10, lateMs: 5 }, hub.client('la17'));
  l7.setGenStore({ read: async () => null, write: async () => undefined }, () => undefined);
  const forced = l7.forceTakeOver('kLA17');
  await wait(0);
  const early = l7.acquire('kLA17', 200);
  const done7 = await Promise.all([forced, Promise.race([early, wait(5_000).then(() => 'never')])]);
  l7.release('kLA17');
  await wait(20);
  eq('LA17: forced while its own request waits -> both end, the lock is free once let go', [done7, hub.holder(lockName.edit('kLA17')) ?? null, hub.waiters(lockName.edit('kLA17'))], [[{ ok: true }, true], null, 0]);

  // Nothing known: as before, never both. The browser answers nothing at all -> it ends, and a late answer is let go
  const dumb = raw('la11', { lateMs: 1 }, { request: () => new Promise(() => undefined), query: () => new Promise(() => undefined) });
  const broken = raw('la12', {}, { request: () => new Promise(() => undefined), query: () => Promise.reject(new Error('x')) });
  eq('LA10: no answer to anything / the question fails -> not held', await Promise.all([dumb.acquire('kLA10', 20), broken.acquire('kLA10', 20)]), [false, false]);
  let lateCb: ((l: unknown) => unknown) | null = null;
  const old = raw('la13', {}, { request: async (n, _o, cb) => (n === lockName.edit('kLA11') ? new Promise(() => (lateCb = cb)) : cb({})), query: async () => ({ held: [{ name: lockName.edit('kLA11'), clientId: 'other', mode: 'exclusive' }] }) });
  const refused = await old.acquire('kLA11', 20);
  eq('LA11: answered "no", the lock comes after all -> let go at once', [refused, lateCb!({}) === undefined, old.holds('kLA11')], [false, true, false]);
}

// ==================================================================== LL (#52): a local file's short lock
{
  const k = localLockKey;
  eq('LL1: one file written differently -> one key (separators, case, NFC/NFD, //, ., .., \\\\?\\)', [
    k('C:\\Dok\\Scénář', 'Scénář.aidraft.json'),
    k('c:/dok//./x/../Scénář/', 'scénář.aidraft.json'),
    k('C:\\Dok\\Sc\u00e9n\u00e1\u0159', 'Sc\u0065\u0301n\u00e1\u0159.aidraft.json'),
    k('\\\\?\\C:\\Dok\\Scénář', 'Scénář.aidraft.json'),
  ].every((x, _i, a) => x === a[0]), true);
  eq('LL2: the key of a path', [k('/home/a/P', 'P.aidraft.json'), k('\\\\server\\share\\P', 'P.json'), k('\\\\?\\UNC\\server\\share\\P', 'P.json')], ['local:/home/a/p/p.aidraft.json', 'local://server/share/p/p.json', 'local://server/share/p/p.json']);
  eq('LL3: different files stay different', [k('/a/b', 'cX') !== k('/a/bc', 'X'), k('/a', 'X') !== k('/a', 'Y'), k('/a/b', 'X') !== k('/b/a', 'X')], [true, true, true]);
  eq('LL4: the io lock name of a local file', lockName.io(k('/a', 'X.json')), 'aidraft:io:local:/a/x.json');

  const x = new ProjectLocks(hub.client('lx'), bus.client('lx'));
  const y = new ProjectLocks(hub.client('ly'), bus.client('ly'));
  let release!: () => void;
  const held = x.withIo('local:/f', () => new Promise<void>((r) => (release = r)));
  await until('x holds the io lock', () => hub.holder(lockName.io('local:/f')) === 'lx');
  const t0 = Date.now();
  const busy = await y.withIo('local:/f', async () => 'ran', 60).catch((e) => e);
  eq('LL5: waiting longer than waitMs -> IoBusy, not run', [busy instanceof IoBusy, Date.now() - t0 >= 50], [true, true]);
  const later = y.withIo('local:/f', async () => 'ran', 1000);
  release();
  await held;
  eq('LL6: freed in time -> runs; a failed wait left no lock behind', [await later, hub.holder(lockName.io('local:/f'))], ['ran', undefined]);
  {
    // Left while waiting (#683): not run; once it runs, leaving changes nothing
    let free!: () => void;
    const holding = x.withIo('local:/left', () => new Promise<void>((r) => (free = r)));
    await wait(0);
    const gone = new AbortController();
    let ran = 0;
    const waiting = y.withIo('local:/left', async () => void ran++, 5000, gone.signal).catch((e) => e);
    await wait(0);
    gone.abort();
    const ended = (await Promise.race([waiting, wait(300)])) instanceof IoBusy; // well before the 5 s
    free();
    await holding;
    const late = new AbortController();
    const kept = await y.withIo('local:/left', async () => (late.abort(), 'ran'), 5000, late.signal);
    eq('LL6b: left while waiting -> IoBusy at once, not run; left while running -> finished', [ended, ran, kept, hub.waiters(lockName.io('local:/left'))], [true, 0, 'ran', 0]);
  }
  eq('LL7: an error of fn is passed on (not IoBusy)', await y.withIo('local:/f', async () => { throw new Error('vlastní'); }, 500).catch((e) => (e instanceof IoBusy ? 'busy' : (e as Error).message)), 'vlastní');

  const got: unknown[] = [];
  y.setMoved((key, to) => void got.push([key, to]));
  x.setMoved(() => void got.push('self'));
  x.moved('local:/old/p.json', { dir: '/new', file: 'q.json', name: 'q', from: '/old/p.json' });
  bus.client('lz').post({ t: 'moved', key: 'local:/bad', req: 'z', to: { dir: '/n' } }); // malformed: ignored
  bus.client('lz').post({ t: 'moved', key: 'local:/bad', req: 'z' });
  bus.client('lz').post({ t: 'moved', key: 'local:/bad', req: 'z', to: { dir: '/n', file: 'f', name: 'n' } }); // no exact old path
  // The bus delivers in order: once the last one is there, the malformed ones before it were handled.
  x.moved('local:/last.json', { dir: '/d', file: 'last.json', name: 'last', from: '/last.json' });
  await until('the last moved arrives', () => got.length > 1);
  eq('LL8: moved reaches the other windows (not the sender); a malformed one is ignored', got, [['local:/old/p.json', { dir: '/new', file: 'q.json', name: 'q', from: '/old/p.json' }], ['local:/last.json', { dir: '/d', file: 'last.json', name: 'last', from: '/last.json' }]]);
  const none = new ProjectLocks(null, null);
  eq('LL9: without Web Locks: withIo runs directly, moved sends nothing', [await none.withIo('local:/f', async () => 'ran', 10), (none.moved('k', { dir: '', file: '', name: '', from: '' }), 'ok')], ['ran', 'ok']);
}

// ==================================================================== DL: two windows, one Drive project
const A = win('A');
const B = win('B');
onDrive('dA', proj('Začátek.'));
{
  await openIn(A, 'dA');
  const before = await rows('dA');
  const shownB = await openIn(B, 'dA');
  eq('DL1: the first window edits, the second is read-only', [A.store.lockState, B.store.lockState, B.store.readOnly, hub.holder(lockName.edit('drive:dA'))], ['own', 'elsewhere', true, 'A']);
  eq('DL1: opening read-only writes nothing on the device (copy, base, outbox) and sends nothing', [JSON.stringify(await rows('dA')) === JSON.stringify(before), uploads('dA').length, has(shownB, 'Začátek.')], [true, 0, true]);
}
// Z3: B opening while Drive has a newer version never moves the base – A's delivery still merges it
{
  const remote = proj('Začátek.', 'Z jiného zařízení.');
  drive.get('dA')!.content = JSON.stringify(remote);
  drive.get('dA')!.version = 2;
  await openIn(B, 'dA');
  eq('DL2: read-only opening keeps the base (version 1)', (await rows('dA')).baseVersion, '1');
  typeIn(A, 'Okno A.');
  await A.store.save();
  eq('DL2: A delivers – the merge keeps the other device’s change and A’s', [await deliver(A, 'dA'), has(drive.get('dA')!.content, 'Z jiného zařízení.'), has(drive.get('dA')!.content, 'Okno A.'), A.merges > 0], [null, true, true, true]);
}
// Z1 / Z2: B never delivers or replaces A's snapshot
{
  typeIn(A, 'A druhá.');
  await A.store.save();
  drive.get('dA')!.content = JSON.stringify({ ...JSON.parse(drive.get('dA')!.content), meta: { ...JSON.parse(drive.get('dA')!.content).meta, title: 'Změna na Disku' } });
  drive.get('dA')!.version++;
  const before = await rows('dA');
  const nB = uploads('dA').length;
  const err = await deliver(B, 'dA');
  eq('DL3: the read-only window delivers nothing – the snapshot stays, Drive untouched', [err instanceof NotReady, uploads('dA').length - nB, B.merges, JSON.stringify(await rows('dA')) === JSON.stringify(before)], [true, 0, 0, true]);
  typeIn(B, 'B by psalo.');
  const saved = await B.store.save();
  eq('DL4: the read-only window saves nothing (no coalesce over A’s snapshot, copy unchanged)', [saved, B.store.pending, JSON.stringify(await rows('dA')) === JSON.stringify(before)], [false, false, true]);
  const renamed = await B.store.rename('Jinak').then(() => 'renamed', (e: Error) => e.message);
  eq('DL5: rename refused in the read-only window', [renamed.includes('jiném okně'), B.store.name], [true, 'Projekt']);
  eq('DL6: a change in the read-only window plans no save', B.store.statusText(), 'Jen pro čtení');
  const err2 = await deliver(A, 'dA');
  // A saves what it shows after the merge (K0) – queued for the next delivery
  await until('A’s merged state queued', async () => (await queued('dA')).length > 0);
  const left = await queued('dA');
  eq('DL3: A (the holder) delivers it, merged with Drive; A’s merged state queued again', [err2, has(drive.get('dA')!.content, 'A druhá.'), JSON.parse(drive.get('dA')!.content).meta.title, left.length, has(left[0]?.payload as string, 'A druhá.')], [null, true, 'Změna na Disku', 1, true]);
  await deliver(A, 'dA');
}
// Z-C: a newer device copy never queued (another window's save in flight) – the read-only window doesn't queue it
{
  const holder = new ProjectLocks(hub.client('H7'), bus.client('H7'));
  await holder.acquire('drive:d7');
  onDrive('d7', proj('Na Disku.'));
  // The device copy is newer than the base (its time later – stated, not waited for).
  await putDoc({ key: 'base:drive:uT:d7', content: JSON.stringify(proj('Na Disku.')), version: '1', updatedAt: Date.now() - 1000 });
  await putDoc({ key: 'cache:drive:uT:d7', content: JSON.stringify(proj('Na Disku.', 'Novější kopie.')) });
  const C = win('C7');
  const before = await rows('d7');
  driveOffline = true;
  const off = await openIn(C, 'd7');
  driveOffline = false;
  const on = await openIn(C, 'd7');
  eq('DL7/8: read-only offline / online – shows the newest copy, queues nothing, writes nothing', [has(off, 'Novější kopie.'), has(on, 'Novější kopie.'), C.store.lockState, JSON.stringify(await rows('d7')) === JSON.stringify(before)], [true, true, 'elsewhere', true]);
  // No base and a copy that differs from Drive: still nothing queued or written in the read-only window
  onDrive('d9', proj('Disk.'));
  await holder.acquire('drive:d9');
  await putDoc({ key: 'cache:drive:uT:d9', content: JSON.stringify(proj('Jiná kopie.')) });
  const b9 = await rows('d9');
  await openIn(C, 'd9');
  eq('DL9: read-only without a base – nothing queued, the base not written', JSON.stringify(await rows('d9')) === JSON.stringify(b9), true);
}

// ==================================================================== TO: taking over
{
  typeIn(A, 'E1 uloženo.');
  await A.store.save();
  typeIn(A, 'E2 rozepsáno.'); // the autosave timer is running
  const seenA = A.states.length;
  const r = await B.store.takeOver();
  // A's watch settles: it finds B holding the lock and waits for it again – never offered „Pokračovat“
  await until('A watches B’s lock', () => hub.holder(lockName.edit('drive:dA')) === 'B' && hub.waiting(lockName.edit('drive:dA')).includes('A'));
  eq('TO1: taken over – A read-only (handed over), B holds the lock, still read-only until loaded', [r.ok, A.store.lockState, A.store.lockNote, B.store.lockState, B.store.readOnly, hub.holder(lockName.edit('drive:dA'))], [true, 'elsewhere', 'handed', 'taking', true, 'B']);
  eq('TO1: A was never offered to continue while handing over', A.states.slice(seenA).includes('free'), false);
  const beforeLoad = await rows('dA');
  typeIn(B, 'B před načtením.');
  eq('TO1: before loading, B writes nothing (its older content never saved)', [await B.store.save(), JSON.stringify(await rows('dA')) === JSON.stringify(beforeLoad)], [false, true]);
  const q = await queued('dA');
  eq('TO1: A saved what was typed before releasing (one snapshot with E1 and E2)', [q.length, has(q[0]?.payload as string, 'E1 uloženo.'), has(q[0]?.payload as string, 'E2 rozepsáno.')], [1, true, true]);
  eq('TO1: … said as taking over', B.store.lockSaid, 'taking');
  const shown = await openIn(B, 'dA');
  eq('TO1: B loads what A saved – editing now', [has(shown, 'E1 uloženo.'), has(shown, 'E2 rozepsáno.'), B.store.lockState], [true, true, 'own']);
  const before = await rows('dA');
  typeIn(A, 'A po převzetí.');
  await A.store.save();
  eq('TO1: A writes nothing after handing over', JSON.stringify(await rows('dA')) === JSON.stringify(before), true);
  typeIn(B, 'E3 z B.');
  await B.store.save();
  const nA = uploads('dA', 'A').length;
  eq('TO1: B delivers E1–E3, A uploads nothing more', [await deliver(B, 'dA'), ['E1 uloženo.', 'E2 rozepsáno.', 'E3 z B.'].every((t) => has(drive.get('dA')!.content, t)), uploads('dA', 'A').length - nA, has(drive.get('dA')!.content, 'A po převzetí.')], [null, true, 0, false]);
}
{
  // A takes it back; B refuses while its last change can't be stored
  typeIn(B, 'B nejde uložit.');
  const add = db.sync_queue.add;
  (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('plné úložiště'));
  const r = await A.store.takeOver();
  (db.sync_queue as unknown as { add: unknown }).add = add;
  eq('TO3: the holder can’t save -> refused, it keeps editing (its change pending)', [r.ok, B.store.lockState, B.store.pending, A.store.lockState, has(JSON.stringify(B.shown), 'B nejde uložit.')], [false, 'own', true, 'elsewhere', true]);
  await B.store.save();
  B.veto = 'V druhém okně je rozepsaná položka Bible.';
  const changes = B.lockChanges;
  const r2 = await A.store.takeOver();
  eq('TO4: the holder refuses (Bible entry) – never read-only even for a moment', [r2.ok, !r2.ok && r2.why, B.store.lockState, B.lockChanges - changes], [false, 'V druhém okně je rozepsaná položka Bible.', 'own', 0]);
  B.veto = null;
}
{
  bus.mute('B');
  const r = await unanswered(A, () => A.store.takeOver());
  eq('TO5: the holder doesn’t answer -> not taken (forced only when the user confirms it, FT)', [r.ok, !r.ok && r.why, hub.holder(lockName.edit('drive:dA')), B.store.lockState], [false, NO_ANSWER, 'B', 'own']);
}

// ==================================================================== FT: forcing a take-over (#53, D-071)
{
  onDrive('dK', proj('F.'));
  const K1 = win('K1', true);
  const K2 = win('K2', true);
  await openIn(K1, 'dK');
  await openIn(K2, 'dK');
  typeIn(K1, 'K1 uloženo.');
  await K1.store.save();
  typeIn(K1, 'K1 rozepsáno.'); // its autosave timer runs – K1 freezes now
  bus.mute('K1');
  hub.holdLosses('K1'); // K1 doesn't learn that its lock was stolen (a frozen tab)
  const r0 = await unanswered(K2, () => K2.store.takeOver());
  eq('FT1: no answer -> not taken, forcing possible (the holder knows it)', [r0.ok, !r0.ok && r0.why, K2.store.canForce, K2.store.forceAware], [false, NO_ANSWER, true, true]);
  const r = await unanswered(K2, () => K2.store.forceTakeOver());
  const gen = (await getDoc('lockgen:drive:dK'))?.content;
  eq('FT1: forced – K2 holds the lock, a new lock generation on the device, read-only until loaded', [r.ok, hub.holder(lockName.edit('drive:dK')), K2.store.lockState, typeof gen], [true, 'K2', 'taking', 'string']);
  const shown = await openIn(K2, 'dK');
  eq('FT1: K2 loads what K1 saved (not what it only typed) – editing', [has(shown, 'K1 uloženo.'), has(shown, 'K1 rozepsáno.'), K2.store.lockState], [true, false, 'own']);
  const before = await rows('dK');
  // K1 wakes up: its save runs before it learns that the lock is gone – refused by the lock generation
  const leftK1 = K1.leaves;
  eq('FT2: the woken window’s save writes nothing (device copy, outbox)', [await K1.store.save(), JSON.stringify(await rows('dK')) === JSON.stringify(before)], [false, true]);
  await until('K1 handled the lost lock', () => K1.leaves > leftK1);
  eq('FT2: K1 read-only („lost“), its unsaved work kept as one conflict copy', [K1.store.lockState, K1.store.readOnly, K1.store.lockNote, K1.store.lostCopy, K1.store.pending, K1.copies.length, has(K1.copies[0], 'K1 rozepsáno.')], ['elsewhere', true, 'lost', 'copy', false, 1, true]);
  const changesK1 = K1.lockChanges;
  hub.wakeLosses('K1'); // the stolen lock's notice comes late (it ends on promises alone)
  await drained();
  const lateK1 = [K1.copies.length, K1.lockChanges - changesK1, K1.leaves - leftK1];
  typeIn(K1, 'K1 po ztrátě.');
  eq('FT3: the late notice adds no copy (nothing more done); nothing typed after it is saved', [lateK1, await K1.store.save(), JSON.stringify(await rows('dK')) === JSON.stringify(before)], [[1, 0, 1], false, true]);
  typeIn(K2, 'K2 píše.');
  eq('FT4: the new holder saves as usual', [await K2.store.save(), has((await rows('dK')).cache ?? undefined, 'K2 píše.'), has((await rows('dK')).cache ?? undefined, 'K1 po ztrátě.')], [true, true, false]);
  // A window taking over later the usual way learns the new generation: it saves as usual
  const K3 = win('K3', true);
  await openIn(K3, 'dK');
  const r3 = await K3.store.takeOver();
  await openIn(K3, 'dK');
  typeIn(K3, 'K3 píše.');
  eq('FT5: taken over the usual way after a forced one – saves, no copy anywhere', [r3.ok, await K3.store.save(), has((await rows('dK')).cache ?? undefined, 'K3 píše.'), K2.store.lockNote, K2.copies.length, K3.copies.length], [true, true, true, 'handed', 0, 0]);
  await deliver(K3, 'dK');
}
{
  // The stolen window learns it at once: nothing unsaved = no copy; unsaved and the copy fails = kept in the window
  onDrive('dL', proj('G.'));
  const L1 = win('L1', true);
  const L2 = win('L2', true);
  await openIn(L1, 'dL');
  await openIn(L2, 'dL');
  bus.mute('L1');
  const r = await unanswered(L2, () => L2.store.forceTakeOver());
  await until('L1 handled the lost lock', () => L1.leaves > 0);
  eq('FT6: nothing unsaved – read-only, no copy, its live session ended', [r.ok, L1.store.lockNote, L1.store.lostCopy, L1.store.readOnly, L1.copies.length, L1.leaves], [true, 'lost', 'none', true, 0, 1]);
  await openIn(L2, 'dL');
  const L3 = win('L3', true);
  await openIn(L3, 'dL');
  await L3.store.takeOver(); // L2 answers – L3 edits
  await openIn(L3, 'dL');
  typeIn(L3, 'L3 rozepsáno.');
  bus.mute('L3');
  L3.copyFails = true;
  const leftL3 = L3.leaves;
  const r2 = await unanswered(L2, () => L2.store.forceTakeOver());
  await until('L3 handled the lost lock', () => L3.leaves > leftL3);
  eq('FT7: the copy fails – the work stays in the window (unsaved), Save as asked for', [r2.ok, L3.store.lockNote, L3.store.lostCopy, L3.store.pending, L3.store.readOnly, /Uložit jako/.test(L3.store.error ?? '')], [true, 'lost', 'failed', true, true, true]);
  // G4 Z1: taking editing back would load the project over that work – refused while it can't be kept …
  bus.crash('L2');
  hub.crash('L2');
  await until('L3 learns that nobody edits', () => L3.store.lockState === 'free');
  const back = await L3.store.takeOver();
  eq('FT7: taking it back while the work is kept nowhere – refused, the work still shown', [back.ok, !back.ok && /Uložit jako/.test(back.why), L3.store.pending, has(JSON.stringify(L3.shown), 'L3 rozepsáno.'), hub.holder(lockName.edit('drive:dL')) === 'L3'], [false, true, true, true, false]);
  // … and kept as a copy first when it can be
  L3.copyFails = false;
  const back2 = await L3.store.takeOver();
  eq('FT7: … the copy works now – kept first, then taken back', [back2.ok, L3.copies.length, has(L3.copies[0], 'L3 rozepsáno.'), L3.store.pending, L3.store.lostCopy], [true, 1, true, false, 'copy']);
}
{
  // The new generation can't be stored: nothing forced (the lock given up – a woken window would not be refused)
  onDrive('dM', proj('H.'));
  const M1 = win('M1', true);
  const M2 = win('M2', true);
  await openIn(M1, 'dM');
  await openIn(M2, 'dM');
  bus.mute('M1');
  const put = db.docs.put;
  (db.docs as unknown as { put: unknown }).put = function (this: unknown, row: { key: string }, ...rest: unknown[]) {
    if (row.key.startsWith('lockgen:')) return Promise.reject(new Error('plné úložiště'));
    return (put as (...a: unknown[]) => unknown).call(this, row, ...rest);
  };
  const r = await unanswered(M2, () => M2.store.forceTakeOver());
  (db.docs as unknown as { put: unknown }).put = put;
  await drained(); // nothing was stolen: nothing is on its way to M1
  eq('FT8: the generation not stored -> nothing done: the old holder keeps editing', [r.ok, !r.ok && r.why, hub.holder(lockName.edit('drive:dM')), hub.log.some((l) => l.startsWith('steal') && l.includes('dM')), M1.store.lockState, M1.store.lockNote, M1.copies.length], [false, NO_GEN, 'M1', false, 'own', 'opened', 0]);
  eq('FT9: without a place for the generation forcing is not offered', new ProjectLocks(hub.client('X9'), bus.client('X9')).canForce, false);
}
{
  // The steal falls between the window's device copy and its outbox item: the item is refused in its own
  // transaction (the device copy stays – the new holder takes it as a leftover), the work kept as a copy
  onDrive('dN', proj('N.'));
  const N1 = win('N1', true);
  const N2 = win('N2', true);
  await openIn(N1, 'dN');
  await openIn(N2, 'dN');
  const orig = N1.queue.enqueue.bind(N1.queue);
  N1.queue.enqueue = (async (...a: Parameters<typeof orig>) => {
    N1.queue.enqueue = orig;
    bus.mute('N1');
    hub.holdLosses('N1');
    await unanswered(N2, () => N2.store.forceTakeOver());
    return orig(...a);
  }) as typeof orig;
  typeIn(N1, 'N1 rozepsáno.');
  const leftN1 = N1.leaves;
  const saved = await N1.store.save();
  await until('N1 handled the lost lock', () => N1.leaves > leftN1);
  eq('FT10: stolen between the device copy and the outbox – nothing queued, the work in a copy', [saved, (await queued('dN')).some((i) => has(i.payload as string, 'N1 rozepsáno.')), N1.store.lockNote, N1.copies.length], [false, false, 'lost', 1]);
  hub.wakeLosses('N1');
}
{
  // FT11a: the lock stolen in the middle of a save, its notice NOT held back – the window learns the loss twice
  // (the notice, then the save refused by the generation): handled once (one copy, one ended session).
  onDrive('dF11a', proj('F11a.'));
  const Q1 = win('Q1', true);
  const Q2 = win('Q2', true);
  await openIn(Q1, 'dF11a');
  await openIn(Q2, 'dF11a');
  const orig = Q1.queue.enqueue.bind(Q1.queue);
  Q1.queue.enqueue = (async (...a: Parameters<typeof orig>) => {
    Q1.queue.enqueue = orig;
    bus.mute('Q1');
    await unanswered(Q2, () => Q2.store.forceTakeOver());
    return orig(...a);
  }) as typeof orig;
  typeIn(Q1, 'Q1 rozepsáno.');
  const saved = await Q1.store.save();
  await until('Q1 handled the lost lock', () => Q1.leaves > 0);
  await drained();
  eq('FT11a: lost twice at once – handled once: one copy, one ended session', [saved, Q1.store.lockNote, Q1.store.lostCopy, Q1.copies.length, Q1.leaves], [false, 'lost', 'copy', 1, 1]);
}
{
  // FT11b: the stolen lock's notice comes only after the window took editing back – the old lock's loss
  // never touches the new one (still editing, nothing lost, no copy).
  onDrive('dF11b', proj('F11b.'));
  const R1 = win('R1', true);
  const R2 = win('R2', true);
  await openIn(R1, 'dF11b');
  await openIn(R2, 'dF11b');
  bus.mute('R1');
  hub.holdLosses('R1'); // a frozen tab: the notice waits
  await unanswered(R2, () => R2.store.forceTakeOver());
  await openIn(R2, 'dF11b');
  eq('FT11b: R1 learns the loss from its refused save', [await R1.store.save(), R1.store.lockNote], [false, 'lost']);
  await until('R1 handled the lost lock', () => R1.leaves > 0);
  bus.unmute('R1');
  const back = await R1.store.takeOver(); // R2 answers: handed over the usual way
  await openIn(R1, 'dF11b');
  const [leaves, copies] = [R1.leaves, R1.copies.length];
  hub.wakeLosses('R1'); // the old lock's notice, late (it ends on promises alone)
  await drained();
  eq('FT11b: the late notice of the old lock – R1 still edits, nothing lost again', [back.ok, R1.store.lockState, R1.store.lockNote, hub.holder(lockName.edit('drive:dF11b')), R1.leaves - leaves, R1.copies.length - copies], [true, 'own', 'opened', 'R1', 0, 0]);
}
{
  // G4 (Z2): the editing window says which lock protocol it knows – when it takes the lock, and to a window
  // started later; an older app's window says nothing (the dialog then warns that its saves are merged).
  const P1 = new ProjectLocks(hub.client('V1'), bus.client('V1'));
  await P1.acquire('drive:v1');
  const P2 = new ProjectLocks(hub.client('V2'), bus.client('V2')); // started after: asks who edits
  const P3 = new ProjectLocks(hub.client('V3'), bus.client('V3'));
  await until('P2 and P3 learn who edits v1', () => P2.holderAware('drive:v1') && P3.holderAware('drive:v1'));
  const old = hub.client('V0'); // an older app's window: takes the lock, says "taken" without a version
  void old.request(lockName.edit('drive:v0'), { ifAvailable: true }, () => new Promise(() => undefined));
  bus.client('V0').post({ t: 'taken', key: 'drive:v0', req: 'V0' });
  const P4 = new ProjectLocks(hub.client('V4'), bus.client('V4'));
  await P4.acquire('drive:v4'); // taken after P3 started: P3 learns it from „taken“
  // The bus delivers in order: P4's „taken“ comes after V0's – once P3 knows v4, it has handled v0 too.
  await until('P3 learns that v4 was taken', () => P3.holderAware('drive:v4'));
  eq('Z2: a window of this app is known to notice a forced take-over, an older app\'s not', [P2.holderAware('drive:v1'), P3.holderAware('drive:v1'), P3.holderAware('drive:v0'), P3.holderAware('drive:nikdo')], [true, true, false, false]);
  eq('Z2: a lock taken later – known from its „taken“', P3.holderAware('drive:v4'), true);
  P1.release('drive:v1');
  P4.release('drive:v4');
}
{
  // G4 Z4: handed over, but a third window took the lock first – not "no answer" (forcing not offered);
  // forcing asks once more first: the window that answers hands it over the usual way.
  // acquireMs is waited out (a third window keeps the lock); the answers are never waited out.
  const t = { ...TIMES, acquireMs: 150 };
  const gens = new Map<string, string>();
  const gs = { read: async (k: string) => gens.get(k) ?? null, write: async (k: string, v: string) => void gens.set(k, v) };
  const X = new ProjectLocks(hub.client('Z4x'), bus.client('Z4x'), t);
  const Y = new ProjectLocks(hub.client('Z4y'), bus.client('Z4y'), t);
  const Z = new ProjectLocks(hub.client('Z4z'), bus.client('Z4z'), t);
  for (const l of [X, Y, Z]) l.setGenStore(gs, () => undefined);
  await X.acquire('drive:z4');
  const zWaits = Z.acquire('drive:z4', 3000); // queued first: gets the lock when X lets it go
  bus.mute('Z4z'); // (it would otherwise answer Y's request too, once it holds the lock)
  const ry = await Y.takeOver('drive:z4');
  await zWaits;
  eq('Z4: handed over to a third window -> „taken meanwhile“, not „no answer“', [ry.ok, !ry.ok && ry.why, hub.holder(lockName.edit('drive:z4'))], [false, TAKEN, 'Z4z']);
  bus.unmute('Z4z'); // the holder answers now (e.g. woke up after the user was asked)
  const rf = await Y.forceTakeOver('drive:z4');
  eq('Z4: forcing asks again – the answering window hands over, nothing stolen, no new generation', [rf.ok, hub.holder(lockName.edit('drive:z4')), hub.log.some((l) => l.startsWith('steal') && l.includes('z4')), gens.has('drive:z4')], [true, 'Z4y', false, false]);
}

// ==================================================================== OR: a leftover of a window that is gone
{
  typeIn(B, 'Poslední slovo B.');
  await B.store.save();
  const before = await rows('dA');
  hub.crash('B');
  bus.crash('B');
  await until('A learns that nobody edits', () => A.store.lockState === 'free');
  eq('TO6: the holder is gone – A is offered to continue, still read-only, nothing written', [A.store.lockState, A.store.readOnly, JSON.stringify(await rows('dA')) === JSON.stringify(before)], ['free', true, true]);
  // OR1: a window with another project delivers the leftover without showing it
  const W = win('W');
  onDrive('dW', proj('Projekt W.'));
  await openIn(W, 'dW');
  const shownW = JSON.stringify(W.shown);
  eq('OR1: the leftover delivered by a window with another project (not shown there)', [await deliver(W, 'dA'), has(drive.get('dA')!.content, 'Poslední slovo B.'), uploads('dA', 'W').length, W.merges, JSON.stringify(W.shown) === shownW, (await queued('dA')).length], [null, true, 1, 0, true, 0]);
  const r = await A.store.takeOver();
  const shown = await openIn(A, 'dA');
  eq('TO6: „Pokračovat v úpravách“ – A edits again with B’s last snapshot', [r.ok, A.store.lockState, has(shown, 'Poslední slovo B.')], [true, 'own', true]);
}
{
  // OR2: a merge of a leftover is never applied in a read-only window of the same project
  onDrive('dO2', proj('Start O2.'));
  const P = win('P');
  const R = win('R');
  await openIn(P, 'dO2');
  await openIn(R, 'dO2');
  typeIn(P, 'P napsal.');
  await P.store.save();
  hub.crash('P');
  bus.crash('P');
  drive.get('dO2')!.content = JSON.stringify(proj('Start O2.', 'Vzdálená změna.'));
  drive.get('dO2')!.version = 2;
  await until('R learns that nobody edits', () => R.store.lockState === 'free');
  eq('OR2: the read-only window delivers the leftover, merged, without showing it or saving', [await deliver(R, 'dO2'), has(drive.get('dO2')!.content, 'P napsal.'), has(drive.get('dO2')!.content, 'Vzdálená změna.'), R.merges, R.store.pending], [null, true, true, 0, false]);
}
{
  // OR3b: two items queued – the newest is delivered, both removed
  onDrive('dO3', proj('O3.'));
  await putDoc({ key: 'base:drive:uT:dO3', content: JSON.stringify(proj('O3.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO3', payload: JSON.stringify(proj('O3.', 'starší')), timestamp: 1, attempts: 0 });
  const first = await queued('dO3');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO3', payload: JSON.stringify(proj('O3.', 'novější')), timestamp: 2, attempts: 0 });
  const X = win('X');
  await X.store.deliverQueued(first); // handed over only the older one
  eq('OR3b: the newest queued snapshot delivered, nothing left', [has(drive.get('dO3')!.content, 'novější'), uploads('dO3').length, (await queued('dO3')).length], [true, 1, 0]);
}
{
  // OR4: a leftover being delivered while another window opens the project – the opening waits
  onDrive('dO4', proj('O4.'));
  await putDoc({ key: 'base:drive:uT:dO4', content: JSON.stringify(proj('O4.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO4', payload: JSON.stringify(proj('O4.', 'zbytek')), timestamp: 3, attempts: 0 });
  const Y = win('Y');
  const Z = win('Z');
  let open!: () => void;
  uploadGate = new Promise<void>((r) => (open = r));
  const uploading = nextUpload();
  const delivering = deliver(Y, 'dO4');
  await uploading;
  const opening = openIn(Z, 'dO4');
  await until('Z waits for the delivery', () => hub.waiters(lockName.io('drive:dO4')) > 0);
  open();
  uploadGate = null;
  const [err, shown] = await Promise.all([delivering, opening]);
  eq('OR4: the opening waited – it shows the delivered content, one upload, nothing queued', [err, has(shown, 'zbytek'), uploads('dO4').length, (await queued('dO4')).length, Z.store.lockState], [null, true, 1, 0, 'own']);
}

{
  // T54-L1 (#54): the delivery's upload times out while another window opens the project – the io lock is
  // released, the opening goes on with Drive's content, the snapshot stays queued and is delivered later once
  onDrive('dT54', proj('T54.'));
  await putDoc({ key: 'base:drive:uT:dT54', content: JSON.stringify(proj('T54.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dT54', payload: JSON.stringify(proj('T54.', 'zbytek')), timestamp: 4, attempts: 0 });
  const Y = win('YT');
  const Z = win('ZT');
  let open!: () => void;
  uploadGate = new Promise<void>((r) => (open = r));
  uploadTimesOut = true;
  const uploading = nextUpload();
  const delivering = deliver(Y, 'dT54');
  await uploading;
  const opening = openIn(Z, 'dT54');
  await until('ZT waits for the delivery', () => hub.waiters(lockName.io('drive:dT54')) > 0);
  open();
  uploadGate = null;
  const [err, shown] = await Promise.all([delivering, opening]);
  uploadTimesOut = false;
  eq('T54-L1: upload timed out – io lock free, the opening finished, the snapshot still queued', [
    err instanceof Error && /neodpověděl/.test(err.message),
    hub.holder(lockName.io('drive:dT54')),
    has(shown, 'T54.'),
    Z.store.lockState,
    (await queued('dT54')).length,
    uploads('dT54').length,
  ], [true, undefined, true, 'own', 1, 0]);
  eq('T54-L1: delivered later by the window that edits it – once', [await deliver(Z, 'dT54'), uploads('dT54').length, has(drive.get('dT54')!.content, 'zbytek'), (await queued('dT54')).length], [null, 1, true, 0]);
}

{
  // T54-L2 (D-082): opening waits for a delivery of the project at most driveIoWaitMs – then a message,
  // the edit lock given up, nothing bound; the delivery finishes on its own
  onDrive('dT54w', proj('W.'));
  await putDoc({ key: 'base:drive:uT:dT54w', content: JSON.stringify(proj('W.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dT54w', payload: JSON.stringify(proj('W.', 'zbytek W')), timestamp: 6, attempts: 0 });
  const Y = win('YW');
  const Z = win('ZW');
  (Z.store as unknown as { driveIoWaitMs: number }).driveIoWaitMs = 80;
  let open!: () => void;
  uploadGate = new Promise<void>((r) => (open = r));
  const uploading = nextUpload();
  const delivering = deliver(Y, 'dT54w');
  await uploading;
  const err = await Z.store.openDrive('dT54w').catch((e: unknown) => e);
  eq('T54-L2: opening gave up after its wait – message, edit lock released, not bound', [
    err instanceof Error && /zkuste to znovu/.test(err.message),
    hub.holder(lockName.edit('drive:dT54w')),
    Z.store.lockState === 'own',
  ], [true, undefined, false]);
  open();
  uploadGate = null;
  eq('T54-L2: the delivery finished meanwhile', [await delivering, uploads('dT54w').length], [null, 1]);
}

// ==================================================================== F8: overtaken / failed openings
{
  const E = win('E');
  onDrive('dF', proj('F.'));
  const err = await E.store.openDrive('dF', '', () => false).catch((e) => e);
  eq('F8a: an overtaken opening releases the lock', [err instanceof StaleOpen, hub.holder(lockName.edit('drive:dF'))], [true, undefined]);
  await openIn(E, 'dF');
  await openIn(E, 'dF');
  eq('F8b: the same project opened again in the same window – still editable', [E.store.lockState, hub.holder(lockName.edit('drive:dF'))], ['own', 'E']);
  const err2 = await E.store.openDrive('dF', '', () => false).catch((e) => e);
  eq('F8c: an overtaken re-opening keeps the lock of the open project', [err2 instanceof StaleOpen, hub.holder(lockName.edit('drive:dF')), E.store.lockState], [true, 'E', 'own']);
  onDrive('dG', proj('G.'));
  const snap = E.store.snapshot();
  await E.store.openDrive('dG');
  // released when the new project is bound (after the io lock, #36): the hub frees it a moment later
  await until('dF released', () => hub.holder(lockName.edit('drive:dF')) === undefined);
  eq('F8f: another project bound – the previous one’s lock released', [hub.holder(lockName.edit('drive:dF')), hub.holder(lockName.edit('drive:dG'))], [undefined, 'E']);
  E.store.restoreAfterFailedOpen(snap, false);
  await until('dF taken again', () => E.store.lockState === 'own');
  eq('F8d: loading it failed – back to the previous project, its lock taken again, the new one released', [E.store.lockState, hub.holder(lockName.edit('drive:dF')), hub.holder(lockName.edit('drive:dG'))], ['own', 'E', undefined]);
}

// ==================================================================== G4 findings
{
  // Z1: a read-only window returning from a failed opening never takes the lock (its content may be older)
  onDrive('dZ1', proj('Z1.'));
  const K = win('K');
  const M = win('M');
  await openIn(K, 'dZ1');
  await openIn(M, 'dZ1');
  typeIn(K, 'K poslední.');
  await K.store.save();
  hub.crash('K');
  bus.crash('K');
  await until('M learns that nobody edits', () => M.store.lockState === 'free');
  await deliver(win('K2'), 'dZ1');
  const snap = M.store.snapshot();
  onDrive('dQ1', proj('Jiný.'));
  await M.store.openDrive('dQ1');
  M.store.restoreAfterFailedOpen(snap, false);
  // Read-only before: it only watches the lock again – learns that nobody edits (and never takes it)
  await until('M watched dZ1 again', () => M.store.lockState === 'free');
  const before = await rows('dZ1');
  typeIn(M, 'Zastaralé M.');
  await M.store.save();
  eq('Z1: back to a project that was read-only – still read-only, its lock not taken, nothing written', [M.store.readOnly, hub.holder(lockName.edit('drive:dZ1')), hub.holder(lockName.edit('drive:dQ1')), JSON.stringify(await rows('dZ1')) === JSON.stringify(before), has(drive.get('dZ1')!.content, 'K poslední.')], [true, undefined, undefined, true, true]);
}
{
  // Z2: taking over overtaken by another opening – the lock given up, the older content never written
  onDrive('dZ2', proj('Z2.'));
  const N = win('N');
  const O = win('O');
  await openIn(N, 'dZ2');
  await openIn(O, 'dZ2');
  typeIn(N, 'N uložilo.');
  await N.store.save();
  const r = await O.store.takeOver();
  const err = await O.store.openDrive('dZ2', '', () => false).catch((e) => e);
  O.store.releaseLock('drive:dZ2'); // as ProjectOpener.reloadTakenOver does (tested with it in opening-test TK2)
  const before = await rows('dZ2');
  typeIn(O, 'O zastaralé.');
  await O.store.save();
  eq('Z2: interrupted taking over – read-only, the lock free again, N’s snapshot kept', [r.ok, err instanceof StaleOpen, O.store.readOnly, hub.holder(lockName.edit('drive:dZ2')), JSON.stringify(await rows('dZ2')) === JSON.stringify(before), has((await queued('dZ2'))[0]?.payload as string, 'N uložilo.')], [true, true, true, undefined, true, true]);
}
{
  // Z5: the same project opened twice at once in one window – the newer opening keeps the lock
  onDrive('dZ5', proj('Z5.'));
  const P5 = win('P5');
  let gen = 0;
  const first = P5.store.openDrive('dZ5', '', ((g) => () => g === gen)(++gen)).catch((e) => e);
  const second = P5.store.openDrive('dZ5', '', ((g) => () => g === gen)(++gen));
  const [e1] = await Promise.all([first, second]);
  eq('Z5: double opening – the overtaken one ends, the window edits with the lock', [e1 instanceof StaleOpen, P5.store.lockState, hub.holder(lockName.edit('drive:dZ5'))], [true, 'own', 'P5']);
}
{
  // B2: three windows – one continues after the holder left; the third's offer is withdrawn
  onDrive('dB2', proj('B2.'));
  const [H, I, J] = [win('H'), win('I'), win('J')];
  await openIn(H, 'dB2');
  await openIn(I, 'dB2');
  await openIn(J, 'dB2');
  hub.crash('H');
  bus.crash('H');
  await until('I and J learn that nobody edits', () => I.store.lockState === 'free' && J.store.lockState === 'free');
  const offered = [I.store.lockState, J.store.lockState];
  await I.store.takeOver();
  await openIn(I, 'dB2');
  await until('J learns that I took the lock', () => J.store.lockState === 'elsewhere');
  eq('B2: both offered to continue; after I continues, J is back to „edited elsewhere“', [offered, I.store.lockState, J.store.lockState], [['free', 'free'], 'own', 'elsewhere']);
}
{
  // OR4b: a leftover with a change on Drive delivered while another window opens – the opening waits and shows both
  onDrive('dO5', proj('O5.'));
  await putDoc({ key: 'base:drive:uT:dO5', content: JSON.stringify(proj('O5.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO5', payload: JSON.stringify(proj('O5.', 'zbytek O5')), timestamp: 5, attempts: 0 });
  const remote5 = proj('O5.');
  remote5.blocks.push({ id: 'r5', type: 'action', text: 'vzdálená O5' } as Project['blocks'][number]);
  drive.get('dO5')!.content = JSON.stringify(remote5);
  drive.get('dO5')!.version = 2;
  const Y5 = win('Y5');
  const Z5 = win('Z5');
  let open!: () => void;
  uploadGate = new Promise<void>((r) => (open = r));
  const uploading = nextUpload();
  const delivering = deliver(Y5, 'dO5');
  // The delivery is at the upload (holding its lock) – waited for, not a fixed 10 ms (flaky under load).
  await uploading;
  const opening = openIn(Z5, 'dO5');
  await until('Z5 waits for the delivery', () => hub.waiters(lockName.io('drive:dO5')) > 0);
  // P2: a third window's delivery doesn't wait behind it (busy -> tried later)
  const busy = await deliver(win('Q5'), 'dO5');
  open();
  uploadGate = null;
  const [, shown] = await Promise.all([delivering, opening]);
  typeIn(Z5, 'Z5 píše.');
  await Z5.store.save();
  await deliver(Z5, 'dO5');
  const d = drive.get('dO5')!.content;
  eq('OR4b: the opening shows the merged leftover; Z5’s next save keeps the Drive change', [has(shown, 'zbytek O5'), has(shown, 'vzdálená O5'), has(d, 'vzdálená O5'), has(d, 'zbytek O5'), has(d, 'Z5 píše.')], [true, true, true, true, true]);
  eq('P2: delivery while the project is busy in another window -> tried later (not waiting)', busy instanceof NotReady, true);
}
{
  // OR4c: the opening runs while the leftover's delivery is about to merge (Drive changed): it waits
  // for it – never shows (and later saves) the leftover without the Drive change over the merged version.
  onDrive('dO6', proj('O6.'));
  await putDoc({ key: 'base:drive:uT:dO6', content: JSON.stringify(proj('O6.')), version: '1' });
  await db.sync_queue.add({ kind: 'drive-save', key: 'dO6', payload: JSON.stringify(proj('O6.', 'zbytek O6')), timestamp: 6, attempts: 0 });
  const remote6 = proj('O6.');
  remote6.blocks.push({ id: 'r6', type: 'action', text: 'vzdálená O6' } as Project['blocks'][number]);
  drive.get('dO6')!.content = JSON.stringify(remote6);
  drive.get('dO6')!.version = 2;
  const Y6 = win('Y6');
  const Z6 = win('Z6');
  let go!: () => void;
  readGate = new Promise<void>((r) => (go = r));
  const reading = new Promise<void>((r) => (atRead = () => {
    atRead = null;
    r();
  }));
  const delivering = deliver(Y6, 'dO6'); // stops before reading Drive (before the merge)
  await reading;
  const opening = openIn(Z6, 'dO6');
  await until('Z6 waits for the delivery', () => hub.waiters(lockName.io('drive:dO6')) > 0);
  readGate = null;
  go();
  const [, shown] = await Promise.all([delivering, opening]);
  typeIn(Z6, 'Z6 píše.');
  await Z6.store.save();
  await deliver(Z6, 'dO6');
  const d = drive.get('dO6')!.content;
  eq('OR4c: opening during a merging delivery waits – shows the merge; the next save keeps the Drive change', [has(shown, 'vzdálená O6'), has(d, 'vzdálená O6'), has(d, 'zbytek O6'), has(d, 'Z6 píše.')], [true, true, true, true]);
}
{
  // M-c: a read-only opening with an unsent snapshot of the holder writes no device copy
  onDrive('dMc', proj('Mc.'));
  const S1 = win('S1');
  const S2 = win('S2');
  await openIn(S1, 'dMc');
  typeIn(S1, 'neodesláno');
  await S1.store.save();
  // An older device copy (its time before the snapshot's – a newer one would count as a save in flight)
  await db.docs.put({ key: 'cache:drive:uT:dMc', content: JSON.stringify(proj('Mc.', 'starší kopie')), updatedAt: 1 });
  const before = await rows('dMc');
  const shown = await openIn(S2, 'dMc');
  eq('M-c: read-only shows the unsent snapshot, writes no copy', [has(shown, 'neodesláno'), JSON.stringify(await rows('dMc')) === JSON.stringify(before)], [true, true]);
}

{
  // P1: taking over, not loaded yet – a delivery with a Drive change is never merged into the older content shown
  onDrive('dP1', proj('P1.'));
  const U = win('U');
  const V = win('V');
  await openIn(U, 'dP1');
  await openIn(V, 'dP1');
  typeIn(U, 'U uložilo.');
  await U.store.save();
  const remoteP = proj('P1.');
  remoteP.blocks.push({ id: 'rp', type: 'action', text: 'vzdálená P1' } as Project['blocks'][number]);
  drive.get('dP1')!.content = JSON.stringify(remoteP);
  drive.get('dP1')!.version = 2;
  await V.store.takeOver();
  const err = await deliver(V, 'dP1');
  await drained(); // the delivery has ended: what it would show or save here would be done by now
  const d = drive.get('dP1')!.content;
  eq('P1: delivered while taking over – merged on Drive, not shown or saved in the window not loaded yet', [err, V.store.lockState, V.merges, V.store.pending, has(d, 'U uložilo.'), has(d, 'vzdálená P1')], [null, 'taking', 0, false, true, true]);
}

// ==================================================================== NW (#706): what one window sent, the others learn
{
  const [n1, n2] = ['nw1', 'nw2'].map((id) => new ProjectLocks(hub.client(id), bus.client(id)));
  const heard: string[] = [];
  n1.setNews((w) => void heard.push(`1 ${w}`));
  n2.setNews((w) => void heard.push(`2 ${w}`));
  n1.news('drive-save:f');
  await until('the news arrives', () => heard.length > 0);
  await wait(20);
  eq('NW1: news reaches the other windows, not the one that tells it', heard, ['2 drive-save:f']);

  // Is a project's content in its Drive file? By what the device knows, nothing asked.
  onDrive('dNW', proj('Na Disku.'));
  const w = win('nw3');
  await openIn(w, 'dNW');
  typeIn(w, 'Před pádem.');
  await w.store.save();
  const mine = JSON.parse(JSON.stringify(w.shown)) as Project;
  eq('NW2: its save still waits -> not in the file', await driveHas('uT', 'dNW', 1, async () => mine), false);
  eq('NW3: (delivered)', await deliver(w, 'dNW'), null);
  const other = { ...mine, blocks: [...mine.blocks, { id: 'x1', type: 'action', text: 'Jen v záloze.' }] };
  eq('NW4: sent -> in the file; other content / another account / an unknown file -> not', [await driveHas('uT', 'dNW', 1, async () => mine), await driveHas('uT', 'dNW', 2, async () => other), await driveHas('uX', 'dNW', 1, async () => mine), await driveHas('uT', 'dNW?', 1, async () => mine)], [true, false, false, false]);
  // Written on since: the version is one of those the file's was made from – or not (another line's, never said to be in it)
  const { pushHistory } = await import('../src/local/drivehistory');
  const { contentId } = await import('../src/local/drivelineage');
  const [c1, c2, c3] = [mine, other, proj('Z jiné řady.')].map((p) => JSON.stringify(p));
  const [h1, h2, h3] = await Promise.all([c1, c2, c3].map(contentId));
  await db.transaction('rw', db.docs, () => pushHistory('uT', 'dNW5', [{ h: h1, seen: {}, anc: [], content: c1 }, { h: h3, seen: {}, anc: [], content: c3 }]));
  await db.docs.put({ key: 'base:drive:uT:dNW5', content: c2, version: '3', info: { h: h2, seen: {}, anc: [h1] }, updatedAt: 1 });
  eq('NW5: a version the file’s was made from -> in it; another one kept here -> not', [await driveHas('uT', 'dNW5', 1, async () => mine), await driveHas('uT', 'dNW5', 2, async () => JSON.parse(c3))], [true, false]);
  // A "no" holds until another version comes
  await db.docs.put({ key: 'base:drive:uT:dNW5', content: c3, version: '4', info: { h: h3, seen: {}, anc: [h2, h1] }, updatedAt: 2 });
  eq('NW6: asked again once the file’s version is another one', await driveHas('uT', 'dNW5', 2, async () => JSON.parse(c3)), true);
  // The content put back as an earlier version was: that one is in the line, this change isn't sent
  const at2 = (p: Project, version: number) => ({ ...p, rev: { ...(p.rev ?? { updatedAt: 1 }), version } }) as Project;
  const [v1, v2] = [at2(mine, 1), at2(other as Project, 2)].map((p) => JSON.stringify(p));
  const [k1, k2] = await Promise.all([v1, v2].map(contentId));
  await db.transaction('rw', db.docs, () => pushHistory('uT', 'dNW8', [{ h: k1, seen: {}, anc: [], content: v1 }]));
  await db.docs.put({ key: 'base:drive:uT:dNW8', content: v2, version: '2', info: { h: k2, seen: {}, anc: [k1] }, updatedAt: 1 });
  eq('NW8: work put back as an earlier version -> not in the file; that version itself -> in it', [await driveHas('uT', 'dNW8', 1, async () => at2(mine, 2)), await driveHas('uT', 'dNW8', 2, async () => at2(mine, 1))], [false, true]);
  // Known already: the content isn't even read. Something queued, or a newer app's project: never
  let read = 0;
  await driveHas('uT', 'dNW8', 1, async () => (read++, mine));
  eq('NW9: compared already -> not read again', read, 0);
  await db.sync_queue.add({ kind: 'drive-save', key: 'dNW8', payload: v2, timestamp: 1, attempts: 0, uid: 'uT' });
  eq('NW10: something of the file waits -> not, whatever its content', await driveHas('uT', 'dNW8', 3, async () => at2(mine, 1)), false);
  await db.sync_queue.where('key').equals('dNW8').delete();
  eq('NW11: a newer app’s project -> not (what it holds isn’t known here)', await driveHas('uT', 'dNW8', 4, async () => ({ ...at2(mine, 1), rev: { updatedAt: 1, version: 1, lv: 999, rw: 999 } })), false);
  // A save not queued yet (the copy says so)
  const { valueHash } = await import('../src/conflicts');
  await db.docs.put({ key: 'cache:drive:uT:dNW5', content: c1, info: { unq: valueHash(c1) }, updatedAt: 3 });
  eq('NW7: a save on its way to the outbox -> not', await driveHas('uT', 'dNW5', 3, async () => JSON.parse(c3)), false);
}

// ==================================================================== SW: a project only being opened (#819)
{
  onDrive('dSW1', proj('SW1.'));
  onDrive('dSW2', proj('SW2.'));
  const [S, T] = [win('SW'), win('SWt')];
  await openIn(S, 'dSW1');
  S.states.length = S.said.length = 0;
  await openIn(S, 'dSW2');
  eq('SW1: another project opened – held before it is loaded, never said as a take-over that did not finish', [S.states.includes('taking'), S.said.includes('taking'), S.store.lockSaid], [true, false, 'own']);
  const { readFileSync } = await import('node:fs');
  eq('SW1: … main.ts: the bar goes by what is said', /function renderLockBanner\(\) \{\r?\n  const s = store\.lockSaid;/.test(readFileSync('src/main.ts', 'utf8')), true);
  // Taken over, but another project comes before it is loaded: that one isn't being taken over
  await openIn(T, 'dSW2');
  const r = await T.store.takeOver();
  const unfinished = T.store.lockSaid;
  T.said.length = 0;
  await openIn(T, 'dSW1');
  eq('SW2: taken over and not loaded – said; not with the next project', [r.ok, unfinished, T.said.includes('taking'), T.store.lockSaid], [true, 'taking', false, 'own']);
  // Taken over and loaded, then only read, then opened again when free: an opening like any other
  await openIn(S, 'dSW1');
  await S.store.takeOver();
  await openIn(S, 'dSW1');
  await T.store.takeOver();
  T.store.releaseLock('drive:dSW1');
  await until('S learns that nobody edits', () => S.store.lockState === 'free');
  S.states.length = S.said.length = 0;
  await openIn(S, 'dSW1');
  eq('SW3: the same project opened again long after it was taken over – not said', [S.states.includes('taking'), S.said.includes('taking'), S.store.lockSaid], [true, false, 'own']);
  // Opened again when free, and that fails with the lock held: given up, offered again
  await openIn(T, 'dSW1');
  await S.store.openDrive('dSW2');
  await until('T learns that nobody edits', () => T.store.lockState === 'free');
  const held = () => hub.holder(lockName.edit('drive:dSW1')) === 'SWt';
  let was = false;
  const err = await T.store.openDrive('dSW1', '', () => !(was ||= held())).catch((e) => e);
  await until('T offers to continue', () => T.store.lockState === 'free');
  eq('SW4: opening the shown project again failed – its lock not kept, „Pokračovat v úpravách“ offered', [err instanceof StaleOpen, was, held(), T.store.lockSaid, T.store.readOnly], [true, true, false, 'free', true]);
  // … not when somebody else in this window is just asking for it (a backup being bound)
  const locks = T.locks as unknown as { learnGen(k: string): Promise<void> };
  const learn = locks.learnGen.bind(locks);
  let learned = null as (() => void) | null;
  locks.learnGen = async (k) => {
    await new Promise<void>((r) => (learned = r));
    return learn(k);
  };
  const claim = T.store.claimLock();
  await until('T is getting the lock', () => held() && !!learned);
  (T.store as unknown as { notOpened(k: string): void }).notOpened('drive:dSW1');
  learned!();
  locks.learnGen = learn;
  eq('SW4: … the lock being claimed meanwhile is kept', [await claim, T.store.lockState, held()], [true, 'own', true]);
  await T.store.openDrive('dSW2');
  // Taken over, taken back before it is loaded: a later opening is an opening like any other
  await openIn(S, 'dSW1');
  await openIn(T, 'dSW1');
  await T.store.takeOver();
  await S.store.takeOver();
  await openIn(S, 'dSW1');
  await S.store.openDrive('dSW2');
  await until('T learns it again', () => T.store.lockState === 'free');
  T.said.length = 0;
  await openIn(T, 'dSW1');
  eq('SW5: a take-over lost before it was loaded – not said later', [T.said.includes('taking'), T.store.lockSaid], [false, 'own']);
  // Forced over: said as well
  onDrive('dSW3', proj('SW3.'));
  const [U, V] = [win('SWu', true), win('SWv', true)];
  await openIn(U, 'dSW3');
  await openIn(V, 'dSW3');
  bus.mute('SWu');
  await unanswered(V, () => V.store.takeOver());
  eq('SW6: forced over, not loaded yet – said', [(await V.store.forceTakeOver()).ok, V.store.lockSaid], [true, 'taking']);
  // Two openings of one project at once
  onDrive('dSW4', proj('SW4.'));
  const [X, Y] = [win('SWx'), win('SWy')];
  const mine = () => hub.holder(lockName.edit('drive:dSW4')) === 'SWy';
  type Read = (...a: unknown[]) => Promise<unknown>;
  const reads = Y.store as unknown as { readDrive: Read };
  const read = reads.readDrive.bind(reads);
  /** The next reading of the project waits for the returned function. */
  const holdRead = () => {
    let go!: () => void;
    const gate = new Promise<void>((r) => (go = r));
    let reading = false;
    reads.readDrive = async (...a) => {
      reads.readDrive = read;
      reading = true;
      await gate;
      return read(...a);
    };
    return { go, reading: () => reading };
  };
  const failed = (e: unknown) => e instanceof StaleOpen;
  await openIn(X, 'dSW4');
  let hold = holdRead();
  let first = Y.store.openDrive('dSW4', '', () => false).catch(failed);
  await until('Y reads it (edited in X)', hold.reading);
  await X.store.openDrive('dSW2');
  const second = await Y.store.openDrive('dSW4', '', () => false).catch(failed);
  const kept = mine();
  hold.go();
  eq('SW7: the later opening got the lock, both failed – not kept', [second, kept, await first, mine()], [true, true, true, false]);
  // Taken over, opened again before that is loaded, and the first loading ends
  for (const ok of [true, false]) {
    await openIn(X, 'dSW4');
    await openIn(Y, 'dSW4');
    const over = (await Y.store.takeOver()).ok;
    hold = holdRead();
    first = Y.store.openDrive('dSW4', '', () => ok).then(() => false, failed);
    await until('Y reads it again', hold.reading);
    Y.store.releaseLock('drive:dSW4');
    const still = mine();
    hold.go();
    const err = await first;
    if (!ok) await until('Y offers to continue', () => Y.store.lockState === 'free' && !mine()); // (learning that it is free takes it for a moment)
    eq(`SW8: opened again meanwhile (${ok ? 'loaded' : 'failed'}) – the lock is decided by that opening`, [over, still, err, mine(), Y.store.readOnly], [true, true, !ok, ok, !ok]);
    await Y.store.openDrive('dSW2');
  }
}

// ==================================================================== NL: no Web Locks (as before)
{
  onDrive('dN', proj('N.'));
  const mk = () =>
    new ProjectStore({ project: () => newProject(), changed() {}, setRev() {}, applyMerged() {} }, io('N'), { locks: new ProjectLocks(null, null), queue: new SyncQueue() });
  const n1 = mk();
  const n2 = mk();
  await n1.openDrive('dN');
  await n2.openDrive('dN');
  eq('NL1: without Web Locks both windows edit (today’s behaviour)', [n1.lockState, n2.lockState, n1.readOnly, n2.readOnly], ['none', 'none', false, false]);
}

eq('no network request was made', network, 0);
eq('no dialog was shown', dialogs, []);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
