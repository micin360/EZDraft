// Zpět / Znovu and scenes moved (#729): only the paragraphs that differ are touched – the others stay on the page with
// their page breaks, columns and numbers – and the page is the same as if the whole script had been drawn anew.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
import { rndFrom } from './rnd';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { paginateLines } = await import('../src/paginate');
const { getScenes } = await import('../src/scenes');
const { flatMarks } = await import('../src/textmarks');
const { lis } = await import('../src/lis');
const { inPair } = await import('../src/textdiff');

// happy-dom sends selectionchange at once, a browser later: held back where the order matters.
let quiet = false;
window.addEventListener('selectionchange', (e) => quiet && e.stopImmediatePropagation(), true);
document.addEventListener('selectionchange', (e) => quiet && e.stopImmediatePropagation(), true);

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
type Ed = InstanceType<typeof ScriptEditor>;
const B = (id: string, type: Block['type'], text: string, more: Partial<Block> = {}): Block => ({ id, type, text, ...more });
const PIC = { src: 'p1', w: 400, h: 300 };
const make = (scroll = false) => {
  const view = document.body.appendChild(document.createElement('div'));
  if (scroll) view.className = 'scroll';
  const root = view.appendChild(document.createElement('div'));
  root.contentEditable = 'true';
  const told: number[] = [];
  const ed = new ScriptEditor(root, { change() {}, caret() {}, caretPlace: (i) => void told.push(i), imageUrl: (s) => `data:${s}` });
  return { ed, root, view, told, el: (id: string) => root.querySelector<HTMLElement>(`.el[data-id="${id}"]`)! };
};
/** What the app's refresh puts on the page a moment after a change. */
const PAGE = 14;
/** Locked pages have labels of their own (#345). */
let locked = false;
const refresh = (ed: Ed) => {
  const blocks = ed.getBlocks();
  ed.applyColors((ed as unknown as { colors: ReadonlyMap<string, string> }).colors);
  const p = paginateLines(blocks, PAGE);
  if (locked) for (const br of p.breaks.values()) br.label = `${br.page}A`;
  ed.applyPagination(p);
  ed.applySceneLabels(new Map(getScenes(blocks).map((s) => [s.id, s.label])));
  ed.applyOmitted(new Set(blocks.filter((b) => b.type === 'scene' && b.text.includes('ulice')).map((b) => b.id)));
};
const LATER = ['data-break', 'data-dual', 'data-dual-up', 'data-dual-after', 'data-num', 'data-omitted', 'title'];
const LATER_CSS = ['--pad', '--dual-up', '--dual-after'];
/** The page as text; without `all` only what a drawing itself makes, not what the next refresh adds. */
const shown = (root: HTMLElement, all: boolean): string[] =>
  Array.from(root.childNodes, (n) => {
    if (!(n instanceof HTMLElement)) return `?${n.nodeName}`;
    const el = n.cloneNode(true) as HTMLElement;
    if (!all) {
      for (const m of [...el.querySelectorAll('.pg-split')]) m.remove();
      for (const a of LATER) el.removeAttribute(a);
      for (const v of LATER_CSS) el.style.removeProperty(v);
      for (const m of el.querySelectorAll<HTMLElement>('[data-n]')) m.removeAttribute('data-n');
    }
    const css = (el.getAttribute('style') ?? '').split(/;(?![^(]*\))/).map((x) => x.trim()).filter(Boolean).sort().join(';');
    const attrs = [...el.attributes].filter((a) => a.name !== 'style').map((a) => `${a.name}=${a.value}`).sort().join(' ');
    // (A page break leaves the span it was in as two of the same format side by side: it looks the same.)
    let html = el.innerHTML;
    for (let was = ''; was !== html; ) html = (was = html).replace(/(<span class="([^"]+)">[^<]*)<\/span><span class="\2">/, '$1');
    return `${el.tagName} ${attrs} [${css}] ${html}`;
  });
