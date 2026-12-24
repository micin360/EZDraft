/**
 * Updates of the desktop app (D-184, issue #362) – the page's side. The app (src-tauri/src/updates.rs)
 * checks, downloads, verifies the signature and installs; the page asks for its state, starts a check
 * (by itself at most once a day, when „Automaticky hledat a stahovat aktualizace“ is on) and shows it.
 * Pure logic here; the bar is updaterview.ts.
 */

import { netErrText } from './neterror';

/** The event of a new state (updates.rs `EVENT`). */
export const UPDATE_EVENT = 'ezd-update';
/** A check by itself at most this often. */
export const CHECK_EVERY = 24 * 3600_000;
/** The first check after the start waits (the start of the app first). */
export const FIRST_DELAY = 10_000;
/** How often it is looked whether a check is due (an app left open for days). */
export const TICK = 3600_000;

export type UpdatePhase = 'idle' | 'checking' | 'uptodate' | 'downloading' | 'ready' | 'failed';

export interface UpdateStatus {
  /** This build has the owner's key and address (otherwise updates are off). */
  enabled: boolean;
  phase: UpdatePhase;
  version?: string;
  got?: number;
  total?: number | null;
  message?: string;
}

const PHASES: readonly UpdatePhase[] = ['idle', 'checking', 'uptodate', 'downloading', 'ready', 'failed'];

/** The app's answer read defensively (anything unknown = off and idle). */
export function parseStatus(raw: unknown): UpdateStatus {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const phase = PHASES.includes(r.phase as UpdatePhase) ? (r.phase as UpdatePhase) : 'idle';
  const st: UpdateStatus = { enabled: r.enabled === true, phase };
  if (typeof r.version === 'string') st.version = r.version;
  if (typeof r.got === 'number' && Number.isFinite(r.got) && r.got >= 0) st.got = r.got;
  if (typeof r.total === 'number' && Number.isFinite(r.total) && r.total > 0) st.total = r.total;
  if (typeof r.message === 'string') st.message = r.message;
  return st;
}

/** A check by itself is due: on, and none for a day (or the clock went back). */
export function dueForCheck(now: number, last: number, auto: 'on' | 'off'): boolean {
  if (auto !== 'on') return false;
  return !(last > 0) || last > now || now - last >= CHECK_EVERY;
}

/** Whole percent downloaded; null = the size isn't known. */
export function percent(st: UpdateStatus): number | null {
  if (!st.total || st.got === undefined) return null;
  return Math.max(0, Math.min(100, Math.floor((st.got / st.total) * 100)));
}

/** „12,3 MB“. */
export function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1).replace('.', ',')} MB`;
}

/**
 * What the bar says, or null = nothing to show. `asked`: the user started this check (a result is told
 * even when there is nothing new or it failed; a check by itself is quiet then).
 */
export function statusText(st: UpdateStatus, asked: boolean, current: string): string | null {
  if (!st.enabled) return asked ? 'Automatické aktualizace v této verzi aplikace zatím nejsou zapnuté. Novou verzi najdete na stránce s verzemi.' : null;
  const v = st.version ? ` ${st.version}` : '';
  switch (st.phase) {
    case 'checking':
      return asked ? 'Hledám novou verzi…' : null;
    case 'uptodate':
      return asked ? `Máte nejnovější verzi (${current}).` : null;
    case 'downloading': {
      const p = percent(st);
      const done = p !== null ? ` ${p} %` : st.got ? ` ${megabytes(st.got)}` : '';
      return `Stahuje se nová verze${v}…${done}`;
    }
    case 'ready':
      return `Nová verze${v} je připravená. Nainstaluje se při zavření aplikace, nebo hned po restartu.`;
    case 'failed':
      return asked ? `Novou verzi se nepodařilo zjistit nebo stáhnout${st.message ? `: ${netErrText(st.message) ?? st.message}` : '.'}` : null;
    default:
      return null;
  }
}

/** The check is over (a result to remember): the time of the next one counts from now. Failed = tried again later. */
export const checkDone = (st: UpdateStatus): boolean => st.phase === 'uptodate' || st.phase === 'ready';
