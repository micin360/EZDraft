// Sequences on the Beat Board in a DOM (#253, D-142): the timeline row („+“ at the playhead), the inspector
// (name, start, length, delete), keys on a sequence (Enter, Alt+arrows, Delete, the menu key) with their
// tooltip and menu, every edit one step of Zpět / Znovu, the acts view headings, the act inspector, the
// locked canvas and read-only. The real BeatBoard with fake events; modules imported after the DOM.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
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
let changes = 0;
const board = new BeatBoard(host, { change: () => void changes++, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const inSeq = newBeat(data, 'lane1', 3, { title: 'V sekvenci' });
board.load(data);
board.setVisible(true);
await settle();

const seqEls = () => [...host.querySelectorAll<HTMLElement>('.tl-seq')];
const seqs = () => Object.values(data.canvas.seq ?? {});
const key = (el: Element, k: string, m: Partial<KeyboardEventInit> = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...m }));

eq('timeline: the sequences row with „+“', [!!host.querySelector('.tl-seqs'), host.querySelector<HTMLElement>('.tl-seq-add')?.getAttribute('aria-label')], [true, '+ Sekvence']);
host.querySelector<HTMLElement>('.tl-seq-add')!.click();
await settle();
eq('„+“ adds a sequence in the act under the playhead (0 min), 10 min long, and selects it', [seqs(), seqEls().length, seqEls()[0].classList.contains('selected')], [[{ a: 'act1', s: 0, l: 10 }], 1, true]);
const id = Object.keys(data.canvas.seq!)[0];
const nameIn = () => host.querySelector<HTMLInputElement>('.bb-title-input')!;
eq('the inspector: „Sekvence“ with its name field', [[...host.querySelectorAll('h3')].some((x) => x.textContent === 'Sekvence'), !!nameIn()], [true, true]);
nameIn().focus();
nameIn().value = 'Útěk';
nameIn().dispatchEvent(new Event('input', { bubbles: true }));
await settle();
eq('typing names it (timeline label and aria-label)', [data.canvas.seq![id].n, seqEls()[0].textContent, seqEls()[0].getAttribute('aria-label')], ['Útěk', 'Útěk', 'Sekvence Útěk, 0–10 min']);
eq('the card in its time says the sequence', host.querySelector(`.tl-beat[data-beat="${inSeq.id}"]`)?.getAttribute('aria-label')?.includes('sekvence Útěk'), true);
eq('the keys in the tooltip', ['Enter', 'Alt+←/→', 'Alt+Shift+←/→', 'Delete'].every((k) => seqEls()[0].title.includes(k)), true);

// Keys on the sequence: Alt+→ moves (one step for repeated presses), Alt+Shift+→ lengthens.
key(seqEls()[0], 'ArrowRight', { altKey: true });
await settle();
key(seqEls()[0], 'ArrowRight', { altKey: true });
await settle();
key(seqEls()[0], 'ArrowRight', { altKey: true, shiftKey: true });
await settle();
eq('Alt+→ twice moves by 1 min, Alt+Shift+→ lengthens by 0.5', [data.canvas.seq![id].s, data.canvas.seq![id].l], [1, 10.5]);
board.undo();
await settle();
eq('Zpět: the length back', data.canvas.seq![id].l, 10);
board.undo();
await settle();
eq('Zpět: both moves back in one step', data.canvas.seq![id].s, 0);
board.redo();
await settle();
eq('Znovu: moved again', data.canvas.seq![id].s, 1);

// The menu key / Shift+F10: the keydown itself opens nothing (the system's contextmenu event does – no
// second menu), the event without a right button opens one menu at the block.
const menus = () => document.querySelectorAll('[role=menu]').length;
key(seqEls()[0], 'F10', { shiftKey: true });
key(seqEls()[0], 'ContextMenu');
await settle();
eq('menu key keydown: no menu of its own', menus(), 0);
seqEls()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 }));
await settle();
eq('the contextmenu event by a key: exactly one menu', menus(), 1);
const items = [...document.querySelectorAll('[role=menuitem]')].map((x) => x.textContent?.replace(/\s+/g, ' ').trim() ?? '');
eq('menu: the commands with their keys', ['Upravit sekvenci…Enter', 'Posunout dřív o 0,5 minAlt+←', 'Posunout později o 0,5 minAlt+→', 'Zkrátit o 0,5 minAlt+Shift+←', 'Prodloužit o 0,5 minAlt+Shift+→', 'Smazat sekvenci (kartičky zůstanou)Delete'].every((t) => items.includes(t)), true);
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
await settle();

