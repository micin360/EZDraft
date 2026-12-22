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
const { WorkApp } = await import('../src/workapp');
const { newProject } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { boardMark, workOf } = await import('../src/work');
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
eq('… said, with where to pick and how to undo', notices.at(-1), 'Přidány navržené stavy Rozpracováno, K revizi, Hotovo – stav teď vyberte v nabídce Stav. (Vrátí je Zpět ve scénáři.)');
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
eq('picked in the inspector: the card has it, no further editor step', [mark(), side.length, statBtn().textContent], [{ s: kRevizi }, 1, 'K revizi ▾']);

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

// Read-only: the item adds nothing (the menu itself is disabled on a read-only board).
const q = newProject();
delete q.work;
const ro = new WorkApp({ ...app['host'], project: () => q, readOnly: () => 'Projekt je jen pro čtení – úkoly a stavy nejde měnit.' });
const before = side.length;
eq('read-only project: nothing added, no step, said why', [ro.addSuggested(), workOf(q).statuses.length, side.length - before, notices.at(-1)], [false, 0, 0, 'Projekt je jen pro čtení – úkoly a stavy nejde měnit.']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
