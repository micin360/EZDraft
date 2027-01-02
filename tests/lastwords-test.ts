// #720 (D-256): what is typed in the last moment before the tab is hidden or closed, and without a pause. The real
// listeners (src/lastwords.ts), BackupWriter, WindowBackups, ProjectStore, ProjectOpener and CollabSession over a DOM, one
// fake IndexedDB, a fake localStorage and a fake Drive. A closed tab runs nothing after its events: what counts is what
// the storage holds in the very step of the event, and what the next window opens from it.
import './dom-setup';
import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import * as Y from 'yjs';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { cpuMs } from './cputime';
import type { Transport } from '../src/cloud/transport';
import type { BackupData, BigStore } from '../src/local/backup';
import type { DriveIO } from '../src/store';
import type { OpenedNote } from '../src/opening';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
globalThis.fetch = (() => Promise.reject(new Error('síť je v testu zakázaná'))) as typeof fetch;
const { connectivity } = await import('../src/local/connectivity');
const { db, driveBaseKey, putDoc, setCurrentAccount } = await import('../src/local/db');
setCurrentAccount('uT');
const { SyncQueue } = await import('../src/local/syncqueue');
const { ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore } = await import('../src/store');
const { BACKUP_LIMIT_MAX_MS, BACKUP_LIMIT_MS, BackupWriter, goesOn, OpenAttempts, ProjectOpener, sharedTell, UNJOINED, unjoinedNote } = await import('../src/opening');
const { bigBackups } = await import('../src/local/bigbackup');
const { describe, LEGACY_ID, LEGACY_KEY, slotKey, supersededGuest, WINDOW_HINT, WindowBackups } = await import('../src/local/backup');
const { lockName } = await import('../src/local/projectlock');
const { CollabSession } = await import('../src/cloud/session');
const { installLastWords } = await import('../src/lastwords');
const { unsavedQuestion, watchForms, WindowClosing } = await import('../src/closing');
const { DriveGone } = await import('../src/cloud/drive');
const { listDeviceCopies } = await import('../src/local/devicecopies');
const { heldNow, heldOf, readHeld, toHeld } = await import('../src/cloud/heldstate');
connectivity.report(false); // nothing is delivered on its own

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

const drive = new Map<string, string>();
/** What Drive was asked for. */
let asked: string[] = [];
/** Drive answers only once this is done. */
let slowDrive: Promise<void> | null = null;
/** In the Drive trash (#731): opening is refused, saves go on. */
const trash = new Set<string>();
/** Runs while a new file is being made on Drive. */
let creating: (() => Promise<void>) | null = null;
const io: DriveIO = {
  version: async (id) => (asked.push(`version ${id}`), String(drive.get(id)!.length)),
  read: async (id) => (asked.push(`read ${id}`), drive.get(id)!),
  upload: async () => ({ version: '1' }),
  copy: async () => undefined,
  create: async (name, content) => (await creating?.(), drive.set(`new-${name}`, content), { file: { id: `new-${name}`, version: '1' }, folderId: 'dir', name }),
  open: async (id) => (asked.push(`open ${id}`), await slowDrive, trash.has(id)) ? Promise.reject(new DriveGone()) : ({ file: { name: `${id}.aidraft.json`, modifiedTime: new Date().toISOString(), version: String(drive.get(id)!.length) }, content: drive.get(id)!, folderId: null }),
};
const proj = (title: string, ...lines: string[]): Project => {
  const p = newProject();
  p.meta.title = title;
  p.blocks = lines.map((text, i) => ({ id: `b${i + 1}`, type: 'action', text }) as Block);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const texts = (p: unknown) => ((p as Project | undefined)?.blocks ?? []).map((b) => (b.text.length > 200 ? 'velký' : b.text));

const hub = new FakeLockHub();
const bus = new FakeBusHub();
const ls = new FakeStorage();
// What a test takes out of localStorage is gone for good: its journal in the database too (#826).
{
  const remove = ls.removeItem.bind(ls);
  ls.removeItem = (k) => (remove(k), k.startsWith(`${LEGACY_KEY}:`) ? bigBackups().unlog!(k.slice(LEGACY_KEY.length + 1)) : undefined);
}
let nId = 0;

/** A window as main.ts builds it (that file starts the whole UI and can't be loaded here). */
function open(id: string, o: { session?: FakeStorage; guest?: () => boolean; noLocks?: boolean; big?: BigStore; account?: string; sent?: boolean; sudden?: boolean } = {}) {
  const win = new EventTarget() as unknown as Window;
  const doc = document.implementation.createHTMLDocument('');
  let hidden = 'visible';
  Object.defineProperty(doc, 'visibilityState', { get: () => hidden });
  const script = doc.body.appendChild(doc.createElement('div'));
  const w = { shown: newProject(), dirty: false, at: 1000, dialog: null as null | (() => void), title: null as null | (() => void), settled: 0, taken: 0, wrote: 0, fail: '', joins: null as string | null, back: 0, notes: [] as OpenedNote[], same: [] as boolean[] };
  const store = new ProjectStore(
    { project: () => w.shown, changed: () => writer.storeChanged(), setRev: (r) => void (w.shown.rev = r), applyMerged: (_s, m) => void (w.shown = m), mergeNotice() {} },
    io,
    { locks: new ProjectLocks(hub.client(id), bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 }), queue: new SyncQueue() },
  );
  const backups = new WindowBackups({ storage: ls, session: o.session ?? new FakeStorage(), locks: o.noLocks ? null : hub.client(id), newId: () => `${id.toLowerCase()}w${++nId}`, reloadWaitMs: 60, big: o.big ?? bigBackups(), ...(o.account ? { account: () => o.account! } : {}), ...(o.sent ? { inFile: async () => true } : {}), sudden: o.sudden });
  const write = backups.write.bind(backups);
  backups.write = (d) => (w.wrote++, write(d));
  const attempts = new OpenAttempts({ project: () => w.shown, store });
  const timers = new Map<number, { fn: () => void; at: number }>();
  let tid = 0;
  const writer = new BackupWriter({
    backups,
    store,
    project: () => (w.taken++, { ...w.shown }),
    shown: () => w.shown,
    dirty: () => w.dirty,
    isGuest: () => !!o.guest,
    guestPid: () => (o.guest ? 'pG' : null),
    copyOwner: () => (o.guest ? 'uT' : null),
    unsent: () => !!o.guest && !o.guest(),
    noteFile() {},
    quotaFull() {},
    attempts,
    now: () => w.at,
    timers: { set: (fn, ms) => (timers.set(++tid, { fn, at: w.at + ms }), tid), clear: (t) => void timers.delete(t) },
  });
  const opener = new ProjectOpener({
    store,
    backups,
    attempts,
    writer,
    load: (p, same = false) => {
      w.same.push(same);
      writer.projectLoaded();
      w.shown = p;
      w.dirty = false;
      writer.schedule();
    },
    afterOpen: () => writer.schedule(),
    beforeSwitch: async () => true,
    setDirty: (d) => void (w.dirty = d && store.loc.kind === 'memory'),
    setPendingShared: (pid) => void (w.joins = pid),
    notify() {},
    opened: (n) => void w.notes.push(n),
    addRecent() {},
    errMsg: String,
  });
  const forms = watchForms(doc);
  installLastWords(win, doc, {
    script,
    settle: () => {
      w.settled++;
      if (w.fail === 'settle') throw new Error('test');
    },
    finishForms: (stay) => {
      w.dialog?.();
      w.dialog = null;
      if (w.fail === 'forms') throw new Error('test');
      if (!stay) w.title?.();
    },
    atRisk: () => store.pending || w.dirty,
    backup: () => writer.writeNow() || !!o.guest?.(),
    save: () => store.saveNow(),
    unsaved: () => (w.dirty && !o.guest?.()) || !!(store.pending && store.error) || forms().length > 0,
    back: () => void w.back++,
  });
  const type = (text: string) => {
    w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'action', text } as Block] };
    if (!o.guest) store.changed();
    writer.changed();
    w.dirty = store.loc.kind === 'memory';
  };
  /** The browser's question on closing? */
  const leave = () => {
    const e = new Event('beforeunload', { cancelable: true });
    win.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const gone = () => win.dispatchEvent(new Event('pagehide'));
  const hide = (v = 'hidden') => {
    hidden = v;
    doc.dispatchEvent(new Event('visibilitychange'));
  };
  /** The window's clock moves: due timers run in turn. */
  const go = async (ms: number) => {
    for (const end = w.at + ms; ; ) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) return void (w.at = end);
      w.at = Math.max(w.at, next[1].at);
      timers.delete(next[0]);
      next[1].fn();
      await wait(0);
    }
  };
  const onDrive = async (file: string, p: Project) => {
    await backups.start({ abandoned: false });
    drive.set(file, JSON.stringify(p));
    await opener.openDrive({ id: file, name: `${file}.aidraft.json` });
    await go(3000);
    await writer.write();
  };
  return { w, win, store, attempts, backups, writer, opener, doc, script, type, leave, gone, hide, go, onDrive, timers };
}
type Win = ReturnType<typeof open>;
const rawOf = (x: Win) => JSON.parse(ls.getItem(slotKey(x.backups.id!)) ?? 'null') as BackupData | null;
const queued = async (file: string) => (await db.sync_queue.where('key').equals(file).toArray()).filter((i) => i.kind === 'drive-save');
const rows = async () => (await db.docs.where('key').startsWith('wbak:').primaryKeys()) as string[];
/** The tab ended here: its save never got further (the device as it was), only what localStorage held in that step stays. */
async function cut(x: Win, id: string, before: { ls: Record<string, string>; docs: unknown[] }) {
  await x.store.flush();
  x.store.set({ kind: 'memory' }, 'konec');
  hub.crash(id);
  await db.sync_queue.clear();
  await db.docs.clear();
  await db.docs.bulkPut(before.docs as never[]);
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  for (const [k, v] of Object.entries(before.ls)) ls.setItem(k, v);
}
const device = async () => ({ ls: {} as Record<string, string>, docs: (await db.docs.toArray()) as unknown[] });

