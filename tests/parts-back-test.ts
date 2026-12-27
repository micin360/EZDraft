// An item deleted here, the other one's edit of it coming in two parts, the first of them written over already when it
// comes (#770): the item comes back whole – the place, links and tags of a card, the scenes of a day –, the same as when
// both parts come at once. Every order of the messages and of the deletion among them, with an edit of the item here
// before or not, every order of the devices, read after each message or not. And taken back (Zpět) before the rest comes,
// a part of it deleted then: that part never returns.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { newNote } from '../src/research';
import { newShot } from '../src/shots';
import { newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const START = 'Ráno je tma';
const base = (): Project => {
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'x1', type: 'action', text: 'Prší.' }]);
  p.meta.title = 'Film';
  for (const [i, id] of ['k1', 'k2'].entries()) p.beatBoard.beats.push({ id, title: 'Karta', text: START, color: '', laneId: p.beatBoard.lanes[0]?.id ?? '', start: i * 6, length: 5, comments: [] });
  const c = p.beatBoard.canvas;
  c.pos = { k1: { x: 40, y: 60 }, k2: { x: 400, y: 60 } };
  c.links = { l1: { f: 'k1', t: 'k2' } };
  c.tags = { k1: { v: '+' } };
  p.research = { notes: [{ ...newNote({ text: START }), id: 'n1' }, { ...newNote({ text: 'Druhá' }), id: 'n2' }], refs: [], cites: [] } as never;
  p.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '07:00', notes: START, items: [{ id: 't1', sceneId: 's1' } as never, { id: 'b1', isBanner: true, bannerKind: 'note', label: 'Oběd' } as never] });
  p.shots = [newShot('s1', { id: 'z1', name: '1A', description: START }), newShot('s1', { id: 'z2', name: '1B', description: 'Druhý' })];
  return p;
};

interface Item {
  name: string;
  /** The item as an object with its text, and which field that is. */
  of(p: Project): Record<string, unknown> | undefined;
  text: string;
  del(p: Project): void;
  /** What went with it. */
  parts(p: Project): unknown;
  /** A part of it deleted by the user. */
  less?(p: Project): void;
}
const ITEMS: Item[] = [
  {
    name: 'a card',
    of: (p) => p.beatBoard.beats.find((x) => x.id === 'k1') as never,
    text: 'text',
    del: (p) => {
      p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1');
      const c = p.beatBoard.canvas;
      delete c.pos!.k1;
      delete c.links!.l1;
      delete c.tags!.k1;
    },
    parts: ({ beatBoard: { canvas: c } }) => [c.pos?.k1 ?? null, c.links?.l1 ?? null, c.tags?.k1 ?? null],
    less: (p) => {
      delete p.beatBoard.canvas.links!.l1;
      delete p.beatBoard.canvas.tags!.k1;
    },
  },
  {
    name: 'a shooting day',
    of: (p) => p.schedule.days.find((x) => x.id === 'd1') as never,
    text: 'notes',
    del: (p) => void (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd1')),
    parts: (p) => p.schedule.days.find((x) => x.id === 'd1')?.items.map((x) => x.id) ?? [],
    less: (p) => void p.schedule.days.find((x) => x.id === 'd1')!.items.pop(),
  },
  { name: 'a note', of: (p) => p.research?.notes.find((x) => x.id === 'n1') as never, text: 'text', del: (p) => void (p.research!.notes = p.research!.notes.filter((x) => x.id !== 'n1')), parts: (p) => p.research!.notes.map((x) => x.id) },
  { name: 'a shot', of: (p) => p.shots?.find((x) => x.id === 'z1') as never, text: 'description', del: (p) => void (p.shots = p.shots!.filter((x) => x.id !== 'z1')), parts: (p) => p.shots!.map((x) => x.id) },
];

/** A window of the app: what the project here has is sent before every read. */
class App {
  e = new SyncEngine();
  p: Project = base();
  private anc;
  constructor(client: number, private rows = new Map<string, AncestorRow>()) {
    this.e.doc.clientID = client;
    this.anc = watchOverwrites(this.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) }).ancestors;
  }
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  read() {
    this.push();
    this.p = clone(this.e.read(base()));
  }
  get(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
  }
  edit(f: (p: Project) => void): Uint8Array {
    const had = Y.encodeStateVector(this.e.doc);
    f(this.p);
    this.push();
    return Y.encodeStateAsUpdate(this.e.doc, had);
  }
  /** Closed and opened again: the kept versions first, then the stored copy. */
  restart(client: number): App {
    const n = new App(client, this.rows);
    n.anc.load([...this.rows.values()]);
    n.get(all(this));
    n.p = clone(n.e.read(base()));
    return n;
  }
}
const all = (from: App) => Y.encodeStateAsUpdate(from.e.doc);
const converge = (...apps: App[]): boolean => {
  for (let n = 0; n < 8; n++) {
    let writes = 0;
    const off = apps.map((d) => {
      const f = () => void writes++;
      d.e.doc.on('update', f);
      return () => d.e.doc.off('update', f);
    });
    for (const x of apps) for (const y of apps) if (x !== y) y.get(Y.encodeStateAsUpdate(x.e.doc, Y.encodeStateVector(y.e.doc)));
    for (const d of apps) d.read();
    off.forEach((o) => o());
    if (!writes) return true;
  }
  return false;
};

