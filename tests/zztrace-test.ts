// The same letter once (#686, D-238): two or three people split, delete, write over the same paragraph at once and take
// it back. Whatever way a letter got a new id – by a split, put in by another device, put back by Zpět – it is in the
// script once, at its place, on every device alike. The shortest orders of steps found by random series.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { type Block, newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

class Dev {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  private was: Block[][] = [];
  private undone: Block[][] = [];
  constructor(client: number, readonly marks: boolean) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  read() {
    this.p = clone(this.e.read(this.p));
    this.was = [];
  }
  send() {
    this.e.pushBlocks(this.p.blocks, this.marks ? new Map() : undefined, () => this.p.alts);
    this.e.pushData(this.p);
  }
  private step(f: (blocks: Block[]) => void) {
    this.was.push(clone(this.p.blocks));
    f(this.p.blocks);
    this.send();
  }
  text(id: string, now: string) {
    this.step((l) => void (l.find((b) => b.id === id)!.text = now));
  }
  split(id: string, at: number, as: string) {
    this.step((l) => {
      const i = l.findIndex((b) => b.id === id);
      l.splice(i + 1, 0, { id: as, type: 'action', text: l[i].text.slice(at) });
      l[i].text = l[i].text.slice(0, at);
    });
  }
  undo() {
    this.undone.push(clone(this.p.blocks));
    this.p.blocks = this.was.pop()!;
    this.send();
  }
  redo() {
    this.was.push(clone(this.p.blocks));
    this.p.blocks = this.undone.pop()!;
    this.send();
  }
}
const give = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const take = (from: Dev, to: Dev) => {
  give(from, to);
  to.read();
};
const shown = (d: Dev) => d.p.blocks.slice(1, -1).map((b) => b.text);
const other = (d: Dev) => [d.p.blocks[0].text, d.p.blocks[d.p.blocks.length - 1].text, (d.p.mergeConflicts ?? []).length];
const whole = (d: Dev) => Buffer.from(Y.encodeStateAsUpdate(d.e.doc)).toString('base64');


for (const ids of [[1, 2, 3], [2, 1, 3]]) {
  const all = ids.map((c) => new Dev(c, true));
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'abcd' }, { id: 'z', type: 'action', text: 'Konec.' }]);
  all[0].e.seed(p); all[0].e.pushData(p);
  for (const x of all) { if (x !== all[0]) give(all[0], x); x.read(); }
  const [a, b, c] = all;
  const say = (n: string) => all.forEach((x, i) => {
    const l: string[] = [];
    for (const m of x.e.doc.getArray<Y.Map<unknown>>('blocks')?.toArray?.() ?? []) { const t = m.get('text'); if (!(t instanceof Y.Text)) continue; let s = `${m.get('id')}@${m._item!.id.client}:${m._item!.id.clock}[`; for (let it = t._start; it; it = it.right) s += ` ${it.id.client}:${it.id.clock}${it.deleted ? `-${it.length}` : `"${(it.content as { str?: string }).str}"`}`; l.push(s + ']'); }
    console.log(`FAIL ${ids} ${n} ${'ABC'[i]} ${JSON.stringify(shown(x))} ${l.slice(0, -1).join(' ')} ## ${JSON.stringify([...x.e.doc.getMap('pd').entries()])}`);
  });
  a.text('p', 'xyz'); a.undo(); b.text('p', 'bcd'); b.undo(); c.split('p', 1, 'n'); say('start');
  take(c, b); say('c>b'); take(b, a); say('b>a'); take(a, c); say('a>c');
  for (const x of all) for (const y of all) if (x !== y) give(x, y);
  say('given'); for (const x of all) { x.read(); say('read'); }
}
