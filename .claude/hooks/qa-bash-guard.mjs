#!/usr/bin/env node
// PreToolUse hook of the qa-testing subagent: Bash may only run tests, the build, type checks and
// read-only git commands. Anything else is blocked (exit 2) – the agent asks the coordinator.
// Fails closed: input that can't be read or understood is blocked too.

const ALLOWED = [
  /^npm test$/,
  /^npm run (build|typecheck|test:run)$/,
  /^npx tsc( -p tests)?( --noEmit)?( --pretty false)?$/,
  /^node tests\/run\.mjs( [\w-]+)?$/,
  /^git (status|diff|log|show)( (?!.*--output)[^]*)?$/,
];
/** Filters that may follow a pipe (`npm test 2>&1 | tail -20`). */
const FILTER = /^(head|tail|grep)( [\w\s"'.,:=+*?\\^$()[\]{}|/-]*)?$/;

function block(reason) {
  process.stderr.write(
    `qa-testing smí spouštět jen testy, build, kontrolu typů a čtecí git příkazy (${reason}). ` +
      'Pokud je potřeba něco jiného, napiš to do zprávy koordinátorovi.\n',
  );
  process.exit(2);
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  let command;
  try {
    command = JSON.parse(input)?.tool_input?.command;
  } catch {
    block('neplatný vstup hooku');
  }
  if (typeof command !== 'string' || !command.trim()) block('chybí příkaz');

  // stderr into stdout is fine; any other redirection, chaining or substitution is not.
  const cmd = command.trim().replace(/\s+2>&1/g, '');
  if (/[;&<>`\n\r]|\$\(|\|\|/.test(cmd)) block('řetězení, přesměrování ani substituce nejsou povolené');

  // Pipes are split only on " | " (a `|` inside a grep pattern stays part of it); a bare `|` with no
  // spaces stays in the segment, which then matches nothing allowed.
  const [first, ...filters] = cmd.split(' | ').map((s) => s.trim());
  if (!ALLOWED.some((re) => re.test(first))) block(`nepovolený příkaz: ${first.slice(0, 80)}`);
  for (const f of filters) if (!FILTER.test(f)) block(`nepovolený filtr: ${f.slice(0, 80)}`);
  process.exit(0);
});
