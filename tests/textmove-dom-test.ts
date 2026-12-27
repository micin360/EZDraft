// Marks of the script's text go with it (#790): a ScriptNote, a citation and a mark of the breakdown when Enter, a join, a
// deleted selection, a paste into the middle or an item of the stash moves the text they are on to another paragraph; Zpět
// and Znovu take text and marks together. The real ScriptEditor with the wiring of main.ts, and two shared documents.
import { settle } from './dom-setup';
import * as Y from 'yjs';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');
const { ScriptNotes } = await import('../src/scriptnotes');
const { moveMarks } = await import('../src/anchormove');
const { newProject } = await import('../src/types');
const { addCite, addRef, applyResearchStep, citedRefs, diffResearch, researchEntries, stepOverMove } = await import('../src/research');
const { addMark, anchoredMarks, applyBdStep, bdEntries, diffBd } = await import('../src/breakdowntags');
const { insertAt } = await import('../src/stash');
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { mergeItem } = await import('../src/local/merge');
type Move = import('../src/anchormove').TextMove;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const div = () => document.body.appendChild(document.createElement('div'));

let p: Project = newProject([]);
let changes = 0;
let moves = 0;
let sawChange: (() => void) | null = null;
const root = div();
root.contentEditable = 'true';
const ed = new ScriptEditor(root, {
  change: () => {
    changes++;
    sawChange?.();
  },
  caret: () => {},
  // As main.ts.
  textMoved: (move: Move) => {
    moves++;
    let done = moveMarks(p, move);
    return { undo: (on) => void done.back(p, on), redo: (on) => void (done = moveMarks(p, move, on)) };
  },
});
const notes = new ScriptNotes({ editor: ed, paperWrap: div(), panel: div(), project: () => p, change() {}, showPanel() {}, count() {} });
/** The refresh after an edit. */
const refresh = () => {
  p.blocks = ed.getBlocks();
  notes.refresh();
};
const load = async (blocks: Block[]) => {
  p = newProject(blocks);
  ed.load(p.blocks);
  await settle();
};
const textOf = (id: string) => ed.getBlocks().find((b) => b.id === id)?.text ?? '';
/** All three kinds of marks on `quote` of a paragraph (the `nth` one of the same words). */
const mark = (blockId: string, quote: string, nth = 0) => {
  let start = -1;
  for (let i = 0; i <= nth; i++) start = textOf(blockId).indexOf(quote, start + 1);
  const at = { blockId, start, end: start + quote.length, quote };
  const n = p.notes.length;
  p.notes.push({ id: `n${n}`, ...at, tag: 'tfix', text: `Poznámka ${n}`, author: 'Eva', created: '', draft: '', resolved: false, replies: [] });
  const ref = p.research?.refs[0] ?? addRef(p, { title: 'Kronika', authors: [], type: 'book' })!;
  addCite(p, at, ref.id);
  p.bible.entities.length || p.bible.entities.push({ id: 'e1', kind: 'prop', name: 'Nůž', aliases: [], category: '', description: '', images: [] } as unknown as Project['bible']['entities'][number]);
  addMark(p.bible, at, 'e1');
};
type At = { blockId: string; start: number; end: number; quote: string };
const said = (m: At | undefined) => (m ? `${m.blockId}@${m.start}:${textOf(m.blockId).slice(m.start, m.end)}` : 'nic');
/** Where the `i`-th marks are: one place when all three kinds agree and each is on the words it holds. */
const where = (i = 0) => {
  const all = [p.notes[i], p.research?.cites[i], p.bible.marks?.[i]] as At[];
  const s = [...new Set(all.map((m) => (m && textOf(m.blockId).slice(m.start, m.end) !== m.quote ? `${said(m)} ≠ ${m.quote}` : said(m))))];
  return s.length === 1 ? s[0] : s;
};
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
const input = (inputType: string) => root.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType }));
const enter = () => input('insertParagraph');
const paste = (text: string) => {
  const ev = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { getData: (t: string) => (t === 'text/plain' ? text : '') } });
  root.dispatchEvent(ev);
};
const ids = () => ed.getBlocks().map((b) => b.id);
const texts = () => ed.getBlocks().map((b) => b.text);
/** Zpět and Znovu, each with the refresh after it. */
const undo = () => (ed.undo(), refresh());
const redo = () => (ed.redo(), refresh());

const THREE = 'Petr vaří. Jana spí. Petr odejde.';

