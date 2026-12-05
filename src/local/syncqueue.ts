/**
 * Background Sync Engine (outbox pattern).
 *
 *  - every change for a server is first written to the local `sync_queue` (survives restarts)
 *  - when online, items are taken in chronological order, grouped per target and handed to the
 *    registered handler, which sends them in one transactional batch
 *  - after the server confirmed the write, the items are deleted from the queue
 *  - failures are retried with exponential backoff; going online triggers an immediate flush
 *  - an `exclusive` kind is delivered by one window of the device at a time (Web Lock per target,
 *    `ifAvailable`): its items are read again, sent and removed under the lock (issue #49)
 */
import { currentAccount, db, itemForAccount, QueueItem, QueueKind } from './db';
import { connectivity, isNetworkError } from './connectivity';
import { lockApiFrom, lockName, type LockApi } from './projectlock';

/** Sends a chronological group of items for one target. Throw to keep them for a retry. */
export type QueueHandler = (items: QueueItem[]) => Promise<void>;

/** Thrown by a handler when the target can't be reached right now (not counted as a failure). */
export class NotReady extends Error {
  constructor(msg = 'Cíl zatím není připojený.') {
    super(msg);
  }
}

export interface HandlerOptions {
  /**
   * One window of the device at a time per target (Web Lock `aidraft:outbox:<kind>:<key>`, never waited
   * for): the items are read again under the lock, so a window never sends a stale selection that
   * another window delivered meanwhile. Busy = tried again shortly, not a failure.
   */
  exclusive?: boolean;
}

type Result = 'ok' | 'notReady' | 'failed' | 'busy';

export interface QueueStatus {
  /** Items of the signed-in account (another account's wait for it and are not counted, #63). */
  pending: number;
  /**
   * Of `pending`: items the last attempt could not hand to their target (NotReady – the project is
   * not open in this window, or only for reading, #59). They wait; nothing is being sent for them.
   */
  waiting: number;
  online: boolean;
  flushing: boolean;
  lastError: string | null;
}

/** Targets delivered at the same time (D-082). */
const LANES = 4;

export class SyncQueue {
  private handlers = new Map<QueueKind, { fn: QueueHandler; opts: HandlerOptions }>();
  private locks: LockApi | null;
  private busyMs: () => number;
  private flushing: Promise<void> | null = null;
  private again = false;
  private timer = 0;
  private backoff = 0;
  /**
   * When this queue itself reported the connection down (a network error while delivering): the time
   * of the next delivery attempt as a probe (D-082). Without it the outbox would wait for the browser's
   * `online` event, which never comes while the device stays connected (only Drive in use). 0 = none.
   */
  private probeAt = 0;
  private listeners = new Set<(s: QueueStatus) => void>();
  private status: QueueStatus = { pending: 0, waiting: 0, online: connectivity.online, flushing: false, lastError: null };

  /**
   * `locks`: Web Locks of the device (null = none: every window delivers, as before – the handlers'
   * ids keep that safe). `busyMs`: delay before trying a target whose lock another window holds.
   */
  constructor(opts: { locks?: LockApi | null; busyMs?: () => number } = {}) {
    this.locks = opts.locks ?? null;
    this.busyMs = opts.busyMs ?? (() => 1_000 + Math.random() * 1_000);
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

  register(kind: QueueKind, handler: QueueHandler, opts: HandlerOptions = {}) {
    this.handlers.set(kind, { fn: handler, opts });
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
  async enqueue(kind: QueueKind, key: string, payload: Uint8Array | string, coalesce = false, uid?: string): Promise<boolean> {
    let ok = true;
    try {
      await db.transaction('rw', db.sync_queue, async () => {
        // The account's own older items (earlier versions' ones, of the account that takes them over,
        // go with its next delivery – the newest is uploaded, G4 C1, D-080).
        if (coalesce) await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind && i.uid === uid).delete();
        await db.sync_queue.add({ kind, key, payload, timestamp: Date.now(), attempts: 0, ...(uid ? { uid } : {}) });
      });
    } catch {
      ok = false; // IndexedDB unavailable: the caller decides (a project file still has the change)
    }
    // One item added (every keystroke of a shared project): counted without reading the whole queue
    // (G4 M5); a coalesced save or a failure is counted again.
    if (ok && !coalesce) {
      if (itemForAccount({ kind, key, payload, timestamp: 0, attempts: 0, uid }, currentAccount())) this.status.pending++;
      this.emit();
    } else await this.refreshCount();
    // Nothing new to deliver when it wasn't stored: the queue's own back-off is kept.
    if (ok) this.schedule(kind === 'yjs' ? 150 : 0);
    return ok;
  }

  /**
   * Pending items for a target (e.g. the newest Drive snapshot); `uid` given = only that account's
   * items (undefined = the items without an account – an earlier version's).
   */
  async pendingFor(kind: QueueKind, key: string, ...uid: [string | undefined] | []): Promise<QueueItem[]> {
    try {
      return (await db.sync_queue.where('key').equals(key).toArray())
        .filter((i) => i.kind === kind && (!uid.length || i.uid === uid[0]))
        .sort((a, b) => a.seq! - b.seq!);
    } catch {
      return [];
    }
  }

  /** Drops everything for a target (e.g. sharing ended); `which` = only the items it accepts. */
  async discard(kind: QueueKind, key: string, which: (i: QueueItem) => boolean = () => true) {
    try {
      await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind && which(i)).delete();
    } catch {
      /* ignore */
    }
    await this.refreshCount();
  }

