/**
 * Undo / redo of the Beat Board by items ("keys"), shared by all three views (D-057).
 *
 * The board is flattened into entries (one per beat, act, lane, canvas position, card type, link, plus
 * the act / lane order). A step remembers only the entries it changed (before -> after). Undo puts
 * an entry back where its current value is still the step's "after". Of an item a collaborator changed in the
 * meantime only the step's own change is taken back (`rebaseEntry`, D-278); changed at the same place, it is left
 * alone (skipped) – so undo never reverts or deletes their work.
 * Comments are not part of the history (a discussion is never undone); they are kept with a step
 * only so that undoing the deletion of a beat brings its discussion back.
 *
 * Pure logic (no DOM), testable in Node.
 */
import type { Beat, BeatBoardData, BeatTags, CanvasLink, ChronoEntry, Comment, SeqEntry, StoryAct, StoryLane } from './types';
import { CHRONO_LABEL_MAX, hasOwn, LINK_LABEL_MAX, safeKey, SEQ_NAME_MAX } from './types';
import { boardWorkPartial, type WorkMark } from './workdata';
import { stableStringify } from './cloud/engine';
import { type Fields, noteDone, rebaseFields, rebaseJson } from './undorebase';

/** key -> value (JSON text; for `img:` the image data itself). Missing key = item doesn't exist. */
export type Entries = Map<string, string>;
type Change = Map<string, string | undefined>;
interface Step {
  before: Change;
  after: Change;
}

export function boardEntries(b: BeatBoardData): Entries {
  const e: Entries = new Map();
  for (const beat of b.beats) {
    const { comments, image, ...rest } = beat;
    e.set(`beat:${beat.id}`, stableStringify(rest));
    e.set(`com:${beat.id}`, stableStringify(comments));
    if (image) e.set(`img:${beat.id}`, image);
  }
  for (const a of b.acts) e.set(`act:${a.id}`, stableStringify(a));
  for (const l of b.lanes) e.set(`lane:${l.id}`, stableStringify(l));
  e.set('acts', JSON.stringify(b.acts.map((a) => a.id)));
  e.set('lanes', JSON.stringify(b.lanes.map((l) => l.id)));
  const ids = new Set(b.beats.map((x) => x.id));
  const { pos, type, links } = b.canvas;
  if (pos) for (const id of Object.keys(pos)) if (ids.has(id)) e.set(`pos:${id}`, JSON.stringify(pos[id]));
  if (type) for (const id of Object.keys(type)) if (ids.has(id)) e.set(`type:${id}`, type[id]);
  if (links) for (const id of Object.keys(links)) e.set(`link:${id}`, stableStringify(links[id]));
  const scenes = b.canvas.scenes;
  if (scenes) for (const id of Object.keys(scenes)) if (ids.has(id)) e.set(`scn:${id}`, JSON.stringify(scenes[id]));
  const chrono = b.canvas.chrono;
  if (chrono) for (const id of Object.keys(chrono)) if (ids.has(id)) e.set(`chr:${id}`, stableStringify(chrono[id]));
  // Sequences (D-142): only of acts that exist (as the shared document has them).
  const actIds = new Set(b.acts.map((a) => a.id));
  const seq = b.canvas.seq;
  if (seq) for (const id of Object.keys(seq)) if (actIds.has(seq[id].a)) e.set(`seq:${id}`, stableStringify(seq[id]));
  const tags = b.canvas.tags;
  if (tags) for (const id of Object.keys(tags)) if (ids.has(id)) e.set(`tag:${id}`, stableStringify(tags[id]));
  // Assignments and statuses of cards, acts and sequences (D-174): only of items that exist.
  const work = b.canvas.work;
  if (work) for (const k of Object.keys(work)) if (markTargetExists(b, k)) e.set(`wrk:${k}`, stableStringify(work[k]));
  return e;
}

