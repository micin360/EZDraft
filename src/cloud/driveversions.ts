/**
 * Versions of Drive projects kept on the owner's Google Drive too (#184, D-125). The outbox handler of
 * 'drive-version' items: one item = one version (its key), its content read from the device when sent.
 * No DOM.
 *
 * Rules:
 * - Only a project on the signed-in account's own Drive (3A: a guest's versions stay on the device), only
 *   under the account that kept the version (D-080).
 * - A version file is a standalone readable project file (images inside, no `share`), in its own tree
 *   (AIDraft/Verze projektů/<project>), marked and found by `appProperties` (drive.ts), with its SHA-256.
 * - Repeatable: a file an earlier attempt made is found by its version ID (`vid`), and its file ID is
 *   generated once and kept – a retry never makes a second file.
 * - Versions never fill the Drive the project is saved to: at most VERSIONS_LIMIT_BYTES per project, and
 *   never below the free-space reserve; a full Drive keeps the version on the device (no retry loop).
 */
import {
  createVersionFile,
  DriveError,
  driveLasting,
  driveProjectOwnership,
  driveStorageQuota,
  findVersionFile,
  listVersionFiles,
  newDriveFileId,
  PROJECT_EXT,
  versionsFolderId,
} from './drive';
import { sha256Text } from './sha256';
import { currentAccount, type QueueItem } from '../local/db';
import { NotReady } from '../local/syncqueue';
import { driveCopy, readVersion, setDriveCopy, VER, type DriveCopyState, type VersionMeta } from '../local/versions';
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
  // Only the owner's own project (a guest's or another account's file: kept on the device, 3A).
  const own = await driveProjectOwnership(fileId);
  still();
  if (own !== 'own') return mark('local');
  const read = await readVersion(key, uid);
  if (!read) return 'gone';
  let content: string;
  try {
    content = driveContent(read.content);
  } catch {
    return mark('local'); // not a project's JSON (a damaged row): never sent, never retried
  }
  const vid = versionId(key);
  // An earlier attempt's file (it timed out after Drive made it): that one, never a second.
  const found = await findVersionFile(fileId, vid);
  still();
  if (found) {
    await mark('sent', { fileId: found.id });
    return 'found';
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
  const folder = await versionsFolderId(fileId, read.meta.title);
  still();
  // The file's ID generated once and kept before uploading (a retry answers 409 for it).
  let id = copy.id;
  if (!id) {
    id = await newDriveFileId();
    still();
    if (!(await setDriveCopy(key, { id }))) return 'gone';
  }
  const m = read.meta;
  try {
    const f = await createVersionFile(
      folder,
      id,
      versionFileName(m),
      cleanShortText(`Verze projektu ${m.title || 'Projekt'} z EZDraftu${m.name ? ` – ${m.name}` : ''}`, 300),
      { of: fileId, vid, sha: await sha256(content), kind: m.kind, at: String(m.at) },
      content,
    );
    await mark('sent', { fileId: f.id });
    return 'sent';
  } catch (e) {
    still();
    const why = driveLasting(e);
    // A full Drive: kept on the device, never tried in a loop (the project's own saves are told, #185).
    if (why === 'full') return mark('full');
    // Refused for good (no permission, a limit on items, refused as invalid): kept on the device.
    if (why === 'denied' || why === 'invalid' || why === 'limit') return mark('local');
    // The generated ID taken by something else: a new one next time.
    if (e instanceof DriveError && e.status === 409) await setDriveCopy(key, { id: undefined });
    throw e;
  }
}
