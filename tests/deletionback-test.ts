// A deletion its writer has taken back, but a third one has read of the deletion only (#703, D-249): whatever the third
// one takes away with it where the paragraph went meanwhile (the stash, an alternate, a part split off) stays there, or
// the whole text is in the conflict list – once, the same on every device. Fixed orders, then random ones.
import * as Y from 'yjs';
import { cycleAlt } from '../src/alts';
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

class Dev {
  e = new SyncEngine();
  p: Project = newProject([]);
  was: Block[][] = [];
  /** Updates written when nobody edited anything (a read). */
  silent = 0;
  constructor(public client: number, readonly rows = new Map<string, AncestorRow>()) {
    this.start();
  }
  private start() {
    this.e.doc.clientID = this.client;
    const h = watchOverwrites(this.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => this.rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => this.rows.delete(i)) });
    h.ancestors.load([...this.rows.values()]);
    h.ancestors.wroteAs(this.client);
  }
  /** Closed and opened again: another client, what the device keeps is there. */
  restart() {
    const state = Y.encodeStateAsUpdate(this.e.doc);
    this.client += 10;
    this.e = new SyncEngine();
    this.start();
    Y.applyUpdate(this.e.doc, state, 'local copy');
    this.read();
  }
  read() {
    const count = () => void this.silent++;
    this.e.doc.on('update', count);
    this.p = clone(this.e.read(this.p));
    this.e.doc.off('update', count);
    this.was = [];
  }
  push() {
    this.e.pushBlocks(this.p.blocks, new Map(), () => this.p.alts);
    this.e.pushData(this.p);
  }
  private step(f: (blocks: Block[]) => void) {
    this.was.push(clone(this.p.blocks));
    f(this.p.blocks);
    this.push();
  }
  text(now: string, id = 'p') {
    this.step((l) => void (l.find((b) => b.id === id)!.text = now));
  }
  split(at: number, id = 'p', as = 'n') {
    this.step((l) => {
      const i = l.findIndex((b) => b.id === id);
      l.splice(i + 1, 0, { id: as, type: 'action', text: l[i].text.slice(at) });
      l[i].text = l[i].text.slice(0, at);
    });
  }
  drop(id = 'p') {
    this.step((l) => void l.splice(l.findIndex((b) => b.id === id), 1));
  }
  undo() {
    this.p.blocks = this.was.pop()!;
    this.push();
  }
  stash(id = 'p') {
    const [b] = this.p.blocks.splice(this.p.blocks.findIndex((x) => x.id === id), 1);
    this.p.stash = { items: [...(this.p.stash?.items ?? []), { id: `s${id}`, title: '', at: 1, o: 1 }], paras: [...(this.p.stash?.paras ?? []), { id, s: `s${id}`, type: b.type, text: b.text, o: 0 }] } as unknown as Project['stash'];
    this.push();
  }
  unstash(id = 'p') {
    const x = this.p.stash!.paras.find((y) => y.id === id)!;
    this.p.stash = { items: [], paras: [] } as unknown as Project['stash'];
    this.p.blocks.splice(1, 0, { id, type: 'action', text: x.text });
    this.push();
  }
  alt(id = 'p', as = 'x1') {
    const b = this.p.blocks.find((x) => x.id === id)!;
    const v = cycleAlt(this.p, b, 1, 1000, as);
    if (v) Object.assign(b, { type: v.type, text: v.text });
    this.push();
    return !!v;
  }
}
const give = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const take = (from: Dev, to: Dev) => {
  give(from, to);
  to.read();
};
const start = (texts: Record<string, string>, ids: readonly number[]): Dev[] => {
  const devs = ids.map((c) => new Dev(c));
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, ...Object.entries(texts).map(([id, text]): Block => ({ id, type: 'action', text }))]);
  p.alts = Object.keys(texts).map((b) => ({ id: `a${b}`, b, type: 'action', text: '12', at: 1, o: 0 }));
  devs[0].e.seed(p);
  devs[0].e.pushData(p);
  for (const x of devs) {
    if (x !== devs[0]) give(devs[0], x);
    x.read();
  }
  return devs;
};
const round = (devs: readonly Dev[], n = 5) => {
  for (let i = 0; i < n; i++) {
    for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
    for (const x of devs) x.read();
  }
};
const real = Date.now;
/** Everything to everybody, also what is told only after a while. */
const settle = (devs: readonly Dev[]) => {
  round(devs);
  Date.now = () => real() + 120_000;
  round(devs);
  Date.now = real;
};
const records = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
const shown = (p: Project) => JSON.stringify([p.blocks.map((b) => [b.id, b.text]), (p.stash?.paras ?? []).map((x) => [x.id, x.text]).sort(), (p.alts ?? []).map((a) => [a.id, a.b, a.text]).sort(), records(p).map((c) => [c.id, c.place, c.kept, c.other]).sort()]);
const texts = (p: Project) => [...p.blocks.map((b) => b.text), ...(p.stash?.paras ?? []).map((x) => x.text), ...(p.alts ?? []).map((a) => a.text)];
const toldAs = (p: Project) => records(p).flatMap((c) => [String(c.kept ?? ''), String(c.other ?? '')]);
const within = (text: string, part: string) => {
  let i = 0;
  for (const c of text) if (c === part[i]) i++;
  return i >= part.length;
};
const ORDERS = [[1, 2, 3, 4], [4, 3, 2, 1], [2, 1, 4, 3], [3, 4, 1, 2], [2, 4, 1, 3], [3, 1, 4, 2]];

