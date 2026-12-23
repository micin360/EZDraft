/**
 * One script import at a time (#301) and what it shows while a file is read (#521). A second Ctrl+Shift+O
 * (or Importovat scénář…) during a long read says the import is running – it never opens another file dialog;
 * a drop or Otevřít… with a script to import says the same. While the file is read and recognised a status
 * line at the bottom of the window says so (a PDF page by page). No pdf.js here – loadable in tests.
 */

export const IMPORT_BUSY = 'Import scénáře už probíhá – počkejte, až se dokončí.';

/** What the import is doing now. */
export type ReadStep = { step: 'file' } | { step: 'parse' } | { step: 'pages'; done: number; all: number };

/** The status line's text – announced once per step (the page count is not read out page by page). */
export function readingText(name: string, s: ReadStep): string {
  const what = s.step === 'file' ? 'čtu soubor' : s.step === 'parse' ? 'rozpoznávám scénář' : 'čtu strany PDF';
  return `Import „${name}“ – ${what}…`;
}

/** The page count shown after it (`pages` only). */
export const pageCount = (s: ReadStep): string => (s.step === 'pages' ? ` ${s.done} / ${s.all}` : '');

/** The status line of a file being read (at the bottom of the window, announced politely). */
export class ReadingStatus {
  private el: HTMLElement | null = null;
  private text: HTMLElement | null = null;
  private count: HTMLElement | null = null;
  private wanted = '';
  /** The live region's text set (it is filled a frame after it is in the page). */
  private ready = false;
  private closed = false;
  /** The file's name (another one when the access check picked another file). */
  constructor(public name: string) {}

  set(s: ReadStep) {
    // Never again once done: a read given up (a PDF's time limit) may still tell a page afterwards.
    if (this.closed) return;
    this.wanted = readingText(this.name, s);
    if (!this.el) {
      const el = (this.el = document.createElement('div'));
      el.className = 'import-reading';
      el.setAttribute('role', 'status');
      this.text = document.createElement('span');
      this.count = document.createElement('span');
      this.count.setAttribute('aria-hidden', 'true');
      el.append(this.text, this.count);
      document.body.append(el);
      // Filled after the live region is in the page, so screen readers announce it.
      requestAnimationFrame(() => {
        if (!this.text) return;
        this.ready = true;
        this.text.textContent = this.wanted;
      });
    } else if (this.ready && this.text!.textContent !== this.wanted) this.text!.textContent = this.wanted;
    this.count!.textContent = pageCount(s);
  }

  done() {
    this.closed = true;
    this.el?.remove();
    this.el = this.text = this.count = null;
  }
}

/** Recognises the file read (`parse`) with the status line on, and takes it away before the preview opens or an error. */
export async function recognise<T>(status: ReadingStatus, parse: () => Promise<T>): Promise<T> {
  status.set({ step: 'parse' });
  try {
    return await parse();
  } finally {
    status.done();
  }
}

export class ImportGate {
  private on = false;
  constructor(private notify: (msg: string) => void) {}

  get busy(): boolean {
    return this.on;
  }

  /** Runs an import with its status line (gone when it ends, however); while one runs, only says so (false = not run). */
  async run(name: string, fn: (status: ReadingStatus) => Promise<void>): Promise<boolean> {
    if (this.on) {
      this.notify(IMPORT_BUSY);
      return false;
    }
    this.on = true;
    const status = new ReadingStatus(name);
    try {
      await fn(status);
    } finally {
      status.done();
      this.on = false;
    }
    return true;
  }

  /**
   * The file dialog only when no import runs (#521): during a read it says so instead. Not held while the
   * dialog is open – a browser may never tell a dialog was cancelled.
   */
  async pick<T>(choose: () => Promise<T | null | undefined>, go: (picked: T) => unknown): Promise<void> {
    if (this.on) return void this.notify(IMPORT_BUSY);
    const picked = await choose();
    if (picked === null || picked === undefined) return;
    await go(picked);
  }
}