// ---- Enter
await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
mark('a', 'Petr vaří.');
select('a', 21);
enter();
refresh();
const second = ids()[1];
eq('Enter before the marked sentence: it goes with it, the one before stays', [texts(), where(0), where(1)], [['Petr vaří. Jana spí. ', 'Petr odejde.'], `${second}@0:Petr odejde.`, 'a@0:Petr vaří.']);
eq('… and the source is still cited, the item still in the breakdown', [citedRefs(p).length, anchoredMarks(p).length], [1, 2]);
undo();
eq('… Zpět: both where they were', [texts(), where(0), where(1)], [[THREE], 'a@21:Petr odejde.', 'a@0:Petr vaří.']);
redo();
eq('… Znovu', [where(0), where(1)], [`${second}@0:Petr odejde.`, 'a@0:Petr vaří.']);
undo();
redo();
undo();
eq('… and back again', [where(0), where(1)], ['a@21:Petr odejde.', 'a@0:Petr vaří.']);

await load([B('a', 'Jana a Petr a Petr a Petr.')]);
mark('a', 'Petr', 0);
mark('a', 'Petr', 1);
mark('a', 'Petr', 2);
select('a', 12);
enter();
refresh();
eq('a name repeated: only the marks of the moved text go', [where(0), where(1), where(2)], ['a@7:Petr', `${ids()[1]}@2:Petr`, `${ids()[1]}@9:Petr`]);
undo();
eq('… Zpět: each at its own one', [where(0), where(1), where(2)], ['a@7:Petr', 'a@14:Petr', 'a@21:Petr']);

await load([B('a', 'Jana čte starou knihu.')]);
mark('a', 'čte starou knihu');
mark('a', 'Jana čte');
mark('a', 'e st');
select('a', 8);
enter();
refresh();
const b2 = ids()[1];
eq('Enter in the middle of the marked text: at the part that has more of it, nothing else marked', [where(0), where(1)], [`${b2}@0:starou knihu`, 'a@0:Jana čte']);
eq('… of two the same the first (the space goes away with the line)', where(2), `${b2}@0:st`);
undo();
eq('… Zpět: whole again', [where(0), where(1), where(2)], ['a@5:čte starou knihu', 'a@0:Jana čte', 'a@7:e st']);
await load([B('a', 'abcd')]);
mark('a', 'bc');
select('a', 2);
enter();
eq('cut into the same halves: the first', where(), 'a@1:b');

await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
const n0 = JSON.stringify([p.notes, p.research!.cites, p.bible.marks]);
select('a', 0);
enter();
refresh();
eq('Enter at the start: nothing moved, nothing changed', [ids()[1], JSON.stringify([p.notes, p.research!.cites, p.bible.marks]) === n0], ['a', true]);
select('a', 11, 'a', 21);
enter();
refresh();
eq('Enter over a selection: joined and split, the mark with its text', where(), `${ids()[2]}@0:Petr odejde.`);
undo();
eq('… Zpět', [texts()[1], where()], [THREE, 'a@21:Petr odejde.']);
redo();
eq('… Znovu', where(), `${ids()[2]}@0:Petr odejde.`);

await load([B('a', 'Jana čte starou knihu.')]);
mark('a', 'čte starou knihu');
select('a', 9, 'a', 16);
enter();
refresh();
undo();
eq('Enter over words inside the marked text, Zpět: whole again', where(), 'a@5:čte starou knihu');
select('a', 5, 'a', 9);
paste('Tma.\n\nTicho.');
refresh();
eq('pasted over the start of the marked text: the rest of it', where(), `${ids().at(-1)}@0:starou knihu`);

// Words inside the marked text replaced: no text went to another element – the mark is as typing over them leaves it.
await load([B('a', 'Jana čte starou knihu.')]);
mark('a', 'čte starou knihu');
for (const [what, go] of [['a line pasted', () => paste('novou')], ['Shift+Enter', () => input('insertLineBreak')]] as const) {
  select('a', 9, 'a', 15);
  go();
  eq(`${what} over a word in the marked text: the words it holds stay`, [p.notes[0].quote, p.research!.cites[0].quote, p.bible.marks![0].quote], Array(3).fill('čte starou knihu'));
  undo();
}

