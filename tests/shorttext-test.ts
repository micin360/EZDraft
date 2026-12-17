// Short texts of the user (#172, D-120): bidirectional controls and zero-width characters removed from
// labels and names (a joiner kept where it joins an emoji or letters of a script that needs it), labels
// counted in characters as the user sees them (grapheme clusters), with a cap on their size.
import { clipGraphemes, cleanShortText, graphemeCount, graphemes, stripInvisible, UNITS_PER_CHAR } from '../src/shorttext';
import { CHRONO_LABEL_MAX, cleanChronoLabel, cleanLink, LINK_LABEL_MAX, normalizeProject, newProject } from '../src/types';
import { addLink, cleanLabel, setLinkLabel } from '../src/links';
import { setChronoLabel, chronoLabel } from '../src/chrono';
import { newBeat } from '../src/story';
import { emptyBoard } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const BIDI = ['\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069', '\u200E', '\u200F', '\u061C'];
const ZERO = ['\u200B', '\uFEFF', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064'];
const FAMILY = '👨\u200D👩\u200D👧'; // one character as the user sees it
const KISS = '👩🏻\u200D❤️\u200D💋\u200D👨🏼'; // skin tones and the emoji selector inside
const RAINBOW = '🏳️\u200D🌈';

// ------------------------------------------------------------------ invisible characters
{
  for (const c of [...BIDI, ...ZERO]) {
    const hex = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    eq(`U+${hex} removed from a label`, [cleanShortText(`Ah${c}oj`, 60), cleanShortText(`${c}`, 60), stripInvisible(`a${c}b`)], ['Ahoj', '', 'ab']);
  }
  // "Trojan Source": a label that reads "Konec" but is stored the other way round.
  eq('a right-to-left override cannot turn a label around', cleanLabel('\u202Ecenok\u202C'), 'cenok');
  eq('a label of invisible characters only is empty (removed, not stored)', cleanLabel('\u200B\u200E\u2066\u2069\uFEFF'), '');
  eq('ZWNJ and ZWJ alone or at the ends: removed', [cleanShortText('\u200C', 9), cleanShortText('\u200Da\u200D', 9), cleanShortText('a\u200D\u200Db', 9)], ['', 'a', 'ab']);
  eq('ZWJ / ZWNJ between Latin letters (only hides): removed', [stripInvisible('An\u200Dna'), stripInvisible('An\u200Cna')], ['Anna', 'Anna']);
  eq('ZWJ / ZWNJ between Cyrillic or Greek letters: removed', [stripInvisible('Ан\u200Dна'), stripInvisible('Αν\u200Cνα')], ['Анна', 'Αννα']);
  eq('ZWJ in emoji sequences: kept', [cleanShortText(FAMILY, 60), cleanShortText(KISS, 60), cleanShortText(RAINBOW, 60)], [FAMILY, KISS, RAINBOW]);
  eq('ZWJ after an emoji but before a letter: removed', stripInvisible('👨\u200Da'), '👨a');
  eq('double ZWJ inside an emoji sequence: one kept', stripInvisible('👨\u200D\u200D👩'), '👨\u200D👩');
  const persian = 'می\u200Cخواهم'; // ZWNJ belongs to the word
  const hindi = 'क्\u200Dष'; // ZWJ shapes a conjunct
  eq('ZWNJ in Persian and ZWJ in Devanagari: kept', [cleanShortText(persian, 60), cleanShortText(hindi, 60)], [persian, hindi]);
  eq('a bidi mark next to a kept joiner is removed, the joiner stays', stripInvisible('م\u200F\u200Cی'), 'م\u200Cی');
  eq('Czech diacritics and ordinary emoji unchanged', cleanShortText('Žluťoučký kůň 🐴 – o 10 let dříve', 60), 'Žluťoučký kůň 🐴 – o 10 let dříve');
  eq('controls and line breaks: one line, single spaces', cleanShortText('a\n\tb\u0001c\u0085d\u2028e', 60), 'a b c d e');
  eq('spaces around invisible characters collapse', cleanShortText(' a \u200B b ', 60), 'a b');
  eq('stripInvisible never trims (safe while typing)', stripInvisible('Akt '), 'Akt ');
}

// ------------------------------------------------------------------ characters as the user sees them
{
  eq('graphemes: a family emoji, a flag and an accent are one each', [graphemeCount(FAMILY), graphemeCount('🇨🇿'), graphemeCount('e\u0301'), graphemeCount('')], [1, 1, 1, 0]);
  eq('graphemes: the same text back', graphemes('a' + FAMILY + 'b').join(''), 'a' + FAMILY + 'b');
  // 40 family emoji: 320 UTF-16 units – the old limit (code points) kept 13 of them.
  const fam40 = FAMILY.repeat(40);
  eq('chronology label: 40 family emoji kept whole', [cleanChronoLabel(fam40 + FAMILY) === fam40, graphemeCount(cleanChronoLabel(fam40 + FAMILY))], [true, CHRONO_LABEL_MAX]);
  eq('link label: 60 flags kept, the 61st cut', [graphemeCount(cleanLabel('🇨🇿'.repeat(61))), cleanLabel('🇨🇿'.repeat(61)) === '🇨🇿'.repeat(60)], [LINK_LABEL_MAX, true]);
  eq('a cut never leaves half an emoji or a lone joiner', cleanLabel('a'.repeat(59) + FAMILY + FAMILY), 'a'.repeat(59) + FAMILY);
  // One "character" with endless combining marks is not one character: the size cap holds.
  const zalgo = 'a' + '\u0301'.repeat(5000);
  eq('size cap: a cluster of 5001 code points is left out', [cleanLabel(zalgo), cleanLabel('ab' + zalgo)], ['', 'ab']);
  const big = cleanChronoLabel(('x' + '\u0301'.repeat(9)).repeat(100));
  eq('size cap: at most max × UNITS_PER_CHAR units', [big.length <= CHRONO_LABEL_MAX * UNITS_PER_CHAR, graphemeCount(big)], [true, CHRONO_LABEL_MAX]);
  eq('clipGraphemes: short text unchanged (fast path)', clipGraphemes('abc', 3), 'abc');
}

// ------------------------------------------------------------------ the labels: commands and validation agree
{
  const b = emptyBoard();
  const A = newBeat(b, 'lane1', 1, { title: 'A' }).id;
  const B = newBeat(b, 'lane1', 5, { title: 'B' }).id;
  const k = addLink(b, A, B, 'cause', '\u202Ezpět\u202C' + FAMILY)!;
  eq('link: the label added without bidi controls, the emoji kept', b.canvas.links![k].l, 'zpět' + FAMILY);
  setLinkLabel(b, k, '\u200B\u200B');
  eq('link: a label of zero-width characters removes the label', b.canvas.links![k].l, undefined);
  const ids = new Set([A, B]);
  eq('link validation: the same cleaning (a label from a collaborator)', cleanLink({ f: A, t: B, l: '\u2067x\u2069' + '🇨🇿'.repeat(70) }, ids)?.l, 'x' + '🇨🇿'.repeat(59));
  setChronoLabel(b, A, '\u202Bo 10 let dříve\u202C');
  eq('chronology: the label set without bidi controls', chronoLabel(b, A), 'o 10 let dříve');
  // Validation (normalizeProject) – a project from another device or an older version.
  const p = newProject();
  p.beatBoard = b;
  b.canvas.chrono![B] = { o: 'V', l: '\u200E\u200Fnoc\uFEFF' };
  b.canvas.links![k].l = '\u2066a\u2069';
  const n = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('validation: chronology and link labels cleaned the same way', [n.beatBoard.canvas.chrono?.[B]?.l, n.beatBoard.canvas.links?.[k]?.l], ['noc', 'a']);
  eq('validation: clean labels are kept as they were', [normalizeProject(JSON.parse(JSON.stringify(n))).beatBoard.canvas.chrono?.[A]?.l], ['o 10 let dříve']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
