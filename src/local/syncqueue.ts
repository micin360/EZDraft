/**
 * Background Sync Engine (outbox pattern).
 *
 *  - every change for a server is first written to the local `sync_queue` (survives restarts)
 *  - when online, items are taken in chronological order, grouped per target and handed to the
 *    registered handler, which sends them in one transactional batch
 *  - after the server confirmed the write, the items are deleted from the queue
 *  - targets are delivered side by side (one lane per target, at most LANES); a failed target is
 *    retried with its own exponential backoff; going online triggers an immediate flush (D-082)
 *  - an `exclusive` kind is delivered by one window of the device at a time (Web Lock per target,
 *    `ifAvailable`): its items are read again, sent and removed under the lock (issue #49)
 */
import { currentAccount, db, getDoc, itemForAccount, QueueItem, QueueKind, shareKey } from './db';
import { connectivity, isNetworkError, SERVICES, type Service } from './connectivity';
import { firestoreErrText } from '../cloud/firestoreerrors';
import { lockApiFrom, lockName, type LockApi } from './projectlock';

/**
 * Sends a chronological group of items for one target. Throw to keep them for a retry. `ack` removes
 * items the server already confirmed while the rest is still being sent (a large delivery in several
 * commits, #61): a later failure then only retries what was not confirmed.
 */
export type QueueHandler = (items: QueueItem[], ack: (seqs: number[]) => Promise<void>) => Promise<void>;

/** Firestore's daily limit is used up (also judged so by the transport: nothing is confirmed any more). */
export const LIMIT = 'resource-exhausted';
/** The refusals below in short: the status bar's text after „Neodesláno – “. */
const REFUSED_SHORT: Record<string, string> = {
  'invalid-argument': 'server odmítl příliš velkou změnu sdíleného projektu',
  [LIMIT]: 'nejspíš je vyčerpaný denní limit cloudu, změny se odešlou později',
};
/**
 * Rejections the server repeats whatever the connection (too large a write, the free daily quota used
 * up): never reported as offline, retried after a long pause, nothing is removed (#61).
 */
const REFUSED: Record<string, string> = {
  'invalid-argument': 'Změny sdíleného projektu server odmítl (příliš velký zápis). Zůstávají uložené v zařízení, zkusím to znovu za 30 minut.',
  'resource-exhausted': 'Server teď změny sdíleného projektu nepřijímá (nejspíš je vyčerpaný denní limit cloudu). Změny zůstávají uložené v zařízení a odešlou se později.',
};
const REFUSED_RETRY_MS = 30 * 60_000;

/**
 * A handler's lasting refusal (the target answered, the write can't go now – e.g. the Drive file is
 * damaged, #78): never reported as offline, nothing removed, retried after `retryMs`. `short` is the
 * status bar text, the message the detail; `code` tells refusals apart (e.g. 'drive-full', #185).
 */
export class Refused extends Error {
  constructor(
    message: string,
    readonly retryMs = REFUSED_RETRY_MS,
    readonly short = message,
    readonly code = '',
  ) {
    super(message);
  }
}

/**
 * What waiting changes wait for (#672; the status bar's words are in statuswords.ts): `project` = opened with the right
 * to edit, `update` = this app updated, `account` = its account, `window` = the window editing the project, `device` = the
 * device's storage readable, `opening` = the project opened, `merge` = another device's changes merged first, `soon` = its turn.
 */
export type WaitWhy = 'project' | 'update' | 'account' | 'window' | 'device' | 'opening' | 'merge' | 'soon';

