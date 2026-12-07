// Undo / redo of the Beat Board by items (D-057): a step reverts only what it changed and never
// a collaborator's change made in the meantime; comments are not undone.
import { applyEntries, boardEntries, BoardHistory } from '../src/boardhistory';
import { applySharedBoard, deleteBeats, newBeat, removeLane, resizeAct, setCardTypes } from '../src/story';
import { emptyBoard, BeatBoardData } from '../src/types';
import { stableStringify } from '../src/cloud/engine';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
// The order of the beats array carries no meaning (the views and the sync sort beats by time).
const S = (b: BeatBoardData) => stableStringify({ ...b, beats: [...b.beats].sort((x, y) => (x.id < y.id ? -1 : 1)), view: null });

/** A board with a history, like BeatBoard uses it: record() before, commit() after a change. */
function setup() {
  const b = emptyBoard();
  newBeat(b, 'lane1', 1, { title: 'X' });
  newBeat(b, 'lane2', 2, { title: 'Y' });
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const [X, Y] = b.beats.map((x) => x.id);
  const change = (f: () => void, tag = '', now?: number) => {
    h.record(tag, now);
    f();
    h.commit(boardEntries(b));
  };
  /** A collaborator's change: the data is replaced with new objects (applySharedBoard). */
  const remote = (f: (c: BeatBoardData) => void) => {
    const c = clone(b);
    f(c);
    applySharedBoard(b, c);
    h.external(boardEntries(b));
  };
  const beat = (id: string) => b.beats.find((x) => x.id === id);
  return { b, h, X, Y, change, remote, beat };
}

// Plain undo / redo restore exactly
{
  const { b, h, X, change, beat } = setup();
  const s0 = S(b);
  change(() => (beat(X)!.title = 'X2'));
  change(() => (b.canvas.pos![X] = { x: 10, y: 20 }));
  change(() => setCardTypes(b, [X], 'turn'));
  const s3 = S(b);
  h.undo(b);
  h.undo(b);
  h.undo(b);
  eq('3x undo -> board byte-identical to the start', S(b), s0);
  h.redo(b);
  h.redo(b);
  h.redo(b);
  eq('3x redo -> byte-identical to the end', S(b), s3);
}

// A collaborator's change in between is never reverted (E1)
{
  const { b, h, X, Y, change, remote, beat } = setup();
  change(() => (beat(X)!.start = 10));
  remote((c) => {
    c.beats.find((x) => x.id === Y)!.title = 'Y od kolegy';
    newBeat(c, 'lane1', 50, { title: 'Nový od kolegy' });
  });
  const r = h.undo(b);
  eq('undo reverts my move only; the colleague’s edit and new beat stay', [beat(X)!.start, beat(Y)!.title, b.beats.some((x) => x.title === 'Nový od kolegy'), r], [1, 'Y od kolegy', true, { applied: 1, skipped: 0 }]);
}
{
  const { b, h, X, change, remote, beat } = setup();
  change(() => (b.canvas.pos![X] = { x: 100, y: 0 }));
  remote((c) => (c.canvas.pos![X] = { x: 300, y: 0 }));
  const r = h.undo(b);
  eq('undo skips a card the colleague moved since (current != after)', [b.canvas.pos![X], r], [{ x: 300, y: 0 }, { applied: 0, skipped: 1 }]);
  void beat;
}
{
  const { b, h, X, change } = setup();
  change(() => (b.canvas.pos![X] = { x: 100, y: 0 }));
  h.undo(b);
  eq('undo of a first placement -> back to the automatic layout (no position)', X in b.canvas.pos!, false);
}

// Comments are not undone (E2), but come back with a deleted beat
{
  const { b, h, X, Y, change, beat } = setup();
  change(() => (beat(X)!.title = 'X2'));
  beat(Y)!.comments.push({ id: 'c1', author: 'Eva', text: 'komentář', created: '' });
  h.absorb(boardEntries(b));
  h.undo(b);
  eq('undo after a new comment keeps the comment', [beat(X)!.title, beat(Y)!.comments.length], ['X', 1]);
  b.canvas.pos![Y] = { x: 5, y: 5 };
  setCardTypes(b, [Y], 'note');
  b.beats.find((x) => x.id === Y)!.image = 'data:image/png;base64,AAAA';
  h.absorb(boardEntries(b));
  change(() => deleteBeats(b, [Y]));
  eq('deleted', [beat(Y), b.canvas.pos![Y], b.canvas.type![Y]], [undefined, undefined, undefined]);
  h.undo(b);
  eq('undo of a delete brings the beat back with comments, image, position and type', [beat(Y)?.comments.length, beat(Y)?.image, b.canvas.pos![Y], b.canvas.type![Y]], [1, 'data:image/png;base64,AAAA', { x: 5, y: 5 }, 'note']);
}

