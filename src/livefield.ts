import { typingTarget } from './focusreturn';
import { inPair, textDiff } from './textdiff';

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
  const d = textDiff(was, is);
  if (at <= d.p) return at;
  if (at >= d.oldEnd) return at + is.length - was.length;
  const to = Math.min(at, d.newEnd);
  return inPair(is, to) ? to - 1 : to; // never inside an emoji (#614)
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
      if (n === undefined) return;
      if ((before === undefined || n === before) && el.value.trim() !== n.trim()) {
        // Nothing was saved by it. (`before` unknown: an edit put back – its text is no unsaved one, the project's is shown on entry, #655.)
        if (before === undefined) clean = el.value;
        return;
      }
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
  const a = typingTarget(); // also the field the open palette gives the focus back to (#535)
  if (a && root.contains(a)) standing.get(a)?.();
}

/** What works with a field beside it (its „Přidat“, its citations): stays with the field when all else is drawn again. */
const kits = new WeakMap<Element, Element[]>();
export function keepWith(field: Element, ...els: Element[]): void {
  kits.set(field, els);
}

/**
 * What stays when all else is drawn again: the field with the focus, or the whole group it is a part of
 * (`data-together` – choices and the button that uses them, a comment with its name: one is no good without
 * the others). null = nothing is being written.
 */
export const keptPart = (active: Element): HTMLElement | null => active.closest<HTMLElement>('[data-together]') ?? active.closest<HTMLElement>('input, textarea, select');

/** How a field is found again in the new drawing: its key, else its kind and its label. */
const signOf = (el: Element): string => {
  const d = (el as HTMLElement).dataset ?? {};
  return [el.tagName, d.key ?? d.tagKey ?? '', (el as HTMLInputElement).type ?? '', el.getAttribute('aria-label') ?? '', el.getAttribute('placeholder') ?? '', el.closest('label')?.querySelector('span')?.textContent ?? ''].join('|');
};

/**
 * Everything in `root` drawn again as `fresh` has it, except `field`, which stays in the page untouched – its text,
 * caret and an open list or an unfinished composition with it (#572: a text being written never keeps what is
 * around it out of date). false = the new drawing has no such field: nothing done.
 */
export function redrawAround(root: Element, fresh: Element, field: Element): boolean {
  const sign = signOf(field);
  const same = (r: Element) => [...r.querySelectorAll(field.tagName)].filter((x) => signOf(x) === sign);
  const [was, now] = [same(root), same(fresh)];
  const twin = was.length === now.length ? now[was.indexOf(field)] : undefined;
  if (!twin) return false;
  const path = (el: Element, top: Element) => {
    const out: Element[] = [];
    for (let x: Element | null = el; x && x !== top; x = x.parentElement) out.unshift(x);
    return out;
  };
  const [keep, next] = [path(field, root), path(twin, fresh)];
  if (keep.length !== next.length || keep.some((x, i) => x.tagName !== next[i].tagName)) return false;
  // What works with the kept field is its own, not the twin's.
  const [mine, theirs] = [kits.get(field) ?? [], kits.get(twin) ?? []];
  theirs.forEach((x, i) => mine[i] && fresh.contains(x) && x.replaceWith(mine[i]));
  let parent = root;
  keep.forEach((stay, i) => {
    const model = next[i];
    const beside = [...(model.parentNode?.childNodes ?? [])];
    const at = beside.indexOf(model);
    for (const x of [...parent.childNodes]) if (x !== stay) x.remove();
    stay.before(...beside.slice(0, at));
    stay.after(...beside.slice(at + 1));
    if (stay !== field) {
      for (const n of stay.getAttributeNames()) if (!model.hasAttribute(n)) stay.removeAttribute(n);
      for (const n of model.getAttributeNames()) if (stay.getAttribute(n) !== model.getAttribute(n)) stay.setAttribute(n, model.getAttribute(n)!);
    }
    parent = stay;
  });
  return true;
}
