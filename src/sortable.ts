/**
 * Visual drag & drop reordering built on Pointer Events (mouse, pen, touch).
 *
 * The whole item is picked up and follows the pointer, a dashed placeholder keeps its slot and
 * the other items slide out of the way (FLIP animation via the Web Animations API).
 *
 *  - mouse / pen: press anywhere on the item and move a few pixels
 *  - touch: long-press the item (so normal scrolling still works), or drag the handle right away
 *  - Escape cancels the drag
 */
import { cssZoomOf } from './contentzoom';

export interface SortableOptions {
  /** Selector of the sortable items (direct children of the container). */
  item: string;
  /** Optional grip that starts dragging immediately, also on touch. */
  handle?: string;
  /** Elements inside an item that must keep their own behaviour (inputs, buttons…). */
  ignore?: string;
  /** 'list' = vertical list, 'row' = horizontal list, 'grid' = wrapping grid of cards. */
  layout: 'list' | 'row' | 'grid';
  /** Scrollable ancestor that auto-scrolls while dragging near its edges. */
  scroller?: HTMLElement;
  /** Positions are indices within the rendered items; `toPos` is the final position. */
  onDrop(fromPos: number, toPos: number): void;
  /** Called once the drag really starts (after the threshold / long-press). */
  onStart?(fromPos: number, touch: boolean): void;
  /** The drag is over, dropped or not: what was not redrawn meanwhile (isSorting) can be now. */
  onEnd?(): void;
  /** Touch long-press released without moving (the touch equivalent of a right click). */
  onPress?(pos: number, x: number, y: number): void;
}

const DRAG_THRESHOLD = 6;
const LONG_PRESS_MS = 300;
const ANIM_MS = 180;
const EASE = 'cubic-bezier(.2,.7,.3,1)';

let activeDrag = false;
let globalsInstalled = false;

/** True while a drag is running in this container – callers should not re-render it. */
export function isSorting(container: HTMLElement): boolean {
  return container.dataset.sorting === '1';
}

function installGlobals() {
  if (globalsInstalled) return;
  globalsInstalled = true;
  // Once a touch drag has started, stop the page from scrolling under the finger.
  document.addEventListener('touchmove', (e) => activeDrag && e.cancelable && e.preventDefault(), { passive: false });
  document.addEventListener('contextmenu', (e) => activeDrag && e.preventDefault());
}

function suppressNextClick() {
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', stop, true);
  setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

export function enableSortable(container: HTMLElement, opts: SortableOptions) {
  installGlobals();
  if (getComputedStyle(container).position === 'static') container.style.position = 'relative';

  container.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || activeDrag) return;
    const target = e.target as HTMLElement;
    const item = target.closest<HTMLElement>(opts.item);
    if (!item || item.parentElement !== container) return;
    const onHandle = !!(opts.handle && target.closest(opts.handle));
    if (!onHandle && opts.ignore && target.closest(opts.ignore)) return;

    const touch = e.pointerType === 'touch';
    if (!touch || onHandle) e.preventDefault(); // no text selection / focus jump

    const pid = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let lastX = startX;
    let lastY = startY;
    let session: DragSession | null = null;
    let timer = 0;

    const begin = (): DragSession => {
      session = startDrag(container, item, opts, startX, startY, touch);
      return session;
    };

    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
    };

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (session) {
        ev.preventDefault();
        session.move(lastX, lastY);
        return;
      }
      const dist = Math.hypot(lastX - startX, lastY - startY);
      if (touch && !onHandle) {
        if (dist > 10) cleanup(); // the finger is scrolling, not dragging
        return;
      }
      if (item.parentElement !== container) return cleanup(); // drawn anew since it was pressed
      if (dist > (onHandle ? 2 : DRAG_THRESHOLD)) begin().move(lastX, lastY);
    };

    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      cleanup();
      if (session) {
        session.drop();
        suppressNextClick();
      }
    };

    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      cleanup();
      session?.cancel();
    };

    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !session) return;
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
      session.cancel();
      suppressNextClick();
    };

    if (touch && !onHandle) {
      timer = window.setTimeout(() => {
        if (item.parentElement !== container) return cleanup();
        begin().move(lastX, lastY);
        navigator.vibrate?.(8);
      }, LONG_PRESS_MS);
    }

    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  });
}

