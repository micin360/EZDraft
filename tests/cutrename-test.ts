// A project whose file is named otherwise than its folder (#822): the list of projects shows it; a rename the app ended
// in the middle of is finished when the project is opened, and only that one. A fake Tauri over a real folder on the disk.
import './offline-setup';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { newProject, normalizeProject, type Project } from '../src/types';
import { nextRev } from '../src/caps';
import { FakeBusHub, FakeLockHub } from './fakes/locks';

(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const norm = (p: string) => p.replace(/\\/g, '/').replace(/(?!^)\/+/g, '/');
const TMP = norm(fs.realpathSync(fs.mkdtempSync(`${tmpdir()}/ezd-822-`)));
/** The app's own rename command is there (Windows, macOS, Linux); without it the fs plugin is used (iPadOS). */
let native = true;
/** The app ends in the next rename, its folder renamed and its file not. */
let ends = false;
let hung = false;
/** … or in the step between: the file has its new name, and the old one still. */
let twice = false;
/** Folders that can't be read. */
const closed = new Set<string>();
/** The folder dialog, the access to what it picked, the warning about a wide folder (#123). */
let dialog = async (): Promise<unknown> => null;
let access = async (): Promise<void> => undefined;
let warned = async (): Promise<unknown> => null;
const granted: (string | null)[] = [];
let calls = 0;
/** The most answers of the disk waited for at once. */
let atOnce = 0;
let waiting = 0;
/** Folders the app may not look into. */
const forbidden = new Set<string>();
/** How long an answer of the disk takes (a network folder). */
let latency = 0;
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: Record<string, unknown>, options?: { headers?: Record<string, string> }) {
    const p = args?.path !== undefined ? norm(String(args.path)) : '';
    if (cmd.startsWith('plugin:fs|')) {
      calls++;
      atOnce = Math.max(atOnce, ++waiting);
      if (latency) await new Promise((r) => setTimeout(r, latency));
      waiting--;
      if ([...forbidden].some((d) => p.startsWith(`${d}/`))) throw new Error(`forbidden path: ${p}, maybe it is not allowed on the scope for \`allow-exists\` permission in your capability file`);
    }
    switch (cmd) {
      case 'plugin:fs|exists':
        return fs.existsSync(p);
      case 'plugin:fs|read_dir':
        if (closed.has(p)) throw new Error('přístup odepřen');
        return fs.readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, isDirectory: e.isDirectory(), isFile: e.isFile(), isSymlink: e.isSymbolicLink() }));
      case 'plugin:fs|stat': {
        const s = fs.statSync(p);
        return { isFile: s.isFile(), isDirectory: s.isDirectory(), isSymlink: false, size: s.size, mtime: Math.floor(s.mtimeMs), atime: null, birthtime: null, readonly: false };
      }
      case 'plugin:fs|read_text_file':
        return new Uint8Array(fs.readFileSync(p));
      case 'plugin:fs|write_text_file':
        fs.writeFileSync(norm(decodeURIComponent(options!.headers!.path)), Buffer.from(args as unknown as Uint8Array));
        return;
      case 'plugin:fs|mkdir':
        fs.mkdirSync(p, { recursive: !!(args.options as { recursive?: boolean } | undefined)?.recursive });
        return;
      case 'plugin:fs|rename':
        if (hung) return new Promise(() => undefined);
        fs.renameSync(norm(String(args.oldPath)), norm(String(args.newPath)));
        if (ends) [ends, hung] = [false, true];
        return;
      case 'pick_folder':
        return dialog();
      case 'grant_folder':
        granted.push(args.path as string | null);
        return access();
      case 'plugin:dialog|message':
        return warned();
      case 'local_write':
        // (As the command answers when the folder is gone; else the fs plugin writes.)
        return { kind: options!.headers!['ezd-expect'] === 'newfolder' || fs.existsSync(norm(decodeURIComponent(options!.headers!['ezd-dir']))) ? 'unsupported' : 'missing' };
      case 'local_rename': {
        if (!native) return { kind: 'unsupported' };
        const a = args as { dir: string; file: string; toDir: string | null; toFile: string };
        const dir = norm(a.toDir ?? a.dir);
        if (!fs.existsSync(`${norm(a.dir)}/${a.file}`)) return { kind: 'missing' };
        if (a.toDir !== null && fs.existsSync(dir)) return { kind: 'exists' };
        if (fs.existsSync(`${norm(a.dir)}/${a.toFile}`)) {
          // (As the command does: one file under both names loses the old one.)
          const [x, y] = [a.file, a.toFile].map((f) => fs.statSync(`${norm(a.dir)}/${f}`));
          if (a.toDir !== null || x.ino !== y.ino || x.nlink < 2) return { kind: 'exists' };
          fs.unlinkSync(`${norm(a.dir)}/${a.file}`);
          return { kind: 'renamed', dir: `//?/${dir}`, file: a.toFile };
        }
        if (a.toDir !== null) fs.renameSync(norm(a.dir), dir);
        if (twice) {
          twice = false;
          fs.linkSync(`${dir}/${a.file}`, `${dir}/${a.toFile}`);
          return new Promise(() => undefined);
        }
        if (ends) {
          ends = false;
          return new Promise(() => undefined);
        }
        fs.renameSync(`${dir}/${a.file}`, `${dir}/${a.toFile}`);
        return { kind: 'renamed', dir: `//?/${dir}`, file: a.toFile }; // (written the system's way, as on Windows)
      }
      case 'plugin:path|join':
        return norm((args.paths as string[]).join('/'));
      case 'plugin:path|dirname':
        return p.replace(/\/[^/]*$/, '');
      case 'plugin:path|basename':
        return p.split('/').pop();
      case 'plugin:path|resolve_directory':
        return TMP;
      default:
        throw new Error(`neočekávaný příkaz Tauri: ${cmd}`);
    }
  },
};

const { ProjectStore } = await import('../src/store');
const { ProjectLocks, localLockKey } = await import('../src/local/projectlock');
const { SyncQueue } = await import('../src/local/syncqueue');
const { readMoves, writeMoves } = await import('../src/local/moves');
const { getDoc, putDoc, deleteDocs } = await import('../src/local/db');
const { finishCutRename } = await import('../src/cutrename');

const BASE = `${TMP}/AIDraft`;
fs.mkdirSync(BASE);
const EXT = '.aidraft.json';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lh = new FakeLockHub();
const lb = new FakeBusHub();
/** Asked for once a project is open; by the store itself. */
let went: [string, string | null][] = [];
let brought: [string, string | null][] = [];
const short = (k: string | null) => k && k.replace(`local:${BASE}/`, '').replaceAll(EXT, '');
/** Files of their own the projects got (what main.ts puts among the recent ones). */
const made: string[] = [];
type W = { id: string; shown: Project; store: InstanceType<typeof ProjectStore> };
let ids = 0;
const win = (): W => {
  const id = `W${++ids}`;
  const w = { id, shown: newProject() } as W;
  w.store = new ProjectStore(
    { project: () => w.shown, changed() {}, setRev: (rev) => void (w.shown.rev = rev), applyMerged: (_s, m) => void (w.shown = m), placeMoved: (a, b) => void brought.push([short(a)!, short(b)]), madeFile: async (p) => void made.push(p) },
    undefined,
    { locks: new ProjectLocks(lh.client(id), lb.client(id)), queue: new SyncQueue(), localIoWaitMs: 150 },
  );
  return w;
};
const project = (text: string, rev = true): Project => {
  const p = newProject();
  p.blocks = [{ id: 'a1', type: 'action', text }];
  if (rev) p.rev = nextRev(p);
  return p;
};
const put = (path: string, p: Project | string, root = BASE) => {
  const full = `${root}/${path}`;
  fs.mkdirSync(full.replace(/\/[^/]*$/, ''), { recursive: true });
  fs.writeFileSync(full, typeof p === 'string' ? p : JSON.stringify(p));
  return full;
};
const open = async (w: W, path: string) => void (w.shown = normalizeProject(JSON.parse(await w.store.openLocal(path))));
const read = (path: string) => (fs.existsSync(`${BASE}/${path}`) ? fs.readFileSync(`${BASE}/${path}`, 'utf8') : '');
/** Everything in a folder of the projects, with what it holds. */
const tree = (dir: string, root = BASE): Record<string, string> => {
  const full = `${root}/${dir}`;
  if (!fs.existsSync(full)) return {};
  return Object.fromEntries(fs.readdirSync(full).sort().map((n) => {
    const text = fs.statSync(`${full}/${n}`).isDirectory() ? '' : fs.readFileSync(`${full}/${n}`, 'utf8');
    return [n, /"text":"([^"]*)"/.exec(text)?.[1] ?? text];
  }));
};
const cards = async (dir: string, root?: string) => (await win().store.listLocal(root)).filter((p) => p.dir === `${root ?? BASE}/${dir}`).map((p) => [p.name, p.file]).sort();
/** As main.ts does it once a project is open; what went with the project's place is noted. */
let locked = false;
let left = false;
const finish = async (w: W): Promise<string | null> => {
  went = [];
  const done = await finishCutRename({
    store: w.store,
    still: () => !left,
    readOnly: () => locked,
    movePlace: (a, b) => void went.push([short(a)!, short(b)]),
    rename: (name) => w.store.rename(name).then(() => true, () => false),
  });
  return done ? w.store.name : null;
};
/** Opened from <from>, F2 to <to>, the app ends when only the folder is renamed. */
const cutOff = async (from: string, to: string, p: Project, root = BASE) => {
  const w = win();
  await open(w, put(`${from}/${from}${EXT}`, p, root));
  ends = true;
  void w.store.rename(to);
  for (let i = 0; i < 400 && !(fs.existsSync(`${root}/${to}`) && !ends); i++) await wait(5);
  hung = false;
  // The window is gone with the app: its rename never goes on, its locks are free.
  lh.crash(w.id);
  lb.crash(w.id);
  return `${root}/${to}/${from}${EXT}`;
};
const note = (from: string, root = BASE) => readMoves({ dir: `${root}/${from}`, file: `${from}${EXT}` });

