// Options of the script export dialog (#335, D-162): cleaning stored options (also the older print
// dialog's), page ranges, named presets.
import { cleanExportOptions, cleanPresets, DEFAULT_EXPORT, deletePreset, exportPaper, findPreset, usesPageRange, inPageRange, parsePageRange, PRESETS_MAX, rangeWithin, savePreset, WATERMARK_MAX } from '../src/exportopts';
import { DEFAULT_PRINT, watermarkSize } from '../src/print';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- stored options
{
  eq('nothing stored = the defaults', cleanExportOptions(null), DEFAULT_EXPORT);
  eq('the PDF defaults are those of print.ts', Object.fromEntries(Object.keys(DEFAULT_PRINT).map((k) => [k, DEFAULT_EXPORT[k as keyof typeof DEFAULT_EXPORT]])), DEFAULT_PRINT);
  eq('defaults: PDF, title page, paper of the project, paginated text', [DEFAULT_EXPORT.format, DEFAULT_EXPORT.titlePage, DEFAULT_EXPORT.paper, DEFAULT_EXPORT.paginated, DEFAULT_EXPORT.watermark, DEFAULT_EXPORT.pages], ['pdf', true, 'project', true, '', '']);
  // The older print dialog stored only the PDF options under the same key: they are kept.
  const old = cleanExportOptions({ titlePage: false, sceneNumbers: true, revisions: 'page', onlyRevised: true, notes: 'appendix', colors: true, sources: true });
  eq('older print options are read as they were', [old.titlePage, old.sceneNumbers, old.revisions, old.onlyRevised, old.notes, old.colors, old.sources, old.format], [false, true, 'page', true, 'appendix', true, true, 'pdf']);
  const bad = cleanExportOptions({ format: 'docx', revisions: 'x', notes: 1, paper: 'a3', titlePage: 'yes', paginated: null, watermark: 42, extra: 'drop me' });
  eq('wrong values = defaults, unknown fields dropped', bad, DEFAULT_EXPORT);
  eq('not an object = defaults', [cleanExportOptions('x'), cleanExportOptions([1])], [DEFAULT_EXPORT, DEFAULT_EXPORT]);
  const wm = cleanExportOptions({ watermark: '  KON\u0000CEPT\n\u202e  pro  Janu ', pages: ' 1-3 ' });
  eq('watermark: one line, no control or bidi characters, single spaces', wm.watermark, 'KON CEPT pro Janu');
  eq('pages trimmed', wm.pages, '1-3');
  eq('watermark at most 60 characters', cleanExportOptions({ watermark: 'x'.repeat(100) }).watermark.length, WATERMARK_MAX);
  eq('formats kept', ['pdf', 'fdx', 'fountain', 'txt'].map((f) => cleanExportOptions({ format: f }).format), ['pdf', 'fdx', 'fountain', 'txt']);
}

// ---- page range
{
  const r = (s: string) => {
    const x = parsePageRange(s);
    return x.ok ? x.range : `ERR ${x.error}`;
  };
  eq('empty = all pages', [r(''), r('   '), r(' , ')], [null, null, null]);
  eq('pages and intervals', r('1-5, 8, 12-'), [{ from: 1, to: 5 }, { from: 8, to: 8 }, { from: 12, to: null }]);
  eq('open start, dashes, semicolons, spaces around the dash', r('-3; 5 – 7'), [{ from: 1, to: 3 }, { from: 5, to: 7 }]);
  eq('„5 8“ is no page', typeof r('5 8') === 'string', true);
  eq('letters refused', typeof r('a-b') === 'string', true);
  eq('a lone dash refused', typeof r('-') === 'string', true);
  eq('page 0 refused', typeof r('0-3') === 'string', true);
  eq('end before the start refused', r('5-2'), 'ERR V rozsahu „5-2“ je konec před začátkem.');
  eq('a huge number refused', typeof r('1-999999') === 'string', true);
  const range = (parsePageRange('2-3, 7-') as { ok: true; range: { from: number; to: number }[] }).range;
  eq('in range', [1, 2, 3, 4, 7, 100].map((n) => inPageRange(range, n)), [false, true, true, false, true, true]);
  eq('no range = every page', inPageRange(null, 5), true);
  eq('a part of the range past the end is a mistake', [rangeWithin(range, 1), rangeWithin(range, 6), rangeWithin(range, 7), rangeWithin(range, 100), rangeWithin(null, 0)], [false, false, true, true, true]);
}

