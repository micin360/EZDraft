// The test suites in parts (tests/shard.mjs, node tests/run.mjs --shard i/n, #815): every suite in exactly one part,
// wrong input ends with an error, and the check of the parts' reports finds a missing part or suite.
import './offline-setup';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './css-util';
import { type PartReport, SECONDS, checkReports, parseShard, split, suiteSize } from './shard.mjs';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const TESTS = join(ROOT, 'tests');
const names = readdirSync(TESTS)
  .filter((f) => f.endsWith('-test.ts'))
  .sort();
const suites = names.map((name) => ({ name, size: suiteSize(join(TESTS, name)) }));

// The real suites
for (let n = 1; n <= 8; n++) {
  const parts = split(suites, n);
  eq(`${n} parts: every suite in exactly one`, parts.flat().sort(), names);
  eq(`${n} parts: none is empty`, [parts.length, parts.every((p) => p.length > 0)], [n, true]);
}
eq('the order of the files does not matter', split([...suites].reverse(), 4), split(suites, 4));
eq('a new suite gets a part by itself', split([...suites, { name: 'brand-new-test.ts', size: 10 }], 4).flat().includes('brand-new-test.ts'), true);
eq('sizes even out: one suite as large as all others is alone', split([...suites, { name: 'huge-test.ts', size: 1e9 }], 4).some((p) => p.length === 1 && p[0] === 'huge-test.ts'), true);

{
  // The table of weights only balances: a name that is gone and a wrong weight leave no suite out.
  const before = { ...SECONDS };
  SECONDS['gone-test.ts'] = 100_000;
  SECONDS[names[0]] = 100_000;
  const parts = split(suites, 4);
  eq('a stale weight: every suite still in exactly one part', parts.flat().sort(), names);
  eq('a weight counts: the heaviest suite is alone', parts.some((p) => p.length === 1 && p[0] === names[0]), true);
  for (const k of Object.keys(SECONDS)) delete SECONDS[k];
  eq('no weights at all: every suite still in exactly one part', split(suites, 4).flat().sort(), names);
  Object.assign(SECONDS, before);
}

// Input
eq('1/1 and 4/4', [parseShard('1/1'), parseShard('4/4')], [{ part: 1, parts: 1 }, { part: 4, parts: 4 }]);
for (const bad of [undefined, '', '1', '0/4', '5/4', '1/0', '-1/4', '1.5/4', '1/4x', 'a/b', '01/4', ' 1/4', '1/4/2']) eq(`not a part: ${JSON.stringify(bad)}`, parseShard(bad), null);
// Always with a filter, so a broken check could never start all the suites from here.
const run = (args: string[], report = '') =>
  spawnSync(process.execPath, [join(TESTS, 'run.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 60_000, env: { ...process.env, EZDRAFT_TEST_REPORT: report } });
const refused = (...args: string[]) => {
  const r = run([...args, 'gh-wait']);
  return [r.status, r.stdout];
};
eq('run.mjs --shard 5/4 ends with 1', refused('--shard', '5/4'), [1, '']);
eq('run.mjs --shard without a value ends with 1', run(['gh-wait', '--shard']).status, 1);
eq('run.mjs --shard=1/4 ends with 1', refused('--shard=1/4'), [1, '']);
eq('run.mjs --shard twice ends with 1', refused('--shard', '1/1', '--shard', '1/1'), [1, '']);
eq('run.mjs with more parts than suites ends with 1', refused('--shard', '1/2'), [1, '']);
{
  // Two small suites in two parts: each runs in one of them, and the reports say so.
  const dir = mkdtempSync(join(tmpdir(), 'ezdraft-shard-'));
  const two = ['theme', 'markup'];
  const ran = [1, 2].map((i) => {
    const file = join(dir, `${i}.json`);
    const r = run(['--shard', `${i}/2`, ...two], file);
    eq(`part ${i} of 2: passes`, r.status, 0);
    eq(`part ${i} of 2: which part, then the closing line as always`, /\nPart (\d\/\d: \d of \d suites)\n\n1 suites · \d+ passed · 0 failed\n$/.exec(r.stdout)?.[1], `${i}/2: 1 of 2 suites`);
    eq(`part ${i} of 2: the slowest suites`, /^Slowest: \S+ \d+ s$/m.test(r.stdout), true);
    return JSON.parse(readFileSync(file, 'utf8')) as PartReport;
  });
  eq('both parts together: each suite once', checkReports(ran, two.map((s) => `${s}-test.ts`)), []);
  rmSync(dir, { recursive: true });
}

// The check of the reports
const reports = split(suites, 4).map((list, i) => ({ part: i + 1, parts: 4, ms: 1, suites: Object.fromEntries(list.map((s) => [s, 1])) }));
const without = (i: number, name: string) =>
  reports.map((r, j) => (j === i ? { ...r, suites: Object.fromEntries(Object.entries(r.suites).filter(([s]) => s !== name)) } : r));
const first = Object.keys(reports[0].suites)[0];
eq('all parts: no problem', checkReports(reports, names), []);
eq('no report', checkReports([], names).includes('no part reported'), true);
eq('a missing part', checkReports(reports.slice(0, 3), names).includes('part 4/4 is missing'), true);
eq('a suite that did not run', checkReports(without(0, first), names), [`${names.length - 1} suites ran, ${names.length} exist`, `${first} did not run`]);
eq('one suite instead of another', checkReports(without(0, first).map((r, i) => (i === 1 ? { ...r, suites: { ...r.suites, [Object.keys(reports[2].suites)[0]]: 1 } } : r)), names), [
  ...[first, Object.keys(reports[2].suites)[0]].sort().map((s) => (s === first ? `${s} did not run` : `${s} ran 2 times`)),
]);
eq('an unknown suite', checkReports(reports, names.slice(1)).includes(`${names[0]} does not exist`), true);
eq('parts of different splits', checkReports([...reports.slice(0, 3), { ...reports[3], parts: 5 }], names).includes('the parts do not agree on their number'), true);
eq('a part twice', checkReports([...reports.slice(0, 3), { ...reports[3], part: 3 }], names), ['part 3/4 reported 2 times', 'part 4/4 is missing']);
{
  const dir = mkdtempSync(join(tmpdir(), 'ezdraft-shard-'));
  const check = () => spawnSync(process.execPath, [join(TESTS, 'shard.mjs'), dir], { encoding: 'utf8', timeout: 30_000 }).status;
  writeFileSync(join(dir, 'a.txt'), 'a\r\nb\r\n');
  eq('Windows line ends do not change the size', suiteSize(join(dir, 'a.txt')), 4);
  eq('the check of an empty folder ends with 1', check(), 1);
  for (const r of reports) {
    mkdirSync(join(dir, `test-part-${r.part}`));
    writeFileSync(join(dir, `test-part-${r.part}`, 'part.json'), JSON.stringify(r));
  }
  eq('the check of all parts ends with 0', check(), 0);
  rmSync(join(dir, 'test-part-2'), { recursive: true });
  eq('the check without one part ends with 1', check(), 1);
  rmSync(dir, { recursive: true });
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
