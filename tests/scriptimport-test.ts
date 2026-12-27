// Script import (#301): formats sniffed, text decoded, plain text and PDF lines read by their layout,
// Word documents through our ZIP reader (zip bomb, encrypted, damaged), Markdown, limits, the preview's
// counts and the project an import becomes.
import { deflateRawSync } from 'node:zlib';
import { cpuMs } from './cputime';
import { flatToFountain, readDocx } from '../src/docx';
import { layoutToScript, looksLaidOut, numberPair, pageFurniture, splitSceneNumber, textLines, withoutMarks, type LayoutLine } from '../src/layoutimport';
import { pdfLines, type PdfItem, type PdfPage } from '../src/pdfimport';
import { parseFountain } from '../src/fountain';
import { countTypes, decodeText, ImportError, importedProject, importFormat, IMPORT_MAX_BYTES, markdownToFountain, mdInline, parseImport } from '../src/scriptimport';
import { openZip, ZipError } from '../src/unzip';
import type { Block, TitleMeta } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const rejects = async (name: string, f: () => Promise<unknown>, part: string, cls: new (...a: never[]) => Error = ImportError) => {
  try {
    await f();
    eq(name, 'no error', part);
  } catch (e) {
    eq(name, e instanceof cls && (e as Error).message.includes(part) ? part : String(e), part);
  }
};
const shape = (bs: Block[]) => bs.map((b) => [b.type, b.text]);
const enc = (s: string) => new TextEncoder().encode(s);

// ------------------------------------------------------------------ format and text

eq('format: by content – PDF even when named .txt', importFormat('a.txt', enc('%PDF-1.7 …')), 'pdf');
eq('format: FDX content in a .txt', importFormat('a.txt', enc('<?xml version="1.0"?>\n<FinalDraft Version="5">')), 'fdx');
eq('format: extensions', ['a.fdx', 'a.fountain', 'a.spmd', 'a.md', 'a.markdown', 'a.txt', 'A.TXT'].map((n) => importFormat(n, enc('x'))), ['fdx', 'fountain', 'fountain', 'md', 'md', 'txt', 'txt']);
eq('format: a .pdf / .docx that is not one is refused', [importFormat('a.pdf', enc('hello')), importFormat('a.docx', enc('hello'))], [null, null]);
eq('format: a ZIP not named .docx, other files', [importFormat('a.zip', new Uint8Array([0x50, 0x4b, 3, 4])), importFormat('a.exe', enc('MZ')), importFormat('a.json', enc('{}'))], [null, null, null]);
eq('decode: UTF-8 with BOM', decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...enc('Žluť')])), 'Žluť');
eq('decode: Windows-1250 (older Czech files)', decodeText(new Uint8Array([0x8e, 0x6c, 0x75, 0x9d])), 'Žluť');
eq('decode: UTF-16 LE with BOM', decodeText(new Uint8Array([0xff, 0xfe, 0x41, 0, 0x7e, 1])), 'Až'.slice(0, 1) + 'ž');

// ------------------------------------------------------------------ plain text laid out

const SCRIPT_TXT = [
  '                              MŮJ FILM',
  '',
  '                             Scénář',
  '                           Jana Nováková',
  '',
  'INT. KAVÁRNA - DEN',
  '',
  'Petr sedí u okna a čeká. Venku',
  'prší.',
  '',
  '                      PETR (V.O.)',
  '               (tiše)',
  '          Kde je Jana? Měla tu',
  '          být v deset.',
  '',
  '                                             STŘIH NA:',
  '',
  '12   EXT. ULICE - NOC   12',
  '',
  '                      JANA',
  '          Už jdu!',
  '                         (MORE)',
].join('\n');
const tl = textLines(SCRIPT_TXT);
eq('text: laid out (cues and dialogue indented)', looksLaidOut(tl), true);
eq('text: Fountain is not laid out', looksLaidOut(textLines('INT. DŮM - DEN\n\nPetr jde.\n\nPETR\nAhoj.\n\nJANA\nAhoj!\n')), false);
const txt = layoutToScript(tl);
eq('text: elements by indentation and capitals; wrapped lines joined; (MORE) dropped', shape(txt.blocks), [
  ['scene', 'INT. KAVÁRNA - DEN'],
  ['action', 'Petr sedí u okna a čeká. Venku prší.'],
  ['character', 'PETR (V.O.)'],
  ['parenthetical', '(tiše)'],
  ['dialogue', 'Kde je Jana? Měla tu být v deset.'],
  ['transition', 'STŘIH NA:'],
  ['scene', 'EXT. ULICE - NOC'],
  ['character', 'JANA'],
  ['dialogue', 'Už jdu!'],
]);
eq('text: title page before the first heading (centered lines)', [txt.meta.title, txt.meta.credit, txt.meta.author], ['MŮJ FILM', 'Scénář', 'Jana Nováková']);
eq('text: dropped lines counted', txt.dropped, 1);
eq('text: one scene numbered only → its number stays, told (#604)', [Object.values(txt.sceneLock?.numbers ?? {}), txt.numbersNote], [['12'], 'Číslo v souboru nemá 1 z 2 scén – čísla ze souboru zůstala, chybějící se doplnila podle předchozí scény (např. 12A).']);
eq('scene numbers around a heading', [splitSceneNumber('12A INT. DŮM - DEN 12A'), splitSceneNumber('INT. DŮM - DEN 7'), splitSceneNumber('12 opic')], [{ text: 'INT. DŮM - DEN', no: '12A' }, { text: 'INT. DŮM - DEN', no: '7' }, { text: '12 opic' }]);
{
  const lines = ['1  INT. A - DEN  1', '', 'Akce.', '', '1A  INT. B - DEN  1A', '', 'Akce.', '', '                    PETR', '          Ahoj.', '', '                    JANA', '          Ahoj.', '', '                    PETR', '          Čau.'].join('\n');
  const r = layoutToScript(textLines(lines));
  eq('text: production scene numbers (1, 1A) locked', r.sceneLock ? Object.values(r.sceneLock.numbers) : null, ['1', '1A']);
}
{
  const r = layoutToScript(textLines(['INT. A - DEN', '', '                    PETR', '          (k Janě,', '          tiše)', '          Ahoj.', '', 'FADE OUT.'].join('\n')));
  eq('text: a parenthetical over two lines; FADE OUT. at the margin is a transition', shape(r.blocks), [
    ['scene', 'INT. A - DEN'],
    ['character', 'PETR'],
    ['parenthetical', '(k Janě, tiše)'],
    ['dialogue', 'Ahoj.'],
    ['transition', 'FADE OUT.'],
  ]);
}
{
  // Form feeds are pages: the page number at the top of page 2 goes, a number in the text stays.
  const r = layoutToScript(textLines(['INT. A - DEN', '', 'Má 12.', '', '                    PETR', '          Ahoj.', '\f                                                   2.', 'Akce dál.'].join('\n')));
  eq('text: page number at a page edge dropped, "12." in the text kept', shape(r.blocks), [['scene', 'INT. A - DEN'], ['action', 'Má 12.'], ['character', 'PETR'], ['dialogue', 'Ahoj.'], ['action', 'Akce dál.']]);
}

// ------------------------------------------------------------------ PDF lines

const CW = 7.2;
/** A line of pieces at `chars` characters from the left edge (Courier 12, 1.5" margin = 15 chars). */
const line = (y: number, ...parts: [number, string][]): PdfItem[] => parts.map(([chars, str]) => ({ str, x: chars * CW, y, w: str.length * CW, h: 12 }));
const page = (items: PdfItem[]): PdfPage => ({ width: 612, height: 792, items });
const TITLE = page([...line(500, [35, 'MŮJ FILM']), ...line(470, [37, 'Scénář']), ...line(458, [34, 'Jana Nováková']), ...line(100, [15, 'Kontakt: jana@example.cz'])]);
const P2 = page([
  ...line(740, [72, '2.']),
  ...line(700, [10, '1'], [15, 'INT. KAVÁRNA - DEN'], [76, '1']),
  ...line(676, [15, 'Petr sedí u okna a'], [34, 'čeká.']),
  ...line(664, [15, 'Venku prší.']),
  ...line(640, [37, 'PETR']),
  ...line(628, [31, '(tiše)']),
  ...line(616, [25, 'Kde je Jana?']),
  ...line(592, [25, 'JANA'], [55, 'PETR']),
  ...line(580, [18, 'Tady.'], [48, 'Konečně!']),
  ...line(568, [48, 'Pojď.']),
  ...line(544, [15, 'Odcházejí.']),
  ...line(520, [63, 'STŘIH NA:']),
  ...line(520, [80, '*']),
  ...line(60, [37, '(MORE)']),
]);
const pl = pdfLines([TITLE, P2]);
const pdf = layoutToScript(pl);
eq('PDF: elements, dual dialogue one column after the other, page number / MORE / revision mark dropped', shape(pdf.blocks), [
  ['scene', 'INT. KAVÁRNA - DEN'],
  ['action', 'Petr sedí u okna a čeká. Venku prší.'],
  ['character', 'PETR'],
  ['parenthetical', '(tiše)'],
  ['dialogue', 'Kde je Jana?'],
  ['character', 'JANA'],
  ['dialogue', 'Tady.'],
  ['character', 'PETR'],
  ['dialogue', 'Konečně! Pojď.'],
  ['action', 'Odcházejí.'],
  ['transition', 'STŘIH NA:'],
]);
eq('PDF: page 1 without a heading is the title page', [pdf.meta.title, pdf.meta.credit, pdf.meta.author, pdf.meta.contact], ['MŮJ FILM', 'Scénář', 'Jana Nováková', 'Kontakt: jana@example.cz']);
eq('PDF: the scene number in the margins read (not in the heading)', pl.find((l) => l.text.startsWith('INT.'))?.sceneNo, '1');
eq('PDF: plain 1 for the only scene → not locked', pdf.sceneLock, null);
eq('PDF: empty pages → no lines', pdfLines([page([])]), []);
{
  // Another scale (a PDF printed at 90 %): positions measured in its own character width.
  const s = 0.9;
  const scaled = page(P2.items.map((it) => ({ ...it, x: it.x * s, w: it.w * s, h: it.h * s, y: it.y * s })));
  eq('PDF: a scaled page reads the same', shape(layoutToScript(pdfLines([scaled])).blocks).slice(0, 5), shape(pdf.blocks).slice(0, 5));
}

