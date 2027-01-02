// Co je v souboru projektu na disku.
//   node projekt.mjs seznam                       vsechny soubory projektu v Dokumentech (cesta, velikost)
//   node projekt.mjs text <cast nazvu nebo cesta> text scenare po odstavcich (typ | text)
//   node projekt.mjs kolikrat <cast nazvu> <text> kolikrat je text ve scenari souboru
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
const [cmd, what = '', needle = ''] = process.argv.slice(2);
const root = join(process.env.USERPROFILE, 'Documents');
const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith('.aidraft.json') ? [join(d, e.name)] : []));
const all = existsSync(root) ? walk(root) : [];
if (cmd === 'seznam') { for (const f of all) console.log(f.slice(root.length + 1) + ' | ' + statSync(f).size + ' B'); process.exit(0); }
const f = existsSync(what) && statSync(what).isFile() ? what : all.filter((x) => x.includes(what)).sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];
if (!f) { console.log('soubor nenalezen'); process.exit(1); }
const p = JSON.parse(readFileSync(f, 'utf8'));
if (cmd === 'text') for (const b of p.blocks) console.log(b.type + ' | ' + (b.text ?? ''));
else if (cmd === 'kolikrat') console.log(p.blocks.map((b) => b.text ?? '').join('\n').toLowerCase().split(needle.toLowerCase()).length - 1);
else { console.error('seznam|text|kolikrat'); process.exit(2); }
