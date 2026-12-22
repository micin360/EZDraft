// Sequences of acts (#253, D-142): validation, logic (ranges, cards in sequences, free gaps, own edits never
// overlap), acts resized / added / removed, Zpět / Znovu, the shared document (also with the app before it,
// frozen in tests/fixtures/*-v5), file merges and conflicts, the write level and the outline.
import * as Y from 'yjs';
import { addSequence, freeGap, groupBySequence, removeSequence, renameSequence, seqOfBeat, seqRanges, setSeqSpan } from '../src/sequences';
import { addAct, applyTemplate, newBeat, removeAct, resizeAct, STRUCTURE_TEMPLATES } from '../src/story';
import { applyEntries, boardEntries, BoardHistory } from '../src/boardhistory';
import { SyncEngine, projectEntries, stableStringify } from '../src/cloud/engine';
import { SyncEngine as EngineV5 } from './fixtures/engine-v5';
import * as v5 from './fixtures/types-v5';
import * as caps5 from './fixtures/caps-v5';
import { merge3 } from '../src/local/merge';
import { placeLabel } from '../src/conflicts';
import { APP_LEVEL, contentLevel, copyRev, nextRev } from '../src/caps';
import { readProjectFile } from './css-util';
import { buildOutline, outlineText } from '../src/outline';
import { getScenes } from '../src/scenes';
import { BeatBoardData, cleanSeq, emptyBoard, newProject, normalizeProject, Project, SEQ_MAX, SEQ_NAME_MAX } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Acts 25 / 50 / 25 (act1 0–25, act2 25–75, act3 75–100). */
const board = (): BeatBoardData => emptyBoard();

// ---- validation
{
  const acts = new Set(['act1']);
  eq('cleanSeq: valid, rounded, name cleaned', cleanSeq({ a: 'act1', s: 1.234, l: 4.567, n: '  Útěk\u200b z města  ' }, acts), { a: 'act1', s: 1.23, l: 4.57, n: 'Útěk z města' });
  eq('cleanSeq: no name / empty name = none', [cleanSeq({ a: 'act1', s: 0, l: 5 }, acts), cleanSeq({ a: 'act1', s: 0, l: 5, n: '   ' }, acts)], [{ a: 'act1', s: 0, l: 5 }, { a: 'act1', s: 0, l: 5 }]);
  eq('cleanSeq: clamps start ≥ 0 and length ≥ 0.5', cleanSeq({ a: 'act1', s: -3, l: 0.1 }, acts), { a: 'act1', s: 0, l: 0.5 });
  eq('cleanSeq: broken -> null (unknown act, not numbers, infinite, not an object)', [cleanSeq({ a: 'x', s: 0, l: 5 }, acts), cleanSeq({ a: 'act1', s: '1', l: 5 }, acts), cleanSeq({ a: 'act1', s: 0, l: Infinity }, acts), cleanSeq([1], acts), cleanSeq(null, acts)], [null, null, null, null, null]);
  eq('cleanSeq: the name at most 80 characters', cleanSeq({ a: 'act1', s: 0, l: 5, n: 'x'.repeat(200) }, acts)!.n!.length, SEQ_NAME_MAX);
  const raw = (seq: unknown) => ({ blocks: [], beatBoard: { ...emptyBoard(), canvas: { seq } } });
  eq('missing section = unknown (a file of an older app)', normalizeProject({ blocks: [], beatBoard: { ...emptyBoard(), canvas: {} } }).beatBoard.canvas.seq, undefined);
  eq('empty section = known', normalizeProject(raw({})).beatBoard.canvas.seq, {});
  eq('orphans, unsafe and long keys left out locally', normalizeProject(raw({ ok: { a: 'act2', s: 1, l: 2 }, orphan: { a: 'gone', s: 1, l: 2 }, ['k'.repeat(65)]: { a: 'act1', s: 0, l: 1 }, constructor: { a: 'act1', s: 0, l: 1 } })).beatBoard.canvas.seq, { ok: { a: 'act2', s: 1, l: 2 } });
  const many: Record<string, unknown> = {};
  for (let i = 0; i < SEQ_MAX + 30; i++) many[`q${String(i).padStart(4, '0')}`] = { a: 'act1', s: i % 20, l: 1 };
  const shuffled = Object.fromEntries(Object.entries(many).reverse());
  const k1 = Object.keys(normalizeProject(raw(many)).beatBoard.canvas.seq!);
  const k2 = Object.keys(normalizeProject(raw(shuffled)).beatBoard.canvas.seq!);
  eq('limit: at most 200, the same ones whatever the order (sorted ids)', [k1.length, JSON.stringify(k1) === JSON.stringify(k2.sort()), k1[0], k1[k1.length - 1]], [SEQ_MAX, true, 'q0000', 'q0199']);
  const once = normalizeProject(raw({ a: { a: 'act1', s: 1.239, l: 2, n: ' X ' } }));
  eq('validation is idempotent', JSON.stringify(normalizeProject(clone(once)).beatBoard.canvas.seq), JSON.stringify(once.beatBoard.canvas.seq));
}