// ==================================================================== closing the tab
{
  const A = open('A');
  await A.onDrive('d1', proj('Disk', 'původní'));
  eq('Drive: nothing changed – no question, nothing written', [A.leave(), A.store.pending], [false, false]);
  const before = await device();
  A.type('poslední slovo');
  const ask = A.leave();
  before.ls = ls.snapshot();
  eq('Drive: closed right after typing – the text is on the device in that very step, no question', [ask, texts(rawOf(A)?.project), rawOf(A)?.pending], [false, ['původní', 'poslední slovo'], true]);
  eq('Drive: … its own save began too', [await until(() => !A.store.pending), (await queued('d1')).length], [true, 1]);
  A.gone();
  await wait(20);
  eq('Drive: … sent once, whatever events follow', (await queued('d1')).length, 1);
  await cut(A, 'A', before);
  const B = open('B');
  const r = await B.opener.restoreLast();
  const list = await B.backups.list();
  eq('Drive: the save cut off – the next window says the backup has more and offers it (D-073)', [r.r, texts(B.w.shown), !!r.kept, list.map((b) => [b.title, b.unsaved]), texts((await B.backups.readFull(list[0]?.id))?.project)], [true, ['původní'], true, [['Disk', true]], ['původní', 'poslední slovo']]);
  await B.opener.restoreBackup(list[0].id);
  eq('Drive: … and opens it', texts(B.w.shown), ['původní', 'poslední slovo']);
  hub.crash('B');
}
{
  // The save got through: the project itself has the words, nothing is offered beside it
  const A = open('A1');
  await A.onDrive('d2', proj('Disk 2', 'původní'));
  A.type('stihlo se');
  A.leave();
  await until(() => !A.store.pending);
  A.store.set({ kind: 'memory' }, 'konec');
  hub.crash('A1');
  const B = open('B1', {});
  const r = await B.opener.restoreLast();
  eq('Drive: the save finished – the next window shows the words', [r.r, texts(B.w.shown), r.kept], [true, ['původní', 'stihlo se'], undefined]);
  eq('Drive: all on the device, only not sent – no question', [(await queued('d2')).length, B.leave()], [1, false]);
  hub.crash('B1');
}
/** A window that saved „uložené“ and ended with „poslední“ in its backup only. */
const cutAfter = async (id: string, file: string, share?: Project['share']) => {
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k); // the backups of the windows before
  await db.sync_queue.clear();
  const A = open(id);
  await A.onDrive(file, { ...proj(`Dál ${file}`, 'původní'), ...(share ? { share } : {}) } as Project);
  A.type('uložené');
  await A.store.flush();
  // … and sent: Drive and the device's base have it
  const sent = (await queued(file))[0].payload as string;
  drive.set(file, sent);
  await putDoc({ key: driveBaseKey('uT', file), content: sent, version: String(sent.length) });
  await db.sync_queue.clear();
  const before = await device();
  A.type('poslední');
  A.leave();
  before.ls = ls.snapshot();
  await cut(A, id, before);
};
{
  // A project saved at least once by this version: the backup goes on from exactly what it holds – put into it (#720)
  await cutAfter('C1', 'c1');
  const B = open('C2');
  const r = await B.opener.restoreLast();
  eq('Drive: the save cut off – the next window shows the words in the project itself, said', [r.r, texts(B.w.shown), B.store.locKey, r.kept, /nestihly uložit\. Doplnil/.test(r.note ?? '')], [true, ['původní', 'uložené', 'poslední'], 'drive:c1', undefined, true]);
  const took = B.w.taken;
  eq('… to be saved, or asked about; in the backup of this window at once', [B.store.pending, B.leave(), B.w.taken - took], [true, false, 1]);
  await B.store.flush();
  eq('… saved, nothing left on the start page', [texts(JSON.parse((await queued('c1'))[0].payload as string)), (await B.backups.list()).length], [['původní', 'uložené', 'poslední'], 0]);
  B.store.set({ kind: 'memory' }, 'konec');
  hub.crash('C2');

  // The project went on elsewhere meanwhile: never put over it, offered (D-073)
  await cutAfter('C3', 'c3');
  const other = JSON.parse(drive.get('c3')!) as Project;
  drive.set('c3', JSON.stringify({ ...other, blocks: [...other.blocks, { id: 'z', type: 'action', text: 'odjinud' }], rev: { ...other.rev!, version: other.rev!.version + 1, updatedAt: Date.now() + 5, id: 'jinyjinyji.1', anc: { ...other.rev!.anc, jinyjinyji: 1 } } }));
  const D = open('C4');
  const rd = await D.opener.restoreLast();
  eq('Drive: changed elsewhere meanwhile – its version shown, the backup offered', [texts(D.w.shown), !!rd.kept, D.store.pending], [['původní', 'uložené', 'odjinud'], true, false]);
  hub.crash('C4');

  // Edited in another window: read-only here, the backup stays
  await cutAfter('C5', 'c5');
  const holder = new ProjectLocks(hub.client('C6'), bus.client('C6'), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 });
  const E = open('C7');
  await E.backups.start({ abandoned: false });
  const taken = await E.backups.take((await E.backups.list())[0].id);
  await holder.acquire('drive:c5', 300); // (the start wouldn't take it from here on)
  const re = await E.opener.openBackup(taken!);
  eq('Drive: read-only here – the backup stays, offered', [texts(E.w.shown), re.kept, E.store.readOnly], [['původní', 'uložené'], true, true]);
  hub.crash('C6');
  hub.crash('C7');

  // An own shared project: its shared copy brings them, never twice
  await cutAfter('C8', 'c8', { pid: 'pX' } as Project['share']);
  const F = open('C9');
  const rf = await F.opener.restoreLast();
  eq('Drive: a shared one – its shared copy has them, the backup is offered', [texts(F.w.shown), !!rf.kept], [['původní', 'uložené'], true]);
  hub.crash('C9');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.sync_queue.clear();
}
{
  // #731: the project's file is in the Drive trash and the tab is closed right after typing
  const A = open('K1');
  await A.onDrive('k1', proj('Koš', 'původní'));
  trash.add('k1');
  const before = await device();
  A.type('poslední slovo');
  A.leave();
  before.ls = ls.snapshot();
  await cut(A, 'K1', before);
  const B = open('K2');
  const r = await B.opener.restoreLast();
  eq('Drive trash: the last words come back, not bound to the file there, said', [r.r, texts(B.w.shown), B.store.loc.kind, /je v koši/.test(r.note ?? '')], [true, ['původní', 'poslední slovo'], 'memory', true]);
  hub.crash('K2');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.sync_queue.clear();
}
{
  // … „Uložit jako…“ chosen there and the tab closed at once, with or without another word: the next window opens the
  // new file, nothing is put into the one in the trash
  for (const [n, more] of [['k3', false], ['k4', true]] as const) {
    const A = open(`${n}A`);
    await A.onDrive(n, proj(`Jinam ${n}`, 'původní'));
    A.type('před uložením');
    await A.writer.write(); // the backup says the old file, with changes
    await A.store.flush();
    trash.add(n);
    const old = drive.get(n);
    await A.store.saveAsDrive();
    A.writer.changed(); // as cmdSaveAs does
    A.writer.writeNow();
    if (more) A.type('po uložení');
    A.leave();
    A.gone();
    await until(() => !A.store.pending);
    const id = A.store.locKey;
    A.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${n}A`);
    const was = (await queued(n)).length;
    const B = open(`${n}B`);
    const r = await B.opener.restoreLast();
    await B.store.flush();
    eq(`Drive trash: saved elsewhere, closed at once${more ? ' after another word' : ''} – the new file opens, the old one gets nothing`, [r.r, id !== `drive:${n}`, B.store.locKey === id, texts(B.w.shown), drive.get(n) === old, (await queued(n)).length === was], [true, true, true, ['původní', 'před uložením', ...(more ? ['po uložení'] : [])], true, true]);
    B.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${n}B`);
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    await db.sync_queue.clear();
  }
  // What is typed while the new file is being made: not in it yet, so not „saved“ – asked about, backed up, saved next
  const A = open('K5');
  await A.onDrive('k5', proj('Při nahrávání', 'původní'));
  creating = async () => {
    creating = null;
    A.type('během nahrávání');
  };
  await A.store.saveAsDrive();
  const pending = A.store.pending;
  A.writer.changed();
  A.writer.writeNow();
  const raw = rawOf(A);
  await A.store.flush();
  const id = A.store.locKey!.slice('drive:'.length);
  const sent = (await queued(id)).map((i) => texts(JSON.parse(i.payload as string)));
  eq('typed while the new file is being made: still to be saved, the backup says so, then in the new file', [pending, raw?.pending, texts(raw?.project), sent], [true, true, ['původní', 'během nahrávání'], [['původní', 'během nahrávání']]]);
  A.store.set({ kind: 'memory' }, 'konec');
  hub.crash('K5');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.sync_queue.clear();
  // The sample written into and saved: backed up as any other project
  const S = open('K6');
  await S.backups.start({ abandoned: false });
  S.w.shown = proj('Ukázka', 'ukázka');
  S.writer.showingSample = true;
  S.type('moje');
  S.writer.writeNow();
  await S.store.saveAsDrive();
  S.w.dirty = false; // from here as cmdSaveAs does
  S.writer.showingSample = false;
  S.writer.changed();
  const wrote = S.writer.writeNow();
  eq('the sample saved: its backup says the new file at once', [wrote, (rawOf(S)?.loc as { kind?: string })?.kind, S.store.pending], [true, 'drive', false]);
  S.store.set({ kind: 'memory' }, 'konec');
  hub.crash('K6');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.sync_queue.clear();
  const m = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  eq('main.ts: the backup says the new place at once after „Uložit jako…“', /if \(saved\) \{\n\s*setDirty\(false\);\n(?:\s*\/\/[^\n]*\n)*\s*if \(store\.locKey\) writer\.showingSample = false;[^\n]*\n\s*writer\.changed\(\);\n\s*writer\.writeNow\(\);/.test(m), true);
}
{
  // No room in localStorage nor in the database: asked
  const A = open('A2', { big: { put: async () => null, get: async () => null, remove: async () => undefined, keys: async () => [], putNow: () => null } });
  await A.onDrive('d3', proj('Plno', 'původní'));
  ls.limit = 10;
  A.type('nevejde se');
  await A.writer.write(); // (one that didn't fit counts for nothing)
  eq('no room for the backup: the browser asks', A.leave(), true);
  await until(() => !A.store.pending);
  eq('… the project saved meanwhile: no question any more', A.leave(), false);
  ls.limit = null;
  // A failed save is asked about, though the backup has it
  A.type('dál');
  A.store.error = 'chyba';
  eq('a save that failed: asked as before', A.leave(), true);
  hub.crash('A2');
}
{
  // Another program's content in the window's key: not replaced, asked
  const A = open('A3');
  await A.onDrive('d4', proj('Cizí', 'původní'));
  A.type('mé');
  ls.setItem(slotKey(A.backups.id!), '{"cizi":1}');
  eq('the window’s key written by someone else: left alone, asked', [A.leave(), ls.getItem(slotKey(A.backups.id!))], [true, '{"cizi":1}']);
  ls.removeItem(slotKey(A.backups.id!));
  hub.crash('A3');
}
{
  // A project without a file on the web (a file opened there): asked as before, and its last words are kept
  const A = open('A4');
  await A.backups.start({ abandoned: false });
  A.writer.projectLoaded();
  A.w.shown = proj('Ze souboru', 'původní');
  A.type('v souboru');
  eq('a file opened on the web: the last words kept, asked (it is saved nowhere)', [A.leave(), texts(rawOf(A)?.project)], [true, ['původní', 'v souboru']]);
  hub.crash('A4');
}
{
  // Without Web Locks: the single key
  const A = open('A5', { noLocks: true });
  await A.onDrive('d5', proj('Bez zámků', 'původní'));
  A.type('jeden klíč');
  eq('without Web Locks: into the single key', [A.leave(), texts((JSON.parse(ls.getItem(LEGACY_KEY)!) as BackupData).project)], [false, ['původní', 'jeden klíč']]);
  await until(() => !A.store.pending);
  A.store.set({ kind: 'memory' }, 'konec');
  ls.removeItem(LEGACY_KEY);
  // Another account's unsaved work in it: never replaced, asked
  const Z = open('A6', { noLocks: true, account: 'uT' });
  await Z.onDrive('d6', proj('Bez zámků 2', 'původní'));
  const theirs = JSON.stringify({ project: proj('Cizí účet', 'jejich'), loc: { kind: 'memory' }, name: 'Cizí', dirty: true, guestPid: null, owner: 'uZ', backupId: 'cizi', at: 1, pending: false });
  ls.setItem(LEGACY_KEY, theirs);
  Z.type('nesmí přes');
  eq('without Web Locks: another account’s work in the single key stays, asked', [Z.leave(), ls.getItem(LEGACY_KEY) === theirs], [true, true]);
  await Z.store.flush();
  Z.store.set({ kind: 'memory' }, 'konec');
  ls.removeItem(LEGACY_KEY);
  // What it held could not be read at the start: neither it nor its rows are replaced
  const key = 'wbak:zzz-v1-abc';
  const waiting = JSON.stringify({ project: proj('Čeká', 'starší'), loc: { kind: 'memory' }, name: 'Čeká', dirty: true, guestPid: null, backupId: 'ceka', at: 1, pending: false, next: [key] });
  ls.setItem(LEGACY_KEY, waiting);
  const own = new FakeStorage();
  own.setItem(WINDOW_HINT, LEGACY_ID);
  const removed: string[] = [];
  const Q = open('A7', { noLocks: true, session: own, big: { put: async () => null, get: async () => Promise.reject(new Error('test')), remove: async (k) => void removed.push(k), keys: async () => [key], putNow: () => null } });
  const rq = await Q.opener.restoreLast();
  Q.writer.projectLoaded();
  Q.w.shown = proj('Jiný', 'nový');
  Q.type('píše dál');
  const asked = Q.leave();
  await Q.writer.write();
  eq('without Web Locks: a backup that could not be read stays with its rows, asked', [rq.r, asked, ls.getItem(LEGACY_KEY) === waiting, removed], [false, true, true, []]);
  Q.writer.cancel();
  // The same with a newer row it doesn't name
  const { next: _n, ...bare } = JSON.parse(waiting) as BackupData;
  const nameless = JSON.stringify(bare);
  ls.setItem(LEGACY_KEY, nameless);
  const own2 = new FakeStorage();
  own2.setItem(WINDOW_HINT, LEGACY_ID);
  const N = open('A8', { noLocks: true, session: own2, big: { put: async () => null, get: async () => Promise.reject(new Error('test')), remove: async (k) => void removed.push(k), keys: async () => [`wbak:${Date.now().toString(36)}-v1-abc`], putNow: () => null } });
  const rn = await N.opener.restoreLast();
  N.writer.projectLoaded();
  N.w.shown = proj('Jiný', 'nový');
  N.type('píše dál');
  const askedN = N.leave();
  await N.writer.write();
  eq('… nor one whose newer row is not named', [rn.r, askedN, ls.getItem(LEGACY_KEY) === nameless, removed], [false, true, true, []]);
  // Another window opened or discarded it meanwhile: from then on the key is this window's own
  ls.removeItem(LEGACY_KEY);
  await N.writer.write();
  N.type('a ještě');
  eq('… gone meanwhile: backed up again, the next words too', [N.writer.writeNow(), texts((JSON.parse(ls.getItem(LEGACY_KEY) ?? '{}') as BackupData).project)], [true, ['nový', 'píše dál', 'a ještě']]);
  N.writer.cancel();
  ls.removeItem(LEGACY_KEY);
}
{
  // Clearing older backups of a colleague's project never takes one that may be the only place of its last words
  const d = (x: object) => ({ project: newProject(), loc: { kind: 'memory' }, guestPid: 'pG', owner: 'uT', ...x }) as BackupData;
  const list = [d({ at: 1 }), d({ at: 1, unsent: true }), d({ at: 1, next: ['wbak:a-b-c'] }), d({ at: 9 })].map((data, i) => ({ data, info: describe(`s${i}`, data) }));
  eq('a colleague’s: the older backup goes, never one closed before its edits were stored', list.map((e) => supersededGuest(e.data, e.info.at, list)), [true, false, false, false]);
  const o = (x: object) => ({ project: newProject(), loc: { kind: 'memory' }, guestPid: null, owner: 'uT', own: true, ...x }) as BackupData;
  const mine = [o({ at: 1, ownPid: 'pO' }), o({ at: 1 }), o({ at: 1, ownPid: 'pO', owner: 'uX' }), o({ at: 9, ownPid: 'pO' })].map((data, i) => ({ data, info: describe(`o${i}`, data) }));
  eq('#831 the own one without a file: the older of two closed by signing out goes, never one not stored or of another account', mine.map((e) => supersededGuest(e.data, e.info.at, mine)), [true, false, false, false]);
}

// ==================================================================== hiding it
{
  const A = open('H');
  await A.onDrive('h1', proj('Skrytí', 'původní'));
  A.type('před přepnutím');
  A.hide();
  eq('hidden: on the device at once', texts(rawOf(A)?.project), ['původní', 'před přepnutím']);
  eq('hidden: saved without waiting 1.5 s', await until(async () => (await queued('h1')).length === 1, 700), true);
  const taken = A.w.taken;
  A.hide();
  A.hide('visible');
  eq('hidden again with nothing new, shown: nothing done', [A.w.taken, (await queued('h1')).length], [taken, 1]);
  A.type('při návratu');
  A.hide('visible');
  eq('shown again: nothing hurried', A.w.taken, taken);
  await A.store.flush();
  await A.writer.write();
  // Collaborators' changes keep their longer wait
  A.store.changed(5000);
  A.hide();
  await wait(50);
  eq('hidden: others’ changes are not sent sooner', A.store.pending, true);
  A.gone();
  await A.store.flush();
  A.type('při zavření');
  A.gone();
  eq('closed without the question (a phone): on the device', texts(rawOf(A)?.project), ['původní', 'před přepnutím', 'při návratu', 'při zavření']);
  await A.store.flush();
  hub.crash('H');
}

// ==================================================================== a write under way never comes over it
{
  const A = open('O');
  await A.onDrive('o1', proj('Pořadí', 'původní'));
  A.type('starší');
  const late = A.writer.write(); // queued with the content of this moment
  A.type('novější');
  eq('an older write waiting its turn', A.leave(), false);
  await late;
  eq('… doesn’t come over the newer one', texts(rawOf(A)?.project), ['původní', 'starší', 'novější']);
  await A.store.flush();
  hub.crash('O');
}

// ==================================================================== a project too big for localStorage (#652)
{
  const A = open('V');
  await A.onDrive('v1', proj('Velký', 'x'.repeat(5.4 * 1024 * 1024)));
  const id = A.backups.id!;
  const before = await device();
  A.type('velká slova');
  const ask = A.leave();
  before.ls = ls.snapshot();
  eq('big: on its way into the database – asked; the backup names it already', [ask, typeof rawOf(A)?.big, rawOf(A)?.pending, before.ls[slotKey(id)].length < 1000], [true, 'string', true, true]);
  const named = rawOf(A)!.big!;
  A.gone();
  eq('big: … asked for once', rawOf(A)?.big, named);
  eq('big: … stored', [await until(async () => (await rows()).includes(named)), await until(async () => texts((await A.backups.readFull(id))?.project).length === 2)], [true, true]);
  await until(() => A.writer.writeNow());
  eq('big: stored, still only waiting to be saved: no question', A.leave(), false);
  await A.store.flush();
  await wait(30);
  // Crash with the row stored: whole. Without it: what it held before, never nothing.
  const kept = (await db.docs.get(named)) ?? null;
  await cut(A, 'V', before);
  if (kept) await db.docs.put(kept);
  const B = open('V2');
  const r = await B.opener.restoreLast();
  const list = await B.backups.list();
  eq('big: the next window offers it whole', [!!kept, r.r, !!r.kept, texts((await B.backups.readFull(list[0]?.id))?.project)], [true, true, true, ['velký', 'velká slova']]);
  hub.crash('V2');
  await db.docs.where('key').startsWith('wbak:').delete();
}
{
  // The second state of the same project: until it is there, the first one stays – named, not cleared
  const okBig = bigBackups();
  let stored!: (ok: boolean) => void;
  let hold = false;
  let asks = 0;
  const big: BigStore = {
    ...okBig,
    putNow: (p, c, i, n) => (hold ? { key: `${p}nikdy${++asks}`, stored: new Promise((r) => (stored = r)) } : okBig.putNow!(p, c, i, n)),
  };
  const A = open('W', { big });
  await A.onDrive('w1', proj('Velký 2', 'y'.repeat(5.4 * 1024 * 1024)));
  const id = A.backups.id!;
  A.type('první');
  await A.writer.write();
  const first = rawOf(A)!.big!;
  A.type('druhá');
  hold = true;
  A.leave();
  const now = rawOf(A)!;
  eq('big: the state before stays, the new one named beside it', [now.big, now.next?.length, (await rows()).includes(first)], [first, 1, true]);
  const kept = ls.getItem(slotKey(id))!;
  const R = open('W2');
  eq('big: the new one never got there – the one before is read', texts((await R.backups.readFull(id))?.project), ['velký', 'první']);
  stored(false);
  await wait(10);
  eq('big: … and in the window itself the backup says so again', [rawOf(A)?.big, ls.getItem(slotKey(id)) === kept], [first, false]);
  // Two in a row that never got there: the one surely stored stays named, not the one before
  A.type('třetí');
  A.leave();
  const lost = stored;
  const third = rawOf(A)!.next![0];
  A.type('čtvrtá');
  A.leave();
  const both = rawOf(A)!;
  const older = await R.backups.readFull(id);
  eq('big: two not stored in a row – still the last one that is, and it is known to be older', [both.big, both.next?.length, both.next?.[1] === third, texts(older?.project), older?.older], [first, 2, true, ['velký', 'první'], true]);
  // The former of the two got there after all: that one, known to be older; the latter: whole
  const row = (await db.docs.get(first))!;
  const got = async (key: string, text: string) => {
    await db.docs.put({ ...row, key, content: JSON.stringify(proj('Velký 2', text)) });
    const d = await R.backups.readFull(id);
    return [texts(d?.project), !!d?.older];
  };
  eq('big: the newest one that got there is read', [await got(both.next![1], 'třetí'), await got(both.next![0], 'čtvrtá')], [[['třetí'], true], [['čtvrtá'], false]]);
  const no: BigStore = { ...okBig, get: async (k) => (k === first ? okBig.get(k) : Promise.reject(new Error('test'))) };
  const U = open('W5', { big: no });
  const unread = await U.backups.readFull(id);
  eq('big: can’t be read now – it waits, no older content instead', [unread?.missing, unread?.project], ['unread', undefined]);
  const at = { ls: ls.snapshot(), docs: ((await db.docs.toArray()) as { key: string }[]).filter((d) => !both.next!.includes(d.key)) as unknown[] };
  // The clearing of rows nobody names leaves it, however old
  const later = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: hub.client('W3'), newId: () => 'w3', big: okBig, now: () => Date.now() + 3 * 3600_000 });
  await db.docs.put({ ...row, key: `wbak:${(1e12).toString(36)}-${id}-nikdo` });
  await (later as unknown as { sweep(): Promise<void> }).sweep();
  const left = await rows();
  eq('big: a row nobody names is cleared', left.some((k) => k.endsWith('nikdo')), false);
  eq('big: … not cleared by another window, nor those asked for', [first, ...both.next!].filter((k) => !left.includes(k)), []);
  await db.docs.bulkDelete(both.next!);
  lost(false);
  stored(false);
  await wait(10);
  eq('big: … kept named whatever fails', [rawOf(A)?.big, (await rows()).includes(first)], [first, true]);
  hold = false;
  const commits = { n: 0 };
  const proto = IDBTransaction.prototype;
  const real = proto.commit;
  proto.commit = function (this: IDBTransaction) {
    commits.n++;
    return real.call(this);
  };
  A.type('pátá');
  A.leave();
  const committed = commits.n;
  proto.commit = real;
  eq('big: committed in that very step', committed > 0, true);
  await until(() => rawOf(A)?.big !== first);
  await wait(20);
  eq('big: stored – one row, the older one gone', [(await rows()).length, (await rows())[0] === rawOf(A)?.big, rawOf(A)?.next], [1, true, undefined]);
  // The tab ended before any of the two was stored: what is opened says that the last changes are missing
  await cut(A, 'W', at);
  const N = open('W4');
  const r = await N.opener.restoreLast();
  eq('big: the older state is offered and said to lack the last changes', [r.r, !!r.kept, /poslední změny v záloze chybí/.test(r.note ?? '')], [true, true, true]);
  N.store.set({ kind: 'memory' }, 'konec');
  hub.crash('W4');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.docs.where('key').startsWith('wbak:').delete();
}

