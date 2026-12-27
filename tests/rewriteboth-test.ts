// Two (three) people write the same whole paragraph over at once (#750): nothing is taken out, the new texts stay there one
// after another – every order of the messages, all at once and one by one, a restart, either order of the client numbers.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { type AncestorRow, watchOverwrites } from '../src/cloud/overwrites';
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
  alt(text: string) {
    this.p.alts = [...(this.p.alts ?? []), { id: 'x1', b: 'p', type: 'action', text, at: 1, o: 0 }];
    this.push();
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
const show = (devs: readonly Dev[]) => JSON.stringify(devs.map((d) => [d.now, d.open.map((c) => [c.kept, c.other])]));
const same = (devs: readonly Dev[]) => devs.every((d) => JSON.stringify([d.p.blocks, d.p.stash, d.p.alts, d.p.mergeConflicts]) === JSON.stringify([devs[0].p.blocks, devs[0].p.stash, devs[0].p.alts, devs[0].p.mergeConflicts]));
const times = (all: string, t: string) => all.split(t).length - 1;
/** What is wrong once everybody has everything; '' = the paragraph is made of `texts`, each once, and nothing is told. */
const wrong = (devs: readonly Dev[], texts: readonly string[]): string => {
  const now = devs[0].now;
  const fits = texts.every((t) => times(now, t) === 1) && now.length === texts.join('').length;
  return same(devs) && fits && !devs[0].open.length ? '' : show(devs);
};
const orders = <T>(l: readonly T[]): T[][] => (l.length < 2 ? [[...l]] : l.flatMap((x, i) => orders([...l.slice(0, i), ...l.slice(i + 1)]).map((r) => [x, ...r])));
const TEXTS = ['Eva spí.', 'Jan volá.', 'Kdo tam je?'];
/** How a text is written over: at once, letter by letter from the first one, or cleared and then written. */
const WAYS: Record<string, (d: Dev, t: string) => void> = {
  'at once': (d, t) => d.text(t),
  typed: (d, t) => [1, 3, t.length].forEach((n) => d.text(t.slice(0, n))),
  'cleared first': (d, t) => ['', t.slice(0, 2), t].forEach((x) => d.text(x)),
  // (The new words are of another client than the clearing.)
  'cleared, closed and opened, then written': (d, t) => (d.text(''), d.restart(), d.text(t)),
};
const pairsOf = (n: number) => [0, 1, 2].slice(0, n).flatMap((i) => [0, 1, 2].slice(0, n).flatMap((j) => (i === j ? [] : [[i, j]])));

for (const n of [2, 3]) for (const [way, write] of Object.entries(WAYS)) for (const readBetween of [true, false]) for (const again of [false, true]) {
  const bad: string[] = [];
  let runs = 0;
  // (One who only reads is there too.)
  for (const ids of orders([1, 2, 3].slice(0, n))) for (const reader of [0, 9]) {
    const all = orders(pairsOf(n));
    for (const order of n === 2 ? all : all.filter((_, i) => i % 24 === ids[0])) {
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
  eq(`${n} write over, ${way}, ${readBetween ? 'one by one' : 'read all at once'}${again ? ', one of them starts again' : ''}`, [runs > 0, bad.length, bad.slice(0, 2)], [true, 0, []]);
}

/** For every order of the client numbers: what is wrong. */
const each3 = (name: string, f: (devs: Dev[]) => string) =>
  eq(name, orders([1, 2, 3]).map((o) => {
    const w = f(start(o));
    return w && `${o.join('')}: ${w}`;
  }).filter(Boolean).slice(0, 3), []);

each3('one edits, the other one writes over or clears: as before (D-200)', () => {
  for (const ids of [[1, 2], [2, 1]]) for (const now of [TEXTS[0], '']) {
    const devs = start(ids);
    devs[0].text(now);
    devs[1].text('Petr jde pomalu ven.');
    settle(devs);
    if (!same(devs) || show([devs[0]]) !== JSON.stringify([[now, [[now, 'Petr jde pomalu ven.']]]])) return show(devs);
  }
  return '';
});
each3('one writes over, the other one clears: the new text stays', (devs) => {
  devs[0].text('');
  devs[1].text(TEXTS[1]);
  settle(devs);
  return wrong(devs, [TEXTS[1]]);
});
each3('cleared, another one writes there × written over', (devs) => {
  const [a, b, c] = devs;
  a.text('');
  take(a, c);
  c.text(TEXTS[2]);
  b.text(TEXTS[1]);
  settle(devs);
  return wrong(devs, [TEXTS[1], TEXTS[2]]);
});
each3('written over and taken back × written over: the old text does not come back', (devs) => {
  devs[0].text(TEXTS[0]);
  devs[0].text(WAS);
  devs[1].text(TEXTS[1]);
  settle(devs);
  return wrong(devs, [TEXTS[1]]);
});
for (const then of [TEXTS[0], TEXTS[2]]) each3(`written over, taken back and „${then}“ written × written over: one stays, the other one is told`, (devs) => {
  for (const t of [TEXTS[0], WAS, then]) devs[0].text(t);
  devs[1].text(TEXTS[1]);
  settle(devs);
  const all = [devs[0].now, ...devs[0].open.map((x) => String(x.other))];
  return same(devs) && devs[0].now.trim() && !all.some((x) => x.includes(WAS)) && [then, TEXTS[1]].every((t) => all.some((x) => x.includes(t))) ? '' : show(devs);
});
// The old text taken back and a word added – by the same one, by somebody else: an edit as any other (D-200).
for (const other of [false, true]) for (const first of [false, true]) each3(`taken back, a word added ${other ? 'by another one' : ''} × written over${first ? ', that heard of first' : ''}`, (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  a.text(WAS);
  const w = other ? c : a;
  if (other) take(a, c);
  b.text(TEXTS[1]);
  if (first) take(b, other ? a : c);
  w.text(w.now.replace('jde', 'jde pomalu'));
  settle(devs);
  return same(devs) && a.now === TEXTS[1] && a.open.length === 1 && a.open[0].other === 'Petr jde pomalu ven.' ? '' : show(devs);
});
// One of them writes over (clears) once more, not having heard of the other one yet: that one's text is there or told.
for (const then of [TEXTS[2], '']) for (const reads of [false, true]) for (const last of [false, true]) each3(`written over twice („${then}“) × written over, ${reads ? 'one by one' : 'at once'}${last ? ', then the first one' : ''}`, (devs) => {
  const [a, b, c] = devs;
  b.text(TEXTS[1]);
  a.text(TEXTS[0]);
  const u = [diff(a, b)];
  if (last) take(b, c);
  take(a, c);
  const had = Y.encodeStateVector(a.e.doc);
  a.text(then);
  u.push(Y.encodeStateAsUpdate(a.e.doc, had));
  for (const x of u) (put(x, b), reads && b.read());
  b.read();
  settle(devs);
  return same(devs) && devs[0].now.includes(then) && times([devs[0].now, ...devs[0].open.map((x) => String(x.other))].join('|'), TEXTS[1]) === 1 ? '' : show(devs);
});
// … or takes its own back: the other text is there or told.
for (const reads of [false, true]) each3(`written over and taken back × written over, ${reads ? 'one by one' : 'at once'}`, (devs) => {
  const [a, b] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(b, a);
  if (!reads) put(diff(a, b), b);
  b.text(WAS);
  settle(devs);
  return same(devs) && times([devs[0].now, ...devs[0].open.map((x) => String(x.other))].join('|'), TEXTS[0]) === 1 ? '' : show(devs);
});
// What one had cleared long ago, known to everybody, makes no new text of a word added now (D-200).
for (const later of ['adds', 'splits', 'splits and joins']) for (const by of [0, 2]) each3(`written over long ago, now ${later} and adds a word (${by}) × written over`, (devs) => {
  const [a, b] = devs;
  a.text(TEXTS[0]);
  settle(devs);
  const d = devs[by];
  if (later !== 'adds') {
    const i = d.p.blocks.findIndex((x) => x.id === 'p');
    const p = d.p.blocks[i];
    d.p.blocks = [...d.p.blocks.slice(0, i), { ...p, text: p.text.slice(0, 4) }, { id: 'p2', type: p.type, text: p.text.slice(4) }, ...d.p.blocks.slice(i + 1)];
    d.push();
  }
  if (later === 'splits and joins') {
    d.p.blocks = d.p.blocks.filter((x) => x.id !== 'p2').map((x) => (x.id === 'p' ? { ...x, text: TEXTS[0] } : x));
    d.push();
  }
  d.text(`Prý ${d.now}`);
  b.text(TEXTS[1]);
  settle(devs);
  // (Split: the text of the other one is in the second part, as the end of the one it was written over.)
  const all = devs[0].p.blocks.map((x) => x.text).join('|');
  return same(devs) && !all.includes('Prý') && all.includes(TEXTS[1]) && devs[0].open.some((x) => String(x.other).includes('Prý')) ? '' : show(devs);
});
// Taken back, again, back – sent all the time: the letters are the old ones still (D-200).
each3('taken back twice, a word added × written over', (devs) => {
  for (const t of [TEXTS[0], WAS, TEXTS[0], WAS]) (devs[0].text(t), take(devs[0], devs[2]));
  devs[0].text('Petr jde pomalu ven.');
  devs[1].text(TEXTS[1]);
  settle(devs);
  return same(devs) && devs[0].now === TEXTS[1] && devs[0].open.some((x) => x.other === 'Petr jde pomalu ven.') ? '' : show(devs);
});
// Both write the same, one of them something else (nothing) at once after that: the other one's text is not lost.
for (const then of [TEXTS[2], '']) each3(`the same text by both, one writes „${then}“ then`, (devs) => {
  devs[0].text(TEXTS[0]);
  devs[1].text(TEXTS[0]);
  devs[1].text(then);
  settle(devs);
  return wrong(devs, then ? [TEXTS[0], then] : [TEXTS[0]]);
});
// Taken back by another one, then a word added by who had written over.
each3('taken back by another one, a word added × written over', (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  take(a, c);
  c.text(WAS);
  take(c, a);
  a.text('Petr jde pomalu ven.');
  b.text(TEXTS[1]);
  settle(devs);
  return same(devs) && [devs[0].now, ...devs[0].open.map((x) => String(x.other))].some((x) => x.includes('Petr jde pomalu ven.')) && devs[0].now.includes(TEXTS[1]) ? '' : show(devs);
});
// Written over once more by a third one who had not heard of the other text: that one is there or told.
each3('written over by one who read it × written over, then one deleted by hand: the other one is there or told', (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  take(a, c);
  c.text(TEXTS[2]);
  b.text(TEXTS[1]);
  take(b, a);
  put(diff(c, b), b);
  b.read();
  b.text(TEXTS[1]);
  settle(devs);
  return same(devs) && [devs[0].now, ...devs[0].open.map((x) => String(x.other))].some((x) => x.includes(TEXTS[1])) ? '' : show(devs);
});
each3('the same text by both: there twice', (devs) => {
  devs[0].text(TEXTS[0]);
  devs[1].text(TEXTS[0]);
  settle(devs);
  return same(devs) && devs[0].now === TEXTS[0] + TEXTS[0] && !devs[0].open.length ? '' : show(devs);
});
each3('the word „omitted“ in a line of text', (devs) => {
  devs[0].text('He omitted it.');
  devs[1].text(TEXTS[1]);
  settle(devs);
  return wrong(devs, ['He omitted it.', TEXTS[1]]);
});
// Whoever had both of them on the screen deletes one: the other one's writer comes back and nothing goes.
each3('one of the two deleted by hand, then the writer of the other one comes back', (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  take(a, b), take(b, c);
  c.text(TEXTS[0]);
  settle([b, c]);
  settle(devs);
  return wrong(devs, [TEXTS[0]]);
});
// Written over by two at once some time ago; now one adds a word at the end and another one writes over: the record has
// the whole text, not only the word.
each3('an edit × written over, where two wrote over before', (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  settle(devs);
  const kept = a.now;
  c.text(`${kept} Rychle.`);
  a.text('Ticho');
  settle(devs);
  return same(devs) && a.now === 'Ticho' && JSON.stringify(a.open.map((x) => [x.kept, x.other])) === JSON.stringify([['Ticho', `${kept} Rychle.`]]) ? '' : show(devs);
});
// Both online: letter by letter, each read at once by the other one, who goes on writing.
each3('letter by letter at once', (devs) => {
  const [a, b] = devs;
  const upTo = Math.max(TEXTS[0].length, TEXTS[1].length);
  for (let n = 1; n <= upTo; n++) {
    for (const [d, t] of [[a, TEXTS[0]], [b, TEXTS[1]]] as const) if (n <= t.length) d.text(n === 1 ? t[0] : d.now.replace(t.slice(0, n - 1), t.slice(0, n)));
    const u = [diff(a, b), diff(b, a)];
    put(u[0], b), put(u[1], a), a.read(), b.read();
  }
  settle(devs);
  return wrong(devs, TEXTS.slice(0, 2));
});
// The paragraph moved, or put into the stash, by a third one who has both texts, one of them or neither; what the two hear
// comes in either order, read at once or all together.
for (const how of ['moved', 'stashed'] as const) for (const has of [0, 1, 2]) for (const first of [0, 1]) for (const reads of [false, true]) each3(`${how} by one who has ${has} of the texts, ${first ? 'that heard of first' : 'that heard of last'}${reads ? ', read one by one' : ''}`, (devs) => {
  const [a, b, c] = devs;
  a.text(TEXTS[0]);
  b.text(TEXTS[1]);
  if (has > 0) take(a, c);
  if (has > 1) take(b, c);
  if (how === 'moved') c.move();
  else c.stash();
  const [ab, ba, ca, cb] = [diff(a, b), diff(b, a), diff(c, a), diff(c, b)];
  for (const [d, other, moved] of [[a, ba, ca], [b, ab, cb]] as const) for (const u of first ? [moved, other] : [other, moved]) (put(u, d), reads && d.read());
  a.read(), b.read();
  settle(devs);
  const there = `${a.p.blocks.find((x) => x.id === 'p')?.text ?? ''}${a.p.stash?.paras.map((x) => x.text).join('') ?? ''}`;
  const all = [there, ...a.open.map((x) => String(x.other))];
  return same(devs) && TEXTS.slice(0, 2).every((t) => (how === 'moved' ? times(there, t) === 1 : all.some((x) => x.includes(t)))) && there.trim() && !there.includes(WAS) && (how === 'stashed' || !a.open.length) ? '' : JSON.stringify([there, show(devs)]);
});
// The old text saved as an alternate: it stays as it is.
each3('the old text saved as an alternate', (devs) => {
  devs[0].alt(WAS);
  settle(devs);
  devs[0].text(TEXTS[0]);
  devs[1].text(TEXTS[1]);
  settle(devs);
  return devs[0].p.alts?.map((x) => x.text).join() === WAS ? wrong(devs, TEXTS.slice(0, 2)) : JSON.stringify(devs[0].p.alts);
});
// … also when one edits and the other one writes over or clears (#778): the edit is told, the alternate as it was saved, or
// as somebody has made it since. (devs[2] only reads, but for the alternate.)
const EDITED = 'Petr jde pomalu ven.';
const change = (d: Dev, f: (p: Project) => void) => (f(d.p), d.push());
const MEANWHILE: [string, string[], (devs: Dev[]) => void][] = [
  ['nobody touches it', [WAS], () => undefined],
  ['the third one edits it', ['Petr běží.'], ([, , c]) => change(c, (p) => (p.alts![0].text = 'Petr běží.'))],
  ['the one who writes over edits it', ['Petr běží.'], ([, b]) => change(b, (p) => (p.alts![0].text = 'Petr běží.'))],
  ['the one who edits the paragraph edits it too', ['Petr běží.'], ([a]) => change(a, (p) => (p.alts![0].text = 'Petr běží.'))],
  ['the third one discards it', [], ([, , c]) => change(c, (p) => (p.alts = []))],
];
for (const saver of [0, 1, 2]) for (const [what, alts, meanwhile] of MEANWHILE) for (const now of [TEXTS[1], '']) for (const first of [0, 1, 2]) for (const again of [false, true])
  each3(`saved by ${saver}, one edits × ${now ? 'written over' : 'cleared'}, ${what}, ${['the edit', 'the new text', 'all at once'][first]} first${again ? ', opened again' : ''}`, (devs) => {
    const [a, b, c] = devs;
    devs[saver].alt(WAS);
    settle(devs);
    a.text(EDITED);
    b.text(now);
    meanwhile(devs);
    if (first < 2) {
      const [x, y] = first ? [b, a] : [a, b];
      take(x, c);
      take(c, y);
      if (again) (a.restart(), b.restart());
      take(y, c);
      take(c, x);
    }
    settle(devs);
    const { p } = devs[0];
    const told = devs[0].open.map((r) => [r.kept, r.other]);
    return same(devs) && JSON.stringify([devs[0].now, (p.alts ?? []).map((x) => x.text), told]) === JSON.stringify([now, alts, [[now, EDITED]]]) ? '' : `${JSON.stringify(p.alts?.map((x) => x.text))} ${show(devs)}`;
  });
// The edited text saved as an alternate as well: it is there, in one of the two places.
each3('the edited text saved too × written over', (devs) => {
  const [a, b] = devs;
  a.alt(WAS);
  settle(devs);
  a.text(EDITED);
  change(a, (p) => p.alts!.push({ id: 'x2', b: 'p', type: 'action', text: EDITED, at: 2, o: 1 }));
  b.text(TEXTS[1]);
  settle(devs);
  return same(devs) && a.now === TEXTS[1] && a.p.alts?.map((x) => x.text).join('|') === `${WAS}|${EDITED}` ? '' : `${JSON.stringify(a.p.alts)} ${show(devs)}`;
});
// … and the paragraph with its new text went on.
for (const how of ['move', 'stash'] as const) each3(`saved, one edits × written over, then ${how}`, (devs) => {
  const [a, b] = devs;
  b.alt(WAS);
  settle(devs);
  a.text(EDITED);
  b.text(TEXTS[1]);
  b[how]();
  settle(devs);
  return same(devs) && a.p.alts?.map((x) => x.text).join('|') === WAS && a.open.some((r) => r.other === EDITED) ? '' : `${JSON.stringify(a.p.alts)} ${show(devs)}`;
});

/**
 * Up to four people write over what they see, clear it or add a word, at any time, messages in any order, apps closed: every
 * new text and word is in the paragraph or in a record, unless somebody who had it on the screen threw it away.
 */
const random = (seed: number): string => {
  // (A word may stand in the middle of a text.)
  const has = (all: string, t: string) => all.includes(t) || all.replace(/[①-⑧]/g, '').includes(t);
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  const n = 2 + int(3);
  const devs = start([11, 22, 33, 44].slice(0, n).map((c) => [R(), c]).sort((x, y) => x[0] - y[0]).map(([, c]) => c));
  const wrote: string[] = [];
  const known = new Set<string>();
  const log: string[] = [devs.map((d) => d.client).join()];
  const queue: { u: Uint8Array; to: Dev }[] = [];
  const seen = (d: Dev) => wrote.filter((x) => has(d.now, x)).forEach((x) => known.add(x));
  let words = 0;
  for (let i = 4 + int(14); i > 0; i--) {
    clock += 1000;
    const op = R();
    const d = devs[int(n)];
    if (op < 0.36 && words < 6) {
      const t = [...TEXTS, 'Zvoní telefon', 'Bouřka!', 'Hluk'][words++];
      const [cleared, again] = [R() < 0.2, R() < 0.1];
      seen(d);
      log.push(`${d.client} „${d.now}“${cleared ? ' cleared' : ''}${again ? ', starts again' : ''} = ${t}`);
      if (cleared) d.text('');
      if (again) d.restart();
      seen(d);
      wrote.push(t);
      d.text(t);
    } else if (op < 0.41) {
      seen(d);
      log.push(`${d.client} clears „${d.now}“`);
      d.text('');
    } else if (op < 0.47 && d.now) {
      const w = ['①②', '③④', '⑤⑥', '⑦⑧'].find((x) => !wrote.includes(x));
      if (!w) continue;
      wrote.push(w);
      log.push(`${d.client} adds ${w}`);
      d.text(R() < 0.5 ? d.now + w : `${w}${d.now}`);
    } else if (op < 0.53) {
      log.push(`${d.client} starts again`);
      d.restart();
    } else if (op < 0.62 && queue.length) {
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
  const why = !same(devs) ? 'not the same'
    : wrote.find((t) => !known.has(t) && !has(a.now, t) && !a.open.some((c) => has(String(c.other), t))) ? 'lost'
      : wrote.find((t) => times(a.now, t) > 1) ? 'twice' : '';
  return why && `${why}: seed ${seed}: ${log.join(' ; ')} ⇒ ${show(devs)}`;
};
{
  const [from, count] = [1, 1500];
  const bad = Array.from({ length: count }, (_, i) => random((from + i) * 15_485_863)).filter(Boolean);
  const kinds: Record<string, number> = {};
  for (const x of bad) kinds[x.split(':')[0]] = (kinds[x.split(':')[0]] ?? 0) + 1;
  eq('random orders: no new text is missing, none is there twice, the same everywhere', [kinds, bad.sort((x, y) => x.length - y.length).slice(0, 6)], [{}, []]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
