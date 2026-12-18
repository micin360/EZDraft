/**
 * Beat Board canvas – pure logic (no DOM, testable in Node): the automatic layout of cards without a
 * stored position, screen <-> world coordinates, zoom around a point, "show all", lasso hit test,
 * snapping, and the data commands of the canvas (move, arrange, new card).
 *
 * Coordinates: world pixels (what is stored), screen = world * zoom + (x, y) of the viewport.
 * The automatic layout is a function of the data only (never of the window or the device), so every
 * collaborator sees the same picture, and it is never written – a position is stored only when the
 * user moves a card or asks for "Uspořádat" (D-055).
 */
import { BeatBoardData, CanvasPos, CanvasView, cleanPos, LANE_COLORS, safeKey, Beat } from './types';
import { actIndexAt, actRanges, newBeat, sortBeats, totalLength } from './story';

/** Fixed card size (D-058) – also where stage 2 anchors its arrows. */
export const CARD_W = 224;
export const CARD_H = 120;
export const GAP = 16;
/** Cards per row inside one act × lane cell of the automatic layout. */
export const CELL_COLS = 3;
export const PAD = 24;
export const BAND_W = PAD * 2 + CELL_COLS * CARD_W + (CELL_COLS - 1) * GAP;
export const GRID = 10;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;

export type Pt = CanvasPos;
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export type Viewport = CanvasView;

export interface Band {
  id: string;
  index: number;
  name: string;
  color: string;
  /** World x / width (acts) or y / height (lanes). */
  at: number;
  size: number;
}

export interface Layout {
  /** Where every card is shown: its stored position, else its automatic one. */
  pos: Map<string, Pt>;
  /** Cards without a stored position. */
  auto: Set<string>;
  /** Automatic position of every card (also of placed ones – their slot stays free). */
  autoPos: Map<string, Pt>;
  acts: Band[];
  lanes: Band[];
  /** Bounding box of all cards (null = no cards). */
  bounds: Rect | null;
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/**
 * Automatic layout: acts are columns (bands of fixed width), lanes are rows; inside a cell the cards
 * follow the story order (time, lane, id) in rows of CELL_COLS. A lane is as tall as its fullest cell.
 * Every card has a slot, placed or not, so moving one card never shifts the others.
 */
export function autoLayout(b: BeatBoardData): Pick<Layout, 'autoPos' | 'acts' | 'lanes'> {
  const nActs = b.acts.length;
  const cells = new Map<string, Beat[]>(); // `${lane}|${act}`
  for (const beat of sortBeats(b, b.beats)) {
    const k = `${beat.laneId}|${actIndexAt(b, beat.start)}`;
    const list = cells.get(k);
    if (list) list.push(beat);
    else cells.set(k, [beat]);
  }
  const acts: Band[] = b.acts.map((a, i) => ({ id: a.id, index: i, name: a.name || `Akt ${i + 1}`, color: a.color, at: i * BAND_W, size: BAND_W }));
  const lanes: Band[] = [];
  const autoPos = new Map<string, Pt>();
  let y = 0;
  b.lanes.forEach((lane, li) => {
    let rows = 1;
    for (let ai = 0; ai < nActs; ai++) rows = Math.max(rows, Math.ceil((cells.get(`${lane.id}|${ai}`)?.length ?? 0) / CELL_COLS));
    const hgt = PAD * 2 + rows * CARD_H + (rows - 1) * GAP;
    lanes.push({ id: lane.id, index: li, name: lane.name || 'Linka', color: lane.color, at: y, size: hgt });
    for (let ai = 0; ai < nActs; ai++) {
      (cells.get(`${lane.id}|${ai}`) ?? []).forEach((beat, k) => {
        autoPos.set(beat.id, { x: ai * BAND_W + PAD + (k % CELL_COLS) * (CARD_W + GAP), y: y + PAD + Math.floor(k / CELL_COLS) * (CARD_H + GAP) });
      });
    }
    y += hgt;
  });
  return { autoPos, acts, lanes };
}

/** The shown position of a stored record entry (own property, valid), or null. */
function stored(b: BeatBoardData, id: string): Pt | null {
  const pos = b.canvas.pos;
  if (!pos || !safeKey(id) || !Object.prototype.hasOwnProperty.call(pos, id)) return null;
  return cleanPos(pos[id]);
}

export function layout(b: BeatBoardData): Layout {
  const { autoPos, acts, lanes } = autoLayout(b);
  const pos = new Map<string, Pt>();
  const auto = new Set<string>();
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const beat of b.beats) {
    const s = stored(b, beat.id);
    const p = s ?? autoPos.get(beat.id) ?? { x: 0, y: 0 };
    if (!s) auto.add(beat.id);
    pos.set(beat.id, p);
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + CARD_W);
    y1 = Math.max(y1, p.y + CARD_H);
  }
  return { pos, auto, autoPos, acts, lanes, bounds: b.beats.length ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null };
}