{
  // Grown over the room of localStorage while its small backup holds unsaved work: replaced once the new one is there
  const okBig = bigBackups();
  let stored!: (ok: boolean) => void;
  const big: BigStore = { ...okBig, putNow: (p) => ({ key: `${p}pozdeji`, stored: new Promise((r) => (stored = r)) }) };
  const A = open('Y', { big });
  await A.onDrive('y1', proj('Roste', 'x'.repeat(5 * 1024 * 1024 - 40_000)));
  A.type('malé');
  await A.writer.write();
  A.type('z'.repeat(60_000));
  const ask = A.leave();
  eq('grown big: asked, the whole backup before stays until the new one is stored', [ask, texts(rawOf(A)?.project)], [true, ['velký', 'malé']]);
  stored(false);
  await wait(10);
  eq('… not stored: it stays', texts(rawOf(A)?.project), ['velký', 'malé']);
  A.type('ještě');
  A.leave();
  stored(true);
  await wait(10);
  eq('… stored: named instead', [rawOf(A)?.project, rawOf(A)?.big?.endsWith('pozdeji')], [undefined, true]);
  await A.store.flush();
  A.store.set({ kind: 'memory' }, 'konec');
  hub.crash('Y');
  // The new one stored, the window ended before it could say so: read all the same; not stored: the older one, known
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  const E = open('Y2');
  await E.onDrive('y2', proj('Roste 2', 'x'.repeat(5 * 1024 * 1024 - 40_000)));
  E.type('malé');
  await E.writer.write();
  E.type('z'.repeat(60_000));
  E.leave();
  const id = E.backups.id!;
  const there = rawOf(E)!;
  const raw = ls.getItem(slotKey(id))!;
  await until(() => !rawOf(E)?.project);
  ls.setItem(slotKey(id), raw);
  const whole = await E.backups.readFull(id);
  await db.docs.bulkDelete(there.next!);
  const less = await E.backups.readFull(id);
  eq('… cut off in between: the newer one if it is there, else the older one and it is known', [texts(there.project), texts(whole?.project), whole?.older, texts(less?.project), less?.older], [['velký', 'malé'], ['velký', 'malé', 'velký'], undefined, ['velký', 'malé'], true]);
  // No room even for the row's name: found by its time, and never cleared
  const { next: _n, ...bare } = there;
  ls.setItem(slotKey(id), JSON.stringify(bare));
  const nameless = there.next![0];
  await db.docs.put({ key: nameless, content: JSON.stringify(proj('Roste 2', 'novější')), info: { loc: there.loc, name: there.name, pending: true, at: Date.now() }, updatedAt: Date.now() });
  const found = await E.backups.readFull(id);
  const late = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: hub.client('Y3'), newId: () => 'y3', big: bigBackups(), now: () => Date.now() + 3 * 3600_000 });
  await (late as unknown as { sweep(): Promise<void> }).sweep();
  eq('… not even named: read and kept', [texts(found?.project), (await rows()).includes(nameless)], [['novější'], true]);
  const refusing = open('Y4', { big: { ...bigBackups(), get: async () => Promise.reject(new Error('test')) } });
  eq('… there and not readable now: it waits, no older content instead', (await refusing.backups.readFull(id))?.missing, 'unread');
  const stuck = open('Y5', { big: { ...bigBackups(), keys: () => new Promise<string[]>(() => undefined) } });
  eq('… a database that doesn’t answer: the whole backup is opened all the same', texts((await stuck.backups.readFull(id))?.project), ['velký', 'malé']);
  await db.docs.delete(nameless);
  await E.store.flush();
  E.store.set({ kind: 'memory' }, 'konec');
  hub.crash('Y2');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  await db.docs.where('key').startsWith('wbak:').delete();
}
{
  // The window is leaving its backup as it is: nothing is written into it any more
  const A = open('L');
  await A.onDrive('l1', proj('Odchod', 'původní'));
  const left = slotKey(A.backups.id!);
  const was = ls.getItem(left);
  let go!: () => void;
  const parting = A.backups.keepAndLeave(new Promise<void>((r) => (go = r)).then(() => JSON.parse(was!) as BackupData));
  A.type('už jinam');
  const during = [A.writer.writeNow(), ls.getItem(left) === was];
  go();
  await parting;
  eq('leaving its backup: not written over, not said to be stored; then in the new one', [during, A.writer.writeNow(), texts(rawOf(A)?.project), slotKey(A.backups.id!) !== left], [[false, true], true, ['původní', 'už jinam'], true]);
  await A.store.flush();
  hub.crash('L');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
}

// ==================================================================== a colleague's shared project
{
  const offline = { queued: true, async start() {}, send() {}, presence() {}, async stop() {} } as unknown as Transport;
  const me = { uid: 'uT', name: 'Já', photo: null, color: '#000' };
  const ev = { remote() {}, peers() {}, status() {} } as unknown as ConstructorParameters<typeof CollabSession>[3];
  const s = new CollabSession(offline, 'editor', me, ev, 'pG');
  await s.loadPersisted();
  s.markReady();
  const G = open('G', { guest: () => s.stored });
  await G.backups.start({ abandoned: false });
  G.writer.projectLoaded();
  G.w.shown = proj('Kolegův', 'jejich');
  s.pushBlocks(G.w.shown.blocks);
  await until(() => s.stored);
  G.type('moje slova');
  s.pushBlocks(G.w.shown.blocks);
  const during = [s.stored, G.leave(), texts(rawOf(G)?.project), rawOf(G)?.owner];
  eq('a colleague’s: not in the device’s queue yet – asked, and in the backup of its account', during, [false, true, ['jejich', 'moje slova'], 'uT']);
  const cutThere = ls.snapshot();
  eq('… the backup says that they may be only there', rawOf(G)?.unsent, true);
  eq('… in the queue a moment later: only waits to be sent, no question', [await until(() => s.stored), G.leave()], [true, false]);
  await G.go(1500);
  eq('… and the backup no longer says so', [rawOf(G)?.unsent, texts(rawOf(G)?.project)], [undefined, ['jejich', 'moje slova']]);
  // The next time it is opened from what the device has
  const again = new CollabSession(offline, 'editor', me, ev, 'pG');
  await s.persistNow();
  await again.loadPersisted();
  again.markReady();
  eq('… and there after opening it again', texts(again.read(proj('Kolegův'))), ['jejich', 'moje slova']);
  // How far into the shared document it goes is in the backup (#742)
  const held = again.held()!;
  heldNow.of = () => held;
  G.type('a dál');
  G.writer.writeNow();
  heldNow.of = null;
  eq('#742 the backup knows how far into the shared document it goes', rawOf(G)?.held, held);
  await s.stop();
  await again.stop();
  {
    // … an own shared project's too
    const O = open('Own742', {});
    await O.backups.start({ abandoned: false });
    O.writer.projectLoaded();
    O.w.shown = { ...proj('Vlastní', 'moje'), share: { pid: 'pO', owner: 'uT' } };
    heldNow.of = () => 'pO|AA==|0';
    O.type('dál');
    O.writer.writeNow();
    heldNow.of = null;
    eq('#742 … an own shared project’s too', rawOf(O)?.held, 'pO|AA==|0');
    O.writer.cancel();
    hub.crash('Own742');
    ls.removeItem(slotKey(O.backups.id!));
  }
  // The queue had no room for an edit: not on the device
  const full = new CollabSession(offline, 'editor', me, ev, 'pF');
  await full.loadPersisted();
  full.markReady();
  const refuse = () => {
    throw new Error('plno');
  };
  db.sync_queue.hook('creating', refuse);
  full.pushBlocks(proj('x', 'nevešlo se').blocks);
  await wait(100);
  eq('a colleague’s: the queue refused the edit – never said to be stored', full.stored, false);
  db.sync_queue.hook('creating').unsubscribe(refuse);
  await full.stop();
  // Closed in that moment, and ended there: the words are kept as a copy too, and said
  hub.crash('G');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  for (const [k, v] of Object.entries(cutThere)) ls.setItem(k, v);
  const G2 = open('G2', { account: 'uT' });
  const rg = await G2.opener.restoreLast();
  const copies = await listDeviceCopies('uT');
  const content = copies[0] && JSON.parse((await db.docs.get(copies[0].key))!.content!);
  eq('a colleague’s, cut off before the queue: shown, kept as a copy, said', [texts(G2.w.shown), copies.length, texts(content), /jako kopii/.test(rg.note ?? ''), rg.stay, rg.tell === rg.note], [['jejich', 'moje slova'], 1, ['jejich', 'moje slova'], true, true, true]);
  eq('… and joined again', G2.w.joins, 'pG');
  // … it got into the queue after all: nothing is only in the backup, no copy (#742)
  const only = async () => db.docs.bulkDelete(((await db.docs.toCollection().primaryKeys()) as string[]).filter((k) => /copy/.test(k)));
  const restored = async (id: string, h: string) => {
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    for (const [k, v] of Object.entries(cutThere)) ls.setItem(k, v.replace('"unsent":true', `"held":${JSON.stringify(h)},"unsent":true`));
    await only();
    const x = open(id, { account: 'uT' });
    const r = await x.opener.restoreLast();
    const n = await x.opener.sharedWaiting('pG');
    hub.crash(id);
    return [texts(x.w.shown), x.w.joins, (await listDeviceCopies('uT')).length, r.tell !== undefined, heldOf(x.w.shown) === h, n];
  };
  hub.crash('G2');
  eq('#742 a colleague’s, all of it in the device’s queue after all: joined again, no copy, nothing said', await restored('G2b', held), [['jejich', 'moje slova'], 'pG', 0, false, true, null]);
  const at = readHeld(held, 'pG')!;
  const more = { ...at, sv: new Map(at.sv).set(77, 3) };
  eq('#742 … something is not: a copy', (await restored('G2c', toHeld('pG', more))).slice(0, 5), [['jejich', 'moje slova'], 'pG', 1, true, true]);
  {
    // Another project opened while it was found out: that one stays
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    for (const [k, v] of Object.entries(cutThere)) ls.setItem(k, v.replace('"unsent":true', `"held":${JSON.stringify(held)},"unsent":true`));
    await only();
    const x = open('G2e', { account: 'uT' });
    const other = proj('Jiný', 'otevřený mezitím');
    const where = db.sync_queue.where;
    let at = 0;
    db.sync_queue.where = function (this: typeof db.sync_queue, ...a: unknown[]) {
      at++;
      x.attempts.begin();
      x.w.shown = other;
      return (where as (...a: unknown[]) => unknown).apply(this, a);
    } as never;
    await x.opener.restoreLast();
    db.sync_queue.where = where;
    eq('#742 … another project opened while that is found out: it stays', [at > 0, x.w.shown === other], [true, true]);
    hub.crash('G2e');
  }
  eq('#742 … something was deleted in it: a copy too', (await restored('G2d', toHeld('pG', { ...at, del: at.del + 1 })))[2], 1);
  const again2 = async (id: string) => {
    if (id !== 'G3') hub.crash('G3');
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    for (const [k, v] of Object.entries(cutThere)) ls.setItem(k, v);
    const x = open(id, { account: 'uT' });
    return { x, r: await x.opener.restoreLast() };
  };
  await again2('G3');
  eq('… the same backup restored again: no second copy', (await listDeviceCopies('uT')).length, 1);
  await db.docs.bulkDelete(((await db.docs.toCollection().primaryKeys()) as string[]).filter((k) => /copy/.test(k)));
  db.docs.hook('creating', refuse);
  const G4 = await again2('G4');
  db.docs.hook('creating').unsubscribe(refuse);
  eq('… no room for the copy: opened unsaved, not joined, said', [texts(G4.x.w.shown), G4.x.w.joins, G4.x.w.dirty, /není místo/.test(G4.r.note ?? ''), G4.r.stay, G4.r.tell], [['jejich', 'moje slova'], null, true, true, true, undefined]);
  eq('what stays said over the shared version', [sharedTell({ older: true }, 'X'), sharedTell({ copied: true, older: true }, 'X')?.includes('jako kopii. Úplně'), sharedTell({ detached: 'foreign', older: true }, 'X'), sharedTell({}, 'X')], ['Úplně poslední změny v záloze chybí, zkontrolujte poslední úpravy.', true, null, null]);
  hub.crash('G4');
  for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
  // An own shared project is a file (Drive) as well: its words are in both, nothing is asked once the backup has them
  const own = new CollabSession(offline, 'owner', me, ev, 'pO');
  await own.loadPersisted();
  own.markReady();
  const O = open('OS');
  await O.onDrive('os1', { ...proj('Můj sdílený', 'původní'), share: { pid: 'pO' } } as Project);
  O.type('sdílená slova');
  own.pushBlocks(O.w.shown.blocks);
  eq('an own shared project: on the device in that step, no question', [O.leave(), texts(rawOf(O)?.project)], [false, ['původní', 'sdílená slova']]);
  await until(() => own.stored);
  eq('… and waits to be sent', (await db.sync_queue.where('key').equals('pO').count()) > 0, true);
  await O.store.flush();
  await own.stop();
  hub.crash('OS');
}

// ==================================================================== texts saved when left
{
  const A = open('F');
  await A.onDrive('f1', proj('Pole', 'původní'));
  const field = A.doc.body.appendChild(A.doc.createElement('input'));
  let left = 0;
  field.addEventListener('blur', () => {
    if (!left++) A.type('z pole');
  });
  field.focus();
  eq('a field saved when it is left: written, the focus stays', [A.leave(), texts(rawOf(A)?.project), A.doc.activeElement === field], [false, ['původní', 'z pole'], true]);
  field.blur();
  A.w.dialog = () => A.type('poznámka pod čarou');
  eq('a footnote’s bubble: closed and kept', [A.leave(), texts(rawOf(A)?.project)], [false, ['původní', 'z pole', 'poznámka pod čarou']]);
  A.w.title = () => A.type('titulní strana');
  A.leave();
  A.hide();
  A.hide('visible');
  const asked = texts(rawOf(A)?.project).length;
  A.gone();
  eq('the title page’s dialog: only once the tab is really going', [asked, texts(rawOf(A)?.project).slice(-1)], [3, ['titulní strana']]);
  // The script itself is read from the page: never left
  const line = A.script.appendChild(A.doc.createElement('textarea'));
  let blurred = false;
  line.addEventListener('blur', () => (blurred = true));
  line.focus();
  A.leave();
  eq('the script is not left', blurred, false);
  A.w.title = null;
  await A.store.flush();
  // Hidden, and closed without the question: the field is written as well
  let n = 0;
  field.addEventListener('blur', () => A.type(`pole ${++n}`));
  field.focus();
  A.hide();
  const hid = texts(rawOf(A)?.project).slice(-1);
  A.hide('visible');
  await A.store.flush();
  A.gone();
  eq('a field: also when hidden, and when closed without the question', [hid, texts(rawOf(A)?.project).slice(-1), A.doc.activeElement === field], [['pole 1'], ['pole 2'], true]);
  field.blur();
  // A text edited in place (no input): the same
  const rich = A.doc.body.appendChild(A.doc.createElement('div'));
  rich.setAttribute('contenteditable', 'true');
  rich.tabIndex = 0;
  rich.addEventListener('blur', () => A.type('na místě'));
  rich.focus();
  A.leave();
  eq('a text edited in place: written, the focus stays', [texts(rawOf(A)?.project).slice(-1), A.doc.activeElement === rich], [['na místě'], true]);
  rich.remove();
  // One step failing never takes the backup with it
  for (const step of ['settle', 'forms']) {
    A.w.fail = step;
    A.type(`přes chybu ${step}`);
    const asked = A.leave();
    eq(`${step} failed: written all the same, asked`, [asked, texts(rawOf(A)?.project).slice(-1)], [true, [`přes chybu ${step}`]]);
  }
  A.w.fail = '';
  await A.store.flush();
  const settled = A.w.settled;
  eq('nothing written, nothing asked; what waits is put into the project each time', [A.leave(), A.w.settled - settled], [false, 1]);
  // A dialog confirmed by its button: asked while the user's text is in it
  const dlg = A.doc.body.appendChild(A.doc.createElement('dialog'));
  dlg.className = 'prompt-dialog';
  dlg.setAttribute('open', '');
  dlg.innerHTML = '<form method="dialog"><input type="search"><input type="text" value="předvyplněno"><textarea></textarea></form>';
  const write = (sel: string, v: string) => {
    const f = dlg.querySelector<HTMLInputElement>(sel)!;
    f.value = v;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    return A.leave();
  };
  eq('a dialog’s form: only the user’s own text is asked about', [A.leave(), write('[type=search]', 'hledám'), write('textarea', 'moje poznámka'), write('textarea', '  '), write('[type=text]', 'jméno')], [false, false, true, false, true]);
  dlg.className = 'work-dialog';
  const self = A.leave();
  dlg.className = 'prompt-dialog';
  eq('… a dialog that saves its fields itself: no question', [self, A.leave()], [false, true]);
  dlg.removeAttribute('open');
  const shut = A.leave();
  dlg.dispatchEvent(new Event('close'));
  dlg.setAttribute('open', '');
  eq('… closed: no question, nor when opened again', [shut, A.leave()], [false, false]);
  const kept = new Event('pageshow');
  A.win.dispatchEvent(kept);
  const plain = A.w.back;
  A.win.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  eq('the page brought back as it was: told', [plain, A.w.back], [0, 1]);
  hub.crash('F');
}

{
  // The caret of a text edited in place (the page's own document: only that one has a selection here)
  const win = new EventTarget() as unknown as Window;
  let settled = 0;
  installLastWords(win, document, { script: document.createElement('div'), settle: () => void settled++, finishForms() {}, atRisk: () => false, backup: () => true, save() {}, unsaved: () => false });
  const rich = document.body.appendChild(document.createElement('div'));
  rich.setAttribute('contenteditable', 'true');
  rich.tabIndex = 0;
  rich.textContent = 'text';
  const sel = document.getSelection()!;
  rich.addEventListener('blur', () => sel.removeAllRanges());
  rich.focus();
  sel.setBaseAndExtent(rich.firstChild!, 3, rich.firstChild!, 2);
  win.dispatchEvent(new Event('beforeunload', { cancelable: true }));
  eq('a text edited in place: the caret and what is selected stay', [settled, document.activeElement === rich, sel.anchorOffset, sel.focusOffset], [1, true, 3, 2]);
  rich.remove();
}

