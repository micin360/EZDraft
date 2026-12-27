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
const { menuCommands } = await import('../src/commands');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const ents = [
  { id: 'anna', kind: 'character', name: 'Anna', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
  { id: 'byt', kind: 'location', name: 'Byt', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
  { id: 'karel', kind: 'character', name: 'Karel', description: '', category: '', aliases: [], images: [], updatedAt: 0 },
];
const host = document.createElement('div');
const bar = document.createElement('div');
bar.className = 'bar-ctx'; // the context bar that scrolls (D-088): its tools may go into „Další ▾“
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
const speak = (id: string, characters: string[]) => ({ index: 0, number: 1, label: '1', id, heading: 'INT. BYT - DEN', start: 0, end: 0, location: '', time: '', characters, synopsis: '', preview: '' });
d.beats.find((b) => b.id === P.id)!.sceneId = 's1';
board.setContext({ scenes: [speak('s1', ['PETR'])] as never, blocks: [], pageSize: 'A4' as never });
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
  const more = bar.querySelector<HTMLElement>('.bb-more')!;
  eq('#291 „Další ▾“ is a menu button, hidden while everything fits (no layout here)', [more.getAttribute('aria-haspopup'), more.hidden], ['menu', true]);
  // A bar 500 px wide; every tool that may move is 100 px, the rest of the bar 300 px.
  const ov = () => board['overflow'] as { el: HTMLElement }[];
  const moved = (el: HTMLElement) => el.hasAttribute('data-overflow');
  Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => 500 });
  Object.defineProperty(bar, 'scrollWidth', { configurable: true, get: () => 300 + 100 * ov().filter((o) => !moved(o.el) && !o.el.hidden).length });
  const tb = bar.firstElementChild as HTMLElement;
  tb.getClientRects = (() => [{}]) as never;
  board['fitToolbar']();
  const label = (el: HTMLElement) => (el.textContent ?? '').trim();
  const shown = () => ov().filter((o) => !moved(o.el) && !o.el.hidden).map((o) => label(o.el));
  eq('#291 too narrow: the least used go first, until the bar fits; „Další ▾“ shown', [label(ov()[0].el), moved(ov()[0].el), shown().length <= 2, shown().includes('+ Linka'), more.hidden], ['Treatment a bible', true, true, true, false]);
  const cmds = menuCommands(board.overflowItems(), 'Beat Board – lišta', 'bar:beats');
  const outlineCmd = cmds.find((c) => c.label === 'Osnova…');
  eq('#291 the command palette offers the moved tools (not those in the bar), with their shortcut (#302)', [cmds.some((c) => c.label === 'Treatment a bible…'), outlineCmd?.keys, cmds.some((c) => c.label === '+ Linka')], [true, 'Ctrl+P', false]);
  more.click();
  await settle();
  eq('#291 the menu: the moved tools in the bar’s order, the PDF shortcut kept', menuText().includes('Export pro tým…Osnova…Ctrl+PTreatment a bible…'), true);
  await closeMenus();
  eq('#291 Esc: the focus back on „Další ▾“', focused() === more, true);
  board['fitToolbar']();
  eq('#291 measured again (still too narrow): „Další ▾“ keeps the focus', [focused() === more, more.hidden], [true, false]);
  Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => 5000 });
  board['fitToolbar']();
  eq('#291 wide again: everything back in the bar, „Další ▾“ hidden, its focus to a tool back in the bar', [ov().some((o) => moved(o.el)), more.hidden, focused()?.tagName, bar.contains(focused())], [false, true, 'BUTTON', true]);
  // „podle děje“ without a chronology: „Zrušit pořadí děje“ hides itself – never shown or offered by „Další ▾“ (G4).
  board['setOrder']('story');
  await settle();
  const clear = () => bar.querySelector<HTMLElement>('.bb-chrono-clear');
  Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => 500 });
  board['fitToolbar']();
  eq('#291 a tool hidden on its own stays hidden and is not in the menu', [!!clear(), clear()?.hidden, board['moreItems']().some((i: { label: string }) => i.label.startsWith('Zrušit pořadí'))], [true, true, false]);
  board['setOrder']('script');
  Object.defineProperty(bar, 'clientWidth', { configurable: true, get: () => 5000 });
  await settle();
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
  await key(block(), { key: 'Escape' });
  eq('#292 Esc: nothing selected, the focus stays on the block', [board['sel'], focused() === block()], [null, true]);
  await key(block(), { key: 'Delete' });
  eq('#292 Delete deletes it, the focus to the board', [host.querySelector('.tl-seq'), focused() === host], [null, true]);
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
  eq('#293 after adding a character: tagged, the focus back on „+ Postava ▾“', [tagsOf(board['data'], P.id)?.e, focused()?.dataset.tagKey], [['anna'], 'add-char']);
  // H on the new tag's ×: the value changes, the focus stays there.
  host.querySelector<HTMLElement>('[data-tag-key="e:anna"]')!.focus();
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
  eq('#293 the last place added („+ Místo ▾“ disabled): the focus on its ×', focused()?.dataset.tagKey, 'e:byt');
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
  board['keyAt'] = -Infinity; // no key lately: a long press (touch, pen)
  z.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 }));
  await settle();
  eq('#294 a long press in the inspector keeps the system’s menu', menuText(), '');
  z.dispatchEvent(new KeyboardEvent('keydown', { key: 'Control', ctrlKey: true, bubbles: true, cancelable: true }));
  z.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }));
  await settle();
  eq('#294 Ctrl+click (macOS) in the inspector keeps the system’s menu', menuText(), '');
  eq('#294 the palette’s „Menu kartičky“ is offered with a card selected', board.canCardMenu(), true);
  eq('#294 the palette’s „Menu kartičky“ opens the card’s menu', [board.cardMenu(), (await settle(), menuText().includes('Upravit v inspektoru'))], [true, true]);
  await closeMenus();
  eq('#294 the card’s tooltip names the shortcut', card().title.includes('Ctrl+Enter (Shift+F10): menu'), true);
}