// ------------------------------------------------------------------ viewport

export const toWorld = (vp: Viewport, p: Pt): Pt => ({ x: (p.x - vp.x) / vp.zoom, y: (p.y - vp.y) / vp.zoom });
export const toScreen = (vp: Viewport, p: Pt): Pt => ({ x: p.x * vp.zoom + vp.x, y: p.y * vp.zoom + vp.y });

/** Zoom by `factor` keeping the world point under `anchor` (screen) where it is; 10–400 %. */
export function zoomAt(vp: Viewport, factor: number, anchor: Pt): Viewport {
  const zoom = clamp(vp.zoom * factor, MIN_ZOOM, MAX_ZOOM);
  const w = toWorld(vp, anchor);
  return { zoom, x: anchor.x - w.x * zoom, y: anchor.y - w.y * zoom };
}

export const panBy = (vp: Viewport, dx: number, dy: number): Viewport => ({ ...vp, x: vp.x + dx, y: vp.y + dy });

/**
 * Wheel: Ctrl / Cmd (and a touchpad pinch, which arrives as ctrl+wheel) zooms at the pointer,
 * otherwise the wheel pans (Shift = horizontally). `mode`: WheelEvent.deltaMode (1 = lines).
 */
export function wheelViewport(vp: Viewport, w: { dx: number; dy: number; mode: number; ctrl: boolean; shift: boolean; x: number; y: number }): Viewport {
  const k = w.mode === 1 ? 16 : w.mode === 2 ? 400 : 1;
  const dx = w.dx * k;
  const dy = w.dy * k;
  // One wheel notch (≈100 px) ≈ ×1.18, like the timeline; a touchpad pinch sends small steps.
  if (w.ctrl) return zoomAt(vp, Math.exp(-clamp(dy, -100, 100) / 600), { x: w.x, y: w.y });
  if (w.shift && !dx) return panBy(vp, -dy, 0);
  return panBy(vp, -dx, -dy);
}

/** Two fingers: the world point under the first midpoint follows the midpoint, scaled by the spread. */
export function pinchViewport(vp0: Viewport, a0: Pt, b0: Pt, a1: Pt, b1: Pt): Viewport {
  const d0 = Math.max(1, Math.hypot(b0.x - a0.x, b0.y - a0.y));
  const d1 = Math.max(1, Math.hypot(b1.x - a1.x, b1.y - a1.y));
  const m0 = { x: (a0.x + b0.x) / 2, y: (a0.y + b0.y) / 2 };
  const m1 = { x: (a1.x + b1.x) / 2, y: (a1.y + b1.y) / 2 };
  const zoom = clamp((vp0.zoom * d1) / d0, MIN_ZOOM, MAX_ZOOM);
  const w = toWorld(vp0, m0);
  return { zoom, x: m1.x - w.x * zoom, y: m1.y - w.y * zoom };
}

/** "Zobrazit vše": everything inside the view with a margin, never closer than 100 %. */
export function fitView(bounds: Rect | null, w: number, h: number, pad = 48): Viewport {
  if (!bounds || w <= 0 || h <= 0) return { x: pad, y: pad, zoom: 1 };
  const zoom = clamp(Math.min((w - pad * 2) / Math.max(1, bounds.w), (h - pad * 2) / Math.max(1, bounds.h), 1), MIN_ZOOM, MAX_ZOOM);
  return { zoom, x: (w - bounds.w * zoom) / 2 - bounds.x * zoom, y: (h - bounds.h * zoom) / 2 - bounds.y * zoom };
}

