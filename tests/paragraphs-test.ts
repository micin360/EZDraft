// A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200):
// the edit is merged where the paragraph went; a deleted one stays deleted and its text is in the conflict list –
// either device's client id higher, either side's update first, also after a restart.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { groupMarks, type Span } from '../src/textmarks';
import { cycleAlt, saveAsAlt } from '../src/alts';
import { omitScene } from '../src/stash';
import { deleteConflicts, placeLabel, resolveConflict } from '../src/conflicts';
import { cpuMs } from './cputime';
import { newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const base = (): Project =>
  newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr vstane z postele.' },
    { id: 'a2', type: 'action', text: 'Jde k oknu.' },
    { id: 'a3', type: 'action', text: 'Venku prší.' },
    { id: 's2', type: 'scene', text: 'EXT. ULICE - NOC' },
    { id: 'b1', type: 'action', text: 'Nikdo nikde.' },
  ]);
interface Dev {
  e: SyncEngine;
  out: Uint8Array[];
  rows: Map<string, AncestorRow>;
  anc: ReturnType<typeof watchOverwrites>['ancestors'];
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev & { load(): void } => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const h = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  const out: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && out.push(u)));
  return { e, rows, out, anc: h.ancestors, load: () => h.ancestors.load([...rows.values()]) };
};
const send = (from: SyncEngine, to: SyncEngine) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), REMOTE_ORIGIN);
const pair = (ca: number, cb: number) => {
  const [a, b] = [dev(ca), dev(cb)];
  a.e.seed(base());
  a.e.pushData(base());
  send(a.e, b.e);
  a.e.read(base());
  b.e.read(base());
  return { a, b };
};
const push = (e: SyncEngine, p: Project) => {
  e.pushBlocks(p.blocks, undefined, () => p.alts);
  e.pushData(p);
};
const change = (e: SyncEngine, f: (p: Project) => void) => {
  const p = clone(e.read(base()));
  f(p);
  push(e, p);
};
const blk = (p: Project, id: string) => p.blocks.find((b) => b.id === id)!;
const texts = (p: Project) => p.blocks.map((b) => b.text);
const recs = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kind, c.place?.item, c.place?.field, c.other]);
const stash = (p: Project, id: string) => {
  const x = blk(p, id);
  drop(p, id);
  p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
};
const drop = (p: Project, ...ids: string[]) => (p.blocks = p.blocks.filter((b) => !ids.includes(b.id)));

/** Where in the project `word` is. */
const places = (p: Project, word: string): string[] => [
  ...p.blocks.filter((b) => b.text.includes(word)).map((b) => `script ${b.id}`),
  ...p.blocks.filter((b) => b.synopsis?.includes(word)).map((b) => `synopsis ${b.id}`),
  ...(p.stash?.paras ?? []).filter((x) => x.text.includes(word)).map((x) => `stash ${x.id}`),
  ...(p.stash?.items ?? []).filter((x) => x.heading?.includes(word)).map((x) => `heading ${x.omit}`),
  ...(p.alts ?? []).filter((x) => x.text.includes(word)).map((x) => `alternate ${x.b}`),
  ...(p.mergeConflicts ?? []).filter((c) => c.state === 'open' && String(c.other).includes(word)).map((c) => `${c.kind} ${c.place?.col} ${c.place?.item} ${c.place?.field}`),
];

for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  for (const first of ['a', 'b'] as const) {
    for (const restarted of [false, true]) {
      const run = (name: string, edit: (p: Project) => void, away: (p: Project) => void, check: (p: Project, n: string) => void) => {
        const { a, b } = pair(ca, cb);
        let w: Dev = b;
        change(b.e, edit); // offline
        if (restarted) {
          const n = dev(cb + 10, b.rows);
          n.load();
          Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
          n.e.read(base());
          w = n;
        }
        change(a.e, away);
        const [x, y] = first === 'a' ? [a.e, w.e] : [w.e, a.e];
        // (Each device's update as it was made before it got the other's.)
        const [ux, uy] = [Y.encodeStateAsUpdate(x.doc), Y.encodeStateAsUpdate(y.doc)];
        Y.applyUpdate(y.doc, ux, REMOTE_ORIGIN);
        Y.applyUpdate(x.doc, uy, REMOTE_ORIGIN);
        for (let i = 0; i < 4; i++) {
          a.e.read(base());
          w.e.read(base());
          send(a.e, w.e);
          send(w.e, a.e);
        }
        const [pa, pb] = [a.e.read(base()), w.e.read(base())];
        const n = `clients ${ca}/${cb}, ${first} first${restarted ? ', restarted' : ''}: ${name}`;
        eq(`${n} – the same on both`, [texts(pa), recs(pa)], [texts(pb), recs(pb)]);
        check(pa, n);
      };
      run('edited × deleted', (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => drop(p, 'a2'), (p, n) => {
        eq(`${n} – stays deleted, the text in the list`, [p.blocks.some((x) => x.id === 'a2'), recs(p)], [false, [['deleted', 'a2', 'text', 'Jde pomalu k oknu.']]]);
        eq(`${n} – named by its scene`, placeLabel(p, p.mergeConflicts![0]), 'Akce ve scéně „INT. BYT - DEN“ · text');
      });
      run('edited × its scene deleted', (p) => (blk(p, 'b1').text = 'Nikdo nikde, jen pes.'), (p) => drop(p, 's2', 'b1'), (p, n) =>
        eq(n, recs(p), [['deleted', 'b1', 'text', 'Nikdo nikde, jen pes.']]));
      run('edited × moved down', (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]), (p, n) =>
        eq(n, [p.blocks.map((x) => x.id), blk(p, 'a1').text, recs(p)], [['s1', 'a2', 'a3', 'a1', 's2', 'b1'], 'Petr rychle vstane z postele.', []]));
      run('the one passed by edited × moved down', (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]), (p, n) =>
        eq(n, [p.blocks.map((x) => x.id), blk(p, 'a2').text, recs(p)], [['s1', 'a2', 'a3', 'a1', 's2', 'b1'], 'Jde pomalu k oknu.', []]));
      run('words taken away × moved', (p) => (blk(p, 'a2').text = 'Jde.'), (p) => p.blocks.unshift(...p.blocks.splice(2, 1)), (p, n) => eq(n, [blk(p, 'a2').text, recs(p)], ['Jde.', []]));
      run('edited × moved and edited elsewhere in it', (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (p) => {
        blk(p, 'a1').text = 'Petr vstane z postele a jde.';
        p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]);
      }, (p, n) => eq(n, [blk(p, 'a1').text, recs(p)], ['Petr rychle vstane z postele a jde.', []]));
      run('type and synopsis × moved', (p) => {
        blk(p, 'a1').type = 'note';
        blk(p, 's1').synopsis = 'Ráno';
      }, (p) => p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1]), (p, n) => eq(n, [blk(p, 'a1').type, blk(p, 's1').synopsis, recs(p)], ['note', 'Ráno', []]));
      // #624: the plot line / the dual mark of a line joined to another one or deleted there.
      const s2Joined = (p: Project) => ((blk(p, 'a3').text += blk(p, 's2').text), drop(p, 's2'));
      run('a plot line × the heading joined to the line before', (p) => (blk(p, 's2').color = 'a'), s2Joined, (p, n) =>
        eq(n, [blk(p, 'a3').text, blk(p, 'a3').color ?? '', recs(p), placeLabel(p, p.mergeConflicts![0])], ['Venku prší.EXT. ULICE - NOC', '', [['deleted', 's2', 'color', 'a']], 'Hlavička scény „EXT. ULICE - NOC“ · dějová linka']));
      run('a plot line and an edit × joined', (p) => ((blk(p, 's2').color = 'a'), (blk(p, 's2').text = 'EXT. ULICE - RÁNO')), s2Joined, (p, n) =>
        eq(n, [blk(p, 'a3').text, recs(p)], ['Venku prší.EXT. ULICE - RÁNO', [['deleted', 's2', 'color', 'a']]]));
      run('a plot line × deleted', (p) => (blk(p, 's2').color = 'a'), (p) => drop(p, 's2'), (p, n) => eq(n, recs(p), [['deleted', 's2', 'color', 'a']]));
      run('a dual mark × the cue joined', (p) => Object.assign(blk(p, 'a2'), { type: 'character', dual: 1 }), (p) => ((blk(p, 'a1').text += blk(p, 'a2').text), drop(p, 'a2')), (p, n) =>
        eq(n, [recs(p), placeLabel(p, p.mergeConflicts![0])], [[['deleted', 'a2', 'dual', 'ano']], 'Postava „Jde k oknu.“ ve scéně „INT. BYT - DEN“ · dvojitý dialog']));
      run('a plot line × moved: it goes along, no record', (p) => (blk(p, 's2').color = 'a'), (p) => void p.blocks.unshift(...p.blocks.splice(4, 2)), (p, n) => eq(n, [blk(p, 's2').color, recs(p)], ['a', []]));
      run('synopsis × the scene deleted', (p) => (blk(p, 's2').synopsis = 'Večer'), (p) => drop(p, 's2', 'b1'), (p, n) => eq(n, recs(p), [['deleted', 's2', 'synopsis', 'Večer']]));
      run('edited × put into the stash', (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => {
        const x = blk(p, 'a2');
        drop(p, 'a2');
        p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
      }, (p, n) => eq(n, [p.stash?.paras.map((x) => x.text), recs(p)], [['Jde pomalu k oknu.'], []]));
      run('edited × joined to the one before', (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => {
        blk(p, 'a1').text += ' Jde k oknu.';
        drop(p, 'a2');
      }, (p, n) => eq(n, [blk(p, 'a1').text, recs(p)], ['Petr vstane z postele. Jde pomalu k oknu.', []]));
      run('edited × split', (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (p) => {
        blk(p, 'a1').text = 'Petr vstane';
        p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: 'z postele.' });
      }, (p, n) => eq(n, [blk(p, 'a1').text, blk(p, 'n1').text, recs(p)], ['Petr rychle vstane', 'z postele.', []]));
      run('nothing edited × deleted', () => undefined, (p) => drop(p, 'a2'), (p, n) => eq(n, [texts(p).length, recs(p)], [5, []]));
    }
  }
  // The edit arrived and was read before the deletion: a knowing deletion, no record.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    send(b.e, a.e);
    change(a.e, (p) => drop(p, 'a2'));
    send(a.e, b.e);
    eq(`clients ${ca}/${cb}: deleted after the edit was seen – no record`, recs(b.e.read(base())), []);
  }
  // Swapped for an alternate meanwhile: the edit belongs to the version put away.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => {
      saveAsAlt(p, blk(p, 'a2'));
      blk(p, 'a2').text = 'Usne.';
    });
    send(a.e, b.e);
    b.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Usne znovu.'));
    change(a.e, (p) => {
      const v = cycleAlt(p, blk(p, 'a2'), 1)!;
      blk(p, 'a2').text = v.text;
    });
    send(a.e, b.e);
    b.e.read(base());
    send(b.e, a.e);
    const p = a.e.read(base());
    eq(`clients ${ca}/${cb}: edited × swapped for an alternate`, [blk(p, 'a2').text, p.alts?.map((x) => x.text)], ['Jde k oknu.', ['Usne znovu.']]);
  }
  // Online, not read yet: writing into a paragraph deleted there …
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    change(a.e, (q) => drop(q, 'a2'));
    send(a.e, b.e);
    blk(p, 'a2').text = 'Jde pomalu k oknu.';
    push(b.e, p);
    eq(`clients ${ca}/${cb}: written over an unread deletion`, recs(b.e.read(base())), [['deleted', 'a2', 'text', 'Jde pomalu k oknu.']]);
  }
  // … and deleting one edited there.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a2').text = 'Jde pomalu k oknu.'));
    send(b.e, a.e);
    drop(p, 'a2');
    push(a.e, p);
    a.e.read(base());
    send(a.e, b.e);
    eq(`clients ${ca}/${cb}: deleted over an unread edit`, recs(b.e.read(base())), [['deleted', 'a2', 'text', 'Jde pomalu k oknu.']]);
  }
}

