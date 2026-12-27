/**
 * Menus: context menu (right click / long-press) and the "Soubor" menu, with submenus.
 * Works with mouse, keyboard (arrows, Home / End, Enter, Esc, →/←, Tab) and touch (tap opens a submenu).
 * Esc / ← close only the topmost submenu (focus back on the item that opened it); Tab closes the menu;
 * a letter goes to the next item starting with it. Every menu is named (#131).
 */
import { buttonName } from './btnname';
import { captureFocus, restoreFocus, returnAfterDialog, writtenIn, type FocusReturn } from './focusreturn';

export interface MenuItem {
  label: string;
  danger?: boolean;
  disabled?: boolean;
  /** Shortcut hint shown on the right, e.g. "Ctrl+S". */
  hint?: string;
  separator?: boolean;
  submenu?: MenuItem[];
  action?(): void;
}

export interface MenuOptions {
  /** The menu's name for screen readers; default = the button that opened it, else „Nabídka“ (#131). */
  label?: string;
  /**
   * The button that opens this menu (a menu button): names the menu, carries `aria-expanded` while it
   * is open and gets the focus back – also where a click does not focus a button (WebKit; #131). Who was writing in a
   * field when they clicked it goes on writing there instead, their caret and selection as they were (#763).
   */
  opener?: HTMLElement;
  /** Where the focus goes back after Esc / a chosen item; default = the element focused at opening
   * (not a contenteditable – focusing it again could move its caret). false = never. */
  returnFocus?: HTMLElement | false;
  /** Used instead when the return element is no longer in the document (e.g. a deleted card). */
  fallbackFocus?: HTMLElement;
  /** Replaces the focus return after Esc / a chosen item / Tab (e.g. the caret and selection in the
   * script, D-099). Runs before the chosen item's action. */
  restore?: (reason: 'escape' | 'item') => void;
  /** What was clicked: the menu goes into its modal dialog also when nothing in the dialog has the focus (#694). */
  target?: Element | null;
}

/** Why the menu closed. */
export type CloseReason = 'escape' | 'item' | 'outside' | 'scroll' | 'resize' | 'blur' | 'api';

/** Minimal focus target, so the choice below is testable without a DOM. */
export interface Focusable {
  readonly isConnected: boolean;
}

/**
 * Where the focus goes when the menu closes: back to `returnTo` (or `fallback` if it left the
 * document) after Esc or a chosen item – the keyboard user stays where they were; nowhere (null) when
 * the user clicked / scrolled elsewhere or the window changed – the focus is already where they put it.
 */
export function focusAfterClose<T extends Focusable>(reason: CloseReason, returnTo: T | null, fallback: T | null): T | null {
  if (reason !== 'escape' && reason !== 'item') return null;
  if (returnTo?.isConnected) return returnTo;
  return fallback?.isConnected ? fallback : null;
}

let stack: HTMLElement[] = [];
/** openers[i] = the item that opened the menu at level i (none for level 0). */
let openers: (HTMLElement | null)[] = [];
let listening = false;
let returnTo: HTMLElement | null = null;
let fallbackFocus: HTMLElement | null = null;
let restore: MenuOptions['restore'] | null = null;
/** The field written in before the open menu, with its caret; `toField` = the focus goes back to it (#763). */
let wrote: FocusReturn | null = null;
let toField = false;

/** The last press: on what, and the field that was written in – once the click comes, the button may have the focus. */
let press: { on: Node; field: FocusReturn | null } | null = null;
/** The menu is used by a finger or a pen: a field given the focus back would open the keyboard on the screen (D-099). */
let touch = false;
/** The field an item's command was given the focus in: a second menu it opens goes back there too. */
let given: Element | null = null;
const writing = (): FocusReturn | null => (writtenIn(document.activeElement) ? captureFocus(document, false) : null);
if (typeof document !== 'undefined') {
  // (A button pressed by a key later on is not the one pressed by the mouse before.)
  document.addEventListener?.('keydown', () => void (press = given = null), true);
  document.addEventListener?.(
    'pointerdown',
    (e) => {
      const on = e.target as Node;
      touch = !!e.pointerType && e.pointerType !== 'mouse';
      // (Another menu's button pressed while one is open: the field before that one.)
      given = null;
      press = { on, field: stack.length ? wrote : document.activeElement?.contains(on) ? null : writing() };
    },
    true,
  );
}

/** Marks `el` as a menu button from the start: announced as one and collapsed until its menu opens (#136). */
export function menuButton<T extends HTMLElement>(el: T): T {
  el.setAttribute('aria-haspopup', 'menu');
  el.setAttribute('aria-expanded', 'false');
  return el;
}

