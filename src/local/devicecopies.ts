/**
 * Copies kept on this device only (#115, #35): conflict copies of whole projects kept in a browser
 * (`ccopy:`) and other versions of images too big for the conflict list (`cimg:`). The one owner of
 * these rows – keys, writing, listing, who sees them, deleting. No DOM: the Hub and the conflict panel
 * get it from the app.
 *
 * Rules (D-097):
 * - Nothing is ever removed automatically; deleting is the user's, confirmed, and only of the row the
 *   user saw (same `updatedAt`) and may see.
 * - Nothing is ever written over: a project copy is added (a new key on a clash), an image version's key
 *   holds its content hash (the same value = the same row).
 * - Each row has a small description `dcopy:<key>` (title, size, owner…) written in the same transaction,
 *   so a list never reads the contents. Rows of earlier versions (no description) get it once – their
 *   owner is decided then and kept, so it never changes later (e.g. after the sharing ended).
 * - Rows of an account are seen only by that account; rows without one (a local file, no sign-in) by all.
 *   This separates accounts, it is no confidentiality (D-078: the profile's storage is readable anyway).
 */
import type { ConflictPlace } from '../types';
import { copyConflictId, valueHash } from '../conflicts';
import { db, keysWithPrefix, legacyOwner, requestPersistence, type DocRow } from './db';

export type CopyKind = 'project' | 'image';

export interface CopyMeta {
  kind: CopyKind;
  /** Project name (a copy: its own name; an image: the project's). */
  title: string;
  /** When it was kept (ms). */
  at: number;
  /** Bytes of the content (UTF-16 length of the stored string – close enough for a label). */
  size: number;
  /** Accounts that see it; null = every account (and no sign-in). */
  owners: string[] | null;
  /** Project copy: its shared project (null = a local project). */
  pid?: string | null;
  /** Project copy: of a colleague's project – opened, it stays its account's only (D-204). */
  guest?: boolean;
  /** The conflict record it belongs to (a project copy: its copy record, if known). */
  rec?: string;
  /** Image: where in the project. */
  place?: ConflictPlace;
  /** Image: hash of "my" version when the conflict was found (the other one may only replace that). */
  keptHash?: string;
  /** Image: the project's location key (which project). */
  loc?: string;
  /** Image: 'mine' = the image that was on the card before the other version was used. */
  role?: 'mine';
  /** Written by an earlier version (no description of its own). */
  legacy?: boolean;
}

export interface DeviceCopy extends CopyMeta {
  key: string;
  updatedAt: number;
}

export const META = 'dcopy:';
const metaKey = (key: string) => META + key;

// Keys (strict: a key that is none of these has no owner that could be read from it).
const UID = '[A-Za-z0-9]{1,128}';
const PID = '[A-Za-z0-9_-]{1,128}';
const T36 = '[0-9a-z]{1,12}';
const REC = '[A-Za-z0-9_-]{1,64}';
const NEW_PROJECT = new RegExp(`^ccopy:(${UID}|~):(${PID}):(${T36})(?:-[0-9a-z]{1,8})?$`);
const OLD_PROJECT = new RegExp(`^ccopy:(${PID}):(${T36})$`);
const NEW_IMAGE = new RegExp(`^cimg:(${REC}):([0-9a-z]{1,12})$`);
const OLD_IMAGE = new RegExp(`^cimg:(${REC})$`);

export type ParsedKey =
  | { kind: 'project'; legacy: false; uid: string | null; pid: string | null }
  | { kind: 'project'; legacy: true; pid: string | null }
  | { kind: 'image'; legacy: boolean; rec: string; hash?: string };

/** What a content key says (null = not a copy's key). An unrecognised copy key: no owner, no project. */
export function parseCopyKey(key: string): ParsedKey | null {
  let m = NEW_PROJECT.exec(key);
  if (m) return { kind: 'project', legacy: false, uid: m[1] === '~' ? null : m[1], pid: m[2] === 'local' ? null : m[2] };
  m = OLD_PROJECT.exec(key);
  if (m) return { kind: 'project', legacy: true, pid: m[1] === 'local' ? null : m[1] };
  m = NEW_IMAGE.exec(key);
  if (m) return { kind: 'image', legacy: false, rec: m[1], hash: m[2] };
  m = OLD_IMAGE.exec(key);
  if (m) return { kind: 'image', legacy: true, rec: m[1] };
  if (key.startsWith('ccopy:')) return { kind: 'project', legacy: true, pid: null };
  if (key.startsWith('cimg:')) return null;
  return null;
}

