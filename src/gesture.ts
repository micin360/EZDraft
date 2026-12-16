/**
 * Pointer gestures of the Beat Board canvas as a pure state machine (no DOM, testable in Node).
 * The canvas view feeds it pointer samples and what is under the pointer; it answers with intents
 * (select, move preview / commit / cancel, lasso, viewport, menu, create, open). Data is changed
 * only by the view, and only on "move-commit" (pointer up) – never while moving (D-055).
 *
 *  Mouse / pen: drag a card = move (all selected cards); drag empty space = lasso (Shift / Ctrl adds);
 *               Space + drag or the middle button = pan; click = select, Shift / Ctrl + click = toggle;
 *               double click: empty = new card, card = open (inspector).
 *  Touch:       one finger on a card = move, on empty space = pan (lasso in "Vybrat" mode);
 *               two fingers = pan + zoom; long press (400 ms) = select + menu; double tap as above.
 *  Pen:         as the mouse, and a long press opens the menu too (D-060 (5)). While a pen touches the
 *               screen and for a moment after, touches (a resting palm) are ignored; a pen that comes
 *               after a palm cancels what the palm started.
 *  Menu:        the system's context menu after a long press is not opened a second time.
 *  Read-only:   select, lasso and pan only.
 */
import { edgeSpeed, panBy, pinchViewport, Rect, normRect, toScreen, toWorld, Viewport, Pt, type EdgeArea } from './canvas';

export type PointerKind = 'mouse' | 'pen' | 'touch';
export interface PointerSample {
  id: number;
  kind: PointerKind;
  x: number;
  y: number;
  /** Time in ms. */
  t: number;
  button: number;
  shift: boolean;
  /** Ctrl or Cmd. */
  mod: boolean;
  alt: boolean;
}
/** What is under the pointer: a card id, or null for empty space. */
export type Hit = string | null;
export interface GestureEnv {
  readOnly: boolean;
  spaceHeld: boolean;
  /** "Vybrat" mode (touch): one finger on empty space draws a lasso and taps toggle the selection. */
  selectMode: boolean;
  selected: ReadonlySet<string>;
  vp: Viewport;
  /** The visible canvas (for auto-scroll at its edge, C2); none = no auto-scroll. */
  area?: EdgeArea;
  /** Floating panels over the canvas (canvas px): no auto-scroll over them (D-098). */
  holes?: readonly Rect[];
}
export type Intent =
  | { t: 'select'; ids: string[]; mode: 'replace' | 'add' | 'toggle' }
  | { t: 'move-preview'; ids: string[]; dx: number; dy: number; free: boolean }
  | { t: 'move-commit'; ids: string[]; dx: number; dy: number; free: boolean }
  | { t: 'move-cancel'; ids: string[] }
  | { t: 'lasso'; rect: Rect | null; additive: boolean }
  | { t: 'lasso-commit'; rect: Rect; additive: boolean }
  | { t: 'viewport'; vp: Viewport }
  | { t: 'menu'; x: number; y: number; hit: Hit }
  | { t: 'create'; x: number; y: number }
  | { t: 'open'; id: string }
  | { t: 'timer'; ms: number }
  /** Scroll the view (px / s, +x = to the right) while a move / lasso is near the edge; 0, 0 = stop. */
  | { t: 'autoscroll'; vx: number; vy: number };

export const LONG_PRESS_MS = 400;
/** Touches this soon after the pen left the screen are a palm (ignored). */
export const PALM_MS = 500;
/** The system's context menu this soon after a long-press menu is the same press (not shown twice). */
export const MENU_ECHO_MS = 1000;
/** Double click / tap: the mouse like the system default (Windows 500 ms), a finger 300 ms. */
export const DOUBLE_MS = 500;
const DOUBLE_TOUCH_MS = 300;
const DOUBLE_PX = 10;
const threshold = (k: PointerKind) => (k === 'touch' ? 8 : 4);