{
  // #617: a wide space within a line is no dual dialogue – one element, its words in their order.
  // The rest of the page in lines of one distance (the reader measures it).
  const full = Array.from({ length: 12 }, (_, i) => line(400 - i * 12, [15, 'Voda teče dál.'])).flat();
  const read = (...rows: PdfItem[][]) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...rows.flat(), ...full])])).blocks).slice(1, -1);
  eq('wide space: an action', read(line(676, [15, 'Olga vrazí ve dveřích do Petra.'], [50, 'Karel se blíží.']), line(652, [18, 'Karel couvá od dveří a jančí.'], [51, 'Petr zkouší']), line(640, [18, 'okna.'])), [['action', 'Olga vrazí ve dveřích do Petra. Karel se blíží.'], ['action', 'Karel couvá od dveří a jančí. Petr zkouší okna.']]);
  eq('wide space: a dialogue', read(line(676, [37, 'OLGA']), line(664, [25, 'odjinud.'], [47, 'Byl to jen']), line(652, [25, 'omyl, říkala jsem si.'])), [['character', 'OLGA'], ['dialogue', 'odjinud. Byl to jen omyl, říkala jsem si.']]);
  eq('wide space: the first line of a dialogue, an extension far from the name', read(line(676, [33, 'KUPEC'], [50, "(CONT'D)"]), line(664, [25, 'To není žena.'], [47, 'Nikdo ji']), line(652, [25, 'nechytil.'])), [['character', "KUPEC (CONT'D)"], ['dialogue', 'To není žena. Nikdo ji nechytil.']]);
  eq('a page of sparse lines: a dual dialogue without a gap around it, a dialogue after it is not its column', shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...line(676, [15, 'Ticho.']), ...line(652, [25, 'JANA'], [55, 'PETR']), ...line(640, [18, 'Tady.'], [48, 'Konečně!']), ...line(616, [37, 'OLGA']), ...line(604, [25, 'Kde jste byli tak dlouho?']), ...line(580, [15, 'Ticho.']), ...line(556, [15, 'Tma.'])])])).blocks).slice(2, 8), [['character', 'JANA'], ['dialogue', 'Tady.'], ['character', 'PETR'], ['dialogue', 'Konečně!'], ['character', 'OLGA'], ['dialogue', 'Kde jste byli tak dlouho?']]);
  eq('buttons of a window, a table of capitals, two names without a line', [read(line(676, [20, '[ Zrušit ]'], [48, '[ Konec ]'])), read(line(676, [20, 'OLGA'], [48, 'PETR']), line(664, [20, 'JANA'], [48, 'KAREL'])).length, read(line(676, [20, 'OLGA'], [48, 'PETR'])).length], [[['action', '[ Zrušit ] [ Konec ]']], 1, 1]);
  // Real ones: extensions of the names, a wide space within a column, a parenthetical, one column longer.
  const both = [...line(676, [25, 'JANA'], [31, '(V.O.)'], [55, 'PETR'], [63, "(CONT'D)"]), ...line(664, [18, 'Tady.'], [27, 'Pojď.'], [50, '(tiše)']), ...line(652, [18, 'Honem.'], [48, 'Konečně!']), ...line(640, [48, 'Už jdu.'])];
  const two: [string, string][] = [['character', 'JANA (V.O.)'], ['dialogue', 'Tady. Pojď. Honem.'], ['character', "PETR (CONT'D)"], ['parenthetical', '(tiše)'], ['dialogue', 'Konečně! Už jdu.']];
  eq('dual dialogue: names with extensions, a wide space in a column, a longer column', read(both), two);
  eq('… the second name is marked, an action after it is one line', (() => { const b = layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...both, ...line(616, [15, 'Olga stojí ve dveřích mlýna.'], [50, 'Čeká.']), ...full])])).blocks; return [b.filter((x) => x.dual).map((x) => x.text), b[b.length - 2].text]; })(), [["PETR (CONT'D)"], 'Olga stojí ve dveřích mlýna. Čeká.']);
  eq('dual dialogue over a page: both columns go on, then only one', [
    [...line(740, [72, '2.']), ...line(700, [18, 'Vidíš?'], [48, 'Vidím.']), ...line(676, [15, 'Ticho.'])],
    [...line(740, [72, '2.']), ...line(700, [55, "PETR (CONT'D)"]), ...line(688, [48, 'Vidím.']), ...line(664, [15, 'Ticho.'])],
  ].map((next) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...both]), page(next)])).blocks).slice(1)), [
    [two[0], ['dialogue', 'Tady. Pojď. Honem. Vidíš?'], two[2], two[3], ['dialogue', 'Konečně! Už jdu. Vidím.'], ['action', 'Ticho.']],
    [...two.slice(0, 4), ['dialogue', 'Konečně! Už jdu. Vidím.'], ['action', 'Ticho.']],
  ]);
  // The speech of one column longer than the other, its aside in the way.
  const pair = (left: string[], right: string[]) => [...line(676, [25, 'HANA'], [55, 'PETR']), ...Array.from({ length: Math.max(left.length, right.length) }, (_, i) => line(664 - i * 12, ...([[left[i]?.startsWith('(') ? 22 : 18, left[i]], [right[i]?.startsWith('(') ? 52 : 48, right[i]]] as [number, string | undefined][]).filter((x): x is [number, string] => !!x[1]))).flat()];
  const said = (name: string, rows: string[]) => [['character', name], ...(rows[0].startsWith('(') ? [['parenthetical', rows[0]]] : []), ['dialogue', rows.filter((x) => !x.startsWith('(')).join(' ')]];
  const sides: [string[], string[]][] = [[['(tiše)', 'Přijdeš pozdě.'], ['Nepřijdu vůbec.']], [['Přijdeš pozdě.'], ['(tiše)', 'Nepřijdu vůbec.']], [['(tiše)', 'Přijdeš pozdě,', 'zase.', 'Jako vždy.'], ['Ne.']], [['Ne.'], ['Přijdu.', 'Až zítra', 'ráno.']]];
  eq('dual dialogue: speeches of different lengths, with an aside', sides.map(([a, b]) => read(pair(a, b))), sides.map(([a, b]) => [...said('HANA', a), ...said('PETR', b)]));
  eq('wide spaces at the same place of two lines of a dialogue', read(line(676, [37, 'OLGA']), line(664, [25, 'Vezmi si.'], [47, 'Jdeme.']), line(652, [25, 'Stůj.'], [47, 'Hned.'])), [['character', 'OLGA'], ['dialogue', 'Vezmi si. Jdeme. Stůj. Hned.']]);
  eq('two names, a line under one of them only', read(line(676, [31, 'OLGA'], [48, 'PETR']), line(664, [25, 'Ano tady.'])), [['character', 'OLGA PETR'], ['dialogue', 'Ano tady.']]);
  eq('dual dialogue: a wide space at one place of the left column', read(line(676, [19, 'JANA'], [52, 'PETR']), line(664, [18, 'Tady.'], [27, 'Pojď.'], [48, 'Konečně!']), line(652, [18, 'Ano.'], [27, 'Vidíš?'])), [['character', 'JANA'], ['dialogue', 'Tady. Pojď. Ano. Vidíš?'], ['character', 'PETR'], ['dialogue', 'Konečně!']]);
  // G4: two geometries – an indented left column and one at the action margin (as EZDraft prints it).
  for (const [L0, L1, R0, R1] of [[18, 25, 48, 55], [15, 24, 46, 55]]) {
    const duo = (a: string, b: string, ...rows: [string, string][]) => [...line(676, [L1, a], [R1, b]), ...rows.flatMap(([x, y], i) => line(664 - i * 12, ...([[x.startsWith('(') || x.endsWith(')') ? L0 + 4 : L0, x], [y.startsWith('(') || y.endsWith(')') ? R0 + 4 : R0, y]] as [number, string][]).filter((q) => q[1])))];
    eq(`dual dialogue at ${L0}: short speeches under long names, a short answer, columns of other lengths`, [
      read(duo('HANA (mimo obraz)', 'PETR', ['Ne.', 'Nikdy jsem tam nebyl.'])),
      read(duo('HANA', 'PETR', ['Přijdeš pozdě, jako vždy.', 'Ne.'])),
      read(duo('HANA', 'PETR', ['Přijdeš pozdě,', 'Nepřijdu vůbec.'], ['jako vždycky.', ''], ['Zase.', ''])),
      read(duo('HANA', 'MacDONALD', ['Ano.', 'Ne.'])),
    ], [
      [['character', 'HANA (mimo obraz)'], ['dialogue', 'Ne.'], ['character', 'PETR'], ['dialogue', 'Nikdy jsem tam nebyl.']],
      [['character', 'HANA'], ['dialogue', 'Přijdeš pozdě, jako vždy.'], ['character', 'PETR'], ['dialogue', 'Ne.']],
      [['character', 'HANA'], ['dialogue', 'Přijdeš pozdě, jako vždycky. Zase.'], ['character', 'PETR'], ['dialogue', 'Nepřijdu vůbec.']],
      [['character', 'HANA'], ['dialogue', 'Ano.'], ['character', 'MacDONALD'], ['dialogue', 'Ne.']],
    ]);
    eq(`dual dialogue at ${L0}: an aside of two lines`, read(duo('HANA', 'PETR', ['(otočí se k', 'Nepřijdu vůbec.'], ['oknu)', ''], ['Přijdeš pozdě.', ''])), [['character', 'HANA'], ['parenthetical', '(otočí se k oknu)'], ['dialogue', 'Přijdeš pozdě.'], ['character', 'PETR'], ['dialogue', 'Nepřijdu vůbec.']]);
    eq(`dual dialogue at ${L0}: an action after it, another pair after it`, [
      read([...duo('HANA', 'PETR', ['Ano.', 'Ne.']), ...line(640, [15, 'Ticho.'])]),
      read([...duo('HANA', 'PETR', ['Ano.', 'Ne.']), ...line(640, [L1, 'HANA'], [R1, 'PETR']), ...line(628, [L0, 'Proč?'], [R0, 'Proto.'])]),
    ], [
      [['character', 'HANA'], ['dialogue', 'Ano.'], ['character', 'PETR'], ['dialogue', 'Ne.'], ['action', 'Ticho.']],
      [['character', 'HANA'], ['dialogue', 'Ano.'], ['character', 'PETR'], ['dialogue', 'Ne.'], ['character', 'HANA'], ['dialogue', 'Proč?'], ['character', 'PETR'], ['dialogue', 'Proto.']],
    ]);
  }
  eq('an action right under the columns, left of them, is no speech', read([...line(676, [25, 'HANA'], [55, 'PETR']), ...line(664, [18, 'Ano.'], [48, 'Ne.']), ...line(652, [15, 'Olga vstane.'])]), [['character', 'HANA'], ['dialogue', 'Ano.'], ['character', 'PETR'], ['dialogue', 'Ne.'], ['action', 'Olga vstane.']]);
  eq('sparse lines, the left column at the margin: the action after it is no speech', shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...line(676, [15, 'Ticho.']), ...line(652, [24, 'JANA'], [55, 'PETR']), ...line(640, [15, 'Tady.'], [46, 'Konečně!']), ...line(616, [15, 'Odchází.']), ...line(592, [15, 'Tma.']), ...line(568, [15, 'Voda.'])])])).blocks).slice(2, 7).map((b) => b[0]), ['character', 'dialogue', 'character', 'dialogue', 'action']);
  eq("both go on over the page with (CONT'D): one speech each", shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...full, ...line(144, [25, 'JANA'], [55, 'PETR']), ...line(132, [18, 'Tady.'], [48, 'Konečně!'])]), page([...line(700, [22, "JANA (CONT'D)"], [52, "PETR (CONT'D)"]), ...line(688, [18, 'Pojď.'], [48, 'Už jdu.']), ...full])])).blocks).slice(2, 6), [['character', 'JANA'], ['dialogue', 'Tady. Pojď.'], ['character', 'PETR'], ['dialogue', 'Konečně! Už jdu.']]);
  eq('an action with a wide space on top of the page after a dual dialogue', shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...both]), page([...line(700, [15, 'Olga jde ke dveřím a čeká.'], [48, 'Ticho.']), ...full])])).blocks).slice(-2)[0][1].startsWith('Olga jde ke dveřím a čeká. Ticho.'), true);
  const top = (rows: PdfItem[], next: PdfItem[]) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...full, ...rows]), page([...next, ...full])])).blocks).slice(2);
  const own = (a: string, b: string) => [...line(144, [24, a], [55, b]), ...line(132, [15, 'Tady.'], [46, 'Konečně!'])];
  eq('… its left piece at the margin where a speech was, its right one elsewhere', top(own('HANA', 'PETR'), [...line(700, [15, 'Olga jde ke dveřím a čeká.'], [48, 'Ticho.']), ...line(688, [15, 'Dlouho.'])]).slice(1, 5), [['dialogue', 'Tady.'], ['character', 'PETR'], ['dialogue', 'Konečně!'], ['action', 'Olga jde ke dveřím a čeká. Ticho. Dlouho.']]);
  eq('speeches without names go on at 15 and 46', top(own('HANA', 'PETR'), line(700, [15, 'Pojď.'], [46, 'Už jdu.'])).slice(0, 4), [['character', 'HANA'], ['dialogue', 'Tady. Pojď.'], ['character', 'PETR'], ['dialogue', 'Konečně! Už jdu.']]);
  eq('one goes on over the page, his name with two extensions', top(own('HANA', 'PETR (V.O.)'), [...line(700, [55, "PETR (V.O.) (CONT'D)"]), ...line(688, [46, 'Vidím.'])]).slice(0, 4), [['character', 'HANA'], ['dialogue', 'Tady.'], ['character', 'PETR (V.O.)'], ['dialogue', 'Konečně! Vidím.']]);
  eq("(CONT'D) of a long name on a line of its own: both go on, only the long one, both long", [
    top(own('OLGA NOVÁKOVÁ', 'PETR'), [...line(700, [24, 'OLGA NOVÁKOVÁ'], [55, "PETR (CONT'D)"]), ...line(688, [24, "(CONT'D)"], [46, 'Už jdu.']), ...line(676, [15, 'Pojď.'])]),
    top(own('OLGA NOVÁKOVÁ', 'PETR'), [...line(700, [24, 'OLGA NOVÁKOVÁ']), ...line(688, [24, "(CONT'D)"]), ...line(676, [15, 'Pojď.'])]),
    top(own('OLGA NOVÁKOVÁ', 'PETR NOVÁČEK'), [...line(700, [24, 'OLGA NOVÁKOVÁ'], [55, 'PETR NOVÁČEK']), ...line(688, [24, "(CONT'D)"], [55, "(CONT'D)"]), ...line(676, [15, 'Pojď.'], [46, 'Už jdu.'])]),
  ].map((b) => b.slice(0, 4)), [
    [['character', 'OLGA NOVÁKOVÁ'], ['dialogue', 'Tady. Pojď.'], ['character', 'PETR'], ['dialogue', 'Konečně! Už jdu.']],
    [['character', 'OLGA NOVÁKOVÁ'], ['dialogue', 'Tady. Pojď.'], ['character', 'PETR'], ['dialogue', 'Konečně!']],
    [['character', 'OLGA NOVÁKOVÁ'], ['dialogue', 'Tady. Pojď.'], ['character', 'PETR NOVÁČEK'], ['dialogue', 'Konečně! Už jdu.']],
  ]);
  eq("an ordinary speech with (pokračuje) under its name on top of the page is no column", top(own('HANA', 'PETR'), [...line(700, [37, 'PETR']), ...line(688, [31, '(pokračuje)']), ...line(676, [25, 'Pojď sem.'])]).slice(0, 7), [['character', 'HANA'], ['dialogue', 'Tady.'], ['character', 'PETR'], ['dialogue', 'Konečně!'], ['character', 'PETR'], ['parenthetical', '(pokračuje)'], ['dialogue', 'Pojď sem.']]);
  eq('a full first page without a heading keeps its dual dialogue', shape(layoutToScript(pdfLines([page([...full, ...Array.from({ length: 10 }, (_, i) => line(700 - i * 12, [15, 'Tma.'])).flat(), ...own('HANA', 'PETR')]), page(full)])).blocks).filter((b) => b[0] === 'character'), [['character', 'HANA'], ['character', 'PETR']]);
  eq('a long left name over the start of the right column', read(line(676, [25, "VYŠETŘOVATEL NOVÁK (CONT'D)"], [55, 'PETR']), line(664, [18, 'Kde jste byl?'], [48, 'Doma.']), line(652, [18, 'Sám?'])), [['character', "VYŠETŘOVATEL NOVÁK (CONT'D)"], ['dialogue', 'Kde jste byl? Sám?'], ['character', 'PETR'], ['dialogue', 'Doma.']]);
  eq('… an aside in the left column is no start of the right one', read(line(676, [25, "VYŠETŘOVATEL NOVÁK (CONT'D)"], [55, 'PETR']), line(664, [18, 'Ne.'], [48, 'Doma.']), line(652, [27, '(tiše)'], [48, 'Ano.']), line(640, [33, 'Olga vstane a jde ke dveřím.'])).slice(0, 4), [['character', "VYŠETŘOVATEL NOVÁK (CONT'D)"], ['dialogue', 'Ne.'], ['parenthetical', '(tiše)'], ['character', 'PETR']]);
  eq('an action on top of the next page, a wide space under it', top([...line(144, [25, 'HANA'], [55, 'PETR']), ...line(132, [18, 'Tady.'], [48, 'Konečně!'])], [...line(700, [15, 'Tma.']), ...line(688, [18, 'Olga jde'], [48, 'domů.'])])[4], ['action', 'Tma. Olga jde domů.']);
  eq('a title page of two columns is no dual dialogue', (() => { const r = layoutToScript(pdfLines([page([...line(500, [37.5, 'TICHÝ MLÝN']), ...line(400, [22, 'SCÉNÁŘ'], [52, 'REŽIE']), ...line(388, [20, 'Jan Novák'], [50, 'Petr Svoboda'])]), page([...line(700, [15, 'INT. MLÝN - DEN']), ...full])])); return [r.blocks[0].text, r.blocks.some((b) => b.dual || b.type === 'character')]; })(), ['INT. MLÝN - DEN', false]);
  {
    // Hostile: a page of nothing but names, a piece of nothing but brackets.
    const t0 = cpuMs();
    layoutToScript(pdfLines([page([...line(600_020, [15, 'INT. MLÝN - DEN']), ...Array.from({ length: 50_000 }, (_, i) => line(600_000 - i * 12, [37, 'OLGA'])).flat()])]));
    layoutToScript(pdfLines([page([...line(700, [20, 'A'], [45, '('.repeat(200_000)]), ...full])]));
    eq('hostile: 50 000 names under each other, 200 000 brackets', cpuMs() - t0 < 8000, true);
  }
  {
    // A hostile page: names side by side over and over, never a dialogue.
    const many = Array.from({ length: 3000 }, (_, i) => (i % 2 ? line(90_000 - i * 12, ...Array.from({ length: 20 }, (_, k): [number, string] => [20 + k * 5, 'X'])) : line(90_000 - i * 12, [20, 'OLGA'], [48, 'PETR']))).flat();
    const t0 = cpuMs();
    pdfLines([page(many)]);
    eq('a hostile page of names side by side is read fast', cpuMs() - t0 < 5000, true);
  }
  // „Spielberg™“: a small TM a little higher is no line of its own.
  const raised = (y: number) => [{ str: 'TM', x: 24 * CW, y, w: 6, h: 6 }];
  eq('… only a small one that touches the text', [[24, 11], [60, 6]].map(([x, h]) => pdfLines([page([...line(676, [15, 'Spielberg']), { str: 'TM', x: x * CW, y: 681, w: 6, h }, ...full])]).slice(0, 2).map((l) => l.text)), [['TM', 'Spielberg'], ['TM', 'Spielberg']]);
  eq('a superscript stays in its line', [read(line(676, [15, 'Spielberg']), raised(681), line(676, [26, 'přichází.'])), read(line(676, [15, 'Spielberg']), raised(673))], [[['action', 'SpielbergTM přichází.']], [['action', 'SpielbergTM']]]);
}

{
  // #635: the distance of lines and the margin come from the whole document, not from a few lines or one page.
  const HEAD = line(700, [15, 'INT. MLÝN - DEN']);
  const rows = (top: number, ...ls: [number, number, string][]) => { let y = top; return ls.flatMap(([d, x, t]) => line((y -= d), [x, t])); };
  const speech = (top: number, name: string, text: string, action: string) => rows(top, [24, 37, name], [12, 25, text], [24, 15, action]);
  // Only short elements: two of three spaces are double ones.
  const short = (dx = 0): PdfItem[] => Array.from({ length: 9 }, (_, i) => speech(700 - i * 60, i % 2 ? 'OLGA' : 'PETR', `Tak jdeme ${'abcdefghi'[i]}.`, `Tma ${'abcdefghi'[i]}.`)).flat().map((it) => ({ ...it, x: it.x + dx * CW }));
  // Where a wrong margin shows: capitals said, an action right under them.
  const tail = (dx = 0) => rows(150, [24, 37 + dx, 'OLGA'], [12, 25 + dx, 'STŮJ!'], [12, 15 + dx, 'Olga odejde.']);
  const tailed = [['character', 'OLGA'], ['dialogue', 'STŮJ!'], ['action', 'Olga odejde.']];
  const run = (...pages: PdfItem[][]) => shape(layoutToScript(pdfLines(pages.map(page))).blocks);
  const want = Array.from({ length: 9 }, (_, i) => [['character', i % 2 ? 'OLGA' : 'PETR'], ['dialogue', `Tak jdeme ${'abcdefghi'[i]}.`], ['action', `Tma ${'abcdefghi'[i]}.`]]).flat();
  eq('a page of short elements: every action on its own', run([...HEAD, ...short()]), [['scene', 'INT. MLÝN - DEN'], ...want]);
  eq('… with a few names only, two actions one after another', run([...HEAD, ...rows(700, [24, 15, 'Tma.'], [24, 15, 'Ticho.'], [24, 37, 'OLGA'], [12, 25, 'Ano.'], [24, 15, 'Voda.'])]).slice(1), [['action', 'Tma.'], ['action', 'Ticho.'], ['character', 'OLGA'], ['dialogue', 'Ano.'], ['action', 'Voda.']]);
  eq('speeches printed with double spaces stay speeches', run([...HEAD, ...Array.from({ length: 6 }, (_, i) => rows(700 - i * 96, [48, 37, 'OLGA'], [24, 25, 'Tak už'], [24, 25, 'pojď.'])).flat()]).slice(1), Array.from({ length: 6 }, () => [['character', 'OLGA'], ['dialogue', 'Tak už pojď.']]).flat());
  const sitcom = Array.from({ length: 3 }, (_, i) => rows(700 - i * 156, [48, 37, 'OLGA'], [24, 25, 'Tak už'], [24, 25, 'pojď.'], [48, 15, 'Tma je'], [12, 15, 'všude.'])).flat();
  const comic = Array.from({ length: 3 }, () => [['character', 'OLGA'], ['dialogue', 'Tak už pojď.'], ['action', 'Tma je všude.']]).flat();
  eq('… actions with single ones, a dual dialogue too', run([...HEAD, ...sitcom], sitcom, [...line(700, [24, 'HANA'], [55, 'PETR']), ...line(688, [15, 'Ano.'], [46, 'Ne.']), ...line(664, [15, 'Ticho.'])]).slice(1), [...comic, ...comic, ['character', 'HANA'], ['dialogue', 'Ano.'], ['character', 'PETR'], ['dialogue', 'Ne.'], ['action', 'Ticho.']]);
  eq('… also with the name right over them', run([...HEAD, ...Array.from({ length: 6 }, (_, i) => rows(700 - i * 96, [24, 37, 'OLGA'], [12, 25, 'Tak už'], [24, 25, 'pojď.'], [24, 15, 'Tma.'])).flat()]).slice(1), Array.from({ length: 6 }, () => [['character', 'OLGA'], ['dialogue', 'Tak už pojď.'], ['action', 'Tma.']]).flat());
  eq('an ordinary script: a line in the column of speeches behind an empty one is no part of the speech', run([...HEAD, ...rows(700, [24, 37, 'OLGA'], [12, 25, 'Tak už'], [12, 25, 'pojď.'], [24, 25, 'Voda teče.']), ...short().filter((it) => it.y < 560)]).slice(1, 4), [['character', 'OLGA'], ['dialogue', 'Tak už pojď.'], ['action', 'Voda teče.']]);
  eq('… nor when every speech has one line', run([...HEAD, ...rows(700, [24, 37, 'OLGA'], [12, 25, 'Ano.'], [24, 25, 'Voda teče.']), ...short().filter((it) => it.y < 560)]).slice(1, 4), [['character', 'OLGA'], ['dialogue', 'Ano.'], ['action', 'Voda teče.']]);
  eq('… nor when most of them are printed line by line', run([...HEAD, ...Array.from({ length: 4 }, (_, i) => rows(700 - i * 96, [24, 37, 'OLGA'], [12, 25, 'Tak už'], [12, 25, 'pojď.'], [24, 25, 'Voda teče.'])).flat()]).slice(1), Array.from({ length: 4 }, () => [['character', 'OLGA'], ['dialogue', 'Tak už pojď.'], ['action', 'Voda teče.']]).flat());
  const other = (k: number) => page([...HEAD, ...Array.from({ length: 4 }, (_, i) => rows(700 - i * 96, [24, 37, 'OLGA'], [12, 25, 'Tak už'], [24, 25, 'pojď.'], [24, 15, 'Tma.'])).flat()].map((it) => ({ ...it, y: it.y * k, h: 12 * k })));
  eq('… and a page of such speeches in a larger type', shape(layoutToScript(pdfLines([other(1), other(1), other(1.6)])).blocks).slice(-3), [['character', 'OLGA'], ['dialogue', 'Tak už pojď.'], ['action', 'Tma.']]);
  const big = (k: number) => page([...HEAD, ...short()].map((it) => ({ ...it, y: it.y * k, h: 12 * k })));
  eq('a page in a smaller and in a larger type', [0.7, 1.6].map((k) => shape(layoutToScript(pdfLines([page([...HEAD, ...short()]), page(short()), big(k)])).blocks).slice(-27)), [want, want]);
  // Numbered shots and notes further left; an action right under a speech; capitals said.
  const shots = rows(124, [24, 10, '100 RUKA'], [24, 10, '101 NOHA'], [24, 10, '102 OKO']);
  eq('a few lines left of the margin: an action right under a speech', run([...HEAD, ...rows(700, [24, 37, 'OLGA'], [12, 25, 'Ano.'], [12, 15, 'Olga odejde.'], [24, 15, 'Tma.'], [12, 15, 'Ticho.']), ...shots], short()).slice(1, 5), [['character', 'OLGA'], ['dialogue', 'Ano.'], ['action', 'Olga odejde.'], ['action', 'Tma. Ticho.']]);
  eq('… capitals under a name and within a speech, a caption', run([...HEAD, ...rows(700, [24, 37, 'OLGA'], [12, 26, 'STŮJ!'], [24, 37, 'PETR'], [12, 26, 'Na zdi stojí'], [12, 26, 'NÁŠ MLÝN JE'], [12, 26, 'NEJLEPŠÍ, a dost.'], [24, 35, 'VELKÁ RYBA'], [24, 15, 'Tma.'], [12, 15, 'Ticho.']), ...shots], short()).slice(1, 7), [['character', 'OLGA'], ['dialogue', 'STŮJ!'], ['character', 'PETR'], ['dialogue', 'Na zdi stojí NÁŠ MLÝN JE NEJLEPŠÍ, a dost.'], ['action', 'VELKÁ RYBA'], ['action', 'Tma. Ticho.']]);
  eq('no heading: a few lines of many left of the margin', run([...short(), ...tail()], short(), short(), [...short(), ...rows(150, [24, 10, 'Pozn. a'], [24, 10, 'Pozn. b'])]).slice(0, 30), [...want, ...tailed]);
  eq('headings in the middle are no margin', run([...rows(724, [24, 37, 'INT. MLÝN - DEN']), ...short()]).slice(1), want);
  eq('a page moved aside, to the left and to the right', [-5, 5].map((dx) => run([...HEAD, ...short()], [...short(dx), ...tail(dx)], short(), short())), [1, 2].map(() => [['scene', 'INT. MLÝN - DEN'], ...want, ...want, ...tailed, ...want, ...want]));
  const song = Array.from({ length: 10 }, (_, i) => line(700 - i * 12, [20, 'Voda teče dál.'])).flat();
  eq('a page of one other column is no moved page', run([...HEAD, ...short(), ...rows(160, [24, 37, 'OLGA'], [12, 25, 'Čtu:'])], song, ...Array.from({ length: 7 }, () => short())).find((b) => b[1].startsWith('Čtu:'))?.[1].includes('Voda'), true);
}

