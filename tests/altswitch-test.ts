// Two devices take an alternate of the same paragraph into the script at once (#619, D-219): one of them is shown, the
// same one everywhere, no text is joined to another one, doubled or lost – with two and three devices, in any order.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { altEntries, altsFor, applyAltStep, type AltStep, cycleAlt, diffAlts, promoteAlt, type Version } from '../src/alts';
import { flatMarks, groupMarks, type Span } from '../src/textmarks';
import { type Alt, newProject, type Project } from '../src/types';
import { tally } from './rnd';

let fails = 0;
let checks = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  checks++;
  if (!ok) fails++;
  if (!ok) console.log(`FAIL ${name}\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
  else if (!name.startsWith('~')) console.log(`OK   ${name}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const O = 'Jde k oknu.';
const V = ['Jde k oknu. VERZE-A', 'Usne v křesle.', 'Otočí se ke dveřím.'];
const blank = (): Project => newProject([]);
const seedOf = (alts: Alt[], f?: (p: Project) => void): Project => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr vstane z postele.' },
    { id: 'a2', type: 'action', text: O },
    { id: 'a3', type: 'action', text: 'Venku prší.' },
  ]);
  p.alts = alts;
  f?.(p);
  return p;
};
const alt = (id: string, text: string, o: number, x: Partial<Alt> = {}): Alt => ({ id, b: 'a2', type: 'action', text, at: 5, o, ...x });
interface Dev {
  e: SyncEngine;
  rows: Map<string, AncestorRow>;
  said: string[];
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const h = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  if (rows.size) h.ancestors.load([...rows.values()]);
  return { e, rows, said: [] };
};
const read = (d: Dev): Project => {
  const p = clone(d.e.read(blank()));
  for (const [id, x] of d.e.takePutAway()) d.said.push(`${x} ${id}`);
  return p;
};
const send = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
const push = (d: Dev, p: Project) => {
  d.e.pushBlocks(p.blocks, groupMarks(p.textMarks), () => p.alts);
  d.e.pushData(p);
};
const change = (d: Dev, f: (p: Project) => void) => {
  const p = read(d);
  f(p);
  push(d, p);
};
const start = (p: Project, ...clients: number[]): Dev[] => {
  const list = clients.map((c) => dev(c));
  list[0].e.seed(p);
  list[0].e.pushData(p);
  for (const d of list) {
    if (d !== list[0]) send(list[0], d);
    read(d);
  }
  return list;
};
const blk = (p: Project, id = 'a2') => p.blocks.find((b) => b.id === id)!;
const marked = (p: Project, id = 'a2') => ({ ...blk(p, id), fm: groupMarks(p.textMarks).get(id) });
const write = (p: Project, v: Version | null, id = 'a2') => {
  if (!v) return;
  Object.assign(blk(p, id), { type: v.type, text: v.text });
  const by = groupMarks(p.textMarks);
  by.set(id, v.fm ?? []);
  p.textMarks = flatMarks(by, p.blocks);
};
const next = (p: Project) => write(p, cycleAlt(p, marked(p), 1));
const take = (id: string) => (p: Project) => write(p, promoteAlt(p, marked(p), id));
const takeText = (text: string) => (p: Project) => write(p, promoteAlt(p, marked(p), p.alts!.find((a) => a.text === text)?.id ?? ''));
const type = (text: string) => (p: Project) => void (blk(p).text = text);
const alts = (p: Project) => altsFor(p, 'a2').map((a) => a.text);
const recs = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kind, c.place?.col, c.place?.item, c.place?.field, c.other]);
const all = (d: Dev) => JSON.stringify([d.e.blocks.toJSON(), ...['sblk', 'alt', 'conflicts', 'cgone', 'pd'].map((c) => Object.entries(d.e.doc.getMap(c).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1)))]);
const settle = (...list: Dev[]) => {
  for (let i = 0; i < 6; i++) {
    for (const x of list) for (const y of list) if (x !== y) send(x, y);
    for (const d of list) read(d);
  }
};
/** Each device's update as it was made before it got the others', in the given order; read after each one or at the end. */
const meet = (list: Dev[], order: readonly number[], each: boolean) => {
  const ups = list.map((d) => Y.encodeStateAsUpdate(d.e.doc));
  for (const d of list) {
    for (const i of order) {
      if (list[i] === d) continue;
      Y.applyUpdate(d.e.doc, ups[i], REMOTE_ORIGIN);
      if (each) read(d);
    }
  }
  settle(...list);
};
const count = (p: Project, word: string) => JSON.stringify([p.blocks, p.textMarks, p.alts, p.stash, (p.mergeConflicts ?? []).filter((c) => c.state === 'open')]).split(word).length - 1;

