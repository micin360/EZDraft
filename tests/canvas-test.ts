// Beat Board canvas – pure logic: automatic layout, viewport maths, lasso, snapping, commands.
import {
  followLanes,
  canvasTabIndex,
  storyPositions,
  edgeBottom,
  EDGE_FREE_PX,
  emptyActions,
  moreItems,
  laneLabelAction,
  laneTitle,
  laneGestureKind,
  emptyState,
  sheetAfterDrag,
  sheetAfterKey,
  sheetOnOpen,
  edgeSpeed,
  EDGE_SPEED,
  arrange,
  autoLayout,
  BAND_W,
  CARD_H,
  CARD_W,
  CELL_COLS,
  centerOn,
  fitView,
  GAP,
  idsInRect,
  laneAt,
  laneForPoint,
  layout,
  MAX_ZOOM,
  MIN_ZOOM,
  moveCards,
  newCardAt,
  nextCard,
  PAD,
  pinchViewport,
  snapTo,
  tabTarget,
  toScreen,
  toWorld,
  visibleIds,
  wheelViewport,
  zoomAt,
} from '../src/canvas';
import { Gestures, LONG_PRESS_MS, type GestureEnv, type Intent, type PointerKind, type PointerSample } from '../src/gesture';
import { cpuMs } from './cputime';
import { newBeat } from '../src/story';
import { emptyBoard, BeatBoardData, hasOwn } from '../src/types';
import { stableStringify } from '../src/cloud/engine';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.freeze(o);
    for (const v of Object.values(o as object)) deepFreeze(v);
  }
  return o;
};
const rnd = (() => {
  let s = 4242;
  return () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
})();

/** Default board (acts 0–25, 25–75, 75–100; lanes lane1..3) with beats. */
function board(): BeatBoardData {
  const b = emptyBoard();
  newBeat(b, 'lane1', 1, { title: 'a' });
  newBeat(b, 'lane1', 2, { title: 'b' });
  newBeat(b, 'lane1', 3, { title: 'c' });
  newBeat(b, 'lane1', 4, { title: 'd' }); // 4th card of the cell -> second row
  newBeat(b, 'lane2', 30, { title: 'e' });
  newBeat(b, 'lane3', 90, { title: 'f' });
  return b;
}
const id = (b: BeatBoardData, t: string) => b.beats.find((x) => x.title === t)!.id;

// Automatic layout
{
  const b = board();
  const l = autoLayout(b);
  const at = (t: string) => l.autoPos.get(id(b, t));
  eq('act x lane grid: first card of act 1 / lane 1', at('a'), { x: PAD, y: PAD });
  eq('cards fill a cell in rows of CELL_COLS in story order', [at('b'), at('c'), at('d')], [
    { x: PAD + CARD_W + GAP, y: PAD },
    { x: PAD + 2 * (CARD_W + GAP), y: PAD },
    { x: PAD, y: PAD + CARD_H + GAP },
  ]);
  const lane1H = PAD * 2 + 2 * CARD_H + GAP;
  eq('a lane is as tall as its fullest cell; act = column', [at('e'), at('f')], [
    { x: BAND_W + PAD, y: lane1H + PAD },
    { x: 2 * BAND_W + PAD, y: lane1H + (PAD * 2 + CARD_H) + PAD },
  ]);
  eq('bands for acts and lanes', [l.acts.map((a) => [a.at, a.size]), l.lanes.map((x) => x.at)], [[[0, BAND_W], [BAND_W, BAND_W], [2 * BAND_W, BAND_W]], [0, lane1H, lane1H + PAD * 2 + CARD_H]]);
  const shuffled = clone(b);
  shuffled.beats.sort(() => rnd() - 0.5);
  eq('deterministic: independent of the order of beats and of calls', [stableStringify([...autoLayout(shuffled).autoPos].sort()), stableStringify([...autoLayout(b).autoPos].sort())], [stableStringify([...l.autoPos].sort()), stableStringify([...l.autoPos].sort())]);
  b.beats.find((x) => x.title === 'e')!.laneId = 'lane1';
  eq('an unplaced card follows a lane change on the timeline', autoLayout(b).autoPos.get(id(b, 'e'))!.y, PAD);
  void CELL_COLS;
}
{
  const b = board();
  b.canvas.pos![id(b, 'a')] = { x: 5000, y: 5000 };
  const l = layout(b);
  eq('stored position wins; others keep their slot (moving one shifts nobody)', [l.pos.get(id(b, 'a')), l.pos.get(id(b, 'b')), l.auto.has(id(b, 'a')), l.auto.has(id(b, 'b'))], [{ x: 5000, y: 5000 }, { x: PAD + CARD_W + GAP, y: PAD }, false, true]);
  b.beats.find((x) => x.title === 'a')!.start = 80;
  b.beats.find((x) => x.title === 'a')!.laneId = 'lane3';
  eq('a placed card does not move when its act / lane changes', layout(b).pos.get(id(b, 'a')), { x: 5000, y: 5000 });
  eq('bounds include every card', layout(b).bounds, { x: PAD, y: PAD, w: 5000 + CARD_W - PAD, h: 5000 + CARD_H - PAD });
  eq('no cards -> no bounds', layout(emptyBoard()).bounds, null);
}
{
  const b = deepFreeze(board());
  const before = stableStringify(b);
  let threw = false;
  try {
    const l = layout(b);
    fitView(l.bounds, 800, 600);
    idsInRect(l, { x: 0, y: 0, w: 500, h: 500 });
    visibleIds(l, { x: 0, y: 0, zoom: 1 }, 800, 600, 100);
    autoLayout(b);
  } catch {
    threw = true;
  }
  eq('layout, fit, lasso and culling never write the data (frozen board)', [threw, stableStringify(b) === before], [false, true]);
}

