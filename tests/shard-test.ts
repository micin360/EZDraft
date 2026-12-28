// The test suites in parts (tests/shard.mjs, node tests/run.mjs --shard i/n, #815): every suite in exactly one part,
// wrong input ends with an error, and the check of the parts' reports finds a missing part or suite.
import './offline-setup';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ROOT } from './css-util';
import { SECONDS, checkReports, parseShard, split, suiteSize } from './shard.mjs';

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
{
  // A weight of a suite that is gone, and suites without a weight, change nothing about who runs.
  const table = SECONDS as Record<string, number>;
  const before = { ...table };
  table['gone-test.ts'] = 100_000;
  table[names[0]] = 100_000;
  const parts = split(suites, 4);
  eq('a stale weight: every suite still in exactly one part', parts.flat().sort(), names);
  eq('a weight counts: the heaviest suite is alone', parts.some((p) => p.length === 1 && p[0] === names[0]), true);
  for (const k of Object.keys(table)) delete table[k];
  Object.assign(table, before);
}

// Input
eq('1/1 and 4/4', [parseShard('1/1'), parseShard('4/4')], [{ part: 1, parts: 1 }, { part: 4, parts: 4 }]);
for (const bad of [undefined, '', '1', '0/4', '5/4', '1/0', '-1/4', '1.5/4', '1/4x', 'a/b', '01/4', ' 1/4', '1/4/2']) eq(`not a part: ${JSON.stringify(bad)}`, parseShard(bad), null);
const run = (...args: string[]) => spawnSync(process.execPath, [join(TESTS, 'run.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 30_000 }).status;
eq('run.mjs --shard 5/4 ends with 1', run('--shard', '5/4'), 1);
eq('run.mjs --shard without a value ends with 1', run('--shard'), 1);
eq('run.mjs --shard=1/4 ends with 1', run('--shard=1/4'), 1);
eq('run.mjs --shard twice ends with 1', run('--shard', '1/4', '--shard', '2/4'), 1);
eq('run.mjs with more parts than suites ends with 1', run('--shard', '1/2', 'gh-wait'), 1);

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
