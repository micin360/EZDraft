// Formátování textu (#353, D-175): the pure core – spans move with every edit (typing takes the format of the
// character before it), add / remove / clear, pending formats, slicing and joining (Enter, merging elements),
// runs, the project's marks by element and their validation (files and collaborators are never trusted).
import {
  addMark,
  clearMarks,
  cleanTextMarks,
  covers,
  diffText,
  flatMarks,
  formatAt,
  fromRuns,
  groupMarks,
  insertSpans,
  joinSpans,
  MARK_LIMITS,
  removeMark,
  sameSpans,
  shift,
  shiftMany,
  sliceSpans,
  tidy,
  toRuns,
  typingFormat,
  type Span,
  type TextMark,
} from '../src/textmarks';
import { normalizeProject } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const b = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const it = (s: number, e: number): Span => ({ s, e, k: 'italic' });
const hl = (s: number, e: number, c: 'yellow' | 'green' = 'yellow'): Span => ({ s, e, k: 'highlight', c });

// ---- tidy: the one canonical form
{
  eq('T1 touching spans of a kind are joined', tidy([b(0, 2), b(2, 4)], 10), [b(0, 4)]);
  eq('T2 overlapping ones too', tidy([b(0, 3), b(1, 5)], 10), [b(0, 5)]);
  eq('T3 clipped to the text, empty ones dropped', tidy([b(3, 20), b(5, 5), b(-2, 1)], 8), [b(0, 1), b(3, 8)]);
  eq('T4 a later highlight wins over an earlier one where they meet', tidy([hl(0, 6), hl(3, 9, 'green')], 10), [hl(0, 3), hl(3, 9, 'green')]);
  eq('T4b one inside an earlier one, then one after it (still inside the first): no overlap', tidy([hl(0, 10), hl(2, 4, 'green'), hl(5, 6, 'green')], 10), [hl(0, 2), hl(2, 4, 'green'), hl(4, 5), hl(5, 6, 'green'), hl(6, 10)]);
  eq('T5 unknown kinds and colours dropped', tidy([{ s: 0, e: 2, k: 'blink' as never }, { s: 0, e: 2, k: 'highlight', c: 'red' as never }], 5), []);
  eq('T6 kinds in their order (bold, italic, …, highlight)', tidy([hl(0, 1), it(0, 1), b(0, 1)], 3), [b(0, 1), it(0, 1), hl(0, 1)]);
}

// ---- shift: every kind of edit
{
  const t = 'Petr sedí.';
  const s = [b(0, 4)]; // „Petr“
  eq('S1 typing after a bold word takes bold', shift(s, t, 'Petrus sedí.'), [b(0, 6)]);
  eq('S2 typing at the start takes the format of the character after it', shift(s, t, 'Já Petr sedí.'), [b(0, 7)]);
  eq('S3 typing after the format (one space later) does not', shift(s, t, 'Petr tiše sedí.'), [b(0, 4)]);
  eq('S4 deleting inside shrinks it', shift(s, t, 'Pr sedí.'), [b(0, 2)]);
  eq('S5 deleting all of it removes it', shift(s, t, ' sedí.'), []);
  eq('S6 text before it moves it', shift([b(5, 9)], t, 'Pan Petr sedí.'), [b(9, 13)]);
  eq('S7 replacing a selection takes the format of its first character', shift([b(0, 2)], 'abcdef', 'aXYZef'), [b(0, 4)]);
  eq('S8 replacing past the format end: the new text keeps its first character’s', shift([b(2, 4)], 'abcdef', 'abXYZ'), [b(2, 5)]);
  eq('S9 pending: Ctrl+B with no selection – the typed text is bold', shift([], 'ab', 'abcd', { bold: true }), [b(2, 4)]);
  // Repeated characters: where the caret is decides which one was typed / deleted (G4).
  eq('S9b Backspace after the bold „n“ of „Anna“: the bold one is gone', shift([b(1, 2)], 'Anna', 'Ana', null, 1), []);
  eq('S9c … deleting the plain one keeps the bold', shift([b(1, 2)], 'Anna', 'Ana', null, 2), [b(1, 2)]);
  eq('S9d typing „t“ right after bold „bold“ in „boldtext“: bold', shift([b(0, 4)], 'boldtext', 'boldttext', null, 5), [b(0, 5)]);
  eq('S9e Ctrl+B at the start of „aa“: the first one typed is bold', shift([], 'aa', 'aaa', { bold: true }, 1), [b(0, 1)]);
  eq('S9f a caret that doesn’t fit the edit is ignored (as without it, never a larger region)', shift([b(0, 3)], 'abc', 'abcd', null, 0), [b(0, 4)]);
  // Several places changed at once (a panel's rename): the formatting between them stays on its words (G4).
  const t2 = 'PETR vidí Janu a PETR odchází.';
  const r2 = 'PAVEL vidí Janu a PAVEL odchází.';
  const sp2 = [b(5, 9), it(10, 14)]; // „vidí“, „Janu“
  const got2 = shiftMany(sp2, t2, r2);
  eq('S10 two renamed words: the bold and italic between them stay on „vidí“ and „Janu“', got2.map((m) => [m.k, r2.slice(m.s, m.e)]), [['bold', 'vidí'], ['italic', 'Janu']]);
  eq('S10b … while a plain shift loses them (one region over both)', shift(sp2, t2, r2).map((m) => r2.slice(m.s, m.e)).join('|') === 'vidí|Janu', false);
  eq('S10c one place: the same as shift', shiftMany([b(0, 4)], 'Petr sedí.', 'Petrus sedí.'), shift([b(0, 4)], 'Petr sedí.', 'Petrus sedí.'));
  eq('S10d nothing in common: the same as shift', shiftMany([b(0, 2)], 'ab cd', 'xy'), shift([b(0, 2)], 'ab cd', 'xy'));
  eq('S10 pending off: typing after bold stays plain', shift([b(0, 2)], 'ab', 'abcd', { bold: false }), [b(0, 2)]);
  eq('S11 pending highlight', shift([], 'ab', 'abc', { highlight: 'green' }), [hl(2, 3, 'green')]);
  eq('S12 the same text: only tidied', shift([b(0, 2), b(2, 3)], 'abc', 'abc'), [b(0, 3)]);
  eq('S13 into an empty text: nothing to take over', shift([], '', 'abc'), []);
  eq('S14 diffText: one changed region', diffText('abcdef', 'abXdef'), { p: 2, oldEnd: 3, newEnd: 3 });
}