/** Thrown by a handler when the target can't be reached right now (not counted as a failure). */
export class NotReady extends Error {
  /** `again`: what is left may go at once. */
  constructor(msg = 'Cíl zatím není připojený.', readonly why: WaitWhy = 'project', readonly again = false) {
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
  /**
   * At most this many targets of the kind delivered at once (default: every lane). Versions take one
   * lane, so a long upload of several never holds back the project's own saves (D-125).
   */
  lanes?: number;
}

/** Where the items of a kind go (#682): a service not answering never holds up the other one's. */
const serviceOf = (kind: QueueKind): Service => (kind === 'yjs' ? 'firebase' : 'drive');
const serviceOfTarget = (t: string): Service => serviceOf(t.slice(0, t.indexOf('\u0000')) as QueueKind);
/** The services not answering now. */
const notUp = () => SERVICES.filter((s) => !connectivity.up(s));

type Result = 'ok' | 'notReady' | 'failed' | 'refused' | 'busy';
/** What a delivery tells besides its result; `net` = the target's last real answer was a network error (per target: others may fail meanwhile). */
type Out = { refusal?: Refused; confirmations?: number; again?: boolean; why?: WaitWhy; net?: boolean };

export interface QueueStatus {
  /** Items of the signed-in account (another account's wait for it and are not counted, #63) – changes, not versions. */
  pending: number;
  /** Versions of the signed-in account waiting for its Drive (#184) – counted apart from changes. */
  versions: number;
  /**
   * Of `pending`: items the last attempt could not hand to their target (NotReady – e.g. the project is
   * not open in this window, or only for reading, #59). They wait; nothing is being sent for them.
   */
  waiting: number;
  /** The targets of the `waiting` items (`n` of them); `title` = the shared project's name as this account knows it (#645), null = not known. */
  waitingFor: { kind: QueueKind; key: string; title: string | null; why: WaitWhy; n: number }[];
  /** Every service answers (as far as is known). */
  online: boolean;
  /** Those that don't (#682; all of them = offline), and how many of `pending` go to each service. */
  down: Service[];
  pendingOf: Record<Service, number>;
  flushing: boolean;
  lastError: string | null;
  /** A target refusing its items for good (a Refused handler error, #78) – the first one; null = none. */
  refused: { kind: QueueKind; key: string; short: string; detail: string; code: string } | null;
}

/** How long after another window sent something the status is put right, and how often at most (#706). */
const RECOUNT_MS = 1_000;
const RECOUNT_GAP_MS = 5_000;

/** Targets of one service delivered at the same time (D-082) – each service has its own (#682: a silent one would keep them all). */
const LANES = 4;

export class SyncQueue {
  private handlers = new Map<QueueKind, { fn: QueueHandler; opts: HandlerOptions }>();
  private locks: LockApi | null;
  private busyMs: () => number;
  /** Deliveries running, per target (`kind\u0000key`, D-082): a target is delivered by one lane at a time. */
  private active = new Map<string, Promise<Result>>();
  /** Per target after a failure: retried (by a scheduled pass) not before this time. */
  private retryAt = new Map<string, number>();
  private backoffs = new Map<string, number>();
  /** Items per target that could not be handed over (NotReady), for `status.waiting`. */
  private waitingBy = new Map<string, { n: number; why: WaitWhy }>();
  /** Their names for `status.waitingFor`, and the account they are of (never told to another one). */
  private waitingNames: { uid: string | null; list: { kind: QueueKind; key: string; title: string | null }[] } = { uid: null, list: [] };
  private namesTurn = 0;
  /** Targets whose last delivery was refused by the handler (Refused), for `status.refused`. */
  private refusedBy = new Map<string, NonNullable<QueueStatus['refused']>>();
  /** Passes (reading the queue, starting lanes) run one after another. */
  private passes: Promise<unknown> = Promise.resolve();
  /** Targets waiting for a free lane, in order (each target once; its groups read when queued). */
  private todo = new Map<string, { groups: QueueItem[][]; done: Promise<Result>; settle: (r: Result) => void }>();
  private timer = 0;
  private timerAt = 0;
  /** Something new to deliver or a target ready since a flush() started (it tries waiting targets again). */
  private dirty = false;
  /**
   * Wake-ups (a new item, an account change, the connection back, a handler registered, flushSoon):
   * a target not handed over (NotReady) waits 5 s – unless one came while it was being delivered (#172).
   */
  private wakes = 0;
  /**
   * Per service: when this queue itself reported it down (a network error while delivering), the time
   * of the next delivery attempt as a probe (D-082). Without it the outbox would wait for the browser's
   * `online` event, which never comes while the device stays connected (only Drive in use). 0 = none.
   */
  private probeAt: Record<Service, number> = { drive: 0, firebase: 0 };
  /**
   * The targets that report is about (#675). Once none of them can be tried any more (its project closed, another
   * account, nothing left to send), the report is taken back – there would be nobody to find out the server is back.
   */
  private downBy = new Set<string>();
  /** The last failure of each service (#682: the other one's success says nothing about it). */
  private errors: Record<Service, string | null> = { drive: null, firebase: null };
  private listeners = new Set<(s: QueueStatus) => void>();
  /** Told when a target's items were sent (main.ts tells the other windows, #706). */
  onSent: ((kind: QueueKind, key: string) => void) | null = null;
  private recounting = 0;
  private recountedAt = -Infinity;
  /** The targets with something queued, as last read or added here. */
  private queued = new Set<string>();
  private status: QueueStatus = { pending: 0, versions: 0, waiting: 0, waitingFor: [], online: connectivity.online, down: notUp(), pendingOf: { drive: 0, firebase: 0 }, flushing: false, lastError: null, refused: null };