/** A view that shows the card `id` in the middle (when switching to the canvas with a selection). */
export function centerOn(l: Layout, id: string, vp: Viewport, w: number, h: number): Viewport {
  const p = l.pos.get(id);
  if (!p) return vp;
  return { zoom: vp.zoom, x: w / 2 - (p.x + CARD_W / 2) * vp.zoom, y: h / 2 - (p.y + CARD_H / 2) * vp.zoom };
}

/** Cards inside the view (+ margin in screen pixels): only these are in the DOM. */
export function visibleIds(l: Layout, vp: Viewport, w: number, h: number, margin: number): Set<string> {
  const a = toWorld(vp, { x: -margin, y: -margin });
  const z = toWorld(vp, { x: w + margin, y: h + margin });
  const out = new Set<string>();
  for (const [id, p] of l.pos) if (p.x + CARD_W >= a.x && p.x <= z.x && p.y + CARD_H >= a.y && p.y <= z.y) out.add(id);
  return out;
}

// ------------------------------------------------------------------ selection

export function normRect(a: Pt, b: Pt): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

/** Lasso (world rectangle): every card it touches (D-055), whether shown in the DOM or not. */
export function idsInRect(l: Layout, r: Rect, visible: (id: string) => boolean = () => true): string[] {
  const out: string[] = [];
  for (const [id, p] of l.pos) if (visible(id) && p.x <= r.x + r.w && p.x + CARD_W >= r.x && p.y <= r.y + r.h && p.y + CARD_H >= r.y) out.push(id);
  return out;
}

/** The next card in story order (Tab / Shift+Tab). */
export function nextCard(b: BeatBoardData, current: string | null, dir: 1 | -1, visible: (id: string) => boolean = () => true): string | null {
  const order = sortBeats(b, b.beats.filter((x) => visible(x.id))).map((x) => x.id);
  if (!order.length) return null;
  const i = current ? order.indexOf(current) : -1;
  if (i < 0) return dir > 0 ? order[0] : order[order.length - 1];
  return order[(i + dir + order.length) % order.length];
}

/**
 * Tab / Shift+Tab on the canvas: the card to focus, or null = leave the canvas (past the last card,
 * Shift: before the first; also with no visible card) – no keyboard trap (WCAG 2.1.2, D-060).
 */
export function tabTarget(
  b: BeatBoardData,
  current: string | null,
  dir: 1 | -1,
  visible: (id: string) => boolean = () => true,
  fromCanvas = false,
): string | null {
  // From the canvas itself (`fromCanvas`, no card focused): Shift+Tab leaves it, Tab goes to the
  // current card – not past it (D-099).
  if (fromCanvas && dir < 0) return null;
  const order = sortBeats(b, b.beats.filter((x) => visible(x.id))).map((x) => x.id);
  if (!order.length) return null;
  const i = current ? order.indexOf(current) : -1;
  if (fromCanvas) return i < 0 ? order[0] : order[i];
  // No (visible) current card – none selected, or it is gone / filtered out: into the canvas.
  if (i < 0) return dir > 0 ? order[0] : order[order.length - 1];
  const j = i + dir;
  // Past the end: no wrap-around, the canvas is left.
  return j < 0 || j >= order.length ? null : order[j];
}

/**
 * The canvas element's own tabIndex (D-099): out of the Tab order while a card has the focus (Shift+Tab
 * from the first card leaves the canvas in one press), in it otherwise – also when no card could take
 * the focus (filtered out, out of view), so the canvas stays reachable.
 */
export const canvasTabIndex = (focusOnCard: boolean): 0 | -1 => (focusOnCard ? -1 : 0);

/** Story order of the visible cards (`aria-posinset` / `aria-setsize`, D-099): id → 1-based position. */
export function storyPositions(b: BeatBoardData, visible: (id: string) => boolean = () => true): Map<string, number> {
  return new Map(sortBeats(b, b.beats.filter((x) => visible(x.id))).map((x, i) => [x.id, i + 1]));
}

/**
 * Lane of a new card made at a world y (double click, "Nová … zde"; D-060): the lane under it; if the
 * lane filter hides it, `fallback` – or, if that one is hidden too, the first visible lane (never an
 * invisible card); no lanes = `fallback`.
 */
