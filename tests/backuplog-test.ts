// #826, #825 (D-271): the app ended by force while the user writes. The browser has put localStorage on the disk seconds
// ago; the journal in the database has the last half a second. What the next window opens is what counts.
import './dom-setup';
import 'fake-indexeddb/auto';
import { newProject, normalizeProject, type Block, type Project } from '../src/types';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import type { BackupData, BigStore } from '../src/local/backup';
import type { DriveIO } from '../src/store';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
for (const k of Object.getOwnPropertyNames(window).filter((x) => /^(indexedDB|IDB)/.test(x))) (globalThis as unknown as Record<string, unknown>)[k] = (window as unknown as Record<string, unknown>)[k];
globalThis.fetch = (() => Promise.reject(new Error('síť je v testu zakázaná'))) as typeof fetch;
const { connectivity } = await import('../src/local/connectivity');
const { db, setCurrentAccount } = await import('../src/local/db');
setCurrentAccount('uT');
const { SyncQueue } = await import('../src/local/syncqueue');
const { ProjectLocks } = await import('../src/local/projectlock');
const { contentMark, ProjectStore } = await import('../src/store');
const { BackupWriter, OpenAttempts, ProjectOpener, weigh } = await import('../src/opening');
const { bigBackups } = await import('../src/local/bigbackup');
const { LEGACY_KEY, parseBackup, slotKey, WindowBackups } = await import('../src/local/backup');
const { nextRev } = await import('../src/caps');
connectivity.report(false);

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 600)}\n     exp ${JSON.stringify(b)?.slice(0, 600)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const BIG = 'x'.repeat(5.4 * 1024 * 1024);
const proj = (title: string, ...lines: string[]): Project => {
  const p = newProject();
  p.meta.title = title;
  p.blocks = lines.map((text, i) => ({ id: `b${i + 1}`, type: 'action', text }) as Block);
  return normalizeProject(JSON.parse(JSON.stringify(p)));
};
const texts = (p: unknown) => ((p as Project | undefined)?.blocks ?? []).map((b) => (b.text === BIG ? 'velký' : b.text));

const drive = new Map<string, string>();
const io: DriveIO = {
  version: async (id) => String(drive.get(id)!.length),
  read: async (id) => drive.get(id)!,
  upload: async () => ({ version: '1' }),
  copy: async () => undefined,
  create: async () => Promise.reject(new Error('ne')),
  open: async (id) => ({ file: { name: `${id}.aidraft.json`, modifiedTime: new Date().toISOString(), version: String(drive.get(id)!.length) }, content: drive.get(id)!, folderId: null }),
};
const files = new Map<string, string>();
/** The desktop app: a file on the computer can be opened. */
const desktop = (on: boolean) => {
  const g = window as unknown as Record<string, unknown>;
  if (on) g.__TAURI_INTERNALS__ = { invoke: async (cmd: string, a: { paths: string[]; path: string }) => (cmd === 'plugin:path|join' ? a.paths.join('/') : cmd === 'plugin:path|basename' ? a.path.split('/').pop() : cmd === 'plugin:path|dirname' ? a.path.split('/').slice(0, -1).join('/') : null) };
  else delete g.__TAURI_INTERNALS__;
};
const DIR = 'C:/Film';
const hub = new FakeLockHub();
const bus = new FakeBusHub();
let ls = new FakeStorage();
let nId = 0;
let opened = 0;

function open(id: string, o: { guest?: boolean; big?: BigStore | null; noLocks?: boolean; session?: FakeStorage; wait?: number } = {}) {
  const w = { shown: newProject(), dirty: false, at: 1000, joins: null as string | null, quota: 0 };
  const store = new ProjectStore(
    { project: () => w.shown, changed: () => writer.storeChanged(), setRev: (r) => void (w.shown.rev = r), applyMerged: (_s, m) => void (w.shown = m), mergeNotice() {} },
    io,
    { locks: new ProjectLocks(hub.client(id), bus.client(id), { ackMs: 300, readyMs: 3000, acquireMs: 1000, settleMs: 30 }), queue: new SyncQueue() },
  );
  const bases = (store as unknown as { bases: Map<string, { content: string; version: string }> }).bases;
  store.peekLocal = async (path) => files.get(path)!;
  store.localBase = async () => DIR;
  store.openLocal = async (path, _still, accept) => {
    const content = files.get(path)!;
    if (accept && !accept(content)) throw new Error('declined');
    const file = path.slice(DIR.length + 1);
    store.set({ kind: 'local', dir: DIR, file }, file);
    opened++;
    bases.set(`local:${path}`, { content, version: '1' });
    return content;
  };
  const backups = new WindowBackups({ storage: ls, session: o.session ?? new FakeStorage(), locks: o.noLocks ? null : hub.client(id), newId: () => `${id.toLowerCase()}w${++nId}`, reloadWaitMs: 60, logWaitMs: o.wait, big: o.big === null ? undefined : (o.big ?? bigBackups()), account: () => 'uT', sudden: true });
  const attempts = new OpenAttempts({ project: () => w.shown, store });
  const timers = new Map<number, { fn: () => void; at: number }>();
  let tid = 0;
  const writer = new BackupWriter({
    backups, store, attempts,
    project: () => ({ ...w.shown }),
    shown: () => w.shown,
    dirty: () => w.dirty,
    isGuest: () => !!o.guest,
    guestPid: () => (o.guest ? 'pG' : null),
    copyOwner: () => (o.guest ? 'uT' : null),
    unsent: () => !!o.guest,
    noteFile() {},
    quotaFull: () => void w.quota++,
    now: () => w.at,
    timers: { set: (fn, ms) => (timers.set(++tid, { fn, at: w.at + ms }), tid), clear: (t) => void timers.delete(t) },
  });
  const opener = new ProjectOpener({
    store, backups, attempts, writer,
    load: (p) => {
      writer.projectLoaded();
      w.shown = p;
      w.dirty = false;
      writer.schedule();
    },
    afterOpen: () => writer.schedule(),
    beforeSwitch: async () => true,
    setDirty: (d) => void (w.dirty = d && store.loc.kind === 'memory'),
    setPendingShared: (pid) => void (w.joins = pid),
    notify() {}, opened() {}, addRecent() {},
    errMsg: String,
  });
  /** The window's clock moves: due timers run in turn. */
  const go = async (ms: number) => {
    for (const end = w.at + ms; ; ) {
      const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) return void (w.at = end);
      w.at = Math.max(w.at, next[1].at);
      timers.delete(next[0]);
      next[1].fn();
      await wait(0);
      await Promise.race([backups.settled(), wait(20)]); // (a long one is stored in more steps)
      await wait(0);
    }
  };
  const type = (text: string) => {
    w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `t${Math.random().toString(36).slice(2, 8)}`, type: 'action', text } as Block] };
    if (!o.guest) store.changed();
    writer.changed();
    writer.schedule();
    w.dirty = store.loc.kind === 'memory';
  };
  /** Its page is gone – with the store's own timer, which is a real one: it would go on saving in the tests after. */
  const crash = () => {
    timers.clear();
    store.set({ kind: 'memory' }, 'konec');
    hub.crash(id);
  };
  const kill = (disk: Record<string, string>) => {
    crash();
    ls = new FakeStorage(disk);
  };
  return { w, id, store, bases, backups, writer, opener, go, type, kill, crash };
}
type Win = ReturnType<typeof open>;
const journal = async () => (await db.docs.where('key').startsWith('wlog').toArray()).map((r) => r.key).sort();
const clean = async () => {
  await wait(20);
  ls = new FakeStorage();
  await db.docs.clear();
  await db.sync_queue.clear();
  drive.clear();
  files.clear();
};

