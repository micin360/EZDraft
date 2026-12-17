// Causal links of the Beat Board (stage 2, D-110 / D-111): commands, validation, sync, history, merge.
import * as Y from 'yjs';
import {
  addLink,
  chainOf,
  cleanLabel,
  edgePoint,
  hasLinks,
  LINK_LABEL_MAX,
  linkLine,
  linksOfBeat,
  looseEnds,
  OPEN_STUB,
  removeLink,
  reverseLink,
  setLinkKind,
  setLinkLabel,
  setLinkTarget,
  shownLinks,
  timeConflict,
} from '../src/links';
import { deleteBeats, newBeat } from '../src/story';
import { BeatBoardData, cleanLink, emptyBoard, newProject, normalizeProject, Project } from '../src/types';
import { applyEntries, boardEntries, BoardHistory } from '../src/boardhistory';
import { SyncEngine, LOCAL_ORIGIN, REMOTE_ORIGIN } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/** A board with three cards A (1 min), B (5 min), C (9 min). */
function board(): { b: BeatBoardData; A: string; B: string; C: string } {
  const b = emptyBoard();
  const A = newBeat(b, 'lane1', 1, { title: 'A' }).id;
  const B = newBeat(b, 'lane1', 5, { title: 'B' }).id;
  const C = newBeat(b, 'lane2', 9, { title: 'C' }).id;
  return { b, A, B, C };
}

