// Access to project files outside Documents / Desktop / Downloads (#115): the refusal recognised, one
// dialog per run, and opening / restoring never binds to a file that can't be reached (the real
// ProjectOpener with fake hosts – what is checked is what was switched, loaded and bound).
import './offline-setup';
import { normalizeProject, newProject } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// Tauri: the path helpers; the app's folder commands and the message dialog answered from `tauriScript`
// and logged in `tauriLog` (the gate's own dialogs are the fake IO below).
const tauriLog: string[] = [];
const tauriScript: Record<string, unknown[]> = {};
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: { paths?: string[] }) {
    if (cmd === 'plugin:path|join') return args.paths!.join('/');
    if (cmd === 'plugin:path|basename') return String((args as { path?: string }).path).split('/').pop();
    if (cmd === 'plugin:path|dirname') return String((args as { path?: string }).path).split('/').slice(0, -1).join('/');
    if (cmd in tauriScript) {
      tauriLog.push(`${cmd} ${JSON.stringify(args)}`);
      return tauriScript[cmd].shift();
    }
    throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
  },
};

const { AccessGate, FileForbidden, isForbidden, OUTSIDE_SCOPE, shownPath, wideFolder, wideWarning, wideAnswer, pickFolderChecked, tauriFolderIO, noFolderPicker } = await import('../src/local/access');
const { ACCESS_KEPT, ACCESS_KEPT_NO_GATE, OpenAttempts, ProjectOpener, detachedMessage } = await import('../src/opening');

// ---------------------------------------------------------------- the refusal
eq('isForbidden: the plugin (release, debug), our error, the command marked scope', [
  isForbidden('forbidden path: D:\\Scénáře\\a.aidraft.json'),
  isForbidden('forbidden path: D:/a.json, maybe it is not allowed on the scope for `allow-read-text-file` permission'),
  isForbidden(new Error('forbidden path: /x')),
  isForbidden(new FileForbidden('/x')),
  isForbidden({ kind: 'forbidden', why: OUTSIDE_SCOPE, scope: true }),
  isForbidden({ kind: 'copyfailed', why: 'sem kopii aplikace uložit nesmí', scope: true }),
], [true, true, true, true, true, true]);
eq('isForbidden: never another refusal', [
  isForbidden({ kind: 'forbidden', why: 'není to soubor' }),
  isForbidden({ kind: 'forbidden', why: OUTSIDE_SCOPE }),
  isForbidden('fs.read_text_file not allowed. Permissions associated with this command: fs:allow-read-text-file'),
  isForbidden(new Error('soubor neexistuje')),
  isForbidden(null),
], [false, false, false, false, false]);

