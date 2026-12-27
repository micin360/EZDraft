// A menu of a button used by the mouse while writing (#763): after an item, Esc, Tab or a second press the writing goes on
// where it was – the real ScriptEditor and showContextMenu. Who came to the button by the keyboard stays on it. A browser
// focuses the pressed button itself and puts the caret of an editing host at its start: played here, real in /browser.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { MenuItem, MenuOptions } from '../src/contextmenu';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { closeContextMenu, showContextMenu } = await import('../src/contextmenu');
const { ChatView } = await import('../src/chatview');
const { ConflictPanel } = await import('../src/conflictview');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const add = <K extends keyof HTMLElementTagNameMap>(tag: K, id: string, to: HTMLElement = document.body) => {
  const el = document.createElement(tag);
  el.id = id;
  to.append(el);
  return el;
};

const root = add('div', 'script');
root.contentEditable = 'true';
root.tabIndex = 0;
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. HOSPODA - NOC' },
  { id: 'a1', type: 'action', text: 'Petr sedí u okna a pije.' },
  { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
];
ed.load(blocks);
await settle();
const file = add('button', 'file');
const colors = add('button', 'colors');
const note = add('textarea', 'note');
note.value = 'Poznámka ke scéně';
const check = add('input', 'check');
check.type = 'checkbox';

const text = (id: string) => root.querySelector(`[data-id="${id}"]`)!.firstChild!;
const put = (node: Node, a: number, b = a) => {
  const r = document.createRange();
  r.setStart(node, a);
  r.setEnd(node, b);
  const s = document.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};
/** Where the writing would go on: the element, for the script with its selection. */
const at = () => {
  const a = document.activeElement as HTMLElement;
  if (a === note) return ['note', note.selectionStart, note.selectionEnd];
  if (a !== root) return [a.id || a.tagName];
  const r = document.getSelection()!.getRangeAt(0);
  const el = (r.startContainer instanceof Element ? r.startContainer : r.startContainer.parentElement)!.closest<HTMLElement>('[data-id]');
  return ['script', el?.dataset.id, r.startOffset, r.endOffset];
};
/** The script is written in, „sedí“ selected. */
const write = () => {
  root.focus({ preventScroll: true });
  put(text('a1'), 5, 9);
};
const PLACE = ['script', 'a1', 5, 9];

// As a browser does: the caret of an editing host focused by a script is at its start when the selection is elsewhere.
const focus = root.focus.bind(root);
let scrolls = 0;
root.focus = (o?: FocusOptions) => {
  if (!o?.preventScroll) scrolls++;
  focus(o);
  const s = document.getSelection()!;
  if (!s.rangeCount || !root.contains(s.getRangeAt(0).startContainer)) put(text('s1'), 0);
};

const ran: unknown[] = [];
const items: MenuItem[] = [
  { label: 'Uložit', action: () => ran.push(['uložit', ...at()]) },
  { label: 'Uložit jako', submenu: [{ label: 'Soubor', action: () => ran.push(['soubor', ...at()]) }] },
  { label: 'Jinam', action: () => note.focus() },
  { label: 'Okno', action: () => openDialog() },
  { label: 'S tlačítkem', action: () => showContextMenu(0, 0, [{ label: 'Druh' }], { opener: colors }) },
  { label: 'Druhá nabídka', action: () => void Promise.resolve().then(() => showContextMenu(0, 0, [{ label: 'Šablona' }])) },
];
const wire = (b: HTMLElement, opts: MenuOptions = {}) => b.addEventListener('click', () => showContextMenu(0, 0, items, { opener: b, ...opts }));
wire(file);
wire(colors);
const press = (el: HTMLElement, pointerType = 'mouse') => {
  const e = new Event('pointerdown', { bubbles: true });
  Object.assign(e, { pointerType });
  el.dispatchEvent(e);
};
/** Pressed by the mouse (`focuses` false = WebKit: a pressed button takes no focus). */
const mouse = async (el: HTMLElement, pointerType = 'mouse', focuses = true) => {
  press(el, pointerType);
  if (focuses) el.focus();
  el.click();
  await settle();
};
const key = (k: string) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true }));
/** Enter on the focused button. */
const enter = async () => {
  key('Enter');
  (document.activeElement as HTMLElement).click();
  await settle();
};
const item = (label: string) => Array.from(document.querySelectorAll<HTMLElement>('.ctx-item')).find((b) => b.children[0]?.textContent === label || b.textContent === label)!;
const open = () => document.querySelectorAll('.ctx-menu').length;

