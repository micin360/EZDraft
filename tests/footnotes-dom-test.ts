// Footnotes in the real ScriptEditor (#359, D-177): inserted after the character before the caret as one step of
// Zpět / Znovu together with its text (the bubble), an empty new one leaves nothing behind, its text edited and
// the footnote removed as steps of their own, never in a working note or before the first character, drawn as a
// mark (the text and its offsets unchanged), read-only changes nothing, the
// command in the palette's registry and the format bar, the printed page with its footnotes at the bottom.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { FootnoteBubble, FOOTNOTE_NOT_HERE } = await import('../src/footnoteview');
const { FormatBar, notifyFormat } = await import('../src/formatbar');
const { getCommand } = await import('../src/commands');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { groupMarks } = await import('../src/textmarks');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });

const view = document.createElement('div');
const root = document.createElement('div');
root.contentEditable = 'true';
root.className = 'script';
view.append(root);
document.body.append(view);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {}, format: () => notifyFormat() });
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
/** The footnotes as the editor keeps them: element, character, text. */
const notes = () => [...groupMarks(ed.getTextMarks())].flatMap(([id, l]) => l.filter((m) => m.k === 'footnote').map((m) => `${id}@${m.s}:${m.n?.text}`));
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
function caret(id: string, at: number) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, at));
  r.collapse(true);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  document.dispatchEvent(new Event('selectionchange'));
}
let ro = false;
const said: string[] = [];
/** The script's language as the app gives it (#535). */
let fnLang = 'cs';
const bubble = new FootnoteBubble({ editor: ed, readOnly: () => ro, notify: (m) => said.push(m), showScript: () => {}, lang: () => fnLang });
const input = bubble.el.querySelector<HTMLTextAreaElement>('textarea')!;
const label = () => bubble.el.querySelector('.fn-bubble-n')?.textContent;
const enter = () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));

