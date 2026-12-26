// Citation styles (#284, D-149): ČSN ISO 690, APA 7, Chicago author–date, MLA 9 – bibliography entries of the
// main kinds of sources, citations in the text, locators, the language of each style and the order.
import { bibliography, bibliographyTitle, bibNames, editionText, formatBibliography, formatInText, initials, locatorText, plain, yearLetters } from '../src/citations';
import { CITE_STYLES, type Reference } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const book: Reference = { id: 'b', type: 'book', title: 'Dějiny filmu', authors: [{ family: 'Novák', given: 'Jan Petr' }], year: '2020', place: 'Praha', publisher: 'Academia', isbn: '978-80-200-0000-0' };
const two: Reference = { ...book, id: 't', authors: [{ family: 'Novák', given: 'Jan' }, { family: 'Svoboda', given: 'Petr' }] };
const many: Reference = { ...book, id: 'm', authors: [{ family: 'A', given: 'X' }, { family: 'B', given: 'Y' }, { family: 'C', given: 'Z' }, { family: 'D', given: 'W' }] };
const article: Reference = { id: 'a', type: 'article-journal', title: 'Střih a čas', authors: [{ family: 'Dvořák', given: 'Eva' }], year: '2019', container: 'Iluminace', volume: '31', issue: '2', pages: '5–20', doi: '10.1234/ilu.2019' };
const web: Reference = { id: 'w', type: 'webpage', title: 'Archiv', authors: [{ literal: 'Národní filmový archiv' }], year: '2024', url: 'https://nfa.cz/archiv', accessed: '2026-12-20' };
const chapter: Reference = { id: 'c', type: 'chapter', title: 'Kapitola', authors: [{ family: 'Malá', given: 'Ivana' }], editors: [{ family: 'Velký', given: 'Ota' }], year: '2018', container: 'Sborník', publisher: 'NAMU', place: 'Praha', pages: '10–30' };

// ---- names
{
  eq('initials', [initials('Jan Petr'), initials('Jean-Luc'), initials('J.')], ['J. P.', 'J.-L.', 'J.']);
  eq('ČSN ISO 690: first inverted in capitals, „a“, more than three = a kol.', [bibNames(two.authors, 'iso690'), bibNames(many.authors, 'iso690')], ['NOVÁK, Jan a Petr SVOBODA', 'A, X a kol.']);
  eq('APA: initials, „&“', bibNames(two.authors, 'apa'), 'Novák, J., & Svoboda, P.');
  eq('MLA: three or more = et al.', [bibNames(two.authors, 'mla'), bibNames(many.authors, 'mla')], ['Novák, Jan, and Petr Svoboda', 'A, X, et al.']);
  eq('Chicago: „and“', bibNames(two.authors, 'chicago'), 'Novák, Jan, and Petr Svoboda');
  eq('an institution as it is (capitals in ČSN)', [bibNames(web.authors, 'iso690'), bibNames(web.authors, 'apa')], ['NÁRODNÍ FILMOVÝ ARCHIV', 'Národní filmový archiv']);
}

