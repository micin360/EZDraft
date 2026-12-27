// A version in the shared document replaced by a concurrent edit (#562, D-198): the same field changed on two devices,
// one of them offline, leaves a conflict record ("Konflikty sloučení") with both versions – in either order of the edits
// and of their arrival, on the device whose version was replaced and on the other one, the same record on both. An
// ordinary later edit (made after seeing the other one) and the first load of a document leave none. Different fields
// of one item merge, an edit of a deleted item is told, an unfinished typing leaves no record (#571, D-199); a section
// started here deletes what it wrote itself (#573).
import * as Y from 'yjs';
import { COLLECTIONS, REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { Ancestors, conflictRecord, watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { overwrittenFields } from '../src/local/merge';
import { addSequence, renameSequence } from '../src/sequences';
import { keepDeletedEdit, placeLabel, resolveConflict, viewConflict } from '../src/conflicts';
import { altsFor, cycleAlt, saveAsAlt, updateAltText } from '../src/alts';
import { addItem, removeItem } from '../src/stash';
import { APP_LEVEL } from '../src/caps';
import { LINES_LEVEL, newProject, type Project } from '../src/types';
import { workPartial } from '../src/workdata';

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
  eq('a first load with both versions in it: no record', [c.concurrent!.peek().size, open(c.read(base())).length], [0, 0]);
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
  // A third device wrote neither version: it has nothing to report, and the deleted record stays deleted.
  send(a, c);
  eq('a device that wrote neither version reports nothing', c.concurrent!.peek().size, 0);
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
}

// An offline device's edits arriving one update at a time (the server's update documents, applied one by one): only
// its last version is an edit – none for the one it wrote over itself – and the same records on both devices, either
// device's version winning.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const { a, b, q } = pair(ca, cb);
  const ups: Uint8Array[] = [];
  const off = (u: Uint8Array, origin: unknown) => {
    if (origin !== REMOTE_ORIGIN) ups.push(u);
  };
  b.doc.on('update', off);
  edit(b, q, 'o1');
  edit(b, q, 'o2');
  b.doc.off('update', off);
  edit(a, q, 'online');
  for (const u of ups) Y.applyUpdate(a.doc, u, REMOTE_ORIGIN);
  send(a, b);
  const ra = a.read(base());
  const rb = b.read(base());
  send(a, b);
  send(b, a);
  const fa = a.read(base());
  const fb = b.read(base());
  const seq = open(fa).filter((c) => c.place?.col === 'bseq');
  eq(`clients ${ca}/${cb}, updates one by one: one record for the name`, seq.length, 1);
  eq(`clients ${ca}/${cb}, updates one by one: … the last offline version and the online one`, [seq[0]?.kept, seq[0]?.other].sort(), ['Útěk o2', 'Útěk online']);
  eq(`clients ${ca}/${cb}, updates one by one: … kept = the shown name`, seq[0]?.kept, fa.beatBoard.canvas.seq?.[q]?.n);
  eq(`clients ${ca}/${cb}, updates one by one: the same records on both devices`, open(fa).map((c) => c.id).sort(), open(fb).map((c) => c.id).sort());
  eq(`clients ${ca}/${cb}, updates one by one: found right away`, open(ra).length + open(rb).length > 0, true);
}

// Two plot lines renamed at once, one on each device: two items, nothing lost – and no record of the old list of
// lines (a mirror of the lines, written whole by both).
{
  const { a, b } = pair(1, 2);
  const pa = clone(a.read(base()));
  const pb = clone(b.read(base()));
  eq('two plot lines to rename', pa.beatBoard.lanes.length >= 2, true);
  pa.beatBoard.lanes[0].name = 'Linka A';
  pb.beatBoard.lanes[1].name = 'Linka B';
  b.pushData(pb);
  a.pushData(pa);
  send(b, a);
  send(a, b);
  const ra = a.read(base());
  eq('lines renamed on two devices: both names', [ra.beatBoard.lanes[0].name, ra.beatBoard.lanes[1].name], ['Linka A', 'Linka B']);
  send(a, b);
  eq('… no record (none of the mirror)', [open(ra).length, open(b.read(base())).length], [0, 0]);
}

// A document with the old metadata (`f/meta`, one value – an older app writing it): a record per field, which the
// list can apply.
{
  const { a, b } = pair(1, 2);
  const m0 = { title: 'Film', author: 'Jana' };
  // (only the one value, as an older app has it)
  for (const k of [...a.doc.getMap('meta').keys()]) a.doc.getMap('meta').delete(k);
  a.doc.getMap('f').set('meta', JSON.stringify(m0));
  send(a, b);
  a.read(base());
  b.read(base());
  b.doc.getMap('f').set('meta', JSON.stringify({ ...m0, title: 'Film B' }));
  a.doc.getMap('f').set('meta', JSON.stringify({ ...m0, title: 'Film A' }));
  send(b, a);
  send(a, b);
  const ra = a.read(base());
  const rec = open(ra).find((c) => c.place?.col === 'f' && c.place?.item === 'meta');
  eq('old f/meta: a record of the title', [rec?.place?.field, [rec?.kept, rec?.other].sort()], ['title', ['Film A', 'Film B']]);
  const back = clone(ra);
  eq('old f/meta: the other title can be used', rec ? resolveConflict(back, rec.id, 'other').ok : false, true);
}

// A version too long for a record: the record still says what was replaced (`cut`), never nothing.
{
  const { a, b } = pair(1, 2);
  const long = (c: string) => c.repeat(20_000);
  const pa = clone(a.read(base()));
  const pb = clone(b.read(base()));
  pb.beatBoard.beats[0].text = long('b');
  pa.beatBoard.beats[0].text = long('a');
  b.pushData(pb);
  a.pushData(pa);
  send(b, a);
  send(a, b);
  const rec = open(a.read(base())).find((c) => c.place?.col === 'beats' && c.place?.field === 'text');
  eq('a long text replaced: a record, its versions left out (cut)', [!!rec, rec?.cut, rec?.kept, rec?.other], [true, true, undefined, undefined]);
}

// A local edit pushed over a collaborator's edit this session has not read yet (online, within the push delay): merged
// with it – another field of the card taken from the collaborator, the same field a record (the local value written).
{
  const { a, b } = pair(1, 2);
  const pa = clone(a.read(base()));
  const pb = clone(b.read(base()));
  pb.beatBoard.beats[0].title = 'Titulek od B';
  b.pushData(pb);
  send(b, a); // arrives, not read yet
  pa.beatBoard.beats[0].text = 'Text od A';
  a.pushData(pa);
  send(a, b);
  const ra = a.read(base());
  const rb = b.read(base());
  eq('push over an unread edit, other fields: both kept', [ra.beatBoard.beats[0].title, ra.beatBoard.beats[0].text, rb.beatBoard.beats[0].title, rb.beatBoard.beats[0].text], ['Titulek od B', 'Text od A', 'Titulek od B', 'Text od A']);
  eq('… no record', open(ra).length, 0);
  // The same field.
  const pa2 = clone(ra);
  const pb2 = clone(rb);
  pb2.beatBoard.beats[0].title = 'B znovu';
  b.pushData(pb2);
  send(b, a);
  pa2.beatBoard.beats[0].title = 'A znovu';
  a.pushData(pa2);
  send(a, b);
  const ra2 = a.read(base());
  const rec = open(ra2).find((c) => c.place?.col === 'beats' && c.place?.field === 'title');
  eq('push over an unread edit, the same field: the local value, the other one a record', [ra2.beatBoard.beats[0].title, rec?.kept, rec?.other], ['A znovu', 'A znovu', 'B znovu']);
  eq('… the same on the other device', open(b.read(base())).map((c) => c.id), open(ra2).map((c) => c.id));
  // An element's synopsis the same way.
  const pa3 = clone(a.read(base()));
  const pb3 = clone(b.read(base()));
  pb3.blocks[0].synopsis = 'Synopse B';
  b.pushBlocks(pb3.blocks);
  send(b, a);
  pa3.blocks[0].synopsis = 'Synopse A';
  a.pushBlocks(pa3.blocks);
  send(a, b);
  const r3 = a.read(base());
  const syn = open(r3).find((c) => c.place?.col === 'blocks' && c.place?.field === 'synopsis');
  eq('synopsis pushed over an unread one: the local value, the other one a record', [r3.blocks[0].synopsis, syn?.kept, syn?.other], ['Synopse A', 'Synopse A', 'Synopse B']);
}

// A peek (commit false) writes nothing: the records are written by the next read.
{
  const { a, b, q } = pair(1, 2);
  edit(b, q, 'x');
  edit(a, q, 'y');
  send(b, a);
  a.read(base(), false);
  eq('a peek writes no record', a.doc.getMap('conflicts').size, 0);
  eq('… the next read does', a.doc.getMap('conflicts').size === 0 && open(a.read(base())).length > 0, true);
}

// An engine without the hooks (file merges, temporary engines): nothing found, nothing merged – as before.
{
  const a = new SyncEngine();
  a.seed(base());
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = clone(a.read(base()));
  const pb = clone(b.read(base()));
  pb.beatBoard.beats[0].title = 'B';
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc), REMOTE_ORIGIN);
  pa.beatBoard.beats[0].title = 'A';
  a.pushData(pa);
  eq('no hooks: no record, the local value written', [a.doc.getMap('conflicts').size, a.read(base()).beatBoard.beats[0].title], [0, 'A']);
}


// ------------------------------------------------------------------ #571, #573 (D-199)

/** A device whose kept versions outlive it (rows as in the device's database). */
interface Dev {
  e: SyncEngine;
  anc: Ancestors;
  rows: Map<string, AncestorRow>;
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const { ancestors } = watchOverwrites(e, [REMOTE_ORIGIN], {
    put: (l) => l.forEach((x) => rows.set(x.id, clone(x))),
    del: (ids) => ids.forEach((i) => rows.delete(i)),
  });
  return { e, anc: ancestors, rows };
};
/** The device restarted: a new document and client, the kept versions read first, then its local copy. */
const restart = (d: Dev, client: number, rows = d.rows): Dev => {
  const n = dev(client, rows);
  n.anc.load([...rows.values()]);
  Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(d.e.doc), REMOTE_ORIGIN);
  n.e.read(base());
  return n;
};
const full = (): Project => {
  const p = base();
  p.schedule.days.push({ id: 'd1', date: '2027-01-01', title: 'Den', callTime: '07:00', notes: '', items: [{ id: 'b1', isBanner: true, bannerKind: 'note', label: 'Oběd' } as never] });
  p.schedule.days.push({ id: 'd2', date: '2027-01-02', title: 'Druhý', callTime: '07:00', notes: '', items: [] });
  return p;
};
const pairDev = (ca: number, cb: number, p = full()) => {
  const a = dev(ca);
  a.e.seed(p);
  a.e.pushData(p);
  const b = dev(cb);
  send(a.e, b.e);
  a.e.read(base());
  b.e.read(base());
  return { a, b };
};
const change = (e: SyncEngine, f: (p: Project) => void) => {
  const p = clone(e.read(base()));
  f(p);
  e.pushBlocks(p.blocks);
  e.pushData(p);
};
/** Everything exchanged and read until nothing more is written; the rounds needed (99 = it never ends). */
const converge = (...es: SyncEngine[]): number => {
  for (let n = 0; n < 12; n++) {
    let writes = 0;
    const offs = es.map((e) => {
      const f = () => void writes++;
      e.doc.on('update', f);
      return () => e.doc.off('update', f);
    });
    for (const x of es) for (const y of es) if (x !== y) send(x, y);
    for (const e of es) {
      const p = clone(e.read(base()));
      // The app's next push of what it was just shown writes nothing.
      const before = writes;
      e.pushBlocks(p.blocks);
      e.pushData(p);
      if (writes !== before) {
        fails++;
        console.log('FAIL a push of what was just read writes');
      }
    }
    offs.forEach((o) => o());
    if (!writes) return n;
  }
  return 99;
};
const content = (e: SyncEngine) => {
  const out: Record<string, unknown> = { blocks: e.blocks.toJSON() };
  for (const c of [...COLLECTIONS, 'f', 'mv']) out[c] = Object.fromEntries(Object.entries(e.doc.getMap(c).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1)));
  return out;
};
const same = (name: string, ...es: SyncEngine[]) => es.slice(1).forEach((e, i) => eq(`${name}: device ${i + 2} has the same document`, content(e), content(es[0])));
const ends = (name: string, n: number) => eq(`${name}: the exchange ends`, n < 8, true);
const day1 = (p: Project) => p.schedule.days.find((x) => x.id === 'd1');
const values = (p: Project) => open(p).map((c) => [c.kind, `${c.place?.col}/${c.place?.field}`, [c.kept, c.other].sort().join(' | ')]).sort();

// Point 1: different fields of one item, one device offline – both stay, nothing to decide; also after the offline
// device was restarted before it connected.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  for (const bFirst of [true, false]) {
    for (const restarted of [false, true]) {
      const name = `other fields, clients ${ca}/${cb}, ${bFirst ? 'offline' : 'online'} arrives first${restarted ? ', restarted' : ''}`;
      const { a, b: b0 } = pairDev(ca, cb);
      let b = b0;
      change(a.e, (p) => {
        p.beatBoard.beats[0].title = 'Titulek A';
        day1(p)!.title = 'Den A';
      });
      change(b.e, (p) => (p.beatBoard.beats[0].text = 'Text B1'));
      change(b.e, (p) => {
        p.beatBoard.beats[0].text = 'Text B2';
        day1(p)!.notes = 'Poznámka B';
      });
      if (restarted) b = restart(b, cb + 10);
      if (bFirst) send(b.e, a.e);
      else send(a.e, b.e);
      a.e.read(base());
      b.e.read(base());
      ends(name, converge(a.e, b.e));
      same(name, a.e, b.e);
      const p = a.e.read(base());
      eq(`${name}: both edits of the card and of the day`, [p.beatBoard.beats[0].title, p.beatBoard.beats[0].text, day1(p)?.title, day1(p)?.notes], ['Titulek A', 'Text B2', 'Den A', 'Poznámka B']);
      eq(`${name}: no record`, values(p), []);
    }
  }
}

