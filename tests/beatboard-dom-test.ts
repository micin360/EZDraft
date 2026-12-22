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

eq('select: the characters of the script and the lines with cards', [...sel().options].map((o) => o.textContent), ['Zvýraznit: nic', 'Zvýraznit postavu: JANA', 'Zvýraznit postavu: PETR', 'Zvýraznit linku: A-linka', 'Zvýraznit linku: B-linka']);
sel().value = 'c:JANA';
sel().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
eq('character: the chip, the count and the live region', [chip(), live()], ['Zvýrazněno: postava JANA (1 z 3 kartiček)', 'Zvýrazněno: postava JANA (1 z 3 kartiček)']);
eq('character: dimmed on the timeline (B speaks no JANA, N has no scene)', dimmed('.tl-beat').sort(), [B.id, N.id].sort());
const nEl = host.querySelector<HTMLElement>(`.tl-beat[data-beat="${N.id}"]`)!;
eq('character: a dimmed card – aria-description and its reason', [nEl.getAttribute('aria-description')?.split('. ')[0], /nemá scénu/.test(nEl.title)], ['mimo zvýraznění', true]);
eq('character: a lit card is not dimmed', host.querySelector(`.tl-beat[data-beat="${A.id}"]`)!.getAttribute('aria-description')?.includes('mimo zvýraznění'), false);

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
sel().value = 'c:JANA';
sel().dispatchEvent(new Event('change', { bubbles: true }));
await settle();
board['data'].beats.find((x: { id: string }) => x.id === N.id)!.sceneId = scenes[0].id;
board['renderMain']();
await settle();
eq('a card gets the character\'s scene: no longer dimmed', [chip(), dimmed('.tl-beat')], ['Zvýrazněno: postava JANA (2 z 3 kartiček)', [B.id]]);

// The count is of the cards the user sees: the lane filter hides N – said, also to a reader.
board['laneFilter'] = 'lane1';
board['setMode']('acts');
await settle();
eq('lane filter: counted from the shown cards, the hidden lit ones told', [chip(), bar.querySelector('.bb-hl-short')?.textContent], ['Zvýrazněno: postava JANA (1 z 2 kartiček) (další 1 skrytá filtrem linek)', 'JANA (1/2 +1 skryté)']);
board['setMode']('timeline');
await settle();
// The filter holds on the timeline too (#195): its rows of other lanes are hidden, counted the same.
eq('lane filter on the timeline: counted from the shown cards', chip(), 'Zvýrazněno: postava JANA (1 z 2 kartiček) (další 1 skrytá filtrem linek)');
eq('lane filter on the timeline: only the shown lane has a row', [...host.querySelectorAll<HTMLElement>('.tl-lane')].map((r) => r.dataset.lane), ['lane1']);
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

