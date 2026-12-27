import { movedCaret } from './livefield';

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

/** The element the palette holds the focus for – captured, not yet given back. */
let held: HTMLElement | null = null;
/** The same of the dialogs and questions open now (#781), the last one opened last; `on` = it is still open. */
let holds: { el: HTMLElement; on: () => boolean }[] = [];

/**
 * The element being typed into, as far as a view drawing itself again must know: the focused one – or, while the
 * palette or another dialog has the focus (or it is leaving the field for it: `change` comes before the palette is focused), the one
 * it gives the focus back to. A view never draws that field again meanwhile (#535: the focus and the caret had
 * nothing to come back to). `root` = the view that asks: one shown in the dialog itself has its own field (#781).
 */
export function typingTarget(root?: Element): Element | null {
  const doc = document;
  const a = doc.activeElement;
  if (a && root?.contains(a)) return a;
  const from = holds.filter((h) => h.el.isConnected && h.on()).pop()?.el ?? held;
  if (from?.isConnected && (!a || a === doc.body || a === from || a.closest('dialog[open]'))) return from;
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
  if (f.text && textField(f.el)) textBack(f.el, f.text);
  else if (carets.has(f.el)) carets.get(f.el)!.back();
  else toRange(f, doc);
  return doc.activeElement === f.el;
}

/**
 * The selection of a text field back. Its own one is no help: a browser that closes a modal dialog focuses the field with
 * its caret at the start (#781). A value changed meanwhile (a collaborator's text taken in): between the same words.
 */
function textBack(el: HTMLInputElement | HTMLTextAreaElement, t: NonNullable<FocusReturn['text']>): void {
  const start = movedCaret(t.value, el.value, t.start, t.start !== t.end);
  try {
    el.setSelectionRange(start, Math.max(start, movedCaret(t.value, el.value, t.end)), t.dir);
  } catch {
    /* no selection for this type */
  }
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

// ------------------------------------------------------------------ dialogs and questions (#781)

/** How an element is known in another drawing of its view, and which of those alike it was. */
interface Place {
  sign: string;
  nth: number;
  of: number;
  /** Where the selection of an editing host was: the way to its nodes through the children, with the text then. */
  ways: { from: number[]; to: number[]; start: number; end: number; text: string } | null;
}

/** The focus as it was before a dialog, a question or a longer action, also when its view is drawn again meanwhile. */
export interface FocusNote extends FocusReturn {
  /** What had the focus then: the button pressed, when the field written in before it is what is gone back to. */
  now: HTMLElement;
  place: Place;
}

const signOf = (el: Element): string => {
  const names = ['aria-label', 'placeholder', 'name', 'type'].map((n) => el.getAttribute(n) ?? '');
  const own = Object.entries((el as HTMLElement).dataset ?? {}).map(([k, v]) => `${k}=${v}`);
  const words = el.matches('button, a, summary') ? (el.textContent ?? '') : '';
  // Its item, view and panel.
  const over: string[] = [];
  for (let x = el.parentElement; x; x = x.parentElement) if (x.id || x.dataset.id || x.dataset.key || x.dataset.draft) over.push([x.id, x.dataset.id, x.dataset.key, x.dataset.draft].join(','));
  return JSON.stringify([el.tagName, el.id, el.classList[0] ?? '', names, own, words, over]);
};
const alike = (el: HTMLElement, sign: string, doc: Document): HTMLElement[] => {
  if (el.id) return [doc.getElementById(el.id)].filter((x) => !!x);
  const all = el.isContentEditable ? doc.querySelectorAll('[contenteditable]') : doc.getElementsByTagName(el.tagName);
  return [...all].filter((x) => x.classList[0] === el.classList[0] && signOf(x) === sign) as HTMLElement[];
};

const wayTo = (root: Node, node: Node): number[] => {
  const out: number[] = [];
  for (let x = node; x !== root; x = x.parentNode!) out.unshift([...x.parentNode!.childNodes].indexOf(x as ChildNode));
  return out;
};
const byWay = (root: Node, way: number[]): Node | undefined => way.reduce<Node | undefined>((x, i) => x?.childNodes[i], root);

/** The last press of the mouse and the field written in then: the button it was on may take the focus (as `press` of the menus, #763). */
let pressed: { on: Node; field: FocusNote | null } | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener?.('keydown', () => void (pressed = null), true);
  document.addEventListener?.(
    'pointerdown',
    (e) => {
      const a = document.activeElement;
      // (By a finger or a pen the keyboard on the screen would open: the button keeps the focus, D-099.)
      const mouse = !e.pointerType || e.pointerType === 'mouse';
      pressed = { on: e.target as Node, field: mouse && writtenIn(a) && !a.contains(e.target as Node) ? noteFocus() : null };
    },
    true,
  );
}

