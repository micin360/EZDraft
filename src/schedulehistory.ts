/**
 * Zpět / Znovu of the Natáčení (#830, D-273): its own history of steps, as the shot list has (`ShotHistory`).
 *
 * The plan is flattened into entries: `day:<id>` (a day's fields), `strip:<id>` (a strip with the day it is in),
 * `days` / `order:<dayId>` (ids in order) and `rank:<id>`. A step remembers only the entries it changed. It is
 * undone on the plan as it is now, all or nothing: a field, a day or a strip a collaborator changed meanwhile is
 * never written over – the step is refused with the reason. One exception: a deleted day comes back also when some
 * of its scenes were planned elsewhere or deleted from the script meanwhile – those are left out (never twice).
 *
 * `rank` (the place for synchronisation) is no part of the comparison: it only gives a strip its old one back, so
 * that no other strip is written. Pure logic (no DOM), testable in Node.
 */
import type { BannerKind, ShootingDay, ShootingSchedule, StripItem } from './types';
import { stableStringify } from './cloud/engine';
import { ensureRanks } from './schedule';
import { rebaseOrder } from './shots';

export type ScheduleEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface ScheduleStep {
  before: Change;
  after: Change;
  /** Scenes of its strips that were not in the script already then (their strips come back all the same). */
  gone: ReadonlySet<string>;
}

interface DayRec {
  date: string;
  title: string;
  callTime: string;
  notes: string;
}
interface StripRec {
  day: string;
  sceneId?: string;
  bannerKind?: BannerKind;
  label?: string;
  pageCountEighths?: number;
}

const rankOf = (it: StripItem, i: number) => it.rank ?? i + 1; // (as the shared document has it)

export function scheduleEntries(s: ShootingSchedule): ScheduleEntries {
  const e: ScheduleEntries = new Map();
  for (const d of s.days) {
    e.set(`day:${d.id}`, stableStringify({ date: d.date, title: d.title, callTime: d.callTime, notes: d.notes } satisfies DayRec));
    d.items.forEach((it, i) => {
      const rec: StripRec = it.isBanner
        ? { day: d.id, bannerKind: it.bannerKind ?? 'note', label: it.label ?? '' }
        : { day: d.id, sceneId: it.sceneId };
      if (it.pageCountEighths) rec.pageCountEighths = it.pageCountEighths;
      e.set(`strip:${it.id}`, stableStringify(rec));
      e.set(`rank:${it.id}`, String(rankOf(it, i)));
    });
    e.set(`order:${d.id}`, JSON.stringify(d.items.map((it) => it.id)));
  }
  e.set('days', JSON.stringify(s.days.map((d) => d.id)));
  return e;
}

const ids = (v: string | undefined): string[] => (v === undefined ? [] : (JSON.parse(v) as string[]));
const strip = (v: string) => JSON.parse(v) as StripRec;

/** What changed between two states; null = nothing (ranks alone are nothing: no strip moved). */
export function diffSchedule(a: ScheduleEntries, b: ScheduleEntries, scenes: ReadonlySet<string>): ScheduleStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  if (![...before.keys()].some((k) => !k.startsWith('rank:'))) return null;
  const gone = new Set<string>();
  for (const [k, v] of [...before, ...after]) {
    const id = k.startsWith('strip:') && v !== undefined ? strip(v).sceneId : undefined;
    if (id && !scenes.has(id)) gone.add(id);
  }
  return { before, after, gone };
}

/** Why a step can't be made (a sentence's end: „Nejde vrátit: … – <why>.“). */
export const WHY = {
  changed: 'mezitím to někdo změnil',
  dayGone: 'den mezitím někdo smazal',
  stripGone: 'mezitím to někdo z plánu odebral',
  added: 'obsah dne mezitím někdo změnil',
  elsewhere: 'scénu mezitím někdo zařadil jinam',
  noScene: 'scéna už ve scénáři není',
  order: 'pořadí mezitím někdo změnil',
} as const;

export type Applied =
  | { ok: false; why: string }
  | {
      ok: true;
      /** Scenes of a day brought back that stay where they are now / that are no more in the script. */
      elsewhere: string[];
      noScene: string[];
      /** The step as it was really made (without what was left out): what the opposite step takes back. */
      step: ScheduleStep;
    };

