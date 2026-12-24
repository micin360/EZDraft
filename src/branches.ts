/**
 * Branches of a project (#358, D-179): a branch is a project file of its own made from the main version, with a
 * link to it (`Project.branch`: its id, the main version's name, when, and the main version's content then – the
 * base of a three-way merge back). The main version keeps a record of each branch (`Project.branches`, shared:
 * active → merged / archived, back to active by hand). Where the files are (a path, a Drive file) is on this
 * device only (`brloc:<id>`) – never in a project, so no path of a computer reaches collaborators.
 *
 * Pure logic apart from the device registry; the merge itself is `branchmerge.ts`, the dialog `branchview.ts`.
 */
import { db, deleteDocs, getDoc, putDoc } from './local/db';
import { sameContent } from './local/merge';
import { IMG_REF, prepare, restoreImages } from './local/versions';
import { cleanShortText } from './shorttext';
import {
  BRANCH_BASE_MAX,
  BRANCH_NAME_MAX,
  BRANCHES_MAX,
  branchesPartial,
  cleanBranchRecord,
  normalizeProject,
  uid,
  type BranchLink,
  type BranchRecord,
  type BranchState,
  type Project,
} from './types';

export const BRANCH_STATE_LABELS: Record<BranchState, string> = { active: 'aktivní', merged: 'sloučená', archived: 'archivovaná' };

/** A branch's name as typed: one line, at most BRANCH_NAME_MAX graphemes; '' = none. */
export const cleanBranchName = (name: string): string => cleanShortText(name, BRANCH_NAME_MAX);

/** The file name of a branch: „<main version> – <branch>“. */
export const branchFileName = (main: string, branch: string): string => `${main.trim() || 'Projekt'} – ${branch.trim()}`;

export const branchesOf = (p: Pick<Project, 'branches'>): readonly BranchRecord[] => p.branches ?? [];

/** The list for the dialog: active ones first (newest first), then merged and archived (latest change first). */
export function branchList(p: Pick<Project, 'branches'>): BranchRecord[] {
  const rank = (b: BranchRecord) => (b.state === 'active' ? 0 : 1);
  return [...branchesOf(p)].sort((a, b) => rank(a) - rank(b) || (rank(a) === 0 ? b.at - a.at : b.st - a.st) || a.id.localeCompare(b.id));
}

export function findBranch(p: Pick<Project, 'branches'>, id: string): BranchRecord | undefined {
  return branchesOf(p).find((b) => b.id === id);
}

/** The project's branches as a list it owns (a project without any gets one – shared ones are written, never deleted). */
function ensureBranches(p: Project): BranchRecord[] {
  if (!p.branches) {
    p.branches = [];
    branchesPartial.add(p);
  }
  return p.branches;
}

/** A new branch's record in the main version; an error (said to the user) when there is no room. */
export function addBranchRecord(p: Project, name: string, now = Date.now(), id = uid()): { record: BranchRecord } | { error: string } {
  const clean = cleanBranchName(name);
  if (!clean) return { error: 'Zadejte název větve.' };
  if (branchesOf(p).length >= BRANCHES_MAX) return { error: `Projekt má už ${BRANCHES_MAX} větví – další už mít nemůže (archivované se počítají také).` };
  const record: BranchRecord = { id, name: clean, at: now, state: 'active', st: now };
  ensureBranches(p).push(record);
  return { record };
}

/** A record's change as a step of Zpět / Znovu: the record before and after (JSON; undefined = none). */
export interface BranchStep {
  id: string;
  before?: string;
  after?: string;
}
const json = (r: BranchRecord | undefined) => (r ? JSON.stringify(r) : undefined);

/** A step's record (JSON) as validated; undefined = none (or unreadable). */
function stepRecord(step: string | undefined): BranchRecord | undefined {
  if (step === undefined) return undefined;
  try {
    return cleanBranchRecord(JSON.parse(step)) ?? undefined;
  } catch {
    return undefined;
  }
}

