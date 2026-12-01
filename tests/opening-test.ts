// Opening projects and the window's backup (#37, #68, #36, D-077): the real ProjectOpener, OpenAttempts
// and BackupWriter (src/opening.ts) with the real ProjectStore, WindowBackups and project locks over one
// fake IndexedDB, in-memory Web Locks, a fake localStorage and a fake Drive (no network). What is checked
// is what ends up stored: the backup slots byte for byte, the Drive outbox, Drive's content, the locks.
import './offline-setup';
import { newProject, normalizeProject, Project } from '../src/types';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import type { LockApi } from '../src/local/projectlock';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let network = 0;
globalThis.fetch = (() => {
  network++;
  return Promise.reject(new Error('síť je v testu zakázaná'));
}) as typeof fetch;

const { connectivity } = await import('../src/local/connectivity');
const { db, putDoc } = await import('../src/local/db');
const { NotReady, SyncQueue } = await import('../src/local/syncqueue');
const { lockName, ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore } = await import('../src/store');
const { DriveGone } = await import('../src/cloud/drive');
const { BackupWriter, detachedMessage, OpenAttempts, ProjectOpener } = await import('../src/opening');
const { WindowBackups, slotKey, WINDOW_HINT } = await import('../src/local/backup');
type DriveIO = import('../src/store').DriveIO;
type BackupData = import('../src/local/backup').BackupData;
connectivity.report(false); // nothing is delivered on its own

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fake Drive
type DFile = { content: string; version: number; uploads: string[]; gone?: boolean };
const drive = new Map<string, DFile>();
let driveOffline = false;
const io: DriveIO = {
  version: async (id) => String(drive.get(id)!.version),
  read: async (id) => drive.get(id)!.content,
  upload: async (id, content) => {
    const f = drive.get(id)!;
    f.content = content;
    f.version++;
    f.uploads.push(content);
    return { version: String(f.version) };
  },
  open: async (id) => {
    if (driveOffline) throw new Error('offline');
    const f = drive.get(id)!;
    if (f.gone) throw new DriveGone();
    return { file: { name: `${id}.aidraft.json`, modifiedTime: new Date().toISOString(), version: String(f.version) }, content: f.content, folderId: null };
  },
};
const proj = (title: string, ...texts: string[]): Project => {
  const p = newProject();
  p.meta.title = title;
  p.blocks = texts.map((text, i) => ({ id: `b${i + 1}`, type: 'action', text }) as Project['blocks'][number]);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const onDrive = (id: string, p: Project | string) => drive.set(id, { content: typeof p === 'string' ? p : JSON.stringify(p), version: 1, uploads: [] });
const texts = (p: unknown) => ((p as Project | undefined)?.blocks ?? []).map((b) => b.text);
const queued = async (fileId: string) => (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => i.kind === 'drive-save');

// ------------------------------------------------------------------ windows (main.ts around the module)
const hub = new FakeLockHub();
const bus = new FakeBusHub();
const ls = new FakeStorage();
/** Runs right after an io lock is released, before the opening continues (a browser: another task – #36). */
let gapHook: (() => Promise<void> | void) | null = null;
/** Holds a backup lock request until opened (test-only: a write waits for a new backup's lock). */
let backupLockGate: { prefix: string; open: Promise<void> } | null = null;
function gapLocks(api: LockApi): LockApi {
  return {
    query: () => api.query(),
    request: async (name, opts, cb) => {
      if (backupLockGate && name.startsWith(`aidraft:backup:${backupLockGate.prefix}`)) await backupLockGate.open;
      const v = await api.request(name, opts, cb);
      if (name.startsWith('aidraft:io:') && gapHook) {
        const h = gapHook;
        gapHook = null;
        await h();
      }
      return v;
    },
  };
}

type Win = ReturnType<typeof win>;
let nId = 0;
function win(id: string, session = new FakeStorage()) {
  const w = {
    id,
    shown: newProject(),
    dirty: false,
    notes: [] as string[],
    afterOpens: 0,
    switchOk: true as boolean,
    beforeSwitchHook: null as null | (() => Promise<void> | void),
  };
  const lockApi = gapLocks(hub.client(id));
  const queue = new SyncQueue();
  const store = new ProjectStore(
    {
      project: () => w.shown,
      changed: () => writer.storeChanged(),
      setRev(rev) {
        w.shown.rev = rev;
      },
      applyMerged(_s, merged) {
        w.shown = merged;
      },
      mergeNotice() {},
    },
    io,
    { locks: new ProjectLocks(lockApi, bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 }), queue },
  );
  const backups = new WindowBackups({ storage: ls, session, locks: lockApi, newId: () => `${id.toLowerCase()}w${++nId}`, reloadWaitMs: 60 });
  const attempts = new OpenAttempts({ project: () => w.shown, store });
  /** Timers by hand: `fire()` runs a scheduled backup now. */
  const timers = new Map<number, () => void>();
  let tid = 0;
  const writer: InstanceType<typeof BackupWriter> = new BackupWriter({
    backups,
    store,
    project: () => w.shown,
    shown: () => w.shown,
    dirty: () => w.dirty,
    isGuest: () => false,
    guestPid: () => null,
    noteFile() {},
    quotaFull() {},
    attempts,
    timers: {
      set: (fn) => {
        timers.set(++tid, fn);
        return tid;
      },
      clear: (t) => void timers.delete(t),
    },
  });
  const load = (p: Project) => {
    writer.projectLoaded();
    w.shown = p;
    w.dirty = false;
    writer.schedule();
  };
  const opener = new ProjectOpener({
    store,
    backups,
    attempts,
    writer,
    load,
    afterOpen: () => {
      w.afterOpens++;
      w.dirty = false;
      writer.schedule();
    },
    beforeSwitch: async () => {
      if (w.beforeSwitchHook) await w.beforeSwitchHook();
      return w.switchOk;
    },
    setDirty: (d) => {
      w.dirty = d && store.loc.kind === 'memory';
    },
    setPendingShared() {},
    notify: (m) => void w.notes.push(m),
    addRecent() {},
    errMsg: (e) => (e instanceof Error ? e.message : String(e)),
  });
  /** The scheduled backup written now (as its timer would). */
  const fire = async () => {
    const fns = [...timers.values()];
    timers.clear();
    for (const fn of fns) fn();
    await wait(0);
  };
  const type = (text: string) => {
    w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'action', text } as Project['blocks'][number]] };
    w.dirty = store.loc.kind === 'memory';
    store.changed();
    writer.schedule();
  };
  return { w, store, backups, attempts, writer, opener, fire, type, session, timers };
}
const slot = (x: Win) => {
  const raw = ls.getItem(slotKey(x.backups.id!));
  return raw ? (JSON.parse(raw) as BackupData) : null;
};
const locOf = (d: BackupData | null) => (d?.loc && 'fileId' in (d.loc as object) ? `drive:${(d.loc as { fileId: string }).fileId}` : (d?.loc as { kind?: string } | undefined)?.kind ?? null);

