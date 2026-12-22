/**
 * Sets the app's version everywhere it is written (D-184, docs/releasing.md):
 *
 *   node scripts/release-version.mjs 0.2.0
 *
 * package.json, package-lock.json (the project's own entry), src-tauri/Cargo.toml, src-tauri/Cargo.lock
 * (the app's own entry) and src-tauri/tauri.conf.json. The notes of the version (src/releasenotes.ts) are
 * written by hand – the tests refuse a version without them. Nothing else is changed; nothing is built.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const version = process.argv[2] ?? '';
if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error('Použití: node scripts/release-version.mjs <verze>, např. 0.2.0');
  process.exit(1);
}

/** Replaces exactly one match (anything else is an error: nothing is written). */
function edit(file, re, to) {
  const path = join(root, file);
  const text = readFileSync(path, 'utf8');
  const found = text.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`));
  if (!found || found.length !== 1) throw new Error(`${file}: verzi se nepodařilo najít jednoznačně`);
  return { path, text: text.replace(re, to) };
}

const edits = [
  edit('package.json', /^(  "version": ")[^"]+(",)$/m, `$1${version}$2`),
  edit('src-tauri/Cargo.toml', /^(\[package\][\s\S]*?\nversion = ")[^"]+(")/, `$1${version}$2`),
  edit('src-tauri/Cargo.lock', /(\[\[package\]\]\r?\nname = "aidraft"\r?\nversion = ")[^"]+(")/, `$1${version}$2`),
  edit('src-tauri/tauri.conf.json', /^(  "version": ")[^"]+(",)$/m, `$1${version}$2`),
];
// package-lock.json: the project's own two entries (the top and packages[""]).
{
  const path = join(root, 'package-lock.json');
  const lock = JSON.parse(readFileSync(path, 'utf8'));
  lock.version = version;
  if (lock.packages?.['']) lock.packages[''].version = version;
  edits.push({ path, text: `${JSON.stringify(lock, null, 2)}\n` });
}
for (const e of edits) writeFileSync(e.path, e.text);
console.log(`Verze ${version} je nastavená v package.json, package-lock.json, Cargo.toml, Cargo.lock a tauri.conf.json.`);
console.log('Teď doplňte novinky této verze na začátek seznamu v src/releasenotes.ts (bez nich testy neprojdou).');
