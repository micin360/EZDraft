/**
 * The device's spelling check and the app's own focusing (#535).
 *
 * Chromium (WebView2) checks the spelling of a field only while its focus came from the user: every move of the
 * caret in a field focused by a script's `focus()` stops the check (IdleSpellCheckController::
 * RespondToChangedSelection → Deactivate unless the focused element's WasLastFocusFromUserGesture – against
 * pages reading the user's dictionary, https://explainers-by-googlers.github.io/user-dictionary-leaks/). The app
 * focuses fields itself (Odkladiště „Upravit“, Rešerše „+ Poznámka“, a panel drawn again, the footnote bubble):
 * typed there, no word was ever underlined – and a click inside does not help, the field is focused already.
 *
 * So the app's focusing is remembered here, and the first press of the mouse button in such a field gives it the
 * focus back as the user's: the field is blurred just before the browser focuses it under the pointer (the press
 * goes on as usual – the caret lands where it was clicked). Typing right after the app focused a field is still
 * not checked until then: no page can focus a field as the user.
 */

/** Fields last focused by the app (a script), not by the user's click or Tab. */
const byApp = new WeakSet<Element>();
const tracked = new WeakSet<Document>();

type Trusted = (e: Event) => boolean;
const isTrusted: Trusted = (e) => e.isTrusted;

/** A field the device's spelling check works in: a text input, a textarea or an editing host – with the check on, writable. */
export function spellField(el: Element | null): el is HTMLElement {
  if (!(el instanceof HTMLElement) || !el.spellcheck) return false;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return !(el as HTMLTextAreaElement).readOnly && !(el as HTMLTextAreaElement).disabled;
  if (tag === 'INPUT') {
    const i = el as HTMLInputElement;
    return (i.type === 'text' || i.type === 'search') && !i.readOnly && !i.disabled;
  }
  return el.isContentEditable && !el.parentElement?.isContentEditable;
}

/** Whether the element's last focus was the app's (a script's), as far as this page saw it. */
export function focusedByApp(el: Element): boolean {
  return byApp.has(el);
}

/**
 * Remembers who focused each element: the user (a press of the mouse button or a finger on it, Tab) or the app
 * (anything else – a script's `focus()`). Once per document.
 */
export function trackFocusOrigin(doc: Document = document, trusted: Trusted = isTrusted): void {
  if (tracked.has(doc)) return;
  tracked.add(doc);
  // A press in progress: the browser focuses what is under it before its release.
  let pressed: Node | null = null;
  let tabbing = false;
  doc.addEventListener('pointerdown', (e) => void (trusted(e) && (pressed = e.target as Node)), true);
  doc.addEventListener('mousedown', (e) => void (trusted(e) && (pressed = e.target as Node)), true);
  const released = () => void (pressed = null);
  doc.addEventListener('pointerup', released, true);
  doc.addEventListener('pointercancel', released, true);
  doc.addEventListener('mouseup', released, true);
  doc.addEventListener('keydown', (e) => void (trusted(e) && e.key === 'Tab' && (tabbing = true)), true);
  doc.addEventListener('keyup', () => void (tabbing = false), true);
  doc.addEventListener(
    'focusin',
    (e) => {
      const t = e.target;
      if (!(t instanceof Element)) return;
      if (tabbing || (pressed && t.contains(pressed))) byApp.delete(t);
      else byApp.add(t);
    },
    true,
  );
}

/**
 * In `root`: the first press of the mouse button in a field the app focused gives it the focus as the user's (see
 * above) – the device then checks its spelling. Needs trackFocusOrigin.
 */
export function refocusOnPress(root: HTMLElement, trusted: Trusted = isTrusted): void {
  root.addEventListener('pointerdown', (e) => {
    if (!trusted(e) || e.button !== 0 || (e.pointerType && e.pointerType !== 'mouse')) return;
    const a = root.ownerDocument.activeElement;
    if (!a || !byApp.has(a) || !spellField(a) || !(e.target instanceof Node) || !a.contains(e.target)) return;
    // The browser focuses it under the pointer right after this (the press is not cancelled).
    (a as HTMLElement).blur();
  });
}
