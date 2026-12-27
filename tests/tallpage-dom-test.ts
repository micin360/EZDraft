// What is taller than a page (#745, D-261): the text of the whole script is compared with the text of the printed
// pages – a dual dialogue taller than a page (either column, both, A4 and Letter, locked pages, the rule splitDual on
// and off), a parenthetical, a heading, a cue, a caption, footnotes, the title page, a report's row. No page ever
// takes more lines than it has, and every word is on the page the editor shows it on.
import './dom-setup';
import type { Block, ElementType, PageSize, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { lockPages, pageLabel, pagesOf } = await import('../src/pagelock');
const { fitFootnotes, footnoteLines, linesPerPage, lineWidth, paginateLines, pageRules, SPACE_BEFORE, textLines } = await import('../src/paginate');
const { dualWidth } = await import('../src/dual');
const { scriptText } = await import('../src/scripttext');
const { titlePageEls } = await import('../src/titlepage');
const { finishPages } = await import('../src/printpages');
const { flatMarks, groupMarks } = await import('../src/textmarks');
const { newProject, emptyMeta } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 600)}\n     exp ${JSON.stringify(b)?.slice(0, 600)}`}`);
};
window.print = () => {};
if (!document.getElementById('print-root')) document.body.append(Object.assign(document.createElement('div'), { id: 'print-root' }));
const printRoot = document.getElementById('print-root')!;

let n = 0;
let w = 0;
type Row = [ElementType, string] | [ElementType, string, 1];
const bl = (rows: Row[]): Block[] => rows.map(([type, text, dual]) => ({ id: `t${++n}`, type, text, ...(dual ? { dual } : {}) }));
/** `k` lines, each with a word of its own that is nowhere else. */
const lines = (k: number) => Array.from({ length: k }, () => `w${++w}q`).join('\n');
/** One sentence of `k` words, each its own. */
const words = (k: number) => Array.from({ length: k }, () => `w${++w}q`).join(' ');
const WORD = /w\d+q/gi;
const wordsOf = (s: string) => (s.match(WORD) ?? []).map((x) => x.toLowerCase());
const project = (blocks: Block[], size: PageSize, extra: Partial<Project> = {}): Project => ({ ...newProject(), blocks, pageSize: size, ...extra });

function print(p: Project): HTMLElement[] {
  printProject(p, { ...DEFAULT_PRINT, titlePage: false, intro: false }, { labels: new Map(), scenes: [], blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) });
  return [...printRoot.querySelectorAll<HTMLElement>('.print-page')];
}
/** Lines the text of a printed page takes, read from the page itself. */
function pageLines(page: HTMLElement): number {
  const el = (e: Element, dual: boolean) => {
    const t = (e as HTMLElement).dataset.type as ElementType;
    const text = (e.textContent ?? '').replace(/ +$/, '').replace(/\n$/, '');
    const pic = e.querySelector<HTMLElement>('.pimg');
    return textLines(pic ? text.replace(pic.textContent ?? '', '') : text, dual ? dualWidth(t) : lineWidth(t)) + (pic ? Number(pic.style.getPropertyValue('--img-lines')) : 0);
  };
  let sum = 0;
  let above: Element | null = null;
  for (const e of page.querySelector('.print-body')!.children) {
    const dual = e.classList.contains('pdual');
    const space = !above || e.classList.contains('pmore') || above.classList.contains('pcontd') ? 0 : dual ? 1 : SPACE_BEFORE[(e as HTMLElement).dataset.type as ElementType];
    sum += space + (dual ? Math.max(...[...e.children].map((c) => [...c.children].reduce((k, x) => k + el(x, true), 0))) : el(e, false));
    above = e;
  }
  return sum;
}
/** What the pagination (the editor) says: the page of every word. */
function pagesOfWords(p: Project): [string, number][] {
  const pag = pagesOf(p, p.blocks);
  const out: [string, number][] = [];
  p.blocks.forEach((b, i) => {
    let from = 0;
    let page = pag.blockPage[i];
    for (const s of [...(pag.splits.get(i) ?? []), null]) {
      for (const x of wordsOf(b.text.slice(from, s?.offset))) out.push([x, page]);
      if (s) [from, page] = [s.offset, s.page];
    }
  });
  return out.sort((a, b) => a[0].localeCompare(b[0]));
}
const printedWords = (pages: HTMLElement[]) =>
  pages.flatMap((pg, i) => [...pg.querySelectorAll('.el:not(.pmore):not(.pcontd)')].flatMap((e) => wordsOf(e.textContent ?? '').map((x) => [x, i + 1] as [string, number]))).sort((a, b) => a[0].localeCompare(b[0]));
