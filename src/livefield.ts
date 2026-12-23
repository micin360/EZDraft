/**
 * Fields of a view whose redraw waits while the focus is inside it (#572): a collaborator's edit is in the
 * project, but the other fields still show the text of the last render. Entering such a field brings it up to
 * the project first (as the Překlad does, `syncRow`) – otherwise what is typed there would write the old text
 * back over the collaborator's.
 */
export type LiveField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/**
 * Keeps `el` up to date on entry. `now` = the field's content by the project now (as the field shows it);
 * undefined = its item is gone (the field is left as it is). `after` = what else shows the content.
 * Call it once the field has its value and its own save listeners.
 *
 * A text of the user that is not saved (a number being half written, a date not complete) is never replaced.
 */
export function followProject(el: LiveField, now: () => string | undefined, after?: () => void): void {
  /** The project's content the field was last in step with. */
  let base = now();
  /** The project's content just before the field's own save. */
  let before = base;
  let unsaved = false;
  for (const type of ['input', 'change']) {
    el.addEventListener(type, () => (before = now()), true);
    el.addEventListener(type, () => {
      const n = now();
      // The event saved nothing and the field says something else than the project.
      unsaved = n === before && el.value.trim() !== (n ?? '').trim();
      base = n;
    });
  }
  el.addEventListener('focus', () => {
    const n = now();
    if (n === undefined || n === base) return;
    if (unsaved && el.value.trim() !== (base ?? '').trim()) return;
    base = n;
    unsaved = false;
    if (el.value === n) return;
    if (el instanceof HTMLSelectElement) {
      // A choice the list doesn't have (made since it was drawn): shown after the redraw.
      if (![...el.options].some((o) => o.value === n)) return;
      el.value = n;
    } else {
      // Entered by Tab: the whole text is selected – it stays so.
      const all = !!el.value && el.selectionStart === 0 && el.selectionEnd === el.value.length;
      el.value = n;
      if (all) el.select();
    }
    after?.();
  });
}