// ---- the app ends between the folder and the file
for (const n of [true, false]) {
  native = n;
  const [a, b, how] = n ? ['Stary', 'Novy', 'the app’s command'] : ['Stary2', 'Novy2', 'the fs plugin'];
  const path = await cutOff(a, b, project('Text.'));
  eq(`${how}: on the disk after the end`, tree(b), { [`${a}${EXT}`]: 'Text.' });
  eq(`${how}: the project has its card`, await cards(b), [[a, `${a}${EXT}`]]);
  const w = win();
  await open(w, path);
  eq(`${how}: opened: the rename is finished, nothing written over`, [await finish(w), tree(b), fs.existsSync(`${BASE}/${a}`)], [b, { [`${b}${EXT}`]: 'Text.' }, false]);
  eq(`${how}: the window goes on in the new file`, [w.store.name, w.store.locKey], [b, `local:${BASE}/${b}/${b}${EXT}`]);
  eq(`${how}: one card, under the new name; nothing more to finish`, [await cards(b), (await note(a)).some((m) => (m as { going?: boolean }).going), await finish(w)], [[[b, `${b}${EXT}`]], false, null]);
  w.shown = { ...w.shown, blocks: [...w.shown.blocks, { id: 'x', type: 'action', text: 'Dál.' }] };
  w.store.changed();
  eq(`${how}: saving goes there`, [await w.store.save(), read(`${b}/${b}${EXT}`).includes('Dál.')], [true, true]);
  await w.store.rename(`${b} dalsi`);
  eq(`${how}: the next rename takes the folder and the file`, [tree(b), Object.keys(tree(`${b} dalsi`))], [{}, [`${b} dalsi${EXT}`]]);
}
native = true;

// ---- F2 at once after it (nothing finished it yet)
{
  const w = win();
  await open(w, await cutOff('Pred', 'Pul', project('F2.')));
  await w.store.rename('Cely');
  eq('F2 after a rename cut off: the folder and the file are renamed together', [tree('Pul'), tree('Cely'), await cards('Cely'), w.store.name], [{}, { [`Cely${EXT}`]: 'F2.' }, [['Cely', `Cely${EXT}`]], 'Cely']);
  // … to the very name it was getting
  const v = win();
  await open(v, await cutOff('Pred3', 'Pul3', project('F2.')));
  await v.store.rename('Pul3');
  eq('F2 to the name it was getting', [tree('Pul3'), v.store.name], [{ [`Pul3${EXT}`]: 'F2.' }, 'Pul3']);
}

// ---- a folder renamed in the file manager
{
  const w = win();
  await open(w, put(`Film/Film${EXT}`, project('Ručně.')));
  fs.renameSync(`${BASE}/Film`, `${BASE}/Muj film`);
  eq('renamed in the file manager: a card', await cards('Muj film'), [['Film', `Film${EXT}`]]);
  const v = win();
  await open(v, `${BASE}/Muj film/Film${EXT}`);
  eq('… the app renames nothing by itself', [await finish(v), tree('Muj film')], [null, { [`Film${EXT}`]: 'Ručně.' }]);
  await v.store.rename('Jiny');
  eq('… F2 renames the file, the folder keeps the user’s name; the card stays', [tree('Muj film'), fs.existsSync(`${BASE}/Jiny`), await cards('Muj film')], [{ [`Jiny${EXT}`]: 'Ručně.' }, false, [['Jiny', `Jiny${EXT}`]]]);
  // The folder of a rename cut off, renamed once more by the user
  await cutOff('Rucne', 'Rucne novy', project('Dvakrát.'));
  fs.renameSync(`${BASE}/Rucne novy`, `${BASE}/Rucne jinak`);
  const u = win();
  await open(u, `${BASE}/Rucne jinak/Rucne${EXT}`);
  eq('a rename cut off, then the folder renamed by the user: left so', [await finish(u), tree('Rucne jinak'), await cards('Rucne jinak')], [null, { [`Rucne${EXT}`]: 'Dvakrát.' }, [['Rucne', `Rucne${EXT}`]]]);
  // A rename finished long ago, the file named back by the user
  const t = win();
  await open(t, put(`Davno/Davno${EXT}`, project('Dávno.')));
  await t.store.rename('Davno novy');
  fs.renameSync(`${BASE}/Davno novy/Davno novy${EXT}`, `${BASE}/Davno novy/Davno${EXT}`);
  const s = win();
  await open(s, `${BASE}/Davno novy/Davno${EXT}`);
  eq('a finished rename, the file named back by the user: left so', [await finish(s), Object.keys(tree('Davno novy'))], [null, [`Davno${EXT}`]]);
  // … with nothing else remembered of it (a note of an older version of the app)
  await deleteDocs(`base:local:${BASE}/Davno novy/Davno novy${EXT}`);
  eq('… a note that doesn’t say the rename was under way: left so', [await finish(s), Object.keys(tree('Davno novy'))], [null, [`Davno${EXT}`]]);
}

// ---- more files, folders of something else
{
  put(`Dva/Prvni${EXT}`, project('1'));
  put(`Dva/Druhy${EXT}`, project('2'));
  eq('two projects in a folder, none named as it: a card for each', await cards('Dva'), [['Druhy', `Druhy${EXT}`], ['Prvni', `Prvni${EXT}`]]);
  put(`Vice/Vice${EXT}`, project('1'));
  put(`Vice/Vice kopie${EXT}`, project('2'));
  eq('one of them named as the folder: that one, as before', await cards('Vice'), [['Vice', `Vice${EXT}`]]);
  put('Data/settings.json', '{"theme":"dark"}');
  put('Data/Data.json', '{}');
  put('Data/Film (poškozený 1).txt', 'x');
  put(`Data/._Film${EXT}`, 'x');
  put(`Data/Film${EXT}.tmp`, 'x');
  put(`Serial/Dil 1/Dil 1${EXT}`, project('1'));
  put(`Serial/Dil 2/Dil 2${EXT}`, project('2'));
  fs.mkdirSync(`${BASE}/Prazdna`);
  fs.mkdirSync(`${BASE}/Slozka/Slozka uvnitr${EXT}`, { recursive: true });
  put(`Sam${EXT}`, project('volný'));
  eq('files that are no projects, a series’ folder, an empty one, a folder named like a file: no card', [await cards('Data'), await cards('Serial'), await cards('Prazdna'), await cards('Slozka')], [[], [], [], []]);
  put(`Zavrena/Neco${EXT}`, project('x'));
  closed.add(`${BASE}/Zavrena`);
  eq('a folder that can’t be read: the others are listed', [await cards('Zavrena'), (await cards('Dva')).length], [[], 2]);
  closed.clear();
  fs.mkdirSync(`${BASE}/.git`);
  forbidden.add(`${BASE}/.git`);
  eq('a hidden folder the app may not look into: the others are listed', (await cards('Dva')).length, 2);
  forbidden.clear();
}