export const projectCopyKey = (uid: string | null, pid: string | null, at: number, salt?: string) =>
  `ccopy:${uid ?? '~'}:${pid ?? 'local'}:${at.toString(36)}${salt ? '-' + salt : ''}`;
export const imageCopyKey = (rec: string, value: string) => `cimg:${rec}:${valueHash(value)}`;

/** Sees a row: its own account's, or one of every account. */
export const visibleTo = (m: Pick<CopyMeta, 'owners'>, viewer: string | null) => m.owners === null || (!!viewer && m.owners.includes(viewer));

/**
 * Who an earlier version's project copy belongs to (decided once): the accounts that know its shared
 * project on this device; else the owner of the earlier data (D-078); else the signed-in account; else
 * every account (shown even without sign-in – decided by the user 2026-12-15).
 */
export function legacyCopyOwners(pid: string | null, accountsWithPid: readonly string[], legacy: string | null, viewer: string | null): string[] | null {
  if (pid && accountsWithPid.length) return [...new Set(accountsWithPid)].sort();
  if (legacy) return [legacy];
  if (viewer) return [viewer];
  return null;
}

const isConstraint = (e: unknown) => !!e && typeof e === 'object' && ((e as { name?: string }).name === 'ConstraintError' || (e as { inner?: { name?: string } }).inner?.name === 'ConstraintError');

/**
 * Keeps a whole project copy in this browser. Never over another row: a key taken (two windows in the
 * same millisecond) gets a suffix. The key, or null when it could not be stored (full / no storage).
 */
export async function addProjectCopy(a: { uid: string | null; pid: string | null; title: string; content: string; rec?: string; guest?: boolean }, now = Date.now()): Promise<string | null> {
  const meta: CopyMeta = { kind: 'project', title: a.title, at: now, size: a.content.length, owners: a.uid ? [a.uid] : null, pid: a.pid, ...(a.guest ? { guest: true } : {}), ...(a.rec ? { rec: a.rec } : {}) };
  for (let i = 0; i < 4; i++) {
    const key = projectCopyKey(a.uid, a.pid, now, i ? Math.random().toString(36).slice(2, 8) : undefined);
    try {
      await db.transaction('rw', db.docs, async () => {
        await db.docs.add({ key, content: a.content, version: a.title, info: { title: a.title, pid: a.pid, at: now, ...(a.rec ? { rec: a.rec } : {}) }, updatedAt: now });
        await db.docs.put({ key: metaKey(key), info: meta, updatedAt: now });
      });
      requestPersistence();
      return key;
    } catch (e) {
      if (!isConstraint(e)) return null;
    }
  }
  return null;
}

export interface ImageCopyInput {
  rec: string;
  value: string;
  place: ConflictPlace;
  keptHash: string;
  loc?: string;
  title?: string;
  uid?: string | null;
  role?: 'mine';
}

/**
 * Keeps images' versions on this device: each under its record and content hash – the same value again
 * is the same row (kept as it was), another value a row of its own. Throws when one could not be stored.
 */
export async function putImageCopies(items: readonly ImageCopyInput[], now = Date.now()): Promise<void> {
  let wrote = false;
  for (const it of items) {
    const key = imageCopyKey(it.rec, it.value);
    await db.transaction('rw', db.docs, async () => {
      if (await db.docs.get(key)) return;
      const meta: CopyMeta = {
        kind: 'image',
        title: it.title ?? '',
        at: now,
        size: it.value.length,
        owners: it.uid ? [it.uid] : null,
        rec: it.rec,
        place: it.place,
        keptHash: it.keptHash,
        ...(it.loc ? { loc: it.loc } : {}),
        ...(it.role ? { role: it.role } : {}),
      };
      await db.docs.put({ key, content: it.value, info: { rec: it.rec, place: it.place, keptHash: it.keptHash, ...(it.loc ? { loc: it.loc } : {}), ...(it.uid ? { uid: it.uid } : {}), at: now }, updatedAt: now });
      await db.docs.put({ key: metaKey(key), info: meta, updatedAt: now });
      wrote = true;
    });
  }
  if (wrote) requestPersistence();
}

