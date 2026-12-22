// One instance, more windows (D-161, issue #334): what a window was opened for (take_launch), the order of
// its start (restore, then the file; import or open), and that a further window never takes another
// window's backup – only its own after a reload. The backups run over ONE fake localStorage and in-memory
// Web Locks (tests/fakes), as the windows of one desktop app share them.
import './offline-setup';
import { readFileSync } from 'node:fs';
import { FakeLockHub } from './fakes/locks';
import { FakeStorage } from './fakes/storage';
import { BackupData, slotKey, WindowBackups } from '../src/local/backup';
import { lockName } from '../src/local/projectlock';
// The import-only types (src/importcmd.ts IMPORT_ONLY – not loaded here: it pulls the PDF worker in).
const IMPORT_ONLY = /\.(pdf|docx|dotx|md|markdown)$/i;
import { afterRestore, openNewWindow, parseLaunch, PLAIN_LAUNCH, startPlan, takeLaunch, type Invoke } from '../src/windows';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ------------------------------------------------------------------ W1 – the command's answer
eq('W1 file + fresh', parseLaunch({ file: 'C:\\Scénáře\\Film.json', fresh: true }), { file: 'C:\\Scénáře\\Film.json', fresh: true });
eq('W1 no file (null)', parseLaunch({ file: null, fresh: false }), { file: null, fresh: false });
eq('W1 an empty file is none', parseLaunch({ file: '', fresh: true }), { file: null, fresh: true });
eq('W1 only true is fresh', parseLaunch({ file: null, fresh: 'yes' }), { file: null, fresh: false });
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
  eq('W2 desktop: the window\'s launch', await takeLaunch(true, invoke({ file: '/d/a.fountain', fresh: true })), { file: '/d/a.fountain', fresh: true });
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
}

// ------------------------------------------------------------------ W3 – the start plan
eq('W3 first window, no file: the last project as before', startPlan({ file: null, fresh: false }, IMPORT_ONLY), { restore: { abandoned: true }, open: null });
eq('W3 further window, no file: the Hub (nothing restored but its own)', startPlan({ file: null, fresh: true }, IMPORT_ONLY), { restore: { abandoned: false }, open: null });
eq('W3 further window with a project', startPlan({ file: '/d/Film.json', fresh: true }, IMPORT_ONLY), { restore: { abandoned: false }, open: { path: '/d/Film.json', how: 'open' } });
eq('W3 first window started with a file: the restore first, then the file', startPlan({ file: '/d/Film.fountain', fresh: false }, IMPORT_ONLY), { restore: { abandoned: true }, open: { path: '/d/Film.fountain', how: 'open' } });
for (const f of ['/d/a.pdf', '/d/a.DOCX', '/d/a.md', '/d/a.markdown']) eq(`W3 ${f}: imported with the preview`, startPlan({ file: f, fresh: true }, IMPORT_ONLY).open?.how, 'import');
for (const f of ['/d/a.json', '/d/a.fdx', '/d/a.txt', '/d/a.cau']) eq(`W3 ${f}: opened`, startPlan({ file: f, fresh: true }, IMPORT_ONLY).open?.how, 'open');

eq('W3 the import-only types are those of importcmd.ts', readFileSync('src/importcmd.ts', 'utf8').includes(`export const IMPORT_ONLY = ${String(IMPORT_ONLY)};`), true);

// ------------------------------------------------------------------ W3b – after the restore
{
  const file = startPlan({ file: '/d/Film.json', fresh: false }, IMPORT_ONLY);
  const none = startPlan({ file: null, fresh: false }, IMPORT_ONLY);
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