// ---- never over another file, only this very project
{
  const path = await cutOff('Zabrano', 'Cil', project('Moje.'));
  put(`Cil/Cil${EXT}`, project('Cizí.'));
  const w = win();
  await open(w, path);
  eq('the name is taken: nothing renamed, nothing written over', [await finish(w), tree('Cil')], [null, { [`Cil${EXT}`]: 'Cizí.', [`Zabrano${EXT}`]: 'Moje.' }]);
  await w.store.rename('Cil').catch(() => undefined);
  eq('… F2 to it refused', tree('Cil'), { [`Cil${EXT}`]: 'Cizí.', [`Zabrano${EXT}`]: 'Moje.' });
  await w.store.rename('Volny');
  eq('… F2 to a free one: the file only', tree('Cil'), { [`Cil${EXT}`]: 'Cizí.', [`Volny${EXT}`]: 'Moje.' });

  const other = await cutOff('Vymena', 'Vymeneno', project('Moje.'));
  fs.writeFileSync(other, JSON.stringify(project('Jiný projekt.')));
  const v = win();
  await open(v, other);
  eq('another project under that name: not the one that was being renamed', [await finish(v), tree('Vymeneno')], [null, { [`Vymena${EXT}`]: 'Jiný projekt.' }]);

  const back = await cutOff('Kopie', 'Kopie nova', project('Moje.'));
  put(`Kopie/Kopie${EXT}`, fs.readFileSync(back, 'utf8'));
  const u = win();
  await open(u, back);
  eq('the same project at the old place too: both stay', [await finish(u), tree('Kopie'), tree('Kopie nova')], [null, { [`Kopie${EXT}`]: 'Moje.' }, { [`Kopie${EXT}`]: 'Moje.' }]);

  brought = [];
  await open(win(), `${BASE}/Kopie/Kopie${EXT}`);
  eq('… the one at the old place opened: what is kept there stays', brought, []);

  // A new project made at the old place meanwhile
  const moved = await cutOff('Misto', 'Misto nove', project('Moje.'));
  const t = win();
  t.shown = project('Nový.');
  await putDoc({ key: `wrote:local:${BASE}/Misto/Misto${EXT}`, content: 'otisk', version: `local:${BASE}/Misto/Misto${EXT}` });
  brought = [];
  await t.store.createLocal('Misto', BASE);
  const gone = [[...brought], !!(await getDoc(`wrote:local:${BASE}/Misto/Misto${EXT}`)), (await getDoc(`wrote:local:${BASE}/Misto nove/Misto${EXT}`))?.content];
  brought = [];
  await open(win(), `${BASE}/Misto/Misto${EXT}`);
  eq('the new project at the old place opened again: what is kept there is its own now', brought, []);
  const s = win();
  await open(s, moved);
  eq('another project at the old place: that one gets nothing of what was kept there, it is brought to the one renamed; finished, that one stays', [gone, await finish(s), went, tree('Misto'), tree('Misto nove')], [[[['Misto/Misto', 'Misto nove/Misto']], false, 'otisk'], 'Misto nove', [], { [`Misto${EXT}`]: 'Nový.' }, { [`Misto nove${EXT}`]: 'Moje.' }]);

  // Another project renamed to the old place
  const path7 = await cutOff('Obsaz', 'Obsaz nove', project('Moje.'));
  await putDoc({ key: `wrote:local:${BASE}/Obsaz/Obsaz${EXT}`, content: 'otisk', version: `local:${BASE}/Obsaz/Obsaz${EXT}` });
  const w7 = win();
  await open(w7, put(`Prijde/Prijde${EXT}`, project('Jiný.')));
  brought = [];
  await w7.store.rename('Obsaz');
  const first = [...brought];
  const v7 = win();
  await open(v7, path7);
  eq('F2 of another project to the old place: first what is kept there goes to the one renamed, then its own comes', [first, (await getDoc(`wrote:local:${BASE}/Obsaz nove/Obsaz${EXT}`))?.content, await finish(v7), went], [[['Obsaz/Obsaz', 'Obsaz nove/Obsaz'], ['Prijde/Prijde', 'Obsaz/Obsaz']], 'otisk', 'Obsaz nove', []]);

  // … one without a stamp put there and opened first
  const path8 = await cutOff('Holy', 'Holy nove', project('Stará verze.', false));
  brought = [];
  await open(win(), put(`Holy/Holy${EXT}`, project('Jiný.')));
  eq('without a stamp: another file opened at the old place first', [brought, tree('Holy nove')], [[['Holy/Holy', 'Holy nove/Holy']], { [`Holy${EXT}`]: 'Stará verze.' }]);
  brought = [];
  await open(win(), `${BASE}/Holy/Holy${EXT}`);
  eq('… opened again: nothing more', brought, []);
  void path8;

  // A project of an old version, without its stamp
  const bare = await cutOff('Bez', 'Bez razitka', project('Stará verze.', false));
  const r = win();
  await open(r, bare);
  eq('without a stamp, unchanged since: finished', [await finish(r), Object.keys(tree('Bez razitka'))], ['Bez razitka', [`Bez razitka${EXT}`]]);
  const bare2 = await cutOff('Bez2', 'Bez2 razitka', project('Stará verze.', false));
  fs.writeFileSync(bare2, JSON.stringify(project('Něco jiného.')));
  const q = win();
  await open(q, bare2);
  eq('… not surely the same one: left so', [await finish(q), Object.keys(tree('Bez2 razitka'))], [null, [`Bez2${EXT}`]]);

  // Saved since by the app: still the same project
  const later = await cutOff('Psano', 'Psano dal', project('Moje.'));
  const o = win();
  await open(o, later);
  o.shown = { ...o.shown, blocks: [{ id: 'a1', type: 'action', text: 'Po pádu.' }] };
  o.store.changed();
  await o.store.save();
  const m = win();
  await open(m, later);
  eq('written and saved before it is finished: the same project', [await finish(m), tree('Psano dal')], ['Psano dal', { [`Psano dal${EXT}`]: 'Po pádu.' }]);
}