for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const each of [false, true]) {
    for (const order of [[0, 1], [1, 0]]) {
      const n = (s: string) => `clients ${ca}/${cb}, ${order.join('')}${each ? ', read in between' : ''}: ${s}`;
      const two = (alts: Alt[], fa: ((p: Project) => void)[], fb: ((p: Project) => void)[], f?: (p: Project) => void) => {
        const [a, b] = start(seedOf(alts, f), ca, cb);
        for (const x of fa) change(a, x);
        for (const x of fb) change(b, x);
        meet([a, b], order, each);
        const [pa, pb] = [read(a), read(b)];
        eq(n('~the same on both'), [pa.blocks, pa.textMarks, altsFor(pa, 'a2'), pa.mergeConflicts], [pb.blocks, pb.textMarks, altsFor(pb, 'a2'), pb.mergeConflicts]);
        eq(n('~the same document'), all(a), all(b));
        return { a, b, p: pa };
      };
      {
        const { a, b, p } = two([alt('v0', V[0], 0)], [next], [next]);
        eq(n('the same alternate: once in the script, the old text once'), [blk(p).text, alts(p), recs(p), a.said, b.said], [V[0], [O], [], [], []]);
      }
      {
        const { a, b, p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0')], [take('v1')]);
        const won = blk(p).text;
        eq(n('different alternates: one in the script, the other one an alternate again'), [[V[0], V[1]].includes(won), [won, ...alts(p)].sort(), recs(p)], [true, [O, V[0], V[1]].sort(), []]);
        eq(n('… who lost is told, once'), [...a.said, ...b.said], ['switch a2']);
        eq(n('… only the one who lost'), (won === V[0] ? b : a).said.length, 1);
      }
      {
        const { p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [next, next], [next]);
        eq(n('twice × once: every version once'), [[blk(p).text, ...alts(p)].sort(), recs(p)], [[O, V[0], V[1]].sort(), []]);
      }
      {
        const { p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [next, next, next], [take('v1')]);
        eq(n('all round × once: every version once'), [[blk(p).text, ...alts(p)].sort(), recs(p)], [[O, V[0], V[1]].sort(), []]);
      }
      {
        const { p } = two([alt('v0', V[0], 0)], [next, type(`${V[0]} Pomalu.`)], [next]);
        eq(n('the same one, written into by one'), [blk(p).text, alts(p), recs(p)], [`${V[0]} Pomalu.`, [O], []]);
      }
      {
        const { p } = two([alt('v0', V[0], 0)], [next, type(`${V[0]} Pomalu.`)], [next, type(`Petr. ${V[0]}`)]);
        eq(n('the same one, written into by both'), [blk(p).text, alts(p), recs(p)], [`Petr. ${V[0]} Pomalu.`, [O], []]);
      }
      {
        const { p } = two([alt('v0', V[0], 0)], [next, type(V[0].replace('oknu', 'dveřím'))], [next]);
        eq(n('the same one, a word replaced by one'), [blk(p).text, alts(p), recs(p)], [V[0].replace('oknu', 'dveřím'), [O], []]);
      }
      {
        const { p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0'), type(`${V[0]} Pomalu.`)], [take('v1'), type(`${V[1]} Tiše.`)]);
        eq(n('different ones, each written into: nothing lost, nothing joined'), [[blk(p).text, ...alts(p)].sort(), recs(p)], [[O, `${V[0]} Pomalu.`, `${V[1]} Tiše.`].sort(), []]);
      }
      {
        const { a, b, p } = two([alt('v0', V[0], 0)], [next], [type('Jde pomalu k oknu.')]);
        eq(n('one switches, the other one writes: the words are at the version they were written into'), [blk(p).text, alts(p), recs(p), a.said, b.said], [V[0], ['Jde pomalu k oknu.'], [], [], ['text a2']]);
      }
      {
        const { p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [next], [type('Zůstane ležet.')]);
        eq(n('one switches, the other one writes the line anew: nothing joined, nothing lost'), [blk(p).text, count(p, 'Zůstane ležet.') > 0, blk(p).text.includes('ležet')], [V[0], true, false]);
      }
      {
        // The type goes with the text.
        const { p } = two([alt('v0', 'PETR', 0, { type: 'character' }), alt('v1', V[1], 1)], [take('v0')], [take('v1')]);
        eq(n('alternates of other types: the type of the one shown'), [blk(p).type, altsFor(p, 'a2').map((a) => `${a.type} ${a.text}`).sort(), recs(p)], blk(p).text === 'PETR' ? ['character', [`action ${O}`, `action ${V[1]}`].sort(), []] : ['action', [`action ${O}`, 'character PETR'].sort(), []]);
      }
      {
        const { p } = two([alt('v0', O, 0, { type: 'dialogue' })], [next], [next]);
        eq(n('the same words of another type'), [blk(p).type, blk(p).text, altsFor(p, 'a2').map((a) => `${a.type} ${a.text}`), recs(p)], ['dialogue', O, [`action ${O}`], []]);
      }
      {
        // Formatting, a footnote and the source („Obojí“ of a merged branch) of the one that lost.
        const fm: Span[] = [{ s: 0, e: 4, k: 'bold' }, { s: 3, e: 4, k: 'footnote', n: { id: 'n1', text: 'Usíná v křesle po dědovi' } }] as Span[];
        const src = { k: 'branch', l: 'Zkouška' };
        const { p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1, { fm, src })], [take('v0')], [take('v1')]);
        const won = blk(p).text === V[1];
        const v = altsFor(p, 'a2').find((a) => a.text === V[1]);
        eq(n('a footnote, formatting and the branch it came from: once'), [count(p, 'po dědovi'), won ? [] : [v?.src?.l, ...(v?.fm ?? []).map((x) => `${x.k} ${x.s}-${x.e} ${x.n?.text ?? ''}`).sort()], recs(p)], [1, won ? [] : ['Zkouška', 'bold 0-4 ', 'footnote 3-4 Usíná v křesle po dědovi'], []]);
        const both = two([alt('v1', V[1], 1, { fm, src })], [next], [next]).p;
        eq(n('… taken in by both'), [count(both, 'po dědovi'), both.textMarks?.map((m) => [m.kind, m.start, m.end]).sort(), alts(both), recs(both)], [1, [['bold', 0, 4], ['footnote', 3, 4]], [O], []]);
      }
      {
        // A footnote on the text put away, written there meanwhile.
        const foot = { s: 9, e: 10, k: 'footnote', n: { id: 'n2', text: 'Okno do dvora' } } as Span;
        const { p } = two([alt('v0', V[0], 0)], [next], [(p) => (p.textMarks = flatMarks(new Map([['a2', [foot]]]), p.blocks))]);
        eq(n('a footnote written meanwhile: with the version put away'), [blk(p).text, altsFor(p, 'a2')[0]?.fm?.[0]?.n?.text, count(p, 'do dvora')], [V[0], 'Okno do dvora', 1]);
      }
      {
        // Moved, split and joined by a colleague meanwhile.
        const down = (p: Project) => p.blocks.push(...p.blocks.splice(2, 1));
        // (Past two others: it is this paragraph that moves, not its neighbour.)
        const up = (p: Project) => p.blocks.unshift(...p.blocks.splice(2, 1));
        const x2 = two([alt('v0', V[0], 0)], [next], [up]).p;
        eq(n('moved up by a colleague'), [x2.blocks[0].text, x2.blocks.length, alts(x2), recs(x2)], [V[0], 4, [O], []]);
        const y2 = two([alt('v0', V[0], 0)], [next], [up, type('Jde pomalu k oknu.')]).p;
        eq(n('moved up and written into there'), [y2.blocks[0].text, alts(y2), recs(y2)], [V[0], ['Jde pomalu k oknu.'], []]);
        const s2 = two([alt('s', O, 0), alt('v0', V[0], 1)], [take('v0')], [up, type('Jde pomalu k oknu.')]).p;
        eq(n('… saved before: both there'), [s2.blocks[0].text, alts(s2).sort(), recs(s2)], [V[0], [O, 'Jde pomalu k oknu.'].sort(), []]);
        const z2 = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0')], [up, take('v1')]).p;
        eq(n('moved up and switched otherwise by a colleague'), [[blk(z2).text, ...alts(z2)].sort(), z2.blocks.length, recs(z2)], [[O, V[0], V[1]].sort(), 4, []]);
        const t2 = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0'), takeText(O), takeText(V[0])], [type('Jde pomalu k oknu.')]).p;
        eq(n('there, back and there again, written into the first by the other one'), [blk(t2).text, alts(t2).sort(), recs(t2)], [V[0], ['Jde pomalu k oknu.', V[1]].sort(), []]);
        const x = two([alt('v0', V[0], 0)], [next], [down]).p;
        eq(n('moved by a colleague'), [x.blocks.map((b) => b.text), alts(x), recs(x)], [['INT. BYT - DEN', 'Petr vstane z postele.', 'Venku prší.', V[0]], [O], []]);
        const y = two([alt('v0', V[0], 0)], [next], [type('Jde pomalu k oknu.'), down]).p;
        eq(n('written into and moved by a colleague'), [blk(y).text, y.blocks.at(-1)?.id, alts(y), recs(y)], [V[0], 'a2', ['Jde pomalu k oknu.'], []]);
        const z = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0')], [down, take('v1')]).p;
        eq(n('moved and switched otherwise by a colleague'), [[blk(z).text, ...alts(z)].sort(), z.blocks.length, recs(z)], [[O, V[0], V[1]].sort(), 4, []]);
        const s = two([alt('v0', V[0], 0)], [next], [(p) => {
          p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: 'k oknu.' });
          blk(p).text = 'Jde ';
        }]).p;
        eq(n('split by a colleague'), [blk(s).text, s.blocks[3].text, recs(s)], [V[0], 'k oknu.', []]);
        const j = two([alt('v0', V[0], 0)], [next], [(p) => {
          blk(p).text = `${O} Venku prší.`;
          p.blocks.splice(3, 1);
        }]).p;
        eq(n('a paragraph joined to it by a colleague'), [blk(j).text, count(j, 'Venku prší.')], [V[0], 1]);
        const d = two([alt('v0', V[0], 0)], [next], [(p) => void p.blocks.splice(2, 1)]).p;
        eq(n('deleted by a colleague: the version taken in is an alternate'), [d.blocks.some((b) => b.id === 'a2'), alts(d).sort(), recs(d)], [false, [O, V[0]].sort(), []]);
      }
      {
        // Taken in here, joined to its neighbour or put into the stash there: never both versions in one text.
        const joinUp = (p: Project) => {
          blk(p, 'a1').text += blk(p).text;
          p.blocks.splice(2, 1);
        };
        const away = (p: Project) => {
          const x = p.blocks.splice(2, 1)[0];
          p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
        };
        const abc = [alt('v0', V[1], 0), alt('v1', V[2], 1)];
        const x = two(abc, [take('v0')], [take('v1'), joinUp]);
        eq(n('different ones, one joined up then: the other version an alternate'), [blk(x.p, 'a1').text, alts(x.p).sort(), recs(x.p), x.a.said, x.b.said], [`Petr vstane z postele.${V[2]}`, [O, V[1]].sort(), [], ['gone a2'], []]);
        const y = two(abc, [take('v0')], [joinUp]);
        eq(n('joined up by the other one'), [blk(y.p, 'a1').text, alts(y.p).sort(), recs(y.p), y.a.said], [`Petr vstane z postele.${O}`, [O, V[1], V[2]].sort(), [], ['gone a2']]);
        const z = two(abc, [take('v0')], [take('v1'), away]);
        eq(n('different ones, one put into the stash then'), [z.p.stash?.paras.map((q) => q.text), alts(z.p).sort(), recs(z.p), z.a.said], [[V[2]], [O, V[1]].sort(), [], ['gone a2']]);
        const w = two(abc, [take('v0'), type(`${V[1]} Pomalu.`)], [away]);
        eq(n('put into the stash by the other one'), [w.p.stash?.paras.map((q) => q.text), alts(w.p).sort(), recs(w.p), w.a.said], [[O], [O, `${V[1]} Pomalu.`, V[2]].sort(), [], ['gone a2']]);
      }
      for (const how of ['deleted', 'joined up', 'put into the stash', 'moved and switched'] as const) {
        // A synopsis written into it before the switch: where the paragraph went, or a record.
        const out = two([alt('v0', V[1], 0), alt('v1', V[2], 1)], [(p) => void (blk(p).synopsis = 'Ráno'), take('v0')], [(p) => {
          if (how === 'moved and switched') return void p.blocks.unshift(...p.blocks.splice(2, 1));
          const x = p.blocks.splice(2, 1)[0];
          if (how === 'joined up') blk(p, 'a1').text += x.text;
          if (how === 'put into the stash') p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
        }, ...(how === 'moved and switched' ? [take('v1')] : [])]);
        const where = how === 'moved and switched' ? blk(out.p).synopsis : how === 'put into the stash' ? (JSON.parse(String(out.a.e.doc.getMap('sblk').get('a2'))) as { synopsis?: string }).synopsis : recs(out.p).map((r) => r[4])[0];
        eq(n(`a synopsis and a switch, ${how} by the other one: nothing lost`), [where, alts(out.p).includes(V[1])], ['Ráno', true]);
        // A plot line set with the switch (#624): where the paragraph went, else a record and a word to who set it – once.
        for (const after of [false, true]) {
          const set = (p: Project) => void (blk(p).color = 'red');
          const c = two([alt('v0', V[1], 0), alt('v1', V[2], 1)], after ? [take('v0'), set] : [set, take('v0')], [(p) => {
            if (how === 'moved and switched') return void p.blocks.unshift(...p.blocks.splice(2, 1));
            const x = p.blocks.splice(2, 1)[0];
            if (how === 'joined up') blk(p, 'a1').text += x.text;
            if (how === 'put into the stash') p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
          }, ...(how === 'moved and switched' ? [take('v1')] : [])]);
          const kept = how === 'moved and switched' ? blk(c.p).color : how === 'put into the stash' ? (JSON.parse(String(c.a.e.doc.getMap('sblk').get('a2'))) as { color?: string }).color : 'gone';
          const [told, other] = [c.a, c.b].map((d) => d.e.concurrent!.paras.notCarried().map((x) => `${x.id} ${x.field}`));
          const gone = how === 'deleted' || how === 'joined up';
          eq(n(`a plot line and a switch${after ? ' before it' : ''}, ${how} by the other one`), [kept, recs(c.p).map((r) => r[3]), told, other, alts(c.p).filter((t) => t === V[1]).length], [gone ? 'gone' : 'red', gone ? ['color'] : [], gone ? ['a2 color'] : [], [], 1]);
          settle(c.a, c.b);
          eq(n(`… ${how}${after ? ', set after' : ''}: once`), [recs(read(c.a)).length, c.a.e.concurrent!.paras.notCarried(), all(c.a) === all(c.b)], [gone ? 1 : 0, [], true]);
        }
      }
      {
        // Its version saved among the alternates before, and edited or discarded there by the other one at the same time.
        const list = [alt('s', O, 0), alt('v0', V[0], 1)];
        const { p } = two(list, [take('v0')], [(p) => void (p.alts!.find((x) => x.id === 's')!.text = 'Jde k oknu a zpět.')]);
        eq(n('the saved copy edited by the other one: the version put away stays'), [blk(p).text, alts(p).sort()], [V[0], [O, 'Jde k oknu a zpět.'].sort()]);
        const q = two(list, [take('v0')], [(p) => void (p.alts = p.alts!.filter((x) => x.id !== 's'))]).p;
        eq(n('… discarded'), [blk(q).text, alts(q)], [V[0], [O]]);
        // Words written meanwhile: at the version put away – the one saved stays as it was, whoever saved it and when.
        const seen = two(list, [take('v0')], [type('Jde pomalu k oknu.')]);
        eq(n('saved before, written into by the other one: both there'), [blk(seen.p).text, alts(seen.p).sort(), recs(seen.p), seen.b.said], [V[0], [O, 'Jde pomalu k oknu.'].sort(), [], ['text a2']]);
        for (const id of ['a0', 'zz']) {
          const w = two([alt('v0', V[0], 0)], [take('v0')], [(p) => void p.alts!.push(alt(id, O, 5)), type('Jde pomalu k oknu.')]).p;
          eq(n(`saved by the one who writes (${id}): both there`), [blk(w).text, alts(w).sort(), w.alts!.find((x) => x.id === id)?.text, recs(w)], [V[0], [O, 'Jde pomalu k oknu.'].sort(), O, []]);
        }
        const both = two(list, [take('v0')], [take('v0'), type(`${V[0]} Tiše.`), takeText(O), type('Jde pomalu k oknu.')]).p;
        eq(n('saved before, both switched, one back and wrote: nothing lost'), [O, V[0], 'Tiše', 'pomalu'].filter((x) => !count(both, x)), []);
        const r = two(list, [take('v0')], [take('v0')]).p;
        eq(n('… both switched'), [blk(r).text, alts(r)], [V[0], [O]]);
      }
      {
        // Shown once, though there twice: what is done with the one shown is done with both.
        const abc = [alt('v0', V[0], 0), alt('v1', V[1], 1)];
        const inAlts = (d: Dev) => [...d.e.doc.getMap('alt').values()].map((v) => (JSON.parse(v as string) as Alt).text).sort();
        const x = two(abc, [take('v0')], [take('v0')]);
        eq(n('put away by both: there twice, shown once'), [inAlts(x.a), alts(x.p).sort()], [[O, O, V[1]].sort(), [O, V[1]].sort()]);
        change(x.a, (q) => (q.alts = q.alts!.filter((a) => a.text !== O)));
        settle(x.a, x.b);
        eq(n('… discarded: both'), [alts(read(x.b)), inAlts(x.b), all(x.a) === all(x.b)], [[V[1]], [V[1]], true]);
        const y = two(abc, [take('v0')], [take('v0')]);
        change(y.b, (q) => void (q.alts!.find((a) => a.text === O)!.text = 'Jinak.'));
        settle(y.a, y.b);
        eq(n('… edited: that one only'), [alts(read(y.a)).sort(), inAlts(y.a)], [['Jinak.', V[1]].sort(), ['Jinak.', V[1]].sort()]);
        // Saved by both, no switch: two of them, each its own.
        const save = (id: string) => (q: Project) => void q.alts!.push(alt(id, O, 5));
        const z = two(abc, [save('sa')], [save('sb')]);
        eq(n('saved by both: each has its own'), alts(z.p).sort(), [O, O, V[0], V[1]].sort());
        // A colleague's word while the version left there hidden is typed by hand again.
        const w = two(abc, [take('v0')], [take('v0'), next]);
        const now = blk(w.p).text;
        change(w.a, type(`${now} x`));
        change(w.b, type(`Tiše. ${now}`));
        change(w.a, type(now));
        settle(w.a, w.b);
        eq(n('a letter typed and taken away again is no switch'), [blk(read(w.b)).text, recs(read(w.b)), w.a.said.length + w.b.said.length], [`Tiše. ${now}`, [], 1]);
      }
      {
        const { p } = two([alt('v0', 'PETR', 0, { type: 'character' }), alt('v1', 'Ahoj.', 1, { type: 'dialogue' })], [take('v0')], [take('v1')]);
        eq(n('two alternates of two types: the type of the one shown, no record'), [`${blk(p).type} ${blk(p).text}`, ...altsFor(p, 'a2').map((a) => `${a.type} ${a.text}`)].sort().concat(recs(p).map(String)), [`action ${O}`, 'character PETR', 'dialogue Ahoj.']);
      }
      {
        // Zpět of a switch takes back only this device's one.
        for (const same of [true, false]) {
          const [a, b] = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ca, cb);
          const p = read(a);
          const was = altEntries(p);
          take('v0')(p);
          const step: AltStep = diffAlts(was, altEntries(p))!;
          push(a, p);
          change(b, take(same ? 'v0' : 'v1'));
          meet([a, b], order, each);
          const q = read(a);
          if (same || blk(q).text === V[0]) {
            applyAltStep(q, step, 'undo', undefined, (id) => a.e.altTwin(id));
            write(q, { type: 'action', text: O });
            push(a, q);
            settle(a, b);
          }
          const r = read(b);
          eq(n(`Zpět, ${same ? 'the same one' : 'different ones'}: every version once`), [[blk(r).text, ...alts(r)].sort(), recs(r), all(a) === all(b)], [[O, V[0], V[1]].sort(), [], true]);
          if (same) eq(n('… the script as before the switch'), blk(r).text, O);
        }
      }
      for (const later of [true, false]) {
        // The version put away saved by the other one: Zpět leaves it there.
        const [a, b] = start(seedOf([alt('v0', V[0], 0)]), ca, cb);
        const p = read(a);
        const was = altEntries(p);
        take('v0')(p);
        const step: AltStep = diffAlts(was, altEntries(p))!;
        push(a, p);
        if (later) {
          settle(a, b);
          change(b, takeText(O));
        }
        change(b, (q) => void q.alts!.push(alt('s1', O, 7)));
        meet([a, b], order, each);
        const q = read(a);
        applyAltStep(q, step, 'undo', undefined, (id) => a.e.altTwin(id));
        write(q, { type: 'action', text: O });
        push(a, q);
        settle(a, b);
        const r = read(b);
        eq(n(`Zpět, the version saved by the other one ${later ? 'since' : 'at once'}: it stays`), [blk(r).text, r.alts!.find((x) => x.id === 's1')?.text, alts(r).includes(V[0]), all(a) === all(b)], [O, O, true, true]);
      }
      {
        // Thrown away by the user afterwards: it never comes again.
        const { a, b, p } = two([alt('v0', V[0], 0), alt('v1', V[1], 1)], [take('v0')], [take('v1')]);
        const lost = blk(p).text === V[0] ? V[1] : V[0];
        change(a, (q) => (q.alts = q.alts!.filter((x) => x.text !== lost)));
        settle(a, b);
        eq(n('discarded afterwards: gone'), alts(read(b)), [O]);
      }
      {
        // The one who switched restarted before the other one's switch came.
        const [a, b] = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ca, cb);
        change(a, take('v0'));
        change(a, type(`${V[0]} Pomalu.`));
        change(b, take('v1'));
        const a2 = dev(ca + 10, a.rows);
        Y.applyUpdate(a2.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
        read(a2);
        meet([a2, b], order, each);
        const r = read(b);
        eq(n('restarted in between'), [[blk(r).text, ...alts(r)].sort(), recs(r), all(a2) === all(b)], [[O, `${V[0]} Pomalu.`, V[1]].sort(), [], true]);
      }
    }
  }
}