// ---- joins
const two = () => load([B('a', 'Petr vaří. '), B('b', 'Petr odejde.'), B('c', 'Konec.')]);
for (const [what, go] of [
  ['Backspace at the start', () => (select('b', 0), input('deleteContentBackward'))],
  ['Delete at the end', () => (select('a', 11), input('deleteContentForward'))],
] as const) {
  await two();
  mark('b', 'Petr');
  mark('a', 'Petr');
  go();
  refresh();
  eq(`${what}: the mark goes to the joined paragraph, on its own words`, [texts(), where(0), where(1)], [['Petr vaří. Petr odejde.', 'Konec.'], 'a@11:Petr', 'a@0:Petr']);
  undo();
  eq('… Zpět', [ids(), where(0), where(1)], [['a', 'b', 'c'], 'b@0:Petr', 'a@0:Petr']);
  redo();
  eq('… Znovu', [where(0), where(1)], ['a@11:Petr', 'a@0:Petr']);
}
await two();
mark('b', 'odejde');
mark('b', 'Petr odejde');
mark('a', 'vaří');
mark('a', 'Petr');
select('a', 5, 'b', 5);
input('deleteContentBackward');
refresh();
eq('a selection over two paragraphs deleted: the marks of what stayed', [texts()[0], where(0), where(1), where(3)], ['Petr odejde.', 'a@5:odejde', 'a@5:odejde', 'a@0:Petr']);
eq('… one of the deleted words is not thrown away', [p.notes[2].quote, p.research!.cites[2].quote, p.bible.marks![2].quote], ['vaří', 'vaří', 'vaří']);
undo();
eq('… Zpět: all of them', [where(0), where(1), where(2), where(3)], ['b@5:odejde', 'b@0:Petr odejde', 'a@5:vaří', 'a@0:Petr']);

// ---- pastes
await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
mark('a', 'Petr vaří.');
select('a', 21);
paste('EXT. LES - NOC\n\nPetr odejde.');
refresh();
eq('pasted into the middle: the mark with the rest of the text, not on the same words pasted', [texts().length, where(0), where(1)], [4, `${ids()[3]}@0:Petr odejde.`, 'a@0:Petr vaří.']);
undo();
eq('… Zpět', [where(0), where(1)], ['a@21:Petr odejde.', 'a@0:Petr vaří.']);
redo();
eq('… Znovu', where(0), `${ids()[3]}@0:Petr odejde.`);
await two();
mark('b', 'odejde');
select('a', 5, 'b', 5);
paste('EXT. LES - NOC\n\nTma.');
refresh();
eq('pasted over a selection of two paragraphs: joined, split, still on its words', where(), `${ids()[3]}@0:odejde`);
undo();
eq('… Zpět in one step', [ids(), where()], [['a', 'b', 'c'], 'b@5:odejde']);
{
  let k = 0;
  const r = insertAt([B('a', THREE)], { id: 'a', offset: 20 }, [B('s', 'Ze stashe.')], () => `x${k++}`);
  await load([B('a', THREE)]);
  mark('a', 'Petr odejde.');
  let told: string[] = [];
  sawChange = () => (told = [p.notes[0].blockId]);
  ed.replaceBlocks(r.script.map((b) => B(b.id, b.text, b.type)), undefined, false, undefined, undefined, r.move);
  sawChange = null;
  refresh();
  eq('returned from the stash: the marks are there before the change is told', told, [ids()[2]]);
  eq('an item of the stash returned into the middle', [texts()[1], where()], ['Ze stashe.', `${ids()[2]}@0:Petr odejde.`]);
  undo();
  eq('… Zpět', where(), 'a@21:Petr odejde.');
}

// A line pasted (or typed) over a selection of two paragraphs, then a mark put on the text, then Zpět.
await load([B('a', 'Tma. '), B('b', 'Petr a Petr')]);
mark('b', 'Petr', 1);
select('a', 5, 'b', 0);
paste('Prší a ');
refresh();
eq('a line pasted over the end of a paragraph: the marks of the next one behind it', [texts(), where()], [['Tma. Prší a Petr a Petr'], 'a@19:Petr']);
mark('a', 'Petr', 0);
undo();
eq('… Zpět: the one made since at its own word too', [where(0), where(1)], ['b@7:Petr', 'b@0:Petr']);
await load([B('a', 'Tma. '), B('b', 'Petr a Petr')]);
mark('b', 'Petr', 1);
select('a', 3, 'b', 5);
input('insertLineBreak');
refresh();
eq('Shift+Enter over a selection of two paragraphs', [texts(), where()], [['Tma\na Petr'], 'a@6:Petr']);
await load([B('a', 'Tma. '), B('b', 'Petr a Petr')]);
mark('b', 'Petr', 1);
select('a', 0, 'b', 5);
enter();
refresh();
eq('Enter over a selection from the start of a paragraph', where(), 'a@2:Petr');
undo();
eq('… Zpět', where(), 'b@7:Petr');