let dlg: HTMLDialogElement | null = null;
function openDialog() {
  dlg = add('dialog', 'dlg');
  const input = add('input', 'name', dlg);
  dlg.showModal();
  input.focus();
  put(input, 0); // (the selection goes with the focus)
}
/** Closed: the browser focuses what had the focus before, `close` comes after it. */
const closeDialog = (back: HTMLElement | null = root) => {
  back?.focus({ preventScroll: true });
  dlg!.close();
  dlg!.remove();
};

// --- the mouse
for (const [name, b] of [['Soubor', file], ['Barvy', colors]] as const) {
  for (const focuses of [true, false]) {
    write();
    await mouse(b, 'mouse', focuses);
    eq(`${name}: open, the focus in it`, [open(), document.activeElement === item('Uložit')], [1, true]);
    ran.length = 0;
    await mouse(item('Uložit'));
    eq(`${name}: an item – the selection back in the script before its command`, [ran, at(), open()], [[['uložit', ...PLACE]], PLACE, 0]);
    await mouse(b, 'mouse', focuses);
    key('Escape');
    eq(`${name}: Esc – the same`, at(), PLACE);
    await mouse(b, 'mouse', focuses);
    key('Tab');
    eq(`${name}: Tab – the same`, at(), PLACE);
    await mouse(b, 'mouse', focuses);
    await mouse(b, 'mouse', focuses);
    eq(`${name}: a second press closes it – the same`, [at(), open()], [PLACE, 0]);
  }
}
write();
await mouse(file);
await mouse(item('Uložit jako'));
ran.length = 0;
await mouse(item('Soubor'));
eq('an item of a submenu: the script', [ran, at()], [[['soubor', ...PLACE]], PLACE]);
write();
await mouse(file);
await mouse(colors);
key('Escape');
eq('the menu of another button opened from it: the script', at(), PLACE);
write();
showContextMenu(0, 0, [{ label: 'Jiné' }]); // (a right click in the text)
await settle();
await mouse(file);
key('Escape');
eq('a button pressed while the menu of a right click is open: the script', at(), PLACE);
await mouse(file);
(document.activeElement as HTMLElement).blur(); // (a separator pressed)
await mouse(colors);
key('Escape');
eq('… or while the focus has left the menu: the script', at(), PLACE);
note.focus();
note.setSelectionRange(3, 8);
await mouse(file);
await mouse(item('Uložit'));
eq('a text field: its selection', at(), ['note', 3, 8]);
write();
await mouse(file);
await mouse(item('Jinam'));
eq('a command that puts the focus elsewhere wins', at()[0], 'note');
write();
await mouse(file);
await mouse(item('Druhá nabídka'));
eq('a command that opens another menu: the focus in it', document.activeElement === item('Šablona'), true);
key('Escape');
eq('… Esc: the script', at(), PLACE);
await mouse(file);
await mouse(item('S tlačítkem'));
key('Escape');
eq('… also one that has a button of its own: the script', at(), PLACE);
write();
file.click();
await settle();
key('Escape');
eq('the button activated without a press (a screen reader): the button', at(), ['file']);
check.focus();
await mouse(file);
key('Escape');
eq('no text written before: the button', at(), ['file']);
note.focus();
await mouse(file);
note.disabled = true;
key('Escape');
note.disabled = false;
eq('the field takes no focus any more: the button', at(), ['file']);

