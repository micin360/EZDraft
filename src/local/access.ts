/**
 * Access to project files outside the folders the app may always use (Documents, Desktop, Downloads –
 * src-tauri/capabilities/default.json, #115). Elsewhere (another disk, a network or synced folder) the
 * user confirms access once per run by picking the file or folder in a dialog; the permission lives
 * only in this process (never stored). No DOM here: the dialogs are the host's.
 */

import { damagedFileText, webErrText } from '../neterror';
import { dialogText, stripHidden } from '../shorttext';

/** Rust's `OUTSIDE_SCOPE` (src-tauri/src/localfile.rs – a Rust test keeps them equal). */
export const OUTSIDE_SCOPE = 'mimo povolené složky';

/**
 * The type filter of a dialog confirming access to any file (#485): named in Czech – without a filter the
 * Windows dialog shows its own English „All Files (*.*)“ (the extension `*` becomes `*.*` there).
 */
export const ALL_FILES = { name: 'Všechny soubory', extensions: ['*'] };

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

/** `fsErrorText` of a file or folder that isn't there (os errors 2 and 3). */
export const FS_MISSING = 'soubor nebo složka neexistuje';

/**
 * A raw failure of the file system – the fs plugin's English „failed to open file at path: … with error: …
 * (os error 2)“ or a bare Rust io error „… (os error 5)“ – as a short Czech reason (#485); null = not one.
 * The raw text (a path, the system's words) is never shown to the user.
 */
export function fsErrorText(e: unknown): string | null {
  const s = typeof e === 'string' ? e : e instanceof Error ? e.message : '';
  const code = /\(os error (\d+)\)\s*$/.exec(s);
  if (!code && !/^failed to [a-z ]+ with error: /.test(s) && !/^failed to [a-z ]+ (at|from) path: /.test(s)) return null;
  // Windows codes (the desktop app today); on macOS / Linux the same numbers can mean other failures.
  switch (Number(code?.[1])) {
    case 2:
    case 3:
      return FS_MISSING;
    case 5:
      return 'přístup k souboru byl odepřen';
    case 32:
    case 33:
      return 'soubor právě používá jiný program';
    case 39:
    case 112:
      return 'na disku není dost místa';
    default:
      return 'chyba při práci se souborem';
  }
}

