// A held Ctrl+Z / Ctrl+Y (#741): its repeats wait until the step before is on the screen and none is left over once the
// key is let go; single presses are never dropped. And the end of a pasted text: in view, also after its pages are drawn.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { paginateLines } = await import('../src/paginate');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const later = () => new Promise((r) => setTimeout(r, 5));
/** The frames the page asked for: drawn only when the test says so. */
let frames: (() => void)[] = [];
(globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = (f: () => void) => frames.push(f);
const draw = async () => {
  for (const f of frames.splice(0)) f();
  await later();
};

const make = () => {
  const view = document.body.appendChild(document.createElement('div'));
  view.className = 'scroll';
  const root = view.appendChild(document.createElement('div'));
  root.contentEditable = 'true';
  return { ed: new ScriptEditor(root, { change() {}, caret() {} }), root, view };
};
const send = (root: HTMLElement, ev: Event, at = performance.now()) => {
  Object.defineProperty(ev, 'timeStamp', { value: at });
  root.dispatchEvent(ev);
  return ev.defaultPrevented;
};

{
  const { ed, root } = make();
  const steps = (n: number) => {
    ed.load([B('a', 'Text 0')]);
    for (let i = 1; i <= n; i++) ed.replaceBlocks([B('a', `Text ${i}`)], undefined, true);
  };
  const at = () => Number(ed.getBlocks()[0].text.slice(5));
  const key = (k: string, repeat = false, time?: number, more: KeyboardEventInit = {}) => send(root, new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: true, repeat, bubbles: true, cancelable: true, ...more }), time);
  const up = () => root.dispatchEvent(new KeyboardEvent('keyup', { key: 'z', bubbles: true }));

  steps(30);
  await settle();
  root.focus();
  const seen: number[] = [];
  let stopped = key('z');
  for (let i = 0; i < 6; i++) {
    for (let k = 0; k < 4; k++) stopped = key('z', true) && stopped;
    seen.push(at());
    await draw();
  }
  eq('held: one step for every frame, however fast the key repeats', seen, [29, 28, 27, 26, 25, 24]);
  eq('… the browser never gets the key', stopped, true);
  // Pressed while the step was being drawn, told only after it.
  const old = performance.now();
  key('z', true);
  key('z', true, old);
  await draw();
  key('z', true, old);
  eq('… a repeat from before the step was on the screen is dropped', at(), 23);
  // The app's refresh a moment later: what is pressed during it may be told after the key was let go.
  await later();
  ed.untilDrawn();
  const during = performance.now();
  key('z', true);
  await draw();
  key('z', true, during);
  up();
  await draw();
  eq('… nothing goes on after the key is let go, nor after the refresh', at(), 23);

  for (let i = 0; i < 10; i++) key('z');
  eq('single presses, no frame between them: every one is a step', at(), 13);
  for (let i = 0; i < 3; i++) key('y');
  for (let i = 0; i < 2; i++) key('z', false, undefined, { shiftKey: true });
  eq('… Znovu too', at(), 18);
  key('y', true);
  key('z', true, undefined, { shiftKey: true });
  eq('… a repeat right after them waits', at(), 18);
  await draw();
  key('y', true);
  key('y', true);
  eq('held Ctrl+Y: one step a frame', at(), 19);
  await draw();
  key('z', true, undefined, { shiftKey: true });
  key('z', true, undefined, { shiftKey: true });
  eq('… Ctrl+Shift+Z too', at(), 20);
  await draw();
  // Two steps before the first is drawn: the wait is for the last one.
  key('z');
  const first = frames.splice(0);
  key('z');
  for (const f of first) f();
  await later();
  key('z', true);
  eq('… the last step counts, not the one before it', at(), 18);
  await draw();

  // The browser's own „Zpět“ – with a key held it comes again and again, from a menu once.
  const own = (t: string) => send(root, new InputEvent('beforeinput', { inputType: t, bubbles: true, cancelable: true }));
  const held = (repeat: boolean, time?: number) => key('Backspace', repeat, time, { ctrlKey: false, altKey: true });
  held(false);
  own('historyUndo');
  held(true);
  own('historyUndo');
  own('historyUndo');
  eq('historyUndo of a held key: waits', at(), 17);
  const before = performance.now();
  await draw();
  held(true, before);
  own('historyUndo');
  eq('… nor one pressed before the last was on the screen', at(), 17);
  up();
  own('historyUndo');
  own('historyUndo');
  own('historyRedo');
  eq('… from a menu: every one', at(), 16);
  await draw();
  held(true);
  root.dispatchEvent(new Event('blur'));
  own('historyUndo');
  own('historyUndo');
  eq('… also when the key was let go elsewhere', at(), 14);
  await draw();

  // Shift held for the system's menu, a refresh behind it, then „Zpět“ there.
  key('Shift', true, undefined, { ctrlKey: false, shiftKey: true });
  await later();
  ed.untilDrawn();
  await draw();
  own('historyUndo');
  own('historyRedo');
  own('historyUndo');
  eq('… also with Shift held for the menu', at(), 13);
  await draw();
  ed.redo();

  ed.undo();
  ed.undo();
  ed.redo();
  eq('the buttons ↶ ↷: every click', at(), 13);
}

