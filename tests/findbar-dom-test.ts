// Najít a nahradit (#340, D-166) in the real ScriptEditor and FindBar: Nahradit and Nahradit vše are one step
// of Zpět / Znovu each (D-140, text and synopses together), a stale span is left, read-only never changes
// anything, the keys open the bar only where the script is on screen, the options survive a restart (device
// setting), the commands are in the registry with their shortcuts.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { FindBar } = await import('../src/findbar');
const { getCommand } = await import('../src/commands');
const { getSetting, storageChanged } = await import('../src/settings');
const { applyEdit } = await import('../src/revisions');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action', synopsis?: string): Block => ({ id, type, text, ...(synopsis ? { synopsis } : {}) });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

let changes = 0;
const root = document.createElement('div');
root.contentEditable = 'true';
const mount = document.createElement('div');
mount.append(root);
document.body.append(mount);
const lockEnds: string[] = [];
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {}, lockEnded: (why) => lockEnds.push(why) });
const start = [B('s1', 'INT. KAVÁRNA – DEN', 'scene', 'Petr čeká.'), B('a1', 'Petr sedí. PETR vstane, petrklíč.'), B('c1', 'PETR', 'character'), B('d1', 'Ahoj.', 'dialogue')];
const texts = () => ed.getBlocks().map((b) => `${b.id}:${b.text}${b.synopsis ? `|${b.synopsis}` : ''}`);
ed.load(start.map((b) => ({ ...b })));
await settle();
const startTexts = texts();

// ---- the editor's step
{
  changes = 0;
  const n = ed.replaceSpans(
    [
      { blockId: 'a1', field: 'text', start: 0, end: 4, expect: 'Petr', text: 'Jan' },
      { blockId: 'a1', field: 'text', start: 11, end: 15, expect: 'PETR', text: 'JAN' },
      { blockId: 's1', field: 'synopsis', start: 0, end: 4, expect: 'Petr', text: 'Jan' },
      { blockId: 'c1', field: 'text', start: 0, end: 4, expect: 'PAVEL', text: 'X' }, // stale: left
      { blockId: 'gone', field: 'text', start: 0, end: 1, expect: 'x', text: 'y' }, // no such element
    ],
    { blockId: 'a1', offset: 0 },
  );
  eq('E1 replaced spans counted (stale and missing left)', n, 3);
  eq('E1 … text and synopsis changed', texts(), ['s1:INT. KAVÁRNA – DEN|Jan čeká.', 'a1:Jan sedí. JAN vstane, petrklíč.', 'c1:PETR', 'd1:Ahoj.']);
  eq('E1 … a change event per pass (two spans in a1 = two passes)', changes, 2);
  ed.undo();
  eq('E2 one Zpět gives back all of it (synopsis too)', texts(), startTexts);
  ed.redo();
  eq('E3 one Znovu redoes all of it', texts(), ['s1:INT. KAVÁRNA – DEN|Jan čeká.', 'a1:Jan sedí. JAN vstane, petrklíč.', 'c1:PETR', 'd1:Ahoj.']);
  ed.undo();
  // Passes: each shows one changed place per element to whoever compares before and after (sync, revisions).
  const seen: string[] = [];
  const multi = [
    { blockId: 'a1', field: 'text' as const, start: 0, end: 4, expect: 'Petr', text: 'Jan' },
    { blockId: 'a1', field: 'text' as const, start: 11, end: 15, expect: 'PETR', text: 'JAN' },
    { blockId: 'a1', field: 'text' as const, start: 24, end: 28, expect: 'petr', text: 'jan' },
    { blockId: 'c1', field: 'text' as const, start: 0, end: 4, expect: 'PETR', text: 'JAN' },
  ];
  ed.replaceSpans(multi, undefined, () => seen.push(ed.getBlocks().find((b) => b.id === 'a1')!.text));
  eq('E1b passes from the end of the element, one place each', seen, ['Petr sedí. PETR vstane, janklíč.', 'Petr sedí. JAN vstane, janklíč.', 'Jan sedí. JAN vstane, janklíč.']);
  {
    // In revision mode the marks follow each pass: only the replaced words are new (never the stretch between).
    let marks: ReturnType<typeof applyEdit> = undefined;
    let prev = 'Petr sedí. PETR vstane, petrklíč.';
    for (const t of seen) {
      marks = applyEdit(marks, prev, t, 'r1');
      prev = t;
    }
    eq('E1b … revision marks only on the replaced words', marks?.m, [[0, 3, 'r1'], [10, 13, 'r1'], [22, 25, 'r1']]);
  }
  eq('E1b … one step for all passes', (ed.undo(), texts()), startTexts);
  eq('E1c overlapping spans: the later one only', ed.replaceSpans([multi[0], { ...multi[0], start: 2, end: 6, expect: 'tr s', text: 'X' }]), 1);
  ed.undo();
  eq('E4 nothing to replace = no step (Zpět then does nothing more)', ed.replaceSpans([{ blockId: 'a1', field: 'text', start: 0, end: 4, expect: 'Nic', text: 'x' }]), 0);
  ed.undo();
  eq('E4 … the script as at the start', texts(), startTexts);
  // „Jen piš dál“ (#343, D-167): replacing in the writable part keeps the lock; in the locked text above ends it (said).
  ed.selectRange('d1', 0, 0);
  ed.setWriteLock(true);
  ed.replaceSpans([{ blockId: 'd1', field: 'text', start: 0, end: 4, expect: 'Ahoj', text: 'Čau' }]);
  eq('E4b writable part: replaced, the lock stays', [texts()[3], ed.writeLocked, lockEnds], ['d1:Čau.', true, []]);
  ed.replaceSpans([{ blockId: 's1', field: 'synopsis', start: 0, end: 4, expect: 'Petr', text: 'Jan' }]);
  eq('E4c a synopsis is not the locked text: the lock stays', [ed.writeLocked, lockEnds], [true, []]);
  ed.replaceSpans([{ blockId: 'a1', field: 'text', start: 0, end: 4, expect: 'Petr', text: 'Jan' }]);
  eq('E4d the locked text above: replaced, the lock ends with a reason', [texts()[1], ed.writeLocked, lockEnds], ['a1:Jan sedí. PETR vstane, petrklíč.', false, ['edit']]);
  ed.undo();
  ed.undo();
  ed.undo();
  eq('E4e three Zpět = the start', texts(), startTexts);
  root.contentEditable = 'false';
  eq('E5 read-only: nothing replaced', ed.replaceSpans([{ blockId: 'a1', field: 'text', start: 0, end: 4, expect: 'Petr', text: 'Jan' }]), 0);
  root.contentEditable = 'true';
  eq('E5 … the script unchanged', texts(), startTexts);
}

