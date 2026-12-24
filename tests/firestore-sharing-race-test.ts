// #581 (D-203): the events around the sharing of a local file – turned on, ended, editing taken over by the
// other window, renamed, a window closed, the network lost – every ordered pair of them, the second one started
// after several delays (so also while the first one still runs). TABLE below says how each pair may end; while it
// runs, and at its end, the same rules hold for every pair:
//  - at most one window is live as the owner, and a live window holds the file's edit lock;
//  - at the end: shared in the file = its live copy exists, one window edits (the live one), the others are
//    read-only; not shared = no lock held, no live copy left behind;
//  - everything typed in a window that could edit is in the file, and in the live copy, exactly once.
// Every window = the real ProjectStore, ProjectOpener and CloudController, wired as in src/main.ts, over the
// in-memory Firestore (tests/fakes/firebase.ts), Web Locks (tests/fakes/locks.ts) and a small fake Tauri.
import './offline-setup';
import * as Y from 'yjs';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { auth, commitHook, gates, held, store as cloudDocs, unavailable } from './fakes/firebase';
import { newProject, type Project } from '../src/types';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ fake Tauri: files in memory
const files = new Map<string, string>();
const mtimes = new Map<string, number>();
const told: string[] = [];
let clock = 1000;
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/');
const enc = new TextEncoder();
const dec = new TextDecoder();
const osLocks = new Map<string, Promise<unknown>>();
/** The OS lock of a file (as the app's command), each operation takes a moment. */
function osLock<T>(path: string, fn: () => T): Promise<T> {
  const k = path.toLowerCase();
  const run = (osLocks.get(k) ?? Promise.resolve()).then(() => wait(5)).then(fn);
  osLocks.set(k, run.catch(() => undefined));
  return run;
}
const inside = (d: string) => files.has(d) || [...files.keys()].some((f) => f.startsWith(d + '/'));
function move(from: string, to: string) {
  for (const [f, c] of [...files]) {
    if (f !== from && !f.startsWith(from + '/')) continue;
    const nf = to + f.slice(from.length);
    files.set(nf, c);
    mtimes.set(nf, mtimes.get(f)!);
    files.delete(f);
    mtimes.delete(f);
  }
}
type Args = Record<string, unknown> & { path?: string; paths?: string[] };
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: Args, options?: { headers?: Record<string, string> }) {
    const p = args?.path !== undefined ? norm(String(args.path)) : '';
    switch (cmd) {
      case 'plugin:fs|read_file':
      case 'plugin:fs|read_text_file':
        if (!files.has(p)) throw new Error(`soubor neexistuje: ${p}`);
        return enc.encode(files.get(p)!);
      case 'local_write': {
        const h = options!.headers!;
        const target = norm(`${decodeURIComponent(h['ezd-dir'])}/${decodeURIComponent(h['ezd-file'])}`);
        const text = dec.decode(args as unknown as Uint8Array);
        const expect = decodeURIComponent(h['ezd-expect']);
        return osLock(target, () => {
          const now = String(mtimes.get(target) ?? 0);
          if (expect === 'absent' && files.has(target)) return { kind: 'exists' };
          if (expect !== 'absent' && !files.has(target)) return { kind: 'missing' };
          if (expect.startsWith('mtime:') && expect.slice(6) !== now) return { kind: 'changed', mtime: now };
          files.set(target, text);
          mtimes.set(target, ++clock);
          return { kind: 'written', mtime: String(clock), atomic: true, copy: null };
        });
      }
      case 'local_rename': {
        const a = args as unknown as { dir: string; file: string; toDir: string | null; toFile: string };
        const old = norm(`${a.dir}/${a.file}`);
        return osLock(old, () => {
          if (!files.has(old)) return { kind: 'missing' };
          const dir = norm(a.toDir ?? a.dir);
          if (inside(a.toDir === null ? `${dir}/${a.toFile}` : dir)) return { kind: 'exists' };
          if (a.toDir !== null) move(norm(a.dir), dir);
          move(`${dir}/${a.file}`, `${dir}/${a.toFile}`);
          return { kind: 'renamed', dir, file: a.toFile };
        });
      }
      case 'plugin:fs|exists':
        return inside(p);
      case 'plugin:fs|stat':
        if (!files.has(p)) throw new Error(`soubor neexistuje: ${p}`);
        return { isFile: true, isDirectory: false, isSymlink: false, size: files.get(p)!.length, mtime: mtimes.get(p)!, atime: null, birthtime: null, readonly: false };
      case 'plugin:fs|mkdir':
        return;
      case 'plugin:path|join':
        return norm(args.paths!.join('/'));
      case 'plugin:path|dirname':
        return p.replace(/\/[^/]*$/, '');
      case 'plugin:path|basename':
        return p.split('/').pop();
      case 'plugin:path|resolve_directory':
        return '/Dokumenty';
      case 'plugin:dialog|message': {
        // „Ukončit sdílení?“ is confirmed; „Zopakovat úklid?“ is left for later.
        const custom = (args.buttons as { OkCancelCustom?: [string, string] } | undefined)?.OkCancelCustom;
        told.push(String(args.message));
        return custom ? (custom[0] === 'Zopakovat' ? custom[1] : custom[0]) : args.buttons === 'YesNo' ? 'Yes' : undefined;
      }
      default:
        throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
    }
  },
};
globalThis.fetch = (() => Promise.reject(new Error('síť je v testu zakázaná'))) as typeof fetch;

