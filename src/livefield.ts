import { typingTarget } from './focusreturn';
import { matchMap, mergeTyped, tokens } from './local/mergetext';
import { arrange, itemKey, takeAttributes } from './sameparts';
import { inPair, sameEnd, textDiff } from './textdiff';
import type { ConflictPlace } from './types';
import { parseAmount } from './budget';
import { wrote } from './writingplace';

/**
 * Fields of a view whose redraw waits while the focus is inside it (#572): a collaborator's edit is in the
 * project, but the fields still show the text of the last render. Entering such a field brings it up to the
 * project first, and so does an edit arriving while the focus is in it (`syncActive`) – also when the user has
 * been typing there (#679, D-240): what is typed next would write the old text back over the collaborator's.
 *
 * What the user typed is never lost by that. Typing saved at once (`input`) is in the project before a
 * collaborator's change is put into it (controller.ts), so the project's text has both: the field only shows it –
 * merged once, nothing can be doubled. Text not saved yet (an unfinished composition, a field saved when it is left)
 * is merged here, against the text the field last had from the project.
 */
export type LiveField = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

/** The field with the focus → brings it up to the project. */
const standing = new WeakMap<Element, () => void>();

/**
 * Where a caret at `at` stands after `was` became `is`: it stays between the same words. Text put in right at the
 * caret goes after it – `right`: before it (the start of a selection, so that typing over it never takes that text).
 */
export function movedCaret(was: string, is: string, at: number, right = false): number {
  const d = textDiff(was, is);
  if (at <= d.p && !(right && at === d.p && d.oldEnd === d.p)) return at;
  if (at >= d.oldEnd) return at + is.length - was.length;
  // Inside the changed part: by the words that stayed (several changes, the caret between them).
  const [a, b] = [tokens(was), tokens(is)];
  const map = matchMap(a, b);
  const start = (list: string[], n: number) => list.slice(0, n).join('').length;
  let to = Math.min(at, d.newEnd);
  for (let i = 0, s = 0; i < a.length; s += a[i++].length) {
    if (s + a[i].length < at) continue;
    const next = s + a[i].length === at ? i + 1 : -1;
    if (map[i] >= 0 && !(right && next > 0 && next < a.length && map[next] >= 0)) to = start(b, map[i]) + at - s;
    else if (next > 0 && next < a.length && map[next] >= 0) to = start(b, map[next]);
    break;
  }
  return inPair(is, to) ? to - 1 : to; // never inside an emoji (#614)
}

/**
 * Where a selection is after `was` became `is` (#823): at the words of it that stayed, with what was written among them. It
 * never takes in a word that was there and not selected; all of it gone = a caret there.
 */
export function movedRange(was: string, is: string, s: number, e: number): [number, number] {
  if (was === is) return [s, e];
  if (s === e) return [movedCaret(was, is, s), movedCaret(was, is, s)];
  const by = is.length - was.length;
  const [a, b] = [tokens(was), tokens(is)];
  const map = matchMap(a, b);
  const startsOf = (list: string[]) => list.reduce<number[]>((l, x) => (l.push(l[l.length - 1] + x.length), l), [0]);
  const [as, bs] = [startsOf(a), startsOf(b)];
  let { p, oldEnd, newEnd } = textDiff(was, is);
  // The start of a word is the same only by chance („most“ deleted before „mezi“): that word came from elsewhere.
  const word = map.findIndex((n, k) => n >= 0 && bs[n] < p && bs[n + 1] > p && as[k] !== bs[n]);
  if (word >= 0) {
    p = bs[map[word]];
    const same = sameEnd(was, is, Math.min(was.length, is.length) - p);
    [oldEnd, newEnd] = [was.length - same, is.length - same];
  }
  let from = s < p ? s : s >= oldEnd ? s + by : -1;
  let to = e <= p ? e : e >= oldEnd ? e + by : -1;
  // An end inside the changed part: by the words that stayed. What was written right before it is not in it.
  let [first, last, before] = [-1, -1, p];
  for (let i = 0; i < a.length && as[i] < e; i++) {
    if (map[i] < 0) continue;
    const at = bs[map[i]];
    if (as[i + 1] <= s) before = Math.max(before, at + a[i].length);
    else {
      if (first < 0) first = at + Math.max(0, s - as[i]);
      last = at + Math.min(as[i + 1], e) - as[i];
    }
  }
  if (from < 0) {
    if (s === p && !(map[as.indexOf(s)] >= 0)) from = s;
    else if (to >= 0) from = first < 0 ? newEnd : Math.min(first, newEnd);
    else from = first;
  }
  // (The same at the start of both texts stayed too, also a part of a word.)
  if (to < 0) to = s <= p ? Math.max(p, last) : last;
  if (from < 0 || to < 0) from = to = Math.min(before, newEnd);
  if (inPair(is, from)) from--;
  if (inPair(is, to)) to--;
  to = Math.max(from, to);
  // Where the texts alone don't tell which of the repeated letters is the new one („aa“ → „aaa“): the same words selected.
  const words = was.slice(s, e);
  if (is.slice(from, to) === words) return [from, to];
  if (is.startsWith(was.slice(0, e))) return [s, e];
  if (by > 0 && is.endsWith(was.slice(s))) return [s + by, e + by];
  const at = is.indexOf(words);
  const once = at >= 0 && is.indexOf(words, at + 1) < 0 && was.indexOf(words) === s && was.indexOf(words, s + 1) < 0;
  return once ? [at, at + words.length] : [from, to];
}

