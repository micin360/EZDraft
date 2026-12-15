/**
 * Access to project files outside the folders the app may always use (Documents, Desktop, Downloads –
 * src-tauri/capabilities/default.json, #115). Elsewhere (another disk, a network or synced folder) the
 * user confirms access once per run by picking the file or folder in a dialog; the permission lives
 * only in this process (never stored). No DOM here: the dialogs are the host's.
 */

/** Rust's `OUTSIDE_SCOPE` (src-tauri/src/localfile.rs – a Rust test keeps them equal). */
export const OUTSIDE_SCOPE = 'mimo povolené složky';

/** Shown as the save error while access is missing. */
export const FORBIDDEN_MSG = 'k souboru projektu chybí potvrzený přístup – uložte znovu (Ctrl+S) a přístup potvrďte, nebo použijte Uložit jako…';
/** The same where access can't be confirmed (iPadOS, Android: no gate). */
export const FORBIDDEN_NO_GATE_MSG = 'aplikace nemá k souboru projektu přístup – uložte projekt přes Uložit jako…';

/** Control, invisible and direction characters (file names to download, paths in dialogs – src/fileio.ts too). */
export const INVISIBLE_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u115f\u1160\u17b4\u17b5\u180e\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2064\u2066-\u2069\u3164\ufeff\uffa0\ufff9-\ufffb\u{e0000}-\u{e007f}]/gu;

/**
 * A path as shown in a dialog's text: without control, invisible and direction characters, which could
 * make it read as something else (the path itself is used unchanged).
 */
export function shownPath(p: string): string {
  return p.replace(INVISIBLE_CHARS, '');
}

/** Access to a local project file is missing (outside the permitted folders, not confirmed in this run). */
export class FileForbidden extends Error {
  constructor(readonly path: string) {
    super(FORBIDDEN_MSG);
    this.name = 'FileForbidden';
  }
}

/**
 * Whether a failure means only that access is missing: FileForbidden, the app's command marked
 * `scope`, or the fs plugin's refusal (a plain string: "forbidden path: …" in release and debug builds).
 * Never another refusal (a link, not a file …) – a dialog would not help there.
 */
export function isForbidden(e: unknown): boolean {
  if (e instanceof FileForbidden) return true;
  if (e && typeof e === 'object' && 'kind' in e) {
    const o = e as { kind?: unknown; scope?: unknown };
    return (o.kind === 'forbidden' || o.kind === 'copyfailed') && o.scope === true;
  }
  const s = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
  return s.startsWith('forbidden path: ');
}

export type FileAccess = { kind: 'same' } | { kind: 'other'; path: string } | { kind: 'cancel' };

export interface AccessIO {
  /** Whether the path can be reached now (a missing file counts as reachable: access isn't the problem). */
  can(path: string): Promise<boolean>;
  /** Explains why access is asked for; false = cancelled. */
  explain(text: string, pickLabel: string): Promise<boolean>;
  /** The open dialog (a file, or a folder – recursively); null = cancelled. */
  pick(o: { defaultPath: string; directory: boolean }): Promise<string | null>;
}

const keyOf = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
const nameOf = (p: string) => shownPath(p.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || p);

/**
 * One dialog at a time; a path reachable again (confirmed by another request meanwhile) is never asked
 * for. A path the user declined in this run is not asked for again by automatic requests (saving),
 * only by the user's own actions. Whether the user picked "the same" file is decided only by the
 * original path being reachable afterwards – never by comparing the text of the paths.
 */
export class AccessGate {
  private queue: Promise<unknown> = Promise.resolve();
  private declined = new Set<string>();

  constructor(private readonly io: AccessIO) {}

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  /** A project file: `same` = reachable now; `other` = the user picked another file (never bound to the original path). */
  file(path: string, o: { auto: boolean }): Promise<FileAccess> {
    return this.serial(async () => {
      if (await this.io.can(path)) return { kind: 'same' } as const;
      const key = keyOf(path);
      if (o.auto && this.declined.has(key)) return { kind: 'cancel' } as const;
      const ok = await this.io.explain(
        `Soubor „${nameOf(path)}“ je mimo složky Dokumenty, Plocha a Stažené soubory. Aby ho aplikace mohla otevřít a ukládat, potvrďte k němu po spuštění jednou přístup: v dalším okně ho vyberte.\n\n${shownPath(path)}`,
        'Vybrat soubor…',
      );
      const picked = ok ? await this.io.pick({ defaultPath: path, directory: false }) : null;
      if (ok && (await this.io.can(path))) {
        this.declined.delete(key);
        return { kind: 'same' } as const;
      }
      this.declined.add(key);
      return picked ? ({ kind: 'other', path: picked } as const) : ({ kind: 'cancel' } as const);
    });
  }

  /** A folder (renaming a project, a network folder): true = reachable now (the folder or one above it picked). */
  folder(dir: string, o: { auto: boolean; why: string }): Promise<boolean> {
    return this.serial(async () => {
      if (await this.io.can(dir)) return true;
      const key = keyOf(dir);
      if (o.auto && this.declined.has(key)) return false;
      const ok = await this.io.explain(
        `Složka „${nameOf(dir)}“ je mimo Dokumenty, Plochu a Stažené soubory. Aby ${o.why}, potvrďte k ní po spuštění jednou přístup: v dalším okně ji vyberte.\n\n${shownPath(dir)}`,
        'Vybrat složku…',
      );
      if (ok) await this.io.pick({ defaultPath: dir, directory: true });
      if (ok && (await this.io.can(dir))) {
        this.declined.delete(key);
        return true;
      }
      this.declined.add(key);
      return false;
    });
  }
}