// The same field and another one: the other one merged, the same field a record (whole, no mark in the text).
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const name = `one field the same, clients ${ca}/${cb}`;
  const { a, b } = pairDev(ca, cb);
  change(a.e, (p) => {
    p.beatBoard.beats[0].title = 'Titulek A';
    p.beatBoard.beats[0].text = 'Úplně jiný text od A.';
  });
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Zcela nový text od B.'));
  ends(name, converge(a.e, b.e));
  same(name, a.e, b.e);
  const p = a.e.read(base());
  eq(`${name}: the other field merged`, p.beatBoard.beats[0].title, 'Titulek A');
  eq(`${name}: a record of the text only`, values(p), [['value', 'beats/text', 'Zcela nový text od B. | Úplně jiný text od A.']]);
  eq(`${name}: kept = what is shown, no mark in it`, open(p)[0].kept, p.beatBoard.beats[0].text);
}

// Neither device knows the common version (its storage lost): every differing field is a record, nothing lost.
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Titulek A'));
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Text B'));
  const a2 = dev(11);
  const b2 = dev(12);
  for (const [n, o] of [
    [a2, a],
    [b2, b],
  ] as const) {
    n.anc.unknown = true;
    Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(o.e.doc), REMOTE_ORIGIN);
    n.e.read(base());
  }
  ends('no common version', converge(a2.e, b2.e));
  same('no common version', a2.e, b2.e);
  eq('no common version: a record of each differing field', values(a2.e.read(base())).map((v) => v[1]), ['beats/text', 'beats/title']);
}

// An item new on both sides under one key (the metadata's field set for the first time on both).
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => (p.meta.author = 'Jana'));
  change(b.e, (p) => (p.meta.author = 'Petr'));
  ends('new on both sides', converge(a.e, b.e));
  same('new on both sides', a.e, b.e);
  eq('new on both sides: one record', values(a.e.read(base())), [['value', 'f/author', 'Jana | Petr']]);
}

// Point 2: the offline device's typing arrives in parts and is read between them – a record of the final value only.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  for (const parts of [2, 4]) {
    for (const readBetween of ['each', 'none', 'first'] as const) {
      for (const lost of [false, true]) {
        const name = `typing in ${parts} parts, clients ${ca}/${cb}${readBetween === 'each' ? ', read between' : readBetween === 'first' ? ', read after the first' : ''}${lost ? ', common version unknown' : ''}`;
        const { a, b } = pairDev(ca, cb);
        const ups: Uint8Array[] = [];
        b.e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && ups.push(u)));
        change(a.e, (p) => (p.beatBoard.beats[0].title = 'Alfa'));
        for (let n = 1; n <= parts; n++) change(b.e, (p) => (p.beatBoard.beats[0].title = n === parts ? 'Sekvence' : 'Sekvence'.slice(0, n)));
        let to = a;
        if (lost) {
          to = dev(ca + 20);
          to.anc.unknown = true;
          Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
          to.e.read(base());
        }
        ups.slice().forEach((u, n) => {
          Y.applyUpdate(to.e.doc, u, REMOTE_ORIGIN);
          if (readBetween === 'each' || (readBetween === 'first' && !n)) to.e.read(base());
        });
        ends(name, converge(to.e, b.e));
        same(name, to.e, b.e);
        const p = to.e.read(base());
        eq(`${name}: one record, with the final value`, values(p), [['value', 'beats/title', 'Alfa | Sekvence']]);
        eq(`${name}: … kept = what is shown`, open(p)[0]?.kept, p.beatBoard.beats[0].title);
      }
    }
  }
}

// The other device merged the first part of an edit still being typed; its merge comes back before the rest is
// delivered: the typing continues over its own part – no conflict of a device with itself.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const name = `a merge of a part comes back, clients ${ca}/${cb}`;
  const { a, b } = pairDev(ca, cb);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Titulek A'));
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Popi'));
  send(b.e, a.e);
  a.e.read(base()); // merged with „Popi“
  const p = clone(b.e.read(base()));
  p.beatBoard.beats[0].text = 'Popis celý';
  b.e.pushData(p);
  send(a.e, b.e);
  b.e.read(base());
  ends(name, converge(a.e, b.e));
  same(name, a.e, b.e);
  const f = a.e.read(base());
  eq(name, [f.beatBoard.beats[0].title, f.beatBoard.beats[0].text, values(f)], ['Titulek A', 'Popis celý', []]);
}

// Three devices, the third only watching: it writes nothing and has the same.
{
  const { a, b } = pairDev(1, 2);
  const c = dev(3);
  send(a.e, c.e);
  c.e.read(base());
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Titulek A'));
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Text B'));
  send(a.e, c.e);
  c.e.read(base());
  send(b.e, c.e);
  let wrote = 0;
  c.e.doc.on('update', () => void wrote++);
  c.e.read(base());
  eq('a third device writes nothing about it', wrote, 0);
  ends('three devices', converge(a.e, b.e, c.e));
  same('three devices', a.e, b.e, c.e);
  const p = c.e.read(base());
  eq('three devices: both edits, no record', [p.beatBoard.beats[0].title, p.beatBoard.beats[0].text, values(p)], ['Titulek A', 'Text B', []]);
}

// Point 3: an item edited offline, deleted on the other device – it comes back with the edit, and the list says so.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  for (const restarted of [false, true]) {
    const name = `edited × deleted, clients ${ca}/${cb}${restarted ? ', the deleting device restarted' : ''}`;
    const { a: a0, b } = pairDev(ca, cb);
    let a = a0;
    change(a.e, (p) => (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd2')));
    if (restarted) a = restart(a, ca + 10);
    change(b.e, (p) => (p.schedule.days[1].notes = 'Vzít deštník'));
    ends(name, converge(a.e, b.e));
    same(name, a.e, b.e);
    const p = a.e.read(base());
    eq(`${name}: the day is back with the note`, p.schedule.days.find((x) => x.id === 'd2')?.notes, 'Vzít deštník');
    eq(`${name}: a record says it was deleted`, open(p).map((c) => [c.kind, c.place, c.kept, c.other]), [['deleted', { col: 'sdays', item: 'd2', field: 'notes' }, 'Natáčecí den „Druhý“ · poznámky', 'Vzít deštník']]);
  }
}
// A deletion taken back (Zpět): no edit, no record.
{
  const { a, b } = pairDev(1, 2);
  const day = clone(a.e.read(base()).schedule.days[1]);
  change(a.e, (p) => (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd2')));
  send(a.e, b.e);
  b.e.read(base());
  change(a.e, (p) => p.schedule.days.push(day));
  ends('a deletion taken back', converge(a.e, b.e));
  const p = b.e.read(base());
  eq('a deletion taken back: the day there, no record', [p.schedule.days.map((x) => x.id).sort(), values(p)], [['d1', 'd2'], []]);
}
// Deleted here over the collaborator's edit not read yet; edited here over their deletion not read yet.
{
  const { a, b } = pairDev(1, 2);
  const pa = clone(a.e.read(base()));
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Úprava B'));
  send(b.e, a.e);
  pa.beatBoard.beats = [];
  a.e.pushData(pa);
  ends('deleted over an unread edit', converge(a.e, b.e));
  same('deleted over an unread edit', a.e, b.e);
  const p = a.e.read(base());
  eq('deleted over an unread edit: the card stays with the edit, a record', [p.beatBoard.beats[0]?.text, open(p).map((c) => [c.kind, c.other])], ['Úprava B', [['deleted', 'Úprava B']]]);
}
{
  const { a, b } = pairDev(1, 2);
  const pa = clone(a.e.read(base()));
  change(b.e, (p) => (p.beatBoard.beats = []));
  send(b.e, a.e);
  pa.beatBoard.beats[0].text = 'Úprava A';
  a.e.pushData(pa);
  eq('edited over an unread deletion: recorded at once', open(a.e.read(base())).map((c) => c.kind), ['deleted']);
  ends('edited over an unread deletion', converge(a.e, b.e));
  same('edited over an unread deletion', a.e, b.e);
  const p = b.e.read(base());
  eq('edited over an unread deletion: the card back with the edit, a record', [p.beatBoard.beats[0]?.text, open(p).map((c) => [c.kind, c.other])], ['Úprava A', [['deleted', 'Úprava A']]]);
}
// A deletion nobody edited against: the item goes, no record.
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => (p.beatBoard.beats = []));
  change(b.e, (p) => (p.meta.title = 'Jiný'));
  ends('a plain deletion', converge(a.e, b.e));
  eq('a plain deletion: gone, no record', [b.e.read(base()).beatBoard.beats.length, values(b.e.read(base()))], [0, []]);
}
// A banner edited offline, its whole day deleted: the day stays deleted, the banner's text is in the record.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const name = `a banner of a deleted day, clients ${ca}/${cb}`;
  const { a, b } = pairDev(ca, cb);
  change(a.e, (p) => (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd1')));
  change(b.e, (p) => ((p.schedule.days[0].items[0] as { label?: string }).label = 'Oběd ve 13:15'));
  ends(name, converge(a.e, b.e));
  same(name, a.e, b.e);
  const p = b.e.read(base());
  eq(name, [p.schedule.days.map((x) => x.id), open(p).map((c) => [c.kind, c.place?.col, c.other])], [['d2'], [['deleted', 'strips', 'Oběd ve 13:15']]]);
}

// A banner added offline to a day deleted meanwhile: it has no day to be shown in – its text is in the record.
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => (p.schedule.days = p.schedule.days.filter((x) => x.id !== 'd1')));
  change(b.e, (p) => void p.schedule.days[0].items.push({ id: 'b2', isBanner: true, bannerKind: 'note', label: 'Přesun na Hrad' } as never));
  ends('a banner added to a deleted day', converge(a.e, b.e));
  same('a banner added to a deleted day', a.e, b.e);
  const p = b.e.read(base());
  eq('a banner added to a deleted day', [p.schedule.days.map((x) => x.id), open(p).map((c) => [c.kind, c.place?.item, c.other])], [['d2'], [['deleted', 'b2', 'Přesun na Hrad']]]);
}

// #573: the first alternate of the project, taken into the script and back before anything is read – one alternate on
// both devices, whatever the number of switches.
for (const switches of [1, 2, 5]) {
  const { a, b } = pairDev(1, 2);
  const p = clone(a.e.read(base()));
  const push = () => {
    a.e.pushBlocks(p.blocks);
    a.e.pushData(p);
  };
  const blk = p.blocks[1];
  saveAsAlt(p, blk);
  push();
  blk.text = 'Petr vstane a jde.';
  push();
  for (let n = 0; n < switches; n++) {
    const v = cycleAlt(p, blk, 1)!;
    blk.text = v.text;
    push();
  }
  send(a.e, b.e);
  eq(`#573 ${switches}× switched: one alternate at the colleague`, altsFor(b.e.read(base()), 'a1').length, 1);
  eq(`#573 ${switches}× switched: one alternate here after a read`, altsFor(a.e.read(base()), 'a1').length, 1);
  ends('#573', converge(a.e, b.e));
  same('#573', a.e, b.e);
}
// … the stash the same way (put away, returned).
{
  const { a, b } = pairDev(1, 2);
  const p = clone(a.e.read(base()));
  const r = addItem(p, [{ id: 'x1', type: 'action', text: 'Odložené.' }]) as { item: { id: string } };
  a.e.pushData(p);
  removeItem(p, r.item.id);
  a.e.pushData(p);
  send(a.e, b.e);
  eq('#573 stash: an item put away and returned is not left at the colleague', [b.e.doc.getMap('stash').size, b.e.doc.getMap('sblk').size], [0, 0]);
}
// … and a section started here still deletes nothing it did not write.
{
  const { a, b } = pairDev(1, 2);
  const p = clone(a.e.read(base()));
  change(b.e, (q) => void saveAsAlt(q, q.blocks[1]));
  send(b.e, a.e); // arrives, not read yet
  saveAsAlt(p, p.blocks[0]);
  a.e.pushData(p);
  p.alts = [];
  a.e.pushData(p);
  eq('#573 a collaborator\'s alternate not read yet is never deleted', altsFor(a.e.read(base()), 'a1').length, 1);
}
// … nor one it knows of, when the project's own list of alternates is not known (an older file replayed).
{
  const { a, b } = pairDev(1, 2);
  change(b.e, (q) => void saveAsAlt(q, q.blocks[1]));
  send(b.e, a.e);
  const p = clone(a.e.read(base()));
  delete p.alts;
  saveAsAlt(p, p.blocks[0]);
  a.e.pushData(p);
  eq('#573 a list started anew never deletes the alternates there', [altsFor(a.e.read(base()), 'a1').length, altsFor(a.e.read(base()), 's1').length], [1, 1]);
}
// An alternate deleted here while a collaborator's edit of it was not read yet: it stays (D-172).
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => void saveAsAlt(p, p.blocks[1]));
  send(a.e, b.e);
  const pa = clone(a.e.read(base()));
  change(b.e, (p) => void updateAltText(p, p.alts![0].id, 'Přepsaná alternativa'));
  send(b.e, a.e);
  pa.alts = [];
  a.e.pushData(pa);
  eq('an alternate edited meanwhile stays', a.e.read(base()).alts?.map((x) => x.text), ['Přepsaná alternativa']);
}

// Two pushes over a collaborator's edit not read yet: the second one does not take their field back either.
{
  const { a, b } = pairDev(1, 2);
  const p = clone(b.e.read(base()));
  change(a.e, (q) => (day1(q)!.title = 'Den A'));
  send(a.e, b.e); // arrives, not read yet
  day1(p)!.notes = 'P';
  b.e.pushData(p);
  day1(p)!.notes = 'Poznámka';
  b.e.pushData(p);
  const f = b.e.read(base());
  eq('two pushes over an unread edit: both fields', [day1(f)?.title, day1(f)?.notes, values(f)], ['Den A', 'Poznámka', []]);
}

// The collaborator's version replaced this device's own one and was not read yet when the typing goes on: the edit
// continues the own version – no conflict of a field only one of them changed, no record of the part typed first.
{
  const { a, b } = pairDev(2, 1);
  change(b.e, (q) => (day1(q)!.notes = 'Vzít'));
  const p = clone(b.e.read(base()));
  change(a.e, (q) => (day1(q)!.title = 'Den A'));
  p.blocks[0].synopsis = 'Ráno B';
  b.e.pushBlocks(p.blocks);
  change(a.e, (q) => (q.blocks[0].synopsis = 'Ráno A'));
  send(a.e, b.e); // arrives, not read yet
  day1(p)!.notes = 'Vzít deštník';
  p.blocks[0].synopsis = 'Ráno B, dlouhé';
  b.e.pushBlocks(p.blocks);
  b.e.pushData(p);
  ends('typing goes on before a read', converge(a.e, b.e));
  same('typing goes on before a read', a.e, b.e);
  const f = b.e.read(base());
  eq('typing goes on before a read: both fields, one record with the last synopsis', [day1(f)?.title, day1(f)?.notes, values(f)], ['Den A', 'Vzít deštník', [['value', 'blocks/synopsis', 'Ráno A | Ráno B, dlouhé']]]);
}

