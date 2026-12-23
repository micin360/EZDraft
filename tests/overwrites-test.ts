// A version in the shared document replaced by a concurrent edit (#562, D-198): the same field changed on two devices,
// one of them offline, leaves a conflict record ("Konflikty sloučení") with both versions – in either order of the edits
// and of their arrival, on the device whose version was replaced and on the other one, the same record on both. An
// ordinary later edit (made after seeing the other one) and the first load of a document leave none.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { findOverwrites, watchOverwrites } from '../src/cloud/overwrites';
import { overwrittenFields } from '../src/local/merge';
import { addSequence, renameSequence } from '../src/sequences';
import { resolveConflict } from '../src/conflicts';
import { newProject, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const base = (): Project => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: 'Ráno' },
    { id: 'a1', type: 'action', text: 'Petr vstane.' },
  ]);
  p.meta.title = 'Film';
  p.beatBoard.beats.push({ id: 'k1', title: 'Karta', text: 'Text karty', color: '', laneId: p.beatBoard.lanes[0]?.id ?? '', start: 0, length: 5, comments: [] });
  return p;
};

/** Device `n`: an engine watching the other devices' edits, its client id fixed (which version wins depends on it). */
const device = (client: number) => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  watchOverwrites(e, [REMOTE_ORIGIN]);
  return e;
};
const send = (from: SyncEngine, to: SyncEngine) => Y.applyUpdate(to.doc, Y.encodeStateAsUpdate(from.doc, Y.encodeStateVector(to.doc)), REMOTE_ORIGIN);
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
const recs = (p: Project) => open(p).map((c) => `${c.place?.col}/${c.place?.item}/${c.place?.field}`).sort();

/** One shared project on two devices, both with its sequence; `a` the host. */
const pair = (ca: number, cb: number) => {
  const a = device(ca);
  const pa = base();
  a.seed(pa);
  const q = addSequence(pa.beatBoard, 'act2', 0, 3, 'Útěk')!;
  a.pushData(pa);
  const b = device(cb);
  send(a, b);
  return { a, b, q };
};

/** The edits of each device (the same fields, other values). */
const edit = (e: SyncEngine, q: string, tag: string) => {
  const p = clone(e.read(base()));
  renameSequence(p.beatBoard, q, `Útěk ${tag}`);
  p.beatBoard.beats[0].title = `Karta ${tag}`;
  p.meta.title = `Film ${tag}`;
  p.blocks[0].synopsis = `Ráno ${tag}`;
  e.pushBlocks(p.blocks);
  e.pushData(p);
};

{
  const { b } = pair(1, 2);
  eq('the first load of a document: no record', open(b.read(base())).length, 0);
}
// A first load that holds both concurrent versions (raw updates of two devices merged): nothing looked for there –
// such a replacement was found when it happened (and a big document's first load stays cheap).
{
  const { a, b, q } = pair(1, 2);
  const sa = Y.encodeStateVector(a.doc);
  const sb = Y.encodeStateVector(b.doc);
  edit(a, q, 'x');
  edit(b, q, 'y');
  const raw = Y.mergeUpdates([Y.encodeStateAsUpdate(a.doc), Y.encodeStateAsUpdate(b.doc, sb), Y.encodeStateAsUpdate(a.doc, sa)]);
  const c = device(3);
  Y.applyUpdate(c.doc, raw, REMOTE_ORIGIN);
  eq('a first load with both versions in it: no record', [c.overwrites.size, open(c.read(base())).length], [0, 0]);
}

// Both orders of the edits (the offline one earlier / later), both orders of arrival, either device's version winning.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  for (const offlineFirst of [true, false]) {
    for (const offlineSendsFirst of [true, false]) {
      const name = `clients ${ca}/${cb}, offline edit ${offlineFirst ? 'earlier' : 'later'}, it arrives ${offlineSendsFirst ? 'first' : 'second'}`;
      const { a, b, q } = pair(ca, cb);
      // b is offline: its edit stays with it; a's goes out at once (to no one but the server here).
      if (offlineFirst) {
        edit(b, q, 'offline');
        edit(a, q, 'online');
      } else {
        edit(a, q, 'online');
        edit(b, q, 'offline');
      }
      // Reconnected: both directions, in the order given.
      if (offlineSendsFirst) {
        send(b, a);
        send(a, b);
      } else {
        send(a, b);
        send(b, a);
      }
      const ra = a.read(base());
      const rb = b.read(base());
      // The records found on one device reach the other.
      send(a, b);
      send(b, a);
      const fa = a.read(base());
      const fb = b.read(base());
      const want = ['blocks/s1/synopsis', `bseq/${q}/n`, 'beats/k1/title', 'f/meta/title'].sort();
      eq(`${name}: a record for each field`, recs(fa), want);
      eq(`${name}: the same records on both devices`, open(fa).map((c) => c.id).sort(), open(fb).map((c) => c.id).sort());
      eq(`${name}: found right after the edits arrived (on one device at least)`, recs(ra).length + recs(rb).length >= want.length, true);
      const shown = fa.beatBoard.canvas.seq?.[q]?.n;
      const seq = open(fa).find((c) => c.place?.col === 'bseq')!;
      eq(`${name}: sequence – kept the shown name, the other the replaced one`, [seq?.kept, [seq?.kept, seq?.other].sort()], [shown, ['Útěk offline', 'Útěk online']]);
      const card = open(fa).find((c) => c.place?.col === 'beats')!;
      eq(`${name}: card title – both versions`, [card?.kept, [card?.kept, card?.other].sort()], [fa.beatBoard.beats[0].title, ['Karta offline', 'Karta online']]);
      const syn = open(fa).find((c) => c.place?.col === 'blocks')!;
      eq(`${name}: synopsis – both versions`, [syn?.kept, [syn?.kept, syn?.other].sort()], [fa.blocks[0].synopsis, ['Ráno offline', 'Ráno online']]);
      // The other version taken back from the list.
      const back = clone(fa);
      eq(`${name}: the other name can be used`, resolveConflict(back, seq.id, 'other').ok, true);
      eq(`${name}: … and is the name then`, back.beatBoard.canvas.seq?.[q]?.n, seq.other);
      // Read again: no new record (nothing new arrived).
      eq(`${name}: reading again adds nothing`, open(a.read(base())).length, want.length);
    }
  }
}