// ------------------------------------------------------------------ #296 the Bible changes while a character is lit (G4)
{
  await closeMenus();
  const sel = () => bar.querySelector<HTMLSelectElement>('.bb-char-filter')!;
  board['setHighlight']({ kind: 'character', name: 'PETR' });
  await settle();
  eq('#296 a speaker without the Bible: its own choice', sel().value, 'c:PETR');
  ents.push({ id: 'petr', kind: 'character', name: 'Petr', description: '', category: '', aliases: [], images: [], updatedAt: 0 });
  board['render']();
  await settle();
  const petrs = [...sel().options].filter((o) => /PETR|Petr/.test(o.textContent ?? ''));
  eq('#296 … becomes a Bible character: one choice, selected, no stale duplicate', [sel().value, petrs.length], ['p:petr', 1]);
  ents.pop();
  board['render']();
  await settle();
  eq('#296 … and back when the Bible character is deleted', sel().value, 'c:PETR');
}

// ------------------------------------------------------------------ #781 a comment written while a shared project is being joined
{
  board['select']({ kind: 'beat', id: P.id });
  const field = () => host.querySelector<HTMLTextAreaElement>('.thread-input')!;
  const ta = field();
  ta.focus();
  ta.value = 'Začátek a konec';
  ta.dispatchEvent(new Event('input', { bubbles: true }));
  ta.setSelectionRange(9, 9);
  board.setReadOnly(false);
  eq('#781 the same rights told again: nothing drawn under the comment', field() === ta && document.activeElement === ta, true);
  for (const [what, change] of [['read-only', () => board.setReadOnly(true)], ['writable again', () => board.setReadOnly(false)], ['the canvas locked', () => board.setCanvasLock({ text: 'Zamčeno' } as never)], ['… unlocked', () => board.setCanvasLock(null)]] as const) {
    change();
    eq(`#781 ${what}: the comment is written on at its place`, [document.activeElement === field(), field().value, field().selectionStart], [true, 'Začátek a konec', 9]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
