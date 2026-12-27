// What #703 and #728 (D-249, D-258) add may only add: the same orders are run twice, once as the app is and once with everything it
// writes besides (its records and marks) thrown away. Whatever is in the script, the stash, the alternates, the formatting
// and the records of the merging has to be the same after every step – so nothing decided about an edit went by it.
// Four devices, words and letters that repeat ("ne" in "Eva ne"), spaces alone, formatting, one who is gone for a while.
import * as Y from 'yjs';
import { cycleAlt } from '../src/alts';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { type AncestorRow, watchOverwrites } from '../src/cloud/overwrites';
import { deleteConflicts, resolveConflict, viewConflict } from '../src/conflicts';
import { omitScene } from '../src/stash';
import { flatMarks, groupMarks, shiftMany, type Span } from '../src/textmarks';
import { type Block, newProject, type Project } from '../src/types';
import * as otherEngine from '../src/cloud/engine';
import * as otherOverwrites from '../src/cloud/overwrites';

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

class Dev {
  e!: SyncEngine;
  p: Project = newProject([]);
  fm = new Map<string, Span[]>();
  was: { blocks: Block[]; fm: Map<string, Span[]> }[] = [];
  readonly rows = new Map<string, AncestorRow>();
  constructor(public client: number, readonly plain: boolean) {
    this.start();
  }
  private start() {
    const store = { put: (l: readonly AncestorRow[]) => l.forEach((x) => this.rows.set(x.id, clone(x))), del: (ids: readonly string[]) => ids.forEach((i) => this.rows.delete(i)) };
    if (!this.plain) {
      this.e = new SyncEngine();
      this.e.doc.clientID = this.client;
      const h = watchOverwrites(this.e, [REMOTE_ORIGIN], store);
      h.ancestors.load([...this.rows.values()]);
      h.ancestors.wroteAs(this.client);
      return;
    }
    this.e = new otherEngine.SyncEngine() as unknown as SyncEngine;
    this.e.doc.clientID = this.client;
    const h = otherOverwrites.watchOverwrites(this.e as never, [REMOTE_ORIGIN], store);
    h.ancestors.load([...this.rows.values()]);
    h.ancestors.wroteAs(this.client);
    // (Nothing of #703 and #728 gets into this document.)
    const add = this.e.addRecords.bind(this.e);
    this.e.addRecords = (recs) => add(new Map([...recs].filter(([id]) => !id.startsWith('mc-'))));
    const pd = this.e.doc.getMap<string>('pd');
    const set = pd.set.bind(pd);
    pd.set = ((key: string, v: string) => (key.includes('|cut|') ? v : set(key, v))) as typeof pd.set;
  }
  restart() {
    const state = Y.encodeStateAsUpdate(this.e.doc);
    this.client += 10;
    this.start();
    Y.applyUpdate(this.e.doc, state, 'local copy');
    this.read();
  }
  read() {
    this.p = clone(this.e.read(this.p));
    this.fm = new Map([...groupMarks(this.p.textMarks)].map(([id, l]) => [id, clone(l) as Span[]]));
    this.was = [];
  }
  push() {
    this.p.textMarks = flatMarks(this.fm, this.p.blocks);
    this.e.pushBlocks(this.p.blocks, this.fm, () => this.p.alts);
    this.e.pushData(this.p);
  }
  step(f: (blocks: Block[]) => void) {
    this.was.push(clone({ blocks: this.p.blocks, fm: [] }) as never);
    this.was[this.was.length - 1].fm = new Map([...this.fm].map(([id, l]) => [id, clone(l)]));
    f(this.p.blocks);
    this.push();
  }
  text(now: string, id = 'p') {
    this.step((l) => {
      const b = l.find((x) => x.id === id)!;
      const had = this.fm.get(id);
      if (had) this.fm.set(id, shiftMany(had, b.text, now));
      b.text = now;
    });
  }
  bold(from: number, to: number, on: boolean, id = 'p') {
    this.step(() => {
      const left = (this.fm.get(id) ?? []).filter((x) => x.k !== 'bold');
      this.fm.set(id, on ? [...left, { s: from, e: to, k: 'bold' }] : left);
    });
  }
  split(at: number, id: string, as: string) {
    this.step((l) => {
      const i = l.findIndex((b) => b.id === id);
      const spans = this.fm.get(id) ?? [];
      l.splice(i + 1, 0, { id: as, type: 'action', text: l[i].text.slice(at) });
      l[i].text = l[i].text.slice(0, at);
      this.fm.set(id, spans.filter((x) => x.s < at).map((x) => ({ ...x, e: Math.min(x.e, at) })));
      this.fm.set(as, spans.filter((x) => x.e > at).map((x) => ({ ...x, s: Math.max(0, x.s - at), e: x.e - at })));
    });
  }
  drop(id: string) {
    this.step((l) => void l.splice(l.findIndex((b) => b.id === id), 1));
  }
  move(id: string, to: number) {
    this.step((l) => void l.splice(to, 0, l.splice(l.findIndex((b) => b.id === id), 1)[0]));
  }
  join(id: string) {
    this.step((l) => {
      const i = l.findIndex((b) => b.id === id);
      const n = l[i - 1].text.length;
      this.fm.set(l[i - 1].id, [...(this.fm.get(l[i - 1].id) ?? []), ...(this.fm.get(id) ?? []).map((x) => ({ ...x, s: x.s + n, e: x.e + n }))]);
      l[i - 1].text += l.splice(i, 1)[0].text;
    });
  }
  undo() {
    const { blocks, fm } = this.was.pop()!;
    this.p.blocks = blocks;
    this.fm = fm;
    this.push();
  }
  stash(id: string) {
    const [b] = this.p.blocks.splice(this.p.blocks.findIndex((x) => x.id === id), 1);
    const fm = this.fm.get(id);
    this.p.stash = {
      items: [...(this.p.stash?.items ?? []).filter((x) => x.id !== `s${id}`), { id: `s${id}`, title: '', at: 1, o: 1 }],
      paras: [...(this.p.stash?.paras ?? []).filter((x) => x.id !== id), { id, s: `s${id}`, type: b.type, text: b.text, o: 0, ...(fm?.length ? { fm } : {}) }],
    } as unknown as Project['stash'];
    this.was = [];
    this.push();
  }
  unstash(id: string) {
    const x = this.p.stash!.paras.find((y) => y.id === id)!;
    this.p.stash = { items: this.p.stash!.items.filter((y) => y.id !== `s${id}`), paras: this.p.stash!.paras.filter((y) => y !== x) } as unknown as Project['stash'];
    this.p.blocks.splice(1, 0, { id, type: 'action', text: x.text });
    if (x.fm) this.fm.set(id, x.fm);
    this.was = [];
    this.push();
  }
  alt(id: string, as: string) {
    const b = this.p.blocks.find((x) => x.id === id)!;
    const fm = this.fm.get(id);
    const v = cycleAlt(this.p, fm?.length ? { ...b, fm } : b, 1, 1000, as);
    if (!v) return;
    Object.assign(b, { type: v.type, text: v.text });
    this.fm.set(id, (v as { fm?: Span[] }).fm ?? []);
    this.was = [];
    this.push();
  }
  omit(as: string) {
    const r = omitScene(this.p, this.p.blocks, 's', 1000, () => as);
    if ('error' in r) return;
    this.p.blocks = (r as { script: Block[] }).script;
    this.was = [];
    this.push();
  }
}
const give = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const take = (from: Dev, to: Dev) => {
  give(from, to);
  to.read();
};
const start = (texts: Record<string, string>, ids: readonly number[], plain: boolean): Dev[] => {
  const devs = ids.map((c) => new Dev(c, plain));
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, ...Object.entries(texts).map(([id, text]): Block => ({ id, type: 'action', text }))]);
  p.alts = Object.keys(texts).map((b) => ({ id: `a${b}`, b, type: 'action', text: 'Ne, Eva jde.', at: 1, o: 0 }));
  devs[0].e.seed(p);
  devs[0].e.pushData(p);
  for (const x of devs) {
    if (x !== devs[0]) give(devs[0], x);
    x.read();
  }
  return devs;
};
/** Everything to everybody, also what is told only after a while. */
const settle = (devs: readonly Dev[]) => {
  for (let i = 0; i < 8; i++) {
    if (i === 4) clock += 120_000;
    for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
    for (const x of devs) x.read();
  }
};
/**
 * Everything to everybody, then nobody writes: each device reads once more only when something it waits with is due
 * (`nextLook`, as a session does). What a read long after that would still change – null = nothing.
 */