/** What a step of Zpět / Znovu changes of a record that stays (#507): its state and its last merge – never its name. */
const stateOf = (r: BranchRecord) => JSON.stringify([r.state, r.st, r.m ?? 0]);

/**
 * Sets a branch's state (`merged` also records the merge's time). Returns the step, or null when nothing
 * changed (unknown branch, same state). A merge of an archived / merged branch records the merge only.
 */
export function setBranchState(p: Project, id: string, state: BranchState, now = Date.now(), merged = false): BranchStep | null {
  const list = ensureBranches(p);
  const i = list.findIndex((b) => b.id === id);
  if (i < 0) return null;
  const before = list[i];
  const after: BranchRecord = { ...before };
  if (merged) after.m = now;
  if (state !== before.state) {
    after.state = state;
    after.st = now;
  }
  if (json(after) === json(before)) return null;
  list[i] = after;
  return { id, before: json(before), after: json(after) };
}

/**
 * A merge recorded for a branch – also one the main version did not know (a file chosen by hand, another project's
 * list): its record. `whole` false (#580: some of the branch's text is only an alternate, or nothing of it was taken):
 * archived by hand it is „archived“, never „merged“. `timed` false: no merge time – the next merge starts from the
 * same base.
 */
export function recordMergedBranch(p: Project, link: { id: string; name: string; at: number }, archive: boolean, now = Date.now(), whole = true, timed = whole): BranchStep | null {
  const state: BranchState | null = archive ? (whole ? 'merged' : 'archived') : null;
  const known = findBranch(p, link.id);
  if (known) return setBranchState(p, link.id, state ?? known.state, now, timed);
  if (branchesOf(p).length >= BRANCHES_MAX) return null;
  const record: BranchRecord = { id: link.id, name: cleanBranchName(link.name) || 'Větev', at: link.at || now, state: state ?? 'active', st: now, ...(timed ? { m: now } : {}) };
  ensureBranches(p).push(record);
  return { id: link.id, after: json(record) };
}

/**
 * Undoes / redoes a record's step on the project as it is now: only when the record is still what the step left
 * (a collaborator's change meanwhile stays); 'kept' = not applied.
 */
export function applyBranchStep(p: Project, step: BranchStep, dir: 'undo' | 'redo'): 'applied' | 'kept' {
  const from = dir === 'undo' ? step.after : step.before;
  const to = dir === 'undo' ? step.before : step.after;
  const list = ensureBranches(p);
  const i = list.findIndex((b) => b.id === step.id);
  const cur = i < 0 ? undefined : list[i];
  const a = stepRecord(from);
  const b = stepRecord(to);
  // Only when the record's state and last merge are still what the step left (#507); a name given meanwhile
  // (a collaborator, the dialog) never makes the merge's undo skip the record – and it stays.
  if (!cur !== !a || (cur && a && stateOf(cur) !== stateOf(a))) return 'kept';
  if (!b) {
    if (i >= 0) list.splice(i, 1);
  } else if (!cur) list.push(b);
  else list[i] = cleanBranchRecord({ ...cur, state: b.state, st: b.st, m: b.m }) ?? b;
  return 'applied';
}

// ------------------------------------------------------------------ making a branch

/** The main version as a base: without its sharing, its own link and records, its save stamp. */
function baseOf(main: Project): Project {
  const p: Project = JSON.parse(JSON.stringify(main));
  delete p.share;
  delete p.branch;
  delete p.branches;
  return p;
}

/**
 * The branch project made of the main version now: its content as is (a project of its own – without the
 * sharing, the main version's branch records and its save stamp) and the link with the base (images in it
 * only as references to the branch's own images). An error when the base is too large.
 */
