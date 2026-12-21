// The cards of the timeline and the acts by the arrows (#195, roving tabindex): one tab stop per view, the
// arrows go between the cards and select them as the mouse does (the playhead follows), Alt + the arrows
// move the card and the new place is said; the browser's Alt+← (Back) never runs on a card. The name of a
// card says its text, in the story's order its place there.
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
// Acts: 1 = 0–25, 2 = 25–75, 3 = 75–100. Lanes: A-linka P Q R, B-linka S T, Postavy none.
const long = 'Hrdina se vrací domů a nikdo ho nepoznává. '.repeat(5);
const P = newBeat(data, 'lane1', 2, { title: 'Úvod', length: 3, text: long });
const Q = newBeat(data, 'lane1', 10, { title: 'Výzva', length: 3 });
const R = newBeat(data, 'lane1', 30, { title: 'Krize', length: 3 });
const S = newBeat(data, 'lane2', 9, { title: 'Spojenec', length: 3 });
const T = newBeat(data, 'lane2', 28, { title: 'Zrada', length: 3 });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const el = (id: string) => host.querySelector<HTMLElement>(`.tl:not([hidden]) .tl-beat[data-beat="${id}"], .ab:not([hidden]) .ab-card[data-id="${id}"]`)!;
const focusedId = () => (document.activeElement as HTMLElement)?.dataset.beat ?? (document.activeElement as HTMLElement)?.dataset.id ?? null;
/** A key on the focused element; returns whether its default was prevented. */
const key = (k: string, o: KeyboardEventInit = {}) => !document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const sel = () => board['sel'] as { id: string } | null;
const beat = (id: string) => board['data'].beats.find((b: { id: string }) => b.id === id)!;
const live = () => board['phLive'].textContent as string;
const stops = () => [...host.querySelectorAll<HTMLElement>('.tl:not([hidden]) .tl-beat, .ab:not([hidden]) .ab-card')].filter((c) => c.tabIndex === 0).map((c) => c.dataset.beat ?? c.dataset.id);
const go = async (k: string, o: KeyboardEventInit = {}) => {
  const prevented = key(k, o);
  await settle();
  return prevented;
};