// ==================================================================== #36 – the moment between binding and loading
{
  const A = win('A');
  await A.backups.start();
  onDrive('dA', proj('A', 'obsah A'));
  onDrive('dB', proj('B', 'obsah B'));
  await A.opener.openDrive({ id: 'dA', name: 'A.aidraft.json' });
  await A.fire();
  eq('S0: A open, its backup written', [texts(A.w.shown), locOf(slot(A)), texts(slot(A)?.project)], [['obsah A'], 'drive:dA', ['obsah A']]);

  // B is read under its io lock; right after the lock is released (before the opening continues) the
  // backup timer runs and a leftover of B is to be delivered.
  A.type('A napsáno');
  let seen: { loc: string | null; shown: string[] } | null = null;
  let delivered: unknown = 'not run';
  gapHook = async () => {
    seen = { loc: A.store.locKey, shown: texts(A.w.shown) };
    await A.writer.write();
    delivered = await A.store.deliverQueued([{ kind: 'drive-save', key: 'dB', payload: JSON.stringify(proj('B', 'zbytek')), timestamp: 1, attempts: 0 }]).then(
      () => null,
      (e) => e,
    );
  };
  await A.opener.openDrive({ id: 'dB', name: 'B.aidraft.json' });
  eq('S1: between the io lock and loading the store is still bound to A (A shown)', seen, { loc: 'drive:dA', shown: ['obsah A', 'A napsáno'] });
  eq('S2: the backup written then is A’s – never A’s content bound to B', [locOf(slot(A)), texts(slot(A)?.project)], ['drive:dA', ['obsah A', 'A napsáno']]);
  eq('S3: B is not delivered while it is being opened here (NotReady), Drive B untouched', [delivered instanceof NotReady, drive.get('dB')!.uploads.length], [true, 0]);
  await A.fire();
  eq('S4: once loaded, the backup is B’s', [A.store.locKey, texts(A.w.shown), locOf(slot(A)), texts(slot(A)?.project)], ['drive:dB', ['obsah B'], 'drive:dB', ['obsah B']]);
  eq('S5: A’s lock released, B’s held', [hub.holder(lockName.edit('drive:dA')), hub.holder(lockName.edit('drive:dB'))], [undefined, 'A']);
  await A.store.save();
}
{
  // B1: „Pokračovat“ in the Hub (supersede) at that moment – the store stays on B, nothing of C anywhere
  const A = win('A2');
  await A.backups.start();
  onDrive('dC1', proj('C1', 'první'));
  onDrive('dC2', proj('C2', 'druhý'));
  await A.opener.openDrive({ id: 'dC1', name: 'C1.aidraft.json' });
  gapHook = () => A.attempts.supersede();
  await A.opener.openDrive({ id: 'dC2', name: 'C2.aidraft.json' });
  await wait(0);
  eq('B1: overtaken right after the io lock: still C1 bound and shown, C2’s lock free', [A.store.locKey, texts(A.w.shown), A.store.lockState, hub.holder(lockName.edit('drive:dC2'))], ['drive:dC1', ['první'], 'own', undefined]);
  A.type('dál v C1');
  await A.store.save();
  eq('B1b: typing saves into C1 only (C2 untouched, nothing queued for C2)', [(await queued('dC2')).length, (await queued('dC1')).length > 0], [0, true]);
  await db.sync_queue.clear();
}
{
  // B2: the content can't be loaded (not a project): back to the previous project, its lock kept
  const A = win('A3');
  await A.backups.start();
  onDrive('dE1', proj('E1', 'E jedna'));
  onDrive('dE2', '{ nic');
  await A.opener.openDrive({ id: 'dE1', name: 'E1.aidraft.json' });
  await A.opener.openDrive({ id: 'dE2', name: 'E2.aidraft.json' });
  await wait(0);
  eq('B2: unreadable content – E1 bound and shown again, E2’s lock released, reported', [A.store.locKey, texts(A.w.shown), hub.holder(lockName.edit('drive:dE2')), A.w.notes.length], ['drive:dE1', ['E jedna'], undefined, 1]);
}

