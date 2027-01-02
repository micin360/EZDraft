// Several people writing in one text, some of them closing the window right after their last letter – or it just stops –
// and opening the project again later (#809): a word that is not in the text is in the records then. See `typing-places.ts`.
import { Clock, Device, FIELDS, opened, PUSH_MS } from './typing-places';

const TEXT = 'Ranní mlha leží nad řekou a rybář čeká u starého mostu.';
const WORDS = ['schody', 'sklep', 'okno', 'lampa', 'zrcadlo', 'věšák', 'závěs', 'klavír', 'dveře', 'pult', 'kasa', 'hodiny', 'obraz', 'koberec', 'světlo', 'police', 'žena', 'Jana', 'vrána', 'brána', 'stěna', 'pěna', 'hrana', 'ozvěna', 'běžela', 'křičela', 'seděla', 'mlčela', 'loďka', 'pára', 'jez', 'kámen', 'vítr', 'pes', 'kotě', 'zvon'];
/**
 * `leaves`: one of them goes away for good, the others stay; `closed`: all of them close their windows within 2.5 s of
 * their last letter; `back`: only one of them does; `crash`: all the windows just stop. Then (not with `leaves`) the project is opened again on all of them.
 */
export type How = 'leaves' | 'back' | 'closed' | 'crash';
export interface Ran {
  k: number;
  lost: string[];
  records: number;
  slips: boolean;
  differ: boolean;
  told: number;
  words: number;
  /** Records made only once it was opened again. */
  more: number;
  /** Those of them that say nothing new. */
  needless: string[];
  say: string;
  /** Opened once more: what changed, or was said again. */
  again: string[];
}