/** Whether the card (`c:`), act (`a:`) or sequence (`q:`) a mark key names exists. */
export function markTargetExists(b: BeatBoardData, key: string): boolean {
  const id = key.slice(2);
  if (!safeKey(id)) return false;
  if (key.startsWith('c:')) return b.beats.some((x) => x.id === id);
  if (key.startsWith('a:')) return b.acts.some((x) => x.id === id);
  const q = key.startsWith('q:') && b.canvas.seq && hasOwn(b.canvas.seq, id) ? b.canvas.seq[id] : undefined;
  return !!q && b.acts.some((x) => x.id === q.a);
}

const split = (k: string): [string, string] => {
  const i = k.indexOf(':');
  return i < 0 ? [k, ''] : [k.slice(0, i), k.slice(i + 1)];
};

/** Writes entries into the board (undefined = remove the item). */
export function applyEntries(b: BeatBoardData, set: Change): void {
  const get = (prefix: string) => [...set].filter(([k]) => k.startsWith(prefix + ':')).map(([k, v]) => [split(k)[1], v] as const);
  const upsert = <T extends { id: string }>(list: T[], id: string, v: string | undefined, make: (o: T) => T): T[] => {
    const i = list.findIndex((x) => x.id === id);
    if (v === undefined) return i < 0 ? list : list.filter((x) => x.id !== id);
    const o = JSON.parse(v) as T;
    if (i < 0) return [...list, make(o)];
    const cur = list[i] as Record<string, unknown>;
    for (const k of Object.keys(cur)) if (!(k in o) && k !== 'comments' && k !== 'image') delete cur[k];
    Object.assign(cur, o);
    return list;
  };
  for (const [id, v] of get('act')) b.acts = upsert<StoryAct>(b.acts, id, v, (o) => o);
  for (const [id, v] of get('lane')) b.lanes = upsert<StoryLane>(b.lanes, id, v, (o) => o);
  const coms = new Map(get('com'));
  for (const [id, v] of get('beat'))
    b.beats = upsert<Beat>(b.beats, id, v, (o) => ({ ...o, comments: coms.get(id) ? (JSON.parse(coms.get(id)!) as Comment[]) : [] }));
  for (const [id, v] of get('img')) {
    const beat = b.beats.find((x) => x.id === id);
    if (!beat) continue;
    if (v === undefined) delete beat.image;
    else beat.image = v;
  }
  const reorder = <T extends { id: string }>(list: T[], v: string | undefined): T[] => {
    if (v === undefined) return list;
    const order = JSON.parse(v) as string[];
    const rank = new Map(order.map((id, i) => [id, i]));
    // Items not in the order (added by a collaborator) keep their place after the ordered ones.
    return [...list].sort((x, y) => (rank.get(x.id) ?? order.length) - (rank.get(y.id) ?? order.length));
  };
  if (set.has('acts')) b.acts = reorder(b.acts, set.get('acts'));
  if (set.has('lanes')) b.lanes = reorder(b.lanes, set.get('lanes'));
  const ids = new Set(b.beats.map((x) => x.id));
  for (const [id, v] of get('pos')) {
    if (!safeKey(id)) continue;
    const pos = (b.canvas.pos ??= {});
    if (v === undefined) {
      if (hasOwn(pos, id)) delete pos[id];
    } else if (ids.has(id)) pos[id] = JSON.parse(v) as { x: number; y: number };
  }
  for (const [id, v] of get('type')) {
    if (!safeKey(id)) continue;
    const type = (b.canvas.type ??= {});
    if (v === undefined) {
      if (hasOwn(type, id)) delete type[id];
    } else if (ids.has(id)) type[id] = v;
  }
  for (const [id, v] of get('link')) {
    if (!safeKey(id)) continue;
    if (v === undefined) {
      // A removal never makes an unknown section known (it would then delete the shared links).
      if (b.canvas.links && hasOwn(b.canvas.links, id)) delete b.canvas.links[id];
      continue;
    }
    const l = JSON.parse(v) as CanvasLink;
    // Like positions: not for a card that is gone meanwhile (a colleague deleted it).
    if (!ids.has(l.f) || (l.t !== undefined && !ids.has(l.t))) continue;
    (b.canvas.links ??= {})[id] = l;
  }
  for (const [id, v] of get('scn')) {
    if (!safeKey(id)) continue;
    if (v === undefined) {
      if (b.canvas.scenes && hasOwn(b.canvas.scenes, id)) delete b.canvas.scenes[id];
    } else if (ids.has(id)) (b.canvas.scenes ??= {})[id] = JSON.parse(v) as string[];
  }
  for (const [id, v] of get('chr')) {
    if (!safeKey(id)) continue;
    if (v === undefined) {
      // A removal never makes an unknown section known (it would then delete the shared chronology).
      if (b.canvas.chrono && hasOwn(b.canvas.chrono, id)) delete b.canvas.chrono[id];
    } else if (ids.has(id)) (b.canvas.chrono ??= {})[id] = JSON.parse(v) as ChronoEntry;
  }
  const actIds = new Set(b.acts.map((a) => a.id));
  for (const [id, v] of get('seq')) {
    if (!safeKey(id)) continue;
    if (v === undefined) {
      // A removal never makes an unknown section known (it would then delete the shared sequences).
      if (b.canvas.seq && hasOwn(b.canvas.seq, id)) delete b.canvas.seq[id];
      continue;
    }
    const q = JSON.parse(v) as SeqEntry;
    // Not into an act that is gone meanwhile (a colleague deleted it).
    if (actIds.has(q.a)) (b.canvas.seq ??= {})[id] = q;
  }
  for (const [id, v] of get('tag')) {
    if (!safeKey(id)) continue;
    if (v === undefined) {
      // A removal never makes an unknown section known (it would then delete the shared tags).
      if (b.canvas.tags && hasOwn(b.canvas.tags, id)) delete b.canvas.tags[id];
    } else if (ids.has(id)) (b.canvas.tags ??= {})[id] = JSON.parse(v) as BeatTags;
  }
  for (const [key, v] of get('wrk')) {
    if (!safeKey(key)) continue;
    if (v === undefined) {
      // A removal never makes an unknown section known (it would then delete the shared marks).
      if (b.canvas.work && hasOwn(b.canvas.work, key)) delete b.canvas.work[key];
    } else if (markTargetExists(b, key)) {
      if (!b.canvas.work) boardWorkPartial.add((b.canvas.work = {})); // made known by Znovu: only adds (as an edit)
      b.canvas.work[key] = JSON.parse(v) as WorkMark;
    }
  }
}

