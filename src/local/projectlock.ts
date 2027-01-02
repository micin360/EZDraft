/**
 * Project lock between the windows / tabs of this device (D-070, D-071, issue #48).
 *
 * A Google Drive project is edited by ONE window at a time; another window with the same project is
 * read-only (it writes nothing at all) and can take editing over. Two Web Locks per project key
 * (`drive:<fileId>`):
 *  - `aidraft:edit:<key>` – long: held by the window that edits the project (a never-settled promise),
 *    released when it opens something else, hands editing over or closes (the browser releases the
 *    locks of a closed / crashed tab);
 *  - `aidraft:io:<key>`   – short, exclusive: around the delivery of a snapshot and the writing part of
 *    opening, so a window delivering a leftover snapshot and a window opening the project never interleave.
 * Taking over is negotiated over a BroadcastChannel: ask → the holder saves what is typed, turns
 * read-only and releases → the asking window takes the lock and loads the project again. A holder
 * that doesn't answer is overruled only when the user confirms it (`forceTakeOver`, issue #53, D-071):
 * the lock is stolen and a new lock generation is written to the device (`setGenStore`) – every write of
 * the old holder checks it in its own transaction, so a window that wakes up later never overwrites the
 * new holder's work; it learns that it lost the lock (`setLost`).
 *
 * Without Web Locks (old web views, no secure context) or BroadcastChannel nothing changes:
 * `supported` is false and the store behaves as before (every window edits).
 *
 * A local file whose project is shared (#581, D-203) has the same edit lock under its `localLockKey`: two live
 * windows would bring each other's text into the shared document twice, by the file and live.
 * Any other local file (issue #52) has no edit lock – every window edits and merges (D-070) – only the short
 * `aidraft:io:local:<path>` around reading the base, merging and writing (`localLockKey`), and a
 * `moved` message when a window renames the project (the others follow it to the new path).
 */

/** One lock as `navigator.locks.query()` tells it. */
export interface LockSeen {
  name?: string;
  /** The window holding it / waiting for it. */
  clientId?: string;
  mode?: string;
}

/** The part of `navigator.locks` used here (replaceable in tests). */
export interface LockApi {
  request(name: string, options: { ifAvailable?: boolean; signal?: AbortSignal; steal?: boolean; mode?: 'exclusive' | 'shared' }, cb: (lock: unknown) => unknown): Promise<unknown>;
  query(): Promise<{ held?: LockSeen[]; pending?: LockSeen[] }>;
}

/** Messages between the windows (BroadcastChannel; replaceable in tests). */
export interface LockBus {
  post(m: unknown): void;
  listen(fn: (m: unknown) => void): void;
}

/** `navigator.locks` of a window when usable (secure context), otherwise null. */
export function lockApiFrom(w: unknown): LockApi | null {
  try {
    const win = w as { isSecureContext?: boolean; navigator?: { locks?: LockApi } };
    const l = win?.navigator?.locks;
    return win?.isSecureContext && l && typeof l.request === 'function' && typeof l.query === 'function' ? l : null;
  } catch {
    return null;
  }
}

/** A BroadcastChannel as a lock bus, or null when there is none. */
export function lockBusFrom(name = 'aidraft-project-lock'): LockBus | null {
  try {
    if (typeof BroadcastChannel === 'undefined') return null;
    const ch = new BroadcastChannel(name);
    (ch as { unref?: () => void }).unref?.(); // (in Node, the tests: never keeps the process running)
    return {
      post: (m) => ch.postMessage(m),
      listen: (fn) => {
        ch.onmessage = (ev) => fn(ev.data);
      },
    };
  } catch {
    return null;
  }
}