// The inspector's length field (clipped to the act: 25 min).
const fields = () => [...host.querySelectorAll<HTMLInputElement>('input[type=number]')];
const lenField = fields()[1];
lenField.value = '99';
lenField.dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('inspector length: clipped to the act', data.canvas.seq![id].l, 24);
board.undo();
await settle();

// Acts view: the heading before its cards; the act's inspector lists its sequences.
board['setMode']('acts');
await settle();
eq('acts view: the heading before its card (not an item of the list)', [host.querySelector('.ab-seq')?.textContent, host.querySelector('.ab-seq')?.getAttribute('aria-hidden'), (host.querySelector('.ab-seq')?.nextElementSibling as HTMLElement | null)?.dataset.id], ['Útěk', 'true', inSeq.id]);
host.querySelector<HTMLElement>('.ab-col-head')!.click();
await settle();
eq('act inspector: its sequences and „+ Sekvence“', [[...host.querySelectorAll('.bb-seq-list button')].map((b) => b.textContent), [...host.querySelectorAll('.bb-seq-sec button')].some((b) => b.textContent === '+ Sekvence')], [['Útěk'], true]);
board['setMode']('timeline');
await settle();

// Delete on the sequence: gone (cards stay), one step of Zpět.
key(seqEls()[0], 'Delete');
await settle();
eq('Delete: the sequence gone, the card stays', [seqs().length, data.beats.some((b) => b.id === inSeq.id)], [0, true]);
board.undo();
await settle();
eq('Zpět brings it back', seqs().map((q) => q.n), ['Útěk']);

// A locked canvas (D-090): sequences are part of it – no edit.
board.setCanvasLock({ text: 'Zamčeno', why: 'connect' } as never);
await settle();
const before = JSON.stringify(data.canvas.seq);
key(seqEls()[0], 'Delete');
host.querySelector<HTMLElement>('.tl-seq-add')!.click();
await settle();
eq('locked canvas: no delete, no add', JSON.stringify(data.canvas.seq), before);
board.setCanvasLock(null);
// Read-only: no „+“, no edge, no edits.
board.setReadOnly(true);
await settle();
key(seqEls()[0], 'Delete');
await settle();
eq('read-only: no „+“, no edge, Delete does nothing', [!!host.querySelector('.tl-seq-add'), !!host.querySelector('.tl-seq-edge'), seqs().length], [false, false, 1]);
board.setReadOnly(false);
await settle();
eq('every edit told the app (saved like any other)', changes > 0, true);

// Keys on a sequence never reach the board (Alt+→ would move the playhead).
const ph = board['playhead'];
key(seqEls()[0], 'ArrowRight', { altKey: true });
await settle();
eq('Alt+→ on a sequence: the playhead stays', board['playhead'], ph);
board.undo();
await settle();

// Delete on a focused sequence while a card is selected: only the sequence goes (the key stops there).
board['select']({ kind: 'beat', id: inSeq.id });
await settle();
key(seqEls()[0], 'Delete');
await settle();
eq('Delete on a sequence with a card selected: the card stays', [seqs().length, data.beats.some((b) => b.id === inSeq.id)], [0, true]);
board.undo();
await settle();

// A step of a sequence is a canvas entry: a locked canvas refuses its Zpět (D-090), unlocked it goes.
key(seqEls()[0], 'ArrowRight', { altKey: true });
await settle();
const moved = data.canvas.seq![id].s;
board.setCanvasLock({ text: 'Zamčeno', why: 'connect' } as never);
await settle();
board.undo();
await settle();
eq('locked: Zpět of a sequence step refused', data.canvas.seq![id].s, moved);
board.setCanvasLock(null);
await settle();
board.undo();
await settle();
eq('unlocked: Zpět goes', data.canvas.seq![id].s, moved - 0.5);

