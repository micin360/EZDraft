// The focus and the caret kept while the command palette is open (#535, src/focusreturn.ts): an Odkladiště item's
// text (an editing host) got its caret at its start after the palette – typing went there. The app's modules are
// imported after the DOM is installed.
import './dom-setup';
const { captureFocus, restoreFocus, typingTarget, releaseFocus, keepsCaret } = await import('../src/focusreturn');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const host = document.createElement('div');
host.contentEditable = 'true';
host.tabIndex = 0;
const p1 = document.createElement('div');
p1.textContent = 'Petr vaří.';
const p2 = document.createElement('div');
p2.textContent = 'Spravny pravopysu';
host.append(p1, p2);
const ta = document.createElement('textarea');
ta.value = 'Doslovný citát ze zdroje';
const palette = document.createElement('input');
document.body.append(host, ta, palette);
const sel = () => {
  const s = document.getSelection()!;
  const r = s.getRangeAt(0);
  return [r.startContainer.textContent, r.startOffset, r.endContainer.textContent, r.endOffset];
};
const put = (node: Node, a: number, b = a, end: Node = node) => {
  const r = document.createRange();
  r.setStart(node, a);
  r.setEnd(end, b);
  const s = document.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
};

// The caret at the end of the item's text, the palette opened and closed.
host.focus();
put(p2.firstChild!, 17);
const f = captureFocus();
eq('captured: the item and its caret', [f?.el === host, !!f?.range, f?.text], [true, true, null]);
palette.focus();
put(p1.firstChild!, 0); // where Chromium's focus() alone puts it
eq('restored: the item focused again', [restoreFocus(f), document.activeElement === host], [true, true]);
eq('… the caret where it was (the end), not at the start', sel(), ['Spravny pravopysu', 17, 'Spravny pravopysu', 17]);

// A selection across paragraphs.
host.focus();
put(p1.firstChild!, 5, 7, p2.firstChild!);
const g = captureFocus();
palette.focus();
restoreFocus(g);
eq('a selection across paragraphs: the same after the palette', sel(), ['Petr vaří.', 5, 'Spravny pravopysu', 7]);

// Drawn again meanwhile (its nodes gone): focused, the caret left where focus() put it – never a dead range.
host.focus();
put(p2.firstChild!, 3);
const h = captureFocus();
palette.focus();
p2.firstChild!.remove();
p2.append(document.createTextNode('Nový text'));
eq('nodes drawn again: still focused, nothing thrown', [restoreFocus(h), document.activeElement === host], [true, true]);

// A textarea: its selection back, within its length when the value got shorter.
ta.focus();
ta.setSelectionRange(9, 14);
const t = captureFocus();
eq('a textarea: its selection captured, no range', [t?.text?.start, t?.text?.end, t?.range], [9, 14, null]);
palette.focus();
ta.setSelectionRange(0, 0);
restoreFocus(t);
eq('… restored', [document.activeElement === ta, ta.selectionStart, ta.selectionEnd], [true, 9, 14]);
ta.focus();
ta.setSelectionRange(9, 14);
const t2 = captureFocus();
palette.focus();
ta.value = 'Tedy: Doslovný citát ze zdroje';
ta.setSelectionRange(0, 0); // (where a browser closing the dialog leaves it, #781)
restoreFocus(t2);
eq('… a value changed meanwhile (a collaborator\'s text taken in): the same words selected, not the old numbers', [document.activeElement === ta, ta.selectionStart, ta.selectionEnd], [true, 15, 20]);

// Fields without a selection: no error, focused again.
const num = Object.assign(document.createElement('input'), { type: 'number' });
const box = Object.assign(document.createElement('input'), { type: 'checkbox' });
const pick = document.createElement('select');
pick.append(Object.assign(document.createElement('option'), { textContent: 'a' }), Object.assign(document.createElement('option'), { textContent: 'b' }));
document.body.append(num, box, pick);
for (const el of [num, box, pick, palette]) {
  el.focus();
  const c = captureFocus();
  ta.focus();
  let ok = true;
  try {
    ok = restoreFocus(c) && document.activeElement === el;
  } catch {
    ok = false;
  }
  eq(`a field without a selection (${el.tagName.toLowerCase()} ${(el as HTMLInputElement).type ?? ''}): focused again, nothing thrown`, ok, true);
}

// The field the palette gives the focus back to counts as typed into meanwhile (views do not draw it again).
const dlg = document.createElement('dialog');
const dlgInput = document.createElement('input');
dlg.append(dlgInput);
document.body.append(dlg);
dlg.setAttribute('open', '');
host.focus();
const held = captureFocus();
eq('typingTarget: the focused field', typingTarget() === host, true);
(document.activeElement as HTMLElement).blur();
eq('… leaving it for the palette (the page focused for a moment): still that field', typingTarget() === host, true);
dlgInput.focus();
eq('… the palette focused: still that field', typingTarget() === host, true);
restoreFocus(held);
ta.focus();
eq('… given back, then another field: that one', typingTarget() === ta, true);
(document.activeElement as HTMLElement).blur();
eq('… given back, then the page focused: that field no longer counts', typingTarget() === host, false);
host.focus();
captureFocus();
releaseFocus();
dlgInput.focus();
eq('… released (the script\'s own way): the focused element', typingTarget() === dlgInput, true);
host.focus();
captureFocus();
ta.focus();
eq('… held, but another field focused outside a dialog: that field', typingTarget() === ta, true);
releaseFocus();
dlg.removeAttribute('open');

// Gone, or nothing focused: nothing to return to.
const gone = document.createElement('textarea');
document.body.append(gone);
gone.focus();
const x = captureFocus();
gone.remove();
eq('the element gone: nothing focused, false', restoreFocus(x), false);
palette.blur();
eq('nothing focused (the page): nothing captured', captureFocus(), null);

// A host that knows its caret, but takes no focus any more (under a dialog): nothing is put back, the caller goes on.
const under = document.createElement('div');
under.contentEditable = 'true';
under.tabIndex = 0;
document.body.append(under);
let backs = 0;
keepsCaret(under, { seen: () => {}, back: () => void backs++ });
under.focus();
const u = captureFocus(document, false);
palette.focus();
under.focus = () => {};
eq('no focus taken: false, its selection left alone', [restoreFocus(u), backs, document.activeElement === palette], [false, 0, true]);
palette.blur();

const main = readProjectFile('src/main.ts');
eq('main.ts: the palette keeps the focused element with its caret (the script as before)', [/paletteReturn = \{ range: inScript \? sel!\.getRangeAt\(0\)\.cloneRange\(\) : null, el: captureFocus\(\) \};/.test(main), /if \(range && scriptOnScreen\(layoutOf\(state\.view, state\.split\)\)\) \{\s*releaseFocus\(\);\s*editor\.restoreSelection\(range\);\s*\} else restoreFocus\(el\);/.test(main)], [true, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
