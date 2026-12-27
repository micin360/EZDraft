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
  /** Texts written into the project when their bubble or dialog closes (#688); `all`: the tab is really going. */
  closeDialogs(all: boolean): void;
  /** Something isn't in the project's place yet. */
  atRisk(): boolean;
  /** The window's backup, at once; true = all changes are on the device. */
  backup(): boolean;
  /** Begins the save that waits for a quiet moment. */
  save(): void;
  /** Asked about whatever the backup holds: a project saved nowhere, a failed save, an open form. */
  unsaved(): boolean;
}

/** A field saved when it is left (a label, a name): left, and the focus back (the tab may stay). */
function leaveField(doc: Document, script: Element) {
  const el = doc.activeElement;
  if (!(el instanceof HTMLElement) || script.contains(el) || !el.matches('input, textarea')) return;
  el.blur();
  if (el.isConnected) el.focus({ preventScroll: true });
}

export function installLastWords(win: Window, doc: Document, h: LastWordsHost): void {
  const keep = (): boolean => {
    h.settle();
    if (!h.atRisk()) return true;
    // The backup first: it alone is surely done when the tab ends here.
    const kept = h.backup();
    h.save();
    return kept;
  };
  // The last event a phone's browser is sure to send; whoever comes back goes on writing where they were.
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'hidden') keep();
  });
  win.addEventListener('beforeunload', (e) => {
    leaveField(doc, h.script);
    h.closeDialogs(false);
    const kept = keep();
    if (!kept || h.unsaved()) e.preventDefault();
  });
  win.addEventListener('pagehide', () => {
    leaveField(doc, h.script);
    h.closeDialogs(true);
    keep();
  });
}
