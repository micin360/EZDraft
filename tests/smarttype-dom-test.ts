// Smart typing in the real ScriptEditor (#299): a replacement is a step of its own – Zpět gives back the
// character as typed, Znovu the replacement; off / pasted / composed / read-only text is never changed; the
// preferences are stored on the device and survive a restart.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { SmartOptions } from '../src/smarttype';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { smartTypingOptions, smartTypingMenu, registerSmartTypingCommands } = await import('../src/smarttypeprefs');
const { allCommands, registerCommandSource, menuCommands, getCommand } = await import('../src/commands');
const { getSetting, storageChanged } = await import('../src/settings');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let opts: SmartOptions | null = { capitalize: true, punctuation: true, lang: 'cs' };
let changes = 0;
const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {}, smartTyping: () => opts });
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const text = (id: string) => ed.getBlocks().find((b) => b.id === id)?.text;

/** The caret at `offset` in the element's text. */
function caret(id: string, offset: number) {
  const first = el(id).firstChild;
  const node = first && first.nodeType === 3 ? first : el(id);
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
}
/** Types one character as a browser would: beforeinput, and the character itself unless the editor took it. */
function key(ch: string, extra: Partial<InputEventInit> = {}) {
  const e = new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true, ...extra });
  root.dispatchEvent(e);
  if (e.defaultPrevented) return;
  const sel = window.getSelection()!;
  const node = sel.focusNode!;
  const at = sel.focusOffset;
  let tn: Node;
  let end: number;
  if (node.nodeType === 3) {
    const t = node.nodeValue ?? '';
    node.nodeValue = t.slice(0, at) + ch + t.slice(at);
    tn = node;
    end = at + ch.length;
  } else {
    tn = document.createTextNode(ch);
    node.insertBefore(tn, node.childNodes[at] ?? null);
    end = ch.length;
  }
  const r = document.createRange();
  r.setStart(tn, end);
  r.collapse(true);
  sel.removeAllRanges();
  sel.addRange(r);
  root.dispatchEvent(new Event('input', { bubbles: true }));
}
const type = (s: string) => {
  for (const ch of s) key(ch);
};

{
  ed.load([B('a1', 'x'), B('d1', 'Ahoj', 'dialogue')]);
  await settle();
  // A fresh action: typed from its start.
  ed.load([B('a1', ''), B('d1', 'Ahoj', 'dialogue')]);
  await settle();
  caret('a1', 0);
  type('petr řekl "ano"');
  eq('typed: a capital and Czech quotes', text('a1'), 'Petr řekl \u201Eano\u201C');
  eq('the caret after the last replacement (typing goes on there)', (type(' -'), type('-'), text('a1')), 'Petr řekl \u201Eano\u201C \u2013');
  ed.undo();
  eq('Zpět: only the dash undone – the two hyphens as typed stay', text('a1'), 'Petr řekl \u201Eano\u201C --');
  ed.redo();
  eq('Znovu: the dash again', text('a1'), 'Petr řekl \u201Eano\u201C \u2013');
  ed.undo();
  ed.undo();
  eq('Zpět again: the typing before it (the space and the first hyphen) – one step', text('a1'), 'Petr řekl \u201Eano\u201C');
  ed.undo();
  eq('Zpět: the closing quote back to the straight one', text('a1'), 'Petr řekl \u201Eano"');
  ed.undo();
  ed.undo();
  ed.undo();
  ed.undo();
  eq('… and the capital back to the letter as typed', text('a1'), 'p');
  ed.undo();
  eq('… and the start', text('a1'), '');
  eq('the other element untouched', text('d1'), 'Ahoj');
}

{
  // Typing in the middle of existing text: only the text before the caret counts; the rest stays.
  ed.load([B('a1', 'Ano. ne')]);
  await settle();
  caret('a1', 5);
  key('t');
  eq('in the middle: a capital at a sentence start, the text after it kept', text('a1'), 'Ano. Tne');
  ed.undo();
  eq('Zpět: the letter as typed', text('a1'), 'Ano. tne');
}

