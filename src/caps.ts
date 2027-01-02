/**
 * The level of the app that wrote a version of a project (D-098): `rev.lv` in the save stamp. Older
 * apps drop it when they read or save a project (they build `rev` from its known fields only), so a
 * version without it was last written by an older app. Missing = 1.
 *
 * Bump `APP_LEVEL` when older apps would misread something this one writes, or drop it when they save
 * (#149, D-114: a new section of the project – a newer device then tells that an older app saved the
 * project, and which of the parts it knew are missing now); behaviour that older apps would misread is
 * written only when both versions of a merge come from a level that has it. A write level (`rev.rw`)
 * only for a change whose loss would damage the script or its structure (D-099).
 *
 * Levels: 2 = narrow conflict markers, `rev.lv` / `rev.rw` (D-098, D-099); 3 = the canvas' causal links
 * and further scenes of a card (D-111, D-112); 4 = the story's chronology (D-119); 5 = one list of story
 * lines (D-132) – the first write level: an older app would edit the old list of plot lines, which is only
 * a mirror now, so every project this app saves (or a shared one it writes) is read-only for older apps;
 * 6 = sequences of acts (D-142) – a project with at least one is written at level 6 (older apps would drop
 * them when saving, so they open it read-only); 7 = tags of cards (D-143) – further lines, characters and
 * places, story value and role; a project with a tagged card is written at level 7 (as sequences);
 * 8 = the shot list (D-144) – a project with a shot (or a shot option) is written at level 8;
 * 9 = colours of the script (D-147) – `lv` only: an older app may still edit the project, its saving drops
 * the colours (they don't damage the script) and a newer device names them as missing (D-114);
 * 10 = the target page count and fitted layout (D-148) – `lv` only, as the colours: an older app's saving
 * drops them (the pages are standard again) and a newer device names them as missing;
 * 11 = research notes, sources and citations (D-149) – a project with any is written at level 11 (older
 * apps would drop them when saving, so they open it read-only – as shots);
 * 12 = the width preset and the sentence rule of the pages (#298) – `lv` only, as the layout: an older
 * app's saving drops them (Standard 60, breaks at sentences again) and a newer device names them as missing;
 * 13 = shot, general text and act break elements of the script (D-153) – a project with one is written at
 * level 13 (an older app drops such an element with its text when it reads the project, so it opens it
 * read-only – as shots).
 *
 * From D-185 (before the release) there are no more levels by feature: `APP_LEVEL` is the format number
 * `FORMAT_LEVEL` (src/format.ts), raised only by the merge gate, and every project this app saves – a file,
 * Drive, a copy, a backup, a merge of files, the shared document – is written at it (`contentLevel`), so an
 * app with a lower number opens it read-only. The levels and the notice D-114 above keep working for the parts
 * they name; new parts get neither a level nor a place in CANVAS_PARTS.
 */
import { FORMAT_LEVEL } from './format';
import { ELEMENTS_LEVEL, NEW_ELEMENTS, normalizeProject, type ElementType, LINES_LEVEL, normalizeRev, REV_ANC_MAX, type Project } from './types';

/** The level of this app: the format number (D-185). */
export const APP_LEVEL = FORMAT_LEVEL;
/** The level that knows the target page count and fitted layout (D-148). */
export const LAYOUT_LEVEL = 10;
/** The level that knows the width preset and the sentence rule of the pages (#298). */
export const RULES_LEVEL = 12;
/** Narrow conflict markers (#112): written only when both sides are at least this level. */
export const LV_NARROW_MARKERS = 2;

type Stamped = Pick<Project, 'rev'> | null | undefined;

/** The level of the app that wrote this version (1 = an app before levels). */
export const levelOf = (p: Stamped): number => p?.rev?.lv ?? 1;

/**
 * The lowest app level that may write this version (D-099, `rev.rw`; missing = 1, anyone). Set only by a
 * change older apps can't keep (their saving would drop or spoil it) – a newer behaviour they merely
 * read differently raises `lv` alone (D-098). Damaged = unreadable, as if newer (normalizeRev).
 */
export const writeLevelOf = (p: Stamped): number => p?.rev?.rw ?? 1;

/**
 * A shared document's write level (`f/rw`, #140) taken into a project's stamp: only raised, and only up to
 * this app's level (a higher one makes the session read-only – such a project is never saved here). So the
 * owner's file and a guest's copy keep the level when saved, and an older app opens them read-only (D-099).
 */