export function showContextMenu(x: number, y: number, items: MenuItem[], opts: MenuOptions = {}) {
  // A second press on the button whose menu is open closes it (a menu button toggles, #136).
  const pressed = press && opts.opener?.contains(press.on) ? press.field : null;
  press = null;
  if (opts.opener && stack.length && openers[0] === opts.opener) {
    close('escape');
    return;
  }
  // The focused element before this menu (if one is open, the one before that menu).
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const before = stack.some((m) => m.contains(active)) ? returnTo : active;
  const chained = !!given && given === document.activeElement;
  given = null;
  // (A menu without a button only remembers the field, for a button pressed while it is open.)
  const field = pressed ?? (opts.opener && !chained ? null : writing());
  close('api');
  wrote = field;
  toField = (!!opts.opener || chained) && opts.returnFocus === undefined && !opts.restore;
  returnTo =
    opts.returnFocus === false
      ? null
      : (opts.returnFocus ?? opts.opener ?? (before && before !== document.body && !before.isContentEditable ? before : null));
  fallbackFocus = opts.returnFocus === false ? null : (opts.fallbackFocus ?? null);
  restore = opts.restore ?? null;
  // Named by the focused button only when the menu opens at it (a right click elsewhere keeps an older
  // focus – that button did not open this menu).
  const at = before?.getBoundingClientRect();
  const fromIt = !!at && x >= at.left - 8 && x <= at.right + 8 && y >= at.top - 8 && y <= at.bottom + 16;
  openLevel(0, x, y, items, undefined, opts.opener ?? null, opts.label ?? menuLabel(opts.opener ?? (fromIt ? before : null)), opts.target);
  // A menu button: announced as one, expanded while the menu is open (collapsed again on close).
  opts.opener?.setAttribute('aria-haspopup', 'menu');
  opts.opener?.setAttribute('aria-expanded', 'true');
  if (!listening) {
    listening = true;
    // At once: a click or Esc right after may come before any timer (#781). (The opening event is past them already.)
    document.addEventListener('pointerdown', onOutside, true);
    window.addEventListener('keydown', onKey, true);
    document.addEventListener('click', onClick, true);
    // Register after the opening event has finished propagating.
    setTimeout(() => {
      if (!listening) return;
      document.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onResize);
      window.addEventListener('blur', onBlur);
    }, 0);
  }
}

/** The name of a menu opened from `el`: the opening button's visible words (#131). */
export function menuLabel(
  el: { tagName?: string; textContent: string | null; getAttribute(k: string): string | null; children?: ArrayLike<{ textContent: string | null }> } | null,
): string {
  if (!el || el.tagName?.toLowerCase() !== 'button') return 'Nabídka';
  // A button made of parts (a project card: name + path / date) – its first part names it.
  const parts = el.children && el.children.length > 1 ? el.children[0] : el;
  const text = (parts.textContent ?? '').trim();
  const name = buttonName(text, el.getAttribute('aria-label') ?? undefined);
  return name ?? (/[\p{L}\p{N}]/u.test(text) ? text : 'Nabídka');
}

/** First letters for type-ahead: lower case, without diacritics („Š“ = „s“). */
const fold = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('cs');

/**
 * Type-ahead (#131): the index of the next label after `from` (cyclic) that starts with `key`;
 * -1 = none. Pure, so it is testable without a DOM.
 */
export function typeAhead(labels: readonly string[], from: number, key: string): number {
  const k = fold(key);
  if (!k.trim()) return -1;
  for (let n = 1; n <= labels.length; n++) {
    const j = (from + n + labels.length) % labels.length;
    if (fold(labels[j].trim()).startsWith(k)) return j;
  }
  return -1;
}

