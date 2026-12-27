import { cssZoomOf } from './contentzoom';
import { typingTarget } from './focusreturn';
import { inStep, redrawAround, syncActive } from './livefield';
import { arrange, itemKey } from './sameparts';

/**
 * A view drawn again under the focus (#696, D-246): a collaborator's change shows at once and the element with the
 * focus stays in the page – the very same one, so its caret, its text, an open list and an unfinished composition
 * stay with it and a screen reader reads nothing again. All around it is the new drawing's.
 */

/** What a control is known by; without any a button is known by its words. */
const NAMES = ['key', 'field', 'id', 'scene', 'tab', 'filter', 'act', 'beside', 'focus', 'cmd'] as const;
/** Classes saying how a control stands now, not which one it is. */
const STATES = new Set(['selected', 'on', 'invalid', 'current']);

/** The item `el` is in (never itself), at most `root`. */
function itemOf(el: Element, root: Element): Element {
  for (let x = el.parentElement; x && x !== root; x = x.parentElement) if (itemKey(x)) return x;
  return root;
}

const sign = (el: Element): string => {
  const d = (el as HTMLElement).dataset ?? {};
  const name = NAMES.map((k) => d[k] ?? '').join('|');
  const words = el.matches('button, a') && !NAMES.some((k) => d[k]) ? (el.textContent ?? '') : '';
  const cls = [...el.classList].filter((c) => !STATES.has(c)).slice(0, 2).join(' ');
  return [el.tagName, (el as HTMLInputElement).type ?? '', itemKey(el), name, cls, words].join('~');
};

/** The same item in another drawing; more of them (or none) = not known. */
function sameItem(item: Element, root: Element, fresh: Element): Element | null {
  if (item === root) return fresh;
  const key = itemKey(item);
  const all = [...fresh.querySelectorAll(item.tagName)].filter((x) => itemKey(x) === key);
  return all.length === 1 ? all[0] : null;
}

/** The control of the new drawing that stands for `el` (an element of `root`); null = there is none. */
export function twinOf(el: Element, root: Element, fresh: Element): HTMLElement | null {
  const item = itemOf(el, root);
  const there = sameItem(item, root, fresh);
  if (!there) return null;
  const s = sign(el);
  const like = (it: Element, top: Element) => [...it.querySelectorAll<HTMLElement>(el.tagName)].filter((x) => sign(x) === s && itemOf(x, top) === it);
  const [was, now] = [like(item, root), like(there, fresh)];
  return was.length === now.length ? (now[was.indexOf(el as HTMLElement)] ?? null) : null;
}

/** Whether `el` is written (or chosen) in; else it is only pressed. */
const written = (el: Element): boolean => el.matches('textarea, select, [contenteditable], [data-together], input:not([type="checkbox"]):not([type="radio"]):not([type="button"])');

const attr = (el: Element, from: Element, name: string) => {
  const v = from.getAttribute(name);
  if (v === el.getAttribute(name)) return;
  if (v === null) el.removeAttribute(name);
  else el.setAttribute(name, v);
};

/** The kept control says what the new drawing says about it (its number, its choices, whether it is pressed). */
function follow(el: Element, twin: Element): void {
  if (el.matches('[data-together]')) return;
  if (el instanceof HTMLSelectElement && twin instanceof HTMLSelectElement) {
    const value = twin.value;
    const list = (s: HTMLSelectElement) => s.innerHTML;
    if (list(el) !== list(twin)) el.replaceChildren(...twin.childNodes);
    if (el.value !== value) el.value = value;
  }
  if (written(el)) {
    // (Not all: a field's suggestions, its spelling and its state are its own.)
    for (const n of ['aria-label', 'aria-describedby', 'title', 'placeholder']) attr(el, twin, n);
    if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly !== (twin as HTMLInputElement).readOnly) el.readOnly = (twin as HTMLInputElement).readOnly;
    return;
  }
  // (An item shown by „Ukázat v …“ has the focus only by its tabindex.)
  for (const n of new Set([...el.getAttributeNames(), ...twin.getAttributeNames()])) if (n !== 'tabindex') attr(el, twin, n);
  if (el instanceof HTMLInputElement) el.checked = (twin as HTMLInputElement).checked;
  // (An item with fields in it: what they say is not in its HTML.)
  else if (el.innerHTML !== twin.innerHTML || twin.querySelector('input, textarea, select')) el.replaceChildren(...twin.childNodes);
}