/** How many times the page of the script changed, by paragraph (an id, or „+“ / „-“ for one put in or taken out). */
const touched = (root: HTMLElement, f: () => void): string[] => {
  const o = new MutationObserver(() => {});
  o.observe(root, { childList: true, subtree: true, characterData: true, attributes: true });
  f();
  const out = new Set<string>();
  for (const r of o.takeRecords()) {
    if (r.target === root) {
      for (const n of Array.from(r.addedNodes)) out.add(`+${(n as HTMLElement).dataset.id}`);
      for (const n of Array.from(r.removedNodes)) out.add(`-${(n as HTMLElement).dataset.id}`);
    } else {
      let n: Node | null = r.target;
      while (n && n.parentNode !== root) n = n.parentNode;
      out.add((n as HTMLElement | null)?.dataset.id ?? '?');
    }
  }
  o.disconnect();
  return [...out].sort();
};
const caretAt = (el: HTMLElement, at: number) => {
  let left = at;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = w.nextNode() as Text | null; n; n = w.nextNode() as Text | null) {
    if (left <= n.data.length) return getSelection()!.collapse(n, left);
    left -= n.data.length;
  }
  getSelection()!.collapse(el, 0);
};
const type = (ed: Ed, el: HTMLElement, s: string) => {
  let t = getSelection()!.anchorNode;
  if (!t || t.nodeType !== 3 || !el.contains(t)) {
    t = el.querySelector('.pg-split') || el.querySelector('.fm') ? null : el.firstChild;
    if (t?.nodeType !== 3) {
      if (textOf(el)) return;
      el.replaceChildren((t = document.createTextNode('')));
    }
    getSelection()!.collapse(t, 0);
  }
  const at = getSelection()!.anchorOffset;
  ed.root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: s, bubbles: true, cancelable: true }));
  (t as Text).insertData(at, s);
  getSelection()!.collapse(t, at + s.length);
  ed.root.dispatchEvent(new Event('input'));
};
const textOf = (el: Element) => el.textContent ?? '';
const undo = (ed: Ed, n = 1) => {
  for (let i = 0; i < n; i++) ed.undo();
};

