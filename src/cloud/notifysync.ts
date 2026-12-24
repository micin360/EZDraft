/**
 * What of the notifications was read and how projects are muted (#357, D-182 Q3): kept on the device
 * (localStorage) and, signed in, on the account's own document `notifyState/{uid}` = `{ p: { key: { r, m, t } } }`
 * (only the marks per project, never the notifications themselves – those are derived from the project).
 *
 * Little load (Firestore Spark, D-083, D-105): the document is read once after the account is known and again
 * at most every 15 minutes while the window is shown (never in a hidden window); a change is uploaded at the
 * earliest 60 s after it, at most once per 60 s, and when the window is hidden or closed – and only when the
 * synchronised part really changed. An upload reads the document from the server first and merges (another
 * device's marks are never overwritten): 1 read + 1 write. Without an account, offline, or before the owner
 * publishes the rules (permission-denied – then off for the rest of the run, nothing is said to the user) the
 * state is the device's only; it is merged when it can be. The device's marks belong to one account
 * (ACCOUNT_KEY): another account signing in on the same device starts from its own marks, never the previous one's.
 */
import { cleanState, mergeProj, mergeStates, sameSync, syncable, syncPart, type NotifyState, type ProjState } from '../notify';

export const STATE_KEY = 'aidraft.notify.state';
/** Notifications opened one by one on this device (never synchronised – only the read marks are). */
export const OPENED_KEY = 'aidraft.notify.opened';
/** '1' = changes not uploaded yet (the app was closed before): uploaded at the next start. */
export const PENDING_KEY = 'aidraft.notify.pending';
export const OPENED_MAX = 1000;
/** The account whose marks the device's state holds ('' / none = no account yet – merged into the first one). */
export const ACCOUNT_KEY = 'aidraft.notify.uid';
/** After a failed read or upload (offline, the session renewing) the next try waits this long. */
export const RETRY_MS = 5 * 60_000;
export const PUSH_DELAY_MS = 60_000;
export const PULL_AGAIN_MS = 15 * 60_000;

export interface NotifyBackend {
  /** The account signed in now, null = none. */
  user(): { uid: string } | null;
  /** The account's document's marks (anything – cleaned here); null = no document. */
  load(uid: string): Promise<unknown>;
  save(uid: string, p: NotifyState): Promise<void>;
}

export interface Clock {
  now(): number;
  later(fn: () => void, ms: number): unknown;
  cancel(h: unknown): void;
}

const browserClock: Clock = { now: () => Date.now(), later: (fn, ms) => setTimeout(fn, ms), cancel: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };
/** Whether the window is shown (a hidden one reads nothing – Spark reads are shared by the whole Firebase project). */
const browserShown = (): boolean => typeof document === 'undefined' || document.visibilityState !== 'hidden';

