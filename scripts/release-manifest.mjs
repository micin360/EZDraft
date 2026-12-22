/**
 * The update manifest (latest.json) of a release, from the Windows installer built with the release config
 * and signed with the owner's key (D-184, docs/releasing.md):
 *
 *   node scripts/release-manifest.mjs [--repo micin360/EZDraft-releases] [--bundle <folder>]
 *
 * --bundle: the bundle folder of the build (default src-tauri/target/release/bundle, or
 * $CARGO_TARGET_DIR/release/bundle). It reads nsis/<name>_<version>_x64-setup.exe and its .sig, and writes
 * latest.json next to them – the three files are uploaded to the release `v<version>` of the public repository.
 * Nothing is uploaded, no key is read: the signature is the .sig file the build made.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name, def) => {
  const i = process.argv.indexOf(name);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const repo = arg('--repo', 'micin360/EZDraft-releases');
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`Neplatný repozitář: ${repo}`);
const target = process.env.CARGO_TARGET_DIR || join(root, 'src-tauri', 'target');
const bundle = arg('--bundle', join(target, 'release', 'bundle'));

const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const conf = JSON.parse(readFileSync(join(root, 'src-tauri', 'tauri.conf.json'), 'utf8'));
if (conf.version !== version) fail(`Verze se liší: package.json ${version}, tauri.conf.json ${conf.version} (node scripts/release-version.mjs).`);
if (!String(conf.plugins?.updater?.pubkey ?? '').trim()) fail('V src-tauri/tauri.conf.json chybí veřejný klíč (plugins.updater.pubkey) – vydaná verze by se nikdy neaktualizovala.');

// The notes of this version (src/releasenotes.ts; Node strips its types).
const { RELEASES } = await import(new URL('../src/releasenotes.ts', import.meta.url).href);
const notes = RELEASES.find((r) => r.version === version);
if (!notes) fail(`V src/releasenotes.ts chybí novinky verze ${version}.`);

const nsis = join(bundle, 'nsis');
if (!existsSync(nsis)) fail(`Složka ${nsis} neexistuje – nejdřív sestavte vydání (docs/releasing.md).`);
const setup = readdirSync(nsis).find((f) => f.endsWith(`_${version}_x64-setup.exe`));
if (!setup) fail(`V ${nsis} není instalátor verze ${version}.`);
const sigPath = join(nsis, `${setup}.sig`);
if (!existsSync(sigPath)) fail(`Chybí podpis ${sigPath} – sestavení neproběhlo s podpisovým klíčem (TAURI_SIGNING_PRIVATE_KEY).`);

const manifest = {
  version,
  notes: notes.items.join('\n'),
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  platforms: {
    'windows-x86_64': {
      signature: readFileSync(sigPath, 'utf8').trim(),
      url: `https://github.com/${repo}/releases/download/v${version}/${encodeURIComponent(setup)}`,
    },
  },
};
const out = join(nsis, 'latest.json');
writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Hotovo: ${out}`);
console.log(`Na https://github.com/${repo}/releases/new vytvořte vydání s tagem v${version} a nahrajte:`);
console.log(`  ${join(nsis, setup)}\n  ${sigPath}\n  ${out}`);