// Both switch before either reads the other one's switch that is in its document already.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const same of [true, false]) {
    const [a, b] = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ca, cb);
    const p = read(a);
    change(b, take('v0'));
    send(b, a); // (come, not shown yet)
    take(same ? 'v0' : 'v1')(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(`clients ${ca}/${cb}: switched over ${same ? 'the same' : 'another'} switch not shown yet`, [blk(r).text, [blk(r).text, ...alts(r)].sort(), recs(r), all(a) === all(b)], [same ? V[0] : V[1], [O, V[0], V[1]].sort(), [], true]);
  }
}

// Typed into a paragraph whose switch came already and is not shown yet.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const before of [false, true]) {
    const [a, b] = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ca, cb);
    const p = read(a);
    if (before) {
      type(`${O} Jedna.`)(p);
      push(a, p);
    }
    change(b, take('v1'));
    send(b, a);
    const n = blk(p).text;
    type(`${n} Dvě.`)(p);
    push(a, p);
    type(`${n} Dvě. Tři.`)(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(`clients ${ca}/${cb}: typed over a switch not shown yet${before ? ', typed before it came too' : ''}`, [blk(r).text, alts(r).sort(), recs(r), a.said, b.said, all(a) === all(b)], [V[1], [V[0], `${n} Dvě. Tři.`].sort(), [], ['text a2'], [], true]);
  }
}

