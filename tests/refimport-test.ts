// Import of sources (#284, D-149): CSL-JSON, BibTeX, RIS and Zotero's Markdown notes as Zotero exports them,
// quotations from highlights, LaTeX accents, broken entries, duplicates, limits, one step of Zpět, and the
// CSL-JSON export back.
import { applyImport, parseCslJson, detectFormat, findDuplicate, htmlToText, importSummaryText, latexToText, bibtexNames, pageOf, parseImport, parseNoteText, toCslJson } from '../src/refimport';
import { applyResearchStep, diffResearch, researchEntries, researchOf } from '../src/research';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { newProject, normalizeProject, RESEARCH_REFS_MAX, RNOTE_TEXT_MAX, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// As Zotero 7 exports (Better CSL JSON / CSL JSON), with an annotation note.
const CSL = JSON.stringify([
  {
    id: 'novak2020',
    type: 'book',
    title: 'Dějiny filmu',
    author: [{ family: 'Novák', given: 'Jan' }, { family: 'Beethoven', given: 'Ludwig', 'non-dropping-particle': 'van' }],
    issued: { 'date-parts': [[2020, 5]] },
    publisher: 'Academia',
    'publisher-place': 'Praha',
    ISBN: '978-80-200-0000-0',
    note: '<p><span class="highlight">“Film je čas.”</span> <span class="citation">(<span class="citation-item">Novák, 2020, p. 5</span>)</span> Důležité.</p>',
  },
  { id: 'dvorak2019', type: 'article-journal', title: 'Střih', author: [{ family: 'Dvořák', given: 'Eva' }], issued: { 'date-parts': [[2019]] }, 'container-title': 'Iluminace', volume: '31', issue: '2', page: '5-20', DOI: '10.1/x', accessed: { 'date-parts': [[2026, 1, 2]] } },
  { id: 'nothing', type: 'book' },
]);

const BIB = `% Zotero export
@string{acad = "Academia"}
@book{novak2020,
  title = {D{\\v e}jiny {filmu}},
  author = {Nov{\\'a}k, Jan and Petr Svoboda and {\\v{C}esk{\\'a} televize}},
  year = 2020,
  publisher = acad # " Praha",
  address = {Praha},
  isbn = {978-80-200-0000-0},
  annote = {“Film je čas.” (Novák, 2020, s. 12) Poznámka.

Vlastní myšlenka.}
}
@article{dvorak2019, title={Střih -- a čas}, author={Dvořák, Eva}, journal={Iluminace}, volume={31}, number={2}, pages={5--20}, doi={10.1/x}}
@comment{jabref-meta: x}
@misc{web, title = {Archiv}, url = {https://nfa.cz/a_b}, urldate = {2026-12-20}}
@book{broken title = {x}}
@book{ok2, title = {Po chybě}}
`;

const RIS = `TY  - BOOK
TI  - Dějiny filmu
AU  - Novák, Jan
AU  - Svoboda, Petr
PY  - 2020
CY  - Praha
PB  - Academia
SN  - 978-80-200-0000-0
N1  - <p><span class="highlight">„Film je čas.“</span> (Novák, 2020, s. 12–13) Komentář &amp; víc.</p>
<p>„Druhý citát.“ (Novák, 2020, p. 40)</p>
ER  -

TY  - JOUR
TI  - Střih
AU  - Dvořák, Eva
T2  - Iluminace
PY  - 2019///
VL  - 31
IS  - 2
SP  - 5
EP  - 20
DO  - 10.1/x
ER  -

TY  - ELEC
UR  - https://nfa.cz
ER  -
`;

const MD = `# Anotace
(20. 12. 2026 10:00:00)

“Film je čas.” ([Novák, 2020, p. 5](zotero://select/library/items/ABC)) Moje poznámka.

“Neznámý citát.” ([Jiný, 1990, p. 1](zotero://select/x))
`;

// ---- formats
{
  eq('detect by name / content', [detectFormat('a.json', ''), detectFormat('a.BIB', ''), detectFormat('a.ris', ''), detectFormat('a.md', 'x'), detectFormat('x', '@book{a,'), detectFormat('x', 'TY  - BOOK'), detectFormat('x', 'nic')], ['csl', 'bibtex', 'ris', 'md', 'bibtex', 'ris', null]);
  eq('HTML of a note as text (never parsed as DOM)', htmlToText('<p>A &amp; B<br>C</p><script>alert(1)</script><p>&#x10D;&#269;</p>'), 'A & B\nC\nčč');
  eq('LaTeX accents', [latexToText("Nov{\\'a}k"), latexToText('{\\v{C}}esk\\\'y'), latexToText('Stra\\ss e -- x'), latexToText('\\emph{Film}')], ['Novák', 'Český', 'Straße – x', 'Film']);
  eq('BibTeX names', bibtexNames('Nov{\\\'a}k, Jan and Petr Svoboda and {Česká televize} and others'), [{ family: 'Novák', given: 'Jan' }, { family: 'Svoboda', given: 'Petr' }, { literal: 'Česká televize' }]);
  eq('page of a citation', [pageOf('Novák, 2020, p. 5'), pageOf('Novák, 2020, s. 12-13'), pageOf('Novák 2020, 40'), pageOf('Novák')], ['5', '12–13', '40', undefined]);
  eq('a note: quotations and the rest', parseNoteText('Annotations\n“A.” (X, 2020, p. 1) k\nVolný text.'), [{ quote: 'A.', cite: 'X, 2020, p. 1', page: '1', text: 'k' }, { quote: '', text: 'Volný text.' }]);
}

// ---- CSL-JSON
{
  const r = parseImport(CSL, 'csl');
  eq('two sources, one broken entry reported', [r.refs.length, r.errors], [2, ['Záznam 3: chybí název i autor.']]);
  eq('book fields', r.refs[0].ref, { type: 'book', title: 'Dějiny filmu', authors: [{ family: 'Novák', given: 'Jan' }, { family: 'van Beethoven', given: 'Ludwig' }], year: '2020', publisher: 'Academia', place: 'Praha', isbn: '978-80-200-0000-0' });
  // A bare CSL `id` is no citation key (Mendeley / EndNote number them „1“, „ITEM-1“ – G4).
  eq('CSL id is not a key; citation-key is', [parseCslJson('[{"id":"1","title":"A"}]').refs[0].ref.key, parseCslJson('[{"id":"1","citation-key":"nov20","title":"A"}]').refs[0].ref.key], [undefined, 'nov20']);
  eq('its highlighted quotation', r.refs[0].quotes, [{ quote: 'Film je čas.', cite: 'Novák, 2020, p. 5', page: '5', text: 'Důležité.' }]);
  eq('article fields', [r.refs[1].ref.container, r.refs[1].ref.pages, r.refs[1].ref.accessed, r.refs[1].ref.doi], ['Iluminace', '5–20', '2026-01-02', '10.1/x']);
  eq('not JSON', parseImport('{', 'csl').errors.length, 1);
}

// ---- BibTeX
{
  const r = parseImport(BIB, 'bibtex');
  eq('sources read, a broken one reported, reading goes on', [r.refs.map((x) => x.ref.title), r.errors.length], [['Dějiny filmu', 'Střih – a čas', 'Archiv', 'Po chybě'], 1]);
  eq('@string and # join', r.refs[0].ref.publisher, 'Academia Praha');
  eq('authors with an institution', r.refs[0].ref.authors, [{ family: 'Novák', given: 'Jan' }, { family: 'Svoboda', given: 'Petr' }, { literal: 'Česká televize' }]);
  eq('annote: a quotation and a note', r.refs[0].quotes, [{ quote: 'Film je čas.', cite: 'Novák, 2020, s. 12', page: '12', text: 'Poznámka.' }, { quote: '', text: 'Vlastní myšlenka.' }]);
  eq('article and web', [r.refs[1].ref.type, r.refs[1].ref.pages, r.refs[1].ref.issue, r.refs[2].ref.type, r.refs[2].ref.url, r.refs[2].ref.accessed], ['article-journal', '5–20', '2', 'webpage', 'https://nfa.cz/a_b', '2026-12-20']);
}

// ---- RIS
{
  const r = parseImport(RIS, 'ris');
  eq('two sources, one without title and author reported', [r.refs.length, r.errors.length], [2, 1]);
  eq('book', [r.refs[0].ref.title, r.refs[0].ref.authors.length, r.refs[0].ref.year, r.refs[0].ref.place], ['Dějiny filmu', 2, '2020', 'Praha']);
  eq('two quotations of a note over two lines', r.refs[0].quotes.map((q) => [q.quote, q.page, q.text ?? '']), [['Film je čas.', '12–13', 'Komentář & víc.'], ['Druhý citát.', '40', '']]);
  eq('article: pages from SP / EP, year from „2019///“', [r.refs[1].ref.pages, r.refs[1].ref.year, r.refs[1].ref.container], ['5–20', '2019', 'Iluminace']);
}

// ---- Markdown notes
{
  const r = parseImport(MD, 'md');
  eq('quotations of a Markdown note (heading and date left out)', r.quotes.map((q) => [q.quote, q.page, q.cite]), [['Film je čas.', '5', 'Novák, 2020, p. 5'], ['Neznámý citát.', '1', 'Jiný, 1990, p. 1']]);
}

// ---- into the project: duplicates, quotations once, one step of Zpět, after a restart
{
  const p: Project = newProject();
  delete p.research;
  const before = researchEntries(p);
  const s1 = applyImport(p, parseImport(CSL, 'csl'), 'update', 'T');
  eq('first import: added, quotations as notes', [s1.added, s1.updated, s1.quotes, researchOf(p).refs.length, researchOf(p).notes[0].quote, researchOf(p).notes[0].page, researchOf(p).notes[0].ref === researchOf(p).refs[0].id], [2, 0, 1, 2, 'Film je čas.', '5', true]);
  eq('summary in words', importSummaryText(s1), 'Import: přidány 2 zdroje, 1 citát nebo poznámka. Problém: Záznam 3: chybí název i autor.');
  eq('summary: the verb agrees with 1 and 5 (#486)', importSummaryText({ added: 5, updated: 1, skipped: 3, quotes: 0, errors: [] }), 'Import: přidáno 5 zdrojů, aktualizován 1 zdroj, přeskočeny 3 zdroje.');
  // The same sources from BibTeX / RIS: found by ISBN / DOI, updated, a quotation already there not twice.
  const s2 = applyImport(p, parseImport(RIS, 'ris'), 'update', 'T');
  eq('again from RIS: updated by ISBN and DOI, only the new quotation added', [s2.added, s2.updated, researchOf(p).refs.length, s2.quotes], [0, 2, 2, 1]);
  const s3 = applyImport(p, parseImport(RIS, 'ris'), 'skip', 'T');
  eq('skip duplicates: nothing added, quotations not twice', [s3.skipped, s3.quotes, researchOf(p).refs.length], [2, 0, 2]);
  const s4 = applyImport(p, parseImport(RIS, 'ris'), 'add', 'T');
  eq('add duplicates again', [s4.added, researchOf(p).refs.length], [2, 4]);
  const md = applyImport(p, parseImport(MD, 'md'), 'update', 'T');
  // (Novák 2020 is three sources now – ambiguous, so the Markdown quotations stay without a source.)
  eq('Markdown: a quotation whose source is not one source is kept without a source', [md.quotes, researchOf(p).notes.filter((n) => n.quote === 'Neznámý citát.' && !n.ref).length], [2, 1]);
  const step = diffResearch(before, researchEntries(p))!;
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('after a restart the same', back.research, p.research);
  eq('all imports undone as a step', [applyResearchStep(p, step, 'undo'), researchOf(p).refs.length, researchOf(p).notes.length], [true, 0, 0]);
  eq('duplicates by citation key', findDuplicate([{ id: 'x', type: 'book', title: 'Jiný', authors: [], key: 'nov20' }], { type: 'book', title: 'Úplně jiný', authors: [], key: 'nov20' })?.id, 'x');
  eq('duplicates by title + year + first author', !!findDuplicate([{ id: 'x', type: 'book', title: 'Dějiny  filmu', authors: [{ family: 'novák' }], year: '2020' }], { type: 'book', title: 'dejiny filmu', authors: [{ family: 'Novák' }], year: '2020' }), true);
}

// ---- limits
{
  const p = newProject();
  p.research!.refs = Array.from({ length: RESEARCH_REFS_MAX }, (_, i) => ({ id: `r${i}`, type: 'book', title: `T${i}`, authors: [] }));
  const s = applyImport(p, parseImport(CSL, 'csl'), 'add');
  eq('a full research: nothing added, said', [s.added, researchOf(p).refs.length, s.errors.some((e) => e.includes('plná'))], [0, RESEARCH_REFS_MAX, true]);
}

// ---- G4 findings: quotation marks, pages, „Aktualizovat“, notes imported again, names in braces
{
  eq('an apostrophe never ends a quotation', parseNoteText("“The author's view is clear.” (Smith, 2020, p. 4) Mine."), [{ quote: "The author's view is clear.", cite: 'Smith, 2020, p. 4', page: '4', text: 'Mine.' }]);
  eq('typewriter marks: an apostrophe inside a word never ends it', parseNoteText("'It's fine,' she said. (Smith, 2020, p. 9)").map((q) => q.quote), ["It's fine,"]);
  eq('nested quotation marks stay in the quotation', parseNoteText('„Řekl „ne“ a odešel.“ (Novák, 2020, s. 5)').map((q) => q.quote), ['Řekl „ne“ a odešel.']);
  eq('a year is no page', [pageOf('Novák, 2020'), pageOf('Novák, 2020, 15'), pageOf('Novák, 2020, p. 12-13')], [undefined, '15', '12–13']);
  const p = newProject();
  applyImport(p, parseImport(CSL, 'csl'));
  const id = researchOf(p).refs[0].id;
  researchOf(p).refs[0] = { ...researchOf(p).refs[0], accessed: '2026-01-02', lang: 'cs', publisher: 'Staré' };
  const notes = researchOf(p).notes.length;
  applyImport(p, parseImport(CSL, 'csl'), 'update');
  eq('„Aktualizovat“ keeps fields the file lacks, takes what it has', [researchOf(p).refs[0].id, researchOf(p).refs[0].accessed, researchOf(p).refs[0].lang, researchOf(p).refs[0].publisher], [id, '2026-01-02', 'cs', 'Academia']);
  eq('imported again: no note twice (with or without a quotation)', researchOf(p).notes.length, notes);
  eq('a braced accent is a name, not an institution', bibtexNames('{\\v{C}}apek, Karel'), [{ family: 'Čapek', given: 'Karel' }]);
  // #615: „Last, Suffix, First“ – the suffix after the first name, the same from all three formats.
  const king = { family: 'King', given: 'Martin Luther Jr.' };
  const berg = { family: 'van der Berg', given: 'Anna Jr.' };
  eq('BibTeX: a suffix between the surname and the first name', bibtexNames('King, Jr., Martin Luther and van der Berg, Anna'), [king, { family: 'van der Berg', given: 'Anna' }]);
  eq('… a particle, a suffix in braces', bibtexNames('van der Berg, Jr., Anna and King, {Jr.}, Martin Luther'), [berg, king]);
  eq('… an empty part', bibtexNames('King, , Martin and King, Jr., and King, Martin, and King, ,'), [{ family: 'King', given: 'Martin' }, { family: 'King', given: 'Jr.' }, { family: 'King', given: 'Martin' }, { family: 'King' }]);
  eq('… the suffix in braces with the surname', bibtexNames('{King, Jr.}, Martin Luther and Martin Luther {King, Jr.}'), [king, king]);
  eq('… the suffix last, as RIS has it', bibtexNames('King, Martin Luther, Jr. and Gates, William Henry, III and Novák, Jan, CSc. and Malá, Olga, Ph.D.'), [king, { family: 'Gates', given: 'William Henry III' }, { family: 'Novák', given: 'Jan CSc.' }, { family: 'Malá', given: 'Olga Ph.D.' }]);
  eq('… an initial is no suffix', bibtexNames('Smith, Jr., V. and Novák, Ing., V.'), [{ family: 'Smith', given: 'V. Jr.' }, { family: 'Novák', given: 'V. Ing.' }]);
  eq('… a thin space is no comma', bibtexNames('Rowling, J.\\,K.'), [{ family: 'Rowling', given: 'J. K.' }]);
  eq('… a surname of more words in braces, an accent in braces', bibtexNames('Ren{\\\'e} {van der Berg} and Karel {\\v C}apek and {\\v C}apek, Karel'), [{ family: 'van der Berg', given: 'René' }, { family: 'Čapek', given: 'Karel' }, { family: 'Čapek', given: 'Karel' }]);
  {
    const novak = { family: 'Novák', given: 'Jan' };
    const all = [novak, novak, king, berg];
    const bib = parseImport('@book{k1,\n title = {T},\n author = {Jan Novák and Novák, Jan and King, Jr., Martin Luther and van der Berg, Jr., Anna},\n editor = {Jan Novák and Novák, Jan and King, Jr., Martin Luther and van der Berg, Jr., Anna}\n}', 'bibtex').refs[0].ref;
    const risNames = (tag: string) => ['Novák, Jan', 'Novák, Jan', 'King, Martin Luther, Jr.', 'van der Berg, Anna, Jr.'].map((x) => `${tag}  - ${x}\n`).join('');
    const ris = parseImport(`TY  - BOOK\nTI  - T\n${risNames('AU')}${risNames('ED')}ER  - \n`, 'ris').refs[0].ref;
    const cslN = [novak, novak, { family: 'King', given: 'Martin Luther', suffix: 'Jr.' }, { family: 'Berg', 'non-dropping-particle': 'van der', given: 'Anna', suffix: 'Jr.' }];
    const csl = parseCslJson(JSON.stringify([{ type: 'book', title: 'T', author: cslN, editor: cslN }])).refs[0].ref;
    eq('the three forms of a name: the same authors and editors from BibTeX, RIS and CSL-JSON', [bib, ris, csl].map((r) => [r.authors, r.editors]), [[all, all], [all, all], [all, all]]);
    // Imported before the fix: the same source, its name put right.
    const p = newProject();
    const src = '@book{king1963,\n title = {Strength to Love},\n author = {King, Jr., Martin Luther},\n year = 1963\n}';
    applyImport(p, parseImport(src, 'bibtex'));
    researchOf(p).refs[0].authors = [{ family: 'King', given: 'Jr. Martin Luther' }];
    const sum = applyImport(p, parseImport(src, 'bibtex'), 'update');
    eq('… imported again: the wrong order put right, no second source', [sum.added, sum.updated, researchOf(p).refs.map((r) => r.authors)], [0, 1, [[king]]]);
    delete researchOf(p).refs[0].key;
    researchOf(p).refs[0].authors = [{ family: 'King', given: 'Jr. Martin Luther' }];
    applyImport(p, parseImport(src, 'bibtex'), 'update');
    eq('… found by its title, year and surname too', researchOf(p).refs.map((r) => r.authors), [[king]]);
  }
  eq('an institution in braces', bibtexNames('{Česká televize}'), [{ literal: 'Česká televize' }]);
}

// ---- BibTeX with an unclosed brace: that entry is an error, the next ones still read (G4 R2)
{
  const bib = '@book{a, title = {Dobrá}, year = 2020}\n@book{b, title = {Chybí závorka, year = 2021,\n@book{c, title = {Další}, author = {Novák, Jan}}\n';
  const r = parseImport(bib, 'bibtex');
  eq('unclosed brace: the entry reported, the others read', [r.refs.map((x) => x.ref.title), r.errors.length === 1 && /závork/.test(r.errors[0])], [['Dobrá', 'Další'], true]);
}

// ---- CSL-JSON export back
{
  const p = newProject();
  applyImport(p, parseImport(CSL, 'csl'));
  const again = parseImport(toCslJson(researchOf(p).refs), 'csl');
  eq('export → import gives the same sources', again.refs.map((x) => x.ref), researchOf(p).refs.map(({ id: _id, ...r }) => r));
}

// ---- repeated fields and other shapes of a value: nothing goes silently (#590)
{
  const bib = parseImport(readFileSync(join(process.cwd(), 'tests', 'fixtures', 'zotero-notes.bib'), 'utf8'), 'bibtex');
  const texts = (i: number) => bib.refs[i].quotes.map((q) => q.quote || q.text);
  eq('BibTeX: two notes of a source (an annote each), three and a note field', [texts(0), texts(1), bib.errors], [['První poznámka.', 'Druhá poznámka.'], ['Alfa.', 'Citát.', 'Beta.', 'Gama.'], []]);
  eq('… a field of one value: the first that is not empty; names of both fields, each once', [bib.refs[1].ref.title, bib.refs[1].ref.authors], ['Kniha se třemi poznámkami', [{ family: 'Ukázka', given: 'Petr' }, { family: 'Další', given: 'Eva' }]]);
  eq('… repeated keywords spoil nothing', [bib.refs[0].ref.title, bib.refs[0].ref.year, bib.refs[0].ref.volume], ['Vymyšlený film', '2021', '7']);
  eq('… two of the same name in one field stay two', parseImport('@book{a, title={T}, author={Novák, Jan and Novák, Jan}}', 'bibtex').refs[0].ref.authors.length, 2);
  const p = newProject();
  const s1 = applyImport(p, bib);
  const s2 = applyImport(p, bib, 'update');
  eq('… into the project: all at their source, the same file again adds none', [s1.quotes, s2.quotes, s2.updated, researchOf(p).notes.map((n) => researchOf(p).refs.findIndex((r) => r.id === n.ref))], [6, 0, 2, [0, 0, 1, 1, 1, 1]]);
  const long = parseImport('@book{a, title={T}, annote={' + 'dlouhá '.repeat(Math.ceil(RNOTE_TEXT_MAX / 7) + 10) + '}, annote={ne\u200Bviditelný}}', 'bibtex');
  const q = newProject();
  eq('… a note over the limit or with invisible characters: not twice either', [applyImport(q, long).quotes, applyImport(q, long).quotes], [2, 0]);

  const ris = parseImport('TY  - BOOK\nTI  - \nTI  - Druhý název\nAU  - King, Martin, Jr.\nCY  - \nCY  - Brno\nEP  - 20\nN1  - Alfa\nN1  - Beta\nN1  - Gama\nKW  - a\nKW  - b\nER  - \n', 'ris');
  eq('RIS: the first value that is not empty, every note, a name\'s suffix, an end page alone', [ris.refs[0].ref, ris.refs[0].quotes.map((x) => x.text)], [{ type: 'book', title: 'Druhý název', authors: [{ family: 'King', given: 'Martin Jr.' }], place: 'Brno', pages: '20' }, ['Alfa', 'Beta', 'Gama']]);

  const one = (o: object) => parseCslJson(JSON.stringify([{ title: 'T', ...o }])).refs[0];
  eq('CSL: values as lists', one({ title: ['', 'Název'], ISBN: ['978-80-00-00000-0'], 'container-title': ['Časopis'], DOI: ['10.1/x'] }).ref, { type: 'other', title: 'Název', authors: [], container: 'Časopis', doi: '10.1/x', isbn: '978-80-00-00000-0' });
  eq('CSL: names – a text, one without a list, an empty author with a director', [one({ author: ['Novák, Jan', 'Česká televize'] }), one({ author: { family: 'Novák' } }), one({ author: 'Novák, Jan' }), one({ author: [], director: [{ family: 'Forman' }] })].map((x) => x.ref.authors), [[{ family: 'Novák', given: 'Jan' }, { literal: 'Česká televize' }], [{ family: 'Novák' }], [{ family: 'Novák', given: 'Jan' }], [{ family: 'Forman' }]]);
  eq('CSL: the particle before a surname and a suffix', one({ author: [{ family: 'Fontaine', 'non-dropping-particle': 'La', 'dropping-particle': 'de', given: 'Jean' }, { family: 'King', given: 'Martin', suffix: 'Jr.' }] }).ref.authors, [{ family: 'La Fontaine', given: 'Jean de' }, { family: 'King', given: 'Martin Jr.' }]);
  eq('CSL: a date without the outer list', [one({ issued: { 'date-parts': [2020, 5] } }).ref.year, one({ accessed: { 'date-parts': [2026, 1, 2] } }).ref.accessed], ['2020', '2026-01-02']);
  eq('CSL: every note – a list, the annote variable', one({ note: ['Alfa', '<p>Beta</p>'], annote: 'Gama' }).quotes.map((x) => x.text), ['Alfa', 'Beta', 'Gama']);

  const md = parseImport('# Poznámky\n(20. 12. 2026 10:00:00)\n\nPoznámky k filmu jsou důležité.\n\nNotes on directing.\n\n(1984)\n\n(1914-1918)\n\nPoznámky (1. díl)\n', 'md');
  eq('Markdown: the heading and date left out, a sentence starting with „Poznámky“ kept', md.quotes, [{ quote: '', text: 'Poznámky k filmu jsou důležité.\n\nNotes on directing.\n\n(1984)\n\n(1914-1918)\n\nPoznámky (1. díl)' }]);
  eq('… the date on its own line, English', parseNoteText('Annotations\n(3/4/2026, 1:00:00 PM)\nText'), [{ quote: '', text: 'Text' }]);
  eq('CSL: the type and dates as lists, a year as a text', [one({ type: ['book'] }).ref.type, one({ issued: [{ 'date-parts': [[2020]] }] }).ref.year, one({ issued: { 'date-parts': '2020' } }).ref.year], ['book', '2020', '2020']);
  eq('an unknown entity stays as it is', htmlToText('<p>&constructor;</p>'), '&constructor;');
  const twice = parseImport('@book{a, title={T}, annote={„Ano.“ (X, 2020, s. 1)}, annote={„Ano.“ (X, 2020, s. 9)}, note={„Ano.“ (X, 2020, s. 9)}}', 'bibtex');
  const t = newProject();
  eq('the same words on two pages: two quotations, imported again none', [applyImport(t, twice).quotes, applyImport(t, twice).quotes, researchOf(t).notes.map((n) => n.page)], [2, 0, ['1', '9']]);
  // A new highlight of the same words comes with the next export, whatever its order; a page changed here isn't doubled.
  const q1 = '„Ano.“ (X, 2020, s. 1)';
  const q9 = '„Ano.“ (X, 2020, s. 9)';
  const next = newProject();
  const imp = (...notes: string[]) => applyImport(next, parseCslJson(JSON.stringify([{ title: 'T', note: notes }]))).quotes;
  eq('… one more in the next export: added, then none', [imp(q1), imp(q9, q1), imp(q9, q1), researchOf(next).notes.map((n) => n.page)], [1, 1, 0, ['1', '9']]);
  researchOf(next).notes[0].page = '2';
  eq('… a page changed here: not added again', imp(q9, q1), 0);
  // A comment changed here: the quotation is still found by its page, the new page comes as its own.
  const commented = newProject();
  applyImport(commented, parseCslJson(JSON.stringify([{ title: 'T', note: q1 }])));
  researchOf(commented).notes[0].text = 'Můj komentář';
  applyImport(commented, parseCslJson(JSON.stringify([{ title: 'T', note: [q9, q1] }])));
  eq('… a comment changed here: page 1 stays, page 9 added', researchOf(commented).notes.map((n) => [n.page, n.text]), [['1', 'Můj komentář'], ['9', '']]);
  // One source in two entries of a file: its quotations are taken together.
  const entry = (note: string) => ({ title: 'T', DOI: '10.1/dva', note });
  const file = (...notes: string[]) => parseCslJson(JSON.stringify(notes.map(entry)));
  const pages = (first: string[], ...then: string[]) => {
    const x = newProject();
    if (first.length) applyImport(x, file(...first));
    applyImport(x, file(...then));
    return [researchOf(x).refs.length, researchOf(x).notes.map((n) => n.page)];
  };
  eq('a source twice in a file: the same quotation once; a new page added, the one here not twice', [pages([], q1, q1), pages([q9], q1, q9)], [[1, ['1']], [1, ['9', '1']]]);
  eq('CSL: a date as a text – its year', one({ issued: '2020-05-01' }).ref.year, '2020');
  eq('an ISBN in brackets is no date', parseNoteText('(978-80-200-0000-0)'), [{ quote: '', text: '(978-80-200-0000-0)' }]);
  eq('… a heading with its date in brackets', parseNoteText('Annotations (3/4/2026, 1:00:00 PM)\nText'), [{ quote: '', text: 'Text' }]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
