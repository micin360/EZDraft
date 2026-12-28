// The text of one footnote rewritten by several people at once (#791, D-209): every text written is in the footnote or in
// the conflict list – on every device alike, whoever wrote first, in whatever order the edits come, read before the next
// edit or not. Changes at different places of the text are both in it. One edit alone, the same text from both and an
// ordinary later edit leave no record. The clock is the test's own.
import * as Y from 'yjs';
import { cycleAlt } from '../src/alts';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { resolveConflict } from '../src/conflicts';
import { flatMarks, FOOTNOTE_MAX, groupMarks, type Span } from '../src/textmarks';
import { rebaseMarks } from '../src/undorebase';
import { newProject, type Project } from '../src/types';

let clock = Date.parse('2026-01-05T08:00:00Z');
Date.now = () => clock;

let fails = 0;
let checks = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  checks++;
  if (!ok) fails++;
  console.log(ok ? `OK   ${name}` : `FAIL ${name}\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const T0 = 'Dům stojí na rohu ulice.';
const blank = (): Project => newProject([]);
const start = (text: string): Project => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr vstane z postele.' },
    { id: 'a2', type: 'action', text: 'Jde k oknu.' },
  ]);
  p.alts = [{ id: 'v1', b: 'a2', type: 'action', text: 'Otočí se ke dveřím.', at: 5, o: 1 }] as Project['alts'];
  p.textMarks = [{ blockId: 'a2', start: 9, end: 10, kind: 'footnote', note: { id: 'f1', text } }];
  return p;
};
interface Dev {
  e: SyncEngine;
  rows: Map<string, AncestorRow>;
  writing?: { place: { col: string; item: string; field: string }; since: number };
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev => {
  const d: Dev = { e: new SyncEngine(), rows };
  d.e.doc.clientID = client;
  const h = watchOverwrites(d.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) }, { writing: () => d.writing });
  if (rows.size) h.ancestors.load([...rows.values()]);
  return d;
};
const read = (d: Dev): Project => clone(d.e.read(blank()));
const send = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const push = (d: Dev, p: Project) => {
  d.e.pushBlocks(p.blocks, groupMarks(p.textMarks), () => p.alts);
  d.e.pushData(p);
};
type Step = (p: Project) => void;
const put = (text: string): Step => (p) => void p.textMarks!.filter((m) => m.note?.id === 'f1').forEach((m) => (m.note!.text = text));
const drop: Step = (p) => void (p.textMarks = p.textMarks!.filter((m) => m.note?.id !== 'f1'));
/** `late`: what comes from the others after the last read, before this edit. */
const change = (d: Dev, f: Step, late?: () => void) => {
  const p = read(d);
  late?.();
  f(p);
  push(d, p);
  clock += 1_000;
};
/** `old`: a document from before the footnotes had records (all of it in the mark). */
const devs = (clients: number[], old = false, text = T0): Dev[] => {
  const list = clients.map((c) => dev(c));
  const p = start(text);
  if (old) delete p.textMarks;
  list[0].e.seed(p);
  list[0].e.pushData(p);
  if (old) list[0].e.doc.transact(() => ((list[0].e.blocks.get(2) as Y.Map<unknown>).get('text') as Y.Text).format(9, 1, { fn: { id: 'f1', text } }));
  for (const d of list) {
    if (d !== list[0]) send(list[0], d);
    read(d);
  }
  return list;
};
const settle = (list: Dev[], order: readonly number[] = list.map((_, i) => i)) => {
  for (let i = 0; i < 6; i++) {
    for (const x of order) for (const y of order) if (x !== y) send(list[x], list[y]);
    for (const x of order) read(list[x]);
    clock += 1_000;
  }
  // (A deletion met with a new text is told a while later by the others, #631.)
  clock += 60_000;
  for (let i = 0; i < 3; i++) {
    for (const x of order) read(list[x]);
    for (const x of order) for (const y of order) if (x !== y) send(list[x], list[y]);
  }
};
const text = (p: Project): string | null => p.textMarks?.find((m) => m.note?.id === 'f1')?.note?.text ?? null;
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
const recs = (p: Project) => open(p).filter((c) => c.place?.col === 'footnote' && c.place.item === 'f1');
/** Everything the footnote and its records say. */
const said = (p: Project): string[] => [...new Set([text(p) ?? '', ...recs(p).flatMap((c) => [String(c.kept ?? ''), String(c.other ?? '')])])].filter(Boolean).sort();
const same = (name: string, list: Dev[]) => {
  const all = list.map((d) => ((p) => JSON.stringify([text(p), recs(p).map((c) => [c.id, c.kept, c.other]).sort()]))(read(d)));
  eq(`${name}: the same everywhere`, all.every((x) => x === all[0]), true);
};
/** Each device's edits while nothing comes; all the texts are somewhere. `n`: how many records at most. */
const orders = (n: number): number[][] => (n === 1 ? [[0]] : orders(n - 1).flatMap((o) => Array.from({ length: n }, (_, i) => [...o.slice(0, i), n - 1, ...o.slice(i)])));

const WORDS = ['Chata u řeky byla zavřená.', 'Statek patřil jeho dědovi.', 'Most spadl loni na jaře.'];

for (const old of [false, true]) {
  const kind = old ? 'an old document, ' : '';
  // Rewritten whole by two or three at the same moment.
  for (const n of [2, 3]) {
    for (const by of orders(n)) {
      for (const order of orders(n)) {
        const name = `${kind}${n} people at once, written ${by.join('')}, sent ${order.join('')}`;
        const list = devs([11, 7, 23].slice(0, n), old);
        for (const i of by) change(list[i], put(WORDS[i]));
        settle(list, order);
        const p = read(list[0]);
        eq(`${name}: every text is somewhere`, said(p), WORDS.slice(0, n).sort());
        eq(`${name}: one of them is in the footnote`, WORDS.includes(text(p) ?? ''), true);
        eq(`${name}: a record for each of the others`, recs(p).length, n - 1);
        same(name, list);
        // The other one is used from the list as in any other field.
        if (n === 2) {
          const c = recs(p)[0];
          eq(`${name}: a record of two versions`, [c?.kind, c?.kept === text(p)], ['value', true]);
          eq(`${name}: the other one can be used`, [!!c && resolveConflict(p, c.id, 'other').ok, text(p)], [true, c?.other]);
          push(list[0], p);
          settle(list);
          eq(`${name}: … and is there for everybody, nothing new told`, list.map((d) => ((q) => [text(q), recs(q).length])(read(d))), list.map(() => [c?.other, 0]));
        }
      }
    }
  }

  // The other one's text came, not read here yet.
  for (const [ca, cb] of [[1, 2], [2, 1]]) {
    const list = devs([ca, cb], old);
    change(list[1], put(WORDS[1]));
    change(list[0], put(WORDS[0]), () => send(list[1], list[0]));
    settle(list);
    const name = `${kind}written over a text not read yet (${ca}/${cb})`;
    eq(`${name}: both are somewhere, the last one in the footnote`, [said(read(list[0])), text(read(list[0]))], [[WORDS[0], WORDS[1]].sort(), WORDS[0]]);
    eq(`${name}: one record`, recs(read(list[0])).length, 1);
    same(name, list);
  }

  // Different places of the text: both, no record.
  for (const [ca, cb] of [[1, 2], [2, 1]]) {
    for (const late of [false, true]) {
      const list = devs([ca, cb], old);
      change(list[0], put('Starý dům stojí na rohu ulice.'));
      change(list[1], put('Dům stojí na rohu ulice Dlouhé.'), late ? () => send(list[0], list[1]) : undefined);
      settle(list);
      const name = `${kind}different places (${ca}/${cb}${late ? ', not read yet' : ''})`;
      eq(`${name}: both changes in the text`, text(read(list[0])), 'Starý dům stojí na rohu ulice Dlouhé.');
      eq(`${name}: no record`, recs(read(list[0])).length, 0);
      same(name, list);
    }
  }

  // Nothing to tell.
  for (const [ca, cb] of [[1, 2], [2, 1]]) {
    let list = devs([ca, cb], old);
    for (const d of list) change(d, put(WORDS[0]));
    settle(list);
    eq(`${kind}the same text from both (${ca}/${cb}): no record`, [text(read(list[0])), recs(read(list[0])).length], [WORDS[0], 0]);
    list = devs([ca, cb], old);
    change(list[0], put(WORDS[0]));
    settle(list);
    eq(`${kind}one edit alone (${ca}/${cb}): no record`, [text(read(list[1])), recs(read(list[1])).length], [WORDS[0], 0]);
    change(list[1], put(WORDS[1]));
    settle(list);
    eq(`${kind}an ordinary later edit (${ca}/${cb}): no record`, [text(read(list[0])), recs(read(list[0])).length], [WORDS[1], 0]);
  }

  // Deleted by one of them while two others rewrite it: the deletion wins, both texts are told (#631).
  for (const by of orders(3)) {
    const list = devs([11, 7, 23], old);
    for (const i of by) change(list[i], i === 2 ? drop : put(WORDS[i]));
    settle(list);
    const p = read(list[0]);
    eq(`${kind}deleted while two rewrite it (${by.join('')}): both texts are told`, [text(p), WORDS.slice(0, 2).every((w) => recs(p).some((c) => c.other === w || c.kept === w))], [null, true]);
    same(`${kind}deleted while two rewrite it (${by.join('')})`, list);
  }
}

// Deleted by one, rewritten by another one and then by a third one who had not read either of it.
for (const [ca, cb, cc] of [[1, 2, 3], [3, 2, 1], [2, 3, 1]]) {
  const list = devs([ca, cb, cc]);
  change(list[2], drop);
  change(list[1], put(WORDS[1]));
  change(list[0], put(WORDS[0]), () => (send(list[2], list[0]), send(list[1], list[0])));
  settle(list);
  const p = read(list[0]);
  eq(`written over a deletion and a text not read (${ca}${cb}${cc}): both texts are told`, [text(p), WORDS.slice(0, 2).every((w) => recs(p).some((c) => c.other === w || c.kept === w))], [null, true]);
}

// Rewritten by two while the third one puts the paragraph away: the text of both goes with it, or is told.
const gone: Step = (p) => void ((p.blocks = p.blocks.filter((b) => b.id !== 'a2')), (p.textMarks = p.textMarks!.filter((m) => m.blockId !== 'a2')));
const AWAY: [string, Step][] = [
  ['an alternate taken in', (p) => {
    const b = p.blocks.find((x) => x.id === 'a2')!;
    const by = groupMarks(p.textMarks);
    const v = cycleAlt(p, { ...b, fm: by.get('a2') }, 1)!;
    Object.assign(b, { type: v.type, text: v.text });
    by.set('a2', v.fm ?? []);
    p.textMarks = flatMarks(by, p.blocks);
  }],
  ['put into the stash', (p) => {
    const b = p.blocks.find((x) => x.id === 'a2')!;
    const fm = groupMarks(p.textMarks).get('a2');
    gone(p);
    p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 }], paras: [{ id: b.id, s: 'st1', type: b.type, text: b.text, o: 0, ...(fm ? { fm } : {}) }] } as never;
  }],
  ['deleted', gone],
  ['moved', (p) => void p.blocks.splice(0, 0, p.blocks.splice(2, 1)[0])],
];
for (const [away, step] of AWAY) {
  for (const ids of [[11, 7, 23], [11, 23, 7], [3, 7, 5]]) {
    for (const [kind, texts, words] of [
      ['at different places', ['Starý dům stojí na rohu ulice.', 'Dům stojí na rohu ulice Dlouhé.'], ['Starý', 'Dlouhé']],
      ['anew', [WORDS[0], WORDS[1]], ['Chata', 'Statek']],
    ] as const) {
      // (`first` 3: one of the two puts it away, the other one's text here but not read yet.)
      for (const first of [0, 1, 2, 3]) {
        const list = devs(ids);
        const [a, b, c] = list;
        const syn = (t: string): Step => (p) => void (p.blocks.find((x) => x.id === 's1')!.synopsis = t);
        change(b, (p) => (put(texts[0])(p), syn('Ráno je mlha')(p)));
        change(c, (p) => (put(texts[1])(p), syn('Večer prší')(p)));
        if (first < 3) change(a, step);
        else {
          const p = read(b);
          send(c, b);
          step(p);
          push(b, p);
        }
        // (Two of them meet first, the third one gets all of it at once.)
        if (first < 2) settle([a, first ? b : c]);
        // (Deleted by the one who wrote it: theirs is gone knowingly.)
        const left = first === 3 && away === 'deleted' ? words.slice(1) : words;
        settle(list);
        const p = read(a);
        const all = JSON.stringify([p.textMarks, p.alts, p.stash, open(p)]);
        const name = `${away} while two rewrite it ${kind} (${ids.join('/')}, ${['the third first', 'the second first', 'all at once', 'by one of them'][first]})`;
        eq(`${name}: both are somewhere`, left.filter((w) => !all.includes(w)), []);
        eq(`${name}: the synopsis both wrote as well is merged as ever`, open(p).filter((x) => x.place?.col === 'blocks').map((x) => [x.kept, x.other].sort()), [['Ráno je mlha', 'Večer prší']]);
        const state = list.map((d) => ((q) => JSON.stringify([q.textMarks, q.alts, q.stash, open(q).map((x) => [x.id, x.kept, x.other]).sort()]))(read(d)));
        eq(`${name}: the same everywhere`, state.every((x) => x === state[0]), true);
        const now = list.map((d) => String(Y.encodeStateVector(d.e.doc)));
        for (const d of list) read(d);
        eq(`${name}: nothing more is written`, list.map((d) => String(Y.encodeStateVector(d.e.doc))), now);
      }
    }
  }
}

// Deleted here on purpose while the other one's text is on its way: the text of this very session is no news.
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  const list = devs([ca, cb]);
  change(list[0], put(WORDS[0]));
  change(list[1], put(WORDS[1]));
  const p = read(list[0]);
  send(list[1], list[0]);
  drop(p);
  push(list[0], p);
  read(list[0]);
  eq(`one's own text deleted with the footnote (${ca}/${cb}): only the other one is told`, recs(read(list[0])).map((c) => c.other), [WORDS[1]]);
}

