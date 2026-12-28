/**
 * Zpět / Znovu of the Natáčení (#830, D-273): its own history of steps, as the shot list has (`ShotHistory`).
 *
 * The plan is flattened into entries: `day:<id>` (a day's fields), `strip:<id>` (a strip with the day it is in),
 * `days` / `order:<dayId>` (ids in order) and `rank:<id>`. A step remembers only the entries it changed. It is
 * undone on the plan as it is now, all or nothing: a field, a day or a strip a collaborator changed meanwhile is
 * never written over – the step is refused with the reason. One exception: a deleted day comes back also when some
 * of its scenes were planned elsewhere or deleted from the script meanwhile – those are left out (never twice).
 *
 * `rank` (the place for synchronisation) gives a strip put back its old one, so that no other strip is written, and
 * tells that a collaborator moved the very same strip. Pure logic (no DOM), testable in Node.
 */
import type { BannerKind, ShootingDay, ShootingSchedule, StripItem } from './types';
import { stableStringify } from './cloud/engine';
import { ensureRanks } from './schedule';

export type ScheduleEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface ScheduleStep {
  before: Change;
  after: Change;
  /** Scenes of its strips that were not in the script already then (their strips come back all the same). */
  gone: ReadonlySet<string>;
  /** The strip / day that was moved (between two neighbours either of them could be, by the order alone). */
  moved?: string;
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

/** What changed between two states (`moved` = the strip / day moved); null = nothing (ranks alone are nothing: no strip moved). */
export function diffSchedule(a: ScheduleEntries, b: ScheduleEntries, scenes: ReadonlySet<string>, moved?: string): ScheduleStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (k.startsWith('rank:') || a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  if (!before.size) return null;
  // The ranks of the strips it is about, also when the number stayed the same; the others' are no part of it.
  for (const k of [...before.keys(), `strip:${moved}`]) {
    if (!k.startsWith('strip:')) continue;
    const rank = `rank:${k.slice(6)}`;
    before.set(rank, a.get(rank));
    after.set(rank, b.get(rank));
  }
  const gone = new Set<string>();
  for (const [k, v] of [...before, ...after]) {
    const id = k.startsWith('strip:') && v !== undefined ? strip(v).sceneId : undefined;
    if (id && !scenes.has(id)) gone.add(id);
  }
  return { before, after, gone, moved };
}

/** Why a step can't be made (a sentence's end: „Nejde vrátit: … – <why>.“). */
export const WHY = {
  changed: 'mezitím to někdo změnil',
  dayGone: 'den mezitím někdo smazal',
  stripGone: 'mezitím to někdo z plánu odebral',
  added: 'obsah dne mezitím někdo změnil',
  moved: 'mezitím to někdo přesunul do jiného dne',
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
      /** Separators of it that were moved to another day. */
      separators: number;
      /** The step as it was really made (without what was left out): what the opposite step takes back. */
      step: ScheduleStep;
      /** Strips whose rank is another one now: id, the old one, the new one. */
      ranks: [string, string, string][];
      /** The same of the strips put back: the old one = the one the step had for them. */
      placed: [string, string, string][];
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

/** Whether a collaborator moved the strip within its day since the step: our own new ranks the steps know (`reranked`). */
const movedWithin = (id: string, from: Change, cur: ScheduleEntries): boolean => from.get(`rank:${id}`) !== cur.get(`rank:${id}`);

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
  let separators = 0;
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
        if (!sceneId) separators++;
        else (scenes.has(sceneId) ? elsewhere : noScene).push(sceneId);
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
    if (day !== was && strip(c).day === was && movedWithin(id, from, cur)) return no(WHY.order);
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
  /** The strips the step puts somewhere: only they get another rank. */
  const placed = new Set<string>();
  for (const [k, t] of to) {
    if (k !== 'days' && !k.startsWith('order:')) continue;
    const day = k === 'days' ? null : k.slice(6);
    if (day !== null && going.has(day)) continue;
    if (day !== null && !coming.has(day) && !cur.has(k)) return no(WHY.dayGone);
    const [f, want, now] = [kept(from.get(k)), kept(t), ids(cur.get(k))];
    const both = (l: string[]) => l.filter((x) => f.includes(x) && want.includes(x)).join('\n');
    const moved = both(f) !== both(want) && step.moved !== undefined && f.includes(step.moved) && want.includes(step.moved) ? step.moved : null;
    if (moved !== null) {
      if (!now.includes(moved)) return no(day === null ? WHY.dayGone : cur.has(`strip:${moved}`) ? WHY.moved : WHY.stripGone);
      if (day === null ? movedAway(moved, f, now) : movedWithin(moved, from, cur)) return no(WHY.order);
    }
    orders.set(k, relist(f, want, now, moved));
    if (day !== null) for (const id of want) if (id === moved || !f.includes(id)) placed.add(id);
  }
  // Somebody did the same already: nothing to do, nothing to say as done.
  if ([...set].every(([k, v]) => cur.get(k) === v) && [...orders].every(([k, v]) => cur.get(k) === JSON.stringify(v))) return no(WHY.changed);

  write(s, set, orders, placed, to);
  const made = scheduleEntries(s);
  const ranks: [string, string, string][] = [];
  const put: [string, string, string][] = [];
  for (const [k, v] of made) {
    if (!k.startsWith('rank:')) continue;
    const id = k.slice(5);
    const was = placed.has(id) ? to.get(k) : cur.get(k);
    if (was !== undefined && was !== v) (placed.has(id) ? put : ranks).push([id, was, v]);
  }
  return { ok: true, elsewhere, noScene, separators, step: asMade(step, dir, out, made), ranks, placed: put };
}

/** Whether a collaborator moved this day (days have no rank to tell it): only it stands elsewhere, or beside none of its neighbours. */
function movedAway(id: string, was: string[], now: string[]): boolean {
  const [a, b] = [was.filter((x) => now.includes(x)), now.filter((x) => was.includes(x))];
  const rest = (l: string[]) => l.filter((x) => x !== id).join('\n');
  const [i, j] = [a.indexOf(id), b.indexOf(id)];
  return a.join('\n') !== b.join('\n') && (rest(a) === rest(b) || (a[i - 1] !== b[j - 1] && a[i + 1] !== b[j + 1]));
}

/** The step `from` → `to` made in the order as it is now: only what it moved, added or removed changes its place. */
function relist(from: string[], to: string[], cur: string[], moved: string | null): string[] {
  const out = cur.filter((x) => x !== moved && !(from.includes(x) && !to.includes(x)));
  to.forEach((id, i) => {
    if (id !== moved && (from.includes(id) || out.includes(id))) return;
    // Where the fewest of the others stand on the other side of it than they should (they may be in another order now).
    const [before, after] = [to.slice(0, i), to.slice(i + 1)];
    let wrong = out.filter((x) => before.includes(x)).length;
    let [at, least] = [0, wrong];
    out.forEach((x, k) => {
      wrong += before.includes(x) ? -1 : after.includes(x) ? 1 : 0;
      if (wrong < least) [at, least] = [k + 1, wrong];
    });
    out.splice(at, 0, id);
  });
  return out;
}

/** The step for the opposite direction: without the strips left out, with the ranks the others got now. */
function asMade(step: ScheduleStep, dir: 'undo' | 'redo', out: ReadonlySet<string>, now: ScheduleEntries): ScheduleStep {
  const cut = (c: Change, made: boolean): Change => {
    const n: Change = new Map();
    for (const [k, v] of c) {
      if (/^(strip|rank):/.test(k) && out.has(k.slice(k.indexOf(':') + 1))) continue;
      n.set(k, k.startsWith('order:') && v !== undefined ? JSON.stringify(ids(v).filter((x) => !out.has(x))) : made && k.startsWith('rank:') ? now.get(k) : v);
    }
    return n;
  };
  return { ...step, before: cut(step.before, dir === 'undo'), after: cut(step.after, dir === 'redo') };
}

function write(s: ShootingSchedule, set: Change, orders: Map<string, string[]>, placed: ReadonlySet<string>, to: Change) {
  const items = new Map<string, StripItem>();
  for (const d of s.days) for (const it of d.items) items.set(it.id, it);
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
  for (const d of s.days) {
    const o = orders.get(`order:${d.id}`);
    if (!o) continue;
    d.items = o.flatMap((id) => items.get(id) ?? []);
    if (o.some((id) => placed.has(id))) rankPlaced(d, placed, to);
  }
  const days = orders.get('days');
  if (days) s.days.sort((a, b) => days.indexOf(a.id) - days.indexOf(b.id));
}

/** The strips put into the day get the rank they had, or one between their neighbours; no other strip changes (unless there is no room). */
function rankPlaced(day: ShootingDay, placed: ReadonlySet<string>, to: Change) {
  const GAP = 1e-9;
  const others = day.items.filter((it) => !placed.has(it.id));
  if (others.some((it) => it.rank === undefined)) ensureRanks({ ...day, items: others }); // (an older file)
  let room = true;
  day.items.forEach((it, i) => {
    if (!placed.has(it.id)) return;
    const lo = day.items[i - 1]?.rank;
    const hi = day.items.slice(i + 1).find((x) => !placed.has(x.id))?.rank;
    const fits = (r: number) => Number.isFinite(r) && (lo === undefined || r - lo > GAP) && (hi === undefined || hi - r > GAP);
    const old = Number(to.get(`rank:${it.id}`) ?? NaN);
    it.rank = fits(old) ? old : lo === undefined ? (hi === undefined ? 1 : hi - 1) : hi === undefined ? lo + 1 : (lo + hi) / 2;
    room &&= fits(it.rank);
  });
  if (!room) day.items.forEach((it, i) => (it.rank = i + 1));
}

export type StepResult =
  | { r: 'none' }
  | { r: 'ok'; label: string; elsewhere: string[]; noScene: string[]; separators: number }
  | { r: 'skipped'; label: string; why: string };

interface HistStep extends ScheduleStep {
  /** What the step did („přesun scény 12 na 2. den“). */
  label: string;
  /** Choosing one value of a field (a date is saved with every digit): further changes join until the field is left. */
  group?: string;
}
const LIMIT = 200;

/**
 * A strip got another rank by a step of ours (no room at its old one, the day numbered anew): the steps that left it at
 * the old one know the new one, else they would take it for a collaborator's move. From the nearest step on, as long as
 * the strip stood there. The nearest one left it elsewhere = a collaborator moved it since: no number may ever equal
 * that step's (by chance the new one could).
 */
function reranked(stack: HistStep[], near: 'before' | 'after', id: string, was: string, now: string) {
  const k = `rank:${id}`;
  let nearest = true;
  for (const h of [...stack].reverse()) {
    if (!h.before.has(k)) continue;
    for (const side of [near, near === 'after' ? 'before' : 'after'] as const) {
      if (h[side].get(k) !== was) return void (nearest && h[side].set(k, '?'));
      h[side].set(k, now);
      nearest = false;
    }
  }
}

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

  /** After an edit: `before` = the entries before it (scheduleEntries), `moved` = what it moved. False = nothing changed. */
  record(before: ScheduleEntries, s: ShootingSchedule, label: string, scenes: ReadonlySet<string>, o: { group?: string; moved?: string } = {}): boolean {
    const { group, moved } = o;
    const cur = scheduleEntries(s);
    const d = diffSchedule(before, cur, scenes, moved);
    if (!d) return false;
    this.redoStack = [];
    const top = this.undoStack[this.undoStack.length - 1];
    // Only when nothing changed in between (a collaborator's edit would become part of the step).
    if (group && top?.group === group && [...d.before].every(([k, v]) => top.after.get(k) === v)) {
      for (const [k, v] of d.after) top.after.set(k, v);
      if ([...top.after].every(([k, v]) => top.before.get(k) === v)) this.undoStack.pop(); // back where it was
      return true;
    }
    for (const [k, v] of before) {
      const now = cur.get(k);
      if (k.startsWith('rank:') && !d.before.has(k) && now !== undefined && now !== v) reranked(this.undoStack, 'after', k.slice(5), v, now);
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
    // (What was put back stands where the next step of the same direction left it.)
    for (const [id, was, now] of a.placed) reranked(one, dir === 'undo' ? 'after' : 'before', id, was, now);
    for (const [id, was, now] of a.ranks) {
      reranked(this.undoStack, 'after', id, was, now);
      reranked(this.redoStack, 'before', id, was, now);
    }
    other.push({ ...a.step, label: h.label });
    return { r: 'ok', label: h.label, elsewhere: a.elsewhere, noScene: a.noScene, separators: a.separators };
  }
}

/** What the step did, or why it could not be made; null = there was none. `scene`: a scene's number. */
export function stepText(dir: 'undo' | 'redo', x: StepResult, scene: (id: string) => string): string | null {
  if (x.r === 'none') return null;
  if (x.r === 'skipped') return `${dir === 'undo' ? 'Nejde vrátit' : 'Nejde zopakovat'}: ${x.label} – ${x.why}.`;
  // (One put into the Odkladiště has no number.)
  const names = (list: string[]) => (list.every((id) => scene(id)) ? `: ${list.map(scene).join(', ')}` : many(list.length));
  const many = (n: number) => ` (počet: ${n})`;
  const more = [
    x.elsewhere.length ? `Scény zařazené mezitím jinam zůstaly tam${names(x.elsewhere)}.` : '',
    x.noScene.length ? `Scény, které už ve scénáři nejsou, se nevrátily${many(x.noScene.length)}.` : '',
    x.separators ? `Oddělovače přesunuté mezitím jinam zůstaly tam${many(x.separators)}.` : '',
  ].filter(Boolean);
  return `${dir === 'undo' ? 'Zpět' : 'Znovu'}: ${x.label}${more.length ? `. ${more.join(' ')}` : ''}`;
}