/**
 * `root` drawn again as `fresh` has it; what has the focus stays (`data-together`: the whole group it is a part of).
 * A button the new drawing doesn't have (or has disabled) goes: the focus to its item itself – never to another button
 * or field of it, the key meant for the one would work the other – else `home`. One in a
 * `data-fresh` part (its handler holds what is drawn beside it) is drawn again too and the focus goes to the new one.
 *
 * False = the field being written in has no place in the new drawing (its item is gone, the project is read-only
 * now): nothing is done, the view draws itself once the field is left. The handlers of a kept control are those of
 * its first drawing: they must look their item up by its id.
 *
 * `parts` (#725, sameparts.ts): what is drawn the same as before stays in the page too – only what differs is new.
 */
export function redrawKeeping(root: HTMLElement, fresh: Element, home?: () => void, parts?: string): boolean {
  const a = typingTarget(root);
  if (!a || a === root || !root.contains(a)) {
    if (parts) arrange(root, [...fresh.childNodes], parts);
    else root.replaceChildren(...fresh.childNodes);
    return true;
  }
  const group = a.closest('[data-together]');
  const el = group && root.contains(group) ? group : a;
  const twin = twinOf(el, root, fresh);
  const off = !!twin && (twin as HTMLInputElement).disabled && !(el as HTMLInputElement).disabled;
  const fresher = !written(el) && !!el.closest('[data-fresh]');
  if (twin && !off && !fresher && redrawAround(root, fresh, el, twin, parts)) {
    syncActive(root);
    follow(el, twin);
    // (A choice the list didn't have before: it is the project's, not one made here.)
    if (el instanceof HTMLSelectElement) inStep(el);
    return true;
  }
  if (written(el)) {
    syncActive(root);
    return false;
  }
  const item = itemOf(el, root);
  let there = item === root ? null : sameItem(item, root, fresh);
  if (parts) {
    arrange(root, [...fresh.childNodes], parts);
    if (a === document.activeElement && root.contains(a)) return true; // (of several alike: this one is the same)
    there = item === root ? null : sameItem(item, root, root);
  } else root.replaceChildren(...fresh.childNodes);
  if (a !== document.activeElement && document.activeElement && document.activeElement !== document.body) return true; // (the palette has it)
  const to = (fresher && !off && twin) || (there as HTMLElement | null);
  if (!to) home?.();
  else {
    if (to === there && !to.hasAttribute('tabindex')) to.tabIndex = -1;
    to.focus({ preventScroll: true });
  }
  return true;
}

/** As `redrawKeeping` for a bar of tools: a list that is off now goes too (its choice is saved at once). */
export function redrawBar(bar: HTMLElement, fresh: Element, home: () => void): void {
  if (redrawKeeping(bar, fresh, home)) return;
  bar.replaceChildren(...fresh.childNodes);
  home();
}

/** What an item is known by among those of a scrolled box: also by its control's name or its heading. */
const placeKey = (x: Element): string => {
  const name = (el: Element) => NAMES.map((k) => (el as HTMLElement).dataset?.[k] ?? '').join('|').replace(/^\|+$/, '');
  return itemKey(x) || name(x) || name(x.querySelector('[data-key], [data-field]') ?? x) || (x.firstElementChild?.textContent ?? '').replace(/\d+/g, '').trim();
};

/** How many items on each side of the one being looked at are laid out right after a redraw (more than a screen). */
const NEAR = 60;

/**
 * From what height something in the scrolled `box` is really seen: under a head that sticks at its top (the list's
 * „Originál / Překlad“, #713) – not beside one, nor under a small button in its corner. `items` are not looked into.
 */
function seenFrom(box: HTMLElement, items: string): (r: DOMRect) => number {
  const edge = box.getBoundingClientRect().top;
  const heads: DOMRect[] = [];
  const px = (v: string) => parseFloat(v) || 0;
  const look = (el: Element) => {
    for (const x of el.children) {
      if (x.matches(items)) continue;
      const s = getComputedStyle(x);
      if (s.position !== 'sticky') look(x);
      else if (s.top !== 'auto' && s.top !== '') {
        const r = x.getBoundingClientRect();
        const b = getComputedStyle(box);
        // (Not stuck yet: it is further down, among what scrolls.)
        if (r.height && r.top <= edge + (px(s.top) + px(b.paddingTop) + px(b.borderTopWidth)) * cssZoomOf(box) + 1) heads.push(r);
      }
    }
  };
  if (box.scrollTop > 0) look(box);
  return (r) => Math.max(edge, ...heads.filter((h) => Math.min(h.right, r.right) - Math.max(h.left, r.left) >= r.width / 2).map((h) => h.bottom));
}

/** The `items` of `root` on the screen now, from the top one. */
export function seenItems(root: HTMLElement, items: string): HTMLElement[] {
  const edge = root.getBoundingClientRect();
  const from = seenFrom(root, items);
  const out: HTMLElement[] = [];
  for (const x of root.querySelectorAll<HTMLElement>(items)) {
    const r = x.getBoundingClientRect();
    if (r.top >= edge.bottom) break;
    if (r.height && r.bottom > from(r)) out.push(x);
  }
  return out;
}

