// Story chronology (#167, D-119): order keys, the order, moves, labels, flashbacks, the links' warning,
// validation, sync (bchr), history, 3-way merge and the notice of an older version.
import * as Y from 'yjs';
import {
  chronoJumps,
  chronoLabel,
  chronoOrder,
  chronoRanks,
  cleanChrono,
  cleanChronoLabel,
  clearChrono,
  dropInChrono,
  hasChrono,
  isKey,
  KEY_DIGITS,
  keyBetween,
  keysBetween,
  moveInChrono,
  setChronoLabel,
  stepInChrono,
} from '../src/chrono';
import { addLink, shownLinks, timeConflict } from '../src/links';
import { deleteBeats, newBeat } from '../src/story';
import { BeatBoardData, emptyBoard, newProject, normalizeProject, Project } from '../src/types';
import { applyEntries, boardEntries, BoardHistory, canvasKey } from '../src/boardhistory';
import { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, CANVAS_PARTS, droppedParts } from '../src/caps';
import { olderNoticeText } from '../src/notices';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** Cards A (1 min), B (5), C (9, second lane), D (13) – the story order A B C D. */
function board(): { b: BeatBoardData; A: string; B: string; C: string; D: string } {
  const b = emptyBoard();
  const A = newBeat(b, 'lane1', 1, { title: 'A' }).id;
  const B = newBeat(b, 'lane1', 5, { title: 'B' }).id;
  const C = newBeat(b, 'lane2', 9, { title: 'C' }).id;
  const D = newBeat(b, 'lane1', 13, { title: 'D' }).id;
  return { b, A, B, C, D };
}
const titles = (b: BeatBoardData) => chronoOrder(b).map((x) => x.title);

// ------------------------------------------------------------------ order keys
{
  const sorted = (xs: string[]) => [...xs].sort();
  eq('keys: between two, around and with no bounds', [keyBetween(null, null), keyBetween('V', null), keyBetween(null, 'V'), keyBetween('V', 'W'), keyBetween('V', 'V1')], ['V', 'l', 'G', 'VV', 'V0V']);
  const ks: string[] = [];
  let a: string | null = null;
  for (let i = 0; i < 300; i++) ks.push((a = keyBetween(a, null)));
  eq('keys: 300 appended – increasing, valid, short', [JSON.stringify(sorted(ks)) === JSON.stringify(ks), ks.every(isKey), Math.max(...ks.map((k) => k.length)) <= 64], [true, true, true]);
  const lows: string[] = [];
  let z: string | null = null;
  for (let i = 0; i < 300; i++) lows.unshift((z = keyBetween(null, z)));
  eq('keys: 300 prepended – increasing, valid (never ending with the lowest digit)', [JSON.stringify(sorted(lows)) === JSON.stringify(lows), lows.every(isKey)], [true, true]);
  // Squeezing again and again into the same gap.
  let lo = 'a';
  const hi = 'b';
  let ok = true;
  for (let i = 0; i < 200; i++) {
    const m = keyBetween(lo, hi);
    ok &&= lo < m && m < hi && isKey(m);
    lo = m;
  }
  eq('keys: 200 times into the same gap – always strictly between', ok, true);
  const many = keysBetween('A', 'B', 500);
  eq('keys: 500 between two neighbours, evenly – increasing, all between, short', [many.length, JSON.stringify(sorted(many)) === JSON.stringify(many), many.every((k) => 'A' < k && k < 'B'), Math.max(...many.map((k) => k.length)) <= 4], [500, true, true, true]);
  eq('keys: a broken order is refused', (() => { try { keyBetween('b', 'a'); return false; } catch { return true; } })(), true);
  eq('keys: valid ones', [isKey('V'), isKey('a0'), isKey(''), isKey('a b'), isKey('x'.repeat(65)), isKey(7), isKey(KEY_DIGITS)], [true, false, false, false, false, false, true]);
}

