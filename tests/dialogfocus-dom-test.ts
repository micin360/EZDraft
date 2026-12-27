// A dialog closed (#781): who was writing goes on exactly where they were. The browser alone gives back the focus with
// the caret lost (measured in Chromium: the field focused, its selection 0–0) – so does the stand-in for it here.
import { readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readProjectFile } from './css-util';
import { settle } from './dom-setup';
const { aroundField, captureFocus, giveBack, holdFocus, keepsCaret, noteFocus, openModal, releaseFocus, typingTarget } = await import('../src/focusreturn');
const { chooseAction, promptText } = await import('../src/promptdialog');
const { ask, notify } = await import('../src/fileio');
const { mayLose, maySwitch } = await import('../src/closing');
const { waitingModal } = await import('../src/cloud/waiting');
const { NoteEditor } = await import('../src/noteeditor');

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
/** Esc: the browser asks (`cancel`; `asks` false = it may not be stopped) and closes the dialog itself – `close` comes only later. */
const escNow = (asks = true) => {
  const d = [...document.querySelectorAll<HTMLDialogElement>('dialog')].filter((x) => x.open).pop()!;
  if (d.dispatchEvent(new Event('cancel', { cancelable: asks }))) proto.close.call(d);
};
const esc = async () => {
  escNow();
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
name = promptText('Název', 'Název', '', 'Uložit');
escNow();
eq('… in the same step, a key pressed right after has its caret (#794)', [document.querySelector('dialog[open]'), at()], [null, [TEXT, 9, 9]]);
ta.setSelectionRange(4, 4); // (written on before the browser tells of the closing)
eq('… nothing chosen', await name, null);
await settle(10);
eq('… and the caret is not moved again', at(), [TEXT, 4, 4]);
write();
name = promptText('Název', 'Název', '', 'Uložit');
escNow(false);
eq('Esc that cannot be stopped (a second one in a row): the caret back at once too', [at(), await name], [[TEXT, 9, 9], null]);
await settle(10);
write();
const waited = waitingModal('Ukládám…');
escNow();
eq('Esc does not close what is waited for', !!dlg(), true);
escNow(false);
await settle(10);
eq('… not even one that cannot be stopped: it is back', !!dlg(), true);
waited();
eq('… done: the caret', [dlg(), at()], [null, [TEXT, 9, 9]]);
await settle(10);
write();
name = promptText('Dole', 'Název', 'abc', 'Uložit');
dlg().querySelector('input')!.setSelectionRange(1, 2);
const below = dlg();
void promptText('Nahoře', 'Název', '', 'Uložit');
escNow();
eq('Esc in a dialog over another one: back in the lower one at once', [below.open, document.activeElement === below.querySelector('input'), below.querySelector('input')!.selectionStart], [true, true, 1]);
const files = document.createElement('input');
below.append(files);
files.dispatchEvent(new Event('cancel', { bubbles: true, cancelable: true }));
eq('a file choice cancelled inside it does not close it', below.open, true);
escNow();
eq('… and that one closed: the caret', at(), [TEXT, 9, 9]);
await name;
await settle(10);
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
const lower = dlg();
const over = chooseAction('Nahoře', 'Text', [{ value: 'a', label: 'Ano' }]);
eq('a question over a dialog: the page knows its field, the dialog its own', [typingTarget() === ta, typingTarget(ta.form!) === ta, typingTarget(lower) === input], [true, true, true]);
await esc();
eq('a question over a dialog closed: back in the dialog, at its caret', [document.activeElement === input, input.selectionStart], [true, 1]);
eq('… the field under it is still the one written in', typingTarget() === ta, true);
eq('… and a view in the dialog knows its own field', typingTarget(dlg()) === input, true);
await esc();
eq('… then the dialog: the caret of the field', at(), [TEXT, 9, 9]);
await Promise.all([name, over]);
write();
name = promptText('Dole', 'Název', 'abc', 'Uložit');
const both = [dlg(), (void chooseAction('Nahoře', 'Text', [{ value: 'a', label: 'Ano' }]), [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].pop()!)];
for (const d of both) d.close();
await settle(10);
eq('closed the lower one first: the caret of the field all the same', at(), [TEXT, 9, 9]);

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
write();
void promptText('Název', 'Název', '', 'Uložit');
ta.form!.remove();
ta = comment();
const third = comment();
await esc();
eq('one more alike since: not guessed which one it was', [document.activeElement === ta, document.activeElement === third], [false, false]);
third.form!.remove();
write(3, 9);
ta.setSelectionRange(3, 9, 'backward');
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('selected backwards: so again', [at(), ta.selectionDirection], [[TEXT, 3, 9], 'backward']);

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
void promptText('Název', 'Název', '', 'Uložit');
const changed = copy.cloneNode(true) as HTMLElement;
changed.querySelector('b')!.textContent = 'nespí';
copy.replaceWith(changed);
await esc();
eq('… with another text: not taken for the same', document.activeElement === changed, false);
changed.replaceWith(copy);
copy.focus();
put(copy.querySelector('b')!.firstChild!, 2);
let backs = 0;
keepsCaret(copy, { seen: () => {}, back: () => void backs++ });
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('a host that knows its caret puts it back itself', backs, 1);
copy.remove();
/** A note's editor: one of its own for every drawing. */
const note = (id: string, value: string, start: number) => {
  const box = document.createElement('div');
  box.dataset.note = id;
  const el = document.createElement('div');
  el.contentEditable = 'true';
  el.tabIndex = 0;
  el.className = 'note-text';
  box.append(el);
  document.body.append(box);
  const s = { start, end: start };
  keepsCaret(el, { seen: () => {}, back: () => void (s.start = s.end = 0), at: () => ({ ...s, value }), put: (a, b) => void Object.assign(s, { start: a, end: b }) });
  return { el, box, s };
};
const n1 = note('n1', 'Text poznámky', 6);
n1.el.focus();
void promptText('Název', 'Název', '', 'Uložit');
n1.box.remove();
const n2 = note('n2', 'Text poznámky', 0);
const n1b = note('n1', 'Text poznámky', 0);
await esc();
eq('a note drawn by a new editor: its place in the text, in that note', [document.activeElement === n1b.el, n1b.s.start, n2.s.start], [true, 6, 0]);
void promptText('Název', 'Název', '', 'Uložit');
n1b.box.remove();
const n1c = note('n1', 'Jiný text', 0);
await esc();
eq('… with another text: not there', document.activeElement === n1c.el, false);
n1c.box.remove();
n2.box.remove();

// The real editor of a note: its toolbar reads the caret as soon as the focus is back – at the start (Chromium).
{
  const ed = new NoteEditor({ text: 'První řádek\nDruhý řádek', spans: [] }, { image: () => undefined, change: () => {}, images: () => {}, say: () => {}, readOnly: () => false, max: 1000 });
  document.body.append(ed.el);
  const go = (a: number, z: number) => {
    const t = document.createTreeWalker(ed.el, NodeFilter.SHOW_TEXT);
    const all: Text[] = [];
    for (let x = t.nextNode(); x; x = t.nextNode()) all.push(x as Text);
    const first = all.find((x) => x.data.startsWith('První'))!;
    document.getSelection()!.setBaseAndExtent(first, a, first, z);
  };
  ed.el.focus();
  go(4, 4);
  ed.el.addEventListener('focus', () => {
    document.getSelection()!.collapse(ed.el, 0);
    ed.kindHere();
  });
  void promptText('Název', 'Název', '', 'Uložit');
  await esc();
  eq('a real note: the caret where it was', [document.activeElement === ed.el, ed.selectionStart, ed.selectionEnd], [true, 4, 4]);
  go(8, 3);
  void promptText('Název', 'Název', '', 'Uložit');
  await esc();
  const sel = document.getSelection()!;
  eq('… selected backwards: so again', [ed.selectionStart, ed.selectionEnd, sel.anchorOffset > sel.focusOffset], [3, 8, true]);
  ed.set({ text: ed.value, spans: [] });
  eq('… set again (Zpět): backwards still', sel.anchorOffset > sel.focusOffset, true);
  go(4, 4);
  void promptText('Název', 'Název', '', 'Uložit');
  ed.receive({ text: 'Ano. První řádek\nDruhý řádek', spans: [] });
  await esc();
  eq('… a colleague wrote in front of it meanwhile: between the same words', ed.selectionStart, 9);
  ed.el.remove();
}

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
press(b);
b.focus();
eq('… a view only drawn again, nothing asked: the button', [noteFocus(true)?.el === b, noteFocus()?.el === ta], [true, true]);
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
write();
press(b);
ta.blur(); // (WebKit: a pressed button takes no focus)
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('pressed by the mouse and not focused: the text', at(), [TEXT, 9, 9]);
write();
press(b);
const b2 = b.cloneNode(true) as HTMLElement;
b.replaceWith(b2);
b2.focus();
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('the button drawn anew by its press: the text', at(), [TEXT, 9, 9]);
b2.replaceWith(b);
write();
press(b);
const elsewhere = document.createElement('button');
elsewhere.id = 'elsewhere';
document.body.append(elsewhere);
elsewhere.focus();
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('another button than the pressed one: that button', at(), ['elsewhere']);
elsewhere.remove();
write();
press(b);
const menu = document.createElement('div');
menu.className = 'ctx-menu';
menu.append(Object.assign(document.createElement('button'), { id: 'item' }));
document.body.append(menu);
menu.querySelector('button')!.focus();
const b3 = document.createElement('button');
document.body.append(b3);
press(b3);
menu.remove();
b3.focus();
void promptText('Název', 'Název', '', 'Uložit');
await esc();
eq('a button pressed while the menu of another one was open: the text', at(), [TEXT, 9, 9]);
b3.remove();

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
void promptText('Název', 'Název', '', 'Uložit');
proto.close.call(dlg());
other.focus();
other.setSelectionRange(2, 2);
await settle(10);
eq('… the same before the `close` of an Esc came', [document.activeElement === other, other.selectionStart], [true, 2]);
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

// The desktop app: its own dialogs, loaded by the first question.
{
  write();
  press(b);
  b.focus();
  const w = window as unknown as Record<string, unknown>;
  const calls: [string, unknown, unknown][] = [];
  let held: unknown;
  w.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string) => {
      calls.push([cmd, held, 0]);
      held = typingTarget() === ta;
      if (cmd.startsWith('plugin:dialog')) {
        ta.form!.remove();
        ta = comment();
      }
      return cmd.includes('message') ? 'Cancel' : false;
    },
  };
  const q = ask('Opravdu?', { ok: 'Ano', cancel: 'Ne' });
  eq('desktop: the field is held at once, before the dialog is loaded', typingTarget() === ta, true);
  await q;
  eq('… drawn anew under it: the same place', [calls.some(([c]) => c.startsWith('plugin:dialog')), at()], [true, [TEXT, 9, 9]]);
  write();
  await notify('Hotovo.');
  eq('… a message likewise', [document.activeElement === ta, at()], [true, [TEXT, 9, 9]]);
  delete w.__TAURI_INTERNALS__;
}

