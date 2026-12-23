/**
 * Soubor → Importovat scénář… (Ctrl/⌘+Shift+O), a file dropped on the window, and Otevřít… with a PDF,
 * Word or Markdown file (#301): the file read (desktop: by its path, access confirmed – #115; browser and
 * drops: the File), parsed (`scriptimport.ts`), previewed (`importpreview.ts`) and opened as a new project
 * (`ProjectOpener.openImport`). pdf.js is loaded only here, only when a PDF is imported.
 */
import { isTauri } from './fileio';
import { ImportGate, ReadingStatus } from './importbusy';
import { showImportPreview } from './importpreview';
import type { ProjectOpener } from './opening';
import { IMPORT_EXTENSIONS, IMPORT_MAX_BYTES, ImportError, importedProject, parseImport, type ImportDeps, type ImportSource } from './scriptimport';
import { projectNameFromFile, sanitizeName } from './store';

/** Ctrl/⌘+Shift+O (shown in the menu and the Hub's tooltip). */
export const IMPORT_KEY = 'Ctrl+Shift+O';

/** Opened by Otevřít… as an import (the formats Otevřít… did not read before #301). */
export const IMPORT_ONLY = /\.(pdf|docx|dotx|md|markdown)$/i;

export interface ImportCmdHost {
  opener: Pick<ProjectOpener, 'openImport' | 'readImportPath'>;
  notify(msg: string): void;
  /** A project file (.json, .cau) dropped in the browser: opened as Otevřít… opens it. */
  openProjectFile(file: File): void;
}

/** Lazy: pdf.js (≈ 1.5 MB with its worker) only when a PDF is imported; its pages told to the status line (#521). */
const depsFor = (status?: ReadingStatus): ImportDeps => ({
  pdfPages: async (bytes) => (await import('./pdfload')).pdfPages(bytes, status && ((done, all) => status.set({ step: 'pages', done, all }))),
});

const largest = Math.max(...Object.values(IMPORT_MAX_BYTES));

/** The file's bytes, refused above the largest import limit before it is read. */
async function fromFile(f: File, status: ReadingStatus): Promise<ImportSource> {
  if (f.size > largest) throw new ImportError(`Soubor je na import příliš velký (víc než ${Math.round(largest / (1024 * 1024))} MB).`);
  status.set({ step: 'file' });
  return { name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) };
}

/** A file picked in the browser (null = cancelled). */
function chooseFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => resolve(null));
    input.click();
  });
}

export function createScriptImport(h: ImportCmdHost) {
  /** One import at a time (a PDF can take a while to read; a second drop or Ctrl+Shift+O only says so – #521). */
  const gate = new ImportGate((msg) => h.notify(msg));
  /** An import with its status line shown while the file is read and recognised (#521). */
  const once = (name: string, run: (status: ReadingStatus) => Promise<void>) =>
    gate.run(async () => {
      const status = new ReadingStatus(name);
      try {
        await run(status);
      } finally {
        status.done();
      }
    });
  const preview = (extra: string[], status: ReadingStatus) => async (src: ImportSource) => {
    status.name = src.name;
    status.set({ step: 'parse' });
    // The status line goes before the preview opens (or the import fails).
    const first = await parseImport(src, 'auto', depsFor(status)).finally(() => status.done());
    first.notes.unshift(...extra);
    const r = await showImportPreview(src.name, first, async (mode) => {
      const again = await parseImport(src, mode, depsFor());
      again.notes.unshift(...extra);
      return again;
    });
    if (!r) return null;
    const base = projectNameFromFile(src.name.replace(/\.(fdx|fountain|spmd|md|markdown|docx|dotx|pdf)$/i, ''));
    return { project: importedProject(r.result, r.pick), name: sanitizeName(r.result.meta.title || base), note: null };
  };

  return {
    /** Soubor → Importovat scénář… (Ctrl+Shift+O) – during an import only says so, no second dialog (#521). */
    async pick() {
      if (isTauri()) {
        return gate.pick(
          async () => {
            const { open } = await import('@tauri-apps/plugin-dialog');
            const path = await open({ multiple: false, directory: false, filters: [{ name: 'Scénáře (Final Draft, Fountain, text, Markdown, Word, PDF)', extensions: IMPORT_EXTENSIONS }] });
            return path && typeof path === 'string' ? path : null;
          },
          (path) => this.fromPath(path),
        );
      }
      return gate.pick(() => chooseFile(IMPORT_EXTENSIONS.map((e) => `.${e}`).join(',')), (f) => this.fromFile(f));
    },
    /** A file on this device (desktop). */
    fromPath(path: string) {
      return once(path.split(/[\\/]/).pop() ?? path, (status) =>
        h.opener.openImport(
          () =>
            h.opener.readImportPath(path, undefined, (name) => {
              status.name = name;
              status.set({ step: 'file' });
            }),
          preview([], status),
        ),
      );
    },
    /** A File (browser picker, a drop). `count`: how many files were dropped (only the first is imported). */
    fromFile(f: File, count = 1) {
      if (/\.(json|cau)$/i.test(f.name)) {
        // A project, not a script: a drop gives no path, so on the desktop it would open unbound to its file.
        if (isTauri()) return void h.notify('Projekt otevřete přes Soubor → Otevřít… – přetažením se importují scénáře (Final Draft, Fountain, text, Markdown, Word, PDF).');
        return void h.openProjectFile(f);
      }
      const extra = count > 1 ? [`Přetáhli jste ${count} ${count < 5 ? 'soubory' : 'souborů'} – importuje se jen „${f.name}“.`] : [];
      return once(f.name, (status) => h.opener.openImport(() => fromFile(f, status), preview(extra, status)));
    },
    chooseFile,
  };
}
