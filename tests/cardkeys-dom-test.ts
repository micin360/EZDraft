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

// ---- Alt + the arrows (#512): they move the focused card in every view where a move is allowed, and where it
// isn't (the edge of the timeline, no lane / act further, the acts in the story's order) they say why.
{
  const host2 = document.createElement('div');
  const bar2 = document.createElement('div');
  document.body.append(bar2, host2);
  const b2 = new BeatBoard(host2, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar2);
  const d2 = emptyBoard();
  const X = newBeat(d2, 'lane1', 0, { title: 'Začátek', length: 4 });
  const Y = newBeat(d2, 'lane1', 5, { title: 'Další', length: 4 });
  b2.load(d2);
  b2.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
  b2.setVisible(true);
  await settle();
  const card = (id: string) => host2.querySelector<HTMLElement>(`.tl-beat[data-beat="${id}"], .ab-card[data-id="${id}"]`)!;
  const notice = () => {
    const n = host2.querySelector<HTMLElement>('.bb-notice')!;
    return n.hidden ? '' : n.textContent;
  };
  const press = async (id: string, k: string) => {
    card(id).dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey: true, bubbles: true, cancelable: true }));
    await settle();
  };
  const startOf = (id: string) => d2.beats.find((x) => x.id === id)!.start;
  // A card focused not by Tab (selects nothing): Alt+→ still moves it – it is selected first.
  await new Promise((r) => setTimeout(r, 600));
  card(Y.id).focus();
  await settle();
  const noSel = b2['sel'];
  await press(Y.id, 'ArrowRight');
  eq('timeline: Alt+→ on a focused card not selected moves it (selected first)', [noSel, startOf(Y.id), b2['sel']], [null, 5.5, { kind: 'beat', id: Y.id }]);
  eq('…said to screen readers', host2.querySelector('.bb-sr[aria-live]')!.textContent, 'Další: 5,5–9,5 min');
  await press(X.id, 'ArrowLeft');
  eq('timeline: Alt+← at the start says why, nothing moves', [startOf(X.id), notice()], [0, 'Kartička je už na začátku osy.']);
  await press(X.id, 'ArrowUp');
  eq('timeline: Alt+↑ in the top lane says why', [d2.beats.find((x) => x.id === X.id)!.laneId, notice()], ['lane1', 'Výš už žádná linka není.']);
  b2['setOrder']('story');
  await settle();
  await press(X.id, 'ArrowLeft');
  eq('timeline in the story’s order: the first card says why', notice(), 'Kartička je v ději už první.');
  // The view's own card (the timeline's stay in its hidden host after a switch to the acts).
  const moveHint = (sel: string) => {
    const c = host2.querySelector<HTMLElement>(sel)!;
    return [c.title.match(/· (Alt\+[^:·]+): posun/)?.[1], c.getAttribute('aria-description')?.match(/, (Alt\+[^:,]+): posun/)?.[1]];
  };
  eq('#522: timeline in the story’s order – the tooltip and description say Alt+arrows', moveHint(`.tl-beat[data-beat="${X.id}"]`), ['Alt+šipky', 'Alt+šipky']);
  b2['setMode']('acts');
  await settle();
  eq('#522: acts in the story’s order – only Alt+↑ ↓ moves, as the tooltip and description say', moveHint(`.ab-card[data-id="${X.id}"]`), ['Alt+\u2191\uFE0E \u2193\uFE0E', 'Alt+\u2191\uFE0E \u2193\uFE0E']);
  await press(X.id, 'ArrowRight');
  eq('acts in the story’s order: Alt+→ says how to change the act', notice(), 'V pořadí podle děje posouvá kartičku Alt+↑ ↓. Do jiného aktu ji posunete v pořadí podle scénáře.');
  b2['setOrder']('script');
  await settle();
  await press(X.id, 'ArrowLeft');
  eq('acts: Alt+← in the first act says why', notice(), 'Před tímto aktem už žádný akt není.');
  await press(X.id, 'ArrowUp');
  eq('acts: Alt+↑ on the first card of its act says why', notice(), 'Kartička je v aktu už první.');
  await press(X.id, 'ArrowDown');
  eq('acts: Alt+↓ moves it within its act, said', host2.querySelector('.bb-sr[aria-live]')!.textContent, 'Začátek: Akt 1, 2. z 2');
  eq('#522: acts in the script’s order – Alt+arrows again', moveHint(`.ab-card[data-id="${X.id}"]`), ['Alt+šipky', 'Alt+šipky']);
  host2.remove();
  bar2.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