// One text-editing session / arrow series = one step
{
  const { b, h, X, beat } = setup();
  h.record();
  for (const t of ['X', 'Xa', 'Xab', 'Xabc']) {
    beat(X)!.title = t;
    h.commit(boardEntries(b));
  }
  h.undo(b);
  eq('typing (one record, many commits) = one undo step', beat(X)!.title, 'X');
}
{
  const { b, h, X, change, beat } = setup();
  change(() => (beat(X)!.start += 0.5), 'arrow', 1000);
  change(() => (beat(X)!.start += 0.5), 'arrow', 1200);
  change(() => (beat(X)!.start += 0.5), 'arrow', 1400);
  change(() => (beat(X)!.start += 0.5), 'arrow', 2000);
  h.undo(b);
  eq('arrows within 500 ms = one step; a pause starts a new one', beat(X)!.start, 2.5);
  h.undo(b);
  eq('…and the earlier series is one step', beat(X)!.start, 1);
}

// Untagged changes are separate steps even within 500 ms; a step's comment change is not undone
{
  const { b, h, X, change, beat } = setup();
  change(() => (beat(X)!.title = 'A'), '', 1000);
  change(() => (beat(X)!.title = 'B'), '', 1100);
  h.undo(b);
  eq('two different (untagged) changes within 500 ms are two undo steps', beat(X)!.title, 'A');
}
{
  const { b, h, X, change, beat } = setup();
  change(() => {
    beat(X)!.title = 'X2';
    beat(X)!.comments.push({ id: 'cc', author: 'Eva', text: 'zůstane', created: '' });
  });
  h.undo(b);
  eq('a comment added in the same step is not undone (only the title)', [beat(X)!.title, beat(X)!.comments.length], ['X', 1]);
}
{
  const b = emptyBoard();
  const h = new BoardHistory(2);
  h.reset(boardEntries(b));
  for (const t of ['a', 'b', 'c']) {
    h.record();
    newBeat(b, 'lane1', 1, { title: t });
    h.commit(boardEntries(b));
  }
  eq('the history keeps at most `limit` steps', [h.undo(b) !== null, h.undo(b) !== null, h.undo(b)], [true, true, null]);
}

// Structure: lanes, acts, order; removing a lane with its beats
{
  const { b, h, X, change } = setup();
  b.canvas.pos![X] = { x: 1, y: 1 };
  h.absorb(boardEntries(b));
  const s0 = S(b);
  change(() => removeLane(b, 'lane1', null));
  change(() => b.lanes.reverse());
  change(() => resizeAct(b, 0, 40));
  h.undo(b);
  h.undo(b);
  h.undo(b);
  eq('lane removal with beats, lane order, act resize: all undone byte-identically', S(b), s0);
}
{
  const { b, h, change, remote } = setup();
  change(() => b.lanes.reverse());
  remote((c) => c.lanes.push({ id: 'lnew', name: 'Nová', color: '#000000' }));
  h.undo(b);
  eq('order change undone only if nobody changed the order since (colleague added a lane)', [b.lanes.map((l) => l.id).includes('lnew'), b.lanes.length], [true, 4]);
}

// A drag in progress when collaborators' changes arrive (BeatBoard: beforeExternal = commit, then
// external(…, gesture running)): the drag stays one step, their changes are never part of it
{
  const { b, h, X, Y, beat } = setup();
  h.record();
  beat(X)!.start = 30; // drag in progress (the timeline changes the data while moving)
  h.commit(boardEntries(b)); // beforeExternal()
  const c = clone(b);
  c.beats.find((x) => x.id === Y)!.title = 'od kolegy';
  newBeat(c, 'lane3', 60, { title: 'Nový od kolegy' });
  applySharedBoard(b, c);
  h.external(boardEntries(b), true);
  beat(X)!.start = 40; // the drag goes on
  h.commit(boardEntries(b)); // pointer up
  h.undo(b);
  eq('drag across a remote change: one undo reverts the whole drag, keeps the colleague’s edit and new beat', [beat(X)!.start, beat(Y)!.title, b.beats.some((x) => x.title === 'Nový od kolegy')], [1, 'od kolegy', true]);
}
{
  // Resizing an act shifts every later beat; a colleague edits one of them meanwhile.
  const { b, h, Y, beat } = setup();
  beat(Y)!.start = 30;
  h.absorb(boardEntries(b));
  h.record();
  resizeAct(b, 0, 30); // act drag in progress: Y moves to 35
  h.commit(boardEntries(b));
  const c = clone(b);
  newBeat(c, 'lane1', 80, { title: 'N' });
  applySharedBoard(b, c);
  h.external(boardEntries(b), true);
  resizeAct(b, 0, 32);
  h.commit(boardEntries(b));
  h.undo(b);
  eq('act drag across a colleague’s new beat: undo restores the act and Y, the new beat stays', [b.acts[0].length, beat(Y)!.start, b.beats.some((x) => x.title === 'N')], [25, 30, true]);
}

