// Footnotes (#359) through the clipboard and alternates in the real ScriptEditor (#457): copy / cut and paste
// carry them in this app's own HTML (the plain text and Fountain never – there they would be working notes);
// a pasted copy whose id the script has gets a new one, a cut one keeps its id; HTML from elsewhere never makes
// a footnote; an alternate taken into the script brings its own formatting and footnotes.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { alignRuns, htmlRuns, toHtml } = await import('../src/markcodec');
const { flatMarks, groupMarks } = await import('../src/textmarks');
import type { Span } from '../src/textmarks';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const fn = (s: number, id: string, text: string): Span => ({ s, e: s + 1, k: 'footnote', n: { id, text } });
const bold = (s: number, e: number): Span => ({ s, e, k: 'bold' });

// ---- the codec
{
  const html = toHtml([{ text: 'Petr <sedí>.', spans: [bold(0, 4), fn(10, 'n1', 'A "uvozovky" & <znaky>')] }]);
  eq('H1 written on its character, escaped', html.includes('<span data-fn="n1" data-fn-text="A &quot;uvozovky&quot; &amp; &lt;znaky&gt;">'), true);
  eq('H2 read back onto the same text (this app\'s own HTML)', alignRuns(htmlRuns(html)!, ['Petr <sedí>.']), [[bold(0, 4), fn(10, 'n1', 'A "uvozovky" & <znaky>')]]);
  const foreign = html.replace('<meta name="aidraft-marks" content="1">', '');
  eq('H3 HTML from elsewhere never makes a footnote', JSON.stringify(alignRuns(htmlRuns(foreign) ?? [], ['Petr <sedí>.'])).includes('footnote'), false);
  const bad = toHtml([{ text: 'ab', spans: [] }]).replace('<p>ab</p>', '<p>a<span data-fn="bad id" data-fn-text="x">b</span></p>');
  eq('H4 an invalid one is no footnote', htmlRuns(bad), null);
  const wide = toHtml([{ text: 'abc', spans: [] }]).replace('<p>abc</p>', '<p><span data-fn="w" data-fn-text="t">abc</span></p>');
  eq('H6 a footnote element over more text: on its first character only', alignRuns(htmlRuns(wide)!, ['abc']), [[fn(0, 'w', 't')]]);
  const two = toHtml([{ text: 'ab', spans: [fn(0, 'x', '1'), fn(1, 'y', '2')] }]);
  eq('H5 two footnotes next to each other stay two', alignRuns(htmlRuns(two)!, ['ab']), [[fn(0, 'x', '1'), fn(1, 'y', '2')]]);
}

// ---- the editor
const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
function point(id: string, offset: number): [Node, number] {
  const walker = document.createTreeWalker(el(id), NodeFilter.SHOW_TEXT);
  let n: Node | null;
  let rest = offset;
  while ((n = walker.nextNode())) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [el(id), 0];
}
function select(id: string, from: number, toId = id, to = from) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
}
const clip: Record<string, string> = {};
function fire(type: 'copy' | 'cut' | 'paste') {
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (clip[t] = v), getData: (t: string) => clip[t] ?? '' } });
  root.dispatchEvent(ev);
}
/** The footnotes as the editor keeps them: `element@char:text`, and their ids. */
const notes = () => [...groupMarks(ed.getTextMarks())].flatMap(([id, l]) => l.filter((m) => m.k === 'footnote').map((m) => `${id}@${m.s}:${m.n?.text}`));
const ids = () => [...groupMarks(ed.getTextMarks())].flatMap(([, l]) => l.filter((m) => m.k === 'footnote').map((m) => m.n!.id));
const load = () => {
  const blocks = [B('a', 'Petr sedí u okna.'), B('b', 'Jana čte.'), B('c', 'Konec.')];
  ed.load(blocks, flatMarks(new Map([['a', [bold(0, 4), fn(15, 'f1', 'Okno.')]]]), blocks));
};

