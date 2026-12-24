/**
 * Writing sprints (#300) – pure logic: a sprint on time (15 / 25 / 45 min or own) or on a number of words,
 * paused / resumed / stopped, its words written and pages added, and the history of finished sprints.
 * Kept on this device only (localStorage, as the device preferences D-067) – never in a project, never synced.
 *
 * Words and pages are counted as the net change of the script(s) written in during the sprint: every
 * measurement adds the change since the previous one of the same project; another project opened (or the
 * app started again) only takes a new base, so switching projects never counts a whole script as written.
 * While paused nothing is counted (the base follows the script).
 * Time is wall-clock time minus pauses; the time the app was not running counts as a pause (`wake`).
 */
import { clipText } from './shorttext';
import { toCsv } from './csv';
import { formatEighths } from './schedule';
import { RUN_RE } from './windows';

export type SprintGoal = { kind: 'time'; minutes: number } | { kind: 'words'; words: number };
/** How a sprint ended: its time ran out, its words were reached, or it was stopped. */
export type SprintEnd = 'time' | 'words' | 'stopped';

/** What a measurement of the open project says (eighths of a page – the schedule's unit). */
export interface Measure {
  /** Which project (any key that changes when another project is opened). */
  key: string;
  title: string;
  words: number;
  eighths: number;
  /** The page layout the eighths are of (size, margins, line spacing); another one = no pages written. */
  layout?: string;
  /** Where the project is kept (its file, its Drive file) – the same after a restart; none = not saved (#532). */
  place?: string;
  /** The sample shown until a project is opened: never the project of a sprint left before a restart. */
  sample?: boolean;
}

/** The measurement counted from. */
export interface Base {
  key: string;
  words: number;
  eighths: number;
  layout: string;
}

export interface ActiveSprint {
  id: string;
  goal: SprintGoal;
  started: number;
  /** Paused time before the current pause (ms). */
  pausedMs: number;
  /** Since when it is paused; null = running. */
  pausedAt: number | null;
  /** The last time the app was running with this sprint (a later gap is a pause – `wake`). */
  seen: number;
  /** Net words / eighths of a page written so far. */
  words: number;
  eighths: number;
  /** The last measurement counted from; null = the next one only takes the base. */
  base: Base | null;
  title: string;
  /** The place of the project it counts in (`Measure.place`); '' = not saved – known by its title (#532). */
  place: string;
  /**
   * The run of the desktop app (one process) its window was in, when known (#532): a sprint of an earlier run is
   * left by a window that can't be running any more – the app crashed.
   */
  run?: string;
  /** Who began it (`personSlot`, #606): its record goes to their history; missing = an older app's, whoever ends it. */
  who?: string;
}


export interface SprintRecord {
  id: string;
  goal: SprintGoal;
  started: number;
  ended: number;
  /** Writing time without pauses (ms). */
  activeMs: number;
  words: number;
  eighths: number;
  end: SprintEnd;
  title: string;
}

export const PRESETS = [15, 25, 45] as const;
export const MINUTES_MAX = 240;
export const WORDS_MAX = 50000;
export const HISTORY_MAX = 500;
/** A gap longer than this without the app running (closed, asleep) is a pause. */
export const WAKE_GAP_MS = 15000;
/**
 * While the app runs: a gap between two ticks longer than this (the computer slept) is a pause. Longer than
 * the once-a-minute timers of a hidden window, so a minimized app never pauses by itself.
 */
export const SLEEP_GAP_MS = 3 * 60000;
/** Ctrl/⌘+Shift+G – the „Psací sprint“ dialog. */
export const SPRINT_KEY = 'Ctrl+Shift+G';

const MIN = 60000;

/** Whole number within [min, max] from what the user typed; null = not one. */
function parseCount(raw: string, min: number, max: number): number | null {
  const t = raw.replace(/[\s\u00A0]/g, '');
  if (!/^\d{1,6}$/.test(t)) return null;
  const n = Number(t);
  return n >= min && n <= max ? n : null;
}
export const parseMinutes = (raw: string) => parseCount(raw, 1, MINUTES_MAX);
export const parseWords = (raw: string) => parseCount(raw, 1, WORDS_MAX);

