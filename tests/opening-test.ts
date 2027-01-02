// Opening projects and the window's backup (#37, #68, #36, D-077): the real ProjectOpener, OpenAttempts
// and BackupWriter (src/opening.ts) with the real ProjectStore, WindowBackups and project locks over one
// fake IndexedDB, in-memory Web Locks, a fake localStorage and a fake Drive (no network). What is checked
// is what ends up stored: the backup slots byte for byte, the Drive outbox, Drive's content, the locks.
import './offline-setup';
import { emptyMeta, newProject, normalizeProject, Project } from '../src/types';
import { toFdx } from '../src/fdx';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { errText } from '../src/local/access';
import type { LockApi } from '../src/local/projectlock';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let network = 0;
globalThis.fetch = (() => {
  network++;
  return Promise.reject(new Error('síť je v testu zakázaná'));
}) as typeof fetch;

const { connectivity } = await import('../src/local/connectivity');
const { currentAccount, db, putDoc, setCurrentAccount } = await import('../src/local/db');
// Drive rows and saves are an account's (D-080): the tests run signed in as a test account.
(await import('../src/local/db')).setCurrentAccount('uT');
const { NotReady, SyncQueue } = await import('../src/local/syncqueue');
const { lockName, ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore } = await import('../src/store');
const { DriveGone, DriveTooLarge } = await import('../src/cloud/drive');
const { BackupWriter, detachedMessage, neverJoined, OpenAttempts, ProjectOpener, saveAsStep } = await import('../src/opening');
const { ImportError } = await import('../src/scriptimport');
const { merge3 } = await import('../src/local/merge');
const { bigBackups } = await import('../src/local/bigbackup');
const { asideUid, LEGACY_KEY, LEGACY_ID, OPEN_PREFIX, TOLD_KEY, WindowBackups, slotKey, WINDOW_HINT } = await import('../src/local/backup');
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
type DFile = { content: string; version: number; uploads: string[]; gone?: boolean; tooLarge?: boolean };
const drive = new Map<string, DFile>();
let driveOffline = false;
/** Opening a Drive file waits for it (test-only: a request that hangs). */
let openGate: Promise<void> | null = null;
/** An upload waits for it, told once it began (#683: another window's delivery in the middle). */
let uploadGate: { began: () => void; open: Promise<void> } | null = null;
/** The delivery's reading of Drive's version waits for it (#683), told once it began. */
let readGate: { began: () => void; open: Promise<void> } | null = null;
/** How many Drive projects were downloaded (#229: before or after the open project is left). */
let driveOpens = 0;
const io: DriveIO = {
  version: async (id) => String(drive.get(id)!.version),
  read: async (id) => {
    const g = readGate;
    if (g) {
      g.began();
      await g.open;
    }
    return drive.get(id)!.content;
  },
  upload: async (id, content) => {
    const g = uploadGate;
    if (g) {
      g.began();
      await g.open;
    }
    const f = drive.get(id)!;
    f.content = content;
    f.version++;
    f.uploads.push(content);
    return { version: String(f.version) };
  },
  copy: async () => undefined,
  open: async (id) => {
    driveOpens++;
    if (openGate) await openGate;
    if (driveOffline) throw new Error('offline');
    const f = drive.get(id)!;
    if (f.gone) throw new DriveGone();
    if (f.tooLarge) throw new DriveTooLarge();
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
// What a test takes out of localStorage is gone for good: its journal in the database too (#826).
{
  const remove = ls.removeItem.bind(ls);
  ls.removeItem = (k) => (remove(k), k.startsWith(`${LEGACY_KEY}:`) ? bigBackups().unlog!(k.slice(LEGACY_KEY.length + 1)) : undefined);
}
/** Runs right after an io lock is released, before the opening continues (a browser: another task – #36). */
let gapHook: (() => Promise<void> | void) | null = null;
/** Holds a backup lock request until opened (test-only: a write waits for a new backup's lock). */
let backupLockGate: { prefix: string; open: Promise<void> } | null = null;
/** Requests of a lock of exactly this name (after `skip` of them) wait until opened (test-only). */
let lockGate: { name: string; open: Promise<void>; skip?: number } | null = null;
function gapLocks(api: LockApi): LockApi {
  return {
    query: () => api.query(),
    request: async (name, opts, cb) => {
      if (backupLockGate && name.startsWith(`aidraft:backup:${backupLockGate.prefix}`)) await backupLockGate.open;
      if (lockGate && name === lockGate.name && lockGate.skip) lockGate.skip--;
      else if (lockGate && name === lockGate.name) await lockGate.open; // every request until the test opens it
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
function win(id: string, session = new FakeStorage(), opts: { noLocks?: boolean; refuse?: boolean; track?: boolean; noCloud?: boolean; account?: () => string | null } = {}) {
  const w = {
    id,
    pendingShared: undefined as string | null | undefined,
    copyOwner: null as string | null,
    shown: newProject(),
    dirty: false,
    notes: [] as string[],
    /** What was said not to be backed up (#652). */
    unkept: [] as string[],
    afterOpens: 0,
    switchOk: true as boolean,
    beforeSwitchHook: null as null | (() => Promise<void> | void),
    /** #229: the live session joined again (the opener's `rejoin`). */
    rejoins: 0,
    /** #229: the next load fails before anything is shown (test-only). */
    loadFails: false,
    /** #536: a script import runs (the import gate's `busy`). */
    importing: false,
    /** #683: merges as the app does – what was typed meanwhile stays. */
    realMerge: false,
    /** #683: runs right after a project is loaded (a click before the opening ended). */
    onLoad: null as null | (() => void),
    /** #683: what the Projects page was told about the project being opened. */
    phases: [] as string[],
    /** #761: before leaving and at each load – is it the project shown already (what is written and not sent stays)? */
    asked: [] as boolean[],
    loads: [] as boolean[],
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
      applyMerged(s, merged) {
        w.shown = w.realMerge ? merge3(s, w.shown, merged).project : merged;
      },
      mergeNotice() {},
    },
    io,
    { locks: new ProjectLocks(lockApi, bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 }), queue },
  );
  const refused: LockApi = { request: () => Promise.reject(new Error('refused')), query: () => lockApi.query() };
  /** What goes to the database without anybody waiting: the journal, and a row removed once the journal names it no more (#826). */
  const busy = new Set<Promise<unknown>>();
  const seen = <T>(p: Promise<T>): Promise<T> => (busy.add(p), void p.finally(() => busy.delete(p)), p);
  const real = bigBackups();
  const big = { ...real, log: (...a: Parameters<NonNullable<typeof real.log>>) => seen(real.log!(...a)), remove: (k: string) => seen(real.remove(k)) };
  const idle = async () => {
    do {
      await Promise.all(busy);
      await wait(0);
    } while (busy.size);
  };
  const backups = new WindowBackups({ storage: ls, session, locks: opts.noLocks ? null : opts.refuse ? refused : lockApi, newId: () => `${id.toLowerCase()}w${++nId}`, reloadWaitMs: 60, big, noCloud: opts.noCloud, ...(opts.track ? { track: true } : {}), ...(opts.account ? { account: opts.account } : {}) });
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
    copyOwner: () => w.copyOwner,
    noteFile() {},
    quotaFull: (what) => void w.unkept.push(what),
    attempts,
    timers: {
      set: (fn) => {
        timers.set(++tid, fn);
        return tid;
      },
      clear: (t) => void timers.delete(t),
    },
  });
  const load = (p: Project, same = false) => {
    w.loads.push(same);
    if (w.loadFails) {
      w.loadFails = false;
      throw new Error('vykreslení selhalo');
    }
    writer.projectLoaded();
    w.shown = p;
    w.dirty = false;
    writer.schedule();
    w.onLoad?.();
  };
  const opener: InstanceType<typeof ProjectOpener> = new ProjectOpener({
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
    beforeSwitch: async (same = false) => {
      w.asked.push(same);
      if (w.beforeSwitchHook) await w.beforeSwitchHook();
      return w.switchOk;
    },
    rejoin: () => void w.rejoins++,
    setDirty: (d) => {
      w.dirty = d && store.loc.kind === 'memory';
    },
    setPendingShared(pid) {
      w.pendingShared = pid;
    },
    setCopyOwner(uid) {
      w.copyOwner = uid;
    },
    notify: (m) => void w.notes.push(m),
    addRecent() {},
    errMsg: errText, // as the app's
    importing: () => w.importing,
    noCloud: opts.noCloud,
    startChanged: () => {
      const o = opener.starting;
      w.phases.push(o ? `${o.phase}:${o.title}${o.go ? ':go' : ''}` : '-');
    },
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
  return { idle, w, store, backups, attempts, writer, opener, fire, type, session, timers };
}
const slot = (x: Win) => {
  const raw = ls.getItem(slotKey(x.backups.id!));
  return raw ? (JSON.parse(raw) as BackupData) : null;
};
const locOf = (d: BackupData | null) => (d?.loc && 'fileId' in (d.loc as object) ? `drive:${(d.loc as { fileId: string }).fileId}` : (d?.loc as { kind?: string } | undefined)?.kind ?? null);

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
  A.store.set({ kind: 'memory' }, 'konec'); // no autosave left running in the "crashed" window
  hub.crash(name);
  return A.backups.id!;
}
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
  eq('B2b: E1 stays editable here (its lock)', [A.store.lockState, hub.holder(lockName.edit('drive:dE1'))], ['own', 'A3']);
}
{
  // #78: a project opened before, damaged on Drive since: not opened, the device copy and base stay
  // the last good version, nothing queued, a plain message (not the parser's)
  const A = win('A78');
  await A.backups.start();
  onDrive('dE78', proj('E78', 'dobrá verze'));
  onDrive('dO78', proj('O78', 'jiný projekt'));
  await A.opener.openDrive({ id: 'dE78', name: 'E78.aidraft.json' });
  await A.opener.openDrive({ id: 'dO78', name: 'O78.aidraft.json' });
  await wait(0);
  const rows = async () => JSON.stringify([await db.docs.get('base:drive:uT:dE78'), await db.docs.get('cache:drive:uT:dE78')]);
  const before = await rows();
  for (const bad of ['{"format":"aidraft","blocks":[{"id', '', 'null', '{"format":"aidraft","version":1}']) {
    drive.get('dE78')!.content = bad;
    drive.get('dE78')!.version++;
    const n = A.w.notes.length;
    await A.opener.openDrive({ id: 'dE78', name: 'E78.aidraft.json' });
    await wait(0);
    const note = A.w.notes[A.w.notes.length - 1] ?? '';
    eq(`#78 damaged ${JSON.stringify(bad)}: not opened, base+copy unchanged, nothing queued, the other project stays`, [await rows() === before, (await queued('dE78')).length, A.store.locKey, texts(A.w.shown), hub.holder(lockName.edit('drive:dE78'))], [true, 0, 'drive:dO78', ['jiný projekt'], undefined]);
    eq(`#659 ${JSON.stringify(bad)}: damaged, or readable but something else`, [/je poškozený, useknutý nebo prázdný/.test(note), /jde přečíst, ale není platný projekt EZDraftu/.test(note)], bad === 'null' || bad.endsWith('}') ? [false, true] : [true, false]);
    eq(`#78 damaged ${JSON.stringify(bad)}: one plain message with the way back`, [A.w.notes.length - n, /není platný projekt/.test(note), /Spravovat verze/.test(note), /JSON|Unexpected|position/.test(note)], [1, true, true, false]);
  }
  // offline afterwards: the last good version from the device
  driveOffline = true;
  await A.opener.openDrive({ id: 'dE78', name: 'E78.aidraft.json' });
  await wait(0);
  eq('#78 offline afterwards: the last good version opens from the device', [A.store.locKey, texts(A.w.shown)], ['drive:dE78', ['dobrá verze']]);
  driveOffline = false;
  // restored on Drive: opened, the base is the restored version
  await A.opener.openDrive({ id: 'dO78', name: 'O78.aidraft.json' });
  drive.get('dE78')!.content = JSON.stringify(proj('E78', 'obnovená'));
  drive.get('dE78')!.version++;
  await A.opener.openDrive({ id: 'dE78', name: 'E78.aidraft.json' });
  await wait(0);
  eq('#78 restored on Drive: opened, base = the restored version', [texts(A.w.shown), (await db.docs.get('base:drive:uT:dE78'))?.version], [['obnovená'], String(drive.get('dE78')!.version)]);
  // a file never opened here, damaged: nothing written on the device
  onDrive('dN78', '{{');
  await A.opener.openDrive({ id: 'dN78', name: 'N78.aidraft.json' });
  await wait(0);
  eq('#78 never opened here, damaged: no base, no copy', [await db.docs.get('base:drive:uT:dN78') ?? null, await db.docs.get('cache:drive:uT:dN78') ?? null], [null, null]);
  // a device copy without a base (storage failed before) and a damaged file: the copy is kept
  const own = JSON.stringify(proj('C78', 'jen v zařízení'));
  await db.docs.put({ key: 'cache:drive:uT:dC78', content: own, updatedAt: 1000 });
  onDrive('dC78', '{{');
  await A.opener.openDrive({ id: 'dC78', name: 'C78.aidraft.json' });
  await wait(0);
  eq('#78 copy without a base, damaged file: the copy kept, nothing queued', [(await db.docs.get('cache:drive:uT:dC78'))?.content === own, (await queued('dC78')).length], [true, 0]);
  // unsent changes and a damaged file: opened from the device as before (bound, editable), base kept
  const unsent = proj('E78', 'obnovená', 'neodesláno');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dE78', payload: JSON.stringify(unsent), timestamp: Date.now(), attempts: 0, uid: 'uT' });
  const baseNow = JSON.stringify(await db.docs.get('base:drive:uT:dE78'));
  await A.opener.openDrive({ id: 'dO78', name: 'O78.aidraft.json' });
  drive.get('dE78')!.content = '{{';
  drive.get('dE78')!.version++;
  await A.opener.openDrive({ id: 'dE78', name: 'E78.aidraft.json' });
  await wait(0);
  eq('#78 unsent changes, damaged file: the unsent version opened, the base kept', [A.store.locKey, texts(A.w.shown), JSON.stringify(await db.docs.get('base:drive:uT:dE78'))], ['drive:dE78', ['obnovená', 'neodesláno'], baseNow]);
  await db.sync_queue.clear();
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
  await A.store.save(); // in the device copy and the outbox (offline)
  await A.fire();
  const ownId = A.backups.id!;
  const own = ls.getItem(slotKey(ownId));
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
  eq('R2: the own backup reopened (its project, the same backup)', [res.r, B.backups.id, texts(B.w.shown)], [true, ownId, ['v souboru', 'neodesláno']]);
  eq('R2b: the own backup byte for byte as before (nothing written while restoring)', ls.getItem(slotKey(ownId)), own);
  eq('R2c: the sample text written nowhere', Object.values(ls.snapshot()).some((v) => v.includes('psáno do ukázky')), false);
  await db.sync_queue.clear();
}
{
  // R3: the restore at startup hangs (Drive doesn't answer); the user opens another project meanwhile –
  // the own backup is let go at once (stays as it was) and the new project is backed up right away
  const session = new FakeStorage();
  const A = win('R3', session);
  await A.backups.start();
  onDrive('dR3', proj('R3', 'R3 soubor'));
  await A.opener.openDrive({ id: 'dR3', name: 'R3.aidraft.json' });
  A.type('R3 v záloze');
  await A.fire();
  const ownId = A.backups.id!;
  const own = ls.getItem(slotKey(ownId));
  A.store.set({ kind: 'memory' }, 'konec'); // no autosave left running in the "crashed" window
  const B = win('R3b', session);
  let open!: () => void;
  openGate = new Promise<void>((r) => (open = r));
  const restoring = B.opener.restoreLast();
  hub.crash('R3');
  await wait(100);
  await B.opener.openChosen(async () => ({ path: null, name: 'Jiny.aidraft.json', content: JSON.stringify(proj('Jiný', 'jiný projekt')) }));
  B.type('píšu do jiného');
  await B.fire();
  await wait(0);
  eq('R3: the other project is backed up while the restore still hangs', [B.backups.id !== ownId, texts(slot(B)?.project)], [true, ['jiný projekt', 'píšu do jiného']]);
  openGate = null;
  open();
  const res = await restoring;
  eq('R3b: the restore ends quietly (overtaken); the own backup byte for byte as it was, abandoned', [res.r, ls.getItem(slotKey(ownId)) === own, texts(B.w.shown)], ['stale', true, ['jiný projekt', 'píšu do jiného']]);
  await db.sync_queue.clear();
}
{
  // R4: Hub „Obnovit“ of a backup whose file is open in a live window: refused, the backup stays
  onDrive('dR4', proj('R4', 'R4 soubor'));
  const id = await crashedWith('R4', 'dR4', 'R4 neuloženo');
  const raw = ls.getItem(slotKey(id));
  const L = win('R4live');
  await L.opener.openDrive({ id: 'dR4', name: 'dR4.aidraft.json' });
  const C = win('R4c');
  await C.backups.start();
  const r = await C.opener.restoreBackup(id);
  eq('R4: refused – the file is open in another window; nothing taken, the backup byte for byte', [r.msg?.includes('otevřený v jiném okně'), r.opened, hub.holder(lockName.backup(id)), ls.getItem(slotKey(id)) === raw], [true, null, null, true]);
  await db.sync_queue.clear();
}
{
  // R4b (#67, changed by #66): Hub „Obnovit“ of a backup with changes not in its file while that file is the
  // project open in THIS window: the backup's content opened unsaved (the file not read), adopted – nothing of
  // it in the file, the device copy or the outbox
  onDrive('dR4b', proj('R4b', 'R4b soubor'));
  const id = await crashedWith('R4b', 'dR4b', 'R4b neuloženo');
  const raw = ls.getItem(slotKey(id));
  const C = win('R4bc');
  await C.backups.start().then((t) => t?.abandon());
  await wait(0);
  await C.opener.openDrive({ id: 'dR4b', name: 'dR4b.aidraft.json' });
  C.type('R4b tady');
  await C.fire();
  await wait(0);
  const copy = (await db.docs.get('cache:drive:uT:dR4b'))?.content;
  const q0 = (await queued('dR4b')).length;
  const r = await C.opener.restoreBackup(id);
  eq('R4b: opened unsaved from the backup (not refused), adopted', [r.msg, r.opened?.detached, C.store.loc.kind, texts(C.w.shown), C.backups.id === id], [null, 'differs', 'memory', ['R4b soubor', 'R4b neuloženo'], true]);
  const q = await queued('dR4b');
  eq('R4b: nothing of the backup in the device copy, the outbox or on Drive', [(await db.docs.get('cache:drive:uT:dR4b'))?.content === copy, q.length === q0 && q.every((i) => !String(i.payload).includes('R4b neuloženo')), drive.get('dR4b')!.uploads.some((u) => u.includes('R4b neuloženo'))], [true, true, false]);
  void raw;
  await db.sync_queue.clear();
}
{
  // R5: another project opened while the restored backup waits for its file's lock – the backup isn't taken over
  onDrive('dR5', proj('R5', 'R5 soubor'));
  const id = await crashedWith('R5', 'dR5', 'R5 neuloženo');
  const raw = ls.getItem(slotKey(id));
  await db.docs.bulkDelete(['cache:drive:uT:dR5', 'base:drive:uT:dR5']);
  driveOffline = true;
  const B = win('R5b');
  let open!: () => void;
  lockGate = { name: lockName.edit('drive:dR5'), open: new Promise<void>((r) => (open = r)), skip: 1 }; // the opening's own request first, then claimLock's
  const restoring = B.opener.restoreLast();
  await wait(50);
  B.attempts.supersede(); // Hub „Pokračovat“ (or another project opened)
  lockGate = null;
  open();
  const res = await restoring;
  driveOffline = false;
  eq('R5: overtaken while claiming the lock – not taken over, the backup byte for byte, not marked unsaved', [res.r, B.backups.id !== id, ls.getItem(slotKey(id)) === raw, B.w.dirty], ['stale', true, true, false]);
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
{
  onDrive('dD1', proj('D1', 'původní'));
  const id = await crashedWith('D1', 'dD1', 'jen v záloze');
  const rowsD1 = JSON.stringify([await db.docs.get('base:drive:uT:dD1'), await db.docs.get('cache:drive:uT:dD1')]);
  drive.get('dD1')!.content = '{{{';
  drive.get('dD1')!.version++;
  const B = win('D1b');
  const res = await B.opener.restoreLast();
  await wait(0);
  eq('D1: damaged file – the backup opened unsaved', [res.r, B.store.loc.kind, B.w.dirty, texts(B.w.shown)], [true, 'memory', true, ['původní', 'jen v záloze']]);
  eq('D1b: nothing for the file: outbox empty, Drive untouched, its lock free', [(await queued('dD1')).length, drive.get('dD1')!.content, drive.get('dD1')!.uploads.length, hub.holder(lockName.edit('drive:dD1'))], [0, '{{{', 0, undefined]);
  eq('D1c: the message says why', res.note, detachedMessage('damaged', 'dD1'));
  eq('#78 D1: the device copy and base of the file unchanged (never replaced by the damaged content)', JSON.stringify([await db.docs.get('base:drive:uT:dD1'), await db.docs.get('cache:drive:uT:dD1')]), rowsD1);
  eq('D1d: the window continues in the backup', B.backups.id, id);
  await B.fire();
  eq('D1e: the backup is now an unsaved project without a file (stays in the Hub until saved)', [locOf(slot(B)), slot(B)?.dirty, texts(slot(B)?.project)], ['memory', true, ['původní', 'jen v záloze']]);
}
// #78: discarded in the window that edits the project: a window showing it read-only keeps what it
// shows as an unsaved project (never written into the file); while another window edits it, a read-only
// window is never detached by its own discard
{
  onDrive('dP78', proj('P78', 'dobrá'));
  const A = win('P78a');
  const B = win('P78b');
  await A.opener.openDrive({ id: 'dP78', name: 'P78.aidraft.json' });
  await B.opener.openDrive({ id: 'dP78', name: 'P78.aidraft.json' });
  await wait(0);
  await db.sync_queue.add({ kind: 'drive-save', key: 'dP78', payload: JSON.stringify(proj('P78', 'dobrá', 'neodesláno')), timestamp: Date.now(), attempts: 0, uid: 'uT' });
  drive.get('dP78')!.content = '{"blocks":';
  drive.get('dP78')!.version++;
  eq('#78 two windows: A edits, B read-only; B is not detached while A edits', [A.store.lockState, B.store.readOnly, await B.store.detachDamaged('dP78'), B.store.loc.kind], ['own', true, false, 'drive']);
  eq('#78 two windows: still damaged (checked by its content)', await A.store.stillDamaged('dP78'), true);
  const u = (await A.store.unsentDamaged()).find((x) => x.fileId === 'dP78')!;
  eq('#78 two windows: A detached (unsaved), its changes dropped', [await A.store.detachDamaged('dP78'), A.store.loc.kind, await A.store.discardDamaged(u.token), (await queued('dP78')).length], [true, 'memory', 'discarded', 0]);
  await wait(50);
  eq('#78 two windows: B keeps what it shows as an unsaved project', [B.store.loc.kind, texts(B.w.shown), B.store.readOnly], ['memory', ['dobrá'], false]);
  for (const r of await db.docs.where('key').startsWith('dropped:drive:uT:dP78:').toArray()) await db.docs.delete(r.key);
}
// #78: a backup from before its unsent changes were discarded (damaged file on Drive): restored offline
// it is opened unsaved – never bound to the file (it would queue the discarded changes again)
{
  onDrive('dQ78', proj('Q78', 'původní'));
  await crashedWith('Q78', 'dQ78', 'zahozené v záloze');
  const at = Date.now() + 1000;
  await db.docs.put({ key: `dropped:drive:uT:dQ78:${at}`, content: JSON.stringify(proj('Q78', 'zahozeno')), info: { fileId: 'dQ78', title: 'Q78' }, updatedAt: at });
  driveOffline = true;
  const B = win('Q78b');
  const res = await B.opener.restoreLast();
  await wait(0);
  driveOffline = false;
  eq('#78 backup after a discard: opened unsaved, nothing queued, says why', [res.r, B.store.loc.kind, (await queued('dQ78')).length, res.note], [true, 'memory', 0, detachedMessage('discarded', 'dQ78')]);
  await db.docs.delete(`dropped:drive:uT:dQ78:${at}`);
}
// D-080: a Drive project's backup carries its account; restored under another one (or none) it is opened
// unsaved – never bound to the file, its copy or the outbox of the account signed in now.
{
  const { setCurrentAccount } = await import('../src/local/db');
  onDrive('dAcc', proj('Acc', 'původní'));
  const accId = await crashedWith('Acc', 'dAcc', 'práce účtu uT');
  eq('D-080: the backup names its account', (JSON.parse(ls.getItem(slotKey(accId)) ?? 'null') as { uid?: string } | null)?.uid, 'uT');
  setCurrentAccount('uB');
  const B = win('AccB');
  const res = await B.opener.restoreLast();
  eq('D-080: another account – opened unsaved, nothing bound, queued or copied for it', [res.r, B.store.loc.kind, B.w.dirty, (await queued('dAcc')).length, res.note, !!(await db.docs.get('cache:drive:uB:dAcc'))], [true, 'memory', true, 0, detachedMessage('account', 'dAcc'), false]);
  setCurrentAccount('uT');
}
// D-080 after G4: not signed in – opened unsaved, never bound; without unsaved work – left in the Hub.
{
  const { setCurrentAccount } = await import('../src/local/db');
  onDrive('dAcc0', proj('Acc0', 'původní'));
  await crashedWith('Acc0', 'dAcc0', 'práce bez přihlášení');
  setCurrentAccount(null);
  const C = win('Acc0b');
  const res = await C.opener.restoreLast();
  eq('D-080: not signed in – the backup opened unsaved, never bound', [res.r, C.store.loc.kind, C.w.dirty, res.note], [true, 'memory', true, detachedMessage('account', 'dAcc0')]);
  setCurrentAccount('uT');
}
{
  const { setCurrentAccount } = await import('../src/local/db');
  onDrive('dAccClean', proj('Clean', 'původní'));
  const id = await crashedWith('Clean', 'dAccClean', 'uloženo');
  const raw = JSON.parse(ls.getItem(slotKey(id))!) as Record<string, unknown>;
  setCurrentAccount('uB');
  const C = win('CleanB');
  const res = await C.opener.openBackupData({ ...(raw as object), pending: false, dirty: false } as never);
  eq("D-080: another account's backup without unsaved work – not opened (stays in the Hub)", [res.r, C.store.loc.kind, (await queued('dAccClean')).length], [false, 'memory', 0]);
  setCurrentAccount('uT');
}
// A backup of an earlier version (no account): the owner of the earlier data's – bound for it, opened
// unsaved for another account; nobody known = the signed-in account's (as before).
{
  const { setCurrentAccount } = await import('../src/local/db');
  for (const [owner, acc, bound] of [['uT', 'uT', true], ['uA', 'uT', false], [null, 'uT', true]] as const) {
    const fid = `dOld${owner ?? 'none'}`;
    onDrive(fid, proj('Old', 'původní'));
    const id = await crashedWith(`Old${owner}`, fid, 'stará záloha');
    const raw = JSON.parse(ls.getItem(slotKey(id))!) as Record<string, unknown>;
    delete raw.uid;
    ls.setItem(slotKey(id), JSON.stringify(raw));
    if (owner === null) localStorage.removeItem('aidraft.cloud.legacyUid');
    else localStorage.setItem('aidraft.cloud.legacyUid', owner);
    setCurrentAccount(acc);
    const D = win(`OldB${owner}`);
    const res = await D.opener.restoreLast();
    eq(`D-080: earlier version's backup, owner ${owner ?? 'none'} – ${bound ? 'bound' : 'opened unsaved'}`, [res.r, D.store.loc.kind], [true, bound ? 'drive' : 'memory']);
    D.store.set({ kind: 'memory' }, 'konec');
  }
  localStorage.removeItem('aidraft.cloud.legacyUid');
}
// G4 C1: a project opened while the start waits for the account is never replaced by the backup.
{
  onDrive('dWait', proj('Wait', 'původní'));
  onDrive('dMine', proj('Mine', 'otevřeno uživatelem'));
  const id = await crashedWith('Wait', 'dWait', 'práce v záloze');
  const before = ls.getItem(slotKey(id));
  const E = win('WaitB');
  const res = await E.opener.restoreLast(async () => {
    await E.opener.openDrive({ id: 'dMine', name: 'dMine.aidraft.json' });
  });
  eq('G4 C1: opened while waiting – kept, the backup let go unchanged', [res.r, E.store.loc.kind === 'drive' && E.store.loc.fileId === 'dMine', texts(E.w.shown), ls.getItem(slotKey(id)) === before], ['stale', true, ['otevřeno uživatelem'], true]);
  E.store.set({ kind: 'memory' }, 'konec');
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
  // D4 (as before): offline, nothing of it on this device – the backup is bound and saved once Drive is back
  onDrive('dD4', proj('D4', 'původní'));
  await crashedWith('D4', 'dD4', 'offline napsáno');
  await db.docs.bulkDelete(['cache:drive:uT:dD4', 'base:drive:uT:dD4']);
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
  // Offline, the copy didn't fit but the base is there (#693): what was sent last opens, the unsaved backup is kept
  onDrive('dD693', proj('D693', 'původní'));
  const id = await crashedWith('D693', 'dD693', 'offline napsáno');
  const raw = ls.getItem(slotKey(id));
  await db.docs.delete('cache:drive:uT:dD693');
  driveOffline = true;
  const B = win('D693b');
  const res = await B.opener.restoreLast();
  driveOffline = false;
  eq('#693 offline with the base only: the last sent version opens, the backup with unsaved work is kept', [res.r, B.store.locKey, texts(B.w.shown), !!raw && ls.getItem(slotKey(id)) === raw], [true, 'drive:dD693', ['původní'], true]);
  await db.sync_queue.clear();
}
{
  // D5 (as before): offline with a device copy that differs from a pending backup – the file opens, the backup is kept
  onDrive('dD5', proj('D5', 'původní'));
  const id = await crashedWith('D5', 'dD5', 'jen v záloze D5');
  const kept = ls.getItem(slotKey(id));
  await putDoc({ key: 'cache:drive:uT:dD5', content: JSON.stringify(proj('D5', 'kopie v zařízení')) });
  driveOffline = true;
  const B = win('D5b');
  const res = await B.opener.restoreLast();
  driveOffline = false;
  eq('D5: the device copy opened, the differing backup kept byte for byte', [res.r, texts(B.w.shown), ls.getItem(slotKey(id)) === kept, B.backups.id !== id], [true, ['kopie v zařízení'], true, true]);
  await db.sync_queue.clear();
}

{
  // D3b: offline and the device storage unreadable – unsaved too (nothing replaces what may be queued)
  onDrive('dD6', proj('D6', 'původní'));
  await crashedWith('D6', 'dD6', 'D6 napsáno');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dD6', payload: JSON.stringify(proj('D6', 'neodesláno')), timestamp: 6, attempts: 0 });
  const before = JSON.stringify((await queued('dD6')).map((i) => i.payload));
  driveOffline = true;
  const B = win('D6b');
  const tx = db.transaction.bind(db);
  (db as unknown as { transaction: unknown }).transaction = () => Promise.reject(new Error('úložiště nedostupné'));
  const res = await B.opener.restoreLast().finally(() => ((db as unknown as { transaction: unknown }).transaction = tx));
  driveOffline = false;
  eq('D3b: offline + device unreadable – opened unsaved, the outbox kept byte for byte', [res.r, B.store.loc.kind, B.w.dirty, JSON.stringify((await queued('dD6')).map((i) => i.payload)), res.note], [true, 'memory', true, before, detachedMessage('device', 'dD6')]);
  await db.sync_queue.clear();
}
{
  // D7: deleted on Drive, but this device has work not sent yet – opened as before (the unsent work shown)
  onDrive('dD7', proj('D7', 'původní'));
  await crashedWith('D7', 'dD7', 'D7 v záloze');
  await db.sync_queue.add({ kind: 'drive-save', key: 'dD7', payload: JSON.stringify(proj('D7', 'neodesláno D7')), timestamp: Date.now() + 1000, attempts: 0 });
  drive.get('dD7')!.gone = true;
  const B = win('D7b');
  const res = await B.opener.restoreLast();
  eq('D7: gone with unsent work on the device – bound as before, the unsent snapshot shown, no D-077 message', [res.r, B.store.locKey, texts(B.w.shown), res.note === detachedMessage('gone', 'dD7'), (await queued('dD7')).length], [true, 'drive:dD7', ['neodesláno D7'], false, 1]);
  await db.sync_queue.clear();
}
{
  // #117: the project can't be opened from Drive (a snapshot of it being delivered) and the device holds a version of
  // it – the backup is never bound to the file over it: not opened, kept in the Hub byte for byte, nothing queued
  onDrive('dD9', proj('D9', 'původní'));
  const id = await crashedWith('D9', 'dD9', 'D9 jen v záloze');
  const raw = ls.getItem(slotKey(id));
  await putDoc({ key: 'cache:drive:uT:dD9', content: JSON.stringify(proj('D9', 'novější v zařízení')) });
  const B = win('D9b');
  B.store.openDrive = async () => {
    throw new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.');
  };
  const res = await B.opener.restoreLast();
  await wait(0);
  eq('#117 backup of a project held on the device, its opening failed: not bound, the backup kept byte for byte, nothing queued', [res.r, B.store.locKey, ls.getItem(slotKey(id)) === raw, (await queued('dD9')).length, drive.get('dD9')!.uploads.length], [false, null, true, 0, 0]);
  eq('#117 … the user is told why (its changes are in the backup, offered on the start page)', [/neuložené změny jsou v záloze.*úvodní stránce/.test(res.note ?? ''), (await B.backups.list()).filter((b) => b.id === id).map((b) => [b.unsaved, b.unopened])], [true, [[true, true]]]);
  await db.sync_queue.clear();
}
{
  // #117: held only as a queued snapshot (no device copy) – the backup isn't bound over it either
  onDrive('dD10', proj('D10', 'původní'));
  const id = await crashedWith('D10', 'dD10', 'D10 jen v záloze');
  const raw = ls.getItem(slotKey(id));
  await db.docs.delete('cache:drive:uT:dD10');
  const item = JSON.stringify(proj('D10', 'neodesláno'));
  await db.sync_queue.add({ kind: 'drive-save', key: 'dD10', payload: item, timestamp: Date.now(), attempts: 0, uid: 'uT' });
  const B = win('D10b');
  B.store.openDrive = async () => {
    throw new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.');
  };
  const res = await B.opener.restoreLast();
  await wait(0);
  eq('#117 backup of a project held only in the outbox: not bound, the backup and the queued snapshot kept byte for byte', [res.r, B.store.locKey, ls.getItem(slotKey(id)) === raw, (await queued('dD10')).map((i) => i.payload)], [false, null, true, [item]]);
  await db.sync_queue.clear();
}
{
  // D8: opening a project gone from Drive from the Hub – reported, the open project stays
  const A = win('D8');
  onDrive('dD8a', proj('D8a', 'zůstává'));
  onDrive('dD8', proj('D8', 'smazaný'));
  drive.get('dD8')!.gone = true;
  await A.opener.openDrive({ id: 'dD8a', name: 'dD8a.aidraft.json' });
  await A.opener.openDrive({ id: 'dD8', name: 'dD8.aidraft.json' });
  await wait(0);
  eq('D8: a deleted file isn’t opened – reported, the previous project stays bound and editable, no lock left', [A.store.locKey, texts(A.w.shown), A.store.lockState, hub.holder(lockName.edit('drive:dD8')), /nejde najít/.test(A.w.notes[0] ?? '')], ['drive:dD8a', ['zůstává'], 'own', undefined, true]);
}
{
  // TK: taking over editing (D-071) – what the other window saved can't be loaded: never edited here, lock free
  onDrive('dTK', proj('TK', 'TK obsah'));
  const N = win('TKn');
  const O = win('TKo');
  await N.opener.openDrive({ id: 'dTK', name: 'dTK.aidraft.json' });
  await O.opener.openDrive({ id: 'dTK', name: 'dTK.aidraft.json' });
  const r = await O.store.takeOver();
  drive.get('dTK')!.content = '{ nic';
  await db.docs.delete('cache:drive:uT:dTK');
  await db.docs.delete('base:drive:uT:dTK');
  const msg = await O.opener.reloadTakenOver('dTK', 'dTK');
  const q = (await queued('dTK')).length;
  O.type('O zastaralé');
  await O.store.save();
  eq('TK: not loaded – reported, read-only, the lock free, nothing of the older content queued', [r.ok, !!msg, O.store.readOnly, hub.holder(lockName.edit('drive:dTK')), (await queued('dTK')).length - q], [true, true, true, undefined, 0]);
  // TK2: overtaken while reloading – quiet, the lock free
  drive.get('dTK')!.content = JSON.stringify(proj('TK', 'TK znovu'));
  const P = win('TKp');
  await P.opener.openDrive({ id: 'dTK', name: 'dTK.aidraft.json' });
  const r2 = await O.store.takeOver();
  gapHook = () => O.attempts.supersede();
  const msg2 = await O.opener.reloadTakenOver('dTK', 'dTK');
  await wait(0);
  eq('TK2: taking over overtaken – quiet, the lock free again', [r2.ok, msg2, hub.holder(lockName.edit('drive:dTK'))], [true, null, undefined]);
  await db.sync_queue.clear();
}
{
  // W1: BackupWriter – mid-switch: nothing written, tried again
  let writes = 0;
  let scheduled = 0;
  const wr = new BackupWriter({
    backups: {
      write: async () => {
        writes++;
        return 'ok';
      },
    },
    store: { readOnly: false, pending: false, loc: { kind: 'memory' }, name: 'P' } as never,
    project: () => newProject(),
    shown: () => newProject(),
    dirty: () => false,
    isGuest: () => false,
    guestPid: () => null,
    noteFile() {},
    quotaFull() {},
    attempts: { midSwitch: () => true, generation: 0 },
    timers: { set: () => ++scheduled, clear() {} },
  });
  await wr.write();
  eq('W1: mid-switch – not written, scheduled again', [writes, scheduled], [0, 1]);
  // W2: held – skipped, written (scheduled) once released
  const wr2 = new BackupWriter({
    backups: {
      write: async () => {
        writes++;
        return 'ok';
      },
    },
    store: { readOnly: false, pending: false, loc: { kind: 'memory' }, name: 'P' } as never,
    project: () => newProject(),
    shown: () => newProject(),
    dirty: () => false,
    isGuest: () => false,
    guestPid: () => null,
    noteFile() {},
    quotaFull() {},
    attempts: { midSwitch: () => false, generation: 0 },
    timers: { set: () => ++scheduled, clear() {} },
  });
  const release = wr2.hold();
  await wr2.write();
  const s0 = scheduled;
  release();
  release();
  eq('W2: held – nothing written; released (twice) – scheduled once', [writes, scheduled - s0], [0, 1]);
  // W3 (#31): write() tells whether the backup now holds the shown content as a file-less shared
  // project's location – what saveCurrent means for such a project (the canvas marks go only then)
  const shared = newProject();
  shared.share = { pid: 'pW3', owner: 'uW3' };
  const mk = (o: { result?: string; loc?: string; shown?: Project; readOnly?: boolean; newer?: 'opened' | 'found'; mid?: boolean; held?: boolean; bump?: boolean } = {}) => {
    const attempts = { midSwitch: () => !!o.mid, generation: 0 };
    const w = new BackupWriter({
      backups: {
        write: async () => {
          if (o.bump) attempts.generation++;
          return (o.result ?? 'ok') as never;
        },
      },
      store: { readOnly: !!o.newer, lockReadOnly: !!o.readOnly, newer: o.newer ?? null, pending: false, loc: { kind: o.loc ?? 'memory' }, name: 'P' } as never,
      project: () => o.shown ?? shared,
      shown: () => o.shown ?? shared,
      dirty: () => true,
      isGuest: () => false,
      guestPid: () => null,
      noteFile() {},
      quotaFull() {},
      attempts,
      timers: { set: () => 1, clear() {} },
    });
    if (o.held) w.hold();
    return w;
  };
  eq('W3: shared project without a file, stored -> true', await mk().write(), true);
  // #128: a newer app's version shown is not this app's to back up; own work shown over one found later is.
  eq('#128 backup: a newer app\'s version shown -> not written; own work over one found -> written', [await mk({ newer: 'opened' }).write(), await mk({ newer: 'found' }).write()], [false, true]);
  eq('W3: not shared / with a file -> false (nothing is its location)', [await mk({ shown: newProject() }).write(), await mk({ loc: 'local' }).write()], [false, false]);
  eq('W3: quota / off -> false', [await mk({ result: 'quota' }).write(), await mk({ result: 'off' }).write()], [false, false]);
  eq('W3: read-only window, held, mid-switch -> false', [await mk({ readOnly: true }).write(), await mk({ held: true }).write(), await mk({ mid: true }).write()], [false, false, false]);
  eq('W3: another project opened while writing -> false', await mk({ bump: true }).write(), false);
}
{
  // #490: a local file's backup carries the mark of the version its work came from; restored and bound to
  // the file (not read), the store knows it – and the next backup carries it again.
  const A = win('M490');
  await A.backups.start();
  const loc = { kind: 'local', dir: '/m490', file: 'M490.aidraft.json' } as const;
  const res = await A.opener.openBackupData({ project: proj('M490', 'ze zálohy'), loc, name: 'M490', dirty: false, backupId: 'm490', at: 1, pending: true, base: '12.abc' } as never);
  eq('#490: restored and bound to its file; the store knows the version it came from', [res.r, A.store.loc.kind, A.store.baseMark()], [true, 'local', '12.abc']);
  await A.writer.write();
  eq('#490: the next backup carries the mark again', slot(A)?.base, '12.abc');
  const B = win('M490b');
  await B.backups.start();
  await B.opener.openBackupData({ project: proj('M490', 'ze zálohy'), loc, name: 'M490', dirty: false, backupId: 'm490b', at: 1, pending: true } as never);
  await B.writer.write();
  eq('#490: an older backup (no mark) -> none known, none written', [B.store.baseMark(), slot(B)?.base, 'base' in (slot(B) ?? {})], [undefined, undefined, false]);
  // Another file bound (the window opened it): the mark is not its; back to the file – gone (told only by the opening).
  A.store.set({ kind: 'local', dir: '/m490', file: 'Jiny.aidraft.json' }, 'Jiny');
  const other = A.store.baseMark();
  A.store.set(loc, 'M490');
  eq('#490: another file bound -> no mark, also when the same file is bound again', [other, A.store.baseMark()], [undefined, undefined]);
  // No autosave into the (absent) file after the test.
  A.store.set({ kind: 'memory' }, 'x');
  B.store.set({ kind: 'memory' }, 'x');
  eq('#490: another location -> the mark is dropped', [A.store.baseMark(), B.store.baseMark()], [undefined, undefined]);
}
{
  // C3: a backup taken over and then let go by mistake stays this window's; let go twice – one new backup
  const X = win('C3x');
  await X.backups.start();
  X.w.shown = proj('C3', 'c3');
  X.w.dirty = true;
  await X.writer.write();
  const xId = X.backups.id!;
  const session = X.session;
  hub.crash('C3x');
  const B = win('C3b', session);
  const t = await B.backups.start();
  t!.adopt();
  t!.abandon();
  await B.backups.write(JSON.parse(ls.getItem(slotKey(xId))!));
  eq('C3: adopted, then abandon – no effect (the window keeps its backup and its lock)', [t!.own, B.backups.id, hub.holder(lockName.backup(xId))], [true, xId, 'C3b']);
  const Y = win('C3y');
  await Y.backups.start();
  Y.w.shown = proj('C3y', 'y');
  Y.w.dirty = true;
  await Y.writer.write();
  const yId = Y.backups.id!;
  hub.crash('C3y');
  const C = win('C3c', Y.session);
  const t2 = await C.backups.start();
  t2!.abandon();
  await C.backups.write(JSON.parse(ls.getItem(slotKey(yId))!));
  const id1 = C.backups.id;
  t2!.abandon();
  await C.backups.write(JSON.parse(ls.getItem(slotKey(yId))!));
  eq('C3b: let go twice – the window stays in its one new backup', [id1 !== yId, C.backups.id], [true, id1]);
}
{
  // DG: readDriveProject – 404 and a file in the trash are „gone“; other errors stay errors (fake fetch and
  // a fake token, test-only – no request leaves the test)
  const { readDriveProject, DriveError } = await import('../src/cloud/drive');
  const realFetch = globalThis.fetch;
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid: 'uT' })); // the signed-in account's (D-080)
  const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  const tryWith = async (f: typeof fetch) => {
    globalThis.fetch = f;
    try {
      await readDriveProject('x');
      return 'ok';
    } catch (e) {
      return e instanceof DriveGone ? 'gone' : e instanceof DriveError ? `error ${e.status}` : 'other';
    } finally {
      globalThis.fetch = realFetch;
    }
  };
  eq('DG: 404 -> gone; in the trash -> gone; 403 / 500 -> an error', [
    await tryWith(answer(404, { error: { message: 'File not found' } })),
    await tryWith(answer(200, { id: 'x', name: 'x.aidraft.json', trashed: true, modifiedTime: '2026-01-01T00:00:00Z' })),
    await tryWith(answer(403, { error: { message: 'forbidden' } })),
    await tryWith(answer(500, {})),
  ], ['gone', 'gone', 'error 403', 'error 500']);
  // D-080: Drive tokens of another account (or an earlier version's, not adopted) are never used.
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'other', exp: Date.now() + 3_600_000, uid: 'uX' }));
  const { DriveAuthError, adoptTokens } = await import('../src/cloud/auth');
  const other = await readDriveProject('x').then(() => null, (e: unknown) => e);
  eq("D-080: another account's Drive tokens are not used", other instanceof DriveAuthError, true);
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'old', exp: Date.now() + 3_600_000 }));
  const old = await readDriveProject('x').then(() => null, (e: unknown) => e);
  adoptTokens('uT');
  adoptTokens('uX'); // adopted once
  eq("D-080: an earlier version's tokens – unused until the account restored at start adopts them, once", [old instanceof DriveAuthError, (JSON.parse(localStorage.getItem('aidraft.google.tokens')!) as { uid?: string }).uid], [true, 'uT']);
  localStorage.removeItem('aidraft.google.tokens');
}

