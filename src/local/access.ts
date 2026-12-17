/**
 * Access to project files outside the folders the app may always use (Documents, Desktop, Downloads –
 * src-tauri/capabilities/default.json, #115). Elsewhere (another disk, a network or synced folder) the
 * user confirms access once per run by picking the file or folder in a dialog; the permission lives
 * only in this process (never stored). No DOM here: the dialogs are the host's.
 */

import { dialogText, stripHidden } from '../shorttext';

/** Rust's `OUTSIDE_SCOPE` (src-tauri/src/localfile.rs – a Rust test keeps them equal). */
export const OUTSIDE_SCOPE = 'mimo povolené složky';

/** Shown as the save error while access is missing. */
export const FORBIDDEN_MSG = 'k souboru projektu chybí potvrzený přístup – uložte znovu (Ctrl+S) a přístup potvrďte, nebo použijte Uložit jako…';
/** The same where access can't be confirmed (iPadOS, Android: no gate). */
export const FORBIDDEN_NO_GATE_MSG = 'aplikace nemá k souboru projektu přístup – uložte projekt přes Uložit jako…';

/**
 * A path as shown in a dialog's text: without control, invisible and direction characters, which could
 * make it read as something else (the path itself is used unchanged). The same set as every text of the
 * app (src/shorttext.ts, D-120).
 */
export function shownPath(p: string): string {
  return stripHidden(p);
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

/** Why a picked folder is too wide to grant without a warning (#123); null = not wide. */
export type WideKind = 'root' | 'home' | 'abovehome' | 'appdata';

/** Where the user's home and the apps' data live (any of them may be unknown). */
export interface WideRefs {
  home: string | null;
  /** The app's data folders (roaming and local) – a folder holding one holds other apps' data too. */
  appData: string[];
}

/** A path compared case-insensitively, `/`-separated, without a trailing separator or a `\\?\` prefix. */
const cmpKey = (p: string) =>
  p
    .replace(/\\/g, '/')
    .replace(/^\/\/\?\/(unc\/)?/i, (_m, unc: string | undefined) => (unc ? '//' : ''))
    .replace(/\/+$/, '')
    .toLowerCase();

const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(`${outer}/`);

/**
 * Whether a picked folder would open much more than the project (#123): a disk's root (`C:\`, a mapped
 * `Z:\`, `/`, a macOS volume), the home folder or one holding it (`C:\Users`), or one holding the app's data (AppData –
 * on Windows it has no leading dot, so the hidden-folder rule doesn't protect it). A network share's own
 * folder (`\\server\share`) is not a root: picking it is the usual way to a network project.
 */
export function wideFolder(path: string, refs: WideRefs): WideKind | null {
  const k = cmpKey(path);
  if (k === '' || /^[a-z]:$/.test(k) || /^\/volumes\/[^/]+$/.test(k)) return 'root';
  if (refs.home) {
    const h = cmpKey(refs.home);
    if (h && k === h) return 'home';
    if (h && holds(k, h)) return 'abovehome';
  }
  for (const d of refs.appData) {
    const a = cmpKey(d);
    if (a && holds(k, a)) return 'appdata';
  }
  return null;
}

const WIDE_WHAT: Record<WideKind, string> = {
  root: 'celý disk',
  home: 'vaše domovská složka',
  abovehome: 'složka, ve které je vaše domovská složka',
  appdata: 'složka s daty aplikací',
};

export const NARROWER_LABEL = 'Vybrat užší složku…';
export const ALLOW_WIDE_LABEL = 'Přesto povolit';

/** The warning before a wide folder is granted (#123, D-126). */
export function wideWarning(path: string, kind: WideKind): string {
  return `Vybraná složka „${nameOf(path)}“ je ${WIDE_WHAT[kind]}. Přístup k ní by aplikaci do zavření zpřístupnil všechny soubory v ní, včetně nastavení a dat jiných programů. Vyberte raději jen složku, ve které je projekt.\n\n${shownPath(path)}`;
}

/** `granted` = a platform whose own dialog grants the folder (iPadOS, Android): nothing to check there. */
export interface PickedFolder {
  path: string;
  real: string | null;
  granted?: boolean;
}

export interface FolderPickIO {
  /** The folder dialog – nothing granted yet; `real` = the path with links followed (null = unknown). */
  pick(o: { defaultPath?: string; title: string }): Promise<PickedFolder | null>;
  /** Grants exactly the folder just picked (recursively, for this run). */
  grant(path: string): Promise<void>;
  refs(): Promise<WideRefs>;
  /** The warning; only the answer `allow` grants (closing it never does). */
  warn(text: string): Promise<'narrower' | 'allow' | 'cancel'>;
}

/**
 * A folder picked and granted (#123): a wide one only after the warning and the user's explicit
 * "allow anyway"; "pick a narrower one" opens the dialog again inside it. null = cancelled (nothing granted).
 */
export async function pickFolderChecked(io: FolderPickIO, o: { defaultPath?: string; title: string }): Promise<string | null> {
  let defaultPath = o.defaultPath;
  let refs: WideRefs | null = null;
  for (;;) {
    const picked = await io.pick({ defaultPath, title: o.title });
    if (!picked) return null;
    if (picked.granted) return picked.path;
    refs ??= await io.refs();
    const kind = wideFolder(picked.path, refs) ?? (picked.real ? wideFolder(picked.real, refs) : null);
    if (kind) {
      const answer = await io.warn(wideWarning(picked.path, kind));
      if (answer === 'narrower') {
        defaultPath = picked.path;
        continue;
      }
      if (answer !== 'allow') return null;
    }
    await io.grant(picked.path);
    return picked.path;
  }
}

/** The desktop app's folder dialog (src-tauri/src/lib.rs `pick_folder` / `grant_folder`). */
export const tauriFolderIO: FolderPickIO = {
  pick: async ({ defaultPath, title }) => {
    const { invoke } = await import('@tauri-apps/api/core');
    const r = await invoke<PickedFolder | { unsupported: true } | null>('pick_folder', { defaultPath: defaultPath ?? null, title });
    if (!r || !('unsupported' in r)) return r;
    // iPadOS, Android: the plugin's own dialog (its folder access is the system's, not a desktop scope).
    const { open } = await import('@tauri-apps/plugin-dialog');
    const path = await open({ directory: true, recursive: true, defaultPath, title });
    return typeof path === 'string' ? { path, real: null, granted: true } : null;
  },
  grant: async (path) => {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('grant_folder', { path });
  },
  refs: async () => {
    const p = await import('@tauri-apps/api/path');
    const known = (f: () => Promise<string>) => f().then((v) => v, () => null);
    const [home, data, local] = await Promise.all([known(p.homeDir), known(p.appDataDir), known(p.appLocalDataDir)]);
    return { home, appData: [data, local].filter((d): d is string => !!d) };
  },
  warn: async (text) => {
    const { message } = await import('@tauri-apps/plugin-dialog');
    const r = await message(dialogText(text), { title: 'AIDraft', kind: 'warning', buttons: { yes: NARROWER_LABEL, no: ALLOW_WIDE_LABEL, cancel: 'Zrušit' } });
    return r === NARROWER_LABEL || r === 'Yes' ? 'narrower' : r === ALLOW_WIDE_LABEL ? 'allow' : 'cancel';
  },
};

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
