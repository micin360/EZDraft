/**
 * Local database (IndexedDB via Dexie) – the local-first layer under the project files.
 *
 *  docs        key-value rows (shared projects per account – `<uid>` = Firebase account, issue #63;
 *              rows without it were written by earlier versions and belong to legacyOwner()):
 *                y:<uid>:<pid>  Yjs state of a shared project (works offline, merges on reconnect);
 *                               version = tag of the window that wrote it last (issue #49)
 *                share:<uid>:<pid>  cached share info + role (open a shared project offline)
 *                anc:<uid>:<pid>:<version>  a version of an item of a shared project this device's edit wrote over
 *                               (the common ancestor of a later concurrent edit, #571, D-199; info = AncestorRow –
 *                               the oldest go first, all with the shared copy's end)
 *                base:<locKey>  last content synchronised with a file / Drive + its version (shared by
 *                               all windows; for a local file each window keeps its own base in memory
 *                               and this row only signals another window's write – F9, D-070)
 *                               (a Drive project's `info` = the line it is made from, D-230, local/drivelineage.ts)
 *                sent:drive:<uid>:<file>  the content being uploaded (D-082); hist: / hver: / himg:drive:<uid>:<file>
 *                               the last versions this device's work was made from (local/drivehistory.ts);
 *                               verify:drive:<uid>:<file> Drive to be asked once whether it still has the last
 *                               save; lost:drive:<uid>:<file> overwritten saves not found on Drive, told (D-230)
 *                cache:<locKey> latest local content of a Drive project (open it offline)
 *                gone:<uid>:<pid>  a guest's shared project whose sharing ended: the local copy with the
 *                               unsent queued updates, kept before they were forgotten (issue #60);
 *                               info = { title, at }. Never removed automatically.
 *                title:<uid>:<pid>  a new shared title not sent yet (D-183, #660); info = PendingTitle (cloud/controller)
 *                titletold:<uid>:<pid>  the shared title its owner was told of (content; #660)
 *                canvas-unknown:<pid>:<bpos|btype|bedge|bscn|bchr|bseq|btag>  own shared project's file was loaded without this
 *                               canvas section – its absence is no deletion (D-060 (1), cloud/controller)
 *                ccopy:<uid|~>:<pid|local>:<t36>  a conflict copy of a whole project kept in a browser
 *                               (earlier versions: ccopy:<pid>:<t36>); cimg:<record>:<hash> the other
 *                               version of an image kept on this device (earlier: cimg:<record>);
 *                               dcopy:<key>  their small description (title, size, owner) for the Hub –
 *                               all in local/devicecopies.ts (#115, #35). Never removed automatically.
 *                ver:<uid|~>:<t36>-<rnd>  a version of a project kept on this device (gzip of its JSON),
 *                               vinf:<that key> its description, vimg:<sha256> an image of one or more
 *                               versions – all in local/versions.ts (#176, D-121)
 *                wbak:<t36>-<backup>-<rnd>  the content of a window's backup too big for localStorage (local/bigbackup.ts,
 *                               #652, D-234); the backup there names it, one nobody names is cleared
 *                wlog:<backup>  the journal of a window's backup (its last changes), wlog0:<backup> the content they are told
 *                               from (local/bigbackup.ts, #826, D-271); gone with the backup
 *  sync_queue  outbox of changes not yet delivered to the server (Firestore / Google Drive),
 *              sent in chronological order by the background sync engine.
 */
import Dexie, { type Table } from 'dexie';

/** 'drive-version': a version of a Drive project to keep on its owner's Drive too (#184, D-125). */
export type QueueKind = 'yjs' | 'drive-save' | 'drive-version';

export interface QueueItem {
  seq?: number;
  kind: QueueKind;
  /** Target: share pid for 'yjs', Drive file id for 'drive-save', the version's key for 'drive-version'. */
  key: string;
  /** Yjs update (binary), full project JSON, or the version's project (`drive:<id>`, read when sent). */
  payload: Uint8Array | string;
  /**
   * 'yjs': the account whose edit it is – delivered only by that account's session (issue #63).
   * Missing = written by an earlier version: belongs to legacyOwner().
   */
  uid?: string;
  /** Unix ms – ordering and diagnostics. */
  timestamp: number;
  attempts: number;
  lastError?: string;
}