/** History entries of the canvas (positions, types, links, further scenes, chronology, sequences, tags): frozen while it is locked (D-090 (4)). */
export function canvasKey(k: string): boolean {
  return /^(pos|type|link|scn|chr|seq|tag|wrk):/.test(k);
}

export interface UndoResult {
  /** Entries put back. */
  applied: number;
  /** Entries left alone because a collaborator changed them in the meantime. */
  skipped: number;
  /** The step changes a frozen entry (the locked canvas, D-090 (4)): nothing applied, the step kept. */
  refused?: boolean;
}

/**
 * Does a step change an entry `frozen` says may not be changed now? A card the step itself creates or
 * deletes may take its own frozen entries along (undoing a deletion brings its position back – deleting
 * stays allowed on the locked canvas, D-090 (4)); nobody else's entries are touched by that.
 */
function touches(step: Step, frozen?: (key: string) => boolean): boolean {
  if (!frozen) return false;
  const made = (id: string) => {
    const bk = `beat:${id}`;
    return step.before.has(bk) && (step.before.get(bk) === undefined) !== (step.after.get(bk) === undefined);
  };
  const own = (k: string) => {
    if (k.startsWith('wrk:')) return k.startsWith('wrk:c:') && made(k.slice(6));
    if (!k.startsWith('link:')) return made(k.slice(k.indexOf(':') + 1));
    // A link goes with a card the step creates / deletes (one of its two ends).
    const v = step.before.get(k) ?? step.after.get(k);
    try {
      const l = JSON.parse(v ?? '{}') as Partial<CanvasLink>;
      return (typeof l.f === 'string' && made(l.f)) || (typeof l.t === 'string' && made(l.t));
    } catch {
      return false;
    }
  };
  return [...step.before.keys(), ...step.after.keys()].some((k) => frozen(k) && !own(k));
}