// ==================================================================== writing without a pause
{
  const A = open('P');
  await A.onDrive('p1', proj('Plynule', 'původní'));
  const wrote = A.w.wrote;
  const start = A.w.at;
  let first = 0;
  let n = 0;
  // A key every 200 ms, the app's backup asked for after each one, as while typing
  for (; A.w.at - start < 12_000; n++) {
    A.type(`s${n}`);
    A.writer.schedule();
    A.store.changed();
    await A.go(200);
    if (!first && rawOf(A)?.pending) first = A.w.at - start;
  }
  eq('writing on: backed up within 5 s', [first > 0 && first <= BACKUP_LIMIT_MS + 200, texts(rawOf(A)?.project).length > 25], [true, true]);
  eq('… again and again, not under every key', A.w.wrote - wrote, 2);
  eq('… nothing goes to Drive for that', [A.store.pending, (await queued('p1')).length], [true, 0]);
  await A.go(1500);
  eq('a pause: written as before, the limit waits for the next change', [texts(rawOf(A)?.project).length, A.timers.size], [n + 1, 0]);
  await A.store.flush();
  // Between two keys, not right under one – unless they come without a gap
  await A.go(60_000);
  const t0 = A.w.wrote;
  A.writer.changed();
  await A.go(BACKUP_LIMIT_MS - 10);
  A.writer.changed();
  await A.go(20);
  const under = A.w.wrote - t0;
  await A.go(60);
  eq('not right after a key', [under, A.w.wrote - t0], [0, 1]);
  A.writer.cancel();
  const t1 = A.w.wrote;
  for (let i = 0; i < 200; i++) {
    A.writer.changed();
    await A.go(33);
  }
  eq('a key held down: written all the same', A.w.wrote - t1, 1);
  await A.store.flush();
  hub.crash('P');
}
{
  // Storing takes long (a big project): less often, never without a limit
  const slow = async (cost: number) => {
    const w = { at: 0, writes: [] as number[] };
    const timers = new Map<number, { fn: () => void; at: number }>();
    let id = 0;
    const store = { readOnly: false, lockReadOnly: false, newer: null, pending: true, loc: { kind: 'drive', fileId: 'x', folderId: null }, name: 'x', driveAccount: 'uT' };
    const wr = new BackupWriter({
      backups: { write: async () => (w.writes.push(w.at), (w.at += cost), 'ok' as const) },
      store: store as never,
      project: newProject, shown: newProject, dirty: () => false, isGuest: () => false, guestPid: () => null, noteFile() {}, quotaFull() {},
      attempts: { midSwitch: () => false, generation: 1 },
      now: () => w.at,
      timers: { set: (fn, ms) => (timers.set(++id, { fn, at: w.at + ms }), id), clear: (t) => void timers.delete(t) },
    });
    await wr.write();
    for (let i = 0; i < 400; i++) {
      wr.changed();
      w.at += 100;
      for (const [k, t] of [...timers]) if (t.at <= w.at) (timers.delete(k), t.fn(), await wait(0));
    }
    return Math.round((w.writes[2] - w.writes[1]) / 1000);
  };
  eq('the limit by the cost of storing: 5 s, longer for a big one, 20 s at most', [await slow(10), await slow(200), await slow(3000), BACKUP_LIMIT_MAX_MS], [5, 10, 23, 20_000]);
}

{
  // Nothing is written while the window can't vouch for what it shows: asked
  const w = { mid: false, ro: false, n: 0 };
  const store = { readOnly: false, get lockReadOnly() { return w.ro; }, newer: null, pending: true, loc: { kind: 'drive', fileId: 'x', folderId: null }, name: 'x', driveAccount: 'uT' };
  const wr = new BackupWriter({
    backups: { write: async () => 'ok' as const, writeNow: () => (w.n++, { r: 'ok' as const }) },
    store: store as never,
    project: newProject, shown: newProject, dirty: () => false, isGuest: () => false, guestPid: () => null, noteFile() {}, quotaFull() {},
    attempts: { midSwitch: () => w.mid, generation: 1 },
    timers: { set: () => 0, clear() {} },
  });
  wr.changed();
  w.mid = true;
  const mid = wr.writeNow();
  w.mid = false;
  w.ro = true;
  const ro = wr.writeNow();
  w.ro = false;
  const letGo = wr.hold();
  const held = wr.writeNow();
  letGo();
  eq('another project being opened, edited in another window, the backup being restored: not written', [mid, ro, held, w.n], [false, false, false, 0]);
  eq('… then written, once', [wr.writeNow(), wr.writeNow(), w.n], [true, true, 1]);
}
{
  // Whether the backup goes on from the version the project has
  const rev = (id: string | undefined, anc?: Record<string, number>, version = 3) => ({ rev: { version, updatedAt: 5, ...(id ? { id } : {}), ...(anc ? { anc } : {}) } }) as unknown as Project;
  eq('goes on: the same save, one that comes from it, without ids the same version; else not', [
    goesOn(rev('aaaaaaaaaa.2'), rev('aaaaaaaaaa.2')),
    goesOn(rev('aaaaaaaaaa.2'), rev('bbbbbbbbbb.1', { aaaaaaaaaa: 2, bbbbbbbbbb: 1 })),
    goesOn(rev('bbbbbbbbbb.1', { aaaaaaaaaa: 2, bbbbbbbbbb: 1 }), rev('aaaaaaaaaa.2')),
    goesOn(rev(undefined), rev(undefined)),
    goesOn(rev(undefined), rev(undefined, undefined, 4)),
    goesOn(rev(undefined), rev('aaaaaaaaaa.2')),
  ], [true, true, false, true, false, false]);
}