// ---------------------------------------------------------------- a step touches only its paragraphs
const LONG = 'Petr jde pomalu přes náměstí a dívá se do oken, kde se svítí. '.repeat(16).trim();
const script = (): Block[] => [
  B('s1', 'scene', 'INT. DŮM - DEN'), B('a1', 'action', 'Petr sedí.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.'), B('n1', 'note', 'Pozn.'),
  B('c2', 'character', 'JANA', { dual: 1 }), B('d2', 'dialogue', 'Čau, kde jsi?'),
  B('s2', 'scene', 'EXT. ulice - NOC'), B('a2', 'action', LONG), B('a3', 'action', 'Prší.'),
  B('s3', 'scene', 'INT. VLAK - RÁNO'), B('i1', 'image', 'Obr. 1', { img: PIC }), B('a4', 'action', 'Jede.'), B('a5', 'action', 'Konec.'),
];
{
  const { ed, root, el, told } = make();
  ed.load(script(), [{ blockId: 'a3', start: 0, end: 5, kind: 'bold' }, { blockId: 'a4', start: 5, end: 5, kind: 'footnote', note: { id: 'f1', text: 'x' } }] as never);
  await settle();
  refresh(ed);
  await settle();
  const page = shown(root, true);
  const all = [...root.children];
  eq('(setup) page breaks before paragraphs and inside one, columns, numbers, an omitted scene', ['[data-break]', '.pg-split', '[data-dual="r"]', '[data-num]', '[data-omitted]', '.fm'].map((s) => !!root.querySelector(s)), Array(6).fill(true));

  const cue = el('s1');
  caretAt(cue, 0);
  type(ed, cue, 'X');
  eq('(setup) typed into the heading', ed.getBlock('s1')?.text, 'XINT. DŮM - DEN');
  eq('a heading: Zpět touches it alone', touched(root, () => ed.undo()), ['s1']);
  eq('… Znovu as well', touched(root, () => ed.redo()), ['s1']);
  ed.undo();
  await settle();
  eq('… and the page is as before, with its breaks, columns and numbers, before any refresh', shown(root, true), page);
  eq('… the same elements', [...root.children].every((x, i) => x === all[i]), true);

  // Enter in a paragraph, then Zpět.
  caretAt(el('a1'), 4);
  root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  eq('(setup) split in two', [ed.getBlocks().length, ed.getBlock('a1')?.text], [15, 'Petr']);
  const fresh = ed.getBlocks()[2].id;
  eq('a split: Zpět takes out the new paragraph and puts the text back', touched(root, () => ed.undo()), [`-${fresh}`, 'a1']);
  eq('… the page as before', shown(root, true), page);

  // A scene moved: the others stay where they are.
  const b = script();
  const marks = ed.getTextMarks();
  const moved = [...b.slice(7, 10), ...b.slice(0, 7), ...b.slice(10)];
  eq('a scene moved: only its paragraphs move', touched(root, () => ed.replaceBlocks(moved)), ['+a2', '+a3', '+s2', '-a2', '-a3', '-s2']);
  eq('… in the new order', ed.getBlocks().map((x) => x.id), moved.map((x) => x.id));
  eq('… Zpět moves them back', touched(root, () => ed.undo()), ['+a2', '+a3', '+s2', '-a2', '-a3', '-s2']);
  eq('… the page as before', [shown(root, true), ed.getTextMarks()], [page, marks]);
  // The same by a collaborator.
  eq('a scene moved by a colleague: only its paragraphs move', touched(root, () => ed.applyExternal(moved, true, marks)), ['+a2', '+a3', '+s2', '-a2', '-a3', '-s2']);
  ed.applyExternal(b, true, marks);

  // A paragraph with a page break in it: the break stays at its place in the text.
  const split = () => [...el('a2').querySelectorAll('.pg-split')].map((m) => {
    let t = '';
    for (let n = m.nextSibling; n; n = n.nextSibling) t += n.textContent;
    return t;
  });
  refresh(ed);
  const rests = split();
  ed.setBlock('a2', 'action', `Potom. ${LONG}`);
  refresh(ed);
  eq('(setup) a page break inside the paragraph', [rests.length > 0, split().length > 0], [true, true]);
  const later = split();
  ed.undo();
  eq('its text put back: the page break is at the same text until the next refresh', [ed.getBlock('a2')?.text, split()], [LONG, later]);
  refresh(ed);
  eq('… which puts it right', split(), rests);

  // What a browser may leave in an element (never the editor's) is not kept.
  el('a5').append(document.createElement('br'));
  el('a4').append(document.createElement('b'));
  ed.replaceBlocks(b);
  eq('nodes the editor does not put there: drawn anew', [el('a5').innerHTML, el('a4').querySelector('b')], ['Konec.', null]);
  ed.replaceBlocks(b.map((x) => (x.id === 'a5' ? { ...x, text: '' } : x)));
  ed.replaceBlocks(b.map((x) => (x.id === 'a5' ? { ...x, text: 'Dva\n' } : x)));
  el('a5').querySelector('br')!.remove();
  ed.replaceBlocks(ed.getBlocks());
  eq('a line break at the end has its empty line', el('a5').innerHTML, 'Dva\n<br>');
  ed.replaceBlocks(b.map((x) => (x.id === 'a5' ? { ...x, text: '' } : x)));
  eq('an empty paragraph has its line', el('a5').innerHTML, '<br>');

  const twice = [B('t1', 'action', 'Jedna.'), B('t1', 'action', 'Dvě.'), B('t2', 'action', 'A'.repeat(20))];
  ed.replaceBlocks(twice);
  ed.replaceBlocks(twice.map((x) => ({ ...x, text: `${x.text}!` })));
  eq('two paragraphs with the same id: both are there', ed.getBlocks().map((x) => x.text), twice.map((x) => `${x.text}!`));
  ed.replaceBlocks(twice);
  // A page break in a text replaced by another one: never inside an emoji.
  ed.applyPagination({ ...paginateLines(ed.getBlocks(), PAGE), splits: new Map([[2, [{ offset: 11, page: 2, pad: 0 }]]]) } as never);
  ed.replaceBlocks([twice[0], { ...twice[2], text: '😀'.repeat(8) }]);
  eq('a page break in another text: between two emoji', Array.from(el('t2').childNodes, (n) => (n.nodeType === 3 ? n.textContent : '|')).join(''), `${'😀'.repeat(3)}|${'😀'.repeat(5)}`);
  ed.replaceBlocks(b);

  // Zpět from the toolbar while an input method composes in the paragraph: its formatting goes back as well.
  const plain = el('a4').innerHTML;
  ed.selectRange('a4', 0, 4);
  ed.toggleFormat('italic');
  caretAt(el('a4'), 2);
  root.dispatchEvent(new Event('compositionstart'));
  ed.undo();
  eq('Zpět while composing: the formatting is drawn', el('a4').innerHTML, plain);
  root.dispatchEvent(new Event('compositionend'));

  // The caret in the script stays in its paragraph.
  root.focus();
  caretAt(el('a3'), 3);
  ed.replaceBlocks([...b.slice(7, 10), ...b.slice(0, 7), ...b.slice(10)]);
  eq('a scene with the caret moved: the caret stays at its place in it', ed.selectionPoints()?.a, { id: 'a3', offset: 3 });
  // … moved by a change of its text before it, and never put inside an emoji.
  caretAt(el('a3'), 3);
  ed.replaceBlocks(b.map((x) => (x.id === 'a3' ? { ...x, text: 'Ven. Prší.' } : x)));
  eq('text put before the caret: the caret stays at its letter', ed.selectionPoints()?.a, { id: 'a3', offset: 8 });
  ed.replaceBlocks(b.map((x) => (x.id === 'a3' ? { ...x, text: 'abcdefgh' } : x)));
  caretAt(el('a3'), 5);
  ed.replaceBlocks(b.map((x) => (x.id === 'a3' ? { ...x, text: '😀😀' } : x)));
  eq('… and never inside an emoji', (ed.selectionPoints()?.a.offset ?? 1) % 2, 0);

  // Paragraphs taken out above the caret: the app is told that it is another one in order now.
  ed.replaceBlocks(b);
  caretAt(el('a4'), 2);
  document.dispatchEvent(new Event('selectionchange'));
  told.length = 0;
  ed.replaceBlocks(b.slice(7));
  eq('a scene above the caret deleted: the caret’s paragraph has its new place', told, [5]);
  getSelection()!.removeAllRanges();
  ed.restoreCaret();
  eq('… and coming back to the script finds it', ed.selectionPoints()?.a, { id: 'a4', offset: 2 });
  told.length = 0;
  quiet = true;
  ed.applyExternal(b, true);
  quiet = false;
  eq('… the same when a colleague puts paragraphs above it', told, [12]);

  // … and after Zpět whose caret is where the caret was already (the browser tells nothing).
  ed.replaceBlocks(b);
  caretAt(el('a5'), 2);
  document.dispatchEvent(new Event('selectionchange'));
  ed.replaceBlocks(b.slice(7));
  told.length = 0;
  quiet = true;
  ed.undo();
  quiet = false;
  eq('… and by Zpět', told, [13]);

  // A paragraph a page begins with taken out: the next one begins it until the pages are drawn again.
  ed.replaceBlocks(b);
  refresh(ed);
  const first = [...root.querySelectorAll<HTMLElement>('[data-break]')].find((x) => x.nextElementSibling && !(x.nextElementSibling as HTMLElement).dataset.break)!;
  const after = first.nextElementSibling as HTMLElement;
  const [no, pad] = [first.dataset.break, first.style.getPropertyValue('--pad')];
  ed.replaceBlocks(b.filter((x) => x.id !== first.dataset.id));
  eq('the first paragraph of a page taken out: the page begins with the next one', [after.dataset.break, after.style.getPropertyValue('--pad'), !!pad], [no, pad, true]);

  ed.replaceBlocks(b);
  refresh(ed);
  ed.replaceBlocks(b.slice(b.findIndex((x) => x.id === first.dataset.id) + 1));
  eq('… not when nothing is left above it: the script begins there', [after === root.firstElementChild, after.dataset.break], [true, undefined]);

  // The caret at a page break inside a paragraph: after the mark, on the next page.
  ed.replaceBlocks(b);
  refresh(ed);
  const mark = el('a2').querySelector('.pg-split')!;
  getSelection()!.collapse(mark.nextSibling!, 0);
  const at = ed.selectionPoints()!.a;
  type(ed, el('a2'), 'Ano. ');
  ed.undo();
  eq('Zpět with the caret at a page break: it stays on the next page', [ed.selectionPoints()?.a, getSelection()!.anchorNode === el('a2').querySelector('.pg-split')!.nextSibling, getSelection()!.anchorOffset], [at, true, 0]);

  ed.replaceBlocks([]);
  eq('nothing left: an empty heading', ed.getBlocks().map((x) => [x.type, x.text]), [['scene', '']]);
}

