// Three people writing in one text at once, the third one's edit coming in parts and mixed up: first the word that this
// device's version is written over (what another device's whole state says after it was offline), the text itself later
// (#757, D-248). In every order of the messages, with this device writing on between them, reading them or not, and
// restarted between them; the third device is away for good. Nothing may be lost, nothing told as deleted.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { newNote } from '../src/research';
import { newShot } from '../src/shots';
import { newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const START = 'Ráno je tma';
const base = (): Project => {
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: START }, { id: 'x1', type: 'action', text: 'Prší.' }]);
  p.meta.title = 'Film';
  p.meta.author = START;
  for (const [i, id] of ['k1', 'k2'].entries()) p.beatBoard.beats.push({ id, title: 'Karta', text: START, color: '', laneId: p.beatBoard.lanes[0]?.id ?? '', start: i * 6, length: 5, comments: [] });
  p.research = { notes: [{ ...newNote({ text: START }), id: 'n1' }, { ...newNote({ text: 'Druhá' }), id: 'n2' }], refs: [], cites: [] } as never;
  p.beatBoard.canvas.pos!.k1 = { x: 40, y: 60 } as never;
  p.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '07:00', notes: START, items: [{ id: 'b1', isBanner: true, bannerKind: 'note', label: 'Oběd' } as never] });
  p.shots = [newShot('s1', { id: 'z1', name: '1A', description: START }), newShot('s1', { id: 'z2', name: '1B', description: 'Druhý' })];
  return p;
};
interface Field {
  name: string;
  get(p: Project): string | undefined;
  set(p: Project, v: string): void;
  /** Deletes the item. */
  del?(p: Project): void;
}
const FIELDS: Field[] = [
  { name: 'a card', get: (p) => p.beatBoard.beats.find((x) => x.id === 'k1')?.text, set: (p, v) => void (p.beatBoard.beats.find((x) => x.id === 'k1')!.text = v), del: (p) => void (p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')) },
  { name: 'a note', get: (p) => p.research?.notes.find((x) => x.id === 'n1')?.text, set: (p, v) => void (p.research!.notes.find((x) => x.id === 'n1')!.text = v), del: (p) => void (p.research!.notes = p.research!.notes.filter((x) => x.id !== 'n1')) },
  { name: 'a shot', get: (p) => p.shots?.find((x) => x.id === 'z1')?.description, set: (p, v) => void (p.shots!.find((x) => x.id === 'z1')!.description = v), del: (p) => void (p.shots = p.shots!.filter((x) => x.id !== 'z1')) },
  { name: 'a synopsis', get: (p) => p.blocks[0].synopsis, set: (p, v) => void (p.blocks[0].synopsis = v) },
  { name: 'a metadata field', get: (p) => p.meta.author, set: (p, v) => void (p.meta.author = v) },
];

/** A window of the app: what the project here has is sent before every read. */
class App {
  e = new SyncEngine();
  p: Project = base();
  private anc;
  constructor(client: number, private rows = new Map<string, AncestorRow>()) {
    this.e.doc.clientID = client;
    this.anc = watchOverwrites(this.e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) }).ancestors;
  }
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  read() {
    this.push();
    this.p = clone(this.e.read(base()));
  }
  get(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
  }
  /** An edit; what is new with it. */
  edit(f: (p: Project) => void): Uint8Array {
    const had = Y.encodeStateVector(this.e.doc);
    f(this.p);
    this.push();
    return Y.encodeStateAsUpdate(this.e.doc, had);
  }
  /** Closed and opened again: the kept versions first, then the stored copy. */
  restart(client: number): App {
    const n = new App(client, this.rows);
    n.anc.load([...this.rows.values()]);
    n.get(Y.encodeStateAsUpdate(this.e.doc));
    n.p = clone(n.e.read(base()));
    return n;
  }
}
const all = (from: App) => Y.encodeStateAsUpdate(from.e.doc);
/** What is gone in a device, nothing of what is new. */
const gone = (from: App) => Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(from.e.doc));
/** Everything exchanged until nothing more is written; false = it never ends. */
const converge = (...apps: App[]): boolean => {
  for (let n = 0; n < 8; n++) {
    let writes = 0;
    const off = apps.map((d) => {
      const f = () => void writes++;
      d.e.doc.on('update', f);
      return () => d.e.doc.off('update', f);
    });
    for (const x of apps) for (const y of apps) if (x !== y) y.get(Y.encodeStateAsUpdate(x.e.doc, Y.encodeStateVector(y.e.doc)));
    for (const d of apps) d.read();
    off.forEach((o) => o());
    if (!writes) return true;
  }
  return false;
};
const records = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
const NEVER = -1;