export const lockName = {
  edit: (key: string) => `aidraft:edit:${key}`,
  io: (key: string) => `aidraft:io:${key}`,
  /** Outbox delivery of one target (src/local/syncqueue.ts, issue #49) – only ever taken `ifAvailable`. */
  outbox: (kind: string, key: string) => `aidraft:outbox:${kind}:${key}`,
  /** The shared project one window has connected with the right to edit (src/cloud/session.ts, #672) – told by the name alone. */
  live: (uid: string, pid: string, win: string) => `aidraft:live:${uid}:${pid}:${win}`,
  /** One window's document of a shared project, by its client – held while the window has it open (src/cloud/session.ts, #809). */
  client: (uid: string, pid: string, client: string | number) => `aidraft:client:${uid}:${pid}:${client}`,
  /** Taking over what the project's closed windows left (src/cloud/tails.ts, #788): one window after another. */
  tails: (uid: string, pid: string) => `aidraft:tails:${uid}:${pid}`,
  /** Crash-recovery backup of one window (src/local/backup.ts, issue #50) – held for the window's whole life. */
  backup: (id: string) => `aidraft:backup:${id}`,
};

/**
 * Lock key of a local project file: separators, Unicode form and letter case unified, so two windows
 * naming one file differently share the lock. Only for locks – the device's `base:local:*` rows keep
 * their raw keys (D-070, no migration). Two different files sharing a key only make their writes wait.
 */
export function localLockKey(dir: string, file: string): string {
  let p = `${dir}/${file}`.normalize('NFC').replace(/\\/g, '/');
  if (p.startsWith('//?/UNC/')) p = '//' + p.slice(8);
  else if (p.startsWith('//?/')) p = p.slice(4);
  const unc = p.startsWith('//');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && out.length && out[out.length - 1] !== '..') out.pop();
    else out.push(seg);
  }
  return `local:${unc ? '//' : p.startsWith('/') ? '/' : ''}${out.join('/')}`.toLowerCase();
}

/** How often and how many times it is checked who holds a lock whose answer is late (#706). */
const LATE_MS = 250;
const LATE_CHECKS = 40;

/** Waiting for the short lock took too long (another window holds it and doesn't finish). */
export class IoBusy extends Error {
  constructor() {
    super('soubor právě ukládá jiné okno, které neodpovídá – zkusím to znovu');
  }
}

/** Where a renamed local project is now (sent to the other windows, issue #52). */
export interface MovedTo {
  dir: string;
  file: string;
  name: string;
  /** The exact old path (the key may also match a different file whose name differs only in letter case). */
  from: string;
}

export type TakeOverResult = { ok: true } | { ok: false; why: string };
/** The holder is asked to hand editing over: save what is typed (ok) or say why not. */
export type HandOver = (key: string) => Promise<TakeOverResult>;

export const NO_ANSWER = 'Druhé okno neodpovídá – zavřete ho a zkuste to znovu.';
/** The project was handed over (or free) but another window took it first (never forced, #53). */
export const TAKEN = 'Úpravy mezitím převzalo jiné okno – zkuste to znovu.';
/** Forcing a take-over failed: the new lock generation could not be stored (nothing taken). */
export const NO_GEN = 'Úpravy se nepodařilo převzít – úložiště prohlížeče je nedostupné.';

/** Where the lock generation of a project is kept (the device's storage; replaceable in tests). */
export interface LockGenStore {
  read(key: string): Promise<string | null>;
  write(key: string, gen: string): Promise<void>;
}
const NOT_FINISHED = 'Druhé okno nedokončilo ukládání – zkuste to znovu.';
const BUSY = 'Úpravy právě přebírá jiné okno.';

/**
 * The lock protocol of this app (#53): 2 = knows forced take-overs (checks the lock generation). Windows
 * of an older app send no version – they would not notice that their lock was stolen.
 */
const PROTO = 2;

type Msg =
  | { t: 'ask'; key: string; req: string }
  | { t: 'who'; key: string; req: string }
  | { t: 'here'; key: string; req: string; v: number }
  | { t: 'ack'; key: string; req: string }
  | { t: 'ready'; key: string; req: string }
  | { t: 'refuse'; key: string; req: string; why: string }
  /** `s`: the window is turning sharing of the local project on (D-203) – its file may not say so yet. */
  | { t: 'taken'; key: string; req: string; v?: number; s?: boolean }
  | { t: 'moved'; key: string; req: string; to: MovedTo }
  | { t: 'dropped'; key: string; req: string }
  /** Something the windows share has changed (#706): `key` = what the outbox sent (`<kind>:<its key>`), or 'backup'. */
  | { t: 'news'; key: string; req: string };