/** `gone` = what is gone (another device's whole state after it was offline); `one`, `two` = the parts of the edit; `back` = Zpět, then a part deleted. */
type Step = 'gone' | 'one' | 'two' | 'del' | 'back';
const orders = (list: Step[]): Step[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((r) => [x, ...r])));
const STEPS = [...orders(['gone', 'one', 'two', 'del']), ...orders(['gone', 'one', 'two', 'del', 'back']).filter((l) => l.indexOf('del') < l.indexOf('back'))];
const HOW = ['plain', 'read', 'three parts', 'the second of three later', 'restarted'] as const;
const IDS = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]];

const run = (it: Item, ids: number[], mine: boolean, steps: Step[], how: (typeof HOW)[number], together: boolean) => {
  const reads = how !== 'plain';
  const a = new App(ids[0]);
  a.e.seed(a.p);
  a.read();
  const [first, c] = ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(all(a));
    d.p = clone(d.e.read(base()));
    return d;
  });
  let b = first;
  const type = (v: string) => (p: Project) => void (it.of(p)![it.text] = v);
  if (mine) b.edit(type('Ráno prší je tma'));
  const one = [c.edit(type('Dnes Ráno je tma'))];
  if (how.includes('three')) one.push(c.edit(type('Dnes Ráno je tma a')));
  const two = c.edit(type('Dnes Ráno je tma venku'));
  for (const x of mine ? [b, c] : [c]) {
    a.get(all(x));
    a.read();
  }
  const gone = Y.encodeStateAsUpdate(a.e.doc, Y.encodeStateVector(a.e.doc));
  let was: Project | null = null;
  // (Both at once: when the later of them comes.)
  const last = steps.indexOf('one') > steps.indexOf('two') ? 'one' : 'two';
  for (const [i, s] of steps.entries()) {
    if (how === 'restarted' && i === steps.length - 1) b = b.restart(ids[1] + 10);
    if (s === 'gone') b.get(gone);
    else if (s === 'one' || s === 'two') {
      if (together) {
        if (s === last) b.get(Y.mergeUpdates([...one, two]));
      } else for (const u of how !== 'the second of three later' ? (s === 'one' ? one : [two]) : s === 'one' ? [one[0]] : [one[1], two]) {
        b.get(u);
        if (reads) b.read();
      }
    } else if (s === 'del') {
      if (it.of(b.p)) {
        was = clone(b.p);
        b.edit(it.del);
      }
      b.read();
    } else {
      // (Zpět gives back the project before the deletion – only when nothing came back meanwhile.)
      if (was && !it.of(b.p)) {
        const w = was;
        b.edit((p) => Object.assign(p, { beatBoard: clone(w.beatBoard), schedule: clone(w.schedule), shots: clone(w.shots), research: clone(w.research) }));
        b.read();
      }
      if (it.less && it.of(b.p)) b.edit(it.less);
      b.read();
    }
    if (reads) b.read();
  }
  const ends = converge(a, b);
  const see = ({ p }: App) => ({
    text: it.of(p)?.[it.text] ?? null,
    parts: it.parts(p),
    r: (p.mergeConflicts ?? []).filter((x) => x.state === 'open').map((x) => `${x.kind} ${x.place?.field ?? ''}: ${String(x.kept ?? '')} | ${String(x.other ?? '')}`).sort(),
  });
  const [x, y] = [see(a), see(b)];
  return { ends, same: JSON.stringify(x) === JSON.stringify(y), got: x };
};

for (const it of ITEMS)
  for (const mine of [false, true])
    for (const back of [false, true]) {
      const bad: Record<string, string[]> = { ends: [], differ: [], lost: [], parts: [], records: [] };
      let runs = 0;
      for (const steps of STEPS.filter((x) => x.includes('back') === back))
        for (const ids of IDS)
          for (const how of HOW) {
            // (Which of the two who edit it has the higher number is what counts: all orders only once.)
            if (how !== 'read' && ids[0] !== 1) continue;
            runs++;
            const say = `${ids.join('/')}, ${steps.join(' ')}${how === 'plain' ? '' : `, ${how}`}`;
            const [x, y] = [false, true].map((together) => run(it, ids, mine, steps, how, together));
            const both = `${say}: ${JSON.stringify(x.got)} instead of ${JSON.stringify(y.got)}`;
            if (!x.ends) bad.ends.push(say);
            if (!x.same) bad.differ.push(say);
            const has = (z: typeof x) => ['Dnes', 'venku'].every((w) => JSON.stringify(z.got).includes(w));
            if (has(y) && !has(x)) bad.lost.push(both);
            if (JSON.stringify(x.got.parts) !== JSON.stringify(y.got.parts)) bad.parts.push(both);
            // (Its text may be the first part only: the rest is an edit of what is back.)
            // (One record more says it once more: which of two merged versions is told depends on what came first.)
            if (y.got.r.length && !x.got.r.length) bad.records.push(both);
          }
      const NAMES: Record<string, string> = { ends: 'an exchange that never ends', differ: 'the devices differ', lost: 'the other text lost', parts: 'other parts', records: 'other records' };
      for (const [k, list] of Object.entries(bad)) eq(`${it.name}${mine ? ' edited here' : ''} deleted${back ? ', taken back, a part of it deleted' : ''}, ${runs} runs: ${NAMES[k]}`, [list.length, list.slice(0, 3)], [0, []]);
    }
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