// ------------------------------------------------------------------ fake page
type FakeEl = Record<string, unknown>;
function fakeEl(): FakeEl {
  const t: FakeEl = { dataset: {}, style: {}, hidden: false, textContent: '', title: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false } };
  return new Proxy(t, {
    get: (o, k) => (k in o ? o[k as string] : typeof k === 'symbol' || k === 'then' ? undefined : () => fakeEl()),
    set: (o, k, v) => ((o[k as string] = v), true),
  });
}
/** The page with the regions of `announce()` in it. */
const fakeBody = (): FakeEl => {
  const say = fakeEl();
  say.classList = { contains: (c: string) => c === 'sr-say' };
  say.children = [fakeEl(), fakeEl()];
  const body = fakeEl();
  body.children = [say];
  return body;
};
(globalThis as unknown as { document: unknown }).document = { getElementById: () => fakeEl(), createElement: () => fakeEl(), createTextNode: (t: string) => ({ textContent: t }), querySelectorAll: () => [], body: fakeBody() };
(globalThis as unknown as { alert: (m: unknown) => void }).alert = (m) => void told.push(String(m));
(globalThis as unknown as { confirm: () => boolean }).confirm = () => true;

// ------------------------------------------------------------------ the server takes a moment, and may be unreachable
auth.uid = 'u1';
let offline = false;
commitHook.fn = (_n, paths) => (offline ? 'network' : paths.some((p) => p.includes('/state/')) ? 'hang' : 'ok');
Object.defineProperty(held, 'release', { set: (r: () => void) => void setTimeout(r, 40), get: () => () => undefined });
Object.defineProperty(gates, 'deleteDoc', {
  get: async () => {
    await wait(20);
    if (offline) throw Object.assign(new Error('Failed to get document because the client is offline.'), { code: 'unavailable', name: 'FirebaseError' });
  },
});

const { setCurrentAccount } = await import('../src/local/db');
setCurrentAccount('u1');
const { connectivity } = await import('../src/local/connectivity');
const net = connectivity as unknown as { browserOnline: boolean };
const setNet = (on: boolean) => {
  offline = !on;
  net.browserOnline = on;
  connectivity.report(on);
};
const { SyncQueue } = await import('../src/local/syncqueue');
const { localLockKey, lockName, ProjectLocks } = await import('../src/local/projectlock');
const { ProjectStore } = await import('../src/store');
const { OpenAttempts, ProjectOpener } = await import('../src/opening');
const { CloudController } = await import('../src/cloud/controller');
const { merge3, sameContent } = await import('../src/local/merge');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');

