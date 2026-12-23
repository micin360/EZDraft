// The device's spelling check and the app's own focusing (#535, src/spell/userfocus.ts): Chromium checks only a
// field the user focused; a field the app focused gets the user's focus at the first press of the mouse button in
// it (blurred just before the browser focuses it under the pointer). The browser's own focusing under the pointer
// is played here by a focus() during the press. The app's modules are imported after the DOM is installed.
import './dom-setup';
const { trackFocusOrigin, refocusOnPress, focusedByApp, spellField } = await import('../src/spell/userfocus');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const panel = document.createElement('aside');
const ta = document.createElement('textarea');
const title = document.createElement('input');
title.type = 'text';
const doc = document.createElement('div');
doc.contentEditable = 'true';
doc.append(document.createElement('div'));
doc.firstElementChild!.textContent = 'Spravny pravopysu text';
const button = document.createElement('button');
// The browser's default (spellcheck on for text fields and editing hosts) – the test DOM has none.
for (const el of [ta, title, doc]) el.spellcheck = true;
panel.append(ta, title, doc, button);
const outside = document.createElement('textarea');
outside.spellcheck = true;
document.body.append(panel, outside);

// Synthetic events stand for the user's here (the app takes only trusted ones).
const yes = () => true;
trackFocusOrigin(document, yes);
trackFocusOrigin(document, yes); // once per document
refocusOnPress(panel, yes);
const press = (t: Element, init: PointerEventInit = {}) => t.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse', ...init }));
const release = (t: Element) => t.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
const active = () => document.activeElement;

eq('fields the device checks: a textarea, a text input, an editing host – not a button, a read-only field, a checkbox', [spellField(ta), spellField(title), spellField(doc), spellField(button), spellField(Object.assign(document.createElement('textarea'), { readOnly: true, spellcheck: true })), spellField(Object.assign(document.createElement('input'), { type: 'checkbox', spellcheck: true }))], [true, true, true, false, false, false]);

// The app focuses a field (Odkladiště „Upravit“, Rešerše „+ Poznámka“): remembered.
ta.focus();
eq('the app focused the field: remembered as the app’s', [active() === ta, focusedByApp(ta)], [true, true]);
// The user presses the mouse button in it: blurred, the browser then focuses it under the pointer – the user's.
press(ta);
eq('a press in a field the app focused: blurred first (the browser focuses it under the pointer)', active() === ta, false);
ta.focus(); // the browser's focusing during the press
release(ta);
eq('… focused during the press: the user’s', [active() === ta, focusedByApp(ta)], [true, false]);
press(ta);
eq('a press in a field the user focused: it keeps its focus (nothing blurred, no events)', active() === ta, true);
release(ta);

// The editing host of the stash document: a press on a paragraph inside it.
doc.focus();
press(doc.firstElementChild!);
eq('the app focused an editing host: a press on its paragraph blurs it', active() === doc, false);
doc.focus();
release(doc.firstElementChild!);
eq('… focused during the press: the user’s', focusedByApp(doc), false);

// Not blurred: a press elsewhere, another button, a finger, a field without the check, a field outside the panel.
title.focus();
press(button);
release(button);
eq('a press on a button while the app’s field is focused: nothing blurred', active() === title, true);
press(title, { button: 2 });
eq('the right button: nothing blurred (the context menu)', active() === title, true);
press(title, { pointerType: 'touch' });
eq('a finger: nothing blurred (the keyboard of a tablet would close)', active() === title, true);
title.spellcheck = false;
press(title);
eq('a field without the device check: nothing blurred', active() === title, true);
title.spellcheck = true;
outside.focus();
press(outside);
eq('a field outside the panels: nothing blurred', active() === outside, true);
release(outside);

// Tab: the user's focus.
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
title.focus();
document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }));
eq('focused by Tab: the user’s', focusedByApp(title), false);
// A press outside, then the app focuses a field from the click (after the release): the app's.
press(button);
release(button);
ta.focus();
eq('focused after the press was released (a click handler): the app’s', focusedByApp(ta), true);

const main = readProjectFile('src/main.ts');
eq('main.ts: tracked, and the Odkladiště, Rešerše, Alternativy panels and the footnote bubble refocus on a press', [/\ntrackFocusOrigin\(\);/.test(main), /for \(const el of \[\$\('#stash-panel'\), \$\('#research-view'\), \$\('#alts-panel'\), footnotes\.el\]\) refocusOnPress\(el\);/.test(main)], [true, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
