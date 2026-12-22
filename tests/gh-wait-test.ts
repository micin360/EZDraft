// Waiting for GitHub runs without wasting the shared API budget (scripts/gh-wait.mjs, D-188) and the guard
// against `gh run watch` (.claude/hooks/gh-watch-guard.mjs). No network: answers are given as text.
import './offline-setup';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { KINDS, MIN_EVERY, nextStep, parseResponse, repoFromRemote, runId } from '../scripts/gh-wait.mjs';
import { ROOT } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const NOW = 1_800_000_000_000; // ms
const answer = (status: number, headers: Record<string, string | number>, body = '') =>
  `HTTP/2.0 ${status} X\r\n${Object.entries(headers)
    .map(([k, v]) => `${k}: ${v}\r\n`)
    .join('')}\r\n${body}`;
const step = (text: string, ctx: { every?: number; trouble?: number } = {}) => nextStep(parseResponse(text), { now: NOW, every: 45, ...ctx });
const running = JSON.stringify({ status: 'in_progress', conclusion: null });
const done = JSON.stringify({ status: 'completed', conclusion: 'failure', head_sha: 'abc', html_url: 'u' });
const budget = (remaining: number) => ({ 'X-Ratelimit-Remaining': remaining, 'X-Ratelimit-Reset': NOW / 1000 + 600, Etag: 'W/"e1"' });

// Parsing gh api -i
{
  const r = parseResponse(answer(200, { Etag: 'W/"x"', 'X-Ratelimit-Remaining': 4900 }, '{"a":1}\n'));
  eq('parse: status, headers in lower case, body', [r.status, r.headers.etag, r.headers['x-ratelimit-remaining'], r.body.trim()], [200, 'W/"x"', '4900', '{"a":1}']);
  eq('parse: no HTTP line = no answer (network)', parseResponse('error connecting to api.github.com').status, null);
  eq('parse: empty output = no answer', parseResponse('').status, null);
}

// Running and finished
eq('running: next question after the interval, ETag kept', step(answer(200, budget(4000), running)), { waitS: 45, reason: 'běží (in_progress)', trouble: 0, etag: 'W/"e1"' });
eq('the interval is never under 45 s', (step(answer(200, budget(4000), running), { every: 5 }) as { waitS: number }).waitS, MIN_EVERY);
eq('304 unchanged: the same interval', (step(answer(304, budget(4000))) as { waitS: number }).waitS, 45);
eq('finished: the run is the result', step(answer(200, budget(4000), done)), { done: JSON.parse(done) });

// Budget from the headers
eq('under 1000 left: twice the interval', (step(answer(200, budget(999), running)) as { waitS: number }).waitS, 90);
eq('under 200 left: until the reset (+5 s)', (step(answer(304, budget(150))) as { waitS: number }).waitS, 605);
eq('a finished run is read even on a low budget', 'done' in step(answer(200, budget(10), done)), true);

// Limits: never ask again before the time GitHub gives
eq('403 with Retry-After: exactly that', (step(answer(403, { 'Retry-After': 120 })) as { waitS: number }).waitS, 120);
eq('429 with Retry-After: exactly that', (step(answer(429, { 'Retry-After': 30, ...budget(0) })) as { waitS: number }).waitS, 30);
eq('403 limit used up: until X-RateLimit-Reset', (step(answer(403, budget(0))) as { waitS: number }).waitS, 605);
eq('403 without times (secondary limit): at least 60 s', (step(answer(403, {})) as { waitS: number }).waitS, 60);
eq('… and twice as long each time', (step(answer(403, {}), { trouble: 2 }) as { waitS: number }).waitS, 240);
eq('a limit is never a result', 'done' in step(answer(403, budget(0), done)) || 'fatal' in step(answer(403, budget(0), done)), false);

// Trouble on GitHub's side is not a result of the run
for (const [name, text] of [
  ['5xx', answer(502, budget(4000), 'Bad gateway')],
  ['network', 'error connecting to api.github.com'],
  ['empty 200', answer(200, budget(4000), '')],
  ['broken 200', answer(200, budget(4000), '{"status":')],
] as const) {
  const s = step(text);
  eq(`${name}: wait 60 s and ask again`, ['done' in s, 'fatal' in s, (s as { waitS: number }).waitS], [false, false, 60]);
}
eq('trouble: the pause doubles up to 10 min', (step(answer(503, {}), { trouble: 9 }) as { waitS: number }).waitS, 600);
eq('404: stop, the run does not exist', 'fatal' in step(answer(404, budget(4000), '{}')), true);

// Arguments
eq('run id from a number or the URL gh workflow run prints', [runId('51091866498'), runId('https://github.com/o/r/actions/runs/123'), runId('x')], ['51091866498', '123', null]);
eq('repo from https and ssh remotes', [repoFromRemote('https://github.com/micin360/EZDraft.git\n'), repoFromRemote('git@github.com:o/r-1.git'), repoFromRemote('https://example.com/a/b')], ['micin360/EZDraft', 'o/r-1', null]);
eq('first question after the usual length of the run', [KINDS.typecheck, KINDS.suites, KINDS.mutations, KINDS.browser, KINDS.check], [60, 120, 120, 120, 360]);

// The guard: refuses `gh run watch` as a command, lets everything else through, fails open
const HOOK = join(ROOT, '.claude', 'hooks', 'gh-watch-guard.mjs');
const hook = (input: string) => spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', timeout: 20_000 });
const cmd = (command: string) => hook(JSON.stringify({ tool_input: { command } })).status;
for (const c of ['gh run watch 123', 'gh run watch 123 --exit-status', 'git push && gh run watch 1', 'sleep 5; gh run watch 1', 'X=1 gh run watch 1', 'cd /x\ngh run watch 1', 'if true; then gh run watch 1; fi', '(gh run watch 1)'])
  eq(`guard blocks: ${c.replace('\n', ' ⏎ ')}`, cmd(c), 2);
for (const c of ['gh run view 1 --json status', 'node scripts/gh-wait.mjs 1', 'grep -rn "gh run watch" .claude', "git commit -m 'no more gh run watch'", 'gh workflow run gate.yml'])
  eq(`guard lets through: ${c}`, cmd(c), 0);
eq('guard: the refusal names the script', hook(JSON.stringify({ tool_input: { command: 'gh run watch 1' } })).stderr.includes('scripts/gh-wait.mjs'), true);
eq('guard fails open: input not JSON', hook('not json').status, 0);
eq('guard fails open: no command', hook(JSON.stringify({ tool_input: {} })).status, 0);
eq('guard fails open: empty input', hook('').status, 0);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
