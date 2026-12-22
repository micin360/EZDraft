/**
 * Assignments, statuses and tasks (#348, D-174) – pure logic (no DOM, testable in Node): people and „mine“,
 * statuses, marks of the script, scenes, cards, acts and sequences, tasks, filters and the history of
 * Zpět / Znovu of the project's section. The data and its validation are in workdata.ts.
 *
 * History of the section (`Project.work`): it is flattened into entries – a status, a mark, a task each and
 * the order of statuses and of tasks. A step remembers only the entries it changed; it is undone only where
 * every entry still has the step's value (all or nothing, D-140); an order is rebased onto a collaborator's
 * additions / removals. The steps go into the editor's history (its sides, as the colours' – D-147).
 * Marks of cards, acts and sequences live on the Beat Board's canvas and use its own history (boardhistory.ts).
 */
import { stableStringify } from './cloud/engine';
import { rebaseOrder } from './shots';
import { hasOwn, uid, type BeatBoardData, type Project } from './types';
import {
  cleanDue,
  cleanMark,
  cleanPerson,
  cleanPersonName,
  cleanStatus,
  cleanTask,
  cleanTaskText,
  markOf,
  sceneKey,
  SCRIPT_KEY,
  WORK_STATUSES_MAX,
  WORK_TASKS_MAX,
  workPartial,
  boardWorkPartial,
  type ProjectWork,
  type WorkMark,
  type WorkPerson,
  type WorkRef,
  type WorkStatus,
  type WorkTask,
} from './workdata';

const EMPTY: ProjectWork = Object.freeze({ statuses: [], marks: {}, tasks: [] }) as unknown as ProjectWork;

/** The project's section; an empty one (read-only) when unknown. */
export const workOf = (p: Pick<Project, 'work'>): ProjectWork => p.work ?? EMPTY;

/** The project's section, made known when it was unknown (a file from before it – as research, D-149). */
export function ensureWork(p: Project): ProjectWork {
  if (!p.work) {
    p.work = { statuses: [], marks: {}, tasks: [] };
    workPartial.add(p);
  }
  return p.work;
}

// ------------------------------------------------------------------ people

/** A name compared: NFC, one space, lower case (Czech rules). */
const nameKey = (n: string): string => n.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('cs');

/**
 * The same person: by the account when both have one (two people of one name stay two, a renamed one stays
 * one), else by the name.
 */
export function samePerson(a: WorkPerson | undefined, b: WorkPerson | undefined): boolean {
  if (!a || !b) return false;
  if (a.u && b.u) return a.u === b.u;
  return !!a.n && nameKey(a.n) === nameKey(b.n);
}

/** A person as it goes on a record: the name (cleaned) and the uid when signed in; null = no name. */
export function personOf(name: string, uidOfAccount?: string | null): WorkPerson | null {
  return cleanPerson({ n: name, u: uidOfAccount ?? undefined });
}

/** A key that identifies a person in lists and highlights (`u:<uid>` or `n:<name>`). */
export const personKey = (p: WorkPerson): string => (p.u ? `u:${p.u}` : `n:${nameKey(p.n)}`);

/** Up to two initials of a name (for the chips on cards and scenes). */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  const first = (w: string) => Array.from(w)[0] ?? '';
  const s = words.length >= 2 ? first(words[0]) + first(words[words.length - 1]) : Array.from(words[0] ?? '').slice(0, 2).join('');
  return s.toLocaleUpperCase('cs');
}

/**
 * The people to offer when assigning: me first, then those connected now, then everyone already assigned
 * in the project, then the authors of notes and comments – each person once (the first record of them wins,
 * an account-known one replaces a name-only one). `extra` = a later source (e.g. the project's people, #347).
 */