/** The script's length in eighths of a page from its pagination (the last page by its lines used). */
export function pagesInEighths(pag: { pageCount: number; lastUsed: number; linesPerPage: number }): number {
  if (!(pag.linesPerPage > 0)) return 0;
  return Math.max(0, pag.pageCount - 1) * 8 + Math.round((Math.max(0, pag.lastUsed) * 8) / pag.linesPerPage);
}

export function startSprint(goal: SprintGoal, now: number, at: Measure | null, id: string): ActiveSprint {
  return { id, goal, started: now, pausedMs: 0, pausedAt: null, seen: now, words: 0, eighths: 0, base: at ? baseOf(at) : null, title: at?.title ?? '', place: at?.place ?? '' };
}

function durationMs(goal: SprintGoal): number | null {
  return goal.kind === 'time' ? goal.minutes * MIN : null;
}

/** Writing time so far, without pauses (a time sprint never more than its length). */
export function activeMs(s: ActiveSprint, now: number): number {
  const t = Math.max(0, (s.pausedAt ?? Math.max(now, s.started)) - s.started - s.pausedMs);
  const d = durationMs(s.goal);
  return d === null ? t : Math.min(t, d);
}

/** Time left of a time sprint; null = a sprint on words. */
export function remainingMs(s: ActiveSprint, now: number): number | null {
  const d = durationMs(s.goal);
  return d === null ? null : Math.max(0, d - activeMs(s, now));
}

export function pause(s: ActiveSprint, now: number): ActiveSprint {
  return s.pausedAt !== null ? s : { ...s, pausedAt: Math.max(now, s.started), seen: now };
}

export function resume(s: ActiveSprint, now: number): ActiveSprint {
  if (s.pausedAt === null) return s;
  return { ...s, pausedMs: s.pausedMs + Math.max(0, now - s.pausedAt), pausedAt: null, seen: now };
}

/** The app runs with the sprint at `now`. */
export function touch(s: ActiveSprint, now: number): ActiveSprint {
  return { ...s, seen: now };
}

/**
 * The app runs again after a gap (started again, woke up): a running sprint not seen for longer than
 * WAKE_GAP_MS is paused since it was last seen – that time is no writing time. `slept` = it was paused now.
 */
export function wake(s: ActiveSprint, now: number, gap = WAKE_GAP_MS): { sprint: ActiveSprint; slept: boolean } {
  if (s.pausedAt !== null || now - s.seen <= gap) return { sprint: { ...s, seen: Math.max(s.seen, now) }, slept: false };
  return { sprint: { ...s, pausedAt: Math.max(s.seen, s.started), seen: now }, slept: true };
}

const baseOf = (m: Measure): Base => ({ key: m.key, words: m.words, eighths: m.eighths, layout: m.layout ?? '' });
const sameBase = (b: Base | null, m: Measure) => !!b && b.key === m.key && b.words === m.words && b.eighths === m.eighths && b.layout === (m.layout ?? '');

/**
 * A measurement of the open project: the change since the previous one of the same project is added;
 * another project (or none counted from yet), or any change while paused, only becomes the base. Pages of
 * another page layout (a target fitted, another paper size – D-148) are no pages written: only words count.
 * Same object back = nothing changed.
 */
export function measure(s: ActiveSprint, m: Measure): ActiveSprint {
  const b = s.base;
  const title = m.title || s.title;
  const place = m.place ?? '';
  const same = sameBase(b, m) && title === s.title && place === s.place;
  // Paused: what changes meanwhile is no writing of the sprint – only the base follows.
  if (s.pausedAt !== null || !b || b.key !== m.key) return same ? s : { ...s, base: baseOf(m), title, place };
  if (same) return s;
  const pages = b.layout === (m.layout ?? '') ? m.eighths - b.eighths : 0;
  return { ...s, words: s.words + (m.words - b.words), eighths: s.eighths + pages, base: baseOf(m), title, place };
}

/**
 * Whether the measured project is the one the sprint counts in, also after a restart (#532): the same place,
 * or – not saved – the same title; never the sample shown at a start.
 */
export function sprintIn(s: ActiveSprint, m: Measure): boolean {
  if (m.sample) return false;
  return s.place ? s.place === (m.place ?? '') : !m.place && !!m.title && m.title === s.title;
}

