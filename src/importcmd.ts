/**
 * Soubor → Importovat scénář… (Ctrl/⌘+Shift+O), a file dropped on the window, and Otevřít… with a PDF,
 * Word or Markdown file (#301): the file read (desktop: by its path, access confirmed – #115; browser and
 * drops: the File), parsed (`scriptimport.ts`), previewed (`importpreview.ts`) and opened as a new project
 * (`ProjectOpener.openImport`). pdf.js is loaded only here, only when a PDF is imported.
 */
import { isTauri } from './fileio';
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

const deps: ImportDeps = {
  // Lazy: pdf.js (≈ 1.5 MB with its worker) only when a PDF is imported.
  pdfPages: async (bytes) => (await import('./pdfload')).pdfPages(bytes),
};

const largest = Math.max(...Object.values(IMPORT_MAX_BYTES));

/** The file's bytes, refused above the largest import limit before it is read. */
async function fromFile(f: File): Promise<ImportSource> {
  if (f.size > largest) throw new ImportError(`Soubor je na import příliš velký (víc než ${Math.round(largest / (1024 * 1024))} MB).`);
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
  /** One import at a time (a PDF can take a while to read; a second drop or Ctrl+Shift+O waits for nothing). */
  let busy = false;
  const once = async (run: () => Promise<void>) => {
    if (busy) return void h.notify('Import scénáře už probíhá – počkejte, až se dokončí.');
    busy = true;
    try {
      await run();
    } finally {
      busy = false;
    }
  };
  const preview = (extra: string[]) => async (src: ImportSource) => {
    const first = await parseImport(src, 'auto', deps);
    first.notes.unshift(...extra);
    const r = await showImportPreview(src.name, first, async (mode) => {
      const again = await parseImport(src, mode, deps);
      again.notes.unshift(...extra);
      return again;
    });
    if (!r) return null;
    const base = projectNameFromFile(src.name.replace(/\.(fdx|fountain|spmd|md|markdown|docx|dotx|pdf)$/i, ''));
    return { project: importedProject(r.result, r.pick), name: sanitizeName(r.result.meta.title || base), note: null };
  };

  return {
    /** Soubor → Importovat scénář… */
    async pick() {
      if (isTauri()) {
        const { open } = await import('@tauri-apps/plugin-dialog');
        const path = await open({ multiple: false, directory: false, filters: [{ name: 'Scénáře (Final Draft, Fountain, text, Markdown, Word, PDF)', extensions: IMPORT_EXTENSIONS }] });
        if (!path || typeof path !== 'string') return;
        return this.fromPath(path);
      }
      const f = await chooseFile(IMPORT_EXTENSIONS.map((e) => `.${e}`).join(','));
      if (f) return this.fromFile(f);
    },
    /** A file on this device (desktop). */
    fromPath(path: string) {
      return once(() => h.opener.openImport(() => h.opener.readImportPath(path), preview([])));
    },
    /** A File (browser picker, a drop). `count`: how many files were dropped (only the first is imported). */
    fromFile(f: File, count = 1) {
      if (/\.(json|cau)$/i.test(f.name)) {
        // A project, not a script: a drop gives no path, so on the desktop it would open unbound to its file.
        if (isTauri()) return void h.notify('Projekt otevřete přes Soubor → Otevřít… – přetažením se importují scénáře (Final Draft, Fountain, text, Markdown, Word, PDF).');
        return void h.openProjectFile(f);
      }
      const extra = count > 1 ? [`Přetáhli jste ${count} ${count < 5 ? 'soubory' : 'souborů'} – importuje se jen „${f.name}“.`] : [];
      return once(() => h.opener.openImport(() => fromFile(f), preview(extra)));
    },
    chooseFile,
  };
}
