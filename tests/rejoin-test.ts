// #767 (D-256): a colleague's project that is shown is joined to its sharing, or the app says that it isn't. The real
// CloudController, BackupWriter, WindowBackups and ProjectOpener wired as in main.ts (that file starts the whole UI and
// can't be loaded here), a fake server, a fake localStorage and one fake IndexedDB: a window that is loaded again before
// the project shown from its backup was joined – once, three times in a row, by a new run of the desktop app, without a
// network, a small and a big project.
import './offline-setup';
import { fakeEl, fakePage, type FakeEl } from './fakepage';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { SyncEngine } from '../src/cloud/engine';
import type { TransportHandlers } from '../src/cloud/transport';
import type { DriveIO } from '../src/store';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const els = new Map<string, FakeEl>();
fakePage((id) => {
  if (!els.has(id)) els.set(id, fakeEl());
  return els.get(id)!;
});
const { CloudController } = await import('../src/cloud/controller');
const { FirestoreTransport } = await import('../src/cloud/firestore');
const { connectivity } = await import('../src/local/connectivity');
const { db, deleteDocs, getDoc, putDoc, setCurrentAccount } = await import('../src/local/db');
const { SyncQueue } = await import('../src/local/syncqueue');
const { ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore } = await import('../src/store');
const { BackupWriter, OpenAttempts, ProjectOpener, UNJOINED, unjoinedCopyNote } = await import('../src/opening');
const { WindowBackups } = await import('../src/local/backup');
const { bigBackups } = await import('../src/local/bigbackup');
const { listDeviceCopies } = await import('../src/local/devicecopies');
const { forgetTails, readTails } = await import('../src/cloud/tails');
const { keepGuestCopy } = await import('../src/local/guestcopy');
const { unsavedQuestion, WindowClosing } = await import('../src/closing');
const { syncQueue } = await import('../src/local/syncqueue');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 600)}\n     exp ${JSON.stringify(b)?.slice(0, 600)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => unknown, ms = 5000) {
  for (const end = Date.now() + ms; Date.now() < end; await wait(5)) if (await cond()) return true;
  return false;
}
const alerts: string[] = [];
(globalThis as unknown as { alert: (m: unknown) => void }).alert = (m) => alerts.push(String(m));
setCurrentAccount('u1');

/** The server: its document of each project, and how often it was connected to. */
const server = new Map<string, Uint8Array>();
const starts = new Map<string, number>();
const sentTo: string[] = [];
let down = false;
/** The server answers only once this is done. */
let held: Promise<void> | null = null;
const FT = FirestoreTransport.prototype as unknown as Record<string, unknown>;
FT.start = async function (this: { pid: string }, h: TransportHandlers) {
  starts.set(this.pid, (starts.get(this.pid) ?? 0) + 1);
  await held;
  if (down) throw new Error('Failed to get document because the client is offline.');
  const st = server.get(this.pid);
  if (st) h.update(st);
  h.status('online');
};
FT.presence = () => {};
FT.stop = async () => {};
FT.sendBatch = async function (this: { pid: string }) {
  sentTo.push(this.pid);
};

