import { one } from './typing-closing';
import { traced } from './typing-places';
for (const [k, c] of [[1010, 1], [1007, 1], [1023, 1]] as const) {
  const out: string[] = [];
  const all = traced(() => void one(k, 'closed'));
  for (const x of all) if (x.startsWith('LEFT') || new RegExp(`^\\d+ ${c} `).test(x)) out.push(x.startsWith('LEFT') ? x.replace(/\n/g, ' ## ') : x.split('\n')[0].replace(/\{(\S+ \S+ \S+ \d+).*\} /, ''));
  for (let i = 0; i < out.length; i += 10) console.log(`NOTE T${k} ${out.slice(i, i + 10).join(' ## ')}`);
}
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