const isMsg = (m: unknown): m is Msg => {
  const o = m as Partial<Msg> | null;
  if (!o || typeof o !== 'object' || typeof o.key !== 'string' || typeof o.req !== 'string') return false;
  if (o.t === 'moved') {
    const to = (o as { to?: Partial<MovedTo> }).to;
    return !!to && typeof to === 'object' && typeof to.dir === 'string' && typeof to.file === 'string' && typeof to.name === 'string' && typeof to.from === 'string';
  }
  return ['ask', 'ack', 'ready', 'refuse', 'taken', 'dropped', 'who', 'here', 'news'].includes(o.t as string);
};

export interface LockTimes {
  /** How long the holder has to confirm the request (ms). */
  ackMs?: number;
  /** How long the holder has to save and release after confirming (ms). */
  readyMs?: number;
  /** How long the asking window waits for the released lock (ms). */
  acquireMs?: number;
  /** After the lock fell free: how long before it counts as free (a window taking over takes it meanwhile). */
  settleMs?: number;
  /** How often it is checked who holds a lock whose answer is late (#706). */
  lateMs?: number;
}

export class ProjectLocks {
  /** Edit locks held by this window: key -> release. */
  private held = new Map<string, () => void>();
  /** Waiting to learn that nobody edits a project any more: key -> abort. */
  private watchers = new Map<string, AbortController>();
  /** Answers awaited by this window's requests to take over. */
  private waiting = new Map<string, (m: Msg) => void>();
  /** Keys this window is handing over right now (a second request is refused meanwhile). */
  private handing = new Set<string>();
  private handOver: HandOver | null = null;
  private handedOver: ((key: string) => Promise<void> | void) | null = null;
  private taken: ((key: string, shared: boolean) => void) | null = null;
  private onMoved: ((key: string, to: MovedTo) => void) | null = null;
  private onDropped: ((key: string) => void) | null = null;
  private onLost: ((key: string) => void) | null = null;
  private onNews: ((what: string) => void) | null = null;
  private genStore: LockGenStore | null = null;
  /**
   * The lock generation seen when this window last took a project's lock (kept after releasing it): a
   * forced take-over writes a new one – a write of this window checks it (`genOf`). Undefined = never
   * learned (no lock taken here, or the storage could not be read).
   */
  private gens = new Map<string, string | null>();
  /** The protocol of the window last known to edit a project (#53; 0 = an older app's). */
  private holderProto = new Map<string, number>();
  /** Edit locks being requested by this window (a second request of the same key joins it). */
  private acquiring = new Map<string, Promise<boolean>>();
  /** Somebody in this window is asking for the lock right now: whether it is kept is theirs to decide (#819). */
  isAcquiring(key: string): boolean {
    return this.acquiring.has(key);
  }
  private seq = 0;
  private readonly id = Math.random().toString(36).slice(2, 10);
  /** This window among the holders `query()` tells ('' = the browser doesn't say). */
  private client: Promise<string> | null = null;

  constructor(
    private api: LockApi | null,
    private bus: LockBus | null,
    private times: LockTimes = {},
  ) {
    if (api && bus) {
      bus.listen((m) => void this.onMessage(m));
      // The windows editing now say which protocol they know (an older app's say nothing, #53).
      bus.post({ t: 'who', key: '', req: this.id } satisfies Msg);
    }
  }

  /** Locks between windows work here (otherwise every window edits, as before). */
  get supported(): boolean {
    return !!this.api && !!this.bus;
  }

  /**
   * What the holder does when asked to hand over, after it released the lock (awaited before the
   * other window is told), and what a window does when another one took a project's lock.
   */
  setHandOver(fn: HandOver, after: (key: string) => Promise<void> | void, taken?: (key: string, shared: boolean) => void) {
    this.handOver = fn;
    this.handedOver = after;
    this.taken = taken ?? null;
  }

  /** What a window does when another one renamed a local project (`key` = its old `localLockKey`). */
  setMoved(fn: (key: string, to: MovedTo) => void) {
    this.onMoved = fn;
  }

  /** What a window does when another one discarded a project's unsent changes (#78). */
  setDropped(fn: (key: string) => void) {
    this.onDropped = fn;
  }