  /** Another account signed in: its items count (and may be delivered) now. */
  accountChanged() {
    void this.refreshCount();
    this.schedule(0);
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
    if (!connectivity.online) {
      // Down by another report, or no network at all: waits for the connection to come back.
      if (!this.probeAt || !connectivity.browser) return;
      const wait = this.probeAt - Date.now();
      if (wait > 0) {
        this.schedule(wait);
        return;
      }
      // Probe: tried as when online (a success reports the connection back).
    }
    let items: QueueItem[];
    try {
      items = await db.sync_queue.orderBy('seq').toArray();
    } catch {
      return;
    }
    if (!items.length) {
      this.status.waiting = 0;
      return;
    }
    this.status.flushing = true;
    this.emit();

    // Chronological groups per target and account (#63), in the order of their oldest item.
    const groups = new Map<string, QueueItem[]>();
    for (const it of items) {
      const g = `${it.kind}\u0000${it.key}\u0000${it.uid ?? ''}`;
      if (!groups.has(g)) groups.set(g, []);
      groups.get(g)!.push(it);
    }

    let failed = false;
    let notReady = false;
    let busy = false;
    let waiting = 0;
    const one = async (group: QueueItem[]) => {
      const { kind, key } = group[0];
      const h = this.handlers.get(kind);
      if (!h) {
        notReady = true;
        waiting += group.filter((i) => itemForAccount(i, currentAccount())).length;
        return;
      }
      const r = h.opts.exclusive ? await this.exclusive(kind, key, group[0].uid, h.fn) : await this.deliver(h.fn, group);
      if (r === 'notReady') {
        notReady = true;
        waiting += group.filter((i) => itemForAccount(i, currentAccount())).length;
      }
      else if (r === 'busy') busy = true;
      else if (r === 'failed') failed = true;
    };
    // Targets side by side (at most LANES at once): a long upload of one project never holds up
    // another project or the live collaboration (D-082). One target's groups (accounts, #63) stay one
    // after another, in their order.
    const lanes = new Map<string, QueueItem[][]>();
    for (const group of groups.values()) {
      const t = `${group[0].kind}\u0000${group[0].key}`;
      if (!lanes.has(t)) lanes.set(t, []);
      lanes.get(t)!.push(group);
    }
    const todo = [...lanes.values()];
    const lane = async () => {
      for (let next = todo.shift(); next; next = todo.shift()) for (const group of next) await one(group);
    };
    await Promise.all(Array.from({ length: Math.min(LANES, todo.length) }, lane));
    this.status.waiting = waiting;
    await this.refreshCount();
    if (failed) {
      this.backoff = Math.min(60_000, this.backoff ? this.backoff * 2 : 2_000);
      // Reported down by this run (network error): probed again after the backoff.
      this.probeAt = connectivity.online ? 0 : Date.now() + this.backoff;
      this.schedule(this.backoff);
    } else {
      this.backoff = 0;
      this.probeAt = 0;
      if (busy) this.schedule(this.busyMs());
      else if (notReady && this.status.pending) this.schedule(5_000);
    }
  }

  /**
   * Delivers a target's items of one account under the target's lock, with the items queued NOW
   * (another window may have sent some).
   */
  private async exclusive(kind: QueueKind, key: string, uid: string | undefined, fn: QueueHandler): Promise<Result> {
    const go = async (): Promise<Result> => {
      const items = await this.pendingFor(kind, key, uid);
      return items.length ? this.deliver(fn, items) : 'ok';
    };
    if (!this.locks) return go();
    let r: Result | null = null;
    try {
      // Never waited for (ifAvailable): no wait cycle with any other lock is possible.
      await this.locks.request(lockName.outbox(kind, key), { ifAvailable: true }, async (lock) => {
        r = lock ? await go() : 'busy';
      });
    } catch {
      /* the lock API failed – deliver below rather than never */
    }
    return r ?? go();
  }

  private async deliver(fn: QueueHandler, items: QueueItem[]): Promise<Result> {
    try {
      await fn(items);
      await db.sync_queue.bulkDelete(items.map((i) => i.seq!));
      this.status.lastError = null;
      connectivity.report(true);
      return 'ok';
    } catch (e) {
      if (e instanceof NotReady) return 'notReady';
      const msg = e instanceof Error ? e.message : String(e);
      this.status.lastError = msg;
      if (isNetworkError(e)) connectivity.report(false);
      await this.countAttempt(items, msg);
      return 'failed';
    }
  }

  /**
   * Counts a failed attempt on the rows still queued only: one delivered by another window or replaced
   * (coalesce) meanwhile never comes back (issue #49).
   */
  private async countAttempt(items: QueueItem[], msg: string) {
    try {
      await db.transaction('rw', db.sync_queue, async () => {
        const now = await db.sync_queue.bulkGet(items.map((i) => i.seq!));
        const still = now.filter((i): i is QueueItem => !!i);
        if (still.length) await db.sync_queue.bulkPut(still.map((i) => ({ ...i, attempts: i.attempts + 1, lastError: msg })));
      });
    } catch {
      /* ignore */
    }
  }

  private async refreshCount() {
    try {
      const acc = currentAccount();
      this.status.pending = (await db.sync_queue.toArray()).filter((i) => itemForAccount(i, acc)).length;
    } catch {
      this.status.pending = 0;
    }
    this.status.waiting = Math.min(this.status.waiting, this.status.pending);
    this.emit();
  }

  private emit() {
    for (const fn of this.listeners) fn({ ...this.status });
  }
}

export const syncQueue = new SyncQueue({ locks: lockApiFrom(globalThis) });
