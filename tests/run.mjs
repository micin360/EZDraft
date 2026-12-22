/**
 * EZDraft test runner (no test framework).
 *
 * Every tests/*-test.ts suite is bundled with esbuild into a temporary folder of the operating
 * system (never into the project), then run in its own Node process – the suites call
 * process.exit and some share in-memory IndexedDB state, so they must not run in one process.
 * The suites print one line per check: "OK  <name>" or "FAIL <name>". The runner counts them,
 * prints a summary and exits with code 1 when anything failed or a suite could not run.
 * The temporary folder is removed at the end (also after an error).
 *
 *   npm test              type check of the tests (alongside the suites) + run all suites
 *   npm run test:run      run all suites
 *   npm run test:run -- story budget      only suites whose file name contains "story" or "budget"
 *   node tests/run.mjs --typecheck [filters]   also run `tsc -p tests` alongside (what npm test does)
 *
 * Speed (#363): all suites are bundled by one esbuild call (the shared modules are parsed once), and
 * the suites run in several processes at once – EZDRAFT_TEST_JOBS of them (default: half the logical
 * processors, at least 2 – the suites spend much of their time waiting for timers – and at most 4;
 * 1 = one after another). Each suite still has its own process, so nothing is
 * shared between suites. A suite whose file contains the line `// run.mjs: alone` (it measures time
 * or waits for real timers) runs at the end, alone – no other suite of this run competes with it.
 * The longest suites start first (durations of earlier runs are kept in the system's temporary
 * folder, ezdraft-test-times.json – only the order depends on it, never a result).
 * EZDRAFT_TEST_TIMEOUT: seconds one suite may take before it counts as hung (default 300).
 *
 * Suites named firestore-*-test.ts get tests/fakes/firebase.ts (in-memory Firestore) instead of
 * src/cloud/firebase.ts, so the real src/cloud/firestore.ts runs without the Firebase SDK.
 */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const started = Date.now();
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const typecheck = args.includes('--typecheck');
const filters = args.filter((a) => !a.startsWith('--'));
const suites = readdirSync(here)
  .filter((f) => f.endsWith('-test.ts'))
  .filter((f) => !filters.length || filters.some((x) => f.includes(x)))
  .sort();

if (!suites.length) {
  console.error(`No test suites found${filters.length ? ` for: ${filters.join(', ')}` : ''}.`);
  process.exit(1);
}

const positive = (v, fallback) => (/^\d+$/.test(v ?? '') && Number(v) > 0 ? Number(v) : fallback);
const JOBS = positive(process.env.EZDRAFT_TEST_JOBS, Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2))));
const SUITE_TIMEOUT_MS = positive(process.env.EZDRAFT_TEST_TIMEOUT, 300) * 1000;

/** The type check of the tests (as `tsc -p tests` before), started at once so it runs alongside the suites. */
const tsc = typecheck
  ? new Promise((resolve) => {
      const bin = join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc');
      const p = spawn(process.execPath, [bin, '-p', here], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', (e) => resolve({ code: 1, out: String(e) }));
      p.on('close', (code) => resolve({ code, out }));
    })
  : null;

const fakeFirebase = {
  name: 'fake-firebase',
  setup(b) {
    b.onResolve({ filter: /^\.\/firebase$/ }, (a) =>
      a.importer === join(here, '..', 'src', 'cloud', 'firestore.ts') ? { path: join(here, 'fakes', 'firebase.ts') } : undefined,
    );
  },
};

const out = mkdtempSync(join(tmpdir(), 'ezdraft-tests-'));
const bundleOf = (suite) => join(out, suite.replace(/\.ts$/, '.mjs'));
const options = (fake) => ({
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  logLevel: 'silent',
  plugins: fake ? [fakeFirebase] : [],
});

/**
 * Bundles the suites in one esbuild call (each suite its own self-contained file, as before). When the
 * call fails, every suite is bundled on its own, so only the suites that really can't be built fail.
 */
async function bundle(list, fake) {
  if (!list.length) return new Map();
  try {
    await build({ ...options(fake), entryPoints: list.map((s) => join(here, s)), outdir: out, outExtension: { '.js': '.mjs' } });
    return new Map();
  } catch {
    const errors = new Map();
    for (const s of list) {
      try {
        await build({ ...options(fake), entryPoints: [join(here, s)], outfile: bundleOf(s) });
      } catch (e) {
        errors.set(s, e instanceof Error ? e.message : String(e));
      }
    }
    return errors;
  }
}

/** Runs one bundled suite in its own Node process; resolves with its output (never rejects). */
function runSuite(suite) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, [bundleOf(suite)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      p.kill();
    }, SUITE_TIMEOUT_MS);
    p.stdout.on('data', (d) => stdout.push(d));
    p.stderr.on('data', (d) => stderr.push(d));
    const done = (status, error) => {
      clearTimeout(timer);
      resolve({ suite, status, error, timedOut, ms: Date.now() - t0, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    };
    p.on('error', (e) => done(null, e));
    p.on('close', (code) => done(code));
  });
}