/** Takes the numbers as the new base without counting them (a collaborator's changes arrived). */
export function rebase(s: ActiveSprint, m: Measure): ActiveSprint {
  return sameBase(s.base, m) && (!m.title || m.title === s.title) ? s : { ...s, base: baseOf(m), title: m.title || s.title };
}

/** Why the sprint is over by itself now (its time, its words); null = it goes on. */
export function dueEnd(s: ActiveSprint, now: number): SprintEnd | null {
  if (s.goal.kind === 'time') return remainingMs(s, now) === 0 ? 'time' : null;
  return s.words >= s.goal.words ? 'words' : null;
}

/** The finished sprint (a time sprint over by its time ends at the moment its time ran out). */
export function finish(s: ActiveSprint, now: number, end: SprintEnd): SprintRecord {
  const active = activeMs(s, now);
  let ended = s.pausedAt ?? now;
  const d = durationMs(s.goal);
  // Its time ran out (also while it was paused after that – the app closed, a late pause): its end.
  if (d !== null && active >= d) ended = Math.min(ended, s.started + s.pausedMs + d);
  return { id: s.id, goal: s.goal, started: s.started, ended: Math.max(ended, s.started), activeMs: active, words: s.words, eighths: s.eighths, end, title: s.title };
}

/** Newest first, at most HISTORY_MAX, one record per sprint (another window may have added it already). */
export function addRecord(history: SprintRecord[], r: SprintRecord): SprintRecord[] {
  return [r, ...history.filter((x) => x.id !== r.id)].slice(0, HISTORY_MAX);
}

export interface Totals {
  sprints: number;
  words: number;
  activeMs: number;
  /** Words per hour of writing time (0 without any). */
  perHour: number;
}
export function totals(history: SprintRecord[]): Totals {
  let words = 0;
  let ms = 0;
  for (const r of history) {
    words += r.words;
    ms += r.activeMs;
  }
  return { sprints: history.length, words, activeMs: ms, perHour: ms >= MIN ? Math.round((words * 3600000) / ms) : 0 };
}

// ------------------------------------------------------------------ stored values (untrusted)

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min = -1e9, max = 1e9): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 8.64e15;
const str = (v: unknown, max = 300) => (typeof v === 'string' ? clipText(v, max) : '');

function parseGoal(v: unknown): SprintGoal | null {
  if (!isObj(v)) return null;
  if (v.kind === 'time' && isInt(v.minutes, 1, MINUTES_MAX)) return { kind: 'time', minutes: v.minutes };
  if (v.kind === 'words' && isInt(v.words, 1, WORDS_MAX)) return { kind: 'words', words: v.words };
  return null;
}

/** A stored running sprint (another / older app version may have written anything); null = none valid. */
export function parseActive(raw: string | null): ActiveSprint | null {
  if (!raw) return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObj(v)) return null;
  const goal = parseGoal(v.goal);
  if (!goal || typeof v.id !== 'string' || !v.id || !isTime(v.started) || !isTime(v.pausedMs) || !isTime(v.seen)) return null;
  if (v.pausedAt !== null && !isTime(v.pausedAt)) return null;
  if (!isInt(v.words) || !isInt(v.eighths)) return null;
  let base: ActiveSprint['base'] = null;
  if (isObj(v.base) && typeof v.base.key === 'string' && isInt(v.base.words, 0) && isInt(v.base.eighths, 0)) base = { key: v.base.key, words: v.base.words, eighths: v.base.eighths, layout: str(v.base.layout, 500) };
  return { id: v.id.slice(0, 64), goal, started: v.started, pausedMs: v.pausedMs, pausedAt: v.pausedAt as number | null, seen: v.seen, words: v.words, eighths: v.eighths, base, title: str(v.title), place: str(v.place, 2000), ...(typeof v.run === 'string' && RUN_RE.test(v.run) ? { run: v.run } : {}), ...(typeof v.who === 'string' && v.who.length <= 200 ? { who: v.who } : {}) };
}

function parseRecord(v: unknown): SprintRecord | null {
  if (!isObj(v)) return null;
  const goal = parseGoal(v.goal);
  if (!goal || typeof v.id !== 'string' || !v.id || !isTime(v.started) || !isTime(v.ended) || !isTime(v.activeMs)) return null;
  if (!isInt(v.words) || !isInt(v.eighths)) return null;
  const end: SprintEnd = v.end === 'time' || v.end === 'words' ? v.end : 'stopped';
  return { id: v.id.slice(0, 64), goal, started: v.started, ended: v.ended, activeMs: v.activeMs, words: v.words, eighths: v.eighths, end, title: str(v.title) };
}