// What the G4 of #571 found: a value returned to an older one, an edit replaced and then deleted, a pair of values that
// conflicts again, a record both have seen, new items on both sides, a cleared field, silent changes.
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const n = (x: string) => `clients ${ca}/${cb}, ${x}`;
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.callTime = '08:00'));
    change(a.e, (p) => (day1(p)!.callTime = '09:00'));
    converge(a.e, b.e);
    change(a.e, (p) => (day1(p)!.callTime = '10:00'));
    change(b.e, (p) => (day1(p)!.callTime = '08:00'));
    ends(n('back to an older value'), converge(a.e, b.e));
    eq(n('back to an older value: a record'), values(b.e.read(base())), [['value', 'sdays/callTime', '08:00 | 10:00']]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (p.beatBoard.beats[0].title = 'Titulek A'));
    change(b.e, (p) => (p.beatBoard.beats[0].start = 7));
    change(b.e, (p) => (p.beatBoard.beats = []));
    ends(n('edited × moved and deleted'), converge(a.e, b.e));
    same(n('edited × moved and deleted'), a.e, b.e);
    const p = a.e.read(base());
    eq(n('edited × moved and deleted: the edit stays, told'), [p.beatBoard.beats[0]?.title, open(p).map((c) => [c.kind, c.place?.field, c.other])], ['Titulek A', [['deleted', 'title', 'Titulek A']]]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.notes = 'Y'));
    for (const v of ['X', 'X2', 'X']) {
      change(b.e, (p) => (day1(p)!.notes = v));
      send(b.e, a.e);
      a.e.read(base());
    }
    ends(n('the same pair again'), converge(a.e, b.e));
    eq(n('the same pair again: one record of the last values'), values(a.e.read(base())), [['value', 'sdays/notes', 'X | Y']]);
    // Both have seen it: a later knowing change leaves the record.
    change(b.e, (p) => (day1(p)!.notes = 'Z'));
    ends(n('a later knowing change'), converge(a.e, b.e));
    eq(n('a later knowing change: the record stays'), [day1(a.e.read(base()))!.notes, values(a.e.read(base()))], ['Z', [['value', 'sdays/notes', 'X | Y']]]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (q.meta.contactR = 'Agentura B'));
    send(b.e, a.e); // arrives, not read yet
    p.meta.contactR = 'Agentura A';
    a.e.pushData(p);
    ends(n('a field new on both sides'), converge(a.e, b.e));
    eq(n('a field new on both sides: a record'), values(b.e.read(base())), [['value', 'f/contactR', 'Agentura A | Agentura B']]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (q) => (q.meta.contactR = 'Agentura'));
    converge(a.e, b.e);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (q.meta.contactR = 'Agentura B'));
    send(b.e, a.e);
    delete p.meta.contactR;
    a.e.pushData(p);
    ends(n('a field cleared over an unread edit'), converge(a.e, b.e));
    eq(n('a field cleared over an unread edit: a record'), [b.e.read(base()).meta.contactR ?? '', values(b.e.read(base()))], ['', [['value', 'f/contactR', ' | Agentura B']]]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (q.beatBoard.beats = []));
    send(b.e, a.e);
    p.beatBoard.beats[0].start = 9;
    a.e.pushData(p);
    eq(n('moved over an unread deletion: not written back even for a moment'), a.e.doc.getMap('beats').has('k1'), false);
    ends(n('moved over an unread deletion'), converge(a.e, b.e));
    eq(n('moved over an unread deletion: stays deleted'), [a.e.read(base()).beatBoard.beats.length, open(a.e.read(base())).length], [0, 0]);
    same(n('moved over an unread deletion'), a.e, b.e);
  }
  {
    const { a, b } = pairDev(ca, cb);
    change(b.e, (p) => (day1(p)!.notes = 'Vzít'));
    change(a.e, (p) => (day1(p)!.title = 'Den A'));
    send(a.e, b.e);
    b.e.read(base());
    change(b.e, (p) => (day1(p)!.notes = ''));
    send(b.e, a.e);
    const f = a.e.read(base());
    eq(n('cleared after a merge: stays cleared'), [day1(f)!.title, day1(f)!.notes, values(f)], ['Den A', '', []]);
  }
  {
    const { a, b } = pairDev(ca, cb);
    change(b.e, (p) => (p.blocks[0].synopsis = 'Ráno B'));
    const p = clone(b.e.read(base()));
    change(a.e, (q) => (q.blocks[0].synopsis = 'Ráno A'));
    send(a.e, b.e);
    p.blocks[0].synopsis = 'Ráno';
    b.e.pushBlocks(p.blocks);
    const f = b.e.read(base());
    ends(n('a synopsis returned before a read'), converge(a.e, b.e));
    // (Returned to what both knew: the other device's change alone is left, whichever is shown – #695.)
    eq(n('a synopsis returned before a read'), [f.blocks[0].synopsis, open(f).flatMap((c) => [c.kept, c.other])], ['Ráno A', []]);
  }
  // An edit made right after a conflict, before the other device's merge of the same two comes: it holds (#695).
  for (const [was, x, y, now] of [['Jana jde', 'Jana jde pomalu', 'Jana jde rychle', 'Jana jde'], ['auto jede', 'auto bílý jede', 'auto zlý jede', 'auto jede'], ['100', '150', '200', '']] as const) {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.title = was));
    converge(a.e, b.e);
    change(a.e, (p) => (day1(p)!.title = x));
    change(b.e, (p) => (day1(p)!.title = y));
    const u = Y.encodeStateAsUpdate(b.e.doc);
    send(a.e, b.e);
    Y.applyUpdate(a.e.doc, u, REMOTE_ORIGIN);
    b.e.read(base());
    const shown = day1(a.e.read(base()))!.title;
    const end = now || (shown === x ? y : x);
    change(a.e, (p) => (day1(p)!.title = end));
    ends(n(`„${shown}“ changed to „${end}“ right after a conflict`), converge(a.e, b.e));
    eq(n(`„${shown}“ changed to „${end}“ right after a conflict: stays`), [a, b].map((d) => day1(d.e.read(base()))!.title), [end, end]);
  }
  {
    // A synopsis cleared and written anew is no part of the other one's text.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (p.blocks[0].synopsis = 'Jana jde domů a pláče'));
    converge(a.e, b.e);
    change(a.e, (p) => (p.blocks[0].synopsis = ''));
    change(a.e, (p) => (p.blocks[0].synopsis = 'Jana pláče'));
    change(b.e, (p) => (p.blocks[0].synopsis = 'Jana jde domů a pláče hořce'));
    ends(n('a synopsis written anew'), converge(a.e, b.e));
    const f = a.e.read(base());
    eq(n('a synopsis written anew: both texts are there'), [...new Set([f.blocks[0].synopsis, ...open(f).flatMap((c) => [c.kept, c.other])])].sort(), ['Jana jde domů a pláče hořce', 'Jana pláče']);
  }
  {
    // A text of a very long history: a word written and taken out does not come back.
    const { a, b } = pairDev(ca, cb);
    const raw = JSON.parse(a.e.doc.getMap<string>('sdays').get('d1')!) as Record<string, unknown>;
    a.e.doc.transact(() => {
      for (let i = 0; i < 20_050; i++) a.e.doc.getMap('sdays').set('d1', JSON.stringify({ ...raw, title: `Den ${i}` }));
      a.e.doc.getMap('sdays').set('d1', JSON.stringify({ ...raw, title: 'Kavárna má dva vchody.' }));
    });
    send(a.e, b.e);
    [a, b].forEach((d) => d.e.read(base()));
    change(a.e, (p) => (day1(p)!.title = 'Kavárna kočka má dva vchody.'));
    const a1 = Y.encodeStateAsUpdate(a.e.doc);
    change(b.e, (p) => (day1(p)!.title = 'Kavárna má dva staré vchody.'));
    send(b.e, a.e);
    change(a.e, (p) => (day1(p)!.title = day1(p)!.title.replace('kočka ', '')));
    change(b.e, (p) => (day1(p)!.title = 'Kavárna má dva staré vchody a okno.'));
    Y.applyUpdate(b.e.doc, a1, REMOTE_ORIGIN);
    b.e.read(base());
    ends(n('a very long history'), converge(a.e, b.e));
    eq(n('a very long history: the word taken out stays out'), [a, b].map((d) => day1(d.e.read(base()))!.title), Array(2).fill('Kavárna má dva staré vchody a okno.'));
  }
  // A text written over by one that has not come here yet: another device tells first that it is gone – what its whole
  // state says after it was offline –, and the writer of the new one is away for good (#748).
  for (const [name, get, set] of [
    ['a synopsis', (p: Project) => p.blocks[0].synopsis ?? '', (p: Project, v: string) => void (p.blocks[0].synopsis = v || undefined)],
    ['a metadata field', (p: Project) => p.meta.author, (p: Project, v: string) => void (p.meta.author = v)],
    ['an optional metadata field', (p: Project) => p.meta.subtitle ?? '', (p: Project, v: string) => void (p.meta.subtitle = v || undefined)],
    ['a card', (p: Project) => p.beatBoard.beats[0]?.text ?? '', (p: Project, v: string) => void (p.beatBoard.beats[0].text = v)],
  ] as const) {
    const start = () => {
      const { a, b } = pairDev(ca, cb);
      change(a.e, (p) => set(p, 'Ráno'));
      send(a.e, b.e);
      b.e.read(base());
      const c = dev(9);
      send(a.e, c.e);
      c.e.read(base());
      return { a, b, c };
    };
    /** What is gone in a device, nothing of what is new. */
    const gone = (e: SyncEngine) => Y.encodeStateAsUpdate(e.doc, Y.encodeStateVector(e.doc));
    const state = (...es: SyncEngine[]) => es.map((e) => ((p) => [get(p), open(p).flatMap((c) => [c.kept, c.other]).sort()])(e.read(base())));
    for (const how of ['read', 'not read', 'restarted', 'written on', 'one place', 'in parts', 'in parts, not read', 'in parts, restarted'] as const) {
      if (name === 'a card' && how === 'in parts, restarted') continue; // (a limit, D-248)
      const { a, b, c } = start();
      let d = b;
      change(b.e, (p) => set(p, 'Ráno prší'));
      const text = how === 'one place' ? 'Ráno sněží' : 'Dnes je Ráno';
      const parts: Uint8Array[] = [];
      for (const t of how.startsWith('in parts') ? ['Dnes Ráno', text] : [text]) {
        const had = Y.encodeStateVector(c.e.doc);
        change(c.e, (p) => set(p, t));
        parts.push(Y.encodeStateAsUpdate(c.e.doc, had));
      }
      const w = Y.encodeStateAsUpdate(c.e.doc);
      send(b.e, a.e);
      a.e.read(base());
      Y.applyUpdate(a.e.doc, w, REMOTE_ORIGIN);
      a.e.read(base());
      const p = clone(b.e.read(base()));
      Y.applyUpdate(b.e.doc, gone(a.e), REMOTE_ORIGIN);
      if (how === 'written on') {
        set(p, 'Ráno prší a hřmí');
        b.e.pushBlocks(p.blocks);
        b.e.pushData(p);
      } else if (!how.includes('not read')) change(b.e, () => {}); // (read, then pushed as the app does: nothing changed)
      if (how.includes('restarted')) d = restart(b, cb + 20);
      for (const u of parts) {
        // (Before each read the app sends what the project here has: nothing changed in it.)
        const q = how.includes('not read') || how === 'written on' ? null : clone(d.e.read(base()));
        Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN);
        if (!q) continue;
        d.e.pushBlocks(q.blocks);
        d.e.pushData(q);
        d.e.read(base());
      }
      d.e.read(base());
      ends(n(`${name} written over by one not here yet, ${how}`), converge(a.e, d.e));
      const both = how === 'written on' ? 'Dnes je Ráno prší a hřmí' : 'Dnes je Ráno prší';
      // (A card: maybe with a record that it was deleted, D-248.)
      if (name === 'a card' && how !== 'one place') eq(n(`${name} written over by one not here yet, ${how}: both are there`), state(a.e, d.e).map(([v]) => v), Array(2).fill(both));
      else if (how !== 'one place') eq(n(`${name} written over by one not here yet, ${how}: both are there`), state(a.e, d.e), Array(2).fill([both, []]));
      else eq(n(`${name} written over by one not here yet, ${how}: both are there`), state(a.e, d.e).map(([v, r]) => [v !== '', r]), Array(2).fill([true, ['Ráno prší', 'Ráno sněží']]));
    }
    if (name !== 'a card') for (const how of ['at once', 'read', 'nothing sent before', 'nothing sent before, read', 'a part with a merge'] as const) {
      const read = how.endsWith('read');
      // Written on after the first part of the other text came, gone already: what is new in that part stays too.
      const { a, b, c } = start();
      change(a.e, (p) => set(p, 'Ráno je tma'));
      for (const d of [b, c]) {
        send(a.e, d.e);
        d.e.read(base());
      }
      if (!how.startsWith('nothing sent before')) change(b.e, (p) => set(p, 'Ráno prší je tma'));
      const parts: Uint8Array[] = [];
      for (const t of ['Dnes Ráno', ' venku']) {
        const had = Y.encodeStateVector(c.e.doc);
        change(c.e, (p) => set(p, t[0] === ' ' ? get(p) + t : get(p).replace('Ráno', t)));
        if (how === 'a part with a merge' && t[0] !== ' ') {
          send(b.e, c.e);
          c.e.read(base());
        }
        parts.push(Y.encodeStateAsUpdate(c.e.doc, had));
      }
      send(b.e, a.e);
      a.e.read(base());
      for (const u of parts) Y.applyUpdate(a.e.doc, u, REMOTE_ORIGIN);
      a.e.read(base());
      const p = clone(b.e.read(base()));
      Y.applyUpdate(b.e.doc, gone(a.e), REMOTE_ORIGIN);
      Y.applyUpdate(b.e.doc, parts[0], REMOTE_ORIGIN);
      if (read) change(b.e, (q) => set(q, how === 'read' ? 'Večer' : 'Ráno je tma'));
      else {
        set(p, 'Ráno prší a hřmí je tma');
        b.e.pushBlocks(p.blocks);
        b.e.pushData(p);
      }
      b.e.read(base());
      Y.applyUpdate(b.e.doc, parts[1], REMOTE_ORIGIN);
      b.e.read(base());
      ends(n(`${name} written on after a part of the other, ${how}`), converge(a.e, b.e));
      const got = state(a.e, b.e);
      if (!read) eq(n(`${name} written on after a part of the other, ${how}: both are there`), got, Array(2).fill(['Dnes Ráno prší a hřmí je tma venku', []]));
      eq(n(`${name} written on after a part of the other, ${how}: every word is there`), [got[0][0] === got[1][0], ...(read ? [how === 'read' ? 'Večer' : 'je tma', 'Dnes'] : ['prší a hřmí', 'Dnes']).filter((x) => !JSON.stringify(got[0]).includes(x))], [true]);
    }
    if (name !== 'a card') {
      // Two windows of one device: the text of the other one, gone and never shown here, is no part of what is typed here.
      const { a, b, c } = start();
      change(b.e, (p) => void (p.meta.contact = 'B'));
      send(b.e, a.e);
      const w = restart(b, cb + 20);
      const step = (e: SyncEngine, v: string) => {
        const had = Y.encodeStateVector(e.doc);
        change(e, (p) => set(p, v));
        return Y.encodeStateAsUpdate(e.doc, had);
      };
      const one = step(b.e, 'Ráno prší');
      const parts = [step(c.e, 'Dnes Ráno'), step(c.e, 'Dnes je Ráno')];
      for (const u of [one, ...parts]) Y.applyUpdate(a.e.doc, u, REMOTE_ORIGIN);
      a.e.read(base());
      for (const u of [gone(a.e), one, parts[0]]) Y.applyUpdate(w.e.doc, u, REMOTE_ORIGIN);
      change(w.e, (p) => set(p, 'Nový'));
      w.e.read(base());
      Y.applyUpdate(w.e.doc, parts[1], REMOTE_ORIGIN);
      w.e.read(base());
      eq(n(`${name} typed in another window: every word is there`), ['prší', 'Nový', 'Dnes'].filter((x) => !JSON.stringify(state(w.e)).includes(x)), []);
      ends(n(`${name} typed in another window`), converge(a.e, w.e));
    }
    if (name === 'a card') continue; // (really deleted, it has its mark `g`)
    {
      // Really cleared: an edit made without knowing it is there alone.
      const { a, b, c } = start();
      change(b.e, (p) => set(p, 'Ráno prší'));
      change(c.e, (p) => set(p, 'Dnes je Ráno'));
      send(b.e, a.e);
      change(a.e, (p) => set(p, ''));
      send(a.e, b.e);
      b.e.read(base());
      Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(c.e.doc), REMOTE_ORIGIN);
      b.e.read(base());
      ends(n(`${name} cleared, another edit not knowing it`), converge(a.e, b.e));
      eq(n(`${name} cleared, another edit not knowing it: the cleared one stays gone`), state(a.e, b.e), Array(2).fill(['Dnes je Ráno', name !== 'a metadata field' ? [] : ['', 'Dnes je Ráno']])); // (a metadata field: cleared = an empty value)
    }
    if (name !== 'a metadata field') for (const how of ['at once', 'the word of it later', 'more held', 'twice'] as const) {
      // The clearing, the edit not knowing it and what was cleared come in one message; the mark later than the deletion.
      const { a, b, c } = start();
      change(b.e, (p) => set(p, 'Ráno prší'));
      change(c.e, (p) => set(p, 'Dnes je Ráno'));
      send(b.e, a.e);
      a.e.read(base());
      const had = Y.encodeStateVector(a.e.doc);
      change(a.e, (p) => void (how === 'more held' ? set(p, 'Ráno prší moc') : (p.meta.title = 'Jiný název')));
      const first = Y.encodeStateAsUpdate(a.e.doc, had);
      const then = Y.encodeStateVector(a.e.doc);
      for (const t of how === 'twice' ? ['', 'Ve', 'Več', ''] : ['']) change(a.e, (p) => set(p, t));
      const second = Y.encodeStateAsUpdate(a.e.doc, then);
      const w = Y.encodeStateAsUpdate(c.e.doc);
      if (how === 'the word of it later') for (const u of [second, w, first]) Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      Y.applyUpdate(a.e.doc, w, REMOTE_ORIGIN);
      a.e.read(base());
      if (how !== 'the word of it later') send(a.e, b.e);
      b.e.read(base());
      ends(n(`${name} cleared, ${how}`), converge(a.e, b.e));
      eq(n(`${name} cleared, ${how}: it stays gone`), state(a.e, b.e), Array(2).fill(['Dnes je Ráno', []]));
    }
    if (name !== 'a metadata field') {
      // Cleared, the other text comes and before it is read a new one is begun: no word of the cleared one.
      const { a, b, c } = start();
      change(b.e, (p) => set(p, 'Ráno prší'));
      change(c.e, (p) => set(p, 'Dnes je Ráno'));
      change(b.e, (p) => set(p, ''));
      const p = clone(b.e.read(base()));
      Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(c.e.doc), REMOTE_ORIGIN);
      set(p, 'V');
      b.e.pushBlocks(p.blocks);
      b.e.pushData(p);
      b.e.read(base());
      ends(n(`${name} cleared and begun anew`), converge(a.e, b.e));
      eq(n(`${name} cleared and begun anew: nothing of the cleared one`), state(a.e, b.e).map((x) => /prší/.test(JSON.stringify(x))), [false, false]);
    }
    if (name !== 'a metadata field') for (const how of ['read between', 'not read', 'written on'] as const) {
      // Three wrote at once; what is gone comes before the third one's text.
      const { a, b, c } = start();
      change(b.e, (p) => set(p, 'Ráno prší'));
      change(a.e, (p) => set(p, 'Krásné Ráno'));
      change(c.e, (p) => set(p, 'Dnes, Ráno'));
      const own = Y.encodeStateAsUpdate(a.e.doc);
      const p = clone(b.e.read(base()));
      Y.applyUpdate(b.e.doc, own, REMOTE_ORIGIN);
      const w = Y.encodeStateAsUpdate(c.e.doc);
      Y.applyUpdate(a.e.doc, w, REMOTE_ORIGIN);
      Y.applyUpdate(b.e.doc, gone(a.e), REMOTE_ORIGIN);
      if (how === 'read between') b.e.read(base());
      if (how === 'written on') {
        set(p, 'Ráno prší moc');
        b.e.pushBlocks(p.blocks);
        b.e.pushData(p);
        b.e.read(base());
      }
      Y.applyUpdate(b.e.doc, w, REMOTE_ORIGIN);
      b.e.read(base());
      // (Here alone too; else the first one's text is left to its own device.)
      if (how === 'written on') eq(n(`${name} by three, ${how}: every word is there before the first one comes back`), ['prší', 'Krásné', 'Dnes'].filter((x) => !JSON.stringify(state(b.e)).includes(x)), []);
      ends(n(`${name} by three, ${how}`), converge(a.e, b.e));
      const got = state(a.e, b.e);
      eq(n(`${name} by three, ${how}: every word is there`), [got[0][0] === got[1][0], ...['prší', 'Krásné', 'Dnes'].map((x) => JSON.stringify(got[0]).includes(x)), got.flatMap(([, x]) => x).includes('')], [true, true, true, true, false]);
    }
    for (const older of [false, true]) {
      // Cleared and written anew, more times at once, by two people: nothing comes back (from an older app without the mark too).
      const { a, b } = start();
      change(b.e, (p) => set(p, 'Ráno prší'));
      send(b.e, a.e);
      change(a.e, (p) => set(p, ''));
      const mv = a.e.doc.getMap('mv');
      const unmark = () => older && [...mv.keys()].filter((k) => k.startsWith('c:')).forEach((k) => mv.delete(k));
      unmark();
      send(a.e, b.e);
      b.e.read(base());
      for (const t of ['Večer', '', 'Noc']) change(a.e, (p) => set(p, t));
      unmark();
      send(a.e, b.e);
      b.e.read(base());
      ends(n(`${name} cleared and written anew${older ? ', older app' : ''}`), converge(a.e, b.e));
      eq(n(`${name} cleared and written anew${older ? ', older app' : ''}: only the last one`), state(a.e, b.e), Array(2).fill(['Noc', []]));
      change(b.e, (p) => set(p, ''));
      ends(n(`${name} cleared again${older ? ', older app' : ''}`), converge(a.e, b.e));
      eq(n(`${name} cleared again${older ? ', older app' : ''}: stays so`), state(a.e, b.e), Array(2).fill(['', []]));
    }
  }
  {
    // Another device (an older app) says a version of this one has an edit it has nothing of: not believed.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.title = 'Denx'));
    send(a.e, b.e);
    change(b.e, (p) => (day1(p)!.notes = 'Vzít')); // over it
    change(a.e, (p) => (day1(p)!.title = 'Den'));
    const id = (e: SyncEngine) => ((it) => `${it.lastId.client}:${it.lastId.clock}`)(e.doc.getMap('sdays')._map.get('d1')!);
    const t = new Y.Doc();
    t.clientID = 9_999;
    for (const d of [a, b]) Y.applyUpdate(t, Y.encodeStateAsUpdate(d.e.doc));
    t.getMap('mv').set(`${id(b.e)}>${id(a.e)}`, '1');
    Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(t), REMOTE_ORIGIN);
    b.e.read(base());
    ends(n('a mark of somebody else'), converge(a.e, b.e));
    eq(n('a mark of somebody else: the letter taken back stays so'), [a, b].map((d) => [day1(d.e.read(base()))!.title, day1(d.e.read(base()))!.notes]), Array(2).fill(['Den', 'Vzít']));
  }
}

