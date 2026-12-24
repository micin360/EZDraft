/**
 * Contents of the windows' backups too big for localStorage (~5 MB for the whole site, #652, D-234): a row
 * `wbak:<time36>-<random>` of the local database per stored state. The backup itself stays in localStorage
 * (local/backup.ts) – where the project is, whose it is – and names its row. A row is never written over: the
 * new one is complete before the backup names it, so a window that ends midway leaves the state before.
 */
import { db, keysWithPrefix, requestPersistence } from './db';
import { BIG_PREFIX, type BigStore } from './backup';

/** A database that doesn't answer never stops the backups (or a start) for good. */
const WAIT_MS = 15_000;

function within<T>(run: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([run, new Promise<T>((_, no) => (t = setTimeout(() => no(new Error('timeout')), ms)))]).finally(() => clearTimeout(t));
}

export function bigBackups(waitMs = WAIT_MS): BigStore {
  return {
    async put(content, now) {
      const key = `${BIG_PREFIX}${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      try {
        await within(db.docs.add({ key, content, updatedAt: now }), waitMs);
        requestPersistence();
        return key;
      } catch {
        return null; // full or unavailable (a row stored after the limit is cleared later: nothing names it)
      }
    },
    async get(key) {
      const row = await within(db.docs.get(key), waitMs);
      return typeof row?.content === 'string' ? row.content : null;
    },
    async remove(key) {
      await db.docs.delete(key).catch(() => undefined);
    },
    keys: () => within(keysWithPrefix(BIG_PREFIX), waitMs),
  };
}