// Viewport maths
{
  let worst = 0;
  let back = 0;
  for (let i = 0; i < 1000; i++) {
    const vp = { x: (rnd() - 0.5) * 4000, y: (rnd() - 0.5) * 4000, zoom: MIN_ZOOM + rnd() * (MAX_ZOOM - MIN_ZOOM) };
    const anchor = { x: rnd() * 1200, y: rnd() * 800 };
    const w0 = toWorld(vp, anchor);
    const vp2 = zoomAt(vp, 0.3 + rnd() * 3, anchor);
    const w1 = toWorld(vp2, anchor);
    worst = Math.max(worst, Math.abs(w1.x - w0.x), Math.abs(w1.y - w0.y));
    const s = toScreen(vp, toWorld(vp, anchor));
    back = Math.max(back, Math.abs(s.x - anchor.x), Math.abs(s.y - anchor.y));
  }
  eq('zoom at the pointer: the world point under it stays (1000 random cases)', worst < 1e-6, true);
  eq('screen -> world -> screen round trip', back < 1e-9, true);
  const vp = { x: 0, y: 0, zoom: 1 };
  eq('zoom limits 10–400 %', [zoomAt(vp, 100, { x: 0, y: 0 }).zoom, zoomAt(vp, 0.001, { x: 0, y: 0 }).zoom], [MAX_ZOOM, MIN_ZOOM]);
  let v = { x: 37, y: -12, zoom: 1.3 };
  for (let i = 0; i < 50; i++) v = zoomAt(v, 1.1, { x: 400, y: 300 });
  for (let i = 0; i < 50; i++) v = zoomAt(v, 1 / 1.1, { x: 400, y: 300 });
  eq('zoom in at the limit leaves the view where the limit is reached (no drift past it)', v.zoom <= MAX_ZOOM && v.zoom >= MIN_ZOOM, true);
  eq('wheel pans; Shift+wheel pans horizontally', [wheelViewport(vp, { dx: 0, dy: 100, mode: 0, ctrl: false, shift: false, x: 0, y: 0 }), wheelViewport(vp, { dx: 0, dy: 100, mode: 0, ctrl: false, shift: true, x: 0, y: 0 })], [{ x: 0, y: -100, zoom: 1 }, { x: -100, y: 0, zoom: 1 }]);
  const zin = wheelViewport(vp, { dx: 0, dy: -100, mode: 0, ctrl: true, shift: false, x: 200, y: 100 });
  eq('Ctrl+wheel (and touchpad pinch) zooms in at the pointer', [zin.zoom > 1, Math.abs(toWorld(zin, { x: 200, y: 100 }).x - 200) < 1e-9], [true, true]);
  const p = pinchViewport(vp, { x: 100, y: 100 }, { x: 200, y: 100 }, { x: 100, y: 100 }, { x: 300, y: 100 });
  // midpoint 150 -> 200: the world point that was under the first midpoint (150) is under the new one
  eq('pinch: spread x2 -> zoom x2, the world point follows the moved midpoint', [p.zoom, toWorld(p, { x: 200, y: 100 }).x], [2, 150]);
}
{
  const l = layout(board());
  const vp = fitView(l.bounds, 1000, 700);
  const tl = toScreen(vp, { x: l.bounds!.x, y: l.bounds!.y });
  const br = toScreen(vp, { x: l.bounds!.x + l.bounds!.w, y: l.bounds!.y + l.bounds!.h });
  eq('show all: every card inside the view with a margin', [tl.x >= 47.9, tl.y >= 47.9, br.x <= 1000 - 47.9, br.y <= 700 - 47.9], [true, true, true, true]);
  const one = emptyBoard();
  newBeat(one, 'lane1', 1);
  eq('show all with one card: never closer than 100 %', fitView(layout(one).bounds, 2000, 2000).zoom, 1);
  eq('show all with no cards: default view', fitView(null, 800, 600), { x: 48, y: 48, zoom: 1 });
  const far = board();
  far.canvas.pos![far.beats[0].id] = { x: 1000000, y: -1000000 };
  const fv = fitView(layout(far).bounds, 800, 600);
  eq('show all with extreme coordinates: zoom at the lower limit, finite', [fv.zoom, Number.isFinite(fv.x) && Number.isFinite(fv.y)], [MIN_ZOOM, true]);
  const bc = board();
  const lc = layout(bc);
  const c = centerOn(lc, bc.beats[0].id, { x: 0, y: 0, zoom: 2 }, 800, 600);
  const mid = toScreen(c, { x: lc.pos.get(bc.beats[0].id)!.x + CARD_W / 2, y: lc.pos.get(bc.beats[0].id)!.y + CARD_H / 2 });
  eq('centre on a card (switching views with a selection), zoom kept', [mid, c.zoom], [{ x: 400, y: 300 }, 2]);
}

