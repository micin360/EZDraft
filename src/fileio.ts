/**
 * File access through Tauri v2 plugins (dialog + fs). Works the same on Windows, macOS
 * and iPadOS. When the frontend runs in a plain browser (`npm run dev` without Tauri),
 * it falls back to <input type=file> and downloads so the UI stays testable.
 */
import { holdFocus } from './focusreturn';
import { errText } from './local/access';
import { decodeText } from './textdecode';
import { dialogText, stripHidden } from './shorttext';
import { inTurn, showWindow } from './startcover';

export const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export type FileKind = 'json' | 'fountain' | 'fdx';

export interface OpenedFile {
  path: string | null;
  name: string;
  content: string;
}

export const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

/**
 * A file on this device is read whole only up to this size without asking (#219) – the same cap as a
 * project on Google Drive (D-131). Above it the user decides: opening may exhaust the device's memory.
 */
export const LOCAL_OPEN_MAX = 200 * 1024 * 1024;

/** The user chose not to open a file above LOCAL_OPEN_MAX: nothing was read, the file is unchanged. */
export class LargeFileDeclined extends Error {
  constructor(readonly fileName: string) {
    super(`Soubor „${fileName}“ je větší než 200 MB a neotevřel se – zůstal beze změny.`);
  }
}

/** Asks before a file above LOCAL_OPEN_MAX is read (#219); throws LargeFileDeclined when not confirmed. */
export async function confirmOpenSize(name: string, bytes: number): Promise<void> {
  if (!(bytes > LOCAL_OPEN_MAX)) return;
  const mb = Math.round(bytes / (1024 * 1024));
  const ok = await ask(
    `Soubor „${name}“ má ${mb} MB – víc než 200 MB. Načte se celý do paměti, takže otevírání může trvat dlouho a na zařízení s málo pamětí aplikace může spadnout. V souboru se nic nezmění.\n\nOtevřít ho přesto?`,
    { ok: 'Otevřít', cancel: 'Zrušit' },
  ).catch(() => false);
  if (!ok) throw new LargeFileDeclined(name);
}

/** A local file's size in bytes (0 = unknown: read as before – the size check is a warning, not a lock). */
export async function fileSize(path: string): Promise<number> {
  try {
    const { stat } = await import('@tauri-apps/plugin-fs');
    return (await stat(path)).size ?? 0;
  } catch {
    return 0;
  }
}

/** Asks before a local file above LOCAL_OPEN_MAX is read (#219, desktop). */
export async function confirmPathSize(path: string): Promise<void> {
  await confirmOpenSize(baseName(path), await fileSize(path));
}

const OPEN_FILTERS = [{ name: 'Scénáře (AIDraft, Fountain, Final Draft, Causality)', extensions: ['json', 'fountain', 'fdx', 'txt', 'cau'] }];

function saveFilters(kind: FileKind) {
  const json = { name: 'Projekt AIDraft (.json)', extensions: ['json'] };
  const fountain = { name: 'Fountain (.fountain)', extensions: ['fountain'] };
  if (kind === 'fdx') return [{ name: 'Final Draft (.fdx)', extensions: ['fdx'] }];
  return kind === 'json' ? [json, fountain] : [fountain, json];
}

/** A project (.json) as UTF-8 text; a screenplay by its bytes – UTF-8, UTF-16 or Windows-1250, as on import (#509). */
export const isProjectName = (name: string) => /\.json$/i.test(name);

async function readPathText(path: string): Promise<string> {
  const { readFile, readTextFile } = await import('@tauri-apps/plugin-fs');
  return isProjectName(path) ? readTextFile(path) : decodeText(await readFile(path));
}

/** The same for a file picked in the browser (#509). */
export async function fileText(f: Blob & { name: string }): Promise<string> {
  return isProjectName(f.name) ? f.text() : decodeText(new Uint8Array(await f.arrayBuffer()));
}