// ---------------------------------------------------------------- the view
{
  const { ed, root, view, el } = make(true);
  ed.load(script());
  await settle();
  root.focus();
  Object.defineProperty(view, 'clientHeight', { get: () => 800 });
  view.getBoundingClientRect = () => ({ top: 100, bottom: 900 }) as DOMRect;
  let caret = { top: 0, bottom: 0 };
  Range.prototype.getClientRects = () => [caret] as never;
  const asked: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element, o?: unknown) {
    asked.push(`${(this as HTMLElement).dataset.id} ${(o as { block: string }).block}`);
  };
  const step = (top: number) => {
    caretAt(el('a3'), 2);
    type(ed, el('a3'), 'x');
    caret = { top, bottom: top + 20 };
    asked.length = 0;
    view.scrollTop = 1000;
    ed.undo();
    return [[...asked], view.scrollTop];
  };
  eq('the caret in view: nothing scrolls', [step(100), step(500), step(880)], [[[], 1000], [[], 1000], [[], 1000]]);
  eq('the caret below or above the view: to its paragraph, and to the caret itself', [step(950), step(40)], [[['a3 nearest'], 1070], [['a3 nearest'], 940]]);
  // An empty paragraph has no box of text: its line is the last one – above it is the rest of a page or a picture.
  const boxes = Range.prototype.getClientRects;
  const emptied = (top: number, bottom: number) => {
    caretAt(el('a3'), 2);
    ed.setBlock('a3', 'action', '');
    type(ed, el('a3'), 'x');
    Range.prototype.getClientRects = () => [] as never;
    el('a3').getBoundingClientRect = () => ({ top, bottom, left: 10 }) as DOMRect;
    el('a3').style.lineHeight = '16px';
    asked.length = 0;
    view.scrollTop = 1000;
    ed.undo();
    return [asked.length, view.scrollTop];
  };
  eq('an empty paragraph with a page break or a picture above its line, the line in view: nothing scrolls', emptied(-600, 500), [0, 1000]);
  eq('… its line below the view: to the line', emptied(-600, 1000), [1, 1100]);
  Range.prototype.getClientRects = boxes;

  // The paper wider than the view.
  view.getBoundingClientRect = () => ({ top: 100, bottom: 900, left: 0, right: 600 }) as DOMRect;
  Object.defineProperty(view, 'clientWidth', { configurable: true, get: () => 600 });
  const side = (left: number) => {
    caretAt(el('a4'), 2);
    type(ed, el('a4'), 'x');
    caret = { top: 500, bottom: 520, left, right: left } as typeof caret;
    view.scrollLeft = 300;
    ed.undo();
    return view.scrollLeft;
  };
  eq('the caret beside the view: the paper moves sideways to it, else not', [side(-100), side(700), side(300)], [176, 424, 300]);
  view.getBoundingClientRect = () => ({ top: 100, bottom: 915 }) as DOMRect; // (with a scrollbar below)
  eq('the caret behind the scrollbar is not in view', step(885)[1], 1005);
  caret = { top: 0, bottom: 0 };

  // „Jen piš dál“: a step in the hidden part shows it before the view goes there.
  caretAt(el('a1'), 2);
  type(ed, el('a1'), 'x');
  caretAt(el('a5'), 2);
  ed.setWriteLock(true);
  const seen: boolean[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    seen.push(this.classList.contains('kw-from'));
  };
  caret = { top: 950, bottom: 970 };
  quiet = true;
  ed.undo();
  quiet = false;
  eq('„Jen piš dál“: Zpět above it – the paragraph is shown, then gone to', [seen, el('a1').textContent], [[true], 'Petr sedí.']);
  ed.setWriteLock(false);

  // The refresh that follows puts page breaks above the caret: what is on the screen stays there.
  step(500);
  for (const m of root.querySelectorAll<HTMLElement>('[data-break]')) delete m.dataset.break;
  Range.prototype.getClientRects = () => [root.querySelector('[data-break]') ? { top: 800, bottom: 820 } : { top: 500, bottom: 520 }] as never;
  refresh(ed);
  eq('new page breaks above the caret after Zpět: it stays where it was on the screen', view.scrollTop, 1300);
  for (const m of root.querySelectorAll<HTMLElement>('[data-break]')) delete m.dataset.break;
  refresh(ed);
  eq('… a refresh without such a step scrolls nothing', view.scrollTop, 1300);
  const clean = () => {
    for (const m of root.querySelectorAll<HTMLElement>('[data-break]')) delete m.dataset.break;
    view.scrollTop = 1000;
  };
  ed.replaceBlocks([...ed.getBlocks(), B('z1', 'action', 'Dál.')]);
  clean();
  refresh(ed);
  eq('… a panel’s change of the script: held as well', view.scrollTop, 1300);
  ed.replaceBlocks(ed.getBlocks().slice(0, -1), 'a3');
  clean();
  refresh(ed);
  eq('… not when the view is on its way to a paragraph', view.scrollTop, 1000);
  ed.replaceBlocks([...ed.getBlocks(), B('z3', 'action', 'Dál.')]);
  ed.selectRange('a3', 0, 2);
  clean();
  refresh(ed);
  eq('… nor to a selection (a scene put back from the stash)', view.scrollTop, 1000);
  ed.replaceBlocks([...ed.getBlocks(), B('z2', 'action', 'Dál.')]);
  clean();
  Range.prototype.getClientRects = () => [root.querySelector('[data-break]') ? { top: 1800, bottom: 1820 } : { top: 1500, bottom: 1520 }] as never;
  refresh(ed);
  eq('… nor with the caret out of the view', view.scrollTop, 1000);
  delete (Range.prototype as unknown as Record<string, unknown>).getClientRects;
}

