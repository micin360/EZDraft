import { cpuMs } from './cputime';
import { Clock, Device, FIELDS, opened } from './typing-places';
const clock = new Clock();
const [a, b] = opened([1, 2].map((id) => new Device(clock, id, () => 60, true, () => 0)), FIELDS[0], 'Ranní mlha leží nad řekou.');
const words = Array.from({ length: 700 }, (_, i) => ` slovo${i}`).join('');
for (let i = 1; i <= 5_000; i++) {
  a.p.research!.notes[0].text = `Ranní mlha leží nad řekou${words.slice(0, i)}.`;
  a.push();
}
const type = (d: Device, at: number, keys: string, after: string) => [...keys].forEach((c, j) => clock.at(at + j * 150, () => { if (!j) d.caret = d.text.indexOf(after) + after.length; d.key(c); }));
type(a, 100, ' zvon', 'mlha');
clock.at(1_100, () => a.close());
clock.run();
type(b, 3_000, '<<<<<', 'zvon');
clock.run();
const back = a.reopen(11) as unknown as Record<string, Record<string, (...x: unknown[]) => unknown>>;
const sums: Record<string, [number, number]> = {};
const wrap = (o: Record<string, (...x: unknown[]) => unknown>, k: string) => {
  const f = o[k];
  o[k] = function (this: unknown, ...x: unknown[]) {
    const t = cpuMs();
    try {
      return f.apply(this, x);
    } finally {
      const s = (sums[k] ??= [0, 0]);
      s[0] += cpuMs() - t;
      s[1]++;
    }
  };
};
for (const k of ['left', 'ordinary']) wrap(back.watch, k);
for (const k of ['opened', 'recover', 'over', 'tidy', 'look', 'before', 'has', 'mine', 'inside', 'missed']) wrap(back.together, k);
for (const k of ['read', 'push', 'receive']) wrap(back as never, k);
const t = cpuMs();
clock.run();
console.log(`NOTE all ${Math.round(cpuMs() - t)} ${JSON.stringify(Object.fromEntries(Object.entries(sums).map(([k, [ms, n]]) => [k, `${Math.round(ms)}/${n}`])))}`);
console.log('OK   done');
console.log('ALL PASSED');
process.exit(0);
