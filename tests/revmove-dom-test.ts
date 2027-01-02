// The marks of revisions go with the text an edit moves to another paragraph (#793): Enter, a join, a deleted or replaced
// selection, a paste into the middle, an item of the stash. In the revision mode only the line that was split or joined is
// flagged. Zpět / Znovu give the marks back exactly. The real ScriptEditor and Revisions with the wiring of main.ts.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { Block, BlockRevision, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { Revisions, blockRevision } = await import('../src/revisions');
const { newProject } = await import('../src/types');
const { insertAt } = await import('../src/stash');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { readProjectFile } = await import('./css-util');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const div = () => document.body.appendChild(document.createElement('div'));

let p: Project = newProject([]);
let dirty = false;
const root = div();
root.contentEditable = 'true';
const ed = new ScriptEditor(root, {
  change: () => (dirty = true),
  caret: () => {},
  // As main.ts.
  beforeStep: () => void (dirty && revisions.track(ed.getBlocks())),
  beforeReplay: () => void (dirty && revisions.track(ed.getBlocks())),
  textMoved: (move) => {
    const rev = revisions.moveText(move);
    return { undo: (on) => void rev.undo(on), redo: (on) => void rev.redo(on) };
  },
});
const revisions = new Revisions({ editor: ed, paperWrap: div(), project: () => p, change: () => {} });
/** The refresh after an edit. */
const refresh = () => {
  p.blocks = ed.getBlocks();
  if (dirty) revisions.track(p.blocks);
  else revisions.accept(p.blocks);
  dirty = false;
};
type Marks = Record<string, BlockRevision>;
/** A script with marks of the older revisions r1, r2; `on` = the revision mode is on, writing r3. */
const load = async (blocks: Block[], marks: Marks, on: boolean) => {
  p = newProject(blocks);
  p.revisions = { active: on, current: 'r3', list: ['r1', 'r2', 'r3'].map((id) => ({ id, name: id, date: '' })) as unknown as Project['revisions']['list'], marks: JSON.parse(JSON.stringify(marks)) };
  ed.load(p.blocks);
  await settle();
  dirty = false;
  refresh();
};
/** Each paragraph: its marked words with their revision, and `*rev` of its line. */
const shown = (q = p, blocks = ed.getBlocks()) =>
  blocks.map((b) => {
    const br = q.revisions.marks[b.id];
    return [b.text, ...(br?.m ?? []).map(([s, e, r]) => `${r}:${b.text.slice(s, e)}`), ...(br?.l ? [`*${br.l}`] : [])].join('|');
  });
const elOf = (id: string) => root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
const point = (id: string, offset: number): [Node, number] => {
  const w = document.createTreeWalker(elOf(id), NodeFilter.SHOW_TEXT);
  let rest = offset;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const len = (n.nodeValue ?? '').length;
    if (rest <= len) return [n, rest];
    rest -= len;
  }
  return [elOf(id), 0];
};
const select = (id: string, from: number, toId = id, to = from) => {
  root.focus();
  const r = document.createRange();
  r.setStart(...point(id, from));
  r.setEnd(...point(toId, to));
  const sel = getSelection()!;
  sel.removeAllRanges();
  sel.addRange(r);
};
const input = (inputType: string, data: string | null = null) => root.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data }));
const enter = () => input('insertParagraph');
const paste = (text: string) => {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
  root.dispatchEvent(ev);
};
const ids = () => ed.getBlocks().map((b) => b.id);
/** A letter typed at the caret, as the browser does it: the editor's step first, then the text. */
const type = (id: string, at: number, text: string) => {
  select(id, at);
  input('insertText', text);
  const [n, o] = point(id, at);
  n.nodeValue = (n.nodeValue ?? '').slice(0, o) + text + (n.nodeValue ?? '').slice(o);
  root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
};
const undo = () => (ed.undo(), refresh());
const redo = () => (ed.redo(), refresh());
const marks = () => JSON.stringify(Object.fromEntries(ids().map((id) => [id, p.revisions.marks[id] ?? null])));

