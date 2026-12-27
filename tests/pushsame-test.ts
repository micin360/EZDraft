// #715 (D-252): a push of the script looks closely only at the paragraphs that are not as at the last sync
// (`asShadow`). The same random work of three devices – with and without that short cut – must send the very same
// bytes and end with the same documents: texts, types, scenes' settings, dual dialogue, formatting, footnotes,
// alternates, pictures, splits, moves, deletes and what is brought back, pushed also over a colleague's changes not read
// here yet – and a synopsis both are writing at once, where the user's text stays for the time being (#695, D-248).
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { altsFor, promoteAlt } from '../src/alts';
import { dropReplaced } from '../src/conflicts';
import { flatMarks, groupMarks, HL_COLORS, tidy, type Span } from '../src/textmarks';
import { newProject, type Block, type ConflictPlace, type ElementType, type Project } from '../src/types';
import { rndFrom, tally } from './rnd';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

// The clock and chance the same in both runs.
let clock = 0;
const now = () => 1_800_000_000_000 + clock * 1000;
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...a: unknown[]) {
    super(...((a.length ? a : [now()]) as [number]));
  }
  static now = now;
} as DateConstructor;
Math.random = () => 0.5;

const TYPES: ElementType[] = ['action', 'character', 'dialogue', 'parenthetical', 'transition'];
const first = (): Project => {
  const p = newProject(
    Array.from({ length: 5 }, (_, s): Block[] => [
      { id: `s${s}`, type: 'scene', text: `INT. MÍSTO ${s} - DEN` },
      { id: `a${s}`, type: 'action', text: `Petr jde k oknu ${s}.` },
      { id: `c${s}`, type: 'character', text: 'PETR' },
      { id: `d${s}`, type: 'dialogue', text: 'Kdo je tam?' },
      { id: `e${s}`, type: 'character', text: 'JANA', ...(s % 2 ? { dual: 1 as const } : {}) },
      { id: `f${s}`, type: 'dialogue', text: 'To jsem já.' },
    ]).flat(),
  );
  p.blocks.push({ id: 'i0', type: 'image', text: 'Mapa', img: { src: `1.${'a'.repeat(32)}`, w: 800, h: 600 } });
  p.alts = [{ id: 'v0', b: 'a0', type: 'action', text: 'Petr stojí u dveří.', at: 5, o: 0 }, { id: 'v1', b: 'a1', type: 'action', text: 'Nikdo tu není.', at: 5, o: 0 }];
  return p;
};
const KINDS = 19;
const tried = tally(KINDS);
/** Footnotes really rewritten, paragraphs really brought back. */
const did = { note: 0, back: 0, stayed: 0 };
/** How often a paragraph was passed over by the short cut, and how often not. */
const seen = { passed: 0, looked: 0 };

