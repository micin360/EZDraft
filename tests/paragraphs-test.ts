// A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200):
// the edit is merged where the paragraph went; a deleted one stays deleted and its text is in the conflict list –
// either device's client id higher, either side's update first, also after a restart.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import type { Span } from '../src/textmarks';
import { cycleAlt, saveAsAlt } from '../src/alts';
import { placeLabel } from '../src/conflicts';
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
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev & { load(): void } => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const h = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  const out: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && out.push(u)));
  return { e, rows, out, load: () => h.ancestors.load([...rows.values()]) };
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
  e.pushBlocks(p.blocks);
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
const drop = (p: Project, ...ids: string[]) => (p.blocks = p.blocks.filter((b) => !ids.includes(b.id)));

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
      run('words taken away × moved', (p) => (blk(p, 'a2').text = 'Jde.'), (p) => p.blocks.splice(1, 2, p.blocks[2], p.blocks[1]), (p, n) => eq(n, [blk(p, 'a2').text, recs(p)], ['Jde.', []]));
      run('edited × moved and edited elsewhere in it', (p) => (blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (p) => {
        blk(p, 'a1').text = 'Petr vstane z postele a jde.';
        p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]);
      }, (p, n) => eq(n, [blk(p, 'a1').text, recs(p)], ['Petr rychle vstane z postele a jde.', []]));
      run('type and synopsis × moved', (p) => {
        blk(p, 'a1').type = 'note';
        blk(p, 's1').synopsis = 'Ráno';
      }, (p) => p.blocks.splice(0, 4, p.blocks[2], p.blocks[3], p.blocks[0], p.blocks[1]), (p, n) => eq(n, [blk(p, 'a1').type, blk(p, 's1').synopsis, recs(p)], ['note', 'Ráno', []]));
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
const all = (e: SyncEngine) => JSON.stringify([e.blocks.toJSON(), ...['sblk', 'alt', 'conflicts', 'cgone', 'pd'].map((c) => Object.entries(e.doc.getMap(c).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1)))]);
const marksOf = (e: SyncEngine, id: string) => (e.read(base()).textMarks ?? []).filter((m) => m.blockId === id).map((m) => [m.kind, m.start, m.end]);
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const n = (s: string) => `clients ${ca}/${cb}: ${s}`;
  const down = (p: Project) => p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0]); // a1 under a3
  const stashed = (p: Project, id: string) => {
    const x = blk(p, id);
    drop(p, id);
    p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0 }] } as never;
  };
  // The stash is written after the script: read between the two, the record gives way to the edit in the stash.
  {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => (blk(p, 'a2').text = 'Jde pomalu k oknu.'));
    a.out.length = 0;
    change(a.e, (p) => stashed(p, 'a2'));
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
    eq(n('both moved, one edited'), [p.blocks.filter((x) => x.id === 'a1').length, blk(p, 'a1').text.includes('rychle') || recs(p).some((r) => String(r[3]).includes('rychle')), all(a.e) === all(b.e)], [1, true, true]);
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
}
// Long offline, the deletion's text put aside meanwhile: the edit is not lost.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const deleted of [false, true]) {
    const { a, b } = pair(ca, cb);
    change(b.e, (p) => ((blk(p, 'a1').text = 'Petr rychle vstane z postele.'), (blk(p, 's1').synopsis = 'Ráno')));
    change(a.e, (p) => (deleted ? drop(p, 'a1') : p.blocks.splice(3, 0, p.blocks.splice(1, 1)[0])));
    for (let i = 0; i < 400; i++) change(a.e, (p) => p.blocks.splice(-1, 1, { id: `n${i}`, type: 'action', text: `Nový ${i}.` }));
    eq(`clients ${ca}/${cb}: its text is put aside`, [...a.e.doc.getMap<string>('pd').values()].some((v) => v.includes('"i":"a1"') && !v.includes('"t":')), true);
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
}
// The map of deletions stays small; what another device wrote there never throws and changes nothing.
{
  const { a, b } = pair(1, 2);
  for (let i = 0; i < 400; i++) change(a.e, (p) => p.blocks.splice(2, 0, p.blocks.splice(1, 1)[0]));
  const full = [...a.e.doc.getMap<string>('pd').values()].filter((v) => v.includes('"t":')).length;
  eq('400 moves: the text of about 300 kept, of the others what they had seen', [full >= 300 && full <= 330, a.e.doc.getMap('pd').size], [true, 400]);
  converge(a.e, b.e);
  const m = a.e.blocks.toArray().find((x) => x.get('id') === 'a1')!._item!.id;
  const good = JSON.parse(a.e.doc.getMap<string>('pd').values().next().value!) as Record<string, unknown>;
  const was = texts(a.e.read(base()));
  const evil = dev(666);
  send(a.e, evil.e);
  [7, null, '', '{', '[]', 'null', '{}', { a: 1 }, ...[{ i: 5 }, { t: 5 }, { r: 'x' }, { r: [[1, 2]] }, { r: [[1, -2, 5]] }, { k: 5 }, { k: { x: 'y' } }, { k: { 1: -1 } }, { d: 'x' }, { f: 'x' }, { m: 7 }, { j: 'a1' }, { a: 1 }].map((x) => JSON.stringify({ ...good, ...x }))].forEach((v, i) => {
    for (const key of [`${m.client}:${m.clock}|666`, '1:99999999999|666', 'x|666', `99999999999999999999:1|666`, `${m.client}:${m.clock}|666|${i}`]) evil.e.doc.getMap<unknown>('pd').set(key, v);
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