interface Case {
  name: string;
  p: string;
  steps: (a: Dev, b: Dev, c: Dev, d: Dev) => void;
  /** Words that must be in a text, or whole in a record. */
  want: string[];
  /** Records in the end, at most (default 1). */
  most?: number;
  /** In every order: the records exactly. */
  exactly?: number;
  /** Never told: it was deleted for good. */
  never?: string;
  /** The ones who do not come back (none: all do). */
  away?: string;
  /** What the record is about, when there is one. */
  place?: string;
}
const put: [string, (x: Dev) => void, string][] = [['put into the stash', (x) => x.stash(), 'sblk p'], ['put among the alternates', (x) => void x.alt(), 'alt x1']];
const CASES: Case[] = put.flatMap(([how, go, place]): Case[] => [
  { name: `${how}, the return known before it is cut`, p: 'abcd', want: ['abcd'], exactly: 0, steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(a, c); } },
  { name: `${how}, cut by who does not know`, p: 'abcd', want: ['abcd'], exactly: 1, place, steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); } },
  { name: `${how}, the writer is gone`, p: 'abcd', want: ['abcd'], exactly: 1, place, away: 'a', steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); give(a, b); } },
  { name: `${how}, the one who cut is gone`, p: 'abcd', want: ['abcd'], exactly: 1, place, away: 'c', steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); give(c, b); } },
  { name: `${how}, the writer has opened the app again`, p: 'abcd', want: ['abcd'], exactly: 1, place, away: 'c', steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); a.restart(); give(c, b); } },
  { name: `${how}, the one who cut has opened the app again`, p: 'abcd', want: ['abcd'], exactly: 1, place, away: 'a', steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); c.restart(); give(a, b); } },
  { name: `${how}, written again after the app was opened again`, p: 'abcd', want: ['abcd'], exactly: 1, place, steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.restart(); a.text('abcd'); take(b, a); take(b, c); } },
  { name: `${how}, a part comes back`, p: 'jde domů rychle', want: ['jde', 'domů'], steps: (a, b, c) => { a.text('jde'); take(a, c); go(b); a.text('jde domů'); take(b, a); take(b, c); } },
  { name: `${how}, comes back with a word before it`, p: 'jde domů rychle', want: ['Petr', 'domů rychle'], steps: (a, b, c) => { a.text('jde'); take(a, c); go(b); a.text('Petr jde domů rychle'); take(b, a); take(b, c); } },
  { name: `${how}, two take different words back`, p: 'jde domů rychle', want: ['domů', 'rychle'], most: 2, steps: (a, b, c, d) => { a.text('jde rychle'); d.text('jde domů'); give(a, c); take(d, c); go(b); a.undo(); d.undo(); take(b, a); take(b, d); take(b, c); } },
  { name: `${how}, put there by a fourth one`, p: 'abcd', want: ['abcd'], away: 'd', steps: (a, b, c, d) => { a.text('ab'); take(a, c); a.undo(); take(a, d); go(b); take(b, d); take(d, a); take(b, a); take(b, c); } },
  { name: `${how}, cut by two`, p: 'abcd', want: ['abcd'], exactly: 1, place, steps: (a, b, c, d) => { a.text('ab'); take(a, c); take(a, d); go(b); a.undo(); take(b, a); take(b, c); take(b, d); } },
  { name: `${how}, cut by two, the writer is gone`, p: 'abcd', want: ['abcd'], exactly: 1, place, away: 'a', steps: (a, b, c, d) => { a.text('ab'); take(a, c); take(a, d); go(b); a.undo(); take(b, a); take(b, c); take(b, d); give(a, b); } },
  { name: `${how}, another word written instead: nothing is missing`, p: 'abcd', want: ['abX'], never: 'c', away: 'a', steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); a.text('abX'); take(b, a); take(b, c); give(a, b); } },
  { name: `${how}, only deleted: nothing is missing`, p: 'abcd', want: ['ab'], exactly: 0, steps: (a, b, c) => { a.text('ab'); take(a, c); go(b); take(b, a); take(b, c); } },
  { name: `${how}, all written over and taken back`, p: 'abcd', want: ['abcd'], steps: (a, b, c) => { a.text('xyz'); take(a, c); go(b); a.undo(); take(b, a); take(b, c); } },
]).concat([
  { name: 'in the stash, back in the script without the letters', p: 'abcd', want: ['abcd'], exactly: 1, place: 'blocks p', steps: (a, b, c) => { a.text('ab'); take(a, c); b.stash(); a.undo(); take(b, a); take(b, c); take(c, b); b.unstash(); } },
  { name: 'in the stash, back in the script before they were cut', p: 'abcd', want: ['abcd'], steps: (a, b, c) => { a.text('ab'); take(a, c); b.stash(); a.undo(); take(b, a); take(b, c); b.unstash(); } },
  { name: 'in the stash whole, then shortened there by the user', p: 'abcd', want: ['ab'], exactly: 0, steps: (a, b, c) => { a.text('ab'); take(a, c); b.stash(); a.undo(); take(b, a); take(a, c); round([a, b, c]); b.p.stash!.paras[0].text = 'ab'; b.push(); } },
  { name: 'split, taken back and deleted whole', p: 'abcd', want: ['b', 'cd'], steps: (a, b, c) => { a.text('ab'); take(a, c); b.split(1); a.undo(); a.drop(); take(b, c); take(b, a); } },
  { name: 'split, taken back and deleted whole, the writer is gone', p: 'abcd', want: ['b', 'cd'], away: 'a', steps: (a, b, c) => { a.text('ab'); take(a, c); b.split(1); a.undo(); a.drop(); take(b, c); give(a, b); } },
  { name: 'stashed, taken back and deleted whole', p: 'abcd', want: ['abcd'], steps: (a, b, c) => { a.text('ab'); take(a, c); b.stash(); a.undo(); a.drop(); take(b, c); take(b, a); } },
  { name: 'written over and taken back × written on and split', p: 'abcd', want: ['a', 'bcd', 'efgh'], exactly: 1, steps: (a, b, c) => { a.text('xyz'); take(a, c); a.undo(); b.text('abcdefgh'); b.split(1); give(b, c); give(b, a); c.read(); a.read(); } },
  { name: 'the same, the writer is gone', p: 'abcd', want: ['a', 'bcd', 'efgh'], exactly: 1, away: 'a', steps: (a, b, c) => { a.text('xyz'); take(a, c); a.undo(); b.text('abcdefgh'); b.split(1); give(b, c); give(b, a); c.read(); a.read(); give(a, b); } },
  { name: 'the same, the one who cut is gone', p: 'abcd', want: ['a', 'bcd', 'efgh'], exactly: 1, away: 'c', steps: (a, b, c) => { a.text('xyz'); take(a, c); a.undo(); b.text('abcdefgh'); b.split(1); give(b, c); give(b, a); c.read(); a.read(); give(c, b); } },
]);
for (const k of CASES) {
  const bad: unknown[] = [];
  for (const ids of ORDERS) {
    const devs = start({ p: k.p, z: 'Konec.' }, ids);
    const [a, b, c, d] = devs;
    k.steps(a, b, c, d);
    const here = devs.filter((_, i) => !k.away?.includes('abcd'[i]));
    settle(here);
    const { p } = here[0];
    const got = [ids.join(''), texts(p), records(p).map((r) => [r.place?.col, r.place?.item, r.kept, r.other])];
    if (here.some((x) => shown(x.p) !== shown(p))) bad.push(['not the same everywhere', here.map((x) => shown(x.p))]);
    for (const w of k.want) if (![...texts(p), ...toldAs(p)].some((t) => within(t, w))) bad.push([`„${w}“ is missing`, ...got]);
    const n = records(p).length;
    if (k.exactly !== undefined ? n !== k.exactly : n > (k.most ?? 1)) bad.push([`${n} records`, ...got]);
    if (k.never && toldAs(p).some((t) => t.includes(k.never!))) bad.push(['told though deleted', ...got]);
    if (k.place && records(p).some((r) => `${r.place?.col} ${r.place?.item}` !== k.place)) bad.push(['another place', ...got]);
    // (Those who were gone come back: still the same everywhere, nothing told once more.)
    if (k.away) {
      settle(devs);
      if (devs.some((x) => shown(x.p) !== shown(devs[0].p))) bad.push(['not the same with the one who came back', devs.map((x) => shown(x.p))]);
      if (records(devs[0].p).length > Math.max(n, k.most ?? 1)) bad.push(['told again', ids.join(''), records(devs[0].p)]);
    }
    if (JSON.stringify([...b.e.doc.getMap('pd').entries()].filter(([key]) => key.startsWith('w:'))).match(/domů|rychle|abcd/)) bad.push(['the text of the project among the marks']);
  }
  eq(k.name, bad.slice(0, 2), []);
}