// ------------------------------------------------------------------ the timeline
eq('one tab stop on the timeline: the first card', stops(), [P.id]);
eq('the name says the text of the card, shortened', [el(P.id).getAttribute('aria-label')!.includes('. Hrdina se vrací domů'), el(P.id).getAttribute('aria-label')!.endsWith('…'), el(P.id).getAttribute('aria-label')!.length < 220], [true, true, true]);
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
el(P.id).focus();
await settle();
eq('Tab onto the timeline selects its card', sel()?.id, P.id);
eq('→ goes to the next card of the lane and selects it, the playhead follows (as the mouse)', [await go('ArrowRight'), focusedId(), sel()?.id, board['playhead']], [true, Q.id, Q.id, 10]);
eq('… the card didn’t move, it is the only tab stop now', [beat(Q.id).start, stops()], [10, [Q.id]]);
// No redraw on a step (G4): the same list and the same cards keep the focus; only the marks change.
const listQ = el(Q.id).parentElement!;
const cardQ = el(Q.id);
const cardR = el(R.id);
await go('ArrowRight');
eq('→ keeps the view: the same list and card elements, the focus on the next one', [el(R.id) === cardR, el(Q.id) === cardQ, el(R.id).parentElement === listQ, focusedId()], [true, true, true, R.id]);
eq('… the marks moved: R selected (class, aria-selected, the tab stop), Q not', [cardR.classList.contains('selected'), cardR.getAttribute('aria-selected'), cardQ.classList.contains('selected'), cardQ.getAttribute('aria-selected'), stops()], [true, 'true', false, 'false', [R.id]]);
eq('… the inspector shows R, the playhead at its start, nothing said (the focus says it)', [host.querySelector<HTMLInputElement>('input.bb-title-input')?.value, board['playhead'], live()], ['Krize', 30, '']);
await go('ArrowLeft');
eq('… and back', [focusedId(), cardQ.getAttribute('aria-selected'), cardR.getAttribute('aria-selected')], [Q.id, 'true', 'false']);
// A line selected (its head marked): a step redraws as the mouse does, the head is no longer marked.
board['select']({ kind: 'lane', id: 'lane1' });
await settle();
const head = () => host.querySelector<HTMLElement>('.tl:not([hidden]) [data-lane-head="lane1"]')!;
eq('a line selected: its head is marked', head().classList.contains('selected'), true);
el(Q.id).focus();
await go('ArrowRight');
eq('… → from a card: the card selected, the line’s head no longer', [focusedId(), sel()?.id, head().classList.contains('selected'), stops()], [R.id, R.id, false, [R.id]]);
await go('ArrowLeft');
eq('the tooltip names the keys too (for the mouse; screen readers hear the description)', el(Q.id).title.endsWith('Šipky: další kartička · Alt+šipky: posun · Enter: upravit · H / Shift+H: hodnota příběhu · Ctrl+Enter (Shift+F10): menu'), true);
eq('↓ the nearest card in time of the lane below', [await go('ArrowDown'), focusedId()], [true, S.id]);
await go('ArrowDown');
eq('↓ past a lane without cards: nothing (no lane with cards below)', focusedId(), S.id);
await go('ArrowUp');
eq('↑ the nearest card in time of the lane above', focusedId(), Q.id);
await go('End');
eq('End = the last card of the lane', focusedId(), R.id);
await go('Home');
eq('Home = the first card of the lane', focusedId(), P.id);
await go('End', { ctrlKey: true });
eq('Ctrl+End = the last card of the timeline', focusedId(), T.id);
await go('Home', { ctrlKey: true });
eq('Ctrl+Home = the first card of the timeline', focusedId(), P.id);
eq('← on the first card: stays, the page doesn’t scroll', [await go('ArrowLeft'), focusedId()], [true, P.id]);
eq('Alt+→ moves the card in time, the focus stays, the new time is said', [await go('ArrowRight', { altKey: true }), beat(P.id).start, focusedId(), live()], [true, 2.5, P.id, 'Úvod: 2,5–5,5 min']);
eq('Shift+Alt+→ by 5 min', [await go('ArrowRight', { altKey: true, shiftKey: true }), beat(P.id).start], [true, 7.5]);
eq('Alt+↑ in the top lane: nothing moves, but the key is never the browser’s', [await go('ArrowUp', { altKey: true }), beat(P.id).laneId], [true, 'lane1']);
eq('Alt+↓ to the lane below, said', [await go('ArrowDown', { altKey: true }), beat(P.id).laneId, focusedId(), live().startsWith('Linka')], [true, 'lane2', P.id, true]);
await go('ArrowUp', { altKey: true });
eq('… and back', beat(P.id).laneId, 'lane1');
// The canvas: a card placed there by hand goes with its new line into its band (D-102 (a)).
{
  const { autoLayout } = await import('../src/canvas');
  const bands = autoLayout(board['data']).lanes;
  const b1 = bands.find((l: { id: string }) => l.id === 'lane1')!;
  // After undo the data object is a fresh one, so the section is looked up anew each time.
  const pos = (): Record<string, { x: number; y: number }> => (board['data'].canvas.pos ??= {});
  board['record']();
  pos()[P.id] = { x: 70, y: b1.at + 30 }; // placed by hand (its own step)
  board['changed']();
  await settle();
  el(P.id).focus();
  await go('ArrowDown', { altKey: true });
  const b2 = autoLayout(board['data']).lanes.find((l: { id: string }) => l.id === 'lane2')!;
  eq('Alt+↓: a card placed by hand on the canvas moves into the new line’s band (x kept)', pos()[P.id], { x: 70, y: b2.at + 30 });
  board['undo']();
  await settle();
  eq('… one undo step takes back the line and the place', [beat(P.id).laneId, pos()[P.id]], ['lane1', { x: 70, y: b1.at + 30 }]);
  board['redo']();
  await settle();
  eq('… and one redo brings both again', [beat(P.id).laneId, pos()[P.id]], ['lane2', { x: 70, y: b2.at + 30 }]);
  board['undo']();
  await settle();
  // The canvas locked (D-090): only the line changes.
  board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
  await settle();
  el(P.id).focus();
  await go('ArrowDown', { altKey: true });
  eq('Alt+↓ with the canvas locked: the line changes, the place on the canvas stays', [beat(P.id).laneId, pos()[P.id]], ['lane2', { x: 70, y: b1.at + 30 }]);
  board['undo']();
  board.setCanvasLock(null);
  await settle();
  // A drag on the timeline into another line: the same (the line under the pointer = its row).
  const lane2Row = () => host.querySelector<HTMLElement>('.tl:not([hidden]) .tl-lane[data-lane="lane2"]')!;
  const efp = document.elementFromPoint;
  document.elementFromPoint = () => lane2Row();
  const pe = (type: string, x: number, y: number, target: EventTarget) => target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true, cancelable: true, pointerId: 1 }));
  const drag = async (lockMidway = false) => {
    pe('pointerdown', 500, 10, el(P.id).querySelector('.tl-beat-title') ?? el(P.id));
    if (lockMidway) board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
    pe('pointermove', 500, 60, window);
    pe('pointerup', 500, 60, window);
    await settle();
  };
  await drag();
  eq('drag into another line: the card placed by hand goes into its band, one undo step', [beat(P.id).laneId, pos()[P.id]], ['lane2', { x: 70, y: b2.at + 30 }]);
  board['undo']();
  await settle();
  eq('… undone: line and place', [beat(P.id).laneId, pos()[P.id]], ['lane1', { x: 70, y: b1.at + 30 }]);
  await drag(true);
  eq('the canvas locked during the drag: the line changes, the place stays (D-090)', [beat(P.id).laneId, pos()[P.id]], ['lane2', { x: 70, y: b1.at + 30 }]);
  board['undo']();
  board.setCanvasLock(null);
  document.elementFromPoint = efp;
  await settle();
  // A deleted line whose cards go to another: a card placed by hand in its band goes into the target's.
  board['record']();
  beat(S.id).laneId = 'lane1';
  beat(T.id).laneId = 'lane1';
  beat(P.id).laneId = 'lane2';
  const before = autoLayout(board['data']).lanes.find((l: { id: string }) => l.id === 'lane2')!;
  pos()[P.id] = { x: 70, y: before.at + 30 }; // in the same (setup) step
  board['changed']();
  await settle();
  board['dropLane']('lane2', 'lane1');
  await settle();
  const t1 = autoLayout(board['data']).lanes.find((l: { id: string }) => l.id === 'lane1')!;
  eq('a line deleted, its cards moved: the card placed by hand goes into the target’s band', [before.at > 0, beat(P.id).laneId, pos()[P.id]], [true, 'lane1', { x: 70, y: t1.at + 30 }]);
  board['undo']();
  await settle();
  eq('… one undo step brings the line, the card and its place back', [board['data'].lanes.some((l: { id: string }) => l.id === 'lane2'), beat(P.id).laneId, pos()[P.id]], [true, 'lane2', { x: 70, y: before.at + 30 }]);
  board.setCanvasLock({ text: 'Plátno čeká na sdílený stav.' });
  board['dropLane']('lane2', 'lane1');
  await settle();
  eq('… with the canvas locked (D-090): the cards move, their places stay', [beat(P.id).laneId, pos()[P.id]], ['lane1', { x: 70, y: before.at + 30 }]);
  board['undo']();
  board.setCanvasLock(null);
  await settle();
  board['undo']();
  await settle();
  delete pos()[P.id];
  eq('… the lines as before', [beat(P.id).laneId, beat(S.id).laneId, beat(T.id).laneId], ['lane1', 'lane2', 'lane2']);
  board['select']({ kind: 'beat', id: P.id }); // deleting the line dropped the selection
  await settle();
  el(P.id).focus();
}
eq('Alt+← back in time', [await go('ArrowLeft', { altKey: true }), beat(P.id).start], [true, 7]);
await go('ArrowLeft', { altKey: true, shiftKey: true });
await go('ArrowLeft', { altKey: true, shiftKey: true });
eq('Alt+← at the start: the card stays at 0, the browser’s Back never runs', [await go('ArrowLeft', { altKey: true }), beat(P.id).start], [true, 0]);
// The board has the focus (a card picked by the mouse): the arrows go from the selected card.
host.focus();
await go('ArrowRight');
eq('the board focused, a card selected: → goes from it to the next card', [focusedId(), sel()?.id], [Q.id, Q.id]);

