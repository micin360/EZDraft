// Footnotes in the script (#359, D-177): a footnote is a mark of one character (its number stands after it)
// with its text; it never spreads to typed text, goes with its character, is validated (id, one line, length,
// one id = one footnote), merges three-way and travels through the shared document; the pagination keeps an
// element with footnotes on one page and leaves room for them; the exports (Fountain notes, plain text at the
// bottom of the page, FDX says they are left out).
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { attrsFormat, fmtAttrs, newText, pushFormat, readSpans } from '../src/cloud/textfmt';
import { merge3 } from '../src/local/merge';
import { cleanFootNote, cleanTextMarks, flatMarks, formatAt, fromRuns, FOOTNOTE_MAX, groupMarks, mergeSpans, shift, sliceSpans, joinSpans, spansKey, tidy, toRuns, typingFormat, type Span } from '../src/textmarks';
import { blockLines, footnoteLines, footnoteReserve, paginate, pageRules } from '../src/paginate';
import { emptyMeta, newProject, normalizeProject, type Block, type Project } from '../src/types';
import { toFountain } from '../src/fountain';
import { fdxLeftOut } from '../src/fdx';
import { footnoteText, scriptText } from '../src/scripttext';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)?.slice(0, 600)}\n     exp ${JSON.stringify(b)?.slice(0, 600)}`}`);
};
const fn = (s: number, id: string, text: string): Span => ({ s, e: s + 1, k: 'footnote', n: { id, text } });
const bold = (s: number, e: number): Span => ({ s, e, k: 'bold' });
const B = (id: string, text: string, type: Block['type'] = 'action'): Block => ({ id, type, text });
const proj = (blocks: Block[], marks?: Record<string, Span[]>): Project => {
  const p: Project = { ...newProject(), blocks };
  const tm = marks ? flatMarks(new Map(Object.entries(marks)), blocks) : [];
  if (tm.length) p.textMarks = tm;
  return p;
};
const marksOf = (p: Project) => Object.fromEntries([...groupMarks(p.textMarks)]);

// ---- the mark
{
  eq('F1 a valid footnote', cleanFootNote({ id: 'n1', text: 'Text' }), { id: 'n1', text: 'Text' });
  eq('F2 invalid: no id, a bad id, no text, not an object', [cleanFootNote({ text: 'a' }), cleanFootNote({ id: 'a b', text: 'a' }), cleanFootNote({ id: 'x' }), cleanFootNote('x'), cleanFootNote(null)], [null, null, null, null, null]);
  eq('F3 one line, within the limit', [cleanFootNote({ id: 'n', text: 'a\nb\r\nc\td' })?.text, cleanFootNote({ id: 'n', text: 'x'.repeat(FOOTNOTE_MAX + 50) })?.text.length], ['a b c d', FOOTNOTE_MAX]);
  eq('F4 tidy: a footnote is its last character only', tidy([{ s: 1, e: 4, k: 'footnote', n: { id: 'n', text: 't' } }], 10), [fn(3, 'n', 't')]);
  eq('F5 two footnotes on one character: one stays', tidy([fn(2, 'a', 'x'), fn(2, 'b', 'y')], 5), [fn(2, 'a', 'x')]);
  eq('F6 two footnotes side by side never join', tidy([fn(2, 'a', 'x'), fn(3, 'b', 'y')], 5), [fn(2, 'a', 'x'), fn(3, 'b', 'y')]);
  eq('F7 an invalid footnote is dropped', tidy([{ s: 0, e: 1, k: 'footnote' }, { s: 1, e: 2, k: 'footnote', n: { id: '', text: '' } }], 3), []);
  eq('F8 with other formatting: both kept', tidy([bold(0, 4), fn(3, 'n', 't')], 5), [bold(0, 4), fn(3, 'n', 't')]);
  eq('F9 the key differs by the text of the note', spansKey([fn(1, 'n', 'a')]) !== spansKey([fn(1, 'n', 'b')]), true);
}

// ---- typing and deleting
{
  const s = [fn(3, 'n', 'Pozn.')];
  eq('T1 typed right after the character: the footnote stays on it', shift(s, 'Petr sedí.', 'Petrovič sedí.'), s);
  eq('T2 typed before it: it moves with its character', shift(s, 'Petr sedí.', 'Pan Petr sedí.'), [fn(7, 'n', 'Pozn.')]);
  eq('T3 its character deleted: the footnote goes with it', shift(s, 'Petr sedí.', 'Pet sedí.'), []);
  eq('T4 its character replaced: gone too (never on another character)', shift(s, 'Petr sedí.', 'Petx sedí.'), []);
  eq('T5 the format at the character has the note; typing never takes it', [formatAt(s, 3).fn?.id, typingFormat([...s, bold(0, 4)], 10, 4)], ['n', { bold: true }]);
  eq('T6 runs and back', fromRuns(toRuns('Petr sedí.', [bold(0, 4), ...s])), [bold(0, 4), ...s]);
  eq('T7 a split element: the footnote in its part', [sliceSpans(s, 0, 4), sliceSpans(s, 4, 10)], [s, []]);
  eq('T8 joined: moved with its text', joinSpans([], 3, s, 10), [fn(6, 'n', 'Pozn.')]);
}