type Place = 'memory' | 'drive' | 'local' | 'shared';
/** A project in its place, saved, its backup written long ago. */
async function begin(id: string, place: Place, big: boolean, o: Parameters<typeof open>[1] = {}): Promise<Win> {
  const W = open(id, { ...o, guest: place === 'shared' });
  await W.backups.start();
  const p = proj('Film', 'původní', ...(big ? [BIG] : []));
  p.rev = nextRev(p);
  const text = JSON.stringify(p);
  if (place === 'drive') {
    drive.set(id, text);
    await W.opener.openDrive({ id, name: `${id}.aidraft.json` });
  } else {
    W.writer.projectLoaded();
    W.w.shown = JSON.parse(text) as Project;
    if (place === 'local') {
      files.set(`${DIR}/${id}.aidraft.json`, text);
      await W.store.openLocal(`${DIR}/${id}.aidraft.json`);
    } else W.w.dirty = place === 'memory';
  }
  await W.go(3000);
  await W.writer.write();
  await W.backups.settled();
  await wait(2); // (the time of what follows is a later one)
  return W;
}

// ==================================================================== ended by force so long after the last key
for (const place of ['memory', 'drive', 'local', 'shared'] as const) {
  for (const big of [false, true]) {
    const got: unknown[] = [];
    const want: unknown[] = [];
    for (const ms of [300, 600, 1000, 2000]) {
      await clean();
      const id = `${place}${big ? 'B' : 'S'}${ms}`;
      const W = await begin(id, place, big);
      const disk = ls.snapshot();
      W.type('předtím');
      await W.go(1000);
      W.type('poslední');
      await W.go(ms);
      await wait(10);
      W.kill(disk);
      const N = open(`${id}n`);
      desktop(place === 'local');
      opened = 0;
      const r = await N.opener.restoreLast();
      desktop(false);
      const all = ['původní', ...(big ? ['velký'] : []), 'předtím', ...(ms >= 600 ? ['poslední'] : [])];
      got.push([r.r, texts(N.w.shown), N.store.locKey, N.store.pending, r.kept ?? null, opened, (place === 'drive' || place === 'local' ? /Doplnil jsem je ze zálohy/ : /Obnovena záloha/).test(r.note ?? '') || N.w.joins === 'pG']);
      want.push([true, all, place === 'drive' ? `drive:${id}` : place === 'local' ? `local:${DIR}/${id}.aidraft.json` : null, place === 'drive' || place === 'local', null, place === 'local' ? 1 : 0, true]);
      N.kill({});
    }
    eq(`ended 0.3 / 0.6 / 1 / 2 s after the last key, ${place}, ${big ? 'big' : 'usual'}: all but the last half a second, said`, got, want);
  }
}

