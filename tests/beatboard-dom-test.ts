// The Beat Board's highlight in a DOM (#165 / #166): the character select and the chip in the bar
// (a slot outside the board, as in main.ts), dimmed cards on the timeline, in the acts and on the canvas
// (class, aria-description, the reason as tooltip), Esc in the bar and on the board, the focus kept on
// the inspector's buttons, the chain's card deleted meanwhile (told). The real BeatBoard with fake events.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { focused, settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
// happy-dom has no `Option` constructor (the browser's `new Option(text, value, defaultSelected, selected)`).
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
const { addLink } = await import('../src/links');
const { getScenes } = await import('../src/scenes');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'c1', type: 'character', text: 'JANA' },
  { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC' },
  { id: 'c2', type: 'character', text: 'PETR' },
  { id: 'd2', type: 'dialogue', text: 'Odjíždím.' },
];
const scenes = getScenes(blocks);
const host = document.createElement('div');
const bar = document.createElement('div');
bar.id = 'context-bar';
document.body.append(bar, host);
const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, bar);
const data = emptyBoard();
const A = newBeat(data, 'lane1', 0, { title: 'A', length: 5 });
A.sceneId = scenes[0].id;
const B = newBeat(data, 'lane1', 10, { title: 'B', length: 5 });
B.sceneId = scenes[1].id;
const N = newBeat(data, 'lane2', 20, { title: 'N', length: 5 }); // no scene
addLink(data, A.id, B.id, 'cause');
board.load(data);
board.setContext({ scenes, blocks, pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const sel = () => bar.querySelector<HTMLSelectElement>('.bb-char-filter')!;
const chip = () => bar.querySelector('.bb-hl-chip .bb-hl-long')?.textContent ?? null;
const dimmed = (cls: string) => [...host.querySelectorAll<HTMLElement>(`${cls}.dim`)].map((e) => e.dataset.beat ?? e.dataset.id);
const live = () => host.querySelector('.bb-sr[aria-live]')?.textContent ?? '';
const key = (el: Element, k: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));

eq('select: the characters of the script', [...sel().options].map((o) => o.textContent), ['Zvýraznit postavu: žádnou', 'Zvýraznit postavu: JANA', 'Zvýraznit postavu: PETR']);
sel().value = 'JANA';
sel().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('character: the chip, the count and the live region', [chip(), live()], ['Zvýrazněno: postava JANA (1 z 3 kartiček)', 'Zvýrazněno: postava JANA (1 z 3 kartiček)']);
eq('character: dimmed on the timeline (B speaks no JANA, N has no scene)', dimmed('.tl-beat').sort(), [B.id, N.id].sort());
const nEl = host.querySelector<HTMLElement>(`.tl-beat[data-beat="${N.id}"]`)!;
eq('character: a dimmed card – aria-description and its reason', [nEl.getAttribute('aria-description'), /nemá scénu/.test(nEl.title)], ['mimo zvýraznění', true]);
eq('character: a lit card is not dimmed', host.querySelector(`.tl-beat[data-beat="${A.id}"]`)!.hasAttribute('aria-description'), false);

// Esc in the bar (outside the board's host) ends the highlight; the focus stays in the bar.
sel().focus();
key(sel(), 'Escape');
await settle();
eq('Esc in the bar: highlight off, told, focus on the select', [chip(), dimmed('.tl-beat').length, live(), focused().startsWith('select.bb-field.bb-char-filter')], [null, 0, 'Zvýraznění zrušeno.', true]);

// The inspector: a name highlights the character, the focus stays on that name's button.
board['select']({ kind: 'beat', id: A.id });
await settle();
const jana = host.querySelector<HTMLButtonElement>('[data-hl-key="char:JANA"]')!;
jana.focus();
jana.click();
await settle();
eq('inspector: the name highlights, its button keeps the focus (pressed)', [chip() !== null, focused(), host.querySelector('[data-hl-key="char:JANA"]')!.getAttribute('aria-pressed')], [true, 'button.btn.small-btn.bb-char "JANA"', 'true']);

// The chain replaces the character (one at a time); the acts and the canvas dim too.
const tog = host.querySelector<HTMLButtonElement>('[data-hl-key="chain"]')!;
tog.focus();
tog.click();
await settle();
eq('chain: replaces the character, N dimmed, focus kept', [chip(), dimmed('.tl-beat'), sel().value, focused().includes('bb-chain-hl')], ['Zvýrazněno: řetěz „A“ (2 z 3 kartiček)', [N.id], '', true]);
board['setMode']('acts');
await settle();
eq('acts: the same cards dimmed', dimmed('.ab-card'), [N.id]);
// Esc on the board: the selection first, then the highlight.
key(host, 'Escape');
await settle();
eq('Esc on the board: first the selection', [chip() !== null, host.querySelector('.ab-card.selected')], [true, null]);
key(host, 'Escape');
await settle();
eq('Esc on the board again: then the highlight', [chip(), dimmed('.ab-card').length], [null, 0]);
board['setMode']('timeline');
await settle();

// The data change while highlighted (a card gets a scene of the character): the dimming follows.
sel().value = 'JANA';
sel().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
board['data'].beats.find((x: { id: string }) => x.id === N.id)!.sceneId = scenes[0].id;
board['renderMain']();
await settle();
eq('a card gets the character\'s scene: no longer dimmed', [chip(), dimmed('.tl-beat')], ['Zvýrazněno: postava JANA (2 z 3 kartiček)', [B.id]]);

// The count is of the cards the user sees: the lane filter (Akty, Plátno) hides N – said, also to a reader.
board['laneFilter'] = 'lane1';
board['setMode']('acts');
await settle();
eq('lane filter: counted from the shown cards, the hidden lit ones told', [chip(), bar.querySelector('.bb-hl-short')?.textContent], ['Zvýrazněno: postava JANA (1 z 2 kartiček) (další 1 skrytá filtrem linek)', 'JANA (1/2 +1 skryté)']);
board['setMode']('timeline');
await settle();
eq('lane filter: the timeline shows every lane – no note there', chip(), 'Zvýrazněno: postava JANA (2 z 3 kartiček)');
board['laneFilter'] = '';
board['renderMain']();
await settle();

// The chain's card deleted meanwhile (also by a colleague): the highlight ends and it is told.
const d2 = structuredClone(board['data']);
d2.beats = d2.beats.filter((x: { id: string }) => x.id !== A.id);
board.load(d2);
board['hl'] = { kind: 'chain', id: A.id };
board['hlCache'] = undefined;
board['renderMain']();
await settle();
eq('chain card gone: highlight off, nothing dimmed, told', [board['hl'], dimmed('.tl-beat').length, live()], [null, 0, 'Zvýraznění zrušeno – kartička řetězu byla smazána.']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
