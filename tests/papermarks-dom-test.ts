// The marks beside the script (#724): they are in the box of the paper, so they move with it; drawn again when the
// inside of the paper changed without an edit – on screen again, „Jen piš dál“, the fonts, another zoom – once a frame.
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
let resized: () => void = () => {};
const watched: Element[] = [];
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  constructor(f: () => void) {
    resized = f;
  }
  observe(el: Element) {
    watched.push(el);
  }
  disconnect() {}
};
let frames: (() => void)[] = [];
(globalThis as { requestAnimationFrame: unknown }).requestAnimationFrame = (f: () => void) => frames.push(f);
const frame = () => {
  for (const f of frames.splice(0)) f();
};
const fonts = new EventTarget();
Object.defineProperty(document, 'fonts', { configurable: true, value: fonts });
const { paperMarks } = await import('../src/papermarks');
const { ScriptEditor } = await import('../src/editor');
const { Revisions } = await import('../src/revisions');
const { ScriptNotes } = await import('../src/scriptnotes');
const { newProject } = await import('../src/types');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// The page as index.html has it: the script and, beside it, the layers.
const page = new DOMParser().parseFromString(readProjectFile('index.html'), 'text/html');
const boxNow = page.querySelector('#paper-box');
eq('index.html: the script alone is in the box of the paper, that in the zoomed wrap', [boxNow?.children.length, boxNow?.firstElementChild?.id, boxNow?.parentElement?.id], [1, 'script', 'paper-wrap']);
const css = readProjectFile('src/styles/paper.css').replace(/\r\n/g, '\n');
const rule = /\n#paper-box \{([^}]*)\}/.exec(css)?.[1] ?? '';
eq('the box is as wide as the page, centred, and the layers are placed in it', ['position: relative', 'width: var(--page-w)', 'margin: 0 auto'].map((x) => rule.includes(x)), [true, true, true]);
const main = readProjectFile('src/main.ts').replace(/\r\n/g, '\n');
eq('app: every layer is put into the box, none into the wrap around it', [main.split("paperWrap: $('#paper-box')").length - 1, main.includes("paperWrap: $('#paper-wrap')")], [5, false]);
const drawn = /const paper = paperMarks\([^]*?\n\);/.exec(main)?.[0] ?? '';
eq('app: all of them are drawn again together, after the notes of the dual dialogue', ['editor.measureNotes()', 'scriptNotes.layout()', 'revisions.paintAsterisks()', 'citeMarks.refresh()', 'altsView.refresh()', 'cloud.layout()', 'bdMode.refresh()'].map((x, i, l) => drawn.includes(x) && drawn.includes('if (!state.localEdit) editor.measureNotes()') && (!i || drawn.indexOf(x) > drawn.indexOf(l[0]))), Array(7).fill(true));
eq('app: … another zoom, another workspace, another window size', ['setZoom', 'showView'].map((f) => (new RegExp(`function ${f}\\([^]*?\\n}\\n`).exec(main)?.[0] ?? '').includes('paper.soon()')).concat(main.includes('layoutTimer = window.setTimeout(() => paper.soon(), 120);')), [true, true, true]);
eq('app: it follows the caret’s paragraph when others come or go above it (#729)', main.includes('caretPlace: (index) => void (state.caretIndex = index)'), true);
const kw = readProjectFile('src/styles/focus.css');
eq('„Jen piš dál“ hides the layers of all the marks', ['.sn-flags', '.cite-marks', '.alt-marks', '.rev-layer', '.peer-layer'].every((x) => (/\.script\.kw ~ :is\(([^)]*)\)/.exec(kw)?.[1] ?? '').includes(x)), true);