// An ordinary later edit: the other device saw the first version before writing its own – no record.
{
  const { a, b, q } = pair(1, 2);
  edit(a, q, 'první');
  send(a, b);
  edit(b, q, 'druhá');
  send(b, a);
  send(a, b);
  eq('a later edit (after seeing the first): no record', [open(a.read(base())).length, open(b.read(base())).length], [0, 0]);
  eq('… the later version shown', a.read(base()).beatBoard.canvas.seq?.[q]?.n, 'Útěk druhá');
}

// Several edits offline in a row against one online: one record per field (the last offline version), none between
// the offline device's own versions.
{
  const { a, b, q } = pair(2, 1);
  edit(b, q, 'o1');
  edit(b, q, 'o2');
  edit(a, q, 'online');
  send(b, a);
  send(a, b);
  send(a, b);
  send(b, a);
  const ra = a.read(base());
  const seq = open(ra).filter((c) => c.place?.col === 'bseq');
  eq('offline edits in a row: one record for the name', seq.length, 1);
  eq('… with the last offline version', [seq[0]?.kept, seq[0]?.other].sort(), ['Útěk o2', 'Útěk online']);
}

// A record deleted (or resolved) is not written again when the same versions come again (another device finds it).
{
  const { a, b, q } = pair(1, 2);
  edit(b, q, 'x');
  edit(a, q, 'y');
  const c = device(3);
  send(a, c);
  send(b, a);
  send(a, b);
  const ra = a.read(base());
  const id = open(ra).find((x) => x.place?.col === 'bseq')!.id;
  // Deleted from the list (as deleteConflicts and the push do it): the record goes, its mark stays.
  a.doc.getMap('conflicts').delete(id);
  a.doc.getMap('cgone').set(id, '{}');
  // A third device that had a's version gets b's now (with the deletion): it finds the same replacement.
  send(a, c);
  eq('another device finds the same replacement', c.overwrites.has(id), true);
  const rc = c.read(base());
  eq('a deleted record is not written again', c.doc.getMap('conflicts').has(id), false);
  eq('… it stays deleted', rc.mergeConflicts?.find((x) => x.id === id)?.state, 'gone');
}

// Only the reported fields: positions and order are no edit to offer.
{
  eq('field diff: a sequence\'s position is silent, its name is not', overwrittenFields('bseq', 'q', { n: 'A', a: 'act1', s: 0, l: 2 }, { n: 'B', a: 'act1', s: 3, l: 2 }).map((c) => [c.place.field, c.kept, c.other]), [['n', 'A', 'B']]);
  eq('field diff: a name left out (empty) on one side', overwrittenFields('bseq', 'q', { a: 'act1', s: 0, l: 2 }, { n: 'B', a: 'act1', s: 0, l: 2 }).map((c) => [c.place.field, c.kept, c.other]), [['n', '', 'B']]);
  eq('field diff: a card position collection – nothing', overwrittenFields('bpos', 'k1', { x: 1, y: 2 }, { x: 5, y: 2 }), []);
  eq('field diff: a shot description and name', overwrittenFields('shots', 'sh1', { id: 'sh1', name: 'A', description: 'x', o: 1 }, { id: 'sh1', name: 'B', description: 'y', o: 2 }).map((c) => c.place.field).sort(), ['description', 'name']);
}

// A transaction of an origin not watched (a merge's own documents): nothing found.
{
  const { a, b, q } = pair(1, 2);
  edit(a, q, 'm');
  edit(b, q, 'n');
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)));
  eq('another origin: no record', open(a.read(base())).length, 0);
  // (findOverwrites itself is what the watcher calls – a doc without earlier content finds nothing.)
  const d = new SyncEngine();
  let found = -1;
  d.doc.on('afterTransaction', (tr: Y.Transaction) => (found = findOverwrites(d, tr).size));
  Y.applyUpdate(d.doc, Y.encodeStateAsUpdate(a.doc));
  eq('findOverwrites on a first load: nothing', found, 0);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
