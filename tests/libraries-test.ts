// Project libraries (D-164, issue #368): the command's list, adding only the folder picked in the dialog
// (with the warning before a disk, the home or the apps' data – D-126: „Přesto povolit“ adds it, anything
// else adds nothing), removing, and the texts. The app's side (the stored list) has Rust tests.
import { addLibrary, nameOf, parseLibraries, removedNote, removeLibrary, type Invoke } from '../src/libraries';
import type { FolderPickIO, PickedFolder } from '../src/local/access';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ------------------------------------------------------------------ L1 – the list
eq('L1 the list', parseLibraries([{ path: 'D:\\Scénáře', available: true }, { path: '/mnt/x', available: false }]), [
  { path: 'D:\\Scénáře', available: true },
  { path: '/mnt/x', available: false },
]);
for (const bad of [null, {}, 'x', [null, 3, { path: '' }, { path: 7 }]]) eq(`L1 unexpected ${JSON.stringify(bad)} → none`, parseLibraries(bad), []);
eq('L1 available only when true', parseLibraries([{ path: '/a', available: 'yes' }])[0].available, false);

// ------------------------------------------------------------------ L2 – adding through the dialog
function fakes(picks: (PickedFolder | null)[], warn: 'narrower' | 'allow' | 'cancel' = 'cancel') {
  const log: string[] = [];
  const io: FolderPickIO = {
    pick: async (o) => {
      log.push(`pick ${o.defaultPath ?? '-'}`);
      return picks.shift() ?? null;
    },
    grant: async (p) => void log.push(`grant ${p}`),
    refs: async () => ({ home: 'C:\\Users\\jana', appData: ['C:\\Users\\jana\\AppData\\Roaming\\org.aidraft.app'] }),
    warn: async () => {
      log.push('warn');
      return warn;
    },
    unsupported: async () => void log.push('unsupported'),
  };
  const invoke = (async (cmd: string, a?: Record<string, unknown>) => {
    log.push(`${cmd} ${JSON.stringify(a ?? {})}`);
    return [{ path: a?.path, available: true }];
  }) as Invoke;
  return { io, invoke, log };
}
const pf = (path: string): PickedFolder => ({ path, real: path });
{
  const f = fakes([pf('D:\\Scénáře')]);
  const r = await addLibrary(f.io, {}, f.invoke);
  eq('L2 a folder picked: added (never granted for the run only)', [r, f.log], [[{ path: 'D:\\Scénáře', available: true }], ['pick -', 'library_add {"path":"D:\\\\Scénáře"}']]);
}
{
  const f = fakes([null]);
  eq('L2 cancelled: nothing added', [await addLibrary(f.io, {}, f.invoke), f.log], [null, ['pick -']]);
}
{
  const f = fakes([pf('C:\\Users\\jana')], 'allow');
  const r = await addLibrary(f.io, {}, f.invoke);
  eq('L2 the home folder: warned, „Přesto povolit“ adds it (D-126)', [r?.[0]?.path, f.log], ['C:\\Users\\jana', ['pick -', 'warn', 'library_add {"path":"C:\\\\Users\\\\jana"}']]);
}
{
  const f = fakes([pf('D:\\')], 'cancel');
  eq('L2 a disk, warning cancelled: nothing added, the pick forgotten', [await addLibrary(f.io, {}, f.invoke), f.log], [null, ['pick -', 'warn', 'grant null']]);
}
{
  const f = fakes([pf('C:\\Users\\jana\\AppData\\Roaming\\org.aidraft.app'), pf('D:\\Film')], 'narrower');
  const r = await addLibrary(f.io, { start: '\\\\server\\share' }, f.invoke);
  eq('L2 the apps’ data: a narrower folder picked instead', [r?.[0]?.path, f.log.filter((l) => !l.startsWith('warn'))], [
    'D:\\Film',
    ['pick \\\\server\\share', 'pick C:\\Users\\jana\\AppData\\Roaming\\org.aidraft.app', 'library_add {"path":"D:\\\\Film"}'],
  ]);
}
{
  const f = fakes([pf('D:\\Film')]);
  const failing = (async (cmd: string) => {
    f.log.push(cmd);
    throw new Error('tuto složku uživatel v dialogu nevybral');
  }) as Invoke;
  let err = '';
  await addLibrary(f.io, {}, failing).catch((e: Error) => (err = e.message));
  eq('L2 refused by the app: thrown (told), nothing claimed', err, 'tuto složku uživatel v dialogu nevybral');
}

// ------------------------------------------------------------------ L3 – removing, texts
{
  const calls: unknown[] = [];
  const invoke = (async (cmd: string, a?: Record<string, unknown>) => {
    calls.push([cmd, a]);
    return [];
  }) as Invoke;
  eq('L3 removed by its path', [await removeLibrary('D:\\Film', invoke), calls], [[], [['library_remove', { path: 'D:\\Film' }]]]);
}
eq('L3 a folder’s name', [nameOf('D:\\Scénáře\\Film\\'), nameOf('/mnt/x'), nameOf('D:\\')], ['Film', 'x', 'D:']);
eq('L3 removing tells when the access ends', removedNote('D:\\Film').includes('po zavření'), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