// ---- ranges, cards in sequences, groups
{
  const b = board();
  const q1 = addSequence(b, 'act2', 5, 10, 'Útěk')!; // 30–40
  const q2 = addSequence(b, 'act2', 20, 10)!; // 45–55
  const c1 = newBeat(b, 'lane1', 26); // act2, before q1
  const c2 = newBeat(b, 'lane1', 30); // q1 (start boundary)
  const c3 = newBeat(b, 'lane1', 39.5); // q1
  const c4 = newBeat(b, 'lane1', 40); // after q1 (end exclusive)
  const c5 = newBeat(b, 'lane1', 50); // q2
  const c6 = newBeat(b, 'lane1', 10); // act1
  eq('ranges: absolute, in time order', seqRanges(b).map((r) => [r.id === q1, r.start, r.end, r.actIndex]), [[true, 30, 40, 1], [false, 45, 55, 1]]);
  eq('a card belongs by its start, [start, end)', [c1, c2, c3, c4, c5, c6].map((c) => seqOfBeat(b, c)), [null, q1, q1, null, q2, null]);
  const groups = groupBySequence(b, 1, b.beats.filter((x) => x.start >= 25 && x.start < 75));
  eq('groups: runs outside, the sequences with their cards, in story order', groups.map((g) => [g.name, g.beats.map((x) => x.id)]), [[null, [c1.id]], ['Útěk', [c2.id, c3.id]], [null, [c4.id]], ['Bez názvu', [c5.id]]]);
  const q3 = addSequence(b, 'act2', 16, 2, 'Prázdná')!; // 41–43: between c4 (40) and q2
  const tail = board();
  tail.canvas.seq = { t1: { a: 'act1', s: 20, l: 5, n: 'Konec' } };
  newBeat(tail, 'lane1', 2);
  eq('groups: an empty sequence after the last card (or in an act without cards) is listed', [groupBySequence(tail, 0, tail.beats).map((g) => g.name), groupBySequence(tail, 0, []).map((g) => g.name)], [[null, 'Konec'], ['Konec']]);
  eq('groups: an empty sequence is listed too (its place in time)', groupBySequence(b, 1, b.beats.filter((x) => x.start >= 25 && x.start < 75)).map((g) => g.name), [null, 'Útěk', null, 'Prázdná', 'Bez názvu']);
  eq('groups: the act\'s first card lies after its sequence', groupBySequence(b, 0, [c6]).map((g) => [g.id, g.beats.length]), [[null, 1]]);
  removeSequence(b, q3);

  // Resizing / adding acts never rewrites a sequence (anchored to its act); the cards stay in it.
  const before = JSON.stringify(b.canvas.seq);
  resizeAct(b, 0, 40); // act1 grows by 15 -> act2 and its cards move by 15
  addAct(b, 0, 10); // an act after act1 -> later cards move by 10
  eq('resize / add an act: sequences unchanged, cards still in theirs', [JSON.stringify(b.canvas.seq) === before, [c2, c3, c5].map((c) => seqOfBeat(b, c))], [true, [q1, q1, q2]]);
  // A shortened act clips its sequences; one beyond the end is "outside" and comes back.
  const i2 = b.acts.findIndex((a) => a.id === 'act2');
  resizeAct(b, i2, 18); // q1 5–15 fits, q2 starts at 20
  const rs = seqRanges(b);
  eq('a shortened act: clipped, the one beyond its end outside', rs.map((r) => [r.id === q1, r.end - r.start, r.outside]), [[true, 10, false], [false, 0, true]]);
  resizeAct(b, i2, 50);
  eq('… and back when the act grows again', seqRanges(b).every((r) => !r.outside), true);
  // Removing an act removes its sequences.
  removeAct(b, i2);
  eq('removing an act removes its sequences', b.canvas.seq, {});
  const t = board();
  addSequence(t, 'act1', 0, 5);
  applyTemplate(t, STRUCTURE_TEMPLATES[0]);
  eq('a structure template (new acts) removes the old acts\' sequences', t.canvas.seq, {});
  const u = board();
  delete u.canvas.seq;
  eq('unknown section: removing an act keeps it unknown', (removeAct(u, 0), 'seq' in u.canvas), false);
  const w = board();
  delete w.canvas.seq;
  eq('unknown section: a refused add (act gone, beyond the act) keeps it unknown', [addSequence(w, 'gone', 0, 5), addSequence(w, w.acts[0].id, 999, 5), 'seq' in w.canvas], [null, null, false]);
  eq('unknown section (a file of an older app): the first sequence makes it known', [typeof addSequence(u, u.acts[0].id, 0, 5), Object.keys(u.canvas.seq ?? {}).length], ['string', 1]);
}