// ---------------------------------------------------------------- the gate
type Script = { explain: boolean[]; pick: (string | null)[] };
function fakeIO(allowed: Set<string>, script: Script, grantOnPick = true) {
  const log: string[] = [];
  return {
    log,
    io: {
      can: async (p: string) => allowed.has(p),
      explain: async (text: string) => {
        log.push(`explain:${text.split('\n').pop()}`);
        await new Promise((r) => setTimeout(r, 1));
        return script.explain.shift() ?? false;
      },
      pick: async (o: { defaultPath: string; directory: boolean }) => {
        log.push(`pick:${o.directory ? 'dir' : 'file'}:${o.defaultPath}`);
        const r = script.pick.shift() ?? null;
        // The dialog grants what was picked (a folder: everything in it).
        if (r && grantOnPick) {
          allowed.add(r);
          if (o.directory) for (const p of ['D:/S/P/P.aidraft.json', 'D:/S/P', 'D:/S']) if (p.startsWith(r)) allowed.add(p);
        }
        return r;
      },
    },
  };
}
{
  const allowed = new Set<string>();
  const { io, log } = fakeIO(allowed, { explain: [true], pick: ['D:/S/a.json'] });
  const g = new AccessGate(io);
  const rs = await Promise.all([g.file('D:/S/a.json', { auto: true }), g.file('D:/S/a.json', { auto: false }), g.file('D:/S/a.json', { auto: true })]);
  eq('three requests at once: one dialog, all reachable', [rs.map((r) => r.kind), log.length], [['same', 'same', 'same'], 2]);
}
{
  const allowed = new Set<string>();
  const { io, log } = fakeIO(allowed, { explain: [false, true], pick: [null] });
  const g = new AccessGate(io);
  const a = await g.file('D:/S/b.json', { auto: true });
  const b = await g.file('D:/S/b.json', { auto: true });
  eq('declined: an automatic request does not ask again', [a.kind, b.kind, log.length], ['cancel', 'cancel', 1]);
  const c = await g.file('d:\\S\\B.json', { auto: false });
  eq('the user\'s own action asks again (picked nothing: cancel)', [c.kind, log.length], ['cancel', 3]);
}
{
  // Declined before, waiting behind a question that allows it: reachable, never taken for declined.
  const allowed = new Set<string>();
  const { io, log } = fakeIO(allowed, { explain: [false, false, true], pick: ['D:/S'] });
  const g = new AccessGate(io);
  const no = [(await g.file('D:/S/P/P.aidraft.json', { auto: true })).kind, await g.folder('D:/S/P', { auto: true, why: 'x' })];
  const [up, file, dir] = await Promise.all([g.folder('D:/S', { auto: false, why: 'x' }), g.file('D:/S/P/P.aidraft.json', { auto: true }), g.folder('D:/S/P', { auto: true, why: 'x' })]);
  eq('declined, then allowed by the question before it', [no, up, file.kind, dir, log.length], [['cancel', false], true, 'same', true, 4]);
}
{
  // Windows starting together (#629): the whole question waits for its turn; allowed meanwhile = not asked.
  const allowed = new Set<string>();
  const { io, log } = fakeIO(allowed, { explain: [true, false], pick: ['D:/S/a.json'] });
  let go!: () => void;
  const before = new Promise<void>((r) => (go = r));
  const g = new AccessGate({ ...io, turn: async (ask) => (await before, ask()) });
  const a = g.file('D:/S/a.json', { auto: true });
  await new Promise((r) => setTimeout(r, 5));
  eq('another window asks: nothing asked yet', log, []);
  allowed.add('D:/S/ok.json');
  const open = Promise.all([g.file('D:/S/ok.json', { auto: false }).then((r) => r.kind), g.folder('D:/S/ok.json', { auto: false, why: 'x' })]);
  eq('… a reachable file opens meanwhile', await Promise.race([open, new Promise((r) => setTimeout(r, 200))]), ['same', true]);
  go();
  eq('its turn: asked and picked', [(await a).kind, log.length], ['same', 2]);
  const late = (await new AccessGate({ ...io, turn: async (ask) => (allowed.add('D:/S/x.json'), ask()) }).file('D:/S/x.json', { auto: true })).kind;
  const dir = await new AccessGate({ ...io, turn: async (ask) => (allowed.add('D:/S/X'), ask()) }).folder('D:/S/X', { auto: true, why: 'x' });
  eq('allowed while waiting: not asked', [late, dir, log.length], ['same', true, 2]);
  const g2 = new AccessGate({ ...io, turn: (ask) => ask() });
  const old = await g2.file('D:/S/old.json', { auto: true, still: () => false });
  eq('no longer wanted: not asked', [old.kind, log.length], ['cancel', 2]);
  await g2.file('D:/S/old.json', { auto: true, still: () => true });
  eq('… nor taken for declined', log.length, 3);
}
{
  // The same file picked through another path (a mapped drive): reachable afterwards = the same.
  const allowed = new Set<string>();
  const io = {
    can: async (p: string) => allowed.has(p),
    explain: async () => true,
    pick: async () => {
      allowed.add('D:/S/c.json'); // the dialog grants the real path behind \\server\S\c.json
      return '\\\\server\\S\\c.json';
    },
  };
  eq('the same file under another path: same', (await new AccessGate(io).file('D:/S/c.json', { auto: false })).kind, 'same');
}
{
  const allowed = new Set<string>();
  const { io } = fakeIO(allowed, { explain: [true], pick: ['E:/jiny.json'] });
  const g = new AccessGate(io);
  eq('another file picked: other (the original stays unreachable)', [await g.file('D:/S/d.json', { auto: false }), allowed.has('D:/S/d.json')], [{ kind: 'other', path: 'E:/jiny.json' }, false]);
}
{
  const allowed = new Set<string>();
  const { io, log } = fakeIO(allowed, { explain: [true, true], pick: ['D:/', 'E:/'] });
  const g = new AccessGate(io);
  eq('folder: one above picked – reachable', [await g.folder('D:/S', { auto: false, why: 'x' }), log[1]], [true, 'pick:dir:D:/S']);
  eq('folder: an unrelated one picked – not granted', await g.folder('F:/T', { auto: false, why: 'x' }), false);
  eq('folder reachable already: no dialog', [await g.folder('D:/S', { auto: true, why: 'x' }), log.length], [true, 4]);
}

