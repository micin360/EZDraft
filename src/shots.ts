/**
 * Shot list of the scenes (#271, D-144): numbering, grouping by scene, edits and the history of Zpět /
 * Znovu by items. Pure logic (no DOM), testable in Node.
 *
 * A shot belongs to a scene by the id of the scene's heading. Its number is automatic – the scene's number
 * and a letter by its position in the scene (12A, 12B … Z, AA …; a scene „12A“ gives 12A-A) – the free
 * name stands next to it. A shot
 * whose scene is gone is „bez scény“: kept (default) or deleted with the scene (project option, D-144).
 *
 * History (like the Beat Board's, D-057): the shot list is flattened into entries – one per shot, its image
 * apart, the order of each scene's shots, the options. A step remembers only the entries it changed; it is
 * undone only where every entry still has the step's value (all or nothing, as the script – D-140), except
 * the order of a scene, which is rebased onto a collaborator's additions / removals.
 */
import { cleanShot, SHOT_ANGLES, SHOT_DESC_MAX, SHOT_MOVE_MAX, SHOT_NAME_MAX, SHOTS_MAX, SHOT_SIZES, shotsPartial, uid, type Project, type Shot, type ShotOpts } from './types';
import type { SceneInfo } from './scenes';
import { stableStringify } from './cloud/engine';
import { isDone, noteDone, rebaseJson } from './undorebase';

/** Suggestions of the camera movement (free text). */
export const MOVE_SUGGESTIONS: readonly string[] = ['statický', 'švenk', 'náklon', 'jízda', 'steadicam', 'z ruky', 'zoom', 'jeřáb', 'dron'];

/** 0 → A, 25 → Z, 26 → AA, 27 → AB … */
export function shotLetters(i: number): string {
  let n = Math.max(0, Math.floor(i));
  let s = '';
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

/** The label of a size key: „MS“; a newer app's key = „Jiná“; none = ''. */
export function sizeLabel(key: string): string {
  if (!key) return '';
  return SHOT_SIZES.find((x) => x.id === key)?.label ?? 'Jiná';
}
/** The label of an angle key; a newer app's key = „Jiný“; none = ''. */
export function angleLabel(key: string, short = false): string {
  if (!key) return '';
  const a = SHOT_ANGLES.find((x) => x.id === key);
  if (!a) return 'Jiný';
  return short ? a.label.replace(/\s*\(.*\)$/, '') : a.label;
}

/** Shots of a scene (or of no scene) as shown: one scene's group. */
export interface ShotGroup {
  /** The scene; null = shots whose scene is gone („Záběry bez scény“). */
  scene: SceneInfo | null;
  shots: Shot[];
}

/** The shots of a project, empty when unknown. */
export const shotsOf = (p: Pick<Project, 'shots'>): Shot[] => p.shots ?? [];

/**
 * Shots by scene in the script's order (each in the list's order); shots of scenes that are gone last, in
 * one group with `scene` null (only when there are any). `withEmpty`: scenes without shots too.
 */
export function shotGroups(shots: readonly Shot[], scenes: readonly SceneInfo[], withEmpty = false): ShotGroup[] {
  const by = new Map<string, Shot[]>();
  for (const s of shots) {
    const list = by.get(s.sceneId);
    if (list) list.push(s);
    else by.set(s.sceneId, [s]);
  }
  const out: ShotGroup[] = [];
  const known = new Set<string>();
  for (const sc of scenes) {
    known.add(sc.id);
    const list = by.get(sc.id) ?? [];
    if (list.length || withEmpty) out.push({ scene: sc, shots: list });
  }
  const orphans = shots.filter((s) => !known.has(s.sceneId));
  if (orphans.length) out.push({ scene: null, shots: orphans });
  return out;
}

/** Automatic numbers of all shots: scene number + letter (12A); shots without a scene „—A“, „—B“ … */
export function shotNumbers(shots: readonly Shot[], scenes: readonly SceneInfo[]): Map<string, string> {
  const out = new Map<string, string>();
  // A scene number ending with a letter (a locked „12A“) gets a hyphen: „12A-B“, never „12AB“.
  for (const g of shotGroups(shots, scenes)) {
    const label = g.scene ? g.scene.label : '—';
    const sep = /[A-Za-z]$/.test(label) ? '-' : '';
    g.shots.forEach((s, i) => out.set(s.id, `${label}${sep}${shotLetters(i)}`));
  }
  return out;
}

/** Shots whose scene is not among `sceneIds`. */
export function orphanShots(shots: readonly Shot[], sceneIds: ReadonlySet<string>): Shot[] {
  return shots.filter((s) => !sceneIds.has(s.sceneId));
}

// ------------------------------------------------------------------ edits (the caller records the history)

/** The project's shot list, made known when it was unknown (an older app's file – D-144). */
export function ensureShots(p: Project): Shot[] {
  if (!p.shots) {
    p.shots = [];
    shotsPartial.add(p);
  }
  return p.shots;
}

export function newShot(sceneId: string, patch: Partial<Shot> = {}): Shot {
  return { id: uid(), sceneId, name: '', size: '', angle: '', move: '', description: '', ...patch };
}

/** Index after which a new shot of `sceneId` goes: after `after` (a shot of it), else after its last shot. */
function insertAt(list: Shot[], sceneId: string, after?: string): number {
  const at = after ? list.findIndex((s) => s.id === after && s.sceneId === sceneId) : -1;
  if (at >= 0) return at + 1;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].sceneId === sceneId) return i + 1;
  return list.length;
}