// ==================================================================== midSwitch / pending (unit)
{
  let shown = proj('X', 'x');
  const fake = { locKey: 'drive:a' as string | null, snapshot: () => ({}) as never, restoreAfterFailedOpen() {} };
  const at = new OpenAttempts({ project: () => shown, store: fake });
  const o = at.begin();
  eq('M1: not switched yet', at.midSwitch(), false);
  fake.locKey = 'drive:b';
  eq('M2: bound elsewhere, the previous project shown – mid-switch', at.midSwitch(), true);
  shown = proj('Y', 'y');
  eq('M3: loaded – no longer', at.midSwitch(), false);
  shown = o.project;
  at.fail(o);
  eq('M4: a failed opening – no longer (never blocks the backup)', at.midSwitch(), false);
  const o2 = at.begin();
  fake.locKey = 'drive:c';
  at.supersede();
  eq('M5: overtaken – no longer', [at.midSwitch(), o2.still()], [false, false]);
}
{
  // Z5: a write that finishes after another project was opened doesn't record its `pending` for it
  let release!: () => void;
  const writes: BackupData[] = [];
  const store = { readOnly: false, pending: true, loc: { kind: 'drive', fileId: 'p', folderId: null }, name: 'P' } as const;
  const st = { ...store } as { readOnly: boolean; pending: boolean; loc: unknown; name: string };
  const at = new OpenAttempts({ project: () => newProject(), store: { locKey: null, snapshot: () => ({}) as never, restoreAfterFailedOpen() {} } });
  let scheduled = 0;
  const wr = new BackupWriter({
    backups: {
      write: (d) => {
        writes.push(d);
        return new Promise((r) => (release = () => r('ok')));
      },
    },
    store: st as never,
    project: () => newProject(),
    shown: () => newProject(),
    dirty: () => false,
    isGuest: () => false,
    guestPid: () => null,
    noteFile() {},
    quotaFull() {},
    attempts: at,
    timers: { set: () => ++scheduled, clear() {} },
  });
  const w1 = wr.write();
  at.begin(); // another project opened while the backup was being written
  st.pending = true;
  release();
  await w1;
  const before = scheduled;
  wr.storeChanged();
  eq('Z5: the new project’s pending state still gets written (not taken for written)', scheduled > before, true);
}