eq('the description says the keys (never the tooltip again)', el(Q.id).getAttribute('aria-description'), 'Šipky: další kartička, Alt+šipky: posun, H: hodnota příběhu, Ctrl+Enter: menu');
// Delete on a lane's head with a card selected: nothing deleted (G4).
const headEl = host.querySelector<HTMLElement>('.tl-lane-head[data-lane-head="lane1"]')!;
headEl.focus();
await go('Delete');
await go('Backspace');
eq('Delete / Backspace on a lane head: the selected card stays', [board['data'].beats.length, sel()?.id], [5, Q.id]);
el(Q.id).focus();

// A lane's head: the arrows (with Alt too) are not the cards' there.
headEl.focus();
await go('ArrowRight');
await go('ArrowRight', { altKey: true });
eq('arrows on a lane head: the focus stays, nothing moves', [(document.activeElement as HTMLElement).dataset.laneHead, beat(Q.id).start], ['lane1', 10]);
// The tie: two cards of the lane below equally far – the earlier one.
const U = newBeat(data, 'lane3', 5, { title: 'U', length: 1 });
const V = newBeat(data, 'lane3', 13, { title: 'V', length: 1 });
board['renderMain']();
await settle();
el(S.id).focus();
await go('ArrowDown');
eq('↓ with two cards equally far in time: the earlier one', focusedId(), U.id);
// An empty lane between: skipped.
U.laneId = 'lane2';
V.laneId = 'lane2';
board['renderMain']();
await settle();
el(Q.id).focus();
await go('ArrowDown');
eq('↓ past an empty lane in the middle (none): to the lane with cards', [focusedId() !== Q.id, beat(focusedId()!).laneId], [true, 'lane2']);
data.beats = data.beats.filter((b) => b !== U && b !== V);
board['select']({ kind: 'beat', id: Q.id });
await settle();
el(Q.id).focus();
// Deleted under the focus: the neighbour gets the focus and is the only tab stop (G4).
const W = newBeat(data, 'lane1', 20, { title: 'W', length: 1 });
board['renderMain']();
await settle();
el(Q.id).focus();
await go('ArrowRight');
eq('→ onto the new card between', focusedId(), W.id);
await go('Delete');
eq('Delete in the middle: the neighbour focused, the only tab stop', [focusedId(), stops()], [R.id, [R.id]]);
// Esc, Tab away, back: the stop is the card the keyboard was last on.
await go('Escape');
host.querySelector<HTMLElement>('.tl-lane-head')!.focus(); // Tab away (the focus off the cards)
board['renderMain']();
await settle();
eq('nothing selected: the tab stop is the card the keyboard was last on', [stops(), !!(document.activeElement as HTMLElement).dataset.laneHead], [[R.id], true]);
el(Q.id).focus();
// Read-only: the arrows go and select, Alt never moves – and is never the browser's.
board.setReadOnly(true);
await settle();
el(Q.id).focus();
eq('read-only: → goes to the next card', [await go('ArrowRight'), focusedId()], [true, R.id]);
eq('read-only: Alt+← moves nothing, the browser’s Back prevented', [await go('ArrowLeft', { altKey: true }), beat(R.id).start], [true, 30]);
eq('read-only: the description says only the arrows and the menu', el(R.id).getAttribute('aria-description'), 'Šipky: další kartička, Ctrl+Enter: menu');
eq('read-only: the tooltip names only the arrows and the menu', [el(R.id).title.endsWith('\nŠipky: další kartička · Ctrl+Enter: menu'), el(R.id).title.includes('Alt+')], [true, false]);
board.setReadOnly(false);
await settle();
// A lane filter on the timeline: the arrows go only to the shown cards.
board['setLaneFilter']('lane2');
await settle();
el(S.id).focus();
await go('ArrowUp');
eq('a lane filter: ↑ finds no hidden lane', focusedId(), S.id);
board['setLaneFilter']('');
await settle();
el(Q.id).focus();
board['select']({ kind: 'beat', id: Q.id });
await settle();

