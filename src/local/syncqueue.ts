/**
 * Background Sync Engine (outbox pattern).
 *
 *  - every change for a server is first written to the local `sync_queue` (survives restarts)
 *  - when online, items are taken in chronological order, grouped per target and handed to the
 *    registered handler, which sends them in one transactional batch
 *  - after the server confirmed the write, the items are deleted from the queue
 *  - failures are retried with exponential backoff; going online triggers an immediate flush
 */
import { db, QueueItem, QueueKind } from './db';
import { connectivity, isNetworkError } from './connectivity';

/** Sends a chronological group of items for one target. Throw to keep them for a retry. */
export type QueueHandler = (items: QueueItem[]) => Promise<void>;

/** Thrown by a handler when the target can't be reached right now (not counted as a failure). */
export class NotReady extends Error {
  constructor(msg = 'Cíl zatím není připojený.') {
    super(msg);
  }
}

export interface QueueStatus {
  pending: number;
  online: boolean;
  flushing: boolean;
  lastError: string | null;
}

export class SyncQueue {
  private handlers = new Map<QueueKind, QueueHandler>();
  private flushing: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private backoff = 0;
  private listeners = new Set<(s: QueueStatus) => void>();
  private status: QueueStatus = { pending: 0, online: connectivity.online, flushing: false, lastError: null };

  constructor() {
    connectivity.onChange((online) => {
      this.status.online = online;
      this.emit();
      if (online) {
        this.backoff = 0;
        this.schedule(0);
      }
    });
    void this.refreshCount().then(() => this.schedule(500));
  }

  register(kind: QueueKind, handler: QueueHandler) {
    this.handlers.set(kind, handler);
    this.schedule(0);
  }

  subscribe(fn: (s: QueueStatus) => void): () => void {
    this.listeners.add(fn);
    fn(this.status);
    return () => this.listeners.delete(fn);
  }

  /**
   * Adds a mutation. `coalesce`: replace older pending items of the same kind+target
   * (a full snapshot makes them obsolete – e.g. a Drive save). False = it could not be stored
   * (IndexedDB full / unavailable) – nothing was replaced.
   */
  async enqueue(kind: QueueKind, key: string, payload: Uint8Array | string, coalesce = false): Promise<boolean> {
    let ok = true;
    try {
      await db.transaction('rw', db.sync_queue, async () => {
        if (coalesce) await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind).delete();
        await db.sync_queue.add({ kind, key, payload, timestamp: Date.now(), attempts: 0 });
      });
    } catch {
      ok = false; // IndexedDB unavailable: the caller decides (a project file still has the change)
    }
    await this.refreshCount();
    // Nothing new to deliver when it wasn't stored: the queue's own back-off is kept.
    if (ok) this.schedule(kind === 'yjs' ? 150 : 0);
    return ok;
  }

  /** Pending items for a target (e.g. the newest Drive snapshot). */
  async pendingFor(kind: QueueKind, key: string): Promise<QueueItem[]> {
    try {
      return (await db.sync_queue.where('key').equals(key).toArray()).filter((i) => i.kind === kind).sort((a, b) => a.seq! - b.seq!);
    } catch {
      return [];
    }
  }

  /** Drops everything for a target (e.g. sharing ended). */
  async discard(kind: QueueKind, key: string) {
    try {
      await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind).delete();
    } catch {
      /* ignore */
    }
    await this.refreshCount();
  }

  /** Try to deliver now (also called when a target connects). */
  flushSoon() {
    this.schedule(0);
  }

  private schedule(ms: number) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => void this.flush(), ms);
  }

  async flush(): Promise<void> {
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = this.run().finally(() => {
      this.flushing = null;
      this.status.flushing = false;
      this.emit();
    });
    await this.flushing;
    if (this.again) {
      this.again = false;
      await this.flush();
    }
  }

  private async run() {
    if (!connectivity.online) return;
    let items: QueueItem[];
    try {
      items = await db.sync_queue.orderBy('seq').toArray();
    } catch {
      return;
    }
    if (!items.length) return;
    this.status.flushing = true;
    this.emit();

    // Chronological groups per target, in the order of their oldest item.
    const groups = new Map<string, QueueItem[]>();
    for (const it of items) {
      const g = `${it.kind}\u0000${it.key}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(it);
    }

    let failed = false;
    let notReady = false;
    for (const group of groups.values()) {
      const handler = this.handlers.get(group[0].kind);
      if (!handler) {
        notReady = true;
        continue;
      }
      try {
        await handler(group);
        await db.sync_queue.bulkDelete(group.map((i) => i.seq!));
        this.status.lastError = null;
        connectivity.report(true);
      } catch (e) {
        if (e instanceof NotReady) {
          notReady = true;
          continue;
        }
        failed = true;
        const msg = e instanceof Error ? e.message : String(e);
        this.status.lastError = msg;
        if (isNetworkError(e)) connectivity.report(false);
        try {
          await db.sync_queue.bulkPut(group.map((i) => ({ ...i, attempts: i.attempts + 1, lastError: msg })));
        } catch {
          /* ignore */
        }
      }
    }
    await this.refreshCount();
    if (failed) {
      this.backoff = Math.min(60_000, this.backoff ? this.backoff * 2 : 2_000);
      this.schedule(this.backoff);
    } else {
      this.backoff = 0;
      if (notReady && this.status.pending) this.schedule(5_000);
    }
  }

  private async refreshCount() {
    try {
      this.status.pending = await db.sync_queue.count();
    } catch {
      this.status.pending = 0;
    }
    this.emit();
  }

  private emit() {
    for (const fn of this.listeners) fn({ ...this.status });
  }
}

export const syncQueue = new SyncQueue();
