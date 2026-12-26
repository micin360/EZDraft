/**
 * What the app says to screen readers (#598, D-211). A message bar that was `hidden` until its text came is
 * never read: a live region has to be in the page before its content changes. So the visible bars are plain
 * text and every message goes through two regions that are always there – polite and assertive (work not saved,
 * data lost). Each message is a new node (the same words twice are read twice) added a moment later: after the
 * focus came back from a closed menu or dialog, so that reading the focused control doesn't cut it.
 *
 * A modal dialog makes the rest of the page inert for screen readers too: it gets its own pair of regions as it
 * opens, and a message goes to the topmost dialog open at the moment it is said.
 */
import { ModalStack } from './noticehost';
import { heldUntilShown } from './startcover';

/** From `announce()` to the text in the region: the focus settles first; a new region is known by then. */
export const SAY_DELAY = 150;
/** The same words again sooner than this = the same event (a held key), said once; each one starts it anew. */
export const SAY_REPEAT = 700;
/** How long a said message stays in its region (then nothing old is found there when browsing the page). */
const SAY_KEEP = 8000;

const modals = new ModalStack();
const lastAt = new Map<string, number>();
let waiting: { text: string; urgent: boolean; kind?: string }[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;

function region(kind: 'polite' | 'assertive'): HTMLElement {
  const el = document.createElement('div');
  // A log: each message added is read by itself, once (never the whole region again).
  el.setAttribute('role', 'log');
  el.setAttribute('aria-live', kind);
  el.setAttribute('aria-atomic', 'false');
  el.setAttribute('aria-relevant', 'additions');
  el.dataset.say = kind;
  return el;
}

/** The regions in the page or in the topmost modal dialog; made when missing (`fresh`: not to be filled yet). */
function regions(): { polite: Element; assertive: Element; fresh: boolean } {
  const host: Element = modals.update() ?? document.body;
  let box = [...host.children].find((c) => c.classList.contains('sr-say'));
  const fresh = !box;
  if (!box) {
    box = document.createElement('div');
    box.className = 'sr-say';
    box.append(region('polite'), region('assertive'));
    host.append(box);
  }
  return { polite: box.children[0], assertive: box.children[1], fresh };
}

function put(to: Element, text: string, kind?: string) {
  const line = document.createElement('div');
  if (kind) line.dataset.kind = kind;
  line.textContent = text;
  to.append(line);
  setTimeout(() => line.remove(), SAY_KEEP);
}

function flush() {
  // Said before the desktop window is on the screen (#602): nobody would hear it – all of it once it is there.
  // (`timer` stays set, so nothing said meanwhile starts another one.)
  if (heldUntilShown(() => (timer = setTimeout(flush, SAY_DELAY)))) return;
  timer = undefined;
  const r = regions();
  // A region just made (a dialog that opened or was re-rendered right now) is known a moment later.
  if (r.fresh) {
    timer = setTimeout(flush, SAY_DELAY);
    return;
  }
  const now = waiting;
  waiting = [];
  // Urgent ones together: an assertive message would cut the one before it.
  const urgent = now.filter((m) => m.urgent).map((m) => m.text);
  if (urgent.length) put(r.assertive, urgent.join(' '));
  for (const m of now) if (!m.urgent) put(r.polite, m.text, m.kind);
}

/** Messages of `kind` that are no longer true (#678): not said if they wait, not found in the page if they were said. */
export function unannounce(kind: string, but?: string): void {
  const old = (m: { kind?: string; text: string }) => m.kind === kind && m.text !== but;
  for (const m of waiting) if (old(m)) lastAt.delete(m.text);
  waiting = waiting.filter((m) => !old(m));
  for (const line of document.querySelectorAll<HTMLElement>('.sr-say [data-kind]')) {
    const text = line.textContent ?? '';
    if (!old({ kind: line.dataset.kind, text })) continue;
    lastAt.delete(text); // true again later: said again
    line.remove();
  }
}

/**
 * Says `text` once. `urgent`: work not saved or data lost – read at once; anything else waits for its turn.
 * `kind`: takes the place of the one of the same kind said before (#678).
 */
export function announce(text: string, o: { urgent?: boolean; kind?: string } = {}): void {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t || typeof document === 'undefined') return;
  if (o.kind) unannounce(o.kind, t);
  const now = performance.now();
  for (const [k, at] of lastAt) if (now - at >= SAY_REPEAT) lastAt.delete(k);
  const again = lastAt.has(t);
  lastAt.set(t, now);
  if (again) return;
  waiting.push({ text: t, urgent: !!o.urgent, ...(o.kind ? { kind: o.kind } : {}) });
  timer ??= setTimeout(flush, SAY_DELAY);
}