/** The text of a failure for the user: a raw file system error (`fsErrorText`), no connection (`webErrText`) or a damaged file (`damagedFileText`) in Czech, otherwise its message. */
export function errText(e: unknown): string {
  const fs = fsErrorText(e);
  if (fs !== null) {
    // The raw text only for the developer console (never on the screen).
    console.warn('file system error:', e);
    return fs;
  }
  return webErrText(e) ?? damagedFileText(e) ?? (e instanceof Error ? e.message : String(e));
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

/** Why a picked folder is too wide to grant without a warning (#123, D-126); null = not wide. */
export type WideKind = 'root' | 'home' | 'abovehome' | 'appdata';

/** Where the user's home and the app's data live (any of them may be unknown). */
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
 * A whole disk: a drive's root (`C:\`, a mapped `Z:\`), `/`, `/Volumes` or a macOS volume, a disk's
 * administrative share (`\\server\C$`, `\\server\ADMIN$`) or a WSL system (`\\wsl.localhost\Ubuntu`,
 * `\\wsl$\Ubuntu`) – and the folders above those.
 */
function isRoot(k: string): boolean {
  return (
    k === '' ||
    /^[a-z]:$/.test(k) ||
    /^\/volumes(\/[^/]+)?$/.test(k) ||
    /^\/\/[^/]+(\/([a-z]|admin)\$)?$/.test(k) ||
    /^\/\/(wsl\.localhost|wsl\$)(\/[^/]+)?$/.test(k)
  );
}

/**
 * Whether a picked folder would open much more than the project (#123, D-126): a whole disk (isRoot),
 * the home folder or one holding it (`C:\Users`), one holding the app's data, or any folder in the
 * apps' data (`AppData` on Windows – it has no leading dot, so the hidden-folder rule doesn't protect
 * it; `~/Library` on macOS, but not its synced folders). A network share's own folder (`\\server\share`) is not a root: picking it
 * is the usual way to a network project.
 */
export function wideFolder(path: string, refs: WideRefs): WideKind | null {
  const k = cmpKey(path);
  if (isRoot(k)) return 'root';
  const h = refs.home ? cmpKey(refs.home) : '';
  if (h && k === h) return 'home';
  if (h && holds(k, h)) return 'abovehome';
  for (const d of refs.appData) {
    const a = cmpKey(d);
    if (a && holds(k, a)) return 'appdata';
  }
  // Inside the apps' data: AppData where the home is a Windows path, ~/Library elsewhere – except the
  // synced folders macOS keeps there (iCloud Drive, Google Drive, OneDrive, Dropbox …): projects live in them.
  if (h && /^([a-z]:|\/\/)/.test(h) && holds(`${h}/appdata`, k)) return 'appdata';
  if (h && !/^([a-z]:|\/\/)/.test(h) && holds(`${h}/library`, k) && !holds(`${h}/library/mobile documents`, k) && !holds(`${h}/library/cloudstorage`, k)) return 'appdata';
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
export const CANCEL_WIDE_LABEL = 'Zrušit';
/** Where the platform has no folder dialog (iPadOS, Android – the plugin's dialog fails there). */
export const noFolderPicker = (cloud: boolean) => `Na tomto zařízení zatím nejde vybrat složku.${cloud ? ' Projekt můžete uložit na Google Disk (Uložit jako → Google Disk).' : ''}`;

/** The warning before a wide folder is granted (#123, D-126). */
export function wideWarning(path: string, kind: WideKind, lasting = false): string {
  // A project library (D-164) is granted at every start until removed – said so, never "until closed".
  const how = lasting ? 'natrvalo (při každém spuštění, dokud ji v Nastavení neodeberete)' : 'do zavření';
  return `Vybraná složka „${nameOf(path)}“ je ${WIDE_WHAT[kind]}. Přístup k ní by aplikaci ${how} zpřístupnil všechny soubory v ní, včetně nastavení a dat jiných programů. Vyberte raději jen složku, ve které je projekt.\n\n${shownPath(path)}`;
}

/** The warning's answer: only the "allow anyway" button allows; anything else (closed, Esc, unknown) never does. */
export function wideAnswer(r: unknown): 'narrower' | 'allow' | 'cancel' {
  return r === NARROWER_LABEL || r === 'Yes' ? 'narrower' : r === ALLOW_WIDE_LABEL ? 'allow' : 'cancel';
}

export interface PickedFolder {
  path: string;
  /** The path with links and junctions followed (null = unknown). */
  real: string | null;
  /** The home and app data folders with links followed (a home moved by a junction). */
  realRefs?: WideRefs | null;
}

export interface FolderPickIO {
  /** The folder dialog – nothing granted yet. `unsupported` = no folder dialog on this platform. */
  pick(o: { defaultPath?: string; title: string }): Promise<PickedFolder | null | 'unsupported'>;
  /** Grants exactly the folder just picked (recursively, for this run); null = forget it, grant nothing. */
  grant(path: string | null): Promise<void>;
  refs(): Promise<WideRefs>;
  /** The warning; only the answer `allow` grants (closing it never does). */
  warn(text: string): Promise<'narrower' | 'allow' | 'cancel'>;
  /** Tells that folders can't be picked here. */
  unsupported(): Promise<void>;
}

/** The widest reason among the picked path and its real path, against the refs as given and with links followed. */
function wideOf(picked: PickedFolder, refs: WideRefs): WideKind | null {
  const all = picked.realRefs ? [refs, picked.realRefs] : [refs];
  for (const p of picked.real ? [picked.path, picked.real] : [picked.path]) {
    for (const r of all) {
      const kind = wideFolder(p, r);
      if (kind) return kind;
    }
  }
  return null;
}

/**
 * A folder picked and granted (#123, D-126): a wide one only after the warning and the user's explicit
 * "allow anyway"; "pick a narrower one" opens the dialog again inside it. null = cancelled (nothing granted).
 * `chosen`: true once the user confirmed a folder in the dialog, false when the dialog opens again (#822).
 */
export async function pickFolderChecked(io: FolderPickIO, o: { defaultPath?: string; title: string; lasting?: boolean; chosen?: (on: boolean) => void }): Promise<string | null> {
  let defaultPath = o.defaultPath;
  let refs: WideRefs | null = null;
  for (;;) {
    const picked = await io.pick({ defaultPath, title: o.title });
    if (picked === 'unsupported') {
      await io.unsupported();
      return null;
    }
    if (!picked) return null;
    o.chosen?.(true);
    refs ??= await io.refs();
    const kind = wideOf(picked, refs);
    if (kind) {
      const answer = await io.warn(wideWarning(picked.path, kind, o.lasting));
      if (answer === 'narrower') {
        defaultPath = picked.path;
        o.chosen?.(false);
        continue;
      }
      if (answer !== 'allow') {
        await io.grant(null);
        return null;
      }
    }
    await io.grant(picked.path);
    return picked.path;
  }
}

/** The app's folder dialog (src-tauri/src/lib.rs `pick_folder` / `grant_folder`). */
export const tauriFolderIO: FolderPickIO = {
  pick: async ({ defaultPath, title }) => {
    const { invoke } = await import('@tauri-apps/api/core');
    const r = await invoke<PickedFolder | { unsupported: true } | null>('pick_folder', { defaultPath: defaultPath ?? null, title });
    return r && 'unsupported' in r ? 'unsupported' : r;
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
    return wideAnswer(await message(dialogText(text), { title: 'AIDraft', kind: 'warning', buttons: { yes: NARROWER_LABEL, no: ALLOW_WIDE_LABEL, cancel: CANCEL_WIDE_LABEL } }));
  },
  unsupported: async () => {
    const { notify } = await import('../fileio');
    const { cloudConfig } = await import('../cloud/config');
    await notify(noFolderPicker(!!cloudConfig));
  },
};

export type FileAccess = { kind: 'same' } | { kind: 'other'; path: string } | { kind: 'cancel' };

export interface AccessIO {
  /** Whether the path can be reached now (a missing file counts as reachable: access isn't the problem). */
  can(path: string): Promise<boolean>;
  /** Explains why access is asked for; false = cancelled. */
  explain(text: string, pickLabel: string): Promise<boolean>;
  /** The open dialog (a file, or a folder – recursively); null = cancelled. */
  pick(o: { defaultPath: string; directory: boolean; chosen?: (on: boolean) => void }): Promise<string | null>;
  /** Runs the whole question when it is its turn (windows starting together ask one after another – #629); missing = at once. */
  turn?<T>(ask: () => Promise<T>): Promise<T>;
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

  private turn<T>(ask: () => Promise<T>): Promise<T> {
    return this.io.turn ? this.io.turn(ask) : ask();
  }

  /** A project file: `same` = reachable now; `other` = the user picked another file (never bound to the original path). */
  async file(path: string, o: { auto: boolean; /** Still wanted? (asked late, in its turn) */ still?: () => boolean }): Promise<FileAccess> {
    // Reachable: never behind a question about another file (it may wait for another window, #629).
    if (await this.io.can(path)) return { kind: 'same' };
    return this.serial(async () => {
      if (await this.io.can(path)) return { kind: 'same' } as const; // (allowed by the question before it)
      const key = keyOf(path);
      if (o.auto && this.declined.has(key)) return { kind: 'cancel' } as const;
      return this.turn(async () => {
        if (await this.io.can(path)) return { kind: 'same' } as const; // (allowed while waiting)
        if (o.still && !o.still()) return { kind: 'cancel' } as const;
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
    });
  }

  /** A folder (renaming a project, a network folder): true = reachable now (the folder or one above it picked). `chosen`: see `pickFolderChecked`. */
  async folder(dir: string, o: { auto: boolean; why: string; chosen?: (on: boolean) => void }): Promise<boolean> {
    if (await this.io.can(dir)) return true;
    return this.serial(async () => {
      if (await this.io.can(dir)) return true;
      const key = keyOf(dir);
      if (o.auto && this.declined.has(key)) return false;
      return this.turn(async () => {
        if (await this.io.can(dir)) return true;
        const ok = await this.io.explain(
          `Složka „${nameOf(dir)}“ je mimo Dokumenty, Plochu a Stažené soubory. Aby ${o.why}, potvrďte k ní po spuštění jednou přístup: v dalším okně ji vyberte.\n\n${shownPath(dir)}`,
          'Vybrat složku…',
        );
        if (ok) await this.io.pick({ defaultPath: dir, directory: true, chosen: o.chosen });
        if (ok && (await this.io.can(dir))) {
          this.declined.delete(key);
          return true;
        }
        this.declined.add(key);
        return false;
      });
    });
  }
}