// ---------------------------------------------------------------- opening without access
function opener(a: { kind: 'same' } | { kind: 'other'; path: string } | { kind: 'cancel' }, gate = true, peekFails = false, reads = false) {
  const log: string[] = [];
  let loc: unknown = { kind: 'memory' };
  const store = {
    snapshot: () => ({}),
    restoreAfterFailedOpen: () => log.push('restored'),
    get locKey() {
      return 'x';
    },
    get loc() {
      return loc;
    },
    set: (l: unknown) => {
      loc = l;
      log.push(`bound:${(l as { kind: string }).kind}`);
    },
    peekLocal: async (p: string) => {
      log.push(`peek:${p}`);
      if (peekFails) throw 'forbidden path: ' + p;
      return JSON.stringify(newProject());
    },
    movedOff: async () => null,
    openLocal: async (p: string) => {
      log.push(`read:${p}`);
      if (reads) return JSON.stringify(newProject());
      throw 'forbidden path: ' + p;
    },
    claimLock: async () => true,
    changed: () => log.push('changed'),
    restoredFromBackup: () => log.push('changed'),
    localBase: async () => '/Dokumenty/AIDraft',
  };
  let project = newProject();
  const attempts = new OpenAttempts({ project: () => project, store: store as never });
  const h = {
    store,
    attempts,
    backups: {} as never,
    writer: { hold: () => () => undefined, continueFrom: () => log.push('continue') } as never,
    load: (p: typeof project, same = false) => {
      project = p;
      if (same) log.push('load:same');
      log.push(`load:${p.blocks[0]?.text ?? ''}`);
    },
    afterOpen: () => log.push('afterOpen'),
    beforeSwitch: async (same = false) => (log.push(same ? 'beforeSwitch:same' : 'beforeSwitch'), true),
    setDirty: (d: boolean) => log.push(`dirty:${d}`),
    setPendingShared: () => undefined,
    notify: (m: string) => log.push(`notify:${m.split('\n')[0]}`),
    addRecent: (p: string) => log.push(`recent:${p}`),
    errMsg: (e: unknown) => String(e),
    access: gate ? { file: async (p: string, o: { auto: boolean }) => (log.push(`ask:${p}${o.auto ? ':auto' : ''}`), a) } : undefined,
  };
  return { o: new ProjectOpener(h as never), log, loc: () => loc };
}
{
  const { o, log } = opener({ kind: 'cancel' });
  await o.openPath('D:/S/P/P.aidraft.json');
  eq('openPath, access cancelled: nothing switched, nothing read', log, ['ask:D:/S/P/P.aidraft.json']);
}
{
  const { o, log } = opener({ kind: 'other', path: 'E:/Q.aidraft.json' });
  await o.openPath('D:/S/P/P.aidraft.json').catch(() => undefined);
  const r = opener({ kind: 'same' }, true, true);
  const err = await r.o.openPath('D:/S/P/P.aidraft.json').then(() => null, (e) => e);
  eq('#229 openPath, no access found when reading it: never left, told once, rethrown', [r.log, err !== null], [['ask:D:/S/P/P.aidraft.json', 'peek:D:/S/P/P.aidraft.json', 'notify:Soubor se nepodařilo otevřít.'], true]);
  eq('openPath, another file picked: that one is opened (never the original)', log.slice(0, 4), ['ask:D:/S/P/P.aidraft.json', 'peek:E:/Q.aidraft.json', 'beforeSwitch', 'read:E:/Q.aidraft.json']);
}

{
  // #761: the file open here opened again is the same project
  const { o, log } = opener({ kind: 'same' }, true, false, true);
  (o as unknown as { h: { store: { set(l: unknown): void } } }).h.store.set({ kind: 'local', dir: 'D:/S/P', file: 'P.aidraft.json' });
  await o.openPath('D:/S/P/P.aidraft.json').catch(() => undefined);
  await o.openPath('D:/S/P/Q.aidraft.json').catch(() => undefined);
  eq('#761 openPath: the file open already is left as the same project, another one is asked about', log.filter((l) => /^beforeSwitch|:same$/.test(l)), ['beforeSwitch:same', 'load:same', 'beforeSwitch']);
}