  /** What a window does when another one sent something from the outbox or changed the backups (#706). */
  setNews(fn: (what: string) => void) {
    this.onNews = fn;
  }

  /** Tells the other windows so. */
  news(what: string) {
    if (this.supported) this.bus!.post({ t: 'news', key: what, req: this.id } satisfies Msg);
  }

  /** Where lock generations are kept, and what this window does when another one forced its lock away (#53). */
  setGenStore(g: LockGenStore, lost: (key: string) => void) {
    this.genStore = g;
    this.onLost = lost;
  }

  /** The lock generation this window saw when it last took `key` (#53; undefined = never learned). */
  genOf(key: string): string | null | undefined {
    return this.gens.get(key);
  }

  /** Tells the other windows that the unsent changes of `key` were discarded here (#78). */
  dropped(key: string) {
    if (this.supported) this.bus!.post({ t: 'dropped', key, req: this.id } satisfies Msg);
  }

  /** Tells the other windows that the local project `key` was renamed to `to`. */
  moved(key: string, to: MovedTo) {
    if (this.supported) this.bus!.post({ t: 'moved', key, req: this.id, to } satisfies Msg);
  }

  holds(key: string): boolean {
    return this.held.has(key);
  }

  /**
   * Takes the edit lock. `waitMs` 0 = only if free right now; otherwise a lock another window holds is waited
   * for that long. True = held by this window. The time alone never means "no" (#706): on a busy device the browser's
   * answer comes later. `sharing`: told to the others (`taken`, D-203).
   */
  acquire(key: string, waitMs = 0, sharing = false): Promise<boolean> {
    const api = this.api;
    if (!api || !this.bus) return Promise.resolve(true);
    if (this.held.has(key)) return Promise.resolve(true);
    const running = this.acquiring.get(key);
    if (running) return running;
    this.stopWatch(key);
    const p = this.request(api, key, waitMs).then((ok) => {
      this.acquiring.delete(key);
      // The others learn that somebody edits it now (an offer to continue no longer holds).
      if (ok) this.bus?.post({ t: 'taken', key, req: this.id, v: PROTO, ...(sharing ? { s: true } : {}) } satisfies Msg);
      return ok;
    });
    this.acquiring.set(key, p);
    return p;
  }

