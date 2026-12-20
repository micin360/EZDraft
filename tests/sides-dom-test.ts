// Sides in the print DOM (#274, D-146): only the chosen scenes' pages with their own numbers, the other
// scenes on them in crossed-out runs, the header; no title page and no notes. And where the app offers it.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
const { printProject, DEFAULT_PRINT } = await import('../src/print');
const { paginate } = await import('../src/paginate');
const { getScenes } = await import('../src/scenes');
const { newProject } = await import('../src/types');
type Block = import('../src/types').Block;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let printed = 0;
(window as unknown as { print: () => void }).print = () => void printed++;
const root = document.createElement('div');
root.id = 'print-root';
document.body.append(root);

const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const filler = (n: string, count: number) => Array.from({ length: count }, (_, i) => B(`${n}${i}`, 'action', `Akce ${i} pro posun stránky.`));
const p = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  ...filler('x', 40),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('c2', 'character', 'JANA'),
  B('d2', 'dialogue', 'Kde je?'),
  B('s3', 'scene', 'INT. BYT - RÁNO'),
  ...filler('y', 70),
  B('s4', 'scene', 'INT. AUTO - NOC'),
  B('a4', 'action', 'Jede.'),
]);
p.meta.title = 'Ruiny';
p.meta.author = 'Autor';
const scenes = getScenes(p.blocks);
const pag = paginate(p.blocks, p.pageSize);
const pageOf = (id: string) => pag.blockPage[p.blocks.findIndex((b) => b.id === id)];
const ctx = { labels: new Map(scenes.map((s) => [s.id, s.label])), scenes, blockOrder: new Map(p.blocks.map((b, i) => [b.id, i])) };

printProject(p, { ...DEFAULT_PRINT, titlePage: true, notes: 'appendix', sceneNumbers: true }, { ...ctx, sides: { sceneIds: new Set(['s2']), label: 'SIDES – JANA' } });
await settle();
const pages = [...root.querySelectorAll<HTMLElement>('.print-page')];
eq('only the page(s) of the chosen scene, with the script’s own number', pages.map((x) => x.querySelector('.pnum')?.textContent), [`${pageOf('s2')}.`]);
eq('no title page and no notes summary in sides', [root.querySelector('.title-page'), root.querySelector('.print-notes')], [null, null]);
eq('every page has the header', pages.map((x) => x.querySelector('.sides-head')?.textContent), ['SIDES – JANA']);
const page = pages[0];
const cuts = [...page.querySelectorAll('.sides-cut')];
const inCut = (id: string) => {
  const i = p.blocks.findIndex((b) => b.id === id);
  const el = [...page.querySelectorAll<HTMLElement>('.el')].find((e) => e.textContent?.startsWith(p.blocks[i].text));
  return el ? !!el.closest('.sides-cut') : null;
};
eq('the chosen scene is not crossed out', [inCut('s2'), inCut('c2'), inCut('d2')], [false, false, false]);
eq('scene 1’s end and scene 3’s start on the page are crossed out', [inCut('x39'), inCut('s3')], [true, true]);
eq('one crossed-out run before and one after the chosen scene', cuts.length, 2);
eq('scene numbers still in the margins of the chosen scene', page.querySelector('.psn-l')?.textContent, '2');
eq('the system print dialog opens', printed, 1);

// A revision only in a crossed-out scene neither marks its lines nor colours the page (G4).
const rp = JSON.parse(JSON.stringify(p)) as typeof p;
rp.revisions.list = [{ id: 'r1', name: 'Modrá', color: 'blue', date: '2026-12-20' } as never];
rp.revisions.current = 'r1';
rp.revisions.marks = { s3: { m: [], l: 'r1' } as never };
printProject(rp, DEFAULT_PRINT, { ...ctx, sides: { sceneIds: new Set(['s2']), label: 'SIDES – JANA' } });
eq('revision of a crossed-out scene: no asterisk, page not revised', [root.querySelectorAll('.prev-star').length, root.querySelectorAll('.print-page.revised').length], [0, 0]);
printProject(rp, DEFAULT_PRINT, { ...ctx, sides: { sceneIds: new Set(['s3']), label: 'SIDES – sc. 3' } });
eq('revision of a chosen scene: marked as usual', [root.querySelectorAll('.prev-star').length > 0, root.querySelectorAll('.print-page.revised').length > 0], [true, true]);

// The first page: its number is printed too (an actor gets pages out of order).
printProject(p, DEFAULT_PRINT, { ...ctx, sides: { sceneIds: new Set(['s1']), label: 'SIDES – sc. 1' } });
eq('page 1 has its number in sides', root.querySelector('.print-page .pnum')?.textContent, '1.');
eq('a crossed-out run that starts a page has no top margin (CSS rule exists)', /\.print-body > \.sides-cut:first-child > \.el:first-child/.test(readProjectFile('src/styles/print.css')), true);

// The ordinary PDF stays as it was.
printProject(p, { ...DEFAULT_PRINT, titlePage: true }, ctx);
eq('without sides: title page, all pages, no header, nothing crossed out', [!!root.querySelector('.title-page'), root.querySelectorAll('.print-page:not(.title-page)').length, root.querySelector('.sides-head'), root.querySelector('.sides-cut')], [true, pag.pageCount, null, null]);

eq('without sides: page 1 has no number, page 2 does', [...root.querySelectorAll('.print-page:not(.title-page)')].slice(0, 2).map((x) => x.querySelector('.pnum')?.textContent ?? null), [null, '2.']);
printProject(p, { ...DEFAULT_PRINT, notes: 'only' }, ctx);
eq('without sides: notes only = no script pages, the summary', [root.querySelectorAll('.print-page').length, !!root.querySelector('.print-notes')], [0, true]);
printProject(rp, { ...DEFAULT_PRINT, onlyRevised: true }, ctx);
eq('without sides: only revised pages', root.querySelectorAll('.print-page').length, 1);

// Where the app offers it.
const main = readProjectFile('src/main.ts');
const html = readProjectFile('index.html');
eq('File → Export: Sides', /label: 'Sides pro herce \(PDF\)…', action: \(\) => cmdSides\(\)/.test(main), true);
eq('Export workspace: the button and its action', [/data-action="sides"/.test(html), /sides: cmdSides,/.test(main)], [true, true]);
eq('the dialog: characters, scenes, summary, options; Enter / Esc in the tooltips', [/id="dlg-sides"/.test(html), /id="sides-chars"/.test(html), /id="sides-scenes"/.test(html), /id="sides-summary"/.test(html), /id="form-sides"[\s\S]*name="sceneNumbers"[\s\S]*name="revisions"[\s\S]*<\/form>/.test(html), /title="Tisk \/ PDF \(Enter\)"/.test(html), /title="Zrušit \(Esc\)"/.test(html)], [true, true, true, true, true, true, true]);
eq('the choice is remembered on the device', /localStorage\.setItem\(SIDES_KEY, writeSidesPrefs\(/.test(main), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