export function knownPeople(p: Project, me: WorkPerson | null, sources: readonly (readonly WorkPerson[])[] = []): WorkPerson[] {
  const out: WorkPerson[] = [];
  const add = (x: WorkPerson | null | undefined) => {
    if (!x || !x.n) return;
    const i = out.findIndex((y) => samePerson(x, y) || (!!x.u !== !!y.u && nameKey(x.n) === nameKey(y.n)));
    if (i < 0) out.push(x);
    else if (x.u && !out[i].u) out[i] = x;
  };
  add(me);
  for (const list of sources) for (const x of list) add(cleanPerson(x));
  const w = workOf(p);
  for (const m of Object.values(w.marks)) add(m.a);
  for (const m of Object.values(p.beatBoard.canvas.work ?? {})) add(m.a);
  for (const t of w.tasks) add(t.a);
  const named = (n: string | undefined) => add(n ? cleanPerson({ n }) : null);
  for (const n of p.notes) {
    named(n.author);
    for (const r of n.replies) named(r.author);
  }
  for (const b of p.beatBoard.beats) for (const c of b.comments) named(c.author);
  return out;
}

/** Whether a person is me (`me` null = no name set and not signed in: nothing is mine). */
export const isMine = (a: WorkPerson | undefined, me: WorkPerson | null): boolean => !!me && samePerson(a, me);

// ------------------------------------------------------------------ statuses

/**
 * Statuses offered when the project has none yet (written only when used). Each has its own fixed id: two
 * devices adding them at the same time (a shared project, two copies of a file) write the same items – never
 * each one twice, and a status picked on either device stays picked (#348).
 */
export const SUGGESTED_STATUSES: readonly { id: string; name: string; color: string }[] = [
  { id: 'st-sug-wip', name: 'Rozpracováno', color: '#f5a524' },
  { id: 'st-sug-review', name: 'K revizi', color: '#3e8ef7' },
  { id: 'st-sug-done', name: 'Hotovo', color: '#2fbf71' },
];

/** Colours offered for a new status, in turn. */
export const STATUS_COLORS: readonly string[] = ['#f5a524', '#3e8ef7', '#2fbf71', '#e5484d', '#b18cf0', '#2ec4b6', '#9a9ca8', '#f76b15'];

/** The status a mark names, when it exists (a deleted one is shown as nothing). */
export function statusOf(w: ProjectWork, id: string | undefined): WorkStatus | undefined {
  return id ? w.statuses.find((s) => s.id === id) : undefined;
}

/** A status' name as shown (an empty name = „Bez názvu“). */
export const statusName = (s: WorkStatus): string => s.name || 'Bez názvu';

// ------------------------------------------------------------------ marks

/** The mark of the script / a scene (project section). */
export const scriptMark = (p: Pick<Project, 'work'>): WorkMark | undefined => markOf(p.work?.marks, SCRIPT_KEY);
export const sceneMark = (p: Pick<Project, 'work'>, sceneId: string): WorkMark | undefined => markOf(p.work?.marks, sceneKey(sceneId));

/** The mark of a card / act / sequence (canvas). */
export const boardMark = (b: BeatBoardData, key: string): WorkMark | undefined => markOf(b.canvas.work, key);

/** A mark changed by `fn`; null = empty (the record goes). */
function editedMark(before: WorkMark | undefined, fn: (m: WorkMark) => void): WorkMark | null {
  const m: WorkMark = before ? { ...before, a: before.a && { ...before.a } } : {};
  fn(m);
  return cleanMark(m);
}

/** What a mark edit does: set the person (null = nobody) and / or the status ('' = none). */
export interface MarkPatch {
  a?: WorkPerson | null;
  s?: string;
}

const patchMark = (patch: MarkPatch) => (m: WorkMark) => {
  if (patch.a !== undefined) {
    if (patch.a) m.a = patch.a;
    else delete m.a;
  }
  if (patch.s !== undefined) {
    if (patch.s) m.s = patch.s;
    else delete m.s;
  }
};

/** Writes a mark into a record of marks; false = nothing changed. */
function writeMark(marks: Record<string, WorkMark>, key: string, patch: MarkPatch): boolean {
  const before = markOf(marks, key);
  const next = editedMark(before, patchMark(patch));
  if (stableStringify(next) === stableStringify(before ?? null)) return false;
  if (next) marks[key] = next;
  else delete marks[key];
  return true;
}

/** Sets the mark of the script / scene `key` (SCRIPT_KEY or sceneKey(id)) in the project's section. */
export function setWorkMark(w: ProjectWork, key: string, patch: MarkPatch): boolean {
  return writeMark(w.marks, key, patch);
}

