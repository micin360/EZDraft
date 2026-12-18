/**
 * Drag & drop between several vertical lists (stripboard: scene bank <-> shooting days) built on
 * Pointer Events (mouse, pen, touch).
 *
 *  - the whole item is picked up and follows the pointer, a dashed placeholder shows where it lands
 *  - the target list is the one under the pointer (or the drop zone around it, e.g. a day's header)
 *  - the position is decided by the centre of the dragged item, so it doesn't matter where it was grabbed
 *  - items of the affected lists glide out of the way (FLIP); lists auto-scroll near their edges
 *  - mouse / pen: drag after a few pixels; touch: long-press; Escape cancels
 */
import { cssZoomOf } from './contentzoom';

export interface MultiSortOptions {
  /** Draggable items (direct children of a list). */
  item: string;
  /** Lists that hold items. */
  list: string;
  /** Larger drop areas, each containing exactly one list (e.g. a whole day incl. its header). */
  zone?: string;
  /** Parts of an item that keep their own behaviour (inputs, buttons …). */
  ignore?: string;
  /** Scrollable containers that auto-scroll while dragging near their top / bottom edge. */
  scrollers(): HTMLElement[];
  /** May this item be dropped into this list? */
  accepts?(item: HTMLElement, list: HTMLElement): boolean;
  /** `index` = final position in `to`, counted without the dragged item. */
  onDrop(item: HTMLElement, from: HTMLElement, to: HTMLElement, index: number): void;
  /**
   * A touch long press lifted without moving (the item picked up, never dragged): put back and handed here
   * instead (e.g. the item's menu – WebKit on the iPad sends no contextmenu). None = put back, as before.
   */
  onHold?(item: HTMLElement, x: number, y: number): void;
}

const THRESHOLD = 5;
const LONG_PRESS_MS = 300;
const ANIM_MS = 170;
const EASE = 'cubic-bezier(.2,.7,.3,1)';

export function enableMultiSort(root: HTMLElement, opts: MultiSortOptions): { isDragging(): boolean; cancel(): void } {
  let dragging = false;
  /** Ends the press in progress (waiting or dragging) without a drop – e.g. its long press opened a menu. */
  let cancelPress: (() => void) | null = null;

  // A touch drag must not scroll the page under the finger.
  document.addEventListener('touchmove', (e) => dragging && e.cancelable && e.preventDefault(), { passive: false });

  root.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || dragging) return;
    const target = e.target as HTMLElement;
    const item = target.closest<HTMLElement>(opts.item);
    if (!item || !root.contains(item) || !item.parentElement?.matches(opts.list)) return;
    if (opts.ignore && target.closest(opts.ignore)) return;
    const touch = e.pointerType === 'touch';
    if (!touch) e.preventDefault(); // no text selection

    const pid = e.pointerId;
    const x0 = e.clientX;
    const y0 = e.clientY;
    let lastX = x0;
    let lastY = y0;
    let session: Session | null = null;
    let timer = 0;
    /** The finger moved since the item was picked up (a drag, not a hold). */
    let dragged = false;

    const begin = () => {
      dragging = true;
      session = startDrag(root, item, opts, x0, y0, () => (dragging = false));
      session.move(lastX, lastY);
    };
    const cleanup = () => {
      clearTimeout(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey, true);
      cancelPress = null;
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      lastX = ev.clientX;
      lastY = ev.clientY;
      if (session) {
        ev.preventDefault();
        if (Math.hypot(lastX - x0, lastY - y0) > 10) dragged = true;
        session.move(lastX, lastY);
        return;
      }
      const dist = Math.hypot(lastX - x0, lastY - y0);
      if (touch) {
        if (dist > 10) cleanup(); // scrolling, not dragging
      } else if (dist > THRESHOLD) begin();
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      cleanup();
      if (session && touch && !dragged && opts.onHold) {
        session.finish(false);
        suppressNextClick();
        opts.onHold(item, x0, y0);
      } else if (session) {
        session.finish(true);
        suppressNextClick();
      }
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== pid) return;
      cleanup();
      session?.finish(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !session) return;
      ev.preventDefault();
      ev.stopPropagation();
      cleanup();
      session.finish(false);
    };
    cancelPress = () => {
      cleanup();
      session?.finish(false);
    };
    if (touch) timer = window.setTimeout(begin, LONG_PRESS_MS);
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey, true);
  });

  return { isDragging: () => dragging, cancel: () => cancelPress?.() };
}

function suppressNextClick() {
  const stop = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
  };
  window.addEventListener('click', stop, true);
  setTimeout(() => window.removeEventListener('click', stop, true), 0);
}

interface Session {
  move(x: number, y: number): void;
  finish(commit: boolean): void;
}