export async function openScript(): Promise<OpenedFile | null> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const path = await open({ multiple: false, directory: false, filters: OPEN_FILTERS });
    if (!path || typeof path !== 'string') return null;
    await confirmPathSize(path);
    const content = await readPathText(path);
    return { path, name: baseName(path), content };
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.fountain,.json,.fdx,.txt,.cau,text/plain,application/json';
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      try {
        if (f) await confirmOpenSize(f.name, f.size);
        resolve(f ? { path: null, name: f.name, content: await fileText(f) } : null);
      } catch (e) {
        reject(e);
      }
    });
    input.click();
  });
}

/** Re-opens a file by path (recent files, Tauri only). */
export async function readTextPath(path: string): Promise<OpenedFile> {
  await confirmPathSize(path);
  return { path, name: baseName(path), content: await readPathText(path) };
}

/** Asks for a target path (Tauri only). */
export async function pickSavePath(suggestedName: string, kind: FileKind): Promise<string | null> {
  const { save } = await import('@tauri-apps/plugin-dialog');
  return (await save({ defaultPath: suggestedName, filters: saveFilters(kind) })) ?? null;
}

export async function writeText(path: string, content: string): Promise<void> {
  const { writeTextFile } = await import('@tauri-apps/plugin-fs');
  await writeTextFile(path, content);
}

/**
 * How long a download's object URL lives. Safari on iPad first asks "Download?" – a URL revoked after
 * a second could be gone before the user confirms (#115).
 */
export const REVOKE_MS = 60_000;
/** A prepared download link (Hub, conflict panel) stays usable this long. */
export const ANCHOR_MS = 10 * 60_000;

export function revokeLater(url: string, ms = REVOKE_MS, timer: (f: () => void, ms: number) => unknown = setTimeout): void {
  timer(() => URL.revokeObjectURL(url), ms);
}

/** The content as a Blob; text with a type by its extension. */
export function blobFor(name: string, content: string | Blob): Blob {
  if (typeof content !== 'string') return content;
  const type = name.endsWith('.json') ? 'application/json' : name.endsWith('.csv') ? 'text/csv' : name.endsWith('.md') ? 'text/markdown' : 'text/plain';
  return new Blob([content], { type: `${type};charset=utf-8` });
}

// Characters that change the shown direction of text or are invisible (a name could pretend another
// extension), C1 control characters, and the reserved device names of Windows.
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i;

