/**
 * The level of the app that wrote a version of a project (D-098): `rev.lv` in the save stamp. Older
 * apps drop it when they read or save a project (they build `rev` from its known fields only), so a
 * version without it was last written by an older app. Missing = 1.
 *
 * Bump `APP_LEVEL` when older apps would misread something this one writes; behaviour that older apps
 * would misread is written only when both versions of a merge come from a level that has it.
 */
import { normalizeRev, type Project } from './types';

/** The level of this app. */
export const APP_LEVEL = 2;
/** Narrow conflict markers (#112): written only when both sides are at least this level. */
export const LV_NARROW_MARKERS = 2;

type Stamped = Pick<Project, 'rev'> | null | undefined;

/** The level of the app that wrote this version (1 = an app before levels). */
export const levelOf = (p: Stamped): number => p?.rev?.lv ?? 1;

/** The save stamp: the next version, now, written by this app's level. */
export function nextRev(p: Stamped, now = Date.now()): NonNullable<Project['rev']> {
  return { updatedAt: now, version: (p?.rev?.version ?? 0) + 1, lv: APP_LEVEL };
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
  if (!base?.rev || !other?.rev) return false;
  const b = levelOf(base);
  if (b < 2 || levelOf(other) >= b) return false;
  return other.rev.version > base.rev.version || other.rev.updatedAt > base.rev.updatedAt;
}
