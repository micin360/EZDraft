/**
 * /browser on GitHub (D-188): runs a scenario in the "Browser" workflow (.github/workflows/browser.yml) on the
 * head of the current branch as pushed to GitHub, waits for it and downloads its artifact.
 *
 *   node .claude/skills/browser/gh-run.mjs <scratchpad>/s.cjs [--ref <branch>] [--out <folder>]
 *
 * Exit code: that of the run (1 = an error on the page, a failed step, or the run failed).
 * Output: <folder> (default <scenario folder>/browser-<run id>) with the screenshots, scenario.log, vite.log.
 * Never through a shell: the scenario and the branch name reach gh only as arguments (execFileSync).
 * Waits through scripts/gh-wait.mjs (first question after 2 min, then every 45 s, budget and limits from the
 * answers' headers) – never `gh run watch`, which asks every 3 s (D-188).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { KINDS, repoFromRemote, waitForRun } from '../../../scripts/gh-wait.mjs';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  if (i < 0) return undefined;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const fail = (msg) => {
  console.error(msg);
  process.exit(2);
};
const git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim();
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8' }).trim();

const ref = opt('--ref') || git('rev-parse', '--abbrev-ref', 'HEAD');
const outArg = opt('--out');
const scenario = args[0];
if (!scenario) fail('Použití: node .claude/skills/browser/gh-run.mjs <scenario.cjs> [--ref <větev>] [--out <složka>]');

// GitHub limit: the inputs serialised as JSON, at most 65,535 characters (measured 2026-12-22).
const text = readFileSync(scenario, 'utf8');
const size = JSON.stringify({ scenario: text }).length;
if (size > 65535) fail(`Scénář je příliš velký: ${size} z 65 535 znaků (JSON vstupů). Rozdělte ho na víc běhů (skill browser).`);

// The run uses the branch as pushed: warn when the local head differs.
const remote = git('ls-remote', 'origin', `refs/heads/${ref}`).split(/\s/)[0];
if (!remote) fail(`Větev ${ref} na GitHubu není – nejdřív ji pushněte.`);
const local = ref === git('rev-parse', '--abbrev-ref', 'HEAD') ? git('rev-parse', 'HEAD') : remote;
if (local !== remote) console.warn(`POZOR: běh poběží na ${remote} z GitHubu, místní hlava je ${local} (nepushnuto?).`);

const started = gh('workflow', 'run', 'browser.yml', '--ref', ref, '-F', `scenario=@${scenario}`);
const id = /\/actions\/runs\/(\d+)/.exec(started)?.[1];
if (!id) fail(`Číslo běhu nenalezeno ve výstupu gh: ${started}`);
console.log(`Běh ${started} (hlava ${remote}), ${size} znaků vstupu`);

const repo = repoFromRemote(git('remote', 'get-url', 'origin'));
if (!repo) fail('Repozitář na GitHubu nezjištěn z remote origin.');
const watch = await waitForRun(id, { repo, first: KINDS.browser });
if (watch.code === 2 || watch.code === 3) process.exit(watch.code);
console.log(`Výsledek: ${watch.run?.head_sha} ${watch.run?.conclusion}`);

const out = resolve(outArg || join(dirname(resolve(scenario)), `browser-${id}`));
const dl = spawnSync('gh', ['run', 'download', id, '-n', 'browser', '-D', out], { stdio: 'inherit' });
if (dl.status === 0) {
  console.log(`Artefakt: ${out}`);
  for (const f of readdirSync(out)) console.log(`  ${f}`);
  try {
    console.log('--- scenario.log ---\n' + readFileSync(join(out, 'scenario.log'), 'utf8'));
  } catch {
    console.log('(scenario.log chybí – scénář nedoběhl; viz gh run view ' + id + ' --log-failed)');
  }
} else {
  console.error(`Artefakt se nepodařilo stáhnout (gh run view ${id} --log-failed).`);
}
process.exit(watch.code);