// Undoing the creation of a beat that got a discussion / was moved by a colleague meanwhile: kept
{
  const { b, h, change } = setup();
  let id = '';
  change(() => (id = newBeat(b, 'lane1', 5, { title: 'Nová' }).id));
  b.beats.find((x) => x.id === id)!.comments.push({ id: 'c9', author: 'Jan', text: 'důležité', created: '' });
  h.absorb(boardEntries(b)); // comments are not undoable
  const r = h.undo(b);
  eq('undo of creating a beat that has a discussion now: the beat and the discussion stay', [b.beats.find((x) => x.id === id)?.comments.length, r!.skipped > 0], [1, true]);
}
{
  const { b, h, change, remote } = setup();
  let id = '';
  change(() => (id = newBeat(b, 'lane1', 5).id));
  remote((c) => (c.canvas.pos![id] = { x: 77, y: 7 }));
  h.undo(b);
  eq('undo of creating a beat a colleague placed on the canvas meanwhile: kept with the position', [b.beats.some((x) => x.id === id), b.canvas.pos![id]], [true, { x: 77, y: 7 }]);
}
{
  const { b, h, X, change } = setup();
  change(() => deleteBeats(b, [X]));
  h.undo(b); // back
  h.redo(b); // deleted again – nothing changed in between
  eq('redo of a delete with nothing changed in between deletes again', b.beats.some((x) => x.id === X), false);
  h.undo(b);
  b.beats.find((x) => x.id === X)!.comments.push({ id: 'c1', author: 'Eva', text: 'nový', created: '' });
  h.absorb(boardEntries(b));
  const r = h.redo(b);
  eq('redo of a delete after a new comment: the beat stays', [b.beats.some((x) => x.id === X), r!.skipped > 0], [true, true]);
}

// redo is dropped by a new change; undo with nothing to undo
{
  const { b, h, X, change, beat } = setup();
  change(() => (beat(X)!.title = 'A'));
  h.undo(b);
  change(() => (beat(X)!.title = 'B'));
  eq('a new change clears redo', [h.redo(b), beat(X)!.title], [null, 'B']);
  const e = new BoardHistory();
  e.reset(boardEntries(emptyBoard()));
  eq('undo with an empty history', e.undo(emptyBoard()), null);
}

// applyEntries never writes prototype keys / positions of missing beats
{
  const b = emptyBoard();
  applyEntries(b, new Map([['pos:__proto__', '{"x":1,"y":1}'], ['pos:ghost', '{"x":1,"y":1}'], ['type:constructor', 'turn']]));
  eq('applyEntries: no prototype keys, no orphans', [Object.keys(b.canvas.pos!), Object.keys(b.canvas.type!), ({} as Record<string, unknown>).x], [[], [], undefined]);
}

// D-090 (4): while the canvas is locked, a step changing a position or a type is refused and kept;
// steps without the canvas go through; once unlocked, the kept step can be undone
{
  const { b, h, X, change, beat } = setup();
  const frozen = (k: string) => k.startsWith('pos:') || k.startsWith('type:');
  change(() => (b.canvas.pos![X] = { x: 40, y: 4 }));
  change(() => (beat(X)!.title = 'nový'));
  const r1 = h.undo(b, frozen);
  eq('locked: the title step (no canvas entry) is undone', [r1, beat(X)!.title], [{ applied: 1, skipped: 0 }, 'X']);
  const r2 = h.undo(b, frozen);
  eq('locked: the move step is refused, nothing changed, still undoable', [r2, b.canvas.pos![X], h.canUndo], [{ applied: 0, skipped: 0, refused: true }, { x: 40, y: 4 }, true]);
  const r3 = h.redo(b, frozen);
  eq('locked: redo of the title step (no canvas entry) goes through', [r3?.applied, beat(X)!.title], [1, 'nový']);
  h.undo(b, frozen);
  const r4 = h.undo(b);
  eq('unlocked: the kept move step is undone now', [r4?.applied, X in b.canvas.pos!], [1, false]);
  const r5 = h.redo(b, frozen);
  eq('locked: redo of the move step is refused and kept', [r5, X in b.canvas.pos!, h.canRedo], [{ applied: 0, skipped: 0, refused: true }, false, true]);
}
// D-090 (4): deleting stays allowed on the locked canvas – and so does undoing it: the card comes back
// with its own position and type (no other card's entry is touched)
{
  const { b, h, X, Y, change, beat } = setup();
  const frozen = (k: string) => k.startsWith('pos:') || k.startsWith('type:');
  b.canvas.pos![X] = { x: 7, y: 7 };
  b.canvas.pos![Y] = { x: 9, y: 9 };
  b.canvas.type![X] = 'note';
  h.reset(boardEntries(b));
  change(() => deleteBeats(b, [X]));
  eq('locked + deleted: card, position and type gone', [!!beat(X), X in b.canvas.pos!, X in b.canvas.type!], [false, false, false]);
  const r = h.undo(b, frozen);
  eq('locked: undo of the deletion brings the card back with its position and type', [r?.refused, !!beat(X), b.canvas.pos![X], b.canvas.type![X], b.canvas.pos![Y]], [undefined, true, { x: 7, y: 7 }, 'note', { x: 9, y: 9 }]);
  const r2 = h.redo(b, frozen);
  eq('locked: redo of the deletion goes through too', [r2?.refused, !!beat(X), X in b.canvas.pos!], [undefined, false, false]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