const backup = (pending: boolean) => {
  const p = normalizeProject({ ...newProject(), blocks: [{ id: 'b1', type: 'action', text: 'Neuložená práce.' }] });
  return { project: p, loc: { kind: 'local', dir: 'D:/S/P', file: 'P.aidraft.json' }, name: 'P', dirty: pending, pending, guestPid: null, backupId: 'w1', at: 1 } as never;
};
/** The projects loaded by the time a backup said it is being opened (#629). */
let opened: number[] = [];
function withBackup(x: ReturnType<typeof opener>, data: unknown) {
  const state = { adopted: 0, abandoned: 0 };
  opened = [];
  const t = { info: { id: 'w1' }, data, own: false, adopt: () => state.adopted++, abandon: () => state.abandoned++, opening: () => void opened.push(x.log.filter((l) => l.startsWith('load:')).length) };
  (x.o as unknown as { h: { backups: unknown } }).h.backups = { list: async () => [{ id: 'w1' }], take: async () => t, start: async () => t };
  return state;
}
{
  const x = opener({ kind: 'cancel' });
  const st = withBackup(x, backup(false));
  const r = await x.o.restoreBackup('w1');
  eq('Hub restore, nothing unsaved, cancelled: not opened, the backup stays, nothing switched', [r.msg, st, x.log], [ACCESS_KEPT, { adopted: 0, abandoned: 1 }, ['ask:D:/S/P/P.aidraft.json']]);
}
{
  const x = opener({ kind: 'other', path: 'E:/Q.aidraft.json' });
  const st = withBackup(x, backup(true));
  const r = await x.o.restoreBackup('w1');
  eq('Hub restore, unsaved work, another file picked: opened unsaved – no file read or bound', [
    r.msg, r.opened?.detached, st, x.log.filter((l) => l.startsWith('read:') || l.startsWith('bound:')), x.loc(), x.log.includes('load:Neuložená práce.'), x.log.includes('dirty:true'),
  ], [null, 'access', { adopted: 1, abandoned: 0 }, ['bound:memory'], { kind: 'memory' }, true, true]);
}
{
  // Access looked fine, but the file can't be read for lack of it (a race): never bound to the file (C2).
  const x = opener({ kind: 'same' });
  withBackup(x, backup(true));
  const r = await x.o.restoreBackup('w1');
  eq('reading refused after all, unsaved work: opened unsaved, never bound to the file', [r.opened?.detached, x.loc(), x.log.includes('changed')], ['access', { kind: 'memory' }, false]);
}
{
  const x = opener({ kind: 'same' });
  const st = withBackup(x, backup(false));
  let joinedAgain = 0;
  (x.o as unknown as { h: { rejoin(): void } }).h.rejoin = () => void joinedAgain++;
  const r = await x.o.restoreBackup('w1');
  eq('#767 a backup not opened: the project still shown is joined to its sharing again', joinedAgain, 1);
  eq('reading refused after all, nothing unsaved: not opened, the backup stays', [r.msg, r.opened, st.abandoned, x.loc()], [ACCESS_KEPT, undefined, 1, { kind: 'memory' }]);
}
{
  const x = opener({ kind: 'cancel' });
  const st = withBackup(x, backup(false));
  const r = await x.o.restoreLast();
  eq('… never said to be opened (it waits for the next start until let go)', opened, []);
  eq('start-up, nothing unsaved, cancelled: the Hub (backup kept, nothing switched, said why); asked as automatic', [r.r, r.note, st, x.log], [false, ACCESS_KEPT, { adopted: 0, abandoned: 1 }, ['ask:D:/S/P/P.aidraft.json:auto']]);
}
{
  const x = opener({ kind: 'cancel' });
  const st = withBackup(x, backup(true));
  const r = await x.o.restoreLast();
  eq('… said to be opened, once, before it is loaded', opened, [0]);
  eq('start-up, unsaved work, cancelled: opened unsaved, never read or bound to the file', [r.r, /nic nezapsalo/.test(r.note ?? ''), st, x.loc(), x.log.some((l) => l.startsWith('read:'))], [true, true, { adopted: 1, abandoned: 0 }, { kind: 'memory' }, false]);
}
{
  // #629: its question waits for another window. A project opened meanwhile is backed up at once.
  for (const kind of ['cancel', 'same'] as const) {
    const x = opener({ kind });
    const st = withBackup(x, backup(false));
    const h = (x.o as unknown as { h: { attempts: InstanceType<typeof OpenAttempts>; writer: { hold(): () => void }; access: unknown; startLeft(): void } }).h;
    let released = 0;
    let left = 0;
    let go!: () => void;
    let still: (() => boolean) | undefined;
    h.writer.hold = () => () => void released++;
    h.startLeft = () => void left++;
    h.access = { file: (_p: string, o: { still?: () => boolean }) => ((still = o.still), new Promise((r) => (go = () => r({ kind })))) };
    const r = x.o.restoreLast();
    await new Promise((f) => setTimeout(f, 20));
    const before = [still?.(), released, left, st.abandoned];
    h.attempts.begin();
    eq(`#629 another project opened while waiting (${kind}): let go at once, no longer wanted`, [before, still?.(), released, left, st.abandoned], [[true, 0, 0, 0], false, 1, 1, 1]);
    go();
    eq(`#629 … the answer changes nothing (${kind})`, [await r, st.adopted, x.log.some((l) => l.startsWith('load:')), opened], [{ r: 'stale', note: null }, 0, false, []]);
  }
}
{
  // #683: „Pokračovat v psaní“ while access to the file is asked for: the question goes on, then the project is shown
  const x = opener({ kind: 'same' });
  const st = withBackup(x, backup(true));
  const h = (x.o as unknown as { h: { access: unknown } }).h;
  let go!: () => void;
  h.access = { file: () => new Promise((r) => (go = () => r({ kind: 'same' }))) };
  const r = x.o.restoreLast();
  await new Promise((f) => setTimeout(f, 20));
  const during = [x.o.starting?.phase, x.o.continueStart(), x.o.starting?.go];
  go();
  const res = await r;
  eq('#683 asked for access: not cancelled by „Pokračovat v psaní“', [during, res.r, res.go, st.adopted, x.o.starting], [['access', true, true], true, true, 1, null]);
}
eq('the message names the project, says nothing was written and never sends the user to the file first (G4 C2)', [/„P“.*nic nezapsalo/.test(detachedMessage('access', 'P')), /Nedávných/.test(detachedMessage('access', 'P'))], [true, false]);
{
  // U2: no gate (iPadOS, Android) – never told to confirm access it can't confirm.
  const x = opener({ kind: 'same' }, false);
  const st = withBackup(x, backup(false));
  const r = await x.o.restoreBackup('w1');
  eq('U2 no gate, reading refused, nothing unsaved: the backup stays, no advice to confirm access', [r.msg, st.abandoned, /potvr/.test(r.msg ?? '')], [ACCESS_KEPT_NO_GATE, 1, false]);
}
{
  const x = opener({ kind: 'same' }, false);
  withBackup(x, backup(true));
  const r = await x.o.restoreBackup('w1');
  eq('U2 no gate, unsaved work: opened unsaved', [r.opened?.detached, x.loc()], ['access', { kind: 'memory' }]);
}
eq('U2 messages without a gate never mention confirming access or the permitted folders', [/potvr|Dokumenty/.test(detachedMessage('access', 'P', false)), /„P“.*nic nezapsalo/.test(detachedMessage('access', 'P', false)), /potvr/.test(ACCESS_KEPT_NO_GATE)], [false, true, false]);
// S1: a path is shown in the dialog without characters that could make it read as another one.
eq('S1 shownPath: direction, invisible and control characters removed', shownPath('D:/S/\u202Egpj.exe\u200B/a\u0007\u{E0041}b.json'), 'D:/S/gpj.exe/ab.json');
{
  const { io, log } = fakeIO(new Set<string>(), { explain: [false], pick: [] });
  await new AccessGate(io).file('D:/S/x\u202Enosj.exe', { auto: false });
  eq('S1 the dialog text shows the cleaned path', log[0], 'explain:D:/S/xnosj.exe');
}
{
  // The whole text: the name in „…“ cleaned too; the dialog still gets the path unchanged.
  let text = '';
  const picks: string[] = [];
  await new AccessGate({ can: async () => false, explain: async (t) => ((text = t), true), pick: async (o) => (picks.push(o.defaultPath), null) }).file('D:/S/x\u202Enosj.exe', { auto: false });
  eq('S1 the name in the dialog cleaned, the picker gets the original path', [/„xnosj\.exe“/.test(text), picks], [true, ['D:/S/x\u202Enosj.exe']]);
}
{
  // U2 at start-up without a gate, unsaved work: opened unsaved, the note never advises confirming access.
  const x = opener({ kind: 'same' }, false);
  withBackup(x, backup(true));
  const r = await x.o.restoreLast();
  eq('U2 start-up without a gate: opened unsaved, no advice to confirm access', [r.r, /nic nezapsalo/.test(r.note ?? ''), /potvr|Dokumenty/.test(r.note ?? '')], [true, true, false]);
}
{
  const { io, log } = fakeIO(new Set<string>(), { explain: [false], pick: [] });
  await new AccessGate(io).folder('D:/S/\u2066x\u2069', { auto: false, why: 'x' });
  eq('S1 … the folder dialog too', log[0], 'explain:D:/S/x');
}

