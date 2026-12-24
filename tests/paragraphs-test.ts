// A paragraph of the script edited on one device and deleted or moved on another before it saw the edit (#577, D-200):
// the edit is merged where the paragraph went; a deleted one stays deleted and its text is in the conflict list –
// either device's client id higher, either side's update first, also after a restart.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { applyIncoming } from '../src/cloud/paragraphs';
import { cycleAlt, saveAsAlt } from '../src/alts';
import { placeLabel } from '../src/conflicts';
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
  rows: Map<string, AncestorRow>;
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev & { load(): void } => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const h = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  return { e, rows, load: () => h.ancestors.load([...rows.values()]) };
};
const send = (from: SyncEngine, to: SyncEngine) => applyIncoming(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), REMOTE_ORIGIN);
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
          applyIncoming(n.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
          n.e.read(base());
          w = n;
        }
        change(a.e, away);
        const [x, y] = first === 'a' ? [a.e, w.e] : [w.e, a.e];
        // (Each device's update as it was made before it got the other's.)
        const [ux, uy] = [Y.encodeStateAsUpdate(x.doc), Y.encodeStateAsUpdate(y.doc)];
        applyIncoming(y.doc, ux, REMOTE_ORIGIN);
        applyIncoming(x.doc, uy, REMOTE_ORIGIN);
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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