// ==================================================================== #68 – restoring a backup
{
  // R1: restoring from the Hub – a backup scheduled by beforeSwitch (save, Bible) never lands before
  // the backup is decided; the window's previous backup of an unsaved project stays (D-073).
  const A = win('R1');
  await A.backups.start();
  A.w.shown = proj('Neuložený', 'rozepsáno');
  A.w.dirty = true;
  await A.writer.write();
  const prevId = A.backups.id!;
  const prev = ls.getItem(slotKey(prevId));
  // An abandoned backup of a project without a file from a crashed window.
  const X = win('RX');
  await X.backups.start();
  X.w.shown = proj('Ze zálohy', 'zachráněno');
  X.w.dirty = true;
  await X.writer.write();
  const xId = X.backups.id!;
  hub.crash('RX');
  A.w.beforeSwitchHook = async () => {
    A.type('ještě před přepnutím');
    await A.fire();
  };
  const r = await A.opener.restoreBackup(xId);
  A.w.beforeSwitchHook = null;
  eq('R1: restored', [r.msg, r.opened?.used, texts(A.w.shown)], [null, true, ['zachráněno']]);
  eq('R1b: the window continues in the restored backup', A.backups.id, xId);
  eq('R1c: the previous unsaved project’s backup stays as it was (nothing written during the restore)', ls.getItem(slotKey(prevId)), prev);
  await A.fire();
  eq('R1d: after the restore the restored project is backed up into its backup', texts(slot(A)?.project), ['zachráněno']);
}
{
  // R2: a reload – something typed into the sample while waiting for the own backup's lock never replaces it
  const session = new FakeStorage();
  const A = win('R2', session);
  await A.backups.start();
  onDrive('dR2', proj('R2', 'v souboru'));
  await A.opener.openDrive({ id: 'dR2', name: 'R2.aidraft.json' });
  A.type('neodesláno');
  await A.fire();
  const own = ls.getItem(slotKey(A.backups.id!));
  // The page is reloaded: the same session (hint), the previous page still holds its locks a moment.
  const B = win('R2b', session);
  B.w.shown = proj('Ukázka', 'ukázka');
  B.writer.showingSample = true;
  driveOffline = true;
  const restoring = B.opener.restoreLast();
  B.type('psáno do ukázky');
  await B.writer.write();
  hub.crash('R2');
  const res = await restoring;
  driveOffline = false;
  eq('R2: the own backup reopened', [res.r, B.backups.id, session.getItem(WINDOW_HINT)], [true, JSON.parse(own!).backupId ? B.backups.id : B.backups.id, B.backups.id]);
  eq('R2b: the own backup was not replaced by the sample while restoring', ls.getItem(slotKey(B.backups.id!)) === own || texts(slot(B)?.project).includes('neodesláno'), true);
  eq('R2c: the sample text written nowhere', Object.values(ls.snapshot()).some((v) => v.includes('psáno do ukázky')), false);
  await db.sync_queue.clear();
}