// Lasso, culling, Tab order
{
  const b = board();
  const l = layout(b);
  const ids = (r: { x: number; y: number; w: number; h: number }) => idsInRect(l, r).map((x) => b.beats.find((y) => y.id === x)!.title).sort();
  eq('lasso selects every card it touches (across the gap between a and b)', ids({ x: PAD + CARD_W - 1, y: 0, w: GAP + 2, h: 10 + PAD }), ['a', 'b'].sort());
  eq('lasso touching an edge counts; empty area selects nothing', [ids({ x: PAD + CARD_W, y: PAD, w: 0, h: 0 }), ids({ x: -500, y: -500, w: 10, h: 10 })], [['a'], []]);
  eq('lasso whose right edge just reaches a card’s left edge selects it', ids({ x: PAD + CARD_W + 1, y: PAD, w: GAP - 1, h: 1 }), ['b']);
  eq('lasso respects the lane filter', idsInRect(l, { x: 0, y: 0, w: 1e6, h: 1e6 }, (x) => b.beats.find((y) => y.id === x)!.laneId === 'lane2').length, 1);
  const vis = visibleIds(l, { x: 0, y: 0, zoom: 1 }, 300, PAD + CARD_H + GAP - 1, 0); // second row starts just below
  eq('culling: only cards inside the view', [...vis].map((x) => b.beats.find((y) => y.id === x)!.title).sort(), ['a', 'b']);
  eq('Tab order = story order, wraps; Shift+Tab backwards', [nextCard(b, null, 1), nextCard(b, id(b, 'f'), 1), nextCard(b, id(b, 'a'), -1)], [id(b, 'a'), id(b, 'a'), id(b, 'f')]);
}

// Tab leaves the canvas at the ends (D-060)
{
  const b = board();
  const [a, c, f] = [id(b, 'a'), id(b, 'c'), id(b, 'f')];
  eq('Tab: into the canvas = first card, Shift+Tab = last card', [tabTarget(b, null, 1), tabTarget(b, null, -1)], [a, f]);
  eq('Tab inside the order moves on, Shift+Tab back', [tabTarget(b, a, 1), tabTarget(b, c, -1)], [id(b, 'b'), id(b, 'b')]);
  eq('Tab past the last card / Shift+Tab before the first leaves the canvas (no wrap)', [tabTarget(b, f, 1), tabTarget(b, a, -1)], [null, null]);
  const onlyLane1 = (x: string) => b.beats.find((y) => y.id === x)!.laneId === 'lane1';
  eq('lane filter: the last visible card is the end', [tabTarget(b, id(b, 'd'), 1, onlyLane1), tabTarget(b, c, 1, onlyLane1)], [null, id(b, 'd')]);
  eq('no visible card: Tab leaves at once', [tabTarget(emptyBoard(), null, 1), tabTarget(b, null, 1, () => false)], [null, null]);
  eq('the current card is gone / filtered out: Tab enters at the first, Shift+Tab at the last', [tabTarget(b, 'neexistuje', 1), tabTarget(b, 'neexistuje', -1), tabTarget(b, id(b, 'e'), 1, onlyLane1)], [a, f, a]);
  const one = emptyBoard();
  const only = newBeat(one, 'lane1', 1).id;
  eq('a single card: Tab focuses it, the next Tab leaves', [tabTarget(one, null, 1), tabTarget(one, only, 1), tabTarget(one, only, -1)], [only, null, null]);
}

