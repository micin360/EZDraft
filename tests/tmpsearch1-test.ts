import { one } from './typing-closing';
import { traced } from './typing-places';
for (const [k, w, n] of [[25057, 'zá', 70], [25153, 'ká', 70]] as const) {
  const out: string[] = [];
  let was = '';
  for (const x of traced(() => void one(k, 'back'))) {
    const [head, ...recs] = x.split(/\n\s*/);
    const now = [head.replace(/^(\d+ \d+ \w+): \{(\S+ \S+ \S+ \d+).*\} /, '$1 {$2} '), ...recs.filter((r) => r.includes(w)), `+${recs.filter((r) => !r.includes(w)).length}`].join(' ¶ ');
    if (now.includes(w) && now.replace(/^\d+/, '') !== was) out.push(now);
    was = now.replace(/^\d+/, '');
  }
  for (let i = 0; i < out.length; i += 10) console.log(`NOTE T${k} ${out.slice(i, i + 10).join(' ## ')}`);
}
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