// ==================================================================== a file on the computer (#826)
{
  const p = proj('Film', 'původní');
  p.rev = nextRev(p);
  const file = JSON.stringify(p);
  const own = { ...p, blocks: [...p.blocks, { id: 'n', type: 'action', text: 'nové' } as Block] };
  const d = (o: Partial<BackupData>): BackupData => ({ project: own, loc: { kind: 'local', dir: DIR, file: 'f' }, pending: true, base: contentMark(file), ...o });
  const says = (x: BackupData, content = file) => {
    const w = weigh(x, normalizeProject(JSON.parse(content)), content);
    return [w.kept, texts(w.ahead)];
  };
  const edited = JSON.stringify({ ...p, blocks: [{ id: 'b1', type: 'action', text: 'upravené jinde' }] });
  const later = { ...p, blocks: [...p.blocks, { id: 'z', type: 'action', text: 'odjinud' }], rev: nextRev(p) };
  eq('local: made from this very file – goes on in it', says(d({})), [true, ['původní', 'nové']]);
  eq('local: the file changed by another program (the same stamp) – asked', says(d({}), edited), [true, []]);
  eq('local: the file saved elsewhere meanwhile – asked', says(d({}), JSON.stringify(later)), [true, []]);
  eq('local: which file it was made from isn’t known – asked', says(d({ base: undefined })), [true, []]);
  eq('local: saved already – nothing', says(d({ pending: false })), [false, []]);
}
for (const [n, change] of [['programem', (c: string) => c.replace('původní', 'přepsané')], ['oknem', (c: string) => { const p = JSON.parse(c) as Project; return JSON.stringify({ ...p, blocks: [...p.blocks, { id: 'z', type: 'action', text: 'odjinud' }], rev: nextRev(p) }); }]] as const) {
  await clean();
  const id = `LX${n.length}`;
  const W = await begin(id, 'local', false);
  const disk = ls.snapshot();
  W.type('moje');
  await W.go(700);
  W.kill(disk);
  files.set(`${DIR}/${id}.aidraft.json`, change(files.get(`${DIR}/${id}.aidraft.json`)!));
  const N = open(`${id}n`);
  desktop(true);
  const r = await N.opener.restoreLast();
  desktop(false);
  const list = await N.backups.list();
  eq(`local: the file changed jiným ${n} – it is opened, the backup offered with the last words`, [texts(N.w.shown).includes('moje'), !!r.kept, N.store.pending, list.length, texts((await N.backups.readFull(list[0]?.id))?.project)], [false, true, false, 1, ['původní', 'moje']]);
  N.kill({});
}

{
  // The file chosen on the Projects page: the same (#739)
  await clean();
  const W = await begin('LP', 'local', false);
  const disk = ls.snapshot();
  W.type('moje');
  await W.go(700);
  W.kill(disk);
  const N = open('LPn');
  await N.backups.start({ abandoned: false });
  desktop(true);
  await N.opener.openPath(`${DIR}/LP.aidraft.json`);
  await wait(30);
  desktop(false);
  eq('local: the file opened by the user – its changes go on in it, nothing left beside it', [texts(N.w.shown), N.store.pending, await N.backups.list()], [['původní', 'moje'], true, []]);
  N.kill({});
}

// ==================================================================== which of the two is right
{
  // Saved and closed as usual: localStorage is as new as the journal
  await clean();
  const W = await begin('R1', 'memory', false);
  W.type('slovo');
  await W.go(2000);
  W.writer.writeNow();
  const raw = ls.getItem(slotKey(W.backups.id!))!;
  await wait(10);
  const now = ls.snapshot();
  W.kill(now);
  const N = open('R1n');
  await N.backups.start();
  eq('nothing lost: the backup stays as it is to the letter', ls.getItem(slotKey(W.backups.id!)), raw);
  N.kill({});
}
{
  // A running window: nobody touches its backup; discarded or gone: it never comes back
  await clean();
  const W = await begin('R2', 'memory', false);
  const key = slotKey(W.backups.id!);
  const disk = ls.getItem(key)!;
  W.type('běží');
  await W.go(700);
  await wait(10);
  const N = open('R2n');
  const t = await N.backups.start();
  eq('a running window’s backup isn’t taken nor changed', [t, ls.getItem(key) === disk, await N.backups.list()], [null, true, []]);
  const all = ls.snapshot();
  W.kill(all);
  const M = open('R2m');
  const m = await M.backups.start();
  eq('… once it ended, the journal is in its place', [texts(m?.data.project), texts(JSON.parse(ls.getItem(key)!).project)], [['původní', 'běží'], ['původní', 'běží']]);
  m?.abandon();
  await wait(5);
  eq('… discarded: with its journal', [await M.backups.discard(W.backups.id!), ls.getItem(key), await journal()], ['done', null, []]);
  const O = open('R2o');
  eq('… and it doesn’t come back', [await O.backups.start(), await O.backups.list()], [null, []]);
}
{
  // Made a moment ago: the browser never put anything of it on the disk
  await clean();
  const W = open('R3');
  await W.backups.start();
  W.writer.projectLoaded();
  W.w.shown = proj('Nový', 'první');
  W.type('věta');
  await W.go(600);
  await wait(10);
  W.kill({});
  const N = open('R3n');
  const r = await N.opener.restoreLast();
  eq('a new project nothing else knows of: back, unsaved, said', [texts(N.w.shown), N.w.dirty, /Obnovena záloha/.test(r.note ?? '')], [['první', 'věta'], true, true]);
  N.kill({});
}
{
  // The same tab after a crash (the browser gives it its storage back): said, a mere reload isn't
  for (const crash of [true, false]) {
    await clean();
    const tab = new FakeStorage();
    const id = crash ? 'R4' : 'R5';
    const W = await begin(id, 'drive', false, { session: tab });
    const disk = ls.snapshot();
    W.type('slovo');
    await W.go(700);
    if (!crash) W.writer.writeNow();
    await wait(10);
    W.kill(crash ? disk : ls.snapshot());
    const N = open(`${id}n`, { session: tab });
    const r = await N.opener.restoreLast();
    eq(`the same tab ${crash ? 'after a crash: the words back, said' : 'loaded again: the words there, nothing said'}`, [texts(N.w.shown), !!r.note], [['původní', 'slovo'], crash]);
    N.kill({});
  }
}