// ------------------------------------------------------------------ commands
{
  const { b, A, B, C } = board();
  const k1 = addLink(b, A, B, 'cause', '  vede   k  ');
  eq('add: cause link stored without a kind, label cleaned', k1 && b.canvas.links![k1], { f: A, t: B, l: 'vede k' });
  eq('add: the same link again -> null', addLink(b, A, B, 'cause'), null);
  eq('add: a link to itself -> null', addLink(b, A, A, 'cause'), null);
  eq('add: a missing card -> null', [addLink(b, A, 'nope', 'cause'), addLink(b, 'nope', A, 'cause')], [null, null]);
  eq('add: a cause without an effect -> null', addLink(b, A, undefined, 'cause'), null);
  const k2 = addLink(b, A, B, 'setup');
  eq('add: the same cards with another kind is another link', !!k2 && k2 !== k1, true);
  const open = addLink(b, C, undefined, 'setup')!;
  eq('add: an open setup (no payoff)', b.canvas.links![open], { f: C, k: 'setup' });
  eq('loose ends: the open setup', looseEnds(b).map((l) => l.id), [open]);
  const closed = addLink(b, C, A, 'setup');
  eq('add: a setup to a payoff closes the open setup of that card (no new link)', [closed, b.canvas.links![open]], [open, { f: C, k: 'setup', t: A }]);
  eq('loose ends: none left', looseEnds(b).length, 0);
  const g = linksOfBeat(b, A);
  eq('links of a card by role', [g.leadsTo.length, g.comesFrom.length, g.setsUp.length, g.paysOff.length], [1, 0, 1, 1]);
  eq('time conflict: payoff (A at 1) before its setup (C at 9)', timeConflict(b, shownLinks(b).find((l) => l.id === open)!), true);
  eq('time conflict: effect after its cause -> none', timeConflict(b, shownLinks(b).find((l) => l.id === k1)!), false);

  eq('label: cut to the limit', [setLinkLabel(b, k1!, 'x'.repeat(100)), b.canvas.links![k1!].l!.length], [true, LINK_LABEL_MAX]);
  // The label is what validation keeps (no space at the end after the cut, never half an emoji).
  const spaced = 'a'.repeat(59) + ' b';
  const emoji = 'a'.repeat(59) + '😀😀';
  eq('label: no space at the end after the cut', cleanLabel(spaced), 'a'.repeat(59));
  eq('label: an emoji is never cut in half', cleanLabel(emoji), 'a'.repeat(59) + '😀');
  const ids1 = new Set([A, B]);
  eq('label: validation keeps the same label', [cleanLink({ f: A, t: B, l: spaced }, ids1)?.l, cleanLink({ f: A, t: B, l: emoji }, ids1)?.l], [cleanLabel(spaced), cleanLabel(emoji)]);
  setLinkLabel(b, k1!, '   ');
  eq('label: empty -> removed', 'l' in b.canvas.links![k1!], false);
  eq('reverse: swaps the cards', [reverseLink(b, k1!), b.canvas.links![k1!]], [true, { f: B, t: A }]);
  eq('kind: setup <-> cause', [setLinkKind(b, k1!, 'setup'), b.canvas.links![k1!].k, setLinkKind(b, k1!, 'cause'), 'k' in b.canvas.links![k1!]], [true, 'setup', true, false]);
  const open2 = addLink(b, B, undefined, 'setup')!;
  eq('kind: an open setup cannot become a cause; it cannot be reversed', [setLinkKind(b, open2, 'cause'), reverseLink(b, open2)], [false, false]);
  eq('target: an open setup gets its payoff; not itself', [setLinkTarget(b, open2, B), setLinkTarget(b, open2, C), b.canvas.links![open2].t], [false, true, C]);
  eq('remove', [removeLink(b, open2), open2 in b.canvas.links!, removeLink(b, open2)], [true, false, false]);
  // A change never makes a second copy of a shown link (it would hide one and bring it back later).
  const ab = addLink(b, A, C, 'cause')!;
  const ba = addLink(b, C, A, 'cause')!;
  eq('reverse: refused when the reversed link exists', [reverseLink(b, ab), b.canvas.links![ab]], [false, { f: A, t: C }]);
  const abs = addLink(b, A, C, 'setup')!;
  eq('kind: refused when that kind of link exists', [setLinkKind(b, abs, 'cause'), b.canvas.links![abs].k], [false, 'setup']);
  const op = addLink(b, A, undefined, 'setup')!;
  eq('target: refused when the setup already pays off there', [setLinkTarget(b, op, C), b.canvas.links![op].t], [false, undefined]);
  for (const id of [ab, ba, abs, op]) removeLink(b, id);
  eq('prototype keys are never links', [removeLink(b, '__proto__'), setLinkLabel(b, 'constructor', 'x')], [false, false]);

  eq('hasLinks', [hasLinks(b, b.beats.find((x) => x.id === A)!)], [true]);
  deleteBeats(b, [A]);
  eq('deleting a card deletes its links (both ends)', Object.values(b.canvas.links!).some((l) => l.f === A || l.t === A), false);
}
{
  // A section that is unknown (file of an older version) stays unknown until a link is added.
  const { b, A, B } = board();
  delete b.canvas.links;
  deleteBeats(b, [A]);
  eq('unknown section: deleting a card does not make it known', b.canvas.links, undefined);
  eq('unknown section: nothing shown, no loose ends', [shownLinks(b).length, looseEnds(b).length], [0, 0]);
  addLink(b, B, undefined, 'setup');
  eq('unknown section: adding a link makes it known', Object.keys(b.canvas.links ?? {}).length, 1);
}
{
  // Shown links: orphans, links to itself, duplicates and broken ones are hidden (the data stay).
  const { b, A, B } = board();
  b.canvas.links = {
    k1: { f: A, t: B },
    k2: { f: A, t: B }, // duplicate
    k3: { f: A, t: 'gone' }, // orphan
    k4: { f: A, t: A }, // itself
    k5: { f: A }, // a cause without an effect
    k6: { f: B, t: A, k: 'future' }, // unknown kind -> shown as a cause
  };
  eq('shown: only k1 and k6 (unknown kind as a cause)', shownLinks(b).map((l) => [l.id, l.kind]), [['k1', 'cause'], ['k6', 'cause']]);
  eq('shown: the data are untouched', Object.keys(b.canvas.links).length, 6);
}

// ------------------------------------------------------------------ geometry
{
  const r = { x: 0, y: 0, w: 200, h: 100 };
  eq('edge: right', edgePoint(r, 1000, 50), { x: 200, y: 50 });
  eq('edge: bottom', edgePoint(r, 100, 1000), { x: 100, y: 100 });
  eq('edge: centre itself', edgePoint(r, 100, 50), { x: 100, y: 50 });
  eq('line: edge to edge', linkLine(r, { x: 400, y: 0, w: 200, h: 100 }), { x1: 200, y1: 50, x2: 400, y2: 50 });
  eq('line: an open setup is a stub to the right', linkLine(r, null), { x1: 200, y1: 50, x2: 200 + OPEN_STUB, y2: 50 });
}

