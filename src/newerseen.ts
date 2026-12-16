/**
 * Projects this device found saved by a newer EZDraft (#144, D-099): remembered on the device so the
 * start page can mark their cards before they are opened again. Only what this app learnt by opening /
 * saving them – nothing is read from files for it. A mark holds the write level found: it goes away by
 * itself once this app is updated to that level, and when the project is next opened without the lock.
 */
import { APP_LEVEL } from './caps';

const KEY = 'aidraft.newerSeen';
/** At most this many (the oldest dropped). */
export const NEWER_SEEN_MAX = 50;

type Entry = { k: string; rw: number; at: number };

function read(): Entry[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? '[]') as unknown;
    if (!Array.isArray(v)) return [];
    return v.filter(
      (e): e is Entry =>
        !!e && typeof e === 'object' && typeof (e as Entry).k === 'string' && Number.isInteger((e as Entry).rw) && typeof (e as Entry).at === 'number',
    );
  } catch {
    return [];
  }
}

function write(es: Entry[]): void {
  try {
    if (es.length) localStorage.setItem(KEY, JSON.stringify(es));
    else localStorage.removeItem(KEY);
  } catch {
    // No storage (private mode, full): only the mark on the start page is lost.
  }
}

/** A project (`local:<dir>/<file>` / `drive:<id>`) found saved by a newer app (write level `rw`). */
export function rememberNewer(key: string, rw: number, now = Date.now()): void {
  if (rw <= APP_LEVEL) return;
  const all = read();
  // A level known already stays (a newer version found again without its exact level).
  const had = all.find((e) => e.k === key)?.rw ?? 0;
  const es = all.filter((e) => e.k !== key);
  es.push({ k: key, rw: Math.max(rw, had), at: now });
  es.sort((a, b) => a.at - b.at);
  write(es.slice(-NEWER_SEEN_MAX));
}

/** The project opened without the lock (or this app may write it now): no mark. */
export function forgetNewer(key: string): void {
  const es = read();
  const left = es.filter((e) => e.k !== key);
  if (left.length !== es.length) write(left);
}

/** The keys of projects marked now (their write level still above this app's). */
export function newerKeys(): Set<string> {
  return new Set(read().filter((e) => e.rw > APP_LEVEL).map((e) => e.k));
}

/**
 * The location key of a file path (as `locKeyOf` makes it from its folder and name): the folder as the
 * path's `dirname` gives it – a drive's or the system's root keeps its separator (`C:\\`, `/`).
 */
export function localKeyOfPath(path: string): string {
  const i = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (i < 0) return `local:/${path}`;
  const dir = path.slice(0, i);
  return `local:${dir === '' || /^[A-Za-z]:$/.test(dir) ? path.slice(0, i + 1) : dir}/${path.slice(i + 1)}`;
}

/**
 * A project loaded (`loc` its location key, `newer` the store's state, `rw` its write level): opened
 * read-only = marked; opened writable = the mark goes; a newer version only found (its own work shown)
 * is marked by the store when found.
 */
export function noteOpened(loc: string | null, newer: 'opened' | 'found' | null, rw: number): void {
  if (!loc) return;
  if (newer === 'opened') rememberNewer(loc, rw);
  else if (!newer) forgetNewer(loc);
}
