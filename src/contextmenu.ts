/**
 * Menus: context menu (right click / long-press) and the "Soubor" menu, with submenus.
 * Works with mouse, keyboard (arrows, Enter, Esc, →/←) and touch (tap opens a submenu).
 */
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
  /** Where the focus goes back after Esc / a chosen item; default = the element focused at opening
   * (not a contenteditable – focusing it again could move its caret). false = never. */
  returnFocus?: HTMLElement | false;
  /** Used instead when the return element is no longer in the document (e.g. a deleted card). */
  fallbackFocus?: HTMLElement;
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
let listening = false;
let returnTo: HTMLElement | null = null;
let fallbackFocus: HTMLElement | null = null;

export function showContextMenu(x: number, y: number, items: MenuItem[], opts: MenuOptions = {}) {
  // The focused element before this menu (if one is open, the one before that menu).
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const before = stack.some((m) => m.contains(active)) ? returnTo : active;
  close('api');
  returnTo =
    opts.returnFocus === false
      ? null
      : (opts.returnFocus ?? (before && before !== document.body && !before.isContentEditable ? before : null));
  fallbackFocus = opts.returnFocus === false ? null : (opts.fallbackFocus ?? null);
  openLevel(0, x, y, items);
  if (!listening) {
    listening = true;
    // Register after the opening event has finished propagating.
    setTimeout(() => {
      document.addEventListener('pointerdown', onOutside, true);
      document.addEventListener('scroll', onScroll, true);
      window.addEventListener('keydown', onKey, true);
      window.addEventListener('resize', onResize);
      window.addEventListener('blur', onBlur);
    }, 0);
  }
}

function openLevel(level: number, x: number, y: number, items: MenuItem[], anchor?: DOMRect) {
  for (const m of stack.splice(level)) m.remove();
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  for (const it of items) {
    if (it.separator) {
      const s = document.createElement('div');
      s.className = 'ctx-sep';
      s.setAttribute('role', 'separator');
      menu.append(s);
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
      hint.textContent = it.submenu ? '▸' : it.hint!;
      b.append(hint);
    }
    if (it.submenu) {
      b.setAttribute('aria-haspopup', 'menu');
      const openSub = () => {
        const r = b.getBoundingClientRect();
        openLevel(level + 1, r.right - 4, r.top - 4, it.submenu!, r);
      };
      b.addEventListener('click', openSub);
      b.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && openSub());
      b.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight') {
          e.preventDefault();
          openSub();
          stack[level + 1]?.querySelector<HTMLButtonElement>('.ctx-item:not(:disabled)')?.focus();
        }
      });
    } else {
      b.addEventListener('click', () => {
        // Focus back first, so an action that moves the focus itself (inspector, dialog) wins.
        close('item');
        it.action?.();
      });
      // Hovering a plain item closes a deeper submenu.
      b.addEventListener('pointerenter', (e) => {
        if (e.pointerType === 'mouse') for (const m of stack.splice(level + 1)) m.remove();
      });
    }
    menu.append(b);
  }
  document.body.append(menu);
  const w = menu.offsetWidth;
  const h = menu.offsetHeight;
  let left = x;
  // A submenu that doesn't fit on the right opens on the left of its parent item.
  if (left + w > window.innerWidth - 8) left = anchor ? anchor.left - w + 4 : window.innerWidth - w - 8;
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - h - 8))}px`;
  stack[level] = menu;
  if (level === 0) menu.querySelector<HTMLElement>('.ctx-item:not(:disabled)')?.focus({ preventScroll: true });
}

/** Closes the menu without moving the focus. */
export function closeContextMenu() {
  close('api');
}

function close(reason: CloseReason) {
  const target = stack.length ? focusAfterClose(reason, returnTo, fallbackFocus) : null;
  for (const m of stack) m.remove();
  stack = [];
  returnTo = null;
  fallbackFocus = null;
  if (listening) {
    listening = false;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('blur', onBlur);
  }
  target?.focus({ preventScroll: true });
}

const onResize = () => close('resize');
const onBlur = () => close('blur');

function onOutside(e: Event) {
  if (!stack.some((m) => m.contains(e.target as Node))) close('outside');
}

function onScroll(e: Event) {
  if (!stack.some((m) => m.contains(e.target as Node))) close('scroll');
}

function onKey(e: KeyboardEvent) {
  if (!stack.length) return;
  const active = document.activeElement as HTMLElement | null;
  const level = stack.findIndex((m) => m.contains(active));
  const menu = stack[level >= 0 ? level : stack.length - 1];
  const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>('.ctx-item:not(:disabled)'));
  const i = buttons.indexOf(active as HTMLButtonElement);
  if (e.key === 'Escape') {
    e.preventDefault();
    e.stopPropagation();
    close('escape');
  } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    const n = buttons.length;
    buttons[e.key === 'ArrowDown' ? (i + 1) % n : (i - 1 + n) % n]?.focus();
  } else if (e.key === 'ArrowLeft' && level > 0) {
    e.preventDefault();
    for (const m of stack.splice(level)) m.remove();
    stack[level - 1]?.querySelector<HTMLButtonElement>('.ctx-item.has-sub')?.focus();
  }
}