// ---- presets
{
  const a = { ...DEFAULT_EXPORT, watermark: 'KONCEPT' };
  let res = savePreset([], '  Pro  režiséra ', a);
  eq('saved under a clean name', res.list.map((p) => p.name), ['Pro režiséra']);
  res = savePreset(res.list, 'Agent', { ...DEFAULT_EXPORT, format: 'fdx' });
  eq('new presets sorted by name', res.list.map((p) => p.name), ['Agent', 'Pro režiséra']);
  res = savePreset(res.list, 'pro REŽISÉRA', { ...a, watermark: 'JINÝ' });
  eq('the same name (any case) replaces the preset', [res.list.length, findPreset(res.list, 'Pro režiséra')?.opts.watermark], [2, 'JINÝ']);
  eq('an empty name refused', savePreset(res.list, '  ', a).error, 'Zadejte název předvolby.');
  eq('deleted by name', deletePreset(res.list, 'agent').map((p) => p.name), ['pro REŽISÉRA']);
  let many = cleanPresets([]);
  for (let i = 0; i < PRESETS_MAX; i++) many = savePreset(many, `P${i}`, a).list;
  eq('at most PRESETS_MAX presets', [many.length, !!savePreset(many, 'další', a).error, savePreset(many, 'P3', a).error], [PRESETS_MAX, true, undefined]);
  const stored = cleanPresets([{ name: 'A', opts: { format: 'txt', watermark: 'x\u0007y' } }, { name: 'a', opts: {} }, { name: '' }, 'junk', null, { name: 'B', opts: 'bad' }]);
  eq('stored presets cleaned: names unique and non-empty, options valid', stored.map((p) => [p.name, p.opts.format, p.opts.watermark]), [['A', 'txt', 'x y'], ['B', 'pdf', '']]);
  eq('not a list = no presets', cleanPresets({ name: 'A' }), []);
  eq('stored: at most PRESETS_MAX read', cleanPresets(Array.from({ length: PRESETS_MAX + 5 }, (_, i) => ({ name: `P${i}`, opts: {} }))).length, PRESETS_MAX);
  eq('stored paper and pagination kept', [cleanExportOptions({ paper: 'letter', paginated: false }).paper, cleanExportOptions({ paper: 'letter', paginated: false }).paginated], ['letter', false]);
}

// ---- watermark size
{
  eq('a short watermark large, a long one smaller, within limits', [watermarkSize('KONCEPT') >= 100, watermarkSize('x'.repeat(30)) < watermarkSize('KONCEPT'), watermarkSize('x'.repeat(60)) >= 24, watermarkSize('A') <= 110], [true, true, true, true]);
  // Courier is 0.6 em wide: the text fits the diagonal of an A4 page (~14.3 in ≈ 1030 pt) up to the 24 pt floor.
  eq('a watermark of up to 60 characters fits the page diagonal', [1, 7, 20, 40, 60].every((n) => n * 0.6 * watermarkSize('x'.repeat(n)) <= 1030 || watermarkSize('x'.repeat(n)) === 24), true);
}


// ---- the paper and the page range by format (D-162: the paper is a PDF option only)
{
  eq('PDF: the chosen paper, else the project\'s', [exportPaper({ format: 'pdf', paper: 'letter' }, 'a4'), exportPaper({ format: 'pdf', paper: 'project' }, 'a4')], ['letter', 'a4']);
  eq('text, FDX, Fountain: always the project\'s paper (a hidden choice never applies)', ['txt', 'fdx', 'fountain'].map((f) => exportPaper({ format: f as 'txt', paper: 'letter' }, 'a4')), ['a4', 'a4', 'a4']);
  const u = (format: string, paginated: boolean, notes: string) => usesPageRange({ format: format as 'pdf', paginated, notes: notes as 'hide' });
  eq('the range: PDF and paginated text only, not the notes alone', [u('pdf', true, 'hide'), u('pdf', true, 'appendix'), u('pdf', true, 'only'), u('txt', true, 'only'), u('txt', false, 'hide'), u('fdx', true, 'hide'), u('fountain', true, 'hide')], [true, true, false, true, false, false, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
