/**
 * G4 mutations on GitHub Actions (D-188), used by .github/workflows/mutate.yml.
 * The mutations come only as data (the workflow input, env MUTATIONS) – never as a commit:
 *   [{ "id": "guard-1", "file": "src/x.ts", "old": "unique text", "new": "replacement", "suites": ["store"] }]
 * A file under src-tauri/ is a Rust mutation (cargo test of the app's library; "suites" not needed).
 *
 *   node scripts/ci-mutation.mjs plan          validate; print matrix outputs for $GITHUB_OUTPUT, write out/result-plan.json
 *   node scripts/ci-mutation.mjs run <id>      apply one web mutation to this checkout, run its suites, write out/result-<id>.json
 *   node scripts/ci-mutation.mjs rust          every Rust mutation one after another (restored after each), out/result-rust.json
 *   node scripts/ci-mutation.mjs summary <dir> merge result-*.json from <dir> into out/summary.json and a Markdown table
 *
 * KILLED = a test failed (it caught the mutation); SURVIVED = all passed (a gap or an equivalent mutation);
 * BAD PATTERN = the text to replace is missing or not unique, or the entry is malformed (it never ran);
 * INVALID = the tests fail even without the mutation, or with it did not finish or could not be built: no test
 * said anything about it.
 * Line ends don't matter: `old` of more lines is found in a checkout with LF or CRLF (Windows), `new` gets the file's.
 * The run is green only when every mutation is KILLED or SURVIVED: BAD PATTERN, INVALID or no result makes it fail (#658).
 * summary: env TOTAL = number of mutations, BASELINE = result of the job with the web suites without a mutation.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

const MAX = 40;
const out = 'out';
mkdirSync(out, { recursive: true });
const save = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 2));
const isRust = (m) => m.file.startsWith('src-tauri/');

/** Where `old` is in the text, whatever line ends either of them has. */
function found(text, old) {
  const lines = old.split(/\r?\n/).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return old ? [...text.matchAll(new RegExp(lines.join('\\r?\\n'), 'g'))] : [];
}

/** `old` (there exactly once) replaced; the new lines end as those of the file. */
function mutated(text, m) {
  const [at] = found(text, m.old);
  const eol = /\r?\n/.exec(at[0])?.[0] ?? /\r?\n/.exec(text)?.[0] ?? '\n';
  return text.slice(0, at.index) + m.new.replace(/\r?\n/g, eol) + text.slice(at.index + at[0].length);
}

const badResult = (m) => ({ id: m.id, file: m.file, result: 'BAD PATTERN', fails: [m.invalid] });

/** The mutations from the input, each checked; malformed ones get a reason instead of running. */
function load() {
  let list;
  try {
    list = JSON.parse(process.env.MUTATIONS ?? '');
  } catch (e) {
    throw new Error(`MUTATIONS is not JSON: ${e.message}`);
  }
  if (!Array.isArray(list) || !list.length) throw new Error('MUTATIONS must be a non-empty array');
  if (list.length > MAX) throw new Error(`at most ${MAX} mutations per run`);
  const ids = new Set();
  const known = existsSync('tests') ? readdirSync('tests').filter((f) => f.endsWith('-test.ts')) : [];
  return list.map((m, i) => {
    // „plan“ and „rust“ are names of the results of those jobs.
    const id = typeof m?.id === 'string' && /^[\w.-]{1,60}$/.test(m.id) && !['plan', 'rust'].includes(m.id) && !ids.has(m.id) ? m.id : `#${i + 1}`;
    ids.add(id);
    const bad = (why) => ({ id, file: String(m?.file ?? ''), invalid: why });
    if (typeof m?.file !== 'string' || typeof m.old !== 'string' || typeof m.new !== 'string') return bad('file, old and new must be strings');
    if (id !== m.id) return bad('id missing, duplicate, plan, rust or not [A-Za-z0-9_.-]{1,60}');
    const file = normalize(m.file).split(sep).join('/');
    if (file.startsWith('..') || file.startsWith('/') || /^[a-z]:/i.test(file) || file.startsWith('.git/') || file.startsWith('.github/')) return bad('file outside the source tree');
    if (!existsSync(file)) return bad('file not found');
    const suites = Array.isArray(m.suites) ? m.suites : [];
    if (!suites.every((s) => typeof s === 'string' && /^[\w-]+$/.test(s))) return bad('suites must be names like "store"');
    // tests/run.mjs leaves a name it doesn't know out: the baseline would pass and the mutation look killed (#658).
    const unknown = isRust({ file }) ? [] : suites.filter((s) => !known.some((f) => f.includes(s)));
    if (unknown.length) return bad(`no such suite: ${unknown.join(', ')}`);
    const mut = { id, file, old: m.old, new: m.new, suites };
    if (!isRust(mut) && !suites.length) return bad('a web mutation needs its suites');
    const count = found(readFileSync(file, 'utf8'), m.old).length;
    if (count !== 1) return bad(`old found ${count}× (must be exactly once)`);
    if (m.old.replace(/\r\n/g, '\n') === m.new.replace(/\r\n/g, '\n')) return bad('old and new are the same');
    return mut;
  });
}

