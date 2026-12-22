/**
 * Builds the spelling checker (#303) – spell-wasm/ (helix-editor/spellbook, a locked version) – into
 * src/spell/spellbook.wasm and records its SHA-256 in src/spell/spellbook.wasm.sha256, so the binary in
 * the repository is never blind. Needs Rust with the wasm32-unknown-unknown target.
 *
 *   npm run build:spell              -> builds and replaces the .wasm and its hash
 *   npm run build:spell -- --verify  -> builds into the target folder only and compares with the committed
 *                                       file (exit 1 on a difference: another toolchain or a changed source)
 *
 * CARGO_TARGET_DIR is used when set (the shared folder of the worktrees); else spell-wasm/target. Paths of
 * this machine are remapped, so the same toolchain gives the same bytes anywhere.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const crate = join(root, 'spell-wasm');
const out = join(root, 'src', 'spell', 'spellbook.wasm');
const hashFile = `${out}.sha256`;
const target = process.env.CARGO_TARGET_DIR || join(crate, 'target');
const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo');
const verify = process.argv.includes('--verify');

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const rustc = execFileSync('rustc', ['--version'], { cwd: crate, encoding: 'utf8' }).trim();

// Run in the crate's folder: its rust-toolchain.toml pins the compiler. The flags separated by \x1f
// (CARGO_ENCODED_RUSTFLAGS), so a path with a space is still remapped.
const env = { ...process.env, CARGO_TARGET_DIR: target, CARGO_ENCODED_RUSTFLAGS: [`--remap-path-prefix=${crate}=/spell-wasm`, `--remap-path-prefix=${cargoHome}=/cargo`].join('\x1f') };
delete env.RUSTFLAGS;
execFileSync('cargo', ['build', '--release', '--locked', '--target', 'wasm32-unknown-unknown'], { cwd: crate, stdio: 'inherit', env });
const built = join(target, 'wasm32-unknown-unknown', 'release', 'spell_wasm.wasm');
const now = sha(built);

if (verify) {
  const committed = readFileSync(hashFile, 'utf8').split(/\s+/)[0];
  const file = sha(out);
  console.log(`built     ${now}  (${rustc})\ncommitted ${committed}\nfile      ${file}`);
  if (file !== committed) {
    console.error('src/spell/spellbook.wasm does not match its recorded hash.');
    process.exit(1);
  }
  if (now !== committed) {
    console.error(`The build differs from the committed file (toolchain when recorded: ${readFileSync(hashFile, 'utf8').split('\n')[1] ?? '?'}).`);
    process.exit(1);
  }
  console.log('OK: the committed spellbook.wasm is this build.');
} else {
  copyFileSync(built, out);
  writeFileSync(hashFile, `${now}  spellbook.wasm\n${rustc}\n`);
  console.log(`src/spell/spellbook.wasm ${readFileSync(out).length} B, sha256 ${now} (${rustc})`);
}
