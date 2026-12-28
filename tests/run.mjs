/**
 * EZDraft test runner (no test framework).
 *
 * Every tests/*-test.ts suite is bundled with esbuild into a temporary folder of the operating
 * system (never into the project), then run in its own Node process – the suites call
 * process.exit and some share in-memory IndexedDB state, so they must not run in one process.
 * The suites print one line per check: "OK  <name>" or "FAIL <name>". The runner counts them,
 * prints a summary and exits with code 1 when anything failed or a suite could not run.
 * A line "NOTE …" is printed as it is and counts as nothing.
 * The temporary folder is removed at the end (also after an error).
 *
 *   npm test              type check of the tests (alongside the suites) + run all suites
 *   npm run test:run      run all suites
 *   npm run test:run -- story budget      only these suites: a name that is a whole suite's name
 *                                        (story-test.ts) picks just it, any other part of a name every suite
 *                                        whose file name contains it ("fire" = all firestore-* suites)
 *   node tests/run.mjs --typecheck [filters]   also run `tsc -p tests` alongside (what npm test does)
 *   node tests/run.mjs --shard 2/4 [filters]   only part 2 of 4 of the suites (tests/shard.mjs, #815): every suite is in
 *                                        exactly one part; prints the slowest suites and which part it was
 *
 * Speed (#363): all suites are bundled by one esbuild call (the shared modules are parsed once), and
 * the suites run in several processes at once – EZDRAFT_TEST_JOBS of them (default: half the logical
 * processors, at least 2 – the suites spend much of their time waiting for timers – and at most 4;
 * 1 = one after another; anything but a whole number from 1 is an error). Each suite still has its own
 * process, so nothing is shared between suites.
 * The longest suites start first (durations of earlier runs are kept in the system's temporary
 * folder, ezdraft-test-times.json – only the order depends on it, never a result).
 * EZDRAFT_TEST_TIMEOUT: seconds one suite (and the type check) may take before it counts as hung (default 300).
 * EZDRAFT_TEST_REPORT: file for the report of a part (JSON: part, parts and the suites that ran with their ms), which
 * `node tests/shard.mjs` checks once all parts are done.
 * A suite that printed its closing line has 10 s to exit; one that does not (or times out) is asked what keeps it
 * running (tests/held.mjs, loaded with --import: kinds of active resources such as "Timeout" or "MessagePort", or
 * "not responding" when its event loop is blocked) and stopped – the report names it at once.
 *
 * Suites named firestore-*-test.ts get tests/fakes/firebase.ts (in-memory Firestore) instead of
 * src/cloud/firebase.ts, so the real src/cloud/firestore.ts, account.ts, auth.ts and notifysync.ts run without the Firebase SDK.
 */
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { cost, parseShard, split, suiteSize } from './shard.mjs';

const started = Date.now();
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
let shard = null;
if (args.includes('--shard')) {
  const [, value] = args.splice(args.indexOf('--shard'), 2);
  shard = parseShard(value);
  if (!shard) {
    console.error(`--shard ${value ?? ''}: expected i/n, whole numbers with 1 ≤ i ≤ n.`);
    process.exit(1);
  }
}
const unknown = args.filter((a) => a.startsWith('-') && a !== '--typecheck');
if (unknown.length) {
  console.error(`Unknown option: ${unknown.join(', ')} (only --typecheck and one --shard i/n).`);
  process.exit(1);
}
const typecheck = args.includes('--typecheck');
const filters = args.filter((a) => !a.startsWith('-'));
const all = readdirSync(here).filter((f) => f.endsWith('-test.ts'));
// A whole suite's name picks just that suite ("store" is not also firestore-*); another part of a name every match.
const picked = (x) => (all.includes(`${x}-test.ts`) ? [`${x}-test.ts`] : all.filter((f) => f.includes(x)));
const selected = [...new Set(filters.length ? filters.flatMap(picked) : all)].sort();

if (!selected.length) {
  console.error(`No test suites found${filters.length ? ` for: ${filters.join(', ')}` : ''}.`);
  process.exit(1);
}
if (shard && shard.parts > selected.length) {
  console.error(`--shard ${shard.part}/${shard.parts}: only ${selected.length} suites to split.`);
  process.exit(1);
}
const sized = shard ? selected.map((name) => ({ name, size: suiteSize(join(here, name)) })) : [];
const suites = shard ? split(sized, shard.parts)[shard.part - 1] : selected;

