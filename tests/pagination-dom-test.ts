// Industry-standard pagination in the editor and the PDF (#298): the marks of page breaks inside an
// element (no text of their own – the script's text and offsets stay), drawn again only when changed, the
// caret kept, Backspace / Delete beside a mark delete the character beyond it (one step of Zpět); the
// printed pages are the editor's pages – pieces of a broken block, „(MORE)“ and „JMÉNO (CONT'D)“.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
const { ScriptEditor } = await import('../src/editor');
const { paginate, pageRules, MORE_TEXT, CONTD_TEXT } = await import('../src/paginate');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { applyLayoutStep, breakStep, widthStep } = await import('../src/pagelayout');
type Block = import('../src/types').Block;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const fill = (k: number) => Array.from({ length: k }, (_, i) => B(`f${i}`, 'action', 'x'));
const sentence = 'The rain hits the window hard and the house shakes in the wind. ';
const s2 = 'I told you a hundred times already. ';
/** Page 1 ends inside the action `a` (at a sentence) and inside Petr's speech on page 2. */
const script = (): Block[] => [
  ...fill(25),
  B('a', 'action', sentence.repeat(8).trim()),
  ...fill(20),
  B('c', 'character', 'Petr'),
  B('d', 'dialogue', s2.repeat(20).trim()),
];

const root = document.createElement('div');
root.contentEditable = 'true';
document.body.append(root);
let changes = 0;
const ed = new ScriptEditor(root, { change: () => changes++, caret: () => {} });
ed.load(script());
await settle();
const el = (id: string) => root.querySelector<HTMLElement>(`.el[data-id="${id}"]`)!;
const marks = (id: string) => Array.from(el(id).querySelectorAll<HTMLElement>(':scope > .pg-split'));
const offsetOf = (e: HTMLElement, m: HTMLElement) => {
  const r = document.createRange();
  r.setStart(e, 0);
  r.setEndBefore(m);
  return r.toString().length;
};

// ---- the marks
const pag = paginate(ed.getBlocks(), 'letter');
ed.applyPagination(pag);
const ai = ed.getBlocks().findIndex((b) => b.id === 'a');
const di = ed.getBlocks().findIndex((b) => b.id === 'd');
const sa = pag.splits.get(ai)![0];
const sd = pag.splits.get(di)![0];
eq('(setup) the action and the dialogue break across pages', [!!sa, !!sd, sd.more, sd.contd], [true, true, true, `Petr ${CONTD_TEXT}`]);
eq('one mark in the action, at its offset', [marks('a').length, offsetOf(el('a'), marks('a')[0])], [1, sa.offset]);
eq('the script\'s text is unchanged (the mark has no text)', ed.getBlocks().map((b) => b.text), script().map((b) => b.text));
const m = marks('d')[0];
eq('the dialogue\'s mark: (MORE), the page number, the cue (CONT\'D) – drawn from attributes', [m.classList.contains('more'), m.classList.contains('contd'), Array.from(m.children).map((c) => (c as HTMLElement).dataset.t), m.textContent], [true, true, [MORE_TEXT, `${sd.page}.`, `Petr ${CONTD_TEXT}`], '']);
eq('the mark is not editable and hidden from screen readers', [m.contentEditable, m.getAttribute('aria-hidden')], ['false', 'true']);
eq('the action\'s mark: no (MORE), no cue', [marks('a')[0].classList.contains('more'), marks('a')[0].classList.contains('contd')], [false, false]);

// The same pagination again: nothing is redrawn.
ed.applyPagination(paginate(ed.getBlocks(), 'letter'));
eq('the same pages: the same mark (not redrawn)', marks('d')[0] === m, true);

// Input in the element keeps its mark (normalize leaves it alone).
root.dispatchEvent(new Event('input'));
eq('input keeps the marks', [marks('a').length, marks('d').length], [1, 1]);

