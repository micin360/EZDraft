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
import { ID_RE, LEGACY_ID } from './local/backup';

/** What this window was opened for (`take_launch`). */
export interface Launch {
  /** A file to open (absolute path), or none. */
  readonly file: string | null;
  /** A window of the last run to restore (#369): the id of its backup (D-073), or none. */
  readonly backup: string | null;
  /** A further window: it never restores another window's project (only its own after a reload). */
  readonly fresh: boolean;
  /** This run of the app (one process – #532: a writing sprint of an earlier run was left by a crash); none = not known. */
  readonly run?: string;
}

/** A run of the desktop app as its native part names it (`take_launch`, src-tauri/src/windows.rs `run_id`). */
export const RUN_RE = /^[0-9a-f-]{1,64}$/;

/** The first window of a start without a file (the browser, iPadOS, an older app): as before. */
export const PLAIN_LAUNCH: Launch = { file: null, backup: null, fresh: false };


/** The command's answer as a launch; anything unexpected = as before (never a failed start). */
export function parseLaunch(v: unknown): Launch {
  if (!v || typeof v !== 'object') return PLAIN_LAUNCH;
  const o = v as { file?: unknown; backup?: unknown; fresh?: unknown; run?: unknown };
  const file = typeof o.file === 'string' && o.file.length > 0 ? o.file : null;
  // Never both: a file wins (the app never sends both).
  const backup = !file && typeof o.backup === 'string' && ID_RE.test(o.backup) && o.backup !== LEGACY_ID ? o.backup : null;
  return { file, backup, fresh: o.fresh === true, ...(typeof o.run === 'string' && RUN_RE.test(o.run) ? { run: o.run } : {}) };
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

/** The chosen theme for the desktop app: the colour of its windows, also at the next start (D-214, src-tauri/src/reveal.rs). */
export async function tellTheme(desktop: boolean, theme: string, invoke: Invoke = tauriInvoke): Promise<void> {
  if (!desktop) return;
  try {
    await invoke<void>('theme_set', { theme });
  } catch {
    /* an older app: the system's colour */
  }
}

/** Nové okno: a further window with the Hub – or with `file` (absolute). Throws what failed (the caller tells it). */
export async function openNewWindow(invoke: Invoke = tauriInvoke, file: string | null = null): Promise<void> {
  await invoke<void>('new_window', { file });
}

/** At most this many windows of the last run are restored, the first one included (#369 – the rest wait in the Hub). */
export const RESTORE_WINDOWS = 4;

/**
 * How many other windows of the last run may open (#369): RESTORE_WINDOWS with the first one – and with the window
 * for the file the app was started with, when that opens in a new one.
 */
export function reopenRoom(fileWindow: boolean): number {
  return RESTORE_WINDOWS - 1 - (fileWindow ? 1 : 0);
}

/**
 * The other windows of the last run (#369): a new window for each backup, best first, at most `room` (the rest
 * wait in the Hub). One that fails to open stays in the Hub; the next ones are still tried. How many were opened.
 */
export async function reopenWindows(backups: readonly string[], invoke: Invoke = tauriInvoke, room = reopenRoom(false)): Promise<number> {
  let opened = 0;
  for (const backup of backups.slice(0, Math.max(0, room))) {
    try {
      await invoke<void>('new_window', { file: null, backup });
      opened++;
    } catch {
      /* stays in the Hub */
    }
  }
  return opened;
}

/**
 * Called when the window gets the focus (and as its page starts): notes the time it came in front (#629) – once it is
 * on the screen, and not when it only passed by (shown behind another; the next one while the windows are being closed).
 */
export function frontWatcher(o: { held(f: () => void): boolean; hasFocus(): boolean; note(at: number): void; after?: number }): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const came = () => {
    if (o.held(came)) return;
    clearTimeout(timer);
    const at = Date.now();
    timer = setTimeout(() => {
      if (o.hasFocus()) o.note(at);
    }, o.after ?? 500);
  };
  return came;
}

/** What the start of a window does, in this order. */
export interface StartPlan {
  /**
   * Restore a project from a backup: the first window – the last project (D-073), or the best of the windows open
   * at the end of the last run (#369); a further one – only its own after a reload; a window of the last run – `only` its backup.
   */
  readonly restore: { readonly abandoned: boolean; readonly only?: string };
  /** Then this file (opened or imported), or none. */
  readonly open: { readonly path: string; readonly how: 'open' | 'import' } | null;
}

/** What the start does once the restore is over. */
export interface AfterRestore {
  /** Show the Hub (the start page). */
  readonly hub: boolean;
  /** The file the window was started with, or none. */
  readonly open: StartPlan['open'];
  /**
   * Open it in a new window instead of this one: the restored project has unsaved work or something to tell
   * about its backup (D-073, D-098), or the user opened another project during the start – it stays, never
   * left for the file (no question about a project not seen yet).
   */
  readonly newWindow: boolean;
}

export function afterRestore(plan: StartPlan, s: { restored: boolean | 'stale'; showingSample: boolean; collab: boolean; keep: boolean; /** The file is the restored project itself, under the name it had (#822). */ here?: boolean }): AfterRestore {
  if (s.here) return { hub: false, open: null, newWindow: false };
  const userOpened = s.restored === 'stale' && !s.showingSample;
  return {
    hub: !userOpened && !s.collab,
    open: plan.open,
    newWindow: !!plan.open && (userOpened || (s.restored === true && s.keep)),
  };
}

/** What the page does once the start is decided (D-214). */
export interface StartEnd {
  /** The Projects page, the open project, or nothing (the user is elsewhere already). */
  readonly show: 'hub' | 'project' | 'nothing';
  /** The Projects page takes the focus – not when it was shown already (the limit of the start). */
  readonly focus: boolean;
  readonly newWindow: boolean;
  /** Uncovered now; false = after the project file opened here (the Projects page doesn't flash before it). */
  readonly uncover: boolean;
}

/** `late`: the Projects page was shown by the limit of the start; left since = the user stays where they went. */
export function endOfStart(next: AfterRestore, s: { restored: boolean | 'stale'; showingSample: boolean; late: boolean; hubVisible: boolean }): StartEnd {
  const wentOn = s.late && !s.hubVisible;
  const stays = wentOn || (s.restored === 'stale' && !s.showingSample);
  const newWindow = next.newWindow || (!!next.open && wentOn);
  return {
    show: stays ? 'nothing' : next.hub ? 'hub' : 'project',
    focus: !s.late,
    newWindow,
    // An import has its preview over the Projects page.
    uncover: next.open?.how !== 'open' || newWindow,
  };
}

/**
 * The start of a window. The file comes after the restore: a backup with unsaved work is never let go for
 * it (the open project is saved before the file is opened, or the user is asked – as Otevřít…).
 */
export function startPlan(l: Launch, importOnly: RegExp): StartPlan {
  return {
    // A window of the last run (#369): exactly its backup.
    restore: l.backup ? { abandoned: false, only: l.backup } : { abandoned: !l.fresh },
    open: l.file ? { path: l.file, how: importOnly.test(l.file) ? 'import' : 'open' } : null,
  };
}
