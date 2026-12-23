/**
 * Fields of a view whose redraw waits while the focus is inside it (#572): a collaborator's edit is in the
 * project, but the fields still show the text of the last render. Entering such a field brings it up to the
 * project first (as the Překlad does, `syncRow`), and so does an edit arriving while the focus only stands in
 * it (`syncActive`) – otherwise what is typed there would write the old text back over the collaborator's.
 */
export type LiveField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The field with the focus → brings it up to the project (nothing once the user has typed in it). */
const standing = new WeakMap<Element, () => void>();

/** Where a caret at `at` stands after `was` became `is`: before the changed part it stays, after it it moves along. */
export function movedCaret(was: string, is: string, at: number): number {
  let a = 0;
  while (a < was.length && a < is.length && was[a] === is[a]) a++;
  if (at <= a) return at;
  let z = 0;
  while (z < was.length - a && z < is.length - a && was[was.length - 1 - z] === is[is.length - 1 - z]) z++;
  return at >= was.length - z ? at + is.length - was.length : Math.min(at, is.length - z);
}

/**
 * Keeps `el` up to date. `now` = the field's content by the project now (as the field shows it); undefined = its
 * item is gone (the field is left as it is). `after` = what else shows the content.
 * Call it once the field has its value and its own save listeners.
 *
 * A text of the user that is not saved (a number being half written, a date not complete) is never replaced.
 */
export function followProject(el: LiveField, now: () => string | undefined, after?: () => void): void {
  /** The project's content the field was last in step with, and what the field said then. */
  let base = now();
  let clean = el.value;
  /** The project's content just before the field's own save. */
  let before = base;
  let typed = false;
  for (const type of ['input', 'change']) {
    el.addEventListener(type, () => (before = now()), true);
    el.addEventListener(type, () => {
      typed = true;
      const n = now();
      if (n === undefined || (n === before && el.value.trim() !== n.trim())) return; // nothing was saved by it
      base = n;
      clean = el.value;
    });
  }
  const sync = () => {
    const n = now();
    if (n === undefined || n === base || el.validity?.badInput) return;
    const text = el.value.trim();
    if (text !== clean.trim() && text !== (base ?? '').trim()) return; // not saved
    if (el instanceof HTMLSelectElement) {
      // A choice the list doesn't have (made since it was drawn): shown after the redraw.
      if (![...el.options].some((o) => o.value === n)) return;
      el.value = n;
    } else if (el.value !== n) {
      const was = el.value;
      const [s, e] = [el.selectionStart, el.selectionEnd];
      el.value = n;
      // Entered by Tab: the whole text is selected – it stays so (a number field doesn't say: selected too).
      if (el.type === 'number' || (was && s === 0 && e === was.length)) el.select();
      else if (s !== null && e !== null) el.setSelectionRange(movedCaret(was, n, s), movedCaret(was, n, e));
    }
    base = n;
    clean = el.value;
    after?.();
  };
  el.addEventListener('focus', () => {
    typed = false;
    sync();
  });
  standing.set(el, () => {
    if (!typed) sync();
  });
}

/** An edit from elsewhere arrived and the redraw waits: the field with the focus, not typed in yet, shows it. */
export function syncActive(root: Element): void {
  const a = document.activeElement;
  if (a && root.contains(a)) standing.get(a)?.();
}
