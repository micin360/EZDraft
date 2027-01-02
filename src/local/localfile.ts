/**
 * The app's own commands for a local project file (src-tauri/src/localfile.rs, #69, #70, D-075):
 * a write under a lock of the operating system shared by all running instances of the app, only
 * if the file is still as the caller decided, atomically (a temporary file renamed over it); a
 * rename under the same lock. `unsupported` (iPadOS): the caller writes through the fs plugin.
 */
import { invoke } from '@tauri-apps/api/core';
import { BIG_TEXT, utf8Of } from '../bigtext';
import { wellFormed } from '../shorttext';

/** The exact damaged content the user agrees to replace (#27): its time of change, length, FNV-1a hash. */
export type DamagedToken = { mtime: string; len: number; hash: string };

/**
 * What the caller decided against: no file, a file, the file with this time of change – or a damaged
 * file to replace (only exactly that content; kept first as a copy named with `label`, #27).
 */
export type Expect =
  | { kind: 'absent' }
  /** A new file in a new folder, made together or not at all (#765); `exists` = the folder is there already. */
  | { kind: 'newfolder' }
  | { kind: 'exists' }
  | { kind: 'mtime'; mtime: string }
  | ({ kind: 'damaged'; label: string } & DamagedToken);

export type LocalOutcome =
  | { kind: 'written'; mtime: string; atomic: boolean; copy?: string | null }
  | { kind: 'renamed'; dir: string; file: string }
  | { kind: 'half'; dir: string; file: string; why: string }
  | { kind: 'changed'; mtime: string | null }
  | { kind: 'exists' }
  | { kind: 'missing' }
  | { kind: 'busy' }
  | { kind: 'readonly' }
  | { kind: 'notproject' }
  | ({ kind: 'damaged' } & DamagedToken)
  | { kind: 'copyfailed'; why: string }
  | { kind: 'forbidden'; why: string }
  | { kind: 'unsupported' };

/**
 * The request headers of `local_write` (the same names in src-tauri/src/lib.rs – a test keeps them equal).
 * Never a name the browser may drop: `Expect` and other forbidden names of the Fetch standard are silently
 * left out of the request by WebView2 / Chromium – the command then refused every save (#295).
 */
export const WRITE_HEADERS = { dir: 'ezd-dir', file: 'ezd-file', expect: 'ezd-expect' } as const;

/** The content goes as the raw body (projects with images can be large), the rest in headers. */
export async function localWrite(dir: string, file: string, text: string, expect: Expect): Promise<LocalOutcome> {
  const bytes = text.length > BIG_TEXT ? await utf8Of(text) : new TextEncoder().encode(text);
  return invoke<LocalOutcome>('local_write', bytes, {
    headers: {
      [WRITE_HEADERS.dir]: encodeURIComponent(wellFormed(dir)),
      [WRITE_HEADERS.file]: encodeURIComponent(wellFormed(file)),
      [WRITE_HEADERS.expect]: encodeURIComponent(wellFormed(expectHeader(expect))),
    },
  });
}

function expectHeader(e: Expect): string {
  if (e.kind === 'mtime') return `mtime:${e.mtime}`;
  if (e.kind === 'damaged') return `damaged:${e.mtime}:${e.len}:${e.hash}:${e.label}`;
  return e.kind;
}

/** `toDir` null = only the file is renamed in its folder. */
export function localRename(dir: string, file: string, toDir: string | null, toFile: string): Promise<LocalOutcome> {
  return invoke<LocalOutcome>('local_rename', { dir, file, toDir, toFile });
}

/** The user's message for an outcome that stops a write or rename (null = none of those). */
export function outcomeError(o: LocalOutcome): string | null {
  switch (o.kind) {
    case 'readonly':
      return 'soubor projektu je chráněný proti zápisu nebo patří jinému uživateli – použijte Uložit jako…';
    case 'notproject':
      return 'na tomto místě je soubor, který není projekt EZDraftu – nic se nepřepsalo';
    case 'forbidden':
      return `sem aplikace nesmí ukládat (${o.why}) – použijte Uložit jako…`;
    default:
      return null;
  }
}
