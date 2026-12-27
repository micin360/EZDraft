// A dialog closed (#781): who was writing goes on exactly where they were. The browser alone gives back the focus with
// the caret lost (measured in Chromium: the field focused, its selection 0–0) – so does the stand-in for it here.
import { settle } from './dom-setup';
const { giveBack, holdFocus, keepsCaret, noteFocus, openModal, typingTarget } = await import('../src/focusreturn');
const { chooseAction, promptText } = await import('../src/promptdialog');
const { ask } = await import('../src/fileio');
const { mayLose, maySwitch } = await import('../src/closing');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// As a browser: the element focused before a modal dialog gets the focus back, its caret at the start; `close` comes later.
const before = new WeakMap<HTMLDialogElement, Element | null>();
const proto = HTMLDialogElement.prototype;
proto.showModal = function () {
  if (this.open) throw new Error('InvalidStateError');
  before.set(this, document.activeElement);
  this.setAttribute('open', '');
  (this.querySelector('input, button') as HTMLElement | null)?.focus();
};
proto.close = function (v?: string) {
  if (!this.open) return;
  this.removeAttribute('open');
  if (v !== undefined) this.returnValue = v;
  const el = before.get(this) as HTMLElement | null;
  if (el?.isConnected && el !== document.body) {
    el.focus();
    if (el instanceof HTMLTextAreaElement) el.setSelectionRange(0, 0);
    else if (el.isContentEditable) document.getSelection()!.collapse(el, 0);
  } else (document.activeElement as HTMLElement | null)?.blur();
  setTimeout(() => this.dispatchEvent(new Event('close')), 0);
};
/** Esc: the browser closes the dialog itself, no code of the app runs until its `close`. */
const esc = async () => {
  proto.close.call([...document.querySelectorAll<HTMLDialogElement>('dialog')].filter((d) => d.open).pop()!);
  await settle(10);
};
const dlg = () => document.querySelector<HTMLDialogElement>('dialog[open]')!;
const button = (text: string) => [...dlg().querySelectorAll('button')].find((b) => b.textContent === text)!;

const TEXT = 'Začátek a konec';
const comment = (id = 'k1', value = TEXT) => {
  const form = document.createElement('form');
  form.dataset.draft = id;
  const ta = document.createElement('textarea');
  ta.className = 'thread-input';
  ta.value = value;
  form.append(ta);
  document.body.append(form);
  return ta;
};
const at = () => {
  const a = document.activeElement as HTMLTextAreaElement;
  return a?.tagName === 'TEXTAREA' ? [a.value, a.selectionStart, a.selectionEnd] : [a?.id || a?.tagName];
};
const press = (el: Element, pointerType = 'mouse') => {
  const e = new Event('pointerdown', { bubbles: true }) as Event & { pointerType: string };
  Object.defineProperty(e, 'pointerType', { value: pointerType });
  el.dispatchEvent(e);
};

let ta = comment();
const write = (s = 9, e = s) => {
  ta.focus();
  ta.setSelectionRange(s, e);
};

// --- every way a dialog closes
write();
let name = promptText('Název', 'Název', '', 'Uložit');
eq('the name is asked for: the focus in the dialog', dlg().contains(document.activeElement), true);
button('Zrušit').click();
eq('„Zrušit“: the caret back at once', at(), [TEXT, 9, 9]);
eq('… nothing chosen', await name, null);
write(3, 9);
name = promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('Esc: the selection back', [at(), await name], [[TEXT, 3, 9], null]);
write();
let seen: unknown;
void chooseAction('Otázka', 'Text', [{ value: 'a', label: 'Ano' }]).then((v) => (seen = [v, at()]));
dlg().querySelector('form')!.requestSubmit(button('Ano'));
proto.close.call(dlg() ?? document.createElement('dialog'));
await settle(10);
eq('a choice confirmed: the caret is back before anything is done with it', seen, ['a', [TEXT, 9, 9]]);

// --- one after another, one over another
write();
name = promptText('První', 'Název', '', 'Uložit');
dlg().close();
const second = promptText('Druhý', 'Název', '', 'Uložit');
await settle(10);
eq('the next question opened at once: the focus stays in it', dlg()?.getAttribute('aria-label'), 'Druhý');
await esc();
eq('… closed: the caret', at(), [TEXT, 9, 9]);
await Promise.all([name, second]);
write();
name = promptText('Dole', 'Název', 'abc', 'Uložit');
const input = dlg().querySelector('input')!;
input.setSelectionRange(1, 1);
const over = chooseAction('Nahoře', 'Text', [{ value: 'a', label: 'Ano' }]);
await esc();
eq('a question over a dialog closed: back in the dialog, at its caret', [document.activeElement === input, input.selectionStart], [true, 1]);
eq('… the field under it is still the one written in', typingTarget() === ta, true);
eq('… and a view in the dialog knows its own field', typingTarget(dlg()) === input, true);
await esc();
eq('… then the dialog: the caret of the field', at(), [TEXT, 9, 9]);
await Promise.all([name, over]);