  /**
   * `locks`: Web Locks of the device (null = none: every window delivers, as before – the handlers'
   * ids keep that safe). `busyMs`: delay before trying a target whose lock another window holds.
   */
  constructor(opts: { locks?: LockApi | null; busyMs?: () => number } = {}) {
    this.locks = opts.locks ?? null;
    this.busyMs = opts.busyMs ?? (() => 1_000 + Math.random() * 1_000);
    for (const service of SERVICES) connectivity.onChange(service, (up, sure) => {
      this.status.online = connectivity.online;
      this.status.down = notUp();
      this.status.refused = this.firstRefused();
      this.emit();
      if (up) {
        // Nobody's report is left: a target kept here would hold back taking back a later one (#675).
        for (const t of [...this.downBy]) if (serviceOfTarget(t) === service) this.downBy.delete(t);
        this.wakes++;
        this.dirty = true;
        // Failed for the connection: tried at once. Refused (the target answered – a full or damaged
        // Drive file, no permission): the connection was never the reason, its retry stands (#185).
        // A report only taken back says nothing new about the target: its growing gaps stand (#675).
        for (const t of [...this.retryAt.keys()]) {
          if (!sure || serviceOfTarget(t) !== service || this.refusedBy.has(t)) continue;
          this.retryAt.delete(t);
          this.backoffs.delete(t);
        }
        this.schedule(0);
      }
    });
    void this.refreshCount().then(() => this.schedule(500));
  }

  register(kind: QueueKind, handler: QueueHandler, opts: HandlerOptions = {}) {
    this.handlers.set(kind, { fn: handler, opts });
    this.wakes++;
    this.dirty = true;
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
   * `guard`: runs first in the same transaction, which then also covers `docs` (D-096); false = nothing
   * is added or replaced (enqueue returns false – the guard knows why), what it wrote stays.
   */
  async enqueue(kind: QueueKind, key: string, payload: Uint8Array | string, coalesce = false, uid?: string, guard?: () => Promise<boolean>): Promise<boolean> {
    return this.add(kind, key, [payload], coalesce, uid, guard);
  }

  /** Several mutations in one write, in order (#742: what was typed while the last write ran) – all of them or none. */
  enqueueAll(kind: QueueKind, key: string, payloads: readonly Uint8Array[], uid?: string): Promise<boolean> {
    return this.add(kind, key, payloads, false, uid);
  }

  /**
   * … asked for and committed in this very step: the window is closing (#742, as the backup's `putNow`). Resolves with
   * their numbers, null = not stored; null at once = the database isn't open.
   */
  enqueueNow(kind: QueueKind, key: string, payloads: readonly Uint8Array[], uid?: string): Promise<number[] | null> | null {
    try {
      const tx = (db.backendDB() as IDBDatabase).transaction('sync_queue', 'readwrite');
      const asked = payloads.map((payload) => tx.objectStore('sync_queue').add({ kind, key, payload, timestamp: Date.now(), attempts: 0, ...(uid ? { uid } : {}) }));
      const stored = new Promise<boolean>((r) => {
        tx.oncomplete = () => r(true);
        tx.onabort = () => r(false);
      });
      tx.commit?.();
      return stored.then((ok) => {
        if (!ok) return null;
        void this.changedElsewhere();
        return asked.map((a) => a.result as number);
      });
    } catch {
      return null;
    }
  }

  /** Counted again, and what is new delivered. */
  private async changedElsewhere() {
    await this.refreshCount();
    this.wakes++;
    this.dirty = true;
    this.schedule(150);
  }

  /** Takes items out again (they are in the queue twice). */
  async drop(seqs: readonly number[]) {
    await db.sync_queue.bulkDelete([...seqs]).catch(() => undefined);
    await this.refreshCount();
  }

  private async add(kind: QueueKind, key: string, payloads: readonly (Uint8Array | string)[], coalesce: boolean, uid?: string, guard?: () => Promise<boolean>): Promise<boolean> {
    let ok = true;
    try {
      const add = async () => {
        if (guard && !(await guard())) {
          ok = false;
          return;
        }
        // The account's own older items (earlier versions' ones, of the account that takes them over,
        // go with its next delivery – the newest is uploaded, G4 C1, D-080).
        if (coalesce) await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind && i.uid === uid).delete();
        await Promise.all(payloads.map((payload) => db.sync_queue.add({ kind, key, payload, timestamp: Date.now(), attempts: 0, ...(uid ? { uid } : {}) })));
      };
      if (guard) await db.transaction('rw', db.sync_queue, db.docs, add);
      else await db.transaction('rw', db.sync_queue, add);
    } catch {
      ok = false; // IndexedDB unavailable: the caller decides (a project file still has the change)
    }
    // One item added (every keystroke of a shared project): counted without reading the whole queue
    // (G4 M5); a coalesced save or a failure is counted again.
    if (ok) this.queued.add(`${kind}\u0000${key}`);
    if (ok && !coalesce) {
      const n = payloads.length;
      if (itemForAccount({ kind, key, payload: '', timestamp: 0, attempts: 0, uid }, currentAccount())) {
        if (kind === 'drive-version') this.status.versions += n;
        else {
          this.status.pending += n;
          this.status.pendingOf = { ...this.status.pendingOf, [serviceOf(kind)]: this.status.pendingOf[serviceOf(kind)] + n };
        }
      }
      this.emit();
    } else await this.refreshCount();
    // Nothing new to deliver when it wasn't stored: the queue's own back-off is kept.
    if (ok) {
      this.wakes++;
      this.dirty = true;
      this.schedule(kind === 'yjs' ? 150 : 0);
    }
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
      // Nothing of the target left for the signed-in account: its refusal and back-off are gone too
      // (another account's items wait for it, #78).
      const acc = currentAccount();
      if (!(await db.sync_queue.where('key').equals(key).and((i) => i.kind === kind && itemForAccount(i, acc)).count())) {
        const t = `${kind}\u0000${key}`;
        this.refusedBy.delete(t);
        this.retryAt.delete(t);
        this.backoffs.delete(t);
        this.status.refused = this.firstRefused();
      }
    } catch {
      /* ignore */
    }
    await this.refreshCount();
  }