// ==================================================================== #103 – the old single key through the real opener
{
  // R6: Hub „Obnovit“ of the old key: the project shown, the window continues in its own key, the old key removed.
  const legacy = JSON.stringify({ project: proj('V1', 'v1 text'), loc: { kind: 'memory' }, name: 'V1', dirty: true, at: 2000 });
  const C = win('R6');
  await C.backups.start().then((t) => t?.abandon());
  await wait(0);
  ls.setItem(LEGACY_KEY, legacy);
  const r = await C.opener.restoreBackup('v1');
  await C.backups.settled();
  eq('R6: v1 obnovena – obsah zobrazen, okno ve vlastním klíči s obsahem v1, v1 smazána', [!!r.opened, texts(C.w.shown), C.backups.id !== 'v1', texts(slot(C)?.project), ls.getItem(LEGACY_KEY), hub.holder(lockName.backup('v1'))], [true, ['v1 text'], true, ['v1 text'], null, undefined]);
  C.type('R6 dál');
  await C.fire();
  eq('R6: další zápis do vlastního klíče, v1 znovu nevznikla', [texts(slot(C)?.project), ls.getItem(LEGACY_KEY)], [['v1 text', 'R6 dál'], null]);
}
{
  // R7: the old key changed just now (a window without locks may still write it): never taken over at startup.
  const legacy = JSON.stringify({ project: proj('V1b', 'běží'), loc: { kind: 'memory' }, name: 'V1b', dirty: true, at: Date.now() });
  ls.setItem(LEGACY_KEY, legacy);
  const B = win('R7');
  await B.opener.restoreLast();
  await B.backups.settled();
  await wait(0);
  eq('R7: čerstvá v1 se při startu nepřevezme – bajtově beze změny, okno v ní není', [ls.getItem(LEGACY_KEY) === legacy, B.backups.id !== 'v1', texts(B.w.shown).includes('běží'), hub.holder(lockName.backup('v1'))], [true, true, false, undefined]);
  ls.removeItem(LEGACY_KEY);
}