// ---- own edits never overlap
{
  const b = board();
  const a = addSequence(b, 'act2', 10, 10)!; // 10–20 in act2
  eq('add inside another sequence: refused', addSequence(b, 'act2', 15, 5), null);
  const c = addSequence(b, 'act2', 5, 10)!; // gap 0–10 -> clipped to 5–10
  eq('add before one: clipped to the free gap', b.canvas.seq![c], { a: 'act2', s: 5, l: 5 });
  eq('add at the act\'s end: clipped to the act', [addSequence(b, 'act2', 48, 10), Object.values(b.canvas.seq!).find((q) => q.s === 48)?.l], [Object.keys(b.canvas.seq!).find((k) => b.canvas.seq![k].s === 48), 2]);
  eq('add with less than the minimum left: refused', addSequence(b, 'act2', 49.8, 10), null);
  eq('freeGap: around a time, null inside a sequence or beyond the act', [freeGap(b, 'act2', 22), freeGap(b, 'act2', 12), freeGap(b, 'act2', 60), freeGap(b, 'gone', 1)], [[20, 48], null, null, null]);
  eq('move right into a neighbour: stops at its start', [setSeqSpan(b, a, 40, 10), b.canvas.seq![a]], [true, { a: 'act2', s: 38, l: 10 }]);
  eq('grow over a neighbour: stops at it (nothing to grow here)', [setSeqSpan(b, a, 38, 30), b.canvas.seq![a].l], [false, 10]);
  eq('shrink, then grow up to the neighbour', [setSeqSpan(b, a, 38, 4), setSeqSpan(b, a, 38, 30), b.canvas.seq![a].l], [true, true, 10]);
  eq('move left past the neighbour before: stops at its end', [setSeqSpan(b, c, -5, 5), b.canvas.seq![c].s], [true, 0]);
  eq('no change -> false', setSeqSpan(b, c, 0, 5), false);
  eq('shorter than the minimum -> the minimum', [setSeqSpan(b, c, 0, 0.1), b.canvas.seq![c].l], [true, 0.5]);
  eq('rename: cleaned, empty = no name; no change -> false', [renameSequence(b, a, '  Honička '), b.canvas.seq![a].n, renameSequence(b, a, 'Honička'), renameSequence(b, a, ''), 'n' in b.canvas.seq![a]], [true, 'Honička', false, true, false]);
  eq('unknown ids: nothing', [setSeqSpan(b, 'x', 0, 1), renameSequence(b, 'x', 'a'), removeSequence(b, 'x'), removeSequence(b, '__proto__')], [false, false, false, false]);
  // A sequence past the end of a shortened act (act 25 min, the sequence 20–30): a step towards the end
  // never moves it back nor cuts it; a step back moves / shrinks it (#253 G4).
  const k = board();
  k.canvas.seq = { k1: { a: 'act1', s: 20, l: 10 } };
  eq('clipped: move later -> nothing (not back to 15)', [setSeqSpan(k, 'k1', 20.5, 10), k.canvas.seq.k1], [false, { a: 'act1', s: 20, l: 10 }]);
  eq('clipped: lengthen -> nothing (not cut to 5)', [setSeqSpan(k, 'k1', 20, 10.5), k.canvas.seq.k1], [false, { a: 'act1', s: 20, l: 10 }]);
  eq('clipped: move earlier keeps the length', [setSeqSpan(k, 'k1', 19.5, 10), k.canvas.seq.k1], [true, { a: 'act1', s: 19.5, l: 10 }]);
  eq('clipped: shorten by a step', [setSeqSpan(k, 'k1', 19.5, 9.5), k.canvas.seq.k1.l], [true, 9.5]);
  eq('clipped: a start typed past the act stops before its end', [setSeqSpan(k, 'k1', 40, 9.5), k.canvas.seq.k1.s], [false, 19.5]);
  eq('inside the act: a move stops where the end meets the act\'s end', [setSeqSpan(k, 'k1', 0, 5), setSeqSpan(k, 'k1', 30, 5), k.canvas.seq.k1], [true, true, { a: 'act1', s: 20, l: 5 }]);
  eq('inside the act: lengthen stops at the act\'s end', [setSeqSpan(k, 'k1', 20, 99), k.canvas.seq.k1.l], [false, 5]);
  const full = board();
  for (let i = 0; i < SEQ_MAX; i++) full.canvas.seq!['f' + i] = { a: 'act3', s: 0, l: 0.5 };
  eq('add at the limit (200): refused', [addSequence(full, 'act1', 0, 5), Object.keys(full.canvas.seq!).length === SEQ_MAX], [null, true]);
  // An overlap made by two people at once: kept, marked; the earlier one gets the card.
  const o = board();
  o.canvas.seq = { x1: { a: 'act1', s: 0, l: 10 }, x2: { a: 'act1', s: 5, l: 10 } };
  const card = newBeat(o, 'lane1', 7);
  eq('concurrent overlap: marked, the card in the earlier one', [seqRanges(o).map((r) => r.overlap), seqOfBeat(o, card)], [[true, true], 'x1']);
  eq('an edit of an overlapping one is not blocked by it (fixed by hand)', [setSeqSpan(o, 'x2', 10, 10), seqRanges(o).map((r) => r.overlap)], [true, [false, false]]);
}