export async function makeBranch(main: Project, record: Pick<BranchRecord, 'id' | 'name' | 'at'>, mainName: string): Promise<Project | { error: string }> {
  const base = baseOf(main);
  const { body } = await prepare(JSON.stringify(base));
  if (body.length > BRANCH_BASE_MAX) return { error: 'Projekt je na větev příliš velký.' };
  const p = baseOf(main);
  delete p.rev;
  p.branch = { id: record.id, name: record.name, of: cleanShortText(mainName, 200), at: record.at, base: body };
  return p;
}

// ------------------------------------------------------------------ the base after a merge (#358)

/**
 * The base of the next merge: the branch as it was last merged while the main version still has that merge
 * (its record's `m`); else – the merge undone there, an older version restored, another project – the base the
 * branch was made with (offers more, never hides a change the main version doesn't have).
 */
export function mergeBaseOf(link: BranchLink, rec?: Pick<BranchRecord, 'm'>): string {
  if (link.mt === undefined || rec?.m === link.mt) return link.base;
  return link.ob ?? link.base;
}

/** Device rows of the bases of earlier merges (#507): `brbase:<branch id>:<merge time>` = the branch as merged then. */
export const MERGED_BASE = 'brbase:';
/** Earlier merges' bases kept on this device per branch (the newest; the file has the last one). */
export const MERGED_BASES_KEPT = 3;
/** A larger base isn't kept on the device (the storage is shared with unsent work); its merge's undo then offers more. */
export const MERGED_BASE_MAX = 8 * 1024 * 1024;
const mergedBaseKey = (id: string, mt: number) => `${MERGED_BASE}${id}:${mt}`;

/**
 * The base of the next merge as `mergeBaseOf`, and when the main version has an earlier merge than the branch's
 * last one (the last merge undone there, #507): the branch as merged then, when this device kept it – else the
 * base the branch was made with (offers more, never hides a change the main version doesn't have).
 */
export async function mergeBaseFor(link: BranchLink, rec?: Pick<BranchRecord, 'm'>): Promise<string> {
  // Only an earlier merge: a branch file older than the main version's merge (restored) is not in that state.
  if (link.mt !== undefined && rec?.m !== undefined && rec.m < link.mt) {
    const kept = await getDoc(mergedBaseKey(link.id, rec.m));
    if (kept?.content) return kept.content;
  }
  return mergeBaseOf(link, rec);
}

/**
 * The base of a merge kept on this device (#507), once the branch file's base moved past it: the newest
 * MERGED_BASES_KEPT per branch. Best effort – without it the next merge offers more (nothing is lost).
 */
export async function keepMergedBase(id: string, mt: number, base: string): Promise<void> {
  if (base.length > MERGED_BASE_MAX) return;
  if (!(await putDoc({ key: mergedBaseKey(id, mt), content: base }))) return;
  try {
    const prefix = `${MERGED_BASE}${id}:`;
    const keys = (await db.docs.where('key').startsWith(prefix).primaryKeys()) as string[];
    const old = keys
      .map((k) => ({ k, t: Number(k.slice(prefix.length)) }))
      .sort((a, b) => b.t - a.t)
      .slice(MERGED_BASES_KEPT)
      .map((x) => x.k);
    if (old.length) await deleteDocs(...old);
  } catch {
    /* storage unavailable: more rows stay, harmless */
  }
}

/** Device row: the time of a branch's last merge into the main version that took its other parts (#580). */
export const MERGED_PARTS = 'brparts:';

/** Records on this device that a merge took the branch's other parts: Zpět gives back the record, never them. */
export async function rememberMergedParts(id: string, at: number): Promise<void> {
  await putDoc({ key: MERGED_PARTS + id, content: String(at) }).catch(() => false);
}

/**
 * Whether the branch's base is older than its last merge into the main version (#580): that merge brought the other
 * parts already. `unwritten` = the branch's file could not be written; `undone` = Zpět took the merge back (the script,
 * its formatting and alternates with it, the other parts not). null = the base is the last merge's (or no merge yet).
 */
