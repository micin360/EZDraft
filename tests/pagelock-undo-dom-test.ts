// #519 (D-169, D-140): Zpět after a whole locked page was deleted gives the pages their numbers back – the anchors
// the deletion moved are part of its step, undone and redone with the text (in the middle, at the end, several
// pages). The real ScriptEditor and Revisions, wired as main.ts wires them (the app's refresh tracks the script).
import { settle } from './dom-setup';
import type { Block, PageLock, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { Revisions } = await import('../src/revisions');
const { newProject } = await import('../src/types');
const { lockPages, pageLabel, paginateLocked } = await import('../src/pagelock');
const { paginateLines, STANDARD_RULES } = await import('../src/paginate');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const R = STANDARD_RULES;
const LPP = 5;
/** 12 actions: pages 1 … 4, three on each (as in pagelock-test). */
const START: Block[] = Array.from({ length: 12 }, (_, i) => ({ id: `b${i}`, type: 'action', text: `Akce ${i + 1}.` }));

const project: Project = newProject();
const root = document.createElement('div');
root.contentEditable = 'true';
const paperWrap = document.createElement('div');
paperWrap.append(root);
document.body.append(paperWrap);
const ed = new ScriptEditor(root, { change: () => {}, caret: () => {} });
const revisions = new Revisions({ editor: ed, paperWrap, project: () => project, change: () => {} });

const labels = (): string[] => {
  const pag = paginateLocked(ed.getBlocks(), LPP, R, project.pageLock!);
  return Array.from({ length: pag.pageCount }, (_, i) => pageLabel(pag, i + 1));
};
const lockNow = () => JSON.stringify(project.pageLock);

/** A fresh script with its pages locked (no history). */
async function fresh() {
  ed.load(START.map((b) => ({ ...b })));
  await settle();
  revisions.accept(ed.getBlocks());
  project.pageLock = lockPages(START, paginateLines(START, LPP, undefined, R)) as PageLock;
  return lockNow();
}

function point(id: string, offset: number): [Node, number] {
  const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const t = el.firstChild;
  return t ? [t, Math.min(offset, (t.nodeValue ?? '').length)] : [el, 0];
}
/** Selects from `a` at `ao` to `b` at `bo` and deletes it (Backspace over a selection), then the app's refresh. */
function deleteRange(a: string, ao: number, b: string, bo: number) {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(a, ao));
  r.setEnd(...point(b, bo));
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
  root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true }));
  revisions.track(ed.getBlocks(), true);
}
/** Zpět / Znovu as the app runs them: the editor's step, then (later) the app's refresh. */
const undo = async () => {
  ed.undo();
  await wait(0);
  revisions.track(ed.getBlocks(), true);
};
const redo = async () => {
  ed.redo();
  await wait(0);
  revisions.track(ed.getBlocks(), true);
};
const texts = () => ed.getBlocks().map((b) => b.text);

// The issue's case: page 2 selected from its start to the start of page 3 – page 3's first element joins into
// page 2's (#511) and its anchor goes with it.
{
  const l0 = await fresh();
  eq('#519 locked: 1 … 4', labels(), ['1', '2', '3', '4']);
  deleteRange('b3', 0, 'b6', 0);
  eq('#519 page 2 deleted (joined): 1–2, 3, 4', [labels(), texts().length], [['1–2', '3', '4'], 9]);
  const l1 = lockNow();
  await undo();
  eq('#519 Zpět: the text back', texts(), START.map((b) => b.text));
  eq('#519 … and the numbers: 1, 2, 3, 4 (not 1–2, 2A …)', labels(), ['1', '2', '3', '4']);
  eq('#519 … the anchors exactly as locked', lockNow(), l0);
  await redo();
  eq('#519 Znovu: 1–2, 3, 4 again, the anchors as after the deletion', [labels(), lockNow()], [['1–2', '3', '4'], l1]);
  await undo();
  eq('#519 Zpět again: 1, 2, 3, 4', [labels(), lockNow()], [['1', '2', '3', '4'], l0]);
}

// Page 2's text selected to the end of its last element: its first element stays empty.
{
  const l0 = await fresh();
  deleteRange('b3', 0, 'b5', START[5].text.length);
  const after = labels();
  const l1 = lockNow();
  eq('#519 page 2 emptied: its first element left empty, its others gone', [texts()[3], texts().length], ['', 10]);
  await undo();
  eq('#519 … Zpět: 1, 2, 3, 4, the anchors as locked', [labels(), lockNow()], [['1', '2', '3', '4'], l0]);
  await redo();
  eq('#519 … Znovu: as after the deletion', [labels(), lockNow()], [after, l1]);
}

// Pages 2 and 3 at once.
{
  const l0 = await fresh();
  deleteRange('b3', 0, 'b9', 0);
  const after = labels();
  const l1 = lockNow();
  eq('#519 pages 2 and 3 deleted: no page 2 or 3 of its own, page 4 kept', [after.includes('2'), after.includes('3'), after.at(-1)], [false, false, '4']);
  await undo();
  eq('#519 … Zpět: 1, 2, 3, 4, the anchors as locked', [labels(), lockNow()], [['1', '2', '3', '4'], l0]);
  await redo();
  eq('#519 … Znovu: as after the deletion', [labels(), lockNow()], [after, l1]);
}

// The last page (worked before – stays so).
{
  const l0 = await fresh();
  deleteRange('b8', START[8].text.length, 'b11', START[11].text.length);
  eq('#519 the last page deleted: 1, 2, 3–4', labels(), ['1', '2', '3–4']);
  await undo();
  eq('#519 … Zpět: 1, 2, 3, 4, the anchors as locked', [labels(), lockNow()], [['1', '2', '3', '4'], l0]);
}

// Typing after Zpět moves anchors as before (the step's anchors are taken once, not kept from moving later).
{
  await fresh();
  deleteRange('b3', 0, 'b6', 0);
  await undo();
  const el = root.querySelector<HTMLElement>('[data-id="b6"]')!;
  el.textContent = `Nové. ${el.textContent}`;
  root.dispatchEvent(new Event('input', { bubbles: true }));
  revisions.track(ed.getBlocks(), true);
  eq('#519 typing after Zpět: page 3 still starts with its element', [labels(), project.pageLock!.pages.find((a) => a.p === 3)], [['1', '2', '3', '4'], { b: 'b6', o: 0, p: 3 }]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