/** Sets the mark of a card / act / sequence on the canvas (the board's history records it). */
export function setBoardMark(b: BeatBoardData, key: string, patch: MarkPatch): boolean {
  const had = !!b.canvas.work;
  const marks = b.canvas.work ?? {};
  if (!writeMark(marks, key, patch)) return false;
  if (!had) {
    b.canvas.work = marks;
    boardWorkPartial.add(marks);
  }
  return true;
}

// ------------------------------------------------------------------ statuses edits

/** Adds a status (a name and a colour; `id` = a suggested status' own); its id, or '' when the list is full. */
export function addStatus(w: ProjectWork, name: string, color: string, id = 'st' + uid()): string {
  if (w.statuses.length >= WORK_STATUSES_MAX) return '';
  const s = cleanStatus({ id, name, color });
  if (!s) return '';
  w.statuses.push(s);
  return s.id;
}

/**
 * Adds the suggested statuses (in their order) to a project without any; false = none added. A menu or the
 * dialog opened before a collaborator added statuses adds nothing (never the suggestions twice).
 */
export function addSuggestedStatuses(w: ProjectWork): boolean {
  if (w.statuses.length) return false;
  return SUGGESTED_STATUSES.map((s) => addStatus(w, s.name, s.color, s.id)).some(Boolean);
}

/** A suggested status (picked in a menu): its own id – the one already in the project, else added. */
function addSuggested(w: ProjectWork, c: { name: string; color: string }): string {
  const sug = SUGGESTED_STATUSES.find((s) => s.name === c.name && s.color === c.color);
  if (sug && w.statuses.some((s) => s.id === sug.id)) return sug.id;
  return addStatus(w, c.name, c.color, sug?.id);
}

/** A status picked in a menu: an existing id ('' = none), or a suggested one to add first. */
export type StatusChoice = string | { name: string; color: string };

/** The id of a picked status – a suggested one is added (in the same edit as the mark: one Zpět step); '' = none or full. */
export function pickStatus(w: ProjectWork, c: StatusChoice): string {
  return typeof c === 'string' ? c : addSuggested(w, c);
}

export function editStatus(w: ProjectWork, id: string, patch: { name?: string; color?: string }): boolean {
  const i = w.statuses.findIndex((s) => s.id === id);
  if (i < 0) return false;
  const next = cleanStatus({ ...w.statuses[i], ...patch });
  if (!next || stableStringify(next) === stableStringify(w.statuses[i])) return false;
  w.statuses[i] = next;
  return true;
}

/** Moves a status by `d` places; false = it can't go further. */
export function moveStatus(w: ProjectWork, id: string, d: -1 | 1): boolean {
  const i = w.statuses.findIndex((s) => s.id === id);
  const j = i + d;
  if (i < 0 || j < 0 || j >= w.statuses.length) return false;
  const [s] = w.statuses.splice(i, 1);
  w.statuses.splice(j, 0, s);
  return true;
}

/** Removes a status. Marks keep its id (shown as nothing; Zpět brings the status back). */
export function deleteStatus(w: ProjectWork, id: string): boolean {
  const n = w.statuses.length;
  w.statuses = w.statuses.filter((s) => s.id !== id);
  return w.statuses.length !== n;
}

/** How many marks use a status (the script, scenes, cards, acts and sequences). */
export function statusUses(p: Project, id: string): number {
  let n = 0;
  for (const m of Object.values(workOf(p).marks)) if (m.s === id) n++;
  for (const m of Object.values(p.beatBoard.canvas.work ?? {})) if (m.s === id) n++;
  return n;
}

// ------------------------------------------------------------------ tasks

export interface TaskInit {
  text: string;
  a?: WorkPerson | null;
  due?: string;
  ref?: WorkRef | null;
  by?: string;
  now?: string;
}