// ---------------------------------------------------------------- random steps against the whole script drawn anew
{
  const s = rndFrom(7);
  eq('the longest rising run', [[...lis([3, 0, 1, 2, 4])].sort(), [...lis([])], [...lis([2, 1, 0])].length], [[1, 2, 3, 4], [], 1]);
  const { ed, root } = make();
  const ref = make();
  type Inner = { redraw(b: Block[]): void; fit(id: string, t: string): void; fm: Map<string, never[]>; fmText: Map<string, string>; pending: unknown; meta: Map<string, Partial<Block>>; colors: ReadonlyMap<string, string>; undoStack: unknown[]; redoStack: unknown[] };
  const x = ed as unknown as Inner;
  const y = ref.ed as unknown as Inner;
  let bad = 0;
  let step = 0;
  let what = '';
  let drawn = 0;
  const same = (name: string, a: unknown, b: unknown) => {
    if (JSON.stringify(a) === JSON.stringify(b)) return;
    if (bad++ < 5) {
      const [l, m] = [a, b].map((v) => (Array.isArray(v) ? v : [v]));
      const i = l.findIndex((v, k) => JSON.stringify(v) !== JSON.stringify(m[k]));
      eq(`step ${step} (${what}): ${name}`, l[i] ?? l.length, m[i] ?? m.length);
    }
  };
  /** The whole script drawn anew from the same: what a redraw must have given. */
  const anew = (blocks: Block[]) => {
    y.colors = x.colors;
    ref.ed.load(blocks.map((b) => ({ ...b, ...x.meta.get(b.id) })), flatMarks(x.fm as never, blocks));
  };
  const redraw = x.redraw.bind(ed);
  x.redraw = (blocks) => {
    drawn++;
    // The formatting a drawing fits to the texts given, worked out before the page is touched.
    const was = { fm: new Map(x.fm), fmText: new Map(x.fmText), pending: x.pending };
    for (const b of blocks) x.fit(b.id, b.text);
    const fitted = flatMarks(x.fm as never, blocks);
    x.fm = was.fm as never;
    x.fmText = was.fmText;
    x.pending = was.pending;
    redraw(blocks);
    same('formatting', flatMarks(x.fm as never, blocks), fitted);
    if (blocks.length) same('paragraphs', ed.getBlocks().map((b) => [b.id, b.type, b.text]), blocks.map((b) => [b.id, b.type, b.text]));
    const at = getSelection()!.rangeCount ? getSelection()!.getRangeAt(0).cloneRange() : null;
    anew(blocks);
    if (blocks.length) same('page', shown(root, false), shown(ref.root, false));
    if (at && root.contains(at.startContainer)) getSelection()!.setBaseAndExtent(at.startContainer, at.startOffset, at.endContainer, at.endOffset);
  };
  const TYPES: Block['type'][] = ['scene', 'action', 'character', 'dialogue', 'parenthetical', 'note', 'transition'];
  const WORDS = ['Petr', 'jde', 'ulice', 'ven.', 'Prší', 'a', 'Čau', '😀', 'dům'];
  const say = (n: number) => Array.from({ length: n }, () => WORDS[s(WORDS.length)]).join(s(5) ? ' ' : '\n');
  let seq = 0;
  const some = (): Block => {
    const type = TYPES[s(TYPES.length)];
    return B(`r${seq++}`, type, s(9) ? say(1 + s(s(6) ? 6 : 160)) : '');
  };
  ed.load([...script(), ...Array.from({ length: 8 }, some)]);
  await settle();
  root.focus();
  const counts: Record<string, number> = {};
  const STEPS = 3000;
  let most = 0;
  for (step = 1; step <= STEPS; step++) {
    const blocks = ed.getBlocks();
    const i = s(blocks.length);
    const id = blocks[i].id;
    const el = ed.blockEl(id)!;
    const len = blocks[i].text.length;
    // (Never inside an emoji: no key or mouse gets there.)
    const whole = (n: number) => (inPair(blocks[i].text, n) ? n - 1 : n);
    caretAt(el, whole(s(len + 1)));
    const k = s(26);
    const span = (): [number, number] => {
      const a = s(len);
      return [whole(a), whole(a + 1 + s(len - a))];
    };
    const move = () => {
      const [from, n] = [s(blocks.length), 1 + s(5)];
      const part = blocks.splice(from, n);
      blocks.splice(s(blocks.length + 1), 0, ...part);
    };
    const key = (name: string) => root.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
    const [name, f]: [string, () => void] =
      k < 3 ? ['type', () => type(ed, el, WORDS[s(WORDS.length)])]
      : k < 4 ? ['Enter', () => key('Enter')]
      : k < 5 ? ['Backspace at the start', () => (caretAt(el, 0), key('Backspace'))]
      : k < 6 ? ['type of the paragraph', () => ed.setTypeAtCaret(TYPES[s(TYPES.length)])]
      : k < 8 ? ['format', () => { if (len) (ed.selectRange(id, ...span()), ed.toggleFormat((['bold', 'italic', 'underline'] as const)[s(3)])); }]
      : k < 9 ? ['footnote', () => { const n = ed.insertFootnote(); if (n) ed.setFootnote(n.id, 'text', true); }]
      : k < 10 ? ['picture', () => void ed.insertImages([{ ...PIC, w: 300 + s(3) * 100 }])]
      : k < 11 ? ['dual dialogue', () => void ed.toggleDual()]
      : k < 12 ? ['colours', () => ed.applyColors(new Map(blocks.filter(() => !s(5)).map((b) => [b.id, s(2) ? '#e5484d' : '#3e63dd'])))]
      : k < 13 ? ['synopsis', () => ed.setMeta(id, { synopsis: say(2) }, 'step')]
      : k < 15 ? ['moved', () => (move(), ed.replaceBlocks(blocks))]
      : k < 16 ? ['cut out, put in', () => {
          if (blocks.length > 12) blocks.splice(s(blocks.length), 1 + s(6));
          blocks.splice(s(blocks.length + 1), 0, some(), some());
          const b = blocks[s(blocks.length)];
          b.text = s(2) ? `${say(2)} ${b.text}` : `${b.text}\n`;
          ed.replaceBlocks(blocks, undefined, !s(2));
        }]
      : k < 17 ? ['replace all', () => void ed.replaceSpans(blocks.flatMap((b) => { const at = b.text.indexOf('jde'); return at < 0 ? [] : [{ blockId: b.id, field: 'text', start: at, end: at + 3, expect: 'jde', text: s(2) ? 'utíká' : '' }]; }) as never)]
      : k < 20 ? ['a colleague', () => {
          const b = blocks[s(blocks.length)];
          const how = s(4);
          if (!how) move();
          else if (how === 1) b.text = `${b.text.slice(0, 3)}${say(1)}${b.text.slice(3)}`;
          else if (how === 2) blocks.splice(s(blocks.length + 1), 0, some());
          else if (blocks.length > 12) blocks.splice(s(blocks.length), 1);
          const marks = ed.getTextMarks().filter(() => s(4));
          ed.applyExternal(blocks, true, s(2) ? marks : undefined);
        }]
      : k < 22 ? ['refresh', () => ((locked = !s(3)), refresh(ed))]
      : k < 24 ? ['Zpět', () => undo(ed, 1 + s(5))]
      : ['Znovu', () => { for (let n = s(4); n >= 0; n--) ed.redo(); }];
    what = name;
    counts[name] = (counts[name] ?? 0) + 1;
    f();
    if (blocks.length > 60) ed.replaceBlocks(ed.getBlocks().slice(0, 24));
    if (name === 'refresh') {
      // The refresh leaves nothing of what was there: the page is the one of a script just opened.
      await settle();
      anew(ed.getBlocks());
      refresh(ref.ed);
      await settle();
      same('the page after the refresh', shown(root, true), shown(ref.root, true));
      most = Math.max(most, root.querySelectorAll('.pg-split').length);
    }
    // What the editor remembers of the paragraphs (#715) is what is on the page.
    same('what is remembered', ed.getBlocks().map((b) => [b.id, b.type, b.text]), Array.from(root.children, (e) => [(e as HTMLElement).dataset.id, (e as HTMLElement).dataset.type, textOf(e)]));
  }
  eq(`${STEPS} random steps: the page is always the one drawn anew`, bad, 0);
  eq('(setup) every kind of step came, thousands of paragraphs were redrawn, pages broke inside them', [Object.keys(counts).length, drawn > 800, most > 0], [17, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
