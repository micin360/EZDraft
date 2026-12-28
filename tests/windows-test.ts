// One instance, more windows (D-161, issue #334): what a window was opened for (take_launch), the order of
// its start (restore, then the file; import or open), and that a further window never takes another
// window's backup – only its own after a reload. The backups run over ONE fake localStorage and in-memory
// Web Locks (tests/fakes), as the windows of one desktop app share them.
import './offline-setup';
import { readFileSync } from 'node:fs';
import { FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { BackupData, END_BURST_MS, endedWith, FRONT_PREFIX, frontOrder, OPEN_PREFIX, slotKey, WindowBackups } from '../src/local/backup';
import { lockName } from '../src/local/projectlock';
// The import-only types (src/importcmd.ts IMPORT_ONLY – not loaded here: it pulls the PDF worker in).
const IMPORT_ONLY = /\.(pdf|docx|dotx|md|markdown)$/i;
import { afterRestore, endOfStart, frontWatcher, openNewWindow, parseLaunch, PLAIN_LAUNCH, reopenRoom, reopenWindows, RESTORE_WINDOWS, startPlan, takeLaunch, type Invoke } from '../src/windows';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ------------------------------------------------------------------ W1 – the command's answer
eq('W1 file + fresh', parseLaunch({ file: 'C:\\Scénáře\\Film.json', fresh: true }), { file: 'C:\\Scénáře\\Film.json', backup: null, fresh: true });
eq('W1 no file (null)', parseLaunch({ file: null, fresh: false }), { file: null, backup: null, fresh: false });
eq('W1 an empty file is none', parseLaunch({ file: '', fresh: true }), { file: null, backup: null, fresh: true });
eq('W1 only true is fresh', parseLaunch({ file: null, fresh: 'yes' }), { file: null, backup: null, fresh: false });
eq('W1 a window of the last run: its backup (#369)', parseLaunch({ file: null, backup: 'k3x9', fresh: true }), { file: null, backup: 'k3x9', fresh: true });
for (const bad of ['', 'v1', 'K3', 'a-b', '../x', 'a'.repeat(41), 7]) eq(`W1 backup ${JSON.stringify(bad)} → none`, parseLaunch({ file: null, backup: bad, fresh: true }).backup, null);
eq('W1 never a file and a backup: the file', parseLaunch({ file: '/d/a.json', backup: 'k3', fresh: true }), { file: '/d/a.json', backup: null, fresh: true });
eq('W1 the run of the app (#532): kept when it is one, else none', [parseLaunch({ file: null, fresh: true, run: '1a2c-18f3e9' }).run, ...['', 'A1', 'x y', 'a'.repeat(65), 7].map((run) => parseLaunch({ file: null, fresh: true, run }).run)], ['1a2c-18f3e9', undefined, undefined, undefined, undefined, undefined]);
for (const bad of [null, undefined, 'x', 3, [], { file: 7 }]) eq(`W1 unexpected answer ${JSON.stringify(bad)} → plain`, parseLaunch(bad).file, null);

// ------------------------------------------------------------------ W2 – asking for it
{
  const asked: string[] = [];
  const args: unknown[] = [];
  const invoke = (answer: unknown, fail = false): Invoke =>
    (async (cmd: string, a?: Record<string, unknown>) => {
      asked.push(cmd);
      args.push(a);
      if (fail) throw new Error('no command');
      return answer;
    }) as Invoke;
  eq('W2 browser / iPad: never asked, plain', [await takeLaunch(false, invoke({ file: 'a.json', fresh: true })), asked.length], [PLAIN_LAUNCH, 0]);
  eq('W2 desktop: the window\'s launch', await takeLaunch(true, invoke({ file: '/d/a.fountain', fresh: true })), { file: '/d/a.fountain', backup: null, fresh: true });
  eq('W2 asked by its command', asked, ['take_launch']);
  eq('W2 a failed command (an older app): plain, the start goes on', await takeLaunch(true, invoke(null, true)), PLAIN_LAUNCH);
  asked.length = 0;
  args.length = 0;
  await openNewWindow(invoke(undefined));
  eq('W2 Nové okno: its command, no file (the Hub)', [asked, args], [['new_window'], [{ file: null }]]);
  args.length = 0;
  await openNewWindow(invoke(undefined), 'C:\\a.json');
  eq('W2 a new window for a file', args, [{ file: 'C:\\a.json' }]);
  let thrown = false;
  await openNewWindow(invoke(undefined, true)).catch(() => (thrown = true));
  eq('W2 Nové okno that fails: thrown to be told', thrown, true);
  // The other windows of the last run (#369): a window each, at most RESTORE_WINDOWS with the first; a failed one skipped.
  args.length = 0;
  eq('W2 at most 4 windows restored (the owner\'s choice)', RESTORE_WINDOWS, 4);
  let failOn = 'b2';
  const some = (async (cmd: string, a?: Record<string, unknown>) => {
    args.push([cmd, a]);
    if (a?.backup === failOn) throw new Error('no window');
  }) as Invoke;
  eq('W2 reopened: each but the failed one', await reopenWindows(['b1', 'b2', 'b3', 'b4', 'b5'], some), 2);
  eq('W2 … a window per backup, best first, the rest left (the Hub)', args, [
    ['new_window', { file: null, backup: 'b1' }],
    ['new_window', { file: null, backup: 'b2' }],
    ['new_window', { file: null, backup: 'b3' }],
  ]);
  failOn = '';
  args.length = 0;
  eq('W2 none to reopen: no window', [await reopenWindows([], some), args.length], [0, 0]);
}

// ------------------------------------------------------------------ W3 – the start plan
eq('W3 a window of the last run: exactly its backup (#369)', startPlan({ file: null, backup: 'k3', fresh: true }, IMPORT_ONLY), { restore: { abandoned: false, only: 'k3' }, open: null });
eq('W3 first window, no file: the last project as before', startPlan({ file: null, backup: null, fresh: false }, IMPORT_ONLY), { restore: { abandoned: true }, open: null });
eq('W3 further window, no file: the Hub (nothing restored but its own)', startPlan({ file: null, backup: null, fresh: true }, IMPORT_ONLY), { restore: { abandoned: false }, open: null });
eq('W3 further window with a project', startPlan({ file: '/d/Film.json', backup: null, fresh: true }, IMPORT_ONLY), { restore: { abandoned: false }, open: { path: '/d/Film.json', how: 'open' } });
eq('W3 first window started with a file: the restore first, then the file', startPlan({ file: '/d/Film.fountain', backup: null, fresh: false }, IMPORT_ONLY), { restore: { abandoned: true }, open: { path: '/d/Film.fountain', how: 'open' } });
for (const f of ['/d/a.pdf', '/d/a.DOCX', '/d/a.md', '/d/a.markdown']) eq(`W3 ${f}: imported with the preview`, startPlan({ file: f, backup: null, fresh: true }, IMPORT_ONLY).open?.how, 'import');
for (const f of ['/d/a.json', '/d/a.fdx', '/d/a.txt', '/d/a.cau']) eq(`W3 ${f}: opened`, startPlan({ file: f, backup: null, fresh: true }, IMPORT_ONLY).open?.how, 'open');

eq('W3 the import-only types are those of importcmd.ts', readFileSync('src/importcmd.ts', 'utf8').includes(`export const IMPORT_ONLY = ${String(IMPORT_ONLY)};`), true);

// ------------------------------------------------------------------ W3b – after the restore
{
  const file = startPlan({ file: '/d/Film.json', backup: null, fresh: false }, IMPORT_ONLY);
  const none = startPlan({ file: null, backup: null, fresh: false }, IMPORT_ONLY);
  const s = (o: Partial<Parameters<typeof afterRestore>[1]> = {}) => ({ restored: false as boolean | 'stale', showingSample: true, collab: false, keep: false, ...o });
  eq('W3b nothing restored: the Hub, the file here', afterRestore(file, s()), { hub: true, open: file.open, newWindow: false });
  eq('W3b no file: just the Hub', afterRestore(none, s()), { hub: true, open: null, newWindow: false });
  eq('W3b a saved project restored: the file here (the project is saved when left)', afterRestore(file, s({ restored: true, showingSample: false })).newWindow, false);
  eq('W3b a restored project with unsaved work or a note: the file in a new window (no question about a project not seen)', afterRestore(file, s({ restored: true, showingSample: false, keep: true })), { hub: true, open: file.open, newWindow: true });
  eq('W3b the user opened a project during the start: no Hub, the file in a new window', afterRestore(file, s({ restored: 'stale', showingSample: false })), { hub: false, open: file.open, newWindow: true });
  eq('W3b stale but still the sample: the Hub, the file here', afterRestore(file, s({ restored: 'stale' })), { hub: true, open: file.open, newWindow: false });
  eq('W3b the collaboration test mode: no Hub', afterRestore(none, s({ collab: true })).hub, false);
  eq('#822 the file is the restored project itself, its rename just finished: that project, nothing opened again', afterRestore(file, s({ restored: true, showingSample: false, keep: true, here: true })), { hub: false, open: null, newWindow: false });
  eq('W3b keep without a file: nothing to open', afterRestore(none, s({ restored: true, keep: true })), { hub: true, open: null, newWindow: false });
}

// ------------------------------------------------------------------ W3c – the decided start (#602, D-214)
{
  const open = startPlan({ file: '/d/Film.json', backup: null, fresh: false }, IMPORT_ONLY).open;
  const imp = startPlan({ file: '/d/a.pdf', backup: null, fresh: false }, IMPORT_ONLY).open;
  const n = (o: object = {}) => ({ hub: true, open: null, newWindow: false, ...o }) as ReturnType<typeof afterRestore>;
  const s = (o: object = {}) => ({ restored: false, showingSample: true, late: false, hubVisible: false, ...o }) as Parameters<typeof endOfStart>[1];
  eq('W3c the usual start: the Hub with the focus, uncovered', endOfStart(n(), s()), { show: 'hub', focus: true, newWindow: false, uncover: true });
  eq('W3c a project file here: covered until it is open', endOfStart(n({ open }), s()), { show: 'hub', focus: true, newWindow: false, uncover: false });
  eq('W3c an import: its preview over the Hub', endOfStart(n({ open: imp }), s()).uncover, true);
  eq('W3c the file in a new window: uncovered here', endOfStart(n({ open, newWindow: true }), s()), { show: 'hub', focus: true, newWindow: true, uncover: true });
  eq('W3c the user opened a project meanwhile: nothing shown over it', endOfStart(n({ hub: false }), s({ restored: 'stale', showingSample: false })).show, 'nothing');
  eq('W3c the collaboration test mode: the project', endOfStart(n({ hub: false }), s()).show, 'project');
  eq('W3c late, the Hub still up: shown again without taking the focus', endOfStart(n(), s({ late: true, hubVisible: true })), { show: 'hub', focus: false, newWindow: false, uncover: true });
  eq('W3c late, the Hub left: the user stays, the file in a new window', endOfStart(n({ open }), s({ restored: true, showingSample: false, late: true })), { show: 'nothing', focus: false, newWindow: true, uncover: true });
}

// ------------------------------------------------------------------ W4 – backups of further windows
const bk = (title: string): BackupData => ({
  project: { meta: { title }, blocks: [{ id: 'b1', type: 'action', text: title }] },
  loc: { kind: 'memory' },
  name: title,
  dirty: true,
  guestPid: null,
  backupId: `id${title.toLowerCase()}`,
  at: Date.now(),
});
const titleOf = (d: BackupData | null | undefined) => (d?.project as { meta?: { title?: string } } | undefined)?.meta?.title ?? null;
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let n = 0;
  const win = (name: string, session = new FakeStorage()) => ({
    session,
    b: new WindowBackups({ storage: ls, session, locks: locks.client(name), newId: () => `${name}${++n}`, reloadWaitMs: 60 }),
  });
  // A window ended (crashed / closed) with unsaved work: its backup is abandoned.
  const A = win('a');
  await A.b.start();
  await A.b.write(bk('A'));
  const aId = A.b.id!;
  const before = ls.getItem(slotKey(aId));
  locks.crash('a');
  // A further window (Nové okno / a second start): nothing restored – the backup waits in the Hub.
  const F = win('f');
  eq('W4 a further window takes no abandoned backup', await F.b.start({ abandoned: false }), null);
  eq('W4 the abandoned backup untouched (bytes)', ls.getItem(slotKey(aId)), before);
  eq('W4 its lock free (the Hub can restore it)', locks.holder(lockName.backup(aId)), undefined);
  eq('W4 the further window has its own backup', !!F.b.id && F.b.id !== aId, true);
  // The further window writes, then its page reloads: its own work back.
  await F.b.write(bk('F'));
  const fId = F.b.id!;
  locks.crash('f'); // the page before is gone
  const F2 = win('f2', F.session);
  const own = await F2.b.start({ abandoned: false });
  eq('W4 a reload of a further window: its own backup', [titleOf(own?.data), own?.own], ['F', true]);
  eq('W4 … in its own key', F2.b.id, fId);
  // The first window of the next start of the app: the abandoned backup, as before (D-073).
  const M = win('m');
  const t = await M.b.start();
  eq('W4 the first window still restores the abandoned backup', titleOf(t?.data), 'A');
  t?.abandon();
}