// --- the view under the dialog
write();
void promptText('Název', 'Název', '', 'Uložit');
eq('a view knows the field is written in while the question is open', typingTarget() === ta, true);
await esc();
ta.blur();
eq('… and no more after it', typingTarget() === ta, false);
write();
void promptText('Název', 'Název', '', 'Uložit');
ta.value = `Nově: ${TEXT}`;
await esc();
eq('a colleague wrote in front of it meanwhile: between the same words', at(), [`Nově: ${TEXT}`, 15, 15]);
ta.value = TEXT;
const other = comment('k2');
write();
void promptText('Název', 'Název', '', 'Uložit');
ta.form!.remove();
ta = comment();
await esc();
eq('the field drawn anew: the same place in the new one, not in the one of another card', [document.activeElement === ta, at()], [true, [TEXT, 9, 9]]);
write();
void promptText('Název', 'Název', '', 'Uložit');
ta.form!.remove();
await esc();
eq('the field gone: no other field gets the focus', document.activeElement === other, false);
ta = comment();
write();
void promptText('Název', 'Název', '', 'Uložit');
ta.form!.remove();
ta = comment('k1', 'Jiný text');
await esc();
eq('another text in the new field: it is not taken for the same one', document.activeElement === ta, false);
ta.value = TEXT;

// --- an editing host
const host = document.createElement('div');
host.contentEditable = 'true';
host.tabIndex = 0;
host.className = 'host';
const lines = () => {
  host.innerHTML = '<div>Petr vaří.</div><div>Jana <b>spí</b> dál.</div>';
};
lines();
document.body.append(host);
const put = (node: Node, n: number) => document.getSelection()!.collapse(node, n);
const spot = () => {
  const r = document.getSelection()!.getRangeAt(0);
  return [document.activeElement?.className, r.startContainer.textContent, r.startOffset];
};
host.focus();
put(host.querySelector('b')!.firstChild!, 2);
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('an editing host: the caret in its text', spot(), ['host', 'spí', 2]);
void promptText('Název', 'Název', '', 'Uložit');
const copy = host.cloneNode(true) as HTMLElement;
host.replaceWith(copy);
await esc();
eq('… drawn anew: the same place', [document.activeElement === copy, spot()], [true, ['host', 'spí', 2]]);
let backs = 0;
keepsCaret(copy, { seen: () => {}, back: () => void backs++ });
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('a host that knows its caret puts it back itself', backs, 1);
copy.remove();

// --- the button it was opened by
const b = document.createElement('button');
b.id = 'open';
document.body.append(b);
const opens = (type?: string) => {
  if (type) press(b, type);
  b.focus();
  void promptText('Název', 'Název', '', 'Uložit');
};
write();
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
opens();
await esc();
eq('by the keyboard from a button: the button', at(), ['open']);
write();
opens('mouse');
await esc();
eq('the button pressed by the mouse while writing: the text', at(), [TEXT, 9, 9]);
write();
opens('touch');
await esc();
eq('… by a finger: the button (no keyboard on the screen)', at(), ['open']);
write();
press(b);
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
opens();
await esc();
eq('… a key used since: the button', at(), ['open']);
write();
press(b);
b.focus();
void promptText('Název', 'Název', '', 'Uložit');
ta.form!.remove();
await esc();
eq('… the field gone meanwhile: the button', at(), ['open']);
ta = comment();

// --- moved on purpose
write();
void promptText('Název', 'Název', '', 'Uložit');
const d1 = dlg();
d1.close();
other.focus();
other.setSelectionRange(2, 2);
await settle(10);
eq('the app moved the focus after closing it: it stays there', [document.activeElement === other, other.selectionStart], [true, 2]);
write();
const again = document.createElement('dialog');
document.body.append(again);
openModal(again);
again.close();
await settle(10);
ta.setSelectionRange(1, 1);
write(4);
openModal(again);
again.close();
await settle(10);
eq('the same dialog opened again: the place of the second time', at(), [TEXT, 4, 4]);
eq('its own `close` is as it was', Object.hasOwn(again, 'close'), false);
again.remove();

// --- questions of the system: the page keeps its focus
write();
window.confirm = () => {
  ta.setSelectionRange(2, 2);
  return false;
};
await ask('Opravdu?');
eq('a field still focused keeps its caret itself', at(), [TEXT, 2, 2]);
write();
window.confirm = () => {
  ta.form!.remove();
  ta = comment();
  return false;
};
await ask('Opravdu?');
eq('drawn anew under the question: the same place in the new field', [document.activeElement === ta, at()], [true, [TEXT, 9, 9]]);
write();
press(b);
b.focus();
window.confirm = () => true;
eq('asked by a button pressed by the mouse: the text', [await ask('Opravdu?'), at()], [true, [TEXT, 9, 9]]);

// --- another project refused
const refuse = { unsent: () => ['neodeslaný komentář'], ask: async () => (ta.blur(), false) };
write();
eq('unsent text, another project refused: the caret', [await mayLose(refuse), at()], [false, [TEXT, 9, 9]]);
write();
const step = async () => {
  ta.form!.remove();
  ta = comment();
  return false;
};
eq('… refused by a later step that drew the field anew', [await maySwitch({ ...refuse, unsent: () => [] }, false, [step]), at()], [false, [TEXT, 9, 9]]);
write();
const typed = async () => {
  ta.setSelectionRange(12, 12);
  return false;
};
await maySwitch({ ...refuse, unsent: () => [] }, false, [typed]);
eq('… who wrote on meanwhile stays where they are', at(), [TEXT, 12, 12]);

// --- held only while it lasts
write();
let on = true;
const back = holdFocus(() => on);
ta.blur();
eq('held', typingTarget() === ta, true);
on = false;
eq('… its dialog closed already: not held', typingTarget() === ta, false);
back();
ta.blur();
back();
eq('given back once only', document.activeElement === ta, false);
giveBack(noteFocus());
eq('nothing noted: nothing done', document.activeElement === ta, false);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
