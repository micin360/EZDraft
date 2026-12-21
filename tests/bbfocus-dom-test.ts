// Beat Board from the keyboard after the manual tests of #254 / #260 (#291–#294): „Další ▾“ holds the tools
// the bar has no room for; a clicked sequence keeps the focus (its keys act at once); H works on the
// inspector's buttons and adding a character keeps the focus on „+ Postava ▾“; Ctrl+Enter (and Shift+F10 on
// a button of the inspector) opens the card's menu. The real BeatBoard in a DOM.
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
const { addSequence } = await import('../src/sequences');
const { tagsOf } = await import('../src/beattags');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const ents = [
  { id: 'anna', kind: 'character', name: 'Anna', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
  { id: 'byt', kind: 'location', name: 'Byt', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
];
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(
  host,
  { change: () => {}, openScene: () => {}, exportTeam: () => {}, exportOutline: () => {}, exportTreatment: () => {}, toggleSplit: () => {}, createScene: () => null, entities: () => ents as never },
  bar,
);
const d = emptyBoard();
const P = newBeat(d, 'lane1', 1, { title: 'P', length: 3 });
newBeat(d, 'lane1', 30, { title: 'Q', length: 3 });
const seqId = addSequence(d, d.acts[0].id, 0, 10, 'Útěk z města')!;
board.load(d);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const menuText = () => [...document.querySelectorAll('[role="menu"]')].map((m) => m.textContent ?? '').join(' | ');
const closeMenus = async () => {
  document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await settle();
};
const key = async (el: Element, init: KeyboardEventInit) => {
  el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  await settle();
};
const focused = () => document.activeElement as HTMLElement | null;

// ------------------------------------------------------------------ #291 „Další ▾“
{
  const more = bar.querySelector<HTMLElement>('.bb-more');
  eq('#291 „Další ▾“ is a menu button, hidden while everything fits (no scrolling bar here)', [!!more, more?.getAttribute('aria-haspopup'), more?.hidden], [true, 'menu', true]);
  // As fitToolbar does when the bar is too narrow: the least used go first.
  const ov = board['overflow'] as { el: HTMLElement }[];
  const label = (el: HTMLElement) => (el.textContent ?? '').trim();
  eq('#291 the order they go: the exports first, the „+“ tools last', [label(ov[0].el), label(ov[1].el), label(ov[2].el), label(ov[ov.length - 1].el)], ['Treatment a bible', 'Osnova', 'Export pro tým', '+ Linka']);
  ov[0].el.hidden = ov[1].el.hidden = ov[2].el.hidden = true;
  more!.hidden = false;
  more!.click();
  await settle();
  eq('#291 the menu: the hidden tools in the bar’s order, with the PDF shortcut', menuText().includes('Export pro tým…Osnova…Ctrl+PTreatment a bible…'), true);
  await closeMenus();
  board['fitToolbar']();
  eq('#291 nothing hidden again where the bar does not scroll', [ov.some((o) => o.el.hidden), more!.hidden], [false, true]);
}

// ------------------------------------------------------------------ #292 a clicked sequence keeps the focus
{
  const block = () => host.querySelector<HTMLElement>(`.tl-seq[data-seq="${seqId}"]`)!;
  block().click();
  await settle();
  eq('#292 click: the sequence selected, the focus on its (redrawn) block', [board['sel'], focused() === block()], [{ kind: 'seq', id: seqId }, true]);
  const left = block().style.left;
  await key(block(), { key: 'ArrowRight', altKey: true });
  eq('#292 Alt+→ right after the click moves it, the focus stays', [block().style.left !== left, focused() === block()], [true, true]);
  await key(block(), { key: 'Delete' });
  eq('#292 Delete right after the click deletes it', host.querySelector('.tl-seq'), null);
}

// ------------------------------------------------------------------ #293 H on the inspector's buttons
const card = () => host.querySelector<HTMLElement>(`.tl-beat[data-beat="${P.id}"]`)!;
{
  board['select']({ kind: 'beat', id: P.id });
  await settle();
  const add = () => host.querySelector<HTMLButtonElement>('[data-tag-key="add-char"]')!;
  add().focus();
  add().click();
  await settle();
  const anna = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.includes('Anna'))!;
  anna.click();
  await settle();
  eq('#293 after adding a character: tagged, the focus on „+ Postava ▾“ (disabled: all added) → the new tag’s ×', [tagsOf(board['data'], P.id)?.e, focused()?.dataset.tagKey], [['anna'], 'e:anna']);
  await key(focused()!, { key: 'h' });
  eq('#293 H on that button: the next story value, the focus stays', [tagsOf(board['data'], P.id)?.v, focused()?.dataset.tagKey], ['+', 'e:anna']);
  await key(focused()!, { key: 'H', shiftKey: true });
  eq('#293 Shift+H: back', [tagsOf(board['data'], P.id)?.v ?? '', focused()?.dataset.tagKey], ['', 'e:anna']);
  const placeAdd = host.querySelector<HTMLButtonElement>('[data-tag-key="add-place"]')!;
  placeAdd.focus();
  placeAdd.click();
  await settle();
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((m) => m.textContent?.includes('Byt'))!.click();
  await settle();
  eq('#293 a place added: the focus on the next enabled add button or its ×', focused()?.dataset.tagKey, 'e:byt');
  const title = host.querySelector<HTMLInputElement>('input.bb-title-input')!;
  title.focus();
  const v = tagsOf(board['data'], P.id)?.v ?? '';
  await key(title, { key: 'h' });
  eq('#293 H in a text field types (no story value)', tagsOf(board['data'], P.id)?.v ?? '', v);
}

// ------------------------------------------------------------------ #294 the card's menu from the keyboard
{
  const x = host.querySelector<HTMLElement>('[data-tag-key="e:anna"]')!;
  x.focus();
  await key(x, { key: 'Enter', ctrlKey: true });
  eq('#294 Ctrl+Enter on a button of the inspector: the card’s menu', menuText().includes('Upravit v inspektoru'), true);
  await closeMenus();
  eq('#294 Esc: the focus back on that button', focused() === host.querySelector('[data-tag-key="e:anna"]'), true);
  const y = host.querySelector<HTMLElement>('[data-tag-key="e:anna"]')!;
  // The key and the system's menu event right after it (as the browser sends them).
  y.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }));
  y.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 }));
  await settle();
  eq('#294 Shift+F10 (the system’s menu event) on a button of the inspector: the card’s menu', menuText().includes('Upravit v inspektoru'), true);
  await closeMenus();
  host.focus();
  await key(host, { key: 'Enter', ctrlKey: true });
  eq('#294 Ctrl+Enter on the board with a card selected', menuText().includes('Upravit v inspektoru'), true);
  await closeMenus();
  card().focus();
  await key(card(), { key: 'Enter', ctrlKey: true });
  eq('#294 Ctrl+Enter on the focused card (not its inspector)', [menuText().includes('Upravit v inspektoru'), board['host'].classList.contains('has-inspector')], [true, true]);
  await closeMenus();
  const title = host.querySelector<HTMLInputElement>('input.bb-title-input')!;
  title.focus();
  await key(title, { key: 'Enter', ctrlKey: true });
  eq('#294 Ctrl+Enter in a text field: no menu', menuText(), '');
  const z = host.querySelector<HTMLElement>('[data-tag-key="e:anna"]')!;
  z.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
  await settle();
  eq('#294 a right click in the inspector keeps the system’s menu (none of ours)', menuText(), '');
  eq('#294 the card’s tooltip names the shortcut', card().title.includes('Ctrl+Enter (Shift+F10): menu'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