// ---------------------------------------------------------------- everyday work writes nothing more
{
  const devs = start({ p: 'jde domů rychle', q: 'Petr mlčí.', z: 'Konec.' }, [1, 2, 3]);
  const [a, b, c] = devs;
  round(devs);
  for (const x of devs) x.silent = 0;
  a.text('jde');
  take(a, c);
  a.undo();
  b.text('Petr dlouho mlčí.', 'q');
  c.text('Petr mlčí a kouká.', 'q');
  b.text('Venku', 'z');
  b.undo();
  settle(devs);
  c.text('jde domů', 'p');
  settle(devs);
  eq('everyday work: nothing written by reading', devs.map((x) => x.silent), [0, 0, 0]);
  eq('everyday work: no marks', [...a.e.doc.getMap('pd').keys()].filter((k) => k.startsWith('w:')), []);
  eq('everyday work: nothing more kept on the device', devs.flatMap((x) => [...x.rows.keys()].filter((k) => k.startsWith('u'))), []);
}
// ---------------------------------------------------------------- random orders: three devices, fixed seeds
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** The same text told for two edits of one paragraph, each written over apart – as before #703 (D-200), no loss. */
const TWICE = new Set([1, 13_897_846, 21_998_983, 8_893_038, 22_885_911]);
let toldOnce = 0;
const random = (seed: number, takes = 0.55): string | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  let next = 0x4e00;
  const word = (n: number) => Array.from({ length: n }, () => String.fromCharCode(next++)).join('');
  const devs = start({ p: word(5), q: word(4) }, [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]][seed % 6]);
  const log = [texts(devs[0].p).join(' ')];
  /** Taken away by whom, and not taken back; the last step that can be. */
  const gone = devs.map(() => new Set<string>());
  const back = devs.map((): (() => void) | null => null);
  let ids = 0;
  for (let i = 0; i < 7 + int(7); i++) {
    const n = int(3);
    const w = devs[n];
    const op = R();
    const { blocks } = w.p;
    const b = blocks[1 + int(blocks.length - 1)];
    const did = (s: string) => void log.push(`${w.client} ${s}`);
    if (op < 0.35 || !b) {
      const v = (n + 1 + int(2)) % 3;
      take(w, devs[v]);
      back[v] = null;
      did(`⇒ ${devs[v].client}`);
    } else if (op < takes && back[n]) {
      back[n]!();
      back[n] = null;
      did('takes back');
    } else if (op < 0.78 && b.text.length > 1) {
      const over = R() < 0.35;
      const from = over ? 0 : int(b.text.length);
      const to = over ? b.text.length : from + 1 + int(b.text.length - from);
      const cut = [...b.text.slice(from, to)].filter((c) => !gone[n].has(c));
      const now = b.text.slice(0, from) + (over ? word(3) : '') + b.text.slice(to);
      w.text(now, b.id);
      cut.forEach((c) => gone[n].add(c));
      const typed = over ? [...now] : [];
      back[n] = () => {
        w.undo();
        cut.forEach((c) => gone[n].delete(c));
        typed.forEach((c) => gone[n].add(c));
      };
      did(`${b.id} = ${now}`);
    } else if (op < 0.86) {
      back[n] = null;
      did(`stashes ${b.id}`);
      w.stash(b.id);
    } else if (op < 0.92) {
      back[n] = null;
      if (w.alt(b.id, `x${++ids}`)) did(`alternate of ${b.id}`);
    } else if (b.text.length > 1) {
      back[n] = null;
      const at = 1 + int(b.text.length - 1);
      w.split(at, b.id, `n${++ids}`);
      did(`splits ${b.id} at ${at}`);
    }
  }
  settle(devs);
  const { p } = devs[0];
  const end = () => `seed ${seed}: ${log.join(' ; ')} ⇒ ${devs.map((x) => shown(x.p)).join(' | ')}`;
  if (devs.some((x) => shown(x.p) !== shown(p))) return `not the same: ${end()}`;
  const there = [...texts(p), ...toldAs(p)].join('');
  for (let c = 0x4e00; c < next; c++) {
    const x = String.fromCharCode(c);
    if (!there.includes(x) && !gone.some((g) => g.has(x))) return `lost ${x}: ${end()}`;
  }
  const told = records(p).map((c) => `${c.place?.item} ${c.other}`);
  if (new Set(told).size < told.length && !TWICE.has(seed)) return `told twice: ${end()}`;
  if (told.length) toldOnce++;
  return null;
};
for (const [name, from] of [['first', 0], ['second', 1], ['third', 2]] as const) {
  const bad = Array.from({ length: 1000 }, (_, i) => random((3 * i + from) * 7919 + 1)).filter((x) => x !== null);
  eq(`random orders, the ${name} thousand`, [bad.map((x) => /^.*?seed \d+/.exec(x)![0]), bad.sort((x, y) => x.length - y.length).slice(0, 2)], [[], []]);
}
// Orders that lost something before (with more steps taken back).
const KEPT = [
  22830929, 62837407, 67654941, 86401432, 105985755, 164005621, 182123738, 241714539, 358277916, 434834815,
  439338162, 627326717, 629107110, 726400351, 762950772, 778660122, 800967399, 825473985, 903392361, 918578066,
  1022364505, 1055039953, 1063418273, 1134110348, 1152542652, 1164062842, 1257795297, 1268058739, 1305028076,
  1435206223, 1463692511, 1497624707, 1678491690, 1777041679, 1801234078, 1845639174, 2025668325, 2102539411,
  2157417407, 2159093071,
];
eq('orders that once lost something', KEPT.map((seed) => random(seed, 0.62)).filter((x) => x !== null).slice(0, 2), []);
console.log(`NOTE ${toldOnce} random orders with a record`);
// ---------------------------------------------------------------- marks: limits, another device's word
{
  const cut = (n: number, at: [Dev, Dev, Dev, Dev]) => {
    const [a, b, c] = at;
    a.text('ab', `p${n}`);
    take(a, c);
    b.stash(`p${n}`);
    take(b, c);
  };
  const ps = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`p${i}`, 'abcd']));
  const devs = start(ps, [1, 2, 3, 4]) as [Dev, Dev, Dev, Dev];
  const pd = devs[2].e.doc.getMap<string>('pd');
  const cuts = () => [...pd.keys()].filter((k) => k.includes('|cut|'));
  cut(0, devs);
  const [key] = cuts();
  const m = key.slice(2, key.indexOf('|'));
  const old = JSON.parse(pd.get(key)!) as object;
  eq('a mark: numbers and a hash only', Object.keys(old).sort(), ['c', 'd', 'e', 'h', 'k']);
  for (let i = 0; i < 500; i++) pd.set(`w:${m}|cut|3|${9_000_000 + i}`, JSON.stringify({ ...old, d: Math.floor(Date.now() / 60_000) - 10 - i }));
  pd.set(`w:${m}|cut|3|1`, JSON.stringify({ ...old, d: 5 }));
  cut(1, devs);
  eq('marks: the oldest go, the new ones stay', [cuts().length <= 400, cuts().includes(key), cuts().includes(`w:${m}|cut|3|1`), cuts().some((k) => !k.startsWith(`w:${m}|`))], [true, true, false, true]);
  // Marks no device writes: none of them tells anything, nor is in the way.
  const [a, b, c] = start({ p: 'abcd', z: 'Konec.' }, [1, 2, 3]);
  a.text('ab');
  take(a, c);
  b.stash();
  a.undo();
  take(b, a);
  round([a, b, c], 2);
  const bad = c.e.doc.getMap<unknown>('pd');
  const map = [...bad.keys()].find((k) => !k.startsWith('w:'))!.split('|')[0];
  const ok = { c: [[1, 0, 2]], h: 'abc', e: '', k: { 1: 5 }, d: 1 };
  [7, 'x', '{', '[]', JSON.stringify({ ...ok, c: [[1, 0, 1e15]] }), JSON.stringify({ ...ok, c: [[1, 0, -2]] }), JSON.stringify({ ...ok, c: [['1', 0, 2]] }), JSON.stringify({ ...ok, k: { x: 1 } }), JSON.stringify({ ...ok, k: { 1: -1 } }), JSON.stringify({ ...ok, h: 'Text projektu' }), JSON.stringify({ ...ok, e: 'něco' }), JSON.stringify({ ...ok, d: 'x' }), JSON.stringify({ ...ok, c: Array.from({ length: 40_000 }, (_, i) => [1, i, 1]) })].forEach((raw, i) => bad.set(`w:${map}|cut|3|${i}`, raw));
  bad.set(`w:${map}|cut|1|99`, JSON.stringify(ok)); // (in the name of another one)
  bad.set(`w:${map}|text|1:99999999`, JSON.stringify({ n: 1, h: 7 }));
  const errors: unknown[] = [];
  const { error } = console;
  console.error = (...x: unknown[]) => void errors.push(x);
  settle([a, b, c]);
  console.error = error;
  eq('marks no device writes', [errors, a.p.stash?.paras.map((x) => x.text), records(a.p).length], [[], ['abcd'], 0]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