wire(add('button', 'own'), { returnFocus: check });
write();
await mouse(document.getElementById('own')!);
key('Escape');
eq('a menu with its own place for the focus: there', at(), ['check']);
write();
await mouse(file);
key('ArrowDown');
key('ArrowUp');
await enter();
eq('opened by the mouse, chosen by the keyboard: the script', at(), PLACE);
write();
document.getSelection()!.setBaseAndExtent(text('a1'), 9, text('a1'), 5);
await mouse(file);
key('Escape');
eq('selected backwards: the same way', [at(), document.getSelection()!.focusOffset], [PLACE, 5]);

// --- the script drawn again while the menu was open
write();
await mouse(file);
const old = root.querySelector('[data-id="a1"]')!;
const fresh = old.cloneNode(true);
old.replaceWith(fresh);
key('Escape');
eq('the paragraph drawn again: the caret stays in it, never at the start of the script', at().slice(0, 2), ['script', 'a1']);
write();
await mouse(file);
text('a1').replaceWith(document.createTextNode('Petr sedí u okna a pije.'));
key('Escape');
eq('only its text replaced: the caret at its place, not at the start of the paragraph', [at()[1], Number(at()[2]) > 0], ['a1', true]);

// --- the keyboard
write();
file.focus();
await enter();
key('Escape');
eq('opened by the keyboard, Esc: the button', at(), ['file']);
await enter();
item('Uložit').click();
eq('opened by the keyboard, an item: the button', at(), ['file']);
write();
press(file); // (released elsewhere: no menu)
file.focus();
await enter();
key('Escape');
eq('pressed by the mouse without a click, then opened by the keyboard: the button', at(), ['file']);

// --- a finger
write();
await mouse(file, 'touch');
await mouse(item('Uložit'), 'touch');
eq('touched: the button (the keyboard on the screen stays closed)', at(), ['file']);
write();
await mouse(file, 'touch');
key('Escape');
eq('touched, then Esc on a real keyboard: the script', at(), PLACE);

// --- a dialog opened by the item
write();
await mouse(file);
await mouse(item('Okno'));
eq('a dialog: the focus in it', at(), ['name']);
key('a');
press(dlg!);
closeDialog();
eq('the dialog closed: the selection back in the script', at(), PLACE);
await mouse(file);
await mouse(item('Okno'));
const first = dlg!;
openDialog();
first.close();
first.remove();
eq('a dialog after a dialog: the focus stays in the second one', at(), ['name']);
closeDialog();
eq('… closed: the script', at(), PLACE);
await mouse(file);
await mouse(item('Okno'));
closeDialog(note);
eq('the dialog left the focus elsewhere: it stays there', at()[0], 'note');
write();
await mouse(file);
await mouse(item('Okno'));
put(text('s1'), 0);
root.focus({ preventScroll: true });
dlg!.close();
dlg!.remove();
eq('its command put the caret elsewhere in the script: it stays there', at(), ['script', 's1', 0, 0]);
write();
await mouse(file);
await mouse(item('Uložit'));
key('x'); // writing goes on
put(text('s1'), 0);
openDialog();
closeDialog();
eq('a dialog opened later has nothing to do with the menu', at(), ['script', 's1', 0, 0]);

// --- a panel that gives the focus back (the chat)
const chat = new ChatView({
  messages: () => [],
  writeBlocked: () => null,
  mine: () => false,
  canDelete: () => false,
  names: () => [],
  send: async () => false,
  remove: () => {},
  undo: () => {},
  redo: () => {},
  seen: () => {},
  closed: () => {},
});
if (!chat.el.isConnected) document.body.append(chat.el);
write();
chat.open();
eq('the chat opened: the focus in it', chat.el.contains(document.activeElement), true);
put(document.body, 0);
chat.close();
eq('the chat closed: the selection back in the script', at(), PLACE);
write();
chat.open();
root.focus({ preventScroll: true });
put(text('s1'), 0);
chat.close();
eq('the start of the script clicked while the chat was open: it stays there', at(), ['script', 's1', 0, 0]);
chat.open();
write();
press(chat.el);
chat.el.querySelector('textarea')!.focus();
put(document.body, 0);
chat.close();
eq('written elsewhere while the chat was open, then back in the chat: there', at(), PLACE);
chat.open();
openDialog();
press(document.querySelector('#name')!.parentElement!);
closeDialog(null);
chat.el.querySelector('textarea')!.focus();
chat.close();
eq('a dialog used while the chat was open is no place to go back to', at(), PLACE);