/**
 * The heights of `items` drawn only in view (`content-visibility: auto`), before `root` is drawn again: a new element
 * has only the estimated height until the next frame, so a place measured by it would be wrong (#713). The result gives
 * each new one above the height its item had, and those near the first one seen that is still there the height they
 * really have now (the one `holdScroll` holds is on the same screen). What is further down moves nothing: it is left
 * as it is, a long list is quick. Called before `holdScroll` puts the place back.
 */
export function holdHeights(root: HTMLElement, items: string): () => void {
  const was = new Map<string, number>();
  const old = [...root.querySelectorAll<HTMLElement>(items)];
  const zoom = cssZoomOf(root);
  const on = seenItems(root, items);
  const seen = on.map(itemKey);
  for (const x of old.slice(0, on.length ? old.indexOf(on[on.length - 1]) + 1 : 0)) {
    const { height } = x.getBoundingClientRect();
    if (height) was.set(itemKey(x), height / zoom);
  }
  return () => {
    if (!was.size) return; // (drawn for the first time, or not shown: nothing to hold)
    const drawn = new Set(old);
    const now = [...root.querySelectorAll<HTMLElement>(items)];
    if (!now.length) return;
    // The estimate is of the content alone.
    const s = getComputedStyle(now[0]);
    const around = [s.paddingTop, s.paddingBottom, s.borderTopWidth, s.borderBottomWidth].reduce((n, v) => n + (parseFloat(v) || 0), 0);
    const size = (x: HTMLElement, h: number) => x.style.setProperty('contain-intrinsic-size', `auto ${Math.max(0, h - around)}px`);
    const places = new Map(now.map((x, i) => [itemKey(x), i]));
    const at = places.get(seen.find((k) => places.has(k)) ?? '') ?? 0;
    const near: HTMLElement[] = [];
    now.slice(0, at + NEAR + 1).forEach((x, i) => {
      if (drawn.has(x)) return;
      const h = was.get(itemKey(x));
      if (i >= at - NEAR) near.push(x);
      else if (h) size(x, h);
    });
    for (const x of near) x.style.setProperty('content-visibility', 'visible');
    const real = near.map((x) => x.getBoundingClientRect().height / zoom);
    near.forEach((x, i) => {
      x.style.removeProperty('content-visibility');
      if (real[i]) size(x, real[i]);
    });
  };
}

/**
 * Where a scrolled box stands, before it is drawn again; the result puts it back: what has the focus – else the first
 * item whose start is seen, else the one seen in part – at the same height, also when something was added or removed above it. `box` = a selector in `root`
 * ('' = `root` itself), `items` = what is measured in it.
 */
export function holdScroll(root: HTMLElement, box: string, items: string): () => void {
  const find = () => (box ? root.querySelector<HTMLElement>(box) : root);
  const b = find();
  if (!b) return () => {};
  const [top, left] = [b.scrollTop, b.scrollLeft];
  const edge = b.getBoundingClientRect();
  type Mark = { el: Element; key: string; at: number };
  const marks: Mark[] = [];
  /** Seen, but their start is above the box or under its head. */
  const cut: Mark[] = [];
  const from = seenFrom(b, items);
  const mark = (el: Element, key: string) => {
    const r = el.getBoundingClientRect();
    const top = from(r);
    if (r.height && r.bottom > top && r.top < edge.bottom) (key && r.top < top - 0.5 ? cut : marks).push({ el, key, at: r.top - edge.top });
  };
  const a = typingTarget(root);
  if (a && a !== b && b.contains(a)) mark(a, '');
  // (At the very top it stays there: what is added first is seen.)
  const known = (box: Element) => {
    const out = new Map<string, Element | null>();
    for (const x of box.querySelectorAll(items)) {
      const k = placeKey(x);
      if (k) out.set(k, out.has(k) ? null : x); // (two of the same name: neither)
    }
    return out;
  };
  if (top > 0) for (const [k, x] of known(b)) if (x) mark(x, k);
  marks.push(...cut);
  return () => {
    const n = find();
    if (!n) return;
    if (n.scrollTop !== top) n.scrollTop = top;
    if (n.scrollLeft !== left) n.scrollLeft = left;
    if (!marks.length) return;
    const now = known(n);
    for (const m of marks) {
      const el = m.key ? now.get(m.key) : n.contains(m.el) ? m.el : undefined;
      if (!el) continue;
      const by = el.getBoundingClientRect().top - n.getBoundingClientRect().top - m.at;
      if (Math.abs(by) >= 1) n.scrollTop += by / cssZoomOf(n);
      return;
    }
  };
}