const converge = (...es: SyncEngine[]) => {
  for (let i = 0; i < 6; i++) {
    for (const x of es) for (const y of es) if (x !== y) send(x, y);
    for (const e of es) e.read(base());
  }
};
/** As if `ms` had passed. */
const later = <T>(ms: number, f: () => T): T => {
  const now = Date.now;
  Date.now = () => now() + ms;
  try {
    return f();
  } finally {
    Date.now = now;
  }
};
const all = (e: SyncEngine) => JSON.stringify([e.blocks.toJSON(), ...['sblk', 'alt', 'conflicts', 'cgone', 'pd'].map((c) => Object.entries(e.doc.getMap(c).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1)))]);
const marksOf = (e: SyncEngine, id: string) => (e.read(base()).textMarks ?? []).filter((m) => m.blockId === id).map((m) => [m.kind, m.start, m.end]);
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  const down = (p: Project) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]); // a1 under a3
  // The stash is written after the script: read between the two, the record gives way to the edit in the stash.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    a.out.length = 0;
    change(a.e, (p) => stash(p, 'a2'));
    let told = 0;
    for (const u of a.out) {
      Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      told = Math.max(told, recs(b.e.read(base())).length);
    }
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('put into the stash, one update at a time'), [told, a.out.length > 1, p.stash?.paras.map((x) => x.text), recs(p)], [1, true, ['Jde pomalu k oknu.'], []]);
    eq(n('… the same document'), all(a.e) === all(b.e), true);
  }
  // Deleted, told, the deletion taken back: the edit is in the paragraph, the record goes.
  {
    const { a, b } = pair(ca, cb);
    const was = clone(a.e.read(base()));
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('deleted: told'), recs(a.e.read(base())).length, 1);
    push(a.e, { ...was, mergeConflicts: a.e.read(base()).mergeConflicts });
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('… and taken back: the edit is there, no record'), [blk(p, 'a2')?.text, recs(p)], ['Jde pomalu k oknu.', []]);
  }
  // Two writers, a third one moved the paragraph.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    change(c.e, (p) => (blk(p, 'a1').text = 'Petr vstane z postele a jde.'));
    change(a.e, down);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('two writers × moved'), [blk(p, 'a1').text, recs(p)], ['Petr rychle vstane z postele a jde.', []]);
    eq(n('… the same document'), [all(b.e) === all(a.e), all(c.e) === all(a.e)], [true, true]);
  }
  // Exactly what was written, where the texts themselves say nothing: the same words around, one letter, an emoji.
  for (const [what, from, to] of [
    ['the same words', 'ne ne ne ne', 'ne ne ano ne ne'],
    ['a short line', 'Ne.', 'Ano. Ne.'],
    ['an emoji', 'Haha 😀', 'Haha 😀😀 no'],
    ['all of it', 'Jde k oknu.', 'Zůstane sedět.'],
  ]) {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (blk(p, 'a1').text = from));
    converge(a.e, b.e);
    change(b.e, (p) => (blk(p, 'a1').text = to));
    change(a.e, down);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(`${what} × moved`), [blk(p, 'a1').text, recs(p), all(a.e) === all(b.e)], [to, [], true]);
  }
  // An edit the mover had seen (and undone) does not come back.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 'a1').text = 'Petr vstane z postele.'));
    change(a.e, down);
    converge(a.e, b.e);
    eq(n('a seen edit taken back, moved: stays taken back'), blk(b.e.read(base()), 'a1').text, 'Petr vstane z postele.');
  }
  // Formatting written there goes with it, the mover's stays.
  {
    const { a, b } = pair(ca, cb);
    const fmt = (e: SyncEngine, f: (p: Project) => void, id: string, spans: Span[]) => {
      const p = clone(e.read(base()));
      f(p);
      e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, x.id === id ? spans : []])));
      e.pushData(p);
    };
    fmt(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), 'a1', [{ s: 5, e: 11, k: 'bold' }]);
    change(a.e, down);
    converge(a.e, b.e);
    eq(n('bold text × moved'), [blk(a.e.read(base()), 'a1').text, marksOf(a.e, 'a1')], ['Petr rychle vstane z postele.', [['bold', 5, 11]]]);
  }
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    b.e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, x.id === 'a1' ? [{ s: 0, e: 4, k: 'italic' }] : []])));
    change(a.e, down);
    converge(a.e, b.e);
    eq(n('only formatted × moved'), [blk(a.e.read(base()), 'a1').text, marksOf(a.e, 'a1')], ['Petr vstane z postele.', [['italic', 0, 4]]]);
  }
  // Both moved it, one edited it too: the text is there or told.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => ((blk(p, 'a1').text = 'Petr rychle vstane z postele.'), down(p)));
    change(a.e, (p) => p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0]));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('both moved, one edited'), [p.blocks.filter((x) => x.id === 'a1').length, places(p, 'rychle'), all(a.e) === all(b.e)], [1, ['value blocks a1 text'], true]);
  }
  // Values beside the text.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => ((blk(p, 'a1').type = 'character'), (blk(p, 'a1').color = 'red'), (blk(p, 's1').synopsis = 'Ráno')));
    converge(a.e, b.e);
    change(b.e, (p) => ((blk(p, 'a1').dual = 1), delete blk(p, 'a1').color, (blk(p, 's1').synopsis = 'Večer')));
    change(a.e, (p) => ((blk(p, 's1').synopsis = 'Poledne'), p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1])));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('dual, colour and synopsis × moved'), [blk(p, 'a1').dual, blk(p, 'a1').color ?? '', ['Večer', 'Poledne'].every((v) => blk(p, 's1').synopsis === v || (p.mergeConflicts ?? []).some((c) => c.kept === v || c.other === v)), all(a.e) === all(b.e)], [1, '', true, true]);
  }
  // The other one had a first version of the synopsis; two more of the same writer, joined into one by the time it is read.
  for (const inOne of [false, true]) {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (blk(p, 's1').synopsis = 'Ve'));
    converge(a.e, b.e);
    change(b.e, (p) => (blk(p, 's1').synopsis = 'Zde'));
    a.out.length = 0;
    change(a.e, (p) => (blk(p, 's1').synopsis = 'Večer'));
    change(a.e, (p) => p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1]));
    if (inOne) send(a.e, b.e);
    else for (const u of a.out) Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
    b.e.read(base());
    converge(a.e, b.e);
    const p = a.e.read(base());
    const kept = [blk(p, 's1').synopsis, ...(p.mergeConflicts ?? []).flatMap((c) => [c.kept, c.other])];
    eq(n(`synopsis over an older version × changed and moved${inOne ? ', in one update' : ''}`), [['Zde', 'Večer'].filter((v) => !kept.includes(v)), all(a.e) === all(b.e)], [[], true]);
  }
  // A word written into the end of a split paragraph and put into the new one; the splitter, who still has it in the
  // first part, moves that part.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr vstane z velké postele.'));
    change(a.e, (p) => {
      blk(p, 'a1').text = 'Petr';
      p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: 'vstane z postele.' });
    });
    const split = Y.encodeStateAsUpdate(a.e.doc);
    send(b.e, a.e);
    a.e.read(base());
    Y.applyUpdate(b.e.doc, split, REMOTE_ORIGIN);
    b.e.read(base());
    change(a.e, down);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('a word in the end × split, the first part moved'), [texts(p).join('|').split('velké').length - 1, all(a.e) === all(b.e)], [1, true]);
  }
  // Only words taken away from a deleted paragraph: nothing to keep.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde.'));
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('words taken away × deleted: no record'), recs(a.e.read(base())), []);
  }
  // Joined, and the joined one moved on.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    change(a.e, (p) => ((blk(p, 'a1').text += ' Jde k oknu.'), drop(p, 'a2')));
    change(a.e, (p) => p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0]));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('joined, then moved'), [blk(p, 'a1').text, recs(p)], ['Petr vstane z postele. Jde pomalu k oknu.', []]);
  }
  // Written on into a paragraph whose deletion is not read yet: one record, the last text.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    change(a.e, (q) => drop(q, 'a2'));
    send(a.e, b.e);
    for (const t of ['Jde p', 'Jde po', 'Jde pomalu']) {
      blk(p, 'a2').text = t;
      push(b.e, p);
    }
    converge(a.e, b.e);
    eq(n('written on over an unread deletion: one record'), recs(a.e.read(base())), [['deleted', 'a2', 'text', 'Jde pomalu']]);
  }
  // … written anew each time: the earlier ones are nobody's lost text (#728).
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    change(a.e, (q) => drop(q, 'a2'));
    send(a.e, b.e);
    for (const t of ['Jde rychle.', 'Stojí u okna.', 'Spí.']) {
      blk(p, 'a2').text = t;
      push(b.e, p);
    }
    converge(a.e, b.e);
    later(20_000, () => converge(a.e, b.e)); // (a text may be on its way to the stash for a while)
    eq(n('written anew over an unread deletion: the last text only'), recs(a.e.read(base())), [['deleted', 'a2', 'text', 'Spí.']]);
  }
}
// Every other way a text is thrown away (or its deletion heard of): the edit made without knowing is somewhere – once.
type Mode = 'at once' | 'one by one' | 'backwards' | 'queued';
/** What `x` made since its `out` was emptied goes to `y`, read after each part. */
const deliver = (x: Dev, y: Dev, mode: Mode) => {
  const us = mode === 'backwards' ? [...x.out].reverse() : x.out;
  if (mode === 'at once') send(x.e, y.e);
  // (`queued`: one after another, read only after the last one – as they come after a time offline.)
  else for (const u of us) (Y.applyUpdate(y.e.doc, u, REMOTE_ORIGIN), mode !== 'queued' && y.e.read(base()));
  x.out.length = 0;
};
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const mode of ['at once', 'one by one', 'backwards', 'queued'] as Mode[]) {
    const run = (name: string, edit: (p: Project) => void, away: ((p: Project) => void)[], word: string, where: string[] | null, more?: (p: Project, n: string, a: Dev, b: Dev) => void) => {
      const { a, b } = pair(ca, cb);
      a.out.length = 0;
      change(b.e, edit);
      for (const f of away) change(a.e, f);
      deliver(a, b, mode);
      converge(a.e, b.e);
      const p = a.e.read(base());
      const n = `clients ${ca}/${cb}, ${mode}: ${name}`;
      eq(n, [where && places(p, word), all(a.e) === all(b.e)], [where, true]);
      more?.(p, n, a, b);
    };
    const slowly = (p: Project) => (blk(p, 'a2').text = 'Jde pomalu k oknu.');
    const type = (id: string, text: string) => (p: Project) => void (blk(p, id).text = text);
    run('edited × emptied step by step and deleted', slowly, [type('a2', 'Jde k ok'), type('a2', 'Jde'), type('a2', ''), (p) => drop(p, 'a2')], 'pomalu', ['deleted blocks a2 text'], (p, n) =>
      eq(`${n} – the whole text`, recs(p).map((r) => r[3]), ['Jde pomalu k oknu.']));
    // Written over whole, and the paragraph with its new text went on.
    const whole = (p: Project) => recs(p).map((r) => r[3]);
    run('edited × written over and moved', slowly, [type('a2', 'Usne.'), (p) => p.blocks.unshift(...p.blocks.splice(2, 1))], 'pomalu', ['value blocks a2 text'], (p, n) =>
      eq(`${n} – the texts`, [p.blocks[0].id, p.blocks[0].text, whole(p)], ['a2', 'Usne.', ['Jde pomalu k oknu.']]));
    run('edited × written over and put into the stash', slowly, [type('a2', 'Usne.'), (p) => stash(p, 'a2')], 'pomalu', ['value sblk a2 text'], (p, n) =>
      eq(`${n} – the texts`, [p.stash?.paras?.map((x) => x.text), whole(p)], [['Usne.'], ['Jde pomalu k oknu.']]));
    // (Saved as an alternate and written over is no swap: the one saved stays as it is, the edit is told, #778.)
    run('edited × saved as an alternate, written over and moved', slowly, [(p) => void saveAsAlt(p, blk(p, 'a2')), type('a2', 'Usne.'), (p) => p.blocks.unshift(...p.blocks.splice(2, 1))], 'pomalu', ['value blocks a2 text'], (p, n) =>
      eq(`${n} – the texts`, [p.blocks[0].text, p.alts?.map((x) => x.text), recs(p).map((r) => r[3])], ['Usne.', ['Jde k oknu.'], ['Jde pomalu k oknu.']]));
    run('edited × written over, taken back and moved', slowly, [type('a2', 'Usne.'), type('a2', 'Jde k oknu.'), (p) => p.blocks.unshift(...p.blocks.splice(2, 1))], 'pomalu', ['script a2'], (p, n) =>
      eq(`${n} – the texts`, [p.blocks[0].text, recs(p)], ['Jde pomalu k oknu.', []]));
    run('edited × cut and put back in its place', slowly, [type('a2', ''), type('a2', 'Jde k oknu.')], 'pomalu', ['script a2'], (p, n) => eq(`${n} – no record`, recs(p), []));
    run('edited × put into brackets', type('a2', 'Jde pomalu k oknu.'), [(p) => ((blk(p, 'a2').type = 'parenthetical'), (blk(p, 'a2').text = '(Jde k oknu.)'))], 'pomalu', ['script a2'], (p, n) => eq(`${n} – merged`, [blk(p, 'a2').text, recs(p)], ['(Jde pomalu k oknu.)', []]));
    run('edited × emptied and deleted', slowly, [type('a2', ''), (p) => drop(p, 'a2')], 'pomalu', ['deleted blocks a2 text']);
    run('edited × emptied', slowly, [type('a2', '')], 'pomalu', ['value blocks a2 text'], (p, n) => {
      eq(`${n} – it stays empty`, [blk(p, 'a2').text, recs(p).map((r) => r[3])], ['', ['Jde pomalu k oknu.']]);
      eq(`${n} – the other one can be chosen`, [resolveConflict(p, p.mergeConflicts!.find((c) => c.state === 'open')!.id, 'other').ok, blk(p, 'a2').text], [true, 'Jde pomalu k oknu.']);
    });
    // (A selection over a whole line and Delete: the paragraph keeps its id and takes the next one's text.)
    run('edited × the next one took its place', slowly, [(p) => ((blk(p, 'a2').text = blk(p, 'a3').text), drop(p, 'a3'))], 'pomalu', ['value blocks a2 text'], (p, n) => eq(`${n} – the text`, blk(p, 'a2').text, 'Venku prší.'));
    run('the one that took another\'s place edited', type('a3', 'Venku hustě prší.'), [(p) => ((blk(p, 'a2').text = blk(p, 'a3').text), drop(p, 'a3'))], 'hustě', ['script a2']);
    run('a heading edited × its scene left out', type('s1', 'INT. BYT - ZIMNÍ DEN'), [(p) => {
      const r = omitScene(p, p.blocks, 's1');
      if ('script' in r) p.blocks = r.script;
    }], 'ZIMNÍ', ['heading s1'], (p, n) => eq(`${n} – it reads OMITTED`, blk(p, 's1').text, 'OMITTED'));
    // Joined to the neighbour and taken back at once.
    const join = (p: Project) => ((blk(p, 'a1').text += 'Jde k oknu.'), drop(p, 'a2'));
    const unjoin = (p: Project) => ((blk(p, 'a1').text = 'Petr vstane z postele.'), p.blocks.splice(2, 0, { id: 'a2', type: 'action', text: 'Jde k oknu.' }));
    run('edited × joined and taken back', slowly, [join, unjoin], 'pomalu', ['script a2'], (p, n) => eq(`${n} – the texts`, [blk(p, 'a1').text, blk(p, 'a2').text], ['Petr vstane z postele.', 'Jde pomalu k oknu.']));
    run('edited × joined, taken back, joined again', slowly, [join, unjoin, join], 'pomalu', ['script a1'], (p, n) => eq(`${n} – the text`, blk(p, 'a1').text, 'Petr vstane z postele.Jde pomalu k oknu.'));
    // Split near its beginning, in its middle, at its beginning; the split taken back.
    const at = (i: number) => (p: Project) => {
      const b = blk(p, 'a1');
      p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: b.text.slice(i).trimStart() });
      b.text = b.text.slice(0, i).trimEnd();
    };
    const late = type('a1', 'Petr vstane z velké postele.');
    for (const [i, first] of [[4, 'Petr'], [11, 'Petr vstane'], [0, '']] as const) {
      run(`the end edited × split at ${i}`, late, [at(i)], 'velké', ['script n1'], (p, n) => eq(`${n} – the texts`, [blk(p, 'a1').text, blk(p, 'n1').text, recs(p)], [first, 'Petr vstane z velké postele.'.slice(i).trimStart(), []]));
    }
    run('the beginning edited × split', type('a1', 'Petr rychle vstane z postele.'), [at(11)], 'rychle', ['script a1'], (p, n) => eq(`${n} – the texts`, [blk(p, 'a1').text, blk(p, 'n1').text], ['Petr rychle vstane', 'z postele.']));
    run('the end edited × split and taken back', late, [at(4), (p) => ((blk(p, 'a1').text = 'Petr vstane z postele.'), drop(p, 'n1'))], 'velké', ['script a1'], (p, n) => eq(`${n} – the text`, blk(p, 'a1').text, 'Petr vstane z velké postele.'));
    // Kept as an alternate, a letter typed and taken away: no swap, the edit merges.
    run('edited × kept as an alternate, typed and taken back', slowly, [(p) => void saveAsAlt(p, blk(p, 'a2')), type('a2', 'Jde k oknu.x'), type('a2', 'Jde k oknu.')], 'pomalu', ['script a2'], (p, n) => eq(`${n} – no record`, recs(p), []));
    run('edited × deleted, taken back, deleted again', slowly, [(p) => drop(p, 'a2'), (p) => p.blocks.splice(2, 0, { id: 'a2', type: 'action', text: 'Jde k oknu.' }), (p) => drop(p, 'a2')], 'pomalu', ['deleted blocks a2 text']);
    run('edited × deleted and taken back', slowly, [(p) => drop(p, 'a2'), (p) => p.blocks.splice(2, 0, { id: 'a2', type: 'action', text: 'Jde k oknu.' })], 'pomalu', ['script a2']);
    run('a synopsis × the scene changed its own, then moved', (p) => (blk(p, 's1').synopsis = 'Zde'), [(p) => (blk(p, 's1').synopsis = 'Tam'), (p) => p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1])], 'Zde', null, (p, n) =>
      eq(`${n} – one there, the other told`, [blk(p, 's1').synopsis, ...(p.mergeConflicts ?? []).flatMap((c) => [c.kept, c.other])].filter((v, i, l) => l.indexOf(v) === i).sort(), ['Tam', 'Zde']));
    run('edited × swapped for an alternate twice', slowly, [(p) => void saveAsAlt(p, blk(p, 'a2')), type('a2', 'Usne.'), (p) => (blk(p, 'a2').text = cycleAlt(p, blk(p, 'a2'), 1)!.text), (p) => (blk(p, 'a2').text = cycleAlt(p, blk(p, 'a2'), 1)!.text)], 'pomalu', ['alternate a2'], (p, n) => {
      eq(`${n} – the texts`, [blk(p, 'a2').text, p.alts?.map((x) => x.text)], ['Usne.', ['Jde pomalu k oknu.']]);
    });
  }
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  // Deleted, told, taken back (merged), deleted again before the merge is seen: told again.
  {
    const { a, b } = pair(ca, cb);
    const was = clone(a.e.read(base()));
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    push(a.e, { ...was, mergeConflicts: a.e.read(base()).mergeConflicts });
    send(a.e, b.e);
    b.e.read(base());
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('deleted, told, taken back, deleted again: told again'), [places(a.e.read(base()), 'pomalu'), all(a.e) === all(b.e)], [['deleted blocks a2 text'], true]);
  }
  // The record resolved by the user: decided, nothing is told again.
  for (const how of ['resolved', 'removed'] as const) {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    change(a.e, (p) => {
      const ids = p.mergeConflicts!.map((c) => c.id);
      for (const id of ids) resolveConflict(p, id, 'done');
      if (how === 'removed') deleteConflicts(p, ids);
    });
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 'a1').text = 'Petr sedí.'));
    converge(a.e, b.e);
    eq(n(`the record ${how}: nothing told again`), [recs(a.e.read(base())), recs(b.e.read(base()))], [[], []]);
  }
  // The alternate comes with the text, in one update (#619): no record meanwhile.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (saveAsAlt(p, blk(p, 'a2')), (blk(p, 'a2').text = 'Usne.')));
    converge(a.e, b.e);
    change(b.e, (p) => (blk(p, 'a2').text = 'Usne znovu.'));
    a.out.length = 0;
    change(a.e, (p) => (blk(p, 'a2').text = cycleAlt(p, blk(p, 'a2'), 1)!.text));
    const parts = a.out.length;
    deliver(a, b, 'one by one');
    converge(a.e, b.e);
    eq(n('swapped for an alternate, read in between'), [parts, places(a.e.read(base()), 'znovu'), a.e.doc.getMap('cgone').size], [1, ['alternate a2'], 0]);
  }
  // Put in by one device already when it comes to another one that has the edit too: that one writes nothing.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
    send(a.e, b.e);
    b.e.read(base());
    c.out.length = 0;
    send(b.e, c.e);
    eq(n('put in already: nothing written by another device'), [blk(c.e.read(base()), 'a1').text, c.out.length], ['Petr rychle vstane z postele.', 0]);
  }
  // Two moved it at once (one copy stays), a third one's edit: in the copy that stays.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(c.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
    change(b.e, (p) => p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0]));
    converge(a.e, b.e);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('two moved it, a third one edited it'), [p.blocks.filter((x) => x.id === 'a1').length, places(p, 'rychle'), all(a.e) === all(c.e)], [1, ['script a1'], true]);
  }
  // Two windows of the device that wrote the edit: put in once.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    const w = dev(cb + 10, b.rows);
    w.load();
    send(b.e, w.e);
    w.e.read(base());
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
    for (const x of [b, w]) (send(a.e, x.e), x.e.read(base()));
    converge(a.e, b.e, w.e);
    eq(n('two windows: put in once'), [blk(a.e.read(base()), 'a1').text, recs(a.e.read(base())), all(a.e) === all(b.e), all(w.e) === all(b.e)], ['Petr rychle vstane z postele.', [], true, true]);
  }
  // A third one's edit the mover had not seen either: both are in, whoever merges.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(c.e, (p) => (blk(p, 'a1').text = 'Petr vstane z postele a jde.'));
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
    send(c.e, b.e); // (c is gone then)
    change(b.e, (p) => (blk(p, 'a1').text = blk(p, 'a1').text.replace('Petr', 'Petr rychle')));
    converge(a.e, b.e);
    eq(n('a third one\'s edit too'), [blk(a.e.read(base()), 'a1').text, recs(a.e.read(base()))], ['Petr rychle vstane z postele a jde.', []]);
  }
  // A key typed between the move's arrival and the read: into the word being written.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde poma k oknu.'));
    const p = clone(b.e.read(base()));
    change(a.e, (q) => q.blocks.splice(3, 0, q.blocks.splice(2, 1)[0]));
    send(a.e, b.e);
    blk(p, 'a2').text = 'Jde pomal k oknu.';
    push(b.e, p);
    converge(a.e, b.e);
    eq(n('a key typed before the move was read'), [blk(a.e.read(base()), 'a2').text, recs(a.e.read(base()))], ['Jde pomal k oknu.', []]);
  }
  // A scene moved up over 700 paragraphs: words taken away from one passed by stay away.
  {
    const p0 = base();
    for (let i = 0; i < 700; i++) p0.blocks.splice(4, 0, { id: `f${i}`, type: 'action', text: `Mezi ${i}.` });
    const [a, b] = [dev(ca), dev(cb)];
    a.e.seed(p0);
    a.e.pushData(p0);
    send(a.e, b.e);
    a.e.read(base());
    b.e.read(base());
    change(b.e, (p) => ((blk(p, 'a2').text = 'Jde.'), (blk(p, 'a1').text = 'Petr vstane z gauče.')));
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(p.blocks.length - 2, 2)));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('a scene moved up over 700 paragraphs'), [p.blocks[0].id, blk(p, 'a2').text, blk(p, 'a1').text, recs(p), all(a.e) === all(b.e)], ['s2', 'Jde.', 'Petr vstane z gauče.', [], true]);
  }
  // The device restarted between the deletion's arrival and its read.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => ((blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (blk(p, 'a2').text = 'Jde pomalu k oknu.')));
    change(a.e, (p) => (drop(p, 'a2'), p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0])));
    send(a.e, b.e); // (not read)
    const w = dev(cb + 10, b.rows);
    w.load();
    Y.applyUpdate(w.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
    w.e.read(base());
    converge(a.e, w.e);
    const p = a.e.read(base());
    eq(n('restarted before the read'), [places(p, 'pomalu'), places(p, 'rychle')], [['deleted blocks a2 text'], ['script a1']]);
  }
  // The device's rows could not be read: told rather than lost.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    const w = dev(cb + 10);
    w.anc.unknown = true;
    Y.applyUpdate(w.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
    w.e.read(base());
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, w.e);
    eq(n('who wrote what is not known: told'), places(a.e.read(base()), 'pomalu'), ['deleted blocks a2 text']);
  }
  // A synopsis the mover had read and written over: nothing to tell.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 's1').synopsis = 'První'));
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 's1').synopsis = 'Druhá'));
    change(a.e, (p) => p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1]));
    converge(a.e, b.e);
    eq(n('a seen synopsis written over, moved'), [blk(b.e.read(base()), 's1').synopsis, recs(b.e.read(base()))], ['Druhá', []]);
  }
  // Only words taken away, the deletion not read yet: no record.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    change(a.e, (q) => drop(q, 'a2'));
    send(a.e, b.e);
    blk(p, 'a2').text = 'Jde.';
    push(b.e, p);
    converge(a.e, b.e);
    eq(n('words taken away over an unread deletion: no record'), recs(a.e.read(base())), []);
  }
  // #624: a plot line set over an unread deletion; a collaborator's one deleted unread; one taken away; Zpět.
  for (const joined of [false, true]) {
    const away = (p: Project) => (joined && (blk(p, 'a3').text += blk(p, 's2').text), drop(p, 's2'));
    const what = joined ? 'joined' : 'deleted';
    {
      const { a, b } = pair(ca, cb);
      const p = clone(b.e.read(base()));
      change(a.e, away);
      send(a.e, b.e);
      blk(p, 's2').color = 'a';
      push(b.e, p);
      push(b.e, p);
      converge(a.e, b.e);
      eq(n(`a plot line over an unread one ${what}`), [recs(a.e.read(base())), all(a.e) === all(b.e)], [[['deleted', 's2', 'color', 'a']], true]);
    }
    {
      const { a, b } = pair(ca, cb);
      const p = clone(a.e.read(base()));
      change(b.e, (q) => (blk(q, 's2').color = 'a'));
      send(b.e, a.e);
      away(p);
      push(a.e, p);
      converge(a.e, b.e);
      eq(n(`${what} over an unread plot line`), [recs(a.e.read(base())), all(a.e) === all(b.e)], [[['deleted', 's2', 'color', 'a']], true]);
    }
    {
      const { a, b } = pair(ca, cb);
      change(a.e, (p) => (blk(p, 's2').color = 'a'));
      converge(a.e, b.e);
      change(b.e, (p) => delete blk(p, 's2').color);
      change(a.e, away);
      converge(a.e, b.e);
      eq(n(`a plot line taken away × ${what}: no record`), recs(a.e.read(base())), []);
    }
    {
      const { a, b } = pair(ca, cb);
      change(b.e, (p) => (blk(p, 's2').color = 'a'));
      converge(a.e, b.e);
      change(a.e, away);
      converge(a.e, b.e);
      eq(n(`a plot line seen, then ${what}: no record`), recs(a.e.read(base())), []);
    }
  }
  {
    const { a, b } = pair(ca, cb);
    const was = clone(a.e.read(base())).blocks;
    change(b.e, (p) => (blk(p, 's2').color = 'a'));
    change(a.e, (p) => drop(p, 's2'));
    converge(a.e, b.e);
    change(a.e, (p) => (p.blocks = clone(was)));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('a plot line × deleted, taken back: it is there, the record gone'), [blk(p, 's2').color, recs(p), all(a.e) === all(b.e)], ['a', [], true]);
  }
  // The same with a dual mark; one on a line that is no cue is nothing anybody sees.
  for (const type of ['character', 'action'] as const) {
    const told = type === 'character' ? [['deleted', 'a2', 'dual', 'ano']] : [];
    for (const how of ['offline', 'over an unread deletion', 'deleted unread'] as const) {
      const { a, b } = pair(ca, cb);
      change(a.e, (p) => (blk(p, 'a2').type = type));
      converge(a.e, b.e);
      const [pa, pb] = [a, b].map((x) => clone(x.e.read(base())));
      blk(pb, 'a2').dual = 1;
      drop(pa, 'a2');
      if (how !== 'over an unread deletion') push(b.e, pb);
      if (how === 'deleted unread') send(b.e, a.e);
      push(a.e, pa);
      if (how === 'over an unread deletion') {
        send(a.e, b.e);
        push(b.e, pb);
      }
      converge(a.e, b.e);
      eq(n(`a dual mark, ${type}, ${how}`), [recs(a.e.read(base())), all(a.e) === all(b.e)], [told, true]);
    }
  }
  // Taken away by a collaborator, deleted before that is read: no record.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (blk(p, 's2').color = 'a'));
    converge(a.e, b.e);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => delete blk(q, 's2').color);
    send(b.e, a.e);
    drop(p, 's2');
    push(a.e, p);
    converge(a.e, b.e);
    eq(n('deleted over a plot line taken away unread: no record'), recs(a.e.read(base())), []);
  }
  // Put where the scene had been moved, seen there and deleted: a third one who had it before the move tells nothing.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 's2').color = 'a'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => void p.blocks.unshift(...p.blocks.splice(4, 2)));
    send(a.e, b.e);
    b.e.read(base());
    send(b.e, a.e);
    const there = blk(a.e.read(base()), 's2').color;
    change(a.e, (p) => drop(p, 's2'));
    converge(a.e, b.e, c.e);
    eq(n('a plot line moved along, seen, deleted: no record'), [there, recs(a.e.read(base())), all(a.e) === all(c.e)], ['a', [], true]);
  }
  // Only whoever set it is told: neither one who had it nor one who deleted it unread.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    const p = clone(a.e.read(base()));
    c.e.read(base());
    change(b.e, (q) => (blk(q, 's2').color = 'a'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (q) => drop(q, 's2'));
    send(a.e, c.e);
    c.e.read(base());
    const d = pair(ca, cb);
    change(d.b.e, (q) => (blk(q, 's2').color = 'a'));
    send(d.b.e, d.a.e);
    drop(p, 's2');
    push(d.a.e, p);
    d.a.e.read(base());
    eq(n('a plot line not carried over: said to nobody else'), [recs(c.e.read(base())).length, c.e.concurrent!.paras.notCarried(), recs(d.a.e.read(base())).length, d.a.e.concurrent!.paras.notCarried()], [1, [], 1, []]);
  }
  // Said once, and only where it was set.
  for (const unread of [false, true]) {
    const { a, b } = pair(ca, cb);
    const said = (d: Dev) => d.e.concurrent!.paras.notCarried();
    const p = clone(b.e.read(base()));
    blk(p, 's2').color = 'a';
    if (!unread) push(b.e, p);
    change(a.e, (q) => ((blk(q, 'a3').text += blk(q, 's2').text), drop(q, 's2')));
    send(a.e, b.e);
    if (unread) push(b.e, p);
    else b.e.read(base());
    const first = said(b);
    if (unread) push(b.e, p);
    first.push(...said(b));
    b.e.read(base());
    converge(a.e, b.e);
    eq(n(`a plot line not carried over${unread ? ', set over an unread join' : ''}: said once where it was set`), [first, said(b), said(a)], [[{ id: 's2', field: 'color' }], [], []]);
  }
  // A synopsis written into a scene whose deletion is not read yet; a collaborator's one deleted unread.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    change(a.e, (q) => drop(q, 's2', 'b1'));
    send(a.e, b.e);
    blk(p, 's2').synopsis = 'Večer';
    push(b.e, p);
    converge(a.e, b.e);
    eq(n('a synopsis over an unread deletion'), places(a.e.read(base()), 'Večer'), ['deleted blocks s2 synopsis']);
  }
  {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 's2').synopsis = 'Večer'));
    send(b.e, a.e);
    drop(p, 's2', 'b1');
    push(a.e, p);
    converge(a.e, b.e);
    eq(n('a scene deleted over an unread synopsis'), places(a.e.read(base()), 'Večer'), ['deleted blocks s2 synopsis']);
  }
  // An alternate taken over an unread edit of the text.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (saveAsAlt(p, blk(p, 'a2')), (blk(p, 'a2').text = 'Usne.')));
    converge(a.e, b.e);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a2').text = 'Usne znovu.'));
    send(b.e, a.e);
    blk(p, 'a2').text = cycleAlt(p, blk(p, 'a2'), 1)!.text;
    push(a.e, p);
    converge(a.e, b.e);
    eq(n('an alternate taken over an unread edit'), [blk(a.e.read(base()), 'a2').text, places(a.e.read(base()), 'znovu').length], ['Jde k oknu.', 1]);
  }
  // Both changed the same word, one put the paragraph into the stash: in one step two texts to choose from there; in two
  // (as the editor does it) both words are in it.
  for (const steps of [1, 2]) {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k zrcadlu.'));
    if (steps === 2) change(a.e, (p) => (blk(p, 'a2').text = 'Jde k posteli.'));
    change(a.e, (p) => ((blk(p, 'a2').text = 'Jde k posteli.'), stash(p, 'a2')));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(`the same word × the stash, ${steps}`), [places(p, 'zrcadl'), places(p, 'post').filter((x) => x.startsWith('stash'))], [[steps === 1 ? 'value sblk a2 text' : 'stash a2'], ['stash a2']]);
  }
  // Only a footnote written into a deleted paragraph: its text is told.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(b.e.read(base()));
    b.e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, x.id === 'a2' ? [{ s: 9, e: 10, k: 'footnote' as const, n: { id: 'n1', text: 'Okno do dvora' } }] : []])));
    change(a.e, (q) => drop(q, 'a2'));
    converge(a.e, b.e);
    eq(n('only a footnote × deleted'), places(a.e.read(base()), 'dvora'), ['deleted footnote n1 text']);
  }
  // Bold taken away by the mover does not come back with an edit elsewhere in the paragraph.
  {
    const { a, b } = pair(ca, cb);
    const fmt = (e: SyncEngine, spans: Span[]) => {
      const p = clone(e.read(base()));
      e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, x.id === 'a1' ? spans : []])));
    };
    fmt(a.e, [{ s: 0, e: 4, k: 'bold' }]);
    converge(a.e, b.e);
    fmt(a.e, []);
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
    fmt(b.e, [{ s: 0, e: 4, k: 'bold' }, { s: 5, e: 11, k: 'italic' }]);
    converge(a.e, b.e);
    eq(n('bold taken away and moved × italic elsewhere'), marksOf(a.e, 'a1'), [['italic', 5, 11]]);
  }
  // The scene of a record is named by its heading, also when that one went first.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'b1').text = 'Nikdo nikde, jen pes.'));
    change(a.e, (p) => drop(p, 's2', 'b1'));
    converge(a.e, b.e);
    eq(n('named by a heading deleted with it'), placeLabel(a.e.read(base()), a.e.read(base()).mergeConflicts![0]), 'Akce ve scéně „EXT. ULICE - NOC“ · text');
  }
}
// What stood beside the plain case (#577, second reading).
const fmtPush = (e: SyncEngine, spans: Record<string, Span[]>, f?: (p: Project) => void) => {
  const p = clone(e.read(base()));
  f?.(p);
  e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, spans[x.id] ?? []])), () => p.alts);
  e.pushData(p);
};
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  const down = (p: Project) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]); // a1 under a3
  const all2 = (a: Dev, b: Dev) => all(a.e) === all(b.e);
  // An empty paragraph written into.
  const seen = clone(base());
  for (const [what, away, where] of [
    ['moved', [down], ['script a1']],
    ['moved twice', [down, (p: Project) => p.blocks.unshift(...p.blocks.splice(3, 1))], ['script a1']],
    ['deleted and taken back', [(p: Project) => drop(p, 'a1'), (p: Project) => p.blocks.splice(1, 0, { ...blk(seen, 'a1'), text: '' })], ['script a1']],
    ['put into the stash', [(p: Project) => stash(p, 'a1')], ['stash a1']],
    ['deleted', [(p: Project) => drop(p, 'a1')], ['deleted blocks a1 text']],
  ] as [string, ((p: Project) => void)[], string[]][]) {
    for (const devices of [1, 2]) {
      const { a, b } = pair(ca, cb);
      const c = dev(3);
      change(a.e, (p) => (blk(p, 'a1').text = ''));
      converge(a.e, b.e, c.e);
      change(b.e, (p) => (blk(p, 'a1').text = 'Petr zaspal.'));
      if (devices === 2) (send(b.e, c.e), c.e.read(base()));
      for (const f of away) change(a.e, f);
      if (devices === 2) for (const x of [b, c]) (send(a.e, x.e), x.e.read(base()));
      converge(a.e, b.e, ...(devices === 2 ? [c.e] : []));
      const p = a.e.read(base());
      eq(n(`an empty paragraph written into × ${what}, ${devices}`), [places(p, 'zaspal'), JSON.stringify([p.blocks, p.stash, p.mergeConflicts]).split('zaspal').length - 1, all2(a, b)], [where, 1, true]);
    }
  }
  // Only words taken away, a letter made bold, a footnote × the text saved as an alternate and thrown away (#778: the one saved stays).
  const alt = (p: Project) => void saveAsAlt(p, blk(p, 'a2'));
  const swap = [alt, (p: Project) => void (blk(p, 'a2').text = 'Usne.')];
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'k oknu.'));
    for (const f of swap) change(a.e, f);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('words taken away × saved as an alternate and written over'), [blk(p, 'a2').text, p.alts?.map((x) => x.text), recs(p)], ['Usne.', ['Jde k oknu.'], []]);
  }
  const foot: Span = { s: 9, e: 10, k: 'footnote', n: { id: 'n1', text: 'Okno do dvora' } } as Span;
  {
    const { a, b } = pair(ca, cb);
    fmtPush(b.e, { a2: [foot] });
    for (const f of swap) change(a.e, f);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('only a footnote × saved as an alternate and written over'), [JSON.stringify(p.alts).includes('dvora'), JSON.stringify(p.textMarks).split('dvora').length - 1, recs(p), all2(a, b)], [false, 1, [], true]);
  }
  {
    const { a, b } = pair(ca, cb);
    fmtPush(b.e, { a2: [foot] });
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    eq(n('only a footnote × written over: it stays in the paragraph'), [JSON.stringify(a.e.read(base()).textMarks).includes('dvora'), recs(a.e.read(base())), all2(a, b)], [true, [], true]);
  }
  // A footnote goes with its own character wherever its paragraph goes (#596).
  {
    const note = (s: number): Span => ({ s, e: s + 1, k: 'footnote', n: { id: 'n1', text: 'Okno do dvora' } });
    const typed = (p: Project) => void (blk(p, 'a2').text = 'Jde pomalu k oknu.');
    const at = (p: Project) => {
      const m = (p.textMarks ?? []).filter((x) => x.kind === 'footnote');
      return m.map((x) => `${x.blockId} ${blk(p, x.blockId).text.slice(0, x.end)}`);
    };
    const up = (p: Project) => p.blocks.unshift(...p.blocks.splice(2, 1));
    const cases: [string, number, ((p: Project) => void) | undefined, (p: Project) => void, string][] = [
      ['moved', 2, undefined, up, 'a2 Jde'],
      ['moved, words typed before it', 9, typed, up, 'a2 Jde pomalu'],
      ['moved, on a word typed', 5, typed, up, 'a2 Jde po'],
      ['joined to the one before', 2, undefined, (p) => ((blk(p, 'a1').text += ' Jde k oknu.'), drop(p, 'a2')), 'a1 Petr vstane z postele. Jde'],
      ['split before it', 8, undefined, (p) => ((blk(p, 'a2').text = 'Jde'), p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: 'k oknu.' })), 'n1 k okn'],
    ];
    for (const [name, i, edit, away, exp] of cases) {
      const { a, b } = pair(ca, cb);
      fmtPush(b.e, { a2: [note(i)] }, edit);
      change(a.e, away);
      send(a.e, b.e);
      b.e.read(base());
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n(`a footnote × ${name}`), [at(p), recs(p), all2(a, b)], [[exp], [], true]);
    }
    for (const [name, i, edit] of [['stash', 2, undefined], ['stash, on a word typed', 5, typed]] as [string, number, ((p: Project) => void) | undefined][]) {
      const { a, b } = pair(ca, cb);
      fmtPush(b.e, { a2: [note(i)] }, edit);
      change(a.e, (p) => stash(p, 'a2'));
      converge(a.e, b.e);
      const p = a.e.read(base());
      const x = p.stash?.paras[0] as { text: string; fm?: Span[] } | undefined;
      eq(n(`a footnote × ${name}`), [x?.fm?.filter((m) => m.k === 'footnote').map((m) => [m.s, m.n?.text]), recs(p), all2(a, b)], [[[i, 'Okno do dvora']], [], true]);
    }
    // Only its text changed (known to both), the paragraph deleted, put into the stash, moved.
    for (const how of ['deleted', 'stash', 'moved'] as const) {
      const { a, b } = pair(ca, cb);
      fmtPush(a.e, { a2: [note(2)] });
      converge(a.e, b.e);
      fmtPush(b.e, { a2: [{ ...note(2), n: { id: 'n1', text: 'Okno do zahrady' } }] });
      if (how === 'deleted') fmtPush(a.e, {}, (p) => drop(p, 'a2'));
      if (how === 'stash') {
        const p = clone(a.e.read(base()));
        stash(p, 'a2');
        Object.assign(p.stash!.paras[0], { fm: [note(2)] });
        a.e.pushBlocks(p.blocks, new Map());
        a.e.pushData(p);
      }
      if (how === 'moved') fmtPush(a.e, { a2: [note(2)] }, up);
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n(`the text of a footnote changed × ${how}`), [JSON.stringify([p.textMarks, p.stash, p.mergeConflicts]).split('zahrady').length > 1, places(p, 'zahrady'), all2(a, b)], [true, how === 'deleted' ? ['deleted footnote n1 text'] : [], true]);
    }
    // Its character deleted there, the paragraph then put into the stash, joined, moved: at the nearest character left.
    for (const how of ['stash', 'joined', 'moved'] as const) {
      const { a, b } = pair(ca, cb);
      fmtPush(b.e, { a2: [note(9)] });
      change(a.e, (p) => (blk(p, 'a2').text = 'Jde.'));
      change(a.e, how === 'stash' ? (p) => stash(p, 'a2') : how === 'moved' ? up : (p) => ((blk(p, 'a1').text += ' Jde.'), drop(p, 'a2')));
      converge(a.e, b.e);
      const p = a.e.read(base());
      const fm = (p.stash?.paras[0] as { fm?: Span[] } | undefined)?.fm?.length ?? 0;
      eq(n(`a footnote at a word deleted × ${how}`), [at(p).length + fm, recs(p), all2(a, b)], [1, [], true]);
    }
    // Written by one, changed by the other one, changed again and deleted with its paragraph: seen all along.
    {
      const { a, b } = pair(ca, cb);
      const now = (text: string): Span => ({ ...note(2), n: { id: 'n1', text } });
      fmtPush(a.e, { a2: [note(2)] });
      converge(a.e, b.e);
      fmtPush(b.e, { a2: [now('Okno do zahrady')] });
      converge(a.e, b.e);
      fmtPush(a.e, { a2: [now('Okno do ulice')] });
      fmtPush(a.e, {}, (p) => drop(p, 'a2'));
      converge(a.e, b.e);
      eq(n('a footnote seen, changed again, deleted with its paragraph'), [recs(a.e.read(base())), all2(a, b)], [[], true]);
    }
    // Changed there and seen: deleting the paragraph then is no news.
    {
      const { a, b } = pair(ca, cb);
      fmtPush(a.e, { a2: [note(2)] });
      converge(a.e, b.e);
      fmtPush(b.e, { a2: [{ ...note(2), n: { id: 'n1', text: 'Okno do zahrady' } }] });
      converge(a.e, b.e);
      fmtPush(a.e, {}, (p) => drop(p, 'a2'));
      converge(a.e, b.e);
      eq(n('the text of a footnote changed, seen, deleted with its paragraph'), [recs(a.e.read(base())), all2(a, b)], [[], true]);
    }
    // Two footnotes at one character, one of them in the stash already.
    {
      const { a, b } = pair(ca, cb);
      const other: Span = { s: 2, e: 3, k: 'footnote', n: { id: 'n2', text: 'Druhá' } };
      fmtPush(b.e, { a2: [note(2)] }, typed);
      const p = clone(a.e.read(base()));
      stash(p, 'a2');
      Object.assign(p.stash!.paras[0], { fm: [other] });
      a.e.pushBlocks(p.blocks, new Map());
      a.e.pushData(p);
      converge(a.e, b.e);
      const x = a.e.read(base()).stash!.paras[0] as { text: string; fm?: Span[] };
      eq(n('two footnotes at one character in the stash'), [x.text, x.fm?.map((m) => m.n?.text).sort()], ['Jde pomalu k oknu.', ['Druhá', 'Okno do dvora']]);
      // … deleted there and the paragraph taken back: it stays deleted.
      change(a.e, (q) => {
        const y = q.stash!.paras[0];
        q.stash = { items: [], paras: [] } as never;
        q.blocks.splice(2, 0, { id: y.id, type: 'action', text: y.text });
      });
      converge(a.e, b.e);
      eq(n('… deleted there: not back with the paragraph'), [at(b.e.read(base())), all2(a, b)], [[], true]);
    }
    // Only a footnote, the paragraph emptied.
    {
      const { a, b } = pair(ca, cb);
      fmtPush(b.e, { a2: [note(2)] });
      change(a.e, (p) => (blk(p, 'a2').text = ''));
      converge(a.e, b.e);
      eq(n('a footnote × emptied'), [places(a.e.read(base()), 'dvora'), all2(a, b)], [['deleted footnote n1 text'], true]);
    }
    // A footnote of a document from before the records (all of it at its character).
    for (const [how, away, exp] of [['moved', up, []], ['deleted', (p: Project) => drop(p, 'a2'), ['deleted footnote n9 text']]] as const) {
      const { a, b } = pair(ca, cb);
      const yt = b.e.blocks.toArray().find((x) => x.get('id') === 'a2')!.get('text') as Y.Text;
      yt.format(2, 1, { fn: { id: 'n9', text: 'Stará do dvora' } });
      b.e.read(base());
      change(a.e, away);
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n(`a footnote from before the records × ${how}`), [how === 'moved' ? at(p) : [], places(p, 'Stará'), all2(a, b)], [how === 'moved' ? ['a2 Jde'] : [], exp, true]);
      if (how === 'moved') eq(n('… with its text'), JSON.stringify(p.textMarks).includes('Stará'), true);
    }
    // Deleted with a footnote not read yet; written into one whose deletion is not read yet.
    {
      const { a, b } = pair(ca, cb);
      const p = clone(a.e.read(base()));
      fmtPush(b.e, { a2: [note(2)] });
      send(b.e, a.e);
      drop(p, 'a2');
      a.e.pushBlocks(p.blocks, new Map());
      converge(a.e, b.e);
      eq(n('deleted over an unread footnote'), [places(a.e.read(base()), 'dvora'), all2(a, b)], [['deleted footnote n1 text'], true]);
    }
    {
      const { a, b } = pair(ca, cb);
      const p = clone(b.e.read(base()));
      change(a.e, (q) => drop(q, 'a2'));
      send(a.e, b.e);
      b.e.pushBlocks(p.blocks, new Map([['a2', [note(2)]]]));
      converge(a.e, b.e);
      eq(n('a footnote over an unread deletion'), [places(a.e.read(base()), 'dvora'), all2(a, b)], [['deleted footnote n1 text'], true]);
    }
    // Deleted by someone who saw it: it doesn't come back.
    const { a, b } = pair(ca, cb);
    fmtPush(b.e, { a2: [note(2)] });
    change(a.e, up);
    converge(a.e, b.e);
    fmtPush(a.e, {});
    converge(a.e, b.e);
    eq(n('a footnote put in, then deleted'), [at(b.e.read(base())), all2(a, b)], [[], true]);
  }
  {
    const { a, b } = pair(ca, cb);
    fmtPush(b.e, { a1: [{ s: 12, e: 14, k: 'bold' }] });
    change(a.e, (p) => {
      blk(p, 'a1').text = 'Petr vstane';
      p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: 'z postele.' });
    });
    converge(a.e, b.e);
    eq(n('bold at the end × split'), [marksOf(a.e, 'n1'), texts(a.e.read(base())).slice(1, 3)], [[['bold', 0, 2]], ['Petr vstane', 'z postele.']]);
  }
  // An emoji made bold or taken away stays whole.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (blk(p, 'a1').text = 'Haha 😀😀 konec'));
    converge(a.e, b.e);
    fmtPush(b.e, { a1: [{ s: 5, e: 7, k: 'bold' }] });
    change(a.e, down);
    converge(a.e, b.e);
    eq(n('a bold emoji × moved'), [blk(a.e.read(base()), 'a1').text, marksOf(a.e, 'a1')], ['Haha 😀😀 konec', [['bold', 5, 7]]]);
    change(b.e, (p) => (blk(p, 'a1').text = 'Haha ano😀 konec'));
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(3, 1)));
    converge(a.e, b.e);
    eq(n('an emoji taken away and words put there × moved'), [blk(a.e.read(base()), 'a1').text, all2(a, b)], ['Haha ano😀 konec', true]);
  }
  // Values written in several steps; the picture's size.
  const values = (name: string, edits: ((p: Project) => void)[], away: ((p: Project) => void)[], check: (p: Project) => unknown, exp: unknown, start?: (p: Project) => void) => {
    const { a, b } = pair(ca, cb);
    if (start) (change(a.e, start), converge(a.e, b.e));
    for (const f of edits) change(b.e, f);
    for (const f of away) change(a.e, f);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(name), [check(p), all2(a, b)], [exp, true]);
  };
  const syn = (v: string) => (p: Project) => void (blk(p, 's1').synopsis = v);
  const sceneDown = (p: Project) => p.blocks.push(p.blocks.shift()!);
  const s1 = (p: Project) => [blk(p, 's1').synopsis ?? '', recs(p)];
  values('a synopsis written in steps × moved', [syn('R'), syn('Rá'), syn('Ráno')], [sceneDown], s1, ['Ráno', []], syn('Včera'));
  values('a synopsis cleared × moved', [(p) => delete blk(p, 's1').synopsis], [sceneDown], s1, ['', []], syn('Včera'));
  values('a synopsis cleared in steps × moved', [syn('Vč'), (p) => delete blk(p, 's1').synopsis], [sceneDown], s1, ['', []], syn('Včera'));
  values('a synopsis there and back × moved', [syn('Dnes'), syn('Včera')], [sceneDown], s1, ['Včera', []], syn('Včera'));
  values('a synopsis × cleared there and moved', [syn('Ráno')], [(p) => delete blk(p, 's1').synopsis, sceneDown], s1, ['Ráno', []], syn('Včera'));
  values('a synopsis in steps × another one, then moved', [syn('R'), syn('Ráno')], [syn('Večer'), sceneDown], (p) => [blk(p, 's1').synopsis, recs(p)], ['Večer', [['value', 's1', 'synopsis', 'Ráno']]], syn('Včera'));
  values('a synopsis × moved, then another one', [syn('Ráno')], [sceneDown, syn('Večer')], (p) => [blk(p, 's1').synopsis, recs(p)], ['Večer', [['value', 's1', 'synopsis', 'Ráno']]], syn('Včera'));
  const img = (size: 25 | 50 | 75) => (p: Project) => void ((blk(p, 'a1').type = 'image'), (blk(p, 'a1').img = { src: `1.${'a'.repeat(32)}`, w: 100, h: 40, size }));
  values('a picture made wider in steps × moved', [img(50), img(75)], [down], (p) => blk(p, 'a1').img?.size, 75, img(25));
  values('a picture × its size changed there and moved', [syn('Ráno')], [img(50), down], (p) => blk(p, 'a1').img?.size, 50, img(25));
  // The writer's device is gone: another one tells after a while – once, also when the writer comes back.
  for (const how of ['deleted', 'written over'] as const) {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    send(b.e, c.e); // (b is gone then)
    c.e.read(base());
    change(a.e, (p) => (how === 'deleted' ? drop(p, 'a2') : (blk(p, 'a2').text = 'Usne.')));
    converge(a.e, c.e);
    eq(n(`${how}, its writer gone: not at once`), recs(a.e.read(base())), []);
    later(61_000, () => converge(a.e, c.e));
    const where = [`${how === 'deleted' ? 'deleted' : 'value'} blocks a2 text`];
    eq(n(`${how}, its writer gone: told after a while`), places(a.e.read(base()), 'pomalu'), where);
    later(70_000, () => converge(a.e, c.e, b.e));
    eq(n(`… once, the writer back`), [places(a.e.read(base()), 'pomalu'), all(a.e) === all(b.e)], [where, true]);
  }
  // Told by its writer, the paragraph written on since: another device that hears of it all at once tells nothing more.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne hned.'));
    converge(a.e, b.e);
    send(a.e, c.e);
    later(61_000, () => converge(a.e, b.e, c.e));
    eq(n('told already: not again by another device'), places(a.e.read(base()), 'pomalu'), ['value blocks a2 text']);
  }
  // Put in twice by one device (moved on meanwhile): another one that hears of it all at once puts nothing in.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, down);
    send(a.e, b.e);
    b.e.read(base());
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(3, 1)));
    send(a.e, b.e);
    b.e.read(base());
    c.out.length = 0;
    send(b.e, c.e);
    eq(n('put in twice over: nothing written by another device'), [blk(c.e.read(base()), 'a1').text, c.out.length], ['Petr rychle vstane z postele.', 0]);
  }
  // Put in, moved on by one who had not seen it, two devices at it; taken away by one who had.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, down);
    const first = Y.encodeStateAsUpdate(a.e.doc);
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(3, 1)));
    for (const x of [b, c]) (Y.applyUpdate(x.e.doc, first, REMOTE_ORIGIN), x.e.read(base()));
    for (const x of [b, c]) (send(a.e, x.e), x.e.read(base()));
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('put in by two, moved on meanwhile'), [blk(p, 'a1').text, recs(p), all(a.e) === all(c.e)], ['Petr rychle vstane z postele.', [], true]);
    change(a.e, (q) => (blk(q, 'a1').text = 'Petr vstane z postele.'));
    converge(a.e, b.e, c.e);
    eq(n('… taken away: it stays away'), [blk(c.e.read(base()), 'a1').text, recs(c.e.read(base()))], ['Petr vstane z postele.', []]);
  }
  // A device that was offline all the time brings nothing back that was put in and taken away knowingly.
  {
    const three = (edit: (p: Project) => void, away: (p: Project) => void, undo: (p: Project) => void, check: (p: Project) => unknown, exp: unknown, name: string, start?: (p: Project) => void, told = 0) => {
      const { a, b } = pair(ca, cb);
      const c = dev(3);
      if (start) change(a.e, start);
      converge(a.e, b.e, c.e);
      change(b.e, edit);
      send(b.e, c.e);
      c.e.read(base()); // (c is offline from now on)
      change(a.e, away);
      converge(a.e, b.e);
      change(a.e, undo);
      converge(a.e, b.e);
      later(61_000, () => converge(a.e, b.e, c.e));
      const p = c.e.read(base());
      eq(n(`${name} – not brought back`), [check(p), recs(p).length, all(a.e) === all(c.e)], [exp, told, true]);
    };
    const a1 = (p: Project) => blk(p, 'a1').text;
    const sy = (p: Project) => blk(p, 's1').synopsis ?? '';
    three((p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), down, (p) => (blk(p, 'a1').text = 'Petr vstane z postele.'), a1, 'Petr vstane z postele.', 'a word put in and taken away');
    three(syn('Ráno'), sceneDown, (p) => delete blk(p, 's1').synopsis, sy, '', 'a synopsis put in and taken away');
    three(syn('Ráno'), sceneDown, syn('Včera'), sy, 'Včera', 'a synopsis put in and set back', syn('Včera'));
    three((p) => delete blk(p, 's1').synopsis, sceneDown, syn('Včera'), sy, 'Včera', 'a synopsis cleared and written again', syn('Včera'));
    three((p) => (blk(p, 'a1').text = 'Petr zaspal.'), down, (p) => (blk(p, 'a1').text = 'Petr zaspal a spí.'), a1, 'Petr zaspal a spí.', 'an empty paragraph written into and on', (p) => (blk(p, 'a1').text = ''));
    three((p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => (blk(p, 'a2').text = cycleAlt(p, blk(p, 'a2'), 1)!.text), (p) => (blk(p, 'a3').text = 'Prší.'), (p) => [blk(p, 'a2').text, p.alts?.map((x) => x.text)], ['Usne.', ['Jde pomalu k oknu.']], 'an alternate with the edit', (p) => (p.alts = [{ id: 'al1', b: 'a2', type: 'action', text: 'Usne.', at: 1, o: 0 }]));
    three((p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'), (p) => (saveAsAlt(p, blk(p, 'a2')), void (blk(p, 'a2').text = 'Usne.')), (p) => (blk(p, 'a3').text = 'Prší.'), (p) => [blk(p, 'a2').text, p.alts?.map((x) => x.text)], ['Usne.', ['Jde k oknu.']], 'saved as an alternate and written over', undefined, 1);
  }
  // Several devices, each hearing of the others in its own order.
  const four = () => {
    const { a, b } = pair(ca, cb);
    const [c, d] = [dev(3), dev(4)];
    for (const x of [c, d]) (send(a.e, x.e), x.e.read(base()));
    return { a, b, c, d };
  };
  const get = (from: Dev, to: Dev) => (send(from.e, to.e), void to.e.read(base()));
  const quickly = (p: Project) => void (blk(p, 'a1').text = 'Petr rychle vstane z postele.');
  {
    // Two moved it, the edit put into both; one of them moves it on without having heard of that.
    const { a, b, c, d } = four();
    change(b.e, quickly);
    get(b, c);
    change(a.e, down);
    change(d.e, (p) => p.blocks.unshift(p.blocks.splice(1, 1)[0]));
    const da = Y.encodeStateAsUpdate(d.e.doc);
    get(a, b);
    Y.applyUpdate(c.e.doc, da, REMOTE_ORIGIN);
    c.e.read(base());
    get(c, b);
    get(b, c);
    change(d.e, (p) => p.blocks.splice(2, 0, p.blocks.shift()!));
    converge(b.e, c.e, d.e);
    converge(a.e, b.e, c.e, d.e);
    eq(n('put into both copies, one moved on unaware'), [places(a.e.read(base()), 'rychle').length > 0, all(a.e) === all(d.e)], [true, true]);
  }
  {
    // Put in by two at once; the paragraph moved on with one of the two copies, the other one kept meanwhile.
    const { a, b, c } = four();
    change(b.e, quickly);
    get(b, c);
    change(a.e, down);
    const move = Y.encodeStateAsUpdate(a.e.doc);
    for (const x of [b, c]) (Y.applyUpdate(x.e.doc, move, REMOTE_ORIGIN), x.e.read(base()));
    get(c, a);
    get(c, b);
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(3, 1)));
    get(a, b);
    converge(a.e, b.e, c.e);
    eq(n('put in by two, moved on with one of them'), [blk(a.e.read(base()), 'a1').text, recs(a.e.read(base())), all(a.e) === all(c.e)], ['Petr rychle vstane z postele.', [], true]);
  }
  {
    // A synopsis put in, the scene moved on unaware, the device that put it in is gone.
    const { a, b, c } = four();
    change(b.e, syn('Ráno'));
    get(b, c);
    change(a.e, sceneDown);
    get(a, b);
    change(a.e, (p) => p.blocks.unshift(p.blocks.pop()!));
    const put = Y.encodeStateAsUpdate(b.e.doc);
    Y.applyUpdate(a.e.doc, put, REMOTE_ORIGIN);
    a.e.read(base());
    converge(a.e, c.e);
    eq(n('a synopsis put in, the scene moved on unaware'), [blk(a.e.read(base()), 's1').synopsis, all(a.e) === all(c.e)], ['Ráno', true]);
  }
  {
    // One's own text the same as before, a word of someone else's (gone) in the line written over.
    const { a, b, d } = four();
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k zrcadlu.'));
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k oknu.'));
    change(d.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    get(d, b);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    later(61_000, () => converge(a.e, b.e));
    eq(n('typed again, someone else\'s word in it × written over'), [blk(a.e.read(base()), 'a2').text, places(a.e.read(base()), 'pomalu'), all2(a, b)], ['Usne.', ['value blocks a2 text'], true]);
  }
  {
    // … deleted: the record has that word too.
    const { a, b, d } = four();
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde rychle k oknu.'));
    change(d.e, (p) => (blk(p, 'a2').text = 'Jde k oknu pomalu.'));
    get(d, b);
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('someone else\'s word in one\'s own line × deleted'), recs(a.e.read(base())).map((r) => r[3]), ['Jde rychle k oknu pomalu.']);
  }
  {
    // Both moved the scene, one wrote its synopsis, the other one its heading.
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (syn('Ráno')(p), sceneDown(p)));
    change(a.e, (p) => ((blk(p, 's1').text = 'INT. BYT - NOC'), p.blocks.splice(3, 0, p.blocks.shift()!)));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('both moved the scene, a synopsis × its heading'), [places(p, 'Ráno'), JSON.stringify([p.blocks, p.mergeConflicts]).includes('NOC'), all2(a, b)], [['synopsis s1'], true, true]);
  }
  {
    // Two moved the scene at once, the synopsis put into the copy that goes.
    const { a, b, d } = four();
    change(b.e, syn('Ráno'));
    change(a.e, sceneDown);
    change(d.e, (p) => p.blocks.splice(3, 0, p.blocks.shift()!));
    get(a, b);
    get(d, b);
    converge(a.e, b.e, d.e);
    eq(n('two moved the scene, the synopsis in the copy that goes'), [blk(a.e.read(base()), 's1').synopsis, all(a.e) === all(d.e)], ['Ráno', true]);
  }
  {
    // A word put in, taken away knowingly, the paragraph moved on: a device offline all the time brings nothing back.
    const { a, b, c } = four();
    change(b.e, quickly);
    get(b, c);
    change(a.e, down);
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 'a1').text = 'Petr vstane z postele.'));
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(3, 1)));
    converge(a.e, b.e);
    later(61_000, () => converge(a.e, b.e, c.e));
    eq(n('put in, taken away, moved on – not brought back'), [blk(c.e.read(base()), 'a1').text, recs(c.e.read(base())), all(a.e) === all(c.e)], ['Petr vstane z postele.', [], true]);
  }
  {
    // A synopsis shortened (put in by another device), then cleared.
    const { a, b, c } = four();
    change(a.e, syn('Včera'));
    converge(a.e, b.e, c.e);
    change(b.e, syn('Vč'));
    get(b, c);
    change(b.e, (p) => delete blk(p, 's1').synopsis);
    change(a.e, sceneDown);
    converge(a.e, c.e);
    converge(a.e, b.e, c.e);
    eq(n('a synopsis shortened, then cleared'), [['', 'Vč'].includes(blk(a.e.read(base()), 's1').synopsis ?? ''), all(a.e) === all(c.e), blk(a.e.read(base()), 's1').synopsis ?? ''], [true, true, '']);
  }
  // Written, taken back by hand, the line written over: its letters are no part of the new text.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k zrcadlu.'));
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k oknu.'));
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    eq(n('the same text typed again × written over'), [blk(a.e.read(base()), 'a2').text, recs(a.e.read(base())), all2(a, b)], ['Usne.', [], true]);
  }
  // Put in by two, taken away with the paragraph by one who saw only one of them: no record.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, down);
    for (const x of [b, c]) (send(a.e, x.e), x.e.read(base()));
    send(b.e, a.e);
    change(a.e, (p) => drop(p, 'a1'));
    converge(a.e, b.e, c.e);
    eq(n('put in by two, deleted knowingly: no record'), [recs(a.e.read(base())), all(a.e) === all(c.e)], [[], true]);
  }
  // Written, taken back by hand, deleted: nothing to tell.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k zrcadlu.'));
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k oknu.'));
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('the same text typed again × deleted: no record'), recs(a.e.read(base())), []);
  }
  // The deletion comes first, what it knew days later (the device restarted meanwhile).
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    a.out.length = 0;
    change(a.e, (p) => (blk(p, 'b1').text = 'Nikdo není nikde.'));
    change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(2, 1)[0]));
    const us = [...a.out];
    Y.applyUpdate(b.e.doc, us[us.length - 1], REMOTE_ORIGIN);
    eq(n('a deletion nothing is known of yet: nothing told'), [recs(b.e.read(base())), b.e.doc.store.pendingStructs !== null], [[], true]);
    // (It never comes, nobody writes: a day later the device looks by itself and tells, #703.)
    {
      const x = dev(cb + 20, new Map([...b.rows].map(([id, r]) => [id, clone(r)])));
      x.load();
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
      x.e.read(base());
      const due = x.e.concurrent!.paras.nextLook() - Date.now();
      later(Number.isFinite(due) ? due + 1_000 : 0, () => eq(n('… nor a day later: told'), [due > 23 * 3_600_000, recs(x.e.read(base())).length, x.e.concurrent!.paras.nextLook()], [true, 1, Infinity]));
    }
    const w = dev(cb + 10, b.rows);
    later(20 * 3_600_000, () => {
      w.load();
      Y.applyUpdate(w.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
      w.e.read(base());
      converge(a.e, w.e);
    });
    eq(n('what the deletion knew came a day later'), [places(a.e.read(base()), 'pomalu'), all(a.e) === all(w.e)], [['script a2'], true]);
  }
}
// Whole scenes moved in a long script: only what moved is written; the entries let go of still tell a new edit from a seen one.
{
  const [a, b] = [dev(1), dev(2)];
  const big = newProject(Array.from({ length: 3000 }, (_, i) => ({ id: `x${i}`, type: i % 30 ? ('action' as const) : ('scene' as const), text: `Odstavec ${i}.` })));
  a.e.seed(big);
  a.e.pushData(big);
  send(a.e, b.e);
  a.e.read(base());
  b.e.read(base());
  change(b.e, (p) => (blk(p, 'x5').text = 'Odstavec 5 viděný.'));
  converge(a.e, b.e);
  change(b.e, (p) => ((blk(p, 'x7').text = 'Odstavec 7 nový.'), (blk(p, 'x2999').text = 'Odstavec 2999 nový.')));
  change(a.e, (p) => drop(p, 'x7'));
  const t0 = cpuMs();
  change(a.e, (p) => p.blocks.push(...p.blocks.splice(0, 30)));
  change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(p.blocks.length - 30, 30)));
  const took = cpuMs() - t0;
  eq(`two scenes moved over 3000 paragraphs: entries for them only (${a.e.doc.getMap('pd').size})`, a.e.doc.getMap('pd').size <= 61, true);
  eq(`… in under 3 s (${Math.round(took)} ms)`, took < 3000, true);
  change(a.e, (p) => drop(p, 'x5'));
  // … and 6000 paragraphs deleted afterwards.
  for (let j = 0; j < 2; j++) {
    change(a.e, (p) => p.blocks.push(...Array.from({ length: 3000 }, (_, i) => ({ id: `z${j}-${i}`, type: 'action' as const, text: `N${i}` }))));
    change(a.e, (p) => (p.blocks = p.blocks.filter((x) => !x.id.startsWith('z'))));
  }
  converge(a.e, b.e);
  eq('… the entries let go of: the new edit is told, the seen one is not', [recs(a.e.read(base())).map((r) => [r[1], r[3]]), blk(a.e.read(base()), 'x2999').text, all(a.e) === all(b.e)], [[['x7', 'Odstavec 7 nový.']], 'Odstavec 2999 nový.', true]);
}
// Deleted offline without seeing the edit, then the same writer's later edit seen and deleted, then both let go of.
{
  const { a, b } = pair(1, 2);
  change(a.e, (p) => drop(p, 'a2'));
  change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
  change(b.e, (p) => (blk(p, 'a3').text = 'Venku hustě prší.'));
  Y.applyUpdate(a.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN); // (b never reads what a did)
  change(a.e, (p) => drop(p, 'a3'));
  for (let j = 0; j < 2; j++) {
    change(a.e, (p) => p.blocks.push(...Array.from({ length: 3000 }, (_, i) => ({ id: `z${j}-${i}`, type: 'action' as const, text: `N${i}` }))));
    change(a.e, (p) => (p.blocks = p.blocks.filter((x) => !x.id.startsWith('z'))));
  }
  converge(a.e, b.e);
  eq('let go of: the edit not seen is told, whatever else of its writer was seen', recs(b.e.read(base())).map((r) => r[1]), ['a2']);
}
// Marks another device made up: no text goes, no time is taken.
{
  const { a, b } = pair(1, 2);
  change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
  converge(a.e, b.e);
  const evil = dev(666);
  send(a.e, evil.e);
  const pd = evil.e.doc.getMap<string>('pd');
  const [key, raw] = [...pd.entries()][0];
  const good = JSON.parse(raw) as { r: [number, number, number][] };
  evil.e.doc.transact(() => {
    for (let i = 0; i < 2000; i++) pd.set(`w:1:0|666|${i}`, JSON.stringify({ w: [[1, 0, 100_000, 0], [good.r[0][0], good.r[0][1], 5, 0]] }));
    // (An entry that speaks of the characters of the whole document.)
    const a2 = evil.e.blocks.toArray().find((x) => x.get('id') === 'a2')!._item!.id;
    const ids = [[a.e.doc.clientID, 0, Y.getState(a.e.doc.store, a.e.doc.clientID)]];
    for (const m of [key.split('|')[0], `${a2.client}:${a2.clock}`]) pd.set(`${m}|666|999999999`, JSON.stringify({ ...good, i: 'a2', k: {}, r: ids, n: ids }));
  });
  const was = texts(b.e.read(base()));
  change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
  const t0 = cpuMs();
  send(evil.e, b.e);
  for (let i = 0; i < 10; i++) change(b.e, (p) => (blk(p, 'a3').text += '.'));
  change(a.e, (p) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]));
  converge(a.e, b.e);
  const took = cpuMs() - t0;
  eq(`2000 made-up marks: under 3 s (${Math.round(took)} ms)`, took < 3000, true);
  eq('… no text gone', [was.length, places(b.e.read(base()), 'pomalu'), texts(b.e.read(base())).filter((t) => t.startsWith('Petr vstane') || t.startsWith('INT') || t.startsWith('Nikdo')).length], [6, ['script a2'], 3]);
}
// Long offline, many deletions meanwhile: the edit is not lost, no text of the project is kept with them.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const deleted of [false, true]) {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => ((blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (blk(p, 's1').synopsis = 'Ráno')));
    change(a.e, (p) => (deleted ? drop(p, 'a1') : p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0])));
    for (let i = 0; i < 400; i++) change(a.e, (p) => p.blocks.splice(-1, 1, { id: `n${i}`, type: 'action', text: `Nový ${i}.` }));
    eq(`clients ${ca}/${cb}: no text in the map`, [...a.e.doc.getMap<string>('pd').values()].some((v) => /Petr|Nový|post/.test(v)), false);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(`clients ${ca}/${cb}: edited, 400 deletions later, ${deleted ? 'deleted' : 'moved'}`, [blk(p, 'a1')?.text, blk(p, 's1').synopsis, recs(p), all(a.e) === all(b.e)], deleted ? [undefined, 'Ráno', [['deleted', 'a1', 'text', 'Petr rychle vstane z postele.']], true] : ['Petr rychle vstane z postele.', 'Ráno', [], true]);
  }
}
// A whole script deleted in one step: in a moment, and an edit in it is told.
{
  const [a, b] = [dev(1), dev(2)];
  const big = newProject(Array.from({ length: 4000 }, (_, i) => ({ id: `x${i}`, type: i % 20 ? ('action' as const) : ('scene' as const), text: `Odstavec číslo ${i} s nějakým textem.` })));
  a.e.seed(big);
  a.e.pushData(big);
  send(a.e, b.e);
  a.e.read(base());
  b.e.read(base());
  change(b.e, (p) => ((blk(p, 'x7').text += ' A něco navíc.'), (blk(p, 'x3990').text += ' A konec.')));
  const p = clone(a.e.read(base()));
  p.blocks = p.blocks.slice(0, 1);
  const t0 = cpuMs();
  push(a.e, p);
  const took = cpuMs() - t0;
  eq(`4000 paragraphs deleted at once in under 3 s (${Math.round(took)} ms)`, took < 3000, true);
  const bytes = [...a.e.doc.getMap<string>('pd').values()].reduce((n, v) => n + v.length, 0);
  eq(`… the map stays under 800 kB (${bytes} characters)`, bytes < 800_000, true);
  converge(a.e, b.e);
  eq('… and the edits in it are told', recs(b.e.read(base())).map((r) => r[1]).sort(), ['x3990', 'x7']);
  // Another 2000 deletions: the oldest go, the map stays within its limit.
  const q = clone(a.e.read(base()));
  push(a.e, { ...q, blocks: [...q.blocks, ...Array.from({ length: 2000 }, (_, i) => ({ id: `y${i}`, type: 'action' as const, text: `Další ${i}.` }))] });
  const r = clone(a.e.read(base()));
  push(a.e, { ...r, blocks: r.blocks.slice(0, 1) });
  const kinds = [...a.e.doc.getMap('pd').keys()].filter((k) => k.startsWith('z:')).length;
  eq(`… 2000 more: ${a.e.doc.getMap('pd').size} entries, ${kinds} of them let go of`, [a.e.doc.getMap('pd').size - kinds <= 4400, kinds > 1000 && kinds <= 4401], [true, true]);
}
// Found by the independent reading before the merge.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  const same = (a: Dev, b: Dev) => all(a.e) === all(b.e);
  const slowly = (p: Project) => void (blk(p, 'a2').text = 'Jde pomalu k oknu.');
  const note = (s: number, id = 'n1', text = 'Okno do dvora'): Span => ({ s, e: s + 1, k: 'footnote', n: { id, text } }) as Span;
  const write = (e: SyncEngine, marks: Record<string, Span[]>, f?: (p: Project) => void) => {
    const p = clone(e.read(base()));
    f?.(p);
    e.pushBlocks(p.blocks, new Map(p.blocks.map((x) => [x.id, marks[x.id] ?? []])), () => p.alts);
    e.pushData(p);
  };
  const notes = (p: Project) => (p.textMarks ?? []).filter((x) => x.kind === 'footnote').map((x) => `${x.blockId} ${blk(p, x.blockId).text.slice(0, x.end)}`);
  // Written over, told, taken back (merged), written over again before the merge is seen.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    eq(n('written over: told'), recs(a.e.read(base())).map((r) => r[3]), ['Jde pomalu k oknu.']);
    change(a.e, (p) => (blk(p, 'a2').text = 'Jde k oknu.'));
    send(a.e, b.e);
    b.e.read(base());
    eq(n('… taken back: merged'), [blk(b.e.read(base()), 'a2').text, recs(b.e.read(base()))], ['Jde pomalu k oknu.', []]);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('… written over again: told again'), [blk(p, 'a2').text, recs(p).map((r) => r[3]), same(a, b)], ['Usne.', ['Jde pomalu k oknu.'], true]);
  }
  // Emptied (written over), deleted, taken back step by step, each read: told all the time, at last merged.
  for (const now of ['', 'Usne.']) {
    const { a, b } = pair(ca, cb);
    const step = (f: (p: Project) => void) => {
      change(a.e, f);
      converge(a.e, b.e);
      const p = a.e.read(base());
      return [places(p, 'pomalu').length, same(a, b)];
    };
    const text = (t: string) => (p: Project) => void (blk(p, 'a2').text = t);
    const put = (p: Project) => void p.blocks.splice(2, 0, { id: 'a2', type: 'action', text: now });
    change(b.e, slowly);
    const seen = [step(text(now)), step((p) => drop(p, 'a2')), step(put), step((p) => drop(p, 'a2')), step(put), step(text('Jde k oknu.'))];
    eq(n(`${now ? 'written over' : 'emptied'}, deleted, taken back, again and again: always there once`), seen, seen.map(() => [1, true]));
    const p = a.e.read(base());
    eq(n('… at last merged'), [blk(p, 'a2').text, recs(p)], ['Jde pomalu k oknu.', []]);
  }
  // Told, deleted by the user: never told again.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(a.e, (p) => (blk(p, 'a2').text = ''));
    converge(a.e, b.e);
    change(a.e, (p) => {
      const ids = p.mergeConflicts!.map((c) => c.id);
      for (const id of ids) resolveConflict(p, id, 'done');
      deleteConflicts(p, ids);
    });
    converge(a.e, b.e);
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('a record the user deleted stays deleted'), [recs(a.e.read(base())), same(a, b)], [[], true]);
  }
  // … nor by another window of the writer, which reads only then.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(a.e, (p) => (blk(p, 'a2').text = ''));
    send(a.e, b.e); // (kept, not read yet)
    const w = dev(cb + 10, new Map(clone([...b.rows])));
    w.load();
    Y.applyUpdate(w.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
    converge(a.e, b.e);
    const told = recs(a.e.read(base())).length;
    change(a.e, (p) => {
      const ids = p.mergeConflicts!.map((c) => c.id);
      for (const id of ids) resolveConflict(p, id, 'done');
      deleteConflicts(p, ids);
    });
    send(a.e, w.e);
    converge(a.e, b.e, w.e);
    eq(n('a record the user deleted × a window that reads late'), [told, recs(a.e.read(base())), same(a, w)], [1, [], true]);
  }
  // Words taken away between two unread ones: both are there, nothing told.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a1').text = 'Starý Petr vstane z postele.'));
    change(b.e, (q) => (blk(q, 'a1').text = 'Starý Petr vstane z postele. Zívne.'));
    send(b.e, a.e);
    blk(p, 'a1').text = 'Petr z postele.';
    push(a.e, p);
    converge(a.e, b.e);
    const q = a.e.read(base());
    eq(n('words taken away between two unread ones'), [['Starý', 'Zívne'].every((w) => places(q, w).length === 1), same(a, b)], [true, true]);
  }
  // Pushed twice before the read: a collaborator's word stays.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a1').text = 'Petr vstane z velké postele.'));
    send(b.e, a.e);
    for (const t of ['Petr r vstane z postele.', 'Petr ry vstane z postele.', 'Petr rychle vstane z postele.']) {
      blk(p, 'a1').text = t;
      push(a.e, p);
      push(a.e, p);
    }
    converge(a.e, b.e);
    eq(n('typed on beside an unread word'), [blk(a.e.read(base()), 'a1').text, recs(a.e.read(base())), same(a, b)], ['Petr rychle vstane z velké postele.', [], true]);
  }
  // The last text of the one who wrote it, also when it was words taken away.
  for (const [how, away] of [['deleted', (p: Project) => drop(p, 'a2')], ['written over', (p: Project) => void (blk(p, 'a2').text = 'Usne.')]] as const) {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde poma k oknu.'));
    change(a.e, away);
    converge(a.e, b.e);
    eq(n(`written, a part of it taken away × ${how}`), recs(a.e.read(base())).map((r) => r[3]), ['Jde poma k oknu.']);
  }
  // Most of a line taken away: its footnote stays at its word.
  {
    const { a, b } = pair(ca, cb);
    write(a.e, { a1: [note(3)] });
    converge(a.e, b.e);
    write(a.e, { a1: [note(3)] }, (p) => (blk(p, 'a1').text = 'Petr'));
    converge(a.e, b.e);
    eq(n('a footnote at the word that stays'), [notes(a.e.read(base())), notes(b.e.read(base())), same(a, b)], [['a1 Petr'], ['a1 Petr'], true]);
  }
  // A collaborator's word not read yet, taken away with the ones around it.
  for (const [how, f] of [
    ['split', (p: Project) => ((blk(p, 'a1').text = 'Petr vstane'), void p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: 'z postele.' }))],
    ['a selection deleted', (p: Project) => void (blk(p, 'a1').text = 'Petr vstane.')],
  ] as const) {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a1').text = 'Petr vstane z velké postele.'));
    send(b.e, a.e);
    f(p);
    push(a.e, p);
    converge(a.e, b.e);
    eq(n(`an unread word × ${how}`), [places(a.e.read(base()), 'velké').length, same(a, b)], [1, true]);
  }
  // Typed beside an unread word: merged, nothing told.
  {
    const { a, b } = pair(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a1').text = 'Petr vstane z velké postele.'));
    send(b.e, a.e);
    blk(p, 'a1').text = 'Petr rychle vstane z postele.';
    push(a.e, p);
    converge(a.e, b.e);
    eq(n('typed beside an unread word'), [blk(a.e.read(base()), 'a1').text, recs(a.e.read(base()))], ['Petr rychle vstane z velké postele.', []]);
  }
  // The other way round: moved with an edit × written over by the one who did not move it.
  for (const how of ['moved', 'put into the stash'] as const) {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(b.e, (p) => (how === 'moved' ? void p.blocks.unshift(...p.blocks.splice(2, 1)) : stash(p, 'a2')));
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    const text = how === 'moved' ? blk(p, 'a2').text : p.stash?.paras?.[0].text;
    eq(n(`edited and ${how} × written over`), [text, recs(p).map((r) => r[3]), same(a, b)], ['Usne.', ['Jde pomalu k oknu.'], true]);
  }
  // … also what was typed after the move, and joined to a neighbour.
  for (const [how, steps, exp, told] of [
    ['moved, then edited', [(p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1)), slowly], 'Usne.', 'Jde pomalu k oknu.'],
    ['edited, moved, edited', [slowly, (p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1)), (p: Project) => void (blk(p, 'a2').text = 'Jde pomalu k oknu a zpět.')], 'Usne.', 'Jde pomalu k oknu a zpět.'],
    ['edited and joined', [slowly, (p: Project) => ((blk(p, 'a1').text += ` ${blk(p, 'a2').text}`), drop(p, 'a2'))], 'Petr vstane z postele. Usne.', 'Petr vstane z postele. Jde pomalu k oknu.'],
    ['joined, then edited', [(p: Project) => ((blk(p, 'a1').text += ` ${blk(p, 'a2').text}`), drop(p, 'a2')), (p: Project) => void (blk(p, 'a1').text = 'Petr vstane z postele. Jde pomalu k oknu.')], 'Petr vstane z postele. Usne.', 'Petr vstane z postele. Jde pomalu k oknu.'],
    ['moved, its first word changed, moved on', [(p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1)), (p: Project) => void (blk(p, 'a2').text = 'pomalu k oknu.'), (p: Project) => void p.blocks.splice(1, 0, p.blocks.shift()!)], 'Usne.', 'pomalu k oknu.'],
    ['only moved', [(p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1))], 'Usne.', null],
  ] as [string, ((p: Project) => void)[], string, string | null][]) {
    const { a, b } = pair(ca, cb);
    for (const f of steps) change(b.e, f);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(`${how} × written over`), [p.blocks.find((x) => x.text.includes('Usne'))?.text, recs(p).map((r) => r[3]), p.blocks.some((x) => x.text.includes('pomalu')), same(a, b)], [exp, told === null ? [] : [told], false, true]);
  }
  // Taken back, then put into the stash; a footnote of a line written over and put into the stash.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    a.out.length = 0;
    for (const f of [(p: Project) => void (blk(p, 'a2').text = ''), (p: Project) => void (blk(p, 'a2').text = 'Jde k oknu.'), (p: Project) => stash(p, 'a2')]) change(a.e, f);
    deliver(a, b, 'queued');
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('taken back, then put into the stash'), [p.stash?.paras?.map((x) => x.text), recs(p), same(a, b)], [['Jde pomalu k oknu.'], [], true]);
  }
  {
    const { a, b } = pair(ca, cb);
    write(b.e, { a2: [note(2)] });
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    change(a.e, (p) => stash(p, 'a2'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('only a footnote × written over and put into the stash'), [JSON.stringify([p.stash, p.mergeConflicts]).split('dvora').length - 1, same(a, b)], [1, true]);
  }
  // Words and a footnote × cleared, taken back and put into the stash; the footnote's record goes when the line is back.
  {
    const { a, b } = pair(ca, cb);
    write(b.e, { a2: [note(5)] }, slowly);
    a.out.length = 0;
    for (const f of [(p: Project) => void (blk(p, 'a2').text = ''), (p: Project) => void (blk(p, 'a2').text = 'Jde k oknu.'), (p: Project) => stash(p, 'a2')]) change(a.e, f);
    deliver(a, b, 'queued');
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('words with a footnote × cleared, taken back, put into the stash'), [p.stash?.paras?.[0].text, JSON.stringify([p.stash, p.mergeConflicts]).split('dvora').length - 1, recs(p), same(a, b)], ['Jde pomalu k oknu.', 1, [], true]);
  }
  for (const words of [false, true]) {
    const { a, b } = pair(ca, cb);
    write(b.e, { a2: [note(words ? 5 : 2)] }, words ? slowly : undefined);
    change(a.e, (p) => (blk(p, 'a2').text = ''));
    converge(a.e, b.e);
    eq(n('a footnote of a cleared line: told'), places(a.e.read(base()), 'dvora'), ['deleted footnote n1 text']);
    change(a.e, (p) => (blk(p, 'a2').text = 'Jde k oknu.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(`… taken back${words ? ' with its words' : ''}: it stands there, no record`), [blk(p, 'a2').text, notes(p).length, recs(p), same(a, b)], [words ? 'Jde pomalu k oknu.' : 'Jde k oknu.', 1, [], true]);
  }
  // Cleared, taken back and put into the stash; a third device has merged it there before its writer is back.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, slowly);
    send(b.e, c.e);
    c.e.read(base());
    a.out.length = 0;
    for (const f of [(p: Project) => void (blk(p, 'a2').text = ''), (p: Project) => void (blk(p, 'a2').text = 'Jde k oknu.'), (p: Project) => stash(p, 'a2')]) change(a.e, f);
    for (const u of a.out) Y.applyUpdate(c.e.doc, u, REMOTE_ORIGIN);
    converge(a.e, c.e);
    send(a.e, b.e);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('taken back into the stash, merged by a third one first'), [p.stash?.paras?.map((x) => x.text), recs(p), same(a, b)], [['Jde pomalu k oknu.'], [], true]);
  }
  // Written on into the moved one while the other device puts its new text there: both are there, the line in the list.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, slowly);
    change(b.e, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    send(b.e, a.e);
    a.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu a zpět.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('written on while the new text was put there'), [blk(p, 'a2').text.includes('Usne.'), blk(p, 'a2').text.includes('a zpět'), recs(p).map((r) => r[3]), same(a, b)], [true, true, ['Jde pomalu k oknu.'], true]);
  }
  // Written over with other values × only moved: the values go with the text.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => Object.assign(blk(p, 's2'), { text: 'Jinde', type: 'note', color: 'red', synopsis: 'Večer' }));
    change(b.e, (p) => p.blocks.unshift(...p.blocks.splice(4, 1)));
    converge(a.e, b.e);
    const p = a.e.read(base());
    const x = blk(p, 's2');
    eq(n('written over with its type, colour and synopsis × moved'), [p.blocks[0].id, x.text, x.type, x.color, x.synopsis, recs(p), same(a, b)], ['s2', 'Jinde', 'note', 'red', 'Večer', [], true]);
  }
  // The new text put into the moved one by two devices at once: once, nothing told.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    send(b.e, a.e);
    send(b.e, c.e);
    a.e.read(base());
    c.e.read(base());
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('the new text put there by two at once'), [blk(p, 'a2').text, recs(p), same(a, b), same(a, c)], ['Usne.', [], true, true]);
  }
  // A footnote on a word written there × written over (or taken back) and put into the stash, read after it all.
  for (const spot of [5, 2]) for (const [how, then] of [['written over', 'Usne.'], ['taken back', 'Jde k oknu.']] as const) {
    for (const third of [false, true]) {
      for (const mode of ['at once', 'queued'] as Mode[]) {
        const { a, b } = pair(ca, cb);
        const c = dev(7);
        send(a.e, c.e);
        c.e.read(base());
        if (third) {
          change(b.e, slowly);
          send(b.e, c.e);
          c.e.read(base());
          write(b.e, { a2: [note(spot)] });
        } else write(b.e, { a2: [note(spot)] }, slowly);
        a.out.length = 0;
        for (const f of [(p: Project) => void (blk(p, 'a2').text = ''), (p: Project) => void (blk(p, 'a2').text = then), (p: Project) => stash(p, 'a2')]) change(a.e, f);
        if (third) {
          for (const u of a.out) Y.applyUpdate(c.e.doc, u, REMOTE_ORIGIN);
          converge(a.e, c.e);
        }
        deliver(a, b, mode);
        converge(a.e, b.e, c.e);
        const p = a.e.read(base());
        const at = [...(p.stash?.paras ?? []).flatMap((x) => (x.fm ?? []).filter((m) => m.n).map((m) => `${x.text.slice(0, m.e)} ${m.n!.text}`)), ...(p.mergeConflicts ?? []).filter((x) => x.place?.col === 'footnote').map((x) => `${x.id} ${x.kept} ${x.other}`)];
        if (at.length !== 1) console.log(`     ${JSON.stringify(at)}`);
        eq(n(`a word and a footnote at ${spot} × ${how}, put into the stash, ${mode}${third ? ', a third one first' : ''}`), [at.length, places(p, 'pomalu').length, same(a, b)], [1, 1, true]);
      }
    }
  }
  // Only a footnote, or a new text of one, × the line written over, then deleted or put into the stash.
  for (const [how, f] of [['deleted', (p: Project) => drop(p, 'a2')], ['put into the stash', (p: Project) => stash(p, 'a2')], ['left there', () => undefined]] as const) {
    for (const mode of ['at once', 'queued'] as Mode[]) {
      const { a, b } = pair(ca, cb);
      write(b.e, { a2: [note(2)] });
      a.out.length = 0;
      change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
      change(a.e, f);
      deliver(a, b, mode);
      converge(a.e, b.e);
      const p = a.e.read(base());
      const [at, told] = [JSON.stringify([p.stash, p.textMarks]).split('dvora').length - 1, places(p, 'dvora').length];
      eq(n(`only a footnote × written over, ${how}, ${mode}`), [at + told, how === 'deleted' ? told : 1, same(a, b)], [1, 1, true]);
    }
  }
  {
    const { a, b } = pair(ca, cb);
    write(a.e, { a2: [note(2, 'n1', 'Starý text')] });
    converge(a.e, b.e);
    write(b.e, { a2: [note(2, 'n1', 'Okno do dvora')] });
    change(a.e, (p) => {
      stash(p, 'a2');
      p.stash!.paras[0].fm = [{ s: 2, e: 3, k: 'footnote', n: { id: 'n1', text: 'Starý text' } }] as never;
    });
    change(a.e, (p) => (p.stash!.paras[0].text = 'Jde k oknu a stojí.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('a new text of a footnote × put into the stash and edited there'), [JSON.stringify(p.stash).includes('dvora') || places(p, 'dvora').length === 1, same(a, b)], [true, true]);
  }
  // The writer goes on right after characters the other ones have read; a third device merges it into the stash.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k oknu. A'));
    converge(a.e, b.e, c.e);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde k oknu. A stojí.'));
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => (blk(p, 'a2').text = 'Jde rychle k oknu. A'));
    change(a.e, (p) => stash(p, 'a2'));
    converge(a.e, c.e);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('gone on after read characters, put into the stash by a third one'), [p.stash?.paras?.map((x) => x.text), recs(p), same(a, b)], [['Jde rychle k oknu. A stojí.'], [], true]);
  }
  // A third device put a part of the edit into the stash; its writer wrote more since.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, slowly);
    send(b.e, c.e);
    c.e.read(base());
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu a zpět.'));
    a.out.length = 0;
    for (const f of [(p: Project) => void (blk(p, 'a2').text = ''), (p: Project) => void (blk(p, 'a2').text = 'Jde k oknu.'), (p: Project) => stash(p, 'a2')]) change(a.e, f);
    for (const u of a.out) Y.applyUpdate(c.e.doc, u, REMOTE_ORIGIN);
    converge(a.e, c.e);
    deliver(a, b, 'queued');
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('a part of it put into the stash by a third one, more written since'), [p.stash?.paras?.[0].text, places(p, 'a zpět').length, same(a, b)], ['Jde pomalu k oknu.', 1, true]);
  }
  // Only a footnote, the line cleared (told), then deleted: its text alone is told.
  {
    const { a, b } = pair(ca, cb);
    write(b.e, { a2: [note(2)] });
    change(a.e, (p) => (blk(p, 'a2').text = ''));
    converge(a.e, b.e);
    change(a.e, (p) => drop(p, 'a2'));
    converge(a.e, b.e);
    eq(n('only a footnote × cleared, then deleted'), [recs(a.e.read(base())).map((r) => r.slice(0, 2)), same(a, b)], [[['deleted', 'n1']], true]);
  }
  // Tab to a parenthetical while a collaborator's edit is not read yet; back, with a space after the bracket.
  for (const [was, now, theirs, exp] of [['Jde k oknu.', '(Jde k oknu.)', 'Jde pomalu k oknu.', '(Jde pomalu k oknu.)'], ['(tiše) ', 'tiše', '(velmi tiše) ', 'velmi tiše ']] as const) {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => (blk(p, 'a2').text = was));
    converge(a.e, b.e);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (blk(q, 'a2').text = theirs));
    send(b.e, a.e);
    blk(p, 'a2').text = now;
    push(a.e, p);
    converge(a.e, b.e);
    const q = a.e.read(base());
    eq(n(`the brackets of „${now}“ over an unread edit`), [blk(q, 'a2').text.trim(), recs(q), same(a, b)], [exp.trim(), [], true]);
  }
  // The new text put there already and typed on: a third device that reads late leaves it as it is.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, slowly);
    change(b.e, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    send(a.e, c.e);
    c.e.read(base());
    send(b.e, c.e); // (kept, not read yet)
    converge(a.e, b.e);
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne. A chrápe.'));
    send(a.e, c.e);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('moved with an edit × written over, a third one reads late'), [blk(p, 'a2').text, recs(p).map((r) => r[3]), same(a, c)], ['Usne. A chrápe.', ['Jde pomalu k oknu.'], true]);
  }
  // Put into the stash's text by a third device already: nothing for the one who wrote it to tell.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    change(b.e, slowly);
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => (blk(p, 'a2').text = 'Jde k oknu a stojí.'));
    change(a.e, (p) => stash(p, 'a2'));
    converge(a.e, c.e);
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('put into the stash by a third one already'), [p.stash?.paras?.map((x) => x.text), recs(p), same(a, b)], [['Jde pomalu k oknu a stojí.'], [], true]);
  }
  // A footnote on words two devices put in at once: on the ones that stay.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(7);
    send(a.e, c.e);
    c.e.read(base());
    write(b.e, { a2: [note(5)] }, slowly);
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => p.blocks.unshift(...p.blocks.splice(2, 1)));
    send(a.e, b.e);
    send(a.e, c.e);
    b.e.read(base());
    c.e.read(base());
    converge(a.e, b.e, c.e);
    const p = a.e.read(base());
    eq(n('a footnote on words put in twice'), [blk(p, 'a2').text, notes(p), recs(p), same(a, b)], ['Jde pomalu k oknu.', ['a2 Jde po'], [], true]);
  }
  // Two moved it at once, their synopses differ: one there, the other one told.
  {
    const { a, b } = pair(ca, cb);
    for (const [d, v] of [[a, 'Tam'], [b, 'Zde']] as const) {
      change(d.e, (p) => (blk(p, 's2').synopsis = v));
      change(d.e, (p) => p.blocks.unshift(...p.blocks.splice(4, 2)));
    }
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('two moved the scene, each with its synopsis'), [[blk(p, 's2').synopsis, ...(p.mergeConflicts ?? []).map((x) => x.other)].sort(), same(a, b)], [['Tam', 'Zde'], true]);
  }
}
// A text too long for one record is told in parts.
{
  const { a, b } = pair(1, 2);
  const long = 'Dlouhý text odstavce. '.repeat(900);
  change(a.e, (p) => (blk(p, 'a2').text = long));
  converge(a.e, b.e);
  change(b.e, (p) => (blk(p, 'a2').text = `${long.slice(0, 18000)}POMALU${long.slice(18000)}`));
  change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
  converge(a.e, b.e);
  const p = a.e.read(base());
  eq('a long text written over: told in parts', [blk(p, 'a2').text, recs(p).length, recs(p).filter((r) => String(r[3]).includes('POMALU')).length], ['Usne.', 2, 1]);
}
// Whole characters only, also in what is said of a paragraph that went (#614): 😀 and 😁 have the same first half.
{
  const BAD = /[\ud800-\udfff]|\ufffd/u;
  const told = (p: Project) => recs(p).map((r) => String(r[3]));
  for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
    const n = (s: string) => `clients ${ca}/${cb}, emoji: ${s}`;
    const start = (text: string) => {
      const { a, b } = pair(ca, cb);
      change(a.e, (p) => (blk(p, 'a2').text = text));
      converge(a.e, b.e);
      return { a, b };
    };
    {
      const { a, b } = start('Jde 😀 k oknu 😁.');
      change(b.e, (p) => (blk(p, 'a2').text = 'Jde 😁 k oknu 😁.'));
      change(a.e, (p) => {
        blk(p, 'a2').text = 'Jde 😀';
        p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: ' k oknu 😁.' });
      });
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n('replaced × split right after it'), [blk(p, 'a2').text, blk(p, 'n1').text, recs(p), all(a.e) === all(b.e)], ['Jde 😁', ' k oknu 😁.', [], true]);
      const e = Object.values(a.e.doc.getMap<string>('pd').toJSON() as Record<string, string>).map((x) => JSON.parse(x) as { r?: number[][] });
      eq(n('… the entry counts both halves'), e.some((x) => x.r?.reduce((o, r) => o + r[2], 0) === 'Jde 😀 k oknu 😁.'.length), true);
    }
    {
      const { a, b } = start('Jde 😀 k oknu.');
      // (The first half of the emoji at the split is the same in both paragraphs.)
      change(b.e, (p) => (blk(p, 'a2').text = 'Jde 😀 rychle k oknu.'));
      change(a.e, (p) => {
        blk(p, 'a2').text = 'Jde 😁';
        p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: '😀 k oknu.' });
      });
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n('split before an emoji, another one with the same half typed there'), [blk(p, 'a2').text, blk(p, 'n1').text, recs(p), all(a.e) === all(b.e)], ['Jde 😁', '😀 rychle k oknu.', [], true]);
      // (Both halves of it went to the new paragraph, one after the other.)
      const x = Object.values(a.e.doc.getMap<string>('pd').toJSON() as Record<string, string>).map((v) => JSON.parse(v) as { a?: number; n?: number[][] }).find((v) => v.a && v.n);
      const ids = (x?.n ?? []).flatMap(([c, k, l]) => Array.from({ length: l }, (_, i) => [c, k + i]));
      eq(n('… both halves of it in the entry'), [ids.length, ids[4]?.[0] === ids[5]?.[0] && ids[4]?.[1] + 1 === ids[5]?.[1]], ['Jde 😀 k oknu.'.length, true]);
    }
    {
      // Written over a deletion not read yet: only the changed emoji, whole, goes where the paragraph went.
      const { a, b } = start('Jde 😀 k oknu.');
      const p = clone(b.e.read(base()));
      change(a.e, (q) => q.blocks.splice(1, 2, q.blocks[2], q.blocks[1], { id: 'x', type: 'action', text: 'Ticho.' }));
      change(a.e, (q) => q.blocks.splice(1, 0, q.blocks.splice(4, 1)[0]));
      send(a.e, b.e);
      blk(p, 'a2').text = 'Jde 😁 k oknu.';
      push(b.e, p);
      converge(a.e, b.e);
      const q = a.e.read(base());
      eq(n('replaced in a paragraph moved, not read yet'), [blk(q, 'a2').text, recs(q), all(a.e) === all(b.e)], ['Jde 😁 k oknu.', [], true]);
      const w = clone(b.e.read(base()));
      change(a.e, (r) => drop(r, 'a2'));
      send(a.e, b.e);
      blk(w, 'a2').text = 'Jde 😀 k oknu.';
      push(b.e, w);
      converge(a.e, b.e);
      eq(n('… deleted, not read yet'), told(a.e.read(base())), ['Jde 😀 k oknu.']);
    }
    {
      // … joined to the one before, not read yet: the emoji is replaced there.
      const { a, b } = start('Jde 😀 k oknu.');
      const p = clone(b.e.read(base()));
      change(a.e, (q) => {
        blk(q, 'a1').text += ' Jde 😀 k oknu.';
        drop(q, 'a2');
      });
      send(a.e, b.e);
      blk(p, 'a2').text = 'Jde 😁 k oknu.';
      push(b.e, p);
      converge(a.e, b.e);
      const q = a.e.read(base());
      eq(n('replaced in a paragraph joined, not read yet'), [blk(q, 'a1').text, recs(q), all(a.e) === all(b.e)], ['Petr vstane z postele. Jde 😁 k oknu.', [], true]);
    }
    {
      // Longer than one record: the parts end with whole characters, nothing is left out.
      const { a, b } = start('Jde k oknu.');
      const long = `${'x'.repeat(16_383)}😀${'y'.repeat(16_383)}😁konec`;
      change(b.e, (p) => (blk(p, 'a2').text = long));
      change(a.e, (p) => drop(p, 'a2'));
      converge(a.e, b.e);
      const parts = told(a.e.read(base()));
      eq(n('a long text told in parts'), [parts.length, parts.some((x) => BAD.test(x)), parts.sort((x, y) => long.indexOf(x) - long.indexOf(y)).join('') === long], [3, false, true]);
    }
    {
      // The name of a long scene.
      const { a, b } = start('Jde k oknu.');
      change(a.e, (p) => (blk(p, 's1').text = `${'S'.repeat(58)}😀${'T'.repeat(19)}😁 KONEC`));
      converge(a.e, b.e);
      change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
      change(a.e, (p) => drop(p, 'a2'));
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n('the scene named in a record'), [placeLabel(p, p.mergeConflicts![0]), BAD.test(Object.values(p.mergeConflicts![0].place ?? {}).join(' ')), p.mergeConflicts!.length], [`Akce ve scéně „${'S'.repeat(58)}…“ · text`, false, 1]);
    }
    {
      // An alternate with half of an emoji (from a file): the script holds „\ufffd“ in its place, it is the same text.
      const { a, b } = start('Jde k oknu.');
      change(a.e, (p) => (p.alts = [{ id: 'al1', b: 'a2', type: 'action', text: 'Usne \ud83d.', at: 1, o: 0 }]));
      converge(a.e, b.e);
      change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
      change(a.e, (p) => {
        const v = cycleAlt(p, blk(p, 'a2'), 1)!;
        blk(p, 'a2').text = v.text;
      });
      converge(a.e, b.e);
      const p = a.e.read(base());
      eq(n('swapped for an alternate with half of one'), [blk(p, 'a2').text, p.alts?.map((x) => x.text), recs(p)], ['Usne \ufffd.', ['Jde pomalu k oknu.'], []]);
    }
  }
}
// Split by two people at once: the end of it stays in one of the two new paragraphs, whatever is written there (#577).
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const [name, x, y] of [['at two places', 4, 11], ['at one place', 11, 11]] as const) {
    const { a, b } = pair(ca, cb);
    const text = 'Petr vstane z postele.';
    const split = (e: SyncEngine, at: number, id: string, word: string) =>
      change(e, (p) => {
        blk(p, 'a1').text = text.slice(0, at);
        p.blocks.splice(2, 0, { id, type: 'action', text: text.slice(at).trim() + word });
      });
    split(a.e, x, 'n1', '');
    split(b.e, y, 'n2', ' POMALU');
    converge(a.e, b.e);
    const p = a.e.read(base());
    const now = p.blocks.filter((k) => ['a1', 'n1', 'n2'].includes(k.id)).map((k) => k.text).join(' ');
    const times = (w: string) => now.split(w).length - 1;
    eq(`clients ${ca}/${cb}: split by two at once ${name}`, [['Petr', 'vstane', 'z postele.', 'POMALU'].map(times), recs(p), all(a.e) === all(b.e)], [[1, 1, 1, 1], [], true]);
  }
}
// The same text taken elsewhere by two people at once and more done with it: it stays once, never nowhere (#577).
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  const set = (e: SyncEngine, ...list: string[]) => list.forEach((t) => change(e, (p) => (blk(p, 'a2').text = t)));
  const T = 'Jde k oknu.';
  const splitJoin = (e: SyncEngine, at: number, id: string) => {
    change(e, (p) => {
      blk(p, 'a2').text = T.slice(0, at);
      p.blocks.splice(3, 0, { id, type: 'action', text: T.slice(at) });
    });
    change(e, (p) => {
      drop(p, id);
      blk(p, 'a2').text = T;
    });
  };
  const both = (name: string, x: (e: SyncEngine) => void, y: (e: SyncEngine) => void) => {
    const { a, b } = pair(ca, cb);
    x(a.e);
    y(b.e);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(name), [texts(p), recs(p), all(a.e) === all(b.e)], [texts(base()), [], true]);
  };
  both('cleared and taken back by both', (e) => set(e, '', T), (e) => set(e, '', T));
  both('split and joined again by both', (e) => splitJoin(e, 3, 'n1'), (e) => splitJoin(e, 5, 'n2'));
  both('cleared and taken back × split and joined', (e) => set(e, '', T), (e) => splitJoin(e, 5, 'n2'));
  // The first part goes on after the split.
  const S = 'Petr vstane z postele.';
  const cutAt = (e: SyncEngine, at: number, id: string) =>
    change(e, (p) => {
      blk(p, 'a1').text = S.slice(0, at);
      p.blocks.splice(2, 0, { id, type: 'action', text: S.slice(at).trim() });
    });
  for (const [name, f] of [
    ['moved', (p: Project) => void p.blocks.splice(4, 0, p.blocks.splice(1, 1)[0])],
    ['joined to the one before', (p: Project) => {
      blk(p, 's1').text += ` ${blk(p, 'a1').text}`;
      drop(p, 'a1');
    }],
    ['deleted', (p: Project) => drop(p, 'a1')],
  ] as const) {
    const { a, b } = pair(ca, cb);
    cutAt(a.e, 4, 'n1');
    change(a.e, f);
    cutAt(b.e, 11, 'n2');
    converge(a.e, b.e);
    const p = a.e.read(base());
    const now = [...texts(p), ...recs(p).map((r) => String(r[3]))].join(' ');
    eq(n(`split by two, the first part ${name}`), [now.split('postele').length - 1, now.split('vstane').length - 1, all(a.e) === all(b.e)], [1, 1, true]);
  }
  // Written over here; joined twice and split there: what came with the joins stays.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => {
      blk(p, 'a2').text += ' Venku prší.';
      drop(p, 'a3');
    });
    change(b.e, (p) => {
      blk(p, 'a1').text += ' Jde k oknu. Venku prší.';
      drop(p, 'a2');
    });
    change(b.e, (p) => {
      blk(p, 'a1').text = 'Petr vstane z postele. Jde k';
      p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: ' oknu. Venku prší.' });
    });
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    const now = [...texts(p), ...recs(p).map((r) => String(r[3]))].join(' ');
    eq(n('written over × joined with the next one, joined and split'), [now.includes('prší'), now.includes('Usne.'), all(a.e) === all(b.e)], [true, true, true]);
  }
  // Written over here; there the next one joined to it, split, joined again and all of it to the one before.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => {
      blk(p, 'a2').text += 'Venku prší.';
      drop(p, 'a3');
    });
    change(b.e, (p) => {
      blk(p, 'a2').text = 'Jde ';
      p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: 'k oknu.Venku prší.' });
    });
    change(b.e, (p) => {
      blk(p, 'a2').text = 'Jde k oknu.Venku prší.';
      drop(p, 'n1');
    });
    change(b.e, (p) => {
      blk(p, 'a1').text += 'Jde k oknu.Venku prší.';
      drop(p, 'a2');
    });
    change(a.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    const now = [...texts(p), ...recs(p).map((r) => String(r[3]))].join(' ');
    eq(n('written over × joined, split, joined again and joined to the one before'), [now.includes('prší'), now.includes('Usne.'), all(a.e) === all(b.e)], [true, true, true]);
  }
  // Cleared by both, both know it, taken back by both at once.
  {
    const { a, b } = pair(ca, cb);
    set(a.e, '');
    set(b.e, '');
    converge(a.e, b.e);
    set(a.e, T);
    set(b.e, T);
    converge(a.e, b.e);
    eq(n('cleared by both, read, taken back by both'), [blk(a.e.read(base()), 'a2').text, all(a.e) === all(b.e)], [T, true]);
  }
  // The longer end put into the stash, back and shortened there: the other one is never taken away, also after a start.
  {
    const { a, b } = pair(ca, cb);
    cutAt(a.e, 4, 'n1');
    change(a.e, (p) => stash(p, 'n1'));
    cutAt(b.e, 11, 'n2');
    converge(a.e, b.e);
    change(a.e, (p) => {
      p.blocks.splice(2, 0, { id: 'n1', type: 'action', text: p.stash!.paras[0].text });
      p.stash = { items: [], paras: [] } as never;
    });
    change(a.e, (p) => (blk(p, 'n1').text = 'vstane'));
    converge(a.e, b.e);
    const c = dev(3);
    send(a.e, c.e);
    converge(a.e, b.e, c.e);
    change(c.e, (p) => (blk(p, 'a3').text = 'Venku leje.'));
    converge(a.e, b.e, c.e);
    eq(n('the last copy of the end stays'), [texts(c.e.read(base())).join(' ').split('postele').length - 1, all(a.e) === all(c.e)], [1, true]);
  }
  // A word deleted in one end, a footnote on it in the other one: both stay.
  {
    const { a, b } = pair(ca, cb);
    cutAt(a.e, 4, 'n1');
    change(a.e, (p) => (blk(p, 'n1').text = 'vstane z.'));
    cutAt(b.e, 11, 'n2');
    const p = clone(b.e.read(base()));
    p.textMarks = [{ blockId: 'n2', start: 8, end: 9, kind: 'footnote', note: { id: 'fn1', text: 'Dubové.' } }];
    b.e.pushBlocks(p.blocks, groupMarks(p.textMarks), () => p.alts);
    b.e.pushData(p);
    converge(a.e, b.e);
    const q = a.e.read(base());
    eq(n('a footnote in the other end'), [q.textMarks?.map((m) => m.note?.text), all(a.e) === all(b.e)], [['Dubové.'], true]);
  }
  // Split and joined again, a footnote written on a character of the end; the other one splits it: it stays on it.
  {
    const { a, b } = pair(ca, cb);
    splitJoin(a.e, 5, 'n1');
    const p = clone(a.e.read(base()));
    const at = T.length - 2;
    p.textMarks = [{ blockId: 'a2', start: at, end: at + 1, kind: 'footnote', note: { id: 'fn1', text: 'Dubové.' } }];
    a.e.pushBlocks(p.blocks, groupMarks(p.textMarks), () => p.alts);
    a.e.pushData(p);
    change(b.e, (x) => {
      blk(x, 'a2').text = T.slice(0, 3);
      x.blocks.splice(3, 0, { id: 'n2', type: 'action', text: T.slice(3) });
    });
    converge(a.e, b.e);
    const q = a.e.read(base());
    eq(n('a footnote on a character joined again'), [q.textMarks?.map((m) => [m.note?.text, blk(q, m.blockId).text.slice(m.start, m.end)]), all(a.e) === all(b.e)], [[['Dubové.', T[T.length - 2]]], true]);
  }
  // The same, more of it taken there: it stays where it was written.
  {
    const { a, b } = pair(ca, cb);
    splitJoin(a.e, 3, 'n1');
    const p = clone(a.e.read(base()));
    const at = T.length - 2;
    p.textMarks = [{ blockId: 'a2', start: at, end: at + 1, kind: 'footnote', note: { id: 'fn1', text: 'Dubové.' } }];
    a.e.pushBlocks(p.blocks, groupMarks(p.textMarks), () => p.alts);
    a.e.pushData(p);
    change(b.e, (x) => {
      blk(x, 'a2').text = T.slice(0, 5);
      x.blocks.splice(3, 0, { id: 'n2', type: 'action', text: T.slice(5) });
    });
    converge(a.e, b.e);
    const q = a.e.read(base());
    eq(n('a footnote on a character joined again, the other end goes'), [q.textMarks?.map((m) => [m.note?.text, blk(q, m.blockId).text.slice(m.start, m.end)]), all(a.e) === all(b.e)], [[['Dubové.', T[T.length - 2]]], true]);
  }
  // Two splits read by a third one before a word both of them had taken along: the end is there once.
  {
    const { a, b } = pair(ca, cb);
    const [c, d] = [dev(3), dev(4)];
    for (const x of [c, d]) {
      send(a.e, x.e);
      x.e.read(base());
    }
    change(c.e, (p) => (blk(p, 'a2').text = 'Jde k velkému oknu.'));
    for (const x of [a, b]) {
      send(c.e, x.e);
      x.e.read(base());
    }
    const seen = [a, b].map((x) => x.out.length);
    [a, b].forEach((x, i) =>
      change(x.e, (p) => {
        const t = blk(p, 'a2').text;
        blk(p, 'a2').text = t.slice(0, 3 + 2 * i);
        p.blocks.splice(3, 0, { id: `n${i}`, type: 'action', text: t.slice(3 + 2 * i) });
      }));
    [a, b].forEach((x, i) => x.out.slice(seen[i]).forEach((u) => Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN)));
    d.e.read(base());
    send(c.e, d.e);
    eq(n('two splits before a word they took along'), [texts(d.e.read(base())).join(' ').split('oknu').length - 1, texts(d.e.read(base())).join(' ').split('velkému').length - 1], [1, 1]);
  }
  // Split here and its first part deleted; split by the other one: the end is there once at the first read.
  {
    const { a, b } = pair(ca, cb);
    cutAt(a.e, 4, 'n1');
    change(a.e, (p) => drop(p, 'a1'));
    cutAt(b.e, 11, 'n2');
    send(b.e, a.e);
    eq(n('split by two, the first part deleted: at the first read'), texts(a.e.read(base())).join(' ').split('postele').length - 1, 1);
    converge(a.e, b.e);
    eq(n('… and then'), [texts(a.e.read(base())).join(' ').split('postele').length - 1, all(a.e) === all(b.e)], [1, true]);
  }
  // Split by two; one has read the other's end, which took more, and deletes what is left of the paragraph; there it
  // is joined again meanwhile: the end is told.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => {
      blk(p, 'a2').text = T.slice(0, 3);
      p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: T.slice(3) });
    });
    change(b.e, (p) => {
      blk(p, 'a2').text = T.slice(0, 1);
      p.blocks.splice(3, 0, { id: 'n2', type: 'action', text: T.slice(1) });
    });
    send(b.e, a.e);
    a.e.read(base());
    change(a.e, (p) => drop(p, 'a2'));
    change(b.e, (p) => {
      drop(p, 'n2');
      blk(p, 'a2').text = T;
    });
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('the end joined again in a paragraph deleted there'), [[...texts(p), ...recs(p).map((r) => String(r[3]))].join(' ').includes('oknu'), all(a.e) === all(b.e)], [true, true]);
  }
  // Cleared, put into the stash there; a third one put the clearing into the stash; then taken back here.
  {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    set(b.e, '');
    send(b.e, c.e);
    c.e.read(base());
    change(a.e, (p) => stash(p, 'a2'));
    send(a.e, c.e);
    eq(n('a clearing put into the stash by a third one'), c.e.read(base()).stash?.paras.map((x) => x.text), ['']);
    set(b.e, T);
    converge(a.e, b.e, c.e);
    const p = b.e.read(base());
    eq(n('taken back, the older clearing in the stash already'), [places(p, 'oknu').length > 0, all(a.e) === all(b.e), all(b.e) === all(c.e)], [true, true, true]);
  }
  // Written over here; there the next one joined to it (read here), then moved: what was joined stays in the script.
  {
    const { a, b } = pair(ca, cb);
    change(a.e, (p) => {
      blk(p, 'a2').text += 'Venku prší.';
      drop(p, 'a3');
    });
    change(b.e, (p) => (blk(p, 'a2').text = 'Usne.'));
    send(a.e, b.e);
    b.e.read(base());
    change(a.e, (p) => void p.blocks.unshift(...p.blocks.splice(2, 1)));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n('written over, joined to, read, moved'), [blk(p, 'a2').text, all(a.e) === all(b.e)], [ca < cb ? 'Venku prší.Usne.' : 'Usne.Venku prší.', true]);
  }
  // Split and joined again, then written over or a word of it deleted: what was taken away never comes back.
  const back2 = (e: SyncEngine) => splitJoin(e, 3, 'n1');
  const zpet = (e: SyncEngine) => (set(e, ''), set(e, T));
  for (const [name, first, then, there] of [
    ['split, joined, written over × stashed', back2, 'Usne.', (p: Project) => stash(p, 'a2')],
    ['split, joined, written over × moved', back2, 'Usne.', (p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1))],
    ['cleared, taken back, written over × moved', zpet, 'Usne.', (p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1))],
    ['split, joined, a word deleted × moved', back2, 'Jde k.', (p: Project) => void p.blocks.unshift(...p.blocks.splice(2, 1))],
    ['split, joined, a word deleted × stashed', back2, 'Jde k.', (p: Project) => stash(p, 'a2')],
  ] as const) {
    const { a, b } = pair(ca, cb);
    first(a.e);
    set(a.e, then);
    change(b.e, there);
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(name), [[...p.blocks, ...(p.stash?.paras ?? [])].find((x) => x.id === 'a2')?.text, all(a.e) === all(b.e)], [then, true]);
  }
  // Nothing changed in the end; moved there and then put into the stash: the text is there once.
  for (const [name, f] of [['split, joined', back2], ['cleared, taken back', zpet]] as const) {
    const { a, b } = pair(ca, cb);
    f(a.e);
    change(b.e, (p) => void p.blocks.unshift(...p.blocks.splice(2, 1)));
    change(b.e, (p) => stash(p, 'a2'));
    converge(a.e, b.e);
    const p = a.e.read(base());
    eq(n(`${name} × moved, stashed`), [p.stash?.paras.map((x) => x.text), blk(p, 'a2')?.text, all(a.e) === all(b.e)], [[T], undefined, true]);
  }
  // Split and joined twice; split by the other one: the end is there once.
  {
    const { a, b } = pair(ca, cb);
    splitJoin(a.e, 5, 'n1');
    splitJoin(a.e, 5, 'n3');
    change(b.e, (p) => {
      blk(p, 'a2').text = T.slice(0, 3);
      p.blocks.splice(3, 0, { id: 'n2', type: 'action', text: T.slice(3) });
    });
    converge(a.e, b.e);
    eq(n('split and joined twice × split'), [texts(a.e.read(base())).join('').split('oknu').length - 1, all(a.e) === all(b.e)], [1, true]);
  }
  // Split and joined here; written over there by someone not here any more: only the new text.
  {
    const { a, b } = pair(ca, cb);
    splitJoin(a.e, 3, 'n1');
    set(b.e, 'Usne.');
    send(b.e, a.e);
    eq(n('split and joined here × written over there'), blk(a.e.read(base()), 'a2').text, 'Usne.');
    converge(a.e, b.e);
    eq(n('… and the same when both are here'), [blk(b.e.read(base()), 'a2').text, all(a.e) === all(b.e)], ['Usne.', true]);
  }
  // Split by both; read, its first part moved; there it was joined again meanwhile: the end stays.
  {
    const { a, b } = pair(ca, cb);
    cutAt(a.e, 4, 'n1');
    cutAt(b.e, 11, 'n2');
    send(a.e, b.e);
    change(b.e, (p) => void p.blocks.splice(4, 0, p.blocks.splice(1, 1)[0]));
    change(a.e, (p) => {
      drop(p, 'n1');
      blk(p, 'a1').text = S;
    });
    converge(a.e, b.e);
    const now = texts(a.e.read(base())).join(' ');
    eq(n('split by both, joined again there, its first part moved here'), [now.split('postele').length - 1, now.split('vstane').length - 1, all(a.e) === all(b.e)], [1, 1, true]);
  }
  // Two entries of another device that say text of others was taken elsewhere: none of it goes.
  {
    const { a, b } = pair(ca, cb);
    const evil = dev(666);
    send(a.e, evil.e);
    const [m, o, q] = ['a1', 'a2', 'a3'].map((id) => a.e.blocks.toArray().find((x) => x.get('id') === id)!);
    const first = (x: typeof m) => (x.get('text') as Y.Text)._start!.id;
    const [r, x, y] = [m, o, q].map((z) => [[first(z).client, first(z).clock, 5]]);
    [x, y].forEach((to, i) => evil.e.doc.getMap<string>('pd').set(`${m._item!.id.client}:${m._item!.id.clock}|666|${i}`, JSON.stringify({ i: 'a1', d: Math.floor(Date.now() / 60_000), r, h: 'x', k: { [r[0][0]]: 1e9 }, v: {}, a: 2, n: to })));
    const was = texts(b.e.read(base()));
    send(evil.e, b.e);
    b.e.read(base());
    change(b.e, (p) => (blk(p, 'b1').text = 'Nikdo.'));
    eq(n('places somebody else wrote into are none of a split'), texts(b.e.read(base())).slice(0, 4), was.slice(0, 4));
  }
  // Written, deleted there by a third one: in whatever order the two splits come.
  const ends = ([[0, 1], [1, 0]] as const).map((order) => {
    const { a, b } = pair(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    change(c.e, (p) => (blk(p, 'a1').text = 'Petr vstane z velké.'));
    cutAt(a.e, 4, 'n1');
    cutAt(b.e, 11, 'n2');
    for (const i of order) send([a, b][i].e, c.e);
    for (let i = 0; i < 6; i++) {
      c.e.read(base());
      for (const x of [a, b]) {
        send(c.e, x.e);
        x.e.read(base());
        send(x.e, c.e);
      }
    }
    const p = c.e.read(base());
    return ['a1', 'n1', 'n2'].map((id) => blk(p, id).text);
  });
  eq(n('an edit by a third one × split by two'), ends, [['Petr', 'vstane z velké.', ''], ['Petr', 'vstane z velké.', '']]);
}
// Which paragraphs a move writes anew: as few as can be; of two neighbours that changed places the one now below (#580).
{
  const row = (name: string, order: string[], anew: string[]) => {
    const e = dev(1).e;
    e.seed(base());
    e.read(base());
    const item = (id: string) => e.blocks.toArray().find((x) => x.get('id') === id)!._item!.id.clock;
    const was = new Map(order.map((id) => [id, item(id)]));
    change(e, (p) => (p.blocks = order.map((id) => blk(p, id))));
    eq(`moved: ${name}`, [e.read(base()).blocks.map((b) => b.id), order.filter((id) => item(id) !== was.get(id))], [order, anew]);
  };
  row('neighbours change places', ['s1', 'a2', 'a1', 'a3', 's2', 'b1'], ['a1']);
  row('the last two change places', ['s1', 'a1', 'a2', 'a3', 'b1', 's2'], ['s2']);
  row('the first two change places', ['a1', 's1', 'a2', 'a3', 's2', 'b1'], ['s1']);
  row('one down over two', ['s1', 'a2', 'a3', 'a1', 's2', 'b1'], ['a1']);
  row('one up over two', ['s1', 'a3', 'a1', 'a2', 's2', 'b1'], ['a3']);
  row('two and two change places', ['s1', 'a3', 's2', 'a1', 'a2', 'b1'], ['a1', 'a2']);
  row('a scene over a longer one', ['s2', 'b1', 's1', 'a1', 'a2', 'a3'], ['s2', 'b1']);
}
// The map of deletions stays small; what another device wrote there never throws and changes nothing.
{
  const { a, b } = pair(1, 2);
  for (let i = 0; i < 400; i++) change(a.e, (p) => p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0]));
  eq('400 moves: 400 entries', a.e.doc.getMap('pd').size, 400);
  converge(a.e, b.e);
  const m = a.e.blocks.toArray().find((x) => x.get('id') === 'a1')!._item!.id;
  const good = JSON.parse(a.e.doc.getMap<string>('pd').values().next().value!) as Record<string, unknown>;
  const was = texts(a.e.read(base()));
  const evil = dev(666);
  send(a.e, evil.e);
  [7, null, '', '{', '[]', 'null', '{}', { a: 1 }, ...[{ i: 5 }, { h: 5 }, { r: 'x' }, { r: [[1, 2]] }, { r: [[1, -2, 5]] }, { r: [[1, 0, 1e12]] }, { k: 5 }, { k: { x: 'y' } }, { k: { 1: -1 } }, { d: 'x' }, { v: 'x' }, { v: { type: 7 } }, { n: [[1, 0, 3]] }, { n: 'x' }, { a: 7 }].map((x) => JSON.stringify({ ...good, ...x }))].forEach((v, i) => {
    for (const key of [`${m.client}:${m.clock}|666`, `1:99999999999|666|${i}`, 'x|666', `99999999999999999999:1|666|1`, `${m.client}:${m.clock}|666|${i}`, `w:${m.client}:${m.clock}|666|${i}`]) evil.e.doc.getMap<unknown>('pd').set(key, v);
    send(evil.e, b.e);
    b.e.read(base());
  });
  eq('invalid entries change nothing', [texts(b.e.read(base())), recs(b.e.read(base()))], [was, []]);
  change(a.e, (p) => drop(p, 'a3'));
  send(b.e, a.e);
  converge(a.e, b.e);
  eq('… and do not stop the next ones', [a.e.read(base()).blocks.length, all(a.e) === all(b.e)], [5, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
