// After the last misspelling (#746), in the real SpellCheck and ScriptEditor: who goes on writing writes into the
// script right behind the word – after Enter, the button, „Ignorovat“ and „Naučit“ – with no letter lost or doubled,
// also one composed of a dead key. The panel's keys after it (Enter again or held, Space held on the button, Tab,
// Esc, F7, Alt+I) never write into the script. The replacement and the writing after it are two steps of Zpět.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import type { SpellRequest, SpellResponse } from '../src/spell/protocol';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};

const wrong = new Set(['chiba', 'chybba', 'zpatky']);
let hold = false;
let held: (() => void)[] = [];
class FakeWorker {
  private f: (e: { data: SpellResponse }) => void = () => {};
  addEventListener(type: string, f: (e: { data: SpellResponse }) => void) {
    if (type === 'message') this.f = f;
  }
  postMessage(m: SpellRequest) {
    const say = (data: SpellResponse) => this.f({ data });
    if (m.type === 'init') queueMicrotask(() => say({ type: 'ready', ms: 1 }));
    else if (m.type === 'suggest') queueMicrotask(() => say({ type: 'suggested', id: m.id, words: [] }));
    else {
      const answer = () => say({ type: 'checked', id: m.id, wrong: m.words.filter((w) => wrong.has(w)) });
      if (hold) held.push(answer);
      else queueMicrotask(answer);
    }
  }
  terminate() {}
}
const g = globalThis as unknown as Record<string, unknown>;
g.Worker = FakeWorker;
g.Highlight = class {
  constructor(..._r: Range[]) {}
};
(CSS as unknown as { highlights: unknown }).highlights = new Map();
Element.prototype.scrollIntoView = () => {};
// The browser tells of a caret's move only after the letter typed there (a real one does it later, on its own;
// happy-dom at once).
let late = false;
let waiting = 0;
const told: (() => void)[] = [];
const listen = document.addEventListener.bind(document) as (type: string, f: unknown, o?: unknown) => void;
(document as unknown as { addEventListener: unknown }).addEventListener = (type: string, f: (e: Event) => void, o?: unknown) => {
  if (type !== 'selectionchange') return listen(type, f, o);
  told.push(() => f(new Event(type)));
  listen(type, (e: Event) => (late ? void waiting++ : f(e)), o);
};
const { ScriptEditor } = await import('../src/editor');
const { SpellCheck } = await import('../src/spell/spellview');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const root = document.body.appendChild(document.createElement('div'));
root.contentEditable = 'true';
root.tabIndex = 0;
const panel = document.body.appendChild(document.createElement('div'));
const viewport = document.body.appendChild(document.createElement('div'));
viewport.getBoundingClientRect = () => ({ top: 0, bottom: 800, height: 800, left: 0, right: 800, width: 800 }) as DOMRect;
const project = newProject([]);
let ro = false;
let ended = 0;
const editor = new ScriptEditor(root, { change: () => spell.refresh(), caret: () => {}, lockEnded: () => ended++ });
const spell = new SpellCheck({
  editor,
  script: root,
  panel,
  project: () => project,
  lang: () => 'cs',
  setLang() {},
  readOnly: () => ro,
  caret: () => {
    const i = editor.selectionInfo();
    return i ? { index: editor.blockOrder().get(i.blockId)!, offset: i.start } : null;
  },
  viewport: () => viewport,
  typing: () => root.contains(document.activeElement),
  showPanel() {},
  restoreCaret: () => void editor.restoreCaret(),
  say() {},
  storage: () => localStorage,
  historyKey: () => false,
});
const button = (text: string) => [...panel.querySelectorAll('button')].find((b) => b.textContent === text)!;
const text = () => editor.getBlocks().map((b) => b.text).join(' | ');
const status = () => panel.querySelector('.sp-status')!.textContent;
const where = () => {
  const a = document.activeElement;
  if (a === root) {
    const i = editor.selectionInfo();
    return i && i.start === i.end ? `script ${i.blockId}@${i.start}` : 'script';
  }
  return panel.contains(a) ? 'panel' : 'elsewhere';
};
/** What the browser does when nothing prevented it: text at the caret of the script. */
function insert(data: string, inputType = 'insertText') {
  const at = document.activeElement as HTMLElement;
  const e = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  at.dispatchEvent(e);
  if (e.defaultPrevented || at !== root) return;
  const i = editor.selectionInfo()!;
  const r = editor.rangeFor(i.blockId, i.start, i.start)!;
  const node = r.startContainer as Text;
  const o = r.startOffset;
  node.data = node.data.slice(0, o) + data + node.data.slice(o);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  const c = document.createRange();
  c.setStart(node, o + data.length);
  c.collapse(true);
  sel.addRange(c);
  if (!late) document.dispatchEvent(new Event('selectionchange'));
  root.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }));
  if (late) for (const f of told) f();
}
/** A key pressed where the focus is, with what the browser does by it. */
function press(key: string, init: KeyboardEventInit = {}): boolean {
  const at = document.activeElement as HTMLElement;
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  at.dispatchEvent(e);
  if (e.defaultPrevented) return false;
  if (key === 'Enter' && at instanceof HTMLButtonElement) at.click();
  else if ([...key].length === 1 && !init.ctrlKey && !init.altKey) insert(key);
  return true;
}
const type = (s: string) => {
  for (const c of s) press(c);
};
async function start(...texts: string[]) {
  spell.close();
  hold = false;
  editor.load((texts.length ? texts : ['Je tu chiba v textu.', 'Jde domů.']).map((t, i): Block => ({ id: 'ab'[i], type: 'action', text: t })));
  await settle();
  spell.start(1);
  await settle();
}
const field = () => panel.querySelector<HTMLInputElement>('.sp-repl input')!;
async function fix(how: 'enter' | 'button' = 'enter', word = 'ryba') {
  field().value = word;
  if (how === 'enter') press('Enter');
  else {
    button('Nahradit').focus();
    button('Nahradit').click();
  }
  if (!hold) await settle();
}
const NONE = 'Ve scénáři není žádná chyba v pravopisu.';