// Lane under a point (double click, "Nová … zde"; D-060)
{
  const b = board();
  const lanes = layout(b).lanes;
  const mid = (i: number) => lanes[i].at + lanes[i].size / 2;
  eq('the lane whose band holds y', [laneAt(lanes, mid(0)), laneAt(lanes, mid(1)), laneAt(lanes, mid(2))], ['lane1', 'lane2', 'lane3']);
  eq('band edges: top edge belongs to the lane, bottom edge to the next one', [laneAt(lanes, lanes[1].at), laneAt(lanes, lanes[1].at + lanes[1].size - 0.01), laneAt(lanes, lanes[1].at + lanes[1].size)], ['lane2', 'lane2', 'lane3']);
  eq('above the first / below the last lane: the nearest one', [laneAt(lanes, -5000), laneAt(lanes, lanes[2].at + lanes[2].size + 5000)], ['lane1', 'lane3']);
  eq('lane 1 is taller (two rows of cards) – its second row is still lane 1', [lanes[0].size > lanes[1].size, laneAt(lanes, lanes[0].at + lanes[0].size - 1)], [true, 'lane1']);
  eq('no lanes: null', laneAt([], 10), null);
  const all = () => true;
  const only1 = (l: string) => l === 'lane1';
  eq('new card lane: the lane under the point', [laneForPoint(lanes, mid(1), all, 'lane1'), laneForPoint(lanes, mid(2), all, 'lane1')], ['lane2', 'lane3']);
  eq('new card lane: the lane under it hidden by the filter -> the default lane', laneForPoint(lanes, mid(1), only1, 'lane1'), 'lane1');
  eq('new card lane: the default lane hidden too -> the first visible lane (never invisible)', [laneForPoint(lanes, mid(1), only1, 'lane3'), laneForPoint(lanes, mid(0), (l) => l === 'lane3', 'lane2')], ['lane1', 'lane3']);
  eq('new card lane: no lanes -> the default', laneForPoint([], 10, all, 'lane1'), 'lane1');
}

// Commands
{
  eq('grid snapping', [snapTo(14), snapTo(15), snapTo(-14), Object.is(snapTo(-4), -0)], [10, 20, -10, false]);
  const b = board();
  const l = layout(b);
  const [a, bb, c] = [id(b, 'a'), id(b, 'b'), id(b, 'c')];
  eq('move 2 cards: exactly 2 positions stored, snapped', [moveCards(b, l, [a, bb], 33, 7), Object.keys(b.canvas.pos!).sort(), b.canvas.pos![a]], [2, [a, bb].sort(), { x: snapTo(PAD + 33), y: snapTo(PAD + 7) }]);
  eq('the other cards stay unplaced', c in b.canvas.pos!, false);
  moveCards(b, layout(b), [a], 3.6, 0, true);
  eq('Alt = no grid, still whole numbers', b.canvas.pos![a].x, snapTo(PAD + 33) + 4);
  moveCards(b, layout(b), [a], 5e6, -5e6);
  eq('positions are clamped to the canvas limits', b.canvas.pos![a], { x: 1000000, y: -1000000 });
  eq('unknown / prototype ids are ignored', [moveCards(b, layout(b), ['ghost', '__proto__'], 1, 1), ({} as Record<string, unknown>).x], [0, undefined]);
  const stale = board();
  const staleLayout = layout(stale);
  const gone = stale.beats[0].id;
  stale.beats = stale.beats.filter((x) => x.id !== gone); // deleted by a colleague since the layout
  stale.beats.push({ ...stale.beats[0], id: '__proto__' });
  const staleL2 = new Map(staleLayout.pos).set('__proto__', { x: 1, y: 1 });
  eq('moving with a stale layout: deleted beats and prototype ids are not stored', [moveCards(stale, { ...staleLayout, pos: staleL2 }, [gone, '__proto__'], 10, 10), Object.getPrototypeOf(stale.canvas.pos)], [0, Object.prototype]);
  const u: BeatBoardData = { ...board(), canvas: {} };
  moveCards(u, layout(u), [u.beats[0].id], 10, 10);
  eq('moving with unknown positions creates the section', Object.keys(u.canvas.pos!).length, 1);

  const r = board();
  const auto = autoLayout(r).autoPos;
  arrange(r);
  eq('Uspořádat: stores the automatic layout of all cards', Object.keys(r.canvas.pos!).length === r.beats.length && r.beats.every((x) => JSON.stringify(r.canvas.pos![x.id]) === JSON.stringify(auto.get(x.id))), true);
  const before = stableStringify(r);
  arrange(r);
  eq('Uspořádat twice changes nothing', stableStringify(r), before);

  const n = board();
  const nb = newCardAt(n, { x: BAND_W + 300, y: 400 }, 'lane2');
  eq('new card: in the act under the point (+0.5), its lane, 4 min, centred and snapped', [nb.start, nb.laneId, nb.length, n.canvas.pos![nb.id], nb.id in (n.canvas.type ?? {})], [25.5, 'lane2', 4, { x: snapTo(BAND_W + 300 - CARD_W / 2), y: snapTo(400 - CARD_H / 2) }, false]);
  const left = newCardAt(n, { x: -9999, y: 0 }, 'lane1');
  const right = newCardAt(n, { x: 1e6, y: 0 }, 'lane1');
  eq('new card left / right of all acts: first / last act', [left.start, right.start], [0.5, 75.5]);
}