/** Where the text of a field is in the project (as in a conflict's record); unknown = the user is told the other version. */
const places = new WeakMap<Element, ConflictPlace>();
export function fieldPlace<T extends Element>(el: T, col: string, item: string, field: string): T {
  places.set(el, { col, item, field });
  return el;
}

/** Two versions of one place: `kept` stays in the field and the project, `other` was the project's. */
export interface Clash {
  place?: ConflictPlace;
  kept: string;
  other: string;
  /** The record this one takes the place of: the value was written on after it (a number, its next digits). */
  instead?: { kept: string; other: string };
}
/** What the app does with them (main.ts: „Konflikty sloučení“ and a notice); `value` = the project's value of a place. */
let sink: { value(place: ConflictPlace): string | undefined; keep(c: Clash): void } | null = null;
export function onClash(s: typeof sink): void {
  sink = s;
}
export const clashed = (c: Clash): void => {
  if (c.kept !== c.other || c.instead) sink?.keep(c); // (the same after all: its earlier record goes)
};

/** The element with an unfinished composition (IME, dead keys): never written into meanwhile. */
let composing: Element | null = null;
if (typeof document !== 'undefined') {
  document.addEventListener('compositionstart', (e) => (composing = e.target as Element), true);
  for (const t of ['compositionend', 'blur']) document.addEventListener(t, (e) => void (e.target === composing && (composing = null)), true);
}
/**
 * A field's own step before its save listeners: from the document, as listeners of the field itself run in the order
 * they were added in some engines (the capturing ones too).
 */
const beforeSave = new WeakMap<Element, (e: Event) => void>();
if (typeof document !== 'undefined') for (const t of ['input', 'change']) document.addEventListener(t, (e) => beforeSave.get(e.target as Element)?.(e), true);

/** Whether something in `root` is being composed (its redraw would break it off). */
export const composingIn = (root: Element): boolean => !!composing?.isConnected && root.contains(composing);

// What is typed and saved: where the user is writing (writingplace.ts) – after the field's own save, on the way up.
if (typeof document !== 'undefined') {
  let was: { place: ConflictPlace; value?: string } | undefined;
  for (const type of ['input', 'change']) {
    document.addEventListener(type, (e) => {
      const place = places.get(e.target as Element);
      was = place && { place, value: sink?.value(place) };
    }, true);
    document.addEventListener(type, (e) => {
      const place = places.get(e.target as Element);
      if (!place) return;
      const [value, before] = [sink?.value(place), was?.place === place ? was.value : undefined];
      // (`change`: the fields saved only once they are left.)
      if (type === 'input' || value !== before) wrote(place, value, before);
    });
  }
}

/** A field of plain text: a change of another part of it can be merged into it. */
const isText = (el: LiveField): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && (el.type === 'text' || el.type === 'search') && el.inputMode !== 'decimal' && el.inputMode !== 'numeric');