for (const f of FIELDS) {
  const start = (ca: number, cb: number, cc: number) => {
    const a = new App(ca);
    a.e.seed(a.p);
    a.read();
    const [b, c] = [new App(cb), new App(cc)];
    for (const d of [b, c]) {
      d.get(all(a));
      d.p = clone(d.e.read(base()));
    }
    return { a, b, c };
  };
  // What went wrong: how many runs, the first ones named.
  const bad: Record<string, string[]> = { ends: [], differ: [], lost: [], text: [], records: [], order: [], hidden: [] };
  let runs = 0;
  for (const [ca, cb, cc] of [[1, 2, 9], [2, 1, 9], [1, 9, 2]])
    for (const merges of [false, true])
      for (const perm of PERMS)
        for (const reads of [0, 1, 2, 3]) // (after which of the first two messages it reads: bits)
          for (const types of [NEVER, 0, 1, 2])
            for (const again of [NEVER, 0, 1, 2]) {
              const { a, b, c } = start(ca, cb, cc);
              const first = b.edit((p) => f.set(p, 'Ráno prší je tma'));
              const none = Y.encodeStateVector(c.e.doc);
              c.edit((p) => f.set(p, 'Dnes Ráno je tma'));
              // (The first part may hold this device's text already.)
              if (merges) {
                c.get(first);
                c.read();
              }
              const one = Y.encodeStateAsUpdate(c.e.doc, none);
              const had = Y.encodeStateVector(c.e.doc);
              c.edit((p) => f.set(p, `${f.get(p)} venku`));
              const two = Y.encodeStateAsUpdate(c.e.doc, had);
              a.get(all(b));
              a.read();
              a.get(all(c));
              a.read();
              const units = [gone(a), one, two];
              let d = b;
              let words = ['prší', 'Dnes', 'venku'];
              let whole = 'Dnes Ráno prší je tma venku';
              let fresh = false;
              perm.forEach((u, i) => {
                if (again === i) {
                  // (What came is read in a moment: only what is merely gone waits when the window is closed.)
                  if (fresh) d.read();
                  d = d.restart(cb + 20);
                  fresh = false;
                }
                if (types === i) {
                  const now = f.get(d.p);
                  // (Not shown just now, only after a restart: nobody can write there.)
                  if (now?.includes('prší')) {
                    d.edit((p) => f.set(p, now.replace('prší', 'prší a hřmí')));
                    words = [...words, 'hřmí'];
                    whole = 'Dnes Ráno prší a hřmí je tma venku';
                  } else if (again === NEVER || again > i) bad.hidden.push(`clients ${ca}/${cb}/${cc}, order ${perm.join('')}, read ${reads}, writes ${types}: ${now}`);
                }
                d.get(units[u]);
                fresh ||= u > 0;
                if (i === 2 || reads & (1 << i)) {
                  d.read();
                  fresh = false;
                }
              });
              runs++;
              const say = `clients ${ca}/${cb}/${cc}${merges ? ', merged by the third' : ''}, order ${perm.join('')}, read ${reads}, writes ${types}, restarts ${again}`;
              if (!converge(a, d)) bad.ends.push(say);
              const [x, y] = [a, d].map((z) => ({ v: f.get(z.p) ?? null, r: records(z.p).map((r) => [r.kind, r.kept, r.other]) }));
              if (JSON.stringify(x) !== JSON.stringify(y)) bad.differ.push(`${say}: ${JSON.stringify([x, y])}`);
              if (words.some((w) => !JSON.stringify(x).includes(w))) bad.lost.push(`${say}: ${JSON.stringify(x)}`);
              if (x.v !== whole) bad.text.push(`${say}: ${JSON.stringify(x)}`);
              if (x.r.length) bad.records.push(`${say}: ${JSON.stringify(x)}`);
              if ([a, d].some((z) => z.p.beatBoard.beats.length !== 2 || z.p.research!.notes.map((q) => q.id).join() !== 'n1,n2' || z.p.shots!.map((q) => q.id).join() !== 'z1,z2')) bad.order.push(say);
            }
  for (const [k, list] of Object.entries(bad)) eq(`${f.name}, ${runs} runs: ${{ ends: 'an exchange that never ends', differ: 'the two devices differ', lost: 'a word is lost', text: 'not all in the text', records: 'a record', order: 'an item missing or elsewhere', hidden: 'what was written is not shown while the other text is awaited' }[k]}`, [list.length, list.slice(0, 4)], [0, []]);

  // While the other text is on its way: the project shows what it had; taken out meanwhile, it stays out after a read.
  for (const [ca, cb, cc] of [[1, 2, 9], [2, 1, 9], [1, 9, 2]]) {
    const { a, b, c } = start(ca, cb, cc);
    b.edit((p) => f.set(p, 'Ráno prší je tma'));
    c.edit((p) => f.set(p, 'Dnes Ráno je tma'));
    a.get(all(b));
    a.read();
    a.get(all(c));
    a.read();
    b.get(gone(a));
    const say = `${f.name}, clients ${ca}/${cb}/${cc}, the other text on its way`;
    eq(`${say}: what was written stays shown`, [b.read(), b.read(), f.get(b.p)][2], 'Ráno prší je tma');
    b.edit((p) => (f.del ? f.del(p) : f.set(p, '')));
    b.read();
    eq(`${say}: taken out here, it stays out`, f.get(b.p) || '', '');
    b.get(all(c));
    b.read();
    eq(`${say}: the exchange ends`, converge(a, b), true);
    eq(`${say}: the other's word is not lost`, [a, b].map((z) => JSON.stringify([f.get(z.p) ?? '', records(z.p)]).includes('Dnes')), [true, true]);
  }

  if (!f.del) continue;
  // Really deleted by the first one, who had seen this device's text: gone in every order, also after a restart.
  const back: string[] = [];
  let tries = 0;
  for (const [ca, cb] of [[1, 2], [2, 1]])
    for (const late of [false, true])
      for (const reads of [false, true])
        for (const again of [false, true]) {
          const { a, b } = start(ca, cb, 9);
          a.get(b.edit((p) => f.set(p, 'Ráno prší je tma')));
          a.read();
          const before = a.edit((p) => void (p.meta.title = 'Jiný název'));
          const del = a.edit((p) => f.del!(p));
          let d = b;
          // (The mark of the deletion waits for the message before it; the deletion itself does not.)
          for (const u of late ? [del, before] : [before, del]) {
            d.get(u);
            if (reads) d.read();
            if (again) d = d.restart(cb + 20);
          }
          d.read();
          tries++;
          const ok = converge(a, d) && [a, d].every((z) => f.get(z.p) === undefined && !records(z.p).length);
          if (!ok) back.push(`clients ${ca}/${cb}, ${late ? 'its mark later, ' : ''}read ${reads}, restarted ${again}: ${JSON.stringify([a, d].map((z) => [f.get(z.p) ?? null, records(z.p).length]))}`);
        }
  eq(`${f.name}, ${tries} runs: really deleted, it stays so without a record`, back, []);
  // Deleted here before it was read that it is written over by a text still to come: the other's edit alone.
  {
    const { a, b, c } = start(1, 2, 9);
    b.edit((p) => f.set(p, 'Ráno prší je tma'));
    c.edit((p) => f.set(p, 'Dnes Ráno je tma'));
    a.get(all(b));
    a.read();
    a.get(all(c));
    a.read();
    b.get(gone(a));
    b.edit((p) => f.del!(p));
    b.read();
    b.get(all(c));
    b.read();
    eq(`${f.name} deleted here while the other text is on its way: it ends`, converge(a, b), true);
    eq(`${f.name} deleted here while the other text is on its way: the item is there with it, the same on both`, [a, b].map((z) => f.get(z.p)?.includes('Dnes') && f.get(z.p) === f.get(a.p)), [true, true]);
  }
}