// ==================================================================== #739: opened from a card, not by the start
{
  /** Everything of the windows before gone. */
  const clean = async () => {
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    await db.sync_queue.clear();
  };
  const card = (x: Win, file: string) => x.opener.openDrive({ id: file, name: `${file}.aidraft.json` });
  /** A window whose start has nothing to open (the backups wait for the user). */
  const ready = async (id: string, o: Parameters<typeof open>[1] = {}) => {
    const x = open(id, o);
    await x.backups.start({ abandoned: false });
    return x;
  };
  const end = async (x: Win, id: string) => {
    x.writer.cancel();
    await x.store.flush();
    x.store.set({ kind: 'memory' }, 'konec');
    hub.crash(id);
  };
  const waitingIds = () => Object.keys(ls.snapshot()).filter((k) => k.startsWith(`${LEGACY_KEY}:`)).map((k) => k.slice(LEGACY_KEY.length + 1));
  const FILE = ['původní', 'uložené'];
  const WHOLE = [...FILE, 'poslední'];
  const kept = (x: Win) => x.w.notes.map((n) => [!!n.backup, /obsahuje změny, které nejsou v souboru/.test(n.text)]);

  // A card, the window that had it closed long ago
  await cutAfter('QK1', 'qk1');
  asked = [];
  const A = await ready('QK2');
  await card(A, 'qk1');
  const withBackup = asked;
  eq('#739 a card: the last words are in the project, said, to be saved', [texts(A.w.shown), A.w.notes.map((n) => [/nestihly uložit\. Doplnil/.test(n.text), !!n.backup]), A.store.pending], [WHOLE, [[true, false]], true]);
  eq('#761 … put into it as into the same project (what is written and not sent stays)', A.w.same, [false, true]);
  await A.store.flush();
  eq('#739 … saved once, nothing left on the start page', [texts(JSON.parse((await queued('qk1'))[0].payload as string)), (await queued('qk1')).length, (await A.backups.list()).length], [WHOLE, 1, 0]);
  await end(A, 'QK2');

  // Without a backup: nothing waited for, Drive asked the same
  await clean();
  await db.docs.clear();
  drive.set('qk2', drive.get('qk1')!);
  const B = await ready('QK3');
  let queries = 0;
  const waits = B.backups.waiting.bind(B.backups);
  B.backups.waiting = (...a) => (queries++, waits(...a));
  asked = [];
  await card(B, 'qk2');
  eq('#739 without a backup: no lock looked at, Drive asked as many times as with one', [texts(B.w.shown), B.w.notes.length, queries, asked.map((x) => x.split(' ')[0]), withBackup.length], [FILE, 0, 0, withBackup.map((x) => x.split(' ')[0]), 1]);
  await end(B, 'QK3');

  // Clicked while the start is still finding out / already opening it: as if the user had waited
  for (const when of ['finding', 'opening'] as const) {
    const [id, file] = when === 'finding' ? ['QK4', 'qk4'] : ['QK5', 'qk5'];
    await cutAfter(`${id}a`, file);
    const S = open(id);
    let go = () => undefined as void;
    const account = new Promise<void>((r) => (go = r));
    if (when === 'opening') slowDrive = account;
    const start = S.opener.restoreLast(() => (when === 'finding' ? account : Promise.resolve()));
    if (when === 'opening') await until(() => S.opener.starting?.id);
    const phase = S.opener.starting?.phase;
    const clicks = [card(S, file), card(S, file)];
    await wait(20);
    go();
    slowDrive = null;
    const r = await start;
    await Promise.all(clicks);
    await S.store.flush();
    eq(`#739 the card clicked while the start is ${when}: the same as waiting`, [phase, r.r, r.go, /Doplnil/.test(r.note ?? ''), texts(S.w.shown), (await queued(file)).length, (await S.backups.list()).length, S.w.notes.length], [when, true, true, true, WHOLE, 1, 0, 0]);
    await end(S, id);
  }
  {
    // … it turns out to be opening another one: the card's is opened, the other offered
    await cutAfter('QK6a', 'qk6');
    const other = JSON.stringify({ project: proj('Jiný', 'neuložený'), loc: { kind: 'memory' }, name: 'Jiný', dirty: true, guestPid: null, backupId: 'jiny', at: Date.now() + 1000, pending: false });
    ls.setItem(slotKey('jinyjiny'), other);
    const S = open('QK6');
    const start = S.opener.restoreLast();
    await card(S, 'qk6');
    const r = await start;
    eq('#739 … another one is being opened by the start: the card’s with its words, the other one offered', [r.r, texts(S.w.shown), S.w.notes.length, (await S.backups.list()).map((b) => b.title)], ['stale', WHOLE, 1, ['Jiný']]);
    await end(S, 'QK6');
    // Something else chosen while it is being found out: that one
    await cutAfter('QK7a', 'qk7');
    const T = open('QK7');
    let go = () => undefined as void;
    const t = T.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const first = card(T, 'qk7');
    await wait(5);
    const second = card(T, 'qk2');
    go();
    await Promise.all([t, first, second]);
    eq('#739 … another card clicked meanwhile: that one stays', [T.store.locKey, texts(T.w.shown)], ['drive:qk2', FILE]);
    await end(T, 'QK7');
  }
  {
    // Two of the same project: the newest, the other one stays
    await cutAfter('QL1', 'ql1');
    const [id] = waitingIds();
    const raw = JSON.parse(ls.getItem(slotKey(id))!) as BackupData;
    ls.setItem(slotKey('starsi11'), JSON.stringify({ ...raw, at: raw.at! - 5000, project: { ...(raw.project as Project), blocks: [{ id: 'q', type: 'action', text: 'starší' }] } }));
    const S = await ready('QL2');
    await card(S, 'ql1');
    eq('#739 two backups: the newest goes on, the older one waits on the start page', [texts(S.w.shown), (await S.backups.list()).map((b) => b.id)], [WHOLE, ['starsi11']]);
    await end(S, 'QL2');
  }
  {
    // A window that still runs has it
    await cutAfter('QL3', 'ql3');
    const [id] = waitingIds();
    const raw = ls.getItem(slotKey(id));
    let letGo = () => undefined as void;
    void hub.client('QL4').request(lockName.backup(id), {}, () => new Promise<void>((r) => (letGo = r)));
    await wait(5);
    const S = await ready('QL5');
    await card(S, 'ql3');
    eq('#739 the backup of a running window is never taken', [texts(S.w.shown), S.w.notes.length, ls.getItem(slotKey(id)) === raw], [FILE, 0, true]);
    letGo();
    await end(S, 'QL5');
    hub.crash('QL4');
  }
  {
    // Two windows open it at once
    await cutAfter('QL6', 'ql6');
    const X = await ready('QL7');
    const Y = await ready('QL8');
    await Promise.all([card(X, 'ql6'), card(Y, 'ql6')]);
    await X.store.flush();
    await Y.store.flush();
    const has = [X, Y].map((x) => texts(x.w.shown).filter((t) => t === 'poslední').length).sort();
    eq('#739 two windows at once: the words come back once, in the one that edits it', [has, (await queued('ql6')).length, [X, Y].find((x) => !x.store.readOnly)?.w.notes.map((n) => /Doplnil/.test(n.text))], [[0, 1], 1, [true]]);
    await end(X, 'QL7');
    await end(Y, 'QL8');
  }
  {
    // Changed elsewhere meanwhile: its version, told at once with the actions – once
    await cutAfter('QM1', 'qm1');
    const other = JSON.parse(drive.get('qm1')!) as Project;
    drive.set('qm1', JSON.stringify({ ...other, blocks: [...other.blocks, { id: 'z', type: 'action', text: 'odjinud' }], rev: { ...other.rev!, version: other.rev!.version + 1, updatedAt: Date.now() + 5, id: 'jinyjinyji.1', anc: { ...other.rev!.anc, jinyjinyji: 1 } } }));
    const S = await ready('QM2');
    await card(S, 'qm1');
    const b = S.w.notes[0]?.backup;
    eq('#739 changed elsewhere: that version, told at once', [texts(S.w.shown), kept(S), S.store.pending, (await S.backups.list()).map((x) => x.id === b?.id)], [[...FILE, 'odjinud'], [[true, true]], false, [true]]);
    S.backups.tell(b!.id, b!.at);
    await card(S, 'qm1');
    eq('#739 … told already: not again, still on the start page', [S.w.notes.length, (await S.backups.list()).length], [1, 1]);
    const r = await S.opener.restoreBackup(b!.id, { unsaved: true, at: b!.at });
    eq('#739 … „Otevřít zálohu“ opens it unsaved', [r.opened?.detached, texts(S.w.shown), S.store.loc.kind], ['differs', WHOLE, 'memory']);
    await end(S, 'QM2');
  }
  {
    // The changes got there after the window was gone: nothing is missing, nothing said
    await cutAfter('QM0', 'qm0');
    const Z = await ready('QM10', { account: 'uT', sent: true });
    await card(Z, 'qm0');
    eq('#739 its changes were sent meanwhile: nothing said, nothing put back', [texts(Z.w.shown), Z.w.notes.length, (await Z.backups.list()).length], [FILE, 0, 0]);
    await end(Z, 'QM10');
    // A shared one: its shared copy has them, never twice
    await cutAfter('QM3', 'qm3', { pid: 'pX' } as Project['share']);
    const S = await ready('QM4');
    await card(S, 'qm3');
    eq('#739 an own shared project: told, not put into it', [texts(S.w.shown), kept(S)], [FILE, [[true, true]]]);
    await end(S, 'QM4');
    // Edited by another window: read-only here
    await cutAfter('QM5', 'qm5');
    const holder = new ProjectLocks(hub.client('QM6'), bus.client('QM6'), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 });
    await holder.acquire('drive:qm5', 300);
    const R = await ready('QM7');
    const [idR] = waitingIds();
    let locked: unknown = 'nic';
    const lookR = R.backups.waiting.bind(R.backups);
    R.backups.waiting = async (...a) => {
      const t = await lookR(...a);
      locked = hub.holder(lockName.backup(idR)) ?? null;
      return t;
    };
    await card(R, 'qm5');
    eq('#739 edited in another window: read-only, told, the backup not taken from the one that may use it', [R.store.readOnly, texts(R.w.shown), kept(R), locked], [true, FILE, [[true, true]], null]);
    await end(R, 'QM7');
    hub.crash('QM6');
    // Written into while it is being looked for: never replaced
    await cutAfter('QM8', 'qm8');
    const T = await ready('QM9');
    const look = T.backups.waiting.bind(T.backups);
    T.backups.waiting = async (...a) => {
      const t = await look(...a);
      T.type('mezitím');
      return t;
    };
    await card(T, 'qm8');
    eq('#739 written into meanwhile: what is written stays, told', [texts(T.w.shown), kept(T)], [[...FILE, 'mezitím'], [[true, true]]]);
    await end(T, 'QM9');
  }
  {
    /** `act` runs while the backup is being looked for. */
    const during = (x: Win, act: () => unknown) => {
      const look = x.backups.waiting.bind(x.backups);
      x.backups.waiting = async (...a) => {
        const t = await look(...a);
        await act();
        return t;
      };
    };
    // Typed in place (as the editor does), a merge shown in place: never replaced
    for (const [id, file, act] of [
      ['QR1', 'qr1', (x: Win) => (x.w.shown.blocks.push({ id: 'i', type: 'action', text: 'mezitím' } as Block), x.writer.changed())],
      ['QR2', 'qr2', (x: Win) => (x.w.shown.blocks.push({ id: 'i', type: 'action', text: 'mezitím' } as Block), void (x.w.shown.rev = { ...x.w.shown.rev!, version: 99, id: 'jinyjinyji.9' }))],
    ] as const) {
      await cutAfter(`${id}a`, file);
      const S = await ready(id);
      during(S, () => act(S));
      await card(S, file);
      eq(`#739 ${id === 'QR1' ? 'written into' : 'merged'} in place meanwhile: that stays, the backup is told`, [texts(S.w.shown), kept(S)], [[...FILE, 'mezitím'], [[true, true]]]);
      await end(S, id);
    }
    // „Pokračovat“ (a second click, Escape) while it is being looked for: it isn't cancelled
    await cutAfter('QR3a', 'qr3');
    const S = await ready('QR3');
    const go: boolean[] = [];
    during(S, () => void go.push(S.opener.continueStart()));
    await card(S, 'qr3');
    eq('#739 „Pokračovat“ meanwhile: waited for', [go, texts(S.w.shown), S.opener.continueStart()], [[true], WHOLE, false]);
    await end(S, 'QR3');
    // Another card meanwhile: that one, the backup let go as it was
    await cutAfter('QR4a', 'qr4');
    const [id4] = waitingIds();
    const T = await ready('QR4');
    let next: Promise<void> | null = null;
    during(T, () => void (next ??= card(T, 'qk2')));
    await card(T, 'qr4');
    await next;
    eq('#739 another card meanwhile: that one, the backup stays', [T.store.locKey, texts(T.w.shown), T.w.notes.length, (await T.backups.list()).map((b) => b.id)], ['drive:qk2', FILE, 0, [id4]]);
    await end(T, 'QR4');
    // … one without a file, written into: backed up at once
    await cutAfter('QR6a', 'qr6');
    const W = await ready('QR6');
    let got: unknown = null;
    during(W, async () => {
      await W.opener.openChosen(async () => ({ path: null, name: 'b.fountain', content: 'INT. B - DEN\n\nJiný.\n' }));
      W.type('nové');
      W.writer.writeNow();
      got = texts(rawOf(W)?.project).at(-1);
    });
    await card(W, 'qr6');
    eq('#739 … another project written into meanwhile: in the backup at once', got, 'nové');
    await end(W, 'QR6');
    // Its unsent changes were discarded after it
    await cutAfter('QR5a', 'qr5');
    const D = await ready('QR5');
    D.store.droppedAt = async () => Date.now() + 10_000;
    await card(D, 'qr5');
    eq('#739 discarded by the user after the backup: not put back, told', [texts(D.w.shown), kept(D)], [FILE, [[true, true]]]);
    await end(D, 'QR5');
  }
  {
    // The project left for this one: its backup doesn't stay as unsaved
    await cutAfter('QS1', 'qs1');
    const S = await ready('QS2');
    drive.set('qs0', JSON.stringify(proj('Předchozí', 'text')));
    await card(S, 'qs0');
    S.type('napsané');
    await S.writer.write();
    await S.store.flush();
    await card(S, 'qs1');
    eq('#739 the project before it: saved, nothing of it on the start page', [texts(S.w.shown), (await S.backups.list()).map((b) => b.title)], [WHOLE, []]);
    await end(S, 'QS2');
    // Two cards one after another while the start finds out: the last one
    await cutAfter('QS3a', 'qs3');
    const [id] = waitingIds();
    const raw = JSON.parse(ls.getItem(slotKey(id))!) as BackupData;
    drive.set('qs4', drive.get('qs3')!);
    ls.setItem(slotKey('druhy111'), JSON.stringify({ ...raw, loc: { kind: 'drive', fileId: 'qs4', folderId: null }, at: raw.at! - 1000 }));
    const T = open('QS3');
    let go = () => undefined as void;
    const t = T.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const clicks = [card(T, 'qs4'), card(T, 'qs3')];
    await wait(5);
    go();
    const r = await t;
    await Promise.all(clicks);
    eq('#739 two cards one after another: the last one, opened by the start', [r.r, r.go, T.store.locKey, texts(T.w.shown)], [true, true, 'drive:qs3', WHOLE]);
    await end(T, 'QS3');
    // A project without a backup isn't waited for
    await cutAfter('QS5a', 'qs5');
    const U = open('QS5');
    const u = U.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    await card(U, 'qk2');
    eq('#739 no backup of it: opened while the start still finds out', [U.store.locKey, U.opener.starting], ['drive:qk2', null]);
    go();
    await u;
    await end(U, 'QS5');
  }
  {
    // Editing taken over from a window that ended
    await cutAfter('QU1', 'qu1');
    const holder = new ProjectLocks(hub.client('QU2'), bus.client('QU2'), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 });
    await holder.acquire('drive:qu1', 300);
    const S = await ready('QU3');
    await card(S, 'qu1');
    const before = [S.store.readOnly, texts(S.w.shown)];
    hub.crash('QU2');
    await S.store.takeOver();
    const msg = await S.opener.reloadTakenOver('qu1', 'qu1');
    eq('#739 editing taken over: the words the other window left come back', [before, msg, S.store.readOnly, texts(S.w.shown), S.w.notes.length], [[true, FILE], null, false, WHOLE, 2]);
    await end(S, 'QU3');
  }
  {
    // The old single key: a window without locks may still write it; later it is as any other
    for (const [id, ago] of [['QV1', 0], ['QV2', 3_600_000]] as const) {
      await cutAfter(`${id}a`, id.toLowerCase());
      const [w] = waitingIds();
      const raw = JSON.stringify({ ...(JSON.parse(ls.getItem(slotKey(w))!) as BackupData), at: Date.now() - ago });
      ls.removeItem(slotKey(w));
      ls.setItem(LEGACY_KEY, raw);
      const S = await ready(id);
      await card(S, id.toLowerCase());
      await S.backups.settled();
      eq(`#739 the old single key changed ${ago ? 'long ago: its words come back' : 'just now: left alone'}`, [texts(S.w.shown), ls.getItem(LEGACY_KEY) === raw], ago ? [WHOLE, false] : [FILE, true]);
      await end(S, id);
      ls.removeItem(LEGACY_KEY);
    }
    // Written by its window between being found and taken
    await cutAfter('QV3a', 'qv3');
    const [w] = waitingIds();
    const S = await ready('QV3');
    const take = S.backups.take.bind(S.backups);
    let tries = 0;
    S.backups.take = async (x) => {
      if (++tries === 1) return null; // held for a moment by another window
      ls.setItem(slotKey(w), JSON.stringify({ ...(JSON.parse(ls.getItem(slotKey(w))!) as BackupData), at: Date.now() + 60_000 }));
      return take(x);
    };
    await card(S, 'qv3');
    eq('#739 written meanwhile: not taken, though tried again', [tries, texts(S.w.shown), (await S.backups.list()).length], [2, FILE, 1]);
    await end(S, 'QV3');
    // Held only for a moment: tried again
    await cutAfter('QV4a', 'qv4');
    const T = await ready('QV4');
    const takeT = T.backups.take.bind(T.backups);
    let first = true;
    T.backups.take = async (x) => (first ? ((first = false), null) : takeT(x));
    await card(T, 'qv4');
    eq('#739 held for a moment by another window: tried again', texts(T.w.shown), WHOLE);
    await end(T, 'QV4');
    // A big project's content is in a row stored while the window was closing, later than the backup's own time
    for (const ro of [false, true]) {
      const n = ro ? '7' : '6';
      await cutAfter(`QV${n}a`, `qv${n}`);
      const [big] = waitingIds();
      const { project, ...place } = JSON.parse(ls.getItem(slotKey(big))!) as BackupData;
      const row = await bigBackups().put(`wbak:${Date.now().toString(36)}-${big}-`, JSON.stringify({ ...(project as Project), blocks: [...(project as Project).blocks, { id: 'uz', type: 'action', text: 'úplně poslední' }] }), { ...place, at: place.at! + 5000 }, Date.now());
      ls.setItem(slotKey(big), JSON.stringify({ project, ...place, next: [row] }));
      const holder = new ProjectLocks(hub.client(`QV${n}h`), bus.client(`QV${n}h`), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 });
      if (ro) await holder.acquire(`drive:qv${n}`, 300);
      const G = await ready(`QV${n}`);
      await card(G, `qv${n}`);
      if (!ro) eq('#739 the last state in a later row: it comes back', [texts(G.w.shown), G.w.notes.map((x) => /Doplnil jsem je/.test(x.text))], [[...WHOLE, 'úplně poslední'], [true]]);
      else {
        const b = G.w.notes[0]?.backup;
        G.backups.tell(b!.id, b!.at);
        const next = open(`QV${n}n`); // its start clears what is over
        await next.backups.start({ abandoned: false });
        await wait(20);
        eq('#739 … told once: a window started later knows', next.backups.isTold(b!.id, b!.at), true);
        hub.crash(`QV${n}n`);
        const r = await G.opener.restoreBackup(b!.id, { unsaved: true, at: b!.at });
        eq('#739 … read-only: told, and „Otevřít zálohu“ opens it', [kept(G), r.msg, texts(G.w.shown)], [[[true, true]], null, [...WHOLE, 'úplně poslední']]);
      }
      await end(G, `QV${n}`);
      hub.crash(`QV${n}h`);
    }
    // Its very last state is missing
    await cutAfter('QV5a', 'qv5');
    const [o] = waitingIds();
    ls.setItem(slotKey(o), JSON.stringify({ ...(JSON.parse(ls.getItem(slotKey(o))!) as BackupData), next: ['wbak:zzz-neni-abc'] }));
    const O = await ready('QV5');
    await card(O, 'qv5');
    eq('#739 the last state missing: what there is comes back, said until closed', [texts(O.w.shown), O.w.notes.map((n) => [/nestihly uložit celé/.test(n.text), n.stay])], [WHOLE, [[true, true]]]);
    await end(O, 'QV5');
  }
  {
    // The start gives way to another card while the backup of another closed tab is being looked for
    await cutAfter('QN6a', 'qn6');
    const [other] = waitingIds();
    const raw = JSON.parse(ls.getItem(slotKey(other))!) as BackupData;
    ls.setItem(slotKey('ulozeny1'), JSON.stringify({ ...raw, project: JSON.parse(drive.get('qn6')!), pending: false, at: raw.at! + 1000 }));
    ls.setItem(slotKey(other), JSON.stringify({ ...raw, pending: true }));
    const S = open('QN6');
    const startOf = S.backups.start.bind(S.backups);
    S.backups.start = async () => (await startOf({ abandoned: false }), S.backups.take('ulozeny1'));
    const look = S.backups.waiting.bind(S.backups);
    let next: Promise<void> | null = null;
    let over: unknown = null;
    S.backups.waiting = async (...a) => {
      const t = await look(...a);
      next ??= card(S, 'qk2');
      await next;
      S.type('hned');
      over = [S.opener.starting, S.writer.writeNow()];
      return t;
    };
    const r = await S.opener.restoreLast();
    await next;
    eq('#739 another card while the start looks for the words: that one, backed up at once, the start gives way', [r.r, S.store.locKey, texts(S.w.shown), over], ['stale', 'drive:qk2', [...FILE, 'hned'], [null, true]]);
    await end(S, 'QN6');
    // The window's own backup counts until its start has decided
    const O = await ready('QN7');
    await card(O, 'qk2');
    O.type('vlastní');
    O.writer.writeNow();
    eq('#739 the window’s own backup: only while its start decides', [O.backups.speaks('drive:qk2'), O.backups.speaks('drive:qk2', true)], [false, true]);
    await end(O, 'QN7');
    // The start opens another account's backup as a copy: the card is the file
    await cutAfter('QN8a', 'qn8');
    const [mine] = waitingIds();
    ls.setItem(slotKey(mine), JSON.stringify({ ...(JSON.parse(ls.getItem(slotKey(mine))!) as BackupData), uid: 'uZ' }));
    const T = open('QN8');
    let go = () => undefined as void;
    const t = T.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const click = card(T, 'qn8');
    await wait(5);
    go();
    await Promise.all([t, click]);
    eq('#739 the start would open another account’s copy: the card opens the file', [T.store.locKey, texts(T.w.shown), T.w.notes.length], ['drive:qn8', FILE, 0]);
    await end(T, 'QN8');
    // „Pokračovat“ chosen after a card: the start's project
    await cutAfter('QN9a', 'qn9');
    const P = open('QN9');
    ls.setItem(slotKey('jinyjiny'), JSON.stringify({ project: proj('Jiný', 'neuložený'), loc: { kind: 'memory' }, name: 'Jiný', dirty: true, guestPid: null, backupId: 'jiny', at: Date.now() + 1000, pending: false }));
    const p9 = P.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const c9 = card(P, 'qn9');
    P.opener.continueStart();
    await wait(5);
    go();
    const r9 = await p9;
    await c9;
    eq('#739 „Pokračovat“ after the card: the project of the start', [r9.r, r9.go, texts(P.w.shown)], [true, true, ['neuložený']]);
    await end(P, 'QN9');
    // … the start has nothing after all: the card
    await cutAfter('QN10a', 'qn10');
    const [ten] = waitingIds();
    const N = open('QN10');
    N.backups.tell(ten, (JSON.parse(ls.getItem(slotKey(ten))!) as BackupData).at!);
    const pn = N.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const cn = card(N, 'qn10');
    N.opener.continueStart();
    await wait(5);
    go();
    await Promise.all([pn, cn]);
    eq('#739 … with nothing to go on with, the card is opened', [N.store.locKey, texts(N.w.shown)], ['drive:qn10', WHOLE]);
    await end(N, 'QN10');
    // … a file opened from the menu after the card: the file
    await cutAfter('QN11a', 'qn11');
    const M = open('QN11');
    const pm = M.opener.restoreLast(() => new Promise<void>((x) => (go = x)));
    const cm = card(M, 'qn11');
    await wait(5);
    await M.opener.openChosen(async () => ({ path: null, name: 'z.fountain', content: 'INT. Z - DEN\n\nZ menu.\n' }));
    go();
    await Promise.all([pm, cm]);
    eq('#739 … a file opened from the menu after the card: that one', [M.store.loc.kind, texts(M.w.shown).at(-1)], ['memory', 'Z menu.']);
    await end(M, 'QN11');
  }
  {
    // Another account's backup of the same file: not a word, not touched
    await cutAfter('QN1', 'qn1');
    const [id] = waitingIds();
    const raw = JSON.stringify({ ...JSON.parse(ls.getItem(slotKey(id))!), uid: 'uZ' });
    ls.setItem(slotKey(id), raw);
    const S = await ready('QN2', { account: 'uT' });
    await card(S, 'qn1');
    eq('#739 another account’s backup: never shown nor used', [texts(S.w.shown), S.w.notes, ls.getItem(slotKey(id)) === raw], [FILE, [], true]);
    await end(S, 'QN2');
  }
  {
    // The same tab again with the project saved, another closed tab left the words
    await cutAfter('QN3', 'qn3');
    const [id] = waitingIds();
    const raw = ls.getItem(slotKey(id))!;
    ls.removeItem(slotKey(id));
    const session = new FakeStorage();
    const S = await ready('QN4', { session });
    await card(S, 'qn3');
    await S.writer.write();
    await end(S, 'QN4');
    ls.setItem(slotKey(id), raw);
    const T = open('QN5', { session });
    const r = await T.opener.restoreLast();
    eq('#739 the start opens a saved project: the words another closed tab left come back too', [r.r, texts(T.w.shown), /Doplnil/.test(r.note ?? ''), (await T.backups.list()).length], [true, WHOLE, true, 0]);
    await end(T, 'QN5');
  }
  {
    // A file on the device: always decided by the user (D-073)
    await clean();
    const g = window as unknown as { __TAURI_INTERNALS__?: unknown };
    g.__TAURI_INTERNALS__ = {
      invoke: async (cmd: string, a: { path?: string }) => {
        const p = String(a?.path ?? '').replace(/\\/g, '/');
        if (cmd === 'plugin:path|basename') return p.split('/').pop();
        if (cmd === 'plugin:path|dirname') return p.split('/').slice(0, -1).join('/');
        return { size: 10 };
      },
    };
    const file = { ...proj('Soubor', 'v souboru'), rev: { version: 1, updatedAt: 5, id: 'aaaaaaaaaa.1', anc: { aaaaaaaaaa: 1 } } } as Project;
    const put = (project: Project) => ls.setItem(slotKey('soubor11'), JSON.stringify({ project, loc: { kind: 'local', dir: 'C:/Film', file: 'film.aidraft.json' }, name: 'film', dirty: false, guestPid: null, backupId: 'soubor', at: 5000, pending: true }));
    put({ ...file, blocks: [...file.blocks, { id: 'n', type: 'action', text: 'jen v záloze' } as Block] });
    const local = async (id: string) => {
      const S = await ready(id);
      S.store.peekLocal = async () => JSON.stringify(file);
      S.store.localBase = async () => 'C:/Dokumenty/AIDraft';
      S.store.openLocal = async () => (S.store.set({ kind: 'local', dir: 'C:/Film', file: 'film.aidraft.json' }, 'film'), JSON.stringify(file));
      await S.opener.openPath('C:/Film/film.aidraft.json');
      return S;
    };
    const S = await local('QP1');
    eq('#739 a file: opened as it is, its backup told at once', [texts(S.w.shown), kept(S), S.w.notes[0]?.backup?.id], [['v souboru'], [[true, true]], 'soubor11']);
    S.writer.cancel();
    S.store.set({ kind: 'memory' }, 'konec');
    hub.crash('QP1');
    // … nothing more in it than the file has: nothing said, nothing left
    put(file);
    const T = await local('QP2');
    eq('#739 a file whose backup has nothing more: nothing said, nothing left behind', [T.w.notes, (await T.backups.list()).length], [[], 0]);
    T.writer.cancel();
    T.store.set({ kind: 'memory' }, 'konec');
    hub.crash('QP2');
    delete g.__TAURI_INTERNALS__;
  }
  {
    // A colleague's project: told once its shared version is shown, opened as a copy
    await clean();
    const put = (x: object = {}) => ls.setItem(slotKey('kolega11'), JSON.stringify({ project: proj('Kolegův', 'jejich', 'moje'), loc: { kind: 'memory' }, name: 'Kolegův', dirty: false, guestPid: 'pK', owner: 'uT', backupId: 'kolega', at: 7000, pending: false, unsent: true, ...x }));
    put();
    const S = await ready('QP3', { account: 'uT' });
    S.w.shown = proj('Kolegův', 'jejich');
    const n = await S.opener.sharedWaiting('pK');
    eq('#739 a colleague’s project: its changes that may not be sent are told', [n?.backup, /možná nestihly připravit/.test(n?.text ?? ''), await S.opener.sharedWaiting('pJ')], [{ id: 'kolega11', at: 7000 }, true, null]);
    // It got into the device's shared copy after all (#742)
    const d = new Y.Doc();
    d.getText('t').insert(0, 'moje');
    await putDoc({ key: 'y:uT:pK', state: Y.encodeStateAsUpdate(d) });
    put({ held: toHeld('pK', { sv: new Map([[d.clientID, 4]]), del: 0 }) });
    const there = await S.opener.sharedWaiting('pK');
    put({ held: toHeld('pK', { sv: new Map([[d.clientID, 5]]), del: 0 }) });
    eq('#742 … all of it is in the shared copy here: nothing; not all: told', [there, (await S.opener.sharedWaiting('pK'))?.backup?.id], [null, 'kolega11']);
    await db.docs.delete('y:uT:pK');
    put();
    // A newer one whose row says all is in the queue doesn't hide it
    const all = await bigBackups().put(`wbak:${Date.now().toString(36)}-kolega22-`, JSON.stringify(proj('Kolegův', 'vše')), { loc: { kind: 'memory' }, name: 'Kolegův', guestPid: 'pK', owner: 'uT', at: 9000, pending: false }, Date.now());
    ls.setItem(slotKey('kolega22'), JSON.stringify({ project: proj('Kolegův', 'dřív'), loc: { kind: 'memory' }, name: 'Kolegův', dirty: false, guestPid: 'pK', owner: 'uT', backupId: 'k2', at: 8000, pending: false, next: [all] }));
    eq('#739 … a newer one with nothing unsent doesn’t hide it', (await S.opener.sharedWaiting('pK'))?.backup?.id, 'kolega11');
    ls.removeItem(slotKey('kolega22'));
    S.w.shown = proj('Kolegův', 'jejich', 'moje');
    const same = await S.opener.sharedWaiting('pK');
    S.w.shown = proj('Kolegův', 'jejich');
    S.backups.tell('kolega11', 7000);
    eq('#739 … already in it, or told: nothing', [same, await S.opener.sharedWaiting('pK')], [null, null]);
    const r = await S.opener.restoreBackup('kolega11', { unsaved: true, at: 7000 });
    eq('#739 … opened as an unsaved copy, not joined', [r.opened?.detached, texts(S.w.shown), S.w.joins, S.w.dirty], ['differs', ['jejich', 'moje'], null, true]);
    S.writer.cancel();
    hub.crash('QP3');
    for (const x of [{ owner: 'uZ' }, { unsent: false }]) {
      await clean();
      put(x);
      const T = await ready(`P4${Object.keys(x)}`, { account: 'uT' });
      eq(`#739 … ${'owner' in x ? 'another account’s' : 'one whose changes are in the queue'}: nothing`, await T.opener.sharedWaiting('pK'), null);
      hub.crash(`P4${Object.keys(x)}`);
    }
    // Restored by another tab, nothing left unsent: joined again, so no advice to save it elsewhere – unless that fails
    const advice = 'Obnovena záloha. Projekt zatím není uložený – uložte ho přes Soubor → Uložit jako.';
    const start = async (id: string, account: string | null, x: object) => {
      await clean();
      put(x);
      setCurrentAccount(account);
      const T = open(id, account ? { account } : {});
      const s = await T.opener.restoreLast();
      const out = [s.r, texts(T.w.shown), T.w.joins, s.note, s.stay ?? false, s.tell ?? null, s.unjoined ?? null];
      T.writer.cancel();
      hub.crash(id);
      setCurrentAccount('uT');
      return out;
    };
    const both = ['jejich', 'moje'];
    const old = 'Úplně poslední změny v záloze chybí, zkontrolujte poslední úpravy.';
    eq('#739 a colleague’s project restored and joined again: nothing said, the advice only if joining fails', await start('QG1', 'uT', { unsent: false }), [true, both, 'pK', null, false, null, advice]);
    eq('#739 … its very last changes missing: only that', await start('QG2', 'uT', { unsent: false, next: ['wbak:zzz-neni-abc'] }), [true, both, 'pK', old, true, old, advice]);
    eq('#739 … not joined after all: the advice, beside what still waits to be said; saved meanwhile: no advice', [unjoinedNote(null, 'Rada.', false), unjoinedNote({ text: 'Chybí.', stay: true }, 'Rada.', false), unjoinedNote(null, 'Rada.', true), unjoinedNote({ text: 'Chybí.' }, 'Rada.', true)], [{ text: 'Rada.' }, { text: 'Rada. Chybí.', stay: true }, null, { text: 'Chybí.' }]);
    const { restoreMessage } = await import('../src/opening');
    eq('#819 the backup of a project with a file: how the window ended is not guessed either', restoreMessage({ info: { locKey: 'drive:x', title: 'Film' } } as never), 'Obnovena záloha projektu „Film“.');
    // The same tab again: said only when something is missing, so is the advice
    const sameTab = async (id: string, x: object) => {
      await clean();
      put({ unsent: false, ...x });
      const T = open(id, { account: 'uT' });
      const take = T.backups.start.bind(T.backups);
      T.backups.start = async (...a) => {
        const t = await take(...a);
        return t && { ...t, own: true, adopt: () => t.adopt(), abandon: () => t.abandon(), opening: () => t.opening?.() };
      };
      const s = await T.opener.restoreLast();
      T.writer.cancel();
      hub.crash(id);
      return [s.r, s.note, s.unjoined ?? null];
    };
    eq('#739 … the same tab again', [await sameTab('QG5', {}), await sameTab('QG6', { next: ['wbak:zzz-neni-abc'] })], [[true, null, null], [true, old, advice]]);
    eq('#739 … nobody signed in to join it: the advice', await start('QG3', null, { unsent: false, owner: null }), [true, both, 'pK', advice, false, null, null]);
    eq('#739 … not joined to any sharing: said, with the advice (#767)', await start('QG4', 'uT', { unsent: false, guestPid: null }), [true, both, null, `Obnovena záloha. ${UNJOINED}`, true, null, null]);
  }
  await clean();
}