// … but not a collaborator's words it was merged with unread.
{
  const list = devs([2, 1, 3]);
  const [a, b, c] = list;
  change(b, put('Starý dům stojí na rohu ulice.'));
  const p = read(a);
  send(b, a);
  put('Dům stojí na rohu ulice Dlouhé.')(p);
  push(a, p);
  change(c, put(WORDS[2]));
  send(c, a);
  drop(p);
  push(a, p);
  read(a);
  eq('deleted with a text merged with an unread one: that one is told as well', ['Starý', WORDS[2]].filter((w) => !recs(read(a)).some((x) => String(x.other).includes(w))), []);
}

// What is gone comes before the text written at the same time: the own one counts all the same.
{
  const [a, b] = devs([2, 5]);
  change(a, put(WORDS[0]));
  change(b, put(WORDS[1]));
  send(a, b);
  Y.applyUpdate(a.e.doc, Y.encodeStateAsUpdate(b.e.doc, Y.encodeStateVector(b.e.doc)), REMOTE_ORIGIN);
  read(a);
  send(b, a);
  eq('gone before the other one comes: both are there', said(read(a)), [WORDS[0], WORDS[1]].sort());
}

// The window closed while its text waits for one still to come: told by the next one.
{
  const [a, b] = devs([2, 5]);
  change(a, put(WORDS[0]));
  change(b, put(WORDS[1]));
  send(b, a);
  change(b, put(WORDS[2]));
  // (What is gone is known before what is new.)
  Y.applyUpdate(a.e.doc, Y.encodeStateAsUpdate(b.e.doc, Y.encodeStateVector(b.e.doc)), REMOTE_ORIGIN);
  const d = dev(12, a.rows);
  Y.applyUpdate(d.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  read(d);
  send(b, d);
  read(d);
  eq('the window closed while its text waits for one to come: both are there', said(read(d)), [WORDS[0], WORDS[2]].sort());
}

// Offline: several edits on each side, a window closed and opened again meanwhile.
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  for (const again of [false, true]) {
    const list = devs([ca, cb]);
    for (const t of ['Chata', 'Chata u řeky', WORDS[0]]) change(list[0], put(t));
    for (const t of ['Statek', 'Statek patřil', WORDS[1]]) change(list[1], put(t));
    if (again) {
      const d = dev(ca + 10, list[0].rows);
      Y.applyUpdate(d.e.doc, Y.encodeStateAsUpdate(list[0].e.doc), REMOTE_ORIGIN);
      read(d);
      list[0] = d;
    }
    settle(list);
    const p = read(list[0]);
    const name = `several edits offline (${ca}/${cb}${again ? ', the window opened again' : ''})`;
    eq(`${name}: one record with both last texts`, [recs(p).length, said(p)], [1, [WORDS[0], WORDS[1]].sort()]);
    same(name, list);
  }
}

