// Short texts of the user (#172, D-120): bidirectional controls and zero-width characters removed from
// labels and names (a joiner kept where it joins an emoji or letters of a script that needs it), labels
// counted in characters as the user sees them (grapheme clusters), with a cap on their size.
import { clipGraphemes, cleanShortText, dialogText, graphemeCount, graphemes, iso, stripHidden, stripInvisible, UNITS_PER_CHAR } from '../src/shorttext';
import { cpuMs } from './cputime';
import { shownPath } from '../src/local/access';
import { safeFileName } from '../src/fileio';
import { nameTag } from '../src/identity';
import { characterName, getScenes } from '../src/scenes';
import { readPresence } from '../src/cloud/transport';
import { CHRONO_LABEL_MAX, cleanChronoLabel, cleanLink, LINK_LABEL_MAX, normalizeProject, newProject } from '../src/types';
import { addLink, cleanLabel, setLinkLabel } from '../src/links';
import { setChronoLabel, chronoLabel } from '../src/chrono';
import { newBeat } from '../src/story';
import { emptyBoard } from '../src/types';
import { findByName, matchKey, newEntity } from '../src/bible';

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

// ------------------------------------------------------------------ G4: every default-ignorable character
{
  const hidden = ['\u00AD', '\u034F', '\u115F', '\u1160', '\u3164', '\uFFA0', '\u180E', '\u206A', '\u206F', '\uFFF0', '\u{1D173}', '\u{1BCA0}', '\u17B4'];
  for (const c of hidden) {
    const hex = c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0');
    eq(`U+${hex} (default-ignorable) removed`, [cleanShortText(`a${c}b`, 60), cleanShortText(c, 60)], ['ab', '']);
  }
  eq('a Hangul filler alone is no name (looks empty)', cleanLabel('\u3164\u3164'), '');
  eq('tag characters (hidden ASCII) removed', cleanLabel('ok\u{E0069}\u{E0067}\u{E006E}\u{E006F}\u{E0072}\u{E0065}'), 'ok');
  const england = '🏴\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
  eq('the flag of England (tags + cancel tag) kept', cleanLabel(england), england);
  eq('a flag with an unterminated or too long run of tags: tags removed', [cleanLabel('🏴\u{E0067}\u{E0062}x'), cleanLabel('🏴' + '\u{E0061}'.repeat(20) + '\u{E007F}y')], ['🏴x', '🏴y']);
  eq('emoji, symbol and keycap selectors kept', [cleanLabel('❤️'), cleanLabel('1️⃣'), cleanLabel('❤️\u200D🔥'), cleanLabel('↓\uFE0E')], ['❤️', '1️⃣', '❤️\u200D🔥', '↓\uFE0E']);
  eq('variation selectors after a Latin letter (look the same, hide bytes): removed', [cleanLabel('A\u{E0100}nna'), cleanLabel('An\uFE00na')], ['Anna', 'Anna']);
  eq('an emoji selector after a plain letter or doubled: removed', [cleanLabel('a\uFE0F'), cleanLabel('❤\uFE0F\uFE0F')], ['a', '❤\uFE0F']);
  eq('an ideographic variation selector after a kanji kept (Japanese names)', cleanLabel('葛\u{E0100}飾'), '葛\u{E0100}飾');
  eq('a Mongolian selector after a Mongolian letter kept, elsewhere removed', [stripInvisible('ᠠ\u180B'), stripInvisible('a\u180B')], ['ᠠ\u180B', 'a']);
  eq('joiners hidden behind marks in Latin: removed (the base letter decides)', [stripInvisible('An\u034F\u200D\u034Fna'), stripInvisible('Ane\u0301\u200Dna')], ['Anna', 'Ane\u0301na']);
  eq('joiners between letters of Hebrew, CJK or maths letters: removed', [stripInvisible('ש\u200Cל'), stripInvisible('漢\u200D字'), stripInvisible('𝐀\u200D𝐁')], ['של', '漢字', '𝐀𝐁']);
  // A pasted book: cut first, done quickly, the same result.
  const huge = 'a'.repeat(5_000_000);
  const t0 = cpuMs();
  const r = cleanLabel(huge);
  const ms0 = cpuMs() - t0;
  eq(`a 5 MB label is cleaned quickly (${ms0.toFixed(0)} ms, limit 300 ms)`, [r === 'a'.repeat(60), ms0 < 300], [true, true]);
  const t1 = cpuMs();
  const r2 = cleanLabel('\u200B'.repeat(2_000_000) + 'abc');
  const ms1 = cpuMs() - t1;
  eq(`2 M zero-width characters then text: quick (${ms1.toFixed(0)} ms), nothing invisible kept`, [r2, ms1 < 1000], ['', true]);
  eq('a cut of a huge text never leaves half a surrogate pair', /[\uD800-\uDBFF]$/.test(cleanShortText('a' + '😀'.repeat(2_000), 60)), false);
}