// Not shown yet: into a paragraph that was empty, its version discarded meanwhile, of the very version shown.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: not shown yet, ${s}`;
  const abc = () => [alt('v0', V[0], 0), alt('v1', V[1], 1)];
  {
    const [a, b] = start(seedOf(abc(), (p) => void (blk(p).text = '')), ca, cb);
    const p = read(a);
    change(b, take('v1'));
    send(b, a);
    type('Slovo')(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('typed into an empty paragraph'), [blk(r).text, count(r, 'Slovo'), all(a) === all(b)], [V[1], 1, true]);
  }
  {
    const [a, b] = start(seedOf(abc()), ca, cb);
    const p = read(a);
    change(b, take('v1'));
    change(b, (q) => (q.alts = q.alts!.filter((x) => x.text !== O)));
    send(b, a);
    type(`${O} Dvě.`)(p);
    push(a, p);
    type(`${O} Dvě. Tři.`)(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('typed, the version put away discarded: a record, once'), [blk(r).text, alts(r), recs(r), all(a) === all(b)], [V[1], [V[0]], [['value', 'blocks', 'a2', 'text', `${O} Dvě. Tři.`]], true]);
  }
  for (const both of [false, true]) {
    // (Both see it already – one by its own switch, or the same one's.)
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(a, take('v0'));
    if (both) change(b, take('v0'));
    settle(a, b);
    const p = read(a);
    change(b, type(`Pak. ${V[0]}`));
    send(b, a);
    type(`${V[0]} Dvě.`)(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n(`a word in the same version${both ? ', taken in by both' : ''}: both in the script`), [blk(r).text, alts(r).sort(), recs(r), a.said, b.said], [`Pak. ${V[0]} Dvě.`, [O, V[1]].sort(), [], [], []]);
  }
  {
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(a, take('v0'));
    settle(a, b);
    const p = read(a);
    change(b, type(`${V[0]} Pomalu.`));
    send(b, a);
    take('v1')(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('switched over a colleague’s word: the word is there, nobody lost a switch'), [blk(r).text, count(r, 'Pomalu') > 0, a.said, b.said], [V[1], true, [], []]);
  }
  {
    const [a, b] = start(seedOf([alt('v0', 'PETR', 0, { type: 'character' }), alt('v1', 'Ahoj.', 1, { type: 'dialogue' })]), ca, cb);
    const p = read(a);
    change(b, take('v0'));
    send(b, a);
    take('v1')(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('switched over an alternate of another type: no record'), [`${blk(r).type} ${blk(r).text}`, recs(r)], ['dialogue Ahoj.', []]);
  }
  {
    // The one that won is moved at once, both changes come before one read.
    const [a, b] = start(seedOf(abc()), ca, cb);
    const ups: Uint8Array[] = [];
    a.e.doc.on('update', (u: Uint8Array) => ups.push(u));
    change(a, take('v0'));
    change(a, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(b, take('v0'));
    for (const u of ups) Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
    settle(a, b);
    const r = read(a);
    eq(n('the same one, moved by one of them at once'), [blk(r).text, alts(r).sort(), [...a.e.doc.getMap('alt').values()].filter((v) => String(v).includes(V[0])).length, recs(r), a.said, b.said], [V[0], [O, V[1]].sort(), 0, [], [], []]);
  }
  {
    // Taken there and back by the other one: the version shown is there, only its shared text is another one.
    const [a, b] = start(seedOf(abc()), ca, cb);
    const p = read(a);
    change(b, take('v0'));
    change(b, takeText(O));
    send(b, a);
    type(`${O} Dvě.`)(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('taken there and back: the word is in the script'), [blk(r).text, alts(r).sort(), recs(r), a.said], [`${O} Dvě.`, [V[0], V[1]].sort(), [], []]);
  }
  {
    // Both took the same one, words in it already.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(a, take('v0'));
    change(a, type(`${V[0]} Dvě.`));
    const p = read(a);
    change(b, take('v0'));
    send(b, a);
    type(`${V[0]} Dvě. Tři.`)(p);
    push(a, p);
    settle(a, b);
    const r = read(b);
    eq(n('the same one taken by both, typed on: all in the script'), [blk(r).text, alts(r).sort(), recs(r), a.said], [`${V[0]} Dvě. Tři.`, [O, V[1]].sort(), [], []]);
  }
  for (const how of ['moved', 'joined up']) {
    // The other one was offline then; who switched is not back since.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => {
      if (how === 'moved') p.blocks.unshift(...p.blocks.splice(2, 1));
      else {
        blk(p, 'a1').text += O;
        p.blocks.splice(2, 1);
      }
    });
    change(a, take('v0'));
    send(a, b);
    const p = read(b);
    eq(n(`${how} before the switch came, the one who switched is away: its version is there`), [alts(p).includes(V[0]), alts(p).length], [true, 3]);
    settle(a, b);
    const r = read(b);
    eq(n(`… and back`), [[...(how === 'moved' ? [blk(r).text] : []), ...alts(r)].sort(), recs(r), all(a) === all(b)], [[O, V[0], V[1]].sort(), [], true]);
  }
  for (const who of ['the one who moved it', 'the one who switched']) {
    // The version put away is still in the script where the paragraph was moved to: thrown away there it is no lost text.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    const drop = (p: Project) => (p.alts = p.alts!.filter((x) => x.text !== O));
    if (who === 'the one who switched') change(a, drop);
    send(a, b);
    if (who === 'the one who moved it') change(b, drop);
    settle(a, b);
    const r = read(b);
    eq(n(`moved, the version put away thrown away by ${who}`), [blk(r).text, alts(r).sort(), recs(r), all(a) === all(b)], [V[0], (who === 'the one who switched' ? [V[1]] : [O, V[1]]).sort(), [], true]);
  }
  for (const who of ['the one who moved it', 'the one who switched']) {
    // … written anew there.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    const edit = (p: Project) => void (p.alts!.find((x) => x.text === O)!.text = 'Něco jiného.');
    if (who === 'the one who switched') change(a, edit);
    send(a, b);
    if (who === 'the one who moved it') change(b, edit);
    settle(a, b);
    const r = read(b);
    eq(n(`moved, the version put away written anew by ${who}`), [blk(r).text, alts(r).sort(), all(a) === all(b)], [V[0], [...(who === 'the one who switched' ? [] : [O]), 'Něco jiného.', V[1]].sort(), true]);
  }
  {
    // Put away by both, hidden while in the script here; switched on and thrown away, the move heard of only then.
    const [a, b, d] = start(seedOf(abc()), ca * 2, cb * 2, 6);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    change(d, take('v0'));
    settle(a, d);
    change(d, takeText(O));
    const p = read(d);
    takeText(V[1])(p);
    push(d, p);
    p.alts = p.alts!.filter((x) => x.text !== O);
    push(d, p);
    send(b, d);
    const r = read(d);
    eq(n('thrown away by the one who switched, one of the same hidden: gone'), [blk(r).text, alts(r).includes(O)], [V[1], false]);
  }
  for (const c of [3, 0.5]) {
    // … carried over by a third one, offline until then: it has never read the version put away.
    for (const how of ['thrown away', 'written anew']) {
      const [a, b, d] = start(seedOf(abc()), ca * 2, cb * 2, c * 2);
      change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
      change(a, take('v0'));
      send(a, b);
      send(a, d);
      change(b, (p) => {
        if (how === 'written anew') p.alts!.find((x) => x.text === O)!.text = 'Něco jiného.';
        else p.alts = p.alts!.filter((x) => x.text !== O);
      });
      send(b, d);
      read(d);
      settle(d, b);
      settle(a, b, d);
      const r = read(b);
      eq(n(`moved, carried over by a third one, ${c}, the version put away ${how} there`), [blk(r).text, alts(r).filter((t) => t === O).length, all(a) === all(b) && all(b) === all(d)], [V[0], 1, true]);
    }
  }
  for (const c of [3, 0.5]) {
    // … put away by two at once (one of the two is not shown), or by one who switched there, back and on.
    const [a, b, d] = start(seedOf(abc()), ca * 2, cb * 2, c * 2);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    change(d, take('v0'));
    settle(a, d);
    send(a, b);
    send(d, b);
    read(b);
    change(b, (p) => (p.alts = p.alts!.filter((x) => x.text !== O)));
    settle(a, b, d);
    const r = read(b);
    eq(n(`moved, the version two put away thrown away there, ${c}`), [[blk(r).text, ...alts(r)].sort(), all(a) === all(b)], [[O, V[0], V[1]].sort(), true]);
  }
  {
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    for (const f of [take('v0'), takeText(O), takeText(V[1])]) change(a, f);
    send(a, b);
    change(b, (p) => (p.alts = p.alts!.filter((x) => x.text !== O)));
    settle(a, b);
    const r = read(b);
    eq(n('moved, there, back and on, the version put away thrown away there'), [[blk(r).text, ...alts(r)].sort(), all(a) === all(b)], [[O, V[0], V[1]].sort(), true]);
  }
  for (const thrown of [false, true]) {
    // Deleted before the switch came, its version thrown away there or not: who switched is told only of one that is there.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.splice(2, 1));
    change(a, take('v0'));
    send(a, b);
    read(b);
    if (thrown) change(b, (p) => (p.alts = p.alts!.filter((x) => x.text !== V[0])));
    settle(a, b);
    eq(n(`deleted before the switch came, its version ${thrown ? 'thrown away' : 'left'} there`), [alts(read(a)).includes(V[0]), a.said.length > 0], [!thrown, !thrown]);
  }
  for (const again of [false, true]) {
    // Taken in where it was moved to as well, then away from it and thrown away – without reading in between.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(b, take('v0'));
    if (again) change(b, (p) => p.blocks.push(...p.blocks.splice(p.blocks.findIndex((x) => x.id === 'a2'), 1)));
    change(a, take('v0'));
    send(a, b);
    const p = read(b);
    eq(n('taken in there as well: no alternate of it'), [...b.e.doc.getMap<string>('alt').values()].filter((x) => x.includes(V[0])).length, 0);
    take('v1')(p);
    push(b, p);
    p.alts = p.alts!.filter((x) => x.text !== V[0]);
    push(b, p);
    settle(a, b);
    eq(n('… thrown away there since: it never comes again'), [alts(read(b)).includes(V[0]), all(a) === all(b)], [false, true]);
  }
  for (const seen of [false, true]) {
    // Both heard of at once by a third one: moved, taken in there and moved once more – and the switch before the move.
    const [a, b, c] = start(seedOf(abc()), ca, cb, 3);
    change(a, take('v0'));
    const end = (p: Project) => p.blocks.push(...p.blocks.splice(p.blocks.findIndex((x) => x.id === 'a2'), 1));
    for (const f of [(p: Project) => p.blocks.unshift(...p.blocks.splice(2, 1)), take('v0'), end]) change(b, f);
    send(a, c);
    if (seen) read(c);
    send(b, c);
    const p = read(c);
    eq(n('in the script after all: no alternate of it'), [blk(p).text, alts(p).filter((t) => t === V[0]).length], [V[0], 0]);
  }
  {
    // … with a word written into it since, the one who switched back later.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.splice(2, 1));
    change(a, take('v0'));
    send(a, b);
    read(b);
    change(a, type(`${V[0]} Dvě.`));
    settle(a, b);
    const r = read(b);
    eq(n('deleted before the switch came, a word written since'), [alts(r).filter((t) => t.startsWith(V[0])).length, count(r, 'Dvě.'), all(a) === all(b)], [1, 1, true]);
  }
  {
    // Taken in again where it was moved to, moved once more at the same time, the one who switched away again.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    send(a, b);
    read(b);
    send(b, a);
    read(a);
    eq(n('the version given back is no more needed'), [blk(read(a)).text, [...a.e.doc.getMap<string>('alt').values()].filter((x) => x.includes(V[0])).length], [V[0], 0]);
    change(b, (p) => p.blocks.push(...p.blocks.splice(p.blocks.findIndex((x) => x.id === 'a2'), 1)));
    send(a, b);
    const r = read(b);
    eq(n('… moved again at once: the version is there'), [blk(r).text, ...alts(r)].filter((t) => t === V[0]).length, 1);
    settle(a, b);
    const e = read(b);
    eq(n('… and all of them'), [[blk(e).text, ...alts(e)].sort(), recs(e), all(a) === all(b)], [[O, V[0], V[1]].sort(), [], true]);
  }
  {
    // A name taken in where the paragraph was moved to, another version taken in there by the other one at once.
    const [a, b] = start(seedOf([alt('v0', V[0], 0, { type: 'character' }), alt('v1', V[1], 1)]), ca, cb);
    change(b, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a, take('v0'));
    send(b, a);
    read(a);
    change(b, take('v1'));
    settle(a, b);
    const r = read(b);
    eq(n('a name taken in after a move, another version there at once: each with its type'), [blk(r).type, [blk(r).text, ...alts(r)].sort()], [blk(r).text === V[0] ? 'character' : 'action', [O, V[0], V[1]].sort()]);
  }
  {
    // Moved by one who sleeps then; the other one's switch is there, switched on and the version discarded.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(a, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(b, take('v0'));
    send(a, b);
    read(b);
    change(b, take('v1'));
    change(b, (p) => (p.alts = p.alts!.filter((x) => x.text !== V[0])));
    settle(b, a);
    const r = read(a);
    eq(n('discarded after the switch came to the moved paragraph: gone'), [blk(r).text, alts(r), all(a) === all(b)], [V[1], [O], true]);
  }
  {
    // A broken alternate of a faulty client: left out, the project is read.
    const [a, b] = start(seedOf(abc()), ca, cb);
    change(a, take('v0'));
    const m = a.e.doc.getMap<string>('alt');
    const [id, raw] = [...m.entries()].find(([, v]) => v.includes(O))!;
    m.set(id, JSON.stringify({ ...JSON.parse(raw), text: { toString: null } }));
    settle(a, b);
    eq(n('a broken alternate: read without it'), [blk(read(b)).text, alts(read(b))], [V[0], [V[1]]]);
  }
  {
    // The same version from two branches: both, each with its name – also on a device that only reads.
    const list = [alt('v0', V[0], 0, { src: { k: 'branch', l: 'Jedna' } } as Partial<Alt>), alt('v1', V[0], 1, { src: { k: 'branch', l: 'Dvě' } } as Partial<Alt>)];
    const [a, b] = start(seedOf(list), ca, cb);
    const reader = new SyncEngine();
    Y.applyUpdate(reader.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
    eq(n('one version from two branches: both'), [alts(read(b)).length, altsFor(reader.read(blank()), 'a2').length], [2, 2]);
    // … also when its paragraph was switched by both.
    const [e, f] = start(seedOf([alt('s', V[1], 0), alt('v2', V[2], 1), ...list.map((x) => ({ ...x, o: 5 }))]), ca, cb);
    change(e, take('s'));
    change(f, take('s'));
    settle(e, f);
    eq(n('… its paragraph switched by both'), alts(read(f)).sort(), [O, V[0], V[0], V[2]].sort());
    const [c, d] = start(seedOf(abc()), ca, cb);
    change(c, take('v0'));
    change(d, take('v0'));
    settle(c, d);
    const only = new SyncEngine();
    Y.applyUpdate(only.doc, Y.encodeStateAsUpdate(c.e.doc), REMOTE_ORIGIN);
    eq(n('put away by both: once on a device that only reads too'), alts(only.read(blank())).sort(), [O, V[1]].sort());
  }
}

