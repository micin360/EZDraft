// Citations of research sources in the text of cards and Bible entries (#286, D-194): the grammar of a mark
// (hint, source id, place), broken or forged marks stay plain text, labels and exports from the source as it
// is now, a missing source (left out and counted), writing (insert, remove, edit, the `[@` suggestion), cut
// previews, where sources are cited, the list of sources of an export, the text merge keeps a mark whole,
// a mark syncs with its card and a Bible entry, a note's link is one piece in a merge too (D-176), and no new field (the project's shape is unchanged).
import * as Y from 'yjs';
import {
  citeAt,
  CiteCollector,
  citedSources,
  citeHint,
  citeMark,
  citePieces,
  GONE_LABEL,
  insertCite,
  missingNotice,
  openCite,
  plainCites,
  plainCiteText,
  removeCite,
  replaceCite,
  suggestRefs,
  textCiteCounts,
  textCites,
  textCiteUsage,
  withLocator,
  CITE_HINT_MAX,
} from '../src/textrefs';
import { addRef, deleteRef, ensureResearch, setCiteStyle } from '../src/research';
import { mergeMarked, tokens as wordTokens, withWholeMarks } from '../src/local/mergetext';
/** Tokens of a field with marks (a card's or Bible entry's description, a research note). */
const tokens = (t: string) => withWholeMarks(() => wordTokens(t));
const mergeField = (b: string, l: string, r: string) => {
  const m = mergeMarked(b, l, r, undefined, { marks: true });
  return { text: m.text, conflict: m.found.length > 0 };
};
import { merge3 } from '../src/local/merge';
import { SyncEngine } from '../src/cloud/engine';
import { plain } from '../src/citations';
import { newProject, normalizeProject, type Beat, type Project, type Reference } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const ref = (id: string, patch: Partial<Reference> = {}): Reference => ({ id, type: 'book', title: `Kniha ${id}`, authors: [{ family: 'Novák', given: 'Jan' }], year: '2020', ...patch });
const beat = (id: string, text: string): Beat => ({ id, title: id, text, color: '', laneId: 'lane1', start: 1, length: 4, comments: [] });

function project(): Project {
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. KUCHYNĚ - DEN' }]);
  const r = ensureResearch(p);
  r.refs.push(ref('r1'), ref('r2', { authors: [{ family: 'Svoboda', given: 'Petr' }], year: '2019', title: 'Střih' }));
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'PETR', description: '', category: '', aliases: [], images: [], updatedAt: 1 } as never);
  return p;
}

// ---- the grammar
{
  eq('a mark: hint, source, place', textCites('Ráno [@Novák, 2020|r1, s. 12] přijde.'), [{ start: 5, end: 29, hint: 'Novák, 2020', ref: 'r1', locator: 's. 12' }]);
  eq('without a place; two marks in order', textCites('[@A|r1] a [@B|r2]').map((c) => [c.ref, c.locator ?? null, c.start]), [['r1', null, 0], ['r2', null, 10]]);
  eq('an empty hint is allowed (the id decides)', textCites('[@|r1]').map((c) => c.ref), ['r1']);
  eq('a comma without a space before the place', textCites('[@A|r1,12]')[0]?.locator, '12');
  eq('a blank place = none', textCites('[@A|r1, ]').map((c) => [c.ref, c.locator ?? null]), [['r1', null]]);
  // Broken or forged marks are plain text – never half a mark.
  const broken = [
    '[@Novák 2020]', // no bar: no source
    '[Novák|r1]', // no @
    '[@A|r 1]', // a space in the id
    '[@A|r1', // not closed
    '[@A|B|r1]', // a bar in the hint
    '[@A\n|r1]', // a line break in the hint
    `[@${'x'.repeat(CITE_HINT_MAX + 1)}|r1]`, // the hint too long
    `[@A|${'r'.repeat(65)}]`, // the id too long
    `[@A|r1, ${'1'.repeat(41)}]`, // the place too long
    '[@A|r1, s. [12]]', // a bracket in the place
    '[@A|<img src=x>]', // no markup as an id
    '[@A|r1|r2]',
    '[@A|r1, 1\n2]', // a line break in the place
    '[@A|]', // no id
  ];
  eq('broken or forged marks are plain text', broken.map((t) => textCites(t).length), broken.map(() => 0));
  eq('a mark inside brackets of other text still found whole', textCites('[[Petr]] [@A|r1]').map((c) => c.ref), ['r1']);
  eq('the caret touching a mark', [citeAt('x [@A|r1] y', 2)?.ref, citeAt('x [@A|r1] y', 9)?.ref, citeAt('x [@A|r1] y', 1)], ['r1', 'r1', null]);
  eq('a hint of code points (an emoji counts once)', textCites(`[@${'😀'.repeat(CITE_HINT_MAX)}|r1]`).length, 1);
}