// ------------------------------------------------------------------ validation (file / collaborators)
const project = (): Project => {
  const p = newProject();
  const { b } = board();
  p.beatBoard = b;
  return p;
};
{
  const p = project();
  const [A, B] = p.beatBoard.beats.map((x) => x.id);
  const raw = clone(p) as unknown as { beatBoard: { canvas: { links: unknown } } };
  raw.beatBoard.canvas.links = {
    ok: { f: A, t: B, l: '  a   b ' },
    open: { f: A, k: 'setup' },
    openCause: { f: A },
    self: { f: A, t: A },
    ghost: { f: A, t: 'nope' },
    badKind: { f: A, t: B, k: 'NO WAY' },
    future: { f: B, t: A, k: 'mirror' },
    futureOpen: { f: B, k: 'mirror' },
    cause: { f: B, t: A, k: 'cause' },
    num: { f: 1, t: B },
    ['x'.repeat(65)]: { f: A, t: B },
    notObj: 'x',
  };
  // Prototype keys as JSON really carries them (own properties, not the literal's prototype).
  const json = JSON.stringify(raw).replace('"notObj":"x"', `"notObj":"x","__proto__":{"f":"${A}","t":"${B}"},"constructor":{"f":"${A}","t":"${B}"}`);
  const n = normalizeProject(JSON.parse(json));
  eq('validation: valid links kept (unknown kinds kept also without the other end, cause not stored, label cleaned)', n.beatBoard.canvas.links, {
    ok: { f: A, t: B, l: 'a b' },
    open: { f: A, k: 'setup' },
    future: { f: B, t: A, k: 'mirror' },
    futureOpen: { f: B, k: 'mirror' },
    cause: { f: B, t: A },
  });
  eq('validation: prototype keys never become links, Object.prototype untouched', [Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.links, '__proto__'), Object.prototype.hasOwnProperty.call(n.beatBoard.canvas.links, 'constructor'), ({} as Record<string, unknown>).f], [false, false, undefined]);
  const none = clone(p) as unknown as { beatBoard: { canvas: Record<string, unknown> } };
  delete none.beatBoard.canvas.links;
  eq('validation: a file without links -> the section stays unknown', normalizeProject(JSON.parse(JSON.stringify(none))).beatBoard.canvas.links, undefined);
  eq('validation: a new project knows the section', newProject().beatBoard.canvas.links, {});
}

// ------------------------------------------------------------------ sync (Yjs)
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
const edges = (e: SyncEngine) => [...e.doc.getMap<string>('bedge').keys()].sort();
{
  const p0 = project();
  const [A, B, C] = p0.beatBoard.beats.map((x) => x.id);
  p0.beatBoard.canvas.links = { k1: { f: A, t: B }, k2: { f: C, k: 'setup' } };
  const a = new SyncEngine();
  const b = new SyncEngine();
  const s = link(a, b);
  a.seed(p0);
  s();
  const pb = b.read(clone(p0));
  eq('sync: the replica reads the links', pb.beatBoard.canvas.links, p0.beatBoard.canvas.links);
  // Concurrent: A adds a link, B relabels another -> both kept.
  const pa = a.read(clone(p0));
  addLink(pa.beatBoard, B, C, 'cause');
  setLinkLabel(pb.beatBoard, 'k1', 'proto');
  a.pushData(pa);
  b.pushData(pb);
  s();
  const ra = a.read(clone(p0)).beatBoard.canvas.links!;
  const rb = b.read(clone(p0)).beatBoard.canvas.links!;
  eq('sync: concurrent edits converge, both kept', [JSON.stringify(ra) === JSON.stringify(rb), Object.keys(ra).length, ra.k1.l], [true, 3, 'proto']);

  // An unknown section (file of an older version replayed) deletes no link …
  const old = clone(a.read(clone(p0)));
  delete (old.beatBoard.canvas as { links?: unknown }).links;
  const before = edges(a);
  a.pushData(old);
  eq('sync: unknown section -> no link deleted', edges(a), before);
  // … but a card it deletes takes its links along (only those this window has seen).
  const del = clone(old);
  deleteBeats(del.beatBoard, [A]);
  a.pushData(del);
  eq('sync: a card deleted from an unknown section takes its links along', edges(a).includes('k1'), false);
  eq('sync: other links stay', edges(a).length, before.length - 1);
  // The deleted card at the other end (t) of a link takes it along too; a colleague's link this window
  // never saw stays (it is no deletion of this window).
  a.doc.getMap<string>('bedge').set('tB', JSON.stringify({ f: C, t: B }));
  const cur = clone(a.read(clone(p0))); // this window has seen tB (its shadow)
  delete (cur.beatBoard.canvas as { links?: unknown }).links;
  b.doc.transact(() => b.doc.getMap<string>('bedge').set('late', JSON.stringify({ f: C, t: B, l: 'kolega' })), LOCAL_ORIGIN); // not seen by a yet
  deleteBeats(cur.beatBoard, [B]);
  a.pushData(cur);
  eq('sync: a deleted effect / payoff (t) takes its links along', a.doc.getMap('bedge').has('tB'), false);
  s();
  eq('sync: a link to the deleted card written by a colleague meanwhile stays (orphan)', a.doc.getMap('bedge').has('late'), true);

  // An orphan in the document (a colleague's link to a card deleted meanwhile) is neither shown nor deleted.
  a.doc.getMap<string>('bedge').set('orph', JSON.stringify({ f: 'ghost', t: B }));
  const r2 = a.read(clone(p0));
  eq('sync: orphan link hidden locally', 'orph' in r2.beatBoard.canvas.links!, false);
  a.pushData(r2);
  eq('sync: orphan link not deleted by a push', a.doc.getMap('bedge').has('orph'), true);
  // A known, empty section deletes every link.
  const empty = clone(r2);
  empty.beatBoard.canvas.links = {};
  a.pushData(empty);
  eq('sync: known and empty -> links deleted (the orphans stay)', edges(a), ['late', 'orph']);
}

