// #731 (D-260): a project whose file (or its folder) is in the Google Drive trash. The real store, outbox, drive.ts and
// the bar run against a Drive with state (tests/fakes/drive.ts): said with the first save, said once, not a request
// more than without it; taken out only on request, only this project's file and folder, and looked at afterwards.
import './offline-setup';
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
import { FakeDrive } from './fakes/drive';
import { FakeBusHub, FakeLockHub } from './fakes/locks';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { db, setCurrentAccount } = await import('../src/local/db');
const { connectivity } = await import('../src/local/connectivity');
const { SyncQueue, NotReady, syncQueue } = await import('../src/local/syncqueue');
const { ProjectStore } = await import('../src/store');
const { ProjectLocks } = await import('../src/local/projectlock');
const { newProject, normalizeProject } = await import('../src/types');
const D = await import('../src/cloud/drive');
const T = await import('../src/cloud/drivetrash');
const { MOVED_MSG, RESTORE_WHY, RESTORED_MSG, restoredAloneMsg, sentToTrashMsg, SentToTrash, trashAsk, TrashBar, trashFileOnly, trashProject, trashShort, trashText } = await import('../src/trashbar');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

syncQueue.register('drive-save', async () => {
  throw new NotReady('test');
});
const signIn = (uid: string) => {
  localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'test-token', exp: Date.now() + 3_600_000, uid }));
  setCurrentAccount(uid);
};
signIn('u1');
const alerts: string[] = [];
window.alert = (t?: unknown) => void alerts.push(String(t));
D.scaleDriveTimeouts(0.01);

// The bar as index.html has it.
const html = readProjectFile('index.html');
const part = (re: RegExp) => html.match(re)![0];
document.body.innerHTML = `${part(/<div id="trash-banner"[\s\S]*?<\/div>/)}${part(/<span id="trash-status"[^>]*><\/span>/)}<button id="elsewhere">x</button>`;
const $ = <E extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as E;

const FOLDER = 'application/vnd.google-apps.folder';
let drive = new FakeDrive();
const content = (text: string) => {
  const p = newProject([{ id: 'b1', type: 'action', text }]);
  p.meta.title = 'Film';
  return JSON.stringify(p);
};
let n = 0;
/** A Drive with AIDraft/Film/Film.aidraft.json; new IDs each time (what is known about a file is kept by its ID). */
function fresh() {
  n++;
  drive = new FakeDrive();
  drive.install();
  drive.add({ id: `root${n}`, name: 'AIDraft', mimeType: FOLDER, parents: ['root'] });
  const dir = drive.add({ id: `dir${n}`, name: 'Film', mimeType: FOLDER, parents: [`root${n}`], appProperties: { aidraft: 'projectFolder' } });
  const file = drive.add({ id: `film${n}`, name: 'Film.aidraft.json', parents: [dir.id], appProperties: { aidraft: 'project' }, content: content('Začátek.') });
  return { dir, file, root: drive.files.get(`root${n}`)!, id: file.id };
}

// ------------------------------------------------------------------ a window with the project open
let shown = newProject();
const queue = new SyncQueue({ locks: null, busyMs: () => 5 });
const store = new ProjectStore(
  {
    project: () => shown,
    changed: () => bar.render(),
    setRev: (rev) => void (shown.rev = rev),
    applyMerged: (_s, merged) => void (shown = merged),
  },
  undefined,
  { queue, verifyMs: 1_000_000 },
);
const said: string[] = [];
let savedAs = 0;
let retried = 0;
let left = 0;
const bar: InstanceType<typeof TrashBar> = new TrashBar({
  file: () => (store.loc.kind === 'drive' ? store.loc.fileId : null),
  restore: (id) => D.restoreDriveProject(id),
  saveAs: () => void savedAs++,
  say: (t) => void said.push(t),
  errText: (e) => (e instanceof Error ? e.message : String(e)),
  left: () => void left++,
  restored: () => void retried++,
});
T.onTrashChange(() => bar.render());
const news: string[] = [];
T.onTrashNews((w) => void news.push(w));
const closedSent: string[] = [];
let theirs = 0;
T.onSentToTrash((id, name, own) => {
  if (!own) theirs++;
  if (!(store.loc.kind === 'drive' && store.loc.fileId === id)) closedSent.push(name);
});

const open = async (id: string) => {
  await store.openDrive(id, '', undefined, (c) => void (shown = normalizeProject(JSON.parse(c))));
  bar.render();
};
let k = 0;
/** Types, saves and sends; the requests it took. */
const save = async (id: string) => {
  const from = drive.log.length;
  shown.blocks[0].text += ` Slovo${++k}.`;
  store.changed();
  await store.save();
  connectivity.report(true);
  for (let i = 0; i < 10 && (await queue.pendingFor('drive-save', id, 'u1')).length; i++) {
    await queue.flush();
    await wait(5);
  }
  await settle();
  return drive.log.slice(from);
};
const has = (id: string) => drive.files.get(id)!.content!.includes(`Slovo${k}.`);
const view = () => (($('trash-banner').hidden ? null : [$('trash-text').textContent, !$('trash-restore').hidden, !$('trash-save').hidden, $('trash-status').hidden ? '' : $('trash-status').textContent]) as unknown);
/** What a screen reader was told. */
const heard = () => [...document.querySelectorAll('.sr-say [data-say] > div')].map((x) => x.textContent);
const patches = () => drive.log.filter((l) => l.startsWith('PATCH /drive/v3/files/')).map((l) => l.slice('PATCH /drive/v3/files/'.length));

const OWN = { kind: 'trash', own: true, folder: false } as const;
const DIR = { kind: 'trash', own: true, folder: true } as const;
const THEIRS = { kind: 'trash', own: false, folder: false } as const;
const seen = (s: Parameters<typeof trashText>[0], restore: boolean) => [trashText(s), restore, true, trashShort(s)];

// ------------------------------------------------------------------ 1. the file in the trash while the project is open
{
  const { file, id } = fresh();
  await open(id);
  const usual = await save(id);
  eq('out of the trash: nothing said', [view(), has(id)], [null, true]);
  file.trashed = true;
  const there = await save(id);
  eq('in the trash: said with the next save, with the way out and a word in the status bar', view(), seen(OWN, true));
  eq('… the words of the issue', trashText(OWN).startsWith('Soubor projektu je na Google Disku v koši. Google ho po 30 dnech smaže.'), true);
  eq('… the save goes on', has(id), true);
  eq('… not a request more', there, usual);
  await wait(850);
  const once = heard().filter((x) => x === trashText(OWN)).length;
  const told = news.length;
  await save(id);
  await save(id);
  await wait(850);
  eq('… said once, not with every save; the other windows told once', [once, heard().filter((x) => x === trashText(OWN)).length, news.length - told, view()], [1, 1, 0, seen(OWN, true)]);
  file.trashed = false;
  await save(id);
  eq('taken out elsewhere: the bar goes by itself with the next save', [view(), $('trash-status').hidden], [null, true]);
}

