/**
 * Waits for a GitHub Actions run without wasting the API budget (D-188, owner's decision 2026-12-22): the
 * 5,000 requests an hour are shared by every session and project of the account, and `gh run watch` asks
 * every 3 seconds. Sessions wait for runs only through this script – never `gh run watch` or own loops.
 *
 *   node scripts/gh-wait.mjs <run id | run URL> [--kind typecheck|suites|mutations|browser|rules|check|gate]
 *                            [--first <s>] [--every <s>] [--repo <owner/name>] [--timeout <min>]
 *
 * - The first question only after the usual length of the run (--kind, or --first in seconds; default 120 s),
 *   then every 45–60 s (--every, at least 45). Conditional requests (If-None-Match with the ETag): GitHub
 *   answers 304 when nothing changed, and a 304 does not count against the limit (checked 2026-12-22: the
 *   304 carried the same X-RateLimit-Used as the 200 before it).
 * - Budget from the headers of the real answers (not `gh api rate_limit`, which showed another state):
 *   X-RateLimit-Remaining under 1000 = twice the interval, under 200 = no request until X-RateLimit-Reset.
 * - 403 / 429 (limit): no further request until Retry-After or X-RateLimit-Reset (at least 60 s, doubling
 *   when neither is given – the secondary limit). 5xx, network errors and empty or broken answers are
 *   trouble on GitHub's side, not a result of the run: wait (60 s, doubling, at most 10 min) and ask again.
 * - At the end: status, conclusion and jobs (one more request), the run's URL.
 *   Exit code 0 = success, 1 = any other conclusion (failure, cancelled…), 2 = bad use / run not found,
 *   3 = not finished within --timeout (default 120 min).
 * Only reads (GET): writes (starting runs, branches, issues, comments) are the session's, one at a time and
 * at least 2 s apart (GitHub's secondary limit).
 */
import { spawnSync } from 'node:child_process';

/** Usual length of a run until the first question, in seconds. */
export const KINDS = { typecheck: 60, suites: 120, mutations: 120, browser: 120, rules: 120, check: 360, gate: 360 };
export const MIN_EVERY = 45;
const MAX_BACKOFF = 600;

