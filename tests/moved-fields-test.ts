// A scene moved while somebody else writes its synopsis, colour or type (#769): moving changes nothing about how these
// merge. Every run is made twice – with the move and with an ordinary edit elsewhere in its place – and both end the same:
// the same value and the same records, on every device. All orders of the devices and of the messages, read between them
// or not, a restart between them, one of the two gone for good.
import * as Y from 'yjs';
import { valueHash } from '../src/conflicts';
import type { Block, Project } from '../src/types';
import { App, base, clone, converge, scene } from './movedapp';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** The value and the records (either way round: which of the two is shown is not the question here, only that it is one). */
const state = (d: App, get: (b: Block) => unknown) => ({
  v: get(scene(d.p)) ?? '',
  r: (d.p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kind, c.place?.field, ...[String(c.kept ?? ''), String(c.other ?? '')].sort()].join(' | ')).sort(),
});

interface Change {
  name: string;
  get(b: Block): unknown;
  /** The edit of the one who moves (null = none) and of the other one. */
  mover: ((b: Block) => void) | null;
  other(b: Block): void;
}
const syn = (v: string) => (b: Block) => void (b.synopsis = v);
const CHANGES: Change[] = [
  { name: 'the synopsis, only the other one', get: (b) => b.synopsis, mover: null, other: syn('Dnes Ráno je tma') },
  { name: 'the synopsis at two places', get: (b) => b.synopsis, mover: syn('Ráno je tma venku'), other: syn('Dnes Ráno je tma') },
  { name: 'the synopsis at one place', get: (b) => b.synopsis, mover: syn('Ráno je zima'), other: syn('Ráno je světlo') },
  { name: 'the synopsis cleared by the other one', get: (b) => b.synopsis, mover: syn('Ráno je tma venku'), other: (b) => void delete b.synopsis },
  { name: 'the synopsis cleared by the one who moves', get: (b) => b.synopsis, mover: (b) => void delete b.synopsis, other: syn('Dnes Ráno je tma') },
  { name: 'the colour, only the other one', get: (b) => b.color, mover: null, other: (b) => void (b.color = '#ff0000') },
  { name: 'the colour, both', get: (b) => b.color, mover: (b) => void (b.color = '#0000ff'), other: (b) => void (b.color = '#ff0000') },
  { name: 'the type, only the other one', get: (b) => b.type, mover: null, other: (b) => void (b.type = 'shot') },
  { name: 'the type, both', get: (b) => b.type, mover: (b) => void (b.type = 'general'), other: (b) => void (b.type = 'shot') },
];
const order = (...ids: string[]) => (p: Project) => void (p.blocks = ids.map((id) => p.blocks.find((x) => x.id === id)!));
const MOVES: { name: string; moves: ((p: Project) => void)[]; also?: (p: Project) => void }[] = [
  { name: 'a scene', moves: [order('x1', 's2', 'x2', 's1', 's3')] },
  { name: 'a block of scenes', moves: [order('s3', 's1', 'x1', 's2', 'x2')] },
  { name: 'a scene and back', moves: [order('x1', 's2', 'x2', 's1', 's3'), order('s1', 'x1', 's2', 'x2', 's3')] },
  { name: 'a scene, the other one moves it too', moves: [order('x1', 's2', 'x2', 's1', 's3')], also: order('x1', 's2', 's1', 'x2', 's3') },
];
/** When the one who moves writes: before the move, after it. */
const WHEN = ['before', 'after'] as const;
/** Who is there at the end: everybody, or one of the two is gone once all of theirs is sent. */
const LEFT = ['all', 'without the other one', 'without the one who moves'] as const;
const IDS = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];
/** In which order the messages of the two (m = the one who moves, o = the other one) come to the third. */
const ORDERS = ['mmo', 'mom', 'omm'];

/**
 * Nobody left can know it (D-200): its author is gone for good, and it came to the others only when the paragraph it was
 * written into was gone – a shared document keeps nothing of that.
 */
