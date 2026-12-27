// Two (three) people write the same whole paragraph over at once (#750, D-200): one of the new texts stays in the
// script, the same one everywhere; each of the others is in one record that says which text stayed, and „Použít druhou“
// puts it there. Every order of the messages, all at once and one by one, a restart, either order of the client numbers.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { type AncestorRow, watchOverwrites } from '../src/cloud/overwrites';
import { resolveConflict, viewConflict } from '../src/conflicts';
import { type Block, newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
let clock = 1_800_000_000_000;
Date.now = () => clock;

const WAS = 'Petr jde ven.';
class Dev {
  e!: SyncEngine;
  p: Project = newProject([]);
  readonly rows = new Map<string, AncestorRow>();
  constructor(public client: number) {
    this.start();
  }
  private start() {
    this.e = new SyncEngine();
    this.e.doc.clientID = this.client;
    const h = watchOverwrites(this.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => this.rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => this.rows.delete(i)) });
    h.ancestors.load([...this.rows.values()]);
    h.ancestors.wroteAs(this.client);
  }
  /** The app closed and opened again: another client number, what waited to be read is read. */
  restart() {
    const state = Y.encodeStateAsUpdate(this.e.doc);
    this.client = (this.client * 7) % 101; // (above or below the others)
    this.start();
    Y.applyUpdate(this.e.doc, state, 'local copy');
    this.read();
  }
  read() {
    this.p = clone(this.e.read(this.p));
  }
  push() {
    this.e.pushBlocks(this.p.blocks, new Map(), () => this.p.alts);
    this.e.pushData(this.p);
  }
  get now() {
    return this.p.blocks.find((b) => b.id === 'p')?.text ?? '-';
  }
  text(t: string) {
    this.p.blocks.find((b) => b.id === 'p')!.text = t;
    this.push();
  }
  get open() {
    return (this.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  }
}
const diff = (from: Dev, to: Dev) => Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc));
const put = (u: Uint8Array, to: Dev) => Y.applyUpdate(to.e.doc, u, REMOTE_ORIGIN);
const take = (from: Dev, to: Dev) => (put(diff(from, to), to), to.read());
const start = (ids: readonly number[]): Dev[] => {
  const devs = ids.map((c) => new Dev(c));
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, ...[['p', WAS], ['z', 'Konec.']].map(([id, text]): Block => ({ id, type: 'action', text }))]);
  devs[0].e.seed(p);
  devs[0].e.pushData(p);
  for (const x of devs) {
    if (x !== devs[0]) put(diff(devs[0], x), x);
    x.read();
  }
  return devs;
};
/** Everything to everybody, then two minutes later once more. */
const settle = (devs: readonly Dev[]) => {
  for (let i = 0; i < 8; i++) {
    if (i === 4) clock += 120_000;
    for (const x of devs) for (const y of devs) if (x !== y) put(diff(x, y), y);
    for (const x of devs) x.read();
  }
};
/** What is wrong once everybody has everything; '' = one of `texts` in the script, each of the others in one record. */
const wrong = (devs: readonly Dev[], texts: readonly string[]): string => {
  const [a] = devs;
  if (devs.some((d) => JSON.stringify([d.p.blocks, d.p.mergeConflicts]) !== JSON.stringify([a.p.blocks, a.p.mergeConflicts]))) return `not the same: ${JSON.stringify(devs.map((d) => [d.now, d.open.map((c) => [c.kept, c.other])]))}`;
  const all = JSON.stringify([a.now, a.open.map((c) => [c.kept, c.other])]);
  if (!texts.includes(a.now)) return `in the script ${all}`;
  const others = texts.filter((t) => t !== a.now);
  if (JSON.stringify(a.open.map((c) => String(c.other)).sort()) !== JSON.stringify([...others].sort())) return `records ${all}`;
  for (const c of a.open) {
    if (c.kept !== a.now || !viewConflict(a.p, c).canUseOther) return `cannot be used: ${all}`;
    const p = clone(a.p);
    if (!resolveConflict(p, c.id, 'other').ok || p.blocks.find((b) => b.id === 'p')!.text !== c.other) return `was not used: ${all}`;
  }
  return '';
};
const orders = <T>(l: readonly T[]): T[][] => (l.length < 2 ? [[...l]] : l.flatMap((x, i) => orders([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));
const TEXTS = ['Eva spí.', 'Jan volá.', 'Kdo tam je?'];
/** How a text is written over: at once, letter by letter from the first one, or cleared and then written. */
const WAYS: Record<string, (d: Dev, t: string) => void> = {
  'at once': (d, t) => d.text(t),
  typed: (d, t) => [1, 3, t.length].forEach((n) => d.text(t.slice(0, n))),
  'cleared first': (d, t) => ['', t.slice(0, 2), t].forEach((x) => d.text(x)),
};

for (const n of [2, 3]) for (const [way, write] of Object.entries(WAYS)) for (const readBetween of [true, false]) for (const again of [false, true]) {
  const bad: string[] = [];
  let runs = 0;
  // (One who only reads is there too.)
  for (const ids of orders([1, 2, 3].slice(0, n))) for (const reader of [0, 9]) {
    const pairs = ids.flatMap((_, i) => ids.flatMap((_, j) => (i === j ? [] : [[i, j]])));
    const list = n === 2 ? orders(pairs) : orders(pairs).filter((_, i) => i % 24 === ids[0]);
    for (const order of list) {
      runs++;
      const devs = start(reader ? [...ids, reader] : ids);
      const own = devs.slice(0, n);
      own.forEach((d, i) => write(d, TEXTS[i]));
      // What each wrote, sent before it heard of the others.
      const sent = own.map((d, i) => diff(d, own[(i + 1) % n]));
      if (reader) for (const [i] of order.slice(0, n)) (put(sent[i], devs[n]), devs[n].read());
      for (const [i, j] of order) {
        put(sent[i], own[j]);
        if (readBetween) own[j].read();
        // (Closed just as it came, not read yet, and opened again.)
        if (again && j === order[0][1]) own[j].restart();
      }
      own.forEach((d) => d.read());
      settle(devs);
      const w = wrong(devs, TEXTS.slice(0, n));
      if (w) bad.push(`${ids.join('')}${reader ? ' with a reader' : ''}, ${order.map((x) => x.join('→')).join(' ')}: ${w}`);
    }
  }
  eq(`${n} write over, ${way}, ${readBetween ? 'one by one' : 'read all at once'}${again ? ', one of them starts again' : ''} (${runs > 0})`, [bad.length, bad.slice(0, 2)], [0, []]);
}

// One is not here yet: until it has read, both are in the script, nothing is taken out by guess.
for (const ids of [[1, 2], [2, 1]]) {
  const [a, b] = start(ids);
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(a, b);
  const there = TEXTS.slice(0, 2).map((t) => b.now.includes(t) || b.open.some((c) => c.other === t));
  eq(`${ids.join('')}: heard by one of the two only, both texts are there`, there, [true, true]);
  settle([a, b]);
  eq('… then one', wrong([a, b], TEXTS.slice(0, 2)), '');
}
// Heard of one who knew of a third one, whose own words are still on the way: which text holds is not known yet, both
// stay. (By what is here the one heard of would hold; with the third one's it is the other one.)
{
  const [a, b, c] = start([3, 1, 4]);
  a.text(TEXTS[0]);
  c.text(TEXTS[2]);
  take(c, b);
  const own: Uint8Array[] = [];
  b.e.doc.on('update', (u: Uint8Array, o: unknown) => void (o === REMOTE_ORIGIN || own.push(u)));
  b.text(TEXTS[1]);
  for (const u of own) put(u, a);
  a.read();
  eq('a third one still on the way: both texts stay', [TEXTS.slice(0, 2).map((t) => a.now.includes(t)), a.open.length], [[true, true], 0]);
  settle([a, b, c]);
  eq('… then one', [wrong([a, b, c], TEXTS.slice(0, 2)), a.now], ['', TEXTS[0]]);
}
// The same words by both: once in the script, nothing to choose from.
for (const ids of [[1, 2], [2, 1]]) {
  const devs = start(ids);
  for (const d of devs) d.text(TEXTS[0]);
  settle(devs);
  eq(`${ids.join('')}: the same text by both`, devs.map((d) => [d.now, d.open.length]), [[TEXTS[0], 0], [TEXTS[0], 0]]);
}
// As before (D-200): one edits and the other one writes over, or clears.
for (const ids of [[1, 2], [2, 1]]) for (const now of [TEXTS[0], '']) {
  const [a, b] = start(ids);
  a.text(now);
  b.text('Petr jde pomalu ven.');
  settle([a, b]);
  eq(`${ids.join('')}: edited × ${now ? 'written over' : 'cleared'}`, [a, b].map((d) => [d.now, d.open.map((c) => [c.kept, c.other])]), Array(2).fill([now, [[now, 'Petr jde pomalu ven.']]]));
}
// … and written over × cleared.
for (const ids of [[1, 2], [2, 1]]) {
  const [a, b] = start(ids);
  a.text('');
  b.text(TEXTS[1]);
  settle([a, b]);
  eq(`${ids.join('')}: written over × cleared`, [a, b].map((d) => [d.now, d.open.map((c) => c.other)]), Array(2).fill(['', [TEXTS[1]]]));
}

/**
 * Up to four people write over what they see, at any time, messages in any order, apps closed: nobody ever writes into
 * another one's text, so at the end exactly one text is there – and every other one was written over by somebody who had
 * it on the screen, or is in the list.
 */
const random = (seed: number): string => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  const n = 2 + int(3);
  const devs = start([11, 22, 33, 44].slice(0, n).map((c) => [R(), c]).sort((x, y) => x[0] - y[0]).map(([, c]) => c));
  const wrote: string[] = [];
  const known = new Set<string>();
  const log: string[] = [devs.map((d) => d.client).join()];
  const queue: { u: Uint8Array; to: Dev }[] = [];
  for (let i = 4 + int(12); i > 0; i--) {
    clock += 1000;
    const op = R();
    const d = devs[int(n)];
    if (op < 0.4 && wrote.length < 6) {
      const t = [...TEXTS, 'Zvoní telefon', 'Bouřka!', 'Ticho'][wrote.length];
      for (const x of wrote) if (d.now.includes(x)) known.add(x);
      wrote.push(t);
      log.push(`${d.client} „${d.now}“ = ${t}`);
      if (R() < 0.2) d.text('');
      d.text(t);
    } else if (op < 0.5) {
      log.push(`${d.client} starts again`);
      d.restart();
    } else if (op < 0.6 && queue.length) {
      const [q] = queue.splice(int(queue.length), 1);
      log.push(`late to ${q.to.client}`);
      put(q.u, q.to);
      if (R() < 0.7) q.to.read();
    } else {
      const to = devs.filter((x) => x !== d)[int(n - 1)];
      if (R() < 0.25) queue.push({ u: diff(d, to), to });
      else {
        const reads = R() < 0.75;
        log.push(`${d.client} ⇒ ${to.client}${reads ? '' : ' (unread)'}`);
        put(diff(d, to), to);
        if (reads) to.read();
      }
    }
  }
  for (const d of devs) d.read();
  settle(devs);
  const [a] = devs;
  const why = devs.some((d) => d.now !== a.now || JSON.stringify(d.p.mergeConflicts) !== JSON.stringify(a.p.mergeConflicts)) ? 'not the same'
    : wrote.length && !wrote.includes(a.now) ? 'not one text'
      : wrote.find((t) => t !== a.now && !known.has(t) && !a.open.some((c) => String(c.other).includes(t))) ? 'lost' : '';
  return why && `${why}: seed ${seed}: ${log.join(' ; ')} ⇒ ${JSON.stringify([devs.map((d) => d.now), a.open.map((c) => [c.kept, c.other])])}`;
};
{
  const [from, count] = [1, 1500];
  const bad = Array.from({ length: count }, (_, i) => random((from + i) * 15_485_863)).filter(Boolean);
  const kinds: Record<string, number> = {};
  for (const x of bad) kinds[x.split(':')[0]] = (kinds[x.split(':')[0]] ?? 0) + 1;
  eq('random orders: one text in the script, none missing', [kinds, bad.sort((x, y) => x.length - y.length).slice(0, 6)], [{}, []]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