/** Applies a mutation, runs the command, restores the file. */
function attempt(m, cmd, args) {
  const original = readFileSync(m.file, 'utf8');
  writeFileSync(m.file, mutated(original, m));
  try {
    const started = Date.now();
    const r = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32' && cmd === 'cargo', maxBuffer: 64 * 1024 * 1024 });
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    process.stdout.write(text);
    const fails = text
      .split('\n')
      .filter((l) => /FAIL |^error(\[E\d+\])?:|test .* \.\.\. FAILED|panicked/.test(l))
      .map((l) => l.trim())
      .slice(0, 5);
    // Not even started, or stopped from outside: no test said anything.
    const invalid = (why) => ({ id: m.id, file: m.file, suites: m.suites, result: 'INVALID', fails: [why, ...fails].slice(0, 5) });
    if (r.status === null) return invalid(`the tests did not finish (${r.error?.message ?? r.signal})`);
    // The mutated code can't be built: no test ran (another suite that ran and printed a FAIL did catch it). Cargo says
    // „test failed“ whenever the tests ran – not for code, a permission or a manifest it refused.
    const unbuilt = isRust(m) ? !/^error: test failed/m.test(text) : /: could not be built\s*$/m.test(text) && !/^FAIL /m.test(text.replace(/^\s+/gm, ''));
    if (r.status !== 0 && unbuilt) return invalid('the mutated code could not be built');
    return { id: m.id, file: m.file, suites: m.suites, result: r.status === 0 ? 'SURVIVED' : 'KILLED', seconds: Math.round((Date.now() - started) / 1000), fails };
  } finally {
    writeFileSync(m.file, original);
  }
}

