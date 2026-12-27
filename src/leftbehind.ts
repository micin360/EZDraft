import { announce } from './announce';
import { afterMenu } from './contextmenu';
import { typingTarget } from './focusreturn';
import type { Project } from './types';

/**
 * An item a collaborator deleted while the focus is in it (#620). A view does not draw itself again under a field
 * being written in, so the deleted day / row / card stays on the screen – until the field is left, wherever the
 * focus goes: also into another field of the same item (Tab), where a view would wait on and one could write into
 * what is no more. Then the item goes, the focus moves to its neighbour (or to the view itself) and it is said once.
 */
export interface LeftBehindOptions {
  /** Where the items are drawn; while the focus is in it, the view waits with its drawing. */
  root: HTMLElement;
  /** The items drawn now (one whole panel with the chosen item is an item too). */
  items(): Iterable<HTMLElement>;
  /** Their list when it is drawn beside them: the neighbours are looked for in it. */
  list?(): Iterable<HTMLElement>;
  /** `<kind>:<id>` of an item (of the list) – it is found by it again after the view is drawn. */
  key(item: HTMLElement): string;
  /** Whether the item is in the project (`kind` and `id` of its key). */
  there(kind: string, id: string): boolean;
  /** Its conflicts: a text kept there says so itself. */
  project(): Pick<Project, 'mergeConflicts'>;
  /** Draws the view (or the part with the item) again. */
  draw(): void;
  /** The view keeps the focus and a text being written by itself when drawn; else only the item is taken away then. */
  drawsAround?: boolean;
  /** Where the focus goes with no neighbour. */
  home(): void;
  /** Whether something is being written in the focused element; else (a button) the item goes at once. */
  writing?(el: Element): boolean;
}

export const GONE_UNDER_CARET = 'Položku mezitím smazal kolega.';

const FIELD = 'input:not([type="checkbox"]):not([type="button"]), textarea, select, [contenteditable]';
const FOCUSABLE = 'input, textarea, select, button, a[href], [tabindex]:not([tabindex="-1"])';

// A press of the mouse (a finger) in progress: its click comes after the release – nothing is drawn under it (#486).
let pointer = false;
// The space bar presses a button (a check box) too: its click comes when the key is released (#653).
let space = false;
const pressed = () => pointer || space;
let after: (() => void)[] = [];
/**
 * The field the focus is just leaving (#636): a browser sends its `change` and `blur` while nothing has the focus
 * yet. A view drawn in them replaces the field (the button) the focus is on its way to – the click or Tab ends
 * nowhere and what is typed is lost.
 */
let leaving: Element | null = null;
const nowhere = () => !document.activeElement || document.activeElement === document.body;
if (typeof document !== 'undefined') {
  document.addEventListener('pointerdown', () => (pointer = true), true);
  const released = () => {
    // (What finds the other one still pressed waits again.)
    const list = after;
    after = [];
    // The click is dispatched right after the release, before any timer.
    if (list.length) setTimeout(() => list.forEach((f) => f()), 0);
  };
  const up = () => {
    pointer = false;
    released();
  };
  document.addEventListener('pointerup', up, true);
  document.addEventListener('pointercancel', up, true);
  document.addEventListener('keydown', (e) => e.key === ' ' && e.target instanceof HTMLElement && e.target.matches('button, input[type="checkbox"]') && (space = true), true);
  const spaceUp = () => {
    if (!space) return;
    space = false;
    released();
  };
  document.addEventListener('keyup', (e) => (e.key === ' ' || e.code === 'Space') && spaceUp(), true);
  window.addEventListener('blur', spaceUp);
  const leave = (e: Event) => {
    const el = e.target;
    if (!(el instanceof HTMLElement) || !el.matches(FIELD) || !nowhere()) return;
    leaving = el;
    // The focus arrives in the same task.
    setTimeout(() => leaving === el && (leaving = null), 0);
  };
  document.addEventListener('change', leave, true);
  document.addEventListener('blur', leave, true);
}