/** Adds a task (first in the list); its id, or '' when there is no text or the list is full. */
export function addTask(w: ProjectWork, init: TaskInit): string {
  if (w.tasks.length >= WORK_TASKS_MAX) return '';
  const t = cleanTask({ id: 't' + uid(), text: init.text, a: init.a ?? undefined, due: init.due, ref: init.ref ?? undefined, by: init.by, created: init.now ?? new Date().toISOString() });
  if (!t || !t.text) return '';
  w.tasks.unshift(t);
  return t.id;
}

export interface TaskPatch {
  text?: string;
  done?: boolean;
  a?: WorkPerson | null;
  due?: string;
  ref?: WorkRef | null;
}

/** Edits a task; false = nothing changed (or an empty text – a task without text is deleted instead). */
export function editTask(w: ProjectWork, id: string, patch: TaskPatch): boolean {
  const i = w.tasks.findIndex((t) => t.id === id);
  if (i < 0) return false;
  const t: Record<string, unknown> = { ...w.tasks[i] };
  if (patch.text !== undefined) {
    const text = cleanTaskText(patch.text);
    if (!text) return false;
    t.text = text;
  }
  if (patch.done !== undefined) t.done = patch.done || undefined;
  if (patch.a !== undefined) t.a = patch.a ?? undefined;
  if (patch.due !== undefined) t.due = cleanDue(patch.due) || undefined;
  if (patch.ref !== undefined) t.ref = patch.ref ?? undefined;
  const next = cleanTask(t);
  if (!next || stableStringify(next) === stableStringify(w.tasks[i])) return false;
  w.tasks[i] = next;
  return true;
}

export function deleteTask(w: ProjectWork, id: string): boolean {
  const n = w.tasks.length;
  w.tasks = w.tasks.filter((t) => t.id !== id);
  return w.tasks.length !== n;
}

/** Moves a task by `d` places. */
export function moveTask(w: ProjectWork, id: string, d: -1 | 1): boolean {
  const i = w.tasks.findIndex((t) => t.id === id);
  const j = i + d;
  if (i < 0 || j < 0 || j >= w.tasks.length) return false;
  const [t] = w.tasks.splice(i, 1);
  w.tasks.splice(j, 0, t);
  return true;
}

export type TaskFilter = 'all' | 'mine' | 'open' | 'done';

/** The tasks a filter shows, in the list's order. */
export function filterTasks(tasks: readonly WorkTask[], f: TaskFilter, me: WorkPerson | null): WorkTask[] {
  if (f === 'mine') return tasks.filter((t) => isMine(t.a, me));
  if (f === 'open') return tasks.filter((t) => !t.done);
  if (f === 'done') return tasks.filter((t) => t.done);
  return [...tasks];
}

/** A due date for people (`d. m. yyyy`); past and not done = overdue. */
export function dueLabel(due: string): string {
  const [y, m, d] = due.split('-').map(Number);
  return `${d}. ${m}. ${y}`;
}
export const overdue = (t: WorkTask, today: string): boolean => !t.done && !!t.due && t.due < today;