// ------------------------------------------------------------------ history (D-057)
{
  const { b, A, B } = board();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const change = (f: () => void) => {
    h.record('');
    f();
    h.commit(boardEntries(b));
  };
  let k = '';
  change(() => (k = addLink(b, A, B, 'cause')!));
  h.undo(b);
  eq('history: undo removes the new link', k in (b.canvas.links ?? {}), false);
  h.redo(b);
  eq('history: redo brings it back', b.canvas.links![k], { f: A, t: B });
  change(() => deleteBeats(b, [A]));
  eq('history: deleting the card removed the link', k in b.canvas.links!, false);
  h.undo(b);
  eq('history: undoing the deletion brings the card and its link back', [b.beats.some((x) => x.id === A), b.canvas.links![k]], [true, { f: A, t: B }]);
  // The canvas locked (D-090 (4)): a link change is refused, deleting a card with links stays undoable.
  const frozen = (key: string) => key.startsWith('pos:') || key.startsWith('type:') || key.startsWith('link:');
  change(() => setLinkLabel(b, k, 'x'));
  eq('history: a link change is refused on the locked canvas', h.undo(b, frozen)?.refused, true);
  h.undo(b); // unlocked again
  change(() => deleteBeats(b, [B]));
  const r = h.undo(b, frozen);
  eq('history: undoing a deletion of a card takes its links along also when locked', [r?.refused ?? false, b.canvas.links![k]], [false, { f: A, t: B }]);
  change(() => deleteBeats(b, [A]));
  const r2 = h.undo(b, frozen);
  eq('history: … also for the card at the cause end (f)', [r2?.refused ?? false, b.canvas.links![k]], [false, { f: A, t: B }]);
  // A link put back whose card a colleague deleted meanwhile is not restored (like a position).
  change(() => removeLink(b, k));
  b.beats = b.beats.filter((x) => x.id !== B); // the colleague's deletion
  h.undo(b);
  eq('history: a link to a card deleted meanwhile is not put back', k in b.canvas.links!, false);
  // applyEntries: a link entry written and removed
  const b2 = emptyBoard();
  newBeat(b2, 'lane1', 0, { id: 'a' } as never);
  b2.beats[0].id = 'a';
  newBeat(b2, 'lane1', 1).id = 'b';
  b2.beats[1].id = 'b';
  applyEntries(b2, new Map([['link:z', JSON.stringify({ f: 'a', t: 'b' })]]));
  applyEntries(b2, new Map([['link:__proto__', JSON.stringify({ f: 'a', k: 'setup' })]]));
  eq('applyEntries: link written, prototype key ignored', Object.keys(b2.canvas.links!), ['z']);
  applyEntries(b2, new Map([['link:z', undefined]]));
  eq('applyEntries: link removed', b2.canvas.links, {});
  delete b2.canvas.links;
  applyEntries(b2, new Map([['link:y', undefined]]));
  eq('applyEntries: a removal keeps an unknown section unknown', b2.canvas.links, undefined);
}