// Two switched, a third one moved or wrote.
for (const cs of [[1, 2, 3], [3, 2, 1], [2, 3, 1], [1, 3, 2]]) {
  for (const same of [true, false]) {
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      for (const each of [false, true]) {
        const n = (s: string) => `~clients ${cs}, ${order.join('')}${each ? ', read in between' : ''}, ${same ? 'the same' : 'different'}: ${s}`;
        const three = (f: (p: Project) => void) => {
          const list = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
          change(list[0], take('v0'));
          change(list[1], take(same ? 'v0' : 'v1'));
          change(list[2], f);
          meet(list, order, each);
          const p = read(list[0]);
          eq(n('the same document'), list.every((d) => all(d) === all(list[0])), true);
          return p;
        };
        const m = three((p) => p.blocks.push(...p.blocks.splice(2, 1)));
        eq(n('moved by a third one'), [[blk(m).text, ...alts(m)].sort(), m.blocks.at(-1)?.id, m.blocks.length, recs(m)], [[O, V[0], V[1]].sort(), 'a2', 4, []]);
        const w = three(type('Jde pomalu k oknu.'));
        eq(n('written into by a third one'), [same ? blk(w).text : V[0], [blk(w).text, ...alts(w)].sort(), recs(w)], [V[0], ['Jde pomalu k oknu.', V[0], V[1]].sort(), []]);
        const sv = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        change(sv[1], (p) => void p.alts!.push(alt('s', O, 5)));
        change(sv[1], take('v0'));
        change(sv[0], take(same ? 'v0' : 'v1'));
        change(sv[2], type('Jde pomalu k oknu.'));
        meet(sv, order, each);
        const svp = read(sv[2]);
        eq(n('saved and switched by one, written into by a third one: all there'), [[blk(svp).text, ...alts(svp)].sort(), recs(svp)], [[O, V[0], V[1], 'Jde pomalu k oknu.'].sort(), []]);
        // Taken in by two who are away then, the paragraph moved, joined up or deleted by the third one.
        for (const how of ['moved', 'joined up', 'deleted']) {
          const [a, d, b] = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
          change(a, take('v0'));
          change(d, take(same ? 'v0' : 'v1'));
          change(b, (p) => {
            const [x] = p.blocks.splice(2, 1);
            if (how === 'moved') p.blocks.unshift(x);
            if (how === 'joined up') blk(p, 'a1').text += x.text;
          });
          const ups = [a, d].map((x) => Y.encodeStateAsUpdate(x.e.doc));
          for (const u of order[0] === 0 ? ups : [...ups].reverse()) {
            Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
            if (each) read(b);
          }
          const p = read(b);
          eq(n(`taken in by two, ${how} by a third one, both away: every version once`), [V[0], V[1]].map((v) => alts(p).filter((t) => t === v).length), [1, 1]);
          settle(a, d, b);
          const q = read(b);
          const shown = [...(how === 'moved' ? [blk(q).text] : []), ...alts(q)];
          eq(n(`… ${how}, and back`), [V[0], V[1]].map((v) => shown.filter((t) => t === v).length), [1, 1]);
        }
        // … thrown away then by the one who has it back: it does not come again with the other two.
        const td = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        for (const d of td.slice(0, 2)) change(d, take('v0'));
        change(td[2], (p) => p.blocks.splice(2, 1));
        for (const i of order) if (i !== 2) {
          send(td[i], td[2]);
          if (each) read(td[2]);
        }
        change(td[2], (p) => (p.alts = p.alts!.filter((x) => x.text !== V[0])));
        settle(...td);
        eq(n('taken in by two, deleted by a third one, thrown away there: gone'), [...td[0].e.doc.getMap<string>('alt').values()].filter((x) => x.includes(V[0])).length, 0);
        // The version saved after it was taken back, a third one's words into the first.
        const kept = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        change(kept[0], take('v0'));
        for (const f of [take('v0'), takeText(O), (p: Project) => void p.alts!.push(alt('s', O, 5)), take('v1')]) change(kept[1], f);
        change(kept[2], type('Jde pomalu k oknu.'));
        meet(kept, order, each);
        const kp = read(kept[2]);
        const ks = [blk(kp).text, ...alts(kp)];
        eq(n('taken back, saved and switched on, written into by a third one: all there'), [O, V[0], V[1], 'Jde pomalu k oknu.'].filter((t) => !ks.includes(t)), []);
        // Moved and written into by the third one: the version before is there once, with the word – read anew too.
        const mw = three((p) => {
          blk(p).text = 'Jde pomalu k oknu.';
          p.blocks.unshift(...p.blocks.splice(2, 1));
        });
        eq(n('moved and written into by a third one'), [[blk(mw).text, ...alts(mw)].sort(), recs(mw)], [['Jde pomalu k oknu.', V[0], V[1]].sort(), []]);
        // Put away by both, taken back by one, the third one's words come only now: they are in the script.
        const back = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        change(back[0], take('v0'));
        change(back[1], take('v0'));
        settle(back[0], back[1]);
        change(back[same ? 0 : 1], takeText(O));
        change(back[2], type('Jde pomalu k oknu.'));
        meet(back, order, each);
        const bp = read(back[2]);
        // (Heard of the one who had not taken it back first: the words went into the alternate, at the same time as that was taken.)
        const late = each && order.find((i) => i < 2) !== (same ? 0 : 1);
        eq(n('put away by both and taken back, written into by a third one'), [blk(bp).text, alts(bp).sort(), recs(bp)], [late ? O : 'Jde pomalu k oknu.', [V[0], V[1], ...(late ? ['Jde pomalu k oknu.'] : [])].sort(), []]);
        // Taken back, written into and put away once more: both words are at that version.
        const once = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        for (const f of [take('v0'), takeText(O), type('Jde k oknu rychle.'), takeText(V[0])]) change(once[0], f);
        change(once[2], type('Jde pomalu k oknu.'));
        meet(once, order, each);
        const op = read(once[2]);
        eq(n('put away again with another word, written into the first by a third one'), [blk(op).text, alts(op).sort(), recs(op)], [V[0], ['Jde pomalu k oknu rychle.', V[1]].sort(), []]);
        // The alternate put away was written anew, the same words saved by hand: that one stays as it is.
        const hand = start(seedOf([alt('v0', V[0], 0), alt('v1', V[1], 1)]), ...cs);
        change(hand[0], take('v0'));
        change(hand[0], (p) => {
          p.alts!.find((a) => a.text === O)!.text = 'Něco jiného.';
          p.alts!.push(alt('ruka', O, 7));
        });
        change(hand[2], type('Jde pomalu k oknu.'));
        meet(hand, order, each);
        // (An alternate could still come: told a while later.)
        const clock = Date.now;
        Date.now = () => clock() + 120_000;
        settle(...hand);
        Date.now = clock;
        const hp = read(hand[2]);
        eq(n('saved by hand after the switch: never written into'), [hp.alts!.find((a) => a.id === 'ruka')?.text, count(hp, 'pomalu') > 0], [O, true]);
        const j = three((p) => {
          blk(p, 'a1').text += O;
          p.blocks.splice(2, 1);
        });
        eq(n('joined up by a third one'), [blk(j, 'a1').text, alts(j).sort(), recs(j)], [`Petr vstane z postele.${O}`, [O, V[0], V[1]].sort(), []]);
        const t = three(same ? take('v1') : take('v0'));
        eq(n('a third one switched too'), [[blk(t).text, ...alts(t)].sort(), recs(t)], [[O, V[0], V[1]].sort(), []]);
      }
    }
  }
}