{
  // Off: nothing replaced. The existing text is never changed by turning it on.
  opts = null;
  ed.load([B('a1', '"stará" -- věta')]);
  await settle();
  caret('a1', 15);
  type(' a "b"');
  eq('off: typed as is', text('a1'), '"stará" -- věta a "b"');
  opts = { capitalize: true, punctuation: true, lang: 'cs' };
  caret('a1', 21);
  key('.');
  eq('on again: the old text stays straight', text('a1'), '"stará" -- věta a "b".');
  opts = { capitalize: false, punctuation: true, lang: 'en' };
  key(' ');
  key('"');
  eq('English quotes, capitals off', (key('x'), key('"'), text('a1')), '"stará" -- věta a "b". \u201Cx\u201D');
}

{
  // Composition (IME, dead keys) and replacements by the system (autocorrect) are left to the browser.
  opts = { capitalize: true, punctuation: true, lang: 'cs' };
  ed.load([B('a1', '')]);
  await settle();
  caret('a1', 0);
  key('a', { isComposing: true });
  key('"', { inputType: 'insertReplacementText' });
  eq('composition and autocorrect: as typed', text('a1'), 'a"');
}

{
  changes = 0;
  ed.load([B('a1', '')]);
  await settle();
  caret('a1', 0);
  key('a');
  eq('a replacement is a change of the script (saved and sent like typing)', changes > 0, true);
  // Read-only (a viewer): never replaced, even if a beforeinput came.
  ed.setReadOnly(true);
  const e = new InputEvent('beforeinput', { inputType: 'insertText', data: '"', bubbles: true, cancelable: true });
  root.dispatchEvent(e);
  eq('read-only: the editor leaves the character alone', [e.defaultPrevented, text('a1')], [false, 'A']);
  ed.setReadOnly(false);
}

{
  // Typing over a selection inside one element: left to the browser (as typed).
  ed.load([B('a1', 'Řekl slovo.')]);
  await settle();
  const node = el('a1').firstChild!;
  const r = document.createRange();
  r.setStart(node, 5);
  r.setEnd(node, 10);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
  const e = new InputEvent('beforeinput', { inputType: 'insertText', data: '"', bubbles: true, cancelable: true });
  root.dispatchEvent(e);
  eq('over a selection: not replaced by the editor', e.defaultPrevented, false);

  // Pasted text is never changed (multi-element paste goes through Fountain, a line through insertText).
  ed.load([B('a1', '')]);
  await settle();
  caret('a1', 0);
  const dt = new DataTransfer();
  dt.setData('text/plain', 'ahoj "světe" -- ne. a');
  root.dispatchEvent(Object.assign(new Event('paste', { bubbles: true, cancelable: true }), { clipboardData: dt }));
  eq('pasted: as it was', text('a1'), 'ahoj "světe" -- ne. a');
}

{
  // A collaborator's change elsewhere meanwhile: Zpět gives back my character as typed, theirs stays.
  ed.load([B('a1', 'Ano.'), B('a2', 'Jiný.')]);
  await settle();
  caret('a1', 4);
  key(' ');
  key('n');
  eq('capitalised', text('a1'), 'Ano. N');
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a2' ? { ...b, text: 'Jejich.' } : { ...b })), true);
  ed.undo();
  eq('Zpět after their change: my letter as typed, their text kept', [text('a1'), text('a2')], ['Ano. n', 'Jejich.']);
  const sel = window.getSelection()!;
  eq('the caret after the typed letter', [sel.focusNode?.parentElement?.dataset.id ?? (sel.focusNode as HTMLElement)?.dataset?.id, sel.focusOffset], ['a1', 6]);
  ed.redo();
  eq('Znovu: the capital again, theirs kept', [text('a1'), text('a2')], ['Ano. N', 'Jejich.']);
}