export function laneForPoint(lanes: readonly Band[], y: number, visible: (laneId: string) => boolean, fallback: string): string {
  const id = laneAt(lanes, y);
  if (id && visible(id)) return id;
  if (visible(fallback)) return fallback;
  return lanes.find((l) => visible(l.id))?.id ?? fallback;
}

/** Lane band under a world y (above the first lane = the first, below the last = the last); null = no lanes. */
export function laneAt(lanes: readonly Band[], y: number): string | null {
  if (!lanes.length) return null;
  for (const l of lanes) if (y < l.at + l.size) return l.id;
  return lanes[lanes.length - 1].id;
}

// ------------------------------------------------------------------ commands (change the data)

export const snapTo = (v: number, grid = GRID) => Math.round(v / grid) * grid + 0;

/**
 * Moves cards by (dx, dy) world pixels from where they are shown (stored or automatic), and stores
 * the result – snapped to the grid unless `free` (Alt), whole numbers, within the canvas limits.
 */
export function moveCards(b: BeatBoardData, l: Layout, ids: Iterable<string>, dx: number, dy: number, free = false): number {
  const exist = new Set(b.beats.map((x) => x.id));
  const pos = (b.canvas.pos ??= {});
  let n = 0;
  for (const id of ids) {
    const p = l.pos.get(id);
    if (!p || !exist.has(id) || !safeKey(id)) continue;
    const s = (v: number) => (free ? v : snapTo(v));
    const np = cleanPos({ x: s(p.x + dx), y: s(p.y + dy) });
    if (!np) continue;
    pos[id] = np;
    n++;
  }
  return n;
}

/**
 * Cards whose line changed (#195, D-102 (a)): one placed by hand inside its old line's band (its middle) moves into
 * the new line's band – the same distance from the band's top (kept inside it), x unchanged; one placed
 * elsewhere (freely) stays. `before` = the line bands before the change, `moved` = card id → its old line.
 * Only stored positions change (a missing section stays missing, D-056). Returns how many moved.
 */
export function followLanes(b: BeatBoardData, before: readonly Band[], moved: ReadonlyMap<string, string>): number {
  if (!b.canvas.pos) return 0;
  const after = autoLayout(b).lanes;
  let n = 0;
  for (const [id, from] of moved) {
    const beat = b.beats.find((x) => x.id === id);
    const p = stored(b, id);
    const old = before.find((l) => l.id === from);
    const now = beat && after.find((l) => l.id === beat.laneId);
    if (!beat || !p || !old || !now || beat.laneId === from) continue;
    // In its line's band = the card's middle is (a card snapped just above the band's edge is in the next).
    const mid = p.y + CARD_H / 2;
    if (mid < old.at || mid >= old.at + old.size) continue; // placed freely, not in its line's band
    const y = now.at + Math.max(0, Math.min(p.y - old.at, now.size - CARD_H));
    const np = cleanPos({ x: p.x, y });
    if (!np || np.y === p.y) continue;
    b.canvas.pos[id] = np;
    n++;
  }
  return n;
}

/** "Uspořádat": stores the automatic position of the given cards (all when empty). */
export function arrange(b: BeatBoardData, ids?: Iterable<string>): void {
  const { autoPos } = autoLayout(b);
  const pos = (b.canvas.pos ??= {});
  const list = ids ? [...ids] : b.beats.map((x) => x.id);
  for (const id of list) {
    const p = autoPos.get(id);
    if (p && safeKey(id)) pos[id] = { x: p.x, y: p.y };
  }
}

/**
 * A new card at a world point (double click / tap): a beat in `laneId` that starts in the act whose
 * band is under the point (+0.5 min), 4 min long – so it shows on the timeline and in the acts too –
 * stored centred on the point, snapped to the grid.
 */
export function newCardAt(b: BeatBoardData, at: Pt, laneId: string): Beat {
  const ranges = actRanges(b);
  const ai = clamp(Math.floor(at.x / BAND_W), 0, Math.max(0, ranges.length - 1));
  const start = Math.min((ranges[ai]?.start ?? 0) + 0.5, Math.max(0, totalLength(b) - 0.5));
  const beat = newBeat(b, laneId, start);
  const p = cleanPos({ x: snapTo(at.x - CARD_W / 2), y: snapTo(at.y - CARD_H / 2) });
  if (p) (b.canvas.pos ??= {})[beat.id] = p;
  return beat;
}