// Three devices writing (the second review of #571): the third one never saw the common version of the first two.
for (const [ca, cb, cc] of [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
] as const) {
  const { a, b } = pairDev(ca, cb);
  const c = dev(cc);
  send(b.e, c.e);
  c.e.read(base());
  change(a.e, (p) => (day1(p)!.title = 'Den A')); // offline
  change(b.e, (p) => (day1(p)!.callTime = '08:00'));
  send(b.e, c.e);
  change(c.e, (p) => (day1(p)!.notes = 'Poznámka C'));
  ends(`three devices ${ca}${cb}${cc}`, converge(a.e, b.e, c.e));
  same(`three devices ${ca}${cb}${cc}`, a.e, b.e, c.e);
  const d = day1(a.e.read(base()))!;
  eq(`three devices ${ca}${cb}${cc}: every field, no record`, [d.title, d.callTime, d.notes, values(a.e.read(base()))], ['Den A', '08:00', 'Poznámka C', []]);
}
for (const [ca, cb] of [
  [1, 2],
  [2, 1],
] as const) {
  const n = (x: string) => `clients ${ca}/${cb}, ${x}`;
  {
    // Only one of the two knows the common version: the one that does merges.
    const { a, b: b0 } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.title = 'Den A'));
    change(b0.e, (p) => (day1(p)!.notes = 'Vzít'));
    const rows = new Map([...b0.rows].filter(([id]) => id.startsWith('c')));
    const b = restart(b0, cb + 10, rows);
    send(b.e, a.e); // (the server has the update as it was written)
    ends(n('the common version known to one'), converge(a.e, b.e));
    same(n('the common version known to one'), a.e, b.e);
    const d = day1(a.e.read(base()))!;
    eq(n('the common version known to one: both edits, the false records withdrawn'), [d.title, d.notes, values(a.e.read(base()))], ['Den A', 'Vzít', []]);
  }
  {
    // A strip moved to another day, its old day deleted with its strips.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => p.schedule.days[1].items.push(p.schedule.days[0].items.pop()!));
    change(b.e, (p) => p.schedule.days.shift());
    ends(n('moved × its old day deleted'), converge(a.e, b.e));
    same(n('moved × its old day deleted'), a.e, b.e);
    eq(n('moved × its old day deleted: it is in the new one'), a.e.read(base()).schedule.days.map((d) => [d.id, d.items.length]), [['d2', 1]]);
  }
  {
    // Only moved offline (no edit), deleted by the other: it stays deleted.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (p.beatBoard.beats[0].start = 9));
    change(b.e, (p) => (p.beatBoard.beats = []));
    ends(n('moved offline × deleted'), converge(a.e, b.e));
    same(n('moved offline × deleted'), a.e, b.e);
    eq(n('moved offline × deleted: stays deleted, no record'), [a.e.read(base()).beatBoard.beats.length, values(a.e.read(base()))], [0, []]);
  }
  {
    // A note's text changed on both sides before its bold word: the formatting follows the merged text.
    const p0 = full();
    p0.research = { notes: [{ id: 'n1', title: 'N', text: 'Jedna dvě tři čtyři', links: [], fm: [{ s: 14, e: 19, k: 'bold' }] }], refs: [], cites: [] } as never;
    const { a, b } = pairDev(ca, cb, p0);
    const note = (p: Project) => p.research!.notes[0] as unknown as { text: string; fm?: { s: number; e: number }[] };
    change(a.e, (p) => Object.assign(note(p), { text: 'Nula Jedna dvě tři čtyři', fm: [{ s: 19, e: 24, k: 'bold' }] }));
    change(b.e, (p) => Object.assign(note(p), { text: 'Jedna dvě tři a čtyři', fm: [{ s: 16, e: 21, k: 'bold' }] }));
    ends(n('a formatted note'), converge(a.e, b.e));
    const x = note(a.e.read(base()));
    eq(n('a formatted note: both texts, the same word bold'), [x.text, (x.fm ?? []).map((f) => x.text.slice(f.s, f.e))], ['Nula Jedna dvě tři a čtyři', ['čtyři']]);
  }
  {
    // What a read merges raises the format number with it (D-185).
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.title = 'Den A'));
    change(b.e, (p) => (day1(p)!.notes = 'Vzít'));
    send(b.e, a.e);
    a.e.doc.getMap('f').set('rw', JSON.stringify(LINES_LEVEL));
    a.e.read(base());
    eq(n('a merge raises the format number'), a.e.doc.getMap('f').get('rw'), JSON.stringify(APP_LEVEL));
  }
  {
    // The day edited offline comes back with its strips.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.notes = 'Vzít'));
    change(b.e, (p) => p.schedule.days.shift());
    ends(n('a day edited × deleted with its strips'), converge(a.e, b.e));
    same(n('a day edited × deleted with its strips'), a.e, b.e);
    const p = a.e.read(base());
    eq(n('a day edited × deleted with its strips: back with them'), [day1(p)?.notes, day1(p)?.items.map((x) => x.id), values(p).length], ['Vzít', ['b1'], 1]);
  }
  {
    // A label of a list in one setting: the record of one stays when another one is edited.
    const p0 = full();
    p0.noteTags = [{ id: 't1', name: 'Jedna', color: '#ff0000' }, { id: 't2', name: 'Dvě', color: '#00ff00' }] as never;
    const { a, b } = pairDev(ca, cb, p0);
    const tag = (p: Project, i: number, name: string) => ((p.noteTags as unknown as { name: string }[])[i].name = name);
    change(a.e, (p) => tag(p, 0, 'Postava'));
    change(b.e, (p) => tag(p, 0, 'Kostým'));
    send(b.e, a.e);
    a.e.read(base());
    change(b.e, (p) => tag(p, 1, 'Dvě B'));
    send(b.e, a.e);
    eq(n('labels of a list: the record stays'), open(a.e.read(base())).map((c) => [c.kept, c.other].sort().join(' | ')), ['Kostým | Postava']);
    change(b.e, (p) => tag(p, 0, 'Kostýmy'));
    ends(n('labels of a list'), converge(a.e, b.e));
    eq(n('labels of a list: the record with the final name'), open(a.e.read(base())).map((c) => [c.kept, c.other].sort().join(' | ')), ['Kostýmy | Postava']);
  }
  {
    // Taken back and moved before it is sent: the device that did not delete it leaves it.
    const { a, b } = pairDev(ca, cb);
    const card = clone(a.e.read(base()).beatBoard.beats[0]);
    change(a.e, (p) => (p.beatBoard.beats = []));
    converge(a.e, b.e);
    change(a.e, (p) => p.beatBoard.beats.push({ ...card, start: 9 }));
    ends(n('taken back and moved'), converge(a.e, b.e));
    eq(n('taken back and moved: there'), b.e.read(base()).beatBoard.beats.map((x) => x.start), [9]);
  }
  {
    // The deleted day edited offline comes back; its scene was put into another day meanwhile and stays there.
    const p0 = full();
    p0.schedule.days[0].items.push({ id: 'c1', isBanner: false, sceneId: 's1' } as never);
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => (day1(p)!.notes = 'Vzít'));
    change(b.e, (p) => {
      p.schedule.days.shift();
      p.schedule.days[0].items.push({ id: 'c2', isBanner: false, sceneId: 's1' } as never);
    });
    ends(n('a scene in another day meanwhile'), converge(a.e, b.e));
    same(n('a scene in another day meanwhile'), a.e, b.e);
    const p = a.e.read(base());
    eq(n('a scene in another day meanwhile: stays there'), p.schedule.days.map((d) => [d.id, d.items.map((x) => x.id)]).sort(), [['d1', ['b1']], ['d2', ['c2']]]);
    eq(n('a scene in another day meanwhile: one strip of it in the document'), [...a.e.doc.getMap('strips').keys()].sort(), ['b1', 'c2']);
  }
  {
    // The day changed and then deleted there, edited offline here: back with its strips, whichever version is shown.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (day1(p)!.notes = 'Vzít'));
    change(b.e, (p) => (day1(p)!.title = 'Den B'));
    change(b.e, (p) => p.schedule.days.shift());
    ends(n('a day edited × changed and deleted'), converge(a.e, b.e));
    same(n('a day edited × changed and deleted'), a.e, b.e);
    const p = a.e.read(base());
    eq(n('a day edited × changed and deleted: back with its strips'), [day1(p)?.title, day1(p)?.notes, day1(p)?.items.map((x) => x.id)], ['Den B', 'Vzít', ['b1']]);
  }
  {
    // Only reordered in its day, removed by the other: stays removed.
    const p0 = full();
    p0.schedule.days[0].items.push({ id: 'b2', isBanner: true, bannerKind: 'note', label: 'Přesun' } as never);
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => day1(p)!.items.forEach((x, i) => ((x as { rank?: number }).rank = 9 - i)));
    change(b.e, (p) => (day1(p)!.items = []));
    ends(n('reordered × removed'), converge(a.e, b.e));
    eq(n('reordered × removed: stays removed'), day1(a.e.read(base()))!.items.length, 0);
  }
  {
    // A strip moved to another day here; edited and then deleted with its day there.
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => p.schedule.days[1].items.push(p.schedule.days[0].items.pop()!));
    change(b.e, (p) => ((day1(p)!.items[0] as { label?: string }).label = 'Oběd B'));
    change(b.e, (p) => p.schedule.days.shift());
    ends(n('moved × edited and deleted'), converge(a.e, b.e));
    same(n('moved × edited and deleted'), a.e, b.e);
    eq(n('moved × edited and deleted: it is in the new day'), a.e.read(base()).schedule.days.map((d) => [d.id, d.items.length]), [['d2', 1]]);
  }
  {
    // An act renamed offline comes back with its sequences and their marks.
    const { a, b } = pairDev(ca, cb);
    let q = '';
    change(a.e, (p) => {
      q = addSequence(p.beatBoard, p.beatBoard.acts[1].id, 0, 3, 'Útěk')!;
      p.beatBoard.canvas.work = { ...p.beatBoard.canvas.work, [`q:${q}`]: { s: 'draft', w: 'Jana' } } as never;
    });
    converge(a.e, b.e);
    const marks = a.e.doc.getMap('bwork').size;
    eq(n('an act with a marked sequence'), marks, 1);
    const act = a.e.read(base()).beatBoard.acts[1].id;
    change(a.e, (p) => (p.beatBoard.acts[1].name = 'Akt jinak'));
    change(b.e, (p) => {
      p.beatBoard.acts = p.beatBoard.acts.filter((x) => x.id !== act);
      delete p.beatBoard.canvas.seq![q];
      delete (p.beatBoard.canvas.work as Record<string, unknown> | undefined)?.[`q:${q}`];
    });
    ends(n('an act renamed × deleted'), converge(a.e, b.e));
    eq(n('an act renamed × deleted: back with its sequence and its mark'), [a.e.doc.getMap('acts').has(act), a.e.doc.getMap('bseq').has(q), a.e.doc.getMap('bwork').size], [true, true, marks]);
  }
  {
    // Deleted on both, taken back on one.
    const { a, b } = pairDev(ca, cb);
    const day = clone(a.e.read(base()).schedule.days[1]);
    change(a.e, (p) => p.schedule.days.pop());
    change(b.e, (p) => p.schedule.days.pop());
    converge(a.e, b.e);
    change(a.e, (p) => p.schedule.days.push(day));
    converge(a.e, b.e);
    eq(n('deleted on both, taken back on one: there'), b.e.read(base()).schedule.days.length, 2);
  }
}