const wordsIn = (t: string) => t.split(/[^\p{L}]+/u);
/** One random run: two or three people, one to three writings, slips put right, a connection lost. */
export const one = (k: number, how: How): Ran => {
  let seed = 101 + k * 7727;
  const rnd = (m: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * m);
  for (let i = 0; i < 5; i++) rnd(2);
  const clock = new Clock();
  const people = 2 + rnd(2);
  const most = [60, 200, 600, 1500, 4000][rnd(5)];
  const ids = [[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1], [1, 3, 2], [2, 1, 3]][rnd(6)].slice(0, people);
  let all = opened(ids.map((id) => new Device(clock, id, () => 20 + rnd(most), rnd(2) > 0, () => 0)), FIELDS[rnd(FIELDS.length)], TEXT);
  const list = [...WORDS];
  const word = () => (rnd(9) === 0 ? ['a', 'u', 'se'][rnd(3)] : list.splice(rnd(list.length), 1)[0]);
  const base = TEXT.split(' ');
  const typed: string[][] = all.map(() => []);
  const seen = all.map(() => new Set<string>());
  const log: string[] = [];
  const takenOut = new Set<string>();
  const shared = base[2 + rnd(base.length - 3)];
  const ends = all.map(() => 0);
  const rounds = 1 + rnd(3);
  let start = 0;
  for (let r = 0; r < rounds; r++) {
    const gap = r ? [200, 3_000, 9_000, 25_000][rnd(4)] : 0;
    start += gap;
    let longest = 0;
    all.forEach((d, i) => {
      if (r && rnd(5) === 0) return;
      const near = rnd(2) ? shared : base[1 + rnd(base.length - 1)];
      const words = Array.from({ length: 1 + rnd(3) }, word);
      const slips = rnd(3);
      const keys: string[] = [];
      const wordEnds = new Map<number, string>();
      for (const w of words) {
        const cs = [...` ${w}`];
        cs.forEach((c, j) => {
          if (j && slips && rnd(slips === 1 ? 14 : 5) === 0) keys.push(['x', 'q', 'y'][rnd(3)], '<');
          keys.push(c);
        });
        // (Now and then another word instead of the whole one.)
        if (rnd(10) === 0) {
          for (const _ of cs) keys.push('<');
          const z = word();
          keys.push(...` ${z}`);
          typed[i].push(z);
          wordEnds.set(keys.length - 1, z);
        } else {
          typed[i].push(w);
          wordEnds.set(keys.length - 1, w);
        }
      }
      let at = start + rnd(1_200);
      clock.at(at, () => d.does(() => {
        const j = d.text.indexOf(near);
        d.caret = j < 0 ? d.text.length : j + near.length;
      }));
      for (const [q, c] of keys.entries()) {
        at += 90 + rnd(140);
        if (rnd(25) === 0) at += 400 + rnd(900);
        clock.at(at, () => d.does(() => {
          const was = wordsIn(d.text);
          d.key(c);
          // (Somebody else's word, whole before their eyes, taken out by their own Backspace: an ordinary edit, D-283.)
          if (c === '<') for (const x of was) if (!typed[i].includes(x) && !d.text.includes(x)) takenOut.add(x);
          const w = wordEnds.get(q);
          if (w && wordsIn(d.text).includes(w)) seen[i].add(w);
        }));
      }
      ends[i] = Math.max(ends[i], at);
      longest = Math.max(longest, at - start);
      log.push(`${r}/${ids[i]} „${near}“: ${keys.join('')}`);
    });
    start += longest;
  }
  if (rnd(3) === 0) {
    const o = rnd(start + 1);
    all[rnd(people)].off = [o, o + 500 + rnd(rnd(3) ? 6_000 : 60_000)];
  }
  const texts = (from: Device[]) => from.flatMap((d) => [d.text, ...d.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])]);
  const missing = (from: Device[]) => missingIn(texts(from));
  const missingIn = (t: string[]) => {
    // (Somebody's word inside another's: both are there.)
    const has = (w: string) => t.some((x) => x.includes(w)) || [...w].some((_, i) => i > 0 && t.some((x) => new RegExp(`${w.slice(0, i)}.{1,40}${w.slice(i)}`, 'u').test(x)));
    return typed.flatMap((ws, i) => ws.filter((w) => w.length > 2 && seen[i].has(w) && !takenOut.has(w) && !has(w)).map((w) => `${ids[i]}:${w}`));
  };
  let more = 0;
  let again: string[] = [];
  let old = new Set<string>();
  if (how === 'leaves' || how === 'back') {
    const gone = rnd(3) ? rnd(people) : -1;
    if (gone >= 0) clock.at(ends[gone] + PUSH_MS + 20 + [0, 100, 800, 3_000, 8_000][rnd(5)], () => void (all[gone].closed = true));
    clock.run();
    const had = Math.max(...all.map((d) => d.open.length));
    old = new Set(all.flatMap((d) => d.open.map((c) => c.id)));
    if (how === 'leaves') all = all.filter((_, i) => i !== gone);
    else if (gone >= 0) {
      all[gone].close();
      all[gone] = all[gone].reopen(all[gone].e.doc.clientID + 10);
      clock.run();
      more = Math.max(...all.map((d) => d.open.length)) - had;
    }
  } else {
    all.forEach((d, i) => clock.at(ends[i] + PUSH_MS + 20 + rnd(2_300), () => d.close(how === 'crash', k % 2 > 0)));
    clock.run();
    all.forEach((d, i) => (all[i] = d.reopen(d.e.doc.clientID + 10)));
    // (Nothing but what was left when they closed: the first look at it.)
    const had = Math.max(...all.map((d) => d.open.length));
    old = new Set(all.flatMap((d) => d.open.map((c) => c.id)));
    clock.run();
    more = Math.max(...all.map((d) => d.open.length)) - had;
    const before = all.map((d) => [d.text, ...d.records()].join());
    all.forEach((d) => d.close());
    all.forEach((d, i) => (all[i] = d.reopen(d.e.doc.clientID + 10)));
    clock.run();
    again = all.flatMap((d, i) => [...([d.text, ...d.records()].join() === before[i] ? [] : ['other records']), ...d.told]);
    all.forEach((d) => (d.told = []));
  }
  const lost = missing(all);
  // Records made when it was opened again that have no word of anybody's that is nowhere else.
  const parts = (x: Device, but?: string) => [x.text, ...x.open.flatMap((c) => (c.id === but ? [] : [c.kept ?? '', c.other ?? '']))];
  const needless = old.size || how !== 'leaves' ? all[0].open.filter((c) => !old.has(c.id) && missingIn(parts(all[0], c.id)).length <= missingIn(parts(all[0])).length) : [];
  const open = all[0].open;
  return {
    k,
    lost,
    records: Math.max(0, ...all.map((d) => d.open.length)),
    slips: all.some((d) => d.open.some((c) => /[xqy]/.test(`${c.kept} ${c.other}`))),
    differ: all.some((d) => d.text !== all[0].text || d.records().join() !== all[0].records().join()),
    told: Math.max(...all.map((d) => d.told.length)),
    words: seen.reduce((s, x) => s + x.size, 0),
    more,
    again,
    needless: needless.map((c) => c.id),
    say: `${k} ${ids.join('/')} ${most} ${log.join(' ¦ ')} => ${JSON.stringify(all[0].text)}${open.map((c) => ` ${c.id.slice(-6)}${old.has(c.id) ? '' : '*'}[${c.kept} | ${c.other}]`).join('')}`,
  };
};

/** Looks through random runs for so long; what is lost is printed (`NOTE`). */
export const search = (how: How, from: number, ms: number, most = Infinity) => {
  const t0 = performance.now();
  const sum = { runs: 0, lost: 0, records: 0, told: 0, slips: 0, differ: 0, errors: 0, more: 0, needless: 0, again: 0 };
  let [shown, needy] = [0, 0];
  for (let k = from; performance.now() - t0 < ms && k < from + most; k++) {
    sum.runs++;
    try {
      const r = one(k, how);
      sum.lost += Number(r.lost.length > 0);
      sum.records += r.records;
      sum.told += r.told;
      sum.slips += Number(r.slips);
      sum.differ += Number(r.differ);
      sum.more += r.more;
      sum.again += Number(r.again.length > 0);
      sum.needless += r.needless.length;
      if (r.needless.length && r.more > 0 && needy++ < 4) console.log(`NOTE ${how} needless ${r.needless.map((x) => x.slice(-6)).join()} ${r.say}`);
      if ((r.lost.length || r.differ || r.again.length) && shown++ < 40) console.log(`NOTE ${how} ${r.lost.length ? `lost ${r.lost.join()}` : r.differ ? 'differ' : `again ${r.again.join('; ')}`} ${r.say}`);
    } catch (e) {
      sum.errors++;
      console.log(`NOTE ${how} ${k} error ${(e as Error).message}`);
    }
  }
  console.log(`NOTE ${how} from ${from}: ${JSON.stringify(sum)}`);
};
