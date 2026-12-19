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

// The menu key: the list of commands with their keys.
key(seqEls()[0], 'ContextMenu');
await settle();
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