// ---- what the device keeps by the place, the ways a finish is not made
{
  const at = (a: string, b: string) => `local:${BASE}/${a}/${b}${EXT}`;
  const print = (key: string) => putDoc({ key: `wrote:${key}`, content: 'otisk', version: key });
  const path = await cutOff('Udaje', 'Udaje nove', project('Moje.'));
  await print(at('Udaje', 'Udaje'));
  const w = win();
  await open(w, path);
  eq('what is kept by the old place goes along: first to where the project is, the sync print to the end', [await finish(w), went, !!(await getDoc(`wrote:${at('Udaje', 'Udaje')}`)), (await getDoc(`wrote:${at('Udaje nove', 'Udaje nove')}`))?.content], ['Udaje nove', [['Udaje/Udaje', 'Udaje nove/Udaje']], false, 'otisk']);

  // A foreign file put at the old place outside the app: nothing kept there is this project's
  const path2 = await cutOff('Cizi', 'Cizi nove', project('Moje.'));
  await print(at('Cizi', 'Cizi'));
  put(`Cizi/Cizi${EXT}`, project('Zvenku.'));
  const v = win();
  await open(v, path2);
  eq('another file put at the old place outside the app, not opened yet: what is kept there is still this project’s', [await finish(v), went, !!(await getDoc(`wrote:${at('Cizi', 'Cizi')}`)), tree('Cizi')], ['Cizi nove', [['Cizi/Cizi', 'Cizi nove/Cizi']], false, { [`Cizi${EXT}`]: 'Zvenku.' }]);

  // A project made at the old place and gone again: what is kept there may be of that one
  const path3 = await cutOff('Zas', 'Zas nove', project('Moje.'));
  const t = win();
  t.shown = project('Nový.');
  await t.store.createLocal('Zas', BASE);
  fs.rmSync(`${BASE}/Zas`, { recursive: true });
  const u = win();
  await open(u, path3);
  eq('a project made at the old place, gone since: what is kept there is that one’s', [await finish(u), went], ['Zas nove', []]);

  // The name taken: what is kept goes to where the project is all the same; then F2 to a taken name and to a free one
  const path4 = await cutOff('Kam', 'Kam nove', project('Moje.'));
  put(`Kam nove/Kam nove${EXT}`, project('Cizí.'));
  const s = win();
  await open(s, path4);
  const taken = [await finish(s), went];
  await s.store.rename('Kam jinam');
  eq('the name taken: what is kept goes to the project; a backup naming the old place finds it also after F2', [taken, (await win().store.movedOff({ kind: 'local', dir: `${BASE}/Kam`, file: `Kam${EXT}` }))?.name], [[null, [['Kam/Kam', 'Kam nove/Kam']]], 'Kam jinam']);

  // Read-only here, another project opened meanwhile
  const path5 = await cutOff('Jen', 'Jen cteni', project('Moje.'));
  const r = win();
  await open(r, path5);
  locked = true;
  const no = await finish(r);
  locked = false;
  left = true;
  const gone = await finish(r);
  left = false;
  eq('read-only, or another project open: nothing done', [no, gone, went, Object.keys(tree('Jen cteni'))], [null, null, [], [`Jen${EXT}`]]);
  // The project switched while F2 looks: the other one is never renamed
  put(`Druhy/Druhy${EXT}`, project('Druhý.'));
  const f2 = r.store.rename('Uplne jinak').then(() => 'ok', () => 'refused');
  r.store.set({ kind: 'local', dir: `${BASE}/Druhy`, file: `Druhy${EXT}` }, 'Druhy');
  eq('another project opened during F2: that one stays', [await f2, tree('Druhy'), r.store.name], ['refused', { [`Druhy${EXT}`]: 'Druhý.' }, 'Druhy']);
  // F2 to a taken folder: the rename cut off is finished, the new one refused
  const x = win();
  await open(x, path5);
  eq('F2 to a taken name', [await x.store.rename('Druhy').then(() => 'ok', () => 'refused'), Object.keys(tree('Jen cteni')), x.store.name], ['refused', [`Jen cteni${EXT}`], 'Jen cteni']);

  // The old place can't be read yet: F2 says which folder it needs
  const path6 = await cutOff('Pristup', 'Pristup novy', project('Moje.'));
  const y = win();
  await open(y, path6);
  forbidden.add(`${BASE}/Pristup`);
  const auto = await finish(y);
  const why = await y.store.rename('Pristup jiny').catch((e: { name?: string; path?: string }) => [e.name, e.path]);
  forbidden.clear();
  eq('the old place not permitted: by itself nothing, F2 asks for the folder around', [auto, why, Object.keys(tree('Pristup novy'))], [null, ['FileForbidden', BASE], [`Pristup${EXT}`]]);

  brought = [];
  await y.store.rename('Pristup jiny');
  eq('… permitted then: F2 takes along what is kept by the old place too', [brought, Object.keys(tree('Pristup jiny'))], [[['Pristup/Pristup', 'Pristup novy/Pristup'], ['Pristup novy/Pristup', 'Pristup novy/Pristup novy'], ['Pristup novy/Pristup novy', 'Pristup jiny/Pristup jiny']], [`Pristup jiny${EXT}`]]);

  // A rename that fails leaves nothing to finish
  const z = win();
  await open(z, put(`Nejde/Nejde${EXT}`, project('Moje.')));
  await z.store.rename('Druhy').catch(() => undefined);
  eq('a rename that failed: no note', await note('Nejde'), []);
  // Ended right after the whole rename, opened since, then the file named back by the user
  const p = project('Celé.');
  const whole = put(`Hotovo nove/Hotovo nove${EXT}`, p);
  await writeMoves({ dir: `${BASE}/Hotovo`, file: `Hotovo${EXT}` }, [{ dir: `${BASE}/Hotovo nove`, file: `Hotovo nove${EXT}`, name: 'Hotovo nove', rev: p.rev, going: true }]);
  await open(win(), whole);
  fs.renameSync(whole, `${BASE}/Hotovo nove/Hotovo${EXT}`);
  const q = win();
  await open(q, `${BASE}/Hotovo nove/Hotovo${EXT}`);
  eq('opened under the new name, then named back by the user: left so', [await finish(q), Object.keys(tree('Hotovo nove'))], [null, [`Hotovo${EXT}`]]);
  await deleteDocs(`wrote:${at('Cizi', 'Cizi')}`);

  // Another project comes to the old place and it isn't known where the renamed one is: only the consent ends
  await writeMoves({ dir: `${BASE}/Nikde`, file: `Nikde${EXT}` }, [{ dir: `${BASE}/Nikde nove`, file: `Nikde nove${EXT}`, name: 'Nikde nove', rev: p.rev, going: true }]);
  brought = [];
  await open(win(), put(`Nikde/Nikde${EXT}`, project('Jiný.')));
  const lost = brought;
  // The very project at the old place (never renamed): everything stays
  const same = put(`Zustal/Zustal${EXT}`, p);
  await writeMoves({ dir: `${BASE}/Zustal`, file: `Zustal${EXT}` }, [{ dir: `${BASE}/Zustal nove`, file: `Zustal nove${EXT}`, name: 'Zustal nove', rev: p.rev, going: true }]);
  brought = [];
  await open(win(), same);
  // A rename that got to its end: what was kept there went along then
  const zustal = [...brought];
  const z2 = win();
  await open(z2, put(`Radne/Radne${EXT}`, project('Moje.')));
  await z2.store.rename('Radne nove');
  brought = [];
  await open(win(), put(`Radne/Radne${EXT}`, project('Jiný.')));
  eq('another project at the place of a finished rename: nothing is brought', brought, []);
  brought = zustal;
  // Its stamp without an id (older versions), saved since at the old place: maybe the very project
  const bareRev = (version: number) => ({ ...p, rev: { updatedAt: p.rev!.updatedAt, version, lv: p.rev!.lv, rw: p.rev!.rw } }) as unknown as Project;
  await writeMoves({ dir: `${BASE}/Snad`, file: `Snad${EXT}` }, [{ dir: `${BASE}/Snad nove`, file: `Snad nove${EXT}`, name: 'Snad nove', rev: bareRev(3).rev, going: true }]);
  await open(win(), put(`Snad/Snad${EXT}`, bareRev(4)));
  eq('maybe the very project at the old place, no other one found: everything stays', brought, []);
  // … the one that was being renamed found: it is that one, the other is another project
  put(`Snad2 nove/Snad2 nove${EXT}`, bareRev(3));
  await writeMoves({ dir: `${BASE}/Snad2`, file: `Snad2${EXT}` }, [{ dir: `${BASE}/Snad2 nove`, file: `Snad2 nove${EXT}`, name: 'Snad2 nove', rev: bareRev(3).rev, going: true }]);
  brought = [];
  await open(win(), put(`Snad2/Snad2${EXT}`, bareRev(4)));
  eq('… the renamed one found: it gets it, the note says another one is here', [brought, (await note('Snad2')).map((m) => !!m.until)], [[['Snad2/Snad2', 'Snad2 nove/Snad2 nove']], [true]]);
  // Somebody else's project under the new name
  put(`Cil2/Cil2${EXT}`, project('Cizí.'));
  await writeMoves({ dir: `${BASE}/Od2`, file: `Od2${EXT}` }, [{ dir: `${BASE}/Cil2`, file: `Cil2${EXT}`, name: 'Cil2', rev: p.rev, going: true }]);
  brought = [];
  await open(win(), put(`Od2/Od2${EXT}`, project('Jiný.')));
  eq('another project under the new name gets nothing', brought, [['Od2/Od2', null]]);
  brought = zustal;
  eq('a file opened at the old place: another project, the renamed one not found; the very project', [lost, brought, await note('Zustal')], [[['Nikde/Nikde', null]], [], []]);
}

// ---- renamed whole, the app ended before what is kept by the old place went along
{
  const whole = async (from: string, to: string, p = project('Celé.'), extra: object = {}) => {
    put(`${to}/${to}${EXT}`, p);
    await writeMoves({ dir: `${BASE}/${from}`, file: `${from}${EXT}` }, [{ dir: `${BASE}/${to}`, file: `${to}${EXT}`, name: to, rev: p.rev, going: true, was: `${BASE}/${from}`, ...extra }]);
    await putDoc({ key: `wrote:local:${BASE}/${from}/${from}${EXT}`, content: 'otisk', version: `local:${BASE}/${from}/${from}${EXT}` });
    brought = [];
    const w = win();
    await open(w, `${BASE}/${to}/${to}${EXT}`);
    return w;
  };
  const print = async (n: string) => (await getDoc(`wrote:local:${BASE}/${n}/${n}${EXT}`))?.content ?? null;
  const going = async (n: string) => (await note(n)).map((m) => !!m.going);
  const a = await whole('Konec', 'Konec novy');
  eq('renamed whole: opened from its card, what was kept by the old place goes along, once', [a.store.maybeCutOff, await finish(a), brought, await print('Konec'), await print('Konec novy'), await going('Konec'), await finish(a), brought.length], [true, null, [['Konec/Konec', 'Konec novy/Konec novy']], null, 'otisk', [false], null, 1]);
  const b = await whole('Konec2', 'Konec2 novy');
  put(`Konec2/Konec2${EXT}`, project('Zvenku.'));
  await finish(b);
  eq('… another file at the old place, not opened yet: the same', [brought, await print('Konec2'), await going('Konec2')], [[['Konec2/Konec2', 'Konec2 novy/Konec2 novy']], null, [false]]);
  const own = project('Celé.');
  const c = await whole('Konec3', 'Konec3 novy', own);
  put(`Konec3/Konec3${EXT}`, own);
  await finish(c);
  eq('… the project itself there: nothing', [brought, await print('Konec3'), await going('Konec3')], [[], 'otisk', [true]]);
  const d = await whole('Konec4', 'Konec4 novy', project('Celé.'), { until: 5 });
  await finish(d);
  eq('… given to it already when another project came there: nothing more', [brought, await print('Konec4'), await going('Konec4')], [[], 'otisk', [false]]);
  // Only the letter case changed (the note has the same key)
  const f = project('Písmena.');
  put(`Pismena/Pismena${EXT}`, f);
  put(`pismena/pismena${EXT}`, f);
  await writeMoves({ dir: `${BASE}/pismena`, file: `Pismena${EXT}` }, [{ dir: `${BASE}/Pismena`, file: `Pismena${EXT}`, name: 'Pismena', rev: f.rev, going: true, was: `${BASE}/pismena` }]);
  brought = [];
  await open(win(), `${BASE}/pismena/pismena${EXT}`);
  eq('… only the letter case changed, opened by the old path first (a backup): the note waits', [brought, await going('Pismena')], [[], [true]]);
  await open(win(), `${BASE}/Pismena/Pismena${EXT}`);
  eq('… only the letter case of the name changed: the same, once', [brought, await note('Pismena')], [[['pismena/pismena', 'Pismena/Pismena']], []]);
  // The rename is at its end only when what is kept by the place has gone
  const g = win();
  await open(g, put(`Az/Az${EXT}`, project('Až.')));
  let then: unknown = null;
  (g.store as unknown as { host: { placeMoved: (a: string, b: string | null) => Promise<void> } }).host.placeMoved = async () => void (then = await going('Az'));
  await g.store.rename('Az nove');
  eq('F2: the note ends after what is kept by the place has gone along', [then, await going('Az')], [[true], [false]]);
  const e = await whole('Konec5', 'Konec5 novy', project('Celé.'), { rev: project('Jiný.').rev });
  await finish(e);
  eq('… the note is about another project: nothing', [brought, await going('Konec5')], [[], [true]]);
}