const START = [B('s', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr sedí.'), B('n', 'Pracovní poznámka.', 'note'), B('b', 'Jana čte.')];

// ---- inserting
ed.load(START.map((b) => ({ ...b })));
await settle();
caret('a', 4);
eq('I1 inserted: the bubble opens for it', [bubble.insert(), bubble.isOpen, label()], [true, true, 'Poznámka pod čarou 1']);
eq('I2 … on the character before the caret, the text unchanged', [notes(), el('a').textContent], [['a@3:'], 'Petr sedí.']);
eq('I3 … drawn as a mark on that character', [...el('a').querySelectorAll('.fm-fn')].map((s) => s.textContent), ['r']);
input.value = 'Petr  Novák,\nsoused.';
enter();
eq('I4 its text written when the bubble closes (one line)', [bubble.isOpen, notes()], [false, ['a@3:Petr Novák, soused.']]);
ed.undo();
eq('I5 Zpět: the footnote and its text gone at once', notes(), []);
ed.redo();
eq('I6 Znovu: back with its text', notes(), ['a@3:Petr Novák, soused.']);

caret('b', 4);
bubble.insert();
eq('I7 the second footnote is numbered 2', label(), 'Poznámka pod čarou 2');
input.value = '   ';
enter();
eq('I8 a new footnote left empty: removed again', notes(), ['a@3:Petr Novák, soused.']);
ed.undo();
eq('I9 … and it left no step of Zpět (the one before is undone)', notes(), []);
ed.redo();

caret('b', 0);
said.length = 0;
eq('I10 no character before the caret: not here (said so)', [bubble.insert(), said], [false, [FOOTNOTE_NOT_HERE]]);
caret('n', 5);
eq('I11 never in a working note', [bubble.insert(), notes()], [false, ['a@3:Petr Novák, soused.']]);
caret('a', 4);
bubble.insert();
eq('I12 at a footnote already there: that one opens (no second one)', [label(), input.value, notes().length], ['Poznámka pod čarou 1', 'Petr Novák, soused.', 1]);
bubble.close(false);

// ---- editing and removing
const id = groupMarks(ed.getTextMarks()).get('a')!.find((m) => m.k === 'footnote')!.n!.id;
eq('E1 a click on the mark opens its bubble', [bubble.click(el('a').querySelector('.fm-fn')), bubble.isOpen, input.value], [true, true, 'Petr Novák, soused.']);
eq('E2 a click elsewhere: nothing', bubble.click(el('b')), false);
bubble.close(true);
eq('E2b a click on the character itself (left of its number): only the caret', bubble.click(el('a').querySelector('.fm-fn'), -10), false);
eq('E2c … on its number: the bubble', bubble.click(el('a').querySelector('.fm-fn'), 10), true);
input.value = 'Jiný text.';
enter();
eq('E3 the text edited', notes(), ['a@3:Jiný text.']);
ed.undo();
eq('E4 Zpět: the text before', notes(), ['a@3:Petr Novák, soused.']);
ed.redo();
eq('E5 the same text again: no step', ed.setFootnote(id, 'Jiný text.'), false);
eq('E6 removed: one step, the text of the script stays', [ed.removeFootnote(id), notes(), el('a').textContent, el('a').querySelectorAll('.fm-fn').length], [true, [], 'Petr sedí.', 0]);
ed.undo();
eq('E7 Zpět: back', notes(), ['a@3:Jiný text.']);
bubble.open(id, 'Jiný text.', false);
{
  // #535: the footnote's text is part of the script – its language, the device's check only in its own (this DOM's
  // device is English).
  const { systemSpellcheck } = await import('../src/spell/system');
  const czech = [systemSpellcheck('cs'), input.lang, input.spellcheck];
  bubble.close(false);
  fnLang = 'en';
  bubble.open(id, 'Jiný text.', false);
  eq('#535 a Czech script: lang cs, no device check; an English one: lang en, checked', [czech, [input.lang, input.spellcheck]], [[false, 'cs', false], ['en', true]]);
  fnLang = 'cs';
  const { readProjectFile } = await import('./css-util');
  eq('#535 main.ts gives the footnotes the script\'s language', /new FootnoteBubble\(\{\s*editor,\s*lang: \(\) => scriptLang\(state\.project\),/.test(readProjectFile('src/main.ts')), true);
}
input.value = '';
enter();
eq('E8 its text emptied: the footnote removed', notes(), []);
ed.undo();
eq('E9 … Zpět: back with its text', notes(), ['a@3:Jiný text.']);

// ---- read-only
ro = true;
root.contentEditable = 'false';
caret('b', 3);
eq('R1 read-only: nothing inserted, removed or edited', [bubble.insert(), ed.insertFootnote(), ed.removeFootnote(id), ed.setFootnote(id, 'X'), notes()], [false, null, false, false, ['a@3:Jiný text.']]);
ro = false;
root.contentEditable = 'true';

// ---- more of the bubble
{
  await settle();
  eq('N1 the number drawn after the mark (data-n), through the script', [...root.querySelectorAll<HTMLElement>('.fm-fn')].map((m) => m.dataset.n), ['1']);
  // An existing footnote with no text (from a file): opened by „insert“ at it, left empty – removed as a step of
  // its own; the step before it stays.
  ed.load([B('s', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr sedí.'), B('b', 'Jana čte.')], [{ blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id: 'e1', text: '' } }]);
  await settle();
  caret('b', 4);
  ed.insertFootnote();
  ed.setFootnote(groupMarks(ed.getTextMarks()).get('b')!.find((m) => m.k === 'footnote')!.n!.id, 'Jiná.', true);
  caret('a', 4);
  bubble.insert();
  input.value = '';
  enter();
  eq('N2 an empty existing footnote left empty: removed', notes(), ['b@3:Jiná.']);
  ed.undo();
  eq('N3 … Zpět gives it back (the other footnote\'s step stays)', notes(), ['a@3:', 'b@3:Jiná.']);
  // A dialog opened over the bubble (read-only for the bubble): its text is still written.
  bubble.open('e1', '', false);
  input.value = 'Text.';
  ro = true;
  enter();
  ro = false;
  eq('N4 closed while a dialog is open: the text written anyway', notes(), ['a@3:Text.', 'b@3:Jiná.']);
  // A selection ending at the start of the next element (a triple click): after its last character with text.
  const r = document.createRange();
  r.setStart(...point('a', 0));
  r.setEnd(...point('b', 0));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  eq('N5 a selection ending at the start of the next element: at the end of the selected text', [ed.insertFootnote() !== null, notes().length, notes().some((x) => x.startsWith('a@9:'))], [true, 3, true]);
  // The tab hidden, or its closing asked about (#720): the text goes in, the bubble stays.
  bubble.open('e1', 'Text.', false);
  input.value = 'Text dál.';
  bubble.keep();
  eq('N5b kept with the bubble open', [bubble.isOpen, notes().includes('a@3:Text dál.'), input.value], [true, true, 'Text dál.']);
  input.value = '';
  bubble.keep();
  eq('N5c an emptied text waits for the closing', [bubble.isOpen, notes().includes('a@3:Text dál.')], [true, true]);
  input.value = 'Text jen tady.';
  root.contentEditable = 'false';
  bubble.keep();
  root.contentEditable = 'true';
  eq('N5e read-only meanwhile: what is written stays in the bubble', [input.value, notes().includes('a@3:Text dál.')], ['Text jen tady.', true]);
  input.value = 'Text.';
  bubble.close(true);
  eq('N5d … and closing writes what came after', [bubble.isOpen, notes().includes('a@3:Text.')], [false, true]);
  // The footnote of an open bubble removed by someone else: the bubble closes.
  bubble.open('e1', 'Text.', false);
  ed.applyExternal([B('s', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr sedí.')], true, []);
  bubble.refresh();
  eq('N6 its footnote gone (a collaborator): the bubble closes', bubble.isOpen, false);
  ed.load(START.map((b) => ({ ...b })), [{ blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id, text: 'Jiný text.' } }]);
  await settle();
}

// ---- the command and the bar
{
  let asked = 0;
  caret('b', 3);
  const bar = new FormatBar({ editor: ed, mount: view, shown: () => true, canEdit: () => true, mac: false, footnote: () => asked++ });
  const cmd = getCommand('footnote.insert');
  eq('C1 in the palette\'s registry, in Formát, with no shortcut of its own', [cmd?.label, cmd?.group, cmd?.keys ?? null], ['Vložit poznámku pod čarou', 'Formát', null]);
  cmd?.run();
  bar.el.querySelector<HTMLButtonElement>('.fmt-fn')?.click();
  eq('C2 the command and the bar\'s button insert one', asked, 2);
}

// ---- restart: the marks as saved and loaded again
{
  const marks = ed.getTextMarks();
  const blocks = ed.getBlocks();
  ed.load(blocks.map((b) => ({ ...b })), marks);
  await settle();
  eq('L1 loaded again: the footnote drawn and kept', [notes(), el('a').querySelector<HTMLElement>('.fm-fn')?.dataset.fn], [['a@3:Jiný text.'], id]);
}

// ---- the printed page
{
  (window as unknown as { print: () => void }).print = () => {};
  const pr = document.createElement('div');
  pr.id = 'print-root';
  document.body.append(pr);
  const p = newProject([B('s', 'INT. DŮM - DEN', 'scene'), B('a', 'Petr sedí.'), B('n', 'Pozn.', 'note'), B('b', 'Jana čte.')]);
  p.textMarks = [
    { blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id: 'f1', text: 'První.' } },
    { blockId: 'n', start: 0, end: 1, kind: 'footnote', note: { id: 'f2', text: 'Nikdy.' } },
    { blockId: 'b', start: 3, end: 4, kind: 'footnote', note: { id: 'f3', text: 'Druhá.' } },
  ];
  const scenes = getScenes(p.blocks);
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((x, i) => [x.id, i])) });
  eq('PR1 the marks numbered through the script', [...pr.querySelectorAll<HTMLElement>('.fm-fn')].map((m) => `${m.textContent}${m.dataset.n}`), ['r1', 'a2']);
  eq('PR2 the footnotes at the bottom of their page (a working note\'s never)', [...pr.querySelectorAll('.pfoot .pfoot-note')].map((n) => `${n.querySelector('.pfoot-n')?.textContent} ${n.querySelector('.pfoot-t')?.textContent}`), ['1 První.', '2 Druhá.']);
  eq('PR3 the printed text unchanged', [...pr.querySelectorAll('.el[data-type="action"]')].map((e) => e.textContent), ['Petr sedí.', 'Jana čte.']);
  // A file of another program: a footnote on each half of one emoji (#614) – one mark, the next ones keep their numbers.
  pr.replaceChildren();
  p.blocks = [B('a', 'A😀B')];
  p.textMarks = [1, 2, 3].map((s) => ({ blockId: 'a', start: s, end: s + 1, kind: 'footnote' as const, note: { id: `g${s}`, text: `P${s}` } }));
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, { labels: new Map(), scenes: [], blockOrder: new Map([['a', 0]]) });
  eq('PR4 two footnotes on one emoji', [[...pr.querySelectorAll<HTMLElement>('.fm-fn')].map((m) => `${m.textContent}${m.dataset.n}`), pr.querySelectorAll('.pfoot-note').length], [['😀1, 2', 'B3'], 3]);
}

await settle();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
