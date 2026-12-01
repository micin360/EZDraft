/**
 * Local database (IndexedDB via Dexie) – the local-first layer under the project files.
 *
 *  docs        key-value rows:
 *                y:<pid>        Yjs state of a shared project (works offline, merges on reconnect);
 *                               version = tag of the window that wrote it last (issue #49)
 *                share:<pid>    cached share info + role (open a shared project offline)
 *                base:<locKey>  last content synchronised with a file / Drive + its version (shared by
 *                               all windows; for a local file each window keeps its own base in memory
 *                               and this row only signals another window's write – F9, D-070)
 *                cache:<locKey> latest local content of a Drive project (open it offline)
 *                gone:<pid>     a guest's shared project whose sharing ended: the local copy with the
 *                               unsent queued updates, kept before they were forgotten (issue #60);
 *                               info = { title, at }. Never removed automatically.
 *                canvas-unknown:<pid>:<bpos|btype>  own shared project's file was loaded without this
 *                               canvas section – its absence is no deletion (D-060 (1), cloud/controller)
 *  sync_queue  outbox of changes not yet delivered to the server (Firestore / Google Drive),
 *              sent in chronological order by the background sync engine.
 */
import Dexie, { type Table } from 'dexie';

export type QueueKind = 'yjs' | 'drive-save';

export interface QueueItem {
  seq?: number;
  kind: QueueKind;
  /** Target: share pid for 'yjs', Drive file id for 'drive-save'. */
  key: string;
  /** Yjs update (binary) or full project JSON. */
  payload: Uint8Array | string;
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

export async function deleteDocs(...keys: string[]) {
  try {
    await db.docs.bulkDelete(keys);
  } catch {
    /* ignore */
  }
}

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