  private request(api: LockApi, key: string, waitMs: number): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let timer = 0;
      let mine: (() => void) | null = null;
      /** The browser answered / given up: a lock that comes after all is let go. */
      let over = false;
      const ctrl = waitMs ? new AbortController() : null;
      let checks = 0;
      const check = async () => {
        const by = await this.holder(key);
        if (over) return;
        // Forced here meanwhile (#53): this request is not needed any more, and would wait behind that lock.
        if (this.held.has(key)) {
          over = true;
          ctrl!.abort();
          return resolve(true);
        }
        // This window's own (the answer is on its way, or just let go), or nobody's: it comes.
        if (by === 'here' || (by === 'nobody' && ++checks < LATE_CHECKS)) {
          timer = window.setTimeout(check, this.times.lateMs ?? LATE_MS);
          return;
        }
        over = true;
        ctrl!.abort();
        resolve(false);
      };
      if (ctrl) timer = window.setTimeout(check, waitMs);
      api
        .request(lockName.edit(key), ctrl ? { signal: ctrl.signal } : { ifAvailable: true }, (lock) => {
          if (over) return undefined;
          over = true;
          clearTimeout(timer);
          if (!lock || this.held.has(key)) {
            resolve(this.held.has(key));
            return undefined;
          }
          // Held until released (never settles otherwise); the lock generation learned first (#53).
          return new Promise<void>((release) => {
            mine = release;
            this.held.set(key, release);
            void this.learnGen(key).then(() => resolve(this.held.get(key) === release));
          });
        })
        .catch(() => {
          over = true;
          clearTimeout(timer);
          // Held, then the request ended by itself: another window forced it away (#53).
          if (mine) this.stolen(key, mine);
          resolve(this.held.has(key));
        });
    });
  }

  /**
   * Who edits the project by the browser's list of locks. A window that only learns whether it is free (`watchFree`,
   * shared) doesn't edit it. 'unknown' = the question failed or nothing was answered; that waiting is counted in
   * timers, not measured: a page that stood still gets the answer it finds after waking up.
   */
  private async holder(key: string): Promise<'nobody' | 'here' | 'other' | 'unknown'> {
    let timer = 0;
    const silent = new Promise<'unknown'>((resolve) => {
      let n = 0;
      const tick = () => (++n > LATE_CHECKS ? resolve('unknown') : (timer = window.setTimeout(tick, this.times.lateMs ?? LATE_MS)));
      tick();
    });
    const asked = async () => {
      const l = (await this.api!.query()).held?.find((x) => x.name === lockName.edit(key) && x.mode !== 'shared');
      if (!l) return 'nobody';
      return l.clientId && l.clientId === (await this.me()) ? 'here' : 'other';
    };
    try {
      return await Promise.race([asked(), silent]);
    } catch {
      return 'unknown';
    } finally {
      clearTimeout(timer);
    }
  }

  /** Learned once, from a lock only this window can hold. */
  private me(): Promise<string> {
    const name = `aidraft:me:${this.id}:${Math.random().toString(36).slice(2, 10)}`;
    return (this.client ??= (async () => {
      let id = '';
      await this.api!.request(name, {}, async () => {
        id = (await this.api!.query()).held?.find((x) => x.name === name)?.clientId ?? '';
      });
      return id;
    })().catch(() => {
      this.client = null;
      return '';
    }));
  }

  /** The lock generation now in the device's storage, remembered as this window's (#53). */
  private async learnGen(key: string) {
    if (!this.genStore) return;
    try {
      this.gens.set(key, await this.genStore.read(key));
    } catch {
      this.gens.delete(key); // unknown: as before (no check)
    }
  }

  /** The request of a held lock ended by itself (stolen by another window, #53). */
  private stolen(key: string, release: () => void) {
    if (this.held.get(key) !== release) return;
    this.held.delete(key);
    this.onLost?.(key);
  }

  release(key: string) {
    const r = this.held.get(key);
    if (!r) return;
    this.held.delete(key);
    r();
  }

  /** Another window holds the edit lock of the project. */
  async heldElsewhere(key: string): Promise<boolean> {
    // Unknown: the safe answer (nothing is delivered or written).
    return (await this.askElsewhere(key)) !== false;
  }

  /** The same, null = it could not be learned (for a message that says so, #749). */
  async askElsewhere(key: string): Promise<boolean | null> {
    if (!this.api || this.held.has(key)) return false;
    const by = await this.holder(key);
    // This window's own is only on its way in or out.
    return by === 'unknown' ? null : by === 'other';
  }

  /**
   * The project keys (`drive:<id>`) another window edits now – one query, for the Hub's badges (#55).
   * Empty without locks or when the query fails (a badge is only a hint; opening checks again).
   */
  async editedElsewhere(): Promise<Set<string>> {
    const out = new Set<string>();
    if (!this.api || !this.bus) return out;
    const prefix = lockName.edit('');
    try {
      const q = await this.api.query();
      for (const l of q.held ?? []) {
        const key = l.mode !== 'shared' && l.name?.startsWith(prefix) ? l.name.slice(prefix.length) : '';
        if (key && !this.held.has(key)) out.add(key);
      }
    } catch {
      /* unknown: no badges */
    }
    return out;
  }

  /**
   * Runs `fn` under the project's short exclusive lock (waits for it). `waitMs` > 0: waits at most that
   * long, then IoBusy (`fn` not run); `left` ends the waiting the same way. Not reentrant: `fn` must never take the same lock or wait for the user.
   */
  async withIo<T>(key: string, fn: () => Promise<T>, waitMs = 0, left?: AbortSignal): Promise<T> {
    if (!this.api || !this.bus) return fn();
    if (left?.aborted) throw new IoBusy();
    const ctrl = waitMs || left ? new AbortController() : null;
    const end = () => ctrl?.abort();
    left?.addEventListener('abort', end);
    const timer = waitMs ? window.setTimeout(end, waitMs) : 0;
    try {
      return (await this.api.request(lockName.io(key), ctrl ? { signal: ctrl.signal } : {}, () => {
        clearTimeout(timer);
        left?.removeEventListener('abort', end); // running: never taken for not run
        return fn();
      })) as T;
    } catch (e) {
      throw ctrl?.signal.aborted && (e as { name?: string })?.name === 'AbortError' ? new IoBusy() : e;
    } finally {
      left?.removeEventListener('abort', end);
      clearTimeout(timer);
    }
  }

  /** Runs `fn` under the short lock only when it is free now; false = busy (not run). */
  async tryIo(key: string, fn: () => Promise<void>): Promise<boolean> {
    if (!this.api || !this.bus) {
      await fn();
      return true;
    }
    return (await this.api.request(lockName.io(key), { ifAvailable: true }, async (lock) => {
      if (!lock) return false;
      await fn();
      return true;
    })) as boolean;
  }

  /**
   * Calls `onFree` once when nobody edits the project any more (the holder closed or opened another
   * project). Learning it holds the lock for a moment (shared: not as an editor, #706) and releases it right away –
   * it is never kept.
   * A lock released while editing is handed over is taken by the new holder a moment later: it counts
   * as free only when nobody took it within `settleMs` (otherwise watched again).
   */
  watchFree(key: string, onFree: () => void) {
    const api = this.api;
    if (!api || !this.bus || this.watchers.has(key) || this.held.has(key)) return;
    const ctrl = new AbortController();
    this.watchers.set(key, ctrl);
    api
      .request(lockName.edit(key), { signal: ctrl.signal, mode: 'shared' }, () => {
        if (this.watchers.get(key) !== ctrl) return undefined; // stopped meanwhile
        window.setTimeout(async () => {
          if (this.watchers.get(key) !== ctrl) return;
          const taken = await this.heldElsewhere(key);
          if (this.watchers.get(key) !== ctrl) return;
          this.watchers.delete(key);
          if (taken) this.watchFree(key, onFree);
          else onFree();
        }, this.times.settleMs ?? 600);
        return undefined; // released right away
      })
      .catch(() => {
        if (this.watchers.get(key) === ctrl) this.watchers.delete(key);
      });
  }

  stopWatch(key: string) {
    const c = this.watchers.get(key);
    if (!c) return;
    this.watchers.delete(key);
    c.abort();
  }

  /**
   * Takes editing over: the holder (if any) is asked to save and release first; then the lock is
   * taken. Nothing is forced – no answer = not taken.
   */
  async takeOver(key: string): Promise<TakeOverResult> {
    if (!this.api || !this.bus || this.held.has(key)) return { ok: true };
    this.stopWatch(key);
    if (await this.heldElsewhere(key)) {
      const r = await this.ask(key);
      if (!r.ok) return r;
    }
    if (await this.acquire(key, this.times.acquireMs ?? 5000)) return { ok: true };
    // Handed over (or free), but taken by a third window meanwhile: not "no answer" (never forced, #53). Nobody edits it
    // and it still didn't come: a window only learning that it is free has it and doesn't run – that is no answer.
    return { ok: false, why: (await this.holder(key)) === 'nobody' ? NO_ANSWER : TAKEN };
  }

  /**
   * The window editing `key` is known to notice a forced take-over (#53: it said so when it took the lock,
   * or when this window started). False = an older app's, or not known: its later saves are only merged.
   */
  holderAware(key: string): boolean {
    return (this.holderProto.get(key) ?? 0) >= PROTO;
  }

  /** Forcing a take-over works here (#53): locks between windows and a place for the lock generation. */
  get canForce(): boolean {
    return this.supported && !!this.genStore;
  }

  /**
   * Forces editing over from a window that doesn't answer (#53 – only after the user confirmed it). Asked
   * once more first (it may have woken up meanwhile, or another window holds it now): an answer = the usual
   * take-over. Still no answer: a new lock generation is stored first – from then on every write of the old
   * holder is refused (checked in its own transaction) – then the lock is stolen; the old holder learns it
   * lost the lock. The generation not stored = nothing done at all.
   */
  async forceTakeOver(key: string): Promise<TakeOverResult> {
    const api = this.api;
    const g = this.genStore;
    if (!api || !this.bus || this.held.has(key)) return { ok: true };
    if (!g) return { ok: false, why: NO_ANSWER };
    const again = await this.takeOver(key);
    if (again.ok || again.why !== NO_ANSWER) return again;
    if (this.held.has(key)) return { ok: true };
    const gen = `${this.id}:${Date.now().toString(36)}:${Math.random().toString(36).slice(2, 8)}`;
    try {
      await g.write(key, gen);
    } catch {
      return { ok: false, why: NO_GEN };
    }
    const ok = await new Promise<boolean>((resolve) => {
      let mine: (() => void) | null = null;
      api
        .request(lockName.edit(key), { steal: true }, () => {
          return new Promise<void>((release) => {
            mine = release;
            this.held.set(key, release);
            this.gens.set(key, gen);
            resolve(true);
          });
        })
        .catch(() => {
          if (mine) this.stolen(key, mine);
          resolve(false);
        });
    });
    if (ok) this.bus.post({ t: 'taken', key, req: this.id, v: PROTO } satisfies Msg);
    return ok ? { ok: true } : { ok: false, why: TAKEN };
  }

  private ask(key: string): Promise<TakeOverResult> {
    const req = `${this.id}:${++this.seq}`;
    return new Promise((resolve) => {
      let timer = 0;
      const done = (r: TakeOverResult) => {
        clearTimeout(timer);
        this.waiting.delete(req);
        resolve(r);
      };
      timer = window.setTimeout(() => done({ ok: false, why: NO_ANSWER }), this.times.ackMs ?? 5000);
      this.waiting.set(req, (m) => {
        if (m.t === 'ack') {
          clearTimeout(timer);
          timer = window.setTimeout(() => done({ ok: false, why: NOT_FINISHED }), this.times.readyMs ?? 30_000);
        } else if (m.t === 'ready') done({ ok: true });
        else if (m.t === 'refuse') done({ ok: false, why: typeof m.why === 'string' && m.why ? m.why : NOT_FINISHED });
      });
      this.bus!.post({ t: 'ask', key, req } satisfies Msg);
    });
  }

  private async onMessage(m: unknown) {
    if (!isMsg(m)) return;
    if (m.t === 'moved') {
      this.onMoved?.(m.key, m.to);
      return;
    }
    if (m.t === 'dropped') {
      if (m.req !== this.id) this.onDropped?.(m.key);
      return;
    }
    if (m.t === 'news') {
      this.onNews?.(m.key);
      return;
    }
    if (m.t === 'taken') {
      this.holderProto.set(m.key, typeof m.v === 'number' ? m.v : 0);
      if (!this.held.has(m.key)) this.taken?.(m.key, m.s === true);
      return;
    }
    if (m.t === 'who') {
      for (const key of this.held.keys()) this.bus!.post({ t: 'here', key, req: this.id, v: PROTO } satisfies Msg);
      return;
    }
    if (m.t === 'here') {
      if (!this.held.has(m.key)) this.holderProto.set(m.key, typeof m.v === 'number' ? m.v : 0);
      return;
    }
    if (m.t !== 'ask') {
      this.waiting.get(m.req)?.(m);
      return;
    }
    // Only the window that edits the project answers.
    if (!this.held.has(m.key)) return;
    const reply = (x: Msg) => this.bus!.post(x);
    if (this.handing.has(m.key)) return reply({ t: 'refuse', key: m.key, req: m.req, why: BUSY });
    reply({ t: 'ack', key: m.key, req: m.req });
    this.handing.add(m.key);
    let r: TakeOverResult;
    try {
      r = this.handOver ? await this.handOver(m.key) : { ok: true };
    } catch (e) {
      r = { ok: false, why: e instanceof Error ? e.message : String(e) };
    }
    this.handing.delete(m.key);
    if (!r.ok) return reply({ t: 'refuse', key: m.key, req: m.req, why: r.why });
    this.release(m.key);
    try {
      await this.handedOver?.(m.key);
    } catch {
      /* read-only already; the other window may start */
    }
    reply({ t: 'ready', key: m.key, req: m.req });
  }
}