const [cmd, arg] = process.argv.slice(2);
if (cmd === 'plan') {
  const all = load();
  const web = all.filter((m) => !m.invalid && !isRust(m));
  const rust = all.filter((m) => !m.invalid && isRust(m));
  save('result-plan.json', all.filter((m) => m.invalid).map(badResult));
  const suites = [...new Set(web.flatMap((m) => m.suites))].join(' ');
  console.log(`web=${JSON.stringify(web.map((m) => m.id))}`);
  console.log(`rust=${rust.length ? 'true' : 'false'}`);
  console.log(`suites=${suites}`);
  console.log(`total=${all.length}`);
} else if (cmd === 'run') {
  const m = load().find((x) => x.id === arg && !isRust(x));
  if (!m) throw new Error(`no web mutation ${arg}`);
  save(`result-${m.id}.json`, [m.invalid ? badResult(m) : attempt(m, process.execPath, ['tests/run.mjs', ...m.suites])]);
} else if (cmd === 'rust') {
  // One not found in this checkout is said too, never left out (the plan ran on another system).
  const list = load().filter(isRust);
  const cargo = ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--locked'];
  // Baseline first: without it a failing test would count every mutation as killed.
  const base = spawnSync('cargo', cargo, { stdio: 'inherit', shell: process.platform === 'win32' });
  save(
    'result-rust.json',
    list.map((m) =>
      m.invalid ? badResult(m) : base.status === 0 ? attempt(m, 'cargo', cargo) : { id: m.id, file: m.file, result: 'INVALID', baseline: 'failure', fails: ['Rust tests fail without the mutation'] },
    ),
  );
} else if (cmd === 'summary') {
  const all = readdirSync(arg)
    .filter((f) => /^result-.*\.json$/.test(f))
    .flatMap((f) => JSON.parse(readFileSync(join(arg, f), 'utf8')));
  // One row each: a bad pattern may be told by the plan and by the job.
  const found = [...new Map(all.map((r) => [r.id, r])).values()];
  // Web suites that don't pass without a mutation: „killed“ (or survived) means nothing (#658).
  const baseline = process.env.BASELINE || 'skipped';
  const ran = (r) => !isRust(r) && (r.result === 'KILLED' || r.result === 'SURVIVED');
  const webInvalid = !['success', 'skipped'].includes(baseline) || (baseline !== 'success' && found.some(ran));
  const rows = found.map((r) => (webInvalid && ran(r) ? { ...r, result: 'INVALID', fails: [baseline === 'failure' ? 'the suites fail without the mutation' : `the suites without the mutation: ${baseline}`] } : r));
  const count = (r) => rows.filter((x) => x.result === r).length;
  const totals = { KILLED: count('KILLED'), SURVIVED: count('SURVIVED'), 'BAD PATTERN': count('BAD PATTERN'), INVALID: count('INVALID') };
  // A job that did not finish (cancelled, timed out, npm ci failed) leaves no result: the run must not look complete.
  const missing = Number(process.env.TOTAL) - rows.length;
  const total = Number(process.env.TOTAL);
  // The first line: nothing is valid, or not everything has been evaluated.
  const baseFailed = webInvalid || rows.some((r) => r.baseline);
  const open = totals.INVALID + totals['BAD PATTERN'];
  const complete = !baseFailed && total > 0 && missing === 0 && !open;
  const verdict = baseFailed ? 'Výsledek neplatí: testy neprošly (nebo nedoběhly) ani bez mutace' : complete ? '' : 'Výsledek není úplný: některé mutace nejsou vyhodnocené';
  save('summary.json', { valid: complete, totals, mutations: rows });
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 200);
  const md = [
    ...(verdict ? [`### ❌ ${verdict}`, ''] : []),
    `### Mutace: ${totals.KILLED} zabito, ${totals.SURVIVED} přežilo, ${totals['BAD PATTERN']} chybný vzor, ${totals.INVALID} neplatných` +
      (missing ? `, **${missing} bez výsledku**` : ''),
    '',
    '| id | výsledek | soubor | sady | s | první chyby |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${cell(r.id)} | ${r.result} | ${cell(r.file)} | ${cell((r.suites ?? []).join(' '))} | ${r.seconds ?? ''} | ${cell((r.fails ?? []).join(' · '))} |`),
  ].join('\n');
  writeFileSync(join(out, 'summary.md'), md + '\n');
  console.log(md);
  if (!complete) {
    console.error(`::error::${verdict}${totals.INVALID ? ` – ${rows.filter((r) => r.result === 'INVALID').map((r) => r.id).join(', ')}` : ''}.`);
    process.exitCode = 1;
  }
  if (missing) console.error(`::error::${missing} mutací nemá výsledek (job nedoběhl) – sada není úplná.`);
  const bad = rows.filter((r) => r.result === 'BAD PATTERN');
  if (bad.length) console.error(`::error::${bad.length} mutací neběželo (chybný vzor): ${bad.map((r) => `${r.id} – ${cell(r.fails?.[0])}`).join('; ')}`);
} else {
  console.error('usage: node scripts/ci-mutation.mjs plan | run <id> | rust | summary <dir>');
  process.exit(2);
}
