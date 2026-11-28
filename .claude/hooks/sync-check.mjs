#!/usr/bin/env node
// SessionStart hook: reports how this clone relates to GitHub (D-012), so every session on every
// device starts from the current origin/main and nothing is left only on one disk.
// Read-only apart from `git fetch` (updates remote-tracking refs, never the working tree).
// Never blocks the session: any problem becomes a note and the script exits 0.

import { execFileSync } from 'node:child_process';

const MAIN = 'origin/main';

function git(args, timeout = 5000) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    timeout,
    stdio: ['ignore', 'pipe', 'pipe'],
    cwd: process.env.CLAUDE_PROJECT_DIR || process.cwd(),
  }).trim();
}

function tryGit(args, timeout) {
  try {
    return git(args, timeout);
  } catch {
    return null;
  }
}

function count(range) {
  const n = tryGit(['rev-list', '--count', range]);
  return n === null ? null : Number(n);
}

/** Czech plural: 1 commit, 2–4 commity, 5+ commitů. */
function cz(n, one, few, many) {
  if (n === null || n === undefined) return `? ${many}`;
  if (n === 1) return `1 ${one}`;
  if (n >= 2 && n <= 4) return `${n} ${few}`;
  return `${n} ${many}`;
}
const commits = (n) => cz(n, 'commit', 'commity', 'commitů');

const lines = [];
const warnings = [];

if (tryGit(['rev-parse', '--is-inside-work-tree']) !== 'true') {
  process.exit(0);
}

const fetched = tryGit(['fetch', '--quiet', 'origin', 'main'], 20000) !== null;
if (!fetched) warnings.push('`git fetch` selhal (bez sítě?) – stav vůči GitHubu může být zastaralý.');

const branch = tryGit(['rev-parse', '--abbrev-ref', 'HEAD']) ?? '?';
lines.push(`Větev: ${branch}`);

const dirty = tryGit(['status', '--porcelain']);
if (dirty) {
  const n = dirty.split('\n').length;
  warnings.push(`Necommitnuté změny v pracovní kopii (${cz(n, 'soubor', 'soubory', 'souborů')}) – nejspíš rozpracovaná práce z minula.`);
}

if (tryGit(['rev-parse', '--verify', '--quiet', MAIN]) !== null) {
  const behind = count(`HEAD..${MAIN}`);
  const ahead = count(`${MAIN}..HEAD`);
  lines.push(`Vůči ${MAIN}: ${commits(ahead)} navíc, ${commits(behind)} pozadu.`);
  if (branch === 'main') {
    if (ahead) warnings.push('Lokální `main` má commity, které nejsou na GitHubu – push na main je zakázaný (D-012), přesuň je do větve.');
    if (behind) warnings.push('Lokální `main` je pozadu za GitHubem – před prací `git pull origin main`.');
  } else if (behind) {
    warnings.push(`Větev je ${commits(behind)} za ${MAIN} – novou práci začni od aktuálního ${MAIN}.`);
  }
}

if (branch !== 'main' && branch !== 'HEAD' && branch !== '?') {
  const upstream = tryGit(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (upstream === null) {
    if (count(`${MAIN}..HEAD`)) warnings.push('Větev nemá protějšek na GitHubu a obsahuje commity – nejsou pushnuté.');
  } else {
    const unpushed = count(`${upstream}..HEAD`);
    if (unpushed) warnings.push(`Nepushnuto na ${upstream}: ${commits(unpushed)}.`);
  }
}

const text = [
  'Kontrola synchronizace s GitHubem (D-012):',
  ...lines.map((l) => `- ${l}`),
  ...(warnings.length ? warnings.map((w) => `- POZOR: ${w}`) : ['- V pořádku: žádná neuložená ani nepushnutá práce.']),
  warnings.length ? 'Upozornění sděl uživateli dřív, než začneš novou práci.' : '',
]
  .filter(Boolean)
  .join('\n');

process.stdout.write(
  JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: text } }) + '\n',
);
process.exit(0);