// #33 / #114: leaving the open project saves it, leaves the live session and saves again (collaborators'
// changes shown meanwhile go into the owner's file too); asked at most once; cancelled after leaving =
// back to the live session.
{
  const { saveAndLeave } = await import('../src/opening');
  /** A store whose file is a list of saved contents; `fail` = saves that fail. */
  function leaveRig(o: { fail?: number[]; answer?: boolean; changeOnLeave?: boolean; readOnly?: boolean } = {}) {
    const log: string[] = [];
    let content = 'vlastní';
    const file: string[] = [];
    let saves = 0;
    const store = {
      pending: true,
      error: null as string | null,
      readOnly: !!o.readOnly,
      async saveCurrent() {
        const n = ++saves;
        log.push(`save${n}`);
        if (o.fail?.includes(n)) {
          store.error = 'disk je plný';
          return false;
        }
        file.push(content);
        store.pending = false;
        return true;
      },
    };
    const host = {
      store,
      async leave() {
        log.push('leave');
        // A collaborator's change shown while the session stops: the file must follow it.
        if (o.changeOnLeave) {
          content = 'vlastní + kolega';
          store.pending = true;
        }
      },
      reconnect: () => void log.push('reconnect'),
      ask: async (m: string) => (log.push(`ask:${m.includes('disk je plný')}`), o.answer ?? false),
    };
    return { host, log, file, store };
  }
  let r = leaveRig({ changeOnLeave: true });
  eq('#33 L1: a change shown while leaving is saved into the file after leaving', [await saveAndLeave(r.host), r.log, r.file.at(-1), r.store.pending], [true, ['save1', 'leave', 'save2'], 'vlastní + kolega', false]);
  r = leaveRig();
  eq('#33 L2: nothing new after leaving – saved once', [await saveAndLeave(r.host), r.log], [true, ['save1', 'leave']]);
  r = leaveRig({ fail: [1], answer: false });
  eq('#33 L3: the first save fails, cancelled – the session is not left', [await saveAndLeave(r.host), r.log], [false, ['save1', 'ask:true']]);
  r = leaveRig({ fail: [1], answer: true, changeOnLeave: true });
  eq('#33 L4: the first save fails, accepted – after leaving tried again quietly (it works now: own and collaborator changes in the file), asked once only', [await saveAndLeave(r.host), r.log, r.file.at(-1)], [true, ['save1', 'ask:true', 'leave', 'save2'], 'vlastní + kolega']);
  r = leaveRig({ fail: [1, 2], answer: true, changeOnLeave: true });
  eq('#33 L4b: … the quiet try fails too – switched as accepted, not asked again', [await saveAndLeave(r.host), r.log], [true, ['save1', 'ask:true', 'leave', 'save2']]);
  r = leaveRig({ fail: [2], answer: false, changeOnLeave: true });
  eq('#33 L5: the save after leaving fails, cancelled – back to the live session', [await saveAndLeave(r.host), r.log], [false, ['save1', 'leave', 'save2', 'ask:true', 'reconnect']]);
  r = leaveRig({ fail: [2], answer: false, changeOnLeave: true, readOnly: true });
  eq('#33 L6: … a read-only project is not reconnected', [await saveAndLeave(r.host), r.log], [false, ['save1', 'leave', 'save2', 'ask:true']]);
  r = leaveRig({ fail: [2], answer: true, changeOnLeave: true });
  eq('#33 L7: the save after leaving fails, accepted – switched', [await saveAndLeave(r.host), r.log], [true, ['save1', 'leave', 'save2', 'ask:true']]);
}

// ==================================================================== #66 – a backup with changes that aren't in its file
{
  // Only the backups made here (the earlier ones would be taken first).
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith(LEGACY_KEY) || k === TOLD_KEY) ls.removeItem(k);
  const E = win('K4e'); // started before K4's window ends: nothing of it taken at its start
  await E.backups.start().then((t) => t?.abandon());

  // K1: startup – the file opened, the backup kept and told (with its id and time) once
  onDrive('dK1', proj('K1', 'K1 soubor'));
  const id = await crashedWith('K1', 'dK1', 'K1 jen v záloze');
  const raw = ls.getItem(slotKey(id))!;
  const at = (JSON.parse(raw) as BackupData).at!;
  const copy = JSON.stringify(proj('K1', 'K1 soubor'));
  await putDoc({ key: 'cache:drive:uT:dK1', content: copy });
  driveOffline = true;
  const B = win('K1b');
  const res = await B.opener.restoreLast();
  eq('K1: the file opened, bound; told with the backup’s id and time; the backup byte for byte, not taken', [res.r, texts(B.w.shown), B.store.locKey, res.kept, res.note?.includes('obsahuje změny, které nejsou v souboru'), ls.getItem(slotKey(id)) === raw, B.backups.id !== id, hub.holder(lockName.backup(id))], [true, ['K1 soubor'], 'drive:dK1', { id, at }, true, true, true, undefined]);
  // The message shown (main.ts): told.
  B.backups.tell(id, at);
  eq('K1: told = { id: at } stored', JSON.parse(ls.getItem(TOLD_KEY)!), { [id]: at });
  await B.fire();
  hub.crash('K1b');

  // K2: the next startup leaves it for the Hub – the last project (B's backup of the file) instead
  const C = win('K1c');
  const res2 = await C.opener.restoreLast();
  const listed = (await C.backups.list()).find((b) => b.id === id);
  eq('K2: next startup – not taken, nothing told; the file opened from the last window’s backup; the backup byte for byte, in the Hub', [res2.r, res2.kept, res2.note, texts(C.w.shown), C.store.locKey, ls.getItem(slotKey(id)) === raw, !!listed?.unsaved, listed?.here], [true, undefined, null, ['K1 soubor'], 'drive:dK1', true, true, true]);

  // K3: „Otevřít zálohu“ (or Hub „Obnovit“) with the file open here: the backup's content unsaved, the file not read
  const r = await C.opener.restoreBackup(id, { unsaved: true, at });
  eq('K3: opened unsaved from the backup, adopted', [r.msg, r.opened?.detached, C.store.loc.kind, texts(C.w.shown), C.backups.id === id], [null, 'differs', 'memory', ['K1 soubor', 'K1 jen v záloze'], true]);
  await C.fire();
  eq('K3: the device copy byte for byte, nothing queued, nothing uploaded; the backup now the unsaved project', [(await db.docs.get('cache:drive:uT:dK1'))?.content === copy, (await queued('dK1')).length, drive.get('dK1')!.uploads.length, locOf(slot(C)), texts(slot(C)?.project)], [true, 0, 0, 'memory', ['K1 soubor', 'K1 jen v záloze']]);
  eq('K3: the file’s lock given up', hub.holder(lockName.edit('drive:dK1')) === 'K1c', false);

  // K3b: the message's backup changed meanwhile (another `at`): not opened, the Hub shows it as it is
  onDrive('dK3', proj('K3', 'K3 soubor'));
  driveOffline = false;
  const id3 = await crashedWith('K3', 'dK3', 'K3 jen v záloze');
  driveOffline = true;
  const raw3 = ls.getItem(slotKey(id3))!;
  const r3 = await E.opener.restoreBackup(id3, { unsaved: true, at: 1 });
  await wait(0);
  eq('K3b: changed since told – refused, nothing taken, the backup byte for byte', [r3.msg?.includes('mezitím změnila'), r3.opened, hub.holder(lockName.backup(id3)), ls.getItem(slotKey(id3)) === raw3], [true, undefined, undefined, true]);
  ls.removeItem(slotKey(id3));

  // K4: Hub „Obnovit“ in a window with another project: the file read, it differs – declined before binding
  onDrive('dK4', proj('K4', 'K4 soubor'));
  driveOffline = false;
  const id4 = await crashedWith('K4', 'dK4', 'K4 jen v záloze');
  driveOffline = true;
  const copy4 = JSON.stringify(proj('K4', 'K4 soubor'));
  await putDoc({ key: 'cache:drive:uT:dK4', content: copy4 });
  const r4 = await E.opener.restoreBackup(id4);
  eq('K4: opened unsaved from the backup, adopted; the file’s lock not held', [r4.opened?.detached, E.store.loc.kind, texts(E.w.shown), E.backups.id === id4, hub.holder(lockName.edit('drive:dK4'))], ['differs', 'memory', ['K4 soubor', 'K4 jen v záloze'], true, undefined]);
  await E.fire();
  eq('K4: the device copy byte for byte, nothing queued, nothing uploaded', [(await db.docs.get('cache:drive:uT:dK4'))?.content === copy4, (await queued('dK4')).length, drive.get('dK4')!.uploads.length], [true, 0, 0]);

  // K4b: the same backup as its file: Hub „Obnovit“ opens the file as before (bound, adopted)
  onDrive('dK5', proj('K5', 'K5 soubor'));
  driveOffline = false;
  const id5 = await crashedWith('K5', 'dK5', 'K5 napsáno');
  driveOffline = true;
  const p5 = JSON.parse(ls.getItem(slotKey(id5))!) as BackupData;
  await putDoc({ key: 'cache:drive:uT:dK5', content: JSON.stringify(p5.project) });
  const F = win('K5f');
  await F.backups.start().then((t) => t?.abandon());
  await wait(0);
  const r5 = await F.opener.restoreBackup(id5);
  eq('K4b: the same content – the file opened and bound, adopted, not unsaved', [r5.opened?.detached ?? null, r5.opened?.kept, F.store.locKey, F.backups.id === id5], [null, false, 'drive:dK5', true]);

  // K5: the told backup changed by another window (another `at`): told again at the next startup
  onDrive('dK6', proj('K6', 'K6 soubor'));
  driveOffline = false;
  const id6 = await crashedWith('K6', 'dK6', 'K6 jen v záloze');
  driveOffline = true;
  await putDoc({ key: 'cache:drive:uT:dK6', content: JSON.stringify(proj('K6', 'K6 soubor')) });
  const d6 = JSON.parse(ls.getItem(slotKey(id6))!) as BackupData;
  F.backups.tell(id6, d6.at!);
  ls.setItem(slotKey(id6), JSON.stringify({ ...d6, at: d6.at! + 7 }));
  const G = win('K6g');
  const res6 = await G.opener.restoreLast();
  eq('K5: changed since told – taken and told again (the new time)', res6.kept, { id: id6, at: d6.at! + 7 });
  hub.crash('K6g');
  driveOffline = false;
  await db.sync_queue.clear();
}
{
  // K6: without Web Locks the single key is the window's backup – a backup that differs from its file is opened
  // unsaved (never the file: the first write would replace the backup)
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith(LEGACY_KEY) || k === TOLD_KEY) ls.removeItem(k);
  onDrive('dK7', proj('K7', 'K7 soubor'));
  const copy = JSON.stringify(proj('K7', 'K7 soubor'));
  await putDoc({ key: 'cache:drive:uT:dK7', content: copy });
  const backup = { project: proj('K7', 'K7 soubor', 'K7 jen v záloze'), loc: { kind: 'drive', fileId: 'dK7', folderId: null }, name: 'dK7', dirty: false, guestPid: null, uid: 'uT', backupId: 'k7', at: Date.now(), pending: true };
  ls.setItem(LEGACY_KEY, JSON.stringify(backup));
  driveOffline = true;
  const N = win('K7n', undefined, { noLocks: true });
  const res = await N.opener.restoreLast();
  eq('K6: no Web Locks – the backup opened unsaved, nothing told for later', [res.r, res.kept, N.store.loc.kind, texts(N.w.shown), N.w.dirty, res.note?.includes('neuložený projekt')], [true, undefined, 'memory', ['K7 soubor', 'K7 jen v záloze'], true, true]);
  N.type('K7 dál');
  await N.fire();
  const single = JSON.parse(ls.getItem(LEGACY_KEY)!) as BackupData;
  eq('K6: the single key keeps the backup’s work (and what was typed); the device copy byte for byte, nothing queued', [texts(single.project), (await db.docs.get('cache:drive:uT:dK7'))?.content === copy, (await queued('dK7')).length, drive.get('dK7')!.uploads.length], [['K7 soubor', 'K7 jen v záloze', 'K7 dál'], true, 0, 0]);
  driveOffline = false;
  ls.removeItem(LEGACY_KEY);
}
{
  // K7: an own shared project's backup opened over its file: a copy without its sharing
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith(LEGACY_KEY) || k === TOLD_KEY) ls.removeItem(k);
  const S = win('K8s');
  await S.backups.start().then((t) => t?.abandon());
  await wait(0);
  const p = proj('K8', 'K8 soubor', 'K8 jen v záloze');
  p.share = { pid: 'pidK8', owner: 'uT' };
  const r = await S.opener.openBackupData({ project: p, loc: { kind: 'drive', fileId: 'dK8', folderId: null }, name: 'dK8', dirty: false, guestPid: 'pidHost', uid: 'uT', backupId: 'k8', at: 1, pending: true } as never, { force: 'differs' });
  eq('K7: an own shared project – opened unsaved without its sharing, never joined as a guest', [r.detached, S.store.loc.kind, S.w.shown.share ?? null, S.w.pendingShared, texts(S.w.shown)], ['differs', 'memory', null, null, ['K8 soubor', 'K8 jen v záloze']]);
}
{
  // K8: Hub „Obnovit“ online: the file is read as any opening (the device copy follows Drive) – nothing of the
  // backup in the device copy, the outbox or on Drive
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith(LEGACY_KEY) || k === TOLD_KEY) ls.removeItem(k);
  const E = win('K9e');
  await E.backups.start().then((t) => t?.abandon());
  await wait(0);
  onDrive('dK9', proj('K9', 'K9 soubor'));
  const id = await crashedWith('K9', 'dK9', 'K9 jen v záloze');
  onDrive('dK9', proj('K9', 'K9 soubor', 'K9 z jiného zařízení')); // newer on Drive
  const r = await E.opener.restoreBackup(id);
  const q = await queued('dK9');
  eq('K8: online – opened unsaved from the backup', [r.opened?.detached, E.store.loc.kind, texts(E.w.shown)], ['differs', 'memory', ['K9 soubor', 'K9 jen v záloze']]);
  eq('K8: online – nothing of the backup in the device copy, the outbox or on Drive', [String((await db.docs.get('cache:drive:uT:dK9'))?.content ?? '').includes('K9 jen v záloze'), q.some((i) => String(i.payload).includes('K9 jen v záloze')), drive.get('dK9')!.uploads.some((u) => u.includes('K9 jen v záloze'))], [false, false, false]);
  await db.sync_queue.clear();
}
{
  // K9: Web Locks refused, the single key changed lately by another window – opened as an unsaved copy with a warning
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith(LEGACY_KEY) || k === TOLD_KEY) ls.removeItem(k);
  onDrive('dK10', proj('K10', 'K10 soubor'));
  const copy = JSON.stringify(proj('K10', 'K10 soubor'));
  await putDoc({ key: 'cache:drive:uT:dK10', content: copy });
  const p = proj('K10', 'K10 soubor', 'K10 z jiného okna');
  p.share = { pid: 'pidK10', owner: 'uT' };
  ls.setItem(LEGACY_KEY, JSON.stringify({ project: p, loc: { kind: 'drive', fileId: 'dK10', folderId: null }, name: 'dK10', dirty: false, guestPid: null, uid: 'uT', backupId: 'k10', at: Date.now() - 30_000, pending: false }));
  const R = win('K10r', undefined, { refuse: true });
  const res = await R.opener.restoreLast();
  eq('K9: opened as an unsaved copy without sharing, the advice stays', [res.r, R.store.loc.kind, texts(R.w.shown), R.w.shown.share ?? null, R.w.pendingShared, res.stay, res.note?.includes('jiné otevřené okno')], [true, 'memory', ['K10 soubor', 'K10 z jiného okna'], null, null, true, true]);
  eq('K9: the file untouched – device copy byte for byte, nothing queued or uploaded', [(await db.docs.get('cache:drive:uT:dK10'))?.content === copy, (await queued('dK10')).length, drive.get('dK10')!.uploads.length], [true, 0, 0]);
  // A project without a file in it: the same warning, a copy.
  ls.setItem(LEGACY_KEY, JSON.stringify({ project: proj('K11', 'K11 cizí'), loc: { kind: 'memory' }, name: 'K11', dirty: true, guestPid: 'pidGuest', backupId: 'k11', at: Date.now() - 30_000 }));
  const R2 = win('K11r', undefined, { refuse: true });
  const res2 = await R2.opener.restoreLast();
  eq('K9b: without a file – unsaved copy, warned, never joined as a guest', [res2.r, R2.store.loc.kind, texts(R2.w.shown), R2.w.pendingShared, res2.stay, res2.note?.includes('jiné otevřené okno')], [true, 'memory', ['K11 cizí'], null, true, true]);
  ls.removeItem(LEGACY_KEY);
}

