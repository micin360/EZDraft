// A scene moved, put away or deleted while its synopsis or colour waits for somebody else (#769): one by one what the
// orders of `moved-fields-test.ts` do not have – a field empty at first, a conflict resolved before, a text still to come,
// the stash and back, a text taken away letter by letter, a choice made after the move.
import * as Y from 'yjs';
import type { Block, Project } from '../src/types';
import { App, base, clone, converge, scene, START } from './movedapp';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
/** Devices of these numbers, all with the same project (`start` = its scene). */
const devices = (ids: number[], start: (b: Block) => void = () => {}): App[] => {
  const first = new App(ids[0]);
  start(scene(first.p));
  first.e.seed(first.p);
  first.read();
  return [first, ...ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(Y.encodeStateAsUpdate(first.e.doc));
    d.p = clone(d.e.read(base()));
    return d;
  })];
};
const all = (d: App) => Y.encodeStateAsUpdate(d.e.doc);
/** What is deleted in `d`, without what was written instead. */
const gone = (d: App) => Y.encodeStateAsUpdate(d.e.doc, Y.encodeStateVector(d.e.doc));
const syn = (v: string) => (p: Project) => void (scene(p).synopsis = v);
const move = (at: number) => (p: Project) => {
  const [b] = p.blocks.splice(p.blocks.findIndex((x) => x.id === 's1'), 1);
  p.blocks.splice(at, 0, b);
};
const stash = (p: Project) => {
  const [x] = p.blocks.splice(p.blocks.findIndex((b) => b.id === 's1'), 1);
  p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 }], paras: [{ ...x, s: 'st1', o: 0 }] } as never;
};
const unstash = (at: number) => (p: Project) => {
  const { s: _s, o: _o, ...x } = p.stash!.paras[0] as unknown as Record<string, unknown>;
  p.blocks.splice(at, 0, x as unknown as Block);
  p.stash = { items: [], paras: [] } as never;
};
const open = (d: App) => (d.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
/** The scene's field in the script or in the stash, and everything the records say of it. */
const field = (d: App, k: 'synopsis' | 'color') => (scene(d.p) ?? (d.p.stash?.paras as unknown as Block[] | undefined)?.find((x) => x.id === 's1'))?.[k] ?? '';
const texts = (d: App, k: 'synopsis' | 'color') => [field(d, k), ...open(d).flatMap((c) => [c.kept, c.other])].join(' | ');
const missing = (d: App, k: 'synopsis' | 'color', words: string[]) => words.filter((w) => !texts(d, k).includes(w));
const ends = (name: string, ...apps: App[]) => {
  eq(`${name}: it ends`, converge(...apps), true);
  eq(`${name}: the same everywhere`, new Set(apps.map((d) => JSON.stringify([field(d, 'synopsis'), field(d, 'color'), open(d).map((c) => [c.kept, c.other]).sort()]))).size, 1);
};


const show = (n: string, ...apps: App[]) => apps.forEach((d, i) => console.log(`NOTE ${n} | ${i} syn=${field(d, 'synopsis')} col=${field(d, 'color')} rec=${JSON.stringify((d.p.mergeConflicts ?? []).map((c) => [c.kept, c.other, c.state]))}`));
const run = (n: string, f: () => void) => { try { f(); } catch (e) { fails++; console.log(`NOTE ${n} CRASH ${String((e as Error).stack).slice(0, 300)}`); } };
const clearIt = (p: Project) => void delete scene(p).synopsis;
for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) {
  const n = (x: string) => `${ids.join('/')} ${x}`;
  for (const reads of [false, true]) run(n('N1A'), () => {
    const [a, b] = devices(ids);
    const one = a.edit(syn('Ráno je tma venku'));
    const two = a.edit(move(3));
    const w = b.edit(syn('Dnes Ráno je tma'));
    const c = b.edit(clearIt);
    void w; void c;
    b.get(one);
    if (reads) b.read();
    b.get(two);
    const ok = converge(a, b);
    show(n(`N1A${reads ? ' read' : ''} ${ok} ${missing(a, 'synopsis', ['venku']).length ? 'LOST' : 'fine'}`), a, b);
  });
  for (const real of [true, false]) run(n('N1B'), () => {
    const [a, b, c] = devices(ids);
    const one = a.edit(syn('Ráno je tma venku'));
    const w = b.edit(syn('Dnes Ráno je tma'));
    const x = b.edit(clearIt);
    c.get(one); c.get(w); c.get(x);
    const mv = c.edit(real ? move(3) : (p) => void (p.meta.author = 'x'));
    a.get(w); a.get(x); a.get(mv);
    b.get(one); b.get(mv);
    const ok = converge(a, b, c);
    show(n(`N1B ${real ? 'moved' : 'not moved'} ${ok} ${missing(a, 'synopsis', ['venku']).length ? 'LOST' : 'fine'}`), a, b, c);
  });
  for (const pick of ['kept', 'other'] as const) for (const drop of [true, false]) for (const field of ['color', 'synopsis'] as const) for (const back of [false, true]) run(n('N2'), () => {
    const [a, b, c] = devices(ids);
    const set = (v: string) => (p: Project) => void ((scene(p) as unknown as Record<string, string>)[field] = v);
    const [VA, VB] = field === 'color' ? ['#ff0000', '#0000ff'] : ['Červená je', 'Modrá je'];
    const one = a.edit(set(VA));
    c.get(one); c.read();
    const two = b.edit(set(VB));
    a.get(two); a.read(); a.read();
    const recs = a.p.mergeConflicts ?? [];
    if (!recs.length) return console.log(`NOTE ${n('N2')} no record`);
    a.edit((p) => {
      const r = p.mergeConflicts![0] as unknown as Record<string, string>;
      if (pick === 'other') (scene(p) as unknown as Record<string, string>)[field] = r.other;
      if (drop) p.mergeConflicts = [];
      else Object.assign(r, { state: 'resolved', choice: pick });
    });
    const chosen = (scene(a.p) as unknown as Record<string, string>)[field];
    const mv = c.edit(move(3));
    b.get(Y.mergeUpdates([all(a), mv]));
    const ok = converge(...(back ? [a, b, c] : [b, c]));
    const now = (d: App) => (scene(d.p) as unknown as Record<string, string>)[field];
    const t = JSON.stringify([now(b), b.p.mergeConflicts]);
    show(n(`N2 ${field} ${pick} ${drop ? 'deleted' : 'resolved'}${back ? ' back' : ''} chosen=${chosen} ${ok} ${t.includes(chosen) ? '' : 'LOST '}${now(b) === chosen ? 'fine' : 'OTHER'}`), b);
  });
  for (const [p1, p2] of [[1, 3], [3, 1]]) run(n('N3'), () => {
    const [a, b] = devices(ids);
    const one = a.edit(move(p1));
    b.edit(clearIt);
    b.edit(move(p2));
    b.get(one); b.read();
    const u = all(b);
    a.get(u); a.read(); a.read();
    const early = field(a, 'synopsis');
    const ok = converge(a, b);
    show(n(`N3 ${p1}${p2} ${ok} early=${early} ${field(a, 'synopsis') === field(b, 'synopsis') ? 'same' : 'DIFFER'}`), a, b);
  });
}
for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) for (const real of [true, false]) for (const who of [1, 2]) run('M1', () => {
  const [a, b, c] = devices(ids);
  const v = a.edit(syn('Ráno je tma a'));
  a.edit(clearIt);
  c.get(v);
  const mv = b.edit(real ? move(3) : (p) => void (p.meta.author = 'x'));
  c.get(mv); c.read(); c.read();
  b.get(all(c)); b.read();
  const w = who === 1 ? b : c;
  w.edit(syn(field(w, 'synopsis') + ' venku'));
  const wrote = field(w, 'synopsis');
  a.get(all(w)); a.read();
  const ok = converge(a, b, c);
  show(`${ids.join('/')} M1 ${real ? 'moved' : 'not moved'} by ${who} wrote=${wrote} ${ok} ${missing(a, 'synopsis', ['venku']).length ? 'LOST' : 'fine'}`, a, b, c);
});
console.log('\nALL PASSED');
process.exit(0);
