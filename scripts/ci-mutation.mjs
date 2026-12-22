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
 * INVALID = the Rust tests fail even without the mutation, so the mutation says nothing.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, normalize, sep } from 'node:path';

const MAX = 40;
const out = 'out';
mkdirSync(out, { recursive: true });
const save = (name, data) => writeFileSync(join(out, name), JSON.stringify(data, null, 2));
const isRust = (m) => m.file.startsWith('src-tauri/');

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
  return list.map((m, i) => {
    const id = typeof m?.id === 'string' && /^[\w.-]{1,60}$/.test(m.id) && !ids.has(m.id) ? m.id : `#${i + 1}`;
    ids.add(id);
    const bad = (why) => ({ id, file: String(m?.file ?? ''), invalid: why });
    if (typeof m?.file !== 'string' || typeof m.old !== 'string' || typeof m.new !== 'string') return bad('file, old and new must be strings');
    if (id !== m.id) return bad('id missing, duplicate or not [A-Za-z0-9_.-]{1,60}');
    const file = normalize(m.file).split(sep).join('/');
    if (file.startsWith('..') || file.startsWith('/') || /^[a-z]:/i.test(file) || file.startsWith('.git/') || file.startsWith('.github/')) return bad('file outside the source tree');
    if (!existsSync(file)) return bad('file not found');
    const suites = Array.isArray(m.suites) ? m.suites : [];
    if (!suites.every((s) => typeof s === 'string' && /^[\w-]+$/.test(s))) return bad('suites must be names like "store"');
    const mut = { id, file, old: m.old, new: m.new, suites };
    if (!isRust(mut) && !suites.length) return bad('a web mutation needs its suites');
    const count = readFileSync(file, 'utf8').split(m.old).length - 1;
    if (count !== 1) return bad(`old found ${count}× (must be exactly once)`);
    if (m.old === m.new) return bad('old and new are the same');
    return mut;
  });
}

/** Applies a mutation, runs the command, restores the file. */
function attempt(m, cmd, args) {
  const original = readFileSync(m.file, 'utf8');
  writeFileSync(m.file, original.replace(m.old, () => m.new));
  try {
    const started = Date.now();
    const r = spawnSync(cmd, args, { encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
    const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
    process.stdout.write(text);
    const fails = text
      .split('\n')
      .filter((l) => /FAIL |^error(\[E\d+\])?:|test .* \.\.\. FAILED|panicked/.test(l))
      .map((l) => l.trim())
      .slice(0, 5);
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
  save('result-plan.json', all.filter((m) => m.invalid).map((m) => ({ id: m.id, file: m.file, result: 'BAD PATTERN', fails: [m.invalid] })));
  const suites = [...new Set(web.flatMap((m) => m.suites))].join(' ');
  console.log(`web=${JSON.stringify(web.map((m) => m.id))}`);
  console.log(`rust=${rust.length ? 'true' : 'false'}`);
  console.log(`suites=${suites}`);
  console.log(`total=${all.length}`);
} else if (cmd === 'run') {
  const m = load().find((x) => x.id === arg && !x.invalid && !isRust(x));
  if (!m) throw new Error(`no valid web mutation ${arg}`);
  save(`result-${m.id}.json`, [attempt(m, process.execPath, ['tests/run.mjs', ...m.suites])]);
} else if (cmd === 'rust') {
  const list = load().filter((m) => !m.invalid && isRust(m));
  const cargo = ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--locked'];
  // Baseline first: without it a failing test would count every mutation as killed.
  const base = spawnSync('cargo', cargo, { stdio: 'inherit', shell: process.platform === 'win32' });
  save(
    'result-rust.json',
    base.status === 0 ? list.map((m) => attempt(m, 'cargo', cargo)) : list.map((m) => ({ id: m.id, file: m.file, result: 'INVALID', fails: ['Rust tests fail without the mutation'] })),
  );
} else if (cmd === 'summary') {
  const rows = readdirSync(arg)
    .filter((f) => /^result-.*\.json$/.test(f))
    .flatMap((f) => JSON.parse(readFileSync(join(arg, f), 'utf8')));
  const count = (r) => rows.filter((x) => x.result === r).length;
  const totals = { KILLED: count('KILLED'), SURVIVED: count('SURVIVED'), 'BAD PATTERN': count('BAD PATTERN'), INVALID: count('INVALID') };
  // A job that did not finish (cancelled, timed out, npm ci failed) leaves no result: the run must not look complete.
  const missing = Number(process.env.TOTAL) - rows.length;
  save('summary.json', { totals, mutations: rows });
  const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').slice(0, 200);
  const md = [
    `### Mutace: ${totals.KILLED} zabito, ${totals.SURVIVED} přežilo, ${totals['BAD PATTERN']} chybný vzor, ${totals.INVALID} neplatných` +
      (missing ? `, **${missing} bez výsledku**` : ''),
    '',
    '| id | výsledek | soubor | sady | s | první chyby |',
    '|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${cell(r.id)} | ${r.result} | ${cell(r.file)} | ${cell((r.suites ?? []).join(' '))} | ${r.seconds ?? ''} | ${cell((r.fails ?? []).join(' · '))} |`),
  ].join('\n');
  writeFileSync(join(out, 'summary.md'), md + '\n');
  console.log(md);
  if (missing) {
    console.error(`::error::${missing} mutací nemá výsledek (job nedoběhl) – sada není úplná.`);
    process.exit(1);
  }
} else {
  console.error('usage: node scripts/ci-mutation.mjs plan | run <id> | rust | summary <dir>');
  process.exit(2);
}
