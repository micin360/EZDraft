/**
 * What was typed in the last moment before the tab is hidden or closed (#720, D-256). A closing tab runs nothing after
 * its events: the window's backup is written in the very step (localStorage; a big project's row asked for and
 * committed), the project's own save is only begun. The browser asks while something isn't on the device yet; what is
 * there and only waits to be sent is never asked about.
 */
export interface LastWordsHost {
  /** The script's editor: its text is read from the page, it needs no leaving. */
  script: Element;
  /** What was typed goes into the project (and a shared one's queue) now, not after its short wait. */
  settle(): void;
  /**
   * Texts written into the project when their bubble or dialog closes (#688). `stay`: the user may go on writing – what
   * can be written leaves them open; else the tab is really going.
   */
  finishForms(stay: boolean): void;
  /** Something isn't in the project's place yet. */
  atRisk(): boolean;
  /** The window's backup, at once; true = all changes are on the device. */
  backup(): boolean;
  /** Begins the save that waits for a quiet moment. */
  save(): void;
  /** Asked about whatever the backup holds: a project saved nowhere, a failed save, a text not confirmed or sent. */
  unsaved(): boolean;
}

/** A field saved when it is left (a label, a name): left, and the focus back where it was (the tab may stay). */
function leaveField(doc: Document, script: Element) {
  const el = doc.activeElement;
  if (!(el instanceof HTMLElement) || script.contains(el)) return;
  const rich = !el.matches('input, textarea');
  if (rich && !el.matches('[contenteditable=""], [contenteditable="true"]')) return;
  const sel = rich ? doc.getSelection() : null;
  const at = sel?.rangeCount ? sel.getRangeAt(0).cloneRange() : null;
  el.blur();
  if (!el.isConnected) return;
  el.focus({ preventScroll: true });
  if (at && el.contains(at.startContainer)) {
    sel!.removeAllRanges();
    sel!.addRange(at);
  }
}

const FORM_TEXT = 'dialog[open] form[method="dialog"] :is(textarea, input:not([type]), input[type="text"])';

export function installLastWords(win: Window, doc: Document, h: LastWordsHost): void {
  /** Fields the user wrote in: a dialog confirmed by its button would be lost with its text. */
  const written = new WeakSet<EventTarget>();
  doc.addEventListener('input', (e) => e.target && written.add(e.target), true);
  const formOpen = () => [...doc.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(FORM_TEXT)].some((f) => written.has(f) && !!f.value.trim());

  /** One step failing never stops the ones after it: the backup is written whatever happens. */
  const did = (step: () => void): boolean => {
    try {
      step();
      return true;
    } catch (e) {
      console.warn('EZDraft: poslední změny před zavřením', e);
      return false;
    }
  };
  /** False = something may not be on the device. */
  const keep = (stay: boolean): boolean => {
    let ok = did(() => leaveField(doc, h.script));
    ok = did(() => h.finishForms(stay)) && ok;
    ok = did(() => h.settle()) && ok;
    if (!h.atRisk()) return ok;
    // The backup first: it alone is surely done when the tab ends here.
    let kept = false;
    did(() => (kept = h.backup()));
    did(() => h.save());
    return ok && kept;
  };
  // The last event a phone's browser is sure to send; whoever comes back goes on writing where they were.
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') keep(true);
  });
  win.addEventListener('beforeunload', (e) => {
    const kept = keep(true);
    if (!kept || h.unsaved() || formOpen()) e.preventDefault();
  });
  win.addEventListener('pagehide', () => void keep(false));
}