// ------------------------------------------------------------------ a window of the app (as src/main.ts wires it)
const lh = new FakeLockHub();
const lb = new FakeBusHub();
type Host = ConstructorParameters<typeof CloudController>[0];
function openWindow(id: string) {
  const w = { shown: newProject(), editor: [] as Project['blocks'], closed: false, copies: 0, taking: false };
  let refreshing: ReturnType<typeof setTimeout> | undefined;
  /** main.ts refresh: the editor's text goes into the project 200 ms after the last key. */
  const refresh = () => {
    clearTimeout(refreshing);
    w.shown.blocks = w.editor;
  };
  /** main.ts currentProject: a snapshot with the editor's text. */
  const current = (): Project => ({ ...w.shown, blocks: w.editor });
  /** main.ts applyRemoteProject: the open project changes in place, its share stays. */
  const inPlace = (p: Project) => {
    const share = w.shown.share;
    Object.assign(w.shown, p);
    w.editor = w.shown.blocks;
    if (share) w.shown.share = share;
    else delete w.shown.share;
  };
  const st: InstanceType<typeof ProjectStore> = new ProjectStore(
    {
      project: current,
      changed() {},
      setRev: (rev) => void (w.shown.rev = rev),
      applyMerged: (snapshot, m) => {
        const cur = current();
        const res = sameContent(cur, snapshot) ? null : merge3(snapshot, cur, m);
        inPlace(res ? res.project : m);
        return res?.report;
      },
      mergeNotice() {},
      fileWritten: (loc, content) => cloud?.noteFile(loc, content),
      lockChanged() {},
      afterHandOver: () => cloud.leave(),
      editingBack: () => cloud.reconnectIdle(),
      prepareHandOver: () => {
        if (cloud.endingSharing) return 'ukončuje se sdílení';
        refresh();
        return null;
      },
      saveConflictCopy: async () => (w.copies++, { name: 'kopie', content: '' }),
    },
    undefined,
    { locks: new ProjectLocks(lh.client(id), lb.client(id), { ackMs: 1500, readyMs: 10_000, acquireMs: 5000, settleMs: 20 }), queue: new SyncQueue(), localIoWaitMs: 5000 },
  );
  const cloud: InstanceType<typeof CloudController> = new CloudController({
    refresh,
    editor: { getBlocks: () => w.editor, selectionInfo: () => null },
    paperWrap: fakeEl(),
    project: () => w.shown,
    loadShared() {},
    applyRemote: (p: Project) => inPlace(p),
    setReadOnly() {},
    stateChanged() {},
    setShare: (share: Project['share'] | null) => {
      if (w.closed) return;
      if (share) w.shown.share = share;
      else delete w.shown.share;
      cloud.changed();
      st.changed();
      if (!share) void st.unshared();
    },
    openHub() {},
    keepUnsaved() {},
    saveConflictCopy: async () => (w.copies++, true),
    locKey: () => st.locKey,
    currentFile: () => st.currentFile(),
    fileChanged: () => st.changed(),
    saveCurrent: (still: () => boolean) => st.saveCurrent(still),
    mayOpenOwn: () => !w.closed && !st.readOnly,
    claimShared: () => st.claimShared(),
    holdsShared: () => !w.closed && st.holdsShared,
    unclaimShared: () => void st.unshared(),
    projectName: () => st.name,
  } as unknown as Host);
  (cloud as unknown as { user: unknown }).user = { uid: 'u1', name: 'Eva', email: '', photo: null };
  const opener = new ProjectOpener({
    store: st,
    backups: { start: async () => null, take: async () => null, list: async () => [] } as never,
    attempts: new OpenAttempts({ project: () => w.shown, store: st }),
    writer: { continueFrom() {}, hold: () => () => undefined } as never,
    load: (p) => {
      cloud.noteLoaded(p);
      w.shown = p;
      w.editor = p.blocks;
      clearTimeout(refreshing);
    },
    afterOpen: () => {
      if (!st.readOnly) void cloud.reconnect();
    },
    beforeSwitch: async () => true,
    setDirty() {},
    setPendingShared() {},
    notify: (m) => void told.push(m),
    addRecent() {},
    errMsg: (e) => (e instanceof Error ? e.message : String(e)),
  });
  return {
    id,
    w,
    st,
    cloud,
    opener,
    /** Typed into the script – only where the window may edit (as the app). True = typed. */
    type(text: string) {
      if (w.closed || st.readOnly) return false;
      w.editor = [...w.editor, { id: `t${++clock}`, type: 'action', text }];
      clearTimeout(refreshing);
      refreshing = setTimeout(refresh, 200);
      cloud.localEdit();
      cloud.changed();
      st.changed();
      return true;
    },
    /** main.ts cmdTakeOver. */
    async take() {
      const loc = st.loc as { dir: string; file: string };
      // (The bar with the button is shown in a read-only window only.)
      if (w.taking || !st.editKey || !st.readOnly) return;
      w.taking = true;
      const r = await st.takeOver();
      if (r.ok) await opener.reloadTakenOver(loc, st.name);
      w.taking = false;
    },
    /** The window is gone: its locks and messages at once, nothing of it is saved or sent any more. */
    close() {
      w.closed = true;
      lh.crash(id);
      lb.crash(id);
      void cloud.leave();
      st.set({ kind: 'memory' }, '');
    },
    live: () => !w.closed && !!cloud.session && cloud.info?.role === 'owner',
    holds: () => !w.closed && (st.lockState === 'own' || st.lockState === 'handing' || st.lockState === 'taking'),
  };
}
type Win = ReturnType<typeof openWindow>;