  /** Another account signed in: its items count (and may be delivered) now. */
  accountChanged() {
    // Refusals were the previous account's deliveries: found again for this one's – their waits too
    // (a refusal may have come from the other account's token while switching, #185 follow-up).
    for (const t of this.refusedBy.keys()) {
      this.retryAt.delete(t);
      this.backoffs.delete(t);
    }
    this.refusedBy.clear();
    this.status.refused = null;
    this.emit(); // the name of the previous account's project off the screen at once (#645)
    void this.refreshCount();
    this.wakes++;
    this.dirty = true;
    this.schedule(0);
  }

  /**
   * A target refused for `code` is tried again now (#192: a project made small enough again is sent
   * at once, not after the half hour). False = not refused for it.
   */
  retryRefusedAs(kind: QueueKind, key: string, code: string): boolean {
    const t = `${kind}\u0000${key}`;
    if (this.refusedBy.get(t)?.code !== code) return false;
    this.retryAt.delete(t);
    this.wakes++;
    this.dirty = true;
    this.schedule(0);
    return true;
  }

  /**
   * The server confirmed a write (#649): no daily limit any more, whatever was refused for it goes now – not after its
   * half hour, whether or not its project is still open.
   */
  limitOver() {
    this.confirmations++;
    const freed = [...this.refusedBy].filter(([, r]) => r.code === LIMIT).map(([t]) => t);
    if (!freed.length) return;
    for (const t of freed) {
      this.refusedBy.delete(t);
      this.retryAt.delete(t);
      this.backoffs.delete(t);
    }
    this.status.refused = this.firstRefused();
    this.errors.firebase = null;
    this.emit();
    this.wakes++;
    this.dirty = true;
    this.schedule(0);
  }

  /** Counts limitOver(): one that came just as a delivery was refused for the limit is not missed. */
  private confirmations = 0;

  /** The code a target is refused for, if any. */
  refusedAs(kind: QueueKind, key: string): string | undefined {
    return this.refusedBy.get(`${kind}\u0000${key}`)?.code;
  }

  /** The refusal to be told: Drive's first – the user can do something about it. */
  private firstRefused() {
    // (One whose service doesn't answer now says nothing new: its outage is said.)
    const known = [...this.refusedBy.values()];
    const now = known.filter((r) => connectivity.up(serviceOf(r.kind)));
    const all = now.length ? now : known;
    return all.find((r) => r.kind !== 'yjs') ?? all[0] ?? null;
  }