// Three devices, each writing its own field of one day, through a server that has the updates in the order they came (a
// device offline sends its own later): any order of edits, sends, deliveries and reads – every last value, no record.
{
  const bad: string[] = [];
  for (let seed = 1; seed <= 250 && bad.length < 5; seed++) {
    let x = seed * 2654435761;
    const rnd = (n: number) => {
      x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0;
      return (x >>> 8) % n;
    };
    const ids = [[1, 2, 3], [1, 3, 2], [2, 1, 3], [2, 3, 1], [3, 1, 2], [3, 2, 1]][seed % 6];
    const { a, b } = pairDev(ids[0], ids[1]);
    const c = dev(ids[2]);
    send(b.e, c.e);
    const server: { from: number; u: Uint8Array }[] = [];
    const fields = ['title', 'notes', 'callTime'] as const;
    const side = [a, b, c].map((d) => ({ e: d.e, p: clone(d.e.read(base())), out: [] as Uint8Array[], at: 0, own: '' }));
    side.forEach((d) => d.e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && d.out.push(u))));
    const upload = (i: number) => side[i].out.splice(0).forEach((u) => server.push({ from: i, u }));
    const download = (i: number, n: number) => {
      const d = side[i];
      for (; n && d.at < server.length; n--) {
        const { from, u } = server[d.at++];
        if (from !== i) Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN);
      }
    };
    const log: string[] = [];
    for (let n = 0; n < 18; n++) {
      const i = rnd(3);
      const d = side[i];
      const op = rnd(7);
      if (op < 3) {
        const v = i === 2 ? `1${rnd(3)}:0${rnd(3)}` : ['', 'jedna', 'jedna dvě', `text ${n}`][rnd(4)];
        d.own = (day1(d.p)! as unknown as Record<string, string>)[fields[i]] = v;
        d.e.pushData(d.p);
      } else if (op === 3) upload(i);
      else if (op < 6) download(i, 1 + rnd(3));
      else d.p = clone(d.e.read(base()));
      log.push(`${'abc'[i]}${op < 3 ? `=${d.own}` : ['↑', '↓', '↓', 'r'][op - 3]}`);
    }
    for (let round = 0; round < 6; round++) {
      side.forEach((_, i) => upload(i));
      side.forEach((_, i) => download(i, 1e9));
      side.forEach((d) => void d.e.read(base()));
    }
    const p = side[0].e.read(base());
    const day = day1(p)! as unknown as Record<string, string>;
    const wrote = side.map((_, i) => log.some((l) => l.startsWith(`${'abc'[i]}=`)));
    const why = [
      server.length > 60 && 'never ends',
      side.some((d) => JSON.stringify(content(d.e)) !== JSON.stringify(content(side[0].e))) && 'documents differ',
      ...side.map((d, i) => wrote[i] && (day[fields[i]] ?? '') !== d.own && `${fields[i]} „${day[fields[i]]}“ ≠ „${d.own}“`),
      open(p).length > 0 && `records ${JSON.stringify(values(p))}`,
    ].filter(Boolean);
    if (why.length) bad.push(`${seed}: ${why.join('; ')} [${log.join(' ')}]`);
  }
  eq('three devices writing, any order: every last value, no record, the same on all', bad, []);
}

// The first task of the project made and removed before a read: not left at the colleague (#573).
{
  const { a, b } = pairDev(1, 2);
  const q = a.e.read(base());
  workPartial.add(q);
  (q.work ??= { statuses: [], marks: {}, tasks: [] } as never).tasks.push({ id: 't1', text: 'Úkol' } as never);
  a.e.pushData(q);
  eq('#573 a task is written', a.e.doc.getMap('wtask').size, 1);
  q.work!.tasks = [];
  a.e.pushData(q);
  ends('#573 task', converge(a.e, b.e));
  eq('#573 a task removed before a read is not left at the colleague', b.e.doc.getMap('wtask').size, 0);
}
// Kept versions older than 90 days go when they are read.
{
  const gone: string[] = [];
  const anc = new Ancestors({ put: () => undefined, del: (ids) => void gone.push(...ids) });
  anc.load([{ id: '1:1', k: 'x', v: '1', t: Date.now() - 91 * 86_400_000 }, { id: '1:2', k: 'x', v: '2', t: Date.now() }]);
  eq('old kept versions go', [gone, anc.get('1:1'), anc.get('1:2')], [['1:1'], undefined, '2']);
}

// Pictures kept apart from their item (D-084), and what goes with a card that stays.
{
  const pic = (c: string) => `data:image/png;base64,${c.repeat(40)}`;
  // (An unused picture gets its cleanup mark with a push: exchanged by hand, no push of what was read.)
  const exchange = (...es: SyncEngine[]) => {
    for (let n = 0; n < 4; n++) {
      for (const x of es) for (const y of es) if (x !== y) send(x, y);
      for (const e of es) e.read(base());
    }
  };
  const start = () => {
    const p = full();
    p.beatBoard.beats[0].image = pic('A');
    p.beatBoard.canvas.pos = { k1: { x: 10, y: 20 } };
    const { a, b } = pairDev(1, 2, p);
    a.e.ownerReady();
    change(a.e, (q) => (q.beatBoard.beats[0].text = 'Začátek')); // the owner's first write
    change(a.e, (q) => (q.beatBoard.beats[0].text = 'Text')); // … from now on split
    exchange(a.e, b.e);
    return { a, b, p: clone(a.e.read(base())) };
  };
  {
    const { a, b, p } = start();
    eq('pictures are apart', a.e.doc.getMap('beatimg').size, 1);
    change(b.e, (q) => (q.beatBoard.beats[0].image = pic('B')));
    send(b.e, a.e); // not read yet
    p.beatBoard.beats[0].title = 'Titulek A';
    a.e.pushData(p);
    exchange(a.e, b.e);
    const f = b.e.read(base());
    eq('a title over an unread picture: both', [f.beatBoard.beats[0].title, f.beatBoard.beats[0].image === pic('B'), open(f).length], ['Titulek A', true, 0]);
  }
  {
    const { a, b, p } = start();
    change(b.e, (q) => (q.beatBoard.beats[0].text = 'Text B'));
    send(b.e, a.e);
    p.beatBoard.beats[0].title = 'T';
    a.e.pushData(p);
    p.beatBoard.beats[0].title = 'Titulek A';
    a.e.pushData(p);
    exchange(a.e, b.e);
    const f = b.e.read(base());
    eq('two pushes over an unread text of a card with a picture: both edits', [f.beatBoard.beats[0].title, f.beatBoard.beats[0].text, open(f).length], ['Titulek A', 'Text B', 0]);
  }
  {
    const { a, b, p } = start();
    change(b.e, (q) => (q.beatBoard.beats[0].image = pic('B')));
    send(b.e, a.e);
    p.beatBoard.beats = [];
    delete p.beatBoard.canvas.pos!.k1;
    a.e.pushData(p);
    a.e.pushData(p); // (again before a read)
    exchange(a.e, b.e);
    const f = a.e.read(base());
    eq('a card with an unread picture deleted: it stays with its place, told', [f.beatBoard.beats[0]?.image === pic('B'), f.beatBoard.canvas.pos?.k1, open(f).map((c) => [c.kind, c.place?.field, c.other])], [true, { x: 10, y: 20 }, [['deleted', 'image', '(obrázek)']]]);
  }
}