/** The fields the step changed put into the record as it is now; null = one of them was changed meanwhile. */
function rebaseFields(from: string, to: string, cur: string): string | null {
  const [f, t, c] = [from, to, cur].map((x) => JSON.parse(x) as Record<string, unknown>);
  for (const k of new Set([...Object.keys(f), ...Object.keys(t)])) {
    if (f[k] === t[k]) continue;
    if (c[k] !== f[k]) return null;
    if (t[k] === undefined) delete c[k];
    else c[k] = t[k];
  }
  return stableStringify(c);
}

/** Whether a collaborator moved the strip within its day since the step: another place among the same strips and another rank. */
function movedWithin(id: string, from: Change, cur: ScheduleEntries, day: string): boolean {
  const rank = from.get(`rank:${id}`);
  if (rank === undefined || rank === cur.get(`rank:${id}`)) return false;
  const [was, now] = [ids(from.get(`order:${day}`)), ids(cur.get(`order:${day}`))];
  return was.filter((x) => now.includes(x)).indexOf(id) !== now.filter((x) => was.includes(x)).indexOf(id);
}

/** Undoes / redoes a step on the plan as it is now. Nothing is changed unless `ok`. `scenes`: ids of the script's scenes. */
export function applyScheduleStep(s: ShootingSchedule, step: ScheduleStep, dir: 'undo' | 'redo', scenes: ReadonlySet<string>): Applied {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = scheduleEntries(s);
  const no = (why: string): Applied => ({ ok: false, why });
  const set: Change = new Map();
  /** Strips of a day coming back that are left out. */
  const out = new Set<string>();
  const elsewhere: string[] = [];
  const noScene: string[] = [];
  const coming = new Set<string>();
  const going = new Set<string>();

  for (const [k, t] of to) {
    if (!k.startsWith('day:')) continue;
    const id = k.slice(4);
    const [f, c] = [from.get(k), cur.get(k)];
    if (f === undefined) {
      if (c !== undefined) return no(WHY.changed);
      coming.add(id);
      set.set(k, t);
    } else if (c === undefined) return no(WHY.dayGone);
    else if (t === undefined) {
      if (c !== f) return no(WHY.changed);
      // What is in it now goes with it: only what the step knows, as it knows it.
      for (const [x, v] of cur) if (x.startsWith('strip:') && strip(v).day === id && from.get(x) !== v) return no(WHY.added);
      const now = ids(cur.get(`order:${id}`));
      if (now.join('\n') !== ids(from.get(`order:${id}`)).filter((x) => now.includes(x)).join('\n')) return no(WHY.order);
      going.add(id);
      set.set(k, undefined);
    } else {
      const v = rebaseFields(f, t, c);
      if (v === null) return no(WHY.changed);
      set.set(k, v);
    }
  }

  const planned = new Set([...cur].flatMap(([k, v]) => (k.startsWith('strip:') ? (strip(v).sceneId ?? []) : [])));
  for (const [k, t] of to) {
    if (!k.startsWith('strip:')) continue;
    const id = k.slice(6);
    const [f, c] = [from.get(k), cur.get(k)];
    const day = t === undefined ? undefined : strip(t).day;
    if (f === undefined) {
      const { sceneId } = strip(t!);
      const why = c !== undefined || (sceneId && planned.has(sceneId)) ? WHY.elsewhere : sceneId && !scenes.has(sceneId) && !step.gone.has(sceneId) ? WHY.noScene : null;
      if (why && !coming.has(day!)) return no(sceneId ? why : WHY.changed);
      if (why) {
        out.add(id);
        if (sceneId) (why === WHY.elsewhere ? elsewhere : noScene).push(sceneId);
        continue;
      }
      if (!coming.has(day!) && !cur.has(`day:${day}`)) return no(WHY.dayGone);
      set.set(k, t);
      continue;
    }
    const was = strip(f).day;
    if (t === undefined && going.has(was)) {
      // (One moved to another day or sent back to the bank meanwhile stays there.)
      if (c !== undefined && strip(c).day === was) set.set(k, undefined);
      else out.add(id);
      continue;
    }
    if (c === undefined) return no(WHY.stripGone);
    if (day !== was && strip(c).day === was && movedWithin(id, from, cur, was)) return no(WHY.order);
    if (t === undefined) {
      if (c !== f) return no(WHY.changed);
      set.set(k, undefined);
      continue;
    }
    if (!cur.has(`day:${day}`)) return no(WHY.dayGone);
    const v = rebaseFields(f, t, c);
    if (v === null) return no(WHY.changed);
    set.set(k, v);
  }

  const kept = (v: string | undefined) => ids(v).filter((x) => !out.has(x));
  const orders = new Map<string, string[]>();
  for (const [k, t] of to) {
    if (k !== 'days' && !k.startsWith('order:')) continue;
    if (k !== 'days' && going.has(k.slice(6))) continue;
    if (k !== 'days' && !coming.has(k.slice(6)) && !cur.has(k)) return no(WHY.dayGone);
    const o = rebaseOrder(kept(from.get(k)), kept(t), ids(cur.get(k)));
    if (!o) return no(WHY.order);
    orders.set(k, o);
  }

  write(s, set, orders, from, to, cur);
  return { ok: true, elsewhere, noScene, step: out.size ? without(step, out) : step };
}