// ---- validation of the project
{
  const blocks = [B('a', 'Petr sedí.'), B('b', 'Jana čte.')];
  const raw = [
    { blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id: 'n1', text: 'Jedna' } },
    { blockId: 'b', start: 3, end: 4, kind: 'footnote', note: { id: 'n1', text: 'Duplicitní' } },
    { blockId: 'b', start: 0, end: 1, kind: 'footnote', note: { id: 'bad id', text: 'x' } },
    { blockId: 'b', start: 1, end: 2, kind: 'footnote' },
    { blockId: 'b', start: 8, end: 9, kind: 'footnote', note: { id: 'n2', text: 'Dvě' } },
  ];
  eq('V1 one id = one footnote; invalid ones dropped', cleanTextMarks(raw, blocks), [
    { blockId: 'a', start: 3, end: 4, kind: 'footnote', note: { id: 'n1', text: 'Jedna' } },
    { blockId: 'b', start: 8, end: 9, kind: 'footnote', note: { id: 'n2', text: 'Dvě' } },
  ]);
  const p = normalizeProject(JSON.parse(JSON.stringify({ ...newProject(), blocks, textMarks: raw.slice(0, 1) })));
  eq('V2 kept across a save and a restart (normalizeProject)', p.textMarks, raw.slice(0, 1));
}

// ---- merges
{
  const t = 'Petr sedí.';
  eq('M1 added on one side', mergeSpans([], [fn(3, 'n', 'a')], [], t), [fn(3, 'n', 'a')]);
  eq('M2 its text changed on the other side', mergeSpans([fn(3, 'n', 'a')], [fn(3, 'n', 'a')], [fn(3, 'n', 'b')], t), [fn(3, 'n', 'b')]);
  eq('M3 removed on one side, unchanged on the other: removed', mergeSpans([fn(3, 'n', 'a')], [], [fn(3, 'n', 'a')], t), []);
  const base = proj([B('a', 'Petr sedí.'), B('b', 'Jana čte.')]);
  const local = proj(base.blocks.map((x) => ({ ...x })), { a: [fn(3, 'n1', 'Moje')] });
  const remote = proj(base.blocks.map((x) => (x.id === 'b' ? { ...x, text: 'Jana čte knihu.' } : { ...x })), { b: [fn(3, 'n2', 'Tvoje')] });
  const m = merge3(base, local, remote).project;
  eq('M4 files merged: the footnotes of both sides', marksOf(m), { a: [fn(3, 'n1', 'Moje')], b: [fn(3, 'n2', 'Tvoje')] });
}

// ---- the shared document
{
  eq('Y1 attributes and back', [fmtAttrs({ fn: { id: 'n', text: 't' } }), attrsFormat({ fn: { id: 'n', text: 't' } }), attrsFormat({ fn: { id: 'a b', text: 't' } }), attrsFormat({ fn: 'x' })], [{ fn: { id: 'n', text: 't' } }, { fn: { id: 'n', text: 't' } }, {}, {}]);
  const d = new Y.Doc();
  const yt = newText('Petr sedí.', [bold(0, 4), fn(3, 'n', 'Pozn.')]);
  d.getArray('x').push([yt]);
  eq('Y2 a new shared text with a footnote', readSpans(yt), [bold(0, 4), fn(3, 'n', 'Pozn.')]);
  pushFormat(yt, [bold(0, 4), fn(3, 'n', 'Pozn.')], [bold(0, 4), fn(3, 'n', 'Jiná.')], 'Petr sedí.');
  eq('Y3 its text changed', readSpans(yt), [bold(0, 4), fn(3, 'n', 'Jiná.')]);
  pushFormat(yt, [bold(0, 4), fn(3, 'n', 'Jiná.')], [bold(0, 4)], 'Petr sedí.');
  eq('Y4 removed', readSpans(yt), [bold(0, 4)]);

  const p = proj([B('a', 'Petr sedí.')]);
  const a = new SyncEngine();
  a.seed(p);
  const c = new SyncEngine();
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  c.read(p);
  const NET = { net: true };
  a.doc.on('update', (u: Uint8Array, o: unknown) => o !== NET && Y.applyUpdate(c.doc, u, NET));
  c.doc.on('update', (u: Uint8Array, o: unknown) => o !== NET && Y.applyUpdate(a.doc, u, NET));
  const shown = (e: SyncEngine) => e.read(p).blocks.map((x) => ({ ...x }));
  a.pushBlocks(shown(a), new Map([['a', [fn(3, 'n1', 'Pozn.')]]]));
  eq('Y5 a footnote arrives to the collaborator', marksOf(c.read(p)), { a: [fn(3, 'n1', 'Pozn.')] });
  c.pushBlocks(shown(c).map((x) => ({ ...x, text: 'Petrovič sedí.' })), new Map([['a', [fn(3, 'n1', 'Pozn.')]]]));
  eq('Y6 the collaborator types right after its character: it stays on it', [a.read(p).blocks[0].text, marksOf(a.read(p))], ['Petrovič sedí.', { a: [fn(3, 'n1', 'Pozn.')] }]);
  a.pushBlocks(shown(a), new Map([['a', [fn(3, 'n1', 'Nový text')]]]));
  eq('Y7 its text edited', marksOf(c.read(p)), { a: [fn(3, 'n1', 'Nový text')] });
  c.pushBlocks(shown(c), new Map([['a', []]]));
  eq('Y8 removed by the collaborator', marksOf(a.read(p)), {});
}