await start();
eq('(setup) the panel at the only misspelling, its field has the focus', [status(), document.activeElement === field()], ['Chyba 1 z 1', true]);

for (const how of ['enter', 'button'] as const) {
  await start();
  await fix(how);
  eq(`the last one fixed by ${how}: the caret behind the word, the panel says none is left`, [where(), status(), spell.isOpen], ['script a@10', NONE, true]);
  type(' a dál');
  eq('… writing goes on there, no letter lost or doubled', text(), 'Je tu ryba a dál v textu. | Jde domů.');
  editor.undo();
  eq('… Zpět takes back the writing', text(), 'Je tu ryba v textu. | Jde domů.');
  editor.undo();
  eq('… and then the replacement', text(), 'Je tu chiba v textu. | Jde domů.');
}
// The caret was in another element: the browser tells of its move only after the first letter.
await start('Jde domů.', 'Je tu chiba v textu.');
editor.writeAt('a', 0);
document.dispatchEvent(new Event('selectionchange'));
field().focus();
field().value = 'ryba';
late = true;
press('Enter');
type(' a dál');
late = false;
await settle();
eq('(setup) the caret’s move was told late', [told.length > 0, waiting > 0], [true, true]);
editor.undo();
eq('fixed in another element than the caret was in: the writing is one step of Zpět', text(), 'Jde domů. | Je tu ryba v textu.');
editor.undo();
eq('… and the replacement another', text(), 'Jde domů. | Je tu chiba v textu.');
// At once, before the check answers.
await start();
hold = true;
await fix('button');
type('X');
hold = false;
for (const f of held.splice(0)) f();
await settle();
eq('written before the answer came: not lost, the focus stays', [text(), where()], ['Je tu rybaX v textu. | Jde domů.', 'script a@11']);

