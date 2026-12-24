/**
 * The WebView's own context menu (Aktualizovat, Uložit jako, Tisk) in the desktop app (#598, D-211): its
 * „Aktualizovat“ loads the whole app again. Shown only in text one can write in, where it has the spelling
 * (Shift + right click in the script, D-129). On the web the browser's menu is the user's and stays.
 */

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

/** Everywhere else no native menu. Last on the event's way: the app's own menus look whether it was taken before them. */
export function blockNativeMenu(win: Window = window): void {
  win.addEventListener('contextmenu', (e) => void (hasTextMenu(e.target) || e.preventDefault()));
}
