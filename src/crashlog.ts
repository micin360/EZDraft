/**
 * The error log (D-184, issue #362): errors of the page (`error`, `unhandledrejection`) and panics of the
 * app (src-tauri/src/crashlog.rs) written down on this device only – never sent by itself, never a
 * project's content. The user sees the log (Soubor › Nápověda › Záznam chyb…) and may copy it or send it
 * by e-mail: the mail program opens with the text filled in, the user reads it and sends it.
 *
 * Kept in localStorage (`aidraft.crashlog`), at most `MAX_ENTRIES` records and `MAX_CHARS` characters; the
 * same error again only counts. Paths, e-mail addresses and long codes are taken out of every text.
 */
import { clipText, wellFormed } from './shorttext';

/** The support address (the owner's decision 2a): '' until the owner gives it – the user fills it in then. */
export const SUPPORT_EMAIL = '';
export const LOG_KEY = 'aidraft.crashlog';
export const MAX_ENTRIES = 30;
export const MAX_CHARS = 32_000;
const MESSAGE_MAX = 300;
const STACK_MAX = 1500;
const STACK_LINES = 12;
/** Longer mailto: links are cut by some mail programs (Windows). */
export const MAILTO_MAX = 1900;

export type CrashKind = 'error' | 'rejection' | 'panic';

export interface CrashEntry {
  /** A panic: its record's name (taken once); otherwise made here. */
  id: string;
  kind: CrashKind;
  /** First and last time (ms). */
  at: number;
  last: number;
  count: number;
  version: string;
  message: string;
  where: string;
  stack: string;
  /** Told at a start already (the bar „Od minula …“). */
  seen: boolean;
}

/** What the log is written in (localStorage; a fake in tests). */
export interface LogStorage {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

/** Paths, e-mail addresses and long codes (keys, tokens) out of a text; the app's own script names stay. */
export function scrub(text: string): string {
  // A path runs to the end of the line or to a quote, bracket, comma, semicolon or colon – also across
  // spaces (C:\Users\Jan Novák\OneDrive - Firma\…): rather too much taken out than a name left in.
  const rest = `[^\\r\\n'"()<>|,;:]*`;
  return text
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<e-mail>')
    .replace(new RegExp(`file:\\/\\/\\/?${rest}(?::[\\\\/]${rest})?`, 'gi'), '<cesta>')
    .replace(new RegExp(`\\b[A-Za-z]:[\\\\/]${rest}`, 'g'), '<cesta>')
    .replace(new RegExp(`\\\\\\\\[^\\s'"(),;:\\\\]+\\\\${rest}`, 'g'), '<cesta>')
    // (No look-behind: older Safari / WKWebView can't parse it.)
    .replace(new RegExp(`(^|[\\s'"(=])\\/(?:home|Users|var|tmp|private|mnt|media|Volumes)\\/${rest}`, 'g'), '$1<cesta>')
    .replace(/[A-Za-z0-9+/_-]{32,}={0,2}/g, '<kód>')
    .replace(/<cesta>\s+(?=[,;:)]|$)/g, '<cesta>');
}

const cut = (s: string, max: number) => (s.length > max ? `${clipText(s, max - 1)}…` : s);

/** The message, place and stack of anything thrown (scrubbed and short). */
export function describe(reason: unknown, place = ''): { message: string; where: string; stack: string } {
  let message: string;
  let stack = '';
  if (reason instanceof Error) {
    message = `${reason.name}: ${reason.message}`;
    stack = reason.stack ?? '';
  } else if (typeof reason === 'string') message = reason;
  else if (reason && typeof reason === 'object') {
    // Only the kind of object and its field names – never their values (they may hold a project's text).
    const keys = Object.keys(reason).slice(0, 10);
    message = `${reason.constructor?.name || 'Objekt'} {${keys.join(', ')}}`;
  } else message = String(reason);
  const lines = stack.split('\n').map((l) => l.trim()).filter(Boolean).slice(0, STACK_LINES).join('\n');
  return { message: cut(scrub(message.replace(/\s+/g, ' ').trim()), MESSAGE_MAX) || '(bez popisu)', where: cut(scrub(place), 200), stack: cut(scrub(lines), STACK_MAX) };
}

/** Errors that say nothing or aren't the app's (a browser's resize notice, a script of another origin). */
export function ignored(message: string): boolean {
  return /^ResizeObserver loop/.test(message) || /^Script error\.?$/.test(message);
}

