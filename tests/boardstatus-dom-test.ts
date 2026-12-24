// The Beat Board in a project without statuses (#348, D-174, owner's variant b 2026-12-22): the menus offer
// „Přidat navržené stavy“ (a step of the editor's history, said) – never a suggested status to pick; the pick
// comes after it (a step of the canvas' history). Two actions, each one Zpět; the real BeatBoard and WorkApp.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BeatBoard } = await import('../src/beatboard');
const { SUGGESTED_HAD, WorkApp } = await import('../src/workapp');
const { statusItems } = await import('../src/workmenus');
const { newProject } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { addStatus, boardMark, ensureWork, workOf } = await import('../src/work');
const { cardKey } = await import('../src/workdata');
type MenuItem = import('../src/contextmenu').MenuItem;
type StepSide = import('../src/editor').StepSide;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p = newProject();
delete p.work;
const side: StepSide[] = []; // the editor's history: its side steps
const notices: string[] = [];
let board!: InstanceType<typeof BeatBoard>;
const app = new WorkApp({
  project: () => p,
  scenes: () => [],
  readOnly: () => null,
  uid: () => null,
  peers: () => [],
  recordSide: (s) => side.push(s),
  undo: () => side.pop()?.undo(),
  redo: () => {},
  changed: () => board.workChanged(),
  notice: (t) => notices.push(t),
  prompt: () => Promise.resolve(null),
  locKey: () => null,
  openScene: () => {},
  openCard: () => {},
});
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, workUi: () => app.ui }, bar);
const data = p.beatBoard;
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 6 });
const B = newBeat(data, 'lane2', 10, { title: 'Zrada', length: 5 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const d = () => board['data'] as typeof data;
const mark = () => boardMark(d(), cardKey(A.id));
const names = () => workOf(p).statuses.map((s) => s.name);
const statusMenu = () => (board['tagMenus']([A.id]) as MenuItem[]).find((m) => m.label === 'Stav')!.submenu!;
const labels = (items: MenuItem[]) => items.filter((i) => !i.separator).map((i) => i.label.replace(/^✓ /, ''));
const SUG = 'Přidat navržené stavy (Rozpracováno, K revizi, Hotovo)';

// The card's menu: one item adds the suggested statuses, none of them is offered to pick yet.
eq('card menu „Stav“ without statuses: the item to add them, no suggestion to pick', labels(statusMenu()), [SUG, 'Bez stavu', 'Upravit stavy…']);
const both = (board['tagMenus']([A.id, B.id]) as MenuItem[]).find((m) => m.label === 'Stav')!;
eq('… the same for two selected cards', [both.disabled, labels(both.submenu!)], [false, [SUG, 'Bez stavu', 'Upravit stavy…']]);

// The locked canvas (D-090): the card's menu as the inspector – no „Přiřadit“ / „Stav“ menu, only why; nothing
// added (not even the suggested statuses, which are the project's, not the canvas').
const opened = statusMenu(); // a card's menu opened before the canvas gets locked
board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
await settle();
const lockedItems = (board['tagMenus']([A.id, B.id]) as MenuItem[]).filter((m) => m.label === 'Přiřadit' || m.label === 'Stav');
eq('locked: the card menu\'s „Přiřadit“ and „Stav“ open no menu', lockedItems.map((m) => [m.label, !!m.submenu, typeof m.action]), [['Přiřadit', false, 'function'], ['Stav', false, 'function']]);
lockedItems[1].action!();
await settle();
eq('… „Stav“ says why, adds nothing, no step', [(board['notice'] as HTMLElement).textContent?.includes('Plátno je zatím zamčené'), names(), side.length, mark()], [true, [], 0, undefined]);
board['select']({ kind: 'beat', id: A.id });
await settle();
host.querySelector<HTMLButtonElement>('.bb-work-sec [data-tag-key="wk-status"]')!.click();
await settle();
eq('… the inspector\'s „Stav ▾“ the same: no menu, nothing added', [document.querySelector('.ctx-menu'), names(), side.length], [null, [], 0]);
const lockNotice = () => (board['notice'] as HTMLElement).textContent ?? '';
// #598: the bar with the reason is only on the canvas.
{
  const said = () => {
    board['lockedAt'] = 0;
    board['lockedAttempt']();
    return lockNotice();
  };
  const title = () => host.querySelector<HTMLElement>('.bb-work-sec [data-tag-key="wk-status"]')?.title.split('\n')[1];
  const away = 'Plátno je zatím zamčené – proč a co s tím, najdete v zobrazení Plátno.';
  const there = 'Plátno je zatím zamčené – podrobnosti v pruhu nahoře.';
  eq('… on the timeline: where to go (no bar there)', [board['mode'], said(), title()], ['timeline', away, away]);
  board['setMode']('acts');
  await settle();
  eq('… in the acts too', [said(), title()], [away, away]);
  board.setReadOnly(true);
  await settle();
  eq('… read-only: nothing about the canvas (no bar there either)', title(), undefined);
  board.setReadOnly(false);
  board['setMode']('canvas');
  await settle();
  eq('… on the canvas: the bar above, shown', [said(), title(), host.querySelector<HTMLElement>('.cv-lock')!.hidden], [there, there, false]);
  board['setMode']('timeline');
  await settle();
}
board['lockedAt'] = 0; // said at most once per 4 s
(board['notice'] as HTMLElement).textContent = '';
lockedItems[0].action!();
eq('… „Přiřadit“ says why too, nothing written', [lockNotice().includes('Plátno je zatím zamčené'), mark()], [true, undefined]);
board['lockedAt'] = 0;
(board['notice'] as HTMLElement).textContent = '';
opened.find((i) => i.label === SUG)!.action!();
await settle();
eq('… a menu opened before the lock: „Přidat navržené stavy“ refused, said, nothing added', [lockNotice().includes('Plátno je zatím zamčené'), names(), side.length], [true, [], 0]);
board.setReadOnly(true);
eq('locked and read-only: „Přiřadit“ / „Stav“ off (read-only first)', (board['tagMenus']([A.id]) as MenuItem[]).filter((m) => m.label === 'Přiřadit' || m.label === 'Stav').map((m) => [m.label, !!m.disabled, !!m.submenu]), [['Přiřadit', true, false], ['Stav', true, false]]);
board.setReadOnly(false);
board.setCanvasLock(null);
await settle();
eq('unlocked: the card menu again', labels((board['tagMenus']([A.id]) as MenuItem[]).find((m) => m.label === 'Stav')!.submenu!), [SUG, 'Bez stavu', 'Upravit stavy…']);

// The inspector's „Stav ▾“: the same menu, a real menu of the page (keyboard, screen reader).
board['select']({ kind: 'beat', id: A.id });
await settle();
const statBtn = () => host.querySelector<HTMLButtonElement>('.bb-work-sec [data-tag-key="wk-status"]')!;
statBtn().focus();
statBtn().click();
await settle();
const menuEl = () => document.querySelector<HTMLElement>('.ctx-menu');
const items = () => [...menuEl()!.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
const add = items().find((b) => b.textContent === SUG);
eq('inspector: a menu button, its menu named by it, the item a menu item', [statBtn().getAttribute('aria-haspopup'), statBtn().getAttribute('aria-expanded'), menuEl()?.getAttribute('role'), menuEl()?.getAttribute('aria-label'), !!add, add?.disabled], ['menu', 'true', 'menu', 'Stav', true, false]);

// Action 1: the statuses are added – one step of the editor's history, said; the card keeps no status.
add!.click();
await settle();
eq('added: the three statuses, one editor step, no mark, nothing in the canvas\' history', [names(), side.length, mark(), board['history'].canUndo], [['Rozpracováno', 'K revizi', 'Hotovo'], 1, undefined, false]);
eq('… said, with where to pick and how to undo', notices.at(-1), 'Přidány navržené stavy Rozpracováno, K revizi, Hotovo – stav teď vyberte v nabídce Stav. (Vrátí je Zpět v Editoru, ne na plátně.)');
eq('… the focus back on „Stav ▾“ (the inspector kept), the menu closed', [document.activeElement === statBtn(), menuEl(), statBtn().getAttribute('aria-expanded')], [true, null, 'false']);

// Zpět after action 1 (the editor's): the statuses go; Znovu brings them.
side[0].undo();
await settle();
eq('Zpět in the editor after adding: no statuses, the menu offers adding again', [names(), labels(statusMenu())[0]], [[], SUG]);
side[0].redo();
await settle();
eq('Znovu: the statuses back', names(), ['Rozpracováno', 'K revizi', 'Hotovo']);

// Action 2: the menu now offers the statuses; the pick is a step of the canvas' history.
eq('then the menu: the statuses to pick', labels(statusMenu()), ['Rozpracováno', 'K revizi', 'Hotovo', 'Bez stavu', 'Upravit stavy…']);
statBtn().click();
await settle();
items().find((b) => b.textContent === 'K revizi')!.click();
await settle();
const kRevizi = workOf(p).statuses[1].id;
eq('picked in the inspector: the card has it, no further editor step, the focus on „Stav ▾“', [mark(), side.length, statBtn().textContent, document.activeElement === statBtn()], [{ s: kRevizi }, 1, 'K revizi ▾', true]);

// Zpět after action 2 (the board's): the status of the card goes, the statuses stay.
board.undo();
await settle();
eq('Zpět on the board: no status on the card, the project\'s statuses stay', [mark(), names().length, statBtn().textContent], [undefined, 3, 'Bez stavu ▾']);
board.redo();
await settle();
eq('Znovu on the board: back', mark(), { s: kRevizi });

// The card's menu picks the same way (one board step).
statusMenu().find((i) => i.label.replace(/^✓ /, '') === 'Hotovo')!.action!();
await settle();
eq('the card\'s menu: picked, one more board step', mark(), { s: workOf(p).statuses[2].id });
board.undo();
await settle();
eq('… Zpět: the previous status', mark(), { s: kRevizi });

// Zpět in the editor while a card has one of the added statuses: the card shows none; Znovu shows it again.
(document.activeElement as HTMLElement | null)?.blur();
side[0].undo();
await settle();
eq('Zpět in the editor with a card marked: no statuses, the card says „Bez stavu“ (its mark kept)', [names(), statBtn().textContent, mark()], [[], 'Bez stavu ▾', { s: kRevizi }]);
side[0].redo();
await settle();
eq('… Znovu: the card has „K revizi“ again', [names().length, statBtn().textContent], [3, 'K revizi ▾']);

// A menu older than the statuses (a collaborator added some while it was open): its item adds nothing, says so.
{
  const r = newProject();
  delete r.work;
  const stale = new WorkApp({ ...app['host'], project: () => r });
  const item = statusItems(stale.ui, undefined, () => {}, true)[0];
  addStatus(ensureWork(r), 'Od kolegy', '#123456');
  const before = side.length;
  item.action!();
  eq('stale menu: nothing added (no suggestions twice), no step, said', [workOf(r).statuses.map((s) => s.name), side.length - before, notices.at(-1)], [['Od kolegy'], 0, SUGGESTED_HAD]);
}

// The dialog's „Přidat navržené stavy“ (Úkoly a stavy › Stavy): the same addition, one editor step.
{
  const r = newProject();
  delete r.work;
  const dlgApp = new WorkApp({ ...app['host'], project: () => r });
  dlgApp.view.open('statuses');
  await settle();
  const sug = () => dlgApp.view['dlg'].querySelector<HTMLButtonElement>('[data-key="add-suggested"]');
  const before = side.length;
  sug()!.click();
  await settle();
  eq('dialog: the suggested statuses added, one step, the button gone', [workOf(r).statuses.map((s) => s.name), side.length - before, sug()], [['Rozpracováno', 'K revizi', 'Hotovo'], 1, null]);
  side.pop()!.undo();
  await settle();
  eq('… Zpět: none again, the button back', [workOf(r).statuses.length, !!sug()], [0, true]);
  // Opened before a collaborator added a status: the button adds nothing.
  addStatus(ensureWork(r), 'Od kolegy', '#123456');
  sug()!.click();
  await settle();
  eq('… a collaborator\'s status meanwhile: nothing added, no step', [workOf(r).statuses.map((s) => s.name), side.length - before], [['Od kolegy'], 0]);
  dlgApp.view['dlg'].close();
}

// Read-only: the item adds nothing (the menu itself is disabled on a read-only board).
const q = newProject();
delete q.work;
const ro = new WorkApp({ ...app['host'], project: () => q, readOnly: () => 'Projekt je jen pro čtení – úkoly a stavy nejde měnit.' });
const before = side.length;
eq('read-only project: nothing added, no step, said why', [ro.addSuggested(), workOf(q).statuses.length, side.length - before, notices.at(-1)], [false, 0, 0, 'Projekt je jen pro čtení – úkoly a stavy nejde měnit.']);

// #566: a colleague's shared project (no `share` of its own) – its script status remembered for the guest's card
// on the Projects page, under the shared id the open session has.
{
  const { setWorkMark } = await import('../src/work');
  const { getSetting } = await import('../src/settings');
  const g = newProject();
  const w = ensureWork(g);
  const done = addStatus(w, 'Hotovo', '#2e7d32');
  setWorkMark(w, 'p', { s: done });
  const guest = new WorkApp({ ...app['host'], project: () => g, locKey: () => null, sharedPid: () => 'pGuest566' });
  guest.remember();
  eq('#566: the guest\'s card gets the script status of the shared project', getSetting('hubStatus')['share:pGuest566']?.n, 'Hotovo');
  // Before the shared state is known: the status remembered from before stays (never cleared by an empty project).
  const { setSetting } = await import('../src/settings');
  setSetting('hubStatus', { ...getSetting('hubStatus'), 'share:pGuest566b': { n: 'Hotovo', c: '#2e7d32' } });
  const unknown = newProject();
  delete unknown.work;
  const early = new WorkApp({ ...app['host'], project: () => unknown, locKey: () => null, sharedPid: () => 'pGuest566b' });
  early.remember();
  eq('#566: before the shared state is known – the status remembered before stays', getSetting('hubStatus')['share:pGuest566b']?.n, 'Hotovo');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