// #172, D-120: names and labels typed in the inspector – no bidi controls or zero-width characters
// (a ZWJ inside an emoji stays), trailing spaces kept while typing; a link label counted in characters.
{
  const typeIn = (f: HTMLInputElement, v: string) => {
    f.value = v;
    f.dispatchEvent(new Event('input', { bubbles: true }));
    f.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const B2 = board['data'].beats[0];
  board['select']({ kind: 'beat', id: B2.id });
  await settle();
  typeIn(host.querySelector<HTMLInputElement>('.bb-title-input')!, '\u202EVelký\u200B třesk 👨\u200D👩\u200D👧 ');
  await settle();
  eq('card title: no bidi or zero-width characters, the emoji family kept, a space at the end kept while typing', board['data'].beats[0].title, 'Velký třesk 👨\u200D👩\u200D👧 ');
  const area = host.querySelector<HTMLTextAreaElement>('.bb-area')!;
  area.value = 'První\u200B řádek\n\tDruhý\u202E řádek';
  area.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  eq('card description (multi-line): invisible characters removed, line breaks and tabs kept', board['data'].beats[0].text, 'První řádek\n\tDruhý řádek');
  const ta = host.querySelector<HTMLTextAreaElement>('.thread-input')!;
  const nm = host.querySelector<HTMLInputElement>('.thread-form input, input[aria-label="Vaše jméno"]');
  if (nm) nm.value = 'Tester\u200B';
  ta.value = 'Komentář\u202E\nna dva řádky\u200B';
  ta.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  await settle();
  const cm = board['data'].beats[0].comments.at(-1);
  eq('card comment (multi-line): invisible characters removed, line break kept', cm?.text, 'Komentář\nna dva řádky');
  const lane = board['data'].lanes[0];
  board['select']({ kind: 'lane', id: lane.id });
  await settle();
  typeIn(host.querySelector<HTMLInputElement>('.bb-title-input')!, 'A\u2066-linka\u2069');
  await settle();
  eq('lane name: cleaned', board['data'].lanes[0].name, 'A-linka');
  const act = board['data'].acts[0];
  board['select']({ kind: 'act', id: act.id });
  await settle();
  typeIn(host.querySelector<HTMLInputElement>('.bb-title-input')!, '\uFEFFAkt\u200E 1');
  await settle();
  eq('act name: cleaned', board['data'].acts[0].name, 'Akt 1');
  // A link label: maxLength only a size cap, 60 flags fit, the 61st is cut.
  const d3 = board['data'];
  const x = newBeat(d3, 'lane1', 40, { title: 'X', length: 5 });
  const y = newBeat(d3, 'lane1', 50, { title: 'Y', length: 5 });
  addLink(d3, x.id, y.id, 'cause');
  board.load(d3);
  board['select']({ kind: 'beat', id: x.id });
  await settle();
  const lab = host.querySelector<HTMLInputElement>('.bb-link-label')!;
  eq('link label: maxLength is only the size cap', lab.maxLength, 600);
  typeIn(lab, '\u202E' + '🇨🇿'.repeat(61));
  await settle();
  const k = Object.keys(board['data'].canvas.links!).find((id) => board['data'].canvas.links![id].f === x.id)!;
  eq('link label: 60 flags stored, no bidi control', board['data'].canvas.links![k].l, '🇨🇿'.repeat(60));
  eq('link label: the field itself keeps 60 flags (the 61st is cut there)', lab.value, '🇨🇿'.repeat(60));
}

// #257: highlight by the tags of cards – Bible characters and places, story values, lines with their
// further cards; the select's groups, the chip, the dimmed cards and why (tooltip), Esc off.
{
  const { setEntity, setValue, setExtraLine } = await import('../src/beattags');
  const ents = [
    { id: 'anna', kind: 'character', name: 'Anna', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
    { id: 'byt', kind: 'location', name: 'Byt', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
    { id: 'nikdo', kind: 'character', name: 'Nikdo', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
  ];
  const h2 = document.createElement('div');
  const bar2 = document.createElement('div');
  document.body.append(bar2, h2);
  const b2 = new BeatBoard(h2, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, entities: () => ents as never }, bar2);
  const d = emptyBoard();
  const P = newBeat(d, 'lane1', 0, { title: 'P', length: 5 });
  const Q = newBeat(d, 'lane2', 10, { title: 'Q', length: 5 });
  const R = newBeat(d, 'lane1', 20, { title: 'R', length: 5 });
  setEntity(d, P.id, 'anna', true);
  setEntity(d, Q.id, 'byt', true);
  setValue(d, P.id, '+-');
  setValue(d, R.id, '-');
  setExtraLine(d, R.id, 'lane2', true);
  b2.load(d);
  b2.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
  b2.setVisible(true);
  await settle();
  const sel2 = () => bar2.querySelector<HTMLSelectElement>('.bb-char-filter')!;
  const chip2 = () => bar2.querySelector('.bb-hl-chip .bb-hl-long')?.textContent ?? null;
  const dim2 = () => [...h2.querySelectorAll<HTMLElement>('.tl-beat.dim')].map((e) => e.dataset.beat).sort();
  const pick = async (v: string) => {
    sel2().value = v;
    sel2().dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
  };
  eq('tags select: groups only for what cards carry (no script characters, a Bible name on no card left out)', [...sel2().querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.textContent)]), [
    ['Postavy', ['Zvýraznit postavu: Anna']],
    ['Místa ze štítků', ['Zvýraznit místo: Byt']],
    ['Hodnota příběhu', ['Zvýraznit hodnotu: \u2212 záporná', 'Zvýraznit hodnotu: \u00b1 smíšená']],
    ['Linky (i další)', ['Zvýraznit linku: A-linka', 'Zvýraznit linku: B-linka']],
  ]);
  eq('tags select: the first option and the label', [sel2().options[0].textContent, sel2().getAttribute('aria-label'), sel2().disabled], ['Zvýraznit: nic', 'Zvýraznit – ostatní kartičky se ztlumí', false]);
  // One choice per character (#296): a Bible character lights its scenes and its tags – no „(štítek)“.
  await pick('p:anna');
  eq('character (tag): chip, dimmed, reason', [chip2(), dim2(), h2.querySelector<HTMLElement>(`.tl-beat[data-beat="${Q.id}"]`)!.title.includes('Mimo zvýraznění: kartička nemá scénu ve scénáři ani štítek postavy Anna.')], ['Zvýrazněno: postava Anna (1 z 3 kartiček)', [Q.id, R.id].sort(), true]);
  await pick('e:byt');
  eq('place tag: chip and dimmed', [chip2(), dim2()], ['Zvýrazněno: místo Byt (štítek) (1 z 3 kartiček)', [P.id, R.id].sort()]);
  await pick('v:-');
  eq('value: chip and dimmed (± is not −)', [chip2(), dim2(), sel2().value], ['Zvýrazněno: hodnota \u2212 (záporná) (1 z 3 kartiček)', [P.id, Q.id].sort(), 'v:-']);
  await pick(`l:${Q.laneId}`);
  const pNote = h2.querySelector<HTMLElement>(`.tl-beat[data-beat="${P.id}"]`)!.title;
  eq('line: its own and further cards lit, the reason', [chip2(), dim2(), pNote.includes('nemá tuto linku ani jako další (linka B-linka (i další linky))')], ['Zvýrazněno: linka B-linka (i další linky) (2 z 3 kartiček)', [P.id], true]);
  // The last card loses the value meanwhile: still selected, 0 cards, nothing crashes.
  await pick('v:-');
  setValue(b2['data'], R.id, '');
  b2['hlCache'] = undefined;
  b2['renderMain']();
  await settle();
  eq('value gone from all cards: kept selected with 0 cards', [sel2().value, chip2()], ['v:-', 'Zvýrazněno: hodnota \u2212 (záporná) (0 z 3 kartiček)']);
  await pick('');
  eq('"nic": highlight off', [chip2(), dim2()], [null, []]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
