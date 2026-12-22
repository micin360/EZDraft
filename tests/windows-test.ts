// One instance, more windows (D-161, issue #334): what a window was opened for (take_launch), the order of
// its start (restore, then the file; import or open), and that a further window never takes another
// window's backup – only its own after a reload. The backups run over ONE fake localStorage and in-memory
// Web Locks (tests/fakes), as the windows of one desktop app share them.
import './offline-setup';
import { readFileSync } from 'node:fs';
import { FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { BackupData, OPEN_PREFIX, slotKey, WindowBackups } from '../src/local/backup';
import { lockName } from '../src/local/projectlock';
// The import-only types (src/importcmd.ts IMPORT_ONLY – not loaded here: it pulls the PDF worker in).
const IMPORT_ONLY = /\.(pdf|docx|dotx|md|markdown)$/i;
import { afterRestore, openNewWindow, parseLaunch, PLAIN_LAUNCH, reopenWindows, RESTORE_WINDOWS, startPlan, takeLaunch, type Invoke } from '../src/windows';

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
  eq('W3b keep without a file: nothing to open', afterRestore(none, s({ restored: true, keep: true })), { hub: true, open: null, newWindow: false });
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
{
  const ls = new FakeStorage({});
  const locks = new FakeLockHub();
  let at = Date.parse('2026-12-22T10:00:00.000Z');
  const win = (name: string, track = true, session = new FakeStorage()) => ({
    session,
    b: new WindowBackups({ storage: ls, session, locks: locks.client(name), newId: () => name, reloadWaitMs: 60, now: () => at, track }),
  });
  const marks = () => Object.keys(ls.snapshot()).filter((k) => k.startsWith(OPEN_PREFIX)).map((k) => k.slice(OPEN_PREFIX.length)).sort();
  const work = (title: string): BackupData => ({ ...bk(title), at: (at += 1000) });
  // The last run: four windows, each with unsaved work.
  const run = [win('a'), win('b'), win('c'), win('d')];
  for (const [i, w] of run.entries()) {
    await w.b.start(i ? { abandoned: false } : {});
    await w.b.write(work(w.b.id!.toUpperCase()));
  }
  eq('W6 every window open now is marked', marks(), ['a', 'b', 'c', 'd']);
  // The user closes D while others run: not restored next time; its backup waits in the Hub.
  await run[3].b.closing();
  locks.crash('d');
  eq('W6 a window closed by the user: unmarked', marks(), ['a', 'b', 'c']);
  const dBytes = ls.getItem(slotKey('d'));
  // The app ends (a crash – or its windows closed by the system): the rest stay marked.
  for (const n of ['a', 'b', 'c']) locks.crash(n);
  eq('W6 the app ended: its windows stay marked', marks(), ['a', 'b', 'c']);
  // A window that is not the desktop app's marks nothing.
  const web = win('web', false);
  await web.b.start({ abandoned: false });
  eq('W6 without track: nothing marked', marks(), ['a', 'b', 'c']);
  await web.b.closing();
  locks.crash('web');
  // The next start: the first window restores the best of the windows marked (the newest work: C) – never D.
  const M = win('m');
  const t = await M.b.start();
  eq('W6 the first window: the best of the last run\'s windows', titleOf(t?.data), 'C');
  t?.adopt();
  eq('W6 … the marks of the last run read once: only this window\'s now', marks(), ['c']);
  eq('W6 the other windows to restore, best first – not the closed one', await M.b.lastRunOthers(), ['b', 'a']);
  eq('W6 … asked once', await M.b.lastRunOthers(), []);
  // Each in a window of its own (new_window with the backup): exactly that backup.
  const N1 = win('n1');
  const t1 = await N1.b.start({ abandoned: false, only: 'b' });
  eq('W6 a window of the last run: its backup', titleOf(t1?.data), 'B');
  t1?.adopt();
  const N2 = win('n2');
  const t2 = await N2.b.start({ abandoned: false, only: 'b' });
  eq('W6 a backup another window took meanwhile: nothing (the Hub)', [t2, !!N2.b.id], [null, true]);
  eq('W6 … the restored windows marked (each in its backup)', marks(), ['b', 'c', 'n2']);
  eq('W6 the closed window\'s backup untouched (bytes), its lock free', [ls.getItem(slotKey('d')) === dBytes, locks.holder(lockName.backup('d'))], [true, undefined]);
  // A reload of the first window next to others: the marks are not the last run's – nothing read or reset.
  const R = win('r');
  await R.b.start();
  eq('W6 a first window next to running ones reads no last run', [await R.b.lastRunOthers(), marks().includes('b')], [[], true]);
  // Closing: unmarked while others run; the last window stays marked (closing it ends the app).
  for (const w of [R, N2, N1]) {
    await w.b.closing();
    locks.crash(w === R ? 'r' : w === N2 ? 'n2' : 'n1');
  }
  eq('W6 closed one by one while the first window runs: all unmarked', marks(), ['c']);
  await M.b.closing();
  locks.crash('m');
  eq('W6 the last window closed (the app ends) stays marked', marks(), ['c']);
  // Only a backup of a window: never the old single key or a name it never has.
  const O = win('o');
  eq('W6 only: an id that is no backup\'s – nothing', [await O.b.start({ abandoned: false, only: 'v1' }), await win('o2').b.start({ abandoned: false, only: '../x' })], [null, null]);
  locks.crash('o');
  locks.crash('o2');
  // Told about (#66): it waits in the Hub, also as a window of the last run.
  const told = win('t');
  const a = await told.b.take('a');
  eq('W6 (the backup A is still there)', titleOf(a?.data), 'A');
  a?.abandon();
  told.b.tell('a', JSON.parse(ls.getItem(slotKey('a'))!).at);
  eq('W6 only: a backup the user was told about – the Hub', await win('t2').b.start({ abandoned: false, only: 'a' }), null);
  locks.crash('t');
  locks.crash('t2');
}
// The last run's windows on one saved file: the older backup is not cleaned up before its window takes it (#369).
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
  await new Promise((r) => setTimeout(r, 30));
  eq('W6 same file: the first window takes the newer backup', t?.info.id, 'q');
  eq('W6 … the older one kept for its window (not cleaned up as superseded)', [ls.getItem(slotKey('p')) !== null, await M.lastRunOthers()], [true, ['p']]);
  // No record of the last run (an older version of the app): as before – the best abandoned backup.
  const ls2 = new FakeStorage({});
  const l2 = new FakeLockHub();
  const old = new WindowBackups({ storage: ls2, session: new FakeStorage(), locks: l2.client('x'), newId: () => 'x', now: () => at });
  await old.start();
  await old.write(saved('X'));
  l2.crash('x');
  const first = new WindowBackups({ storage: ls2, session: new FakeStorage(), locks: l2.client('y'), newId: () => 'y', now: () => at, track: true });
  eq('W6 no marks (an older version): the best abandoned backup as before', (await first.start())?.info.id, 'x');
  eq('W6 … and no other windows', await first.lastRunOthers(), []);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