// ------------------------------------------------------------------ order, moves, labels
{
  const { b, A, B, C, D } = board();
  eq('no chronology: the story order, nothing stored', [titles(b), hasChrono(b), b.canvas.chrono], [['A', 'B', 'C', 'D'], false, {}]);
  const w = moveInChrono(b, D, 0);
  eq('first move: every card gets a key, D first', [titles(b), w.length, hasChrono(b), Object.keys(b.canvas.chrono!).length], [['D', 'A', 'B', 'C'], 4, true, 4]);
  const w2 = moveInChrono(b, A, 3);
  eq('a later move writes the moved card only', [titles(b), w2], [['D', 'B', 'C', 'A'], [A]]);
  eq('ranks (1 = first)', [...chronoRanks(b).entries()].map(([id, r]) => [b.beats.find((x) => x.id === id)!.title, r]).sort(), [['A', 4], ['B', 2], ['C', 3], ['D', 1]]);
  eq('step: one place earlier / later; at the end nothing moves', [(stepInChrono(b, C, -1), titles(b)), stepInChrono(b, D, -1)], [['D', 'C', 'B', 'A'], []]);
  eq('move: out of range is clamped, the same place writes nothing', [(moveInChrono(b, B, 99), titles(b)), moveInChrono(b, B, 3)], [['D', 'C', 'A', 'B'], []]);
  eq('move: an unknown card does nothing', moveInChrono(b, 'nope', 0), []);
  // A card added since (no key): right after the card before it in the story order.
  const E = newBeat(b, 'lane1', 6, { title: 'E' }).id; // story: A B E C D -> after B
  eq('a new card: placed after its story predecessor', titles(b), ['D', 'C', 'A', 'B', 'E']);
  const w3 = moveInChrono(b, C, 4);
  eq('a move gives the new card a key that keeps the order shown', [titles(b), w3.sort()], [['D', 'A', 'B', 'E', 'C'], [C, E].sort()]);
  // Equal keys (two people put a card at one place): by story order, and a move between them works.
  b.canvas.chrono![A] = { o: b.canvas.chrono![B].o };
  eq('equal keys: by story order', titles(b), ['D', 'A', 'B', 'E', 'C']);
  moveInChrono(b, D, 1);
  eq('a move between equal keys: right after their group, before the next card', titles(b), ['A', 'B', 'D', 'E', 'C']);
  // Labels.
  eq('label: cleaned and cut to 40', [setChronoLabel(b, B, '  Den 3 \n·  ráno  '), chronoLabel(b, B), (setChronoLabel(b, B, 'x'.repeat(50)), chronoLabel(b, B).length)], [[B], 'Den 3 · ráno', 40]);
  eq('label: the same again writes nothing, empty removes it', [setChronoLabel(b, B, 'x'.repeat(40)), (setChronoLabel(b, B, ''), b.canvas.chrono![B].l)], [[], undefined]);
  eq('label: never half an emoji', cleanChronoLabel('😀'.repeat(41)), '😀'.repeat(40));
  const q = board();
  eq('label before any order: all cards get keys (the order shown stays)', [setChronoLabel(q.b, q.C, 'Sen').length, titles(q.b), chronoLabel(q.b, q.C)], [4, ['A', 'B', 'C', 'D'], 'Sen']);
  eq('clear: back to the story order', [clearChrono(q.b).length, hasChrono(q.b), titles(q.b)], [4, false, ['A', 'B', 'C', 'D']]);
  deleteBeats(b, [A]);
  eq('a deleted card takes its entry along', A in b.canvas.chrono!, false);
}

// ------------------------------------------------------------------ flashbacks and flash-forwards
{
  const { b, A, B, C, D } = board();
  eq('jumps: none without a chronology', chronoJumps(b).size, 0);
  moveInChrono(b, C, 0); // C happens first, the script tells it third: a flashback
  const j = chronoJumps(b);
  eq('jumps: a card told after it happened = flashback', [j.get(C), j.has(A), j.has(B), j.has(D)], ['back', false, false, false]);
  const { b: f, A: fA, B: fB } = board();
  moveInChrono(f, fA, 3); // A happens last, told first: a flash-forward
  eq('jumps: a card told before it happens = flash-forward', [chronoJumps(f).get(fA), chronoJumps(f).has(fB)], ['forward', false]);
  // The longest line told in order is the main one: one card out of place never marks the others.
  const { b: g, D: gD } = board();
  moveInChrono(g, gD, 0);
  eq('jumps: only the card out of place is marked', [...chronoJumps(g).keys()], [gD]);
}

// ------------------------------------------------------------------ the links' warning (D-111) uses the chronology
{
  const { b, A, B } = board();
  const id = addLink(b, A, B, 'cause')!;
  const l = shownLinks(b).find((x) => x.id === id)!;
  eq('warning: no chronology – by the timeline (A before B: none)', timeConflict(b, l), false);
  moveInChrono(b, B, 0); // B happens before A: the effect before the cause
  eq('warning: with a chronology – the order things happen in', [timeConflict(b, l), timeConflict(b, l, chronoRanks(b)), timeConflict(b, l, null)], [true, true, false]);
}