// The marks in a paper that moves: 40 px down and 300 px to the right on screen, 150 %.
const wrap = document.body.appendChild(document.createElement('div'));
const box = wrap.appendChild(document.createElement('div'));
const root = box.appendChild(document.createElement('div'));
root.contentEditable = 'true';
let at = { x: 300, y: 40, zoom: 1, shown: true };
const B = (id: string, text: string): Block => ({ id, type: 'action', text });
const editor = new ScriptEditor(root, { change() {}, caret() {} });
const p = newProject([B('a', 'Petr jde.'), B('b', 'Jana sedí.')]);
editor.load(p.blocks);
await settle();
const rect = (x: number, y: number, w: number, h: number) => ({ left: at.x + x * at.zoom, top: at.y + y * at.zoom, width: w * at.zoom, height: h * at.zoom, right: 0, bottom: 0 }) as DOMRect;
box.getBoundingClientRect = () => rect(0, 0, 816, 1056);
let row = 100;
const line = (id: string | undefined) => (id === 'b' ? row : 96);
for (const el of root.querySelectorAll<HTMLElement>('.el')) el.getBoundingClientRect = () => rect(144, line(el.dataset.id), 576, 16);
editor.rangeFor = ((id: string) => ({ collapsed: false, getClientRects: () => [rect(144, line(id), 90, 16)] })) as never;
let tall = 1056;
for (const el of [box, root]) Object.defineProperty(el, 'currentCSSZoom', { get: () => at.zoom });
Object.defineProperty(box, 'offsetParent', { get: () => (at.shown ? wrap : null) });
Object.defineProperty(box, 'offsetHeight', { get: () => (at.shown ? tall : 0) });
Object.defineProperty(root, 'offsetWidth', { get: () => 816 });
Object.defineProperty(root, 'offsetLeft', { get: () => 0 });
Object.defineProperty(root, 'offsetTop', { get: () => 0 });
const revisions = new Revisions({ editor, paperWrap: box, project: () => p, change() {} });
revisions.setActive(true);
p.revisions.marks = { b: { m: [[0, 4, p.revisions.current!]] } };
p.notes.push({ id: 'n1', blockId: 'b', start: 0, end: 4, quote: 'Jana', tag: 'tfix', text: 'x', author: '', created: '', draft: '', resolved: false, replies: [] });
const notes = new ScriptNotes({ editor, paperWrap: box, panel: document.createElement('div'), project: () => p, change() {}, showPanel() {}, count() {} });
let draws = 0;
let editing = false;
const paper = paperMarks(
  box,
  root,
  () => {
    draws++;
    revisions.paintAsterisks();
    notes.layout();
  },
  () => editing,
);
const places = () => ['.rev-star', '.sn-flag'].map((s) => [...box.querySelectorAll<HTMLElement>(s)].map((e) => [e.style.left, e.style.top]).join());
paper.soon();
frame();
const first = places();
eq('drawn beside their line, in the paper’s own px', first, ['764px,100px', '14px,101px']);
eq('the layers are in the box', [...box.children].filter((x) => x !== root).map((x) => x.className), ['rev-layer', 'sn-flags']);
draws = 0;
resized();
frame();
eq('the paper observed for the first time: drawn already, not again', [watched.includes(box), draws], [true, 0]);

// A panel on the right or the left, the window, the split view: the box moves, its size is the same.
at.x = 129;
resized();
frame();
eq('the paper moves: nothing is drawn, the places in it are right', [draws, places()], [0, first]);
paper.soon();
frame();
eq('… and drawn there they are the same', places(), first);
for (const zoom of [1.5, 0.75]) {
  at = { ...at, zoom };
  wrap.style.setProperty('--zoom', String(zoom));
  box.style.setProperty('--zoom', String(zoom)); // (inherited in a browser)
  paper.soon();
  frame();
  eq(`${zoom * 100} %: the same places in the paper`, places(), first);
}
draws = 0;
paper.soon();
paper.soon();
paper.soon();
eq('several reasons in one frame: one drawing', [frames.length, (frame(), draws)], [1, 1]);

// The script not on screen: what is refreshed there has no places; back on screen it is drawn.
at.shown = false;
resized();
frame();
revisions.paint();
notes.refresh();
eq('(setup) refreshed while another workspace is shown: no marks', places(), ['', '']);
at.shown = true;
resized();
frame();
eq('the script on screen again: its marks are there', places(), first);

// The refresh drew them itself for the new height: nothing on top of it.
draws = 0;
tall += 32;
paper.drawn();
resized();
frame();
eq('the height the refresh drew them for: not again', draws, 0);
tall -= 32;
paper.drawn();
at.shown = false;
paper.drawn(); // (a refresh while another workspace is shown)
at.shown = true;
resized();
frame();
eq('refreshed while not on screen: drawn once it is', draws, 1);
draws = 0;
eq('app: the refresh says so once all of them are drawn', /^function refresh\(\) \{[^]*?\n\}/m.exec(main)?.[0].split('paper.drawn();').map((x) => ['revisions.paint()', 'scriptNotes.refresh()', 'cloud.layout()', 'citeMarks.refresh()', 'bdMode.refresh()', 'altsView.refresh()'].every((f) => x.includes(f))), [true, false]);

// Typing a line more: the app's refresh draws them, nothing on top of it.
draws = 0;
editing = true;
tall += 16;
resized();
frame();
eq('a line more by typing: left to the refresh', draws, 0);
tall -= 16;
resized();
editing = false;
row = 148;
tall += 48;
resized();
frame();
eq('the paper grew without an edit: the marks are at their lines', [draws, places()], [1, ['764px,148px', '14px,149px']]);
row = 100;
root.classList.add('kw');
await settle();
frame();
eq('„Jen piš dál“ in a script one page tall: drawn again', places(), first);
row = 132;
root.classList.remove('kw');
await settle();
frame();
eq('… and when it ends', places(), ['764px,132px', '14px,133px']);
row = 131;
fonts.dispatchEvent(new Event('loadingdone'));
frame();
eq('the fonts came: drawn again', places(), ['764px,131px', '14px,132px']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
