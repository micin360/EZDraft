// Opening another project fails: the store must never stay bound to a file whose content isn't the
// open project – nothing of project A may be autosaved into project B (or the other way round), a
// detached project writes nowhere, a failed save stays known and the Drive outbox stays intact.
//
// ProjectStore runs its real file and Drive code here: a fake Tauri (in-memory file system + path
// API, test-only) stands in for the desktop app and Drive works from its local copy (offline, no
// account – no request ever leaves the test). The opening steps are the real ones (src/opening.ts,
// ProjectOpener); only main.ts's UI steps (loading into the editor, messages) are stand-ins (#37).
import './offline-setup';
import { newProject, normalizeProject, Project } from '../src/types';
import { APP_LEVEL, follows, nextRev } from '../src/caps';
import { CAREFUL_SENTENCE, TAKEN_SENTENCE } from '../src/local/merge';
import { readProjectFile } from './css-util';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
import { valueHash } from '../src/conflicts';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// Drive rows and saves are an account's (D-080): the tests run signed in as a test account.
(await import('../src/local/db')).setCurrentAccount('uT');

// ------------------------------------------------------------------ fake Tauri (test-only)
const files = new Map<string, string>();
const mtimes = new Map<string, number>();
const dirs = new Set<string>();
const failWrites = new Set<string>();
/** Writes whose content contains one of these texts fail (test-only). */
const failContent = new Set<string>();
let failMkdir = false;
/** While set, mkdir waits for it (test-only: something happens while a project folder is created). */
let mkdirGate: Promise<void> | null = null;
/** applyMerged throws this many more times (test-only). */
let failApplyMerged = 0;
let clock = 1000;
/** Writes keep the file's previous mtime (test-only: a coarse file system, e.g. FAT – 2 s). */
let freezeMtime = false;
const dialogs: string[] = [];
/** The next matching write waits until released (test-only: another window runs meanwhile, #52). */
/** Holds the next local rename (native command) until released. */
let renameGate: { reached: () => void; release: Promise<void> } | null = null;
/** The app may not look here (until the user confirms the folder). */
let noAccess: string | null = null;
/** The next rename happens (whole, or only the folder) and the app ends before it hears of it (#765). */
let endsInRename: 'whole' | 'folder' | null = null;
let writeGate: { when: (path: string, text: string) => boolean; reached: () => void; release: Promise<void> } | null = null;
/** Runs once right after the next stat (test-only: another program writes between the time check and the write). */
let onStat: ((path: string) => void) | null = null;
/** #219: sizes a stat reports instead of the content's (a file of 250 MB without holding it); reads counted. */
const statSize = new Map<string, number>();
/** #219: paths whose next stat fails (size unknown). */
const statFails = new Set<string>();
let textReads = 0;
/** #219: the answer to the next ask dialogs (null = the dialog fails); what they asked. */
let askAnswer: boolean | null = null;
const asked: string[] = [];
/** Renames whose source is one of these fail (test-only, #72). */
const failRename = new Set<string>();
/** A write into a folder that doesn't exist fails, as on a real disk (test-only, #52). */
let strictParents = false;
const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/');
const enc = new TextEncoder();
const dec = new TextDecoder();
/** The Fetch standard's forbidden request header names: the web view drops them (#295). */
const FETCH_FORBIDDEN = new Set(['accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method', 'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive', 'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via']);
type Args = Record<string, unknown> & { path?: string; paths?: string[]; message?: string };
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: Args, options?: { headers?: Record<string, string> }) {
    const p = args?.path !== undefined ? norm(String(args.path)) : '';
    switch (cmd) {
      // A screenplay is read as bytes and decoded like an import (#509); a project as text.
      case 'plugin:fs|read_file':
      case 'plugin:fs|read_text_file': {
        textReads++;
        if (!files.has(p)) throw new Error(`soubor neexistuje: ${p}`);
        const read = files.get(p)!;
        // Another program writes the file right after this read (once, test-only).
        const after = onRead;
        onRead = null;
        after?.(p);
        return enc.encode(read);
      }
      case 'plugin:fs|write_text_file': {
        const target = norm(decodeURIComponent(options!.headers!.path));
        if (failWrites.has(target)) throw new Error('zápis selhal');
        const text = dec.decode(args as unknown as Uint8Array);
        if ([...failContent].some((t) => text.includes(t))) throw new Error('zápis selhal');
        const gate = writeGate;
        if (gate?.when(target, text)) {
          writeGate = null;
          gate.reached();
          await gate.release;
        }
        const opts = JSON.parse(options!.headers!.options ?? 'null') as { create?: boolean; createNew?: boolean } | null;
        if (opts?.create === false && !files.has(target)) throw new Error(`soubor neexistuje: ${target}`);
        if (opts?.createNew && files.has(target)) throw new Error(`soubor už existuje: ${target}`);
        if (strictParents && !dirs.has(target.replace(/\/[^/]*$/, ''))) throw new Error(`složka neexistuje: ${target}`);
        files.set(target, text);
        mtimes.set(target, freezeMtime && mtimes.has(target) ? mtimes.get(target)! : ++clock);
        return;
      }
      case 'plugin:fs|rename':
        renamePath(norm(String(args.oldPath)), norm(String(args.newPath)));
        return;
      case 'local_write': {
        // The app's command (src-tauri/src/localfile.rs): one OS lock per file shared by every "app
        // instance" of the test, the expected state checked under it, the file replaced whole.
        if (!nativeFs) return { kind: 'unsupported' };
        // As WebView2 / Chromium: a forbidden header name of the Fetch standard never reaches the command (#295).
        const h = Object.fromEntries(Object.entries(options!.headers!).filter(([k]) => !FETCH_FORBIDDEN.has(k.toLowerCase()) && !/^(proxy|sec)-/i.test(k)));
        // As the command: a value that isn't visible ASCII (HeaderValue::to_str) counts as missing.
        const ok = (v: string | undefined) => typeof v === 'string' && /^[\x20-\x7e]+$/.test(v);
        if (!ok(h['ezd-dir']) || !ok(h['ezd-file']) || !ok(h['ezd-expect'])) throw new Error('neplatný požadavek na uložení');
        const dir = norm(decodeURIComponent(h['ezd-dir']));
        const target = norm(`${dir}/${decodeURIComponent(h['ezd-file'])}`);
        const text = dec.decode(args as unknown as Uint8Array);
        let expect = decodeURIComponent(h['ezd-expect']);
        if (expect === 'newfolder') {
          // As the command (#765): the folder and its file in one step, no empty folder after a failure.
          if (failMkdir) throw new Error('disk je jen pro čtení');
          if (mkdirGate) await mkdirGate;
          if (dirs.has(dir) || [...files.keys()].some((f) => f.startsWith(dir + '/'))) return { kind: 'exists' };
          dirs.add(dir);
          expect = 'absent';
          const undo = () => void (![...files.keys()].some((f) => f.startsWith(dir + '/')) && dirs.delete(dir));
          return osLock(target, write).then((r) => ((r as { kind: string }).kind !== 'written' && undo(), r), (e) => (undo(), Promise.reject(e)));
        }
        return osLock(target, write);
        async function write() {
          if (forceOutcome) {
            const o = forceOutcome;
            forceOutcome = null;
            return o;
          }
          const gate = writeGate;
          if (gate?.when(target, text)) {
            writeGate = null;
            gate.reached();
            await gate.release;
          }
          if (failWrites.has(target) || [...failContent].some((t) => text.includes(t))) throw new Error('zápis selhal');
          if (strictParents && !dirs.has(dir)) return { kind: 'missing' };
          const there = files.has(target);
          const now = String(mtimes.get(target) ?? 0);
          if (expect === 'absent' && there) return { kind: 'exists' };
          if (expect !== 'absent' && !there) return { kind: 'missing' };
          if (expect.startsWith('mtime:') && expect.slice(6) !== now) return { kind: 'changed', mtime: now };
          // As the command (#27): another file never written; a damaged one only exactly as agreed, kept first.
          let copy: string | null = null;
          if (there) {
            const old = files.get(target)!;
            const found = classify(old);
            const dmg = /^damaged:(\d+):(\d+):([0-9a-f]{16}):(.+)$/.exec(expect);
            if (expect.startsWith('damaged:') && !dmg) throw new Error('neplatný požadavek');
            if (dmg && dmg[1] !== now) return { kind: 'changed', mtime: now };
            if (found === 'other') return { kind: 'notproject' };
            if (found === 'project' && dmg) return { kind: 'changed', mtime: now };
            if (found === 'notjson') {
              const token = { mtime: now, len: enc.encode(old).length, hash: fnv(old) };
              if (!dmg) return { kind: 'damaged', ...token };
              if (Number(dmg[2]) !== token.len || dmg[3] !== token.hash) return { kind: 'changed', mtime: now };
              if (failCopy) {
                failCopy = false;
                return { kind: 'copyfailed', why: 'disk je plný (test)' };
              }
              const stem = target.slice(target.lastIndexOf('/') + 1).replace(/\.json$/, '');
              for (let i = 1; ; i++) {
                const name = `${stem} (poškozený ${dmg[4]})${i > 1 ? ` (${i})` : ''}.txt`;
                if (files.has(`${dir}/${name}`)) continue;
                files.set(`${dir}/${name}`, old);
                copy = name;
                break;
              }
            }
          }
          nativeWrites++;
          files.set(target, text);
          mtimes.set(target, freezeMtime && mtimes.has(target) ? mtimes.get(target)! : ++clock);
          return { kind: 'written', mtime: String(mtimes.get(target)), atomic: true, copy };
        }
      }
      case 'local_rename': {
        if (!nativeFs) return { kind: 'unsupported' };
        const a = args as unknown as { dir: string; file: string; toDir: string | null; toFile: string };
        const old = norm(`${a.dir}/${a.file}`);
        if (endsInRename) {
          const nd = norm(a.toDir!);
          renamePath(norm(a.dir), nd);
          if (endsInRename === 'whole') renamePath(`${nd}/${a.file}`, `${nd}/${a.toFile}`);
          endsInRename = null;
          return new Promise(() => undefined);
        }
        return osLock(old, async () => {
          const rg = renameGate;
          if (rg) {
            renameGate = null;
            rg.reached();
            await rg.release;
          }
          if (!files.has(old)) return { kind: 'missing' };
          const busy = (d: string) => dirs.has(d) || files.has(d) || [...files.keys()].some((f) => f.startsWith(d + '/'));
          if (a.toDir === null) {
            const target = norm(`${a.dir}/${a.toFile}`);
            if (busy(target)) return { kind: 'exists' };
            renamePath(old, target);
            return { kind: 'renamed', dir: norm(a.dir), file: a.toFile };
          }
          const nd = norm(a.toDir);
          if (busy(nd)) return { kind: 'exists' };
          if (a.toFile !== a.file && busy(norm(`${a.dir}/${a.toFile}`))) return { kind: 'exists' };
          renamePath(norm(a.dir), nd);
          try {
            renamePath(`${nd}/${a.file}`, `${nd}/${a.toFile}`);
            return { kind: 'renamed', dir: nd, file: a.toFile };
          } catch (e) {
            try {
              renamePath(nd, norm(a.dir));
            } catch {
              return { kind: 'half', dir: nd, file: a.file, why: (e as Error).message };
            }
            throw e;
          }
        });
      }
      case 'plugin:fs|exists':
        if (noAccess && p.startsWith(noAccess)) throw new Error(`forbidden path: ${p}, maybe it is not allowed on the scope for \`allow-exists\` permission in your capability file`);
        return files.has(p) || dirs.has(p);
      case 'plugin:fs|stat': {
        if (!files.has(p)) throw new Error(`soubor neexistuje: ${p}`);
        // Once (the size check; the time checks after it work): the size unknown (#219).
        if (statFails.delete(p)) throw new Error(`stat selhal: ${p}`);
        const st = { isFile: true, isDirectory: false, isSymlink: false, size: statSize.get(p) ?? files.get(p)!.length, mtime: mtimes.get(p) ?? 0, atime: null, birthtime: null, readonly: false };
        const after = onStat;
        onStat = null;
        after?.(p);
        return st;
      }
      case 'plugin:fs|mkdir':
        if (failMkdir) throw new Error('disk je jen pro čtení');
        if (mkdirGate) await mkdirGate;
        // Without `recursive` an existing folder is an error (as on a real disk).
        if (!(args.options as { recursive?: boolean } | undefined)?.recursive && (dirs.has(p) || [...files.keys()].some((f) => f.startsWith(p + '/')))) throw new Error(`složka už existuje: ${p}`);
        dirs.add(p);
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
        // A question (ask: custom buttons, #219): answered by askAnswer with the button's label.
        const custom = (args.buttons as { OkCancelCustom?: [string, string] } | undefined)?.OkCancelCustom;
        if (custom) {
          asked.push(String(args.message));
          if (askAnswer === null) throw new Error('dialog selhal');
          return askAnswer ? custom[0] : custom[1];
        }
        dialogs.push(String(args.message));
        return;
      }
      default:
        throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
    }
  },
};
/** Renames a file or a folder (with everything in it); the mtime stays (as on common file systems). */
function renamePath(from: string, to: string) {
  if (failRename.has(from)) throw new Error('přejmenování selhalo');
  for (const [f, c] of [...files]) {
    if (f !== from && !f.startsWith(from + '/')) continue;
    const nf = to + f.slice(from.length);
    files.set(nf, c);
    mtimes.set(nf, mtimes.get(f) ?? 0);
    files.delete(f);
    mtimes.delete(f);
  }
  for (const d of [...dirs]) {
    if (d !== from && !d.startsWith(from + '/')) continue;
    dirs.delete(d);
    dirs.add(to + d.slice(from.length));
  }
}
/** The app's own file commands are there (false = as on iPadOS: the fs plugin writes, #69). */
let nativeFs = true;
/** Writes done by the app's command (test-only). */
let nativeWrites = 0;
/** The next local_write answers this instead of writing (test-only: busy, readonly …). */
let forceOutcome: Record<string, unknown> | null = null;
/** The next copy of a damaged file fails (test-only, #27). */
let failCopy = false;
/** As the command's `classify` (src-tauri/src/localfile.rs). */
function classify(text: string): 'project' | 'other' | 'notjson' {
  try {
    const j = JSON.parse(text.replace(/^\uFEFF/, '')) as { blocks?: unknown } | null;
    return j && typeof j === 'object' && Array.isArray(j.blocks) ? 'project' : 'other';
  } catch {
    return 'notjson';
  }
}
/** Kept copies of damaged files in a folder (test-only, #27). */
const copiesIn = (dir: string) => [...files.keys()].filter((f) => f.startsWith(dir + '/') && f.includes('poškozený')).sort();
/** FNV-1a 64 of the UTF-8 bytes, hex (as the command's token). */
function fnv(text: string): string {
  let h = 0xcbf29ce484222325n;
  for (const b of enc.encode(text)) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n);
  return h.toString(16).padStart(16, '0');
}
const osLocks = new Map<string, Promise<unknown>>();
/** The OS lock of a file (one per path, letter case unified, shared by all app instances of the test). */
function osLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const k = path.toLowerCase();
  const run = (osLocks.get(k) ?? Promise.resolve()).then(fn, fn);
  osLocks.set(k, run.catch(() => undefined));
  return run;
}
/** Runs once right after the next file read (test-only: the file changes while it is being opened). */
let onRead: ((path: string) => void) | null = null;
let network = 0;
globalThis.fetch = (() => {
  network++;
  return Promise.reject(new Error('síť je v testu zakázaná'));
}) as typeof fetch;

const { connectivity } = await import('../src/local/connectivity');
const { db, deleteDocs, getDoc, putDoc } = await import('../src/local/db');
const { syncQueue, SyncQueue, NotReady } = await import('../src/local/syncqueue');
const { localLockKey, lockName, NO_ANSWER, ProjectLocks } = await import('../src/local/projectlock');
const { FORBIDDEN_MSG, FORBIDDEN_NO_GATE_MSG } = await import('../src/local/access');
const { FILE_MISSING_MSG, ProjectStore, deliverDriveSnapshot, DeviceFull, opensAsProjectFile, storeDeviceOnly, StaleOpen, DriveDamaged, onOlderVersionSaved, RESTORED_COPY_WHY, contentMark } = await import('../src/store');
type FileDamaged = import('../src/store').FileDamaged;
connectivity.report(false); // the Drive outbox keeps everything (nothing is delivered in the test)

/** Rows of an image version kept on the device for a record (#35: `cimg:<record>:<hash>`). */
const imgRows = async (id: string | undefined) => (id ? db.docs.where('key').startsWith(`cimg:${id}:`).toArray() : []);
const deleteImg = async (id: string) => {
  const ks = (await db.docs.where('key').startsWith(`cimg:${id}:`).primaryKeys()) as string[];
  await deleteDocs(...ks, ...ks.map((k) => `dcopy:${k}`));
};
let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------------ the app around the store
/** state.project of main.ts – replaced (new object) only by loadProject. */
let open: Project = newProject();
const store = new ProjectStore({
  project: () => open,
  changed() {},
  setRev(rev) {
    open.rev = rev;
  },
  applyMerged(_snapshot, merged) {
    if (failApplyMerged > 0 && failApplyMerged--) throw new Error('zobrazení selhalo');
    open = merged;
  },
});

// The real opening steps (src/opening.ts) with main.ts's UI steps as test stand-ins.
const { OpenAttempts, ProjectOpener, BackupWriter } = await import('../src/opening');
type Faults = { midway?: boolean; afterOpen?: boolean };
/** Faults of the next opening (test-only). */
let faults: Faults = {};
/** loadProject: `midway` = an error after the open project was replaced (editor / Beat Board / UI). */
function loadProject(p: Project, f: Faults = faults) {
  const before = open;
  open = p;
  if (f.midway) {
    open = { ...p, blocks: before.blocks }; // half loaded: the new project's data, the old script
    throw new Error('vykreslení selhalo');
  }
}
const attempts = new OpenAttempts({ project: () => open, store });
const noBackups = { write: async () => 'off' as const, start: async () => null, take: async () => null, list: async () => [] };
const writer = new BackupWriter({
  backups: noBackups,
  store,
  project: () => open,
  shown: () => open,
  dirty: () => false,
  isGuest: () => false,
  guestPid: () => null,
  noteFile() {},
  quotaFull() {},
  attempts,
  timers: { set: () => 0, clear() {} },
});
/** Messages of the opener (main.ts shows them as dialogs). */
const opened: string[] = [];
const opener = new ProjectOpener({
  store,
  backups: noBackups,
  attempts,
  writer,
  load: (p) => loadProject(p),
  afterOpen: () => {
    if (faults.afterOpen) throw new Error('chyba UI po otevření');
  },
  beforeSwitch: async () => true,
  setDirty() {},
  setPendingShared() {},
  notify: (m) => void opened.push(m),
  addRecent() {},
  errMsg: (e) => String(e),
});
/** Runs one opening with these faults; the error it ended with (null = opened). */
async function withFaults(f: Faults, run: () => Promise<unknown>): Promise<unknown> {
  faults = f;
  try {
    await run();
    return null;
  } catch (e) {
    return e;
  } finally {
    faults = {};
  }
}
const openFromPath = (path: string, f: Faults = {}) => withFaults(f, () => opener.openPath(path));
async function openFromDrive(id: string, f: Faults = {}): Promise<unknown> {
  // ProjectOpener reports a failed Drive opening (it doesn't throw): the message is the result.
  const n = opened.length;
  const e = await withFaults(f, () => opener.openDrive({ id, name: `${id}.aidraft.json` }));
  return e ?? (opened.length > n ? new Error(opened[opened.length - 1]) : null);
}
function loadShared(p: unknown, title: string, f: Faults = {}): unknown {
  faults = f;
  try {
    opener.loadShared(p, title);
    return null;
  } catch (e) {
    return e;
  } finally {
    faults = {};
  }
}
/** restoreLast: the last file (or Drive project) first, then the backup (ProjectOpener.openBackupData). `bound`: where the file had bound the store. */
async function restoreLast(loc: { kind: 'local'; dir: string; file: string } | { kind: 'drive'; fileId: string; folderId: null }, backup: unknown, f: Faults = {}) {
  const bound: string[] = [];
  const set = store.set.bind(store);
  // Where the store gets bound (test-only spy).
  store.set = (l, name) => {
    set(l, name);
    bound.push(where());
  };
  faults = f; // the file's content never loads here (damaged): the faults hit loading the backup
  try {
    const r = await opener.openBackupData({ project: backup, loc, name: 'Záloha', dirty: false, guestPid: null, backupId: 'x', at: 1, pending: false } as never);
    return { ok: r.r === true, bound: bound.find((l) => l !== 'memory') ?? null };
  } finally {
    store.set = set;
    faults = {};
  }
}

// ------------------------------------------------------------------ helpers
const ROOT = '/Dokumenty/AIDraft';
const projectNamed = (title: string, text: string) => {
  const p = newProject([
    { id: 'b1', type: 'scene', text: `INT. ${title.toUpperCase()} - DEN` },
    { id: 'b2', type: 'action', text },
  ]);
  p.meta.title = title;
  return p;
};
const pathOf = (name: string) => `${ROOT}/${name}/${name}.aidraft.json`;
function writeFile(path: string, content: string) {
  files.set(path, content);
  mtimes.set(path, ++clock);
  dirs.add(path.replace(/\/[^/]*$/, ''));
}
const where = () => (store.loc.kind === 'local' ? store.loc.file : store.loc.kind === 'drive' ? `drive:${store.loc.fileId}` : 'memory');
/** The user types into whatever is open; autosave writes it (immediately, like Ctrl+S). */
async function userEdits(text: string) {
  open = { ...open, blocks: [...open.blocks, { id: `e${++clock}`, type: 'action', text }] };
  store.changed();
  return store.save();
}
const cached = async (id: string) => (await getDoc(`cache:drive:uT:${id}`))?.content as string | undefined;
const outbox = async (id: string) => (await syncQueue.pendingFor('drive-save', id)).map((i) => i.payload as string);
/** Delivers until what the delivery leaves behind is there (#715): one that could not go yet is only tried again later. */
const flushUntil = async (done: () => unknown) => {
  for (let i = 0; i < 10; i++) {
    await syncQueue.flush();
    if (await done()) return;
    // Rare (#715): why the first one was not enough, for whoever reads the output.
    let s: unknown;
    syncQueue.subscribe((x) => (s = x))();
    console.log(`     (a delivery more needed, ${i + 1}: ${JSON.stringify(s)})`);
    await wait(20);
  }
};

/** Fresh start: project A open from its local file. */
async function openA() {
  failMkdir = false;
  failWrites.clear();
  writeFile(pathOf('Alfa'), JSON.stringify(projectNamed('Alfa', 'Projekt Alfa.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('setup: project A opened from its file', [await openFromPath(pathOf('Alfa')), where(), open.meta.title], [null, 'Alfa.aidraft.json', 'Alfa']);
}
/** Fresh start: project A open from Drive. */
async function openDriveA() {
  await putDoc({ key: 'cache:drive:uT:dA', content: JSON.stringify(projectNamed('Alfa', 'Projekt Alfa na Disku.')) });
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('setup: project A opened from Drive', [await openFromDrive('dA'), where(), open.meta.title], [null, 'drive:dA', 'Alfa']);
}

const CORRUPT = '{"format":"aidraft","version":1,"blocks":[{"id":"x","type":"sce';
const NOT_A_PROJECT = '{"name":"jiny-program","version":"1.0.0","scripts":{"build":"vite build"}}';

// ==================================================================== T1 / T2: B can't be parsed
for (const [label, contentB] of [
  ['T1 corrupt JSON', CORRUPT],
  ['T2 JSON that is not a project', NOT_A_PROJECT],
] as const) {
  // local file
  await openA();
  writeFile(pathOf('Beta'), contentB);
  const a = open;
  const err = await openFromPath(pathOf('Beta'));
  eq(`${label} (local): fails, A stays open and bound to its own file`, [err instanceof Error, open === a, where(), store.name], [true, true, 'Alfa.aidraft.json', 'Alfa']);
  eq(`${label} (local): a later edit is saved into A`, [await userEdits('Úprava A.'), files.get(pathOf('Alfa'))!.includes('Úprava A.')], [true, true]);
  eq(`${label} (local): B's file is byte-for-byte unchanged`, files.get(pathOf('Beta')), contentB);

  // Drive, with unsent local changes of B waiting in the outbox
  await openDriveA();
  await putDoc({ key: 'cache:drive:uT:dB', content: contentB });
  await syncQueue.enqueue('drive-save', 'dB', 'neodeslaná verze B', true);
  const before = store.snapshot();
  const errD = await openFromDrive('dB');
  eq(`${label} (Drive): fails, A stays bound to its Drive file`, [errD instanceof Error, where(), store.snapshot()], [true, 'drive:dA', before]);
  eq(`${label} (Drive): a later edit goes to A (local copy + outbox)`, [await userEdits('Úprava A na Disku.'), (await cached('dA'))!.includes('Úprava A na Disku.'), (await outbox('dA')).length], [true, true, 1]);
  eq(`${label} (Drive): B's copy unchanged, B's unsent outbox entry kept`, [await cached('dB'), await outbox('dB')], [contentB, ['neodeslaná verze B']]);
  await syncQueue.discard('drive-save', 'dA');
  await syncQueue.discard('drive-save', 'dB');
}

// ==================================================================== T3: B replaced A halfway
{
  await openA();
  const contentB = JSON.stringify(projectNamed('Beta', 'Projekt Beta.'));
  writeFile(pathOf('Beta'), contentB);
  const fileA = files.get(pathOf('Alfa'));
  const err = await openFromPath(pathOf('Beta'), { midway: true });
  eq('T3 (local): half-loaded – detached, nothing autosaves', [err instanceof Error, where(), store.autosaves], [true, 'memory', false]);
  eq('T3 (local): edits are saved nowhere', await userEdits('Smíšený stav.'), false);
  eq('T3 (local): A and B byte-for-byte unchanged', [files.get(pathOf('Alfa')) === fileA, files.get(pathOf('Beta')) === contentB], [true, true]);

  await openDriveA();
  const contentDB = JSON.stringify(projectNamed('Beta', 'Beta na Disku.'));
  await putDoc({ key: 'cache:drive:uT:dB', content: contentDB });
  const cacheA = await cached('dA');
  const errD = await openFromDrive('dB', { midway: true });
  eq('T3 (Drive): detached, edits saved nowhere', [errD instanceof Error, where(), await userEdits('Smíšený stav.')], [true, 'memory', false]);
  eq('T3 (Drive): both Drive copies unchanged, nothing queued', [(await cached('dA')) === cacheA, (await cached('dB')) === contentDB, await outbox('dA'), await outbox('dB')], [true, true, [], []]);
}

// ==================================================================== T4 / T5: a shared project
{
  await openA();
  const fileA = files.get(pathOf('Alfa'));
  const err = loadShared(projectNamed('Sdílený', 'Sdílený obsah.'), 'Sdílený', { midway: true });
  eq('T4: shared project fails halfway – detached (store had not switched)', [err instanceof Error, where()], [true, 'memory']);
  eq('T4: edits never reach A', [await userEdits('Sdílená úprava.'), files.get(pathOf('Alfa')) === fileA], [false, true]);

  await openA();
  const a = open;
  const err5 = loadShared({ format: 'aidraft', blocks: 'nic' }, 'Sdílený');
  eq('T5: shared project invalid – A untouched and still bound to its file', [err5 instanceof Error, open === a, where()], [true, true, 'Alfa.aidraft.json']);
  eq('T5: edits keep going into A', [await userEdits('Dál pracuji na A.'), files.get(pathOf('Alfa'))!.includes('Dál pracuji na A.')], [true, true]);
}

// ==================================================================== T6: A's last save had failed
{
  await openA();
  failWrites.add(pathOf('Alfa'));
  eq('T6: saving A fails (pending + error)', [await userEdits('Neuložená úprava.'), store.pending, store.error], [false, true, 'zápis selhal']);
  writeFile(pathOf('Beta'), CORRUPT);
  await openFromPath(pathOf('Beta'));
  eq('T6: after the failed open the failed save is still known', [where(), store.pending, store.error, store.statusText()], ['Alfa.aidraft.json', true, 'zápis selhal', '⚠ Neuloženo: zápis selhal']);
  await wait(1800); // the save is tried again (still failing)
  eq('T6: retried and still failing – nothing lost or hidden', [store.pending, store.error, files.get(pathOf('Alfa'))!.includes('Neuložená úprava.')], [true, 'zápis selhal', false]);
  failWrites.clear();
  store.changed();
  await wait(1800);
  eq("T6: once writing works, A's unsaved edit is saved into A", [store.pending, store.error, files.get(pathOf('Alfa'))!.includes('Neuložená úprava.'), files.get(pathOf('Beta'))], [false, null, true, CORRUPT]);
}

// ==================================================================== T7: restoreLast (startup)
for (const [label, backup, faults] of [
  ['T7a backup not a project', { format: 'aidraft' }, {}],
  ['T7b backup fails halfway', projectNamed('Záloha', 'Záloha.'), { midway: true }],
] as const) {
  // local
  const sample = projectNamed('Ukázkový scénář', 'Ukázka.');
  open = sample;
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  writeFile(pathOf('Gama'), CORRUPT);
  const r = await restoreLast({ kind: 'local', dir: `${ROOT}/Gama`, file: 'Gama.aidraft.json' }, backup, faults);
  eq(`${label} (local): the file had bound the store, both steps failed`, [r.bound, r.ok], ['Gama.aidraft.json', false]);
  eq(`${label} (local): not bound to the user's file any more`, [where(), store.name], ['memory', label.startsWith('T7a') ? 'Ukázkový scénář' : 'Gama']);
  eq(`${label} (local): editing the sample never writes into the file`, [await userEdits('Píšu do ukázky.'), files.get(pathOf('Gama'))], [false, CORRUPT]);

  // Drive
  open = sample;
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  await putDoc({ key: 'cache:drive:uT:dG', content: CORRUPT });
  const rd = await restoreLast({ kind: 'drive', fileId: 'dG', folderId: null }, backup, faults);
  eq(`${label} (Drive): bound to the Drive file, both steps failed`, [rd.bound, rd.ok], ['drive:dG', false]);
  eq(`${label} (Drive): detached, editing the sample writes nothing`, [where(), await userEdits('Píšu do ukázky.'), await cached('dG'), await outbox('dG')], ['memory', false, CORRUPT, []]);
}
{
  // control: a usable backup is restored and bound to its file; the damaged file is never overwritten
  // unasked (#27: the user replaces it – a copy kept – or saves elsewhere)
  open = projectNamed('Ukázkový scénář', 'Ukázka.');
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  writeFile(pathOf('Gama'), CORRUPT);
  const r = await restoreLast({ kind: 'local', dir: `${ROOT}/Gama`, file: 'Gama.aidraft.json' }, projectNamed('Gama', 'Obsah ze zálohy.'));
  const saved = await store.save();
  eq('T7 control: a valid backup is restored; the damaged file is reported, not overwritten unasked', [r.ok, where(), saved, /poškozený/.test(store.error ?? ''), files.get(pathOf('Gama'))], [true, 'Gama.aidraft.json', false, true, CORRUPT]);
}

{
  // #66: a local file's backup with changes that aren't in the file
  const fileText = JSON.stringify(projectNamed('Gama', 'Obsah souboru.'));
  const data = (o: object) => ({ project: projectNamed('Gama', 'Jen v záloze.'), loc: { kind: 'local', dir: `${ROOT}/Gama`, file: 'Gama.aidraft.json' }, name: 'Gama', dirty: false, guestPid: null, backupId: 'x66', at: 1, pending: true, ...o }) as never;
  open = projectNamed('Ukázkový scénář', 'Ukázka.');
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  writeFile(pathOf('Gama'), fileText);
  const r = await opener.openBackupData(data({}));
  eq('T7c (#66) startup: the file opened and bound, the backup kept; the file byte for byte', [r.r, r.kept, where(), files.get(pathOf('Gama')) === fileText], [true, true, 'Gama.aidraft.json', true]);
  open = projectNamed('Ukázkový scénář', 'Ukázka.');
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  const bound: string[] = [];
  const set = store.set.bind(store);
  store.set = (l, name) => {
    set(l, name);
    bound.push(where());
  };
  const r2 = await opener.openBackupData(data({}), { onDiffers: 'unsaved' }).finally(() => (store.set = set));
  eq('T7c (#66) Hub: the backup opened unsaved, never bound to the file', [r2.r, r2.detached, where(), bound.filter((b) => b !== 'memory')], [true, 'differs', 'memory', []]);
  eq('T7c (#66) editing it never writes into the file', [await userEdits('Píšu dál.'), files.get(pathOf('Gama')) === fileText], [false, true]);
  open = projectNamed('Ukázkový scénář', 'Ukázka.');
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  const r3 = await opener.openBackupData(data({ project: JSON.parse(fileText) }), { onDiffers: 'unsaved' });
  eq('T7c (#66) Hub: the same content as the file – the file opened and bound', [r3.r, r3.detached ?? null, r3.kept, where()], [true, null, false, 'Gama.aidraft.json']);
  open = projectNamed('Ukázkový scénář', 'Ukázka.');
  store.set({ kind: 'memory' }, 'Ukázkový scénář');
  const r4 = await opener.openBackupData(data({ pending: false }), { force: 'foreign' });
  eq('T7c (#66) the single key another window may write (Web Locks refused): a copy, never bound to the file', [r4.r, r4.detached, where(), await userEdits('Píšu do kopie.'), files.get(pathOf('Gama')) === fileText], [true, 'foreign', 'memory', false, true]);
}

// ==================================================================== T8: Fountain import
const FOUNTAIN = 'Title: Import\n\nINT. SKLEP - NOC\n\nNěkdo zhasne světlo.\n';
{
  await openA();
  const fileA = files.get(pathOf('Alfa'));
  writeFile('/Stažené/scena.fountain', FOUNTAIN);
  failMkdir = true; // the new project folder can't be created
  const err = await openFromPath('/Stažené/scena.fountain');
  failMkdir = false;
  eq('T8: import shown but not saved – detached, never bound to A', [err instanceof Error, open.meta.title, where()], [true, 'Import', 'memory']);
  eq("T8: edits of the import never reach A's file", [await userEdits('Úprava importu.'), files.get(pathOf('Alfa')) === fileA], [false, true]);

  await openA();
  const err2 = await openFromPath('/Stažené/scena.fountain', { midway: true });
  eq('T8: import fails halfway – detached, A unchanged', [err2 instanceof Error, where(), await userEdits('x'), files.get(pathOf('Alfa')) === fileA], [true, 'memory', false, true]);

  await openA();
  const ok = await openFromPath('/Stažené/scena.fountain');
  eq('T8 control: a working import gets its own project file (unchanged behaviour)', [ok, where(), files.get(pathOf('Import'))!.includes('Někdo zhasne světlo.')], [null, 'Import.aidraft.json', true]);
  eq("T8 control: A's file untouched by the import", files.get(pathOf('Alfa')) === fileA, true);
}

// ==================================================================== T9: the next open works
{
  await openA();
  writeFile(pathOf('Beta'), JSON.stringify(projectNamed('Beta', 'Projekt Beta.')));
  await openFromPath(pathOf('Beta'), { midway: true });
  const fileA = files.get(pathOf('Alfa'));
  const fileB = files.get(pathOf('Beta'));
  writeFile(pathOf('Delta'), JSON.stringify(projectNamed('Delta', 'Projekt Delta.')));
  eq('T9: after a failure the next project opens normally', [await openFromPath(pathOf('Delta')), where(), open.meta.title], [null, 'Delta.aidraft.json', 'Delta']);
  eq('T9: its edits go into its own file only', [await userEdits('Úprava Delta.'), files.get(pathOf('Delta'))!.includes('Úprava Delta.'), files.get(pathOf('Alfa')) === fileA, files.get(pathOf('Beta')) === fileB], [true, true, true, true]);
}

// ==================================================================== T10: an error AFTER a successful open
{
  await openA();
  writeFile(pathOf('Beta'), JSON.stringify(projectNamed('Beta', 'Projekt Beta.')));
  const err = await openFromPath(pathOf('Beta'), { afterOpen: true });
  eq('T10 (local): a UI error after opening does not detach the opened project', [err instanceof Error, where(), open.meta.title], [true, 'Beta.aidraft.json', 'Beta']);
  eq('T10 (local): its edits are saved into its file', [await userEdits('Úprava B.'), files.get(pathOf('Beta'))!.includes('Úprava B.')], [true, true]);

  await openDriveA();
  await putDoc({ key: 'cache:drive:uT:dB', content: JSON.stringify(projectNamed('Beta', 'Beta na Disku.')) });
  const errD = await openFromDrive('dB', { afterOpen: true });
  eq('T10 (Drive): stays bound after a UI error', [errD instanceof Error, where(), await userEdits('Úprava B na Disku.'), (await cached('dB'))!.includes('Úprava B na Disku.')], [true, 'drive:dB', true, true]);
  await syncQueue.discard('drive-save', 'dB');
}

// ==================================================================== D2: a project inside .txt / .fountain
{
  await openA();
  const fileA = files.get(pathOf('Alfa'));
  const inside = JSON.stringify(projectNamed('Ukrytý', 'Projekt v textovém souboru.'));
  for (const name of ['projekt.txt', 'projekt.fountain']) {
    await openA();
    writeFile(`/Stažené/${name}`, inside);
    const ok = await openFromPath(`/Stažené/${name}`);
    eq(`D2 ${name}: opened, but not bound to A (unsaved)`, [ok, open.meta.title, where()], [null, 'Ukrytý', 'memory']);
    eq(`D2 ${name}: edits never overwrite A or the text file`, [await userEdits('Úprava.'), files.get(pathOf('Alfa')) === fileA, files.get(`/Stažené/${name}`) === inside], [false, true, true]);
  }
  // The rule ProjectOpener.loadContent (src/opening.ts) is the same one openLocal binds by.
  const names = ['x.aidraft.json', 'X.JSON', 'x.json', 'x.txt', 'x.fountain'];
  const bindsTo: string[] = [];
  for (const n of names) {
    store.set({ kind: 'memory' }, 'Bez názvu');
    writeFile(`/Stažené/${n}`, inside);
    await store.openLocal(`/Stažené/${n}`);
    bindsTo.push(`${n}:${where() !== 'memory'}:${opensAsProjectFile(n)}`);
  }
  eq('D2: openLocal binds exactly the files opensAsProjectFile names', bindsTo, names.map((n) => `${n}:${/json$/i.test(n)}:${/json$/i.test(n)}`));
}

// ==================================================================== #219: a local file above 200 MB is opened only when confirmed
{
  const { LargeFileDeclined, LOCAL_OPEN_MAX } = await import('../src/fileio');
  const big = pathOf('Obri');
  writeFile(big, JSON.stringify(projectNamed('Obří', 'Velký text.')));
  const before = files.get(big);
  store.set({ kind: 'memory' }, 'Bez názvu');
  const where0 = where();
  // Exactly the cap: opened without asking
  statSize.set(big, LOCAL_OPEN_MAX);
  asked.length = 0;
  await store.openLocal(big);
  eq('#219 exactly 200 MB: opened without asking', [asked.length, where() !== 'memory'], [0, true]);
  store.set({ kind: 'memory' }, 'Bez názvu');
  // Above it, declined: nothing read, nothing bound, the file unchanged, the size and name in the question
  statSize.set(big, 250 * 1024 * 1024);
  askAnswer = false;
  textReads = 0;
  const no = await store.openLocal(big).then(() => null, (e) => e);
  eq('#219 above 200 MB, declined: LargeFileDeclined, nothing read or bound, file unchanged, asked once with its size', [
    no instanceof LargeFileDeclined, textReads, where(), files.get(big) === before, asked.length, /Obri\.aidraft\.json/.test(asked[0] ?? '') && /má 250 MB/.test(asked[0] ?? ''),
  ], [true, 0, where0, true, 1, true]);
  // The dialog failing = not confirmed
  askAnswer = null;
  eq('#219 the dialog failing: not opened', (await store.openLocal(big).then(() => null, (e) => e)) instanceof LargeFileDeclined, true);
  // Confirmed: opened as usual
  askAnswer = true;
  const c = await store.openLocal(big);
  eq('#219 above 200 MB, confirmed: opened and bound as usual', [c === before, where() !== 'memory'], [true, true]);
  store.set({ kind: 'memory' }, 'Bez názvu');
  // Not a project file (a screenplay to import): asked as well
  const txt = '/Stažené/obri.fountain';
  writeFile(txt, 'INT. DŮM - DEN');
  statSize.set(txt, LOCAL_OPEN_MAX + 5);
  askAnswer = false;
  textReads = 0;
  eq('#219 a large screenplay to import: asked, declined -> not read', [(await store.openLocal(txt).then(() => null, (e) => e)) instanceof LargeFileDeclined, textReads], [true, 0]);
  // Through the opener: declined quietly (no error dialog), the open project stays
  const d0 = dialogs.length;
  const r = await openFromPath(big);
  eq('#219 opener: declined -> nothing said, nothing opened', [dialogs.length - d0, where()], [0, 'memory']);
  void r;
  // Restoring the last backup of a project whose file is above 200 MB, declined: without unsaved work
  // nothing is opened (the backup stays in the Hub); with it, opened unsaved – never bound to the file
  askAnswer = false;
  const loc = { kind: 'local' as const, dir: `${ROOT}/Obri`, file: 'Obri.aidraft.json' };
  const rb = await restoreLast(loc, projectNamed('Obří', 'Ze zálohy.'));
  eq('#219 restore, declined, nothing unsaved: not opened, never bound, the file unchanged', [rb.ok, rb.bound, files.get(big) === before], [false, null, true]);
  const { detachedMessage } = await import('../src/opening');
  const ru = await opener.openBackupData({ project: projectNamed('Obří', 'Neuloženo.'), loc, name: 'Obří', dirty: true, guestPid: null, backupId: 'x', at: 1, pending: true } as never);
  eq('#219 restore, declined, unsaved work: edits never reach the large file', [await userEdits('Po obnově.').then(() => where()), files.get(big) === before], ['memory', true]);
  eq('#219 restore, declined, unsaved work: opened unsaved (memory), says why, the file unchanged', [ru.r, where(), ru.detached, detachedMessage('large', 'Obří').includes('200 MB'), files.get(big) === before], [true, 'memory', 'large', true, true]);
  // Hub „Obnovit“: asked before the open project is left – declined with unsaved work = opened unsaved
  // without reading the file; without = not opened; confirmed = read without asking again
  const op = opener as unknown as { backupSize(d: unknown): Promise<string>; h: { beforeSwitch: () => Promise<boolean> } };
  const data = (pending: boolean) => ({ project: projectNamed('Obří', 'Záloha.'), loc, name: 'Obří', dirty: false, guestPid: null, backupId: 'x', at: 1, pending });
  asked.length = 0;
  askAnswer = false;
  eq('#219 restore from the Hub: declined -> "declined" with unsaved work, "none" without', [await op.backupSize(data(true)), await op.backupSize(data(false)), asked.length], ['declined', 'none', 2]);
  askAnswer = true;
  eq('#219 restore from the Hub: confirmed -> ok; not a local backup -> ok without asking', [await op.backupSize(data(false)), await op.backupSize({ ...data(false), loc: { kind: 'memory' } }), asked.length], ['ok', 'ok', 3]);
  textReads = 0;
  const rf = await opener.openBackupData(data(true) as never, { force: 'large' });
  eq('#219 restore forced as large: the file not read, opened unsaved', [rf.r, rf.detached, textReads, where()], [true, 'large', 0, 'memory']);
  asked.length = 0;
  const rs = await opener.openBackupData(data(false) as never, { sized: true });
  eq('#219 restore with the size confirmed: not asked again, bound to the file', [rs.r, asked.length, where()], [true, 0, 'Obri.aidraft.json']);
  store.set({ kind: 'memory' }, 'Bez názvu');
  // Size unknown (stat fails): read as before, without asking
  statFails.add(big);
  asked.length = 0;
  await store.openLocal(big);
  eq('#219 size unknown: opened without asking', [asked.length, where()], [0, 'Obri.aidraft.json']);
  statFails.clear();
  store.set({ kind: 'memory' }, 'Bez názvu');
  // Hub „Obnovit“ as a whole (a backup store that hands this one out): declined without unsaved work –
  // nothing left or opened, the backup kept; with it – opened unsaved, the file not read; confirmed – asked once
  {
    const oh = op as unknown as { h: { backups: unknown; beforeSwitch: () => Promise<boolean> } };
    const b0 = oh.h.backups;
    const bs0 = oh.h.beforeSwitch;
    let abandoned = 0;
    let adopted = 0;
    let sw = 0;
    const serve = (pending: boolean) => {
      const d = data(pending);
      oh.h.backups = { ...noBackups, list: async () => [{ id: 'b219', at: 1 }], take: async () => ({ info: { at: 1 }, data: d, abandon: () => void abandoned++, adopt: () => void adopted++ }) };
    };
    oh.h.beforeSwitch = async () => (sw++, true);
    try {
      askAnswer = false;
      asked.length = 0;
      serve(false);
      const r1 = await opener.restoreBackup('b219');
      eq('#219 Hub restore, declined, nothing unsaved: no message, the open project not left, the backup kept', [r1.msg, r1.opened ?? null, sw, abandoned, adopted, asked.length], [null, null, 0, 1, 0, 1]);
      serve(true);
      textReads = 0;
      asked.length = 0;
      const r2 = await opener.restoreBackup('b219');
      eq('#219 Hub restore, declined, unsaved work: opened unsaved, the file not read, asked once', [r2.opened?.detached, where(), textReads, asked.length, sw], ['large', 'memory', 0, 1, 1]);
      askAnswer = true;
      serve(false);
      asked.length = 0;
      const r3 = await opener.restoreBackup('b219');
      eq('#219 Hub restore, confirmed: asked once (not again when read), bound to the file', [r3.opened?.r, asked.length, where()], [true, 1, 'Obri.aidraft.json']);
    } finally {
      oh.h.backups = b0;
      oh.h.beforeSwitch = bs0;
    }
    store.set({ kind: 'memory' }, 'Bez názvu');
    // Only pending, or only dirty, counts as unsaved work
    askAnswer = false;
    // Soubor → Otevřít, declined in the picker: nothing said, nothing thrown
    const n0 = opened.length;
    const oc = await opener.openChosen(async () => {
      throw new LargeFileDeclined('obri.json');
    }).then(() => 'ok', (e) => e);
    eq('#219 picker declined: quietly (no message, no error)', [oc, opened.length - n0], ['ok', 0]);
    eq('#219 unsaved work = pending or dirty', [await op.backupSize({ ...data(true), dirty: false }), await op.backupSize({ ...data(false), dirty: true })], ['declined', 'declined']);
  }
  // Declined while another project is open: asked before it is left – it stays open, bound, saved into its own file
  await openA();
  askAnswer = false;
  let switches = 0;
  const bs = op.h.beforeSwitch;
  op.h.beforeSwitch = async () => (switches++, true);
  const ra = await openFromPath(big);
  op.h.beforeSwitch = bs;
  eq('#219 declined while A is open: A never left (no switch), still bound to A', [ra, switches, where()], [null, 0, 'Alfa.aidraft.json']);
  await userEdits('Po zrušení.');
  eq('#219 … the next edit goes into A, the large file unchanged', [files.get(pathOf('Alfa'))!.includes('Po zrušení.'), files.get(big) === before], [true, true]);
  statSize.clear();
  askAnswer = null;
}

// ==================================================================== Beat Board canvas in project files
{
  failMkdir = false;
  failWrites.clear();
  const withCanvas = () => {
    const p = projectNamed('Plátno', 'Projekt s plátnem.');
    p.beatBoard.beats.push({ id: 'k1', title: 'K1', text: '', color: '', laneId: 'lane1', start: 1, length: 4, comments: [] });
    p.beatBoard.beats.push({ id: 'k2', title: 'K2', text: '', color: '', laneId: 'lane1', start: 2, length: 4, comments: [] });
    p.beatBoard.canvas = { pos: { k1: { x: 10, y: 20 } }, type: { k1: 'turn' } };
    return p;
  };
  // Opening a file (new or from an old version) writes nothing.
  const oldFile = JSON.parse(JSON.stringify(withCanvas())) as { beatBoard: Record<string, unknown> };
  delete oldFile.beatBoard.canvas;
  writeFile(pathOf('Stara'), JSON.stringify(oldFile));
  const oldBytes = files.get(pathOf('Stara'));
  const oldMtime = mtimes.get(pathOf('Stara'));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('canvas: a file of an old version opens; nothing written, canvas unknown', [await openFromPath(pathOf('Stara')), files.get(pathOf('Stara')) === oldBytes, mtimes.get(pathOf('Stara')) === oldMtime, open.beatBoard.canvas], [null, true, true, {}]);

  writeFile(pathOf('Platno'), JSON.stringify(withCanvas()));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Platno'));
  open.beatBoard.canvas.pos!.k2 = { x: 300, y: 40 };
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Platno'))!) as Project;
  eq('canvas: saving writes exact positions and types into the file', saved.beatBoard.canvas, { pos: { k1: { x: 10, y: 20 }, k2: { x: 300, y: 40 } }, type: { k1: 'turn' } });

  // Meanwhile an OLD version (other device) saved the same file: text changed, canvas gone. Merging must keep the positions.
  const other = JSON.parse(files.get(pathOf('Platno'))!) as { blocks: { text: string }[]; beatBoard: Record<string, unknown>};
  delete other.beatBoard.canvas;
  other.blocks[1].text = 'Úprava ze staré verze.';
  // (Saved from this file's version: it comes from that save – #554, a version that doesn't went its own way.)
  (other as unknown as Project).rev = nextRev(other as unknown as Project);
  writeFile(pathOf('Platno'), JSON.stringify(other));
  open.beatBoard.canvas.pos!.k1 = { x: 11, y: 21 };
  store.changed();
  await store.save();
  const merged = JSON.parse(files.get(pathOf('Platno'))!) as Project;
  eq('canvas: merge with a file saved by an old version keeps both the old text change and all positions / types', [merged.blocks[1].text, merged.beatBoard.canvas], [
    'Úprava ze staré verze.',
    { pos: { k1: { x: 11, y: 21 }, k2: { x: 300, y: 40 } }, type: { k1: 'turn' } },
  ]);
}

// ==================================================================== saveCurrent (D-060 (1))
// A save already running took older content; saveCurrent must not report "saved" until the CURRENT
// content is in the file (the cloud controller drops the "canvas unknown" marks only after that).
{
  failMkdir = false;
  failWrites.clear();
  writeFile(pathOf('Aktualni'), JSON.stringify(projectNamed('Aktualni', 'Stará verze.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Aktualni'));
  open.blocks = [...open.blocks, { id: 'x1', type: 'action', text: 'Obsah A.' }];
  store.changed();
  const running = store.save(); // takes content A
  open = { ...open, blocks: [...open.blocks, { id: 'x2', type: 'action', text: 'Obsah B po sladění.' }] }; // a new object, as applyRemote sets it
  const ok = await store.saveCurrent();
  const inFile = files.get(pathOf('Aktualni'))!;
  eq('saveCurrent during a running save: true only once the current content is in the file', [ok, inFile.includes('Obsah A.'), inFile.includes('Obsah B po sladění.')], [true, true, true]);
  await running;
  // The running save succeeds, saving the current content fails -> false (the marks must stay)
  open.blocks = [...open.blocks, { id: 'x3', type: 'action', text: 'Obsah C.' }];
  store.changed();
  const running2 = store.save(); // takes content C
  open = { ...open, blocks: [...open.blocks, { id: 'x4', type: 'action', text: 'Obsah D.' }] };
  failContent.add('Obsah D.'); // only the write of the current content (D) fails
  const ok2 = await store.saveCurrent();
  failContent.clear();
  eq('saveCurrent: the running save succeeded but the current content failed -> false', [await running2, ok2], [true, false]);
  // still() false right before saving (another project is being opened): nothing is written
  open = { ...open, blocks: [...open.blocks, { id: 'x5', type: 'action', text: 'Obsah E.' }] };
  store.changed();
  const before = files.get(pathOf('Aktualni'));
  let valid = true;
  const running3 = store.save();
  const cur = store.saveCurrent(() => valid);
  valid = false;
  const ok3 = await cur;
  await running3;
  eq('saveCurrent: still() false before saving -> false, only the running save wrote', [ok3, files.get(pathOf('Aktualni')) !== before], [false, true]);
  const afterRunning = files.get(pathOf('Aktualni'));
  open = { ...open, blocks: [...open.blocks, { id: 'x6', type: 'action', text: 'Obsah F.' }] };
  eq('saveCurrent: still() false and nothing running -> nothing written', [await store.saveCurrent(() => false), files.get(pathOf('Aktualni')) === afterRunning], [false, true]);
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('saveCurrent: nowhere to save (memory) -> false', await store.saveCurrent(), false);
}

// ==================================================================== F6a (D-034): saving after collaborators' changes
{
  failMkdir = false;
  failWrites.clear();
  writeFile(pathOf('Zpozdeni'), JSON.stringify(projectNamed('Zpozdeni', 'Výchozí.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Zpozdeni'));
  const writes = () => mtimes.get(pathOf('Zpozdeni'));
  const w0 = writes();
  // A local edit (1.5 s) followed by a collaborators' change with a longer delay: the earlier save is kept
  open.blocks = [...open.blocks, { id: 'z1', type: 'action', text: 'Lokální úprava.' }];
  store.changed();
  store.changed(5000);
  await wait(1700);
  eq('a collaborators\' change (5 s) never slows down a local edit (1.5 s)', [writes() !== w0, files.get(pathOf('Zpozdeni'))!.includes('Lokální úprava.')], [true, true]);
  // Saved once things are quiet: three edits 0.8 s apart -> not saved in between, saved 1.5 s after the last
  const wq = writes();
  for (let i = 0; i < 3; i++) {
    open.blocks = [...open.blocks, { id: `q${i}`, type: 'action', text: `Psaní ${i}.` }];
    store.changed();
    await wait(800);
  }
  const during = writes() !== wq;
  await wait(1000);
  eq('autosave after a quiet moment: not while edits keep coming, then once with all of them', [during, files.get(pathOf('Zpozdeni'))!.includes('Psaní 2.')], [false, true]);
  // Alone, the longer delay is used: not written after 1.7 s, written after 5 s
  const w1 = writes();
  open.blocks = [...open.blocks, { id: 'z2', type: 'action', text: 'Změna kolegy.' }];
  store.changed(5000);
  await wait(1700);
  const early = writes() !== w1;
  await wait(3600);
  eq('changed(5000) alone: saved after 5 s, not after 1.7 s', [early, files.get(pathOf('Zpozdeni'))!.includes('Změna kolegy.')], [false, true]);
  // Another window / program wrote the SAME content (new mtime): written without merge and without a warning
  const same = JSON.parse(files.get(pathOf('Zpozdeni'))!) as Project;
  same.rev = { updatedAt: 1, version: 999 }; // only local fields differ
  writeFile(pathOf('Zpozdeni'), JSON.stringify(same));
  const d0 = dialogs.length;
  open.rev = open.rev; // unchanged content
  store.changed();
  await store.save();
  eq('same shared content on disk (another window): no merge warning', dialogs.length - d0, 0);
  // A real difference is still merged and reported
  const other = JSON.parse(files.get(pathOf('Zpozdeni'))!) as Project;
  other.blocks.push({ id: 'z3', type: 'action', text: 'Z jiného zařízení.' });
  writeFile(pathOf('Zpozdeni'), JSON.stringify(other));
  const d1 = dialogs.length;
  store.changed();
  await store.save();
  eq('a real difference: merged (nothing lost) and reported', [dialogs.length - d1, files.get(pathOf('Zpozdeni'))!.includes('Z jiného zařízení.')], [1, true]);
}

// Switching the project while an autosave was pending: autosave keeps working for the next one
{
  writeFile(pathOf('Prvni'), JSON.stringify(projectNamed('Prvni', 'První.')));
  writeFile(pathOf('Druhy'), JSON.stringify(projectNamed('Druhy', 'Druhý.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Prvni'));
  open.blocks = [...open.blocks, { id: 'p1', type: 'action', text: 'Nedokončené.' }];
  store.changed(); // pending, not yet saved
  await openFromPath(pathOf('Druhy'));
  open.blocks = [...open.blocks, { id: 'd1', type: 'action', text: 'Úprava druhého.' }];
  store.changed();
  await wait(1700);
  eq('after switching with a pending autosave, the next project is autosaved', files.get(pathOf('Druhy'))!.includes('Úprava druhého.'), true);
}

// D-035: a file changed by another device with a similar edit – merged without duplicated text
{
  writeFile(pathOf('Slouceni'), JSON.stringify(projectNamed('Slouceni', 'Ahoj ')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Slouceni'));
  const disk = JSON.parse(files.get(pathOf('Slouceni'))!) as Project;
  disk.blocks[1].text = 'Ahoj XYZ';
  disk.blocks.push({ id: 'jine', type: 'action', text: 'Z druhého zařízení.' });
  writeFile(pathOf('Slouceni'), JSON.stringify(disk));
  open.blocks = open.blocks.map((b) => (b.id === 'b2' ? { ...b, text: 'Ahoj XYZW' } : b));
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Slouceni'))!) as Project;
  eq('merged save: the similar edit once (not duplicated), the other device\'s element kept, shown the same', [saved.blocks.find((b) => b.id === 'b2')?.text, saved.blocks.some((b) => b.id === 'jine'), open.blocks.find((b) => b.id === 'b2')?.text], ['Ahoj XYZW', true, 'Ahoj XYZW']);
}

// #507: a branch open in this window while the main version's merge moved its base in the file – the save
// keeps the moved base (never puts its own older link back); a link of a later merge here stays.
{
  const name = 'Vetev507';
  const own = projectNamed(name, 'Základ větve.');
  own.branch = { id: 'b507', name: 'Varianta', of: 'Film', at: 1, base: 'PUVODNI' };
  writeFile(pathOf(name), JSON.stringify(own));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf(name));
  const moved = JSON.parse(files.get(pathOf(name))!) as Project;
  moved.branch = { ...moved.branch!, base: 'POSUNUTA', mt: 7000, ob: 'PUVODNI' };
  writeFile(pathOf(name), JSON.stringify(moved));
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf(name))!) as Project;
  eq('#507 local: only the link moved in the file – the save keeps it, the window takes it', [saved.branch?.base, saved.branch?.mt, saved.branch?.ob, open.branch?.mt], ['POSUNUTA', 7000, 'PUVODNI', 7000]);
  const again = JSON.parse(files.get(pathOf(name))!) as Project;
  again.branch = { ...again.branch!, base: 'DALSI', mt: 9000 };
  writeFile(pathOf(name), JSON.stringify(again));
  await userEdits('Psaní ve větvi.');
  const saved2 = JSON.parse(files.get(pathOf(name))!) as Project;
  eq('#507 local: moved again while typing – both kept', [saved2.branch?.mt, saved2.branch?.base, saved2.blocks.some((b) => b.text === 'Psaní ve větvi.')], [9000, 'DALSI', true]);
  const older = JSON.parse(files.get(pathOf(name))!) as Project;
  older.branch = { ...older.branch!, base: 'STARSI', mt: 5000 };
  older.blocks.push({ id: 'o507', type: 'action', text: 'Odjinud.' });
  writeFile(pathOf(name), JSON.stringify(older));
  await userEdits('Ještě.');
  const saved3 = JSON.parse(files.get(pathOf(name))!) as Project;
  eq('#507 local: an earlier merge\'s link in the file – this window\'s later one stays', [saved3.branch?.mt, saved3.branch?.base, saved3.blocks.some((b) => b.id === 'o507')], [9000, 'DALSI', true]);
}

// K0 (D-037): a save after a merge failed – the retry writes the merged project, no second merge
{
  writeFile(pathOf('Kzero'), JSON.stringify(projectNamed('Kzero', 'Základ.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Kzero'));
  const disk = JSON.parse(files.get(pathOf('Kzero'))!) as Project;
  disk.blocks.push({ id: 'k0jine', type: 'action', text: 'Z druhého zařízení.' });
  const diskText = JSON.stringify(disk);
  writeFile(pathOf('Kzero'), diskText);
  failWrites.add(pathOf('Kzero'));
  const d0 = dialogs.length;
  eq('K0 local: merged, but writing fails', [await userEdits('Moje úprava.'), store.pending, dialogs.length - d0, open.blocks.some((b) => b.id === 'k0jine')], [false, true, 1, true]);
  eq('K0 local: the base is the file merged with (the failed write changed nothing)', [(await getDoc(`base:local:${pathOf('Kzero')}`))?.content === diskText, files.get(pathOf('Kzero')) === diskText], [true, true]);
  failWrites.clear();
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Kzero'))!) as Project;
  eq('K0 local: retry writes the merged project without merging again', [store.pending, dialogs.length - d0, saved.blocks.filter((b) => b.id === 'k0jine').length, saved.blocks.filter((b) => b.text === 'Moje úprava.').length], [false, 1, 1, 1]);
}

// K0 (D-037): a Drive upload after a merge failed – retried with the merged content, merged once
{
  const base = JSON.stringify(projectNamed('Disk', 'Základ.'));
  const remoteP = projectNamed('Disk', 'Základ.');
  remoteP.blocks.push({ id: 'k0r', type: 'action', text: 'Z druhého zařízení.' });
  const remote = JSON.stringify(remoteP);
  const mine = projectNamed('Disk', 'Základ.');
  mine.blocks.push({ id: 'k0m', type: 'action', text: 'Moje úprava.' });
  const snapshot = JSON.stringify(mine);
  const uploads: string[] = [];
  let failUpload = true;
  let version = '2';
  const io = {
    version: async () => version,
    read: async () => remote,
    upload: async (_id: string, content: string) => {
      if (failUpload) throw new Error('Disk nedostupný');
      uploads.push(content);
      version = String(Number(version) + 1);
      return { version };
    },
  };
  let merges = 0;
  await putDoc({ key: 'base:drive:uT:dK', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dK', snapshot, true);
  const err = await deliverDriveSnapshot('dK', snapshot, io, () => merges++).catch((e: unknown) => e);
  const pending = await outbox('dK');
  const merged = pending[pending.length - 1];
  const mp = JSON.parse(merged) as Project;
  eq('K0 Drive: merged, upload fails', [err instanceof Error, merges, uploads.length], [true, 1, 0]);
  eq('K0 Drive: base = the remote version merged with', [(await getDoc('base:drive:uT:dK'))?.content === remote, (await getDoc('base:drive:uT:dK'))?.version], [true, '2']);
  eq('K0 Drive: the newest queued snapshot and the device copy are the merged project', [pending.length, mp.blocks.some((b) => b.id === 'k0r'), mp.blocks.some((b) => b.id === 'k0m'), (await cached('dK')) === merged], [2, true, true, true]);
  failUpload = false;
  await deliverDriveSnapshot('dK', merged, io, () => merges++);
  eq('K0 Drive: the retry uploads the merged project without merging again', [merges, uploads, (await getDoc('base:drive:uT:dK'))?.content === merged, (await getDoc('base:drive:uT:dK'))?.version], [1, [merged], true, '3']);
  await syncQueue.discard('drive-save', 'dK');

  // Upload works at once: the merged snapshot queued for a retry is removed again
  const remote2P = JSON.parse(merged) as Project;
  remote2P.blocks.push({ id: 'k0r2', type: 'action', text: 'Další z druhého zařízení.' });
  const remote2 = JSON.stringify(remote2P);
  io.read = async () => remote2;
  version = '9';
  const mine2 = JSON.parse(merged) as Project;
  mine2.blocks.push({ id: 'k0m2', type: 'action', text: 'Další moje.' });
  await deliverDriveSnapshot('dK', JSON.stringify(mine2), io, () => merges++);
  const last = JSON.parse(uploads[uploads.length - 1]) as Project;
  eq('K0 Drive: upload works – merged once, both changes uploaded, nothing left queued', [merges, last.blocks.some((b) => b.id === 'k0r2'), last.blocks.some((b) => b.id === 'k0m2'), await outbox('dK')], [2, true, true, []]);
  eq('K0 Drive: after the upload the base is what was uploaded', (await getDoc('base:drive:uT:dK'))?.content === uploads[uploads.length - 1], true);
}

// #507: a branch on Drive whose base the main version's merge moved (another device): this device's save of the
// same content with its older link merges the moved base in – never uploaded over it.
{
  const own = projectNamed('Vetev', 'Základ.');
  own.branch = { id: 'b507', name: 'Varianta', of: 'Film', at: 1, base: 'PUVODNI' };
  const base = JSON.stringify(own);
  const remoteP = JSON.parse(base) as Project;
  remoteP.branch = { ...remoteP.branch!, base: 'POSUNUTA', mt: 7000, ob: 'PUVODNI' };
  const remote = JSON.stringify(remoteP);
  const uploads: string[] = [];
  let version = '2';
  const io = {
    version: async () => version,
    read: async () => (version === '2' ? remote : uploads[uploads.length - 1]),
    upload: async (_id: string, content: string) => {
      uploads.push(content);
      version = String(Number(version) + 1);
      return { version };
    },
  };
  const shown: Project[] = [];
  await putDoc({ key: 'base:drive:uT:d507', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'd507', base, true);
  await deliverDriveSnapshot('d507', base, io, (_s, m) => void shown.push(m));
  const up = JSON.parse(uploads[uploads.length - 1] ?? '{}') as Project;
  eq('#507 Drive: only the link moved there – merged (shown), the moved base uploaded', [shown.length, shown[0]?.branch?.mt, up.branch?.base, up.branch?.mt, up.branch?.ob], [1, 7000, 'POSUNUTA', 7000, 'PUVODNI']);
  // The window's next save (it took the link): nothing merged or uploaded again – no loop.
  await deliverDriveSnapshot('d507', uploads[uploads.length - 1], io, (_s, m) => void shown.push(m));
  eq('#507 Drive: the next round – no second merge, no second upload', [shown.length, uploads.length], [1, 1]);
  await syncQueue.discard('drive-save', 'd507');
}

// D-082 (#28, #54): Drive has no conditional update – the version is read again right before uploading
// (another device's write between the merge and the upload is merged, never overwritten); an upload
// that timed out but Drive carried out is recognised (no false conflict, no duplicated text).
{
  const B = projectNamed('Souběh', 'Základ.');
  const withBlock = (p: Project, id: string, text: string) => {
    const c = JSON.parse(JSON.stringify(p)) as Project;
    c.blocks.push({ id, type: 'action', text });
    return c;
  };
  /** A file on a fake Drive; `after` hooks let "another device" write at a chosen moment. */
  const fake = (content: string, version: number) => {
    const d = { content, version, uploads: [] as string[], versionCalls: 0, onVersion: null as null | ((n: number) => void), onRead: null as null | (() => void), uploadFails: null as null | 'before' | 'after' };
    const io = {
      version: async () => {
        d.versionCalls++;
        d.onVersion?.(d.versionCalls);
        return String(d.version);
      },
      read: async () => {
        const c = d.content;
        const f = d.onRead;
        d.onRead = null;
        f?.();
        return c;
      },
      upload: async (_id: string, c: string) => {
        if (d.uploadFails === 'before') throw new Error('Google Disk neodpověděl do 60 s – zkusí se to znovu.');
        d.content = c;
        d.version++;
        d.uploads.push(c);
        if (d.uploadFails === 'after') throw new Error('Google Disk neodpověděl do 60 s – zkusí se to znovu.');
        return { version: String(d.version) };
      },
      copies: 0,
      copy: async () => {
        io.copies++;
      },
    };
    return { d, io };
  };
  const count = (c: string, id: string) => (JSON.parse(c) as Project).blocks.filter((b) => b.id === id).length;

  // T28-1: no merge needed when read; another device writes right after – merged in the same run, not overwritten
  {
    const { d, io } = fake(JSON.stringify(B), 1);
    await putDoc({ key: 'base:drive:uT:d82v1', content: JSON.stringify(B), version: '1' });
    const S = JSON.stringify(withBlock(B, 'c1m', 'Moje.'));
    d.onVersion = (n) => {
      if (n === 2) {
        d.content = JSON.stringify(withBlock(B, 'c1r', 'Z druhého zařízení.'));
        d.version = 2;
      }
    };
    let merges = 0;
    await deliverDriveSnapshot('d82v1', S, io, () => merges++);
    eq('T28-1: written meanwhile – one upload with both changes once each (nothing overwritten)', [d.uploads.length, count(d.content, 'c1r'), count(d.content, 'c1m'), merges, d.versionCalls], [1, 1, 1, 1, 4]);
    eq('T28-1: base = what was uploaded, with its version', [(await getDoc('base:drive:uT:d82v1'))?.content === d.content, (await getDoc('base:drive:uT:d82v1'))?.version], [true, '3']);
  }

  // T28-2: written again while merging – merged a second time against the newer version, every change once
  {
    const R = withBlock(B, 'c2r', 'První z druhého zařízení.');
    const { d, io } = fake(JSON.stringify(R), 2);
    await putDoc({ key: 'base:drive:uT:d82v2', content: JSON.stringify(B), version: '1' });
    const S = JSON.stringify(withBlock(B, 'c2m', 'Moje.'));
    await syncQueue.enqueue('drive-save', 'd82v2', S, true);
    d.onRead = () => {
      d.content = JSON.stringify(withBlock(R, 'c2r2', 'Druhá z druhého zařízení.'));
      d.version = 3;
    };
    let merges = 0;
    await deliverDriveSnapshot('d82v2', S, io, () => merges++);
    eq('T28-2: changed while merging – merged again, one upload, every change exactly once', [d.uploads.length, count(d.content, 'c2r'), count(d.content, 'c2r2'), count(d.content, 'c2m'), merges], [1, 1, 1, 1, 2]);
    eq('T28-2: the merged snapshots queued meanwhile are removed, the delivered item they contain with them (#683)', await outbox('d82v2'), []);
    await syncQueue.discard('drive-save', 'd82v2');
  }

  // Z1 (G4): a recorded merge is shown before anything waits on the network – a save of the open project
  // (or the window closed) during the check before uploading never queues a snapshot without the merge
  {
    const R = withBlock(B, 'z1r', 'Z druhého zařízení.');
    const { d, io } = fake(JSON.stringify(R), 2);
    await putDoc({ key: 'base:drive:uT:d82z1', content: JSON.stringify(B), version: '1' });
    let merges = 0;
    let shownAtCheck = -1;
    d.onVersion = (n) => {
      if (n === 2) shownAtCheck = merges;
    };
    await deliverDriveSnapshot('d82z1', JSON.stringify(withBlock(B, 'z1m', 'Moje.')), io, () => merges++);
    eq('Z1: the merge is shown before the version is checked again (no network wait in between)', [shownAtCheck, d.uploads.length], [1, 1]);
  }

  // Z9/Z4 (G4): a conflict copy is created with the tag <fileId>@<version> (a retry finds it), and the
  // record names the copy as it is on Drive (a retry's copy keeps the first attempt's name)
  {
    const { d, io } = fake(JSON.stringify(withBlock(B, 'tgr', 'Jen na Disku.')), 3);
    const tags: (string | undefined)[] = [];
    (io as unknown as { copy: (n: string, c: string, tag?: string) => Promise<unknown> }).copy = async (_n, _c, tag) => {
      tags.push(tag);
      return { name: 'Souběh (konflikt z prvního pokusu)' };
    };
    await deliverDriveSnapshot('d82tag', JSON.stringify(withBlock(B, 'tgm', 'Moje.')), io);
    const up = JSON.parse(d.content) as Project;
    eq('Z9: the copy is tagged <fileId>@<version>; the record has the name on Drive', [tags, (up.mergeConflicts ?? []).filter((c) => c.kind === 'copy').map((c) => c.copy?.file)], [['d82tag@3'], ['Souběh (konflikt z prvního pokusu)']]);
  }

  // T28-3: Drive keeps changing – no upload after DRIVE_ROUNDS; a plain error (retried with backoff), not NotReady
  {
    const { d, io } = fake(JSON.stringify(B), 1);
    await putDoc({ key: 'base:drive:uT:d82v3', content: JSON.stringify(B), version: '1' });
    let k = 0;
    d.onVersion = () => {
      d.content = JSON.stringify(withBlock(JSON.parse(d.content) as Project, `c3r${++k}`, `Změna ${k}.`));
      d.version++;
    };
    const S = JSON.stringify(withBlock(B, 'c3m', 'Moje.'));
    await syncQueue.enqueue('drive-save', 'd82v3', S, true);
    const err = await deliverDriveSnapshot('d82v3', S, io).catch((e: unknown) => e);
    eq('T28-3: still changing – nothing uploaded, a plain error (not NotReady)', [d.uploads.length, err instanceof Error, err instanceof NotReady], [0, true, false]);
    d.onVersion = null;
    const queued = await outbox('d82v3');
    await deliverDriveSnapshot('d82v3', queued[queued.length - 1], io);
    const ids = (JSON.parse(d.content) as Project).blocks.map((b) => b.id).filter((id) => id.startsWith('c3'));
    eq('T28-3: the next run uploads everything, each change once', [d.uploads.length, ids.length === new Set(ids).size, count(d.content, 'c3m'), ids.length >= 3], [1, true, 1, true]);
    await syncQueue.discard('drive-save', 'd82v3');
  }

  // T28-4: nothing changes – one upload, the version read twice (before and right before uploading)
  {
    const { d, io } = fake(JSON.stringify(B), 5);
    await putDoc({ key: 'base:drive:uT:d82v4', content: JSON.stringify(B), version: '5' });
    await deliverDriveSnapshot('d82v4', JSON.stringify(withBlock(B, 'c4m', 'Moje.')), io);
    eq('T28-4: no concurrent write – one upload, two version reads', [d.uploads.length, d.versionCalls], [1, 2]);
  }

  // T28-5: Drive gives no version – uploaded (no endless rounds)
  {
    const { d, io } = fake(JSON.stringify(B), 1);
    io.version = async () => '';
    await putDoc({ key: 'base:drive:uT:d82v5', content: JSON.stringify(B), version: '1' });
    await deliverDriveSnapshot('d82v5', JSON.stringify(withBlock(B, 'c5m', 'Moje.')), io);
    eq('T28-5: no version from Drive – uploaded once', d.uploads.length, 1);
  }

  // Z4: the upload timed out but Drive carried it out; the same sentence edited again before the retry
  // – no false conflict (no "second version" mark, no conflict record), the sentence once
  {
    const { d, io } = fake(JSON.stringify(B), 1);
    await putDoc({ key: 'base:drive:uT:d82z', content: JSON.stringify(B), version: '1' });
    const S1p = withBlock(B, 'z4m', 'Ahoj světe.');
    d.uploadFails = 'after';
    const err = await deliverDriveSnapshot('d82z', JSON.stringify(S1p), io).catch((e: unknown) => e);
    d.uploadFails = null;
    const S2p = JSON.parse(JSON.stringify(S1p)) as Project;
    S2p.blocks.find((b) => b.id === 'z4m')!.text = 'Ahoj krásný světe.';
    let merges = 0;
    await deliverDriveSnapshot('d82z', JSON.stringify(S2p), io, () => merges++);
    const fin = JSON.parse(d.content) as Project;
    eq('Z4: timed out but carried out – the retry uploads the edit as it is (no merge, no conflict mark)', [
      err instanceof Error,
      merges,
      fin.blocks.find((b) => b.id === 'z4m')?.text,
      d.content.includes('druhá verze'),
      (fin.mergeConflicts ?? []).length,
    ], [true, 0, 'Ahoj krásný světe.', false, 0]);
    eq('Z4: after the upload the note of what was sent is gone; base = upload', [await getDoc('sent:drive:uT:d82z'), (await getDoc('base:drive:uT:d82z'))?.content === d.content], [undefined, true]);
  }

  // Z4b: the same with no base on the device (first upload timed out) – no conflict copy of its own content
  {
    const { d, io } = fake(JSON.stringify(withBlock(B, 'z4x', 'Na Disku.')), 1);
    const S1 = JSON.stringify(withBlock(B, 'z4bm', 'Moje.'));
    await putDoc({ key: 'sent:drive:uT:d82zb', content: S1 });
    d.content = S1;
    d.version = 2;
    const S2p = JSON.parse(S1) as Project;
    S2p.blocks.find((b) => b.id === 'z4bm')!.text = 'Moje, upravené.';
    await deliverDriveSnapshot('d82zb', JSON.stringify(S2p), io);
    eq('Z4b: no base, Drive has what was sent – no conflict copy, uploaded as it is', [io.copies, d.uploads.length, (JSON.parse(d.content) as Project).blocks.find((b) => b.id === 'z4bm')?.text], [0, 1, 'Moje, upravené.']);
  }

  // A recorded merge is shown even when the check right before uploading fails (the open project's
  // next save contains the merge – it never overwrites the other device's change)
  {
    const R = withBlock(B, 'c6r', 'Z druhého zařízení.');
    const { d, io } = fake(JSON.stringify(R), 2);
    await putDoc({ key: 'base:drive:uT:d82v6', content: JSON.stringify(B), version: '1' });
    const v0 = io.version;
    io.version = async () => {
      if (d.versionCalls >= 1) {
        d.versionCalls++;
        throw new Error('Google Disk neodpověděl do 30 s – zkusí se to znovu.');
      }
      return v0();
    };
    let shown: Project | null = null;
    const err = await deliverDriveSnapshot('d82v6', JSON.stringify(withBlock(B, 'c6m', 'Moje.')), io, (_s, m) => (shown = m)).catch((e: unknown) => e);
    eq('C6: the check before uploading times out – the merge is still shown, nothing uploaded', [err instanceof Error, !!shown && count(JSON.stringify(shown), 'c6r'), d.uploads.length], [true, 1, 0]);
    await syncQueue.discard('drive-save', 'd82v6');
  }

  // #683: a merge delivered – the snapshot it was made from never stays the newest one alone, not even for a moment
  {
    const { d, io } = fake(JSON.stringify(withBlock(B, 'q1r', 'Z druhého zařízení.')), 2);
    await putDoc({ key: 'base:drive:uT:d683q', content: JSON.stringify(B), version: '1' });
    const S = JSON.stringify(withBlock(B, 'q1m', 'Moje.'));
    await syncQueue.enqueue('drive-save', 'd683q', S, true);
    const gone: { tx: unknown; payload: unknown }[] = [];
    const deleting = (_k: unknown, row: { key: string; payload: unknown }, tx: unknown) => void (row.key === 'd683q' && gone.push({ tx, payload: row.payload }));
    db.sync_queue.hook('deleting', deleting as never);
    await deliverDriveSnapshot('d683q', S, io);
    db.sync_queue.hook('deleting').unsubscribe(deleting as never);
    eq('#683 delivered merge: it and the snapshot from before it leave the outbox in one step', [d.uploads.length, count(d.content, 'q1r'), gone.length, new Set(gone.map((x) => x.tx)).size, gone.some((x) => x.payload === S), await outbox('d683q')], [1, 1, 2, 1, true, []]);
    // A save made during the upload is newer than the merge: it stays
    const S2 = JSON.stringify(withBlock(JSON.parse(d.content) as Project, 'q1n', 'Novější.'));
    d.content = JSON.stringify(withBlock(JSON.parse(d.content) as Project, 'q1o', 'Další z druhého.'));
    d.version++;
    const up = io.upload;
    let later = '';
    await syncQueue.enqueue('drive-save', 'd683q', S2, true);
    io.upload = async (id, c) => {
      later = JSON.stringify(withBlock(JSON.parse(c) as Project, 'q1p', 'Během odesílání.'));
      const { seq: _seq, ...row } = (await db.sync_queue.where('key').equals('d683q').first())!;
      await db.sync_queue.add({ ...row, payload: later });
      return up(id, c);
    };
    await deliverDriveSnapshot('d683q', S2, io);
    eq('#683 … a save made during the upload stays in the outbox', [await outbox('d683q'), !!later], [[later], true]);
    await syncQueue.discard('drive-save', 'd683q');
  }

  // #693 (D-244): whatever is sent is in the outbox first; what the storage refuses isn't sent
  for (const what of ['copy', 'merge', 'full', 'full copy'] as const) {
    const id = `d693${what.replace(' ', '')}`;
    const { d, io } = fake(JSON.stringify(withBlock(B, 'w1r', 'Z druhého zařízení.')), 2);
    const copy = what.includes('copy');
    // No base: Drive's version kept as a conflict copy, its record joins the upload
    if (!copy) await putDoc({ key: `base:drive:uT:${id}`, content: JSON.stringify(B), version: '1' });
    const S = JSON.stringify(withBlock(B, 'w1m', 'Moje.'));
    await syncQueue.enqueue('drive-save', id, S, true);
    const full = (_k: unknown, row: { key: string }) => {
      if (row.key === id) throw new Error('úložiště je plné');
    };
    const up = io.upload;
    let had: boolean | null = null;
    io.upload = async (x, c) => {
      had = (await outbox(id)).pop() === c && (await cached(id)) === c;
      return up(x, c);
    };
    const merged: boolean[] = [];
    let first: unknown = null;
    if (what.startsWith('full')) {
      db.sync_queue.hook('creating', full as never);
      const err = await deliverDriveSnapshot(id, S, io, () => void merged.push(true)).catch((e: unknown) => e);
      db.sync_queue.hook('creating').unsubscribe(full as never);
      first = [err instanceof DeviceFull, d.uploads.length, merged.length, (await outbox(id)).join() === S];
    }
    await deliverDriveSnapshot(id, (await outbox(id)).pop()!, io);
    eq(`#693 (${what}) sent only what the outbox has`, [first, had, d.uploads.length, count(d.content, 'w1m'), copy ? (JSON.parse(d.content) as Project).mergeConflicts?.length : count(d.content, 'w1r'), io.copies, await outbox(id)], [what.startsWith('full') ? [true, 0, 0, true] : null, true, 1, 1, 1, copy ? 1 : 0, []]);
  }
}

// K0 local: the file changes again between the failed write and the retry – merged against the new base
{
  writeFile(pathOf('Kdva'), JSON.stringify(projectNamed('Kdva', 'Základ.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Kdva'));
  const disk1 = JSON.parse(files.get(pathOf('Kdva'))!) as Project;
  disk1.blocks.push({ id: 'kd1', type: 'action', text: 'První z druhého zařízení.' });
  writeFile(pathOf('Kdva'), JSON.stringify(disk1));
  failWrites.add(pathOf('Kdva'));
  const d0 = dialogs.length;
  await userEdits('Moje úprava.');
  failWrites.clear();
  const disk2 = JSON.parse(JSON.stringify(disk1)) as Project;
  disk2.blocks.push({ id: 'kd2', type: 'action', text: 'Druhá z druhého zařízení.' });
  writeFile(pathOf('Kdva'), JSON.stringify(disk2));
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Kdva'))!) as Project;
  const count = (id: string) => saved.blocks.filter((b) => b.id === id).length;
  eq('K0 local: changed again after the failed write – merged again, everything exactly once', [store.pending, dialogs.length - d0, count('kd1'), count('kd2'), saved.blocks.filter((b) => b.text === 'Moje úprava.').length], [false, 2, 1, 1, 1]);
}

// K0 with the real outbox: a ProjectStore delivering through injected Drive calls (no network)
{
  const base = JSON.stringify(projectNamed('Fronta', 'Základ.'));
  const remoteP = projectNamed('Fronta', 'Základ.');
  remoteP.blocks.push({ id: 'q0r', type: 'action', text: 'Z druhého zařízení.' });
  const remote = JSON.stringify(remoteP);
  const mineP = projectNamed('Fronta', 'Základ.');
  mineP.blocks.push({ id: 'q0m', type: 'action', text: 'Moje úprava.' });
  const mine = JSON.stringify(mineP);
  let version = '2';
  let failUpload = true;
  let duringRead: (() => Promise<void>) | null = null;
  const uploads: string[] = [];
  const io = {
    version: async () => version,
    read: async () => {
      const f = duringRead;
      duringRead = null;
      if (f) await f();
      return remote;
    },
    upload: async (_id: string, c: string) => {
      if (failUpload) throw new Error('Disk nedostupný');
      uploads.push(c);
      version = String(Number(version) + 1);
      return { version };
    },
  };
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged() {} }, io);
  connectivity.report(true);
  const has = (c: string, id: string) => (JSON.parse(c) as Project).blocks.some((b) => b.id === id);

  await putDoc({ key: 'base:drive:uT:dQ', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dQ', mine, true);
  await flushUntil(async () => (await outbox('dQ')).length > 1);
  const q = await outbox('dQ');
  const q1 = q[1] ?? '{"blocks":[]}'; // (missing: told as a failure, the suite goes on)
  eq('K0 queue: failed upload – the original kept, the merged snapshot newest', [q.length, q[0] === mine, has(q1, 'q0r'), has(q1, 'q0m'), (await getDoc('base:drive:uT:dQ'))?.version], [2, true, true, true, '2']);
  failUpload = false;
  for (let i = 0; i < 5 && (await outbox('dQ')).length; i++) await syncQueue.flush(); // a timer's run may be in progress
  eq('K0 queue: the retry uploads the merged snapshot once, outbox empty, base = upload', [uploads.length, uploads[0] === q[1], await outbox('dQ'), (await getDoc('base:drive:uT:dQ'))?.content === uploads[0]], [1, true, [], true]);

  // #63: a snapshot queued under another account waits for it; one of an earlier version (no account)
  // is delivered under the signed-in account (Drive decides who may write, as before).
  {
    const { setCurrentAccount, db: qdb } = await import('../src/local/db');
    uploads.length = 0;
    await putDoc({ key: 'base:drive:uA:dA63u', content: remote, version });
    setCurrentAccount('uB');
    await syncQueue.enqueue('drive-save', 'dA63u', mine, true, 'uA');
    for (let i = 0; i < 3; i++) await syncQueue.flush();
    let st = { pending: -1 };
    const off = syncQueue.subscribe((x) => (st = x));
    off();
    eq("#63 Drive: another account's snapshot not uploaded, kept, not counted", [uploads.length, (await outbox('dA63u')).length, st.pending], [0, 1, 0]);
    setCurrentAccount('uA');
    syncQueue.accountChanged();
    for (let i = 0; i < 5 && (await outbox('dA63u')).length; i++) await syncQueue.flush();
    eq('#63 Drive: uploaded once its account is signed in', [uploads.length, await outbox('dA63u')], [1, []]);
    uploads.length = 0;
    await putDoc({ key: 'base:drive:uB:dA63v', content: remote, version });
    setCurrentAccount('uB');
    await qdb.sync_queue.add({ kind: 'drive-save', key: 'dA63v', payload: mine, timestamp: Date.now(), attempts: 0 });
    for (let i = 0; i < 5 && (await outbox('dA63v')).length; i++) await syncQueue.flush();
    eq('#63 Drive: an earlier version\'s snapshot (no account) is uploaded under the signed-in account', [uploads.length, await outbox('dA63v')], [1, []]);
    // G4 C1: one line of saves per file – an older snapshot without an account never goes after a newer one.
    uploads.length = 0;
    const older = JSON.stringify({ ...JSON.parse(mine), meta: { ...JSON.parse(mine).meta, title: 'Starší verze' } });
    await putDoc({ key: 'base:drive:uB:dA63w', content: remote, version });
    await qdb.sync_queue.add({ kind: 'drive-save', key: 'dA63w', payload: older, timestamp: Date.now(), attempts: 0 });
    await syncQueue.enqueue('drive-save', 'dA63w', mine, true, 'uB');
    // The older one without an account stays queued until the account that takes it over delivers –
    // then only the newest is uploaded and the older one goes with it (D-080).
    eq('C1 Drive: a new save keeps the earlier version\'s item (taken over on delivery)', (await outbox('dA63w')).length, 2);
    await putDoc({ key: 'base:drive:uB:dA63x', content: remote, version });
    await qdb.sync_queue.add({ kind: 'drive-save', key: 'dA63x', payload: older, timestamp: Date.now(), attempts: 0 });
    await qdb.sync_queue.add({ kind: 'drive-save', key: 'dA63x', payload: mine, timestamp: Date.now(), attempts: 0, uid: 'uB' });
    for (let i = 0; i < 6 && ((await outbox('dA63x')).length || (await outbox('dA63w')).length); i++) await syncQueue.flush();
    eq('C1 Drive: only the newest snapshot uploaded (each file once), the older one never after it', [uploads.filter((u) => u === older).length, uploads.filter((u) => u === mine).length, await outbox('dA63x'), await outbox('dA63w')], [0, 2, [], []]);
    setCurrentAccount('uT');
  }

  // An autosave lands while merging, then the upload fails: the autosave is not lost
  uploads.length = 0;
  failUpload = true;
  version = '2';
  await putDoc({ key: 'base:drive:uT:dR', content: base, version: '1' });
  const editedP = JSON.parse(mine) as Project;
  editedP.blocks.push({ id: 'q0e', type: 'action', text: 'Napsáno během slučování.' });
  await syncQueue.enqueue('drive-save', 'dR', mine, true);
  duringRead = async () => void (await syncQueue.enqueue('drive-save', 'dR', JSON.stringify(editedP), true));
  await flushUntil(async () => (await outbox('dR')).length > 1);
  await syncQueue.flush();
  failUpload = false;
  await flushUntil(async () => !(await outbox('dR')).length);
  const up = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('K0 queue: autosave during the merge kept – uploaded with the remote and my changes, outbox empty', [has(up, 'q0e'), has(up, 'q0r'), has(up, 'q0m'), await outbox('dR')], [true, true, true, []]);

  // An autosave from before the merge is queued right after it (D-082: while the version is checked
  // again before uploading – the first moment that waits on the network after the merge is shown): the
  // open project is saved again right after the merge, so the remote changes are not overwritten
  uploads.length = 0;
  failUpload = false;
  version = '2';
  let shown = JSON.parse(mine) as Project;
  const qs = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = m; } }, io);
  qs.set({ kind: 'drive', fileId: 'dS', folderId: null }, 'Fronta');
  await putDoc({ key: 'base:drive:uT:dS', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dS', mine, true);
  const version0 = io.version;
  let vcalls = 0;
  io.version = async () => {
    // The second read of this delivery is the check before uploading (after the merge was recorded and shown).
    if (++vcalls === 2) {
      io.version = version0;
      await syncQueue.enqueue('drive-save', 'dS', mine, true); // stale: from before the merge
    }
    return version0();
  };
  for (let i = 0; i < 5 && (await outbox('dS')).length; i++) await syncQueue.flush();
  const fin = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('K0 queue: a snapshot from before the merge never ends up on Drive – remote and my changes kept', [has(fin, 'q0r'), has(fin, 'q0m'), has(shown && JSON.stringify(shown), 'q0r'), await outbox('dS')], [true, true, true, []]);

  // A save while uploading: afterwards the device copy is the newer save, not the uploaded content
  uploads.length = 0;
  version = '2';
  let shownU = JSON.parse(mine) as Project;
  const qu = new ProjectStore({ project: () => shownU, changed() {}, setRev(rev) { shownU.rev = rev; }, applyMerged(_s, m) { shownU = m; } }, io);
  qu.set({ kind: 'drive', fileId: 'dU', folderId: null }, 'Fronta');
  await putDoc({ key: 'base:drive:uT:dU', content: base, version: '2' });
  await syncQueue.enqueue('drive-save', 'dU', mine, true);
  const upload1 = io.upload;
  io.upload = async (id: string, c: string) => {
    io.upload = upload1;
    shownU = JSON.parse(mine) as Project;
    shownU.blocks.push({ id: 'q0u', type: 'action', text: 'Uloženo během nahrávání.' });
    await qu.save();
    return upload1(id, c);
  };
  await flushUntil(async () => has((await cached('dU')) ?? '{"blocks":[]}', 'q0u'));
  eq('K0: a save while uploading – the device copy stays the newer save', has((await cached('dU')) ?? '{"blocks":[]}', 'q0u'), true);
  for (let i = 0; i < 5 && (await outbox('dU')).length; i++) await syncQueue.flush();
  eq('K0: … and it is uploaded afterwards', [has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'q0u'), await outbox('dU')], [true, []]);

  // The device copy could not be written (storage error, swallowed) but the snapshot was queued:
  // after the upload the copy is repaired to the uploaded content
  version = '5';
  await putDoc({ key: 'base:drive:uT:dW', content: base, version: '5' });
  await putDoc({ key: 'cache:drive:uT:dW', content: base, updatedAt: Date.now() - 60_000 }); // an older save
  await syncQueue.enqueue('drive-save', 'dW', mine, true);
  for (let i = 0; i < 5 && (await outbox('dW')).length; i++) await syncQueue.flush();
  eq('K0: copy not written at save – repaired after the upload', (await cached('dW')) === mine, true);

  // A save writes the device copy while an upload runs (not yet queued): the copy is not repaired
  // back to the older uploaded content
  version = '5';
  uploads.length = 0;
  await putDoc({ key: 'base:drive:uT:dX', content: base, version: '5' });
  await syncQueue.enqueue('drive-save', 'dX', mine, true);
  const sX = JSON.parse(mine) as Project;
  sX.blocks.push({ id: 'q0x', type: 'action', text: 'Kopie zapsaná při nahrávání.' });
  const upload2 = io.upload;
  io.upload = async (id: string, c: string) => {
    io.upload = upload2;
    await putDoc({ key: 'cache:drive:uT:dX', content: JSON.stringify(sX) });
    return upload2(id, c);
  };
  await flushUntil(async () => has((await cached('dX')) ?? '{"blocks":[]}', 'q0x'));
  eq('K0: a copy written during the upload is not repaired back to the older content', has((await cached('dX')) ?? '{"blocks":[]}', 'q0x'), true);
  await syncQueue.enqueue('drive-save', 'dX', JSON.stringify(sX), true);
  for (let i = 0; i < 5 && (await outbox('dX')).length; i++) await syncQueue.flush();
  eq('K0: … and its snapshot is uploaded once queued', [has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'q0x'), await outbox('dX')], [true, []]);

  // A save whose outbox write failed long ago (newer copy, never queued) – it is queued and merged,
  // not postponed forever
  uploads.length = 0;
  version = '2';
  connectivity.report(false); // set up without a delivery in between
  await putDoc({ key: 'base:drive:uT:dY', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dY', mine, true);
  const itemY = (await syncQueue.pendingFor('drive-save', 'dY'))[0];
  await db.sync_queue.put({ ...itemY, timestamp: Date.now() - 120_000 });
  const sY = JSON.parse(mine) as Project;
  sY.blocks.push({ id: 'q0y', type: 'action', text: 'Neodeslané uložení.' });
  await putDoc({ key: 'cache:drive:uT:dY', content: JSON.stringify(sY), updatedAt: Date.now() - 60_000 });
  connectivity.report(true);
  for (let i = 0; i < 6 && (await outbox('dY')).length; i++) await syncQueue.flush();
  const finY = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('K0: a lost save is queued and merged – remote and the lost save on Drive', [has(finY, 'q0r'), has(finY, 'q0y'), await outbox('dY')], [true, true, []]);

  // A save has written the device copy but not yet queued its snapshot when the merge is recorded
  uploads.length = 0;
  version = '2';
  await putDoc({ key: 'base:drive:uT:dV', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dV', mine, true);
  const s2 = JSON.parse(mine) as Project;
  s2.blocks.push({ id: 'q0v', type: 'action', text: 'Ukládá se právě teď.' });
  let finishSave: () => Promise<void> = async () => {};
  duringRead = async () => {
    await putDoc({ key: 'cache:drive:uT:dV', content: JSON.stringify(s2) }); // save(): copy written …
    finishSave = async () => void (await syncQueue.enqueue('drive-save', 'dV', JSON.stringify(s2), true)); // … queued later
  };
  await flushUntil(() => !duringRead); // … the changed file was read
  await finishSave();
  for (let i = 0; i < 5 && (await outbox('dV')).length; i++) await syncQueue.flush();
  const finV = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('K0: a save in flight during the merge – merged later, remote and both my changes on Drive', [has(finV, 'q0r'), has(finV, 'q0m'), has(finV, 'q0v'), uploads.every((u) => has(u, 'q0r')), await outbox('dV')], [true, true, true, true, []]);

  // A new project is created while the previous one (on Drive) is being merged: the store is
  // detached first (as newFromTemplate does), so nothing of the new project reaches the old file
  uploads.length = 0;
  version = '2';
  let shownT = JSON.parse(mine) as Project;
  const qt = new ProjectStore({ project: () => shownT, changed() {}, setRev(rev) { shownT.rev = rev; }, applyMerged(_s, m) { shownT = m; } }, io);
  qt.set({ kind: 'drive', fileId: 'dT', folderId: null }, 'Fronta');
  await putDoc({ key: 'base:drive:uT:dT', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dT', mine, true);
  const other = projectNamed('Novy', 'Nový projekt.');
  other.blocks.push({ id: 'novy', type: 'action', text: 'Obsah nového projektu.' });
  duringRead = async () => {
    qt.set({ kind: 'memory' }, 'Novy'); // newFromTemplate: detach, then loadProject
    shownT = other;
  };
  for (let i = 0; i < 5 && (await outbox('dT')).length; i++) await syncQueue.flush();
  eq('K0 queue: new project during a merge – nothing of it reaches the old file, the merge is uploaded, the new project untouched', [uploads.some((u) => has(u, 'novy')), has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'q0r'), await outbox('dT'), shownT === other, has(JSON.stringify(shownT), 'q0r')], [false, true, [], true, false]);
  connectivity.report(false);
}

// K0: a new project is created while the open local project still has a pending save
// (ProjectOpener.newProject: detach, show the new content, create its folder and file)
{
  writeFile(pathOf('Puvodni'), JSON.stringify(projectNamed('Puvodni', 'Původní.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Puvodni'));
  const before = files.get(pathOf('Puvodni'));
  let release = () => {};
  mkdirGate = new Promise<void>((r) => (release = r));
  const creating = opener.newProject(projectNamed('Novy2', 'Nový obsah.'), 'Novy2', 'local');
  await wait(10);
  open.blocks = [...open.blocks, { id: 'n2', type: 'action', text: 'Psáno během zakládání.' }];
  store.changed();
  await store.save();
  mkdirGate = null;
  release();
  eq('K0: the new project is created', await creating, true);
  eq('K0: new project while creating its folder – the previous file is untouched', files.get(pathOf('Puvodni')) === before, true);
  eq('K0: … the new project is in its own file', [where(), files.get(pathOf('Novy2'))?.includes('Nový obsah.')], ['Novy2.aidraft.json', true]);
}

// K0 local: showing the merge fails – the next save merges again (the other device's change is kept)
{
  writeFile(pathOf('Zobrazeni'), JSON.stringify(projectNamed('Zobrazeni', 'Základ.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Zobrazeni'));
  const disk = JSON.parse(files.get(pathOf('Zobrazeni'))!) as Project;
  disk.blocks.push({ id: 'zz', type: 'action', text: 'Z druhého zařízení.' });
  writeFile(pathOf('Zobrazeni'), JSON.stringify(disk));
  failApplyMerged = 1;
  eq('K0 local: showing the merge fails – not saved', await userEdits('Moje.'), false);
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Zobrazeni'))!) as Project;
  eq('K0 local: … the next save merges again – both changes in the file', [saved.blocks.some((b) => b.id === 'zz'), saved.blocks.some((b) => b.text === 'Moje.')], [true, true]);
}

// E2: opened offline – the unsent snapshot (newest) opens, not the older device copy
{
  const older = JSON.stringify(projectNamed('Offline', 'Starší kopie.'));
  const newerP = projectNamed('Offline', 'Starší kopie.');
  newerP.blocks.push({ id: 'e2n', type: 'action', text: 'Neodeslaná novější verze.' });
  await putDoc({ key: 'cache:drive:uT:dE', content: older });
  await syncQueue.enqueue('drive-save', 'dE', JSON.stringify(newerP), true);
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('E2: offline open shows the unsent newer snapshot', [await openFromDrive('dE'), where(), open.blocks.some((b) => b.id === 'e2n')], [null, 'drive:dE', true]);
  await userEdits('Další úprava offline.');
  const q = await outbox('dE');
  const last = JSON.parse(q[q.length - 1]) as Project;
  eq('E2: … an edit keeps the unsent changes (nothing dropped)', [last.blocks.some((b) => b.id === 'e2n'), last.blocks.some((b) => b.text === 'Další úprava offline.')], [true, true]);
  await syncQueue.discard('drive-save', 'dE');
}

// E2: the outbox write had failed – the device copy is newer than the queued snapshot: it opens
{
  const c1 = projectNamed('Offline2', 'Starší.');
  const c2 = projectNamed('Offline2', 'Starší.');
  c2.blocks.push({ id: 'e2c', type: 'action', text: 'Novější jen v kopii.' });
  connectivity.report(false);
  await syncQueue.enqueue('drive-save', 'dE2', JSON.stringify(c1), true);
  const item = (await syncQueue.pendingFor('drive-save', 'dE2'))[0];
  await db.sync_queue.put({ ...item, timestamp: Date.now() - 60_000 });
  await putDoc({ key: 'cache:drive:uT:dE2', content: JSON.stringify(c2) });
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('E2: a newer device copy opens (not the older queued snapshot)', [await openFromDrive('dE2'), open.blocks.some((b) => b.id === 'e2c')], [null, true]);
  await userEdits('Úprava po otevření.');
  const q = await outbox('dE2');
  const last = JSON.parse(q[q.length - 1]) as Project;
  eq('E2: … the edit keeps the newer copy\'s changes', [last.blocks.some((b) => b.id === 'e2c'), last.blocks.some((b) => b.text === 'Úprava po otevření.')], [true, true]);
  await syncQueue.discard('drive-save', 'dE2');
}

// Z4: opened online with an unsent snapshot – the base stays, delivery merges the remote changes
{
  const base = JSON.stringify(projectNamed('Online', 'Základ.'));
  const remoteP = projectNamed('Online', 'Základ.');
  remoteP.blocks.push({ id: 'z4r', type: 'action', text: 'Z druhého zařízení.' });
  const remote = JSON.stringify(remoteP);
  const mineP = projectNamed('Online', 'Základ.');
  mineP.blocks.push({ id: 'z4m', type: 'action', text: 'Neodeslaná úprava.' });
  const mine = JSON.stringify(mineP);
  const uploads: string[] = [];
  const copies: { name: string; content: string }[] = [];
  let failCopy = true;
  let failUploads = 0;
  /** Thrown by every upload while set (#185: Drive full). */
  let uploadError: Error | null = null;
  /** Thrown by a conflict copy while set (#185). */
  let copyError: Error | null = null;
  /** Thrown by reading the version while set; `onVersion` runs once before (#185 follow-up). */
  let versionError: Error | null = null;
  let onVersion: (() => void) | null = null;
  let uploadTries = 0;
  let version = '2';
  let onDrive = remote;
  let duringOpen: (() => Promise<void>) | null = null;
  let failOpenDrive = false;
  /** Thrown by reading the content (a delivery) and by opening while set (#192: too large). */
  let readError: Error | null = null;
  let openError: Error | null = null;
  /** What opening reads (else the same as `read`): its metadata newer than its content (#78). */
  let openContent: string | null = null;
  let reads = 0;
  const io = {
    version: async () => {
      // #185 follow-up: what reading the version does first (a file gone, another account switched in)
      const f = onVersion;
      onVersion = null;
      if (f) f();
      if (versionError) throw versionError;
      return version;
    },
    read: async () => {
      reads++;
      if (readError) throw readError;
      return onDrive;
    },
    upload: async (_id: string, c: string) => {
      uploadTries++;
      if (uploadError) throw uploadError;
      if (failUploads > 0 && failUploads--) throw new Error('Disk nedostupný');
      uploads.push(c);
      version = String(Number(version) + 1);
      return { version };
    },
    open: async (_id: string) => {
      const f = duringOpen;
      duringOpen = null;
      if (f) await f();
      if (failOpenDrive) throw new Error('Disk nedostupný');
      if (openError) throw openError;
      return { file: { name: 'Online.aidraft.json', modifiedTime: new Date().toISOString(), version }, content: openContent ?? onDrive, folderId: 'f' };
    },
    copy: async (name: string, content: string) => {
      if (copyError) throw copyError;
      if (failCopy) throw new Error('Disk nedostupný');
      copies.push({ name, content });
    },
  };
  let shown = newProject();
  const qz = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = m; } }, io);
  connectivity.report(false); // set up without a delivery in between
  const has = (c: string, id: string) => (JSON.parse(c) as Project).blocks.some((b) => b.id === id);
  /** My version uploaded: my work (blocks), plus – when a copy was made – its record in the list (K1c). */
  const mineUp = (u: string | undefined, copy: boolean) => {
    if (!u) return false;
    const p = JSON.parse(u) as Project;
    const m = JSON.parse(mine) as Project;
    const work = JSON.stringify(p.blocks) === JSON.stringify(m.blocks);
    const rec = (p.mergeConflicts ?? []).filter((c) => c.kind === 'copy');
    return work && (copy ? rec.length === 1 && /konflikt/.test(rec[0].copy?.file ?? '') && rec[0].copy?.src === 'drive' : rec.length === 0);
  };

  await putDoc({ key: 'base:drive:uT:dZ', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dZ', mine, true);
  shown = normalizeProject(JSON.parse(await qz.openDrive('dZ')));
  eq('Z4: opened online – the unsent snapshot shown, the base kept', [has(JSON.stringify(shown), 'z4m'), (await getDoc('base:drive:uT:dZ'))?.version], [true, '1']);
  connectivity.report(true);
  for (let i = 0; i < 5 && (await outbox('dZ')).length; i++) await syncQueue.flush();
  const fin = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('Z4: … delivered merged – remote and unsent changes on Drive, nothing overwritten', [has(fin, 'z4r'), has(fin, 'z4m'), uploads.every((u) => has(u, 'z4r')), await outbox('dZ')], [true, true, true, []]);

  // No base at all (storage failed before): the Drive version is kept as a conflict copy first
  uploads.length = 0;
  version = '2';
  const d0 = dialogs.length;
  await syncQueue.enqueue('drive-save', 'dN', mine, true);
  await syncQueue.flush();
  eq('no base: the copy fails – nothing uploaded, kept for a retry', [uploads.length, (await outbox('dN')).length > 0], [0, true]);
  failCopy = false;
  for (let i = 0; i < 5 && (await outbox('dN')).length; i++) await syncQueue.flush();
  eq('no base: the Drive version kept as a "konflikt" project, mine uploaded, user told', [copies.length, copies[0]?.content === remote, /konflikt/.test(copies[0]?.name ?? ''), mineUp(uploads[uploads.length - 1], true), dialogs.length - d0, await outbox('dN')], [1, true, true, true, 1, []]);

  // No base, the copy is made, then the upload fails: the retry makes no second copy
  copies.length = 0;
  uploads.length = 0;
  version = '2';
  failUploads = 1;
  const d1 = dialogs.length;
  await syncQueue.enqueue('drive-save', 'dM', mine, true);
  for (let i = 0; i < 6 && (await outbox('dM')).length; i++) await syncQueue.flush();
  eq('no base: copy made, upload failed, retried – one copy, one notice, mine uploaded', [copies.length, dialogs.length - d1, mineUp(uploads[uploads.length - 1], true), await outbox('dM')], [1, 1, true, []]);

  // K1c: the copy's record survives a newer snapshot (project not open, the snapshot without it)
  copies.length = 0;
  uploads.length = 0;
  version = '2';
  failUploads = 2;
  await syncQueue.enqueue('drive-save', 'dCn', mine, true);
  await flushUntil(() => copies.length); // copy made, upload failed
  failUploads = 0;
  const newerP = JSON.parse(mine) as Project;
  newerP.blocks.push({ id: 'z4n', type: 'action', text: 'Novější snímek.' });
  await syncQueue.enqueue('drive-save', 'dCn', JSON.stringify(newerP), true); // saved elsewhere, no record
  for (let i = 0; i < 5 && (await outbox('dCn')).length; i++) await syncQueue.flush();
  const finN = JSON.parse(uploads[uploads.length - 1] ?? '{"blocks":[]}') as Project;
  const recN = (finN.mergeConflicts ?? []).filter((c) => c.kind === 'copy');
  eq('K1c: a newer snapshot without the record – the upload still has it (one copy, one record), the note is cleared', [copies.length, has(uploads[uploads.length - 1], 'z4n'), recN.length, recN[0]?.copy?.src, (await getDoc('cnote:drive:dCn'))?.content ?? null], [1, true, 1, 'drive', null]);
  eq('K1c: … the device copy has the record too', ((JSON.parse((await cached('dCn')) ?? '{"blocks":[]}') as Project).mergeConflicts ?? []).some((c) => c.kind === 'copy'), true);

  // K1c: the note can't be written (device storage failing) – the record still reaches the upload
  copies.length = 0;
  uploads.length = 0;
  version = '2';
  const put = db.docs.put.bind(db.docs);
  (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cnote:') ? Promise.reject(new Error('plno')) : put(row as never));
  await syncQueue.enqueue('drive-save', 'dNw', mine, true);
  for (let i = 0; i < 5 && (await outbox('dNw')).length; i++) await syncQueue.flush();
  (db.docs as unknown as { put: unknown }).put = put;
  eq('K1c: note not written – the upload still has the record', mineUp(uploads[uploads.length - 1], true), true);

  // K1c: Drive's list is kept when its version is copied (other devices' records, resolved states)
  copies.length = 0;
  uploads.length = 0;
  version = '2';
  const drv = JSON.parse(remote) as Project;
  drv.mergeConflicts = [{ id: 'mcother1', state: 'resolved', kind: 'copy', copy: { file: 'Jiné (konflikt)', src: 'drive' } }];
  onDrive = JSON.stringify(drv);
  await syncQueue.enqueue('drive-save', 'dJl', mine, true);
  for (let i = 0; i < 5 && (await outbox('dJl')).length; i++) await syncQueue.flush();
  const upJ = JSON.parse(uploads[uploads.length - 1] ?? '{"blocks":[]}') as Project;
  eq('K1c: copy made – the upload keeps Drive\'s records (resolved) and adds its own', [copies.length, upJ.mergeConflicts?.find((c) => c.id === 'mcother1')?.state, (upJ.mergeConflicts ?? []).filter((c) => c.kind === 'copy').length], [1, 'resolved', 2]);
  onDrive = remote;

  // No base, the same shared content on Drive (only the revision stamp differs): no copy
  copies.length = 0;
  const sameP = JSON.parse(mine) as Project;
  sameP.rev = { updatedAt: 1, version: 99 };
  onDrive = JSON.stringify(sameP);
  await syncQueue.enqueue('drive-save', 'dS2', mine, true);
  for (let i = 0; i < 5 && (await outbox('dS2')).length; i++) await syncQueue.flush();
  eq('no base, same shared content: no copy, uploaded', [copies.length, mineUp(uploads[uploads.length - 1], false), await outbox('dS2')], [0, true, []]);

  // #78: no base, an unreadable file on Drive (not a project, emptied): never kept as a copy nor
  // replaced – mine waits, nothing written on the device; told as refused (not "sending")
  let qst: { refused: { key: string } | null; lastError: string | null; online: boolean } | null = null;
  const offQ = syncQueue.subscribe((x) => (qst = x));
  for (const [i, bad] of ['tohle není projekt', '', '   ', '{}', '[]', '{"format":"aidraft","version":1}'].entries()) {
    const id = `dB2${i}`;
    copies.length = 0;
    uploads.length = 0;
    onDrive = bad;
    await syncQueue.enqueue('drive-save', id, mine, true);
    for (let k = 0; k < 3; k++) await syncQueue.flush();
    eq(`#78 no base, unreadable Drive file ${JSON.stringify(bad)}: no copy, nothing uploaded, mine waits, no base`, [copies.length, uploads.length, await outbox(id), (await getDoc(`base:drive:uT:${id}`)) ?? null, await getDoc(`cnote:drive:${id}`) ?? null], [0, 0, [mine], null, null]);
    await syncQueue.discard('drive-save', id);
  }
  // … refused in the status (online, the target named), retried later; the Drive file restored: delivered
  copies.length = 0;
  uploads.length = 0;
  onDrive = '{"blocks":[';
  version = '2';
  await syncQueue.enqueue('drive-save', 'dB2', mine, true);
  await flushUntil(() => (qst as unknown as { refused: { key: string } | null }).refused?.key === 'dB2');
  const st78 = qst as unknown as { refused: { key: string } | null; lastError: string | null; online: boolean };
  eq('#78 refused: status names the file, online, a plain message', [st78.refused?.key, st78.online, /poškozený/.test(st78.lastError ?? '') && /Spravovat verze/.test(st78.lastError ?? '')], ['dB2', true, true]);
  reads = 0;
  for (let k = 0; k < 3; k++) await syncQueue.flush();
  eq('#78 the same damaged version is not downloaded again', [reads, uploads.length], [0, 0]);
  onDrive = remote;
  version = '3';
  for (let k = 0; k < 5 && (await outbox('dB2')).length; k++) await syncQueue.flush();
  eq('#78 Drive file restored (new version): delivered as usual (copy + mine), refusal gone', [copies.length, mineUp(uploads[uploads.length - 1], true), await outbox('dB2'), (qst as unknown as { refused: unknown }).refused], [1, true, [], null]);

  // #78: a good base, Drive damaged meanwhile: nothing uploaded or written, mine waits; restored → merged
  copies.length = 0;
  uploads.length = 0;
  await putDoc({ key: 'base:drive:uT:dDb', content: base, version: '1', updatedAt: 1000 });
  const baseRow = JSON.stringify(await getDoc('base:drive:uT:dDb'));
  onDrive = '{"format":"aidraft","blocks":[{"id":';
  version = '2';
  await syncQueue.enqueue('drive-save', 'dDb', mine, true);
  for (let k = 0; k < 3; k++) await syncQueue.flush();
  eq('#78 good base, damaged Drive: nothing uploaded, base unchanged, no sent note, mine waits', [uploads.length, copies.length, JSON.stringify(await getDoc('base:drive:uT:dDb')), (await getDoc('sent:drive:uT:dDb')) ?? null, await outbox('dDb')], [0, 0, baseRow, null, [mine]]);
  onDrive = remote;
  version = '4';
  for (let k = 0; k < 5 && (await outbox('dDb')).length; k++) await syncQueue.flush();
  const finDb = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('#78 … restored on Drive: merged (remote and mine), delivered', [has(finDb, 'z4r'), has(finDb, 'z4m'), copies.length, await outbox('dDb')], [true, true, 0, []]);
  // … damaged again later: refused again (the remembered version was forgotten when readable)
  onDrive = 'x';
  version = String(Number(version) + 1);
  uploads.length = 0;
  await syncQueue.enqueue('drive-save', 'dDb', mine, true);
  for (let k = 0; k < 3; k++) await syncQueue.flush();
  eq('#78 damaged again: refused again', [uploads.length, (await outbox('dDb')).length], [0, 1]);
  await syncQueue.discard('drive-save', 'dDb');
  eq('#78 discarded: the refusal is gone', (qst as unknown as { refused: unknown }).refused, null);

  // #185: the account's Drive is full – a lasting refusal: said plainly (not "sending"), tried again
  // after half an hour (not every few seconds), nothing removed; room again → delivered, refusal gone
  {
    const { DriveError: DE, DRIVE_FULL_MSG: FULL, DRIVE_FULL_REASON } = await import('../src/cloud/drive');
    const { DriveFull } = await import('../src/store');
    const { Refused } = await import('../src/local/syncqueue');
    type St = { refused: { key: string; code: string; short: string; detail: string } | null; lastError: string | null; online: boolean };
    const T = 'drive-save\u0000dFu';
    const retryAt = () => (syncQueue as unknown as { retryAt: Map<string, number> }).retryAt.get(T) ?? 0;
    uploads.length = 0;
    copies.length = 0;
    onDrive = remote;
    version = '2';
    // Known here (a base of Drive's version): a plain upload, no conflict copy
    await putDoc({ key: 'base:drive:uT:dFu', content: base, version: '2', updatedAt: 1000 });
    uploadError = new DE(FULL, 403, DRIVE_FULL_REASON);
    uploadTries = 0;
    const d0 = dialogs.length;
    const fullDialogs = () => dialogs.slice(d0).filter((m) => m.includes('Google Disk je plný')).length;
    // Another project open in this window: refused, but no dialog (the status bar says it)
    await syncQueue.enqueue('drive-save', 'dFu', mine, true);
    await flushUntil(() => (qst as unknown as St).refused?.code === 'drive-full');
    eq('#185 full Drive, another project open: refused drive-full, no dialog', [(qst as unknown as St).refused?.code, fullDialogs()], ['drive-full', 0]);
    // The project open here (its file): told once
    const qzL = qz as unknown as { loc: unknown };
    const wasLoc = qzL.loc;
    qzL.loc = { kind: 'drive', fileId: 'dFu', folderId: 'f' };
    await flushUntil(() => fullDialogs() === 1);
    const sf = qst as unknown as St;
    eq('#185 full Drive: refused (online, the file named, code drive-full), a plain Czech message', [
      sf.refused?.key,
      sf.refused?.code,
      sf.online,
      sf.refused?.short,
      /Google Disk je plný/.test(sf.refused?.detail ?? '') && /zůstávají uložené v tomto zařízení/.test(sf.refused?.detail ?? ''),
      connectivity.online,
    ], ['dFu', 'drive-full', true, 'Google Disk je plný – změny čekají v zařízení', true, true]);
    eq('#185 full Drive: one try per pass (two flushes), next try in about 30 minutes (not the short backoff), nothing removed', [
      uploadTries,
      retryAt() - Date.now() > 29 * 60_000,
      await outbox('dFu'),
      uploads.length,
      copies.length,
    ], [2, true, [mine], 0, 0]);
    // A save meanwhile wakes the queue, but the refused target waits for its retry (no upload)
    const t1 = uploadTries;
    const savedP = JSON.parse(mine) as Project;
    savedP.blocks.push({ id: 'z5s', type: 'action', text: 'Uloženo mezitím.' });
    await syncQueue.enqueue('drive-save', 'dFu', JSON.stringify(savedP), true);
    await new Promise((r) => setTimeout(r, 300));
    eq('#185 full Drive: a new save does not try again before the retry (no upload attempt)', uploadTries, t1);
    eq('#185 DriveFull is a lasting refusal (Refused) with a 30 min retry', [new DriveFull() instanceof Refused, new DriveFull().retryMs, new DriveFull().code], [true, 30 * 60_000, 'drive-full']);
    // A newer snapshot meanwhile: queued too, nothing of either lost
    const newerF = JSON.parse(mine) as Project;
    newerF.blocks.push({ id: 'z5f', type: 'action', text: 'Psáno při plném Disku.' });
    await syncQueue.enqueue('drive-save', 'dFu', JSON.stringify(newerF), true);
    await syncQueue.flush();
    eq('#185 full Drive: a newer snapshot waits too (nothing uploaded, still refused)', [uploads.length, (await outbox('dFu')).length >= 1, has((await outbox('dFu')).at(-1) ?? '', 'z5f'), (qst as unknown as St).refused?.code], [0, true, true, 'drive-full']);
    eq('#185 full Drive: the open project told once (a dialog), not again on the next try', fullDialogs(), 1);
    // Room again ("Zkusit znovu" = flushSoon): delivered with the newest work, refusal gone
    uploadError = null;
    for (let k = 0; k < 5 && (await outbox('dFu')).length; k++) await syncQueue.flush();
    eq('#185 room again: delivered (the newest work), nothing left, refusal gone', [has(uploads.at(-1) ?? '', 'z5f'), await outbox('dFu'), (qst as unknown as St).refused], [true, [], null]);
    // Not shown in this window (another window's leftover, another project): refused the same – the long
    // retry, nothing lost – but no dialog; shown again later: told again (a delivery went through meanwhile)
    const qzS = qz as unknown as { driveAccount: string | null };
    const was = qzS.driveAccount;
    qzS.driveAccount = null;
    uploadError = new DE(FULL, 403, DRIVE_FULL_REASON);
    await syncQueue.enqueue('drive-save', 'dFu', mine, true);
    await flushUntil(() => (qst as unknown as St).refused?.code === 'drive-full');
    eq('#185 full Drive, not shown here: refused drive-full, the long retry, kept, no dialog', [
      (qst as unknown as St).refused?.code,
      retryAt() - Date.now() > 29 * 60_000,
      await outbox('dFu'),
      fullDialogs(),
    ], ['drive-full', true, [mine], 1]);
    qzS.driveAccount = was;
    await flushUntil(() => fullDialogs() === 2);
    eq('#185 full Drive again after a delivery went through: told again', fullDialogs(), 2);
    uploadError = null;
    for (let k = 0; k < 5 && (await outbox('dFu')).length; k++) await syncQueue.flush();
    // A rate limit stays a passing failure (short backoff), never "Drive full"
    uploadError = new DE('Google Disk: User rate limit exceeded.', 403, 'userRateLimitExceeded');
    newerF.blocks.push({ id: 'z5r', type: 'action', text: 'Při limitu.' });
    await syncQueue.enqueue('drive-save', 'dFu', JSON.stringify(newerF), true);
    await flushUntil(() => retryAt() > Date.now());
    eq('#185 a rate limit: not refused, retried within a minute', [(qst as unknown as St).refused, retryAt() > Date.now() && retryAt() - Date.now() <= 60_000, (await outbox('dFu')).length], [null, true, 1]);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dFu');
    qzL.loc = wasLoc;

    // Full while a conflict copy is made (nothing known here, Drive differs): the same refusal, nothing
    // written on the device, mine waits; room again → copy and upload
    uploads.length = 0;
    copies.length = 0;
    onDrive = remote;
    version = '2';
    copyError = new DE(FULL, 403, DRIVE_FULL_REASON);
    await syncQueue.enqueue('drive-save', 'dFc', mine, true);
    await flushUntil(() => (qst as unknown as St).refused?.code === 'drive-full');
    eq('#185 full Drive at the conflict copy: refused drive-full, no base, nothing uploaded, mine waits', [
      (qst as unknown as St).refused?.code,
      (await getDoc('base:drive:uT:dFc')) ?? null,
      uploads.length,
      await outbox('dFc'),
    ], ['drive-full', null, 0, [mine]]);
    copyError = null;
    for (let k = 0; k < 5 && (await outbox('dFc')).length; k++) await syncQueue.flush();
    eq('#185 … room again: the copy made, mine uploaded, refusal gone', [copies.length, mineUp(uploads.at(-1), true), await outbox('dFc'), (qst as unknown as St).refused], [1, true, [], null]);

    // #185 follow-up: other refusals Drive repeats until the user acts – no permission, the file gone,
    // a limit on items – are lasting too: said plainly (Drive's code in the detail), the long retry,
    // nothing removed, the open project told once per file and kind; a server error stays passing
    const retryOf = (key: string) => (syncQueue as unknown as { retryAt: Map<string, number> }).retryAt.get(`drive-save\u0000${key}`) ?? 0;
    const dN = dialogs.length;
    const told = (word: string) => dialogs.slice(dN).filter((m) => m.includes(word)).length;
    const lasting = async (key: string, err: Error, viaCopy = false) => {
      uploads.length = 0;
      copies.length = 0;
      onDrive = remote;
      version = '2';
      if (!viaCopy) await putDoc({ key: `base:drive:uT:${key}`, content: base, version: '2', updatedAt: 1000 });
      if (viaCopy) copyError = err;
      else uploadError = err;
      await syncQueue.enqueue('drive-save', key, mine, true);
      await flushUntil(() => syncQueue.refusedAs('drive-save', key));
      const s = qst as unknown as St;
      return [s.refused?.code, s.refused?.short, retryOf(key) - Date.now() > 29 * 60_000, await outbox(key), uploads.length, s.online];
    };
    qzL.loc = { kind: 'drive', fileId: 'dDn', folderId: 'f' };
    eq('#185 no permission: refused drive-denied, the long retry, kept, nothing uploaded', await lasting('dDn', new DE('Google Disk: The user does not have sufficient permissions for this file.', 403, 'insufficientFilePermissions')), [
      'drive-denied', 'Google Disk zápis odmítl – změny čekají v zařízení', true, [mine], 0, true,
    ]);
    eq('#185 no permission: the detail plain, with Drive\'s code', [/oprávnění k úpravám/.test((qst as unknown as St).refused?.detail ?? ''), /kód Google Disku: insufficientFilePermissions/.test((qst as unknown as St).refused?.detail ?? '')], [true, true]);
    await syncQueue.flush();
    eq('#185 no permission: the open project told once (not again on the next try)', told('oprávnění k úpravám'), 1);
    uploadError = new DE('Google Disk: File not found: dDn.', 404);
    await flushUntil(() => told('nejde najít'));
    eq('#185 the same file gone next: refused drive-gone, told (another kind)', [(qst as unknown as St).refused?.code, told('nejde najít')], ['drive-gone', 1]);
    uploadError = null;
    for (let k = 0; k < 5 && (await outbox('dDn')).length; k++) await syncQueue.flush();
    eq('#185 permission given / file back: delivered, refusal gone', [mineUp(uploads.at(-1), false), await outbox('dDn'), (qst as unknown as St).refused], [true, [], null]);
    eq('#185 refused again after a delivery: told again', await lasting('dDn', new DE('Google Disk: forbidden', 403, 'insufficientFilePermissions')).then(() => told('oprávnění k úpravám')), 2);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dDn');
    qzL.loc = wasLoc;
    eq('#185 the file gone (404): refused drive-gone, the long retry, kept', await lasting('dGo', new DE('Google Disk: File not found: dGo.', 404)), [
      'drive-gone', 'soubor na Google Disku nejde najít – změny čekají v zařízení', true, [mine], 0, true,
    ]);
    eq('#185 the file gone: no Drive code given – none in the detail', /kód Google Disku/.test((qst as unknown as St).refused?.detail ?? ''), false);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dGo');
    eq('#185 refused as invalid (400): its own text, the long retry, kept', await lasting('dIn', new DE('Google Disk: Invalid Value', 400, 'invalid')), [
      'drive-invalid', 'Google Disk uložení odmítl – změny čekají v zařízení', true, [mine], 0, true,
    ]);
    eq('#185 … not told as a missing permission', /oprávnění/.test((qst as unknown as St).refused?.detail ?? ''), false);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dIn');
    eq('#185 a limit on items at the upload: refused drive-limit', (await lasting('dLu', new DE('Google Disk: The limit for this folder has been exceeded.', 403, 'numChildrenInNonRootLimitExceeded')))[0], 'drive-limit');
    uploadError = null;
    await syncQueue.discard('drive-save', 'dLu');
    eq('#185 a limit on items at the conflict copy: refused drive-limit, the long retry, kept, no base', [
      ...(await lasting('dLi', new DE('Google Disk: limit', 403, 'activeItemCreationLimitExceeded'), true)),
      (await getDoc('base:drive:uT:dLi')) ?? null,
    ], ['drive-limit', 'Google Disk odmítl další soubor – změny čekají v zařízení', true, [mine], 0, true, null]);
    copyError = null;
    await syncQueue.discard('drive-save', 'dLi');
    eq('#185 not the open project: no dialog for them', [told('nejde najít'), told('limit počtu')], [1, 0]);
    // #192 (D-131): a project above 200 MB – the upload refused before anything is sent, or Drive's
    // file too large to read for the merge: lasting drive-large, the long retry, kept, no Drive code
    const { DriveTooLarge, setDriveCapsForTests } = await import('../src/cloud/drive');
    // Caps of 2 MB / 1.6 MB here (several projects of 200 MB don't fit in a test's memory); restored below.
    setDriveCapsForTests(2 * 1024 * 1024, 1.6 * 1024 * 1024);
    const { DRIVE_READ_MAX } = await import('../src/cloud/drive');
    qzL.loc = { kind: 'drive', fileId: 'dBg', folderId: 'f' };
    eq('#192 upload above 200 MB: refused drive-large, the long retry, kept, nothing uploaded', await lasting('dBg', new DriveTooLarge(true)), [
      'drive-large', 'projekt je větší než 200 MB – změny čekají v zařízení', true, [mine], 0, true,
    ]);
    eq('#192 … the detail: kept on the device, the way out, no Drive code', [
      /zůstávají uložené v tomto zařízení/.test((qst as unknown as St).refused?.detail ?? ''),
      /Uložit jako soubor/.test((qst as unknown as St).refused?.detail ?? ''),
      /kód Google Disku/.test((qst as unknown as St).refused?.detail ?? ''),
    ], [true, true, false]);
    await flushUntil(() => told('větší než 200 MB'));
    eq('#192 … the open project told once', told('větší než 200 MB'), 1);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dBg');
    qzL.loc = wasLoc;
    const readsBefore = reads;
    readError = new DriveTooLarge();
    const rd = await lasting('dBr', new Error('nepoužito'), true);
    eq('#192 Drive\'s file too large to read for the merge: refused drive-large, the long retry, kept, nothing uploaded', [...rd.slice(0, 5), reads > readsBefore], [
      'drive-large', 'projekt je větší než 200 MB – změny čekají v zařízení', true, [mine], 0, true,
    ]);
    readError = null;
    copyError = null;
    for (let k = 0; k < 5 && (await outbox('dBr')).length; k++) await syncQueue.flush();
    eq('#192 … smaller again: delivered, refusal gone', [await outbox('dBr'), (qst as unknown as St).refused], [[], null]);
    // Drive's file above the cap by its size (read with the version): refused before it is downloaded
    {
      const r0 = reads;
      versionError = new DriveTooLarge();
      const v = await lasting('dBv', new Error('nepoužito'), true);
      versionError = null;
      copyError = null;
      eq('#192 too large by the size read with the version: drive-large, nothing downloaded or uploaded', [v[0], v[3], v[4], reads - r0], ['drive-large', [mine], 0, 0]);
      // Retried at once only for its own refusal; another code or another file: nothing
      const sq = syncQueue as unknown as { retryAt: Map<string, number> };
      eq('#192 retryRefusedAs: only the target refused as too large', [
        syncQueue.refusedAs('drive-save', 'dBv'), syncQueue.retryRefusedAs('drive-save', 'dBv', 'drive-gone'), retryOf('dBv') > Date.now(),
        syncQueue.retryRefusedAs('drive-save', 'jiný', 'drive-large'),
        syncQueue.retryRefusedAs('drive-save', 'dBv', 'drive-large'), sq.retryAt.has('drive-save\u0000dBv'),
      ], ['drive-large', false, true, false, true, false]);
      for (let k = 0; k < 5 && (await outbox('dBv')).length; k++) await syncQueue.flush();
      await syncQueue.discard('drive-save', 'dBv');
    }
    // Saving a Drive project near and above the cap (#192, D-131): told once from 160 MB; above 200 MB
    // refused; made small again – sent at once (not after the half hour, no forced flush)
    {
      const MBb = 1024 * 1024;
      let big: Project & { pad?: string } = { ...(JSON.parse(mine) as Project), pad: 'x'.repeat(1.7 * MBb) };
      const qn = new ProjectStore({ project: () => big, changed() {}, setRev(rev) { big.rev = rev; }, applyMerged() {} }, io);
      qn.set({ kind: 'drive', fileId: 'dNc', folderId: null }, 'Velký');
      await putDoc({ key: 'base:drive:uT:dNc', content: base, version: '2' });
      connectivity.report(false);
      await qn.save();
      await qn.save();
      await new Promise((r) => setTimeout(r, 0));
      eq('#192 save near the cap: told once (not again at the next save)', told('Projekt má už'), 1);
      big = { ...big, pad: 'x'.repeat(DRIVE_READ_MAX + 1) };
      await qn.save();
      connectivity.report(true);
      await flushUntil(() => syncQueue.refusedAs('drive-save', 'dNc'));
      eq('#192 save above the cap: refused drive-large, the long retry', [syncQueue.refusedAs('drive-save', 'dNc'), retryOf('dNc') - Date.now() > 29 * 60_000], ['drive-large', true]);
      uploads.length = 0;
      big = JSON.parse(mine) as Project;
      await qn.save();
      const cleared = retryOf('dNc');
      const dbgD = (qn as unknown as { deliverDriveMerged(...a: unknown[]): Promise<unknown> }).deliverDriveMerged.bind(qn);
      (qn as unknown as { deliverDriveMerged(...a: unknown[]): Promise<unknown> }).deliverDriveMerged = (...a) => (console.log('DBG deliver', a[0], version), dbgD(...a).then((x) => (console.log('DBG ok'), x), (e: Error) => (console.log('DBG', e.stack), Promise.reject(e))));
      for (let k = 0; k < 50 && (await outbox('dNc')).length; k++) await new Promise((r) => setTimeout(r, 20));
      console.log('DBG', retryOf('dNc') - Date.now(), Object.keys(syncQueue), JSON.stringify((qst as unknown as St)), (await outbox('dNc')).map((x) => x.length));
      eq('#192 made small again and saved: tried at once, delivered, refusal gone', [cleared, await outbox('dNc'), uploads.length > 0, syncQueue.refusedAs('drive-save', 'dNc') ?? null], [0, [], true, null]);
      qn.set({ kind: 'memory' }, 'x');
      // The outbox delivers through the store made last: qz's again (the tests below are about it).
      syncQueue.register('drive-save', (items) => (qz as unknown as { deliverQueued(i: unknown): Promise<unknown> }).deliverQueued(items) as never);
    }
    // A snapshot above the cap on the device: refused before anything is read, merged or noted as sent;
    // the base, the device copy and the outbox stay as they were
    {
      const r0 = reads;
      uploads.length = 0;
      copies.length = 0;
      onDrive = remote;
      version = '7';
      await putDoc({ key: 'base:drive:uT:dBd', content: base, version: '2', updatedAt: 1000 });
      const huge = JSON.stringify({ ...JSON.parse(mine), pad: 'x'.repeat(DRIVE_READ_MAX) });
      await syncQueue.enqueue('drive-save', 'dBd', huge, true);
      await syncQueue.flush();
      const s = qst as unknown as St;
      const left = await outbox('dBd');
      eq('#192 snapshot above 200 MB: drive-large; nothing read, uploaded or copied; base kept; no "sent" row; still queued', [
        s.refused?.code, reads - r0, uploads.length, copies.length,
        (await getDoc('base:drive:uT:dBd'))?.content === base, (await getDoc('base:drive:uT:dBd'))?.version,
        (await getDoc('sent:drive:uT:dBd')) ?? null, left.length === 1 && left[0] === huge,
      ], ['drive-large', 0, 0, 0, true, '2', null, true]);
      await syncQueue.discard('drive-save', 'dBd');
    }
    // Opening one too large on Drive: never stuck – this device's copy opens (as offline); none here = the plain message
    await putDoc({ key: 'cache:drive:uT:dBo', content: mine });
    await putDoc({ key: 'base:drive:uT:dBo', content: base, version: '2' });
    openError = new DriveTooLarge();
    const opened = await qz.openDrive('dBo').then((c) => c, (e) => e);
    const none = await qz.openDrive('dBn').then(() => null, (e) => e);
    openError = null;
    eq('#192 open too large: the device copy opens; none on the device -> DriveTooLarge with the way out', [
      typeof opened === 'string' && has(opened, 'z4m'), none instanceof DriveTooLarge, /drive\.google\.com/.test((none as Error | null)?.message ?? ''),
    ], [true, true, true]);
    await new Promise((r) => setTimeout(r, 0));
    eq('#192 open too large: said at once that the device copy opened', told('kopie z tohoto zařízení'), 1);
    qzL.loc = wasLoc;
    setDriveCapsForTests(200 * 1024 * 1024, 160 * 1024 * 1024);
    // The file gone when its version is read (the first request): refused drive-gone, nothing uploaded
    versionError = new DE('Google Disk: File not found: dGv.', 404);
    eq('#185 the file gone at reading its version: refused drive-gone, the long retry, kept', (await lasting('dGv', new Error('nepoužito'), true)).slice(0, 5), [
      'drive-gone', 'soubor na Google Disku nejde najít – změny čekají v zařízení', true, [mine], 0,
    ]);
    versionError = null;
    copyError = null;
    await syncQueue.discard('drive-save', 'dGv');
    const { setCurrentAccount: setAcc } = await import('../src/local/db');
    // Another account signed in while delivering (its token answers 404): nothing refused – waits for
    // its account, and is delivered at once when it is back (D-080)
    uploads.length = 0;
    await putDoc({ key: 'base:drive:uT:dSw', content: base, version: '2', updatedAt: 1000 });
    version = '2';
    await syncQueue.enqueue('drive-save', 'dSw', mine, true);
    onVersion = () => setAcc('uOther');
    versionError = new DE('Google Disk: File not found: dSw.', 404);
    await syncQueue.flush();
    versionError = null;
    const swSt = qst as unknown as St;
    eq('#185 another account switched in mid-delivery (404 with its token): not refused, kept', [swSt.refused, retryOf('dSw') - Date.now() > 60_000, await outbox('dSw')], [null, false, [mine]]);
    setAcc('uT');
    for (let k = 0; k < 5 && (await outbox('dSw')).length; k++) await syncQueue.flush();
    eq('#185 … the account back: delivered', [mineUp(uploads.at(-1), false), await outbox('dSw')], [true, []]);
    // A conflict copy refused only for an earlier attempt's IDs (gone, 404): forgotten and tried again
    // with new ones soon – not a lasting refusal, no dialog
    uploads.length = 0;
    copies.length = 0;
    onDrive = remote;
    version = '2';
    await putDoc({ key: 'pcopy:drive:uT:dPc', content: JSON.stringify({ name: 'X', ids: { folder: 'oldF', file: 'oldC' }, at: Date.now() }) });
    copyError = new DE('Google Disk: File not found: oldC.', 404);
    await syncQueue.enqueue('drive-save', 'dPc', mine, true);
    await syncQueue.flush();
    eq('#185 the copy\'s earlier IDs gone: not refused, the IDs forgotten, a short retry, kept', [
      (qst as unknown as St).refused,
      (await getDoc('pcopy:drive:uT:dPc')) ?? null,
      retryOf('dPc') > Date.now() && retryOf('dPc') - Date.now() <= 60_000,
      await outbox('dPc'),
    ], [null, null, true, [mine]]);
    copyError = null;
    for (let k = 0; k < 5 && (await outbox('dPc')).length; k++) await syncQueue.flush();
    eq('#185 … next try: a new copy, mine uploaded', [copies.length, mineUp(uploads.at(-1), true), await outbox('dPc')], [1, true, []]);
    // A server error: passing
    const sErr = await lasting('dSe', new DE('Google Disk: Backend Error', 503, 'backendError'));
    eq('#185 a server error: not refused, retried within a minute, kept', [sErr[0], retryOf('dSe') > Date.now() && retryOf('dSe') - Date.now() <= 60_000, sErr[3]], [undefined, true, [mine]]);
    uploadError = null;
    await syncQueue.discard('drive-save', 'dSe');
  }

  // #78: the base's version unknown – Drive is read (never uploaded blindly): damaged = waits
  uploads.length = 0;
  await putDoc({ key: 'base:drive:uT:dBv', content: base, version: '' });
  onDrive = '';
  await syncQueue.enqueue('drive-save', 'dBv', mine, true);
  for (let k = 0; k < 3; k++) await syncQueue.flush();
  eq('#78 unknown base version, emptied Drive file: nothing uploaded', [uploads.length, await outbox('dBv')], [0, [mine]]);
  await syncQueue.discard('drive-save', 'dBv');
  onDrive = base;
  version = '9';
  await syncQueue.enqueue('drive-save', 'dBv', mine, true);
  for (let k = 0; k < 5 && (await outbox('dBv')).length; k++) await syncQueue.flush();
  eq('#78 unknown base version, Drive = base: uploaded as before', [mineUp(uploads[uploads.length - 1], false), await outbox('dBv')], [true, []]);
  // #78: „Zahodit“ unsent changes of a damaged file – exactly what was shown, kept as a discarded version
  {
    uploads.length = 0;
    const F = 'dX78';
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1', updatedAt: 1000 });
    onDrive = '{"blocks":[';
    version = '40';
    const other = JSON.stringify(projectNamed('Jiný účet', 'cizí'));
    await syncQueue.enqueue('drive-save', F, other, true, 'uX');
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    await putDoc({ key: `cache:drive:uT:${F}`, content: mine });
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const list = await qz.unsentDamaged();
    const u = list.find((x) => x.fileId === F);
    eq('#78 discard: the damaged file is offered with my newest content', [!!u, u?.content === mine, u?.count], [true, true, 1]);
    // something new saved after it was shown: nothing dropped
    await syncQueue.enqueue('drive-save', F, mine.replace('Neodeslaná úprava.', 'Ještě novější.'), true, 'uT');
    eq('#78 discard: changed since shown – nothing dropped', [await qz.discardDamaged(u!.token), (await outbox(F)).length], ['changed', 2]);
    const u2 = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    // restored on Drive meanwhile: nothing dropped, delivered as usual
    onDrive = remote;
    version = '41';
    eq('#78 discard: Drive repaired – nothing dropped', [await qz.discardDamaged(u2.token), (await syncQueue.pendingFor('drive-save', F, 'uT')).length], ['repaired', 1]);
    onDrive = 'x';
    version = '42';
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u3 = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    const before = Date.now();
    // Kept only in this device afterwards: the browser is asked to keep its storage (#115).
    let asked = 0;
    Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: { persisted: async () => (asked++, false), persist: async () => true } });
    (await import('../src/local/db')).resetPersistenceForTests();
    eq('#78 discard: dropped', await qz.discardDamaged(u3.token), 'discarded');
    eq('#115 discard: persistent storage asked for once', asked, 1);
    Object.defineProperty(globalThis.navigator, 'storage', { configurable: true, value: undefined });
    eq('#78 discard: the refusal gone although another account’s items of the file wait', (qst as unknown as { refused: unknown }).refused, null);
    const dropped = (await qz.listDropped()).filter((d) => d.fileId === F);
    eq('#78 discard: my items gone, the other account’s stay, copy = base, base kept, no sent note, the version kept', [
      (await syncQueue.pendingFor('drive-save', F, 'uT')).length,
      (await syncQueue.pendingFor('drive-save', F, 'uX')).length,
      (await getDoc(`cache:drive:uT:${F}`))?.content === base,
      (await getDoc(`base:drive:uT:${F}`))?.version,
      (await getDoc(`sent:drive:uT:${F}`)) ?? null,
      dropped.length,
      (await qz.droppedContent(dropped[0]?.key ?? '')) === u3.content,
      (await qz.droppedAt(F)) >= before,
    ], [0, 1, true, '1', null, 1, true, true]);
    // nothing comes back: delivery uploads nothing, opening doesn't queue the copy again
    uploads.length = 0;
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const err = await qz.openDrive(F).then(() => null, (e) => e);
    eq('#78 discard: nothing comes back (no upload, opening the damaged file refused, nothing queued)', [uploads.length, err instanceof DriveDamaged, (await syncQueue.pendingFor('drive-save', F, 'uT')).length, (await qz.unsentDamaged()).some((x) => x.fileId === F)], [0, true, 0, false]);
    eq('#78 discard: deleting a discarded version – only the one shown', [await qz.deleteDropped(dropped[0].key, dropped[0].at + 1), await qz.deleteDropped(dropped[0].key, dropped[0].at), (await qz.listDropped()).some((d) => d.fileId === F)], [false, true, false]);
    await syncQueue.discard('drive-save', F);
  }
  // #218 (D-131): changes refused as too large – offered in the Hub, discarded only while still too large,
  // kept among the discarded ones (as #78); small enough again = sent as usual
  {
    const { DriveTooLarge: TL, setDriveCapsForTests: caps } = await import('../src/cloud/drive');
    const F = 'dL218';
    uploads.length = 0;
    onDrive = remote;
    version = '2';
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '2', updatedAt: 1000 });
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    // The file on Drive above the cap (its size read with the version)
    versionError = new TL();
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u = (await qz.unsentDamaged()).find((x) => x.fileId === F);
    eq('#218 too large on Drive: offered with why "large", my newest content, refused drive-large', [u?.why, u?.token.why, u?.content === mine, syncQueue.refusedAs('drive-save', F)], ['large', 'large', true, 'drive-large']);
    // Drive's file small again meanwhile: nothing dropped, sent as usual, no longer offered
    versionError = null;
    // Offline queue (nothing delivered meanwhile): "sendable again" alone takes it off the Hub
    connectivity.report(false);
    eq('#218 discard: sendable again -> repaired, nothing dropped, no longer offered', [await qz.discardDamaged(u!.token), (await syncQueue.pendingFor('drive-save', F, 'uT')).length, (await qz.unsentDamaged()).some((x) => x.fileId === F)], ['repaired', 1, false]);
    connectivity.report(true);
    for (let k = 0; k < 5 && (await outbox(F)).length; k++) await syncQueue.flush();
    eq('#218 … delivered, not offered any more', [await outbox(F), (await qz.unsentDamaged()).some((x) => x.fileId === F), mineUp(uploads.at(-1), false)], [[], false, true]);
    // Too large again: offline the check can't be made -> nothing dropped
    await syncQueue.enqueue('drive-save', F, mine.replace('Neodeslaná úprava.', 'Další úprava.'), true, 'uT');
    versionError = new TL();
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u2 = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    versionError = new Error('Failed to fetch');
    const off = await qz.discardDamaged(u2.token).then((r) => r, (e) => e);
    eq('#218 discard offline: refused (throws), nothing dropped', [off instanceof Error, (await syncQueue.pendingFor('drive-save', F, 'uT')).length], [true, 1]);
    // Still too large: dropped – kept among the discarded, the device copy back to the base, the refusal gone
    versionError = new TL();
    const baseNow = await getDoc(`base:drive:uT:${F}`);
    const before = Date.now();
    eq('#218 discard: still too large -> discarded', await qz.discardDamaged(u2.token), 'discarded');
    const dropped = (await qz.listDropped()).filter((d) => d.fileId === F);
    eq('#218 discard: kept among the discarded (same content), items gone, copy = base, base kept, refusal gone, not offered', [
      dropped.length, (await qz.droppedContent(dropped[0]?.key ?? '')) === u2.content, (await qz.droppedAt(F)) >= before,
      (await syncQueue.pendingFor('drive-save', F, 'uT')).length, (await getDoc(`cache:drive:uT:${F}`))?.content === baseNow?.content,
      (await getDoc(`base:drive:uT:${F}`))?.version === baseNow?.version, syncQueue.refusedAs('drive-save', F) ?? null, (await qz.unsentDamaged()).some((x) => x.fileId === F),
    ], [1, true, true, 0, true, true, null, false]);
    versionError = null;
    // Saved again after the discard (offline, nothing delivered): not offered as too large – nothing refused it yet
    connectivity.report(false);
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    eq('#218 after a discard, new changes: not offered as too large', (await qz.unsentDamaged()).some((x) => x.fileId === F), false);
    connectivity.report(true);
    for (let k = 0; k < 5 && (await outbox(F)).length; k++) await syncQueue.flush();
    for (const d of dropped) await qz.deleteDropped(d.key, d.at);
    // This device's own content above the cap (Drive's file fine): discarded without asking Drive's size
    caps(2 * 1024 * 1024, 1.6 * 1024 * 1024);
    const G = 'dM218';
    await putDoc({ key: `base:drive:uT:${G}`, content: base, version: '2', updatedAt: 1000 });
    const huge = JSON.stringify({ ...JSON.parse(mine), pad: 'x'.repeat(2 * 1024 * 1024 + 1) });
    await syncQueue.enqueue('drive-save', G, huge, true, 'uT');
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const g = (await qz.unsentDamaged()).find((x) => x.fileId === G);
    let asked = 0;
    const v0 = io.version;
    io.version = async () => (asked++, v0());
    const gr = g ? await qz.discardDamaged(g.token) : 'none';
    io.version = v0;
    eq('#218 own content too large: offered, discarded without reading Drive, kept', [g?.why, gr, asked, (await qz.listDropped()).filter((d) => d.fileId === G).length], ['large', 'discarded', 0, 1]);
    for (const d of (await qz.listDropped()).filter((x) => x.fileId === G)) await qz.deleteDropped(d.key, d.at);
    caps(200 * 1024 * 1024, 160 * 1024 * 1024);
    // Another refusal after "too large" (the file gone): no longer offered as too large
    const H = 'dN218';
    await putDoc({ key: `base:drive:uT:${H}`, content: base, version: '2', updatedAt: 1000 });
    await syncQueue.enqueue('drive-save', H, mine, true, 'uT');
    versionError = new TL();
    await flushUntil(() => syncQueue.refusedAs('drive-save', H) === 'drive-large');
    const listed = (await qz.unsentDamaged()).some((x) => x.fileId === H);
    versionError = new (await import('../src/cloud/drive')).DriveError('Google Disk: File not found.', 404);
    await flushUntil(() => syncQueue.refusedAs('drive-save', H) !== 'drive-large');
    versionError = null;
    eq('#218 refused as too large, then as gone: offered only while too large', [listed, (await qz.unsentDamaged()).some((x) => x.fileId === H)], [true, false]);
    await syncQueue.discard('drive-save', H);
    // … then as written by a newer app (#128): no longer offered as too large either
    await syncQueue.enqueue('drive-save', H, mine, true, 'uT');
    versionError = new TL();
    await flushUntil(() => syncQueue.refusedAs('drive-save', H) === 'drive-large');
    const listed2 = (await qz.unsentDamaged()).some((x) => x.fileId === H);
    versionError = null;
    onDrive = JSON.stringify({ ...JSON.parse(remote), rev: { lv: 99, rw: 99 } });
    version = '60';
    await flushUntil(() => syncQueue.refusedAs('drive-save', H) !== 'drive-large');
    eq('#218 refused as too large, then a newer app\'s version: no longer offered as too large', [listed2, (await qz.unsentDamaged()).some((x) => x.fileId === H && x.why === 'large')], [true, false]);
    onDrive = remote;
    version = '2';
    await syncQueue.discard('drive-save', H);
    // Each half under the cap, merged above it (refused at the upload): still too large – discarded, never
    // "sendable again"; nothing uploaded, nothing comes back
    caps(2 * 1024 * 1024, 1.6 * 1024 * 1024);
    const { utf8Bytes: u8 } = await import('../src/cloud/drive');
    const J = 'dJ218';
    const half = (id: string, ch: string) => {
      const p = JSON.parse(base) as Project;
      p.blocks.push({ id, type: 'action', text: ch.repeat(1200 * 1024) });
      return JSON.stringify(p);
    };
    const mineBig = half('j1', 'a');
    onDrive = half('j2', 'b');
    version = '70';
    await putDoc({ key: `base:drive:uT:${J}`, content: base, version: '2', updatedAt: 1000 });
    const up0 = io.upload;
    io.upload = async (id: string, c: string) => {
      if (u8(c) > 2 * 1024 * 1024) throw new TL(true);
      return up0(id, c);
    };
    uploads.length = 0;
    await syncQueue.enqueue('drive-save', J, mineBig, true, 'uT');
    for (let k = 0; k < 3; k++) await syncQueue.flush();
    const j = (await qz.unsentDamaged()).find((x) => x.fileId === J);
    const jr = j ? await qz.discardDamaged(j.token) : 'none';
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    eq('#218 merged above the cap: offered, still too large -> discarded; nothing uploaded, nothing queued again, no "sent" row', [
      syncQueue.refusedAs('drive-save', J) ?? null, j?.why, jr, uploads.length, (await syncQueue.pendingFor('drive-save', J, 'uT')).length, (await getDoc(`sent:drive:uT:${J}`)) ?? null,
    ], [null, 'large', 'discarded', 0, 0, null]);
    io.upload = up0;
    for (const d of (await qz.listDropped()).filter((x) => x.fileId === J)) await qz.deleteDropped(d.key, d.at);
    // Changed since shown: something new too large -> nothing dropped; made small -> sendable (repaired)
    const K = 'dK218';
    await putDoc({ key: `base:drive:uT:${K}`, content: base, version: '2', updatedAt: 1000 });
    onDrive = base;
    version = '2';
    const hugeK = (t: string) => JSON.stringify({ ...JSON.parse(mine), pad: t.repeat(2 * 1024 * 1024 + 1) });
    await syncQueue.enqueue('drive-save', K, hugeK('x'), true, 'uT');
    await flushUntil(async () => (await qz.unsentDamaged()).some((x) => x.fileId === K));
    const k1 = (await qz.unsentDamaged()).find((x) => x.fileId === K)!;
    await syncQueue.enqueue('drive-save', K, hugeK('y'), true, 'uT');
    const kc = await qz.discardDamaged(k1.token);
    const k2 = (await qz.unsentDamaged()).find((x) => x.fileId === K)!;
    await syncQueue.enqueue('drive-save', K, mine, true, 'uT');
    const kr = await qz.discardDamaged(k2.token);
    for (let k = 0; k < 5 && (await outbox(K)).length; k++) await syncQueue.flush();
    eq('#218 discard: changed since shown (still too large) -> changed, nothing dropped; made small -> repaired, delivered', [
      kc, kr, (await qz.listDropped()).some((d) => d.fileId === K), await outbox(K), mineUp(uploads.at(-1), false),
    ], ['changed', 'repaired', false, [], true]);
    // Nothing unsent any more (sent meanwhile): discarding finds it changed; the open project's check says sendable
    await syncQueue.enqueue('drive-save', K, hugeK('w'), true, 'uT');
    await flushUntil(async () => (await qz.unsentDamaged()).some((x) => x.fileId === K));
    const k0 = (await qz.unsentDamaged()).find((x) => x.fileId === K)!;
    await syncQueue.discard('drive-save', K);
    eq('#218 nothing unsent any more: discard -> changed, nothing dropped; stillUnsendable -> false', [
      await qz.discardDamaged(k0.token), (await qz.listDropped()).some((d) => d.fileId === K), await qz.stillUnsendable(k0),
    ], ['changed', false, false]);
    // The file gone on Drive when discarding (404 with the version): DriveGone, nothing dropped
    const hugeSmallOwn = mine.replace('Neodeslaná úprava.', 'Malá úprava.');
    await syncQueue.enqueue('drive-save', K, hugeSmallOwn, true, 'uT');
    versionError = new TL();
    await flushUntil(async () => (await qz.unsentDamaged()).some((x) => x.fileId === K));
    const k5 = (await qz.unsentDamaged()).find((x) => x.fileId === K)!;
    versionError = new (await import('../src/cloud/drive')).DriveError('Google Disk: File not found.', 404);
    const gone = await qz.discardDamaged(k5.token).then((r) => r, (e) => e);
    versionError = null;
    eq('#218 discard, the file gone on Drive: DriveGone, nothing dropped', [gone instanceof (await import('../src/cloud/drive')).DriveGone, (await syncQueue.pendingFor('drive-save', K, 'uT')).length, (await qz.listDropped()).some((d) => d.fileId === K)], [true, 1, false]);
    for (let k = 0; k < 5 && (await outbox(K)).length; k++) await syncQueue.flush();
    // Damaged and too large known for one file: said as damaged (#78 first)
    await syncQueue.enqueue('drive-save', K, mine, true, 'uT');
    versionError = new TL();
    await syncQueue.flush();
    versionError = null;
    onDrive = '{"blocks":';
    version = '80';
    await syncQueue.flush();
    versionError = new TL();
    await syncQueue.flush();
    versionError = null;
    const both = (await qz.unsentDamaged()).filter((x) => x.fileId === K).map((x) => x.why);
    eq('#218 damaged and too large for one file: offered once, as damaged', both, ['damaged']);
    onDrive = base;
    version = '81';
    for (let k = 0; k < 5 && (await outbox(K)).length; k++) await syncQueue.flush();
    // The open project's check reads what is unsent now, not what the Hub showed
    await syncQueue.enqueue('drive-save', K, hugeK('z'), true, 'uT');
    await flushUntil(async () => (await qz.unsentDamaged()).some((x) => x.fileId === K));
    const k3 = (await qz.unsentDamaged()).find((x) => x.fileId === K)!;
    await syncQueue.enqueue('drive-save', K, mine.replace('Neodeslaná úprava.', 'Zmenšeno.'), true, 'uT');
    eq('#218 stillUnsendable: on what is unsent now (made small since shown) -> false', [k3.why, await qz.stillUnsendable(k3)], ['large', false]);
    for (let k = 0; k < 5 && (await outbox(K)).length; k++) await syncQueue.flush();
    // A card of a project near the cap: not parsed – its name on Drive, sharing found in the text
    (await import('../src/store')).noteDriveNames([{ id: K, name: 'Velký film.aidraft.json' }]);
    await syncQueue.enqueue('drive-save', K, JSON.stringify({ ...JSON.parse(mine), share: { id: 's1' }, pad: 'q'.repeat(2 * 1024 * 1024 + 1) }), true, 'uT');
    await flushUntil(async () => (await qz.unsentDamaged()).some((x) => x.fileId === K));
    const k4 = (await qz.unsentDamaged()).find((x) => x.fileId === K);
    eq('#218 a card above the cap: titled by its Drive name, shared found', [k4?.title, k4?.shared], ['Velký film', true]);
    await syncQueue.discard('drive-save', K);
    caps(200 * 1024 * 1024, 160 * 1024 * 1024);
    onDrive = remote;
    version = '2';
  }
  // #78 (G4): what a discard keeps and checks – earlier versions' data not taken over, other rows,
  // a change of the device copy only, the sent note, the account
  {
    const F = 'dY78';
    onDrive = '{"blocks":';
    version = '50';
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1', updatedAt: 1000 });
    await putDoc({ key: `sent:drive:uT:${F}`, content: 'zahajeno' });
    await putDoc({ key: `cnote:drive:${F}`, content: '[]' });
    await putDoc({ key: `wrote:drive:${F}`, content: 'w' });
    // an earlier version's item (no account), claimed by another account: never dropped by uT
    await putDoc({ key: `legacy:drive:${F}`, content: 'uZ' });
    await db.sync_queue.add({ kind: 'drive-save', key: F, payload: 'stará verze', timestamp: Date.now(), attempts: 0 });
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    // only the device copy changed since shown (a save before its snapshot is queued): nothing dropped
    await putDoc({ key: `cache:drive:uT:${F}`, content: mine.replace('Neodeslaná úprava.', 'Jen v kopii.') });
    eq('#78 discard: only the device copy changed since shown – nothing dropped', [await qz.discardDamaged(u.token), (await syncQueue.pendingFor('drive-save', F, 'uT')).length], ['changed', 1]);
    const u2 = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    eq('#78 discard: another account signed in – nothing dropped', await qz.discardDamaged({ ...u2.token, uid: 'uQ' }), 'account');
    eq('#78 discard: dropped', await qz.discardDamaged(u2.token), 'discarded');
    eq('#78 discard: the sent note gone; earlier data claimed by another account, cnote and wrote kept', [
      (await getDoc(`sent:drive:uT:${F}`)) ?? null,
      (await syncQueue.pendingFor('drive-save', F, undefined)).map((i) => i.payload),
      (await getDoc(`cnote:drive:${F}`))?.content,
      (await getDoc(`wrote:drive:${F}`))?.content,
    ], [null, ['stará verze'], '[]', 'w']);
    await syncQueue.discard('drive-save', F);
    await deleteDocs(`legacy:drive:${F}`, `cnote:drive:${F}`, `wrote:drive:${F}`);
    for (const d of (await qz.listDropped()).filter((x) => x.fileId === F)) await qz.deleteDropped(d.key, d.at);
  }

  // #78: opened while the file was restored on Drive – the metadata (new version) with the old damaged
  // content: that version is not remembered as damaged – the delivery reads it and delivers
  {
    const F = 'dM78';
    uploads.length = 0;
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1' });
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    connectivity.report(false);
    onDrive = remote;
    version = '91';
    openContent = '{"blocks":';
    const opened = await qz.openDrive(F);
    openContent = null;
    connectivity.report(true);
    for (let k = 0; k < 5 && (await outbox(F)).length; k++) await syncQueue.flush();
    eq('#78 opened with newer metadata than content: the unsent version shown, then delivered', [has(opened, 'z4m'), await outbox(F), has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'z4m')], [true, [], true]);
  }

  // #78: a live-shared project – the discarded version kept without its sharing (never bound to it again)
  {
    const F = 'dS78';
    onDrive = '{"blocks":';
    version = '95';
    const sharedMine = JSON.parse(mine) as Project;
    sharedMine.share = { pid: 'p78', owner: 'uT' };
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1' });
    await syncQueue.enqueue('drive-save', F, JSON.stringify(sharedMine), true, 'uT');
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    eq('#78 shared: offered as shared', u.shared, true);
    eq('#78 shared: dropped', await qz.discardDamaged(u.token), 'discarded');
    const d = (await qz.listDropped()).find((x) => x.fileId === F)!;
    const kept = JSON.parse((await qz.droppedContent(d.key)) ?? '{}') as Project;
    eq('#78 shared: the discarded version has my work but no sharing', ['share' in kept, kept.blocks.some((b) => b.id === 'z4m')], [false, true]);
    await qz.deleteDropped(d.key, d.at);
  }

  // #78 (G4): remembered as damaged, but the file is readable now with the same version (restored
  // while it was being read): the discard downloads it again – nothing dropped
  {
    const F = 'dR78';
    onDrive = '{"blocks":';
    version = '80';
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1' });
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const u = (await qz.unsentDamaged()).find((x) => x.fileId === F)!;
    onDrive = remote; // same version
    eq('#78 discard: checked by its content now – readable = nothing dropped', [await qz.discardDamaged(u.token), (await qz.listDropped()).some((d) => d.fileId === F)], ['repaired', false]);
    for (let k = 0; k < 5 && (await outbox(F)).length; k++) await syncQueue.flush();
    eq('#78 … and delivered', await outbox(F), []);
  }

  // #78 (G4): Drive's version unknown and the content damaged – waits; `{"blocks":[]}` is a project
  {
    uploads.length = 0;
    await putDoc({ key: 'base:drive:uT:dV78', content: base, version: '1' });
    onDrive = '';
    version = '';
    await syncQueue.enqueue('drive-save', 'dV78', mine, true, 'uT');
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    eq('#78 Drive version unknown, emptied file: nothing uploaded, mine waits', [uploads.length, (await outbox('dV78')).length], [0, 1]);
    await syncQueue.discard('drive-save', 'dV78');
    version = '60';
    onDrive = '{"blocks":[]}';
    await putDoc({ key: 'base:drive:uT:dE78b', content: base, version: '1' });
    await syncQueue.enqueue('drive-save', 'dE78b', mine, true, 'uT');
    for (let k = 0; k < 5 && (await outbox('dE78b')).length; k++) await syncQueue.flush();
    eq('#78 {"blocks":[]} on Drive is a project: merged and delivered', [has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'z4m'), await outbox('dE78b')], [true, []]);
  }

  // #78 (G4): the open project's file damaged – told once per damaged version (not on every retry)
  {
    const F = 'dT78';
    onDrive = 'x';
    version = '70';
    await putDoc({ key: `base:drive:uT:${F}`, content: base, version: '1' });
    await syncQueue.enqueue('drive-save', F, mine, true, 'uT');
    connectivity.report(false);
    await qz.openDrive(F); // opens the unsent version (offline)
    connectivity.report(true);
    const d0 = dialogs.length;
    for (let k = 0; k < 3; k++) await syncQueue.flush();
    const told = dialogs.slice(d0).filter((m) => /není platný projekt/.test(m)).length;
    version = '71';
    for (let k = 0; k < 2; k++) await syncQueue.flush();
    const told2 = dialogs.slice(d0).filter((m) => /není platný projekt/.test(m)).length;
    eq('#78 the open project: told once per damaged version', [told, told2], [1, 2]);
    await syncQueue.discard('drive-save', F);
  }
  offQ();
  onDrive = remote;

  // No base: copy made, upload failed, then Drive changes again – the retry merges (no second copy)
  copies.length = 0;
  uploads.length = 0;
  version = '2';
  onDrive = remote;
  failUploads = 2;
  await syncQueue.enqueue('drive-save', 'dC2', mine, true);
  await flushUntil(() => copies.length);
  failUploads = 0;
  const remote3P = JSON.parse(remote) as Project;
  remote3P.blocks.push({ id: 'z4v3', type: 'action', text: 'Další změna na Disku.' });
  onDrive = JSON.stringify(remote3P);
  version = '30';
  for (let i = 0; i < 5 && (await outbox('dC2')).length; i++) await syncQueue.flush();
  const finC2 = uploads[uploads.length - 1] ?? '{"blocks":[]}';
  eq('no base, copy made, Drive changed before the retry: merged, one copy', [copies.length, has(finC2, 'z4v3'), has(finC2, 'z4m'), await outbox('dC2')], [1, true, true, []]);
  onDrive = remote;

  // A shared project kept as a copy is not bound to the original's live sharing
  copies.length = 0;
  const sharedP = JSON.parse(remote) as Project;
  sharedP.share = { pid: 'p1', owner: 'u1' };
  onDrive = JSON.stringify(sharedP);
  await syncQueue.enqueue('drive-save', 'dSh', mine, true);
  for (let i = 0; i < 5 && (await outbox('dSh')).length; i++) await syncQueue.flush();
  eq('conflict copy of a shared project: no share in the copy', [copies.length, copies[0] ? 'share' in JSON.parse(copies[0].content) : null, has(copies[0]?.content ?? '{"blocks":[]}', 'z4r')], [1, false, true]);

  // The base could not be recorded after a copy and the upload failed: the same Drive version is
  // not copied again on the retry
  copies.length = 0;
  version = '2';
  failUploads = 2; // a timer's run may retry right away
  onDrive = remote;
  await syncQueue.enqueue('drive-save', 'dRb', mine, true);
  await flushUntil(() => copies.length);
  failUploads = 0;
  await deleteDocs('base:drive:uT:dRb'); // as if recording it had failed
  for (let i = 0; i < 5 && (await outbox('dRb')).length; i++) await syncQueue.flush();
  eq('same Drive version again without a base: no second copy', [copies.length, mineUp(uploads[uploads.length - 1], true), await outbox('dRb')], [1, true, []]);

  // An unreadable base (kept from an unreadable Drive file) and a later change on Drive: delivered
  copies.length = 0;
  await putDoc({ key: 'base:drive:uT:dUb', content: 'tohle není projekt', version: '1' });
  version = '7';
  onDrive = remote;
  await syncQueue.enqueue('drive-save', 'dUb', mine, true);
  for (let i = 0; i < 5 && (await outbox('dUb')).length; i++) await syncQueue.flush();
  eq('unreadable base: not stuck – the Drive version kept as a copy, mine uploaded', [copies.length, mineUp(uploads[uploads.length - 1], true), await outbox('dUb')], [1, true, []]);
  onDrive = remote;
  onDrive = remote;

  // Delivery runs while the project is being opened: the opened content is what was uploaded
  connectivity.report(false);
  uploads.length = 0;
  version = '2';
  await putDoc({ key: 'base:drive:uT:dO', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dO', mine, true);
  duringOpen = async () => {
    connectivity.report(true);
    for (let i = 0; i < 5 && (await outbox('dO')).length; i++) await syncQueue.flush();
  };
  const opened = await qz.openDrive('dO');
  eq('Z4: delivered while opening – the opened content has the remote and my changes', [has(opened, 'z4r'), has(opened, 'z4m'), uploads.length], [true, true, 1]);

  // Online, nothing queued, but the device copy is newer than the last delivered version (its
  // snapshot never reached the outbox): it opens and is queued
  connectivity.report(false);
  const lostP = JSON.parse(base) as Project;
  lostP.blocks.push({ id: 'z4l', type: 'action', text: 'Nikdy nezařazeno.' });
  await putDoc({ key: 'base:drive:uT:dL', content: base, version: '9', updatedAt: Date.now() - 60_000 });
  await putDoc({ key: 'cache:drive:uT:dL', content: JSON.stringify(lostP) });
  const openedL = await qz.openDrive('dL');
  const qL = await outbox('dL');
  eq('never queued: the newer device copy opens and is queued', [has(openedL, 'z4l'), qL.length, has(qL[qL.length - 1] ?? '{"blocks":[]}', 'z4l')], [true, 1, true]);
  await syncQueue.discard('drive-save', 'dL');

  // The outbox can't be written while opening (storage full): the newer copy is still shown and
  // neither the copy nor the base is replaced by Drive's version
  const addQ = db.sync_queue.add.bind(db.sync_queue);
  await putDoc({ key: 'base:drive:uT:dF', content: base, version: '9', updatedAt: Date.now() - 60_000 });
  await putDoc({ key: 'cache:drive:uT:dF', content: JSON.stringify(lostP) });
  (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('úložiště je plné'));
  const openedF = await qz.openDrive('dF').finally(() => ((db.sync_queue as unknown as { add: unknown }).add = addQ));
  eq('storage full while opening: the newer copy shown, copy and base kept', [has(openedF, 'z4l'), has((await cached('dF'))!, 'z4l'), (await getDoc('base:drive:uT:dF'))?.content === base], [true, true, true]);

  // Device storage can't be read at all while opening: not opened, nothing on the device replaced
  await putDoc({ key: 'base:drive:uT:dG', content: base, version: '1' });
  await putDoc({ key: 'cache:drive:uT:dG', content: JSON.stringify(lostP) });
  const tx = db.transaction.bind(db);
  (db as unknown as { transaction: unknown }).transaction = () => Promise.reject(new Error('úložiště nedostupné'));
  const errG = await qz.openDrive('dG').then(() => null, (e: unknown) => e).finally(() => ((db as unknown as { transaction: unknown }).transaction = tx));
  eq('storage unreadable while opening: not opened, copy and base untouched', [errG instanceof Error, has((await cached('dG'))!, 'z4l'), (await getDoc('base:drive:uT:dG'))?.version], [true, true, '1']);

  // The usual online open: device copy = base, Drive newer – Drive shown, nothing queued
  connectivity.report(false);
  await putDoc({ key: 'base:drive:uT:dU2', content: base, version: '1' });
  await putDoc({ key: 'cache:drive:uT:dU2', content: base });
  version = '4';
  const openedU = await qz.openDrive('dU2');
  eq('usual online open: Drive shown, nothing queued, copy = base = Drive', [has(openedU, 'z4r'), (await outbox('dU2')).length, (await cached('dU2')) === remote, (await getDoc('base:drive:uT:dU2'))?.content === remote, (await getDoc('base:drive:uT:dU2'))?.version], [true, 0, true, true, '4']);

  // A device copy older than the base and different: not taken (Drive shown, nothing queued)
  await putDoc({ key: 'cache:drive:uT:dO2', content: JSON.stringify(lostP), updatedAt: Date.now() - 120_000 });
  await putDoc({ key: 'base:drive:uT:dO2', content: base, version: '1' });
  const openedO = await qz.openDrive('dO2');
  eq('older different device copy: Drive shown, nothing queued', [has(openedO, 'z4r'), has(openedO, 'z4l'), (await outbox('dO2')).length], [true, false, 0]);
  connectivity.report(true);

  // A device copy without a base and nothing queued, different from Drive: kept, sent, and Drive's
  // version kept as a conflict copy
  copies.length = 0;
  uploads.length = 0;
  connectivity.report(false);
  await putDoc({ key: 'cache:drive:uT:dK2', content: JSON.stringify(lostP) });
  const openedK = await qz.openDrive('dK2');
  eq('no base, copy differs from Drive: the copy opens and is queued', [has(openedK, 'z4l'), (await outbox('dK2')).length], [true, 1]);
  connectivity.report(true);
  for (let i = 0; i < 5 && (await outbox('dK2')).length; i++) await syncQueue.flush();
  eq('… Drive\'s version kept as a conflict copy, the device copy uploaded', [copies.length, has(copies[0]?.content ?? '{"blocks":[]}', 'z4r'), has(uploads[uploads.length - 1] ?? '{"blocks":[]}', 'z4l'), await outbox('dK2')], [1, true, true, []]);

  // … the same shared content as Drive: Drive's version opens, nothing queued
  await putDoc({ key: 'cache:drive:uT:dK3', content: remote });
  connectivity.report(false);
  await qz.openDrive('dK3');
  eq('no base, copy same as Drive: nothing queued, base recorded', [(await outbox('dK3')).length, (await getDoc('base:drive:uT:dK3'))?.content === remote], [0, true]);
  connectivity.report(true);

  // Opening fails (network) after a delivery merged meanwhile: the merged content opens
  connectivity.report(false);
  uploads.length = 0;
  version = '2';
  failUploads = 1;
  await putDoc({ key: 'base:drive:uT:dP', content: base, version: '1' });
  await syncQueue.enqueue('drive-save', 'dP', mine, true);
  failOpenDrive = true;
  duringOpen = async () => {
    connectivity.report(true);
    await syncQueue.flush(); // merged and recorded, the upload fails
    connectivity.report(false);
  };
  const openedP = await qz.openDrive('dP');
  failOpenDrive = false;
  eq('open fails after a merge was recorded: the merged content opens', [has(openedP, 'z4r'), has(openedP, 'z4m')], [true, true]);
  await syncQueue.discard('drive-save', 'dP');
  connectivity.report(true);
  connectivity.report(false);
}

// The outbox can't store a Drive save (device storage full): shown as unsaved, tried again later,
// nothing queued replaced
{
  connectivity.report(false);
  await openDriveA();
  await syncQueue.enqueue('drive-save', 'dA', 'dřívější neodeslaná verze', true, 'uT');
  const add = db.sync_queue.add.bind(db.sync_queue);
  (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('QuotaExceededError'));
  const ok = await userEdits('Úprava při plném úložišti.');
  const st = store as unknown as { timer: number; quietMs: number };
  eq('storage full: not saved, "⚠ Neuloženo: úložiště…" shown, retry in 15 s, the earlier queued version kept', [ok, store.pending, store.statusText(), st.timer !== 0, st.quietMs, await outbox('dA')], [false, true, '⚠ Neuloženo: úložiště v zařízení je plné nebo nedostupné', true, 15_000, ['dřívější neodeslaná verze']]);
  eq('… the device copy has the edit (opens again from it)', (await cached('dA'))!.includes('Úprava při plném úložišti.'), true);
  open = { ...open, blocks: [...open.blocks, { id: 'full2', type: 'action', text: 'Druhá úprava.' }] }; // typed meanwhile
  await store.save(); // still full
  eq('still full: the retry waits longer (30 s)', [store.pending, st.quietMs], [true, 30_000]);
  (db.sync_queue as unknown as { add: unknown }).add = add;
  await store.save(); // the retry (timer) or the next change
  const q = await outbox('dA');
  eq('storage free again: saved, both edits queued', [store.pending, store.error, q.length, q[0]?.includes('Úprava při plném úložišti.'), q[0]?.includes('Druhá úprava.')], [false, null, 1, true, true]);
  await syncQueue.discard('drive-save', 'dA');

  // Another project opened while the failed save waits: no retry for it, no error on the new one
  (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('QuotaExceededError'));
  await userEdits('Zase plno.');
  eq('full again after a success: back to 15 s', st.quietMs, 15_000);
  store.set({ kind: 'drive', fileId: 'dJiny', folderId: null }, 'Jiný');
  eq('another project opened: the retry is cancelled, no error carried over', [st.timer, store.error, store.pending], [0, null, false]);

  // … also when it is opened while the failing save is still running
  await openDriveA();
  (db.sync_queue as unknown as { add: unknown }).add = () => new Promise((_r, rej) => setTimeout(() => rej(new Error('QuotaExceededError')), 30));
  const running = userEdits('Plno během otevírání.');
  await wait(5);
  store.set({ kind: 'drive', fileId: 'dJiny2', folderId: null }, 'Jiný 2');
  await running;
  (db.sync_queue as unknown as { add: unknown }).add = add;
  eq('opened during the failing save: the new project gets no error and no retry', [store.error, st.timer, store.pending], [null, 0, false]);
  await syncQueue.discard('drive-save', 'dA');

  // A save failing for another reason (a local file not writable) is not retried by itself
  await openA();
  failWrites.add(pathOf('Alfa'));
  await userEdits('Nejde zapsat.');
  eq('other failures: no automatic retry', [store.pending, st.timer], [true, 0]);
  failWrites.clear();
  await store.save();
}

// K1: the file on disk differs only in its conflict list (resolved elsewhere) – merged, not overwritten
{
  const start = projectNamed('Konflikty', 'Základ.');
  start.mergeConflicts = [{ id: 'mck1s1', state: 'open', kind: 'text', kept: 'Moje.', other: 'Jeho.' }];
  writeFile(pathOf('Konflikty'), JSON.stringify(start));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Konflikty'));
  const disk = JSON.parse(files.get(pathOf('Konflikty'))!) as Project;
  disk.mergeConflicts = [{ id: 'mck1s1', state: 'resolved', kind: 'text', kept: 'Moje.', other: 'Jeho.' }];
  writeFile(pathOf('Konflikty'), JSON.stringify(disk));
  await userEdits('Moje úprava.');
  const saved = JSON.parse(files.get(pathOf('Konflikty'))!) as Project;
  eq('K1 local: a conflict resolved in the file elsewhere stays resolved after my save', [saved.mergeConflicts?.[0]?.state, saved.blocks.some((b) => b.text === 'Moje úprava.'), open.mergeConflicts?.[0]?.state], ['resolved', true, 'resolved']);
}

// K1, Drive without a base: the version on Drive differs only in its conflict list – joined, no copy
{
  const work = projectNamed('Seznam', 'Základ.');
  const onDisk = JSON.parse(JSON.stringify(work)) as Project;
  onDisk.mergeConflicts = [{ id: 'mck1d1', state: 'resolved', kind: 'text', kept: 'A.', other: 'B.' }];
  const mineP = JSON.parse(JSON.stringify(work)) as Project;
  mineP.mergeConflicts = [{ id: 'mck1d1', state: 'open', kind: 'text', kept: 'A.', other: 'B.' }];
  const uploadsK: string[] = [];
  const copiesK: string[] = [];
  const ioK = {
    version: async () => '3',
    read: async () => JSON.stringify(onDisk),
    upload: async (_id: string, c: string) => {
      uploadsK.push(c);
      return { version: '4' };
    },
    copy: async (name: string) => void copiesK.push(name),
  };
  let shownMerged: Project | null = null;
  await deliverDriveSnapshot('dK1', JSON.stringify(mineP), ioK, (_s, m) => (shownMerged = m));
  const up = JSON.parse(uploadsK[0]) as Project;
  eq('K1 Drive no base: lists joined (resolved stays), no conflict copy, the open project gets the joined list', [up.mergeConflicts?.[0]?.state, copiesK.length, (shownMerged as Project | null)?.mergeConflicts?.[0]?.state], ['resolved', 0, 'resolved']);

  // … the upload fails and the project is not open: the retry still uploads the joined list
  uploadsK.length = 0;
  let failK = true;
  const ioK2 = { ...ioK, upload: async (id: string, c: string) => {
    if (failK) throw new Error('Disk nedostupný');
    return ioK.upload(id, c);
  } };
  // (with an own change too: a snapshot that differs from Drive only in its revision is not uploaded, #34)
  const mineB = JSON.parse(JSON.stringify(mineP)) as Project;
  mineB.blocks.push({ id: 'k1b', type: 'action', text: 'Moje.' });
  await syncQueue.enqueue('drive-save', 'dK1b', JSON.stringify(mineB), true);
  connectivity.report(false);
  const err = await deliverDriveSnapshot('dK1b', JSON.stringify(mineB), ioK2).catch((e: unknown) => e);
  failK = false;
  const pendingK = await outbox('dK1b');
  await deliverDriveSnapshot('dK1b', pendingK[pendingK.length - 1], { ...ioK2, version: async () => '3' });
  const lastK = JSON.parse(uploadsK[uploadsK.length - 1]) as Project;
  eq('K1 Drive no base, upload failed, project not open: the retry uploads the joined list, device copy too', [err instanceof Error, lastK.mergeConflicts?.find((c) => c.id === 'mck1d1')?.state, (JSON.parse((await cached('dK1b'))!) as Project).mergeConflicts?.find((c) => c.id === 'mck1d1')?.state, lastK.blocks.some((b) => b.id === 'k1b')], [true, 'resolved', 'resolved', true]);
  await syncQueue.discard('drive-save', 'dK1b');

  // … this device's list is newer (Drive adds nothing): uploaded as it is, nothing shown
  uploadsK.length = 0;
  const newer = JSON.parse(JSON.stringify(work)) as Project;
  newer.mergeConflicts = [{ id: 'mck1d1', state: 'gone' }];
  let shownK = 0;
  await deliverDriveSnapshot('dK1c', JSON.stringify(newer), ioK, () => shownK++);
  eq('K1 Drive no base, own list newer: uploaded unchanged, no merge shown', [uploadsK[0] === JSON.stringify(newer), shownK], [true, 0]);

  // Opening: a device copy without a base whose list is newer than Drive's -> kept and sent
  const devP = JSON.parse(JSON.stringify(work)) as Project;
  devP.mergeConflicts = [{ id: 'mck1d2', state: 'gone' }];
  const driveP = JSON.parse(JSON.stringify(work)) as Project;
  driveP.mergeConflicts = [{ id: 'mck1d2', state: 'open', kind: 'text', kept: 'A.', other: 'B.' }];
  await putDoc({ key: 'cache:drive:uT:dK2b', content: JSON.stringify(devP) });
  connectivity.report(false);
  const qk = new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged() {} }, {
    ...ioK,
    open: async () => ({ file: { name: 'Seznam.aidraft.json', modifiedTime: new Date().toISOString(), version: '3' }, content: JSON.stringify(driveP), folderId: 'f' }),
  });
  const openedK = JSON.parse(await qk.openDrive('dK2b')) as Project;
  const qK = await outbox('dK2b');
  eq('K1 open without a base: the device list (gone) shown and queued, not replaced by Drive', [openedK.mergeConflicts?.[0]?.state, qK.length], ['gone', 1]);
  await syncQueue.discard('drive-save', 'dK2b');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

// K2b: a merge with a conflict says so (where the other version is); a big image is kept on the device
{
  writeFile(pathOf('Hlaseni'), JSON.stringify(projectNamed('Hlaseni', 'Petr čeká.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('Hlaseni'));
  const disk = JSON.parse(files.get(pathOf('Hlaseni'))!) as Project;
  disk.blocks[1].text = 'Petr spí.';
  writeFile(pathOf('Hlaseni'), JSON.stringify(disk));
  open = { ...open, blocks: open.blocks.map((b) => (b.id === 'b2' ? { ...b, text: 'Petr běží.' } : b)) };
  const d0 = dialogs.length;
  store.changed();
  await store.save();
  const saved = JSON.parse(files.get(pathOf('Hlaseni'))!) as Project;
  const { workPrint: wpS } = await import('../src/cloud/ownersync');
  void wpS;
  eq('F6b: a save of a project that isn\'t shared records nothing; the written content is known', [!!(await getDoc(`wrote:local:${pathOf('Hlaseni')}`)), store.currentFile()?.content === files.get(pathOf('Hlaseni'))], [false, true]);
  eq('K2b local: the marker in the file, the record, the message names 1 place', [saved.blocks[1].text, (saved.mergeConflicts ?? []).length, dialogs.length - d0, /na 1 místě/.test(dialogs[dialogs.length - 1] ?? '')], ['Petr běží. ⟦druhá verze: Petr spí.⟧', 1, 1, true]);

  // D-065 local: the other image (over 256 kB) can't be stored on the device -> the file isn't written
  {
    const pb = projectNamed('ObrLok', 'X.');
    pb.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: pb.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
    writeFile(pathOf('ObrLok'), JSON.stringify(pb));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf('ObrLok'));
    const dk = JSON.parse(files.get(pathOf('ObrLok'))!) as Project;
    const theirsImg = 'data:image/png;base64,' + 'D'.repeat(300_000);
    dk.beatBoard.beats[0].image = theirsImg;
    const diskText = JSON.stringify(dk);
    writeFile(pathOf('ObrLok'), diskText);
    const mineB = JSON.parse(JSON.stringify(open)) as Project;
    mineB.beatBoard.beats[0].image = 'data:image/png;base64,' + 'M'.repeat(300_000);
    open = mineB;
    const put = db.docs.put.bind(db.docs);
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    store.changed();
    await store.save();
    (db.docs as unknown as { put: unknown }).put = put;
    eq('D-065 local: image not storable -> the file not written, unsaved with the reason', [files.get(pathOf('ObrLok')) === diskText, store.pending, /obrázku/.test(store.error ?? '')], [true, true, true]);
    await store.save();
    const savedL = JSON.parse(files.get(pathOf('ObrLok'))!) as Project;
    const recL = (savedL.mergeConflicts ?? []).find((c) => c.kind === 'image');
    eq('… storage back: merged and saved, the other image on the device', [recL?.onDevice, (await imgRows(recL?.id)).some((x) => x.content === theirsImg), store.pending], [true, true, false]);
    if (recL) await deleteImg(recL.id);
  }

  // D-065 (2026-11-30): with a conflict copy available, the file's version is kept whole and the merge finished
  {
    const pc = projectNamed('ObrKop', 'X.');
    pc.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: pc.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
    writeFile(pathOf('ObrKop'), JSON.stringify(pc));
    let shownC = newProject();
    const copies: { p: Project; why?: string }[] = [];
    let failCopy = false;
    let copyError: string | null = null;
    const qc = new ProjectStore({
      project: () => shownC,
      changed() {},
      setRev(rev) {
        shownC.rev = rev;
      },
      applyMerged(_s, m) {
        shownC = m;
      },
      // Named (#29): the copy is recorded in the file written.
      saveConflictCopy: async (cp, why) => (failCopy ? (copyError ? { error: copyError } : false) : (copies.push({ p: cp, why }), { name: 'ObrKop (konflikt)', content: JSON.stringify(cp) })),
    });
    shownC = normalizeProject(JSON.parse(await qc.openLocal(pathOf('ObrKop'))));
    const dk = JSON.parse(files.get(pathOf('ObrKop'))!) as Project;
    const theirsImg = 'data:image/png;base64,' + 'E'.repeat(300_000);
    dk.beatBoard.beats[0].image = theirsImg;
    writeFile(pathOf('ObrKop'), JSON.stringify(dk));
    const mineC = JSON.parse(JSON.stringify(shownC)) as Project;
    mineC.beatBoard.beats[0].image = 'data:image/png;base64,' + 'F'.repeat(300_000);
    shownC = mineC;
    const put = db.docs.put.bind(db.docs);
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    const dC = dialogs.length;
    qc.changed();
    await qc.save();
    (db.docs as unknown as { put: unknown }).put = put;
    await new Promise((r) => setTimeout(r, 20));
    const noticeC = dialogs.slice(dC).find((d) => d.includes('Sloučení nebylo')) ?? '';
    const savedC = JSON.parse(files.get(pathOf('ObrKop'))!) as Project;
    eq('D-065 local, image not storable: the file\'s version kept as a conflict copy (with the image), merge saved', [copies.length, copies[0]?.p.beatBoard.beats[0].image === theirsImg, /obrázku/.test(copies[0]?.why ?? ''), savedC.beatBoard.beats[0].image === mineC.beatBoard.beats[0].image, (savedC.mergeConflicts ?? []).some((c) => c.kind === 'image'), qc.pending], [1, true, true, true, true, false]);
    eq('… the message doesn\'t claim the image is on this device; the base = the written file', [!!noticeC && !/jen v tomto zařízení/.test(noticeC), (await getDoc(`base:local:${pathOf('ObrKop')}`))?.content === files.get(pathOf('ObrKop'))], [true, true]);
    // Saved again with another change: no merge, no new copy
    shownC = { ...shownC, blocks: shownC.blocks.map((b, i) => (i === 1 ? { ...b, text: 'Y.' } : b)) };
    qc.changed();
    await qc.save();
    eq('… saved again: no new copy, the change written', [copies.length, (JSON.parse(files.get(pathOf('ObrKop'))!) as Project).blocks[1].text], [1, 'Y.']);
    const copyRecs = (c: string | undefined) => ((JSON.parse(c ?? '{"blocks":[]}') as Project).mergeConflicts ?? []).filter((x) => x.kind === 'copy');
    eq('#29: the image copy recorded once in the file (src file), in the open project, kept by the next save', [(savedC.mergeConflicts ?? []).filter((x) => x.kind === 'copy').map((x) => x.copy), copyRecs(files.get(pathOf('ObrKop'))).length, (shownC.mergeConflicts ?? []).filter((x) => x.kind === 'copy').length], [[{ file: 'ObrKop (konflikt)', src: 'file' }], 1, 1]);
    // The copy can't be saved either: nothing written, the base unchanged, unsaved with the reason
    const dk2 = JSON.parse(files.get(pathOf('ObrKop'))!) as Project;
    dk2.beatBoard.beats[0].image = 'data:image/png;base64,' + 'G'.repeat(300_000);
    const disk2 = JSON.stringify(dk2);
    writeFile(pathOf('ObrKop'), disk2);
    const base2 = (await getDoc(`base:local:${pathOf('ObrKop')}`))?.content;
    shownC = { ...shownC, beatBoard: { ...shownC.beatBoard, beats: shownC.beatBoard.beats.map((x) => ({ ...x, image: 'data:image/png;base64,' + 'H'.repeat(300_000) })) } };
    failCopy = true;
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    qc.changed();
    await qc.save();
    (db.docs as unknown as { put: unknown }).put = put;
    failCopy = false;
    eq('… the copy fails too: the file and the base unchanged, unsaved with the reason', [files.get(pathOf('ObrKop')) === disk2, (await getDoc(`base:local:${pathOf('ObrKop')}`))?.content === base2, qc.pending, /obrázku/.test(qc.error ?? '')], [true, true, true, true]);
    // #118: the copy keeps failing with a reason – said ONCE, not with every retry; again only after a copy was kept.
    const copyMsgs = (from: number) => dialogs.slice(from).filter((d) => d.includes('Konfliktní kopii se nepodařilo uložit') && d.includes('disk je plný (test)')).length;
    const failingSave = async () => {
      (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
      qc.changed();
      const ok = await qc.save();
      (db.docs as unknown as { put: unknown }).put = put;
      await wait(10);
      return ok;
    };
    failCopy = true;
    copyError = 'disk je plný (test)';
    const dF = dialogs.length;
    const tries = [await failingSave(), await failingSave(), await failingSave()];
    eq('#118: a copy failing on every retry -> not saved, told once with the reason', [tries, copyMsgs(dF), files.get(pathOf('ObrKop')) === disk2], [[false, false, false], 1, true]);
    failCopy = false;
    copyError = null;
    await failingSave(); // kept now: the merge finishes
    failCopy = true;
    copyError = 'disk je plný (test)';
    const dk3 = JSON.parse(files.get(pathOf('ObrKop'))!) as Project;
    dk3.beatBoard.beats[0].image = 'data:image/png;base64,' + 'J'.repeat(300_000);
    writeFile(pathOf('ObrKop'), JSON.stringify(dk3));
    shownC = { ...shownC, beatBoard: { ...shownC.beatBoard, beats: shownC.beatBoard.beats.map((x) => ({ ...x, image: 'data:image/png;base64,' + 'K'.repeat(300_000) })) } };
    const dG = dialogs.length;
    await failingSave();
    eq('#118: … after a kept copy a new failure is told again', copyMsgs(dG), 1);
    failCopy = false;
    copyError = null;
    new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
  }

  const bb = projectNamed('Obrazek', 'X.');
  bb.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: bb.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
  const mine = JSON.parse(JSON.stringify(bb)) as Project;
  const theirs = JSON.parse(JSON.stringify(bb)) as Project;
  mine.beatBoard.beats[0].image = 'data:image/png;base64,' + 'A'.repeat(300_000);
  theirs.beatBoard.beats[0].image = 'data:image/png;base64,' + 'B'.repeat(300_000);
  await putDoc({ key: 'base:drive:uT:dImg', content: JSON.stringify(bb), version: '1' });
  let up = '';
  await deliverDriveSnapshot('dImg', JSON.stringify(mine), { version: async () => '2', read: async () => JSON.stringify(theirs), upload: async (_i: string, c: string) => ((up = c), { version: '3' }) });
  const rec = ((JSON.parse(up) as Project).mergeConflicts ?? []).find((c) => c.kind === 'image');
  eq('K2b Drive: the other image (over 256 kB) kept on the device, the record says so', [rec?.onDevice, (await imgRows(rec?.id)).some((x) => x.content === theirs.beatBoard.beats[0].image)], [true, true]);
  // #35: the row says where and which version it may replace; the project's account (Drive).
  const imgInfo = (await imgRows(rec?.id))[0]?.info as { place?: unknown; keptHash?: string; uid?: string; loc?: string } | undefined;
  eq('#35 Drive image row: place, my version\'s hash, account, project', [imgInfo?.place, imgInfo?.keptHash === valueHash(mine.beatBoard.beats[0].image!), imgInfo?.uid, imgInfo?.loc], [{ col: 'beats', item: 'k1', field: 'image' }, true, 'uT', 'drive:dImg']);
  await syncQueue.discard('drive-save', 'dImg');
  // The next case stores the same version: it must not be found here already.
  if (rec) await deleteImg(rec.id);

  // D-065: the image can't be stored on the device -> nothing uploaded, the merge isn't finished
  await putDoc({ key: 'base:drive:uT:dImg2', content: JSON.stringify(bb), version: '1' });
  const put = db.docs.put.bind(db.docs);
  (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
  let up2 = '';
  let failed = '';
  try {
    await deliverDriveSnapshot('dImg2', JSON.stringify(mine), { version: async () => '2', read: async () => JSON.stringify(theirs), upload: async (_i: string, c: string) => ((up2 = c), { version: '3' }) });
  } catch (e) {
    failed = String((e as Error).message);
  }
  (db.docs as unknown as { put: unknown }).put = put;
  eq('D-065 Drive: image not storable -> the merge fails (tried again), nothing uploaded, the base unchanged', [failed.includes('obrázku'), up2, (await getDoc('base:drive:uT:dImg2'))?.version], [true, '', '1']);
  await syncQueue.discard('drive-save', 'dImg2');
  await deleteDocs('base:drive:uT:dImg2');
}

// K2c: more conflicts than records on Drive – the version on Drive kept whole as a copy first
{
  const many = projectNamed('Mnoho', 'X.');
  many.blocks = Array.from({ length: 230 }, (_v, i) => ({ id: `c${i}`, type: 'character' as const, text: `JMÉNO${i}` }));
  const mine = JSON.parse(JSON.stringify(many)) as Project;
  const theirs = JSON.parse(JSON.stringify(many)) as Project;
  mine.blocks.forEach((b, i) => (b.text = `LEVÁ${i}`));
  theirs.blocks.forEach((b, i) => (b.text = `PRAVÁ${i}`));
  await putDoc({ key: 'base:drive:uT:dOv', content: JSON.stringify(many), version: '1' });
  const copied: string[] = [];
  let up = '';
  await deliverDriveSnapshot('dOv', JSON.stringify(mine), {
    version: async () => '2',
    read: async () => JSON.stringify(theirs),
    upload: async (_i: string, c: string) => ((up = c), { version: '3' }),
    copy: async (_n: string, c: string) => void copied.push(c),
  });
  eq('K2c Drive overflow: the other version copied whole once, the summary and the copy in the list', [copied.length, (JSON.parse(copied[0] ?? '{"blocks":[]}') as Project).blocks[0]?.text, ((JSON.parse(up) as Project).mergeConflicts ?? []).some((c) => c.kind === 'summary'), ((JSON.parse(up) as Project).mergeConflicts ?? []).some((c) => c.kind === 'copy')], [1, 'PRAVÁ0', true, true]);
  await syncQueue.discard('drive-save', 'dOv');
}

{
  // D-065: an image that can't be stored on the device fails the merge (tried again) – never silently lost
  const put = db.docs.put.bind(db.docs);
  (db.docs as unknown as { put: unknown }).put = () => Promise.reject(new Error('QuotaExceededError'));
  let err = '';
  try {
    await storeDeviceOnly({ found: [], total: 1, deviceOnly: [{ id: 'mctestfull1', value: 'data:image/png;base64,AAAA', place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }], overflow: false } as never);
  } catch (e) {
    err = String((e as Error).message);
  }
  (db.docs as unknown as { put: unknown }).put = put;
  eq('device storage full: storing the other image fails loudly', [err.includes('obrázku'), (await imgRows('mctestfull1')).length], [true, 0]);
  await storeDeviceOnly({ found: [], total: 1, deviceOnly: [{ id: 'mctestok1', value: 'img', place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }], overflow: false } as never, { loc: 'local:C:/x.json', title: 'X' });
  eq('… storage available: stored under the record and the value\'s hash', (await imgRows('mctestok1')).map((x) => [x.key, x.content]), [[`cimg:mctestok1:${valueHash('img')}`, 'img']]);
  await deleteImg('mctestok1');
}
{
  // A merge whose only conflict kept this side's version (a scene heading): still reported (D-064)
  const bv = projectNamed('Hodnota', 'X.');
  bv.blocks.unshift({ id: 'hv1', type: 'scene', text: 'INT. A - DEN' });
  const mineV = JSON.parse(JSON.stringify(bv)) as Project;
  mineV.blocks[0].text = 'INT. B - DEN';
  const remoteV = JSON.parse(JSON.stringify(bv)) as Project;
  remoteV.blocks[0].text = 'INT. C - DEN';
  let shownV = mineV;
  const notices: string[] = [];
  let verV = '2';
  let onDriveV = JSON.stringify(remoteV);
  const ioV = { version: async () => verV, read: async () => onDriveV, upload: async (_i: string, c: string) => ((onDriveV = c), (verV = String(Number(verV) + 1)), { version: verV }) };
  const qv = new ProjectStore({ project: () => shownV, changed() {}, setRev(rev) { shownV.rev = rev; }, applyMerged(_s, m) { shownV = m; }, mergeNotice: (t) => void notices.push(t) }, ioV);
  qv.set({ kind: 'drive', fileId: 'dV', folderId: null }, 'Hodnota');
  connectivity.report(true);
  await putDoc({ key: 'base:drive:uT:dV', content: JSON.stringify(bv), version: '1' });
  const { setAuthor } = await import('../src/identity');
  setAuthor('Jana');
  await syncQueue.enqueue('drive-save', 'dV', JSON.stringify(mineV), true);
  for (let i = 0; i < 5 && (await outbox('dV')).length; i++) await syncQueue.flush();
  setAuthor('');
  eq('Drive: a value conflict (mine kept everywhere) is reported, the record added', [notices.length, /na 1 místě/.test(notices[0] ?? ''), shownV.blocks[0].text, (shownV.mergeConflicts ?? []).length], [1, true, 'INT. B - DEN', 1]);
  eq('K5: the record names who merged (the author on this device)', shownV.mergeConflicts?.[0]?.by, 'Jana');
  connectivity.report(false);
  await syncQueue.discard('drive-save', 'dV');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

// ==================================================================== #29: a conflict copy another device made is told, once
{
  /** The device starts keeping known copies at `since` (as after an update) – nothing known yet. */
  const resetSeen = (since = '2000-01-01T00:00:00.000Z') => putDoc({ key: 'cseen', content: JSON.stringify({ since, ids: [] }) });
  const mk = (blocks: [string, string][]) => {
    const p = newProject(blocks.map(([id, text]) => ({ id, type: 'action' as const, text })));
    p.meta.title = 'Film';
    return p;
  };
  const V1 = mk([['c1', 'Společný začátek.'], ['c2', 'Druhý blok.'], ['c3', 'Třetí blok.']]);
  // What device A uploaded with no base: its own version + the record of the copy it made of V1.
  const fromA = mk([['c1', 'Společný začátek.'], ['ca', 'Nový blok od A.']]);
  fromA.mergeConflicts = [{ id: 'mccopya29', state: 'open', kind: 'copy', copy: { file: 'Film (konflikt 1)', src: 'drive' }, at: new Date().toISOString() }];
  let shownC = mk([]);
  const noticesC: [string, number][] = [];
  let verC = '2';
  let onDriveC = JSON.stringify(fromA);
  const ioC = { version: async () => verC, read: async () => onDriveC, upload: async (_i: string, c: string) => ((onDriveC = c), (verC = String(Number(verC) + 1)), { version: verC }) };
  const qc = new ProjectStore({ project: () => shownC, changed() {}, setRev(rev) { shownC.rev = rev; }, applyMerged(_s, m) { shownC = m; }, mergeNotice: (t, n) => void noticesC.push([t, n]) }, ioC);
  qc.set({ kind: 'drive', fileId: 'd29', folderId: null }, 'Film');
  const deliver = async (snap: Project) => {
    shownC = snap;
    connectivity.report(true);
    await syncQueue.enqueue('drive-save', 'd29', JSON.stringify(snap), true);
    for (let i = 0; i < 5 && (await outbox('d29')).length; i++) await syncQueue.flush();
    await wait(0);
    await wait(0);
    connectivity.report(false);
  };
  const copiesIn = (c: string) => ((JSON.parse(c) as Project).mergeConflicts ?? []).filter((x) => x.kind === 'copy').length;

  // B2: device B only added a block; what A's version lacks is gone here – only in A's copy
  await resetSeen();
  await putDoc({ key: 'base:drive:uT:d29', content: JSON.stringify(V1), version: '1' });
  await deliver(mk([['c1', 'Společný začátek.'], ['c2', 'Druhý blok.'], ['c3', 'Třetí blok.'], ['cb', 'Nový blok od B.']]));
  const up1 = JSON.parse(onDriveC) as Project;
  eq('#29 B2: merged as before – A\'s version + B\'s new block; the copy record once', [up1.blocks.map((b) => b.id), copiesIn(onDriveC)], [['c1', 'ca', 'cb'], 1]);
  eq('#29 B2: one message naming the copy, never "both merged / nothing lost"; the bar stays (count > 0)', [noticesC.length, /„Film \(konflikt 1\)“/.test(noticesC[0]?.[0] ?? ''), /Google Disku vedle projektu/.test(noticesC[0]?.[0] ?? ''), /Obě verze byly sloučeny|nic se neztratilo/i.test(noticesC[0]?.[0] ?? ''), (noticesC[0]?.[1] ?? 0) > 0], [1, true, true, false, true]);

  // Told once: a later merge (Drive changed again) doesn't name it again; opening it doesn't either
  const later = JSON.parse(onDriveC) as Project;
  later.blocks.push({ id: 'cz', type: 'action', text: 'Ještě jiné zařízení.' });
  onDriveC = JSON.stringify(later);
  verC = String(Number(verC) + 1);
  const mine2 = JSON.parse(JSON.stringify(shownC)) as Project;
  mine2.blocks.push({ id: 'cy', type: 'action', text: 'Další od B.' });
  await deliver(mine2);
  eq('#29: a later merge doesn\'t name the copy again', [noticesC.length, /konflikt 1/.test(noticesC[1]?.[0] ?? '')], [2, false]);
  await qc.announceCopies(shownC);
  eq('#29: … opening the project doesn\'t either', noticesC.length, 2);

  // B1: B edited a block A's version lacks: it stays deleted, the message says so (not "yours kept")
  noticesC.length = 0;
  await resetSeen();
  onDriveC = JSON.stringify(fromA);
  verC = '20';
  await putDoc({ key: 'base:drive:uT:d29', content: JSON.stringify(V1), version: '1' });
  await deliver(mk([['c1', 'Společný začátek.'], ['c2', 'Druhý blok, upravený na B.'], ['c3', 'Třetí blok.']]));
  const t1 = noticesC[0]?.[0] ?? '';
  const up2 = JSON.parse(onDriveC) as Project;
  eq('#29 B1: the edited block stays deleted, its text in a record', [up2.blocks.some((b) => b.id === 'c2'), (up2.mergeConflicts ?? []).some((c) => c.other === 'Druhý blok, upravený na B.')], [false, true]);
  eq('#29 B1: the message: deleted by the other version, the copy named, no "yours kept", no marker', [noticesC.length, /druhá verze smazala/.test(t1), /konflikt 1/.test(t1), /zůstala vaše verze/.test(t1), /⟦/.test(t1)], [1, true, true, false, false]);

  // Only the record arrives and nothing here changed: quiet (the badge shows it), not told later on opening
  noticesC.length = 0;
  await resetSeen();
  const sameAsB = mk([['c1', 'Společný začátek.']]);
  const withRec = JSON.parse(JSON.stringify(sameAsB)) as Project;
  withRec.mergeConflicts = [{ id: 'mccopyq29', state: 'resolved', kind: 'copy', copy: { file: 'Tichá kopie', src: 'drive' }, at: new Date().toISOString() }];
  onDriveC = JSON.stringify(withRec);
  verC = '40';
  await putDoc({ key: 'base:drive:uT:d29', content: JSON.stringify(sameAsB), version: '1' });
  const bSame = JSON.parse(JSON.stringify(sameAsB)) as Project;
  bSame.meta.title = 'Film 2';
  await deliver(bSame);
  eq('#29: only a copy record joined (nothing of this device gone): no message', noticesC.length, 0);
  await qc.announceCopies(shownC);
  eq('#29: … and not on opening either (known now)', noticesC.length, 0);

  // Opening a project with a copy another device made (taken over without a merge shown here): told once
  await resetSeen();
  const opened = mk([['c1', 'X.']]);
  opened.mergeConflicts = [
    { id: 'mccopyo29', state: 'resolved', kind: 'copy', copy: { file: 'Otevřená kopie', src: 'shared' }, at: new Date().toISOString() },
    { id: 'mcvalo29', state: 'open', kind: 'value', place: { col: 'blocks', item: 'c1', field: 'type' }, kept: '"a"', other: '"b"' },
    { id: 'mcgone29', state: 'gone' },
  ];
  await qc.announceCopies(opened);
  await qc.announceCopies(opened);
  eq('#29 open: a copy this device doesn\'t know is told once (resolved too), where it is (a device copy)', [noticesC.length, /„Otevřená kopie“/.test(noticesC[0]?.[0] ?? ''), /v zařízení/.test(noticesC[0]?.[0] ?? ''), noticesC[0]?.[1]], [1, true, true, 1]);
  // Records older than the device started keeping them (before the update): never told late
  noticesC.length = 0;
  await resetSeen(new Date().toISOString());
  const old = mk([['c1', 'X.']]);
  old.mergeConflicts = [{ id: 'mccopyold29', state: 'open', kind: 'copy', copy: { file: 'Stará', src: 'drive' }, at: new Date(Date.now() - 60_000).toISOString() }];
  await qc.announceCopies(old);
  eq('#29 open: a copy from before the device kept them: not told', noticesC.length, 0);
  // No record of known copies yet (first start of this version): started now, the old copy not told
  await deleteDocs('cseen');
  await qc.announceCopies(old);
  eq('#29 open: first start – started now, nothing told', [noticesC.length, !!(await getDoc('cseen'))], [0, true]);
  // Started at the app's start: a copy another device makes later is told on the first opening that has it
  await deleteDocs('cseen');
  const { startCopyLog } = await import('../src/store');
  await startCopyLog();
  await wait(5);
  const fresh = mk([['c1', 'X.']]);
  fresh.mergeConflicts = [{ id: 'mccopyfresh29', state: 'open', kind: 'copy', copy: { file: 'Čerstvá', src: 'drive' }, at: new Date().toISOString() }];
  await qc.announceCopies(fresh);
  eq('#29 open: started at the start of the app – a later copy is told on the first opening', [noticesC.length, /„Čerstvá“/.test(noticesC[0]?.[0] ?? '')], [1, true]);
  // Another project opened while reading the known copies: not told, not marked known
  noticesC.length = 0;
  await resetSeen();
  const getRow2 = db.docs.get.bind(db.docs);
  (db.docs as unknown as { get: unknown }).get = async (k: unknown) => {
    const r = await getRow2(k as never);
    if (k === 'cseen') qc.set({ kind: 'drive', fileId: 'd29other', folderId: null }, 'Jiný');
    return r;
  };
  const pending = qc.announceCopies(opened);
  await pending;
  (db.docs as unknown as { get: unknown }).get = getRow2;
  const ids2 = (JSON.parse((await getDoc('cseen'))?.content ?? '{}') as { ids?: string[] }).ids ?? [];
  eq('#29 open: switched meanwhile – not told, still unknown (told when opened again)', [noticesC.length, ids2.includes('mccopyo29')], [0, false]);
  qc.set({ kind: 'drive', fileId: 'd29', folderId: null }, 'Film');
  // A merge bringing a copy this device already knows (told on opening before): not named again
  noticesC.length = 0;
  await putDoc({ key: 'cseen', content: JSON.stringify({ since: '2000-01-01T00:00:00.000Z', ids: ['mccopya29'] }) });
  onDriveC = JSON.stringify(fromA);
  verC = '60';
  await putDoc({ key: 'base:drive:uT:d29', content: JSON.stringify(V1), version: '1' });
  await deliver(mk([['c1', 'Společný začátek.'], ['c2', 'Druhý blok.'], ['c3', 'Třetí blok.'], ['cb', 'Nový blok od B.']]));
  eq('#29: a copy this device knows is not named by a merge, and "nothing lost" is not said', [noticesC.length, /konflikt 1/.test(noticesC[0]?.[0] ?? ''), /Obě verze byly sloučeny\./.test(noticesC[0]?.[0] ?? ''), /nic se neztratilo/.test(noticesC[0]?.[0] ?? '')], [1, false, true, false]);
  // The known copies can't be read (storage unusable): a merge still names the copy (never hidden), opening tells nothing (never repeated)
  noticesC.length = 0;
  const getRow = db.docs.get.bind(db.docs);
  (db.docs as unknown as { get: unknown }).get = (k: unknown) => (k === 'cseen' ? Promise.reject(new Error('nedostupné')) : getRow(k as never));
  onDriveC = JSON.stringify(fromA);
  verC = '70';
  await putDoc({ key: 'base:drive:uT:d29', content: JSON.stringify(V1), version: '1' });
  await deliver(mk([['c1', 'Společný začátek.'], ['c2', 'Druhý blok.'], ['c3', 'Třetí blok.'], ['cb', 'Nový blok od B.']]));
  await qc.announceCopies(opened);
  (db.docs as unknown as { get: unknown }).get = getRow;
  eq('#29: storage unusable – the merge names the copy, opening tells nothing', [noticesC.length, /konflikt 1/.test(noticesC[0]?.[0] ?? '')], [1, true]);
  // A memory project (sample): nothing told
  noticesC.length = 0;
  await resetSeen();
  qc.set({ kind: 'memory' }, 'Ukázka');
  await qc.announceCopies(opened);
  eq('#29 open: not for a project with no location', noticesC.length, 0);
  await syncQueue.discard('drive-save', 'd29');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

// #29: device A (no base) makes the copy itself – told by its own dialog only, never again as "another device's"
{
  await putDoc({ key: 'cseen', content: JSON.stringify({ since: '2000-01-01T00:00:00.000Z', ids: [] }) });
  const remoteA = JSON.stringify(projectNamed('Sam', 'Na Disku.'));
  const mineA = projectNamed('Sam', 'Moje bez báze.');
  let shownA = mineA;
  const noticesA: string[] = [];
  let verA = '2';
  let onDriveA = remoteA;
  const madeA: string[] = [];
  const ioA = {
    version: async () => verA,
    read: async () => onDriveA,
    upload: async (_i: string, c: string) => ((onDriveA = c), (verA = String(Number(verA) + 1)), { version: verA }),
    copy: async (name: string) => (madeA.push(name), { name }),
  };
  const qa = new ProjectStore({ project: () => shownA, changed() {}, setRev(rev) { shownA.rev = rev; }, applyMerged(_s, m) { shownA = m; }, mergeNotice: (t) => void noticesA.push(t) }, ioA);
  qa.set({ kind: 'drive', fileId: 'd29a', folderId: null }, 'Sam');
  const d0 = dialogs.length;
  connectivity.report(true);
  await syncQueue.enqueue('drive-save', 'd29a', JSON.stringify(mineA), true);
  for (let i = 0; i < 5 && (await outbox('d29a')).length; i++) await syncQueue.flush();
  await wait(0);
  connectivity.report(false);
  await qa.announceCopies(normalizeProject(JSON.parse(onDriveA)));
  eq('#29 A: the copy made, its record uploaded; one dialog, no bar, not told again on opening', [madeA.length, ((JSON.parse(onDriveA) as Project).mergeConflicts ?? []).filter((c) => c.kind === 'copy').length, dialogs.length - d0, noticesA.length], [1, 1, 1, 0]);
  await syncQueue.discard('drive-save', 'd29a');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

{
  // F6b: what this device writes to Drive is recorded (queued save, delivered upload) and the host told;
  // an opened file is what the location holds
  const { workPrint: wpD } = await import('../src/cloud/ownersync');
  const pr = projectNamed('Zapis', 'X.');
  pr.share = { pid: 'pZapis', owner: 'u1' };
  let shownW = pr;
  const written: [string, string][] = [];
  let onDrive = JSON.stringify(pr);
  let ver = '1';
  const ioW = {
    version: async () => ver,
    read: async () => onDrive,
    upload: async (_i: string, c: string) => ((onDrive = c), (ver = String(Number(ver) + 1)), { version: ver }),
    open: async () => ({ file: { name: 'Zapis.aidraft.json', modifiedTime: new Date().toISOString(), version: ver }, content: onDrive, folderId: 'f' }),
  };
  const qw = new ProjectStore({ project: () => shownW, changed() {}, setRev(rev) { shownW.rev = rev; }, applyMerged(_s, m) { shownW = m; }, fileWritten: (loc, c) => void written.push([loc, c]) }, ioW);
  connectivity.report(false);
  const opened = await qw.openDrive('dW1');
  eq('F6b: an opened Drive file is the location\'s known content', [qw.locKey, qw.currentFile()?.content === opened], ['drive:dW1', true]);
  shownW = { ...normalizeProject(JSON.parse(opened)), blocks: [...pr.blocks, { id: 'w2', type: 'action', text: 'Nové.' }] };
  qw.changed();
  await qw.save();
  await new Promise((r) => setTimeout(r, 20));
  eq('F6b: a queued Drive save -> host told, recorded as written', [written.length, written[0]?.[0], (await getDoc('wrote:drive:dW1'))?.content === wpD(normalizeProject(JSON.parse(written[0]?.[1] ?? '{}'))), qw.currentFile()?.content === written[0]?.[1]], [1, 'drive:dW1', true, true]);
  // Delivered with a merge (Drive changed meanwhile): what was uploaded is what is recorded
  const theirs = normalizeProject(JSON.parse(onDrive));
  theirs.meta.title = 'Změněno jinde';
  onDrive = JSON.stringify(theirs);
  ver = '5';
  // Another project open meanwhile: only the delivery itself can record what reached Drive
  qw.set({ kind: 'memory' }, 'Nic');
  eq('F6b: another location -> nothing known of it', qw.currentFile(), null);
  connectivity.report(true);
  for (let i = 0; i < 5 && (await outbox('dW1')).length; i++) await syncQueue.flush();
  connectivity.report(false);
  eq('F6b: a delivered (merged) upload is what is recorded as written', [(await getDoc('wrote:drive:dW1'))?.content === wpD(normalizeProject(JSON.parse(onDrive))), JSON.parse(onDrive).meta.title], [true, 'Změněno jinde']);
  await syncQueue.discard('drive-save', 'dW1');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

{
  // F8: an opening overtaken by a newer one binds nothing – the newer one's location stays
  writeFile(pathOf('F8a'), JSON.stringify(projectNamed('F8a', 'A.')));
  writeFile(pathOf('F8b'), JSON.stringify(projectNamed('F8b', 'B.')));
  store.set({ kind: 'memory' }, 'Bez názvu');
  let gen = 0;
  const begin = () => {
    const g = ++gen;
    return () => g === gen;
  };
  const stillA = begin();
  const a = store.openLocal(pathOf('F8a'), stillA);
  const stillB = begin(); // B clicked while A is being read
  const b = store.openLocal(pathOf('F8b'), stillB);
  let errA: unknown = null;
  await a.catch((e) => (errA = e));
  await b;
  eq('F8: A overtaken by B -> A binds nothing (StaleOpen), the store is bound to B', [errA instanceof StaleOpen, where()], [true, 'F8b.aidraft.json']);
  // The same the other way round: B finishes first, A (older) finishes later – still B
  const stillA2 = begin();
  const a2 = new Promise((r) => setTimeout(r, 5)).then(() => store.openLocal(pathOf('F8a'), stillA2));
  const stillB2 = begin();
  await store.openLocal(pathOf('F8b'), stillB2);
  let errA2: unknown = null;
  await a2.catch((e) => (errA2 = e));
  eq('F8: the older opening finishing last binds nothing either', [errA2 instanceof StaleOpen, where()], [true, 'F8b.aidraft.json']);
  // Drive: overtaken -> nothing bound
  const qd = new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }, {
    open: async () => ({ file: { name: 'Disk.aidraft.json', modifiedTime: new Date().toISOString(), version: '1' }, content: JSON.stringify(projectNamed('Disk', 'D.')), folderId: 'f' }),
  } as never);
  let errD: unknown = null;
  await qd.openDrive('dF8', '', () => false).catch((e) => (errD = e));
  eq('F8: Drive opening overtaken -> nothing bound', [errD instanceof StaleOpen, qd.loc.kind], [true, 'memory']);
  // Offline Drive opening overtaken: nothing bound either
  await putDoc({ key: 'cache:drive:uT:dF8off', content: JSON.stringify(projectNamed('Off', 'O.')) });
  const qo = new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }, { open: async () => { throw new Error('offline'); } } as never);
  let errO: unknown = null;
  await qo.openDrive('dF8off', 'Off', () => false).catch((e) => (errO = e));
  eq('F8: offline Drive opening overtaken -> nothing bound', [errO instanceof StaleOpen, qo.loc.kind], [true, 'memory']);
  // createLocal overtaken after writing: the folder has the project taken at the start, nothing bound,
  // the next save goes to the location bound now
  store.set({ kind: 'memory' }, 'Bez názvu');
  await openFromPath(pathOf('F8b'));
  const bContent = files.get(pathOf('F8b'));
  open = projectNamed('Nový', 'Nový obsah.');
  let errC: unknown = null;
  await store.createLocal('F8novy', undefined, () => false).catch((e) => (errC = e));
  eq('F8: createLocal overtaken -> StaleOpen, still bound to B, B unchanged', [errC instanceof StaleOpen, where(), files.get(pathOf('F8b')) === bContent], [true, 'F8b.aidraft.json', true]);
  eq('F8: … overtaken before writing -> no folder written', files.has(pathOf('F8novy')), false);
  // Overtaken while writing: the folder has the project taken at the start, nothing bound
  let calls = 0;
  let errC2: unknown = null;
  await store.createLocal('F8pozde', undefined, () => calls++ === 0).catch((e) => (errC2 = e));
  eq('F8: createLocal overtaken while writing -> written with its own project, not bound', [errC2 instanceof StaleOpen, where(), (JSON.parse(files.get(pathOf('F8pozde')) ?? '{}') as Project).blocks?.[1]?.text], [true, 'F8b.aidraft.json', 'Nový obsah.']);
  await deleteDocs('cache:drive:uT:dF8off');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

// ==================================================================== F9 (#26, D-070): two windows, one local file
// Each window (instance of the store) merges against its OWN base – the device's base row is shared
// by all windows and must never make a window take another window's write for its own.
{
  let shownB: Project = newProject();
  let mergesB = 0;
  const storeB = new ProjectStore({
    project: () => shownB,
    changed() {},
    setRev(rev) {
      shownB.rev = rev;
    },
    applyMerged(_s, merged) {
      mergesB++;
      shownB = merged;
    },
  });
  const read = (name: string) => JSON.parse(files.get(pathOf(name))!) as Project;
  const count = (p: Project, text: string) => p.blocks.filter((b) => b.text === text).length;
  const editB = (text: string) => {
    shownB = { ...shownB, blocks: [...shownB.blocks, { id: `w${++clock}`, type: 'action', text }] };
    storeB.changed();
    return storeB.save();
  };
  /** Both windows open the same file (as a new tab / a second start restores the last project). */
  async function bothOpen(name: string) {
    failWrites.clear();
    writeFile(pathOf(name), JSON.stringify(projectNamed(name, 'Základ.')));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf(name));
    storeB.set({ kind: 'memory' }, 'Bez názvu');
    shownB = normalizeProject(JSON.parse(await storeB.openLocal(pathOf(name))));
  }

  // W1: A saves, then B (opened before A's save) saves – A's change stays in the file
  await bothOpen('Okna');
  await userEdits('Úprava okna A.');
  const d0 = dialogs.length;
  eq('F9 W1: window B saves', await editB('Úprava okna B.'), true);
  const w1 = read('Okna');
  eq('F9 W1: the file has both windows\' changes, each once', [count(w1, 'Úprava okna A.'), count(w1, 'Úprava okna B.')], [1, 1]);
  eq('F9 W1: window B merged (shows A\'s change) and said so', [count(shownB, 'Úprava okna A.'), dialogs.length - d0], [1, 1]);
  // W2: and back – A (which hasn't seen B's change) saves again: B's change stays
  await userEdits('Druhá úprava okna A.');
  const w2 = read('Okna');
  eq('F9 W2: A saves again – everything in the file exactly once', [count(w2, 'Úprava okna A.'), count(w2, 'Úprava okna B.'), count(w2, 'Druhá úprava okna A.')], [1, 1, 1]);
  eq('F9 W2: A shows B\'s change', count(open, 'Úprava okna B.'), 1);
  // … each window now knows the file: saving again merges nothing and says nothing
  const d1 = dialogs.length;
  await editB('Třetí úprava B.');
  await userEdits('Třetí úprava A.');
  const w2b = read('Okna');
  eq('F9 W2: windows taking turns – all changes once, a merge each time the other window wrote', [count(w2b, 'Úprava okna B.'), count(w2b, 'Třetí úprava B.'), count(w2b, 'Třetí úprava A.'), dialogs.length - d1], [1, 1, 1, 2]);
  const d2 = dialogs.length;
  await userEdits('Čtvrtá úprava A.');
  eq('F9 W2: the same window again – no merge, no message', dialogs.length - d2, 0);

  // W3: a coarse file system – the other window's write keeps the mtime: the device's base tells
  await bothOpen('Hrube');
  freezeMtime = true;
  await userEdits('Hrubé A.');
  await editB('Hrubé B.');
  freezeMtime = false;
  const w3 = read('Hrube');
  eq('F9 W3: same mtime after the other window\'s write – merged, both changes once', [count(w3, 'Hrubé A.'), count(w3, 'Hrubé B.')], [1, 1]);

  // W4: K0 with two windows – B merges A's write but writing fails; the retry merges nothing twice,
  // and a further write of A in between is merged too
  await bothOpen('Kokna');
  await userEdits('K0 A.');
  failWrites.add(pathOf('Kokna'));
  eq('F9 W4: B merged, writing fails – not saved, the file is A\'s', [await editB('K0 B.'), storeB.pending, count(read('Kokna'), 'K0 B.'), count(shownB, 'K0 A.')], [false, true, 0, 1]);
  failWrites.clear();
  storeB.changed();
  await storeB.save();
  const w4 = read('Kokna');
  eq('F9 W4: the retry writes the merged project – each change once', [storeB.pending, count(w4, 'K0 A.'), count(w4, 'K0 B.')], [false, 1, 1]);
  failWrites.add(pathOf('Kokna'));
  await userEdits('K0 A2.'); // A merges B's write, its own write fails
  failWrites.clear();
  await editB('K0 B2.'); // B writes meanwhile
  store.changed();
  await store.save(); // A's retry: B's newer write merged in, nothing doubled
  const w4b = read('Kokna');
  eq('F9 W4: failed write of A, B writes meanwhile, A retries – everything exactly once', ['K0 A.', 'K0 B.', 'K0 A2.', 'K0 B2.'].map((t) => count(w4b, t)), [1, 1, 1, 1]);

  // W5: a failed opening in B returns to its file – with its own base (A's later write is merged)
  await bothOpen('Navrat');
  writeFile(pathOf('Vadny'), CORRUPT);
  {
    const o = { project: shownB, store: storeB.snapshot() };
    try {
      shownB = normalizeProject(JSON.parse(await storeB.openLocal(pathOf('Vadny'))));
    } catch {
      storeB.restoreAfterFailedOpen(o.store, shownB !== o.project);
    }
  }
  await userEdits('Návrat A.');
  await editB('Návrat B.');
  const w5 = read('Navrat');
  eq('F9 W5: after a failed opening B is back on its file and merges A\'s write', [storeB.loc.kind === 'local' && storeB.loc.file, count(w5, 'Návrat A.'), count(w5, 'Návrat B.')], ['Navrat.aidraft.json', 1, 1]);

  // W6: rename – the window's base follows the file (no merge of its own content, another write is merged)
  await bothOpen('Prejmenovat');
  await store.rename('Prejmenovano');
  const d6 = dialogs.length;
  await userEdits('Po přejmenování.');
  eq('F9 W6: renamed, saved – written to the new file without a merge', [count(read('Prejmenovano'), 'Po přejmenování.'), dialogs.length - d6, files.has(pathOf('Prejmenovat'))], [1, 0, false]);
  const other6 = read('Prejmenovano');
  other6.blocks.push({ id: 'r6', type: 'action', text: 'Z druhého zařízení.' });
  writeFile(pathOf('Prejmenovano'), JSON.stringify(other6));
  await userEdits('Další po přejmenování.');
  const w6 = read('Prejmenovano');
  eq('F9 W6: … a later change of the renamed file is merged', [count(w6, 'Z druhého zařízení.'), count(w6, 'Další po přejmenování.'), count(w6, 'Po přejmenování.')], [1, 1, 1]);

  // W7: no base of its own (start from the backup: bound without reading the file) – the device's base, as before
  writeFile(pathOf('Zaloha'), JSON.stringify(projectNamed('Zaloha', 'Základ.')));
  storeB.set({ kind: 'memory' }, 'Bez názvu');
  shownB = normalizeProject(JSON.parse(await storeB.openLocal(pathOf('Zaloha'))));
  const backup = JSON.parse(JSON.stringify(shownB)) as Project;
  open = backup;
  store.set({ kind: 'memory' }, 'Bez názvu');
  store.set({ kind: 'local', dir: `${ROOT}/Zaloha`, file: 'Zaloha.aidraft.json' }, 'Zaloha');
  const other7 = read('Zaloha');
  other7.blocks.push({ id: 'z7', type: 'action', text: 'Z druhého zařízení.' });
  writeFile(pathOf('Zaloha'), JSON.stringify(other7));
  await userEdits('Ze zálohy.');
  const w7 = read('Zaloha');
  eq('F9 W7: no own base – merged against the device\'s base as before', [count(w7, 'Z druhého zařízení.'), count(w7, 'Ze zálohy.')], [1, 1]);

  // W8: K0 with a real conflict (both windows rewrote the same action) – B's write fails; the retry
  // merges nothing again: one merge, one marker (also when the device storage refuses the base rows)
  for (const full of [false, true]) {
    const name = full ? 'Kplno' : 'Kznacky';
    await bothOpen(name);
    open = { ...open, blocks: open.blocks.map((b) => (b.id === 'b2' ? { ...b, text: 'Verze okna A.' } : b)) };
    store.changed();
    await store.save();
    const put = db.docs.put.bind(db.docs);
    if (full) (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('base:local:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    const m0 = mergesB;
    shownB = { ...shownB, blocks: shownB.blocks.map((b) => (b.id === 'b2' ? { ...b, text: 'Verze okna B.' } : b)) };
    failWrites.add(pathOf(name));
    storeB.changed();
    const first = await storeB.save();
    failWrites.clear();
    storeB.changed();
    await storeB.save();
    storeB.changed();
    await storeB.save();
    (db.docs as unknown as { put: unknown }).put = put;
    const text = read(name).blocks.find((b) => b.id === 'b2')?.text ?? '';
    eq(`F9 W8${full ? ' (device storage full)' : ''}: K0 – merged once, one marker, both versions in the file`, [first, mergesB - m0, text.split('⟦').length - 1, text.includes('Verze okna A.'), text.includes('Verze okna B.')], [false, 1, 1, true, true]);
  }

  // W9: rename after the other window wrote – the window's own base follows the file, the other
  // window's write is merged (the device's row moved along is the other window's, not ours)
  await bothOpen('Prejm2');
  await editB('Před přejmenováním B.');
  await store.rename('Prejm2nove');
  await userEdits('Po přejmenování A.');
  const w9 = read('Prejm2nove');
  eq('F9 W9: renamed after B wrote – B\'s change merged into the renamed file, A\'s change too', [count(w9, 'Před přejmenováním B.'), count(w9, 'Po přejmenování A.')], [1, 1]);

  // W10: nothing waits between binding the store to the file and returning it (ProjectOpener loads
  // the content right after) – a save while opening never writes the open project into the new file
  {
    writeFile(pathOf('Mezera1'), JSON.stringify(projectNamed('Mezera1', 'První.')));
    writeFile(pathOf('Mezera2'), JSON.stringify(projectNamed('Mezera2', 'Druhý.')));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf('Mezera1'));
    const before2 = files.get(pathOf('Mezera2'));
    const put = db.docs.put.bind(db.docs);
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    (db.docs as unknown as { put: unknown }).put = async (row: { key: string }) => {
      if (row.key.startsWith('base:local:')) await gate;
      return put(row as never);
    };
    const opening = store.openLocal(pathOf('Mezera2'));
    await wait(5);
    open = { ...open, blocks: [...open.blocks, { id: 'mz', type: 'action', text: 'Psáno během otevírání.' }] };
    store.changed();
    const saving = store.save();
    await wait(5);
    release();
    const c2 = await opening;
    await saving;
    (db.docs as unknown as { put: unknown }).put = put;
    eq('F9 W10: a save while another file is being opened – the new file untouched, the change in the open project\'s file', [files.get(pathOf('Mezera2')) === before2, c2 === before2, files.get(pathOf('Mezera1'))!.includes('Psáno během otevírání.')], [true, true, true]);
    open = normalizeProject(JSON.parse(c2));
  }

  freezeMtime = false;
  failWrites.clear();
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back
}

// W11 (#48, Z4): the file changes between reading it and reading its time of change – the newer
// version is the base (read again), never the old content with the new time (it would be overwritten unseen)
{
  writeFile(pathOf('Cteni'), JSON.stringify(projectNamed('Cteni', 'Původní text.')));
  open = newProject();
  store.set({ kind: 'memory' }, 'Bez názvu');
  onRead = (p) => {
    const d = JSON.parse(files.get(p)!) as Project;
    d.blocks[1].text = 'Zapsal jiný program.';
    writeFile(p, JSON.stringify(d));
  };
  await openFromPath(pathOf('Cteni'));
  open = { ...open, blocks: [...open.blocks, { id: 'w11', type: 'action', text: 'Moje úprava.' }] };
  store.changed();
  await store.save();
  const saved = files.get(pathOf('Cteni'))!;
  eq('F9 W11: a write while opening is kept (read again), the own edit added', [saved.includes('Zapsal jiný program.'), saved.includes('Moje úprava.'), saved.includes('Původní text.')], [true, true, false]);
}

// ==================================================================== #52: a local file written under a short lock between windows
// Two windows = two stores with their own lock client (fake Web Locks + BroadcastChannel) over one
// fake disk and IndexedDB. A gate holds a window's write: the other window runs meanwhile.
{
  const lh = new FakeLockHub();
  const lb = new FakeBusHub();
  type W = { id: string; shown: Project; merges: number; notices: string[]; moved: string[]; store: InstanceType<typeof ProjectStore> };
  const win = (id: string, locks = true): W => {
    const w = { id, shown: newProject(), merges: 0, notices: [], moved: [] } as unknown as W;
    w.store = new ProjectStore(
      {
        project: () => w.shown,
        changed() {},
        setRev(rev) {
          w.shown.rev = rev;
        },
        applyMerged(_s, m) {
          w.merges++;
          w.shown = m;
        },
        mergeNotice: (t) => void w.notices.push(t),
        locationMoved: (name) => void w.moved.push(name),
      },
      undefined,
      { locks: locks ? new ProjectLocks(lh.client(id), lb.client(id)) : null, queue: new SyncQueue(), localIoWaitMs: 150 },
    );
    return w;
  };
  const type = (w: W, text: string) => {
    w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `l${++clock}`, type: 'action', text }] };
    w.store.changed();
  };
  const n = (c: string | undefined, t: string) => (c ? (JSON.parse(c) as Project).blocks.filter((b) => b.text === t).length : 0);
  const shows = (w: W, t: string) => w.shown.blocks.filter((b) => b.text === t).length;
  const TIMEOUT = 'TIMEOUT';
  // A guard against a hang, not a speed limit (#363). The windows here wait for the lock 150 ms (localIoWaitMs):
  // the guard catches a hang and the app ignoring that wait (its default is 15 s), and L2 checks that B gives up
  // only after it. A wait a few times longer than 150 ms is not caught here: on a busy machine, where the timers run
  // late, a tighter wall clock limit failed falsely.
  const within = <T>(p: Promise<T>, ms = 10_000): Promise<T | typeof TIMEOUT> => Promise.race([p, wait(ms).then(() => TIMEOUT as typeof TIMEOUT)]);
  const settled = async (p: Promise<unknown>) => Promise.race([p.then(() => true, () => true), wait(0).then(() => false)]);
  function gateWrite(when: (path: string, text: string) => boolean) {
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    writeGate = { when, reached, release: new Promise<void>((r) => (release = r)) };
    return { atWrite, release };
  }
  async function openIn(w: W, path: string) {
    w.shown = normalizeProject(JSON.parse(await w.store.openLocal(path)));
  }
  async function bothOpen(path: string, a: W, b: W, title = 'Soubeh') {
    failWrites.clear();
    writeFile(path, JSON.stringify(projectNamed(title, 'Základ.')));
    await openIn(a, path);
    await openIn(b, path);
  }
  /** A stops at its write (after its time check), B saves meanwhile; then A goes on. */
  async function race(path: string, a: W, b: W, ta: string, tb: string) {
    type(a, ta);
    type(b, tb);
    const g = gateWrite((p, t) => p === path && t.includes(ta));
    const pA = a.store.save();
    const reached = (await within(g.atWrite)) !== TIMEOUT;
    const pB = b.store.save();
    await wait(30);
    const bEarly = await settled(pB);
    g.release();
    const r = await within(Promise.all([pA, pB]));
    return { reached, bEarly, r };
  }

  // L1: two windows save at the same moment – nothing is lost, the second one merges
  {
    const A = win('LA');
    const B = win('LB');
    const path = pathOf('Soubeh');
    await bothOpen(path, A, B);
    const l1 = await race(path, A, B, 'Souběh A.', 'Souběh B.');
    const f1 = files.get(path);
    eq('#52 L1: both saves finished', [l1.reached, l1.r], [true, [true, true]]);
    eq('#52 L1: B waited for A\'s write (the short lock)', l1.bEarly, false);
    eq('#52 L1: the file has both windows\' changes, each once', [n(f1, 'Souběh A.'), n(f1, 'Souběh B.')], [1, 1]);
    eq('#52 L1: B merged A\'s write and shows it; nothing unsaved', [B.merges, shows(B, 'Souběh A.'), B.notices.length, A.store.pending, B.store.pending], [1, 1, 1, false, false]);
    const row = await getDoc(`base:local:${path}`);
    eq('#52 L1: the device\'s base is the file (content and time)', [row?.content === f1, row?.version === String(mtimes.get(path))], [true, true]);
    const io = lockName.io(localLockKey(ROOT + '/Soubeh', 'Soubeh.aidraft.json'));
    eq('#52 L1: both windows took the same lock, free again', [lh.log.includes(`grant LA ${io}`), lh.log.includes(`grant LB ${io}`), lh.holder(io) ?? null], [true, true, null]);
    type(A, 'Souběh A2.');
    await A.store.save();
    const f1b = files.get(path);
    eq('#52 L1: A saves again – nothing of either window lost, everything once', ['Souběh A.', 'Souběh B.', 'Souběh A2.'].map((t) => n(f1b, t)), [1, 1, 1]);
  }

  // L2: a window that doesn't finish its write: the other one gives up after the wait (no hang),
  // keeps its change unsaved and saves it (merged) once the file is free again
  {
    const A = win('MA');
    const B = win('MB');
    const path = pathOf('Visi');
    await bothOpen(path, A, B, 'Visi');
    type(A, 'Visí A.');
    type(B, 'Čeká B.');
    const g = gateWrite((p, t) => p === path && t.includes('Visí A.'));
    const pA = A.store.save();
    await g.atWrite;
    const before = files.get(path);
    const tB = Date.now();
    const rB = await within(B.store.save());
    eq('#52 L2: B gives up waiting (not hung), nothing written, change kept unsaved', [rB, files.get(path) === before, B.store.pending, /jiné okno/.test(B.store.error ?? '')], [false, true, true, true]);
    eq('#52 L2: … only after its wait for the lock (150 ms)', Date.now() - tB >= 140, true);
    eq('#52 L2: a new attempt is scheduled', (B.store as unknown as { timer: number }).timer !== 0, true);
    g.release();
    await pA;
    eq('#52 L2: later B saves – merged, both changes once', [await B.store.save(), n(files.get(path), 'Visí A.'), n(files.get(path), 'Čeká B.')], [true, 1, 1]);
  }

  // L3: the window holding the lock crashes – the other one goes on
  {
    const A = win('CA');
    const B = win('CB');
    const path = pathOf('Pad');
    await bothOpen(path, A, B, 'Pad');
    type(A, 'Spadlo A.');
    type(B, 'Pád B.');
    const g = gateWrite((p, t) => p === path && t.includes('Spadlo A.'));
    void A.store.save();
    await g.atWrite;
    const pB = B.store.save();
    await wait(30);
    lh.crash('CA');
    // The native write of the crashed window finishes all the same (it runs outside the web view, #69).
    g.release();
    eq('#52 L3: after a crash B saves', [await within(pB), n(files.get(path), 'Pád B.'), B.store.pending], [true, 1, false]);
  }

  // L4: another program (or an app instance not sharing the lock) writes between the time check and
  // the write – read and merged again, never overwritten
  {
    const path = pathOf('Program');
    writeFile(path, JSON.stringify(projectNamed('Program', 'Základ.')));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(path);
    open = { ...open, blocks: [...open.blocks, { id: 'p52', type: 'action', text: 'Moje.' }] };
    store.changed();
    onStat = (p) => {
      const d = JSON.parse(files.get(p)!) as Project;
      d.blocks.push({ id: 'x52', type: 'action', text: 'Cizí program.' });
      writeFile(p, JSON.stringify(d));
    };
    eq('#52 L4: saved', await store.save(), true);
    eq('#52 L4: the other program\'s write merged in (no lock needed), own change too', [n(files.get(path), 'Cizí program.'), n(files.get(path), 'Moje.')], [1, 1]);
  }

  // R1: a file outside its own folder renamed in A – B follows it, nothing re-created at the old path
  {
    const A = win('RA');
    const B = win('RB');
    const old = `${ROOT}/Volne/scenar.aidraft.json`;
    const nw = `${ROOT}/Volne/scenar2.aidraft.json`;
    await bothOpen(old, A, B, 'scenar');
    type(A, 'Před přejmenováním A.');
    await A.store.save();
    await A.store.rename('scenar2');
    await wait(10);
    eq('#52 R1: B follows the rename (location, name, told)', [B.store.loc.kind === 'local' && B.store.loc.file, B.store.name, B.moved], ['scenar2.aidraft.json', 'scenar2', ['scenar2']]);
    type(B, 'Po přejmenování B.');
    eq('#52 R1: B saves', await B.store.save(), true);
    eq('#52 R1: no file at the old path; the new one has both changes once', [files.has(old), n(files.get(nw), 'Před přejmenováním A.'), n(files.get(nw), 'Po přejmenování B.')], [false, 1, 1]);
    eq('#52 R1: B merged A\'s save (its base followed the file)', shows(B, 'Před přejmenováním A.'), 1);
  }

  // R2: a project folder renamed in A while B gets no message (another app instance / no channel):
  // B writes nothing anywhere, says why, keeps its change
  {
    strictParents = true;
    const A = win('SA');
    const B = win('SB');
    const old = pathOf('Slozka');
    dirs.add(ROOT);
    await bothOpen(old, A, B, 'Slozka');
    lb.mute('SB');
    await A.store.rename('Slozka2');
    type(B, 'Nikam B.');
    eq('#52 R2: B\'s save fails', await B.store.save(), false);
    const under = [...files.keys()].filter((f) => f.startsWith(`${ROOT}/Slozka/`));
    eq('#52 R2: nothing re-created at the old place; the error says so; the change kept', [under, files.has(pathOf('Slozka2')), B.store.error, B.store.pending, shows(B, 'Nikam B.')], [[], true, FILE_MISSING_MSG, true, 1]);
    strictParents = false;
    // G4 B1: „Uložit jako“ the error advises works – also into the place the file vanished from
    await B.store.createLocal('Slozka', ROOT);
    eq('#52 R2: Save as to the same place works the first time (a new file, not the vanished one)', [n(files.get(pathOf('Slozka')), 'Nikam B.'), B.store.error, B.store.pending, files.has(`${ROOT}/Slozka (2)/Slozka (2).aidraft.json`)], [1, null, false, false]);
  }

  // R3: without Web Locks at all (as on two app instances that don't share them): the same protection
  {
    const A = win('NA', false);
    const B = win('NB', false);
    const old = `${ROOT}/Volne/bez.aidraft.json`;
    await bothOpen(old, A, B, 'bez');
    await A.store.rename('bez2');
    type(B, 'Bez zámků B.');
    eq('#52 R3: without locks B never re-creates the renamed file', [await B.store.save(), files.has(old), B.store.error], [false, false, FILE_MISSING_MSG]);
  }

  // R4: A renames while B is writing – the rename waits, B's change ends up in the renamed file only
  {
    const A = win('TA');
    const B = win('TB');
    const old = pathOf('Behem');
    await bothOpen(old, A, B, 'Behem');
    type(B, 'Během B.');
    const g = gateWrite((p, t) => p === old && t.includes('Během B.'));
    const pB = B.store.save();
    await g.atWrite;
    const pR = A.store.rename('Behem2');
    await wait(30);
    const renamedEarly = await settled(pR);
    g.release();
    await within(Promise.all([pB, pR]));
    await wait(10);
    const holders = [...files].filter(([, c]) => c.includes('Během B.')).map(([f]) => f);
    eq('#52 R4: the rename waited for B\'s write', renamedEarly, false);
    eq('#52 R4: B\'s change is in the renamed file only; B follows', [holders, B.store.loc.kind === 'local' && B.store.loc.dir], [[pathOf('Behem2')], `${ROOT}/Behem2`]);
  }

  // R5: in one window: a save asked for while renaming writes to the new path (no hang, nothing at the old one)
  {
    const A = win('UA');
    const old = pathOf('Vlastni');
    writeFile(old, JSON.stringify(projectNamed('Vlastni', 'Základ.')));
    await openIn(A, old);
    type(A, 'Před.');
    const pS1 = A.store.save();
    const pR = A.store.rename('Vlastni2');
    type(A, 'Během přejmenování.');
    const pS2 = A.store.save();
    const r = await within(Promise.all([pS1, pR, pS2]));
    eq('#52 R5: everything finished, both saves succeeded', r, [true, null, true]);
    eq('#52 R5: nothing at the old path; the new file has both changes', [files.has(old), n(files.get(pathOf('Vlastni2')), 'Před.'), n(files.get(pathOf('Vlastni2')), 'Během přejmenování.')], [false, 1, 1]);
  }

  // R5b: a save in the renaming window while the rename waits for the lock (another window writes):
  // it waits for the rename and writes to the new path, never re-creates the old file
  {
    const A = win('WA');
    const B = win('WB');
    const old = pathOf('Fronta');
    await bothOpen(old, A, B, 'Fronta');
    type(B, 'Píše B.');
    const g = gateWrite((p, t) => p === old && t.includes('Píše B.'));
    const pB = B.store.save();
    await g.atWrite;
    const pR = A.store.rename('Fronta2');
    await wait(10);
    type(A, 'Čeká na přejmenování A.');
    const pS = A.store.save();
    await wait(10);
    g.release();
    const r = await within(Promise.all([pB, pR, pS]));
    await wait(10);
    eq('#52 R5b: finished; the old file not re-created; A\'s and B\'s changes in the new one', [r === TIMEOUT ? r : 'ok', files.has(old), n(files.get(pathOf('Fronta2')), 'Čeká na přejmenování A.'), n(files.get(pathOf('Fronta2')), 'Píše B.')], ['ok', false, 1, 1]);
  }

  // R6: both windows rename the same project at once – one wins, the other is refused, one folder stays
  {
    const A = win('VA');
    const B = win('VB');
    const old = pathOf('Dvakrat');
    await bothOpen(old, A, B, 'Dvakrat');
    const res = await within(Promise.allSettled([A.store.rename('DvakratA'), B.store.rename('DvakratB')]));
    const ok = res === TIMEOUT ? [] : res.map((x) => x.status);
    const folders = ['Dvakrat', 'DvakratA', 'DvakratB'].filter((d) => files.has(pathOf(d)));
    eq('#52 R6: one rename done, the other refused; one file', [ok.sort(), folders], [['fulfilled', 'rejected'], ['DvakratA']]);
    await wait(10);
    type(B, 'Po souboji B.');
    await B.store.save();
    eq('#52 R6: the refused window followed the winner and saves there', [B.store.name, n(files.get(pathOf('DvakratA')), 'Po souboji B.'), files.has(old)], ['DvakratA', 1, false]);
  }

  // O1: opening waits for another window's write – the base recorded is the written file, never a half
  {
    const A = win('OA');
    const B = win('OB');
    const path = pathOf('Otevreni');
    writeFile(path, JSON.stringify(projectNamed('Otevreni', 'Základ.')));
    await openIn(A, path);
    type(A, 'Zapisuje A.');
    const g = gateWrite((p, t) => p === path && t.includes('Zapisuje A.'));
    const pA = A.store.save();
    await g.atWrite;
    const pO = openIn(B, path);
    await wait(30);
    const openedEarly = await settled(pO);
    g.release();
    await pA;
    await pO;
    eq('#52 O1: opening waited for the write and shows it', [openedEarly, shows(B, 'Zapisuje A.')], [false, 1]);
  }

  // G4 B2: a rename of ANOTHER file whose name differs only in letter case (Linux) – never followed
  {
    const X = win('XA');
    const Y = win('XB');
    const fx = `${ROOT}/Pismena/Scenar.json`;
    const fy = `${ROOT}/Pismena/scenar.json`;
    writeFile(fx, JSON.stringify(projectNamed('Scenar', 'Projekt X.')));
    writeFile(fy, JSON.stringify(projectNamed('scenar', 'Projekt Y.')));
    await openIn(X, fx);
    await openIn(Y, fy);
    await X.store.rename('Novy');
    await wait(10);
    type(Y, 'Úprava Y.');
    await Y.store.save();
    eq('#52 B2: the other window stays with its own file; nothing of it in the renamed one', [Y.store.loc.kind === 'local' && Y.store.loc.file, Y.moved, n(files.get(fy), 'Úprava Y.'), n(files.get(`${ROOT}/Pismena/Novy.json`), 'Úprava Y.'), n(files.get(`${ROOT}/Pismena/Novy.json`), 'Projekt Y.')], ['scenar.json', [], 1, 0, 0]);
  }

  // G4 B3: an opening fails after another window renamed the project – back to where the file is now
  {
    const A = win('YA');
    const B = win('YB');
    const old = pathOf('Navrat');
    await bothOpen(old, A, B, 'Navrat');
    const snap = B.store.snapshot();
    await A.store.rename('Navrat2');
    await wait(10);
    B.store.set({ kind: 'memory' }, 'Jiny'); // the other project bound, then its loading fails
    B.store.restoreAfterFailedOpen(snap, false);
    type(B, 'Po návratu B.');
    eq('#52 B3: back at the new path; saved there, the old path not re-created', [B.store.name, await B.store.save(), files.has(old), n(files.get(pathOf('Navrat2')), 'Po návratu B.')], ['Navrat2', true, false, 1]);
    // The rename reported while another project was bound: the old path is never re-created either.
    const C = win('YC');
    const D = win('YD');
    const old2 = pathOf('Pozde');
    await bothOpen(old2, C, D, 'Pozde');
    const snap2 = D.store.snapshot();
    D.store.set({ kind: 'memory' }, 'Jiny');
    await C.store.rename('Pozde2');
    await wait(10);
    D.store.restoreAfterFailedOpen(snap2, false);
    type(D, 'Pozdě D.');
    eq('#52 B3: told while elsewhere – the old file is not re-created', [await D.store.save(), files.has(old2), D.store.error], [false, false, FILE_MISSING_MSG]);
  }

  // B2b: the own file vanished (deleted by another program) and ANOTHER file's rename is reported – never followed
  {
    const X = win('XC');
    const Y = win('XD');
    const fx = `${ROOT}/Pismena2/Scenar.json`;
    const fy = `${ROOT}/Pismena2/scenar.json`;
    writeFile(fx, JSON.stringify(projectNamed('Scenar', 'Projekt X.')));
    writeFile(fy, JSON.stringify(projectNamed('scenar', 'Projekt Y.')));
    await openIn(X, fx);
    await openIn(Y, fy);
    files.delete(fy);
    await X.store.rename('Novy');
    await wait(10);
    eq('#52 B2b: a window whose file vanished does not follow another file\'s rename', [Y.store.loc.kind === 'local' && Y.store.loc.file, Y.moved], ['scenar.json', []]);
  }

  // B3b: a window bound to the old path only later (restored from the backup, no base of its own)
  // after the rename was reported – the old file is never re-created
  {
    const A = win('YE');
    const E = win('YF');
    const old = pathOf('Zaloha');
    writeFile(old, JSON.stringify(projectNamed('Zaloha', 'Základ.')));
    await openIn(A, old);
    await A.store.rename('Zaloha2');
    await wait(10);
    E.store.set({ kind: 'local', dir: `${ROOT}/Zaloha`, file: 'Zaloha.aidraft.json' }, 'Zaloha');
    type(E, 'Ze zálohy E.');
    eq('#52 B3b: reported renamed -> not re-created', [await E.store.save(), files.has(old), E.store.error], [false, false, FILE_MISSING_MSG]);
  }

  // C1: a new project's file appears meanwhile (another window / app instance created the same name) – never overwritten
  {
    const N = win('NC');
    N.shown = projectNamed('Novy projekt', 'Můj nový.');
    let release!: () => void;
    mkdirGate = new Promise<void>((r) => (release = r));
    const pc = N.store.createLocal('Soucasne', ROOT).then(() => 'ok', () => 'rejected');
    await wait(10);
    writeFile(pathOf('Soucasne'), JSON.stringify(projectNamed('Soucasne', 'Cizí nový.')));
    release();
    mkdirGate = null;
    eq('#52 C1 (#71): the project created meanwhile stays; this one takes the next name', [await pc, n(files.get(pathOf('Soucasne')), 'Cizí nový.'), n(files.get(pathOf('Soucasne')), 'Můj nový.'), n(files.get(`${ROOT}/Soucasne (2)/Soucasne (2).aidraft.json`), 'Můj nový.'), N.store.name], ['ok', 1, 0, 1, 'Soucasne (2)']);
  }

  // R7: B's save waits for the lock while A renames – B is told after it got the lock: an error for a
  // moment, then it follows and saves to the new path
  {
    const A = win('ZA');
    const B = win('ZB');
    const C = win('ZC');
    const old = pathOf('Poradi');
    await bothOpen(old, A, B, 'Poradi');
    await openIn(C, old);
    type(C, 'Drží C.');
    const g = gateWrite((p, t) => p === old && t.includes('Drží C.'));
    const pC = C.store.save();
    await g.atWrite;
    const pR = A.store.rename('Poradi2');
    type(B, 'Ve frontě B.');
    const pB = B.store.save();
    g.release();
    await within(Promise.all([pC, pR, pB]));
    await wait(20);
    eq('#52 R7: B followed, its error cleared, its change still to be saved', [B.store.loc.kind === 'local' && B.store.loc.dir, B.store.error, B.store.pending], [`${ROOT}/Poradi2`, null, true]);
    await B.store.save();
    eq('#52 R7: saved to the new path, the old one not re-created', [n(files.get(pathOf('Poradi2')), 'Ve frontě B.'), n(files.get(pathOf('Poradi2')), 'Drží C.'), files.has(old)], [1, 1, false]);
  }

  // FB1: the file keeps changing (another program) – after three rounds nothing is written, tried later;
  // then saved with everything once (no window lock involved)
  {
    const F = win('FB', false);
    const path = pathOf('Meni');
    writeFile(path, JSON.stringify(projectNamed('Meni', 'Základ.')));
    await openIn(F, path);
    type(F, 'Vlastní F.');
    let k = 0;
    const always = (p: string) => {
      const d = JSON.parse(files.get(p)!) as Project;
      d.blocks.push({ id: `fb${++k}`, type: 'action', text: `Cizí ${k}.` });
      writeFile(p, JSON.stringify(d));
      onStat = always;
    };
    onStat = always;
    const r1 = await F.store.save();
    onStat = null;
    const mid = files.get(path)!;
    eq('#52 FB1: still changing -> not written, unsaved, tried later', [r1, n(mid, 'Vlastní F.'), F.store.pending, /mění jinde/.test(F.store.error ?? ''), (F.store as unknown as { timer: number }).timer !== 0], [false, 0, true, true, true]);
    eq('#52 FB1: later saved – the own change and every outside change once', [await F.store.save(), n(files.get(path), 'Vlastní F.'), Array.from({ length: k }, (_, i) => n(files.get(path), `Cizí ${i + 1}.`)).every((c) => c === 1)], [true, 1, true]);
  }

  // O2: opening while another window holds the lock and doesn't finish – opened without it after the wait
  {
    const C = win('QA');
    const B = win('QB');
    const path = pathOf('Neodpovida');
    writeFile(path, JSON.stringify(projectNamed('Neodpovida', 'Základ.')));
    await openIn(C, path);
    type(C, 'Nikdy nedopíše.');
    const g = gateWrite((p, t) => p === path && t.includes('Nikdy nedopíše.'));
    const pC = C.store.save();
    await g.atWrite;
    const r = await within(openIn(B, path));
    eq('#52 O2: opened after the wait (not hung), shows the file', [r, shows(B, 'Základ.')], [undefined, 1]);
    g.release();
    await pC;
  }

  // M1: the file vanishes right before the write – never re-created (create: false)
  {
    const A = win('VZ');
    const path = pathOf('Zmizi');
    writeFile(path, JSON.stringify(projectNamed('Zmizi', 'Základ.')));
    await openIn(A, path);
    type(A, 'Pozdě A.');
    const g = gateWrite((p, t) => p === path && t.includes('Pozdě A.'));
    const pA = A.store.save();
    await g.atWrite;
    files.delete(path);
    g.release();
    eq('#52 M1: the vanished file is not re-created; unsaved', [await pA, files.has(path), A.store.pending], [false, false, true]);
  }

  // #71: two conflict copies / new projects with the same name at the same moment – two folders, nothing overwritten
  {
    const K = win('KC');
    const copy = () => K.store.createLocalDetached('Kopie (konflikt 1. 12. 2026 10-00-00)', ROOT, projectNamed('Kopie', 'Kopie.'));
    const [a, b] = await Promise.all([copy(), copy()]);
    eq('#71: the same name claimed twice at once -> two different folders', [a.name !== b.name, [a.name, b.name].sort()], [true, ['Kopie (konflikt 1. 12. 2026 10-00-00) (2)', 'Kopie (konflikt 1. 12. 2026 10-00-00)'].sort()]);
    let stale = false;
    const r = await K.store.createLocal('Zastarale', ROOT, () => !(stale = true)).catch((e) => e?.constructor?.name);
    eq('#71: an overtaken opening (F8) creates no folder', [r, dirs.has(`${ROOT}/Zastarale`), stale], ['StaleOpen', false, true]);
  }

  // #765: a new file being made, a rename: the store knows, whoever closes the window waits – also for a failure
  for (const native of [true, false]) {
    nativeFs = native;
    const how = native ? '' : ' (without the native command)';
    const K = win(`KP${native}`);
    K.shown = projectNamed('Rozdelane', 'Text.');
    const name = `Rozdelane${native ? '' : 2}`;
    const path = `${ROOT}/${name}/${name}.aidraft.json`;
    const seen: unknown[] = [];
    const g = gateWrite((p) => p === path);
    const made = K.store.createLocal(name, ROOT).then(() => void seen.push('made'));
    let placed = K.store.placed().then((ok) => void seen.push(ok));
    await g.atWrite;
    await wait(5);
    seen.push(K.store.placing);
    g.release();
    await Promise.all([made, placed]);
    eq(`#765: a new file: waited for until it is there and bound${how}`, [seen, files.has(path), K.store.locKey, K.store.placing], [[true, 'made', true], true, `local:${path}`, false]);
    // Whoever asked for it goes on first; two of the same name at once, one of more failing
    const steps: string[] = [];
    const q = `Zaroven${native ? '' : 2}`;
    const goesOn = async (u: { name: string }) => {
      for (let i = 0; i < 30; i++) await null;
      steps.push('went on');
      return u.name;
    };
    const after = K.store.createLocalDetached(q, ROOT, K.shown).then(goesOn);
    const second = K.store.createLocalDetached(q, ROOT, K.shown).then(goesOn);
    steps.push(String(K.store.placing));
    const ended = await K.store.placed();
    steps.push(String(ended));
    eq(`#765: who asked for it goes on before the window closes; two at once get two folders${how}`, [steps, [await after, await second].sort()], [['true', 'went on', 'went on', 'true'], [q, `${q} (2)`]]);
    let endFirst!: () => void;
    const firstBad = K.store.place(async () => {
      throw new Error('test');
    }).catch(() => endFirst());
    let next: Promise<void> | null = null;
    const chained = new Promise<void>((r) => (endFirst = r)).then(() => (next = K.store.place(() => wait(5).then(() => undefined))));
    eq('#765: a failure is told also when something else ended well after it', await K.store.placed(), false);
    await Promise.all([firstBad, chained, next]);
    // … and it fails: said, no folder left, the project where it was
    const bad = `${ROOT}/Nejde/Nejde.aidraft.json`;
    failWrites.add(bad);
    const failed = K.store.createLocal('Nejde', ROOT).catch(() => 'failed');
    const f = K.store.placed();
    // (Without the native command the page may not remove the folder: the next one takes another name.)
    const shared = native ? K.store.createLocalDetached('Nejde', ROOT, K.shown).catch(() => 'failed') : 'failed';
    eq(`#765: … it fails: told so${how}`, [await f, await failed, await shared, K.store.locKey, files.has(bad), ...(native ? [dirs.has(`${ROOT}/Nejde`)] : [])], [false, 'failed', 'failed', `local:${path}`, false, ...(native ? [false] : [])]);
    failWrites.delete(bad);
    if (native) {
      eq('#765: … then it works under the same name', [await K.store.createLocal('Nejde', ROOT).then(() => K.store.name), files.has(bad)], ['Nejde', true]);
      let go!: () => void;
      let at!: () => void;
      const reached = new Promise<void>((r) => (at = r));
      renameGate = { reached: at, release: new Promise<void>((r) => (go = r)) };
      const renamed = K.store.rename('Prejmenovane');
      await reached;
      const now = K.store.placing;
      placed = K.store.placed().then((ok) => void seen.push(ok, K.store.name));
      go();
      await Promise.all([renamed, placed]);
      eq('#765: a rename is waited for', [now, seen.slice(-2), K.store.placing], [true, [true, 'Prejmenovane'], false]);
      // Overtaken by another opening is no failure; nothing under way: at once
      const over = K.store.createLocal('Predbehnuto', ROOT, () => false).catch((e) => e?.constructor?.name);
      eq('#765: overtaken: nothing to say', [await K.store.placed(), await over, await K.store.placed()], [true, 'StaleOpen', true]);
    }
  }
  nativeFs = true;

  // #765: renamed and the window closed: its backup says the new place; the app ended in the middle: found by the next start
  {
    const note = async (name: string) => !!(await db.docs.get(`move:${localLockKey(`${ROOT}/${name}`, `${name}.aidraft.json`)}`));
    const K = win('KM');
    writeFile(pathOf('Predtim'), JSON.stringify(projectNamed('Predtim', 'Text.')));
    await openIn(K, pathOf('Predtim'));
    let kept: { loc?: unknown; name?: unknown } = {};
    const w = new BackupWriter({ backups: { write: async (d) => ((kept = d), 'ok') }, store: K.store, project: () => K.shown, shown: () => K.shown, dirty: () => false, isGuest: () => false, guestPid: () => null, noteFile() {}, quotaFull() {}, attempts: { midSwitch: () => false, generation: 0 } as never, timers: { set: () => 0, clear() {} } });
    await w.write();
    const before = kept.loc;
    const renamed = K.store.rename('Potom');
    await K.store.placed();
    await renamed;
    const noted = await note('Predtim');
    await w.settle();
    eq('#765: renamed and closed: the backup names the new file, another one naming the old place finds it too', [before, kept.loc, kept.name, noted, (await K.store.movedOff(before as never))?.loc], [{ kind: 'local', dir: `${ROOT}/Predtim`, file: 'Predtim.aidraft.json' }, { kind: 'local', dir: `${ROOT}/Potom`, file: 'Potom.aidraft.json' }, 'Potom', true, { kind: 'local', dir: `${ROOT}/Potom`, file: 'Potom.aidraft.json' }]);
    // A rename that fails leaves no note
    writeFile(pathOf('Obsazeno'), '{}');
    eq('#765: a rename that fails: where it was, no note', [await K.store.rename('Obsazeno').then(() => 'ok', () => 'failed'), K.store.name, await note('Potom')], ['failed', 'Potom', false]);
    // The app ended in the middle: a backup taken before it (small with content, saved; big as a place only; with changes)
    const h = (opener as unknown as { h: { backups: unknown; access?: unknown; moved?: unknown } }).h;
    const b0 = h.backups;
    const went: string[] = [];
    h.moved = (a: string, b: string) => void went.push(a, b);
    for (const [i, how] of (['whole', 'folder', 'whole', 'whole', 'whole'] as const).entries()) {
      const [from, to] = [`Pad${i}`, `Pad${i} novy`];
      const E = win(`KE${i}`);
      const text = JSON.stringify(projectNamed(from, 'Obsah.'));
      writeFile(pathOf(from), text);
      await openIn(E, pathOf(from));
      endsInRename = how;
      void E.store.rename(to);
      for (let n = 0; n < 200 && files.has(pathOf(from)); n++) await wait(5);
      const data = { ...(i === 2 ? { missing: 'place' } : { project: JSON.parse(text) }), loc: { kind: 'local', dir: `${ROOT}/${from}`, file: `${from}.aidraft.json` }, name: from, dirty: false, pending: i === 3, guestPid: null, backupId: 'k', at: 1 };
      let adopted = 0;
      h.backups = { ...noBackups, list: async () => [{ id: 'k', at: 1, locKey: 'x' }], take: async () => ({ info: { at: 1, id: 'k', locKey: 'x' }, data, abandon() {}, adopt: () => void adopted++ }) };
      // Outside the permitted folders after a new start: asked for the folder around it once
      const wanted: string[] = [];
      if (i === 4) {
        noAccess = ROOT;
        h.access = { file: async () => ({ kind: 'same' }), folder: async (d: string) => (wanted.push(d), (noAccess = null), true) };
      }
      went.length = 0;
      const r = await opener.restoreBackup('k');
      noAccess = null;
      delete h.access;
      eq('#765: … what is kept by its place goes with it; access asked for only when missing', [went, wanted], [[`local:${ROOT}/${from}/${from}.aidraft.json`, `local:${ROOT}/${to}/${how === 'whole' ? to : from}.aidraft.json`], i === 4 ? [ROOT] : []]);
      const file = how === 'whole' ? to : from;
      eq(`#765: the app ended in the middle of a rename (${how}, ${i}): the project opens where it went`, [r.msg, r.opened?.detached ?? null, store.loc, store.name, open.blocks[1]?.text, adopted], [null, null, { kind: 'local', dir: `${ROOT}/${to}`, file: `${file}.aidraft.json` }, file, 'Obsah.', 1]);
    }
    // The end before anything was renamed: opened where it is, the note goes
    const at = { kind: 'local' as const, dir: `${ROOT}/Potom`, file: 'Potom.aidraft.json' };
    await db.docs.put({ key: `move:${localLockKey(at.dir, at.file)}`, content: JSON.stringify([{ dir: `${ROOT}/Jinam`, file: 'Jinam.aidraft.json', name: 'Jinam' }]), updatedAt: 1 });
    eq('#765: … before the rename: nothing moved, no note left; no note at all', [await store.movedOff(at), await note('Potom'), await store.movedOff({ ...at, file: 'x.json' })], [null, false, null]);
    h.backups = b0;
    delete h.moved;
    // Renamed twice; another project of that name in its place is never taken for it
    await K.store.rename('Potretí');
    const twice = await store.movedOff({ kind: 'local', dir: `${ROOT}/Predtim`, file: 'Predtim.aidraft.json' });
    type(K, 'Uloženo.');
    await K.store.save();
    const saved = await store.movedOff(at);
    await K.store.rename('Poctvrte');
    const same = (await store.movedOff(at))?.name;
    type(K, 'Uloženo potom.');
    await K.store.save();
    const later = (await store.movedOff(at))?.name;
    writeFile(pathOf('Poctvrte'), JSON.stringify({ ...projectNamed('Poctvrte', 'Cizí.'), rev: { version: 9, updatedAt: 9, id: 'cizicizici.9', anc: {} } }));
    eq('#765: renamed more than once, saved since; another project of that name: not it', [twice?.name, saved?.name, same, later, await store.movedOff(at)], ['Potretí', 'Potretí', 'Poctvrte', 'Poctvrte', null]);
    // The path as Windows writes it is the same place
    await db.docs.put({ key: `move:${localLockKey('C:/Filmy/A', 'A.aidraft.json')}`, content: JSON.stringify([{ dir: `${ROOT}/Pad0 novy`, file: 'Pad0 novy.aidraft.json', name: 'Pad0 novy' }]), updatedAt: 1 });
    eq('#765: … a path written the long way of Windows', (await store.movedOff({ kind: 'local', dir: '\\\\?\\C:\\Filmy\\A', file: 'A.aidraft.json' }))?.name, 'Pad0 novy');
    // Another project made (or opened) at the old place, then moved away by the user: the renamed one isn't it
    const J = win('KJ');
    writeFile(pathOf('Film'), JSON.stringify(projectNamed('Film', 'Starý.')));
    await openIn(J, pathOf('Film'));
    await J.store.rename('Film stary');
    const L = win('KL');
    L.shown = projectNamed('Film', 'Nový.');
    await L.store.createLocal('Film', ROOT);
    const film = { kind: 'local' as const, dir: `${ROOT}/Film`, file: 'Film.aidraft.json' };
    const old = [(await store.movedOff(film, 5))?.name, await store.movedOff(film, Date.now() + 1)];
    files.delete(pathOf('Film'));
    dirs.delete(`${ROOT}/Film`);
    eq('#765: another project made at the old place: a backup made before finds the renamed one, one made after never', [old, (await store.movedOff(film, 5))?.name, await store.movedOff(film, Date.now() + 1), (await store.movedOff(film, 5))?.own], [['Film stary', null], 'Film stary', null, false]);
    // … that other project renamed from there too (failing first): each backup finds its own
    const Q = win('KQ');
    Q.shown = projectNamed('Film', 'Druhý.');
    await Q.store.createLocal('Film', ROOT);
    await wait(3);
    const mid = Date.now();
    await wait(3);
    const no = await Q.store.rename('Obsazeno').then(() => 'ok', () => 'failed');
    const kept1 = (await store.movedOff(film, 5))?.name;
    await Q.store.rename('Film novy');
    eq('#765: two projects renamed from one place: each backup finds its own', [no, kept1, (await store.movedOff(film, 5))?.name, (await store.movedOff(film, mid))?.name], ['failed', 'Film stary', 'Film stary', 'Film novy']);
    // Another project at a place in the middle of the way
    const V = win('KV');
    writeFile(pathOf('Cesta'), JSON.stringify(projectNamed('Cesta', 'První.')));
    await openIn(V, pathOf('Cesta'));
    type(V, 'Dál.');
    await V.store.save();
    await V.store.rename('Cesta2');
    await V.store.rename('Cesta3');
    const R = win('KR');
    R.shown = projectNamed('Cesta2', 'Cizí.');
    await R.store.createLocal('Cesta2', ROOT);
    const way = { kind: 'local' as const, dir: `${ROOT}/Cesta`, file: 'Cesta.aidraft.json' };
    eq('#765: … another one in the middle of the way: it goes on to the right one', (await store.movedOff(way, 5))?.name, 'Cesta3');
    // Put at the old place by another program: not this project
    writeFile(pathOf('Cesta'), JSON.stringify({ ...projectNamed('Cesta', 'Zvenku.'), rev: { version: 3, updatedAt: 3, id: 'zvenkuzven.3', anc: {} } }));
    const outside = await store.movedOff(way, 5);
    eq('#765: another file put at the old place outside the app: still the renamed one, nothing of the place goes with it', [outside?.name, outside?.own], ['Cesta3', false]);
    // Through a place another project was renamed from before
    const [X, Y, Z] = [win('KX'), win('KY'), win('KZ')];
    for (const [w, title] of [[Y, 'Uzel'], [Z, 'Zacatek'], [X, 'Vlak']] as const) {
      writeFile(pathOf(title), JSON.stringify(projectNamed(title, title)));
      await openIn(w, pathOf(title));
      type(w, 'Dál.');
      await w.store.save();
    }
    await Y.store.rename('Uzel stary');
    await Z.store.rename('Uzel');
    await Z.store.rename('Konec');
    eq('#765: through a place another project was renamed from before', (await store.movedOff({ kind: 'local', dir: `${ROOT}/Zacatek`, file: 'Zacatek.aidraft.json' }, 5))?.name, 'Konec');
    // … and a longer part of the way in common; an unreadable file in the middle
    await X.store.rename('Trat');
    await X.store.rename('Most');
    await X.store.rename('Depo');
    await Z.store.rename('Trat');
    await Z.store.rename('Most');
    await Z.store.rename('Cil');
    writeFile(pathOf('Uzel'), 'nečitelné');
    const start = { kind: 'local' as const, dir: `${ROOT}/Zacatek`, file: 'Zacatek.aidraft.json' };
    const vlak = { kind: 'local' as const, dir: `${ROOT}/Vlak`, file: 'Vlak.aidraft.json' };
    eq('#765: … two projects by the same places, an unreadable file on the way', [(await store.movedOff(start, 5))?.name, (await store.movedOff(vlak, 5))?.name], ['Cil', 'Depo']);
    await db.docs.put({ key: `move:${localLockKey(`${ROOT}/Bez rev`, 'Bez rev.aidraft.json')}`, content: JSON.stringify([{ dir: `${ROOT}/Uzel`, file: 'Uzel.aidraft.json', name: 'Uzel' }]), updatedAt: 1 });
    const blind = { kind: 'local' as const, dir: `${ROOT}/Bez rev`, file: 'Bez rev.aidraft.json' };
    const unread = await store.movedOff(blind, 5);
    files.delete(pathOf('Uzel'));
    eq('#765: … nothing known of what the project held: not past a file that can not be read, past a missing one yes', [unread, (await store.movedOff(blind, 5))?.name], [null, 'Uzel stary']);
    // Opened again where it was before the end: the note is void, a copy at the new place is not taken for it
    await db.docs.put({ key: `move:${localLockKey(`${ROOT}/Cesta3`, 'Cesta3.aidraft.json')}`, content: JSON.stringify([{ dir: `${ROOT}/Pad0 novy`, file: 'Pad0 novy.aidraft.json', name: 'x', rev: V.shown.rev }]), updatedAt: 1 });
    await openIn(win('KU'), pathOf('Cesta3'));
    eq('#765: opened where it was: the note about a rename that never happened goes', await note('Cesta3'), false);
    // Its last save failed: the file is older than the window, still the same project
    type(J, 'Uložené.');
    await J.store.save();
    failWrites.add(pathOf('Film stary'));
    type(J, 'Nejde uložit.');
    await J.store.save();
    failWrites.delete(pathOf('Film stary'));
    J.store.saveCurrent = async () => false;
    endsInRename = 'whole';
    void J.store.rename('Film jinak');
    for (let k = 0; k < 200 && files.has(pathOf('Film stary')); k++) await wait(5);
    await db.docs.put({ key: `wrote:local:${ROOT}/Film stary/Film stary.aidraft.json`, content: 'otisk', version: `local:${ROOT}/Film stary/Film stary.aidraft.json`, updatedAt: 1 });
    eq('#765: renamed after a save that failed: found, the sync print goes with it', [(await store.movedOff({ kind: 'local', dir: `${ROOT}/Film stary`, file: 'Film stary.aidraft.json' }))?.name, (await db.docs.get(`wrote:local:${ROOT}/Film jinak/Film jinak.aidraft.json`))?.content], ['Film jinak', 'otisk']);
    // … a newer print there stays
    await db.docs.put({ key: `wrote:local:${ROOT}/Film jinak/Film jinak.aidraft.json`, content: 'novější', version: 'x', updatedAt: 1 });
    await db.docs.put({ key: `wrote:local:${ROOT}/Film stary/Film stary.aidraft.json`, content: 'otisk', version: `local:${ROOT}/Film stary/Film stary.aidraft.json`, updatedAt: 1 });
    await store.movedOff({ kind: 'local', dir: `${ROOT}/Film stary`, file: 'Film stary.aidraft.json' });
    eq('#765: … a newer sync print there stays', (await db.docs.get(`wrote:local:${ROOT}/Film jinak/Film jinak.aidraft.json`))?.content, 'novější');
    // A failure inside what tells it by itself (a rename from the menu) is known
    const told = K.store.place(async () => {
      await wait(5);
      await K.store.rename('Obsazeno').catch(() => undefined);
    });
    eq('#765: a rename that failed and was told: closing asks', [await K.store.placed(), await told.then(() => K.store.placed())], [false, true]);
    store.set({ kind: 'memory' }, 'Bez názvu');
  }

  // #72: the folder renamed, its file not – the folder goes back, nothing changed
  {
    const A = win('PA');
    const old = pathOf('Pul');
    writeFile(old, JSON.stringify(projectNamed('Pul', 'Základ.')));
    await openIn(A, old);
    failRename.add(`${ROOT}/Pul2/Pul.aidraft.json`);
    const r = await A.store.rename('Pul2').then(() => 'ok', () => 'rejected');
    failRename.clear();
    eq('#72: refused; the folder back, the file where it was, the window unchanged', [r, files.has(old), [...files.keys()].some((f) => f.startsWith(`${ROOT}/Pul2/`)), A.store.loc.kind === 'local' && A.store.loc.dir, A.store.name], ['rejected', true, false, `${ROOT}/Pul`, 'Pul']);
    type(A, 'Po neúspěchu A.');
    eq('#72: saving goes on into the old file', [await A.store.save(), n(files.get(old), 'Po neúspěchu A.')], [true, 1]);
  }
  // #72: the way back fails too – the window follows what really is on the disk (and another window too)
  {
    const A = win('PB');
    const B = win('PC');
    const old = pathOf('Pul3');
    await bothOpen(old, A, B, 'Pul3');
    failRename.add(`${ROOT}/Pul4/Pul3.aidraft.json`);
    failRename.add(`${ROOT}/Pul4`);
    const r = await A.store.rename('Pul4').catch((e: Error) => e.message);
    failRename.clear();
    await wait(10);
    const real = `${ROOT}/Pul4/Pul3.aidraft.json`;
    eq('#72: said; both windows at the new folder with the old file name', [/se přejmenovala, ale soubor/.test(String(r)), A.store.loc.kind === 'local' && `${A.store.loc.dir}/${A.store.loc.file}`, B.store.loc.kind === 'local' && `${B.store.loc.dir}/${B.store.loc.file}`, A.store.name], [true, real, real, 'Pul4']);
    type(A, 'Polovina A.');
    type(B, 'Polovina B.');
    await A.store.save();
    await B.store.save();
    eq('#72: both save into the real file, nothing at the old folder', [n(files.get(real), 'Polovina A.'), n(files.get(real), 'Polovina B.'), [...files.keys()].some((f) => f.startsWith(`${ROOT}/Pul3/`))], [1, 1, false]);
  }
  // #69: two running instances of the app (no shared Web Locks): the OS lock + the expected time in the
  // app's command – the second write is refused, merged and written again; nothing lost
  {
    const A = win('IA', false);
    const B = win('IB', false);
    const path = pathOf('Instance');
    await bothOpen(path, A, B, 'Instance');
    const before = nativeWrites;
    const r = await race(path, A, B, 'Instance A.', 'Instance B.');
    const f = files.get(path);
    eq('#69: both instances saved; both changes in the file once; written by the app\'s command', [r.r, n(f, 'Instance A.'), n(f, 'Instance B.'), nativeWrites - before >= 2], [[true, true], 1, 1, true]);
    eq('#69: the second instance merged the first one\'s write', [B.merges, shows(B, 'Instance A.')], [1, 1]);
  }

  // #69: where the app has no command (iPadOS) the fs plugin writes – the same checks, the same result
  {
    nativeFs = false;
    const A = win('JA');
    const B = win('JB');
    const path = pathOf('Plugin');
    await bothOpen(path, A, B, 'Plugin');
    const before = nativeWrites;
    const l = await race(path, A, B, 'Plugin A.', 'Plugin B.');
    const f = files.get(path);
    eq('#69: without the command: written by the plugin, both changes once', [l.r, n(f, 'Plugin A.'), n(f, 'Plugin B.'), nativeWrites - before], [[true, true], 1, 1, 0]);
    await A.store.rename('Plugin2');
    eq('#69: without the command: renamed by the plugin', [files.has(pathOf('Plugin2')), files.has(path)], [true, false]);
    nativeFs = true;
  }
  // G4: outcomes of the app's command – busy is retried, a protected file is said and never written
  {
    const A = win('OA2');
    const path = pathOf('Vysledky');
    writeFile(path, JSON.stringify(projectNamed('Vysledky', 'Základ.')));
    await openIn(A, path);
    type(A, 'Zaneprázdněno.');
    forceOutcome = { kind: 'busy' };
    eq('#69: busy -> not saved, tried later', [await A.store.save(), A.store.pending, /mění jinde/.test(A.store.error ?? ''), (A.store as unknown as { timer: number }).timer !== 0], [false, true, true, true]);
    eq('#69: the next attempt writes it', [await A.store.save(), n(files.get(path), 'Zaneprázdněno.')], [true, 1]);
    type(A, 'Chráněno.');
    forceOutcome = { kind: 'readonly' };
    eq('#69: a protected file -> said, not written', [await A.store.save(), /chráněný proti zápisu/.test(A.store.error ?? ''), n(files.get(path), 'Chráněno.')], [false, true, 0]);
    forceOutcome = { kind: 'notproject' };
    eq('#69: not a project there -> said, not written', [await A.store.save(), /není projekt/.test(A.store.error ?? '')], [false, true]);
  }

  // #115: access to the file missing (outside the permitted folders) – asked once, never retried by itself
  {
    const A = win('OA115');
    const path = pathOf('Pristup');
    writeFile(path, JSON.stringify(projectNamed('Pristup', 'Základ.')));
    await openIn(A, path);
    const asked: string[] = [];
    let grant = false;
    const autos: boolean[] = [];
    (A.store as unknown as { host: { accessNeeded: (d: string, f: string, auto: boolean) => Promise<boolean> } }).host.accessNeeded = async (d, f, auto) => {
      asked.push(`${d}/${f}`);
      autos.push(auto);
      return grant;
    };
    const timer = () => (A.store as unknown as { timer: number }).timer;
    const before = files.get(path);
    type(A, 'Mimo složky.');
    forceOutcome = { kind: 'forbidden', why: 'mimo povolené složky', scope: true };
    const r1 = await A.store.save();
    await new Promise((r) => setTimeout(r, 0));
    eq('#115 access missing: not saved, said, file untouched, asked once, no retry timer', [r1, A.store.pending, A.store.error, files.get(path) === before, asked, timer()], [
      false, true, FORBIDDEN_MSG, true, [path], 0,
    ]);
    forceOutcome = { kind: 'forbidden', why: 'mimo povolené složky', scope: true };
    await A.store.save();
    await new Promise((r) => setTimeout(r, 0));
    eq('#115 access missing again: not asked again by saving', asked.length, 1);
    // Ctrl+S: the user's own action asks again; confirmed -> saved again with the change
    grant = true;
    await A.store.confirmAccess();
    // G4 Z1: saving asks as automatic (a declined path is not asked again), Ctrl+S as the user's own action.
    eq('#115 confirmed: asked again as the user\'s action, a save scheduled', [asked.length, autos, timer() !== 0], [2, [true, false], true]);
    eq('#115 confirmed: the change written', [await A.store.save(), n(files.get(path), 'Mimo složky.'), A.store.error], [true, 1, null]);
    // Another refusal (not a project file name, a link …): no dialog would help – never asked
    type(A, 'Jiné odmítnutí.');
    forceOutcome = { kind: 'forbidden', why: 'není to soubor' };
    eq('#115 another refusal: said as before, not asked', [await A.store.save(), /sem aplikace nesmí ukládat/.test(A.store.error ?? ''), asked.length], [false, true, 2]);
    await A.store.save();
  }
  // U2: no gate (iPadOS, Android): the save error never advises confirming access
  {
    const A = win('OA115m');
    const path = pathOf('PristupM');
    writeFile(path, JSON.stringify(projectNamed('PristupM', 'Základ.')));
    await openIn(A, path);
    (A.store as unknown as { host: { accessNeeded?: unknown } }).host.accessNeeded = undefined;
    type(A, 'Mobil.');
    forceOutcome = { kind: 'forbidden', why: 'mimo povolené složky', scope: true };
    eq('U2 no gate: not saved, told to use Save as – no advice to confirm access', [await A.store.save(), A.store.error, /potvr/.test(A.store.error ?? '')], [false, FORBIDDEN_NO_GATE_MSG, false]);
    forceOutcome = null;
  }

  // #27: a damaged (cut short) project file – never overwritten unseen; replaced after consent, a copy kept
  {
    eq('#27: the fake token is FNV-1a 64', fnv('a'), 'af63dc4c8601ec8c');
    type Asked = { d: FileDamaged; offer: boolean };
    const asking = (w: W) => {
      const asked: Asked[] = [];
      (w.store as unknown as { host: { fileDamaged: (d: FileDamaged, offer: boolean) => void } }).host.fileDamaged = (d, offer) => void asked.push({ d, offer });
      return asked;
    };
    const A = win('D27A');
    const askedA = asking(A);
    const path = pathOf('Poskozeny');
    const good = JSON.stringify(projectNamed('Poskozeny', 'Dobrá verze.'));
    writeFile(path, good);
    await openIn(A, path);
    type(A, 'Psáno po pádu.');
    const cut = good.slice(0, good.length >> 1);
    writeFile(path, cut); // the file cut short (a crash while another program / in-place write)
    const ok = await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: not saved, said in plain words (no JSON parser error), the file untouched', [ok, /poškozený/.test(A.store.error ?? ''), /JSON|Unexpected/.test(A.store.error ?? ''), files.get(path) === cut, A.store.pending], [false, true, false, true, true]);
    eq('#27: the user asked once, replacing offered (a good version was read here)', [askedA.length, askedA[0]?.offer], [1, true]);
    type(A, 'Ještě jedna věta.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: not asked again for the same damaged content, never retried by itself', [askedA.length, (A.store as unknown as { timer: number }).timer], [1, 0]);
    const r = await A.store.replaceDamaged(askedA[0].d);
    const copies = copiesIn(`${ROOT}/Poskozeny`);
    eq('#27: replaced – the editor\'s version in the file, the damaged bytes kept as a .txt copy', [r.kind, copies.length, files.get(copies[0] ?? '') === cut, /^Poskozeny\.aidraft \(poškozený \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\)\.txt$/.test((r as { copy?: string }).copy ?? ''), n(files.get(path), 'Psáno po pádu.'), n(files.get(path), 'Ještě jedna věta.')], ['replaced', 1, true, true, 1, 1]);
    eq('#27: saved state after replacing; the base is the written file (next save merges nothing)', [A.store.pending, A.store.error, (await getDoc(`base:local:${path}`))?.content === files.get(path)], [false, null, true]);
    const merges = A.merges;
    type(A, 'Normálně dál.');
    eq('#27: then saved as usual', [await A.store.save(), A.merges - merges, n(files.get(path), 'Normálně dál.')], [true, 0, 1]);
    // #114: a change typed WHILE the damaged file is being replaced stays unsaved, then saved.
    const good2 = files.get(path)!;
    type(A, 'Před poškozením.');
    writeFile(path, good2.slice(0, good2.length >> 1));
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    const g = gateWrite((p, t) => p === path && t.includes('Před poškozením.'));
    const pR = A.store.replaceDamaged(askedA.at(-1)!.d);
    const gated = (await within(g.atWrite)) !== TIMEOUT;
    type(A, 'Během nahrazení.');
    g.release();
    const r2 = await pR;
    eq('#114: replaced while typing -> the edit typed during the write is still unsaved', [gated, askedA.length, r2.kind, n(files.get(path), 'Během nahrazení.'), A.store.pending], [true, 2, 'replaced', 0, true]);
    await A.store.saveCurrent();
    eq('#114: … and saved after', [n(files.get(path), 'Během nahrazení.'), A.store.pending], [1, false]);
  }
  {
    // #29: replacing a damaged file merges another instance's newer version that brings a copy another device made – told
    await putDoc({ key: 'cseen', content: JSON.stringify({ since: '2000-01-01T00:00:00.000Z', ids: [] }) });
    const A = win('D29R');
    const asked: FileDamaged[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void } }).host.fileDamaged = (d) => void asked.push(d);
    const path = pathOf('Poskozeny29');
    const good = JSON.stringify(projectNamed('Poskozeny29', 'Dobrá verze.'));
    writeFile(path, good);
    await openIn(A, path);
    type(A, 'Psáno po pádu.');
    writeFile(path, good.slice(0, good.length >> 1));
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    // Another app instance on this device recorded a newer version: a block gone, a copy record added
    const newer = JSON.parse(good) as Project;
    newer.blocks = newer.blocks.filter((b) => b.id !== 'b2');
    newer.blocks.push({ id: 'x29', type: 'action', text: 'Jiná instance.' });
    newer.mergeConflicts = [{ id: 'mccopyr29', state: 'open', kind: 'copy', copy: { file: 'Poskozeny29 (konflikt)', src: 'drive' }, at: new Date().toISOString() }];
    newer.rev = { updatedAt: Date.now() + 60_000, version: 99 };
    await putDoc({ key: `base:local:${path}`, content: JSON.stringify(newer), version: 'jinde' });
    const r = await A.store.replaceDamaged(asked[0]);
    // The message follows the device's list of known copies (IndexedDB, not awaited by replaceDamaged):
    // waited for, bounded – never a fixed number of timer ticks (flaky under load).
    for (let i = 0; i < 200 && !A.notices.length; i++) await wait(5);
    eq('#29 replace: merged (the other instance\'s block in), the copy named in the message', [r.kind, n(files.get(path), 'Jiná instance.'), A.notices.length, /„Poskozeny29 \(konflikt\)“/.test(A.notices[0] ?? '')], ['replaced', 1, 1, true]);
  }
  {
    // #490: the merged version shown failing (D-096) – the base stays the one the work holds (the backup's mark never claims the other).
    const A = win('D490S');
    const asked: FileDamaged[] = [];
    const host = (A.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void; applyMerged: (s: Project, m: Project) => unknown } }).host;
    host.fileDamaged = (d) => void asked.push(d);
    const path = pathOf('Pad490S');
    const good = JSON.stringify(projectNamed('Pad490S', 'Dobrá verze.'));
    writeFile(path, good);
    await openIn(A, path);
    type(A, 'Psáno.');
    writeFile(path, good.slice(0, good.length >> 1));
    await A.store.save();
    await A.store.damagedOffer;
    const newer = JSON.parse(good) as Project;
    newer.blocks.push({ id: 'x490', type: 'action', text: 'Jiná instance.' });
    newer.rev = { updatedAt: Date.now() + 60_000, version: 99 };
    await putDoc({ key: `base:local:${path}`, content: JSON.stringify(newer), version: 'jinde' });
    host.applyMerged = () => {
      throw new Error('nešlo zobrazit');
    };
    const r = await A.store.replaceDamaged(asked[0]).then((x) => x.kind, (e: Error) => e.message);
    eq('#490: merge not shown -> nothing replaced, the mark stays the version the work came from', [r === 'replaced', A.store.baseMark()], [false, contentMark(good)]);
  }
  {
    // the same time of change (a coarse clock): the command finds the damage, not the merge
    const A = win('D27F');
    const asked: boolean[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void } }).host.fileDamaged = (_d, o) => void asked.push(o);
    const path = pathOf('Hruby');
    const good = JSON.stringify(projectNamed('Hruby', 'Dobrá.'));
    writeFile(path, good);
    await openIn(A, path);
    freezeMtime = true;
    writeFile(path, '');
    freezeMtime = false;
    type(A, 'X.');
    eq('#27: an emptied file with the same time -> reported as damaged', [await A.store.save(), /poškozený/.test(A.store.error ?? ''), files.get(path)], [false, true, '']);
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: asked, replacing offered', asked, [true]);
  }
  {
    // a crash: opened again from the backup – the damaged file never replaces the device's last good version (bug)
    const path = pathOf('Pad');
    const good = JSON.stringify(projectNamed('Pad', 'Poslední dobrá.'));
    writeFile(path, good);
    const A = win('D27P');
    await openIn(A, path);
    const cut = good.slice(0, 40);
    writeFile(path, cut);
    const B = win('D27P2');
    const askedB: { d: FileDamaged; o: boolean }[] = [];
    (B.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void } }).host.fileDamaged = (d, o) => void askedB.push({ d, o });
    const keptB: string[] = [];
    const hostB = (B.store as unknown as { host: { saveConflictCopy?: (p: Project) => Promise<boolean> } }).host;
    const opened = await B.store.openLocal(path).then(() => 'opened', (e: Error) => e.message);
    eq('#27: opening the damaged file keeps the last good base on the device', [opened, (await getDoc(`base:local:${path}`))?.content === good], ['opened', true]);
    // ProjectOpener.openBackupData: the file can't be loaded -> the backup is shown and saved
    B.shown = projectNamed('Pad', 'Ze zálohy.');
    B.store.set({ kind: 'local', dir: `${ROOT}/Pad`, file: 'Pad.aidraft.json' }, 'Pad');
    B.store.changed();
    eq('#27: saving the backup -> damaged, not written', [await B.store.save(), files.get(path) === cut], [false, true]);
    await B.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: replacing offered after a crash (the device knows a good version)', [askedB.length, askedB[0]?.o], [1, true]);
    // no base of this window: the device's other version can't be merged – never dropped (D-065)
    hostB.saveConflictCopy = undefined;
    const refused = await B.store.replaceDamaged(askedB[0].d).then((r) => r.kind, (e: Error) => e.message);
    eq('#27: no conflict copy possible -> nothing replaced', [/mění jinde/.test(refused), files.get(path) === cut], [true, true]);
    // Named (#29): the copy is recorded in the file that replaces the damaged one.
    (hostB as unknown as { saveConflictCopy: (p: Project) => Promise<{ name: string; content: string }> }).saveConflictCopy = async (p) => (keptB.push(JSON.stringify(p)), { name: 'Pad (konflikt)', content: JSON.stringify(p) });
    type(B, 'Po pádu.');
    await B.store.save();
    await B.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    // G4 C6: the copy next to the file refused for missing access – the other version kept once, a retry reuses it.
    forceOutcome = { kind: 'copyfailed', why: 'mimo povolené složky', scope: true };
    const first = await B.store.replaceDamaged(askedB[askedB.length - 1].d);
    eq('G4 C6: copy refused for access -> said with scope, nothing replaced, the other version kept once', [first.kind, (first as { scope?: boolean }).scope, files.get(path) === cut, keptB.length], ['copyfailed', true, true, 1]);
    const r = await B.store.replaceDamaged(askedB[askedB.length - 1].d);
    eq('#27: replaced with the backup; the device\'s other version kept as a conflict copy', [askedB.length, r.kind, n(files.get(path), 'Ze zálohy.'), keptB.length, n(keptB[0], 'Poslední dobrá.')], [2, 'replaced', 1, 1, 1]);
    eq('#29: … the copy recorded in the replacing file (src file) and in the open project', [((JSON.parse(files.get(path)!) as Project).mergeConflicts ?? []).filter((c) => c.kind === 'copy').map((c) => c.copy), (B.shown.mergeConflicts ?? []).some((c) => c.kind === 'copy')], [[{ file: 'Pad (konflikt)', src: 'file' }], true]);
  }
  {
    // #490: unsaved work over a damaged file, the app killed, the window restored from its backup. The
    // backup tells which device version it was made from: that one is no other instance's – replaced
    // without a conflict copy. Another version on the device (or a backup that doesn't tell): kept as a copy (D-065).
    const path = pathOf('Pad490');
    const loc = { kind: 'local', dir: `${ROOT}/Pad490`, file: 'Pad490.aidraft.json' } as const;
    writeFile(path, JSON.stringify(projectNamed('Pad490', 'Poslední dobrá.')));
    const A = win('D490A');
    await openIn(A, path);
    eq('#490: no backup restored – the mark is the window\'s base (the file read)', A.store.baseMark(), contentMark(files.get(path)!));
    type(A, 'Uloženo před pádem.');
    eq('#490: saved – the device knows the version written', await A.store.save(), true);
    const saved = (await getDoc(`base:local:${path}`))!;
    const cut = files.get(path)!.slice(0, 40);
    writeFile(path, cut);
    type(A, 'Neuloženo.');
    await A.store.save(); // damaged: nothing written
    await A.store.damagedOffer;
    const mark = A.store.baseMark();
    eq('#490: the backup\'s mark is the version last written (the damaged file never replaces it)', [mark === contentMark(saved.content!), files.get(path) === cut], [true, true]);
    eq('#490: no local file – no mark', win('D490M').store.baseMark(), undefined);
    const backup = JSON.stringify(A.shown);
    const restore = async (id: string, m: unknown) => {
      const B = win(id);
      const asked: FileDamaged[] = [];
      const kept: { p: string; why?: string }[] = [];
      const host = B.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void; saveConflictCopy: (p: Project, why?: string) => Promise<{ name: string; content: string }> } };
      host.host.fileDamaged = (d) => void asked.push(d);
      host.host.saveConflictCopy = async (p, why) => (kept.push({ p: JSON.stringify(p), why }), { name: `Pad490 (konflikt ${kept.length})`, content: JSON.stringify(p) });
      // ProjectOpener.openBackupData: the file can't be loaded -> the backup is shown and bound to it
      await B.store.openLocal(path).catch(() => undefined);
      B.shown = JSON.parse(backup) as Project;
      B.store.set(loc, 'Pad490');
      B.store.adoptBackupBase(m);
      B.store.changed();
      await B.store.save();
      await B.store.damagedOffer;
      return { B, asked, kept };
    };
    // Another instance wrote another version meanwhile (the device's record): the backup wasn't made from it.
    const other = projectNamed('Pad490', 'Jiná instance.');
    other.rev = { updatedAt: Date.now() + 60_000, version: 50 };
    await putDoc({ key: `base:local:${path}`, content: JSON.stringify(other), version: 'jinde' });
    const C = await restore('D490C', mark);
    eq('#490: restored, mark kept for the next backup; another version on the device -> offered', [C.B.store.baseMark(), C.asked.length], [mark, 1]);
    // Opening another project fails: back to the restored backup – the version it came from with it.
    const snap = C.B.store.snapshot();
    C.B.store.set({ kind: 'local', dir: `${ROOT}/Pad490`, file: 'Jiny.aidraft.json' }, 'Jiny');
    const elsewhere = C.B.store.baseMark();
    C.B.store.restoreAfterFailedOpen(snap, false);
    eq('#490: another file bound -> no mark; a failed opening returns it', [elsewhere, C.B.store.baseMark()], [undefined, mark]);
    const rc = await C.B.store.replaceDamaged(C.asked[0]);
    eq('#490: another version on the device -> kept whole as a copy, said why (not "more conflicts than the list holds")', [rc.kind, C.kept.length, n(C.kept[0]?.p, 'Jiná instance.'), C.kept[0]?.why, n(files.get(path), 'Neuloženo.')], ['replaced', 1, 1, RESTORED_COPY_WHY, 1]);
    // The same again, the device's record being the version the backup was made from (the bug's case).
    writeFile(path, cut);
    await putDoc({ key: `base:local:${path}`, content: saved.content!, version: saved.version! });
    const B = await restore('D490B', mark);
    eq('#490: restored from the backup – replacing offered', [B.asked.length, files.get(path) === cut], [1, true]);
    const r = await B.B.store.replaceDamaged(B.asked[0]);
    const fin = files.get(path);
    eq('#490: the backup came from the device\'s version -> replaced, no conflict copy, nothing lost', [r.kind, B.kept.length, n(fin, 'Uloženo před pádem.'), n(fin, 'Neuloženo.'), n(fin, 'Poslední dobrá.')], ['replaced', 0, 1, 1, 1]);
    eq('#490: … no copy recorded, the base is the file written', [((JSON.parse(fin!) as Project).mergeConflicts ?? []).length, (await getDoc(`base:local:${path}`))?.content === fin, B.B.store.baseMark()], [0, true, contentMark(fin!)]);
    // A window that held the file's base before a backup was bound to it: the backup's mark, not that base.
    {
      const G = win('D490G');
      await openIn(G, path);
      const held = G.store.baseMark();
      G.store.set(loc, 'Pad490');
      G.store.adoptBackupBase('5.zzz');
      eq('#490: the base held before the backup was bound is not what the backup came from', [held, G.store.baseMark()], [contentMark(files.get(path)!), '5.zzz']);
      G.store.set({ kind: 'memory' }, 'x');
    }
    // A backup of an older version (no mark), or the mark of another version: never taken for the device's.
    writeFile(path, cut);
    await putDoc({ key: `base:local:${path}`, content: saved.content!, version: saved.version! });
    for (const [id, m] of [['D490D', undefined], ['D490E', contentMark('{"blocks":[]}')], ['D490F', 7]] as const) {
      const D = await restore(id, m);
      eq(`#490: backup mark ${String(m)} -> not the device's version: no mark taken over`, D.B.store.baseMark(), typeof m === 'string' ? m : undefined);
      const rd = await D.B.store.replaceDamaged(D.asked[0]);
      eq(`#490: backup mark ${String(m)} -> the device's version kept as a copy`, [rd.kind, D.kept.length, D.kept[0]?.why, n(D.kept[0]?.p, 'Uloženo před pádem.'), n(D.kept[0]?.p, 'Neuloženo.')], ['replaced', 1, RESTORED_COPY_WHY, 1, 0]);
      writeFile(path, cut);
      await putDoc({ key: `base:local:${path}`, content: saved.content!, version: saved.version! });
    }
  }
  {
    // #494: restored from the backup while the file couldn't be read (no base of this window); another
    // instance then wrote the file (and the device's record). The autosave never writes over it unseen:
    // its version kept as a conflict copy first – but no copy when it holds the same work (only the stamps differ).
    const loc = { kind: 'local', dir: `${ROOT}/Obnova494`, file: 'Obnova494.aidraft.json' } as const;
    const path = pathOf('Obnova494');
    const setup = async (id: string) => {
      writeFile(path, JSON.stringify(projectNamed('Obnova494', 'Základ.')));
      const A = win(`${id}A`);
      await openIn(A, path);
      type(A, 'Uloženo před pádem.');
      await A.store.save();
      type(A, 'Neuloženo.');
      const mark = A.store.baseMark();
      const backup = JSON.stringify(A.shown);
      A.store.set({ kind: 'memory' }, 'x'); // the app killed (nothing more saved there)
      // ProjectOpener.openBackupData: the file couldn't be read -> the backup bound to it, its mark told
      const B = win(`${id}B`);
      const kept: { p: string; why?: string }[] = [];
      const copy = { fails: false };
      (B.store as unknown as { host: { saveConflictCopy: (p: Project, why?: string) => Promise<{ name: string; content: string } | { error: string }> } }).host.saveConflictCopy = async (p, why) =>
        copy.fails ? { error: 'disk je plný' } : (kept.push({ p: JSON.stringify(p), why }), { name: `Obnova494 (konflikt ${kept.length})`, content: JSON.stringify(p) });
      B.shown = JSON.parse(backup) as Project;
      B.store.set(loc, 'Obnova494');
      B.store.adoptBackupBase(mark);
      return { B, kept, backup, copy };
    };
    /** Another instance opens the file and saves its own change (the file and the device's record). */
    const otherSaves = async (id: string, text: string) => {
      const C = win(id);
      await openIn(C, path);
      type(C, text);
      const ok = await C.store.save();
      C.store.set({ kind: 'memory' }, 'x');
      return ok;
    };
    {
      const { B, kept } = await setup('O494');
      // Another instance opens the file meanwhile and saves its own change (the file and the device's record).
      const C = win('O494C');
      await openIn(C, path);
      type(C, 'Jiná instance.');
      eq('#494: another instance saved the file', [await C.store.save(), n(files.get(path), 'Jiná instance.')], [true, 1]);
      C.store.set({ kind: 'memory' }, 'x');
      B.store.changed();
      // The first write busy (after the copy was made): the retry reuses the copy – one copy per version.
      forceOutcome = { kind: 'busy' };
      const busy = await B.store.save();
      const ok = await B.store.save();
      const fin = files.get(path);
      eq('#494: busy first -> not written, then written', [busy, ok], [false, true]);
      eq('#494: the restored window saves – the other instance\'s version kept whole as a copy first, said why', [ok, kept.length, n(kept[0]?.p, 'Jiná instance.'), kept[0]?.why, n(fin, 'Neuloženo.'), n(fin, 'Uloženo před pádem.')], [true, 1, 1, RESTORED_COPY_WHY, 1, 1]);
      type(B, 'Dál.');
      eq('#494: … the copy recorded in the file; the next save keeps no other copy', [((JSON.parse(fin!) as Project).mergeConflicts ?? []).filter((c) => c.kind === 'copy').length, await B.store.save(), kept.length], [1, true, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // The other instance saved the same work (only the stamps differ): no copy (#490's point).
      const { B, kept, backup } = await setup('O494S');
      const C = win('O494T');
      await openIn(C, path);
      C.shown = JSON.parse(backup) as Project;
      C.store.changed();
      eq('#494: another instance saved the same work', await C.store.save(), true);
      C.store.set({ kind: 'memory' }, 'x');
      B.store.changed();
      eq('#494: same work on the disk -> saved, no conflict copy', [await B.store.save(), kept.length, n(files.get(path), 'Neuloženo.')], [true, 0, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // The conflict copy can't be made: nothing written (tried again), the other instance's file untouched.
      const { B, kept, copy } = await setup('O494K');
      await otherSaves('O494KC', 'Jiná instance K.');
      const other = files.get(path);
      copy.fails = true;
      B.store.changed();
      eq('#494: no copy possible -> not saved, the file as the other instance wrote it', [await B.store.save(), kept.length, files.get(path) === other], [false, 0, true]);
      copy.fails = false;
      eq('#494: … the next attempt keeps it and saves', [await B.store.save(), kept.length, n(kept[0]?.p, 'Jiná instance K.'), n(files.get(path), 'Neuloženo.')], [true, 1, 1, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // A retry after another instance saved once more: that version kept too (never the old copy reused).
      const { B, kept } = await setup('O494R');
      await otherSaves('O494RC', 'Jiná instance 1.');
      B.store.changed();
      forceOutcome = { kind: 'busy' };
      eq('#494: busy -> not saved', await B.store.save(), false);
      await otherSaves('O494RD', 'Jiná instance 2.');
      eq('#494: another version on the retry -> kept as its own copy', [await B.store.save(), kept.length, n(kept[1]?.p, 'Jiná instance 2.'), n(files.get(path), 'Neuloženo.')], [true, 2, 1, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // The device's record missing (cleared, unreadable): the file is read – another instance's version kept.
      const { B, kept } = await setup('O494M');
      await otherSaves('O494MC', 'Jiná instance M.');
      await db.docs.delete(`base:local:${path}`);
      B.store.changed();
      eq('#494: no device record -> the file\'s other version kept as a copy, then saved', [await B.store.save(), kept.length, n(kept[0]?.p, 'Jiná instance M.'), n(files.get(path), 'Neuloženo.')], [true, 1, 1, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // The device's record behind (a full storage kept an older one): the file IS the backup's version – no copy.
      const { B, kept } = await setup('O494O');
      await putDoc({ key: `base:local:${path}`, content: JSON.stringify(projectNamed('Obnova494', 'Základ.')), version: 'stary' });
      B.store.changed();
      eq('#494: the file is the backup\'s version (record behind) -> saved, no copy', [await B.store.save(), kept.length, n(files.get(path), 'Neuloženo.')], [true, 0, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
    {
      // A newer app wrote the device's record (the file meanwhile gone): never written; the file not re-created.
      const { B, kept } = await setup('O494V');
      const newer = JSON.stringify({ ...projectNamed('Obnova494', 'Novější.'), rev: { updatedAt: 1, version: 1, lv: APP_LEVEL + 1, rw: APP_LEVEL + 1 } });
      await putDoc({ key: `base:local:${path}`, content: newer, version: 'nova' });
      const was = files.get(path);
      B.store.changed();
      await B.store.save();
      // (#128: the own work kept as its own project instead – never lost.)
      eq('#494: a newer app\'s record -> the file not written, the own work kept', [files.get(path) === was, kept.every((k) => n(k.p, 'Neuloženo.') === 1)], [true, true]);
      B.store.set({ kind: 'memory' }, 'x');
      const { B: B2 } = await setup('O494G');
      await otherSaves('O494GC', 'Jiná instance G.');
      files.delete(path);
      B2.store.changed();
      eq('#494: another instance wrote the file after the backup, then it is gone -> never re-created', [await B2.store.save(), files.has(path)], [false, false]);
      B2.store.set({ kind: 'memory' }, 'x');
    }
    {
      // A window that held the file's base before a backup was bound to it: that base is not what the backup
      // came from – never merged against (its text the backup lacks would be taken for deleted); kept as a copy.
      writeFile(path, JSON.stringify(projectNamed('Obnova494', 'Základ.')));
      const mark = contentMark(files.get(path)!);
      const backup = JSON.parse(files.get(path)!) as Project;
      backup.blocks.push({ id: 'z494', type: 'action', text: 'Ze zálohy.' });
      const G = win('O494H');
      const kept: string[] = [];
      (G.store as unknown as { host: { saveConflictCopy: (p: Project) => Promise<{ name: string; content: string }> } }).host.saveConflictCopy = async (p) => (kept.push(JSON.stringify(p)), { name: 'Obnova494 (konflikt H)', content: JSON.stringify(p) });
      await openIn(G, path);
      type(G, 'G navíc.');
      await G.store.save();
      await otherSaves('O494HC', 'Jiná H.');
      G.shown = backup;
      G.store.set(loc, 'Obnova494');
      G.store.adoptBackupBase(mark);
      G.store.changed();
      const ok = await G.store.save();
      const all = [files.get(path), ...kept];
      eq('#494: the base held before -> the file\'s version kept as a copy, nothing of it lost', [ok, kept.length, all.some((t) => n(t, 'G navíc.') === 1), all.some((t) => n(t, 'Jiná H.') === 1), n(files.get(path), 'Ze zálohy.')], [true, 1, true, true, 1]);
      G.store.set({ kind: 'memory' }, 'x');
    }
    {
      // Nobody wrote meanwhile: the device's record is the backup's version – saved as usual, no copy.
      const { B, kept } = await setup('O494N');
      B.store.changed();
      eq('#494: the device\'s record is the backup\'s version -> saved, no copy', [await B.store.save(), kept.length, n(files.get(path), 'Neuloženo.')], [true, 0, 1]);
      B.store.set({ kind: 'memory' }, 'x');
    }
  }
  {
    // G4 C6: a retry with ANOTHER version of the other instance on the device keeps that one too (never the old copy reused).
    const path = pathOf('Pad7');
    const good = JSON.stringify(projectNamed('Pad7', 'Poslední dobrá.'));
    writeFile(path, good);
    const A = win('D27T');
    await openIn(A, path);
    writeFile(path, good.slice(0, 40));
    const B = win('D27T2');
    const askedB: FileDamaged[] = [];
    const hostB = B.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void; saveConflictCopy: (p: Project) => Promise<{ name: string; content: string }> } };
    hostB.host.fileDamaged = (d) => void askedB.push(d);
    await B.store.openLocal(path).catch(() => undefined);
    B.shown = projectNamed('Pad7', 'Ze zálohy.');
    B.store.set({ kind: 'local', dir: `${ROOT}/Pad7`, file: 'Pad7.aidraft.json' }, 'Pad7');
    B.store.changed();
    await B.store.save();
    await B.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    const kept: string[] = [];
    hostB.host.saveConflictCopy = async (p) => (kept.push(JSON.stringify(p)), { name: `Pad7 (konflikt ${kept.length})`, content: JSON.stringify(p) });
    forceOutcome = { kind: 'copyfailed', why: 'mimo povolené složky', scope: true };
    await B.store.replaceDamaged(askedB[askedB.length - 1]);
    // Another instance wrote a newer good version meanwhile (the device's base).
    const newer = projectNamed('Pad7', 'Novější jinde.');
    newer.rev = { updatedAt: Date.now() + 60_000, version: 9 };
    await putDoc({ key: `base:local:${path}`, content: JSON.stringify(newer), version: 'v-newer' });
    const r = await B.store.replaceDamaged(askedB[askedB.length - 1]);
    eq('G4 C6: another version on the retry -> kept as its own copy too', [r.kind, kept.length, n(kept[1], 'Novější jinde.')], ['replaced', 2, 1]);
  }
  {
    // G4 C5: showing the copy's record reports another image this device can't store – the version it
    // comes from kept as one more copy, whose record is shown too (the next save keeps it).
    const path = pathOf('Pad5');
    const good = JSON.stringify(projectNamed('Pad5', 'Poslední dobrá.'));
    writeFile(path, good);
    const A = win('D27Q');
    await openIn(A, path);
    const cut = good.slice(0, 40);
    writeFile(path, cut);
    const B = win('D27Q2');
    const askedB: FileDamaged[] = [];
    const hostB = B.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void; saveConflictCopy: (p: Project, why?: string) => Promise<{ name: string; content: string }>; applyMerged: (s: Project, m: Project) => unknown } };
    hostB.host.fileDamaged = (d) => void askedB.push(d);
    await B.store.openLocal(path).catch(() => undefined);
    B.shown = projectNamed('Pad5', 'Ze zálohy.');
    B.store.set({ kind: 'local', dir: `${ROOT}/Pad5`, file: 'Pad5.aidraft.json' }, 'Pad5');
    B.store.changed();
    await B.store.save();
    await B.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    let nCopies = 0;
    // The whole other version kept because the backup wasn't made from it (#490) vs. the image's version.
    hostB.host.saveConflictCopy = async (p, why) => ({ name: why !== RESTORED_COPY_WHY ? 'Pad5 (obrázek)' : `Pad5 (konflikt ${++nCopies})`, content: JSON.stringify(p) });
    let reported = false;
    hostB.host.applyMerged = (_s, m) => {
      B.shown = m;
      if (reported) return;
      reported = true;
      return { found: [], total: 1, deviceOnly: [{ id: 'mcc5', value: 'data:image/png;base64,QQ', place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }], overflow: false, copies: [], lostEdits: 0, lostBlocks: 0 };
    };
    const put = db.docs.put.bind(db.docs);
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    const r = await B.store.replaceDamaged(askedB[askedB.length - 1]);
    (db.docs as unknown as { put: unknown }).put = put;
    const names = (c: Project | undefined) => (c?.mergeConflicts ?? []).filter((x) => x.kind === 'copy').map((x) => x.copy?.file).sort();
    eq('G4 C5: both copies recorded in the file and shown in the open project', [r.kind, names(JSON.parse(files.get(path) ?? '{}') as Project), names(B.shown)], ['replaced', ['Pad5 (konflikt 1)', 'Pad5 (obrázek)'], ['Pad5 (konflikt 1)', 'Pad5 (obrázek)']]);
  }
  {
    // G4 C5: another project opened while the extra copy is made – it never gets the copy's record.
    const path = pathOf('Pad6');
    const good = JSON.stringify(projectNamed('Pad6', 'Poslední dobrá.'));
    writeFile(path, good);
    const A = win('D27S');
    await openIn(A, path);
    const cut = good.slice(0, 40);
    writeFile(path, cut);
    const B = win('D27S2');
    const askedB: FileDamaged[] = [];
    const hostB = B.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void; saveConflictCopy: (p: Project, why?: string) => Promise<{ name: string; content: string }>; applyMerged: (s: Project, m: Project) => unknown } };
    hostB.host.fileDamaged = (d) => void askedB.push(d);
    await B.store.openLocal(path).catch(() => undefined);
    B.shown = projectNamed('Pad6', 'Ze zálohy.');
    B.store.set({ kind: 'local', dir: `${ROOT}/Pad6`, file: 'Pad6.aidraft.json' }, 'Pad6');
    B.store.changed();
    await B.store.save();
    await B.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    let nCopies = 0;
    hostB.host.saveConflictCopy = async (p, why) => {
      if (why !== RESTORED_COPY_WHY) {
        // Another project opened meanwhile (the window shows it now).
        B.store.set({ kind: 'memory' }, 'Jiný');
        B.shown = projectNamed('Jiný', 'Jiný projekt.');
      }
      return { name: why !== RESTORED_COPY_WHY ? 'Pad6 (obrázek)' : `Pad6 (konflikt ${++nCopies})`, content: JSON.stringify(p) };
    };
    let reported = false;
    hostB.host.applyMerged = (_s, m) => {
      B.shown = m;
      if (reported) return;
      reported = true;
      return { found: [], total: 1, deviceOnly: [{ id: 'mcc5', value: 'data:image/png;base64,QQ', place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }], overflow: false, copies: [], lostEdits: 0, lostBlocks: 0 };
    };
    const put = db.docs.put.bind(db.docs);
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    const r = await B.store.replaceDamaged(askedB[askedB.length - 1]);
    (db.docs as unknown as { put: unknown }).put = put;
    const names = (c: Project | undefined) => (c?.mergeConflicts ?? []).filter((x) => x.kind === 'copy').map((x) => x.copy?.file).sort();
    eq('G4 C5: another project opened meanwhile never gets the copy\'s record', [names(B.shown), B.shown.blocks.some((b) => b.text === 'Jiný projekt.')], [[], true]);
    void r;
  }
  {
    // no good version known anywhere here: Save as only; another program's JSON: never offered
    const A = win('D27N', false);
    const asked: boolean[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void } }).host.fileDamaged = (_d, o) => void asked.push(o);
    dirs.add(`${ROOT}/Cizi`);
    writeFile(`${ROOT}/Cizi/Cizi.aidraft.json`, '{"bl');
    A.store.set({ kind: 'local', dir: `${ROOT}/Cizi`, file: 'Cizi.aidraft.json' }, 'Cizi');
    A.shown = projectNamed('Cizi', 'Text.');
    A.store.changed();
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: no good version known -> not offered (Save as only)', asked, [false]);
    writeFile(`${ROOT}/Cizi/Cizi.aidraft.json`, '{"theme":"dark"}');
    type(A, 'Další.');
    eq('#27: valid JSON that isn\'t a project -> "not a project", never offered', [await A.store.save(), /není projekt/.test(A.store.error ?? ''), asked.length, files.get(`${ROOT}/Cizi/Cizi.aidraft.json`)], [false, true, 1, '{"theme":"dark"}']);
  }
  {
    // repaired meanwhile -> merged as usual; the copy fails -> nothing written
    const A = win('D27R');
    const asked: FileDamaged[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void } }).host.fileDamaged = (d) => void asked.push(d);
    const path = pathOf('Opraveny');
    const good = JSON.stringify(projectNamed('Opraveny', 'Základ.'));
    writeFile(path, good);
    await openIn(A, path);
    writeFile(path, good.slice(0, 30));
    type(A, 'Moje.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    {
      const fixed = projectNamed('Opraveny', 'Základ.');
      fixed.blocks.push({ id: 'oprava', type: 'action', text: 'Oprava jinde.' });
      writeFile(path, JSON.stringify(fixed));
    }
    const r = await A.store.replaceDamaged(asked[0]);
    await A.store.saveCurrent();
    eq('#27: repaired meanwhile -> "changed", merged as usual, no copy', [r.kind, n(files.get(path), 'Moje.'), n(files.get(path), 'Oprava jinde.'), copiesIn(`${ROOT}/Opraveny`).length], ['changed', 1, 1, 0]);
    const cut = files.get(path)!.slice(0, 25);
    writeFile(path, cut);
    type(A, 'Znovu.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    failCopy = true;
    const r2 = await A.store.replaceDamaged(asked[1]);
    eq('#27: the copy fails -> nothing written, Save as offered (copyfailed)', [asked.length, r2.kind, files.get(path) === cut, copiesIn(`${ROOT}/Opraveny`).length], [2, 'copyfailed', true, 0]);
  }
  {
    // another app instance's newer version known on the device: merged in, never dropped
    const A = win('D27M');
    const B = win('D27M2');
    const askedA: FileDamaged[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void } }).host.fileDamaged = (d) => void askedA.push(d);
    const path = pathOf('Dva');
    await bothOpen(path, A, B, 'Dva');
    type(B, 'Od B.');
    await B.store.save();
    writeFile(path, files.get(path)!.slice(0, 50)); // then cut short
    type(A, 'Od A.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    const r = await A.store.replaceDamaged(askedA[0]);
    eq('#27: replaced with both versions merged', [r.kind, n(files.get(path), 'Od A.'), n(files.get(path), 'Od B.')], ['replaced', 1, 1]);
  }
  {
    // a busy file while replacing -> offered again with the next save; editing handed over -> nothing written
    const A = win('D27B');
    const asked: FileDamaged[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged) => void } }).host.fileDamaged = (d) => void asked.push(d);
    const path = pathOf('Busy27');
    const good = JSON.stringify(projectNamed('Busy27', 'Základ.'));
    writeFile(path, good);
    await openIn(A, path);
    writeFile(path, good.slice(0, 33));
    type(A, 'Moje.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    forceOutcome = { kind: 'busy' };
    const busy = await A.store.replaceDamaged(asked[0]).then((r) => r.kind, (e: Error) => e.message);
    type(A, 'Další.');
    await A.store.save();
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    eq('#27: busy while replacing -> said, offered again with the next save', [/mění jinde/.test(busy), asked.length], [true, 2]);
    Object.defineProperty(A.store, 'lockState', { get: () => 'elsewhere', configurable: true });
    const r = await A.store.replaceDamaged(asked[1]);
    delete (A.store as unknown as { lockState?: unknown }).lockState;
    eq('#27: editing handed over to another window -> nothing written, no copy', [r.kind, files.get(path) === good.slice(0, 33), copiesIn(`${ROOT}/Busy27`).length], ['stale', true, 0]);
  }
  {
    // a stored base that isn't a project (an older version recorded it from a damaged file): never
    // merged against; another instance's valid file is kept as a conflict copy before it is replaced (D-065)
    const A = win('D27S', false);
    const kept: string[] = [];
    (A.store as unknown as { host: { saveConflictCopy: (p: Project) => Promise<boolean> } }).host.saveConflictCopy = async (p) => (kept.push(JSON.stringify(p)), true);
    const path = pathOf('Baze27');
    dirs.add(`${ROOT}/Baze27`);
    writeFile(path, JSON.stringify(projectNamed('Baze27', 'Jiná instance.')));
    await putDoc({ key: `base:local:${path}`, content: '{"bl', version: '1' });
    A.store.set({ kind: 'local', dir: `${ROOT}/Baze27`, file: 'Baze27.aidraft.json' }, 'Baze27');
    A.shown = projectNamed('Baze27', 'Ze zálohy.');
    A.store.changed();
    const ok = await A.store.save();
    eq('#27: an unreadable stored base -> the file\'s version kept as a conflict copy, then written', [ok, kept.length, n(kept[0], 'Jiná instance.'), n(files.get(path), 'Ze zálohy.')], [true, 1, 1, 1]);
  }
  {
    // #29: a local file's conflict copy is recorded in the file written (src 'file'); another device using the file is told
    const A = win('L29A', false);
    (A.store as unknown as { host: { saveConflictCopy: (p: Project) => Promise<{ name: string; content: string }> } }).host.saveConflictCopy = async (p) => ({ name: 'Baze29 (konflikt)', content: JSON.stringify(p) });
    const path = pathOf('Baze29');
    dirs.add(`${ROOT}/Baze29`);
    const other = projectNamed('Baze29', 'Jiná instance.');
    writeFile(path, JSON.stringify(other));
    await putDoc({ key: `base:local:${path}`, content: '{"bl', version: '1' });
    const loc = { kind: 'local' as const, dir: `${ROOT}/Baze29`, file: 'Baze29.aidraft.json' };
    A.store.set(loc, 'Baze29');
    A.shown = projectNamed('Baze29', 'Ze zálohy.');
    A.store.changed();
    const ok = await A.store.save();
    const recs = (c: string | undefined) => (c ? ((JSON.parse(c) as Project).mergeConflicts ?? []).filter((x) => x.kind === 'copy') : []);
    eq('#29 local: the copy recorded in the file written (src file) and in the open project; no bar on this device', [ok, recs(files.get(path)).length, recs(files.get(path))[0]?.copy, (A.shown.mergeConflicts ?? []).some((c) => c.kind === 'copy'), A.notices.length], [true, 1, { file: 'Baze29 (konflikt)', src: 'file' }, true, 0]);
    type(A, 'Další od A.');
    await A.store.save();
    eq('#29 local: the next save keeps the record', recs(files.get(path)).length, 1);
    await A.store.announceCopies(A.shown);
    eq('#29 local: made here – not told on opening', A.notices.length, 0);
    // Another device: its base is the version before A wrote, it added a block; it merges A's file
    await putDoc({ key: 'cseen', content: JSON.stringify({ since: '2000-01-01T00:00:00.000Z', ids: [] }) });
    const B = win('L29B', false);
    await putDoc({ key: `base:local:${path}`, content: JSON.stringify(other), version: 'jinde' });
    B.store.set(loc, 'Baze29');
    B.shown = JSON.parse(JSON.stringify(other)) as Project;
    type(B, 'Od B.');
    await B.store.save();
    // The message follows the list of known copies (IndexedDB): waited for, bounded (as #29 replace).
    for (let i = 0; i < 200 && !B.notices.length; i++) await wait(5);
    const tB = B.notices[0] ?? '';
    eq('#29 local: the other device is told – the copy named, where it is, never "nothing lost"', [B.notices.length, /„Baze29 \(konflikt\)“/.test(tB), /v zařízení, kde vznikla/.test(tB), /nic se neztratilo/i.test(tB), n(files.get(path), 'Od B.'), recs(files.get(path)).length], [1, true, true, false, 1, 1]);
  }
  {
    // iPadOS (no command): the plugin path checks too – damaged reported, replacing -> Save as
    nativeFs = false;
    const A = win('D27I');
    const asked: FileDamaged[] = [];
    const offers: boolean[] = [];
    (A.store as unknown as { host: { fileDamaged: (d: FileDamaged, o: boolean) => void } }).host.fileDamaged = (d, o) => void (asked.push(d), offers.push(o));
    const path = pathOf('Ipad');
    const good = JSON.stringify(projectNamed('Ipad', 'Základ.'));
    writeFile(path, good);
    await openIn(A, path);
    writeFile(path, good.slice(0, 20));
    type(A, 'Na iPadu.');
    eq('#27 iPadOS: damaged -> not written', [await A.store.save(), files.get(path) === good.slice(0, 20)], [false, true]);
    await A.store.damagedOffer; // decided deterministically (it may read IndexedDB first)
    const r = asked[0] ? await A.store.replaceDamaged(asked[0]) : null;
    writeFile(path, '{"theme":"dark"}');
    type(A, 'Dál.');
    eq('#27 iPadOS: not offered for replacing (Save as only); replacing anyway does nothing; another file never overwritten', [asked.length, offers, r?.kind, await A.store.save(), files.get(path)], [1, [false], 'copyfailed', false, '{"theme":"dark"}']);
    nativeFs = true;
  }

  // G4 B1: renaming a project folder never overwrites a file of the new name inside it
  {
    const A = win('RB1');
    const path = pathOf('Verze');
    writeFile(path, JSON.stringify(projectNamed('Verze', 'Hlavní.')));
    writeFile(`${ROOT}/Verze/Verze B.aidraft.json`, JSON.stringify(projectNamed('Verze B', 'Jiná verze.')));
    await openIn(A, path);
    const r = await A.store.rename('Verze B').then(() => 'ok', (e: Error) => e.message);
    eq('#69: refused; both files untouched', [r, n(files.get(path), 'Hlavní.'), n(files.get(`${ROOT}/Verze/Verze B.aidraft.json`), 'Jiná verze.'), files.has(pathOf('Verze B'))], ['Složka „Verze B“ už existuje.', 1, 1, false]);
  }

  // G4 B3: two app instances, no base, the file vanished – the second one never overwrites the first unseen
  {
    const A = win('BA', false);
    const B = win('BB', false);
    const path = pathOf('BezBaze');
    dirs.add(`${ROOT}/BezBaze`);
    const copies: string[] = [];
    (B.store as unknown as { host: { saveConflictCopy: (p: Project) => Promise<boolean> } }).host.saveConflictCopy = async (p) => (copies.push(JSON.stringify(p)), true);
    A.store.set({ kind: 'local', dir: `${ROOT}/BezBaze`, file: 'BezBaze.aidraft.json' }, 'BezBaze');
    B.store.set({ kind: 'local', dir: `${ROOT}/BezBaze`, file: 'BezBaze.aidraft.json' }, 'BezBaze');
    A.shown = projectNamed('BezBaze', 'Ze zálohy A.');
    B.shown = projectNamed('BezBaze', 'Ze zálohy B.');
    // B decides on "no file"; A creates it meanwhile
    onStat = null;
    const g = gateWrite((p, t) => p === path && t.includes('Ze zálohy B.'));
    const pB = B.store.save();
    await g.atWrite;
    writeFile(path, JSON.stringify(projectNamed('BezBaze', 'Ze zálohy A.')));
    g.release();
    await pB;
    eq('#69 B3: A\'s version kept as a conflict copy before B wrote', [copies.length, copies.some((c) => c.includes('Ze zálohy A.')), n(files.get(path), 'Ze zálohy B.')], [1, true, 1]);
  }

  // G4: without the command (iPadOS) and without shared locks – the time check of the fallback merges
  {
    nativeFs = false;
    const A = win('KA', false);
    const B = win('KB', false);
    const path = pathOf('Bez');
    await bothOpen(path, A, B, 'Bez');
    type(B, 'Záložní B.');
    onStat = (p) => {
      const d = JSON.parse(files.get(p)!) as Project;
      d.blocks.push({ id: 'zk', type: 'action', text: 'Mezitím A.' });
      writeFile(p, JSON.stringify(d));
    };
    // the first stat of B's save is its time check; A's write lands right after it
    eq('#69 fallback: saved; the write in between merged', [await B.store.save(), n(files.get(path), 'Mezitím A.'), n(files.get(path), 'Záložní B.')], [true, 1, 1]);
    onStat = null;
    files.delete(path);
    type(B, 'Pryč.');
    eq('#69 fallback: a vanished file is reported, not re-created', [await B.store.save(), files.has(path), B.store.error], [false, false, FILE_MISSING_MSG]);
    nativeFs = true;
  }

  // #554: a cautious merge that took a silent value from the copy (a card's position) never says "nothing lost" – it
  // says those values came from the other version.
  {
    const A = win('M554', false);
    const path = pathOf('Kopie554');
    writeFile(path, JSON.stringify(projectNamed('Kopie554', 'Základ.')));
    await openIn(A, path);
    const beat = { id: 'k1', title: 'K', text: '', color: '', laneId: A.shown.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] };
    A.shown = { ...A.shown, beatBoard: { ...A.shown.beatBoard, beats: [beat], canvas: { ...A.shown.beatBoard.canvas, pos: { k1: { x: 10, y: 10 } } } } };
    type(A, 'První uložení.');
    eq('#554 silent: saved', await A.store.save(), true);
    const copy = normalizeProject(JSON.parse(files.get(path)!));
    type(A, 'Uloženo před kopií.');
    eq('#554 silent: saved again', await A.store.save(), true);
    copy.beatBoard.canvas.pos = { k1: { x: 300, y: 10 } };
    copy.rev = { ...copy.rev!, version: copy.rev!.version + 3 };
    writeFile(path, JSON.stringify(copy));
    const d0 = A.notices.length;
    type(A, 'Psáno potom.');
    eq('#554 silent: saved (merged)', await A.store.save(), true);
    for (let i = 0; i < 200 && A.notices.length === d0; i++) await wait(5);
    const msg = A.notices[d0] ?? '';
    eq('#554 silent: the position from the copy; told so, never "nothing lost"', [normalizeProject(JSON.parse(files.get(path)!)).beatBoard.canvas.pos?.k1, msg.includes(TAKEN_SENTENCE), /nic se neztratilo/i.test(msg)], [{ x: 300, y: 10 }, true, false]);
  }

  // #548 (the owner's test of #377, step 13): the file replaced by a copy made before this window's last save
  // – the script's status set here, a paragraph saved here and the copy's scene statuses all stay; "nothing lost".
  {
    const A = win('M548', false);
    const path = pathOf('Kopie548');
    writeFile(path, JSON.stringify(projectNamed('Kopie548', 'Základ.')));
    await openIn(A, path);
    type(A, 'První uložení.');
    eq('#548: saved', await A.store.save(), true);
    const copy = files.get(path)!;
    // This window: the script's status "Hotovo" (a suggested status) and a paragraph, saved
    A.shown = { ...A.shown, work: { statuses: [{ id: 'st-sug-done', name: 'Hotovo', color: '#2fbf71' }], marks: { p: { s: 'st-sug-done' } }, tasks: [] } };
    type(A, 'Uloženo před kopií.');
    eq('#548: saved again', await A.store.save(), true);
    // The copy (another window / device): the suggested statuses, scene 1 "K revizi", autosaved three times before
    // this window's second save – then copied over the file
    const B = normalizeProject(JSON.parse(copy));
    B.work = { statuses: [{ id: 'st-sug-wip', name: 'Rozpracováno', color: '#f5a524' }, { id: 'st-sug-review', name: 'K revizi', color: '#3e8ef7' }, { id: 'st-sug-done', name: 'Hotovo', color: '#2fbf71' }], marks: { 's:b1': { s: 'st-sug-review' } }, tasks: [] };
    B.rev = { ...B.rev!, version: B.rev!.version + 3 }; // (its time: not after this window's second save)
    writeFile(path, JSON.stringify(B));
    const d0 = A.notices.length;
    type(A, 'Psáno potom.');
    eq('#548: saved (merged)', await A.store.save(), true);
    // (The message may follow the device's list of known copies – waited for, bounded.)
    for (let i = 0; i < 200 && A.notices.length === d0; i++) await wait(5);
    const f = normalizeProject(JSON.parse(files.get(path)!));
    eq('#548: the script\'s status set here stays, the copy\'s scene status comes, each status once', [f.work?.marks.p, f.work?.marks['s:b1'], (f.work?.statuses ?? []).map((x) => x.id).sort()], [{ s: 'st-sug-done' }, { s: 'st-sug-review' }, ['st-sug-done', 'st-sug-review', 'st-sug-wip']]);
    eq('#548: everything typed here exactly once', [n(files.get(path), 'První uložení.'), n(files.get(path), 'Uloženo před kopií.'), n(files.get(path), 'Psáno potom.')], [1, 1, 1]);
    eq('#548: the window shows it too; told "nothing lost" and that deleted things may be back (#554)', [A.shown.work?.marks.p, A.notices.length - d0, /Obě verze byly sloučeny – nic se neztratilo/.test(A.notices[d0] ?? ''), (A.notices[d0] ?? '').includes(CAREFUL_SENTENCE)], [{ s: 'st-sug-done' }, 1, true, true]);
    // A real later save of the file (it comes from this window's save) deleting a paragraph: its deletion stays a deletion
    const later = normalizeProject(JSON.parse(files.get(path)!));
    later.blocks = later.blocks.filter((b) => b.text !== 'Uloženo před kopií.');
    later.rev = nextRev(later);
    writeFile(path, JSON.stringify(later));
    const d1 = A.notices.length;
    type(A, 'Ještě.');
    eq('#548: a later save\'s deletion is not undone', [await A.store.save(), n(files.get(path), 'Uloženo před kopií.'), n(files.get(path), 'Ještě.')], [true, 0, 1]);
    for (let i = 0; i < 200 && A.notices.length === d1; i++) await wait(5);
    eq('#554: … merged as its later save – no word of things back', [A.notices.length - d1, (A.notices[d1] ?? '').includes(CAREFUL_SENTENCE)], [1, false]);
  }

  // #554 (the issue's steps): the copy saved more often and AFTER this window's last save, then copied over the file –
  // it doesn't come from that save (its record of ancestors): merged cautiously, nothing this window saved is lost.
  {
    const A = win('M554', false);
    const path = pathOf('Kopie554');
    writeFile(path, JSON.stringify(projectNamed('Kopie554', 'Základ.')));
    await openIn(A, path);
    type(A, 'První uložení.');
    eq('#554: saved', await A.store.save(), true);
    const copy = normalizeProject(JSON.parse(files.get(path)!));
    // This window: the script's status "Hotovo" and an author, saved
    A.shown = { ...A.shown, meta: { ...A.shown.meta, author: 'Jana Nováková' }, work: { statuses: [{ id: 'st-sug-done', name: 'Hotovo', color: '#2fbf71' }], marks: { p: { s: 'st-sug-done' } }, tasks: [] } };
    A.store.changed();
    eq('#554: saved again', await A.store.save(), true);
    // The copy: edited and saved four times, the last time after this window's save (a later time, a higher count)
    let B = copy;
    for (const t of ['B jedna.', 'B dvě.', 'B tři.', 'B čtyři.']) {
      B = { ...B, blocks: [...B.blocks, { id: `k${++clock}`, type: 'action', text: t }] };
      B.rev = nextRev(B, Date.now() + 60_000);
    }
    writeFile(path, JSON.stringify(B));
    const d0 = A.notices.length;
    type(A, 'Psáno potom.');
    eq('#554: saved (merged)', await A.store.save(), true);
    for (let i = 0; i < 200 && A.notices.length === d0; i++) await wait(5);
    const f = normalizeProject(JSON.parse(files.get(path)!));
    eq('#554: the script\'s status and the author set here stay', [f.work?.marks.p, f.meta.author], [{ s: 'st-sug-done' }, 'Jana Nováková']);
    eq('#554: the copy\'s edits and this window\'s text, each once', ['B jedna.', 'B čtyři.', 'První uložení.', 'Psáno potom.'].map((t) => n(files.get(path), t)), [1, 1, 1, 1]);
    eq('#554: told – nothing lost, deleted things may be back', [A.notices.length - d0, (A.notices[d0] ?? '').includes(CAREFUL_SENTENCE)], [1, true]);
    eq('#554: the file written comes from both lines (a later merge against either knows it)', [follows(B, f), !!f.rev?.id], [true, true]);
  }
  writeGate = null;
  onStat = null;
}

// ==================================================================== #581 (D-203): a shared project's local file is edited by one window
// Each window = the real store and the real opener (ProjectOpener) with their own lock client. `live` = what
// main.ts afterOpen / afterHandOver do with the live copy: joined only when the window may edit.
{
  const { OpenAttempts, ProjectOpener } = await import('../src/opening');
  const lh = new FakeLockHub();
  const lb = new FakeBusHub();
  const make = (id: string, ackMs = 10_000) => {
    const w = { shown: newProject(), live: false, copies: [] as string[], states: [] as string[], back: 0, dirty: false, notes: [] as string[], bible: false };
    const st: InstanceType<typeof ProjectStore> = new ProjectStore(
      {
        project: () => w.shown,
        changed() {},
        setRev: (rev) => void (w.shown.rev = rev),
        applyMerged: (_s, m) => void (w.shown = { ...m, ...(w.shown.share ? { share: w.shown.share } : {}) }),
        mergeNotice() {},
        lockChanged: () => void w.states.push(st?.lockState ?? 'none'),
        editingBack: () => void w.back++,
        afterHandOver: async () => void (w.live = false),
        prepareHandOver: () => (w.bible ? 'rozepsaná položka Bible' : null),
        saveConflictCopy: async (p) => {
          w.copies.push(p.blocks.map((b) => b.text).join('|'));
          return { name: 'kopie', content: JSON.stringify(p) };
        },
      },
      undefined,
      { locks: new ProjectLocks(lh.client(id), lb.client(id), { ackMs, readyMs: 10_000, acquireMs: 5000, settleMs: 20 }), queue: new SyncQueue(), localIoWaitMs: 2000 },
    );
    const attempts = new OpenAttempts({ project: () => w.shown, store: st });
    const opener = new ProjectOpener({
      store: st,
      backups: { start: async () => null, take: async () => null, list: async () => [] } as never,
      attempts,
      writer: { continueFrom() {}, hold: () => () => undefined } as never,
      load: (p) => void (w.shown = p),
      afterOpen: () => void (w.live = !st.readOnly && !!w.shown.share),
      beforeSwitch: async () => {
        if (st.pending && !(await st.saveCurrent())) return false;
        w.live = false;
        return true;
      },
      setDirty: (d) => void (w.dirty = d),
      setPendingShared() {},
      notify: (m) => void w.notes.push(m),
      addRecent() {},
      errMsg: (e) => (e instanceof Error ? e.message : String(e)),
    });
    const type = (text: string) => {
      w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: `u${++clock}`, type: 'action', text }] };
      st.changed();
    };
    /** main.ts cmdTakeOver, the store's part and the loading. */
    const take = async (force = false) => {
      const loc = st.loc as { dir: string; file: string };
      const r = force ? await st.forceTakeOver() : await st.takeOver();
      return r.ok ? opener.reloadTakenOver(loc, st.name) : r.why;
    };
    /** main.ts setShare. */
    const share = (on: boolean) => {
      if (on) w.shown.share = { pid: 'pLok', owner: 'uT' };
      else delete w.shown.share;
      st.changed();
      if (!on) return st.unshared();
    };
    return { w, st, opener, type, take, share, id };
  };
  const n = (c: string | undefined, t: string) => (c ? (JSON.parse(c) as Project).blocks.filter((b) => b.text === t).length : 0);
  const shows = (x: ReturnType<typeof make>, t: string) => x.w.shown.blocks.filter((b) => b.text === t).length;
  const shareOf = (path: string) => (JSON.parse(files.get(path)!) as Project).share?.pid ?? null;
  const editLock = (path: string) => lh.holder(lockName.edit(localLockKey(path, ''))) ?? null;
  const file = (name: string, shared = true) => {
    const p = projectNamed(name, 'Základ.');
    if (shared) p.share = { pid: 'pLok', owner: 'uT' };
    const path = pathOf(name);
    writeFile(path, JSON.stringify(p));
    return path;
  };
  const until = async (what: string, cond: () => boolean) => {
    const end = Date.now() + 10_000;
    while (!cond()) {
      if (Date.now() > end) throw new Error(`#581 never reached: ${what}`);
      await wait(2);
    }
  };

  // S1: from the Projects page in the second window – read-only, not live, nothing written; then taken over
  {
    const path = file('Sdileny');
    const [A, B] = [make('SA1'), make('SB1')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    eq('#581 S1: the first window edits live, the second is read-only and not live', [A.st.lockState, A.w.live, B.st.lockState, B.st.readOnly, B.w.live, editLock(path)], ['own', true, 'elsewhere', true, false, 'SA1']);
    const before = files.get(path);
    B.type('B by psalo.');
    eq('#581 S1: the read-only window saves nothing', [await B.st.save(), B.st.pending, files.get(path) === before], [false, false, true]);
    eq('#581 S1: … and is not renamed', await B.st.rename('Jinak').then(() => 'renamed', (e: Error) => e.message.includes('jiném okně')), true);
    A.type('Rozepsáno v A.');
    eq('#581 S1: taken over', await B.take(), null);
    eq('#581 S1: B edits live with what A saved last, A is read-only and left the live copy', [B.st.lockState, B.w.live, shows(B, 'Rozepsáno v A.'), shows(B, 'B by psalo.'), A.st.lockState, A.st.lockNote, A.w.live], ['own', true, 1, 0, 'elsewhere', 'handed', false]);
    B.type('Píše B.');
    A.type('A už nepíše.');
    eq('#581 S1: only B writes the file', [await A.st.save(), await B.st.save(), n(files.get(path), 'Píše B.'), n(files.get(path), 'A už nepíše.'), n(files.get(path), 'Rozepsáno v A.'), shareOf(path)], [false, true, 1, 0, 1, 'pLok']);
    // B opens another project: A may continue – only offered, never by itself
    await B.opener.openPath(file('Jiny', false));
    await until('free', () => A.st.lockState === 'free');
    eq('#581 S1: the other window left – offered only', [A.st.readOnly, A.w.live, editLock(path)], [true, false, null]);
    let had = false;
    await A.st.openLocal(path, () => !(had ||= editLock(path) === 'SA1')).catch(() => undefined);
    await until('free again', () => A.st.lockState === 'free' && editLock(path) === null);
    eq('#819 S1: opening it again failed with the lock held – not kept, still offered', [had, editLock(path), A.st.lockSaid, A.st.readOnly], [true, null, 'free', true]);
    eq('#581 S1: „Pokračovat v úpravách“ loads the last version', [await A.take(), A.st.lockState, A.w.live, shows(A, 'Píše B.')], [null, 'own', true, 1]);
  }

  // S2: a local file that is not shared – every window edits, as before (D-074)
  {
    const path = file('Nesdileny', false);
    const [A, B] = [make('SA2'), make('SB2')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    A.type('ALFA');
    B.type('BETA');
    eq('#581 S2: not shared – both edit and merge (D-074), no lock', [A.st.lockState, B.st.lockState, await A.st.save(), await B.st.save(), n(files.get(path), 'ALFA'), n(files.get(path), 'BETA'), editLock(path)], ['none', 'none', true, true, 1, 1, null]);
  }

  // S3: windows restored at the start (#369): each opens its own backup of the same project
  {
    const path = file('Obnova');
    const [A, B, C] = [make('SA3'), make('SB3'), make('SC3')];
    const loc = { kind: 'local' as const, dir: `${ROOT}/Obnova`, file: 'Obnova.aidraft.json' };
    const data = () => ({ project: JSON.parse(files.get(path)!), loc, name: 'Obnova', dirty: false, pending: false, at: 1 }) as never;
    const [ra, rb] = await Promise.all([A.opener.openBackupData(data()), B.opener.openBackupData(data())]);
    eq('#581 S3: two windows restored at once – exactly one edits, the other read-only', [ra.r, rb.r, [A.st.lockState, B.st.lockState].sort()], [true, true, ['elsewhere', 'own']]);
    // Its file can't be read (gone from here), the project edited elsewhere: unsaved work of the backup never waits read-only
    const own = projectNamed('Obnova', 'Neuloženo v záloze.');
    own.share = { pid: 'pLok', owner: 'uT' };
    const text = files.get(path)!;
    files.delete(path);
    const rc = await C.opener.openBackupData({ project: own, loc, name: 'Obnova', dirty: false, pending: true, at: 1 } as never);
    files.set(path, text);
    eq('#581 S3: a backup with unsaved work opens unsaved, as a copy without the sharing', [rc.r, rc.detached, C.st.loc.kind, C.w.dirty, C.w.shown.share ?? null, shows(C, 'Neuloženo v záloze.')], [true, 'differs', 'memory', true, null, 1]);
  }
  // … and one bound without its file being read takes the lock when it is free
  {
    const D = make('SD3');
    const p = projectNamed('Pryc', 'Ze zálohy.');
    p.share = { pid: 'pLok', owner: 'uT' };
    await D.opener.openBackupData({ project: p, loc: { kind: 'local', dir: `${ROOT}/Pryc`, file: 'Pryc.aidraft.json' }, name: 'Pryc', dirty: false, pending: true, at: 1 } as never);
    eq('#581 S3: bound from the backup – the lock is taken', [D.st.lockState, editLock(pathOf('Pryc'))], ['own', 'SD3']);
  }

  // S4: sharing turned on while another window has the file open; its last words are not lost, the sharing stays in the file
  {
    const path = file('Zapnuti', false);
    const [A, B, C] = [make('SA4'), make('SB4'), make('SC4')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    B.type('Poslední slova B.');
    eq('#581 S4: this window may share it', [await A.st.claimShared(), A.st.lockState], [true, 'own']);
    await C.opener.openPath(path);
    eq('#581 S4: a window opening it before the sharing is in the file is read-only too', C.st.lockState, 'elsewhere');
    await A.share(true);
    await A.st.save();
    await until('B read-only', () => B.st.lockState === 'elsewhere');
    eq('#581 S4: B saved what was typed and is read-only', [n(files.get(path), 'Poslední slova B.'), B.st.pending, B.st.readOnly], [1, false, true]);
    A.type('Dál A.');
    await A.st.save();
    eq('#581 S4: A has it too, the file is shared', [shows(A, 'Poslední slova B.'), n(files.get(path), 'Dál A.'), shareOf(path)], [1, 1, 'pLok']);
    eq('#581 S4: the other window can’t share it a second time', await B.st.claimShared(), false);
    // S5: sharing ended – once saved, every window may edit again
    await A.share(false);
    await until('B offered', () => B.st.lockState === 'free');
    eq('#581 S5: sharing ended – the file says so, no lock', [shareOf(path), A.st.lockState, editLock(path)], [null, 'none', null]);
    eq('#581 S5: the other window continues without a lock', [await B.take(), B.st.lockState, B.st.readOnly, shows(B, 'Dál A.')], [null, 'none', false, 1]);
    await wait(80); // the lock B held for a moment is told to A and settles
    eq('#581 S5: … and the first window stays editable (not shared any more)', [A.st.lockState, A.st.readOnly], ['none', false]);
    A.type('Po sdílení A.');
    B.type('Po sdílení B.');
    eq('#581 S5: both edit and merge again', [await A.st.save(), await B.st.save(), n(files.get(path), 'Po sdílení A.'), n(files.get(path), 'Po sdílení B.')], [true, true, 1, 1]);
  }
  // Sharing ended, but the file can't be saved at that moment: the lock goes with the later save
  {
    const path = file('Konec');
    const A = make('SAk');
    await A.opener.openPath(path);
    failWrites.add(path);
    await A.share(false);
    const held = editLock(path);
    failWrites.delete(path);
    eq('#581 S5: not saved – still locked; saved later – free', [held, await A.st.save(), shareOf(path), A.st.lockState, editLock(path) ?? null], ['SAk', true, null, 'none', null]);
  }
  // The lock of a file that isn't shared, held elsewhere for another reason: both windows go on editing (D-074)
  {
    const path = file('Nesdileny', false);
    const A = make('SAn');
    await A.opener.openPath(path);
    const other = new ProjectLocks(lh.client('SOn'), lb.client('SOn'), { ackMs: 10_000, readyMs: 10_000, acquireMs: 5000, settleMs: 20 });
    const held = await other.acquire(localLockKey(path, ''), 1000);
    await wait(80); // told to A and settled
    A.type('Nesdílené A.');
    eq('#581 S5: not shared – the other window’s lock never makes this one read-only', [held, editLock(path), A.st.lockState, A.st.readOnly, await A.st.save(), n(files.get(path), 'Nesdílené A.')], [true, 'SOn', 'none', false, true, 1]);
    other.release(localLockKey(path, ''));
  }
  // A Bible entry being edited in the other window: waited for, never dropped
  {
    const path = file('Bible', false);
    const [A, B] = [make('SAb'), make('SBb')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    B.w.bible = true;
    await A.st.claimShared();
    await A.share(true);
    await A.st.save();
    eq('#581 S4: a Bible entry edited in B – B stays editable (not live)', [B.st.readOnly, B.w.live], [false, false]);
    B.type('Položka Bible.');
    B.w.bible = false;
    await until('B read-only after the entry', () => B.st.lockState === 'elsewhere');
    eq('#581 S4: … then read-only, the entry in the file, still shared', [n(files.get(path), 'Položka Bible.'), shareOf(path)], [1, 'pLok']);
  }
  // … also when the sharing window renames the project meanwhile
  {
    const path = file('Bible stara', false);
    const [A, B] = [make('SAc'), make('SBc')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    B.w.bible = true;
    await A.st.claimShared();
    await A.share(true);
    await A.st.save();
    await A.st.rename('Bible nova');
    await until('B followed the rename', () => B.st.name === 'Bible nova');
    B.w.bible = false;
    await until('B read-only at the new path', () => B.st.lockState === 'elsewhere');
    eq('#581 S4: renamed while an entry was waited for – still one window edits', [A.st.lockState, B.st.readOnly, editLock(pathOf('Bible nova'))], ['own', true, 'SAc']);
  }
  // Sharing turned on again while the save that gives the lock up still runs: the lock stays
  {
    const path = file('Znovu sdilet', false);
    const A = make('SAr');
    await A.opener.openPath(path);
    await A.st.claimShared();
    A.type('Pomalé uložení.');
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    writeGate = { when: (_p, t) => t.includes('Pomalé uložení.'), reached, release: new Promise<void>((r) => (release = r)) };
    const ending = A.st.unshared();
    await atWrite;
    const again = A.st.claimShared();
    release();
    await ending;
    eq('#581 S5: shared again during the last save – the lock is kept', [await again, A.st.lockState, editLock(path)], [true, 'own', 'SAr']);
  }
  // Sharing turned on: what the other window typed is in this one before the shared copy is made
  {
    const path = file('Predtim', false);
    const [A, B] = [make('SAp'), make('SBp')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    B.type('Před sdílením B.');
    eq('#581 S4: claimed – A already shows what B typed', [await A.st.claimShared(), shows(A, 'Před sdílením B.')], [true, 1]);
  }
  // Renamed while the sharing is being turned on: not shared then, and the lock doesn't stay at the new path
  {
    const path = file('Prejmenovat hned', false);
    const A = make('SAh');
    await A.opener.openPath(path);
    const claiming = A.st.claimShared();
    await until('A holds the lock', () => A.st.lockState === 'own');
    await A.st.rename('Prejmenovany hned');
    eq('#581 S4: renamed while turning the sharing on – not claimed', [await claiming, A.st.name], [false, 'Prejmenovany hned']);
    await until('the lock given up', () => A.st.lockState === 'none');
    eq('#581 S4: … no lock left at either path', [A.st.readOnly, editLock(path), editLock(pathOf('Prejmenovany hned'))], [false, null, null]);
  }
  // Sharing ended while another window asks for the editing and the save fails: refused, given up after a later save
  {
    const path = file('Konec pri predani');
    const [A, B] = [make('SAq'), make('SBq')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    A.type('Před předáním.');
    failWrites.add(path);
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    writeGate = { when: (_p, t) => t.includes('Před předáním.'), reached, release: new Promise<void>((r) => (release = r)) };
    const asking = B.st.takeOver();
    await atWrite;
    eq('#581 S5: A hands over', A.st.lockState, 'handing');
    const ending = A.share(false);
    release();
    await ending;
    const r = await asking;
    failWrites.delete(path);
    eq('#581 S5: hand-over refused – still held', [r.ok, A.st.lockState], [false, 'own']);
    const saved = await A.st.save();
    await until('B, waiting for the lock, let it go', () => editLock(path) === null); // told it is free: holds it for a moment only
    eq('#581 S5: … given up with the save that succeeds', [saved, shareOf(path), A.st.lockState, editLock(path)], [true, null, 'none', null]);
  }
  // The file got a new version while this window waited for the lock: read again
  {
    const path = file('Znovu');
    const B = make('SBz');
    const key = localLockKey(path, '');
    let free!: () => void;
    void lh.client('SHz').request(lockName.edit(key), {}, () => new Promise<void>((r) => (free = r)));
    await wait(0);
    const opening = B.opener.openPath(path);
    await until('B waits for the lock', () => lh.waiters(lockName.edit(key)) === 1);
    const p = JSON.parse(files.get(path)!) as Project;
    p.blocks.push({ id: 'zn1', type: 'action', text: 'Poslední uložení držitele.' });
    writeFile(path, JSON.stringify(p));
    free();
    await opening;
    eq('#581 S1: opened with what the last holder saved', [B.st.lockState, shows(B, 'Poslední uložení držitele.')], ['own', 1]);
    // The device's storage stops working: the file is still saved
    const get = db.docs.get;
    (db.docs as unknown as { get: unknown }).get = () => Promise.reject(new Error('úložiště nejde číst'));
    B.type('Bez úložiště.');
    const ok = await B.st.save();
    (db.docs as unknown as { get: unknown }).get = get;
    eq('#581 S7: unreadable device storage never stops saving the file', [ok, n(files.get(path), 'Bez úložiště.')], [true, 1]);
  }
  // A save of a window that didn't hear of the sharing (merged or equal content) never takes it out of the file
  {
    const path = file('Neslysi', false);
    const [A, B] = [make('SA5'), make('SB5')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    lb.mute('SB5');
    await A.st.claimShared();
    await A.share(true);
    await A.st.save();
    await B.st.save();
    const same = shareOf(path);
    B.type('Neslyšel.');
    await B.st.save();
    B.type('Ani podruhé.');
    await B.st.save();
    eq('#581 S4: a deaf window’s save keeps the sharing in the file', [same, shareOf(path), n(files.get(path), 'Neslyšel.')], ['pLok', 'pLok', 1]);
  }
  // … not saved when the sharing starts: kept as a copy
  {
    const path = file('Neulozi', false);
    const [A, B] = [make('SA6'), make('SB6')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    B.type('Neuložitelné B.');
    failContent.add('Neuložitelné B.');
    await A.st.claimShared();
    await until('B lost', () => B.st.lockNote === 'lost' && B.st.lostCopy === 'copy');
    failContent.delete('Neuložitelné B.');
    eq('#581 S4: what could not be saved is kept as a copy', [B.w.copies.length, B.w.copies[0]?.includes('Neuložitelné B.'), B.st.readOnly, B.st.pending], [1, true, true, false]);
  }

  // S6: renamed by the window that edits it – the lock goes with it, the other follows read-only
  {
    const path = file('Prejm');
    const [A, B] = [make('SA7'), make('SB7')];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    await A.st.rename('Prejm2');
    await until('B followed', () => B.st.name === 'Prejm2');
    await wait(60); // longer than the watch settles: B must not be offered the old path's lock
    eq('#581 S6: renamed – A still edits, B still read-only, one lock at the new path', [A.st.lockState, B.st.lockState, editLock(path), editLock(pathOf('Prejm2'))], ['own', 'elsewhere', null, 'SA7']);
    A.type('Po přejmenování.');
    eq('#581 S6: … saved, then taken over there', [await A.st.save(), await B.take(), B.st.lockState, shows(B, 'Po přejmenování.')], [true, null, 'own', 1]);
    await B.st.createLocal('Kopie sdileneho', ROOT);
    await until('the old lock free', () => editLock(pathOf('Prejm2')) === null);
    eq('#581 S6: Save as – the lock of the new file, the old one free', [B.st.lockState, editLock(pathOf('Prejm2')), editLock(pathOf('Kopie sdileneho'))], ['own', null, 'SB7']);
  }

  // S7: a window that doesn't answer: taken over by force – its later save never reaches the file
  {
    const path = file('Vynucene');
    const [A, B] = [make('SA8'), make('SB8', 100)];
    await A.opener.openPath(path);
    await B.opener.openPath(path);
    lb.mute('SA8');
    lh.holdLosses('SA8');
    A.type('Zamrzlé A.');
    eq('#581 S7: no answer', (await B.take()) === NO_ANSWER, true);
    eq('#581 S7: forced', [await B.take(true), B.st.lockState], [null, 'own']);
    const before = files.get(path);
    // A wakes up: its save runs before it learns that it lost the lock
    eq('#581 S7: the old window’s save is refused, the file untouched', [await A.st.save(), files.get(path) === before], [false, true]);
    await until('A lost', () => A.st.lostCopy === 'copy');
    eq('#581 S7: its work is in a copy, it is read-only and not live', [A.w.copies.length, A.w.copies[0]?.includes('Zamrzlé A.'), A.st.lockNote, A.st.readOnly, A.w.live], [1, true, 'lost', true, false]);
  }

  // S8: an opening that fails or is cancelled gives the lock up; the project open before keeps its own
  {
    const path = file('Puvodni');
    const other = file('Druhy');
    const [A, B] = [make('SA9'), make('SB9')];
    await A.opener.openPath(path);
    await B.st.openLocal(other, undefined, () => false).catch(() => undefined);
    eq('#581 S8: declined – no lock left', editLock(other), null);
    const snap = A.st.snapshot();
    A.st.set({ kind: 'local', dir: `${ROOT}/Druhy`, file: 'Druhy.aidraft.json' }, 'Druhy');
    A.st.restoreAfterFailedOpen(snap, false);
    await until('A back', () => A.st.lockState === 'own');
    eq('#581 S8: back in the previous project with its lock', [editLock(path), A.st.readOnly, A.w.back], ['SA9', false, 1]);
  }

  // main.ts can't run here: its wiring by its source
  {
    const main = readProjectFile('src/main.ts');
    eq('#581 main.ts: the lock is asked for before sharing and given up after it', [main.includes('claimShared: () => store.claimShared(),'), /if \(!share\) void store\.unshared\(\);/.test(main), main.includes('mayOpenOwn: () => !store.readOnly,')], [true, true, true]);
    const cmd = main.slice(main.indexOf('async function cmdTakeOver()'), main.indexOf("$('#lock-take').addEventListener"));
    eq('#581 main.ts: „Převzít úpravy“ works for a local file too', [cmd.includes('store.editKey'), cmd.includes("loc.kind === 'drive' ? loc.fileId : loc"), cmd.includes("store.loc.kind !== 'drive'")], [true, true, false]);
  }
}

// D-080: a Drive project's device copy, merge base and saves are an account's.
{
  const { setCurrentAccount: setAcc, db: qdb, getDoc: gd, putDoc: pd } = await import('../src/local/db');
  const F = 'dAcc1';
  const D0 = JSON.stringify(projectNamed('Sdílený soubor', 'Základ.'));
  let onDrive = D0;
  let ver = 1;
  const uploads: string[] = [];
  /** File ids uploaded, in order (the fake Drive is one file for all ids: a stray upload is visible). */
  const upIds: string[] = [];
  const io = {
    version: async () => String(ver),
    read: async () => onDrive,
    upload: async (_id: string, c: string) => {
      if (!connectivity.online) throw new Error('offline');
      upIds.push(_id);
      onDrive = c;
      ver++;
      uploads.push(c);
      return { version: String(ver) };
    },
    open: async () => {
      if (!connectivity.online) throw new Error('offline');
      return { file: { name: 'Sdileny.aidraft.json', modifiedTime: new Date().toISOString(), version: String(ver) }, content: onDrive, folderId: 'f' };
    },
    copy: async () => ({}),
  };
  let shown: Project = projectNamed('nic', 'nic');
  const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = m; } }, io);
  const texts = (c: string | undefined) => (c ? (JSON.parse(c) as Project).blocks.map((b) => b.text) : []);
  let typed = 0;
  const typeIn = (text: string) => {
    shown = { ...shown, blocks: [...shown.blocks, { id: `acc${++typed}`, type: 'action', text }] };
  };
  const drain = async () => {
    for (let i = 0; i < 8 && (await qdb.sync_queue.where('key').equals(F).count()); i++) await syncQueue.flush();
  };

  // A opens online, then edits offline: saved only under A.
  setAcc('uA');
  connectivity.report(true);
  shown = normalizeProject(JSON.parse(await st.openDrive(F)));
  connectivity.report(false);
  typeIn('Úprava účtu A.');
  await st.save();
  eq('D-080: saved under A – A\'s copy and queued item, nothing without an account', [texts((await gd(`cache:drive:uA:${F}`))?.content).includes('Úprava účtu A.'), (await qdb.sync_queue.where('key').equals(F).toArray()).map((i) => i.uid)], [true, ['uA']]);

  // B signs in on the same device and opens the same file online: Drive's version, never A's unsent copy.
  setAcc('uB');
  eq('D-080: another account signed in – A\'s project read-only here', [st.accountLocked, st.readOnly], [true, true]);
  connectivity.report(true);
  shown = normalizeProject(JSON.parse(await st.openDrive(F)));
  eq('D-080: B sees the version on Drive, not A\'s unsent edit', texts(JSON.stringify(shown)).includes('Úprava účtu A.'), false);
  eq('D-080: A\'s copy and base untouched by B', [texts((await gd(`cache:drive:uA:${F}`))?.content).includes('Úprava účtu A.'), (await gd(`base:drive:uA:${F}`))?.version], [true, '1']);
  typeIn('Úprava účtu B.');
  await st.save();
  await drain();
  eq('D-080: B\'s save uploaded without A\'s edit; A\'s item still waits', [uploads.length, texts(onDrive).includes('Úprava účtu B.'), texts(onDrive).includes('Úprava účtu A.'), (await qdb.sync_queue.where('key').equals(F).toArray()).map((i) => i.uid)], [1, true, false, ['uA']]);

  // A is back: its snapshot merged against ITS base – B's work stays.
  setAcc('uA');
  syncQueue.accountChanged();
  await drain();
  eq('D-080: A\'s snapshot delivered merged – both edits on Drive, B\'s base untouched', [texts(onDrive).includes('Úprava účtu A.'), texts(onDrive).includes('Úprava účtu B.'), await qdb.sync_queue.where('key').equals(F).count(), (await gd(`base:drive:uB:${F}`))?.version], [true, true, 0, '2']);
  eq('D-080: no Drive save without an account was ever queued', (await qdb.sync_queue.toArray()).filter((i) => i.kind === 'drive-save' && !i.uid).length, 0);

  // Signed out with a change typed but not saved yet: saved under A first, then read-only.
  connectivity.report(false);
  shown = normalizeProject(JSON.parse(await st.openDrive(F)));
  typeIn('Rozepsáno před odhlášením.');
  st.changed();
  setAcc(null);
  await wait(50);
  eq('D-080: signed out – the typed change saved under A, the project read-only', [st.readOnly, (await qdb.sync_queue.where('key').equals(F).toArray()).some((i) => i.uid === 'uA' && texts(i.payload as string).includes('Rozepsáno před odhlášením.'))], [true, true]);
  const before = await qdb.sync_queue.where('key').equals(F).count();
  await st.save();
  eq('D-080: signed out – nothing queued without an account', [(await qdb.sync_queue.where('key').equals(F).count()) - before, (await qdb.sync_queue.toArray()).filter((i) => i.kind === 'drive-save' && !i.uid).length], [0, 0]);
  setAcc('uA');
  connectivity.report(true);
  await drain();
  eq('D-080: A back – the change saved at sign-out reaches Drive', texts(onDrive).includes('Rozepsáno před odhlášením.'), true);

  // Not signed in: a Drive project is not opened (nothing read or written on the device).
  setAcc(null);
  const err = await st.openDrive(F).then(() => null, (e: unknown) => e);
  eq('D-080: not signed in – a Drive project is not opened', err instanceof Error, true);

  // Rows of earlier versions (no account): the account that owns the earlier data reads them, another never.
  const G = 'dAcc2';
  const old = JSON.stringify(projectNamed('Starý', 'Stará neodeslaná práce.'));
  await pd({ key: `cache:drive:${G}`, content: old });
  await pd({ key: `base:drive:${G}`, content: D0, version: String(ver) });
  localStorage.setItem('aidraft.cloud.legacyUid', 'uA');
  connectivity.report(false);
  setAcc('uB');
  const eB = await st.openDrive(G).then((c) => c, () => null);
  eq('D-080 legacy: another account never reads the earlier copy', eB ? texts(eB).includes('Stará neodeslaná práce.') : false, false);
  setAcc('uA');
  const eA = await st.openDrive(G).then((c) => c, () => null);
  eq('D-080 legacy: the account owning the earlier data opens it offline (taken over)', [eA ? texts(eA).includes('Stará neodeslaná práce.') : false, (await gd(`legacy:drive:${G}`))?.content], [true, 'uA']);
  eq('D-080 legacy: the earlier rows are never changed', [(await gd(`cache:drive:${G}`))?.content === old, (await gd(`base:drive:${G}`))?.content === D0], [true, true]);
  // T2: after A took them over, B still never reads them.
  setAcc('uB');
  const eB2 = await st.openDrive(G).then((c) => c, () => null);
  eq('D-080 legacy: after A took them over, B still never reads them', eB2 ? texts(eB2).includes('Stará neodeslaná práce.') : false, false);

  // The owner of the earlier data known (uA): another account never takes over an earlier version's
  // item, even when it delivers first – it waits for A (D-080 after G4).
  const H = 'dAcc3';
  await qdb.sync_queue.add({ kind: 'drive-save', key: H, payload: old, timestamp: Date.now(), attempts: 0 });
  setAcc('uB');
  connectivity.report(true);
  const up0 = uploads.length;
  await syncQueue.flush();
  eq('D-080 legacy: owner known – B neither delivers nor takes over the earlier item', [uploads.length - up0, await qdb.sync_queue.where('key').equals(H).count(), !!(await gd(`legacy:drive:${H}`))], [0, 1, false]);
  let stB = { pending: -1 };
  const offB = syncQueue.subscribe((x) => (stB = x));
  offB();
  eq("D-080 legacy: … and doesn't count it as its own", stB.pending, 0);
  // Nobody owns the earlier data: the account that delivers the earlier item takes it over – exactly one.
  // Nobody signed in meanwhile: an outbox pass running in the background (it may take H over for uB)
  // stops at the account check and never uploads H into the test's one shared Drive file.
  setAcc(null);
  localStorage.setItem('aidraft.cloud.legacyUid', '');
  const { driveAcc } = await import('../src/store');
  const [ra, rb] = await Promise.all([driveAcc(H, 'uA'), driveAcc(H, 'uB')]);
  eq('D-080 claim race: exactly one account takes it over, the claim names it', [Number(ra.legacy) + Number(rb.legacy), (await gd(`legacy:drive:${H}`))?.content], [1, ra.legacy ? 'uA' : 'uB']);
  eq('D-080 claim race: decided once', [(await driveAcc(H, 'uA')).legacy, (await driveAcc(H, 'uB')).legacy], [ra.legacy, rb.legacy]);
  await qdb.sync_queue.where('key').equals(H).delete(); // the fake Drive is one file for all ids
  // Nobody owns it, a snapshot of A saved by the previous version (with A's uid) against the earlier base:
  // A takes the earlier base over – merged, no conflict copy (G4 C3).
  const J = 'dAcc7';
  await pd({ key: `base:drive:${J}`, content: onDrive, version: String(ver) });
  const remoteJ = JSON.parse(onDrive) as Project;
  remoteJ.blocks = [...remoteJ.blocks, { id: 'kolegaJ', type: 'action', text: 'Změna kolegy na Disku.' }];
  onDrive = JSON.stringify(remoteJ);
  ver++;
  const mineJ = JSON.parse(await gd(`base:drive:${J}`).then((r) => r!.content!)) as Project;
  mineJ.blocks = [...mineJ.blocks, { id: 'mojeJ', type: 'action', text: 'Moje změna z dřívější verze.' }];
  await qdb.sync_queue.add({ kind: 'drive-save', key: J, payload: JSON.stringify(mineJ), timestamp: Date.now(), attempts: 0, uid: 'uA' });
  let copies = 0;
  const copy0 = io.copy;
  io.copy = async () => {
    copies++;
    return {};
  };
  setAcc('uA');
  const upJ0 = upIds.length;
  for (let i = 0; i < 6 && (await qdb.sync_queue.where('key').equals(J).count()); i++) await syncQueue.flush();
  io.copy = copy0;
  eq("D-080 legacy: A's snapshot of the previous version merged against the earlier base – both changes, no copy", [texts(onDrive).includes('Změna kolegy na Disku.'), texts(onDrive).includes('Moje změna z dřívější verze.'), copies, upIds.slice(upJ0).every((id) => id === J)], [true, true, 0, true]);

  // T3: another account signed in while the project was read – not bound, nothing written for it.
  setAcc('uA');
  const open0 = io.open;
  io.open = async () => {
    const r = await open0();
    setAcc('uB');
    return r;
  };
  const eS = await st.openDrive('dAcc4').then(() => null, (e: unknown) => e).finally(() => (io.open = open0));
  eq('D-080: account changed while reading – not bound, nothing of it under B', [eS instanceof StaleOpen, st.loc.kind === 'drive' && st.loc.fileId === 'dAcc4', !!(await gd('cache:drive:uB:dAcc4')), await qdb.sync_queue.where('key').equals('dAcc4').count()], [true, false, false, 0]);

  // T4: back to A's project after a failed opening under B: A's, read-only until A is back.
  setAcc('uA');
  shown = normalizeProject(JSON.parse(await st.openDrive(F)));
  const snapA = st.snapshot();
  setAcc('uB');
  await st.openDrive('dAcc5');
  st.restoreAfterFailedOpen(snapA, false);
  eq("D-080: back to A's project after a failed opening under B – A's, read-only", [st.loc.kind === 'drive' && st.loc.fileId === F, st.driveAccount, st.accountLocked, st.readOnly], [true, 'uA', true, true]);
  setAcc('uA');
  eq('D-080: … editable again once A is back', [st.accountLocked, st.readOnly], [false, false]);

  // The account changes during a delivery: nothing uploaded with the other account's access (G4 Z2).
  const K2 = 'dAcc8';
  await pd({ key: `base:drive:uA:${K2}`, content: onDrive, version: String(ver) });
  await syncQueue.enqueue('drive-save', K2, JSON.stringify(projectNamed('K2', 'Z účtu A.')), true, 'uA');
  const read0 = io.read;
  io.read = async () => {
    setAcc('uB');
    return read0();
  };
  const v0 = io.version;
  io.version = async () => {
    setAcc('uB');
    return v0();
  };
  const upK = uploads.length;
  await syncQueue.flush();
  io.read = read0;
  io.version = v0;
  eq('D-080: account changed during the delivery – nothing uploaded, the item kept', [uploads.length - upK, (await qdb.sync_queue.where('key').equals(K2).toArray()).map((i) => i.uid)], [0, ['uA']]);
  // … also when it changes only while the changed file is read for the merge (just before the upload).
  setAcc('uA');
  ver++; // Drive changed since the base: read and merged
  io.read = async () => {
    setAcc('uB');
    return read0();
  };
  const upK2 = uploads.length;
  await syncQueue.flush();
  io.read = read0;
  eq('D-080: account changed while merging – nothing uploaded, the item kept', [uploads.length - upK2, (await qdb.sync_queue.where('key').equals(K2).toArray()).every((i) => i.uid === 'uA')], [0, true]);

  // T5: signed out – an earlier version's item neither delivered nor taken over.
  const K = 'dAcc6';
  setAcc(null);
  await qdb.sync_queue.add({ kind: 'drive-save', key: K, payload: old, timestamp: Date.now(), attempts: 0 });
  const upN = uploads.length;
  await syncQueue.flush();
  eq("D-080: signed out – an earlier version's item neither delivered nor taken over", [uploads.length - upN, await qdb.sync_queue.where('key').equals(K).count(), !!(await gd(`legacy:drive:${K}`))], [0, 1, false]);

  // T8: not signed in – no Drive project created, nothing requested.
  const n0 = network;
  const eC = await st.createDrive('Bez účtu').then(() => null, (e: unknown) => e);
  eq('D-080: not signed in – no Drive project created, nothing requested', [(eC as Error | null)?.message, network - n0], ['Pro projekt na Google Disku se přihlaste účtem Google.', 0]);

  localStorage.removeItem('aidraft.cloud.legacyUid');
  await qdb.sync_queue.where('key').anyOf(F, G, H, J, K, K2, 'dAcc4', 'dAcc5').delete();
  connectivity.report(false);
  setAcc('uT');
}

// D-082: a new Drive project tried again by hand after an unfinished attempt (timed out, offline) reuses
// that attempt's generated IDs – what it made on Drive is taken over, no second "<name> (2)"
{
  const { DriveTimeout, DriveError, DRIVE_FULL_MSG } = await import('../src/cloud/drive');
  type Ids = { folder: string; file: string };
  type Reuse = { ids?: Ids; known?: string[]; onPending?: (ids: Ids, sum: string) => unknown };
  const seen: { file: string; known: string[] }[] = [];
  const contents: string[] = [];
  let outcome: 'timeout' | 'offline' | 'refused' | 'busy' | 'gone' | 'bad' | 'full' | 'rate' | 'limit' | 'ok' = 'timeout';
  let n = 0;
  let gate: Promise<void> | null = null;
  const order: string[] = [];
  const io = {
    version: async () => '1',
    read: async () => '{}',
    upload: async () => ({ version: '1' }),
    create: async (name: string, content: string, _t?: string, reuse: Reuse = {}) => {
      order.push(`start ${name}`);
      seen.push({ file: reuse.ids?.file ?? 'new', known: reuse.known ?? [] });
      contents.push(content);
      const ids = reuse.ids ?? { folder: `cf${++n}`, file: `cp${n}` };
      await reuse.onPending?.(ids, `sum:${content.length}:${n}`);
      if (gate) await gate;
      order.push(`end ${name}`);
      if (outcome === 'timeout') throw new DriveTimeout(60_000);
      if (outcome === 'offline') throw new Error('Failed to fetch');
      if (outcome === 'busy') throw new DriveError('User rate limit exceeded.', 403);
      if (outcome === 'refused') throw new DriveError('The user does not have sufficient permissions for this file.', 403);
      if (outcome === 'gone') throw new DriveError('zmizel', 409);
      if (outcome === 'bad') throw new DriveError('Invalid value for id', 400);
      // #185: Drive's reason decides, whatever the message says
      if (outcome === 'full') throw new DriveError(DRIVE_FULL_MSG, 403, 'storageQuotaExceeded');
      if (outcome === 'rate') throw new DriveError('Google Disk: Too many requests.', 403, 'userRateLimitExceeded');
      if (outcome === 'limit') throw new DriveError('Google Disk: Too many items.', 403, 'activeItemCreationLimitExceeded');
      return { file: { id: ids.file, version: '1' }, folderId: ids.folder, name };
    },
  };
  const P = projectNamed('Ručně', 'Text.');
  const qc = new ProjectStore({ project: () => P, changed() {}, setRev() {}, applyMerged() {} }, io);
  const pend = async () => (await getDoc('pending:drive:uT'))?.content;
  const fail = (p: Promise<unknown>) => p.then(() => 'ok', (e: unknown) => (e as Error).constructor.name);

  const a = await fail(qc.createDrive('Ručně'));
  outcome = 'offline';
  const b = await fail(qc.createDrive('Ručně'));
  outcome = 'busy';
  const b2 = await fail(qc.createDrive('Ručně'));
  outcome = 'ok';
  const c = await fail(qc.createDrive('Ručně'));
  eq("create by hand: the unfinished attempt's IDs (and what its attempts sent) used again until it succeeds, then forgotten", [
    a,
    b,
    b2,
    c,
    seen.map((s) => `${s.file}/${s.known.length}`),
    await pend(),
  ], ['DriveTimeout', 'Error', 'DriveError', 'ok', ['new/0', 'cp1/1', 'cp1/2', 'cp1/3'], undefined]);
  eq('create: the new file is known on this device (base and copy written)', [!!(await getDoc('base:drive:uT:cp1'))?.content, !!(await getDoc('cache:drive:uT:cp1'))?.content], [true, true]);

  // #654: nothing changed since = byte for byte the same content (an interrupted upload goes on); a change, another
  // name or after a finished one = its own stamp
  {
    const n0 = n;
    n = 100; // its own IDs
    const work = projectNamed('Velký', 'Text.');
    const qw = new ProjectStore({ project: () => work, changed() {}, setRev() {}, applyMerged() {} }, io);
    const tick = () => new Promise((r) => setTimeout(r, 5));
    contents.length = 0;
    outcome = 'offline';
    for (let i = 0; i < 3; i++) {
      if (i === 2) work.blocks[0].text += ' Změna.';
      await fail(qw.createDrive('Velký'));
      await tick();
    }
    outcome = 'ok';
    await fail(qw.createDrive('Velký'));
    await tick();
    outcome = 'offline';
    await fail(qw.createDrive('Velký'));
    await tick();
    await fail(qw.createDrive('Velký 2'));
    const revs = contents.map((x) => JSON.stringify((JSON.parse(x) as { rev: unknown }).rev));
    eq('#654 create by hand: the same content again until something changes or it is finished', [contents[1] === contents[0], contents[2].includes('Změna.'), contents[3] === contents[2], new Set(revs).size], [true, true, true, 4]);
    await deleteDocs('pending:drive:uT');
    n = n0;
  }

  // Another name, IDs gone on Drive (409) or refused for good (403), a day later, a file this device
  // knows, or another project with the same name (no block in common): new IDs
  seen.length = 0;
  outcome = 'timeout';
  await fail(qc.createDrive('Ručně'));
  await fail(qc.createDrive('Jiný název'));
  outcome = 'gone';
  await fail(qc.createDrive('Jiný název'));
  const afterGone = await pend();
  outcome = 'timeout';
  await fail(qc.createDrive('Odmítnutý'));
  outcome = 'refused';
  await fail(qc.createDrive('Odmítnutý'));
  const afterRefused = await pend();
  outcome = 'timeout';
  await fail(qc.createDrive('Bez názvu'));
  const other = newProject(); // a new project: its own random block IDs
  const qo = new ProjectStore({ project: () => other, changed() {}, setRev() {}, applyMerged() {} }, io);
  await fail(qo.createDrive('Bez názvu'));
  await fail(qc.createDrive('Bez názvu'));
  outcome = 'timeout';
  await fail(qc.createDrive('Starý'));
  const old = JSON.parse((await pend()) ?? '{}') as { at: number };
  await putDoc({ key: 'pending:drive:uT', content: JSON.stringify({ ...old, at: Date.now() - 25 * 3600_000 }) });
  await fail(qc.createDrive('Starý'));
  const known = (JSON.parse((await pend()) ?? '{}') as { ids: Ids }).ids.file;
  await putDoc({ key: `cache:drive:uT:${known}`, content: '{}' });
  await fail(qc.createDrive('Starý'));
  eq('create by hand: another name, IDs gone or refused, another project, a day later, or a file known here -> new IDs', [seen.map((s) => s.file), afterGone, afterRefused], [
    ['new', 'new', 'cp3', 'new', 'cp4', 'new', 'new', 'new', 'new', 'new', 'new'],
    undefined,
    undefined,
  ]);
  await deleteDocs('pending:drive:uT', `cache:drive:uT:${known}`);
  outcome = 'timeout';
  await fail(qc.createDrive('Ručně'));
  outcome = 'bad';
  await fail(qc.createDrive('Ručně'));
  eq('create by hand: IDs refused as invalid (400) -> forgotten', await pend(), undefined);
  // #185: Drive full – the IDs are kept (Drive may have made the folder): used again once there is room
  seen.length = 0;
  outcome = 'timeout';
  await fail(qc.createDrive('Plný'));
  outcome = 'full';
  const eFull = await qc.createDrive('Plný').then(() => null, (e: unknown) => e as Error);
  const afterFull = await pend();
  outcome = 'ok';
  await fail(qc.createDrive('Plný'));
  eq('create by hand: Drive full -> the error kept, the IDs kept and used again once there is room', [
    eFull?.message,
    !!afterFull,
    seen.map((s) => s.file),
    seen[1].file === seen[2].file && seen[1].file !== 'new',
  ], [DRIVE_FULL_MSG, true, ['new', seen[0].file === 'new' ? seen[1].file : '', seen[1].file], true]);
  // A rate limit whose message names no limit: Drive's reason decides – the IDs kept
  await deleteDocs('pending:drive:uT');
  seen.length = 0;
  outcome = 'timeout';
  await fail(qc.createDrive('Pomalý'));
  outcome = 'rate';
  await fail(qc.createDrive('Pomalý'));
  const afterRate = await pend();
  eq('create by hand: a refusal with a passing reason (message without "limit") keeps the IDs', [!!afterRate, seen[1].file === seen[0].file || seen[0].file === 'new', seen[1].file !== 'new'], [true, true, true]);
  await deleteDocs('pending:drive:uT');
  // A limit on items (the folder may be made already): the IDs kept for the next attempt
  outcome = 'timeout';
  await fail(qc.createDrive('Limit'));
  outcome = 'limit';
  await fail(qc.createDrive('Limit'));
  eq('create by hand: a limit on items keeps the IDs', !!(await pend()), true);
  await deleteDocs('pending:drive:uT');

  // Projects whose block IDs were filled in on load (block~0 …, the same in any such file): never taken
  // as "the same project"
  const filled = (text: string) => {
    const f = newProject([{ id: 'block~0', type: 'scene', text }]);
    return new ProjectStore({ project: () => f, changed() {}, setRev() {}, applyMerged() {} }, io);
  };
  seen.length = 0;
  outcome = 'timeout';
  await fail(filled('INT. A').createDrive('Import'));
  await fail(filled('INT. B').createDrive('Import'));
  eq('create by hand: filled-in block IDs never match another project', seen.map((s) => s.file), ['new', 'new']);
  await deleteDocs('pending:drive:uT');

  // Two windows creating at once: one after the other (the second never runs on the first's IDs mid-way)
  const lh = new FakeLockHub();
  const lb = new FakeBusHub();
  const w1 = new ProjectStore({ project: () => P, changed() {}, setRev() {}, applyMerged() {} }, io, { locks: new ProjectLocks(lh.client('c1'), lb.client('c1')) });
  const w2 = new ProjectStore({ project: () => P, changed() {}, setRev() {}, applyMerged() {} }, io, { locks: new ProjectLocks(lh.client('c2'), lb.client('c2')) });
  order.length = 0;
  outcome = 'ok';
  let open!: () => void;
  gate = new Promise<void>((r) => (open = r));
  const p1 = fail(w1.createDrive('Okna'));
  await new Promise((r) => setTimeout(r, 30));
  const p2 = fail(w2.createDrive('Okna'));
  await new Promise((r) => setTimeout(r, 30));
  const during = [...order];
  open();
  gate = null;
  eq('create: two windows – the second starts only after the first ends', [during, await p1, await p2, order], [['start Okna'], 'ok', 'ok', ['start Okna', 'end Okna', 'start Okna', 'end Okna']]);
  await deleteDocs('pending:drive:uT');
}

// #34 / D-096: nothing is lost between a save, a merge with Drive and switching projects.
{
  const has = (c: string | undefined, id: string) => !!c && (JSON.parse(c) as Project).blocks.some((b) => b.id === id);
  const add = (p: Project, id: string): Project => ({ ...p, blocks: [...p.blocks, { id, type: 'action', text: `Text ${id}.` }] });
  // The global queue's Drive handler (another test store's) stays out of these scenarios: each has its own queue.
  syncQueue.register('drive-save', async () => {
    throw new NotReady('test');
  });
  /** A queue whose enqueue can be held (a save then stops between its device copy and its outbox item). */
  class HeldQueue extends SyncQueue {
    hold: Promise<void> | null = null;
    async enqueue(...a: Parameters<InstanceType<typeof SyncQueue>['enqueue']>) {
      const h = this.hold;
      this.hold = null;
      if (h) await h;
      return super.enqueue(a[0], a[1], a[2], a[3], a[4], a[5]);
    }
    /** Done with: its handler (another scenario's store) never delivers the next scenarios' items. */
    retire() {
      this.register('drive-save', async () => {
        throw new NotReady('test');
      });
    }
  }
  /** One file on a fake Drive (another file's leftover item in the shared outbox is not delivered here). */
  function fakeDrive(content: string, version: string, file?: string) {
    const d = { content, version, uploads: [] as string[] };
    const io = {
      version: async (id: string) => {
        if (file && id !== file) throw new NotReady('jiný soubor');
        return d.version;
      },
      read: async () => d.content,
      upload: async (_id: string, c: string) => {
        d.uploads.push(c);
        d.content = c;
        d.version = String(Number(d.version) + 1);
        return { version: d.version };
      },
      copy: async () => undefined,
    };
    return { d, io };
  }
  async function deliverAll(q: InstanceType<typeof SyncQueue>, id: string) {
    connectivity.report(true);
    for (let i = 0; i < 8; i++) {
      await q.flush();
      await wait(10);
      if (!(await outbox(id)).length) break;
    }
    connectivity.report(false);
  }
  const base = projectNamed('Sloučení', 'Základ.');
  const baseS = JSON.stringify(base);
  const remote = JSON.stringify(add(base, 'r34'));
  const mine = add(base, 'm34');

  // ---- point 2: a change made while saving stays unsaved; flush saves it before switching
  await openA();
  let reached!: () => void;
  let release!: () => void;
  let atWrite = new Promise<void>((r) => (reached = r));
  writeGate = { when: (_p, t) => t.includes('x34'), reached, release: new Promise<void>((r) => (release = r)) };
  open = add(open, 'x34');
  store.changed();
  let s = store.save();
  await atWrite;
  open = add(open, 'y34');
  store.changed();
  release();
  await s;
  eq('#34 local: a change made while saving keeps the project unsaved', store.pending, true);
  eq('#34 local: flush before switching writes it into the file', [await store.flush(), has(files.get(pathOf('Alfa')), 'y34'), store.pending], [true, true, false]);
  // flush during a running save: waits for it, then saves what came meanwhile
  atWrite = new Promise<void>((r) => (reached = r));
  writeGate = { when: (_p, t) => t.includes('x35'), reached, release: new Promise<void>((r) => (release = r)) };
  open = add(open, 'x35');
  store.changed();
  s = store.save();
  await atWrite;
  const f = store.flush();
  open = add(open, 'y35');
  store.changed();
  release();
  eq('#34 local: flush during a save saves the change made meanwhile too', [await f, await s, has(files.get(pathOf('Alfa')), 'y35'), store.pending], [true, true, true, false]);
  open = add(open, 'z35');
  store.changed();
  eq('#34 local: a save with no change meanwhile leaves the project saved', [await store.save(), store.pending], [true, false]);
  store.set({ kind: 'memory' }, 'Bez názvu');
  eq('#34: flush of a project in memory has nothing to do', await store.flush(), true);

  // ---- point 2 on Drive: the change made while queuing is queued by flush (offline, no network wait)
  {
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(baseS, '1', 'd34p');
    let shown: Project = base;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged() {} }, io, { queue: q });
    st.set({ kind: 'drive', fileId: 'd34p', folderId: null }, 'Sloučení');
    let go!: () => void;
    q.hold = new Promise<void>((r) => (go = r));
    shown = add(shown, 'x36');
    st.changed();
    const sv = st.save();
    await wait(5);
    shown = add(shown, 'y36');
    st.changed();
    go();
    await sv;
    eq('#34 Drive: a change made while queuing keeps the project unsaved', st.pending, true);
    const t0 = Date.now();
    eq('#34 Drive: flush queues it (device copy too) without waiting for the network', [await st.flush(), has((await outbox('d34p')).pop(), 'y36'), has(await cached('d34p'), 'y36'), Date.now() - t0 < 1000], [true, true, true, true]);
    st.set({ kind: 'memory' }, 'x');
    q.retire();
    await q.discard('drive-save', 'd34p');
  }

  // ---- point 1: after a shown merge Drive gets one upload; typed meanwhile is uploaded
  for (const typed of [false, true]) {
    const id = typed ? 'd34b' : 'd34a';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(remote, '2', id);
    let shown: Project = mine;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = typed ? add(m, 't34') : m; } }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await deliverAll(q, id);
    const b = await getDoc(`base:drive:uT:${id}`);
    if (!typed) {
      eq('#34 Drive: after a shown merge one upload with both changes, outbox empty', [d.uploads.length, has(d.content, 'r34'), has(d.content, 'm34'), await outbox(id)], [1, true, true, []]);
      eq('#34 Drive: the skipped upload leaves the base as Drive has it, the device copy = base', [b?.version, b?.content === d.content, (await cached(id)) === d.content], [d.version, true, true]);
    } else {
      eq('#34 Drive: typed between the merge and the save is uploaded (twice in all)', [d.uploads.length, has(d.content, 't34'), has(d.content, 'r34'), await outbox(id)], [2, true, true, []]);
    }
    st.set({ kind: 'memory' }, 'x');
    q.retire();
  }

  // ---- point 0: a save that took its content before a merge was recorded never replaces it
  {
    const id = 'd34c';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(remote, '2', id);
    let shown: Project = mine;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged() {} }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await st.save(); // this window's own item (it knows it queued it)
    let go!: () => void;
    q.hold = new Promise<void>((r) => (go = r));
    shown = add(shown, 's34');
    const sv = st.save(); // its content (without the merge) and device copy are written, the item waits
    await wait(5);
    // Meanwhile a merge is recorded (as recordDriveMerge: device copy + newest item) and shown.
    const merged = JSON.stringify(add(add(mine, 'r34'), 's34'));
    await db.sync_queue.add({ kind: 'drive-save', key: id, payload: merged, timestamp: Date.now(), attempts: 0, uid: 'uT' });
    await putDoc({ key: `cache:drive:uT:${id}`, content: merged });
    shown = JSON.parse(merged) as Project;
    go();
    await sv;
    await st.flush();
    const last = (await outbox(id)).pop();
    eq('#34 K0: a save from before a recorded merge is never queued over it – saved again with what is shown', [has(last, 'r34'), has(last, 's34'), has(await cached(id), 'r34')], [true, true, true]);
    st.set({ kind: 'memory' }, 'x');
    q.retire();
    await q.discard('drive-save', id);
  }

  // ---- the window between the device copy and the outbox (accepted before, solved now): a save took its
  // content, then a merge was recorded and shown before the save wrote its device copy – that content
  // (without the merge) is never written to the device; a crash before it is queued can't bring it back
  {
    const id = 'd34g';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(remote, '2', id);
    let shown: Project = mine;
    let mergeNow = false;
    const merged = JSON.stringify(add(mine, 'r34'));
    let st!: InstanceType<typeof ProjectStore>;
    st = new ProjectStore(
      {
        project: () => shown,
        changed() {},
        setRev(rev) {
          shown.rev = rev;
          if (!mergeNow) return;
          mergeNow = false;
          // Right after the content was taken: a delivery records the merge (base, device copy, newest item)
          // and shows it – as deliverDriveMerged does (its recorded snapshot is known to the window then).
          void putDoc({ key: `base:drive:uT:${id}`, content: remote, version: '2' });
          void db.sync_queue.add({ kind: 'drive-save', key: id, payload: merged, timestamp: Date.now(), attempts: 0, uid: 'uT' });
          void putDoc({ key: `cache:drive:uT:${id}`, content: merged });
          shown = JSON.parse(merged) as Project;
          (st as unknown as { know(f: string, u: string, c: string): void }).know(id, 'uT', merged);
        },
        applyMerged() {},
      },
      io,
      { queue: q },
    );
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await st.save(); // this window's own item
    // The save takes its content (typed s34, without the merge); the app ends before anything reaches the outbox.
    q.hold = new Promise<void>(() => undefined);
    shown = add(shown, 's34');
    mergeNow = true;
    void st.save();
    await wait(30);
    st.set({ kind: 'memory' }, 'x'); // the window is gone
    q.hold = null;
    q.retire();
    // Opened again later and delivered: the merge (the other device's change) is on Drive.
    const q2 = new HeldQueue({ locks: null, busyMs: () => 20 });
    let shown2: Project = newProject();
    const st2 = new ProjectStore({ project: () => shown2, changed() {}, setRev(rev) { shown2.rev = rev; }, applyMerged(_s, m) { shown2 = m; } }, { ...io, open: async () => ({ file: { name: 'Sloučení.aidraft.json', modifiedTime: new Date().toISOString(), version: d.version }, content: d.content, folderId: null }) }, { queue: q2 });
    connectivity.report(true);
    const got = await st2.openDrive(id, 'Sloučení');
    connectivity.report(false);
    await deliverAll(q2, id);
    eq('#34 crash between the device copy and the outbox during a merge: reopened, the merge is kept and reaches Drive', [has(await cached(id), 'r34'), has(got, 'r34'), has(d.content, 'r34'), has(d.content, 'm34')], [true, true, true, true]);
    st2.set({ kind: 'memory' }, 'x');
    q2.retire();
    await q2.discard('drive-save', id);
  }

  // ---- point 4: the merge can't be shown – detached at once, the merge reaches Drive, nothing goes over it
  {
    const id = 'd34d';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(remote, '2', id);
    let shown: Project = mine;
    let failed = 0;
    let differsSeen: boolean | null = null;
    let st!: InstanceType<typeof ProjectStore>;
    let during: Promise<boolean> | null = null;
    st = new ProjectStore(
      {
        project: () => shown,
        changed() {},
        setRev(rev) { shown.rev = rev; },
        applyMerged() {
          // A save starts right before the failure (its content is the one without the merge).
          shown = add(shown, 'w34');
          during = st.save();
          throw new Error('zobrazení selhalo');
        },
        mergeFailed: (_f, differs) => {
          failed++;
          differsSeen = differs;
        },
      },
      io,
      { queue: q },
    );
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await deliverAll(q, id);
    await (during as Promise<boolean> | null);
    eq('#34 merge not shown: detached as unsaved, told once, the merge on Drive, outbox empty', [st.loc.kind, failed, has(d.content, 'r34'), has(d.content, 'm34'), await outbox(id)], ['memory', 1, true, true, []]);
    eq('#34 merge not shown: text typed only in the window (w34) is told (Save as offered first)', differsSeen, true);
    eq('#34 merge not shown: the save running then queued nothing, the device copy has the merge', [has(await cached(id), 'r34'), has(await cached(id), 'w34')], [true, false]);
    const n = d.uploads.length;
    shown = add(shown, 'v34');
    st.changed();
    await st.save();
    await deliverAll(q, id);
    eq('#34 merge not shown: a later edit never reaches the file on Drive', [d.uploads.length, has(d.content, 'r34'), await outbox(id)], [n, true, []]);
    q.retire();
  }

  // G4 Z5: nothing typed in the window, the merge only adds the other device's text – not told as lost text
  {
    const id = 'd34o';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(remote, '2', id);
    let differsSeen: boolean | null = null;
    const st = new ProjectStore({ project: () => mine, changed() {}, setRev() {}, applyMerged() { throw new Error('zobrazení selhalo'); }, mergeFailed: (_f, df) => void (differsSeen = df) }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await deliverAll(q, id);
    eq('#34 merge not shown: nothing only in the window – reopening is offered first', differsSeen, false);
    q.retire();
  }

  // G4 Z5: the window rewrote a block the merged version also has – told as text the merged version lacks
  {
    const id = 'd34q';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(remote, '2', id);
    let differsSeen: boolean | null = null;
    const shown: Project = { ...mine, blocks: mine.blocks.map((b) => (b.id === 'm34' ? { ...b, text: 'Přepsáno jen v okně.' } : b)) };
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev() {}, applyMerged() { throw new Error('zobrazení selhalo'); }, mergeFailed: (_f, df) => void (differsSeen = df) }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await deliverAll(q, id);
    eq('#34 merge not shown: a block rewritten only in the window is told (Save as offered first)', differsSeen, true);
    q.retire();
  }
  // G4 C3: only a synopsis changed in the window since the snapshot (no block text) – told too
  {
    const id = 'd34r';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(remote, '2', id);
    let differsSeen: boolean | null = null;
    const shown: Project = { ...mine, blocks: mine.blocks.map((b) => (b.id === 'm34' ? { ...b, synopsis: 'Jen v okně.' } : b)) };
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev() {}, applyMerged() { throw new Error('zobrazení selhalo'); }, mergeFailed: (_f, df) => void (differsSeen = df) }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    await deliverAll(q, id);
    eq('#34 G4 C3: work outside the text since the snapshot (a synopsis) is told too (Save as offered first)', differsSeen, true);
    q.retire();
  }

  // #35 G4 Z3: a shown merge keeps another image version this device can't store, nor copy to Drive –
  // detached as unsaved (decided by the user 2026-12-15, D-097): what is shown never replaces the merged version.
  for (const mode of ['fail', 'device', 'copy', 'copythrow', 'copyswitch'] as const) {
    const fails = mode !== 'device';
    const id = { fail: 'd35z', device: 'd35y', copy: 'd35x', copythrow: 'd35w', copyswitch: 'd35v' }[mode];
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(remote, '2', id);
    let st!: InstanceType<typeof ProjectStore>;
    io.copy = (mode === 'copyswitch'
      ? async () => {
          // Another project opened while the copy is made.
          st.set({ kind: 'memory' }, 'Jiný');
          shown = projectNamed('Jiný', 'Jiný projekt.');
          return { id: 'kopie-d35v', name: 'Sloučení (konflikt)' };
        }
      : mode === 'copy' || mode === 'copythrow' ? async () => ({ id: 'kopie-d35x', name: 'Sloučení (konflikt)' }) : async () => {
      throw new Error('Disk nedostupný (test)');
    }) as never;
    let shown: Project = mine;
    let failedSeen = 0;
    let threw = false;
    const more = { found: [], total: 1, deviceOnly: [{ id: `mcz3${id}`, value: 'data:image/png;base64,' + 'Z'.repeat(50), place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }], overflow: false, copies: [], lostEdits: 0, lostBlocks: 0 };
    st = new ProjectStore(
      {
        project: () => shown,
        changed() {},
        setRev(rev) { shown.rev = rev; },
        applyMerged(_s, m) {
          // copythrow: showing the copy's record fails (the merge itself was shown).
          if (mode === 'copythrow' && !threw && (m.mergeConflicts ?? []).some((c) => c.kind === 'copy')) {
            threw = true;
            throw new Error('zobrazení selhalo');
          }
          shown = add(m, 't35');
          return more as never;
        },
        mergeFailed: () => void failedSeen++,
      },
      io,
      { queue: q },
    );
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await q.enqueue('drive-save', id, JSON.stringify(mine), true, 'uT');
    // What the window's saves queue (the save right after the copy must already carry its record).
    const saved: string[] = [];
    const enq = q.enqueue.bind(q);
    q.enqueue = (async (...a: Parameters<typeof enq>) => (saved.push(String(a[2])), enq(...a))) as typeof q.enqueue;
    const put = db.docs.put.bind(db.docs);
    if (fails) (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? Promise.reject(new Error('QuotaExceededError')) : put(row as never));
    await deliverAll(q, id);
    await wait(30);
    // The save right after the copy carries its record (a later upload would join it in anyway).
    const early = saved.length > 0 && ((JSON.parse(saved[0]) as Project).mergeConflicts ?? []).some((c) => c.kind === 'copy');
    await deliverAll(q, id);
    (db.docs as unknown as { put: unknown }).put = put;
    if (mode === 'copyswitch') {
      eq('#35 G4 C4: another project opened while the Drive copy is made never gets its record', [(shown.mergeConflicts ?? []).some((c) => c.kind === 'copy'), shown.blocks.some((b) => b.text === 'Jiný projekt.')], [false, true]);
    } else if (mode === 'copythrow') {
      eq('#35 G4 D1: the copy made, showing its record fails – not detached, saved, the record reaches Drive', [st.loc.kind, failedSeen, has(d.content, 't35'), ((JSON.parse(d.content) as Project).mergeConflicts ?? []).some((c) => c.kind === 'copy')], ['drive', 0, true, true]);
    } else if (mode === 'copy') {
      eq('#35 G4 C4 … shown at once: the save after it carries the copy\'s record', early, true);
      const copyRec = (shown.mergeConflicts ?? []).find((c) => c.kind === 'copy');
      eq('#35 G4 C4 other image kept as a copy on Drive: its record shown at once, saved, not detached', [st.loc.kind, failedSeen, copyRec?.copy?.src, has(d.content, 't35'), ((JSON.parse(d.content) as Project).mergeConflicts ?? []).some((c) => c.kind === 'copy')], ['drive', 0, 'drive', true, true]);
    } else if (fails) {
      eq('#35 Z3 other image not storable anywhere: detached as unsaved (Save as offered), the merged version stays on Drive', [st.loc.kind, failedSeen, has(d.content, 'r34'), has(d.content, 'm34'), has(d.content, 't35'), d.uploads.length], ['memory', 1, true, true, false, 1]);
      shown = add(shown, 'u35');
      st.changed();
      eq('… nothing typed after it is saved to Drive', [await st.save(), d.uploads.length, has(d.content, 'u35')], [false, 1, false]);
    } else {
      eq('#35 Z3 other image stored on the device: what is shown is saved to Drive', [st.loc.kind, failedSeen, has(d.content, 't35'), (await imgRows(`mcz3${id}`)).length], ['drive', 0, true, 1]);
      await deleteImg(`mcz3${id}`);
    }
    st.set({ kind: 'memory' }, 'x');
    q.retire();
    await q.discard('drive-save', id);
  }

  // ==== #117: a version on the device this window never showed is merged into it – never saved over
  {
    const { merge3 } = await import('../src/local/merge');
    /** A window like main.ts: a merge shown includes what was typed meanwhile. */
    const windowFor = (id: string, io: Parameters<typeof fakeDrive> extends never ? never : ReturnType<typeof fakeDrive>['io'], first: Project, o: { fail?: boolean; overflow?: boolean; images?: boolean } = {}) => {
      const w = { shown: first, applied: 0, failed: 0, notices: 0, st: null as unknown as InstanceType<typeof ProjectStore>, q: new HeldQueue({ locks: null, busyMs: () => 20 }) };
      w.st = new ProjectStore(
        {
          project: () => w.shown,
          changed() {},
          setRev(rev) { w.shown.rev = rev; },
          applyMerged(s, m) {
            w.applied++;
            if (o.fail) throw new Error('zobrazení selhalo');
            const res = merge3(s, w.shown, m, { by: 'test' });
            w.shown = res.project;
            if (o.images) return { ...res.report, total: 1, deviceOnly: [{ id: `mcz3${id}`, value: 'data:image/png;base64,' + 'Z'.repeat(50), place: { col: 'beats', item: 'k1', field: 'image' }, keptHash: 'h' }] };
            return o.overflow ? { ...res.report, overflow: true } : res.report;
          },
          mergeFailed: () => void w.failed++,
          mergeNotice: () => void w.notices++,
        },
        {
          ...io,
          open: async () => ({ file: { name: `${id}.aidraft.json`, modifiedTime: new Date().toISOString(), version: '1' }, content: baseS, folderId: null }),
          ...(o.images ? { copy: async () => Promise.reject(new Error('Disk nedostupný (test)')) } : {}),
        },
        { queue: w.q },
      );
      return w;
    };
    /** The window saves, another project is bound, its snapshot is delivered then (merged with the other device's change, not shown), the opening fails – back to it. */
    const missed = async (id: string, o: { fail?: boolean; overflow?: boolean; images?: boolean } = {}) => {
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base, o);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      w.shown = add(w.shown, 'm117');
      await w.st.save();
      d.content = JSON.stringify(add(base, 'r117')); // the other device
      d.version = '2';
      const snap = w.st.snapshot();
      w.st.set({ kind: 'drive', fileId: `${id}-B`, folderId: null }, 'Jiný'); // bound to another project…
      await deliverAll(w.q, id); // … while this one's snapshot is merged and uploaded – not shown here
      const merged = has(d.content, 'r117') && has(d.content, 'm117');
      w.st.restoreAfterFailedOpen(snap, false); // … whose opening failed
      w.shown = add(w.shown, 't117');
      return { d, w, merged };
    };
    {
      const id = 'd117a';
      const { d, w, merged } = await missed(id);
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 a merge delivered while another project was bound: merged into the window when it saves again, nothing of it saved over', [merged, w.applied, has(JSON.stringify(w.shown), 'r117'), has(d.content, 'r117'), has(d.content, 'm117'), has(d.content, 't117'), await outbox(id)], [true, 1, true, true, true, true, []]);
      eq('#117 … told like a merge with Drive', w.notices, 1);
      // Known from then on: the next save goes without another merge.
      w.shown = add(w.shown, 'u117');
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 … the next save is not merged again', [w.applied, has(d.content, 'u117'), has(d.content, 'r117')], [1, true, true]);
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
    }
    {
      const id = 'd117b';
      const { d, w } = await missed(id, { fail: true });
      const n = d.uploads.length;
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 the missed merge can not be shown: detached as unsaved, told once, nothing goes over it', [w.st.loc.kind, w.failed, d.uploads.length - n, has(d.content, 'r117'), await outbox(id)], ['memory', 1, 0, true, []]);
      w.q.retire();
    }
    {
      // #35 G4 Z3: the missed merge keeps another image version this device can't store, nor copy to Drive:
      // detached as unsaved (D-097); a save asked meanwhile waits and never queues what is shown over it.
      const id = 'd117z';
      const { d, w } = await missed(id, { images: true });
      const n = d.uploads.length;
      const put = db.docs.put.bind(db.docs);
      // Slow to fail: the next save is asked while the version is still being kept.
      (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (row.key.startsWith('cimg:') ? wait(20).then(() => Promise.reject(new Error('QuotaExceededError'))) : put(row as never));
      await w.st.save();
      w.shown = add(w.shown, 'v117');
      w.st.changed();
      const meanwhile = await w.st.save();
      await wait(30);
      (db.docs as unknown as { put: unknown }).put = put;
      await deliverAll(w.q, id);
      eq('#35 Z3 missed merge, other image not storable anywhere: detached, told once, nothing shown goes over the merged version', [w.st.loc.kind, w.failed, meanwhile, d.uploads.length - n, has(d.content, 'r117'), has(d.content, 't117'), has(d.content, 'v117'), await outbox(id)], ['memory', 1, false, 0, true, false, false, []]);
      w.q.retire();
    }
    {
      // Merged against what it was made from (the version both started from) – this window's later work kept.
      const id = 'd117c';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      w.shown = add(w.shown, 'x117');
      await w.st.save();
      await deliverAll(w.q, id);
      // A window without locks (it opened the same version) saves its own change, without x117.
      await w.q.enqueue('drive-save', id, JSON.stringify(add(base, 'y117')), true, 'uT');
      w.shown = add(w.shown, 'z117');
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 another window\'s save (no locks): merged in, both windows\' work on Drive, nothing removed', [w.applied, has(d.content, 'x117'), has(d.content, 'y117'), has(d.content, 'z117'), has(JSON.stringify(w.shown), 'x117')], [1, true, true, true, true]);
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
    }
    {
      // Its own saves, delivered (merged with nothing) and skipped (only the stamp changed): never merged as unknown.
      const id = 'd117d';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      for (const t of ['k1', 'k2']) {
        w.shown = add(w.shown, t);
        await w.st.save();
        await deliverAll(w.q, id);
      }
      await w.st.save(); // only the revision stamp – not uploaded (#34)
      await deliverAll(w.q, id);
      w.shown = add(w.shown, 'k3');
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 own saves (uploaded, skipped) are known: nothing merged, nothing told, all on Drive', [w.applied, w.notices, has(d.content, 'k3'), has(d.content, 'k1')], [0, 0, true, true]);
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
    }
    {
      // G4 C1: the merge can't be shown while another project is being opened, whose opening then fails –
      // never bound again to the binding given up (it would save in a loop): stays unsaved, nothing queued
      const id = 'd117e';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base, { fail: true });
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      w.shown = add(w.shown, 'm117e');
      await w.st.save();
      d.content = JSON.stringify(add(base, 'r117e'));
      d.version = '2';
      const snap = w.st.snapshot(); // another project's opening begins
      await deliverAll(w.q, id); // the merge can't be shown: detached
      w.st.restoreAfterFailedOpen(snap, false); // the opening fails
      w.shown = add(w.shown, 't117e');
      const r = await Promise.race([w.st.save(), wait(3000).then(() => 'visí' as const)]);
      eq('#117 G4 C1: a binding given up is never returned to – unsaved, the save ends, nothing queued over the merge', [w.st.loc.kind, r, w.failed, has(d.content, 'r117e'), await outbox(id)], ['memory', false, 1, true, []]);
      w.q.retire();
    }
    {
      // G4 C2: no locks – this window delivers another window's snapshot merged with the other device's
      // change: not shown here as if this window had removed what only that one wrote; merged when it saves
      const id = 'd117f';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w2 = windowFor(id, io, base);
      const w1 = windowFor(id, io, base);
      connectivity.report(true);
      await w2.st.openDrive(id, 'Sloučení');
      await w1.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      w2.shown = add(w2.shown, 'y117f');
      await w2.st.save();
      w2.q.retire(); // its snapshot is delivered by window 1
      w1.shown = add(w1.shown, 'x117f'); // typed, not saved yet
      d.content = JSON.stringify(add(base, 'r117f'));
      d.version = '2';
      await deliverAll(w1.q, id);
      await w1.st.save();
      await deliverAll(w1.q, id);
      eq('#117 G4 C2: another window\'s snapshot delivered here (no locks): its text, this window\'s and the other device\'s all on Drive', [has(d.content, 'x117f'), has(d.content, 'y117f'), has(d.content, 'r117f'), has(JSON.stringify(w1.shown), 'y117f'), await outbox(id)], [true, true, true, true, []]);
      w1.st.set({ kind: 'memory' }, 'x');
      w2.st.set({ kind: 'memory' }, 'x');
      w1.q.retire();
    }
    {
      // A missed version whose merge overflows the conflict list: detached as unsaved, the version on the device delivered unchanged
      const id = 'd117g';
      const { d, w } = await missed(id, { overflow: true });
      const n = d.uploads.length;
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 missed version, more conflicts than records: detached, told once, nothing goes over it', [w.st.loc.kind, w.failed, d.uploads.length - n, has(d.content, 'r117'), await outbox(id)], ['memory', 1, 0, true, []]);
      w.q.retire();
    }
    {
      // A save whose outbox write failed (its device copy written): the next save goes on – nothing merged,
      // a block removed meanwhile stays removed
      const id = 'd117h';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      const addFn = db.sync_queue.add;
      (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('QuotaExceededError'));
      w.shown = add(w.shown, 'h117');
      await w.st.save(); // copy written (marked), not queued
      (db.sync_queue as unknown as { add: unknown }).add = addFn;
      w.shown = { ...w.shown, blocks: w.shown.blocks.filter((b) => b.id !== 'h117') }; // then removed here
      w.shown = add(w.shown, 'i117');
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 a save whose outbox write failed, then another: nothing merged, the removed block stays removed', [w.applied, w.notices, has(d.content, 'i117'), has(d.content, 'h117')], [0, 0, true, false]);
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
    }
    {
      // An older own save (not among the few kept whole, known by its hash) queued again: known – nothing merged
      const id = 'd117k';
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      let first = '';
      for (const t of ['p1', 'p2', 'p3', 'p4', 'p5', 'p6']) {
        w.shown = add(w.shown, t);
        await w.st.save();
        if (!first) first = (await outbox(id))[0];
      }
      await deliverAll(w.q, id);
      await w.q.enqueue('drive-save', id, first, true, 'uT'); // e.g. a lost save queued again
      w.shown = add(w.shown, 'p7');
      await w.st.save();
      await deliverAll(w.q, id);
      eq('#117 an older own save queued again is known by its hash – nothing merged, all on Drive', [w.applied, has(d.content, 'p7'), has(d.content, 'p6')], [0, true, true]);
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
    }
    /**
     * Another window's save (no locks) made from what this window opened, after this window saved more:
     * merged against the version it came from – this window's block w kept (never taken for removed there).
     */
    const baseChoice = async (id: string, theirs: (p: Project) => Project, theirVersion: number) => {
      const { d, io } = fakeDrive(baseS, '1', id);
      const w = windowFor(id, io, base);
      connectivity.report(true);
      await w.st.openDrive(id, 'Sloučení');
      connectivity.report(false);
      w.shown = { ...w.shown, rev: { updatedAt: Date.now(), version: 50 } };
      w.shown = add(add(add(add(w.shown, 'a'), 'b'), 'c'), 'w');
      await w.st.save();
      await deliverAll(w.q, id);
      const t = theirs(base);
      t.rev = { updatedAt: Date.now(), version: theirVersion };
      await w.q.enqueue('drive-save', id, JSON.stringify(t), true, 'uT');
      w.shown = add(w.shown, 'z');
      await w.st.save();
      await deliverAll(w.q, id);
      const r = [w.applied, has(d.content, 'w'), has(d.content, 'y'), has(d.content, 'z')];
      w.st.set({ kind: 'memory' }, 'x');
      w.q.retire();
      return r;
    };
    // Nearer to it is this window's newer save (it has a, b, c too) – but with a higher revision number: not what it came from.
    eq('#117 the merge base is never a version with a higher revision number (this window\'s later block kept)', await baseChoice('d117i', (p) => add(add(add(add(p, 'a'), 'b'), 'c'), 'y'), 2), [1, true, true, true]);
    // As near to it as what was opened (a tie: 3 blocks apart from each) – the older one taken: this window's later block kept.
    eq('#117 on a tie the older known version is the merge base (this window\'s later block kept)', await baseChoice('d117j', (p) => add(add(add(p, 'a'), 'b'), 'y'), 99), [1, true, true, true]);
  }

  // ---- point 5b: a save whose outbox write failed survives the delivery of an older one (base newer than its copy)
  {
    const id = 'd34e';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(baseS, '1', id);
    let shown: Project = base;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = m; } }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    shown = add(shown, 'a34');
    await st.save();
    const addFn = db.sync_queue.add;
    (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('QuotaExceededError'));
    shown = add(shown, 'b34');
    const okB = await st.save();
    (db.sync_queue as unknown as { add: unknown }).add = addFn;
    st.set({ kind: 'memory' }, 'x'); // the window closed (its retry timer gone)
    await deliverAll(q, id);
    eq('#34 lost save: not queued when saved, still reaches Drive after the older save was delivered', [okB, has(d.content, 'a34'), has(d.content, 'b34'), await outbox(id)], [false, true, true, []]);
    shown = newProject();
    const st2 = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged() {} }, { ...io, open: async () => ({ file: { name: 'Sloučení.aidraft.json', modifiedTime: new Date().toISOString(), version: d.version }, content: d.content, folderId: null }) }, { queue: q });
    connectivity.report(true);
    const got = await st2.openDrive(id, 'Sloučení');
    connectivity.report(false);
    eq('#34 lost save: opened online afterwards, it is there', has(got, 'b34'), true);
    st2.set({ kind: 'memory' }, 'x');
    q.retire();
    await q.discard('drive-save', id);
  }

  // ---- point 6c: a conflict copy is named after the project as this device knows it (not the script's title inside)
  {
    const names: string[] = [];
    const remoteP = projectNamed('Titul na Disku', 'Jiná.');
    const io6 = {
      version: async () => '3',
      read: async () => JSON.stringify(add(remoteP, 'c36')),
      upload: async () => ({ version: '4' }),
      copy: async (n: string) => {
        names.push(n);
        return { name: n };
      },
      open: async () => ({ file: { name: 'Film.aidraft.json', modifiedTime: new Date().toISOString(), version: '1' }, content: JSON.stringify(projectNamed('Pracovní titul', 'Začátek.')), folderId: null }),
    };
    let shown6: Project = newProject();
    // Its own queue (retired after): never the shared one – it would deliver other scenarios' items through this fake Drive.
    const q6 = new HeldQueue({ locks: null, busyMs: () => 20 });
    const st6 = new ProjectStore({ project: () => shown6, changed() {}, setRev() {}, applyMerged(_s, m) { shown6 = m; } }, io6, { queue: q6 });
    connectivity.report(true);
    await st6.openDrive('d36', 'Film');
    connectivity.report(false);
    st6.set({ kind: 'memory' }, 'x');
    const mine6 = JSON.stringify(add(projectNamed('Pracovní titul', 'Moje.'), 'k36'));
    await db.docs.delete('base:drive:uT:d36'); // no base: Drive's version kept as a copy
    await deliverDriveSnapshot('d36', mine6, io6);
    await deliverDriveSnapshot('d37', mine6, io6); // a file never opened here: the title, as before
    eq('#34 6c: the copy is named after the project as opened here (Film), else after the title inside', [names[0]?.startsWith('Film (konflikt'), names[1]?.startsWith('Titul na Disku (konflikt')], [true, true]);
    q6.retire();
    // Named as the Hub lists it from Drive (renamed on another device); a long name keeps "(konflikt …)"
    const { noteDriveNames, sanitizeName, cutName } = await import('../src/store');
    const long = 'Dlouhý název '.repeat(12).trim();
    noteDriveNames([{ id: 'd38', name: 'Film – finální.aidraft.json' }, { id: 'd39', name: `${long}.aidraft.json` }]);
    await deliverDriveSnapshot('d38', mine6, io6);
    await deliverDriveSnapshot('d39', mine6, io6);
    const copyRe = / \(konflikt [^()]+\)$/;
    eq('#34 6c: named as listed from Drive (renamed elsewhere); a long name keeps the whole "(konflikt …)" within 120 characters, the name cut to 80', [names[2]?.startsWith('Film – finální (konflikt'), copyRe.test(names[3] ?? ''), (names[3] ?? '').length <= 120, (names[3] ?? '').replace(copyRe, '').length <= 80], [true, true, true, true]);
    eq('sanitizeName: never ends in a space or a dot after cutting to 120 characters', [/[. ]$/.test(sanitizeName('a'.repeat(119) + ' b')), /[. ]$/.test(sanitizeName('a'.repeat(119) + '.b'))], [false, false]);
    eq('cutName / sanitizeName: an emoji at the cut is never left half (no lone surrogate)', [/[\uD800-\uDBFF]$/.test(cutName('a'.repeat(79) + '😀', 80)), /[\uD800-\uDBFF]$/.test(sanitizeName('a'.repeat(119) + '😀'))], [false, false]);
    // A rename here while the Hub was listing: the older listed name never goes over it.
    const listed = Date.now() - 1000;
    noteDriveNames([{ id: 'd38', name: 'Starý název.aidraft.json' }], listed);
    names.length = 0;
    await db.docs.delete('base:drive:uT:d38'); // no base again: Drive's version kept as a copy
    await deliverDriveSnapshot('d38', mine6, { ...io6, version: async () => '5' });
    eq('#34 6c: a listing older than the name known here never replaces it', names[0]?.startsWith('Film – finální (konflikt'), true);
  }

  // ---- point 6a: a conflict copy tried again takes the folder of an unfinished earlier attempt over
  {
    const { DriveTimeout } = await import('../src/cloud/drive');
    const seen: { tag?: string; ids?: string }[] = [];
    let fail = true;
    const copyIo = {
      version: async () => '7',
      read: async () => JSON.stringify(add(projectNamed('Kopie', 'Jiná.'), 'c34')),
      upload: async () => ({ version: '8' }),
      copy: async (_n: string, _c: string, tag?: string, reuse?: { ids?: { folder: string; file: string }; onPending?: (ids: { folder: string; file: string }, sum: string) => unknown }) => {
        seen.push({ tag, ids: reuse?.ids ? `${reuse.ids.folder}/${reuse.ids.file}` : undefined });
        const ids = reuse?.ids ?? { folder: `f${seen.length}`, file: `g${seen.length}` };
        await reuse?.onPending?.(ids, 'sum');
        if (fail) throw new DriveTimeout(1000);
        return { name: 'Kopie (konflikt)' };
      },
    };
    const mineC = JSON.stringify(add(projectNamed('Kopie', 'Moje.'), 'k34'));
    // No base: the version on Drive is kept as a conflict copy first (it fails after its folder was made).
    await deliverDriveSnapshot('d34f', mineC, copyIo).catch(() => undefined);
    fail = false;
    await deliverDriveSnapshot('d34f', mineC, { ...copyIo, version: async () => '9' });
    eq('#34 conflict copy: a later attempt (another version) reuses the unfinished attempt\'s IDs, then forgets them', [seen.map((x) => x.ids ?? 'new'), seen.map((x) => x.tag), (await getDoc('pcopy:drive:uT:d34f')) ?? null], [['new', 'f1/g1'], ['d34f@7', 'd34f@9'], null]);
  }
  // ---- G4: what the review found untested
  // Z1: an older save's marked copy (its outbox write failed) never goes later over a newer queued save
  {
    const id = 'd34h';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(baseS, '1', id);
    let shown: Project = base;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged(_s, m) { shown = m; } }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    const addFn = db.sync_queue.add;
    (db.sync_queue as unknown as { add: unknown }).add = () => Promise.reject(new Error('QuotaExceededError'));
    shown = add(shown, 'h0');
    await st.save(); // S0: marked copy, not queued
    (db.sync_queue as unknown as { add: unknown }).add = addFn;
    const putFn = db.docs.put;
    let once = true; // only the copy write of this save fails
    (db.docs as unknown as { put: unknown }).put = (row: { key: string }) => (once && row.key === `cache:drive:uT:${id}` ? ((once = false), Promise.reject(new Error('QuotaExceededError'))) : putFn.call(db.docs, row as never));
    shown = add(shown, 'h1');
    await st.save(); // S1: its copy not written, queued
    (db.docs as unknown as { put: unknown }).put = putFn;
    st.set({ kind: 'memory' }, 'x');
    await deliverAll(q, id);
    eq('#34 G4 Z1: an older unqueued copy never goes over a newer queued save – Drive and the device copy have it', [has(d.content, 'h1'), has(await cached(id), 'h1'), await outbox(id)], [true, true, []]);
    q.retire();
  }
  // M2: refused in the queuing transaction – the device copy goes back to the newest queued (merged) content
  {
    const id = 'd34i';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { io } = fakeDrive(remote, '2', id);
    let shown: Project = mine;
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev(rev) { shown.rev = rev; }, applyMerged() {} }, io, { queue: q });
    st.set({ kind: 'drive', fileId: id, folderId: null }, 'Sloučení');
    await st.save();
    let go!: () => void;
    q.hold = new Promise<void>((r) => (go = r));
    shown = add(shown, 'i34');
    const sv = st.save(); // its marked copy written, the item waits
    await wait(5);
    const merged = JSON.stringify(add(mine, 'r34'));
    await db.sync_queue.add({ kind: 'drive-save', key: id, payload: merged, timestamp: Date.now(), attempts: 0, uid: 'uT' });
    st.set({ kind: 'memory' }, 'x'); // no retry afterwards: only the refusal's own work counts
    go();
    await sv;
    eq('#34 G4: a refused save puts the device copy back to the merged content (not left without the merge)', [(await cached(id)) === merged, (await outbox(id)).pop() === merged], [true, true]);
    q.retire();
    await q.discard('drive-save', id);
  }
  // M3: a marked copy is the newest content on opening even when the times say otherwise
  {
    const id = 'd34j';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const older = JSON.stringify(add(base, 'j0'));
    const newer = JSON.stringify(add(add(base, 'j0'), 'j1'));
    await db.sync_queue.add({ kind: 'drive-save', key: id, payload: older, timestamp: Date.now() + 60_000, attempts: 0, uid: 'uT' });
    const { valueHash } = await import('../src/conflicts');
    await putDoc({ key: `cache:drive:uT:${id}`, content: newer, info: { unq: valueHash(newer) }, updatedAt: Date.now() - 60_000 });
    let shown: Project = newProject();
    const st = new ProjectStore({ project: () => shown, changed() {}, setRev() {}, applyMerged() {} }, { version: async () => '1', read: async () => baseS, upload: async () => ({}) }, { queue: q });
    const got = await st.openDrive(id, 'Sloučení'); // offline: from the device
    eq('#34 G4: a marked (unqueued) copy is opened and queued whatever the times say', [has(got, 'j1'), (await outbox(id)).pop() === newer], [true, true]);
    st.set({ kind: 'memory' }, 'x');
    q.retire();
    await q.discard('drive-save', id);
  }
  // M5: Drive's version changed (our own timed-out upload carried out, D-082): never skipped on the old base
  {
    const id = 'd34k';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const sent = JSON.stringify(add(base, 'k0'));
    const { d, io } = fakeDrive(sent, '2', id);
    const st = new ProjectStore({ project: () => base, changed() {}, setRev() {}, applyMerged() {} }, io, { queue: q });
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    await putDoc({ key: `sent:drive:uT:${id}`, content: sent });
    const back = JSON.stringify({ ...base, rev: { updatedAt: 5, version: 9 } }); // the base's content again
    await q.enqueue('drive-save', id, back, true, 'uT');
    await deliverAll(q, id);
    eq('#34 G4: a changed Drive version is never skipped against the old base', [d.uploads.length, has(d.content, 'k0')], [1, false]);
    void st;
    q.retire();
  }
  // M6: a change of the Beat Board view only is still uploaded
  {
    const id = 'd34l';
    const q = new HeldQueue({ locks: null, busyMs: () => 20 });
    const { d, io } = fakeDrive(baseS, '1', id);
    const st = new ProjectStore({ project: () => base, changed() {}, setRev() {}, applyMerged() {} }, io, { queue: q });
    await putDoc({ key: `base:drive:uT:${id}`, content: baseS, version: '1' });
    const viewed = JSON.parse(baseS) as Project;
    viewed.beatBoard = { ...viewed.beatBoard!, view: { ...viewed.beatBoard!.view, zoom: viewed.beatBoard!.view.zoom + 0.5 } };
    await q.enqueue('drive-save', id, JSON.stringify(viewed), true, 'uT');
    await deliverAll(q, id);
    eq('#34 G4: a change of the Beat Board view only is uploaded', d.uploads.length, 1);
    void st;
    q.retire();
  }
  // M7 / M8: a conflict copy's kept IDs – not after a day, forgotten after a lasting refusal
  {
    const { DriveError } = await import('../src/cloud/drive');
    const seen: string[] = [];
    let failWith: Error | null = null;
    const copyIo = (v: string) => ({
      version: async () => v,
      read: async () => JSON.stringify(add(projectNamed('Kopie', 'Jiná.'), 'c35')),
      upload: async () => ({ version: String(Number(v) + 1) }),
      copy: async (_n: string, _c: string, _t?: string, reuse?: { ids?: { folder: string; file: string } }) => {
        seen.push(reuse?.ids ? reuse.ids.folder : 'new');
        if (failWith) throw failWith;
        return { name: 'Kopie (konflikt)' };
      },
    });
    const mineC = JSON.stringify(add(projectNamed('Kopie', 'Moje.'), 'k35'));
    await putDoc({ key: 'pcopy:drive:uT:d34m', content: JSON.stringify({ name: 'x', ids: { folder: 'old1', file: 'old2' }, at: Date.now() - 25 * 3600_000 }) });
    await deliverDriveSnapshot('d34m', mineC, copyIo('3'));
    await putDoc({ key: 'pcopy:drive:uT:d34n', content: JSON.stringify({ name: 'x', ids: { folder: 'f9', file: 'g9' }, at: Date.now() }) });
    failWith = new DriveError('nenalezeno', 404);
    await deliverDriveSnapshot('d34n', mineC, copyIo('3')).catch(() => undefined);
    failWith = null;
    eq('#34 G4 conflict copy: IDs older than a day not used; a lasting refusal forgets them', [seen, (await getDoc('pcopy:drive:uT:d34n')) ?? null], [['new', 'f9'], null]);
  }

}

// #114: a change made WHILE the file is written stays unsaved until it is written too – a switch or a
// window closing right after the write (both save only when pending) never loses it.
{
  failContent.clear();
  failWrites.clear();
  strictParents = false;
  freezeMtime = false;
  nativeFs = true;
  writeGate = null;
  const typeIn = (id: string, text: string) => {
    open = { ...open, blocks: [...open.blocks, { id, type: 'action', text }] };
    store.changed();
  };
  async function editDuringWrite(name: string) {
    writeFile(pathOf(name), JSON.stringify(projectNamed(name, 'Základ.')));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf(name));
    typeIn(`${name}1`, 'První úprava.');
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    writeGate = { when: (p, t) => p === pathOf(name) && t.includes('První úprava.'), reached, release: new Promise<void>((r) => (release = r)) };
    const first = store.save();
    await atWrite;
    typeIn(`${name}2`, 'Úprava během zápisu.');
    release();
    const ok = await first;
    return { ok, disk: files.get(pathOf(name))! };
  }

  const a = await editDuringWrite('Behem');
  eq('#114 A1: the first write has only the first edit', [a.ok, a.disk.includes('První úprava.'), a.disk.includes('Úprava během zápisu.')], [true, true, false]);
  eq('#114 A2: the edit typed during the write is still unsaved', store.pending, true);
  // As beforeSwitch / closing the window: saved because pending, then another project is opened.
  eq('#114 A3: saved before the switch', await store.saveCurrent(), true);
  writeFile(pathOf('Jiny'), JSON.stringify(projectNamed('Jiny', 'Jiný.')));
  await openFromPath(pathOf('Jiny'));
  eq('#114 A3: after the switch, the edit is in the file', files.get(pathOf('Behem'))!.includes('Úprava během zápisu.'), true);

  // #34 G4 (Z2): an edit made while saveCurrent itself writes (closing, Save as, a copy, a switch) is saved
  // before it returns – nothing typed is left behind.
  {
    writeFile(pathOf('Zavrit'), JSON.stringify(projectNamed('Zavrit', 'Základ.')));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf('Zavrit'));
    typeIn('Zavrit1', 'Před zavřením.');
    let reached!: () => void;
    let release!: () => void;
    const atWrite = new Promise<void>((r) => (reached = r));
    writeGate = { when: (p, t) => p === pathOf('Zavrit') && t.includes('Před zavřením.'), reached, release: new Promise<void>((r) => (release = r)) };
    const closing = store.saveCurrent();
    await atWrite;
    typeIn('Zavrit2', 'Během zavírání.');
    release();
    eq('#34 Z2: saveCurrent saves the edit made during its own write too', [await closing, store.pending, files.get(pathOf('Zavrit'))!.includes('Během zavírání.')], [true, false, true]);
    writeGate = null;
  }

  // Without a switch the edit's own timer writes it once – then nothing is pending (no endless saving).
  const b = await editDuringWrite('Casovac');
  eq('#114 A4: still unsaved after the first write', [b.ok, store.pending], [true, true]);
  await wait(1700);
  eq('#114 A4: the timer wrote the edit, nothing pending', [files.get(pathOf('Casovac'))!.includes('Úprava během zápisu.'), store.pending], [true, false]);
  const settledAt = files.get(pathOf('Casovac'));
  await wait(1700);
  eq('#114 A4: no further write by itself', files.get(pathOf('Casovac')) === settledAt, true);

  // A save without a change meanwhile clears pending as before.
  typeIn('Casovac3', 'Další úprava.');
  eq('#114 A5: a plain save clears pending', [await store.save(), store.pending], [true, false]);
  writeGate = null;
}

// #33 point 5: renaming a local file of an own shared project – this device's prints (F6b) follow the
// file, so the next opening decides by them (shown / replayed), never a needless conflict copy.
{
  const { decideOwner, readPrint, workPrint: wp } = await import('../src/cloud/ownersync');
  failWrites.clear();
  failRename.clear();
  writeGate = null;
  const lk = (name: string) => `local:${ROOT}/${name}/${name}.aidraft.json`;
  const lkFile = (dir: string, file: string) => `local:${ROOT}/${dir}/${file}`;
  async function openShared(name: string, pid: string) {
    const p = projectNamed(name, 'Sdílený obsah.');
    p.share = { pid, owner: 'uT' };
    writeFile(pathOf(name), JSON.stringify(p));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pathOf(name));
    const print = wp(normalizeProject(JSON.parse(files.get(pathOf(name))!)));
    await putDoc({ key: `synced:${pid}`, content: print, version: lk(name) });
    await putDoc({ key: `wrote:${lk(name)}`, content: print, version: lk(name) });
    return print;
  }
  const row = async (key: string) => readPrint(await getDoc(key));

  // D1 + D2: renamed with its folder – both prints at the new location, the old wrote: gone.
  const print = await openShared('Sdileny', 'pRen');
  await store.rename('Sdileny2');
  eq('#33 D1: the prints follow the renamed file', [await row('synced:pRen'), await row(`wrote:${lk('Sdileny2')}`), await getDoc(`wrote:${lk('Sdileny')}`)], [{ print, loc: lk('Sdileny2') }, { print, loc: lk('Sdileny2') }, undefined]);
  const shared = wp(projectNamed('Sdileny', 'Kolega změnil sdílenou kopii.'));
  const decide = async (file: string, sharedPrint: string) => decideOwner({ file, fileOwn: file, shared: sharedPrint, loc: lk('Sdileny2'), synced: await row('synced:pRen'), wrote: await row(`wrote:${lk('Sdileny2')}`) });
  eq('#33 D2: opened after the rename, a colleague changed the shared copy -> shown (no copy)', await decide(print, shared), 'show');

  // D3: a print taken at another location (Save as / another copy) stays as it is.
  await openShared('Jinde', 'pJinde');
  await putDoc({ key: 'synced:pJinde', content: 'jiny-otisk', version: 'local:/jinde/Jinde.aidraft.json' });
  await store.rename('Jinde2');
  eq('#33 D3: a sync print of another location is not moved', await row('synced:pJinde'), { print: 'jiny-otisk', loc: 'local:/jinde/Jinde.aidraft.json' });

  // D4: an earlier file's wrote: at the new path is dropped (not this file's – never a false replay).
  await openShared('Stary', 'pStary');
  await deleteDocs(`wrote:${lk('Stary')}`);
  await putDoc({ key: `wrote:${lk('Stary2')}`, content: 'cizi-otisk', version: lk('Stary2') });
  await store.rename('Stary2');
  eq('#33 D4: an old wrote: at the new path dropped', await getDoc(`wrote:${lk('Stary2')}`), undefined);

  // D5: the rename fails – nothing moved; a half rename (folder yes, file no) – the prints go where the file really is.
  const p5 = await openShared('Neprejm', 'pNe');
  writeFile(pathOf('Neprejm2'), '{}'); // the target exists
  await store.rename('Neprejm2').catch(() => undefined);
  eq('#33 D5: rename failed -> prints unchanged', [await row('synced:pNe'), await row(`wrote:${lk('Neprejm')}`)], [{ print: p5, loc: lk('Neprejm') }, { print: p5, loc: lk('Neprejm') }]);
  files.delete(pathOf('Neprejm2'));
  const p6 = await openShared('Pul', 'pPul');
  failRename.add(`${ROOT}/Pul2/Pul.aidraft.json`);
  failRename.add(`${ROOT}/Pul2`);
  await store.rename('Pul2').catch(() => undefined);
  failRename.clear();
  eq('#33 D5: half rename -> prints at the real location (new folder, old file name)', [store.loc.kind === 'local' && `local:${store.loc.dir}/${store.loc.file}`, await row('synced:pPul'), await row(`wrote:${lkFile('Pul2', 'Pul.aidraft.json')}`)], [lkFile('Pul2', 'Pul.aidraft.json'), { print: p6, loc: lkFile('Pul2', 'Pul.aidraft.json') }, { print: p6, loc: lkFile('Pul2', 'Pul.aidraft.json') }]);

  // #742: how far into the shared document the saved content goes – kept with the print, also renamed; not of a merged file.
  const { heldNow } = await import('../src/cloud/heldstate');
  await openShared('Drzi', 'pDrzi');
  heldNow.of = () => 'pDrzi|AA==|0';
  await userEdits('Uložené.');
  await wait(20);
  const saved = await row(`wrote:${lk('Drzi')}`);
  await store.rename('Drzi2');
  const renamed = await row(`wrote:${lk('Drzi2')}`);
  const elsewhere = JSON.parse(files.get(pathOf('Drzi2'))!) as Project;
  elsewhere.blocks.push({ id: 'jinde', type: 'action', text: 'Z jiného programu.' });
  writeFile(pathOf('Drzi2'), JSON.stringify(elsewhere));
  await userEdits('Uložené podruhé.');
  await wait(20);
  heldNow.of = null;
  const both = files.get(pathOf('Drzi2'))!;
  eq('#742 the store keeps how far a shared project’s file goes, also renamed; a merged one’s is not known', [saved?.held, renamed?.held, both.includes('Z jiného programu.') && both.includes('Uložené podruhé.'), (await row(`wrote:${lk('Drzi2')}`))?.held], ['pDrzi|AA==|0', 'pDrzi|AA==|0', true, undefined]);
}

// G4 of the merge (Z1): a rename still running while another project opens – the renamed file keeps
// project A, this window stays with B and its saves go into B's file (never into A's renamed one).
{
  await openA();
  writeFile(pathOf('Beta'), JSON.stringify(projectNamed('Beta', 'Projekt Beta.')));
  let reached!: () => void;
  const at = new Promise<void>((r) => (reached = r));
  let release!: () => void;
  renameGate = { reached, release: new Promise<void>((r) => (release = r)) };
  const renamed = store.rename('Alfa2').then(() => 'ok', (e: Error) => e.message);
  await at;
  const opened = openFromPath(pathOf('Beta'));
  await wait(10);
  release();
  eq('Z1: the rename finished, B opened', [await renamed, await opened], ['ok', null]);
  await userEdits('Úprava v B.');
  const a2 = files.get(pathOf('Alfa2')) ?? '';
  eq('Z1: A renamed with its own content; B saved into its own file; the window at B', [a2.includes('Projekt Alfa.'), a2.includes('Úprava v B.'), a2.includes('Projekt Beta.'), (files.get(pathOf('Beta')) ?? '').includes('Úprava v B.'), where(), store.name, open.meta.title], [true, false, false, true, 'Beta.aidraft.json', 'Beta', 'Beta']);
  renameGate = null;
}

eq('no network request was made', network, 0);
// D-098 / #127: a version saved by an older app (no `rev.lv`) since this device knew one at level 2 is
// told (Drive delivery, opening a local file); narrow markers only when both sides are at level 2.
{
  const told: string[] = [];
  const lostTold: string[][] = [];
  const off = onOlderVersionSaved((loc, lost) => (told.push(loc), lostTold.push(lost)));
  // Told after the step that found it (never under a file's lock).
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const stamped = (text: string, version: number, lv?: number) => {
    const p = newProject([{ id: 'a1', type: 'action', text }]);
    p.rev = { updatedAt: version, version, ...(lv ? { lv } : {}) };
    return JSON.stringify(p);
  };
  const deliver = async (id: string, base: string, remote: string, mine: string) => {
    const uploads: string[] = [];
    const io = {
      version: async () => '2',
      read: async () => remote,
      upload: async (_id: string, content: string) => {
        uploads.push(content);
        return { version: '3' };
      },
    };
    await putDoc({ key: `base:drive:uT:${id}`, content: base, version: '1' });
    await syncQueue.enqueue('drive-save', id, mine, true);
    await deliverDriveSnapshot(id, mine, io).catch(() => undefined);
    await syncQueue.discard('drive-save', id);
    await tick();
    const up = uploads.length ? (JSON.parse(uploads[uploads.length - 1]) as Project) : null;
    return { text: up?.blocks[0].text, lv: up?.rev?.lv ?? null, links: up?.beatBoard.canvas?.links, scenes: up?.beatBoard.canvas?.scenes };
  };
  const b = stamped('Dé jde ven.', 5, 2);
  const mine = stamped('Gé hraje. Dé jde ven.', 6, 2);
  // An older app saved Drive's version: told once, merged with the wide marker, uploaded at level 1.
  told.length = 0;
  const r1 = await deliver('dLv1', b, stamped('Há spí. Dé jde ven.', 6), mine);
  eq('D-098 Drive: saved by an older app -> told, the wide marker, no level', [told, r1.text, r1.lv], [['drive:dLv1'], 'Gé hraje. Dé jde ven. ⟦druhá verze: Há spí. Dé jde ven.⟧', null]);
  // Both at level 2: not told, the narrow marker.
  told.length = 0;
  const r2 = await deliver('dLv2', b, stamped('Há spí. Dé jde ven.', 6, 2), mine);
  eq('D-098 Drive: both at level 2 -> not told, the narrow marker', [told, r2.text, r2.lv], [[], 'Gé hraje. ⟦druhá verze: Há spí.⟧ Dé jde ven.', 2]);
  // An older version brought back (lower revision), or a base an older app made: never told.
  told.length = 0;
  await deliver('dLv3', b, stamped('Há spí. Dé jde ven.', 4), mine);
  await deliver('dLv4', stamped('Dé jde ven.', 5), stamped('Há spí. Dé jde ven.', 6), mine);
  eq('D-098 Drive: an older version brought back / a base without a level -> not told', told, []);

  // Opening a local file an older app saved since this device read it at level 2: told once it is open.
  const path = pathOf('Lv');
  const dir = path.replace(/\/[^/]*$/, '');
  writeFile(path, stamped('Dé jde ven.', 5, 2));
  told.length = 0;
  await openFromPath(path);
  await tick();
  eq('D-098 local: opened at level 2 -> not told', told, []);
  store.set({ kind: 'memory' }, 'Bez názvu');
  writeFile(path, stamped('Dé jde ven. Há spí.', 6));
  await openFromPath(path);
  await tick();
  eq('D-098 local: saved by an older app since -> told', told, [`local:${dir}/Lv.aidraft.json`]);
  // The base is now the older app's version: opening again tells nothing more.
  store.set({ kind: 'memory' }, 'Bez názvu');
  told.length = 0;
  await openFromPath(path);
  await tick();
  eq('D-098 local: opened again -> not told again', told, []);
  // A file an older app made (no level in the base): never told.
  const path2 = pathOf('Lv2');
  writeFile(path2, stamped('Áčko.', 1));
  await openFromPath(path2);
  store.set({ kind: 'memory' }, 'Bez názvu');
  writeFile(path2, stamped('Áčko. Béčko.', 2));
  await openFromPath(path2);
  await tick();
  eq('D-098 local: a file an older app made -> not told', told, []);
  // A save writes this app's level.
  await userEdits('Nová věta.');
  eq('D-098: a save writes the level', [open.rev?.lv, (JSON.parse(files.get(path2)!) as Project).rev?.lv], [APP_LEVEL, APP_LEVEL]);
  store.set({ kind: 'memory' }, 'Bez názvu');
  // The same older version found again (a merge that did not finish, a read-only window): told once.
  told.length = 0;
  await deliver('dLv5', b, stamped('Há spí. Dé jde ven.', 6), mine);
  await deliver('dLv5', b, stamped('Há spí. Dé jde ven.', 6), mine);
  eq('D-098 Drive: the same older version twice -> told once', told, ['drive:dLv5']);
  // Opening from Drive: an older app saved it since the device's base -> told, also when the opening
  // was overtaken (the base is replaced either way); opened again -> not again.
  const dOpen = (id: string, content: string) =>
    new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }, {
      open: async () => ({ file: { name: `${id}.aidraft.json`, modifiedTime: new Date().toISOString(), version: '7' }, content, folderId: null }),
    } as never);
  told.length = 0;
  await putDoc({ key: 'base:drive:uT:dLvO', content: b, version: '1' });
  await dOpen('dLvO', stamped('Dé jde ven. Há spí.', 6)).openDrive('dLvO', '', () => false).catch(() => undefined);
  await tick();
  eq('D-098 Drive open (overtaken): saved by an older app -> told', told, ['drive:dLvO']);
  await putDoc({ key: 'base:drive:uT:dLvP', content: b, version: '1' });
  await dOpen('dLvP', stamped('Dé jde ven.', 6, 2)).openDrive('dLvP').catch(() => undefined);
  await tick();
  eq('D-098 Drive open: both at level 2 -> not told', told, ['drive:dLvO']);
  // #149 (D-114): an older app (level 2, before the causal links and further scenes) saved a project whose
  // base had them – told with the parts named; this device's own unsent edits merged keep them.
  {
    const withCanvas = (text: string, version: number, lv: number, parts: boolean) => {
      const p = JSON.parse(stamped(text, version, lv)) as Project;
      p.beatBoard.beats.push({ id: 'k1', title: 'K1', text: '', color: '', laneId: 'lane1', start: 1, length: 4, comments: [] }, { id: 'k2', title: 'K2', text: '', color: '', laneId: 'lane1', start: 6, length: 4, comments: [] });
      const raw = JSON.parse(JSON.stringify(p)) as { beatBoard: { canvas: Record<string, unknown> } };
      raw.beatBoard.canvas = parts ? { pos: {}, type: {}, links: { e1: { f: 'k1', t: 'k2' } }, scenes: { k1: ['s9'] } } : { pos: {}, type: {} };
      return JSON.stringify(raw);
    };
    told.length = 0;
    lostTold.length = 0;
    const r = await deliver('dLv149', withCanvas('Dé jde ven.', 5, 3, true), withCanvas('Há spí. Dé jde ven.', 6, 2, false), withCanvas('Gé hraje. Dé jde ven.', 6, 3, true));
    eq('#149 Drive: a level-2 save without links / scenes -> told, both named', [told, lostTold], [['drive:dLv149'], [['links', 'scenes']]]);
    eq('#149 Drive: own unsent edits merged -> links and further scenes kept, uploaded at the lower level', [r.links, r.scenes, r.lv], [{ e1: { f: 'k1', t: 'k2' } }, { k1: ['s9'] }, 2]);
    told.length = 0;
    lostTold.length = 0;
    await deliver('dLv149b', withCanvas('Dé jde ven.', 5, 3, true), withCanvas('Há spí. Dé jde ven.', 6, 2, true), withCanvas('Gé hraje. Dé jde ven.', 6, 3, true));
    eq('#149 Drive: a level-2 save that has them (a build that knows them) -> not told (A)', [told, lostTold], [[], []]);
    // G4 C2: a merge with the older version got its lower level (2) – that app's next save is told still.
    await deliver('dLv149c', withCanvas('Dé jde ven.', 5, 2, true), withCanvas('Há spí. Dé jde ven.', 6, 2, false), withCanvas('Gé hraje. Dé jde ven.', 6, 3, true));
    eq('#149 Drive: base at level 2 with links, a save without them -> told, named', [told, lostTold], [['drive:dLv149c'], [['links', 'scenes']]]);
    // An older version brought back (lower revision) without them: not a later save, not told.
    told.length = 0;
    lostTold.length = 0;
    await deliver('dLv149d', withCanvas('Dé jde ven.', 5, 3, true), withCanvas('Há spí. Dé jde ven.', 4, 2, false), withCanvas('Gé hraje. Dé jde ven.', 6, 3, true));
    eq('#149 Drive: an older revision without them -> not told', told, []);
    // Opening a local file a build without them saved since this device read it: told, the file untouched.
    const p149 = pathOf('Lv149');
    writeFile(p149, withCanvas('Dé jde ven.', 5, 3, true));
    await openFromPath(p149);
    store.set({ kind: 'memory' }, 'Bez názvu');
    const older149 = withCanvas('Dé jde ven. Há spí.', 6, 2, false);
    writeFile(p149, older149);
    await openFromPath(p149);
    await tick();
    eq('#149 local: opened after a save without links / scenes -> told, named; the file as it was', [told, lostTold, files.get(p149) === older149], [[`local:${p149.replace(/\/[^/]*$/, '')}/Lv149.aidraft.json`], [['links', 'scenes']], true]);
    store.set({ kind: 'memory' }, 'Bez názvu');
  }
  // Saving a local file an older app wrote since (G4): told once; the merged file without a level.
  // Another window of this app merging that version and writing the result: that window tells it, this
  // one doesn't again (its write is no older app's).
  {
    let shownB: Project = newProject();
    const storeB = new ProjectStore({
      project: () => shownB,
      changed() {},
      setRev(rev) {
        shownB.rev = rev;
      },
      applyMerged(_s, merged) {
        shownB = merged;
      },
    });
    const pW = pathOf('LvW');
    const dirW = pW.replace(/\/[^/]*$/, '');
    writeFile(pW, stamped('Dé jde ven.', 5, 2));
    open = newProject();
    store.set({ kind: 'memory' }, 'Bez názvu');
    await openFromPath(pW);
    storeB.set({ kind: 'memory' }, 'Bez názvu');
    shownB = normalizeProject(JSON.parse(await storeB.openLocal(pW)));
    await tick();
    told.length = 0;
    writeFile(pW, stamped('Dé jde ven. Há spí.', 6));
    shownB = { ...shownB, blocks: [...shownB.blocks, { id: 'lvwB', type: 'action', text: 'Okno B.' }] };
    storeB.changed();
    await storeB.save();
    await tick();
    const afterB = JSON.parse(files.get(pW)!) as Project;
    eq('D-098 local save: an older app wrote the file -> told once, merged without a level', [told, afterB.rev?.lv ?? null, afterB.blocks.map((x) => x.text)], [[`local:${dirW}/LvW.aidraft.json`], null, ['Dé jde ven. Há spí.', 'Okno B.']]);
    await userEdits('Okno A.');
    await tick();
    eq('D-098 local save: another window wrote the merge -> not told again', told, [`local:${dirW}/LvW.aidraft.json`]);
    storeB.set({ kind: 'memory' }, 'Bez názvu');
    store.set({ kind: 'memory' }, 'Bez názvu');
  }
  // Save as (a new local file): stamped with this app's level.
  open = JSON.parse(stamped('Uložit jako.', 3)) as Project;
  await store.createLocal('LvNovy');
  eq('D-098: save as writes the level', [(JSON.parse(files.get(pathOf('LvNovy'))!) as Project).rev?.lv, open.rev?.lv], [APP_LEVEL, APP_LEVEL]);
  eq('#731 … nothing typed meanwhile: nothing left to save', store.pending, false);
  // Typed while the new file is being made – its folder looked for (the first `still`), or written (the last one): saved into it next (#731)
  for (const [name, at] of [['PsaniSlozka', 1], ['PsaniZapis', 2]] as const) {
    let asked = 0;
    await store.createLocal(name, undefined, () => {
      if (++asked === at) open = { ...open, blocks: [...open.blocks, { id: `psani${at}`, type: 'action', text: `Napsáno ${name}.` }] };
      return true;
    });
    const has = () => (JSON.parse(files.get(pathOf(name))!) as Project).blocks.some((x) => x.text === `Napsáno ${name}.`);
    const [late, before] = [store.pending, has()];
    await store.flush();
    eq(`#731 typed while a new file is being made (${name}): still to be saved, then in it`, [asked, before, late, has()], [2, false, true, true]);
  }
  store.set({ kind: 'memory' }, 'Bez názvu');
  off();
}

// #128 / D-099: a project a newer EZDraft wrote (`rev.rw` above this app's level) is read-only and never
// written over – opened, found under the open project (local file, Drive), queued; Save as makes this
// app's own copy (the original untouched).
{
  const { DriveNewer, NEWER_MSG } = await import('../src/store');
  const { writeLevelOf } = await import('../src/caps');
  const { Refused } = await import('../src/local/syncqueue');
  const h = (store as unknown as { host: { writeLevel?: () => number; saveConflictCopy?: (p: Project, why?: string) => Promise<unknown> } }).host;
  const copies: string[] = [];
  h.writeLevel = () => writeLevelOf(open);
  h.saveConflictCopy = async (p) => (copies.push(JSON.stringify(p)), { name: 'Nov (konflikt)', content: JSON.stringify(p) });
  /** A newer app's version: a field and an element type this app doesn't know. */
  const newerJson = (text: string, version = 9) =>
    JSON.stringify({ ...newProject([{ id: 'n1', type: 'action', text }, { id: 'n2', type: 'novytyp' as never, text: 'Nový prvek.' }]), future: { x: 1 }, rev: { updatedAt: version, version, lv: APP_LEVEL + 1, rw: APP_LEVEL + 1 } });
  const ownJson = (text: string, version = 1) => JSON.stringify({ ...projectNamed('Nov', text), rev: { updatedAt: version, version, lv: 2 } });
  const reset = () => {
    store.set({ kind: 'memory' }, 'Bez názvu');
    open = newProject();
  };

  // Opened: read-only, nothing written (also no save after an attempted edit).
  const p1 = pathOf('Nov1');
  const N1 = newerJson('Novější text.');
  writeFile(p1, N1);
  reset();
  await openFromPath(p1);
  const tried = await userEdits('Pokus.');
  eq('#128 local: a newer app\'s file opened -> read-only, nothing written', [store.newer, store.readOnly, tried, files.get(p1) === N1, store.readOnlyWhy === NEWER_MSG], ['opened', true, false, true, true]);
  // What this app shows in its place (a backup bound to the file): the file unchanged since the newer
  // version was read -> never written over; the shown work kept as a copy, read-only (G2: arch. 3).
  open = newProject([{ id: 'z1', type: 'action', text: 'Ze zálohy.' }]);
  copies.length = 0;
  const kept = await userEdits('Moje změna.');
  eq('#128 local: the base is a newer app\'s, the file unchanged -> not written over, own work in a copy', [files.get(p1) === N1, kept, copies.length === 1 && copies[0].includes('Moje změna.'), store.newer, store.pending], [true, true, true, 'found', false]);

  // Found while working: the file written by a newer app meanwhile -> not merged or written over; the
  // own work kept as a copy, still shown, read-only; later edits not saved.
  const p2 = pathOf('Nov2');
  writeFile(p2, ownJson('Starý text.'));
  reset();
  await openFromPath(p2);
  const N2 = newerJson('Mezitím novější.');
  writeFile(p2, N2);
  copies.length = 0;
  await userEdits('MOJE');
  eq('#128 local: a newer app wrote the file meanwhile -> untouched, own work in a copy, shown, read-only', [files.get(p2) === N2, copies.length === 1 && copies[0].includes('MOJE'), store.newer, store.readOnly, open.blocks.some((b) => b.text === 'MOJE')], [true, true, 'found', true, true]);
  eq('#128 local: later edits not saved', [await userEdits('Další.'), files.get(p2) === N2], [false, true]);
  // Opened again after it became this app's again: editable.
  writeFile(p2, ownJson('Zase náš.', 10));
  reset();
  await openFromPath(p2);
  eq('#128 local: opened again (not newer any more) -> editable', [store.newer, store.readOnly], [null, false]);
  // The copy can't be kept: still unsaved, said how to save it.
  const p3 = pathOf('Nov3');
  writeFile(p3, ownJson('Trojka.'));
  reset();
  await openFromPath(p3);
  writeFile(p3, newerJson('Novější trojka.'));
  const keepCopy = h.saveConflictCopy;
  h.saveConflictCopy = async () => ({ error: 'úložiště je plné' });
  const noCopy = await userEdits('Neuložená.');
  h.saveConflictCopy = keepCopy;
  eq('#128 local: the copy failed -> not saved, still pending, Save as said', [noCopy, store.pending, /Uložit jako/.test(store.error ?? ''), store.newer], [false, true, true, 'found']);
  // G4: opening another project fails (nothing replaced) -> back here still unsaved (never taken for saved).
  const failedOpen = await openFromPath(`${ROOT}/Neni/Neni.aidraft.json`);
  eq('#128 G4: a failed opening keeps the unsaved work unsaved', [failedOpen !== null, where(), store.pending, store.newer], [true, 'Nov3.aidraft.json', true, 'found']);

  // Save as of a newer app's project: this app's own copy (no write level, what it can't read not in it);
  // the original untouched; the window editable then.
  reset();
  await openFromPath(p1);
  const realPick = store.pickFolder.bind(store);
  store.pickFolder = async () => ROOT;
  await store.saveAsLocal();
  store.pickFolder = realPick;
  const copy = files.get(pathOf('Nov1 (kopie)')) ?? '';
  const cp = JSON.parse(copy || '{}') as Project & { future?: unknown };
  eq('#128 Save as: own copy, original untouched, editable', [cp.rev?.rw ?? null, cp.rev?.lv, 'future' in cp, cp.blocks?.map((b) => b.text), files.get(p1) === N1, store.newer, open.rev?.rw ?? null], [APP_LEVEL, APP_LEVEL, false, ['Novější text.'], true, null, APP_LEVEL]);
  reset();

  // Drive delivery: a newer app's version on Drive, as the base, or queued -> refused (the snapshot waits),
  // nothing uploaded, the base untouched; the same version not downloaded again.
  const base = ownJson('Báze.', 5);
  const mineD = ownJson('Báze. Moje.', 6);
  const deliverN = async (id: string, b: string, remote: string, mine: string, version = '2') => {
    const got = { uploads: 0, reads: 0 };
    const io = {
      version: async () => version,
      read: async () => (got.reads++, remote),
      upload: async () => (got.uploads++, { version: '3' }),
    };
    const err = await deliverDriveSnapshot(id, mine, io as never).then(() => null, (e: unknown) => e);
    return { ...got, refused: err instanceof DriveNewer && err instanceof Refused, base: (await getDoc(`base:drive:uT:${id}`))?.content === b };
  };
  await putDoc({ key: 'base:drive:uT:dN1', content: base, version: '1' });
  const r1 = await deliverN('dN1', base, newerJson('Na Disku novější.'), mineD);
  const r1b = await deliverN('dN1', base, newerJson('Na Disku novější.'), mineD);
  eq('#128 Drive: a newer app\'s version on Drive -> refused, nothing uploaded, base untouched; not read again', [r1.refused, r1.uploads, r1.base, r1b.refused, r1b.reads], [true, 0, true, true, 0]);
  await putDoc({ key: 'base:drive:uT:dN2', content: base, version: '1' });
  const r2 = await deliverN('dN2', base, ownJson('Na Disku.', 6), newerJson('Z novější karty.'));
  eq('#128 Drive: a snapshot a newer app queued -> refused before reading', [r2.refused, r2.reads, r2.uploads], [true, 0, 0]);
  const nb = newerJson('Báze z novější verze.');
  await putDoc({ key: 'base:drive:uT:dN3', content: nb, version: '1' });
  const r3 = await deliverN('dN3', nb, nb, mineD, '1');
  eq('#128 Drive: the base a newer app\'s, Drive unchanged since -> never uploaded over it', [r3.refused, r3.uploads, r3.base], [true, 0, true]);

  // Opening from Drive: a newer app's version shown read-only, nothing on the device replaced by it; with
  // this device's unsent work, that work shown (read-only) and kept queued.
  let shownD: Project = newProject();
  const dStore = (content: string) =>
    new ProjectStore(
      { project: () => shownD, changed() {}, setRev() {}, applyMerged() {}, writeLevel: () => writeLevelOf(shownD) },
      { open: async () => ({ file: { name: 'Nov.aidraft.json', modifiedTime: new Date().toISOString(), version: '7' }, content, folderId: null }) } as never,
    );
  const load = (c: string) => void (shownD = normalizeProject(JSON.parse(c)));
  const s1 = dStore(newerJson('Disk novější.'));
  await s1.openDrive('dN4', '', undefined, load);
  eq('#128 Drive open: newer -> read-only, no base / device copy written', [s1.newer, s1.readOnly, (await getDoc('base:drive:uT:dN4')) ?? null, (await getDoc('cache:drive:uT:dN4')) ?? null], ['opened', true, null, null]);
  s1.set({ kind: 'memory' }, 'x');
  await putDoc({ key: 'base:drive:uT:dN5', content: base, version: '1' });
  await putDoc({ key: 'cache:drive:uT:dN5', content: mineD });
  await syncQueue.enqueue('drive-save', 'dN5', mineD, true, 'uT');
  const s2 = dStore(newerJson('Disk novější.'));
  const seen5: [string, number | undefined][] = [];
  (s2 as unknown as { host: { newerSeen?: (k: string, rw?: number) => void } }).host.newerSeen = (k, rw) => void seen5.push([k, rw]);
  await s2.openDrive('dN5', '', undefined, load);
  eq('#144: own work over a newer version on Drive -> the start page told, with its write level', seen5, [['drive:dN5', APP_LEVEL + 1]]);
  eq('#128 Drive open: own unsent work over a newer version -> that work shown, read-only, still queued, base untouched', [shownD.blocks.map((b) => b.text).includes('Báze. Moje.'), s2.newer, s2.readOnly, (await outbox('dN5')).includes(mineD), (await getDoc('base:drive:uT:dN5'))?.content === base], [true, 'found', true, true, true]);
  s2.set({ kind: 'memory' }, 'x');
  await syncQueue.discard('drive-save', 'dN5');

  // G4: Save as that fails leaves a newer app's project read-only where it is (its stamp unchanged).
  shownD = normalizeProject(JSON.parse(newerJson('Disk novější.')));
  const sFail = new ProjectStore(
    { project: () => shownD, changed() {}, setRev: (r) => void (shownD.rev = r), applyMerged() {}, writeLevel: () => writeLevelOf(shownD) },
    { create: async () => { throw new Error('offline'); } } as never,
  );
  const failed = await sFail.saveAsDrive().then(() => 'saved', () => 'failed');
  eq('#128 G4: Save as failed -> still read-only, the stamp unchanged', [failed, sFail.newer, shownD.rev?.rw], ['failed', 'opened', APP_LEVEL + 1]);

  // G4: writeLocal's other branches – a newer app's file is never written over:
  // the same text, only what this app can't read differs (nothing to merge) …
  const p4 = pathOf('Nov4');
  writeFile(p4, ownJson('Stejný text.'));
  reset();
  await openFromPath(p4);
  const same = JSON.stringify({ ...(JSON.parse(ownJson('Stejný text.', 9)) as object), future: { x: 1 }, rev: { updatedAt: 9, version: 9, lv: APP_LEVEL + 1, rw: APP_LEVEL + 1 } });
  writeFile(p4, same);
  copies.length = 0;
  store.changed();
  await store.save();
  eq('#128 G4 local: only unknown parts differ -> not written over', [files.get(p4) === same, store.newer], [true, 'found']);
  // … no base anywhere (a backup bound to the file) …
  const p5 = pathOf('Nov5');
  const N5 = newerJson('Bez báze.');
  writeFile(p5, N5);
  reset();
  await deleteDocs(`base:local:${p5}`);
  store.set({ kind: 'local', dir: p5.replace(/\/[^/]*$/, ''), file: 'Nov5.aidraft.json' }, 'Nov5');
  open = newProject([{ id: 'z5', type: 'action', text: 'Záloha.' }]);
  copies.length = 0;
  await userEdits('Pátá.');
  eq('#128 G4 local: no base, the file a newer app\'s -> not written over, own work in a copy', [files.get(p5) === N5, copies.some((c) => c.includes('Pátá.')), store.newer], [true, true, 'found']);
  // … a base that is no project.
  const p6 = pathOf('Nov6');
  const N6 = newerJson('Neplatná báze.');
  writeFile(p6, N6);
  reset();
  await putDoc({ key: `base:local:${p6}`, content: '{rozbité', version: '1' });
  store.set({ kind: 'local', dir: p6.replace(/\/[^/]*$/, ''), file: 'Nov6.aidraft.json' }, 'Nov6');
  open = newProject([{ id: 'z6', type: 'action', text: 'Záloha.' }]);
  copies.length = 0;
  await userEdits('Šestá.');
  eq('#128 G4 local: an unreadable base, the file a newer app\'s -> not written over, no copy of it', [files.get(p6) === N6, copies.every((c) => !c.includes('Neplatná báze.')), store.newer], [true, true, 'found']);
  reset();

  // G4: replacing a damaged file while a newer app's version is known on the device: nothing replaced – the
  // save then keeps this window's work as a copy.
  {
    const hd = h as unknown as { fileDamaged?: (d: unknown, offer: boolean) => void };
    const asked: unknown[] = [];
    hd.fileDamaged = (d) => void asked.push(d);
    const p7 = pathOf('Nov7');
    const good7 = ownJson('Dobrá.');
    writeFile(p7, good7);
    reset();
    await openFromPath(p7);
    const cut7 = good7.slice(0, good7.length >> 1);
    writeFile(p7, cut7);
    await userEdits('Po pádu.');
    await wait(0);
    await putDoc({ key: `base:local:${p7}`, content: newerJson('Novější v zařízení.'), version: '99' });
    const r7 = asked.length ? await store.replaceDamaged(asked[0] as never) : null;
    eq('#128 G4: replacing a damaged file, a newer version known here -> nothing replaced', [asked.length, r7?.kind, files.get(p7) === cut7], [1, 'changed', true]);
    hd.fileDamaged = undefined;
    reset();
  }

  // G4: the open Drive project – delivery finds a newer app's version: read-only ('found'); what was typed
  // before still goes to the outbox (delivered once this app is updated).
  const ioQ = {
    version: async () => '1',
    read: async () => ownJson('Báze.', 5),
    upload: async () => ({ version: '1' }),
    open: async () => ({ file: { name: 'NovQ.aidraft.json', modifiedTime: new Date().toISOString(), version: '1' }, content: ownJson('Báze.', 5), folderId: null }),
  };
  const seenQ: string[] = [];
  const sQ = new ProjectStore({ project: () => shownD, changed() {}, setRev: (r) => void (shownD.rev = r), applyMerged() {}, writeLevel: () => writeLevelOf(shownD), newerSeen: (k) => void seenQ.push(k) }, ioQ as never);
  await sQ.openDrive('dNQ', '', undefined, load);
  shownD = { ...shownD, blocks: [...shownD.blocks, { id: 'q1', type: 'action', text: 'Odeslané.' }] };
  sQ.changed();
  await sQ.save();
  ioQ.version = async () => '8';
  ioQ.read = async () => newerJson('Disk novější.');
  shownD = { ...shownD, blocks: [...shownD.blocks, { id: 'q2', type: 'action', text: 'Napsané před nálezem.' }] };
  sQ.changed();
  await sQ.deliverQueued(await syncQueue.pendingFor('drive-save', 'dNQ', 'uT')).catch(() => undefined);
  await wait(30);
  const queuedQ = await outbox('dNQ');
  eq('#128 G4 Drive: delivery of the open project finds a newer version -> found, typed text queued', [sQ.newer, queuedQ.some((c) => c.includes('Napsané před nálezem.'))], ['found', true]);
  eq('#144: the start page is told (its card marked)', seenQ, ['drive:dNQ']);
  sQ.set({ kind: 'memory' }, 'x');
  await syncQueue.discard('drive-save', 'dNQ');

  h.writeLevel = undefined;
  h.saveConflictCopy = undefined;
}

// ==================================================================== #229 – a live session never left for a file that won't open
{
  const oh = opener as unknown as { h: { beforeSwitch: () => Promise<boolean> } };
  const bs0 = oh.h.beforeSwitch;
  let switches = 0;
  let readsAtSwitch = -1;
  oh.h.beforeSwitch = async () => (switches++, (readsAtSwitch = textReads), true);
  try {
    // A missing file (e.g. a recent file moved away): reported, A never left, still bound to A
    await openA();
    switches = 0;
    const n0 = opened.length;
    const gone = await openFromPath('/Stažené/neni-tu.aidraft.json');
    eq('#229 missing file: reported and rethrown, A never left (no switch), still bound to A', [gone instanceof Error, switches, where(), opened.length - n0], [true, 0, 'Alfa.aidraft.json', 1]);
    // A damaged project file: the same
    writeFile('/Stažené/poskozeny.aidraft.json', '{"blocks": [');
    switches = 0;
    const n1 = opened.length;
    const bad = await openFromPath('/Stažené/poskozeny.aidraft.json');
    eq('#229 damaged project file: A never left, still bound to A, shown unchanged, told once', [bad !== null, switches, where(), open.meta.title, opened.length - n1], [true, 0, 'Alfa.aidraft.json', 'Alfa', 1]);
    // A damaged Final Draft file to import: the same
    writeFile('/Stažené/zly.fdx', '<!DOCTYPE x []><FinalDraft/>');
    const n2 = opened.length;
    const badFdx = await openFromPath('/Stažené/zly.fdx');
    eq('#229 damaged .fdx: A never left, still bound to A, told once', [badFdx !== null, switches, where(), opened.length - n2], [true, 0, 'Alfa.aidraft.json', 1]);
    await userEdits('Po nepovedeném otevření.');
    eq('#229 … the next edit goes into A', files.get(pathOf('Alfa'))!.includes('Po nepovedeném otevření.'), true);
    // A good file: read (checked) first, left, then read again (what leaving saved is what is opened)
    writeFile(pathOf('Beta'), JSON.stringify(projectNamed('Beta', 'Projekt Beta.')));
    switches = 0;
    textReads = 0;
    const ok = await openFromPath(pathOf('Beta'));
    eq('#229 good file: checked before leaving (read once before the switch), then opened', [ok, switches, readsAtSwitch, where(), open.meta.title], [null, 1, 1, 'Beta.aidraft.json', 'Beta']);
    // The file open now opened again: what leaving saved into it is what is shown (read after the switch)
    await openA();
    oh.h.beforeSwitch = async () => {
      switches++;
      await userEdits('Uloženo při odchodu.');
      return true;
    };
    switches = 0;
    await openFromPath(pathOf('Alfa'));
    eq('#229 the open file again: the content saved on leaving is opened', [switches, open.blocks.some((b) => b.text === 'Uloženo při odchodu.')], [1, true]);
    // The open file damaged on the disk meanwhile: left first all the same (leaving decides about it, #27) – never refused unread
    await openA();
    oh.h.beforeSwitch = async () => (switches++, true);
    switches = 0;
    writeFile(pathOf('Alfa'), '{"blocks": [');
    await openFromPath(pathOf('Alfa'));
    eq('#229 the open file damaged on disk: left first (not checked by reading it first)', switches, 1);
    // Soubor → Otevřít in the browser: cancelled or unreadable – never left
    oh.h.beforeSwitch = async () => (switches++, true);
    switches = 0;
    await openA();
    switches = 0;
    const n3 = opened.length;
    await opener.openChosen(async () => null);
    const n4 = opened.length;
    const bc = await opener.openChosen(async () => ({ path: null, name: 'zly.json', content: '{nope' })).then(() => null, (e) => e);
    eq('#229 browser: cancelled (nothing said) and unreadable (told once) – no switch, A bound and shown', [switches, n4 - n3, opened.length - n4, bc !== null, where(), open.meta.title], [0, 0, 1, true, 'Alfa.aidraft.json', 'Alfa']);
  } finally {
    oh.h.beforeSwitch = bs0;
  }
}

// ==================================================================== G4 #229 – follow-ups
{
  // Without Web Locks: the project being opened (the user asked about leaving the open one) is never delivered meanwhile
  const content = JSON.stringify(projectNamed('Nezamčený', 'Na Disku.'));
  const uploadsN: string[] = [];
  const ioN = {
    version: async () => '1',
    read: async () => content,
    upload: async (_id: string, c: string) => (uploadsN.push(c), { version: '2' }),
    open: async () => ({ file: { name: 'Nezamceny.aidraft.json', modifiedTime: new Date().toISOString(), version: '1' }, content, folderId: null }),
  };
  let shownN = newProject();
  const qn = new ProjectStore({ project: () => shownN, changed() {}, setRev() {}, applyMerged(_s, m) { shownN = m; } }, ioN);
  await putDoc({ key: 'base:drive:uT:dNL', content, version: '1' });
  await syncQueue.enqueue('drive-save', 'dNL', JSON.stringify(projectNamed('Nezamčený', 'Na Disku. Neodesláno.')), true);
  let during: unknown = 'not run';
  const declined = await qn
    .openDrive('dNL', 'Nezamceny', undefined, (c) => (shownN = JSON.parse(c) as Project), undefined, async () => {
      during = await qn.deliverQueued(await syncQueue.pendingFor('drive-save', 'dNL')).then(() => 'delivered', (e: Error) => e.message);
      return false;
    })
    .then(() => 'opened', (e) => (e as Error).constructor.name);
  eq('G4 #229 no locks: not delivered while asked (busy), nothing uploaded, declined', [during, uploadsN.length, declined], ['Projekt se právě otevírá.', 0, 'Declined']);
  const after = await qn.deliverQueued(await syncQueue.pendingFor('drive-save', 'dNL')).then(() => 'delivered', (e: Error) => e.message);
  eq('G4 #229 no locks: delivered once no longer being opened', [after, uploadsN.length], ['delivered', 1]);
  await syncQueue.discard('drive-save', 'dNL');
  new ProjectStore({ project: () => open, changed() {}, setRev() {}, applyMerged(_s, m) { open = m; } }); // the default handler back

  // Otevřít nedávné says why itself: the opener tells nothing, still throws (never twice, G4 #229)
  await openA();
  const nr = opened.length;
  const quiet = await withFaults({}, () => opener.openPath('/Stažené/neni-tu.aidraft.json', false));
  writeFile('/Stažené/poskozeny2.aidraft.json', '{"blocks": [');
  const quiet2 = await withFaults({}, () => opener.openPath('/Stažené/poskozeny2.aidraft.json', false));
  eq('G4 #229 openPath without reporting: missing and damaged – thrown, nothing told, A kept', [quiet instanceof Error, quiet2 !== null, opened.length - nr, where()], [true, true, 0, 'Alfa.aidraft.json']);
  // Save as: `before` (leaving a colleague's session) runs only once the folder is chosen, before the copy is made
  await openA();
  const realPick = store.pickFolder.bind(store);
  const log: string[] = [];
  store.pickFolder = async () => (log.push('pick'), null);
  const cancelled = await store.saveAsLocal(undefined, async () => void log.push('before'));
  eq('G4 #229 Save as cancelled in the folder dialog: `before` never run', [cancelled, log], [false, ['pick']]);
  store.pickFolder = async () => (log.push('pick'), ROOT);
  open = { ...open, share: { pid: 'kolegaPid', owner: 'kolega' } } as Project;
  const ok = await store.saveAsLocal(undefined, async () => {
    log.push('before');
    delete open.share;
  });
  // #584 (D-204): the window gets its own file – a colleague's project is the user's own from then on; cancelled, failed
  // or another project opened meanwhile: nothing changes
  {
    const { saveAsStep } = await import('../src/opening');
    const openWas = open;
    const did: string[] = [];
    const step = (save: () => Promise<boolean>, still = () => true) => saveAsStep({ save, still, locKey: () => store.locKey, ownFile: () => void did.push('own'), downloaded: () => void did.push('download') });
    store.set({ kind: 'memory' }, 'Od kolegy');
    store.pickFolder = async () => null;
    const no = await step(() => store.saveAsLocal());
    store.pickFolder = async () => { throw new Error('dialog selhal'); };
    const failed = await step(() => store.saveAsLocal()).catch(() => 'chyba');
    store.pickFolder = async () => ROOT;
    eq('#584 desktop: Uložit jako cancelled or failed – nothing changes', [no, failed, store.locKey, did], [false, 'chyba', null, []]);
    const yes = await step(() => store.saveAsLocal());
    eq('#584 desktop: saved – the window has its own file', [yes, store.locKey?.startsWith('local:'), did], [true, true, ['own']]);
    eq('#584: another project opened while saving – nothing changes', [await step(async () => true, () => false), did], [false, ['own']]);
    open = openWas;
  }
  store.pickFolder = realPick;
  const copy = [...files.entries()].find(([k]) => k.includes('Alfa (') || (k !== pathOf('Alfa') && k.endsWith('/Alfa.aidraft.json') && k.startsWith(ROOT)));
  eq('G4 #229 Save as: `before` after the folder, the copy without the sharing', [ok, log, !!copy, copy ? copy[1].includes('kolegaPid') : null], [true, ['pick', 'pick', 'before'], true, false]);
}

// #350: how far two versions are apart counts a cue's dual dialogue mark (a version told apart by it alone).
{
  const { distance } = await import('../src/store');
  const p = newProject();
  p.blocks = [{ id: 'c1', type: 'character', text: 'ANNA' }, { id: 'd1', type: 'dialogue', text: 'Ahoj.' }, { id: 'c2', type: 'character', text: 'BOB' }];
  const q = { ...p, blocks: p.blocks.map((b) => (b.id === 'c2' ? { ...b, dual: 1 as const } : b)) };
  eq('#350 distance: the same blocks = 0, a dual mark more = the block in neither (2)', [distance(p, { ...p, blocks: p.blocks.map((b) => ({ ...b })) }), distance(p, q)], [0, 2]);
}

// #350 (the owner's decision 2026-12-22): a colour / dual mark of a joined or deleted element is told after
// the merge – the counts of both merges (the file's and the one after it) summed into the message.
{
  type Rep = import('../src/local/merge').MergeReport;
  const detail = (ProjectStore as unknown as { detail(a?: Rep, b?: Rep): import('../src/local/merge').NoticeDetail }).detail;
  const rep = (lostFields?: Rep['lostFields']): Rep => ({ found: [], total: 1, deviceOnly: [], overflow: false, copies: [], lostEdits: 0, lostBlocks: 0, marked: 0, ...(lostFields ? { lostFields } : {}) });
  eq('#350 merge message: both merges summed', detail(rep({ here: 1, there: 0, records: 1, color: true, dual: false }), rep({ here: 0, there: 2, records: 3, color: false, dual: true })).lostFields, { here: 1, there: 2, records: 4, color: true, dual: true });
  eq('#350 merge message: one merge only', detail(undefined, rep({ here: 0, there: 1, records: 1, color: false, dual: true })).lostFields, { here: 0, there: 1, records: 1, color: false, dual: true });
  eq('#350 merge message: none – left out', 'lostFields' in detail(rep(), rep()), false);
}

// #358: another project's file on Drive rewritten (a branch's base after its merge) – only while it is what
// was read; changed meanwhile or declined: nothing written; a failed upload throws (the caller says so).
{
  let content = '{"v":1}';
  let version = '7';
  let failUpload = false;
  let between: (() => void) | null = null;
  const uploads: string[] = [];
  const io = {
    version: async () => version,
    read: async () => {
      const c = content;
      between?.();
      return c;
    },
    upload: async (_id: string, c: string) => {
      if (failUpload) throw new Error('Disk nedostupný');
      uploads.push(c);
      content = c;
      version = String(Number(version) + 1);
      return { version };
    },
  };
  const rs = new ProjectStore({ project: () => newProject(), changed() {}, setRev() {}, applyMerged() {} }, io);
  eq('#358 rewrite: written', [await rs.rewriteAt('drive:bR', (c) => c.replace('1', '2')), uploads], ['written', ['{"v":2}']]);
  // (Another device's write at the same moment: tests/drivelineage-test.ts, #641.)
  content = '{"v":2}';
  uploads.length = 1;
  eq('#358 rewrite: declined – nothing written', [await rs.rewriteAt('drive:bR', () => null), uploads.length], ['left', 1]);
  between = () => {
    version = '99';
  };
  eq('#358 rewrite: changed meanwhile – nothing written', [await rs.rewriteAt('drive:bR', (c) => c + ' '), uploads.length, content], ['changed', 1, '{"v":2}']);
  between = null;
  const kept = content;
  content = JSON.stringify({ v: 3, rev: { updatedAt: 1, version: 1, rw: APP_LEVEL + 1 } });
  eq('#358 rewrite: a newer app’s file – nothing written', [await rs.rewriteAt('drive:bR', (c) => c + ' '), uploads.length], ['left', 1]);
  content = kept;
  failUpload = true;
  let threw = false;
  try {
    await rs.rewriteAt('drive:bR', (c) => c + ' ');
  } catch {
    threw = true;
  }
  eq('#358 rewrite: a failed upload throws, the file as it was', [threw, content], [true, '{"v":2}']);
}
// …and a local file: through the checked write (its time), never over a change made meanwhile.
{
  const f = '/rw358/Větev.aidraft.json';
  const proj = JSON.stringify(newProject());
  files.set(f, proj);
  mtimes.set(f, 5000);
  const rs = new ProjectStore({ project: () => newProject(), changed() {}, setRev() {}, applyMerged() {} });
  const next = proj.replace('"blocks"', '"x":1,"blocks"');
  eq('#358 rewrite local: written', [await rs.rewriteAt(`local:${f}`, () => next), files.get(f) === next], ['written', true]);
  const r = await rs.rewriteAt(`local:${f}`, (c) => {
    files.set(f, c + ' ');
    mtimes.set(f, 9_000_000);
    return c.replace('"x":1', '"x":2');
  });
  eq('#358 rewrite local: changed meanwhile – nothing written', [r, files.get(f)], ['changed', next + ' ']);
  eq('#358 rewrite local: declined', [await rs.rewriteAt(`local:${f}`, () => null), files.get(f)], ['left', next + ' ']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
