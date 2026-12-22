/**
 * Assignments, statuses and tasks (#348, D-174) – the data and its validation. Pure (no DOM), imports nothing
 * of the app but the short-text rules, so `types.ts` can use it while normalising a project.
 *
 * Where the data lives:
 *  - `Project.work` – the project's own statuses (name + colour, in order), the marks of the script (`p`) and
 *    of its scenes (`s:<id of the scene heading>`) and the task list. A file without it is UNKNOWN (a file
 *    from before this section): nothing is deleted on its behalf – the first edit creates it and marks it
 *    partial (`workPartial`) until the shared document's section is applied (as research, D-149).
 *  - `BeatCanvas.work` – the marks of Beat Board cards (`c:<beat id>`), acts (`a:<act id>`) and sequences
 *    (`q:<sequence id>`), a canvas part like the tags (D-143): the Beat Board's Zpět / Znovu and the canvas
 *    lock (D-090) cover it.
 *
 * A mark = who it is assigned to (`a`) and its status (`s`, the id of a status). A person = the author's name
 * (`n`, self-stated – D-120) and, when signed in, the account's uid (`u`): „mine“ then recognises a person by
 * the account even when two people share a name or one renames themself (Q1 of D-174). A status or a target
 * that is gone is shown as nothing and is never written away (a colleague may have deleted it, Zpět brings
 * it back).
 */
import { cleanShortText, stripInvisible } from './shorttext';

/** A person a mark or task is assigned to: the name and, when known, the account's uid. */
export interface WorkPerson {
  n: string;
  u?: string;
}

/** Who a script, scene, card, act or sequence is assigned to and its status. Empty marks are not stored. */
export interface WorkMark {
  a?: WorkPerson;
  s?: string;
}

/** A status of the project: a name and a colour (always shown together – never the colour alone). */
export interface WorkStatus {
  id: string;
  name: string;
  color: string;
}

/** What a task points at: a scene (the id of its heading) or a Beat Board card. */
export interface WorkRef {
  k: 'scene' | 'card';
  id: string;
}

/** A task of the project. `created` = ISO time; `by` = the author's name who added it. */
export interface WorkTask {
  id: string;
  text: string;
  done?: true;
  a?: WorkPerson;
  /** Due date `YYYY-MM-DD`. */
  due?: string;
  ref?: WorkRef;
  created: string;
  by?: string;
}

export interface ProjectWork {
  statuses: WorkStatus[];
  /** `p` = the script, `s:<heading id>` = a scene. */
  marks: Record<string, WorkMark>;
  tasks: WorkTask[];
}

/** Limits: a longer list is cut when read, texts to these lengths. */
export const WORK_STATUSES_MAX = 50;
export const WORK_STATUS_NAME_MAX = 40;
export const WORK_TASKS_MAX = 2000;
export const WORK_TASK_TEXT_MAX = 1000;
export const WORK_MARKS_MAX = 10_000;
export const WORK_NAME_MAX = 100;
const UID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const ID_MAX = 64;
const COLOR_RE = /^#[0-9a-f]{6}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** The key of the script's own mark in `ProjectWork.marks`. */
export const SCRIPT_KEY = 'p';
/** Mark keys: a scene (in `ProjectWork.marks`), a card, an act, a sequence (in `BeatCanvas.work`). */
export const sceneKey = (id: string): string => `s:${id}`;
export const cardKey = (id: string): string => `c:${id}`;
export const actKey = (id: string): string => `a:${id}`;
export const seqKey = (id: string): string => `q:${id}`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const own = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);

/** An id (1–64 characters, not an unsafe key) or ''. */
export function okWorkId(v: unknown): string {
  return typeof v === 'string' && v && v.length <= ID_MAX && !UNSAFE.has(v) ? v : '';
}

/** A key of a mark: `p`, or `s:` / `c:` / `a:` / `q:` and an id; '' = not a key. */
export function okMarkKey(k: string, board: boolean): string {
  if (!board && k === SCRIPT_KEY) return k;
  const m = /^([scaq]):(.+)$/s.exec(k);
  if (!m || !okWorkId(m[2])) return '';
  return (board ? 'caq' : 's').includes(m[1]) ? k : '';
}

/** A person's name as stored: one line, no invisible characters, at most WORK_NAME_MAX characters; '' = none. */
export const cleanPersonName = (v: unknown): string => (typeof v === 'string' ? cleanShortText(v, WORK_NAME_MAX) : '');

export function cleanPerson(v: unknown): WorkPerson | null {
  if (!isObj(v)) return null;
  const n = cleanPersonName(v.n);
  if (!n) return null;
  const out: WorkPerson = { n };
  if (typeof v.u === 'string' && UID_RE.test(v.u)) out.u = v.u;
  return out;
}

