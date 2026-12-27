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
const { readProjectFile } = await import('./css-util');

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
    <header id="toolbar"><div id="global-bar" class="bar"><span id="save-status" hidden></span><span id="sync-status" hidden></span><button id="btn-file">Soubor</button></div><div id="context-bar" class="bar"><button id="btn-focus" aria-pressed="false">Soustředění</button></div></header>
    <div id="lock-banner" hidden></div>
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

  // Ctrl+A itself (the browser's own would start at the dimmed element): the editor selects the writable part.
  elOf(n1).textContent = 'Konec';
  select(n1, 3);
  key('a', { code: 'KeyA', ctrlKey: true });
  const ka = window.getSelection()!.getRangeAt(0);
  eq('K9b Ctrl+A key: the whole writable part selected', [ka.startContainer === elOf(n1) || elOf(n1).contains(ka.startContainer), ka.startOffset, ka.collapsed, ka.toString()], [true, 0, false, 'Konec']);
  elOf(n1).replaceChildren(document.createElement('br'));

  // Zpět: the new element goes, the caret back in d1 – d1 is writable again (own step back).
  ed.undo();
  await settle();
  eq('K10 Zpět removes the new element', ids(), ['s1', 'a1', 'c1', 'd1']);
  eq('K10 … and d1 is the writable one again', marks(), [true, 'c1', 'd1']);
  ed.redo();
  await selChanged();
  eq('K10 Znovu: the element back, still locked from d1 or later', marks()[0], true);

  // Zpět whose caret lands in an existing element above the boundary (the browser's selectionchange comes later):
  // that element is writable again.
  ed.load(START);
  select('c1', 2);
  ed.setWriteLock(true);
  ed.setTypeAtCaret('action'); // a step with the caret in c1
  select('d1', 1);
  await selChanged();
  eq('K10b the boundary slid to d1', marks(), [true, 'c1', 'd1']);
  quiet = true;
  ed.undo();
  quiet = false;
  eq('K10b Zpět with the caret in c1: c1 is the writable one again', [marks()[2], ed.getBlocks()[2].type], ['c1', 'character']);

  // Cut: of the locked text only a copy (one element – the browser's own delete is refused; more – the editor's).
  ed.load(START);
  select('d1', 2);
  ed.setWriteLock(true);
  const clip: Record<string, string> = {};
  const cut = () => {
    const ev = new Event('cut', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (clip[t] = v), getData: (t: string) => clip[t] ?? '' } });
    root.dispatchEvent(ev);
  };
  extend('d1', 3, 'a1', 2);
  cut();
  eq('K15 a cut reaching the locked text: copied, nothing removed', [!!clip['text/plain'], ed.getBlocks().map((b) => b.text)], [true, START.map((b) => b.text)]);
  eq('K15 … the browser\'s delete of a cut there is refused too', input('deleteByCut'), true);
  extend('d1', 1, 'd1', 4);
  eq('K15 a cut inside the writable element: let through', input('deleteByCut'), false);

  // A spelling fix aims at its own range (not the caret): one in the locked text is refused.
  select('d1', 2);
  const ev = new InputEvent('beforeinput', { inputType: 'insertReplacementText', data: 'Petra', bubbles: true, cancelable: true });
  const target = document.createRange();
  target.setStart(...point('a1', 0));
  target.setEnd(...point('a1', 4));
  Object.defineProperty(ev, 'getTargetRanges', { value: () => [target] });
  root.dispatchEvent(ev);
  eq('K16 a spelling fix of locked text (its target range): refused', ev.defaultPrevented, true);

  // Enter over a selection from the start of the writable element: no line above it.
  extend('d1', 0, 'd1', 2);
  key('Enter');
  eq('K17 Enter over a selection at the start: nothing', ids(), ['s1', 'a1', 'c1', 'd1']);

  // Composed text (IME, dead keys) can't be refused: a selection reaching the locked text shrinks first.
  extend('d1', 3, 'a1', 1);
  root.dispatchEvent(new Event('compositionstart', { bubbles: true }));
  root.dispatchEvent(new Event('compositionend', { bubbles: true }));
  eq('K18 composition over the locked text: the selection collapses at its anchor', [window.getSelection()!.isCollapsed, caretId(), window.getSelection()!.focusOffset], [true, 'd1', 3]);

  // Several lines pasted at the very start of the writable element: they are the new text – writable.
  select('d1', 0);
  paste('Druhá věta.\n\nPETR\nTřetí.');
  const pasted = ids().filter((x) => !['s1', 'a1', 'c1', 'd1'].includes(x));
  eq('K19 a paste at the start: new elements before d1', pasted.length > 0, true);
  eq('K19 … written from the first of them (not hidden, not locked)', marks()[2], ids()[3]);

  // A panel changing the locked text (a scene deleted / moved, a fix) ends the lock; elsewhere it stays.
  ed.load(START);
  select('d1', 2);
  ed.setWriteLock(true);
  ends.length = 0;
  ed.replaceBlocks([...ed.getBlocks(), B('z1', 'Konec.')]);
  eq('K20 a panel adding after the boundary: the lock stays', [ed.writeLocked, ends], [true, []]);
  ed.replaceBlocks(ed.getBlocks().filter((b) => b.id !== 's1'));
  eq('K20 a panel deleting a locked scene: the lock ends (said)', [ed.writeLocked, ends], [false, ['edit']]);
  select('d1', 2);
  ed.setWriteLock(true);
  ends.length = 0;
  ed.replaceText('d1', 0, 4, 'Ahoj', 'Čau');
  eq('K21 the spelling panel fixing the writable element: the lock stays', [ed.writeLocked, ends], [true, []]);
  ed.replaceText('a1', 0, 4, 'Petr', 'Pavel');
  eq('K21 … fixing locked text: the lock ends (said), the fix done', [ed.writeLocked, ends, ed.getBlocks().find((b) => b.id === 'a1')?.text], [false, ['edit'], 'Pavel sedí u okna.']);

  // Working notes (D-165) are elements of the script like any other: above the boundary hidden and locked,
  // in the writable part written as usual – „[[“ still turns an empty element into one.
  ed.load([B('s1', 'INT. KAVÁRNA - DEN', 'scene'), B('n0', 'Ověřit jméno kavárny.', 'note'), B('a1', 'Petr sedí.'), B('e1', '')]);
  select('e1', 0);
  ed.setWriteLock(true);
  eq('K22 a note two elements above: hidden (neither dimmed nor writable)', marks(), [true, 'a1', 'e1']);
  extend('e1', 0, 'n0', 3);
  eq('K22 typing over a selection reaching the note: refused', input('insertText', 'x'), true);
  select('e1', 0);
  root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: '[', bubbles: true, cancelable: true }));
  elOf('e1').textContent = '[';
  select('e1', 1);
  const nb = new InputEvent('beforeinput', { inputType: 'insertText', data: '[', bubbles: true, cancelable: true });
  root.dispatchEvent(nb);
  eq('K22 „[[“ in the writable element: a working note', [nb.defaultPrevented, ed.getBlocks().find((b) => b.id === 'e1')?.type], [true, 'note']);
  eq('K22 … the note is the writable element', marks()[2], 'e1');

  // A collaborator deletes the writable element: the caret's element takes over, nothing breaks.
  ed.load(START);
  select('d1', 2);
  ed.setWriteLock(true);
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
  const stays: boolean[] = [];
  const fv = new FocusView({ editor: ed, inEditor: () => document.body.dataset.view === 'editor', readOnly: () => readOnly, say: (m, stay) => (said.push(m), stays.push(!!stay)) }, app, document.getElementById('btn-focus'));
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
  await settle(400);
  eq('V3 the left edge (after a moment): the tucked ScriptNotes', app.classList.contains('peek-left'), true);
  move(window.innerWidth - 1, 300);
  eq('V3 the right edge: not at once (the scroll bar is there)', app.classList.contains('peek-right'), false);
  await settle(400);
  eq('V3 the right edge after a moment: the tucked Kontrola', [app.classList.contains('peek-right'), app.classList.contains('peek-left')], [true, false]);
  eq('V3 … the corner buttons move beside the panel (measured), the panel between the bars', [float.style.getPropertyValue('--focus-rp-w') !== '', app.style.getPropertyValue('--focus-tb-h')], [true, '0px']);
  move(400, window.innerHeight - 1);
  eq('V3 the bottom edge: the status bar and scenes', app.classList.contains('peek-bottom'), true);
  move(400, 300, root);
  await settle(700);

  // A tucked panel closed meanwhile is not tucked any more: opened again, it shows.
  document.getElementById('check-panel')!.hidden = true;
  await settle();
  eq('V4 a tucked panel closed: no longer tucked', document.getElementById('check-panel')!.classList.contains('focus-tucked'), false);
  move(window.innerWidth - 1, 300);
  await settle(400);
  eq('V4 … and the right edge has nothing to show now', app.classList.contains('peek-right'), false);
  move(400, 300, root);

  // A panel opened in the mode shows as usual (not tucked away).
  document.getElementById('breakdown-panel')!.hidden = false;
  await settle();
  eq('V4b a panel opened in the mode: not tucked', document.getElementById('breakdown-panel')!.classList.contains('focus-tucked'), false);
  document.getElementById('breakdown-panel')!.hidden = true;

  // The corner's buttons and a panel shown (#781): beside each other, and in a narrow window one under the other.
  {
    const W = window.innerWidth;
    const px = (v: string) => parseFloat(v) || 0;
    const box = (el: HTMLElement, at: () => { left: number; top: number; width: number; height: number }) =>
      (el.getBoundingClientRect = () => {
        const { left, top, width, height } = at();
        return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => '' } as DOMRect;
      });
    const v = (name: string) => px(float.style.getPropertyValue(name));
    const drop = (el: HTMLElement) => px(el.style.getPropertyValue('--focus-drop'));
    box(float, () => ({ left: W - 12 - v('--focus-rp-w') - 300, top: 8 + px(app.style.getPropertyValue('--focus-tb-h')), width: 300, height: 30 }));
    // The find bar, as findbar.ts makes it: in the corner of the text, 560 px wide.
    const find = document.createElement('div');
    find.className = 'find-bar';
    find.hidden = true;
    document.getElementById('editor-view')!.append(find);
    box(find, () => ({ left: W - 12 - 560, top: 8 + drop(find), width: 560, height: 40 }));
    const right = document.getElementById('breakdown-panel')!;
    const left = document.getElementById('notes-panel')!;
    let wide = 320;
    box(right, () => ({ left: W - wide, top: drop(right), width: wide, height: 500 }));
    left.classList.remove('focus-tucked');
    left.hidden = true;
    box(left, () => ({ left: 0, top: drop(left), width: 320, height: 500 }));
    const over = (p: HTMLElement) => {
      const [a, b] = [float.getBoundingClientRect(), p.getBoundingClientRect()];
      return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
    };
    right.hidden = false;
    await settle();
    eq('V9 a panel opened on the right: the buttons beside it, the panel where it was', [v('--focus-rp-w'), drop(right), over(right)], [320, 0, false]);
    find.hidden = false;
    window.dispatchEvent(new Event('resize'));
    eq('V9 … with the find bar: it starts below the buttons, the panel stays', [over(find), find.getBoundingClientRect().top, drop(right), over(right)], [false, 46, 0, false]);
    right.hidden = true;
    await settle();
    eq('V9 the find bar alone: below the buttons in their corner', [over(find), find.getBoundingClientRect().top, float.style.getPropertyValue('--focus-rp-w')], [false, 46, '']);
    find.hidden = true;
    right.hidden = false;
    await settle();
    // The top bar revealed: over the panels otherwise.
    const bar = document.getElementById('toolbar')!;
    let tall = 86;
    box(bar, () => ({ left: 0, top: 0, width: W, height: tall }));
    move(400, 0);
    eq('V9 the top bar revealed: the panel below it, the buttons beside the panel', [right.getBoundingClientRect().top, v('--focus-rp-w'), over(right)], [86, 320, false]);
    tall = 130;
    window.dispatchEvent(new Event('resize'));
    eq('V9 … its rows wrapped (the window turned): both below it still', [float.getBoundingClientRect().top, right.getBoundingClientRect().top], [138, 130]);
    move(400, 300, root);
    await settle(700);
    eq('V9 … hidden again: the panel where it was', [app.classList.contains('peek-top'), drop(right)], [false, 0]);
    delete (bar as Partial<HTMLElement>).getBoundingClientRect;
    wide = W - 100;
    window.dispatchEvent(new Event('resize'));
    eq('V9 no room beside it: the panel starts below the buttons', [v('--focus-rp-w'), right.getBoundingClientRect().top, over(right)], [0, 46, false]);
    // Placed again with nothing changed: nothing is taken away meanwhile (a panel scrolled to its end would jump).
    const { style } = right;
    let writes = 0;
    const [set, remove] = [style.setProperty, style.removeProperty];
    style.setProperty = (...a) => (writes++, set.apply(style, a));
    style.removeProperty = (n) => (writes++, remove.call(style, n));
    window.dispatchEvent(new Event('resize'));
    eq('V9 … placed again: the same, untouched', [right.getBoundingClientRect().top, writes], [46, 0]);
    delete (style as Partial<CSSStyleDeclaration>).setProperty;
    delete (style as Partial<CSSStyleDeclaration>).removeProperty;
    wide = W - 320 - 200;
    left.hidden = false;
    await settle();
    eq('V9 between two panels without room: none of them is under the buttons', [over(left), over(right), right.getBoundingClientRect().top], [false, false, 46]);
    left.hidden = true;
    right.hidden = true;
    await settle();
    eq('V9 closed: the buttons back in the corner', [float.style.getPropertyValue('--focus-rp-w'), drop(right)], ['', 0]);
    wide = W - 100;
    right.hidden = false;
    await settle();
    fv.exit();
    eq('V9 the mode ended: nothing stays on the panel', right.style.getPropertyValue('--focus-drop'), '');
    fv.enter();
    eq('V9 a panel open before the mode: tucked, the buttons in the corner', [right.classList.contains('focus-tucked'), float.style.getPropertyValue('--focus-rp-w')], [true, '']);
    right.hidden = true;
    await settle();
    for (const el of [float, right, left]) delete (el as Partial<HTMLElement>).getBoundingClientRect;
    find.remove();
  }

  // A saving error while the bars are hidden: said in the notice bar, staying; once per error text.
  const saveSt = document.getElementById('save-status')!;
  said.length = 0;
  saveSt.hidden = false;
  saveSt.textContent = '⚠ Neuloženo – disk je plný';
  saveSt.dataset.state = 'error';
  await settle();
  eq('V4c a saving error in the mode: said once, staying until closed', [said, stays[stays.length - 1]], [['⚠ Neuloženo – disk je plný'], true]);
  saveSt.dataset.state = 'error';
  saveSt.title = 'x';
  await settle();
  eq('V4c … not again for the same error', said.length, 1);
  saveSt.dataset.state = 'ok';
  saveSt.textContent = 'Uloženo';
  await settle();
  saveSt.textContent = '⚠ Neuloženo – disk je plný';
  saveSt.dataset.state = 'error';
  await settle();
  eq('V4c … again after it was fixed and failed anew', said.length, 2);
  saveSt.dataset.state = 'ok';
  saveSt.hidden = true;

  // Esc in a revealed bar hides the bar first; the mode stays.
  move(400, 0);
  document.getElementById('btn-file')!.focus();
  const escInBar = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  eq('V4d Esc in a revealed bar: hides it, the mode stays', [fv.esc(escInBar), app.classList.contains('peek-top'), fv.isOn], [true, false, true]);

  // Touch: „Lišty“ shows all, a tap into the script hides them.
  const bars = float.querySelector<HTMLButtonElement>('.focus-bars')!;
  bars.click();
  eq('V5 the touch button shows the bars', [app.classList.contains('peek-top'), app.classList.contains('peek-bottom'), bars.getAttribute('aria-pressed')], [true, true, 'true']);
  document.getElementById('editor-view')!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
  eq('V5 a tap into the script hides them', app.classList.contains('peek-top'), false);
  eq('V5 … and the measures are gone', float.style.getPropertyValue('--focus-rp-w'), '');

  // Jen piš dál from the corner; read-only refuses it.
  select('d1', 2);
  float.querySelector<HTMLButtonElement>('.focus-kw')!.click();
  eq('V6 Jen piš dál on from the corner', [ed.writeLocked, float.querySelector('.focus-kw')!.getAttribute('aria-pressed')], [true, 'true']);
  eq('V6 … said (the screen reader hears it)', /zapnuto/.test(said[said.length - 1] ?? ''), true);
  float.querySelector<HTMLButtonElement>('.focus-kw')!.click();
  eq('V6 … and off, said', [ed.writeLocked, /vypnuto/.test(said[said.length - 1] ?? '')], [false, true]);
  readOnly = true;
  said.length = 0;
  fv.toggleKeepWriting();
  eq('V6 a read-only project: not turned on, said why', [ed.writeLocked, /jen pro čtení/.test(said[0] ?? '')], [false, true]);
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

  // The paragraph with the caret stays where it is on the screen (#794). 120 paragraphs of 100 px in a view of 800 px, the
  // bars above it (60 px) shown only without the mode; the browser never scrolls past the ends.
  const LONG = Array.from({ length: 120 }, (_, i) => B(`p${i}`, `Odstavec ${i}.`));
  const view = document.getElementById('editor-view')!;
  view.classList.add('scroll');
  const viewTop = () => (app.classList.contains('focus-mode') ? 0 : 60);
  const visible = () => {
    const els = Array.from(root.children) as HTMLElement[];
    return root.classList.contains('kw') ? els.slice(Math.max(0, els.findIndex((e) => e.classList.contains('kw-from')) - 1)) : els;
  };
  const pad = () => 96 + (root.classList.contains('kw') ? parseFloat(root.style.getPropertyValue('--kw-space')) || 0 : 0);
  let scrolled = 0;
  Object.defineProperty(view, 'clientHeight', { configurable: true, get: () => 800 });
  Object.defineProperty(view, 'scrollTop', { configurable: true, get: () => Math.max(0, Math.min(scrolled, pad() + visible().length * 100 - 800)), set: (v: number) => void (scrolled = Math.max(0, Math.min(v, pad() + visible().length * 100 - 800))) });
  view.getBoundingClientRect = () => ({ top: viewTop(), bottom: viewTop() + 800, left: 0, right: 800, width: 800, height: 800 }) as DOMRect;
  let measured = 0;
  const own = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    if (this.parentNode !== root) return own.call(this);
    measured++;
    const i = visible().indexOf(this);
    if (i < 0) return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } as DOMRect;
    const top = viewTop() + pad() + i * 100 - view.scrollTop;
    return { top, bottom: top + 100, left: 0, right: 600, width: 600, height: 100 } as DOMRect;
  };
  root.style.paddingTop = '96px';
  root.getBoundingClientRect = () => ({ top: viewTop() - view.scrollTop, bottom: viewTop(), left: 0, right: 600, width: 600, height: 1 }) as DOMRect;
  const topOf = (id: string) => elOf(id).getBoundingClientRect().top;
  const start = async (id: string, at: number) => {
    if (fv.isOn) fv.exit();
    ed.load(LONG);
    await settle();
    select(id, 2);
    await selChanged();
    view.scrollTop = pad() + Number(id.slice(1)) * 100 - at;
  };
  await start('p87', 400);
  const was = topOf('p87');
  fv.toggleKeepWriting();
  eq('V10 „Jen piš dál“ on: the paragraph stays where it was (the bars gone, the text above hidden)', [ed.writeLocked, topOf('p87')], [true, was]);
  eq('V10 … with no more room above than it needs', view.scrollTop < 100, true);
  fv.toggleKeepWriting();
  eq('V10 … off: too', [ed.writeLocked, fv.isOn, topOf('p87'), root.style.getPropertyValue('--kw-space')], [false, true, was, '']);
  fv.toggleKeepWriting();
  measured = 0;
  fv.exit();
  eq('V10 „Ukončit“: too', [ed.writeLocked, fv.isOn, topOf('p87')], [false, false, was]);
  eq('V10 … without measuring every paragraph', measured < 40, true);
  for (const [what, end] of [
    ['another workspace coming', () => fv.leave()],
    ['the locked text changed from a panel', () => ed.replaceBlocks(LONG.map((b) => (b.id === 'p3' ? { ...b, text: 'Jinak.' } : b)))],
  ] as const) {
    await start('p87', 300);
    fv.toggleKeepWriting();
    const at = topOf('p87');
    end();
    eq(`V10 ${what}: too`, [ed.writeLocked, topOf('p87')], [false, at]);
  }
  await start('p1', 196);
  const near = topOf('p1');
  fv.toggleKeepWriting();
  eq('V10 near the start of the script: no room asked for that is not needed', [topOf('p1'), pad()], [near, 156]);
  // Scrolled away from the caret: the text seen stays, as long as it is not hidden.
  await start('p20', 100);
  view.scrollTop = pad() + 5000;
  const seen = topOf('p51');
  fv.toggleKeepWriting();
  eq('V10 the caret above the view: the text seen stays', topOf('p51'), seen);
  fv.exit();
  // The caret far below the view: it is shown, with no empty paper as high as the way to it.
  await start('p60', 100);
  view.scrollTop = 3000;
  fv.toggleKeepWriting();
  eq('V10 the caret below the view: shown, no room asked for', [ed.writeLocked, root.style.getPropertyValue('--kw-space'), topOf('p60') > -100 && topOf('p60') <= 700], [true, '', true]);
  fv.exit();
  // A place in the hidden text is shown: that one counts.
  await start('p87', 400);
  fv.toggleKeepWriting();
  let to = '';
  const into = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) { to = this.dataset.id ?? ''; };
  select('p10', 0);
  await selChanged();
  HTMLElement.prototype.scrollIntoView = into;
  eq('V10 a search result in the hidden text: it is scrolled to', [ed.writeLocked, to], [false, 'p10']);
  fv.exit();
  HTMLElement.prototype.getBoundingClientRect = own;
  const main = readProjectFile('src/main.ts').replace(/\r/g, '');
  const show = main.slice(main.indexOf('function showView(v: View) {'), main.indexOf('/** The toolbar for the layout'));
  eq('main.ts: the mode ends before the script is hidden', show.indexOf("if (layoutOf(v, state.split) !== 'editor') focusView.leave();") > 0 && show.indexOf('focusView.leave()') < show.indexOf('state.view = v;'), true);
  eq('focus.css: the room above', /\.script\.kw \{\s*padding-top: calc\(var\(--mt\) \+ var\(--kw-space, 0px\)\);/.test(readProjectFile('src/styles/focus.css')), true);
}

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