/** Adds a shot to the scene, after `after` (or as its last); returns it. */
/** No room for another shot (SHOTS_MAX: a longer list is cut when read). */
export function shotsFull(p: Project): boolean {
  return (p.shots?.length ?? 0) >= SHOTS_MAX;
}

export function addShot(p: Project, sceneId: string, after?: string, patch: Partial<Shot> = {}): Shot {
  const list = ensureShots(p);
  const s = newShot(sceneId, patch);
  list.splice(insertAt(list, sceneId, after), 0, s);
  return s;
}

/** Moves a shot one place up / down within its scene; false = it is first / last already. */
export function moveShot(p: Project, id: string, dir: -1 | 1): boolean {
  const list = p.shots;
  if (!list) return false;
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return false;
  let j = i + dir;
  while (j >= 0 && j < list.length && list[j].sceneId !== list[i].sceneId) j += dir;
  if (j < 0 || j >= list.length) return false;
  [list[i], list[j]] = [list[j], list[i]];
  return true;
}

export function deleteShot(p: Project, id: string): boolean {
  const list = p.shots;
  const i = list ? list.findIndex((s) => s.id === id) : -1;
  if (i < 0) return false;
  list!.splice(i, 1);
  return true;
}

/** Gives a shot another scene (a shot without a scene assigned again): it goes last in that scene. */
export function assignShot(p: Project, id: string, sceneId: string): boolean {
  const list = p.shots;
  const i = list ? list.findIndex((s) => s.id === id) : -1;
  if (i < 0 || list![i].sceneId === sceneId) return false;
  const [s] = list!.splice(i, 1);
  s.sceneId = sceneId;
  list!.splice(insertAt(list!, sceneId), 0, s);
  return true;
}

/** Deletes the shots of the scenes; returns how many. */
export function removeSceneShots(p: Project, sceneIds: ReadonlySet<string>): number {
  const list = p.shots;
  if (!list) return 0;
  const keep = list.filter((s) => !sceneIds.has(s.sceneId));
  const n = list.length - keep.length;
  if (n) p.shots = keep;
  return n;
}

/**
 * The option „smazat se scénou“ after a local edit of the script: deletes the shots of scenes whose heading
 * is gone from the script (`before` / `now` = the ids of all the script's elements, not only headings – a
 * heading turned into another element keeps its shots, without a scene until it is a heading again).
 * Returns the step (for the script's Zpět) and how many shots went; null = nothing deleted.
 */
export function deleteGoneScenesShots(p: Project, before: ReadonlySet<string>, now: ReadonlySet<string>): { step: ShotStep; count: number } | null {
  if (orphanMode(p) !== 'delete' || !p.shots?.length) return null;
  const gone = new Set([...before].filter((id) => !now.has(id)));
  if (!gone.size) return null;
  const was = shotEntries(p);
  const count = removeSceneShots(p, gone);
  if (!count) return null;
  const step = diffShots(was, shotEntries(p));
  return step ? { step, count } : null;
}

/** Sets the project option of deleted scenes' shots (absent = keep them). */
export function setOrphanMode(p: Project, mode: 'keep' | 'delete') {
  if (mode === 'delete') p.shotOpts = { orphans: 'delete' };
  else delete p.shotOpts;
}
export const orphanMode = (p: Pick<Project, 'shotOpts'>): 'keep' | 'delete' => (p.shotOpts?.orphans === 'delete' ? 'delete' : 'keep');

// ------------------------------------------------------------------ history (Zpět / Znovu)

/** key -> value: `shot:<id>` (JSON without the image), `simg:<id>` (the image), `order:<sceneId>` (ids), `opts`. */
export type ShotEntries = Map<string, string>;
type Change = Map<string, string | undefined>;
export interface ShotStep {
  before: Change;
  after: Change;
}