// ------------------------------------------------------------------ the table
type Event = 'on' | 'off' | 'take' | 'rename' | 'close' | 'net';
/**
 * How a pair may end: 'A' / 'B' = shared, that window holds the lock and is live; 'free' = shared, the window
 * that edited it was closed – nobody holds the lock, the other is only offered to continue; 'none' = not shared,
 * no lock, no live copy. (`net` = the network
 * lost for 250 ms.) Several = by timing. „close → on / off / rename“ can't happen: the window is gone.
 */
type End = 'A' | 'B' | 'free' | 'none';
const TABLE: [Event, Event, End[], string][] = [
  ['on', 'on', ['A'], 'one attempt, one live copy'],
  ['on', 'off', ['A', 'none'], 'ended only once it is on; before that nothing to end'],
  ['on', 'take', ['A', 'B', 'none'], 'nothing to take before B is read-only; then handed over with the live copy, or not shared'],
  ['on', 'rename', ['A', 'none'], 'not turned on when renamed while claiming, else shared at the new path'],
  ['on', 'close', ['A', 'free', 'none'], 'not in the file yet = not shared; else B is offered to continue'],
  ['on', 'net', ['A', 'none'], 'the live copy not made = not shared, the lock given up'],
  ['off', 'on', ['A', 'none'], 'refused while the end runs; after it a new live copy'],
  ['off', 'off', ['none'], 'ended once'],
  ['off', 'take', ['none', 'B'], 'refused to B while the end runs, or handed over before it: then B shares it on'],
  ['off', 'rename', ['none'], 'ended, no lock at either path'],
  ['off', 'close', ['none', 'free'], 'closed before the end was saved: the file still says shared'],
  ['off', 'net', ['none', 'A'], 'not deleted = still shared and live again'],
  ['take', 'on', ['B'], 'A is read-only: refused there'],
  ['take', 'off', ['B', 'none'], 'refused in A once it is being handed over; else as above'],
  ['take', 'take', ['B'], 'taken over once'],
  ['take', 'rename', ['A', 'B'], 'one lock, at the path where the file is; asked again when it moved meanwhile'],
  ['take', 'close', ['B', 'free'], 'B gets it with what A saved'],
  ['take', 'net', ['B'], 'the lock needs no network; live from the local copy'],
  ['rename', 'on', ['A', 'none'], 'shared at the new path'],
  ['rename', 'off', ['none'], 'no lock at either path'],
  ['rename', 'take', ['A', 'B'], 'taken over at the new path, or asked again there'],
  ['rename', 'rename', ['A'], 'the lock at the last path'],
  ['rename', 'close', ['free'], 'the lock gone with the window'],
  ['rename', 'net', ['A'], 'local only'],
  ['close', 'take', ['B'], 'free: B continues with what was saved'],
  ['net', 'on', ['A', 'none'], 'refused offline'],
  ['net', 'off', ['A', 'none'], 'refused offline'],
  ['net', 'take', ['B'], 'the lock needs no network'],
  ['net', 'rename', ['A'], 'local only'],
  ['net', 'close', ['free'], 'the lock gone with the window'],
  ['net', 'net', ['A'], 'live again'],
];
const DELAYS = [0, 15, 45, 90, 180, 400, 450, 540];

const NET_DELAYS = [0, 90, 330, 400, 430, 470];

const pathOf = (name: string) => `/Projekty/${name}/${name}.aidraft.json`;
const times = (p: Project | null, t: string) => p?.blocks.filter((b) => b.text === t).length ?? 0;
/** The live copy as a colleague opening it now gets it: the snapshot and every update. */
function cloudContent(pid: string): Project {
  const eng = new SyncEngine();
  const bytes = (v: unknown) => (v as { toUint8Array(): Uint8Array }).toUint8Array();
  const version = cloudDocs.get(`projects/${pid}`)?.stateVersion;
  const chunks = [...cloudDocs].filter(([k, d]) => k.startsWith(`projects/${pid}/state/`) && d.v === version).map(([, d]) => d);
  chunks.sort((a, b) => Number(a.i) - Number(b.i));
  if (chunks.length) Y.applyUpdate(eng.doc, Uint8Array.from(chunks.flatMap((c) => [...bytes(c.data)])));
  for (const [k, d] of cloudDocs) if (k.startsWith(`projects/${pid}/updates/`)) Y.applyUpdate(eng.doc, bytes(d.u));
  return eng.read(newProject());
}