  /** When retryRefused last started a try (0 = never). */
  private refusedRetried = 0;

  /**
   * Back in the app (the window focused or shown again): targets refused for something the user may
   * have fixed elsewhere – a refusal with a `code` (room made on Drive, the file restored, permission
   * given, #185) – are tried again now, at most once per `minGapMs`; nothing else is forced (a damaged
   * file's refusal, a backoff after a failure keep their time). True = a try started.
   */
  retryRefused(minGapMs = 90_000): boolean {
    const due = [...this.refusedBy].filter(([t, r]) => r.code && connectivity.up(serviceOfTarget(t))).map(([t]) => t);
    if (!due.length) return false;
    if (Date.now() - this.refusedRetried < minGapMs) return false;
    this.refusedRetried = Date.now();
    for (const t of due) this.retryAt.delete(t);
    this.wakes++;
    this.dirty = true;
    this.schedule(0);
    return true;
  }

  /** Try to deliver now (also called when a target connects): also targets waiting after a failure (`only` = one service's). */
  flushSoon(only?: Service) {
    this.wakes++;
    this.dirty = true;
    void this.pass(only ?? true);
  }

  /** Says the status again: something it is told together with has changed (which project is being connected, #682). */
  tell() {
    this.emit();
  }

  /** Something may be queued by another window (#682): looked at; what failed here waits for its time. */
  look() {
    this.wakes++;
    this.dirty = true;
    this.schedule(0);
  }

  /**
   * Another window sent something, or the user came back here (#706): what this window still says is waiting may be gone.
   * The device's queue is read once, only while something is said – `sent`: of that target (`<kind>:<key>`); the server
   * is never asked and nothing is sent.
   */
  recount(sent?: string) {
    const s = this.status;
    if (this.recounting || !(s.pending || s.versions || s.refused || this.downBy.size)) return;
    if (sent !== undefined && !this.queued.has(sent.replace(':', '\u0000'))) return;
    this.recounting = window.setTimeout(() => {
      this.recounting = 0;
      this.recountedAt = Date.now();
      void this.refreshCount();
    }, Math.max(RECOUNT_MS, Math.min(RECOUNT_GAP_MS, this.recountedAt + RECOUNT_GAP_MS - Date.now())));
  }