// Performance (informative, loose limit)
{
  const b = emptyBoard();
  for (let i = 0; i < 2000; i++) newBeat(b, `lane${(i % 3) + 1}`, (i * 7) % 100);
  const t0 = cpuMs();
  const l = layout(b);
  const t1 = cpuMs();
  idsInRect(l, { x: 0, y: 0, w: 3000, h: 3000 });
  visibleIds(l, { x: 0, y: 0, zoom: 0.5 }, 1400, 900, 400);
  const t2 = cpuMs();
  console.log(`     (layout of 2000 cards: ${(t1 - t0).toFixed(1)} ms, lasso + culling: ${(t2 - t1).toFixed(1)} ms)`);
  eq('layout of 2000 cards under 500 ms (loose: slow machines)', t1 - t0 < 500, true);
}

// C2: the edge speed
{
  const a = { left: 100, top: 30, right: 1000, bottom: 700 };
  eq('edge speed: inside -> 0', edgeSpeed({ x: 500, y: 300 }, a), { vx: 0, vy: 0 });
  eq('edge speed: at the zone\'s inner border -> 0, at the edge -> full', [edgeSpeed({ x: 960, y: 300 }, a).vx, edgeSpeed({ x: 1000, y: 300 }, a).vx], [0, EDGE_SPEED]);
  eq('edge speed: halfway into the zone -> half', edgeSpeed({ x: 980, y: 300 }, a).vx, EDGE_SPEED / 2);
  eq('edge speed: beyond the edge -> full, never more', [edgeSpeed({ x: 1500, y: 300 }, a).vx, edgeSpeed({ x: 50, y: 300 }, a).vx], [EDGE_SPEED, -EDGE_SPEED]);
  eq('edge speed: next to the rulers (left / top inset) counts as the edge', edgeSpeed({ x: 110, y: 40 }, a), { vx: -600, vy: -600 });
  eq('edge speed: a canvas too small for two zones -> never', edgeSpeed({ x: 5, y: 5 }, { left: 0, top: 0, right: 60, bottom: 60 }), { vx: 0, vy: 0 });
}

// D-068: the inspector's bottom sheet
{
  eq('sheet: dragged to 35 % / 60 % / 90 % -> the nearest height', [sheetAfterDrag(350, 1000), sheetAfterDrag(600, 1000), sheetAfterDrag(900, 1000)], ['low', 'mid', 'high']);
  eq('sheet: pulled far below the lowest -> closed; just below -> low', [sheetAfterDrag(100, 1000), sheetAfterDrag(200, 1000)], ['close', 'low']);
  eq('sheet: keys ↑ ↓ Home End, never closed by a key', [sheetAfterKey('low', 'ArrowUp'), sheetAfterKey('high', 'ArrowUp'), sheetAfterKey('low', 'ArrowDown'), sheetAfterKey('mid', 'Home'), sheetAfterKey('low', 'End'), sheetAfterKey('mid', 'x')], ['mid', 'high', 'low', 'low', 'high', null]);
  eq('sheet: Enter / Space (and a click on the handle) cycle', [sheetAfterKey('low', 'Enter'), sheetAfterKey('mid', ' '), sheetAfterKey('high', 'Enter')], ['mid', 'high', 'low']);
  eq('sheet: a selection opens low by default, editing at least middle', [sheetOnOpen({ edit: false, setting: 'remember', last: 'low' }), sheetOnOpen({ edit: true, setting: 'remember', last: 'low' })], ['low', 'mid']);
  eq('sheet: the remembered / set height', [sheetOnOpen({ edit: false, setting: 'remember', last: 'mid' }), sheetOnOpen({ edit: false, setting: 'mid', last: 'low' }), sheetOnOpen({ edit: true, setting: 'low', last: 'mid' })], ['mid', 'mid', 'mid']);
}

eq('empty state: no cards / all hidden by the lane filter / some shown', [emptyState(0, 0), emptyState(3, 0), emptyState(3, 1)], ['empty', 'filtered', 'none']);