// ---- a card, a recent file or the file the app was started with name the place before
{
  const { addRecent, moveRecent, recentFiles } = await import('../src/templates');
  const old = await cutOff('Karta', 'Karta nova', project('Karta.'));
  const w = win();
  await open(w, old);
  const before = await w.store.nowAt(old);
  await finish(w);
  await w.store.rename('Karta dalsi');
  const now = `${BASE}/Karta dalsi/Karta dalsi${EXT}`;
  const after = await w.store.nowAt(old);
  put(`Karta nova/Karta${EXT}`, project('Jiná.'));
  eq('the path from before the rename: the file now; something there again: that one', [before === old, after === now, (await w.store.nowAt(old)) === old, await w.store.nowAt(`${BASE}/Nic${EXT}`)], [true, true, true, `${BASE}/Nic${EXT}`]);
  localStorage.removeItem('aidraft.recent');
  addRecent('D:\\Hry\\Nova\\Nova.aidraft.json', 'Nova.aidraft.json');
  addRecent('D:\\Hry\\Nova\\Stara.aidraft.json', 'Stara.aidraft.json');
  addRecent('/x/Jiny.aidraft.json', 'Jiny.aidraft.json');
  moveRecent('local:D:\\Hry\\Nova/Stara.aidraft.json', 'local:D:\\Hry\\Nova/Nova.aidraft.json');
  moveRecent('local:/neni/A.aidraft.json', 'local:/neni/B.aidraft.json');
  eq('recent files: the new place in the old one’s order, once', recentFiles().map((r) => [r.path, r.name]), [['/x/Jiny.aidraft.json', 'Jiny.aidraft.json'], ['D:\\Hry\\Nova\\Nova.aidraft.json', 'Nova.aidraft.json']]);
}

// ---- main.ts (can't run here): finished before the live copy is joined and before the Projects page is read
{
  const main = fs.readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  const opened = main.slice(main.indexOf('function afterOpen()'));
  const start = main.slice(main.indexOf('await opener.restoreLast('));
  const order = (s: string, ...parts: string[]) => parts.map((x) => s.indexOf(x)).every((n, i, all) => n >= 0 && (!i || n > all[i - 1]));
  eq('main.ts: after an opening and at the start', [
    opened.includes('if (store.maybeCutOff) void finishRename().finally(() => still() && join());\n  else join();'),
    order(start, 'await finishRename(', 'await cloud.init()', 'void hub.show(end.focus)'),
    main.includes('await openFromPath(await store.nowAt(await join(p.dir, p.file)))') && main.includes('path: await store.nowAt(at.path)'),
    main.includes("const here = !!was && localLockKey(was, '') === from;") && main.includes('placeMoved: (from, to) => movePlace(from, to),'),
  ], [true, true, true, true]);
}

// ---- the end right after the whole rename: nothing is left to finish
{
  const key = { dir: `${BASE}/Cele`, file: `Cele${EXT}` };
  const p = project('Celé.');
  put(`Cele nove/Cele nove${EXT}`, p);
  await writeMoves(key, [{ dir: `${BASE}/Cele nove`, file: `Cele nove${EXT}`, name: 'Cele nove', rev: p.rev, going: true } as never]);
  const found = await win().store.movedOff({ kind: 'local', ...key });
  eq('the whole rename done, the app ended before what is kept by the old place went along: found; the note stays until it has', [found?.name, (await readMoves(key)).map((m) => (m as { going?: boolean }).going ?? null)], ['Cele nove', [true]]);
}

// ---- two windows with the project
{
  const path = await cutOff('Okna', 'Okna nova', project('Obě.'));
  const [a, b] = [win(), win()];
  await open(b, path);
  await open(a, path);
  const done = await finish(a);
  await wait(20);
  eq('another window with it goes to the new file', [done, b.store.locKey, b.store.name], ['Okna nova', `local:${BASE}/Okna nova/Okna nova${EXT}`, 'Okna nova']);
  b.shown = { ...b.shown, blocks: [...b.shown.blocks, { id: 'b', type: 'action', text: 'Z druhého okna.' }] };
  b.store.changed();
  await b.store.save();
  eq('… and saves there', [Object.keys(tree('Okna nova')), read(`Okna nova/Okna nova${EXT}`).includes('Z druhého okna.')], [[`Okna nova${EXT}`], true]);
  // The file is being written by another window: nothing is renamed under it
  const busy = await cutOff('Zamek', 'Zamek novy', project('Zámek.'));
  const c = win();
  await open(c, busy);
  let free!: () => void;
  void new ProjectLocks(lh.client('drzi'), lb.client('drzi')).withIo(localLockKey(`${BASE}/Zamek novy`, `Zamek${EXT}`), () => new Promise<void>((r) => (free = r)), 1000);
  await wait(10);
  eq('while another window writes the file: nothing renamed', [await finish(c), Object.keys(tree('Zamek novy'))], [null, [`Zamek${EXT}`]]);
  free();
  await wait(10);
  eq('… the next opening finishes it', [await finish(c), Object.keys(tree('Zamek novy'))], ['Zamek novy', [`Zamek novy${EXT}`]]);
}

// ---- #841: the app ends when the file has its new name and the old one still
{
  /** [the place before, the one after]; `root`: a file outside a folder of its own. */
  const ended = async (from: string, to: string, p: Project, alone = false) => {
    const w = win();
    await open(w, put(alone ? `${from}${EXT}` : `${from}/${from}${EXT}`, p));
    twice = true;
    void w.store.rename(to);
    for (let i = 0; i < 400 && twice; i++) await wait(5);
    lh.crash(w.id);
    lb.crash(w.id);
    return alone ? `${BASE}/${to}${EXT}` : `${BASE}/${to}/${to}${EXT}`;
  };
  const files = (dir: string) => Object.keys(tree(dir));
  let path = await ended('Dvoje', 'Dvoje nove', project('Jeden.'));
  const both = files('Dvoje nove');
  let w = win();
  await open(w, path);
  await finish(w);
  eq('#841 opened from its card: the old name is gone, the project whole', [both, tree('Dvoje nove'), w.store.name], [[`Dvoje nove${EXT}`, `Dvoje${EXT}`].sort(), { [`Dvoje nove${EXT}`]: 'Jeden.' }, 'Dvoje nove']);

  await ended('Zaloha', 'Zaloha nova', project('Jeden.'));
  const found = await win().store.movedOff({ kind: 'local', dir: `${BASE}/Zaloha`, file: `Zaloha${EXT}` });
  eq('#841 found by its backup: gone before anything can be saved', [found?.name, files('Zaloha nova')], ['Zaloha nova', [`Zaloha nova${EXT}`]]);

  // A file outside a folder of its own
  await ended('Volny841', 'Volny841 novy', project('Jeden.'), true);
  const alone = await win().store.movedOff({ kind: 'local', dir: BASE, file: `Volny841${EXT}` });
  eq('#841 only the file renamed: it goes on under the new name', [alone?.name, alone?.own, fs.existsSync(`${BASE}/Volny841${EXT}`), read(`Volny841 novy${EXT}`).includes('Jeden.')], ['Volny841 novy', true, false, true]);

  // Not one file any more: nothing goes
  path = await ended('Ruzne', 'Ruzne nove', project('Starší.'));
  const newer = fs.readFileSync(path, 'utf8').replace('Starší.', 'Novější.');
  fs.unlinkSync(path);
  fs.writeFileSync(path, newer);
  w = win();
  await open(w, path);
  await finish(w);
  eq('#841 saved since under one name: two files, both stay', tree('Ruzne nove'), { [`Ruzne nove${EXT}`]: 'Novější.', [`Ruzne${EXT}`]: 'Starší.' });
  path = await ended('Kopie841', 'Kopie841 nova', project('Stejné.'));
  const old = `${BASE}/Kopie841 nova/Kopie841${EXT}`;
  const text = fs.readFileSync(old);
  fs.unlinkSync(old);
  fs.writeFileSync(old, text);
  w = win();
  await open(w, path);
  await finish(w);
  eq('#841 another file with the very same content: stays', files('Kopie841 nova').length, 2);
  // No rename of the app’s: two names the user gave it stay
  path = put(`Vlastni/Vlastni${EXT}`, project('Uživatel.'));
  fs.linkSync(path, `${BASE}/Vlastni/Druhe${EXT}`);
  w = win();
  await open(w, path);
  await finish(w);
  eq('#841 two names without a rename of the app: both stay', files('Vlastni').length, 2);
}

