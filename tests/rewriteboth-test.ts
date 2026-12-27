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
  /** Puts the paragraph at the end of the script. */
  move() {
    const p = this.p.blocks.find((b) => b.id === 'p')!;
    this.p.blocks = [...this.p.blocks.filter((b) => b !== p), p];
    this.push();
  }
  stash() {
    const b = this.p.blocks.find((x) => x.id === 'p')!;
    this.p.stash = { items: [{ id: 'sp', title: '', at: 1, o: 1 }], paras: [{ id: 'p', s: 'sp', type: b.type, text: b.text, o: 0 }] } as unknown as Project['stash'];
    this.p.blocks = this.p.blocks.filter((x) => x !== b);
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
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, ...[['p', WAS], ['y', 'Prší.'], ['z', 'Konec.']].map(([id, text]): Block => ({ id, type: 'action', text }))]);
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
// Heard of one who cleared the text of a third one, which is still on the way: which one holds is not known yet, this one
// stays. (By what is here it would give way; with the third one's it holds.)
{
  const [a, b, c] = start([3, 1, 4]);
  a.text(TEXTS[0]);
  c.text(TEXTS[2]);
  take(c, b);
  const own: Uint8Array[] = [];
  b.e.doc.on('update', (u: Uint8Array, o: unknown) => void (o === REMOTE_ORIGIN || own.push(u)));
  b.text('');
  for (const u of own) put(u, a);
  a.read();
  eq('a third one still on the way: the text stays', [a.now, a.open.length], [TEXTS[0], 0]);
  settle([a, b, c]);
  eq('… and holds', [a, b, c].map((d) => [d.now, d.open.some((x) => x.other === TEXTS[0])]), Array(3).fill([TEXTS[0], false]));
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

const show = (devs: readonly Dev[]) => devs.map((d) => [d.now, d.open.map((c) => [c.kept, c.other])]);
const same = (devs: readonly Dev[]) => devs.every((d) => JSON.stringify(show([d])) === JSON.stringify(show([devs[0]])));
/** For every order of the client numbers: what is wrong. */
const each3 = (name: string, f: (devs: Dev[]) => string, ids: readonly number[] = [1, 2, 3]) =>
  eq(name, orders(ids).map((o) => {
    const w = f(start(o));
    return w && `${o.join('')}: ${w}`;
  }).filter(Boolean).slice(0, 3), []);

// The paragraph moved by a third one who has both of the texts, or only one; everybody hears of it all at once.
for (const both of [true, false]) for (const edited of [false, true]) each3(`moved by one who has ${both ? 'both texts' : 'one of them'}${edited ? ', edited' : ''}`, (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(a, c);
  if (both) take(b, c);
  const eva = edited && c.now.includes('Eva spí.') ? 'Eva spí dobře.' : TEXTS[0];
  if (eva !== TEXTS[0]) c.text(c.now.replace('Eva spí.', eva));
  c.move();
  const [toA, toB] = [diff(c, a), diff(c, b)];
  const [ab, ba] = [diff(a, b), diff(b, a)];
  put(ba, a), put(toA, a), put(ab, b), put(toB, b);
  settle(devs);
  if (!edited) return wrong(devs, TEXTS.slice(0, 2));
  const all = [devs[0].now, ...devs[0].open.map((x) => String(x.other))].join(' ');
  return same(devs) && a.now.trim() && (both || a.now === eva) && /Eva/.test(all) && /dobře/.test(all) && /Jan volá\./.test(all) ? '' : JSON.stringify(show(devs));
});
// Put into the stash by one who has both of the texts, or only one: each is there or in the list, no record of a text with itself.
for (const both of [true, false]) each3(`put into the stash by one who has ${both ? 'both texts' : 'one of them'}`, (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(a, c);
  if (both) take(b, c);
  c.stash();
  const [toA, toB] = [diff(c, a), diff(c, b)];
  const [ab, ba] = [diff(a, b), diff(b, a)];
  put(ba, a), put(toA, a), put(ab, b), put(toB, b);
  settle(devs);
  const at = devs.map((d) => d.p.stash?.paras.find((x) => x.id === 'p')?.text ?? '');
  const all = [at[0], ...a.open.map((x) => String(x.other))];
  return same(devs) && at.every((x) => x === at[0]) && TEXTS.slice(0, 2).every((t) => all.some((x) => x.includes(t))) && a.open.every((x) => x.kept !== x.other) ? '' : JSON.stringify([at, show(devs)]);
});
// One of them put the old text back before hearing of the other one: that one's text holds, nothing is told.
each3('written over and taken back × written over', (devs) => {
  const [a, b] = devs;
  a.text(TEXTS[0]);
  a.text(WAS);
  b.text(TEXTS[1]);
  settle(devs);
  return same(devs) && a.now === TEXTS[1] ? '' : JSON.stringify(show(devs));
});
// Typed into another one's new text, which gives way (or holds): told as a whole, no loose words.
each3('typed into the text of another one who writes over', (devs) => {
  const [a, c, d] = devs;
  a.text(TEXTS[0]);
  c.text(TEXTS[2]);
  take(a, d);
  d.text('Eva tiše spí.');
  take(c, d);
  settle(devs);
  const others = d.open.map((x) => String(x.other));
  return same(devs) && (d.now === TEXTS[2] ? others.includes('Eva tiše spí.') && others.every((x) => x === 'Eva tiše spí.' || x === TEXTS[0]) : d.now === 'Eva tiše spí.' && others.join() === TEXTS[2]) ? '' : JSON.stringify(show(devs));
});
// Two of three write the same words.
for (const one of [false, true]) each3(`the same by two, another text by the third one, ${one ? 'one by one' : 'all at once'}`, (devs) => {
  [0, 1, 0].forEach((t, i) => devs[i].text(TEXTS[t]));
  if (one) for (const x of devs) for (const y of devs) if (x !== y) take(x, y);
  settle(devs);
  return wrong(devs, TEXTS.slice(0, 2));
});
// … while the third one clears it: nothing stands there, the text is in the list.
each3('the same by two, cleared by the third one', (devs) => {
  const [a, b, c] = devs;
  a.text('');
  for (const d of [b, c]) d.text(TEXTS[0]);
  const u = [diff(a, b), diff(c, b), diff(a, c), diff(b, c)];
  put(u[0], b), put(u[1], b), put(u[2], c), put(u[3], c);
  b.read(), c.read();
  settle(devs);
  return same(devs) && a.now === '' && a.open.length === 1 && a.open[0].other === TEXTS[0] && viewConflict(a.p, a.open[0]).canUseOther ? '' : JSON.stringify(show(devs));
});
// The one that gave way goes on in the text that holds; then a third one comes, offline all the time.
each3('typed into the text that holds, then a third one', (devs) => {
  const [a, c, d] = devs;
  c.text(TEXTS[2]);
  d.text(TEXTS[1]);
  a.text(TEXTS[0]);
  settle([c, d]);
  const loser = c.now === TEXTS[2] ? d : c;
  const now = c.now.replace(' ', ' dnes ');
  loser.text(now);
  settle([c, d]);
  settle(devs);
  const last = a.open.find((x) => x.other === (a.now === now ? TEXTS[0] : now));
  return same(devs) && [now, TEXTS[0]].includes(a.now) && last && last.kept === a.now && viewConflict(a.p, last).canUseOther && a.open.length === 2 ? '' : JSON.stringify(show(devs));
});
// Letter by letter, each read at once by the other one.
for (const ids of [[1, 2], [2, 1]]) {
  const [a, b] = start(ids);
  a.text(TEXTS[0]);
  const sent: Uint8Array[] = [];
  b.e.doc.on('update', (u: Uint8Array) => void sent.push(u));
  for (let n = 1; n <= TEXTS[1].length; n++) b.text(TEXTS[1].slice(0, n));
  for (const u of sent) put(u, a), a.read();
  settle([a, b]);
  eq(`${ids.join('')}: heard letter by letter`, wrong([a, b], TEXTS.slice(0, 2)), '');
}
// Written over before, everybody knows that: an edit within a word × the paragraph moved is no conflict.
for (const crossed of [false, true]) each3(`written over ${crossed ? 'by two at once' : 'twice'} long ago, then edited × moved`, (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  if (!crossed) settle(devs);
  b.text('Petr spa u okna x.');
  settle(devs);
  const had = a.open.length;
  if (a.now !== 'Petr spa u okna x.') a.text('Petr spa u okna x.');
  settle(devs);
  clock += 600_000;
  b.text('Petr spala u okna xyy.');
  c.move();
  settle(devs);
  return same(devs) && a.now === 'Petr spala u okna xyy.' && a.open.length === had ? '' : JSON.stringify(show(devs));
});
// Written over, cleared by one who read that, written again – and another one who wrote over at the very start.
each3('written again after it was cleared × written over', (devs) => {
  const [a, c, d] = devs;
  a.text(TEXTS[0]);
  c.text(TEXTS[2]);
  take(c, d);
  d.text('');
  take(d, c);
  c.text(TEXTS[2]);
  settle(devs);
  return wrong(devs, [TEXTS[0], TEXTS[2]]);
});
// The one whose text gives way never comes back: nothing is missing.
each3('one of them never comes back', (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(a, c), take(a, b), take(b, c);
  settle([b, c]);
  const all = [b.now, ...b.open.map((x) => String(x.other))];
  return same([b, c]) && b.now.trim() && TEXTS.slice(0, 2).every((t) => all.filter((x) => x.includes(t)).length === 1) ? '' : JSON.stringify(show([b, c]));
});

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