{
  // #584 (D-204): a colleague's project belongs to the account that opened it – its backup says so, only that
  // account opens it, and signing out keeps the shown content for it.
  const G = win('G584');
  await G.opener.restoreLast();
  G.w.shown = proj('Hostův', 'Text kolegy');
  G.store.set({ kind: 'memory' }, 'Hostův');
  G.w.copyOwner = 'uT';
  await G.writer.write();
  const id = G.backups.id!;
  const owner = () => (JSON.parse(ls.getItem(slotKey(id)) ?? 'null') as { owner?: string } | null)?.owner ?? null;
  eq('#584: the backup names the account', owner(), 'uT');
  const data = G.backups.read(id)!;
  const { setCurrentAccount } = await import('../src/local/db');
  setCurrentAccount('uJiny');
  const no = await G.opener.openBackupData(data);
  setCurrentAccount(null);
  const none = await G.opener.openBackupData(data);
  setCurrentAccount('uT');
  G.w.copyOwner = null;
  const yes = await G.opener.openBackupData({ ...data, guestPid: 'pHost' });
  eq('#584: opened only under its account, still its own', [no.r, none.r, yes.r, texts(G.w.shown), G.w.copyOwner, G.w.pendingShared], [false, false, true, ['Text kolegy'], 'uT', 'pHost']);
  const kept = G.writer.keepForAccount('uT', 'pHost', Promise.resolve(true));
  G.w.shown = proj('Ukázka', 'Ukázka'); // loaded right after, before anything is stored
  eq('#584: kept as it was shown, the window in another backup', [await kept, texts(G.backups.read(id)!.project as Project), G.backups.read(id)!.guestPid, G.backups.id !== id], [true, ['Text kolegy'], 'pHost', true]);
  // No Web Locks: among the account's copies on the device
  const L = win('G584l', undefined, { noLocks: true });
  L.w.shown = proj('Odpojený', 'Bez zámků');
  L.store.set({ kind: 'memory' }, 'Odpojený');
  const ok = await L.writer.keepForAccount('uT', null);
  eq('#831 a backup of the own project opened from its live copy is not „nepřipojený“, a colleague’s is', [true, undefined].map((own) => neverJoined({ used: true, data: { project: newProject(), loc: { kind: 'memory' }, guestPid: null, owner: 'uT', own } as never })), [false, true]);
  const { listDeviceCopies } = await import('../src/local/devicecopies');
  const names = async (who: string | null) => (await listDeviceCopies(who)).filter((c) => c.title === 'Odpojený').length;
  eq('#584: no room in the backup – a copy only its account sees', [ok, await names('uT'), await names('uJiny'), await names(null)], [true, 1, 0, 0]);
  // Opened again: its account's only (the mark is on the copy, whatever is known of the project)
  const { readDeviceCopy } = await import('../src/local/devicecopies');
  const cp = (await listDeviceCopies('uT')).find((c) => c.title === 'Odpojený')!;
  eq('#584: the copy says it is a colleague’s', (await readDeviceCopy(cp.key, 'uT'))?.meta.guest, true);
  ls.removeItem(slotKey(id));
  // Joined, but the shared copy could not be stored: a copy of its own, never joined (it would be replaced)
  const J = win('G584j');
  await J.opener.restoreLast();
  J.w.shown = proj('Hostův', 'Neuložený ve sdílené kopii');
  J.store.set({ kind: 'memory' }, 'Hostův');
  const jid = J.backups.id!;
  const jk = await J.writer.keepForAccount('uT', 'pHost', Promise.resolve(false));
  eq('#584: not stored in the shared copy – not joined again', [jk, J.backups.read(jid)?.guestPid, texts(J.backups.read(jid)!.project as Project)], [true, null, ['Neuložený ve sdílené kopii']]);
  ls.removeItem(slotKey(jid));
  // No room for the backup before signing out: a copy once, not twice
  const Q = win('G584q');
  await Q.opener.restoreLast();
  Q.w.shown = proj('Plno', 'Bez místa');
  Q.store.set({ kind: 'memory' }, 'Plno');
  const qb = Q.backups as unknown as { doWrite(): Promise<string> };
  qb.doWrite = async () => 'quota';
  const may = await Q.writer.canKeep('uT');
  const then = await Q.writer.keepForAccount('uT', null);
  eq('#584: no room – kept once among the account’s copies', [may, then, (await listDeviceCopies('uT')).filter((c) => c.title === 'Plno').length], [true, true, 1]);
  // In a browser Uložit jako only downloads a copy: the window stays the colleague's project (its account's), and with a
  // full storage signing out asks – only while nothing changed since the download
  {
    const g = globalThis as unknown as { document?: unknown };
    const docWas = g.document;
    const saved: string[] = [];
    const a = { href: '', download: '', click: () => void saved.push(a.download), remove() {} };
    g.document = { createElement: () => a, body: { appendChild() {} } };
    const W = win('G584web');
    await W.opener.restoreLast();
    W.w.shown = proj('Webový', 'Od kolegy');
    W.store.set({ kind: 'memory' }, 'Webový');
    W.w.copyOwner = 'uT';
    const saveAs = (save = () => W.store.saveAsLocal(() => true)) =>
      saveAsStep({ save, still: () => true, locKey: () => W.store.locKey, ownFile: () => void (W.w.copyOwner = null), downloaded: () => W.writer.downloaded() });
    eq('#584 web: Uložit jako downloads a copy – still the colleague’s project of its account', [await saveAs(), saved.length, W.store.locKey, W.w.copyOwner], [true, 1, null, 'uT']);
    (W.backups as unknown as { doWrite(): Promise<string> }).doWrite = async () => 'quota';
    const add = db.docs.add.bind(db.docs);
    db.docs.add = (() => Promise.reject(new Error('plno'))) as unknown as typeof db.docs.add;
    let asked = 0;
    let answer = false;
    const ask = async () => (asked++, answer);
    eq('#584 web, full: downloaded, unchanged – asked; kept open', [await W.writer.mayClose('uT', ask), asked, await W.writer.keepForAccount('uT', null)], ['no', 1, false]);
    W.w.shown.blocks[0].text = 'Od kolegy, upraveno';
    eq('#584 web, full: changed since – refused, not asked', [await W.writer.mayClose('uT', ask), asked], ['full', 1]);
    await saveAs(async () => false);
    await saveAs(async () => { throw new Error('chyba'); }).catch(() => undefined);
    eq('#584 web, full: saving again cancelled or failed – still refused', [await W.writer.mayClose('uT', ask), asked, W.w.copyOwner], ['full', 1, 'uT']);
    await saveAs();
    answer = true;
    eq('#584 web, full: changed while asked – refused', await W.writer.mayClose('uT', async () => { W.w.shown.blocks[0].text = 'Ještě něco'; return true; }), 'full');
    await saveAs();
    eq('#584 web, full: agreed – closed, only in the file', [await W.writer.mayClose('uT', ask), asked, await W.writer.keepForAccount('uT', null)], ['yes', 2, 'file']);
    W.writer.projectLoaded();
    eq('#584 web, full: another project – refused, the download was of the previous one', [await W.writer.mayClose('uT', ask), asked], ['full', 2]);
    db.docs.add = add as typeof db.docs.add;
    eq('#584 web, room again: closed without asking', [await W.writer.mayClose('uT', ask), asked], ['yes', 2]);
    g.document = docWas;
  }
  // A newer app's version shown: nothing written, the window leaves the backup as it was
  const V = win('G584v');
  await V.opener.restoreLast();
  V.w.shown = proj('Novější', 'Co je v záloze');
  V.store.set({ kind: 'memory' }, 'Novější');
  V.w.copyOwner = 'uT';
  await V.writer.write();
  const vid = V.backups.id!;
  const was = ls.getItem(slotKey(vid));
  Object.defineProperty(V.store, 'newer', { value: 'opened' });
  const vk = await V.writer.keepForAccount('uT', null);
  eq('#584: a newer app’s version – its backup stays, the window in another one', [vk, ls.getItem(slotKey(vid)) === was, V.backups.id !== vid], [true, true, true]);
  ls.removeItem(slotKey(vid));
}

{
  // FDX (#177, D-122): a new unsaved project (never bound to the file), locked numbers, the note said;
  // a damaged file opens nothing and the project shown stays.
  const F = win('FDX');
  const fdx = '<FinalDraft><Content><Paragraph Type="Scene Heading" Number="4"><Text>INT. A</Text></Paragraph><Paragraph Type="Scene Heading" Number="5"><Text>INT. B</Text></Paragraph><Paragraph Type="Outline 1"><Text>x</Text></Paragraph></Content><TitlePage><Content><Paragraph Alignment="Center"><Text>Film</Text></Paragraph></Content></TitlePage></FinalDraft>';
  await F.opener.openChosen(async () => ({ path: null, name: 'film.fdx', content: fdx }));
  eq('FDX: opened as a new unsaved project named by its title page', [F.store.loc.kind, F.store.name, F.w.shown.meta.title], ['memory', 'Film', 'Film']);
  eq('FDX: scene numbers locked', [F.w.shown.sceneLock.locked, Object.values(F.w.shown.sceneLock.numbers)], [true, ['4', '5']]);
  eq('FDX: the note said', F.w.notes.includes('1 odstavec neznámého typu je ve scénáři jako akce.'), true);
  await F.opener.openChosen(async () => ({ path: null, name: 'bez-titulu.fdx', content: '<FinalDraft><Content><Paragraph><Text>a</Text></Paragraph></Content></FinalDraft>' }));
  eq('FDX: without a title page, named by the file without .fdx', F.store.name, 'bez-titulu');
  const before = F.w.shown;
  await F.opener.openChosen(async () => ({ path: null, name: 'zly.fdx', content: '<!DOCTYPE x []><FinalDraft/>' })).catch(() => undefined); // reported, then rethrown (as for every file)
  eq('FDX: a refused file opens nothing, told why', [F.w.shown === before, F.w.notes.some((n) => n.includes('DTD'))], [true, true]);
  // A format template (#356, D-178): an FDX exported as a stage play opens as one, and says so.
  await F.opener.openChosen(async () => ({ path: null, name: 'hra.fdx', content: toFdx(emptyMeta(), [{ id: 'c', type: 'character', text: 'PETR' }, { id: 'd', type: 'dialogue', text: 'Ahoj.' }], undefined, undefined, undefined, 'playcz') }));
  eq('FDX: a stage play opens with its template, the note says which', [F.w.shown.pageLayout?.format, F.w.notes.some((n) => n.includes('šablona formátu Divadelní hra (český rukopis)'))], ['playcz', true]);
}

{
  // Script import (#301, D-150): Otevřít… reads a laid-out .txt by its indentation, Fountain notes as ScriptNotes,
  // FDX revisions; openImport leaves the open project only for a previewed, parsed import.
  const I = win('IMP301');
  // A cue right after action (no empty line): Fountain would read one action – the indentation tells.
  const txt = ['INT. A - DEN', '', 'Akce.', '                    PETR', '          Ahoj.', '                    JANA', '          Čau.'].join('\n');
  await I.opener.openChosen(async () => ({ path: null, name: 'scenar.txt', content: txt }));
  eq('#301 Otevřít… .txt laid out: elements by indentation', I.w.shown.blocks.map((b) => b.type), ['scene', 'action', 'character', 'dialogue', 'character', 'dialogue']);
  await I.opener.openChosen(async () => ({ path: null, name: 'cisla.txt', content: txt.replace('INT. A - DEN', '7  INT. A - DEN  7') + '\n\nINT. B - DEN' }));
  eq('#604 Otevřít… .txt: some scenes without a number, told', [Object.values(I.w.shown.sceneLock.numbers), I.w.notes.some((n) => n.startsWith('Číslo v souboru nemá 1 z 2 scén'))], [['7'], true]);
  await I.opener.openChosen(async () => ({ path: null, name: 'film.fountain', content: 'INT. A - DEN\n\nAkce [[ověřit]] tady.\n' }));
  eq('#301 Otevřít… .fountain: the note as a ScriptNote, the text without it', [I.w.shown.blocks[1].text, I.w.shown.notes.map((n) => [n.text, n.draft])], ['Akce tady.', [['ověřit', 'Import ze souboru']]]);
  await I.opener.openChosen(async () => ({ path: null, name: 'rev.fdx', content: '<FinalDraft><Content><Paragraph Type="Action"><Text>A </Text><Text RevisionID="1">b</Text></Paragraph></Content></FinalDraft>' }));
  eq('#301 Otevřít… .fdx: revision marks', [I.w.shown.revisions.list.length, Object.values(I.w.shown.revisions.marks)[0]?.m.map((m) => [m[0], m[1]])], [1, [[2, 3]]]);
  await I.opener.openChosen(async () => ({ path: null, name: 'pozn.fdx', content: '<FinalDraft><Content><Paragraph Type="Action"><Text>Ona </Text><ScriptNote Name="Tempo" Color="#FFFF00000000"><Paragraph><Text>zrychlit</Text></Paragraph></ScriptNote><Text>jde.</Text></Paragraph></Content></FinalDraft>' }));
  eq('#601 Otevřít… .fdx: the ScriptNote at its element, the text without it, its colour said', [I.w.shown.blocks[0].text, I.w.shown.notes.map((n) => [n.text, n.quote, n.draft]), I.w.notes.some((n) => n.includes('vlastní barvu'))], ['Ona jde.', [['Tempo\nzrychlit', 'Ona jde.', 'Import ze souboru']], true]);
  const shown = I.w.shown;
  const opens = I.w.afterOpens;
  await I.opener.openImport(async () => null, async () => ({ project: proj('X', 'x'), name: 'X', note: null }));
  await I.opener.openImport(async () => ({ name: 'a.pdf', bytes: new Uint8Array() }), async () => null);
  eq('#301 openImport: cancelled picker or preview changes nothing, says nothing', [I.w.shown === shown, I.w.afterOpens, I.w.notes.filter((n) => n.includes('importovat')).length], [true, opens, 0]);
  await I.opener.openImport(async () => ({ name: 'a.pdf', bytes: new Uint8Array() }), async () => Promise.reject(new ImportError('PDF je chráněné heslem.')));
  eq('#301 openImport: a file that fails changes nothing, told why', [I.w.shown === shown, I.w.notes.at(-1)], [true, 'Scénář se nepodařilo importovat.\nPDF je chráněné heslem.']);
  I.w.switchOk = false;
  await I.opener.openImport(async () => ({ name: 'a.md', bytes: new Uint8Array() }), async () => ({ project: proj('Y', 'y'), name: 'Y', note: null }));
  eq('#301 openImport: the open project kept when leaving it is refused', I.w.shown === shown, true);
  I.w.switchOk = true;
  await I.opener.openImport(async () => ({ name: 'a.md', bytes: new Uint8Array() }), async () => ({ project: proj('Z', 'z obsah'), name: 'Z', note: null }));
  eq('#301 openImport: opened as a new unsaved project', [texts(I.w.shown), I.store.loc.kind, I.store.name], [['z obsah'], 'memory', 'Z']);
}

// ==================================================================== #536 – no other opening while a script import runs
{
  // The import's preview would replace a project opened meanwhile: every way of opening one says the import
  // runs (as a second import does, #521) and changes nothing – the open project, its file and its backup stay.
  const { IMPORT_BUSY } = await import('../src/importbusy');
  const J = win('IMP536');
  await J.backups.start();
  onDrive('d536', proj('Otevřený', 'otevřený projekt'));
  onDrive('d536b', proj('Jiný', 'jiný projekt'));
  await J.opener.openDrive({ id: 'd536', name: 'Otevreny.aidraft.json' });
  const shown = J.w.shown;
  const loc = J.store.locKey;
  const opens = J.w.afterOpens;
  J.w.importing = true;
  const notes = J.w.notes.length;
  let picked = 0;
  let asked = 0;
  J.w.beforeSwitchHook = () => void asked++;
  await J.opener.openDrive({ id: 'd536b', name: 'Jiny.aidraft.json' });
  await J.opener.openChosen(async () => {
    picked++;
    return { path: null, name: 'jiny.fountain', content: 'INT. B - DEN\n\nJiný.\n' };
  });
  await J.opener.openPath('C:/Projekty/jiny.aidraft.json');
  const created = await J.opener.newProject(proj('Nový', 'nový'), 'Nový', 'local');
  // A real abandoned backup (a crashed window): refused, never taken – it stays byte for byte, still listed.
  onDrive('d536c', proj('Spadlé', 'spadlý soubor'));
  const crashed = await crashedWith('IMP536crash', 'd536c', 'neuloženo před pádem');
  const rawBackup = ls.getItem(slotKey(crashed));
  const restored = await J.opener.restoreBackup(crashed);
  const kept = [ls.getItem(slotKey(crashed)) === rawBackup, !!hub.holder(lockName.backup(crashed)), (await J.backups.list()).some((b) => b.id === crashed)];
  // Otevřít nedávné (report = false: the Hub says why): refused quietly – no throw, the file stays in the list.
  const recent = await J.opener.openPath('C:/Projekty/nedavny.aidraft.json', false).then(
    () => 'ok',
    () => 'threw',
  );
  eq('#536 during an import: nothing opened, nothing asked, no file chosen', [J.w.shown === shown, J.store.locKey, J.w.afterOpens, asked, picked, created], [true, loc, opens, 0, 0, false]);
  eq('#536 … each says the import runs (the backup on its card)', [J.w.notes.slice(notes), restored.msg], [[IMPORT_BUSY, IMPORT_BUSY, IMPORT_BUSY, IMPORT_BUSY, IMPORT_BUSY], IMPORT_BUSY]);
  eq('#536 the refused backup is kept as it was (not taken, still on the start page)', kept, [true, false, true]);
  eq('#536 a recent file refused without an error (it stays in the list)', recent, 'ok');
  // The import itself opens (it is the one running).
  await J.opener.openImport(async () => ({ name: 'a.md', bytes: new Uint8Array() }), async () => ({ project: proj('Imp', 'importováno'), name: 'Imp', note: null }));
  eq('#536 the running import itself opens its project', [texts(J.w.shown), J.store.loc.kind], [['importováno'], 'memory']);
  // Once it has ended, opening works again.
  J.w.importing = false;
  J.w.beforeSwitchHook = null;
  await J.opener.openDrive({ id: 'd536b', name: 'Jiny.aidraft.json' });
  eq('#536 after the import: a project opens again', [texts(J.w.shown), J.store.locKey], [['jiný projekt'], 'drive:d536b']);
}

