/**
 * Progress reports and writing reminders (#357, D-182) – pure logic. Everything here is the device's only
 * (localStorage, as the sprints – D-155): the words written per day, the numbers at the last report and the
 * reminder's settings. Only the weekly report the team switches on goes into the project's chat (chat.ts).
 *
 *  - words per day: the net change of the script(s) written in, counted as a sprint counts (`measure` of
 *    sprint.ts): another project opened only takes a new base, a collaborator's changes are not counted;
 *  - the report: the script's numbers now and since the last report on this device, my writing (words per day,
 *    sprints) and the team's activity in the period (chat, notes, replies, tasks) from the project's data;
 *  - the reminder: on chosen days after a chosen time, when today's goal of words is not met – said once a day
 *    while the app runs (or at its start later that day); „Odložit“ = an hour later. Nothing outside the app.
 */
import { chatOf } from './chat';
import { formatEighths } from './schedule';
import type { SprintRecord } from './sprint';
import type { Project } from './types';

export const DAILY_KEY = 'aidraft.progress.daily';
export const SNAP_KEY = 'aidraft.progress.snap';
export const REMINDER_KEY = 'aidraft.progress.reminder';
export const REMINDER_STATE_KEY = 'aidraft.progress.reminderState';
export const DAYS_KEPT = 120;
export const SNAPS_MAX = 200;
export const SNOOZE_MS = 3600_000;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** A local day `YYYY-MM-DD`. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Midnight (local) starting the day of a time. */
export function dayStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

// ------------------------------------------------------------------ words per day

export interface DailyLog {
  /** Net words written per day. */
  days: Record<string, number>;
  /** The numbers counted from (the project's key – sprintKey – and its words); null = the next one only takes the base. */
  base: { key: string; words: number } | null;
}

export function parseDaily(raw: unknown): DailyLog {
  const out: DailyLog = { days: {}, base: null };
  if (!isObj(raw)) return out;
  if (isObj(raw.days)) {
    const list = Object.entries(raw.days).filter(([k, v]) => DAY_RE.test(k) && isInt(v, -1e7, 1e7)) as [string, number][];
    list.sort((a, b) => (a[0] < b[0] ? 1 : -1));
    for (const [k, v] of list.slice(0, DAYS_KEPT)) out.days[k] = v;
  }
  return out; // the base belongs to the run that took it (sprintKey is per run)
}

/** The numbers of the open project counted in: the change since the base is today's (another project = a new base). */
export function measureDaily(log: DailyLog, m: { key: string; words: number }, now: number): DailyLog {
  const b = log.base;
  if (!b || b.key !== m.key) return { ...log, base: { key: m.key, words: m.words } };
  if (b.words === m.words) return log;
  const day = dayKey(now);
  const days = { ...log.days, [day]: (log.days[day] ?? 0) + (m.words - b.words) };
  return { days, base: { key: m.key, words: m.words } };
}

/** A collaborator's changes (a merge, a version) are about to be applied: the next numbers only take the base. */
export const rebaseDaily = (log: DailyLog): DailyLog => (log.base ? { ...log, base: null } : log);

/** Words written today. */
export const wordsToday = (log: DailyLog, now: number): number => log.days[dayKey(now)] ?? 0;

/** Words written from `from` to `to` (whole days). */
export function wordsBetween(log: DailyLog, from: number, to: number): number {
  const a = dayKey(from);
  const b = dayKey(to);
  let n = 0;
  for (const [k, v] of Object.entries(log.days)) if (k >= a && k <= b) n += v;
  return n;
}

// ------------------------------------------------------------------ the numbers of the script at a report

export interface Snap {
  at: number;
  pages: number;
  scenes: number;
  words: number;
  /** Open ScriptNotes. */
  open: number;
}

export function parseSnaps(raw: unknown): Record<string, Snap> {
  const out: Record<string, Snap> = {};
  if (!isObj(raw)) return out;
  const list: [string, Snap][] = [];
  for (const [k, v] of Object.entries(raw)) {
    if (UNSAFE.has(k) || k.length > 600 || !isObj(v)) continue;
    if (![v.at, v.pages, v.scenes, v.words, v.open].every((x) => isInt(x, 0, 8.64e15))) continue;
    list.push([k, { at: v.at as number, pages: v.pages as number, scenes: v.scenes as number, words: v.words as number, open: v.open as number }]);
  }
  list.sort((a, b) => b[1].at - a[1].at);
  for (const [k, v] of list.slice(0, SNAPS_MAX)) out[k] = v;
  return out;
}