// ---- making a mark
{
  const p = project();
  eq('the mark of a source: hint in the style, id, place', citeMark(p, ref('r1'), '12'), '[@Novák, 2020|r1, 12]');
  eq('no place', citeMark(p, ref('r1')), '[@Novák, 2020|r1]');
  eq('the place made safe (brackets, bars, line breaks, at most 40)', citeMark(p, ref('r1'), ' a]b|c\nd ' + 'x'.repeat(50))!.length <= '[@Novák, 2020|r1, ]'.length + 40, true);
  eq('a place with a bracket still makes a valid mark', textCites(citeMark(p, ref('r1'), 's. [12]')!).map((c) => c.locator), ['s. 12']);
  const odd = ref('r1', { authors: [{ literal: 'A|B [C]\nD' }] });
  eq('a hint from a source is made safe (no bar, bracket, line break)', /[|[\]\n]/.test(citeHint(p, odd)), false);
  eq('a mark from an odd source parses back to the same source', textCites(citeMark(p, odd, '5')!).map((c) => [c.ref, c.locator]), [['r1', '5']]);
  const long = ref('r1', { authors: [{ literal: 'Ústav '.repeat(40) }] });
  eq('a long hint is cut and the mark stays valid', [Array.from(citeHint(p, long)).length <= CITE_HINT_MAX, textCites(citeMark(p, long)!).length], [true, 1]);
  eq('an id a mark cannot hold: no mark', citeMark(p, ref('a b')), null);
  eq('the style of the project gives the hint', (setCiteStyle(p, 'apa'), citeHint(p, ref('r1'))), 'Novák, 2020');
  eq('a place edited, hint and source kept', withLocator(textCites('[@X|r1, 3]')[0], '7'), '[@X|r1, 7]');
  eq('a place removed', withLocator(textCites('[@X|r1, 3]')[0], ''), '[@X|r1]');
}

// ---- showing and exporting from the source as it is now
{
  const p = project();
  const text = 'Ráno [@Stará nápověda|r1, 12] přijde dopis [@X|r2].';
  eq('pieces: text, citations with labels in the style', citePieces(p, text).map((x) => ('t' in x ? x.t : x.label)), ['Ráno ', '(Novák, 2020, s. 12)', ' přijde dopis ', '(Svoboda, 2019)', '.']);
  eq('the hint is never shown', plainCiteText(p, text).includes('Stará'), false);
  p.research!.refs[0].authors = [{ family: 'Dvořák', given: 'Jan' }];
  eq('a renamed source: label from the source now', plainCites(p, text).text, 'Ráno (Dvořák, 2020, s. 12) přijde dopis (Svoboda, 2019).');
  eq('the cited sources in order', plainCites(p, text).refs, ['r1', 'r2']);
  deleteRef(p, 'r2');
  eq('a missing source: dropped with the space before it, counted', [plainCites(p, text).text, plainCites(p, text).missing], ['Ráno (Dvořák, 2020, s. 12) přijde dopis.', 1]);
  eq('a missing source: label „Smazaný zdroj“', citePieces(p, text).filter((x) => 'cite' in x).map((x) => ('label' in x ? x.label : '')), ['(Dvořák, 2020, s. 12)', GONE_LABEL]);
  eq('a text without marks is unchanged', plainCiteText(p, 'Bez [citací] a [[odkazů]].'), 'Bez [citací] a [[odkazů]].');
  eq('the notice of missing ones', [missingNotice(0), missingNotice(1), missingNotice(3), missingNotice(4), missingNotice(5), missingNotice(7)], ['', '1 citace vede na smazaný zdroj – v exportu chybí.', '3 citace vedou na smazaný zdroj – v exportu chybí.', '4 citace vedou na smazaný zdroj – v exportu chybí.', '5 citací vede na smazaný zdroj – v exportu chybí.', '7 citací vede na smazaný zdroj – v exportu chybí.']);
  // Two works of one author and year: the letters as everywhere in the project.
  const q = project();
  q.research!.refs.push(ref('r3', { title: 'Abeceda' }));
  eq('2020a / 2020b as in the script', plainCiteText(q, '[@x|r1] [@x|r3]'), '(Novák, 2020b) (Novák, 2020a)');
}

