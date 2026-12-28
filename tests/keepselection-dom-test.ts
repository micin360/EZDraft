// What is selected in the script stays selected while a colleague writes (#823, D-270): the real ScriptEditor, their changes
// as main.ts brings them (applyExternal), the selection made forwards and backwards.
import { settle } from './dom-setup';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ScriptEditor } = await import('../src/editor');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const root = document.body.appendChild(document.createElement('div'));
root.contentEditable = 'true';
root.tabIndex = 0;
const ed = new ScriptEditor(root, { change() {}, caret() {} });
const START = (): Block[] => [
  B('s1', 'INT. DŮM - NOC', 'scene'), B('a1', 'Hodiny tikají na stěně.'), B('c1', 'PETR', 'character'), B('d1', 'Kdo je tam?', 'dialogue'),
  B('s2', 'EXT. LES - DEN', 'scene'), B('a2', 'Vítr fouká mezi stromy.'), B('a3', 'Ptáci letí na jih.'), B('s3', 'INT. SKLEP - RÁNO', 'scene'), B('a4', 'Tma.'),
];
const load = async (blocks = START()) => {
  ed.load(blocks);
  await settle();
};
const node = (id: string, offset: number): [Node, number] => {
  const el = root.querySelector<HTMLElement>(`[data-id="${id}"]`)!;
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let left = offset;
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const len = (n.nodeValue ?? '').length;
    if (left <= len) return [n, left];
    left -= len;
  }
  return [el, 0];
};
type At = [id: string, offset: number];
const select = (a: At, f: At = a) => {
  root.focus();
  getSelection()!.setBaseAndExtent(...node(...a), ...node(...f));
};
/** The anchor and the focus, as paragraphs and offsets. */
const sel = () => {
  const p = ed.selectionPoints();
  return p && [p.a.id, p.a.offset, p.b.id, p.b.offset];
};
const words = () => ed.selectionSpans().map((s) => ed.getBlock(s.blockId)!.text.slice(s.start, s.end)).join('|');
const theirs = (edit: (b: Block[]) => Block[]) => ed.applyExternal(edit(ed.getBlocks()), true);
const write = (id: string, f: (t: string) => string) => (l: Block[]) => l.map((b) => (b.id === id ? { ...b, text: f(b.text) } : b));
const without = (...ids: string[]) => (l: Block[]) => l.filter((b) => !ids.includes(b.id));
const moveAfter = (after: string, ...ids: string[]) => (l: Block[]) => {
  const rest = l.filter((b) => !ids.includes(b.id));
  const at = rest.findIndex((b) => b.id === after) + 1;
  return [...rest.slice(0, at), ...l.filter((b) => ids.includes(b.id)), ...rest.slice(at)];
};
/** Enter pressed in a paragraph: its end is a new one. */
const split = (id: string, at: number, fresh = 'new') => (l: Block[]) => l.flatMap((b) => (b.id === id ? [{ ...b, text: b.text.slice(0, at) }, { ...b, id: fresh, text: b.text.slice(at).replace(/^ +/, '') }] : [b]));
/** A paragraph joined to the one above it. */
const join = (id: string) => (l: Block[]) => l.flatMap((b, i) => (b.id === id ? [] : l[i + 1]?.id === id ? [{ ...b, text: b.text + l[i + 1].text }] : [b]));

