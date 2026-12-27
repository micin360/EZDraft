/**
 * A tiny fake DOM for the menu tests (no dependency): just what src/contextmenu.ts uses – elements
 * with classes, attributes, children, focus and listeners; `document` and `window` listeners with the
 * capture phase; key / click / pointer events dispatched capture (window, document) → target → bubble.
 * Selectors: only class chains like `.a.b`, optionally followed by `:not(:disabled)`.
 * No layout: every box is 100 × 20 at 0, 0 (unless `rect` / `tall` is set). No sequential Tab (that needs a browser).
 */

type Listener = { type: string; fn: (e: FakeEvent) => void; capture: boolean };

export interface FakeEvent {
  type: string;
  target: FakeEl;
  key?: string;
  pointerType?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  defaultPrevented: boolean;
  stopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

class Listeners {
  list: Listener[] = [];
  addEventListener(type: string, fn: (e: FakeEvent) => void, opt?: boolean | { capture?: boolean }) {
    const capture = typeof opt === 'boolean' ? opt : !!opt?.capture;
    if (!this.list.some((l) => l.type === type && l.fn === fn && l.capture === capture)) this.list.push({ type, fn, capture });
  }
  removeEventListener(type: string, fn: (e: FakeEvent) => void, opt?: boolean | { capture?: boolean }) {
    const capture = typeof opt === 'boolean' ? opt : !!opt?.capture;
    this.list = this.list.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
  }
  fire(e: FakeEvent, capture: boolean | null) {
    for (const l of [...this.list]) {
      if (e.stopped) return;
      if (l.type === e.type && (capture === null || l.capture === capture)) l.fn(e);
    }
  }
  count(type?: string) {
    return this.list.filter((l) => !type || l.type === type).length;
  }
}

export class FakeEl extends Listeners {
  children: FakeEl[] = [];
  parentNode: FakeEl | null = null;
  className = '';
  id = '';
  type = '';
  disabled = false;
  hidden = false;
  textContent = '';
  isContentEditable = false;
  style: Record<string, string> = {};
  private attrs = new Map<string, string>();
  constructor(public tagName: string) {
    super();
  }
  get isConnected(): boolean {
    let n: FakeEl | null = this;
    while (n) {
      if (n === doc.body) return true;
      n = n.parentNode;
    }
    return false;
  }
  /** With a scrollbar when lower than its content. */
  get offsetWidth() {
    return this.offsetHeight < this.tall ? 115 : 100;
  }
  /** A set height of the content; the box is no taller than its `max-height`, like in a browser. */
  tall = 20;
  get offsetHeight() {
    return this.style.maxHeight ? Math.min(this.tall, parseFloat(this.style.maxHeight)) : this.tall;
  }
  /** A set box (top / left); otherwise 100 × 20 at the origin. */
  rect: { left: number; top: number } | null = null;
  getBoundingClientRect() {
    const { left, top } = this.rect ?? { left: 0, top: 0 };
    return { left, top, right: left + 100, bottom: top + 20, width: 100, height: 20, x: left, y: top };
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, String(v));
  }
  getAttribute(k: string) {
    return this.attrs.get(k) ?? null;
  }
  append(...xs: FakeEl[]) {
    for (const x of xs) {
      x.remove();
      x.parentNode = this;
      this.children.push(x);
    }
  }
  remove() {
    if (!this.parentNode) return;
    const p = this.parentNode;
    p.children = p.children.filter((c) => c !== this);
    this.parentNode = null;
    if (doc.activeElement && !doc.activeElement.isConnected) doc.activeElement = doc.body;
  }
  contains(n: unknown): boolean {
    let x = n as FakeEl | null;
    while (x) {
      if (x === this) return true;
      x = x.parentNode;
    }
    return false;
  }
  focus(_opts?: unknown) {
    if (this.isConnected && !this.disabled) doc.activeElement = this;
  }
  matches(sel: string): boolean {
    const notDisabled = sel.endsWith(':not(:disabled)');
    const classes = sel.replace(':not(:disabled)', '').split('.').filter(Boolean);
    const own = this.className.split(/\s+/);
    return classes.every((c) => own.includes(c)) && (!notDisabled || !this.disabled);
  }
  querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (e: FakeEl) => {
      for (const c of e.children) {
        if (c.matches(sel)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }
}

class FakeDocument extends Listeners {
  body = new FakeEl('body');
  activeElement: FakeEl = this.body;
  createElement(tag: string) {
    return new FakeEl(tag);
  }
}

const doc = new FakeDocument();
const win = Object.assign(new Listeners(), { innerWidth: 1280, innerHeight: 800 });

const g = globalThis as Record<string, unknown>;
g.document = doc;
g.window = win;
g.HTMLElement = FakeEl;

export const fakeDocument = doc;
export const fakeWindow = win;

function event(type: string, target: FakeEl, extra: Partial<FakeEvent> = {}): FakeEvent {
  return {
    type,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() {
      this.defaultPrevented = true;
    },
    stopPropagation() {
      this.stopped = true;
    },
    ...extra,
  };
}

/** Dispatches like a browser: capture on window, document, ancestors; the target; bubbling back. */
export function dispatch(type: string, target: FakeEl, extra: Partial<FakeEvent> = {}): FakeEvent {
  const e = event(type, target, extra);
  const path: FakeEl[] = [];
  for (let n: FakeEl | null = target.parentNode; n; n = n.parentNode) path.unshift(n);
  win.fire(e, true);
  if (!e.stopped) doc.fire(e, true);
  for (const n of path) if (!e.stopped) n.fire(e, true);
  if (!e.stopped) target.fire(e, null);
  for (const n of [...path].reverse()) if (!e.stopped) n.fire(e, false);
  if (!e.stopped) doc.fire(e, false);
  if (!e.stopped) win.fire(e, false);
  return e;
}

/** A key pressed on the focused element. */
export const key = (k: string, shiftKey = false, mods: Partial<FakeEvent> = {}) => dispatch('keydown', doc.activeElement, { key: k, shiftKey, ...mods });
export const click = (el: FakeEl) => dispatch('click', el);
export const pointer = (type: string, el: FakeEl, pointerType = 'mouse') => dispatch(type, el, { pointerType });
export const tick = () => new Promise<void>((r) => setTimeout(r, 0));