const BIG = 'x'.repeat(300_000);
const shared = (big: boolean): Project => {
  const p = newProject();
  p.meta.title = 'Film kolegy';
  p.blocks = [{ id: 'b1', type: 'action', text: 'jejich' }, ...(big ? [{ id: 'b2', type: 'action', text: BIG }] : [])] as Block[];
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const texts = (p: unknown) => ((p as Project | undefined)?.blocks ?? []).map((b) => (b.text === BIG ? 'velký' : b.text));

const hub = new FakeLockHub();
const bus = new FakeBusHub();
let ls = new FakeStorage();
const io = {} as DriveIO; // (nothing here is on Drive)
let nId = 0;

/** One run of the app in a window; `session` = the tab's storage (kept when the page is loaded again). */
function open(id: string, session: FakeStorage) {
  const w = { shown: newProject(), dirty: false, readOnly: false, typed: false, tells: [] as string[], room: true };
  let copiedTell: string | null = null;
  const store = new ProjectStore(
    { project: () => w.shown, changed: () => writer.storeChanged(), setRev: (r) => void (w.shown.rev = r), applyMerged: (_s, m) => void (w.shown = m), mergeNotice() {} },
    io,
    { locks: new ProjectLocks(hub.client(id), bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 }), queue: new SyncQueue() },
  );
  const backups = new WindowBackups({ storage: ls, session, locks: hub.client(id), newId: () => `${id.toLowerCase()}w${++nId}`, reloadWaitMs: 60, big: bigBackups(), account: () => 'u1', sudden: true });
  const attempts = new OpenAttempts({ project: () => w.shown, store });
  const host = {
    editor: { getBlocks: () => w.shown.blocks.map((b) => ({ ...b })), selectionInfo: () => null },
    paperWrap: fakeEl(),
    project: () => w.shown,
    refresh: () => void (w.typed = false),
    loadShared: (p: Project, title: string, same: boolean) => {
      const tell = copiedTell;
      opener.loadShared(p, title, same);
      copiedTell = null;
      if (tell) w.tells.push(tell);
    },
    applyRemote: (p: Project) => void Object.assign(w.shown, p),
    notCarried() {},
    setReadOnly: (ro: boolean) => void (w.readOnly = ro),
    stateChanged() {},
    setShare() {},
    openHub() {},
    keepUnsaved() {},
    locKey: () => null,
    currentFile: () => null,
    saveConflictCopy: async () => true,
    fileChanged() {},
    canvasLockChanged() {},
    saveCurrent: async () => true,
    keepGuestCopy: async (uid: string, pid: string) => {
      const p = normalizeProject(JSON.parse(JSON.stringify(w.shown)));
      if (!w.room || !(await keepGuestCopy(uid, pid, 'Film kolegy', p))) return false;
      copiedTell = unjoinedCopyNote('Film kolegy');
      return true;
    },
  };
  const cloud = new CloudController(host as unknown as ConstructorParameters<typeof CloudController>[0]);
  const priv = cloud as unknown as { user: unknown; session: { stop(): Promise<void> } | null; info: { pid: string } | null; loaded: boolean; pendingShared: string | null };
  const writer = new BackupWriter({
    backups,
    store,
    project: () => ({ ...w.shown }),
    shown: () => w.shown,
    dirty: () => w.dirty,
    isGuest: () => cloud.isGuest,
    guestPid: () => cloud.shownGuestPid,
    copyOwner: () => cloud.copyOwner,
    unsent: () => cloud.guestUnsent(w.typed),
    noteFile() {},
    quotaFull() {},
    attempts,
    now: () => Date.now(),
    timers: { set: () => 0, clear() {} }, // (each write is asked for below)
  });
  const opener = new ProjectOpener({
    store,
    backups,
    attempts,
    writer,
    load: (p) => {
      writer.projectLoaded();
      cloud.noteLoaded(p);
      copiedTell = null;
      w.shown = p;
      w.dirty = false;
      w.typed = false;
    },
    afterOpen() {},
    beforeSwitch: async () => true,
    setDirty: (d) => void (w.dirty = d && store.loc.kind === 'memory'),
    setPendingShared: (pid) => cloud.restoredShared(pid),
    setCopyOwner: (uid) => cloud.setCopyOwner(uid),
    notify() {},
    opened() {},
    addRecent() {},
    errMsg: String,
  });
  const signIn = () => void (priv.user = { uid: 'u1', name: 'Eva', email: '', photo: null });
  /** A word typed, and the backup written in the same step (the page may end right after). */
  const type = (text: string) => {
    w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${++nId}`, type: 'action', text } as Block] };
    w.typed = true;
    writer.changed();
    cloud.localEdit();
    writer.writeNow();
  };
  const restore = async () => {
    const r = await opener.restoreLast();
    if (r.r === true && r.tell) copiedTell = r.tell;
    await writer.write();
    return r;
  };
  /** The page ends: nothing of it runs any more. */
  const end = async () => {
    hub.crash(id);
    priv.user = null;
    priv.pendingShared = null;
    cloud.noteLoaded(newProject());
    await wait(0);
  };
  return { w, cloud, priv, store, backups, writer, opener, signIn, type, restore, end, joined: () => (priv.loaded ? (priv.info?.pid ?? null) : null) };
}
type Win = ReturnType<typeof open>;

/** The copies of a project on the Projects page: their paragraphs, the newest last. */
async function copies(pid: string) {
  const out: string[][] = [];
  for (const c of (await listDeviceCopies('u1')).filter((x) => x.key.includes(pid)).sort((a, b) => a.updatedAt - b.updatedAt)) out.push(texts(JSON.parse((await getDoc(c.key))!.content!)));
  return out;
}
const outbox = async (pid: string) => (await db.sync_queue.where('key').equals(pid).toArray()).length;

/** A colleague's project joined in a window, all of it in its backup; the window ends. */
async function joinedOnce(pid: string, big: boolean, session: FakeStorage): Promise<void> {
  ls = new FakeStorage();
  await db.docs.where('key').startsWith('wlog').delete();
  const S = new SyncEngine();
  S.seed(shared(big));
  server.set(pid, Y.encodeStateAsUpdate(S.doc));
  await putDoc({ key: `share:u1:${pid}`, info: { info: { id: pid, title: 'Film kolegy', owner: 'u2', ownerName: 'Jan', link: 'edit', updatedAt: 0 }, role: 'editor' } });
  const A = open(`${pid}A`, session);
  A.signIn();
  await A.restore(); // (the window's own backup from now on)
  await A.cloud.openCloud(pid);
  await until(() => A.joined() === pid);
  await A.writer.write();
  await A.end();
}
const PAGE = (big: boolean) => (big ? ['jejich', 'velký'] : ['jejich']);

connectivity.report(true);
for (const big of [false, true]) {
  const size = big ? 'big' : 'small';
  for (const times of [1, 3]) {
    // The page loaded again before the project was joined, a word in it; then as often without joining
    const pid = `pR${size}${times}`;
    const tab = new FakeStorage();
    await joinedOnce(pid, big, tab);
    let W: Win = open(`${pid}B`, tab);
    W.signIn();
    await W.restore();
    eq(`${size}, ${times}×: restored from its backup, not joined yet – the backup knows the sharing`, [texts(W.w.shown), W.joined(), W.cloud.shownGuestPid], [PAGE(big), null, pid]);
    W.type('slovo před připojením');
    let said = 0;
    for (let i = 0; i < times; i++) {
      await W.end();
      W = open(`${pid}C${i}`, tab);
      W.signIn();
      if (/jako kopii/.test((await W.restore()).note ?? '')) said++;
    }
    eq(`${size}, ${times}×: loaded again – the word is still shown`, texts(W.w.shown), [...PAGE(big), 'slovo před připojením']);
    await W.cloud.reconnect();
    await until(() => W.joined() === pid);
    eq(`${size}, ${times}×: joined, the shared version shown`, [W.joined(), texts(W.w.shown)], [pid, PAGE(big)]);
    eq(`${size}, ${times}×: the word is in one copy, said, nothing sent`, [await copies(pid), said, await outbox(pid)], [[[...PAGE(big), 'slovo před připojením']], 1, 0]);
    eq(`${size}, ${times}×: nothing sent`, sentTo.includes(pid), false);
    await W.end();
  }
}

// Typed again after each loading: the last copy has all of it
{
  const pid = 'pWords';
  const tab = new FakeStorage();
  await joinedOnce(pid, false, tab);
  let W = open('WordsB', tab);
  W.signIn();
  await W.restore();
  for (const [i, word] of ['první', 'druhé', 'třetí'].entries()) {
    W.type(word);
    await W.end();
    W = open(`WordsC${i}`, tab);
    W.signIn();
    await W.restore();
  }
  await W.cloud.reconnect();
  await until(() => W.joined() === pid);
  const all = await copies(pid);
  eq('a word after each loading: joined, all of them in the last copy, no copy twice', [W.joined(), all[all.length - 1], new Set(all.map(String)).size === all.length], [pid, ['jejich', 'první', 'druhé', 'třetí'], true]);
  await W.end();
}

// Joined in the same run: the word goes into a copy before the shared version replaces it
{
  const pid = 'pHere';
  const tab = new FakeStorage();
  await joinedOnce(pid, false, tab);
  const W = open('HereB', tab);
  W.signIn();
  await W.restore();
  W.type('tady');
  await W.cloud.reconnect();
  await until(() => W.joined() === pid);
  eq('typed, then joined: a copy, said, editable', [W.joined(), texts(W.w.shown), await copies(pid), W.w.tells, W.w.readOnly], [pid, ['jejich'], [['jejich', 'tady']], [unjoinedCopyNote('Film kolegy')], false]);
  W.type('potom');
  await until(async () => (await outbox(pid)) > 0);
  eq('… what is typed from then on is sent', [(await outbox(pid)) > 0, (await copies(pid)).length], [true, 1]);
  await W.end();
}

// Typed while the server lets the joining wait, then the project's card clicked: a copy too
{
  const pid = 'pWaits';
  const tab = new FakeStorage();
  await joinedOnce(pid, false, tab);
  await wait(300);
  await deleteDocs(`y:u1:${pid}`);
  await forgetTails('u1', pid);
  const W = open('WaitsB', tab);
  W.signIn();
  await W.restore();
  let go = () => {};
  held = new Promise<void>((r) => (go = r));
  void W.cloud.reconnect();
  await wait(50);
  W.type('mezitím');
  const kept = W.cloud.guestKept(false);
  const again = W.cloud.openCloud(pid, false, false, true);
  held = null;
  go();
  await again;
  await until(() => W.joined() === pid);
  eq('typed while it is being joined, opened again on purpose: a copy, joined', [kept, W.joined(), texts(W.w.shown), await copies(pid)], [false, pid, ['jejich'], [['jejich', 'mezitím']]]);
  await W.end();
}

// No room for the copy: the only place that has the word stays as it is, not joined, said once
{
  const pid = 'pFull';
  const tab = new FakeStorage();
  await joinedOnce(pid, false, tab);
  const W = open('FullB', tab);
  W.signIn();
  await W.restore();
  W.w.room = false;
  W.type('nemá kam');
  alerts.length = 0;
  await W.cloud.reconnect();
  await wait(50);
  await W.cloud.reconnect();
  await wait(50);
  eq('no room for the copy: it stays, not joined, said once', [W.joined(), texts(W.w.shown), alerts.filter((a) => a.includes('Uložit jako')).length, W.cloud.shownGuestPid, W.w.readOnly], [null, ['jejich', 'nemá kam'], 1, null, false]);
  await W.writer.write();
  await W.end();
  const X = open('FullC', tab);
  X.signIn();
  const r = await X.restore();
  await X.cloud.reconnect();
  await wait(50);
  eq('… loaded again: still there, not joined, said again', [texts(X.w.shown), X.joined(), r.note, r.stay], [['jejich', 'nemá kam'], null, UNJOINED, true]);
  await X.end();
}

// A new run of the desktop app (another window storage, no reload of a tab)
for (const big of [false, true]) {
  const pid = `pDesk${big ? 'big' : 'small'}`;
  await joinedOnce(pid, big, new FakeStorage());
  const W = open(`${pid}B`, new FakeStorage());
  W.signIn();
  await W.restore();
  W.type('před zavřením');
  await W.end();
  const X = open(`${pid}C`, new FakeStorage());
  X.signIn();
  await X.restore();
  await X.cloud.reconnect();
  await until(() => X.joined() === pid);
  eq(`closed and started again (${big ? 'big' : 'small'}): joined, the word in one copy`, [X.joined(), texts(X.w.shown), await copies(pid)], [pid, PAGE(big), [[...PAGE(big), 'před zavřením']]]);
  await X.end();
}

// Started without a network, nothing of the shared copy on this device: said, joined by itself once it is back – asked once
{
  const pid = 'pOff';
  const tab = new FakeStorage();
  await joinedOnce(pid, false, tab);
  await wait(300); // (what the ended session still stored)
  await deleteDocs(`y:u1:${pid}`);
  await forgetTails('u1', pid);
  down = true;
  connectivity.report(false);
  const W = open('OffB', tab);
  W.signIn();
  await W.restore();
  alerts.length = 0;
  const before = starts.get(pid) ?? 0;
  await W.cloud.reconnect();
  await wait(50);
  W.type('bez sítě');
  eq('without a network: shown, said that it is not joined and will be', [W.joined(), alerts.filter((a) => a.includes('Připojí se sám')).length, W.cloud.shownGuestPid], [null, 1, pid]);
  // … and loaded again meanwhile
  await W.end();
  const X = open('OffC', tab);
  X.signIn();
  await X.restore();
  await X.cloud.reconnect();
  await wait(1500);
  eq('… nobody asks the server again in short intervals', (starts.get(pid) ?? 0) - before <= 2, true);
  const quiet = starts.get(pid) ?? 0;
  eq('… the next time in 10 s, then less often', (X.cloud as unknown as { ownWait: { gap: number } }).ownWait?.gap, 10_000);
  down = false;
  connectivity.report(true);
  await until(() => X.joined() === pid);
  await wait(100);
  eq('… the network is back: joined by itself, asked once, the word in a copy', [X.joined(), (starts.get(pid) ?? 0) - quiet, texts(X.w.shown), await copies(pid), await outbox(pid)], [pid, 1, ['jejich'], [['jejich', 'bez sítě']], 0]);
  await X.end();
}

// The same content is kept only once
{
  const p = shared(false);
  const twice = [await keepGuestCopy('u1', 'pOnce', 'Film', p), await keepGuestCopy('u1', 'pOnce', 'Film', p)];
  eq('the same content: one copy', [twice, (await copies('pOnce')).length], [[true, true], 1]);
}

// #787: the desktop window with a colleague's project closes: asked only when something would be lost
{
  type Closed = [closed: boolean, asked: string[]];
  /** The cross, as main.ts wires it. */
  const cross = async (W: Win, answer = false): Promise<Closed> => {
    const asked: string[] = [];
    let kept = false;
    const c = new WindowClosing(
      {
        signingOut: () => false,
        unsent: () => [],
        ask: async (m) => (asked.push(m), answer),
        leaveBible: async () => true,
        finish: () => W.cloud.sendNow(),
        placed: () => W.store.placed(),
        save: async () => !W.store.pending || W.store.saveCurrent(),
        unsaved: () => unsavedQuestion({ dirty: () => W.w.dirty, shared: () => W.cloud.guestAtClose(W.w.typed), backup: () => W.writer.settle() }),
        busy: () => W.store.placing || W.store.pending || W.cloud.guestWaits(W.w.typed, () => !W.w.dirty || W.writer.settled),
        backup: () => W.writer.settle(),
        closing: () => W.backups.closing(),
        refused() {},
      },
      { cover: 60_000, ask: 60_000 },
    );
    await c.request({ preventDefault: () => (kept = true) });
    return [!kept, asked];
  };
  const KEPT = 'Zůstanou jen v záloze';
  const LOST = 'zavřením okna ztratí';
  const word = (W: Win, text: string) => {
    W.type(text);
    W.w.dirty = true;
  };
  const join = async (pid: string) => {
    const tab = new FakeStorage();
    await joinedOnce(pid, false, tab);
    const W = open(`${pid}B`, tab);
    W.signIn();
    await W.restore();
    await W.cloud.openCloud(pid);
    await until(() => W.joined() === pid && (W.priv.session as unknown as { connected: boolean }).connected); // (what the server lacks is queued then)
    return { W, tab };
  };
  /** The next window, joined: its text, the copies made. */
  const next = async (W: Win, pid: string, tab: FakeStorage) => {
    await W.end();
    const N = open(`${pid}N`, tab);
    N.signIn();
    await N.restore();
    await N.cloud.reconnect();
    await until(() => N.joined() === pid);
    const got = [texts(N.w.shown), await copies(pid)];
    await N.end();
    return got;
  };
  const { enqueueAll, enqueue } = syncQueue;
  const queueBack = () => void Object.assign(syncQueue, { enqueueAll, enqueue });
  const slowQueue = (ms: number) => {
    syncQueue.enqueueAll = async function (this: typeof syncQueue, ...a: Parameters<typeof enqueueAll>) {
      await wait(ms);
      return enqueueAll.apply(this, a);
    };
  };
  const fullQueue = () => void Object.assign(syncQueue, { enqueueAll: async () => false, enqueue: async () => false });
  const copyFails = (W: Win) => void ((W.priv.session as unknown as { persist(): Promise<boolean> }).persist = async () => false);
  const tailFails = (W: Win) => void ((W.priv.session as unknown as { storeNow(): void }).storeNow = () => undefined);
  /** No room for the window's backup; the returned function makes some. */
  const backupFails = (W: Win) => {
    const b = W.backups as unknown as Record<string, unknown>;
    Object.assign(b, { write: async () => 'quota', writeNow: () => ({ r: 'off' }) });
    return () => void (delete b.write, delete b.writeNow);
  };

  for (const online of [true, false]) {
    const pid = online ? 'pCloseOn' : 'pCloseOff';
    const { W, tab } = await join(pid);
    eq(`#787 ${online ? 'online' : 'offline'}: nothing written – closed, not asked`, await cross(W), [true, []]);
    if (!online) connectivity.report(false);
    slowQueue(40);
    word(W, 'poslední slovo');
    const early = W.cloud.guestStored;
    const got = await cross(W);
    eq(`#787 ${online ? 'online' : 'offline'}: closed right after the last key – the queue waited for, not asked`, [early, got, W.cloud.guestStored], [false, [true, []], true]);
    queueBack();
    eq('#787 … closed again later: not asked', await cross(W), [true, []]);
    connectivity.report(true);
    eq('#787 … the next window has the word once, no copy', await next(W, pid, tab), [['jejich', 'poslední slovo'], []]);
  }
  {
    // Written on while the queue is waited for: that too
    const { W } = await join('pCloseMore');
    slowQueue(40);
    word(W, 'první');
    const closing = cross(W);
    await wait(10);
    word(W, 'druhé');
    eq('#787 written on while it is waited for: waited for as well', [await closing, W.cloud.guestStored], [[true, []], true]);
    queueBack();
    await W.end();
  }
  // No room in the queue: the copy on the device has it, or what is written beside it – sent the next time
  for (const copy of [true, false]) {
    const pid = copy ? 'pCloseCopy' : 'pCloseTail';
    const { W, tab } = await join(pid);
    fullQueue();
    if (copy) tailFails(W);
    else copyFails(W);
    word(W, 'nevešlo se');
    eq(`#787 no room in the queue, ${copy ? 'the copy on the device has it' : 'nor in the copy, but beside it'}: not asked`, await cross(W), [true, []]);
    // (Read before the session ends: a window that is closed ends nothing.)
    const states = copy ? [(await getDoc(`y:u1:${pid}`))!.state!] : [server.get(pid)!, ...(await readTails('u1', pid)).map((x) => x.state)];
    const E = new SyncEngine();
    for (const s of states) Y.applyUpdate(E.doc, s);
    eq('#787 … it is on the device then', texts(E.read(shared(false))), ['jejich', 'nevešlo se']);
    queueBack();
    eq('#787 … the next window has the word once, no copy, and sends it', [...(await next(W, pid, tab)), (await outbox(pid)) > 0 || sentTo.includes(pid)], [['jejich', 'nevešlo se'], [], true]);
  }
  {
    // Beside the copy only asked of the database (no room in localStorage): not certain, asked
    const { W } = await join('pCloseAsked');
    fullQueue();
    copyFails(W);
    const set = localStorage.setItem;
    localStorage.setItem = (k: string, v: string) => {
      if (k.includes('ytail:')) throw new Error('plné');
      set.call(localStorage, k, v);
    };
    word(W, 'snad');
    const got = await cross(W);
    localStorage.setItem = set;
    eq('#787 the last words only asked of the database: not certain, asked', [got[0], got[1].length, got[1][0]?.includes(KEPT)], [false, 1, true]);
    queueBack();
    await W.end();
  }
  {
    // Written on while the backup is being written, no room in the queue: once more
    const { W } = await join('pCloseLate');
    fullQueue();
    copyFails(W);
    word(W, 'dřív');
    const settle = W.writer.settle.bind(W.writer);
    let late = true;
    W.writer.settle = async () => {
      const r = await settle();
      if (late) {
        late = false;
        W.type('pozdě');
        W.w.typed = false;
        await wait(5);
      }
      return r;
    };
    const got = await cross(W);
    const E = new SyncEngine();
    for (const s of [server.get('pCloseLate')!, ...(await readTails('u1', 'pCloseLate')).map((x) => x.state)]) Y.applyUpdate(E.doc, s);
    eq('#787 written while the backup was being written: on the device too', [got, texts(E.read(shared(false)))], [[true, []], ['jejich', 'dřív', 'pozdě']]);
    queueBack();
    await W.end();
  }
  // A colleague keeps writing while the window closes, no room in the queue: the own words are on the device all the same
  for (const copy of [true, false]) {
    const { W } = await join(copy ? 'pCloseBusyCopy' : 'pCloseBusyTail');
    fullQueue();
    word(W, 'moje');
    if (copy) {
      await W.cloud.guestAtClose(true);
      tailFails(W);
    }
    copyFails(W);
    const doc = (W.priv.session as unknown as { engine: { doc: Y.Doc } }).engine.doc;
    const colleague = new Y.Doc();
    const writes = () => {
      colleague.getMap('zkouška').set('n', colleague.getMap('zkouška').size + Math.random());
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(colleague), 'colleague');
    };
    if (copy) writes();
    const settle = W.writer.settle.bind(W.writer);
    W.writer.settle = async () => (writes(), settle());
    eq(`#787 a colleague keeps writing, the own words are ${copy ? 'in the copy' : 'beside it'}: not asked`, await cross(W), [true, []]);
    queueBack();
    await W.end();
  }
  {
    // Left on purpose, closed before the backup is written again: it says so, the next window doesn't join it by itself
    const { W, tab } = await join('pCloseLeft');
    word(W, 'před odpojením');
    await W.cloud.guestAtClose(true);
    await W.writer.write();
    const before = W.writer.settled;
    await W.cloud.leave();
    const got = await cross(W);
    await W.end();
    const N = open('LeftN', tab);
    N.signIn();
    await N.restore();
    eq('#787 disconnected and closed at once: not asked, stays disconnected, shown as it was', [before, got, N.priv.pendingShared ?? null, N.cloud.shownGuestPid ?? null, texts(N.w.shown)], [true, [true, []], null, null, ['jejich', 'před odpojením']]);
    await N.end();
  }
  {
    // … nowhere of these: only the window's backup, or nothing
    const { W, tab } = await join('pCloseFull');
    fullQueue();
    copyFails(W);
    tailFails(W);
    word(W, 'nikam');
    const [closed, asked] = await cross(W);
    eq('#787 no room for it but in the backup: asked, says so', [closed, asked.length, asked[0]?.includes(KEPT)], [false, 1, true]);
    const [shut, once] = await cross(W, true);
    eq('#787 … agreed: closed, asked once', [shut, once.length], [true, 1]);
    const room = backupFails(W);
    word(W, 'ani tam');
    const lost = await cross(W);
    eq('#787 … nor in the backup: asked, says it will be lost', [lost[0], lost[1].length, lost[1][0]?.includes(LOST)], [false, 1, true]);
    room();
    await W.writer.settle();
    queueBack();
    eq('#787 … the words are in a copy, never sent, as said', await next(W, 'pCloseFull', tab), [['jejich'], [['jejich', 'nikam', 'ani tam']]]);
  }
  {
    // Nothing is sent from here any more
    const { W } = await join('pCloseSafe');
    word(W, 'odeslané');
    await W.cloud.guestAtClose(false);
    const c = W.cloud as unknown as Record<string, unknown>;
    c.remoteApplyFailed = true;
    eq('#787 a colleague’s change could not be shown, the own words went before it: not asked', await cross(W), [true, []]);
    c.remoteApplyFailed = false;
    c.docTooNew = true;
    eq('#787 a newer app writes the project, nothing unsent: not asked', await cross(W), [true, []]);
    c.newerKeepOwn = true;
    let kept = () => {};
    c.newerKeeping = new Promise<void>((r) => (kept = r)).then(() => void (c.newerKeepOwn = false));
    const waiting = cross(W);
    await wait(10);
    kept();
    eq('#787 … what was not sent is being saved as a copy: waited for, not asked', await waiting, [true, []]);
    c.newerKeepOwn = c.newerCopyFailed = true;
    const got = await cross(W);
    eq('#787 … it has no copy: asked', [got[0], got[1].length, got[1][0]?.includes(KEPT)], [false, 1, true]);
    c.docTooNew = c.newerKeepOwn = c.newerCopyFailed = false;
    await W.end();
  }
  // The session ends (to be joined again) with words that have no room: just before the closing, or while it waits
  for (const when of ['before', 'meanwhile'] as const) {
    const { W } = await join(when === 'before' ? 'pCloseEnds' : 'pCloseEnded');
    fullQueue();
    syncQueue.enqueueAll = async () => (await wait(40), false);
    copyFails(W);
    tailFails(W);
    if (when === 'before') backupFails(W);
    word(W, 'konec relace');
    if (when === 'before') {
      void W.cloud.leaveForSwitch();
      const got = await cross(W);
      eq('#787 a session just left: what it could not store is known first', [got[0], got[1][0]?.includes(LOST)], [false, true]);
    } else {
      const closing = cross(W);
      await wait(10);
      void W.cloud.leaveForSwitch();
      eq('#787 the session ends while it is waited for: decided as not joined, the backup has it', await closing, [true, []]);
    }
    queueBack();
    await W.end();
  }
  {
    // What a further round waits for
    const { W } = await join('pCloseWaits');
    slowQueue(30);
    const idle = W.cloud.guestWaits(false, () => false);
    word(W, 'na cestě');
    const under = [W.cloud.guestWaits(false, () => true), W.cloud.guestWaits(true, () => true)];
    await W.cloud.guestAtClose(false);
    const after = W.cloud.guestWaits(false, () => false);
    queueBack();
    await W.cloud.leaveForSwitch();
    const same = W.cloud.guestWaits(false, () => false);
    W.w.shown = { ...W.w.shown, blocks: [...W.w.shown.blocks, { id: 'po', type: 'action', text: 'po odchodu' } as Block] };
    eq('#787 waits: edits on their way; not joined – changed and not in the backup', [idle, under, after, same, W.cloud.guestWaits(false, () => false), W.cloud.guestWaits(false, () => true)], [false, [true, true], false, false, true, false]);
    await W.end();
  }
  {
    // Shown, not joined (#767): the window's backup carries what was written
    const pid = 'pCloseApart';
    const tab = new FakeStorage();
    await joinedOnce(pid, false, tab);
    const W = open('ApartB', tab);
    W.signIn();
    await W.restore();
    W.w.dirty = true;
    const room = backupFails(W);
    eq('#787 not joined, nothing written: never asked', await cross(W), [true, []]);
    word(W, 'bez připojení');
    const lost = await cross(W);
    eq('#787 not joined, no room for the backup: asked, says it will be lost', [lost[0], lost[1].length, lost[1][0]?.includes(LOST)], [false, 1, true]);
    room();
    eq('#787 not joined, the backup has it: not asked', await cross(W), [true, []]);
    eq('#787 … it is in a copy once the project is joined', await next(W, pid, tab), [['jejich'], [['jejich', 'bez připojení']]]);
  }
  {
    // Never to be joined again (no access, the sharing ended): the window's backup has it
    const { W, tab } = await join('pCloseNever');
    word(W, 'zbylo tu');
    await W.cloud.leave();
    eq('#787 not to be joined any more, the backup has it: not asked', await cross(W), [true, []]);
    const room = backupFails(W);
    word(W, 'a tohle');
    const got = await cross(W);
    eq('#787 … no room for the backup: asked, says it will be lost', [got[0], got[1].length, got[1][0]?.includes(LOST)], [false, 1, true]);
    room();
    await W.writer.settle();
    await W.end();
    const N = open('NeverN', tab);
    N.signIn();
    await N.restore();
    eq('#787 … the next window shows it', texts(N.w.shown), ['jejich', 'zbylo tu', 'a tohle']);
    await N.end();
  }
  {
    // An own project saved nowhere: as before
    const W = open('CloseOwn', new FakeStorage());
    W.signIn();
    eq('#787 an own project, unchanged: not asked', await cross(W), [true, []]);
    W.w.dirty = true;
    eq('#787 an own project saved nowhere: its question', await cross(W), [false, ['Projekt není uložený. Opravdu chcete okno zavřít?']]);
    await W.end();
  }
}