/** Card colour: its own, else its lane's. */
export function beatColor(b: BeatBoardData, beat: Beat): string {
  return beat.color || b.lanes.find((l) => l.id === beat.laneId)?.color || LANE_COLORS[0];
}

/** Why the canvas is left: another Beat Board view, another part of the app, another project. */
export type LeaveReason = 'mode' | 'view' | 'project';

/**
 * What happens to „Vybrat“ when the canvas is left (D-067): nothing unless it is on and the canvas
 * was shown; 'keep' / 'off' as set; another project -> off without a question; otherwise asked – at
 * most once per time it was turned on (`asked`).
 */
export function selectOnLeave(s: { on: boolean; shown: boolean; asked: boolean; policy: 'ask' | 'off' | 'keep'; reason: LeaveReason }): 'none' | 'off' | 'ask' {
  if (!s.on) return 'none';
  // Another project: off even when the canvas was left before (it is never carried over).
  if (s.reason === 'project') return 'off';
  if (!s.shown) return 'none';
  if (s.policy === 'off') return 'off';
  if (s.policy === 'keep' || s.asked) return 'none';
  return 'ask';
}

/** Auto-scroll at the edge of the canvas while moving cards or drawing a lasso (D-061 C2). */
export const EDGE_PX = 40;
export const EDGE_SPEED = 800;

/** The visible canvas (without its rulers) in the canvas element's px. */
export interface EdgeArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * How fast the view should scroll for a pointer near the edge (px / s, in the direction the user wants
 * to see more of: +x = right). Zero outside the edge zone; faster the closer to the edge (and beyond
 * it). `area`: the canvas without its rulers.
 */
export function edgeSpeed(p: Pt, area: EdgeArea, holes: readonly Rect[] = []): { vx: number; vy: number } {
  // Over a floating panel (controls, help, lock bar) nothing scrolls (D-099).
  if (holes.some((r) => r.w > 0 && r.h > 0 && p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h)) return { vx: 0, vy: 0 };
  const axis = (v: number, lo: number, hi: number) => {
    if (hi - lo < EDGE_PX * 2) return 0; // too small a canvas: no zones that would always fire
    if (v < lo + EDGE_PX) return -Math.min(1, (lo + EDGE_PX - v) / EDGE_PX) * EDGE_SPEED;
    if (v > hi - EDGE_PX) return Math.min(1, (v - (hi - EDGE_PX)) / EDGE_PX) * EDGE_SPEED;
    return 0;
  };
  return { vx: Math.round(axis(p.x, area.left, area.right)), vy: Math.round(axis(p.y, area.top, area.bottom)) };
}

/** Free bottom edge beside the floating controls below which the bottom zone moves above them (D-099). */
export const EDGE_FREE_PX = 80;

/**
 * The bottom of the auto-scroll area with the floating controls `hud` (canvas px; null / empty = hidden):
 * unchanged while at least EDGE_FREE_PX of the bottom edge is left beside them (the zone works there,
 * the controls are a hole); otherwise (a narrow window) the bottom zone starts just above them.
 */
export function edgeBottom(area: EdgeArea, hud: Rect | null): number {
  if (!hud || hud.w <= 0 || hud.h <= 0) return area.bottom;
  if (hud.y + hud.h <= area.bottom - EDGE_PX) return area.bottom; // above the bottom zone
  const free = Math.max(hud.x - area.left, area.right - (hud.x + hud.w));
  return free >= EDGE_FREE_PX ? area.bottom : Math.min(area.bottom, hud.y);
}

/** Buttons of the empty canvas (D-068, D-099): none when read-only; on a locked canvas no new card nor template. */
export function emptyActions(s: { state: 'none' | 'empty' | 'filtered'; readOnly: boolean; locked: boolean }): ('create' | 'templates' | 'all-lanes')[] {
  if (s.state === 'filtered') return ['all-lanes'];
  if (s.state === 'none' || s.readOnly || s.locked) return [];
  return ['create', 'templates'];
}

