// The dialog „Verze projektu“ in a DOM (#176, D-121): the list of this project / all projects, saving a
// named version (name cleaned, D-120), the comparison by scenes with a jump to the editor, restoring,
// naming an automatic version, deleting confirmed, messages of a stale row. The real VersionsDialog over
// the real IndexedDB store (fake-indexeddb) with a fake host for the app's parts.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
import { win } from './dom-setup';
// fake-indexeddb installs itself on the (happy-dom) window, Dexie looks on globalThis: there too
// (in memory, gone with the process).
const fake = win as unknown as { indexedDB?: IDBFactory; IDBKeyRange?: typeof IDBKeyRange };
Object.assign(globalThis, { indexedDB: globalThis.indexedDB ?? fake.indexedDB, IDBKeyRange: globalThis.IDBKeyRange ?? fake.IDBKeyRange });
// happy-dom has no showModal on dialogs in every version: a plain open flag is enough here.
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { VersionsDialog, summaryText, versionLabel, WHY } = await import('../src/versionsview');
const { addVersion, deleteVersion, listVersions, nameVersion, readVersionOrWhy } = await import('../src/local/versions');
const { db } = await import('../src/local/db');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

type B = { id: string; type: 'scene' | 'action' | 'character' | 'dialogue'; text: string };
const older: B[] = [
  { id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
  { id: 'a1', type: 'action', text: 'Petr vaří.' },
  { id: 's2', type: 'scene', text: 'EXT. ZAHRADA - NOC' },
  { id: 'a2', type: 'action', text: 'Tma.' },
];
let current: B[] = [
  { id: 's1', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
  { id: 'a1', type: 'action', text: 'Petr vaří polévku.' },
  { id: 's2', type: 'scene', text: 'EXT. ZAHRADA - NOC' },
];
const PROJ = 'local:C:/film.aidraft.json';
const json = (blocks: B[]) => JSON.stringify({ format: 'aidraft', blocks });
const stats = { pages: 1, scenes: 2, words: 4 };

let prompts: (string | null)[] = [];
/** The confirm button's word of each prompt asked (title → ok). */
const promptOk: string[] = [];
/** A slow read (a big project): resolves when the test says so. */
let gate: Promise<void> | null = null;
let confirms: boolean[] = [];
let confirmText = '';
// The Drive part (#184): the project shown, its copies, its listing on Drive (or why not), reads of it.
type Item = import('../src/cloud/driveversions').DriveVersionItem;
type Listing = import('../src/cloud/driveversions').DriveListing;
type Copy = import('../src/local/versions').DriveCopy;
let projNow = PROJ;
let copies = new Map<string, Copy>();
let listing: Listing | string = { files: [], used: 0 };
let listGate: Promise<void> | null = null;
let driveRead: { text: string; verified: boolean } | string = 'nic';
let online = true;
const trashed: string[] = [];
const retried: string[] = [];
const removed: (string | undefined)[] = [];
const jumped: string[] = [];
const restored: { title: string; content: string }[] = [];
const dlg = new VersionsDialog({
  proj: () => projNow,
  list: (proj) => listVersions(null, proj),
  title: () => 'Film',
  driveApplies: (proj) => proj.startsWith('drive:'),
  copies: async () => copies,
  driveList: async () => {
    const l = listing;
    if (listGate) await listGate;
    return l;
  },
  readDrive: async () => driveRead,
  trashDrive: async (f) => {
    trashed.push(f.fileId);
    return null;
  },
  retry: async (v, gone) => {
    retried.push(gone ? `gone:${v.key}` : v.key);
    return true;
  },
  online: () => online,
  blocks: () => current as never,
  saveNamed: (name) => addVersion({ proj: PROJ, title: 'Film', name, kind: 'named', reason: 'manual', content: json(current), stats, owner: null }),
  importFile: async () => '',
  read: async (key) => {
    if (gate) await gate;
    return readVersionOrWhy(key, null);
  },
  restore: async (v, content) => {
    restored.push({ title: v.title, content });
    return null;
  },
  rename: (v, name) => nameVersion(v.key, v.updatedAt, name, null),
  remove: (v, drive) => {
    removed.push(drive?.fileId);
    return deleteVersion(v.key, v.updatedAt, null);
  },
  goTo: (id) => jumped.push(id),
  prompt: async (title, _label, _value, ok) => {
    promptOk.push(`${title} → ${ok}`);
    return prompts.shift() ?? null;
  },
  confirm: async (m) => {
    confirmText = m;
    return confirms.shift() ?? false;
  },
});

const $ = <T extends Element = HTMLElement>(sel: string) => dlg.el.querySelector<T>(sel as never) as unknown as T;
const $$ = (sel: string) => [...dlg.el.querySelectorAll<HTMLElement>(sel)];
const btn = (text: string) => $$('button').find((b) => b.textContent === text) as HTMLButtonElement | undefined;
// The status without the isolates around names (D-120).
const status = () => $('.ver-status').textContent?.replace(/[\u2068\u2069]/g, '');

// ---- empty
await dlg.open();
eq('opens as a modal dialog', dlg.el.open, true);
eq('empty list says how to start', $('.ver-list').textContent?.includes('zatím nemá žádné verze'), true);

// ---- an automatic version (older) + another project's version
await addVersion({ proj: PROJ, title: 'Film', name: '', kind: 'auto', reason: 'open', content: json(older), stats, owner: null }, Date.now() - 60_000);
await addVersion({ proj: 'local:C:/jiny.aidraft.json', title: 'Jiný', name: '', kind: 'auto', reason: 'hourly', content: json(older), stats, owner: null }, Date.now() - 30_000);
await dlg.open();
eq('this project only', $$('.ver-item').length, 1);
eq('automatic version label', $$('.ver-name')[0].textContent, 'Automatická verze');
const scope = $<HTMLSelectElement>('select');
scope.value = 'all';
scope.dispatchEvent(new Event('change'));
await settle(20);
eq('all projects on the device', $$('.ver-item').length, 2);
scope.value = 'this';
scope.dispatchEvent(new Event('change'));
await settle(20);

// ---- select, compare, jump
$$('.ver-item')[0].click();
await settle();
eq('selected is pressed', $$('.ver-item')[0].getAttribute('aria-pressed'), 'true');
// The actions are a shared list (D-138): these ones, in this order, nothing else checked by count.
const actionsIn = (want: string[]) => $$('.ver-actions button').map((b) => b.textContent ?? '').filter((t) => want.includes(t));
const localActions = ['Porovnat s aktuálním', 'Obnovit jako nový projekt', 'Stáhnout', 'Ponechat…', 'Smazat…'];
eq('detail actions', [actionsIn(localActions), actionsIn(['Přesunout do koše…'])], [localActions, []]);
btn('Porovnat s aktuálním')!.click();
await settle(30);
eq('summary in the status', status(), 'Od této verze: změněno 1, smazáno 1 · scén se změnou: 2.');
eq('scenes listed', $$('.ver-scene-head').map((h) => h.textContent), ['INT. KUCHYŇ - DEN', 'EXT. ZAHRADA - NOC']);
eq('inserted word marked', $$('.ver-text ins').map((e) => [...e.childNodes].filter((n) => !(n as HTMLElement).classList?.contains('ver-sr')).map((n) => n.textContent).join('')), [' polévku']);
eq('a screen reader hears what was added', $$('.ver-text ins .ver-sr').map((e) => e.textContent), [' [přidáno: ', '] ']);
eq('deleted element struck through', $$('.ver-change.del .ver-text').map((e) => e.textContent), ['Tma.']);
($$('.ver-scene-head')[1] as HTMLButtonElement).click();
eq('a scene heading jumps to the editor and closes', [jumped, dlg.el.open], [['s2'], false]);

// ---- save a named version: the name is cleaned (D-120)
await dlg.open();
prompts = ['  Druhý\u200B draft\n '];
btn('Uložit verzi…')!.click();
await settle(50);
eq('named version listed first and selected', [$$('.ver-name')[0].textContent, $$('.ver-item')[0].getAttribute('aria-pressed')], ['Druhý draft', 'true']);
eq('said', status(), 'Verze „Druhý draft“ je uložená v tomto zařízení.');
prompts = ['   '];
btn('Uložit verzi…')!.click();
await settle(30);
eq('an empty name: nothing saved', [status(), $$('.ver-item').length], ['Verze potřebuje název.', 2]);
prompts = [null];
btn('Uložit verzi…')!.click();
await settle(30);
eq('cancelled: nothing saved', $$('.ver-item').length, 2);
$$('.ver-item')[0].click();
btn('Porovnat s aktuálním')!.click();
await settle(30);
eq('the version just saved: the same script', [status(), summaryText({ scenes: [], added: 0, deleted: 0, changed: 0, moved: 0, rough: false })], ['Scénář je stejný jako v této verzi.', 'Scénář je stejný jako v této verzi.']);

// ---- restore
btn('Obnovit jako nový projekt')!.click();
await settle(30);
eq('restore gets the version content and closes', [restored.length, restored[0]?.title, dlg.el.open], [1, 'Film', false]);

// ---- a version whose row is cut short is damaged, not deleted (#659)
{
  await dlg.open();
  const it = $$('.ver-item')[0];
  it.click();
  const key = it.dataset.key!;
  const row = (await db.docs.get(key))!;
  const said = async (what: string) => {
    btn(what)!.click();
    await settle(30);
    return status();
  };
  const all = async () => [await said('Porovnat s aktuálním'), await said('Obnovit jako nový projekt'), await said('Stáhnout')];
  const before = restored.length;
  const damaged = 'Verze je v zařízení poškozená nebo neúplná, a tak ji nejde přečíst. Zkuste jinou verzi nebo zálohu.';
  await db.docs.put({ key, content: '{"blocks":[{"id', updatedAt: row.updatedAt });
  eq('#659 cut short: said as damaged – compared, restored, downloaded', [await all(), restored.length, dlg.el.open], [[damaged, damaged, damaged], before, true]);
  await db.docs.delete(key);
  const gone = 'Verzi se nepodařilo přečíst – možná ji mezitím smazalo jiné okno.';
  eq('#659 its row gone: as before', [await all(), restored.length], [[gone, gone, gone], before]);
  await db.docs.put(row);
  const table = db.docs as unknown as { get?: unknown };
  table.get = () => Promise.reject(new Error('storage'));
  const failed = await readVersionOrWhy(key, null).catch(() => 'thrown');
  delete table.get;
  eq('#659 a storage error: read as gone, never thrown', failed, 'gone');
  dlg.el.close();
}

// ---- keep (name) an automatic version
await dlg.open();
const autoIdx = $$('.ver-name').findIndex((n) => n.textContent === 'Automatická verze');
$$('.ver-item')[autoIdx].click();
prompts = ['První nápad'];
btn('Ponechat…')!.click();
await settle(30);
eq('named now', [$$('.ver-name').map((n) => n.textContent).includes('První nápad'), status()], [true, 'Verze se jmenuje „První nápad“ a nebude se mazat automaticky.']);

// ---- a stale row: renamed in another window meanwhile
const list = await listVersions(null, PROJ);
const target = list.find((v) => v.name === 'První nápad')!;
$$('.ver-item').find((b) => b.dataset.key === target.key)!.click();
await nameVersion(target.key, target.updatedAt, 'Jinde', null);
prompts = ['Nové'];
btn('Přejmenovat…')!.click();
await settle(30);
eq('the confirm button names the action (not always „Přejmenovat“)', promptOk, ['Uložit verzi → Uložit', 'Uložit verzi → Uložit', 'Uložit verzi → Uložit', 'Ponechat verzi → Ponechat', 'Přejmenovat verzi → Přejmenovat']);
eq('stale: told, list reloaded', [status()?.startsWith('Verze se mezitím změnila'), $$('.ver-name').map((n) => n.textContent).includes('Jinde')], [true, true]);

// ---- a slow comparison is not shown under another version chosen meanwhile
{
  await dlg.open();
  let open!: () => void;
  gate = new Promise<void>((r) => (open = r));
  $$('.ver-item')[0].click();
  btn('Porovnat s aktuálním')!.click();
  await settle();
  $$('.ver-item')[1].click();
  await settle();
  open();
  gate = null;
  await settle(30);
  eq('the late result is dropped', [$$('.ver-scene').length, $('.ver-detail h3').textContent], [0, $$('.ver-name')[1].textContent]);
  eq('… and not said either', status()?.startsWith('Od této verze') || status()?.startsWith('Scénář je stejný'), false);
}

// ---- delete: confirmed only
const jinde = $$('.ver-item').find((b) => b.textContent?.includes('Jinde'))!;
jinde.click();
confirms = [false];
btn('Smazat…')!.click();
await settle(30);
eq('not confirmed: kept', $$('.ver-item').length, 2);
eq('the confirmation names the version', confirmText.includes('Jinde'), true);
eq('… no Drive copy: nothing said about Drive', confirmText.includes('Google Disku'), false);
$$('.ver-item').find((b) => b.textContent?.includes('Jinde'))!.click();
confirms = [true];
btn('Smazat…')!.click();
await settle(30);
eq('confirmed: deleted', [$$('.ver-item').length, status(), removed], [1, 'Verze je smazaná v tomto zařízení.', [undefined]]);
eq('a project not on the account\'s Drive: no places said, no room shown', [$$('.ver-src').length, ($('.ver-quota') as HTMLElement).hidden], [0, true]);

// ---- a project on the account's Drive (#184 part 2): one list with where each version is
{
  const DP = 'drive:P1';
  projNow = DP;
  await db.docs.clear();
  const T = Date.now();
  const add = async (name: string, at: number, kind: 'named' | 'auto' = 'named') => {
    const r = await addVersion({ proj: DP, title: 'Film', name, kind, reason: 'manual', content: json(kind === 'auto' ? current : older), stats, owner: null }, at);
    return r.kind === 'added' ? r.key : '';
  };
  const kBoth = await add('Na obou', T - 5000);
  const kWait = await add('Čeká', T - 4000);
  const kFull = await add('Plný Disk', T - 3000);
  const kAuto = await add('', T - 2000, 'auto');
  const kGone = await add('Smazaná na Disku', T - 1000);
  const copy = (state: Copy['state'], more: Partial<Copy> = {}): Copy => ({ state, proj: DP, owner: 'u1', kind: 'named', at: T, day: '', fp: '', ...more });
  copies = new Map([
    [kBoth, copy('sent', { fileId: 'F1' })],
    [kWait, copy('pending')],
    [kFull, copy('full', { why: 'full' })],
    [kAuto, copy('local', { kind: 'auto', why: 'not-own' })],
    [kGone, copy('sent', { fileId: 'GONE' })],
  ]);
  const vid = (k: string) => k.slice(k.lastIndexOf(':') + 1);
  const file = (fileId: string, v: string, name: string, at: number, inFolder = true): Item => ({ fileId, vid: v, name, kind: 'named', at, size: 2048, stats: { pages: 3, scenes: 4, words: 500 }, inFolder });
  listing = { files: [file('F1', vid(kBoth), 'Na obou', T - 5000), file('F2', 'aa-bb', 'Jen tam', T - 500), file('F3', 'cc-dd', 'Přesunutá', T - 100, false)], used: 30 * 1024 * 1024 };
  // The listing loads after the device's versions are shown
  let openList!: () => void;
  listGate = new Promise<void>((r) => (openList = r));
  await dlg.open();
  await settle(10);
  eq('while Drive loads: the device\'s versions shown, the loading said', [$$('.ver-item').length, $('.ver-load')?.textContent], [5, 'Načítám verze z Google Disku…']);
  openList();
  listGate = null;
  await settle(30);
  const label = (name: string) => $$('.ver-item').find((b) => b.querySelector('.ver-name')?.textContent === name)?.querySelector('.ver-src')?.textContent;
  eq('places: both, waiting, only here! (named, full), only here (auto), only on Drive', [label('Na obou'), label('Čeká'), label('Plný Disk'), label('Automatická verze'), label('Jen tam'), label('Přesunutá')], ['Zařízení i Disk', 'Čeká na odeslání', 'Jen v zařízení!', 'Jen v zařízení', 'Jen na Disku', 'Jen na Disku']);
  eq('… a named one sent but gone from Drive: only here!', label('Smazaná na Disku'), 'Jen v zařízení!');
  eq('one list, newest first (Drive-only ones among them)', $$('.ver-name').map((n) => n.textContent), ['Přesunutá', 'Jen tam', 'Smazaná na Disku', 'Automatická verze', 'Plný Disk', 'Čeká', 'Na obou']);
  eq('the room on Drive', [$('.ver-line')?.textContent, ($('.ver-quota') as HTMLElement).hidden, !!$('.ver-quota .ver-warn'), ($('.ver-bar span') as HTMLElement).style.width], ['Verze na Disku: 30,0 MB z 200 MB', false, false, '15%']);
  // Why it stays here, and asking again
  $$('.ver-item').find((b) => b.textContent?.includes('Plný Disk'))!.click();
  await settle();
  eq('why it stays on the device', $('.ver-source')?.textContent?.includes(WHY.full), true);
  btn('Zkusit znovu odeslat')!.click();
  await settle(30);
  eq('asked again', [retried, status()], [[kFull], 'Verze se znovu odešle na Google Disk.']);
  $$('.ver-item').find((b) => b.textContent?.includes('Automatická verze'))!.click();
  await settle();
  eq('not the account\'s project: why, never asked again', [$('.ver-source')?.textContent?.includes(WHY['not-own']), !!btn('Zkusit znovu odeslat')], [true, false]);
  $$('.ver-item').find((b) => b.textContent?.includes('Smazaná na Disku'))!.click();
  await settle();
  eq('sent but gone from Drive: said', $('.ver-source')?.textContent?.includes(WHY['drive-gone']), true);
  btn('Zkusit znovu odeslat')!.click();
  await settle(30);
  eq('… sent anew on asking', retried[1], `gone:${kGone}`);
  // A version only on Drive: read from there, checked
  $$('.ver-item').find((b) => b.textContent?.includes('Jen tam'))!.click();
  await settle();
  const driveActions = ['Porovnat s aktuálním', 'Obnovit jako nový projekt', 'Stáhnout', 'Přesunout do koše…'];
  eq('only on Drive: its actions (trash, never deleted)', [actionsIn(driveActions), actionsIn(['Ponechat…', 'Smazat…'])], [driveActions, []]);
  driveRead = { text: json(older), verified: false };
  btn('Porovnat s aktuálním')!.click();
  await settle(30);
  eq('not what was sent: never compared, only „as it is“ offered with a warning', [$$('.ver-scene').length, !!$('.ver-asis'), !!btn('Stáhnout tak, jak je')], [0, true, true]);
  btn('Obnovit jako nový projekt')!.click();
  await settle(30);
  eq('… nor restored', restored.length, 1);
  driveRead = { text: json(older), verified: true };
  btn('Porovnat s aktuálním')!.click();
  await settle(30);
  eq('checked: compared', status(), 'Od této verze: změněno 1, smazáno 1 · scén se změnou: 2.');
  online = false;
  btn('Porovnat s aktuálním')!.click();
  await settle(30);
  eq('offline: said', status(), 'Verze je jen na Google Disku – připojte se k internetu.');
  online = true;
  driveRead = 'Verze na Google Disku už není (je v koši nebo smazaná).';
  btn('Porovnat s aktuálním')!.click();
  await settle(30);
  eq('gone meanwhile: said', status(), 'Verze na Google Disku už není (je v koši nebo smazaná).');
  driveRead = { text: json(older), verified: true };
  btn('Obnovit jako nový projekt')!.click();
  await settle(30);
  eq('restored from Drive: as a new project with the project\'s name (never saved on the device)', [restored.length, restored[1]?.title, restored[1]?.content === json(older), dlg.el.open], [2, 'Film', true, false]);
  await dlg.open();
  await settle(30);
  $$('.ver-item').find((b) => b.textContent?.includes('Jen tam'))!.click();
  confirms = [true];
  btn('Přesunout do koše…')!.click();
  await settle(30);
  eq('to the Drive trash: confirmed, done, said', [trashed, status()], [['F2'], 'Verze je v koši na Google Disku.']);
  $$('.ver-item').find((b) => b.textContent?.includes('Přesunutá'))!.click();
  await settle();
  eq('moved out of the versions folder: read only (no trash)', [$('.ver-source')?.textContent?.includes('jen ke čtení'), !!btn('Přesunout do koše…')], [true, false]);
  // Deleting a version with a copy on Drive: where (on the device only preselected; the copy only online)
  $$('.ver-item').find((b) => b.textContent?.includes('Na obou'))!.click();
  btn('Smazat…')!.click();
  await settle(10);
  const radios = () => $$('.ver-choose input[type="radio"]') as HTMLInputElement[];
  eq('the choice: on the device only (chosen), the copy too', [radios().map((r) => [r.value, r.checked, r.disabled]), !!$('.ver-choose')], [[['device', true, false], ['both', false, false]], true]);
  btn('Zrušit')!.click();
  await settle(30);
  eq('cancelled: nothing deleted, the choice gone', [removed.length, !!$('.ver-choose')], [1, false]);
  online = false;
  btn('Smazat…')!.click();
  await settle(10);
  eq('offline: the copy on Drive cannot be chosen', radios().map((r) => r.disabled), [false, true]);
  btn('Zrušit')!.click();
  await settle(30);
  online = true;
  btn('Smazat…')!.click();
  await settle(10);
  radios()[1].checked = true;
  btn('Smazat')!.click();
  await settle(50);
  eq('the copy too: its Drive file given to the host, deleted, said', [removed[1], status()], ['F1', 'Verze je smazaná v zařízení a její kopie je v koši na Google Disku.']);
  // Not read now: the device's versions only, said; nearly full: warned
  listing = 'Verze na Google Disku teď nejde načíst – zařízení není připojené k internetu.';
  await dlg.open();
  await settle(30);
  eq('Drive not readable: said, the device\'s versions listed', [$('.ver-load')?.textContent?.startsWith('Verze na Google Disku teď nejde načíst'), $$('.ver-item').length], [true, 4]);
  listing = { files: [], used: 190 * 1024 * 1024 };
  dlg.refresh();
  await settle(30);
  eq('nearly full: warned', [!!$('.ver-quota .ver-warn'), $('.ver-bar')?.classList.contains('warn')], [true, true]);
  // An answer of an earlier load (another account signed in meanwhile) is never shown
  let slow!: () => void;
  listing = { files: [file('OLD', 'ee-ff', 'Cizí účet', T)], used: 0 };
  listGate = new Promise<void>((r) => (slow = r));
  dlg.refresh();
  await settle(5);
  listGate = null;
  listing = { files: [], used: 0 };
  dlg.refresh();
  await settle(30);
  slow();
  await settle(30);
  eq('a late answer of an earlier load: dropped', $$('.ver-name').map((n) => n.textContent).includes('Cizí účet'), false);
  projNow = PROJ;
}


eq('label of an unnamed named version', versionLabel({ name: '', kind: 'named' }), 'Verze bez názvu');
await db.docs.clear();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