const ONE: [At, At] = [['a1', 7], ['a1', 13]]; // tikají
const MANY: [At, At] = [['a1', 7], ['d1', 3]];
const SCENES: [At, At] = [['a1', 14], ['a3', 5]];
type Case = [what: string, sel: [At, At], edit: (l: Block[]) => Block[], a: At, f: At, words?: string];
const CASES: Case[] = [
  ['in another scene, one paragraph selected', ONE, write('a4', (t) => t + ' Kape voda.'), ...ONE, 'tikají'],
  ['in another scene, paragraphs selected', MANY, write('a4', () => 'Světlo.'), ...MANY],
  ['in another scene, scenes selected', SCENES, write('a4', () => 'Světlo.'), ...SCENES],
  ['before it in the same paragraph', ONE, write('a1', (t) => 'Staré ' + t), ['a1', 13], ['a1', 19], 'tikají'],
  ['right before it', ONE, write('a1', (t) => t.replace('tik', 'potichu tik')), ['a1', 15], ['a1', 21], 'tikají'],
  ['right after it', ONE, write('a1', (t) => t.replace('tikají', 'tikají pomalu')), ...ONE, 'tikají'],
  ['the same letter right before it', ONE, write('a1', (t) => t.replace('tik', 'ttik')), ['a1', 8], ['a1', 14], 'tikají'],
  ['after it in the same paragraph', ONE, write('a1', (t) => t + ' Dům spí.'), ...ONE, 'tikají'],
  ['on both sides of it at once', ONE, write('a1', (t) => 'Jen ' + t + ' Dál nic.'), ['a1', 11], ['a1', 17], 'tikají'],
  ['inside it', ONE, write('a1', (t) => t.replace('tikají', 'tik xx ají')), ['a1', 7], ['a1', 17], 'tik xx ají'],
  ['a part of it deleted', ONE, write('a1', (t) => t.replace('tikají na', 'tik')), ['a1', 7], ['a1', 10], 'tik'],
  ['all of it deleted: a caret there', ONE, write('a1', (t) => t.replace('tikají ', '')), ['a1', 7], ['a1', 7]],
  ['before the start of more paragraphs', MANY, write('a1', (t) => 'Ty ' + t), ['a1', 10], ['d1', 3]],
  ['before the end of more paragraphs', MANY, write('d1', (t) => 'No ' + t), ['a1', 7], ['d1', 6]],
  ['a paragraph put inside', MANY, (l) => l.flatMap((b) => (b.id === 'c1' ? [B('n1', 'Ticho.'), b] : [b])), ...MANY],
  ['a paragraph put above', MANY, (l) => [B('n1', 'Titulky.'), ...l], ...MANY],
  ['a paragraph inside deleted', MANY, without('c1'), ...MANY],
  ['the paragraph with the start deleted', MANY, without('a1'), ['c1', 0], ['d1', 3], 'PETR|Kdo'],
  ['the paragraph with the end deleted', MANY, without('d1'), ['a1', 7], ['c1', 4]],
  ['a whole scene with the end deleted', SCENES, without('s2', 'a2', 'a3'), ['a1', 14], ['d1', 11]],
  ['all selected paragraphs deleted: a caret there', MANY, without('a1', 'c1', 'd1'), ['s2', 0], ['s2', 0]],
  ['the last paragraphs, selected, deleted: a caret at the end', [['s3', 5], ['a4', 2]], without('s3', 'a4'), ['a3', 18], ['a3', 18]],
  ['the paragraph with the start moved away', MANY, moveAfter('a3', 'a1'), ['c1', 0], ['d1', 3]],
  ['the paragraph with the end moved away', MANY, moveAfter('a3', 'd1'), ['a1', 7], ['c1', 4]],
  ['the paragraph with the end moved above', MANY, moveAfter('s1', 'd1'), ['a1', 7], ['c1', 4]],
  ['a paragraph from the middle moved under it', MANY, moveAfter('a3', 'c1'), ...MANY],
  ['a paragraph from the middle moved above it', MANY, moveAfter('s1', 'c1'), ...MANY],
  ['one not selected moved into it: the longer part', MANY, moveAfter('a1', 'a2'), ['a1', 7], ['a1', 23], 'tikají na stěně.'],
  ['all selected, a scene moved', [['s1', 0], ['a4', 4]], moveAfter('a4', 's2', 'a2', 'a3'), ['s1', 0], ['a3', 18]],
  ['all selected, the first scene moved to the end', [['s1', 0], ['a4', 4]], moveAfter('a4', 's1', 'a1', 'c1', 'd1'), ['s2', 0], ['d1', 11]],
  ['only a mark at the end of it, joined to the one above', [['d1', 10], ['d1', 11]], join('d1'), ['c1', 14], ['c1', 15], '?'],
  ['selected from the end of a line, which is written into', [['a1', 23], ['d1', 3]], write('a1', (t) => 'Staré ' + t), ['a1', 29], ['d1', 3]],
  ['selected from the end of a line, the next one deleted', [['a1', 23], ['d1', 3]], without('c1'), ['a1', 23], ['d1', 3]],
  ['only the end of a line selected', [['a1', 23], ['c1', 0]], write('a1', (t) => 'Staré ' + t), ['a1', 29], ['c1', 0]],
  ['selected from the end of a line, an empty new one instead of the next', [['a1', 23], ['d1', 3]], (l) => l.map((b) => (b.id === 'c1' ? { ...b, id: 'new', text: '' } : b)), ['a1', 23], ['d1', 3]],
  ['selected from the end of a line, only marks instead of the next', [['a1', 23], ['d1', 3]], (l) => l.map((b) => (b.id === 'c1' ? { ...b, id: 'new', text: '…' } : b)), ['a1', 23], ['d1', 3]],
  ['the paragraph with the start put before the text of the one above', [['a3', 0], ['s3', 4]], (l) => without('a3')(write('a2', (t) => 'Ptáci letí na jih. ' + t)(l)), ['s3', 0], ['s3', 4], 'INT.'],
  ['deleted from the one above into the first selected paragraph', [['a3', 0], ['s3', 4]], (l) => without('a3')(write('a2', () => 'Vítr letí na jih.')(l)), ['a2', 5], ['s3', 4], 'letí na jih.|INT.'],
  ['the text of the first selected paragraph deleted', [['a1', 0], ['d1', 3]], write('a1', () => ''), ['a1', 0], ['d1', 3]],
  ['its whole scene moved', MANY, moveAfter('a3', 's1', 'a1', 'c1', 'd1'), ...MANY],
  ['the type of the paragraph with the start changed', MANY, (l) => l.map((b) => (b.id === 'a1' ? { ...b, type: 'transition' as const } : b)), ...MANY],
  ['the paragraph with the end made a parenthetical', MANY, (l) => l.map((b) => (b.id === 'd1' ? { ...b, type: 'parenthetical' as const, text: `(${b.text})` } : b)), ['a1', 7], ['d1', 4]],
  ['a whole paragraph selected, made a parenthetical', [['d1', 0], ['d1', 11]], (l) => l.map((b) => (b.id === 'd1' ? { ...b, type: 'parenthetical' as const, text: `(${b.text})` } : b)), ['d1', 1], ['d1', 12], 'Kdo je tam?'],
  ['its paragraph split before it', ONE, split('a1', 6), ['new', 0], ['new', 6], 'tikají'],
  ['its paragraph split inside it', ONE, split('a1', 10), ['a1', 7], ['new', 3], 'tik|ají'],
  ['its paragraph split after it', ONE, split('a1', 13), ...ONE, 'tikají'],
  ['the last selected paragraph split before the end', MANY, split('d1', 1), ['a1', 7], ['new', 2]],
  ['its paragraph joined to the one above', [['a3', 6], ['a3', 10]], join('a3'), ['a2', 29], ['a2', 33], 'letí'],
  ['the paragraph with the end joined to the one above', [['a2', 5], ['a3', 5]], join('a3'), ['a2', 5], ['a2', 28]],
  ['the paragraph with the start joined to the one above', [['a3', 6], ['s3', 4]], join('a3'), ['a2', 29], ['s3', 4]],
  ['written into and split at once', ONE, (l) => split('a1', 6)(l).map((b) => (b.id === 'new' ? { ...b, text: 'Pomalu ' + b.text } : b.id === 'a1' ? { ...b, text: 'Dvoje hodiny' } : b)), ['new', 7], ['new', 13], 'tikají'],
  ['the paragraph with the end deleted, the one before it split', [['a2', 5], ['a3', 5]], (l) => split('a2', 11)(without('a3')(l)), ['a2', 5], ['new', 12]],
  ['the last selected paragraph joined to the one above, selected to its end', [['a2', 5], ['a3', 18]], join('a3'), ['a2', 5], ['a2', 41]],
  ['the next one joined to it, selected from its end', [['a2', 23], ['s3', 4]], join('a3'), ['a2', 23], ['s3', 4]],
  ['deleted from the first selected paragraph into the unselected rest of the last', [['a2', 5], ['a3', 5]], (l) => without('a3')(write('a2', () => 'Vítr fouká na jih.')(l)), ['a2', 5], ['a2', 11], 'fouká '],
  ['a whole paragraph selected, deleted from its middle into the next one', [['a2', 0], ['a2', 23]], (l) => without('a3')(write('a2', () => 'Vítr fouká na jih.')(l)), ['a2', 0], ['a2', 11], 'Vítr fouká '],
  ['joined and written into at once', [['a2', 5], ['a3', 5]], (l) => write('a2', (t) => t.replace('fouká', 'silně fouká'))(join('a3')(l)), ['a2', 11], ['a2', 34], 'fouká mezi stromy.Ptáci'],
  ['split twice at once', [['a2', 7], ['a2', 15]], (l) => split('new', 5, 'new2')(split('a2', 5)(l)), ['new', 2], ['new2', 4], 'uká|mezi'],
  ['the paragraph with the start deleted, the one above written into at once', [['a3', 6], ['s3', 4]], (l) => without('a3')(write('a2', (t) => t.replace('fouká', 'silně fouká'))(l)), ['s3', 0], ['s3', 4], 'INT.'],
  ['its paragraph replaced by a new one with the same text', [['a3', 6], ['s3', 4]], (l) => l.map((b) => (b.id === 'a3' ? { ...b, id: 'new' } : b)), ['new', 6], ['s3', 4]],
  ['the first paragraphs replaced by new ones with the same texts', [['s1', 0], ['c1', 2]], (l) => l.map((b) => (b.id === 's1' || b.id === 'a1' ? { ...b, id: `new-${b.id}` } : b)), ['new-s1', 0], ['c1', 2], 'INT. DŮM - NOC|Hodiny tikají na stěně.|PE'],
  ['… only them selected', [['s1', 5], ['a1', 6]], (l) => l.map((b) => (b.id === 's1' || b.id === 'a1' ? { ...b, id: `new-${b.id}` } : b)), ['new-s1', 5], ['new-a1', 6], 'DŮM - NOC|Hodiny'],
  ['selected from the end of a line, its paragraph replaced by a new one with the same text', [['a1', 23], ['c1', 2]], (l) => l.map((b) => (b.id === 'a1' ? { ...b, id: 'new' } : b)), ['new', 23], ['c1', 2]],
  ['a paragraph in the middle written into', MANY, write('c1', () => 'PETR (V.O.)'), ...MANY],
  ['whole lines up to the next paragraph, which is written into', [['s1', 0], ['s2', 0]], write('s2', (t) => 'X' + t), ['s1', 0], ['s2', 0]],
];
for (const [what, [a, f], edit, na, nf, text] of CASES)
  for (const back of [false, true]) {
    await load();
    if (back) select(f, a);
    else select(a, f);
    theirs(edit);
    eq(`${what}${back ? ', selected backwards' : ''}`, [sel(), ...(text === undefined ? [] : [words()])], [back ? [...nf, ...na] : [...na, ...nf], ...(text === undefined ? [] : [text])]);
  }

