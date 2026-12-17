// The cards of the timeline and the acts for the keyboard and screen readers (#195): a tab stop with a
// name (type, title, lane, time), focusing selects, the focus survives the redraw (a selection, ← → / ↑ ↓
// moving the card), Esc deselects but keeps the focus (never re-selected), Enter opens the inspector.
// The real BeatBoard in a DOM. The app's modules are imported after the DOM is installed.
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
const { emptyBoard } = await import('../src/types');
const { newBeat } = await import('../src/story');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 4 });
const B = newBeat(data, 'lane2', 10, { title: 'Zrada', length: 5 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const el = (id: string) => host.querySelector<HTMLElement>(`.tl-beat[data-beat="${id}"], .ab-card[data-id="${id}"]`)!;
const focusedId = () => (document.activeElement as HTMLElement)?.dataset.beat ?? (document.activeElement as HTMLElement)?.dataset.id ?? null;
const key = (k: string, o: KeyboardEventInit = {}) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const sel = () => board['sel'];
/** Tab onto a card: only a card reached by Tab is selected by its focus. */
const tab = (id: string) => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  el(id).focus();
};

eq('timeline card: a tab stop named for screen readers', [el(A.id).tabIndex, el(A.id).getAttribute('role'), el(A.id).getAttribute('aria-label')], [0, 'option', 'Scéna: Setkání, linka A-linka, 2–6 min']);
eq('not selected yet', el(A.id).getAttribute('aria-selected'), 'false');
eq('one tab stop per view: the other card only by the arrows', el(B.id).tabIndex, -1);
eq('a lane is a listbox named for it', [el(A.id).parentElement!.getAttribute('role'), el(A.id).parentElement!.getAttribute('aria-label')], ['listbox', 'Linka A-linka']);
// Focus not by Tab (the window back by Alt+Tab, a click / tap – the click selects on its own): no selection.
await new Promise((r) => setTimeout(r, 600));
el(A.id).focus();
await settle();
eq('a focus not by Tab selects nothing (G4)', sel(), null);
el(A.id).blur();
tab(A.id);
await settle();
eq('focus selects the card, the focus stays on it after the redraw', [sel(), focusedId()], [{ kind: 'beat', id: A.id }, A.id]);
eq('the redrawn card says it is selected', el(A.id).getAttribute('aria-selected'), 'true');
key('ArrowRight', { altKey: true });
await settle();
eq('Alt+→ moves it, the focus stays on the card', [board['data'].beats.find((b: { id: string }) => b.id === A.id)!.start, focusedId()], [2.5, A.id]);
key('ArrowDown', { altKey: true });
await settle();
eq('Alt+↓ moves it to the next lane, the focus follows', [board['data'].beats.find((b: { id: string }) => b.id === A.id)!.laneId, focusedId()], ['lane2', A.id]);
key('Escape');
await settle();
eq('Esc deselects, the card keeps the focus and is not selected again', [sel(), focusedId()], [null, A.id]);
key('Enter');
await new Promise((r) => setTimeout(r, 5));
eq('Enter: the card selected, the inspector’s title focused', [sel(), (document.activeElement as HTMLElement).classList.contains('bb-title-input')], [{ kind: 'beat', id: A.id }, true]);

// A lane head focused while a card is selected: the redraw (a move) keeps its focus.
key('Escape');
await settle();
tab(A.id);
await settle();
// Ctrl+Enter is not Enter: no inspector.
document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }));
await new Promise((r) => setTimeout(r, 5));
eq('Ctrl+Enter on a card: the inspector isn\'t opened', (document.activeElement as HTMLElement).classList.contains('bb-title-input'), false);
el(A.id).focus();
const head = () => host.querySelector<HTMLElement>('.tl-lane-head[data-lane-head="lane1"]')!;
head().focus();
key('ArrowRight');
board['renderMain']();
await settle();
eq('a lane head keeps the focus across a redraw', (document.activeElement as HTMLElement).dataset.laneHead, 'lane1');

// A screen reader's activation (a click without a pointer) on a timeline card: selected, its inspector (G4).
key('Escape');
await settle();
el(B.id).dispatchEvent(new MouseEvent('click', { bubbles: true, detail: 0 }));
await new Promise((r) => setTimeout(r, 5));
eq('a click without a pointer (a screen reader) on a card: selected, the inspector focused', [sel(), (document.activeElement as HTMLElement).classList.contains('bb-title-input')], [{ kind: 'beat', id: B.id }, true]);
// The menu key on a focused card: its menu, and Esc gives the focus back to the card.
key('Escape');
await settle();
tab(A.id);
await settle();
el(A.id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 }));
await settle();
const menuOpen = !!document.querySelector('.ctx-menu');
document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
await settle();
eq('the menu key on a focused card: its menu; Esc back on the card', [menuOpen, focusedId()], [true, A.id]);

// The acts: the same.
board['setMode']('acts');
await settle();
eq('acts card: an option with a name; the selected card is the tab stop', [el(B.id).tabIndex, el(A.id).tabIndex, el(B.id).getAttribute('role'), el(B.id).getAttribute('aria-label')], [-1, 0, 'option', 'Scéna: Zrada, linka B-linka, 10–15 min']);
tab(B.id);
await settle();
eq('acts: focus selects, kept after the redraw', [sel(), focusedId()], [{ kind: 'beat', id: B.id }, B.id]);
key('Delete');
await settle();
eq('acts: Delete on the focused card deletes it (no text → no question)', board['data'].beats.some((b: { id: string }) => b.id === B.id), false);
eq('… the focus goes to the neighbouring card, never to the page (G4)', [focusedId(), document.activeElement === document.body], [A.id, false]);
// The last card gone (undo of its creation …): the focus stays on the board.
data.beats = data.beats.filter((b) => b.id !== A.id);
key('Escape');
board['renderMain']();
eq('no card left: the focus on the board, not the page', [document.activeElement === host, document.activeElement === document.body], [true, false]);
// The name says the comments in Czech plural.
const C = newBeat(data, 'lane1', 20, { title: 'Návrat' });
C.comments = [{ id: 'c1', author: 'A', text: 'x', created: '' }, { id: 'c2', author: 'B', text: 'y', created: '' }] as never;
board['renderMain']();
eq('comments counted in Czech (2 komentáře)', el(C.id).getAttribute('aria-label')?.endsWith('2 komentáře'), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
