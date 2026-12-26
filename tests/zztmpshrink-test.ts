// TEMPORARY: shortest orders of steps that end with a letter twice.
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


interface Op { k: string; w: number; v?: number; reads?: boolean; b?: string; x?: number; y?: number; t?: string; id?: string }
type Bad = { why: string; log: string; s: number };
const gen = (seed: number, people: number, emoji: boolean, trace?: (s: string) => void, alts = false): { bad: Bad | null; ops: Op[]; start: Block[]; order: number[] } => {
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
  const forget = (t: string) => (t.match(LETTER) ?? []).forEach((c) => known.add(c));
  // Without a paragraph taken elsewhere whole (two people doing that differently get it in both places), and nothing
  // written over what is not read yet (a split over it cannot say what it took).
  const once = seed % 3 === 0;
  const ops: Op[] = [];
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
      const at0 = ops.length;
      const reads = once || R() < 0.7; // (else its next edit is over what it has not read)
      if (reads) v.read();
      ops[at0] = { k: 'give', w: w.client, v: v.client, reads };
      log.push(`${w.client} ⇒ ${v.client}${reads ? '' : ' (nečte)'}`);
      continue;
    }
    const { was } = w;
    if (was && R() < 0.15) {
      ops.push({ k: 'undo', w: w.client });
      w.was = null;
      const stay = new Set(was.map((x) => x.text).join(''));
      forget(blocks.map((x) => x.text).join('').replace(LETTER, (c) => (stay.has(c) ? '' : c)));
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
      if (v) did(`přepne ${b.id}`);
      continue;
    }
    const at = cuts(b.text);
    const [x, y] = [at[int(at.length)], at[int(at.length)]].sort((p, q) => p - q);
    if (op < 0.62) {
      const t = bit();
      b.text = b.text.slice(0, x) + t + b.text.slice(x);
      ops.push({ k: 'type', w: w.client, b: b.id, x, t });
      did(`píše ${t} do ${b.id}`);
    } else if (op < 0.72) {
      forget(b.text.slice(x, y));
      const t = R() < 0.5 && emoji ? PICS[int(PICS.length)] : '';
      ops.push({ k: 'cut', w: w.client, b: b.id, x, y, t });
      b.text = b.text.slice(0, x) + t + b.text.slice(y);
      did(`maže ${x}-${y} v ${b.id}`);
    } else if (op < 0.8 && !once) {
      const [it] = blocks.splice(n, 1);
      blocks.splice(1 + int(blocks.length), 0, it);
      did(`přesune ${b.id}`);
    } else if (op < (once ? 0.9 : 0.86) && x > 0 && x < b.text.length) {
      blocks.splice(n + 1, 0, { id: `n${++ids}`, type: 'action', text: b.text.slice(x) });
      b.text = b.text.slice(0, x);
      ops.push({ k: 'split', w: w.client, b: b.id, x, id: blocks[n + 1].id });
      did(`rozdělí ${b.id}`);
    } else if (op < 0.91 && n > 1 && !once) {
      blocks[n - 1].text += b.text;
      blocks.splice(n, 1);
      did(`spojí ${b.id} s předchozím`);
    } else if (op < 0.94) {
      forget(b.text);
      b.text = words(3);
      ops.push({ k: 'over', w: w.client, b: b.id, t: b.text });
      did(`přepíše ${b.id}`);
    } else if (op < 0.97 && !once) {
      forget(b.text);
      blocks.splice(n, 1);
      did(`smaže ${b.id}`);
    } else if (!once) {
      w.was = null;
      blocks.splice(n, 1);
      const s = `st${++ids}`;
      w.p.stash = { items: [...(w.p.stash?.items ?? []), { id: s, title: '', at: 1, o: ids } as never], paras: [...(w.p.stash?.paras ?? []), { id: b.id, s, type: b.type, text: b.text, o: 0 } as never] };
      did(`odloží ${b.id}`);
    }
  }
  return { bad: null, ops, start: start.blocks, order: all.map((x) => x.client) };
};