/** The focus and the caret as they are now; null = nothing has the focus. Nothing is held. */
export function noteFocus(): FocusNote | null {
  if (typeof document === 'undefined' || !document.activeElement) return null;
  const doc = document;
  const now = captureFocus(doc, false);
  if (!now) return null;
  const { el } = now;
  // A button pressed by the mouse while a field was written in: the field.
  const by = pressed?.field && el.matches('button, summary, a, [role="button"]') && el.contains(pressed.on) ? pressed.field : null;
  if (by) return { ...by, now: el };
  const sign = signOf(el);
  const all = alike(el, sign, doc);
  const r = carets.has(el) ? null : now.range; // (a host that knows its caret is never replaced: the whole script)
  return {
    ...now,
    now: el,
    place: { sign, nth: all.indexOf(el), of: all.length, ways: r && { from: wayTo(el, r.startContainer), to: wayTo(el, r.endContainer), start: r.startOffset, end: r.endOffset, text: el.textContent ?? '' } },
  };
}

/** The same field (button) in the new drawing; null = there is none, or another text is in it. */
function drawnAgain(f: FocusNote, doc: Document): FocusReturn | null {
  const { sign, nth, of, ways } = f.place;
  const all = alike(f.el, sign, doc);
  const el = all.length === of ? all[nth] : undefined;
  if (!el || (f.text && (el as HTMLInputElement).value !== f.text.value)) return null;
  if (!ways) return { ...f, el };
  if (el.textContent !== ways.text) return null;
  const [from, to] = [byWay(el, ways.from), byWay(el, ways.to)];
  if (!from || !to) return { ...f, el, range: null };
  const range = doc.createRange();
  range.setStart(from, Math.min(ways.start, from.textContent!.length));
  range.setEnd(to, Math.min(ways.end, to.textContent!.length));
  return { ...f, el, range, node: from };
}

/**
 * Back to the noted focus and caret – to the same field in the new drawing when its view was drawn again. What has the
 * focus by now for another reason keeps it. `caret` false: a field that has the focus still (or again) keeps its caret
 * too – the user may have written on in it.
 */
export function giveBack(f: FocusNote | null, caret = true, doc: Document = document): void {
  if (!f) return;
  const a = doc.activeElement;
  // (In a dialog closed just now: the browser had nowhere to move the focus.)
  if (a && a !== doc.body && a !== f.el && a !== f.now && !a.closest('dialog:not([open])')) return;
  if (a === f.el && !caret) return;
  const was = held;
  const closed = (x: Element) => !x.isConnected || !!x.closest('dialog:not([open])');
  const to = f.el.isConnected ? f : drawnAgain(f, doc);
  // (The field gone or hidden: the button pressed.)
  if ((!to || closed(to.el) || !restoreFocus(to, doc)) && !closed(f.now)) f.now.focus({ preventScroll: true });
  held = was;
}

/** The focus held for `typingTarget` while a question is open; the result gives it back. */
export function holdFocus(on: () => boolean = () => true, caret = true): () => void {
  const f = noteFocus();
  if (!f) return () => undefined;
  const hold = { el: f.el, on };
  holds.push(hold);
  return () => {
    if (!holds.includes(hold)) return;
    holds = holds.filter((h) => h !== hold);
    giveBack(f, caret);
  };
}

/**
 * Opens a dialog (#781): when it is closed – by its button, Esc or from elsewhere – who was writing goes on exactly where
 * they were, before anything what was chosen in it does. The browser alone gives back only the focus: the caret would be
 * lost, or at the start of the text. Every dialog of the app opens by this (the palette has its own way).
 */
export function openModal(d: HTMLDialogElement): void {
  const back = holdFocus(() => d.open);
  const own = Object.getOwnPropertyDescriptor(d, 'close');
  const close = d.close;
  const over = () => {
    if (d.open) return;
    d.removeEventListener('close', over, true);
    if (own) Object.defineProperty(d, 'close', own);
    else delete (d as Partial<HTMLDialogElement>).close;
    back();
  };
  // At once when the app closes it (what it does next may move the focus, or open another one); else with its event.
  d.close = (v?: string) => {
    if (v === undefined) close.call(d);
    else close.call(d, v);
    over();
  };
  d.addEventListener('close', over, true);
  d.showModal();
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
