#!/usr/bin/env node
// PreToolUse hook of the qa-testing subagent: Bash may only run tests, the build, type checks and
// read-only git commands, in the foreground. Anything else is blocked (exit 2) – the agent asks the
// coordinator. Fails closed: input that can't be read or understood, or doesn't arrive, is blocked too.
//
// Wired twice (issue #85): in the agent's frontmatter (.claude/agents/qa-testing.md) and, as a fallback
// for when frontmatter hooks don't run, in .claude/settings.json with `--from-settings` – there it only
// guards the qa-testing agent (`agent_type`) and lets every other session / agent through.
// Tested by tests/qa-bash-guard-test.ts.

const fromSettings = process.argv.includes('--from-settings');

const ALLOWED = [
  /^npm test$/,
  /^npm run (build|typecheck|test:run)$/,
  /^npx tsc( -p tests| --noEmit| --pretty false)*$/,
  /^node tests\/run\.mjs( [\w-]+)?$/,
  // Read-only git; arguments from a narrow charset (no quotes, pipes, $ or \; letters with diacritics
  // allowed), checked further below.
  /^git (status|diff|log|show|grep)( [\p{L}\p{N}_./:@^~=,%+-]+)*$/u,
];
/**
 * Filters that may follow a pipe – they read the pipe only: no file operands, no -r / -f / -e. grep's
 * one operand is its pattern (a second word would be a file), so a path-like pattern such as
 * `node_modules/` is only text to look for (#38).
 */
const FILTERS = [/^(head|tail)( -n ?\+?\d+| -\d+)?$/, /^grep( -[EiFvcnwo]+| -[ABC] ?\d+)* ("[^"-][^"]*"|'[^'-][^']*'|[\w.:=+/][\w.:=+/-]*)$/];
/**
 * git arguments that write a file, read outside the work tree or ignored files, or run a program:
 * `grep -O` / `--open-files-in-pager` and `grep -f` / `--file` (a file of patterns, also inside joined short options like `-nO…`), `grep --untracked`
 * and `--no-exclude-standard` (ignored files such as .env.local), --output, --no-index, --ext-diff, --textconv.
 */
const GIT_BAD_ARG = /^(--ou|--no-i|--no-e|--ext|--textc|--op|--un(?!i)|--fil|-[^-]*[Of]|\/|~|[A-Za-z]:)|(^|[/:])\.\.(\/|$)/;

function block(reason) {
  process.stderr.write(
    `qa-testing smí spouštět jen testy, build, kontrolu typů a čtecí git příkazy, a to v popředí (${reason}). ` +
      'Pokud je potřeba něco jiného, napiš to do zprávy koordinátorovi.\n',
  );
  process.exit(2);
}

/** Splits on `|` outside quotes; null on unbalanced quotes. */
function splitPipeline(cmd) {
  const parts = [];
  let cur = '';
  let q = null;
  for (const ch of cmd) {
    if (q) {
      if (ch === q) q = null;
      cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      cur += ch;
    } else if (ch === '|') {
      parts.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (q) return null;
  parts.push(cur.trim());
  return parts;
}

// The input never arriving must not let the command through (a hook timeout does not block).
setTimeout(() => block('vstup hooku nedorazil včas'), 5000).unref?.();

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  let data;
  try {
    data = JSON.parse(input);
  } catch {
    block('neplatný vstup hooku');
  }
  // The settings fallback runs for every Bash call: only the qa-testing agent is guarded.
  if (fromSettings && data?.agent_type !== 'qa-testing') process.exit(0);
  const ti = data?.tool_input;
  const command = ti?.command;
  if (typeof command !== 'string' || !command.trim()) block('chybí příkaz');
  if (ti.run_in_background === true) block('spouštění na pozadí není povolené');

  // stderr into stdout is fine; any other redirection, chaining, variable or substitution is not.
  const cmd = command.trim().replace(/\s+2>&1(?=\s|$)/g, '');
  if (/[;&<>`$\\\n\r\0]/.test(cmd)) block('řetězení, přesměrování, proměnné ani substituce nejsou povolené');
  if (/\.env/.test(cmd)) block('přístup k souborům .env');

  const parts = splitPipeline(cmd);
  if (!parts || parts.some((p) => !p)) block('neplatná roura nebo uvozovky');
  const [first, ...filters] = parts;
  if (!ALLOWED.some((re) => re.test(first))) block(`nepovolený příkaz: ${first.slice(0, 80)}`);
  if (first.startsWith('git ') && first.split(' ').slice(2).some((a) => GIT_BAD_ARG.test(a))) block('nepovolený argument gitu');
  for (const f of filters) if (!FILTERS.some((re) => re.test(f))) block(`nepovolený filtr: ${f.slice(0, 80)}`);
  process.exit(0);
});
