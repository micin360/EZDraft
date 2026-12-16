// Causal links of the Beat Board (stage 2, D-103 / D-104): commands, validation, sync, history, merge.
import * as Y from 'yjs';
import {
  addLink,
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
import { BeatBoardData, emptyBoard, newProject, normalizeProject, Project } from '../src/types';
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
  setLinkLabel(b, k1!, '   ');
  eq('label: empty -> removed', 'l' in b.canvas.links![k1!], false);
  eq('reverse: swaps the cards', [reverseLink(b, k1!), b.canvas.links![k1!]], [true, { f: B, t: A }]);
  eq('kind: setup <-> cause', [setLinkKind(b, k1!, 'setup'), b.canvas.links![k1!].k, setLinkKind(b, k1!, 'cause'), 'k' in b.canvas.links![k1!]], [true, 'setup', true, false]);
  const open2 = addLink(b, B, undefined, 'setup')!;
  eq('kind: an open setup cannot become a cause; it cannot be reversed', [setLinkKind(b, open2, 'cause'), reverseLink(b, open2)], [false, false]);
  eq('target: an open setup gets its payoff; not itself', [setLinkTarget(b, open2, B), setLinkTarget(b, open2, C), b.canvas.links![open2].t], [false, true, C]);
  eq('remove', [removeLink(b, open2), open2 in b.canvas.links!, removeLink(b, open2)], [true, false, false]);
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
    cause: { f: B, t: A, k: 'cause' },
    num: { f: 1, t: B },
    ['x'.repeat(65)]: { f: A, t: B },
    __proto__: { f: A, t: B },
    notObj: 'x',
  };
  const n = normalizeProject(JSON.parse(JSON.stringify(raw)));
  eq('validation: valid links kept (unknown kind kept, cause not stored, label cleaned)', n.beatBoard.canvas.links, {
    ok: { f: A, t: B, l: 'a b' },
    open: { f: A, k: 'setup' },
    future: { f: B, t: A, k: 'mirror' },
    cause: { f: B, t: A },
  });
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
  eq('sync: known and empty -> links deleted (the orphan stays)', edges(a), ['orph']);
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
  // applyEntries: a link entry written and removed
  const b2 = emptyBoard();
  applyEntries(b2, new Map([['link:z', JSON.stringify({ f: 'a', t: 'b' })]]));
  applyEntries(b2, new Map([['link:__proto__', JSON.stringify({ f: 'a' })]]));
  eq('applyEntries: link written, prototype key ignored', Object.keys(b2.canvas.links!), ['z']);
  applyEntries(b2, new Map([['link:z', undefined]]));
  eq('applyEntries: link removed', b2.canvas.links, {});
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
  const old = (p: Project) => {
    const c = clone(p);
    delete (c.beatBoard.canvas as { links?: unknown }).links;
    return c;
  };
  eq('merge: no side knows the links -> they stay unknown', merge3(old(base), old(base), old(base)).project.beatBoard.canvas.links, undefined);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