export function withWriteLevel(rev: Project['rev'], rw: number): Project['rev'] {
  if (rw < 2 || rw > APP_LEVEL || rw <= ((rev?.rw ?? 1) as number)) return rev;
  return { ...(rev ?? { updatedAt: 0, version: 0 }), rw };
}

/**
 * The stamp of a copy written without a new save (web download of „Uložit jako“, a conflict copy, a version):
 * raised to the level its content needs (D-142 – a sequence makes it read-only for older apps), with a save id
 * of its own coming from the version's (#554 – its content may hold more than that save: never taken for it).
 */
export function copyRev(p: Project): Project['rev'] {
  const rev = withWriteLevel(p.rev, contentLevel(p));
  return rev ? { ...rev, ...stampFrom(rev, undefined, true) } : rev;
}

/**
 * A project's JSON downloaded as it is (a backup, unsent or discarded changes, a device copy) with its stamp
 * raised to the level its content needs, as copyRev (G4 of #297: an older app opens it read-only instead of
 * dropping the new elements with their text). Anything else – not a project, nothing to raise – unchanged.
 */
export function withContentLevelJson(json: string): string {
  try {
    const raw = JSON.parse(json) as Record<string, unknown> | null;
    // Only a project (it has a script): anything else is never given a stamp.
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.blocks)) return json;
    const p = normalizeProject(JSON.parse(json));
    const rev = withWriteLevel(p.rev, contentLevel(p));
    if (!rev || rev === p.rev) return json;
    const r = raw.rev && typeof raw.rev === 'object' && !Array.isArray(raw.rev) ? (raw.rev as Record<string, unknown>) : { updatedAt: rev.updatedAt, version: rev.version };
    return JSON.stringify({ ...raw, rev: { ...r, rw: rev.rw } }, null, 2);
  } catch {
    return json;
  }
}

/** Written by a newer app this one must not write over (#128): opened read-only, never merged or saved into. */
export const tooNew = (p: Stamped): boolean => writeLevelOf(p) > APP_LEVEL;

/** The same for a project's JSON (as read from a file, Drive or the device), without reading the rest. */
export const tooNewJson = (json: string | undefined): boolean => !!json && levelAbove(json) && tooNew(stampOf(json));
/** A write level above this app's may be in the JSON: asked with every save – none there = the whole isn't read (#825). */
function levelAbove(json: string): boolean {
  for (let at = json.indexOf('"rw"'); at >= 0; at = json.indexOf('"rw"', at + 4)) {
    const n = /^\s*:\s*(\d+)\s*[,}]/.exec(json.slice(at + 4, at + 40));
    if (!n || Number(n[1]) > APP_LEVEL || Number(n[1]) < 1) return true; // (0 = damaged: told by reading it)
  }
  return false;
}

/** Something would be merged or written over a version of a newer app (#128): refused, nothing written. */
export class NewerVersion extends Error {
  constructor() {
    super('Projekt uložila novější verze EZDraftu – tato verze do něj nezapisuje. Aktualizujte EZDraft.');
  }
}

/**
 * The save stamp: the next version, now, written by this app's level. The write level is the format number
 * (D-185; before it at least one list of lines, D-132, and the level of the content): older apps open it
 * read-only.
 */
export function nextRev(p: Stamped, now = Date.now()): NonNullable<Project['rev']> {
  // D-185: always the format number (a higher one is never saved here – tooNew).
  // Its own id and the saves it comes from (#554).
  return { updatedAt: now, version: (p?.rev?.version ?? 0) + 1, lv: APP_LEVEL, rw: APP_LEVEL, ...stampFrom(p?.rev) };
}

/*
 * The record of the saves a version comes from (#554): a version vector. A save's id is `<writer>.<n>`: the n-th
 * save of a writer – and a writer's saves are one line, each made from the one before: a save made from anything
 * else than the writer's last save starts a new writer (an app's window, another project, a retry from an older
 * version). `anc` = for every writer the last of its saves the version comes from (itself included), the writers
 * advanced latest first, at most REV_ANC_MAX: a version comes from `<w>.<n>` exactly when its `anc[w]` >= n.
 */
let writer = '';
let issued = 0;
let lastIssued: string | null = null;

