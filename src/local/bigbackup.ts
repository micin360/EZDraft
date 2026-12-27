/**
 * Contents of the windows' backups too big for localStorage (~5 MB for the whole site, #652, D-234): a row
 * `wbak:<time36>-<the backup's id>-<random>` of the local database per stored state. The backup itself stays in localStorage
 * (local/backup.ts) – where the project is, whose it is – and names its row. A row is never written over: the
 * new one is complete before the backup names it, so a window that ends midway leaves the state before. It keeps
 * what the backup says (`info`: where, whose), for the case the browser lost the backup's last write.
 */
import { db, keysWithPrefix, requestPersistence } from './db';
import { freeHistory } from './drivehistory';
import { BIG_PREFIX, type BigStore } from './backup';

/** A database that doesn't answer never stops the backups (or a start) for good. */
const WAIT_MS = 15_000;
const TIMEOUT = 'backup timeout';

function within<T>(run: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([run, new Promise<T>((_, no) => (t = setTimeout(() => no(new Error(TIMEOUT)), ms)))]).finally(() => clearTimeout(t));
}

export function bigBackups(waitMs = WAIT_MS): BigStore {
  return {
    async put(prefix, content, info, now, spare) {
      const key = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
      const add = () =>
        within(db.docs.add({ key, content, info, updatedAt: now }), waitMs).then(
          () => 'ok',
          (e: unknown) => (e instanceof Error && e.message === TIMEOUT ? 'late' : 'failed'),
        );
      let r = await add();
      // Full: earlier versions kept only for merging (D-230) make room for the work itself.
      if (r === 'failed' && !spare && (await within(freeHistory(), waitMs).catch(() => false))) r = await add();
      // (A row stored after the limit is cleared later: nothing names it.)
      if (r !== 'ok') return null;
      if (!spare) requestPersistence();
      return key;
    },
    putNow(prefix, content, info, now) {
      const key = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
      try {
        // The browser's own transaction: Dexie's would begin and commit only in later steps, which a closing window doesn't have.
        const tx = (db.backendDB() as IDBDatabase).transaction('docs', 'readwrite');
        const stored = new Promise<boolean>((r) => {
          tx.oncomplete = () => r(true);
          tx.onabort = () => r(false);
        });
        tx.objectStore('docs').add({ key, content, info, updatedAt: now });
        tx.commit?.();
        return { key, stored };
      } catch {
        return null; // not open (yet), closing
      }
    },
    async get(key) {
      const row = await within(db.docs.get(key), waitMs);
      return typeof row?.content === 'string' ? { content: row.content, info: row.info } : null;
    },
    async remove(key) {
      await db.docs.delete(key).catch(() => undefined);
    },
    keys: () => within(keysWithPrefix(BIG_PREFIX), waitMs),
  };
}