// ------------------------------------------------------------------ the report

export type Period = 'today' | 'week' | 'last7' | 'custom';
export const PERIOD_LABELS: Record<Period, string> = { today: 'Dnes', week: 'Tento týden', last7: 'Posledních 7 dní', custom: 'Vlastní období' };

/** From and to (Unix ms) of a period ending now. */
export function periodRange(p: Period, now: number, custom?: { from: number; to: number }): { from: number; to: number } {
  if (p === 'today') return { from: dayStart(now), to: now };
  if (p === 'last7') return { from: dayStart(now - 6 * 86400000), to: now };
  if (p === 'week') {
    const d = new Date(dayStart(now));
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return { from: d.getTime(), to: now };
  }
  return custom && custom.from <= custom.to ? custom : { from: dayStart(now), to: now };
}

export interface ReportInput {
  title: string;
  from: number;
  to: number;
  now: Snap;
  /** The numbers at the last report on this device (none = no comparison). */
  prev?: Snap;
  /** My writing on this device (none = the team's report only – the weekly one in the chat). */
  mine?: { daily: DailyLog; sprints: readonly SprintRecord[] };
  project: Project;
}

export interface TeamActivity {
  /** Messages in the chat by author (not deleted, not automatic). */
  chat: Map<string, number>;
  notes: number;
  replies: number;
  tasks: number;
}

const time = (iso: string): number => {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : -1;
};

/** What the team did in the project in the period (from its data – nothing is tracked for it). */
export function teamActivity(p: Project, from: number, to: number): TeamActivity {
  const inside = (t: number) => t >= from && t <= to;
  const chat = new Map<string, number>();
  for (const m of chatOf(p)) if (!m.del && m.k !== 'report' && inside(m.at)) chat.set(m.a || 'Anonym', (chat.get(m.a || 'Anonym') ?? 0) + 1);
  let notes = 0;
  let replies = 0;
  for (const n of p.notes) {
    if (inside(time(n.created))) notes++;
    for (const r of n.replies) if (inside(time(r.created))) replies++;
  }
  for (const b of p.beatBoard.beats) for (const c of b.comments) if (inside(time(c.created))) replies++;
  const tasks = (p.work?.tasks ?? []).filter((t) => inside(time(t.created))).length;
  return { chat, notes, replies, tasks };
}

const num = (n: number) => n.toLocaleString('cs-CZ');
const signed = (n: number) => (n > 0 ? `+${num(n)}` : n < 0 ? `−${num(-n)}` : '±0');
const date = (ms: number) => new Date(ms).toLocaleDateString('cs-CZ');
const plural = (n: number, one: string, few: string, many: string) => (Math.abs(n) === 1 ? one : Math.abs(n) >= 2 && Math.abs(n) <= 4 ? few : many);

function duration(ms: number): string {
  const m = Math.round(ms / 60000);
  return m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;
}

