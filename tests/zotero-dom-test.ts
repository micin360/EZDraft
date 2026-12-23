// Zotero in the UI (#285, D-193) against a fake Zotero (no network, a made-up key): Nastavení → Zotero (a key
// of a wrong shape, one that can write refused and not kept, a read-only one checked and kept, the field
// always emptied, „Odpojit“), the Rešerše menu „Zotero ▾“, the import dialog (libraries, collections, items
// as text only, the choice, one step of Zpět), the update and read-only.
import { settle } from './dom-setup';
const { ResearchView } = await import('../src/researchview');
const { zoteroSettingsSection, setZoteroTransport } = await import('../src/zoteroview');
const { secretStore } = await import('../src/secrets');
const { getSetting } = await import('../src/settings');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { researchOf } = await import('../src/research');
const { closeContextMenu } = await import('../src/contextmenu');
type Project = import('../src/types').Project;
type ZoteroReply = import('../src/zotero').ZoteroReply;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const FAKE_KEY = 'AbCdEfGhIjKlMnOpQrStUv12';
const WRITE_KEY = 'WrItEkEyWrItEkEyWrItEk12';
let current = '';
const sent: { source: string; path: string }[] = [];
const ok = (v: unknown, extra: Partial<ZoteroReply> = {}): ZoteroReply => ({ status: 200, body: typeof v === 'string' ? v : JSON.stringify(v), ...extra });
const item = (key: string, version: number, title: string) => ({
  key,
  version,
  meta: { numChildren: 0, creatorSummary: 'Novák', parsedDate: '2020' },
  data: { key, version, itemType: 'book', title },
  csljson: { id: `4242/${key}`, type: 'book', title, author: [{ family: 'Novák', given: 'Jan' }], issued: { 'date-parts': [[2020]] } },
});
const ITEMS = [item('BOOK0001', 5, 'Dějiny filmu'), item('BOOK0002', 6, '<img src=x onerror="alert(1)">Střih')];
setZoteroTransport(async (source, path, q) => {
  sent.push({ source, path });
  // The web store's key decides what the fake account allows (as Zotero would).
  const key = (await secretStore().has('zotero')) ? current : '';
  if (path === '/keys/current') return key === WRITE_KEY ? ok({ userID: 4242, access: { user: { library: true, write: true } } }) : ok({ userID: 4242, access: { user: { library: true }, groups: { '7': { library: true } } } });
  if (path === '/users/4242/groups') return ok([{ id: 7, version: 1, data: { id: 7, name: 'Tým' } }]);
  if (path === '/users/4242/collections') return ok([{ key: 'COLL0001', version: 1, meta: { numItems: 2 }, data: { key: 'COLL0001', name: 'Film <b>noir</b>', parentCollection: false } }]);
  if (path === '/users/4242/items/top' || path === '/users/4242/collections/COLL0001/items/top') return ok(ITEMS, { total: ITEMS.length });
  if (path === '/users/4242/items') {
    const keys = new Map(q).get('itemKey')?.split(',') ?? [];
    return ok(ITEMS.filter((x) => keys.includes(x.key)), { version: 6 });
  }
  return { status: 404, body: '' };
});

// ---------------------------------------------------------------- Nastavení → Zotero
const sec = zoteroSettingsSection();
const secEl = sec.build();
document.body.append(secEl);
sec.refresh?.();
await settle(30);
const input = secEl.querySelector<HTMLInputElement>('.zt-key-input')!;
const saveBtn = [...secEl.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Uložit a ověřit')!;
const offBtn = [...secEl.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Odpojit')!;
const statusText = () => secEl.querySelector('[role="status"]')!.textContent ?? '';
const save = async (v: string) => {
  current = v;
  input.value = v;
  saveBtn.click();
  await settle(60);
};
eq('the key field: hidden text, no autocomplete; not connected yet', [input.type, input.autocomplete, secEl.querySelector('.zt-state')!.textContent, offBtn.hidden], ['password', 'off', 'Klíč ze zotero.org není vložený.', true]);
await save('short');
eq('a key of a wrong shape: told, not stored, the field emptied', [/24 písmen/.test(statusText()), await secretStore().has('zotero'), input.value], [true, false, '']);
await save(WRITE_KEY);
eq('a key that can write: refused and taken out again (D-193)', [/jen pro čtení/.test(statusText()), await secretStore().has('zotero'), input.value], [true, false, '']);
await save(FAKE_KEY);
eq('a read-only key: checked, kept (this page only), the field emptied', [statusText(), await secretStore().has('zotero'), input.value, offBtn.hidden], ['Připojeno (jen čtení): vaše knihovna a 1 skupinová knihovna.', true, '', false]);
eq('… the key is nowhere in the page', document.documentElement.outerHTML.includes(FAKE_KEY), false);
eq('… nor in the device storage', Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? '').includes(FAKE_KEY)) || [...Array(localStorage.length).keys()].some((i) => (localStorage.getItem(localStorage.key(i)!) ?? '').includes(FAKE_KEY)), false);
const local = secEl.querySelector<HTMLInputElement>('.zt-local input')!;
local.click();
eq('the local program: off by default, a device setting', [getSetting('zoteroLocal'), local.checked], ['on', true]);
local.click();