// Dragging: the body moves it, the right edge sets its length – one step of Zpět each; busy meanwhile.
const z = () => parseFloat(seqEls()[0].style.width) / (data.canvas.seq![id].l);
const ptr = (el: Element, type: string, x: number) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, pointerId: 1 }));
const start0 = data.canvas.seq![id].s;
let el = seqEls()[0];
let zz = z();
ptr(el, 'pointerdown', 100);
eq('drag: the board is busy (no redraw by a colleague)', board['busy'](), true);
ptr(el, 'pointermove', 100 + 2 * zz);
ptr(el, 'pointerup', 100 + 2 * zz);
await settle();
eq('drag of the body: moved by 2 min, busy no more', [data.canvas.seq![id].s, data.canvas.seq![id].l, board['busy']()], [start0 + 2, 10, false]);
board.undo();
await settle();
eq('Zpět: the drag back in one step', data.canvas.seq![id].s, start0);
el = seqEls()[0];
zz = z();
ptr(el.querySelector('.tl-seq-edge')!, 'pointerdown', 100);
ptr(el, 'pointermove', 100 + 3 * zz);
ptr(el, 'pointerup', 100 + 3 * zz);
await settle();
eq('drag of the right edge: 3 min longer', [data.canvas.seq![id].s, data.canvas.seq![id].l], [start0, 13]);
board.undo();
await settle();
// Lost capture (another app took the pointer): nothing applied, the preview put back, not busy.
el = seqEls()[0];
zz = z();
const left = el.style.left;
ptr(el, 'pointerdown', 100);
ptr(el, 'pointermove', 100 + 4 * zz);
el.dispatchEvent(new PointerEvent('lostpointercapture', { bubbles: true, pointerId: 1 }));
await settle();
eq('lost capture: nothing applied, drawn where it is, not busy', [data.canvas.seq![id].s, seqEls()[0].style.left, board['busy']()], [start0, left, false]);

// A locked canvas: a drag does nothing (not even a preview), the menu's edits and the inspector are off.
board.setCanvasLock({ text: 'Zamčeno', why: 'connect' } as never);
await settle();
el = seqEls()[0];
ptr(el, 'pointerdown', 100);
eq('locked: a drag does not start', board['busy'](), false);
ptr(el, 'pointermove', 100 + 4 * zz);
ptr(el, 'pointerup', 100 + 4 * zz);
await settle();
eq('locked: the drag changed nothing', [data.canvas.seq![id].s, seqEls()[0].style.left], [start0, left]);
seqEls()[0].dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5 }));
await settle();
const off = [...document.querySelectorAll<HTMLElement>('[role=menuitem]')].map((x) => [x.textContent?.slice(0, 8), x.getAttribute('aria-disabled') === 'true' || (x as HTMLButtonElement).disabled]);
eq('locked: only „Upravit…“ in the menu is on', off.filter((x) => !x[1]).map((x) => x[0]), ['Upravit ']);
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
board['select']({ kind: 'seq', id });
await settle();
eq('locked: the inspector fields are off', [nameIn().disabled, ...fields().map((f) => f.disabled)], [true, true, true]);
board.setCanvasLock(null);
await settle();

// „+“ inside a sequence: the first free gap of the act from its start (here the 1 min before it), clipped.
board['playhead'] = start0 + 3;
host.querySelector<HTMLElement>('.tl-seq-add')!.click();
await settle();
const added = Object.entries(data.canvas.seq!).find(([k]) => k !== id)?.[1];
eq('„+“ in a sequence: the first free gap (before it), clipped to it', [added?.s, added?.l], [0, start0]);
board.undo();
await settle();
eq('Zpět: the added sequence gone', Object.keys(data.canvas.seq!), [id]);
// Renaming is one step of Zpět too.
board['select']({ kind: 'seq', id });
await settle();
nameIn().focus();
nameIn().value = 'Jiný název';
nameIn().dispatchEvent(new Event('input', { bubbles: true }));
nameIn().blur();
await settle();
board.undo();
await settle();
eq('Zpět: the name back', data.canvas.seq![id].n, 'Útěk');
board.redo();
await settle();
eq('Znovu: the new name again', data.canvas.seq![id].n, 'Jiný název');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