// ---------------------------------------------------------------- a wide folder (#123, D-126)
{
  const win = { home: 'C:\\Users\\Jana', appData: ['C:\\Users\\Jana\\AppData\\Roaming\\cz.aidraft.app', 'C:\\Users\\Jana\\AppData\\Local\\cz.aidraft.app'] };
  const mac = { home: '/Users/jana', appData: ['/Users/jana/Library/Application Support/cz.aidraft.app'] };
  const w = (p: string, r: typeof win = win) => wideFolder(p, r);
  eq('wide: roots of disks (local, mapped, macOS volume, /, \\\\?\\ prefix)', [w('C:\\'), w('c:'), w('Z:\\'), w('D:/'), w('/', mac), w('/Volumes/USB', mac), w('/Volumes/USB/', mac), w('\\\\?\\D:\\'), w('/Volumes', mac)], ['root', 'root', 'root', 'root', 'root', 'root', 'root', 'root', 'root']);
  eq('wide: administrative and WSL shares are whole disks', [w('\\\\localhost\\C$'), w('\\\\server\\d$\\'), w('\\\\server\\ADMIN$'), w('\\\\?\\UNC\\localhost\\c$'), w('\\\\wsl.localhost\\Ubuntu'), w('\\\\wsl$\\Ubuntu'), w('\\\\wsl.localhost'), w('\\\\server')], ['root', 'root', 'root', 'root', 'root', 'root', 'root', 'root']);
  eq('wide: never a folder in an administrative or WSL share, nor a share named like one', [w('\\\\localhost\\C$\\Film'), w('\\\\wsl.localhost\\Ubuntu\\home\\jana\\film'), w('\\\\server\\data$'), w('\\\\server\\c')], [null, null, null, null]);
  eq('wide: the home folder and above it (any case, trailing separator)', [w('C:\\Users\\Jana'), w('c:\\users\\jana\\'), w('C:\\Users'), w('/Users/jana', mac), w('/Users', mac)], ['home', 'home', 'abovehome', 'home', 'abovehome']);
  eq('wide: folders holding app data', [w('C:\\Users\\Jana\\AppData'), w('C:\\Users\\Jana\\AppData\\Roaming'), w('C:\\Users\\Jana\\AppData\\Local'), w('C:\\Users\\Jana\\AppData\\Local\\cz.aidraft.app'), w('/Users/jana/Library', mac)], ['appdata', 'appdata', 'appdata', 'appdata', 'appdata']);
  eq('wide: any folder in the apps\' data (AppData on Windows, ~/Library on macOS)', [w('C:\\Users\\Jana\\AppData\\Roaming\\Mozilla'), w('c:\\users\\jana\\appdata\\locallow\\x\\y'), w('/Users/jana/Library/Application Support/Google', mac), w('/Users/jana/Library/Mail', mac)], ['appdata', 'appdata', 'appdata', 'appdata']);
  eq('wide: never the synced folders in ~/Library (iCloud Drive, Google Drive …), nor projects in them', [
    w('/Users/jana/Library/Mobile Documents', mac), w('/Users/jana/Library/Mobile Documents/com~apple~CloudDocs/Film', mac), w('/Users/jana/Library/CloudStorage', mac), w('/Users/jana/Library/CloudStorage/GoogleDrive-jana/Můj disk/Film', mac),
  ], [null, null, null, null]);
  eq('wide: a folder whose name is the start of the home / app data is not above it', [w('C:\\Users\\Jan'), w('/Users/ja', mac), w('C:\\Users\\Jana\\App'), w('C:\\Use')], [null, null, null, null]);
  eq('wide: the home as the system gives it (trailing separator, empty)', [wideFolder('C:\\Users\\Jana', { home: 'C:\\Users\\Jana\\', appData: [] }), wideFolder('C:\\Users', { home: 'C:\\Users\\Jana\\', appData: [] }), wideFolder('C:\\Users', { home: '', appData: [] })], ['home', 'abovehome', null]);
  eq('wide: AppData / Library by the platform of the home, never a sibling', [w('C:\\Users\\Jana\\Library'), w('/Users/jana/AppData', mac), w('C:\\Users\\Jana\\AppDataX'), w('/Users/jana/Library2', mac)], [null, null, null, null]);
  eq('wide: never a project folder, a network share, a sibling with a common prefix', [
    w('D:\\Scénáře'), w('C:\\Users\\Jana\\Dokumenty\\Film'), w('\\\\server\\share'), w('\\\\?\\UNC\\server\\share'), w('\\\\server\\share\\Film'),
    w('C:\\Users\\Janak'), w('/Volumes/USB/Film', mac), w('/Users/jana/Projekty', mac), w('/Volumesx', mac),
  ], [null, null, null, null, null, null, null, null, null]);
  eq('wide: unknown home / app data – only roots', [wideFolder('C:\\Users', { home: null, appData: [] }), wideFolder('C:\\', { home: null, appData: [] })], [null, 'root']);
  eq('wide: the warning (approved text, the path cleaned)', wideWarning('C:\\Users\\Jana\u202e', 'home'),
    'Vybraná složka „Jana“ je vaše domovská složka. Přístup k ní by aplikaci do zavření zpřístupnil všechny soubory v ní, včetně nastavení a dat jiných programů. Vyberte raději jen složku, ve které je projekt.\n\nC:\\Users\\Jana');
  eq('wide: each kind named', [wideWarning('C:\\', 'root').split('.')[0], wideWarning('C:\\Users', 'abovehome').split('.')[0], wideWarning('C:\\Users\\Jana\\AppData', 'appdata').split('.')[0]], [
    'Vybraná složka „C:“ je celý disk', 'Vybraná složka „Users“ je složka, ve které je vaše domovská složka', 'Vybraná složka „AppData“ je složka s daty aplikací',
  ]);

  type Picked = { path: string; real: string | null; realRefs?: typeof win } | null | 'unsupported';
  function fakePick(picks: Picked[], answers: ('narrower' | 'allow' | 'cancel')[], refs = win) {
    const log: string[] = [];
    let refsAsked = 0;
    return {
      log,
      refsAsked: () => refsAsked,
      io: {
        pick: async (o: { defaultPath?: string; title: string }) => {
          log.push(`pick:${o.defaultPath ?? '-'}`);
          return picks.shift() ?? null;
        },
        grant: async (p: string | null) => void log.push(`grant:${p}`),
        unsupported: async () => void log.push('unsupported'),
        refs: async () => {
          refsAsked++;
          return refs;
        },
        warn: async (text: string) => {
          log.push(`warn:${text.split('\n').pop()}`);
          return answers.shift() ?? 'cancel';
        },
      },
    };
  }
  const t = { defaultPath: 'D:\\Scénáře', title: 'x' };
  {
    const f = fakePick([{ path: 'D:\\Scénáře\\Film', real: 'D:\\Scénáře\\Film' }], []);
    eq('pick: a narrow folder granted without a warning', [await pickFolderChecked(f.io, t), f.log], ['D:\\Scénáře\\Film', ['pick:D:\\Scénáře', 'grant:D:\\Scénáře\\Film']]);
  }
  {
    const f = fakePick([null], []);
    eq('pick: cancelled – nothing granted', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře']]);
  }
  {
    const f = fakePick([{ path: 'D:\\', real: 'D:\\' }, { path: 'D:\\Film', real: 'D:\\Film' }], ['narrower']);
    eq('pick: a root → narrower → the dialog again inside it; only the narrow one granted', [await pickFolderChecked(f.io, t), f.log, f.refsAsked()], [
      'D:\\Film', ['pick:D:\\Scénáře', 'warn:D:\\', 'pick:D:\\', 'grant:D:\\Film'], 1,
    ]);
  }
  {
    const f = fakePick([{ path: 'C:\\Users\\Jana', real: 'C:\\Users\\Jana' }], ['allow']);
    eq('pick: the home folder → allow anyway → granted', [await pickFolderChecked(f.io, t), f.log], ['C:\\Users\\Jana', ['pick:D:\\Scénáře', 'warn:C:\\Users\\Jana', 'grant:C:\\Users\\Jana']]);
  }
  {
    const f = fakePick([{ path: 'C:\\Users', real: 'C:\\Users' }], ['cancel']);
    eq('pick: the warning closed – nothing granted, the picked folder forgotten', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:C:\\Users', 'grant:null']]);
  }
  {
    const f = fakePick([{ path: 'C:\\Users\\Jana', real: 'C:\\Users\\Jana' }, null], ['narrower']);
    eq('pick: narrower, then cancelled – nothing granted', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:C:\\Users\\Jana', 'pick:C:\\Users\\Jana']]);
  }
  {
    const f = fakePick([{ path: 'D:\\Odkaz', real: 'C:\\Users\\Jana\\AppData' }], ['cancel']);
    eq('pick: a link to a wide folder is wide (its real path)', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:D:\\Odkaz', 'grant:null']]);
  }
  {
    const f = fakePick([{ path: 'D:\\Odkaz', real: 'C:\\' }], ['allow']);
    eq('pick: a link allowed anyway – the picked path granted (the one the app holds), never its target', [await pickFolderChecked(f.io, t), f.log], ['D:\\Odkaz', ['pick:D:\\Scénáře', 'warn:D:\\Odkaz', 'grant:D:\\Odkaz']]);
  }
  {
    const f = fakePick([{ path: 'C:\\', real: null }, { path: 'C:\\Users', real: null }, { path: 'C:\\Users\\Jana\\Film', real: null }], ['narrower', 'narrower']);
    eq('pick: narrower twice (real path unknown) – each wide one warned, the refs read once', [await pickFolderChecked(f.io, t), f.log, f.refsAsked()], ['C:\\Users\\Jana\\Film', [
      'pick:D:\\Scénáře', 'warn:C:\\', 'pick:C:\\', 'warn:C:\\Users', 'pick:C:\\Users', 'grant:C:\\Users\\Jana\\Film',
    ], 1]);
  }
  {
    // The home moved by a junction: C:\Users\Jana → D:\Profiles\Jana (the refs as the system gives them).
    const moved = { home: 'D:\\Profiles\\Jana', appData: ['D:\\Profiles\\Jana\\AppData\\Roaming\\cz.aidraft.app'] };
    const f = fakePick([
      { path: 'D:\\Profiles\\Jana', real: 'D:\\Profiles\\Jana', realRefs: moved },
      { path: 'D:\\Profiles\\Jana\\AppData\\Roaming\\Mozilla', real: 'D:\\Profiles\\Jana\\AppData\\Roaming\\Mozilla', realRefs: moved },
      { path: 'D:\\Profiles\\Jana\\Film', real: 'D:\\Profiles\\Jana\\Film', realRefs: moved },
    ], ['narrower', 'narrower']);
    eq('pick: a home moved by a junction is still the home (its real refs)', [await pickFolderChecked(f.io, t), f.log], ['D:\\Profiles\\Jana\\Film', [
      'pick:D:\\Scénáře', 'warn:D:\\Profiles\\Jana', 'pick:D:\\Profiles\\Jana', 'warn:D:\\Profiles\\Jana\\AppData\\Roaming\\Mozilla', 'pick:D:\\Profiles\\Jana\\AppData\\Roaming\\Mozilla', 'grant:D:\\Profiles\\Jana\\Film',
    ]]);
  }
  {
    const f = fakePick([{ path: 'C:\\Users\\Jana', real: 'C:\\Users\\Jana' }], ['allow']);
    const warned: string[] = [];
    const io = { ...f.io, warn: async (text: string) => (warned.push(text), 'allow' as const) };
    await pickFolderChecked(io, t);
    eq('pick: the warning names the reason', warned[0]?.split('.')[0], 'Vybraná složka „Jana“ je vaše domovská složka');
  }
  {
    const f = fakePick(['unsupported'], []);
    eq('pick: iPadOS / Android – no folder dialog: told so, nothing picked', [await pickFolderChecked(f.io, t), f.log, f.refsAsked()], [null, ['pick:D:\\Scénáře', 'unsupported'], 0]);
    eq('pick: … the message', [noFolderPicker(true), noFolderPicker(false)], ['Na tomto zařízení zatím nejde vybrat složku. Projekt můžete uložit na Google Disk (Uložit jako → Google Disk).', 'Na tomto zařízení zatím nejde vybrat složku.']); // (without the cloud: #668)
  }
  {
    // The gate's folder dialog goes through the check too (main.ts wires pick → pickFolderChecked).
    const f = fakePick([{ path: 'D:\\', real: 'D:\\' }], ['cancel']);
    const allowed = new Set<string>();
    const gate = new AccessGate({
      can: async (p: string) => allowed.has(p),
      explain: async () => true,
      pick: async (o: { defaultPath: string; directory: boolean }) => pickFolderChecked(f.io, { defaultPath: o.defaultPath, title: 'x' }),
    });
    eq('pick: the gate – a wide folder declined is not access', [await gate.folder('D:\\Film', { auto: false, why: 'x' }), f.log], [false, ['pick:D:\\Film', 'warn:D:\\', 'grant:null']]);
  }
  {
    const f = fakePick([{ path: 'D:\\', real: 'D:\\' }], ['allow']);
    const allowed = new Set<string>();
    const gate = new AccessGate({
      can: async (p: string) => allowed.has(p),
      explain: async () => true,
      pick: async (o: { defaultPath: string; directory: boolean }) => {
        const r = await pickFolderChecked(f.io, { defaultPath: o.defaultPath, title: 'x' });
        if (r) allowed.add('D:\\Film');
        return r;
      },
    });
    eq('pick: the gate – a wide folder allowed anyway is access', [await gate.folder('D:\\Film', { auto: false, why: 'x' }), f.log], [true, ['pick:D:\\Film', 'warn:D:\\', 'grant:D:\\']]);
  }
  eq('pick: the warning\'s answers – only "allow anyway" allows', [
    wideAnswer('Vybrat užší složku…'), wideAnswer('Yes'), wideAnswer('Přesto povolit'), wideAnswer('Zrušit'), wideAnswer('Cancel'), wideAnswer('No'), wideAnswer('Ok'), wideAnswer(undefined),
  ], ['narrower', 'narrower', 'allow', 'cancel', 'cancel', 'cancel', 'cancel', 'cancel']);
  {
    // The app's IO: the commands' arguments, the warning's buttons, the platform without a folder dialog.
    tauriScript['pick_folder'] = [
      { path: 'D:\\', real: 'D:\\', realRefs: { home: 'C:\\Users\\Jana', appData: [] } },
      { path: 'D:\\Film', real: 'D:\\Film', realRefs: { home: 'C:\\Users\\Jana', appData: [] } },
      null,
      { unsupported: true },
    ];
    tauriScript['grant_folder'] = [null];
    tauriScript['plugin:dialog|message'] = ['Vybrat užší složku…'];
    tauriScript['plugin:path|resolve_directory'] = ['C:\\Users\\Jana', 'C:\\Users\\Jana\\AppData\\Roaming\\cz.aidraft.app', 'C:\\Users\\Jana\\AppData\\Local\\cz.aidraft.app'];
    const r1 = await pickFolderChecked(tauriFolderIO, { defaultPath: 'D:\\Scénáře', title: 'T' });
    const msg = tauriLog.find((l) => l.startsWith('plugin:dialog|message')) ?? '';
    eq('tauri IO: narrower – the dialog again inside the wide folder, only the narrow one granted', [r1, tauriLog.filter((l) => !l.startsWith('plugin:path') && !l.startsWith('plugin:dialog'))], ['D:\\Film', [
      'pick_folder {"defaultPath":"D:\\\\Scénáře","title":"T"}', 'pick_folder {"defaultPath":"D:\\\\","title":"T"}', 'grant_folder {"path":"D:\\\\Film"}',
    ]]);
    eq('tauri IO: the warning – three buttons, "narrower" first', [msg.includes('"yes":"Vybrat užší složku…"') || msg.includes('Vybrat užší složku…'), msg.includes('Přesto povolit'), msg.includes('Zrušit'), msg.includes('je celý disk')], [true, true, true, true]);
    tauriLog.length = 0;
    eq('tauri IO: cancelled – nothing granted', [await pickFolderChecked(tauriFolderIO, { title: 'T' }), tauriLog], [null, ['pick_folder {"defaultPath":null,"title":"T"}']]);
    tauriLog.length = 0;
    tauriScript['plugin:dialog|message'] = [undefined];
    eq('tauri IO: no folder dialog here – told so', [await pickFolderChecked(tauriFolderIO, { title: 'T' }), tauriLog.length, tauriLog[1]?.includes('Na tomto zařízení zatím nejde vybrat složku')], [null, 2, true]);
  }
  {
    // No folder dialog that grants before the check (#123): every plugin `open` in src asks for files only.
    const { readdirSync, readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(d, e.name)) : e.name.endsWith('.ts') ? [join(d, e.name)] : []));
    const bad = files('src').flatMap((f) => [...readFileSync(f, 'utf8').matchAll(/\bopen\(\{[^}]*\}/g)].filter((m) => /\bdirectory\b(?!\s*:\s*false\b)/.test(m[0])).map(() => f));
    eq('pick: no plugin folder dialog left in src', bad, []);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
