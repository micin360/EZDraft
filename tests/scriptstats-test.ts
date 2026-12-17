// Script statistics (#181, D-124) and the shared CSV (formula injection, numbers, quoting).
import { csvCell, toCsv } from '../src/csv';
import { NO_LOCATION, NO_TIME, scriptStats, settingOf, statsCsv } from '../src/scriptstats';
import { getScenes } from '../src/scenes';
import { paginate } from '../src/paginate';
import { sceneEighths } from '../src/schedule';
import type { Block, ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- CSV
{
  eq('formula starts get an apostrophe', ['=1+1', '+420 111', '-x', '@A1', '\tTAB', '\rCR'].map(csvCell), ["'=1+1", "'+420 111", "'-x", "'@A1", "'\tTAB", "\"'\rCR\""]);
  eq('ordinary text untouched', ['PETR', 'a=b', ' =x', ''].map(csvCell), ['PETR', 'a=b', ' =x', '']);
  eq('numbers: decimal comma, negative stays a number, no NaN', [csvCell(1.375), csvCell(-5), csvCell(0), csvCell(NaN), csvCell(Infinity)], ['1,375', '-5', '0', '', '']);
  eq('quoting', [csvCell('a;b'), csvCell('a"b'), csvCell('a\nb'), csvCell('=a;b')], ['"a;b"', '"a""b"', '"a\nb"', '"\'=a;b"']);
  eq('quote inside a quoted cell doubled', csvCell('x;"y"'), '"x;""y"""');
  eq('file: BOM, ";" and CRLF', toCsv([['a', 1], [], ['b']]), '\uFEFFa;1\r\n\r\nb\r\n');
}

let n = 0;
const bl = (rows: [ElementType, string][]): Block[] => rows.map(([type, text]) => ({ id: `b${++n}`, type, text }));
const blocks = bl([
  ['action', 'Úvod.'],
  ['scene', 'INT. KUCHYŇ - DEN'],
  ['action', 'Petr vaří polévku.'],
  ['character', 'PETR'],
  ['parenthetical', '(tiše)'],
  ['dialogue', 'Ahoj, jak se máš?'],
  ['character', 'JANA (V.O.)'],
  ['dialogue', 'Dobře.'],
  ['scene', 'EXT. ZAHRADA - NOC'],
  ['action', 'Tma.'],
  ['character', 'PETR'],
  ['dialogue', 'Kde jsi?'],
  ['scene', 'INT./EXT. AUTO - DEN'],
  ['action', 'Jedou.'],
  ['scene', 'INT. KUCHYŇ - NOC'],
  ['character', 'PETR'],
  ['dialogue', 'Konec.'],
  ['scene', 'GAMEPLAY. ARÉNA'],
  ['action', 'Boj.'],
  ['scene', 'ULICE'],
]);
const scenes = getScenes(blocks);
const pag = paginate(blocks, 'a4');
const s = scriptStats(blocks, scenes, 'a4', pag);

eq('settings of prefixes', ['INT.', 'EXT', 'EST.', 'INT./EXT.', 'I/E', 'EXT./INT', 'GAMEPLAY.', ''].map(settingOf), ['INT', 'EXT', 'EXT', 'INT/EXT', 'INT/EXT', 'INT/EXT', 'jiné', 'jiné']);
eq('overview', [s.pages, s.scenes, s.cues, s.settings], [pag.pageCount, 6, 4, { INT: 2, EXT: 1, 'INT/EXT': 1, jiné: 2 }]);
eq('words: all, dialogue, action', [s.words, s.dialogueWords, s.actionWords], [blocks.reduce((a, b) => a + (b.text.match(/[\p{L}\p{N}]+/gu)?.length ?? 0), 0), 4 + 1 + 2 + 1, 1 + 3 + 1 + 1 + 1]);
eq('dialogue share', Math.round(s.dialogueShare * 1000), Math.round((8 / 15) * 1000));
eq('characters: cues, words, scenes, first and last scene', s.characters.map((c) => [c.name, c.cues, c.words, c.scenes, c.first, c.last]), [
  ['PETR', 3, 7, 3, '1', '4'],
  ['JANA', 1, 1, 1, '1', '1'],
]);
eq('character length at least an eighth', s.characters.every((c) => c.eighths >= 1), true);
eq('locations: scenes, length, INT/EXT, times; heading without a time', s.locations.map((l) => [l.name, l.scenes, l.settings, l.times]).sort(), [
  ['ARÉNA', 1, ['jiné'], [NO_TIME]],
  ['AUTO', 1, ['INT/EXT'], ['DEN']],
  ['KUCHYŇ', 2, ['INT'], ['DEN', 'NOC']],
  ['ULICE', 1, ['jiné'], [NO_TIME]],
  ['ZAHRADA', 1, ['EXT'], ['NOC']],
]);
const kitchen = s.locations.find((l) => l.name === 'KUCHYŇ')!;
eq('location length = its scenes in the schedule', kitchen.eighths, sceneEighths(blocks, scenes[0], 'a4') + sceneEighths(blocks, scenes[3], 'a4'));
eq('locations from the longest', s.locations[0].name, 'KUCHYŇ');
eq('times of day', s.times.map((t) => [t.time, t.scenes]).sort(), [[NO_TIME, 2], ['DEN', 2], ['NOC', 2]]);
eq('scene rows in order: label, words, dialogue share, characters', s.sceneRows.map((r) => [r.label, r.words, Math.round(r.dialogue * 100), r.characters]), [
  ['1', 3 + 4 + 1, 63, ['PETR', 'JANA']],
  ['2', 1 + 2, 67, ['PETR']],
  ['3', 1, 0, []],
  ['4', 1, 100, ['PETR']],
  ['5', 1, 0, []],
  ['6', 0, 0, []],
]);
eq('empty heading location', scriptStats(bl([['scene', 'INT.']]), getScenes(bl([['scene', 'INT.']])), 'a4', pag).locations[0]?.name, NO_LOCATION);
eq('empty script', (() => {
  const e = scriptStats([], [], 'letter', paginate([], 'letter'));
  return [e.scenes, e.words, e.dialogueShare, e.characters.length, e.locations.length];
})(), [0, 0, 0, 0, 0]);

// ---- the CSV of the statistics
{
  const evil = bl([['scene', 'INT. =CMD|calc - DEN'], ['character', '@ADMIN'], ['dialogue', '=1+1']]);
  const sc = getScenes(evil);
  const csv = statsCsv(scriptStats(evil, sc, 'a4', paginate(evil, 'a4')), '+Titul');
  const lines = csv.split('\r\n');
  eq('csv: BOM and title', lines[0], '\uFEFFStatistiky scénáře: +Titul');
  eq('csv: names from the script never run as formulas', [lines.find((l) => l.includes('ADMIN') && !l.startsWith('1;')), lines.find((l) => l.startsWith("'=CMD"))?.split(';')[0]], ["'@ADMIN;1;2;1;0,125;1;1;1", "'=CMD|CALC"]);
  eq('csv: sections', ['Přehled', 'Postavy', 'Místa', 'Denní doba', 'Scény'].map((h) => lines.includes(h)), [true, true, true, true, true]);
  const full = statsCsv(s, 'Film').split('\r\n');
  eq('csv: lengths as numbers (never "3/8" – read as a date)', full.some((l) => /\d\/8/.test(l)), false);
  eq('csv: scene row', full.find((l) => l.startsWith('1;INT. KUCHYŇ')), `1;INT. KUCHYŇ - DEN;${String(s.sceneRows[0].eighths / 8).replace('.', ',')};${s.sceneRows[0].eighths};8;63;PETR, JANA`);
  eq('csv: overview numbers', [full.find((l) => l.startsWith('Scén;')), full.find((l) => l.startsWith('Scén INT/EXT;'))], ['Scén;6', 'Scén INT/EXT;1']);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