// ---------------------------------------------------------------- the end of a pasted text
{
  const { ed, root, view } = make();
  const el = (id: string) => root.querySelector<HTMLElement>(`.el[data-id="${id}"]`)!;
  Object.defineProperty(view, 'clientHeight', { get: () => 800 });
  view.getBoundingClientRect = () => ({ top: 0, bottom: 800 }) as DOMRect;
  // A line is 20 px, a page break 300 px.
  const caretEl = () => {
    let n: Node | null = window.getSelection()!.focusNode;
    while (n && n.parentNode !== root) n = n.parentNode;
    return n as HTMLElement;
  };
  const top = (e: HTMLElement) => {
    let y = 0;
    for (const x of Array.from(root.children) as HTMLElement[]) {
      if (x.dataset.break) y += 300;
      if (x === e) return y - view.scrollTop;
      y += 20;
    }
    return NaN;
  };
  // The browser scrolls to whole pixels of the display: at 125 % the caret stays a fraction over the edge (#773).
  let short = 0;
  Range.prototype.getClientRects = () => [{ top: top(caretEl()), bottom: top(caretEl()) + 20 }] as never;
  Element.prototype.scrollIntoView = function (this: Element) {
    const y = top(this as HTMLElement);
    if (y < 0) view.scrollTop += y;
    else if (y + 20 > 800) view.scrollTop += y + 20 - 800 - short;
  };
  const caret = (id: string, offset: number) => {
    root.focus();
    window.getSelection()!.collapse(el(id).firstChild ?? el(id), offset);
  };
  const paste = (text: string) => {
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
    root.dispatchEvent(ev);
  };
  const pages = () => ed.applyPagination(paginateLines(ed.getBlocks(), 14));
  const start = async (id: string, offset: number) => {
    ed.load(Array.from({ length: 40 }, (_, i) => B(`p${i}`, `Odstavec ${i}.`)));
    await settle();
    pages();
    caret(id, offset);
    view.scrollTop = 0;
    el(id).scrollIntoView();
  };
  const inView = () => top(caretEl()) >= 0 && top(caretEl()) + 20 <= 800;
  const LONG = Array.from({ length: 50 }, (_, i) => `Vložený ${i}.`).join('\n\n');
  const atBreak = async () => {
    await start('p0', 0);
    return (root.querySelector('[data-break]') as HTMLElement).dataset.id!;
  };
  const broken = await atBreak();
  for (const [name, id, offset] of [['at the end', 'p39', 12], ['in the middle', 'p20', 4], ['at a page break', broken, 0]] as const) {
    await start(id, offset);
    paste(LONG);
    const now = inView();
    const y = view.scrollTop;
    pages();
    eq(`a long text pasted ${name}: its end in view, at once and with its pages`, [now, caretEl().textContent, inView(), view.scrollTop > y], [true, 'Vložený 49.', true, true]);
    // Later pages that push the caret out are none of the paste's.
    for (const e of root.querySelectorAll<HTMLElement>('[data-break]')) delete e.dataset.break;
    view.scrollTop = 0;
    caretEl().scrollIntoView();
    const still = [view.scrollTop, inView()];
    pages();
    eq('… the next refresh scrolls nothing', [view.scrollTop, still[1], inView()], [still[0], true, false]);
  }
  for (const by of [0.2, 0.9]) {
    short = by;
    await start('p20', 4);
    paste(LONG);
    const over = Math.round((top(caretEl()) + 20 - 800) * 10) / 10;
    pages();
    eq(`its end ${by} px under the edge of the view: held as in it`, [over, top(caretEl()) + 20 - 800 < 1], [by, true]);
  }
  short = 0;
  // Above the view: a fraction is in it as well, a line further up isn't.
  for (const [by, held] of [[0.5, true], [100, false]] as const) {
    await start('p20', 4);
    paste(LONG);
    view.scrollTop += top(caretEl()) + by;
    const y = view.scrollTop;
    pages();
    eq(`its line ${by} px over the upper edge: ${held ? 'held' : 'the view stays'}`, [inView() || Math.abs(top(caretEl())) < 1, view.scrollTop === y], [held, !held]);
  }
  // A whole pixel under it is out of the view: scrolled away from, so nothing goes back to it.
  await start('p20', 4);
  paste(LONG);
  view.scrollTop -= 1;
  const off = view.scrollTop;
  pages();
  eq('… a whole pixel: out of it', view.scrollTop, off);
  await start('p20', 4);
  const was = view.scrollTop;
  paste('slovo');
  pages();
  eq('a word pasted in view: nothing moves', [view.scrollTop, inView()], [was, true]);
  await start('p20', 4);
  paste(LONG);
  view.scrollTop = 0;
  pages();
  eq('scrolled away before the pages are drawn: the view stays', view.scrollTop, 0);
  await start('p20', 4);
  paste(LONG);
  // (A smooth way there, only just begun.)
  const jump = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = () => {};
  ed.selectRange((caretEl().previousElementSibling as HTMLElement).dataset.id!, 0, 2);
  Element.prototype.scrollIntoView = jump;
  const there = view.scrollTop;
  const shown = inView();
  pages();
  eq('… on its way elsewhere too', [shown, view.scrollTop], [true, there]);
  await start('p20', 4);
  view.scrollTop = 0;
  paste('');
  eq('nothing on the clipboard: nothing moves', view.scrollTop, 0);
  // The stash's list is no page of the script: a word pasted there scrolls nothing.
  await start('p20', 4);
  view.className = '';
  view.scrollTop = 0;
  paste('slovo');
  pages();
  eq('in the stash: a word scrolls nothing', view.scrollTop, 0);
  view.className = 'scroll';
  // Into a working note: its text stays one paragraph.
  ed.load([...Array.from({ length: 60 }, (_, i) => B(`p${i}`, `Odstavec ${i}.`)), B('n', 'Ověřit.', 'note')]);
  await settle();
  caret('n', 7);
  view.scrollTop = 0;
  paste(LONG);
  eq('into a working note out of the view: to it', [caretEl().dataset.id, inView()], ['n', true]);
  // „Jen piš dál“: pasted at the very start of the writable part.
  await start('p39', 0);
  ed.setWriteLock(true);
  paste(LONG);
  pages();
  eq('„Jen piš dál“: in view', inView(), true);
  ed.setWriteLock(false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