// ---- the list of sources of an export
{
  const p = project();
  const col = new CiteCollector(p);
  const a = col.text('A [@x|r2] b [@x|r1].');
  const b = col.text('C [@x|r2] [@x|gone].');
  eq('texts as they read', [a, b], ['A (Svoboda, 2019) b (Novák, 2020).', 'C (Svoboda, 2019).']);
  eq('sources in the order of first citation, missing counted', [col.refs, col.missing], [['r2', 'r1'], 1]);
  col.text('[@q|gone2] [@q|gone3]');
  eq('missing ones add up over texts', col.missing, 3);
  const s = col.sources()!;
  eq('the list: the style’s heading and order (alphabetical)', [s.title, s.entries.map((e) => plain(e).split('.')[0])], ['Seznam zdrojů', ['NOVÁK, Jan', 'SVOBODA, Petr']]);
  eq('nothing cited: no list', new CiteCollector(p).sources(), null);
  eq('only missing sources: no list', citedSources(p, ['gone']), null);
  setCiteStyle(p, 'apa');
  eq('the heading in the style’s language', citedSources(p, ['r1'])!.title, 'References');
}

// ---- writing
{
  eq('the [@ suggestion open: start and query', openCite('Ráno [@Nov', 10), { start: 5, query: 'Nov' });
  eq('only on its line', openCite('[@x\nRáno', 8), null);
  eq('not inside a written mark', openCite('[@A|r1]', 3), null);
  eq('closed: none', openCite('[@A] dál', 7), null);
  const q60 = 'x'.repeat(CITE_HINT_MAX);
  eq('a query as long as a hint is still open, longer not', [openCite(`[@${q60}`, 2 + q60.length)?.query.length, openCite(`[@${q60}x`, 3 + q60.length)], [CITE_HINT_MAX, null]);
  const m = '[@Novák, 2020|r1]';
  eq('insert in place of [@query (and a ] typed after)', insertCite('Ráno [@Nov] dál', m, 10, { open: { start: 5 } }), { text: `Ráno ${m} dál`, caret: 5 + m.length });
  eq('insert at the caret, a space before when touching a word', insertCite('Ráno.', m, 5), { text: `Ráno. ${m}`, caret: 6 + m.length });
  eq('insert after a selection (the cited text stays)', insertCite('Ráno přijde', m, 0, { selEnd: 4 }).text, `Ráno ${m} přijde`);
  eq('never inside another mark: after it', insertCite('[@A|r2] x', m, 3).text, `[@A|r2] ${m} x`);
  eq('right before a mark: before it', insertCite('[@A|r2] x', m, 0).text, `${m}[@A|r2] x`);
  eq('at the start: no space before', insertCite('abc', m, 0).text, `${m}abc`);
  eq('remove with the space before it', [removeCite('Ráno [@A|r1].', textCites('Ráno [@A|r1].')[0]), removeCite('Ráno [@A|r1] dál', textCites('Ráno [@A|r1] dál')[0])], ['Ráno.', 'Ráno dál']);
  eq('remove at the end of the text (with the space before it)', removeCite('Ráno [@A|r1]', textCites('Ráno [@A|r1]')[0]), 'Ráno');
  eq('replace (edited)', replaceCite('x [@A|r1] y', textCites('x [@A|r1] y')[0], '[@A|r2, 5]'), 'x [@A|r2, 5] y');
  const p = project();
  eq('suggestion by author, title, year (no diacritics)', [suggestRefs(p, 'svob').map((r) => r.id), suggestRefs(p, 'strih').map((r) => r.id), suggestRefs(p, '2020').map((r) => r.id), suggestRefs(p, '').map((r) => r.id)], [['r2'], ['r2'], ['r1'], ['r1', 'r2']]);
}