const quiet = (devs: readonly Dev[]): string | null => {
  // (Read only by who got something: what waits for another read is not helped by the others.)
  const got = new Set<Dev>(devs);
  for (const d of devs) d.e.doc.on('update', (_: Uint8Array, o: unknown) => void (o === REMOTE_ORIGIN && got.add(d)));
  const round = () => {
    for (let i = 0; i < 12; i++) {
      for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
      if (!got.size) return;
      for (const d of [...got]) {
        got.delete(d);
        d.read();
      }
    }
  };
  const next = (d: Dev) => d.e.concurrent!.paras.nextLook();
  const state = () => JSON.stringify(devs.map((d) => [view(d), besides(d).map((c) => [c.id, c.place, c.kept, c.other]).sort()]));
  round();
  let looks = 0;
  for (; looks < 12; looks++) {
    const at = Math.min(...devs.map(next));
    if (at === Infinity) break;
    if (at < clock) return `due in the past: ${at - clock}`;
    clock = at;
    for (const d of devs) if (next(d) <= clock) d.read();
    round();
  }
  if (looks === 12) return 'no rest';
  const [was, sv] = [state(), JSON.stringify(devs.map((d) => [...Y.encodeStateVector(d.e.doc)]))];
  clock += 2 * 86_400_000;
  for (const d of devs) d.read();
  if (sv !== JSON.stringify(devs.map((d) => [...Y.encodeStateVector(d.e.doc)]))) return `written only by a read long after\n       had ${was}\n       has ${state()}`;
  return was === state() ? null : 'read otherwise long after';
};
/**
 * All that is there but the records told besides: records and saved alternates by what they say. Names made of the
 * document's clocks (an alternate given back, a paragraph moved) are left out, as is which of two equal ones stayed (its time).
 */
const NAMES = /"(av|my)[a-z0-9]{8,}"/g;
const view = ({ p }: Dev) => JSON.stringify({
  blocks: p.blocks.map((b) => [b.id.replace(/^my[a-z0-9]{8,}$/, 'my'), b.type, b.text]),
  marks: JSON.parse(JSON.stringify(p.textMarks ?? []).replace(NAMES, '"$1"')),
  stash: JSON.parse(JSON.stringify(p.stash ?? null).replace(NAMES, '"$1"')),
  alts: (p.alts ?? []).map((a) => JSON.stringify(/^av[a-z0-9]{8,}$/.test(a.id) ? { ...a, id: 'av', at: 0 } : a)).sort(),
  records: (p.mergeConflicts ?? []).filter((c) => !c.id.startsWith('mc-')).map((c) => JSON.stringify([c.state, c.kind, c.place, c.kept, c.other, c.cut]).replace(NAMES, '"$1"')).sort(),
});
const besides = ({ p }: Dev) => (p.mergeConflicts ?? []).filter((c) => c.id.startsWith('mc-') && c.state === 'open');
const everywhere = ({ p }: Dev) => [...p.blocks.map((b) => b.text), ...(p.stash?.paras ?? []).map((x) => x.text), ...(p.alts ?? []).map((a) => a.text), ...(p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => String(c.other ?? ''))];