// ---- bibliography entries
{
  const f = (r: Reference, s: 'iso690' | 'apa' | 'chicago' | 'mla') => plain(formatBibliography(r, s));
  eq('ČSN ISO 690 book', f(book, 'iso690'), 'NOVÁK, Jan Petr. Dějiny filmu. Praha: Academia, 2020. ISBN 978-80-200-0000-0.');
  eq('ČSN ISO 690 article', f(article, 'iso690'), 'DVOŘÁK, Eva. Střih a čas. Iluminace. 2019, 31(2), s. 5–20. Dostupné z: https://doi.org/10.1234/ilu.2019');
  eq('ČSN ISO 690 web', f(web, 'iso690'), 'NÁRODNÍ FILMOVÝ ARCHIV. Archiv [online]. 2024. [cit. 2026-12-20]. Dostupné z: https://nfa.cz/archiv');
  eq('APA book', f(book, 'apa'), 'Novák, J. P. (2020). Dějiny filmu. Academia.');
  eq('APA article', f(article, 'apa'), 'Dvořák, E. (2019). Střih a čas. Iluminace, 31(2), 5–20. https://doi.org/10.1234/ilu.2019');
  eq('APA chapter', f(chapter, 'apa'), 'Malá, I. (2018). Kapitola. In Sborník (pp. 10–30). NAMU.');
  eq('Chicago book', f(book, 'chicago'), 'Novák, Jan Petr. 2020. Dějiny filmu. Praha: Academia.');
  eq('Chicago article', f(article, 'chicago'), 'Dvořák, Eva. 2019. “Střih a čas.” Iluminace 31 (2): 5–20. https://doi.org/10.1234/ilu.2019.');
  eq('MLA book', f(book, 'mla'), 'Novák, Jan Petr. Dějiny filmu. Academia, 2020.');
  eq('MLA article', f(article, 'mla'), 'Dvořák, Eva. “Střih a čas.” Iluminace, vol. 31, no. 2, 2019, pp. 5–20. https://doi.org/10.1234/ilu.2019.');
  eq('titles in italics: a book’s title, an article’s journal', [formatBibliography(book, 'apa').filter((r) => r.i).map((r) => r.t), formatBibliography(article, 'apa').filter((r) => r.i).map((r) => r.t)], [['Dějiny filmu'], ['Iluminace', '31']]);
  eq('no year: n.d. in English styles', plain(formatBibliography({ ...book, year: undefined }, 'apa')).includes('(n.d.)'), true);
  eq('a source without anything still gives a line', CITE_STYLES.every((s) => plain(formatBibliography({ id: 'x', type: 'other', title: '', authors: [] }, s.id)).length > 0), true);
  eq('editors when there are no authors', plain(formatBibliography({ id: 'e', type: 'book', title: 'S', authors: [], editors: [{ family: 'Velký', given: 'Ota' }], year: '2000' }, 'apa')), 'Velký, O. (Ed.). (2000). S.');
}

// ---- in the text
{
  eq('ČSN ISO 690', [formatInText(book, 'iso690', '12'), formatInText(two, 'iso690'), formatInText(many, 'iso690')], ['(Novák, 2020, s. 12)', '(Novák a Svoboda, 2020)', '(A a kol., 2020)']);
  eq('APA', [formatInText(book, 'apa', '12'), formatInText(book, 'apa', '12–15'), formatInText(two, 'apa'), formatInText(many, 'apa')], ['(Novák, 2020, p. 12)', '(Novák, 2020, pp. 12–15)', '(Novák & Svoboda, 2020)', '(A et al., 2020)']);
  eq('Chicago', formatInText(book, 'chicago', '12'), '(Novák 2020, 12)');
  eq('MLA', formatInText(book, 'mla', '12'), '(Novák 12)');
  eq('a locator that is not a page stays', [locatorText('kap. 3', 'iso690'), locatorText('', 'apa')], ['kap. 3', '']);
  eq('no year in Czech', formatInText({ ...book, year: undefined }, 'iso690'), '(Novák, b. r.)');
  eq('an institution', formatInText(web, 'apa'), '(Národní filmový archiv, 2024)');
}

// ---- the list and its title (language of the style)
{
  const list = bibliography([web, article, book], 'iso690').map((r) => plain(r).slice(0, 6));
  eq('sorted by the first author (Czech order)', list, ['DVOŘÁK', 'NÁRODN', 'NOVÁK,']);
  eq('title by the style (ISO in Czech, the others in English)', [bibliographyTitle('iso690'), bibliographyTitle('apa'), CITE_STYLES.every((s) => bibliographyTitle(s.id).length > 0)], ['Seznam zdrojů', 'References', true]);
}

