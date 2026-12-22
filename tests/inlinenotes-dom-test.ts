// Working notes in the real ScriptEditor (#341, D-165): Ctrl/⌘+0 makes the element at the caret a note (one
// Zpět step), „[[“ typed at the start of an empty element turns it into an empty note (Zpět gives the „[[“
// back), Enter / Tab after a note, the tooltip of its button, and copy → paste keeps a note a note.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
let changes = 0;
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
const shape = () => ed.getBlocks().map((b) => [b.id, b.type, b.text]);
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const press = (code: string, o: KeyboardEventInit = {}) => root.dispatchEvent(new KeyboardEvent('keydown', { key: code, code, bubbles: true, cancelable: true, ...o }));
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
function key(ch: string) {
  const e = new InputEvent('beforeinput', { inputType: 'insertText', data: ch, bubbles: true, cancelable: true });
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

const start: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
  { id: 'a1', type: 'action', text: 'ověřit rok' },
  { id: 'a2', type: 'action', text: '' },
];
ed.load(start);
await settle();

// Ctrl/⌘+0 (also on the numeric keypad).
ed.focusBlock('a1');
press('Digit0', { ctrlKey: true });
eq('Ctrl+0: a working note, the text kept', shape()[1], ['a1', 'note', 'ověřit rok']);
eq('… data on the element', el('a1').dataset.type, 'note');
ed.undo();
eq('Zpět: action again', shape()[1], ['a1', 'action', 'ověřit rok']);
ed.redo();
eq('Znovu: the note', shape()[1], ['a1', 'note', 'ověřit rok']);
ed.focusBlock('a2');
press('Numpad0', { metaKey: true });
eq('⌘+0 on the keypad', shape()[2], ['a2', 'note', '']);
ed.undo();

// „[[“ at the start of an empty element.
ed.focusBlock('a2');
caret('a2', 0);
key('[');
eq('one „[“: just typed', shape()[2], ['a2', 'action', '[']);
key('[');
eq('„[[“: an empty working note', shape()[2], ['a2', 'note', '']);
key('x');
eq('… typing goes into it', shape()[2], ['a2', 'note', 'x']);
ed.undo();
eq('Zpět: the empty note', shape()[2], ['a2', 'note', '']);
ed.undo();
eq('Zpět: the „[[“ as typed, still action', shape()[2], ['a2', 'action', '[[']);
ed.load([{ id: 't', type: 'action', text: 'Text' }]);
await settle();
caret('t', 4);
key('[');
key('[');
eq('„[[“ after text stays text', shape()[0], ['t', 'action', 'Text[[']);

// Enter and Tab from a note.
ed.load([{ id: 'n', type: 'note', text: 'Text' }]);
await settle();
caret('n', 4);
press('Enter');
eq('Enter at the end of a note: a new action', ed.getBlocks().map((b) => [b.type, b.text]), [['note', 'Text'], ['action', '']]);
ed.load([{ id: 'n', type: 'note', text: 'Text' }]);
await settle();
ed.focusBlock('n');
press('Tab');
eq('Tab: action', ed.getBlocks()[0].type, 'action');

// The type bar: its tooltip says the shortcut and what a working note is.
{
  const { elementBar } = await import('../src/elementbar');
  const bar = document.createElement('div');
  const group = document.createElement('div');
  bar.append(group);
  document.body.append(bar);
  elementBar(group, bar, () => {}, () => {});
  const b = group.querySelector<HTMLElement>('[data-type="note"]')!;
  eq('button: name, Ctrl/⌘+0, the difference to ScriptNotes', [b.textContent, b.title.startsWith('Pracovní poznámka (Ctrl/⌘+0) – '), b.title.includes('ScriptNote'), b.getAttribute('aria-keyshortcuts')], ['Pracovní poznámka', true, true, 'Control+0 Meta+0']);
  eq('the act break keeps Ctrl/⌘+9', group.querySelector<HTMLElement>('[data-type="act"]')!.title, 'Nový akt (Ctrl/⌘+9)');
  bar.remove();
}