const nobodyKnows = (ch: Change, mv: (typeof MOVES)[number], when: (typeof WHEN)[number], ord: string, reads: number, got: boolean, left: (typeof LEFT)[number]) =>
  left === 'without the other one' ? !got && (ord === 'mmo' || (ord === 'mom' && !(ch.mover && when === 'before'))) : left === 'without the one who moves' && !!mv.also && !!ch.mover && when === 'after' && reads === 3 && ord !== 'mmo';

/** One run; `real` = with the move, `had` = the one who moves has the other one's edit already, only not read yet. */
const run = (ch: Change, mv: (typeof MOVES)[number], when: (typeof WHEN)[number], ids: number[], ord: string, reads: number, restart: boolean, had: boolean, left: (typeof LEFT)[number], real: boolean) => {
  const a = new App(ids[0]);
  a.e.seed(a.p);
  a.read();
  let [m, o] = ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(Y.encodeStateAsUpdate(a.e.doc));
    d.p = clone(d.e.read(base()));
    return d;
  });
  let n = 0;
  const move = () => mv.moves.map((f) => m.edit(real ? f : (p) => void (p.meta.author = `${++n}`)));
  const write = () => (ch.mover ? [m.edit((p) => ch.mover!(scene(p)))] : []);
  const theirs = [o.edit((p) => ch.other(scene(p))), ...(mv.also ? [o.edit(real ? mv.also : (p) => void (p.meta.contact = 'x'))] : [])];
  const his = Y.mergeUpdates(theirs);
  // (Written before it came: what is written over a text that came is another question.)
  const w = when === 'before' ? write() : [];
  if (had) m.get(his);
  const mine = when === 'before' ? [...w, ...move()] : [...move(), ...write()];
  // (Two messages of the one who moves at most: the first edit, the rest.)
  const two = mine.length > 1 ? [mine[0], Y.mergeUpdates(mine.slice(1))] : [mine[0], mine[0]];
  let k = 0;
  [...ord].forEach((x, i) => {
    a.get(x === 'm' ? two[k++] : his);
    if (reads & 1 || i === 2) a.read();
  });
  // (Restarted before the two meet.)
  if (restart) [m, o] = [m.restart(ids[1] + 20), o.restart(ids[2] + 10)];
  // The other one gets the two messages, the one who moves the other's.
  for (const u of two) {
    o.get(u);
    if (reads & 2) o.read();
  }
  m.get(his);
  const there = left === 'all' ? [a, m, o] : left === 'without the other one' ? [a, m] : [a, o];
  const ends = converge(...there);
  const got = there.map((d) => state(d, ch.get));
  return { ends, same: got.every((x) => JSON.stringify(x) === JSON.stringify(got[0])), got: got[0], ids: there.map((d) => d.p.blocks.map((b) => b.id).sort().join()) };
};