/** The written texts of the board's items, with their longest length. */
const TEXTS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  beat: { title: Infinity, text: Infinity },
  act: { name: Infinity },
  lane: { name: Infinity },
  link: { l: LINK_LABEL_MAX },
  seq: { n: SEQ_NAME_MAX },
  chr: { l: CHRONO_LABEL_MAX },
};

/** The step's change of an item put onto it as a collaborator changed it meanwhile; null = it can't be. */
function rebaseEntry(k: string, from: string | undefined, to: string | undefined, cur: string | undefined): string | null {
  const [kind] = split(k);
  if (!hasOwn(TEXTS, kind)) return null;
  // The ends of a link and the place of a sequence make sense only together: never from two.
  const whole = kind === 'link' ? ['f', 't'] : kind === 'seq' ? ['a', 's', 'l'] : [];
  const place = (v: string | undefined) => JSON.stringify(whole.map((f) => (JSON.parse(v ?? '{}') as Record<string, unknown>)[f] ?? null));
  if (place(from) !== place(to) && place(from) !== place(cur)) return null;
  const v = rebaseJson(from, to, cur, TEXTS[kind]);
  return v === cur ? null : v; // (somebody did the same already)
}

/**
 * A collaborator changed the item during the gesture (`made` -> `base`): where Zpět of the whole gesture goes – the
 * state before it (`was`) with their change; what both changed stays theirs.
 */
function dragStart(k: string, was: string | undefined, made: string | undefined, base: string | undefined): string | undefined {
  const [kind] = split(k);
  if (made === base || made === undefined || base === undefined || !hasOwn(TEXTS, kind)) return was;
  // (A card put into the chronology by the gesture: with their label it stays there.)
  if (was === undefined) return kind === 'chr' ? base : was;
  if (kind === 'link' || kind === 'seq') return rebaseEntry(k, made, was, base) ?? base;
  const [m, w, b] = [made, was, base].map((x) => JSON.parse(x) as Fields);
  return stableStringify(Object.keys({ ...m, ...w }).reduce((o, f) => rebaseFields({ [f]: m[f] }, { [f]: w[f] }, o, TEXTS[kind]) ?? o, b));
}

export class BoardHistory {
  private base: Entries = new Map();
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  /** The step later commits are merged into (one text-editing session, one drag …). */
  private open: Step | null = null;
  /** record() was called: the next commit starts a new step. */
  private fresh = false;
  private lastTag = '';
  private lastTime = 0;

  constructor(private limit = 100) {}

  /** A board was loaded: no history, `cur` is the baseline. */
  reset(cur: Entries) {
    this.base = cur;
    this.undoStack = [];
    this.redoStack = [];
    this.open = null;
    this.fresh = false;
    this.lastTag = '';
  }

  /**
   * Call before a change: the next commit starts a new undo step. Calls with the same `tag` within
   * 500 ms (e.g. arrow key presses) stay one step.
   */
  record(tag = '', now = Date.now()) {
    const same = !!tag && tag === this.lastTag && now - this.lastTime < 500 && !!this.open;
    this.lastTag = tag;
    this.lastTime = now;
    if (!same) this.fresh = true;
  }

  /** Call after a local change: what changed since the baseline becomes (part of) an undo step. */
  commit(cur: Entries) {
    const changed = new Set<string>();
    for (const [k, v] of cur) if (this.base.get(k) !== v) changed.add(k);
    for (const k of this.base.keys()) if (!cur.has(k)) changed.add(k);
    // Comments only travel with a beat that is created or deleted.
    for (const k of [...changed]) {
      if (!k.startsWith('com:')) continue;
      const bk = 'beat:' + k.slice(4);
      if (!changed.has(bk) || (this.base.has(bk) && cur.has(bk))) changed.delete(k);
    }
    if (changed.size) {
      if (this.fresh || !this.open) {
        this.open = { before: new Map(), after: new Map() };
        this.undoStack.push(this.open);
        if (this.undoStack.length > this.limit) this.undoStack.shift();
      }
      for (const k of changed) {
        const { before, after } = this.open;
        before.set(k, before.has(k) ? dragStart(k, before.get(k), after.get(k), this.base.get(k)) : this.base.get(k));
        this.open.after.set(k, cur.get(k));
      }
      this.redoStack = [];
      this.fresh = false;
    }
    this.base = cur;
  }

