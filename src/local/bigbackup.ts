/**
 * Contents of the windows' backups too big for localStorage (~5 MB for the whole site, #652, D-234): a row
 * `wbak:<time36>-<the backup's id>-<random>` of the local database per stored state. The backup itself stays in localStorage
 * (local/backup.ts) – where the project is, whose it is – and names its row. A row is never written over: the
 * new one is complete before the backup names it, so a window that ends midway leaves the state before. It keeps
 * what the backup says (`info`: where, whose), for the case the browser lost the backup's last write.
 *
 * The journal (#826, D-271): `wlog:<the backup's id>` = the backup as it is now, `wlog0:<…>` = the content its changes are
 * told from. Both are written over in one transaction – one that didn't finish leaves the state before.
 */
import { db, keysWithPrefix, requestPersistence } from './db';
import { freeHistory } from './drivehistory';
import { BIG_PREFIX, type BigStore } from './backup';

const LOG_PREFIX = 'wlog:';
const LOG_BASE = 'wlog0:';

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
    log(id, entry, base) {
      return new Promise<boolean>((r) => {
        let tx: IDBTransaction | null = null;
        try {
          tx = (db.backendDB() as IDBDatabase).transaction('docs', 'readwrite');
          tx.oncomplete = () => r(true);
          tx.onabort = () => r(false);
          const docs = tx.objectStore('docs');
          if (base) docs.put({ key: LOG_BASE + id, content: base.content, info: { n: base.n }, updatedAt: entry.at });
          else if (entry.n === null) docs.delete(LOG_BASE + id); // (of a content it says nothing of any more)
          docs.put({ key: LOG_PREFIX + id, content: entry.content, info: { n: entry.n }, updatedAt: entry.at });
          tx.commit?.();
        } catch {
          // Not open (yet), closing; never one of the two rows alone.
          try {
            tx?.abort();
          } catch {
            /* over already */
          }
          r(false);
        }
      });
    },
    async logs() {
      const rows = await within(db.docs.where('key').startsWith(LOG_PREFIX).toArray(), waitMs);
      return rows.map((r) => ({ id: r.key.slice(LOG_PREFIX.length), at: r.updatedAt, content: r.content ?? '' }));
    },
    async readLog(id) {
      const [e, b] = await within(db.docs.bulkGet([LOG_PREFIX + id, LOG_BASE + id]), waitMs);
      if (typeof e?.content !== 'string') return null;
      const n = (e.info as { n?: unknown } | undefined)?.n;
      const own = typeof n === 'string' && (b?.info as { n?: unknown } | undefined)?.n === n;
      return { at: e.updatedAt, content: e.content, n: typeof n === 'string' ? n : null, base: own && typeof b?.content === 'string' ? b.content : null };
    },
    unlog(id) {
      try {
        const tx = (db.backendDB() as IDBDatabase).transaction('docs', 'readwrite');
        for (const p of [LOG_PREFIX, LOG_BASE]) tx.objectStore('docs').delete(p + id);
        tx.commit?.();
      } catch {
        void db.docs.bulkDelete([LOG_PREFIX + id, LOG_BASE + id]).catch(() => undefined);
      }
    },
  };
}
