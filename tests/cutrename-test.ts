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
/** Folders that can't be read. */
const closed = new Set<string>();
let calls = 0;
/** How long an answer of the disk takes (a network folder). */
let latency = 0;
(globalThis as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  async invoke(cmd: string, args: Record<string, unknown>, options?: { headers?: Record<string, string> }) {
    const p = args?.path !== undefined ? norm(String(args.path)) : '';
    if (cmd.startsWith('plugin:fs|')) {
      calls++;
      if (latency) await new Promise((r) => setTimeout(r, latency));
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
      case 'local_write':
        return { kind: 'unsupported' };
      case 'local_rename': {
        if (!native) return { kind: 'unsupported' };
        const a = args as { dir: string; file: string; toDir: string | null; toFile: string };
        const dir = norm(a.toDir ?? a.dir);
        if (!fs.existsSync(`${norm(a.dir)}/${a.file}`)) return { kind: 'missing' };
        if (a.toDir !== null && fs.existsSync(dir)) return { kind: 'exists' };
        if (fs.existsSync(`${norm(a.dir)}/${a.toFile}`)) return { kind: 'exists' };
        if (a.toDir !== null) fs.renameSync(norm(a.dir), dir);
        if (ends) {
          ends = false;
          return new Promise(() => undefined);
        }
        fs.renameSync(`${dir}/${a.file}`, `${dir}/${a.toFile}`);
        return { kind: 'renamed', dir, file: a.toFile };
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

const BASE = `${TMP}/AIDraft`;
fs.mkdirSync(BASE);
const EXT = '.aidraft.json';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const lh = new FakeLockHub();
const lb = new FakeBusHub();
type W = { id: string; shown: Project; store: InstanceType<typeof ProjectStore> };
let ids = 0;
const win = (): W => {
  const id = `W${++ids}`;
  const w = { id, shown: newProject() } as W;
  w.store = new ProjectStore(
    { project: () => w.shown, changed() {}, setRev: (rev) => void (w.shown.rev = rev), applyMerged: (_s, m) => void (w.shown = m) },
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
/** As main.ts does it once a project is open. */
const finish = async (w: W): Promise<string | null> => {
  const cut = (await (w.store as unknown as { unfinishedRename?(): Promise<{ name: string } | null> }).unfinishedRename?.()) ?? null;
  if (cut) await w.store.rename(cut.name);
  return cut?.name ?? null;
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

  // A new project made at the old place meanwhile
  const moved = await cutOff('Misto', 'Misto nove', project('Moje.'));
  const t = win();
  t.shown = project('Nový.');
  await t.store.createLocal('Misto', BASE);
  const s = win();
  await open(s, moved);
  const own = ((await (s.store as unknown as { unfinishedRename?(): Promise<{ own: boolean } | null> }).unfinishedRename?.()) ?? null)?.own;
  eq('another project at the old place: finished, that one stays and keeps what is stored by its place', [own, await finish(s), tree('Misto'), tree('Misto nove')], [false, 'Misto nove', { [`Misto${EXT}`]: 'Nový.' }, { [`Misto nove${EXT}`]: 'Moje.' }]);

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

// ---- the end right after the whole rename: nothing is left to finish
{
  const key = { dir: `${BASE}/Cele`, file: `Cele${EXT}` };
  const p = project('Celé.');
  put(`Cele nove/Cele nove${EXT}`, p);
  await writeMoves(key, [{ dir: `${BASE}/Cele nove`, file: `Cele nove${EXT}`, name: 'Cele nove', rev: p.rev, going: true } as never]);
  const found = await win().store.movedOff({ kind: 'local', ...key });
  eq('the whole rename done, the app ended before it noted so: found, the note says finished', [found?.name, (await readMoves(key)).map((m) => (m as { going?: boolean }).going ?? null)], ['Cele nove', [null]]);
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
  const r = await finish(c).catch(() => 'refused');
  eq('while another window writes the file: nothing renamed', [r, Object.keys(tree('Zamek novy'))], ['refused', [`Zamek${EXT}`]]);
  free();
  await wait(10);
  eq('… the next opening finishes it', [await finish(c), Object.keys(tree('Zamek novy'))], ['Zamek novy', [`Zamek novy${EXT}`]]);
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
    calls = 0;
    const t = performance.now();
    const list = await s.listLocal(BIG);
    console.log(`NOTE 300 projects, 100 other folders, one with 5000 files, an answer of the disk takes ${ms} ms more: ${Math.round(performance.now() - t)} ms, ${calls} calls (before #822 ${Math.round(t - t0)} ms)`);
    eq(`a big folder (${ms} ms): every project; two calls for a project, two for another folder`, [list.length, calls <= 2 + 300 * 2 + 101 * 2], [300, true]);
  }
  latency = 0;
}

fs.rmSync(TMP, { recursive: true, force: true });
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
