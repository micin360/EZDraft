// Dual dialogue in the real ScriptEditor and the printed script (#350, D-170): „Udělat / Zrušit dvojitý“ at the
// caret and over a selection as one step of Zpět / Znovu, the columns in the flat list of elements (data-dual,
// the right cue moved up by the left column, the element after the pair down), a page break inside a column,
// a cue changed to another type loses the mark, copy → paste keeps a pair, and the printed pair is a row of two
// columns on one page – or broken per column with (MORE) / (CONT'D).
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { paginateLines, paginate } = await import('../src/paginate');
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
const { dualLabel } = await import('../src/dualview');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const root = document.createElement('div');
root.contentEditable = 'true';
root.className = 'script';
document.body.append(root);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const el = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const marks = () => ed.getBlocks().map((b) => b.dual ?? 0);
function caret(id: string, offset: number) {
  const first = el(id).firstChild;
  const node = first && first.nodeType === 3 ? first : el(id);
  const r = document.createRange();
  r.setStart(node, offset);
  r.collapse(true);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
}
function select(a: string, b: string, end: number) {
  const r = document.createRange();
  r.setStart(el(a).firstChild!, 0);
  r.setEnd(el(b).firstChild!, end);
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(r);
}
const start: Block[] = [
  { id: 's', type: 'scene', text: 'INT. BYT - DEN' },
  { id: 'c1', type: 'character', text: 'ANNA' },
  { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
  { id: 'c2', type: 'character', text: 'BOB' },
  { id: 'p2', type: 'parenthetical', text: '(tiše)' },
  { id: 'd2', type: 'dialogue', text: 'Čau.\nJak je?' },
  { id: 'a', type: 'action', text: 'Odejdou.' },
];
ed.load(start);
await settle();

// ---- make / break as steps of Zpět / Znovu
caret('d2', 2);
eq('caret in the second speech: „make“', ed.dualAction(), 'make');
eq('Udělat dvojitý: the mark on the second cue', [ed.toggleDual(), marks()], [true, [0, 0, 0, 1, 0, 0, 0]]);
caret('d1', 1);
eq('now in either column: „break“', ed.dualAction(), 'break');
ed.undo();
eq('Zpět: no mark', marks(), [0, 0, 0, 0, 0, 0, 0]);
ed.redo();
eq('Znovu: the mark again', marks(), [0, 0, 0, 1, 0, 0, 0]);
caret('c1', 0);
ed.toggleDual();
eq('Zrušit dvojitý', marks(), [0, 0, 0, 0, 0, 0, 0]);
ed.undo();
eq('… Zpět gives the pair back', marks(), [0, 0, 0, 1, 0, 0, 0]);
ed.toggleDual();
select('d1', 'p2', 3);
eq('a selection over both speeches: „make“', [ed.dualAction(), ed.toggleDual(), marks()], ['make', true, [0, 0, 0, 1, 0, 0, 0]]);
caret('a', 1);
eq('in action: nothing, nothing changes', [ed.dualAction(), ed.toggleDual(), marks()], [null, false, [0, 0, 0, 1, 0, 0, 0]]);
eq('the button says why (tooltip with the shortcut)', [dualLabel('make').title.includes('Ctrl+Shift+D'), dualLabel(null).title.includes('repliky')], [true, true]);

// ---- the columns in the editor
{
  const pag = paginateLines(ed.getBlocks(), 54);
  ed.applyPagination(pag);
  eq('the columns of the elements', ['s', 'c1', 'd1', 'c2', 'p2', 'd2', 'a'].map((id) => el(id).dataset.dual ?? ''), ['', 'l', 'l', 'r', 'r', 'r', '']);
  eq('the right cue moves up by the left column (2 lines)', el('c2').style.getPropertyValue('--dual-up'), 'calc(-1 * ((var(--line) * 2 + (var(--mb) + var(--gap) + var(--mt)) * 0)))');
  eq('… the element after it: the left column is not taller', [el('a').dataset.dualAfter, el('a').style.getPropertyValue('--dual-after')], ['', 'max(0px, ((var(--line) * 2 + (var(--mb) + var(--gap) + var(--mt)) * 0)) - ((var(--line) * 4 + (var(--mb) + var(--gap) + var(--mt)) * 0)))']);
  ed.applyPagination(paginateLines(ed.getBlocks().map((b) => ({ ...b, dual: undefined })), 54));
  eq('a pair gone: no column, no shift left behind', [el('c2').dataset.dual, el('c2').style.getPropertyValue('--dual-up'), el('a').dataset.dualAfter], [undefined, '', undefined]);
}

// ---- G4: a working note in a column takes room on screen the pages never count – measured into the shift;
// a pair at the end of the script: what the left column is taller goes to the rest of the last page
{
  const ed2Root = document.createElement('div');
  ed2Root.contentEditable = 'true';
  ed2Root.className = 'script';
  document.body.append(ed2Root);
  const ed2 = new ScriptEditor(ed2Root, { change: () => {}, caret: () => {} });
  ed2.load([
    { id: 'x1', type: 'character', text: 'ANNA' },
    { id: 'x2', type: 'dialogue', text: 'Ahoj.\nJak se máš?\nDobře.' },
    { id: 'xn', type: 'note', text: 'Zkrátit.' },
    { id: 'x3', type: 'character', text: 'BOB', dual: 1 },
    { id: 'x4', type: 'dialogue', text: 'Čau.' },
  ]);
  await settle();
  const e2 = (id: string) => ed2Root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  e2('xn').getBoundingClientRect = () => ({ height: 30, width: 0, top: 0, left: 0, right: 0, bottom: 30, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  ed2.applyPagination(paginateLines(ed2.getBlocks(), 54));
  const L = '(var(--line) * 4 + (var(--mb) + var(--gap) + var(--mt)) * 0)';
  const R = '(var(--line) * 2 + (var(--mb) + var(--gap) + var(--mt)) * 0)';
  eq('the note in the left column: in its column, the right cue up by it as well', [e2('xn').dataset.dual, e2('x3').style.getPropertyValue('--dual-up')], ['l', `calc(-1 * (${L} + 30px))`]);
  eq('a pair at the end: the left column taller → the rest of the last page', ed2Root.style.getPropertyValue('--tail').includes(`max(0px, (${L} + 30px) - (${R}))`), true);
  ed2Root.remove();
}

// ---- #715: an element that becomes a note is measured without what it had as an action – the shift after a pair,
// the page it started, the page break inside it
{
  const root3 = document.createElement('div');
  root3.contentEditable = 'true';
  root3.className = 'script';
  document.body.append(root3);
  const ed3 = new ScriptEditor(root3, { change: () => {}, caret: () => {} });
  const e3 = (id: string) => root3.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const at3 = (id: string) => getSelection()!.collapse(e3(id).firstChild!, 0);
  /** As the browser draws it: 30 px of text and what the marks add. */
  const drawn = (el: HTMLElement) => {
    el.getBoundingClientRect = () => ({ height: 30 + (el.dataset.dualAfter !== undefined ? 1000 : 0) + (el.dataset.break ? 2000 : 0) + (el.querySelector('.pg-split') ? 4000 : 0) }) as DOMRect;
  };
  const shift = (id: string, name: string) => e3(id).style.getPropertyValue(name);
  const L = '(var(--line) * 4 + (var(--mb) + var(--gap) + var(--mt)) * 0)';
  const R = '(var(--line) * 2 + (var(--mb) + var(--gap) + var(--mt)) * 0)';
  const draw = (lpp = 54) => ed3.applyPagination(paginateLines(ed3.getBlocks(), lpp));
  const speech = (n: number, text: string, dual = false): Block[] => [
    { id: `c${n}`, type: 'character', text: 'ANNA', ...(dual ? { dual: 1 as const } : {}) },
    { id: `d${n}`, type: 'dialogue', text },
  ];

  ed3.load([...speech(1, 'Ahoj.\nJak se máš?\nDobře.'), ...speech(2, 'Čau.', true), { id: 'n', type: 'action', text: 'Ticho.' }, { id: 'z', type: 'action', text: 'Odejdou.' }]);
  await settle();
  drawn(e3('n'));
  draw();
  eq('#715 (setup) the action after a pair is moved down', e3('n').dataset.dualAfter, '');
  at3('n');
  ed3.setTypeAtCaret('note');
  draw();
  eq('#715 an action after a pair becomes a note: in the right column, measured without the shift it had', [e3('n').dataset.dual, e3('n').dataset.dualAfter, shift('z', '--dual-after')], ['r', undefined, `max(0px, (${L}) - (${R} + 30px))`]);
  const first = root3.innerHTML;
  draw();
  eq('#715 … and drawn again it is the same', root3.innerHTML === first, true);

  // The action starts a page, or a page break is inside it: as a note it joins the speech before it.
  for (const [what, before, text] of [
    ['at a page\'s start', 8, 'Ticho.'],
    ['with a page break inside', 4, Array.from({ length: 12 }, (_, i) => `Řádek ${i + 1}.`).join('\n')],
  ] as const) for (const who of ['here', 'by a colleague'] as const) {
    ed3.load([{ id: 'x', type: 'action', text: Array(before).fill('X').join('\n') }, ...speech(1, 'Ahoj.'), { id: 'n', type: 'action', text }, ...speech(2, 'Čau.', true), { id: 'z', type: 'action', text: 'Odejdou.' }]);
    await settle();
    drawn(e3('n'));
    draw(12);
    eq(`#715 (setup) an action ${what}`, [!!e3('n').dataset.break, !!e3('n').querySelector('.pg-split')], what.startsWith('at') ? [true, false] : [false, true]);
    if (who === 'here') {
      at3('n');
      ed3.setTypeAtCaret('note');
    } else ed3.applyExternal(ed3.getBlocks().map((b) => (b.id === 'n' ? { ...b, type: 'note' } : b)), true, []);
    draw(12);
    eq(`#715 an action ${what} becomes (${who}) a note of the left column: measured without the page's marks`, [e3('n').dataset.dual, shift('c2', '--dual-up')], ['l', `calc(-1 * (${R} + 30px))`]);
  }
  // The name of the right column becomes a note (the next one is dual too): its shift up goes. Two notes count together.
  ed3.load([...speech(1, 'Ahoj.'), ...speech(2, 'Čau.', true), { id: 'n2', type: 'note', text: 'Pozn.' }, ...speech(3, 'Nazdar.', true)]);
  await settle();
  drawn(e3('n2'));
  draw();
  eq('#715 (setup) the name of the right column is moved up', e3('c2').dataset.dualUp, '');
  const c2 = e3('c2');
  c2.getBoundingClientRect = () => ({ height: 20 + (c2.dataset.dualUp !== undefined ? 1000 : 0) }) as DOMRect;
  at3('c2');
  ed3.setTypeAtCaret('note');
  draw();
  eq('#715 the name of the right column becomes a note: no shift, both notes measured', [c2.dataset.dualUp, shift('c3', '--dual-up').includes('+ 50px')], [undefined, true]);
  // An element that starts a page no more has no mark of it.
  const breaks = () => root3.querySelectorAll('[data-break]').length;
  ed3.load([{ id: 'x', type: 'action', text: Array(8).fill('X').join('\n') }, ...speech(1, 'Ahoj.'), { id: 'n', type: 'action', text: 'Ticho.' }]);
  draw(12);
  const had = breaks();
  draw();
  eq('#715 a page longer: the page mark goes', [had, breaks()], [1, 0]);
  root3.remove();
}

// ---- #724: a note in a pair takes the same room at every zoom; not on screen it has none, it is measured once shown
{
  const wrap = document.createElement('div');
  const root4 = document.createElement('div');
  root4.contentEditable = 'true';
  root4.className = 'script';
  wrap.append(root4);
  document.body.append(wrap);
  const ed4 = new ScriptEditor(root4, { change: () => {}, caret: () => {} });
  const e4 = (id: string) => root4.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  let zoom = 1;
  let shown = true;
  let lines = 2;
  Object.defineProperty(root4, 'currentCSSZoom', { get: () => zoom });
  let measured = 0;
  const load = async (pair = true) => {
    ed4.load([
      { id: 'c1', type: 'character', text: 'ANNA' },
      { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
      { id: 'n', type: 'note', text: 'Pozn.' },
      { id: 'c2', type: 'character', text: 'PETR', ...(pair ? { dual: 1 as const } : {}) },
      { id: 'd2', type: 'dialogue', text: 'Čau.' },
    ]);
    await settle();
    e4('n').getBoundingClientRect = () => (measured++, { height: shown ? 16 * lines * zoom : 0 }) as DOMRect;
  };
  const draw = () => ed4.applyPagination(paginateLines(ed4.getBlocks(), 54));
  const room = () => /\+ ([\d.]+)px\)/.exec(e4('c2').style.getPropertyValue('--dual-up'))?.[1] ?? '0';
  await load();
  const rooms: string[] = [];
  for (zoom of [1, 1.5, 0.75, 2, 0.5, 1.1]) {
    draw();
    rooms.push(room());
  }
  eq('#724 the note in a pair takes the same room at every zoom', rooms, Array(6).fill('32'));
  zoom = 1.5;
  shown = false;
  draw();
  eq('#724 (setup) paged while the script is not on screen: no height', room(), '0');
  shown = true;
  ed4.measureNotes();
  eq('#724 on screen again: the note has its room, the last page its rest', [room(), root4.style.getPropertyValue('--tail').includes('32px')], ['32', true]);
  lines = 3;
  ed4.measureNotes();
  eq('#724 it wraps elsewhere (another zoom, the fonts came): measured again', room(), '48');
  // The script changed since it was paged: the next refresh pages it, these pages are of another script.
  root4.prepend(Object.assign(document.createElement('div'), { className: 'el', textContent: 'Nový' }));
  measured = 0;
  ed4.measureNotes();
  eq('#724 another paragraph since: nothing is drawn by the old pages', [measured, room()], [0, '48']);
  await load(false);
  draw();
  measured = 0;
  ed4.measureNotes();
  eq('#724 no note in a pair: nothing is measured', measured, 0);
  wrap.remove();
}

// ---- a page break inside a column (splitDual): the mark there, the twin without the page number
{
  const L = Array.from({ length: 6 }, (_, i) => `L${i + 1}`).join('\n');
  const R = Array.from({ length: 7 }, (_, i) => `R${i + 1}`).join('\n');
  ed.load([
    { id: 'x', type: 'shot', text: 'X1\nX2\nX3' },
    { id: 'l', type: 'character', text: 'LEFT' },
    { id: 'ld', type: 'dialogue', text: L },
    { id: 'r', type: 'character', text: 'RIGHT', dual: 1 },
    { id: 'rd', type: 'dialogue', text: R },
  ]);
  await settle();
  ed.applyPagination(paginateLines(ed.getBlocks(), 10, undefined, { width: 60, anywhere: false, splitDual: true }));
  const m = (id: string) => el(id).querySelector<HTMLElement>('.pg-split');
  eq('both columns have their page break mark', [!!m('ld'), !!m('rd')], [true, true]);
  eq('… the right one is the twin (one page number)', [m('ld')!.classList.contains('twin'), m('rd')!.classList.contains('twin')], [false, true]);
  eq('… the text of the element is unchanged', ed.getBlocks()[2].text, L);
}

// ---- a cue changed to another type loses the mark; copy → paste keeps a pair
{
  ed.load(start.map((b) => (b.id === 'c2' ? { ...b, dual: 1 as const } : b)));
  await settle();
  select('c1', 'd2', 4);
  const data = new Map<string, string>();
  const clip = { setData: (t: string, v: string) => data.set(t, v), getData: (t: string) => data.get(t) ?? '' };
  const copy = new Event('copy', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  copy.clipboardData = clip;
  root.dispatchEvent(copy);
  eq('copied as Fountain with „^“', (data.get('text/plain') ?? '').includes('BOB ^'), true);
  ed.load([{ id: 'z', type: 'action', text: '' }]);
  await settle();
  caret('z', 0);
  const paste = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown };
  paste.clipboardData = clip;
  root.dispatchEvent(paste);
  eq('pasted back: still a pair', ed.getBlocks().map((b) => [b.type, b.dual ?? 0]), [['character', 0], ['dialogue', 0], ['character', 1], ['parenthetical', 0], ['dialogue', 0]]);
  const cue = ed.getBlocks()[2].id;
  ed.focusBlock(cue);
  ed.setTypeAtCaret('action');
  eq('a cue made action: no mark', ed.getBlocks().map((b) => b.dual ?? 0), [0, 0, 0, 0, 0]);
  ed.setTypeAtCaret('character');
  eq('… made a cue again: still none (never comes back by itself)', ed.getBlocks()[2].dual ?? 0, 0);
  ed.undo();
  ed.undo();
  eq('… Zpět twice: the pair again', ed.getBlocks()[2].dual ?? 0, 1);
}

// ---- G4: an empty cue changed by Enter loses its mark too
{
  ed.load([
    { id: 'c1', type: 'character', text: 'ANNA' },
    { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
    { id: 'c2', type: 'character', text: '', dual: 1 },
  ]);
  await settle();
  caret('c2', 0);
  root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
  eq('Enter in an empty cue: another type, no mark', [ed.getBlocks()[2].type !== 'character', ed.getBlocks()[2].dual ?? 0], [true, 0]);
  ed.focusBlock('c2');
  ed.setTypeAtCaret('character');
  eq('… a cue again: no pair comes back by itself', ed.getBlocks()[2].dual ?? 0, 0);
}

// ---- print
{
  (window as unknown as { print: () => void }).print = () => {};
  const pr = document.createElement('div');
  pr.id = 'print-root';
  document.body.append(pr);
  const ctxOf = (p: ReturnType<typeof newProject>) => {
    const scenes = getScenes(p.blocks);
    return { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };
  };
  const p = newProject(start.map((b) => (b.id === 'c2' ? { ...b, dual: 1 as const } : b)));
  printProject(p, { ...DEFAULT_PRINT, titlePage: false }, ctxOf(p));
  const row = pr.querySelector('.pdual');
  const cols = row ? [...row.querySelectorAll(':scope > .pcol')].map((c) => [...c.children].map((e) => (e as HTMLElement).dataset.dual + ':' + e.textContent)) : null;
  eq('printed: one row of two columns', cols, [['l:ANNA', 'l:Ahoj.'], ['r:BOB', 'r:(tiše)', 'r:Čau.\nJak je?']]);
  eq('… the text before and after outside it', [...pr.querySelectorAll('.print-body > .el')].map((e) => e.textContent), ['INT. BYT - DEN', 'Odejdou.']);
  eq('… pages as the editor counts them', pr.querySelectorAll('.print-page').length, paginate(p.blocks, p.pageSize).pageCount);
  // Broken per column: a long pair low on page 1 (22 shots = 43 lines), the rule on.
  const filler: Block[] = Array.from({ length: 22 }, (_, i) => ({ id: `f${i}`, type: 'shot', text: `X${i}` }));
  const long = (k: number, t: string) => Array.from({ length: k }, (_, i) => `${t}${i + 1}`).join('\n');
  const q = newProject([
    ...filler,
    { id: 'l', type: 'character', text: 'LEFT' },
    { id: 'ld', type: 'dialogue', text: long(12, 'L') },
    { id: 'r', type: 'character', text: 'RIGHT', dual: 1 },
    { id: 'rd', type: 'dialogue', text: long(12, 'R') },
  ]);
  q.pageSize = 'letter';
  q.pageLayout = { top: 1, bottom: 1, lpi: 6, splitDual: true };
  printProject(q, { ...DEFAULT_PRINT, titlePage: false }, ctxOf(q));
  const pages = [...pr.querySelectorAll('.print-page')];
  const colText = (pg: Element) => [...pg.querySelectorAll('.pdual > .pcol')].map((c) => c.textContent ?? '');
  eq('split: two pages, a row on each', [pages.length, pages.map((pg) => pg.querySelectorAll('.pdual').length)], [2, [1, 1]]);
  eq('… (MORE) under each column on page 1', colText(pages[0]).map((t) => t.endsWith('(MORE)')), [true, true]);
  eq("… each column's cue (CONT'D) on top of page 2", colText(pages[1]).map((t) => t.startsWith("LEFT (CONT'D)") || t.startsWith("RIGHT (CONT'D)")), [true, true]);
  eq('… no line lost', ['L1\n', 'L8', 'L9', 'L12', 'R1\n', 'R8', 'R9', 'R12'].every((w) => pr.textContent!.includes(w)), true);
  q.pageLayout = undefined;
  printProject(q, { ...DEFAULT_PRINT, titlePage: false }, ctxOf(q));
  const kept = [...pr.querySelectorAll('.print-page')];
  eq('kept whole (the default): the row only on page 2, no (MORE)', [kept.map((pg) => pg.querySelectorAll('.pdual').length), pr.textContent!.includes('(MORE)')], [[0, 1], false]);
}

await settle();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