// ---- a caret alone: as before
for (const [what, at, edit, to] of [
  ['before it', ['a1', 7], write('a1', (t) => 'Staré ' + t), ['a1', 13]],
  ['right at it', ['a1', 7], write('a1', (t) => t.replace('tik', 'potichu tik')), ['a1', 7]],
  ['elsewhere', ['a1', 7], write('a4', () => 'Světlo.'), ['a1', 7]],
  ['its paragraph deleted', ['a1', 7], without('a1'), ['c1', 0]],
] as [string, At, (l: Block[]) => Block[], At][]) {
  await load();
  select(at);
  theirs(edit);
  eq(`a caret, a colleague writes: ${what}`, sel(), [...to, ...to]);
}

// ---- not touched when nothing under it changed (it may be just being made with the mouse)
{
  const s = Object.getPrototypeOf(getSelection()!) as Record<string, (...a: unknown[]) => unknown>;
  const calls: string[] = [];
  const own: [string, (...a: unknown[]) => unknown][] = ['setBaseAndExtent', 'addRange', 'removeAllRanges', 'collapse', 'extend'].map((k) => [k, s[k]]);
  await load();
  for (const [a, f] of [ONE, MANY, [ONE[1], ONE[0]], [ONE[0], ONE[0]]] as [At, At][]) {
    select(a, f);
    for (const [k, f0] of own) s[k] = function (this: unknown, ...x: unknown[]) { calls.push(k); return f0.apply(this, x); };
    for (let i = 0; i < 5; i++) theirs(write('a4', (t) => t + '.'));
    theirs((l) => [...l, B(`z${calls.length}${a}${f}`, 'Konec.')]);
    for (const [k, f0] of own) s[k] = f0;
    eq(`written elsewhere: the selection is not set again (${a}–${f})`, [calls.splice(0), sel()], [[], [...a, ...f]]);
  }
}