// ---------------------------------------------------------------- Rešerše → Zotero ▾
const p: Project = newProject([{ id: 'a1', type: 'action', text: 'x' }]);
let ro = false;
const said: string[] = [];
const root = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, root);
const view = new ResearchView(
  root,
  { project: () => p, scenes: () => getScenes(p.blocks, p.sceneLock), change: () => undefined, readOnly: () => ro, skipped: () => undefined, say: (t) => said.push(t), openScene: () => undefined, openEntity: () => undefined, openCite: () => undefined },
  bar,
);
view.setVisible(true);
const menu = () => {
  // The menu button toggles: an open menu closed first.
  closeContextMenu();
  bar.querySelector<HTMLButtonElement>('.rs-zotero')!.click();
  return [...document.querySelectorAll<HTMLButtonElement>('.ctx-menu .ctx-item')];
};
const pick = (label: string) => {
  const items = menu();
  const b = items.find((x) => x.textContent?.startsWith(label));
  b?.click();
  return b;
};
eq('the menu: import, update, the connection', menu().map((b) => b.textContent?.replace(/\s+$/, '')), ['Import ze Zotera…', 'Aktualizovat ze Zotera', 'Připojení k Zoteru (Nastavení)…']);

pick('Import ze Zotera');
await settle(80);
const dlg = document.querySelector<HTMLDialogElement>('.zt-dialog')!;
eq('the dialog: open, libraries (own + group), collections, items', [!!dlg?.open, [...dlg.querySelectorAll<HTMLOptionElement>('.zt-lib option')].map((o) => o.textContent), [...dlg.querySelectorAll('.zt-coll-btn')].map((b) => b.textContent)], [true, ['Moje knihovna', 'Tým'], ['Celá knihovna', 'Film <b>noir</b>']]);
eq('… a collection\'s name as text (no element from it)', dlg.querySelectorAll('.zt-colls b').length, 0);
eq('… items as text only (no element from Zotero\'s text)', [[...dlg.querySelectorAll('.zt-item-title')].map((x) => x.textContent), dlg.querySelectorAll('.zt-items img').length], [['Dějiny filmu', '<img src=x onerror="alert(1)">Střih'], 0]);
const okBtn = dlg.querySelector<HTMLButtonElement>('.dlg-actions .primary')!;
eq('… nothing ticked: no import', [okBtn.disabled, okBtn.textContent], [true, 'Importovat']);
dlg.querySelector<HTMLInputElement>('.zt-item input')!.click();
eq('… one ticked', [okBtn.disabled, okBtn.textContent], [false, 'Importovat (1)']);
okBtn.click();
await settle(80);
const r = researchOf(p);
eq('imported: the source with its link, the dialog closed, the summary told', [r.refs.map((x) => [x.title, x.zotero?.lib, x.zotero?.key, x.zotero?.ver]), dlg.isConnected, said.at(-1)], [[['Dějiny filmu', 'u', 'BOOK0001', 5]], false, 'Ze Zotera: přidáno 1 zdroj. Celý import vrátíte jedním Zpět (Ctrl+Z).']);
eq('… nothing of the account in the project', JSON.stringify(p).includes('4242'), false);
view.run('undo');
eq('… one Zpět takes it back', researchOf(p).refs.length, 0);
view.run('redo');

pick('Aktualizovat ze Zotera');
await settle(80);
eq('update: nothing new told', said.at(-1), 'Ze Zotera není nic nového.');
eq('requests went only to the fake Zotero\'s account source', [...new Set(sent.map((s) => s.source))], ['web']);

ro = true;
eq('read-only: import and update disabled', menu().slice(0, 2).map((b) => b.disabled), [true, true]);

await secretStore().remove('zotero');
setZoteroTransport(null);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