/** The stored history: the valid records (newest first as stored), at most HISTORY_MAX. */
export function parseHistory(raw: string | null): SprintRecord[] {
  if (!raw) return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(v)) return [];
  const out: SprintRecord[] = [];
  const ids = new Set<string>();
  for (const x of v) {
    const r = parseRecord(x);
    if (r && !ids.has(r.id)) {
      ids.add(r.id);
      out.push(r);
    }
    if (out.length >= HISTORY_MAX) break;
  }
  return out;
}

/** The last goal chosen (offered again); a time preset by default. */
export function parseLastGoal(raw: string | null): SprintGoal {
  try {
    return parseGoal(JSON.parse(raw ?? '')) ?? { kind: 'time', minutes: 25 };
  } catch {
    return { kind: 'time', minutes: 25 };
  }
}

// ------------------------------------------------------------------ texts

/** 65 000 ms → "1:05", 3 723 000 → "1:02:03". */
export function clock(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = String(t % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

/** "+312", "−5", "0" (a real minus sign). */
export function signed(n: number): string {
  return n > 0 ? `+${n.toLocaleString('cs-CZ')}` : n < 0 ? `−${Math.abs(n).toLocaleString('cs-CZ')}` : '0';
}

export function wordsWord(n: number): string {
  const a = Math.abs(n);
  return a === 1 ? 'slovo' : a >= 2 && a <= 4 ? 'slova' : 'slov';
}

/** Eighths of a page added: "+3/8 strany", "−1 strany", "+1 2/8 strany", "0 stran". */
export function pagesText(eighths: number): string {
  if (eighths === 0) return '0 stran';
  const sign = eighths > 0 ? '+' : '−';
  const a = Math.abs(eighths);
  const whole = a / 8;
  const word = a % 8 ? 'strany' : whole === 1 ? 'strana' : whole <= 4 ? 'strany' : 'stran';
  return `${sign}${formatEighths(a)} ${word}`;
}

export function goalText(g: SprintGoal): string {
  return g.kind === 'time' ? `${g.minutes} min` : `${g.words.toLocaleString('cs-CZ')} ${wordsWord(g.words)}`;
}

const END_TEXT: Record<SprintEnd, string> = { time: 'čas vypršel', words: 'cíl splněn', stopped: 'ukončeno' };
export function endText(e: SprintEnd): string {
  return END_TEXT[e];
}

/** The summary of a finished sprint: "+312 slov · +3/8 strany · 25:00 · cíl splněn". */
export function summaryText(r: SprintRecord): string {
  return `${signed(r.words)} ${wordsWord(r.words)} · ${pagesText(r.eighths)} · ${clock(r.activeMs)} · ${endText(r.end)}`;
}

/** The status bar while a sprint runs: "⏱ 12:34 · +120 slov", "⏸ 3:10 · +40 / 500 slov". */
export function statusText(s: ActiveSprint, now: number): string {
  const icon = s.pausedAt !== null ? '⏸' : '⏱';
  const rem = remainingMs(s, now);
  const time = clock(rem ?? activeMs(s, now));
  const words = s.goal.kind === 'words' ? `${signed(s.words)} / ${s.goal.words.toLocaleString('cs-CZ')} slov` : `${signed(s.words)} ${wordsWord(s.words)}`;
  return `${icon} ${time} · ${words}`;
}

const pad = (n: number) => String(n).padStart(2, '0');
/** Local "21. 12. 2026 14:05". */
export function dateText(t: number): string {
  const d = new Date(t);
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The history as CSV for Excel (D-124 format). */
export function historyCsv(history: SprintRecord[]): string {
  const rows: (string | number)[][] = [['Začátek', 'Cíl', 'Čas psaní (min)', 'Slova', 'Strany (osminy)', 'Konec', 'Projekt']];
  for (const r of history) rows.push([dateText(r.started), goalText(r.goal), Math.round(r.activeMs / 6000) / 10, r.words, r.eighths, endText(r.end), r.title]);
  return toCsv(rows);
}