// ------------------------------------------------------------------ validation
const project = (): Project => {
  const p = newProject();
  p.beatBoard = board().b;
  return p;
};
{
  const p = project();
  const [A, B, C, D] = p.beatBoard.beats.map((x) => x.id);
  const raw = clone(p) as unknown as { beatBoard: { canvas: { chrono: unknown } } };
  raw.beatBoard.canvas.chrono = { [A]: { o: 'V', l: '  Den 1  ', x: 1 }, [B]: { o: 'V0' }, [C]: { o: 7 }, [D]: 'V', ghost: { o: 'V' } };
  const json = JSON.stringify(raw).replace('"ghost":', `"__proto__":{"o":"V"},"constructor":{"o":"V"},"ghost":`);
  const n = normalizeProject(JSON.parse(json));
  eq('validation: entries cleaned (label trimmed, unknown fields out), broken keys / missing cards dropped', n.beatBoard.canvas.chrono, { [A]: { o: 'V', l: 'Den 1' } });
  eq('validation: prototype keys never become entries', [Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.chrono, '__proto__'), Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.chrono, 'constructor')], [false, false]);
  eq('validation: cleanChrono', [cleanChrono({ o: 'a', l: 'x'.repeat(50) })?.l?.length, cleanChrono({ o: 'a', l: '   ' }), cleanChrono(null), cleanChrono([])], [40, { o: 'a' }, null, null]);
  const none = clone(p) as unknown as { beatBoard: { canvas: Record<string, unknown> } };
  delete none.beatBoard.canvas.chrono;
  eq('validation: a file without the section -> unknown', normalizeProject(JSON.parse(JSON.stringify(none))).beatBoard.canvas.chrono, undefined);
  eq('validation: a new project knows the section', newProject().beatBoard.canvas.chrono, {});
}

// ------------------------------------------------------------------ sync (Yjs, bchr)
function link(a: SyncEngine, b: SyncEngine) {
  const qa: Uint8Array[] = [];
  const qb: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qb.push(u));
  b.doc.on('update', (u: Uint8Array, o: unknown) => o === LOCAL_ORIGIN && qa.push(u));
  return () => {
    while (qa.length || qb.length) {
      for (const u of qa.splice(0)) Y.applyUpdate(a.doc, u, REMOTE_ORIGIN);
      for (const u of qb.splice(0)) Y.applyUpdate(b.doc, u, REMOTE_ORIGIN);
    }
  };
}
const keys = (e: SyncEngine) => [...e.doc.getMap<string>('bchr').keys()].sort();
{
  const p0 = project();
  const [A, B, C, D] = p0.beatBoard.beats.map((x) => x.id);
  moveInChrono(p0.beatBoard, D, 0);
  setChronoLabel(p0.beatBoard, D, 'Prolog');
  const a = new SyncEngine();
  const b = new SyncEngine();
  const s = link(a, b);
  a.seed(p0);
  s();
  const stored = JSON.parse(a.doc.getMap<string>('bchr').get(D)!) as { o: string; l?: string };
  eq('sync: stored as { o, l } per card', [stored.o, stored.l, Object.keys(stored).length], [p0.beatBoard.canvas.chrono![D].o, 'Prolog', 2]);
  const pb = b.read(clone(p0));
  eq('sync: the replica reads the chronology', [pb.beatBoard.canvas.chrono, titles(pb.beatBoard)], [p0.beatBoard.canvas.chrono, ['D', 'A', 'B', 'C']]);
  // Concurrent moves of different cards: one key each – both kept, no renumbering.
  const pa = a.read(clone(p0));
  const wa = moveInChrono(pa.beatBoard, A, 3); // A last
  const wb = moveInChrono(pb.beatBoard, C, 0); // C first
  a.pushData(pa);
  b.pushData(pb);
  s();
  const ra = a.read(clone(p0)).beatBoard;
  const rb = b.read(clone(p0)).beatBoard;
  eq('sync: concurrent moves of two people – one entry each, both kept, converged', [wa, wb, titles(ra), JSON.stringify(ra.canvas.chrono) === JSON.stringify(rb.canvas.chrono)], [[A], [C], ['C', 'D', 'B', 'A'], true]);
  // An unknown section (a file of an older version replayed) deletes nothing …
  const old = clone(a.read(clone(p0)));
  delete (old.beatBoard.canvas as { chrono?: unknown }).chrono;
  const before = keys(a);
  a.pushData(old);
  eq('sync: unknown section -> nothing deleted', keys(a), before);
  // … but a card it deletes takes its entry along.
  const del = clone(old);
  deleteBeats(del.beatBoard, [B]);
  a.pushData(del);
  eq('sync: a card deleted from an unknown section takes its entry along', [keys(a).includes(B), keys(a).length], [false, before.length - 1]);
  // A colleague's entry for a card this window never saw stays (orphan, hidden locally).
  a.doc.getMap<string>('bchr').set('ghost', JSON.stringify({ o: 'V' }));
  const r2 = a.read(clone(p0));
  eq('sync: an entry of a missing card is hidden locally, not deleted by a push', ['ghost' in r2.beatBoard.canvas.chrono!, (a.pushData(r2), a.doc.getMap('bchr').has('ghost'))], [false, true]);
  const empty = clone(r2);
  empty.beatBoard.canvas.chrono = {};
  a.pushData(empty);
  eq('sync: known and empty -> entries deleted (the orphan stays)', keys(a), ['ghost']);
  const fresh = new SyncEngine();
  const q = project();
  delete (q.beatBoard.canvas as { chrono?: unknown }).chrono;
  fresh.seed(q);
  eq('sync: no entries written for an unknown section', fresh.doc.getMap('bchr').size, 0);
  // Broken entries from a collaborator: skipped when read, never rewritten or deleted by a push.
  const d = new SyncEngine();
  const p2 = project();
  d.seed(p2);
  const [A2, B2] = p2.beatBoard.beats.map((x) => x.id);
  const bm = d.doc.getMap<string>('bchr');
  d.doc.transact(() => {
    bm.set(A2, '{"o":"a0"}');
    bm.set(B2, '{"o":5}');
    bm.set('nojson', 'nope');
    bm.set('__proto__', '{"o":"V"}');
  });
  const before2 = JSON.stringify([...bm.entries()].sort());
  const r4 = d.read(clone(p2));
  let w2 = 0;
  d.doc.on('update', () => w2++);
  d.pushData(r4);
  eq('sync: broken entries skipped locally, a push leaves them as they are', [r4.beatBoard.canvas.chrono, w2, JSON.stringify([...bm.entries()].sort()) === before2], [{}, 0, true]);
}