// Letter by letter on both sides, sent after every letter: as with a synopsis (the app puts such records together
// once the writing is over, sameplace.ts; the bubble of a footnote saves its text whole).
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  const count: number[][] = [[], []];
  for (const of of [0, 1]) for (const every of [1, 2, 5]) {
    const text = (p: Project) => (of ? p.blocks[0].synopsis : p.textMarks?.[0]?.note?.text) ?? '';
    const put = (t: string): Step => (p) => void (of ? (p.blocks[0].synopsis = t) : (p.textMarks![0].note!.text = t));
    const list = devs([ca, cb]);
    const goal = ['Chata u řeky', 'Statek na kopci'];
    const place = of ? { col: 'blocks', item: 's1', field: 'synopsis' } : { col: 'footnote', item: 'f1', field: 'text' };
    if (of) change(list[0], put(T0));
    if (of) settle(list);
    for (const d of list) d.writing = { place, since: clock };
    for (const i of [0, 1]) change(list[i], put(goal[i][0]));
    for (let n = 2; n <= 15; n++) {
      if (n % every === 0) (send(list[0], list[1]), send(list[1], list[0]));
      for (const i of [0, 1]) if (n <= goal[i].length) change(list[i], (p) => put(text(p) + goal[i][n - 1])(p));
    }
    for (const d of list) delete d.writing;
    settle(list);
    count[of].push(open(read(list[0])).length);
    if (!of) same(`letter by letter, sent every ${every} (${ca}/${cb})`, list);
  }
  eq(`letter by letter (${ca}/${cb}): as many records as of a synopsis`, count[0], count[1]);
}

