// #172, D-120: without Intl.Segmenter (an older WebView) labels are counted in code points – never half
// an emoji's surrogate pair, never a lone joiner at the end, never longer than with the segmenter.
import { cleanShortText, graphemeCount } from '../src/shorttext';

// Before the first use: the module looks for the segmenter lazily.
(Intl as unknown as { Segmenter?: unknown }).Segmenter = undefined;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const FAMILY = '👨\u200D👩\u200D👧';
const lone = (s: string) => /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

eq('fallback: code points counted', [graphemeCount(FAMILY), graphemeCount('😀😀')], [5, 2]);
eq('fallback: emoji never cut in half', cleanShortText('😀'.repeat(41), 40), '😀'.repeat(40));
const cut = cleanShortText('ab' + FAMILY, 4); // a b 👨 ZWJ | 👩 …
eq('fallback: a cut inside a ZWJ sequence leaves no joiner at the end', [cut, lone(cut)], ['ab👨', false]);
eq('fallback: never half a flag at the cut', [cleanShortText('a🇨🇿', 2), cleanShortText('🇨🇿🇸🇰', 3)], ['a', '🇨🇿']);
eq('fallback: bidi controls still removed', cleanShortText('\u202Ecenok', 40), 'cenok');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