// ---- G4 findings: no author, web pages, editions, no year, same author and year, tidy punctuation
{
  const anon: Reference = { id: 'x', type: 'book', title: 'Kronika města', authors: [], year: '1890', publisher: 'Obec' };
  eq('APA without an author: the title leads', plain(formatBibliography(anon, 'apa')), 'Kronika města. (1890). Obec.');
  eq('Chicago without an author: the title leads', plain(formatBibliography(anon, 'chicago')), 'Kronika města. 1890. Obec.');
  const page: Reference = { id: 'w', type: 'webpage', title: 'Historie', authors: [{ family: 'Novák', given: 'Jan' }], year: '2024', container: 'Filmový web', url: 'https://example.org/h' };
  const apa = formatBibliography(page, 'apa');
  eq('APA web page: its title in italics, the site not', [apa.find((x) => x.t === 'Historie')?.i, apa.some((x) => x.t.includes('Filmový web') && x.i)], [true, false]);
  eq('Chicago web page: the site not in italics', formatBibliography(page, 'chicago').some((x) => x.t.includes('Filmový web') && x.i), false);
  eq('an edition given as a number', [editionText('2', 'iso690'), editionText('2', 'apa'), editionText('3', 'mla'), editionText('11', 'apa'), editionText('rev. ed.', 'apa')], ['2. vyd.', '2nd ed.', '3rd ed.', '11th ed.', 'rev. ed.']);
  eq('ČSN ISO 690 without a year: [b. r.] in the list too', plain(formatBibliography({ ...anon, year: undefined }, 'iso690')).includes('Obec, [b. r.].'), true);
  eq('a title ending with „?“ gets no full stop after it', plain(formatBibliography({ ...anon, title: 'Proč?' }, 'iso690')).includes('Proč?.'), false);
  eq('initials of „J.P.“', initials('J.P.'), 'J. P.');
  eq('an ellipsis in a title or a URL stays', ['iso690', 'apa', 'chicago', 'mla'].map((st) => plain(formatBibliography({ ...anon, title: 'Co dál...', url: 'https://x.org/a...b' }, st as 'apa')).includes('Co dál...') && plain(formatBibliography({ ...anon, title: 'Co dál...', url: 'https://x.org/a...b' }, st as 'apa')).includes('a...b')), [true, true, true, true]);
  const a: Reference = { id: 'ya', type: 'book', title: 'Alfa', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' };
  const b: Reference = { id: 'yb', type: 'book', title: 'Beta', authors: [{ family: 'Novák', given: 'Jan' }], year: '2020' };
  const letters = yearLetters([b, a, book, article], 'apa');
  eq('same author and year: 2020a / b / c by title, others none', [letters.get('ya'), letters.get('yb'), letters.get(book.id), letters.has(article.id)], ['a', 'b', 'c', false]);
  eq('the letter in the text and in the list', [formatInText(b, 'apa', undefined, 'b'), plain(bibliography([a, b], 'apa')[1]).includes('(2020b)')], ['(Novák, 2020b)', true]);
}

// #690: a suffix of the name has a comma before it (APA, MLA, Chicago); ČSN ISO 690 as before.
{
  const king = [{ family: 'King', given: 'Martin Luther Jr.' }];
  const all = (given: string) => (['apa', 'mla', 'chicago', 'iso690'] as const).map((s) => bibNames([{ family: 'King', given }], s));
  eq('#690 Jr. in every style', all('Martin Luther Jr.'), ['King, M. L., Jr.', 'King, Martin Luther, Jr.', 'King, Martin Luther, Jr.', 'KING, Martin Luther Jr.']);
  eq('#690 III, a comma written already, no full stop', [all('William Henry III').slice(0, 2), all('Martin Luther, Jr.').slice(0, 2), all('Jan ml').slice(0, 2)], [['King, W. H., III', 'King, William Henry, III'], ['King, M. L., Jr.', 'King, Martin Luther, Jr.'], ['King, J., ml', 'King, Jan, ml']]);
  eq('#690 no suffix: an initial, only the suffix, a name that only looks so', [all('Jan V.').slice(0, 2), all('Jr.')[1], all('Marie Srna')[1]], [['King, J. V.', 'King, Jan V.'], 'King, Jr.', 'King, Marie Srna']);
  eq('#690 „Jun“ is also a given name, „Jun.“ a suffix', [all('Xiao Jun').slice(0, 2), all('Petr Jun.').slice(0, 2)], [['King, X. J.', 'King, Xiao Jun'], ['King, P., Jun.', 'King, Petr, Jun.']]);
  const second = (given: string) => (['mla', 'chicago'] as const).map((s) => bibNames([{ family: 'Novák', given: 'Jan' }, { family: 'King', given }], s).replace(/^Novák, Jan, a(?:nd)? /, ''));
  eq('#690 the second author: behind the surname', [second('Martin Luther Jr.'), second('William Henry III'), second('Eva')], [['Martin Luther King, Jr.', 'Martin Luther King, Jr.'], ['William Henry King III', 'William Henry King III'], ['Eva King', 'Eva King']]);
  eq('#690 a whole entry', plain(formatBibliography({ id: 'k', type: 'book', title: 'Strength to Love', year: '1963', authors: king } as never, 'apa')).startsWith('King, M. L., Jr. (1963). '), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
