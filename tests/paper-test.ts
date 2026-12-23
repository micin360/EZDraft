// The script page and print never change with the UI redesign (issue #81): page size, line height,
// Courier 12pt, margins and the six element geometries must match paginate.ts, and the paper colours
// are never part of a theme block. Reads the stylesheets as text (no DOM).
import { GEOMETRY, SPACE_BEFORE } from '../src/paginate';
import type { ElementType } from '../src/types';
import { between, declMap, readStyle, rules, styleFiles } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const tokens = readStyle('tokens.css');
const paper = readStyle('paper.css');
const print = readStyle('print.css');
const tokenRules = rules(tokens);
const paperRules = rules(paper);

const block = (rs: typeof paperRules, sel: string) => {
  const r = rs.find((x) => x.path.length === 1 && x.path[0] === sel);
  if (!r) throw new Error(`Rule ${sel} not found`);
  return declMap(r.body);
};

// ---- page tokens
{
  const root = block(tokenRules, ':root');
  eq('6 lines per inch', root.get('--line'), 'calc(1in / 6)');
  eq('US Letter page', [root.get('--page-w'), root.get('--page-h')], ['8.5in', '11in']);
  eq('paper white, ink black', [root.get('--paper'), root.get('--ink')], ['#ffffff', '#111111']);
  const a4 = block(tokenRules, "body[data-page-size='a4']");
  eq('A4 page', [a4.get('--page-w'), a4.get('--page-h')], ['8.27in', '11.69in']);
}

// ---- no theme block may touch the paper zone
{
  const darkSys = between(tokens, 'DARK-BEGIN (system)', 'DARK-END (system)');
  const darkExp = between(tokens, 'DARK-BEGIN (explicit)', 'DARK-END (explicit)');
  const paperZone = /--(paper|ink|line|page-)[\w-]*\s*:/;
  eq('system dark block leaves the paper zone alone', paperZone.test(darkSys), false);
  eq('explicit dark block leaves the paper zone alone', paperZone.test(darkExp), false);
  // No other stylesheet redefines the paper tokens (e.g. in a local dark block).
  const others = styleFiles().filter((f) => f !== 'tokens.css' && /--(paper|ink|line)\s*:/.test(readStyle(f)));
  eq('only tokens.css defines --paper / --ink / --line', others, []);
}

// ---- the page itself
{
  const sp = block(paperRules, '.screenplay');
  eq('Courier first, 12pt, 6 lpi, ink, no ligatures', [sp.get('font-family')?.split(',')[0].trim(), sp.get('font-size'), sp.get('line-height'), sp.get('color'), sp.get('font-variant-ligatures')], ["'Courier Prime'", '12pt', 'var(--line)', 'var(--ink)', 'none']);
  // #374: the pitch is exactly 10 cpi in any monospace font, the column a hair wider – 60 characters fit, 61 do not.
  eq('exact 0.6em pitch (Courier New is 0.60009em)', sp.get('letter-spacing'), 'calc(0.6em - 1ch)');
  const slack = /^calc\(var\(--w\) \+ ([\d.]+)in\)$/.exec(block(paperRules, '.el').get('width') ?? '');
  eq('element width: the column + a hair (under a tenth of an inch – less than one more character)', !!slack && Number(slack[1]) > 0 && Number(slack[1]) < 0.1, true);
  const sc = block(paperRules, '.script');
  // Top / bottom margin: --mt / --mb, 1in in the tokens, changed only by a fitted layout (#281, D-148).
  eq('page margins (1" top and bottom via --mt / --mb, 1.5" left, 6" column)', sc.get('padding'), 'var(--mt) calc(var(--page-w) - 7.5in) calc(var(--mb) + var(--tail, 0px)) 1.5in');
  const root = block(tokenRules, ':root');
  eq('the standard margins and line spacing in the tokens', [root.get('--mt'), root.get('--mb'), root.get('--line')], ['1in', '1in', 'calc(1in / 6)']);
  eq('page size and background', [sc.get('width'), sc.get('min-height'), sc.get('background')], ['var(--page-w)', 'var(--page-h)', 'var(--paper)']);
  const el = block(paperRules, '.el');
  // --sb: blank lines before (#356: a format template sets its own, scriptformats.ts) – one by default.
  eq('element default: no indent, 6in (the Modern preset 6.1in via --full-w, #298), one blank line before', [el.get('--indent'), el.get('--w'), el.get('margin')], ['0in', 'var(--full-w, 6in)', 'calc(var(--line) * var(--sb, 1)) 0 0 var(--indent)']);

  const inch = (v: string | undefined) => (v === undefined ? undefined : parseFloat(v));
  for (const t of Object.keys(GEOMETRY) as ElementType[]) {
    const r = paperRules.find((x) => x.path.length === 1 && x.path[0] === `.el[data-type='${t}']`);
    const d = r ? declMap(r.body) : new Map<string, string>();
    const indent = inch(d.get('--indent')) ?? 0;
    const width = inch(d.get('--w')) ?? 6;
    eq(`${t}: geometry matches paginate.ts`, { indent, width }, GEOMETRY[t]);
    const before = d.has('--sb') ? Number(d.get('--sb')) : 1;
    eq(`${t}: blank lines only through --sb (a page break's margin-top: 0 still wins)`, d.has('margin-top') || d.has('margin'), false);
    eq(`${t}: blank lines before match paginate.ts`, before, SPACE_BEFORE[t]);
  }

  // Theme tokens never style the page (the desk around it may follow the theme).
  const themed = /var\(--(ui-|bg-|text-|accent|border|font-ui|fs-)/;
  const leaks = paperRules.filter((r) => /\.(screenplay|script|el)\b/.test(r.path.join(' ')) && themed.test(r.body)).map((r) => r.path.join(' '));
  eq('no theme token in the page rules', leaks, []);
}

// ---- print: the app UI is hidden, only the print root is printed
{
  const hidesApp = rules(print).some((r) => r.path[0]?.startsWith('@media print') && /(^|,\s*)#app\b/.test(r.path[r.path.length - 1]) && /display\s*:\s*none/.test(r.body));
  eq('print hides #app', hidesApp, true);
  const themedPrint = rules(print).filter((r) => /var\(--(ui-|bg-|text-|accent|font-ui)/.test(r.body)).map((r) => r.path.join(' '));
  eq('print uses no theme token', themedPrint, []);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