// ---- #841: a project whose folder was renamed while the app was closed; then another one is opened
{
  const { ProjectOpener, OpenAttempts, saveAndLeave } = await import('../src/opening');
  const restored = async (name: string, work: boolean) => {
    const w = win();
    const p = project('Uložené.');
    w.shown = project('Nic.');
    const host = { store: w.store, attempts: new OpenAttempts({ project: () => w.shown, store: w.store }), writer: { continueFrom() {} }, backups: {}, load: (x: Project) => void (w.shown = x), setDirty() {}, setPendingShared() {}, notify() {}, errMsg: String };
    const path = put(`${name}/${name}${EXT}`, p);
    await win().store.openLocal(path); // (the last run knew the file)
    fs.renameSync(`${BASE}/${name}`, `${BASE}/${name} jinde`);
    const r = await new ProjectOpener(host as never).openBackupData({ project: p, loc: { kind: 'local', dir: `${BASE}/${name}`, file: `${name}${EXT}` }, name, dirty: false, pending: work, guestPid: null, backupId: 'z', at: 1 } as never);
    return { w, r: r.r, path };
  };
  let asks = 0;
  const leave = (w: W) => saveAndLeave({ store: w.store, kept: async () => true, leave: async () => undefined, reconnect() {}, ask: async () => (asks++, false) });
  const a = await restored('Zmizely', false);
  eq('#841 the file gone, nothing unsaved: left without a question, nothing made at the old place', [a.r, a.w.store.loc.kind, await leave(a.w), asks, a.w.store.pending, fs.existsSync(a.path)], [true, 'local', true, 0, false, false]);
  // Something written in it: asked
  a.w.shown = { ...a.w.shown, blocks: [...a.w.shown.blocks, { id: 'n', type: 'action', text: 'Nové.' }] };
  a.w.store.changed();
  eq('#841 … written in since: asked', [await leave(a.w), asks, a.w.store.pending], [false, 1, true]);
  asks = 0;
  const b = await restored('Zmizely2', true);
  eq('#841 … its backup had unsaved changes: asked', [await leave(b.w), asks, b.w.store.pending], [false, 1, true]);
  for (const x of [a, b]) x.w.store.set({ kind: 'memory' }, 'konec');
}

