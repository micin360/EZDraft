// Citations in the script, in a DOM (#284, D-149): the real ScriptEditor; „Vložit citaci“ for the selected
// text (the dialog: search, source, place, preview in the project's style), the „❝“ mark and its menu, every
// change one step of the script's Zpět / Znovu while the script's text stays as it was; read-only.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { ScriptEditor } = await import('../src/editor');
const { CiteMarks } = await import('../src/citeview');
const { newProject } = await import('../src/types');
const { addRef, applyResearchStep, diffResearch, researchEntries, researchOf, setCiteStyle } = await import('../src/research');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p: Project = newProject([
  { id: 's1', type: 'scene', text: 'INT. ARCHIV - DEN' },
  { id: 'a1', type: 'action', text: 'Hana čte starou kroniku.' },
]);
const wrap = document.createElement('div');
const root = document.createElement('div');
root.contentEditable = 'true';
wrap.append(root);
document.body.append(wrap);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
ed.load(p.blocks);
await settle();

let ro = false;
const said: string[] = [];
const opened: string[] = [];
// The step as the app records it (main.ts citeStep): a side-only step of the script's history.
const step = (f: (q: Project) => boolean) => {
  if (ro) return false;
  const before = researchEntries(p);
  if (!f(p)) return false;
  const s = diffResearch(before, researchEntries(p));
  if (!s) return false;
  ed.recordSide({ undo: () => void applyResearchStep(p, s, 'undo'), redo: () => void applyResearchStep(p, s, 'redo') });
  return true;
};
const marks = new CiteMarks({
  editor: ed,
  paperWrap: wrap,
  project: () => p,
  readOnly: () => ro,
  step,
  say: (t) => said.push(t),
  openRef: (id) => opened.push(`ref:${id}`),
  openResearch: () => opened.push('research'),
});
const select = (blockId: string, start: number, end: number) => {
  const r = ed.rangeFor(blockId, start, end)!;
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
const dialog = () => document.querySelector<HTMLDialogElement>('dialog.cite-dialog');
const submit = (d: HTMLDialogElement) => {
  const ok = d.querySelector<HTMLButtonElement>('.btn.primary')!;
  const f = d.querySelector('form')!;
  const e = new Event('submit', { bubbles: true, cancelable: true }) as Event & { submitter?: HTMLElement };
  Object.defineProperty(e, 'submitter', { value: ok });
  f.dispatchEvent(e);
  d.close();
  d.dispatchEvent(new Event('close'));
};

// ---- no sources yet: say so and open the research
select('a1', 0, 4);
marks.insert();
eq('without sources: a notice and the Rešerše workspace', [said.pop()?.includes('nemá žádné zdroje'), opened.pop()], [true, 'research']);

// ---- the dialog
const a = addRef(p, { title: 'Dějiny města', authors: [{ family: 'Novák', given: 'Jan' }], year: '1990', type: 'book' });
const b = addRef(p, { title: 'Kroniky a letopisy', authors: [{ family: 'Dvořák', given: 'Eva' }], year: '2005', type: 'book' });
select('a1', 0, 4);
marks.insert();
let d = dialog()!;
eq('the dialog shows the cited text', d.querySelector('.cite-quote')!.textContent, 'Citovaný text: „Hana“');
const search = d.querySelector<HTMLInputElement>('input[type="search"]')!;
search.value = 'dvořák';
search.dispatchEvent(new Event('input'));
const list = d.querySelector<HTMLSelectElement>('.cite-list')!;
eq('search narrows the sources', [...list.options].map((o) => o.value), [b.id]);
const loc = d.querySelector<HTMLInputElement>('input:not([type="search"])')!;
loc.value = '12';
loc.dispatchEvent(new Event('input'));
eq('preview in the project style (ISO 690)', d.querySelector('.cite-preview')!.textContent, 'V textu: (Dvořák, 2005, s. 12)');
submit(d);
const cites = () => researchOf(p).cites.map((c) => [c.blockId, c.start, c.end, c.quote, c.ref === b.id ? 'b' : c.ref === a.id ? 'a' : '?', c.locator ?? '']);
eq('the citation stored with its anchor', cites(), [['a1', 0, 4, 'Hana', 'b', '12']]);
eq('the script text did not change', ed.getBlocks().map((x) => x.text), ['INT. ARCHIV - DEN', 'Hana čte starou kroniku.']);

// ---- Zpět / Znovu of the script
ed.undo();
eq('Zpět of the script removes the citation', cites(), []);
ed.redo();
eq('Znovu brings it back', cites().length, 1);

// happy-dom has no layout: the „❝“ marks and the highlight are drawn only in a real browser (checked there).
marks.refresh();

// ---- the style follows the project
setCiteStyle(p, 'apa');
select('a1', 5, 8);
marks.insert();
d = dialog()!;
const l2 = d.querySelector<HTMLSelectElement>('.cite-list')!;
l2.value = a.id;
l2.dispatchEvent(new Event('change'));
eq('preview follows the APA style', d.querySelector('.cite-preview')!.textContent, 'V textu: (Novák, 1990)');
d.querySelector<HTMLButtonElement>('.btn:not(.primary)')!.click();
d.dispatchEvent(new Event('close'));
eq('„Zrušit“ adds nothing', cites().length, 1);

// ---- read-only
ro = true;
select('a1', 0, 4);
marks.insert();
eq('read-only: no dialog, said why', [dialog(), said.pop()?.includes('jen pro čtení')], [null, true]);

await settle(5);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