/** '' = the printed pages are the editor's: every word once and on its page, no page over its lines, as many pages. */
function wrongWith(p: Project): string {
  const pages = print(p);
  const pag = pagesOf(p, p.blocks);
  const LPP = linesPerPage(p.pageSize);
  if (pages.length !== pag.pageCount) return `${pages.length} printed pages, ${pag.pageCount} counted`;
  const over = pages.findIndex((x) => pageLines(x) > LPP);
  if (over >= 0) return `page ${over + 1}: ${pageLines(pages[over])} lines of ${LPP}`;
  const got = printedWords(pages);
  const all = p.blocks.flatMap((b) => wordsOf(b.text));
  if (got.length !== all.length) return `${got.length} words printed of ${all.length}`;
  return JSON.stringify(got) === JSON.stringify(pagesOfWords(p)) ? '' : 'a word on another page than in the editor';
}

/** The pages and their labels (no page is anchored inside a dual dialogue – D-169: with one, the labels are left out). */
const shape = (p: ReturnType<typeof pagesOf>) => [
  p.pageCount,
  p.lastUsed,
  [...p.breaks].sort((a, b) => a[0] - b[0]).map(([i, b]) => [i, b.page, b.pad]),
  [...p.splits].sort((a, b) => a[0] - b[0]).map(([i, l]) => [i, l.map((s) => [s.offset, s.page, s.pad, s.contd ?? ''])]),
  p.duals ? '' : Array.from({ length: p.pageCount }, (_, i) => pageLabel(p, i + 1)),
];

// ---- a dual dialogue taller than a page
const pair = (l: number, r: number): Block[] => bl([['scene', 'INT. BYT - DEN'], ['action', 'Sedí.'], ['character', 'ANNA'], ['dialogue', lines(l)], ['character', 'BOB', 1], ['dialogue', lines(r)], ['action', words(3)]]);
for (const size of ['a4', 'letter'] as const)
  for (const [name, l, r] of [['the left column longer', 62, 5], ['the right column longer', 4, 62], ['both long', 70, 130]] as const)
    for (const split of [false, true])
      for (const locked of [false, true]) {
        const blocks = pair(l, r);
        const p = project(blocks, size, split ? { pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true } } : {});
        const plain = pagesOf(p, blocks);
        if (locked) p.pageLock = lockPages(blocks, plain);
        eq(`${name}, ${size}, the rule ${split ? 'on' : 'off'}${locked ? ', locked' : ''}: the PDF has every word where the editor has it`, wrongWith(p), '');
        const on = pagesOf({ ...p, pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true } }, blocks);
        const pag = pagesOf(p, blocks);
        eq('… broken as with the rule on, the page labels too', [[...pag.splits], [...pag.breaks], pag.pageCount, pag.labels], [[...on.splits], [...on.breaks], on.pageCount, on.labels]);
        const text = scriptText({ meta: emptyMeta(), blocks, size, rules: pageRules(p), labels: new Map(), lock: p.pageLock }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
        eq('… the plain text has every word once', wordsOf(text).sort(), blocks.flatMap((b) => wordsOf(b.text)).sort());
      }
{
  const LPP = linesPerPage('letter');
  const at = (k: number) => {
    const p = project(bl([['action', 'x'], ['character', 'ANNA'], ['dialogue', lines(k - 1)], ['character', 'BOB', 1], ['dialogue', 'Ne.']]), 'letter');
    const pag = pagesOf(p, p.blocks);
    return [pag.splits.size, pag.breaks.get(1)?.page ?? 0, wrongWith(p)];
  };
  eq('a pair exactly as tall as a page is kept whole, on the next page', at(LPP), [0, 2, '']);
  eq('one line taller: broken, from the page it is on', at(LPP + 1), [1, 0, '']);
  // Fits on a page, not under the heading on top of it.
  const p = project(bl([['scene', 'INT. BYT - DEN'], ['character', 'ANNA'], ['dialogue', lines(LPP - 1)], ['character', 'BOB', 1], ['dialogue', 'Ne.']]), 'letter');
  eq('a pair that fits on a page but not under the heading: whole on the next one', [pagesOf(p, p.blocks).splits.size, pagesOf(p, p.blocks).breaks.get(1)?.page, wrongWith(p)], [0, 2, '']);
  // No place to break: only a parenthetical in the column.
  const q = project(bl([['character', 'ANNA'], ['parenthetical', `(${words(200)})`], ['character', 'BOB', 1], ['dialogue', lines(3)]]), 'letter');
  eq('a column with no place to break breaks between lines', wrongWith(q), '');
}