export function shotEntries(p: Pick<Project, 'shots' | 'shotOpts'>): ShotEntries {
  const e: ShotEntries = new Map();
  const order = new Map<string, string[]>();
  for (const s of p.shots ?? []) {
    const { image, ...rest } = s;
    e.set(`shot:${s.id}`, stableStringify(rest));
    if (image) e.set(`simg:${s.id}`, image);
    const o = order.get(s.sceneId);
    if (o) o.push(s.id);
    else order.set(s.sceneId, [s.id]);
  }
  for (const [sc, ids] of order) e.set(`order:${sc}`, JSON.stringify(ids));
  if (p.shotOpts) e.set('opts', stableStringify(p.shotOpts));
  return e;
}

/** What changed between two states; null = nothing. */
export function diffShots(a: ShotEntries, b: ShotEntries): ShotStep | null {
  const before: Change = new Map();
  const after: Change = new Map();
  for (const k of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(k) === b.get(k)) continue;
    before.set(k, a.get(k));
    after.set(k, b.get(k));
  }
  return before.size ? { before, after } : null;
}

const parseIds = (v: string | undefined): string[] => {
  if (v === undefined) return [];
  try {
    const x: unknown = JSON.parse(v);
    return Array.isArray(x) ? x.filter((y): y is string => typeof y === 'string') : [];
  } catch {
    return [];
  }
};

/**
 * The order `from` → `to` put onto `cur` (a collaborator changed the scene's shots meanwhile): additions and
 * removals of the step are made in `cur`; a reordering only when the ids it moved are still in `from`'s
 * order. Null = it can't be applied.
 */
export function rebaseOrder(from: string[], to: string[], cur: string[]): string[] | null {
  if (from.join('\n') === cur.join('\n')) return to;
  const inFrom = new Set(from);
  const inTo = new Set(to);
  const inCur = new Set(cur);
  const both = (x: string) => inFrom.has(x) && inTo.has(x);
  // Removals of the step.
  let out = cur.filter((x) => !(inFrom.has(x) && !inTo.has(x)));
  // A reordering of the shots the step kept – only while they are still in the order it found.
  const keptFrom = from.filter((x) => both(x) && inCur.has(x));
  const keptTo = to.filter((x) => both(x) && inCur.has(x));
  if (keptFrom.join('\n') !== keptTo.join('\n')) {
    if (out.filter(both).join('\n') !== keptFrom.join('\n')) return null;
    let k = 0;
    out = out.map((x) => (both(x) ? keptTo[k++] : x));
  }
  // Additions: after the nearest earlier id of `to` that is there, else first.
  to.forEach((x, i) => {
    if (inFrom.has(x) || out.includes(x)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const q = out.indexOf(to[j]);
      if (q >= 0) {
        at = q + 1;
        break;
      }
    }
    out.splice(at, 0, x);
  });
  return out;
}

/** Writes entries into the project's shot list (undefined = remove). */
function writeShots(p: Project, set: Change) {
  const cur = shotEntries(p);
  for (const [k, v] of set) {
    if (v === undefined) cur.delete(k);
    else cur.set(k, v);
  }
  // Only the shots the step names are rebuilt; the others stay as they are (a rebuild would tidy their
  // text – spaces – and a later step of theirs would then look changed by a collaborator).
  const touched = new Set<string>();
  for (const k of set.keys()) if (k.startsWith('shot:') || k.startsWith('simg:')) touched.add(k.slice(5));
  const kept = new Map((p.shots ?? []).map((s) => [s.id, s] as const));
  const byId = new Map<string, Shot>();
  for (const [k, v] of cur) {
    if (!k.startsWith('shot:')) continue;
    const old = kept.get(k.slice(5));
    if (old && !touched.has(old.id)) {
      byId.set(old.id, old);
      continue;
    }
    try {
      const raw = JSON.parse(v) as Shot;
      const s = cleanShot({ ...raw, image: cur.get(`simg:${k.slice(5)}`) });
      if (!s) continue;
      // (Spaces as they were typed: the step before this one begins there.)
      for (const f of ['name', 'move'] as const) if (raw[f]?.replace(/\s+/g, ' ').trim() === s[f]) s[f] = raw[f];
      byId.set(s.id, s);
    } catch {
      /* unreadable: left out */
    }
  }
  // Scenes in the order they come in the list now, new ones after.
  const scenes: string[] = [];
  for (const s of p.shots ?? []) if (!scenes.includes(s.sceneId)) scenes.push(s.sceneId);
  for (const s of byId.values()) if (!scenes.includes(s.sceneId)) scenes.push(s.sceneId);
  const out: Shot[] = [];
  const placed = new Set<string>();
  for (const sc of scenes) {
    for (const id of parseIds(cur.get(`order:${sc}`))) {
      const s = byId.get(id);
      if (s && s.sceneId === sc && !placed.has(id)) {
        out.push(s);
        placed.add(id);
      }
    }
    for (const s of byId.values()) if (s.sceneId === sc && !placed.has(s.id)) (out.push(s), placed.add(s.id));
  }
  ensureShots(p);
  p.shots = out;
  const opts = cur.get('opts');
  let o: ShotOpts | undefined;
  try {
    o = opts ? (JSON.parse(opts) as ShotOpts) : undefined;
  } catch {
    o = undefined;
  }
  if (o?.orphans === 'delete') p.shotOpts = { orphans: 'delete' };
  else delete p.shotOpts;
}