// ------------------------------------------------------------------ G4: names in the Bible and the script
{
  eq('matchKey ignores invisible characters (a cue with ZWSP is the same character)', [matchKey('AN\u200BNA (V.O.)'), matchKey('\uFEFFAnna')], ['ANNA', 'ANNA']);
  const e = newEntity('character', '\u202EAnna\u200B ');
  eq('a new Bible entity: its name without invisible characters', e.name, 'Anna');
  const bible = { entities: [newEntity('character', 'Petr', { aliases: ['PE\u200BTR'] })], links: [] } as never;
  eq('found by name across invisible characters (no duplicate character)', [findByName(bible, 'character', 'PETR')?.name, findByName(bible, 'character', 'P\u2060etr')?.name, findByName(bible, 'character', 'P\u{E0100}etr')?.name], ['Petr', 'Petr', 'Petr']);
}

// ------------------------------------------------------------------ G4: dialogs, authors, the script's derived names
{
  eq('iso: a name isolated, its own controls removed', iso('\u202Eabc\u2069'), '\u2068abc\u2069');
  // #542: Windows draws FSI / PDI in its dialogs as visible boxes – an isolate becomes an embedding in the name's
  // direction between left-to-right marks (drawn by no dialog; the sentence around keeps its order).
  eq('dialogText: the isolates of iso as an embedding between marks, everything else invisible removed', dialogText(`Smazat „${iso('\u202Eשלום 2')}“\u202E z Bible?`), 'Smazat „\u200E\u202Bשלום 2\u202C\u200E“ z Bible?');
  eq('dialogText: a left-to-right name (also one with a right-to-left word inside) left to right', [dialogText(`„${iso('Petr')}“`), dialogText(`„${iso('2 Jan שלום')}“`), dialogText(`„${iso('(سلام)')}“`)], ['„\u200E\u202APetr\u202C\u200E“', '„\u200E\u202A2 Jan שלום\u202C\u200E“', '„\u200E\u202B(سلام)\u202C\u200E“']);
  eq('dialogText: a right-to-left digit before a left-to-right name: the letter decides (left to right)', dialogText(`„${iso('\u0663 Petr')}“`), '„\u200E\u202A\u0663 Petr\u202C\u200E“');
  eq('dialogText: no FSI / PDI left in a system dialog', /[\u2066-\u2069]/.test(dialogText(`${iso('א')} a ${iso('b')}`)), false);
  eq('dialogText: an unbalanced isolate (a raw name) is removed', [dialogText('a\u2068b'), dialogText('a\u2069b'), dialogText('\u2069\u2068x\u2069\u2068')], ['ab', 'ab', '\u200E\u202Ax\u202C\u200E']);
  eq('author name on records: no invisible characters', [nameTag('\u202EJana\u200B'), nameTag('\u200B')], ['Jana', undefined]);
  eq('characterName: a cue with invisible characters is the same character', characterName('JA\u200BNA\u202E (V.O.)'), 'JANA');
  const sc = getScenes([
    { id: 's1', type: 'scene', text: 'INT.\u202E BYT - DEN' },
    { id: 'c1', type: 'character', text: 'PE\u2060TR' },
    { id: 'a1', type: 'action', text: 'Dveře\u200B.' },
  ]);
  eq('getScenes: heading, location, characters and preview shown without invisible characters', [sc[0].heading, sc[0].location, sc[0].characters, sc[0].preview], ['INT. BYT - DEN', 'BYT', ['PETR'], 'Dveře.']);
}

// ------------------------------------------------------------------ G4 round 2
{
  eq('a collaborator\'s name (presence): cleaned, 80 characters, never half an emoji', [readPresence('x', { uid: 'u', name: '\u202E\u3164Jana\u200B' })?.name, readPresence('x', { uid: 'u', name: '😀'.repeat(81) })?.name === '😀'.repeat(80)], ['Jana', true]);
  eq('the blank braille pattern (an "invisible name") removed', [cleanLabel('\u2800\u2800'), stripInvisible('a\u2800b')], ['', 'ab']);
  eq('flags of tags: only the shape of UTS #51 (no hidden ASCII text)', [cleanLabel('🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}') === '🏴\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}', cleanLabel('🏴\u{E0048}\u{E0049}\u{E0020}\u{E007F}x'), cleanLabel('🏴\u{E0067}\u{E007F}x')], [true, '🏴x', '🏴x']);
  eq('iso: a name with line breaks stays on one line (an isolate ends with its paragraph)', iso('א\nב'), '\u2068א ב\u2069');
  eq('dialogText: a pair across a paragraph break is no pair', dialogText('A \u2068x\ny\u2069 B'), 'A x\ny B');
}

// ------------------------------------------------------------------ follow-ups of #172
{
  eq('multi-line text: line breaks and tabs kept, invisible characters removed', stripInvisible('Řádek\u200B 1\n\tŘádek\u202E 2\r\nKonec\u2028'), 'Řádek 1\n\tŘádek 2\r\nKonec\u2028');
  eq('stripHidden: control characters removed (not spaces), invisible ones too, emoji kept', stripHidden('a\u0007b\u202Ec\u3164d\u0085👨\u200D👩\u200D👧'), 'abcd👨\u200D👩\u200D👧');
  eq('paths and file names use the same set as the texts (U+2800, U+3164, tags)', [shownPath('D:/\u2800x/\u3164y\u{E0041}.json'), safeFileName('a\u2800\u3164b\u202E.txt')], ['D:/x/y.json', 'ab.txt']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