// Any order of edits, deliveries (update by update) and reads on two devices: the same document in the end, each
// device's own field with its last value and no record, and of the field both write no last value lost. In the second
// round devices also restart (a new document from the local copy, the kept versions from the device's database): the
// other device cannot tell that the new session continues the old one, so a part typed before the restart may stay in
// a record – never lost, the same on both.
// Then the same with few values that come back and a field cleared (what a version holds is never told by its value).
for (const [restarts, few] of [[false, false], [true, false], [false, true], [true, true]]) {
  const bad: string[] = [];
  for (let seed = 1; seed <= (few ? 250 : 400) && bad.length < 5; seed++) {
    let x = seed * 2654435761;
    const rnd = (n: number) => {
      x = (Math.imul(x ^ (x >>> 15), 2246822519) + 3266489917) >>> 0;
      return (x >>> 8) % n;
    };
    const { a, b } = pairDev(seed % 2 ? 1 : 2, seed % 2 ? 2 : 1);
    const side = [a, b].map((d) => ({ d, e: d.e, p: clone(d.e.read(base())), out: [] as { u: Uint8Array; n: number }[], sent: 0, wrote: 0, got: 0, seen: 0, seenAtWrite: 0, own: '', shared: '', hist: [] as string[] }));
    const watch = (d: (typeof side)[number]) => d.e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && d.out.push({ u, n: d.wrote })));
    side.forEach(watch);
    let client = 10;
    const log: string[] = [];
    let time = 0;
    const read = (i: number) => {
      const d = side[i];
      d.p = clone(d.e.read(base()));
      d.seen = d.got;
      d.hist[d.wrote] = day1(d.p)!.callTime;
    };
    for (let n = 0; n < 14; n++) {
      const i = rnd(2);
      const d = side[i];
      if (restarts && !rnd(7)) {
        read(i); // (what arrived is read within 16 ms – `scheduleRemote`)
        const next = dev(rnd(2) ? client++ : 1_000 - client++, d.d.rows);
        next.anc.load([...d.d.rows.values()]);
        Y.applyUpdate(next.e.doc, Y.encodeStateAsUpdate(d.e.doc), REMOTE_ORIGIN);
        [d.d, d.e] = [next, next.e];
        watch(d);
        read(i);
        log.push(`!${i ? 'b' : 'a'}`);
        continue;
      }
      const o = side[1 - i];
      const op = rnd(6);
      if (op < 3) {
        const both = op === 2;
        const day = day1(d.p)!;
        if (both) {
          time++;
          const v = few ? ['', '08:00', '09:00', '10:00'][rnd(4)] : `${String(Math.floor(time / 60)).padStart(2, '0')}:${String(time % 60).padStart(2, '0')}`;
          if (v === day.callTime) continue;
          d.hist[d.wrote] = day.callTime;
          d.wrote++;
          d.shared = day.callTime = v;
          d.seenAtWrite = d.seen;
        } else if (i) d.own = day.notes = `poznámka ${n}`;
        else d.own = day.title = `název ${n}`;
        log.push(`${i ? 'b' : 'a'}${both ? `*${day.callTime}` : ''}`);
        d.e.pushBlocks(d.p.blocks);
        d.e.pushData(d.p);
      } else if (op < 5) {
        for (let k = 1 + rnd(3); k && o.sent < o.out.length; k--) {
          const { u, n: w } = o.out[o.sent++];
          Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN);
          d.got = w;
        }
        log.push(`>${i ? 'b' : 'a'}`);
      } else {
        read(i);
        log.push(`r${i ? 'b' : 'a'}`);
      }
    }
    // The outbox of both delivers every update as it was written.
    side.forEach((d, i) => side[1 - i].out.slice(side[1 - i].sent).forEach(({ u }) => Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN)));
    const rounds = converge(side[0].e, side[1].e);
    const p = side[0].e.read(base());
    const day = day1(p)!;
    const told = open(p).filter((c) => c.place?.field === 'callTime').flatMap((c) => [c.kept, c.other]);
    const lost = side.filter((d, i) => {
      const o = side[1 - i];
      // (Returned to what the other side knew: nothing changed.)
      if (d.hist.slice(o.seenAtWrite, d.wrote).includes(d.shared)) return false;
      // (The other side wrote the same value itself, then changed it: both agreed before, it was changed knowingly.)
      if (o.hist.slice(d.seenAtWrite + 1, o.wrote).includes(d.shared)) return false;
      return d.wrote > 0 && d.shared !== day.callTime && !told.includes(d.shared) && o.seenAtWrite < d.wrote;
    });
    const has = (f: string, v: string) => open(p).some((c) => c.place?.field === f && (c.kept === v || c.other === v));
    const why = [
      rounds >= 8 && 'never ends',
      JSON.stringify(content(side[0].e)) !== JSON.stringify(content(side[1].e)) && 'documents differ',
      side[0].own && day.title !== side[0].own && !(restarts && has('title', side[0].own)) && `title ${day.title} ≠ ${side[0].own}`,
      side[1].own && day.notes !== side[1].own && !(restarts && (has('notes', side[1].own) || day.notes.startsWith(`${side[1].own} ⟦`))) && `notes ${day.notes} ≠ ${side[1].own}`,
      !restarts && open(p).some((c) => c.place?.field !== 'callTime') && `a record of a field only one device writes: ${JSON.stringify(open(p).filter((c) => c.place?.field !== 'callTime').map((c) => [c.place?.field, c.kept, c.other]))}`,
      lost.length && `lost ${lost.map((d) => d.shared).join()} (shown ${day.callTime}, records ${told.join()})`,
    ].filter(Boolean);
    if (why.length) bad.push(`${seed}: ${why.join('; ')} [${log.join(' ')}]`);
  }
  eq(`any order of edits, deliveries${restarts ? ', restarts' : ''}${few ? ', values coming back' : ''} and reads: nothing lost, the same on both`, bad, []);
}

// The kept versions: the device's own intermediate ones go first, the one its edits started from stays.
{
  const { a, b } = pairDev(1, 2);
  const start = a.e.doc.getMap<string>('beats').get('k1');
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'B'));
  const pa = clone(a.e.read(base()));
  for (let n = 0; n < 4_300; n++) {
    pa.beatBoard.beats[0].title = `T${n}`;
    a.e.pushData(pa);
  }
  eq('kept versions: limited', a.rows.size <= 4_010, true);
  eq('… the one the edits started from is there', [...a.rows.values()].some((x) => x.v === start), true);
  ends('a long session', converge(a.e, b.e));
  const p = a.e.read(base());
  eq('… and the other device\'s edit is merged with it', [p.beatBoard.beats[0].title, p.beatBoard.beats[0].text, values(p)], ['T4299', 'B', []]);
}

// The marks of the map `mv` (deleted knowingly, taken back, written by a merge): one key per item and session, written
// over – no growth with the number of steps.
{
  const { a, b } = pairDev(1, 2);
  const card = clone(a.e.read(base()).beatBoard.beats[0]);
  const keys = () => a.e.doc.getMap('mv').size;
  let first = 0;
  for (let n = 0; n < 1_000; n++) {
    // (Every hundredth step the other device does it.)
    const e = n % 100 === 99 ? b.e : a.e;
    change(e, (p) => (p.beatBoard.beats = []));
    change(e, (p) => p.beatBoard.beats.push({ ...card, title: `T${n}` }));
    if (n % 100 >= 98) converge(a.e, b.e);
    if (n === 199) first = keys();
  }
  converge(a.e, b.e);
  eq('1000× deleted, taken back, edited: the map does not grow', [keys() <= first, keys() <= 4], [true, true]);
  eq('… and nothing told, the card there', [open(a.e.read(base())).length, a.e.read(base()).beatBoard.beats[0]?.title], [0, 'T999']);
}
{
  // What 10 000 deleted items add to the document: with the marks and without them.
  const size = (withMarks: boolean) => {
    const d = dev(1);
    const p = base();
    for (let i = 0; i < 10_000; i++) p.notes.push({ id: `n${String(i).padStart(12, '0')}`, blockId: 'a1', start: 0, end: 0, quote: '', tag: '', text: 'x', author: '', created: '', draft: '', resolved: false } as never);
    d.e.seed(p);
    d.e.pushData(p);
    if (!withMarks) d.e.concurrent = null;
    const before = Y.encodeStateAsUpdate(d.e.doc).length;
    d.e.pushData({ ...clone(p), notes: [] });
    return [Y.encodeStateAsUpdate(d.e.doc).length - before, d.e.doc.getMap('mv').size, d.e.doc.getMap('notes').size];
  };
  const [w, n] = [size(true), size(false)];
  eq(`10 000 items deleted: one mark each, ${w[0] - n[0]} bytes of marks (document ${w[0]} / ${n[0]})`, [w[1], w[2], w[0] - n[0] < 1_000_000], [10_000, 0, true]);
}
// A mark is another device's word: one not valid changes nothing, throws nothing, withdraws no record.
for (const [ca, cb] of [[1, 2], [2, 1]]) {
  const { a, b } = pairDev(ca, cb);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Úprava'));
  change(b.e, (p) => (p.beatBoard.beats = []));
  converge(a.e, b.e);
  const told = () => values(a.e.read(base()));
  const was = told();
  eq('a record of the deleted card', was.length, 1);
  const cur = (() => {
    const it = a.e.doc.getMap('beats')._map.get('k1')!;
    return `${it.id.client}:${it.id.clock}`;
  })();
  const evil = dev(666);
  send(a.e, evil.e);
  const bad = ['', ' ', 'x', '-1:-5', '1:-1', '1:99999999999999999999', '9007199254740993:1', '1:9007199254740991', 'NaN:NaN', '1e9:2', cur + ' ' + cur + ' x', '1:0', '2:0', 'a'.repeat(5_000), '1:0 '.repeat(500), '__proto__'];
  const map = evil.e.doc.getMap<unknown>('mv');
  const rec = [...a.e.doc.getMap('conflicts').keys()][0];
  evil.e.doc.transact(() => {
    bad.forEach((v, i) => {
      for (const kind of ['g', 'b', 'a']) {
        map.set(`${kind}:beats/k1|${i % 2 ? 666 : ca}`, v);
        map.set(`${kind}:${v}|666`, v);
        map.set(`${kind}:beats/k1|${v}`, `${cur} ${cur}`);
        map.set(`${kind}:${v}`, v);
      }
      map.set(`${v}>${cur}`, '1');
      map.set(`${cur}>${v}`, '1');
      map.set(`${v}>${v}`, '1');
    });
    // Someone else's version, another item's version, another session's name, not a text.
    map.set(`g:beats/k1|${ca}`, cur);
    map.set(`g:beats/k1|${cb}`, cur);
    map.set('g:beats/k1|666', 7);
    map.set('b:beats/k1|666', { a: 1 });
    map.set('a:beats/nic|666', `${cur} ${cur}`);
    map.set('g:__proto__/x|666', cur);
    map.set('g:meta/title|666', cur);
  });
  for (const v of ['', 'x', '1:1', '-1:0 -1:0 beats/k1', `${cur} ${cur} nic`, `${cur} ${cur} beats/`, '1:99999999999999999999 1:1 beats/k1']) {
    evil.e.doc.getMap('mv').set(`t:${rec}`, v);
    send(evil.e, a.e);
    send(evil.e, b.e);
    ends(`invalid marks „${v}“, clients ${ca}/${cb}`, converge(a.e, b.e));
    eq(`invalid marks „${v}“, clients ${ca}/${cb}: the card and its record stay`, [a.e.read(base()).beatBoard.beats.length, told()], [1, was]);
  }
  change(b.e, (p) => (p.beatBoard.beats[0].text = 'Dál'));
  ends('an edit after invalid marks', converge(a.e, b.e));
  eq('an edit after invalid marks: there', a.e.read(base()).beatBoard.beats[0].text, 'Dál');
}
// Someone who may only read writes nothing: a look (`peek`) leaves the document as it is.
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Úprava'));
  change(b.e, (p) => (p.beatBoard.beats = []));
  const reader = dev(3);
  send(b.e, reader.e);
  reader.e.read(base(), false);
  send(a.e, reader.e);
  let wrote = 0;
  reader.e.doc.on('update', () => wrote++);
  reader.e.read(base(), false);
  eq('a reader writes nothing', wrote, 0);
}

// ------------------------------------------------------------------ the second independent check (G4)