// ==================================================================== #229 – the open project is left only for a project that opens
{
  const A = win('L229');
  await A.backups.start();
  onDrive('dL1', proj('L1', 'L1 obsah'));
  onDrive('dL2', proj('L2', 'L2 obsah'));
  onDrive('dLbad', '{"blocks": [');
  await A.opener.openDrive({ id: 'dL1', name: 'dL1.aidraft.json' });
  let switches = 0;
  let seen: { opens: number; loc: string | null; shown: string[] } | null = null;
  A.w.beforeSwitchHook = () => {
    switches++;
    seen = { opens: driveOpens, loc: A.store.locKey, shown: texts(A.w.shown) };
  };
  const state = () => [A.store.locKey, texts(A.w.shown), A.store.lockState, hub.holder(lockName.edit('drive:dL1')), hub.holder(lockName.edit('drive:dL2'))];
  const kept = ['drive:dL1', ['L1 obsah'], 'own', 'L229', undefined];

  // The download fails: reported, never left
  driveOffline = true;
  let n0 = A.w.notes.length;
  await A.opener.openDrive({ id: 'dL2', name: 'dL2.aidraft.json' });
  driveOffline = false;
  eq('#229 Drive download fails: never left, L1 bound, shown and locked, L2 free, reported', [switches, ...state(), A.w.notes.length - n0], [0, ...kept, 1]);
  // A damaged Drive file: the same
  n0 = A.w.notes.length;
  await A.opener.openDrive({ id: 'dLbad', name: 'dLbad.aidraft.json' });
  eq('#229 damaged Drive file: never left, L1 kept, its lock free, reported', [switches, ...state(), hub.holder(lockName.edit('drive:dLbad')), A.w.notes.length - n0], [0, ...kept, undefined, 1]);
  // Leaving cancelled (e.g. the Bible's unsaved edit): downloaded, then nothing changes, nothing said
  A.w.switchOk = false;
  n0 = A.w.notes.length;
  await A.opener.openDrive({ id: 'dL2', name: 'dL2.aidraft.json' });
  A.w.switchOk = true;
  eq('#229 leaving cancelled: asked once, L1 kept, L2’s lock given up, nothing said', [switches, ...state(), A.w.notes.length - n0], [1, ...kept, 0]);
  A.type('L1 po zrušení');
  await A.store.save();
  eq('#229 … L1 still saves into its own project (queued for L1, nothing for L2)', [(await queued('dL1')).some((i) => String(i.payload).includes('L1 po zrušení')), (await queued('dL2')).length], [true, 0]);
  // Opened: downloaded before leaving, left while L1 is still bound and shown, then L2 shown
  switches = 0;
  const before = driveOpens;
  await A.opener.openDrive({ id: 'dL2', name: 'dL2.aidraft.json' });
  eq('#229 opened: left after the download, while L1 still bound and shown', [switches, seen], [1, { opens: before + 1, loc: 'drive:dL1', shown: ['L1 obsah', 'L1 po zrušení'] }]);
  eq('#229 … L2 bound, shown and locked; L1’s lock given up', [A.store.locKey, texts(A.w.shown), hub.holder(lockName.edit('drive:dL2')), hub.holder(lockName.edit('drive:dL1'))], ['drive:dL2', ['L2 obsah'], 'L229', undefined]);
  // The project open now opened again: left first (what leaving saves is what is downloaded)
  switches = 0;
  A.type('L2 při odchodu');
  A.w.beforeSwitchHook = async () => {
    switches++;
    seen = { opens: driveOpens, loc: A.store.locKey, shown: texts(A.w.shown) };
    await A.store.save();
  };
  const b2 = driveOpens;
  await A.opener.openDrive({ id: 'dL2', name: 'dL2.aidraft.json' });
  eq('#229 the open project again: left before the download, the saved content shown', [switches, seen!.opens, texts(A.w.shown)], [1, b2, ['L2 obsah', 'L2 při odchodu']]);
  // Another opening while the user is asked about leaving: this one ends quietly, never bound, its lock free
  onDrive('dL3', proj('L3', 'L3 obsah'));
  A.w.beforeSwitchHook = () => A.attempts.supersede();
  n0 = A.w.notes.length;
  await A.opener.openDrive({ id: 'dL3', name: 'dL3.aidraft.json' });
  eq('#229 overtaken while asked: L2 kept, L3 never bound, its lock free, nothing said', [A.store.locKey, texts(A.w.shown), hub.holder(lockName.edit('drive:dL3')), A.w.notes.length - n0], ['drive:dL2', ['L2 obsah', 'L2 při odchodu'], undefined, 0]);
  // Overtaken by „Pokračovat“ (main.ts joins again there) or a newer opening (it decides): not here.
  eq('#229 … overtaken: not joined again by this opening', A.w.rejoins, 0);
  A.w.beforeSwitchHook = null;
  await db.sync_queue.clear();
}
{
  // #229: typing while the other project is downloaded – never lost, whatever happens to the opening
  const A = win('M229');
  await A.backups.start();
  onDrive('dM1', proj('M1', 'M1 obsah'));
  onDrive('dM2', proj('M2', 'M2 obsah'));
  await A.opener.openDrive({ id: 'dM1', name: 'dM1.aidraft.json' });
  let switches = 0;
  A.w.beforeSwitchHook = () => void switches++;
  const held = async (during: () => void, run: () => Promise<void>) => {
    let open!: () => void;
    openGate = new Promise<void>((r) => (open = r));
    const p = run();
    await wait(10);
    during();
    openGate = null;
    open();
    await p;
  };
  const kept = async (label: string, text: string) => {
    await A.store.save();
    eq(`#229 ${label}: M1 bound, shown, locked; the text typed meanwhile saved into M1`, [A.store.locKey, texts(A.w.shown).includes(text), A.store.lockState, (await queued('dM1')).some((i) => String(i.payload).includes(text)), (await queued('dM2')).length], ['drive:dM1', true, 'own', true, 0]);
  };
  // (a) the download fails
  await held(() => {
    A.type('psáno při selhání');
    driveOffline = true;
  }, () => A.opener.openDrive({ id: 'dM2', name: 'dM2.aidraft.json' }));
  driveOffline = false;
  eq('#229 typed, download failed: never left, reported, not joined again (never left)', [switches, A.w.notes.length, A.w.rejoins], [0, 1, 0]);
  await kept('typed, download failed', 'psáno při selhání');
  // (b) leaving cancelled
  A.w.switchOk = false;
  await held(() => A.type('psáno při zrušení'), () => A.opener.openDrive({ id: 'dM2', name: 'dM2.aidraft.json' }));
  A.w.switchOk = true;
  eq('#229 typed, leaving cancelled: asked once', switches, 1);
  await kept('typed, leaving cancelled', 'psáno při zrušení');
  // (c) „Pokračovat“ (another opening) while downloading: never asked, nothing said, M2's lock free
  switches = 0;
  const n0 = A.w.notes.length;
  await held(() => A.attempts.supersede(), () => A.opener.openDrive({ id: 'dM2', name: 'dM2.aidraft.json' }));
  eq('#229 overtaken while downloading: never asked, nothing said, M1 kept, M2 free', [switches, A.w.notes.length - n0, A.store.locKey, hub.holder(lockName.edit('drive:dM2'))], [0, 0, 'drive:dM1', undefined]);
  // Another account signed in while downloading (D-080): never asked – nothing left for a project of another account
  const { setCurrentAccount } = await import('../src/local/db');
  await held(() => setCurrentAccount('uB'), () => A.opener.openDrive({ id: 'dM2', name: 'dM2.aidraft.json' }));
  setCurrentAccount('uT');
  eq('#229 account changed while downloading: never asked, M1 kept, M2 free', [switches, A.store.locKey, hub.holder(lockName.edit('drive:dM2'))], [0, 'drive:dM1', undefined]);
  // (d) left, then loading fails: back on M1 as it was after leaving (renewed), its lock again, joined again
  switches = 0;
  A.w.beforeSwitchHook = async () => {
    switches++;
    await A.store.save();
  };
  A.w.loadFails = true;
  await held(() => A.type('psáno před odchodem'), () => A.opener.openDrive({ id: 'dM2', name: 'dM2.aidraft.json' }));
  await wait(100); // its lock taken again
  eq('#229 left, load failed: M1 bound (not detached), locked, shown, joined again, reported', [switches, A.store.locKey, A.store.lockState, texts(A.w.shown).includes('psáno před odchodem'), A.w.rejoins, hub.holder(lockName.edit('drive:dM2'))], [1, 'drive:dM1', 'own', true, 1, undefined]);
  await kept('left, load failed', 'psáno před odchodem');
  A.w.beforeSwitchHook = null;
  await db.sync_queue.clear();
}
{
  // #229: opened read-only (another window edits it, D-071) – asked only after the download, too
  const B = win('R229b');
  onDrive('dQ1', proj('Q1', 'Q1 obsah'));
  onDrive('dQ2', proj('Q2', 'Q2 obsah'));
  await B.opener.openDrive({ id: 'dQ2', name: 'dQ2.aidraft.json' });
  const A = win('R229a');
  await A.opener.openDrive({ id: 'dQ1', name: 'dQ1.aidraft.json' });
  let seen = -1;
  A.w.beforeSwitchHook = () => void (seen = driveOpens);
  A.w.switchOk = false;
  await A.opener.openDrive({ id: 'dQ2', name: 'dQ2.aidraft.json' });
  eq('#229 read-only, leaving cancelled: R1 kept and locked, R2 still B’s', [A.store.locKey, A.store.lockState, hub.holder(lockName.edit('drive:dQ2'))], ['drive:dQ1', 'own', 'R229b']);
  A.w.switchOk = true;
  const before = driveOpens;
  await A.opener.openDrive({ id: 'dQ2', name: 'dQ2.aidraft.json' });
  eq('#229 read-only, opened: asked after the download, R2 shown read-only, R1 free', [seen, A.store.locKey, A.store.lockState !== 'own', texts(A.w.shown), hub.holder(lockName.edit('drive:dQ1'))], [before + 1, 'drive:dQ2', true, ['Q2 obsah'], undefined]);
  A.w.beforeSwitchHook = null;
  await db.sync_queue.clear();
}

// ==================================================================== G4 #229 – messages about the project to open only once the user decided
{
  const { onOlderVersionSaved } = await import('../src/store');
  const told: string[] = [];
  const off = onOlderVersionSaved((loc) => void told.push(loc));
  const alerts: string[] = [];
  const g = globalThis as unknown as { alert?: (m: string) => void };
  const realAlert = g.alert;
  g.alert = (m: string) => void alerts.push(m);
  const stamped = (text: string, version: number, lv?: number) => {
    const p = proj('Starší', text);
    p.rev = { updatedAt: version, version, ...(lv ? { lv } : {}) } as Project['rev'];
    return JSON.stringify(p);
  };
  const A = win('N229');
  onDrive('dN1', proj('N1', 'N1 obsah'));
  onDrive('dN2', stamped('N2 známé', 1, 2));
  onDrive('dN3', proj('N3', 'N3 obsah'));
  // Known on this device first (base, device copy)
  await A.opener.openDrive({ id: 'dN2', name: 'dN2.aidraft.json' });
  await A.opener.openDrive({ id: 'dN3', name: 'dN3.aidraft.json' });
  await A.opener.openDrive({ id: 'dN1', name: 'dN1.aidraft.json' });
  // #127: an older app saved N2 meanwhile; N3 grew above 200 MB on Drive
  drive.get('dN2')!.content = stamped('N2 ze starší verze', 2);
  drive.get('dN2')!.version++;
  drive.get('dN3')!.tooLarge = true;
  let atAsk: { told: number; alerts: number } | null = null;
  A.w.beforeSwitchHook = async () => {
    await wait(5);
    atAsk = { told: told.length, alerts: alerts.filter((m) => m.includes('200 MB')).length };
  };
  A.w.switchOk = false;
  await A.opener.openDrive({ id: 'dN2', name: 'dN2.aidraft.json' });
  await wait(5);
  eq('G4 #229 #127 not told while asked; told once cancelled (the base may be replaced already)', [atAsk, told], [{ told: 0, alerts: 0 }, ['drive:dN2']]);
  await A.opener.openDrive({ id: 'dN3', name: 'dN3.aidraft.json' });
  await wait(5);
  eq('G4 #229 too large: nothing said while asked nor once cancelled (the copy never opened)', [atAsk, alerts.filter((m) => m.includes('200 MB')).length, A.store.locKey], [{ told: 1, alerts: 0 }, 0, 'drive:dN1']);
  A.w.switchOk = true;
  await A.opener.openDrive({ id: 'dN3', name: 'dN3.aidraft.json' });
  await wait(5);
  eq('G4 #229 too large: said once the copy is opened (after leaving)', [atAsk!.alerts, alerts.filter((m) => m.includes('200 MB')).length, A.store.locKey], [0, 1, 'drive:dN3']);
  A.w.beforeSwitchHook = null;
  g.alert = realAlert;
  off();
  await db.sync_queue.clear();
}

// G4 #234: Uložit jako of a colleague's project – left only while that session is still open and Save as still the latest
{
  const { guestSaveAsStep } = await import('../src/opening');
  const mk = (pid: string | null) => {
    const log: string[] = [];
    let cur = pid;
    let fresh = true;
    const step = guestSaveAsStep({ guestPid: () => cur, still: () => fresh, leave: async () => void log.push('leave'), dropShare: () => void log.push('drop') });
    return { step, log, set: (p: string | null) => (cur = p), stale: () => (fresh = false) };
  };
  eq('G4 #234 not a guest: no step', mk(null).step, undefined);
  const a = mk('P1');
  await a.step!();
  eq('G4 #234 guest: left, then the sharing dropped', a.log, ['leave', 'drop']);
  const b = mk('P1');
  b.set('P2');
  const eb = await b.step!().then(() => null, (e) => (e as Error).constructor.name);
  const c = mk('P1');
  c.set(null);
  const ec = await c.step!().then(() => null, (e) => (e as Error).constructor.name);
  const d = mk('P1');
  d.stale();
  const ed = await d.step!().then(() => null, (e) => (e as Error).constructor.name);
  eq('G4 #234 another session / none / another project opened meanwhile: nothing left or dropped (quiet)', [eb, ec, ed, b.log, c.log, d.log], ['StaleOpen', 'StaleOpen', 'StaleOpen', [], [], []]);
}

// D-161: a further window of the desktop app (Nové okno, a second start) never restores another window's
// abandoned backup – it waits in the Hub, its bytes and its lock untouched; the first window of a start does.
{
  onDrive('d161', proj('W161', 'původní'));
  const id = await crashedWith('W161', 'd161', 'jen v záloze');
  const before = ls.getItem(slotKey(id));
  const F = win('W161f');
  const res = await F.opener.restoreLast(undefined, { abandoned: false });
  eq('D-161: a further window restores nothing (the Hub)', [res.r, F.store.loc.kind, ls.getItem(slotKey(id)) === before], [false, 'memory', true]);
  const M = win('W161m');
  const res2 = await M.opener.restoreLast(undefined, Promise.resolve({ abandoned: true }));
  eq('D-161: the first window restores it (the option may come later, as a promise)', [res2.r, M.store.loc.kind], [true, 'drive']);
  await db.sync_queue.clear();
}

{
  // #659: a file that is cut short, and one that is fine but no project – in Czech, the open project stays
  const A = win('A659');
  await A.opener.openChosen(async () => ({ path: null, name: 'Dobrý.aidraft.json', content: JSON.stringify(proj('Dobrý', 'otevřený projekt')) }));
  const was = A.w.notes.length;
  for (const [name, content] of [['useknuty.json', '{"format":"aidraft","blocks":[{"id'], ['prazdny.json', ''], ['projekt', '{"format":'], ['hra.cau', '{"formatVersion":1,"snippets":'], ['jiny.json', '{"name":"balíček"}'], ['cislo.json', '5']])
    await A.opener.openChosen(async () => ({ path: null, name, content })).catch(() => undefined); // reported, then rethrown
  const damaged = 'Soubor se nepodařilo otevřít.\nSoubor je poškozený nebo neúplný, a tak ho nejde otevřít. Zkuste jeho starší verzi, zálohu z úvodní stránky nebo kopii na Google Disku.';
  const other = 'Soubor se nepodařilo otevřít.\nSoubor jde přečíst, ale není to projekt EZDraftu. Soubory projektů obvykle končí na .aidraft.json.';
  eq('#659 a damaged file and a file of something else: each its own sentence', A.w.notes.slice(was), [damaged, damaged, damaged, damaged, other, other]);
  eq('#659 … the open project stays', texts(A.w.shown), ['otevřený projekt']);
}