// ---- the bar
let available = true;
let canEdit = true;
let shown = true;
let passes = 0;
const bar = new FindBar({ editor: ed, mount, available: () => available, shown: () => shown, replaced: () => passes++, canEdit: () => canEdit, mac: false });
let scrolls = 0;
mount.scrollBy = (() => scrolls++) as typeof mount.scrollBy;
const q = <T extends Element>(sel: string) => bar.host.querySelector<T>(sel)!;
const input = () => bar.host.querySelectorAll<HTMLInputElement>('.find-input')[0];
const replaceInput = () => bar.host.querySelectorAll<HTMLInputElement>('.find-input')[1];
const key = (k: string, init: KeyboardEventInit = {}, target: EventTarget = document) => {
  const e = new KeyboardEvent('keydown', { key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(e);
  return e;
};
const type = async (el: HTMLInputElement, text: string) => {
  el.value = text;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await wait(20);
};
const counter = () => q('.find-count').textContent;
const total = () => counter()?.replace(/^\d+ /, '');
/** F3 until the first match is current. */
const toFirst = () => {
  for (let i = 0; i < 10 && !counter()?.startsWith('1 z'); i++) key('F3');
};
const buttons = () => [...bar.host.querySelectorAll<HTMLButtonElement>('button')];
const btn = (text: string) => buttons().find((b) => b.textContent === text)!;
{
  eq('B0 the bar starts closed', bar.isOpen, false);
  available = false;
  const off = key('f', { ctrlKey: true });
  eq('B1 Ctrl+F where the script is not on screen: not ours (the browser / Rešerše keep it)', [bar.isOpen, off.defaultPrevented], [false, false]);
  available = true;
  // No caret in the script: the bar starts at the first match (otherwise at the first after the caret).
  window.getSelection()?.removeAllRanges();
  const on = key('f', { ctrlKey: true });
  eq('B2 Ctrl+F opens the bar and takes the key', [bar.isOpen, on.defaultPrevented], [true, true]);
  eq('B2 … the replace row hidden', q<HTMLElement>('.find-replace-row').hidden, true);
  await type(input(), 'petr');
  eq('B3 counter (text and synopsis, case-insensitive)', counter(), '1 z 5');
  key('Enter', {}, input());
  eq('B4 Enter = next', counter(), '2 z 5');
  key('Enter', { shiftKey: true }, input());
  key('Enter', { shiftKey: true }, input());
  eq('B4 Shift+Enter twice = previous, round to the last', counter(), '5 z 5');
  key('F3');
  eq('B4 F3 = next (round to the first)', counter(), '1 z 5');
  // Celá slova: petrklíč out.
  buttons().find((b) => b.textContent === 'Slova')!.click();
  eq('B5 whole words: 4 matches (the current one stays)', total(), 'z 4');
  eq('B5 … the option is stored on the device', getSetting('findOptions').wholeWord, true);
  eq('B5 … pressed', buttons().find((b) => b.textContent === 'Slova')!.getAttribute('aria-pressed'), 'true');
  // A restart: the stored value is read again.
  storageChanged(null);
  eq('B6 after a restart the options are still there', getSetting('findOptions').wholeWord, true);
  // Only the character type (Kde ▾).
  q<HTMLButtonElement>('.find-where').click();
  const labels = [...bar.host.querySelectorAll('.find-check')].map((l) => l.textContent?.trim());
  eq('B7 the types come from the registry (Záběr, Obecný, Nový akt too)', ['Záběr', 'Obecný', 'Nový akt', 'Pracovní poznámka'].every((t) => labels.includes(t)), true);
  const checkOf = (t: string) => [...bar.host.querySelectorAll<HTMLLabelElement>('.find-check')].find((l) => l.textContent?.trim() === t)!.querySelector('input')!;
  for (const t of ['Scéna', 'Akce', 'Poznámka', 'Dialog', 'Přechod', 'Záběr', 'Obecný', 'Nový akt', 'Pracovní poznámka']) {
    const c = checkOf(t);
    c.checked = false;
    c.dispatchEvent(new Event('change'));
  }
  eq('B7 … only Postava: the cue and the synopsis', total(), 'z 2');
  checkOf('Synopse scén').checked = false;
  checkOf('Synopse scén').dispatchEvent(new Event('change'));
  eq('B7 … without synopses: the cue only', total(), 'z 1');
  btn('Všechny typy').click();
  checkOf('Synopse scén').checked = true;
  checkOf('Synopse scén').dispatchEvent(new Event('change'));
  eq('B7 … all types and the synopses again', total(), 'z 4');
  key('Escape', {}, checkOf('Scéna'));
  eq('B8 Esc in the popover closes the popover only', [q<HTMLElement>('.find-where-pop').hidden, bar.isOpen], [true, true]);
}

// ---- replacing
{
  key('h', { ctrlKey: true });
  eq('R1 Ctrl+H shows the replace row', q<HTMLElement>('.find-replace-row').hidden, false);
  replaceInput().value = 'jan';
  // The first match is the synopsis (s1); Nahradit replaces it and moves on.
  toFirst();
  btn('Nahradit').click();
  eq('R2 Nahradit: the current one (case kept: Petr → Jan), the next is current', [texts()[0], counter()], ['s1:INT. KAVÁRNA – DEN|Jan čeká.', '1 z 3']);
  key('Enter', {}, replaceInput());
  eq('R3 Enter in the replacement = Nahradit (the next one: Petr in a1)', texts()[1], 'a1:Jan sedí. PETR vstane, petrklíč.');
  ed.undo();
  ed.undo();
  eq('R4 two Zpět = both single replacements back', texts(), startTexts);
  await wait(200);
  passes = 0;
  btn('Nahradit vše').click();
  eq('R5 Nahradit vše: every whole word, case kept', texts(), ['s1:INT. KAVÁRNA – DEN|Jan čeká.', 'a1:Jan sedí. JAN vstane, petrklíč.', 'c1:JAN', 'd1:Ahoj.']);
  eq('R5 … the revision marks followed each pass (a1 twice, the rest once)', passes, 2);
  eq('R5 … said, with how to undo it', /Nahrazeno: 4 výskyty/.test(q('.find-status').textContent ?? ''), true);
  ed.undo();
  eq('R6 one Zpět = all of them back', texts(), startTexts);
  const caretAt = () => {
    const r = window.getSelection()!.getRangeAt(0);
    const el = (r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement) as HTMLElement;
    return el.closest('[data-id]')?.getAttribute('data-id');
  };
  eq('R6 … the caret back at the first replaced place (the heading of the synopsis)', caretAt(), 's1');
  ed.redo();
  eq('R6 … one Znovu = all again', texts()[2], 'c1:JAN');
  ed.undo();
  // Ctrl+Alt+Enter in the replacement = Nahradit vše.
  key('Enter', { ctrlKey: true, altKey: true }, replaceInput());
  eq('R6b Ctrl+Alt+Enter = Nahradit vše', texts()[2], 'c1:JAN');
  ed.undo();
  // A replacement that contains the query is not found again (Nahradit moves past it).
  await type(input(), 'Ahoj');
  replaceInput().value = 'Ahoj, ahoj';
  btn('Nahradit').click();
  eq('R7 a replacement containing the query: replaced once', texts()[3], 'd1:Ahoj, ahoj.');
  ed.undo();
}

// ---- a refresh (typing, a colleague) never scrolls; a hidden script waits
{
  // Every match far below the view (happy-dom draws nothing): reveal() would scroll.
  const rect = (top: number) => ({ top, bottom: top + 10, left: 0, right: 0, width: 0, height: 10, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
  const origRange = Range.prototype.getBoundingClientRect;
  const origEl = HTMLElement.prototype.getBoundingClientRect;
  Range.prototype.getBoundingClientRect = () => rect(5000);
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    return this === mount ? ({ ...rect(0), bottom: 500, height: 500 } as DOMRect) : this.classList.contains('el') ? rect(5000) : rect(0);
  };
  await type(input(), 'petr');
  const typed = scrolls;
  key('F3');
  eq('V0 the bar\'s own step scrolls to the match', scrolls > typed, true);
  const before = scrolls;
  bar.refresh();
  await wait(250);
  eq('V1 refresh (typing, a colleague): no scrolling', scrolls, before);
  Range.prototype.getBoundingClientRect = origRange;
  HTMLElement.prototype.getBoundingClientRect = origEl;
  shown = false;
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'd1' ? { ...b, text: 'Petr.' } : b)), true);
  bar.refresh();
  await wait(250);
  eq('V2 script hidden: not recomputed', total(), 'z 4');
  shown = true;
  bar.refresh();
  await wait(250);
  eq('V2 … shown again: the colleague\'s Petr counted', total(), 'z 5');
  ed.applyExternal(start.map((b) => ({ ...b })), true);
  bar.refresh();
  await wait(250);
}