// ---- Zpět / Znovu (one step per operation; never a colleague's work)
{
  const b = board();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const step = (fn: () => void) => {
    h.record();
    fn();
    h.commit(boardEntries(b));
  };
  let id = '';
  step(() => (id = addSequence(b, 'act1', 2, 5, 'A')!));
  step(() => setSeqSpan(b, id, 4, 6));
  step(() => renameSequence(b, id, 'B'));
  step(() => removeSequence(b, id));
  const states: string[] = [];
  for (let i = 0; i < 4; i++) {
    h.undo(b);
    states.push(stableStringify(b.canvas.seq));
  }
  eq('each operation is one step of Zpět', states, [`{"${id}":{"a":"act1","l":6,"n":"B","s":4}}`, `{"${id}":{"a":"act1","l":6,"n":"A","s":4}}`, `{"${id}":{"a":"act1","l":5,"n":"A","s":2}}`, '{}']);
  for (let i = 0; i < 4; i++) h.redo(b);
  eq('Znovu brings every step back', b.canvas.seq, {});
  // Removing an act with its sequences: one step, undone together.
  const r = board();
  const hr = new BoardHistory(100);
  hr.reset(boardEntries(r));
  const sid = addSequence(r, 'act2', 1, 3, 'S')!;
  hr.commit(boardEntries(r));
  hr.record();
  removeAct(r, 1);
  hr.commit(boardEntries(r));
  hr.undo(r);
  eq('undo „remove act“ brings the act and its sequence back', [r.acts.map((a) => a.id), r.canvas.seq?.[sid]?.n], [['act1', 'act2', 'act3'], 'S']);
  // Undo of „add act“ after a colleague put a sequence into it: the act stays (D-057).
  const c = board();
  const hc = new BoardHistory(100);
  hc.reset(boardEntries(c));
  hc.record();
  const na = addAct(c, 2, 10);
  hc.commit(boardEntries(c));
  addSequence(c, na.id, 1, 3, 'Kolegova');
  hc.external(boardEntries(c));
  const res = hc.undo(c);
  eq('undo „add act“ with a colleague\'s sequence in it: the act and the sequence stay', [c.acts.some((a) => a.id === na.id), Object.values(c.canvas.seq!).map((q) => q.n), (res?.skipped ?? 0) > 0], [true, ['Kolegova'], true]);
  // A colleague renamed it meanwhile: the step is skipped.
  const k = board();
  const hk = new BoardHistory(100);
  hk.reset(boardEntries(k));
  hk.record();
  const kid = addSequence(k, 'act1', 0, 5, 'Moje')!;
  hk.commit(boardEntries(k));
  renameSequence(k, kid, 'Kolegy');
  hk.external(boardEntries(k));
  eq('undo after a colleague renamed it: left alone', [hk.undo(k)?.skipped, k.canvas.seq![kid].n], [1, 'Kolegy']);
  // applyEntries never puts a sequence into an act that is gone, never makes an unknown section known.
  const g = board();
  applyEntries(g, new Map([['seq:z', JSON.stringify({ a: 'gone', s: 0, l: 1 })]]));
  const unk = board();
  delete unk.canvas.seq;
  applyEntries(unk, new Map([['seq:z', undefined]]));
  eq('applyEntries: not into a missing act; a removal keeps an unknown section unknown', [g.canvas.seq, 'seq' in unk.canvas], [{}, false]);
}

