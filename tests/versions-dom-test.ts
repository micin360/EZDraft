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
const { VersionsDialog, summaryText, versionLabel } = await import('../src/versionsview');
const { addVersion, deleteVersion, listVersions, nameVersion, readVersion } = await import('../src/local/versions');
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
/** A slow read (a big project): resolves when the test says so. */
let gate: Promise<void> | null = null;
let confirms: boolean[] = [];
let confirmText = '';
/** Versions said to have a copy on Google Drive. */
const onDriveKeys = new Set<string>();
const jumped: string[] = [];
const restored: { title: string; content: string }[] = [];
const dlg = new VersionsDialog({
  proj: () => PROJ,
  list: (proj) => listVersions(null, proj),
  blocks: () => current as never,
  saveNamed: (name) => addVersion({ proj: PROJ, title: 'Film', name, kind: 'named', reason: 'manual', content: json(current), stats, owner: null }),
  importFile: async () => '',
  read: async (key) => {
    if (gate) await gate;
    return readVersion(key, null);
  },
  restore: async (v, content) => {
    restored.push({ title: v.title, content });
    return null;
  },
  rename: (v, name) => nameVersion(v.key, v.updatedAt, name, null),
  remove: (v) => deleteVersion(v.key, v.updatedAt, null),
  onDrive: async (v) => onDriveKeys.has(v.key),
  goTo: (id) => jumped.push(id),
  prompt: async () => prompts.shift() ?? null,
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
eq('detail actions', $$('.ver-actions button').map((b) => b.textContent), ['Porovnat s aktuálním', 'Obnovit jako nový projekt', 'Stáhnout', 'Ponechat…', 'Smazat…']);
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
onDriveKeys.add((await listVersions(null, PROJ)).find((v) => v.name.includes('Jinde'))?.key ?? '');
$$('.ver-item').find((b) => b.textContent?.includes('Jinde'))!.click();
confirms = [false];
btn('Smazat…')!.click();
await settle(30);
eq('a version sent to Drive: the confirmation says its copy there stays', confirmText.includes('Její kopie na Google Disku (složka „AIDraft – verze projektů“) zůstane.'), true);
$$('.ver-item').find((b) => b.textContent?.includes('Jinde'))!.click();
confirms = [true];
btn('Smazat…')!.click();
await settle(30);
eq('confirmed: deleted', [$$('.ver-item').length, status()], [1, 'Verze je smazaná.']);


eq('label of an unnamed named version', versionLabel({ name: '', kind: 'named' }), 'Verze bez názvu');
await db.docs.clear();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