// ---- a collaborator writes into the paragraph between the steps
for (const at of ['before Zpět', 'before Znovu'] as const) {
  await load([B('a', 'Petr a Petr a Petr'), B('z', 'Konec.')]);
  mark('a', 'Petr', 1);
  select('a', 5);
  enter();
  refresh();
  const other = () => {
    ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a' ? { ...b, text: 'Jana a ' + b.text } : b)), true);
    refresh();
  };
  if (at === 'before Zpět') other();
  undo();
  if (at === 'before Znovu') {
    other();
    for (const m of [p.notes[0], p.research!.cites[0], p.bible.marks![0]]) Object.assign(m, { start: 14, end: 18 });
  }
  eq(`${at}: „Jana a “ written at the start: the mark at its own word`, [texts()[0], where()], ['Jana a Petr a Petr a Petr', 'a@14:Petr']);
  redo();
  eq('… Znovu', where(), `${ids()[1]}@2:Petr`);
  undo();
  eq('… Zpět', where(), 'a@14:Petr');
}

await load([B('a', THREE)]);
mark('a', 'Petr vaří.');
mark('a', 'Petr odejde.');
select('a', 21);
enter();
refresh();
ed.applyExternal(ed.getBlocks().map((b, i) => (i ? b : { ...b, text: 'Petr vaří. Tma. Jana spí. ' })), true);
refresh();
undo();
eq('… written between two marks: each at its own words', [texts(), where(0), where(1)], [['Petr vaří. Tma. Jana spí. Petr odejde.'], 'a@0:Petr vaří.', 'a@26:Petr odejde.']);
await load([B('a', 'Petr a Petr a Petr')]);
mark('a', 'Petr', 1);
select('a', 18);
enter();
refresh();
ed.applyExternal(ed.getBlocks().map((b, i) => (i ? b : { ...b, text: 'Jana a ' + b.text + ' Konec.' })), true);
for (const m of [p.notes[0], p.research!.cites[0], p.bible.marks![0]]) Object.assign(m, { start: 14, end: 18 });
undo();
eq('… in two places of a paragraph whose text did not move: its mark is not touched', where(), 'a@14:Petr');
await load([B('a', 'Petr a '), B('b', 'Petr a Petr')]);
mark('b', 'Petr', 0);
select('b', 0);
input('deleteContentBackward');
refresh();
undo();
ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a' ? { ...b, text: 'Jana a ' + b.text } : b)), true);
refresh();
redo();
eq('… before Znovu of a join: the mark at its own word', [texts(), where()], [['Jana a Petr a Petr a Petr'], 'a@14:Petr']);
await load([B('a', 'Tma. Ticho.'), B('b', 'Ona a Petr a Petr')]);
mark('b', 'Petr', 1);
select('a', 5, 'b', 4);
enter();
refresh();
eq('Enter over a selection of two paragraphs: the mark of the second', [texts(), where()], [['Tma. ', 'a Petr a Petr'], `${ids()[1]}@9:Petr`]);
undo();
eq('… Zpět', where(), 'b@13:Petr');

await load([B('a', 'Jana a Petr'), B('b', 'se Petr')]);
mark('a', 'Petr');
ed.applyExternal(ed.getBlocks().map((b) => (b.id === 'a' ? { ...b, text: 'Petr' } : b)), true);
select('b', 0);
input('deleteContentBackward');
refresh();
eq('a place from before what was typed, the same words joined there: the mark stays at its own', [texts(), where()], [['Petrse Petr'], 'a@0:Petr']);
undo();
eq('… Zpět', where(), 'a@0:Petr');

// ---- marks made since, marks in doubt
await load([B('a', THREE)]);
select('a', 21);
enter();
refresh();
mark(ids()[1], 'odejde');
undo();
eq('a mark put on the moved text since: goes back with it', where(), 'a@26:odejde');
redo();
eq('… and with it again', where(), `${ids()[1]}@5:odejde`);
await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
for (const m of [p.notes[0], p.research!.cites[0], p.bible.marks![0]]) m.quote = 'Něco jiného';
const doubt = JSON.stringify([p.notes, p.research!.cites, p.bible.marks]);
select('a', 21);
enter();
eq('a mark whose words are gone stays as it is', JSON.stringify([p.notes, p.research!.cites, p.bible.marks]), doubt);
await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
select('a', 21);
enter();
refresh();
p.notes[0].blockId = 'jinde';
undo();
eq('one moved elsewhere meanwhile (a colleague): it stays there', [p.notes[0].blockId, p.research!.cites[0].blockId], ['jinde', 'a']);