// ---- formatting: theirs on the paragraph with an end, the page breaks drawn again
await load();
select(['a1', 7], ['d1', 3]);
ed.applyExternal(ed.getBlocks(), true, [{ blockId: 'a1', start: 0, end: 10, kind: 'bold' }, { blockId: 'd1', start: 1, end: 6, kind: 'italic' }] as never);
eq('their formatting of both paragraphs with an end', sel(), ['a1', 7, 'd1', 3]);
{
  const page = (offset: number) => ({ breaks: new Map(), splits: new Map([[1, [{ offset, page: 2, pad: 0 }]]]), linesPerPage: 50, lastUsed: 1 }) as never;
  ed.applyPagination(page(9));
  ed.applyPagination(page(4));
  eq('a page break drawn again in the first of the selected paragraphs', [sel(), root.querySelectorAll('.pg-split').length], [['a1', 7, 'd1', 3], 1]);
}

// ---- what is done with the selection after it
let clip: Record<string, string> = {};
const fire = (type: 'copy' | 'cut' | 'paste') => {
  if (type !== 'paste') clip = {};
  const ev = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(ev, 'clipboardData', { value: { setData: (t: string, v: string) => (clip[t] = v), getData: (t: string) => clip[t] ?? '' } });
  root.dispatchEvent(ev);
};
const input = (data: string) => root.dispatchEvent(new InputEvent('beforeinput', { inputType: 'insertText', data, bubbles: true, cancelable: true }));
const rows = () => ed.getBlocks().map((b) => `${b.id.length > 3 ? '*' : b.id}|${b.text}`);
const typesElsewhere = write('a4', (t) => t + ' Kape voda.');
for (const back of [false, true]) {
  const how = back ? ' (selected backwards)' : '';
  const pick = (a: At, f: At) => (back ? select(f, a) : select(a, f));
  await load();
  pick(['s1', 0], ['s2', 0]);
  const whole = rows();
  theirs(typesElsewhere);
  fire('cut');
  eq(`Ctrl+X right after a colleague wrote: the scene is cut${how}`, [clip['text/plain']?.startsWith('INT. DŮM - NOC'), rows()], [true, ['s1|', ...whole.slice(4, 8), 'a4|Tma. Kape voda.']]);
  theirs(write('a4', (t) => t + ' Kdosi jde.'));
  select(['a4', 26]);
  fire('paste');
  theirs(write('a2', (t) => 'Studený v' + t.slice(1)));
  eq(`… written between Ctrl+X and Ctrl+V and after it: the scene is there once, with its ids${how}`, rows(), ['s2|EXT. LES - DEN', 'a2|Studený vítr fouká mezi stromy.', 'a3|Ptáci letí na jih.', 's3|INT. SKLEP - RÁNO', 'a4|Tma. Kape voda. Kdosi jde.', 's1|INT. DŮM - NOC', 'a1|Hodiny tikají na stěně.', 'c1|PETR', 'd1|Kdo je tam?']);

  await load();
  pick(['a1', 7], ['d1', 3]);
  theirs(write('a1', (t) => 'Staré ' + t));
  fire('copy');
  eq(`Ctrl+C: what is selected${how}`, [clip['text/plain'], rows()[1]], ['tikají na stěně.\n\nPETR\nKdo', 'a1|Staré Hodiny tikají na stěně.']);

  await load();
  pick(...ONE);
  theirs(write('a1', (t) => 'Staré ' + t));
  ed.toggleFormat('bold');
  eq(`bold: on the selected word, which stays selected${how}`, [ed.getTextMarks().map((m) => [m.blockId, m.start, m.end, m.kind]), words()], [[['a1', 13, 19, 'bold']], 'tikají']);

  await load();
  pick(['a1', 7], ['d1', 4]);
  theirs(typesElsewhere);
  input('N');
  eq(`written over it: replaced${how}`, rows().slice(0, 3), ['s1|INT. DŮM - NOC', 'a1|Hodiny Nje tam?', 's2|EXT. LES - DEN']);

  await load();
  pick(['a2', 0], ['a2', 4]);
  theirs(write('a2', (t) => 'Ten ' + t));
  root.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', code: 'Tab', bubbles: true, cancelable: true }));
  eq(`Tab: the type of its paragraph${how}`, [ed.getBlock('a2')?.type !== 'action', ed.getBlocks().filter((b) => b.type !== START().find((x) => x.id === b.id)?.type).length], [true, 1]);
}