export interface DocRow {
  key: string;
  state?: Uint8Array;
  content?: string;
  version?: string;
  info?: unknown;
  updatedAt: number;
}

class LocalDB extends Dexie {
  sync_queue!: Table<QueueItem, number>;
  docs!: Table<DocRow, string>;

  constructor() {
    super('aidraft');
    this.version(1).stores({
      sync_queue: '++seq, kind, key, timestamp',
      docs: 'key',
    });
  }
}

export const db = new LocalDB();

export async function getDoc(key: string): Promise<DocRow | undefined> {
  try {
    return await db.docs.get(key);
  } catch {
    return undefined;
  }
}

/** Stores a row; false when the storage failed (callers that must know check it). */
export async function putDoc(row: Omit<DocRow, 'updatedAt'> & { updatedAt?: number }): Promise<boolean> {
  try {
    await db.docs.put({ ...row, updatedAt: row.updatedAt ?? Date.now() });
    return true;
  } catch {
    /* storage unavailable – the project file still has everything */
    return false;
  }
}

/**
 * Reads and writes a row in ONE transaction, so no other window writes in between. `fn` must be
 * synchronous (an await of anything else would end the transaction). False = storage failed.
 */
export async function updateDoc(key: string, fn: (old: DocRow | undefined) => Omit<DocRow, 'key' | 'updatedAt'>): Promise<boolean> {
  try {
    await db.transaction('rw', db.docs, async () => {
      const old = await db.docs.get(key);
      await db.docs.put({ ...fn(old), key, updatedAt: Date.now() });
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Asked for and committed in this very step: the window is closing, no later one may come (#742; as the backup's
 * `putNow`). Not sure to get there. False at once = the database isn't open.
 */
export function putDocNow(row: DocRow): boolean {
  try {
    // (The browser's own transaction: Dexie's would begin only in a later step.)
    const tx = (db.backendDB() as IDBDatabase).transaction('docs', 'readwrite');
    tx.objectStore('docs').put(row);
    tx.commit?.();
    return true;
  } catch {
    return false;
  }
}

/** Deletes a row if it still is the one `is` accepts – true for one window only (whoever took it tells of it). */
export async function takeDoc(key: string, is: (row: DocRow) => boolean): Promise<boolean> {
  try {
    return await db.transaction('rw', db.docs, async () => {
      const row = await db.docs.get(key);
      if (!row || !is(row)) return false;
      await db.docs.delete(key);
      return true;
    });
  } catch {
    return false;
  }
}

/** Keys of the rows under a prefix – the values are never read (they may be megabytes). */
export async function keysWithPrefix(prefix: string): Promise<string[]> {
  return (await db.docs.where('key').startsWith(prefix).primaryKeys()) as string[];
}

let persistAsked = false;
/**
 * Asks the browser to keep this site's storage (not cleared when space runs low), once per page, after
 * data that is nowhere else was stored (#115). Never awaited by callers, never throws; the answer is
 * the browser's (Safari may say no – the app then tells the user to download what matters).
 */
export function requestPersistence(): void {
  if (persistAsked) return;
  persistAsked = true;
  try {
    const s = typeof navigator !== 'undefined' ? (navigator as Navigator & { storage?: StorageManager }).storage : undefined;
    if (!s?.persist) return;
    void Promise.resolve(s.persisted?.())
      .then((already) => (already ? true : s.persist()))
      .catch(() => undefined);
  } catch {
    /* not available */
  }
}
/** Tests only: ask again. */
export function resetPersistenceForTests() {
  persistAsked = false;
}

export async function deleteDocs(...keys: string[]) {
  try {
    await db.docs.bulkDelete(keys);
  } catch {
    /* ignore */
  }
}

// ------------------------------------------------------------------ data of an account (issue #63)

/** Local copy of a shared project's document for an account. */
export const copyKey = (uid: string, pid: string) => `y:${uid}:${pid}`;
/** Cached share info + role of a shared project for an account. */
export const shareKey = (uid: string, pid: string) => `share:${uid}:${pid}`;
/** A new title of a shared project waiting to be sent (#660), for an account. */
export const titleKey = (uid: string, pid: string) => `title:${uid}:${pid}`;
/** The shared title the owner was told of (#660). */
export const titleToldKey = (uid: string, pid: string) => `titletold:${uid}:${pid}`;
/** The versions this device's edits wrote over in a shared project (#571), for an account: `<prefix><version id>`. */
export const ancestorPrefix = (uid: string, pid: string) => `anc:${uid}:${pid}:`;
/** What a guest kept of a project whose sharing ended (#60), for an account. */
export const goneKey = (uid: string, pid: string) => `gone:${uid}:${pid}`;
/** Rows of earlier versions (no account in the key). */
export const legacyCopyKey = (pid: string) => `y:${pid}`;
export const legacyShareKey = (pid: string) => `share:${pid}`;

const LEGACY_OWNER = 'aidraft.cloud.legacyUid';

/**
 * The account the shared-project data of earlier versions (no account in the key or queue item)
 * belongs to: the account whose sign-in was restored at the first start after the update (claimLegacy).
 * No other account ever reads, sends or removes it. Null = nobody (not decided yet, or no account was
 * restored then – the data stays unused).
 */
export function legacyOwner(): string | null {
  try {
    return localStorage.getItem(LEGACY_OWNER) || null;
  } catch {
    return null;
  }
}

/**
 * Decided once, at the first start after the update: the account restored from the persistent sign-in
 * then (null = none – an account signed in interactively later never takes the data over).
 */
export function claimLegacy(uid: string | null) {
  try {
    if (localStorage.getItem(LEGACY_OWNER) === null) localStorage.setItem(LEGACY_OWNER, uid ?? '');
  } catch {
    /* storage unavailable: the earlier data stays unused */
  }
}

export const ownsLegacy = (uid: string) => !!uid && legacyOwner() === uid;

/** The account a queue item belongs to (an item of an earlier version: the legacy owner). */
export const itemOwner = (i: QueueItem): string | null => i.uid ?? legacyOwner();

let account: string | null = null;
const accountListeners = new Set<(uid: string | null) => void>();
/** The account signed in in this window (set by the cloud controller); null = none. */
export const currentAccount = () => account;
export function setCurrentAccount(uid: string | null) {
  if (uid === account) return;
  account = uid;
  for (const fn of accountListeners) fn(uid);
}
/** Called when another account (or none) is signed in in this window. */
export function onAccountChange(fn: (uid: string | null) => void): () => void {
  accountListeners.add(fn);
  return () => accountListeners.delete(fn);
}

// ------------------------------------------------------------------ Drive rows of an account (D-080)

/** Latest local content of a Drive project, of an account. */
export const driveCacheKey = (uid: string, fileId: string) => `cache:drive:${uid}:${fileId}`;
/** Merge base of a Drive project (last version synchronised), of an account. */
export const driveBaseKey = (uid: string, fileId: string) => `base:drive:${uid}:${fileId}`;
/** Rows of earlier versions (no account). */
export const legacyDriveCacheKey = (fileId: string) => `cache:drive:${fileId}`;
export const legacyDriveBaseKey = (fileId: string) => `base:drive:${fileId}`;
/** The account that took over a file's rows of earlier versions (content = uid, decided once). */
export const legacyDriveClaimKey = (fileId: string) => `legacy:drive:${fileId}`;

/**
 * The signed-in account may deliver (and sees as its own) this item: 'yjs' only its own edits (#63);
 * 'drive-save' its own snapshots and those of earlier versions (no account – whose they are is decided
 * per file when delivered: the account that took over the file's earlier rows, D-080).
 */
export function itemForAccount(i: QueueItem, uid: string | null): boolean {
  // An earlier version's item: the owner of the earlier data's (none known = any account may need it).
  if (i.kind === 'drive-save') return !!uid && (i.uid ? i.uid === uid : (legacyOwner() ?? uid) === uid);
  return !!uid && itemOwner(i) === uid;
}

/** A new 'drive-save' queue item – always of an account (D-080). */
export const driveItem = (fileId: string, payload: string, uid: string, timestamp = Date.now()): QueueItem => ({
  kind: 'drive-save',
  key: fileId,
  payload,
  timestamp,
  attempts: 0,
  uid,
});

/** Stable id of this installation (used for idempotent writes). */
export const deviceId = (() => {
  try {
    let id = localStorage.getItem('aidraft.device');
    if (!id) {
      id = Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('aidraft.device', id);
    }
    return id;
  } catch {
    return 'dev' + Math.random().toString(36).slice(2, 10);
  }
})();