/**
 * A dialog says its role by the attribute too (#694): the browser tells NVDA only of a role that is written out,
 * and without it NVDA reads all the plain text of the dialog together with its name. The import's preview still wants
 * that: what it found and warns of has no description yet (`describeDialog`), the focus is on „Importovat“.
 */
function dialogRoles() {
  for (const d of document.querySelectorAll('dialog[open]:not([role]):not(.import-preview)')) d.setAttribute('role', 'dialog');
}

let described = 0;
/**
 * The text read with the dialog's name as it opens: of one that is a message, or asks something, and gives the focus to
 * a button past it. (Others only say their name and the focused control – #694.)
 */
export function describeDialog(d: HTMLDialogElement, texts: Iterable<Element>): void {
  const ids = [...texts].map((t) => (t.id ||= `dlg-text-${++described}`));
  if (ids.length) d.setAttribute('aria-describedby', ids.join(' '));
  else d.removeAttribute('aria-describedby');
}

/** The regions from the start of the app, and in every modal dialog as it opens (with its role). */
export function startAnnouncer(): void {
  regions();
  new MutationObserver(() => {
    dialogRoles();
    regions();
  }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['open'] });
}

/** A visible message that comes and goes: shown (null = hidden) and said when it appears or its words change. */
export function showNote(el: HTMLElement, text: string | null, o: { urgent?: boolean } = {}): void {
  const fresh = !!text && (el.hidden || el.textContent !== text);
  el.hidden = !text;
  el.textContent = text ?? '';
  if (fresh) announce(text!, o);
}

/**
 * A state that is told again and again (a save that keeps failing): said once, until it is over (#598).
 */
export class OnceSaid {
  private last = '';

  constructor(private readonly o: { urgent?: boolean } = {}) {}

  /** `state` = what is wrong now ('' = nothing known, keeps what was said); `text` = how it is said. */
  tell(state: string, text = state) {
    if (!state || state === this.last) return;
    this.last = state;
    announce(text, this.o);
  }

  /** It is over (or said another way: `state`): the same one next time is said anew. */
  reset(state = '') {
    this.last = state;
  }
}

/**
 * A line that is always in its place (the Beat Board's and the canvas's for screen readers, errors of a form). The same words
 * again change nothing in the page, so nothing would be read: emptied first, then set.
 */
export class LiveLine {
  readonly el: HTMLElement;
  private want = '';
  /** The words said last, also when the line was emptied since. */
  private last = '';
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** `alert`: a visible line for errors (read at once), else a polite one only for screen readers. */
  constructor(cls: string, alert = false) {
    this.el = document.createElement(alert ? 'p' : 'div');
    this.el.className = cls;
    if (alert) this.el.setAttribute('role', 'alert');
    else this.el.setAttribute('aria-live', 'polite');
  }

  /** What was said last (named as the element's property it stands for). */
  get textContent(): string {
    return this.want;
  }

  set textContent(text: string) {
    const again = !!text && text === this.last;
    if (text) this.last = text;
    clearTimeout(this.timer);
    this.want = text;
    this.el.textContent = again ? '' : text;
    // Before what was added to the line meanwhile (a button of the sign-in's error).
    if (again) this.timer = setTimeout(() => this.el.prepend(this.want), SAY_DELAY);
  }
}