// ------------------------------------------------------------------ history (D-057)
{
  const { b, A, B, D } = board();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const change = (f: () => void) => {
    h.record('');
    f();
    h.commit(boardEntries(b));
  };
  change(() => moveInChrono(b, D, 0));
  eq('history: a move recorded', titles(b), ['D', 'A', 'B', 'C']);
  h.undo(b);
  eq('history: undo – back to the story order, the section stays known', [titles(b), hasChrono(b), b.canvas.chrono], [['A', 'B', 'C', 'D'], false, {}]);
  h.redo(b);
  eq('history: redo', titles(b), ['D', 'A', 'B', 'C']);
  change(() => setChronoLabel(b, B, 'Noc'));
  change(() => deleteBeats(b, [B]));
  eq('history: deleting the card removed its entry', B in b.canvas.chrono!, false);
  h.undo(b);
  eq('history: undoing the deletion brings the card and its place back', [b.beats.some((x) => x.id === B), chronoLabel(b, B), titles(b)], [true, 'Noc', ['D', 'A', 'B', 'C']]);
  eq('locked canvas: the chronology is frozen', [canvasKey('chr:a'), canvasKey('beat:a')], [true, false]);
  change(() => moveInChrono(b, A, 3));
  eq('history: a move is refused on the locked canvas', h.undo(b, canvasKey)?.refused, true);
  // applyEntries
  applyEntries(b, new Map([[`chr:${A}`, JSON.stringify({ o: 'z' })], ['chr:__proto__', JSON.stringify({ o: 'V' })], ['chr:ghost', JSON.stringify({ o: 'V' })]]));
  eq('applyEntries: written for an existing card only, prototype key ignored', [b.canvas.chrono![A], Object.keys(b.canvas.chrono!).includes('ghost'), Object.prototype.hasOwnProperty.call(b.canvas.chrono, '__proto__')], [{ o: 'z' }, false, false]);
  delete b.canvas.chrono;
  applyEntries(b, new Map([[`chr:${A}`, undefined]]));
  eq('applyEntries: a removal keeps an unknown section unknown', b.canvas.chrono, undefined);
  // Undoing a card's creation is blocked when a colleague placed it in the chronology meanwhile.
  const { b: q } = board();
  const hq = new BoardHistory(100);
  hq.reset(boardEntries(q));
  hq.record('');
  const N = newBeat(q, 'lane1', 2, { title: 'N' }).id;
  hq.commit(boardEntries(q));
  q.canvas.chrono = { [N]: { o: 'V' } }; // the colleague's change
  hq.external(boardEntries(q), false);
  hq.undo(q);
  eq('history: a card the colleague placed meanwhile is not removed by undo', q.beats.some((x) => x.id === N), true);
}