// ---- steps of the other histories: the citation (breakdown mark) made before the move is still the step's one
{
  await load([B('a', THREE)]);
  const before = [researchEntries(p), bdEntries(p)] as const;
  mark('a', 'Petr odejde.');
  const cite = diffResearch(before[0], researchEntries(p))!;
  const bd = diffBd(before[1], bdEntries(p))!;
  const edited = researchEntries(p);
  p.research!.cites[0].locator = 's. 12';
  const place = diffResearch(edited, researchEntries(p))!;
  select('a', 21);
  enter();
  refresh();
  const id = ids()[1];
  eq('Rešerše takes back the place in the source: the citation stays with its text', [applyResearchStep(p, place, 'undo'), p.research!.cites[0].locator, where()], [true, undefined, `${id}@0:Petr odejde.`]);
  eq('… the citation and the mark made before the move can be taken back', [applyResearchStep(p, cite, 'undo'), applyBdStep(p, bd, 'undo'), p.research!.cites.length, p.bible.marks?.length ?? 0], [true, true, 0, 0]);
  await load([B('a', THREE)]);
  mark('a', 'Petr odejde.');
  const was = researchEntries(p);
  p.research!.cites[0].locator = 's. 1';
  const s = diffResearch(was, researchEntries(p))!;
  p.research!.cites[0].locator = 's. 2';
  eq('… one changed otherwise is not', applyResearchStep(p, s, 'undo'), false);

  // Taken away while its text is in one paragraph, given back when it is in the other.
  await load([B('a', THREE)]);
  mark('a', 'Petr odejde.');
  select('a', 21);
  enter();
  refresh();
  const full = [researchEntries(p), bdEntries(p)] as const;
  p.research!.cites = [];
  delete p.bible.marks;
  const [goneCite, goneMark] = [diffResearch(full[0], researchEntries(p))!, diffBd(full[1], bdEntries(p))!];
  undo();
  eq('a citation and a mark deleted, the split taken back, then the deletion: with their text', [applyResearchStep(p, goneCite, 'undo'), applyBdStep(p, goneMark, 'undo'), where()], [true, true, 'a@21:Petr odejde.']);
  eq('… and Znovu deletes them again', [applyResearchStep(p, goneCite, 'redo'), applyBdStep(p, goneMark, 'redo'), p.research!.cites.length, anchoredMarks(p).length], [true, true, 0, 0]);
  applyResearchStep(p, goneCite, 'undo');
  applyBdStep(p, goneMark, 'undo');
  const whole = [researchEntries(p), bdEntries(p)] as const;
  p.research!.cites = [];
  (p.bible as { marks?: unknown }).marks = undefined;
  const [cite2, mark2] = [diffResearch(whole[0], researchEntries(p))!, diffBd(whole[1], bdEntries(p))!];
  redo();
  eq('… deleted before the split is made again, given back after it: with their text too', [applyResearchStep(p, cite2, 'undo'), applyBdStep(p, mark2, 'undo'), where()], [true, true, `${ids()[1]}@0:Petr odejde.`]);
  // … also when the same words are in the paragraph it was in.
  await load([B('a', 'Petr a Petr')]);
  mark('a', 'Petr', 1);
  select('a', 5);
  enter();
  refresh();
  undo();
  const both = [researchEntries(p), bdEntries(p)] as const;
  p.research!.cites = [];
  (p.bible as { marks?: unknown }).marks = undefined;
  const [cite3, mark3] = [diffResearch(both[0], researchEntries(p))!, diffBd(both[1], bdEntries(p))!];
  redo();
  eq('… the same words in the paragraph before too', [applyResearchStep(p, cite3, 'undo'), applyBdStep(p, mark3, 'undo'), where()], [true, true, `${ids()[1]}@2:Petr`]);
  const c = { id: 'c', blockId: 'a', start: 0, end: 1, quote: 'x', ref: 'r' };
  eq('a step that moved the mark itself is not put over another move', stepOverMove(JSON.stringify(c), JSON.stringify({ ...c, blockId: 'b' }), JSON.stringify({ ...c, blockId: 'd' })), null);
}