// ---- where sources are cited
{
  const p = project();
  p.beatBoard.beats.push(beat('b1', 'A [@x|r1] [@x|r1, 3]'), beat('b2', 'nic'));
  p.bible.entities[0].description = 'Viz [@x|r1] a [@y|r2].';
  eq('usage of a source in cards and the Bible', textCiteUsage(p, 'r1'), { beats: ['b1'], entities: ['e1'], count: 3 });
  eq('counts of all sources', [...textCiteCounts(p)].sort(), [['r1', 3], ['r2', 1]]);
  // Deleting a source never rewrites the texts citing it (D-194 Q2 a).
  const before = [p.beatBoard.beats[0].text, p.bible.entities[0].description];
  deleteRef(p, 'r1');
  eq('deleting a source leaves the texts as they are', [p.beatBoard.beats[0].text, p.bible.entities[0].description], before);
  eq('… and its marks show as a missing source', citePieces(p, p.beatBoard.beats[0].text).filter((x) => 'cite' in x && !x.ref).length, 2);
  // Zpět of the deletion (the source back with the same id) brings them back.
  p.research!.refs.unshift(ref('r1'));
  eq('the source back: citations alive again', plainCiteText(p, p.beatBoard.beats[0].text), 'A (Novák, 2020) (Novák, 2020, s. 3)');
}

// ---- the text merge keeps a mark whole
{
  const mark = '[@Novák, 2020|r1, s. 12]';
  eq('a mark is one token', tokens(`Ráno ${mark} přijde`).includes(mark), true);
  eq('tokens still join back to the text', tokens(`a ${mark}b ⟦druhá verze: x⟧ c`).join(''), `a ${mark}b ⟦druhá verze: x⟧ c`);
  const base = `Ráno ${mark} přijde dopis.`;
  // One side edits the place, the other the text around: both kept, the mark whole.
  const l = base.replace('s. 12', 's. 14');
  const r = base.replace('dopis', 'balík');
  const m = mergeField(base, l, r);
  eq('edits around a mark merge, the mark whole', [m.text.includes('balík'), textCites(m.text).length, m.conflict || m.text.includes('[@Novák, 2020|r1, s. 14]')], [true, 1, true]);
  // Both sides change the same mark differently: a conflict, never half of each.
  const m2 = mergeField(base, base.replace('|r1', '|r2'), base.replace('s. 12', 's. 99'));
  eq('the same mark changed on both sides: never a broken mark', textCites(m2.text.replace(/⟦[^⟧]*⟧/g, '')).length >= 1 && !/\[@[^\]]*$/.test(m2.text.replace(/⟦[^⟧]*⟧/g, '')), true);
  // Whole projects: a card's and a Bible entry's descriptions.
  const b0 = project();
  b0.beatBoard.beats.push(beat('b1', base));
  b0.bible.entities[0].description = `Popis ${mark}.`;
  const lp = clone(b0);
  lp.beatBoard.beats[0].text = l;
  lp.bible.entities[0].description = `Nový popis ${mark}.`;
  const rp = clone(b0);
  rp.beatBoard.beats[0].text = r;
  const mp = merge3(b0, lp, rp).project;
  // One side changes a mark's place, the other its source: never a mixed mark nobody wrote (a conflict).
  const one = clone(b0);
  one.beatBoard.beats[0].text = base.replace('s. 12', 's. 14');
  const two = clone(b0);
  two.beatBoard.beats[0].text = base.replace('|r1', '|r2');
  const mixed = merge3(b0, one, two);
  eq('merge3: a mark changed on both sides is a conflict, never a mix', [mixed.project.beatBoard.beats[0].text.includes('|r2, s. 14]'), mixed.report.total > 0], [false, true]);
  eq('merge3: card and Bible keep their marks whole', [textCites(mp.beatBoard.beats[0].text).length, mp.beatBoard.beats[0].text.includes('balík'), mp.bible.entities[0].description], [1, true, `Nový popis ${mark}.`]);
}