/** Items of „Více ▾“ on a phone (#136, D-101): „Uspořádat“ (greyed on a locked canvas, none when
 *  read-only – the same as its button) and the help. */
export function moreItems(s: { readOnly: boolean; locked: boolean }): { id: 'arrange' | 'help'; disabled: boolean }[] {
  return [...(s.readOnly ? [] : [{ id: 'arrange' as const, disabled: s.locked }]), { id: 'help' as const, disabled: false }];
}

/**
 * A gesture that began on a lane name in the left ruler (#138): what it does instead of the canvas intent.
 * A tap (it would clear the selection) selects the lane; a double tap makes no card under the ruler; a
 * long press with a finger / pen shows the whole name (a right click keeps the canvas menu). Null = as usual.
 */
export function laneLabelAction(it: { t: string; ids?: string[]; mode?: string; hit?: string | null }, pointer: 'mouse' | 'touch' | 'pen'): 'select-lane' | 'tip' | 'skip' | null {
  if (it.t === 'select' && it.ids?.length === 0 && it.mode === 'replace') return 'select-lane';
  if (it.t === 'create') return 'skip';
  if (it.t === 'menu' && !it.hit && pointer !== 'mouse') return 'tip';
  return null;
}

/** The pointer a lane-name gesture counts as: any button but the main one (a pen's barrel button) is a right click. */
export function laneGestureKind(button: number, pointerType: string): 'mouse' | 'touch' | 'pen' {
  if (button !== 0) return 'mouse';
  return pointerType === 'touch' ? 'touch' : pointerType === 'pen' ? 'pen' : 'mouse';
}

/** The whole name of a lane in its bubble / tooltip: a lane hidden by the filter says so (#137, #138). */
export function laneTitle(name: string, visible: boolean): string {
  return visible ? name : `${name} – skrytá filtrem`;
}

/** Heights of the inspector's bottom sheet in a narrow window (D-068), as parts of the board's height. */
export type SheetSnap = 'low' | 'mid' | 'high';
export const SHEET_SNAPS: Record<SheetSnap, number> = { low: 0.3, mid: 0.55, high: 0.85 };
const SNAP_ORDER: SheetSnap[] = ['low', 'mid', 'high'];

/** Where a sheet dragged to `px` (of a board `bodyH` high) settles: the nearest height, or closed when pulled far below the lowest. */
export function sheetAfterDrag(px: number, bodyH: number): SheetSnap | 'close' {
  if (bodyH <= 0) return 'low';
  const f = px / bodyH;
  if (f < SHEET_SNAPS.low / 2) return 'close';
  let best: SheetSnap = 'low';
  for (const s of SNAP_ORDER) if (Math.abs(SHEET_SNAPS[s] - f) < Math.abs(SHEET_SNAPS[best] - f)) best = s;
  return best;
}

/** The sheet's height after a key on its handle (↑ / ↓ / Home / End; Enter / Space cycle) – never closed by a key. */
export function sheetAfterKey(cur: SheetSnap, key: string): SheetSnap | null {
  const i = SNAP_ORDER.indexOf(cur);
  if (key === 'ArrowUp') return SNAP_ORDER[Math.min(2, i + 1)];
  if (key === 'ArrowDown') return SNAP_ORDER[Math.max(0, i - 1)];
  if (key === 'Home') return 'low';
  if (key === 'End') return 'high';
  if (key === 'Enter' || key === ' ') return SNAP_ORDER[(i + 1) % 3];
  return null;
}

/**
 * The sheet's height when it opens (D-068): editing (double click, Enter, „Upravit“) at least the middle
 * one; a selection as set – the remembered height (85 % is never remembered), or always low / middle.
 */
export function sheetOnOpen(o: { edit: boolean; setting: 'remember' | 'low' | 'mid'; last: 'low' | 'mid' }): SheetSnap {
  const start: SheetSnap = o.setting === 'remember' ? o.last : o.setting;
  return o.edit && start === 'low' ? 'mid' : start;
}

/** What the canvas says when it shows no card (D-068): nothing, empty, or every card hidden by the lane filter. */
export function emptyState(total: number, visible: number): 'none' | 'empty' | 'filtered' {
  if (total === 0) return 'empty';
  return visible === 0 ? 'filtered' : 'none';
}
