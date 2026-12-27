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
  /** Selected backwards (from its end to its start). */
  backward: boolean;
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

/** The selection was made from its end to its start. */
export const isBackward = (sel: Selection): boolean => {
  const r = sel.getRangeAt(0);
  return !r.collapsed && sel.focusNode === r.startContainer && sel.focusOffset === r.startOffset;
};
/** The selection set to `r`, in its direction. */
export function selectRange(sel: Selection, r: Range, backward: boolean): void {
  sel.removeAllRanges();
  if (backward) sel.setBaseAndExtent(r.endContainer, r.endOffset, r.startContainer, r.startOffset);
  else sel.addRange(r);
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
  return { el, range, node: range?.startContainer ?? null, backward: !!range && isBackward(sel!), text };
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
  if (sel) selectRange(sel, r, f.backward);
  return true;
}

/**
 * The selection is somewhere in `f`'s field (focusing it then keeps it, in a browser too) – not only where the nodes it was
 * in, drawn again meanwhile, have left it.
 */
const selectedIn = (f: FocusReturn, doc: Document): boolean => {
  const sel = doc.getSelection();
  const r = sel?.rangeCount ? sel.getRangeAt(0) : null;
  const left = f.range?.startContainer !== f.node && r?.startContainer === f.range?.startContainer && r?.startOffset === f.range?.startOffset;
  return !!r && !left && f.el.contains(r.startContainer);
};

/** The caret of an editing host back, noted or – its text drawn again meanwhile – as the host itself knows it. */
function caretBack(f: FocusReturn, doc: Document): void {
  const own = carets.get(f.el);
  if (own && f.range?.startContainer !== f.node) own.back();
  else if (!toRange(f, doc)) own?.back();
}

/**
 * Back to a field a panel took the focus from a longer time ago (#763). `focus()` alone puts the caret of an editing host
 * at the start of its text once the selection was elsewhere; one still (or again) in it stays – the user went there since.
 */
export function returnFocus(f: FocusReturn | null, doc: Document = document): void {
  if (!f?.el.isConnected) return;
  const lost = f.el.isContentEditable && !selectedIn(f, doc);
  f.el.focus({ preventScroll: true });
  if (lost && doc.activeElement === f.el) caretBack(f, doc);
}

let ended: (() => void) | null = null;
/**
 * A command was chosen in a menu while `f` was written in (#763): when it opens a dialog, the browser gives back only the
 * focus once that is closed – the caret goes back with it, before anything a command does then. Until the user presses or
 * types something outside a dialog.
 */
export function returnAfterDialog(f: FocusReturn, doc: Document = document): void {
  ended?.();
  if (!f.el.isContentEditable) return;
  const used = () => void (doc.querySelector('dialog[open]') || ended?.());
  const focused = () => void (selectedIn(f, doc) || caretBack(f, doc));
  f.el.addEventListener('focusin', focused);
  doc.addEventListener('pointerdown', used, true);
  doc.addEventListener('keydown', used, true);
  ended = () => {
    ended = null;
    f.el.removeEventListener('focusin', focused);
    doc.removeEventListener('pointerdown', used, true);
    doc.removeEventListener('keydown', used, true);
  };
}
