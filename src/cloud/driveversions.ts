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
import { dropDriveCopy, driveCopy, keepDriveId, readVersionForDrive, setDriveCopy, VER, type DriveCopyState, type VersionMeta } from '../local/versions';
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
}

/** What one delivery did (tests and the dialog's labels). */
export type VersionDelivery = 'sent' | 'found' | 'gone' | DriveCopyState;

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
  // Deleted or pruned on the device, sent already, or not this account's: nothing to send.
  if (!copy || copy.state !== 'pending' || copy.owner !== uid || !key.startsWith(VER) || !copy.proj.startsWith('drive:')) return 'gone';
  const mark = async (state: DriveCopyState, more: { fileId?: string } = {}) => {
    await setDriveCopy(key, { state, ...more });
    return state;
  };
  if (!opts.enabled()) return mark('local');
  const fileId = copy.proj.slice('drive:'.length);
  // Read first (the device only): a storage error is passing (thrown, tried again); a version deleted
  // meanwhile is gone; a damaged one is never sent and never retried.
  const read = await readVersionForDrive(key, uid);
  if (read === 'gone') {
    await dropDriveCopy(key);
    return 'gone';
  }
  if (read === 'damaged') return mark('local');
  // An image missing on the device: never a partial backup on Drive (kept on the device).
  if (read.missing > 0) return mark('local');
  let content: string;
  try {
    content = driveContent(read.content);
  } catch {
    return mark('local'); // not a project's JSON (a damaged row): never sent, never retried
  }
  const vid = versionId(key);
  const m = read.meta;
  try {
    // Only the owner's own project (a guest's or another account's file: kept on the device, 3A).
    const own = await driveProjectOwnership(fileId);
    still();
    if (own !== 'own') return mark('local');
    // An earlier attempt's file (it timed out after Drive made it): that one, never a second.
    const found = await findVersionFile(fileId, vid);
    still();
    if (found) {
      await mark('sent', { fileId: found.id });
      return 'found';
    }
    // Made under the kept ID but not listed yet: that one too (before the limit counts it as used).
    if (copy.id) {
      const earlier = await versionFileById(copy.id, vid);
      still();
      if (earlier) {
        await mark('sent', { fileId: earlier.id });
        return 'found';
      }
    }
    const size = new TextEncoder().encode(content).length;
    // At most VERSIONS_LIMIT_BYTES per project on Drive: above, the version stays on the device.
    const used = (await listVersionFiles(fileId)).reduce((n, f) => n + (Number(f.size) || 0), 0);
    still();
    if (used + size > VERSIONS_LIMIT_BYTES) return mark('limit');
    // The reserve: versions never take the room the project itself is saved to.
    const quota = await driveStorageQuota();
    still();
    if (quota.limit !== null && quota.limit - quota.usage - size < reserveOf(quota.limit)) return mark('full');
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
      const f = await createVersionFile(
        folder,
        id,
        versionFileName(m),
        cleanShortText(`Verze projektu ${m.title || 'Projekt'} z EZDraftu${m.name ? ` – ${m.name}` : ''}`, 300),
        { of: fileId, vid, sha, kind: m.kind, at: String(m.at) },
        content,
      );
      await mark('sent', { fileId: f.id });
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
    if (why === 'full') return mark('full');
    // Refused for good at any step (no permission, a limit on items, refused as invalid): kept on the device.
    if (why === 'denied' || why === 'invalid' || why === 'limit') return mark('local');
    // An upload Drive never lets start here (no session given, a large version): not tried for ever.
    if (e instanceof DriveUploadNotStarted && item.attempts >= 2) return mark('local');
    throw e;
  }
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