/** The step without the strips left out. */
function without(step: ScheduleStep, out: ReadonlySet<string>): ScheduleStep {
  const cut = (c: Change): Change => {
    const n: Change = new Map();
    for (const [k, v] of c) {
      if (/^(strip|rank):/.test(k) && out.has(k.slice(k.indexOf(':') + 1))) continue;
      n.set(k, k.startsWith('order:') && v !== undefined ? JSON.stringify(ids(v).filter((x) => !out.has(x))) : v);
    }
    return n;
  };
  return { ...step, before: cut(step.before), after: cut(step.after) };
}

function write(s: ShootingSchedule, set: Change, orders: Map<string, string[]>, from: Change, to: Change, cur: ScheduleEntries) {
  const items = new Map<string, StripItem>();
  // (The place of the others is given before one is taken out or put in: it changes for none of them.)
  for (const d of s.days) {
    if (orders.has(`order:${d.id}`)) ensureRanks(d);
    for (const it of d.items) items.set(it.id, it);
  }
  for (const [k, v] of set) {
    if (!k.startsWith('strip:') || v === undefined) continue;
    const { day: _day, bannerKind, label, sceneId, pageCountEighths } = strip(v);
    const it: StripItem = items.get(k.slice(6)) ?? { id: k.slice(6) };
    if (bannerKind) Object.assign(it, { isBanner: true, bannerKind, label });
    else it.sceneId = sceneId;
    if (pageCountEighths) it.pageCountEighths = pageCountEighths;
    else delete it.pageCountEighths;
    items.set(it.id, it);
  }
  for (const [k, v] of set) {
    if (!k.startsWith('day:')) continue;
    const id = k.slice(4);
    if (v === undefined) s.days = s.days.filter((d) => d.id !== id);
    else {
      const d = s.days.find((x) => x.id === id);
      const { date, title, callTime, notes } = JSON.parse(v) as DayRec;
      if (d) Object.assign(d, { date, title, callTime, notes });
      else s.days.push({ id, date, title, callTime, notes, items: [] });
    }
  }
  for (const [k, v] of to) {
    if (!k.startsWith('rank:') || v === undefined) continue;
    const it = items.get(k.slice(5));
    // Its old place – unless a collaborator gave it another one.
    if (it && (it.rank === undefined || cur.get(k) === from.get(k))) it.rank = Number(v);
  }
  for (const d of s.days) {
    const o = orders.get(`order:${d.id}`);
    if (!o) continue;
    d.items = o.flatMap((id) => items.get(id) ?? []);
    fitRanks(d);
  }
  const days = orders.get('days');
  if (days) s.days.sort((a, b) => days.indexOf(a.id) - days.indexOf(b.id));
}