interface DragSession {
  move(x: number, y: number): void;
  drop(): void;
  cancel(): void;
}

function startDrag(
  container: HTMLElement,
  item: HTMLElement,
  opts: SortableOptions,
  x0: number,
  y0: number,
  touch: boolean,
): DragSession {
  const all = Array.from(container.children).filter((c) => c.matches(opts.item)) as HTMLElement[];
  const from = all.indexOf(item);
  const others = all.filter((el) => el !== item);
  const rect = item.getBoundingClientRect();
  // Rects are in screen px; inside a zoomed workspace written lengths are not (D-089).
  const z = cssZoomOf(container);
  const savedStyle = item.getAttribute('style');

  // Placeholder keeps the slot.
  const ph = document.createElement(item.tagName);
  ph.className = 'sort-placeholder';
  ph.style.height = `${rect.height / z}px`;
  // Row and grid items keep the dragged item's width (grid is also used by flex card rows).
  if (opts.layout !== 'list') ph.style.width = `${rect.width / z}px`;
  container.insertBefore(ph, item);

  // Lift the item out of the flow; it now follows the pointer.
  Object.assign(item.style, {
    position: 'fixed',
    left: `${rect.left / z}px`,
    top: `${rect.top / z}px`,
    width: `${rect.width / z}px`,
    height: `${rect.height / z}px`,
    margin: '0',
    zIndex: '1000',
    pointerEvents: 'none',
    boxSizing: 'border-box',
  });
  item.classList.add('drag-floating');
  container.dataset.sorting = '1';
  document.body.classList.add('is-sorting');
  activeDrag = true;
  // The owner can highlight / open the dragged item now; touch is skipped so the editor
  // keyboard doesn't pop up in the middle of a long-press drag.
  opts.onStart?.(from, touch);

  const lift = opts.layout === 'grid' ? ' scale(1.04)' : ' scale(1.03)';
  let px = x0;
  let py = y0;
  let done = false;
  let travelled = 0;

  const follow = () => {
    item.style.transform = `translate(${(px - x0) / z}px, ${(py - y0) / z}px)${lift}`;
  };
  follow();

  const phIndex = () => {
    const kids = Array.from(container.children);
    const p = kids.indexOf(ph);
    return others.filter((o) => kids.indexOf(o) < p).length;
  };

  /**
   * Reference point in the container's layout coordinates (offsetTop/Left ignore running animations).
   * List: the pointer. Grid: the centre of the floating card – what the user sees overlapping a slot,
   * no matter where on the card they grabbed it.
   */
  const local = () => {
    const cr = container.getBoundingClientRect();
    const vx = opts.layout === 'grid' ? rect.left + rect.width / 2 + (px - x0) : px;
    const vy = opts.layout === 'grid' ? rect.top + rect.height / 2 + (py - y0) : py;
    return {
      x: (vx - cr.left) / z - container.clientLeft + container.scrollLeft,
      y: (vy - cr.top) / z - container.clientTop + container.scrollTop,
    };
  };

  const targetIndex = (): number => {
    const { x, y } = local();
    if (opts.layout === 'list') {
      // Midpoints measured as if the placeholder were not there -> no flip-flopping.
      const p = phIndex();
      const shift = ph.offsetHeight + (parseFloat(getComputedStyle(ph).marginBottom) || 0);
      let idx = 0;
      others.forEach((o, i) => {
        let mid = o.offsetTop + o.offsetHeight / 2;
        if (i >= p) mid -= shift;
        if (y > mid) idx = i + 1;
      });
      return idx;
    }
    if (opts.layout === 'row') {
      // Horizontal list: the same midpoint rule as the vertical one, along x.
      const p = phIndex();
      const gap = parseFloat(getComputedStyle(container).columnGap) || 0;
      const shift = ph.offsetWidth + gap;
      let idx = 0;
      others.forEach((o, i) => {
        let mid = o.offsetLeft + o.offsetWidth / 2;
        if (i >= p) mid -= shift;
        if (x > mid) idx = i + 1;
      });
      return idx;
    }
    // Grid: the set of slot positions doesn't change when items swap, so pick the slot under the pointer.
    const kids = Array.from(container.children) as HTMLElement[];
    const slots = kids.filter((c) => c === ph || others.includes(c));
    const lastSlot = slots[slots.length - 1];
    // Over a trailing non-sortable tile (e.g. "+ add") or in the empty space right of the last
    // card in its row -> last position (otherwise the nearest card could be one row above).
    const trailing = kids.slice(kids.indexOf(lastSlot) + 1).filter((c) => c !== item);
    const over = (s: HTMLElement) => x >= s.offsetLeft && x <= s.offsetLeft + s.offsetWidth && y >= s.offsetTop && y <= s.offsetTop + s.offsetHeight;
    if (trailing.some(over)) return slots.length - 1;
    if (y >= lastSlot.offsetTop && y <= lastSlot.offsetTop + lastSlot.offsetHeight && x > lastSlot.offsetLeft + lastSlot.offsetWidth) return slots.length - 1;
    let best = 0;
    let bestD = Infinity;
    slots.forEach((s, k) => {
      const inside = over(s);
      const d = inside ? -1 : Math.hypot(x - (s.offsetLeft + s.offsetWidth / 2), y - (s.offsetTop + s.offsetHeight / 2));
      if (d < bestD) {
        bestD = d;
        best = k;
      }
    });
    return best;
  };

  /** Moves the placeholder and lets the other items glide to their new places (FLIP). */
  const placeAt = (idx: number) => {
    if (idx === phIndex()) return;
    const firsts = new Map(others.map((o) => [o, o.getBoundingClientRect()]));
    // Last position = right after the last sortable item, never behind other children of the
    // container (e.g. an "add" tile that must stay at the end).
    const last = others[others.length - 1];
    container.insertBefore(ph, others[idx] ?? last?.nextSibling ?? null);
    for (const o of others) for (const a of o.getAnimations()) a.cancel();
    for (const o of others) {
      const f = firsts.get(o)!;
      const l = o.getBoundingClientRect();
      const dx = (f.left - l.left) / z;
      const dy = (f.top - l.top) / z;
      if (dx || dy) {
        o.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: ANIM_MS, easing: EASE });
      }
    }
  };

  // Auto-scroll near the edges of the scroll container.
  let raf = 0;
  const tick = () => {
    const sc = opts.scroller;
    if (sc && !done) {
      const r = sc.getBoundingClientRect();
      const edge = 56;
      let vx = 0;
      let vy = 0;
      if (px < r.left + edge) vx = -Math.min(20, Math.ceil((r.left + edge - px) / 3));
      else if (px > r.right - edge) vx = Math.min(20, Math.ceil((px - (r.right - edge)) / 3));
      if (py < r.top + edge) vy = -Math.min(20, Math.ceil((r.top + edge - py) / 3));
      else if (py > r.bottom - edge) vy = Math.min(20, Math.ceil((py - (r.bottom - edge)) / 3));
      if (vx || vy) {
        const bx = sc.scrollLeft;
        const by = sc.scrollTop;
        if (vx) sc.scrollLeft += vx;
        if (vy) sc.scrollTop += vy;
        if (sc.scrollLeft !== bx || sc.scrollTop !== by) placeAt(targetIndex());
      }
    }
    if (!done) raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  const finish = (commit: boolean) => {
    if (done) return;
    done = true;
    cancelAnimationFrame(raf);
    if (!commit) placeAt(from);
    const to = phIndex();
    const pressed = commit && touch && travelled < 10 && to === from;

    // Settle the floating item into the placeholder.
    const t = ph.getBoundingClientRect();
    item.style.transition = `transform ${ANIM_MS}ms ${EASE}`;
    item.style.transform = `translate(${(t.left - rect.left) / z}px, ${(t.top - rect.top) / z}px)`;

    window.setTimeout(() => {
      if (savedStyle === null) item.removeAttribute('style');
      else item.setAttribute('style', savedStyle);
      item.classList.remove('drag-floating');
      container.insertBefore(item, ph);
      ph.remove();
      delete container.dataset.sorting;
      document.body.classList.remove('is-sorting');
      activeDrag = false;
      if (commit && to !== from) opts.onDrop(from, to);
      else if (pressed) opts.onPress?.(from, x0, y0);
      opts.onEnd?.();
    }, ANIM_MS);
  };

  return {
    move(x, y) {
      if (done) return;
      px = x;
      py = y;
      travelled = Math.max(travelled, Math.hypot(x - x0, y - y0));
      follow();
      placeAt(targetIndex());
    },
    drop: () => finish(true),
    cancel: () => finish(false),
  };
}