/** A valid mark, or null when nothing is left. Idempotent. */
export function cleanMark(v: unknown): WorkMark | null {
  if (!isObj(v)) return null;
  const out: WorkMark = {};
  const a = cleanPerson(v.a);
  if (a) out.a = a;
  const s = okWorkId(v.s);
  if (s) out.s = s;
  return out.a || out.s ? out : null;
}

/** Valid marks by key (`board`: of the Beat Board – c / a / q – else of the script – p / s). */
export function cleanMarks(v: unknown, board: boolean, exists?: (key: string) => boolean): Record<string, WorkMark> {
  const out: Record<string, WorkMark> = {};
  if (!isObj(v)) return out;
  let n = 0;
  // By sorted key: every client keeps the same ones when there are too many (never by arrival order).
  for (const k of Object.keys(v).sort()) {
    if (n >= WORK_MARKS_MAX) break;
    if (!okMarkKey(k, board) || (exists && !exists(k))) continue;
    const m = cleanMark(v[k]);
    if (!m) continue;
    out[k] = m;
    n++;
  }
  return out;
}

export function cleanStatusName(v: unknown): string {
  return typeof v === 'string' ? cleanShortText(v, WORK_STATUS_NAME_MAX) : '';
}

export function cleanStatus(v: unknown): WorkStatus | null {
  if (!isObj(v)) return null;
  const id = okWorkId(v.id);
  if (!id) return null;
  const color = typeof v.color === 'string' && COLOR_RE.test(v.color) ? v.color.toLowerCase() : '#9a9ca8';
  return { id, name: cleanStatusName(v.name), color };
}

/** A task's text: whitespace at the ends trimmed, no invisible characters, at most WORK_TASK_TEXT_MAX characters. */
export function cleanTaskText(v: unknown): string {
  if (typeof v !== 'string') return '';
  return Array.from(stripInvisible(v.length > WORK_TASK_TEXT_MAX * 4 ? v.slice(0, WORK_TASK_TEXT_MAX * 4) : v).trim())
    .slice(0, WORK_TASK_TEXT_MAX)
    .join('')
    .trim();
}

/** A real date `YYYY-MM-DD` or ''. */
export function cleanDue(v: unknown): string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return '';
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v ? v : '';
}

export function cleanTask(v: unknown): WorkTask | null {
  if (!isObj(v)) return null;
  const id = okWorkId(v.id);
  if (!id) return null;
  const created = typeof v.created === 'string' && v.created.length <= 40 && !Number.isNaN(Date.parse(v.created)) ? v.created : '';
  const out: WorkTask = { id, text: cleanTaskText(v.text), created };
  if (v.done === true) out.done = true;
  const a = cleanPerson(v.a);
  if (a) out.a = a;
  const due = cleanDue(v.due);
  if (due) out.due = due;
  if (isObj(v.ref) && (v.ref.k === 'scene' || v.ref.k === 'card')) {
    const rid = okWorkId(v.ref.id);
    if (rid) out.ref = { k: v.ref.k, id: rid };
  }
  const by = cleanPersonName(v.by);
  if (by) out.by = by;
  return out;
}

function cleanList<T extends { id: string }>(raw: unknown, clean: (v: unknown) => T | null, max: number): T[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of raw) {
    const c = clean(x);
    if (!c || seen.has(c.id)) continue;
    seen.add(c.id);
    out.push(c);
    if (out.length >= max) break;
  }
  return out;
}

/** The section of a file: unknown (undefined) when the file has none – never „empty“. Idempotent. */
export function cleanWork(raw: unknown): ProjectWork | undefined {
  if (!isObj(raw)) return undefined;
  return {
    statuses: cleanList(raw.statuses, cleanStatus, WORK_STATUSES_MAX),
    marks: cleanMarks(raw.marks, false),
    tasks: cleanList(raw.tasks, cleanTask, WORK_TASKS_MAX),
  };
}

/**
 * Projects whose section was unknown (a file from before it) and got its first item before the shared
 * document's section was applied: their pushes write, never delete, its items (as researchPartial).
 */
export const workPartial = new WeakSet<object>();

/**
 * The Beat Board's marks (`canvas.work`) made by an edit while the file had none (an older file): partial – the
 * shared document may hold a colleague's marks, so pushes only add (never a deletion). No canvas lock for it:
 * an older file opens without any limit (D-185); the shared state replaces the object (the flag goes with it).
 */
export const boardWorkPartial = new WeakSet<object>();

/** A mark's own value: whether a key holds one in a record (own property only). */
export const markOf = (marks: Record<string, WorkMark> | undefined, key: string): WorkMark | undefined =>
  marks && own(marks, key) ? marks[key] : undefined;
