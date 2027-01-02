// Counts of the tries by run/job/step from souhrn.txt: node soucty.mjs <folder with runs> <run prefix …>
import { readdirSync, readFileSync, existsSync } from 'node:fs';
const [, , root, ...pre] = process.argv; 
for (const r of readdirSync(root).filter((x) => pre.some((p) => x === p || x.startsWith(p + '-') || x === p)).filter((x) => !x.endsWith('.log')).sort()) for (const j of readdirSync(`${root}/${r}`)) {
  const f = `${root}/${r}/${j}/souhrn.txt`; if (!existsSync(f)) continue; const c = new Map();
  for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) { const [s, k] = l.split(' | '); const o = c.get(k) ?? [0, 0, 0]; o[s === 'OK' ? 0 : s === 'CHYBA' ? 1 : 2]++; c.set(k, o); }
  console.log(`## ${r}/${j}`); for (const [k, o] of c) console.log(`   ${o[0]} ok${o[1] ? ', ' + o[1] + ' CHYBA' : ''}${o[2] ? ', ' + o[2] + ' pozn' : ''} | ${k.slice(0, 150)}`);
}