// ==================================================================== a big project: a database that drops what is not finished (#759)
{
  const BIG = 'x'.repeat(5.4 * 1024 * 1024);
  const real = bigBackups();
  /** Rows asked for in the last step: finished only by `finish`, dropped when the page ends. */
  const page = (o: { slow?: boolean } = {}) => {
    const asked: { row: { key: string; content: string; info: unknown }; done: (ok: boolean) => void }[] = [];
    let over = false;
    const big: BigStore = {
      ...real,
      put: async (p, c, i, n, s) => (over ? null : o.slow ? new Promise(() => undefined) : real.put(p, c, i, n, s)),
      putNow: (p, c, i) => {
        const key = `${p}${Math.random().toString(36).slice(2, 10)}`;
        return { key, stored: new Promise((done) => asked.push({ row: { key, content: c, info: i }, done })) };
      },
      remove: async (k) => (over ? undefined : real.remove(k)),
    };
    return {
      big,
      asked,
      async finish() {
        for (const a of asked.splice(0)) {
          await db.docs.put({ ...a.row, updatedAt: Date.now() });
          a.done(true);
        }
        await wait(5);
      },
      /** The browser takes back what isn't finished – and the ending page hears it. */
      end() {
        over = true;
        for (const a of asked.splice(0)) a.done(false);
      },
    };
  };
  const wipe = async () => {
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    await db.docs.clear();
    await db.sync_queue.clear();
    drive.clear();
    for (const x of done.splice(0)) free(x);
    if (process.memoryUsage().heapUsed > 1.5e9) console.log(`     (memory: ${Math.round(process.memoryUsage().heapUsed / 1e6)} MB)`);
  };
  /** Windows that ended let go of their 5 MB contents. */
  const done: Win[] = [];
  const free = (x: Win) => {
    x.w.shown = newProject();
    x.timers.clear();
    x.writer.held = null;
    (x.backups as unknown as { sure: unknown }).sure = null;
    saved.delete(x);
  };
  /** A tab with the file open and its spare row stored. */
  const saved = new WeakMap<Win, { key: string }[]>();
  const begin = async (id: string, file: string, o: { account?: string; page?: ReturnType<typeof page>; session?: FakeStorage } = {}) => {
    const P = o.page ?? page();
    const session = o.session ?? new FakeStorage();
    const W = open(id, { big: P.big, sudden: true, session, ...(o.account ? { account: o.account } : {}) });
    await W.onDrive(file, proj(`Velký ${file}`, 'původní', BIG));
    // Saved once by this version: its saves are told apart
    W.store.changed();
    await W.store.flush();
    const sent = (await queued(file))[0].payload as string;
    drive.set(file, sent);
    await putDoc({ key: driveBaseKey('uT', file), content: sent, version: String(sent.length) });
    await db.sync_queue.clear();
    await W.writer.write();
    await W.backups.settled();
    saved.set(W, (await db.docs.toArray()).filter((d) => !d.key.startsWith('wbak:')));
    return { W, P, session };
  };
  /** The tab ends in this very step: its own save never got anywhere, unfinished rows are gone. */
  const kill = async (W: Win, P: ReturnType<typeof page>, id: string) => {
    const at = ls.snapshot();
    // (Its own save, let go on by the waiting of this test, is not on the device.)
    const now = await db.docs.toArray();
    const docs = [...now.filter((d) => d.key.startsWith('wbak:')), ...(saved.get(W) ?? now.filter((d) => !d.key.startsWith('wbak:')))];
    P.end();
    await cut(W, id, { ls: at, docs });
    done.push(W);
  };
  const BEFORE = ['původní', 'velký'];

  // Whenever it is closed: at once, after the usual write, saved already
  for (const [n, ms, end] of [['hned', 0, false], ['za chvíli', 700, false], ['po zápisu zálohy', 1600, false], ['zavřená', 0, true]] as const) {
    await wipe();
    const id = `ZA${ms}${end ? 'z' : ''}`;
    const { W, P, session } = await begin(id, `z${id.toLowerCase()}`);
    const place = rawOf(W)!;
    W.type('SLOVO');
    if (ms) await W.go(ms);
    await W.backups.settled();
    const ask = W.leave();
    const raw = rawOf(W)!;
    const size = ls.getItem(slotKey(W.backups.id!))!.length;
    await kill(W, P, id);
    const N = open(`${id}n`, { sudden: true, ...(end ? {} : { session }) });
    const r = await N.opener.restoreLast();
    eq(`#759 big, ${n}: the word survives whatever the database drops, no question`, [place.big, typeof place.from, ask, typeof raw.big, size < 2000, r.r, texts(N.w.shown), N.store.locKey, end === /Doplnil jsem je/.test(r.note ?? ''), r.stay ?? false], [null, 'string', false, 'string', true, true, [BEFORE[0], BEFORE[1], 'SLOVO'], W.store.locKey ?? `drive:z${id.toLowerCase()}`, true, false]);
    await N.store.flush();
    eq(`#759 … ${n}: and is saved, once`, texts(JSON.parse((await queued(`z${id.toLowerCase()}`))[0]?.payload as string ?? '{}')), [...BEFORE, 'SLOVO']);
    N.writer.cancel();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${id}n`);
  }

  // Loaded again and again, each time right after a word
  {
    await wipe();
    let { W, P, session } = await begin('ZB0', 'zb');
    const said: string[] = [];
    for (let i = 1; i <= 4; i++) {
      W.type(`slovo ${i}`);
      W.leave();
      await kill(W, P, `ZB${i - 1}`);
      P = page();
      W = open(`ZB${i}`, { big: P.big, sudden: true, session });
      const r = await W.opener.restoreLast();
      if (r.note) said.push(r.note);
    }
    eq('#759 four reloads in a row, each right after a word: all four are there, nothing to say', [texts(W.w.shown), said], [[...BEFORE, 'slovo 1', 'slovo 2', 'slovo 3', 'slovo 4'], []]);
    // The page stays after all (hidden, shown again): the row takes over
    W.type('dál');
    W.hide();
    const during = rawOf(W)!;
    await P.finish();
    const after = rawOf(W)!;
    eq('#759 the tab goes on: the new row alone is named once it is stored, the one before is gone', [!!during.patch, during.next?.length, after.big === during.next?.[0], after.patch, after.next, await until(async () => (await rows()).length === 1)], [true, 1, true, undefined, undefined, true]);
    W.type('a ještě');
    W.leave();
    await kill(W, P, 'ZB4');
    const N = open('ZB5', { sudden: true, session });
    await N.opener.restoreLast();
    eq('#759 … and what follows is told from it', texts(N.w.shown).slice(-2), ['dál', 'a ještě']);
    N.writer.cancel();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZB5');
  }

  // Two tabs with two big projects
  {
    await wipe();
    const a = await begin('ZC1', 'zc1');
    const b = await begin('ZC2', 'zc2');
    a.W.type('první karta');
    b.W.type('druhá karta');
    a.W.leave();
    b.W.leave();
    await kill(b.W, b.P, 'ZC2');
    a.P.end();
    a.W.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZC1');
    const A = open('ZC3', { sudden: true, session: a.session });
    const B = open('ZC4', { sudden: true, session: b.session });
    await A.opener.restoreLast();
    await B.opener.restoreLast();
    eq('#759 two tabs: each its own word', [texts(A.w.shown).at(-1), texts(B.w.shown).at(-1)], ['první karta', 'druhá karta']);
    for (const [x, id] of [[A, 'ZC3'], [B, 'ZC4']] as const) {
      x.writer.cancel();
      x.store.set({ kind: 'memory' }, 'konec');
      hub.crash(id);
    }
  }

  // No room for the changes: the last sure state, and it is said – with some room, then with none at all
  for (const [n, room] of [['no room for the changes', 400], ['not a character of room', 0]] as const) {
    for (const got of [false, true]) {
      await wipe();
      const id = `ZD${room}${got}`;
      const file = id.toLowerCase();
      const { W, P, session } = await begin(id, file);
      W.type('d'.repeat(5000));
      ls.limit = Object.entries(ls.snapshot()).reduce((s, [k, v]) => s + k.length + v.length, 0) + room;
      const ask = W.leave();
      const row = P.asked[0]?.row;
      if (got) await db.docs.put({ ...row, updatedAt: Date.now() });
      await kill(W, P, id);
      ls.limit = null;
      const N = open(`${id}n`, { sudden: true, session });
      const r = await N.opener.restoreLast();
      eq(`#759 ${n}, ${got ? 'the row got there: whole' : 'nor the row: said until closed'}`, [ask, texts(N.w.shown).length, /Záloha změn, které se před ukončením ještě neuložily, chybí/.test(r.note ?? ''), r.stay ?? false], [true, got ? 3 : 2, !got, !got]);
      N.writer.cancel();
      await N.writer.write();
      N.store.set({ kind: 'memory' }, 'konec');
      hub.crash(`${id}n`);
      // Loaded again before anybody could see it (the Projects page is shown first): said then; seen: no more
      const M = open(`${id}m`, { sudden: true, session });
      const again = (await M.opener.restoreLast()).note;
      M.backups.untold(M.opener.placeKey, null);
      M.writer.cancel();
      M.store.set({ kind: 'memory' }, 'konec');
      hub.crash(`${id}m`);
      const O = open(`${id}o`, { sudden: true, session });
      eq(`#759 … ${n}, ${got ? 'nothing to say' : 'loaded again before it was seen: said again, then no more'}`, [again === r.note, (await O.opener.restoreLast()).note], [true, null]);
      O.writer.cancel();
      O.store.set({ kind: 'memory' }, 'konec');
      hub.crash(`${id}o`);
    }
  }
  {
    // … over unsaved work in a row: that work, known to be older
    await wipe();
    const { W, P, session } = await begin('ZE', 'ze');
    W.type('zapsané');
    await W.writer.write();
    const had = rawOf(W)!;
    W.type('e'.repeat(5000));
    ls.limit = Object.entries(ls.snapshot()).reduce((s, [k, v]) => s + k.length + v.length, 0);
    W.leave();
    await kill(W, P, 'ZE');
    ls.limit = null;
    // No sweep takes the row that isn't named
    const id = Object.keys(ls.snapshot()).find((k) => k.startsWith(`${LEGACY_KEY}:`))!.slice(LEGACY_KEY.length + 1);
    const nameless = `wbak:${Date.now().toString(36)}-${id}-nikdo`;
    await db.docs.put({ key: nameless, content: '{}', updatedAt: 1 });
    const late = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: hub.client('ZE3'), newId: () => 'ze3', big: real, now: () => Date.now() + 3 * 3600_000 });
    await (late as unknown as { sweep(): Promise<void> }).sweep();
    const there = (await rows()).includes(nameless);
    await db.docs.delete(nameless);
    const N = open('ZE2', { sudden: true, session });
    const r = await N.opener.restoreLast();
    eq('#759 not a character of room over unsaved work: that work, said to lack the last changes', [typeof had.big, there, texts(N.w.shown), /nestihly uložit celé/.test(r.note ?? ''), r.stay], ['string', true, [...BEFORE, 'zapsané'], true, true]);
    N.writer.cancel();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZE2');
  }

  /** The next window over what the device holds now. */
  const next = async (id: string, session?: FakeStorage) => {
    const N = open(id, { sudden: true, ...(session ? { session } : {}) });
    const r = await N.opener.restoreLast();
    return { N, r };
  };
  const over = async (N: Win, id: string) => {
    N.writer.cancel();
    await N.backups.settled();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash(id);
    done.push(N);
  };
  const used = () => Object.entries(ls.snapshot()).reduce((s, [k, v]) => s + k.length + v.length, 0);
  /** Without a sure row (just opened). */
  const bare = async (id: string, file: string) => {
    const x = await begin(id, file);
    const b = x.W.backups as unknown as { sure: unknown };
    b.sure = null;
    return x;
  };

  {
    // No sure row yet and the asked one got there: work to be offered, never cleared as a saved project's backup
    await wipe();
    const { W, P } = await bare('ZK', 'zk');
    const id = W.backups.id!;
    W.type('SLOVO');
    W.leave();
    await db.docs.put({ ...P.asked[0].row, updatedAt: Date.now() });
    await kill(W, P, 'ZK');
    const other = JSON.parse(drive.get('zk')!) as Project;
    drive.set('zk', JSON.stringify({ ...other, blocks: [...other.blocks, { id: 'z', type: 'action', text: 'odjinud' }], rev: { ...other.rev!, version: other.rev!.version + 1, updatedAt: Date.now() + 5, id: 'jinyjinyji.1', anc: { ...other.rev!.anc, jinyjinyji: 1 } } }));
    const { N, r } = await next('ZK2');
    await N.writer.write();
    await N.backups.cleanup();
    const list = await N.backups.list();
    eq('#759 only a row asked for: offered as unsaved work, kept', [!!r.kept, list.map((b) => [b.id, b.unsaved, b.place]), texts((await N.backups.readFull(id))?.project).at(-1)], [true, [[id, true, undefined]], 'SLOVO']);
    await over(N, 'ZK2');

    // Hidden, shown again, another word and closed: the first row got there, the second not
    await wipe();
    const B = await bare('ZL', 'zl');
    B.W.type('první');
    B.W.hide();
    B.W.type('druhé');
    B.W.leave();
    await db.docs.put({ ...B.P.asked[0].row, updatedAt: Date.now() });
    await kill(B.W, B.P, 'ZL');
    const L = await next('ZL2', B.session);
    eq('#759 two asked for, only the first got there: it is used, said to lack the last changes', [texts(L.N.w.shown).at(-1), /nestihly uložit celé/.test(L.r.note ?? ''), L.r.stay], ['první', true, true]);
    await over(L.N, 'ZL2');
  }
  {
    // Changes that fit, then ones that don't: the former are not the last state
    await wipe();
    const { W, P, session } = await begin('ZM', 'zm');
    W.type('první');
    W.hide();
    ls.limit = used() + 300;
    W.type('m'.repeat(5000));
    W.leave();
    const raw = rawOf(W)!;
    await kill(W, P, 'ZM');
    ls.limit = null;
    const { N, r } = await next('ZM2', session);
    eq('#759 the later changes don’t fit: the earlier ones, said to lack the last', [!!raw.patch, raw.next?.length, texts(N.w.shown).at(-1), /nestihly uložit celé/.test(r.note ?? ''), r.stay], [true, 2, 'první', true, true]);
    await over(N, 'ZM2');
  }
  {
    // Not a character of room; the user stays on the question for a moment, the row gets there: nothing more is needed
    await wipe();
    const { W, P, session } = await bare('ZW', 'zw');
    // (Closed before its spare row was there.)
    const spare = rawOf(W)!.from;
    const place = ls.getItem(slotKey(W.backups.id!))!.replace(/"from":"[^"]+",/, '');
    ls.setItem(slotKey(W.backups.id!), place);
    (W.backups as unknown as { last: string }).last = place;
    ls.limit = used();
    W.type('SLOVO');
    const ask = W.leave();
    await P.finish();
    const again = !W.writer.writeNow() || W.leave();
    const asked = P.asked.length;
    // More of it: the row before stays until the new one is there, then goes
    W.type('a dál');
    W.hide();
    const both = (await rows()).filter((k) => k !== spare).length;
    await P.finish();
    const one = await until(async () => (await rows()).filter((k) => k !== spare).length === 1);
    eq('#759 … and again: only the last row is kept', [both, one], [1, true]);
    const named = !!rawOf(W)!.big;
    await kill(W, P, 'ZW');
    ls.limit = null;
    const { N, r } = await next('ZW2', session);
    eq('#759 no room for the name, the row got there before the page went: whole', [ask, again, asked, named, texts(N.w.shown).at(-1), r.stay ?? false], [true, false, 0, false, 'a dál', false]);
    // The message of one project never removes another's kept in the tab
    ls.limit = used();
    N.backups.untold('a', 'chybí a'.repeat(9));
    ls.limit = null;
    N.backups.untold('b', 'chybí b');
    eq('#759 a message kept in the tab stays beside another project’s', [N.backups.stillUntold('a')?.slice(0, 7), N.backups.stillUntold('b')], ['chybí a', 'chybí b']);
    await over(N, 'ZW2');
  }
  // … and there is room again: the row without a name goes once the next content is stored, by either way
  for (const usual of [false, true]) {
    await wipe();
    const id = usual ? 'ZYb' : 'ZYa';
    const { W, P } = await bare(id, id.toLowerCase());
    const spare = rawOf(W)!.from;
    const place = ls.getItem(slotKey(W.backups.id!))!.replace(/"from":"[^"]+",/, '');
    ls.setItem(slotKey(W.backups.id!), place);
    (W.backups as unknown as { last: string }).last = place;
    ls.limit = used();
    W.type('bez místa');
    W.hide();
    await P.finish();
    const lone = (await rows()).filter((k) => k !== spare);
    ls.limit = null;
    W.type('dál');
    if (usual) await W.writer.write();
    else {
      W.hide();
      await P.finish();
    }
    const left = async () => (await rows()).filter((k) => k !== spare);
    eq(`#759 room again (${usual ? 'the usual write' : 'hidden'}): the row without a name goes`, [lone.length, await until(async () => (await left()).length === 1), (await left())[0] === rawOf(W)!.big, (await left())[0] !== lone[0]], [1, true, true, true]);
    await kill(W, P, id);
  }
  {
    // Not a character of room, twice: only the row of the last moment is the last state
    await wipe();
    const { W, P, session } = await begin('ZN', 'zn');
    ls.limit = used();
    W.type('n'.repeat(3000));
    W.hide();
    await wait(5);
    W.type('o'.repeat(3000));
    W.leave();
    await db.docs.put({ ...P.asked[0].row, updatedAt: Date.now() });
    await kill(W, P, 'ZN');
    // … and there is still no room when it is opened: it is said also when the page is loaded again before it was seen
    const { N, r } = await next('ZN2', session);
    const text = r.note;
    N.writer.cancel();
    await N.writer.write();
    await over(N, 'ZN2');
    const again = await next('ZN3', session);
    // Opened by its card instead of „Pokračovat“
    await again.N.opener.openDrive({ id: 'zn', name: 'zn.aidraft.json' });
    const notes = again.N.w.notes.map((n) => [n.text === text, n.stay]);
    await over(again.N, 'ZN3');
    ls.limit = null;
    const last = await next('ZN4', session);
    eq('#759 an earlier row is never taken for the last one; said until it is seen, by the card too', [/Záloha změn, které se před ukončením ještě neuložily, chybí/.test(text ?? ''), again.r.note === text, notes, last.r.note], [true, true, [[true, true]], null]);
    await over(last.N, 'ZN4');
  }
  {
    // Unsaved work in a row, another word, closed; a project without a file; without Web Locks
    await wipe();
    const { W, P, session } = await begin('ZO', 'zo');
    W.type('zapsané');
    await W.writer.write();
    W.type('navíc');
    const ask = W.leave();
    const raw = rawOf(W)!;
    await kill(W, P, 'ZO');
    const { N } = await next('ZO2', session);
    eq('#759 told from the row of the last usual write', [ask, !!raw.patch, texts(N.w.shown).slice(-2)], [false, true, ['zapsané', 'navíc']]);
    await over(N, 'ZO2');
    for (const noLocks of [false, true]) {
      await wipe();
      const id = `ZP${noLocks}`;
      const Q = page();
      const tab = new FakeStorage();
      const F = open(id, { big: Q.big, sudden: true, session: tab, noLocks });
      await F.backups.start({ abandoned: false });
      F.writer.projectLoaded();
      F.w.shown = proj('Bez souboru', 'původní', BIG);
      F.type('první');
      await F.writer.write();
      F.type('druhé');
      F.leave();
      await kill(F, Q, id);
      const R = open(`${id}n`, { sudden: true, session: tab, noLocks });
      const r = await R.opener.restoreLast();
      eq(`#759 a project without a file${noLocks ? ', without Web Locks' : ''}`, [r.r, texts(R.w.shown)], [true, [...BEFORE, 'první', 'druhé']]);
      await over(R, `${id}n`);
    }
  }
  {
    // The ending page hears that its row was dropped: the backup goes on saying what is missing
    await wipe();
    const { W, P } = await bare('ZQ', 'zq');
    W.type('SLOVO');
    W.leave();
    const raw = ls.getItem(slotKey(W.backups.id!));
    P.end();
    await wait(5);
    eq('#759 the row was dropped: the backup doesn’t go back to „saved“', [ls.getItem(slotKey(W.backups.id!)) === raw, W.backups.speaks('drive:zq', true)], [true, true]);
    await kill(W, P, 'ZQ');
    // What the row took over is what the next changes are told from: a paragraph put before another one, then that one changed
    await wipe();
    const x = await begin('ZR', 'zr');
    x.W.type('konec');
    const [first, ...others] = x.W.w.shown.blocks;
    x.W.w.shown = { ...x.W.w.shown, blocks: [first, { id: 'novy', type: 'action', text: 'vložený' } as Block, ...others] };
    x.W.hide();
    x.W.w.shown.blocks[1].text = 'vložený a změněný';
    await x.P.finish();
    x.W.type('poslední');
    x.W.leave();
    await kill(x.W, x.P, 'ZR');
    const { N } = await next('ZR2', x.session);
    eq('#759 the next changes are told from what the row holds', texts(N.w.shown), ['původní', 'vložený a změněný', 'velký', 'konec', 'poslední']);
    await over(N, 'ZR2');
    // No sweep takes the spare row; a database without room is asked once
    await wipe();
    const y = await begin('ZS', 'zs');
    const late = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: hub.client('ZS3'), newId: () => 'zs3', big: real, now: () => Date.now() + 3 * 3600_000 });
    await (late as unknown as { sweep(): Promise<void> }).sweep();
    eq('#759 the spare row is never swept away', (await rows()).includes(rawOf(y.W)!.from!), true);
    const from = rawOf(y.W)!.from!;
    await kill(y.W, y.P, 'ZS');
    await until(async () => !(await hub.client('ZS4').query()).held?.length, 500);
    const later = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: hub.client('ZS4'), newId: () => 'zs4', big: real, now: () => Date.now() + 3 * 3600_000 });
    await (later as unknown as { sweep(): Promise<void> }).sweep();
    eq('#759 … it goes once its window ended', [Object.values(ls.snapshot()).some((v) => v.includes(from)), (await rows()).includes(from)], [true, false]);
    await wipe();
    let asks = 0;
    const T = open('ZT', { big: { ...real, put: async (_p, _c, _i, _n, spare) => (spare && asks++, null) }, sudden: true });
    await T.onDrive('zt', proj('Velký zt', 'původní', BIG));
    for (let i = 0; i < 3; i++) {
      await T.writer.write();
      await T.backups.settled();
    }
    eq('#759 no room for a spare row: asked for once', asks, 1);
    await over(T, 'ZT');
    // A closing of a big project with thousands of paragraphs
    await wipe();
    const z = await begin('ZU', 'zu');
    z.W.w.shown = { ...z.W.w.shown, blocks: [...z.W.w.shown.blocks, ...Array.from({ length: 5000 }, (_, i) => ({ id: `m${i}`, type: 'action', text: `odstavec ${i} `.repeat(10) }) as Block)] };
    z.W.type('tolik');
    await z.W.writer.write();
    z.W.type('SLOVO');
    const t0 = cpuMs();
    z.W.leave();
    const took = cpuMs() - t0;
    console.log(`     (closing: ${Math.round(took)} ms)`);
    eq('#759 closing a big project is quick', took < 1500, true);
    await kill(z.W, z.P, 'ZU');
  }

  // The changes belong to one row only
  {
    await wipe();
    const { W, P } = await begin('ZF', 'zf');
    W.type('SLOVO');
    W.leave();
    const id = W.backups.id!;
    const raw = rawOf(W)!;
    const whole = await W.backups.readFull(id);
    const row = (await db.docs.get(raw.big!))!;
    await db.docs.delete(raw.big!);
    const gone = await W.backups.readFull(id);
    // Another row of the same backup, stored later: its own content, never with the changes
    const other = `wbak:${(Date.now() + 1000).toString(36)}-${id}-jiny`;
    await db.docs.put({ ...row, key: other, content: JSON.stringify(proj('Velký zf', 'jiné')), info: { loc: raw.loc, uid: raw.uid, name: raw.name, pending: true, at: raw.at } });
    const another = await W.backups.readFull(id);
    await db.docs.delete(other);
    // Its content is not the one the changes are of
    await db.docs.put({ ...row, content: '{"meta":{"title":"Velký zf"},"blocks":7}' });
    const odd = await W.backups.readFull(id);
    eq('#759 the changes go into their row only', [texts(whole?.project).at(-1), whole?.older, gone?.missing, texts(another?.project), another?.older, (odd?.project as { blocks?: unknown }).blocks, odd?.older], ['SLOVO', undefined, 'gone', ['jiné'], true, 7, true]);
    await kill(W, P, 'ZF');
  }

  // Written and taken back: nothing is missing, whether the row got there or not
  for (const saved of [false, true]) {
    await wipe();
    const id = saved ? 'ZVb' : 'ZVa';
    const { W, P, session } = await begin(id, id.toLowerCase());
    if (saved) {
      W.type('zapsané');
      await W.writer.write();
      await W.backups.settled();
    }
    const was = W.w.shown;
    W.type('a zase smazané');
    W.w.shown = was;
    W.store.changed();
    W.writer.changed();
    const ask = W.leave();
    const raw = rawOf(W)!;
    await kill(W, P, id);
    const N = open(`${id}n`, { sudden: true, session });
    const r = await N.opener.restoreLast();
    eq(`#759 written and taken back${saved ? ' after the usual write' : ''}: nothing is missing, nothing said`, [ask, Object.keys((raw.patch as [1, object] | undefined)?.[1] ?? { chybí: 1 }), raw.next?.length, r.note, r.stay ?? false, texts(N.w.shown).at(-1)], [false, saved ? ['blocks', 'rev'] : ['rev'], 1, null, false, saved ? 'zapsané' : 'velký']);
    await over(N, `${id}n`);
  }

  // Its row isn't there (a version before this one named it too soon, a cleared database): said at every start
  for (const old of [false, true])
    for (const same of [true, false]) {
      await wipe();
      const id = `ZX${old ? 'o' : 'n'}${same ? 's' : 't'}`;
      const { W, P, session } = await begin(id, id.toLowerCase());
      W.type('SLOVO');
      W.leave();
      const raw = rawOf(W)!;
      if (old) {
        const { patch: _p, next: _n, big, ...rest } = raw;
        ls.setItem(slotKey(W.backups.id!), JSON.stringify({ big, ...rest }));
      }
      for (const k of await rows()) await db.docs.delete(k);
      await kill(W, P, id);
      const said: (string | null)[] = [];
      for (let i = 0; i < 3; i++) {
        const { N, r } = await next(`${id}${i}`, same ? session : i ? session : undefined);
        said.push(r.note);
        if (i === 1) N.backups.untold(N.opener.placeKey, null); // seen
        N.writer.cancel();
        await N.writer.write(); // (the backup is this window's now)
        await over(N, `${id}${i}`);
      }
      eq(`#759 its row isn’t there (${old ? 'an earlier version, ' : ''}${same ? 'the same tab' : 'a new one'}): said until it is seen`, said.map((s) => /Záloha změn, které se před ukončením ještě neuložily, chybí/.test(s ?? '')), [true, true, false]);
    }

  // Another account, another project: never told from a row of the one before
  {
    await wipe();
    const { W, P } = await begin('ZG', 'zg', { account: 'uT' });
    const mine = rawOf(W)!;
    const data = (x: object) => ({ project: W.w.shown, loc: mine.loc, name: 'x', dirty: false, guestPid: null, uid: 'uT', backupId: 'b', at: Date.now(), pending: true, ...x }) as BackupData;
    const raws: unknown[] = [];
    const before = ls.getItem(slotKey(W.backups.id!))!;
    for (const x of [{ uid: 'uJ' }, { loc: { kind: 'drive', fileId: 'jiny' } }, { loc: { kind: 'memory' }, uid: undefined, owner: 'uJ', guestPid: 'pJ' }, {}]) {
      const r = W.backups.writeNow(data(x)).r;
      const raw = rawOf(W)!;
      raws.push([r, !!raw.patch || raw.big === mine.from || raw.from === mine.from]);
      ls.setItem(slotKey(W.backups.id!), before);
      Object.assign(W.backups as unknown as { last: string; sure: unknown }, { last: before });
      if (raws.length === 1) eq('#759 (the row before is still there)', (await rows()).includes(mine.from!), true);
      (W.backups as unknown as { sure: unknown }).sure = { row: mine.from, whose: JSON.stringify([`drive:zg`, 'uT', null, null]), snap: JSON.parse((await db.docs.get(mine.from!))!.content!) };
    }
    eq('#759 another account’s, another project’s changes are never told from it', raws, [['storing', false], ['storing', false], ['storing', false], ['ok', true]]);
    await kill(W, P, 'ZG');
  }

  // A spare row costs an opening nothing and never makes room for itself; the desktop app has none
  {
    await wipe();
    const slow = page({ slow: true });
    const S = open('ZH', { big: slow.big, sudden: true });
    await S.backups.start({ abandoned: false });
    drive.set('zh', JSON.stringify(proj('Velký zh', 'původní', BIG)));
    await S.opener.openDrive({ id: 'zh', name: 'zh.aidraft.json' });
    const wrote = await Promise.race([S.backups.write({ project: S.w.shown, loc: S.store.loc, name: 'zh', dirty: false, pending: false, backupId: 'b', at: 1 }), wait(300).then(() => 'čeká')]);
    eq('#759 the backup of a saved project doesn’t wait for its spare row', wrote, 'ok');
    S.type('hned po otevření');
    const ask = S.leave();
    const raw = rawOf(S)!;
    eq('#759 … closed before it is there: asked, and the backup says that something is missing', [ask, raw.big, raw.pending, raw.next?.length], [true, null, true, 1]);
    S.writer.cancel();
    S.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZH');
    await wipe();
    const D = open('ZI');
    await D.onDrive('zi', proj('Velký zi', 'původní', BIG));
    await D.backups.settled();
    D.backups.untold('m', 'chybí');
    eq('#759 the desktop app: no message kept', [D.backups.stillUntold('m'), ls.getItem('aidraft.untold')], [null, null]);
    eq('#759 the desktop app: only its place, as before', [rawOf(D)?.big, rawOf(D)?.from, (await rows()).length], [null, undefined, 0]);
    D.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZI');
    // Ready soon after opening, not after the usual wait
    const Q = open('ZJ', { sudden: true });
    await Q.backups.start({ abandoned: false });
    drive.set('zj', JSON.stringify(proj('Velký zj', 'původní', BIG)));
    await Q.opener.openDrive({ id: 'zj', name: 'zj.aidraft.json' });
    await Q.go(250);
    await until(() => rawOf(Q)?.from);
    const first = rawOf(Q)?.from;
    eq('#759 ready soon after opening', typeof first, 'string');
    // Something held the writes back: as soon as it is over
    const off = Q.writer.hold();
    Q.writer.projectLoaded();
    Q.type('x');
    await Q.store.flush();
    (Q.backups as unknown as { sure: unknown }).sure = null;
    await Q.go(450);
    const held = rawOf(Q)?.from;
    off();
    await Q.go(250);
    eq('#759 … held back meanwhile: right after it', [held === first, await until(() => !!rawOf(Q)?.from && rawOf(Q)?.from !== first)], [true, true]);
    await Q.backups.settled();
    // Much more in it since: a new one, so that the next changes fit
    Q.type('p'.repeat(400_000));
    await Q.store.flush();
    await Q.writer.write();
    await Q.backups.settled();
    const second = rawOf(Q)?.from;
    Q.type('malé');
    await Q.store.flush();
    await Q.writer.write();
    await Q.backups.settled();
    eq('#759 much has changed since: a new row, the old one gone; a little: the same one', [typeof second, second !== first, rawOf(Q)?.from === second, await until(async () => (await rows()).length === 1)], ['string', true, true, true]);
    // A shared project without a file (maybe still to be joined) is not written any sooner than it was
    Q.w.shown = { ...Q.w.shown, share: { pid: 'p9' } } as unknown as Project;
    Q.store.set({ kind: 'memory' }, 'sdílený');
    const kept = ls.getItem(slotKey(Q.backups.id!));
    Q.writer.projectLoaded();
    await Q.go(300);
    await Q.backups.settled();
    eq('#759 … not a shared one without a file', ls.getItem(slotKey(Q.backups.id!)) === kept, true);
    Q.store.set({ kind: 'memory' }, 'konec');
    hub.crash('ZJ');
    await wipe();
  }
}

