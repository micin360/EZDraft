// The conflict panel in a DOM (#125, D-108): a project copy kept on this device (download in two
// steps, open), an image's previews (enlarge with aria-pressed), discarding a kept image version
// (confirmed, the focus kept in place), a deleted record taken back („Vrátit“). The real ConflictPanel
// with a fake host. The app's modules are imported after the DOM is installed (never reordered before it).
import { focused, holdLongTimers, settle } from './dom-setup';
import { resolveObjectURL } from 'node:buffer';
import type { ConflictPanelHost, DevicePanelHost } from '../src/conflictview';
import type { DeleteResult, DeviceCopy } from '../src/local/devicecopies';
import type { MergeConflict } from '../src/types';
const { ConflictPanel, UNDO_DELETE_MS } = await import('../src/conflictview');
const { ANCHOR_MS } = await import('../src/fileio');
const { newProject } = await import('../src/types');
const { overwrittenConflict, OVERWRITTEN_WHERE } = await import('../src/conflicts');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG2 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
const AT = '2026-12-01T10:00:00.000Z';
const timers = holdLongTimers(5000);

const copyRec: MergeConflict = { id: 'mcCopy', state: 'open', kind: 'copy', copy: { file: 'Film (konflikt)', src: 'drive' }, at: AT };
const imgRec: MergeConflict = { id: 'mcImg', state: 'resolved', kind: 'image', place: { col: 'beats', item: 'k1', field: 'image' }, kept: PNG, onDevice: true, at: AT, res: { how: 'kept' } };
const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
p.mergeConflicts = [copyRec, imgRec];

const row = (over: Partial<DeviceCopy>): DeviceCopy => ({ kind: 'project', title: 'Film', at: Date.parse(AT), size: 2048, owners: null, key: 'k', updatedAt: 1, ...over });
let rows = new Map<string, DeviceCopy[]>([
  ['mcCopy', [row({ kind: 'project', key: 'ccopy:~:local:abc', rec: 'mcCopy' })]],
  ['mcImg', [row({ kind: 'image', key: 'cimg:mcImg:h1', rec: 'mcImg', size: 70 })]],
]);
const calls: string[] = [];
const contents: Record<string, string> = { 'ccopy:~:local:abc': '{"blocks":[]}', 'cimg:mcImg:h1': PNG2 };
let confirmAnswer = true;
const device: DevicePanelHost = {
  copies: async (ids) => {
    calls.push(`copies ${ids.join(',')}`);
    return new Map([...rows].filter(([k]) => ids.includes(k)));
  },
  read: async (key) => contents[key] ?? null,
  remove: async (key, at): Promise<DeleteResult> => {
    calls.push(`remove ${key} ${at}`);
    rows = new Map([...rows].map(([k, v]) => [k, v.filter((d) => d.key !== key)]));
    return 'deleted';
  },
  openCopy: async (key) => {
    calls.push(`open ${key}`);
    return null;
  },
  useOther: async () => null,
};
let whileAsked: (() => void) | null = null;
const panelEl = document.createElement('aside');
document.body.append(panelEl);
const host: ConflictPanelHost = {
  panel: panelEl,
  project: () => p,
  goTo: () => undefined,
  resolve: () => null,
  removeMarker: () => null,
  bulk: (ids, action) => {
    calls.push(`bulk ${action} ${ids.join(',')}`);
    if (action === 'delete') p.mergeConflicts = p.mergeConflicts!.filter((c) => !ids.includes(c.id));
    return { done: ids.length, failed: 0 };
  },
  confirm: async (m) => {
    calls.push(`confirm ${m.slice(0, 30)}`);
    whileAsked?.();
    return confirmAnswer;
  },
  showPanel: () => undefined,
  count: () => undefined,
  readOnly: () => false,
  device,
};

const panel = new ConflictPanel(host);
panel.open(true, 'all');
await settle();
const item = (id: string) => panelEl.querySelector<HTMLElement>(`li[data-id="${id}"]`)!;
const buttons = (el: Element) => [...el.querySelectorAll<HTMLElement>('button, a')].map((b) => b.textContent!.trim());