/** Lets the pairs of a group go on together once every one of them is ready. */
function barrier(n: number) {
  let open!: () => void;
  const all = new Promise<void>((r) => (open = r));
  return () => (--n <= 0 && open(), all);
}
let together: (() => Promise<void>) | null = null;
let loss: Promise<void> | null = null;
/** The network is lost for 250 ms (once for the pairs that lose it at the same moment). */
const loseNet = () =>
  (loss ??= (async () => {
    setNet(false);
    await wait(250);
    setNet(true);
    loss = null;
  })());

let seq = 0;
/** Runs one pair; what was wrong (empty = as the table says) and how it ended. */
async function run(first: Event, second: Event, ends: End[], delay: number): Promise<{ end: End | '?'; bad: string[] }> {
  const id = ++seq;
  const name = `Dvojice ${id}`;
  const later = `Prejmenovany ${id}`;
  const again = `Prejmenovany podruhe ${id}`;
  const [A, B] = [openWindow(`A${id}`), openWindow(`B${id}`)];
  const wins: Win[] = [A, B];
  const bad = new Set<string>();
  const until = async (what: string, cond: () => boolean, ms = 12_000) => {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) {
        bad.add(`nenastalo: ${what}`);
        return;
      }
      await wait(5);
    }
  };
  const p = newProject([
    { id: `s${id}`, type: 'scene', text: `INT. MÍSTO ${id} - DEN` },
    { id: `a${id}`, type: 'action', text: 'Základ.' },
  ]);
  p.meta.title = name;
  files.set(pathOf(name), JSON.stringify(p));
  mtimes.set(pathOf(name), ++clock);
  await A.opener.openPath(pathOf(name));
  await B.opener.openPath(pathOf(name));
  const typed: string[] = [];
  const type = (x: Win, text: string) => void (x.type(text) && typed.push(text));
  type(A, 'Napsáno v A předem.');
  type(B, 'Napsáno v B předem.');
  // Only the pairs that turn the sharing on start with a project that isn't shared.
  if (first !== 'on' && !(second === 'on' && (first === 'rename' || first === 'net'))) {
    await A.cloud.startSharing();
    await until('na začátku sdíleno', () => A.live() && B.st.lockState === 'elsewhere' && !B.st.pending && !A.st.pending);
  }
  const act = async (e: Event, nth: number) => {
    if (e === 'on') await A.cloud.startSharing();
    else if (e === 'off') await (A.cloud as unknown as { stopSharing(): Promise<void> }).stopSharing();
    else if (e === 'take') await B.take();
    else if (e === 'rename') {
      const to = nth && first === 'rename' ? again : later;
      const old = A.st.name;
      await A.st.rename(to).catch(() => undefined);
      void A.cloud.renamed(A.st.name, old);
    } else if (e === 'close') A.close();
    else await loseNet();
  };
  await together?.();
  // Every 3 ms: never two live owners, never live without the lock
  const watch = setInterval(() => {
    const live = wins.filter((x) => x.live());
    if (live.length > 1) bad.add('živě ve dvou oknech');
    for (const x of live) if (!x.holds()) bad.add(`živě bez zámku (${x.id[0]}: ${x.st.lockState})`);
  }, 3);
  const doing = new Set<string>();
  const start = (e: Event, nth: number) => (doing.add(`${nth + 1}. ${e}`), act(e, nth).finally(() => doing.delete(`${nth + 1}. ${e}`)));
  const running = [start(first, 0)];
  if (first !== 'close') type(A, 'Napsáno v A během.');
  // … and both go on typing, faster than the project follows the editor, until both events are done
  let keys = 0;
  const typing = setInterval(() => (keys++, type(A, `Píše A ${keys}.`), type(B, `Píše B ${keys}.`)), 90);
  await wait(delay);
  running.push(start(second, 1));
  type(B, 'Napsáno v B během.');
  await Promise.race([Promise.all(running), wait(15_000)]);
  await wait(150);
  clearInterval(typing);
  if (A.w.closed) for (const d of [...doing]) if (!d.endsWith('take')) doing.delete(d); // what a window that is gone was doing
  if (doing.size) bad.add(`neskončilo: ${[...doing].join(', ')}`);

  if (delay % 60) for (const x of wins) if (!x.w.closed && !x.st.readOnly) void x.st.saveCurrent(); // else by the autosave
  // Settled: nothing unsaved, no waiting lock, the same end twice in a row
  // (Renamed twice at once: the second name's file may be in the first one's folder.)
  const fileNow = () => [...files.keys()].find((f) => [again, later, name].some((n) => f.endsWith(`/${n}.aidraft.json`)))!;
  const content = () => JSON.parse(files.get(fileNow())!) as Project;
  const holder = (path: string) => lh.holder(lockName.edit(localLockKey(path, '')));
  const end = (): End | '?' => {
    const pid = content().share?.pid;
    const h = holder(fileNow());
    const live = wins.filter((x) => x.live());
    if (!pid) return !h && !live.length ? 'none' : '?';
    const one = wins.find((x) => x.id === h);
    if (!h) return A.w.closed && !live.length && B.st.readOnly ? 'free' : '?';
    if (!one || live.length !== 1 || live[0] !== one || one.st.lockState !== 'own') return '?';
    return wins.some((x) => x !== one && !x.w.closed && !x.st.readOnly) ? '?' : (one.id[0] as End);
  };
  const quiet = () => wins.every((x) => x.w.closed || !x.st.pending);
  let since = Date.now();
  let was: End | '?' = '?';
  await until('ustálený konec', () => {
    const now = quiet() ? end() : '?';
    if (now !== was) [was, since] = [now, Date.now()];
    return now !== '?' && Date.now() - since > 300;
  }, 15_000);
  const got = end();
  if (got !== 'free' && A.w.copies + B.w.copies) bad.add(`text jen v konfliktní kopii (A ${A.w.copies}, B ${B.w.copies})`);
  if (got === 'none' && !A.w.closed && first !== 'take' && second !== 'take' && A.st.readOnly) bad.add('A jen pro čtení, i když sdílení skončilo');
  if (got === '?') bad.add(`stav: soubor ${content().share ? 'sdílený' : 'nesdílený'}, zámek ${holder(fileNow()) ?? '–'}, A ${A.w.closed ? 'zavřené' : `${A.st.lockState}${A.live() ? ' živě' : ''}${A.st.pending ? ' neuloženo' : ''}`}, B ${B.st.lockState}${B.live() ? ' živě' : ''}${B.st.pending ? ' neuloženo' : ''}`);

  // Whoever may edit goes on typing; what was typed is in the file and in the live copy once
  const on = got === 'B' ? B : got === 'A' || !A.w.closed ? A : B;
  if (got !== 'free') type(on, 'Dál po obou dějích.');
  for (const x of wins) if (!x.w.closed && x.st.pending && !x.st.readOnly) void x.st.saveCurrent();
  await until('uloženo', quiet, 10_000);
  const pid = content().share?.pid;
  const once = (where: string, q: () => Project) => {
    // (What a closed window typed right before its end may be missing – never doubled.)
    const wrong = () => ['Základ.', ...typed].filter((t) => (A.w.closed && / A( |$)/.test(t) ? times(q(), t) > 1 : times(q(), t) !== 1));
    return until(`text jednou: ${where}`, () => !wrong().length, 5000).then(() => {
      for (const t of wrong()) bad.add(`${where}: ${times(q(), t)}× „${t}“`);
    });
  };
  await once('soubor', content);
  const mine = () => [...cloudDocs].filter(([k, d]) => /^projects\/[^/]+$/.test(k) && [name, later, again].includes(String(d.title))).map(([k]) => k.slice(9));
  if (pid) {
    if (got !== 'free') await once('živá kopie', () => cloudContent(pid));
    else for (const t of typed) if (times(cloudContent(pid), t) > 1) bad.add(`živá kopie: víckrát „${t}“`);
    // (Closed while its live copy was being deleted: the next opening finds it gone and drops the sharing, #60.)
    if (!mine().includes(pid) && !(A.w.closed && first === 'off')) bad.add('soubor je sdílený, živá kopie není');
  }
  // A closed window can't clean after itself (an unfinished copy is removed later by the account's list).
  // (The same for one whose making and removing both failed without the network: marked `creating`.)
  const extra = mine().filter((x) => x !== pid && !cloudDocs.get(`projects/${x}`)?.creating).length;
  if (extra && !A.w.closed) bad.add(`zůstala živá kopie bez projektu (${extra})`);
  for (const f of [name, later, again].map(pathOf)) if (f !== fileNow() && holder(f)) bad.add(`zámek na cestě bez souboru: ${holder(f)}`);
  if (!pid && wins.some((x) => !x.w.closed && x.st.lockState === 'elsewhere')) bad.add('okno je jen pro čtení, i když nikdo neupravuje');
  if (got !== '?' && !ends.includes(got)) bad.add(`skončilo jako „${got}“`);
  clearInterval(watch);
  for (const x of wins) if (!x.w.closed) x.close();
  return { end: got, bad: [...bad] };
}