// ==================================================================== #765: the desktop window closes
{
  const wipe = async () => {
    for (const k of Object.keys(ls.snapshot())) ls.removeItem(k);
    await db.sync_queue.clear();
    for (const k of await rows()) await db.docs.delete(k);
  };
  /** The cross, as main.ts wires it: [closed, what was asked]. */
  const close = async (x: Win, answers: boolean[] = [], ask = 60_000): Promise<[boolean, string[]]> => {
    const said: string[] = [];
    let kept = false;
    const c = new WindowClosing(
      {
        signingOut: () => false,
        unsent: () => [],
        ask: async (m) => (said.push(m), answers.shift() ?? false),
        leaveBible: async () => true,
        finish() {},
        placed: () => x.store.placed(),
        save: async () => !x.store.pending || x.store.saveCurrent(),
        unsaved: () => unsavedQuestion({ dirty: () => x.w.dirty, shared: async () => null, backup: () => x.writer.settle() }),
        busy: () => x.store.placing || x.store.pending,
        backup: () => x.writer.settle(),
        closing: () => x.backups.closing(),
        refused() {},
      },
      { cover: 60_000, ask },
    );
    await c.request({ preventDefault: () => (kept = true) });
    return [!kept, said];
  };
  /** „Uložit jako…“ → Google Disk, as cmdSaveAs. */
  const saveAs = (x: Win) =>
    x.store.saveAsDrive().then(
      () => {
        x.w.dirty = false;
        x.writer.changed();
        x.writer.writeNow();
      },
      () => undefined,
    );
  /** The window is gone; what the next one opens: [the project's file, its texts, a backup offered, the cards]. */
  const next = async (x: Win, id: string) => {
    x.store.set({ kind: 'memory' }, 'konec');
    hub.crash(id);
    const N = open(`${id}n`);
    const r = await N.opener.restoreLast();
    const got = [N.store.locKey, texts(N.w.shown), !!r.kept || /záloh/i.test(r.note ?? ''), (await N.backups.list()).length];
    await N.store.flush();
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${id}n`);
    await wipe();
    return got;
  };
  await wipe();
  for (const [size, text] of [['small', 'malý'], ['big', 'p'.repeat(6_000_000)]] as const) {
    const shown = size === 'small' ? 'malý' : 'velký';
    // Saved elsewhere, the cross at once
    const id = `Y${size}`;
    const A = open(id);
    const other = open(`${id}2`);
    await A.onDrive(`y-${size}`, proj(`Zavřít ${size}`, text));
    await other.onDrive(`o-${size}`, proj(`Druhé ${size}`, 'druhé'));
    other.type('jinde');
    let make = () => {};
    creating = () => new Promise<void>((r) => (make = r));
    void saveAs(A);
    const under = A.store.placing;
    const otherClosed = await close(other);
    const still = A.store.placing;
    const closing1 = close(A);
    await wait(20);
    make();
    const closed = await closing1;
    creating = null;
    const raw = rawOf(A);
    const key = A.store.locKey;
    eq(`#765 ${size}: „Uložit jako…“ and the cross at once: waited for, the backup says the new file, saved; another window closes on its own`, [under, otherClosed, still, closed, key !== `drive:y-${size}` && !!key, raw?.loc, raw?.pending, raw?.dirty], [true, [true, []], true, [true, []], true, A.store.loc, false, false]);
    eq(`#765 ${size}: … the other window’s file has its words, nothing offered`, [rawOf(other)?.pending, (await queued(`o-${size}`)).length], [false, 1]);
    ls.removeItem(slotKey(other.backups.id!));
    other.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${id}2`);
    eq(`#765 ${size}: … the next start opens the new file`, await next(A, id), [key, [shown], false, 0]);

    // Written on without a pause for more than 5 s (the backup has unsaved changes), then the cross
    const W = open(`${id}w`);
    await W.onDrive(`w-${size}`, proj(`Souvisle ${size}`, text));
    for (let i = 0; i < 8; i++) {
      W.type(`věta ${i}`);
      await W.go(900);
    }
    await W.backups.settled();
    const during = [rawOf(W)?.pending, W.store.pending];
    const stored = await rows();
    const end = await close(W);
    eq(`#765 ${size}: written without a pause, then the cross: all saved, the backup knows, no content stored again`, [during, end, rawOf(W)?.pending, (await rows()).filter((r) => !stored.includes(r))], [[true, true], [true, []], false, []]);
    eq(`#765 ${size}: … the next start offers nothing`, await next(W, `${id}w`), [`drive:w-${size}`, [shown, ...Array.from({ length: 8 }, (_, i) => `věta ${i}`)], false, 0]);

    // … again and again: no card more on the Projects page
    let cards = 0;
    for (let k = 0; k < 3; k++) {
      const R = open(`${id}r${k}`);
      if (k === 0) await R.onDrive(`r-${size}`, proj(`Znovu ${size}`, text));
      else await R.opener.restoreLast();
      R.type(`kolo ${k}`);
      await R.writer.write();
      await close(R);
      R.store.set({ kind: 'memory' }, 'konec');
      hub.crash(`${id}r${k}`);
      const L = open(`${id}l${k}`);
      cards += (await L.backups.list()).filter((b) => b.unsaved).length;
      hub.crash(`${id}l${k}`);
    }
    eq(`#765 ${size}: closed while writing three times: no backup offered`, cards, 0);
    await wipe();

    // A new project being made on Drive
    const M = open(`${id}m`);
    await M.onDrive(`m-${size}`, proj(`Předtím ${size}`, 'předtím'));
    creating = () => wait(20).then(() => undefined);
    const making = M.opener.newProject(proj(`Založený ${size}`, text), `Založený ${size}`, 'drive');
    const known = await until(() => M.store.placing, 1000);
    const madeClosed = await close(M);
    creating = null;
    const madeKey = M.store.locKey;
    eq(`#765 ${size}: a new project being made: waited for`, [known, madeClosed, await making, madeKey], [true, [true, []], true, `drive:new-Založený ${size}`]);
    eq(`#765 ${size}: … the next start opens it`, await next(M, `${id}m`), [madeKey, [shown], false, 0]);

    // The save failed: closed in spite of it, the backup really has more
    const F = open(`${id}f`);
    await F.onDrive(`f-${size}`, proj(`Nejde ${size}`, text));
    F.type('jen v záloze');
    const save = F.store.saveCurrent.bind(F.store);
    F.store.saveCurrent = async () => false;
    const [no, yes] = [await close(F, [false]), await close(F, [true])];
    const Q = 'Poslední změny se nepodařilo uložit. Přesto zavřít?';
    const kept = rawOf(F);
    eq(`#765 ${size}: a save that failed: asked; the backup has the words and says so`, [no, yes, kept?.pending, texts((await F.backups.readFull(F.backups.id!))?.project ?? kept?.project).at(-1)], [[false, [Q]], [true, [Q]], true, 'jen v záloze']);
    F.store.saveCurrent = save;
    await cut(F, `${id}f`, { ls: ls.snapshot(), docs: (await db.docs.toArray()) as unknown[] });
    const N = open(`${id}g`);
    const r = await N.opener.restoreLast();
    eq(`#765 ${size}: … offered or put back by the next start`, [!!r.kept || !!r.note, r.kept ? 'offered' : texts(N.w.shown).at(-1)], [true, r.kept ? 'offered' : 'jen v záloze']);
    N.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${id}g`);
    await wipe();

    // A project saved nowhere: its first save fails; or never ends
    const P = open(`${id}p`);
    await P.backups.start({ abandoned: false });
    P.w.shown = proj(`Nový ${size}`, text);
    P.type('první');
    creating = () => Promise.reject(new Error('test'));
    void saveAs(P);
    const NOT = 'Uložení na nové místo nebo přejmenování projektu se nezdařilo. Přesto okno zavřít?';
    eq(`#765 ${size}: a first save that fails: asked once, „ne“ keeps the window`, [await close(P, [false]), P.store.loc.kind, P.w.dirty], [[false, [NOT]], 'memory', true]);
    let end2 = () => {};
    creating = () => new Promise<void>((r) => (end2 = r));
    const never = saveAs(P);
    const closing = close(P, [], 20);
    const go = () => [...document.querySelectorAll<HTMLButtonElement>('dialog.choose-dialog button')].find((b) => b.textContent === 'Zavřít bez čekání');
    const offered = await until(go);
    go()?.click();
    eq(`#765 ${size}: … one that never ends: closed without waiting, the work is in the backup`, [offered, await closing, texts((await P.backups.readFull(P.backups.id!))?.project ?? rawOf(P)?.project)], [true, [true, []], [shown, 'první']]);
    end2();
    creating = null;
    await never;
    await P.store.flush();
    P.store.set({ kind: 'memory' }, 'konec');
    hub.crash(`${id}p`);
    await wipe();
  }
  // The backup says it already: nothing is written again
  const T = open('YT');
  await T.onDrive('y-t', proj('Beze změny', 'text'));
  T.type('něco');
  await T.store.flush();
  await T.writer.settle();
  const took = T.w.taken;
  await T.writer.settle();
  const same = T.w.taken - took;
  T.store.set({ kind: 'memory' }, 'jinde');
  await T.writer.settle();
  eq('#765: the backup written again only when it says something else', [same, T.w.taken - took, rawOf(T)?.loc?.kind], [0, 1, 'memory']);
  hub.crash('YT');
  await wipe();
  // The backup that can't be written in time never keeps the window
  const S = open('YS');
  await S.onDrive('y-s', proj('Záloha', 'text'));
  S.type('něco');
  await S.store.flush();
  (S.writer as unknown as { h: { backups: unknown } }).h.backups = { write: () => new Promise(() => undefined), log: () => true };
  let over = false;
  const s = S.writer.settle(1000).then(() => (over = true));
  await S.go(900);
  const early = over;
  await S.go(200);
  await s;
  eq('#765: a backup that never ends: waited for only so long', [early, over], [false, true]);
  // A file made on its own (an episode) is known too
  creating = () => wait(20).then(() => undefined);
  const alone = S.store.createDriveDetached('Epizoda', '{}');
  eq('#765: a file made beside the project is waited for', [S.store.placing, await S.store.placed(), await alone, S.store.placing], [true, true, 'new-Epizoda', false]);
  creating = null;
  S.store.set({ kind: 'memory' }, 'konec');
  hub.crash('YS');
  await wipe();
}

