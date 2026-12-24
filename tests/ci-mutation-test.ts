// G4 mutations on GitHub (scripts/ci-mutation.mjs, D-188): a pattern of more lines is found whatever line ends the
// checkout has (the Rust job runs on Windows), one that never ran makes the run fail. In a temporary folder, with a
// stand-in for cargo.
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { ROOT } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const dir = mkdtempSync(join(tmpdir(), 'ezdraft-mutation-'));
try {
  const file = 'src-tauri/src/a.rs';
  const at = join(dir, file);
  mkdirSync(join(dir, 'src-tauri/src'), { recursive: true });
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'results'));
  // „cargo“ keeps what it was given each time; its tests fail once the guard is gone.
  writeFileSync(
    join(dir, 'bin/cargo.cjs'),
    `const fs = require('fs'); const s = fs.readFileSync('${file}', 'utf8'); fs.appendFileSync('seen.txt', JSON.stringify(s) + '\\n'); if (s.includes('guard')) process.exit(0); console.error('error: test failed, to rerun pass \`--lib\`'); process.exit(1);`,
  );
  writeFileSync(join(dir, 'bin/cargo'), `#!/bin/sh\nexec node "${join(dir, 'bin/cargo.cjs')}"\n`);
  chmodSync(join(dir, 'bin/cargo'), 0o755);
  writeFileSync(join(dir, 'bin/cargo.cmd'), `@node "${join(dir, 'bin/cargo.cjs')}"\r\n`);
  const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  const run = (args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, [join(ROOT, 'scripts/ci-mutation.mjs'), ...args], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, [pathKey]: `${join(dir, 'bin')}${delimiter}${process.env[pathKey] ?? ''}`, ...env },
    });
  const read = (name: string) => JSON.parse(readFileSync(join(dir, 'out', name), 'utf8')) as { id: string; result: string; fails: string[] }[];
  const brief = (rows: { id: string; result: string }[]) => rows.map((r) => `${r.id} ${r.result}`);

  const source = 'fn a() {\n    guard();\n    b($1); // c\n}\n';
  const list = [
    { id: 'more-lines', file, old: '    guard();\n    b($1);', new: '    b($1);\n    d("$&");' },
    { id: 'whole-line', file, old: '    guard();\n', new: '' },
    { id: 'harmless', file, old: '// c\n}\n', new: '}\n' },
    { id: 'crlf-pattern', file, old: 'guard();\r\n', new: 'x();\r\n' },
  ];
  const MUTATIONS = JSON.stringify(list);
  for (const [name, eol] of [
    ['LF', '\n'],
    ['CRLF', '\r\n'],
  ]) {
    const text = source.replace(/\n/g, eol);
    writeFileSync(at, text);
    rmSync(join(dir, 'seen.txt'), { force: true });
    const r = run(['rust'], { MUTATIONS });
    eq(`${name}: every pattern found and run`, [r.status, brief(read('result-rust.json'))], [0, ['more-lines KILLED', 'whole-line KILLED', 'harmless SURVIVED', 'crlf-pattern KILLED']]);
    const seen = readFileSync(join(dir, 'seen.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string);
    const want = [source, 'fn a() {\n    b($1);\n    d("$&"); // c\n}\n', 'fn a() {\n    b($1); // c\n}\n', 'fn a() {\n    guard();\n    b($1); }\n', 'fn a() {\n    x();\n    b($1); // c\n}\n'];
    eq(`${name}: the file mutated in its own line ends`, seen, want.map((s) => s.replace(/\n/g, eol)));
    eq(`${name}: … and as it was after it`, readFileSync(at, 'utf8'), text);
  }

  // Never run: said as a bad pattern by the job too, and the run fails.
  const some = [
    { id: 'gone', file, old: 'not there\n', new: '' },
    { id: 'twice', file, old: '\n', new: '' },
    { id: 'empty', file, old: '', new: 'x' },
    { id: 'same', file, old: 'guard();\r\n', new: 'guard();\n' },
    { id: 'good', file, old: 'guard();\n', new: 'x();\n' },
  ];
  const env = { MUTATIONS: JSON.stringify(some) };
  const plan = run(['plan'], env);
  eq('the plan names those that can’t run', [plan.status, brief(read('result-plan.json')), plan.stdout.includes('rust=true')], [0, ['gone BAD PATTERN', 'twice BAD PATTERN', 'empty BAD PATTERN', 'same BAD PATTERN'], true]);
  run(['rust'], env);
  eq('… and so does the job', brief(read('result-rust.json')), ['gone BAD PATTERN', 'twice BAD PATTERN', 'empty BAD PATTERN', 'same BAD PATTERN', 'good KILLED']);
  for (const f of ['result-plan.json', 'result-rust.json']) writeFileSync(join(dir, 'results', f), readFileSync(join(dir, 'out', f)));
  const sum = run(['summary', 'results'], { TOTAL: '5' });
  eq('the run fails and names them, each once, none „without a result“', [sum.status, /::error::4 mutací neběželo \(chybný vzor\): gone – old found 0×.*; twice – /.test(sum.stderr), sum.stdout.includes('bez výsledku'), /1 zabito, 0 přežilo, 4 chybný vzor/.test(sum.stdout)], [1, true, false, true]);
  eq('a job that didn’t finish: fails as before', [run(['summary', 'results'], { TOTAL: '6' }).stderr.includes('::error::1 mutací nemá výsledek')], [true]);
  // Tests that fail without the mutation (#658): red, and the first line says so.
  const summary = (rows: { id: string; file: string; result: string }[], env: Record<string, string>) => {
    rmSync(join(dir, 'results'), { recursive: true });
    mkdirSync(join(dir, 'results'));
    writeFileSync(join(dir, 'results/result-x.json'), JSON.stringify(rows.map((r) => ({ ...r, fails: [] }))));
    const r = run(['summary', 'results'], { TOTAL: String(rows.length), ...env });
    const json = JSON.parse(readFileSync(join(dir, 'out/summary.json'), 'utf8')) as { valid: boolean; mutations: { id: string; result: string }[] };
    return [r.status, /^### ❌ Výsledek (neplatí|není úplný)/.exec(r.stdout)?.[1] ?? '', /::error::Výsledek (neplatí|není úplný)/.exec(r.stderr)?.[1] ?? '', json.valid, brief(json.mutations)];
  };
  writeFileSync(at, 'fn a() {}\n');
  run(['rust'], { MUTATIONS: JSON.stringify([{ id: 'r', file, old: 'a()', new: 'b()' }]) });
  eq('Rust tests failing without the mutation: INVALID', brief(read('result-rust.json')), ['r INVALID']);
  const NO = 'neplatí';
  const PART = 'není úplný';
  const rs = (result: string, baseline?: string) => ({ id: 'r', file, result, baseline });
  const ts = (result: string) => ({ id: 'w', file: 'src/a.ts', result });
  eq('… the run fails, the first line says it isn’t valid', summary([rs('INVALID', 'failure')], { BASELINE: 'skipped' }), [1, NO, NO, false, ['r INVALID']]);
  eq('web suites failing without a mutation: the same, a Rust result stays', summary([ts('KILLED'), rs('KILLED')], { BASELINE: 'failure' }), [1, NO, NO, false, ['w INVALID', 'r KILLED']]);
  eq('… not finished, or not known', ['cancelled', 'skipped', ''].map((BASELINE) => summary([ts('SURVIVED')], { BASELINE })), Array(3).fill([1, NO, NO, false, ['w INVALID']]));
  eq('… also when no web mutation has a result', ['failure', 'cancelled'].map((BASELINE) => summary([], { BASELINE, TOTAL: '1' }).slice(0, 4)), Array(2).fill([1, NO, NO, false]));
  eq('one mutation without a result, the others fine: not complete', summary([rs('KILLED')], { TOTAL: '2' }).slice(0, 4), [1, PART, PART, false]);
  eq('one mutation not evaluated: the others are valid, the run is not complete', [summary([ts('INVALID'), rs('KILLED')], { BASELINE: 'success' }), summary([ts('BAD PATTERN')], { BASELINE: 'skipped' })], [[1, PART, PART, false, ['w INVALID', 'r KILLED']], [1, PART, PART, false, ['w BAD PATTERN']]]);
  eq('a bad pattern stays one', summary([ts('BAD PATTERN')], { BASELINE: 'failure' })[4], ['w BAD PATTERN']);
  eq('all evaluated: green, valid', [summary([ts('SURVIVED'), rs('KILLED')], { BASELINE: 'success' }), summary([rs('SURVIVED')], { BASELINE: 'skipped' })], [[0, '', '', true, ['w SURVIVED', 'r KILLED']], [0, '', '', true, ['r SURVIVED']]]);
  eq('the number of mutations unknown: fails', [summary([rs('KILLED')], { TOTAL: 'x' })[0], summary([], { TOTAL: '' })[0]], [1, 1]);
  // No test said anything: the mutated code can't be built, or the tests were stopped.
  mkdirSync(join(dir, 'src'));
  mkdirSync(join(dir, 'tests'));
  writeFileSync(join(dir, 'src/a.ts'), 'one\n');
  writeFileSync(join(dir, 'tests/store-test.ts'), '');
  writeFileSync(join(dir, 'tests/run.mjs'), `import { readFileSync } from 'node:fs'; const s = readFileSync('src/a.ts', 'utf8'); if (s.includes('unbuilt')) console.log('  store: could not be built'); if (s.includes('fails')) console.log('    FAIL x'); if (s.includes('stop')) process.kill(process.pid, 'SIGKILL'); process.exit(s.includes('one') ? 0 : 1);`);
  const webRun = (to: string, over: Record<string, unknown> = {}) => {
    const m = { id: 'w', file: 'src/a.ts', old: 'one', new: to, suites: ['store'], ...over };
    const env = { MUTATIONS: JSON.stringify([m]) };
    run(['plan'], env);
    const planned = brief(read('result-plan.json'));
    if (planned.length) return planned;
    run(['run', 'w'], env);
    return brief(read('result-w.json'));
  };
  eq('web: survived, killed, can’t be built, can’t be built in one suite and caught by another', ['one!', 'two', 'unbuilt', 'unbuilt fails'].map((to) => webRun(to)), [['w SURVIVED'], ['w KILLED'], ['w INVALID'], ['w KILLED']]);
  // On Windows the shell in between turns the signal into an exit code.
  if (process.platform !== 'win32') eq('web: stopped from outside', webRun('stop'), ['w INVALID']);
  eq('a suite that doesn’t exist, also beside one that does: never run', [webRun('two', { suites: ['stroe'] }), webRun('two', { suites: ['store', 'stroe'] })], [['w BAD PATTERN'], ['w BAD PATTERN']]);
  eq('ids of the jobs’ own results', [webRun('two', { id: 'plan' }), webRun('two', { id: 'rust' })], [['#1 BAD PATTERN'], ['#1 BAD PATTERN']]);
  for (const why of ['could not compile `x` (lib test) due to 1 previous error', 'failed to run custom build command for `x`']) {
    writeFileSync(join(dir, 'bin/cargo.cjs'), `const s = require('fs').readFileSync('${file}', 'utf8'); if (s.includes('a()')) process.exit(0); console.error(${JSON.stringify(`error: ${why}`)}); process.exit(101);`);
    run(['rust'], { MUTATIONS: JSON.stringify([{ id: 'r', file, old: 'a()', new: 'b(' }]) });
    eq(`Rust: ${why.split(' `')[0]}`, brief(read('result-rust.json')), ['r INVALID']);
  }
  // A web mutation not found in its job (another checkout than the plan's).
  const web = run(['run', 'w'], { MUTATIONS: JSON.stringify([{ id: 'w', file, old: 'nic', new: '', suites: ['store'] }].map((m) => ({ ...m, file: 'src/a.ts' }))) });
  eq('a web job too', [web.status, existsSync(join(dir, 'out/result-w.json')) && brief(read('result-w.json'))], [0, ['w BAD PATTERN']]);
  // All fine: green.
  rmSync(join(dir, 'results'), { recursive: true });
  mkdirSync(join(dir, 'results'));
  writeFileSync(join(dir, 'results/result-rust.json'), JSON.stringify([{ id: 'good', file, result: 'KILLED', fails: [] }]));
  eq('all run: green', run(['summary', 'results'], { TOTAL: '1' }).status, 0);
} finally {
  rmSync(dir, { recursive: true, force: true });
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
