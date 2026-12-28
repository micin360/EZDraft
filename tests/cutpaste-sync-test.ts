// A scene cut and pasted elsewhere (#804, D-286) in a shared project, while others write: everybody ends with the same script,
// every word written is there (or told in the conflict list), no paragraph twice – whatever order the updates come in.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites } from '../src/cloud/overwrites';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, text: string, type: Block['type'] = 'action', synopsis?: string): Block => ({ id, type, text, ...(synopsis ? { synopsis } : {}) });
const START = [B('s1', 'INT. DŮM - NOC', 'scene', 'Klid'), B('a1', 'Hodiny tikají na stěně.'), B('s2', 'EXT. LES - DEN', 'scene'), B('a2', 'Vítr fouká mezi stromy.'), B('a3', 'Konec příběhu.')];

class Person {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  constructor(readonly client: number) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  read() {
    this.p = clone(this.e.read(this.p));
  }
  push(blocks: Block[]) {
    this.p.blocks = blocks;
    this.e.pushBlocks(blocks);
    this.e.pushData(this.p);
  }
  write(id: string, f: (t: string) => string) {
    this.push(this.p.blocks.map((b) => (b.id === id ? { ...b, text: f(b.text) } : b)));
  }
  /** Scene s1 cut (its heading stays empty) and pasted at the end or into the middle of the paragraph a2; `once` = sent as one. */
  move(where: 'end' | 'middle', once = false) {
    const all = this.p.blocks;
    const scene = all.filter((b) => b.id === 's1' || b.id === 'a1');
    const cut = all.flatMap((b) => (b.id === 's1' ? [{ ...b, text: '' }] : b.id === 'a1' ? [] : [b]));
    if (!once) this.push(clone(cut));
    const rest = cut.filter((b) => b.id !== 's1');
    const split = (b: Block) => [{ ...b, text: 'Vítr fouká' }, ...scene, B(`t${this.client}`, 'mezi stromy.')];
    this.push(clone(where === 'end' ? [...rest, ...scene] : rest.flatMap((b) => (b.id === 'a2' ? split(b) : [b]))));
  }
}
const people = (...clients: number[]): Person[] => peopleWith(START, ...clients);
const peopleWith = (blocks: Block[], ...clients: number[]): Person[] => {
  const all = clients.map((c) => new Person(c));
  const start = newProject(clone(blocks));
  all[0].e.seed(start);
  all[0].e.pushData(start);
  for (const x of all.slice(1)) give(all[0], x);
  for (const x of all) x.read();
  return all;
};
function give(from: Person, to: Person) {
  Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
}
const settle = (all: Person[]) => {
  for (let i = 0; i < 6; i++) {
    for (const x of all) for (const y of all) if (x !== y) give(x, y);
    for (const x of all) x.read();
  }
};
const rows = (x: Person) => x.p.blocks.map((b) => [b.id, b.type, b.text, ...(b.synopsis ? [b.synopsis] : [])].join('|'));
const open = (x: Person) => (x.p.mergeConflicts ?? []).filter((c) => c.state === 'open').length;
const same = (all: Person[]) => all.every((x) => JSON.stringify([rows(x), open(x)]) === JSON.stringify([rows(all[0]), open(all[0])]));
const HEAD = 's1|scene|INT. DŮM - NOC|Klid';

for (const [c1, c2] of [[1, 2], [2, 1]])
  for (const once of [false, true]) {
    const how = `${once ? 'sent as one' : 'the cut and the paste sent apart'}, clients ${c1} ${c2}`;
    {
      const [a, b] = people(c1, c2);
      b.write('a1', (t) => t.replace('Hodiny', 'Staré hodiny'));
      a.move('end', once);
      settle([a, b]);
      eq(`written into a cut paragraph (${how}): it is there, nothing in the conflicts`, [rows(a), open(a), same([a, b])], [['s2|scene|EXT. LES - DEN', 'a2|action|Vítr fouká mezi stromy.', 'a3|action|Konec příběhu.', HEAD, 'a1|action|Staré hodiny tikají na stěně.'], 0, true]);
    }
    {
      const [a, b] = people(c1, c2);
      b.write('s1', (t) => t.replace('NOC', 'RÁNO'));
      a.move('end', once);
      settle([a, b]);
      eq(`written into the heading (${how})`, [rows(a)[3], open(a), same([a, b])], ['s1|scene|INT. DŮM - RÁNO|Klid', 0, true]);
    }
    {
      const [a, b] = people(c1, c2);
      b.write('a2', (t) => t.replace('stromy', 'vysokými stromy'));
      a.move('middle', once);
      settle([a, b]);
      eq(`pasted into the middle of a paragraph somebody writes into the end of (${how})`, [rows(a), open(a), same([a, b])], [['s2|scene|EXT. LES - DEN', 'a2|action|Vítr fouká', HEAD, 'a1|action|Hodiny tikají na stěně.', `t${c1}|action|mezi vysokými stromy.`, 'a3|action|Konec příběhu.'], 0, true]);
    }
    {
      // (The words the split one ends with end a pasted paragraph too: the end went to the new one, not there.)
      const [a, b] = peopleWith(START.map((x) => (x.id === 'a1' ? { ...x, text: 'Cesta mezi stromy.' } : x)), c1, c2);
      b.write('a2', (t) => t.replace('stromy', 'vysokými stromy'));
      a.move('middle', once);
      settle([a, b]);
      eq(`… the pasted scene ends with the same words (${how})`, [rows(a).slice(3, 5), open(a), same([a, b])], [['a1|action|Cesta mezi stromy.', `t${c1}|action|mezi vysokými stromy.`], 0, true]);
    }
    {
      const [a, b] = people(c1, c2);
      a.move('end', once);
      b.move('end', once);
      settle([a, b]);
      eq(`moved by both (${how}): once`, [rows(a), open(a), same([a, b])], [['s2|scene|EXT. LES - DEN', 'a2|action|Vítr fouká mezi stromy.', 'a3|action|Konec příběhu.', HEAD, 'a1|action|Hodiny tikají na stěně.'], 0, true]);
    }
  }

// Moved by two, a third one wrote into it without having seen either.
for (const third of [1, 2, 3])
  for (const target of ['a1', 's1'])
    for (const once of [false, true]) {
      const [x, y] = [1, 2, 3].filter((n) => n !== third);
      const [a, b, c] = people(x, y, third);
      c.write(target, (t) => (target === 'a1' ? t.replace('Hodiny', 'Staré hodiny') : t.replace('NOC', 'RÁNO')));
      a.move('end', once);
      b.move('end', once);
      give(a, c);
      give(b, c);
      c.push(c.p.blocks);
      c.read();
      settle([a, b, c]);
      const want = [target === 's1' ? 's1|scene|INT. DŮM - RÁNO|Klid' : HEAD, target === 'a1' ? 'a1|action|Staré hodiny tikají na stěně.' : 'a1|action|Hodiny tikají na stěně.'];
      eq(`moved by two, ${target} written by the third (client ${third}, ${once ? 'as one' : 'apart'})`, [rows(a).slice(3), same([a, b, c])], [want, true]);
    }

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