// ---- the project copy's card
{
  const li = item('mcCopy');
  eq('copy: kept in this browser, said in the card', li.querySelector('.cf-note')?.textContent, 'Kopie je uložená v tomto prohlížeči (ne jako soubor). Stáhněte si ji, nebo ji otevřete.');
  eq('copy: the place button (kind, place)', [li.querySelector('.cf-go .cf-kind')?.textContent, li.querySelector('.cf-go .cf-place')?.textContent], ['Kopie', 'Konfliktní kopie projektu „Film (konflikt)“']);
  eq('copy: its actions (open record: mark resolved; device: download, open)', buttons(li).slice(1), ['Označit jako vyřešené', 'Stáhnout kopii', 'Otevřít kopii']);
  const dl = [...li.querySelectorAll<HTMLButtonElement>('.cf-device button')];
  eq('copy: the device buttons name their place', dl.map((b) => b.getAttribute('aria-label')), ['Stáhnout kopii – Konfliktní kopie projektu „Film (konflikt)“', 'Otevřít kopii – Konfliktní kopie projektu „Film (konflikt)“']);
  dl[1].click();
  await settle();
  eq('copy: „Otevřít kopii“ asks the host for that row', calls.filter((c) => c.startsWith('open')), ['open ccopy:~:local:abc']);

  // Download in two steps: the button becomes a link „Uložit soubor“ (focused), said in the card.
  dl[0].click();
  await settle();
  const a = li.querySelector<HTMLAnchorElement>('.cf-device a');
  eq('download step 1: the button replaced by a link to the file', [!!a, li.querySelector('.cf-device button')?.textContent, a?.getAttribute('download'), a?.textContent], [true, 'Otevřít kopii', 'Film.aidraft.json', 'Uložit soubor (13 B)']);
  eq('… the file is the kept copy', await resolveObjectURL(a!.href)?.text(), '{"blocks":[]}');
  eq('… the link has the focus', focused().startsWith('a.btn "Uložit soubor'), true);
  eq('… said in the card (role status)', [li.querySelector('.cf-dev-msg')?.textContent, li.querySelector('.cf-dev-msg')?.getAttribute('role')], ['Soubor je připravený. Klikněte na Uložit soubor.', 'status']);
  eq('… the link expires after ANCHOR_MS (a held timer)', timers.held().includes(ANCHOR_MS), true);
  timers.runHeld();
  const back = li.querySelector<HTMLButtonElement>('.cf-device button');
  eq('expired: the button is back, focused, said', [li.querySelector('.cf-device a'), back?.textContent, focused(), li.querySelector('.cf-dev-msg')?.textContent], [null, 'Stáhnout kopii', 'button.btn "Stáhnout kopii"', 'Odkaz na soubor vypršel – připravte ho znovu tlačítkem Stáhnout.']);
}

// ---- an image's previews: enlarged on a click, aria-pressed says so
{
  const li = item('mcImg');
  const zooms = [...li.querySelectorAll<HTMLButtonElement>('.cf-zoom')];
  eq('image: the other version (kept on this device) has a preview (mine: the card is gone)', [zooms.length, li.querySelector('.cf-mine .cf-img-missing')?.textContent], [1, '(kartička už v projektu není)']);
  const z = zooms[0];
  eq('zoom: not pressed, labelled with the action and the image', [z.getAttribute('aria-pressed'), z.getAttribute('aria-label')], ['false', 'Zvětšit: Druhá verze obrázku – Místo už v projektu není']);
  z.click();
  eq('zoom click: enlarged, aria-pressed true', [z.getAttribute('aria-pressed'), z.closest('figure')!.classList.contains('cf-img-big')], ['true', true]);
  z.click();
  eq('zoom again: back, aria-pressed false', [z.getAttribute('aria-pressed'), z.closest('figure')!.classList.contains('cf-img-big')], ['false', false]);
}