// Copy within one element, paste at the end of another: the footnote comes along with a new id (the original stays).
{
  load();
  await settle();
  for (const k of Object.keys(clip)) delete clip[k];
  select('a', 12, 'a', 16); // „okna“
  fire('copy');
  eq('C1 copied: the plain text without a footnote, the HTML with it', [clip['text/plain'], (clip['text/html'] ?? '').includes('data-fn="f1"')], ['okna', true]);
  select('b', 8);
  fire('paste');
  await settle();
  const all = ids();
  eq('C2 pasted with its footnote on its character', notes(), ['a@15:Okno.', 'b@11:Okno.']);
  eq('C3 … a copy: an id of its own (one id = one footnote)', [all.length, new Set(all).size], [2, 2]);
}

// Cut and paste: the footnote moves, keeping its id.
{
  load();
  await settle();
  for (const k of Object.keys(clip)) delete clip[k];
  select('a', 12, 'a', 16);
  fire('cut');
  await settle();
  eq('X1 cut: the footnote left with its text', [ed.getBlocks()[0].text, notes()], ['Petr sedí u .', []]);
  select('c', 0);
  fire('paste');
  await settle();
  eq('X2 pasted: back with its id', [notes(), ids()], [['c@3:Okno.'], ['f1']]);
  ed.undo();
  ed.undo();
  await settle();
  eq('X3 undo twice: as before', [ed.getBlocks()[0].text, notes()], ['Petr sedí u okna.', ['a@15:Okno.']]);
}

// Several elements copied: the HTML carries the footnote, the Fountain text never as a note.
{
  load();
  await settle();
  for (const k of Object.keys(clip)) delete clip[k];
  select('a', 0, 'b', 9);
  fire('copy');
  eq('M1 Fountain without the footnote, the HTML with it', [(clip['text/plain'] ?? '').includes('[['), (clip['text/html'] ?? '').includes('data-fn="f1"')], [false, true]);
  select('c', 6);
  fire('paste');
  await settle();
  eq('M2 pasted elsewhere: the footnote with a new id, the bold too', [notes().length, new Set(ids()).size, ed.getTextMarks().filter((m) => m.kind === 'bold').length], [2, 2, 2]);
}

// Into a working note: the text and its formatting, never a footnote; a whole note copied keeps its formatting.
{
  const blocks = [B('a', 'Petr sedí u okna.'), B('w', 'Ověřit.', 'note')];
  ed.load(blocks, flatMarks(new Map([['a', [bold(0, 4), fn(15, 'f1', 'Okno.')]], ['w', [bold(0, 6)]]]), blocks));
  await settle();
  for (const k of Object.keys(clip)) delete clip[k];
  select('a', 0, 'a', 17);
  fire('copy');
  select('w', 7);
  fire('paste');
  await settle();
  const w = groupMarks(ed.getTextMarks()).get('w') ?? [];
  eq('N1 pasted into a working note: bold kept, no footnote', [w.some((m) => m.k === 'bold' && m.s === 7), w.some((m) => m.k === 'footnote'), ids()], [true, false, ['f1']]);
  for (const k of Object.keys(clip)) delete clip[k];
  select('w', 0, 'w', ed.getBlocks()[1].text.length);
  fire('copy');
  eq('N2 a whole working note copied: Fountain [[…]] and its formatting in the HTML', [(clip['text/plain'] ?? '').startsWith('[['), (clip['text/html'] ?? '').includes('<b>'), (clip['text/html'] ?? '').includes('data-fn')], [true, true, false]);
}

// An alternate's version into the script with its own formatting; Zpět gives back the old one's.
{
  load();
  await settle();
  ed.setBlock('b', 'action', 'Jana píše dopis.', undefined, [fn(14, 'g1', 'Dopis.'), bold(5, 9)]);
  await settle();
  eq('A1 setBlock: the version\'s formatting and footnote', [notes(), groupMarks(ed.getTextMarks()).get('b')?.filter((m) => m.k === 'bold')], [['a@15:Okno.', 'b@14:Dopis.'], [bold(5, 9)]]);
  ed.undo();
  await settle();
  eq('A2 undo: the old version without them', [ed.getBlocks()[1].text, notes()], ['Jana čte.', ['a@15:Okno.']]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