// ---- pagination
{
  eq('P1 the lines of a footnote: its line above and its text', [footnoteLines('Krátká.'), footnoteLines('slovo '.repeat(10)), footnoteLines('')], [2, 3, 2]);
  const blocks = [B('a', 'Petr sedí.'), B('b', 'Jana.')];
  const marks = flatMarks(new Map([['a', [fn(3, 'n1', 'Krátká.'), fn(8, 'n2', 'Druhá.')]]]), blocks);
  eq('P2 the reserve by element', [...footnoteReserve(marks)], [['a', 4]]);
  const rules = pageRules({ pageLayout: undefined, textMarks: marks });
  eq('P3 the rules carry it; an element takes its footnotes\' lines', [blockLines(blocks[0], rules), blockLines(blocks[1], rules)], [5, 1]);
  eq('P4 without footnotes: the rules as before', 'notes' in pageRules({ pageLayout: undefined }), false);
  let n = 0;
  const A = (text: string): Block => ({ id: `x${n++}`, type: 'action', text });
  const fill = Array.from({ length: 25 }, () => A('x'));
  const sentence = 'The rain hits the window hard and the house shakes in the wind. ';
  const long = A(sentence.repeat(8).trim());
  const plain = paginate([...fill, long], 'letter');
  eq('P5 (without a footnote the action breaks across the page)', plain.splits.has(25), true);
  const withFn = paginate([...fill, long], 'letter', undefined, pageRules({ pageLayout: undefined, textMarks: flatMarks(new Map([[long.id, [fn(3, 'f', 'Pozn.')]]]), [long]) }));
  eq('P6 with a footnote: never broken, the whole element on the next page', [withFn.splits.has(25), withFn.breaks.has(25), withFn.blockPage[25]], [false, true, 2]);
  const one = A('Krátká věta.');
  const big = paginate([...fill, one], 'letter', undefined, pageRules({ pageLayout: undefined, textMarks: flatMarks(new Map([[one.id, [fn(3, 'g', 'slovo '.repeat(60))]]]), [one]) }));
  eq('P7 a footnote with no room left on the page: its element goes to the next one', big.blockPage[25], 2);
}

// ---- exports
{
  const blocks = [B('c', 'PETR', 'character'), B('d', 'Ahoj.', 'dialogue'), B('x', 'Odejde.'), B('w', 'Pracovní.', 'note')];
  const marks = new Map<string, Span[]>([
    ['d', [fn(4, 'n1', 'Pozdrav.')]],
    ['x', [fn(5, 'n2', '')]],
    ['w', [fn(2, 'n3', 'Ne.')]],
  ]);
  const f = toFountain(emptyMeta(), blocks, marks);
  eq('E1 Fountain: a note after the whole speech (never inside it)', /PETR\nAhoj\.\n\n\[\[Poznámka pod čarou 1: Pozdrav\.\]\]\n\nOdejde\./.test(f), true);
  eq('E2 … an empty footnote keeps its number but writes nothing; a working note\'s never', [f.includes('čarou 2'), f.includes('Ne.')], [false, false]);
  eq('E3 FDX says footnotes are left out', /2 poznámky pod čarou se do FDX nepřenáší/.test(fdxLeftOut(blocks, flatMarks(marks, blocks)) ?? ''), true);
  eq('E4 … not those of a working note', fdxLeftOut([B('w', ' ', 'note')], flatMarks(new Map([['w', [fn(0, 'n', 'a')]]]), [B('w', 'ab', 'note')])), null);
  eq('E5 plain text: the number, then the text at the full width', [footnoteText(1, 'Poznámka.', 60), footnoteText(12, 'a b', 60)], [['1   Poznámka.'], ['12  a b']]);
  const sb = [B('a', 'Petr sedí.')];
  const sm = new Map([['a', [fn(3, 'n', 'Vysvětlivka.')]]]);
  const paged = scriptText({ meta: emptyMeta(), blocks: sb, size: 'letter', labels: new Map(), rules: pageRules({ pageLayout: undefined, textMarks: flatMarks(sm, sb) }), marks: sm }, { titlePage: false, sceneNumbers: false, paginated: true, range: null });
  eq('E6 plain text with pages: under the text, after the rule', paged.split('\r\n').slice(0, 4), ['Petr sedí.', '____________________', '1   Vysvětlivka.', '']);
  const cont = scriptText({ meta: emptyMeta(), blocks: sb, size: 'letter', labels: new Map(), marks: sm }, { titlePage: false, sceneNumbers: false, paginated: false, range: null });
  eq('E7 continuous text: after its element', cont.split('\r\n').slice(0, 3), ['Petr sedí.', '', '1   Vysvětlivka.']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
