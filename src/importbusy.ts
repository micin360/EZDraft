/**
 * One script import at a time (#301) and what it shows while a file is read (#521). A second Ctrl+Shift+O
 * (or Importovat scénář…) during a long read says the import is running – it never opens another file dialog;
 * a drop or Otevřít… with a script to import says the same. While the file is read and recognised a status
 * line at the bottom of the window says so (a PDF page by page). No pdf.js here – loadable in tests.
 */

export const IMPORT_BUSY = 'Import scénáře už probíhá – počkejte, až se dokončí.';

/** What the import is doing now. */
export type ReadStep = { step: 'file' } | { step: 'parse' } | { step: 'pages'; done: number; all: number };

/** The status line's text. */
export function readingText(name: string, s: ReadStep): string {
  const what = s.step === 'file' ? 'čtu soubor' : s.step === 'parse' ? 'rozpoznávám scénář' : `čtu stranu ${s.done} z ${s.all}`;
  return `Import „${name}“ – ${what}…`;
}

export class ImportGate {
  private on = false;
  constructor(private notify: (msg: string) => void) {}

  get busy(): boolean {
    return this.on;
  }

  /** Runs an import; while one runs, only says so (false = not run). */
  async run(fn: () => Promise<void>): Promise<boolean> {
    if (this.on) {
      this.notify(IMPORT_BUSY);
      return false;
    }
    this.on = true;
    try {
      await fn();
    } finally {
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

/** The status line of a file being read (at the bottom of the window, announced politely). */
export class ReadingStatus {
  private el: HTMLElement | null = null;
  /** The file's name (another one when the access check picked another file). */
  constructor(public name: string) {}

  set(s: ReadStep) {
    if (!this.el) {
      const el = (this.el = document.createElement('div'));
      el.className = 'import-reading';
      el.setAttribute('role', 'status');
      el.setAttribute('aria-live', 'polite');
      document.body.append(el);
    }
    this.el.textContent = readingText(this.name, s);
  }

  done() {
    this.el?.remove();
    this.el = null;
  }
}