/** The focus is on its way from a field of `root` to another place: nothing in it is drawn now (`focusout` follows). */
export const leavingField = (root: Element): boolean => !!leaving && nowhere() && root.contains(leaving);

/** Runs `draw` now, or after the click in progress and the menu it opened: neither loses its button (#486, #636). */
export function afterClick(draw: () => void): void {
  if (pressed()) after.push(() => afterClick(draw));
  // (A menu closed by a press beside it: that click counts too.)
  else afterMenu(() => (pressed() ? void after.push(() => afterClick(draw)) : draw()));
}

const waiting = new WeakSet<Element>();
/** As `leavingField`; `draw` runs once the focus has arrived (`afterClick`, when the mouse moved it). */
export function onceLeft(root: Element, draw: () => void): boolean {
  if (!leavingField(root)) return false;
  if (waiting.has(root)) return true;
  waiting.add(root);
  const now = () => {
    waiting.delete(root);
    draw();
  };
  setTimeout(() => afterClick(now), 0);
  return true;
}

/** What in `el` takes the focus (itself first). */
function focusable(el: HTMLElement): HTMLElement | null {
  const ok = (x: HTMLElement) => !(x as HTMLInputElement).disabled && !x.closest('[hidden]');
  if (el.matches(FOCUSABLE)) return ok(el) ? el : null;
  return [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].find(ok) ?? null;
}

/** The view itself takes the focus, named for a screen reader. */
export function focusView(root: HTMLElement, name: string): void {
  if (!root.hasAttribute('tabindex')) root.tabIndex = -1;
  if (!root.hasAttribute('aria-label')) {
    root.setAttribute('role', 'region');
    root.setAttribute('aria-label', name);
  }
  root.focus({ preventScroll: true });
}

export class LeftBehind {
  /** The items still drawn that are gone from the project: their key then, the neighbours' keys (the nearest first). */
  private gone = new Map<HTMLElement, { key: string; near: string[] }>();
  /** Drawing now, or a change made here is being saved: nothing is taken for a collaborator's deletion. */
  private quiet = 0;

  private there(key: string): boolean {
    const at = key.indexOf(':');
    return this.o.there(key.slice(0, at), key.slice(at + 1));
  }

  constructor(private o: LeftBehindOptions) {
    // (In the capture phase: before the field's own handlers, which may draw the view.)
    o.root.addEventListener(
      'blur',
      (e) => {
        const from = this.itemOf(e.target as Node);
        const to = e.relatedTarget as Node | null;
        if (from) setTimeout(() => this.leave(from, e.target as Element, !!to && from.contains(to)), 0);
      },
      true,
    );
  }

  /** The outermost deleted item the node is in. */
  private itemOf(node: Node | null): HTMLElement | null {
    let out: HTMLElement | null = null;
    if (node) for (const el of this.gone.keys()) if (el.contains(node) && (!out || el.contains(out))) out = el;
    return out;
  }

  /** Runs a change made here (it may tell the view): an item it deletes is not a collaborator's. */
  quietly<T>(f: () => T): T {
    this.quiet++;
    try {
      return f();
    } finally {
      this.quiet--;
    }
  }

  /** The deleted item with the focus goes now (its text was saved by a key); false = there is none. */
  go(): boolean {
    const from = this.itemOf(document.activeElement);
    return !!from && this.leave(from, null, true);
  }

  /** Whether the element is in an item known to be gone. */
  holds(el: Element): boolean {
    return !!this.itemOf(el);
  }