// Copy → paste: the note stays a note (Fountain [[ ]] on the clipboard).
{
  ed.load([
    { id: 'a', type: 'action', text: 'Jedna.' },
    { id: 'n', type: 'note', text: 'poznámka' },
    { id: 'b', type: 'action', text: 'Dvě.' },
  ]);
  await settle();
  const r = document.createRange();
  r.setStart(el('a').firstChild!, 0);
  r.setEnd(el('b').firstChild!, 4);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
  const data = new Map<string, string>();
  const clip = { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '' };
  const copy = new Event('copy', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  copy.clipboardData = clip;
  root.dispatchEvent(copy);
  eq('copied as Fountain with the note alone on its line', (data.get('text/plain') ?? '').includes('\n[[poznámka]]\n'), true);
  ed.load([{ id: 'z', type: 'action', text: '' }]);
  await settle();
  caret('z', 0);
  const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  paste.clipboardData = clip;
  root.dispatchEvent(paste);
  eq('pasted back: the note is a note', ed.getBlocks().map((b) => [b.type, b.text]), [['action', 'Jedna.'], ['note', 'poznámka'], ['action', 'Dvě.']]);
}

// Plain text pasted into a note stays in the note (lines and all) – not split into actions.
{
  ed.load([{ id: 'n', type: 'note', text: 'A' }]);
  await settle();
  caret('n', 1);
  const data = new Map([['text/plain', ' první\n\n\n\ndruhá']]);
  const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  paste.clipboardData = { getData: (t: string) => data.get(t) ?? '', setData: () => {} };
  root.dispatchEvent(paste);
  eq('paste into a note: one note with the lines', ed.getBlocks().map((b) => [b.type, b.text]), [['note', 'A první\n\ndruhá']]);
}

// A whole note copied alone: „[[…]]“ on the clipboard; pasted at the start of an element it is a note again
// (as typing „[[“ there), in the middle of a text it is text; a part of a note is plain text.
{
  const clipOf = () => {
    const data = new Map<string, string>();
    return { data, clip: { setData: (t: string, v: string) => void data.set(t, v), getData: (t: string) => data.get(t) ?? '' } };
  };
  const fire = (type: string, clip: unknown) => {
    const ev = new Event(type, { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
    ev.clipboardData = clip;
    root.dispatchEvent(ev);
  };
  const select = (id: string, s: number, x: number) => {
    const r = document.createRange();
    r.setStart(el(id).firstChild!, s);
    r.setEnd(el(id).firstChild!, x);
    window.getSelection()!.removeAllRanges();
    window.getSelection()!.addRange(r);
  };
  ed.load([{ id: 'n', type: 'note', text: 'ověřit rok' }, { id: 'e', type: 'action', text: '' }, { id: 't', type: 'action', text: 'Text tady.' }]);
  await settle();
  const c = clipOf();
  select('n', 0, 10);
  fire('copy', c.clip);
  eq('whole note copied as „[[…]]“', c.data.get('text/plain'), '[[ověřit rok]]');
  caret('e', 0);
  fire('paste', c.clip);
  eq('… pasted into an empty element: a note', ed.getBlocks().map((b) => [b.type, b.text]), [['note', 'ověřit rok'], ['note', 'ověřit rok'], ['action', 'Text tady.']]);
  ed.undo();
  eq('… one Zpět step', ed.getBlocks().map((b) => [b.type, b.text]), [['note', 'ověřit rok'], ['action', ''], ['action', 'Text tady.']]);
  caret('t', 5);
  fire('paste', c.clip);
  eq('… pasted in the middle of a text: text (as typed)', ed.getBlocks()[2].text, 'Text [[ověřit rok]]tady.');
  ed.undo();
  caret('t', 0);
  fire('paste', c.clip);
  eq('… at the start of a text: a note above it', ed.getBlocks().slice(2).map((b) => [b.type, b.text]), [['note', 'ověřit rok'], ['action', 'Text tady.']]);
  ed.undo();
  caret('n', 3);
  fire('paste', c.clip);
  eq('… into a note: its text, no brackets', ed.getBlocks()[0].text, 'ověověřit rokřit rok');
  ed.undo();
  const part = clipOf();
  select('n', 0, 6);
  fire('copy', part.clip);
  eq('a part of a note: plain text', part.data.get('text/plain') ?? null, null);
  const typed = clipOf();
  typed.data.set('text/plain', '[[jedna]] a [[dvě]]');
  caret('e', 0);
  fire('paste', typed.clip);
  eq('„[[a]] text [[b]]“ on one line stays text', ed.getBlocks()[1], { id: 'e', type: 'action', text: '[[jedna]] a [[dvě]]' });
}

// Revisions: an edit of a working note is never a revision (its marks only move).
{
  const { Revisions } = await import('../src/revisions');
  const { newProject } = await import('../src/types');
  const p = newProject([{ id: 'a', type: 'action', text: 'Akce.' }, { id: 'n', type: 'note', text: 'Pozn.' }]);
  p.revisions = { active: true, current: 'r1', list: [{ id: 'r1', colorIndex: 1, name: 'Modrá', date: '2026-12-22', locked: false }], marks: {} };
  const wrap = document.createElement('div');
  const revs = new Revisions({ editor: ed, paperWrap: wrap, project: () => p, change: () => {} });
  revs.accept(p.blocks);
  revs.track([{ id: 'a', type: 'action', text: 'Akce teď.' }, { id: 'n', type: 'note', text: 'Pozn. delší' }]);
  eq('the action edit is revised, the note edit is not', [!!p.revisions.marks.a, !!p.revisions.marks.n], [true, false]);
}

eq('the editor told the app', changes > 0, true);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