// Random: switches there and back on two and three devices, updates in any order, one at a time or together.
let seed = 0;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return Math.floor((seed / 0x7fffffff) * n) % n;
};
const versions = [O, ...V];
/** Ids in an order of their own, the same in every run (which of two is shown goes by them). */
let made = 0;
const nextId = () => `x${((++made * 7919) % 46_656).toString(36).padStart(3, '0')}${made}`;
/** The failed ones: what each device showed after each step and while they met – the shortest are told. */
const lost: { kind: string; steps: number; trace: string[] }[] = [];
/** What was done in the steps, by the kind of a run: a random test that tries only a few things says nothing (#715). */
const kinds: Record<string, ReturnType<typeof tally>> = {};
/** How many runs ended with something in „Konflikty sloučení“. */
const told: Record<string, number> = {};
const random = (s: number, devices: number, words: boolean, moves = false) => {
  seed = s * 7919 + devices;
  made = s;
  const list = start(seedOf(V.map((t, i) => alt(`v${i}`, t, i))), ...[[1, 2, 3], [3, 1, 2], [2, 3, 1]][s % 3].slice(0, devices));
  const log: string[] = [];
  const trace: string[] = [];
  const failed = fails;
  const now = (d: Dev, what: string) => {
    const m = d.e.blocks.toArray().find((x) => (x as Y.Map<unknown>).get('id') === 'a2') as Y.Map<unknown>;
    const pd = [...d.e.doc.getMap('pd').entries()].map(([k, v]) => {
      const x = JSON.parse(v as string) as Record<string, any>;
      return `${k} ${x.s ? `o=${x.o} y=${x.s.y} p=${x.s.p} n=${JSON.stringify(x.n)} r=${JSON.stringify(x.r)} k=${JSON.stringify(x.k)}` : String(v).slice(0, 200)}`;
    });
    trace.push(`${what} | ${String(m?.get('text'))} | ${[...d.e.doc.getMap('alt').entries()].map(([k, v]) => `${k}:${(JSON.parse(v as string) as Alt).text}`).join(' ; ')}`, `      pd ${pd.join('\n         ')}`, `      kept ${[...d.rows.values()].filter((x) => x.id.startsWith('s')).map((x) => JSON.stringify(x).slice(0, 700)).join('\n         ')}`);
  };
  const typed: string[] = [];
  const steps = 3 + rnd(12);
  for (let step = 0; step < steps; step++) {
    const i = rnd(devices);
    const d = list[i];
    const of = moves ? 9 : words ? 8 : 6;
    const what = (kinds[`${devices} ${words} ${moves}`] ??= tally(of)).add(rnd(of));
    if (what < 2) {
      const j = (i + 1 + rnd(devices - 1)) % devices;
      send(list[j], d);
      const seen = rnd(2) === 0;
      if (seen) read(d);
      log.push(`${j}>${i}${seen ? ' read' : ''}`);
    } else if (what < 4) {
      const dir = rnd(2) ? 1 : -1;
      change(d, (p) => write(p, cycleAlt(p, marked(p), dir, 1000 + made, nextId())));
      log.push(`${i} cycle ${dir}`);
    } else if (what < 6) {
      const t = rnd(9);
      change(d, (p) => p.alts?.length && write(p, promoteAlt(p, marked(p), altsFor(p, 'a2')[t % altsFor(p, 'a2').length].id, 1000 + made, nextId())));
      log.push(`${i} promote ${t}`);
    } else if (what === 8) {
      const by = rnd(2) ? 1 : -1;
      change(d, (p) => {
        const at = p.blocks.findIndex((b) => b.id === 'a2');
        const to = by > 0 ? p.blocks.length - 1 : 0;
        p.blocks.splice(to, 0, ...p.blocks.splice(at, 1));
      });
      log.push(`${i} moves ${by}`);
    } else {
      const word = `slovo${typed.length}`;
      typed.push(word);
      const front = rnd(2) === 0;
      change(d, (p) => type(front ? `${word} ${blk(p).text}` : `${blk(p).text} ${word}`)(p));
      log.push(`${i} writes ${word}`);
    }
    now(d, `${i}: ${log.at(-1)}`);
  }
  for (let round = 0; round < 2; round++) {
    for (const x of list) for (const y of list) if (x !== y) send(x, y);
    for (const d of list) {
      read(d);
      now(d, `meet ${round} ${list.indexOf(d)}`);
    }
  }
  settle(...list);
  // (What waits for the others' word is told a while later.)
  const real = Date.now;
  Date.now = () => real() + 120_000;
  settle(...list);
  Date.now = real;
  const p = read(list[0]);
  const n = `~random ${devices} devices, seed ${s}${words ? ', written into' : ''}${moves ? ' and moved' : ''} (${log.join(', ')})`;
  eq(`${n}: the same document`, list.every((d) => all(d) === all(list[0])), true);
  const clean = (t: string) => t.replace(/slovo\d+/g, '').replace(/\s+/g, ' ').trim();
  eq(`${n}: no alternate twice`, alts(p).filter((t, i, l) => l.indexOf(t) !== i), []);
  // Never two versions in one text.
  const joined = [blk(p).text, ...alts(p)].filter((t) => !versions.includes(clean(t)));
  eq(`${n}: no two texts joined`, joined, []);
  if (!words) eq(`${n}: every version once, no record`, [[blk(p).text, ...alts(p)].sort(), recs(p)], [[...versions].sort(), []]);
  else eq(`${n}: every version and every word is there`, [versions.filter((v) => ![blk(p).text, ...alts(p), ...recs(p).map((r) => r[4] ?? '')].some((t) => clean(t) === v)), typed.filter((w) => !new RegExp(`${w}(?!\\d)`).test(JSON.stringify([p.blocks, p.alts, recs(p)])))], [[], []]);
  if (recs(p).length) told[`${devices} ${words} ${moves}`] = (told[`${devices} ${words} ${moves}`] ?? 0) + 1;
  eq(`${n}: nothing waits`, list.map((d) => [...d.rows.values()].filter((x) => x.id.startsWith('s') && !(x.v as { told?: unknown }).told).length), list.map(() => 0));
  if (fails > failed) lost.push({ kind: `${devices} ${words} ${moves}`, steps, trace: [n, ...trace] });
};
for (const devices of [2, 3]) {
  const before = fails;
  for (let s = 1; s <= 300; s++) random(s, devices, false);
  for (let s = 1; s <= 500; s++) random(s, devices, true);
  for (let s = 1; s <= 300; s++) random(s, devices, true, true);
  console.log(`${fails === before ? 'OK  ' : 'FAIL'} random switches of ${devices} devices: 1100 runs`);
}

for (const kind of new Set(lost.map((x) => x.kind))) {
  for (const x of lost.filter((x) => x.kind === kind).sort((a, b) => a.steps - b.steps).slice(0, 4)) console.log(`FAIL how it went: ${x.trace.join('\n     ')}`);
}
// (Words that could not be put where they belong are told – seldom; moved by two at once the other copy's text always is, D-200.)
for (const [kind, n] of Object.entries(told)) eq(`random runs with a record, ${kind}: few`, n <= (kind.endsWith('true true') ? 60 : 30) ? 'few' : n, 'few');
for (const [kind, t] of Object.entries(kinds)) eq(`random runs, ${kind}: every kind of a step was tried`, t.even(), true);
console.log(`${checks} checks`);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