{
  // #623: capitals in the middle that nobody speaks under – an act or a caption, never a character.
  const full = Array.from({ length: 12 }, (_, i) => line(300 - i * 12, [15, 'Voda teče dál.'])).flat();
  const read = (rows: PdfItem[], ...next: PdfItem[][]) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...rows, ...full]), ...next.map(page)])).blocks).slice(1);
  const acts = ['TEASER', 'COLD OPEN', 'TAG', 'ACT ONE', 'END OF ACT ONE', 'END OF TEASER', 'ACT IV', 'ACT TWO: NÁVRAT', 'PRVNÍ AKT', 'KONEC PRVNÍHO AKTU', 'DRUHÉ DĚJSTVÍ', '1. DĚJSTVÍ', 'AKT 2', 'KONEC AKTU', 'DĚJSTVÍ PRVNÍ', 'AKT DRUHÝ'];
  eq('acts by their names', acts.map((t) => read(line(676, [33, t]))[0]), acts.map((t) => ['act', t]));
  eq('… at the margin too, alone on a line', [read(line(676, [15, 'ACT TWO']))[0], read([...line(676, [15, 'ACT TWO']), ...line(664, [15, 'začíná.'])])[0]], [['act', 'ACT TWO'], ['action', 'ACT TWO začíná.']]);
  eq('captions are actions, not joined to the lines around', [['THE END'], ['END OF EPISODE ONE'], ['INVENTING ROOM'], ['VELKÁ', 'RYBA']].map((c) => read([...line(676, [15, 'Ticho.']), ...c.flatMap((t, i) => line(652 - i * 12, [35, t]))]).slice(0, -1)), [['THE END'], ['END OF EPISODE ONE'], ['INVENTING ROOM'], ['VELKÁ', 'RYBA']].map((c) => [['action', 'Ticho.'], ...c.map((t) => ['action', t])]));
  eq('a caption right under an action, an action right under it', read([...line(676, [15, 'Ticho.']), ...line(664, [35, 'THE END']), ...line(652, [15, 'Voda.'])]).slice(0, 3), [['action', 'Ticho.'], ['action', 'THE END'], ['action', 'Voda.']]);
  eq('a caption over a dialogue', read([...line(676, [35, 'VELKÁ RYBA']), ...line(652, [37, 'OLGA']), ...line(640, [25, 'Ano.'])]).slice(0, 3), [['action', 'VELKÁ RYBA'], ['character', 'OLGA'], ['dialogue', 'Ano.']]);
  eq('a name with a line stays a name: TAG, two names, an aside', [read([...line(676, [37, 'TAG']), ...line(664, [25, 'Ano.'])]), read([...line(676, [37, 'OLGA']), ...line(664, [37, 'PETR']), ...line(652, [25, 'Ano.'])]), read([...line(676, [37, 'OLGA']), ...line(664, [31, '(tiše)']), ...line(652, [25, 'Ano.'])])].map((x) => x.slice(0, -1)), [[['character', 'TAG'], ['dialogue', 'Ano.']], [['character', 'OLGA'], ['character', 'PETR'], ['dialogue', 'Ano.']], [['character', 'OLGA'], ['parenthetical', '(tiše)'], ['dialogue', 'Ano.']]]);
  const end = (next: PdfItem[]) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...full, ...line(144, [37, 'OLGA'])]), page(next)])).blocks).slice(2);
  eq('a name alone at the end of a page: its line on the next one, or a caption', [end([...line(700, [25, 'Počkej.']), ...full]).slice(0, 2), end([...line(700, [15, 'Ticho.']), ...full]).slice(0, 2)], [[['character', 'OLGA'], ['dialogue', 'Počkej.']], [['action', 'OLGA'], ['action', 'Ticho.']]]);
  eq('a name over (MORE), its line on the next page', shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...full, ...line(144, [37, 'OLGA']), ...line(132, [37, '(MORE)'])]), page([...line(700, [37, "OLGA (CONT'D)"]), ...line(688, [25, 'Počkej.']), ...full])])).blocks).slice(2, 4), [['character', 'OLGA'], ['dialogue', 'Počkej.']]);
  eq('Word: two names over what they say together', shape(layoutToScript([{ text: 'INT. MLÝN', indent: 0 }, { text: 'OLGA', indent: 22, blank: true }, { text: 'PETR', indent: 22 }, { text: 'Ano.', indent: 10 }, { text: 'Ticho.', indent: 0, blank: true }].map((l) => ({ ...l, para: true }))).blocks).slice(1, 4), [['character', 'OLGA'], ['character', 'PETR'], ['dialogue', 'Ano.']]);
  const cap = (t: string) => ' '.repeat(22) + t;
  eq('text: an act, a caption, a name', shape(layoutToScript(textLines(['INT. MLÝN - DEN', '', 'Ticho.', '', cap('END OF ACT ONE'), '', 'Voda.', '', cap('OLGA'), ' '.repeat(10) + 'Ano.', '', cap('THE END')].join('\n'))).blocks), [['scene', 'INT. MLÝN - DEN'], ['action', 'Ticho.'], ['act', 'END OF ACT ONE'], ['action', 'Voda.'], ['character', 'OLGA'], ['dialogue', 'Ano.'], ['action', 'THE END']]);
}

// ------------------------------------------------------------------ production PDF (#604): our own samples