// ---------------------------------------------------------------- random orders
const TYPED = [' ne', 'ne', 'Eva', ' ', ' ', ',', ' a', '.', 'jde ', 'e'];
const TWO = ['Eva spí.', 'Jan volá.'];
let told = 0;
/** One order of steps, run by both at once: the first step after which they are not the same. */
const run = (seed: number, people: 3 | 4 = 4, begin = seed % 4, calm = false, over = false): string | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  clock = 1_800_000_000_000;
  const all = [0, 1, 2, 3].slice(0, people);
  const ids = all.map((c) => [R(), c + 1]).sort((x, y) => x[0] - y[0]).map(([, c]) => c);
  const texts = { p: 'Petr jde ven. Eva ne.', q: 'Ne, Eva ne.' };
  const worlds = [start(texts, ids, false), start(texts, ids, true)];
  const log: string[] = [`(${ids.join()})`];
  let made = 0;
  const same = (devs = all): string | null => {
    for (const i of devs) {
      const [x, y] = worlds.map((w) => view(w[i]));
      if (x !== y) return `seed ${seed}, device ${worlds[0][i].client}: ${log.join(' ; ')}\n       with ${x}\n       main ${y}`;
    }
    return null;
  };
  const both = (what: string, f: (devs: Dev[]) => void) => {
    log.push(what);
    clock += 1000;
    const at = clock;
    for (const w of worlds) {
      clock = at;
      f(w);
    }
    return same();
  };
  let bad = same();
  // How it begins (`begin`): 1, 3 as #703 does – one deletes and takes it back, another one reads the deletion only, a
  // third one puts the paragraph away; 0 as #728 – two write the paragraph over at once, a third one puts it away.
  if (begin === 0) {
    const [a, b, c] = all.map((i) => [R(), i]).sort((x, y) => x[0] - y[0]).map(([, i]) => i);
    bad ??= both(`${a} p = "Eva spí."`, (w) => w[a].text('Eva spí.'));
    bad ??= both(`${b} p = "Jan volá."`, (w) => w[b].text('Jan volá.'));
    const [one, two, how] = [R(), R(), R()];
    if (one < 0.8) bad ??= both(`${a} ⇒ ${c}`, (w) => take(w[a], w[c]));
    if (two < 0.8) bad ??= both(`${b} ⇒ ${a}`, (w) => take(w[b], w[a]));
    bad ??= both(`${c} ${how < 0.6 ? 'alternate of' : 'stashes'} p`, (w) => (how < 0.6 ? w[c].alt('p', 'x1') : w[c].stash('p')));
  } else if (begin % 2 && !bad) {
    const [a, b, c, d = c] = all.map((i) => [R(), i]).sort((x, y) => x[0] - y[0]).map(([, i]) => i);
    const [from, to] = R() < 0.4 ? [0, 20] : [int(10), 10 + int(11)];
    const [t, at, how] = [TYPED[int(TYPED.length)], int(20), R()];
    bad = both(`${a} p ${from}-${to} = ""`, (w) => w[a].text(texts.p.slice(0, from) + texts.p.slice(to)));
    bad ??= both(`${a} ⇒ ${c}`, (w) => take(w[a], w[c]));
    const left = worlds[0][c].p.blocks.find((x) => x.id === 'p')!.text;
    if (R() < 0.2) bad ??= both(`${c} types " " at the end of p`, (w) => w[c].text(`${left} `));
    if (R() < 0.2 && left) bad ??= both(`${c} bold p`, (w) => w[c].bold(0, left.length, true));
    bad ??= both(`${a} takes back`, (w) => w[a].undo());
    if (R() < 0.5) bad ??= both(`${a} types "${t}" at ${at} of p`, (w) => w[a].text(texts.p.slice(0, at) + t + texts.p.slice(at)));
    if (R() < 0.5) bad ??= both(`${a} ⇒ ${d}`, (w) => take(w[a], w[d]));
    bad ??= both(`${b} ${how < 0.4 ? 'stashes' : how < 0.8 ? 'alternate of' : 'splits'} p`, (w) => (how < 0.4 ? w[b].stash('p') : how < 0.8 ? w[b].alt('p', 'x1') : w[b].split(at || 1, 'p', 'n0')));
    if (R() < 0.7) bad ??= both(`${b} ⇒ ${c}`, (w) => take(w[b], w[c]));
  }
  const steps = begin % 2 || people === 3 ? int(8) : 8 + int(10);
  for (let i = 0; i < steps && !bad; i++) {
    const n = int(people);
    const w = worlds[0][n];
    const { blocks } = w.p;
    const b = blocks[blocks.length > 1 ? 1 + int(blocks.length - 1) : 0];
    const op = R();
    const as = `n${++made}`;
    // (As they are before the step: the first of the two makes it at once.)
    const { id, text } = b;
    const len = text.length;
    const last = blocks.length - 1;
    const [x, y] = [int(len + 1), int(len + 1)].sort((p, q) => p - q);
    if (over && R() < 0.3) {
      // (Whole paragraphs written over all the time, each time by another text, #750.)
      const t = [...TWO, 'Kdo tam je?', 'Ticho', 'Zvoní telefon.', 'Bouřka!'][int(6)];
      const cleared = R() < 0.3;
      bad = both(`${n} ${id} ${cleared ? 'cleared, then ' : ''}= "${t}"`, (d) => (cleared && d[n].text('', id), d[n].text(t, id)));
    } else if (op < 0.32) {
      const v = (n + 1 + int(people - 1)) % people;
      const reads = R() < 0.85;
      bad = both(`${n} ⇒ ${v}${reads ? '' : ' (unread)'}`, (d) => (reads ? take : give)(d[n], d[v]));
    } else if (op < 0.46 && w.was.length) bad = both(`${n} takes back`, (d) => d[n].undo());
    else if (op < 0.56) {
      const t = TYPED[int(TYPED.length)];
      bad = both(`${n} types "${t}" at ${x} of ${id}`, (d) => d[n].text(text.slice(0, x) + t + text.slice(x), id));
    } else if (op < 0.68 && len) {
      const [from, to] = R() < 0.35 ? [0, len] : [x, y];
      const t = R() < 0.25 ? 'Eva jde ne' : '';
      bad = both(`${n} ${id} ${from}-${to} = "${t}"`, (d) => d[n].text(text.slice(0, from) + t + text.slice(to), id));
    } else if (op < 0.74 && x < y) {
      const on = R() < 0.7;
      bad = both(`${n} bold ${on} ${x}-${y} of ${id}`, (d) => d[n].bold(x, y, on, id));
    } else if (op < 0.81 && id !== 's') bad = both(`${n} stashes ${id}`, (d) => d[n].stash(id));
    else if (op < 0.88 && id !== 's') bad = both(`${n} alternate of ${id}`, (d) => d[n].alt(id, as));
    else if (op < 0.91 && x > 0 && x < len) bad = both(`${n} splits ${id} at ${x}`, (d) => d[n].split(x, id, as));
    else if (op < 0.92 && id !== 's') bad = both(`${n} deletes ${id}`, (d) => d[n].drop(id));
    else if (op < 0.935 && blocks.indexOf(b) > 1) bad = both(`${n} joins ${id}`, (d) => d[n].join(id));
    else if (op < 0.95 && id !== 's') bad = both(`${n} moves ${id}`, (d) => d[n].move(id, last));
    else if (op < 0.96) bad = both(`${n} opens the app again`, (d) => d[n].restart());
    else if (op < 0.97 && w.p.stash?.paras.some((z) => !blocks.some((k) => k.id === z.id) && w.p.stash!.items.some((k) => k.id === `s${z.id}`))) {
      const back = w.p.stash.paras.find((z) => !blocks.some((k) => k.id === z.id) && w.p.stash!.items.some((k) => k.id === `s${z.id}`))!.id;
      bad = both(`${n} takes ${back} from the stash`, (d) => d[n].unstash(back));
    } else if (op < 0.98) bad = both(`${n} leaves the scene out`, (d) => d[n].omit(as));
    else bad = both('a minute and a half', () => void (clock += 90_000));
  }
  if (calm && !bad) return ((x) => x && `seed ${seed}: ${log.join(' ; ')}\n       ${x}`)(quiet(worlds[0]));
  // One of them is gone for a while, then all are there.
  const away = int(people + 1);
  const here = all.filter((i) => i !== away);
  bad ??= both(`all but ${away}`, (d) => settle(here.map((i) => d[i])));
  bad ??= both('all', settle);
  if (besides(worlds[0][0]).length) told++;
  return bad;
};
{
  const [from, count] = [1, 700];
  const bad = Array.from({ length: count }, (_, i) => run((from + i) * 7919, i % 4 === 3 ? 3 : 4, (i >> 2) % 4)).filter((x) => x !== null);
  eq('random orders: nothing but records more', [bad.length, bad.sort((x, y) => x.length - y.length).slice(0, 2)], [0, []]);
  eq('some of them have a record besides', told > count / 50, true);
  console.log(`NOTE ${told} of ${count} orders with a record besides`);
  const over = Array.from({ length: 400 }, (_, i) => run((from + i) * 5_003, i % 4 === 3 ? 3 : 4, (i >> 2) % 4, i % 2 === 1, true)).filter((x) => x !== null);
  eq('… also with whole paragraphs written over all the time', [over.length, over.sort((x, y) => x.length - y.length).slice(0, 2)], [0, []]);
}
// Nobody writes any more (#703): all that waits is done with when its time is over, not by the next one who writes; and
// then there is rest – no device's record makes another one write again.
{
  const [from, count] = [1, 400];
  const bad = Array.from({ length: count }, (_, i) => run((from + i) * 6353, i % 4 === 3 ? 3 : 4, (i >> 2) % 4, true)).filter((x) => x !== null);
  eq('random orders, then nobody writes: a read long after changes nothing', [bad.length, bad.sort((x, y) => x.length - y.length).slice(0, 3)], [0, []]);
}