// A dead key: composed text, its Enter belongs to the input method.
await start();
await fix();
press('Dead');
root.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
insert('é', 'insertCompositionText');
root.dispatchEvent(new CompositionEvent('compositionend', { data: 'é', bubbles: true }));
eq('a letter of a dead key: once', text(), 'Je tu rybaé v textu. | Jde domů.');

for (const [name, label, key] of [['Ignorovat', 'Ignorovat', 'KeyI'], ['Naučit', 'Naučit', 'KeyU']] as const) {
  for (const by of ['button', 'key'] as const) {
    const word = `${by === 'key' ? 'klavesa' : 'tlacitko'}${key.toLowerCase()}`;
    wrong.add(word);
    await start(`Je tu ${word} v textu.`);
    if (by === 'key') press(key === 'KeyI' ? 'i' : 'u', { code: key, altKey: true });
    else {
      button(label).focus();
      button(label).click();
    }
    await settle();
    eq(`„${name}“ (${by}) with none left: the caret behind the word`, [where(), status()], [`script a@${6 + word.length}`, NONE]);
    press('i', { code: 'KeyI', altKey: true });
    type(',');
    eq('… writing goes on there', text(), `Je tu ${word}, v textu.`);
  }
}

// ---- the panel's keys
await start();
await fix();
for (let i = 0; i < 5; i++) press('Enter', { repeat: true });
press('Enter');
press('Enter', { shiftKey: true });
insert('', 'insertParagraph');
eq('Enter held and pressed again: nothing in the script', [text(), where()], ['Je tu ryba v textu. | Jde domů.', 'script a@10']);
type('!');
press('Enter');
eq('… after something is written it is the script’s again', text(), 'Je tu ryba! | v textu. | Jde domů.');
await start();
await fix();
insert('', 'insertParagraph');
eq('Enter of a software keyboard (no key): nothing either', text(), 'Je tu ryba v textu. | Jde domů.');
{
  const now = performance.now.bind(performance);
  await start();
  await fix();
  press('Enter');
  performance.now = () => now() + 5000;
  press('Enter');
  performance.now = now;
  eq('one more Enter much later is the writer’s', editor.getBlocks().length, 3);
  await start();
  await fix();
  performance.now = () => now() + 3000;
  press('Enter');
  performance.now = now;
  eq('… but the first one, a moment after the fix, is still the panel’s', editor.getBlocks().length, 2);
  await start();
  await fix('button');
  performance.now = () => now() + 30000;
  press('Enter');
  performance.now = now;
  eq('… the first one too, long after the fix', editor.getBlocks().length, 3);
}
await start();
await fix();
press('Unidentified');
insert('', 'insertParagraph');
eq('Enter of a software keyboard with a key without a name: nothing', text(), 'Je tu ryba v textu. | Jde domů.');
await start();
await fix('button');
for (let i = 0; i < 3; i++) press(' ', { repeat: true });
eq('Space held on the button: nothing', text(), 'Je tu ryba v textu. | Jde domů.');
press(' ');
eq('… pressed anew it is a space', text(), 'Je tu ryba  v textu. | Jde domů.');
await start();
await fix();
press('Shift', { shiftKey: true });
press('Enter');
eq('Shift alone changes nothing about it', text(), 'Je tu ryba v textu. | Jde domů.');
await start();
await fix();
press('Tab');
eq('Tab goes to the panel, the element keeps its type', [where(), document.activeElement === panel.querySelector('button'), editor.getBlocks()[0].type], ['panel', true, 'action']);
await start();
await fix();
press('Tab', { shiftKey: true });
eq('Shift+Tab to its end', [where(), document.activeElement === panel.querySelector('button')], ['panel', false]);
await start();
await fix();
press('Escape');
eq('Esc closes the panel, the caret stays in the script', [spell.isOpen, where(), text()], [false, 'script a@10', 'Je tu ryba v textu. | Jde domů.']);
press('Enter');
eq('… and Enter is the script’s', editor.getBlocks().length, 3);
await start();
await fix();
wrong.add('domu');
editor.applyExternal(editor.getBlocks().map((b) => (b.id === 'b' ? { ...b, text: 'Jde domu.' } : b)), true, []);
spell.refresh(true);
await settle();
press('F7');
spell.start(1);
eq('F7 goes to the next one written meanwhile', [where(), status()], ['panel', 'Chyba 1 z 1']);