type State =
  | { s: 'idle' }
  | { s: 'pending'; p: PointerSample; hit: Hit; vp: Viewport; longPress: boolean }
  /** Moves and lassos are anchored in world coordinates: the view may scroll meanwhile (C2). */
  | { s: 'drag'; p: PointerSample; ids: string[]; dx: number; dy: number; w0: Pt }
  | { s: 'lasso'; p: PointerSample; cur: Pt; additive: boolean; w0: Pt }
  | { s: 'pan'; p: PointerSample; vp: Viewport }
  | { s: 'pinch'; a: PointerSample; b: PointerSample; ca: Pt; cb: Pt; vp: Viewport }
  /** Until every finger is lifted (after a pinch, a cancel or a menu). */
  | { s: 'ignore' };

export class Gestures {
  private st: State = { s: 'idle' };
  private down = new Map<number, PointerSample>();
  private lastTap: { t: number; x: number; y: number; hit: Hit } | null = null;
  /** When the pen last touched / left the screen (palm rejection). */
  private penAt = -Infinity;
  /** Touches ignored as a palm, until lifted. */
  private palm = new Set<number>();
  /** When a long press opened the menu, which pointer it was and when that pointer was lifted. */
  private menuAt = -Infinity;
  private menuBy: number | null = null;
  private menuLiftAt = -Infinity;

