// The same letter once (#686, D-238): two or three people split, delete, write over the same paragraph at once and take
// it back. Whatever way a letter got a new id – by a split, put in by another device, put back by Zpět – it is in the
// script once, at its place, on every device alike. The shortest orders of steps found by random series.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { groupMarks, type Span } from '../src/textmarks';
import { cycleAlt } from '../src/alts';
import { watchOverwrites } from '../src/cloud/overwrites';
import { cpuMs } from './cputime';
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
  move(id: string, to: number) {
    this.step((l) => void l.splice(to, 0, l.splice(l.findIndex((b) => b.id === id), 1)[0]));
  }
  join(id: string) {
    this.step((l) => {
      const i = l.findIndex((b) => b.id === id);
      l[i - 1].text += l.splice(i, 1)[0].text;
    });
  }
  stash(id: string) {
    const [b] = this.p.blocks.splice(this.p.blocks.findIndex((x) => x.id === id), 1);
    this.p.stash = { items: [{ id: 'st', title: '', at: 1, o: 1 }], paras: [{ id: b.id, s: 'st', type: b.type, text: b.text, o: 0 }] } as unknown as Project['stash'];
    this.send();
  }
  alt(id: string) {
    const b = this.p.blocks.find((x) => x.id === id)!;
    const v = cycleAlt(this.p, b, 1, 1000, 'x1')!;
    Object.assign(b, { type: v.type, text: v.text });
    this.send();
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

type Case = [name: string, start: string, steps: (a: Dev, b: Dev, c: Dev) => void, joined: string, anyOrder?: boolean];
const CASES: Case[] = [
  ['two delete and take back', 'abcd', (a, b) => {
    a.text('p', 'ab');
    b.text('p', 'abc');
    a.undo();
    b.undo();
  }, 'abcd'],
  ['two delete one after another, taken back step by step', 'abcdef', (a, b) => {
    a.text('p', 'abcde');
    a.text('p', 'abc');
    b.text('p', 'abf');
    a.undo();
    a.undo();
    b.undo();
  }, 'abcdef'],
  ['deleted in two steps, written back at once', 'abcdef', (a, b) => {
    a.text('p', 'abcde');
    a.text('p', 'abc');
    a.text('p', 'abcdef');
    b.split('p', 4, 'n');
  }, 'abcdef'],
  ['split by two, deleted there and taken back', 'abcd', (a, b) => {
    a.split('p', 1, 'n');
    b.split('p', 2, 'm');
    b.text('m', 'd');
    b.undo();
  }, 'abcd'],
  ['written over and taken back, written, split by a third one', 'abcd', (a, b, c) => {
    a.text('p', 'xyz');
    b.text('p', 'abcde');
    a.undo();
    take(b, c);
    take(a, b);
    c.split('p', 4, 'n');
  }, 'abcde'],
  ['written over and taken back, deleted and taken back, split', 'abcd', (a, b, c) => {
    a.text('p', 'xyz');
    a.undo();
    b.text('p', 'bcd');
    b.undo();
    c.split('p', 1, 'n');
    // (Put back in two ways and split by a third one: as before, the split off part may end before it.)
  }, 'abcd', true],
  ['written, split, written over and taken back', 'abcd', (a, b, c) => {
    a.text('p', 'abcxd');
    take(a, c);
    b.split('p', 2, 'n');
    a.text('p', 'uvw');
    a.undo();
  }, 'abcxd'],
  ['taken back and deleted again (Znovu)', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.undo();
    a.redo();
    b.split('p', 1, 'n');
  }, 'ab'],
  ['another letter typed where one was deleted', 'abcd', (a, b) => {
    a.text('p', 'abd');
    a.text('p', 'abxd');
    b.split('p', 1, 'n');
  }, 'abxd'],
  ['a part of what was deleted typed again', 'abcdef', (a, b) => {
    a.text('p', 'af');
    a.text('p', 'aXf');
    a.text('p', 'aXcf');
    b.split('p', 1, 'n');
  }, 'aXcf'],
];
// (Found by an independent reading.)
CASES.push(
  ['taken back and written on, split by the other one', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.undo();
    a.text('p', 'abcdx');
    b.split('p', 1, 'n');
  }, 'abcdx'],
  ['taken back step by step, the other one at once', 'abcd', (a, b) => {
    a.text('p', 'abc');
    a.text('p', 'ab');
    a.undo();
    a.undo();
    b.text('p', 'ab');
    b.undo();
  }, 'abcd'],
  ['taken back step by step, split by the other one', 'abcdef', (a, b) => {
    a.text('p', 'abcde');
    a.text('p', 'abcd');
    a.text('p', 'abc');
    a.undo();
    a.undo();
    a.undo();
    b.split('p', 1, 'n');
  }, 'abcdef'],
  ['a part written again and written on', 'abcd', (a, b) => {
    a.text('p', 'abc');
    a.text('p', 'ab');
    a.text('p', 'abc');
    a.text('p', 'abcx');
    b.split('p', 1, 'n');
  }, 'abcx'],
  ['deleted from the front, taken back step by step', 'abcd', (a, b) => {
    a.text('p', 'acd');
    a.text('p', 'ad');
    a.undo();
    a.undo();
    b.split('p', 2, 'n');
  }, 'abcd'],
  ['taken back × moved', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.undo();
    b.move('p', 0);
    b.move('p', 1);
  }, 'abcd'],
  ['taken back and written on × split and moved', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.undo();
    a.text('p', 'abcdx');
    b.split('p', 1, 'n');
    b.move('n', 0);
    b.move('n', 2);
  }, 'abcdx'],
  ['split and joined × taken back', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.undo();
    b.split('p', 1, 'n');
    b.join('n');
  }, 'abcd'],
);
CASES.push(
  ['taken back, then written over × split', 'abcdefghij', (a, b) => {
    a.text('p', 'abcdefghi');
    a.undo();
    a.text('p', 'xyz');
    b.split('p', 5, 'n');
  }, 'xyz'],
  ['deleted, split, both taken back × deleted and taken back', 'abcd', (a, b) => {
    a.text('p', 'ab');
    a.split('p', 1, 'n');
    a.undo();
    a.undo();
    b.text('p', 'ab');
    b.undo();
  }, 'abcd'],
  ['deleted, seen by a third one, taken back × split', 'abcd', (a, b, c) => {
    a.text('p', 'ab');
    give(a, c);
    a.undo();
    b.split('p', 1, 'n');
    give(b, c);
    give(b, a);
    c.read();
    a.read();
  }, 'abcd'],
  ['deleted, seen by a third one, taken back × moved', 'abcd', (a, b, c) => {
    a.text('p', 'ab');
    give(a, c);
    a.undo();
    b.move('p', 0);
    b.move('p', 1);
    give(b, c);
    give(b, a);
    c.read();
    a.read();
  }, 'abcd'],
);
// (Found by the third independent reading.)
CASES.push(
  ['nearly all deleted × the beginning deleted and taken back', 'Jde pomalu k oknu.', (a, b) => {
    a.text('p', 'Jde');
    b.text('p', 'pomalu k oknu.');
    b.undo();
  }, 'Jde'],
  ['another word beginning with the same letter × deleted and taken back', 'abcdum', (a, b) => {
    for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdv', 'abcdve']) a.text('p', t);
    b.text('p', 'abc');
    b.undo();
  }, 'abcddemuv', true],
  ['two words beginning with the same letter', 'abcdum', (a, b) => {
    for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdv', 'abcdve']) a.text('p', t);
    for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdr', 'abcdro']) b.text('p', t);
  }, 'abcddeorv', true],
  ['taken back by different steps', 'abcd', (a, b) => {
    a.text('p', 'abc');
    a.text('p', 'a');
    a.undo();
    a.undo();
    b.text('p', 'ab');
    b.text('p', 'a');
    b.undo();
    b.undo();
  }, 'abcd'],
);
const NAMES = 'ABC';
for (const [name, start, steps, joined, anyOrder] of CASES) for (const marks of [true, false]) {
  const bad: unknown[] = [];
  for (const ids of [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]]) for (const order of ['all', 'pairs', 'back', 'unread']) {
    const all = ids.map((c) => new Dev(c, marks));
    const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: start }, { id: 'z', type: 'action', text: 'Konec.' }]);
    all[0].e.seed(p);
    all[0].e.pushData(p);
    for (const x of all) {
      if (x !== all[0]) give(all[0], x);
      x.read();
    }
    const [a, b, c] = all;
    steps(a, b, c);
    if (order === 'pairs') for (const [x, y] of [[a, b], [b, c], [c, a]]) take(x, y);
    if (order === 'back') for (const [x, y] of [[c, b], [b, a], [a, c]]) take(x, y);
    if (order === 'unread') for (const [x, y] of [[c, a], [b, a]]) give(x, y);
    for (let i = 0; i < 6; i++) {
      for (const x of all) for (const y of all) if (x !== y) give(x, y);
      for (const x of all) x.read();
    }
    const still = all.map(whole);
    for (const x of all) x.read();
    const got = shown(a);
    const text = got.join('');
    if ((anyOrder ? [...text].sort().join('') : text) !== joined || all.some((x, i) => JSON.stringify(shown(x)) !== JSON.stringify(got) || whole(x) !== still[i] || JSON.stringify(other(x)) !== JSON.stringify(['INT. BYT - DEN', 'Konec.', 0]))) bad.push([ids.map((n, i) => `${NAMES[i]}${n}`).join(' '), order, all.map(shown), other(a)]);
  }
  eq(`${name}${marks ? '' : ', without the formatting'}: each letter once`, bad.slice(0, 3), []);
}
// Taken back by one, the paragraph put elsewhere by the other one: joined to the one before, in the stash, an alternate.
for (const marks of [true, false]) for (const [x, y] of [[1, 2], [2, 1]]) for (const how of ['join', 'stash', 'alt'] as const) for (const on of ['', 'x', 'split']) {
  const [a, b] = [new Dev(x, marks), new Dev(y, marks)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'q', type: 'action', text: 'Q' }, { id: 'p', type: 'action', text: 'abcd' }]);
  if (how === 'alt') p.alts = [{ id: 'a1', b: 'p', type: 'action', text: 'uvw', at: 1, o: 0 }];
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  a.text('p', 'ab');
  a.undo();
  if (on === 'x') a.text('p', 'abcdx');
  if (on === 'split') a.split('p', 2, 'n');
  b[how]('p');
  for (let i = 0; i < 4; i++) {
    take(a, b);
    take(b, a);
  }
  const at = { join: a.p.blocks.find((q) => q.id === 'q')?.text.slice(1), stash: a.p.stash?.paras.map((q) => q.text).join('|'), alt: a.p.alts?.map((q) => q.text).join('|') }[how];
  const n = a.p.blocks.find((q) => q.id === 'n')?.text ?? '';
  eq(`taken back × ${how}${on && ', and then '}${on}, ${x}/${y}${marks ? '' : ', without the formatting'}`, [at + n, JSON.stringify([b.p.blocks, b.p.stash, b.p.alts]) === JSON.stringify([a.p.blocks, a.p.stash, a.p.alts]), (a.p.mergeConflicts ?? []).length], [`abcd${on === 'x' ? on : ''}`, true, 0]);
}
// Nearly all of a long part deleted, the last letter left: in one of the two parts only.
for (const marks of [true, false]) for (const [x, y] of [[1, 2], [2, 1]]) {
  const [a, b] = [new Dev(x, marks), new Dev(y, marks)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'abcdefghijklmnopqrst' }]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  a.split('p', 9, 'n');
  a.text('n', 't');
  b.split('p', 4, 'm');
  for (let i = 0; i < 4; i++) {
    take(a, b);
    take(b, a);
  }
  const text = a.p.blocks.slice(1).map((q) => q.text).join('');
  eq(`nearly all of a part deleted, ${x}/${y}${marks ? '' : ', without the formatting'}`, [text.split('t').length - 1, [...'abcdefghi'].every((q) => text.split(q).length === 2), JSON.stringify(b.p.blocks) === JSON.stringify(a.p.blocks)], [1, true, true]);
}
// Written over by another text that ends with the same letter: that one is the new text's own, it stays there.
{
  const [a, b] = [new Dev(1, true), new Dev(2, true)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'Jde pomalu k oknu.' }]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  a.split('p', 4, 'n');
  a.text('n', 'Usne.');
  b.split('p', 11, 'm');
  for (let i = 0; i < 4; i++) {
    take(a, b);
    take(b, a);
  }
  eq('written over, ending with the same letter', [a.p.blocks.find((q) => q.id === 'n')?.text, JSON.stringify(b.p.blocks) === JSON.stringify(a.p.blocks)], ['Usne.', true]);
}
// The marks stay small, and another device's nonsense in them is no harm.
{
  const [a, b] = [new Dev(1, true), new Dev(2, true)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'abcd' }]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  const pd = b.e.doc.getMap<unknown>('pd');
  a.e.doc.getMap<unknown>('pd').set(`u:${[...a.e.doc.getArray<Y.Map<unknown>>('blocks')].filter((q) => q.get('id') === 'p').map((q) => `${q._item!.id.client}:${q._item!.id.clock}`)[0]}|1`, '{"u":[5,[1],null]}');
  for (const [i, v] of ['{', '{"u":5}', '{"u":[[1,2]]}', '{"u":[[1,0,99999999,0,1]]}', '{"u":[[2,0,1,0,1],[1,-1,1,0,1]]}', '{"u":[["x",0,1,0,1]]}', 7, null].entries()) pd.set(`u:9:${i}|2`, v);
  for (let i = 0; i < 300; i++) {
    a.text('p', 'abd');
    a.undo();
  }
  take(b, a);
  take(a, b);
  const own = [...a.e.doc.getMap<string>('pd').entries()].filter(([k]) => k.startsWith('u:') && k.endsWith('|1'));
  eq('the marks: one per paragraph and device, not long', [own.length, own[0][1].length < 5000, b.p.blocks[1].text], [1, true, 'abcd']);
}
// Nearly all deleted, the first letter left; put into the stash by the other one: once there.
for (const marks of [true, false]) for (const [x, y] of [[1, 2], [2, 1]]) {
  const [a, b] = [new Dev(x, marks), new Dev(y, marks)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'abcdefghijklmnopqrst' }]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  a.text('p', 'a');
  b.stash('p');
  for (let i = 0; i < 4; i++) {
    take(a, b);
    take(b, a);
  }
  eq(`nearly all deleted × stash, ${x}/${y}`, [a, b].map((q) => q.p.stash?.paras.map((z) => z.text)), [['a'], ['a']]);
}
// A footnote on a letter deleted and put back goes along with it: into the split off part, elsewhere with the paragraph.
for (const how of ['split', 'move', 'stash'] as const) for (const [x, y] of [[1, 2], [2, 1]]) {
  const [a, b] = [new Dev(x, true), new Dev(y, true)];
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'p', type: 'action', text: 'abcd' }, { id: 'z', type: 'action', text: 'Konec.' }]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  a.text('p', 'ab');
  a.undo();
  a.p.textMarks = [{ blockId: 'p', start: 3, end: 4, kind: 'footnote', note: { id: 'fn1', text: 'Dubové.' } }];
  a.e.pushBlocks(a.p.blocks, groupMarks(a.p.textMarks), () => a.p.alts);
  a.e.pushData(a.p);
  if (how === 'split') b.split('p', 1, 'n');
  if (how === 'move') b.move('p', 2);
  if (how === 'stash') b.stash('p');
  for (let i = 0; i < 4; i++) {
    take(a, b);
    take(b, a);
  }
  const at = how === 'stash'
    ? a.p.stash?.paras.flatMap((q) => ((q as { fm?: { k: string; s: number; e: number }[] }).fm ?? []).filter((m) => m.k === 'footnote').map((m) => q.text.slice(m.s, m.e)))
    : a.p.textMarks?.filter((m) => m.kind === 'footnote').map((m) => a.p.blocks.find((q) => q.id === m.blockId)?.text.slice(m.start, m.end));
  eq(`a footnote on a letter put back × ${how}, ${x}/${y}`, [at, (a.p.mergeConflicts ?? []).length, JSON.stringify(a.p) === JSON.stringify(b.p)], [['d'], 0, true]);
}
// A long script split many times: a letter put back costs little.
{
  const [a, b] = [new Dev(1, true), new Dev(2, true)];
  const line = 'Jde pomalu k oknu a dlouho se dívá ven na prázdnou ulici.';
  const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, ...Array.from({ length: 1500 }, (_, i): Block => ({ id: `p${i}`, type: 'action', text: line }))]);
  a.e.seed(p);
  a.e.pushData(p);
  a.read();
  take(a, b);
  for (let i = 0; i < 1000; i++) {
    const n = a.p.blocks.findIndex((q) => q.id === `p${i}`);
    a.p.blocks.splice(n + 1, 0, { id: `n${i}`, type: 'action', text: line.slice(20) });
    a.p.blocks[n].text = line.slice(0, 20);
    if (i % 100 === 99) a.send();
  }
  take(a, b);
  b.text('p1400', line.slice(0, -5));
  b.undo();
  const t = cpuMs();
  for (let i = 0; i < 10; i++) {
    b.text('p1401', line.slice(0, -1 - i));
    b.undo();
    take(b, a);
  }
  const ms = cpuMs() - t;
  eq('ten deletions taken back and read after a thousand splits, under two seconds', ms < 2000 || ms, true);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