// ------------------------------------------------------------------ 2. its folder; another owner's file; a project saved elsewhere
{
  const { dir, id } = fresh();
  await open(id);
  dir.trashed = true;
  await save(id);
  eq('the folder in the trash: the same', view(), seen(DIR, true));
  const { file, id: id2 } = fresh();
  await open(id2);
  eq('another project opened: nothing of the one before', view(), null);
  file.ownedByMe = false;
  file.trashed = true;
  await save(id2);
  eq('another owner’s file: only „Uložit jako…“ and to ask the owner', [view(), /požádejte vlastníka/.test(trashText(THEIRS))], [seen(THEIRS, false), true]);
  $('trash-save').click();
  eq('„Uložit jako…“', savedAs, 1);
  $('trash-save').focus();
  store.set({ kind: 'memory' }, 'Film');
  bar.render();
  eq('saved elsewhere: the bar goes, the focus is handed back', [view(), left], [null, 1]);
}

// ------------------------------------------------------------------ 3. „Obnovit z koše“
const press = async () => {
  $('trash-restore').click();
  await settle();
  for (let i = 0; i < 400 && $('trash-restore').getAttribute('aria-disabled') === 'true'; i++) await wait(5);
  await settle();
};
{
  const { file, id } = fresh();
  await open(id);
  file.trashed = true;
  await save(id);
  drive.log.length = 0;
  await press();
  eq('the file: one `trashed: false`, looked at afterwards, said', [file.trashed, patches(), drive.log[drive.log.length - 1].startsWith('GET'), view(), said.splice(0), retried], [false, [id], true, null, [RESTORED_MSG], 1]);
}
{
  const { dir, id, file } = fresh();
  await open(id);
  dir.trashed = true;
  const other = drive.add({ id: `other${n}`, name: 'Poznámky.txt', parents: [dir.id], trashed: true });
  await save(id);
  await press();
  eq('its folder: only the folder taken out, what else is in the trash stays there', [drive.inTrash(file), patches(), other.trashed, view()], [false, [dir.id], true, null]);
}
{
  const { dir, id, file } = fresh();
  await open(id);
  dir.trashed = file.trashed = true;
  await save(id);
  said.length = 0;
  await press();
  eq('both, each by itself: the folder first, then the file – it stays in its folder (#749)', [drive.inTrash(file), dir.trashed, file.parents, patches(), view(), said.splice(0)], [false, false, [dir.id], [dir.id, id], null, [RESTORED_MSG]]);
}
// The folder stays, the file is there by itself: it comes out alone, where it is and why is said (#749)
type Fresh = ReturnType<typeof fresh>;
const project = (id: string, parent: string, more: object = {}) => drive.add({ id, name: `${id}.aidraft.json`, parents: [parent], appProperties: { aidraft: 'project' }, content: content(id), ...more });
const refuse = (path: string, status: number) => (m: string, u: URL) => (m === 'PATCH' && u.pathname === `/drive/v3/files/${path}` ? new Response(JSON.stringify({ error: { message: 'no', errors: [{ reason: status === 404 ? 'notFound' : 'insufficientFilePermissions' }] } }), { status }) : undefined);
for (const [why, set, asked] of [
  ['more', (x: Fresh) => void project(`more${n}`, x.dir.id), false],
  ['theirs', (x: Fresh) => void (x.dir.ownedByMe = false), false],
  ['plain', (x: Fresh) => void (x.dir.appProperties = {}), false],
  ['above', (x: Fresh) => void ((x.dir.trashed = false), (x.root.trashed = true)), false],
  ['above', (x: Fresh) => void (x.root.trashed = true), false],
  ['refused', (x: Fresh) => void (drive.intercept = refuse(x.dir.id, 403)), true],
  ['refused', (x: Fresh) => void (drive.intercept = refuse(x.dir.id, 404)), true],
] as const) {
  const x = fresh();
  await open(x.id);
  x.file.trashed = x.dir.trashed = true;
  set(x);
  await save(x.id);
  const was = retried;
  await press();
  drive.intercept = null;
  eq(`the folder stays (${why}): the file alone, said where and why`, [x.file.trashed, x.file.parents, drive.inTrash(x.dir), patches(), view(), said.splice(0), retried - was], [false, ['root'], true, asked ? [x.dir.id, x.id] : [x.id], null, [restoredAloneMsg(why)], 1]);
  await save(x.id);
  eq('… it is saved there, nothing more said', [has(x.id), view(), said.splice(0)], [true, null, []]);
}
{
  // A folder the app is not shown: the file comes out, moved by Drive
  const x = fresh();
  x.file.trashed = x.dir.trashed = true;
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === `/drive/v3/files/${x.dir.id}` ? new Response(JSON.stringify({ error: { message: 'no', errors: [{ reason: 'notFound' }] } }), { status: 404 }) : undefined);
  eq('a folder that can’t be seen: the file alone', [await D.restoreDriveProject(x.id), x.file.parents], ['alone-hidden', ['root']]);
  // Out of the trash, but the user moved it into a folder meanwhile: nothing about My Drive
  const y = fresh();
  drive.add({ id: `mine${n}`, name: 'Moje', mimeType: FOLDER, parents: ['root'] });
  y.file.trashed = y.dir.trashed = true;
  y.dir.ownedByMe = false;
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === `/drive/v3/files/${y.id}` && !y.file.trashed && void (y.file.parents = [`mine${n}`]), undefined);
  eq('moved to a folder meanwhile: only that it is out', await D.restoreDriveProject(y.id), 'ok');
  // The folder's server failed: nothing is known, the file is not taken out of it
  const z = fresh();
  z.file.trashed = z.dir.trashed = true;
  drive.log.length = 0;
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(z.dir.id) ? new Response('{}', { status: 503 }) : undefined);
  eq('no answer about the folder: the file is left with it', [await D.restoreDriveProject(z.id), patches(), z.file.trashed, z.file.parents], ['unsure', [z.dir.id], true, [z.dir.id]]);
  drive.intercept = null;
}
{
  // My Drive as an app may see it: not at all
  const x = fresh();
  const top = drive.files.get('root')!;
  drive.files.delete('root');
  x.file.trashed = x.dir.trashed = true;
  x.dir.ownedByMe = false;
  drive.log.length = 0;
  eq('My Drive itself not shown to the app: the same', [await D.restoreDriveProject(x.id), drive.log.some((l) => l.includes('/files/root'))], ['alone-theirs', true]);
  // … or without a word about parents
  const y = fresh();
  drive.files.set('root', top);
  y.file.trashed = y.dir.trashed = true;
  y.dir.ownedByMe = false;
  const look = drive.view.bind(drive);
  drive.view = (f) => (f.id === 'root' ? { ...look(f), parents: undefined as unknown as string[] } : look(f));
  eq('… shown without parents: the same', await D.restoreDriveProject(y.id), 'alone-theirs');
  drive.view = look;
}
const refusal = (status: number, reason: string) => new Response(JSON.stringify({ error: { message: reason, errors: [{ reason }] } }), { status });
{
  // Too many requests is no refusal of the folder: the file stays in it
  const x = fresh();
  x.file.trashed = x.dir.trashed = true;
  drive.log.length = 0;
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${x.dir.id}`) ? refusal(429, 'rateLimitExceeded') : undefined);
  eq('the folder: too many requests – the file is left with it', [await D.restoreDriveProject(x.id).catch(() => 'failed'), patches().includes(x.id), x.file.parents], ['failed', false, [x.dir.id]]);
  // The folder refused, then no answer about the file
  const y = fresh();
  y.file.trashed = y.dir.trashed = true;
  drive.intercept = (m, u) => (m !== 'PATCH' ? undefined : u.pathname.endsWith(`/${y.dir.id}`) ? refusal(403, 'insufficientFilePermissions') : refusal(503, 'backendError'));
  eq('the folder refused, the file without an answer: not said to have failed', await D.restoreDriveProject(y.id), 'unsure');
  // Only the folder is there, and Drive refuses it
  const z = fresh();
  z.dir.trashed = true;
  drive.log.length = 0;
  drive.intercept = refuse(z.dir.id, 403);
  eq('only the folder there, refused: why, nothing sent about the file', [await D.restoreDriveProject(z.id).catch((e: Error) => e.message), patches()], ['Google Disk: no', [z.dir.id]]);
  // Another account meanwhile
  const w = fresh();
  w.file.trashed = w.dir.trashed = true;
  drive.log.length = 0;
  drive.intercept = (m) => (m === 'PATCH' && signIn('u2'), undefined);
  eq('another account while the folder is taken out: nothing more is sent', [await D.restoreDriveProject(w.id).catch(() => 'failed'), patches()], ['failed', [w.dir.id]]);
  drive.intercept = null;
  signIn('u1');
}
{
  // The folder is shown out, Drive still moves the file: said where it is
  const x = fresh();
  await open(x.id);
  x.file.trashed = x.dir.trashed = true;
  await save(x.id);
  said.length = 0;
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname === `/drive/v3/files/${x.id}` && void (x.file.parents = ['root']), undefined);
  await press();
  eq('moved to My Drive all the same: said', [x.dir.trashed, view(), said.splice(0)], [false, null, [MOVED_MSG]]);
  // No answer after the file was taken out: the next try still says where it is and why
  for (const since of ['', 'taken out by hand', 'deleted for good', 'no answer about it']) {
    const z = fresh();
    z.file.trashed = z.dir.trashed = true;
    z.dir.ownedByMe = false;
    drive.intercept = (m, u) => (m === 'GET' && u.pathname === `/drive/v3/files/${z.id}` && !z.file.trashed ? refusal(503, 'backendError') : undefined);
    const lost = await D.restoreDriveProject(z.id);
    drive.intercept = null;
    if (since === 'taken out by hand') z.dir.trashed = false;
    if (since === 'deleted for good') drive.files.delete(z.dir.id);
    if (since === 'no answer about it') drive.intercept = (m, u) => (u.pathname === `/drive/v3/files/${z.dir.id}` ? refusal(503, 'backendError') : undefined);
    eq(`no answer, tried again${since && `, the folder meanwhile: ${since}`}: where it is and why`, [lost, await D.restoreDriveProject(z.id), await D.restoreDriveProject(z.id)], ['unsure', since ? 'moved' : 'alone-theirs', 'ok']);
    drive.intercept = null;
  }
  // The file taken out alone, but Drive goes on showing it under its folder
  const y = fresh();
  y.file.trashed = y.dir.trashed = true;
  y.dir.ownedByMe = false;
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${y.id}`) ? ((y.file.trashed = false), new Response('{}')) : undefined);
  eq('taken out but still under its folder: only the folder is left there', await D.restoreDriveProject(y.id), 'above');
  drive.intercept = null;
}
for (const lag of [4, 99]) {
  // Drive takes a moment to show the folder out: the file waits for it
  const x = fresh();
  x.file.trashed = x.dir.trashed = true;
  const look = drive.view.bind(drive);
  let shownIn = 0;
  let fileIn = 0;
  drive.view = (f) => (f === x.file && !f.trashed && ++fileIn <= 4 ? { ...look(f), trashed: true, explicitlyTrashed: true } : f === x.dir && !f.trashed && ++shownIn <= lag ? { ...look(f), trashed: true, explicitlyTrashed: true } : look(f));
  drive.log.length = 0;
  const r = await D.restoreDriveProject(x.id);
  drive.view = look;
  eq(`the folder is out ${lag === 4 ? 'a moment later' : 'nowhere to be seen'}: the file only after it`, [r, patches(), x.file.parents], lag === 4 ? ['ok', [x.dir.id, x.id], [x.dir.id]] : ['still', [x.dir.id], [x.dir.id]]);
}
{
  // The file says it is out, its folder is still there: not taken for done
  const { dir, id, file } = fresh();
  dir.trashed = true;
  const look = drive.view.bind(drive);
  drive.view = (f) => (f === file ? { ...look(f), trashed: false } : look(f));
  eq('the file out, its folder still in the trash: the folder taken out too', [await D.restoreDriveProject(id), dir.trashed], ['ok', false]);
}
said.length = 0;
for (const [name, set, state] of [
  ['the folder above (AIDraft)', (x: ReturnType<typeof fresh>) => (x.root.trashed = true), DIR],
  ['a folder of the user’s own', (x: ReturnType<typeof fresh>) => ((x.dir.appProperties = {}), (x.dir.trashed = true)), DIR],
  ['another owner’s folder', (x: ReturnType<typeof fresh>) => ((x.dir.ownedByMe = false), (x.dir.trashed = true)), DIR],
] as const) {
  const x = fresh();
  await open(x.id);
  set(x);
  await save(x.id);
  await press();
  eq(`${name} in the trash: not touched, said why, „Uložit jako…“ stays`, [patches(), view(), said.splice(0)], [[], [`${RESTORE_WHY.above} ${trashText(state)}`, true, true, trashShort(state)], []]);
}
{
  const { file, id } = fresh();
  await open(id);
  file.trashed = true;
  await save(id);
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.startsWith('/drive/') ? new Response(JSON.stringify({ error: { message: 'No permission', errors: [{ reason: 'forbidden' }] } }), { status: 403 }) : undefined);
  await press();
  eq('refused: why, the ways out stay', view(), [`Obnovit se nepodařilo: Google Disk: No permission ${trashText(OWN)}`, true, true, trashShort(OWN)]);
  // Accepted, but the file is still there
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.startsWith('/drive/') ? new Response('{}') : undefined);
  drive.log.length = 0;
  await press();
  eq('accepted but still there: not said to be done, asked for once', [view(), patches()], [[`${RESTORE_WHY.still} ${trashText(OWN)}`, true, true, trashShort(OWN)], [id]]);
  drive.intercept = null;
  await save(id);
  eq('… the reason stays with the next save', (view() as string[])[0].startsWith(RESTORE_WHY.still), true);
  file.trashed = false;
  drive.log.length = 0;
  await press();
  eq('out already (restored on the web): nothing is written', [patches(), view()], [[], null]);
}
{
  const { file, id } = fresh();
  file.trashed = true;
  file.ownedByMe = false;
  eq('another owner’s: never written to', [await D.restoreDriveProject(id), patches()], ['other', []]);
  // A save sent before the restoring, answered after it: old news
  const x = fresh();
  await open(x.id);
  x.file.trashed = true;
  await save(x.id);
  const early = T.trashTurn();
  await press();
  T.noteTrash('u1', x.id, { trashed: true, explicitlyTrashed: true, ownedByMe: true }, early);
  eq('an answer from before the restoring says nothing any more', view(), null);
}

