// Random orders of edits of the script by two and three people (#577 with #614, fixed seeds): written, taken away,
// split, joined, moved, put into the stash, written over, deleted – also over what has not been read yet. With emoji
// and without: the copies end the same, no emoji is ever broken, and no word is lost without a record.
// A letter twice is a known limit when two have taken steps back, or somebody has split and somebody taken back,
// deleted nearly all of a line or switched alternates (D-238): it is counted and printed, it fails nothing. The seeds are fixed: every run is the same.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { cycleAlt } from '../src/alts';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const BAD = /[\ud800-\udfff]|\ufffd/u; // (with `u` only a lone half matches)
// The same first half (😀 😁 👍 👩), the same second half (😀 U+1F600, U+1FA00), a skin tone, a flag, a family.
const PICS = ['😀', '😁', '👍', '\u{1FA00}', '👍🏽', '🇨🇿', '👩‍👩‍👧'];
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

class Person {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  /** Its script before its last step (Zpět). */
  was: Block[] | null = null;
  /** Letters it took away and did not bring back. */
  readonly gone = new Set<string>();
  constructor(
    readonly client: number,
    /** With the formatting, as the app sends it (the ids of the characters are known then). */
    readonly marks: boolean,
  ) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  read() {
    this.p = clone(this.e.read(this.p));
    this.was = null;
  }
  push() {
    this.e.pushBlocks(this.p.blocks, this.marks ? new Map() : undefined, () => this.p.alts);
    this.e.pushData(this.p);
  }
}
const give = (from: Person, to: Person) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const shown = (p: Project) => JSON.stringify([p.blocks.map((b) => [b.id, b.text]), (p.stash?.paras ?? []).map((x) => [x.id, x.text]).sort(), (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.id, c.other]).sort(), (p.alts ?? []).map((a) => [a.id, a.b, a.type, a.text]).sort()]);
const everywhere = (p: Project) =>
  [...p.blocks.map((b) => b.text), ...(p.stash?.paras ?? []).map((x) => x.text), ...(p.alts ?? []).map((a) => a.text), ...(p.mergeConflicts ?? []).filter((c) => c.state === 'open').flatMap((c) => [String(c.kept ?? ''), String(c.other ?? '')])].join('\n');
const LETTER = /[\u4e00-\u9fff]/g;