/** A writer's id (#554): 10 random characters of [a-z0-9]. */
function writerId(): string {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

/** A new save's id made from `parent` (#554): the writer's next save when made from its last one, else a new writer's first. */
function issue(parent: string | undefined): string {
  if (!writer || !parent || parent !== lastIssued) {
    writer = writerId();
    issued = 0;
  }
  lastIssued = `${writer}.${++issued}`;
  return lastIssued;
}

/** A save id's writer and number (#554); unreadable = null. */
function parseId(id: string | undefined): [string, number] | null {
  const m = id ? /^([a-z0-9]{6,24})\.(\d{1,9})$/.exec(id) : null;
  return m ? [m[1], Number(m[2])] : null;
}

/** Both records joined (#554): each writer's later save, the writers taken in turn (the latest of both kept when cut). */
function joinVectors(a: Record<string, number> | undefined, b: Record<string, number> | undefined): Record<string, number> {
  const x = Object.entries(a ?? {});
  const y = Object.entries(b ?? {});
  const out: Record<string, number> = {};
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    for (const e of [x[i], y[i]]) if (e && !(Object.prototype.hasOwnProperty.call(out, e[0]) && out[e[0]] >= e[1])) out[e[0]] = e[1];
  }
  return out;
}

/**
 * The record of a new save made from these versions (#554): its own id first, then theirs (at most REV_ANC_MAX
 * writers). `alone`: a writer of its own that never goes on (a copy – the window's next save stays on its line).
 */
function stampFrom(a: Project['rev'] | undefined, b?: Project['rev'], alone = false): { id: string; anc: Record<string, number> } {
  const id = alone ? `${writerId()}.1` : issue(a?.id);
  const [w, n] = parseId(id)!;
  const joined = joinVectors(a?.anc, b?.anc);
  const anc: Record<string, number> = { [w]: n };
  for (const [k, v] of Object.entries(joined)) {
    if (Object.keys(anc).length >= REV_ANC_MAX) break;
    if (k !== w) anc[k] = v;
  }
  return { id, anc };
}

/** The record of a merge of two versions (#554): a save of its own coming from both. */
export function mergedStamp(local: Project['rev'] | undefined, remote: Project['rev'] | undefined): { id: string; anc: Record<string, number> } {
  return stampFrom(local, remote);
}

/**
 * Whether `other` comes from the save `base` is (#554): that writer's save among the ones it comes from. Not known
 * (a version without the record, the same save with another content, a writer dropped from a record that kept
 * REV_ANC_MAX others) = no: the caller merges cautiously – nothing either version lacks is taken for a deletion.
 */
export function follows(base: Stamped, other: Stamped): boolean {
  const b = parseId(base?.rev?.id);
  const anc = other?.rev?.anc;
  if (!b || !anc || other?.rev?.id === base?.rev?.id || !Object.prototype.hasOwnProperty.call(anc, b[0])) return false;
  return anc[b[0]] >= b[1];
}

/**
 * The write level a project this app writes needs: the format number for any project (D-185 – before it
 * ELEMENTS_LEVEL, RESEARCH_LEVEL, SHOTS_LEVEL, TAGS_LEVEL or SEQ_LEVEL by content). None = 0.
 */
export function contentLevel(p: Stamped | Partial<Project>): number {
  return p ? APP_LEVEL : 0;
}

/** The save stamp of a project's JSON (as `normalizeProject` reads it), without reading the rest; none = null. */
export function stampOf(json: string): Pick<Project, 'rev'> | null {
  try {
    const r = (JSON.parse(json) as { rev?: unknown } | null)?.rev;
    return r && typeof r === 'object' ? { rev: normalizeRev(r as NonNullable<Project['rev']>) } : null;
  } catch {
    return null;
  }
}

/**
 * Whether an older app saved the project here since this device last knew it (#127): the version this
 * device knew (`base`) was written at level 2 or more, the one there now (`other`) at a lower level and
 * is newer. Not for a project an older app made (its base has no level), a file from elsewhere (no
 * base) or an older version brought back (not newer).
 */
export function olderSaved(base: Stamped, other: Stamped): boolean {
  const b = levelOf(base);
  return b >= 2 && levelOf(other) < b && savedSince(base, other);
}

/** `other` is a later save than `base` (a higher revision or a later time); either without a stamp = no. */
export function savedSince(base: Stamped, other: Stamped): boolean {
  if (!base?.rev || !other?.rev) return false;
  return other.rev.version > base.rev.version || other.rev.updatedAt > base.rev.updatedAt;
}

/**
 * The canvas parts an older app drops when it saves (it doesn't know them) – in the order they are named.
 * Closed (D-185): new parts are not added – a project of a newer format is read-only for older apps instead.
 */
