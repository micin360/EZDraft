// Režim soustředění (#343, D-167) in the DOM: „Jen piš dál“ in the real ScriptEditor (what is hidden, what
// can be written, Backspace, Enter, paste, cut, Ctrl+A, the boundary sliding, Zpět / Znovu, a collaborator,
// a search result in the hidden text) and the view (bars and panels away, edges, Esc, another workspace,
// the touch buttons, the palette's commands). Never counts the shared list of commands (D-138).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { FocusView } = await import('../src/focusview');
const { getCommand } = await import('../src/commands');
const { helpTopics } = await import('../src/helptopics');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });

// The app's frame, as index.html has it (the parts the mode hides).
document.body.innerHTML = `
  <div id="app">
    <header id="toolbar"><div id="global-bar" class="bar"></div><div id="context-bar" class="bar"><button id="btn-focus" aria-pressed="false">Soustředění</button></div></header>
    <div id="main">
      <aside id="sidebar"></aside>
      <aside id="notes-panel" hidden></aside>
      <section class="views"><div id="editor-view"><div id="script" class="script"></div></div></section>
      <aside id="breakdown-panel" class="side-panel" hidden></aside>
      <aside id="check-panel" class="side-panel" hidden></aside>
      <aside id="conflicts-panel" class="side-panel" hidden></aside>
    </div>
    <div id="notice" hidden></div>
    <footer id="statusbar"></footer>
  </div>`;
document.body.dataset.view = 'editor';
const root = document.getElementById('script')!;
root.contentEditable = 'true';
const ends: string[] = [];
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, lockEnded: (why) => ends.push(why) });

// happy-dom sends selectionchange at once; a browser sends it later. The selection is set quietly here and
// the event sent by selChanged() – as a browser would, after the keys typed meanwhile.
let quiet = false;
window.addEventListener('selectionchange', (e) => { if (quiet) e.stopImmediatePropagation(); }, true);
document.addEventListener('selectionchange', (e) => { if (quiet) e.stopImmediatePropagation(); }, true);

const elOf = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
function point(id: string, offset: number): [Node, number] {
  const el = elOf(id);
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let n: Node | null;
  let rest = offset;
  while ((n = walker.nextNode())) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el, 0];
}
/** A selection extended from (anchorId, a) to (focusId, f) – Shift+arrows: the anchor stays where it was. */
function extend(anchorId: string, a: number, focusId: string, f: number) {
  root.focus();
  quiet = true;
  window.getSelection()!.setBaseAndExtent(...point(anchorId, a), ...point(focusId, f));
  quiet = false;
}
function select(id: string, from: number, toId = id, to = from) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = window.getSelection()!;
  quiet = true;
  sel.removeAllRanges();
  sel.addRange(r);
  quiet = false;
}
const caretId = () => {
  const s = window.getSelection()!;
  let n: Node | null = s.focusNode;
  while (n && n.parentNode !== root) n = n.parentNode;
  return (n as HTMLElement | null)?.dataset?.id ?? null;
};
const selChanged = async () => {
  document.dispatchEvent(new Event('selectionchange'));
  await settle();
};
/** A beforeinput as the browser sends it; true = the editor refused it. */
const input = (inputType: string, data: string | null = null) => {
  const ev = new InputEvent('beforeinput', { inputType, data, bubbles: true, cancelable: true });
  root.dispatchEvent(ev);
  return ev.defaultPrevented;
};
const key = (k: string, o: KeyboardEventInit = {}) => root.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true, ...o }));
function paste(text: string) {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
  root.dispatchEvent(ev);
}
const ids = () => ed.getBlocks().map((b) => b.id);
const marks = () => [root.classList.contains('kw'), root.querySelector<HTMLElement>('.kw-prev')?.dataset.id ?? null, root.querySelector<HTMLElement>('.kw-from')?.dataset.id ?? null];