/** What a view knows better about its field than the field itself. */
export interface FollowOptions {
  /** Longest text the project keeps there, in characters (code points, not UTF-16 units); `maxLength` may allow more. */
  max?: number;
  /** The project's content now, when it is at hand already. */
  start?: string;
}

/**
 * Keeps `el` up to date. `now` = the field's content by the project now (as the field shows it); undefined = its
 * item is gone (the field is left as it is). `after` = what else shows the content (told what the field had from the
 * project before). Call it once the field has its value and its own save listeners.
 *
 * A text of the user that is not saved is never replaced: a plain text is merged with the project's, a value (a
 * number being half written, a date not complete) stays. The same place changed on both sides – or a value written
 * over the collaborator's: the field's is saved, the other goes among the conflicts (`fieldPlace`).
 */
export function followProject(el: LiveField, now: () => string | undefined, after?: (was: string) => void, opts: FollowOptions = {}): void {
  const text = isText(el);
  /** The project's content the field was last in step with, and what the field said then. */
  let base = opts.start ?? now();
  let clean = el.value;
  /** The project's content just before the field's own save (and as a record has it). */
  let before = base;
  let raw: string | undefined;
  /** Something was typed since the field was entered. */
  let typed = false;
  /** An `input` held back until the composition ends (the project has changed under it). */
  let held = false;
  /** A collaborator's change was merged into text not saved yet: the browser may not send its `change`. */
  let merged = false;
  /** The text before those unsaved edits: written back, there is nothing of the user's to save. */
  let origin = '';
  /** The project's versions of a place that is written differently here (recorded once the field is saved). */
  let others: string[] = [];
  /** A value's record of this visit (it goes on with the value until the field is left). */
  let told: Clash | null = null;

  /** Another way to write the project's number („1000“ for „1 000“): nothing of the user's to keep. */
  const sameNumber = () => (el.inputMode === 'decimal' || el.inputMode === 'numeric') && ((n) => n !== null && n === parseAmount(base ?? ''))(parseAmount(el.value));
  const dirty = () => (text ? el.value !== clean && el.value !== (base ?? '') : el.value.trim() !== clean.trim() && el.value.trim() !== (base ?? '').trim() && !sameNumber());
  const put = (v: string, entering = false) => {
    if (el.value === v || el instanceof HTMLSelectElement) return;
    const was = el.value;
    const [s, e, dir, top] = [el.selectionStart, el.selectionEnd, el.selectionDirection, el.scrollTop];
    el.value = v;
    // Entered by Tab: the whole text is selected – it stays so (a number field doesn't say: selected too).
    if (el.type === 'number' || (entering && was && s === 0 && e === was.length)) el.select();
    else if (s !== null && e !== null) {
      el.setSelectionRange(...movedRange(was, v, s, e), dir ?? undefined);
    }
    el.scrollTop = top;
  };
  const sync = (entering = false) => {
    const n = now();
    if (n === undefined || n === base || el.validity?.badInput || composing === el) return;
    if (dirty()) {
      if (!text) return; // a value half written: a later save tells about the collaborator's
      const m = mergeTyped(base ?? '', el.value, n);
      const over = opts.max !== undefined ? Array.from(m.text).length > opts.max : el.maxLength > 0 && m.text.length > el.maxLength; // (the project would cut its end off – maybe theirs)
      const lost = over ? n : m.other;
      if (lost !== undefined && !others.includes(lost)) others.push(lost);
      if (!over) put(m.text);
      if (!merged) origin = base ?? '';
      merged = true;
      base = clean = n;
      return;
    }
    if (el instanceof HTMLSelectElement) {
      // A choice the list doesn't have (made since it was drawn): shown after the redraw.
      if (![...el.options].some((o) => o.value === n)) return;
      el.value = n;
    } else if (!text && typed) return; // the next digit would go into another number: once the field is left
    else put(n, entering);
    const was = base ?? '';
    base = n;
    clean = el.value;
    after?.(was);
  };

  /** Typed and put back meanwhile: the project's text. */
  const withdrawn = () => {
    if (!merged || el.value !== origin) return;
    put(base ?? '');
    clean = el.value;
    merged = false;
    others = [];
  };

  beforeSave.set(el, (e) => {
    if (composing === el && now() !== base && now() !== undefined) {
      // Saved now, the text without the collaborator's change would replace it: merged once it is composed.
      held = true;
      e.stopImmediatePropagation();
      return;
    }
    if (text) sync();
    if (e.type === 'change') withdrawn();
    before = now();
    const place = places.get(el);
    raw = place && sink?.value(place);
  });
  for (const type of ['input', 'change']) {
    el.addEventListener(type, () => {
      typed = true;
      if (type === 'change') merged = false;
      const n = now();
      if (n === undefined) return;
      if ((before === undefined || n === before) && el.value.trim() !== n.trim()) {
        // Nothing was saved by it. (`before` unknown: an edit put back – its text is no unsaved one, the project's is shown on entry, #655.)
        if (before === undefined) clean = el.value;
        return;
      }
      // A value written over the one a collaborator set meanwhile.
      const over = !text && before !== undefined && before !== base && n !== before ? before : undefined;
      base = n;
      clean = el.value;
      merged = false;
      const place = places.get(el);
      if (over !== undefined) {
        // (A value as its record has it – a number, not „1 500“; a choice by its name where only said.)
        const kept = place && sink?.value(place);
        const exact = kept !== undefined && raw !== undefined;
        const name = !place && el instanceof HTMLSelectElement ? [...el.options].find((o) => o.value === over)?.text : undefined;
        clashed((told = { place, kept: exact ? kept : n, other: exact ? raw! : (name ?? over) }));
        return;
      }
      const lost = others;
      others = [];
      for (const x of lost) if (x !== n) clashed({ place, kept: n, other: x });
    });
  }
  el.addEventListener('compositionend', () => {
    if (composing === el) composing = null;
    sync();
    if (!held) return;
    held = false;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  el.addEventListener('focus', () => {
    typed = false;
    told = null;
    sync(true);
  });
  el.addEventListener('blur', () => {
    typed = false;
    // The value was written on after its conflict: the record has the one that stays (so the other can be used).
    const t = told;
    told = null;
    const kept = t?.place && now() === base ? sink?.value(t.place) : undefined;
    if (t && kept !== undefined && kept !== t.kept) clashed({ place: t.place, kept, other: t.other, instead: { kept: t.kept, other: t.other } });
    withdrawn();
    if (merged) el.dispatchEvent(new Event('change', { bubbles: true }));
    sync();
  });
  standing.set(el, () => sync());
  steps.set(el, () => {
    if (now() !== el.value) return;
    base = clean = el.value;
    merged = false;
    others = [];
  });
}

/**
 * A field whose text the view puts together itself (a form with a draft) shows the project's text again: it follows
 * the project from here on – not from what the project had when the field was drawn (#688).
 */
const steps = new WeakMap<Element, () => void>();
export function inStep(el: Element): void {
  steps.get(el)?.();
}

/** An edit from elsewhere arrived and the redraw waits: the field with the focus shows it. */
export function syncActive(root: Element): void {
  const a = typingTarget(root); // also the field the open palette gives the focus back to (#535)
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
 * around it out of date). false = the new drawing has no such field: nothing done. `known` = the field of the new
 * drawing that stands for it, when the view knows it (src/redraw.ts). `parts`: what is drawn the same stays too
 * (src/sameparts.ts).
 */
export function redrawAround(root: Element, fresh: Element, field: Element, known?: Element, parts?: string): boolean {
  const sign = signOf(field);
  const same = (r: Element) => [...r.querySelectorAll(field.tagName)].filter((x) => signOf(x) === sign);
  const [was, now] = known ? [[field], [known]] : [same(root), same(fresh)];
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
  // Kept with what is in another item now (a banner moved to another day): the controls around it are of that one – new.
  let reuse = parts;
  keep.forEach((stay, i) => {
    const model = next[i];
    const beside = [...(model.parentNode?.childNodes ?? [])];
    if (reuse) arrange(parent, beside, reuse, { el: stay, model });
    else {
      const at = beside.indexOf(model);
      for (const x of [...parent.childNodes]) if (x !== stay) x.remove();
      stay.before(...beside.slice(0, at));
      stay.after(...beside.slice(at + 1));
    }
    if (itemKey(stay) !== itemKey(model)) reuse = undefined;
    if (stay !== field) takeAttributes(stay, model);
    parent = stay;
  });
  return true;
}