// ---- the shared document
const project = (): Project => newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]);
const ids = (doc: Y.Doc) => Object.fromEntries([...doc.getMap<string>('bseq').entries()].sort());
{
  const a = new SyncEngine();
  const pa = project();
  a.seed(pa);
  const q = addSequence(pa.beatBoard, 'act2', 1, 4, 'Útěk')!;
  a.pushData(pa);
  eq('a sequence is its own item; the document\'s write level the format number (D-185)', [ids(a.doc), a.doc.getMap('f').get('rw')], [{ [q]: '{"a":"act2","l":4,"n":"Útěk","s":1}' }, String(APP_LEVEL)]);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pb = b.read(project());
  eq('the other client reads it', pb.beatBoard.canvas.seq, { [q]: { a: 'act2', s: 1, l: 4, n: 'Útěk' } });
  // Concurrent edits of different sequences both survive.
  const q2 = addSequence(pb.beatBoard, 'act3', 0, 2, 'B')!;
  b.pushData(pb);
  renameSequence(pa.beatBoard, q, 'Útěk z města');
  a.pushData(pa);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('concurrent edits of different sequences: both kept', [a.read(pa).beatBoard.canvas.seq, stableStringify(b.read(pb).beatBoard.canvas.seq) === stableStringify(a.read(pa).beatBoard.canvas.seq)], [{ [q]: { a: 'act2', s: 1, l: 4, n: 'Útěk z města' }, [q2]: { a: 'act3', s: 0, l: 2, n: 'B' } }, true]);
  // Deleting an act deletes its sequences in the document.
  const ra = a.read(pa);
  removeAct(ra.beatBoard, 1);
  a.pushData(ra);
  eq('deleting an act deletes its sequences from the document', Object.keys(ids(a.doc)), [q2]);
  // An unknown section (a file of an older app loaded) deletes nothing – except the sequences of an act it deletes.
  const c = new SyncEngine();
  const pc = project();
  c.seed(pc);
  addSequence(pc.beatBoard, 'act1', 0, 2, 'X');
  const qy = addSequence(pc.beatBoard, 'act2', 0, 2, 'Y')!;
  c.pushData(pc);
  const unk = c.read(pc);
  delete unk.beatBoard.canvas.seq;
  c.pushData(unk);
  eq('unknown section: nothing deleted', Object.keys(ids(c.doc)).length, 2);
  removeAct(unk.beatBoard, 0);
  c.pushData(unk);
  eq('unknown section: an act it deletes takes its sequences along (only those)', Object.keys(ids(c.doc)), [qy]);
}
// The app before (level 5): a document with sequences is read-only for it; one without is not.
{
  const a = new SyncEngine();
  const pa = project();
  a.seed(pa);
  const plain = new EngineV5();
  Y.applyUpdate(plain.doc, Y.encodeStateAsUpdate(a.doc));
  addSequence(pa.beatBoard, 'act1', 0, 3, 'S');
  a.pushData(pa);
  const old = new EngineV5();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the app before sees a write level above its own (read-only, #140)', [old.writeLevel(), old.writeLevel() > caps5.APP_LEVEL], [APP_LEVEL, true]);
  // Even if it wrote (it may not): renaming an act never touches the sequence items.
  const po = old.read(v5.newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]));
  po.beatBoard.acts[0].name = 'Přejmenovaný';
  old.pushData(po);
  eq('an older client rewriting an act leaves the sequence items alone', Object.values(ids(old.doc)), ['{"a":"act1","l":3,"s":0}'.replace('"l":3', '"l":3,"n":"S"')]);
}

