/**
 * File access through Tauri v2 plugins (dialog + fs). Works the same on Windows, macOS
 * and iPadOS. When the frontend runs in a plain browser (`npm run dev` without Tauri),
 * it falls back to <input type=file> and downloads so the UI stays testable.
 */
export const isTauri = (): boolean => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export type FileKind = 'json' | 'fountain';

export interface OpenedFile {
  path: string | null;
  name: string;
  content: string;
}

export const baseName = (p: string): string => p.split(/[\\/]/).pop() || p;

const OPEN_FILTERS = [{ name: 'Scénáře (AIDraft, Fountain, Causality)', extensions: ['json', 'fountain', 'txt', 'cau'] }];

function saveFilters(kind: FileKind) {
  const json = { name: 'Projekt AIDraft (.json)', extensions: ['json'] };
  const fountain = { name: 'Fountain (.fountain)', extensions: ['fountain'] };
  return kind === 'json' ? [json, fountain] : [fountain, json];
}

export async function openScript(): Promise<OpenedFile | null> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const path = await open({ multiple: false, directory: false, filters: OPEN_FILTERS });
    if (!path || typeof path !== 'string') return null;
    const content = await readTextFile(path);
    return { path, name: baseName(path), content };
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.fountain,.json,.txt,.cau,text/plain,application/json';
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      resolve(f ? { path: null, name: f.name, content: await f.text() } : null);
    });
    input.click();
  });
}

/** Re-opens a file by path (recent files, Tauri only). */
export async function readTextPath(path: string): Promise<OpenedFile> {
  const { readTextFile } = await import('@tauri-apps/plugin-fs');
  return { path, name: baseName(path), content: await readTextFile(path) };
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

/** Browser fallback. */
export function downloadText(name: string, content: string) {
  const type = name.endsWith('.json') ? 'application/json' : 'text/plain';
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Saves an arbitrary text file (e.g. the team report). Returns false when cancelled. */
export async function saveTextFile(suggestedName: string, content: string, filter: { name: string; extensions: string[] }): Promise<boolean> {
  if (!isTauri()) {
    downloadText(suggestedName, content);
    return true;
  }
  const { save } = await import('@tauri-apps/plugin-dialog');
  const path = await save({ defaultPath: suggestedName, filters: [filter] });
  if (!path) return false;
  await writeText(path, content);
  return true;
}

export async function ask(message: string, labels?: { ok: string; cancel: string }): Promise<boolean> {
  if (isTauri()) {
    const { ask: tauriAsk } = await import('@tauri-apps/plugin-dialog');
    return tauriAsk(message, { title: 'AIDraft', kind: 'warning', okLabel: labels?.ok, cancelLabel: labels?.cancel });
  }
  return window.confirm(message);
}

export async function notify(message: string): Promise<void> {
  if (isTauri()) {
    const { message: tauriMessage } = await import('@tauri-apps/plugin-dialog');
    await tauriMessage(message, { title: 'AIDraft' });
    return;
  }
  window.alert(message);
}

export async function setWindowTitle(title: string) {
  document.title = title;
  if (!isTauri()) return;
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setTitle(title);
  } catch {
    /* not available on mobile */
  }
}
