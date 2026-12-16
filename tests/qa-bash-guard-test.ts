// The qa-testing Bash guard (.claude/hooks/qa-bash-guard.mjs, issue #85): what it lets through and what
// it blocks – chaining, pipes into a shell, reading .env files, git writing or reading outside the tree,
// running in the background; the settings fallback guards only the qa-testing agent.
import './offline-setup';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const HOOK = join(ROOT, '.claude', 'hooks', 'qa-bash-guard.mjs');
const run = (input: string, args: string[] = []) => spawnSync(process.execPath, [HOOK, ...args], { input, encoding: 'utf8', timeout: 20_000 }).status;
const cmd = (command: string, extra: Record<string, unknown> = {}) => run(JSON.stringify({ tool_input: { command, ...extra } }));

const allowed = [
  'npm test',
  'npm run build',
  'npx tsc -p tests --noEmit',
  'node tests/run.mjs workspaces',
  'npm test 2>&1 | tail -20',
  'npm test | tail -n 5',
  'npm test | grep -E "fail|error"',
  "npm test 2>&1 | grep -c 'FAIL'",
  'git status',
  'git log --oneline -5',
  'git diff main..HEAD -- src tests',
  'git show HEAD~1:src/types.ts',
  'git log -3 --format=%H%x20%s',
  'npx tsc --noEmit -p tests',
  'npm test 2>&1 | grep -A3 -B 2 FAIL',
  'npm test | tail -n +20',
  'git grep -n cssZoomOf src',
  'git log --oneline -- src/styles/narrow.css docs/rozhodnutí.md',
  // A path-like pattern is only text to look for (#38): grep reads the pipe.
  'git diff main...HEAD --stat | grep -A 1 node_modules/',
  'npm test | grep tests/hub-dom',
  'npm test | grep /hub-dom',
];
eq('allowed commands', allowed.map((c) => [c, cmd(c)]), allowed.map((c) => [c, 0]));

const blocked = [
  'npm test && git status',
  'npm test; git push',
  'npm test\ngit push',
  'npm test || true',
  'git log $(id)',
  'git log `id`',
  'git log -1 --format=x|sh',
  'npm test | tail -1 |sh',
  'npm test | head -0 |xargs rm -rf src',
  'npm test | grep "" .env.local',
  'npm test | grep -r x src',
  'git diff --no-index /dev/null .env.local',
  'git diff --no-index a b',
  'git show HEAD:.env.local',
  'git log -p -- .env.example',
  'git show HEAD:../outside.txt',
  'git log -1 --format=$HOME',
  'git diff --output=x',
  'git diff --ext-diff',
  'git grep -Ocat x',
  'git grep --open-files-in-pager=sh x',
  'git grep -n x -- ../outside',
  'npm test | grep -A3 x src',
  'npm test | grep x /etc/passwd',
  'npm test | grep /x src/hub.ts',
  'npm test | grep -f /etc/passwd',
  'npm test | grep -e /x /etc/passwd',
  'git grep -nOecho x src',
  'git grep -nOrm x',
  'git grep --untracked --no-exclude-standard -n x',
  'git grep --unt x',
  'git grep -f/etc/passwd src',
  'git grep -nf~/x src',
  'git grep --file=x src',
  'npm test | grep -re=',
  'git status | grep -rlecssZoomOf',
  'npm test | grep "-rex"',
  'npm test | grep "a',
  'npm test |',
  'npm test > out.txt',
  'rm -rf src',
  'npm install x',
  'git push',
];
eq('blocked commands', blocked.map((c) => [c, cmd(c)]), blocked.map((c) => [c, 2]));

eq('in the background: blocked, even an allowed command', [cmd('npm test', { run_in_background: true }), cmd('npm test', { run_in_background: false })], [2, 0]);
eq('unreadable input is blocked', [run('not json'), run('{}'), run(JSON.stringify({ tool_input: { command: '' } }))], [2, 2, 2]);

const as = (agent_type: string | undefined, command: string) => run(JSON.stringify({ agent_type, tool_input: { command } }), ['--from-settings']);
eq(
  'settings fallback: guards the qa-testing agent only',
  [as('qa-testing', 'npm test && x'), as('qa-testing', 'npm test'), as('security', 'rm x'), as(undefined, 'git commit -m x')],
  [2, 0, 0, 0],
);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