// ------------------------------------------------------------------ 3b. how the restoring ends when Drive does not say
{
  const { file, id } = fresh();
  await open(id);
  file.trashed = true;
  await save(id);
  // Taken out, then no answer to the look afterwards
  let done = false;
  drive.intercept = (m, u) => {
    if (m === 'PATCH' && u.pathname.startsWith('/drive/')) done = true;
    else if (done && m === 'GET') return new Response('{}', { status: 500 });
    return undefined;
  };
  await press();
  eq('taken out but not confirmed: not said to have failed', [file.trashed, view()], [false, [`${RESTORE_WHY.unsure} ${trashText(OWN)}`, true, true, trashShort(OWN)]]);
  drive.intercept = (m) => (m === 'GET' ? new Response('{}') : undefined);
  eq('an answer without `trashed`: not taken for done', await D.restoreDriveProject(id), 'unsure');
  drive.intercept = null;
  await press();
}
{
  // The folder alone in the trash is not the app's to take out; then the file is another owner's
  const { file, dir, id } = fresh();
  await open(id);
  dir.trashed = true;
  dir.ownedByMe = false;
  await save(id);
  const first = view();
  await press();
  eq('only the folder is there: said so', [first, view()], [seen(DIR, true), [`${RESTORE_WHY.above} ${trashText(DIR)}`, true, true, trashShort(DIR)]]);
  // Another owner's meanwhile: the button goes, its focus moves on
  file.ownedByMe = false;
  file.trashed = true;
  dir.trashed = false;
  $('trash-restore').focus();
  await press();
  eq('another owner’s now: no button, the focus on „Uložit jako…“', [view(), document.activeElement?.id], [[`${RESTORE_WHY.other} ${trashText(THEIRS)}`, false, true, trashShort(THEIRS)], 'trash-save']);
}
{
  // Pressed twice, with a screen reader; the focus afterwards
  const { file, id } = fresh();
  await open(id);
  file.trashed = true;
  await save(id);
  await wait(850);
  // A try that failed first: its reason leaves the bar with the next press, which must not read the bar again
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.startsWith('/drive/') ? new Response('{}', { status: 503 }) : undefined);
  await press();
  eq('Drive failed when asked: it may have done it, not said to be refused', (view() as string[])[0].startsWith(RESTORE_WHY.unsure), true);
  await wait(850);
  document.querySelectorAll('.sr-say [data-say] > div').forEach((x) => x.remove());
  let go!: () => void;
  const gate = new Promise<void>((r) => (go = r));
  drive.intercept = async (m, u) => {
    if (m === 'PATCH' && u.pathname.startsWith('/drive/')) await gate;
    return undefined as unknown as Response;
  };
  drive.log.length = 0;
  $('trash-restore').focus();
  const was = left;
  $('trash-restore').click();
  await settle();
  $('trash-restore').click();
  await wait(200); // (an unanswered request ends after 300 ms here)
  const during = [$('trash-restore').getAttribute('aria-disabled'), $('trash-restore').textContent, document.activeElement?.id, heard()];
  go();
  for (let i = 0; i < 400 && !$('trash-banner').hidden; i++) await wait(5);
  await settle();
  eq('while it is taken out: busy, only that is said, a second press does nothing', [during, patches()], [['true', 'Obnovuji…', 'trash-restore', ['Obnovuji…']], [id]]);
  eq('… done: the focus handed back once', [view(), left - was], [null, 1]);
  drive.intercept = null;
}