// ---- discarding the kept image version: confirmed, then the focus stays at the record
{
  const li = item('mcImg');
  const x = li.querySelector<HTMLButtonElement>('.cf-discard')!;
  eq('discard: offered once resolved, with the size', x.textContent, 'Zahodit uloženou druhou verzi (70 B)');
  confirmAnswer = false;
  x.click();
  await settle();
  eq('discard cancelled: nothing removed', calls.filter((c) => c.startsWith('remove')), []);
  confirmAnswer = true;
  x.focus();
  x.click();
  await settle();
  eq('discard confirmed: only the version shown (its updatedAt)', calls.filter((c) => c.startsWith('remove')), ['remove cimg:mcImg:h1 1']);
  eq('… said in the panel’s live region', panelEl.querySelector('.cf-live')?.textContent, 'Uložený obrázek zahozen, uvolněno 70 B.');
  const after = item('mcImg');
  eq('… the record stays, without its device actions', [!!after, after.querySelector('.cf-discard'), after.querySelector('.cf-device')], [true, null, null]);
  eq('… the focus kept on the same record', after.contains(document.activeElement), true);
}

// ---- deleting a resolved record: 6 s to take it back; „Vrátit“ cancels the deletion for good
{
  const del = () => item('mcImg').querySelector<HTMLButtonElement>('.cf-actions:not(.cf-device) button')!;
  eq('the resolved record offers „Smazat záznam“', del().textContent, 'Smazat záznam');
  del().click();
  await settle();
  const undo = panelEl.querySelector<HTMLButtonElement>('li.cf-undo button');
  eq('deleted: the record hidden, „Vrátit“ on top, nothing deleted yet', [!!panelEl.querySelector('li[data-id="mcImg"]'), undo?.textContent, calls.filter((c) => c.startsWith('bulk'))], [false, 'Vrátit', []]);
  eq('… done after UNDO_DELETE_MS (a held timer)', timers.held().filter((ms) => ms === UNDO_DELETE_MS).length, 1);
  undo!.click();
  eq('Vrátit: the record back, focused, said', [item('mcImg')?.contains(document.activeElement), panelEl.querySelector('.cf-live')?.textContent], [true, 'Smazání vráceno.']);
  eq('… its timer cancelled (none held)', timers.held().filter((ms) => ms === UNDO_DELETE_MS).length, 0);
  timers.runHeld();
  eq('… nothing deleted even when the time would be up', [calls.filter((c) => c.startsWith('bulk')), !!item('mcImg')], [[], true]);
  // Not taken back: deleted when the time is up.
  del().click();
  await settle();
  timers.runHeld();
  eq('not taken back: deleted when the time is up', [calls.filter((c) => c.startsWith('bulk')), panelEl.querySelector('li[data-id="mcImg"]'), panelEl.querySelector('li.cf-undo')], [['bulk delete mcImg'], null, null]);
}

// ---- an OPEN image conflict: its kept version may be the only one – downloadable, never discardable
{
  const openRec: MergeConflict = { id: 'mcOpen', state: 'open', kind: 'image', place: { col: 'beats', item: 'k2', field: 'image' }, kept: PNG, onDevice: true, at: AT };
  const p2 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p2.mergeConflicts = [openRec];
  rows.set('mcOpen', [row({ kind: 'image', key: 'cimg:mcOpen:h2', rec: 'mcOpen', size: 70 })]);
  contents['cimg:mcOpen:h2'] = PNG2;
  for (const ro of [false, true]) {
    const el = document.createElement('aside');
    document.body.append(el);
    new ConflictPanel({ ...host, panel: el, project: () => p2, readOnly: () => ro }).open(true, 'all');
    await settle();
    const dev = el.querySelector('li[data-id="mcOpen"] .cf-device');
    eq(`open conflict${ro ? ', read-only' : ''}: the kept version downloadable, no „Zahodit“`, [[...(dev?.querySelectorAll('button') ?? [])].map((b) => b.textContent), el.querySelector('.cf-discard')], [['Stáhnout druhou verzi'], null]);
    el.remove();
  }
}

