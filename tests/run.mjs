/**
 * EZDraft test runner (no test framework).
 *
 * Every tests/*-test.ts suite is bundled with esbuild into a temporary folder of the operating
 * system (never into the project), then run in its own Node process – the suites call
 * process.exit and some share in-memory IndexedDB state, so they must not run together.
 * The suites print one line per check: "OK  <name>" or "FAIL <name>". The runner counts them,
 * prints a summary and exits with code 1 when anything failed or a suite could not run.
 * The temporary folder is removed at the end (also after an error).
 *
 *   npm test              type check of the tests + run all suites
 *   npm run test:run      run all suites
 *   npm run test:run -- story budget      only suites whose file name contains "story" or "budget"
 *
 * Suites named firestore-*-test.ts get tests/fakes/firebase.ts (in-memory Firestore) instead of
 * src/cloud/firebase.ts, so the real src/cloud/firestore.ts runs without the Firebase SDK.
 */
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const filters = process.argv.slice(2);
const suites = readdirSync(here)
  .filter((f) => f.endsWith('-test.ts'))
  .filter((f) => !filters.length || filters.some((x) => f.includes(x)))
  .sort();

if (!suites.length) {
  console.error(`No test suites found${filters.length ? ` for: ${filters.join(', ')}` : ''}.`);
  process.exit(1);
}

const fakeFirebase = {
  name: 'fake-firebase',
  setup(b) {
    b.onResolve({ filter: /^\.\/firebase$/ }, (a) =>
      a.importer === join(here, '..', 'src', 'cloud', 'firestore.ts') ? { path: join(here, 'fakes', 'firebase.ts') } : undefined,
    );
  },
};

const SUITE_TIMEOUT_MS = 120_000;
const out = mkdtempSync(join(tmpdir(), 'ezdraft-tests-'));
let passed = 0;
let failed = 0;
const problems = [];

try {
  for (const suite of suites) {
    const name = suite.replace(/-test\.ts$/, '');
    const bundle = join(out, suite.replace(/\.ts$/, '.mjs'));
    try {
      await build({
        entryPoints: [join(here, suite)],
        bundle: true,
        platform: 'node',
        format: 'esm',
        target: 'node20',
        outfile: bundle,
        logLevel: 'silent',
        plugins: suite.startsWith('firestore-') ? [fakeFirebase] : [],
      });
    } catch (e) {
      problems.push(`${name}: could not be built`);
      console.log(`✗ ${name.padEnd(10)} build failed\n${e instanceof Error ? e.message : String(e)}`);
      continue;
    }

    const r = spawnSync(process.execPath, [bundle], { encoding: 'utf8', timeout: SUITE_TIMEOUT_MS });
    const lines = (r.stdout ?? '').split(/\r?\n/);
    const ok = lines.filter((l) => /^OK\s/.test(l)).length;
    const fail = lines.filter((l) => /^FAIL\s/.test(l)).length;
    passed += ok;
    failed += fail;

    // A suite that stopped before its end (e.g. an await that never settles lets Node exit with 0)
    // never prints its closing line: that is a crash too, not a pass.
    const finished = lines.some((l) => /^(ALL PASSED|\d+ FAILED)\s*$/.test(l.trim()));
    const crashed = (r.status !== 0 || !finished) && fail === 0;
    const timedOut = r.error && /ETIMEDOUT/.test(String(r.error));
    const mark = fail || crashed || timedOut ? '✗' : '✓';
    console.log(`${mark} ${name.padEnd(10)} ${String(ok).padStart(3)} OK${fail ? `, ${fail} FAIL` : ''}`);

    if (fail) {
      // The failed checks with their "got / exp" detail lines.
      lines.forEach((l, i) => {
        if (!/^FAIL\s/.test(l)) return;
        console.log(`    ${l}`);
        for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]); j++) console.log(`    ${lines[j]}`);
      });
    }
    if (timedOut) problems.push(`${name}: timed out after ${SUITE_TIMEOUT_MS / 1000} s`);
    else if (crashed) problems.push(r.status === 0 ? `${name}: stopped before its end (no closing line)` : `${name}: crashed (exit code ${r.status})`);
    if ((crashed || timedOut) && r.stderr) console.log(r.stderr.trim().split(/\r?\n/).slice(0, 15).map((l) => `    ${l}`).join('\n'));
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

console.log(`\n${suites.length} suites · ${passed} passed · ${failed} failed`);
if (problems.length) console.log(`Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
process.exit(failed || problems.length ? 1 : 0);