// ------------------------------------------------------------------ 4. deleted for good; other ways to the file
{
  const { file, id } = fresh();
  await open(id);
  file.trashed = true;
  await save(id);
  drive.files.delete(id);
  await save(id);
  const gone = [trashText({ kind: 'gone' }), false, true, trashShort({ kind: 'gone' })];
  eq('deleted from the trash: the bar says that instead, the changes wait (gone)', [view(), queue.refusedAs('drive-save', id), (await queue.pendingFor('drive-save', id, 'u1')).length], [gone, 'drive-gone', 1]);
  const y = fresh();
  y.file.trashed = true;
  await D.driveFileState(y.id);
  drive.files.delete(y.id);
  eq('deleted just before „Obnovit z koše“', [await D.restoreDriveProject(y.id), T.trashState(y.id)], ['gone', { kind: 'gone' }]);
  const x = fresh();
  drive.files.delete(x.id);
  await D.driveFileState(x.id).catch(() => undefined);
  eq('a file not found that was not known to be in the trash: as before', T.trashState(x.id), null);
}
{
  const { file, dir, id } = fresh();
  file.trashed = true;
  await D.renameDriveProject(id, 'Nový');
  eq('renamed in the trash: known from its answer', [T.trashState(id), file.name, dir.name], [OWN, 'Nový.aidraft.json', 'Nový']);
  const b = fresh();
  b.file.trashed = true;
  eq('versions: the own project in the trash is still the account’s', [await D.driveProjectOwnership(b.id), T.trashState(b.id)], ['own', OWN]);
  const c = fresh();
  c.dir.trashed = true;
  const e = await D.readDriveProject(c.id).catch((x: unknown) => x);
  eq('opening: refused as before, known', [e instanceof D.DriveGone, T.trashState(c.id)], [true, DIR]);
  const d = fresh();
  await D.trashDriveProject(d.id, d.dir.id);
  eq('moved there from Projekty: known at once', T.trashState(d.id), DIR);
}