// ---------------------------------------------------------------- what the readings found
const ORDERS = [[1, 2, 3, 4], [4, 3, 2, 1], [2, 1, 4, 3], [3, 4, 1, 2], [2, 4, 1, 3], [3, 1, 4, 2]];
for (const [how, go] of [['stash', (x: Dev) => x.stash('p')], ['alternates', (x: Dev) => x.alt('p', 'x1')]] as const) {
  const [lost, space, bold]: string[][] = [[], [], []];
  for (const ids of ORDERS) {
    // A word typed that is in the text already: whoever brings it later is not to be stopped by the record of the text before.
    const texts = ['Petr jde ven. Eva ne.', 'Petr nejde ven. Eva ne.'];
    {
      const [a, b, c, d] = start({ p: texts[0], z: 'Konec.' }, ids, false);
      a.text('');
      take(a, c);
      a.undo();
      const back = Y.encodeStateAsUpdate(a.e.doc); // (sent before the word was typed)
      a.text(texts[1]);
      take(a, d);
      go(b);
      take(b, c);
      Y.applyUpdate(c.e.doc, back, REMOTE_ORIGIN);
      c.read();
      settle([b, c]);
      if (!besides(c).length) lost.push(`${ids.join('')}: no record besides`);
      settle([b, c, d]);
      if (!everywhere(d).some((t) => t.includes('nejde'))) lost.push(ids.join(''));
    }
    // A space alone, or formatting, of the one who takes the deletion along stays.
    for (const [what, out] of [['space', space], ['bold', bold]] as const) {
      const [a, b, c] = start({ p: 'abcd', z: 'Konec.' }, ids, false);
      a.text('ab');
      take(a, c);
      a.text('abc');
      take(a, c);
      if (what === 'space') c.text('ab c');
      else c.bold(2, 3, true);
      go(b);
      a.text('abcd');
      take(b, a);
      take(a, c);
      const all = JSON.stringify([c.p.stash?.paras, c.p.alts]);
      if (what === 'space' ? !all.includes('ab c') : !all.includes('"bold"')) out.push(ids.join(''));
    }
  }
  eq(`${how}: a word that is there already typed once more, brought by a later one`, lost, []);
  eq(`${how}: a space typed there stays`, space, []);
  eq(`${how}: formatting put there stays`, bold, []);
}