// Earlier durations: only the order in which suites start (the longest first) depends on them.
const timesFile = join(tmpdir(), 'ezdraft-test-times.json');
let times = {};
try {
  times = JSON.parse(readFileSync(timesFile, 'utf8'));
} catch {
  /* first run: by file size */
}
const estimate = (s) => times[s] ?? statSync(join(here, s)).size / 10;
const alone = (s) => /^\/\/ run\.mjs: alone\b/m.test(readFileSync(join(here, s), 'utf8'));

let passed = 0;
let failed = 0;
const problems = [];

/** Prints one suite's result, as the runner always has. */
function report(r) {
  const name = r.suite.replace(/-test\.ts$/, '');
  const lines = r.stdout.split(/\r?\n/);
  const ok = lines.filter((l) => /^OK\s/.test(l)).length;
  const fail = lines.filter((l) => /^FAIL\s/.test(l)).length;
  passed += ok;
  failed += fail;

  // A suite that stopped before its end (e.g. an await that never settles lets Node exit with 0)
  // never prints its closing line: that is a crash too, not a pass.
  const finished = lines.some((l) => /^(ALL PASSED|\d+ FAILED)\s*$/.test(l.trim()));
  const crashed = (r.status !== 0 || !finished) && fail === 0;
  const mark = fail || crashed || r.timedOut ? '✗' : '✓';
  console.log(`${mark} ${name.padEnd(10)} ${String(ok).padStart(3)} OK${fail ? `, ${fail} FAIL` : ''}`);

  if (fail) {
    // The failed checks with their "got / exp" detail lines.
    lines.forEach((l, i) => {
      if (!/^FAIL\s/.test(l)) return;
      console.log(`    ${l}`);
      for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]); j++) console.log(`    ${lines[j]}`);
    });
  }
  if (r.timedOut) problems.push(`${name}: timed out after ${SUITE_TIMEOUT_MS / 1000} s`);
  else if (crashed) problems.push(r.status === 0 ? `${name}: stopped before its end (no closing line)` : `${name}: crashed (exit code ${r.status})`);
  if ((crashed || r.timedOut) && r.stderr) console.log(r.stderr.trim().split(/\r?\n/).slice(0, 15).map((l) => `    ${l}`).join('\n'));
}

try {
  const fake = suites.filter((s) => s.startsWith('firestore-'));
  const errors = new Map([...(await bundle(suites.filter((s) => !s.startsWith('firestore-')), false)), ...(await bundle(fake, true))]);
  const built = Date.now();

  const runnable = suites.filter((s) => !errors.has(s));
  const solo = runnable.filter(alone);
  const pool = runnable.filter((s) => !solo.includes(s)).sort((a, b) => estimate(b) - estimate(a));

  // Results are printed in the suites' alphabetical order, each as soon as all before it are known.
  const results = new Map();
  for (const [s, message] of errors) results.set(s, { error: message });
  let printed = 0;
  const flush = () => {
    while (printed < suites.length && results.has(suites[printed])) {
      const s = suites[printed++];
      const r = results.get(s);
      if (r.error !== undefined && !('stdout' in r)) {
        problems.push(`${s.replace(/-test\.ts$/, '')}: could not be built`);
        console.log(`✗ ${s.replace(/-test\.ts$/, '').padEnd(10)} build failed\n${r.error}`);
      } else report(r);
    }
  };
  const record = (r) => {
    times[r.suite] = r.ms;
    results.set(r.suite, r);
    flush();
  };
  flush();

  let next = 0;
  const worker = async () => {
    while (next < pool.length) record(await runSuite(pool[next++]));
  };
  await Promise.all(Array.from({ length: Math.min(JOBS, pool.length) }, worker));
  for (const s of solo) record(await runSuite(s));
  flush();

  try {
    writeFileSync(timesFile, JSON.stringify(times));
  } catch {
    /* only the order of the next run */
  }
  const sec = (ms) => `${(ms / 1000).toFixed(0)} s`;
  console.log(`\n${JOBS} at once · bundled in ${sec(built - started)} · ${solo.length} alone at the end · ${sec(Date.now() - started)} in all`);
} finally {
  rmSync(out, { recursive: true, force: true });
}

if (tsc) {
  const t = await tsc;
  if (t.code !== 0) {
    problems.push('type check of the tests (tsc -p tests) failed');
    console.log(`\n✗ tsc -p tests\n${t.out.trim()}`);
  } else console.log('✓ tsc -p tests');
}

console.log(`\n${suites.length} suites · ${passed} passed · ${failed} failed`);
if (problems.length) console.log(`Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
process.exit(failed || problems.length ? 1 : 0);