// ==================================================================== #652, #656 – a project over 5 MB, a project that could not be opened
/** A project whose JSON doesn't fit into localStorage (over 5 MB). */
const bigProj = (title: string, text: string): Project => {
  const p = proj(title, text);
  p.blocks.push(...Array.from({ length: 60 }, (_, i) => ({ id: `v${i}`, type: 'action', text: `${i} `.padEnd(95_000, 'x') }) as Project['blocks'][number]));
  return p;
};
/** A window that knows the signed-in account (as the app's). */
const awin = (id: string, session?: FakeStorage, o: { track?: boolean; noCloud?: boolean; noLocks?: boolean } = {}) => win(id, session, { ...o, account: () => currentAccount() });
// The windows of the tests above are gone (a start of the app reads the last run only when none runs).
for (const l of (await hub.client('all').query()).held ?? []) hub.crash((l as { clientId: string }).clientId);
const bigRows = () => db.docs.where('key').startsWith('wbak:').primaryKeys();
const clearBig = async () => db.docs.bulkDelete(await bigRows());
const raw = (id: string) => ls.getItem(slotKey(id)) ?? '';
const words = (p: unknown) => texts(p).filter((t) => t.length < 1000);
/** The scheduled backup written, its content stored, the row before it gone (that one waits for the journal). */
const stored = async (x: Win) => {
  await x.fire();
  await x.backups.settled();
  await x.idle();
};
const clearSlots = () => {
  for (const k of Object.keys(ls.snapshot())) if (k.startsWith('aidraft.')) ls.removeItem(k);
};
/** Saved: what was typed is in the device's copy and the outbox (offline). */
const savedNow = async (x: Win) => {
  await x.store.saveCurrent();
  await stored(x);
};
{
  // Saved and unchanged: only where it is – the next start, a reload; never the small project before it
  clearSlots();
  await clearBig();
  onDrive('dS1', proj('Malý', 'malý'));
  onDrive('dB1', bigProj('Velký', 'velký text'));
  eq('#652 the test project is over 5 MB', drive.get('dB1')!.content.length > 5 * 1024 * 1024 && JSON.stringify(normalizeProject(JSON.parse(drive.get('dB1')!.content))).length > 5 * 1024 * 1024, true);
  const session = new FakeStorage();
  const A = awin('BG1', session);
  await A.backups.start();
  await A.opener.openDrive({ id: 'dS1', name: 'dS1.aidraft.json' });
  await stored(A);
  await A.opener.openDrive({ id: 'dB1', name: 'dB1.aidraft.json' });
  await stored(A);
  const id = A.backups.id!;
  eq('#652 saved: its place only, nothing in the database, nothing said', [slot(A)?.big, locOf(slot(A)), raw(id).length < 1000, (await bigRows()).length, A.w.unkept], [null, 'drive:dB1', true, 0, []]);
  hub.crash('BG1');
  const R = awin('BG1r', session.copy());
  const re = await R.opener.restoreLast();
  eq('#652 a reload opens it from its place', [re.r, re.note, R.store.locKey, words(R.w.shown)], [true, null, 'drive:dB1', ['velký text']]);
  hub.crash('BG1r');
  const S = awin('BG1s');
  const rs = await S.opener.restoreLast();
  eq('#652 the next start too – not the project open before', [rs.r, rs.note, S.store.locKey, S.backups.id], [true, null, 'drive:dB1', id]);
  // Unsaved changes: their content in the database; restored after a crash as a small project's are
  S.type('neuložená věta');
  await stored(S);
  const rows = await bigRows();
  eq('#652 unsaved: the content in the database, named by the backup', [slot(S)?.pending, slot(S)?.big, rows.length], [true, rows[0], 1]);
  hub.crash('BG1s');
  await db.sync_queue.clear();
  S.store.set({ kind: 'memory' }, 'konec');
  await putDoc({ key: 'cache:drive:uT:dB1', content: drive.get('dB1')!.content });
  const C = awin('BG1c');
  const rc = await C.opener.restoreLast();
  eq('#652 after a crash: the file opened, the changes kept and offered', [rc.r, rc.kept?.id, words(C.w.shown), (await C.backups.list()).map((b) => [b.id, b.title, b.unsaved])], [true, id, ['velký text'], [[id, 'Velký', true]]]);
  const o = await C.opener.restoreBackup(id, { unsaved: true });
  C.w.dirty = true; // as main.ts marks it
  eq('#652 … and opened with them, unsaved', [o.msg, o.opened?.detached, words(C.w.shown), C.store.loc.kind], [null, 'differs', ['velký text', 'neuložená věta'], 'memory']);
  await stored(C);
  eq('#652 a big project without a file: its content in the database, one row', [slot(C)?.big === (await bigRows())[0], (await bigRows()).length, C.w.unkept], [true, 1, []]);
  hub.crash('BG1c');
  // Without a file and unsaved: whole again after a start
  const D = awin('BG1d');
  const rd = await D.opener.restoreLast();
  eq('#652 a big project without a file after a crash: whole', [rd.r, words(D.w.shown), D.w.dirty], [true, ['velký text', 'neuložená věta'], true]);
  await db.sync_queue.clear();
  hub.crash('BG1d');
}
{
  // Saved again: the content goes from the database
  clearSlots();
  await clearBig();
  onDrive('dB2', bigProj('Uložený', 'text'));
  const A = awin('BG2');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dB2', name: 'dB2.aidraft.json' });
  A.type('další');
  await stored(A);
  const before = (await bigRows()).length;
  await savedNow(A);
  eq('#652 saved: the place again, the row gone', [before, slot(A)?.big, slot(A)?.pending, (await bigRows()).length], [1, null, false, 0]);
  await db.sync_queue.clear();
  // Two windows, each its own big project with unsaved changes; both restored (#369), the front one first (#629)
  clearSlots();
  hub.crash('BG2');
  onDrive('dB3', bigProj('Druhý', 'druhý text'));
  const P = awin('BG3p', undefined, { track: true });
  const Q = awin('BG3q', undefined, { track: true });
  await P.backups.start();
  await Q.backups.start({ abandoned: false });
  await P.opener.openDrive({ id: 'dB2', name: 'dB2.aidraft.json' });
  await Q.opener.openDrive({ id: 'dB3', name: 'dB3.aidraft.json' });
  P.type('z okna P');
  Q.type('z okna Q');
  await Promise.all([stored(P), stored(Q)]);
  eq('#652 two windows: two rows, each named by its own backup', [(await bigRows()).sort(), slot(P)?.big !== slot(Q)?.big], [[slot(P)?.big, slot(Q)?.big].sort(), true]);
  await Promise.all([savedNow(P), savedNow(Q)]);
  P.backups.inFront(1000);
  Q.backups.inFront(2000);
  const [pid, qid] = [P.backups.id!, Q.backups.id!];
  hub.crash('BG3p');
  hub.crash('BG3q');
  const N = awin('BG3n', undefined, { track: true });
  const rn = await N.opener.restoreLast();
  const others = await N.backups.lastRunOthers();
  const M = awin('BG3m', undefined, { track: true });
  const rm = await M.opener.restoreLast(undefined, { abandoned: false, only: others[0] });
  eq('#652 both windows restored from where their projects are', [rn.r, N.backups.id, words(N.w.shown), others, rm.r, words(M.w.shown)], [true, qid, ['druhý text', 'z okna Q'], [pid], true, ['text', 'další', 'z okna P']]);
  await db.sync_queue.clear();
  hub.crash('BG3n');
  hub.crash('BG3m');
}
{
  // The database can't store it: told only when the work is nowhere else; the backup is this project's, not the one before
  clearSlots();
  await clearBig();
  onDrive('dS4', proj('Malý', 'malý'));
  onDrive('dB4', bigProj('Nezálohovaný', 'text'));
  const A = awin('BG4');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dS4', name: 'dS4.aidraft.json' });
  await stored(A);
  const add = db.docs.add.bind(db.docs);
  (db.docs as unknown as { add: unknown }).add = () => Promise.reject(new Error('quota'));
  await A.opener.openDrive({ id: 'dB4', name: 'dB4.aidraft.json' });
  A.type('nezálohováno');
  await stored(A);
  eq('#652 full database: the window’s project is this one; nothing said while it is being saved', [locOf(slot(A)), slot(A)?.big, slot(A)?.pending, A.w.unkept], ['drive:dB4', null, true, []]);
  A.store.error = 'chyba';
  A.writer.storeChanged();
  A.writer.storeChanged();
  eq('#652 … saving failed too: said once', A.w.unkept, ['failed']);
  A.store.error = null;
  hub.crash('BG4');
  await db.sync_queue.clear();
  A.store.set({ kind: 'memory' }, 'konec');
  const B = awin('BG4b');
  const rb = await B.opener.restoreLast();
  eq('#652 after a crash: opened as saved, said that the last changes are missing', [rb.r, words(B.w.shown), rb.stay, /zkontrolujte poslední úpravy/.test(rb.note ?? ''), rb.kept], [true, ['text'], true, true, undefined]);
  // Without a file: said, and the saved project before is not kept as this window's
  B.store.set({ kind: 'memory' }, 'Bez souboru');
  B.w.dirty = true;
  B.writer.schedule();
  await stored(B);
  eq('#652 without a file and no room: said; the backup of the saved project before is gone', [B.w.unkept, slot(B)], [['unsaved'], null]);
  (db.docs as unknown as { add: unknown }).add = add;
  B.writer.schedule();
  await stored(B);
  eq('#652 room again: backed up', typeof slot(B)?.big, 'string');
  await db.sync_queue.clear();
  hub.crash('BG4b');
}
{
  // The content can't be read now / is gone
  clearSlots();
  await clearBig();
  const p = bigProj('Čtení', 'čtu');
  const A = awin('BG5');
  await A.backups.start();
  A.w.shown = p;
  A.w.dirty = true;
  A.writer.schedule();
  await stored(A);
  const id = A.backups.id!;
  const kept = raw(id);
  hub.crash('BG5');
  const get = db.docs.get.bind(db.docs);
  (db.docs as unknown as { get: unknown }).get = () => Promise.reject(new Error('blocked'));
  const B = awin('BG5b');
  const r = await B.opener.restoreLast();
  (db.docs as unknown as { get: unknown }).get = get;
  eq('#652 unreadable now: not opened, said, the backup and its row stay', [r.r, /nejde.*přečíst/.test(r.note ?? ''), raw(id) === kept, (await bigRows()).length], [false, true, true, 1]);
  const again = await B.opener.restoreBackup(id);
  eq('#652 … opened from the start page once it can be read', [again.msg, words(B.w.shown)], [null, ['čtu']]);
  await stored(B);
  hub.crash('BG5b');
  await clearBig();
  const C = awin('BG5c');
  const rc = await C.opener.restoreLast();
  const rm = await C.opener.restoreBackup(id);
  eq('#652 its row gone: the start leaves it for the Projects page, where it is said', [rc.r, rc.note, (await C.backups.list()).map((b) => b.id), /už není/.test(rm.msg ?? '')], [false, null, [id], true]);
  hub.crash('BG5c');
}
{
  // Another account: neither the place of its big project nor a colleague's content
  clearSlots();
  await clearBig();
  onDrive('dB6', bigProj('Účet T', 'text T'));
  const A = awin('BG6');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dB6', name: 'dB6.aidraft.json' });
  await stored(A);
  const id = A.backups.id!;
  hub.crash('BG6');
  setCurrentAccount('uX');
  const X = awin('BG6x');
  const rx = await X.opener.restoreLast();
  eq('#652 another account: its place is not opened nor listed', [rx.r, X.store.locKey, await X.backups.list(), raw(id) !== ''], [false, null, [], true]);
  setCurrentAccount('uT');
  eq('#656 its own account again: offered', (await X.backups.list()).map((b) => [b.id, b.unopened, b.place]), [[id, true, true]]);
  hub.crash('BG6x');
  clearSlots();
  const G = awin('BG6g');
  await G.backups.start();
  G.w.shown = bigProj('Kolegův', 'kolega');
  G.w.copyOwner = 'uT';
  G.w.dirty = true;
  G.writer.schedule();
  await stored(G);
  const gid = G.backups.id!;
  hub.crash('BG6g');
  setCurrentAccount('uX');
  const Y = awin('BG6y');
  eq('#652 a colleague’s big project (D-204): not offered, read, taken nor cleared for another account', [(await Y.opener.restoreLast()).r, await Y.backups.list(), await Y.backups.readFull(gid), await Y.backups.take(gid), await Y.backups.discard(gid), (await bigRows()).length], [false, [], null, null, 'changed', 1]);
  setCurrentAccount('uT');
  eq('#652 … its own account: read whole', words((await Y.backups.readFull(gid))?.project), ['kolega']);
  eq('#652 discarded: its content goes too', [await Y.backups.discard(gid), await wait(5), await bigRows()], ['done', undefined, []]);
  hub.crash('BG6y');
}
{
  // #656: the project is being sent from another window – said truly, offered again; opened with one button
  for (const pending of [true, false]) {
    clearSlots();
    const file = pending ? 'dU1' : 'dU2';
    onDrive(file, proj('Odesílaný', 'původní'));
    onDrive('dU0', proj('Jiný', 'jiný'));
    const Z = awin(`UN${file}z`, undefined, { track: true });
    await Z.backups.start();
    await Z.opener.openDrive({ id: 'dU0', name: 'dU0.aidraft.json' });
    await stored(Z);
    const A = awin(`UN${file}a`, undefined, { track: true });
    await A.backups.start({ abandoned: false });
    await A.opener.openDrive({ id: file, name: `${file}.aidraft.json` });
    A.type('připsáno');
    if (pending) await stored(A);
    else await savedNow(A);
    const id = A.backups.id!;
    A.backups.inFront(5000);
    hub.crash(`UN${file}z`);
    hub.crash(`UN${file}a`);
    if (pending) {
      A.store.set({ kind: 'memory' }, 'konec');
      await putDoc({ key: `cache:drive:uT:${file}`, content: JSON.stringify(proj('Odesílaný', 'původní')) });
    }
    const session = new FakeStorage();
    const B = awin(`UN${file}b`, session, { track: true });
    const open = B.store.openDrive.bind(B.store);
    B.store.openDrive = async () => {
      throw new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.');
    };
    const r = await B.opener.restoreLast();
    const label = pending ? 'unsaved' : 'saved';
    eq(`#656 ${label}: not opened, said where the changes are`, [r.r, B.store.locKey, (pending ? /neuložené změny jsou v záloze/ : /uložené v tomto zařízení/).test(r.note ?? ''), /„Zkusit otevřít znovu“/.test(r.note ?? '')], [false, null, true, true]);
    eq(`#656 ${label}: it is on the start page as said`, (await B.backups.list()).filter((b) => b.unopened).map((b) => [b.id, b.unsaved]), [[id, pending]]);
    setCurrentAccount('uX');
    eq(`#656 ${label}: another account isn’t offered a saved one`, (await B.backups.list()).some((b) => b.unopened), false);
    setCurrentAccount('uT');
    // A reload and the next start try it again, not the other project
    hub.crash(`UN${file}b`);
    const L = awin(`UN${file}l`, session, { track: true });
    L.store.openDrive = B.store.openDrive;
    const rl = await L.opener.restoreLast();
    eq(`#656 ${label}: after a reload tried again, still the one offered`, [rl.r, (await L.backups.list()).filter((b) => b.unopened).map((b) => b.id)], [false, [id]]);
    hub.crash(`UN${file}l`);
    const N = awin(`UN${file}n`, undefined, { track: true });
    N.store.openDrive = B.store.openDrive;
    await N.opener.restoreLast();
    await wait(0);
    eq(`#656 ${label}: the next start tries it again too`, (await N.backups.list()).filter((b) => b.unopened).map((b) => b.id), [id]);
    const still = await N.opener.restoreBackup(id);
    eq(`#656 ${label}: tried in vain: said, offered again at once`, [!!still.msg, (await N.backups.list()).filter((b) => b.unopened).map((b) => b.id)], [true, [id]]);
    // It can be opened now
    N.store.openDrive = ((...a: Parameters<typeof open>) => ProjectStore.prototype.openDrive.apply(N.store, a)) as typeof open;
    const back = await N.opener.restoreBackup(id);
    eq(`#656 ${label}: one button opens it with the text`, [back.msg, texts(N.w.shown), (await N.backups.list()).some((b) => b.unopened)], [null, ['původní', 'připsáno'], false]);
    await db.sync_queue.clear();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`UN${file}n`);
  }
}
{
  // #656: another project opened instead – the next start is that one's
  clearSlots();
  onDrive('dU3', proj('Nejde', 'nejde'));
  onDrive('dU4', proj('Místo něj', 'místo'));
  const A = awin('UN3a', undefined, { track: true });
  await A.backups.start();
  await A.opener.openDrive({ id: 'dU3', name: 'dU3.aidraft.json' });
  await stored(A);
  const id = A.backups.id!;
  hub.crash('UN3a');
  const session = new FakeStorage();
  const B = awin('UN3b', session, { track: true });
  const own = B.store.openDrive;
  B.store.openDrive = () => Promise.reject(new Error('teď ne'));
  await B.opener.restoreLast();
  B.store.openDrive = own;
  await B.opener.openDrive({ id: 'dU4', name: 'dU4.aidraft.json' });
  await stored(B);
  eq('#656 another project open: the one not opened stays on the start page', (await B.backups.list()).map((b) => [b.id, b.unopened]), [[id, true]]);
  hub.crash('UN3b');
  eq('#656 … its mark and the tab’s note are gone', [ls.getItem(`aidraft.openWindow:${id}`), session.getItem('aidraft.unopened')], [null, '']);
  const N = awin('UN3n', undefined, { track: true });
  await N.opener.restoreLast();
  eq('#656 … and the next start opens the one worked on last', N.store.locKey, 'drive:dU4');
  hub.crash('UN3n');
  await db.sync_queue.clear();
}
{
  // The browser lost the backup's last write (a power cut): the content stored after it is found, with its own place
  clearSlots();
  await clearBig();
  const A = awin('PC1');
  await A.backups.start();
  A.w.shown = bigProj('Výpadek', 'první');
  A.w.dirty = true;
  A.writer.schedule();
  await stored(A);
  const id = A.backups.id!;
  const before = raw(id);
  await wait(3);
  A.w.shown = bigProj('Výpadek', 'první a druhá');
  A.writer.schedule();
  await stored(A);
  hub.crash('PC1');
  ls.setItem(slotKey(id), before);
  // Old enough to be cleared: a row the backup leads to never is
  const now = Date.now;
  Date.now = () => now() + 3_600_000;
  const S = awin('PC2');
  await S.backups.start({ abandoned: false });
  await S.backups.cleanup();
  await wait(20);
  Date.now = now;
  hub.crash('PC2');
  const B = awin('PC3');
  const r = await B.opener.restoreLast();
  eq('#652 the backup’s last write lost: the newer content opened', [r.r, words(B.w.shown)], [true, ['první a druhá']]);
  hub.crash('PC3');
  // … but never another account's (the window went on with a colleague's project)
  clearSlots();
  await clearBig();
  const row = (t: number, x: string) => `wbak:${t.toString(36)}-sdil-${x}`;
  const mine = row(1000, 'aaaaaaaa');
  await putDoc({ key: row(2000, 'bbbbbbbb'), content: JSON.stringify(bigProj('Cizí', 'cizí')), info: { loc: { kind: 'memory' }, owner: 'uX', dirty: true, at: 9 } });
  ls.setItem(slotKey('sdil'), JSON.stringify({ big: mine, title: 'Můj', loc: { kind: 'memory' }, dirty: true, at: 5 }));
  const C = awin('PC4');
  await C.backups.start({ abandoned: false });
  eq('#652 … never another account’s content', [(await C.backups.readFull('sdil'))?.missing, (await C.backups.readFull('sdil'))?.project], ['gone', undefined]);
  hub.crash('PC4');
}
{
  // Only its place known and its file gone: never opened as an empty project, nothing written over anything
  clearSlots();
  await clearBig();
  onDrive('dP1', proj('Smazaný', 'text'));
  drive.get('dP1')!.gone = true;
  await db.docs.delete('cache:drive:uT:dP1');
  for (const pending of [false, true]) {
    ls.setItem(slotKey('misto'), JSON.stringify({ big: null, title: 'Smazaný', loc: { kind: 'drive', fileId: 'dP1', folderId: null }, name: 'Smazaný', uid: 'uT', at: 5, pending }));
    const B = awin(`PL${pending}`);
    const shown = B.w.shown;
    const r = await B.opener.restoreLast();
    eq(`#652 only the place, its file gone (${pending}): not opened, said why`, [r.r, B.w.shown === shown, B.store.locKey, /nejde najít/.test(r.note ?? ''), drive.get('dP1')!.uploads.length, (await queued('dP1')).length], [false, true, null, true, 0, 0]);
    hub.crash(`PL${pending}`);
  }
}
{
  // A backup whose content is gone never stands before the project worked on last
  clearSlots();
  await clearBig();
  onDrive('dG1', proj('Poslední', 'poslední'));
  const A = awin('GO1');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dG1', name: 'dG1.aidraft.json' });
  await stored(A);
  hub.crash('GO1');
  ls.setItem(slotKey('mrtva'), JSON.stringify({ big: 'wbak:1-mrtva-aaaaaaaa', title: 'M', loc: { kind: 'memory' }, dirty: true, at: 5 }));
  const B = awin('GO2');
  const r = await B.opener.restoreLast();
  eq('#652 a backup without its content doesn’t block the start', [r.r, B.store.locKey, raw('mrtva') !== ''], [true, 'drive:dG1', true]);
  hub.crash('GO2');
  await db.sync_queue.clear();
}
{
  // Not backed up, then saved after all: nothing missing is said. Missing for real: said once, also from the Projects page
  clearSlots();
  await clearBig();
  onDrive('dQ1', bigProj('Kvóta', 'text'));
  const add = db.docs.add.bind(db.docs);
  const full = () => ((db.docs as unknown as { add: unknown }).add = () => Promise.reject(new Error('quota')));
  const A = awin('QU1');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dQ1', name: 'dQ1.aidraft.json' });
  await stored(A);
  full();
  A.type('nezálohováno');
  await stored(A);
  const lost = slot(A)?.pending;
  (db.docs as unknown as { add: unknown }).add = add;
  await A.store.saveCurrent();
  A.writer.cancel(); // a save that took longer than the backup's delay: only its end is left to tell
  A.writer.storeChanged();
  await stored(A);
  eq('#652 not backed up, then saved: the backup says so', [lost, slot(A)?.pending, slot(A)?.big], [true, false, null]);
  await db.sync_queue.clear();
  const id = A.backups.id!;
  hub.crash('QU1');
  A.store.set({ kind: 'memory' }, 'konec');
  ls.setItem(slotKey(id), JSON.stringify({ ...(JSON.parse(raw(id)) as object), pending: true }));
  const B = awin('QU2');
  const own = B.store.openDrive;
  B.store.openDrive = () => Promise.reject(new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.'));
  const r1 = await B.opener.restoreLast();
  B.store.openDrive = own;
  eq('#652 missing changes are never said to be in the backup', [/v záloze/.test(r1.note ?? ''), /nepodařilo zálohovat/.test(r1.note ?? '')], [false, true]);
  const r2 = await B.opener.restoreBackup(id);
  eq('#652 opened from the Projects page: told that they are missing', [r2.msg, r2.opened?.lost], [null, true]);
  await stored(B);
  eq('#652 … then no more', slot(B)?.pending, false);
  hub.crash('QU2');
  await db.sync_queue.clear();
}
{
  // An older content of the same project stays when the new one can't be stored; unreadable content of a project with a file is kept
  clearSlots();
  await clearBig();
  onDrive('dK1', bigProj('Drží', 'text'));
  const A = awin('KE1');
  await A.backups.start();
  await A.opener.openDrive({ id: 'dK1', name: 'dK1.aidraft.json' });
  A.type('první změna');
  await stored(A);
  const id = A.backups.id!;
  const before = raw(id);
  const add = db.docs.add.bind(db.docs);
  (db.docs as unknown as { add: unknown }).add = () => Promise.reject(new Error('quota'));
  A.type('druhá změna');
  await stored(A);
  (db.docs as unknown as { add: unknown }).add = add;
  eq('#652 no room for the newer content: the older one stays', [raw(id) === before, (await bigRows()).length], [true, 1]);
  hub.crash('KE1');
  A.store.set({ kind: 'memory' }, 'konec');
  await db.sync_queue.clear();
  await putDoc({ key: 'cache:drive:uT:dK1', content: drive.get('dK1')!.content });
  const get = db.docs.get.bind(db.docs);
  (db.docs as unknown as { get: unknown }).get = (k: string) => (String(k).startsWith('wbak:') ? Promise.reject(new Error('blocked')) : get(k));
  const T = awin('KE0');
  T.store.openDrive = () => Promise.reject(new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.'));
  const t = await T.opener.restoreLast();
  eq('#652 unreadable now, the file neither: never said that the changes were not backed up', [t.r, /nepodařilo zálohovat/.test(t.note ?? ''), /teď nejde z úložiště/.test(t.note ?? ''), raw(id) === before], [false, false, true, true]);
  hub.crash('KE0');
  const B = awin('KE2');
  const r = await B.opener.restoreLast();
  (db.docs as unknown as { get: unknown }).get = get;
  await stored(B);
  eq('#652 unreadable changes of a project with a file: the file opened, the backup kept', [r.r, r.kept?.id, raw(id) === before, (await bigRows()).length], [true, id, true, 1]);
  hub.crash('KE2');
  await db.sync_queue.clear();
}
{
  // The windows of the last run: one whose content is gone and has no file gets no window
  clearSlots();
  await clearBig();
  onDrive('dW1', proj('Okno', 'okno'));
  const A = awin('LW1', undefined, { track: true });
  await A.backups.start();
  await A.opener.openDrive({ id: 'dW1', name: 'dW1.aidraft.json' });
  await stored(A);
  hub.crash('LW1');
  ls.setItem(slotKey('ziva'), JSON.stringify({ project: proj('Živá', 'živá'), loc: { kind: 'memory' }, dirty: true, at: 6 }));
  ls.setItem(slotKey('mrtva'), JSON.stringify({ big: 'wbak:1-mrtva-aaaaaaaa', title: 'M', loc: { kind: 'memory' }, dirty: true, at: 5 }));
  for (const id of ['ziva', 'mrtva']) ls.setItem(OPEN_PREFIX + id, '1');
  const B = awin('LW2', undefined, { track: true });
  const first = await B.backups.start();
  first?.adopt();
  const both = [first?.info.id, ...(await B.backups.lastRunOthers())];
  eq('#652 no window for a backup without its content', [both.length, both.includes('ziva'), both.includes('mrtva'), raw('mrtva') !== ''], [2, true, false, true]);
  hub.crash('LW2');
  await db.sync_queue.clear();
}
{
  // Kept aside without Web Locks: a Drive project's copy is its account's (D-097), a colleague's its owner's (D-204)
  const at = (o: Partial<BackupData>): BackupData => ({ project: proj('X', 'x'), loc: { kind: 'memory' }, ...o });
  eq('#652 whose a copy kept aside is', [asideUid(at({ loc: { kind: 'drive', fileId: 'f' }, uid: 'uA' })), asideUid(at({ owner: 'uB' })), asideUid(at({ uid: 'uA' }))], ['uA', 'uB', null]);
  // Rows left behind are cleared there too
  clearSlots();
  await clearBig();
  await putDoc({ key: 'wbak:1-stary-aaaaaaaa', content: '{}', info: {} });
  await new WindowBackups({ storage: ls, locks: null, big: bigBackups() }).start();
  await wait(20);
  eq('#652 without locks: a row no backup names is cleared', await bigRows(), []);
}
{
  // Without Web Locks: what could not be read is never replaced
  clearSlots();
  await clearBig();
  const row = 'wbak:zz-v1-aaaaaaaa';
  await putDoc({ key: row, content: JSON.stringify(bigProj('Bez zámků', 'práce')), info: {} });
  ls.setItem(LEGACY_KEY, JSON.stringify({ big: row, title: 'Bez zámků', loc: { kind: 'memory' }, dirty: true, at: 5 }));
  const kept: string[][] = [];
  const b = new WindowBackups({ storage: ls, locks: null, big: bigBackups(), keepAside: async (d) => (kept.push(words(d.project)), true) });
  const get = db.docs.get.bind(db.docs);
  (db.docs as unknown as { get: unknown }).get = () => Promise.reject(new Error('blocked'));
  const t = await b.start();
  const other: BackupData = { project: proj('Jiný', 'jiný'), loc: { kind: 'memory' }, dirty: true, at: 6 };
  const w1 = await b.write(other);
  (db.docs as unknown as { get: unknown }).get = get;
  eq('#652 without locks, unreadable: not replaced', [t?.data.missing, w1, (ls.getItem(LEGACY_KEY) ?? '').includes(row), (await bigRows()).length], ['unread', 'quota', true, 1]);
  const w2 = await b.write(other);
  eq('#652 … readable again: kept among the copies first', [w2, kept], ['ok', [['práce']]]);
}
{
  // Another backup taken over while the content is being stored: nothing of the previous project lands there
  clearSlots();
  await clearBig();
  ls.setItem(slotKey('cil'), JSON.stringify({ project: proj('Cíl', 'cíl'), loc: { kind: 'memory' }, dirty: true, at: 5 }));
  const A = awin('TK1');
  await A.backups.start({ abandoned: false });
  const add = db.docs.add.bind(db.docs);
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  (db.docs as unknown as { add: unknown }).add = async (r: Parameters<typeof add>[0]) => (await gate, add(r));
  const w = A.backups.write({ project: bigProj('Předchozí', 'předchozí'), loc: { kind: 'memory' }, dirty: true, at: 6 });
  await wait(20);
  let closed = false;
  void A.backups.closing().then(() => (closed = true));
  await wait(20);
  const waited = !closed;
  (await A.backups.take('cil'))!.adopt();
  go();
  const res = await w;
  (db.docs as unknown as { add: unknown }).add = add;
  await wait(20);
  eq('#652 taken over while storing: dropped, its row too; closing waited for it', [res, words((await A.backups.readFull('cil'))?.project ?? JSON.parse(raw('cil')).project), (await bigRows()).length, waited, closed], ['off', ['cíl'], 0, true, true]);
  hub.crash('TK1');
}
{
  // Rows no backup names: cleared when old, a fresh one and a named one stay
  clearSlots();
  await clearBig();
  const old = `wbak:${(Date.now() - 3_600_000).toString(36)}-stare-aaaaaaaa`;
  const fresh = `wbak:${Date.now().toString(36)}-nove-bbbbbbbb`;
  const named = `wbak:${(Date.now() - 3_600_000).toString(36)}-jineokno-cccccccc`;
  for (const key of [old, fresh, named]) await putDoc({ key, content: '{}' });
  ls.setItem(slotKey('jineokno'), JSON.stringify({ big: named, title: 'J', loc: { kind: 'memory' }, dirty: true, at: 5 }));
  const A = awin('SW1');
  await A.backups.start({ abandoned: false });
  await A.backups.cleanup();
  await wait(20);
  eq('#652 orphaned rows: only an old one nobody names is cleared', (await bigRows()).sort(), [fresh, named].sort());
  await clearBig();
}

eq('no network request was made', network, 0);
// ---- #668: a build without the cloud – the project worked on last is on Drive or a colleague's
{
  const { setCurrentAccount } = await import('../src/local/db');
  const { NO_CLOUD } = await import('../src/cloud/nocloud');
  /** The version without the cloud has no account; `next` = the window of the version with it. */
  const without = (id: string, o: { track?: boolean; noLocks?: boolean } = {}, session?: FakeStorage) => (setCurrentAccount(null), awin(id, session, { ...o, noCloud: true }));
  const withCloud = (id: string, o: { track?: boolean } = {}, session?: FakeStorage) => (setCurrentAccount('uT'), awin(id, session, o));
  const onDevice = (id: string) => JSON.stringify([raw(id)]);
  const slots = () => Object.keys(ls.snapshot()).filter((k) => k.startsWith('aidraft.autosave.v1')).length;
  for (const l of (await hub.client('all').query()).held ?? []) hub.crash((l as { clientId: string }).clientId);

  // Saved, on Drive: said, nothing opened or changed; the version with the cloud goes on with it
  for (const track of [false, true]) {
    clearSlots();
    onDrive('dN1', proj('Na Disku', 'z Disku'));
    ls.setItem(slotKey('starsi'), JSON.stringify({ project: proj('Starší', 'starší'), loc: { kind: 'memory' }, dirty: true, at: 5 }));
    const A = withCloud(`NC1${track}`, { track });
    await A.backups.start({ abandoned: false });
    await A.opener.openDrive({ id: 'dN1', name: 'dN1.aidraft.json' });
    await stored(A);
    const id = A.backups.id!;
    const was = onDevice(id);
    hub.crash(`NC1${track}`);
    const session = new FakeStorage();
    const N = without(`NC2${track}`, { track }, session);
    const shown = N.w.shown;
    const r = await N.opener.restoreLast();
    eq(`#668 last on Drive (${track}): not opened, known why, nothing else instead`, [r.r, r.note, N.backups.cloudLast, N.w.shown === shown, onDevice(id) === was], [false, null, true, true, true]);
    eq(`#668 … its title is not shown without its account (${track})`, (await N.backups.list()).map((b) => b.title), ['Starší']);
    hub.crash(`NC2${track}`);
    // (Whatever another window worked on meanwhile.)
    ls.setItem(slotKey('jine'), JSON.stringify({ project: proj('Jiné okno', 'jiné'), loc: { kind: 'memory' }, dirty: true, at: Date.now() + 1000 }));
    const R = without(`NC3${track}`, { track }, session.copy());
    eq(`#668 … after a reload too (${track})`, [(await R.opener.restoreLast()).r, R.backups.cloudLast], [false, true]);
    await R.backups.closing();
    ls.removeItem(slotKey('jine'));
    hub.crash(`NC3${track}`);
    const B = withCloud(`NC4${track}`, { track });
    // (The web takes older unsaved work first, as before.)
    if (!track) ls.removeItem(slotKey('starsi'));
    const back = await B.opener.restoreLast();
    eq(`#668 … the version with the cloud goes on with it (${track})`, [back.r, B.store.locKey], [true, 'drive:dN1']);
    hub.crash(`NC4${track}`);
  }

  // Another project worked on in the meantime: the Drive one waits as another window of the last run
  clearSlots();
  const A = withCloud('ND1', { track: true });
  await A.backups.start();
  await A.opener.openDrive({ id: 'dN1', name: 'dN1.aidraft.json' });
  await stored(A);
  const id = A.backups.id!;
  hub.crash('ND1');
  const N = without('ND2', { track: true });
  await N.opener.restoreLast();
  N.w.shown = proj('Místní', 'místní');
  N.w.dirty = true;
  N.store.set({ kind: 'memory' }, 'Místní');
  await N.writer.write();
  N.backups.inFront(Date.now());
  eq('#668 another project worked on: „Pokračovat“ is that one', [N.backups.cloudLast, raw(id) !== ''], [false, true]);
  hub.crash('ND2');
  const N2 = without('ND3', { track: true });
  const r2 = await N2.opener.restoreLast();
  eq('#668 … also at the next start, no window for the Drive one', [r2.r, texts(N2.w.shown), await N2.backups.lastRunOthers()], [true, ['místní'], []]);
  hub.crash('ND3');
  const B = withCloud('ND4', { track: true });
  const r3 = await B.opener.restoreLast();
  eq('#668 … with the cloud again: both windows', [r3.r, texts(B.w.shown), await B.backups.lastRunOthers()], [true, ['místní'], [id]]);
  hub.crash('ND4');

  // Its explanation closed, work goes on in another window: the mark waits on
  const C = without('ND5', { track: true });
  ls.setItem(OPEN_PREFIX + id, 'p');
  ls.removeItem(slotKey(N2.backups.id!));
  const rc = await C.opener.restoreLast();
  await C.backups.closing();
  eq('#668 the window with the explanation closed: the Drive project still waits', [rc.r, C.backups.cloudLast, ls.getItem(OPEN_PREFIX + id)], [false, true, 'p']);
  hub.crash('ND5');
  setCurrentAccount('uT');

  // Unsaved changes of a Drive project: in the list; opened as a copy, its backup stays for the version with the cloud
  clearSlots();
  onDrive('dN2', proj('Změněný', 'na Disku'));
  const cid = await crashedWith('NE1', 'dN2', 'neuloženo');
  const was = raw(cid);
  const E = without('NE2');
  const re = await E.opener.restoreLast();
  eq('#668 unsaved changes of a Drive project: said, offered in the list', [re.r, E.backups.cloudLast, (await E.backups.list()).map((b) => [b.id, !!b.unsaved, !!b.unopened])], [false, true, [[cid, true, false]]]);
  const o = await E.opener.restoreBackup(cid);
  await stored(E);
  eq('#668 … opened as an unsaved copy, the backup stays as it was', [o.msg, o.opened?.detached, E.store.loc.kind, E.backups.id !== cid, raw(cid) === was], [null, 'account', 'memory', true, true]);
  const told = detachedMessage('account', 'Změněný', true, true);
  eq('#668 … its message has the sentence, no sign-in', [told.includes(NO_CLOUD), /přihlaste/i.test(told)], [true, false]);
  hub.crash('NE2');

  // The tab reloaded into the build without the cloud: its own project, whatever else is newer
  clearSlots();
  const tab = new FakeStorage();
  const T = withCloud('NT1', {}, tab);
  await T.backups.start({ abandoned: false });
  await T.opener.openDrive({ id: 'dN1', name: 'dN1.aidraft.json' });
  await stored(T);
  const tid = T.backups.id!;
  const own = raw(tid);
  hub.crash('NT1');
  ls.setItem(slotKey('novejsi'), JSON.stringify({ project: proj('Novější', 'novější'), loc: { kind: 'memory' }, dirty: true, at: Date.now() + 1000 }));
  const T2 = without('NT2', {}, tab.copy());
  const rt = await T2.opener.restoreLast();
  eq('#668 the tab’s own Drive project after a reload: said, left as it was', [rt.r, T2.backups.cloudLast, T2.backups.id !== tid, raw(tid) === own], [false, true, true, true]);
  eq('#668 … asked for anyway: the same sentence', (await T2.opener.restoreBackup(tid)).msg, NO_CLOUD);
  hub.crash('NT2');
  const old = new FakeStorage();
  old.setItem(WINDOW_HINT, LEGACY_ID);
  ls.removeItem(slotKey('novejsi'));
  ls.removeItem(slotKey(tid));
  ls.setItem(LEGACY_KEY, own.replace(/"at":\d+/, `"at":${Date.now()}`));
  const T3 = without('NT3', {}, old);
  eq('#668 … also in the old single key', [(await T3.opener.restoreLast()).r, T3.backups.cloudLast, ls.getItem(LEGACY_KEY) !== null], [false, true, true]);
  hub.crash('NT3');

  // A colleague's project
  clearSlots();
  ls.setItem(slotKey('kolega'), JSON.stringify({ project: proj('Kolegův', 'kolega'), loc: { kind: 'memory' }, owner: 'uT', guestPid: 'pH', at: 50 }));
  const kept = raw('kolega');
  const G = without('NG1');
  const rg = await G.opener.restoreLast();
  eq('#668 a colleague’s project last: said, stays, never listed', [rg.r, G.backups.cloudLast, raw('kolega') === kept, await G.backups.list()], [false, true, true, []]);
  hub.crash('NG1');

  // An older one never stands before a newer project of this device
  ls.setItem(slotKey('novy'), JSON.stringify({ project: proj('Novější', 'novější'), loc: { kind: 'memory' }, dirty: true, at: 60 }));
  const O = without('NO1');
  const ro = await O.opener.restoreLast();
  eq('#668 a newer project of this device: opened as ever', [ro.r, texts(O.w.shown), O.backups.cloudLast, raw('kolega') === kept], [true, ['novější'], false, true]);
  hub.crash('NO1');

  // Without Web Locks: the single key
  clearSlots();
  const saved = { loc: { kind: 'drive', fileId: 'dN1', folderId: null }, name: 'Na Disku', uid: 'uT', at: 5, project: proj('Na Disku', 'x') };
  ls.setItem(LEGACY_KEY, JSON.stringify({ ...saved, pending: false }));
  const L = without('NL1', { noLocks: true });
  eq('#668 without locks, saved on Drive: said', [(await L.opener.restoreLast()).r, L.backups.cloudLast, JSON.parse(ls.getItem(LEGACY_KEY)!).uid], [false, true, 'uT']);
  ls.setItem(LEGACY_KEY, JSON.stringify({ ...saved, pending: true }));
  const L2 = without('NL2', { noLocks: true });
  const rl = await L2.opener.restoreLast();
  eq('#668 without locks, unsaved changes: opened unsaved (there is no list)', [rl.r, L2.store.loc.kind, rl.note?.includes(NO_CLOUD), slots()], [true, 'memory', true, 1]);
  clearSlots();
  setCurrentAccount('uT');
}

// ==================================================================== #683 – the second window after a crash
{
  /** „Pokračovat v psaní“ on the Projects page (continueCurrent in main.ts). */
  const goOn = (x: Win) => {
    if (!x.opener.continueStart?.()) x.attempts.supersede();
  };
  const soon = <T>(p: Promise<T>, ms = 1500) => Promise.race([p.then(() => true), wait(ms).then(() => false)]);
  /** Opening waits only this long for another window's delivery before it looks on the device. */
  const impatient = (x: Win) => {
    (x.store as unknown as { startIoWaitMs: number }).startIoWaitMs = 30;
    return x;
  };
  // The message about a conflict copy (a browser has it)
  (globalThis as unknown as { alert: (m: string) => void }).alert = () => undefined;
  let n = 0;
  /** Two windows, an unsaved project and one on Drive with a change not sent yet, then a crash. `sent`: nothing waits. */
  const crashed = async (front: 'memory' | 'drive', sent = false) => {
    for (const l of (await hub.client('all').query()).held ?? []) hub.crash((l as { clientId: string }).clientId);
    clearSlots();
    await db.sync_queue.clear();
    const k = `X${++n}`;
    const file = `dX${n}`;
    onDrive(file, proj('Na Disku', 'původní'));
    const M = awin(`${k}m`, undefined, { track: true });
    const D = awin(`${k}d`, undefined, { track: true });
    await M.backups.start();
    await D.backups.start({ abandoned: false });
    M.w.shown = proj('Neuložený', 'rozepsáno');
    M.w.dirty = true;
    M.writer.schedule();
    await stored(M);
    await D.opener.openDrive({ id: file, name: 'Na Disku.aidraft.json' });
    D.type('připsáno');
    await savedNow(D);
    if (sent) {
      await D.store.deliverQueued(await queued(file));
      await db.sync_queue.clear();
    }
    M.backups.inFront(front === 'memory' ? 2000 : 1000);
    D.backups.inFront(front === 'memory' ? 1000 : 2000);
    const ids = { memory: M.backups.id!, drive: D.backups.id! };
    hub.crash(`${k}m`);
    hub.crash(`${k}d`);
    return { k, file, ids };
  };
  /** The next start: the first window restored, the second one not started yet. */
  const started = async (c: { k: string }) => {
    const F = impatient(awin(`${c.k}f`, undefined, { track: true }));
    const r = await F.opener.restoreLast();
    const [other] = await F.backups.lastRunOthers();
    const S = impatient(awin(`${c.k}s`, undefined, { track: true }));
    S.w.realMerge = true;
    return { F, S, r, start: { abandoned: false, only: other } };
  };
  /** The crash came during an upload: what was being uploaded is noted on the device. */
  const cutUpload = async (file: string) => void (await putDoc({ key: `sent:drive:uT:${file}`, content: (await queued(file)).pop()!.payload as string }));
  /** The first window sends the project's change; `end` lets the upload (or the reading before it) finish. */
  const sending = async (F: Win, file: string, at0: 'upload' | 'read' = 'upload') => {
    let end!: () => void;
    let began!: () => void;
    const at = new Promise<void>((r) => (began = r));
    const gate = { began, open: new Promise<void>((r) => (end = r)) };
    if (at0 === 'read') readGate = gate;
    else uploadGate = gate;
    const done = F.store.deliverQueued(await queued(file)).then(
      () => null,
      (e: unknown) => String(e),
    );
    await at;
    uploadGate = readGate = null;
    return { end, done };
  };
  /** Another window has the project's short lock (nothing of it waits on the device, so it is waited for). */
  const busy = async (k: string, file: string) => {
    let end!: () => void;
    const held = new Promise<void>((r) => (end = r));
    void hub.client(`${k}x`).request(lockName.io(`drive:${file}`), {}, () => held);
    await wait(0);
    return end;
  };

  {
    // The first window is sending the change: the second one shows the project from the device at once
    const c = await crashed('memory');
    await cutUpload(c.file);
    // Another device wrote meanwhile: the delivery merges it
    const other = JSON.parse(drive.get(c.file)!.content) as Project;
    drive.get(c.file)!.content = JSON.stringify({ ...other, blocks: [{ id: 'jine', type: 'action', text: 'z jiného zařízení' }, ...other.blocks] });
    drive.get(c.file)!.version++;
    const { F, S, r, start } = await started(c);
    eq('#683 the first window has the unsaved project', [r.r, texts(F.w.shown), start.only], [true, ['rozepsáno'], c.ids.drive]);
    const up = await sending(F, c.file, 'read');
    const p = S.opener.restoreLast(undefined, start);
    const early = await soon(p);
    eq('#683 the change being sent: the second window shows its project before it ends, editable', [early, S.store.locKey, texts(S.w.shown), S.store.lockState, drive.get(c.file)!.uploads.length], [true, `drive:${c.file}`, ['původní', 'připsáno'], 'own', 0]);
    S.type('psáno během odesílání');
    up.end();
    const sent = await up.done;
    await p;
    for (let i = 0; i < 100 && !texts(S.w.shown).includes('z jiného zařízení'); i++) await wait(10);
    eq('#683 … once sent, it gets what was merged and keeps what was typed', [sent, texts(S.w.shown)], [null, ['z jiného zařízení', 'původní', 'připsáno', 'psáno během odesílání']]);
    await S.store.saveCurrent();
    await S.store.deliverQueued(await queued(c.file));
    eq('#683 … and nothing is lost on Drive', texts(JSON.parse(drive.get(c.file)!.content)), ['z jiného zařízení', 'původní', 'připsáno', 'psáno během odesílání']);
  }
  {
    // Saved in the second window while the first one is still sending: the newer text is never replaced
    const c = await crashed('memory');
    const { F, S, start } = await started(c);
    const up = await sending(F, c.file);
    const p = S.opener.restoreLast(undefined, start);
    await soon(p);
    S.type('uloženo během odesílání');
    await S.store.saveCurrent();
    up.end();
    await up.done;
    await p;
    await wait(20);
    const left = (await queued(c.file)).map((i) => texts(JSON.parse(i.payload as string)));
    await S.store.deliverQueued(await queued(c.file));
    eq('#683 saved during the sending: waits in the outbox, then reaches Drive', [left, texts(JSON.parse(drive.get(c.file)!.content)), texts(S.w.shown)], [[['původní', 'připsáno', 'uloženo během odesílání']], ['původní', 'připsáno', 'uloženo během odesílání'], ['původní', 'připsáno', 'uloženo během odesílání']]);
  }
  {
    // Nothing typed there (no save that would find it): what was merged is shown all the same
    const c = await crashed('memory');
    await cutUpload(c.file);
    const other = JSON.parse(drive.get(c.file)!.content) as Project;
    drive.get(c.file)!.content = JSON.stringify({ ...other, blocks: [{ id: 'jine', type: 'action', text: 'z jiného zařízení' }, ...other.blocks] });
    drive.get(c.file)!.version++;
    const { F, S, start } = await started(c);
    const up = await sending(F, c.file, 'read');
    await S.opener.restoreLast(undefined, start);
    const before = texts(S.w.shown);
    // Editing being handed over just then, but it stays here
    const st = S.store as unknown as { handing: boolean };
    st.handing = true;
    setTimeout(() => (st.handing = false), 100);
    up.end();
    await up.done;
    for (let i = 0; i < 100 && texts(S.w.shown).length < 3; i++) await wait(10);
    eq('#683 nothing typed meanwhile: what the sending merged is shown', [before, texts(S.w.shown)], [['původní', 'připsáno'], ['z jiného zařízení', 'původní', 'připsáno']]);
  }
  {
    // The storage refuses the base after the upload (#693): the merge stays the device's newest version – the second
    // window never takes its own text for deleted because the other device's version is all that is left
    const c = await crashed('memory');
    await cutUpload(c.file);
    const f = drive.get(c.file)!;
    const other = JSON.parse(f.content) as Project;
    f.content = JSON.stringify({ ...other, rev: { ...other.rev, version: 99 }, blocks: [{ id: 'jine', type: 'action', text: 'z jiného zařízení' }, ...other.blocks] });
    f.version++;
    const { F, S, start } = await started(c);
    let full = true;
    const refuse = (_m: unknown, k: unknown) => {
      if (full && f.uploads.length && String(k) === `base:drive:uT:${c.file}`) throw new Error('QuotaExceededError');
    };
    db.docs.hook('updating', refuse as never);
    const up = await sending(F, c.file, 'read');
    await S.opener.restoreLast(undefined, start);
    up.end();
    const sent = await up.done;
    for (let i = 0; i < 100 && texts(S.w.shown).length < 3; i++) await wait(10);
    const all = ['z jiného zařízení', 'původní', 'připsáno'];
    eq('#693 the base refused after the upload: said, still in the outbox, both texts in the second window', [/plné/.test(sent ?? ''), texts(JSON.parse((await queued(c.file)).pop()?.payload as string)), texts(S.w.shown)], [true, all, all]);
    full = false;
    db.docs.hook('updating').unsubscribe(refuse as never);
    S.type('potom');
    await S.store.saveCurrent();
    await S.store.deliverQueued(await queued(c.file));
    eq('#693 … then sent: nothing lost, nothing twice', [texts(JSON.parse(f.content)), (await queued(c.file)).length], [[...all, 'potom'], 0]);
  }
  for (const who of ['the same window', 'the same window, opening it as the delivery begins', 'another window']) {
    // The delivery adds something (no base: Drive's version kept as a copy, its record joins the upload) and the
    // project was shown meanwhile – that window learns of it, the record isn't lost (#693)
    const c = await crashed('memory');
    await cutUpload(c.file);
    await db.docs.delete(`base:drive:uT:${c.file}`);
    const other = JSON.parse(drive.get(c.file)!.content) as Project;
    drive.get(c.file)!.content = JSON.stringify({ ...other, blocks: [{ id: 'jine', type: 'action', text: 'z jiného zařízení' }, ...other.blocks] });
    drive.get(c.file)!.version++;
    const { F, S, start } = await started(c);
    let p: ReturnType<typeof S.opener.restoreLast> | null = null;
    let between = !who.includes('begins'); // the lock taken in the middle
    if (who.includes('begins')) {
      const L = (S.store as unknown as { locks: InstanceType<typeof ProjectLocks> }).locks;
      const real = L.heldElsewhere.bind(L);
      L.heldElsewhere = async (k) => {
        L.heldElsewhere = real;
        const r = await real(k);
        p = S.opener.restoreLast(undefined, start);
        for (let i = 0; i < 100 && !L.holds(k); i++) await wait(5);
        between = L.holds(k);
        return r;
      };
    }
    const up = await sending(who === 'another window' ? F : S, c.file, 'read');
    p ??= S.opener.restoreLast(undefined, start);
    const early = await soon(p);
    up.end();
    const done = await up.done;
    S.type('psáno');
    await S.store.saveCurrent();
    const n0 = drive.get(c.file)!.uploads.length;
    // Busy for a moment (the window looks what the first delivery left): tried again, as the outbox does
    let last: unknown = null;
    for (let i = 0; i < 50; i++) {
      last = await S.store.deliverQueued(await queued(c.file)).then(() => null, (e: unknown) => e);
      if (!(last instanceof NotReady && last.why === 'soon')) break;
      await wait(20);
    }
    const fin = JSON.parse(drive.get(c.file)!.content) as Project;
    eq(`#683 (${who} sends) a copy’s record added by the sending reaches the window that shows the project`, [between, last && String(last), early, done, n0, texts(fin), (fin.mergeConflicts ?? []).length], [true, null, true, null, 1, ['původní', 'připsáno', 'psáno'], 1]);
  }
  {
    // Not being uploaded yet (what will be sent isn't sure): waited for, shown as soon as the upload begins
    const c = await crashed('memory');
    const other = JSON.parse(drive.get(c.file)!.content) as Project;
    drive.get(c.file)!.content = JSON.stringify({ ...other, blocks: [{ id: 'jine', type: 'action', text: 'z jiného zařízení' }, ...other.blocks] });
    drive.get(c.file)!.version++;
    const { F, S, start } = await started(c);
    const up = await sending(F, c.file, 'read');
    const p = S.opener.restoreLast(undefined, start);
    const early = await soon(p, 200);
    const waits = S.w.phases.slice(-1);
    goOn(S);
    let end!: () => void;
    let began!: () => void;
    const at = new Promise<void>((r) => (began = r));
    uploadGate = { began, open: new Promise<void>((r) => (end = r)) };
    up.end();
    await at;
    uploadGate = null;
    const then = await soon(p);
    eq('#683 what is sent not sure yet: waited for, then shown once the upload begins – with what was merged', [early, waits, then, texts(S.w.shown), drive.get(c.file)!.uploads.length, (await p).go], [false, [`sending:${c.file}`], true, ['z jiného zařízení', 'původní', 'připsáno'], 0, true]);
    // A third window with no project left for it: nothing is waited for there
    const T = awin(`${c.k}t`, undefined, { track: true });
    const rt = await T.opener.restoreLast(undefined, { abandoned: false });
    S.type('po odeslání');
    await S.store.saveCurrent();
    end();
    eq('#683 … a third window has nothing to open; the sending ends well', [rt.r, T.opener.starting, await up.done], [false, null, null]);
    await wait(20);
    await S.store.deliverQueued(await queued(c.file));
    eq('#683 … nothing lost', [texts(JSON.parse(drive.get(c.file)!.content)), (await queued(c.file)).length], [['z jiného zařízení', 'původní', 'připsáno', 'po odeslání'], 0]);
  }
  {
    // The sending fails: the change stays queued, the second window sends it
    const c = await crashed('memory');
    const { F, S, start } = await started(c);
    const up = await sending(F, c.file);
    const p = S.opener.restoreLast(undefined, start);
    const early = await soon(p);
    hub.crash(`${c.k}f`);
    await p;
    await wait(20);
    await S.store.deliverQueued(await queued(c.file));
    eq('#683 the first window ends while sending: nothing lost', [early, texts(S.w.shown), texts(JSON.parse(drive.get(c.file)!.content)), (await queued(c.file)).length], [true, ['původní', 'připsáno'], ['původní', 'připsáno'], 0]);
    up.end();
  }
  for (const at of ['start', 'middle', 'end'] as const) {
    // Nothing of it waits on the device: it is waited for. „Pokračovat v psaní“ meanwhile never cancels it
    const c = await crashed('memory', true);
    const { S, start } = await started(c);
    const end = await busy(c.k, c.file);
    let account!: () => void;
    const known = new Promise<void>((r) => (account = r));
    const p = S.opener.restoreLast(() => known, start);
    await wait(10);
    if (at === 'start') goOn(S);
    account();
    for (let i = 0; i < 100 && !S.w.phases.some((x) => x.startsWith('sending')); i++) await wait(10);
    eq(`#683 (${at}) the Projects page is told which project it is and that it waits`, S.w.phases.slice(-1), [`sending:${c.file}${at === 'start' ? ':go' : ''}`]);
    if (at === 'middle') goOn(S);
    if (at === 'end') S.w.onLoad = () => void Promise.resolve().then(() => goOn(S));
    end();
    const r = await p;
    S.w.onLoad = null;
    eq(`#683 (${at}) … once its turn comes, it is being opened`, /sending opening( opening)* -$/.test(S.w.phases.map((x) => x.split(':')[0]).join(' ')), true);
    eq(`#683 „Pokračovat v psaní“ at the ${at} of the waiting: the project opens, never the sample`, [r.r, r.go, S.store.locKey, texts(S.w.shown), S.backups.id, S.w.phases.slice(-1)], [true, true, `drive:${c.file}`, ['původní', 'připsáno'], c.ids.drive, ['-']]);
  }
  {
    // Another project opened instead: the waiting one is on the Projects page at once, also when all of it is saved
    const c = await crashed('memory', true);
    onDrive('dXjiny', proj('Jiný', 'jiný'));
    const { S, start } = await started(c);
    const end = await busy(c.k, c.file);
    (S.store as unknown as { startIoWaitMs: number }).startIoWaitMs = 5000; // only leaving can end the waiting
    const p = S.opener.restoreLast(undefined, start);
    for (let i = 0; i < 100 && !hub.waiters(lockName.io(`drive:${c.file}`)); i++) await wait(10);
    await S.opener.openDrive({ id: 'dXjiny', name: 'Jiný.aidraft.json' });
    eq('#683 another project opened while it waits: offered at once, no longer „Pokračovat“', [texts(S.w.shown), (await S.backups.list()).map((b) => [b.id, b.unopened, b.left]), S.opener.starting ?? null], [['jiný'], [[c.ids.drive, true, true]], null]);
    eq('#683 … its lock isn’t kept by the opening left', [hub.holder(lockName.edit(`drive:${c.file}`)) ?? null, hub.waiters(lockName.io(`drive:${c.file}`))], [null, 0]);
    end();
    eq('#683 … and it stays so', [(await p).r, texts(S.w.shown), (await S.backups.list()).map((b) => b.id)], ['stale', ['jiný'], [c.ids.drive]]);
    const back = await S.opener.restoreBackup(c.ids.drive);
    eq('#683 … opened from there', [back.msg, texts(S.w.shown), (await S.backups.list()).filter((b) => b.unopened).length], [null, ['původní', 'připsáno'], 0]);
  }
  {
    // Left while it is being downloaded (its lock still held): offered at once too
    const c = await crashed('memory', true);
    onDrive('dXdalsi', proj('Další', 'další'));
    const { S, start } = await started(c);
    let end!: () => void;
    openGate = new Promise<void>((r) => (end = r));
    const n0 = driveOpens;
    const p = S.opener.restoreLast(undefined, start);
    for (let i = 0; i < 100 && driveOpens === n0; i++) await wait(10);
    S.opener.loadShared(proj('Další', 'další'), 'Další');
    const at = (await S.backups.list()).map((b) => [b.id, b.here, b.left]);
    openGate = null;
    end();
    eq('#683 left while it is being downloaded: offered at once', [at, (await p).r, texts(S.w.shown)], [[[c.ids.drive, false, true]], 'stale', ['další']]);
  }
  {
    // It could not be opened: as #656 – and „Pokračovat v psaní“ pressed meanwhile opens nothing else
    const c = await crashed('memory', true);
    const { S, start } = await started(c);
    let fail!: () => void;
    S.store.openDrive = () => new Promise((_r, no) => (fail = () => no(new Error('teď ne'))));
    const p = S.opener.restoreLast(undefined, start);
    for (let i = 0; i < 100 && !fail; i++) await wait(10);
    goOn(S);
    fail();
    const r = await p;
    eq('#683 not opened after all: offered again (#656), not as one left', [r.r, S.store.locKey, (await S.backups.list()).filter((b) => b.unopened).map((b) => [b.id, b.left ?? false])], [false, null, [[c.ids.drive, false]]]);
  }
  {
    // The other order, and a third window: each its own project
    const c = await crashed('drive');
    const { F, S, r, start } = await started(c);
    const p = S.opener.restoreLast(undefined, start);
    goOn(S);
    const rs = await p;
    eq('#683 the other order of the windows: each its own project', [r.r, texts(F.w.shown), F.store.lockState, rs.r, texts(S.w.shown), S.w.dirty], [true, ['původní', 'připsáno'], 'own', true, ['rozepsáno'], true]);
  }
  {
    // A window with no project of its own: nothing is being opened, the sample may be offered
    for (const l of (await hub.client('all').query()).held ?? []) hub.crash((l as { clientId: string }).clientId);
    clearSlots();
    await db.sync_queue.clear();
    const E = awin('XE', undefined, { track: true });
    const p = E.opener.restoreLast();
    const during = E.opener.starting?.phase;
    const r = await p;
    eq('#683 no project: looked for, then nothing is being opened', [during, r.r, E.opener.starting, E.opener.continueStart?.()], ['finding', false, null, false]);
    hub.crash('XE');
  }
}

// ==================================================================== #761 – which openings show another project, and which the same one again
{
  const A = win('S761');
  await A.backups.start();
  for (const n of ['1', '2', '3']) onDrive(`d761${n}`, proj(`P${n}`, `obsah ${n}`));
  /** [asked before leaving as the same one?, loaded as the same one?] */
  const done = async (f: () => Promise<unknown> | void) => {
    A.w.asked.length = A.w.loads.length = 0;
    await f();
    return [[...A.w.asked], [...A.w.loads]];
  };
  const drive1 = { id: 'd7611', name: 'P1.aidraft.json' };
  eq('#761 Drive: another project', await done(() => A.opener.openDrive(drive1)), [[false], [false]]);
  eq('#761 … the same file again', await done(() => A.opener.openDrive(drive1)), [[true], [true]]);
  A.store.set({ kind: 'memory' }, 'P1');
  eq('#761 … again after a merge that failed (shown, not bound any more)', await done(() => A.opener.openDrive(drive1, true)), [[true], [true]]);
  A.store.set({ kind: 'memory' }, 'P1');
  eq('#761 … by its card then: not known to be the same, asked', await done(() => A.opener.openDrive(drive1)), [[false], [false]]);
  eq('#761 a new project', await done(() => A.opener.newProject(proj('Nový', 'nový'), 'Nový', 'local')), [[false], [false]]);
  eq('#761 a file chosen in the browser', await done(() => A.opener.openChosen(async () => ({ path: null, name: 'Jiny.aidraft.json', content: JSON.stringify(proj('Jiný', 'jiný')) }))), [[false], [false]]);
  eq('#761 a screenplay', await done(() => A.opener.openChosen(async () => ({ path: null, name: 'jiny.fountain', content: 'INT. B - DEN\n\nJiný.\n' }))), [[false], [false]]);
  eq('#761 an import', await done(() => A.opener.openImport(async () => ({ name: 'a.md', bytes: new Uint8Array() }), async () => ({ project: proj('Imp', 'imp'), name: 'Imp', note: null }))), [[false], [false]]);
  eq('#761 a colleague’s project (asked by who opens it)', [await done(() => A.opener.loadShared(proj('S', 's'), 'S')), await done(() => A.opener.loadShared(proj('S', 's2'), 'S', true))], [[[], [false]], [[], [true]]]);
  // A backup from the Projects page; its changes that go on in the file just opened are the same project
  const id = await crashedWith('S761c', 'd7612', 'neuloženo');
  const r = await done(() => A.opener.restoreBackup(id));
  eq('#761 a backup: another project', r, [[false], [false]]);
  // Refused: nothing is loaded
  A.w.switchOk = false;
  eq('#761 refused: nothing loaded', [await done(() => A.opener.openDrive({ id: 'd7613', name: 'P3.aidraft.json' })), await done(() => A.opener.newProject(proj('Nový', 'nový'), 'Nový', 'local')), texts(A.w.shown)[0]], [[[false], []], [[false], []], 'obsah 2']);
  A.w.switchOk = true;
  // Editing taken over from another window: a newer version of the same project, nothing asked
  await A.opener.openDrive(drive1);
  const B = win('S761b');
  await B.opener.openDrive(drive1);
  await B.store.takeOver();
  B.w.asked.length = B.w.loads.length = 0;
  await B.opener.reloadTakenOver('d7611', 'P1');
  eq('#761 editing taken over: the same project, nothing asked', [B.w.asked, B.w.loads.length > 0 && B.w.loads.every((x) => x)], [[], true]);
  await db.sync_queue.clear();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