// ------------------------------------------------------------------ all pairs
const results = new Map<string, { ends: Set<string>; bad: string[]; n: number }>();
const keyOf = (a: Event, b: Event) => `${a} → ${b}`;
async function one([a, b, ends]: (typeof TABLE)[number], delay: number) {
  const r = await run(a, b, ends, delay).catch((e: unknown) => ({ end: '?' as const, bad: [`chyba: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`] }));
  const k = keyOf(a, b);
  const x = results.get(k) ?? { ends: new Set<string>(), bad: [], n: 0 };
  x.ends.add(r.end);
  x.n++;
  x.bad.push(...r.bad.map((m) => `po ${delay} ms: ${m}`));
  results.set(k, x);
}
const started = Date.now();
const withNet = (r: (typeof TABLE)[number]) => r[0] === 'net' || r[1] === 'net';
{
  // The pairs without the network: several at a time (each has its own files, windows and locks)
  const jobs = DELAYS.flatMap((d) => TABLE.filter((r) => !withNet(r)).map((r) => () => one(r, d)));
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) await j();
  }));
}
// The network is one for all: the pairs that lose it at the same moment run together.
for (const group of [TABLE.filter((r) => r[0] === 'net'), TABLE.filter((r) => r[1] === 'net' && r[0] !== 'net')]) {
  for (const d of NET_DELAYS) {
    together = barrier(group.length);
    await Promise.all(group.map((r) => one(r, d)));
  }
}
together = null;