// ---- #841: … and what it holds is never lost by that: the window's backup stays and is offered
{
  const { BackupWriter, OpenAttempts, ProjectOpener, saveAndLeave, savedOrKept } = await import('../src/opening');
  const { WindowBackups } = await import('../src/local/backup');
  const { bigBackups } = await import('../src/local/bigbackup');
  const { FakeStorage } = await import('./fakes/storage');
  const { db } = await import('../src/local/db');
  let disk = new FakeStorage();
  let asks = 0;
  /** A lock is granted only after this long. */
  let lag = 0;
  /** A window of the desktop app, put together as main.ts does it. */
  const app = (big = bigBackups(), track = true) => {
    const w = win();
    const locks = lh.client(w.id);
    const slow = { ...locks, request: (async (...a: Parameters<typeof locks.request>) => (lag && (await wait(lag)), locks.request(...a))) as typeof locks.request };
    const backups = new WindowBackups({ storage: disk, session: new FakeStorage(), locks: slow, big, track, sudden: true });
    const attempts = new OpenAttempts({ project: () => w.shown, store: w.store });
    const writer: InstanceType<typeof BackupWriter> = new BackupWriter({ backups, store: w.store, project: () => ({ ...w.shown }), shown: () => w.shown, dirty: () => false, isGuest: () => false, guestPid: () => null, noteFile() {}, quotaFull() {}, attempts });
    (w.store as unknown as { host: { changed(): void } }).host.changed = () => writer.storeChanged();
    const ask = async () => (asks++, false);
    const told: string[] = [];
    const opener = new ProjectOpener({
      store: w.store, backups, attempts, writer, errMsg: String, afterOpen() {}, setDirty() {}, setPendingShared() {}, addRecent() {},
      notify: (m: string) => void told.push(m),
      load: (p: Project) => (writer.projectLoaded(), (w.shown = p), writer.schedule()),
      beforeSwitch: () => saveAndLeave({ store: w.store, kept: () => writer.keepsGone(true), leave: async () => undefined, reconnect() {}, ask }),
    } as never);
    /** The window closes (main.ts: `WindowClosing`); false = it asked. */
    const close = async () => {
      if (!(await savedOrKept(w.store, () => writer.keepsGone()))) return ask();
      await writer.settle();
      await backups.closing();
      end();
      return true;
    };
    const end = () => {
      writer.cancel();
      w.store.set({ kind: 'memory' }, 'konec');
      writer.cancel();
      lh.crash(w.id);
      lb.crash(w.id);
    };
    const offered = async () => Promise.all((await backups.list()).map(async (b) => [b.title, !!b.gone, ((await backups.readFull(b.id))?.project as Project | undefined)?.blocks[0].text.slice(0, 20)]));
    return { w, backups, writer, opener, close, end, offered, told, text: () => w.shown.blocks[0].text.slice(0, 20) };
  };
  const named = (title: string, text: string) => {
    const p = project(text);
    p.meta.title = title;
    return normalizeProject(JSON.parse(JSON.stringify(p)));
  };
  /** The project was open in the last run; then `outside` the app something happened to its folder. */
  const lastRun = async (name: string, text: string, outside: (dir: string) => void) => {
    disk = new FakeStorage();
    asks = 0;
    await db.docs.where('key').startsWithAnyOf(['wbak:', 'wlog']).delete(); // (with their journals)
    const path = put(`${name}/${name}${EXT}`, named(name, text));
    const a = app();
    await a.backups.start();
    await a.opener.openPath(path);
    await a.writer.write();
    await a.close();
    outside(`${BASE}/${name}`);
    return path;
  };
  const gone = (dir: string) => fs.rmSync(dir, { recursive: true });
  const until = async (c: () => Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await c()); i++) await wait(20);
  };
  const other = put(`Jiny841/Jiny841${EXT}`, named('Jiny841', 'Jiný text.'));

  await lastRun('Smazana', 'Jen v záloze.', gone);
  let b = app();
  let r = await b.opener.restoreLast();
  const shown = [r.r, b.text()];
  await b.opener.openPath(other);
  await b.writer.write();
  eq('#841 the folder deleted, another project opened: not asked, the content offered', [shown, asks, b.text(), await b.offered()], [[true, 'Jen v záloze.'], 0, 'Jiný text.', [['Smazana', true, 'Jen v záloze.']]]);
  await b.close();
  let c = app();
  r = await c.opener.restoreLast();
  eq('#841 … after the next start too, beside the project open last', [r.r, c.text(), await c.offered()], [true, 'Jiný text.', [['Smazana', true, 'Jen v záloze.']]]);
  const [{ id }] = await c.backups.list();
  await c.opener.restoreBackup(id);
  const back = [c.text(), await c.offered(), c.w.store.locKey];
  await c.opener.openPath(other);
  eq('#841 … restored from there and left again: not asked, offered again once', [back, asks, await c.offered()], [['Jen v záloze.', [], `local:${BASE}/Smazana/Smazana${EXT}`], 0, [['Smazana', true, 'Jen v záloze.']]]);
  c.end();

  await lastRun('Zavrena', 'Zavřené okno.', gone);
  b = app();
  await b.opener.restoreLast();
  const closedNow = await b.close();
  const beside = app();
  await beside.backups.start({ abandoned: false });
  const listed = await beside.offered();
  await beside.backups.closing();
  beside.end();
  c = app();
  r = await c.opener.restoreLast();
  eq('#841 the folder deleted, the window closed: not asked; a window there offers it, the next start shows it', [closedNow, asks, listed, r.r, c.text()], [true, 0, [['Zavrena', true, 'Zavřené okno.']], true, 'Zavřené okno.']);
  await c.opener.openPath(other);
  eq('#841 … then another project opened: still not asked, offered', [asks, c.text(), await c.offered()], [0, 'Jiný text.', [['Zavrena', true, 'Zavřené okno.']]]);
  c.end();

  // The folder only renamed: nothing is left to offer once the project is opened from there
  const moved = (to: string, then?: (path: string) => void) => (dir: string) => {
    fs.renameSync(dir, `${BASE}/${to}`);
    then?.(`${BASE}/${to}/${dir.split('/').pop()}${EXT}`);
  };
  await lastRun('Slozka', 'Přejmenovaná.', moved('Slozka jinak'));
  b = app();
  await b.opener.restoreLast();
  await b.opener.openPath(other);
  await b.writer.write();
  const meanwhile = await b.offered();
  await b.opener.openPath(`${BASE}/Slozka jinak/Slozka${EXT}`);
  await until(async () => !(await b.backups.list()).length);
  eq('#841 the folder renamed: offered until the project is opened from there, then gone by itself', [meanwhile, asks, b.text(), await b.offered(), read(`Slozka jinak/Slozka${EXT}`).includes('Přejmenovaná.')], [[['Slozka', true, 'Přejmenovaná.']], 0, 'Přejmenovaná.', [], true]);
  b.end();
  await lastRun('Rovnou', 'Rovnou odtud.', moved('Rovnou jinak'));
  b = app();
  await b.opener.restoreLast();
  await b.opener.openPath(`${BASE}/Rovnou jinak/Rovnou${EXT}`);
  await until(async () => !(await b.backups.list()).length);
  eq('#841 … opened from there right away: nothing left', [asks, b.w.store.locKey, await b.offered()], [0, `local:${BASE}/Rovnou jinak/Rovnou${EXT}`, []]);
  b.end();
  await lastRun('Zmenena', 'Původní.', moved('Zmenena jinak', (p) => fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace('Původní.', 'Přepsané.'))));
  b = app();
  await b.opener.restoreLast();
  await b.opener.openPath(`${BASE}/Zmenena jinak/Zmenena${EXT}`);
  await wait(300);
  eq('#841 … its file there says something else: the backup stays', [asks, b.text(), await b.offered()], [0, 'Přepsané.', [['Zmenena', true, 'Původní.']]]);
  b.end();

  // „Obnovit“ of another backup right after the start, then back again: each of them stays, none is asked about
  await lastRun('Prvni', 'První.', gone);
  put(`Druha/Druha${EXT}`, named('Druha', 'Druhá.'));
  b = app();
  await b.opener.restoreLast();
  await b.opener.openPath(`${BASE}/Druha/Druha${EXT}`);
  await b.writer.write();
  await b.close();
  gone(`${BASE}/Druha`);
  b = app();
  await b.opener.restoreLast();
  const ofTwo: unknown[] = [b.text()];
  for (let i = 0; i < 3; i++) {
    const [next] = await b.backups.list();
    await b.opener.restoreBackup(next.id);
    ofTwo.push([b.text(), (await b.offered()).map((x) => x[2])]);
  }
  eq('#841 two such projects, one restored after the other at once: never asked, the other one is offered', [asks, ofTwo], [0, ['Druhá.', ['První.', ['Druhá.']], ['Druhá.', ['První.']], ['První.', ['Druhá.']]]]);
  b.end();

  // A file is at the old place again
  for (const [how, text, want] of [['another content', 'Starší.', ['Starší.', [['Navrat', true, 'Novější.']]]], ['the very same', 'Novější.', ['Novější.', []]], ['damaged', null, ['Novější.', [], [['Navrat', true, 'Novější.']]]]] as const) {
    const path = await lastRun('Navrat', 'Novější.', gone);
    const same = disk.snapshot();
    b = app();
    await b.opener.restoreLast();
    await b.w.store.saveCurrent();
    await b.writer.write();
    if (text === null) put(`Navrat/Navrat${EXT}`, '{ zničené');
    else if (text === 'Novější.') put(`Navrat/Navrat${EXT}`, JSON.parse(Object.values(same).find((v) => v.includes('Novější.'))!).project as Project);
    else put(`Navrat/Navrat${EXT}`, named('Navrat', text));
    lag = 80;
    await b.opener.openPath(path).catch(() => undefined);
    lag = 0;
    await wait(100);
    const got: unknown[] = [b.text(), await b.offered()];
    if (text === null) {
      await b.opener.openPath(other);
      got.push(await b.offered());
    }
    eq(`#841 a file is at its place again, ${how}: nothing of the backup is lost`, [asks, got], [0, want]);
    b.end();
  }
  // Opened under a damaged file: bound to it for a moment, then the project before is back as it was
  await lastRun('Zpatky', 'Zpátky.', gone);
  b = app();
  await b.opener.restoreLast();
  await b.w.store.saveCurrent();
  const snap = b.w.store.snapshot();
  b.w.store.set({ kind: 'local', dir: BASE, file: 'jiny.json' }, 'jiny');
  b.w.store.restoreAfterFailedOpen(snap, false);
  eq('#841 another opening failed: its file is still known to be gone', [b.w.store.goneUnchanged, b.w.store.name], [true, 'Zpatky']);
  await b.writer.write();
  b.w.store.set({ kind: 'local', dir: BASE, file: 'jiny.json' }, 'jiny');
  b.w.store.changed();
  b.w.store.restoreAfterFailedOpen(snap, false);
  eq('#841 … written in meanwhile: unsaved', [b.w.store.pending, b.w.store.goneUnchanged], [true, false]);
  // Written in while the other project was being opened: the backup stays with it
  await b.writer.write();
  b.w.shown = { ...b.w.shown, blocks: [...b.w.shown.blocks, { id: 'n', type: 'action', text: 'Dopsané.' }] };
  b.w.store.changed();
  b.writer.changed();
  await b.writer.write();
  b.writer.projectLoaded();
  b.w.store.set({ kind: 'memory' }, 'x');
  await b.backups.settled();
  const stays = (await b.backups.list())[0];
  eq('#841 written in after it was asked about: what the backup has stays', ((await b.backups.readFull(stays?.id ?? 'x'))?.project as Project | undefined)?.blocks.map((x) => x.text), ['Zpátky.', 'Dopsané.']);
  b.end();

  // No marks of the windows (a tablet): the start goes on with the project open last
  await lastRun('Tablet', 'Starší projekt.', gone);
  b = app(bigBackups(), false);
  await b.opener.restoreLast();
  await b.opener.openPath(other);
  await wait(5);
  await b.writer.write();
  await b.close();
  c = app(bigBackups(), false);
  await c.opener.restoreLast();
  eq('#841 a start without the windows’ marks: the project open last, the other one offered', [c.text(), await c.offered()], ['Jiný text.', [['Tablet', true, 'Starší projekt.']]]);
  c.end();

  // No room for it in localStorage: its content is in the database
  const LONG = `Velký obsah. ${'x'.repeat(300_000)}`;
  const crowded = async (name: string, outside: (dir: string) => void, big?: ReturnType<typeof bigBackups>) => {
    await lastRun(name, LONG, outside);
    const x = app(big);
    await x.opener.restoreLast();
    disk.limit = 200_000;
    await x.opener.openPath(other);
    return x;
  };
  const rows = () => [...Object.values(disk.snapshot())].filter((v) => v.startsWith('{"big":"wbak:')).length;
  b = await crowded('Velka', gone);
  eq('#841 a big project, its folder deleted: not asked, offered from the database', [asks, b.text(), rows(), await b.offered()], [0, 'Jiný text.', 1, [['Velka', true, LONG.slice(0, 20)]]]);
  const [{ id: bigId }] = await b.backups.list();
  await b.opener.restoreBackup(bigId);
  await b.close();
  c = app();
  r = await c.opener.restoreLast();
  eq('#841 … restored, the window closed: the next start has it', [asks, r.r, c.text(), c.w.shown.blocks[0].text.length], [0, true, LONG.slice(0, 20), LONG.length]);
  c.end();
  b = await crowded('Velka2', moved('Velka2 jinak'));
  const kept = (await b.offered()).length;
  await b.opener.openPath(`${BASE}/Velka2 jinak/Velka2${EXT}`);
  await until(async () => !(await b.backups.list()).length);
  eq('#841 … its folder renamed and opened from there: nothing left', [asks, kept, b.w.shown.blocks[0].text.length, await b.offered()], [0, 1, LONG.length, []]);
  b.end();
  // Kept nowhere: asked, as before
  b = await crowded('Plno', gone, { ...bigBackups(), put: async () => null, putNow: () => null });
  eq('#841 no room for it anywhere: asked, the project stays', [asks, b.text()], [1, LONG.slice(0, 20)]);
  b.end();
  const single = new BackupWriter({ backups: { write: async () => 'ok', supported: false }, store: { loc: { kind: 'local', dir: 'x', file: 'y' }, goneUnchanged: true }, project: () => newProject(), shown: () => newProject(), dirty: () => false, isGuest: () => false, guestPid: () => null, noteFile() {}, quotaFull() {}, attempts: { midSwitch: () => false, generation: 0 } } as never);
  eq('#841 one backup for all windows (no Web Locks): kept on closing, never when another project takes its place', [await single.keepsGone(), await single.keepsGone(true)], [true, false]);
  const main = fs.readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  eq('#841 main.ts: wired', [main.includes('saveAndLeave({ store, kept: () => writer.keepsGone(true), leave:'), main.includes('  writer.projectLoaded();')], [true, true]);
}