/** A whole number from 1 from the environment; unset = the default, anything else stops the run. */
const positive = (name, fallback) => {
  const v = process.env[name];
  if (v === undefined || v === '') return fallback;
  if (/^\d+$/.test(v) && Number(v) > 0) return Number(v);
  console.error(`${name}=${v}: expected a whole number from 1.`);
  process.exit(1);
};
const JOBS = positive('EZDRAFT_TEST_JOBS', Math.min(4, Math.max(2, Math.floor(availableParallelism() / 2))));
const SUITE_TIMEOUT_MS = positive('EZDRAFT_TEST_TIMEOUT', 300) * 1000;

/** The type check of the tests (as `tsc -p tests` before), started at once so it runs alongside the suites. */
const tsc = typecheck
  ? new Promise((resolve) => {
      const bin = join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc');
      const p = spawn(process.execPath, [bin, '-p', here], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => {
        out += `\nTimed out after ${SUITE_TIMEOUT_MS / 1000} s.`;
        p.kill();
      }, SUITE_TIMEOUT_MS);
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', (e) => {
        clearTimeout(timer);
        resolve({ code: 1, out: String(e) });
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code, out });
      });
    })
  : null;

const faked = ['firestore.ts', 'account.ts', 'auth.ts', 'notifysync.ts'].map((f) => join(here, '..', 'src', 'cloud', f));
const fakeFirebase = {
  name: 'fake-firebase',
  setup(b) {
    b.onResolve({ filter: /^\.\/firebase$/ }, (a) =>
      faked.includes(a.importer) ? { path: join(here, 'fakes', 'firebase.ts') } : undefined,
    );
  },
};

/** Vite's `?url` / `?raw` imports (the dictionaries): only their path, nothing is read (#715). */
const assetPath = {
  name: 'asset-path',
  setup(b) {
    b.onResolve({ filter: /\?(url|raw)\b/ }, (a) => ({ path: a.path, namespace: 'asset-path' }));
    b.onLoad({ filter: /.*/, namespace: 'asset-path' }, (a) => ({ contents: `export default ${JSON.stringify(a.path)};` }));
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
  plugins: fake ? [assetPath, fakeFirebase] : [assetPath],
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

/** A suite that printed its closing line has this long to exit before the runner asks what keeps it running. */
const EXIT_GRACE_MS = 10_000;
/** How long the runner waits for that answer (a blocked event loop never gives one). */
const ASK_MS = 3_000;
const CLOSING = /^(ALL PASSED|\d+ FAILED)\s*$/m;
const held = pathToFileURL(join(here, 'held.mjs')).href;

/**
 * Runs one bundled suite in its own Node process; resolves with its output (never rejects). A suite that does
 * not end – no exit within EXIT_GRACE_MS of its closing line, or no end at all within the timeout – is asked
 * (tests/held.mjs) what keeps it running before it is stopped, so the report names it at once.
 */
function runSuite(suite) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(process.execPath, ['--import', held, bundleOf(suite)], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    p.stdout.setEncoding('utf8');
    p.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    let lastOutput = t0;
    let timedOut = false;
    let lingered = false;
    let keptBy = null;
    let silentMs = 0;
    let stopping = false;
    let grace;
    /** Asks what keeps the process running ('busy' when it does not answer), then stops it. */
    const stop = (mark) => {
      if (stopping) return;
      stopping = true;
      silentMs = Date.now() - lastOutput;
      clearTimeout(timer);
      clearTimeout(grace);
      new Promise((answer) => {
        p.on('message', (m) => Array.isArray(m?.held) && answer(m.held));
        setTimeout(() => answer('busy'), ASK_MS);
        try {
          p.send('ezdraft:held', (e) => e && answer('busy'));
        } catch {
          answer('busy');
        }
      }).then((h) => {
        keptBy = h;
        mark();
        p.kill();
      });
    };
    const timer = setTimeout(() => stop(() => (timedOut = true)), SUITE_TIMEOUT_MS);
    p.stdout.on('data', (d) => {
      const from = Math.max(0, stdout.length - 32);
      stdout += d;
      lastOutput = Date.now();
      if (grace === undefined && CLOSING.test(stdout.slice(from))) grace = setTimeout(() => stop(() => (lingered = true)), EXIT_GRACE_MS);
    });
    p.stderr.on('data', (d) => (stderr += d));
    p.on('error', () => undefined); // a failed start comes as 'error' below, a failed question is answered 'busy'
    const done = (status, error) => {
      clearTimeout(timer);
      clearTimeout(grace);
      resolve({ suite, status, error, timedOut, lingered, keptBy, silentMs, ms: Date.now() - t0, stdout, stderr });
    };
    p.once('error', (e) => done(null, e));
    p.on('close', (code) => done(code));
  });
}

