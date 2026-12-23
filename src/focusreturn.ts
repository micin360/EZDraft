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
  /** The selection of an input / textarea. */
  text: { start: number; end: number; dir: 'forward' | 'backward' | 'none' } | null;
}

const textField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement;

/** The focused element and its selection (null = nothing to return to: the page itself). */
export function captureFocus(doc: Document = document): FocusReturn | null {
  const el = doc.activeElement;
  if (!(el instanceof HTMLElement) || el === doc.body) return null;
  let text: FocusReturn['text'] = null;
  if (textField(el)) {
    try {
      if (el.selectionStart !== null && el.selectionEnd !== null) text = { start: el.selectionStart, end: el.selectionEnd, dir: el.selectionDirection ?? 'none' };
    } catch {
      /* an input type without a selection (a checkbox) */
    }
  }
  const sel = doc.getSelection();
  const r = !text && el.isContentEditable && sel?.rangeCount ? sel.getRangeAt(0) : null;
  const range = r && el.contains(r.startContainer) && el.contains(r.endContainer) ? r.cloneRange() : null;
  return { el, range, text };
}

/** Back to the element and its selection; false = it is gone (nothing focused). */
export function restoreFocus(f: FocusReturn | null, doc: Document = document): boolean {
  if (!f || !f.el.isConnected) return false;
  f.el.focus({ preventScroll: true });
  if (f.text && textField(f.el)) {
    const n = f.el.value.length;
    try {
      f.el.setSelectionRange(Math.min(f.text.start, n), Math.min(f.text.end, n), f.text.dir);
    } catch {
      /* no selection for this type */
    }
  } else if (f.range) {
    const r = f.range;
    // Its nodes still in the field (not drawn again meanwhile): exactly there; else where focus() put it.
    if (r.startContainer.isConnected && r.endContainer.isConnected && f.el.contains(r.startContainer) && f.el.contains(r.endContainer)) {
      const sel = doc.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(r);
    }
  }
  return true;
}