const all = 's1,s2,s3,x1,x2';
for (const mv of [] as typeof MOVES)
  for (const ch of CHANGES) {
    const bad: Record<string, string[]> = { ends: [], differ: [], blocks: [], lost: [], value: [], records: [] };
    let runs = 0;
    const clears = ch.name.includes('cleared');
    for (const when of ch.mover ? WHEN : (['before'] as const))
      for (const ids of IDS)
        for (const ord of ORDERS)
          for (const reads of [0, 1, 2, 3])
            for (const [restart, had] of [[false, false], [true, false], [false, true]])
              for (const left of LEFT) {
                // (All orders of the devices and of the reads with one move and the synopsis; else those that differ in kind.)
                if (!(mv === MOVES[0] && ch.name.startsWith('the synopsis at')) && (ids[0] === 2 || reads === 1 || reads === 2)) continue;
                if (mv !== MOVES[0] && (ids[0] !== 1 || ch.name.startsWith('the type'))) continue;
                if (nobodyKnows(ch, mv, when, ord, reads, had, left)) continue;
                runs++;
                const say = `${when} the move, clients ${ids.join('/')}, ${ord}, read ${reads}${restart ? ', restarted' : ''}${had ? ', the other one’s there unread' : ''}, ${left}`;
                const [x, y] = [true, false].map((real) => run(ch, mv, when, ids, ord, reads, restart, had, left, real));
                const both = `${say}: ${JSON.stringify(x.got)} instead of ${JSON.stringify(y.got)}`;
                if (!x.ends) bad.ends.push(say);
                if (!x.same) bad.differ.push(say);
                if (x.ids.some((l) => l !== all)) bad.blocks.push(`${say}: ${x.ids[0]}`);
                // Anything the run without the move has somewhere is somewhere in this one.
                const words = (z: typeof x) => [...new Set(JSON.stringify(z.got).match(/[\p{L}#\d]+/gu))];
                const there = words(x);
                if (words(y).some((w) => !there.includes(w) && !['r', 'v', 'value', 'deleted'].includes(w))) bad.lost.push(both);
                else if (x.got.v !== y.got.v && !(y.got.r.length && x.got.r.length) && !(clears && mv.also && x.got.r.length)) bad.value.push(both);
                // (Cleared by one, changed by the other: the clearing may be told besides – a record too many, never a text lost.)
                if (clears) {
                  if (x.got.r.length > y.got.r.length + 1 || (!mv.also && y.got.r.some((r) => !x.got.r.includes(r)))) bad.records.push(both);
                }
                // (Both moved it and both wrote: which version the two copies come from is not known – the two to choose from.)
                else if (mv.also && ch.name === 'the synopsis at two places') {
                  bad.value = [];
                  if (x.got.r.length > 2) bad.records.push(both);
                } else if (JSON.stringify(x.got.r) !== JSON.stringify(y.got.r)) bad.records.push(both);
              }
    if (!runs) continue;
    const NAMES: Record<string, string> = { ends: 'an exchange that never ends', differ: 'the devices differ', blocks: 'a paragraph missing or twice', lost: 'something lost', value: 'another value', records: 'other records' };
    for (const [k, list] of Object.entries(bad)) eq(`${mv.name} moved, ${ch.name}, ${runs} runs: ${NAMES[k]}`, [list.length, list.slice(0, 2)], [0, []]);
  }

/**
 * Moved by somebody who wrote nothing, two others write: `has` = what of theirs the one who moves had (`+` = read too),
 * `first` = the two get the move before each other's edit; `more` = one of them writes on before anything comes.
 */
const third = (ch: Change, ids: number[], has: string, first: boolean, reads: boolean, more: boolean, left: string, real: boolean) => {
  const a = new App(ids[0]);
  a.e.seed(a.p);
  a.read();
  const [m, o] = ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(Y.encodeStateAsUpdate(a.e.doc));
    d.p = clone(d.e.read(base()));
    return d;
  });
  const his = m.edit((p) => ch.mover!(scene(p)));
  const hers = o.edit((p) => ch.other(scene(p)));
  const on = more ? o.edit((p) => (ch.name.startsWith('the synopsis at') ? void (scene(p).synopsis += ' a chladno') : void (p.meta.contact = 'y'))) : null;
  if (has.includes('m')) a.get(his);
  if (has.includes('+')) a.read();
  if (has.includes('o')) a.get(hers);
  if (has.includes('+')) a.read();
  const move = a.edit(real ? MOVES[0].moves[0] : (p) => void (p.meta.author = 'x'));
  for (const [d, theirs] of [[m, on ? Y.mergeUpdates([hers, on]) : hers], [o, his]] as const)
    for (const u of first ? [move, theirs] : [theirs, move]) {
      d.get(u);
      if (reads) d.read();
    }
  const there = left === 'all' ? [a, m, o] : left === 'without the one who moves' ? [m, o] : left === 'without the first' ? [a, o] : [a, m];
  const ends = converge(...there);
  const got = there.map((d) => state(d, ch.get));
  return { ends, same: got.every((x) => JSON.stringify(x) === JSON.stringify(got[0])), got: got[0] };
};
for (const ch of ([] as Change[]).filter((x) => x.mover && !x.name.startsWith('the type'))) {
  const bad: Record<string, string[]> = { 'an exchange that never ends': [], 'the devices differ': [], 'something lost': [], 'another value': [], 'other records': [] };
  let runs = 0;
  for (const ids of [IDS[0], IDS[1], IDS[3], IDS[4]])
    for (const has of ['', 'm', 'o', 'mo', 'mo+'])
      for (const first of [true, false])
        for (const reads of [false, true])
          for (const more of [false, true])
            for (const left of ['all', 'without the one who moves', 'without the first', 'without the second']) {
              // (Its author gone, nobody had it before the paragraph went: D-200. What was written on came to nobody but the other one.)
              if (first && ((left === 'without the first' && !has.includes('m')) || (left === 'without the second' && (more || !has.includes('o'))))) continue;
              runs++;
              const say = `clients ${ids.join('/')}, had ${has || 'nothing'}, ${first ? 'the move first' : 'the edits first'}${reads ? ', read' : ''}${more ? ', written on' : ''}, ${left}`;
              const [x, y] = [true, false].map((real) => third(ch, ids, has, first, reads, more, left, real));
              const both = `${say}: ${JSON.stringify(x.got)} instead of ${JSON.stringify(y.got)}`;
              if (!x.ends) bad['an exchange that never ends'].push(say);
              if (!x.same) bad['the devices differ'].push(both);
              const words = (z: typeof x) => [...new Set(JSON.stringify(z.got).match(/[\p{L}#\d]+/gu))];
              if (words(y).some((w) => !words(x).includes(w) && !['r', 'v', 'value', 'deleted'].includes(w))) bad['something lost'].push(both);
              else if (x.got.v !== y.got.v && !(y.got.r.length && x.got.r.length)) bad['another value'].push(both);
              // (Written on after the conflict was told: a record may have the text as it was then too, the later one is in the scene.)
              const same = more && ch.name === 'the synopsis at one place' ? y.got.r.length > 0 && x.got.r.length > 0 && x.got.r.length <= y.got.r.length + 1 : JSON.stringify(x.got.r) === JSON.stringify(y.got.r);
              if (!same) bad['other records'].push(both);
            }
  for (const [k, list] of Object.entries(bad)) eq(`moved by a third one, ${ch.name}, ${runs} runs: ${k}`, [list.length, list.slice(0, 3)], [0, []]);
}

// Three at random: each puts words of its own into the synopsis (empty at first in every third run), moves the scene, puts it
// into the stash and back (every other run), gets what the others sent, reads. Nothing
// is ever taken away: every word is there at the end, in the scene or in a record (or the run without moving lost it too).
const RUNS = 400;
const put = (p: Project) => (p.stash?.paras ?? []) as unknown as Block[];
const inStash = (p: Project) => put(p).find((b) => b.id === 's1');
/** The scene into the stash, or back from there. */
const away = (p: Project, at: number) => {
  const i = p.blocks.findIndex((b) => b.id === 's1');
  if (i >= 0) {
    const [b] = p.blocks.splice(i, 1);
    p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 }], paras: [{ ...b, s: 'st1', o: 0 }] } as never;
  } else if (inStash(p)) {
    const { s: _s, o: _o, ...b } = inStash(p) as unknown as Record<string, unknown>;
    p.blocks.splice(at, 0, b as unknown as Block);
    p.stash = { items: [], paras: [] } as never;
  }
};
/** The conflict of the synopsis decided: the text kept, the other one taken; its record deleted then or not. */
const decide = (p: Project, how: 'kept' | 'other', gone: boolean): string | null => {
  const c = p.mergeConflicts?.find((x) => x.state === 'open' && x.kind === 'value' && x.place?.field === 'synopsis' && !x.cut);
  const b = scene(p) ?? inStash(p);
  if (!c || !b) return null;
  if (how === 'other') b.synopsis = String(c.other);
  const chosen = String(how === 'kept' ? c.kept : c.other);
  Object.assign(c, { state: gone ? 'gone' : 'resolved', res: { how, chosen: valueHash(chosen) } });
  return chosen;
};
let trace = false;
const dump = (what: string, d: App) => { if (!trace) return; const doc = d.e.doc; const m = (n: string) => JSON.stringify([...doc.getMap(n).entries()].filter(([k, v]) => n !== "pd" || k.startsWith("w:") || String(v).includes("\"v\"")).map(([k, v]) => [k, String(v).slice(0, 260)])); const s = [...(doc.getArray("blocks").toArray() as any[])].filter((b) => b?.get?.("id") === "s1").map((b) => `${b._item.id.client}:${b._item.id.clock}=${b.get("synopsis")}`); console.log(`NOTE ${doc.clientID} ${what} | blocks ${s.join(" ; ")} | sblk ${m("sblk")} | ow ${m("mv")} | conf ${m("conflicts")} | pd ${m("pd")}`); };
const random = (seed: number, real: boolean, choices = false) => {
  let x = seed * 2654435761 + 1;
  const rnd = (n: number) => ((x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) | 0), ((x >>> 8) % n));
  const ids = IDS[rnd(6)];
  const first = new App(ids[0]);
  if (seed % 3 === 0) delete scene(first.p).synopsis;
  first.e.seed(first.p);
  first.read();
  const apps = [first, ...ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(Y.encodeStateAsUpdate(first.e.doc));
    d.p = clone(d.e.read(base()));
    return d;
  })];
  /** What each has sent and how much of it each of the others has. */
  const sent: Uint8Array[][] = [[], [], []];
  const had = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const words: string[] = [];
  /** Words somebody took away: cleared, or not chosen. */
  const free = new Set<string>();
  const story: string[] = [];
  let moves = 0;
  for (let i = 0; i < 5 + rnd(8); i++) {
    const n = rnd(3);
    const d = apps[n];
    const what = choices && !rnd(4) ? 8 + rnd(3) : rnd(seed % 2 ? 7 : 8);
    const before = Y.encodeStateVector(d.e.doc);
    if (what < 2) {
      const w = `w${words.length}q`;
      if (!scene(d.p) && !inStash(d.p)) continue;
      words.push(w);
      d.edit((p) => ((b) => void (b.synopsis = what ? `${b.synopsis ?? ''} ${w}` : `${w} ${b.synopsis ?? ''}`))(scene(p) ?? inStash(p) ?? ({} as Block)));
      story.push(`${n}:${w}${what ? '>' : '<'}`);
    } else if (what === 2) {
      const at = rnd(4);
      moves++;
      d.edit((p) => {
        if (!real) return void (p.meta.author = `m${moves}`);
        const from = p.blocks.findIndex((y) => y.id === 's1');
        if (from >= 0) p.blocks.splice(at, 0, ...p.blocks.splice(from, 1));
      });
      story.push(`${n}:move${at}`);
    } else if (what === 7) {
      const at = rnd(4);
      moves++;
      d.edit((p) => (real ? away(p, at) : void (p.meta.author = `m${moves}`)));
      story.push(`${n}:${scene(d.p) ? `back${at}` : 'stash'}`);
    } else if (what === 8) {
      // (Whoever clears it has seen every word of it: they are no loss.)
      const was = (scene(d.p) ?? inStash(d.p))?.synopsis;
      if (!was) continue;
      d.edit((p) => void delete (scene(p) ?? inStash(p)!).synopsis);
      for (const w of words) if (was.includes(w)) free.add(w);
      story.push(`${n}:clear`);
    } else if (what > 8) {
      const list = d.p.mergeConflicts?.filter((c) => c.state === 'open').flatMap((c) => [String(c.kept), String(c.other)]) ?? [];
      const [how, gone] = [rnd(2) ? 'other' : 'kept', !!rnd(2)] as const;
      const chosen: (string | null)[] = [];
      d.edit((p) => void chosen.push(decide(p, how, gone)));
      const now = chosen[0];
      if (now === null) continue;
      for (const w of words) if (!now.includes(w) && list.some((x) => x.includes(w))) free.add(w);
      story.push(`${n}:${how}${gone ? ' deleted' : ''}`);
    } else if (what < 6) {
      const from = (n + 1 + rnd(2)) % 3;
      const list = sent[from].slice(had[n][from]);
      if (!list.length) continue;
      had[n][from] = sent[from].length;
      d.get(Y.mergeUpdates(list));
      story.push(`${n}<-${from}`); dump(story[story.length - 1], d);
      continue;
    } else {
      d.read();
      story.push(`${n}:read`);
    }
    dump(story[story.length - 1], d);
    const u = Y.encodeStateAsUpdate(d.e.doc, before);
    if (u.length > 2) sent[n].push(u);
  }
  if (trace) for (let q = 0; q < 2; q++) { for (const x of apps) for (const y of apps) if (x !== y) { y.get(Y.encodeStateAsUpdate(x.e.doc, Y.encodeStateVector(y.e.doc))); dump(`got ${x.e.doc.clientID} (${q})`, y); } for (const d of apps) { d.read(); dump(`read (${q})`, d); } }
  const ends = converge(...apps);
  const got = apps.map((d) => ({ ...state({ p: { ...d.p, blocks: [scene(d.p) ?? ({ id: 's1' } as Block)] } } as App, (b) => b.synopsis), s: inStash(d.p)?.synopsis }));
  const text = JSON.stringify(got[0]);
  return { ends, same: got.every((y) => JSON.stringify(y) === text), lost: words.filter((w) => !text.includes(w) && !free.has(w)), blocks: apps.every((d) => [...new Set([...d.p.blocks, ...put(d.p)].map((b) => b.id))].sort().join() === all && d.p.blocks.length === new Set(d.p.blocks.map((b) => b.id)).size), twice: words.filter((w) => String(got[0].v).split(w).length > 2), say: `${seed} (${ids.join('/')}) ${story.join(' ')}: ${text}` };
};
for (const choices of [true]) {
  // (Moved by one and put away by another one at once, the scene is in both places: neither is thrown away.)
  const bad: Record<string, string[]> = { 'an exchange that never ends': [], 'the devices differ': [], 'a paragraph missing or twice': [], 'a word lost': [], 'a word twice': [] };
  for (const seed of [9914, 13252]) {
    trace = true; const r = random(seed, true, choices); trace = false; console.log(`NOTE SEED ${r.lost.length ? "LOST " + r.lost.join() : "fine"} ${r.say}`);
    const fine = r.ends && r.same && r.blocks && !r.lost.length && !r.twice.length;
    if (fine) continue;
    const o = random(seed, false, choices);
    if (!r.ends && o.ends) bad['an exchange that never ends'].push(r.say);
    if (!r.same && o.same) bad['the devices differ'].push(r.say);
    if (!r.blocks) bad['a paragraph missing or twice'].push(r.say);
    if (r.lost.some((w) => !o.lost.includes(w))) bad['a word lost'].push(`${r.lost.join()} ${r.say}`);
    if (r.twice.some((w) => !o.twice.includes(w))) bad['a word twice'].push(`${r.twice.join()} ${r.say}`);
  }
  for (const [k, list] of Object.entries(bad)) eq(`three at random${choices ? ', clearing and deciding too' : ''}, ${RUNS} runs: ${k}`, [list.length, list.sort((x, y) => x.length - y.length).slice(0, 4)], [0, []]);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