// Zpět: the text before the user's edit goes over a collaborator's one not read yet – told; read already, the step is no more.
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  const list = devs([ca, cb]);
  change(list[0], put(WORDS[0]));
  settle(list);
  change(list[1], put(WORDS[1]));
  change(list[0], put(T0), () => send(list[1], list[0]));
  settle(list);
  eq(`Zpět over a text not read yet (${ca}/${cb}): it is told`, [text(read(list[0])), said(read(list[0])).includes(WORDS[1])], [T0, true]);
}
{
  const at = (t: string) => ({ blocks: start(t).blocks, marks: groupMarks(start(t).textMarks) as Map<string, Span[]> });
  eq('Zpět after the collaborator’s text was read: that step is not taken back', rebaseMarks(at(WORDS[0]), at(T0), at(WORDS[1]), start(T0).blocks), null);
}

// Both merged together would be longer than a footnote may be: nothing is cut off, the other one is told.
{
  const long = 'Slovo '.repeat(Math.floor((FOOTNOTE_MAX - 20) / 6)).trim();
  const list = devs([1, 2], false, long);
  const [x, y] = [`Úplně nový začátek ${long}`.slice(0, FOOTNOTE_MAX), `${long} a ten konec`.slice(0, FOOTNOTE_MAX)];
  change(list[0], put(x));
  change(list[1], put(y));
  settle(list);
  const p = read(list[0]);
  eq('too long together: one of them whole in the footnote', [x, y].includes(text(p) ?? ''), true);
  eq('too long together: the other one told', recs(p).length, 1);
  same('too long together', list);
}

console.log(`${checks} checks`);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
