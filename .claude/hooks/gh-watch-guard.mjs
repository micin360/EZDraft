#!/usr/bin/env node
// PreToolUse hook for Bash (D-188, owner's decision 2026-12-22): refuses `gh run watch`, which asks GitHub
// every 3 seconds and used up the API limit shared by every session of the account. Runs are waited for
// with `node scripts/gh-wait.mjs <id>` instead.
// Only `gh run watch` as a command (at the start, or after ; & | ( or a new line) – text that merely
// mentions it (grep, a commit message) passes. Fails open: anything unexpected in the hook itself (input
// missing or not JSON) lets the command through – it is a guard against a habit, not a security boundary.
// Tested by tests/gh-wait-test.ts.

export const WATCH = /(^|[;&|(\n]|\b(?:then|do|else)\b)\s*(?:\w+=\S*\s+)*gh\s+run\s+watch\b/;

if (/gh-watch-guard\.mjs$/.test(process.argv[1] ?? '')) {
  const pass = () => process.exit(0);
  setTimeout(pass, 5000).unref?.();
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => (input += c));
  process.stdin.on('error', pass);
  process.stdin.on('end', () => {
    let command;
    try {
      command = JSON.parse(input)?.tool_input?.command;
    } catch {
      pass();
    }
    if (typeof command !== 'string' || !WATCH.test(command)) pass();
    process.stderr.write(
      '`gh run watch` se ptá GitHubu každé 3 s a vyčerpá limit API společný pro všechny relace (D-188). ' +
        'Na běh počkej takto: node scripts/gh-wait.mjs <id nebo adresa běhu> [--kind typecheck|suites|mutations|browser|rules|check|gate]\n',
    );
    process.exit(2);
  });
}
