// #519 (D-169, D-140): Zpět after a whole locked page was deleted gives the pages their numbers back – the anchors
// the deletion moved are part of its step, undone and redone with the text (in the middle, at the end, several
// pages), also for an anchor inside an element, when two steps come before the app's refresh, and when a
// collaborator moved the anchors meanwhile. The real ScriptEditor and Revisions, wired as main.ts wires them (the
// app's refresh tracks the script a moment after a change; a new step tracks what is not tracked yet first).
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
/** A change not yet tracked by the app's refresh (main.ts `state.localEdit`). */
let dirty = false;
let tracked = false;
const ed = new ScriptEditor(root, {
  change: () => (dirty = true),
  caret: () => {},
  // As main.ts: a new step tracks the edits not tracked yet.
  beforeStep: () => {
    if (dirty && revisions.track(ed.getBlocks(), true)) tracked = true;
  },
  beforeReplay: () => {
    if (dirty && revisions.track(ed.getBlocks(), true)) tracked = true;
  },
});
const revisions = new Revisions({ editor: ed, paperWrap, project: () => project, change: () => {} });
/** The app's refresh (main.ts): tracks the script; true = something to send (marks or anchors moved). */
const refresh = (): boolean => {
  const send = (dirty && revisions.track(ed.getBlocks(), true)) || tracked;
  dirty = tracked = false;
  return send;
};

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
  dirty = tracked = false;
  project.pageLock = lockPages(START, paginateLines(START, LPP, undefined, R)) as PageLock;
  return lockNow();
}
/** A fresh script whose page 2 starts inside an element: at „5.“ of „Akce 5.“ (b4, offset 5). */
async function freshMid() {
  await fresh();
  project.pageLock = { pages: [{ b: 'b0', o: 0, p: 1 }, { b: 'b4', o: 5, p: 2 }, { b: 'b8', o: 0, p: 3 }] };
}
const anchor = (page: number) => project.pageLock!.pages.find((a) => a.p === page);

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
}
/**
 * Types `s` at `offset` of element `id` as the browser does: the editor's beforeinput (its typing step – a new one,
 * the typing before ended), the text inserted, the input event. No refresh (the app's comes a moment later).
 */
function typeAt(id: string, offset: number, s: string) {
  (ed as unknown as { endBurst(): void }).endBurst();
  root.focus();
  const [node, o] = point(id, offset);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  const r = document.createRange();
  r.setStart(node, o);
  r.collapse(true);
  sel.addRange(r);
  root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data: s, bubbles: true, cancelable: true }));
  node.nodeValue = (node.nodeValue ?? '').slice(0, o) + s + (node.nodeValue ?? '').slice(o);
  root.dispatchEvent(new Event('input', { bubbles: true }));
}
/** Zpět / Znovu as the app runs them: the editor's step, then (later) the app's refresh – whether it sends. */
const undo = async () => {
  ed.undo();
  await wait(0);
  return refresh();
};
const redo = async () => {
  ed.redo();
  await wait(0);
  return refresh();
};
const texts = () => ed.getBlocks().map((b) => b.text);

// The issue's case: page 2 selected from its start to the start of page 3 – page 3's first element joins into
// page 2's (#511) and its anchor goes with it.
{
  const l0 = await fresh();
  eq('#519 locked: 1 … 4', labels(), ['1', '2', '3', '4']);
  deleteRange('b3', 0, 'b6', 0);
  refresh();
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
  refresh();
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
  refresh();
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
  refresh();
  eq('#519 the last page deleted: 1, 2, 3–4', labels(), ['1', '2', '3–4']);
  await undo();
  eq('#519 … Zpět: 1, 2, 3, 4, the anchors as locked', [labels(), lockNow()], [['1', '2', '3', '4'], l0]);
}

// An anchor inside an element (page 2 starts at „5.“ of b4): typing before it moves it, Zpět / Znovu move it
// back and forth exactly once (the text put back does not move it again), and the change is sent.
{
  await freshMid();
  typeAt('b4', 0, 'XYZ');
  refresh();
  eq('#519 typed before an inner anchor: it moved with the text (5 → 8)', [texts()[4], anchor(2)], ['XYZAkce 5.', { b: 'b4', o: 8, p: 2 }]);
  const sent = await undo();
  eq('#519 … Zpět: the text and the anchor back (8 → 5), sent', [texts()[4], anchor(2), sent], ['Akce 5.', { b: 'b4', o: 5, p: 2 }, true]);
  await redo();
  eq('#519 … Znovu: 8 again', anchor(2), { b: 'b4', o: 8, p: 2 });
  await undo();
  eq('#519 … Zpět again: 5', anchor(2), { b: 'b4', o: 5, p: 2 });
  // Typing after Zpět: the anchor moves again as any edit moves it.
  typeAt('b4', 0, 'AB');
  refresh();
  eq('#519 typing after Zpět moves the anchor (5 → 7)', anchor(2), { b: 'b4', o: 7, p: 2 });
  await undo();
  eq('#519 … and its Zpět back to 5', [texts()[4], anchor(2)], ['Akce 5.', { b: 'b4', o: 5, p: 2 }]);
}

// Two steps before the app's refresh (typing, then within 200 ms a deletion elsewhere): the anchor the typing
// moved belongs to the typing's step, not to the deletion's.
{
  await freshMid();
  typeAt('b4', 0, 'XYZ');
  deleteRange('b10', 0, 'b11', START[11].text.length);
  refresh();
  eq('#519 typing + deletion before one refresh: the anchor moved (8)', anchor(2), { b: 'b4', o: 8, p: 2 });
  await undo();
  eq('#519 … Zpět of the deletion: the typing stays, so does its anchor (8)', [texts()[4], texts().length, anchor(2)], ['XYZAkce 5.', 12, { b: 'b4', o: 8, p: 2 }]);
  await undo();
  eq('#519 … Zpět of the typing: 5', [texts()[4], anchor(2)], ['Akce 5.', { b: 'b4', o: 5, p: 2 }]);
}

// A collaborator moved the anchor the step moved: Zpět gives the text back but leaves the anchor to the text
// (D-140: their change stays) – and adds nothing to the step before.
{
  await freshMid();
  deleteRange('b10', 0, 'b11', START[11].text.length);
  refresh();
  typeAt('b4', 0, 'XYZ');
  refresh();
  project.pageLock!.pages[1] = { b: 'b4', o: 9, p: 2 }; // a collaborator's anchor
  await undo();
  eq('#519 collaborator moved it: Zpět does not put 5 back over theirs (it moves with the text: 9 → 6)', [texts()[4], anchor(2)], ['Akce 5.', { b: 'b4', o: 6, p: 2 }]);
  await undo();
  eq('#519 … the step before (a deletion) got no anchors of it: 6 stays', [texts().length, anchor(2)], [12, { b: 'b4', o: 6, p: 2 }]);
}

// A collaborator moved another anchor: Zpět puts back this step's anchor, theirs stays.
{
  await freshMid();
  typeAt('b4', 0, 'XYZ');
  refresh();
  project.pageLock!.pages[2] = { b: 'b8', o: 2, p: 3 }; // a collaborator's, on another page
  await undo();
  eq('#519 another anchor moved by a collaborator: this one back (5), theirs kept', [anchor(2), anchor(3)], [{ b: 'b4', o: 5, p: 2 }, { b: 'b8', o: 2, p: 3 }]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