/** Today as `YYYY-MM-DD` in local time. */
export function todayIso(now = new Date()): string {
  const z = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${z(now.getMonth() + 1)}-${z(now.getDate())}`;
}

// ------------------------------------------------------------------ filters

/** A filter by status: '' = all, '-' = without a status, else a status id. */
export type StatusFilter = string;

/** Whether a mark passes a status filter (a deleted status counts as none). */
export function passesStatus(w: ProjectWork, m: WorkMark | undefined, f: StatusFilter): boolean {
  if (!f) return true;
  const s = statusOf(w, m?.s);
  return f === '-' ? !s : s?.id === f;
}

// ------------------------------------------------------------------ history of the project's section

type Change = Map<string, string | undefined>;
/** One step of the section: the entries it changed, before and after. */
export interface WorkStep {
  before: Change;
  after: Change;
}

const ORDER_KEYS = new Set(['so', 'to']);

/** The section as entries: `st:<id>`, `mk:<key>`, `tk:<id>` (JSON) and the orders `so` / `to` (ids). */
export function workEntries(w: ProjectWork): Map<string, string> {
  const e = new Map<string, string>();
  for (const s of w.statuses) e.set(`st:${s.id}`, stableStringify(s));
  e.set('so', JSON.stringify(w.statuses.map((s) => s.id)));
  for (const [k, m] of Object.entries(w.marks)) e.set(`mk:${k}`, stableStringify(m));
  for (const t of w.tasks) e.set(`tk:${t.id}`, stableStringify(t));
  e.set('to', JSON.stringify(w.tasks.map((t) => t.id)));
  return e;
}

/** The step between two states of the section; null = nothing changed. */
export function workStep(before: Map<string, string>, after: Map<string, string>): WorkStep | null {
  const step: WorkStep = { before: new Map(), after: new Map() };
  for (const k of new Set([...before.keys(), ...after.keys()])) {
    if (before.get(k) === after.get(k)) continue;
    step.before.set(k, before.get(k));
    step.after.set(k, after.get(k));
  }
  return step.after.size ? step : null;
}

/** Runs an edit of the section and returns its step (null = nothing changed – nothing to record). */
export function editWork(p: Project, fn: (w: ProjectWork) => unknown): WorkStep | null {
  const w = ensureWork(p);
  const before = workEntries(w);
  fn(w);
  return workStep(before, workEntries(w));
}

const ids = (v: string | undefined): string[] => (v ? (JSON.parse(v) as string[]) : []);

/**
 * Undoes (`undo`) or redoes a step: 'applied'; 'noop' = already so; 'skipped' = an entry changed meanwhile
 * (a collaborator) – nothing is changed (all or nothing, D-140).
 */
export function applyWorkStep(p: Project, step: WorkStep, dir: 'undo' | 'redo'): 'applied' | 'noop' | 'skipped' {
  const w = ensureWork(p);
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = workEntries(w);
  const set = new Map<string, string | undefined>();
  let changes = false;
  for (const [k, v] of to) {
    if (ORDER_KEYS.has(k)) continue;
    if (cur.get(k) === v) continue;
    if (cur.get(k) !== from.get(k)) return 'skipped';
    set.set(k, v);
    changes = true;
  }
  const orders = new Map<string, string[]>();
  for (const k of ORDER_KEYS) {
    if (!to.has(k)) continue;
    const want = ids(to.get(k));
    const now = ids(cur.get(k));
    // Items added or removed by this step's other entries are taken into the order below.
    const next = rebaseOrder(ids(from.get(k)), want, now);
    if (!next) return 'skipped';
    orders.set(k, next);
    if (next.join('\n') !== now.join('\n')) changes = true;
  }
  if (!changes) return 'noop';
  for (const [k, v] of set) {
    const i = k.indexOf(':');
    const kind = k.slice(0, i);
    const id = k.slice(i + 1);
    if (kind === 'mk') {
      if (v === undefined) delete w.marks[id];
      else if (!hasOwn(Object.prototype, id)) w.marks[id] = JSON.parse(v) as WorkMark;
    } else if (kind === 'st') {
      // In place (a renamed or recoloured status keeps its position – the step has no order then).
      const at = w.statuses.findIndex((s) => s.id === id);
      if (v === undefined) {
        if (at >= 0) w.statuses.splice(at, 1);
      } else if (at >= 0) w.statuses[at] = JSON.parse(v) as WorkStatus;
      else w.statuses.push(JSON.parse(v) as WorkStatus);
    } else if (kind === 'tk') {
      const at = w.tasks.findIndex((t) => t.id === id);
      if (v === undefined) {
        if (at >= 0) w.tasks.splice(at, 1);
      } else if (at >= 0) w.tasks[at] = JSON.parse(v) as WorkTask;
      else w.tasks.push(JSON.parse(v) as WorkTask);
    }
  }
  const reorder = <T extends { id: string }>(list: T[], order: string[] | undefined): T[] => {
    if (!order) return list;
    const rank = new Map(order.map((id, i) => [id, i]));
    return [...list].sort((a, b) => (rank.get(a.id) ?? order.length) - (rank.get(b.id) ?? order.length));
  };
  w.statuses = reorder(w.statuses, orders.get('so'));
  w.tasks = reorder(w.tasks, orders.get('to'));
  return 'applied';
}

/** The name of the author as a task's `by` (cleaned; '' = none). */
export const byName = (name: string): string => cleanPersonName(name);
