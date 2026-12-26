/**
 * The focus and the caret of a field, kept while a dialog (the command palette) has the focus and put back after it
 * (#535): an editing host (Odkladiště item, a research note's text) focused by `focus()` alone gets its caret at
 * its start in Chromium – typing went to the start of the text. A text field's selection is put back too (the
 * browser keeps it, but a command may have changed its value meanwhile – then only within its length).
 */
export interface FocusReturn {
  el: HTMLElement;
  /** The selection inside an editing host. */
  range: Range | null;
  /** The selection of an input / textarea, with its value then. */
  text: { start: number; end: number; dir: 'forward' | 'backward' | 'none'; value: string } | null;
}

/**
 * Editing hosts that know their caret themselves (a research note's text, #679): drawn again while the dialog is open
 * (a collaborator's change), a Range into the old drawing would lead to the start of the text.
 */
const carets = new WeakMap<Element, { seen(): void; back(): void }>();
export function keepsCaret(el: Element, caret: { seen(): void; back(): void }): void {
  carets.set(el, caret);
}

/** The element a dialog (the palette) holds the focus for – captured, not yet given back. */
let held: HTMLElement | null = null;

/**
 * The element being typed into, as far as a view drawing itself again must know: the focused one – or, while the
 * palette has the focus (or it is leaving the field for it: `change` comes before the palette is focused), the one
 * it gives the focus back to. A view never draws that field again meanwhile (#535: the focus and the caret had
 * nothing to come back to).
 */
export function typingTarget(doc: Document = document): Element | null {
  const a = doc.activeElement;
  if (held?.isConnected && (!a || a === doc.body || a === held || a.closest('dialog[open]'))) return held;
  return a;
}

/** Nothing held any more (the palette closed without giving the focus back here – the script has its own way). */
export function releaseFocus(): void {
  held = null;
}

const textField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;

/** The focused element and its selection, held for typingTarget until restoreFocus / releaseFocus (null = the page itself). */
export function captureFocus(doc: Document = document): FocusReturn | null {
  held = null;
  const el = doc.activeElement;
  if (!(el instanceof HTMLElement) || el === doc.body) return null;
  let text: FocusReturn['text'] = null;
  if (textField(el)) {
    try {
      if (el.selectionStart !== null && el.selectionEnd !== null) text = { start: el.selectionStart, end: el.selectionEnd, dir: el.selectionDirection ?? 'none', value: el.value };
    } catch {
      /* an input type without a selection (a checkbox) */
    }
  }
  const sel = doc.getSelection();
  const r = !text && el.isContentEditable && sel?.rangeCount ? sel.getRangeAt(0) : null;
  const range = r && el.contains(r.startContainer) && el.contains(r.endContainer) ? r.cloneRange() : null;
  carets.get(el)?.seen();
  held = el;
  return { el, range, text };
}

/** Back to the element and its selection; false = it is gone or could not take the focus (hidden meanwhile). */
export function restoreFocus(f: FocusReturn | null, doc: Document = document): boolean {
  held = null;
  if (!f || !f.el.isConnected) return false;
  f.el.focus({ preventScroll: true });
  // A value changed meanwhile (a collaborator's text taken in): the field's own selection stays – the old
  // numbers would point elsewhere.
  if (f.text && textField(f.el) && f.el.value === f.text.value) {
    const n = f.el.value.length;
    try {
      f.el.setSelectionRange(Math.min(f.text.start, n), Math.min(f.text.end, n), f.text.dir);
    } catch {
      /* no selection for this type */
    }
  } else if (f.range && carets.has(f.el)) carets.get(f.el)!.back();
  else if (f.range) {
    const r = f.range;
    // Still in the field (a range follows the edits; a removed node moves it to its parent): there; else where
    // focus() put it.
    if (r.startContainer.isConnected && r.endContainer.isConnected && f.el.contains(r.startContainer) && f.el.contains(r.endContainer)) {
      const sel = doc.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
  }
  return doc.activeElement === f.el;
}