export async function staleBase(link: BranchLink, rec?: Pick<BranchRecord, 'm'>): Promise<StaleBase | null> {
  const parts = Number((await getDoc(MERGED_PARTS + link.id))?.content) || 0;
  if (link.mt === rec?.m && parts <= (link.mt ?? 0)) return null;
  return rec?.m !== undefined && rec.m > (link.mt ?? 0) && rec.m >= parts ? 'unwritten' : 'undone';
}
export type StaleBase = 'unwritten' | 'undone';

/** The branch as merged, as the next base (images as references); null = too large to keep. */
export async function nextBase(branch: Project): Promise<string | null> {
  const p = baseOf(branch);
  delete p.rev;
  const { body } = await prepare(JSON.stringify(p));
  return body.length > BRANCH_BASE_MAX ? null : body;
}

/**
 * The branch file's content with the base moved to `next` (the merge of `mt`; the base the branch was made with
 * kept) – only when the file is still the branch that was merged (else null: nothing written). Everything else
 * of the file stays as it is.
 */
export function withMovedBase(content: string, merged: Project, next: string, mt: number): string | null {
  let raw: Record<string, unknown>;
  let now: Project;
  try {
    raw = JSON.parse(content) as Record<string, unknown>;
    now = normalizeProject(JSON.parse(content));
  } catch {
    return null;
  }
  if (!now.branch || now.branch.id !== merged.branch?.id || !sameContent(now, merged)) return null;
  const old = now.branch;
  const link: Record<string, unknown> = { ...(raw.branch as Record<string, unknown>), base: next, mt, ob: old.mt === undefined ? old.base : (old.ob ?? old.base) };
  raw.branch = link;
  return JSON.stringify(raw, null, /^\{\r?\n\s/.test(content) ? 2 : undefined);
}

/** Every string of a JSON value mapped (objects and arrays rebuilt). */
function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = mapStrings(x, fn);
    return out;
  }
  return v;
}

/**
 * The base of a branch as a project: its images taken from the projects given (the main version and the
 * branch – the same image is the same reference); an image none of them has any more is left out (an image the
 * merge then sees as added on both sides). null = no base (unknown, damaged).
 */
export async function branchBase(base: string, from: readonly Project[]): Promise<Project | null> {
  if (!base) return null;
  try {
    const images = new Map<string, string>();
    for (const p of from) for (const [h, img] of (await prepare(JSON.stringify(p))).images) images.set(h, img);
    const restored = JSON.parse(restoreImages(base, images)) as unknown;
    const clean = mapStrings(restored, (s) => (s.startsWith(IMG_REF) ? '' : s));
    const p = normalizeProject(clean);
    delete p.share;
    delete p.branch;
    return p;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ where the files are (this device only)

export const BRANCH_LOC = 'brloc:';

/** Where a branch's file and its main version's are on this device: location keys (`local:…`, `drive:…`). */
export interface BranchPlaces {
  branch?: string;
  main?: string;
}

const okKey = (v: unknown): string | undefined => (typeof v === 'string' && /^(local|drive):./.test(v) && v.length <= 4096 ? v : undefined);

export function cleanPlaces(v: unknown): BranchPlaces {
  const out: BranchPlaces = {};
  if (!v || typeof v !== 'object') return out;
  const o = v as Record<string, unknown>;
  const b = okKey(o.branch);
  const m = okKey(o.main);
  if (b) out.branch = b;
  if (m) out.main = m;
  return out;
}

export async function branchPlaces(id: string): Promise<BranchPlaces> {
  const row = await getDoc(BRANCH_LOC + id);
  if (!row?.content) return {};
  try {
    return cleanPlaces(JSON.parse(row.content));
  } catch {
    return {};
  }
}

/** Records where a branch's file / its main version is (only what is given changes). */
export async function rememberPlaces(id: string, change: BranchPlaces): Promise<boolean> {
  const now = await branchPlaces(id);
  const next = cleanPlaces({ ...now, ...change });
  if (next.branch === now.branch && next.main === now.main) return true;
  return putDoc({ key: BRANCH_LOC + id, content: JSON.stringify(next) });
}