// D-099: Tab from the canvas itself, its own Tab stop, the place in the story
{
  const b = board();
  const [a, c, f] = [id(b, 'a'), id(b, 'c'), id(b, 'f')];
  eq('from the canvas: Shift+Tab leaves it even with a selection', [tabTarget(b, c, -1, undefined, true), tabTarget(b, null, -1, undefined, true)], [null, null]);
  eq('from the canvas: Tab goes to the selected card itself (not past it), none selected = the first', [tabTarget(b, c, 1, undefined, true), tabTarget(b, null, 1, undefined, true), tabTarget(b, f, 1, undefined, true)], [c, a, f]);
  const onlyLane1 = (x: string) => b.beats.find((y) => y.id === x)!.laneId === 'lane1';
  eq('from the canvas: the selected card is filtered out -> the first visible; nothing visible -> leave', [tabTarget(b, id(b, 'e'), 1, onlyLane1, true), tabTarget(b, c, 1, () => false, true)], [a, null]);
  eq('the canvas is a Tab stop unless a card has the focus', [canvasTabIndex(true), canvasTabIndex(false)], [-1, 0]);
  const pos = storyPositions(b);
  eq('story positions: 1-based, in story order, all cards', [pos.get(a), pos.get(id(b, 'b')), pos.get(f), pos.size], [1, 2, 6, 6]);
  const vis = storyPositions(b, onlyLane1);
  eq('story positions: only the visible cards count', [vis.has(id(b, 'e')), vis.get(a), vis.size], [false, 1, [...b.beats].filter((x) => onlyLane1(x.id)).length]);
}

// D-099: no auto-scroll over the floating panels; the bottom zone above the controls in a narrow window
{
  const a = { left: 100, top: 30, right: 1000, bottom: 700 };
  const hud = { x: 112, y: 646, w: 300, h: 42 };
  eq('holes: over the controls nothing scrolls (also in the left zone)', [edgeSpeed({ x: 200, y: 680 }, a, [hud]), edgeSpeed({ x: 115, y: 660 }, a, [hud])], [{ vx: 0, vy: 0 }, { vx: 0, vy: 0 }]);
  eq('holes: beside the controls the bottom zone works', edgeSpeed({ x: 600, y: 700 }, a, [hud]), { vx: 0, vy: EDGE_SPEED });
  eq('holes: just below the controls (outside their box) it scrolls', edgeSpeed({ x: 200, y: 695 }, a, [hud]).vy > 0, true);
  eq('holes: an empty box (hidden panel) is no hole', edgeSpeed({ x: 200, y: 690 }, a, [{ x: 0, y: 0, w: 0, h: 0 }, { x: 112, y: 646, w: 300, h: 0 }]), edgeSpeed({ x: 200, y: 690 }, a));
  eq('holes: none -> as before', edgeSpeed({ x: 980, y: 300 }, a, []), edgeSpeed({ x: 980, y: 300 }, a));
  eq('bottom: enough room beside the controls -> unchanged; no controls / hidden -> unchanged', [edgeBottom(a, hud), edgeBottom(a, null), edgeBottom(a, { x: 112, y: 646, w: 0, h: 0 })], [700, 700, 700]);
  const narrow = { left: 96, top: 30, right: 390, bottom: 700 };
  const wide = { x: 108, y: 646, w: 390 - 108 - EDGE_FREE_PX + 1, h: 54 };
  eq('bottom: less than EDGE_FREE_PX beside the controls -> the zone starts above them', edgeBottom(narrow, wide), 646);
  eq('bottom: exactly EDGE_FREE_PX left -> unchanged', edgeBottom(narrow, { ...wide, w: wide.w - 1 }), 700);
  eq('bottom: room on the left counts too', edgeBottom(narrow, { ...wide, x: 96 + EDGE_FREE_PX }), 700);
  eq('bottom: controls above the bottom zone -> unchanged', edgeBottom(narrow, { ...wide, y: 500 }), 700);
  const lifted = { ...narrow, bottom: edgeBottom(narrow, wide) };
  eq('narrow window: just above the controls it scrolls down, over them not', [edgeSpeed({ x: 200, y: 640 }, lifted, [wide]).vy > 0, edgeSpeed({ x: 200, y: 660 }, lifted, [wide]).vy], [true, 0]);
}

// D-099: buttons of the empty canvas
{
  const st = (state: 'none' | 'empty' | 'filtered', readOnly = false, locked = false) => emptyActions({ state, readOnly, locked });
  eq('empty canvas: a new card and the templates', st('empty'), ['create', 'templates']);
  eq('empty canvas, read-only / locked: no buttons', [st('empty', true), st('empty', false, true)], [[], []]);
  eq('all hidden by the filter: only „show all lanes“ (also read-only), never templates', [st('filtered'), st('filtered', true)], [['all-lanes'], ['all-lanes']]);
  eq('cards shown: nothing', st('none'), []);
}