// ------------------------------------------------------------------ 5. a project that is not open; other windows; accounts
{
  const { file, id } = fresh();
  file.trashed = true;
  await D.driveFileState(id);
  eq('only looked at: not said', closedSent, []);
  await D.updateDriveProject(id, content('a'));
  await D.updateDriveProject(id, content('b'));
  eq('changes of a project that is not open went there: said once, with its name', closedSent.splice(0), ['Film.aidraft.json']);
  eq('… the words', [sentToTrashMsg('Film', true).includes('projektu „Film“') && sentToTrashMsg('Film', true).includes('30 dnech'), /Obnovíte/.test(sentToTrashMsg('Film', false)), /jen jeho vlastník/.test(sentToTrashMsg('Film', false))], [true, false, true]);
  file.trashed = false;
  await D.updateDriveProject(id, content('c'));
  file.trashed = true;
  await D.updateDriveProject(id, content('d'));
  eq('… out and there again: said again', closedSent.splice(0), ['Film.aidraft.json']);
}
{
  const { file, id } = fresh();
  const from = news.length;
  file.trashed = true;
  await D.driveFileState(id);
  file.trashed = false;
  await D.driveFileState(id);
  const [into, out] = news.slice(from);
  eq('a change is told to the other windows', news.length - from, 2);
  const asked = drive.log.length;
  eq('… taken there (a window that only shows the project)', [T.takeTrashNews(into), T.trashState(id), T.takeTrashNews(out), T.trashState(id)], [true, OWN, true, null]);
  eq('… without asking Drive or telling it on', [drive.log.length - asked, news.length - from], [0, 2]);
  eq('other news are not its', [T.takeTrashNews('backup'), T.takeTrashNews('drive-save:x'), T.takeTrashNews('drive-trash:{')], [false, false, true]);
  T.takeTrashNews(into);
  signIn('u2');
  const other = T.trashState(id);
  T.noteTrash('u1', id, { trashed: false }, T.trashTurn());
  signIn('u1');
  eq('another account: nothing of this one’s, and nothing about it noted', [other, T.trashState(id)], [null, OWN]);
}

{
  // A large upload overtaken by the question where the file is: that it went to the trash is still said
  const { file, id } = fresh();
  const early = T.trashTurn();
  theirs = 0;
  file.trashed = true;
  file.ownedByMe = false;
  await D.driveFileState(id);
  T.noteTrash('u1', id, { trashed: true, explicitlyTrashed: true, ownedByMe: false, name: 'Film' }, early, true);
  eq('an upload answered after a later question: said, with whose it is', [closedSent.splice(0), theirs], [['Film'], 1]);
  const x = fresh();
  const before = T.trashTurn();
  await D.driveFileState(x.id);
  T.noteTrash('u1', x.id, { trashed: true, ownedByMe: true, name: 'Film' }, before, true);
  eq('… known to be out since: nothing', [closedSent.splice(0), T.trashState(x.id)], [[], null]);
}
{
  // A window that begins after the file was restored (or deleted) elsewhere tells the one that still shows the trash
  const { file, id } = fresh();
  let from = news.length;
  await D.driveFileState(id);
  await D.driveFileState(id);
  const out = news.slice(from);
  file.trashed = true;
  await D.driveFileState(id);
  eq('the first answer is told to the others, the same one again is not', [out.length, T.takeTrashNews(out[0]), T.trashState(id)], [1, true, null]);
  const y = fresh();
  drive.files.delete(y.id);
  from = news.length;
  await D.driveFileState(y.id).catch(() => undefined);
  const lost = news.slice(from);
  eq('… not found: a window that knew nothing goes on as before', [lost.length, T.takeTrashNews(lost[0]), T.trashState(y.id)], [1, true, null]);
  T.noteTrash('u1', y.id, { trashed: true, ownedByMe: true }, T.trashTurn());
  T.takeTrashNews(lost[0]);
  eq('… one that showed the trash says it is gone', T.trashState(y.id), { kind: 'gone' });
}
{
  // Messages about projects that are not open wait while they could not be seen
  const a = fresh(), b = fresh(), c = fresh();
  for (const x of [a, b, c]) T.noteTrash('u1', x.id, { trashed: true, ownedByMe: true }, T.trashTurn());
  let covered = true;
  const told: string[] = [];
  const s = new SentToTrash({ covered: () => covered, file: () => b.id, say: (t) => void told.push(t) });
  s.add(a.id, 'A', true);
  s.add(b.id, 'B', true);
  s.add(c.id, 'C', true);
  T.noteTrash('u1', c.id, { trashed: false }, T.trashTurn());
  s.show();
  const hidden = told.length;
  covered = false;
  s.show();
  s.show();
  eq('under Projekty: kept, then said once; not for the open project nor one taken out meanwhile', [hidden, told], [0, [sentToTrashMsg('A', true)]]);
}
for (const how of ['this window asked', 'another window told it'] as const) {
  // „AIDraft“ itself in the trash: a project saved as a new one never lands there with it
  const { root, id } = fresh();
  D.scaleDriveTimeouts(0.01);
  await D.readDriveProject(id);
  T.noteTrash('u1', id, { trashed: false }, T.trashTurn());
  await D.rootFolderId();
  root.trashed = true;
  if (how === 'this window asked') await D.driveFileState(id);
  else T.takeTrashNews(`drive-trash:${JSON.stringify(['u1', id, DIR])}`);
  const made = await D.createDriveProject('Jinam', content('jinam'));
  const at = drive.files.get(made.file.id)!;
  eq(`„Uložit jako…“ with AIDraft in the trash (${how}): the new project is out of it`, [drive.inTrash(at), at.content === content('jinam') || at.content!.includes('jinam')], [false, true]);
}
{
  // The same answer again (its folder was there before): „AIDraft“ may have followed meanwhile
  const { root, dir, id } = fresh();
  dir.trashed = true;
  await D.driveFileState(id);
  await D.rootFolderId();
  root.trashed = true;
  await D.driveFileState(id);
  const made = await D.createDriveProject('Jinam 2', content('jinam'));
  eq('AIDraft put there after the project’s folder: the new project is out of it', drive.inTrash(drive.files.get(made.file.id)!), false);
  // An earlier attempt to find „AIDraft“ that fails late doesn't forget what a newer one found
  const x = fresh();
  T.noteTrash('u1', x.id, { trashed: true }, T.trashTurn());
  let refuse!: () => void;
  const slow = new Promise<Response>((r) => (refuse = () => r(new Response('{}', { status: 400 }))));
  let first = true;
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && first ? ((first = false), slow) : undefined);
  const old = D.rootFolderId().then(() => 'found', () => 'failed');
  await wait(5);
  T.noteTrash('u1', x.id, { trashed: false }, T.trashTurn());
  const found = await D.rootFolderId();
  refuse();
  const ended = await old;
  const n0 = drive.log.length;
  eq('an earlier attempt that fails late', [ended, await D.rootFolderId(), drive.log.length - n0], ['failed', found, 0]);
  drive.intercept = null;
}
{
  // What listens can fail: the upload went through all the same
  const { file, id } = fresh();
  file.trashed = true;
  const off = T.onTrashChange(() => {
    throw new Error('render');
  });
  const log = console.error;
  let errors = 0;
  console.error = () => void errors++;
  eq('a failing listener never fails the save', [(await D.updateDriveProject(id, content('x'))).id, errors], [id, 1]);
  console.error = log;
  off();
  closedSent.length = 0;
}

