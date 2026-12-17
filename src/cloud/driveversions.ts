/**
 * Versions of Drive projects kept on the owner's Google Drive too (#184, D-125). The outbox handler of
 * 'drive-version' items: one item = one version (its key), its content read from the device when sent.
 * No DOM.
 *
 * Rules:
 * - Only a project on the signed-in account's own Drive (3A: a guest's versions stay on the device), only
 *   under the account that kept the version (D-080).
 * - A version file is a standalone readable project file (images inside, no `share`), in its own tree
 *   (AIDraft – verze projektů/<project>, apart from AIDraft and its sharing), marked and found by `appProperties` (drive.ts), with its SHA-256.
 * - Repeatable: a file an earlier attempt made is found by its version ID (`vid`), and its file ID is
 *   generated once and kept – a retry never makes a second file.
 * - Versions never fill the Drive the project is saved to: at most VERSIONS_LIMIT_BYTES per project, and
 *   never below the free-space reserve; a full Drive keeps the version on the device (no retry loop).
 */
import {
  createVersionFile,
  DriveError,
  isDriveId,
  patchVersionFile,
  readVersionFile,
  versionFileMeta,
  versionFolderIds,
  VER_TAG,
  type DriveVersionFile,
  type DriveVersionMeta,
  DriveUploadNotStarted,
  driveLasting,
  driveProjectOwnership,
  driveStorageQuota,
  findVersionFile,
  listVersionFiles,
  newDriveFileId,
  PROJECT_EXT,
  versionFileById,
  versionsFolderId,
  type VersionFolderIds,
} from './drive';
import { sha256Text } from './sha256';
import { currentAccount, db, type QueueItem } from '../local/db';
import { lockApiFrom } from '../local/projectlock';
import { NotReady } from '../local/syncqueue';
import { dropDriveCopy, driveCopy, keepDriveId, readVersionForDrive, setDriveCopy, versionMeta, VER, type DriveCopy, type DriveCopyState, type DriveWhy, type VersionKind, type VersionMeta } from '../local/versions';
import { cleanShortText } from '../shorttext';

/** Bytes of a project's versions on Drive (files not in the trash). */
export const VERSIONS_LIMIT_BYTES = 200 * 1024 * 1024;
/** Free space left on the Drive for the projects themselves: max(500 MB, 5 % of the quota). */
export const RESERVE_MIN_BYTES = 500 * 1024 * 1024;
export const RESERVE_SHARE = 0.05;

/** The reserve of a Drive with this quota. */
export const reserveOf = (limit: number) => Math.max(RESERVE_MIN_BYTES, Math.ceil(limit * RESERVE_SHARE));

/** The version's ID on Drive: its key without the account (`ver:<uid>:<t36>-<rnd>` → `<t36>-<rnd>`). */
export const versionId = (key: string) => key.slice(key.lastIndexOf(':') + 1);

