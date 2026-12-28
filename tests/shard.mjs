/**
 * Parts of the test suites for separate machines (#815, D-259): `node tests/run.mjs --shard i/n` runs part i of n.
 * Every suite is in exactly one part. The split depends only on the suites' names and file sizes (and the small
 * table below), never on measured times of the machine, so every machine splits the same way.
 *
 *   node tests/shard.mjs <folder>   checks the reports of all parts (EZDRAFT_TEST_REPORT of tests/run.mjs, one JSON
 *                                   file each, also in subfolders): exit code 1 when a part or a suite is missing.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Seconds of the suites whose length their size says little about. Only the balance of the parts depends on it:
 * a suite that is not here goes by its size, a name that no longer exists is ignored.
 */
export const SECONDS = {};
/** Seconds per byte of source for all other suites. */
const PER_BYTE = 0.00044;

/** 'i/n' → { part, parts }; null = not whole numbers from 1 with i ≤ n. */
export function parseShard(text) {
  const m = /^([1-9]\d{0,2})\/([1-9]\d{0,2})$/.exec(text ?? '');
  return m && Number(m[1]) <= Number(m[2]) ? { part: Number(m[1]), parts: Number(m[2]) } : null;
}

/** Expected seconds of a suite. */
export const cost = ({ name, size }) => (Object.hasOwn(SECONDS, name) ? SECONDS[name] : size * PER_BYTE);

/** Size of a suite's source without CR, so a checkout with Windows line ends splits like any other. */
export const suiteSize = (path) => readFileSync(path).reduce((n, b) => (b === 13 ? n : n + 1), 0);

/** Splits [{ name, size }] into `parts` lists of names: the longest first, each to the part with the least so far. */
export function split(suites, parts) {
  const lists = Array.from({ length: parts }, () => ({ sum: 0, names: [] }));
  const order = [...suites].sort((a, b) => cost(b) - cost(a) || (a.name < b.name ? -1 : 1));
  for (const s of order) {
    const least = lists.reduce((a, b) => (b.sum < a.sum ? b : a));
    least.sum += cost(s);
    least.names.push(s.name);
  }
  return lists.map((l) => l.names.sort());
}

/** Problems of the parts' reports [{ part, parts, suites: { name: ms } }] against the suites that exist; [] = all ran once. */
export function checkReports(reports, names) {
  const problems = [];
  const parts = reports[0]?.parts ?? 0;
  if (!reports.length) problems.push('no part reported');
  if (reports.some((r) => r.parts !== parts)) problems.push('the parts do not agree on their number');
  for (let i = 1; i <= parts; i++) {
    const n = reports.filter((r) => r.part === i).length;
    if (n !== 1) problems.push(n ? `part ${i}/${parts} reported ${n} times` : `part ${i}/${parts} is missing`);
  }
  const ran = reports.flatMap((r) => Object.keys(r.suites));
  if (ran.length !== names.length) problems.push(`${ran.length} suites ran, ${names.length} exist`);
  for (const n of names) {
    const times = ran.filter((r) => r === n).length;
    if (times !== 1) problems.push(times ? `${n} ran ${times} times` : `${n} did not run`);
  }
  for (const r of new Set(ran)) if (!names.includes(r)) problems.push(`${r} does not exist`);
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && /shard\.mjs$/.test(process.argv[1])) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node tests/shard.mjs <folder with the reports>');
    process.exit(1);
  }
  const names = readdirSync(dirname(fileURLToPath(import.meta.url))).filter((f) => f.endsWith('-test.ts'));
  const files = readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.json'));
  const reports = files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8'))).sort((a, b) => a.part - b.part);
  for (const r of reports) {
    const ms = Object.values(r.suites).reduce((a, b) => a + b, 0);
    console.log(`Part ${r.part}/${r.parts}: ${Object.keys(r.suites).length} suites · ${(r.ms / 1000).toFixed(0)} s (suites ${(ms / 1000).toFixed(0)} s)`);
  }
  const problems = checkReports(reports, names);
  console.log(problems.length ? `Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}` : `All ${names.length} suites ran, each in one part.`);
  process.exit(problems.length ? 1 : 0);
}