// ------------------------------------------------------------------ 5b. whose the folder is (#737, D-262)
/** Into the trash as main.ts does it: what is asked, then done. */
const bin = async (id: string) => {
  const folder = await D.driveTrashFolder(id);
  drive.log.length = 0;
  return [!!folder, await D.trashDriveProject(id, folder)];
};
type Case = ReturnType<typeof fresh>;
const FILE_ONLY: [string, (x: Case) => void][] = [
  ['an older project right in a second AIDraft, with others', (x) => {
    drive.add({ id: `second${n}`, name: 'AIDraft', mimeType: FOLDER, parents: ['root'] });
    x.file.parents = [`second${n}`];
    project(`next${n}`, `second${n}`);
  }],
  ['moved into the folder of another project', (x) => {
    drive.add({ id: `film2${n}`, name: 'Druhý', mimeType: FOLDER, parents: [`root${n}`], appProperties: { aidraft: 'projectFolder' } });
    x.file.parents = [`film2${n}`];
    project(`next${n}`, `film2${n}`);
  }],
  ['another project came into its folder', (x) => void project(`next${n}`, x.dir.id)],
  ['… one known by its mark only', (x) => void project(`next${n}`, x.dir.id, { name: 'Přejmenovaný na webu' })],
  ['… one without a mark, known by its name', (x) => void project(`next${n}`, x.dir.id, { appProperties: {} })],
  ['… one in the trash already', (x) => void project(`next${n}`, x.dir.id, { trashed: true })],
  ['… one with its own folder', (x) => {
    drive.add({ id: `sub${n}`, name: 'Druhý', mimeType: FOLDER, parents: [x.dir.id], appProperties: { aidraft: 'projectFolder' } });
    project(`next${n}`, `sub${n}`);
  }],
  ['a folder this app doesn’t see', (x) => void (x.file.parents = [`unseen${n}`])],
  ['another owner’s file in the account’s folder', (x) => void (x.file.ownedByMe = false)],
  ['another owner’s folder', (x) => void (x.dir.ownedByMe = false)],
  ['a folder without the mark', (x) => void (x.dir.appProperties = {})],
];
for (const [name, set] of FILE_ONLY) {
  const x = fresh();
  set(x);
  const folders = () => [...drive.files.values()].filter((f) => f.mimeType === FOLDER).map((f) => [f.id, f.name, f.trashed]);
  const others = () => [...drive.files.values()].filter((f) => f.id !== x.id && f.mimeType !== FOLDER).map((f) => [f.id, f.name, f.trashed]);
  const was = [folders(), others()];
  drive.log.length = 0;
  await D.renameDriveProject(x.id, 'Nový');
  eq(`${name}: only the file is renamed`, [x.file.name, patches(), folders(), others()], ['Nový.aidraft.json', [x.id], ...was]);
  if (!x.file.ownedByMe) {
    eq('… and is not to go to the trash: only its owner may', [await D.driveTrashFolder(x.id).catch((e: unknown) => (e as Error).message.includes('jen jeho vlastník')), patches()], [true, [x.id]]);
    continue;
  }
  const did = await bin(x.id);
  eq('… only the file goes to the trash, known as such', [did, x.file.trashed, patches(), folders(), others(), T.trashState(x.id)], [[false, false], true, [x.id], ...was, OWN]);
  drive.log.length = 0;
  eq('… and comes back', [await D.restoreDriveProject(x.id), x.file.trashed, patches(), folders(), others()], ['ok', false, [x.id], ...was]);
}
{
  const x = fresh();
  drive.add({ id: `txt${n}`, name: 'Poznámky.txt', parents: [x.dir.id] });
  drive.log.length = 0;
  await D.renameDriveProject(x.id, 'Nový');
  eq('its own folder: renamed with it', [x.file.name, x.dir.name, patches()], ['Nový.aidraft.json', 'Nový', [x.id, x.dir.id]]);
  const did = await bin(x.id);
  eq('… goes to the trash as before', [did, x.dir.trashed, x.file.trashed, patches(), T.trashState(x.id)], [[true, true], true, false, [x.dir.id], DIR]);
  eq('… and comes back', [await D.restoreDriveProject(x.id), drive.inTrash(x.file)], ['ok', false]);
}
{
  // The folder in the trash holds another project too: not taken out for this one
  const x = fresh();
  project(`next${n}`, x.dir.id);
  x.dir.trashed = true;
  drive.log.length = 0;
  eq('a folder with another project in the trash: not touched, said at once', [await D.restoreDriveProject(x.id), patches(), x.dir.trashed, drive.log.length], ['above', [], true, 3]);
  // Another project came there while the question was up; and the other way round
  const y = fresh();
  const asked = await D.driveTrashFolder(y.id);
  project(`next${n}`, y.dir.id);
  eq('another project came there before the answer: only the file', [asked, await D.trashDriveProject(y.id, asked), y.dir.trashed, y.file.trashed], [y.dir.id, false, false, true]);
  const z = fresh();
  eq('asked about the file only: the folder stays', [await D.trashDriveProject(z.id, null), z.dir.trashed, z.file.trashed], [false, false, true]);
  // Moved into another folder of its own meanwhile: not the one asked about
  const w = fresh();
  const first = await D.driveTrashFolder(w.id);
  drive.add({ id: `other${n}`, name: 'Jiná', mimeType: FOLDER, parents: [`root${n}`], appProperties: { aidraft: 'projectFolder' } });
  w.file.parents = [`other${n}`];
  eq('moved into another folder before the answer: only the file', [await D.trashDriveProject(w.id, first), w.file.trashed, w.dir.trashed, drive.files.get(`other${n}`)!.trashed], [false, true, false, false]);
  const v = fresh();
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' ? new Response('{"files":[]}') : undefined);
  eq('a folder that doesn’t list the project: not its own', await D.driveTrashFolder(v.id), null);
  drive.intercept = null;
}
for (const [status, reason] of [[403, 'insufficientFilePermissions'], [404, 'notFound']] as const) {
  // Drive refuses the folder
  const x = fresh();
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${x.dir.id}`) ? new Response(JSON.stringify({ error: { message: reason, errors: [{ reason }] } }), { status }) : undefined);
  await D.renameDriveProject(x.id, 'Nový');
  eq(`the folder refused (${status}): renamed without an error`, [x.file.name, x.dir.name], ['Nový.aidraft.json', 'Film']);
  eq('… the file goes to the trash', [await D.trashDriveProject(x.id, x.dir.id), x.file.trashed, x.dir.trashed, T.trashState(x.id)], [false, true, false, OWN]);
  drive.intercept = null;
}
{
  // … or even to look at it
  const x = fresh();
  drive.intercept = (m, u) => (m === 'GET' && u.pathname.endsWith(`/${x.dir.id}`) ? new Response(JSON.stringify({ error: { message: 'no', errors: [{ reason: 'insufficientFilePermissions' }] } }), { status: 403 }) : undefined);
  eq('a folder that may not be looked at: only the file', [await bin(x.id), x.file.trashed, x.dir.trashed], [[false, false], true, false]);
  eq('… and the file comes back', [await D.restoreDriveProject(x.id), x.file.trashed], ['ok', false]);
  drive.intercept = null;
}
{
  // A failure that passes: nothing half done, said
  const x = fresh();
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${x.dir.id}`) ? new Response('{}', { status: 503 }) : undefined);
  await D.renameDriveProject(x.id, 'Nový');
  eq('Drive failed at the folder: the project is renamed all the same', [x.file.name, x.dir.name], ['Nový.aidraft.json', 'Film']);
  eq('Drive failed at the folder: the trash fails, the file is left', [await D.trashDriveProject(x.id, x.dir.id).then(() => 'ok', () => 'failed'), x.file.trashed, T.trashState(x.id)], ['failed', false, null]);
  drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${x.id}`) ? new Response('{}', { status: 503 }) : undefined);
  eq('the file not renamed: failed, the folder keeps its name', [await D.renameDriveProject(x.id, 'Nový').then(() => 'ok', () => 'failed'), x.dir.name], ['failed', 'Film']);
  // Too many files to see them all: not taken for its own
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' ? new Response(JSON.stringify({ nextPageToken: 'x', files: [{ id: x.id, name: x.file.name, mimeType: x.file.mimeType, appProperties: x.file.appProperties }] })) : undefined);
  eq('a folder with more than is listed: only the file', await D.driveTrashFolder(x.id), null);
  drive.intercept = null;
  drive.files.delete(x.id);
  eq('deleted meanwhile: said before anything is asked', await D.driveTrashFolder(x.id).catch((e: unknown) => e instanceof D.DriveGone), true);
}
{
  const [both, file] = [trashAsk('Film', true), trashAsk('Film', false)];
  eq('what is asked is what happens', [/i se složkou a vším, co v ní je\?/.test(both), /^Přesunout soubor projektu „Film“/.test(file), /Složka, ve které leží, zůstane/.test(file), /složkou\?/.test(file), trashFileOnly('Film').includes('jen soubor projektu „Film“')], [true, true, true, false, true]);
}

{
  // The whole way from Projekty
  const asks: string[] = [];
  const says: string[] = [];
  let openNow = false;
  const [tabs, bus] = [new FakeLockHub(), new FakeBusHub()];
  const [here, there] = ['here', 'there'].map((w) => new ProjectLocks(tabs.client(w), bus.client(w)));
  let locks = here;
  let asked = () => {};
  let answer: (() => Promise<boolean> | boolean) = () => true;
  const go = (id: string) =>
    trashProject(id, 'Film', {
      folder: () => D.driveTrashFolder(id),
      trash: (folder, may) => D.trashDriveProject(id, folder, may),
      ask: async (t) => (asks.push(t), answer()),
      isOpen: () => openNow,
      openElsewhere: async () => {
        const yes = await locks.askElsewhere(`drive:${id}`);
        asked();
        return yes;
      },
      account: () => (localStorage.getItem('aidraft.google.tokens') ?? '').includes('u2') ? 'u2' : 'u1',
      say: (t) => void says.push(t),
      errText: (e) => (e instanceof Error ? e.message : String(e)),
      timedOut: (e) => e instanceof D.DriveTimeout,
      mayBeDone: D.mayBeDone,
    });
  const out = () => [asks.splice(0), says.splice(0)];
  const x = fresh();
  answer = () => false;
  eq('Projekty: cancelled – nothing is sent', [await go(x.id), patches(), out()], [false, [], [[trashAsk('Film', true)], []]]);
  answer = () => true;
  const twice = await Promise.all([go(x.id), go(x.id)]);
  eq('… pressed twice: asked once, the folder goes', [twice, patches(), x.dir.trashed, out()], [[true, false], [x.dir.id], true, [[trashAsk('Film', true)], []]]);
  const y = fresh();
  project(`next${n}`, y.dir.id);
  eq('… with another project in the folder: asked about the file, the file goes', [await go(y.id), patches(), out()], [true, [y.id], [[trashAsk('Film', false)], []]]);
  const z = fresh();
  answer = () => (project(`next${n}`, z.dir.id), true);
  eq('… another project came there while it was asked: only the file, said', [await go(z.id), patches(), out()], [true, [z.id], [[trashAsk('Film', true)], [trashFileOnly('Film')]]]);
  const w = fresh();
  answer = () => (openNow = true);
  const opened = [await go(w.id), patches(), asks.length, says.splice(0).join().includes('je teď otevřený')];
  asks.length = 0;
  eq('… opened while it was asked: left alone, said', [opened, await go(w.id), asks.length], [[false, [], 1, true], false, 0]);
  // … and while Drive is asked for the last time, after the answer
  openNow = false;
  answer = () => {
    drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && (openNow = true), undefined);
    return true;
  };
  eq('… opened after the answer: left alone, said', [await go(w.id), patches(), says.splice(0).join().includes('je teď otevřený')], [false, [], true]);
  openNow = false;
  drive.intercept = null;
  // Another window has it open (#749): before the question, during it, after the answer – and closed again
  const key = `drive:${w.id}`;
  const ELSEWHERE = 'Projekt „Film“ je teď otevřený v jiném okně, proto se do koše nepřesunul.';
  answer = () => true;
  out();
  await there.acquire(key);
  eq('… open in another window: not even asked, said', [await go(w.id), patches(), out()], [false, [], [[], [ELSEWHERE]]]);
  there.release(key);
  await wait(5);
  answer = () => there.acquire(key);
  eq('… opened there while it was asked: left alone, said', [await go(w.id), patches(), out()], [false, [], [[trashAsk('Film', true)], [ELSEWHERE]]]);
  there.release(key);
  await wait(5);
  answer = () => {
    drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && void there.acquire(key), undefined);
    return true;
  };
  eq('… opened there after the answer: left alone, said', [await go(w.id), patches(), out()], [false, [], [[trashAsk('Film', true)], [ELSEWHERE]]]);
  drive.intercept = null;
  there.release(key);
  await wait(5);
  locks = new ProjectLocks({ request: () => new Promise(() => {}), query: () => Promise.reject(new Error('no')) }, bus.client('odd'));
  const unknown = [await go(w.id), patches(), out()];
  locks = here;
  eq('… the other windows can’t be asked: left alone, that is said', unknown, [false, [], [[], ['Nepodařilo se ověřit, jestli projekt „Film“ neupravuje jiné okno, proto se do koše nepřesunul. Zkuste to znovu.']]]);
  // The folder refused, opened there meanwhile: the file is not sent either
  answer = () => {
    drive.intercept = (m, u) => (m === 'PATCH' && u.pathname.endsWith(`/${w.dir.id}`) ? (void there.acquire(key), refusal(403, 'insufficientFilePermissions')) : undefined);
    return true;
  };
  const refusedThere = [await go(w.id), patches(), out()];
  eq('… opened there as Drive refused the folder: the file stays, said', refusedThere, [false, [w.dir.id], [[trashAsk('Film', true)], [ELSEWHERE]]]);
  drive.intercept = null;
  there.release(key);
  await wait(5);
  drive.log.length = 0;
  // Opened in this window just as the other windows answer the last time
  let times = 0;
  answer = () => true;
  asked = () => void (++times === 3 && (openNow = true));
  eq('… opened here while the other windows are asked: left alone, said', [await go(w.id), patches(), says.splice(0).join().includes('je teď otevřený, proto'), times], [false, [], true, 3]);
  asks.length = 0;
  asked = () => {};
  openNow = false;
  // … another account just then
  answer = () => {
    drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && signIn('u2'), undefined);
    return true;
  };
  eq('… another account after the answer: nothing is sent', [await go(w.id), patches(), says.splice(0).join().includes('změnil účet')], [false, [], true]);
  signIn('u1');
  drive.intercept = (m, u) => (m === 'GET' && u.pathname === '/drive/v3/files' && signIn('u2'), undefined);
  drive.log.length = 0;
  await D.renameDriveProject(w.id, 'Nový');
  eq('renamed, another account before the folder: the folder is left', [patches(), w.dir.name], [[w.id], 'Film']);
  signIn('u1');
  // Drive doesn't answer in time: what is known is said
  answer = () => true;
  drive.intercept = (m) => (m === 'PATCH' ? new Promise<Response>(() => undefined) : undefined);
  eq('… no answer to the move: it may be there', [await go(w.id), says.splice(0).join().includes('už v koši být může')], [false, true]);
  drive.intercept = (m) => {
    if (m !== 'PATCH') return undefined;
    w.dir.trashed = true;
    throw new TypeError('Failed to fetch');
  };
  eq('… the connection lost after it was sent: the same', [await go(w.id), says.splice(0).join().includes('už v koši být může')], [false, true]);
  w.dir.trashed = false;
  const no = (reason: string) => new Response(JSON.stringify({ error: { message: reason, errors: [{ reason }] } }), { status: 403 });
  drive.intercept = (m) => (m === 'PATCH' ? no('rateLimitExceeded') : undefined);
  eq('… refused: said so, nothing about the trash', [await go(w.id), says.splice(0).join().startsWith('Projekt se nepodařilo přesunout do koše.')], [false, true]);
  drive.intercept = (m) => (m === 'PATCH' ? new Response('{}', { status: 503 }) : undefined);
  eq('… Drive failed after it was sent: it may be there', [await go(w.id), says.splice(0).join().includes('už v koši být může')], [false, true]);
  // The sign-in ran out while it was asked: nothing was sent, and that is what is said
  drive.intercept = null;
  w.dir.appProperties = {};
  drive.log.length = 0;
  answer = () => (localStorage.setItem('aidraft.google.tokens', JSON.stringify({ access: 'old', exp: Date.now() - 1000, uid: 'u1' })), true);
  const signedOut = await go(w.id);
  const told = says.splice(0).join();
  eq('… the sign-in ran out: nothing sent, to sign in again', [signedOut, patches(), told.includes('znovu přihlásit'), told.includes('být může')], [false, [], true, false]);
  signIn('u1');
  answer = () => true;
  w.dir.appProperties = { aidraft: 'projectFolder' };
  // The folder refused while the project was opened: its file isn't sent there either
  drive.intercept = (m) => (m === 'PATCH' ? ((openNow = true), no('insufficientFilePermissions')) : undefined);
  drive.log.length = 0;
  eq('… opened while the folder was being moved: the file is left', [await go(w.id), patches(), says.splice(0).join().includes('je teď otevřený')], [false, [w.dir.id], true]);
  openNow = false;
  // A project being opened counts as open
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const opens = store.openDrive(w.id, '', undefined, () => {}, undefined, async () => (await held, false)).catch(() => undefined);
  for (let i = 0; i < 200 && !store.isOpening(`drive:${w.id}`); i++) await wait(5);
  const during = store.isOpening(`drive:${w.id}`);
  release();
  await opens;
  eq('a project being opened is known', [during, store.isOpening(`drive:${w.id}`)], [true, false]);
  drive.intercept = () => new Promise<Response>(() => undefined);
  eq('… no answer before the question: it stayed', [await go(w.id), says.splice(0).join().includes('zůstal, kde byl')], [false, true]);
  drive.intercept = null;
  drive.log.length = 0;
  answer = () => (signIn('u2'), true);
  says.length = 0;
  eq('… another account signed in meanwhile: nothing is sent', [await go(w.id), patches(), says.splice(0).join().includes('změnil účet')], [false, [], true]);
  signIn('u1');
  asks.length = 0;
  drive.files.delete(w.id);
  answer = () => true;
  eq('… it fails: said why, nothing asked', [await go(w.id), asks.length, says.join().startsWith('Projekt se nepodařilo přesunout do koše.\n')], [false, 0, true]);
}

// ------------------------------------------------------------------ 6. how the app uses it
{
  const m = readProjectFile('src/main.ts').replace(/\r\n/g, '\n');
  eq('main.ts: the news both ways, before the others', [/setNews\(\(what\) => \{\n {2}if \(takeTrashNews\(what\)\) return;/.test(m), m.includes('onTrashNews((what) => projectLocks.news(what));')], [true, true]);
  eq('main.ts: drawn when the title is, when it changes and with another account', [/trashBar\?\.render\(\);[^\n]*\n {2}cloud\.titleCheck\(\)/.test(m), m.includes('onTrashChange(() => trashBar?.render());'), m.includes('onAccountChange(() => trashBar?.render());')], [true, true, true]);
  eq('main.ts: „Uložit jako…“ on the web makes a project on Drive (a download would leave this one in the trash)', m.includes("saveAs: () => void cmdSaveAs(isTauri() ? 'local' : 'drive'),"), true);
  eq('main.ts: what went to the trash waits for a shown project', [/function sprintSayPending\(\) \{[^}]*sentToTrash\.show\(\);/.test(m), m.includes("covered: () => sprintStarting || document.body.classList.contains('hub-open'),")], [true, true]);
  eq('main.ts: Projekty use it with the real Drive', m.includes('folder: () => driveTrashFolder(f.id),') && m.includes('trash: (folder, may) => trashDriveProject(f.id, folder, may),') && m.includes('isOpen: () => store.locKey === loc || store.isOpening(loc),\n    openElsewhere: () => projectLocks.askElsewhere(loc),'), true);
  eq('main.ts: Projekty wait for the end of the other windows', /backups: \(\) => \{\n[^\n]*\n {4}void backups\.watchWindows\(\(\) => hub\.backupsChanged\(\)\);\n {4}return backups\.list\(\);/.test(m) && m.includes("began: () => projectLocks.news('backup'),"), true);
}
await db.delete();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