// ---- an edit of an item a collaborator deleted (#571, D-199): its text and what happened, only „mark resolved“
{
  const p3 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p3.mergeConflicts = [
    { id: 'mcDel', state: 'open', kind: 'deleted', place: { col: 'sdays', item: 'd4', field: 'notes' }, kept: 'Natáčecí den „Hrad“ · poznámky', other: 'Vzít deštník', at: AT },
    { id: 'mcDelLong', state: 'open', kind: 'deleted', place: { col: 'beats', item: 'k9', field: 'text' }, kept: 'Kartička · text', cut: true, at: AT },
    { id: 'mcPara', state: 'open', kind: 'deleted', place: { col: 'blocks', item: 'a9', field: 'text' }, kept: 'Akce ve scéně „INT. BYT - DEN“ · text', other: 'Jde pomalu k oknu.', at: AT },
    { id: 'mcOver', state: 'open', kind: 'value', place: { col: 'blocks', item: 's1', field: 'text' }, kept: 'INT. BYT - DEN', other: 'INT. DŮM - NOC', at: AT },
  ];
  const el = document.createElement('aside');
  document.body.append(el);
  new ConflictPanel({ ...host, panel: el, project: () => p3 }).open(true, 'all');
  await settle();
  const li = el.querySelector<HTMLElement>('li[data-id="mcDel"]')!;
  eq('deleted item: kind and place', [li.querySelector('.cf-kind')?.textContent, li.querySelector('.cf-place')?.textContent], ['Smazaná položka', 'Natáčecí den „Hrad“ · poznámky']);
  eq('deleted item: the text of the edit alone', [...li.querySelectorAll('dt, dd')].map((x) => x.textContent), ['Text úpravy', 'Vzít deštník']);
  eq('deleted item: said that the text is only here', li.querySelector('.cf-note')?.textContent?.includes('zůstal jen tady'), true);
  eq('deleted item: nothing to choose, only mark resolved', buttons(li).slice(1), ['Označit jako vyřešené']);
  eq('deleted item, a text too long: said', el.querySelector('li[data-id="mcDelLong"] dd')?.textContent, '(příliš dlouhé pro seznam)');
  // A paragraph of the script (#577, D-200): deleted, or written over whole.
  const para = el.querySelector<HTMLElement>('li[data-id="mcPara"]')!;
  eq('deleted paragraph: kind, place, text', [para.querySelector('.cf-kind')?.textContent, para.querySelector('.cf-place')?.textContent, para.querySelector('dd')?.textContent], ['Smazaná položka', 'Akce ve scéně „INT. BYT - DEN“ · text', 'Jde pomalu k oknu.']);
  eq('deleted paragraph: only mark resolved', buttons(para).slice(1), ['Označit jako vyřešené']);
  const over = el.querySelector<HTMLElement>('li[data-id="mcOver"]')!;
  eq('paragraph written over: both texts, either can be chosen', [[...over.querySelectorAll('dd')].map((x) => x.textContent), buttons(over).slice(1)], [['INT. BYT - DEN', 'INT. DŮM - NOC'], ['Ponechat moji', 'Použít druhou']]);
  el.remove();
}

// ---- a plot line set on a heading the other version joined (#618): in words, with the line it was on
{
  const p4 = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }]);
  p4.beatBoard.lanes[0] = { ...p4.beatBoard.lanes[0], id: 'a', name: 'Pomsta' };
  p4.mergeConflicts = [
    { id: 'mcLine', state: 'open', kind: 'deleted', place: { col: 'blocks', item: 'x', field: 'color' }, kept: 'Hlavička scény „EXT. ULICE“ · dějová linka', other: 'a', at: AT },
    { id: 'mcOld', state: 'open', kind: 'value', place: { col: 'blocks', item: 'y', field: 'color' }, kept: '', other: 'a', at: AT },
    { id: 'mcHere', state: 'open', kind: 'value', place: { col: 'blocks', item: 's1', field: 'color' }, kept: '', other: 'a', at: AT },
  ];
  const el = document.createElement('aside');
  document.body.append(el);
  new ConflictPanel({ ...host, panel: el, project: () => p4 }).open(true, 'all');
  await settle();
  const at = (id: string) => el.querySelector<HTMLElement>(`li[data-id="${id}"]`)!;
  const said = (id: string) => [at(id).querySelector('.cf-kind')?.textContent, at(id).querySelector('.cf-place')?.textContent, ...[...at(id).querySelectorAll('dt, dd')].map((x) => x.textContent)];
  eq('#618: the line and the plot line by name', said('mcLine'), ['Hodnota', 'Hlavička scény „EXT. ULICE“ · dějová linka', 'Nepřenesená změna', 'Dějová linka: Pomsta']);
  eq('#618: what happened, only „mark resolved“', [at('mcLine').querySelector('.cf-note')?.textContent?.includes('spojen s jiným'), buttons(at('mcLine')).slice(1)], [true, ['Označit jako vyřešené']]);
  eq('#618: a record of an earlier version – the plot line by name', said('mcOld').slice(2), ['Moje verze', '(smazáno)', 'Druhá verze', 'Dějová linka: Pomsta']);
  eq('#618: a scene in the script – none and the other one', said('mcHere'), ['Hodnota', 'Scéna 1 · Hlavička scény · dějová linka', 'Moje verze', 'Dějová linka: žádná', 'Druhá verze', 'Dějová linka: Pomsta']);
  el.remove();
}