function work(seed: number, short: boolean) {
  const rnd = rndFrom(seed);
  clock = seed;
  let made = 0;
  /** Paragraphs deleted here (Zpět brings one back under its id). */
  const gone: Block[] = [];
  const sent: string[] = [];
  const devs = [1, 2, 3].map((client) => {
    const e = new SyncEngine();
    e.doc.clientID = client;
    const rows = new Map<string, AncestorRow>();
    const me: { writing?: { place: ConflictPlace; since: number } } = {};
    const watch = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) }, { writing: () => me.writing });
    const inner = e as unknown as { asShadow(b: Block, m?: unknown): boolean };
    const same = inner.asShadow.bind(e);
    inner.asShadow = (b, m) => {
      const x = short && same(b, m);
      if (short) seen[x ? 'passed' : 'looked']++;
      return x;
    };
    e.doc.on('update', (u: Uint8Array, origin: unknown) => origin !== REMOTE_ORIGIN && sent.push(`${client}:${Buffer.from(u).toString('base64')}`));
    return { e, p: newProject([]), me, watch };
  });
  type D = (typeof devs)[number];
  const read = (d: D) => void (d.p = clone(d.e.read(d.p)));
  const key = (d: D) => d.e.pushBlocks(d.p.blocks, groupMarks(d.p.textMarks), () => d.p.alts);
  const push = (d: D) => (key(d), d.e.pushData(d.p), dropReplaced(d.p, d.watch.replaced()));
  const get = (from: D, to: D) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
  devs[0].p = first();
  devs[0].e.seed(devs[0].p);
  devs[0].e.pushData(devs[0].p);
  for (const d of devs) {
    if (d !== devs[0]) get(devs[0], d);
    read(d);
  }
  for (let step = 0; step < 30; step++) {
    clock++;
    const d = devs[rnd(3)];
    const { p } = d;
    const i = rnd(p.blocks.length);
    const b = p.blocks[i];
    const at = rnd(b.text.length + 1);
    const by = groupMarks(p.textMarks);
    const what = rnd(KINDS);
    if (short) tried.add(what);
    if (what === 0) b.text = `${b.text.slice(0, at)}x${step}${b.text.slice(at)}`;
    else if (what === 1) b.text = b.text.slice(0, at) + b.text.slice(at + 3);
    else if (what === 2) b.text = rnd(2) ? '' : `Nový text ${step}.`;
    else if (what === 3) b.type = TYPES[rnd(TYPES.length)];
    else if (what === 4) {
      const s = p.blocks.find((x) => x.type === 'scene' && x.id === `s${rnd(5)}`);
      if (s) s.synopsis = rnd(3) ? `Synopse ${step}` : undefined;
      // (Its field is left in some of the runs, in others written in until another change is made.)
      d.me.writing = s && rnd(3) ? { place: { col: 'blocks', item: s.id, field: 'synopsis' }, since: now() } : undefined;
    } else if (what === 18) {
      // The same synopsis written by two at once, letter by letter, each reading the other's in between.
      const o = devs[(devs.indexOf(d) + 1) % 3];
      const id = `s${rnd(5)}`;
      for (const x of [d, o]) x.me.writing = { place: { col: 'blocks', item: id, field: 'synopsis' }, since: now() };
      for (let k = 0; k < 4; k++) {
        for (const x of [d, o]) {
          const s = x.p.blocks.find((y) => y.id === id);
          if (!s) continue;
          const mine = (s.synopsis = `${s.synopsis ?? ''}${x === d ? 'ab' : 'yz'}`);
          push(x);
          get(x === d ? o : d, x);
          read(x);
          // (Only where the other one really had another text meanwhile.)
          const theirs = (x === d ? o : d).p.blocks.find((y) => y.id === id)?.synopsis;
          if (short && (k || x === o) && theirs !== mine && x.p.blocks.find((y) => y.id === id)?.synopsis === mine) did.stayed++;
        }
      }
      for (const x of [d, o]) x.me.writing = undefined;
    } else if (what === 5) {
      const s = p.blocks.find((x) => x.type === 'scene' && x.id === `s${rnd(5)}`);
      if (s) s.color = rnd(3) ? ['a', 'b', 'c'][rnd(3)] : undefined;
    } else if (what === 6) {
      const c = p.blocks.find((x) => x.type === 'character' && x.id === `e${rnd(5)}`);
      if (c) c.dual = c.dual ? undefined : 1;
    } else if (what === 7 && b.text.length > 2) {
      const s = rnd(b.text.length - 1);
      const span: Span = rnd(4) ? { s, e: s + 1 + rnd(b.text.length - s), k: (['bold', 'italic'] as const)[rnd(2)] } : { s, e: s + 1, k: 'footnote', n: { id: `n${step}`, text: `Pozn. ${step}` } };
      by.set(b.id, rnd(3) ? [span] : []);
      p.textMarks = flatMarks(by, p.blocks);
    } else if (what === 8) {
      p.blocks.splice(i + 1, 0, { id: `k${seed}-${++made}`, type: b.type === 'scene' ? 'action' : b.type, text: b.text.slice(at) });
      b.text = b.text.slice(0, at);
    } else if (what === 9 && p.blocks.length > 12) gone.push(...clone(p.blocks.splice(i, 1)));
    else if (what === 10) p.blocks.splice(rnd(p.blocks.length), 0, ...p.blocks.splice(i, 1));
    else if (what === 11) {
      const x = p.blocks.find((y) => y.id === `a${rnd(2)}`);
      const a = x && altsFor(p, x.id)[0];
      const v = x && a ? promoteAlt(p, { ...x, fm: by.get(x.id) }, a.id, 1000 + step, `w${seed}-${step}`) : null;
      if (x && v) Object.assign(x, { type: v.type, text: v.text });
    } else if (what === 12) get(devs[rnd(3)], d); // not read: the next push goes over it
    else if (what === 13) {
      push(d);
      get(devs[rnd(3)], d);
      read(d);
    } else if (what === 14 && b.text) {
      // Highlighted, or only its colour changed.
      by.set(b.id, [{ s: 0, e: b.text.length, k: 'highlight', c: HL_COLORS[rnd(HL_COLORS.length)].id }]);
      p.textMarks = flatMarks(by, p.blocks);
    } else if (what === 15) {
      // Only the text of a footnote.
      const all = [...by].flatMap(([id, l]) => l.filter((x) => x.k === 'footnote').map((x) => [id, x] as const));
      const [id, was] = all[rnd(all.length || 1)] ?? [];
      if (id && was) by.set(id, by.get(id)!.map((x) => (x === was ? { ...x, n: { ...x.n!, text: `Jinak ${step}` } } : x)));
      else if (b.text) by.set(b.id, [{ s: 0, e: 1, k: 'footnote', n: { id: `n${step}`, text: `Pozn. ${step}` } }]);
      if (id && short) did.note++;
      p.textMarks = flatMarks(by, p.blocks);
    } else if (what === 16) {
      const back = gone.splice(rnd(gone.length || 1), 1)[0];
      if (back && !p.blocks.some((x) => x.id === back.id)) {
        p.blocks.splice(at % p.blocks.length, 0, back);
        if (short) did.back++;
      }
    } else if (what === 17) {
      const x = p.blocks.find((y) => y.img);
      if (x?.img) x.img = { ...x.img, size: ([25, 50, 75] as const)[rnd(3)] };
    }
    // (Formatting never beyond the text it stands on – as the editor keeps it.)
    const marks = groupMarks(p.textMarks);
    for (const x of p.blocks) if (marks.has(x.id)) marks.set(x.id, tidy(marks.get(x.id)!, x.text.length));
    p.textMarks = flatMarks(marks, p.blocks);
    // (The script goes with every key, the rest of the project only after a pause.)
    if (rnd(3)) push(d);
    else key(d);
  }
  for (const d of devs) push(d);
  for (let k = 0; k < 3; k++) {
    for (const x of devs) for (const y of devs) if (x !== y) get(x, y);
    for (const d of devs) read(d);
  }
  return { sent, end: devs.map((d) => JSON.stringify([d.e.blocks.toJSON(), d.p])) };
}

const other: string[] = [];
let updates = 0;
for (let seed = 1; seed <= 250; seed++) {
  const a = work(seed, true);
  const b = work(seed, false);
  updates += a.sent.length;
  const k = a.sent.findIndex((u, i) => u !== b.sent[i]);
  if (k >= 0 || a.sent.length !== b.sent.length || JSON.stringify(a.end) !== JSON.stringify(b.end)) other.push(`seed ${seed}, update ${k} of ${a.sent.length}`);
}
eq('250 random runs of three devices: the same bytes sent and the same end as with every paragraph looked at', other.slice(0, 5), []);
eq('(setup) every kind of a change was tried', tried.even(), true);
eq('(setup) footnotes were rewritten, deleted paragraphs brought back, a synopsis stayed while written', [did.note > 50, did.back > 50, did.stayed > 50], [true, true, true]);
eq('(setup) changes were really sent, most paragraphs passed over', [updates > 5000, seen.passed > seen.looked * 5], [true, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