// ------------------------------------------------------------------ W5 – without Web Locks (old WebKit)
{
  // The single key is the first window's, live: a further window never takes it (bytes untouched).
  const ls = new FakeStorage({});
  const first = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: null, newId: () => 'x1' });
  await first.start();
  await first.write(bk('Hlavní'));
  const keys = JSON.stringify(ls.snapshot());
  const further = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: null, newId: () => 'x2' });
  eq('W5 no locks: a further window takes nothing', await further.start({ abandoned: false }), null);
  eq('W5 … the first window\'s backup untouched', JSON.stringify(ls.snapshot()), keys);
  const next = new WindowBackups({ storage: ls, session: new FakeStorage(), locks: null, newId: () => 'x3' });
  eq('W5 the first window of a start: the single key as before', titleOf((await next.start())?.data), 'Hlavní');
}

// ------------------------------------------------------------------ W6 – the windows of the last run (#369)
eq('W6 endedWith: windows still open (a crash) – only those', endedWith({ a: '1', b: 'c100', c: 'p' }).sort(), ['a', 'c']);
eq('W6 endedWith: all closed – the last one and those closed just before it', endedWith({ a: 'c1000', b: 'c9000', c: 'c7000' }).sort(), ['b', 'c']);
eq('W6 endedWith: the burst is END_BURST_MS', [END_BURST_MS, endedWith({ a: `c${9000 - END_BURST_MS}`, b: 'c9000' }).sort(), endedWith({ a: `c${8999 - END_BURST_MS}`, b: 'c9000' })], [3000, ['a', 'b'], ['b']]);
eq('W6 endedWith: nothing marked / unreadable marks – none', [endedWith({}), endedWith({ a: 'x', b: 'c' })], [[], []]);
eq('W6 at most 3 other windows – 2 when the app was started with a file that opens in a new window', [reopenRoom(false), reopenRoom(true)], [3, 2]);
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-22T10:00:00.000Z');
  const win = (name: string, track = true, lockApi = locks.client(name)) =>
    new WindowBackups({ storage: ls, session: new FakeStorage(), locks: lockApi, newId: () => name, reloadWaitMs: 60, now: () => at, track });
  const marks = () => Object.fromEntries(Object.keys(ls.snapshot()).filter((k) => k.startsWith(OPEN_PREFIX)).sort().map((k) => [k.slice(OPEN_PREFIX.length), ls.getItem(k)]));
  const work = (title: string): BackupData => ({ ...bk(title), at: (at += 1000) });
  // The last run: four windows, each with unsaved work.
  const run = ['a', 'b', 'c', 'd'].map((n) => win(n));
  for (const [i, w] of run.entries()) {
    await w.start(i ? { abandoned: false } : {});
    await w.write(work(w.id!.toUpperCase()));
  }
  eq('W6 every window open now is marked', marks(), { a: '1', b: '1', c: '1', d: '1' });
  // The user closes D; a minute later the app crashes with A, B, C.
  await run[3].closing();
  locks.crash('d');
  eq('W6 a window closed: its time noted', marks().d, `c${at}`);
  at += 60_000;
  for (const n of ['a', 'b', 'c']) locks.crash(n);
  const dBytes = ls.getItem(slotKey('d'));
  // A window that is not the desktop app's marks nothing.
  const web = win('web', false);
  await web.start({ abandoned: false });
  await web.closing();
  locks.crash('web');
  eq('W6 without track: nothing marked', Object.keys(marks()), ['a', 'b', 'c', 'd']);
  // The locks can't be asked: the first window reads nothing (it can't tell whether other windows run).
  const q = locks.client('q');
  const blind = win('q', true, { ...q, query: () => Promise.reject(new Error('no query')) });
  const tq = await blind.start();
  tq?.abandon();
  eq('W6 locks not asked: no last run read, the marks untouched', [await blind.lastRunOthers(), marks().a, marks().d], [[], '1', `c${at - 60_000}`]);
  locks.crash('q');
  ls.removeItem(OPEN_PREFIX + 'q');
  // The next start: the first window restores the best of the windows the app ended with (the newest work: C) – never D.
  const M = win('m');
  const t = await M.start();
  eq('W6 the first window: the best of the last run\'s windows', titleOf(t?.data), 'C');
  t?.adopt();
  eq('W6 … the others wait for their windows, the closed one\'s mark gone', marks(), { a: 'p', b: 'p', c: '1' });
  eq('W6 the other windows to restore, best first – not the closed one', await M.lastRunOthers(3), ['b', 'a']);
  eq('W6 … asked once', await M.lastRunOthers(3), []);
  // A Nové okno meanwhile cleans nothing up the windows of the last run wait for.
  const X = win('x');
  await X.start({ abandoned: false });
  // Each in a window of its own (new_window with the backup): exactly that backup.
  const N1 = win('n1');
  const t1 = await N1.start({ abandoned: false, only: 'b' });
  eq('W6 a window of the last run: its backup', titleOf(t1?.data), 'B');
  t1?.adopt();
  const N2 = win('n2');
  eq('W6 a backup another window took meanwhile: nothing (the Hub)', [await N2.start({ abandoned: false, only: 'b' }), !!N2.id], [null, true]);
  eq('W6 … A still waits (a crash now restores it next time)', marks().a, 'p');
  const N3 = win('n3');
  const t3 = await N3.start({ abandoned: false, only: 'a' });
  t3?.adopt();
  eq('W6 every restored window marked in its backup', marks(), { a: '1', b: '1', c: '1', n2: '1', x: '1' });
  eq('W6 the closed window\'s backup untouched (bytes), its lock free', [ls.getItem(slotKey('d')) === dBytes, locks.holder(lockName.backup('d'))], [true, undefined]);
  // A reload of the first window next to others: the marks are not the last run's – nothing read or changed.
  const before = JSON.stringify(marks());
  const R = win('r');
  (await R.start())?.abandon();
  eq('W6 a first window next to running ones reads no last run', [await R.lastRunOthers(3), JSON.stringify({ ...marks(), r: undefined }) === JSON.stringify({ ...JSON.parse(before), r: undefined })], [[], true]);
  // The user closes the windows without a project; a minute later the rest.
  for (const w of [R, X, N2]) await w.closing();
  for (const n of ['r', 'x', 'n2']) locks.crash(n);
  at += 60_000;
  // „Zavřít všechna okna“: every window closes at once – all ended with the app.
  for (const w of [M, N1, N3]) {
    at += 100;
    await w.closing();
  }
  for (const n of ['m', 'n1', 'n3']) locks.crash(n);
  const M2 = win('m2');
  const t4 = await M2.start();
  t4?.adopt();
  eq('W6 all windows closed together: all restored', [t4!.info.id, ...(await M2.lastRunOthers(3))].sort(), ['a', 'b', 'c']);
  // Closed one after another: only the last one.
  const others = (await M2.lastRunOthers(3)).length ? [] : ['a', 'b', 'c'].filter((id) => id !== t4!.info.id);
  for (const [i, id] of others.entries()) {
    const P = win(`p${i}`);
    await P.start({ abandoned: false, only: id }).then((x) => x?.adopt());
    at += 1000;
    await P.closing();
    locks.crash(`p${i}`);
  }
  at += 60_000;
  await M2.closing();
  locks.crash('m2');
  const M3 = win('m3');
  const t5 = await M3.start();
  t5?.adopt();
  eq('W6 closed one by one: only the last window', [t5?.info.id === t4?.info.id, await M3.lastRunOthers(3)], [true, []]);
  locks.crash('m3');
  // Only a backup of a window: never the old single key or a name it never has.
  eq('W6 only: an id that is no backup\'s – nothing', [await win('o').start({ abandoned: false, only: 'v1' }), await win('o2').start({ abandoned: false, only: '../x' })], [null, null]);
  locks.crash('o');
  locks.crash('o2');
}
// The first window takes a backup and lets it go (kept #66, access declined, the user opened another project):
// never restored in another window too; one told about waits in the Hub (#369).
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-22T10:00:00.000Z');
  const win = (name: string) => new WindowBackups({ storage: ls, session: new FakeStorage(), locks: locks.client(name), newId: () => name, now: () => at, track: true });
  const ws = ['e', 'f', 'g'].map((n) => win(n));
  for (const [i, w] of ws.entries()) {
    await w.start(i ? { abandoned: false } : {});
    await w.write({ ...bk(w.id!.toUpperCase()), at: (at += 1000) });
  }
  ws[0].tell('e', JSON.parse(ls.getItem(slotKey('e'))!).at);
  for (const n of ['e', 'f', 'g']) locks.crash(n);
  const M = win('m');
  const t = await M.start();
  eq('W6 (the first window takes the newest: G)', titleOf(t?.data), 'G');
  t?.abandon();
  await new Promise((r) => setTimeout(r, 10)); // its lock let go
  eq('W6 let go by the first window: not in another window too; told about: the Hub', await M.lastRunOthers(3), ['f']);
  const markOf = (id: string) => ls.getItem(OPEN_PREFIX + id);
  eq('W6 … neither waits any more', [markOf('e'), markOf('g'), markOf('f')], [null, null, 'p']);
  eq('W6 only: a backup the user was told about – the Hub', await win('t').start({ abandoned: false, only: 'e' }), null);
  // The window of F takes it and lets it go (its project not opened): F waits no more (the Hub), never restored again.
  const N = win('n');
  const tf = await N.start({ abandoned: false, only: 'f' });
  eq('W6 (the window of F takes it)', titleOf(tf?.data), 'F');
  tf?.abandon();
  eq('W6 … let go: F waits no more', markOf('f'), null);
}
// The last run's windows on one saved file: the older backup is not cleaned up before its window takes it, and
// that window takes it although the file is open in the first one (the same file in two windows – #369).
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-22T10:00:00.000Z');
  const win = (name: string) => new WindowBackups({ storage: ls, session: new FakeStorage(), locks: locks.client(name), newId: () => name, now: () => at, track: true });
  const saved = (title: string): BackupData => ({ ...bk(title), loc: { kind: 'local', dir: '/d', file: 'Film.aidraft.json' }, dirty: false, pending: false, at: (at += 1000) });
  const P = win('p');
  await P.start();
  await P.write(saved('P'));
  const Q = win('q');
  await Q.start({ abandoned: false });
  await Q.write(saved('Q'));
  locks.crash('p');
  locks.crash('q');
  const M = win('m');
  const t = await M.start();
  t?.adopt();
  await M.settled();
  // Nové okno meanwhile: its clean-up must not remove P either.
  const X = win('x');
  await X.start({ abandoned: false });
  await new Promise((r) => setTimeout(r, 30));
  eq('W6 same file: the first window takes the newer backup', t?.info.id, 'q');
  eq('W6 … the older one kept for its window (not cleaned up as superseded)', [ls.getItem(slotKey('p')) !== null, await M.lastRunOthers(3)], [true, ['p']]);
  const N = win('n');
  const tn = await N.start({ abandoned: false, only: 'p' });
  eq('W6 … and taken by its window although the file is open in the first one', tn?.info.id, 'p');
  tn?.adopt();
  // No record of the last run (an older version of the app): as before – the best abandoned backup.
  const ls2 = new FakeStorage({});
  const l2 = new FakeLockHub();
  const old = new WindowBackups({ storage: ls2, session: new FakeStorage(), locks: l2.client('x'), newId: () => 'x', now: () => at });
  await old.start();
  await old.write(saved('X'));
  l2.crash('x');
  const first = new WindowBackups({ storage: ls2, session: new FakeStorage(), locks: l2.client('y'), newId: () => 'y', now: () => at, track: true });
  eq('W6 no marks (an older version): the best abandoned backup as before', (await first.start())?.info.id, 'x');
  eq('W6 … and no other windows', await first.lastRunOthers(3), []);
}