/** A download's file name made safe: no direction / invisible characters, no reserved names, no path. */
export function safeFileName(name: string): string {
  let s = stripHidden(name).replace(/[\\/:*?"<>|]/g, '-').trim();
  if (RESERVED.test(s)) s = '_' + s;
  return s.replace(/^[.\s]+/, '') || 'soubor';
}

/** Starts a download right away. Only call it straight from a click (a browser may block it otherwise). */
export function downloadNow(name: string, content: string | Blob): void {
  const url = URL.createObjectURL(blobFor(name, content));
  const a = document.createElement('a');
  a.href = url;
  a.download = safeFileName(name);
  document.body.appendChild(a);
  a.click();
  a.remove();
  revokeLater(url);
}

/** Browser fallback. */
export function downloadText(name: string, content: string) {
  downloadNow(name, content);
}

/**
 * A real download link (looks like a button): the user's own tap on it starts the download, so it works
 * in Safari even when the content had to be read first. The URL is released a while after the tap.
 */
export function downloadAnchor(name: string, content: string | Blob, label: string, aria?: string): HTMLAnchorElement {
  const url = URL.createObjectURL(blobFor(name, content));
  const a = document.createElement('a');
  a.className = 'btn primary';
  a.href = url;
  a.download = safeFileName(name);
  a.textContent = label;
  if (aria) a.setAttribute('aria-label', aria);
  // Kept long enough for a repeated tap and Safari's "Download?" question; then released.
  revokeLater(url, ANCHOR_MS);
  return a;
}

/** `held` = the element in the button's place while the file is prepared or ready to be saved (to be kept when its place is drawn again, #672); null = nothing going on. */
export interface ArmedDownload {
  held(): HTMLElement | null;
}

export type Prepared = { name: string; content: string | Blob; filter?: { name: string; extensions: string[] } };

/** "1,2 MB" for a label. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

/**
 * "Stáhnout" whose content has to be read first (IndexedDB). In a browser: the click prepares the file
 * and puts a real link "Uložit soubor (size)" in the button's place, with focus – the user's tap on it
 * downloads. In the desktop app: the save dialog right after preparing. `prepare` returns the file or an
 * error message (said, nothing downloaded). `unseen`: the link stopped working while not on the page (nothing is said then).
 */
export function armDownload(btn: HTMLButtonElement, prepare: () => Promise<Prepared | string>, say: (m: string) => void, unseen?: () => void): ArmedDownload {
  let busy = false;
  let link: HTMLAnchorElement | null = null;
  btn.addEventListener('click', async () => {
    if (btn.disabled) return;
    btn.disabled = busy = true;
    const from = document.activeElement; // (Safari doesn't focus a clicked button)
    try {
      const r = await prepare();
      if (typeof r === 'string') {
        say(r);
        return;
      }
      if (isTauri()) {
        if (await saveFile(r.name, r.content, r.filter)) say(`Uloženo: ${safeFileName(r.name)}.`);
        return;
      }
      const blob = blobFor(r.name, r.content);
      const a = downloadAnchor(r.name, blob, `Uložit soubor (${sizeLabel(blob.size)})`, `Uložit soubor ${safeFileName(r.name)} (${sizeLabel(blob.size)})`);
      // Looks like the button it replaces (one main action per card).
      a.className = btn.className || 'btn';
      // (Something else used meanwhile keeps the focus.)
      const f = document.activeElement;
      const free = !f || f === document.body || f === btn || f === from;
      btn.replaceWith(a);
      link = a;
      if (free) a.focus();
      say('Soubor je připravený. Klikněte na Uložit soubor.');
      // The link stops working when its file is released: the button comes back, said once.
      window.setTimeout(() => {
        link = null;
        const had = document.activeElement === a;
        const shown = a.isConnected;
        a.replaceWith(btn);
        if (!shown) return unseen?.();
        if (had) btn.focus();
        say('Odkaz na soubor vypršel – připravte ho znovu tlačítkem Stáhnout.');
      }, ANCHOR_MS);
    } catch (e) {
      say(`Soubor se nepodařilo připravit: ${errText(e)}`);
    } finally {
      // A disabled button loses the focus (a dialog was shown meanwhile): given back when it is still here.
      const lost = !document.activeElement || document.activeElement === document.body;
      btn.disabled = busy = false;
      if (btn.isConnected && lost) btn.focus();
    }
  });
  return { held: () => link ?? (busy ? btn : null) };
}

/** What runs the saving of a file through a dialog: the closing of the window waits for it, from the dialog on (#840). */
let holding: <T>(run: () => Promise<T>) => Promise<T> = (run) => run();
export const holdSaves = (hold: typeof holding): void => void (holding = hold);

/** Saves an arbitrary text file (e.g. the team report). Returns false when cancelled. */
export async function saveTextFile(suggestedName: string, content: string, filter: { name: string; extensions: string[] }): Promise<boolean> {
  if (!isTauri()) {
    downloadText(suggestedName, content);
    return true;
  }
  return holding(async () => {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const path = await save({ defaultPath: safeFileName(suggestedName), filters: [filter] });
    if (!path) return false;
    await writeText(path, content);
    return true;
  });
}

/** The path with the expected extension; `appended` = the user's path had another one. */
export function withExtension(path: string, ext: string): { path: string; appended: boolean } {
  return path.toLowerCase().endsWith('.' + ext.toLowerCase()) ? { path, appended: false } : { path: `${path}.${ext}`, appended: true };
}

/**
 * Saves text or binary content through the save dialog (desktop) or as a download (browser – only from a
 * click). Binary content gets the extension of its name; a path the dialog didn't confirm (extension
 * appended) is never written over an existing file. Returns false when cancelled.
 */
export async function saveFile(suggestedName: string, content: string | Blob, filter?: { name: string; extensions: string[] }): Promise<boolean> {
  if (typeof content === 'string') return saveTextFile(suggestedName, content, filter ?? { name: 'Soubor', extensions: [suggestedName.split('.').pop() || 'txt'] });
  if (!isTauri()) {
    downloadNow(suggestedName, content);
    return true;
  }
  return holding(() => saveBinary(suggestedName, content, filter));
}

async function saveBinary(suggestedName: string, content: Blob, filter?: { name: string; extensions: string[] }): Promise<boolean> {
  const name = safeFileName(suggestedName);
  const ext = name.includes('.') ? name.split('.').pop()! : 'bin';
  const { save } = await import('@tauri-apps/plugin-dialog');
  const picked = await save({ defaultPath: name, filters: [filter ?? { name: ext.toUpperCase(), extensions: [ext] }] });
  if (!picked) return false;
  const { writeFile } = await import('@tauri-apps/plugin-fs');
  const target = withExtension(picked, ext);
  const bytes = new Uint8Array(await content.arrayBuffer());
  try {
    await writeFile(target.path, bytes, target.appended ? { createNew: true } : undefined);
  } catch (e) {
    // Outside the permitted folders only the picked path itself is allowed (the dialog's grant, #115):
    // saved under exactly the name chosen then.
    const forbidden = typeof e === 'string' ? e.startsWith('forbidden path: ') : e instanceof Error && e.message.startsWith('forbidden path: ');
    if (!target.appended || !forbidden) throw e;
    await writeFile(picked, bytes);
  }
  return true;
}

/**
 * A question of the system: the page keeps the focus under it. Who pressed a button for it goes on in the field they were
 * writing in, and a field drawn again meanwhile (from the first moment: the dialog may still be loading) has the focus again (#781); one that has it still keeps its caret itself.
 */
async function withFocus<T>(ask: () => Promise<T>): Promise<T> {
  const back = holdFocus(undefined, false);
  try {
    return await ask();
  } finally {
    back();
  }
}

export async function ask(message: string, labels?: { ok: string; cancel: string }): Promise<boolean> {
  // Names in it may come from other devices: no bidi controls outside the isolates of iso() (D-120).
  message = dialogText(message);
  return withFocus(async () => {
    if (!isTauri()) return window.confirm(message);
    return inTurn(async () => {
      await showWindow(); // a question during the start: never over a hidden window (D-214)
      const { ask: tauriAsk } = await import('@tauri-apps/plugin-dialog');
      return tauriAsk(message, { title: 'AIDraft', kind: 'warning', okLabel: labels?.ok, cancelLabel: labels?.cancel });
    });
  });
}

export async function notify(message: string): Promise<void> {
  message = dialogText(message);
  return withFocus(async () => {
    if (!isTauri()) return window.alert(message);
    return inTurn(async () => {
      await showWindow();
      const { message: tauriMessage } = await import('@tauri-apps/plugin-dialog');
      await tauriMessage(message, { title: 'AIDraft' });
    });
  });
}

/** The title asked for last, the one the window surely has (null = not known), and whether one is being written. */
let wantedTitle = '';
let windowTitle: string | null = null;
let writingTitle = false;

/**
 * The window's title, written one at a time (#851): Windows does calls made at once in any order, so an older one could
 * stay. Only the last one asked for meanwhile is written next, the same one never again.
 */
export async function setWindowTitle(title: string) {
  if (document.title !== title) document.title = title;
  if (!isTauri()) return;
  wantedTitle = title;
  if (writingTitle) return;
  writingTitle = true;
  while (windowTitle !== wantedTitle) {
    const now = wantedTitle;
    try {
 
       const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setTitle(now);
      windowTitle = now;
    } catch {
      // (Not available on mobile.) What the window has isn't known; tried again with the next one asked for.
      windowTitle = null;
      if (now === wantedTitle) break;
    }
  }
  writingTitle = false;
}