// More that goes on while the other text is on its way: three devices, `a` has it all, `b` knows only what is gone.
const day = (p: Project) => p.schedule.days.find((x) => x.id === 'd1');
const card = (p: Project) => p.beatBoard.beats.find((x) => x.id === 'k1');
const scene = (p: Project) => p.blocks.find((x) => x.id === 's1');
const devices = (...ids: number[]): App[] => {
  const a = new App(ids[0]);
  a.e.seed(a.p);
  a.read();
  return [a, ...ids.slice(1).map((id) => {
    const d = new App(id);
    d.get(all(a));
    d.p = clone(d.e.read(base()));
    return d;
  })];
};
const waiting = (ids: number[], mine: (p: Project) => void, theirs: (p: Project) => void): App[] => {
  const [a, b, c] = devices(...ids);
  b.edit(mine);
  c.edit(theirs);
  for (const x of [b, c]) {
    a.get(all(x));
    a.read();
  }
  b.get(gone(a));
  b.read();
  return [a, b, c];
};
const said = (z: App, get: (p: Project) => unknown) => JSON.stringify([get(z.p) ?? null, records(z.p).map((r) => [r.kind, r.kept, r.other])]);
for (const ids of [[1, 2, 9], [2, 1, 9], [1, 9, 2]]) {
  const n = (x: string) => `clients ${ids.join('/')}: ${x}`;
  {
    // A part edited here, its whole deleted there: the word of the deletion comes after a read.
    const [a, b] = devices(ids[0], ids[1]);
    const before = a.edit((p) => void (p.meta.title = 'Jiný název'));
    const del = a.edit((p) => void (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd1')));
    b.edit((p) => void ((day(p)!.items[0] as { label?: string }).label = 'Oběd ve 13:15'));
    b.get(del);
    b.read();
    b.get(before);
    b.read();
    eq(n('a banner of a deleted day, the word of it later: it ends'), converge(a, b), true);
    eq(n('a banner of a deleted day, the word of it later: told on both'), [a, b].map((z) => [day(z.p) ?? null, said(z, () => 0).includes('Oběd ve 13:15')]), Array(2).fill([null, true]));
  }
  {
    // A part edited here, its whole only awaited: nothing is told as deleted.
    const [a, b, c] = waiting(ids, (p) => { day(p)!.notes = 'Ráno prší je tma'; (day(p)!.items[0] as { label?: string }).label = 'Oběd ve 13:15'; }, (p) => void (day(p)!.notes = 'Dnes Ráno je tma'));
    eq(n('a banner of an awaited day: no record'), records(b.p).length, 0);
    b.get(all(c));
    b.read();
    eq(n('a banner of an awaited day: it ends'), converge(a, b), true);
    eq(n('a banner of an awaited day: all is there, no record'), [a, b].map((z) => said(z, (p) => [day(p)?.notes, (day(p)?.items[0] as { label?: string }).label])), Array(2).fill('[["Dnes Ráno prší je tma","Oběd ve 13:15"],[]]'));
  }
  for (const late of [false, true]) {
    // Deleted here when a part of the other text came (or just before it), gone already and never shown: the deletion knows
    // nothing of it, and the card is back with its place.
    const [a, b, c] = devices(...ids);
    b.edit((p) => void (card(p)!.text = 'Ráno prší je tma'));
    const one = c.edit((p) => void (card(p)!.text = 'Dnes Ráno je tma'));
    const two = c.edit((p) => void (card(p)!.text = 'Dnes Ráno je tma venku'));
    a.get(all(b));
    a.read();
    a.get(all(c));
    a.read();
    b.get(gone(a));
    if (!late) b.get(one);
    b.read();
    b.edit((p) => {
      p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1');
      delete p.beatBoard.canvas.pos!.k1;
    });
    b.read();
    if (late) b.get(one);
    if (late) b.read();
    b.get(two);
    b.read();
    eq(n(`deleted ${late ? 'before' : 'after'} a part never shown here: it ends`), converge(a, b), true);
    eq(n(`deleted ${late ? 'before' : 'after'} a part never shown here: the other text is there, with its place`), [a, b].map((z) => [['Dnes', 'venku'].every((w) => card(z.p)?.text.includes(w)), z.p.beatBoard.canvas.pos?.k1?.x]), Array(2).fill([true, 40]));
  }
  {
    // An awaited item deleted here with its parts: back with them.
    const [a, b, c] = waiting(ids, (p) => { day(p)!.notes = 'Ráno prší je tma'; card(p)!.text = 'Ráno prší je tma'; }, (p) => { day(p)!.notes = 'Dnes Ráno je tma'; card(p)!.text = 'Dnes Ráno je tma'; });
    b.edit((p) => {
      p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd1');
      p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1');
      delete p.beatBoard.canvas.pos!.k1;
    });
    b.read();
    eq(n('awaited and deleted here: gone'), [day(b.p) ?? null, card(b.p) ?? null], [null, null]);
    b.get(all(c));
    b.read();
    eq(n('awaited and deleted here: it ends'), converge(a, b), true);
    eq(n('awaited and deleted here: back with the other text and all its parts'), [a, b].map((z) => [day(z.p)?.notes.includes('Dnes'), day(z.p)?.items.map((x) => x.id), card(z.p)?.text.includes('Dnes'), z.p.beatBoard.canvas.pos?.k1?.x]), Array(2).fill([true, ['b1'], true, 40]));
  }
  {
    // … and taken back.
    const [a, b, c] = waiting(ids, (p) => void (card(p)!.text = 'Ráno prší je tma'), (p) => void (card(p)!.text = 'Dnes Ráno je tma'));
    const was = clone(b.p);
    b.edit((p) => void (p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')));
    b.edit((p) => void (p.beatBoard.beats = clone(was.beatBoard.beats)));
    b.read();
    b.get(all(c));
    b.read();
    eq(n('awaited, deleted here and taken back: it ends'), converge(a, b), true);
    eq(n('awaited, deleted here and taken back: both texts, no record'), [a, b].map((z) => said(z, (p) => card(p)?.text)), Array(2).fill('["Dnes Ráno prší je tma",[]]'));
  }
  {
    // Deleted by one who has not seen the text from here (its writer merges it): an edit against a deletion, told.
    const [a, b] = waiting(ids, (p) => void (card(p)!.text = 'Ráno prší je tma'), (p) => void (card(p)!.text = 'Dnes Ráno je tma'));
    a.edit((p) => void (p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')));
    b.get(gone(a));
    b.read();
    b.get(all(a));
    b.read();
    eq(n('awaited and deleted by a third: it ends'), converge(a, b), true);
    eq(n('awaited and deleted by a third: the same on both'), said(a, (p) => card(p)?.text), said(b, (p) => card(p)?.text));
    eq(n('awaited and deleted by a third: gone without a record, or there with one'), [null, 'Ráno prší je tma'].indexOf((card(b.p)?.text ?? null) as never) === Math.min(1, records(b.p).length), true);
  }
  {
    // Another field of it edited meanwhile.
    const [a, b, c] = waiting(ids, (p) => void (card(p)!.text = 'Ráno prší je tma'), (p) => void (card(p)!.text = 'Dnes Ráno je tma'));
    b.edit((p) => void (card(p)!.title = 'Nová'));
    b.read();
    b.get(all(c));
    b.read();
    eq(n('another field of an awaited card: it ends'), converge(a, b), true);
    eq(n('another field of an awaited card: all is there, no record'), [a, b].map((z) => said(z, (p) => [card(p)?.title, card(p)?.text])), Array(2).fill('[["Nová","Dnes Ráno prší je tma"],[]]'));
  }
  {
    // A paragraph's colour and type: shown; the colour cleared stays so.
    const line = (p: Project) => p.blocks.find((x) => x.id === 'x1')!;
    const [a, b, c] = waiting(ids, (p) => { line(p).color = '#ff0000'; line(p).type = 'general'; }, (p) => { line(p).color = '#0000ff'; line(p).type = 'dialogue'; });
    eq(n('an awaited colour and type stay shown'), [line(b.p).color, line(b.p).type], ['#ff0000', 'general']);
    b.edit((p) => void delete line(p).color);
    b.read();
    eq(n('an awaited colour cleared here: it stays so'), line(b.p).color ?? '', '');
    b.get(all(c));
    b.read();
    eq(n('an awaited colour and type: it ends'), converge(a, b), true);
    eq(n('an awaited colour and type: the same on both'), line(a.p), line(b.p));
  }
  {
    // A scene moved when a part of the other synopsis came, gone already, then written on: no record of the own text.
    const [a, b, c] = devices(...ids);
    b.edit((p) => void (scene(p)!.synopsis = 'Ráno prší je tma'));
    const one = c.edit((p) => void (scene(p)!.synopsis = 'Dnes Ráno je tma'));
    c.edit((p) => void (scene(p)!.synopsis = 'Dnes Ráno je tma venku'));
    a.get(all(b));
    a.read();
    a.get(all(c));
    a.read();
    b.get(gone(a));
    b.get(one);
    b.read();
    b.edit((p) => void p.blocks.reverse());
    b.read();
    b.edit((p) => void (scene(p)!.synopsis += '!'));
    b.read();
    eq(n('a scene moved with an awaited synopsis, written on: the text shown goes on, no record'), [scene(b.p)?.synopsis?.endsWith('Ráno prší je tma!'), records(b.p).length], [true, 0]);
  }
  {
    // A scene moved while its synopsis is awaited.
    const [a, b, c] = waiting(ids, (p) => void (scene(p)!.synopsis = 'Ráno prší je tma'), (p) => void (scene(p)!.synopsis = 'Dnes Ráno je tma'));
    b.edit((p) => void p.blocks.reverse());
    b.read();
    eq(n('a scene moved with an awaited synopsis: it goes with it'), [b.p.blocks.map((x) => x.id), scene(b.p)?.synopsis], [['x1', 's1'], 'Ráno prší je tma']);
    b.get(all(c));
    b.read();
    eq(n('a scene moved with an awaited synopsis: it ends'), converge(a, b), true);
    // (With the third one's number below this one's, its text is lost with nothing awaited too: `paragraphs.ts`.)
    eq(n('a scene moved with an awaited synopsis: both texts are there'), [a, b].map((z) => (ids[2] > ids[1] ? ['prší', 'Dnes'] : ['prší']).filter((w) => !said(z, (p) => scene(p)?.synopsis).includes(w))), [[], []]);
  }
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