// ------------------------------------------------------------------ 3-way merge of files
{
  const base = project();
  const [A, B, C] = base.beatBoard.beats.map((x) => x.id);
  base.beatBoard.canvas.links = { k1: { f: A, t: B } };
  const l = clone(base);
  const r = clone(base);
  addLink(l.beatBoard, B, C, 'cause');
  setLinkLabel(r.beatBoard, 'k1', 'z druhého');
  const m = merge3(base, l, r).project;
  eq('merge: links from both sides', [Object.keys(m.beatBoard.canvas.links!).length, m.beatBoard.canvas.links!.k1.l], [2, 'z druhého']);
  // Both sides change the same link: the local one wins silently (decision after G4, D-111).
  const l2 = clone(base);
  const r2 = clone(base);
  setLinkLabel(l2.beatBoard, 'k1', 'moje');
  setLinkLabel(r2.beatBoard, 'k1', 'cizí');
  const m2 = merge3(base, l2, r2);
  eq('merge: the same link changed on both sides -> local, no conflict record', [m2.project.beatBoard.canvas.links!.k1.l, (m2.project.mergeConflicts ?? []).length], ['moje', 0]);
  const old = (p: Project) => {
    const c = clone(p);
    delete (c.beatBoard.canvas as { links?: unknown }).links;
    return c;
  };
  eq('merge: no side knows the links -> they stay unknown', merge3(old(base), old(base), old(base)).project.beatBoard.canvas.links, undefined);
}

// ------------------------------------------------------------------ chain (#166)
{
  const b = emptyBoard();
  const [P, Q, R, S, T, U] = ['P', 'Q', 'R', 'S', 'T', 'U'].map((x, i) => newBeat(b, 'lane1', i * 5, { title: x }).id);
  const V = newBeat(b, 'lane2', 0, { title: 'V' }).id; // same start as P, lower lane
  addLink(b, P, R, 'cause');
  addLink(b, Q, R, 'setup');
  addLink(b, V, Q, 'cause');
  addLink(b, R, S, 'cause');
  addLink(b, S, T, 'setup');
  addLink(b, T, R, 'cause'); // a cycle R -> S -> T -> R
  const openId = addLink(b, S, undefined, 'setup');
  addLink(b, U, P, 'cause'); // U comes before P (later in the story, still a cause)
  const c = chainOf(b, R);
  const ids = (x: { id: string; depth: number }[]) => x.map((y) => [b.beats.find((q) => q.id === y.id)!.title, y.depth]);
  eq('chain: causes nearest first, then in story order; both kinds', ids(c.before), [['P', 1], ['Q', 1], ['T', 1], ['V', 2], ['S', 2], ['U', 2]]);
  eq('chain: effects; a cycle ends at the card (its cards are causes and effects)', ids(c.after), [['S', 1], ['T', 2]]);
  const s = chainOf(b, S);
  eq('chain: effects nearest first', ids(s.after), [['T', 1], ['R', 2]]);
  eq('chain: open setups of the card and the cards after it', [s.open.map((l) => l.id), chainOf(b, P).open.map((l) => l.id), chainOf(b, U).open.length], [[openId], [openId], 1]);
  eq('chain: the walked links (and the open one) are highlighted', [chainOf(b, P).links.size, chainOf(b, V).links.has(openId!)], [6, true]);
  eq('chain: a card without links', [chainOf(b, newBeat(b, 'lane1', 50).id)].map((x) => [x.before.length, x.after.length, x.open.length, x.links.size]), [[0, 0, 0, 0]]);
  eq('chain: an unknown card', chainOf(b, 'nope').before.length, 0);
}

{
  // #166 (G4): open setups only of the card and the cards after it; equal starts by lane order, not id
  const b = emptyBoard();
  const W = newBeat(b, 'lane1', 0, { title: 'W' }).id;
  const Z = newBeat(b, 'lane1', 10, { title: 'Z' }).id;
  addLink(b, W, Z, 'cause');
  addLink(b, W, undefined, 'setup'); // W's open setup: W is before Z
  eq('chain: an open setup of a cause is not the card\'s', [chainOf(b, Z).open.length, chainOf(b, W).open.length], [0, 1]);
  const lanes = emptyBoard().lanes;
  const g = emptyBoard();
  const T = newBeat(g, lanes[0].id, 20, { title: 'T' }).id;
  // ids against the lane order: the card in the first lane gets the larger id
  const x1 = newBeat(g, lanes[1].id, 5, { title: 'X1' });
  const x0 = newBeat(g, lanes[0].id, 5, { title: 'X0' });
  x1.id = 'a-second-lane';
  x0.id = 'z-first-lane';
  addLink(g, x1.id, T, 'cause');
  addLink(g, x0.id, T, 'cause');
  eq('chain: equal starts in the story order of lanes (not ids)', chainOf(g, T).before.map((s) => s.id), ['z-first-lane', 'a-second-lane']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
