// Režim soustředění (#343, D-167) – the logic without the DOM: the edges revealing the bars, what the lock
// of „Jen piš dál“ lets through, what a selection change means under it, and what Esc does.
import { edgeAt, editAllowed, escAction, selectionVerdict, statusAlert, EDGE_PX, type EditAt, type SelectionAt } from '../src/focusmode';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---------------------------------------------------------------- edges
const W = 1200;
const H = 800;
eq('edge: the top row', edgeAt(500, 0, W, H), 'top');
eq('edge: within the margin of the top', edgeAt(500, EDGE_PX, W, H), 'top');
eq('edge: just below the margin = none', edgeAt(500, EDGE_PX + 1, W, H), null);
eq('edge: the bottom row', edgeAt(500, H - 1, W, H), 'bottom');
eq('edge: the left side', edgeAt(0, 400, W, H), 'left');
eq('edge: the right side', edgeAt(W - 1, 400, W, H), 'right');
eq('edge: the middle = none', edgeAt(600, 400, W, H), null);
eq('edge: a corner – top / bottom win', [edgeAt(0, 0, W, H), edgeAt(W - 1, H - 1, W, H)], ['top', 'bottom']);
eq('edge: no window size / no position = none', [edgeAt(0, 0, 0, 0), edgeAt(NaN, 3, W, H)], [null, null]);

// ---------------------------------------------------------------- the lock of edits
const at = (startIndex: number, startOffset: number, endIndex = startIndex, collapsed = true, startEmpty = false): EditAt => ({ startIndex, startOffset, endIndex, collapsed, startEmpty });
eq('lock off: everything goes', editAllowed(at(0, 0), 'deleteBackward', -1), true);
eq('typing in the writable element', editAllowed(at(5, 3), 'insert', 5), true);
eq('typing after it (an element written later)', editAllowed(at(7, 0), 'insert', 5), true);
eq('typing above it: locked', editAllowed(at(4, 2), 'insert', 5), false);
eq('Backspace inside the writable element (Q2 a)', editAllowed(at(5, 3), 'deleteBackward', 5), true);
eq('Backspace at its very start: would join the locked one – locked', editAllowed(at(5, 0), 'deleteBackward', 5), false);
eq('Backspace at the start of a later element: joins the writable one – fine', editAllowed(at(6, 0), 'deleteBackward', 5), true);
eq('Delete at its very start: fine', editAllowed(at(5, 0), 'deleteForward', 5), true);
eq('Enter at the start of a non-empty one: a line above – locked', editAllowed(at(5, 0), 'enter', 5), false);
eq('Enter at the start of an empty one: only its type changes – fine', editAllowed(at(5, 0, 5, true, true), 'enter', 5), true);
eq('Enter inside: fine', editAllowed(at(5, 2), 'enter', 5), true);
eq('Enter over a selection from the start of a non-empty one: a line above too – locked', editAllowed(at(5, 0, 5, false), 'enter', 5), false);
eq('Enter over a selection reaching the next element from its start: locked', editAllowed(at(5, 0, 6, false), 'enter', 5), false);
eq('a selection from the locked part into the writable one: locked', editAllowed(at(4, 1, 6, false), 'insert', 5), false);
eq('a selection inside the writable part: fine', editAllowed(at(5, 0, 6, false), 'other', 5), true);
eq('a selection from the start of the writable one: fine (nothing above changes)', editAllowed(at(5, 0, 5, false), 'deleteBackward', 5), true);
eq('the first element can be the writable one', editAllowed(at(0, 0, 0, true), 'deleteBackward', 0), false);

// ---------------------------------------------------------------- selection changes
const sel = (anchorIndex: number, anchorOffset: number, focusIndex = anchorIndex, focusOffset = anchorOffset, count = 10, lastLength = 5): SelectionAt => ({
  anchorIndex,
  anchorOffset,
  focusIndex,
  focusOffset,
  collapsed: anchorIndex === focusIndex && anchorOffset === focusOffset,
  count,
  lastLength,
});
eq('caret in the writable element: ok', selectionVerdict(sel(5, 2), 5), { kind: 'ok' });
eq('caret onto the dimmed one above: back to the writable one', selectionVerdict(sel(4, 1), 5), { kind: 'clamp' });
eq('caret past it: the boundary slides there', selectionVerdict(sel(7, 0), 5), { kind: 'slide', to: 7 });
eq('caret put into the hidden text (a search result): the lock ends', selectionVerdict(sel(2, 0), 5), { kind: 'end' });
eq('a range put into the hidden text: the lock ends', selectionVerdict(sel(1, 0, 1, 4), 5), { kind: 'end' });
eq('Shift+↑ from the writable one keeps the anchor: ok', selectionVerdict(sel(5, 2, 1, 0), 5), { kind: 'ok' });
eq('everything selected (Ctrl+A): only the writable part', selectionVerdict(sel(0, 0, 9, 5), 5), { kind: 'selectWritable' });
eq('everything selected backward: the same', selectionVerdict(sel(9, 5, 0, 0), 5), { kind: 'selectWritable' });
eq('everything selected with the first element writable: ok', selectionVerdict(sel(0, 0, 9, 5), 0), { kind: 'ok' });
eq('lock off: ok', selectionVerdict(sel(0, 0), -1), { kind: 'ok' });
eq('a non-collapsed selection past it does not slide', selectionVerdict(sel(5, 0, 7, 1), 5), { kind: 'ok' });

// ---------------------------------------------------------------- saving errors said while the bars are hidden
eq('status: an error in the mode – said', statusAlert(true, 'error', ' ⚠ Neuloženo –  disk je plný ', undefined), '⚠ Neuloženo – disk je plný');
eq('status: the same error again – not said twice', statusAlert(true, 'error', '⚠ Neuloženo – disk je plný', '⚠ Neuloženo – disk je plný'), null);
eq('status: another error – said', statusAlert(true, 'error', '⚠ Neodesláno', '⚠ Neuloženo – disk je plný'), '⚠ Neodesláno');
eq('status: saving / saved – nothing', [statusAlert(true, 'pending', 'Ukládám…', undefined), statusAlert(true, 'ok', 'Uloženo', undefined)], [null, null]);
eq('status: outside the mode (the bar is seen) – nothing', statusAlert(false, 'error', '⚠ Neuloženo', undefined), null);
eq('status: an empty error text – nothing', statusAlert(true, 'error', '  ', undefined), null);

// ---------------------------------------------------------------- Esc
const esc = (over: Partial<Parameters<typeof escAction>[0]> = {}) => escAction({ on: true, taken: false, modalOpen: false, peekFocused: false, ...over });
eq('Esc: ends the mode', esc(), 'exit');
eq('Esc: the mode off – nothing', esc({ on: false }), 'none');
eq('Esc: taken above (suggestions, find bar, a panel) – nothing', esc({ taken: true }), 'none');
eq('Esc: under a dialog or a menu – nothing', esc({ modalOpen: true }), 'none');
eq('Esc: in a revealed bar – hides the bar first', esc({ peekFocused: true }), 'hidePeek');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