function readMeta(row: DocRow | undefined): CopyMeta | null {
  const m = row?.info as Partial<CopyMeta> | undefined;
  if (!m || (m.kind !== 'project' && m.kind !== 'image') || typeof m.at !== 'number') return null;
  if (m.owners !== null && !(Array.isArray(m.owners) && m.owners.every((x) => typeof x === 'string'))) return null;
  return m as CopyMeta;
}

/** Accounts that know a shared project on this device (its share info or local copy). */
async function accountsWithPid(pid: string): Promise<string[]> {
  const out: string[] = [];
  for (const prefix of ['share:', 'y:']) {
    for (const k of await keysWithPrefix(prefix)) {
      const parts = k.split(':');
      if (parts.length === 3 && parts[2] === pid && /^[A-Za-z0-9]{1,128}$/.test(parts[1])) out.push(parts[1]);
    }
  }
  return out;
}

/** The description of a row that has none (an earlier version's), decided once and stored. */
async function describe(key: string, viewer: string | null): Promise<CopyMeta | null> {
  const p = parseCopyKey(key);
  if (!p) return null;
  const row = await db.docs.get(key);
  if (!row || typeof row.content !== 'string') return null;
  const info = (row.info ?? {}) as { title?: unknown; at?: unknown; rec?: unknown; place?: unknown; keptHash?: unknown; loc?: unknown; uid?: unknown };
  let meta: CopyMeta;
  if (p.kind === 'project') {
    const owners = p.legacy ? legacyCopyOwners(p.pid, p.pid ? await accountsWithPid(p.pid) : [], legacyOwner(), viewer) : p.uid ? [p.uid] : null;
    meta = {
      kind: 'project',
      title: typeof row.version === 'string' && row.version ? row.version : typeof info.title === 'string' ? info.title : 'Konfliktní kopie',
      at: typeof info.at === 'number' ? info.at : row.updatedAt,
      size: row.content.length,
      owners,
      pid: p.pid,
      // An earlier version's copy: its record is found from its content (as the shared copy record is made).
      rec: typeof info.rec === 'string' ? info.rec : p.pid ? copyConflictId('shared', p.pid, valueHash(row.content)) : undefined,
      ...(p.legacy ? { legacy: true } : {}),
    };
  } else {
    meta = {
      kind: 'image',
      title: '',
      at: typeof info.at === 'number' ? info.at : row.updatedAt,
      size: row.content.length,
      owners: typeof info.uid === 'string' && info.uid ? [info.uid] : null,
      rec: p.rec,
      ...(info.place && typeof info.place === 'object' ? { place: info.place as ConflictPlace } : {}),
      ...(typeof info.keptHash === 'string' ? { keptHash: info.keptHash } : {}),
      ...(typeof info.loc === 'string' ? { loc: info.loc } : {}),
      ...(p.legacy ? { legacy: true } : {}),
    };
  }
  // Stored only when the content is still the one read (never over another window's description).
  try {
    await db.transaction('rw', db.docs, async () => {
      const now = await db.docs.get(key);
      if (now?.updatedAt === row.updatedAt && !(await db.docs.get(metaKey(key)))) await db.docs.put({ key: metaKey(key), info: meta, updatedAt: row.updatedAt });
    });
  } catch {
    /* kept in memory for this list only */
  }
  return meta;
}