// ---------------------------------------------------------------- written over at once, then put away (#728, D-258)
/** Everything a person can find: what the list shows of its open records is each of their two versions (`viewConflict`). */
const shown = ({ p }: Dev) => [
  ...p.blocks.map((b) => b.text),
  ...(p.stash?.paras ?? []).map((x) => x.text),
  ...(p.alts ?? []).map((a) => a.text),
  ...(p.mergeConflicts ?? []).filter((c) => c.state === 'open').flatMap((c) => ((v) => [v.mine, v.other, v.was ?? ''])(viewConflict(p, c))),
];
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3], [2, 3, 1], [1, 3, 2], [3, 1, 2]]) for (const how of ['alternate', 'stash'] as const) {
  const go = (d: Dev) => (how === 'stash' ? d.stash('p') : d.alt('p', 'x1'));
  const missing = (devs: readonly Dev[]) => devs.flatMap((d) => TWO.filter((t) => !shown(d).some((x) => x.includes(t))));
  const begin = () => {
    const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
    devs[0].text(TWO[0]);
    devs[1].text(TWO[1]);
    return devs;
  };
  {
    const devs = begin();
    const [a, b, c] = devs;
    take(a, c);
    take(b, a);
    go(c);
    settle(devs);
    eq(`${ids.join('')}, ${how}: put away by one who had read one of the two`, missing(devs), []);
    const n = devs.map((d) => besides(d).length);
    settle(devs);
    eq('… and told no more after that', devs.map((d) => besides(d).length), n);
  }
  {
    const devs = begin();
    const [a, b, c] = devs;
    take(a, b);
    take(b, a);
    take(b, c);
    go(b);
    settle(devs);
    eq(`${ids.join('')}, ${how}: put away by one of the two who had read both`, missing(devs), []);
  }
}
// The record is withdrawn as the text is among the alternates: nothing is told besides, nor when somebody throws that
// one away long after.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3]]) {
  const [a, b, c] = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  a.text(TWO[0]);
  take(a, c);
  b.text(TWO[1]);
  take(b, a);
  c.alt('p', 'x1');
  a.move('p', 2);
  take(c, a);
  const alts = () => (a.p.alts ?? []).filter((x) => x.b === 'p').map((x) => x.text);
  eq(`${ids.join('')}: among the alternates, its record withdrawn`, [alts().includes(TWO[0]), (a.p.mergeConflicts ?? []).filter((x) => x.state === 'open' && x.other === TWO[0]).length], [true, 0]);
  settle([a]);
  clock += 120_000;
  a.p.alts = [];
  a.push();
  a.text('Konec dne.');
  // (Something else is merged at the same time.)
  b.text('Konec filmu.', 'z');
  c.stash('z');
  take(c, b);
  take(b, a);
  // (b, who has not heard that the alternate was thrown away, puts its own text there: that one comes back, D-199.)
  eq('… thrown away long after by one, written into by the other: it comes back, nothing told', [alts(), besides(a).length], [['Jan volá.Eva spí.'], 0]);
}
// (Nobody else wrote there, or all had read it: nothing is told besides.)
for (const how of ['alternate', 'stash'] as const) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, [2, 3, 1], false);
  const [a, , c] = devs;
  a.text(TWO[0]);
  take(a, c);
  if (how === 'stash') c.stash('p');
  else c.alt('p', 'x1');
  settle(devs);
  c.p.alts = [];
  c.push();
  settle(devs);
  eq(`one writes, another one puts it away and throws the alternates away: ${how}`, devs.map((d) => besides(d).length), [0, 0, 0]);
}
/** Everything to everybody at once: no time passes. */
const round = (devs: readonly Dev[]) => {
  for (let i = 0; i < 4; i++) {
    for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
    for (const x of devs) x.read();
  }
};
/** Two write `id` over at once, a third one who read the first of them puts it away. */
const over = (ids: readonly number[], texts: Record<string, string>, id: string, [x, y]: readonly string[], go: (c: Dev) => void, more?: (devs: Dev[]) => void) => {
  const devs = start(texts, ids, false);
  const [a, b, c] = devs;
  a.text(x, id);
  b.text(y, id);
  more?.(devs);
  take(a, c);
  take(b, a);
  go(c);
  round(devs);
  return devs;
};
let [decided, short, parts, headings] = [0, 0, 0, 0];
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3], [2, 3, 1], [1, 3, 2], [3, 1, 2]]) {
  const name = ids.join('');
  // Decided by the user within the minute: never told once more.
  for (const [how, decide] of [['resolved', (p: Project, id: string) => resolveConflict(p, id, 'kept').ok], ['deleted', (p: Project, id: string) => resolveConflict(p, id, 'kept').ok && deleteConflicts(p, [id]).length > 0]] as const) {
    const devs = over(ids, { p: 'Petr jde ven.', z: 'Konec.' }, 'p', ['Petr jde pomalu ven.', TWO[1]], (c) => c.alt('p', 'x1'));
    const list = besides(devs[1]);
    decided += list.length;
    const ok = list.every((r) => decide(devs[1].p, r.id));
    devs[1].push();
    round(devs);
    clock += 5_000;
    devs[2].text('Konec dne.', 'z');
    round(devs);
    eq(`${name}: a record ${how} by the user is not told again`, [ok, devs.map((d) => besides(d).length)], [true, [0, 0, 0]]);
  }
  // (An edit and a text written over: two new texts both stay, nothing is told of them, #750.)
  // Short ones: „Ano“ is not in „Anonym.“, nor is it told by a record of another paragraph.
  {
    const devs = over(ids, { p: 'no', q: 'no', z: 'Konec.' }, 'p', ['Ano', 'Anonym.'], (c) => c.alt('p', 'x1'), ([a, b]) => {
      a.text('Ano', 'q');
      b.text('Kdo tam je?', 'q');
    });
    const found = ({ p }: Dev) => [...p.blocks.filter((b) => b.id === 'p').map((b) => b.text), ...(p.alts ?? []).filter((x) => x.b === 'p').map((x) => x.text), ...(p.mergeConflicts ?? []).filter((r) => r.state === 'open' && r.place?.item !== 'q').flatMap((r) => ((v) => [v.mine, v.other, v.was ?? ''])(viewConflict(p, r)))].includes('Ano');
    eq(`${name}: a short text written over is to be found too`, devs.map(found), [true, true, true]);
    short += besides(devs[0]).length;
  }
  // A long one is told in parts: none of them is offered as the whole version.
  {
    const long = Array.from({ length: 3_000 }, (_, i) => `slovo${i}`).join(' ');
    const devs = over(ids, { p: 'slovo0', z: 'Konec.' }, 'p', [long, TWO[1]], (c) => c.alt('p', 'x1'));
    const has = (d: Dev) => ['slovo7 ', ' slovo2999'].every((w) => shown(d).some((t) => t.includes(w)));
    eq(`${name}: a long text in parts, only to be copied`, [devs.map(has), devs.flatMap((d) => besides(d).filter((r) => String(r.other).length > 10_000 && viewConflict(d.p, r).canUseOther).length)], [[true, true, true], [0, 0, 0]]);
    parts += besides(devs[0]).length;
    // (The last part a few letters only, which are in the first one as well.)
    const tail = `${long.slice(0, 16_384)}ovo`;
    const more = over(ids, { p: 'slovo0', z: 'Konec.' }, 'p', [tail, TWO[1]], (c) => c.alt('p', 'x1'));
    const whole = (d: Dev) => shown(d).some((t) => t.includes(tail)) || besides(d).map((r) => String(r.other)).sort((x, y) => y.length - x.length).join('') === tail;
    eq(`${name}: … none of the parts is missing`, more.map(whole), [true, true, true]);
  }
  // The heading of a scene left out: told where it waits, in the stash – never over „OMITTED“.
  // (Two that have words in common are merged by words: neither of them is to be found whole.)
  for (const heads of [['EXT. LES - NOC', 'Kuchyň'], ['INT. BYT - NOC', 'EXT. LES - DEN']]) {
    const devs = over(ids, { p: 'Petr jde ven.', z: 'Konec.' }, 's', heads, (c) => c.omit('o1'));
    if (heads[1] === 'Kuchyň') eq(`${name}: a heading written over and left out is to be found`, devs.map((d) => heads.filter((h) => ![...shown(d), ...(d.p.stash?.items ?? []).map((x) => x.heading ?? '')].some((t) => t.includes(h)))), [[], [], []]);
    const [d] = devs;
    for (const r of besides(d)) {
      headings++;
      const used = resolveConflict(d.p, r.id, 'other').ok;
      eq(`… „Použít druhou“ leaves OMITTED there`, [used, r.place?.col, d.p.blocks.find((b) => b.id === 's')!.text], [true, 'stash', 'OMITTED']);
    }
  }
}
eq('each of those was told besides somewhere', [decided, short, parts, headings].map((n) => n > 0), [true, true, true, true]);
// A word written into a paragraph put away as an alternate, then deleted there by somebody who saw it (#778): nothing is
// told – not even when the others merge something else at the same time.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3]]) for (const other of [false, true]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text('Petr jde pomalu ven.');
  b.alt('p', 'x1');
  round(devs);
  const put = () => c.p.alts?.find((x) => x.id === 'x1');
  const there = put()?.text;
  clock += 5_000;
  if (put()) put()!.text = 'Petr jde ven.';
  c.push();
  if (other) {
    a.text('Konec filmu.', 'z');
    b.stash('z');
  }
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: a word in an alternate deleted by hand${other ? ', another paragraph merged' : ''}`, [there, put()?.text, devs.map((d) => (d.p.mergeConflicts ?? []).filter((x) => String(x.other).includes('pomalu')).length)], ['Petr jde pomalu ven.', 'Petr jde ven.', [0, 0, 0]]);
}
// A heading written over while its scene is left out (#750): „OMITTED“ stands there alone, the new heading is to be found.
for (const ids of [[1, 2], [2, 1]]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  devs[0].text('EXT. LES - NOC', 's');
  devs[1].omit('o1');
  round(devs);
  const found = (d: Dev) => [...shown(d), ...(d.p.stash?.items ?? []).map((x) => x.heading ?? '')].some((t) => t.includes('EXT. LES - NOC'));
  eq(`${ids.join('')}: a heading written over × its scene left out`, devs.map((d) => [d.p.blocks.find((b) => b.id === 's')!.text, found(d)]), Array(2).fill(['OMITTED', true]));
}
// A part of a word written × an alternate taken in (#778): it is in the one put away, nothing is told.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3]]) for (const one of [false, true]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text('Petr přijde ven.');
  b.alt('p', 'x1');
  if (one) {
    take(a, c);
    take(b, c);
  }
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: a part of a word × an alternate taken in${one ? ', one by one' : ''}`, devs.map((d) => [d.p.alts?.find((x) => x.id === 'x1')?.text, d.p.mergeConflicts?.length ?? 0]), Array(3).fill(['Petr přijde ven.', 0]));
}
// Two merge each its own word into the same alternate, neither knowing of the other (#778): both are to be found.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3], [2, 3, 1]]) for (const words of [['pomalu', 'potichu'], ['ne', 'už']]) for (const back of [false, true]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text(`Petr ${words[0]} jde ven.`);
  b.text(`Petr jde ven ${words[1]}.`);
  c.alt('p', 'x1');
  take(c, a);
  take(c, b);
  if (back) (take(b, a), take(a, b));
  else (take(a, b), take(b, a));
  round(devs);
  settle(devs);
  eq(`${ids.join('')}/${words[0]}: two put a word into the same alternate at once${back ? ', the other way' : ''}`, devs.map((d) => words.map((w) => shown(d).some((x) => x.split(/[ .]/).includes(w)))), Array(3).fill([true, true]));
}
// … also only by devices that have the words from their writers, who are away; and when one of two words is in the other version.
for (const ids of [[1, 2, 3, 4, 5], [5, 4, 3, 2, 1], [2, 1, 3, 5, 4]]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c, d, e] = devs;
  a.text('Petr pomalu jde ven.');
  b.text('Petr jde ven potichu.');
  take(a, d);
  take(b, e);
  c.alt('p', 'x1');
  take(c, d);
  take(c, e);
  round([c, d, e]);
  settle([c, d, e]);
  eq(`${ids.join('')}: words put into the same alternate by others at once`, [c, d, e].map((x) => ['pomalu', 'potichu'].map((w) => shown(x).some((t) => t.includes(w)))), Array(3).fill([true, true]));
}
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3], [2, 3, 1]]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text('Petr jde ven rychle.');
  a.text('Petr pomalu jde ven rychle.');
  b.text('Petr jde pomalu ven.');
  c.alt('p', 'x1');
  take(c, a);
  take(c, b);
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: two words, one of them also in the version that stays`, devs.map((d) => ['pomalu', 'rychle'].map((w) => shown(d).some((t) => t.includes(w)))), Array(3).fill([true, true]));
}
// Two put the same part of a word there at once (#778): it is there, nothing is told.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3], [2, 3, 1]]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text('Petr přijde ven.');
  take(a, c);
  b.alt('p', 'x1');
  take(b, a);
  take(b, c);
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: the same part of a word put into an alternate by two at once`, devs.map((d) => [d.p.alts?.find((x) => x.id === 'x1')?.text, d.p.mergeConflicts?.length ?? 0]), Array(3).fill(['Petr přijde ven.', 0]));
}
// Split and joined back, then put away for an alternate × a word written (#778): the word is where it was written.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3]]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b] = devs;
  a.text('Petr jde ven rychle.');
  b.split(9, 'p', 'q');
  b.join('q');
  b.alt('p', 'x1');
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: a word × split, joined and put away for an alternate`, devs.map((d) => [d.p.alts?.find((x) => x.id === 'x1')?.text, d.p.mergeConflicts?.length ?? 0]), Array(3).fill(['Petr jde ven rychle.', 0]));
}
// Left out, two take that back and leave it out again at once (#778): „OMITTED“ never goes whole (also of clients the order of
// whose numbers is not that of their texts).
for (const ids of [[1, 2, 3], [9, 10, 100], [10, 9, 100], [500_000_000, 1_200_000_000, 7]]) for (const again of [false, true]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  devs[0].omit('o1');
  round(devs);
  for (const d of devs.slice(0, 2)) {
    d.text('INT. BYT - DEN', 's');
    d.text('OMITTED', 's');
  }
  if (again) devs[2].restart();
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: a scene left out, two take it back and leave it out again${again ? ', opened again' : ''}`, devs.map((d) => [d.p.blocks.find((b) => b.id === 's')!.text, d.p.mergeConflicts?.length ?? 0]), Array(3).fill(['OMITTED', 0]));
}
// Somebody writes into an alternate, letter by letter, and takes a word merged into it away (#778): they saw it, nothing is told.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 1, 3]]) for (const reads of [0, 1, 2, 3]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const [a, b, c] = devs;
  a.text('Petr jde pomalu ven.');
  b.alt('p', 'x1');
  round(devs);
  ['Petr jde pomalu ven!', 'Petr jde pomalu ven!?', 'Petr jde pomalu ven!?!', 'Petr jde ven!'].forEach((t, i) => {
    clock += 1000;
    c.p.alts!.find((x) => x.id === 'x1')!.text = t;
    c.push();
    if (i < reads) (take(c, a), take(c, b));
  });
  round(devs);
  settle(devs);
  eq(`${ids.join('')}: an alternate written into letter by letter, a word deleted, ${reads} read`, devs.map((d) => [d.p.alts?.find((x) => x.id === 'x1')?.text, d.p.mergeConflicts?.length ?? 0]), Array(3).fill(['Petr jde ven!', 0]));
}
// Two leave a scene out, a third one changes its heading meanwhile (#778): „OMITTED“ once, the change is to be found.
for (const ids of [[1, 2, 3], [3, 2, 1], [10, 9, 100], [2, 3, 1]]) for (const t of ['INT. BYT - RÁNO', 'EXT. LES - NOC']) for (const first of [0, 1, 2]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  devs[0].omit('o0');
  devs[1].omit('o1');
  devs[2].text(t, 's');
  // (Everything there before anybody reads; or one of them hears of another one first.)
  if (first) take(devs[first], devs[first - 1]);
  for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
  for (const x of devs) x.read();
  round(devs);
  settle(devs);
  const found = (d: Dev) => [...shown(d), ...(d.p.stash?.items ?? []).map((x) => x.heading ?? '')].some((x) => x.includes(t));
  eq(`${ids.join('')}/${first}: two leave a scene out × its heading is now ${t}`, devs.map((d) => [d.p.blocks.find((b) => b.id === 's')!.text, found(d)]), Array(3).fill(['OMITTED', true]));
}
// The word written twice by one person into a heading written over before (#778): it is their text, it stays.
{
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, [1, 2, 3], false);
  devs[0].text('EXT. LES - NOC', 's');
  round(devs);
  devs[1].text('OMITTED (OMITTED)', 's');
  round(devs);
  devs[2].restart();
  round(devs);
  settle(devs);
  eq('OMITTED written twice by one person', devs.map((d) => d.p.blocks.find((b) => b.id === 's')!.text), Array(3).fill('OMITTED (OMITTED)'));
}
// Two (three) leave the same scene out at once (#778): „OMITTED“ stands there once, whatever comes first; nothing is told.
for (const n of [2, 3]) for (const ids of [[1, 2, 3], [3, 2, 1], [10, 9, 100]]) for (const first of [0, 1, 2]) for (const reads of [false, true]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  devs.slice(0, n).forEach((d, i) => d.omit(`o${i}`));
  if (first < 2) {
    give(devs[first], devs[2]);
    if (reads) devs[2].read();
    give(devs[1 - first], devs[2]);
    if (reads) devs[2].read();
    give(devs[2], devs[first]);
  }
  round(devs);
  settle(devs);
  const kept = (d: Dev) => JSON.stringify(d.p.stash).includes('Petr jde ven.');
  eq(`${n} leave a scene out at once (${ids.join('')}, ${first}, ${reads ? 'one by one' : 'at once'})`, devs.map((d) => [d.p.blocks.find((b) => b.id === 's')!.text, d.p.mergeConflicts?.length ?? 0, kept(d)]), Array(3).fill(['OMITTED', 0, true]));
  devs[1].restart();
  round(devs);
  settle(devs);
  eq('… opened again', devs.map((d) => d.p.blocks.find((b) => b.id === 's')!.text), Array(3).fill('OMITTED'));
}
// The same with two new headings, heard of one after the other.
for (const ids of [[1, 2, 3], [3, 2, 1], [2, 3, 1]]) for (const first of [0, 1]) {
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const heads = ['EXT. LES - NOC', 'Kuchyň'];
  devs[0].text(heads[0], 's');
  devs[1].text(heads[1], 's');
  devs[2].omit('o1');
  take(devs[first], devs[2]);
  take(devs[1 - first], devs[2]);
  round(devs);
  const found = (d: Dev, h: string) => [...shown(d), ...(d.p.stash?.items ?? []).map((x) => x.heading ?? '')].some((t) => t.includes(h));
  eq(`${ids.join('')}/${first}: two write the heading over × its scene left out`, devs.map((d) => [d.p.blocks.find((b) => b.id === 's')!.text, ...heads.map((h) => found(d, h))]), Array(3).fill(['OMITTED', true, true]));
}
// A record withdrawn as the text is back in the paragraph, then somebody writes on there: nothing is missing.
for (const [ia, ib] of [[1, 2], [2, 1]]) for (const who of ['the one who wrote it', 'the other one']) {
  const [a, b] = start({ p: 'Petr jde ven.', z: 'Konec.' }, [ia, ib], false);
  a.text('');
  b.text('Petr jde pomalu ven.');
  take(a, b);
  const told = b.p.mergeConflicts?.filter((r) => r.state === 'open').length;
  a.undo();
  round([a, b]);
  const w = who === 'the other one' ? a : b;
  const was = [w.p.blocks[1].text, (w.p.mergeConflicts ?? []).filter((r) => r.state === 'open').length];
  clock += 5_000;
  w.text('Petr moc jde velmi pomalu ven.');
  round([a, b]);
  eq(`${ia}${ib}: withdrawn, then ${who} writes on: nothing told`, [told, was, [a, b].map((d) => besides(d).length)], [1, ['Petr jde pomalu ven.', 0], [0, 0]]);
}
// … written on right after the only read that withdrew it, or an hour later: nothing was merged since.
for (const [ia, ib] of [[1, 2], [2, 1]]) for (const later of [5_000, 3_600_000]) {
  const [a, b] = start({ p: 'Petr jde ven.', z: 'Konec.' }, [ia, ib], false);
  a.text('');
  b.text('Petr jde pomalu ven.');
  take(a, b);
  a.undo();
  take(a, b);
  clock += later;
  b.text('Petr moc jde velmi pomalu ven.');
  a.text('Konec dne.', 'z');
  take(a, b);
  eq(`${ia}${ib}: … at once, ${later / 1000} s after: nothing told`, [b.p.blocks[1].text, besides(b).length], ['Petr moc jde velmi pomalu ven.', 0]);
}
// Put into the stash, the script comes first and the stash a moment after it: nothing is told in between.
for (const [ia, ib, ic] of [[1, 2, 3], [3, 2, 1]]) {
  const [a, b, c] = start({ p: 'Petr jde ven.', z: 'Konec.' }, [ia, ib, ic], false);
  a.text('');
  b.text('Petr jde pomalu ven.');
  take(a, b);
  a.undo();
  round([a, b, c]);
  c.stash('p');
  const p = c.p.stash;
  const all = Y.encodeStateAsUpdate(c.e.doc, Y.encodeStateVector(b.e.doc));
  // (The same without the stash: the paragraph deleted only.)
  const first = new Dev(9, false);
  Y.applyUpdate(first.e.doc, Y.encodeStateAsUpdate(b.e.doc));
  first.read();
  first.drop('p');
  take(first, b);
  eq(`${ia}${ib}${ic}: the paragraph is gone, the stash still to come: nothing told yet`, [besides(b).length, b.e.concurrent!.paras.nextLook() - clock <= 15_000], [0, true]);
  clock += 1_000;
  Y.applyUpdate(b.e.doc, all, REMOTE_ORIGIN);
  b.read();
  eq('… come: nothing told at all', [p?.paras[0].text, b.p.stash?.paras[0]?.text, besides(b).length, b.e.concurrent!.paras.nextLook()], ['Petr jde pomalu ven.', 'Petr jde pomalu ven.', 0, Infinity]);
  clock += 1_000;
  b.p.stash!.paras[0].text = 'Petr spí.';
  b.push();
  a.text('Konec dne.', 'z');
  take(a, b);
  eq('… written over there by one who saw it: nothing told', [b.p.stash?.paras[0]?.text, besides(b).length], ['Petr spí.', 0]);
}
/** Texts written over by people who had not seen one another's, the paragraph put away, moved: each is to be found. */
const lose = (seed: number, people: number, calm = false, over = false): string | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  clock = 1_800_000_000_000;
  const ids = [1, 2, 3, 4].slice(0, people).map((c) => [R(), c]).sort((x, y) => x[0] - y[0]).map(([, c]) => c);
  const devs = start({ p: 'Petr jde ven.', z: 'Konec.' }, ids, false);
  const wrote: string[] = [];
  // (No two of `over` begin or end alike: a short text of another one's letters is an edit, merged by letters.)
  const words = [...(seed % 3 ? [...TWO, 'Kdo tam je?'] : ['Ano', over ? 'Ne!' : 'Ne.', 'Kdo?']), ...(over ? ['Zvoní telefon', 'Bouřka', 'Hluk'] : [])];
  /** Written over by somebody who had it on the screen (`over`, #750). */
  const seen = new Set<string>();
  const log = [`(${ids.join()})`];
  const write = (n: number) => {
    const t = words[wrote.length];
    for (const x of wrote) if (devs[n].p.blocks.find((b) => b.id === 'p')?.text.includes(x)) seen.add(x);
    wrote.push(t);
    log.push(`${n} writes ${t}`);
    devs[n].text(t);
  };
  const first = int(people);
  write(first);
  if (R() < 0.8) write((first + 1 + int(people - 1)) % people);
  let moved = 0;
  for (let i = 3 + int(over ? 10 : 6); i > 0; i--) {
    clock += 1000;
    const [n, op, how] = [int(people), R(), R()];
    const b = devs[n].p.blocks.find((x) => x.id === 'p');
    if (op < 0.6) {
      const v = (n + 1 + int(people - 1)) % people;
      log.push(`${n} ⇒ ${v}`);
      take(devs[n], devs[v]);
    } else if (op < (over ? 0.85 : 0.7) && (over ? b : b?.text === 'Petr jde ven.') && wrote.length < words.length) write(n);
    else if (b && moved < 2) {
      moved++;
      log.push(`${n} ${how < 0.65 ? 'alternate' : how < 0.85 ? 'stash' : 'moves'}`);
      if (how < 0.65) devs[n].alt('p', `x${moved}`);
      else if (how < 0.85) devs[n].stash('p');
      else devs[n].move('p', devs[n].p.blocks.length - 1);
    }
  }
  // (Every other calm one: the user is done with what was told besides so far – it never comes again.)
  const done = new Set<string>();
  if (calm && (seed >> 2) % 2) {
    round(devs);
    const told = besides(devs[0]).filter((r) => resolveConflict(devs[0].p, r.id, 'kept').ok).map((r) => String(r.other));
    // (Also a text that was in the list only within another one.)
    for (const t of [...told, ...wrote.filter((w) => told.some((x) => x.includes(w)) && !shown(devs[0]).some((x) => x.includes(w)))]) done.add(t);
    devs[0].push();
    round(devs);
    if (devs.some((d) => besides(d).some((r) => done.has(String(r.other))))) return `seed ${seed}: ${log.join(' ; ')} ⇒ decided and told again`;
  }
  const rest = calm ? quiet(devs) : void settle(devs);
  if (rest) return `seed ${seed}: ${log.join(' ; ')} ⇒ ${rest}`;
  const gone = devs.map((d) => wrote.filter((t) => !done.has(t) && !seen.has(t) && !shown(d).some((x) => x.includes(t)))).find((x) => x.length);
  if (Math.max(...devs.map((d) => besides(d).length)) > wrote.length) return `seed ${seed}: ${log.join(' ; ')} ⇒ told too much`;
  return gone ? `seed ${seed}: ${log.join(' ; ')} ⇒ ${JSON.stringify(gone)}` : null;
};
{
  const [from, count] = [1, 1200];
  const bad = Array.from({ length: count }, (_, i) => lose((from + i) * 104_729, i % 2 ? 3 : 4, (i >> 1) % 2 === 1)).filter((x) => x !== null);
  eq('random orders: no text written over is missing', [bad.length, bad.sort((x, y) => x.length - y.length).slice(0, 8)], [0, []]);
  const over = Array.from({ length: count }, (_, i) => lose((from + i) * 86_028_121, i % 3 + 2, (i >> 2) % 2 === 1, true)).filter((x) => x !== null);
  // (Orders that once lost one: put away as an alternate by its writer, the paragraph moved by one who had both.)
  const once = [lose(768_082_486, 3), lose(149_343_554, 3), lose(1_654_299_284, 3, true), lose(1_112_326_709, 4), lose(721_345_794_585, 4, true, true), lose(1_609_242_031_426, 3, false, true), lose(60_714_948_592_597, 4, false, true), lose(198_127_580_237_776, 3, false, true), lose(35_042_952_892_503, 4, false, true), lose(35_042_952_892_503, 4, true, true), lose(1_163_018_582_141, 4), lose(955_293_849_872_877, 4, true, true), lose(1_127_043_229_565_270, 4, true, true)].filter((x) => x !== null);
  eq('… orders that once lost one', [once.length, once], [0, []]);
  eq('… also when whole paragraphs are written over all the time', [over.length, over.sort((x, y) => x.length - y.length).slice(0, 8)], [0, []]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