/** The report as text (Czech) – shown, copied and sent into the chat as it is. */
export function reportText(i: ReportInput): string {
  const lines: string[] = [];
  const same = dayKey(i.from) === dayKey(i.to);
  lines.push(`Přehled postupu – ${i.title || 'Bez názvu'} · ${same ? date(i.from) : `${date(i.from)} – ${date(i.to)}`}`);
  const n = i.now;
  let script = `Scénář: ${num(n.pages)} ${plural(n.pages, 'strana', 'strany', 'stran')} · ${num(n.scenes)} ${plural(n.scenes, 'scéna', 'scény', 'scén')} · ${num(n.words)} ${plural(n.words, 'slovo', 'slova', 'slov')}`;
  if (i.prev) script += ` (od přehledu ${date(i.prev.at)}: ${signed(n.pages - i.prev.pages)} str., ${signed(n.scenes - i.prev.scenes)} scén, ${signed(n.words - i.prev.words)} slov)`;
  lines.push(script);
  if (i.mine) {
    const words = wordsBetween(i.mine.daily, i.from, i.to);
    const sprints = i.mine.sprints.filter((s) => s.ended >= i.from && s.started <= i.to);
    const ms = sprints.reduce((a, s) => a + s.activeMs, 0);
    const eighths = sprints.reduce((a, s) => a + s.eighths, 0);
    let mine = `Moje psaní v tomto zařízení: ${signed(words)} ${plural(words, 'slovo', 'slova', 'slov')}`;
    if (sprints.length) mine += ` · ${sprints.length} ${plural(sprints.length, 'sprint', 'sprinty', 'sprintů')} (${duration(ms)}${eighths ? `, ${eighths > 0 ? '+' : '−'}${formatEighths(Math.abs(eighths))} str.` : ''})`;
    lines.push(mine);
  }
  const t = teamActivity(i.project, i.from, i.to);
  const people = [...t.chat].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'cs'));
  const total = people.reduce((a, x) => a + x[1], 0);
  const parts: string[] = [];
  parts.push(`zprávy v chatu ${num(total)}${people.length ? ` (${people.slice(0, 8).map(([who, c]) => `${who} ${c}`).join(', ')})` : ''}`);
  parts.push(`nové poznámky ${num(t.notes)}`);
  parts.push(`komentáře a odpovědi ${num(t.replies)}`);
  if (i.project.work) parts.push(`nové úkoly ${num(t.tasks)}`);
  lines.push(`Tým: ${parts.join(' · ')}`);
  lines.push(`Otevřené poznámky: ${num(n.open)}`);
  return lines.join('\n');
}

// ------------------------------------------------------------------ the reminder

export interface ReminderPrefs {
  on: boolean;
  /** Days of the week: 1 Monday … 7 Sunday. */
  days: number[];
  /** `HH:MM` (local). */
  time: string;
  /** Today's goal of words. */
  goal: number;
}
export const DEFAULT_REMINDER: ReminderPrefs = { on: false, days: [1, 2, 3, 4, 5], time: '18:00', goal: 500 };
export const GOAL_MAX = 50000;
export const DAY_NAMES = ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'];

export function parseReminder(raw: unknown): ReminderPrefs {
  if (!isObj(raw)) return { ...DEFAULT_REMINDER, days: [...DEFAULT_REMINDER.days] };
  const days = Array.isArray(raw.days) ? [...new Set(raw.days.filter((d): d is number => isInt(d, 1, 7)))].sort() : DEFAULT_REMINDER.days;
  const time = typeof raw.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(raw.time) ? raw.time : DEFAULT_REMINDER.time;
  const goal = isInt(raw.goal, 1, GOAL_MAX) ? raw.goal : DEFAULT_REMINDER.goal;
  return { on: raw.on === true, days: [...days], time, goal };
}

export interface ReminderState {
  /** The day it was last shown. */
  shown: string;
  /** Not before this time (Odložit). */
  snooze: number;
}

export function parseReminderState(raw: unknown): ReminderState {
  if (!isObj(raw)) return { shown: '', snooze: 0 };
  return { shown: typeof raw.shown === 'string' && DAY_RE.test(raw.shown) ? raw.shown : '', snooze: isInt(raw.snooze, 0, 8.64e15) ? raw.snooze : 0 };
}

/** Whether the reminder is due now: on, a chosen day, after the time, not shown today, not snoozed, the goal not met. */
export function reminderDue(now: number, prefs: ReminderPrefs, state: ReminderState, written: number): boolean {
  if (!prefs.on || written >= prefs.goal) return false;
  const d = new Date(now);
  const wd = ((d.getDay() + 6) % 7) + 1;
  if (!prefs.days.includes(wd)) return false;
  const [h, m] = prefs.time.split(':').map(Number);
  if (d.getHours() * 60 + d.getMinutes() < h * 60 + m) return false;
  if (state.snooze > now) return false;
  return state.shown !== dayKey(now) || state.snooze > 0;
}

/** The reminder shown now: today done (or a snooze used up). */
export const reminderShown = (now: number): ReminderState => ({ shown: dayKey(now), snooze: 0 });
/** Odložit: once more an hour later. */
export const reminderSnoozed = (now: number): ReminderState => ({ shown: dayKey(now), snooze: now + SNOOZE_MS });

export function reminderText(written: number, goal: number): string {
  return `Čas psát – dnes zatím ${num(Math.max(0, written))} / ${num(goal)} ${plural(goal, 'slovo', 'slova', 'slov')}.`;
}
