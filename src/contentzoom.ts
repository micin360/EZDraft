/**
 * Zooming a workspace's content with two fingers or a touchpad pinch (issue #85, D-089): the page itself
 * never zooms (`user-scalable=no`), so the bars, panels and status bar keep their size; the content of
 * the workspace does. The Editor zooms its paper and the canvas its own view (their own code); the
 * Beat Board timeline its time scale; the rest scale with CSS `zoom`, remembered per workspace on the
 * device. Pure maths + one small DOM helper; tested in Node.
 */

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2;

export function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
}

/** A stored zoom; undefined = invalid (the default applies). */
export function parseZoom(raw: string): number | undefined {
  const n = Number(raw);
  return raw.trim() !== '' && Number.isFinite(n) && n >= ZOOM_MIN && n <= ZOOM_MAX ? clampZoom(n) : undefined;
}

/** The zoom after a pinch from `d0` to `d1` px between the fingers, starting at `z0`. */
export function pinchZoom(z0: number, d0: number, d1: number): number {
  return d0 > 0 && d1 > 0 ? clampZoom(z0 * (d1 / d0)) : clampZoom(z0);
}

/** The zoom after a Ctrl / ⌘ wheel step (a touchpad pinch arrives as one), like the paper's. */
export function wheelZoom(z0: number, deltaY: number): number {
  return clampZoom(z0 * Math.exp(-deltaY * 0.004));
}

export interface PinchTarget {
  /** Current zoom when a pinch starts. */
  get(): number;
  /** The new zoom (also for each wheel step); `x`/`y` = the centre in client coordinates. */
  set(z: number, x: number, y: number): void;
  /** Gestures that start here belong to someone else (e.g. the canvas, a text field). */
  skip?(target: Element): boolean;
}

/** Two fingers and Ctrl / ⌘ + wheel on `el` zoom through `t`; returns the detach function. */
export function attachPinch(el: HTMLElement, t: PinchTarget): () => void {
  let d0 = 0;
  let z0 = 1;
  const dist = (a: Touch, b: Touch) => Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
  const skipped = (e: Event) => typeof Element !== 'undefined' && e.target instanceof Element && !!t.skip?.(e.target);
  const start = (e: TouchEvent) => {
    if (e.touches.length === 2 && !skipped(e)) {
      d0 = dist(e.touches[0], e.touches[1]);
      z0 = t.get();
    } else d0 = 0;
  };
  const move = (e: TouchEvent) => {
    if (e.defaultPrevented || e.touches.length !== 2 || !d0) return;
    e.preventDefault();
    const [a, b] = [e.touches[0], e.touches[1]];
    t.set(pinchZoom(z0, d0, dist(a, b)), (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
  };
  const end = (e: TouchEvent) => {
    if (e.touches.length < 2) d0 = 0;
  };
  const wheel = (e: WheelEvent) => {
    if (e.defaultPrevented || (!e.ctrlKey && !e.metaKey) || skipped(e)) return;
    e.preventDefault();
    t.set(wheelZoom(t.get(), e.deltaY), e.clientX, e.clientY);
  };
  el.addEventListener('touchstart', start, { passive: true });
  el.addEventListener('touchmove', move, { passive: false });
  el.addEventListener('touchend', end, { passive: true });
  el.addEventListener('touchcancel', end, { passive: true });
  el.addEventListener('wheel', wheel, { passive: false });
  return () => {
    el.removeEventListener('touchstart', start);
    el.removeEventListener('touchmove', move);
    el.removeEventListener('touchend', end);
    el.removeEventListener('touchcancel', end);
    el.removeEventListener('wheel', wheel);
  };
}