// ---- the focus elsewhere (a menu, a button): the selection follows, the focus stays
await load();
select(['a1', 13], ['a1', 7]);
const button = document.body.appendChild(document.createElement('button'));
button.focus();
theirs(write('a1', (t) => 'Staré ' + t));
eq('the focus on a button: the same words selected, the focus stays', [words(), document.activeElement === button], ['tikají', true]);
theirs(write('a1', (t) => 'Moje ' + t));
root.focus();
eq('… and backwards again when the focus is back', sel(), ['a1', 24, 'a1', 18]);

// ---- a menu or a panel comes back to a range kept meanwhile
for (const back of [false, true]) {
  await load();
  select(...((back ? [['d1', 3], ['a1', 7]] : MANY) as [At, At]));
  const range = ed.keepRange()!;
  button.focus();
  theirs(write('a1', (t) => 'Staré ' + t));
  theirs(write('d1', (t) => 'No ' + t));
  getSelection()!.removeAllRanges();
  eq(`the range kept for a menu${back ? ', backwards' : ''}`, [ed.restoreSelection(range), sel(), document.activeElement === root], [true, back ? ['d1', 6, 'a1', 13] : ['a1', 13, 'd1', 6], true]);
}

// ---- a panel's change in the script (replaceBlocks): the selection stays; with a paragraph to go to, the caret is there
await load();
select(...MANY);
ed.replaceBlocks(moveAfter('a3', 's1', 'a1', 'c1', 'd1')(ed.getBlocks()));
eq('a scene moved by a panel: what is selected stays', sel(), ['a1', 7, 'd1', 3]);
ed.replaceBlocks(moveAfter('s1', 'a4')(ed.getBlocks()), 'a4');
eq('… moved with a paragraph to go to: the caret there', sel(), ['a4', 0, 'a4', 0]);
{
  // A range kept, its paragraph drawn again by a page break and by formatting, then deleted.
  await load();
  select(['a1', 7], ['a1', 13]);
  const range = ed.keepRange()!;
  ed.toggleFormat('bold');
  ed.applyPagination({ breaks: new Map(), splits: new Map([[1, [{ offset: 9, page: 2, pad: 0 }]]]), linesPerPage: 50, lastUsed: 1 } as never);
  select(['a4', 0]);
  ed.restoreSelection(range);
  eq('a kept range, its paragraph drawn again', sel(), ['a1', 7, 'a1', 13]);
  theirs(without('a1'));
  ed.restoreSelection(range);
  eq('… deleted: a caret in its place', sel(), ['c1', 0, 'c1', 0]);
}
{
  await load();
  select(...MANY);
  root.contentEditable = 'false';
  root.blur();
  theirs(write('a1', (t) => 'Staré ' + t));
  eq('a script only to read: what is selected stays', sel(), ['a1', 13, 'd1', 3]);
  root.contentEditable = 'true';
}

// ---- „Jen piš dál“: the first writable paragraph, selected, deleted by a colleague
{
  await load();
  select(['s2', 0]);
  ed.setWriteLock(true);
  select(['s2', 0], ['a4', 2]);
  theirs(without('s2'));
  document.dispatchEvent(new Event('selectionchange'));
  eq('the lock stays, what is selected too', [ed.writeLocked, sel()], [true, ['a2', 0, 'a4', 2]]);
  ed.setWriteLock(false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
