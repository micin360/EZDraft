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
 * state is the device's only; it is merged when it can be.
 *
 * Whose the marks are (#594, D-210): every account has its own on the device (`<key>:<uid>`), so accounts taking
 * turns – also in two windows, also offline – never see, change or upload each other's, and what was not uploaded
 * waits for its account. Signed out, the last account's apply (ACCOUNT_KEY); before any account they are kept under
 * NOBODY and go to the first one. Only what no account has is common to the device (STATE_KEY): files of this
 * device (`l:`) and the baselines (since when the device knows a project – where a new account's reading starts).
 */
import { writes } from './writes';
import { cleanState, mergeProj, mergeStates, sameSync, syncable, syncPart, type NotifyState, type ProjState } from '../notify';

/** The start of all keys here. */
export const NOTIFY_PREFIX = 'aidraft.notify.';
/** The device's own part; with `:<uid>` an account's marks (`keyOf`). */
export const STATE_KEY = 'aidraft.notify.state';
/** `:<uid>` – notifications opened one by one on this device (never synchronised – only the read marks are). */
export const OPENED_KEY = 'aidraft.notify.opened';
/** `:<uid>` – '1' = changes not uploaded yet (the app was closed before): uploaded at the next start. */
export const PENDING_KEY = 'aidraft.notify.pending';
export const OPENED_MAX = 1000;
/** The account signed in here last (none = no account yet). */
export const ACCOUNT_KEY = 'aidraft.notify.uid';
/** In place of the account: marks made before any was signed in here. */
export const NOBODY = '~';
/**
 * Which account marked a file of this device (`l:` key → uid; SEVERAL = more than one did – the reading of one, the
 * mute of another): only a mark wholly the account's own ever goes into its document.
 */
export const MADE_BY_KEY = 'aidraft.notify.madeBy';
const SEVERAL = '*';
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

/** What the storage refused (full, unavailable): applies until the app closes, also over a change of accounts. */
const unsaved = new Map<string, string | null>();
function readKey(k: string): string | null {
  if (unsaved.has(k)) return unsaved.get(k)!;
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
    unsaved.delete(k);
  } catch {
    unsaved.set(k, v);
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

/** A key of the marks of one account (or NOBODY). */
export const keyOf = (base: string, who: string): string => `${base}:${who}`;

const readIds = (key: string): string[] => {
  const o = parse(readKey(key));
  return Array.isArray(o) ? o.filter((x): x is string => typeof x === 'string' && x.length <= 300).slice(-OPENED_MAX) : [];
};
/** What of a state is the device's, not an account's. */
const deviceOf = (s: NotifyState): NotifyState => Object.fromEntries(Object.entries(s).filter(([k, v]) => !syncable(k, v)));
const readDevice = (): NotifyState => deviceOf(cleanState(parse(readKey(STATE_KEY))));

function readMadeBy(): Record<string, string> {
  const o = parse(readKey(MADE_BY_KEY));
  return o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter((x): x is [string, string] => typeof x[1] === 'string')) : {};
}
/** Kept only for files the device still knows. */
function writeMadeBy(by: Record<string, string>, device: NotifyState) {
  writeKey(MADE_BY_KEY, JSON.stringify(Object.fromEntries(Object.entries(by).filter(([k]) => device[k]))));
}

export class NotifyStore {
  /** Off for the rest of the run (or until another account): the rules are not published yet (or the account may not use them). */
  disabled = false;
  /** Whose marks apply here: the account signed in, signed out the last one that was; NOBODY = none has ever been. */
  private who: string;
  private turns = 0;
  /** What belongs to the device: files of this device (`l:`) and the baselines of all projects. */
  private device: NotifyState;
  /** The marks of `who`, and what they opened one by one. */
  private mine: NotifyState = {};
  private own = new Set<string>();
  private pending = false;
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
    this.who = readKey(ACCOUNT_KEY) || NOBODY;
    this.device = readDevice();
    this.load();
    this.splitOlder();
    this.ownFiles();
  }

  /** Another number = somebody else's marks apply since (the first account taking over NOBODY's is the same reader). */
  get turn(): number {
    this.settle();
    return this.turns;
  }

  /** Every project's state that applies now. */
  get state(): NotifyState {
    this.settle();
    return mergeStates(this.device, this.mine);
  }

  get opened(): ReadonlySet<string> {
    this.settle();
    return this.own;
  }

  get(key: string): ProjState | undefined {
    this.settle();
    return mergeProj(this.device[key], this.mine[key]);
  }

  /**
   * Another account is signed in than the one whose marks apply: from now on its own ones do – also without the
   * network (#594). The previous account's stay kept under it, with what was not uploaded yet. Before every use,
   * so nothing ever reads or writes another account's marks.
   */
  settle() {
    const u = this.backend.user();
    if (u && u.uid !== this.who) this.enter(u.uid);
  }

  private enter(uid: string) {
    // Marks made before any account was signed in here go to the first one. (A window that had none while another
    // window signed one in: they have gone there already.)
    const first = this.who === NOBODY && !readKey(ACCOUNT_KEY);
    if (first) this.reread();
    const { mine, own, pending } = this;
    this.who = uid;
    if (this.timer !== null) this.clock.cancel(this.timer);
    this.timer = null;
    this.busy = null; // (one still running finds out by itself – `still`)
    this.pulledUid = null;
    this.lastPull = 0;
    this.failedAt = -Infinity;
    this.disabled = false;
    if (!first) {
      this.turns++;
      this.lastPush = this.lastChange = this.holdUntil = 0;
    }
    this.load();
    if (first) {
      for (const k of [STATE_KEY, OPENED_KEY, PENDING_KEY]) writeKey(keyOf(k, NOBODY), null);
      this.take(mine, own, pending);
      const by = Object.entries(readMadeBy()).map(([k, who]) => [k, who === NOBODY ? uid : who]);
      if (by.length) writeMadeBy(Object.fromEntries(by), this.device);
    }
    writeKey(ACCOUNT_KEY, uid);
    if (this.pending) this.schedule();
  }

  /** The marks kept for `who` on this device (none = nothing yet: the baselines apply). */
  private load() {
    this.mine = syncPart(cleanState(parse(readKey(keyOf(STATE_KEY, this.who)))));
    this.own = new Set(readIds(keyOf(OPENED_KEY, this.who)));
    this.pending = readKey(keyOf(PENDING_KEY, this.who)) === '1';
  }

  /** Marks that are `who`'s from now on (what they were kept under is gone already – a full storage has room for them). */
  private take(marks: NotifyState, opened: Iterable<string>, pending: boolean) {
    this.mine = mergeStates(this.mine, marks);
    this.storeMine();
    this.storeOpened(opened);
    if (pending) this.setPending(true);
  }

  /** Until #594 the marks of the account (ACCOUNT_KEY) were kept with the device's: moved under it, once. */
  private splitOlder() {
    const all = cleanState(parse(readKey(STATE_KEY)));
    const marks = syncPart(all);
    const opened = readIds(OPENED_KEY);
    const pending = readKey(PENDING_KEY) === '1';
    if (!Object.keys(marks).length && !opened.length && !pending) return;
    writeKey(OPENED_KEY, null);
    writeKey(PENDING_KEY, null);
    this.storeDevice();
    this.take(marks, opened, pending);
  }

  /**
   * A marked file of this device nobody is written at: kept by the version before = the last account's; since then
   * (the storage refused it) nobody knows whose – so nobody's document.
   */
  private ownFiles() {
    const by = readMadeBy();
    const who = readKey(MADE_BY_KEY) === null ? this.who : SEVERAL;
    const files = Object.entries(this.device).filter(([k, v]) => k.startsWith('l:') && v.t > 0 && !by[k]);
    if (files.length) writeMadeBy({ ...Object.fromEntries(files.map(([k]) => [k, who])), ...by }, this.device);
  }

  /** The first time this device sees a project: a baseline (never uploaded) – the device's, for every account on it. */
  ensure(key: string, s: ProjState) {
    if (this.get(key)) return;
    this.device = { ...this.device, [key]: s };
    this.storeDevice();
  }

  /**
   * The state kept under another key of the same project goes to `to` (it was shared, it got an id, its file
   * moved – #591); `from` keeps its own. `same`: it was that project's state until now – merged; else only a
   * project without a real state yet takes it. What another account marked at a file of this device stays there:
   * it never goes under a key that is uploaded to this account (#594).
   */
  carry(from: string, to: string, same: boolean) {
    const a = this.get(from);
    const b = this.get(to);
    if (!a || from === to || (!same && b && (b.t > 0 || a.t === 0))) return;
    const by = this.othersMark(from);
    if (by && !to.startsWith('l:')) return;
    const next = same ? mergeProj(b, a)! : a;
    if (b && next.r === b.r && next.m === b.m && next.t === b.t) return;
    if (next.t > 0) return this.put(to, next, by ?? this.who);
    this.device = { ...this.device, [to]: next };
    this.storeDevice();
  }

  /** Whose the mark at this device's file is when not (only) this account's; null = this one's, or no mark. */
  private othersMark(key: string): string | null {
    const by = key.startsWith('l:') && this.device[key]?.t ? readMadeBy()[key] : undefined;
    return by && by !== this.who ? by : null;
  }

  /** Forgets a key of this device's file (nothing is there any more). */
  drop(key: string) {
    if (!this.device[key]) return;
    const { [key]: _gone, ...rest } = this.device;
    this.device = rest;
    this.storeDevice();
  }

  /** A change by the user: kept, and uploaded later. */
  set(key: string, s: ProjState) {
    this.settle();
    this.put(key, s, this.who);
  }

  private put(key: string, s: ProjState, by: string) {
    if (!syncable(key, s)) {
      const was = this.device[key]?.t ? readMadeBy()[key] : undefined;
      this.device = cleanState({ ...this.device, [key]: s });
      this.storeDevice();
      if (key.startsWith('l:')) writeMadeBy({ ...readMadeBy(), [key]: was && was !== by ? SEVERAL : by }, this.device);
      return;
    }
    this.mine = cleanState({ ...this.mine, [key]: s });
    this.storeMine();
    this.changes++;
    this.lastChange = this.clock.now();
    this.setPending(true);
    this.schedule();
  }

  /** Nothing uploaded for `ms` (the window of a Zpět that lowers the read mark – a merge never lowers it). */
  hold(ms: number) {
    this.settle();
    this.holdUntil = this.clock.now() + ms;
  }

  /** Replaces a project's state, also lowering the mark (Zpět within the hold) – uploaded later as a change. */
  undoTo(key: string, s: ProjState) {
    this.settle();
    this.holdUntil = 0;
    this.set(key, s);
  }

  markOpened(id: string) {
    if (this.opened.has(id)) return;
    this.storeOpened([id]);
  }

  /** More opened ones, with those another window of the account stored meanwhile. */
  private storeOpened(more: Iterable<string>) {
    const key = keyOf(OPENED_KEY, this.who);
    this.own = new Set([...new Set([...readIds(key), ...this.own, ...more])].slice(-OPENED_MAX));
    writeKey(key, JSON.stringify([...this.own]));
  }

  private storeMine() {
    writeKey(keyOf(STATE_KEY, this.who), JSON.stringify(this.mine));
  }

  private storeDevice() {
    writeKey(STATE_KEY, JSON.stringify(this.device));
  }

  private setPending(on: boolean) {
    this.pending = on;
    writeKey(keyOf(PENDING_KEY, this.who), on ? '1' : null);
  }

  /** What other windows stored since, added to what this one knows. */
  private reread() {
    this.device = mergeStates(this.device, readDevice());
    this.mine = mergeStates(this.mine, syncPart(cleanState(parse(readKey(keyOf(STATE_KEY, this.who))))));
    this.own = new Set([...new Set([...readIds(keyOf(OPENED_KEY, this.who)), ...this.own])].slice(-OPENED_MAX));
  }

  /** Whose the files' marks are, refused by the storage before: written with what another window stored (its files known already). */
  private joinMadeBy() {
    if (!unsaved.has(MADE_BY_KEY)) return;
    const here = readMadeBy();
    unsaved.delete(MADE_BY_KEY);
    const there = readMadeBy();
    const both = Object.entries(here).map(([k, who]) => [k, there[k] && there[k] !== who ? SEVERAL : who]);
    writeMadeBy({ ...there, ...Object.fromEntries(both) }, this.device);
  }

  /** Another window of the app changed `key` (the `storage` event): taken over – never another account's marks. */
  reloadLocal(key: string = STATE_KEY) {
    this.settle();
    // Signed out here: an account signed in in another window is the last one now.
    const holder = key === ACCOUNT_KEY && !this.backend.user() ? readKey(ACCOUNT_KEY) : null;
    if (holder && holder !== this.who) this.enter(holder);
    else if (key === STATE_KEY || key === keyOf(STATE_KEY, this.who) || key === keyOf(OPENED_KEY, this.who)) {
      // What the storage refused here before goes in with what the other window has just stored.
      const again = unsaved.delete(key);
      this.reread();
      if (again) key === STATE_KEY ? this.storeDevice() : key === keyOf(STATE_KEY, this.who) ? this.storeMine() : this.storeOpened([]);
      if (key === STATE_KEY) this.joinMadeBy();
    } else return;
    this.onChange();
  }

  /**
   * Called now and then (start, every minute, the window shown again): reads the account's marks when the
   * account is new here or after PULL_AGAIN_MS, uploads waiting changes when due.
   */
  tick(force = false): Promise<void> {
    this.settle();
    if (this.busy) return this.busy;
    const user = this.backend.user();
    if (!user || this.disabled) return Promise.resolve();
    const now = this.clock.now();
    if (now - this.failedAt < RETRY_MS) return Promise.resolve();
    const pull = user.uid !== this.pulledUid || ((force || now - this.lastPull >= PULL_AGAIN_MS) && this.shown());
    const due = this.pending && now >= this.holdUntil && now - this.lastPush >= PUSH_DELAY_MS && now - this.lastChange >= PUSH_DELAY_MS;
    if (!pull && !due) return Promise.resolve();
    return this.run(pull ? this.pull(user.uid) : this.push(user.uid));
  }

  /** The window is hidden or closed: waiting changes uploaded now (as far as the network lets them). */
  flush(): Promise<void> {
    this.settle();
    const user = this.backend.user();
    if (!user || this.disabled || !this.pending || this.busy || this.clock.now() < this.holdUntil) return this.busy ?? Promise.resolve();
    return this.run(this.push(user.uid));
  }

  private run(work: Promise<void>): Promise<void> {
    const p: Promise<void> = work.finally(() => {
      if (this.busy === p) this.busy = null;
    });
    return (this.busy = p);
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

  /** Whether `uid` is still signed in and its marks apply (asked after every wait for the server). */
  private still(uid: string): boolean {
    return this.who === uid && this.backend.user()?.uid === uid;
  }

  private async pull(uid: string): Promise<void> {
    const at = this.changes;
    try {
      const remote = cleanState(await this.backend.load(uid));
      if (!this.still(uid)) return;
      this.pulledUid = uid;
      this.lastPull = this.clock.now();
      const merged = mergeStates(this.mine, syncPart(remote));
      const changed = JSON.stringify(merged) !== JSON.stringify(this.mine);
      this.mine = merged;
      this.storeMine();
      if (changed) this.onChange();
      // This device has what the account lacks: uploaded (later, as any change).
      if (!sameSync(merged, remote)) {
        this.setPending(true);
        this.schedule();
      } else if (this.changes === at) this.setPending(false);
    } catch (e) {
      if (this.still(uid)) this.failed(e); // offline etc.: tried again at the next tick
    }
  }

  private async push(uid: string): Promise<void> {
    // Another account than the one read: its marks first.
    if (uid !== this.pulledUid) return this.pull(uid);
    const at = this.changes;
    try {
      const remote = cleanState(await this.backend.load(uid));
      // Signed out or another account meanwhile: the change waits for this one, kept under it.
      if (!this.still(uid)) return;
      const merged = mergeStates(this.mine, syncPart(remote));
      this.mine = merged;
      this.storeMine();
      if (!sameSync(merged, remote)) await this.backend.save(uid, merged);
      if (!this.still(uid)) return;
      this.lastPush = this.clock.now();
      if (this.changes === at) this.setPending(false);
      else this.schedule();
    } catch (e) {
      // Offline: the change waits (the next tick or start uploads it).
      if (this.still(uid) && !this.failed(e)) this.schedule();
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
        await Promise.race([writes.follow(F.setDoc(F.doc(db, 'notifyState', uid), { p })), late]);
      } finally {
        clearTimeout(t);
      }
    },
  };
}