// D-101: „Více ▾“ on a phone
{
  eq('Více: arrange and help', moreItems({ readOnly: false, locked: false }), [{ id: 'arrange', disabled: false }, { id: 'help', disabled: false }]);
  eq('Více, locked canvas: arrange greyed', moreItems({ readOnly: false, locked: true }), [{ id: 'arrange', disabled: true }, { id: 'help', disabled: false }]);
  eq('Více, read-only: only the help', moreItems({ readOnly: true, locked: false }), [{ id: 'help', disabled: false }]);
}

// #138: a gesture begun on a lane name in the ruler
{
  const tap = { t: 'select', ids: [] as string[], mode: 'replace' };
  eq('a tap on a lane name (any pointer) selects the lane', [laneLabelAction(tap, 'mouse'), laneLabelAction(tap, 'touch'), laneLabelAction(tap, 'pen')], ['select-lane', 'select-lane', 'select-lane']);
  eq('a double tap on it makes no card under the ruler', laneLabelAction({ t: 'create' }, 'touch'), 'skip');
  eq('a long press with a finger / pen shows the whole name', [laneLabelAction({ t: 'menu', hit: null }, 'touch'), laneLabelAction({ t: 'menu', hit: null }, 'pen')], ['tip', 'tip']);
  eq('a right click keeps the canvas menu', laneLabelAction({ t: 'menu', hit: null }, 'mouse'), null);
  eq('drags and card intents run as on the canvas', [
    laneLabelAction({ t: 'viewport' }, 'touch'),
    laneLabelAction({ t: 'lasso-commit' }, 'mouse'),
    laneLabelAction({ t: 'select', ids: ['b1'], mode: 'replace' }, 'mouse'),
    laneLabelAction({ t: 'menu', hit: 'b1' }, 'touch'),
  ], [null, null, null, null]);
  eq('a pen barrel button / a right button counts as the mouse (the canvas menu)', [laneGestureKind(2, 'pen'), laneGestureKind(5, 'pen'), laneGestureKind(0, 'pen'), laneGestureKind(0, 'touch'), laneGestureKind(2, 'mouse')], ['mouse', 'mouse', 'pen', 'touch', 'mouse']);
  eq('the name of a hidden lane says so', [laneTitle('A-linka', true), laneTitle('A-linka', false)], ['A-linka', 'A-linka – skrytá filtrem']);
  // The real gesture machine on a lane name: what each gesture turns into.
  const env: GestureEnv = { readOnly: false, spaceHeld: false, selectMode: false, selected: new Set(), vp: { x: 0, y: 0, zoom: 1 } };
  const on = (out: Intent[], kind: 'mouse' | 'touch' | 'pen') => out.map((it) => laneLabelAction(it, kind) ?? it.t);
  const s = (id: number, kind: PointerKind, t: number, x = 20, y = 200, button = 0): PointerSample => ({ id, kind, x, y, t, button, shift: false, mod: false, alt: false });
  {
    const g = new Gestures();
    g.pointerDown(s(1, 'touch', 0), null, env);
    eq('finger tap on a name: the lane', on(g.pointerUp(s(1, 'touch', 80), env), 'touch'), ['select-lane']);
    g.pointerDown(s(2, 'touch', 200), null, env);
    eq('finger double tap: no card', on(g.pointerUp(s(2, 'touch', 260), env), 'touch'), ['skip']);
  }
  {
    const g = new Gestures();
    g.pointerDown(s(1, 'touch', 0), null, env);
    eq('finger long press: the bubble', on(g.timer(LONG_PRESS_MS + 5, env), 'touch'), ['tip']);
    eq('the system menu after it: nothing more', g.contextMenu(20, 200, null, env, LONG_PRESS_MS + 50).length, 0);
  }
  {
    const g = new Gestures();
    g.pointerDown(s(1, 'mouse', 0), null, env);
    eq('mouse click on a name: the lane', on(g.pointerUp(s(1, 'mouse', 60), env), 'mouse'), ['select-lane']);
    eq('right click on a name: the canvas menu', on(g.contextMenu(20, 200, null, env, 1000), 'mouse'), ['menu']);
  }
  {
    const g = new Gestures();
    g.pointerDown(s(1, 'touch', 0), null, env);
    const moved = on(g.pointerMove(s(1, 'touch', 30, 80, 260), env), 'touch');
    eq('a drag from a name: a pan, no lane', [moved.includes('select-lane'), moved.includes('tip'), on(g.pointerUp(s(1, 'touch', 60, 80, 260), env), 'touch').includes('select-lane')], [false, false, false]);
  }
}