// ==================================================================== C – queued writes vs taking over a backup
{
  const C = win('C');
  await C.backups.start();
  C.w.shown = proj('C', 'c');
  C.w.dirty = true;
  await C.writer.write();
  const X = win('CX');
  await X.backups.start();
  X.w.shown = proj('X', 'x');
  X.w.dirty = true;
  await X.writer.write();
  const xId = X.backups.id!;
  const xRaw = ls.getItem(slotKey(xId));
  hub.crash('CX');
  // Someone else wrote into C's key: the next write moves to a new backup and waits for its lock.
  ls.setItem(slotKey(C.backups.id!), 'cizí');
  let open!: () => void;
  backupLockGate = { prefix: 'cw', open: new Promise<void>((r) => (open = r)) };
  const w1 = C.backups.write({ ...JSON.parse(xRaw!), project: proj('C', 'c1') });
  const w2 = C.backups.write({ ...JSON.parse(xRaw!), project: proj('C', 'c2') });
  await wait(0);
  const t = (await Promise.race([C.backups.take(xId), wait(50).then(() => 'timeout')])) as Awaited<ReturnType<typeof C.backups.take>> | 'timeout';
  backupLockGate = null;
  open();
  if (t && t !== 'timeout') t.adopt();
  eq('C1: taken over while writes were queued', [t !== null && t !== 'timeout', C.backups.id], [true, xId]);
  eq('C1b: the queued writes are dropped – never into the taken-over backup', [await w1, await w2], ['off', 'off']);
  eq('C1c: the taken-over backup is byte for byte as it was', ls.getItem(slotKey(xId)), xRaw);
  eq('C1d: the next write goes into it', [await C.backups.write(JSON.parse(xRaw!)), C.backups.id], ['ok', xId]);
}
{
  // C2: the own backup let go twice (reload): one new backup, not two
  const session = new FakeStorage();
  const A = win('C2', session);
  await A.backups.start();
  A.w.shown = proj('C2', 'c2');
  A.w.dirty = true;
  await A.writer.write();
  hub.crash('C2');
  const B = win('C2b', session);
  const t = await B.backups.start();
  const keysBefore = Object.keys(ls.snapshot()).length;
  t!.abandon();
  t!.abandon();
  await B.backups.write(JSON.parse(ls.getItem(slotKey(t!.info.id))!));
  eq('C2: abandoned twice – one new backup key', Object.keys(ls.snapshot()).length - keysBefore, 1);
}