const START = [B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('a1', 'Petr sedí u okna.'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue')];

// ---------------------------------------------------------------- „Jen piš dál“ in the editor
{
  ed.load(START);
  await settle();
  select('d1', 2);
  ed.setWriteLock(true);
  eq('K1 on: written from the caret element, the one above dimmed', marks(), [true, 'c1', 'd1']);
  eq('K1 writeLocked', ed.writeLocked, true);

  eq('K2 typing in the writable element: let through', input('insertText', 'x'), false);
  select('d1', 3);
  eq('K2 Backspace inside it: let through (Q2 a)', input('deleteContentBackward'), false);
  select('d1', 0);
  eq('K3 Backspace at its start: refused (no joining with the locked one)', input('deleteContentBackward'), true);
  eq('K3 … the script unchanged', ids(), ['s1', 'a1', 'c1', 'd1']);
  key('Enter');
  eq('K4 Enter at the start of a non-empty one: nothing (no line above)', ids(), ['s1', 'a1', 'c1', 'd1']);
  // The caret on the dimmed element above (before the editor puts it back): nothing typed there.
  select('c1', 2);
  eq('K5 typing into locked text: refused', input('insertText', 'y'), true);
  eq('K5 a spelling replacement there: refused', input('insertReplacementText', 'z'), true);
  await selChanged();
  eq('K5 … and the caret goes back to the writable element', caretId(), 'd1');
  extend('d1', 2, 'a1', 2);
  await selChanged();
  eq('K6 Shift+↑ into the locked part: the lock stays', ed.writeLocked, true);
  eq('K6 typing over a selection from the locked part: refused', input('insertText', 'q'), true);
  eq('K6 deleting it: refused', input('deleteContentBackward'), true);
  paste('cizí text');
  eq('K6 a paste over it: refused, the script unchanged', ed.getBlocks().map((b) => b.text), START.map((b) => b.text));
  key('Tab');
  eq('K6 Tab (type change) with such a selection: nothing', ed.getBlocks().map((b) => b.type), START.map((b) => b.type));
  ed.setTypeAtCaret('action');
  eq('K6 a type change from the bar: nothing', ed.getBlocks().map((b) => b.type), START.map((b) => b.type));

  // Enter at the end: a new element, the caret goes there – the boundary slides, d1 dims, c1 hides.
  select('d1', 5);
  key('Enter');
  const n1 = ids()[4];
  eq('K7 Enter at the end: a new element', ids().length, 5);
  await selChanged();
  eq('K7 the boundary slid to the new element', marks(), [true, 'd1', n1]);
  select('d1', 1);
  await selChanged();
  eq('K8 caret onto the dimmed one: back to the writable one', [caretId(), window.getSelection()!.focusOffset], [n1, 0]);

  // Ctrl+A: only the writable part gets selected.
  root.focus();
  const all = document.createRange();
  all.selectNodeContents(root);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(all);
  await selChanged();
  const s = window.getSelection()!.getRangeAt(0);
  let first: Node | null = s.startContainer;
  while (first && first.parentNode !== root) first = first.parentNode;
  eq('K9 Ctrl+A selects only the writable part', (first as HTMLElement | null)?.dataset.id ?? (s.startContainer === root ? (root.children[s.startOffset] as HTMLElement)?.dataset.id : null), n1);

  // Zpět: the new element goes, the caret back in d1 – d1 is writable again (own step back).
  ed.undo();
  await settle();
  eq('K10 Zpět removes the new element', ids(), ['s1', 'a1', 'c1', 'd1']);
  eq('K10 … and d1 is the writable one again', marks(), [true, 'c1', 'd1']);
  ed.redo();
  await selChanged();
  eq('K10 Znovu: the element back, still locked from d1 or later', marks()[0], true);

  // A collaborator deletes the writable element: the caret's element takes over, nothing breaks.
  select('d1', 2);
  await selChanged();
  const from = marks()[2] as string;
  ed.applyExternal(ed.getBlocks().filter((b) => b.id !== from), true);
  eq('K11 their deletion of the writable element: the lock stays on a shown element', [marks()[0], ids().includes(marks()[2] as string)], [true, true]);

  // A search result / a scene chosen in the hidden text: the lock ends, said by the event.
  ed.load(START);
  select('d1', 1);
  ed.setWriteLock(true);
  ends.length = 0;
  select('s1', 0, 's1', 3);
  await selChanged();
  eq('K12 a selection put into the hidden text ends the lock', [ed.writeLocked, ends], [false, ['nav']]);
  eq('K12 … the marks gone', marks(), [false, null, null]);

  // Another project loaded: the lock ends silently.
  select('d1', 1);
  ed.setWriteLock(true);
  ends.length = 0;
  ed.load(START);
  eq('K13 another project: the lock ends', [ed.writeLocked, ends], [false, ['load']]);

  // Off: everything editable again.
  select('a1', 1);
  eq('K14 off: typing anywhere goes', input('insertText', 'x'), false);
}

// ---------------------------------------------------------------- the view
{
  const said: string[] = [];
  let readOnly = false;
  const app = document.getElementById('app')!;
  const fv = new FocusView({ editor: ed, inEditor: () => document.body.dataset.view === 'editor', readOnly: () => readOnly, say: (m) => said.push(m) }, app, document.getElementById('btn-focus'));
  ed.load(START);
  document.getElementById('notes-panel')!.hidden = false;
  document.getElementById('check-panel')!.hidden = false;
  fv.toggle();
  eq('V1 on: #app in the focus mode, the button pressed', [app.classList.contains('focus-mode'), document.getElementById('btn-focus')!.getAttribute('aria-pressed')], [true, 'true']);
  eq('V1 the open panels are tucked at their edge', [document.getElementById('notes-panel')!.dataset.focusEdge, document.getElementById('check-panel')!.dataset.focusEdge, document.getElementById('breakdown-panel')!.classList.contains('focus-tucked')], ['left', 'right', false]);
  const float = app.querySelector<HTMLElement>('.focus-float')!;
  eq('V1 the corner buttons shown', [!!float, float.hidden, float.querySelectorAll('button').length], [true, false, 3]);

  const move = (x: number, y: number, target: EventTarget = document.body) => target.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, pointerType: 'mouse', bubbles: true }));
  move(400, 0);
  eq('V2 the pointer at the top edge: the bars shown', app.classList.contains('peek-top'), true);
  move(400, 30, document.getElementById('global-bar')!);
  eq('V2 … staying over them keeps them', app.classList.contains('peek-top'), true);
  move(400, 300, root);
  await settle(700);
  eq('V2 … leaving them hides them after a while', app.classList.contains('peek-top'), false);
  move(0, 300);
  eq('V3 the left edge: the tucked ScriptNotes', app.classList.contains('peek-left'), true);
  move(window.innerWidth - 1, 300);
  eq('V3 the right edge: the tucked Kontrola', [app.classList.contains('peek-right'), app.classList.contains('peek-left')], [true, false]);
  move(400, window.innerHeight - 1);
  eq('V3 the bottom edge: the status bar and scenes', app.classList.contains('peek-bottom'), true);
  move(400, 300, root);
  await settle(700);

  // A tucked panel closed meanwhile is not tucked any more: opened again, it shows.
  document.getElementById('check-panel')!.hidden = true;
  await settle();
  eq('V4 a tucked panel closed: no longer tucked', document.getElementById('check-panel')!.classList.contains('focus-tucked'), false);
  move(window.innerWidth - 1, 300);
  eq('V4 … and the right edge has nothing to show now', app.classList.contains('peek-right'), false);

  // Touch: „Lišty“ shows all, a tap into the script hides them.
  const bars = float.querySelector<HTMLButtonElement>('.focus-bars')!;
  bars.click();
  eq('V5 the touch button shows the bars', [app.classList.contains('peek-top'), app.classList.contains('peek-bottom'), bars.getAttribute('aria-pressed')], [true, true, 'true']);
  document.getElementById('editor-view')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  eq('V5 a tap into the script hides them', app.classList.contains('peek-top'), false);

  // Jen piš dál from the corner; read-only refuses it.
  select('d1', 2);
  float.querySelector<HTMLButtonElement>('.focus-kw')!.click();
  eq('V6 Jen piš dál on from the corner', [ed.writeLocked, float.querySelector('.focus-kw')!.getAttribute('aria-pressed')], [true, 'true']);
  float.querySelector<HTMLButtonElement>('.focus-kw')!.click();
  eq('V6 … and off', ed.writeLocked, false);
  readOnly = true;
  fv.toggleKeepWriting();
  eq('V6 a read-only project: not turned on, said', [ed.writeLocked, said.length > 0], [false, true]);
  readOnly = false;

  // Esc: taken above (a panel, the suggestions, the find bar) – nothing; under a dialog – nothing; else ends.
  const escEv = () => new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  const taken = escEv();
  taken.preventDefault();
  eq('V7 Esc taken already: the mode stays', [fv.esc(taken), fv.isOn], [false, true]);
  const dlg = document.createElement('dialog');
  dlg.setAttribute('open', '');
  document.body.append(dlg);
  eq('V7 Esc under a dialog: the mode stays', [fv.esc(escEv()), fv.isOn], [false, true]);
  dlg.remove();
  select('d1', 2);
  fv.toggleKeepWriting();
  eq('V7 Esc ends the mode', [fv.esc(escEv()), fv.isOn, app.classList.contains('focus-mode')], [true, false, false]);
  eq('V7 … and Jen piš dál with it, panels back', [ed.writeLocked, document.querySelectorAll('.focus-tucked').length, float.hidden], [false, 0, true]);

  // Another workspace ends the mode.
  fv.toggle();
  document.body.dataset.view = 'bible';
  await settle();
  eq('V8 another workspace ends the mode', fv.isOn, false);
  said.length = 0;
  fv.toggle();
  eq('V8 outside the Editor it does not start (said)', [fv.isOn, said.length], [false, 1]);
  document.body.dataset.view = 'editor';

  // The palette's commands and the help (by id – never the length of the shared list, D-138).
  eq('V9 commands registered with the shortcut', [getCommand('focus.toggle')?.keys, !!getCommand('focus.keepWriting'), !!getCommand('focus.exit'), !!getCommand('focus.fullscreen')], ['Ctrl+Shift+F', true, true, true]);
  getCommand('focus.toggle')!.run();
  eq('V9 the palette command turns it on', fv.isOn, true);
  eq('V9 „Ukončit“ offered only while on', getCommand('focus.exit')!.enabled!(), true);
  getCommand('focus.exit')!.run();
  eq('V9 … and ends it', [fv.isOn, getCommand('focus.exit')!.enabled!()], [false, false]);
  eq('V9 a help topic', helpTopics([], false).some((t) => t.id === 'focus'), true);
}

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