// ---- a mark at the start of an empty element; a long cue takes more lines
{
  const e2 = new ScriptEditor(document.body.appendChild(Object.assign(document.createElement('div'), { contentEditable: 'true' })), { change: () => {}, caret: () => {} });
  e2.load([B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.'), B('p1', 'parenthetical', '')]);
  const cue = 'PETR A JEHO VELMI DLOUHÉ JMÉNO S PŘÍDOMKEM (CONT\'D)';
  e2.applyPagination({ pageCount: 2, linesPerPage: 54, breaks: new Map(), splits: new Map([[2, [{ offset: 0, page: 2, pad: 0, more: true, contd: cue }]]]), blockPage: [1, 1, 2], lastUsed: 2, minutes: 2 });
  const mk = e2.root.querySelector<HTMLElement>('.el[data-id="p1"] > .pg-split');
  eq('an empty element gets its mark too', !!mk, true);
  eq('a long cue: two lines', mk?.style.getPropertyValue('--c'), 'calc(var(--line) * 2)');
  e2.root.remove();
}

// ---- the caret stays where it was when the marks move
{
  const e = el('a');
  const at = sa.offset + 5;
  const r = ed.rangeFor('a', at, at)!;
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  // Fewer lines on page 1: the break moves a sentence up.
  const blocks = ed.getBlocks();
  const p2 = paginate([B('extra', 'action', 'x'), ...blocks], 'letter');
  const shifted = { ...p2, splits: new Map([...p2.splits].map(([i, l]) => [i - 1, l])), breaks: new Map(), blockPage: p2.blockPage.slice(1) };
  ed.applyPagination(shifted);
  const moved = marks('a')[0];
  eq('(setup) the mark moved', offsetOf(e, moved) !== sa.offset, true);
  eq('the caret keeps its offset in the text', ed.selectionInfo(), { blockId: 'a', start: at, end: at });
  ed.applyPagination(pag);
}

// ---- Backspace / Delete beside a mark
{
  const e = el('a');
  const mk = marks('a')[0];
  const sel = window.getSelection()!;
  const after = mk.nextSibling!;
  sel.collapse(after, 0);
  const before = ed.getBlocks().find((b) => b.id === 'a')!.text;
  const ev = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
  root.dispatchEvent(ev);
  const now = ed.getBlocks().find((b) => b.id === 'a')!.text;
  eq('Backspace right after a mark deletes the character before it (not the mark)', [ev.defaultPrevented, now, marks('a').length], [true, before.slice(0, sa.offset - 1) + before.slice(sa.offset), 1]);
  const ev2 = new InputEvent('beforeinput', { inputType: 'deleteContentForward', bubbles: true, cancelable: true });
  sel.collapse(mk.previousSibling!, (mk.previousSibling!.nodeValue ?? '').length);
  root.dispatchEvent(ev2);
  const now2 = ed.getBlocks().find((b) => b.id === 'a')!.text;
  // Backspace took the space before the mark (offset − 1); Delete takes the first character after it.
  const exp2 = before.slice(0, sa.offset - 1) + before.slice(sa.offset + 1);
  eq('Delete right before a mark deletes the character after it', [ev2.defaultPrevented, now2, marks('a').length], [true, exp2, 1]);
  ed.undo();
  eq('Zpět brings the text back', ed.getBlocks().find((b) => b.id === 'a')!.text, before);

  // Copy / cut of a selection across the mark: the element's own text, no line break for the mark.
  ed.applyPagination(pag);
  const r = ed.rangeFor('a', sa.offset - 10, sa.offset + 10)!;
  sel.removeAllRanges();
  sel.addRange(r);
  const dt = new DataTransfer();
  const cp = new ClipboardEvent('copy', { clipboardData: dt, bubbles: true, cancelable: true });
  root.dispatchEvent(cp);
  eq('copy across a mark: the text itself', [cp.defaultPrevented, dt.getData('text/plain')], [true, before.slice(sa.offset - 10, sa.offset + 10)]);
  sel.removeAllRanges();
  sel.addRange(ed.rangeFor('a', sa.offset - 10, sa.offset + 10)!);
  const dt2 = new DataTransfer();
  root.dispatchEvent(new ClipboardEvent('cut', { clipboardData: dt2, bubbles: true, cancelable: true }));
  eq('cut across a mark: the text, and it is gone from the script', [dt2.getData('text/plain'), ed.getBlocks().find((b) => b.id === 'a')!.text], [before.slice(sa.offset - 10, sa.offset + 10), before.slice(0, sa.offset - 10) + before.slice(sa.offset + 10)]);
  ed.undo();
  eq('… Zpět brings it back', ed.getBlocks().find((b) => b.id === 'a')!.text, before);
  void e;
}

// ---- the PDF: the same pages
{
  let printed = 0;
  (window as unknown as { print: () => void }).print = () => void printed++;
  const pr = document.createElement('div');
  pr.id = 'print-root';
  document.body.append(pr);
  const p = newProject(script());
  const scenes = getScenes(p.blocks);
  const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, ctx);
  await settle();
  const pages = Array.from(pr.querySelectorAll('.print-page'));
  const pp = paginate(p.blocks, p.pageSize, undefined, pageRules(p));
  const pa = pp.splits.get(ai)![0];
  eq('as many printed pages as the editor has', pages.length, pp.pageCount);
  const texts = (pg: Element) => Array.from(pg.querySelectorAll('.print-body > .el')).map((x) => (x.firstChild?.nodeValue ?? '').trim());
  const p1 = texts(pages[0]);
  eq('page 1 ends with the first piece of the action', p1[p1.length - 1], sentence.repeat(8).slice(0, pa.offset).trim());
  const p2 = texts(pages[1]);
  eq('page 2 starts with the rest of it', p2[0], sentence.repeat(8).trim().slice(pa.offset));
  eq('(MORE) ends page 2, page 3 starts with the cue (CONT\'D)', [p2[p2.length - 1], texts(pages[2])[0]], [MORE_TEXT, `Petr ${CONTD_TEXT}`]);
  const dl = Array.from(pr.querySelectorAll<HTMLElement>('.print-body > .el[data-type="dialogue"]')).map((x) => x.firstChild?.nodeValue ?? '');
  eq('the dialogue\'s pieces are its whole text', dl.join(' ').replace(/\s+/g, ' ').trim(), s2.repeat(20).trim());
  eq('printed once', printed, 1);
}

// ---- general text (#339): broken like action – a mark without (MORE) / (CONT'D), on the printed pages too
{
  const gscript = (): Block[] => [...fill(25), B('g', 'general', sentence.repeat(8).trim()), ...fill(3)];
  const r2 = document.createElement('div');
  r2.contentEditable = 'true';
  document.body.append(r2);
  const ed2 = new ScriptEditor(r2, { change: () => {}, caret: () => {} });
  ed2.load(gscript());
  await settle();
  const gp = paginate(ed2.getBlocks(), 'letter');
  ed2.applyPagination(gp);
  const gi = ed2.getBlocks().findIndex((b) => b.id === 'g');
  const gsp = gp.splits.get(gi) ?? [];
  const gm = Array.from(r2.querySelectorAll<HTMLElement>('.el[data-id="g"] > .pg-split'));
  eq('general: one mark at its split, no (MORE), no cue', [gsp.length, gm.length, gm[0] && offsetOf(r2.querySelector<HTMLElement>('.el[data-id="g"]')!, gm[0]), gm[0]?.classList.contains('more'), gm[0]?.classList.contains('contd')], [1, 1, gsp[0]?.offset, false, false]);
  eq('… the text is unchanged', ed2.getBlocks().find((b) => b.id === 'g')!.text, sentence.repeat(8).trim());
  r2.remove();
  const pr = document.getElementById('print-root')!;
  pr.textContent = '';
  const p = newProject(gscript());
  const scenes = getScenes(p.blocks);
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) });
  await settle();
  const pages = Array.from(pr.querySelectorAll('.print-page'));
  const texts = (pg: Element) => Array.from(pg.querySelectorAll('.print-body > .el')).map((x) => (x.firstChild?.nodeValue ?? '').trim());
  const p1 = texts(pages[0]);
  const gpp = paginate(p.blocks, p.pageSize, undefined, pageRules(p));
  const gpr = gpp.splits.get(gi) ?? [];
  eq('printed: page 1 ends with the first piece of the general text', [gpr.length > 0, pages.length, p1[p1.length - 1]], [true, gpp.pageCount, sentence.repeat(8).slice(0, gpr[0]?.offset).trim()]);
  eq('… page 2 starts with the rest, as general text, no (MORE) / (CONT\'D)', [texts(pages[1])[0], pages[1].querySelector('.print-body > .el')?.getAttribute('data-type'), pr.querySelectorAll('.pmore, .pcontd').length], [sentence.repeat(8).trim().slice(gpr[0]?.offset), 'general', 0]);
}

// ---- the rules: a step of Zpět / Znovu, kept in the project
{
  const p = newProject(script());
  const w = widthStep(p, 61)!;
  applyLayoutStep(p, w, 'redo');
  const b = breakStep(p, true)!;
  applyLayoutStep(p, b, 'redo');
  eq('Modern and anywhere set', [pageRules(p), p.pageLayout], [{ width: 61, anywhere: true }, { top: 1, bottom: 1, lpi: 6, width: 61, breakAnywhere: true }]);
  eq('the same again: no step', [widthStep(p, 61), breakStep(p, true)], [null, null]);
  applyLayoutStep(p, b, 'undo');
  applyLayoutStep(p, w, 'undo');
  eq('Zpět twice: the standard, no section', [pageRules(p), p.pageLayout], [{ width: 60, anywhere: false }, undefined]);
  applyLayoutStep(p, w, 'redo');
  p.pageLayout = { ...p.pageLayout!, width: undefined } as never; // a collaborator set Standard meanwhile
  eq('a field changed meanwhile: the step is skipped (D-140)', applyLayoutStep(p, w, 'undo'), 'skipped');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
