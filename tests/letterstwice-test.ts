// Two or three people split, delete, write over the same paragraph at once and take it back: what comes out today
// (#686, D-238). A letter may end up twice – it is seen, it can be deleted –, but none may be missing, all devices have
// the same and nothing is told as a conflict. Fixes that put the two together were given up: each lost letters in one of
// the orders below ("never lost"). Any change of the merging has to keep these.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { cycleAlt } from '../src/alts';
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
  move(id: string, to: number) {
    this.step((l) => void l.splice(to, 0, l.splice(l.findIndex((b) => b.id === id), 1)[0]));
  }
  drop(id: string) {
    this.step((l) => void l.splice(l.findIndex((b) => b.id === id), 1));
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
/** Everything there is of the paragraph: the script but its first and last line, the stash, the alternates. */
const all = (d: Dev) => [
  [(d.p.blocks.find((b) => b.id === 'q')?.text ?? 'Q').slice(1), ...d.p.blocks.filter((b) => !['s', 'q', 'z'].includes(b.id)).map((b) => b.text)],
  (d.p.stash?.paras ?? []).map((x) => x.text),
  (d.p.alts ?? []).filter((x) => x.id !== 'a1').map((x) => x.text),
];
const whole = (d: Dev) => Buffer.from(Y.encodeStateAsUpdate(d.e.doc)).toString('base64');

interface Case {
  name: string;
  start: string;
  steps: (a: Dev, b: Dev, c: Dev) => void;
  /** The letters nobody wants away. */
  want: string;
  /** Of them today, in some order of the devices and of reading: twice; missing (a known loss, to be fixed). */
  twice?: string;
  missing?: string;
  /** Of the missing ones today: a record in the conflicts (none = never). */
  told?: 'sometimes' | 'always';
  /** Letters that are there besides: deleted ones back again, the alternate taken. Nothing else may be. */
  extra?: string;
  /** Stay whole. */
  words?: string[];
  /** Today they stand in another order in some of them. */
  mixed?: boolean;
}
const CASES: Case[] = [
  // ---- The shortest orders ending with a letter twice.
  { name: 'two delete and take back', start: 'abcd', want: 'abcd', twice: 'd', steps: (a, b) => { a.text('p', 'ab'); b.text('p', 'abc'); a.undo(); b.undo(); } },
  { name: 'two delete one after another, taken back step by step', start: 'abcdef', want: 'abcdef', twice: 'de', steps: (a, b) => { a.text('p', 'abcde'); a.text('p', 'abc'); b.text('p', 'abf'); a.undo(); a.undo(); b.undo(); } },
  { name: 'taken back by different steps', start: 'abcd', want: 'abcd', twice: 'bcd', steps: (a, b) => { a.text('p', 'abc'); a.text('p', 'a'); a.undo(); a.undo(); b.text('p', 'ab'); b.text('p', 'a'); b.undo(); b.undo(); } },
  { name: 'split by two, deleted there and taken back', start: 'abcd', want: 'abcd', twice: 'c', steps: (a, b) => { a.split('p', 1, 'n'); b.split('p', 2, 'm'); b.text('m', 'd'); b.undo(); } },
  { name: 'written over and taken back, written, split by a third one', start: 'abcd', want: 'abcde', twice: 'e', steps: (a, b, c) => { a.text('p', 'xyz'); b.text('p', 'abcde'); a.undo(); take(b, c); take(a, b); c.split('p', 4, 'n'); } },
  { name: 'written over and taken back, deleted and taken back, split', start: 'abcd', want: 'abcd', twice: 'a', mixed: true, steps: (a, b, c) => { a.text('p', 'xyz'); a.undo(); b.text('p', 'bcd'); b.undo(); c.split('p', 1, 'n'); } },
  { name: 'written, split, written over and taken back', start: 'abcd', want: 'abcxd', twice: 'x', steps: (a, b, c) => { a.text('p', 'abcxd'); take(a, c); b.split('p', 2, 'n'); a.text('p', 'uvw'); a.undo(); } },
  { name: 'nearly all of a part deleted', start: 'abcdefghijklmnopqrst', want: 'abcdefghit', twice: 't', extra: 'jklmnopqrs', steps: (a, b) => { a.split('p', 9, 'n'); a.text('n', 't'); b.split('p', 4, 'm'); } },
  { name: 'deleted, split, both taken back × deleted and taken back', start: 'abcd', want: 'abcd', twice: 'cd', steps: (a, b) => { a.text('p', 'ab'); a.split('p', 1, 'n'); a.undo(); a.undo(); b.text('p', 'ab'); b.undo(); } },
  { name: 'split and taken back, deleted and taken back × split', start: 'abcd', want: 'abcd', twice: 'd', steps: (a, b) => { a.split('p', 2, 'n'); a.undo(); a.text('p', 'abc'); a.undo(); b.split('p', 1, 'm'); } },
  { name: 'deleted and taken back by two, put into the stash by one', start: 'abcd', want: 'abcd', twice: 'cd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); a.stash('p'); b.text('p', 'ab'); b.undo(); } },
  // ---- Never lost: what the fixes given up got wrong.
  { name: 'taken back and written on × split', start: 'abcd', want: 'abcdx', steps: (a, b) => { a.text('p', 'ab'); a.undo(); a.text('p', 'abcdx'); b.split('p', 1, 'n'); } },
  { name: 'a part written again and written on × split', start: 'abcd', want: 'abcx', steps: (a, b) => { a.text('p', 'abc'); a.text('p', 'ab'); a.text('p', 'abc'); a.text('p', 'abcx'); b.split('p', 1, 'n'); } },
  { name: 'taken back step by step × split', start: 'abcdef', want: 'abcdef', steps: (a, b) => { a.text('p', 'abcde'); a.text('p', 'abcd'); a.text('p', 'abc'); a.undo(); a.undo(); a.undo(); b.split('p', 1, 'n'); } },
  { name: 'taken back × moved', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); b.move('p', 1); } },
  { name: 'taken back × joined to the one before', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); b.join('p'); } },
  { name: 'taken back × put into the stash', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); b.stash('p'); } },
  { name: 'taken back × put among the alternates', start: 'abcd', want: 'abcd', extra: 'UVW', steps: (a, b) => { a.text('p', 'ab'); a.undo(); b.alt('p'); } },
  { name: 'taken back and split × joined to the one before', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); a.split('p', 2, 'n'); b.join('p'); } },
  { name: 'taken back and split × put into the stash', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'ab'); a.undo(); a.split('p', 2, 'n'); b.stash('p'); } },
  { name: 'taken back, then written over × split', start: 'abcdefghij', want: 'xyz', steps: (a, b) => { a.text('p', 'abcdefghi'); a.undo(); a.text('p', 'xyz'); b.split('p', 5, 'n'); } },
  { name: 'taken back, deleted again × split', start: 'abcd', want: 'ab', steps: (a, b) => { a.text('p', 'ab'); a.undo(); a.redo(); b.split('p', 1, 'n'); } },
  { name: 'nearly all deleted × put into the stash', start: 'abcdefghijklmnopqrst', want: 'a', steps: (a, b) => { a.text('p', 'a'); b.stash('p'); } },
  { name: 'nearly all deleted × joined to the one before', start: 'abcdefghijklmnopqrst', want: 't', steps: (a, b) => { a.text('p', 't'); b.join('p'); } },
  { name: 'deleted, seen by a third one, taken back × split', start: 'abcd', want: 'abcd', steps: (a, b, c) => { a.text('p', 'ab'); give(a, c); a.undo(); b.split('p', 1, 'n'); give(b, c); give(b, a); c.read(); a.read(); } },
  { name: 'deleted, seen by a third one, taken back × moved', start: 'abcd', want: 'abcd', steps: (a, b, c) => { a.text('p', 'ab'); give(a, c); a.undo(); b.move('p', 1); give(b, c); give(b, a); c.read(); a.read(); } },
  { name: 'nearly all deleted × the beginning deleted and taken back', start: 'abcdefghijklmnopqr', want: 'abc', steps: (a, b) => { a.text('p', 'abc'); b.text('p', 'defghijklmnopqr'); b.undo(); } },
  { name: 'written over by a word beginning with the same letter × deleted and taken back', start: 'abcdefghijklmnopqr', want: 'axyz', steps: (a, b) => { for (const t of ['a', 'ax', 'axy', 'axyz']) a.text('p', t); b.text('p', 'defghijklmnopqr'); b.undo(); } },
  { name: 'another word beginning with the same letter × deleted and taken back', start: 'abcdum', want: 'abcdvedum', words: ['ve', 'um'], mixed: true, steps: (a, b) => { for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdv', 'abcdve']) a.text('p', t); b.text('p', 'abc'); b.undo(); } },
  { name: 'two words beginning with the same letter', start: 'abcdum', want: 'abcdvedro', words: ['ve', 'ro'], mixed: true, steps: (a, b) => { for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdv', 'abcdve']) a.text('p', t); for (const t of ['abcdu', 'abcd', 'abc', 'abcd', 'abcdr', 'abcdro']) b.text('p', t); } },
  { name: 'two words beginning with a letter written again before', start: 'abcdefghijklmnopqr', want: 'abuhbo', words: ['uh'], mixed: true, steps: (a, b, c) => { a.text('p', 'abc'); for (const x of [b, c]) take(a, x); for (const t of ['ab', 'a', 'ab', 'abu', 'abuh']) a.text('p', t); for (const t of ['ab', 'a', 'ab', 'abo']) b.text('p', t); } },
  { name: 'split × taken back, read there, then deleted whole', start: 'abcdefghijklmnopqr', want: 'efghijklmnopqr', steps: (a, b) => { b.split('p', 4, 'n'); a.text('p', 'abcdefghijklm'); a.undo(); take(a, b); a.drop('p'); } },
  { name: 'split × taken back, read there, then written over (that takes the part split off along)', start: 'abcdefghijklmnopqr', want: 'xyz', steps: (a, b) => { b.split('p', 4, 'n'); a.text('p', 'abcdefghijklm'); a.undo(); take(a, b); a.text('p', 'xyz'); } },
  { name: 'written over and taken back × taken back, its going still on the way', start: 'abcdefghijklmnopqr', want: 'abcdefghijklmnopqr', steps: (a, b) => { b.text('p', 'abcdefghijklm'); b.undo(); const was = Y.encodeStateAsUpdate(b.e.doc); a.text('p', 'XYZ'); take(a, b); a.undo(); Y.applyUpdate(a.e.doc, was, REMOTE_ORIGIN); a.read(); } },
  // ---- Lost today: nobody wants it away. (Fixed one day: `missing` and `told` go.)
  { name: 'taken back, a third one has read of the deletion only × put into the stash', start: 'abcd', want: 'abcd', missing: 'cd', told: 'sometimes', steps: (a, b, c) => { a.text('p', 'ab'); take(a, c); b.stash('p'); a.undo(); } },
  { name: 'taken back, a third one has read of the deletion only × put among the alternates', start: 'abcd', want: 'abcd', missing: 'cd', told: 'sometimes', extra: 'UVW', steps: (a, b, c) => { a.text('p', 'ab'); take(a, c); b.alt('p'); a.undo(); } },
  { name: 'written over and taken back, a third one has read of the first only × written on and split', start: 'abcd', want: 'abcdefgh', missing: 'bcd', extra: 'xyz', steps: (a, b, c) => { a.text('p', 'xyz'); take(a, c); a.undo(); b.text('p', 'abcdefgh'); b.split('p', 1, 'n'); give(b, c); give(b, a); c.read(); a.read(); } },
  // ---- Taken away by its own writer: missing by right.
  { name: 'taken back by its own writer × written over and taken back', start: 'abcd', want: 'abcd', steps: (a, b) => { a.text('p', 'axbcd'); take(a, b); b.text('p', 'uvw'); a.undo(); b.undo(); } },
  // ---- In another order.
  { name: 'split by two, one has deleted the end', start: 'abcd', want: 'abc', mixed: true, steps: (a, b) => { a.split('p', 2, 'n'); b.text('p', 'abc'); b.split('p', 1, 'm'); } },
  { name: 'split by three', start: 'abcd', want: 'abcd', mixed: true, steps: (a, b, c) => { a.split('p', 3, 'n'); take(a, b); b.split('p', 1, 'm'); c.split('p', 2, 'o'); } },
];
const once = (s: string) => [...s].filter((c, i) => s.indexOf(c) === i).join('');
const letters = (s: string) => [...once(s)].sort().join('');
/** All that is the same everywhere in the end: the script, the stash, the alternates, the records. */
const shown = (d: Dev) => JSON.stringify([d.p.blocks.map((b) => [b.id, b.type, b.text]), d.p.stash?.items ?? [], (d.p.stash?.paras ?? []).map((x) => [x.id, x.s, x.type, x.text]), (d.p.alts ?? []).map((x) => [x.id, x.b, x.type, x.text]), (d.p.mergeConflicts ?? []).map((x) => [x.id, x.state, x.kept, x.other]).sort()]);
for (const k of CASES) for (const marks of [true, false]) {
  let [twice, missing, extra, mixed, told, silent] = ['', '', '', false, false, false];
  const bad: unknown[] = [];
  const want = once(k.want);
  for (const ids of marks ? [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]] : [[1, 2, 3], [3, 1, 2]]) for (const order of ['all', 'pairs', 'back', 'unread']) {
    const devs = ids.map((c) => new Dev(c, marks));
    const p = newProject([{ id: 's', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'q', type: 'action', text: 'Q' }, { id: 'p', type: 'action', text: k.start }, { id: 'z', type: 'action', text: 'Konec.' }]);
    p.alts = [{ id: 'a1', b: 'p', type: 'action', text: 'UVW', at: 1, o: 0 }];
    devs[0].e.seed(p);
    devs[0].e.pushData(p);
    for (const x of devs) {
      if (x !== devs[0]) give(devs[0], x);
      x.read();
    }
    const [a, b, c] = devs;
    k.steps(a, b, c);
    if (order === 'pairs') for (const [x, y] of [[a, b], [b, c], [c, a]]) take(x, y);
    if (order === 'back') for (const [x, y] of [[c, b], [b, a], [a, c]]) take(x, y);
    if (order === 'unread') for (const [x, y] of [[c, a], [b, a]]) give(x, y);
    /** Until nobody writes any more; false = never. */
    const settle = () => {
      let still: string[] = [];
      for (let i = 0; i < 8; i++) {
        for (const x of devs) for (const y of devs) if (x !== y) give(x, y);
        for (const x of devs) x.read();
        const now = devs.map(whole);
        if (now.every((x, j) => x === still[j])) return true;
        still = now;
      }
      return false;
    };
    const one = `${ids.join('')} ${order}`;
    const real = Date.now;
    let quiet = settle();
    // (What waits for the one it belongs to is told after a while.)
    Date.now = () => real() + 120_000;
    quiet = settle() && quiet;
    Date.now = real;
    if (!quiet) bad.push([one, 'still writing']);
    if (devs.some((x) => shown(x) !== shown(a))) bad.push([one, 'not the same everywhere', devs.map(shown)]);
    const got = all(a);
    const text = got.flat().join('');
    const line = (id: string) => a.p.blocks.find((x) => x.id === id)?.text;
    if (line('s') !== 'INT. BYT - DEN' || line('z') !== 'Konec.' || line('q')?.[0] !== 'Q') bad.push([one, 'other lines', a.p.blocks]);
    if (![...a.p.blocks, ...(a.p.alts ?? [])].some((x) => x.text === 'UVW')) bad.push([one, 'the alternate', a.p.alts]);
    let gone = '';
    for (const c of want) {
      const n = text.split(c).length - k.want.split(c).length;
      if (n > 0) twice += c;
      if (n < 0) gone += c;
    }
    missing += gone;
    if ([...gone].some((c) => !k.missing?.includes(c))) bad.push([one, `${gone} is missing`, got]);
    const records = (a.p.mergeConflicts ?? []).filter((x) => x.state === 'open');
    if (!gone && records.length) bad.push([one, 'a record of nothing lost', records]);
    if (gone) [...gone].every((c) => records.some((x) => x.other?.includes(c))) ? (told = true) : (silent = true);
    extra += [...text].filter((c) => !want.includes(c)).join('');
    if (k.words?.some((x) => !text.includes(x))) bad.push([one, 'a word broken', got]);
    // (Each list by itself: the script, the stash and the alternates have no order among them. A letter twice may stand
    // too early once.)
    for (const l of got.map((x) => x.join(''))) {
      let at = 0;
      for (const c of want) if (l.includes(c) && !(at = l.indexOf(c, at) + 1)) {
        mixed = true;
        break;
      }
    }
  }
  const n = `${k.name}${marks ? '' : ', without the formatting'}`;
  eq(`${n}: nothing lost, the same everywhere`, bad.slice(0, 2), []);
  eq(`${n}: today twice, missing, besides`, [letters(twice), letters(missing), letters(extra)], [letters(k.twice ?? ''), letters(k.missing ?? ''), letters(k.extra ?? '')]);
  if (k.missing) eq(`${n}: today with a record, without one`, [told, silent], [k.told !== undefined, k.told !== 'always']);
  if (marks || !k.mixed) eq(`${n}: today in another order in some of them`, mixed, !!k.mixed);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