// ---- files: merge, conflicts, write level
{
  const base = normalizeProject(clone(project()));
  base.rev = { updatedAt: 1, version: 1, lv: 6, rw: 5 };
  const local = clone(base);
  const remote = clone(base);
  const ql = addSequence(local.beatBoard, 'act1', 0, 5, 'Místní')!;
  const qr = addSequence(remote.beatBoard, 'act2', 0, 5, 'Vzdálená')!;
  remote.rev = { updatedAt: 2, version: 2, lv: 6, rw: 5 }; // the merge itself must raise the level
  const m = merge3(base, local, remote).project;
  eq('merge: sequences added on both sides both kept; written at the format number', [Object.keys(m.beatBoard.canvas.seq!).sort(), m.rev?.rw], [[ql, qr].sort(), APP_LEVEL]);
  // The same sequence renamed on both sides: reported like an act's name, the local name kept.
  const b2 = clone(m);
  const l2 = clone(m);
  const r2 = clone(m);
  renameSequence(l2.beatBoard, ql, 'Moje');
  renameSequence(r2.beatBoard, ql, 'Jejich');
  r2.rev = { ...r2.rev!, version: 9, updatedAt: 9 };
  const mr = merge3(b2, l2, r2);
  const rec = mr.report.found.find((c) => c.place?.col === 'bseq');
  eq('merge: a name edited on both sides -> a conflict record, the local name kept', [mr.project.beatBoard.canvas.seq![ql].n, rec?.place?.item, rec ? placeLabel(mr.project, rec) : ''], ['Moje', ql, 'Sekvence „Moje“ · název']);
  // The other side saved without the section (an older app): nothing of ours is lost.
  const older = clone(m);
  delete (older.beatBoard.canvas as { seq?: unknown }).seq;
  older.rev = { updatedAt: 5, version: 5, lv: 5, rw: 5 };
  const mo = merge3(m, m, older).project;
  eq('merge: the other side without the section keeps ours', Object.keys(mo.beatBoard.canvas.seq!).length, 2);
  const none = clone(base);
  delete (none.beatBoard.canvas as { seq?: unknown }).seq;
  eq('merge: a section neither side knows stays unknown', 'seq' in merge3(none, none, clone(none)).project.beatBoard.canvas, false);
  eq('merge: merging the result again changes nothing', stableStringify(projectEntries(merge3(m, m, m).project)) === stableStringify(projectEntries(m)), true);
  // Saving: a project with a sequence gets rw 6 – the app before opens it read-only.
  const saved = JSON.stringify({ ...m, rev: nextRev(m) });
  eq('a saved project with a sequence: the format number, read-only for the app before', [JSON.parse(saved).rev.rw, caps5.tooNewJson(saved), contentLevel(m)], [APP_LEVEL, true, APP_LEVEL]);
  const plain = JSON.stringify({ ...base, rev: nextRev(base) });
  eq('without sequences: the format number too – read-only for the app before (D-185)', [JSON.parse(plain).rev.rw, caps5.tooNewJson(plain)], [APP_LEVEL, true]);
}