// ==================================================================== storage that fails
{
  // localStorage full: the journal has it all the same
  await clean();
  const W = await begin('F1', 'memory', false);
  ls.limit = Object.entries(ls.snapshot()).reduce((s, [k, v]) => s + k.length + v.length, 0);
  const disk = ls.snapshot();
  W.type('d'.repeat(3000));
  await W.go(700);
  await wait(10);
  W.kill(disk);
  const N = open('F1n');
  await N.opener.restoreLast();
  eq('localStorage full: the last words are there', texts(N.w.shown).at(-1)?.length, 3000);
  N.kill({});
}
{
  // The database refuses the journal: the backup in localStorage as before, asked again only later
  await clean();
  let asked = 0;
  const real = bigBackups();
  const W = await begin('F2', 'memory', false, { big: { ...real, log: async () => (asked++, false) } });
  const before = asked;
  for (let i = 0; i < 20; i++) {
    W.type(`s${i}`);
    await W.go(400);
  }
  const raw = JSON.parse(ls.getItem(slotKey(W.backups.id!))!) as BackupData;
  eq('the database full: backed up in localStorage as before, not asked all the time', [texts(raw.project).length > 10, asked - before <= 1, W.w.quota], [true, true, 0]);
  W.kill({});
  // … and with none at all
  await clean();
  const V = await begin('F3', 'memory', false, { big: null });
  V.type('bez databáze');
  await V.go(2000);
  eq('no database: as before', texts((JSON.parse(ls.getItem(slotKey(V.backups.id!))!) as BackupData).project), ['původní', 'bez databáze']);
  V.kill({});
  await clean();
  const X = await begin('F4', 'memory', false, { noLocks: true });
  X.type('bez zámků');
  await X.go(2000);
  eq('no locks between windows: the single key without a journal', [texts((JSON.parse(ls.getItem(LEGACY_KEY)!) as BackupData).project), await journal()], [['původní', 'bez zámků'], []]);
  X.kill({});
}
{
  // Cut off in the middle of storing: the journal before stays whole
  await clean();
  const big = bigBackups();
  await big.log!('a1', { at: 1, content: 'první', n: 'n1' }, { n: 'n1', content: 'základ 1' });
  const put = IDBObjectStore.prototype.put;
  let n = 0;
  IDBObjectStore.prototype.put = function (this: IDBObjectStore, ...a: Parameters<typeof put>) {
    if (++n === 2) throw new Error('konec');
    return put.apply(this, a);
  };
  const ok = await big.log!('a1', { at: 2, content: 'druhý', n: 'n2' }, { n: 'n2', content: 'základ 2' });
  IDBObjectStore.prototype.put = put;
  eq('ended in the middle of storing the journal: the one before is whole', [ok, await big.readLog!('a1')], [false, { at: 1, content: 'první', n: 'n1', base: 'základ 1' }]);
}
{
  // A new row of a big project ended before it was there: the state before is read
  await clean();
  const real = bigBackups();
  let never = false;
  const W = await begin('F5', 'memory', true, { big: { ...real, put: (...a) => (never ? new Promise(() => undefined) : real.put(...a)) } });
  W.type('zapsané');
  await W.go(700);
  const disk = ls.snapshot();
  never = true;
  W.type('n'.repeat(400_000)); // too many changes: a new row is asked for
  await W.go(6000);
  await wait(10);
  W.kill(disk);
  const N = open('F5n');
  await N.opener.restoreLast();
  eq('big: ended while a new row was being stored – the state before is whole', texts(N.w.shown), ['původní', 'velký', 'zapsané']);
  N.kill({});
}