function isEntry(e: unknown): e is CrashEntry {
  if (!e || typeof e !== 'object') return false;
  const x = e as Record<string, unknown>;
  return (
    typeof x.id === 'string' &&
    (x.kind === 'error' || x.kind === 'rejection' || x.kind === 'panic') &&
    typeof x.at === 'number' &&
    typeof x.last === 'number' &&
    typeof x.count === 'number' &&
    typeof x.version === 'string' &&
    typeof x.message === 'string' &&
    typeof x.where === 'string' &&
    typeof x.stack === 'string' &&
    typeof x.seen === 'boolean'
  );
}

/** The stored log; anything unreadable = empty (never an error). */
export function parseLog(raw: string | null): CrashEntry[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) ? v.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/** Within the limits: the oldest records go first. */
export function capLog(log: CrashEntry[]): CrashEntry[] {
  let out = log.slice(-MAX_ENTRIES);
  while (out.length > 1 && JSON.stringify(out).length > MAX_CHARS) out = out.slice(1);
  return out;
}

const sameError = (a: CrashEntry, b: Pick<CrashEntry, 'kind' | 'message' | 'where'>) => a.kind === b.kind && a.message === b.message && a.where === b.where;

/** A new error: counted on the same record when it happened before, else a new one at the end. */
export function addError(log: CrashEntry[], kind: CrashKind, d: { message: string; where: string; stack: string }, version: string, now: number): CrashEntry[] {
  const i = log.findIndex((e) => e.version === version && sameError(e, { kind, ...d }));
  if (i >= 0) {
    const e = { ...log[i], count: log[i].count + 1, last: now, seen: false };
    return capLog([...log.slice(0, i), ...log.slice(i + 1), e]);
  }
  const id = `${kind}-${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  return capLog([...log, { id, kind, at: now, last: now, count: 1, version, ...d, seen: false }]);
}

/** A panic record of the app (crashlog.rs `record`): its lines read back; the same record only once. */
export function addPanic(log: CrashEntry[], name: string, text: string, now: number): CrashEntry[] {
  if (log.some((e) => e.id === name)) return log;
  const field = (k: string) => new RegExp(`^${k}: (.*)$`, 'm').exec(text)?.[1]?.trim() ?? '';
  const ms = Number(/^panic-(\d+)\.txt$/.exec(name)?.[1]);
  const at = Number.isFinite(ms) && ms > 0 ? ms : now;
  const d = describe(field('chyba') || text, field('místo'));
  return capLog([...log, { id: name, kind: 'panic', at, last: at, count: 1, version: field('verze') || '?', message: d.message, where: d.where, stack: '', seen: false }]);
}

/** Records not told at a start yet. */
export const unseen = (log: CrashEntry[]): number => log.filter((e) => !e.seen).length;

export const markSeen = (log: CrashEntry[]): CrashEntry[] => log.map((e) => (e.seen ? e : { ...e, seen: true }));

export function loadLog(s: LogStorage): CrashEntry[] {
  try {
    return parseLog(s.getItem(LOG_KEY));
  } catch {
    return [];
  }
}

/** false = not stored (full or no storage): the log stays as it was. */
export function saveLog(s: LogStorage, log: CrashEntry[]): boolean {
  try {
    s.setItem(LOG_KEY, JSON.stringify(capLog(log)));
    return true;
  } catch {
    return false;
  }
}

/** Where the report comes from (no account, no project). */
export interface ReportEnv {
  version: string;
  /** Desktop / web and the system (navigator.userAgent shortened). */
  platform: string;
}

const KIND_NAMES: Record<CrashKind, string> = { error: 'chyba', rejection: 'nezachycená chyba', panic: 'pád aplikace' };

function pad(n: number) {
  return String(n).padStart(2, '0');
}

/** „2026-12-22 14:05“ in local time. */
export function stamp(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function entryText(e: CrashEntry): string {
  const times = e.count > 1 ? ` (${e.count}×, naposledy ${stamp(e.last)})` : '';
  const lines = [`${stamp(e.at)} – ${KIND_NAMES[e.kind]}${times}, verze ${e.version}`, e.message];
  if (e.where) lines.push(`místo: ${e.where}`);
  if (e.stack) lines.push(e.stack);
  return lines.join('\n');
}

/** The whole log as text (Zkopírovat), newest first. */
export function reportText(log: CrashEntry[], env: ReportEnv): string {
  const head = `EZDraft ${env.version} · ${env.platform}`;
  if (!log.length) return `${head}\n\nZáznam je prázdný.`;
  return [head, ...[...log].reverse().map(entryText)].join('\n\n');
}

/** What the e-mail is made of (the desktop app builds the link itself from these – `open_mail`). */
export interface MailParts {
  to: string;
  subject: string;
  body: string;
}

const enc = (s: string) => encodeURIComponent(wellFormed(s));
/** The mailto: link of the parts (encodeURIComponent – the same encoding as the app's `open_mail`). */
export const mailtoOf = (m: MailParts): string => `mailto:${enc(m.to)}?subject=${enc(m.subject)}&body=${enc(m.body)}`;

/** An address the app accepts as the recipient ('' = the user fills it in); the same rule as `open_mail`. */
export const validRecipient = (to: string): boolean => to === '' || /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(to);

/** „(další záznam vynechán …)“, „(další 2 záznamy vynechány …)“, „(dalších 5 záznamů vynecháno …)“ (#485). */
export const leftOut = (n: number) =>
  `(${n === 1 ? 'další záznam vynechán' : n >= 2 && n <= 4 ? `další ${n} záznamy vynechány` : `dalších ${n} záznamů vynecháno`} – celý záznam lze zkopírovat v aplikaci)`;

/**
 * The e-mail: the newest records whose mailto: link fits `max` characters; those left out are said
 * (Zkopírovat has them all). The recipient is `SUPPORT_EMAIL` ('' = the user fills it in).
 */
export function mailParts(log: CrashEntry[], env: ReportEnv, to = SUPPORT_EMAIL, max = MAILTO_MAX): MailParts {
  const subject = `Záznam chyb EZDraftu ${env.version}`;
  const intro = 'Dobrý den,\nposílám záznam chyb z EZDraftu. Co jsem zrovna dělal(a):\n\n\n';
  const head = `EZDraft ${env.version} · ${env.platform}`;
  const newest = [...log].reverse();
  const make = (entries: CrashEntry[], left: number): MailParts => ({ to, subject, body: [intro + head, ...entries.map(entryText), ...(left > 0 ? [leftOut(left)] : [])].join('\n\n') });
  const fits = (m: MailParts) => mailtoOf(m).length <= max;
  for (let n = newest.length; n > 0; n--) {
    const m = make(newest.slice(0, n), newest.length - n);
    if (fits(m)) return m;
  }
  // Not even the newest record fits: its message only, cut to fit.
  const first = newest[0];
  if (first) {
    for (let len = Math.min(first.message.length, MESSAGE_MAX); len > 0; len -= 20) {
      const m = make([{ ...first, message: cut(first.message, len), stack: '', where: '' }], newest.length - 1);
      if (fits(m)) return m;
    }
  }
  return make([], newest.length);
}

/** The mailto: link of `mailParts` (the web). */
export const mailtoUrl = (log: CrashEntry[], env: ReportEnv, to = SUPPORT_EMAIL, max = MAILTO_MAX): string => mailtoOf(mailParts(log, env, to, max));

/** „Od minula …“ – the bar at a start. */
export function unseenText(n: number): string {
  const what = n === 1 ? 'se vyskytla chyba' : n >= 2 && n <= 4 ? `se vyskytly ${n} chyby` : `se vyskytlo ${n} chyb`;
  return `Od minula ${what} v aplikaci. Záznam zůstal jen v tomto zařízení – můžete ho zobrazit a případně odeslat.`;
}

/**
 * From now on the page's errors go into the log. `now`, `storage`: injected for tests. Never throws
 * (an error while writing an error is dropped).
 */
export function installCrashCapture(target: Pick<Window, 'addEventListener'>, storage: LogStorage, version: string, now: () => number = Date.now): void {
  let busy = false;
  const keep = (kind: CrashKind, reason: unknown, place: string) => {
    if (busy) return;
    busy = true;
    try {
      const d = describe(reason, place);
      if (!ignored(d.message)) saveLog(storage, addError(loadLog(storage), kind, d, version, now()));
    } catch {
      /* never an error from the log itself */
    } finally {
      busy = false;
    }
  };
  target.addEventListener('error', (e: Event) => {
    // Only script errors (a picture that didn't load is an Event, not an ErrorEvent).
    if (typeof ErrorEvent === 'undefined' || !(e instanceof ErrorEvent)) return;
    const place = e.filename ? `${e.filename}:${e.lineno}:${e.colno}` : '';
    keep('error', e.error ?? e.message, place);
  });
  target.addEventListener('unhandledrejection', (e: Event) => keep('rejection', (e as PromiseRejectionEvent).reason, ''));
}