// ---------------------------------------------------------------- the device preferences (#299)
{
  eq('both on by default', [getSetting('autoCapitalize'), getSetting('smartPunctuation')], ['on', 'on']);
  eq('options: Czech, both on', smartTypingOptions('cs'), { capitalize: true, punctuation: true, lang: 'cs' });
  const said: string[] = [];
  const menu = smartTypingMenu((m) => said.push(m));
  const capItem = menu.find((m) => /velká písmena/.test(m.label))!;
  eq('the menu offers to turn it off', capItem.label, 'Vypnout automatická velká písmena');
  capItem.action!();
  eq('turned off: stored on the device', localStorage.getItem('aidraft.script.autoCapitalize'), 'off');
  eq('… and said', /vypnuté/.test(said[0]), true);
  // Restart: the cache forgotten, read from the storage again.
  storageChanged(null);
  eq('after a restart still off', getSetting('autoCapitalize'), 'off');
  eq('options: only the punctuation', smartTypingOptions('en'), { capitalize: false, punctuation: true, lang: 'en' });
  smartTypingMenu(() => {}).find((m) => /uvozovky/.test(m.label))!.action!();
  eq('both off: no smart typing at all', smartTypingOptions('cs'), null);
  eq('the menu offers to turn them on', smartTypingMenu(() => {}).map((m) => m.label.split(' ')[0]), ['Zapnout', 'Zapnout']);
  localStorage.setItem('aidraft.script.autoCapitalize', 'nonsense');
  storageChanged('aidraft.script.autoCapitalize');
  eq('a damaged value = the default (on)', getSetting('autoCapitalize'), 'on');
}

// ---------------------------------------------------------------- the script's language (#303, D-154, D-156)
{
  // As main.ts wires it: the quotes follow the project's meta.lang (absent = Czech), switched live.
  const { smartTypingFor } = await import('../src/smarttypeprefs');
  const { setScriptLang } = await import('../src/scriptlang');
  localStorage.setItem('aidraft.script.autoCapitalize', 'on');
  localStorage.setItem('aidraft.script.smartPunctuation', 'on');
  storageChanged(null);
  const project = { meta: { title: '', credit: '', author: '', source: '', draftDate: '', contact: '' } } as Parameters<typeof smartTypingFor>[0];
  // The editor asks for the options at every typed character, as main.ts does (smartTyping: () => smartTypingFor(state.project)).
  const live = (str: string) => {
    for (const ch of str) {
      opts = smartTypingFor(project);
      key(ch);
    }
  };
  ed.load([B('l1', ''), B('l2', '')]);
  await settle();
  caret('l1', 0);
  eq('language: a project without one = Czech quotes', (live('"a"'), text('l1')), '\u201EA\u201C');
  setScriptLang(project as never, 'en');
  caret('l2', 0);
  eq('language: the script set to English = English quotes at once', (live('"a"'), text('l2')), '\u201CA\u201D');
}

{
  const said: string[] = [];
  registerSmartTypingCommands((m) => said.push(m));
  // The menu as main.ts gives it to the palette (Soubor ▾ with the submenu).
  registerCommandSource(() => menuCommands([{ label: 'Psaní scénáře', submenu: smartTypingMenu(() => {}) }], 'Soubor'));
  const cap = () => allCommands().filter((c) => /velká písmena/.test(c.label));
  eq('in the palette under a stable id, once (the menu item not doubled)', cap().map((c) => [c.id, c.group]), [['typing.autoCapitalize', 'Soubor › Psaní scénáře']]);
  const before = getSetting('autoCapitalize');
  const label0 = cap()[0].label;
  getCommand('typing.autoCapitalize')!.run();
  eq('run from the palette: toggled and said', [getSetting('autoCapitalize') !== before, said.length], [true, 1]);
  eq('… the name follows the state, the id stays', [cap()[0].label !== label0, cap().length, cap()[0].id], [true, 1, 'typing.autoCapitalize']);
  eq('found by its keywords too', /uvozovky/.test(getCommand('typing.smartPunctuation')!.keywords ?? ''), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