const pad = (n: number) => String(n).padStart(2, '0');
/** The file's name: the project, when it was kept (local time) and its name. */
export function versionFileName(m: Pick<VersionMeta, 'title' | 'name' | 'at'>): string {
  const d = new Date(m.at);
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}`;
  return `${cleanShortText(`${m.title || 'Projekt'} – ${when}${m.name ? ` – ${m.name}` : ''}`, 180)}${PROJECT_EXT}`;
}

/** The content as it goes to Drive: the project without its sharing (a copy never joins a session). */
export function driveContent(content: string): string {
  const p = JSON.parse(content) as Record<string, unknown>;
  if (p && typeof p === 'object' && !Array.isArray(p)) delete p.share;
  return JSON.stringify(p);
}

async function sha256(s: string): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return sha256Text(s);
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface VersionDeliveryOptions {
  /** Drive versions are on (the setting); off = what waits stays on the device. */
  enabled: () => boolean;
  /** Now (ms) – pruning's clock (tests). */
  now?: () => number;
}

/** What one delivery did (tests and the dialog's labels). */
export type VersionDelivery = 'sent' | 'found' | 'renamed' | 'restored' | 'gone' | DriveCopyState;

/** Pruning of automatic versions on Drive (owner's decision 1A): the newest ones always, then one a day, then one a week. */
export const DRIVE_KEEP_NEWEST = 3;
export const DRIVE_DAILY_DAYS = 30;
export const DRIVE_WEEKLY_DAYS = 183;
/** Files moved to the trash in one delivery at most. */
export const DRIVE_PRUNE_MAX = 10;
const DAY = 24 * 3600_000;

/** Drive's limit is 124 bytes per property (key + value): the name's mark is clipped to fit. */
export const NAME_MARK_BYTES = 120;
export function nameMark(name: string): string {
  const enc = new TextEncoder();
  let out = '';
  let n = 0;
  for (const ch of Array.from(name)) {
    n += enc.encode(ch).length;
    if (n > NAME_MARK_BYTES) break;
    out += ch;
  }
  return out;
}
/** Pages/scenes/words of the version (shown for a version only on Drive). */
export const statsMark = (m: Pick<VersionMeta, 'pages' | 'scenes' | 'words'>) => `${m.pages}/${m.scenes}/${m.words}`;
const descriptionOf = (m: Pick<VersionMeta, 'title' | 'name'>) => cleanShortText(`Verze projektu ${m.title || 'Projekt'} z EZDraftu${m.name ? ` – ${m.name}` : ''}`, 300);
/** The marks that follow the version's name and kind (a renamed version sends them again). */
const nameMarks = (m: VersionMeta) => ({ kind: m.kind, nm: m.name ? nameMark(m.name) : null, st: statsMark(m) });

/** A version ID as the app makes them (`<t36>-<rnd>`). */
export const isVersionId = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-z]{1,12}-[0-9a-z]{1,12}$/.test(v);

/** An automatic version file on Drive as pruning sees it. */
export interface PruneFile {
  id: string;
  at: number;
  size: number;
}

/**
 * Files to move to the trash (pure): of the project's automatic versions on Drive that may go, the
 * DRIVE_KEEP_NEWEST newest stay, then the newest of each day (UTC) for DRIVE_DAILY_DAYS, then the newest
 * of each week (Monday to Sunday, UTC) for DRIVE_WEEKLY_DAYS; the rest goes. `room` (the Drive has room
 * for the new one): when `used` (all the project's versions on Drive) and `need` (the one being sent)
 * are above the limit, the oldest kept ones go too – only when that makes it fit within `max` files
 * (the trash frees nothing that would not help; never the newest ones). The oldest first.
 */
export function drivePrunePlan(files: readonly PruneFile[], used: number, need: number, now: number, room = true, limit = VERSIONS_LIMIT_BYTES, max = DRIVE_PRUNE_MAX): string[] {
  const sorted = [...files].sort((a, b) => b.at - a.at);
  const drop: PruneFile[] = [];
  const kept: PruneFile[] = [];
  const days = new Set<number>();
  const weeks = new Set<number>();
  sorted.forEach((f, i) => {
    const age = now - f.at;
    const day = Math.floor(f.at / DAY);
    // Days since the epoch (a Thursday) + 3: weeks from Monday.
    const week = Math.floor((day + 3) / 7);
    if (i < DRIVE_KEEP_NEWEST) {
      // The newest ones stand for their day and week too.
      days.add(day);
      weeks.add(week);
      return;
    }
    if (age < DRIVE_DAILY_DAYS * DAY && !days.has(day)) {
      days.add(day);
      kept.push(f);
    } else if (age >= DRIVE_DAILY_DAYS * DAY && age < DRIVE_WEEKLY_DAYS * DAY && !weeks.has(week)) {
      weeks.add(week);
      kept.push(f);
    } else drop.push(f);
  });
  const byAge = drop.sort((a, b) => a.at - b.at).slice(0, max);
  let left = used - byAge.reduce((n, f) => n + f.size, 0);
  if (!room || left + need <= limit) return byAge.map((f) => f.id);
  // Room for the new one: the oldest kept ones, only when it then fits.
  const more: PruneFile[] = [];
  for (const f of [...kept].reverse()) {
    if (left + need <= limit || byAge.length + more.length >= max) break;
    more.push(f);
    left -= f.size;
  }
  return (left + need <= limit ? [...byAge, ...more].sort((a, b) => a.at - b.at) : byAge).map((f) => f.id);
}

/**
 * The outbox handler of 'drive-version' items. Throws NotReady (another account, not signed in) or a
 * passing failure (tried again by the outbox); a lasting answer is written to the version's copy row.
 */
export function versionDelivery(opts: VersionDeliveryOptions) {
  return async (items: QueueItem[]): Promise<void> => {
    await deliverVersion(items[items.length - 1], opts);
  };
}

export async function deliverVersion(item: QueueItem, opts: VersionDeliveryOptions): Promise<VersionDelivery> {
  const key = item.key;
  const uid = currentAccount();
  if (!uid) throw new NotReady('Pro odeslání verze na Google Disk se přihlaste.');
  if (item.uid !== uid) throw new NotReady('Verze jiného účtu – odešle se, až se přihlásí.');
  const still = () => {
    if (currentAccount() !== uid) throw new NotReady('Přihlášený účet se změnil – verze se odešle pod původním.');
  };
  const copy = await driveCopy(key);
  // Deleted or pruned on the device, or not this account's: nothing to send.
  if (!copy || copy.owner !== uid || !key.startsWith(VER) || !copy.proj.startsWith('drive:')) return 'gone';
  const fileId = copy.proj.slice('drive:'.length);
  const vid = versionId(key);
  // Sent already: its new name (renamed on the device) goes to its file; its file gone from Drive: sent
  // again (decision 1 after G4) – then delivered as a new upload right here.
  if (copy.state === 'sent') {
    const r = await renameSent(key, copy, uid, fileId, vid, opts, still);
    if (r !== 'again') return r;
    return deliverVersion(item, opts);
  }
  if (copy.state !== 'pending') return 'gone';
  const mark = async (state: DriveCopyState, more: Partial<DriveCopy> = {}) => {
    await setDriveCopy(key, { state, ...more });
    return state;
  };
  /** Kept on the device only, and why (shown in the dialog). */
  const keep = (why: DriveWhy) => mark(why === 'limit' || why === 'full' ? why : 'local', { why });
  if (!opts.enabled()) return keep('off');
  // Read first (the device only): a storage error is passing (thrown, tried again); a version deleted
  // meanwhile is gone; a damaged one is never sent and never retried.
  const read = await readVersionForDrive(key, uid);
  if (read === 'gone') {
    await dropDriveCopy(key);
    return 'gone';
  }
  if (read === 'damaged') return keep('damaged');
  // An image missing on the device: never a partial backup on Drive (kept on the device).
  if (read.missing > 0) return keep('missing-image');
  let content: string;
  try {
    content = driveContent(read.content);
  } catch {
    return keep('damaged'); // not a project's JSON (a damaged row): never sent, never retried
  }
  const m = read.meta;
  const sent = (f: { id: string }, more: Partial<DriveCopy> = {}) => mark('sent', { fileId: f.id, why: undefined, sentName: m.name, sentKind: m.kind, ...more });
  const size = new TextEncoder().encode(content).length;
  // Larger than all of a project's versions on Drive may be (owner's decision 4B): on the device only.
  if (size > VERSIONS_LIMIT_BYTES) return keep('size');
  try {
    // Only the owner's own project (a guest's or another account's file: kept on the device, 3A).
    const own = await driveProjectOwnership(fileId);
    still();
    if (own !== 'own') return keep('not-own');
    // An earlier attempt's file (it timed out after Drive made it): that one, never a second – named
    // meanwhile, it gets the name too.
    const found = await findVersionFile(fileId, vid);
    still();
    if (found) {
      await sendName(found, m, fileId, vid, still);
      await sent(found);
      return 'found';
    }
    // Made under the kept ID but not listed yet: that one too (before the limit counts it as used).
    if (copy.id) {
      const earlier = await versionFileById(copy.id, vid);
      still();
      if (earlier) {
        await sendName(earlier, m, fileId, vid, still);
        await sent(earlier);
        return 'found';
      }
    }
    // At most VERSIONS_LIMIT_BYTES per project on Drive: older automatic versions go to the trash
    // (pruning, 1A), above even then the version stays on the device.
    const files = await listVersionFiles(fileId);
    still();
    const used = files.reduce((n, f) => n + (Number(f.size) || 0), 0);
    // The reserve: versions never take the room the project itself is saved to. Read before pruning:
    // a Drive without room never gets versions trashed to make room (the trash frees no quota).
    const quota = await driveStorageQuota();
    still();
    const full = quota.limit !== null && quota.limit - quota.usage - size < reserveOf(quota.limit);
    const freed = await pruneOnDrive(uid, fileId, files, used, size, opts.now?.() ?? Date.now(), !full, still);
    if (used - freed + size > VERSIONS_LIMIT_BYTES) return keep('limit');
    if (full) return keep('full');
    // One window and one lane at a time make the account's folders (never two of the same).
    const folder = await oneFolderRun(uid, () => versionsFolderId(fileId, m.title, folderIds(uid, fileId)));
    still();
    // The file's ID generated once and kept before uploading (a retry answers 409 for it); another
    // window's ID kept first wins.
    let id = copy.id;
    if (!id) {
      const fresh = await newDriveFileId();
      still();
      id = (await keepDriveId(key, fresh)) ?? undefined;
      if (!id) return 'gone';
    }
    // Hashed before the last check: no wait may stand between it and the upload (an account
    // switched meanwhile would send this account's version with the other account's token).
    const sha = await sha256(content);
    still();
    try {
      const marks = nameMarks(m);
      const f = await createVersionFile(
        folder,
        id,
        versionFileName(m),
        descriptionOf(m),
        { of: fileId, vid, sha, kind: marks.kind, at: String(m.at), st: marks.st, ...(marks.nm ? { nm: marks.nm } : {}) },
        content,
      );
      await sent(f);
      forgetListing(fileId);
      return 'sent';
    } catch (e) {
      // The generated ID taken by something else: a new one next time.
      if (e instanceof DriveError && e.status === 409) await setDriveCopy(key, { id: undefined });
      throw e;
    }
  } catch (e) {
    if (e instanceof NotReady) throw e;
    still();
    const why = driveLasting(e);
    // A full Drive: kept on the device, never tried in a loop (the project's own saves are told, #185).
    if (why === 'full') return keep('full');
    // Refused for good at any step (no permission, a limit on items, refused as invalid): kept on the device.
    if (why === 'denied' || why === 'invalid' || why === 'limit') return keep('denied');
    // Larger than the app moves (#192): the version's own size reason. Not reached today (no step here
    // throws DriveTooLarge – versions have their own cap); kept so a future one never reads as "denied".
    if (why === 'large') return keep('size');
    // An upload Drive never lets start here (no session given, a large version): not tried for ever.
    if (e instanceof DriveUploadNotStarted && item.attempts >= 2) return keep('upload');
    throw e;
  }
}

/** The version as it goes to Drive: its SHA-256 and bytes (null = not readable on the device now). */
async function printOf(key: string, uid: string): Promise<{ sha: string; size: number } | null> {
  try {
    const read = await readVersionForDrive(key, uid);
    if (typeof read === 'string' || read.missing > 0) return null;
    const content = driveContent(read.content);
    return { sha: await sha256(content), size: new TextEncoder().encode(content).length };
  } catch {
    return null;
  }
}

/**
 * A sent version renamed on the device: its file on Drive gets the name (2A). Its file in the trash
 * (pruned by another window or device meanwhile): taken back when it is this very content (its `sha`
 * mark and size the version's); anything else gone from Drive: 'again' – the version is sent anew
 * (decision 1 after G4).
 */
async function renameSent(key: string, copy: DriveCopy, uid: string, fileId: string, vid: string, opts: VersionDeliveryOptions, still: () => void): Promise<VersionDelivery | 'again'> {
  if (!copy.fileId || !opts.enabled()) return 'gone';
  const m = await versionMeta(key, uid);
  if (!m) return 'gone';
  // Its file has this name already (another item of the same rename, or nothing renamed).
  if (copy.sentName !== undefined && m.name === copy.sentName && m.kind === (copy.sentKind ?? copy.kind)) return 'gone';
  try {
    let f = await versionFileMeta(copy.fileId);
    still();
    let restored = false;
    const ap = f?.appProperties;
    const ours = !!f && f.ownedByMe === true && f.shared !== true && ap?.[VER_TAG] === 'v' && ap.of === fileId && ap.vid === vid;
    if (f && ours && f.trashed) {
      const folders = await versionFolderIds(fileId);
      still();
      const print = f.parents?.some((p) => folders.includes(p)) ? await printOf(key, uid) : null;
      still();
      if (print && ap?.sha === print.sha && Number(f.size) === print.size) {
        f = await patchVersionFile(f.id, { trashed: false });
        restored = f.trashed === false;
      }
    }
    const r = !f || !ours || f.trashed ? 'gone' : await sendName(f, m, fileId, vid, still);
    if (r === 'gone') {
      // Sent anew: a new file (its old ID and file forgotten).
      await setDriveCopy(key, { state: 'pending', why: undefined, fileId: undefined, id: undefined, sentName: undefined, sentKind: undefined, kind: m.kind });
      forgetListing(fileId);
      return 'again';
    }
    // Moved out of the versions folder by the user: left as it is (read only, 9A).
    await setDriveCopy(key, { sentName: m.name, sentKind: m.kind });
    if (r === 'renamed' || restored) forgetListing(fileId);
    return restored ? 'restored' : r === 'renamed' ? 'renamed' : 'sent';
  } catch (e) {
    if (e instanceof NotReady) throw e;
    still();
    // Refused for good: the name stays as it was on Drive (never tried in a loop).
    if (driveLasting(e) !== null) {
      await setDriveCopy(key, { sentName: m.name, sentKind: m.kind });
      return 'sent';
    }
    throw e;
  }
}

/**
 * Sends the version's name and kind to its file when they differ there. Never touches a file that is
 * not this version's (marks), nor one moved out of the project's versions folder (read only, 9A).
 */
async function sendName(f: DriveVersionMeta, m: VersionMeta, projFileId: string, vid: string, still: () => void): Promise<'renamed' | 'same' | 'moved' | 'gone'> {
  const ap = f.appProperties ?? {};
  if (f.trashed || f.ownedByMe === false || ap[VER_TAG] !== 'v' || ap.of !== projFileId || ap.vid !== vid) return 'gone';
  // Shared with someone: never changed (read only, like one moved out).
  if (f.shared === true) return 'moved';
  const want = nameMarks(m);
  const name = versionFileName(m);
  if (f.name === name && ap.kind === want.kind && (ap.nm ?? null) === want.nm && ap.st === want.st) return 'same';
  const folders = await versionFolderIds(projFileId);
  still();
  if (!f.parents?.some((p) => folders.includes(p))) return 'moved';
  await patchVersionFile(f.id, { name, description: descriptionOf(m), appProperties: want });
  return 'renamed';
}

/** Named on this device (kept by the user) – or not known (the device's storage failing): never pruned. */
async function keptHere(uid: string, vid: string): Promise<boolean> {
  try {
    const own = await versionMeta(`${VER}${uid}:${vid}`, uid);
    if (own) return own.kind !== 'auto';
    // No description: none on the device, or a damaged one (then it may be a named version).
    return !!(await db.docs.get(`vinf:${VER}${uid}:${vid}`));
  } catch {
    return true;
  }
}

/** The clock pruning goes by: the device's, never ahead of Drive's newest file by more than a day. */
export function pruneClock(now: number, files: readonly { createdTime?: string }[]): number {
  const newest = Math.max(...files.map((f) => Date.parse(f.createdTime ?? '')).filter((t) => Number.isFinite(t)));
  return Number.isFinite(newest) ? Math.min(now, newest + DAY) : now;
}

/**
 * Moves the project's automatic versions that pruning lets go to the Drive trash (never deleted, never
 * emptied; at most DRIVE_PRUNE_MAX). Only the account's own files in the project's versions folder, of
 * an automatic version not named on this device, each checked again right before (another window may
 * prune or name it meanwhile). The bytes freed.
 */
async function pruneOnDrive(uid: string, projFileId: string, files: DriveVersionFile[], used: number, need: number, deviceNow: number, room: boolean, still: () => void): Promise<number> {
  const now = pruneClock(deviceNow, files);
  const autos = files.filter((f) => {
    const at = Number(f.appProperties?.at);
    // A time ahead of the clock (a device whose clock ran ahead): never pruned, never one of the newest.
    return f.appProperties?.kind === 'auto' && isVersionId(f.appProperties.vid) && Number.isFinite(at) && at > 0 && at <= now + DAY;
  });
  if (autos.length <= DRIVE_KEEP_NEWEST) return 0;
  const folders = await versionFolderIds(projFileId);
  still();
  // Only what may go is planned (a file pruning would skip never counts as freed room).
  const may: DriveVersionFile[] = [];
  for (const f of autos) if (f.parents?.some((p) => folders.includes(p)) && !(await keptHere(uid, f.appProperties!.vid))) may.push(f);
  const drop = drivePrunePlan(
    may.map((f) => ({ id: f.id, at: Number(f.appProperties!.at), size: Number(f.size) || 0 })),
    used,
    need,
    now,
    room,
  );
  if (!drop.length) return 0;
  const byId = new Map(may.map((f) => [f.id, f]));
  const locks = lockApiFrom(globalThis);
  let freed = 0;
  for (const id of drop) {
    const f = byId.get(id)!;
    const vid = f.appProperties!.vid;
    const one = async () => {
      // Named meanwhile in another window of this device: never.
      if (await keptHere(uid, vid)) return 0;
      const now2 = await versionFileMeta(id);
      still();
      const ap = now2?.appProperties;
      if (!now2 || now2.trashed || now2.shared === true || now2.ownedByMe !== true || ap?.[VER_TAG] !== 'v' || ap.kind !== 'auto' || ap.vid !== vid || ap.of !== projFileId) return 0;
      if (!now2.parents?.some((p) => folders.includes(p))) return 0;
      if (f.version && now2.version !== f.version) return 0; // changed since listed: left for the next run
      still();
      const after = await patchVersionFile(id, { trashed: true });
      // Named on Drive in the very moment: back from the trash (the same account's request).
      if (after.appProperties?.kind !== 'auto') {
        still();
        await patchVersionFile(id, { trashed: false });
        return 0;
      }
      return Number(now2.size) || 0;
    };
    try {
      freed += await (locks ? (locks.request(`aidraft:verprune:${uid}:${id}`, {}, one) as Promise<number>) : one());
    } catch (e) {
      if (e instanceof NotReady) throw e;
      // Refused for good (no permission): the rest is not tried this time; a passing failure: tried again.
      if (driveLasting(e) !== null) break;
      throw e;
    }
  }
  if (freed) forgetListing(projFileId);
  return freed;
}

/** Runs of one account's folder making: one after another in this window and (Web Lock) on the device. */
const folderRuns = new Map<string, Promise<unknown>>();
function oneFolderRun<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const locks = lockApiFrom(globalThis);
  const run = (folderRuns.get(uid) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => (locks ? (locks.request(`aidraft:verfolder:${uid}`, {}, fn) as Promise<T>) : fn()));
  folderRuns.set(uid, run.catch(() => undefined));
  return run;
}

/** The folders' generated IDs, kept on the device per account until a folder is made (D-082 like the files'). */
const FOLDER_ID = 'vfid:';
function folderIds(uid: string, projFileId: string): VersionFolderIds {
  const rowKey = (slot: 'root' | 'folder') => `${FOLDER_ID}${uid}:${slot === 'root' ? 'root' : projFileId}`;
  return {
    async id(slot) {
      const kept = (await db.docs.get(rowKey(slot)))?.info as { id?: unknown } | undefined;
      if (typeof kept?.id === 'string' && kept.id) return kept.id;
      const id = await newDriveFileId();
      await db.docs.put({ key: rowKey(slot), info: { id }, updatedAt: Date.now() });
      return id;
    },
    async drop(slot) {
      await db.docs.delete(rowKey(slot));
    },
  };
}

// ------------------------------------------------------------------ the dialog's view of Drive (part 2)

/** A version file on Drive as the dialog shows it: every field checked (Drive's data is never trusted as it is). */
export interface DriveVersionItem {
  fileId: string;
  vid: string;
  /** The version's name ('' = an automatic one). */
  name: string;
  kind: VersionKind;
  at: number;
  size: number;
  stats: { pages: number; scenes: number; words: number } | null;
  /** In the project's versions folder; false = moved elsewhere by the user: read only (9A). */
  inFolder: boolean;
}

export interface DriveListing {
  files: DriveVersionItem[];
  /** Bytes the project's versions take on Drive (of VERSIONS_LIMIT_BYTES). */
  used: number;
}

/** A listed file as the dialog may show it, or null (not a version of this project, or damaged marks). */
export function cleanDriveVersion(f: DriveVersionFile, projFileId: string, folders: readonly string[], now = Date.now()): DriveVersionItem | null {
  const ap = f.appProperties;
  if (!ap || !isDriveId(f.id) || ap[VER_TAG] !== 'v' || ap.of !== projFileId || !isVersionId(ap.vid)) return null;
  const at = Number(ap.at);
  if (!Number.isFinite(at) || at <= 0 || at > now + DAY) return null;
  const size = Number(f.size);
  const st = /^(\d{1,7})\/(\d{1,7})\/(\d{1,9})$/.exec(ap.st ?? '');
  return {
    fileId: f.id,
    vid: ap.vid,
    name: typeof ap.nm === 'string' ? cleanShortText(ap.nm, 200) : '',
    // An unknown kind counts as named (never pruned, like on the device).
    kind: ap.kind === 'auto' ? 'auto' : 'named',
    at,
    size: Number.isFinite(size) && size >= 0 ? Math.floor(size) : 0,
    stats: st ? { pages: Number(st[1]), scenes: Number(st[2]), words: Number(st[3]) } : null,
    inFolder: !!f.parents?.some((p) => folders.includes(p)),
  };
}

const LISTING_MS = 60_000;
const listings = new Map<string, { at: number; value: Promise<DriveListing> }>();

/** The project's versions on the account's Drive (kept a minute per account and project). */
export function driveListing(projFileId: string, fresh = false): Promise<DriveListing> {
  const uid = currentAccount();
  if (!uid) return Promise.reject(new NotReady('Pro verze na Google Disku se přihlaste.'));
  const k = `${uid}:${projFileId}`;
  const kept = listings.get(k);
  if (!fresh && kept && Date.now() - kept.at < LISTING_MS) return kept.value;
  const value = (async () => {
    const [files, folders] = await Promise.all([listVersionFiles(projFileId), versionFolderIds(projFileId)]);
    // Another account signed in meanwhile: its answer is never shown as this one's.
    if (currentAccount() !== uid) throw new NotReady('Přihlášený účet se změnil.');
    const items = files.map((f) => cleanDriveVersion(f, projFileId, folders)).filter((x): x is DriveVersionItem => !!x);
    return { files: items.sort((a, b) => b.at - a.at), used: files.reduce((n, f) => n + (Number(f.size) || 0), 0) };
  })();
  listings.set(k, { at: Date.now(), value });
  value.catch(() => listings.delete(k));
  return value;
}

/** What is kept of the project's listing is old (a file sent, renamed or trashed). */
export function forgetListing(projFileId?: string) {
  for (const k of [...listings.keys()]) if (projFileId === undefined || k.endsWith(`:${projFileId}`)) listings.delete(k);
}

/** Throws when the signed-in account is no longer the one an action started under (its token would be used). */
function sameUid(): () => void {
  const uid = currentAccount();
  return () => {
    if (!uid || currentAccount() !== uid) throw new NotReady('Přihlášený účet se změnil – nic se nestalo.');
  };
}

/** A version file checked again right before it is used: the account's own, this version's, not trashed. */
async function checkedFile(item: DriveVersionItem, projFileId: string): Promise<DriveVersionMeta | string> {
  const f = await versionFileMeta(item.fileId);
  const ap = f?.appProperties;
  if (!f || f.trashed) return 'Verze na Google Disku už není (je v koši nebo smazaná).';
  if (f.shared === true) return 'Soubor na Google Disku je sdílený s někým dalším – aplikace ho jako verzi nepoužije.';
  if (f.ownedByMe !== true || ap?.[VER_TAG] !== 'v' || ap.of !== projFileId || ap.vid !== item.vid) return 'Soubor na Google Disku už není touto verzí – nic se nestalo.';
  return f;
}

/** A version read from Drive: its text and whether it is what was sent (the SHA-256 of its bytes matches). */
export interface DriveVersionRead {
  text: string;
  verified: boolean;
}

/**
 * Downloads a version file (never past VERSIONS_LIMIT_BYTES, 4B). `verified`: its SHA-256 matches its
 * mark and Drive's checksum – anything else is only offered "as it is" (5A). Never saved on the device.
 */
export async function readDriveVersion(item: DriveVersionItem, projFileId: string): Promise<DriveVersionRead | string> {
  const same = sameUid();
  const f = await checkedFile(item, projFileId);
  same();
  if (typeof f === 'string') return f;
  const size = Number(f.size);
  if (size > VERSIONS_LIMIT_BYTES) return 'Verze na Google Disku je větší než 200 MB – nestahuje se.';
  const r = await readVersionFile(item.fileId, VERSIONS_LIMIT_BYTES, Number.isFinite(size) && size > 0 ? size : undefined);
  same();
  const mark = f.appProperties?.sha;
  const verified = typeof mark === 'string' && mark === r.sha256 && !!f.sha256Checksum && f.sha256Checksum === r.sha256;
  return { text: r.text, verified };
}

/**
 * Moves a version file to the Drive trash (never deleted; restorable there for 30 days). Only the
 * account's own file of this version in the project's versions folder. Null = done, else why not.
 */
export async function trashDriveVersion(item: DriveVersionItem, projFileId: string): Promise<string | null> {
  const same = sameUid();
  const f = await checkedFile(item, projFileId);
  same();
  if (typeof f === 'string') return f;
  const folders = await versionFolderIds(projFileId);
  same();
  if (!f.parents?.some((p) => folders.includes(p))) return 'Soubor je mimo složku verzí – na Disku ho aplikace nemění.';
  const after = await patchVersionFile(item.fileId, { trashed: true });
  forgetListing(projFileId);
  return after.trashed === true ? null : 'Google Disk soubor do koše nepřesunul.';
}

/** Takes a version file this app moved to the trash back (the device's delete failed after it). */
export async function untrashDriveVersion(item: DriveVersionItem, projFileId: string): Promise<boolean> {
  const same = sameUid();
  const f = await versionFileMeta(item.fileId);
  same();
  const ap = f?.appProperties;
  if (!f || !f.trashed || f.shared === true || f.ownedByMe !== true || ap?.[VER_TAG] !== 'v' || ap.of !== projFileId || ap.vid !== item.vid) return false;
  const after = await patchVersionFile(item.fileId, { trashed: false });
  forgetListing(projFileId);
  return after.trashed === false;
}