// ------------------------------------------------------------------ W7 – the window in front (#629)
eq('W7 frontOrder: the one in front last first, never in front left out', frontOrder(['a', 'b', 'c'], { a: '1', b: '1', c: '1' }, { a: '100', b: '300 50' }), ['b', 'a']);
eq('W7 frontOrder: in front only because the others were closed – what was before counts', frontOrder(['a', 'b', 'c'], { a: 'c1000', b: 'c1500', c: 'c2000' }, { a: '900 200', b: '1100 300', c: '1600 1550 400' }), ['a', 'c', 'b']);
eq('W7 frontOrder: only the windows the app ended with, unreadable times ignored', frontOrder(['a', 'b'], { a: '1', b: '1', x: 'c5' }, { a: 'x -3 7', b: '', x: '999' }), ['a']);
eq('W7 frontOrder: nothing known', frontOrder([], {}, {}), []);
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-24T10:00:00.000Z');
  const win = (name: string, track = true) => new WindowBackups({ storage: ls, session: new FakeStorage(), locks: locks.client(name), newId: () => name, now: () => at, track });
  const fronts = () => Object.keys(ls.snapshot()).filter((k) => k.startsWith(FRONT_PREFIX)).map((k) => k.slice(FRONT_PREFIX.length)).sort();
  const run = ['a', 'b', 'c'].map((n) => win(n));
  for (const [i, w] of run.entries()) {
    await w.start(i ? { abandoned: false } : {});
    await w.write({ ...bk(w.id!.toUpperCase()), at: (at += 1000) });
    w.inFront();
  }
  const web = win('web', false);
  await web.start({ abandoned: false });
  web.inFront();
  eq('W7 only the desktop app\'s windows note it', fronts(), ['a', 'b', 'c']);
  locks.crash('web');
  // A in front; then closed one right after another, each giving the next one the focus.
  at += 60_000;
  run[0].inFront();
  at += 5000;
  for (const [i, w] of run.entries()) {
    await w.closing();
    locks.crash('abc'[i]);
    at += 100;
    run[i + 1]?.inFront();
    at += 400;
  }
  const M = win('m');
  M.inFront((at += 1000)); // before it has its backup (a slow sign-in): noted with it
  const t = await M.start();
  eq('W7 the first window takes the one in front last (A), not the newest work (C)', titleOf(t?.data), 'A');
  t?.adopt();
  eq('W7 its time goes with it to the backup it continues in', [fronts(), ls.getItem(FRONT_PREFIX + 'a')], [['a', 'b', 'c'], String(at)]);
  eq('W7 the others as before, best first', await M.lastRunOthers(3), ['c', 'b']);
  for (let i = 0; i < 9; i++) M.inFront((at += 10));
  eq('W7 only its last times are kept', ls.getItem(FRONT_PREFIX + 'a'), [0, 10, 20, 30, 40].map((d) => at - d).join(' '));
  // B and C restored; C closed much earlier: its time goes at the next start. A crash: the last one in front.
  const B = win('b2');
  (await B.start({ abandoned: false, only: 'b' }))?.adopt();
  const C = win('c2');
  (await C.start({ abandoned: false, only: 'c' }))?.adopt();
  C.inFront((at += 1000));
  await C.closing();
  locks.crash('c2');
  B.inFront((at += 60_000));
  M.inFront((at += 1000)); // (B has the newer work)
  locks.crash('m');
  locks.crash('b2');
  const N = win('n');
  const tn = await N.start();
  eq('W7 after a crash: the one in front last', titleOf(tn?.data), 'A');
  eq('W7 a window closed before is forgotten', fronts(), ['a', 'b']);
  tn?.abandon();
  await new Promise((r) => setTimeout(r, 10)); // its lock let go
  // The one in front can't be restored (told about, #66): the one in front before it.
  locks.crash('n');
  ls.setItem(OPEN_PREFIX + 'a', '1');
  ls.setItem(OPEN_PREFIX + 'b', '1');
  const D = win('d');
  await D.start({ abandoned: false });
  await D.write({ ...bk('D'), at: (at += 1000) }); // the newest work, never in front
  locks.crash('d');
  win('t').tell('a', JSON.parse(ls.getItem(slotKey('a'))!).at);
  eq('W7 the one in front waits in the Hub: the one before it', titleOf((await win('o').start())?.data), 'B');
}
{
  // The app closed before the windows of the last run were restored (a question unanswered): all of them next time.
  eq('W7 endedWith: only waiting ones and those just closed', [endedWith({ a: 'c9000', b: 'p', c: 'p', d: 'c1000' }).sort(), endedWith({ b: 'p' }), endedWith({ a: 'c9000', b: 'p', e: '1' }).sort()], [['a', 'b', 'c'], ['b'], ['b', 'e']]);
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-24T10:00:00.000Z');
  const win = (name: string) => new WindowBackups({ storage: ls, session: new FakeStorage(), locks: locks.client(name), newId: () => name, now: () => at, track: true });
  const run = ['a', 'b', 'c'].map((n) => win(n));
  for (const [i, w] of run.entries()) {
    await w.start(i ? { abandoned: false } : {});
    await w.write({ ...bk(w.id!.toUpperCase()), at: (at += 1000) });
  }
  run[0].inFront((at += 1000));
  for (const n of ['a', 'b', 'c']) locks.crash(n);
  const M = win('m');
  (await M.start())?.adopt();
  at += 60_000;
  await M.closing();
  locks.crash('m');
  const M2 = win('m2');
  const t2 = await M2.start();
  eq('W7 … the one in front last again', titleOf(t2?.data), 'A');
  // Its question is still open as the app ends – and that of B in its window: none of them is lost.
  eq('W7 … and the others', await M2.lastRunOthers(3), ['c', 'b']);
  const B2 = win('b2');
  await B2.start({ abandoned: false, only: 'b' });
  await B2.closing();
  await M2.closing();
  for (const n of ['m2', 'b2']) locks.crash(n);
  const M3 = win('m3');
  const t3 = await M3.start();
  eq('W7 ended while asking: nothing lost', [titleOf(t3?.data), await M3.lastRunOthers(3)], ['A', ['c', 'b']]);
  // Its project being opened: it waits no more – one the app ends with would come back at every start.
  t3!.opening!();
  locks.crash('m3');
  const M4 = win('m4');
  eq('W7 ended while opening it: not opened again by itself', [titleOf((await M4.start())?.data) === 'A', (await M4.list()).some((b) => b.id === t3!.info.id)], [false, true]);
}
{
  // The window closed while its project was still being opened (a slow drive): that window is restored next time.
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-24T11:00:00.000Z');
  const win = (name: string) => new WindowBackups({ storage: ls, session: new FakeStorage(), locks: locks.client(name), newId: () => name, now: () => at, track: true });
  const A = win('a');
  await A.start();
  await A.write({ ...bk('A'), at });
  locks.crash('a');
  const next = async (n: string, how: (w: ReturnType<typeof win>, t: Awaited<ReturnType<ReturnType<typeof win>['start']>>) => void) => {
    const w = win(n);
    const t = await w.start();
    how(w, t);
    await w.closing();
    locks.crash(n);
    at += 60_000;
    return titleOf(t?.data);
  };
  const closed = await next('b', (_w, t) => t!.opening!());
  eq('W7 closed while opening: restored again', [closed, await next('c', (_w, t) => (t!.opening!(), t!.abandon()))], ['A', 'A']);
  eq('W7 … let go before: not', titleOf((await win('d').start())?.data) === 'A', false);
  locks.crash('d');
  // Opened, then another backup restored in the same window: only that one is the window closed.
  const Z = win('z');
  await Z.start({ abandoned: false });
  await Z.write({ ...bk('Z'), at: (at += 1000) });
  locks.crash('z');
  const E = win('e');
  const te = await E.start();
  te!.opening!();
  te!.adopt();
  (await E.take('a'))!.adopt();
  await E.closing();
  locks.crash('e');
  const F = win('f');
  eq('W7 … another one restored in it since: that one', [titleOf(te?.data), titleOf((await F.start())?.data), await F.lastRunOthers(3)], ['Z', 'A', []]);
  // Closed while it waited for its question, another one works on: it stays closed.
  const G = win('g');
  await G.start({ abandoned: false });
  await G.write({ ...bk('G'), at: (at += 1000) });
  await F.closing();
  locks.crash('f');
  at += 60_000;
  await G.closing();
  locks.crash('g');
  const H = win('h');
  eq('W7 closed while waiting to ask, another window working on: it stays closed', [titleOf((await H.start())?.data), await H.lastRunOthers(3)], ['G', []]);
}
{
  // The window in front, noted: once it is on the screen, and only when it stayed there.
  const noted: number[] = [];
  let focus = true;
  let hold: (() => void) | null = null;
  let hidden = true;
  const came = frontWatcher({ held: (f) => (hidden ? ((hold = f), true) : false), hasFocus: () => focus, note: (t) => noted.push(t), after: 20 });
  const pause = () => new Promise((r) => setTimeout(r, 60));
  came();
  await pause();
  eq('W7 frontWatcher: a hidden window notes nothing', noted.length, 0);
  hidden = false;
  hold!();
  await pause();
  eq('W7 frontWatcher: … then once it is shown', noted.length, 1);
  const from = Date.now();
  came();
  await pause();
  eq('W7 frontWatcher: the time it came, not the time it was noted', [noted.length, noted[1] - from < 15], [2, true]);
  came();
  focus = false;
  await pause();
  eq('W7 frontWatcher: not one that only passed by', noted.length, 2);
}
{
  // main.ts can't run here: the other windows only after what the file asked, the questions of the start in turn.
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r/g, '');
  const start = main.slice(main.indexOf('opener.restoreLast('));
  const at = (s: string) => start.indexOf(s);
  eq('W7 main.ts: the file first, then the other windows of the last run', at('await openLaunched(') > 0 && at('await openLaunched(') < at('reopenWindows('), true);
  eq('W7 main.ts: the questions of the start in turn', [/turn: inTurn,/.test(main), /locks: desktopWindows \? lockApiFrom\(window\) : null,/.test(main), /\.finally\(\(\) => \{[^}]*startOver\(\);/.test(start)], [true, true, true]);
  eq('W7 main.ts: in front noted in the backup', /frontWatcher\(\{[^\n]*note: \(at\) => backups\.inFront\(at\) \}\);\n  window\.addEventListener\('focus', cameInFront\);/.test(main), true);
  eq('W7 main.ts: a window the user opened asks at once, one left too', [/if \(l\.fresh && !l\.backup\) askFirst\(\);/.test(main), /startLeft: \(\) => startOver\(true\),/.test(main)], [true, true]);
  const rust = readFileSync('src-tauri/src/windows.rs', 'utf8');
  eq('W7 windows.rs: a window of the last run comes up behind', [rust.includes('let behind = backup.is_some();'), rust.includes('config.focus = !behind;'), rust.includes('prepare(&win, behind)')], [true, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
