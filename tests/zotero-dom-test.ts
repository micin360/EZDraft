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
const { anotherProject } = await import('../src/projectturn');
const { OTHER_PROJECT } = await import('../src/askdelete');
const { ZoteroError } = await import('../src/zotero');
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
/** Zotero not reachable (the fake answers as offline). */
let down = false;
/** Holds the items' answer until released (an import in progress). */
let gate: Promise<void> | null = null;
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
  if (down) throw new ZoteroError('offline');
  sent.push({ source, path });
  // The web store's key decides what the fake account allows (as Zotero would).
  const key = (await secretStore().has('zotero')) ? current : '';
  if (path === '/keys/current') return key === WRITE_KEY ? ok({ userID: 4242, access: { user: { library: true, write: true } } }) : ok({ userID: 4242, access: { user: { library: true }, groups: { '7': { library: true } } } });
  if (path === '/users/4242/groups') return ok([{ id: 7, version: 1, data: { id: 7, name: 'Tým' } }]);
  if (path === '/users/4242/collections') return ok([{ key: 'COLL0001', version: 1, meta: { numItems: 2 }, data: { key: 'COLL0001', name: 'Film <b>noir</b>', parentCollection: false } }]);
  if (path === '/users/4242/items/top' || path === '/users/4242/collections/COLL0001/items/top') return ok(ITEMS, { total: ITEMS.length });
  if (path === '/users/4242/items') {
    if (gate) await gate;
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
eq('… the key is nowhere in the page (no field\'s value, no text)', [document.documentElement.outerHTML.includes(FAKE_KEY), [...document.querySelectorAll('input')].some((x) => x.value.includes(FAKE_KEY)), (document.body.textContent ?? '').includes(FAKE_KEY)], [false, false, false]);
{
  // Enter again while a check runs: no second check, the field emptied.
  const before = sent.filter((x) => x.path === '/keys/current').length;
  current = FAKE_KEY;
  input.value = FAKE_KEY;
  saveBtn.click();
  input.value = WRITE_KEY;
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await settle(60);
  eq('… Enter during a check: one check only, the field emptied', [sent.filter((x) => x.path === '/keys/current').length - before, input.value, await secretStore().has('zotero')], [1, '', true]);
}
{
  // A key that can't be checked now (offline) isn't kept – it might be one that can write.
  down = true;
  await save(FAKE_KEY);
  eq('a key not checked (offline): told, not kept', [/neuložil/.test(statusText()), await secretStore().has('zotero'), input.value], [true, false, '']);
  down = false;
  await save(FAKE_KEY);
}
eq('… nor in the device storage', Object.keys(localStorage).some((k) => (localStorage.getItem(k) ?? '').includes(FAKE_KEY)) || [...Array(localStorage.length).keys()].some((i) => (localStorage.getItem(localStorage.key(i)!) ?? '').includes(FAKE_KEY)), false);
const local = secEl.querySelector<HTMLInputElement>('.zt-local input')!;
eq('the hint: the words of Zotero 11 (#589)', secEl.textContent?.includes('Úpravy → Nastavení → Pokročilé → Různé → Povolit ostatním aplikacím v tomto počítači komunikovat s Zotero'), true);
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
eq('imported: the source with its link, the dialog closed, the summary told', [r.refs.map((x) => [x.title, x.zotero?.lib, x.zotero?.key, x.zotero?.ver]), dlg.isConnected, said.at(-1)], [[['Dějiny filmu', 'u', 'BOOK0001', 5]], false, 'Ze Zotera: přidán 1 zdroj. Celý import vrátíte jedním Zpět (Ctrl+Z).']);
eq('… nothing of the account in the project', JSON.stringify(p).includes('4242'), false);
view.run('undo');
eq('… one Zpět takes it back', researchOf(p).refs.length, 0);
view.run('redo');

pick('Aktualizovat ze Zotera');
await settle(80);
eq('update: nothing new told', said.at(-1), 'Ze Zotera není nic nového.');
ITEMS[0] = item('BOOK0001', 7, 'Dějiny filmu II');
pick('Aktualizovat ze Zotera');
await settle(80);
eq('update: a newer item updates its source, told', [researchOf(p).refs.map((x) => x.title), said.at(-1)], [['Dějiny filmu II'], 'Ze Zotera: aktualizován 1 zdroj. Celou aktualizaci vrátíte jedním Zpět (Ctrl+Z).']);
view.run('undo');
eq('… one Zpět takes the update back', researchOf(p).refs.map((x) => [x.title, x.zotero?.ver]), [['Dějiny filmu', 5]]);
view.run('redo');

// An import in progress: the choice can't change under it; the sources come from the library chosen.
pick('Import ze Zotera');
await settle(80);
{
  const d = document.querySelector<HTMLDialogElement>('.zt-dialog')!;
  const boxes = [...d.querySelectorAll<HTMLInputElement>('.zt-item input')];
  boxes[1].click();
  let release!: () => void;
  gate = new Promise<void>((res) => (release = res));
  d.querySelector<HTMLButtonElement>('.dlg-actions .primary')!.click();
  await settle(20);
  eq('import in progress: library, collections and items locked', [d.querySelector<HTMLSelectElement>('.zt-lib')!.disabled, [...d.querySelectorAll<HTMLButtonElement>('.zt-coll-btn')].every((b) => b.disabled), [...d.querySelectorAll<HTMLInputElement>('.zt-item input')].every((b) => b.disabled)], [true, true, true]);
  release();
  gate = null;
  await settle(80);
  eq('… then imported from the library chosen', researchOf(p).refs.map((x) => [x.zotero?.lib, x.zotero?.key]), [['u', 'BOOK0001'], ['u', 'BOOK0002']]);
}

// #775: another project opened while Zotero is being read – nothing goes into it, said in the dialog.
for (const update of [false, true]) {
  pick(update ? 'Aktualizovat ze Zotera' : 'Import ze Zotera');
  let release!: () => void;
  const held = new Promise<void>((res) => (release = res));
  ITEMS[0] = item('BOOK0001', update ? 31 : 30, 'Dějiny jinak');
  if (update) gate = held;
  await settle(80);
  const d = document.querySelector<HTMLDialogElement>('.zt-dialog')!;
  if (!update) {
    gate = held;
    d.querySelector<HTMLInputElement>('.zt-item input')!.click();
    d.querySelector<HTMLButtonElement>('.dlg-actions .primary')!.click();
    await settle(20);
  }
  const was = JSON.stringify(researchOf(p).refs);
  anotherProject();
  release();
  gate = null;
  await settle(80);
  eq(`#775 ${update ? 'an update' : 'an import'}: another project meanwhile – nothing written, said`, [JSON.stringify(researchOf(p).refs) === was, d.querySelector('.zt-status')?.textContent], [true, OTHER_PROJECT]);
  d.close();
  ITEMS[0] = item('BOOK0001', 7, 'Dějiny filmu II');
}

// The key got write access on zotero.org meanwhile: found at the next import, taken out at once.
current = WRITE_KEY;
pick('Import ze Zotera');
await settle(80);
{
  const d = document.querySelector<HTMLDialogElement>('.zt-dialog');
  eq('a key found able to write at an import: told, taken out of the device', [/jen pro čtení/.test(d?.querySelector('.zt-status')?.textContent ?? ''), await secretStore().has('zotero')], [true, false]);
  d?.close();
}
current = FAKE_KEY;
await save(FAKE_KEY);
eq('requests went only to the fake Zotero\'s account source', [...new Set(sent.map((s) => s.source))], ['web']);

// The local program (#589): the whole source and its highlight; what a limit left out is told by both actions.
{
  await secretStore().remove('zotero');
  local.click();
  let tooBig = true;
  const BOOK = { ...item('BOOK0009', 9, 'Místní kniha'), meta: { numChildren: 1 }, csljson: JSON.stringify([{ type: 'book', title: 'Místní kniha', publisher: 'Vymyšlené' }]) };
  const ATT = { key: 'ATTA0009', version: 9, meta: { numChildren: 0 }, data: { key: 'ATTA0009', itemType: 'attachment', parentItem: 'BOOK0009' } };
  const ANN = { key: 'ANNO0009', version: 9, data: { key: 'ANNO0009', itemType: 'annotation', parentItem: 'ATTA0009', annotationText: 'Místní citát', annotationPageLabel: '3' } };
  setZoteroTransport(async (_source, path, q) => {
    const m = new Map(q);
    if (path === '/users/0/items/top') return ok([BOOK], { total: 1 });
    if (path === '/users/0/items/BOOK0009/children') return ok([ATT], { total: 1 });
    if (path === '/users/0/items' && m.has('itemType')) {
      if (tooBig && m.get('start') === '0') throw new ZoteroError('too-big');
      return ok(m.get('start') === '10' || !tooBig ? [ANN] : [], { total: 11 });
    }
    if (path === '/users/0/items') return ok(m.get('itemKey')?.includes('BOOK0009') ? [BOOK] : [], { version: 9 });
    return ok([]);
  });
  pick('Import ze Zotera');
  await settle(80);
  const d = document.querySelector<HTMLDialogElement>('.zt-dialog')!;
  d.querySelector<HTMLInputElement>('.zt-item input')!.click();
  d.querySelector<HTMLButtonElement>('.dlg-actions .primary')!.click();
  await settle(80);
  const got = researchOf(p).refs.find((x) => x.zotero?.key === 'BOOK0009');
  eq('the local program: the whole source, its highlight', [got?.type, got?.publisher, researchOf(p).notes.filter((n) => n.ref === got?.id).map((n) => [n.quote, n.page])], ['book', 'Vymyšlené', [['Místní citát', '3']]]);
  eq('… highlights left out are told', /některá se nenačetla/.test(said.at(-1) ?? ''), true);
  pick('Aktualizovat ze Zotera');
  await settle(80);
  eq('… by an update too', /některá se nenačetla/.test(said.at(-1) ?? '') && said.at(-1)!.startsWith('Ze Zotera není nic nového.'), true);
  tooBig = false;
  pick('Aktualizovat ze Zotera');
  await settle(80);
  eq('… nothing left out: nothing told', said.at(-1)?.includes('nenačetla'), false);
  local.click();
}
await secretStore().set('zotero', FAKE_KEY);

ro = true;
eq('read-only: import and update disabled', menu().slice(0, 2).map((b) => b.disabled), [true, true]);

await secretStore().remove('zotero');
setZoteroTransport(null);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