  /** Clock of the menu times (performance.now in the app; the timer and contextmenu use it too). */
  constructor(private now: () => number = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())) {}

  /** A gesture is running (the view defers collaborators' re-renders meanwhile). */
  get busy(): boolean {
    return this.st.s !== 'idle' && this.st.s !== 'ignore';
  }

  /** Any pointer is held (also while ignoring the rest of a pinch): a lost one must be cleared. */
  get active(): boolean {
    return this.st.s !== 'idle' || this.down.size > 0;
  }

  holds(pointerId: number): boolean {
    return this.down.has(pointerId);
  }

  /** A move or a lasso is running (anchored in the world: a view change moves what it shows). */
  get moving(): boolean {
    return this.st.s === 'drag' || this.st.s === 'lasso';
  }

  /**
   * May the wheel change the view now (D-098)? Always when no gesture runs; during a move / lasso only
   * a pan (`zoom` = Ctrl / Cmd + wheel stays off – the scale under the hand would change); never while
   * panning, pinching or before a press became a move (its anchor is the view at the press).
   */
  wheelAllowed(zoom: boolean): boolean {
    if (!this.busy) return true;
    return this.moving && !zoom;
  }

  /** The pointer that drives the running move / lasso. */
  drives(pointerId: number): boolean {
    return (this.st.s === 'drag' || this.st.s === 'lasso') && this.st.p.id === pointerId;
  }

  private penDown(): boolean {
    for (const q of this.down.values()) if (q.kind === 'pen') return true;
    return false;
  }

  pointerDown(p: PointerSample, hit: Hit, env: GestureEnv): Intent[] {
    // A palm resting next to the pen: touches are ignored while the pen is near.
    if (p.kind === 'touch' && (this.penDown() || p.t - this.penAt < PALM_MS)) {
      this.palm.add(p.id);
      return [];
    }
    const pre: Intent[] = [];
    if (p.kind === 'pen') {
      this.penAt = p.t;
      // The palm came first: what it started ends without changes, the pen takes over.
      const touches = [...this.down.values()].filter((q) => q.kind === 'touch');
      if (touches.length && this.st.s !== 'idle') {
        // A pan / zoom the palm made is undone too (back to where the view was).
        if (this.st.s === 'pan' || this.st.s === 'pinch') pre.push({ t: 'viewport', vp: this.st.vp });
        pre.push(...this.cancel());
        for (const q of touches) this.palm.add(q.id);
        this.down.clear();
        this.st = { s: 'idle' };
      }
    }
    this.down.set(p.id, p);
    return [...pre, ...this.pointerDownInner(p, hit, env)];
  }

  private pointerDownInner(p: PointerSample, hit: Hit, env: GestureEnv): Intent[] {
    const st = this.st;
    // A second finger: whatever one finger was doing becomes a pinch.
    if (p.kind === 'touch' && this.down.size === 2 && (st.s === 'pending' || st.s === 'drag' || st.s === 'pan' || st.s === 'lasso')) {
      const out: Intent[] = [...this.stopScroll()];
      if (st.s === 'drag') out.push({ t: 'move-cancel', ids: st.ids });
      if (st.s === 'lasso') out.push({ t: 'lasso', rect: null, additive: false });
      const [a, b] = [...this.down.values()];
      this.st = { s: 'pinch', a, b, ca: { x: a.x, y: a.y }, cb: { x: b.x, y: b.y }, vp: env.vp };
      return out;
    }
    if (st.s !== 'idle') {
      if (this.down.size > 2 && st.s === 'pinch') return [];
      return [];
    }
    if (p.kind !== 'touch' && (p.button === 1 || (p.button === 0 && env.spaceHeld))) {
      this.st = { s: 'pan', p, vp: env.vp };
      return [];
    }
    if (p.button !== 0) return [];
    const out: Intent[] = [];
    // Mouse / pen on a card that is not selected: select it right away (the inspector follows).
    if (hit && p.kind !== 'touch' && !env.selected.has(hit) && !p.shift && !p.mod) out.push({ t: 'select', ids: [hit], mode: 'replace' });
    // A long press opens the menu with a finger and with a pen (D-060 (5)); never with the mouse.
    const longPress = p.kind !== 'mouse';
    this.st = { s: 'pending', p, hit, vp: env.vp, longPress };
    if (longPress) out.push({ t: 'timer', ms: LONG_PRESS_MS });
    return out;
  }

  pointerMove(p: PointerSample, env: GestureEnv): Intent[] {
    if (!this.down.has(p.id)) return [];
    // Only a pen touching the screen counts (a pen hovering above it never blocks fingers).
    if (p.kind === 'pen') this.penAt = p.t;
    this.down.set(p.id, p);
    const st = this.st;
    switch (st.s) {
      case 'pending': {
        if (st.p.id !== p.id) return [];
        if (Math.hypot(p.x - st.p.x, p.y - st.p.y) < threshold(p.kind)) return [];
        if (st.hit) {
          if (env.readOnly) {
            this.st = p.kind === 'touch' ? { s: 'pan', p: st.p, vp: st.vp } : { s: 'ignore' };
            return this.pointerMove(p, env);
          }
          const ids = env.selected.has(st.hit) ? [...env.selected] : [st.hit];
          const out: Intent[] = [];
          if (!env.selected.has(st.hit)) out.push({ t: 'select', ids: [st.hit], mode: p.shift || p.mod || env.selectMode ? 'add' : 'replace' });
          if (out.length && (p.shift || p.mod || env.selectMode)) ids.push(...env.selected);
          this.st = { s: 'drag', p: st.p, ids: [...new Set(ids)], dx: 0, dy: 0, w0: toWorld(st.vp, st.p) };
          return [...out, ...this.pointerMove(p, env)];
        }
        if (p.kind === 'touch' && !env.selectMode) {
          this.st = { s: 'pan', p: st.p, vp: st.vp };
          return this.pointerMove(p, env);
        }
        this.st = { s: 'lasso', p: st.p, cur: { x: p.x, y: p.y }, additive: st.p.shift || st.p.mod || env.selectMode, w0: toWorld(st.vp, st.p) };
        return this.pointerMove(p, env);
      }
      case 'drag': {
        if (st.p.id !== p.id) return [];
        const w = toWorld(env.vp, p);
        st.dx = w.x - st.w0.x;
        st.dy = w.y - st.w0.y;
        return [{ t: 'move-preview', ids: st.ids, dx: st.dx, dy: st.dy, free: p.alt }, ...this.edge(p, env)];
      }
      case 'lasso': {
        if (st.p.id !== p.id) return [];
        st.cur = { x: p.x, y: p.y };
        return [{ t: 'lasso', rect: normRect(toScreen(env.vp, st.w0), st.cur), additive: st.additive }, ...this.edge(p, env)];
      }
      case 'pan': {
        if (st.p.id !== p.id) return [];
        return [{ t: 'viewport', vp: panBy(st.vp, p.x - st.p.x, p.y - st.p.y) }];
      }
      case 'pinch': {
        if (p.id === st.a.id) st.ca = { x: p.x, y: p.y };
        else if (p.id === st.b.id) st.cb = { x: p.x, y: p.y };
        else return [];
        return [{ t: 'viewport', vp: pinchViewport(st.vp, st.a, st.b, st.ca, st.cb) }];
      }
      default:
        return [];
    }
  }

  pointerUp(p: PointerSample, env: GestureEnv): Intent[] {
    this.palm.delete(p.id);
    if (!this.down.has(p.id)) return [];
    if (p.kind === 'pen') this.penAt = p.t;
    // The press that opened the menu is lifted now: a system menu following the lift is the same press.
    if (this.menuBy === p.id) {
      this.menuLiftAt = this.now();
      this.menuBy = null;
    }
    this.down.delete(p.id);
    const st = this.st;
    let out: Intent[] = [];
    switch (st.s) {
      case 'pending':
        if (st.p.id !== p.id) return [];
        out = this.tap(st.p, st.hit, env);
        break;
      case 'drag':
        if (st.p.id !== p.id) return [];
        // Dragged back to where it started (within the threshold) – in the world, so a move carried
        // by auto-scroll is never lost: no move, nothing stored.
        out =
          Math.hypot(st.dx, st.dy) * env.vp.zoom >= threshold(p.kind)
            ? [{ t: 'move-commit', ids: st.ids, dx: st.dx, dy: st.dy, free: p.alt }]
            : [{ t: 'move-cancel', ids: st.ids }];
        break;
      case 'lasso':
        if (st.p.id !== p.id) return [];
        out = [
          { t: 'lasso', rect: null, additive: st.additive },
          { t: 'lasso-commit', rect: normRect(toScreen(env.vp, st.w0), st.cur), additive: st.additive },
        ];
        break;
      case 'pan':
        if (st.p.id !== p.id) return [];
        break;
      case 'pinch':
        // One finger lifted: nothing else until all are lifted (no accidental pan / move).
        this.st = this.down.size ? { s: 'ignore' } : { s: 'idle' };
        return [];
      case 'ignore':
        if (!this.down.size) this.st = { s: 'idle' };
        return [];
      default:
        return [];
    }
    this.st = this.down.size ? { s: 'ignore' } : { s: 'idle' };
    return [...this.stopScroll(), ...out];
  }

  /** Auto-scroll for a move / lasso near the edge: told only when the speed changes. */
  private scroll = { vx: 0, vy: 0 };
  private edge(p: PointerSample, env: GestureEnv): Intent[] {
    const v = env.area ? edgeSpeed(p, env.area, env.holes) : { vx: 0, vy: 0 };
    if (v.vx === this.scroll.vx && v.vy === this.scroll.vy) return [];
    this.scroll = v;
    return [{ t: 'autoscroll', vx: v.vx, vy: v.vy }];
  }
  private stopScroll(): Intent[] {
    if (!this.scroll.vx && !this.scroll.vy) return [];
    this.scroll = { vx: 0, vy: 0 };
    return [{ t: 'autoscroll', vx: 0, vy: 0 }];
  }

  /** pointercancel / lostpointercapture / window blur: the running gesture ends without changes. */
  cancel(pointerId?: number): Intent[] {
    if (pointerId !== undefined) {
      this.palm.delete(pointerId);
      // A pointer this machine doesn't hold (an ignored palm, a press on the panel): nothing ends.
      if (!this.down.has(pointerId)) return [];
      this.down.delete(pointerId);
    } else {
      this.down.clear();
      this.palm.clear();
    }
    const st = this.st;
    this.st = this.down.size ? { s: 'ignore' } : { s: 'idle' };
    const stop = this.stopScroll();
    if (st.s === 'drag') return [...stop, { t: 'move-cancel', ids: st.ids }];
    if (st.s === 'lasso') return [...stop, { t: 'lasso', rect: null, additive: st.additive }];
    return stop;
  }

  /** Escape: cancels a move or a lasso (the cards go back, nothing is stored). */
  escape(): Intent[] {
    const st = this.st;
    if (st.s !== 'drag' && st.s !== 'lasso') return [];
    this.st = this.down.size ? { s: 'ignore' } : { s: 'idle' };
    return [...this.stopScroll(), ...(st.s === 'drag' ? [{ t: 'move-cancel' as const, ids: st.ids }] : [{ t: 'lasso' as const, rect: null, additive: st.additive }])];
  }

  /** The long-press timer fired (`now` in ms): a finger still down and not moved = select + menu. */
  timer(now: number, env: GestureEnv): Intent[] {
    const st = this.st;
    if (st.s !== 'pending' || !st.longPress || now - st.p.t < LONG_PRESS_MS - 1) return [];
    this.st = { s: 'ignore' };
    const out: Intent[] = [];
    if (st.hit) out.push({ t: 'select', ids: [st.hit], mode: env.selectMode ? 'add' : env.selected.has(st.hit) ? 'add' : 'replace' });
    out.push({ t: 'menu', x: st.p.x, y: st.p.y, hit: st.hit });
    this.lastTap = null;
    this.menuAt = now;
    this.menuBy = st.p.id;
    return out;
  }

  /**
   * Right click / the system's context menu (DOM contextmenu, `now` in ms). Not shown again for a long
   * press that opened the menu already, nor while a finger / pen is held (its long press decides).
   */
  contextMenu(x: number, y: number, hit: Hit, env: GestureEnv, now = Infinity): Intent[] {
    if (now - this.menuAt < MENU_ECHO_MS || now - this.menuLiftAt < MENU_ECHO_MS) return [];
    // A finger / pen still pressing (its long press decides) – not a pen's barrel button (button 2).
    for (const q of this.down.values()) if (q.kind !== 'mouse' && q.button === 0) return [];
    if (this.palm.size) return [];
    const out: Intent[] = [];
    if (hit && !env.selected.has(hit)) out.push({ t: 'select', ids: [hit], mode: 'replace' });
    out.push({ t: 'menu', x, y, hit });
    return out;
  }

  private tap(p: PointerSample, hit: Hit, env: GestureEnv): Intent[] {
    const last = this.lastTap;
    const double = !!last && p.t - last.t <= (p.kind === 'touch' ? DOUBLE_TOUCH_MS : DOUBLE_MS) && Math.hypot(p.x - last.x, p.y - last.y) <= DOUBLE_PX && last.hit === hit;
    this.lastTap = double ? null : { t: p.t, x: p.x, y: p.y, hit };
    if (double) {
      if (hit) return [{ t: 'open', id: hit }];
      return env.readOnly ? [] : [{ t: 'create', x: p.x, y: p.y }];
    }
    if (hit) {
      if (p.shift || p.mod || env.selectMode) return [{ t: 'select', ids: [hit], mode: 'toggle' }];
      return [{ t: 'select', ids: [hit], mode: 'replace' }];
    }
    return p.shift || p.mod || env.selectMode ? [] : [{ t: 'select', ids: [], mode: 'replace' }];
  }
}