// ---- one click too many: the button is switched off, the panel around it gets the focus
await start();
await fix('button');
panel.focus();
eq('a click more on the switched off button: the focus back in the script', where(), 'script a@10');
type('!');
eq('… writing goes on there', text(), 'Je tu ryba! v textu. | Jde domů.');

// ---- the right-click menu in the script, the panel open at the same word (the menu leaves the focus nowhere)
for (const more of [true, false]) {
  // (Ignored for the rest of the session: a word of its own.)
  const word = more ? 'chibma' : 'chibna';
  wrong.add(word);
  await start(`Je tu ${word} v textu.`, more ? 'Jde zpatky.' : 'Jde domů.');
  const items = (await spell.menuFor({ index: 0, offset: 7 }))!;
  (document.activeElement as HTMLElement).blur();
  items.find((i) => i.label.startsWith('Ignorovat'))!.action!();
  await settle();
  eq(`the menu's „Ignorovat“, ${more ? 'another one left' : 'none left'}: writing goes on in the script`, where(), 'script a@12');
  press('Enter');
  eq('… its Enter is the script’s', editor.getBlocks().length, 3);
}

// ---- a word not known yet turns out to be wrong
await start();
hold = true;
wrong.add('rybba');
await fix('enter', 'rybba');
press('Enter');
hold = false;
for (const f of held.splice(0)) f();
await settle();
eq('replaced by a wrong word: the panel is at it again, with the focus', [where(), status(), text()], ['panel', 'Chyba 1 z 1', 'Je tu rybba v textu. | Jde domů.']);

// ---- another one left: the panel keeps the focus
await start('Je tu chiba v textu.', 'Jde zpatky.');
await fix();
eq('another one left: the panel goes to it', [document.activeElement === field(), status()], [true, 'Chyba 1 z 1']);

// ---- read-only, „Jen piš dál“
await start();
ro = true;
root.contentEditable = 'false';
button('Ignorovat').focus();
wrong.delete('chiba');
wrong.add('chibaro');
root.contentEditable = 'true';
ro = false;
await start('Je tu chibaro.');
ro = true;
root.contentEditable = 'false';
button('Ignorovat').focus();
button('Ignorovat').click();
await settle();
eq('read-only: the panel keeps the focus', [where(), status()], ['panel', NONE]);
ro = false;
root.contentEditable = 'true';
wrong.add('chibalock');
await start('Je tu chibalock.', 'Píšu.');
editor.selectRange('b', 5, 5);
document.dispatchEvent(new Event('selectionchange'));
editor.setWriteLock(true);
spell.start(1);
button('Ignorovat').focus();
button('Ignorovat').click();
await settle();
document.dispatchEvent(new Event('selectionchange'));
eq('„Jen piš dál“, a word above the writing left as it is: back to the writing, still locked', [where(), editor.writeLocked, ended], ['script b@5', true, 0]);
wrong.add('chibadole');
editor.setWriteLock(false);
await start('Píšu.', 'Je tu chibadole.');
editor.selectRange('a', 5, 5);
document.dispatchEvent(new Event('selectionchange'));
editor.setWriteLock(true);
spell.start(1);
button('Ignorovat').focus();
button('Ignorovat').click();
await settle();
document.dispatchEvent(new Event('selectionchange'));
eq('… a word below it: the same, the lock does not move', [where(), root.querySelector('.kw-from')?.getAttribute('data-id'), ended], ['script a@5', 'a', 0]);
editor.setWriteLock(false);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