// ---- a shared project: the colleague writes into the note at the same time
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  await load([B('a', THREE)]);
  mark('a', 'Petr odejde.');
  const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
  const engine = (id: number) => {
    const e = new SyncEngine();
    e.doc.clientID = id;
    watchOverwrites(e, [REMOTE_ORIGIN]);
    return e;
  };
  const [A, C] = [engine(ca), engine(cb)];
  A.seed(p);
  Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A.doc), REMOTE_ORIGIN);
  let q = clone(C.read(newProject([])));
  select('a', 21);
  enter();
  refresh();
  A.pushBlocks(p.blocks);
  A.pushData(p);
  q.notes[0].text = 'Kolega: jinak.';
  q.notes[0].replies.push({ id: 'r1', author: 'Jan', created: '', text: 'Souhlas.' });
  C.pushData(q);
  for (let i = 0; i < 3; i++) {
    Y.applyUpdate(C.doc, Y.encodeStateAsUpdate(A.doc, Y.encodeStateVector(C.doc)), REMOTE_ORIGIN);
    Y.applyUpdate(A.doc, Y.encodeStateAsUpdate(C.doc, Y.encodeStateVector(A.doc)), REMOTE_ORIGIN);
    q = C.read(q);
    p = A.read(p);
    C.pushData(q);
    A.pushData(p);
  }
  const id = ids()[1];
  const shown = (x: Project) => [x.notes[0].text, x.notes[0].replies.length, x.notes[0].blockId, x.notes[0].start, x.research!.cites[0].blockId, x.bible.marks![0].blockId, (x.mergeConflicts ?? []).length];
  const want = ['Kolega: jinak.', 1, id, 0, id, id, 0];
  eq(`a colleague writes into the note while its text moves (${ca}/${cb}): both kept on both devices, no conflict`, [shown(p), shown(q)], [want, want]);
  eq('… and the text is once in the script', q.blocks.map((b) => b.text), p.blocks.map((b) => b.text));
}
// ---- the place of a mark is one whole when two versions meet
{
  const base = { id: 'x', blockId: 'a', start: 10, end: 14, quote: 'Petr' };
  const moved = { ...base, blockId: 'b', start: 0, end: 4, quote: 'Petr' };
  const typed = { ...base, start: 17, end: 21 };
  const elsewhere = { ...base, blockId: 'c', start: 2, end: 5, quote: 'etr' };
  for (const col of ['notes', 'rcite', 'bmark']) {
    eq(`${col}: moved by one, its paragraph written into by the other: the move, whole`, [mergeItem(col, 'x', '', base, moved, typed).value, mergeItem(col, 'x', '', base, typed, moved).value], [moved, moved]);
    eq(`${col}: moved by both: one of them, whole`, mergeItem(col, 'x', '', base, elsewhere, moved).value, elsewhere);
  }
  eq('two edits in one paragraph as before', mergeItem('notes', 'x', '', base, typed, { ...base, text: 'Nové' }).value, { ...typed, text: 'Nové' });
}

// ---- typing moves nothing, and the app is wired as here
await load([B('a', THREE)]);
mark('a', 'Petr odejde.');
moves = 0;
elOf('a').firstChild!.nodeValue = 'Ale ' + THREE;
input('insertText');
root.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: 'Ale ' }));
await settle();
refresh();
eq('typing does not look for marks', [moves, texts()], [0, ['Ale ' + THREE]]);
select('a', 4, 'a', 6);
enter();
refresh();
eq('… Enter does, once (over a selection too)', moves, 1);
eq('the editor told of its changes', changes > 0, true);
{
  const { readFileSync } = await import('node:fs');
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r/g, '');
  const wired = main.slice(main.indexOf('  textMoved: (move) => {'), main.indexOf('  // Formatting (#353): the bar follows'));
  eq('main.ts: the marks of the open project go with the text, back and again', [wired.split('moveMarks(state.project, move').length, wired.includes('done.back(state.project, on)'), wired.includes('moveMarks(state.project, move, on)')], [3, true, true]);
  const change = main.slice(main.indexOf('    cloud.localEdit();\n'), main.indexOf('    scheduleRefresh();\n', main.indexOf('    cloud.localEdit();\n')));
  eq('main.ts: they are sent with it', change.includes('if (marksMoved) cloud.sendSoon();'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