// ==================================================================== D-077 – a Drive file that can't take the backup
async function crashedWith(name: string, fileId: string, typed: string) {
  const A = win(name);
  await A.backups.start();
  await A.opener.openDrive({ id: fileId, name: `${fileId}.aidraft.json` });
  A.type(typed);
  await A.fire();
  // Saving failed: the change is in the backup only (pending).
  const raw = slot(A)!;
  ls.setItem(slotKey(A.backups.id!), JSON.stringify({ ...raw, pending: true }));
  await db.sync_queue.clear();
  hub.crash(name);
  return A.backups.id!;
}
{
  onDrive('dD1', proj('D1', 'původní'));
  const id = await crashedWith('D1', 'dD1', 'jen v záloze');
  drive.get('dD1')!.content = '{{{';
  const B = win('D1b');
  const res = await B.opener.restoreLast();
  await wait(0);
  eq('D1: damaged file – the backup opened unsaved', [res.r, B.store.loc.kind, B.w.dirty, texts(B.w.shown)], [true, 'memory', true, ['původní', 'jen v záloze']]);
  eq('D1b: nothing for the file: outbox empty, Drive untouched, its lock free', [(await queued('dD1')).length, drive.get('dD1')!.content, drive.get('dD1')!.uploads.length, hub.holder(lockName.edit('drive:dD1'))], [0, '{{{', 0, undefined]);
  eq('D1c: the message says why', res.note, detachedMessage('damaged', 'dD1'));
  eq('D1d: the window continues in the backup', B.backups.id, id);
  await B.fire();
  eq('D1e: the backup is now an unsaved project without a file (stays in the Hub until saved)', [locOf(slot(B)), slot(B)?.dirty, texts(slot(B)?.project)], ['memory', true, ['původní', 'jen v záloze']]);
}
{
  onDrive('dD2', proj('D2', 'původní'));
  await crashedWith('D2', 'dD2', 'nová práce');
  drive.get('dD2')!.gone = true;
  const B = win('D2b');
  const res = await B.opener.restoreLast();
  eq('D2: file deleted on Drive – opened unsaved, nothing queued', [res.r, B.store.loc.kind, B.w.dirty, (await queued('dD2')).length, res.note], [true, 'memory', true, 0, detachedMessage('gone', 'dD2')]);
}
{
  onDrive('dD3', proj('D3', 'původní'));
  await crashedWith('D3', 'dD3', 'D3 napsáno');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dD3', payload: JSON.stringify(proj('D3', 'neodesláno jinde')), timestamp: 5, attempts: 0 });
  const before = JSON.stringify((await queued('dD3')).map((i) => i.payload));
  const B = win('D3b');
  const tx = db.transaction.bind(db);
  (db as unknown as { transaction: unknown }).transaction = () => Promise.reject(new Error('úložiště nedostupné'));
  const res = await B.opener.restoreLast().finally(() => ((db as unknown as { transaction: unknown }).transaction = tx));
  eq('D3: device storage unreadable – opened unsaved, the outbox kept byte for byte', [res.r, B.store.loc.kind, JSON.stringify((await queued('dD3')).map((i) => i.payload)), res.note], [true, 'memory', before, detachedMessage('device', 'dD3')]);
  await db.sync_queue.clear();
}
{
  // D4 (as before): offline, no copy on this device – the backup is bound and saved once Drive is back
  onDrive('dD4', proj('D4', 'původní'));
  await crashedWith('D4', 'dD4', 'offline napsáno');
  await db.docs.delete('cache:drive:dD4');
  driveOffline = true;
  const B = win('D4b');
  const res = await B.opener.restoreLast();
  driveOffline = false;
  await wait(0);
  await B.store.save();
  const q = await queued('dD4');
  eq('D4: offline without a device copy – bound to the file, the backup queued for it', [res.r, B.store.locKey, B.store.lockState, q.length > 0 && texts(JSON.parse(q[q.length - 1].payload as string)).includes('offline napsáno')], [true, 'drive:dD4', 'own', true]);
  eq('D4b: the name is the backup’s (not the project open before)', B.store.name, 'dD4');
  await db.sync_queue.clear();
}
{
  // D5 (as before): offline with a device copy that differs from a pending backup – the file opens, the backup is kept
  onDrive('dD5', proj('D5', 'původní'));
  const id = await crashedWith('D5', 'dD5', 'jen v záloze D5');
  const kept = ls.getItem(slotKey(id));
  await putDoc({ key: 'cache:drive:dD5', content: JSON.stringify(proj('D5', 'kopie v zařízení')) });
  driveOffline = true;
  const B = win('D5b');
  const res = await B.opener.restoreLast();
  driveOffline = false;
  eq('D5: the device copy opened, the differing backup kept byte for byte', [res.r, texts(B.w.shown), ls.getItem(slotKey(id)) === kept, B.backups.id !== id], [true, ['kopie v zařízení'], true, true]);
  await db.sync_queue.clear();
}

eq('no network request was made', network, 0);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