// ---- nothing lost after a restart: the saved file (JSON) and read again = the same sequences
{
  const p = project();
  const q = addSequence(p.beatBoard, 'act2', 2.5, 7, 'Útěk')!;
  const file = JSON.stringify({ ...p, rev: nextRev(p) });
  const back = normalizeProject(JSON.parse(file));
  eq('saved and opened again: the sequence is there, the same', back.beatBoard.canvas.seq, { [q]: { a: 'act2', s: 2.5, l: 7, n: 'Útěk' } });
  eq('… and the project stays at the format number', back.rev?.rw, APP_LEVEL);
}

// ---- G4: a project the app before saved (no section) gets sequences; copies written without a new stamp
{
  const old = normalizeProject(JSON.parse(JSON.stringify({ ...v5.newProject([{ id: 's1', type: 'scene', text: 'INT. A - DEN' }]), rev: { updatedAt: 1, version: 1, lv: 5, rw: 5 } })));
  eq('a file of the app before: no section (unknown)', 'seq' in old.beatBoard.canvas, false);
  const q = addSequence(old.beatBoard, 'act1', 0, 4, 'Nová')!;
  const saved = JSON.stringify({ ...old, rev: nextRev(old) });
  eq('… a sequence added, saved: in the file, rw 6, read-only for the app before', [JSON.parse(saved).beatBoard.canvas.seq[q].n, JSON.parse(saved).rev.rw, caps5.tooNewJson(saved)], ['Nová', APP_LEVEL, true]);
  const copy = JSON.stringify({ ...old, rev: copyRev(old) });
  eq('a copy (download, conflict copy, version): the format number with a sequence and without', [caps5.tooNewJson(copy), copyRev(project())?.rw], [true, APP_LEVEL]);
  const src = (f: string) => readProjectFile(`src/${f}`);
  eq('the copies use it: web „Uložit jako“, conflict copy, versions', [/p\.rev = copyRev\(p\)/.test(src('store.ts')), /copy\.rev = copyRev\(copy\)/.test(src('main.ts')), /const rev = copyRev\(p\)/.test(src('main.ts'))], [true, true, true]);
}

// ---- the outline takes the sequences
{
  const p = project();
  const bb = p.beatBoard;
  addSequence(bb, 'act2', 5, 10, 'Útěk');
  newBeat(bb, 'lane1', 26, { title: 'Před' });
  newBeat(bb, 'lane1', 31, { title: 'V útěku' });
  newBeat(bb, 'lane1', 50, { title: 'Po' });
  const o = buildOutline(p, getScenes(p.blocks));
  eq('outline: sequence heading with its cards, the rest directly under the act', o.acts[1].sequences.map((s) => [s.name, s.beats.map((b) => b.title)]), [[null, ['Před']], ['Útěk', ['V útěku']], [null, ['Po']]]);
  eq('outline text: the sequence heading', outlineText(o).includes('  SEKVENCE: Útěk\n\n    • V útěku'), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