for (const [ca, cb] of [[1, 2], [2, 1]]) {
  const n = (s: string) => `${s}, clients ${ca}/${cb}`;
  const card = (p: Project) => p.beatBoard.beats.find((x) => x.id === 'k1');
  const said = { id: 'c1', author: 'Jana', text: 'Nový komentář', created: '2027-01-01T00:00:00.000Z' };
  const noted = (p = full()) => {
    p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 0, quote: '', tag: '', text: 'Poznámka', author: '', created: '', draft: '', resolved: false, replies: [] } as never);
    return p;
  };
  // A comment / a reply added to an item the other side deleted: three ways it can meet the deletion.
  const kinds: [string, string, (p: Project) => void, (p: Project) => void, (p: Project) => unknown][] = [
    ['a comment', 'beats/comments[c1].text', (p) => card(p)!.comments.push(said), (p) => (p.beatBoard.beats = []), (p) => card(p)?.comments.map((x) => x.text)],
    ['a reply', 'notes/replies[c1].text', (p) => p.notes[0].replies.push(said), (p) => (p.notes = []), (p) => p.notes[0]?.replies.map((x) => x.text)],
  ];
  for (const [what, place, add, del, get] of kinds) {
    const expected = [['Nový komentář'], [['deleted', place, 'Nový komentář']]];
    const other = (p: Project) => open(p).map((c) => [c.kind, `${c.place?.col}/${c.place?.field}`, c.other]);
    const check = (how: string, a: Dev, b: Dev) => {
      ends(n(`${what} ${how}`), converge(a.e, b.e));
      const p = a.e.read(base());
      eq(n(`${what} ${how}: there, told`), [get(p), other(p)], expected);
      same(n(`${what} ${how}`), a.e, b.e);
    };
    {
      const { a, b } = pairDev(ca, cb, noted());
      change(a.e, add);
      change(b.e, del);
      check('offline', a, b);
    }
    {
      const { a, b } = pairDev(ca, cb, noted());
      const p = clone(a.e.read(base()));
      change(b.e, del);
      send(b.e, a.e); // the deletion is there, not read yet
      add(p);
      a.e.pushData(p);
      check('over an unread deletion', a, b);
    }
    {
      const { a, b } = pairDev(ca, cb, noted());
      const p = clone(b.e.read(base()));
      change(a.e, add);
      send(a.e, b.e);
      del(p);
      b.e.pushData(p);
      check('unread at the deletion', a, b);
    }
  }
  // An alternate edited on both sides, taken into the script on one.
  {
    const p0 = full();
    p0.alts = [{ id: 'al1', b: 'a1', type: 'action', text: 'Verze', at: 1, o: 0 }];
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => (p.alts![0].text = 'Verze A'));
    change(a.e, (p) => (p.alts = []));
    change(b.e, (p) => (p.alts![0].text = 'Verze B'));
    ends(n('an alternate'), converge(a.e, b.e));
    eq(n('an alternate edited there, taken here: it stays, no record'), [(a.e.read(base()).alts ?? []).map((x) => x.text), values(a.e.read(base()))], [['Verze B'], []]);
    same(n('an alternate'), a.e, b.e);
    change(b.e, (p) => (p.alts = []));
    ends(n('an alternate thrown away'), converge(a.e, b.e));
    eq(n('… and thrown away knowingly: gone'), (a.e.read(base()).alts ?? []).length, 0);
  }
  // A scene's number / a setting changed and taken back on one side, changed on the other.
  {
    const p0 = full();
    p0.sceneLock = { ...p0.sceneLock, locked: true, numbers: { s1: '5' } } as never;
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => (p.sceneLock.numbers.s1 = '6'));
    change(a.e, (p) => delete p.sceneLock.numbers.s1);
    change(b.e, (p) => (p.sceneLock.numbers.s1 = '7'));
    ends(n('a scene number'), converge(a.e, b.e));
    const p = a.e.read(base());
    eq(n('a scene number cleared here, changed there: shown or told'), p.sceneLock.numbers.s1 === '7' || open(p).some((c) => c.place?.col === 'scenenums' && c.other === '7'), true);
    same(n('a scene number'), a.e, b.e);
  }
  // Who wrote what is known however long a device was offline.
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (card(p)!.title = 'A'));
    change(b.e, (p) => (card(p)!.title = 'B'));
    for (const d of [a, b]) for (const r of d.rows.values()) r.t -= 91 * 86_400_000;
    const [a2, b2] = [restart(a, 10 + ca), restart(b, 10 + cb)];
    ends(n('91 days offline'), converge(a2.e, b2.e));
    eq(n('91 days offline: the other title told'), values(a2.e.read(base())), [['value', 'beats/title', 'A | B']]);
  }
  // … and the first start after an earlier version (no rows): nothing taken for certain.
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (card(p)!.title = 'A'));
    change(b.e, (p) => (card(p)!.title = 'B'));
    const old = (d: Dev, client: number) => {
      const x = dev(client);
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(d.e.doc), REMOTE_ORIGIN);
      x.anc.opened(true, []);
      x.e.read(base());
      return x;
    };
    const [a2, b2] = [old(a, 10 + ca), old(b, 10 + cb)];
    eq(n('no rows of an earlier version: not known'), [a2.anc.unknown, dev(9).anc.unknown], [true, false]);
    ends(n('after an earlier version'), converge(a2.e, b2.e));
    eq(n('after an earlier version: told'), values(a2.e.read(base())), [['value', 'beats/title', 'A | B']]);
    // The next start has its rows.
    const x = dev(30, a2.rows);
    x.anc.load([...a2.rows.values()]);
    x.anc.opened(true, [77]);
    eq(n('… the next start: known, with the clients of the queue'), [x.anc.unknown, x.anc.isMine('77:1')], [false, true]);
  }
  // A strip / a sequence moved by a collaborator (not read yet) out of what is deleted here.
  {
    const { a, b } = pairDev(ca, cb);
    const p = clone(a.e.read(base()));
    change(b.e, (q) => q.schedule.days[1].items.push(q.schedule.days[0].items.pop()!));
    send(b.e, a.e);
    p.schedule.days.splice(0, 1);
    a.e.pushData(p);
    ends(n('a strip moved away, unread'), converge(a.e, b.e));
    const end = a.e.read(base());
    eq(n('a strip moved away, unread at the deletion of its day'), [end.schedule.days.map((d) => [d.id, d.items.map((x) => x.id)]), values(end)], [[['d2', ['b1']]], []]);
  }
  // A scene put into a day deleted meanwhile goes back where it was; its length set by hand is told.
  {
    const p0 = full();
    p0.schedule.days[1].items.push({ id: 'x1', sceneId: 's1' } as never);
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => p.schedule.days[0].items.push(p.schedule.days[1].items.pop()!));
    change(b.e, (p) => (p.schedule.days = p.schedule.days.filter((d) => d.id !== 'd1')));
    ends(n('a scene into a deleted day'), converge(a.e, b.e));
    const end = b.e.read(base());
    eq(n('a scene into a deleted day: back in the one it was in'), [end.schedule.days.map((d) => [d.id, d.items.map((x) => x.id)]), values(end)], [[['d2', ['x1']]], []]);
    same(n('a scene into a deleted day'), a.e, b.e);
  }
  {
    const p0 = full();
    p0.schedule.days[0].items.push({ id: 'x1', sceneId: 's1' } as never);
    const { a, b } = pairDev(ca, cb, p0);
    change(a.e, (p) => ((p.schedule.days[0].items[1] as { pageCountEighths?: number }).pageCountEighths = 12));
    change(b.e, (p) => (p.schedule.days = p.schedule.days.filter((d) => d.id !== 'd1')));
    ends(n('a length in a deleted day'), converge(a.e, b.e));
    const end = b.e.read(base());
    eq(n('a length in a deleted day: told'), open(end).map((c) => [c.kind, `${c.place?.col}/${c.place?.field}`, c.other]), [['deleted', 'strips/pageCountEighths', '12']]);
    ends(n('a length in a deleted day, again'), converge(a.e, b.e));
  }
  // A value cleared (both have it), then the same text typed again: an edit as any other.
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => ((p.meta.contactR = 'Ráno'), (p.blocks[0].synopsis = 'Ráno')));
    converge(a.e, b.e);
    change(b.e, (p) => (delete p.meta.contactR, delete p.blocks[0].synopsis));
    converge(a.e, b.e);
    change(a.e, (p) => ((p.meta.contactR = 'Ráno'), (p.blocks[0].synopsis = 'Ráno')));
    change(b.e, (p) => ((p.meta.contactR = 'Večer'), (p.blocks[0].synopsis = 'Večer')));
    ends(n('typed again after a clearing'), converge(a.e, b.e));
    eq(n('typed again after a clearing: told'), values(a.e.read(base())), [['value', 'blocks/synopsis', 'Ráno | Večer'], ['value', 'f/contactR', 'Ráno | Večer']]);
    same(n('typed again after a clearing'), a.e, b.e);
    const size = a.e.doc.getMap('mv').size;
    for (let i = 0; i < 50; i++) {
      change(a.e, (p) => delete p.meta.contactR);
      change(a.e, (p) => (p.meta.contactR = `Text ${i}`));
    }
    eq(n('… 50×: the map does not grow'), a.e.doc.getMap('mv').size - size <= 1, true);
  }
  // The same two values again, after their record was resolved: a new conflict.
  {
    const { a, b } = pairDev(ca, cb);
    const time = (e: SyncEngine, v: string) => change(e, (p) => (p.schedule.days[0].callTime = v));
    time(a.e, '08:00');
    time(b.e, '09:00');
    converge(a.e, b.e);
    eq(n('two times: a record'), values(a.e.read(base())), [['value', 'sdays/callTime', '08:00 | 09:00']]);
    change(a.e, (p) => (p.mergeConflicts = p.mergeConflicts!.map((c) => ({ ...c, state: 'resolved' }))));
    ends(n('two times resolved'), converge(a.e, b.e));
    eq(n('two times resolved: none open'), values(b.e.read(base())), []);
    time(b.e, '07:00');
    converge(a.e, b.e);
    time(a.e, '08:00');
    time(b.e, '09:00');
    ends(n('two times again'), converge(a.e, b.e));
    eq(n('two times again: told again'), values(a.e.read(base())), [['value', 'sdays/callTime', '08:00 | 09:00']]);
    same(n('two times again'), a.e, b.e);
  }
  // Two windows of one device, both offline: their edits meet in the stored copy, found when it is opened.
  {
    const { a } = pairDev(ca, cb);
    const w = dev(cb, a.rows);
    send(a.e, w.e);
    w.e.read(base());
    change(a.e, (p) => (card(p)!.title = 'Okno 1'));
    change(w.e, (p) => (card(p)!.text = 'Okno 2'));
    const stored = Y.mergeUpdates([Y.encodeStateAsUpdate(a.e.doc), Y.diffUpdate(Y.encodeStateAsUpdate(w.e.doc), Y.encodeStateVector(a.e.doc))]);
    const x = dev(20, a.rows);
    x.anc.load([...a.rows.values()]);
    Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
    Y.applyUpdate(x.e.doc, stored, REMOTE_ORIGIN);
    const p = x.e.read(base());
    eq(n('two windows offline: both edits'), [card(p)!.title, card(p)!.text, values(p)], ['Okno 1', 'Okno 2', []]);
  }
  // … one of them deleted the card (after an edit of its own, or not): back with the other's text and its parts, told;
  // whichever window stored its copy last. Opened once more: nothing new.
  for (const edited of [false, true]) {
    for (const last of ['deleting', 'editing']) {
      const p0 = full();
      p0.beatBoard.canvas.type = { k1: 'note' };
      const { a, b } = pairDev(ca, cb, p0);
      const w = dev(cb + 10, a.rows);
      send(a.e, w.e);
      w.e.read(base());
      if (edited) change(a.e, (p) => (card(p)!.title = 'Okno 1'));
      change(a.e, (p) => ((p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')), delete p.beatBoard.canvas.type!.k1));
      change(w.e, (p) => (card(p)!.text = 'Okno 2'));
      const own = last === 'deleting' ? a.e : w.e;
      const x = dev(20, a.rows);
      x.anc.load([...a.rows.values()]);
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate(own.doc), REMOTE_ORIGIN);
      Y.applyUpdate(x.e.doc, Y.encodeStateAsUpdate((own === a.e ? w.e : a.e).doc), REMOTE_ORIGIN);
      const p = x.e.read(base());
      const what = `${edited ? 'edited and deleted' : 'deleted'} in one of two windows, the ${last} one stored last`;
      eq(n(what), [card(p)?.title, card(p)?.text, p.beatBoard.canvas.type?.k1, open(p).map((c) => [c.kind, c.place?.field, c.other])], [edited ? 'Okno 1' : p0.beatBoard.beats[0].title, 'Okno 2', 'note', [['deleted', 'text', 'Okno 2']]]);
      ends(n(what), converge(x.e, b.e));
      same(n(what), x.e, b.e);
      change(x.e, (q) => (card(q)!.title = 'Potom'));
      const y = dev(21, a.rows);
      y.anc.load([...a.rows.values()]);
      Y.applyUpdate(y.e.doc, Y.encodeStateAsUpdate(x.e.doc), REMOTE_ORIGIN);
      eq(n(`${what}: opened again`), [card(y.e.read(base()))?.title, open(y.e.read(base())).length], ['Potom', 1]);
    }
  }
  // … one of them deleted the card and a day and was closed, the other one lives on and gets it with the queue it sends:
  // back with their parts, told. (What only the closed window had is not known here.)
  for (const edited of [false, true]) {
    const p0 = full();
    p0.beatBoard.canvas.type = { k1: 'note' };
    const { a, b } = pairDev(ca, cb, p0);
    const w = dev(cb + 10, new Map(a.rows));
    send(a.e, w.e);
    w.e.read(base());
    if (edited) change(a.e, (p) => ((card(p)!.title = 'Okno 1'), (p.schedule.days[0].title = 'Okno 1')));
    change(a.e, (p) => ((p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')), delete p.beatBoard.canvas.type!.k1, p.schedule.days.shift()));
    change(w.e, (p) => ((card(p)!.text = 'Okno 2'), (p.schedule.days[0].notes = 'Okno 2')));
    w.anc.wroteAs(ca); // (`yjsDelivery`: the clients of what it sends)
    send(a.e, w.e);
    const p = w.e.read(base());
    const what = `${edited ? 'edited and deleted' : 'deleted'} in a window closed since`;
    eq(n(what), [card(p)?.text, p.beatBoard.canvas.type?.k1, p.schedule.days.map((d) => [d.id, d.notes, d.items.length])], ['Okno 2', 'note', [['d1', 'Okno 2', 1], ['d2', '', 0]]]);
    eq(n(`${what}: told`), open(p).map((c) => [c.kind, c.place?.field, c.other]).sort(), [['deleted', 'notes', 'Okno 2'], ['deleted', 'text', 'Okno 2']]);
    ends(n(what), converge(w.e, b.e));
    same(n(what), w.e, b.e);
  }
  // The other window's edit comes with the queue and the item is deleted here before it is read (#600): it is there or told.
  {
    const { a, b } = pairDev(ca, cb);
    const w = dev(cb + 10);
    send(a.e, w.e);
    w.e.read(base());
    change(a.e, (p) => (card(p)!.text = 'Zavřené okno'));
    change(w.e, (p) => (card(p)!.text = 'Toto okno'));
    const p = clone(w.e.read(base()));
    w.anc.wroteAs(ca);
    send(a.e, w.e);
    p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1');
    w.e.pushData(p);
    ends(n('deleted over an unread edit of a closed window'), converge(w.e, b.e));
    const q = w.e.read(base());
    eq(n('deleted over an unread edit of a closed window: not lost'), JSON.stringify([card(q)?.text, (q.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => [c.kept, c.other])]).includes('Zavřené okno'), true);
    same(n('deleted over an unread edit of a closed window'), w.e, b.e);
  }
  // A synopsis written over two unread ones, a collaborator's and one of a window closed since (#600): each is somewhere.
  {
    const { a, b } = pairDev(ca, cb);
    const w = dev(cb + 10);
    send(a.e, w.e);
    const p = clone(w.e.read(base()));
    change(a.e, (q) => (q.blocks[0].synopsis = 'Zavřené okno'));
    change(b.e, (q) => (q.blocks[0].synopsis = 'Kolega'));
    w.anc.wroteAs(ca);
    send(a.e, w.e);
    send(b.e, w.e);
    p.blocks[0].synopsis = 'Toto okno';
    w.e.pushBlocks(p.blocks);
    w.e.pushData(p);
    ends(n('a synopsis over two unread ones'), converge(w.e, b.e));
    const q = w.e.read(base());
    const texts = [q.blocks[0].synopsis, ...open(q).flatMap((c) => [c.kept, c.other])];
    eq(n('a synopsis over two unread ones: none lost'), ['Zavřené okno', 'Kolega', 'Toto okno'].filter((x) => !texts.includes(x)), []);
  }
  // A version too long to be kept, edited and deleted in a window closed since; here the long part was taken away – back
  // to what the version before it was (#600): the card stays.
  {
    const { a, b } = pairDev(ca, cb);
    const w = dev(cb + 10);
    send(a.e, w.e);
    w.e.read(base());
    const was = card(w.e.read(base()))!.text;
    change(b.e, (p) => (card(p)!.text = 'x'.repeat(300_100)));
    converge(a.e, b.e, w.e);
    change(a.e, (p) => (card(p)!.title = 'Okno 1'));
    change(a.e, (p) => (p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1')));
    change(w.e, (p) => (card(p)!.text = was));
    w.anc.wroteAs(ca);
    send(a.e, w.e);
    eq(n('a long version deleted in a window closed since: the edit here stays'), card(w.e.read(base()))?.text, was);
  }
  // Three devices, a record whose reason is gone when it comes (#600): withdrawn once, not again and again.
  {
    // (The third client between, below and above the two.)
    for (const cc of [15, 5, 25]) {
      const { a: x, b: y } = pairDev(ca * 10, cb * 10);
      const z = dev(cc);
      send(x.e, z.e);
      z.e.read(base());
      const gone = (p: Project) => void (p.beatBoard.beats = p.beatBoard.beats.filter((c) => c.id !== 'k1'));
      change(x.e, gone);
      change(y.e, (p) => (card(p)!.title = 'Nový název'));
      for (const d of [x, z]) (send(y.e, d.e), d.e.read(base()));
      change(y.e, gone);
      change(z.e, (p) => (card(p)!.text = 'Třetí'));
      send(z.e, y.e);
      change(y.e, (p) => (card(p) ? (card(p)!.text = 'Druhý') : undefined));
      ends(n('a record without a reason'), converge(x.e, y.e, z.e));
      eq(n(`a record without a reason: withdrawn once (${x.e.doc.getMap('cgone').size})`), x.e.doc.getMap('cgone').size <= 5, true);
      same(n('a record without a reason'), x.e, z.e);
    }
  }
  // Cleared over an unread edit, resolved, and the same once more: told again.
  {
    const { a, b } = pairDev(ca, cb);
    const both = (e: SyncEngine, v?: string) => change(e, (p) => {
      if (v === undefined) return delete p.meta.contactR, delete p.blocks[0].synopsis;
      return (p.meta.contactR = v), (p.blocks[0].synopsis = v);
    });
    const clear = () => {
      const p = clone(a.e.read(base()));
      both(b.e, 'Nová');
      send(b.e, a.e);
      delete p.meta.contactR;
      delete p.blocks[0].synopsis;
      a.e.pushBlocks(p.blocks);
      a.e.pushData(p);
      ends(n('cleared over an unread edit, twice'), converge(a.e, b.e));
    };
    both(a.e, 'Stará');
    converge(a.e, b.e);
    clear();
    const told = [['value', 'blocks/synopsis', ' | Nová'], ['value', 'f/contactR', ' | Nová']];
    eq(n('cleared over an unread edit: told'), values(b.e.read(base())), told);
    change(a.e, (p) => (p.mergeConflicts = p.mergeConflicts!.map((c) => ({ ...c, state: 'resolved' }))));
    both(a.e, 'Stará');
    converge(a.e, b.e);
    eq(n('… resolved: none open'), values(b.e.read(base())), []);
    clear();
    eq(n('… and once more: told again'), values(b.e.read(base())), told);
    same(n('cleared over an unread edit, twice'), a.e, b.e);
  }
  // A card's type back to none here, another one there: one record, whatever is chosen afterwards.
  {
    const type = (e: SyncEngine, v?: string) => change(e, (p) => (v ? (p.beatBoard.canvas.type = { ...p.beatBoard.canvas.type, k1: v }) : delete p.beatBoard.canvas.type?.k1));
    const { a, b } = pairDev(ca, cb);
    type(a.e, 't1');
    type(a.e);
    type(b.e, 't2');
    ends(n('a type taken back × another'), converge(a.e, b.e));
    const first = values(a.e.read(base()));
    const marks = a.e.doc.getMap('mv').size;
    for (let i = 0; i < 20; i++) {
      type(i % 2 ? b.e : a.e, `x${i}`);
      ends(n('the type changed on'), converge(a.e, b.e));
    }
    eq(n('a type taken back × another, 20 changes later: the same record, no more marks'), [values(a.e.read(base())), a.e.doc.getMap('mv').size - marks < 8], [first, true]);
    same(n('a type taken back × another'), a.e, b.e);
  }
  // A type cleared (both have it), the same one chosen again: an edit as any other.
  {
    const type = (e: SyncEngine, v?: string) => change(e, (p) => (v ? (p.beatBoard.canvas.type = { ...p.beatBoard.canvas.type, k1: v }) : delete p.beatBoard.canvas.type?.k1));
    const { a, b } = pairDev(ca, cb);
    type(a.e, 't1');
    converge(a.e, b.e);
    type(b.e);
    converge(a.e, b.e);
    type(a.e, 't1');
    type(b.e, 't2');
    ends(n('a type chosen again'), converge(a.e, b.e));
    eq(n('a type chosen again: told'), values(a.e.read(base())).map((x) => x[2]), ['t1 | t2']);
  }
  // Resolved by one before the other found the same conflict: not told to it again.
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (card(p)!.title = 'A'));
    change(b.e, (p) => (card(p)!.title = 'B'));
    send(b.e, a.e);
    a.e.read(base());
    change(a.e, (p) => (p.mergeConflicts = p.mergeConflicts!.map((c) => ({ ...c, state: 'resolved' }))));
    ends(n('resolved before the other found it'), converge(a.e, b.e));
    eq(n('resolved before the other found it: one record, none open'), [b.e.read(base()).mergeConflicts?.length, values(b.e.read(base()))], [1, []]);
  }
  // Two wrote the same title into a card a third one deleted: one record; the one it is about deleted later: the other's.
  {
    const { a, b } = pairDev(ca, cb);
    const c = dev(3);
    send(a.e, c.e);
    c.e.read(base());
    const gone = (p: Project) => (p.beatBoard.beats = p.beatBoard.beats.filter((x) => x.id !== 'k1'));
    change(a.e, (p) => (card(p)!.title = 'X'));
    const early = Y.encodeStateAsUpdate(a.e.doc);
    change(a.e, gone);
    change(b.e, (p) => (card(p)!.title = 'X'));
    change(c.e, gone);
    for (const e of [b.e, c.e]) Y.applyUpdate(e.doc, early, REMOTE_ORIGIN);
    ends(n('the same title twice into a deleted card'), converge(b.e, c.e));
    eq(n('the same title twice into a deleted card: one record'), values(b.e.read(base())).length, 1);
    ends(n('… one of them deleted later'), converge(a.e, b.e, c.e));
    // (The shown title is the deleting device's own one: it deleted what it saw – nothing is lost with the same other one.)
    const p = b.e.read(base());
    eq(n('… one of them deleted later: the card and a record'), [card(p)?.title ?? '', open(p).map((x) => [x.kind, x.other])], ca < cb ? ['X', [['deleted', 'X']]] : ['', []]);
    same(n('… one of them deleted later'), a.e, b.e, c.e);
  }
  // Deleted and taken back between two reads, a collaborator's edit arriving in between: theirs, no record.
  {
    const { a, b } = pairDev(ca, cb);
    const p = clone(a.e.read(base()));
    a.e.pushData({ ...clone(p), beatBoard: { ...clone(p.beatBoard), beats: [] } });
    change(b.e, (q) => (card(q)!.title = 'B'));
    send(b.e, a.e);
    a.e.pushData(p);
    ends(n('deleted and back before a read'), converge(a.e, b.e));
    eq(n('deleted and back before a read'), [card(a.e.read(base()))?.title, values(a.e.read(base()))], ['B', []]);
  }
  // Deleted while the own edit waits to be merged with a mere move: gone, nothing told.
  {
    const { a, b } = pairDev(ca, cb);
    change(a.e, (p) => (card(p)!.title = 'A'));
    const p = clone(a.e.read(base()));
    change(b.e, (q) => (card(q)!.start = 40));
    send(b.e, a.e);
    a.e.pushData({ ...p, beatBoard: { ...p.beatBoard, beats: [] } });
    ends(n('deleted with the own edit waiting'), converge(a.e, b.e));
    eq(n('deleted with the own edit waiting: gone'), [card(a.e.read(base()))?.title ?? '', values(a.e.read(base()))], ['', []]);
  }
}
// A record of versions one of which was written over the other goes only once the item has the later value.
{
  const { a, b } = pairDev(1, 2);
  const id = (e: SyncEngine) => {
    const it = e.doc.getMap('beats')._map.get('k1')!;
    return `${it.id.client}:${it.id.clock}`;
  };
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'X'));
  const kv = id(a.e);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Y'));
  const ov = id(a.e);
  change(a.e, (p) => (p.beatBoard.beats[0].title = 'Z'));
  converge(a.e, b.e);
  const [rid, rec] = conflictRecord({ kind: 'value', place: { col: 'beats', item: 'k1', field: 'title' }, kept: 'X', other: 'Y' }, '2027-01-01T00:00:00.000Z');
  b.e.doc.transact(() => {
    b.e.doc.getMap('mv').set(`r:${rid}`, `${kv} ${ov} ?`);
    b.e.doc.getMap('conflicts').set(rid, rec);
  });
  ends('a record made without the common version', converge(a.e, b.e));
  eq('a record made without the common version: stays while neither value is shown', open(a.e.read(base())).length, 1);
  change(b.e, (p) => (p.beatBoard.beats[0].title = 'Y'));
  ends('… its later value shown', converge(a.e, b.e));
  eq('… its later value shown: withdrawn', open(a.e.read(base())).length, 0);
}
// What another device wrote never stops reading: `r:` of any shape, records at places nobody compares.
{
  const { a, b } = pairDev(1, 2);
  const time = (e: SyncEngine, v: string) => change(e, (p) => (p.schedule.days[0].callTime = v));
  time(a.e, '08:00');
  time(b.e, '09:00');
  converge(a.e, b.e);
  const rid = open(a.e.read(base()))[0].id;
  const evil = dev(666);
  send(a.e, evil.e);
  const cur = [...evil.e.doc.getMap('mv').keys()].find((k) => k.includes('>'))?.split('>') ?? ['1:0', '1:0'];
  let errors = 0;
  const error = console.error;
  console.error = () => void errors++;
  [7, { a: 1 }, null, true, '', 'x', ['1:1'], `${cur[0]} ${cur[1]} ? x`, 'a '.repeat(3_000)].forEach((v, i) => {
    evil.e.doc.transact(() => {
      evil.e.doc.getMap<unknown>('mv').set(`r:${rid}`, v);
      ([['blocks', 'a1', 'text'], ['blocks', 'a1', 'type'], ['conflicts', 'x', 'y'], ['__proto__', 'x', 'y'], ['beats', 'k1', 5], ['beats', 7, 'title'], [null, null, null], ['mv', 'x', '']] as unknown[][]).forEach(([col, item, field], j) => {
        const x = `mcevil${i}x${j}`;
        evil.e.doc.getMap<unknown>('mv').set(`r:${x}`, `${cur[0]} ${cur[1]} ?`);
        evil.e.doc.getMap<unknown>('mv').set(`t:${x}`, `${cur[0]} ${cur[1]} ${String(col)}/${String(item)}`);
        evil.e.doc.getMap<unknown>('conflicts').set(x, JSON.stringify({ kind: j % 2 ? 'deleted' : 'value', place: { col, item, field }, kept: 'a', other: 'b', at: '2027-01-01T00:00:00.000Z' }));
      });
      evil.e.doc.getMap<unknown>('conflicts').set(`mcbad${i}`, i % 2 ? 'null' : JSON.stringify({ kind: 'deleted', place: 5 }));
    });
    send(evil.e, a.e);
    send(evil.e, b.e);
    time(b.e, `10:0${i}`);
    send(b.e, a.e);
    eq(`a foreign r: ${JSON.stringify(v)?.slice(0, 30)}: read on`, a.e.read(base()).schedule.days[0].callTime, `10:0${i}`);
  });
  console.error = error;
  eq('… without an error', errors, 0);
}
// An error in merging itself ends the merging, never the reading.
{
  const { a, b } = pairDev(1, 2);
  const error = console.error;
  let errors = 0;
  console.error = () => void errors++;
  a.e.concurrent!.settle = () => {
    throw new Error('unexpected');
  };
  change(b.e, (p) => (p.beatBoard.beats[0].title = 'B'));
  send(b.e, a.e);
  eq('an error in merging: the collaborator\'s edit is read', [a.e.read(base()).beatBoard.beats[0].title, errors], ['B', 1]);
  console.error = error;
}
// The record of a cleared title-page field: named, its other version can be used.
{
  const { a, b } = pairDev(1, 2);
  change(a.e, (q) => (q.meta.contactR = 'Agentura'));
  converge(a.e, b.e);
  const p = clone(a.e.read(base()));
  change(b.e, (q) => (q.meta.contactR = 'Agentura B'));
  send(b.e, a.e);
  delete p.meta.contactR;
  a.e.pushData(p);
  converge(a.e, b.e);
  const q = clone(a.e.read(base()));
  const c = open(q)[0];
  const v = viewConflict(q, c);
  eq('a cleared field: its record', [placeLabel(q, c).includes('kontakt vpravo'), v.status, v.canUseOther], [true, 'value', true]);
}
// A text longer than one record written into an item that is gone: all of it, in several.
{
  const p = full();
  const text = Array.from({ length: 5_000 }, (_, i) => `slovo${i}`).join(' ');
  eq('a long text kept', keepDeletedEdit(p, { col: 'sdays', item: 'x', field: 'notes' }, { title: 'Den', notes: '' }, text), true);
  eq('… whole', [open(p).sort((x, y) => (x.kept! < y.kept! ? -1 : 1)).map((c) => c.other).join(''), open(p).every((c) => !c.cut), open(p).length > 1], [text, true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
