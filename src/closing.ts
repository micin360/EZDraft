/**
 * What is being written and is no part of the project yet – one rule for the web and the desktop app (#758, D-256) – and
 * the closing of a desktop window, which asks about it (the browser asks by itself: lastwords.ts).
 */

/** Dialogs whose text counts only once confirmed (a note, a question for a text, a citation); the others save what is written when a field is left. */
const FORMS = ['dialog.prompt-dialog[open]', 'dialog.sn-dialog[open]:not([aria-labelledby="sn-tags-title"])'];
const FIELDS = ['textarea', 'input:not([type])', 'input[type="text"]'];
const FORM_TEXT = FORMS.flatMap((d) => FIELDS.map((f) => `${d} ${f}`)).join(', ');

type Field = HTMLInputElement | HTMLTextAreaElement;

/** The dialog's name as its title says it. */
function dialogName(d: Element): string {
  const by = d.getAttribute('aria-labelledby');
  return (d.getAttribute('aria-label') ?? (by && d.ownerDocument.getElementById(by)?.textContent) ?? '').trim();
}

/** Watches the dialogs whose text would be lost: the names of the open ones the user wrote in (not yet confirmed). */
export function watchForms(doc: Document): () => string[] {
  /** Fields the user wrote in, and what was in a field before (never what they wrote, coming back to it). */
  const written = new WeakSet<EventTarget>();
  const before = new WeakMap<EventTarget, string>();
  doc.addEventListener(
    'focusin',
    (e) => {
      const f = e.target as Field | null;
      if (f?.matches?.('input, textarea') && !written.has(f) && !before.has(f)) before.set(f, f.value);
    },
    true,
  );
  doc.addEventListener('input', (e) => e.target && written.add(e.target), true);
  // Confirmed or given up: the same dialog opened again starts anew.
  doc.addEventListener(
    'close',
    (e) =>
      (e.target as Element | null)?.querySelectorAll?.('input, textarea').forEach((f) => {
        written.delete(f);
        before.delete(f);
      }),
    true,
  );
  return () => {
    const dialogs = new Set<Element>();
    for (const f of doc.querySelectorAll<Field>(FORM_TEXT)) if (written.has(f) && f.value.trim() && f.value !== before.get(f)) dialogs.add(f.closest('dialog')!);
    return [...dialogs].map(dialogName);
  };
}

/** What is written and not sent, added or confirmed, as the user knows it. */
export function unsentNames(is: { comment: boolean; message: boolean; item: boolean; task: boolean; forms: string[] }): string[] {
  return [
    ...is.forms.map((n) => (n ? `okno „${n}“` : 'okno s rozepsaným textem')),
    ...(is.comment ? ['neodeslaný komentář'] : []),
    ...(is.message ? ['neodeslaná zpráva v chatu'] : []),
    ...(is.item ? ['nepřidaná položka v rozpisu scény'] : []),
    ...(is.task ? ['nepřidaný úkol'] : []),
  ];
}

/** What will be lost and by what. */
export const lossText = (names: string[], intro = 'Zavřením okna se ztratí rozepsaný text'): string => `${intro}:\n${names.map((n) => `• ${n}`).join('\n')}`;
/** The one question about all of it. */
export const lossQuestion = (names: string[]): string => `${lossText(names)}\n\nOpravdu chcete okno zavřít?`;

export interface ClosingHost {
  /** „Odhlašuji…“ for a moment: closed now, the account would stay signed in (D-225). */
  signingOut(): boolean;
  /** What is written and would be lost (`unsentNames`). */
  unsent(): string[];
  ask(message: string, labels?: { ok: string; cancel: string }): Promise<boolean>;
  /** Unsaved edits of a Bible entry: saved or discarded; false = the window stays. */
  leaveBible(): Promise<boolean>;
  /** What is written in fields, the title page's dialog and a footnote's bubble goes into the project. */
  finish(): void;
  /** The current content is saved, not only a save already running (#114); false = it could not be. */
  save(): Promise<boolean>;
  /** The project is saved nowhere. */
  unsaved(): boolean;
  /** The window closes now. */
  closing(): Promise<void>;
  /** The window stays open. */
  refused(): void;
}

/** The closing of a desktop window: its cross, Alt+F4 and an update being installed all come here. */
export class WindowClosing {
  private asking = false;
  /** The user has agreed: the page going away asks nothing more. */
  going = false;

  constructor(private h: ClosingHost) {}

  async request(e: { preventDefault(): void }): Promise<void> {
    // Asked already (the cross again): the first question decides.
    if (this.asking) return e.preventDefault();
    this.asking = true;
    const at = document.activeElement;
    try {
      this.going = await this.may();
      if (this.going) return;
      e.preventDefault();
      this.h.refused();
      // The user goes on where they were writing (left on the way, or by the question).
      if (at instanceof HTMLElement && at.isConnected && (!document.activeElement || document.activeElement === document.body)) at.focus({ preventScroll: true });
    } finally {
      this.asking = false;
    }
  }

  private async may(): Promise<boolean> {
    const h = this.h;
    if (h.signingOut()) return false;
    // Before anything is left, finished or closed: refused, the user goes on where they were writing.
    const names = h.unsent();
    if (names.length && !(await h.ask(lossQuestion(names), { ok: 'Zavřít a zahodit', cancel: 'Zrušit' }))) return false;
    if (!(await h.leaveBible())) return false;
    h.finish();
    if (!(await h.save()) && !(await h.ask('Poslední změny se nepodařilo uložit. Přesto zavřít?'))) return false;
    // One of more windows (D-161): only this window closes (the app with its last one).
    if (h.unsaved() && !(await h.ask('Projekt není uložený. Opravdu chcete okno zavřít?'))) return false;
    await h.closing();
    return true;
  }
}

/** The page of a desktop window loaded again (F5): the web view asks, as a browser does. `atRisk`: something would be lost. */
export function guardReload(win: Window, closing: { going: boolean }, atRisk: () => boolean): void {
  win.addEventListener('beforeunload', (e) => {
    if (!closing.going && atRisk()) e.preventDefault();
  });
}