// main.ts wires it the same way
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const fn = (from: string) => main.slice(main.indexOf(from), main.indexOf('\n}', main.indexOf(from)));
  const rename = fn('async function cmdRename()') + fn('async function renameNow(');
  eq('main.ts: renamed in a window read-only meanwhile – said (#787)', /if \(!still\(\)\) return showNotice\(OTHER_PROJECT, 0\);[^\n]*\n[^\n]*renameShared\(\);[^\n]*\n  if \(isReadOnly\(\)\) return showNotice\(NOW_READONLY, 0\);\n  await renameProject\(name\);/.test(fn('async function cmdRename()')), true);
  eq('main.ts: the backup, the copy and the project’s turn', [
    main.includes('unsent: () => cloud.guestUnsent(state.localEdit),'),
    /keepGuestCopy: async \(uid, pid\) => \{[\s\S]{0,300}keepGuestCopy\(uid, pid, title, p\)[\s\S]{0,60}copiedTell = unjoinedCopyNote\(title\);/.test(main),
    fn('function loadProject(').includes('if (!same) anotherProject();'),
    fn('async function openShared(').includes('cloud.openCloud(pid, false, false, true)'),
  ], [true, true, true, true]);
  eq('main.ts: no question about the open project compares its object', [(rename.match(/sameProjectStill\(\)/g) ?? []).length, fn('async function cmdRename()').lastIndexOf('if (cloud.isGuest)') > fn('async function cmdRename()').indexOf('if (!still())'), main.includes('else bibleView.loadedAgain(was);'), main.includes('conflictPanel.discardPending(same);') && main.includes("else if (neverJoined(opened)) showUrgent(UNJOINED + (opened.older ? OLDER_NOTE : ''), true);"), fn('async function openBranchAsNew(').includes('sameProjectStill()'), /state\.project [!=]== (asked|renamed|shown)\b/.test(main)], [2, true, true, true, true, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