function readKey(k: string): string | null {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function writeKey(k: string, v: string | null): void {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage unavailable: applies until the app closes */
  }
}
function parse(raw: string | null): unknown {
  try {
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

const errCode = (e: unknown): string => (e && typeof e === 'object' && typeof (e as { code?: unknown }).code === 'string' ? (e as { code: string }).code : '');

export class NotifyStore {
  state: NotifyState;
  readonly opened: Set<string>;
  /** Off for the rest of the run: the rules are not published yet (or the account may not use them). */
  disabled = false;
  private pending: boolean;
  private timer: unknown = null;
  private lastPush = 0;
  private pulledUid: string | null = null;
  private lastPull = 0;
  private busy: Promise<void> | null = null;
  /** Changes by the user so far – an upload clears `pending` only when none came while it ran. */
  private changes = 0;
  private lastChange = 0;
  private failedAt = -Infinity;
  /** No upload before this time (Zpět of „Označit vše jako přečtené“ may still lower the mark). */
  private holdUntil = 0;

  constructor(
    private backend: NotifyBackend,
    private onChange: () => void,
    private clock: Clock = browserClock,
    private shown: () => boolean = browserShown,
  ) {
    this.state = cleanState(parse(readKey(STATE_KEY)));
    const o = parse(readKey(OPENED_KEY));
    this.opened = new Set(Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(-OPENED_MAX) : []);
    this.pending = readKey(PENDING_KEY) === '1';
  }

  get(key: string): ProjState | undefined {
    return this.state[key];
  }

  /** The first time this device sees a project: a baseline (never uploaded). */
  ensure(key: string, s: ProjState) {
    if (this.state[key]) return;
    this.state = { ...this.state, [key]: s };
    this.storeLocal();
  }

  /**
   * The state kept under another key of the same project goes to `to` (it was shared, it got an id, its file
   * moved – #591); `from` keeps its own. `same`: it was that project's state until now – merged; else only a
   * project without a real state yet takes it.
   */
  carry(from: string, to: string, same: boolean) {
    const a = this.state[from];
    const b = this.state[to];
    if (!a || from === to || (!same && b && (b.t > 0 || a.t === 0))) return;
    const next = same ? mergeProj(b, a)! : a;
    if (b && next.r === b.r && next.m === b.m && next.t === b.t) return;
    if (next.t > 0) return this.set(to, next);
    this.state = { ...this.state, [to]: next };
    this.storeLocal();
  }

  /** Forgets a key of this device's file (nothing is there any more). */
  drop(key: string) {
    if (!this.state[key]) return;
    const { [key]: _gone, ...rest } = this.state;
    this.state = rest;
    this.storeLocal();
  }

  /** A change by the user: kept, and uploaded later. */
  set(key: string, s: ProjState) {
    this.state = cleanState({ ...this.state, [key]: s });
    this.storeLocal();
    if (!syncPart({ [key]: s })[key]) return;
    this.changes++;
    this.lastChange = this.clock.now();
    this.pending = true;
    writeKey(PENDING_KEY, '1');
    this.schedule();
  }

  /** Nothing uploaded for `ms` (the window of a Zpět that lowers the read mark – a merge never lowers it). */
  hold(ms: number) {
    this.holdUntil = this.clock.now() + ms;
  }

  /** Replaces a project's state, also lowering the mark (Zpět within the hold) – uploaded later as a change. */
  undoTo(key: string, s: ProjState) {
    this.holdUntil = 0;
    this.set(key, s);
  }

  markOpened(id: string) {
    if (this.opened.has(id)) return;
    this.opened.add(id);
    const list = [...this.opened].slice(-OPENED_MAX);
    if (list.length < this.opened.size) {
      this.opened.clear();
      for (const x of list) this.opened.add(x);
    }
    writeKey(OPENED_KEY, JSON.stringify(list));
  }

  private storeLocal() {
    writeKey(STATE_KEY, JSON.stringify(this.state));
  }

  /** Another window of the app changed the device's state (the `storage` event): taken over. */
  reloadLocal() {
    this.state = mergeStates(this.state, cleanState(parse(readKey(STATE_KEY))));
    this.onChange();
  }

  /**
   * Called now and then (start, every minute, the window shown again): reads the account's marks when the
   * account is new here or after PULL_AGAIN_MS, uploads waiting changes when due.
   */
  tick(force = false): Promise<void> {
    if (this.busy) return this.busy;
    const user = this.backend.user();
    if (!user || this.disabled) return Promise.resolve();
    const now = this.clock.now();
    if (now - this.failedAt < RETRY_MS) return Promise.resolve();
    const pull = user.uid !== this.pulledUid || ((force || now - this.lastPull >= PULL_AGAIN_MS) && this.shown());
    const due = this.pending && now >= this.holdUntil && now - this.lastPush >= PUSH_DELAY_MS && now - this.lastChange >= PUSH_DELAY_MS;
    if (!pull && !due) return Promise.resolve();
    this.busy = (pull ? this.pull(user.uid) : this.push(user.uid)).finally(() => (this.busy = null));
    return this.busy;
  }

  /** The window is hidden or closed: waiting changes uploaded now (as far as the network lets them). */
  flush(): Promise<void> {
    const user = this.backend.user();
    if (!user || this.disabled || !this.pending || this.busy || this.clock.now() < this.holdUntil) return this.busy ?? Promise.resolve();
    this.busy = this.push(user.uid).finally(() => (this.busy = null));
    return this.busy;
  }

  private schedule() {
    if (this.timer !== null) return;
    const now = this.clock.now();
    const wait = Math.max(PUSH_DELAY_MS, this.lastPush + PUSH_DELAY_MS - now, this.holdUntil - now, this.failedAt + RETRY_MS - now);
    this.timer = this.clock.later(() => {
      this.timer = null;
      void this.tick();
    }, wait);
  }

  private failed(e: unknown): boolean {
    this.failedAt = this.clock.now();
    // The rules are not published yet / not allowed: the device's state only, nothing said (D-182).
    // (unauthenticated = the session renewing: tried again later, like offline.)
    if (errCode(e) === 'permission-denied') {
      this.disabled = true;
      if (this.timer !== null) this.clock.cancel(this.timer);
      this.timer = null;
      console.info('Stav oznámení se nesynchronizuje (pravidla Firestore zatím nejsou zveřejněná) – platí jen v tomto zařízení.');
      return true;
    }
    return false;
  }

  /** The device's marks of another account (it signed in here before): dropped – only this device's own stay. */
  private adopt(uid: string) {
    const was = readKey(ACCOUNT_KEY);
    if (was === uid) return;
    if (was) {
      const own: NotifyState = {};
      for (const [k, v] of Object.entries(this.state)) if (!syncable(k, v)) own[k] = v;
      this.state = own;
      this.pending = false;
      writeKey(PENDING_KEY, null);
      this.storeLocal();
    }
    writeKey(ACCOUNT_KEY, uid);
  }

  private async pull(uid: string): Promise<void> {
    const at = this.changes;
    try {
      const remote = cleanState(await this.backend.load(uid));
      this.adopt(uid);
      this.pulledUid = uid;
      this.lastPull = this.clock.now();
      const merged = mergeStates(this.state, remote);
      const changed = JSON.stringify(merged) !== JSON.stringify(this.state);
      this.state = merged;
      this.storeLocal();
      if (changed) this.onChange();
      // This device has what the account lacks: uploaded (later, as any change).
      if (!sameSync(merged, remote)) {
        this.pending = true;
        writeKey(PENDING_KEY, '1');
        this.schedule();
      } else if (this.changes === at) {
        this.pending = false;
        writeKey(PENDING_KEY, null);
      }
    } catch (e) {
      this.failed(e); // offline etc.: tried again at the next tick
    }
  }

  private async push(uid: string): Promise<void> {
    // Another account than the one read: its marks first (never this device's previous account's).
    if (uid !== this.pulledUid) return this.pull(uid);
    const at = this.changes;
    try {
      const remote = cleanState(await this.backend.load(uid));
      const merged = mergeStates(this.state, remote);
      this.state = merged;
      this.storeLocal();
      if (!sameSync(merged, remote)) await this.backend.save(uid, syncPart(merged));
      this.lastPush = this.clock.now();
      if (this.changes === at) {
        this.pending = false;
        writeKey(PENDING_KEY, null);
      } else this.schedule();
    } catch (e) {
      // Offline: the change waits (the next tick or start uploads it).
      if (!this.failed(e)) this.schedule();
    }
  }
}

/** The account's document in Firestore (the SDK is loaded only when an account is signed in). */
export function firestoreBackend(user: () => { uid: string } | null): NotifyBackend {
  return {
    user,
    async load(uid) {
      const { db, F } = await (await import('./firebase')).firebase();
      // From the server (a cached copy could overwrite another device's newer marks); offline = an error, tried later.
      const snap = await F.getDocFromServer(F.doc(db, 'notifyState', uid));
      return snap.exists() ? (snap.data() as { p?: unknown }).p ?? null : null;
    },
    async save(uid, p) {
      const { db, F } = await (await import('./firebase')).firebase();
      // Offline the write waits in the SDK's queue: not waited for longer than 30 s (it is sent on reconnecting).
      let t: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<void>((_, no) => (t = setTimeout(() => no(Object.assign(new Error('timeout'), { code: 'unavailable' })), 30_000)));
      try {
        await Promise.race([F.setDoc(F.doc(db, 'notifyState', uid), { p }), late]);
      } finally {
        clearTimeout(t);
      }
    },
  };
}
