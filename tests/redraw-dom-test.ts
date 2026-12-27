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
  const ed = new ScriptEditor(root, { change() {}, caret() {}, imageUrl: (s) => `data:${s}` });
  return { ed, root, view, el: (id: string) => root.querySelector<HTMLElement>(`.el[data-id="${id}"]`)! };
};
/** What the app's refresh puts on the page a moment after a change. */
const PAGE = 14;
const refresh = (ed: Ed) => {
  const blocks = ed.getBlocks();
  ed.applyColors((ed as unknown as { colors: ReadonlyMap<string, string> }).colors);
  ed.applyPagination(paginateLines(blocks, PAGE));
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
  const { ed, root, el } = make();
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
  eq('an empty paragraph has its line', el('a5').innerHTML, '<br>');

  const twice = [B('t1', 'action', 'Jedna.'), B('t1', 'action', 'Dvě.'), B('t2', 'action', 'A'.repeat(20))];
  ed.replaceBlocks(twice);
  eq('two paragraphs with the same id: both are there', ed.getBlocks().map((x) => x.text), twice.map((x) => x.text));
  // A page break in a text replaced by another one: never inside an emoji.
  ed.applyPagination({ ...paginateLines(ed.getBlocks(), PAGE), splits: new Map([[2, [{ offset: 11, page: 2, pad: 0 }]]]) } as never);
  ed.replaceBlocks([twice[0], { ...twice[2], text: '😀'.repeat(8) }]);
  eq('a page break in another text: between two emoji', Array.from(el('t2').childNodes, (n) => (n.nodeType === 3 ? n.textContent : '|')).join(''), `${'😀'.repeat(3)}|${'😀'.repeat(5)}`);
  ed.replaceBlocks(b);

  // The caret in the script stays in its paragraph.
  root.focus();
  caretAt(el('a3'), 3);
  ed.replaceBlocks([...b.slice(7, 10), ...b.slice(0, 7), ...b.slice(10)]);
  eq('a scene with the caret moved: the caret stays at its place in it', ed.selectionPoints()?.a, { id: 'a3', offset: 3 });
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
  // The refresh that follows puts page breaks above the caret: what is on the screen stays there.
  step(500);
  for (const m of root.querySelectorAll<HTMLElement>('[data-break]')) delete m.dataset.break;
  Range.prototype.getClientRects = () => [root.querySelector('[data-break]') ? { top: 800, bottom: 820 } : { top: 500, bottom: 520 }] as never;
  refresh(ed);
  eq('new page breaks above the caret after Zpět: it stays where it was on the screen', view.scrollTop, 1300);
  for (const m of root.querySelectorAll<HTMLElement>('[data-break]')) delete m.dataset.break;
  refresh(ed);
  eq('… a refresh without such a step scrolls nothing', view.scrollTop, 1300);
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
  const say = (n: number) => Array.from({ length: n }, () => WORDS[s(WORDS.length)]).join(' ');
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
          ed.applyExternal(blocks, true);
        }]
      : k < 22 ? ['refresh', () => refresh(ed)]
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