// ---- a folder picked for a project: closing the window waits for the answer of the dialog too (#840)
{
  const gate = <T>() => {
    let go!: (v: T) => void;
    let fail!: (e: unknown) => void;
    const p = new Promise<T>((r, x) => ([go, fail] = [r, x]));
    return { p, go, fail };
  };
  const { ProjectOpener } = await import('../src/opening');
  const { NARROWER_LABEL, ALLOW_WIDE_LABEL } = await import('../src/local/access');
  const { OpenAttempts } = await import('../src/opening');
  /** Uložit jako; a new project in a network folder. */
  const ways: [string, (w: W, name: string) => Promise<unknown>][] = [
    ['Uložit jako', (w, name) => (w.store.set({ kind: 'memory' }, name), w.store.saveAsLocal())],
    ['a new network project', (w, name) => {
      const host = { store: w.store, attempts: new OpenAttempts({ project: () => w.shown, store: w.store }), load: (p: Project) => void (w.shown = p), beforeSwitch: async () => (await wait(5), true), afterOpen() {}, notify() {}, errMsg: String, rejoin() {} };
      return new ProjectOpener(host as never).newProject(project('Nový.'), name, 'network');
    }],
  ];
  for (const [i, [how, run]] of ways.entries()) {
    const folder = `${TMP}/Vyber${i}`;
    fs.mkdirSync(folder);
    const file = `${folder}/Kniha/Kniha${EXT}`;
    const w = win();
    w.shown = project('Text.');
    let pick = gate<unknown>();
    let allow = gate<void>();
    dialog = () => pick.p;
    access = () => allow.p;
    let done = run(w, 'Kniha');
    await wait(20);
    const closed = w.store.placed().then((ok) => [ok, fs.existsSync(file), w.store.locKey]);
    let gone = false;
    void closed.then(() => (gone = true));
    await wait(20);
    const over = [w.store.placing, gone];
    made.length = 0;
    pick.go({ path: folder, real: null });
    await wait(20);
    const slow = w.store.placing;
    await wait(20);
    const early = fs.existsSync(file);
    allow.go();
    eq(`#840 ${how}: the window closed before the dialog's answer waits until the file is there`, [over, slow, early, await closed, !!(await done), w.store.placing], [[true, false], true, false, [true, true, `local:${file}`], true, false]);
    eq(`#848 ${how}: the host is told of the new file, once`, made, [file]);

    // Cancelled: nothing waits, nothing is granted
    const v = win();
    pick = gate();
    granted.length = 0;
    done = run(v, 'Zrusena');
    await wait(20);
    const off = v.store.placed();
    pick.go(null);
    eq(`#840 ${how}: cancelled: the window closes at once, nothing failed`, [await off, await done, v.store.placing, granted], [true, false, false, []]);

    // The access to the folder fails: closing is told
    pick = gate();
    allow = gate();
    done = run(v, 'Nepovolena').catch(() => 'failed');
    pick.go({ path: folder, real: null });
    await wait(20);
    const told = v.store.placed();
    allow.fail(new Error('nejde'));
    eq(`#822 ${how}: the access fails: told as a save that failed`, [await told, await done, fs.existsSync(`${folder}/Nepovolena`)], [false, 'failed', false]);

    // A wide folder (#123): the warning first, the access after it; „vybrat užší“ opens the dialog again
    let warn = gate<unknown>();
    warned = () => warn.p;
    access = async () => undefined;
    pick = gate();
    granted.length = 0;
    done = run(v, 'Siroka');
    pick.go({ path: TMP, real: null });
    await wait(20);
    const asked = [v.store.placing, [...granted]];
    pick = gate();
    warn.go(NARROWER_LABEL);
    await wait(20);
    const again = [v.store.placing, [...granted]];
    pick.go(null);
    eq(`#840 ${how}: a wide folder: waited for at the warning and over the dialog opened again; nothing granted`, [asked, again, await done, v.store.placing, granted], [[true, []], [true, []], false, false, []]);
    warn = gate();
    pick = gate();
    done = run(v, 'Siroka');
    pick.go({ path: TMP, real: null });
    await wait(20);
    const before = [...granted];
    warn.go(ALLOW_WIDE_LABEL);
    eq(`#822 ${how}: … allowed: granted after the warning, saved there`, [before, !!(await done), granted, fs.existsSync(`${TMP}/Siroka/Siroka${EXT}`)], [[], true, [TMP], true]);
    fs.rmSync(`${TMP}/Siroka`, { recursive: true });
    warn = gate();
    pick = gate();
    granted.length = 0;
    done = run(v, 'Siroka');
    pick.go({ path: TMP, real: null });
    await wait(20);
    warn.go('Zrušit');
    eq(`#822 ${how}: … the warning cancelled: nothing waits, nothing granted`, [await done, v.store.placing, await v.store.placed(), granted], [false, false, true, [null]]);
  }
  dialog = async () => null;
  access = async () => undefined;
  const main = fs.readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  // The access to the project's file confirmed (Ctrl+S, a save refused)
  {
    const w = win();
    await open(w, put(`Pristup/Pristup${EXT}`, project('P.')));
    const q = gate<boolean>();
    (w.store as unknown as { host: { accessNeeded: () => Promise<boolean> } }).host.accessNeeded = () => q.p;
    const asked = w.store.confirmAccess();
    await wait(5);
    const waits = w.store.placing;
    q.go(true);
    await asked;
    eq('#840 access to the file: waited for, then the project is to be saved', [waits, w.store.placing, w.store.pending], [true, false, true]);
    await w.store.flush();
  }
  // Every way to a file of its own tells it (#848): a colleague's project copied, a branch
  {
    const w = win();
    w.shown = project('Kolegův.');
    w.store.set({ kind: 'memory' }, 'Od kolegy');
    dialog = async () => ({ path: TMP, real: null });
    warned = async () => ALLOW_WIDE_LABEL;
    made.length = 0;
    await w.store.saveAsLocal(undefined, async () => undefined);
    await w.store.createLocal('Vetev', TMP);
    eq('#848 a copy of a colleague’s project, a branch: told once each', made, [`${TMP}/Od kolegy/Od kolegy${EXT}`, `${TMP}/Vetev/Vetev${EXT}`]);
    const { addRecent, listedItself, recentFiles } = await import('../src/templates');
    const B = 'C:\\Dokumenty\\AIDraft';
    eq('#848 listed by the Projects page itself: only a folder right in Documents/AIDraft', [`${B}\\Film\\Film.aidraft.json`, `c:/dokumenty/aidraft/Film/Film.aidraft.json`, `${B}\\Filmy\\Film\\Film.aidraft.json`, `${B}\\Film.aidraft.json`, `${B} stare\\Film\\Film.aidraft.json`, 'D:\\Film\\Film.aidraft.json'].map((p) => listedItself(p, B)), [true, true, false, false, false, false]);
    localStorage.removeItem('aidraft.recent');
    addRecent('D:\\Hry\\Nova\\Nova.aidraft.json', 'Nova.aidraft.json');
    addRecent('d:/Hry/Nova/Nova.aidraft.json', 'Nova.aidraft.json');
    eq('#848 a file is among the recent ones once, however its path is written', recentFiles().map((r) => r.path), ['d:/Hry/Nova/Nova.aidraft.json']);
    eq('#848 main.ts: outside Documents/AIDraft', [main.includes('madeFile: (path) => noteRecent(path),'), main.includes('if (!listedItself(path, await store.localBase())) addRecent(path, baseName(path));'), main.includes('holdSaves((run) => store.place(run));')], [true, true, true]);
  }
  eq('main.ts: a branch beside its project: the same after the access to the folder', /await store\.place\(async \(\) => \{[^\n]*\n[^\n]*uložit větev' \}\)\)\) throw e;\n\s*await store\.createLocal\(title, parent, still\);/.test(main) && main.includes("title: 'Potvrďte přístup ke složce' })"), true);
}

// ---- a network folder, how long the reading takes
{
  const NET = `${TMP}/sit`;
  fs.mkdirSync(NET);
  const path = await cutOff('Sitovy', 'Sitovy novy', project('Síť.'), NET);
  eq('a network folder: a card', await cards('Sitovy novy', NET), [['Sitovy', `Sitovy${EXT}`]]);
  const w = win();
  await open(w, path);
  eq('… finished there too', [await finish(w), await cards('Sitovy novy', NET)], ['Sitovy novy', [['Sitovy novy', `Sitovy novy${EXT}`]]]);

  const BIG = `${TMP}/velka`;
  for (let i = 0; i < 300; i++) put(`Projekt ${i}/Projekt ${i}${EXT}`, '{}', BIG);
  for (let i = 0; i < 100; i++) put(`Fotky ${i}/f.jpg`, 'x', BIG);
  fs.mkdirSync(`${BIG}/Archiv`);
  for (let i = 0; i < 5000; i++) fs.writeFileSync(`${BIG}/Archiv/s ${i}.txt`, '');
  const s = win().store;
  await s.listLocal(BIG);
  // How the list was read before #822, to compare: one folder after another, only a file named as its folder.
  const { exists, readDir, stat } = await import('@tauri-apps/plugin-fs');
  const { join } = await import('@tauri-apps/api/path');
  const before = async () => {
    let n = 0;
    for (const e of (await exists(BIG)) ? await readDir(BIG) : []) {
      const path = e.isDirectory ? await join(await join(BIG, e.name), e.name + EXT) : '';
      if (path && (await exists(path)) && (await stat(path)).mtime) n++;
    }
    return n;
  };
  for (const ms of [0, 5]) {
    latency = ms;
    const t0 = performance.now();
    await before();
    calls = atOnce = 0;
    const t = performance.now();
    const list = await s.listLocal(BIG);
    console.log(`NOTE 300 projects, 100 other folders, one with 5000 files, an answer of the disk takes ${ms} ms more: ${Math.round(performance.now() - t)} ms, ${calls} calls (before #822 ${Math.round(t - t0)} ms)`);
    eq(`a big folder (${ms} ms): every project; two calls for a project, two for another folder; more folders at once, not all`, [list.length, calls <= 2 + 300 * 2 + 101 * 2, !ms || (atOnce >= 8 && atOnce <= 16)], [300, true, true]);
  }
  latency = 0;
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
