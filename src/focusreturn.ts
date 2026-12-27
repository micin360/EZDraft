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
  /** The node its start was in (another one later: the text was drawn again, the range is only near it). */
  node: Node | null;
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

const textField = (el: Element): el is HTMLInputElement | HTMLTextAreaElement => /^(textarea|input)$/i.test(el.tagName);

/** Input types that hold no text. */
export const NO_TEXT = new Set(['button', 'checkbox', 'color', 'file', 'hidden', 'image', 'radio', 'range', 'reset', 'submit']);
/** Whether `el` is written in: a text field or an editing host. */
export const writtenIn = (el: Element | null): el is HTMLElement => el instanceof HTMLElement && (el.isContentEditable || (textField(el) && !NO_TEXT.has(el.type)));

/**
 * The focused element and its selection, held for typingTarget until restoreFocus / releaseFocus (null = the page itself).
 * `hold` false: only noted, nothing is held.
 */
export function captureFocus(doc: Document = document, hold = true): FocusReturn | null {
  if (hold) held = null;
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
  const sel = doc.getSelection?.();
  const r = !text && el.isContentEditable && sel?.rangeCount ? sel.getRangeAt(0) : null;
  const range = r && el.contains(r.startContainer) && el.contains(r.endContainer) ? r.cloneRange() : null;
  carets.get(el)?.seen();
  if (hold) held = el;
  return { el, range, node: range?.startContainer ?? null, text };
}

/** Back to the element and its selection; false = it is gone or could not take the focus (hidden meanwhile). */
export function restoreFocus(f: FocusReturn | null, doc: Document = document): boolean {
  held = null;
  if (!f || !f.el.isConnected) return false;
  f.el.focus({ preventScroll: true });
  if (doc.activeElement !== f.el) return false;
  // A value changed meanwhile (a collaborator's text taken in): the field's own selection stays – the old
  // numbers would point elsewhere.
  if (f.text && textField(f.el) && f.el.value === f.text.value) {
    const n = f.el.value.length;
    try {
      f.el.setSelectionRange(Math.min(f.text.start, n), Math.min(f.text.end, n), f.text.dir);
    } catch {
      /* no selection for this type */
    }
  } else if (carets.has(f.el)) carets.get(f.el)!.back();
  else toRange(f, doc);
  return doc.activeElement === f.el;
}

/** The selection of an editing host back; false = its text was drawn again meanwhile. */
function toRange(f: FocusReturn, doc: Document): boolean {
  const r = f.range;
  if (!r) return false;
  // Still in the field (a range follows the edits; a removed node moves it to its parent): there; else where
  // focus() put it.
  if (!r.startContainer.isConnected || !r.endContainer.isConnected || !f.el.contains(r.startContainer) || !f.el.contains(r.endContainer)) return false;
  const sel = doc.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(r);
  return true;
}

/**
 * Back to a field a window or a panel took the focus from a longer time ago (#763). `focus()` alone puts the caret of an
 * editing host at the start of its text – unless the selection is still (or again) somewhere in it: that one stays.
 */
export function returnFocus(f: FocusReturn | null, doc: Document = document): boolean {
  if (!f?.el.isConnected) return false;
  f.el.focus({ preventScroll: true });
  if (doc.activeElement !== f.el) return false;
  if (textField(f.el) || !f.el.isContentEditable) return true;
  const sel = doc.getSelection();
  const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
  if (r && f.el.contains(r.startContainer)) {
    const before = doc.createRange();
    before.selectNodeContents(f.el);
    before.setEnd(r.startContainer, r.startOffset);
    if (!r.collapsed || before.toString()) return true;
  }
  // Drawn again meanwhile: the host knows better.
  const drawn = f.range?.startContainer !== f.node;
  if (((drawn || !f.range) && carets.has(f.el)) || !toRange(f, doc)) carets.get(f.el)?.back();
  return true;
}

let ended: (() => void) | null = null;
/**
 * A command was chosen in a menu while `f` was written in (#763): when it opens a dialog, the caret goes back once that
 * is closed (the browser gives back the focus alone). Until the user presses or types something elsewhere.
 */
export function returnAfterDialog(f: FocusReturn, doc: Document = document): void {
  ended?.();
  const open = () => !!doc.querySelector('dialog[open]');
  const used = () => void (open() || ended?.());
  // (Another field, or a dialog after the first one, has the focus: it stays there.)
  const closed = (e: Event) => void (e.target instanceof HTMLDialogElement && !open() && doc.activeElement === f.el && returnFocus(f, doc));
  doc.addEventListener('close', closed, true);
  doc.addEventListener('pointerdown', used, true);
  doc.addEventListener('keydown', used, true);
  ended = () => {
    ended = null;
    doc.removeEventListener('close', closed, true);
    doc.removeEventListener('pointerdown', used, true);
    doc.removeEventListener('keydown', used, true);
  };
}