// ---- one handling of marks in text with linked notes (D-176): a `[[link]]` is one piece in a merge too
{
  eq('a link is one token', tokens('Viz [[Petr Novák]] a dál').includes('[[Petr Novák]]'), true);
  eq('a link and a citation side by side', tokens('[[Petr]][@A|r1]').slice(0, 2), ['[[Petr]]', '[@A|r1]']);
  eq('a link inside a conflict marker is not a second piece', tokens('a ⟦druhá verze: [[X]]⟧ b').join(''), 'a ⟦druhá verze: [[X]]⟧ b');
  eq('an empty link [[ ]] is plain text', tokens('[[ ]]').length > 1, true);
  // Elsewhere (the script: `[[…]]` is a Fountain note there) marks stay words, as before.
  eq('outside such fields a link and a citation are words', [wordTokens('a [[Petr Novák]] b').includes('[[Petr Novák]]'), wordTokens('[@A|r1]').length > 1], [false, true]);
  eq('tokens join back to the text either way', [wordTokens('a [[X]] [@A|r1] ⟦druhá verze: y⟧').join(''), tokens('x\u0000[[a\u0000b]]').join('')], ['a [[X]] [@A|r1] ⟦druhá verze: y⟧', 'x\u0000[[a\u0000b]]']);
  eq('no whole piece over the separator of joined elements', tokens('[@A|r1]\u0000[@B|r2]').filter((x) => x.startsWith('[@')).length, 2);
  // A random check: pieces always join back exactly (markers, marks, links, surrogates, separators).
  const abc = ['[', ']', '@', '|', ',', ' ', '⟦', '⟧', '{', '}', '\u0000', '\n', 'druhá verze: ', 'r1', 'a', '😀', 'x'];
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  let bad = 0;
  for (let i = 0; i < 400; i++) {
    let t = '';
    for (let j = 0; j < 30; j++) t += abc[Math.floor(rnd() * abc.length)];
    if (tokens(t).join('') !== t || wordTokens(t).join('') !== t) bad++;
  }
  eq('random texts: tokens always join back', bad, 0);
  const base = 'Viz [[Petr]] a dál.';
  const m = mergeField(base, base.replace('[[Petr]]', '[[Pavel]]'), base.replace('dál', 'tam'));
  eq('a renamed link and an edit around it merge', [m.text, m.conflict], ['Viz [[Pavel]] a tam.', false]);
}

// ---- live collaboration: the mark travels with its text
{
  const p = project();
  p.beatBoard.beats.push(beat('b1', 'Ráno.'));
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const mine = b.read(project());
  mine.beatBoard.beats[0].text = insertCite('Ráno.', citeMark(mine, mine.research!.refs[0], '12')!, 5).text;
  mine.bible.entities[0].description = 'Viz [@Svoboda, 2019|r2].';
  b.pushData(mine);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  const seen = a.read(p);
  eq('a colleague’s citation in a card and a Bible entry arrives', [seen.beatBoard.beats[0].text, seen.bible.entities[0].description], ['Ráno. [@Novák, 2020|r1, 12]', 'Viz [@Svoboda, 2019|r2].']);
  // The colleague deletes the source meanwhile: the card is not rewritten, its mark shows a missing source.
  const gone = clone(seen);
  deleteRef(gone, 'r1');
  a.pushData(gone);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const after = b.read(project());
  eq('a deleted source: the card unchanged, the mark missing', [after.beatBoard.beats[0].text, plainCites(after, after.beatBoard.beats[0].text).missing], ['Ráno. [@Novák, 2020|r1, 12]', 1]);
}

// ---- no new field: the project reads and writes the same
{
  const p = project();
  p.beatBoard.beats.push(beat('b1', 'A [@x|r1, 3]'));
  p.bible.entities[0].description = '[@y|r2]';
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('validation keeps the marks as text', [back.beatBoard.beats.find((x) => x.id === 'b1')?.text, back.bible.entities[0].description], ['A [@x|r1, 3]', '[@y|r2]']);
  eq('validation keeps the sources', back.research!.refs.map((r) => r.id), ['r1', 'r2']);
  eq('no new key on a card or a Bible entry', [Object.keys(back.beatBoard.beats.find((x) => x.id === 'b1')!).includes('cites'), Object.keys(back.bible.entities[0]).includes('cites')], [false, false]);
}

// ---- adding a source keeps ids a mark can hold
{
  const p = project();
  const r = addRef(p, { title: 'Nová' });
  eq('a new source’s id fits a mark', textCites(citeMark(p, r)!).map((c) => c.ref), [r.id]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