// ---- add / remove / clear / covers
{
  eq('A1 add bold', addMark([], 10, 2, 5, 'bold'), [b(2, 5)]);
  eq('A2 add next to it joins', addMark([b(2, 5)], 10, 5, 7, 'bold'), [b(2, 7)]);
  eq('A3 a highlight replaces another colour there', addMark([hl(0, 10)], 10, 3, 6, 'highlight', 'green'), [hl(0, 3), hl(3, 6, 'green'), hl(6, 10)]);
  eq('A4 a highlight without a valid colour is not added', addMark([], 10, 0, 3, 'highlight', 'red' as never), []);
  eq('A5 remove from the middle splits', removeMark([b(0, 10)], 10, 3, 6, 'bold'), [b(0, 3), b(6, 10)]);
  eq('A6 remove one kind keeps the others', removeMark([b(0, 5), it(0, 5)], 10, 0, 5, 'bold'), [it(0, 5)]);
  eq('A7 clear removes every kind there', clearMarks([b(0, 10), it(2, 8), hl(0, 10)], 10, 2, 8), [b(0, 2), b(8, 10), hl(0, 2), hl(8, 10)]);
  eq('A8 covers: the whole range has it', covers([b(0, 3), b(3, 6)], 1, 5, 'bold'), true);
  eq('A9 covers: a gap', covers([b(0, 2), b(3, 6)], 1, 5, 'bold'), false);
  eq('A10 covers: an empty range never', covers([b(0, 6)], 2, 2, 'bold'), false);
  eq('A11 covers a colour', [covers([hl(0, 5)], 0, 5, 'highlight', 'yellow'), covers([hl(0, 5)], 0, 5, 'highlight', 'green')], [true, false]);
  eq('A12 formatAt', formatAt([b(0, 3), hl(2, 5)], 2), { bold: true, highlight: 'yellow' });
  eq('A13 typingFormat: the character before; at the start the one after', [typingFormat([b(0, 3)], 5, 3), typingFormat([b(0, 3)], 5, 0), typingFormat([b(1, 3)], 5, 0)], [{ bold: true }, { bold: true }, {}]);
}

// ---- slicing and joining (Enter, Backspace at an element start, paste)
{
  eq('J1 slice: relative to the piece', sliceSpans([b(2, 8)], 5, 10), [b(0, 3)]);
  eq('J2 join: the second text moved by the first one’s length', joinSpans([b(0, 2)], 4, [b(0, 1), it(1, 3)], 3), [b(0, 2), b(4, 5), it(5, 7)]);
  eq('J3 join of touching formats makes one', joinSpans([b(2, 4)], 4, [b(0, 2)], 3), [b(2, 6)]);
  eq('J4 insert: the pasted formats replace any there', insertSpans([b(0, 10)], 10, 5, 3, [it(0, 3)]), [b(0, 5), b(8, 13), it(5, 8)]);
  const t = 'Petr sedí a čte.';
  const spans = [b(0, 4), it(5, 16)];
  const at = 9;
  const joined = joinSpans(sliceSpans(spans, 0, at), at, sliceSpans(spans, at, t.length), t.length - at);
  eq('J5 split then joined again: the same', sameSpans(joined, tidy(spans, t.length)), true);
}