// ---- a save overwritten on Google Drive (#641, D-230): no copy exists, the card says where the text is
{
  const over = overwrittenConflict('soubor', 'AAAAAAAA', 'Film');
  p.mergeConflicts = [over];
  panel.open(true, 'all');
  await settle();
  const li = item(over.id);
  const notes = [...li.querySelectorAll('.cf-note')].map((n) => n.textContent);
  eq('overwritten save: its kind and where the text is, never said to be a copy', [li.querySelector('.cf-kind')?.textContent, notes], ['Uložení', [OVERWRITTEN_WHERE]]);
  eq('… can be marked resolved', buttons(li).slice(1), ['Označit jako vyřešené']);
}

// ---- neither version is in the paragraph any more (#728): the one kept at the merge is there to be copied
{
  p.mergeConflicts = [{ id: 'mcWas', state: 'open', kind: 'value', place: { col: 'blocks', item: 's1', field: 'text' }, kept: 'INT. SKLEP - DEN', other: 'INT. DŮM - NOC', at: AT }];
  panel.open(true, 'all');
  await settle();
  const li = item('mcWas');
  const now = p.blocks.find((b) => b.id === 's1')!.text;
  eq('kept version gone from its place: shown under its own name', [...li.querySelectorAll('dt, dd')].map((x) => x.textContent), ['Moje verze', now, 'Druhá verze', 'INT. DŮM - NOC', 'Dřív tu bylo', 'INT. SKLEP - DEN']);
  eq('… only what the buttons say can be done', buttons(li).slice(1), ['Ponechat moji']);
}

// ---- #767: loaded again while a question is open: the same project goes on, another one does not
{
  const bulk = () => (panel as unknown as { bulkResolve(ids: string[], a: 'keep'): Promise<void> }).bulkResolve(['mcNone'], 'keep');
  const answerWas = confirmAnswer;
  confirmAnswer = true;
  const n = () => calls.filter((c) => c === 'bulk keep mcNone').length;
  whileAsked = () => panel.discardPending(true);
  await bulk();
  const same = n();
  whileAsked = () => panel.discardPending();
  await bulk();
  eq('#767 the panel’s question: done in the same project loaded again, not in another', [same, n()], [1, 1]);
  const { OTHER_PROJECT } = await import('../src/askdelete');
  const notices: string[] = [];
  host.notice = (t) => void notices.push(t);
  await bulk();
  const saidBulk = notices.splice(0).includes(OTHER_PROJECT);
  const live = () => notices.includes(OTHER_PROJECT);
  await (panel as unknown as { askDelete(ids: string[]): Promise<void> }).askDelete(['mcNone']);
  eq('#775 … and it is said where it is seen; a deletion of records too', [saidBulk, live(), calls.some((c) => c.startsWith('bulk delete mcNone'))], [true, true, false]);
  delete host.notice;
  whileAsked = null;
  confirmAnswer = answerWas;
  calls.length = 0;
  await settle();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