export const CANVAS_PARTS = ['pos', 'type', 'links', 'scenes', 'chrono', 'seq', 'tags', 'shots', 'colors', 'layout', 'research', 'rules', 'elements'] as const;
export type CanvasPart = (typeof CANVAS_PARTS)[number];

/**
 * The canvas parts `base` (a project's JSON this device knew) has with something in them that `other` (the
 * version an older app saved since) doesn't have at all (#149): what that app may have left out. Only a
 * part missing altogether counts – an empty one is known (the user emptied it). Unreadable = none.
 */
export function droppedParts(base: string, other: string): CanvasPart[] {
  // The shot list (D-144) is a part of the project, not of the canvas: read beside the canvas' parts.
  const canvas = (json: string): Record<string, unknown> | null => {
    try {
      const p = JSON.parse(json) as { beatBoard?: { canvas?: unknown }; shots?: unknown; scriptColors?: unknown; pageLayout?: unknown; research?: unknown; blocks?: unknown } | null;
      const c = p?.beatBoard?.canvas;
      const out: Record<string, unknown> = c && typeof c === 'object' && !Array.isArray(c) ? { ...(c as Record<string, unknown>) } : {};
      if (p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(p, 'shots')) out.shots = Array.isArray(p.shots) && p.shots.length ? { n: p.shots.length } : {};
      // The script's colours (D-147) too: something in them = a rule or a character's own colour.
      if (p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(p, 'scriptColors')) {
        const sc = p.scriptColors as { rules?: unknown; chars?: unknown } | null;
        const n = (Array.isArray(sc?.rules) ? sc.rules.length : 0) + (sc?.chars && typeof sc.chars === 'object' ? Object.keys(sc.chars).length : 0);
        out.colors = n ? { n } : {};
      }
      // The target page count and fitted layout (D-148): absent = none (the standard), so only a layout counts.
      if (p && typeof p === 'object' && p.pageLayout && typeof p.pageLayout === 'object') {
        const l = p.pageLayout as { width?: unknown; breakAnywhere?: unknown };
        out.layout = { ...(l as object) };
        // The rules of the pages (#298) inside the layout: an app before them keeps the layout, drops these.
        out.rules = { ...(l.width !== undefined ? { width: l.width } : {}), ...(l.breakAnywhere !== undefined ? { breakAnywhere: l.breakAnywhere } : {}) };
        if (!Object.keys(out.rules as object).length) delete out.rules;
      }
      // Research (D-149): something in it = a note, a source or a citation.
      if (p && typeof p === 'object' && Object.prototype.hasOwnProperty.call(p, 'research')) {
        const r = p.research as { notes?: unknown; refs?: unknown; cites?: unknown } | null;
        const len = (v: unknown) => (Array.isArray(v) ? v.length : 0);
        const n = len(r?.notes) + len(r?.refs) + len(r?.cites);
        out.research = n ? { n } : {};
      }
      // The new element types (D-153): an older app drops such elements, so none left = missing.
      if (p && typeof p === 'object' && Array.isArray(p.blocks)) {
        const n = (p.blocks as unknown[]).filter((b) => !!b && typeof b === 'object' && NEW_ELEMENTS.includes((b as { type?: unknown }).type as ElementType)).length;
        if (n) out.elements = { n };
      }
      return Object.keys(out).length || (c && typeof c === 'object') ? out : null;
    } catch {
      return null;
    }
  };
  const b = canvas(base);
  const full = (v: unknown) => !!v && typeof v === 'object' && Object.keys(v).length > 0;
  const had = b ? CANVAS_PARTS.filter((k) => full(b[k])) : [];
  if (!had.length) return []; // nothing to lose: the other version isn't read
  const o = canvas(other) ?? {};
  // The layout (D-148) is left out by this app too when it is the standard without a target: missing only
  // counts in a version written by an app before layouts (G4 – never a false „older app“ notice).
  const lv = levelOf(stampOf(other));
  const knowsLayout = lv >= LAYOUT_LEVEL;
  const knowsRules = lv >= RULES_LEVEL;
  // The new element types (D-153) are missing too when the user changed the last one to another type:
  // only an app before them drops them (G4 – never a false „older app“ notice).
  const knowsElements = lv >= ELEMENTS_LEVEL;
  return had.filter((k) => !Object.prototype.hasOwnProperty.call(o, k) && !(k === 'layout' && knowsLayout) && !(k === 'rules' && knowsRules) && !(k === 'elements' && knowsElements));
}