// ==================================================================== found by the independent reading
{
  // Two tabs crashed together: the first one started fills in the backups of both – the second one says it too
  await clean();
  const [s1, s2] = [new FakeStorage(), new FakeStorage()];
  const A = await begin('G1', 'drive', false, { session: s1 });
  const text = drive.get('G1')!;
  const B = await begin('G2', 'drive', false, { session: s2 });
  drive.set('G1', text);
  const disk = ls.snapshot();
  for (const W of [A, B]) {
    W.type('konec');
    await W.go(700);
  }
  await wait(10);
  A.kill(disk);
  B.kill(disk);
  const said: unknown[] = [];
  for (const [i, session] of [s1, s2].entries()) {
    const N = open(`G${i + 1}n`, { session });
    const r = await N.opener.restoreLast();
    said.push([texts(N.w.shown), /Doplnil jsem je ze zálohy/.test(r.note ?? '')]);
    N.kill(ls.snapshot());
  }
  eq('two tabs after a crash: both have the last words and say so', said, [[['původní', 'konec'], true], [['původní', 'konec'], true]]);
}
{
  // A long project whole in localStorage (millions of characters): it stays as new there as before
  await clean();
  const W = await begin('G3', 'memory', false);
  W.w.shown = { ...W.w.shown, blocks: [...W.w.shown.blocks, { id: 'dl', type: 'action', text: 'y'.repeat(2_000_000) } as Block] };
  for (let i = 0; i < 60; i++) {
    W.type(`v${i}`);
    await W.go(400);
  }
  const at = JSON.parse(ls.getItem(slotKey(W.backups.id!))!) as BackupData;
  const lag = 59 - Number(texts(at.project).at(-1)!.slice(1));
  let turned = false;
  const set = ls.setItem.bind(ls);
  const apart: boolean[] = [];
  ls.setItem = (k, v) => (v.length > 1_000_000 && apart.push(turned), set(k, v));
  W.type('krok');
  setTimeout(() => (turned = true), 0);
  await W.writer.write();
  ls.setItem = set;
  eq('a long project: put into localStorage in a step of its own', apart, [true]);
  W.type('zavřeno');
  W.writer.writeNow();
  eq('a long project: localStorage at most some seconds behind, and nothing at the end', [lag <= 13, texts((JSON.parse(ls.getItem(slotKey(W.backups.id!))!) as BackupData).project).at(-1)], [true, 'zavřeno']);
  W.kill({});
}
{
  // The clock set back an hour: the journal still counts
  await clean();
  const W = await begin('G4', 'memory', false);
  const now = Date.now;
  Date.now = () => now() - 3_600_000;
  try {
    W.type('dřív');
    await W.go(700); // (the whole backup is written sooner then)
    await W.backups.settled();
    await wait(5);
    const disk = ls.snapshot();
    W.type('po posunu');
    await W.go(700);
    await wait(10);
    W.kill(disk);
    const N = open('G4n');
    await N.opener.restoreLast();
    eq('the clock set back: the last words are there', texts(N.w.shown), ['původní', 'dřív', 'po posunu']);
    N.kill({});
  } finally {
    Date.now = now;
  }
}
{
  // … and one that only can't read a journal: the tab's own backup isn't waited for long
  await clean();
  const session = new FakeStorage();
  const W = await begin('GG', 'memory', false, { session });
  W.type('v prohlížeči');
  await W.go(2000);
  await W.backups.settled();
  W.kill(ls.snapshot());
  const N = open('GGn', { session, wait: 100, big: { ...bigBackups(), readLog: () => new Promise<never>(() => undefined) } });
  const r = await Promise.race([N.opener.restoreLast(), wait(1500)]);
  eq('a journal that can’t be read: one short wait', [!!r, texts(N.w.shown)], [true, ['původní', 'v prohlížeči']]);
  N.kill({});
}
{
  // The database doesn't answer at the start: the backup as the browser kept it, soon
  await clean();
  const W = await begin('G5', 'memory', false);
  W.type('v prohlížeči');
  await W.go(2000);
  await W.backups.settled();
  W.kill(ls.snapshot());
  const never = () => new Promise<never>(() => undefined);
  const N = open('G5n', { wait: 100, big: { ...bigBackups(), logs: never, readLog: never } });
  const t0 = Date.now();
  await N.opener.restoreLast();
  eq('the database silent at the start: one short wait', [texts(N.w.shown), Date.now() - t0 < 1500], [['původní', 'v prohlížeči'], true]);
  N.kill({});
}
{
  // A project opened while the journals are still being read: their words get into it all the same
  await clean();
  const W = await begin('G6', 'drive', false);
  const disk = ls.snapshot();
  W.type('ještě');
  await W.go(700);
  await wait(10);
  W.kill(disk);
  const real = bigBackups();
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  const N = open('G6n', { big: { ...real, logs: async () => (await gate, real.logs!()) } });
  const start = N.backups.start({ abandoned: false });
  const opening = N.opener.openDrive({ id: 'G6', name: 'G6.aidraft.json' });
  setTimeout(go, 60);
  await Promise.all([start, opening]);
  eq('opened while the journals are being read: nothing missing', texts(N.w.shown), ['původní', 'ještě']);
  N.kill({});
}
{
  // Tidying judges a backup by its journal too; one thrown away takes a journal left alone with it
  await clean();
  const W = await begin('G7', 'drive', false);
  await W.store.flush();
  await W.go(3000);
  await W.writer.write();
  await W.backups.settled();
  const id = W.backups.id!;
  const disk = ls.getItem(slotKey(id))!;
  const saved = { ...(JSON.parse(disk) as BackupData), pending: false, dirty: false };
  const project = { ...(saved.project as Project), blocks: [...(saved.project as Project).blocks, { id: 'zz', type: 'action', text: 'jen v žurnálu' } as Block] };
  W.kill({ [slotKey(id)]: JSON.stringify(saved), [slotKey('novejsi1')]: JSON.stringify({ ...saved, at: saved.at! + 1000 }) });
  const big = bigBackups();
  const { project: _p, ...rest } = saved;
  await big.log!(id, { at: saved.at! + 50, content: JSON.stringify({ patch: null, rest: { ...rest, at: saved.at! + 50, pending: true } }), n: 'nz' }, { n: 'nz', content: JSON.stringify(project) });
  const M = open('G7m');
  await M.backups.cleanup();
  eq('tidying: a backup whose journal has more stays', texts((parseBackup(ls.getItem(slotKey(id))) as BackupData | null)?.project).at(-1), 'jen v žurnálu');
  ls.removeItem(slotKey(id));
  await big.log!('sama1', { at: 5, content: JSON.stringify({ patch: null, rest: { ...rest, at: 5 } }), n: 'n5' }, null);
  eq('thrown away with nothing in localStorage: its journal goes too', [await M.backups.discard('sama1'), (await journal()).some((k) => k.endsWith('sama1'))], ['done', false]);
  M.kill({});
}
{
  // Hidden while a big project's row is being stored, then written on: the row stored later never takes the journal back
  await clean();
  const real = bigBackups();
  let hold: ((ok: boolean) => void) | null = null;
  const W = await begin('G8', 'memory', true, { big: { ...real, putNow: (...a) => { const p = real.putNow!(...a); return p && { key: p.key, stored: new Promise<boolean>((r) => (hold = r)) }; } } });
  W.type('skryto');
  W.writer.writeNow();
  await wait(5);
  W.type('a dál');
  await W.go(700);
  await wait(10);
  hold!(true);
  await wait(20);
  const disk = ls.snapshot();
  W.kill(disk);
  const N = open('G8n');
  await N.opener.restoreLast();
  eq('a row stored after more was written: nothing of it lost', texts(N.w.shown), ['původní', 'velký', 'skryto', 'a dál']);
  N.kill({});
}
{
  // The browser put on the disk what was said when the window was hidden; written on after its row was there
  await clean();
  const real = bigBackups();
  let hold: ((ok: boolean) => void) | null = null;
  const W = await begin('GB', 'memory', true, { big: { ...real, putNow: (...a) => { const p = real.putNow!(...a); return p && { key: p.key, stored: new Promise<boolean>((r) => (hold = r)) }; } } });
  W.type('skryto');
  W.writer.writeNow();
  const disk = ls.snapshot();
  await wait(5);
  hold!(true);
  await wait(20);
  W.type('po návratu');
  await W.go(700);
  await wait(10);
  W.kill(disk);
  const N = open('GBn');
  await N.opener.restoreLast();
  eq('written on after the window was hidden: the later journal counts, not the row asked for then', texts(N.w.shown), ['původní', 'velký', 'skryto', 'po návratu']);
  N.kill({});
}
{
  // A row of the project before is stored after another one was opened and written into
  await clean();
  const real = bigBackups();
  let hold: ((ok: boolean) => void) | null = null;
  const W = await begin('GC', 'memory', true, { big: { ...real, putNow: (...a) => { const p = real.putNow!(...a); return p && { key: p.key, stored: new Promise<boolean>((r) => (hold = r)) }; } } });
  W.type('skryto');
  W.writer.writeNow();
  await wait(5);
  W.writer.projectLoaded();
  W.w.shown = proj('Druhý', 'druhý');
  W.type('v druhém');
  await W.go(700);
  hold!(true);
  await wait(20);
  const j = await real.readLog!(W.backups.id!);
  eq('a late row of another project leaves the journal alone', j!.content.includes('v druhém') || !!j!.base?.includes('v druhém'), true);
  W.kill({});
}
{
  // A big project becomes a usual one (a picture deleted): its row is gone, the journal says it whole
  await clean();
  const W = await begin('GD', 'memory', true);
  const disk = ls.snapshot();
  W.w.shown = { ...W.w.shown, blocks: W.w.shown.blocks.filter((b) => b.text !== BIG) };
  W.type('bez obrázku');
  await W.go(2500);
  await W.backups.settled();
  await wait(30);
  eq('a big project made small: its row goes once nothing names it', await db.docs.where('key').startsWith('wbak').count(), 0);
  W.kill(disk);
  const N = open('GDn');
  await N.opener.restoreLast();
  eq('a big project made small, then ended by force: nothing lost', texts(N.w.shown), ['původní', 'bez obrázku']);
  N.kill({});
}
{
  // A new row in the place of the one before: that one stays until the journal names it no more, then it goes
  await clean();
  const real = bigBackups();
  let go: (() => void) | null = null;
  const W = await begin('GI', 'memory', true, { big: { ...real, log: async (...a) => (go && (await new Promise<void>((r) => (go = r))), real.log!(...a)) } });
  const rows = () => db.docs.where('key').startsWith('wbak').count();
  const one = await rows();
  go = () => undefined;
  W.type('n'.repeat(400_000));
  await W.writer.write();
  await wait(30);
  const both = await rows();
  (go as () => void)();
  await wait(50);
  eq('a row goes only once the journal names it no more', [one, both, await rows()], [1, 2, 1]);
  W.kill({});
}
{
  // Tidying the rows: one a journal names stays
  await clean();
  const old = Date.now() - 3_600_000;
  const row = (id: string) => `wbak:${old.toString(36)}-${id}-abc123`;
  for (const id of ['radek1', 'radek2']) await db.docs.put({ key: row(id), content: JSON.stringify(proj('R', 'r')), updatedAt: old });
  const place = { title: 'R', loc: { kind: 'drive', fileId: 'GE' }, name: 'R', uid: 'uT', at: old, pending: false };
  for (const id of ['radek1', 'radek2']) ls.setItem(slotKey(id), JSON.stringify({ big: null, from: row(id), ...place }));
  await bigBackups().log!('radek1', { at: old - 1, content: JSON.stringify({ big: row('radek1'), ...place, at: old - 1, pending: true }), n: null }, null);
  const M = open('GEm');
  await M.backups.cleanup();
  await wait(50);
  eq('tidying the rows: the one a journal names stays, the other goes', [!!(await db.docs.get(row('radek1'))), !!(await db.docs.get(row('radek2')))], [true, false]);
  M.kill({});
}
{
  // Another window crashes while this one runs; its file is opened here right after
  await clean();
  const W = await begin('GF', 'drive', false);
  await W.store.flush();
  const N = open('GFn');
  await N.backups.start({ abandoned: false });
  W.type('vedle');
  await W.go(700);
  await wait(10);
  W.crash();
  await N.opener.openDrive({ id: 'GF', name: 'GF.aidraft.json' });
  eq('a window crashed beside this one: its last words are in the file opened here', texts(N.w.shown), ['původní', 'vedle']);
  N.kill({});
}
{
  // No row yet and the page ends before the one asked for is there: the journal still has it
  await clean();
  const real = bigBackups();
  const W = await begin('G9', 'memory', false, { big: { ...real, putNow: () => ({ key: 'wbak:zzz-nikdy-abc', stored: new Promise<boolean>(() => undefined) }) } });
  W.type('v žurnálu');
  await W.go(700);
  await wait(10);
  W.type('q'.repeat(5.4 * 1024 * 1024));
  W.writer.writeNow();
  W.kill(ls.snapshot());
  const N = open('G9n');
  await N.opener.restoreLast();
  eq('the page ended before the row asked for was there: the journal is read', texts(N.w.shown).slice(0, 2), ['původní', 'v žurnálu']);
  N.kill({});
}
{
  // … and when that row did get there, it counts: it was asked for after the journal
  await clean();
  const W = await begin('GH', 'memory', false);
  W.type('v žurnálu');
  await W.go(700);
  await wait(10);
  W.type('q'.repeat(5.4 * 1024 * 1024));
  const old = ls.snapshot();
  W.writer.writeNow();
  const disk = ls.snapshot();
  eq('(the backup names the row asked for, its own content is the one before)', [disk !== old, /"next":\["wbak:/.test(disk[slotKey(W.backups.id!)])], [true, true]);
  W.crash();
  await wait(40);
  ls = new FakeStorage(disk);
  const big = bigBackups();
  const j = await big.readLog!(W.backups.id!);
  // (Its journal as it was when the page ended.)
  await big.log!(W.backups.id!, { at: (JSON.parse(disk[slotKey(W.backups.id!)]) as BackupData).at! + 1, content: j!.n ? j!.content : JSON.stringify({ patch: null, rest: { loc: { kind: 'memory' }, name: 'Film', pending: false } }), n: j!.n ?? 'nx' }, { n: j!.n ?? 'nx', content: j!.base ?? JSON.stringify(proj('Film', 'starší')) });
  const N = open('GHn');
  await N.opener.restoreLast();
  eq('the row asked for at the end is there: it counts, not the journal before it', [texts(N.w.shown)[1], texts(N.w.shown).at(-1)?.length], ['v žurnálu', 'q'.repeat(5.4 * 1024 * 1024).length]);
  N.kill({});
}
{
  // A damaged backup never keeps a good file closed
  await clean();
  const text = JSON.stringify(proj('Dobrý', 'v souboru'));
  drive.set('GA', text);
  const N = open('GAn');
  await N.backups.start({ abandoned: false });
  const r = await N.opener.openBackupData({ project: { meta: { title: 'Dobrý' }, blocks: 5 }, loc: { kind: 'drive', fileId: 'GA' }, name: 'Dobrý', pending: true, at: 5, uid: 'uT' }, { onDiffers: 'unsaved' });
  eq('a damaged backup: the file is opened', [r.r, texts(N.w.shown)], [true, ['v souboru']]);
  N.kill({});
}

// ==================================================================== nothing long made again (#825)
for (const place of ['memory', 'drive'] as const) {
  await clean();
  const W = await begin(place === 'drive' ? 'H2' : 'H1', place, true);
  if (place === 'drive') await W.store.flush();
  W.type('první');
  await W.go(6000);
  if (place === 'drive') await W.store.flush();
  await W.backups.settled();
  const { stringify } = JSON;
  const long: string[] = []; // (who asked for it)
  JSON.stringify = ((...a: Parameters<typeof stringify>) => {
    const r = stringify(...a);
    if (r?.length > 1_000_000) long.push((new Error().stack ?? '').split('\n').slice(2, 7).map((l) => l.trim().split(' ')[1]).join(' < '));
    return r;
  }) as typeof stringify;
  try {
    for (let i = 0; i < 40; i++) {
      const b = [...W.w.shown.blocks];
      b[0] = { ...b[0], text: `${b[0].text}a` };
      W.w.shown = { ...W.w.shown, blocks: b };
      if (place === 'drive') W.store.changed();
      W.writer.changed();
      W.writer.schedule();
      await W.go(400);
    }
    await wait(2500); // (the store saves by a real timer)
    if (place === 'drive') await W.store.flush();
    await W.writer.write();
    await W.backups.settled();
  } finally {
    JSON.stringify = stringify;
  }
  eq(`writing in one paragraph of a big project (${place}): the rest is never converted again`, long, []);
  W.kill({});
}

// ==================================================================== to the letter (#825)
{
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  const bad: string[] = [];
  let whole = 0;
  for (let run = 0; run < 24; run++) {
    await clean();
    const large = run % 6 === 5;
    const W = open(`T${run}`);
    await W.backups.start();
    let p = proj('Náhodný', ...Array.from({ length: 3 + rnd(20) }, (_, i) => `řádek ${i} "é\u0301" ${'slovo '.repeat(rnd(30))}`), ...(large ? [BIG] : []));
    let at = Date.now();
    const data = (): BackupData => ({ project: p, loc: { kind: 'memory' }, name: 'Náhodný', dirty: true, guestPid: null, backupId: 'b', at: ++at, pending: run % 2 === 1 });
    await W.backups.write(data());
    const disk = ls.snapshot();
    let last = '';
    for (let i = 0; i < 15; i++) {
      const b = [...p.blocks];
      const k = rnd(b.length);
      if (rnd(4) === 0) b.splice(k, 0, { id: `n${run}-${i}`, type: 'action', text: 'x'.repeat(rnd(9) ? rnd(200) : 60_000) } as Block);
      else if (rnd(4) === 0 && b.length > 1 && b[k].text !== BIG) b.splice(k, 1);
      else if (rnd(6) === 0) b.reverse();
      else if (b[k].text !== BIG) b[k] = { ...b[k], text: `${b[k].text} ${i}` };
      p = { ...p, blocks: b, rev: rnd(3) ? p.rev : nextRev(p) };
      const d = data();
      if (rnd(3)) W.backups.log(d);
      else await W.backups.write(d);
      last = JSON.stringify(d);
      const raw = ls.getItem(slotKey(W.backups.id!))!;
      if (raw.startsWith('{"project":') && (JSON.parse(raw) as BackupData).at === d.at) {
        whole++;
        if (raw !== last) bad.push(`${run}/${i} whole`);
      }
    }
    await wait(10);
    W.kill(rnd(2) ? disk : {});
    const N = open(`T${run}n`);
    const t = await N.backups.start();
    const { big: _b, title: _t, ...got } = (t?.data ?? {}) as BackupData;
    if (JSON.stringify(got.project) !== JSON.stringify((JSON.parse(last) as BackupData).project) || got.at !== at) bad.push(`${run}`);
  }
  eq('random projects: the backup and what is read after a crash are the project to the letter', [bad, whole > 20], [[], true]);
}
{
  // A minute of writing: how much is written, a big project’s content never again
  for (const big of [false, true]) {
    await clean();
    const W = await begin(big ? 'M2' : 'M1', 'memory', big);
    const put = IDBObjectStore.prototype.put;
    const add = IDBObjectStore.prototype.add;
    const rows: Record<string, number> = {};
    let size = 0;
    const note = (v: { key?: string; content?: string }) => {
      const k = String(v?.key).split(':')[0];
      rows[k] = (rows[k] ?? 0) + 1;
      size += v?.content?.length ?? 0;
    };
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, v: never, ...a) {
      note(v);
      return put.call(this, v, ...a);
    };
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, v: never, ...a) {
      note(v);
      return add.call(this, v, ...a);
    };
    for (let i = 0; i < 300; i++) {
      const b = [...W.w.shown.blocks];
      b[0] = { ...b[0], text: `${b[0].text}a` };
      W.w.shown = { ...W.w.shown, blocks: b };
      W.writer.changed();
      W.writer.schedule();
      await W.go(200);
    }
    IDBObjectStore.prototype.put = put;
    IDBObjectStore.prototype.add = add;
    console.log(`     (a minute: ${JSON.stringify(rows)}, ${Math.round(size / 1000)} thousand characters)`);
    eq(`a minute of writing, ${big ? 'big' : 'usual'}: about two small records a second, the content not once more`, [rows.wlog > 60 && rows.wlog <= 135, rows.wbak ?? 0, (rows.wlog0 ?? 0) <= 1, size < 400_000], [true, 0, true, true]);
    W.kill({});
  }
}
{
  // Nothing of it goes to Drive
  await clean();
  const W = await begin('D1', 'drive', false);
  await W.store.flush();
  await db.sync_queue.clear();
  for (let i = 0; i < 20; i++) {
    W.writer.changed();
    await W.go(200);
  }
  await wait(10);
  eq('the journal sends nothing', await db.sync_queue.count(), 0);
  W.kill({});
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