function startDrag(root: HTMLElement, item: HTMLElement, opts: MultiSortOptions, x0: number, y0: number, ended: () => void): Session {
  const from = item.parentElement as HTMLElement;
  const itemsOf = (list: HTMLElement) => (Array.from(list.children) as HTMLElement[]).filter((c) => c !== item && c.matches(opts.item));
  const fromIndex = itemsOf(from).filter((c) => c.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING).length;
  const rect = item.getBoundingClientRect();
  // Rects are in screen px; inside a zoomed workspace written lengths are not (D-089).
  const z = cssZoomOf(root);
  const saved = item.getAttribute('style');

  const ph = document.createElement('div');
  ph.className = 'ms-placeholder';
  ph.style.height = `${rect.height / z}px`;
  from.insertBefore(ph, item);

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
  document.body.classList.add('is-sorting');

  let px = x0;
  let py = y0;
  let done = false;
  const follow = () => (item.style.transform = `translate(${(px - x0) / z}px, ${(py - y0) / z}px) scale(1.02)`);
  follow();

  const listUnder = (x: number, y: number): HTMLElement | null => {
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el || !root.contains(el)) return null;
    const direct = el.closest<HTMLElement>(opts.list);
    const zone = opts.zone ? el.closest<HTMLElement>(opts.zone) : null;
    const list = direct ?? zone?.querySelector<HTMLElement>(opts.list) ?? null;
    if (!list || !root.contains(list)) return null;
    return !opts.accepts || opts.accepts(item, list) ? list : null;
  };

  /** Position in `list` for the dragged item's centre (layout offsets ignore running animations). */
  const indexIn = (list: HTMLElement): number => {
    const others = itemsOf(list);
    const lr = list.getBoundingClientRect();
    const cy = (rect.top + rect.height / 2 + (py - y0) - lr.top) / z - list.clientTop + list.scrollTop;
    const kids = Array.from(list.children);
    const phPos = ph.parentElement === list ? kids.indexOf(ph) : -1;
    const shift = phPos === -1 ? 0 : ph.offsetHeight + (parseFloat(getComputedStyle(ph).marginBottom) || 0);
    let idx = 0;
    others.forEach((o, i) => {
      let top = o.offsetTop;
      if (phPos !== -1 && kids.indexOf(o) > phPos) top -= shift; // measure as if the placeholder weren't there
      if (cy > top + o.offsetHeight / 2) idx = i + 1;
    });
    return idx;
  };

  const phIndex = () => {
    const list = ph.parentElement as HTMLElement;
    return itemsOf(list).filter((c) => c.compareDocumentPosition(ph) & Node.DOCUMENT_POSITION_FOLLOWING).length;
  };

  /** Moves the placeholder; items of the lists involved glide to their new place (relative to their list). */
  const placeAt = (list: HTMLElement, idx: number) => {
    const old = ph.parentElement as HTMLElement;
    if (old === list && phIndex() === idx) return;
    const lists = old === list ? [list] : [old, list];
    const firsts = new Map<HTMLElement, { x: number; y: number }>();
    const base = new Map(lists.map((l) => [l, l.getBoundingClientRect()]));
    for (const l of lists) {
      const b = base.get(l)!;
      for (const o of itemsOf(l)) {
        const r = o.getBoundingClientRect();
        firsts.set(o, { x: r.left - b.left, y: r.top - b.top });
      }
    }
    const others = itemsOf(list);
    const ref = others[idx] ?? (others.length ? others[others.length - 1].nextSibling : list.firstChild);
    list.insertBefore(ph, ref);
    for (const l of lists) {
      const b = l.getBoundingClientRect();
      for (const o of itemsOf(l)) {
        const f = firsts.get(o);
        if (!f) continue;
        const r = o.getBoundingClientRect();
        for (const a of o.getAnimations()) a.cancel();
        const dx = (f.x - (r.left - b.left)) / z;
        const dy = (f.y - (r.top - b.top)) / z;
        if (dx || dy) o.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: ANIM_MS, easing: EASE });
      }
    }
  };

  const retarget = () => {
    // Outside every list that accepts the item: the placeholder stays where it is.
    const list = listUnder(px, py);
    if (list) placeAt(list, indexIn(list));
  };

  // Auto-scroll
  let raf = 0;
  const tick = () => {
    if (done) return;
    const edge = 60;
    const speed = (d: number) => Math.min(22, Math.ceil(d / 3));
    for (const sc of opts.scrollers()) {
      const r = sc.getBoundingClientRect();
      // Horizontal scrollers (e.g. a row of columns): scroll left / right near their side edges.
      if (sc.scrollWidth > sc.clientWidth + 1 && py >= r.top && py <= r.bottom) {
        let hx = 0;
        if (px < r.left + edge) hx = -speed(r.left + edge - px);
        else if (px > r.right - edge) hx = speed(px - (r.right - edge));
        if (hx) {
          const before = sc.scrollLeft;
          sc.scrollLeft += hx;
          if (sc.scrollLeft !== before) retarget();
        }
      }
      if (px < r.left || px > r.right || sc.scrollHeight <= sc.clientHeight + 1) continue;
      let v = 0;
      if (py < r.top + edge) v = -speed(r.top + edge - py);
      else if (py > r.bottom - edge) v = speed(py - (r.bottom - edge));
      if (v) {
        const before = sc.scrollTop;
        sc.scrollTop += v;
        if (sc.scrollTop !== before) retarget();
      }
    }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);

  return {
    move(x, y) {
      if (done) return;
      px = x;
      py = y;
      follow();
      retarget();
    },
    finish(commit) {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      if (!commit) placeAt(from, fromIndex);
      const to = ph.parentElement as HTMLElement;
      const index = phIndex();
      const t = ph.getBoundingClientRect();
      item.style.transition = `transform ${ANIM_MS}ms ${EASE}`;
      item.style.transform = `translate(${(t.left - rect.left) / z}px, ${(t.top - rect.top) / z}px)`;
      window.setTimeout(() => {
        if (saved === null) item.removeAttribute('style');
        else item.setAttribute('style', saved);
        item.classList.remove('drag-floating');
        to.insertBefore(item, ph);
        ph.remove();
        document.body.classList.remove('is-sorting');
        ended();
        if (commit && (to !== from || index !== fromIndex)) opts.onDrop(item, from, to, index);
      }, ANIM_MS);
    },
  };
}