// ---- runs (drawing, printing, export)
{
  const runs = toRuns('abcdef', [b(0, 4), it(2, 6)]);
  eq('R1 runs of one format each', runs, [{ t: 'ab', f: { bold: true } }, { t: 'cd', f: { bold: true, italic: true } }, { t: 'ef', f: { italic: true } }]);
  eq('R2 fromRuns is the inverse', fromRuns(runs), [b(0, 4), it(2, 6)]);
  eq('R3 no spans: one plain run; no text: none', [toRuns('abc', []), toRuns('', [b(0, 1)])], [[{ t: 'abc', f: {} }], []]);
}

// ---- the project's marks by element, validation
{
  const blocks = [
    { id: 'a', text: 'Petr sedí.' },
    { id: 'b', text: 'Ahoj.' },
  ];
  const marks: TextMark[] = [
    { blockId: 'a', start: 0, end: 4, kind: 'bold' },
    { blockId: 'b', start: 0, end: 5, kind: 'highlight', color: 'green' },
  ];
  const by = groupMarks(marks);
  eq('P1 grouped by element', [by.get('a'), by.get('b')], [[b(0, 4)], [hl(0, 5, 'green')]]);
  eq('P2 flat again (order of the script)', flatMarks(by, blocks), marks);
  eq('P3 flatMarks leaves out elements that are gone and clips to the text', flatMarks(new Map([['a', [b(0, 40)]], ['x', [b(0, 1)]]]), blocks), [{ blockId: 'a', start: 0, end: 10, kind: 'bold' }]);
  const bad: unknown[] = [
    ...marks,
    { blockId: 'gone', start: 0, end: 1, kind: 'bold' }, // no such element
    { blockId: 'a', start: 2, end: 2, kind: 'bold' }, // empty
    { blockId: 'a', start: -1, end: 3, kind: 'bold' }, // negative
    { blockId: 'a', start: 1.5, end: 3, kind: 'bold' }, // not an integer
    { blockId: 'a', start: '0', end: 3, kind: 'bold' }, // not a number
    { blockId: 'a', start: 20, end: 30, kind: 'bold' }, // past the text
    { blockId: 'a', start: 0, end: 3, kind: 'blink' }, // unknown kind
    { blockId: 'a', start: 0, end: 3, kind: 'highlight', color: 'url(javascript:x)' }, // not a palette colour
    { blockId: 'a', start: 0, end: 3, kind: 'highlight' }, // no colour
    null,
    'x',
    { blockId: { toString: () => 'a' }, start: 0, end: 1, kind: 'bold' },
  ];
  eq('V1 only valid marks are kept', cleanTextMarks(bad, blocks), marks);
  eq('V2 an end past the text is clipped', cleanTextMarks([{ blockId: 'b', start: 1, end: 99, kind: 'italic' }], blocks), [{ blockId: 'b', start: 1, end: 5, kind: 'italic' }]);
  eq('V3 nothing valid / not a list = no section', [cleanTextMarks([], blocks), cleanTextMarks({}, blocks), cleanTextMarks([{ blockId: 'x' }], blocks)], [undefined, undefined, undefined]);
  const many = Array.from({ length: MARK_LIMITS.perText + 50 }, (_, i) => ({ blockId: 'big', start: i * 2, end: i * 2 + 1, kind: 'bold' }));
  const big = cleanTextMarks(many, [{ id: 'big', text: 'x'.repeat(10_000) }]) ?? [];
  eq('V4 at most the limit per text', big.length, MARK_LIMITS.perText);

  // In a project file: the same validation (normalizeProject is the one way in).
  const p = normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'Petr sedí.' }], textMarks: [...bad, { blockId: 'a', start: 5, end: 9, kind: 'underline' }] });
  eq('V5 a file’s marks validated on load', p.textMarks, [{ blockId: 'a', start: 0, end: 4, kind: 'bold' }, { blockId: 'a', start: 5, end: 9, kind: 'underline' }]);
  const old = normalizeProject({ format: 'aidraft', version: 1, blocks: [{ id: 'a', type: 'action', text: 'Petr sedí.' }] });
  eq('V6 an older file without the section: no section, text as it was', ['textMarks' in old, old.blocks[0].text], [false, 'Petr sedí.']);
  const again = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('V7 saved and opened again: the same marks', again.textMarks, p.textMarks);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