const replay = (start: Block[], order: number[], marks: boolean, ops: Op[], trace?: (s: string) => void): string | null => {
  const all = order.map((c) => new Person(c, marks));
  const p0 = newProject(clone(start));
  all[0].e.seed(p0);
  all[0].e.pushData(p0);
  for (const x of all) { if (x !== all[0]) give(all[0], x); x.read(); }
  const known = new Set<string>();
  const forget = (t: string) => (t.match(LETTER) ?? []).forEach((c) => known.add(c));
  // (An overwritten text may keep a letter of the old one.)
  const kept = new Set<string>();
  const letters = new Set((start.map((x) => x.text).join('').match(LETTER)) ?? []);
  for (const o of ops) {
    const w = all.find((x) => x.client === o.w)!;
    if (o.k === 'give') { const v = all.find((x) => x.client === o.v)!; give(w, v); if (o.reads) v.read(); continue; }
    if (o.k === 'undo') {
      const { was } = w;
      if (!was) continue;
      w.was = null;
      const stay = new Set(was.map((x) => x.text).join(''));
      forget(w.p.blocks.map((x) => x.text).join('').replace(LETTER, (c) => (stay.has(c) ? '' : c)));
      w.p.blocks = was;
      w.push();
      continue;
    }
    const n = w.p.blocks.findIndex((b) => b.id === o.b);
    const b = w.p.blocks[n];
    if (!b) continue;
    const L = b.text.length;
    w.was = clone(w.p.blocks);
    if (o.k === 'type') { b.text = b.text.slice(0, Math.min(o.x!, L)) + o.t + b.text.slice(Math.min(o.x!, L)); (o.t!.match(LETTER) ?? []).forEach((c) => letters.add(c)); }
    else if (o.k === 'cut') { if (o.t) for (const c of b.text.slice(0, o.x) + b.text.slice(o.y)) kept.add(c); forget(b.text.slice(o.x, o.y)); b.text = b.text.slice(0, o.x) + o.t + b.text.slice(o.y); }
    else if (o.k === 'over') { forget(b.text); b.text = o.t!; (o.t!.match(LETTER) ?? []).forEach((c) => letters.add(c)); }
    else if (o.k === 'split') { if (!(o.x! > 0 && o.x! < L)) continue; w.p.blocks.splice(n + 1, 0, { id: o.id!, type: 'action', text: b.text.slice(o.x) }); b.text = b.text.slice(0, o.x); }
    w.push();
    trace?.(`${o.w} ${o.k} ${o.b} -> ${w.p.blocks.slice(1).map((x) => `${x.id}=${x.text}`).join(' ')}`);
  }
  for (let i = 0; i < 6; i++) {
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    for (const x of all) { x.read(); if (i < 2) trace?.(`${i}/${x.client}: ${x.p.blocks.slice(1).map((b) => `${b.id}=${b.text}`).join(' ')} | list ${(x.p.mergeConflicts ?? []).length}`); }
  }
  const there = everywhere(all[0].p);
  const text = [...all[0].p.blocks, ...(all[0].p.stash?.paras ?? [])].map((x) => x.text).join('');
  for (const c of letters) if (!kept.has(c) && text.split(c).length > 2) return 'twice';
  for (const c of letters) if (!known.has(c) && !there.includes(c)) return 'lost';
  if (all.some((x) => shown(x.p) !== shown(all[0].p))) return 'differ';
  return null;
};
const say = (ops: Op[]) => ops.map((o) => (o.k === 'give' ? `${o.w}⇒${o.v}${o.reads ? '' : '(nečte)'}` : o.k === 'undo' ? `${o.w} zpět` : o.k === 'type' ? `${o.w} píše ${o.t}@${o.x} v ${o.b}` : o.k === 'cut' ? `${o.w} maže ${o.x}-${o.y}${o.t ? ` +${o.t}` : ''} v ${o.b}` : o.k === 'split' ? `${o.w} dělí ${o.b}@${o.x}→${o.id}` : `${o.w} přepíše ${o.b}=${o.t}`)).join(' ; ');
const until = Date.now() + 70_000;
const shapes = new Map<string, { n: number; text: string }>();
let tried = 0;
let found = 0;
const seeds: [number, number, boolean][] = [[885101832, 3, false], [413307465, 3, false], [11242736541, 3, false], [59605086690, 3, false], [81548554560, 2, true], [1801396677, 3, true]];
for (let i = 1; i < 60_000; i++) for (const people of [2, 3]) seeds.push([(i + 40_000) * 9_999_991 * 3, people, i % 4 === 0]);
for (const [seed, people, emoji] of seeds) {
  if (Date.now() > until) break;
  tried++;
  const g = gen(seed, people, emoji);
  const marks = seed % 2 === 0;
  let { ops, start } = g;
  if (replay(start, g.order, marks, ops) === null) { if (tried <= 5) console.log(`OK fixed ${seed}`); continue; }
  const why = replay(start, g.order, marks, ops);
  found++;
  if (shapes.size > 40) continue;
  for (let again = true; again; ) {
    again = false;
    for (let i = ops.length - 1; i >= 0; i--) { const less = ops.filter((_, j) => j !== i); if (replay(start, g.order, marks, less) === why) { ops = less; again = true; } }
    for (let i = start.length - 1; i > 0; i--) { const less = start.filter((_, j) => j !== i); if (less.length > 1 && replay(less, g.order, marks, ops) === why) { start = less; again = true; } }
  }
  const key = `${why} ${people} ${ops.map((o) => `${o.w}${o.k}`).join(' ')}`;
  const had = shapes.get(key);
  if (had) { had.n++; continue; }
  const lines: string[] = [];
  replay(start, g.order, marks, ops, (t) => lines.push(t));
  shapes.set(key, { n: 1, text: `${why} seed ${seed} ${people}p${emoji ? ' emoji' : ''} marks ${marks} order ${g.order.join('')} [${start.slice(1).map((b) => `${b.id}=${b.text}`).join(' ')}] ${say(ops)}\n    ${lines.join('\n    ')}` });
}
console.log(`FAIL tried ${tried}, twice ${found}, shapes ${shapes.size}`);
for (const { n, text } of [...shapes.values()].sort((a, b) => a.text.length - b.text.length)) console.log(`FAIL SHAPE ${n}x ${text.replace(/\n/g, ' // ')}`);
process.exit(1);
