// Složí nad daným commitem jeden commit, který i ve zkušebním sestavení zapne režim místní databáze (emulátory
// Auth 9099 a Firestore 8080 na 127.0.0.1, ukázkový projekt demo-aidraft), a pošle ho do větve tmp/emu-<commit>.
// Nic jiného nemění a složky EZDraft se nedotkne (jen git objekty přes vlastní index).
//   node zapnout.mjs <commit> [--sestavit]     --sestavit: rovnou pustí obě sestavení (test, test2), bez cloudu
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(homedir(), 'orca', 'EZDraft');
const base = process.argv[2];
if (!base) { console.error('chybí commit'); process.exit(2); }
const idx = join(tmpdir(), `emu-index-${process.pid}`);
const env = { ...process.env, GIT_INDEX_FILE: idx, MSYS_NO_PATHCONV: '1' };
const git = (args, input) => execFileSync('git', ['-C', REPO, ...args], { env, input, encoding: 'utf8', maxBuffer: 1 << 27, stdio: ['pipe', 'pipe', 'ignore'] }).trim();
const file = (p) => execFileSync('git', ['-C', REPO, 'show', `${sha}:${p}`], { env, encoding: 'utf8', maxBuffer: 1 << 27 });
const SLUG = git(['remote', 'get-url', 'origin']).replace(/^.*github\.com[:/]/, '').replace(/\.git$/, '');
const sha = git(['rev-parse', base + '^{commit}']);

/** Každá náhrada musí najít přesně tolik míst, kolik čeká; jinak se kód změnil a je potřeba se podívat. */
const swap = (s, from, to, n, where) => {
  const k = s.split(from).length - 1;
  if (k !== n) throw new Error(`${where}: čekám ${n}×, nalezeno ${k}×: ${from}`);
  return s.split(from).join(to);
};
const out = {};
out['src/cloud/emulator.ts'] = swap(file('src/cloud/emulator.ts'), "return env?.DEV === true && env.VITE_FIREBASE_EMULATOR === '1';", 'void env; // temporary test build: always the emulators\n  return true;', 1, 'emulator.ts');
out['src/cloud/config.ts'] = swap(file('src/cloud/config.ts'), 'import.meta.env.DEV && emulatorOn(env)', 'emulatorOn(env)', 1, 'config.ts');
out['src/cloud/firebase.ts'] = swap(file('src/cloud/firebase.ts'), 'import.meta.env.DEV && emulatorOn(import.meta.env)', 'emulatorOn(import.meta.env)', 2, 'firebase.ts');
const conf = file('src-tauri/tauri.conf.json');
const at = conf.indexOf('"csp"'), end = conf.indexOf('"devCsp"');
if (at < 0 || end < at) throw new Error('tauri.conf.json: csp nenalezeno');
out['src-tauri/tauri.conf.json'] = conf.slice(0, at) + swap(conf.slice(at, end), 'https://firestore.googleapis.com"', 'https://firestore.googleapis.com http://127.0.0.1:9099 http://127.0.0.1:8080"', 1, 'csp') + conf.slice(end);

git(['read-tree', sha]);
for (const [p, s] of Object.entries(out)) git(['update-index', '--cacheinfo', `100644,${git(['hash-object', '-w', '--stdin'], s)},${p}`]);
const tree = git(['write-tree']);
const c = git(['commit-tree', tree, '-p', sha, '-m', 'Dočasné zkušební sestavení s místní databází (emulátory)\n\nCo-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>']);
rmSync(idx, { force: true });
const branch = `tmp/emu-${sha.slice(0, 8)}`;
git(['push', '-q', '--force', 'origin', `${c}:refs/heads/${branch}`]);
console.log(`commit ${c}\nvětev ${branch}`);
console.log(git(['diff', '--stat', sha, c]));
if (process.argv.includes('--sestavit')) {
  for (const p of ['test', 'test2']) execFileSync('gh', ['workflow', 'run', 'desktop.yml', '-R', SLUG, '--ref', 'main', '-f', `ref=${c}`, '-f', 'cloud=false', '-f', `profile=${p}`], { stdio: 'ignore' });
  console.log('sestavení test a test2 spuštěná');
}
writeFileSync(new URL('./posledni.txt', import.meta.url), `${sha} ${c} ${branch}\n`);
writeFileSync(new URL('./firestore.rules', import.meta.url), file('firestore.rules')); // pravidla z téhož commitu
