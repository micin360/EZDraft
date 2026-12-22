/**
 * Project libraries (D-164, issue #368): folders with projects the user added in Nastavení, outside
 * Documents, Desktop and Downloads. Their files open and save without the once-per-run confirmation of
 * D-097 and the Hub lists their projects. The app keeps the list (src-tauri/src/libraries.rs); a folder is
 * added only through the system folder dialog – with the warning before a disk, the home or the apps' data
 * (D-126) – and can be removed again.
 *
 * No DOM here – testable in Node (libraryview.ts is the Nastavení section).
 */
import { pickFolderChecked, type FolderPickIO } from './local/access';

export interface Library {
  readonly path: string;
  /** The folder is there now (an unplugged disk is not). */
  readonly available: boolean;
}

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** The command's answer; anything unexpected = none (never a broken list). */
export function parseLibraries(v: unknown): Library[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((o: unknown) => {
    const l = o as { path?: unknown; available?: unknown } | null;
    return l && typeof l.path === 'string' && l.path ? [{ path: l.path, available: l.available === true }] : [];
  });
}

export async function listLibraries(invoke: Invoke = tauriInvoke): Promise<Library[]> {
  return parseLibraries(await invoke<unknown>('library_list'));
}

export async function removeLibrary(path: string, invoke: Invoke = tauriInvoke): Promise<Library[]> {
  return parseLibraries(await invoke<unknown>('library_remove', { path }));
}

/**
 * „Přidat složku…“: the folder dialog (from `start`, e.g. a network folder to keep), the warning before a
 * wide folder, then the folder picked is added (never another one). Null = cancelled (nothing added); throws
 * what failed. The folder dialog's own io, its grant replaced by adding the library.
 */
export async function addLibrary(io: FolderPickIO, o: { start?: string } = {}, invoke: Invoke = tauriInvoke): Promise<Library[] | null> {
  let list: Library[] | null = null;
  const lib: FolderPickIO = {
    ...io,
    grant: async (path) => {
      if (path === null) return io.grant(null);
      list = parseLibraries(await invoke<unknown>('library_add', { path }));
    },
  };
  const picked = await pickFolderChecked(lib, { defaultPath: o.start, title: 'Vyberte složku knihovny projektů' });
  return picked ? list : null;
}

/** What removing says: the list changes at once, the access of this run ends when the app closes. */
export function removedNote(path: string): string {
  return `Knihovna „${nameOf(path)}“ je odebraná. Přístup k jejím souborům aplikace ztratí po zavření (do té doby otevřené projekty se ukládají dál).`;
}

/** A folder's last name (the whole path when it has none). */
export function nameOf(path: string): string {
  return path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;
}