{
  eq('numbers: a letter first, none between, a star, another number after it', ['A23 INT. DÍLNA - NOC A23', '48INT. MLÝN - DEN 48', '48AINT. MLÝN - DEN', '12.1 INT. MLÝN 12.1', 'A82 INT. MLÝN - DEN A82*', '12 INT. POKOJ 5', '1B EXT. DVŮR 1B'].map((t) => splitSceneNumber(t)), [
    { text: 'INT. DÍLNA - NOC', no: 'A23' },
    { text: 'INT. MLÝN - DEN', no: '48' },
    { text: 'INT. MLÝN - DEN', no: '48A' },
    { text: 'INT. MLÝN', no: '12.1' },
    { text: 'INT. MLÝN - DEN', no: 'A82' },
    { text: 'INT. POKOJ 5', no: '12' },
    { text: 'EXT. DVŮR', no: '1B' },
  ]);
  eq('pairs: the same number at both ends only', ['3 ŠIRŠÍ ZÁBĚR 3', 'A3 ŠIRŠÍ A3', '3 ŠIRŠÍ 13', '3 ŠIRŠÍ', '3 3', '25 ZE DNE JE NOC. 25'].map(numberPair), [{ text: 'ŠIRŠÍ ZÁBĚR', no: '3' }, { text: 'ŠIRŠÍ', no: 'A3' }, null, null, null, { text: 'ZE DNE JE NOC.', no: '25' }]);
  eq('revision marks off the end, other asterisks stay', ['OLGA MALÁ **', 'A82*', 'Jde. ***', 'Do h***', '* * *', '*ticho *', 'a *****'].map(withoutMarks), ['OLGA MALÁ', 'A82', 'Jde.', 'Do h***', '* * *', '*ticho *', 'a *****']);
}
{
  // Every page: a header in two columns, under (CONTINUED) or beside „5 CONTINUED:“; cues and actions around.
  const COL = ['', '(SALMON)', '(MODRÁ)', '(PINK)', '(SALMON)', ''];
  const body = (n: number) => [
    ...line(700, [10, `${n}`], [15, `INT. MLÝN ${'ABCDEF'[n]} - DEN`], [76, `${n}`]),
    ...line(676, [15, `Olga nese pytel cislo ${n}.`], [80, '**']),
    ...line(652, [37, 'OLGA **']),
    ...line(640, [25, `Tady je ${n}.`]),
    ...line(616, [15, 'Ticho.']),
  ];
  const go = COL.map((c, i) => page([...line(752, [15, '(CONTINUED)']), ...line(740, [15, `"MLÝN" 8/26/98 Revisions ${c}`.trim()], [70, `${i + 2}.`]), ...body(i)]));
  const r = layoutToScript(pdfLines(go));
  eq('PDF: a revision header in two columns under (CONTINUED) is no cue, no dual dialogue', [shape(r.blocks).filter((b) => b[0] === 'character').map((b) => b[1]), r.blocks.some((b) => b.dual), r.blocks.some((b) => /MLÝN"|Revisions|\*/.test(b.text))], [Array(6).fill('OLGA'), false, false]);
  eq('PDF: the text of every page kept', shape(r.blocks).filter((b) => b[0] !== 'character'), COL.flatMap((_, n) => [['scene', `INT. MLÝN ${'ABCDEF'[n]} - DEN`], ['action', `Olga nese pytel cislo ${n}.`], ['dialogue', `Tady je ${n}.`], ['action', 'Ticho.']]));
  // Every word of the pages is in the script, but the header's, the numbers and the marks.
  const words = (t: string) => t.split(/\s+/).filter(Boolean).sort();
  eq('PDF: no word of the script lost', words(r.blocks.map((b) => b.text).join(' ')), words(COL.map((_, n) => `INT. MLÝN ${'ABCDEF'[n]} - DEN Olga nese pytel cislo ${n}. OLGA Tady je ${n}. Ticho.`).join(' ')));
  eq('PDF: header and (CONTINUED) counted as left out, the headers told with their wording', [r.dropped, r.headers, r.headersNote], [12, 6, 'Vynecháno 6 řádků hlaviček a patiček stran, nejčastěji „"MLÝN" 8/26/98 Revisions 2.“.']);
  const pink = COL.map((_, i) => page([...line(740, [10, `${i}`], [15, 'CONTINUED:'], [55, 'PINK REVISIONS'], [72, `${i + 2}A.`]), ...body(i)]));
  eq('PDF: a header beside „5 CONTINUED:“ is no transition', shape(layoutToScript(pdfLines(pink)).blocks), shape(r.blocks));
  // Without the word revision: the same text on most pages, another page number.
  const plain = COL.map((_, i) => page([...line(740, [15, 'Starý mlýn'], [45, 'Olga Malá'], [72, `${i + 2}.`]), ...body(i), ...line(40, [15, 'Potok film s.r.o.'])]));
  eq('PDF: a repeated header and footer', shape(layoutToScript(pdfLines(plain)).blocks), shape(r.blocks));
  const twice = COL.map((_, i) => page([...(i < 2 ? line(740, [15, 'Starý mlýn'], [72, `${i + 2}.`]) : line(740, [72, `${i + 2}.`])), ...body(i)]));
  eq('PDF: a text on two pages of six is the script', shape(layoutToScript(pdfLines(twice)).blocks).filter((b) => b[1].includes('Starý mlýn')).length, 2);
}
{
  // The script at the edges of the pages is never a header.
  const f = (...pages: string[][]) => pageFurniture(pages.map((p) => p.map((text, i) => ({ text, gap: i === 1 })))).map((s) => [...s].sort((a, b) => a - b));
  const many = (fn: (n: number) => string[]) => Array.from({ length: 6 }, (_, n) => fn(n));
  eq('header, then the script stops the search', f(...many((n) => [`Mlýn ${n + 2}.`, 'Olga jde.', `Mlýn ${n + 2}.`, 'a', 'b', 'c', 'd', 'e'])), [[], ...Array(5).fill([0])]); // page 1 without a heading = a title page
  eq('a cue on top of every page stays', f(...many(() => ["OLGA (CONT'D)", 'Ano.', 'x', 'y', 'z'])), Array(6).fill([]));
  eq('a repeated line without a gap after it stays', pageFurniture(many(() => ['OLGA', 'Ano.', 'x', 'y', 'z']).map((p) => p.map((text) => ({ text, gap: false })))).every((s) => !s.size), true);
  eq('a heading on top of every page stays', f(...many((n) => [`${n} INT. MLÝN - DEN ${n}`, `x${'qwerty'[n]}`, `y${'qwerty'[n]}`])), Array(6).fill([]));
  eq('one page number: a number under it is the script', f(['INT. MLÝN'], ['2.', '12.', 'x', 'y', 'z', 'u', '7.'], ['3.', 'x', 'y', 'z', '3']), [[], [0], [0, 4]]);
  eq('a number at both edges of every page: both go', f(['INT. MLÝN'], ...many((n) => [`${n + 2}.`, 'x', 'y', 'z', `${n + 12}`])).slice(1), Array(6).fill([0, 4]));
  // Never the script's own: cues with a number, parts, transitions.
  const nos = [1, 2, 1, 2, 3, 1];
  eq('a cue with a number on top of the pages stays', pageFurniture(many((n) => [`${n + 2}.`, `VOJÁK ${nos[n]}`, 'Stát!', 'x', 'y', 'z', 'u', 'v']).map((p) => p.map((text, i) => ({ text, gap: i === 1 })))).slice(1).map((s) => [...s]), Array(5).fill([0]));
  eq('parts of a play stay', [f(...many((n) => ['INT. x', `SCÉNA ${n + 1}`, 'a', 'b', 'c'])), f(...many((n) => [`${n + 1}. OBRAZ`, 'a', 'b', 'c', 'd'])), f(...many((n) => [`ACT ${n + 1}`, 'a', 'b', 'c', 'd']))].flat().every((s) => !s.length), true);
  eq('a transition at the edge of every page stays', pageFurniture(many(() => ['CUT TO:', 'INT. MLÝN', 'x', 'y', 'z', 'u', 'v', 'STŘIH NA:']).map((p) => p.map((text) => ({ text, gap: true })))).every((s) => !s.size), true);
  eq('a sentence about revisions stays, a header said once goes', f(['INT. MLÝN - DEN'], ['Olga ukládá tři revize ze 3. 12. do stolu.', 'a'], ['Blue Rev. (12/20/26)', 'b'], ['Modrá revize 20. 12.', 'c'], ['NÁPIS: REVIZE 12. 3. 1984', 'd']), [[], [], [0], [0], []]);
  eq('„5 CONTINUED: 5“ is no page number: the one under it goes', f(['INT. MLÝN'], ['5 CONTINUED: 5', '2.', 'x']), [[], [1]]);
  eq('a page number with a letter, a range of pages', f(['INT. MLÝN'], ['7A.', 'x'], ['11-12.', 'x'], ['A13.', 'x']), [[], [0], [0], [0]]);
  const w = (n: number) => ['a', 'b', 'c', 'd', 'e'].map((x) => `${x}${'qwertyuiop'[n]}`);
  const rows = (fn: (n: number) => string[], gaps: number[] = [1], k = 8) => pageFurniture(Array.from({ length: k }, (_, n) => fn(n).map((text, i) => ({ text, gap: gaps.includes(i) })))).map((x) => [...x].sort((a, b) => a - b));
  eq('captions „DEN 1“ … under the page number stay', rows((n) => [`${n + 1}.`, ...(n % 2 ? [] : [`DEN ${n / 2 + 1}`]), 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('captions going on with every page stay under the page number', rows((n) => [`${n + 1}.`, `TÝDEN ${n + 1}`, 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a cue and a line that name a revision stay', f(['INT. MLÝN'], ['7.', 'REV. GREEN (60) vstane.', ...w(1)], ['8.', 'Poslední revize 2019.', ...w(2)]), [[], [0], [0]]);
  eq('a year on top stays, the page number below goes', rows((n) => [...(n === 3 ? ['1989'] : n === 4 ? ['12.'] : []), 'INT. MLÝN', ...w(n), `${n + 1}`]), Array.from({ length: 8 }, (_, n) => [n === 3 || n === 4 ? 7 : 6]));
  eq('an extract without a heading on page 1: its revision header goes', f(['5 CONTINUED: PINK REVISIONS 2.', 'OLGA', 'Ano.'], ['x']), [[0], []]);
  eq('white and revised pages have one header', rows((n) => [n < 7 ? `"MLÝN" ${n + 2}.` : `"MLÝN" 8/26/98 (SALMON) ${n + 2}.`, 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a date alone, with a colour', [rows((n) => ['INT. MLÝN', ...w(n), '24. 12. 2026'], [6]), rows((n) => [`${n + 1}.`, 'INT. MLÝN', ...w(n), '8/26/98 (BLUE)'], [7])], [Array(8).fill([6]), Array(8).fill([0, 7])]);
  eq('a title and the page number right under it, above it at the bottom', [rows((n) => ['Starý mlýn', `${n + 1}.`, 'INT. MLÝN', ...w(n)], [2]), rows((n) => ['INT. MLÝN', ...w(n), `${n + 1}`, 'Starý mlýn'], [6])], [Array(8).fill([0, 1]), Array(8).fill([6, 7])]);
  eq('a year alone on a page without a number stays', rows((n) => [...(n === 3 ? ['1989'] : []), 'INT. MLÝN', ...w(n)]), Array(8).fill([]));
  eq('a header beside „5 CONTINUED:“ on one page is the same header', rows((n) => [`${n === 5 ? '5 CONTINUED: (2) ' : ''}Starý mlýn ${n + 2}.`, 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a header of two lines, one of a date and a number', [rows((n) => ['STARÝ MLÝN', 'Olga Malá', 'INT. MLÝN', ...w(n), `${n + 1}`], [2]), rows((n) => [`8/26/98 ${n + 1}.`, 'INT. MLÝN', ...w(n)])], [Array(8).fill([0, 1, 8]), Array(8).fill([0])]);
  // In doubt a line stays: captions with a date, days going on, a cue whose line is a number.
  const DATED = ['24. 12. 1942', '1. září 1939', '1989'];
  eq('a caption with another date than the header stays', rows((n) => [`${n + 1}.`, '8/26/98 (BLUE)', ...(n === 4 ? [DATED[0]] : n === 5 ? [DATED[1]] : n === 6 ? [DATED[2]] : []), 'INT. MLÝN', ...w(n)], [2, 3]), Array(8).fill([0, 1]));
  eq('… with the header at the bottom too', rows((n) => [...(n === 4 ? [DATED[0]] : []), 'INT. MLÝN', ...w(n), '8/26/98'], [1, 6, 7]), Array.from({ length: 8 }, (_, n) => [n === 4 ? 7 : 6]));
  const days: ((n: number) => string)[] = [(n) => `${n + 1}. 9. 1939`, (n) => `${n + 1}. září 1939`, (n) => `${n + 1}. září`, (n) => `Praha, ${n + 1}. 9. 1939`, (n) => `${n + 1}. 9. 1939 Praha`, (n) => `DEN ${n + 1}`, (n) => `Praha ${1939 + n}`, (n) => `24.12.${1942 - n}`];
  eq('a diary: a date on top of every page stays, with a page number above it, below or none', days.map((d) => [rows((n) => [d(n), 'INT. MLÝN', ...w(n)]), rows((n) => [`${n + 1}.`, d(n), 'INT. MLÝN', ...w(n)], [1, 2]), rows((n) => [d(n), 'INT. MLÝN', ...w(n), `${n + 1}`], [1, 7])]), days.map(() => [Array(8).fill([]), Array(8).fill([0]), Array(8).fill([7])]));
  eq('… in a script of three pages', rows((n) => [`${n + 1}. 9. 1939`, 'INT. MLÝN', ...w(n)], [1], 3), Array(3).fill([]));
  eq('a header of another date with a colour goes, one without a colour stays', rows((n) => [n === 5 ? 'MLÝN 9/1/98 (PINK)' : n === 6 ? 'MLÝN 9/1/98' : 'MLÝN 8/26/98', 'INT. MLÝN', ...w(n)]), [0, 1, 2, 3, 4, 5, 6, 7].map((n) => (n === 6 ? [] : [0])));
  eq('a cue whose line is only a number stays', rows((n) => (n === 5 ? ['6.', 'OLGA', '12.', 'PETR', 'Cože?', ...w(n)] : [`${n + 1}.`, 'OLGA', `Ano ${w(n)[0]}.`, 'PETR', ...w(n)]), [1, 3]), [[], ...Array(7).fill([0])]);
  eq('… and its number on a page without numbers', rows((n) => (n === 5 ? ['OLGA', '12.', 'PETR', 'Cože?', ...w(n)] : n === 6 ? ['12.', 'PETR', ...w(n)] : ['OLGA', `Ano ${w(n)[0]}.`, 'PETR', ...w(n)]), [2]), Array(8).fill([]));
  // G4: the page number in another part of the header, or only there.
  eq('a header of two lines, the page number in the second one', [rows((n) => ['STARÝ MLÝN', `Blue Rev. 8/26/98 ${n + 1}.`, 'INT. MLÝN', ...w(n)], [2]), rows((n) => ['Olga Malá', `Starý mlýn ${n + 1}.`, 'INT. MLÝN', ...w(n)], [2]), rows((n) => ['INT. MLÝN', ...w(n), `Starý mlýn ${n + 1}`, 'Olga Malá'], [6])], [Array(8).fill([0, 1]), Array(8).fill([0, 1]), Array(8).fill([6, 7])]);
  eq('a page number within the header', [(n: number) => `Starý mlýn ${n + 1} Olga Malá`, (n: number) => `Starý mlýn Page ${n + 1} of 120`, (n: number) => `Starý mlýn strana ${n + 1} z 8`, (n: number) => `Mlýn - ${n + 1} -`, (n: number) => `Mlýn ${n + 1}. (BLUE)`].map((h) => rows((n) => [h(n), 'INT. MLÝN', ...w(n)])), Array(5).fill(Array(8).fill([0])));
  // One page number, alone or within the header or the footer: a line that is a number is the script's.
  const says = (n: number, at: number) => (n === at ? ['OLGA', '12.'] : [`x${w(n)[0]}`, 'y']);
  eq('a line that is a number over a footer with the page number stays', [rows((n) => ['INT. MLÝN', ...w(n), ...says(n, 4), `Starý mlýn ${n + 1}`], [8]), rows((n) => ['INT. MLÝN', ...w(n), ...says(n, 4), ...(n === 4 ? [] : [`Starý mlýn ${n + 1}`])], [8]), rows((n) => ['INT. MLÝN', ...w(n), ...says(n, 7), ...(n === 7 ? [] : [`${n + 1}`])], [8])], [Array(8).fill([8]), Array.from({ length: 8 }, (_, n) => (n === 4 ? [] : [8])), Array.from({ length: 8 }, (_, n) => (n === 7 ? [] : [8]))]);
  eq('… under a header or CONTINUED with the page number', [rows((n) => [`Starý mlýn ${n + 1}.`, ...(n === 4 ? ['12.'] : []), 'INT. MLÝN', ...w(n)]), rows((n) => [`5 CONTINUED: ${n + 1}.`, ...(n === 4 ? ['12.'] : []), 'INT. MLÝN', ...w(n)])], [Array(8).fill([0]), Array(8).fill([])]);
  eq('… the number of the next page, a page without its own', rows((n) => ['INT. MLÝN', ...w(n), ...(n === 4 ? ['OLGA', '6.'] : ['x', 'y', `${n + 1}`])], [8]), Array.from({ length: 8 }, (_, n) => (n === 4 ? [] : [8])));
  eq('a revision with its own number, the page number under it', rows((n) => ['Blue Rev. 3', `${n + 1}.`, 'INT. MLÝN', ...w(n)], [2]), Array(8).fill([0, 1]));
  eq('page numbers with letters and a jump', rows((n) => [['1', '2', '2A', '2B', '3', '14', '15-16', '17'][n] + '.', 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a header with the page number, the number of the file below', rows((n) => [`Starý mlýn ${n + 3}.`, 'INT. MLÝN', ...w(n), `${n + 1}`], [1, 7]), Array(8).fill([0, 7]));
  eq('a caption with a number of the story within it on top of every page stays', [(n: number) => `Praha, ${n + 1}. září`, (n: number) => `DEN ${n + 1} – RÁNO`, (n: number) => `Praha, ${n + 1}. 9.`, (n: number) => `TITULEK: ${n + 7}:00`, (n: number) => `Praha, September ${n + 1}`, (n: number) => `Mlýn, ${n + 1}. den`].map((h) => rows((n) => [h(n), 'INT. MLÝN', ...w(n)])), Array(6).fill(Array(8).fill([])));
  eq('a month, a part and a word like a day in a header are not its page', [(n: number) => `Mlýn - August 1998 - ${n + 1}.`, (n: number) => `Mlýn Part 2 ${n + 1}.`, (n: number) => `JORDEN ${n + 1}.`].map((h) => rows((n) => [h(n), 'INT. MLÝN', ...w(n)])), Array(3).fill(Array(8).fill([0])));
  eq('a page numbered counting down at its end', f(['INT. MLÝN', 'ODPOČET', '3.', '2.', '1.']), [[]]);
  eq('a page number after another number of the header', rows((n) => [`Díl 3 Mlýn ${n + 1}.`, 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a text whose number goes on, on less than half of the pages, stays', rows((n) => [...(n < 4 ? [`Kniha ${n + 1}`] : []), 'INT. MLÝN', ...w(n)], [1], 10), Array(10).fill([]));
  eq('lone page numbers where most pages have theirs in a header or beside CONTINUED', [rows((n) => [n < 6 ? `PINK REVISIONS ${n + 1}.` : `${n + 1}.`, 'INT. MLÝN', ...w(n)]), rows((n) => [n < 6 ? `5 CONTINUED: ${n + 1}.` : `${n + 1}.`, 'x', ...w(n)]).slice(6)], [Array(8).fill([0]), [[0], [0]]]);
  eq('numbered headings without INT. on top of every page stay', [(n: number) => `OBRAZ Č. ${n + 1}`, (n: number) => `ZÁBĚR ${n + 1}`, (n: number) => `${n + 1}. KUCHYŇ`, (n: number) => `${n + 1}. září, Praha`].map((h) => rows((n) => [h(n), ...(n ? [] : ['INT. x']), ...w(n)])), Array(4).fill(Array(8).fill([])));
  eq('a short script: a line that is a number stays, the number of page 2 goes', [f(['INT. MLÝN', 'OLGA', '12.']), f(['INT. MLÝN', 'OLGA', '12.'], ['x', 'y']), f(['INT. MLÝN', 'x'], ['2.', 'x', 'y'])], [[[]], [[], []], [[], [0]]]);
  eq('a revision named once without a date or a page stays', f(['INT. MLÝN'], ['REVIZE 2', 'x', 'y'], ['Rev. 22.', 'z', 'u'], ['REV. GREEN (60)', 'v']), [[], [], [], []]);
  eq('a colour alone is no date', rows((n) => [`${n + 1}.`, ...(n === 4 ? ['MODRÁ'] : ['8/26/98']), 'INT. MLÝN', ...w(n)], [1, 2]), Array.from({ length: 8 }, (_, n) => (n === 4 ? [0] : [0, 1])));
  eq('a text with a number that does not go on with the pages stays', rows((n) => [`Mlýn ${[3, 1, 9, 2, 8, 1, 7, 4][n]}`, 'INT. MLÝN', ...w(n)]), Array(8).fill([]));
  // G4: what still could be lost.
  eq('a numbered part of the script on top of every page stays, also of an unknown name; a title of one word is a header', [rows((n) => [`LEVEL ${n + 1}`, 'INT. MLÝN', ...w(n)]), rows((n) => [`HLÍDKA ${n + 1}`, 'INT. x', ...w(n)]), rows((n) => (n ? [`HLÍDKA ${n + 1}`, 'x', ...w(n)] : ['HLÍDKA', 'Olga Malá']))], [Array(8).fill([]), Array(8).fill([]), [[], ...Array(7).fill([0])]]);
  eq('a line that is the number of the page printed at the other edge stays', [rows((n) => [`${n + 1}.`, 'INT. MLÝN', ...w(n), ...(n === 5 ? ['PETR', '6.'] : [])]), rows((n) => [...(n === 5 ? ['6.'] : []), 'INT. MLÝN', ...w(n), `${n + 1}`], [1, 6, 7])], [Array(8).fill([0]), Array.from({ length: 8 }, (_, n) => [n === 5 ? 7 : 6])]);
  eq('… and one under the header with that number', rows((n) => [`Starý mlýn ${n + 1}.`, ...(n === 4 ? ['5.'] : []), 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a short sentence and a place at the edge of every page stay', [rows((n) => ['INT. MLÝN', ...w(n), 'Tma.'], [6]), rows((n) => ['KUCHYŇ - DEN', 'INT. x', ...w(n)])], [Array(8).fill([]), Array(8).fill([])]);
  const named = (n: number) => ['INT. MLÝN', ...w(n), 'OLGA', `Ano ${w(n)[0]}.`];
  eq('a name alone at the end of a page stays, also over the page number', [rows((n) => (n === 3 ? ['INT. MLÝN', ...w(n), 'OLGA'] : named(n)), [6]), rows((n) => [...(n === 3 ? ['INT. MLÝN', ...w(n), 'OLGA'] : named(n)), `${n + 1}`], [6, 8])], [Array(8).fill([]), Array.from({ length: 8 }, (_, n) => [n === 3 ? 7 : 8])]);
  eq('… a name with a number, with an extension in small letters, McCOY, a parenthetical said again and again', ['VOJÁK 1', 'OLGA (mimo obraz)', 'McCOY', 'OLGA', 'MacDONALD', 'VOJÁK č. 1', 'OLGA a PETR', 'OLGA (v.o.) (tiše)'].map((name, k) => rows((n) => ['INT. MLÝN', ...w(n), name, ...(n === 3 ? [] : [k === 3 ? '(do telefonu)' : `Ano ${w(n)[0]}.`])], [6]).flat()), Array(8).fill([]));
  eq('a header right over CONTINUED on some pages is no name', pageFurniture(Array.from({ length: 8 }, (_, n) => ['STARÝ MLÝN', ...(n % 2 ? ['CONTINUED:'] : []), 'INT. MLÝN', ...w(n)].map((text, i) => ({ text, gap: i === 1 && n % 2 === 0 })))).map((x) => [...x]), Array.from({ length: 8 }, (_, n) => (n % 2 ? [] : [0])));
  eq('a header in capitals is no name', [rows((n) => ['STARÝ MLÝN', 'INT. MLÝN', ...w(n)]), rows((n) => ['STARÝ MLÝN', 'Olga Malá', 'INT. MLÝN', ...w(n)], [2])], [Array(8).fill([0]), Array(8).fill([0, 1])]);
  eq('a numbered word that the first page only says, a place with its time after a comma', [rows((n) => [`HLÍDKA ${n + 1}`, 'INT. x', n ? 'y' : 'HLÍDKA', ...w(n)]), rows((n) => ['KUCHYŇ, DEN', 'INT. x', ...w(n)])], [Array(8).fill([]), Array(8).fill([])]);
  eq('one page: „300“ is its title, „2.“ its number', [f(['300', 'INT. STAN']), f(['2.', 'INT. STAN'])], [[[]], [[0]]]);
  eq('two lone numbers in eight pages are no page numbers', rows((n) => [...(n === 2 || n === 3 ? [`${n + 1}.`] : []), 'INT. MLÝN', ...w(n)]), Array(8).fill([]));
  eq('two pages: a number that is not the order of the page stays, one after a title page goes', [f(['INT. MLÝN', 'x'], ['10', 'x', 'y']), f(['Mlýn', 'Olga Malá'], ['INT. A', 'x'], ['2.', 'y'])], [[[], []], [[], [], [0]]]);
  eq('the number of a part in a header is not its page', rows((n) => [`Mlýn, 2. díl ${n + 1}.`, 'INT. MLÝN', ...w(n)]), Array(8).fill([0]));
  eq('a text file: a revision named once stays (also on the title page)', layoutToScript(textLines(['INT. A - DEN\n\nOlga jde.', 'Blue Rev. 3/4/98\n\nPetr jde.', 'Konec.'].join('\n\f'))).blocks.map((b) => b.text).join('|').includes('Blue Rev. 3/4/98'), true);
  // PDF: by its height on the page (y in lines) – where the other pages have their text nothing is left out.
  const at = (fn: (n: number) => [number, string][], k = 10) => pageFurniture(Array.from({ length: k }, (_, n) => fn(n).map(([y, text], i, ls) => ({ text, y, gap: i > 0 && ls[i - 1][0] - y > 1.5 })))).map((x) => [...x].sort((a, b) => a - b));
  const text = (n: number, top = 55, bottom = 6): [number, string][] => [[top, 'INT. MLÝN'], ...w(n % 10).map((t, i): [number, string] => [top - 2 - i, t]), [bottom, `z${w(n % 10)[0]}`]];
  eq('height: a header above the text and a footer below it go', at((n) => [[60, `Starý mlýn ${n + 1}.`], ...text(n), [3, 'Potok film']]), Array(10).fill([0, 8]));
  eq('height: a name on top of half of the pages stands where the others have their text – it stays', [at((n) => (n % 2 ? [[55, 'OLGA'], ...text(n, 53)] : text(n))), at((n) => [[60, `${n + 1}.`], ...((n % 2 ? [[55, 'OLGA'], ...text(n, 53)] : text(n)) as [number, string][])])], [Array(10).fill([]), Array(10).fill([0])]);
  eq('height: a number at the end of the text area stays, one below it goes', at((n) => [...text(n, 55, n === 4 ? 8 : 6), ...((n === 4 ? [[6, '5.']] : [[3, `${n + 1}.`]]) as [number, string][])]), Array.from({ length: 10 }, (_, n) => (n === 4 ? [] : [7])));
  eq('height: on one page a header where the others have their text stays with what is under it', at((n) => (n === 5 ? [[55, 'Starý mlýn 6.'], [54, 'Olga Malá'], ...text(n, 52)] : [[60, `Starý mlýn ${n + 1}.`], [59, 'Olga Malá'], ...text(n)])), Array.from({ length: 10 }, (_, n) => (n === 5 ? [] : [0, 1])));
  eq('height: headers go although the text of two pages without one starts there', at((n) => (n > 7 ? text(n, 60) : [[60, `Starý mlýn ${n + 1}.`], ...text(n)])), Array.from({ length: 10 }, (_, n) => (n > 7 ? [] : [0])));
  eq('height: a page with nothing else', at((n) => (n === 9 ? [[50, '10.']] : [[60, `${n + 1}.`], ...text(n)])), Array.from({ length: 10 }, (_, n) => (n === 9 ? [] : [0])));
  eq('a text file: a revision named once stays, a header of most pages goes', [pageFurniture([['INT. A'], ['Blue Rev. 3/4/98', 'x'], ['y']].map((q) => q.map((t, i) => ({ text: t, gap: i === 1 }))), true).map((x) => x.size), pageFurniture(Array.from({ length: 8 }, (_, n) => [`Starý mlýn ${n + 1}.`, 'INT. MLÝN', ...w(n)].map((t, i) => ({ text: t, gap: i === 1 }))), true).map((x) => x.size)], [[0, 0, 0], Array(8).fill(1)]);
  eq('the title page keeps its title', f(...[['Starý mlýn', 'Olga Malá', 'Blue Revision 3/4/98']], ...many(() => ['Starý mlýn', 'x', 'y', 'z', 'u'])), [[], ...Array(6).fill([0])]);
}
{
  // Numbered lines without INT. / EXT., letters first, (CONTINUED) with such a number, some scenes without one.
  const r = layoutToScript(
    pdfLines([
      page([
        ...line(700, [10, 'A23'], [15, 'INT. DÍLNA - NOC'], [76, 'A23*']),
        ...line(676, [15, 'Olga hledá sebe.']),
        ...line(664, [10, '31'], [15, 'ZÁBĚRY Z ARCHIVU'], [76, '31']),
        ...line(652, [15, 'staré Prahy. Vidí 2 kola a 2.']),
        ...line(628, [10, '32'], [15, 'Zpět do dílny'], [76, '32']),
        ...line(604, [10, '48INT. MLÝN - DEN'], [76, '48']),
        ...line(580, [15, 'INT. POKOJ 12']),
        ...line(556, [15, '5 pytlů. Víc jich neunese 5']),
      ]),
      page([...line(740, [10, 'A97'], [15, 'CONTINUED: (2)'], [76, 'A97']), ...line(728, [72, '2.']), ...line(700, [15, 'Konec.'])]),
    ]),
  );
  eq('PDF: numbered lines are headings, a sentence with numbers and a room 12 are not changed', shape(r.blocks), [
    ['scene', 'INT. DÍLNA - NOC'],
    ['action', 'Olga hledá sebe.'],
    ['scene', 'ZÁBĚRY Z ARCHIVU'],
    ['action', 'staré Prahy. Vidí 2 kola a 2.'],
    ['scene', 'Zpět do dílny'],
    ['scene', 'INT. MLÝN - DEN'],
    ['scene', 'INT. POKOJ 12'],
    ['action', '5 pytlů. Víc jich neunese 5'],
    ['action', 'Konec.'],
  ]);
  eq('PDF: days and years in the headings are no scene numbers', (() => { const d = layoutToScript(textLines(['INT. DŮM - DAY 1', '', 'EXT. POLE - DAY 1', '', 'INT. BAR - NIGHT 2', '', 'EXT. PRAHA - 1968'].join('\n'))); return [d.blocks.map((b) => b.text), d.sceneLock]; })(), [['INT. DŮM - DAY 1', 'EXT. POLE - DAY 1', 'INT. BAR - NIGHT 2', 'EXT. PRAHA - 1968'], null]);
  eq('text: numbers only after the headings', (() => { const d = layoutToScript(textLines(['INT. DŮM 3', '', 'EXT. POLE 3A', '', 'INT. BAR 7'].join('\n'))); return [d.blocks.map((b) => b.text), Object.values(d.sceneLock!.numbers)]; })(), [['INT. DŮM', 'EXT. POLE', 'INT. BAR'], ['3', '3A', '7']]);
  eq('a range of omitted scenes', numberPair('12-15 OMITTED 12-15'), { text: 'OMITTED', no: '12-15' });
  eq('PDF: the numbers of the file kept, told how many are missing', [Object.values(r.sceneLock?.numbers ?? {}), r.numbersNote], [['A23', '31', '32', '48'], 'Číslo v souboru nemá 1 z 5 scén – čísla ze souboru zůstala, chybějící se doplnila podle předchozí scény (např. 12A).']);
  const one = layoutToScript(pdfLines([page([...line(700, [15, 'INT. DÍLNA - NOC']), ...line(676, [10, '3'], [15, 'KOLA'], [76, '3']), ...line(652, [15, 'Ticho.'])])]));
  eq('PDF: in a script without numbered headings such a line stays an action, whole', shape(one.blocks), [['scene', 'INT. DÍLNA - NOC'], ['action', '3 KOLA 3 Ticho.']]);
  const txt2 = layoutToScript(textLines(['1  INT. A - DEN  1', '', 'Akce.', '', '2A  INT. B - DEN  2A', '', '3  ŠIRŠÍ  3', '', '4 kola a 4', '', '                    OLGA', '          Ahoj.'].join('\n')));
  eq('text: a numbered line in capitals is a heading, a sentence is not', shape(txt2.blocks).slice(0, 6), [['scene', 'INT. A - DEN'], ['action', 'Akce.'], ['scene', 'INT. B - DEN'], ['scene', 'ŠIRŠÍ'], ['action', '4 kola a 4'], ['character', 'OLGA']]);
}
{
  const label = layoutToScript(textLines(['                    1917', '', '                  WRITTEN BY:', '                  OLGA MALÁ', '', 'INT. A - DEN'].join('\n')));
  eq('text: a credit with a colon is no transition', [label.meta.title, label.meta.author], ['1917', 'OLGA MALÁ']);
  const big = Array.from({ length: 1000 }, (_, n) => page([...line(740, [15, 'Starý mlýn'], [72, `${n}.`]), ...Array.from({ length: 50 }, (_, k) => line(700 - k * 12, [15, `Věta číslo ${k}`])).flat()]));
  const t0 = cpuMs();
  eq('PDF: a thousand pages read quickly', [layoutToScript(pdfLines(big)).dropped, cpuMs() - t0 < 8000], [999, true]);
  // The title page by its credit line (#601, #604), the same rule as in an FDX; the numbers said in the preview.
  const t = page([...line(500, [38, 'MLÝN']), ...line(488, [32, 'Díl 1 - "2:15"']), ...line(464, [30, 'Written by Olga Malá']), ...line(100, [15, 'olga@example.com'])]);
  const b = page([...line(740, [72, '1.']), ...line(700, [10, '7'], [15, 'INT. MLÝN - DEN'], [76, '7']), ...line(676, [15, 'INT. DVŮR - DEN']), ...line(652, [15, 'Ticho.'])]);
  const lost = await parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.7') }, 'auto', { pdfPages: () => Promise.reject(new TypeError('Failed to fetch')) }).catch((e: Error) => e.message);
  eq('#645 no connection while reading: in Czech', lost, 'Soubor se nepodařilo přečíst: Nepodařilo se spojit se serverem. Zkontrolujte připojení k internetu a zkuste to znovu.');
  const r = await parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.7') }, 'auto', { pdfPages: async () => [t, b] });
  eq('PDF: title, credit and author by the credit line', r.meta, { title: 'MLÝN Díl 1 - "2:15"', credit: 'Written by', author: 'Olga Malá', contact: 'olga@example.com' });
  eq('PDF: the preview says how many scenes have no number', r.notes.some((n) => n.startsWith('Číslo v souboru nemá 1 z 2 scén')), true);
}

// ------------------------------------------------------------------ ZIP and Word

/** A ZIP of the given entries (deflated unless `stored`; `raw` = `data` are the deflated bytes as they are). */
function zip(entries: { name: string; data: Uint8Array; stored?: boolean; raw?: boolean; flags?: number; size?: number }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let off = 0;
  for (const e of entries) {
    const name = enc(e.name);
    const comp = e.stored || e.raw ? e.data : new Uint8Array(deflateRawSync(e.data));
    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(6, e.flags ?? 0, true);
    lh.setUint16(8, e.stored ? 0 : 8, true);
    lh.setUint32(18, comp.length, true);
    lh.setUint32(22, e.size ?? e.data.length, true);
    lh.setUint16(26, name.length, true);
    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(8, e.flags ?? 0, true);
    cd.setUint16(10, e.stored ? 0 : 8, true);
    cd.setUint32(20, comp.length, true);
    cd.setUint32(24, e.size ?? e.data.length, true);
    cd.setUint16(28, name.length, true);
    cd.setUint32(42, off, true);
    parts.push(new Uint8Array(lh.buffer), name, comp);
    central.push(new Uint8Array(cd.buffer), name);
    off += 30 + name.length + comp.length;
  }
  const cdLen = central.reduce((n, c) => n + c.length, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, entries.length, true);
  eocd.setUint16(10, entries.length, true);
  eocd.setUint32(12, cdLen, true);
  eocd.setUint32(16, off, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const para = (text: string, style?: string, extra = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}${extra}</w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const doc = (body: string) => enc(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${W}><w:body>${body}<w:sectPr/></w:body></w:document>`);
const STYLES = enc(
  `<?xml version="1.0"?><w:styles ${W}>` +
    `<w:style w:type="paragraph" w:styleId="Normal"><w:name w:val="Normal"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="SH"><w:name w:val="Scene Heading"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Act"><w:name w:val="Action"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Char"><w:name w:val="Character"/><w:pPr><w:ind w:left="3168"/></w:pPr></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Paren"><w:name w:val="Parenthetical"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Dlg"><w:name w:val="Dialogue"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Dlg2"><w:name w:val="Moje replika"/><w:basedOn w:val="Dlg"/></w:style>` +
    `<w:style w:type="paragraph" w:styleId="Tr"><w:name w:val="Transition"/></w:style>` +
    `</w:styles>`,
);

{
  const body =
    para('Můj film', 'Normal', '<w:jc w:val="center"/>') +
    `<w:p><w:r><w:br w:type="page"/></w:r></w:p>` +
    para('INT. KAVÁRNA - DEN', 'SH') +
    `<w:p><w:pPr><w:pStyle w:val="Act"/></w:pPr><w:r><w:t>Petr </w:t></w:r><w:del><w:r><w:delText>smazáno </w:delText></w:r></w:del><w:ins><w:r><w:t>sedí</w:t></w:r></w:ins><w:r><w:instrText>HYPERLINK "x"</w:instrText></w:r><w:hyperlink><w:r><w:t> u okna.</w:t></w:r></w:hyperlink></w:p>` +
    para('PETR', 'Char') +
    para('(tiše)', 'Paren') +
    `<w:p><w:pPr><w:pStyle w:val="Dlg2"/></w:pPr><w:r><w:t>Ahoj.</w:t><w:br/><w:t>Jak je?</w:t></w:r></w:p>` +
    `<w:tbl><w:tr><w:tc>${para('STŘIH NA:', 'Tr')}</w:tc></w:tr></w:tbl>` +
    `<w:p><w:r><w:drawing><w:t>text v obrázku</w:t></w:drawing></w:r></w:p>`;
  const file = zip([
    { name: '[Content_Types].xml', data: enc('<Types/>') },
    { name: 'word/document.xml', data: doc(body) },
    { name: 'word/styles.xml', data: STYLES },
  ]);
  const d = await readDocx(file);
  eq('docx: screenplay styles → laid out', d.laidOut, true);
  const r = layoutToScript(d.lines);
  eq('docx: styles (also inherited), runs, insertions; no deleted text, field code or drawings; tables read', shape(r.blocks), [
    ['scene', 'INT. KAVÁRNA - DEN'],
    ['action', 'Petr sedí u okna.'],
    ['character', 'PETR'],
    ['parenthetical', '(tiše)'],
    ['dialogue', 'Ahoj.\nJak je?'],
    ['transition', 'STŘIH NA:'],
  ]);
  eq('docx: the page before the first page break is the title page', r.meta.title, 'Můj film');
  const res = await parseImport({ name: 'scenar.docx', bytes: file });
  eq('docx: parseImport → layout, modes offered', [res.format, res.layout, res.modes, res.blocks.length], ['docx', true, true, 6]);
  const fl = await parseImport({ name: 'scenar.docx', bytes: file }, 'fountain');
  eq('docx: read as Fountain on request', fl.layout, false);
}
{
  // A plain Word document: no styles, no indentation – read as Fountain-like text.
  const body = ['INT. DŮM - DEN', 'Petr jde.', 'PETR', 'Ahoj.', 'JANA', '(směje se)', 'Čau.', 'STŘIH NA:'].map((t) => para(t)).join('');
  const r = await parseImport({ name: 'plain.docx', bytes: zip([{ name: 'word/document.xml', data: doc(body) }]) });
  eq('docx flat: paragraphs as Fountain (cue keeps its dialogue)', shape(r.blocks), [
    ['scene', 'INT. DŮM - DEN'],
    ['action', 'Petr jde.'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj.'],
    ['character', 'JANA'],
    ['parenthetical', '(směje se)'],
    ['dialogue', 'Čau.'],
    ['transition', 'STŘIH NA:'],
  ]);
  eq('flat text with empty paragraphs: kept as lines', flatToFountain(['A', '', 'B']), 'A\n\nB');
}
{
  // #690: every element its own paragraph, with stray empty ones – read as without them.
  const flat = ['INT. DŮM - DEN', 'Petr jde.', 'Sedne si.', 'PETR', 'Ahoj.', 'JANA', '(směje se)', 'Čau.', 'STŘIH NA:', 'EXT. ULICE - NOC', 'Prší.', 'Petr čeká.', 'PETR', 'Kde je?', 'Ticho.'];
  const read = (ps: string[]) => shape(parseFountain(flatToFountain(ps)).blocks);
  const want = read(flat);
  eq('#690 without empty paragraphs: every one an element', want.map((x) => x[0]), ['scene', 'action', 'action', 'character', 'dialogue', 'character', 'parenthetical', 'dialogue', 'transition', 'scene', 'action', 'action', 'character', 'dialogue', 'action']);
  const put = (...at: number[]) => flat.flatMap((p, i) => (at.includes(i) ? ['', p] : [p]));
  const eqAll = (name: string, docs: string[][], exp = want) => docs.forEach((d, i) => eq(`#690 ${name} ${i}`, read(d), exp));
  eqAll('empty at the start, at the end, at both', [['', ...flat], [...flat, ''], ['', ' ', ...flat, '', '']]);
  eqAll('one empty paragraph anywhere', flat.map((_, i) => put(i)).slice(1));
  eqAll('only between scenes, a few of them', [put(9), put(9, 1), put(2, 9), put(9, 9), put(3, 10)]);
  const titled = ['Můj film', 'Jana Nováková', ...flat];
  eq('#690 only between the title and the text', read(['Můj film', 'Jana Nováková', '', ...flat]), read(titled));
  const quiet = ['INT. DŮM - DEN', 'Petr jde.', 'Sedne si.', '', 'INT. SKLEP - DEN', 'Tma.', 'Nikdo tu není.'];
  eq('#690 only between scenes, nobody speaks', read(quiet).map((x) => x[1]), quiet.filter(Boolean));
  const field = parseFountain(flatToFountain(['Title: Můj film', 'Author: Jana', '', ...flat]));
  eq('#690 the fields of a title page stay together', [field.meta.title, field.meta.author, shape(field.blocks)], ['Můj film', 'Jana', want]);
  // A speech of more paragraphs: never joined with what is around, the same as without the empty one.
  const long = ['INT. DŮM - DEN', 'PETR', 'Ahoj.', 'Jak je?', 'JANA', 'Dobře.', 'Petr jde.', 'STŘIH NA:'];
  eq('#690 a speech of more paragraphs', [read([...long, '']), read(long).length], [read(long), 8]);
  // An empty paragraph between every two: names that come again keep their speeches.
  const apart = ['INT. DŮM - DEN', 'Petr jde.', 'PETR', 'Ahoj.', 'JANA', 'Čau.', 'PETR', 'Jdeme?', 'JANA', 'Jo.'];
  eq('#690 an empty one between every two', read(apart.flatMap((p) => [p, ''])), read(apart));
  const captions = ['INT. DŮM - DEN', '', 'TITULEK', '', 'Petr jde.', '', 'STŘIH', '', 'Tma.', '', 'STŘIH', '', 'Den.', '', 'TITULEK', '', 'Konec.'];
  eq('#690 … captions are no names', read(captions).filter((x) => x[0] === 'character'), []);
  // Documents whose empty paragraphs do separate the elements: as before.
  const same = (name: string, ps: string[]) => eq(`#690 as before: ${name}`, flatToFountain(ps), ps.join('\n'));
  same('a speech and an action of more lines', ['INT. DŮM - DEN', '', 'Petr jde.', 'Sedne si.', '', 'PETR', 'Ahoj.', 'Jak je?', '', 'Ticho.']);
  same('no empty one under the headings', ['INT. DŮM - DEN', 'Petr jde.', 'Sedne si.', '', 'PETR', 'Ahoj.', '', 'JANA', 'Čau.', 'Jdeš?', '', 'EXT. ULICE - NOC', 'Prší.', '', 'PETR', 'Fuj.']);
  same('lines of a wrapped text', ['INT. DŮM - DEN', 'Petr jde pomalu po schodech', 'nahoru a nikoho nevidí.', '', 'INT. SKLEP - DEN', 'Tma je tu taková, že nejde', 'vidět vůbec nic.']);
  same('an inscription within an action', ['INT. DŮM - DEN', '', 'Na dveřích je nápis.', 'ZAVŘENO', 'Petr odejde.', '', 'Prší.', '', 'Petr čeká.']);
  same('shouting', ['INT. DŮM - DEN', '', 'PETR', 'Ne.', 'DOST!', 'Jdi pryč.', '', 'JANA', 'Ano.', '', 'Odejde.']);
  same('one careless place in a long script', [...Array.from({ length: 6 }, () => ['PETR', 'Ahoj.', '', 'Jde dál.', '']).flat(), 'Prší.', 'JANA', 'Čau.']);
  same('nothing but empty ones', ['', ' ']);
  same('an action of a few sentences', ['INT. DŮM - DEN', '', 'Petr jde.', 'Sedne si.', 'Vstane.']);
  same('an inscription in a short document', ['INT. DŮM - DEN', '', 'Na dveřích je nápis.', 'ZAVŘENO', 'Petr odejde.']);
  same('inscriptions within a sentence', ['INT. DŮM - DEN', '', 'Na dveřích je nápis', 'ZAVŘENO', 'a na oknech', 'OTEVŘENO', 'a nic víc.']);
  same('a caption before an empty one', ['INT. DŮM - DEN', 'PETR', 'Ahoj.', 'KONEC DNE', '', 'Tma.']);
  same('sentences and wrapped lines', ['INT. DŮM - DEN', 'Petr jde.', 'Vidí dům.', 'Tma je tu taková, že nejde', 'vidět vůbec nic.', '', 'INT. SKLEP - DEN', 'Ticho.']);
  const long7 = ['Raz.', 'Dva.', 'Tři.', 'Čtyři.', 'Pět.', 'Šest.', 'Sedm.'];
  for (const cue of ['PETR', 'PETR (mimo obraz)', '@Vypravěč']) same(`a long speech of ${cue}`, ['INT. DŮM - DEN', '', cue, ...long7]);
  const slugs = ['INT. DŮM - DEN', 'KUCHYŇ', 'Jana vaří.', 'LOŽNICE', 'Petr hledá klíče.', 'KUCHYŇ', 'Jana jí.', 'LOŽNICE', 'Petr spí.'];
  same('places that come again', slugs.flatMap((p) => [p, '']));
  same('one name with a question', ['INT. DŮM - DEN', '', 'PETR', '', 'Jdeš?', '', 'PETR', '', 'Jo.']);
  // A line in capitals before a heading or a transition never takes it for its speech.
  const types = (ps: string[]) => read(ps).map((x) => x[0]);
  const talk = ['INT. DŮM - DEN', 'Petr jde.', 'PETR', 'Ahoj.', 'JANA', 'Čau.'];
  const talkTypes = ['scene', 'action', 'character', 'dialogue', 'character', 'dialogue'];
  eq('#690 a title in capitals before the text', [types(['MŮJ FILM', '', ...talk]), types(['MŮJ FILM', '', 'Jana Nováková', '', ...talk])], [['action', ...talkTypes], ['action', 'action', ...talkTypes]]);
  for (const end of ['ZATMÍVAČKA', 'FADE OUT', 'ZAVŘENO', 'DLOUHÉ TICHO', 'NE!', '> ZATMÍVAČKA'])
    eq(`#690 „${end}“ at the end of a scene`, [types([...talk, end, '', 'EXT. ULICE - NOC', 'Prší.']).slice(7), types([...talk, end, 'EXT. ULICE - NOC', 'Prší.']).slice(7), types([...talk, end, '', 'STŘIH NA:', 'INT. SKLEP - DEN']).slice(7), types([...talk, 'Ticho.', end, '', 'Petr jde.', 'Sedne si.']).slice(-2)], [['scene', 'action'], ['scene', 'action'], ['transition', 'scene'], ['action', 'action']]);
  eq('#690 only the fields and an empty one, a name with @', [parseFountain(flatToFountain(['Title: Můj film', 'Author: Jana', ''])).meta.author, types(['INT. DŮM - DEN', '@Petr', 'Ahoj.', ''])], ['Jana', ['scene', 'character', 'dialogue']]);
  eq('#690 a transition, a forced action, an inscription right above a text or a cut', [types(['Tma.', 'ZATMÍVAČKA', 'Petr jde.']), types(['Tma.', '!PRÁSK', 'Petr padá.']), types(['Tma.', 'ZAVŘENO', 'STŘIH NA:'])], [['action', types(['Tma.', '', 'ZATMÍVAČKA', '', 'Petr jde.'])[1], 'action'], ['action', 'action', 'action'], ['action', 'action', 'transition']]);
  eq('#690 a field of more lines', [parseFountain(flatToFountain(['Title: Můj film', 'Author:', 'Jana Nováková', '', ...talk, ''])).meta.author, types(['Title: Můj film', 'Author:', 'Jana Nováková', '', ...talk, ''])], [parseFountain('Title: Můj film\nAuthor:\nJana Nováková\n').meta.author, talkTypes]);
  eq('#690 a title page that runs into the script', [
    types(['Title: Film', 'Author: Jan', 'INT. BYT - DEN', 'Petr sedí.', '', 'PETR', 'Ahoj.', 'EVA', 'Čau.']), types(['Title: Film', '\tINT. BYT - DEN', '\tPetr sedí.', '\tPETR', '\tAhoj.']),
    types(['Title: Film', 'INT. BYT - DEN', '', 'Petr sedí.', '', 'Prší.']),
  ], [['scene', 'action', 'character', 'dialogue', 'character', 'dialogue'], ['scene', 'action', 'character', 'dialogue'], ['scene', 'action', 'action']]);
  eq('#690 a speech that only looks like a heading or a transition', ['Cinematic gold!', 'Est modus in rebus.', 'POZOR:'].map((x) => types(['INT. BYT - DEN', 'PETR', x, 'EVA', 'Kde?'])), Array.from({ length: 3 }, () => ['scene', 'character', 'dialogue', 'character', 'dialogue']));
  eq('#690 a field without a value never takes the script', ['Notes:', 'Contact:', 'Copyright:'].map((x) => types(['Title: Film', x, 'INT. BYT - DEN', 'Petr sedí.'])), Array.from({ length: 3 }, () => ['scene', 'action']));
  eq('#690 … nor a name and a speech', types(['Title: Film', 'Draft date:', 'PETR', 'Ahoj.']), ['character', 'dialogue']);
  const studio = ['Title: Film', 'Contact:', 'Cinematic Studio', 'Tel. 555 1234', 'Ext. 204', 'Praha 5', ''];
  eq('#690 a contact that only looks like a heading', parseFountain(flatToFountain([...studio, 'INT. BYT - DEN', '', 'Petr sedí.'])).meta.contact, parseFountain(studio.join('\n')).meta.contact);
  eq('#690 a text between the title page and the first heading', types(['Title: Film', '', 'Úvodní text.', 'Další text.', ...talk, '']), ['action', 'action', ...talkTypes]);
  const contact = ['Title: Můj film', 'Contact:', 'Jana Nováková', 'Dlouhá 1', 'Praha', ''];
  eq('#690 a contact of more lines', [parseFountain(flatToFountain([...contact, ...talk, ''])).meta.contact, types([...contact, ...talk, ''])], [parseFountain(contact.join('\n')).meta.contact, talkTypes]);
  eq('#690 the fields right above the text', [parseFountain(flatToFountain(['Title: Můj film', 'Author: Jana', ...talk])).meta.author, types(['Title: Můj film', 'Author: Jana', ...talk])], ['Jana', talkTypes]);
  eq('#690 empty at the end: two lines without a full stop stay two', read(['Petr jde domů', 'Nikoho nevidí', '']).length, 2);
  eq('#690 one empty paragraph in a short talk', types(['INT. DŮM - DEN', 'Petr jde.', '', 'PETR', 'Ahoj.', 'JANA', 'Čau.']), talkTypes);
  eq('#690 a transition right under the action', types(['Petr jde.', 'STŘIH NA:', '', 'Prší.', 'Nikde nikdo.']), ['action', 'transition', 'action', 'action']);
  const file = zip([{ name: 'word/document.xml', data: doc(put(4).concat('').map((t) => para(t)).join('')) }]);
  for (const mode of ['auto', 'fountain'] as const) eq(`#690 the whole import (${mode})`, shape((await parseImport({ name: 'a.docx', bytes: file }, mode)).blocks), want);
  const t = cpuMs();
  flatToFountain(Array.from({ length: 200_000 }, (_, i) => (i % 50 ? 'PETR '.repeat(8) : '')));
  flatToFountain(['A'.repeat(200_000) + '.', '', `${'( '.repeat(100_000)}`, 'B'.repeat(200_000)]);
  flatToFountain(Array.from({ length: 60_000 }, (_, i) => (i % 2 ? '' : `a${' '.repeat(198)}b`)));
  flatToFountain(Array.from({ length: 8000 }, (_, i) => (i % 2 ? `a${' '.repeat(998)}x` : 'Title:')));
  eq('#690 a title page of very many lines', flatToFountain(['Title: x', ...Array.from({ length: 200_000 }, () => 'y'), '', 'a', '', 'b']).length > 400_000, true);
  eq('#690 a large document quickly', cpuMs() - t < 4000, true);
}
{
  // #690: a name with a full stop, an extension in square brackets. Own short texts in the places of a printed script.
  const cueAt = 37;
  const talk = (y: number, name: string, ...said: string[]) => [...line(y, [cueAt, name]), ...said.flatMap((s, i) => line(y - 12 * (i + 1), [s.startsWith('(') ? 31 : 25, s]))];
  const read = (...rows: PdfItem[][]) => shape(layoutToScript(pdfLines([page([...line(700, [15, 'INT. MLÝN - DEN']), ...rows.flat(), ...line(400, [15, 'Voda teče.']), ...line(388, [15, 'Pořád teče.'])])])).blocks).slice(1, -1);
  const others = [...talk(676, 'OLGA', 'Kdo je tam?'), ...talk(640, 'PETR', 'Já.')];
  const known = [['character', 'OLGA'], ['dialogue', 'Kdo je tam?'], ['character', 'PETR'], ['dialogue', 'Já.']];
  for (const name of ['VIC JR.', 'DR. NOVÁK', 'MRS. K.', 'S.', 'G.', 'KAREL SR.'])
    eq(`#690 a name: ${name}`, read(others, talk(600, name, 'Pojď sem.', 'Hned.')), [...known, ['character', name], ['dialogue', 'Pojď sem. Hned.']]);
  eq('#690 … with an aside under it', read(others, talk(600, 'S.', '(tiše)', 'Pojď sem.')), [...known, ['character', 'S.'], ['parenthetical', '(tiše)'], ['dialogue', 'Pojď sem.']]);
  eq('#690 … only such names in the script', read(talk(676, 'S.', 'Kdy?'), talk(640, 'G.', 'Hned.'), talk(604, 'S.', 'Dobře.')), [['character', 'S.'], ['dialogue', 'Kdy?'], ['character', 'G.'], ['dialogue', 'Hned.'], ['character', 'S.'], ['dialogue', 'Dobře.']]);
  eq('#690 … a whole word: only when it comes again', [read(others, talk(600, 'HANA.', 'Pojď.'), talk(564, 'HANA.', 'Hned.')).slice(4), read(others, talk(600, 'OLGA.', 'Pojď.')).slice(4)], [[['character', 'HANA.'], ['dialogue', 'Pojď.'], ['character', 'HANA.'], ['dialogue', 'Hned.']], [['character', 'OLGA.'], ['dialogue', 'Pojď.']]]);
  const count = (...rows: PdfItem[][]) => read(...rows).filter((b) => b[0] === 'character').length;
  eq('#690 … a sentence in the middle, once', count(others, talk(600, 'MILÁ JANO.', 'Píšu ti.')), 2);
  const three = [...others, ...talk(604, 'OLGA', 'Pojď.')];
  eq('#690 … not a name: right under an action, nothing right under it, under it in another column, beside the names', [
    count(others, line(612, [15, 'Petr píše.']), talk(600, 'NE.', 'Ticho.')), count(others, line(600, [cueAt, 'NE.']), line(564, [25, 'Ticho.'])), count(others, line(600, [cueAt, 'NE.']), line(588, [30, 'Ticho.'])), count(three, line(568, [31, 'NE.']), line(556, [25, 'Ticho.'])),
  ], [2, 2, 2, 3]);
  const pair = (y: number, a: string, b: string, x: number) => [...line(y, [cueAt, a]), ...line(y - 12, [x, b])];
  eq('#690 … captions with a text under them are no names', [15, cueAt].map((x) => read(pair(676, 'NÁPIS', 'Dveře.', x), pair(640, 'NÁPIS', 'Okno.', x), pair(604, 'TMA.', 'Ticho.', x)).some((b) => b[0] === 'character' && b[1].startsWith('TMA'))), [false, false]);
  eq('#690 … the end, a sentence of short words', [count(others, talk(600, 'THE END.', 'Hrál Petr.')), count(others, talk(600, 'TADY NIKDO NENÍ ANI JÁ.', 'Ticho.'))], [2, 2]);
  const signs = [580, 556, 532, 508, 484].flatMap((y) => pair(y, 'NÁPIS', 'Dveře.', 15));
  eq('#690 … texts under captions do not hide the column of the speeches', read(others, talk(604, 'S.', 'Kde?'), signs).slice(4, 6), [['character', 'S.'], ['dialogue', 'Kde?']]);
  eq('#690 … two extensions', read(others, talk(600, 'VIC (V.O.) [CONT’D]', 'Já.'), talk(564, 'VIC [V.O.] (CONT’D)', 'Já.')).filter((b) => b[1].startsWith('VIC')).map((b) => b[1]), ['VIC (V.O.) (CONT’D)', 'VIC (V.O.) (CONT’D)']);
  eq('#690 … brackets inside a name, within others', ['DR. [JAN] NOVÁK', 'VIC (V.O. [FILTERED])'].map((n) => read(others, talk(600, n, 'Já.'))[4]), [['character', 'DR. [JAN] NOVÁK'], ['character', 'VIC (V.O. [FILTERED])']]);
  eq('#690 … nothing but the brackets', read(others, talk(600, '[TMA]', 'Já.'))[4], ['character', '[TMA]']);
  eq('#690 … brackets within brackets stay', read(others, talk(600, 'VIC [(A)]', 'Já.'))[4], ['character', 'VIC [(A)]']);
  eq('#690 … the only name in it', read(talk(676, 'S.', 'Kdy?')), [['character', 'S.'], ['dialogue', 'Kdy?']]);
  eq('#690 an extension in square brackets', read(others, talk(600, 'VICTOR [CONT’d]', 'Tady.'), talk(564, 'S. [V.O.]', 'Kde?')), [...known, ['character', 'VICTOR (CONT’d)'], ['dialogue', 'Tady.'], ['character', 'S. (V.O.)'], ['dialogue', 'Kde?']]);
  for (const word of ['PRÁSK.', 'KONEC.', 'RUM.'])
    eq(`#690 no name in an action: ${word}`, read(others, line(600, [15, word]), line(588, [15, 'Petr padá.'])), [...known, ['action', `${word} Petr padá.`]]);
  eq('#690 no name: alone in the middle, a line of the action under it', [read(others, line(600, [cueAt, 'PRÁSK.'])), read(others, line(600, [cueAt, 'PRÁSK.']), line(588, [15, 'Petr padá.'])), read(others, line(600, [cueAt, 'KONEC.']), line(588, [25, 'Hrál Petr.']))].map((x) => x.slice(4).filter((b) => b[0] === 'character').length), [0, 0, 0]);
  eq('#690 no name: the end of a speech, a sentence', [read(others, talk(600, 'OLGA', 'Řekl jen', 'NE.', 'A šel.')).slice(4), read(others, talk(600, 'NIKDO TU DNES VEČER NENÍ.', 'Ticho.')).filter((b) => b[0] === 'character').length], [[['character', 'OLGA'], ['dialogue', 'Řekl jen NE. A šel.']], 2]);
  eq('#690 [ZAVŘENO] is no name', read(others, line(600, [cueAt, '[ZAVŘENO]'])).at(-1), ['action', '[ZAVŘENO]']);
  const t = cpuMs();
  layoutToScript(Array.from({ length: 100_000 }, (_, i) => ({ text: i % 2 ? '('.repeat(60) : 'S. ['.repeat(12) + ']', indent: i % 2 ? 10 : 22, blank: !(i % 2) })));
  // Names in one column, others with a full stop in another one.
  layoutToScript(Array.from({ length: 160_000 }, (_, i) => (i % 2 ? { text: 'b', indent: 8 } : { text: i < 80_000 ? 'A' : 'S.', indent: i < 80_000 ? 16 : 22, blank: true })));
  eq('#690 many such lines quickly', cpuMs() - t < 6000, true);
}
{
  // #690: the subtitle of a PDF's title page. [y, text, height of the letters]
  const front = (...rows: [number, string, number?][]) => layoutToScript(pdfLines([page(rows.map(([y, str, h = 12]) => ({ str, x: 306 - (str.length * CW) / 2, y, w: str.length * CW, h }))), P2])).meta;
  const by: [number, string][] = [[420, 'Napsala'], [408, 'Jana Nováková']];
  const of = (...rows: [number, string, number?][]) => { const m = front(...rows, ...by); return [m.title, m.subtitle ?? '', m.author]; };
  eq('#690 a space and other letters', of([500, 'MŮJ FILM'], [476, 'Příběh z hor']), ['MŮJ FILM', 'Příběh z hor', 'Jana Nováková']);
  eq('#690 smaller letters', [of([500, 'Můj film', 24], [484, 'Příběh z hor']), of([500, 'MŮJ FILM', 24], [484, 'PŘÍBĚH Z HOR', 14])], [['Můj film', 'Příběh z hor', 'Jana Nováková'], ['MŮJ FILM', 'PŘÍBĚH Z HOR', 'Jana Nováková']]);
  eq('#690 a space, the page not spaced throughout', of([500, 'Můj film'], [476, 'Příběh z hor']), ['Můj film', 'Příběh z hor', 'Jana Nováková']);
  eq('#690 a title of two lines, then a space', of([500, 'MŮJ FILM'], [488, 'O HORÁCH'], [464, 'DRAMA']), ['MŮJ FILM O HORÁCH', 'DRAMA', 'Jana Nováková']);
  eq('#690 in doubt one title: right under it, the same capitals apart, a sentence that goes on, larger letters', [
    of([500, 'MŮJ FILM'], [488, 'Příběh z hor']), of([500, 'MŮJ FILM'], [476, 'O HORÁCH']), of([500, 'Můj film'], [476, 'o horách']), of([500, 'Můj'], [484, 'FILM', 24]),
  ].map((x) => x.slice(0, 2)), [['MŮJ FILM Příběh z hor', ''], ['MŮJ FILM O HORÁCH', ''], ['Můj film o horách', ''], ['Můj FILM', '']]);
  eq('#690 in doubt one title: a studio above it, two lines in large letters, a small word within, capitals under', [
    of([500, 'Studio Alfa uvádí'], [470, 'MŮJ FILM', 24]), of([500, 'Cesta do hlubin', 24], [472, 'Študákovy duše', 24]), of([500, 'PÁN', 36], [476, 'A', 18], [440, 'PRSTENU', 36]), of([500, 'Studio uvádí'], [476, 'MŮJ FILM']), of([500, 'Studio uvádí'], [460, 'Můj film', 24]), of([500, 'CESTA DO', 24], [476, 'PRAVĚKU', 20]),
  ].map((x) => x[1]), ['', '', '', '', '', '']);
  const team = (...l: [number, string][]) => { const m = front([500, 'Dům'], [420, 'Napsali'], ...l); return [m.author, m.source ?? '']; };
  eq('#697 authors on lines of their own', [team([408, 'Jan Novák'], [396, 'Eva Malá']), team([408, 'Jan Novák'], [396, 'Eva Malá'], [384, 'Podle románu Hory'])], [['Jan Novák\nEva Malá', ''], ['Jan Novák\nEva Malá', 'Podle románu Hory']]);
  eq('#697 … a name further below is no author', team([408, 'Jan Novák'], [396, 'Eva Malá'], [348, 'Karel Čapek'])[0], 'Jan Novák\nEva Malá');
  const typed = (gap: boolean) => layoutToScript([...['Dům', 'Napsali', 'Jan Novák', 'Eva Malá'].map((text, i) => ({ text, indent: 25, blank: i === 1 || (gap && i === 3) })), { text: 'INT. DŮM - DEN', indent: 0, blank: true }, { text: 'Prší.', indent: 0, blank: true }]).meta.author;
  eq('#697 … in a plain text by its empty lines', [typed(false), typed(true)], ['Jan Novák\nEva Malá', 'Jan Novák']);
  const spaced = front([500, 'Můj film'], [476, 'Příběh z hor'], [452, 'Napsala'], [428, 'Jana Nováková']);
  eq('#707 every line equally apart: the second one is the subtitle', [spaced.title, spaced.subtitle, spaced.author], ['Můj film', 'Příběh z hor', 'Jana Nováková']);
  const fields = (m: Partial<TitleMeta>) => [m.title, m.subtitle, m.credit, m.author, m.source];
  eq('#707 a title page of Fade In', fields(front([500, 'TR21-fade'], [476, 'Podtitul zkoušky'], [452, 'Scénář'], [428, 'Jana Nováková'], [404, 'Podle románu Hory'])), ['TR21-fade', 'Podtitul zkoušky', 'Scénář', 'Jana Nováková', 'Podle románu Hory']);
  eq('#707 smaller letters above a credit in those of the title', [[500, 484, 468, 456], [500, 476, 452, 428]].map(([a, b, c, d]) => fields(front([a, 'Můj film'], [b, 'Příběh z hor', 9], [c, 'written by'], [d, 'Jana Nováková']))), Array(2).fill(['Můj film', 'Příběh z hor', 'written by', 'Jana Nováková', undefined]));
  eq('#707 a subtitle of two lines, a heading above the title', [front([500, 'Můj film'], [476, 'Příběh z hor'], [452, 'Drama'], [428, 'Napsala'], [404, 'Jana Nováková']), front([524, 'SCÉNÁŘ'], [500, 'Můj film'], [476, 'Příběh z hor'], [452, 'Napsala'], [428, 'Jana Nováková'])].map((m) => fields(m).filter(Boolean)), [['Můj film', 'Příběh z hor Drama', 'Napsala', 'Jana Nováková'], ['Můj film', 'Příběh z hor', 'Napsala', 'Jana Nováková']]);
  const joined = (...l: string[]) => front(...l.map((t, i): [number, string] => [500 - 24 * i, t]), [500 - 24 * l.length, 'Napsala'], [476 - 24 * l.length, 'Jana Nováková']);
  eq('#707 one title as before: a studio above it, capitals, a sentence that goes on', [joined('Eva Malá uvádí', 'Můj film'), joined('Studio Alfa', 'Můj film'), joined('MŮJ FILM', 'O HORÁCH'), joined('Můj film', 'O HORÁCH'), joined('Můj film', 'o horách')].map((m) => [m.title, m.subtitle]), [['Eva Malá uvádí Můj film', undefined], ['Studio Alfa Můj film', undefined], ['MŮJ FILM O HORÁCH', undefined], ['Můj film O HORÁCH', undefined], ['Můj film o horách', undefined]]);
  const named = front([500, 'Můj film'], [476, 'Příběh z hor'], [452, 'Written by Jana Nováková'], [428, 'Podle románu Hory']);
  eq('#707 a credit with the name on its line', [named.title, named.subtitle, named.author], ['Můj film', 'Příběh z hor', 'Jana Nováková']);
  eq('#707 … what stands above a title, a title that goes on', [['Česká televize', 'Můj film'], ['Eva Malá uvádí film', 'Můj film'], ['A Film by', 'Jane Doe', 'My Film'], ['V koprodukci s', 'Českou televizí', 'Můj film'], ['Studio Alfa uvádí', 'film Jany Novákové', 'Můj film'], ['Acme Pictures', 'and', 'Beta Films', 'present', 'My Film'], ['Acme Pictures presents', 'In association with Beta', 'My Film'], ['A Film by Jane Doe', 'My Film'], ['Literární scénář', 'Můj film'], ['Cesta do', 'Prahy'], ['The Lord of the', 'Rings'], ['Já, Petr,', 'Karel a Eva']].map((l) => { const m = joined(...l); return [m.title === l.join(' '), m.subtitle]; }), Array(12).fill([true, undefined]));
  const presented = joined('Studio Alfa uvádí', 'Můj film', 'Příběh z hor');
  eq('#707 … the subtitle under such a title', [presented.title, presented.subtitle], ['Studio Alfa uvádí Můj film', 'Příběh z hor']);
  const sized = (...l: [string, number][]) => { const m = front(...l.map(([t, h], i): [number, string, number] => [700 - 48 * i, t, h])); return [m.title, m.subtitle]; };
  eq('#707 … two lines of a title in larger letters than all below', [sized(['Dlouhá cesta', 24], ['Zpátky', 24], ['Komedie', 12], ['Napsala', 12], ['Jana Nováková', 12]), sized(['Dlouhá cesta', 24], ['Domů', 24], ['Napsala', 12], ['Jana Nováková', 12]), sized(['Dlouhá cesta', 12], ['Domů', 12], ['Příběh z hor', 9], ['Napsala', 12], ['Jana Nováková', 12])], [['Dlouhá cesta Zpátky', 'Komedie'], ['Dlouhá cesta Domů', undefined], ['Dlouhá cesta Domů', 'Příběh z hor']]);
  // A script printed at one and a half: the lines of its title page are no blocks of their own.
  const open = layoutToScript(pdfLines([page([[500, 'Dům'], [476, 'Napsali'], [452, 'Jan Novák'], [428, 'Eva Malá'], [404, 'Podle románu Hory']].flatMap(([y, t]) => line(y as number, [37, t as string]))), page(['INT. DŮM - DEN', ...Array.from({ length: 12 }, () => 'Petr sedí u okna a dlouho čeká na déšť.')].flatMap((t, i) => line(700 - 18 * i, [15, t])))])).meta;
  eq('#707 … two authors with the same space stay together', [open.title, open.author, open.source], ['Dům', 'Jan Novák\nEva Malá', 'Podle románu Hory']);
  const large = front([500, 'Můj film', 14], [476, 'Příběh z hor'], [452, 'Napsala'], [428, 'Jana Nováková']);
  eq('#707 a title in slightly larger letters', [large.title, large.subtitle], ['Můj film', 'Příběh z hor']);
  const near = front([500, 'Dlouhá cesta'], [476, 'Domů'], [420, 'Napsala'], [396, 'Jana Nováková']);
  eq('#707 … a second line nearer to the title than to what follows', [near.title, near.subtitle], ['Dlouhá cesta Domů', undefined]);
  eq('#707 no credit: the line under the title is the author as before', fields(front([500, 'Můj film'], [476, 'Jana Nováková'], [452, 'Podle románu Hory'])), ['Můj film', undefined, undefined, 'Jana Nováková', 'Podle románu Hory']);
}
{
  // #734: a title page of more than 20 lines. The subtitle in smaller letters (Fade In), contacts below in one or two columns.
  const mid = (y: number, str: string, h = 12): PdfItem => ({ str, x: 306 - (str.length * CW * h) / 24, y, w: (str.length * CW * h) / 12, h });
  const above = [mid(700, 'TR32 TITUL'), mid(678.2, 'Podtitul žluťoučký', 9), mid(640, 'Scénář'), mid(616, 'Jana Nováková')];
  const rest = (n: number, from: number, ...cols: number[]) => Array.from({ length: n }, (_, i) => line(from - 12 * i, ...cols.map((c, k): [number, string] => [c, `Ulice ${k + 1}, dům ${i + 1}`]))).flat();
  const mails = (y: number) => line(y, [20, 'alfa@example.cz'], [50, 'Tel.: +420 600 000 000']);
  const read = (...items: PdfItem[]) => layoutToScript(pdfLines([page(items), P2]));
  const top = (r: ReturnType<typeof read>) => [r.meta.title, r.meta.subtitle, r.meta.credit, r.meta.author, shape(r.blocks)[0]];
  const want = ['TR32 TITUL', 'Podtitul žluťoučký', 'Scénář', 'Jana Nováková', ['scene', 'INT. KAVÁRNA - DEN']];
  for (const n of [20, 21, 35, 40]) {
    const one = read(...above, ...rest(n - 4, 560, 15));
    eq(`#734 a title page of ${n} lines: the smaller subtitle`, [top(one), one.meta.contact?.split('\n').length], [want, n - 4]);
    // Two columns of contacts under names in capitals, off the margin (further than three characters, else it moves): no two speeches.
    const two = read(...above, ...line(560, [22, 'AGENTURA ALFA'], [52, 'PRODUKCE BETA']), ...mails(548), ...rest(n - 6, 536, 20, 50));
    eq(`#734 … ${n} lines, two columns of contacts`, [top(two), shape(two.blocks), Object.values(two.meta).join(' ').includes('AGENTURA ALFA')], [want, shape(pdf.blocks), true]);
  }
  // Lines left out (a page number, (MORE)) are not counted, a watermark is: the same page is a title page or not in both places.
  const full = [...above, ...line(560, [22, 'AGENTURA ALFA'], [52, 'PRODUKCE BETA']), ...mails(548), ...rest(34, 536, 20, 50)];
  eq('#734 40 lines and one left out', top(read(...full, ...line(40, [37, '(MORE)']))), want);
  const cols = [...line(560, [22, 'AGENTURA ALFA'], [52, 'PRODUKCE BETA']), ...mails(548)];
  const pair = (r: ReturnType<typeof read>) => [r.meta.title, shape(r.blocks)];
  const mark = 'Printed with the demonstration version of Fade In 4.0';
  eq('#734 a watermark is the 40th line, the 41st', [top(read(...above, ...rest(35, 560, 15), mid(40, mark))), read(...above, ...rest(36, 560, 15), mid(40, mark)).meta.title], [want, undefined]);

  eq('#734 … columns: a label above them, the name on the line of the credit, one column longer, a watermark under them', [
    read(...above, ...line(572, [15, 'Kontakt:']), ...cols, ...rest(20, 536, 20, 50)),
    read(...above.slice(0, 2), mid(640, 'Scénář: Jana Nováková'), ...cols, ...rest(20, 536, 20, 50)),
    read(...above, ...cols, ...rest(15, 536, 20, 50), ...rest(5, 356, 50)),
    read(...above, ...cols, ...rest(20, 536, 20, 50), mid(40, mark)),
  ].map(pair), Array(4).fill(['TR32 TITUL', shape(pdf.blocks)]));
  const long = read(...above, ...cols, ...rest(35, 536, 20, 50));
  eq('#734 … 41 lines are no title page: as before', [long.meta.title, ['AGENTURA ALFA', 'PRODUKCE BETA'].map((t) => long.blocks.find((b) => b.text === t)?.type)], [undefined, ['character', 'character']]);
  const phones = ['(310) 555-1234', '600 000 000', 'www.example.cz', '1939-1945', '24/12/1942'].map((t) => read(...above, ...line(560, [22, 'AGENTURA ALFA'], [52, 'PRODUKCE BETA']), ...line(548, [20, t], [50, 'Praha']), ...rest(20, 536, 20, 50)).meta.title);
  eq('#734 … what a contact is', phones, ['TR32 TITUL', 'TR32 TITUL', 'TR32 TITUL', undefined, undefined]);

  // A script starting without a title page and a heading: as before, however long its first page is.
  const talk = [...line(400, [25, 'HANA'], [55, 'PETR']), ...line(388, [18, 'Tady.'], [48, 'Konečně!'])];
  const said = [['character', 'HANA'], ['dialogue', 'Tady.'], ['character', 'PETR'], ['dialogue', 'Konečně!']];
  const names = (...items: PdfItem[]) => { const r = read(...items); return [r.meta.title, shape(r.blocks.slice(0, r.blocks.findIndex((b) => b.type === 'scene'))).filter((b) => b[0] !== 'action')]; };
  const action = (n: number, y: number) => Array.from({ length: n }, (_, i) => line(y - 12 * i, [15, 'Tma.'])).flat();
  for (const n of [21, 35, 40]) {
    eq(`#734 a script of ${n} lines without a heading keeps its dual dialogue`, [
      names(...action(10, 700), ...talk, ...action(n - 12, 364)),
      names(mid(740, 'Můj film'), mid(728, 'Napsala Jana Nováková'), ...action(10, 700), ...talk, ...action(n - 14, 364)),
      names(mid(740, 'Voda teče.'), mid(728, 'Ticho.'), ...talk, ...action(n - 4, 364)),
      names(...line(700, [37, 'OLGA']), ...line(688, [25, 'Kde jsi?']), ...talk, ...action(n - 4, 364)).map((x) => (Array.isArray(x) ? x.slice(2) : x)),
    ], Array(4).fill([undefined, said]));
    // Its title and a credit right above the two; a wide space in an action; a name like a credit; a phone said.
    const head = [mid(740, 'Můj film'), mid(728, 'Napsala Jana Nováková')];
    const phone = [...line(400, [25, 'HANA'], [55, 'PETR']), ...line(388, [18, '600 000 000'], [48, 'Konečně!'])];
    eq(`#734 … ${n} lines, the title of the script above it`, [
      names(...head, ...talk, ...action(n - 4, 364)),
      names(...head, ...line(700, [15, 'Petr jde.'], [40, 'Venku prší.']), ...action(10, 688), ...talk, ...action(n - 15, 364)),
      names(head[0], ...line(400, [25, 'AUTOR'], [55, 'HANA']), ...line(388, [18, 'Tady.'], [48, 'Konečně!']), ...action(n - 3, 364)),
      names(...head, ...phone, ...action(n - 4, 364)),
      names(...line(740, [15, 'Tma.']), ...phone, ...rest(n - 3, 376, 18, 50)).map((x) => (Array.isArray(x) ? x.map((b) => b[0]) : x)),
      names(...head, ...line(700, [20, 'Petr jde.'], [50, 'Venku prší.']), ...phone, ...rest(n - 5, 376, 18, 50)).map((x) => (Array.isArray(x) ? x.map((b) => b[0]) : x)),
      // An ordinary dialogue under the two.
      names(...head, ...phone, ...line(364, [37, 'OLGA']), ...Array.from({ length: n - 5 }, (_, i) => line(352 - 12 * i, [25, 'Kde jste?'])).flat()).map((x) => (Array.isArray(x) ? x.map((b) => b[0]).slice(0, 4) : x)),
      // The left column at the margin of the action (as EZDraft prints it).
      names(...head, ...line(400, [24, 'HANA'], [55, 'PETR']), ...line(388, [15, '600 000 000'], [46, 'Konečně!']), ...action(n - 4, 364)).map((x) => (Array.isArray(x) ? x.map((b) => b[0]) : x)),
      names(...head, ...talk, ...rest(n - 4, 376, 18, 50)).map((x) => (Array.isArray(x) ? x.map((b) => b[0]) : x)),
    ], [[undefined, said], [undefined, said], [undefined, [['character', 'AUTOR'], said[1], ['character', 'HANA'], said[3]]], [undefined, [said[0], ['dialogue', '600 000 000'], said[2], said[3]]], ...Array(5).fill([undefined, said.map((b) => b[0])])]);
  }
}
{
  // #697: scene numbers of a Fountain heading without a pattern that slows down on a long line.
  const head = (t: string) => parseFountain(`${t}\n`).blocks[0].text;
  eq('#697 the number of a heading', ['INT. A #12#', 'INT. A   #1-A#  ', '.DŮM #2#', 'INT. A # 1', 'INT. A #1# x', 'INT. A #1# #2#', 'INT. A ##', 'INT. A#'].map(head), ['INT. A', 'INT. A', 'DŮM', 'INT. A # 1', 'INT. A #1# x', 'INT. A #1#', 'INT. A', 'INT. A#']);
  const t = cpuMs();
  parseFountain(`INT. A${' '.repeat(199_000)}B\n\n.A${' '.repeat(190_000)}#\n`);
  parseFountain(`INT. A${' #'.repeat(90_000)} B\n`);
  eq('#697 … a line of very many spaces quickly', cpuMs() - t < 1000, true);
}
await rejects('zip: not a zip', () => readDocx(enc('hello world, not a zip at all')), 'není dokument Wordu', ZipError);
await rejects('zip: no document.xml', () => readDocx(zip([{ name: 'a.txt', data: enc('x') }])), 'chybí jeho text', Error);
await rejects('zip: encrypted entry refused', () => openZip(zip([{ name: 'word/document.xml', data: enc('x'), flags: 1 }])).text('word/document.xml', 100), 'zašifrovaný', ZipError);
{
  // Zip bomb: 30 MB of zeros pack into ~30 kB; it declares a small size – the cap holds while inflating.
  const bomb = zip([{ name: 'word/document.xml', data: new Uint8Array(30 * 1024 * 1024), size: 100 }]);
  eq('zip bomb: small on disk', bomb.length < 100_000, true);
  await rejects('zip bomb: stopped at the cap, never trusting the declared size', () => openZip(bomb).text('word/document.xml', 1024 * 1024), 'příliš velký', ZipError);
  await rejects('zip: a declared size over the cap refused before inflating', () => openZip(zip([{ name: 'x', data: enc('abc'), size: 5_000_000 }])).text('x', 1000), 'příliš velký', ZipError);
  const cut = zip([{ name: 'word/document.xml', data: doc(para('A')) }]);
  await rejects('zip: truncated archive', () => readDocx(cut.slice(0, cut.length - 30)), 'Wordu', ZipError);
  await rejects('#680 docx with a plain DOCTYPE refused too', () => readDocx(zip([{ name: 'word/document.xml', data: enc('<!DOCTYPE x><w:document/>') }])), 'DTD', Error);
  await rejects('#680 … nor in its styles', () => readDocx(zip([{ name: 'word/document.xml', data: doc(para('A')) }, { name: 'word/styles.xml', data: enc('<!DOCTYPE x><w:styles/>') }])), 'DTD', Error);
  await rejects('docx with a DTD (XML entity bomb) refused', () => readDocx(zip([{ name: 'word/document.xml', data: enc('<!DOCTYPE x [<!ENTITY a "aaaa">]><w:document/>') }])), 'DTD', Error);
}
eq('zip: stored entries read; first of two same names wins', await openZip(zip([{ name: 'a', data: enc('první'), stored: true }, { name: 'a', data: enc('druhý') }])).text('a', 100), 'první');

// ------------------------------------------------------------------ Markdown

eq('md inline: links, images, HTML, emphasis, code, escapes', mdInline('**Petr** jde [domů](http://x.cz) ![img](a.png)<b>!</b> `kód` _tiše_ \\*hvězda\\* snake_case ~~ne~~'), 'Petr jde domů ! kód tiše *hvězda* snake_case ne');
{
  const md = ['---', 'title: "Můj film"', 'author: Jana', '---', '', '# INT. KAVÁRNA - DEN', '', 'Petr **sedí** u okna.', '', '## Druhé dějství', '', 'PETR', 'Ahoj, [Jano](#x).', '', '> CUT TO:', '', '> Citát z knihy.', '', '- odrážka', '', '```', 'kód *zůstane*', '```', '', '<script>alert(1)</script>'].join('\n');
  const f = markdownToFountain(md);
  const r = await parseImport({ name: 'a.md', bytes: enc(md) });
  eq('md: front matter → title page', [r.meta.title, r.meta.author], ['Můj film', 'Jana']);
  eq('md: headings, emphasis, quotes, lists, code; no HTML', shape(r.blocks), [
    ['scene', 'INT. KAVÁRNA - DEN'],
    ['action', 'Petr sedí u okna.'],
    ['action', 'Druhé dějství'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj, Jano.'],
    ['transition', 'CUT TO:'],
    ['action', 'Citát z knihy.'],
    ['action', 'odrážka'],
    ['action', 'kód *zůstane*'],
    ['action', 'alert(1)'],
  ]);
  eq('md: no tag survives', f.includes('<script'), false);
  eq('md: first top heading is the title (no front matter)', (await parseImport({ name: 'b.md', bytes: enc('# Název\n\nINT. A - DEN\n\nText.') })).meta.title, 'Název');
}

// ------------------------------------------------------------------ the whole import

await rejects('import: a .pdf that is not one', () => parseImport({ name: 'a.pdf', bytes: enc('not a pdf') }), 'není platné PDF');
await rejects('import: unsupported file', () => parseImport({ name: 'a.exe', bytes: enc('MZ') }), 'Podporované formáty');
await rejects('import: over the format limit (before any parsing)', () => parseImport({ name: 'a.txt', bytes: new Uint8Array(IMPORT_MAX_BYTES.txt + 1) }), 'příliš velký');
await rejects('import: PDF without the loader', () => parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.4') }), 'PDF');
await rejects('import: a scanned PDF (no text)', () => parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.4') }, 'auto', { pdfPages: async () => [page([])] }), 'sken');
await rejects('import: a password-protected PDF', () => parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.4') }, 'auto', { pdfPages: async () => Promise.reject(Object.assign(new Error('x'), { name: 'PasswordException' })) }), 'heslem');
await rejects('import: damaged FDX → message', () => parseImport({ name: 'a.fdx', bytes: enc('<FinalDraft><Content>') }), 'Poškozený');
{
  const r = await parseImport({ name: 'a.pdf', bytes: enc('%PDF-1.4') }, 'auto', { pdfPages: async () => [TITLE, P2] });
  eq('import: PDF through the loader, note about dropped page lines', [r.format, r.layout, r.blocks.length, r.notes.length], ['pdf', true, 11, 1]);
  const p = importedProject(r);
  eq('import → project: through normalizeProject, title page kept', [p.blocks.length, p.meta.title], [11, 'MŮJ FILM']);
}
{
  const r = await parseImport({ name: 'a.txt', bytes: enc(SCRIPT_TXT) });
  eq('import: laid-out .txt read by layout, modes offered', [r.layout, r.modes], [true, true]);
  const f = await parseImport({ name: 'a.txt', bytes: enc(SCRIPT_TXT) }, 'fountain');
  eq('import: the same .txt as Fountain on request', f.layout, false);
  const fountain = await parseImport({ name: 'a.fountain', bytes: enc('Title: X\n\nINT. A - DEN\n\nPETR\nAhoj.\n') });
  eq('import: Fountain as before (no modes)', [fountain.meta.title, shape(fountain.blocks), fountain.modes], ['X', [['scene', 'INT. A - DEN'], ['character', 'PETR'], ['dialogue', 'Ahoj.']], false]);
  eq('counts by type', countTypes(fountain.blocks).character, 1);
  const ctl = await parseImport({ name: 'a.fountain', bytes: enc('Akce\u0007 s\u0000 řídicími znaky.') });
  eq('import: control characters removed', ctl.blocks[0].text, 'Akce s řídicími znaky.');
  const empty = importedProject(await parseImport({ name: 'a.txt', bytes: enc('') }));
  eq('import: an empty file → a project with one empty element', empty.blocks.length >= 1, true);
}
{
  // Many lines: nothing quadratic (a 3000-line script in well under a second).
  const big: LayoutLine[] = [];
  for (let i = 0; i < 3000; i++) big.push({ text: ['Akce.', 'PETR', 'Ahoj.'][i % 3], indent: [15, 37, 25][i % 3], blank: i % 3 !== 2 });
  const t = cpuMs();
  const r = layoutToScript(big);
  eq('layout: 3000 lines fast (nothing quadratic)', [r.blocks.length, cpuMs() - t < 3000], [3000, true]);
}


// ------------------------------------------------------------------ FDX revisions, Fountain notes (#301)

{
  const FDX = `<?xml version="1.0"?>
<FinalDraft DocumentType="Script" Version="5">
  <Content>
    <Paragraph Type="Scene Heading"><Text>INT. DŮM - DEN</Text></Paragraph>
    <Paragraph Type="Action"><Text>Petr </Text><Text RevisionID="2">rychle </Text><Text RevisionID="2">běží</Text><Text>.</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text RevisionID="1">Ahoj.</Text></Paragraph>
    <Paragraph Type="Action"><Text RevisionID="0">Původní.</Text></Paragraph>
  </Content>
  <Revisions ActiveSet="2" RevisionMode="Off">
    <Revision ID="1" Name="Blue Revision" Mark="*"/>
    <Revision ID="2" Name="Pink Revision" Mark="*"/>
    <Revision ID="3" Name="Unused" Mark="*"/>
  </Revisions>
</FinalDraft>`;
  const r = await parseImport({ name: 'a.fdx', bytes: enc(FDX) });
  const rs = r.revisions!;
  eq('fdx revisions: used sets only, named, coloured by name, active set current and open, others locked, mode off', rs.list.map((x) => [x.name, x.colorIndex, x.locked]).concat([[rs.active, rs.current === rs.list[1].id]]), [['Blue Revision', 1, true], ['Pink Revision', 2, false], [false, true]]);
  eq('fdx revisions: own colours by the set name (D-169)', rs.list.map((x) => x.color?.name), ['Modrá', 'Růžová']);
  const act = r.blocks[1];
  eq('fdx revisions: ranges of the text (adjacent runs of one set joined)', [act.text, rs.marks[act.id].m.map(([a, b, id]) => [act.text.slice(a, b), id === rs.list[1].id])], ['Petr rychle běží.', [['rychle běží', true]]]);
  eq('fdx revisions: revision 0 (original) unmarked', rs.marks[r.blocks[3].id], undefined);
  const p = importedProject(r);
  eq('fdx revisions → project (validated, marks kept)', [p.revisions.list.length, Object.keys(p.revisions.marks).length, p.revisions.active], [2, 2, false]);
  const without = importedProject(r, { revisions: false, notes: true });
  eq('fdx revisions left out on request', [without.revisions.list.length, Object.keys(without.revisions.marks).length], [0, 0]);
  const none = await parseImport({ name: 'a.fdx', bytes: enc('<FinalDraft><Content><Paragraph Type="Action"><Text>A</Text></Paragraph></Content></FinalDraft>') });
  eq('fdx without revisions → null', none.revisions, null);
}
{
  const src = 'INT. DŮM - DEN\n\nPetr jde [[pomaleji?]] domů.\n\n[[Samostatná\npoznámka]]\n\nPETR\nAhoj. [[tišeji]]\n';
  const r = await parseImport({ name: 'a.fountain', bytes: enc(src) });
  // A note alone on its lines is a working note in the script (#341, D-165 – changes D-150).
  eq('fountain notes: text without the ones in a line, a note alone a working note', shape(r.blocks), [['scene', 'INT. DŮM - DEN'], ['action', 'Petr jde domů.'], ['note', 'Samostatná\npoznámka'], ['character', 'PETR'], ['dialogue', 'Ahoj.']]);
  eq('fountain notes: each in a line with its element', r.scriptNotes.map((n) => [r.blocks.find((b) => b.id === n.blockId)?.text, n.text]), [['Petr jde domů.', 'pomaleji?'], ['Ahoj.', 'tišeji']]);
  const p = importedProject(r, undefined, 'Eva');
  eq('fountain notes → ScriptNotes on the whole element, signed, marked as imported', p.notes.map((n) => [n.text, n.author, n.draft, n.quote === p.blocks.find((b) => b.id === n.blockId)?.text.slice(n.start, n.end), n.tag]), [
    ['pomaleji?', 'Eva', 'Import ze souboru', true, ''],
    ['tišeji', 'Eva', 'Import ze souboru', true, ''],
  ]);
  const left = importedProject(r, { revisions: true, notes: false });
  eq('fountain notes left out on request (the working notes too)', [left.notes.length, left.blocks.some((b) => b.type === 'note')], [0, false]);
}

{
  // The ScriptNotes of an FDX (#601, D-212): with their part of the text, tag, author and time.
  const sn = (a: string, t: string) => `<ScriptNote ${a}><Paragraph><Text>${t}</Text></Paragraph></ScriptNote>`;
  const FDX = `<FinalDraft><Content><Paragraph Type="Action">${sn('Type="Joke" DateTime="20220511T204924"', 'vtip')}<Text>Olga čeká.</Text></Paragraph><Paragraph Type="Action"><Text>${'x'.repeat(600)}</Text>${sn('', 'dlouhý')}</Paragraph></Content><ScriptNotes>${sn('Range="5,9" Type="Question" WriterName="Ivo"', 'proč?')}</ScriptNotes></FinalDraft>`;
  const r = await parseImport({ name: 'a.fdx', bytes: enc(FDX) });
  eq('fdx notes: counted for the preview', r.scriptNotes.length, 3);
  const p = importedProject(r, undefined, 'Eva');
  eq('fdx notes → ScriptNotes (validated)', p.notes.map((n) => [n.text, n.start, n.end, n.quote.length < 20 ? n.quote : n.quote.length, n.tag, n.author, n.draft]), [
    ['Typ: Joke\nvtip', 0, 10, 'Olga čeká.', '', 'Eva', 'Import ze souboru'],
    ['proč?', 5, 9, 'čeká', 'tquestion', 'Ivo', 'Import ze souboru'],
    ['dlouhý', 0, 500, 500, '', 'Eva', 'Import ze souboru'],
  ]);
  eq('fdx notes: the time from the file', p.notes[0].created, new Date(2022, 4, 11, 20, 49, 24).toISOString());
  eq('fdx notes: the script without them', p.blocks.map((b) => b.text.slice(0, 12)), ['Olga čeká.', 'xxxxxxxxxxxx']);
  eq('fdx notes left out on request', importedProject(r, { revisions: true, notes: false }).notes.length, 0);
}

// ------------------------------------------------------------------ G4 findings

{
  // Notes never change how elements are recognised (they were dropped before; Otevřít… reads them now too).
  const cases = [
    'INT. A - DEN\n\n[[pozn.]]\nPETR\nAhoj.\n',
    '[[pozn.]]\nINT. DŮM - DEN\n\nAkce.\n',
    '[[na začátku]]\nTitle: Film\n\nINT. A - DEN\n',
    'INT. A - DEN\n\nSTŘIH NA: [[x]]\n\nEXT. B - NOC\n',
    'INT. A - DEN\n\nPETR\n(tiše) [[x]]\nAhoj.\n',
    'INT. X #12# [[x]]\n\nAkce.\n',
    'INT. A - DEN\n\nPETR\nAhoj.\n[[uvnitř\nrepliky]]\nJak je?\n',
  ];
  for (const c of cases) eq(`fountain notes keep the elements: ${JSON.stringify(c.slice(0, 24))}`, [shape(parseFountain(c, { notes: true }).blocks), parseFountain(c, { notes: true }).meta], [shape(parseFountain(c).blocks), parseFountain(c).meta]);
  const r = parseFountain('[[úvod]]\nINT. A - DEN\n\nPETR\nAhoj. [[x]]\n\n[[po replice]]\n\nAkce.', { notes: true });
  eq('fountain notes: in a line → that element; alone → working notes in place (#341)', [r.notes.map((n) => [r.blocks.find((b) => b.id === n.blockId)?.text, n.text]), shape(r.blocks).filter((x) => x[0] === 'note')], [[['Ahoj.', 'x']], [['note', 'úvod'], ['note', 'po replice']]]);
  const tp = parseFountain('[[na začátku]]\nTitle: Film\n[[v titulní straně]]\nAuthor: Eva\n\nINT. A - DEN\n');
  eq('notes before and inside the title page: the title page read, the notes first in the script', [tp.meta, shape(tp.blocks)], [{ title: 'Film', author: 'Eva' }, [['note', 'na začátku'], ['note', 'v titulní straně'], ['scene', 'INT. A - DEN']]]);
  eq('pasting (no notes option) keeps no notes', parseFountain('A [[x]]').notes, []);
}
{
  const r = layoutToScript(textLines(['FADE IN:', '', 'INT. A - DEN', '', 'Akce.'].join('\n')));
  eq('text: FADE IN: before the first heading is the script, not the title page', [shape(r.blocks)[0], r.meta.contact ?? null], [['transition', 'FADE IN:'], null]);
  const t = layoutToScript(textLines(['                    FILM', '', 'FADE IN:', '', 'INT. A - DEN'].join('\n')));
  eq('text: title page ends at FADE IN:', [t.meta.title, shape(t.blocks)[0]], ['FILM', ['transition', 'FADE IN:']]);
}
{
  const r = layoutToScript(textLines(['INT. A - DEN', '', 'Akce.', '', '                    PETR (mimo obraz)', '          Ahoj.', '', '                    JANA (cont\'d)', '          Čau.'].join('\n')));
  eq('text: a cue with its extension in small letters', shape(r.blocks).slice(1), [['action', 'Akce.'], ['character', 'PETR (mimo obraz)'], ['dialogue', 'Ahoj.'], ['character', "JANA (cont'd)"], ['dialogue', 'Čau.']]);
}
{
  // Dialogue over a page break: (MORE) at the bottom, "PETR (CONT'D)" at the top – one dialogue.
  const r = layoutToScript(pdfLines([
    page([...line(700, [15, 'INT. A - DEN']), ...line(676, [15, 'Akce.']), ...line(652, [37, 'PETR']), ...line(640, [25, 'První část']), ...line(60, [37, '(MORE)'])]),
    page([...line(740, [72, '2.']), ...line(720, [5, '1'], [15, 'CONTINUED: (2)'], [76, '1']), ...line(700, [37, "PETR (CONT'D)"]), ...line(688, [25, 'druhá část.']), ...line(664, [15, 'Konec.'])]),
  ]));
  eq('PDF: (MORE) / CONT\'D across pages joined, "1 CONTINUED: (2) 1" dropped', shape(r.blocks), [['scene', 'INT. A - DEN'], ['action', 'Akce.'], ['character', 'PETR'], ['dialogue', 'První část druhá část.'], ['action', 'Konec.']]);
}
{
  const r = layoutToScript(textLines(['INT. A - DEN', '', 'Akce.', '', '                    PETR', '          Ahoj.', '', '2.', '', 'Další.', '\f                                                   2.', 'Akce dál.'].join('\n')));
  eq('text: "2." alone in the middle of a page stays, at the top of a page goes (action goes on over the page)', shape(r.blocks).map((b) => b[1]), ['INT. A - DEN', 'Akce.', 'PETR', 'Ahoj.', '2.', 'Další. Akce dál.']);
  const notTitle = layoutToScript(textLines(['                    PETR', '          Ahoj.', '', 'INT. A - DEN', '', 'Akce.'].join('\n')));
  eq('text: dialogue before the first heading is script, not a title page', [notTitle.meta.title ?? null, shape(notTitle.blocks)[0]], [null, ['character', 'PETR']]);
}
{
  // Hostile inputs (G4): long runs that made patterns slow – each read (or refused) quickly.
  const spaces = ' '.repeat(150_000);
  const inputs: [string, string][] = [
    ['md heading', `# a${spaces}b`],
    ['txt trailing run', `INT. A - DEN\n\n                    PETR\n          a${spaces}b\n`],
    ['md brackets', '['.repeat(150_000)],
    ['md tags', '<a'.repeat(70_000)],
    ['fountain boneyard', '/*'.repeat(90_000)],
    ['front matter', `---\na${spaces}\n---\n`],
    ['txt headers', `INT. A - DEN\n\n                    PETR\n          Ahoj.\n${`\f12 CONTINUED:${' '.repeat(170)}x\n          Ahoj.\n`.repeat(3000)}`],
  ];
  for (const [name, text] of inputs) {
    const t = cpuMs();
    let ok = true;
    try {
      await parseImport({ name: name.startsWith('txt') ? 'a.txt' : name.startsWith('fountain') ? 'a.fountain' : 'a.md', bytes: enc(text) });
    } catch (e) {
      ok = e instanceof ImportError;
    }
    eq(`hostile ${name}: quick, no crash`, [ok, cpuMs() - t < 3000], [true, true]);
  }
  await rejects('a line longer than an element is refused', () => parseImport({ name: 'a.txt', bytes: enc('a'.repeat(200_001)) }), 'dlouhý řádek');
  eq('front matter: an Object key never becomes a title key', (await parseImport({ name: 'a.md', bytes: enc('---\nconstructor: X\ntoString: Y\n---\n\nText.') })).meta, {});
  const many = Array.from({ length: 6000 }, (_, i) => `Akce ${i}. [[n]]`).join('\n\n');
  eq('fountain notes capped', parseFountain(many, { notes: true }).notes.length, 5000);
}
{
  // The zip bomb is fed in small pieces: inflating stops long before the whole data is written.
  // A stand-in inflater (every compressed byte becomes 100 bytes, more than the cap per 16 kB piece) keeps this
  // deterministic: how much Node's own zlib takes in ahead of the reader depends on the machine (failed on Linux
  // runners, D-186). The real inflater and its cap are checked by "zip bomb: stopped at the cap" above.
  const Real = globalThis.DecompressionStream;
  let fed = 0;
  class Inflater {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<BufferSource>;
    constructor() {
      const ts = new TransformStream<BufferSource, Uint8Array>({
        transform(c, ctl) {
          const n = (c as Uint8Array).byteLength;
          fed += n;
          ctl.enqueue(new Uint8Array(n * 100));
        },
      });
      this.writable = ts.writable;
      this.readable = ts.readable;
    }
  }
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Inflater;
  const bomb = zip([{ name: 'word/document.xml', data: new Uint8Array(120 * 1024 * 1024), size: 100 }]);
  await rejects('zip bomb fed in pieces: stopped at the cap', () => openZip(bomb).text('word/document.xml', 1024 * 1024), 'příliš velký', ZipError);
  eq('zip bomb: only a small part of the data was fed', [fed < bomb.length / 2, bomb.length > 100_000], [true, true]);
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Real;
}
{
  // #384: an eager inflater, as Node's zlib: every write is taken at once and its output queued in parts (no
  // backpressure). The feeding must still wait for the reader: a piece inflates to 400 kB, so the third one passes
  // the cap of 1 MB and the fourth is never written. Before #384 the writer went on while the reader worked
  // through the parts.
  const Real = globalThis.DecompressionStream;
  let fed = 0;
  class Eager {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<BufferSource>;
    constructor() {
      let out!: ReadableStreamDefaultController<Uint8Array>;
      this.readable = new ReadableStream<Uint8Array>({ start: (c) => void (out = c) }, { highWaterMark: Infinity });
      this.writable = new WritableStream<BufferSource>({
        write: (c) => {
          const n = (c as Uint8Array).byteLength;
          fed += n;
          for (let k = 0; k < 20; k++) out.enqueue(new Uint8Array(n * 1.25)); // 25 bytes per byte, in 20 parts
        },
        close: () => out.close(),
      }, { highWaterMark: Infinity });
    }
  }
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Eager;
  const bomb = zip([{ name: 'word/document.xml', data: new Uint8Array(120 * 1024 * 1024), size: 100 }]);
  await rejects('zip bomb, eager inflater: stopped at the cap', () => openZip(bomb).text('word/document.xml', 1024 * 1024), 'příliš velký', ZipError);
  eq('zip bomb, eager inflater: exactly the three 16 kB pieces up to the cap fed', [fed, bomb.length > 6 * 16 * 1024], [3 * 16 * 1024, true]);
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Real;
}
{
  // #384: with the real inflater only a few pieces of a bomb are fed (its first 16 kB piece inflates past the cap).
  // Node's DecompressionStream settles a write before its zlib thread is done and takes up to its buffer (64 kB)
  // ahead, so the bound here is that buffer and a piece; the exact count is checked with the stand-ins above. The
  // stand-in in front only counts: its write settles when the real one does.
  const Real = globalThis.DecompressionStream;
  let fed = 0;
  class Counting {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<BufferSource>;
    constructor(f: CompressionFormat) {
      const real = new Real(f);
      const w = real.writable.getWriter();
      this.readable = real.readable as ReadableStream<Uint8Array>;
      this.writable = new WritableStream<BufferSource>({
        write: (c) => {
          fed += (c as Uint8Array).byteLength;
          return w.write(c);
        },
        close: () => w.close(),
        abort: (r) => w.abort(r),
      });
    }
  }
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Counting;
  const bomb = zip([{ name: 'word/document.xml', data: new Uint8Array(120 * 1024 * 1024), size: 100 }]);
  await rejects('zip bomb, real inflater: stopped at the cap', () => openZip(bomb).text('word/document.xml', 1024 * 1024), 'příliš velký', ZipError);
  eq(`zip bomb, real inflater: at most five 16 kB pieces fed (${fed} of ${bomb.length} B)`, [fed > 0, fed <= 5 * 16 * 1024, bomb.length > 6 * 16 * 1024], [true, true, true]);
  // A real document still comes out whole through the same feeding (many pieces).
  const text = Array.from({ length: 20_000 }, (_, i) => `<w:p>${i} ${((i * 2654435761) >>> 0).toString(36)}</w:p>`).join('');
  const big = zip([{ name: 'word/document.xml', data: enc(text) }]);
  fed = 0;
  eq('a document of many pieces: read whole, every piece fed', [(await openZip(big).text('word/document.xml', 10 * 1024 * 1024)) === text, fed > 2 * 16 * 1024], [true, true]);
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Real;
}
{
  // #384 (G4): the cap is a cap – output of exactly `max` bytes passes, one byte more is refused. A stand-in gives
  // the output of each write at once (as the browsers' inflater).
  const Real = globalThis.DecompressionStream;
  let size = 0;
  class Exact {
    readable: ReadableStream<Uint8Array>;
    writable: WritableStream<BufferSource>;
    constructor() {
      const ts = new TransformStream<BufferSource, Uint8Array>({ transform: (_c, ctl) => ctl.enqueue(new Uint8Array(size).fill(0x61)) });
      this.writable = ts.writable;
      this.readable = ts.readable;
    }
  }
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Exact;
  const one = zip([{ name: 'a', data: enc('x'), size: 1 }]);
  size = 1000;
  eq('cap: output of exactly max bytes passes', (await openZip(one).text('a', 1000))?.length, 1000);
  size = 1001;
  await rejects('cap: one byte above max is refused', () => openZip(one).text('a', 1000), 'příliš velký', ZipError);
  (globalThis as { DecompressionStream: unknown }).DecompressionStream = Real;
}
{
  // #384 (G4): damaged deflate data of several pieces ends with "damaged" (the feeding stops with the reader).
  // Written as the entry's deflated bytes as they are.
  const junk = new Uint8Array(40 * 1024).map((_, i) => (i * 131 + 7) & 0xff);
  junk[0] = 0xff; // block type 3: invalid in any deflate stream
  await rejects('damaged deflate data of several pieces: "damaged"', () => openZip(zip([{ name: 'a', data: junk, raw: true }])).text('a', 1024 * 1024), 'poškozený', ZipError);
}
{
  // #384 (G4): a feeding that fails for another reason (here: no message channel can be made) errors the stream –
  // the reading ends with "damaged" instead of waiting for ever.
  const Real = globalThis.MessageChannel;
  (globalThis as { MessageChannel: unknown }).MessageChannel = class {
    constructor() {
      throw new Error('no channel');
    }
  };
  const doc = zip([{ name: 'a', data: enc('<w:p>text</w:p>'.repeat(5000)) }]);
  await rejects('feeding fails: the reading ends with "damaged", never hangs', () => openZip(doc).text('a', 1024 * 1024), 'poškozený', ZipError);
  (globalThis as { MessageChannel: unknown }).MessageChannel = Real;
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