  /**
   * The project changed from elsewhere and the view (still as drawn before) waits with its drawing: remembers what
   * is gone. True = the focus was in such an item with nothing being written: the view is drawn already.
   */
  mark(): boolean {
    if (this.quiet) return false;
    // The focus elsewhere: the view draws itself, nothing is left behind (a panel would stay the same element).
    const a = typingTarget(this.o.root);
    if (!a || !this.o.root.contains(a)) {
      this.gone.clear();
      return false;
    }
    for (const [el, g] of this.gone) if (!el.isConnected || this.o.key(el) !== g.key || this.there(g.key)) this.gone.delete(el);
    const all = [...this.o.items()];
    for (const el of all) if (!this.gone.has(el) && !this.there(this.o.key(el))) this.gone.set(el, { key: this.o.key(el), near: this.around(el, all) });
    const from = this.itemOf(a);
    if (!from || a !== document.activeElement || (this.o.writing ? this.o.writing(a) : a.matches(FIELD))) return false;
    return this.leave(from, null, true);
  }

  private around(el: HTMLElement, all: HTMLElement[]): string[] {
    const key = this.o.key(el);
    const kind = (k: string) => k.slice(0, k.indexOf(':'));
    const list = this.o.list ? [...this.o.list()] : all;
    const at = list.findIndex((x) => x === el || (!!this.o.list && this.o.key(x) === key));
    const near = [...list.slice(at + 1), ...list.slice(0, Math.max(at, 0)).reverse()].filter((x) => this.there(this.o.key(x)) && kind(this.o.key(x)) === kind(key));
    const beside = near.filter((x) => x.parentElement === el.parentElement);
    const over = all.filter((x) => x !== el && x.contains(el) && this.there(this.o.key(x))).reverse();
    return [...beside, ...over, ...near.filter((x) => !beside.includes(x))].map((x) => this.o.key(x));
  }

  /** `field` left (null = nothing was written); `within` = the focus went to another part of the item. */
  private leave(from: HTMLElement, field: Element | null, within: boolean): boolean {
    const g = this.gone.get(from);
    if (!g) return false;
    if (pressed()) {
      after.push(() => this.leave(from, field, within));
      return false;
    }
    const a = typingTarget(this.o.root);
    // Another window, the palette over the field: it is not left.
    if (field && a === field && from.contains(a)) return false;
    // (With the deleted items in it: a text written into a strip of a deleted day is kept under the strip.)
    const ids = new Set([...this.gone].filter(([el]) => from.contains(el)).map(([, x]) => x.key.slice(x.key.indexOf(':') + 1)));
    this.gone.delete(from);
    // Brought back meanwhile (a collaborator's Zpět).
    if (this.there(g.key)) return false;
    // Another item was chosen into the panel meanwhile: the deleted one is off the screen.
    if (from.isConnected && this.o.key(from) !== g.key) {
      this.say(ids);
      return false;
    }
    // Into another deleted item: not to be written in either.
    const inside = !!a && (from.contains(a) || this.holds(a));
    const nowhere = !a || a === document.body;
    const near = inside || !nowhere ? this.o.root.contains(a) : within;
    if (from.isConnected) {
      if (!inside && !nowhere && near && !this.o.drawsAround) {
        // (The same item elsewhere in the view too: the other pane, its row in the list.)
        for (const x of [...this.o.items(), ...(this.o.list?.() ?? [])]) if (this.o.key(x) === g.key) x.remove();
      } else this.quietly(() => this.o.draw());
    }
    const now = document.activeElement;
    if (inside || (near && (!now || now === document.body))) this.focusNear(g.near);
    this.say(ids);
    return true;
  }

  /** Said once – a text that was kept says so itself (`lost`, goneedit.ts – it may come a moment later). */
  private say(ids: ReadonlySet<string>) {
    setTimeout(() => {
      if (!this.o.project().mergeConflicts?.some((c) => c.kind === 'deleted' && c.state === 'open' && ids.has(c.place?.item ?? ''))) announce(GONE_UNDER_CARET);
    }, 0);
  }

  private focusNear(keys: string[]) {
    const drawn = new Map([...(this.o.list ?? this.o.items)()].map((x) => [this.o.key(x), x]));
    for (const k of keys) {
      const el = drawn.get(k);
      const to = el && focusable(el);
      if (!to) continue;
      to.focus();
      return;
    }
    this.o.home();
  }
}