// ------------------------------------------------------------------ 3-way merge of files
{
  const base = project();
  const [A, B, C, D] = base.beatBoard.beats.map((x) => x.id);
  moveInChrono(base.beatBoard, D, 0);
  const l = clone(base);
  const r = clone(base);
  moveInChrono(l.beatBoard, A, 3);
  setChronoLabel(r.beatBoard, B, 'Ráno');
  const m = merge3(base, l, r).project;
  eq('merge: changes of both sides', [titles(m.beatBoard), chronoLabel(m.beatBoard, B)], [['D', 'B', 'C', 'A'], 'Ráno']);
  const l2 = clone(base);
  const r2 = clone(base);
  moveInChrono(l2.beatBoard, C, 0);
  moveInChrono(r2.beatBoard, C, 3);
  const m2 = merge3(base, l2, r2);
  eq('merge: the same card moved on both sides -> local, no conflict record', [titles(m2.project.beatBoard)[0], (m2.project.mergeConflicts ?? []).length], ['C', 0]);
  const old = (p: Project) => {
    const c = clone(p);
    delete (c.beatBoard.canvas as { chrono?: unknown }).chrono;
    return c;
  };
  eq('merge: no side knows it -> it stays unknown', merge3(old(base), old(base), old(base)).project.beatBoard.canvas.chrono, undefined);
  eq('merge: one side unknown -> the known side kept', titles(merge3(old(base), old(base), r).project.beatBoard), ['D', 'A', 'B', 'C']);
  const ld = old(base);
  deleteBeats(ld.beatBoard, [A]);
  eq('merge: local unknown and the card deleted -> its entry gone', A in (merge3(base, ld, r).project.beatBoard.canvas.chrono ?? {}), false);
}

// ------------------------------------------------------------------ an older version drops it (D-114)
{
  const p = project();
  moveInChrono(p.beatBoard, p.beatBoard.beats[3].id, 0);
  const saved = clone(p) as unknown as { beatBoard: { canvas: Record<string, unknown> } };
  delete saved.beatBoard.canvas.chrono; // saved by a level-3 app: it doesn't know the chronology
  eq('level: 4 (D-114: a new part older apps drop)', [APP_LEVEL, CANVAS_PARTS.includes('chrono')], [4, true]);
  eq('older save: the chronology named as missing', droppedParts(JSON.stringify(p), JSON.stringify(saved)), ['chrono']);
  eq('older save: an empty chronology is nothing to lose', droppedParts(JSON.stringify(project()), JSON.stringify(saved)), []);
  eq('notice: the part named, singular', /nezná chronologii příběhu – v projektu teď může chybět/.test(olderNoticeText('drive:x', ['chrono'])), true);
  eq('notice: with others, plural', /vazby mezi kartičkami a chronologii příběhu – v projektu teď mohou chybět/.test(olderNoticeText('local:x', ['links', 'chrono'])), true);
}

// ---------------------------------------------------------------- a drop into a shown part (lane filter)
{
  const { b, A, B, C, D } = board();
  const ids = () => chronoOrder(b).map((x) => x.id);
  // Shown: A, C (B and D hidden). D dropped at 0 of the shown -> before A.
  eq('drop: before the shown card at the index', [dropInChrono(b, D, [A, C], 0).length > 0, ids()], [true, [D, A, B, C]]);
  dropInChrono(b, C, [D, A, C], 1);
  eq('drop: index 1 of the shown without the card ([D, A]) -> before A', ids(), [D, C, A, B]);
  // C dropped at 2 (the end of [D, A]) -> right after A, the last shown: before the hidden B.
  dropInChrono(b, C, [D, A, C], 2);
  eq('drop: to the end of the shown part = right after its last card', ids(), [D, A, C, B]);
  eq('drop: at the same place writes nothing', dropInChrono(b, C, [D, A, C], 2), []);
  eq('drop: nothing shown -> to the end', [dropInChrono(b, D, [], 0).length > 0, ids()], [true, [A, C, B, D]]);
  eq('drop: an unknown card -> nothing', dropInChrono(b, 'ghost', [A], 0), []);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