// main.ts (not loadable here): what it gives the listeners
{
  const src = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const at = src.slice(src.indexOf('installLastWords(window, document, {'));
  const has = (s: string) => at.slice(0, 1600).includes(s);
  eq('#759 main.ts: a browser may end the page at any time; what was missing is over once shown', [src.includes('  sudden: true,'), src.includes('if (restoredNote) backups.untold(opener.placeKey, null);')], [true, true]);
  eq('main.ts: wired', [has('if (state.localEdit) refresh();\n      cloud.sendNow();'), has('atRisk: () => store.pending || state.dirty'), has('backup: () => writer.writeNow() || cloud.guestStored'), has('save: () => store.saveNow()'), has('(state.dirty && !cloud.guestStored) || bibleView.isDirty() || titleView.isDirty()'), has('cloud.signingOut || unsentTexts().length > 0'), has('if (stay) return footnotes.keep();\n      footnotes.close(true);\n      titleView.finish();\n      bibleView.finish();'), src.includes('unsent: () => cloud.guestUnsent(state.localEdit)'), src.includes('    message: !!chatApp?.chat.unsent,\n    item: breakdown.unsent,\n    task: !!workApp?.view.unsent,\n    forms: writtenForms(),'), /if \(!cloud\.isGuest\) store\.changed\(\);\n\s*writer\.changed\(\);/.test(src), /if \(!isTauri\(\) \|\| mobileApp\) \{\n\s*installLastWords/.test(src)], Array(11).fill(true));
  eq('main.ts: the page brought back draws the Bible’s entry again; a field is left also when the desktop window closes', [has('back: () => bibleView.discard()'), /document\.activeElement\.blur\(\);[^\n]*\n\s*footnotes\.close\(true\);\n\s*titleView\.finish\(\);/.test(src)], [true, true]);
  eq('main.ts: where the copy is stays said over the shared version', [/const tell = copiedTell;[\s\S]{0,120}opener\.loadShared\(p, title, same\);[\s\S]{0,260}showUrgent\(tell, true\)/.test(src), src.includes('if (restored === true && tell) copiedTell = tell;')], [true, true]);
}

{
  const src = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  eq('#739 main.ts: said after opening, a colleague’s once shown, the card of what the start opens', [src.includes('opened: (n) => sayOpened(n)'), /showNotice\(n\.text, 0, 0, undefined, n\.backup, !!n\.stay\)/.test(src), src.includes('opener.sharedWaiting(pid).then((n) => void (n && cloud.guestPidShown === pid && sayOpened(n)))'), src.includes('if (await opener.joinsStart(`shared:${pid}`)) return;')], [true, true, true, true]);
  // Asked with every change of the connection; declared before the queue first calls it (its subscriber runs at once)
  eq('#739 main.ts: a colleague’s project not joined after all gets the advice', [src.includes('if (!unjoined || cloud.active || cloud.connectingPid === unjoined.pid) return;'), src.includes('cloud.subscribe(() => sayUnjoined());'), src.includes('restoredNote = unjoinedNote(restoredNote, unjoined.text, !!store.locKey);\n  unjoined = null;'), src.includes('syncQueue.subscribe((s) => {\n  sayUnjoined();'), src.indexOf('let unjoined:') > 0 && src.indexOf('let unjoined:') < src.indexOf('syncQueue.subscribe((s) => {'), src.includes('  copiedTell = null;\n  unjoined = null;')], Array(6).fill(true));
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