/** What kept a suite's process running, as the runner was told (tests/held.mjs). */
const keptText = (r) =>
  r.keptBy === 'busy'
    ? 'not responding (its event loop is blocked: still computing, or stuck in exiting)'
    : r.keptBy?.length
      ? `kept running by: ${r.keptBy.join(', ')}`
      : 'nothing keeps it running';

// Earlier durations: only the order in which suites start (the longest first) depends on them.
const timesFile = join(tmpdir(), 'ezdraft-test-times.json');
let times = {};
try {
  const t = JSON.parse(readFileSync(timesFile, 'utf8'));
  if (t && typeof t === 'object' && !Array.isArray(t)) times = t;
} catch {
  /* first run: by file size */
}
const expected = new Map(sized.map((s) => [s.name, cost(s) * 1000]));
const estimate = (s) => (typeof times[s] === 'number' ? times[s] : (expected.get(s) ?? statSync(join(here, s)).size / 10));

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
  const mark = fail || crashed || r.timedOut || r.lingered ? '✗' : '✓';
  console.log(`${mark} ${name.padEnd(10)} ${String(ok).padStart(3)} OK${fail ? `, ${fail} FAIL` : ''}`);
  for (const l of lines) if (/^NOTE\s/.test(l)) console.log(`    ${l}`);

  if (fail) {
    // The failed checks with their "got / exp" detail lines.
    lines.forEach((l, i) => {
      if (!/^FAIL\s/.test(l)) return;
      console.log(`    ${l}`);
      for (let j = i + 1; j < lines.length && /^\s{2,}/.test(lines[j]); j++) console.log(`    ${lines[j]}`);
    });
  }
  if (r.timedOut) problems.push(`${name}: timed out after ${SUITE_TIMEOUT_MS / 1000} s – ${keptText(r)}; last output ${Math.round(r.silentMs / 1000)} s before`);
  else if (r.lingered) problems.push(`${name}: printed its closing line but did not exit within ${EXIT_GRACE_MS / 1000} s – ${keptText(r)}`);
  else if (r.error) problems.push(`${name}: could not be started (${r.error instanceof Error ? r.error.message : String(r.error)})`);
  else if (crashed) problems.push(r.status === 0 ? `${name}: stopped before its end (no closing line)` : `${name}: crashed (exit code ${r.status})`);
  if ((crashed || r.timedOut || r.lingered) && r.stderr) console.log(r.stderr.trim().split(/\r?\n/).slice(0, 15).map((l) => `    ${l}`).join('\n'));
}

try {
  const fake = suites.filter((s) => s.startsWith('firestore-'));
  const errors = new Map([...(await bundle(suites.filter((s) => !s.startsWith('firestore-')), false)), ...(await bundle(fake, true))]);
  const built = Date.now();

  const pool = suites.filter((s) => !errors.has(s)).sort((a, b) => estimate(b) - estimate(a));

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
  flush();

  try {
    writeFileSync(timesFile, JSON.stringify(times));
  } catch {
    /* only the order of the next run */
  }
  const sec = (ms) => `${(ms / 1000).toFixed(0)} s`;
  console.log(`\n${JOBS} at once · bundled in ${sec(built - started)} · ${sec(Date.now() - started)} in all`);
  if (shard) {
    const ran = Object.fromEntries([...results].map(([s, x]) => [s, x.ms ?? 0]));
    const slowest = Object.entries(ran).sort((a, b) => b[1] - a[1]).slice(0, 15);
    console.log(`Slowest: ${slowest.map(([s, ms]) => `${s.replace(/-test\.ts$/, '')} ${sec(ms)}`).join(' · ')}`);
    const file = process.env.EZDRAFT_TEST_REPORT;
    if (file) writeFileSync(file, JSON.stringify({ ...shard, ms: Date.now() - started, suites: ran }));
  }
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

if (shard) console.log(`\nPart ${shard.part}/${shard.parts}: ${suites.length} of ${selected.length} suites`);
console.log(`\n${suites.length} suites · ${passed} passed · ${failed} failed`);
if (problems.length) console.log(`Problems:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
process.exit(failed || problems.length ? 1 : 0);