const T = 'Petr vaří. Jana spí. Petr odejde.';
const OLD: Marks = { a: { m: [[0, 4, 'r1'], [16, 20, 'r2'], [26, 33, 'r1']], l: 'r1' } };

/** An edit, Zpět, Znovu, Zpět: the marks after it, and exactly the ones before / after it again. */
const both = async (name: string, blocks: Block[], old: Marks, edit: () => void, off: string[], on: string[]) => {
  for (const mode of [false, true]) {
    await load(blocks, old, mode);
    const start = marks();
    edit();
    refresh();
    eq(`${name} (${mode ? 'the revision mode' : 'the mode off'})`, shown(), mode ? on : off);
    const done = marks();
    undo();
    eq('… Zpět: exactly as before', marks(), start);
    redo();
    eq('… Znovu: exactly as after', marks(), done);
    undo();
    eq('… and back again', marks(), start);
  }
};

await both('Enter: the moved text keeps its colours', [B('a', T)], OLD, () => (select('a', 21), enter()),
  ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r1', 'Petr odejde.|r1:odejde.'],
  ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r3', 'Petr odejde.|r1:odejde.']);
await both('Enter in the middle of a mark, a space behind it', [B('a', 'Jana čte knihu.')], { a: { m: [[5, 15, 'r1']] } }, () => (select('a', 8), enter()),
  ['Jana čte|r1:čte', 'knihu.|r1:knihu.'],
  ['Jana čte|r1:čte|*r3', 'knihu.|r1:knihu.']);
await both('Enter at the end: nothing is marked', [B('a', T)], OLD, () => (select('a', T.length), enter()),
  [T + '|r1:Petr|r2:spí.|r1:odejde.|*r1', ''],
  [T + '|r1:Petr|r2:spí.|r1:odejde.|*r1', '']);
await both('Enter over words: they are gone, the rest as it was', [B('a', T)], OLD, () => (select('a', 11, 'a', 21), enter()),
  ['Petr vaří. |r1:Petr|*r1', 'Petr odejde.|r1:odejde.'],
  ['Petr vaří. |r1:Petr|*r3', 'Petr odejde.|r1:odejde.']);

const TWO = [B('a', 'Petr vaří. '), B('b', 'Jana spí.')];
const OLD2: Marks = { a: { m: [[5, 10, 'r1']], l: 'r1' }, b: { m: [[0, 4, 'r2']], l: 'r2' } };
for (const [what, go] of [
  ['Backspace at the start', () => (select('b', 0), input('deleteContentBackward'))],
  ['Delete at the end', () => (select('a', 11), input('deleteContentForward'))],
] as const)
  await both(`${what}: the joined text keeps its colours, the later line's flag stays`, TWO, OLD2, go,
    ['Petr vaří. Jana spí.|r1:vaří.|r2:Jana|*r2'],
    ['Petr vaří. Jana spí.|r1:vaří.|r2:Jana|*r3']);
await both('a selection over two paragraphs deleted', TWO, OLD2, () => (select('a', 7, 'b', 2), input('deleteContentBackward')),
  ['Petr vana spí.|r1:va|r2:na|*r2'],
  ['Petr vana spí.|r1:va|r2:na|*r3']);
await both('… replaced by a pasted word: only it is new', TWO, OLD2, () => (select('a', 7, 'b', 2), paste('Petr')),
  ['Petr vaPetrna spí.|r1:va|r2:na|*r2'],
  ['Petr vaPetrna spí.|r1:va|r3:Petr|r2:na|*r3']);
await both('… replaced by a typed letter', TWO, OLD2, () => (select('a', 7, 'b', 2), input('insertText', 'n')),
  ['Petr vanna spí.|r1:va|r2:na|*r2'],
  ['Petr vanna spí.|r1:va|r3:n|r2:na|*r3']);
await both('pasted into the middle: the pasted lines are new, the rest behind them is not', [B('a', T)], OLD, () => (select('a', 21), paste('EXT. LES - NOC\n\nPetr odejde.')),
  ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r1', 'EXT. LES - NOC', 'Petr odejde.', 'Petr odejde.|r1:odejde.'],
  ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r3', 'EXT. LES - NOC|r3:EXT. LES - NOC', 'Petr odejde.|r3:Petr odejde.', 'Petr odejde.|r1:odejde.']);
let k = 0;
await both('an item of the stash returned into the middle', [B('a', T)], OLD, () => {
  const r = insertAt([B('a', T)], { id: 'a', offset: 20 }, [B('s', 'Ze stashe.')], () => `x${k++}`);
  ed.replaceBlocks(r.script.map((b) => B(b.id, b.text, b.type)), undefined, false, undefined, undefined, r.move);
},
  ['Petr vaří. Jana spí.|r1:Petr|r2:spí.|*r1', 'Ze stashe.', 'Petr odejde.|r1:odejde.'],
  ['Petr vaří. Jana spí.|r1:Petr|r2:spí.|*r3', 'Ze stashe.|r3:Ze stashe.', 'Petr odejde.|r1:odejde.']);
await both('a working note is never revised, split or joined', [B('a', 'Zeptat se Jany', 'note'), B('b', 'a Petra', 'note')], {}, () => (select('b', 0), input('deleteContentBackward')),
  ['Zeptat se Janya Petra'], ['Zeptat se Janya Petra']);

// ---- edits around it
await load([B('a', T)], OLD, true);
const asLoaded = marks();
select('a', 21);
enter();
refresh();
select(ids()[1], 0);
input('deleteContentBackward');
refresh();
eq('Enter and Backspace by hand: as if nothing happened', marks(), asLoaded);
await load([B('a', T)], OLD, true);
select('a', 21);
enter();
type(ids()[1], 0, 'Ale ');
refresh();
eq('typed right after Enter: only that is new', shown(), ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r3', 'Ale Petr odejde.|r3:Ale |r1:odejde.']);
undo();
undo();
eq('… Zpět twice: exactly as before', marks(), asLoaded);
redo();
redo();
eq('… Znovu twice', shown(), ['Petr vaří. Jana spí. |r1:Petr|r2:spí.|*r3', 'Ale Petr odejde.|r3:Ale |r1:odejde.']);
await load([B('a', T)], OLD, false);
select('a', 21);
enter();
type(ids()[1], 0, 'Ale ');
ed.undo();
ed.undo(); // (before the refresh)
refresh();
eq('Zpět twice at once, with the mode off', marks(), asLoaded);
await load([B('a', 'Petr'), B('b', 'Jana')], {}, true);
type('a', 4, ' a ');
select('b', 0);
input('deleteContentBackward');
refresh();
eq('typed and joined before the refresh: the typed words new, the joined one not', shown(), ['Petr a Jana|r3: a |*r3']);

// A word deleted in the paragraph that stays and brought back, then the step itself: exactly as before (at once or not).
const drop = (id: string, from: number, to: number) => {
  const text = () => ed.getBlocks().find((b) => b.id === id)!.text;
  const was = text();
  select(id, from, id, to);
  input('deleteContentBackward');
  if (text() !== was) return;
  // (The browser's own part.)
  const r = getSelection()!.getRangeAt(0);
  r.deleteContents();
  root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
};
for (const mode of [false, true])
  for (const slow of [false, true])
    for (const [what, blocks, old, go] of [
      ['Enter', [B('a', T)], OLD, () => (select('a', 21), enter())],
      ['Enter, nothing marked', [B('a', T)], {}, () => (select('a', 21), enter())],
      ['a join', TWO, OLD2, () => (select('b', 0), input('deleteContentBackward'))],
    ] as const) {
      const name = `${what}, a word deleted, Zpět twice (${mode ? 'the revision mode' : 'the mode off'}${slow ? '' : ', at once'})`;
      await load([...blocks], old as Marks, mode);
      const start = marks();
      go();
      if (slow) refresh();
      const done = marks();
      const text = ed.getBlocks()[0].text;
      drop('a', 5, 10);
      refresh();
      eq(`${name}: deleted`, ed.getBlocks()[0].text, text.slice(0, 5) + text.slice(10));
      ed.undo();
      if (slow) refresh();
      ed.undo();
      refresh();
      eq(name, marks(), start);
      redo();
      eq('… Znovu', marks(), done);
    }

// ---- a collaborator between the step and Zpět / Znovu
await load([B('a', T)], OLD, true);
select('a', 21);
enter();
refresh();
p.revisions.marks.a = { m: [[0, 10, 'r2']], l: 'r3' };
refresh();
drop('a', 5, 10);
refresh();
undo();
undo();
eq('a colleague only marked words: theirs stay after Zpět', (p.revisions.marks.a?.m ?? []).some(([s, e, r]) => s === 0 && e >= 4 && r === 'r2'), true);
await load([B('a', T)], OLD, false);
select('a', 21);
enter();
refresh();
ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a' ? { ...b, text: 'Ráno ' + b.text } : b)), true);
p.revisions.marks.a = { m: [[0, 5, 'r3'], [5, 9, 'r1'], [21, 25, 'r2']], l: 'r1' };
refresh();
undo();
eq('a colleague wrote before Zpět: theirs stays, the text that came back has its colour', shown(), ['Ráno ' + T + '|r3:Ráno |r1:Petr|r2:spí.|r1:odejde.|*r1']);
redo();
eq('… Znovu', shown(), ['Ráno Petr vaří. Jana spí. |r3:Ráno |r1:Petr|r2:spí.|*r1', 'Petr odejde.|r1:odejde.']);

for (const [slow, name] of [[true, ''], [false, ', at once']] as const) {
  await load([B('a', T)], OLD, true);
  select('a', 21);
  enter();
  refresh();
  ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a' ? { ...b, text: 'Ráno ' + b.text } : b)), true);
  p.revisions.marks.a = { m: [[0, 5, 'r2'], [5, 9, 'r1'], [21, 25, 'r2']], l: 'r3' };
  refresh();
  drop('a', 10, 15);
  refresh();
  ed.undo();
  if (slow) refresh();
  ed.undo();
  refresh();
  eq(`a colleague wrote, then a word deleted and Zpět twice${name}: the flag of the line back too`, shown(), ['Ráno ' + T + '|r2:Ráno |r1:Petr|r2:spí.|r1:odejde.|*r1']);
}
await load([B('a', T)], OLD, true);
select('a', 21);
enter();
refresh();
p.revisions.list = p.revisions.list.filter((r) => r.id !== 'r1');
for (const br of Object.values(p.revisions.marks)) br.m = br.m.filter((x) => x[2] !== 'r1');
undo();
eq('a revision gone meanwhile does not come back with Zpět', shown(), [T + '|r2:spí.']);
await load([B('a', T)], OLD, true);
const first = marks();
select('a', 21);
enter();
refresh();
undo();
drop('a', 5, 10);
refresh();
undo();
eq('Enter and Zpět, then a word deleted and Zpět: as before', marks(), first);

// A colleague only marks words: Zpět takes none of theirs away, wherever the text goes.
const mark = (id: string, s: number, e: number, l = p.revisions.marks[id]?.l) => (p.revisions.marks[id] = { m: [...(p.revisions.marks[id]?.m ?? []), [s, e, 'r2']], ...(l ? { l } : {}) });
for (const on of [false, true]) {
  const m = on ? ' (the revision mode)' : '';
  await load([B('a', T)], { a: { m: [[0, 4, 'r1']] } }, on);
  select('a', 21);
  enter();
  refresh();
  mark('a', 16, 20);
  refresh();
  select('a', 11);
  enter();
  refresh();
  undo();
  eq(`marked between two Enters, Zpět${m}`, shown()[0], `Petr vaří. Jana spí. |r1:Petr|r2:spí.${on ? '|*r3' : ''}`);
  undo();
  eq(`… and Zpět of the first one${m}`, shown(), [T + '|r1:Petr|r2:spí.']);
  await load([B('a', T)], { a: { m: [[0, 4, 'r1']] } }, on);
  select('a', 21);
  enter();
  refresh();
  mark(ids()[1], 0, 4);
  refresh();
  undo();
  eq(`marked in the new paragraph, Zpět${m}`, shown(), [T + '|r1:Petr|r2:Petr']);
  redo();
  eq(`… Znovu${m}`, shown(), [`Petr vaří. Jana spí. |r1:Petr${on ? '|*r3' : ''}`, 'Petr odejde.|r2:Petr']);
  undo();
  eq(`… Zpět again${m}`, shown(), [T + '|r1:Petr|r2:Petr']);
  await load([B('a', T)], { a: { m: [[0, 4, 'r1']] } }, on);
  for (const at of [21, 11]) {
    select('a', at);
    enter();
    refresh();
  }
  mark(ids()[1], 0, 4);
  refresh();
  undo();
  undo();
  eq(`marked in the second new paragraph, Zpět twice${m}`, shown(), [T + '|r1:Petr|r2:Jana']);
  await load(TWO, {}, on);
  select('b', 0);
  input('deleteContentBackward');
  refresh();
  mark('a', 16, 20);
  refresh();
  undo();
  eq(`marked in the joined text, Zpět${m}`, shown(), ['Petr vaří. ', 'Jana spí.|r2:spí.']);
}
// Marked by hand between two Enters (its own step of Zpět in the app): still exactly.
await load([B('a', T)], OLD, true);
select('a', 21);
enter();
refresh();
const one = marks();
revisions.here(() => revisions.markSpans([{ blockId: 'a', start: 5, end: 10 }], true));
const byHand = marks();
select('a', 16);
enter();
refresh();
drop('a', 0, 4);
refresh();
undo();
undo();
eq('marked by hand, Enter, a word deleted, Zpět twice', marks(), byHand);
revisions.here(() => (p.revisions.marks.a = JSON.parse(one).a));
drop('a', 5, 10);
refresh();
undo();
undo();
eq('… and that one taken back, a word deleted, Zpět twice', marks(), JSON.stringify({ a: OLD.a }));
await load([B('a', T)], OLD, false);
const old = marks();
select('a', 21);
enter();
refresh();
const split = marks();
revisions.here(() => revisions.markSpans([{ blockId: 'a', start: 5, end: 10 }], true));
revisions.here(() => (p.revisions.marks.a = JSON.parse(split).a));
drop('a', 0, 4);
refresh();
undo();
undo();
eq('… the mode off: the colour of the word too', marks(), old);
await load(TWO, OLD2, true);
const two = marks();
select('b', 0);
input('deleteContentBackward');
refresh();
drop('a', 16, 20);
refresh();
undo();
undo();
eq('joined, a word of the joined text deleted, Zpět twice: it is not taken for a collaborator\'s', marks(), two);

// ---- a shared project: the same marks on the other device, no conflict
await load([B('a', T)], OLD, true);
{
  const A = new SyncEngine();
  const C = new SyncEngine();
  A.seed(p);
  Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A.doc), REMOTE_ORIGIN);
  select('a', 21);
  enter();
  refresh();
  A.pushBlocks(p.blocks);
  A.pushData(p);
  Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A.doc, Y.encodeStateVector(C.doc)), REMOTE_ORIGIN);
  const q = C.read(newProject([]));
  eq('the colleague sees the same marks, no conflict', [shown(q, q.blocks), (q.mergeConflicts ?? []).length], [shown(), 0]);
}

// ---- the asterisk, and nothing for typing
eq('the latest revision of a line is the asterisk', blockRevision({ m: [[0, 1, 'r1']], l: 'r3' }, revisions.order()), 'r3');
{
  const main = readProjectFile('src/main.ts').replace(/\r/g, '');
  const wired = main.slice(main.indexOf('  textMoved: (move) => {'), main.indexOf('  // Formatting (#353): the bar follows'));
  eq('main.ts: marked by hand is an edit here', [main.includes('revisions.here(() => revStep('), main.includes('revisions.here(() => applyRevStep(')], [true, true]);
  eq('main.ts: wired', ['revisions.moveText(move, !state.noRevision)', 'marksMoved ||= done.changed || rev.changed', 'rev.undo(on)', 'rev.redo(on)'].map((x) => wired.includes(x)), [true, true, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