// ------------------------------------------------------------------ the acts
board['setMode']('acts');
await settle();
const order = (act: number) => [...host.querySelectorAll<HTMLElement>(`.ab-list[data-act="${act}"] .ab-card`)].map((c) => c.dataset.id);
eq('acts: the lists are listboxes named for their act; one tab stop (the selected card)', [host.querySelector('.ab-list')!.getAttribute('role'), host.querySelector('.ab-list')!.getAttribute('aria-label'), stops()], ['listbox', 'Akt 1', [Q.id]]);
eq('acts: the order of act 1', order(0), [P.id, S.id, Q.id]);
el(Q.id).focus();
{
  const cardQ = el(Q.id);
  const cardS = el(S.id);
  const list = cardQ.parentElement;
  await go('ArrowUp');
  eq('acts: ↑ the card above in the act, selected – without a redraw (the same elements, the marks moved)', [focusedId(), sel()?.id, el(S.id) === cardS, el(Q.id) === cardQ, cardS.parentElement === list, cardS.getAttribute('aria-selected'), cardQ.getAttribute('aria-selected'), stops()], [S.id, S.id, true, true, true, 'true', 'false', [S.id]]);
  eq('acts: the tooltip names the keys too', cardS.title.endsWith('Šipky: další kartička · Alt+šipky: posun · Enter: upravit · H / Shift+H: hodnota příběhu · Ctrl+Enter (Shift+F10): menu'), true);
}
await go('ArrowDown');
eq('acts: ↓ the card below', focusedId(), Q.id);
await go('ArrowRight');
eq('acts: → the same place of the next act (or its last)', focusedId(), R.id);
await go('ArrowLeft');
eq('acts: ← the same place of the act before', focusedId(), S.id);
await go('ArrowRight');
await go('ArrowRight');
eq('acts: → past the last act with cards: stays', focusedId(), R.id);
await go('ArrowLeft');
await go('ArrowDown');
await go('ArrowDown');
eq('acts: ↓ on the last card of the act: stays', focusedId(), Q.id);
await go('ArrowUp');
eq('acts: Alt+↓ moves the card a place down in its act, said', [await go('ArrowDown', { altKey: true }), order(0), focusedId(), live()], [true, [P.id, Q.id, S.id], S.id, 'Spojenec: Akt 1, 3. z 3']);
eq('acts: Alt+↓ on the last place: nothing', [await go('ArrowDown', { altKey: true }), order(0)], [true, [P.id, Q.id, S.id]]);
eq('acts: Alt+→ moves it to the next act, to the same place (or the end)', [await go('ArrowRight', { altKey: true }), order(0), order(1), focusedId(), live()], [true, [P.id, Q.id], [T.id, R.id, S.id], S.id, 'Spojenec: Akt 2, 3. z 3']);
eq('… its lane unchanged', beat(S.id).laneId, 'lane2');
await go('ArrowUp', { altKey: true });
eq('acts: Alt+↑ a place up', order(1), [T.id, S.id, R.id]);
await go('ArrowLeft', { altKey: true });
eq('acts: Alt+← back to the act before', [order(0), order(1)], [[P.id, S.id, Q.id], [T.id, R.id]]);

// ------------------------------------------------------------------ the story's order
board['setOrder']('story');
await settle();
eq('story order (acts): the name says the place in the story, not the time', el(Q.id).getAttribute('aria-label'), 'Scéna: Výzva, linka A-linka, 3. v ději');
el(Q.id).focus();
await go('ArrowUp');
eq('story order (acts): ↑ goes to the card above', focusedId(), S.id);
eq('story order (acts): Alt+↓ moves it in the story', [await go('ArrowDown', { altKey: true }), live().length > 0, [...host.querySelectorAll<HTMLElement>('.ab-card')].map((c) => c.dataset.id).indexOf(S.id)], [true, true, 2]);
board['setMode']('timeline');
await settle();
eq('story order (timeline): the place said in the name', el(P.id).getAttribute('aria-label')!.includes(', 1. v ději'), true);
eq('story order (timeline): one tab stop', stops().length, 1);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