// ---- other elements taller than a page
for (const [name, rows] of [
  ['a parenthetical', () => [['character', 'ANNA'], ['parenthetical', `(${words(300)})`], ['dialogue', words(4)]]],
  ['a speech of parentheticals only', () => [['scene', 'INT. A'], ['character', 'ANNA'], ...Array.from({ length: 70 }, () => ['parenthetical', words(1)] as Row)]],
  ['a scene heading', () => [['action', 'x'], ['scene', words(500)], ['action', words(4)]]],
  ['a transition', () => [['action', 'x'], ['transition', words(500)], ['action', words(4)]]],
  ['a cue', () => [['action', 'x'], ['character', words(400)], ['dialogue', words(90)], ['action', words(4)]]],
  ['a cue of nearly a page', () => [['action', 'x'], ['character', lines(52)], ['dialogue', words(90)]]],
  ['a cue as long as a page', () => [['character', lines(54)], ['dialogue', words(300)]]],
  ['a cue in a pair', () => [['action', 'x'], ['character', words(300)], ['dialogue', words(90)], ['character', words(3), 1], ['dialogue', words(300)]]],
  ['both cues in a pair', () => [['character', words(300)], ['character', words(200), 1], ['dialogue', words(300)]]],
  ['a caption under a picture', () => [['image', words(150)], ['action', words(100)], ['action', words(100)]]],
  ['a caption', () => [['action', words(3)], ['image', words(900)], ['action', words(4)]]],
  ['a short text under a heading of nearly a page', () => [['scene', lines(53)], ['action', lines(3)]]],
  ['a paragraph', () => [['action', words(900)]]],
  ['a word', () => [['action', 'x'], ['shot', 'a'.repeat(60 * 70)], ['action', words(4)]]],
] as [string, () => Row[]][])
  for (const size of ['a4', 'letter'] as const) {
    const p = project(bl(rows()), size);
    eq(`${name} taller than a page (${size}): nothing is lost, no page is overfull`, wrongWith(p), '');
    const free = pagesOf(p, p.blocks);
    p.pageLock = lockPages(p.blocks, free);
    const locked = pagesOf(p, p.blocks);
    eq('… with locked pages', wrongWith(p), '');
    eq('… locking changes no page', shape(locked), shape(free));
  }
{
  const p = project(bl([['character', words(400)], ['dialogue', words(900)]]), 'letter');
  const cues = print(p).flatMap((x) => [...x.querySelectorAll('.pcontd')].map((e) => e.textContent ?? ''));
  eq('a cue too long to be repeated: one line of it', [cues.length > 0, cues.every((c) => textLines(c, lineWidth('character')) === 1 && c.endsWith("… (CONT'D)"))], [true, true]);
  // A heading broken over pages has its number once.
  const s = project(bl([['scene', words(500)]]), 'letter');
  printProject(s, { ...DEFAULT_PRINT, titlePage: false, sceneNumbers: true }, { labels: new Map([[s.blocks[0].id, '7']]), scenes: [], blockOrder: new Map() });
  eq('a heading over two pages: its number once', [printRoot.querySelectorAll('.print-page').length > 1, printRoot.querySelectorAll('.psn-l').length], [true, 1]);
  const pic = project(bl([['image', words(900)]]), 'letter');
  eq('a caption over more pages: the picture once', print(pic).reduce((k, x) => k + x.querySelectorAll('.pimg').length, 0), 1);
  const t = scriptText({ meta: emptyMeta(), blocks: pic.blocks, size: 'letter', labels: new Map() }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
  eq('… in the plain text too, every word once', [t.split('[Obrázek]').length - 1, wordsOf(t).length], [1, 900]);
  const tiny = paginateLines(bl([['action', lines(3)], ['action', 'x']]), 2);
  eq('three lines on pages of two', [tiny.pageCount, [...tiny.splits.keys()], tiny.lastUsed], [3, [0], 1]);
}

// ---- any script: scripts made at random, also on pages of a few lines (never an endless loop)
{
  let s = 7;
  const rnd = (k: number) => Math.floor(((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * k);
  const TYPES: ElementType[] = ['scene', 'action', 'action', 'character', 'character', 'character', 'parenthetical', 'dialogue', 'dialogue', 'transition', 'shot', 'general', 'act', 'image'];
  const script = (tall: number): Block[] =>
    Array.from({ length: 40 }, () => {
      const type = TYPES[rnd(TYPES.length)];
      const text = rnd(tall) === 0 ? (rnd(2) ? words(100 + rnd(500)) : lines(30 + rnd(60))) : rnd(9) === 0 ? '' : words(1 + rnd(40));
      return { id: `t${++n}`, type, text, ...(type === 'character' && rnd(2) ? { dual: 1 as const } : {}) };
    });
  const bad: string[] = [];
  for (let k = 0; k < 60; k++) {
    const p = project(script(6), k % 2 ? 'a4' : 'letter', k % 3 ? {} : { pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true } });
    const x = wrongWith(p);
    if (x) bad.push(`${k}: ${x}`);
    const free = pagesOf(p, p.blocks);
    if (JSON.stringify(shape(pagesOf({ ...p, pageLock: lockPages(p.blocks, free) }, p.blocks))) !== JSON.stringify(shape(free))) bad.push(`${k}: locking changes the pages ${JSON.stringify(shape(pagesOf({ ...p, pageLock: lockPages(p.blocks, free) }, p.blocks)))} ${JSON.stringify(shape(free))}`);
  }
  eq('60 random scripts with tall elements: printed whole, no page overfull', bad, []);
  let done = 0;
  for (let k = 0; k < 60; k++) if (paginateLines(script(8), 1 + (k % 12)).pageCount > 0) done++;
  eq('pages of 1 to 12 lines end too', done, 60);
}

// ---- footnotes
{
  const fn = (s0: number, id: string, text: string) => ({ s: s0, e: s0 + 1, k: 'footnote' as const, n: { id, text } });
  const make = (blocks: Block[], marks: [number, string][]) => {
    const by = new Map<string, ReturnType<typeof fn>[]>();
    marks.forEach(([i, text], k) => by.set(blocks[i].id, [...(by.get(blocks[i].id) ?? []), fn(k, `f${k}`, text)]));
    return project(blocks, 'letter', { textMarks: flatMarks(by, blocks) });
  };
  const notesOn = (page: HTMLElement) => [...page.querySelectorAll('.pfoot-note')].map((x) => x.textContent ?? '');
  const footLines = (page: HTMLElement) => (page.querySelector('.pfoot.low') ? [] : notesOn(page)).reduce((k, t) => k + 1 + textLines(`xxx ${t.replace(/^(\d+|→)/, '')}`, 60), 0);
  const fits = (pages: HTMLElement[]) => pages.every((x) => pageLines(x) + footLines(x) <= 54);
  const usual = print(make(bl([['action', 'Petr sedí.'], ['action', 'Jana.']]), [[0, 'Krátká.'], [0, 'Druhá.']]));
  eq('footnotes that fit: on their page, nothing after the script', [notesOn(usual[0]), printRoot.querySelectorAll('.print-fnotes').length], [['1Krátká.', '2Druhá.'], 0]);
  // A footnote has at most 1 000 characters (17 lines): five of them on one element are more than a page.
  const long = Array.from({ length: 5 }, () => words(100));
  for (const [name, rows] of [
    ['an action', [['action', 'Petr sedí.'], ['action', words(3)]]],
    ['a dialogue', [['character', 'ANNA'], ['dialogue', 'Petr sedí.'], ['dialogue', words(3)]]],
    ['a dialogue before a long one', [['character', 'ANNA'], ['dialogue', 'Petr sedí.'], ['dialogue', lines(60)], ['action', words(3)]]],
    ['a parenthetical', [['parenthetical', 'Petr sedí.'], ['dialogue', words(3)]]],
    ['a pair', [['character', 'ANNA'], ['dialogue', lines(9)], ['character', 'BOB', 1], ['dialogue', lines(9)]]],
    ['a pair taller than a page', [['character', 'ANNA'], ['dialogue', lines(20)], ['character', 'BOB', 1], ['dialogue', lines(70)], ['action', words(3)]]],
  ] as [string, Row[]][]) {
    const at = name === 'an action' || name === 'a parenthetical' ? 0 : 1;
    const p = make(bl(rows), [...long.map((t) => [at, t] as [number, string]), [rows.length - 1, 'Krátká.']]);
    if (name === 'a dialogue') eq('the speech with them goes on with its cue repeated', pagesOf(p, p.blocks).splits.get(2)?.map((s) => s.contd), ["ANNA (CONT'D)"]);
    const pages = print(p);
    const drawn = pages.flatMap(notesOn);
    const after = [...printRoot.querySelectorAll('.print-fnotes .pn-item')].map((x) => [Number(/čarou (\d+)/.exec(x.textContent!)![1]), x.querySelector('.pn-text')!.textContent!] as const);
    eq(`footnotes longer than a page in ${name}: each whole on its page or after the script`, long.map((t, k) => Number(drawn.includes(`${k + 1}${t}`)) + Number(after.some(([no, x]) => no === k + 1 && x === t))), [1, 1, 1, 1, 1]);
    eq('… the page says which are after the script', drawn.filter((x) => x.startsWith('→')), [`→Celé znění na konci: ${after.map(([no]) => no).join(', ')}`]);
    eq('… some of each, the short one on its page', [drawn.length > 2, after.length > 0, drawn.includes('6Krátká.')], [true, true, true]);
    const text = scriptText({ meta: emptyMeta(), blocks: p.blocks, size: 'letter', rules: pageRules(p), labels: new Map(), marks: groupMarks(p.textMarks) }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
    eq('… the plain text says the same', [wordsOf(text).length, text.includes(`Celé znění na konci: ${after.map(([no]) => no).join(', ')}`), text.includes(`celé znění (${after.length})`)], [p.blocks.flatMap((b) => wordsOf(b.text)).length + 500, true, true]);
    eq('… the text all there, no page overfull', [printedWords(pages).length, fits(pages)], [p.blocks.flatMap((b) => wordsOf(b.text)).length, true]);
  }
  // An element taller than a page: its notes are on the page of their mark, or after the script – never over the text.
  const tall = make(bl([['action', words(900)], ['action', words(3)]]), [[0, 'První poznámka.']]);
  const pages = print(tall);
  eq('a footnote on a page full of text: after the script', [fits(pages), printRoot.querySelector('.print-fnotes .pn-text')?.textContent, printRoot.querySelector('.print-fnotes .pn-head')?.textContent], [true, 'První poznámka.', 'Poznámka pod čarou 1 · strana 1']);
  eq('… the page says so in its margin', pages.map((x) => x.querySelector('.pfoot.low')?.textContent ?? ''), ['→Celé znění na konci: 1', '', '']);
  const free = pagesOf(tall, tall.blocks);
  eq('… locking its pages changes none', shape(pagesOf({ ...tall, pageLock: lockPages(tall.blocks, free) }, tall.blocks)), shape(free));
  // The mark on the second page of the element: the plain text has its footnote there, as the PDF.
  const later = make(bl([['action', words(500)]]), []);
  const end = later.blocks[0].text.length - 1;
  later.textMarks = flatMarks(new Map([[later.blocks[0].id, [fn(end, 'z', 'U konce.')]]]), later.blocks);
  const t = scriptText({ meta: emptyMeta(), blocks: later.blocks, size: 'letter', rules: pageRules(later), labels: new Map(), marks: groupMarks(later.textMarks) }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
  eq('a footnote at the end of a long element: on that page, in the PDF and in the text', [print(later).map((x) => notesOn(x).length), t.indexOf('U konce.') > t.indexOf(' 2.'), t.includes('celé znění')], [[0, 1], true, false]);
  // Long footnotes alone never break what fits on a page.
  const twoLong: [number, string][] = [[1, long[0]], [1, long[1]]];
  const pair = make(bl([['character', 'ANNA'], ['dialogue', lines(19)], ['character', 'BOB', 1], ['dialogue', lines(3)]]), twoLong);
  eq('a pair that fits on a page with footnotes that do not: whole', [pagesOf(pair, pair.blocks).pageCount, pagesOf(pair, pair.blocks).splits.size, fits(print(pair))], [1, 0, true]);
  const cut: string[] = [];
  const SCENE: Row = ['scene', 'INT. BYT - DEN'];
  // (Of a speech up to a page of them with their element: a longer one may break as any other.)
  for (const [name, rows, at, most] of [
    ['a speech', [['character', 'ANNA'], ['dialogue', lines(10)]], 1, 40],
    ['a speech under a heading', [SCENE, ['character', 'ANNA'], ['dialogue', lines(10)]], 2, 40],
    ['a pair under a heading', [SCENE, ['character', 'ANNA'], ['dialogue', lines(12)], ['character', 'BOB', 1], ['dialogue', lines(3)]], 2, 100],
  ] as [string, Row[], number, number][])
    for (let n = 5; n <= most; n += 5) {
      const p = make(bl(rows), [...twoLong.map(([, t]) => [at, t] as [number, string]), [at, words(n)]]);
      if (pagesOf(p, p.blocks).pageCount !== 1 || pagesOf(p, p.blocks).splits.size || !fits(print(p))) cut.push(`${name} ${n}`);
    }
  eq('what fits on a page with footnotes of any length: whole, under a heading too', cut, []);
  const onCue = [12, 70].map((n) => {
    const p = make(bl([SCENE, ['character', 'ANNA'], ['dialogue', lines(n)]]), long.slice(0, 4).map((t) => [1, t]));
    return [pagesOf(p, p.blocks).pageCount, fits(print(p)), pagesOf(p, p.blocks).splits.has(1)];
  });
  eq('footnotes longer than a page on a cue: its speech whole, or broken with some of it under the cue', onCue, [[1, true, false], [3, true, false]]);
  // Between two elements of a speech there is a place to break: it stays.
  const parts = (notes: number, more = 0) => {
    const p = make(bl([['character', 'ANNA'], ['dialogue', lines(3)], ['parenthetical', words(1)], ['dialogue', lines(10)]]), [...long.slice(0, notes), ...(more ? [words(more)] : [])].map((t) => [3, t]));
    return [pagesOf(p, p.blocks).pageCount, fits(print(p))];
  };
  const some = Array.from({ length: 12 }, (_, k) => parts(2, 5 + 5 * k));
  eq('a speech of more elements breaks between them for footnotes that fit on a page', [some.some(([n]) => n === 2), some.every(([, ok]) => ok)], [true, true]);
  eq('… and nothing is printed over the footnotes longer than a page', [parts(3)[1], parts(5)[1]], [true, true]);
  // The place in the middle of a dialogue stays too, with a footnote that makes it taller than a page.
  const said = make(bl([['action', lines(20)], ['character', 'ANNA'], ['dialogue', Array.from({ length: 40 }, () => 'Petr jde domů a tam čeká.').join('\n')]]), [[2, words(100)]]);
  eq('a dialogue taller than a page with its footnote breaks at a sentence on the page it starts on', [pagesOf(said, said.blocks).blockPage[1], pagesOf(said, said.blocks).splits.has(2)], [1, true]);
  // A short speech end with long footnotes: the pages are the same when locked.
  const tail = make(bl([['action', lines(45)], ['character', 'ANNA'], ['dialogue', lines(5)], ['dialogue', words(3)], ['action', lines(2)]]), long.slice(0, 4).map((t) => [3, t]));
  const open = pagesOf(tail, tail.blocks);
  eq('… and a speech broken before such footnotes: locking changes no page', shape(pagesOf({ ...tail, pageLock: lockPages(tail.blocks, open) }, tail.blocks)), shape(open));
  // Two elements with footnotes and no place to break share the room.
  const share = make(bl([['character', 'ANNA'], ['parenthetical', words(1)], ['dialogue', words(3)]]), [[1, long[0]], [2, long[1]], [2, long[2]]]);
  eq('… of two elements with no place between them: whole, they share the room', [pagesOf(share, share.blocks).pageCount, fits(print(share))], [1, true]);
  // Footnotes on the cue too: what comes on the next page has the cue repeated without them over it.
  const both = make(bl([['character', 'ANNA'], ['dialogue', lines(3)], ['dialogue', words(3)], ['action', Array.from({ length: 17 }, () => 'u'.repeat(55)).join(' ')]]), [[0, long[0]], [2, long[1]], [2, long[2]]]);
  const apart = pagesOf(both, both.blocks);
  eq('… nor with footnotes on the cue as well', [apart.blockPage, shape(pagesOf({ ...both, pageLock: lockPages(both.blocks, apart) }, both.blocks))], [[1, 1, 2, 3], shape(apart)]);
  // After a heading as long as a page they have their room on the next one.
  const after = [52, 60].flatMap((n) =>
    [[], [['character', 'BOB', 1], ['dialogue', lines(3)]] as Row[]].map((right) => {
      const p = make(bl([['scene', lines(n)], ['character', 'ANNA'], ['dialogue', lines(70)], ...right, ['action', words(3)]]), [[1, 'Krátká.']]);
      const free = pagesOf(p, p.blocks);
      return JSON.stringify(shape(pagesOf({ ...p, pageLock: lockPages(p.blocks, free) }, p.blocks))) === JSON.stringify(shape(free)) && fits(print(p));
    }),
  );
  eq('… nor after a heading as long as a page', after, [true, true, true, true]);
  // Under a heading the cue's footnotes leave room for the speech too.
  const alone: number[] = [];
  for (let n = 5; n <= 100; n += 5) {
    const p = make(bl([SCENE, ['character', 'ANNA'], ['dialogue', lines(70)]]), [...twoLong.map(([, t]) => [1, t] as [number, string]), [1, words(n)]]);
    if (pagesOf(p, p.blocks).blockPage[1] !== 1 || !fits(print(p))) alone.push(n);
  }
  eq('footnotes of any length on a cue never leave the heading above it alone', alone, []);
  // A tall pair with the rule on: a place to break stays where it was.
  const shifted: number[] = [];
  let kept = 0;
  for (let n = 5; n <= 100; n++) {
    const p = make(bl([['character', 'DLOUHÉ JMÉNO PRVNÍ POSTAVY'], ['dialogue', lines(2)], ['character', 'BOB', 1], ['dialogue', lines(60)]]), [...twoLong.map(([, t]) => [0, t] as [number, string]), [0, words(n)]]);
    const q = { ...p, pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true as const } };
    const reserve = [...pageRules(q).notes!.values()].reduce((a, b) => a + b, 0);
    if (reserve > 50) continue;
    const s = pagesOf(q, q.blocks).splits.get(3)?.[0];
    if (reserve === 50) kept++;
    if (!s || textLines(q.blocks[3].text.slice(0, s.offset).trimEnd(), dualWidth('dialogue')) !== 54 - 1 - reserve - 1) shifted.push(n);
  }
  eq('a tall pair with footnotes and a place to break: as before', [kept > 0, shifted], [true, []]);
  // With „Dělit“ on, a pair with footnotes that has a place to break is broken there as before.
  const right = make(bl([['character', 'ANNA'], ['dialogue', lines(19)], ['character', 'BOB', 1], ['dialogue', lines(3)]]), twoLong.map(([, t]) => [3, t]));
  const on = { ...right, pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true as const } };
  eq('… with the rule on a pair with footnotes breaks as before', [pagesOf(on, on.blocks).pageCount, fits(print(on))], [2, true]);
  // Cues of one and two lines: the first page of both columns is as tall.
  const uneven = make(bl([['character', 'ANNA'], ['dialogue', lines(70)], ['character', 'DLOUHÉ JMÉNO DRUHÉ POSTAVY', 1], ['dialogue', lines(70)]]), long.map((t) => [1, t]));
  const first = (c: number) => {
    const s = pagesOf(uneven, uneven.blocks).splits.get(c + 1)![0];
    return textLines(uneven.blocks[c].text, dualWidth('character')) + textLines(uneven.blocks[c + 1].text.slice(0, s.offset), dualWidth('dialogue')) + s.pad;
  };
  eq('… the first pages of a broken pair with footnotes are as tall in both columns', first(0), first(2));
  // A left cue of more lines than the right one: still two lines of both speeches on that page.
  const wide = make(bl([['character', words(16)], ['dialogue', lines(70)], ['character', 'BOB', 1], ['dialogue', lines(70)]]), long.map((t) => [1, t]));
  const top = [1, 3].map((i) => textLines(wide.blocks[i].text.slice(0, pagesOf(wide, wide.blocks).splits.get(i)![0].offset), dualWidth('dialogue')) >= 2);
  eq('… two lines of each speech at least, under a cue of more lines too', [textLines(wide.blocks[0].text, dualWidth('character')) > 3, ...top], [true, true, true]);
  // Room for a note, but not for the line about the other one: both after the script.
  const few = fitFootnotes([{ n: 1, text: 'Krátká.' }, { n: 2, text: words(40) }], 2);
  eq('the line about the notes left out counts too', [few.left.length, few.out.map((f) => f.n), few.low], [0, [1, 2], false]);
  // Equally long ones (#781): the first ones stay at the bottom, the last ones go after the script.
  const alike = Array.from({ length: 5 }, (_, i) => ({ n: i + 1, text: `Poznámka ${i + 1}.` }));
  const each = footnoteLines('Poznámka 1.');
  const fitted = (room: number, list = alike) => {
    const f = fitFootnotes(list, room);
    return [f.left.map((x) => x.n), f.out.map((x) => x.n), f.say];
  };
  eq('five equally long footnotes, room for three and the line: 1–3 stay', fitted(4 * each), [[1, 2, 3], [4, 5], 'Celé znění na konci: 4, 5']);
  eq('… all fit: nothing changes', fitted(5 * each), [[1, 2, 3, 4, 5], [], '']);
  eq('… a longer one goes before them', fitted(4 * each, alike.map((f) => (f.n === 2 ? { n: 2, text: words(40) } : f))), [[1, 3, 4], [2, 5], 'Celé znění na konci: 2, 5']);
  // Many of them: the line about them wraps in the plain text.
  const many = make(bl([['action', words(3)]]), Array.from({ length: 60 }, () => [0, words(30)] as [number, string]));
  const plain = scriptText({ meta: emptyMeta(), blocks: many.blocks, size: 'letter', rules: pageRules(many), labels: new Map(), marks: groupMarks(many.textMarks) }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
  eq('the plain text wraps a long list of the notes left out', [plain.includes('Celé znění na konci:'), Math.max(...plain.split(/\r?\n/).map((l) => l.length)) <= 60], [true, true]);
  // A page that starts at the first break inside a long word keeps its start when locked.
  const moved: string[] = [];
  for (const [type, long] of [['action', 150], ['dialogue', 150], ['dialogue', 50]] as const)
    for (let n = 40; n <= 54; n++) {
      const p = project(bl([['action', lines(n)], ...(type === 'dialogue' ? [['character', 'ANNA'] as Row] : []), [type, `Podívej se na ${'u'.repeat(long)} ${words(700)}`]]), 'letter', { pageLayout: { top: 1, bottom: 1, lpi: 6, breakAnywhere: true } });
      const own = pagesOf(p, p.blocks);
      if (JSON.stringify(shape(own)) !== JSON.stringify(shape(pagesOf({ ...p, pageLock: lockPages(p.blocks, own) }, p.blocks)))) moved.push(`${type} ${long} ${n}`);
    }
  // (An emoji is never cut in two: the lines of such a word are a character shorter.)
  const smile = project(bl([['action', lines(49)], ['character', 'ANNA'], ['dialogue', `Ano.\n${'😀'.repeat(400)} ${words(300)}`]]), 'letter', { pageLayout: { top: 1, bottom: 1, lpi: 6, breakAnywhere: true } });
  const loose = pagesOf(smile, smile.blocks);
  if (JSON.stringify(shape(loose)) !== JSON.stringify(shape(pagesOf({ ...smile, pageLock: lockPages(smile.blocks, loose) }, smile.blocks)))) moved.push('emoji');
  eq('locked pages that start inside a long word: the same', moved, []);
  // The editor draws no footnotes: the columns are as tall as their text.
  const two = make(bl([['character', 'ANNA'], ['dialogue', lines(3)], ['character', 'BOB', 1], ['dialogue', lines(2)]]), [[1, 'Pozn.']]);
  eq('a pair with a footnote: the columns are as tall as drawn', pagesOf(two, two.blocks).duals?.[0].cols.map((c) => c.lines), [4, 3]);
}

// ---- the title page
{
  const meta = (x: Record<string, string>) => ({ ...emptyMeta(), ...x });
  const usual = titlePageEls(meta({ title: 'Drak', credit: 'Napsala', author: 'Jana', contact: 'a\nb', draftDate: '1. 1. 2026' }), 'a4');
  eq('a title page that fits: as before', [usual.length, !!usual[0].querySelector('.tp-center'), !!usual[0].querySelector('.tp-lines')], [1, true, false]);
  for (const size of ['a4', 'letter'] as const) {
    const m = meta({ title: words(4), source: lines(20), contact: lines(60), contactR: lines(30), draftDate: words(2) });
    const sheets = titlePageEls(m, size);
    eq(`a title page of 112 lines (${size}): every word once, over more sheets`, [sheets.length, sheets.flatMap((x) => wordsOf(x.textContent ?? '')).sort()], [3, wordsOf(Object.values(m).join(' ')).sort()]);
    eq('… no sheet overfull', sheets.every((x) => x.querySelectorAll('.tp-line').length <= linesPerPage(size)), true);
  }
}

// ---- a report's row taller than its page (the heights a browser would measure)
{
  const page = (content: number) => {
    const p = document.createElement('section');
    p.className = 'sr-page';
    p.style.height = '297mm';
    p.innerHTML = '<div class="sr-body"></div><footer><span class="sr-pageno"></span></footer>';
    const size = (el: Element, client: number, scroll: () => number) => {
      Object.defineProperty(el, 'clientHeight', { get: () => client });
      Object.defineProperty(el, 'scrollHeight', { get: scroll });
    };
    size(p, 1000, () => (p.style.height === 'auto' ? Math.max(1000, content) : 1000));
    size(p.querySelector('.sr-body')!, 900, () => Math.max(900, content));
    document.body.append(p);
    return p;
  };
  const pages = [page(500), page(2500), page(500)];
  finishPages(pages);
  eq('only the page with a tall row goes on over the next sheets', pages.map((p) => [p.classList.contains('sr-tall'), p.style.height]), [[false, '297mm'], [true, 'auto'], [false, '297mm']]);
  eq('… and the numbers count them', pages.map((p) => p.querySelector('.sr-pageno')!.textContent), ['Strana 1 z 5', 'Strana 2–4 z 5', 'Strana 5 z 5']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