/** Output of `gh api -i` → HTTP status (null = none, e.g. a network error), headers (lower case) and body. */
export function parseResponse(text) {
  const t = String(text ?? '').replace(/\r\n/g, '\n');
  const m = /^HTTP\/[\d.]+ (\d{3})[^\n]*\n/.exec(t);
  if (!m) return { status: null, headers: {}, body: t };
  const end = t.indexOf('\n\n', m[0].length - 1);
  const head = end < 0 ? t.slice(m[0].length) : t.slice(m[0].length, end);
  const headers = {};
  for (const line of head.split('\n')) {
    const i = line.indexOf(':');
    if (i > 0) headers[line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return { status: Number(m[1]), headers, body: end < 0 ? '' : t.slice(end + 2) };
}

const num = (v) => (v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/**
 * What to do after one answer. ctx: { now (ms), every (s), trouble (consecutive troubles so far) }.
 * Returns { done: run } | { fatal: message } | { waitS, reason, trouble, etag? }.
 */
export function nextStep(resp, ctx) {
  const h = resp.headers ?? {};
  const remaining = num(h['x-ratelimit-remaining']);
  const reset = num(h['x-ratelimit-reset']);
  const untilReset = reset === null ? null : Math.max(1, Math.ceil(reset - ctx.now / 1000) + 5);
  const backoff = Math.min(MAX_BACKOFF, 60 * 2 ** (ctx.trouble ?? 0));
  const trouble = (reason) => ({ waitS: backoff, reason, trouble: (ctx.trouble ?? 0) + 1 });

  if (resp.status === 403 || resp.status === 429) {
    const retry = num(h['retry-after']);
    if (retry !== null) return { waitS: Math.max(retry, 1), reason: `limit GitHubu (${resp.status}), Retry-After`, trouble: (ctx.trouble ?? 0) + 1 };
    if (remaining === 0 && untilReset !== null) return { waitS: untilReset, reason: `limit GitHubu vyčerpán (${resp.status}), čekám na obnovu`, trouble: (ctx.trouble ?? 0) + 1 };
    // The secondary limit may come without either header: at least a minute, longer each time.
    return trouble(`limit GitHubu (${resp.status}) bez času obnovy`);
  }
  if (resp.status === null) return trouble('bez odpovědi GitHubu (síť)');
  if (resp.status >= 500) return trouble(`chyba na straně GitHubu (${resp.status})`);
  if (resp.status === 404) return { fatal: 'běh nenalezen (404) – zkontroluj číslo běhu a --repo' };
  if (resp.status !== 200 && resp.status !== 304) return { fatal: `nečekaná odpověď GitHubu ${resp.status}` };

  let run = null;
  if (resp.status === 200) {
    try {
      run = JSON.parse(resp.body);
    } catch {
      return trouble('poškozená odpověď GitHubu');
    }
    if (!run || typeof run.status !== 'string') return trouble('prázdná odpověď GitHubu');
    if (run.status === 'completed') return { done: run };
  }
  // Still running (200) or unchanged (304): the budget decides the pause.
  const etag = h.etag;
  if (remaining !== null && remaining < 200 && untilReset !== null) return { waitS: untilReset, reason: `zbývá ${remaining} dotazů, čekám na obnovu limitu`, trouble: 0, etag };
  const every = Math.max(MIN_EVERY, ctx.every);
  if (remaining !== null && remaining < 1000) return { waitS: every * 2, reason: `zbývá ${remaining} dotazů, delší interval`, trouble: 0, etag };
  return { waitS: every, reason: run ? `běží (${run.status})` : 'beze změny (304)', trouble: 0, etag };
}

/** Run id from a number or a run URL (as `gh workflow run` prints it). */
export function runId(arg) {
  const s = String(arg ?? '');
  if (/^\d+$/.test(s)) return s;
  return /\/actions\/runs\/(\d+)/.exec(s)?.[1] ?? null;
}

/** owner/name from a GitHub remote URL (https or ssh). */
export function repoFromRemote(url) {
  return /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(String(url ?? '').trim())?.[1] ?? null;
}

/** One GET through gh (its stored login); the answer whatever the exit code (gh exits 1 on 304). */
function get(path, etag) {
  const args = ['api', '-i', path];
  if (etag) args.push('-H', `If-None-Match: ${etag}`);
  const r = spawnSync('gh', args, { encoding: 'utf8', timeout: 60_000, maxBuffer: 16 * 1024 * 1024 });
  return parseResponse(r.stdout ?? '');
}

const sleep = (s) => new Promise((res) => setTimeout(res, s * 1000));
const clock = () => new Date().toLocaleTimeString('cs-CZ');

/**
 * Waits for the run and returns { code, run, jobs }; logs every pause. Used by this script's CLI and by
 * .claude/skills/browser/gh-run.mjs.
 */
export async function waitForRun(id, { repo, first = KINDS.suites, every = MIN_EVERY, timeoutMin = 120, log = console.log } = {}) {
  const deadline = Date.now() + timeoutMin * 60_000;
  let etag;
  let trouble = 0;
  let waitS = first;
  log(`[${clock()}] Běh ${id}: první dotaz za ${waitS} s.`);
  for (;;) {
    if (Date.now() + waitS * 1000 > deadline) {
      log(`Běh ${id} nedoběhl do ${timeoutMin} min – zkus později znovu (nic nespadlo).`);
      return { code: 3 };
    }
    await sleep(waitS);
    const step = nextStep(get(`repos/${repo}/actions/runs/${id}`, etag), { now: Date.now(), every, trouble });
    if (step.fatal) {
      log(`Běh ${id}: ${step.fatal}`);
      return { code: 2 };
    }
    if (step.done) {
      const run = step.done;
      let jobs = [];
      const j = get(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`);
      if (j.status === 200) {
        try {
          jobs = JSON.parse(j.body).jobs ?? [];
        } catch {}
      }
      log(`Běh ${id}: ${run.status} / ${run.conclusion} · hlava ${run.head_sha} · ${run.html_url}`);
      for (const job of jobs) log(`  ${String(job.conclusion ?? job.status).padEnd(9)} ${job.name}`);
      if (!jobs.length) log('  (joby se nepodařilo načíst – gh run view ' + id + ')');
      return { code: run.conclusion === 'success' ? 0 : 1, run, jobs };
    }
    if (step.etag) etag = step.etag;
    trouble = step.trouble;
    waitS = step.waitS;
    log(`[${clock()}] ${step.reason}; další dotaz za ${waitS} s.`);
  }
}

// CLI (only when run as this file; the test bundle imports the functions above).
if (/gh-wait\.mjs$/.test(process.argv[1] ?? '')) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const i = args.indexOf(name);
    if (i < 0) return undefined;
    const v = args[i + 1];
    args.splice(i, 2);
    return v;
  };
  const usage = (msg) => {
    if (msg) console.error(msg);
    console.error('Použití: node scripts/gh-wait.mjs <id nebo adresa běhu> [--kind ' + Object.keys(KINDS).join('|') + '] [--first <s>] [--every <s>] [--repo <vlastník/repo>] [--timeout <min>]');
    process.exit(2);
  };
  const kind = opt('--kind');
  const firstArg = opt('--first');
  const everyArg = opt('--every');
  const timeoutArg = opt('--timeout');
  let repo = opt('--repo');
  const id = runId(args[0]);
  if (!id) usage('Chybí číslo nebo adresa běhu.');
  if (kind && !(kind in KINDS)) usage(`Neznámý druh běhu: ${kind}`);
  if (!repo) {
    const r = spawnSync('git', ['remote', 'get-url', 'origin'], { encoding: 'utf8' });
    repo = repoFromRemote(args[0]?.includes('github.com/') ? args[0].replace(/\/actions\/runs\/.*$/, '') : r.stdout);
    if (!repo) usage('Repozitář nezjištěn – zadej --repo vlastník/repo.');
  }
  const first = firstArg !== undefined ? Number(firstArg) : KINDS[kind ?? 'suites'];
  const every = Math.max(MIN_EVERY, everyArg !== undefined ? Number(everyArg) : kind === 'check' || kind === 'gate' ? 60 : MIN_EVERY);
  const timeoutMin = timeoutArg !== undefined ? Number(timeoutArg) : 120;
  if (![first, every, timeoutMin].every((n) => Number.isFinite(n) && n >= 0)) usage('Čísla musí být nezáporná.');
  const { code } = await waitForRun(id, { repo, first, every, timeoutMin });
  process.exit(code);
}