// ------------------------------------------------------------------ followLanes (#195, D-102 (a))
{
  const b = emptyBoard();
  const x = newBeat(b, 'lane1', 2, { title: 'X' });
  const y = newBeat(b, 'lane1', 30, { title: 'Y' });
  const z = newBeat(b, 'lane2', 3, { title: 'Z' });
  const before = autoLayout(b).lanes;
  const l1 = before.find((l) => l.id === 'lane1')!;
  const pos = (b.canvas.pos ??= {});
  pos[x.id] = { x: 40, y: l1.at + 20 }; // by hand, inside its line's band
  pos[y.id] = { x: 900, y: -500 }; // by hand, freely (above every band)
  x.laneId = 'lane3';
  y.laneId = 'lane3';
  const n = followLanes(b, before, new Map([[x.id, 'lane1'], [y.id, 'lane1'], [z.id, 'lane2']]));
  const l3 = autoLayout(b).lanes.find((l) => l.id === 'lane3')!;
  eq('followLanes: a card placed inside its old band goes to the new one, same distance from its top, x kept', [n, pos[x.id]], [1, { x: 40, y: l3.at + 20 }]);
  eq('… one placed freely stays, an automatic one (no stored place) gets none, an unchanged line is left', [pos[y.id], hasOwn(pos, z.id)], [{ x: 900, y: -500 }, false]);
  const none = emptyBoard();
  const w = newBeat(none, 'lane1', 2, { title: 'W' });
  (none.canvas as { pos?: unknown }).pos = undefined; // the section unknown (an older app's file, D-056)
  const bands = autoLayout(none).lanes;
  w.laneId = 'lane2';
  eq('followLanes: an unknown section of positions stays unknown', [followLanes(none, bands, new Map([[w.id, 'lane1']])), none.canvas.pos], [0, undefined]);
}
{
  // Not the first band, heights that change: lane1 and lane2 have two rows each (4 cards in act 1), lane3 one.
  const b = emptyBoard();
  for (let i = 0; i < 4; i++) newBeat(b, 'lane1', 1 + i, { title: `L${i}` });
  const a = newBeat(b, 'lane2', 1, { title: 'A' });
  for (let i = 0; i < 3; i++) newBeat(b, 'lane2', 2 + i, { title: `M${i}` });
  const before = autoLayout(b).lanes;
  const [l1, l2, l3] = before;
  eq('setup: two rows in lane1 and lane2, one in lane3', [l1.size, l2.at, l2.size, l3.at, l3.size], [304, 304, 304, 608, 168]);
  const pos = (b.canvas.pos ??= {});
  pos[a.id] = { x: 50, y: l2.at + 200 }; // low in the tall band
  a.laneId = 'lane3';
  const after = autoLayout(b).lanes;
  eq('setup: lane2 shrinks to one row, lane3 moves up', [after[1].size, after[2].at], [168, 472]);
  followLanes(b, before, new Map([[a.id, 'lane2']]));
  eq('followLanes: the old band’s top is subtracted, the new band is the one after the change, kept inside it (clamped)', pos[a.id], { x: 50, y: 472 + 168 - CARD_H });
}
{
  // In its band = its middle: a card snapped just above lane2's edge (top in lane1) is in lane2; one whose top is
  // in lane1 but most of it below is not in lane1.
  const b = emptyBoard();
  const u = newBeat(b, 'lane2', 1, { title: 'U' });
  const v = newBeat(b, 'lane1', 1, { title: 'V' });
  const f = newBeat(b, 'lane2', 2, { title: 'F' });
  const before = autoLayout(b).lanes;
  const [, l2] = before;
  const pos = (b.canvas.pos ??= {});
  pos[u.id] = { x: 10, y: l2.at - 40 }; // its middle in lane2
  pos[v.id] = { x: 20, y: l2.at - 40 }; // the same place: its middle is not in lane1
  pos[f.id] = { x: 30, y: 10 }; // freely, inside lane1's band (another line's)
  u.laneId = 'lane3';
  v.laneId = 'lane3';
  f.laneId = 'lane3';
  const n = followLanes(b, before, new Map([[u.id, 'lane2'], [v.id, 'lane1'], [f.id, 'lane2']]));
  const l3 = autoLayout(b).lanes[2];
  eq('followLanes: the middle decides – in its band it follows (at the band’s top), out of it it stays; free inside another line’s band stays', [n, pos[u.id], pos[v.id], pos[f.id]], [1, { x: 10, y: l3.at }, { x: 20, y: l2.at - 40 }, { x: 30, y: 10 }]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