/** Increasing ranks for the day's order, changing as few strips as possible. */
function fitRanks(day: ShootingDay) {
  const r = day.items.map((it) => it.rank);
  const GAP = 1e-9;
  // The longest run of strips whose ranks grow keeps them.
  const len: number[] = [];
  const prev: number[] = [];
  let end = -1;
  r.forEach((x, i) => {
    len[i] = x === undefined ? 0 : 1;
    prev[i] = -1;
    if (x === undefined) return;
    for (let j = 0; j < i; j++) if (r[j] !== undefined && x - r[j]! > GAP && len[j] + 1 > len[i]) [len[i], prev[i]] = [len[j] + 1, j];
    if (end < 0 || len[i] > len[end]) end = i;
  });
  const keep = new Set<number>();
  for (let i = end; i >= 0; i = prev[i]) keep.add(i);
  for (let i = 0; i < r.length; i++) {
    if (keep.has(i)) continue;
    let j = i;
    while (j < r.length && !keep.has(j)) j++;
    const [lo, hi, n] = [r[i - 1], r[j], j - i];
    for (let k = 0; k < n; k++) r[i + k] = lo === undefined ? (hi === undefined ? k + 1 : hi - (n - k)) : hi === undefined ? lo + k + 1 : lo + ((hi - lo) * (k + 1)) / (n + 1);
    i = j - 1;
  }
  day.items.forEach((it, i) => (it.rank = r[i]));
  ensureRanks(day); // (no room between two of them: the day is numbered anew)
}

export type StepResult =
  | { r: 'none' }
  | { r: 'ok'; label: string; elsewhere: string[]; noScene: string[] }
  | { r: 'skipped'; label: string; why: string };

interface HistStep extends ScheduleStep {
  /** What the step did („přesun scény 12 na 2. den“). */
  label: string;
  /** Choosing one value of a field (a date is saved with every digit): further changes join until the field is left. */
  group?: string;
}
const LIMIT = 200;

/** Zpět / Znovu of the shooting plan (one per project; cleared when another project is loaded). */
export class ScheduleHistory {
  private undoStack: HistStep[] = [];
  private redoStack: HistStep[] = [];

  clear() {
    this.undoStack = [];
    this.redoStack = [];
  }
  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  /** After an edit: `before` = the entries before it (scheduleEntries). False = nothing changed. */
  record(before: ScheduleEntries, s: ShootingSchedule, label: string, scenes: ReadonlySet<string>, group?: string): boolean {
    const d = diffSchedule(before, scheduleEntries(s), scenes);
    if (!d) return false;
    this.redoStack = [];
    const top = this.undoStack[this.undoStack.length - 1];
    // Only when nothing changed in between (a collaborator's edit would become part of the step).
    if (group && top?.group === group && [...d.before].every(([k, v]) => top.after.get(k) === v)) {
      for (const [k, v] of d.after) top.after.set(k, v);
      if ([...top.after].every(([k, v]) => top.before.get(k) === v)) this.undoStack.pop(); // back where it was
      return true;
    }
    this.undoStack.push({ ...d, label, group });
    if (this.undoStack.length > LIMIT) this.undoStack.shift();
    return true;
  }

  /** Ends a group (the field was left, a collaborator's change arrived). */
  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.group = undefined;
  }

  /** 'skipped' = it was changed meanwhile (nothing is done, the step is used up). */
  step(dir: 'undo' | 'redo', s: ShootingSchedule, scenes: ReadonlySet<string>): StepResult {
    const [one, other] = dir === 'undo' ? [this.undoStack, this.redoStack] : [this.redoStack, this.undoStack];
    const h = one.pop();
    if (!h) return { r: 'none' };
    const a = applyScheduleStep(s, h, dir, scenes);
    if (!a.ok) return { r: 'skipped', label: h.label, why: a.why };
    other.push({ ...a.step, label: h.label });
    return { r: 'ok', label: h.label, elsewhere: a.elsewhere, noScene: a.noScene };
  }
}

/** What the step did, or why it could not be made; null = there was none. `scene`: a scene's number. */
export function stepText(dir: 'undo' | 'redo', x: StepResult, scene: (id: string) => string): string | null {
  if (x.r === 'none') return null;
  if (x.r === 'skipped') return `${dir === 'undo' ? 'Nejde vrátit' : 'Nejde zopakovat'}: ${x.label} – ${x.why}.`;
  const names = (list: string[]) => list.map(scene).join(', ');
  const more = [
    x.elsewhere.length ? `Scény zařazené mezitím jinam zůstaly tam: ${names(x.elsewhere)}.` : '',
    x.noScene.length ? `Scény, které už ve scénáři nejsou, se nevrátily: ${x.noScene.length}.` : '',
  ].filter(Boolean);
  return `${dir === 'undo' ? 'Zpět' : 'Znovu'}: ${x.label}${more.length ? `. ${more.join(' ')}` : ''}`;
}