/** The written texts of a shot, with their longest length. */
const TEXTS = { name: SHOT_NAME_MAX, move: SHOT_MOVE_MAX, description: SHOT_DESC_MAX };

/**
 * Undoes / redoes a step on the project as it is now. All or nothing: false (nothing changed) when a collaborator
 * changed the same meanwhile – a scene's order is rebased (rebaseOrder), so is a shot changed elsewhere (rebaseFields).
 */
export function applyShotStep(p: Project, step: ShotStep, dir: 'undo' | 'redo'): boolean {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const cur = shotEntries(p);
  const set: Change = new Map();
  for (const [k, want] of to) {
    if (k.startsWith('order:')) {
      const o = rebaseOrder(parseIds(from.get(k)), parseIds(want), parseIds(cur.get(k)));
      if (!o) return false;
      set.set(k, o.length ? JSON.stringify(o) : undefined);
      continue;
    }
    // Changed by a collaborator too: only the step's own change, theirs stays (D-278).
    const v = cur.get(k) === from.get(k) ? want : k.startsWith('shot:') ? rebaseJson(from.get(k), want, cur.get(k), TEXTS) : null;
    if (v === null) return false;
    set.set(k, v);
  }
  if (isDone(cur, set)) return false;
  writeShots(p, set);
  noteDone(from, to, cur, set, /^shot:/);
  return true;
}

interface HistStep extends ShotStep {
  /** Typing into one field of one shot: later keystrokes within GROUP_MS join the step. */
  group?: string;
  at: number;
}
const GROUP_MS = 1500;
const LIMIT = 200;

/** Zpět / Znovu of the shot list (one per project; cleared when another project is loaded). */
export class ShotHistory {
  private undoStack: HistStep[] = [];
  private redoStack: HistStep[] = [];
  constructor(private clock: () => number = () => Date.now()) {}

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

  /** After an edit: `before` = the entries before it (shotEntries). `group`: typing that may join the last step. */
  record(before: ShotEntries, p: Project, group?: string) {
    const d = diffShots(before, shotEntries(p));
    if (!d) return;
    const now = this.clock();
    const top = this.undoStack[this.undoStack.length - 1];
    this.redoStack = [];
    // Typing joins the last step only when nothing changed in between (a collaborator's edit of the same
    // shot would otherwise become part of the step and Zpět would take it back too).
    const joins = !!group && !!top && top.group === group && now - top.at < GROUP_MS && [...d.before].every(([k, v]) => !top.after.has(k) || top.after.get(k) === v);
    if (joins && top) {
      for (const [k, v] of d.before) if (!top.before.has(k)) top.before.set(k, v);
      for (const [k, v] of d.after) top.after.set(k, v);
      top.at = now;
      return;
    }
    this.undoStack.push({ ...d, group, at: now });
    if (this.undoStack.length > LIMIT) this.undoStack.shift();
  }

  /** Ends a typing group (the next keystroke starts a new step). */
  seal() {
    const top = this.undoStack[this.undoStack.length - 1];
    if (top) top.group = undefined;
  }

  /** 'none' = nothing to undo; 'skipped' = a collaborator changed it meanwhile (the step is used up). */
  undo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.undoStack.pop();
    if (!s) return 'none';
    if (!applyShotStep(p, s, 'undo')) return 'skipped';
    this.redoStack.push({ ...s, group: undefined });
    return 'ok';
  }

  redo(p: Project): 'ok' | 'skipped' | 'none' {
    const s = this.redoStack.pop();
    if (!s) return 'none';
    if (!applyShotStep(p, s, 'redo')) return 'skipped';
    this.undoStack.push({ ...s, group: undefined });
    return 'ok';
  }
}
