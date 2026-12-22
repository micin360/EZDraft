/**
 * One running instance of the desktop app, any number of windows (D-161, issue #334).
 *
 * A second start of the app opens a further window of the running one (src-tauri/src/windows.rs): with the
 * Hub, or with the file it was started with; so does Nové okno (Ctrl+Shift+N). Each window is a page of its
 * own – as a browser tab: its own project, autosave and backup (D-073); the locks between windows (D-070 to
 * D-075) work between them as between tabs. A file given on the command line is opened as from Otevřít…
 * (access confirmed outside the permitted folders – D-097, its size, its content checked first; the open
 * project saved before it is left – D-135); PDF, Word and Markdown are imported with the preview (#301).
 *
 * No DOM here – testable in Node; main.ts wires it.
 */

/** What this window was opened for (`take_launch`). */
export interface Launch {
  /** A file to open (absolute path), or none. */
  readonly file: string | null;
  /** A further window: it never restores another window's project (only its own after a reload). */
  readonly fresh: boolean;
}

/** The first window of a start without a file (the browser, iPadOS, an older app): as before. */
export const PLAIN_LAUNCH: Launch = { file: null, fresh: false };

/** The command's answer as a launch; anything unexpected = as before (never a failed start). */
export function parseLaunch(v: unknown): Launch {
  if (!v || typeof v !== 'object') return PLAIN_LAUNCH;
  const o = v as { file?: unknown; fresh?: unknown };
  const file = typeof o.file === 'string' && o.file.length > 0 ? o.file : null;
  return { file, fresh: o.fresh === true };
}

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(cmd, args);
}

/** Asked once when the page starts; outside the desktop app (or when the command fails) the plain launch. */
export async function takeLaunch(desktop: boolean, invoke: Invoke = tauriInvoke): Promise<Launch> {
  if (!desktop) return PLAIN_LAUNCH;
  try {
    return parseLaunch(await invoke<unknown>('take_launch'));
  } catch {
    return PLAIN_LAUNCH;
  }
}

/** Nové okno: a further window with the Hub. Throws what failed (the caller tells it). */
export async function openNewWindow(invoke: Invoke = tauriInvoke): Promise<void> {
  await invoke<void>('new_window');
}

/** What the start of a window does, in this order. */
export interface StartPlan {
  /** Restore a project from a backup: the first window – the last project (D-073); a further one – only its own after a reload. */
  readonly restore: { readonly abandoned: boolean };
  /** Then this file (opened or imported), or none. */
  readonly open: { readonly path: string; readonly how: 'open' | 'import' } | null;
}

/**
 * The start of a window. The file comes after the restore: a backup with unsaved work is never let go for
 * it (the open project is saved before the file is opened, or the user is asked – as Otevřít…).
 */
export function startPlan(l: Launch, importOnly: RegExp): StartPlan {
  return {
    restore: { abandoned: !l.fresh },
    open: l.file ? { path: l.file, how: importOnly.test(l.file) ? 'import' : 'open' } : null,
  };
}