function openLevel(level: number, x: number, y: number, items: MenuItem[], anchor?: DOMRect, opener: HTMLElement | null = null, name = 'Nabídka', target: Element | null = null) {
  // The menu of a button: kept off the button – above it when there is no room below (#136).
  const button = level === 0 ? opener?.getBoundingClientRect() : undefined;
  removeLevels(level);
  openers[level] = opener;
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', name);
  // NVDA reads a menu's items, never the menu's own name: the group around them says it (#598, D-211).
  const group = document.createElement('div');
  group.className = 'ctx-group';
  group.setAttribute('role', name === 'Nabídka' ? 'none' : 'group');
  if (name !== 'Nabídka') group.setAttribute('aria-label', name);
  menu.append(group);
  for (const it of items) {
    if (it.separator) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      s.setAttribute('role', 'separator');
      group.append(s);
      continue;
    }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'ctx-item' + (it.danger ? ' danger' : '') + (it.submenu ? ' has-sub' : '');
    b.setAttribute('role', 'menuitem');
    b.disabled = !!it.disabled;
    const label = document.createElement('span');
    label.textContent = it.label;
    b.append(label);
    if (it.hint || it.submenu) {
      const hint = document.createElement('span');
      hint.className = 'ctx-hint';
      if (it.submenu) hint.setAttribute('aria-hidden', 'true'); // „▸“ is not read out
      hint.textContent = it.submenu ? '▸' : it.hint!;
      b.append(hint);
    }
    if (it.submenu) {
      b.setAttribute('aria-haspopup', 'menu');
      b.setAttribute('aria-expanded', 'false');
      const openSub = () => {
        // Already open from this item (the mouse moving over it again): kept – rebuilding it would
        // drop the focus inside it (#131).
        if (stack[level + 1] && openers[level + 1] === b) return;
        const r = b.getBoundingClientRect();
        openLevel(level + 1, r.right - 4, r.top - 4, it.submenu!, r, b, it.label);
        b.setAttribute('aria-expanded', 'true');
      };
      b.addEventListener('click', openSub);
      b.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && openSub());
      b.addEventListener('keydown', (e) => {
        // → / Enter / Space: open and go into the submenu (a click alone – mouse, touch – only opens it).
        if (e.key === 'ArrowRight' || e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          openSub();
          stack[level + 1]?.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')?.focus();
        }
      });
    } else {
      b.addEventListener('click', () => {
        // Focus back first, so an action that moves the focus itself (inspector, dialog) wins.
        const field = close('item');
        // (A dialog it opens gives the focus back to the field when closed, the caret goes with it.)
        given = field && field.el;
        if (field) returnAfterDialog(field);
        it.action?.();
      });
      // Hovering a plain item closes a deeper submenu.
      b.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') removeLevels(level + 1);
      });
    }
    group.append(b);
  }
  // Opened from a modal dialog: inside it (the top layer), else the page under the dialog is inert and covers it.
  // (Its opener, else the focused element: a right click or Shift+F10 in the dialog; a submenu next to its root.)
  const from = opener ?? (document.activeElement as HTMLElement | null);
  const dialog = target?.closest('dialog[open]') ?? (typeof from?.closest === 'function' ? from.closest('dialog[open]') : null);
  ((level > 0 ? stack[0]?.parentNode : null) ?? dialog ?? document.body).append(menu);
  // Never taller than the window: a long menu scrolls inside itself, so every item can be reached
  // with the mouse – the „Soubor“ menu in a small window (#483). Set before measuring.
  menu.style.maxHeight = `${Math.max(0, window.innerHeight - 16)}px`;
  const h = menu.offsetHeight;
  let left = x;
  let top = y;
  let height = h;
  // (A right click on the button opens its menu at the pointer, within the button: only pushed into the window.
  // Its whole pixels may be a part of one above the button's edge.)
  const atButton = !!button && (y >= button.bottom || y < button.top - 1);
  const over = atButton && y < button.top && y + h > button.top;
  if (button && (over || top + h > window.innerHeight - 8)) {
    if (button.top - h - 4 >= 8) top = button.top - h - 4;
    else if (atButton) {
      const at = offButton(button, y, menu.offsetWidth, h);
      left = at.left ?? left;
      top = at.top;
      height = at.height;
      if (height < h) menu.style.maxHeight = `${height}px`;
    }
  }
  const w = menu.offsetWidth; // (measured once lower: a scrollbar may have made it wider)
  // A submenu that doesn't fit on the right opens on the left of its parent item.
  if (left + w > window.innerWidth - 8) left = anchor ? anchor.left - w + 4 : window.innerWidth - w - 8;
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, Math.min(top, window.innerHeight - height - 8))}px`;
  stack[level] = menu;
  if (level === 0) menu.querySelector<HTMLElement>('.ctx-item:not(:disabled)')?.focus({ preventScroll: true });
}

/** Less room than this (about three items) below and above a button: its menu opens next to it, if it fits there. */
const LOW = 120;

/**
 * The place of a button's menu (`w` × `h`) that fits neither below the button nor above it (#796): the side with more
 * room, lower and scrolled inside; next to the button when both are too low. Never over the button – a second press
 * on it closes the menu, it does not choose an item.
 */
function offButton(button: DOMRect, y: number, w: number, h: number): { left?: number; top: number; height: number } {
  const under = Math.max(8, y >= button.bottom ? y : button.bottom + 4);
  const below = window.innerHeight - 8 - under;
  const above = button.top - 4 - 8;
  if (h <= below) return { top: under, height: h };
  if (Math.max(below, above) < LOW) {
    const left = button.right + 4 + w <= window.innerWidth - 8 ? button.right + 4 : button.left - 4 - w;
    if (left >= 8) return { left, top: under, height: h }; // (pushed up into the window: it is not over the button)
  }
  return below >= above ? { top: under, height: Math.max(0, below) } : { top: 8, height: above };
}

/** Closes the menu without moving the focus. */
export function closeContextMenu() {
  close('api');
}

/** Removes the menus from `level` up; their openers are collapsed again. */
function removeLevels(level: number) {
  for (const m of stack.splice(level)) m.remove();
  for (const o of openers.splice(level)) o?.setAttribute('aria-expanded', 'false');
}

/** Closes the submenu at `level` (> 0) and focuses the item that opened it (Esc / ←). */
function closeLevel(level: number) {
  const opener = openers[level];
  removeLevels(level);
  if (opener?.isConnected) opener.focus();
  else stack[level - 1]?.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')?.focus();
}

let waiting: (() => void)[] = [];
/** Runs `f` now, or once the open menu is closed (its choice done): its opener is not replaced under it (#636). */
export function afterMenu(f: () => void): void {
  if (stack.length) waiting.push(f);
  else f();
}

/** Closes the menu; the field written in before it when the focus went back there. */
function close(reason: CloseReason): FocusReturn | null {
  const open = stack.length > 0;
  const back = open && restore && (reason === 'escape' || reason === 'item') ? restore : null;
  const chosen = reason === 'escape' || reason === 'item';
  const field = open && toField && chosen && !touch ? wrote : null;
  const target = open && !back ? focusAfterClose(reason, returnTo, fallbackFocus) : null;
  removeLevels(0);
  returnTo = null;
  fallbackFocus = null;
  restore = null;
  wrote = null;
  toField = false;
  if (listening) {
    listening = false;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('blur', onBlur);
  }
  const written = !!field && restoreFocus(field);
  if (back) back(reason as 'escape' | 'item');
  else if (!written) target?.focus({ preventScroll: true });
  const list = waiting;
  waiting = [];
  if (list.length) setTimeout(() => list.forEach(afterMenu), 0);
  return written ? field : null;
}

const onResize = () => close('resize');
const onBlur = () => close('blur');

/** The menu whose own button is being pressed. */
let own: HTMLElement | null = null;
function onClick() {
  const menu = own;
  own = null;
  if (menu) setTimeout(() => stack[0] === menu && close('outside'), 0);
}

function onOutside(e: Event) {
  own = null;
  // A press on the menu's own button is left to its click, which closes the menu (a toggle) – or does something else
  // when the menu is that of a right click on it (a note's row in the Rešerše, #781): closed once that is done.
  if (openers[0]?.contains(e.target as Node)) {
    own = stack[0];
    return;
  }
  if (!stack.some((m) => m.contains(e.target as Node))) close('outside');
}

function onScroll(e: Event) {
  // A menu scrolled inside itself (#483): its open submenus no longer sit beside their items – closed;
  // the focus, if it was in one, back on the item that opened it.
  const level = stack.indexOf(e.target as HTMLElement);
  if (level >= 0) {
    if (stack.length > level + 1) {
      const opener = openers[level + 1];
      const inside = stack.slice(level + 1).some((m) => m.contains(document.activeElement));
      removeLevels(level + 1);
      // preventScroll: the wheel keeps scrolling – the next arrow key brings the item into view.
      if (inside) opener?.focus({ preventScroll: true });
    }
    return;
  }
  if (!stack.some((m) => m.contains(e.target as Node))) close('scroll');
}

function onKey(e: KeyboardEvent) {
  own = null; // (that press ended with no click)
  if (!stack.length) return;
  touch = false;
  const active = document.activeElement as HTMLElement | null;
  const level = stack.findIndex((m) => m.contains(active));
  const menu = stack[level >= 0 ? level : stack.length - 1];
  const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)'));
  const i = buttons.indexOf(active as HTMLButtonElement);
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    // Only the topmost submenu (also one opened by the mouse while the focus stayed below it).
    if (stack.length > 1) closeLevel(stack.length - 1);
    else close('escape');
  } else if (e.key === 'Tab') {
    // Tab leaves the menu: closed, the focus back where it was (the next Tab goes on from there).
    e.preventDefault();
    e.stopPropagation();
    close('escape');
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = buttons.length;
    buttons[e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n]?.focus();
  } else if (e.key === 'Home' || e.key === 'End') {
    e.preventDefault();
    buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus();
  } else if (e.key === 'ArrowLeft' && level > 0) {
    e.preventDefault();
    closeLevel(level);
  } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
    // Type-ahead: a letter goes to the next item starting with it (#131).
    const j = typeAhead(buttons.map((b) => (b.children[0] as HTMLElement | undefined)?.textContent ?? b.textContent ?? ''), i, e.key);
    if (j >= 0) {
      e.preventDefault();
      buttons[j].focus();
    }
  }
}