  /** A scheduled pass in `ms` – the earliest one asked for wins. */
  private schedule(ms: number) {
    const at = Date.now() + ms;
    if (this.timer && this.timerAt <= at) return;
    clearTimeout(this.timer);
    this.timerAt = at;
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      void this.pass(false);
    }, ms);
  }

  /**
   * Delivers what is queued now – every target once, also one waiting after a failure – and waits for
   * every delivery running (and what was queued meanwhile for a target that was delivered).
   */
  async flush(): Promise<void> {
    const tried = new Map<string, Promise<Result>>();
    this.dirty = false;
    let started = await this.pass(true);
    for (let round = 0; round < 20 && started.size; round++) {
      for (const [t, p] of started) tried.set(t, p);
      await Promise.all(started.values());
      // Again: targets delivered (more may have been queued meanwhile); one that could not be handed
      // over only when something changed meanwhile; a failed one not (its backoff – one attempt per flush).
      const dirty = this.dirty;
      this.dirty = false;
      const skip = new Set<string>();
      for (const [t, p] of tried) {
        const r = await p;
        if (r === 'failed' || r === 'refused' || (r !== 'ok' && !dirty)) skip.add(t);
      }
      started = await this.pass(true, skip);
    }
  }

  /**
   * Starts a lane for every target with items that is not being delivered (at most LANES at once).
   * `force`: also targets waiting after a failure (one service's, or all); `skip`: targets not started. Returns the lanes started.
   */
  private pass(force: boolean | Service, skip: Set<string> = new Set()): Promise<Map<string, Promise<Result>>> {
    const p = this.passes.then(() => this.startLanes(force, skip));
    this.passes = p.catch(() => undefined);
    return p;
  }

  /** May `service` be tried now? */
  private open(service: Service): boolean {
    if (connectivity.up(service)) return true;
    // Down by another report, or no network at all: waits for the connection to come back.
    if (!this.probeAt[service] || !connectivity.browser) return false;
    const wait = this.probeAt[service] - Date.now();
    // Probe: tried as when online (a success reports the connection back).
    if (wait <= 0) return true;
    this.schedule(wait);
    return false;
  }

  private async startLanes(force: boolean | Service, skip: Set<string>): Promise<Map<string, Promise<Result>>> {
    const started = new Map<string, Promise<Result>>();
    const open = SERVICES.filter((s) => this.open(s));
    if (!open.length) return started;
    let items: QueueItem[];
    try {
      items = await db.sync_queue.orderBy('seq').toArray();
    } catch {
      this.schedule(5_000); // looked at again: a report of this queue is never left without anybody asking (#675)
      return started;
    }
    // Chronological groups per target and account (#63), in the order of their oldest item; a target's
    // groups go one after another in one lane.
    const lanes = new Map<string, Map<string, QueueItem[]>>();
    for (const it of items) {
      const t = `${it.kind}\u0000${it.key}`;
      if (!lanes.has(t)) lanes.set(t, new Map());
      const g = lanes.get(t)!;
      const u = it.uid ?? '';
      if (!g.has(u)) g.set(u, []);
      g.get(u)!.push(it);
    }
    for (const t of [...this.downBy]) if (!lanes.has(t)) this.notDown(t);
    for (const t of [...this.waitingBy.keys()]) if (!lanes.has(t)) this.waitingBy.delete(t);
    for (const t of [...this.refusedBy.keys()]) if (!lanes.has(t)) this.refusedBy.delete(t);
    this.status.refused = this.firstRefused();
    this.status.waiting = this.countWaiting();
    const now = Date.now();
    for (const [t, groups] of lanes) {
      const service = serviceOfTarget(t);
      if (skip.has(t) || !open.includes(service)) continue;
      // Being delivered: waited for (what was queued meanwhile goes with the next pass).
      const running = this.active.get(t);
      if (running) {
        started.set(t, running);
        continue;
      }
      const at = this.retryAt.get(t) ?? 0;
      if (force !== true && force !== service && at > now) {
        this.schedule(at - now);
        continue;
      }
      const queued = this.todo.get(t);
      if (queued) {
        queued.groups = [...groups.values()];
        started.set(t, queued.done);
        continue;
      }
      let settle!: (r: Result) => void;
      const done = new Promise<Result>((r) => (settle = r));
      this.todo.set(t, { groups: [...groups.values()], done, settle });
      started.set(t, done);
    }
    this.fill();
    return started;
  }

  /** `t` says nothing about the connection any more. */
  private notDown(t: string) {
    const service = serviceOfTarget(t);
    if (this.downBy.delete(t) && ![...this.downBy].some((x) => serviceOfTarget(x) === service)) connectivity.release(this, service);
  }

  /** Starts waiting targets while their service has a lane free (at most LANES at once, in their order). */
  private fill() {
    for (const [t, job] of this.todo) {
      const service = serviceOfTarget(t);
      if ([...this.active.keys()].filter((a) => serviceOfTarget(a) === service).length >= LANES) continue;
      const kind = t.slice(0, t.indexOf('\u0000')) as QueueKind;
      const max = this.handlers.get(kind)?.opts.lanes;
      if (max !== undefined && [...this.active.keys()].filter((a) => a.startsWith(`${kind}\u0000`)).length >= max) continue;
      this.todo.delete(t);
      const lane = this.lane(t, job.groups).catch(() => 'failed' as const);
      this.active.set(t, lane);
      void lane.then((r) => {
        job.settle(r);
        this.fill();
      });
    }
    this.status.flushing = this.active.size > 0 || this.todo.size > 0;
    this.emit();
  }

  /** One target's groups, one after another; then its retry is planned. */
  private async lane(t: string, groups: QueueItem[][]): Promise<Result> {
    const service = serviceOfTarget(t);
    const wakes = this.wakes;
    let failed = false;
    let refused = false;
    let notReady = false;
    let busy = false;
    let waiting = 0;
    let why: WaitWhy | null = null;
    const out: Out = {};
    let next = 0;
    try {
      for (const group of groups) {
        const { kind, key } = group[0];
        const h = this.handlers.get(kind);
        out.again = false;
        out.why = undefined;
        const r: Result = !h ? 'notReady' : h.opts.exclusive ? await this.exclusive(kind, key, group[0].uid, h.fn, out) : await this.deliver(h.fn, group, out);
        if (r === 'notReady') {
          notReady = true;
          const n = out.again ? 0 : group.filter((i) => i.kind !== 'drive-version' && itemForAccount(i, currentAccount())).length;
          waiting += n;
          if (n) why ??= out.why ?? 'project';
        }
        else if (r === 'busy') busy = true;
        else if (r === 'failed') failed = true;
        else if (r === 'refused') refused = failed = true;
      }
      // The server confirmed a write between the refusal and now: the limit it was refused for is over.
      const over = out.refusal?.code === LIMIT && out.confirmations !== this.confirmations;
      if (over) {
        out.refusal = undefined;
        refused = failed = false;
        notReady = true;
        this.wakes++;
      }
      // Its retry decided BEFORE the target stops counting as being delivered: a pass in between (a timer,
      // a new item) never finds it free with no retry time – a refused target would be tried again at once
      // (not after its 30 min) and a failed one without its backoff.
      if (waiting) this.waitingBy.set(t, { n: waiting, why: why ?? 'project' });
      else this.waitingBy.delete(t);
      if (out.refusal) {
        const [kind, key] = t.split('\u0000') as [QueueKind, string];
        this.refusedBy.set(t, { kind, key, short: out.refusal.short, detail: out.refusal.message, code: out.refusal.code });
      } else if (!failed && !busy && !notReady) this.refusedBy.delete(t); // delivered (another window delivering = still refused)
      else if (waiting && this.refusedBy.get(t)?.kind === 'yjs') this.refusedBy.delete(t); // its project was closed: that is what it waits for now
      this.status.refused = this.firstRefused();
      this.status.waiting = this.countWaiting();
      if (failed) {
        const b = refused ? (out.refusal?.retryMs ?? REFUSED_RETRY_MS) : Math.min(60_000, (this.backoffs.get(t) ?? 0) ? this.backoffs.get(t)! * 2 : 2_000);
        this.backoffs.set(t, b);
        this.retryAt.set(t, Date.now() + b);
        // Reported down by this delivery (network error): probed again after the backoff. Down by
        // another report only: waits for the connection, as before.
        if (!connectivity.up(service) && out.net) this.probeAt[service] = Date.now() + b;
        next = b;
      } else {
        this.backoffs.delete(t);
        this.retryAt.delete(t);
        if (busy) next = this.busyMs();
        // Not handed over (another account's items, nobody signed in, the project opening): tried again later –
        // an account change, the connection, a new item or flushSoon wakes it sooner; never at once (#168: no
        // busy loop when nothing of this account is pending). A wake-up while it was being delivered found it
        // busy (its pass started nothing): tried again now, not after the 5 s (#172).
        else if (notReady) next = this.wakes !== wakes ? 0 : 5_000;
        // Delivered: what was queued for it meanwhile goes now.
        else next = 0;
      }
    } finally {
      this.active.delete(t);
    }
    // Not handed over, or failed for another reason than the connection (another window delivering it = not known).
    if (!busy && !out.net) this.notDown(t);
    this.status.flushing = this.active.size > 0 || this.todo.size > 0;
    this.schedule(next);
    await this.refreshCount();
    if (connectivity.up(service)) this.probeAt[service] = 0;
    return refused ? 'refused' : failed ? 'failed' : notReady ? 'notReady' : busy ? 'busy' : 'ok';
  }

  /**
   * Delivers a target's items of one account under the target's lock, with the items queued NOW
   * (another window may have sent some).
   */
  private async exclusive(kind: QueueKind, key: string, uid: string | undefined, fn: QueueHandler, out: Out): Promise<Result> {
    const go = async (): Promise<Result> => {
      const items = await this.pendingFor(kind, key, uid);
      return items.length ? this.deliver(fn, items, out) : 'ok';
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

  private async deliver(fn: QueueHandler, items: QueueItem[], out: Out = {}): Promise<Result> {
    // Its answer decides; not handed over = none (as told before).
    const net = out.net;
    out.net = false;
    const service = serviceOf(items[0].kind);
    try {
      await fn(items, (seqs) => db.sync_queue.bulkDelete(seqs));
      await db.sync_queue.bulkDelete(items.map((i) => i.seq!));
      this.errors[service] = null;
      connectivity.report(true, this, service);
      queueMicrotask(() => this.onSent?.(items[0].kind, items[0].key)); // (its error is not the delivery's)
      return 'ok';
    } catch (e) {
      if (e instanceof NotReady) {
        out.net = net;
        out.why = e.why;
        out.again = e.again; // (goes at once: not said to wait for its project)
        if (e.again) {
          this.wakes++;
          this.dirty = true;
        }
        return 'notReady';
      }
      if (e instanceof Refused) {
        // The target answered (e.g. Drive with a damaged file): the connection is fine – nothing is removed.
        this.errors[service] = e.message;
        out.refusal = e;
        connectivity.report(true, this, service);
        await this.countAttempt(items, e.message);
        return 'refused';
      }
      const code = String((e as { code?: unknown } | null)?.code ?? '');
      if (REFUSED[code]) {
        // The server answered: the connection is fine, the write is not – nothing is removed.
        this.errors[service] = REFUSED[code];
        // The reason stays said while it waits (#649).
        out.refusal = new Refused(REFUSED[code], REFUSED_RETRY_MS, REFUSED_SHORT[code], code === LIMIT ? code : '');
        out.confirmations = this.confirmations;
        connectivity.report(true, this, service);
        await this.countAttempt(items, e instanceof Error ? e.message : String(e));
        return 'refused';
      }
      const msg = e instanceof Error ? e.message : String(e);
      this.errors[service] = firestoreErrText(e) ?? msg; // shown in the status bar's tooltip: never the SDK's English (#588)
      if (isNetworkError(e)) {
        out.net = true;
        this.downBy.add(`${items[0].kind}\u0000${items[0].key}`);
        connectivity.report(false, this, service);
      }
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
      const all = await db.sync_queue.toArray();
      this.forget(new Set(all.map((i) => `${i.kind}\u0000${i.key}`)));
      const mine = all.filter((i) => itemForAccount(i, acc));
      this.status.versions = mine.filter((i) => i.kind === 'drive-version').length;
      this.status.pending = mine.length - this.status.versions;
      const firebase = mine.filter((i) => serviceOf(i.kind) === 'firebase').length;
      this.status.pendingOf = { firebase, drive: this.status.pending - firebase };
      // Nothing is left to send there: its failure is over.
      if (!firebase) this.errors.firebase = null;
      if (mine.length === firebase) this.errors.drive = null;
    } catch {
      this.status.pending = 0;
      this.status.pendingOf = { drive: 0, firebase: 0 };
      this.status.versions = 0;
    }
    this.status.waiting = Math.min(this.status.waiting, this.status.pending);
    await this.nameWaiting();
    this.emit();
  }

  /** Targets with nothing queued any more (another window sent it, #706): what was known about them is over. */
  private forget(queued: Set<string>) {
    this.queued = queued;
    const gone = (t: string) => !queued.has(t) && !this.active.has(t);
    for (const m of [this.waitingBy, this.refusedBy, this.retryAt, this.backoffs]) for (const t of [...m.keys()]) if (gone(t)) m.delete(t);
    for (const t of [...this.downBy]) if (gone(t)) this.notDown(t);
    this.status.refused = this.firstRefused();
    this.status.waiting = this.countWaiting();
  }

  private countWaiting(): number {
    return [...this.waitingBy.values()].reduce((a, b) => a + b.n, 0);
  }

  /** The names are read from the signed-in account's own rows only. */
  private async nameWaiting() {
    const turn = ++this.namesTurn;
    const uid = currentAccount();
    const list = await Promise.all(
      [...this.waitingBy.keys()].map(async (t) => {
        const [kind, key] = t.split('\u0000') as [QueueKind, string];
        const row = kind === 'yjs' && uid ? await getDoc(shareKey(uid, key)) : undefined;
        const title = (row?.info as { info?: { title?: unknown } } | undefined)?.info?.title;
        return { kind, key, title: typeof title === 'string' ? title : null };
      }),
    );
    if (turn === this.namesTurn) this.waitingNames = { uid, list }; // a later reading knows better
  }

  private emit() {
    // The one of a service that doesn't answer first: that is what the status speaks of.
    this.status.lastError = [...this.status.down, ...SERVICES].map((s) => this.errors[s]).find(Boolean) ?? null;
    const names = this.waitingNames.uid === currentAccount() ? this.waitingNames.list : [];
    this.status.waitingFor = [...this.waitingBy].map(([t, by]) => {
      const [kind, key] = t.split('\u0000') as [QueueKind, string];
      return { kind, key, title: names.find((w) => w.kind === kind && w.key === key)?.title ?? null, ...by };
    });
    for (const fn of this.listeners) fn({ ...this.status });
  }
}

export const syncQueue = new SyncQueue({ locks: lockApiFrom(globalThis) });