// --- a view drawn anew after the answer
write();
aroundField(() => {
  ta.form!.remove();
  ta = comment();
});
eq('a change that draws the field anew: written on in it', [document.activeElement === ta, at()], [true, [TEXT, 9, 9]]);
b.focus();
aroundField(() => ta.focus());
eq('… moved by the change itself: it stays there', document.activeElement === ta, true);
// Its view stays, all in it is replaced (the search of the scenes in Natáčení).
const view = document.createElement('div');
view.id = 'some-view';
const search = () => {
  const i = document.createElement('input');
  i.type = 'search';
  i.className = 'find';
  i.value = 'most';
  view.replaceChildren(i);
  return i;
};
document.body.append(view);
search().focus();
(document.activeElement as HTMLInputElement).setSelectionRange(2, 2);
aroundField(() => void search());
eq('… the field known only by its view', [document.activeElement === view.firstChild, (view.firstChild as HTMLInputElement).selectionStart], [true, 2]);
window.confirm = () => (search(), false);
await ask('Opravdu?');
eq('… and under a question', [document.activeElement === view.firstChild, (view.firstChild as HTMLInputElement).selectionStart], [true, 2]);
view.remove();
// Two cards with an item of the same key: the one of this card, wherever it is drawn now.
const cards = ['x', 'y'].map((id) => {
  const c = document.createElement('div');
  c.dataset.id = id;
  document.body.append(c);
  return c;
});
const inCard = (c: HTMLElement) => {
  c.innerHTML = '<div data-row="1"><input class="v" value="abc"></div>';
  return c.querySelector('input')!;
};
cards.forEach(inCard);
cards[0].querySelector('input')!.focus();
aroundField(() => {
  inCard(cards[0]);
  document.body.append(cards[0]);
});
eq('… an item with the same key in another card: the field of its own card', document.activeElement === cards[0].querySelector('input'), true);
cards.forEach((c) => c.remove());
// The palette holds the field of the page; a view in a dialog has its own.
write();
captureFocus();
const box = document.createElement('dialog');
box.append(document.createElement('input'));
document.body.append(box);
box.setAttribute('open', '');
box.querySelector('input')!.focus();
eq('a view in a dialog knows the field written in there', typingTarget(box) === box.querySelector('input'), true);
releaseFocus();
box.remove();

// Every dialog opens by openModal (the palette gives the focus back by itself).
const raw = readdirSync(new URL('../src', pathToFileURL(`${process.cwd()}/tests/x`)), { recursive: true })
  .map((f) => String(f).replace(/\\/g, '/'))
  .filter((f) => f.endsWith('.ts') && !/(^|\/)(focusreturn|palette)\.ts$/.test(f))
  .filter((f) => /^(?!\s*(\/\/|\*)).*\.showModal\(/m.test(readProjectFile(`src/${f}`)));
eq('no dialog is opened past openModal', raw, []);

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
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' })); // (no button pressed any more)
giveBack(noteFocus());
eq('nothing noted: nothing done', document.activeElement === ta, false);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