/** The copies this account sees, newest first – descriptions only, never the contents. */
export async function listDeviceCopies(viewer: string | null): Promise<DeviceCopy[]> {
  const content = new Set([...(await keysWithPrefix('ccopy:')), ...(await keysWithPrefix('cimg:'))]);
  const metas = await db.docs.where('key').startsWith(META).toArray();
  const out: DeviceCopy[] = [];
  const described = new Set<string>();
  for (const r of metas) {
    const key = r.key.slice(META.length);
    // A description without its content (removed by hand) is never shown.
    if (!content.has(key)) continue;
    const m = readMeta(r);
    if (!m) continue;
    described.add(key);
    if (!visibleTo(m, viewer)) continue;
    // A row of an earlier version may be written again by it (another tab, `put`): its own time is the
    // version shown – deleting compares with it (G4 Z4). Rows of this version are never rewritten.
    const at = m.legacy ? ((await db.docs.get(key))?.updatedAt ?? r.updatedAt) : r.updatedAt;
    out.push({ ...m, key, updatedAt: at });
  }
  for (const key of content) {
    if (described.has(key)) continue;
    const m = await describe(key, viewer);
    if (!m) continue;
    const row = await db.docs.get(metaKey(key));
    // Another window may have described it first (another account): its description decides (G4 C7).
    const fixed = readMeta(row) ?? m;
    if (visibleTo(fixed, viewer)) out.push({ ...fixed, key, updatedAt: row?.updatedAt ?? m.at });
  }
  return out.sort((a, b) => b.at - a.at);
}

/** The copies of these conflict records that this account sees (by record id). */
export async function copiesForRecords(recs: readonly string[], viewer: string | null): Promise<Map<string, DeviceCopy[]>> {
  const want = new Set(recs);
  const out = new Map<string, DeviceCopy[]>();
  if (!want.size) return out;
  for (const c of await listDeviceCopies(viewer)) {
    if (!c.rec || !want.has(c.rec)) continue;
    out.set(c.rec, [...(out.get(c.rec) ?? []), c]);
  }
  return out;
}

/** A copy's content, when this account may see it. */
export async function readDeviceCopy(key: string, viewer: string | null): Promise<{ content: string; meta: CopyMeta; updatedAt: number } | null> {
  try {
    const [row, mrow] = await Promise.all([db.docs.get(key), db.docs.get(metaKey(key))]);
    if (!row || typeof row.content !== 'string') return null;
    const meta = readMeta(mrow) ?? (await describe(key, viewer));
    if (!meta || !visibleTo(meta, viewer)) return null;
    return { content: row.content, meta, updatedAt: row.updatedAt };
  } catch {
    return null;
  }
}

export type DeleteResult = 'deleted' | 'changed' | 'gone' | 'denied' | 'failed';

/** What the user is told when nothing was removed (UI text shared by the conflict panel and the Hub). */
export const DELETE_MSG: Record<Exclude<DeleteResult, 'deleted'>, string> = {
  changed: 'Uložená verze se mezitím změnila – nic se nesmazalo.',
  gone: 'Uložená verze už tu není.',
  denied: 'Tuto uloženou verzi smazat nejde (patří jinému účtu).',
  failed: 'Smazání se nepodařilo – zkuste to znovu.',
};

/**
 * Deletes a copy and its description in ONE transaction – only when it is still the row the user saw
 * (`at` = its updatedAt) and this account still sees it (an account changed in another window meanwhile).
 */
export async function deleteDeviceCopy(key: string, at: number, viewer: string | null): Promise<DeleteResult> {
  if (!parseCopyKey(key)) return 'denied';
  try {
    // No description (it could not be stored, e.g. full storage): decided now as a list would decide it.
    const fallback = readMeta(await db.docs.get(metaKey(key))) ? null : await describe(key, viewer);
    return await db.transaction('rw', db.docs, async (): Promise<DeleteResult> => {
      const row = await db.docs.get(key);
      if (!row) return 'gone';
      const meta = readMeta(await db.docs.get(metaKey(key))) ?? fallback;
      if (!meta || !visibleTo(meta, viewer)) return 'denied';
      if (row.updatedAt !== at) return 'changed';
      await db.docs.bulkDelete([key, metaKey(key)]);
      return 'deleted';
    });
  } catch {
    return 'failed';
  }
}

/** Whether the account has a copy of this shared project with this very content (#720). */
export async function hasProjectCopy(uid: string, pid: string, content: string): Promise<boolean> {
  try {
    for (const c of await listDeviceCopies(uid)) {
      if (c.kind === 'project' && c.pid === pid && c.size === content.length && (await db.docs.get(c.key))?.content === content) return true;
    }
  } catch {
    /* another one then */
  }
  return false;
}
