/**
 * Režim soustředění (#343, D-167) – the logic without the DOM, testable in Node: which edge of the window
 * the pointer is at, what „Jen piš dál“ lets an edit or a selection do, and what Esc does. The view
 * (focusview.ts) and the editor (editor.ts) only ask these.
 *
 * „Jen piš dál“: the script is written from one element on (the boundary). The elements before it are
 * locked – hidden, except the last one before it, shown dimmed for context (the cue above a speech). The
 * boundary slides forward with the caret, never back by itself; Zpět / Znovu may bring it back (the user's
 * own steps).
 */

/** An edge of the window that reveals a bar; null = none. */
export type Edge = 'top' | 'bottom' | 'left' | 'right';

/** How near an edge (px) the pointer reveals its bar. */
export const EDGE_PX = 8;
/** How long (ms) a revealed bar stays after the pointer left it. */
export const PEEK_HIDE_MS = 600;
/** How long (ms) the pointer rests at a side edge before its panel shows (the script's scroll bar is there). */
export const SIDE_DWELL_MS = 350;

/** The edge the pointer at (x, y) is at in a window w × h; the top and bottom win in a corner. */
export function edgeAt(x: number, y: number, w: number, h: number, px = EDGE_PX): Edge | null {
  if (!(w > 0 && h > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  if (y <= px) return 'top';
  if (y >= h - 1 - px) return 'bottom';
  if (x <= px) return 'left';
  if (x >= w - 1 - px) return 'right';
  return null;
}

/** What an edit would do, for the lock. */
export type EditKind =
  /** Typing, a replacement, a paste – text goes in at the selection. */
  | 'insert'
  /** Backspace (a character, word or line backward). */
  | 'deleteBackward'
  /** Delete (forward). */
  | 'deleteForward'
  /** Enter: at the start of a non-empty element it would put an empty line above it. */
  | 'enter'
  /** Anything else changing the selected text (cut, a type change). */
  | 'other';

/** The selection an edit applies to, as element indexes and text offsets (start ≤ end in document order). */
export interface EditAt {
  readonly startIndex: number;
  readonly startOffset: number;
  readonly endIndex: number;
  readonly collapsed: boolean;
  /** The element at the start is empty (no text but spaces, an empty „()“): Enter there only changes its type. */
  readonly startEmpty?: boolean;
}

/**
 * Whether „Jen piš dál“ lets an edit through. `boundary` = the index of the first writable element
 * (< 0 = no lock). Locked: anything touching an element before the boundary, Backspace at the very start
 * of the boundary (it would join the element with the one above) and Enter there (an empty line above).
 * Everything inside the boundary element and after it goes through – Backspace too (D-167, Q2 a).
 */
export function editAllowed(at: EditAt, kind: EditKind, boundary: number): boolean {
  if (boundary < 0) return true;
  if (at.startIndex < boundary) return false;
  if (at.startIndex === boundary && at.startOffset === 0) {
    // Backspace with a selection only deletes the selection; without one it joins the element above.
    if (kind === 'deleteBackward' && at.collapsed) return false;
    // Enter deletes a selection first, then at the start of a non-empty element puts a line above it.
    if (kind === 'enter' && !at.startEmpty) return false;
  }
  return true;
}

/** What a selection change means under the lock. */
export type SelectionVerdict =
  /** Fine as it is. */
  | { readonly kind: 'ok' }
  /** The caret went onto the dimmed element above: back to the start of the boundary. */
  | { readonly kind: 'clamp' }
  /** The caret went past the boundary: the boundary moves there (the elements above get locked). */
  | { readonly kind: 'slide'; readonly to: number }
  /** The whole script got selected (Ctrl+A, „Vybrat vše“): only the writable part is selected instead. */
  | { readonly kind: 'selectWritable' }
  /** Something put the selection into the hidden text (a search result, a scene chosen): the lock ends. */
  | { readonly kind: 'end' };

export interface SelectionAt {
  readonly anchorIndex: number;
  readonly anchorOffset: number;
  readonly focusIndex: number;
  readonly focusOffset: number;
  readonly collapsed: boolean;
  /** The number of elements and the length of the last one's text (to know a selection of everything). */
  readonly count: number;
  readonly lastLength: number;
}

export function selectionVerdict(s: SelectionAt, boundary: number): SelectionVerdict {
  if (boundary < 0 || s.anchorIndex < 0 || s.focusIndex < 0) return { kind: 'ok' };
  const first = Math.min(s.anchorIndex, s.focusIndex);
  const lastIdx = Math.max(s.anchorIndex, s.focusIndex);
  if (!s.collapsed && first === 0 && lastIdx === s.count - 1) {
    const startOff = s.anchorIndex <= s.focusIndex ? s.anchorOffset : s.focusOffset;
    const endOff = s.anchorIndex <= s.focusIndex ? s.focusOffset : s.anchorOffset;
    if (startOff === 0 && endOff >= s.lastLength && boundary > 0) return { kind: 'selectWritable' };
  }
  // The anchor is where the selection was put; the user only extends it (Shift+arrows keep the anchor).
  if (s.anchorIndex < boundary - 1) return { kind: 'end' };
  if (s.collapsed && s.focusIndex < boundary) return { kind: 'clamp' };
  if (s.collapsed && s.focusIndex > boundary) return { kind: 'slide', to: s.focusIndex };
  return { kind: 'ok' };
}

/**
 * A saving or sending error to say while the bars are hidden (the status in the global bar is not seen):
 * its text when it is new, null when there is nothing (more) to say. `last` = the text said last for it.
 */
export function statusAlert(on: boolean, state: string | undefined, text: string, last: string | undefined): string | null {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!on || state !== 'error' || !t) return null;
  return t === last ? null : t;
}

/** What Esc does in the focus mode, given what else is open (the first that applies takes it). */
export type EscAction = 'none' | 'hidePeek' | 'exit';

export interface EscState {
  /** The focus mode is on. */
  readonly on: boolean;
  /** Something above took the key already (the suggestions, the find bar, a panel closing). */
  readonly taken: boolean;
  /** A dialog, a menu or the hub is open. */
  readonly modalOpen: boolean;
  /** A bar revealed at an edge has the keyboard focus. */
  readonly peekFocused: boolean;
}

export function escAction(s: EscState): EscAction {
  if (!s.on || s.taken || s.modalOpen) return 'none';
  return s.peekFocused ? 'hidePeek' : 'exit';
}