  /** A change that is not undoable (comments): becomes part of the baseline only. */
  absorb(cur: Entries) {
    this.base = cur;
  }

  /**
   * Collaborators' changes arrived: they become the baseline (never part of a local step).
   * Call `commit()` with the local data BEFORE it is replaced, so a change in progress (a drag on the
   * timeline changes the data while moving) is already in its step. `gesture`: a local gesture is
   * still running – its step stays open, so the rest of the gesture joins the same step.
   */
  external(cur: Entries, gesture = false) {
    this.base = cur;
    if (!gesture) this.open = null;
  }

  /** The step ↶ undoes now (its identity – another view's „Zpět“ undoes only its own step). */
  get top(): object | undefined {
    return this.undoStack[this.undoStack.length - 1];
  }

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }

  /** `frozen`: entries that may not be changed now – a step changing one is refused and stays. */
  undo(b: BeatBoardData, frozen?: (key: string) => boolean): UndoResult | null {
    const top = this.undoStack[this.undoStack.length - 1];
    if (!top) return null;
    if (touches(top, frozen)) return { applied: 0, skipped: 0, refused: true };
    const step = this.undoStack.pop()!;
    return this.flip(b, step.after, step.before, () => this.redoStack.push(step));
  }

  redo(b: BeatBoardData, frozen?: (key: string) => boolean): UndoResult | null {
    const top = this.redoStack[this.redoStack.length - 1];
    if (!top) return null;
    if (touches(top, frozen)) return { applied: 0, skipped: 0, refused: true };
    const step = this.redoStack.pop()!;
    return this.flip(b, step.before, step.after, () => this.undoStack.push(step));
  }

  /** Puts `to` back for every entry whose current value is still `from`, else the change `from` -> `to` alone. `done`: something was. */
  private flip(b: BeatBoardData, from: Change, to: Change, done: () => void): UndoResult {
    const cur = boardEntries(b);
    const set: Change = new Map();
    const left: string[] = [];
    // A beat is removed only when neither it nor anything that belongs to it changed since the step (discussion,
    // image, canvas position, card type) – else removing it would take that work with it.
    const blocked = new Set<string>();
    for (const [k, v] of to) {
      if (!k.startsWith('beat:') || v !== undefined || !cur.has(k)) continue;
      const id = k.slice(5);
      const comFrom = from.get(`com:${id}`) ?? '[]';
      const sat = [`img:${id}`, `pos:${id}`, `type:${id}`, `scn:${id}`, `chr:${id}`, `tag:${id}`, `wrk:c:${id}`];
      if (cur.get(k) !== from.get(k) || cur.get(`com:${id}`) !== comFrom || sat.some((s) => cur.get(s) !== from.get(s))) blocked.add(id);
    }
    // Likewise an act is removed only when none of its sequences changed since the step (a colleague's
    // sequence added to it meanwhile would go with it – D-057, D-142).
    const seqAct = (v: string | undefined) => {
      try {
        return v === undefined ? '' : String((JSON.parse(v) as { a?: unknown }).a ?? '');
      } catch {
        return '';
      }
    };
    for (const [k, v] of to) {
      if (!k.startsWith('act:') || v !== undefined || !cur.has(k)) continue;
      const id = k.slice(4);
      const keys = new Set([...cur.keys(), ...from.keys()].filter((x) => x.startsWith('seq:')));
      for (const sk of keys) {
        if (seqAct(cur.get(sk)) !== id && seqAct(from.get(sk)) !== id) continue;
        // … nor the assignment or status of one of them (D-174).
        if (cur.get(sk) !== from.get(sk) || cur.get(`wrk:q:${sk.slice(4)}`) !== from.get(`wrk:q:${sk.slice(4)}`)) blocked.add(`act:${id}`);
      }
      // … nor its own assignment or status (D-174).
      if (cur.get(`wrk:a:${id}`) !== from.get(`wrk:a:${id}`)) blocked.add(`act:${id}`);
    }
    // A sequence is removed only when its assignment and status did not change since the step (D-174).
    for (const [k, v] of to) {
      if (!k.startsWith('seq:') || v !== undefined || !cur.has(k)) continue;
      if (cur.get(`wrk:q:${k.slice(4)}`) !== from.get(`wrk:q:${k.slice(4)}`)) blocked.add(k);
    }
    const owner = (k: string) => (k.startsWith('wrk:c:') ? k.slice(6) : /^(beat|img|pos|type|scn|chr|tag):/.test(k) ? k.slice(k.indexOf(':') + 1) : '');
    // … and it keeps its links, unless the card at the other end goes.
    for (const [k, v] of to) {
      if (!k.startsWith('link:') || v !== undefined || !cur.has(k)) continue;
      const { f, t } = JSON.parse(cur.get(k)!) as CanvasLink;
      const ends = [f, t].filter((x): x is string => !!x);
      if (ends.some((x) => blocked.has(x)) && ends.every((x) => blocked.has(x) || !to.has(`beat:${x}`) || to.get(`beat:${x}`) !== undefined)) blocked.add(k);
    }
    // A card never goes back into a line a collaborator deleted meanwhile; one the step deleted comes back into the first line.
    const laneOf = (v: string | undefined) => (v === undefined ? undefined : (JSON.parse(v) as Partial<Beat>).laneId);
    const lostLane = (k: string, v: string | undefined) => {
      const lane = k.startsWith('beat:') && laneOf(v) !== laneOf(from.get(k)) ? laneOf(v) : undefined;
      return lane !== undefined && !cur.has(`lane:${lane}`) && to.get(`lane:${lane}`) === undefined;
    };
    for (const [k, v] of to) {
      if (k.startsWith('com:')) continue;
      const now = blocked.has(owner(k)) || blocked.has(k) ? null : lostLane(k, v) ? (cur.has(k) || from.get(k) !== undefined || !b.lanes.length ? null : stableStringify({ ...(JSON.parse(v!) as Beat), laneId: b.lanes[0].id })) : cur.get(k) === from.get(k) ? v : rebaseEntry(k, from.get(k), v, cur.get(k));
      if (now === null) left.push(k);
      else set.set(k, now);
    }
    // A line is removed only when no card stays in it (a collaborator's would be left without a line).
    for (const [k, v] of [...set]) {
      if (!k.startsWith('lane:') || v !== undefined || !cur.has(k)) continue;
      const used = [...cur.keys()].some((x) => x.startsWith('beat:') && laneOf(set.has(x) ? set.get(x) : cur.get(x)) === k.slice(5));
      if (!used) continue;
      // (… and where it is)
      for (const x of [k, 'lanes']) if (set.delete(x)) left.push(x);
    }
    // A beat brought back gets its discussion back.
    for (const [k, v] of to) {
      if (!k.startsWith('com:')) continue;
      const bk = 'beat:' + k.slice(4);
      if (set.has(bk) && set.get(bk) !== undefined && !cur.has(bk)) set.set(k, v);
    }
    applyEntries(b, set);
    this.base = boardEntries(b);
    this.open = null;
    this.fresh = false;
    // What was left alone is no part of the step any more: the opposite direction must not do it either.
    noteDone(from, to, cur, set, /^(?!com:)/);
    for (const k of left) {
      from.delete(k);
      to.delete(k);
    }
    const applied = [...set.keys()].filter((k) => !k.startsWith('com:')).length;
    if (applied) done();
    return { applied, skipped: left.length };
  }
}