let fails = 0;
const check = (name: string, got: unknown, exp: unknown) => {
  const ok = JSON.stringify(got) === JSON.stringify(exp);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} #581 ${name}${ok ? '' : `\n     got ${JSON.stringify(got)}\n     exp ${JSON.stringify(exp)}`}`);
};
{
  // The sharing turned on and ended in turns by both windows: an unshared file stays editable in both (D-074)
  const id = ++seq;
  const p = newProject([{ id: `x${id}`, type: 'action', text: 'Základ.' }]);
  const path = pathOf(`Stridave ${id}`);
  files.set(path, JSON.stringify(p));
  mtimes.set(path, ++clock);
  const [A, B] = [openWindow(`A${id}`), openWindow(`B${id}`)];
  await A.opener.openPath(path);
  await B.opener.openPath(path);
  const until = async (cond: () => boolean) => {
    for (const end = Date.now() + 8000; !cond() && Date.now() < end; ) await wait(5);
  };
  const end = (x: Win) => (x.cloud as unknown as { stopSharing(): Promise<void> }).stopSharing();
  const states: unknown[] = [];
  for (const [x, y] of [[A, B], [B, A]]) {
    await x.cloud.startSharing();
    await until(() => x.live() && y.st.lockState === 'elsewhere');
    // „Sdílet“ once more, its live copy being opened again: no second one
    const pid = x.w.shown.share?.pid;
    await x.cloud.leave();
    const opening = x.cloud.reconnect();
    await x.cloud.startSharing();
    await opening;
    await x.cloud.leave();
    await x.cloud.startSharing();
    states.push([x.w.shown.share?.pid === pid, x.live()]);
    await end(x);
    await until(() => y.st.lockState === 'free');
    await y.take();
    await wait(150);
    states.push([x.st.readOnly, y.st.readOnly]);
  }
  check('shared and ended by both windows in turns – one live copy, then both edit again', [states, [...cloudDocs.values()].filter((d) => d.title === `Stridave ${id}`).length], [[[true, true], [false, false], [true, true], [false, false]], 0]);
  // The server unreachable just when the live copy was made: the other window takes the editing over (or continues once
  // the first one ended with the sharing saved) before the live copy is open: what both typed goes into it
  for (const ended of [false, true]) {
    const name = `${ended ? 'Hned zavreny' : 'Hned prevzaty'} ${id}`;
    const path2 = pathOf(name);
    files.set(path2, JSON.stringify(newProject([{ id: `h${id}`, type: 'action', text: 'Základ.' }])));
    mtimes.set(path2, ++clock);
    const w = ended ? 'e' : 't'; // (a closed window's name is never used again)
    const [C, D] = [openWindow(`C${id}${w}`), openWindow(`D${id}${w}`)];
    await C.opener.openPath(path2);
    await D.opener.openPath(path2);
    const on = C.cloud.startSharing();
    const made = () => [...cloudDocs].find(([k, d]) => /^projects\/[^/]+$/.test(k) && d.title === name)?.[0];
    await until(() => !!made());
    unavailable.add(made()!); // the live copy can't be opened here now
    C.type('Napsáno v C.');
    await on;
    await until(() => D.st.lockState === 'elsewhere');
    if (ended) {
      await C.st.saveCurrent();
      C.close();
      await until(() => D.st.lockState === 'free'); // „Pokračovat v úpravách“ is offered
    }
    await D.take();
    D.type('Napsáno v D.');
    await D.st.saveCurrent();
    D.type('Dál v D.');
    unavailable.clear();
    await D.cloud.reconnect();
    await D.st.saveCurrent();
    const got = () => ['Základ.', 'Napsáno v C.', 'Napsáno v D.', 'Dál v D.'].map((t) => times(cloudContent(made()!.slice(9)), t));
    await until(() => got().every((n) => n === 1));
    check(`the server unreachable, ${ended ? 'the first window ended' : 'the editing taken over'} – what both typed is in it once, no conflict copy`, [got(), D.live(), C.w.copies + D.w.copies], [[1, 1, 1, 1], true, 0]);
    if (!ended) C.close();
    D.close();
  }
  // „Sdílet“ at a shared project whose live copy isn't open, another project opened meanwhile: that one isn't shared
  {
    await A.cloud.startSharing();
    await until(() => A.live());
    await A.st.saveCurrent();
    await A.cloud.leave();
    const other = pathOf(`Jiny ${id}`);
    files.set(other, JSON.stringify(newProject([{ id: `j${id}`, type: 'action', text: 'Nesdílet.' }])));
    mtimes.set(other, ++clock);
    const n = cloudDocs.size;
    const asked = A.cloud.startSharing();
    const p2 = JSON.parse(files.get(other)!) as Project;
    A.cloud.noteLoaded(p2); // the other project is loaded while the live copy is being opened
    const p1 = A.w.shown;
    A.w.shown = p2;
    A.w.editor = p2.blocks;
    await asked;
    check('„Sdílet“ and another project opened meanwhile – that one isn’t shared', [p2.share ?? null, cloudDocs.size - n], [null, 0]);
    A.cloud.noteLoaded(p1);
    A.w.shown = p1;
    A.w.editor = p1.blocks;
  }
  // A colleague's change arrives, isn't shown yet and the live copy is left; typed on, joined again: nothing of theirs is lost
  await A.cloud.reconnect();
  await until(() => A.live());
  const pid = A.w.shown.share!.pid;
  const doc = A.cloud.session!.engine.doc;
  const col = new SyncEngine();
  Y.applyUpdate(col.doc, Y.encodeStateAsUpdate(doc));
  const theirs = col.read(newProject());
  col.pushBlocks([...theirs.blocks, { id: `k${id}`, type: 'action', text: 'Od kolegy.' }]);
  const u = Y.encodeStateAsUpdate(col.doc, Y.encodeStateVector(doc));
  cloudDocs.set(`projects/${pid}/updates/kolega`, { u: { toUint8Array: () => u }, by: 'u2' });
  Y.applyUpdate(doc, u, REMOTE_ORIGIN);
  await A.cloud.leave();
  A.type('Po odpojení.');
  await A.cloud.reconnect();
  await A.st.saveCurrent();
  const kept = () => times(cloudContent(pid), 'Po odpojení.') + A.w.copies;
  await until(() => kept() > 0);
  check('a colleague’s change not shown yet when the live copy was left stays; what was typed is there or in a copy', [times(cloudContent(pid), 'Od kolegy.'), times(A.w.shown, 'Od kolegy.'), kept()], [1, 1, 1]);
  A.close();
  B.close();
}
for (const [a, b, ends, why] of TABLE) {
  const r = results.get(keyOf(a, b))!;
  const ok = !r.bad.length && r.n === (withNet([a, b, ends, why]) ? NET_DELAYS : DELAYS).length;
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} #581 ${keyOf(a, b)} [${ends.join(' / ')}]: ${why} (${[...r.ends].join(', ')})`);
  for (const m of [...new Set(r.bad)].slice(0, 12)) console.log(`     got ${m}`);
}
console.log(`${seq} runs in ${Math.round((Date.now() - started) / 1000)} s`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