/** Seeds that ended with a letter twice. */
const twice: number[] = [];
type Bad = { why: string; log: string; s: number };
const run = (seed: number, people: number, emoji: boolean, trace?: (s: string) => void, alts = false, over = false): Bad | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  let next = 0x4e00;
  let ids = 0;
  const letter = () => String.fromCharCode(next++);
  const bit = () => letter() + (emoji && R() < 0.6 ? PICS[int(PICS.length)] : '');
  const words = (n: number) => Array.from({ length: n }, bit).join('');
  const all = [1, 2, 3].slice(0, people).sort(() => R() - 0.5).map((c) => new Person(c, seed % 2 === 0));
  const start = newProject([{ id: 's', type: 'scene', text: `INT. ${words(2)}` }, ...['a', 'b', 'c', 'd'].map((id): Block => ({ id, type: 'action', text: words(4) }))]);
  // Two alternates of each paragraph, switched as one more kind of step (#619).
  if (alts) start.alts = ['a', 'b', 'c', 'd'].flatMap((b) => [0, 1].map((o) => ({ id: `${b}${o}`, b, type: 'action' as const, text: words(3), at: 1, o })));
  all[0].e.seed(start);
  all[0].e.pushData(start);
  for (const x of all) {
    if (x !== all[0]) give(all[0], x);
    x.read();
  }
  /** Taken away by someone who had it on the screen. */
  const known = new Set<string>();
  const forget = (w: Person, t: string) => (t.match(LETTER) ?? []).forEach((c) => (known.add(c), w.gone.add(c)));
  /** Split by anybody, nearly all of a line deleted, alternates switched; put into the stash (a value, no shared text). */
  let [split, nearly, switched, stashed] = [false, false, false, false];
  /** Who has taken a step back. */
  const undid = new Set<Person>();
  // Without a paragraph taken elsewhere whole (two people doing that differently get it in both places), and nothing
  // written over what is not read yet (a split over it cannot say what it took).
  const once = seed % 3 === 0;
  /** Taken away and brought back by the same one. */
  const back = new Set<string>();
  const log: string[] = [start.blocks.map((b) => `${b.id}=${b.text}`).join(' ')];
  /** Places between whole characters. */
  const cuts = (t: string) => [...t].reduce((o, c) => [...o, o[o.length - 1] + c.length], [0]);
  for (let i = 0; i < 6 + int(10); i++) {
    const w = all[int(people)];
    const { blocks } = w.p;
    const n = blocks.length > 1 ? 1 + int(blocks.length - 1) : -1;
    const b = blocks[n];
    const op = R();
    const did = (s: string) => {
      w.push();
      log.push(`${w.client} ${s} → ${blocks.slice(1).map((x) => `${x.id}=${x.text}`).join(' ')}`);
    };
    if (op < 0.4 || !b) {
      const v = all.filter((x) => x !== w)[int(people - 1)];
      give(w, v);
      const reads = once || R() < 0.7; // (else its next edit is over what it has not read)
      if (reads) v.read();
      log.push(`${w.client} ⇒ ${v.client}${reads ? '' : ' (nečte)'}`);
      continue;
    }
    const { was } = w;
    if (was && R() < 0.15) {
      w.was = null;
      const stay = new Set(was.map((x) => x.text).join(''));
      forget(w, blocks.map((x) => x.text).join('').replace(LETTER, (c) => (stay.has(c) ? '' : c)));
      undid.add(w);
      // (Back, and nobody else took it away: it may not be lost. In the stash and the alternates it may today, D-238.)
      for (const c of stay) if (w.gone.delete(c) && !all.some((x) => x.gone.has(c))) back.add(c);
      w.p.blocks = was;
      w.push();
      log.push(`${w.client} vezme zpět → ${was.slice(1).map((x) => `${x.id}=${x.text}`).join(' ')}`);
      continue;
    }
    w.was = clone(blocks);
    if (alts && R() < 0.35) {
      w.was = null;
      const v = cycleAlt(w.p, b, R() < 0.5 ? 1 : -1, 1000 + i, `x${++ids}`);
      if (v) Object.assign(b, { type: v.type, text: v.text });
      if (v) switched = true;
      if (v) did(`přepne ${b.id}`);
      continue;
    }
    // (Whole paragraphs written over all the time, #750.)
    if (over && R() < 0.35) {
      forget(w, b.text);
      b.text = words(3);
      did(`přepíše ${b.id}`);
      continue;
    }
    const at = cuts(b.text);
    const [x, y] = [at[int(at.length)], at[int(at.length)]].sort((p, q) => p - q);
    if (op < 0.62) {
      const t = bit();
      b.text = b.text.slice(0, x) + t + b.text.slice(x);
      did(`píše ${t} do ${b.id}`);
    } else if (op < 0.72) {
      forget(w, b.text.slice(x, y));
      if ((b.text.length - y + x) * 5 <= b.text.length) nearly = true;
      b.text = b.text.slice(0, x) + (R() < 0.5 && emoji ? PICS[int(PICS.length)] : '') + b.text.slice(y);
      did(`maže ${x}-${y} v ${b.id}`);
    } else if (op < 0.8 && !once) {
      const [it] = blocks.splice(n, 1);
      blocks.splice(1 + int(blocks.length), 0, it);
      did(`přesune ${b.id}`);
    } else if (op < (once ? 0.9 : 0.86) && x > 0 && x < b.text.length) {
      split = true;
      blocks.splice(n + 1, 0, { id: `n${++ids}`, type: 'action', text: b.text.slice(x) });
      b.text = b.text.slice(0, x);
      did(`rozdělí ${b.id}`);
    } else if (op < 0.91 && n > 1 && !once) {
      blocks[n - 1].text += b.text;
      blocks.splice(n, 1);
      did(`spojí ${b.id} s předchozím`);
    } else if (op < 0.94) {
      forget(w, b.text);
      b.text = words(3);
      did(`přepíše ${b.id}`);
    } else if (op < 0.97 && !once) {
      forget(w, b.text);
      blocks.splice(n, 1);
      did(`smaže ${b.id}`);
    } else if (!once) {
      w.was = null;
      stashed = true;
      blocks.splice(n, 1);
      const s = `st${++ids}`;
      w.p.stash = { items: [...(w.p.stash?.items ?? []), { id: s, title: '', at: 1, o: ids } as never], paras: [...(w.p.stash?.paras ?? []), { id: b.id, s, type: b.type, text: b.text, o: 0 } as never] };
      did(`odloží ${b.id}`);
    }
  }
  // (With alternates: what waits a moment for the one it belongs to is told after it.)
  const real = Date.now;
  for (let i = 0; i < (alts ? 9 : 6); i++) {
    if (i === 6) Date.now = () => real() + 120_000;
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    for (const x of all) {
      x.read();
      trace?.(`${i}/${x.client}: ${shown(x.p)} gone ${Object.keys(x.e.doc.getMap('cgone').toJSON()).join()} pd ${JSON.stringify(x.e.doc.getMap('pd').toJSON())}`);
    }
  }
  Date.now = real;
  // Once everything is everywhere, nobody writes any more.
  const still = all.map((x) => Buffer.from(Y.encodeStateAsUpdate(x.e.doc)).toString('base64'));
  for (const x of all) for (const y of all) if (x !== y) give(x, y);
  for (const x of all) x.read();
  const bad = (why: string): Bad => ({ why, s: seed, log: `seed ${seed}: ${log.join(' ; ')} ⇒ ${all.map((x) => shown(x.p)).join(' | ')}` });
  if (all.some((x, i) => Buffer.from(Y.encodeStateAsUpdate(x.e.doc)).toString('base64') !== still[i])) return bad('píše dál');
  for (const x of all) {
    if (BAD.test(everywhere(x.p))) return bad('neplatný znak');
    if (shown(x.p) !== shown(all[0].p)) return bad('kopie se liší');
  }
  const there = everywhere(all[0].p);
  const lost = (c: string) => !there.includes(c) && (!known.has(c) || (back.has(c) && !alts && !stashed && !all.some((x) => x.gone.has(c))));
  for (let c = 0x4e00; c < next; c++) if (lost(String.fromCharCode(c))) return bad(`ztracené ${String.fromCharCode(c)}`);
  // Nothing twice: in the script and the stash together.
  const text = [...all[0].p.blocks, ...(all[0].p.stash?.paras ?? [])].map((x) => x.text).join('');
  const two = Array.from({ length: once ? next - 0x4e00 : 0 }, (_, i) => String.fromCharCode(0x4e00 + i)).filter((c) => text.split(c).length > 2);
  const may = undid.size > 1 || (split && (undid.size > 0 || nearly || switched));
  if (two.length && !may) return bad(`zdvojené ${two.join('')}`);
  if (two.length) twice.push(seed);
  return null;
};
/** The shortest failed ones, with how they went. */
const tellBad = (errs: Bad[], again: (s: number, trace: (t: string) => void) => void): string[] => {
  errs.sort((x, y) => Number(/^zdv/.test(x.why)) - Number(/^zdv/.test(y.why)) || x.log.length - y.log.length);
  for (const e of errs.slice(0, 1)) again(e.s, (t) => (e.log += `\n${t}`));
  return errs.slice(0, 12).map((e) => `${e.why} | ${e.log.slice(0, 9000)}`);
};
const kindsOf = (errs: readonly Bad[]) => {
  const kinds: Record<string, number> = {};
  for (const e of errs) kinds[e.why.split(' ')[0]] = (kinds[e.why.split(' ')[0]] ?? 0) + 1;
  return kinds;
};
// Orders that once lost something: by how many people, with emoji or without.
const KEPT: Record<string, number[]> = {
  no2: [
    209460, 1441260, 2415297, 2542001, 3793203, 3824879, 3927826, 6179013, 7823974, 8180329, 8322871, 10951979,
    14347875, 26286981, 38854461, 39797022, 42415247, 53202334, 53307063, 54563811, 108813433, 116458650, 117296482,
    127769382, 161177933, 182019004, 276170375, 341102355, 386450012, 393781042, 402683007,
  ],
  yes2: [
    1045310, 1156176, 1472936, 3141872, 3539795, 3603147, 4109963, 4965215, 5068162, 8940553, 11094521, 17280287,
    32465992, 33303824, 85982511, 90381129, 96541448, 145049667, 152904342, 185893977, 186941267, 193643923, 216684303,
    217626864, 230194344, 266116391, 266640036, 266954223, 279835890, 293136473, 330734184, 336703737, 345500973,
    372835242, 385402722, 94461041231, 3029167352, 81548554560,
  ],
  no3: [
    15841, 134626, 467224, 1235367, 1908482, 2003510, 3199279, 5281976, 6097633, 18537036, 71739368, 71948826,
    76452173, 92370981, 92789897, 123894410, 145154397, 180343341, 181390631, 191758802, 195633775, 198670916,
    204116824, 2065953331, 19682030080,
    // (a letter twice, D-238)
    885101832, 413307465, 11242736541, 59605086690,
    5150746770,
  ],
  yes3: [
    197978, 1172015, 2304432, 2732058, 3238874, 3658581, 4529671, 4751403, 5765035, 13359356, 27124814, 27525543,
    44195641, 49327362, 50584110, 59067159, 65246170, 66607647, 77918379, 83992661, 89543298, 94373283, 94989206,
    114099920, 123684952, 135205142, 150495576, 159502270, 174059601, 185160875,
    163763337, 5150746770, 6079249278, 17937462, 1801396677,
  ],
};
for (const emoji of [false, true]) {
  for (const [people, runs] of [[2, 1500], [3, 800]] as const) {
    const errs: Bad[] = [];
    const kept = KEPT[`${emoji ? 'yes' : 'no'}${people}`];
    for (const seed of [...kept, ...Array.from({ length: runs }, (_, i) => (i + 1) * 48_611 + people)]) {
      const e = run(seed, people, emoji);
      if (e) errs.push(e);
    }
    eq(`${people} people, ${emoji ? 'with emoji' : 'letters only'}: ${runs} random orders`, [kindsOf(errs), ...tellBad(errs, (s, t) => run(s, people, emoji, t))], [{}]);
  }
}
// … with alternates switched in between. (Of the letters twice seed 42849285 is the limit of D-219: the same one taken
// by two and split by one of them at once.)
for (const [people, runs] of [[2, 1200], [3, 800]] as const) {
  const errs = Array.from({ length: runs }, (_, i) => run((i + 1) * 60_013 + people, people, i % 4 === 0, undefined, true)).flatMap((e) => (e ? [e] : []));
  eq(`${people} people, alternates switched too: ${runs} random orders`, [kindsOf(errs), ...tellBad(errs, (s, t) => run(s, people, ((s - people) / 60_013 - 1) % 4 === 0, t, true))], [{}]);
}

// … with whole paragraphs written over all the time (#750).
for (const [people, runs] of [[2, 800], [3, 800]] as const) {
  const errs = Array.from({ length: runs }, (_, i) => run((i + 1) * 70_001 + people, people, i % 4 === 0, undefined, i % 5 === 0, true)).flatMap((e) => (e ? [e] : []));
  eq(`${people} people, written over whole all the time: ${runs} random orders`, [kindsOf(errs), ...tellBad(errs, (s, t) => run(s, people, ((s - people) / 70_001 - 1) % 4 === 0, t, ((s - people) / 70_001 - 1) % 5 === 0, true))], [{}]);
}

console.log(`NOTE ${twice.length} orders ended with a letter twice (a known limit, D-238): ${[...new Set(twice)].join(', ')}`);
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
