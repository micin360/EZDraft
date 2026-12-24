// Footnotes and formatting of a shared project edited by several people at once (#596, D-209): the steps of the
// issue, deletion against a concurrent edit, splits, joins, moves, documents from before the records, Zpět / Znovu
// and random orders (fixed seeds). Every copy is a real SyncEngine; edits go the way the app sends them (each one
// pushed at once; before a read what is shown is pushed first – controller.ts).
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { groupMarks, joinSpans, shift, sliceSpans, type Span } from '../src/textmarks';
import { rebaseMarks, rebaseStep } from '../src/undorebase';
import { newProject, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : ` got ${JSON.stringify(a)} exp ${JSON.stringify(b)}`}`);
};
const NET = { net: true };
const B = (id: string, text: string): Block => ({ id, type: 'action', text });
type Doc = { blocks: Block[]; marks: Map<string, Span[]> };

/** One person: the engine and what their editor shows. */
class Copy {
  readonly e = new SyncEngine();
  blocks: Block[] = [];
  marks = new Map<string, Span[]>();
  base: Project = newProject();
  constructor(client: number) {
    this.e.doc.clientID = client;
  }
  read() {
    this.base = this.e.read(this.base);
    this.blocks = this.base.blocks.map((b) => ({ ...b }));
    this.marks = groupMarks(this.base.textMarks);
  }
  push() {
    this.e.pushBlocks(this.blocks.map((b) => ({ ...b })), this.marks);
  }
  at(id = 'a') {
    return this.blocks.find((b) => b.id === id)!;
  }
  spans(id = 'a') {
    return this.marks.get(id) ?? [];
  }
  set(spans: Span[], id = 'a') {
    this.marks.set(id, spans);
    this.push();
  }
  /** The text of [from, to) replaced. */
  edit(from: number, to: number, ins: string, id = 'a') {
    const b = this.at(id);
    const t = b.text.slice(0, from) + ins + b.text.slice(to);
    this.marks.set(id, shift(this.spans(id), b.text, t, null, from + ins.length));
    b.text = t;
    this.push();
  }
  /** A footnote as the bubble makes it: empty first, its text after. */
  note(at: number, nid: string, text: string, id = 'a') {
    const rest = this.spans(id).filter((m) => m.k !== 'footnote' || m.s !== at);
    this.set([...rest, { s: at, e: at + 1, k: 'footnote', n: { id: nid, text: '' } }], id);
    this.retext(nid, text);
  }
  retext(nid: string, text: string) {
    for (const [id, l] of this.marks) if (l.some((m) => m.n?.id === nid)) return this.set(l.map((m) => (m.n?.id === nid ? { ...m, n: { id: nid, text } } : m)), id);
  }
  unnote(nid: string) {
    for (const [id, l] of this.marks) if (l.some((m) => m.n?.id === nid)) return this.set(l.filter((m) => m.n?.id !== nid), id);
  }
  split(id: string, at: number, nid: string) {
    const b = this.at(id);
    const l = this.spans(id);
    this.marks.set(id, sliceSpans(l, 0, at));
    this.marks.set(nid, sliceSpans(l, at, b.text.length));
    this.blocks.splice(this.blocks.indexOf(b) + 1, 0, B(nid, b.text.slice(at)));
    b.text = b.text.slice(0, at);
    this.push();
  }
  join(id: string) {
    const i = this.blocks.findIndex((b) => b.id === id);
    const [p, b] = [this.blocks[i - 1], this.blocks[i]];
    this.marks.set(p.id, joinSpans(this.spans(p.id), p.text.length, this.spans(id), b.text.length));
    p.text += b.text;
    this.blocks.splice(i, 1);
    this.marks.delete(id);
    this.push();
  }
  snap(): Doc {
    return { blocks: this.blocks.map((b) => ({ ...b })), marks: new Map([...this.marks].map(([k, v]) => [k, [...v]])) };
  }
  load(d: Doc) {
    this.blocks = d.blocks.map((b) => ({ ...b }));
    this.marks = new Map(d.marks);
    this.push();
  }
  /** „text¹[id:text]“ – where every footnote is. */
  show() {
    return this.blocks
      .map((b) => {
        const l = this.spans(b.id).filter((m) => m.k === 'footnote');
        return [...b.text].map((c, i) => c + l.filter((m) => m.s === i).map((m) => `[${m.n!.id}:${m.n!.text}]`).join('')).join('');
      })
      .join(' / ');
  }
  fmt(k: Span['k'], id = 'a') {
    const t = this.at(id).text;
    return this.spans(id).filter((m) => m.k === k).map((m) => t.slice(m.s, m.e));
  }
}
const give = (from: Copy, to: Copy) => {
  const u = Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc));
  Y.applyUpdate(to.e.doc, u, NET);
  to.push();
  to.read();
};
const sync = (...all: Copy[]) => {
  for (let i = 0; i < 3; i++) for (const x of all) for (const y of all) if (x !== y) give(x, y);
};
const team = (n: number, blocks: Block[], ids = [1, 2, 3]): Copy[] => {
  const all = Array.from({ length: n }, (_, i) => new Copy(ids[i]));
  all[0].e.seed({ ...newProject(), blocks });
  all[0].read();
  for (const x of all.slice(1)) give(all[0], x);
  return all;
};

// ---- the steps of the issue, both orders of the writers
for (const ids of [[1, 2], [2, 1]]) for (const before of [true, false]) {
  const [a, b] = team(2, [B('a', 'vychladla.')], ids);
  if (before) {
    a.note(9, 'n1', 'Mazana');
    sync(a, b);
    b.unnote('n1');
    sync(a, b);
  }
  a.note(9, 'n2', 'Mazana2');
  sync(a, b);
  for (let i = 0; i < 4; i++) {
    a.edit(10 + i, 10 + i, 'A');
    b.edit(10 + i, 10 + i, 'B');
  }
  const kept = new Copy(9);
  Y.applyUpdate(kept.e.doc, Y.encodeStateAsUpdate(a.e.doc), NET);
  Y.applyUpdate(kept.e.doc, Y.encodeStateAsUpdate(b.e.doc), NET);
  kept.read();
  eq(`I1 ${ids} ${before}: not deleted – it stays at its character`, [kept.show().startsWith('vychladla.[n2:Mazana2]'), kept.show().split('[').length], [true, 2]);
  b.unnote('n2');
  sync(a, b);
  eq(`I2 ${ids} ${before}: deleted while both type – gone on both sides`, [a.show(), a.show() === b.show(), a.show().length], [a.at().text, true, 18]);
}

// ---- deletion against what the other one does at the same time
for (const ids of [[1, 2], [2, 1]]) {
  const start = () => {
    const t = team(2, [B('a', 'Petr sedí. Jana čte.'), B('z', 'Konec.')], ids);
    t[0].note(9, 'n', 'Pozn');
    sync(...t);
    return t;
  };
  const both = (a: Copy, b: Copy) => (sync(a, b), a.show() === b.show() ? a.show() : `${a.show()} <> ${b.show()}`);
  let [a, b] = start();
  b.unnote('n');
  a.retext('n', 'Jiná');
  eq(`D1 ${ids}: its text edited meanwhile – stays deleted`, both(a, b), 'Petr sedí. Jana čte. / Konec.');
  [a, b] = start();
  b.unnote('n');
  a.split('a', 5, 's');
  eq(`D2 ${ids}: taken to a new paragraph meanwhile – stays deleted`, both(a, b), 'Petr  / sedí. Jana čte. / Konec.');
  [a, b] = start();
  b.unnote('n');
  a.edit(9, 10, '');
  eq(`D3 ${ids}: its character deleted meanwhile – stays deleted`, both(a, b), 'Petr sedí Jana čte. / Konec.');
  [a, b] = start();
  a.edit(8, 10, '');
  b.retext('n', 'Jiná');
  b.edit(10, 10, 'X');
  eq(`D4 ${ids}: its character deleted here (the footnote with it), edited there – gone, never on another one`, both(a, b), 'Petr sedX Jana čte. / Konec.');
  [a, b] = start();
  a.split('a', 5, 's');
  b.retext('n', 'Jiná');
  eq(`D5 ${ids}: split here, its text edited there – both`, both(a, b), 'Petr  / sedí.[n:Jiná] Jana čte. / Konec.');
  a.join('s');
  eq(`D6 ${ids}: joined back`, both(a, b), 'Petr sedí.[n:Jiná] Jana čte. / Konec.');
  [a, b] = start();
  a.note(3, 'm', 'Nová');
  b.edit(0, 4, 'Karel');
  eq(`D7 ${ids}: put on a character deleted meanwhile – at the nearest place, not lost`, /^K[arel]*\[m:Nová\][arel]* sedí/.test(both(a, b)), true);
  [a, b] = start();
  a.note(3, 'p', 'A');
  b.note(3, 'q', 'B');
  eq(`D8 ${ids}: two put after one character – both there`, both(a, b), 'Pet[q:B]r[p:A] sedí.[n:Pozn] Jana čte. / Konec.');
  [a, b] = start();
  a.edit(0, 0, 'Dnes ');
  a.blocks.reverse();
  a.push();
  b.retext('n', 'Jiná');
  eq(`D9 ${ids}: the paragraph moved here, the text of the footnote edited there`, both(a, b), 'Konec. / Dnes Petr sedí.[n:Jiná] Jana čte.');
  b.unnote('n');
  a.blocks.reverse();
  a.push();
  eq(`D10 ${ids}: moved here, deleted there`, both(a, b), 'Dnes Petr sedí. Jana čte. / Konec.');
  [a, b] = start();
  a.note(2, 'z', 'Z');
  sync(a, b);
  a.note(3, 'p', 'A');
  b.note(3, 'q', 'B');
  eq(`D11 ${ids}: two after one character never move a third one from its own`, both(a, b), 'Pe[q:B]t[z:Z]r[p:A] sedí.[n:Pozn] Jana čte. / Konec.');
  // The paragraph put away (the stash) with the footnote, its word deleted there, put back by somebody else later.
  [a, b] = start();
  a.blocks.shift();
  a.marks.delete('a');
  a.push();
  sync(a, b);
  const later = new Copy(7);
  give(b, later);
  later.blocks.unshift(B('a', 'Petr. Jana čte.'));
  later.push();
  sync(later, a);
  eq(`D12 ${ids}: its paragraph put back without it – not on another character`, [later.show(), a.show()], ['Petr. Jana čte. / Konec.', 'Petr. Jana čte. / Konec.']);
  [a, b] = start();
  a.edit(0, 0, '😀');
  sync(a, b);
  a.note(1, 'p', 'A');
  b.note(1, 'q', 'B');
  sync(a, b);
  eq(`D13 ${ids}: two after one emoji – never inside it, the emoji whole`, [a.at().text.slice(0, 4), b.at().text.slice(0, 4), a.spans().filter((m) => m.k === 'footnote').map((m) => [m.n!.id, m.s])], ['😀Pe', '😀Pe', [['p', 1], ['q', 2], ['n', 11]]]);
}

// ---- a document from before the records: { id, text } in the attribute
{
  const old = () => {
    const [a] = team(1, [B('a', 'Petr sedí.'), B('b', 'Jana.'), B('c', 'Jana.')]);
    const yt = (i: number) => a.e.blocks.get(i).get('text') as Y.Text;
    yt(0).format(3, 1, { fn: { id: 'n', text: '' } });
    yt(0).format(3, 1, { fn: { id: 'n', text: 'Stará' } });
    yt(1).format(4, 1, { fn: { id: 'd', text: 'Dvakrát' } });
    yt(2).format(4, 1, { fn: { id: 'd', text: 'Dvakrát' } });
    const all = [new Copy(5), new Copy(6)];
    for (const x of all) {
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(a.e.doc), NET);
      x.read();
    }
    return all;
  };
  let [a, b] = old();
  const was = a.show();
  eq('O1 read as before (a second one with one id under its own)', was.replace(/d-[a-z0-9]+/, 'd-X'), 'Petr[n:Stará] sedí. / Jana.[d:Dvakrát] / Jana.[d-X:Dvakrát]');
  a.push();
  eq('O2 opened and pushed: nothing written', [a.e.doc.getMap('fna').size, a.e.doc.getMap('fnt').size], [0, 0]);
  a.edit(4, 4, 'A');
  b.edit(4, 4, 'B');
  a.edit(5, 5, '!', 'c');
  b.edit(5, 5, '?', 'b');
  for (const [how, act] of [
    ['split', (c: Copy) => c.split('b', 2, 's')],
    ['moved', (c: Copy) => (c.blocks.push(c.blocks.splice(1, 1)[0]), c.push())],
    ['joined', (c: Copy) => c.join('b')],
    ['deleted and back', (c: Copy) => { const d = c.snap(); c.blocks.splice(1, 1); c.marks.delete('b'); c.push(); c.read(); c.load(d); }],
  ] as const) {
    const [x, y] = old();
    act(x);
    sync(x, y);
    eq(`O7 the first edit is structural (${how}): both footnotes with one id stay`, [x.show().split(':Dvakrát]').length - 1, x.show() === y.show()], [2, true]);
  }
  for (const first of [false, true]) {
    const [x, y] = old();
    const other = x.spans('c')[0].n!.id;
    if (first) x.unnote(other);
    x.blocks.splice(1, 1);
    x.marks.delete('b');
    x.push();
    sync(x, y);
    eq(`O8 the first one’s paragraph deleted${first ? ', the second one deleted before' : ''}: never shown in the other paragraph`, [x.show(), y.show()], Array(2).fill(`Petr[n:Stará] sedí. / Jana.${first ? '' : `[${other}:Dvakrát]`}`));
  }
  const recs = (x: Copy) => JSON.stringify([...x.e.doc.getMap('fna').entries(), ...x.e.doc.getMap('fnt').entries()].sort());
  const same = [recs(a), recs(b)];
  sync(a, b);
  eq('O3 both converted at once: every footnote once, at its place, the same text', a.show().replace(/[AB!?]/g, ''), was);
  eq('O4 … the same records on both sides, none doubled', [recs(a) === recs(b), a.e.doc.getMap('fna').size, same[0] === same[1]], [true, 3, true]);
  [a, b] = old();
  a.retext('n', 'Nová');
  b.edit(4, 4, 'B');
  sync(a, b);
  eq('O5 converted there, edited here: the edit stays', [a.show().split(' ')[0], b.show() === a.show()], ['Petr[n:Nová]B', true]);
  [a, b] = old();
  a.unnote('n');
  b.edit(4, 4, 'B');
  b.retext('n', 'Jiná');
  sync(a, b);
  eq('O6 deleted here, edited there: gone', [a.show().split(' ')[0], b.show() === a.show()], ['PetrB', true]);
}

// ---- Zpět / Znovu (the steps as the editor rebases them) with a collaborator working next to it
/** As the editor's history: a step is the script right after it and before it; the step back the same of its own. */
const history = (c: Copy, act: () => void) => {
  const before = c.snap();
  act();
  let back: [Doc, Doc] = [c.snap(), before];
  return () => {
    const [from, to] = back;
    const now = c.snap();
    const r = rebaseStep(from.blocks, to.blocks, now.blocks);
    const m = r && rebaseMarks(from, to, now, r);
    if (!r || !m) return false;
    c.load({ blocks: r, marks: m });
    back = [c.snap(), now];
    return true;
  };
};
const same = (a: Copy, b: Copy) => (sync(a, b), a.show() === b.show() ? a.show() : `${a.show()} <> ${b.show()}`);
for (const ids of [[1, 2], [2, 1]]) {
  for (const del of [false, true]) {
    const [a, b] = team(2, [B('a', 'Petr sedí.')], ids);
    if (del) {
      a.note(3, 'n', 'Pozn');
      sync(a, b);
    }
    const step = history(a, () => (del ? a.unnote('n') : a.note(3, 'n', 'Pozn')));
    sync(a, b);
    const type = (x: string, y: string) => {
      b.edit(4, 4, x);
      b.edit(3, 3, y);
      sync(a, b);
    };
    type('X', 'Y');
    const u = step();
    const s1 = same(a, b);
    type('Z', 'W');
    const r = step();
    const s2 = same(a, b);
    const n = '[n:Pozn]';
    const plain = [s1, s2].map((s) => s.replace(n, ''));
    const at = (t: string) => t.replace('r', `r${n}`);
    eq(`U1 ${ids} ${del ? 'deletion' : 'insertion'}: Zpět, then Znovu, a collaborator typing around it`, [u, r, s1, s2], [true, true, del ? at(plain[0]) : plain[0], del ? plain[1] : at(plain[1])]);
  }
  const two = () => {
    const t = team(2, [B('a', 'Petr.'), B('b', 'Jana čte.')], ids);
    t[0].note(3, 'n', 'Pozn', 'b');
    sync(...t);
    return t;
  };
  let [a, b] = two();
  let step = history(a, () => a.join('b'));
  sync(a, b);
  b.unnote('n');
  sync(a, b);
  let did = step();
  eq(`U2 ${ids}: a join taken back, the footnote deleted by the collaborator meanwhile – stays deleted`, [did, same(a, b)], [true, 'Petr. / Jana čte.']);
  [a, b] = two();
  step = history(a, () => a.join('b'));
  sync(a, b);
  b.retext('n', 'Jiná');
  sync(a, b);
  did = step();
  eq(`U3 ${ids}: … its text edited meanwhile – the edit stays`, [did, same(a, b)], [true, 'Petr. / Jana[n:Jiná] čte.']);
  for (const [how, act, want] of [['deleted', (c: Copy) => c.unnote('n'), 'Jana čte.'], ['edited', (c: Copy) => c.retext('n', 'Jiná'), 'Jana[n:Jiná] čte.']] as const) {
    [a, b] = two();
    act(b);
    step = history(a, () => {
      a.blocks.pop();
      a.marks.delete('b');
      a.push();
    });
    sync(a, b);
    did = step();
    eq(`U4 ${ids}: a paragraph deleted and put back, its footnote ${how} there at the same time`, [did, same(a, b)], [true, `Petr. / ${want}`]);
  }
  [a, b] = two();
  step = history(a, () => a.retext('n', 'Druhý'));
  sync(a, b);
  b.edit(0, 5, '', 'b');
  sync(a, b);
  did = step();
  eq(`U5 ${ids}: the edit of its text taken back, its words deleted by the collaborator – stays deleted`, same(a, b), 'Petr. / čte.');
}

for (const ids of [[1, 2], [2, 1]]) {
  // Put away with its paragraph, put back by the collaborator, then deleted here: Zpět is of the user's own deletion.
  const [a, b] = team(2, [B('a', 'Petr.'), B('b', 'Jana.')], ids);
  a.note(3, 'n', 'Pozn');
  sync(a, b);
  const was = b.snap();
  a.blocks.shift();
  a.marks.delete('a');
  a.push();
  sync(a, b);
  b.load(was);
  Y.applyUpdate(a.e.doc, Y.encodeStateAsUpdate(b.e.doc), NET);
  a.read();
  const step = history(a, () => a.unnote('n'));
  sync(a, b);
  eq(`U6 ${ids}: one’s own deletion taken back after the paragraph was away`, [step(), same(a, b)], [true, 'Petr[n:Pozn]. / Jana.']);
  // Znovu where the word is gone and the last character is an emoji taken by another footnote.
  const [c, d] = team(2, [B('a', 'Ahoj 😀')], ids);
  c.note(6, 'q', 'Q');
  sync(c, d);
  const redo = history(c, () => c.note(3, 'n', 'N'));
  sync(c, d);
  const undone = redo();
  sync(c, d);
  d.edit(0, 4, 'Nazdar');
  sync(c, d);
  const redone = redo();
  sync(c, d);
  const places = (x: Copy) => x.spans().map((m) => `${m.n!.id}@${m.s}`).sort();
  eq(`U7 ${ids}: never into an emoji`, [undone, redone, c.at().text, d.at().text, places(c), places(d)], [true, true, 'Nazdar 😀', 'Nazdar 😀', ['n@5', 'q@8'], ['n@5', 'q@8']]);
  // Put away with its paragraph and put back by the collaborator, who then deletes it while the paragraph is deleted here.
  for (const arrived of [false, true]) {
    const [e, f] = team(2, [B('a', 'Petr.'), B('b', 'Jana.')], ids);
    e.note(3, 'n', 'Pozn');
    sync(e, f);
    const there = f.snap();
    const away = () => {
      e.blocks.shift();
      e.marks.delete('a');
      e.push();
    };
    away();
    sync(e, f);
    f.load(there);
    sync(e, f);
    eq(`U8 ${ids}: put back by the collaborator`, e.show(), 'Petr[n:Pozn]. / Jana.');
    f.unnote('n');
    if (arrived) Y.applyUpdate(e.e.doc, Y.encodeStateAsUpdate(f.e.doc), NET); // in the document, not read yet
    const back = history(e, away);
    sync(e, f);
    eq(`U8 ${ids}: deleted by the collaborator (${arrived ? 'arrived, not read' : 'not arrived'}): Zpět of the paragraph never brings it back`, [back(), same(e, f)], [true, 'Petr. / Jana.']);
  }
  // A mark on the first half of an emoji (from a file): after the whole of it, on every copy.
  const [g, h] = team(2, [B('a', 'A 😀 B')], ids);
  g.note(2, 'n', 'N');
  sync(g, h);
  h.edit(0, 0, 'x');
  sync(g, h);
  eq(`U9 ${ids}: a mark on the first half of an emoji`, [g.at().text, h.at().text, places(g), places(h)], ['xA 😀 B', 'xA 😀 B', ['n@4'], ['n@4']]);
}

// ---- a footnote whose paragraph was moved (a new copy of it) by somebody who didn't know the footnote yet
for (const ids of [[1, 2], [2, 1]]) {
  const start = () => team(2, [B('a', 'Petr sedí.'), B('z', 'Konec.')], ids);
  let [a, b] = start();
  a.blocks.reverse();
  a.push();
  b.note(3, 'm', 'Pozn');
  sync(a, b);
  a.edit(0, 0, 'Dnes ');
  sync(a, b);
  b.edit(0, 0, 'A ');
  eq(`V1 ${ids}: typed before it later – at its character`, same(a, b), 'Konec. / A Dnes Petr[m:Pozn] sedí.');
  [a, b] = start();
  a.note(3, 'm', 'Pozn');
  sync(a, b);
  for (const c of [a, b]) {
    c.blocks.reverse();
    c.push();
  }
  sync(a, b);
  a.edit(0, 0, 'Dnes ');
  sync(a, b);
  b.edit(0, 0, 'A ');
  eq(`V2 ${ids}: moved by both at once, then typed before it`, same(a, b).replace('Konec. / ', '').replace(' / Konec.', ''), 'A Dnes Petr[m:Pozn] sedí.');
}
{
  // Two copies of a paragraph with an emoji, one bold: the kept one takes the format, the emoji whole.
  for (const ids of [[1, 2], [2, 1]]) for (const w of [0, 1]) {
    const t = team(2, [B('a', '😀 Petr'), B('z', 'Konec.')], ids);
    t[w].set([{ s: 0, e: 7, k: 'bold' }]);
    for (const c of t) {
      c.blocks.reverse();
      c.push();
    }
    sync(...t);
    eq(`V4 ${ids} ${w}: copies with an emoji united`, t.map((c) => [c.at().text, c.fmt('bold')]), Array(2).fill(['😀 Petr', ['😀 Petr']]));
  }
  // Several changes of the order in one push (a file edited offline): the footnote where the file has it.
  const [f, g] = team(2, [B('a', 'Petr sedí.'), B('b', 'Dva.'), B('c', 'Tři.')]);
  f.note(8, 'n', 'Pozn');
  sync(f, g);
  f.blocks = [B('c', 'Tři.'), B('b', 'Dva.'), B('s', 'sedí.'), B('a', 'Petr ')];
  f.marks = new Map([['s', [{ s: 3, e: 4, k: 'footnote', n: { id: 'n', text: 'Pozn' } }]]]);
  f.push();
  eq('V5 split and moved in one push', same(f, g), 'Tři. / Dva. / sedí[n:Pozn]. / Petr ');
}
{
  // Files: a paragraph new on both sides with another text (two copies of it in the merge's document).
  const file = (text: string, at: number): Project => ({ ...newProject(), blocks: [B('q', 'Úvod.'), B('x', text)], textMarks: [{ blockId: 'x', start: at, end: at + 1, kind: 'footnote', note: { id: 'n', text: 'Pozn' } }] });
  const base: Project = { ...newProject(), blocks: [B('q', 'Úvod.')] };
  const [l, r] = [file('Ráno Petr sedí. Jana čte.', 13), file('Petr sedí. Jana čte.', 8)];
  for (const [x, y] of [[l, r], [r, l]]) {
    const m = merge3(base, x, y).project;
    const n = m.textMarks?.filter((k) => k.kind === 'footnote') ?? [];
    eq('V3 merged files: at its character', n.map((k) => m.blocks.find((b) => b.id === k.blockId)!.text.slice(k.start - 3, k.end)), ['sedí']);
  }
}

// ---- formatting: what was cancelled or recoloured doesn't come back
for (const ids of [[1, 2], [2, 1]]) {
  const [a, b] = team(2, [B('a', 'slovo dál')], ids);
  a.set([{ s: 0, e: 5, k: 'highlight', c: 'yellow' }]);
  a.set([{ s: 0, e: 5, k: 'highlight', c: 'green' }]);
  sync(a, b);
  const plain = (c: Copy, ch: string) => {
    const b0 = c.at();
    const l = shift(c.spans(), b0.text, `slovo${ch}${b0.text.slice(5)}`, { highlight: false }, 6);
    b0.text = `slovo${ch}${b0.text.slice(5)}`;
    c.set(l);
  };
  plain(a, 'A');
  plain(b, 'B');
  b.set([]);
  sync(a, b);
  eq(`H1 ${ids}: a recoloured highlight cancelled while both type after it – none left`, [a.fmt('highlight'), b.fmt('highlight')], [[], []]);
}
{
  // The user's cancelling reaches the text although a collaborator changed both ends meanwhile (not read here yet).
  const [a, b] = team(2, [B('a', 'jedna dva tři')]);
  a.set([{ s: 6, e: 9, k: 'bold' }]);
  sync(a, b);
  b.edit(0, 0, 'X');
  b.edit(14, 14, 'Y');
  Y.applyUpdate(a.e.doc, Y.encodeStateAsUpdate(b.e.doc), NET);
  a.set([]);
  a.read();
  const [c, d] = team(2, [B('a', 'jedna dva tři')]);
  c.set([{ s: 6, e: 9, k: 'bold' }]);
  sync(c, d);
  d.edit(0, 0, 'X');
  d.edit(14, 14, 'Y');
  c.edit(5, 5, 'Q');
  Y.applyUpdate(c.e.doc, Y.encodeStateAsUpdate(d.e.doc), NET);
  c.set([]);
  c.read();
  eq('H3 … typed here just before', [c.at().text, c.fmt('bold')], ['XjednaQ dva třiY', []]);
  eq('H2 cancelled over a collaborator’s unread edits: cancelled', [a.at().text, a.fmt('bold')], ['Xjedna dva třiY', []]);
}

// ---- random orders
const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
/** Every character typed is unique, so it says itself where it is. */
const run = (seed: number, people: number, structure: boolean): string | null => {
  const R = rng(seed);
  const int = (n: number) => Math.floor(R() * n);
  let next = 0x4e00;
  const word = (n: number) => String.fromCharCode(...Array.from({ length: n }, () => next++));
  const ids = [1, 2, 3].sort(() => R() - 0.5);
  const all = team(people, [B('a', word(8)), B('b', word(6))], ids);
  const deleted = new Set<string>(); // characters
  const typed = new Set([...all[0].blocks.map((b) => b.text).join('')]);
  const killed = new Set<string>(); // footnotes
  const home = new Map<string, string>(); // footnote -> its character
  const place = new Map<string, string>(); // … and its paragraph
  const wrote = new Map<string, Set<string>>(); // … and the texts it was given
  const away = new Set<number>(); // offline
  const taken = new Set<string>(); // characters taken to another paragraph (copied there: new ones)
  const log: string[] = [];
  let n = 0;
  const steps = 14 + int(16);
  for (let i = 0; i < steps; i++) {
    const w = int(people);
    const c = all[w];
    const b = c.blocks[int(c.blocks.length)];
    const len = b.text.length;
    const mine = c.spans(b.id).filter((m) => m.k === 'footnote');
    const op = R();
    if (op < 0.34) {
      // Typing: before, right after and anywhere around footnotes.
      const near = mine[int(mine.length || 1)];
      const at = near && R() < 0.7 ? near.s + int(3) : int(len + 1);
      const t = word(1 + int(2));
      for (const ch of t) typed.add(ch);
      log.push(`${w} píše ${b.id}@${Math.min(at, len)} ${t}`);
      c.edit(Math.min(at, len), Math.min(at, len), t, b.id);
    } else if (op < 0.44 && len > 2) {
      const from = int(len - 1);
      const to = Math.min(len, from + 1 + int(3));
      for (const ch of b.text.slice(from, to)) deleted.add(ch);
      for (const m of mine) if (m.s >= from && m.s < to) killed.add(m.n!.id);
      log.push(`${w} maže ${b.id} ${b.text.slice(from, to)}`);
      c.edit(from, to, R() < 0.3 ? ((t) => (typed.add(t), t))(word(1)) : '', b.id);
    } else if (op < 0.6 && len) {
      const at = int(len);
      if (mine.some((m) => m.s === at)) continue;
      const id = `n${n++}`;
      home.set(id, b.text[at]);
      place.set(id, b.id);
      wrote.set(id, new Set([`t${i}`]));
      log.push(`${w} +${id} za ${b.text[at]}`);
      c.note(at, id, `t${i}`, b.id);
    } else if (op < 0.68 && mine.length) {
      const m = mine[int(mine.length)];
      log.push(`${w} text ${m.n!.id}`);
      wrote.get(m.n!.id)!.add(`t${i}`);
      c.retext(m.n!.id, `t${i}`);
    } else if (op < 0.76 && mine.length) {
      const m = mine[int(mine.length)];
      log.push(`${w} -${m.n!.id}`);
      killed.add(m.n!.id);
      c.unnote(m.n!.id);
    } else if (op < 0.8) {
      if (away.has(w)) away.delete(w);
      else away.add(w);
      log.push(`${w} ${away.has(w) ? 'offline' : 'online'}`);
    } else if (op < 0.85 && structure) {
      const j = c.blocks.indexOf(b);
      if (R() < 0.3) {
        log.push(`${w} přesune ${b.id}`);
        for (const x of c.blocks) for (const ch of x.text) taken.add(ch);
        c.blocks.splice(j, 1);
        c.blocks.splice(int(c.blocks.length + 1), 0, b);
        c.push();
        continue;
      }
      if (j > 0 && R() < 0.5) {
        log.push(`${w} spojí ${b.id}`);
        for (const ch of b.text) taken.add(ch);
        c.join(b.id);
      } else if (len > 2) {
        const at = 1 + int(len - 1);
        log.push(`${w} dělí ${b.id}@${at}`);
        for (const ch of b.text.slice(at)) taken.add(ch);
        c.split(b.id, at, `s${i}`);
      }
    } else {
      const v = (w + 1 + int(people - 1)) % people;
      if (away.has(w) || away.has(v)) continue;
      log.push(`${w} -> ${v}`);
      if (R() < 0.5) {
        give(c, all[v]);
        continue;
      }
      // Arrived in the middle of an edit there: that one is pushed before the arrived changes are read.
      const x = all[v];
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(c.e.doc, Y.encodeStateVector(x.e.doc)), NET);
      const xb = x.blocks[int(x.blocks.length)];
      const xn = x.spans(xb.id).filter((m) => m.k === 'footnote');
      if (xn.length && R() < 0.4) {
        const m = xn[int(xn.length)];
        log.push(`  ${v} -${m.n!.id} nad nepřečteným`);
        killed.add(m.n!.id);
        x.unnote(m.n!.id);
      } else if (xb.text.length && R() < 0.5) {
        const free = [...xb.text].map((_, k) => k).filter((k) => !xn.some((m) => m.s === k));
        if (free.length) {
          const k = free[int(free.length)];
          const id = `n${n++}`;
          home.set(id, xb.text[k]);
          place.set(id, xb.id);
          wrote.set(id, new Set([`t${i}`]));
          log.push(`  ${v} +${id} za ${xb.text[k]} nad nepřečteným`);
          x.note(k, id, `t${i}`, xb.id);
        }
      } else {
        const t = word(1);
        typed.add(t);
        const k = int(xb.text.length + 1);
        log.push(`  ${v} píše ${xb.id}@${k} ${t} nad nepřečteným`);
        x.edit(k, k, t, xb.id);
      }
      x.read();
    }
  }
  // Settled pair by pair, in a random order.
  for (let i = 0; i < 4; i++) for (const x of [...all].sort(() => R() - 0.5)) for (const y of [...all].sort(() => R() - 0.5)) if (x !== y) give(x, y);
  const bad = (why: string) => `seed ${seed} (${people}): ${why} | ${all.map((x) => x.show()).join(' || ')} | ${log.join('; ')}`;
  const shown = all.map((x) => x.show());
  if (shown.some((s) => s !== shown[0])) return bad('kopie se liší');
  const c = all[0];
  const text = c.blocks.map((b) => b.text).join('');
  // (A split or a join copies text: what a collaborator did to the old copy meanwhile is #577's.)
  if (!structure) for (const ch of typed) if (text.includes(ch) === deleted.has(ch)) return bad(`znak ${ch}: ${deleted.has(ch) ? 'vrátil se' : 'chybí'}`);
  const seen = new Map<string, string>();
  for (const b of c.blocks) for (const m of c.spans(b.id)) {
    if (m.k !== 'footnote') continue;
    if (seen.has(m.n!.id)) return bad(`${m.n!.id} dvakrát`);
    seen.set(m.n!.id, b.text[m.s]);
  }
  // A paragraph with no more characters than footnotes has no room for another one: it waits in the document.
  const full = (id: string) => {
    const b = c.blocks.find((x) => x.id === place.get(id));
    return !b || b.text.length <= c.spans(b.id).filter((m) => m.k === 'footnote').length;
  };
  const holds = new Map<string, number>();
  for (const [id, ch] of home) if (!killed.has(id)) holds.set(ch, (holds.get(ch) ?? 0) + 1);
  for (const [id, ch] of home) {
    if (killed.has(id)) {
      if (seen.has(id)) return bad(`smazaná ${id} se vrátila`);
      continue;
    }
    const there = text.includes(ch) && !taken.has(ch);
    if (!seen.has(id)) {
      if ((!structure || there) && !full(id)) return bad(`${id} se ztratila`);
      continue;
    }
    const m = c.blocks.flatMap((b) => c.spans(b.id).filter((x) => x.n?.id === id).map((x) => ({ b: b.id, t: x.n!.text })))[0];
    if (!wrote.get(id)!.has(m.t)) return bad(`${id} má text „${m.t}“`);
    if (!structure && m.b !== place.get(id)) return bad(`${id} je v ${m.b}`);
    // At its character – unless a collaborator deleted that one meanwhile, or put another footnote there.
    if (there && holds.get(ch) === 1 && seen.get(id) !== ch) return bad(`${id} je u ${seen.get(id)}, ne u ${ch}`);
  }
  return null;
};
for (const [people, structure, runs] of [[2, false, 500], [3, false, 400], [2, true, 250], [3, true, 250]] as const) {
  const errs: string[] = [];
  for (let s = 1; s <= runs; s++) {
    const e = run(s * 7919 + people * 31 + Number(structure), people, structure);
    if (e) errs.push(e);
  }
  eq(`R ${people} people${structure ? ', splits, joins and moves too' : ''}: ${runs} random orders`, [errs.length, errs.sort((x, y) => x.length - y.length)[0] ?? ''], [0, '']);
}

// ---- how often Yjs itself puts formatting wrong when people edit next to each other at once (no text is lost): the
// known limit of D-209, counted in the output. Every copy must still show the same.
for (const each of [1, 2]) {
  const count = { runs: 0, spread: 0, returned: 0, lost: 0, differ: 0, text: 0 };
  const first: Record<string, string> = {};
  for (let s = 1; s <= 600; s++) {
    const R = rng(s * 104729);
    const int = (n: number) => Math.floor(R() * n);
    let next = 0x4e00;
    const word = (n: number) => String.fromCharCode(...Array.from({ length: n }, () => next++));
    const [a, b] = team(2, [B('a', word(12))], R() < 0.5 ? [1, 2] : [2, 1]);
    // What each character should be: undefined = both changed it, or it was typed inside what the other one changed.
    const want = new Map<string, boolean>([...a.at().text].map((ch) => [ch, false]));
    for (let round = 0; round < 3; round++) {
      const touched = [new Set<string>(), new Set<string>()];
      const log: string[] = [];
      const next1 = new Map(want);
      const sets: [Set<string>, boolean][] = [];
      [a, b].forEach((c, w) => {
        for (let k = 0; k < each; k++) {
          const t = c.at().text;
          const from = int(t.length - 2);
          const to = Math.min(t.length, from + 1 + int(4));
          if (R() < 0.5) {
            const on = R() < 0.5;
            const rest = c.spans().flatMap((m) => [{ ...m, e: Math.min(m.e, from) }, { ...m, s: Math.max(m.s, to) }]).filter((m) => m.e > m.s);
            c.set(on ? [...rest, { s: from, e: to, k: 'bold' as const }] : rest);
            for (const ch of t.slice(from, to)) (touched[w].add(ch), next1.set(ch, on));
            sets.push([new Set(t.slice(from, to)), on]);
            log.push(`${w} ${on ? 'tučně' : 'zruší'} ${t.slice(from, to)}`);
          } else {
            const ch = word(1);
            c.edit(from, from, ch);
            const bold = c.fmt('bold').some((x) => x.includes(ch));
            next1.set(ch, bold);
            log.push(`${w} píše ${ch} za ${t.slice(0, from).slice(-1)}${bold ? ' tučně' : ''}`);
          }
        }
      });
      sync(a, b);
      count.runs++;
      const t = a.at().text;
      const bold = new Set(a.fmt('bold').join(''));
      if (JSON.stringify([a.at(), a.spans()]) !== JSON.stringify([b.at(), b.spans()])) count.differ++;
      if (t.length !== next - 0x4e00) count.text++;
      const kinds = new Set<string>();
      for (const ch of t) {
        if (touched[0].has(ch) && touched[1].has(ch)) continue;
        // Typed inside a range the other one changed: either is right.
        const i = t.indexOf(ch);
        if (!want.has(ch) && sets.some(([l]) => !l.has(ch) && [...t.slice(0, i)].some((x) => l.has(x)) && [...t.slice(i)].some((x) => l.has(x)))) continue;
        if (bold.has(ch) === next1.get(ch)) continue;
        kinds.add(!bold.has(ch) ? 'lost' : touched[0].has(ch) || touched[1].has(ch) ? 'returned' : 'spread');
      }
      for (const k of kinds) {
        count[k as 'lost']++;
        const m = `${log.join('; ')} -> ${t} tučně ${a.fmt('bold').join(',')}`;
        if (!first[k] || m.length < first[k].length) first[k] = m;
      }
      for (const ch of t) want.set(ch, bold.has(ch));
    }
  }
  console.log(`     ${JSON.stringify([count, first])}`);
  eq(`M ${each} edits each, formatting next to each other: the same on every copy, no text lost, not more often wrong than D-209 says`, [count.differ, count.text, count.spread + count.returned + count.lost <= (each === 1 ? 73 : 247)], [0, 0, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
if (fails) process.exit(1);