// … and Konflikty sloučení, an item of „Soubor“.
const side = add('aside', 'conflicts');
const conflicts = new ConflictPanel({ panel: side, project: () => newProject([]), goTo: () => {}, resolve: () => null, removeMarker: () => null, bulk: () => ({ done: 0, failed: 0 }), confirm: async () => false, showPanel: () => {}, count: () => {}, readOnly: () => false } as unknown as ConstructorParameters<typeof ConflictPanel>[0]);
write();
conflicts.open(true);
eq('Konflikty opened: the focus in it', side.contains(document.activeElement), true);
put(document.body, 0);
conflicts.open(false);
eq('Konflikty closed: the selection back in the script', at(), PLACE);
conflicts.open(true);
const el = root.querySelector('[data-id="a1"]')!;
text('a1').replaceWith(document.createTextNode('Petr sedí u okna a pije.'));
put(el, 0); // (where the browser leaves the selection of a node replaced)
Object.defineProperty(conflicts['opener']!.range!, 'startContainer', { value: el });
Object.defineProperty(conflicts['opener']!.range!, 'startOffset', { value: 0 });
conflicts.open(false);
eq('the paragraph drawn again while Konflikty were open: the caret at its place in it', [at()[1], Number(at()[2]) > 0], ['a1', true]);
eq('the page never scrolled by the focus given back', scrolls, 0);

// --- a row with a menu of its own by a right click (a note in the Rešerše, #781)
let rows = 0;
const row = add('button', 'row');
row.addEventListener('contextmenu', () => showContextMenu(0, 0, [{ label: 'Otevřít' }], { opener: row }));
let wireOnce: (() => void) | null = null;
row.addEventListener('click', () => (wireOnce ? wireOnce() : rows++));
press(row);
row.dispatchEvent(new Event('contextmenu', { bubbles: true }));
await settle();
eq('a right click on a row: its menu', open(), 1);
press(row);
row.click();
await settle();
eq('the same row clicked: it does its work and the menu is closed', [rows, open()], [1, 0]);
row.dispatchEvent(new Event('contextmenu', { bubbles: true }));
press(row);
row.click();
await settle();
eq('… also when it is clicked before any timer runs', [rows, open()], [2, 0]);
row.dispatchEvent(new Event('contextmenu', { bubbles: true }));
key('Escape');
eq('… and Esc right after the menu opened closes it', open(), 0);
row.dispatchEvent(new Event('contextmenu', { bubbles: true }));
await settle();
press(row);
wireOnce = () => showContextMenu(0, 0, [{ label: 'Jiná' }]);
row.click();
await settle();
eq('… a menu its click opened stays', open(), 1);
wireOnce = null;
key('Escape');
await mouse(file);
press(file); // (let go elsewhere: no click)
press(item('Uložit jako'));
item('Uložit jako').click();
await settle();
eq('a press on the button with no click, then an item with a submenu: the menu stays', open(), 2);
key('Escape');
key('Escape');
await mouse(file);
press(file); // (let go elsewhere again, and on by the keyboard)
key('ArrowDown');
item('Uložit jako').click();
await settle();
eq('… and the item chosen by the keyboard: the menu stays', open(), 2);
key('Escape');
key('Escape');
showContextMenu(0, 0, items, { opener: file });
key('Escape');
await settle();
showContextMenu(0, 0, items, { opener: file });
closeContextMenu();
await settle();
showContextMenu(0, 0, items);
document.dispatchEvent(new Event('scroll'));
eq('a menu closed before its timer leaves no listener behind', open(), 1);
closeContextMenu();
await mouse(file);
await mouse(file);
await mouse(file);
eq('a menu button still opens, closes and opens it', open(), 1);
key('Escape');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
