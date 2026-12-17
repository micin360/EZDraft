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

// Tauri: only the path helpers (the gate's dialogs are the fake IO below).
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: { paths?: string[] }) {
    if (cmd === 'plugin:path|join') return args.paths!.join('/');
    if (cmd === 'plugin:path|basename') return String((args as { path?: string }).path).split('/').pop();
    throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
  },
};

const { AccessGate, FileForbidden, isForbidden, OUTSIDE_SCOPE, shownPath, wideFolder, wideWarning, pickFolderChecked } = await import('../src/local/access');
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
function opener(a: { kind: 'same' } | { kind: 'other'; path: string } | { kind: 'cancel' }, gate = true) {
  const log: string[] = [];
  let loc: unknown = { kind: 'memory' };
  const store = {
    snapshot: () => ({}),
    restoreAfterFailedOpen: () => log.push('restored'),
    get locKey() {
      return 'x';
    },
    set: (l: unknown) => {
      loc = l;
      log.push(`bound:${(l as { kind: string }).kind}`);
    },
    openLocal: async (p: string) => {
      log.push(`read:${p}`);
      throw 'forbidden path: ' + p;
    },
    claimLock: async () => true,
    changed: () => log.push('changed'),
    localBase: async () => '/Dokumenty/AIDraft',
  };
  let project = newProject();
  const attempts = new OpenAttempts({ project: () => project, store: store as never });
  const h = {
    store,
    attempts,
    backups: {} as never,
    writer: { hold: () => () => undefined, continueFrom: () => log.push('continue') } as never,
    load: (p: typeof project) => {
      project = p;
      log.push(`load:${p.blocks[0]?.text ?? ''}`);
    },
    afterOpen: () => log.push('afterOpen'),
    beforeSwitch: async () => (log.push('beforeSwitch'), true),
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
  eq('openPath, another file picked: that one is opened (never the original)', log.slice(0, 3), ['ask:D:/S/P/P.aidraft.json', 'beforeSwitch', 'read:E:/Q.aidraft.json']);
}

const backup = (pending: boolean) => {
  const p = normalizeProject({ ...newProject(), blocks: [{ id: 'b1', type: 'action', text: 'Neuložená práce.' }] });
  return { project: p, loc: { kind: 'local', dir: 'D:/S/P', file: 'P.aidraft.json' }, name: 'P', dirty: pending, pending, guestPid: null, backupId: 'w1', at: 1 } as never;
};
function withBackup(x: ReturnType<typeof opener>, data: unknown) {
  const state = { adopted: 0, abandoned: 0 };
  const t = { info: { id: 'w1' }, data, own: false, adopt: () => state.adopted++, abandon: () => state.abandoned++ };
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
  const r = await x.o.restoreBackup('w1');
  eq('reading refused after all, nothing unsaved: not opened, the backup stays', [r.msg, r.opened, st.abandoned, x.loc()], [ACCESS_KEPT, undefined, 1, { kind: 'memory' }]);
}
{
  const x = opener({ kind: 'cancel' });
  const st = withBackup(x, backup(false));
  const r = await x.o.restoreLast();
  eq('start-up, nothing unsaved, cancelled: the Hub (backup kept, nothing switched, said why); asked as automatic', [r.r, r.note, st, x.log], [false, ACCESS_KEPT, { adopted: 0, abandoned: 1 }, ['ask:D:/S/P/P.aidraft.json:auto']]);
}
{
  const x = opener({ kind: 'cancel' });
  const st = withBackup(x, backup(true));
  const r = await x.o.restoreLast();
  eq('start-up, unsaved work, cancelled: opened unsaved, never read or bound to the file', [r.r, /nic nezapsalo/.test(r.note ?? ''), st, x.loc(), x.log.some((l) => l.startsWith('read:'))], [true, true, { adopted: 1, abandoned: 0 }, { kind: 'memory' }, false]);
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
  eq('wide: roots of disks (local, mapped, macOS volume, /, \\\\?\\ prefix)', [w('C:\\'), w('c:'), w('Z:\\'), w('D:/'), w('/', mac), w('/Volumes/USB', mac), w('/Volumes/USB/', mac), w('\\\\?\\D:\\')], ['root', 'root', 'root', 'root', 'root', 'root', 'root', 'root']);
  eq('wide: the home folder and above it (any case, trailing separator)', [w('C:\\Users\\Jana'), w('c:\\users\\jana\\'), w('C:\\Users'), w('/Users/jana', mac), w('/Users', mac)], ['home', 'home', 'abovehome', 'home', 'abovehome']);
  eq('wide: folders holding app data', [w('C:\\Users\\Jana\\AppData'), w('C:\\Users\\Jana\\AppData\\Roaming'), w('C:\\Users\\Jana\\AppData\\Local'), w('C:\\Users\\Jana\\AppData\\Local\\cz.aidraft.app'), w('/Users/jana/Library', mac)], ['appdata', 'appdata', 'appdata', 'appdata', 'appdata']);
  eq('wide: never a project folder, a network share, a sibling with a common prefix', [
    w('D:\\Scénáře'), w('C:\\Users\\Jana\\Dokumenty\\Film'), w('\\\\server\\share'), w('\\\\?\\UNC\\server\\share'), w('\\\\server\\share\\Film'),
    w('C:\\Users\\Janak'), w('C:\\Users\\Jana\\AppData\\Local\\Jiná'), w('/Volumes/USB/Film', mac), w('/Users/jana/Projekty', mac),
  ], [null, null, null, null, null, null, null, null, null]);
  eq('wide: unknown home / app data – only roots', [wideFolder('C:\\Users', { home: null, appData: [] }), wideFolder('C:\\', { home: null, appData: [] })], [null, 'root']);
  eq('wide: the warning (approved text, the path cleaned)', wideWarning('C:\\Users\\Jana\u202e', 'home'),
    'Vybraná složka „Jana“ je vaše domovská složka. Přístup k ní by aplikaci do zavření zpřístupnil všechny soubory v ní, včetně nastavení a dat jiných programů. Vyberte raději jen složku, ve které je projekt.\n\nC:\\Users\\Jana');
  eq('wide: each kind named', [wideWarning('C:\\', 'root').split('.')[0], wideWarning('C:\\Users', 'abovehome').split('.')[0], wideWarning('C:\\Users\\Jana\\AppData', 'appdata').split('.')[0]], [
    'Vybraná složka „C:“ je celý disk', 'Vybraná složka „Users“ je složka, ve které je vaše domovská složka', 'Vybraná složka „AppData“ je složka s daty aplikací',
  ]);

  type Picked = { path: string; real: string | null; granted?: boolean } | null;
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
        grant: async (p: string) => void log.push(`grant:${p}`),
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
    eq('pick: the warning closed – nothing granted', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:C:\\Users']]);
  }
  {
    const f = fakePick([{ path: 'C:\\Users\\Jana', real: 'C:\\Users\\Jana' }, null], ['narrower']);
    eq('pick: narrower, then cancelled – nothing granted', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:C:\\Users\\Jana', 'pick:C:\\Users\\Jana']]);
  }
  {
    const f = fakePick([{ path: 'D:\\Odkaz', real: 'C:\\Users\\Jana\\AppData' }], ['cancel']);
    eq('pick: a link to a wide folder is wide (its real path)', [await pickFolderChecked(f.io, t), f.log], [null, ['pick:D:\\Scénáře', 'warn:D:\\Odkaz']]);
  }
  {
    const f = fakePick([{ path: '/private/var/mobile/x', real: null, granted: true }], []);
    eq('pick: iPadOS / Android – the platform granted it, nothing checked', [await pickFolderChecked(f.io, t), f.log, f.refsAsked()], ['/private/var/mobile/x', ['pick:D:\\Scénáře'], 0]);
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
    eq('pick: the gate – a wide folder declined is not access', [await gate.folder('D:\\Film', { auto: false, why: 'x' }), f.log], [false, ['pick:D:\\Film', 'warn:D:\\']]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