// ---- the counter beyond the limit
{
  ed.replaceBlocks([...ed.getBlocks(), B('big', 'x '.repeat(5001))]);
  await type(input(), 'x');
  eq('L1 more than 5000 matches: „5000+“', total(), 'z 5000+');
  ed.undo();
  ed.replaceBlocks([...ed.getBlocks(), B('big', 'x '.repeat(5000))]);
  await type(input(), 'xx');
  await type(input(), 'x');
  eq('L2 exactly 5000 matches: no „+“', total(), 'z 5000');
  ed.undo();
  await type(input(), 'petr');
}

// ---- read-only
{
  canEdit = false;
  bar.refresh();
  await wait(200);
  eq('O1 read-only: the replace row and its toggle hidden', [q<HTMLElement>('.find-replace-row').hidden, q<HTMLElement>('.find-toggle-replace').hidden], [true, true]);
  key('h', { ctrlKey: true });
  eq('O2 Ctrl+H in read-only: searching only', q<HTMLElement>('.find-replace-row').hidden, true);
  canEdit = true;
}

// ---- close, commands
{
  toFirst();
  key('F3'); // a1 „Petr“
  // Esc in the bar is the bar's: handled and never on to the window (where Esc ends the focus mode, #343).
  let reached = 0;
  const seeEsc = (e: KeyboardEvent) => e.key === 'Escape' && !e.defaultPrevented && reached++;
  window.addEventListener('keydown', seeEsc);
  key('Escape', {}, input());
  window.removeEventListener('keydown', seeEsc);
  eq('C0 Esc in the bar never reaches the focus mode', reached, 0);
  eq('C1 Esc closes the bar', bar.isOpen, false);
  eq('C1 … and selects the current match in the script', window.getSelection()?.toString(), 'Petr');
  // A selection inside one element becomes the query; one across elements does not.
  ed.selectRange('d1', 0, 4);
  key('f', { ctrlKey: true });
  eq('C1b the selected text is the query', input().value, 'Ahoj');
  bar.close();
  const r = document.createRange();
  r.setStart(ed.blockEl('a1')!.firstChild!, 0);
  r.setEnd(ed.blockEl('d1')!.firstChild!, 2);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
  key('f', { ctrlKey: true });
  eq('C1c a selection across elements is not the query', input().value, 'Ahoj');
  bar.close();
  eq('C2 the commands with their shortcuts', ['find.open', 'find.replace', 'find.next', 'find.prev'].map((id) => getCommand(id)?.keys), ['Ctrl+F', 'Ctrl+H', 'F3', 'Shift+F3']);
  eq('C3 replace needs a writable project', getCommand('find.replace')?.when, { script: true, write: true });
  getCommand('find.open')!.run();
  eq('C4 the command opens the bar', bar.isOpen, true);
  eq('C5 the tooltips name the shortcuts', ['Hledat ve scénáři (Ctrl+F)', 'Další výskyt (Enter, F3)'].every((t) => [...bar.host.querySelectorAll('[title]')].some((e) => e.getAttribute('title') === t)), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
