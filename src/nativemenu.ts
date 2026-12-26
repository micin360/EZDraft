/**
 * The WebView's own context menu (Aktualizovat, Uložit jako, Tisk) in the desktop app (#598, D-211): its
 * „Aktualizovat“ loads the whole app again. Shown only in text one can write in (in the script with Shift + right
 * click, D-129). On selected text only to read the app's own menu copies it: the WebView's one offers a link to the
 * highlighted text, printing and tools there (#694). On the web the browser's menu is the user's and stays.
 */
import { showContextMenu } from './contextmenu';

/** Input types that hold no text (their native menu is the page's). */
const NO_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);

/** The native menu may open here: a text field or editable text. */
export function hasTextMenu(target: EventTarget | null): boolean {
  const t = target as Element | null;
  if (typeof t?.closest !== 'function') return false;
  const field = t.closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (field) return !field.disabled && !(field.tagName === 'INPUT' && NO_TEXT.has(field.type));
  const box = t.closest('[contenteditable]');
  return !!box && box.getAttribute('contenteditable') !== 'false';
}

/** The point lies on selected text (also text only to read): it can be copied. */
export function onSelection(x: number, y: number, sel: Selection | null = window.getSelection()): boolean {
  if (!sel || sel.isCollapsed || !sel.toString().trim()) return false;
  for (let i = 0; i < sel.rangeCount; i++)
    for (const r of sel.getRangeAt(i).getClientRects()) if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
  return false;
}

/** „Kopírovat“ for the selected text, with the focus and the selection put back before it copies. */
function copyMenu(e: MouseEvent): void {
  const sel = window.getSelection()!;
  const range = sel.getRangeAt(0).cloneRange();
  const focused = document.activeElement;
  showContextMenu(e.clientX, e.clientY, [{ label: 'Kopírovat', action: () => document.execCommand('copy') }], {
    label: 'Vybraný text',
    target: e.target instanceof Element ? e.target : null,
    restore: () => {
      if (focused instanceof HTMLElement && focused !== document.body && focused.isConnected) focused.focus({ preventScroll: true });
      sel.removeAllRanges();
      sel.addRange(range);
    },
  });
}

/**
 * Shift + the right button in the script opens the system's menu (D-129) and changes nothing: the browser would first
 * select from the caret to the mouse (#694). The script gets the focus, where the menu's commands act: with the text
 * selected in it, else `focus` puts the caret back. Never when it is only to read: it takes no focus.
 */
export function keepSelectionOnShiftMenu(el: HTMLElement, focus: () => void): void {
  el.addEventListener('mousedown', (e) => {
    if (e.button !== 2 || !e.shiftKey) return;
    e.preventDefault();
    if (el.contentEditable === 'false' || el.contains(document.activeElement)) return;
    const sel = window.getSelection();
    const r = sel?.rangeCount && !sel.isCollapsed ? sel.getRangeAt(0) : null;
    if (!r || !el.contains(r.commonAncestorContainer)) return focus();
    const kept = r.cloneRange();
    el.focus({ preventScroll: true });
    sel!.removeAllRanges();
    sel!.addRange(kept);
  });
}

/** Everywhere else no native menu. Last on the event's way: the app's own menus look whether it was taken before them. */
export function blockNativeMenu(win: Window = window): void {
  win.addEventListener('contextmenu', (e) => {
    if (hasTextMenu(e.target)) return;
    const own = e.defaultPrevented; // one of the app's menus is open for it
    e.preventDefault();
    if (!own && onSelection(e.clientX, e.clientY)) copyMenu(e);
  });
}
