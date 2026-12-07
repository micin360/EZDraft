/**
 * Crash-recovery backups of the windows / tabs of this device (issue #50, D-073).
 *
 * Every window keeps its own backup in localStorage (`aidraft.autosave.v1:<window id>`) and holds the
 * Web Lock `aidraft:backup:<id>` for its whole life – the browser releases it when the tab is closed or
 * crashes. A backup whose lock nobody holds is "abandoned": a new window takes over at most one of them
 * at startup (the lock taken `ifAvailable`, so two tabs starting together never get the same one), the
 * Hub lists the others. Taking over = the window continues writing into that backup's key under its id
 * (nothing is copied) – only once the project was opened from it; otherwise the lock is let go and the
 * backup stays as it was.
 *
 * The window id is kept in sessionStorage only as a hint for a reload; the lock decides (a duplicated
 * tab, whose sessionStorage is a copy, can't take the lock of the original and gets a new id).
 * The key of the earlier versions, `aidraft.autosave.v1`, is one more backup with the id `v1` – nothing
 * is moved or deleted, an older version of the app still finds it.
 *
 * Without Web Locks (no secure context, old web views) or localStorage enumeration nothing changes:
 * `supported` is false and the single key `aidraft.autosave.v1` is read and written as before.
 *
 * Storage and locks are passed in (tests use in-memory fakes); this module never touches `window`.
 */
import { lockName, type LockApi } from './projectlock';

/** The part of localStorage used here. */
export interface KV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
  key(i: number): string | null;
  readonly length: number;
}

/** The part of sessionStorage used here. */
export interface SessionKV {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

export const LEGACY_KEY = 'aidraft.autosave.v1';
export const LEGACY_ID = 'v1';
const SLOT_PREFIX = `${LEGACY_KEY}:`;
/** sessionStorage: the id of this tab's backup before a reload. */
export const WINDOW_HINT = 'aidraft.window';
export const ID_RE = /^[a-z0-9]{1,40}$/;
export const slotKey = (id: string): string => (id === LEGACY_ID ? LEGACY_KEY : SLOT_PREFIX + id);

/** What a backup holds (the format of `aidraft.autosave.v1`; `pending` added – older versions ignore it). */
export interface BackupData {
  project: unknown;
  loc?: { kind?: unknown; dir?: unknown; file?: unknown; fileId?: unknown };
  name?: string;
  dirty?: boolean;
  guestPid?: string | null;
  /** A Drive project: the account it was opened under (D-080; older versions leave it out). */
  uid?: string | null;
  backupId?: unknown;
  at?: number;
  /** Changes not yet saved to the file / sent (the store's `pending`). */
  pending?: boolean;
}

export interface BackupInfo {
  id: string;
  at: number;
  /** The project's title (or the file's name). */
  title: string;
  kind: 'local' | 'drive' | 'memory';
  /** `local:<path>` / `drive:<id>` like the store's locKeyOf; null without a file. */
  locKey: string | null;
  /** The file's name (local) or the project's name (Drive); '' without a file. */
  fileName: string;
  /** Work that isn't anywhere else: a project without a file with unsaved changes, or changes not yet saved / sent. */
  unsaved: boolean;
  guest: boolean;
  /** Its file is open in another window that is running (restoring it there would be a second copy). */
  elsewhere: boolean;
  /** Its file is the project open in this window (#67). */
  here: boolean;
}

/** „Zahodit“ in the Hub: removed (or gone already), not what the user saw / held by a window, or its file is open in another window now (#67). */
export type BackupDiscard = 'done' | 'changed' | 'elsewhere';

/** One backup taken over (its lock held): `adopt` once its project is open, otherwise `abandon`. */
export interface Taken {
  info: BackupInfo;
  data: BackupData;
  /** This window's own backup (a reload) – nothing new for the user. */
  own: boolean;
  adopt(): void;
  abandon(): void;
}

export type WriteResult = 'ok' | 'quota' | 'off';

export interface BackupOptions {
  storage: KV | null;
  session?: SessionKV | null;
  locks: LockApi | null;
  newId?: () => string;
  /** How long a reloaded tab waits for its own backup's lock (the old page may still hold it). */
  reloadWaitMs?: number;
}

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Same as the store's locKeyOf (kept here so this module stays free of the store). */
function locKeyOf(loc: BackupData['loc']): string | null {
  if (loc?.kind === 'local' && typeof loc.dir === 'string' && typeof loc.file === 'string') return `local:${loc.dir}/${loc.file}`;
  if (loc?.kind === 'drive' && typeof loc.fileId === 'string') return `drive:${loc.fileId}`;
  return null;
}

/** A backup's content, or null when it isn't one (unreadable JSON, no project). */
export function parseBackup(raw: string | null): BackupData | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as BackupData;
    return d && typeof d === 'object' && !Array.isArray(d) && d.project && typeof d.project === 'object' ? d : null;
  } catch {
    return null;
  }
}

export function describe(id: string, d: BackupData): BackupInfo {
  const kind = d.loc?.kind === 'local' || d.loc?.kind === 'drive' ? d.loc.kind : 'memory';
  const locKey = kind === 'memory' ? null : locKeyOf(d.loc);
  const meta = (d.project as { meta?: { title?: unknown } }).meta;
  const title = (typeof meta?.title === 'string' && meta.title.trim()) || (typeof d.name === 'string' ? d.name : '') || '';
  const fileName = kind === 'local' && typeof d.loc?.file === 'string' ? d.loc.file : kind === 'drive' && typeof d.name === 'string' ? d.name : '';
  return {
    id,
    // A time a Date can show (a broken value would make the Hub fail); 0 = unknown.
    at: typeof d.at === 'number' && d.at > 0 && d.at < 8.64e15 ? d.at : 0,
    title,
    kind: locKey ? kind : 'memory',
    locKey,
    fileName,
    unsaved: (!locKey && !!d.dirty) || !!d.pending,
    guest: typeof d.guestPid === 'string' && !!d.guestPid,
    elsewhere: false,
    here: false,
  };
}

const INFO_KEYS = ['id', 'at', 'title', 'kind', 'locKey', 'fileName', 'unsaved', 'guest', 'elsewhere', 'here'] as const satisfies readonly (keyof BackupInfo)[];

/** The Hub's backup list is the same (order included): nothing to redraw (#67). */
export function sameBackups(a: readonly BackupInfo[], b: readonly BackupInfo[]): boolean {
  return a.length === b.length && a.every((x, i) => INFO_KEYS.every((k) => x[k] === b[i][k]));
}

/** Best first: unsaved work, then the newest. */
export function byPriority(a: BackupInfo, b: BackupInfo): number {
  return Number(b.unsaved) - Number(a.unsaved) || b.at - a.at;
}

/**
 * May an abandoned backup be removed without asking? Only a file's backup with nothing unsent, for
 * whose file a newer backup exists (the file is the source of truth). Never one without a file.
 */
export function superseded(e: BackupInfo, all: BackupInfo[]): boolean {
  // The old single key is never removed automatically (an older version of the app reads it).
  return e.id !== LEGACY_ID && !!e.locKey && !e.unsaved && all.some((o) => o !== e && o.locKey === e.locKey && o.at > e.at);
}

export class WindowBackups {
  private slot: string | null = null;
  private releaseSlot: (() => void) | null = null;
  /** What this window last read from / wrote to its key (another writer is told by a difference). */
  private last: string | null = null;
  private started: Promise<Taken | null> | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  /** Bumped when this window's backup becomes another one (adopt, leave): writes queued before belong to the previous one. */
  private epoch = 0;
  /** Backups this window holds the lock of right now, besides its own (being restored). */
  private holding = new Set<string>();
  /** Web Locks are there but refuse this window: the single key as before (never no backup at all). */
  private failed = false;

  constructor(private o: BackupOptions) {}

  /** Per-window backups (Web Locks + an enumerable storage); false = the single key as before. */
  get supported(): boolean {
    return !!(this.o.storage && this.o.locks) && !this.failed;
  }

  /** This window's backup id (null before `start`, or without Web Locks). */
  get id(): string | null {
    return this.slot;
  }

  private get(k: string): string | null {
    try {
      return this.o.storage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  }

  private put(k: string, v: string): boolean {
    try {
      this.o.storage!.setItem(k, v);
      return true;
    } catch {
      return false; // quota (the previous value stays) or storage unavailable
    }
  }

  private remove(k: string) {
    try {
      this.o.storage?.removeItem(k);
    } catch {
      /* unavailable */
    }
  }

  private hint(id: string) {
    try {
      this.o.session?.setItem(WINDOW_HINT, id);
    } catch {
      /* unavailable */
    }
  }

  /** Takes a lock and holds it until the returned function is called; null when not granted. */
  private hold(name: string, opts: { ifAvailable?: boolean; signal?: AbortSignal }): Promise<(() => void) | null> {
    return new Promise((resolve) => {
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      this.o.locks!
        .request(name, opts, (lock) => {
          if (!lock) return void resolve(null);
          resolve(release);
          return held;
        })
        .catch(() => resolve(null));
    });
  }

  /** Every backup on the device (keys collected first: removing shifts the indexes). */
  private all(): { info: BackupInfo; raw: string; data: BackupData }[] {
    const s = this.o.storage;
    if (!s) return [];
    const ids: string[] = [];
    try {
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k === LEGACY_KEY) ids.push(LEGACY_ID);
        else if (k?.startsWith(SLOT_PREFIX)) {
          const id = k.slice(SLOT_PREFIX.length);
          if (ID_RE.test(id) && id !== LEGACY_ID) ids.push(id);
        }
      }
    } catch {
      return [];
    }
    const out: { info: BackupInfo; raw: string; data: BackupData }[] = [];
    for (const id of ids) {
      const raw = this.get(slotKey(id));
      const data = parseBackup(raw);
      if (raw && data) out.push({ info: describe(id, data), raw, data });
    }
    return out;
  }

  /** Locks held on the device: the backups of running windows, files edited by a running window (D-071). */
  private async held(): Promise<{ backups: Set<string>; edited: Set<string>; by: Map<string, string> }> {
    const backups = new Set<string>();
    const edited = new Set<string>();
    /** Lock name -> the holder's clientId (when the browser tells it). */
    const by = new Map<string, string>();
    try {
      const q = await this.o.locks!.query();
      for (const l of q.held ?? []) {
        const n = l.name ?? '';
        const client = (l as { clientId?: unknown }).clientId;
        if (typeof client === 'string' && client) by.set(n, client);
        if (n.startsWith(lockName.backup(''))) backups.add(n.slice(lockName.backup('').length));
        else if (n.startsWith(lockName.edit(''))) edited.add(n.slice(lockName.edit('').length));
      }
    } catch {
      /* unknown: nothing counts as held – taking a lock still decides */
    }
    return { backups, edited, by };
  }

  /**
   * Files open in other running windows (D-071 edit locks, running windows' backups) and in this one (`mine`)
   * (#67). This window's locks are told by the clientId of its backup's lock; without one (not reported) an
   * edit lock of the project in this window's backup counts as this window's. `skip`: a backup whose lock
   * this call holds (not a running window).
   */
  private async openFiles(all: { info: BackupInfo }[], skip?: string): Promise<{ alive: Set<string>; open: Set<string>; mine: Set<string> }> {
    const { backups: alive, edited, by } = await this.held();
    const me = this.slot ? by.get(lockName.backup(this.slot)) : undefined;
    const ownBackup = (this.slot && all.find((e) => e.info.id === this.slot)?.info.locKey) || null;
    const mine = new Set<string>();
    if (ownBackup) mine.add(ownBackup);
    const open = new Set<string>();
    for (const k of edited) {
      const own = me ? by.get(lockName.edit(k)) === me : k === ownBackup;
      if (own) mine.add(k);
      else open.add(k);
    }
    for (const e of all) {
      const k = e.info.locKey;
      if (!k || e.info.id === skip || e.info.id === this.slot || !alive.has(e.info.id)) continue;
      // A backup this window holds (being restored) isn't another window.
      if (me && by.get(lockName.backup(e.info.id)) === me) continue;
      open.add(k);
    }
    return { alive, open, mine };
  }

  /** The abandoned backups, best first; `elsewhere` / `here` set from the running windows. */
  private async abandoned(): Promise<{ info: BackupInfo; raw: string; data: BackupData }[]> {
    const all = this.all();
    const { alive, open, mine } = await this.openFiles(all);
    return all
      .filter((e) => !alive.has(e.info.id) && e.info.id !== this.slot && !this.holding.has(e.info.id))
      .map((e) => {
        const k = e.info.locKey;
        return { ...e, info: { ...e.info, elsewhere: !!k && open.has(k), here: !!k && mine.has(k) } };
      })
      .sort((a, b) => byPriority(a.info, b.info));
  }

  private bind(id: string, release: () => void, last: string | null) {
    this.slot = id;
    this.releaseSlot = release;
    this.last = last;
    this.hint(id);
  }

  /** A new backup of this window (a new id; its lock is free). */
  private async fresh(epoch?: number): Promise<boolean> {
    for (let i = 0; i < 3; i++) {
      const id = (this.o.newId ?? randomId)();
      if (!ID_RE.test(id) || id === LEGACY_ID || this.get(slotKey(id)) !== null) continue;
      const release = await this.hold(lockName.backup(id), { ifAvailable: true });
      if (!release) continue;
      // Another backup taken over while waiting for the lock: the window stays in that one.
      if (epoch !== undefined && epoch !== this.epoch) {
        release();
        return false;
      }
      this.bind(id, release, null);
      return true;
    }
    return false;
  }

  /**
   * Startup, once: this window's own backup (a reload), otherwise at most one abandoned backup to
   * restore (its lock held: `adopt` / `abandon` it). Null = nothing to restore.
   */
  start(): Promise<Taken | null> {
    this.started ??= this.doStart();
    return this.started;
  }

  private async doStart(): Promise<Taken | null> {
    if (!this.supported) {
      // As before: the single key.
      const data = parseBackup(this.get(LEGACY_KEY));
      return data ? { info: describe(LEGACY_ID, data), data, own: true, adopt: () => undefined, abandon: () => undefined } : null;
    }
    // A reload: this tab's own backup. The page before may still hold its lock for a moment; a
    // duplicated tab (the original holds it for good) gives up after the wait and gets a new id.
    let hint: string | null = null;
    try {
      hint = this.o.session?.getItem(WINDOW_HINT) ?? null;
    } catch {
      hint = null;
    }
    if (hint && ID_RE.test(hint) && hint !== LEGACY_ID) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.o.reloadWaitMs ?? 1000);
      const release = await this.hold(lockName.backup(hint), { signal: ctl.signal });
      clearTimeout(t);
      if (release) {
        const raw = this.get(slotKey(hint));
        this.bind(hint, release, raw);
        const data = parseBackup(raw);
        if (data) {
          void this.cleanup();
          let settled = false;
          return {
            info: describe(hint, data),
            data,
            own: true,
            adopt: () => {
              settled = true;
            },
            // Once: left twice would start two new backups.
            abandon: () => {
              if (settled) return;
              settled = true;
              this.leave();
            },
          };
        }
      }
    }
    if (!this.slot && !(await this.fresh())) {
      this.failed = true;
      return null;
    }
    const taken = await this.takeFirst((await this.abandoned()).filter((e) => !e.info.elsewhere));
    void this.cleanup();
    return taken;
  }

  /** The first of these backups whose lock is free (taken `ifAvailable`: never two windows). */
  private async takeFirst(list: { info: BackupInfo }[]): Promise<Taken | null> {
    for (const e of list) {
      const t = await this.take(e.info.id);
      if (t) return t;
    }
    return null;
  }

  /** Takes over an abandoned backup (Hub: „Obnovit“). Null = gone or taken by another window meanwhile. */
  async take(id: string): Promise<Taken | null> {
    if (!this.supported || !ID_RE.test(id) || id === this.slot || this.holding.has(id)) return null;
    const release = await this.hold(lockName.backup(id), { ifAvailable: true });
    if (!release) return null;
    // Read under the lock: what it holds now (an older version of the app may have written meanwhile).
    const raw = this.get(slotKey(id));
    const data = parseBackup(raw);
    if (!raw || !data) {
      release();
      return null;
    }
    this.holding.add(id);
    let settled = false;
    const end = () => {
      if (settled) return false;
      settled = true;
      this.holding.delete(id);
      return true;
    };
    return {
      info: describe(id, data),
      data,
      own: false,
      adopt: () => {
        if (!end()) return;
        this.adopt(id, release, raw);
      },
      abandon: () => {
        if (end()) release();
      },
    };
  }

  /**
   * This window's own backup could not be opened (or the user opened something else meanwhile): it stays
   * as it was (abandoned – the Hub, another window) and this window continues in a new one.
   */
  private leave() {
    const epoch = ++this.epoch;
    this.chain = this.chain.then(async () => {
      // Another backup taken over meanwhile: this window continues in that one.
      if (epoch !== this.epoch) return;
      const release = this.releaseSlot;
      const id = this.slot;
      if (await this.fresh(epoch)) release?.();
      else if (id && epoch === this.epoch) this.failed = true;
    });
  }

  /**
   * This window continues in the backup it took over. Its previous backup goes only when it was a saved
   * file's (a project without a file, unsaved changes or the old single key stay – abandoned, never lost).
   */
  private adopt(id: string, release: () => void, raw: string) {
    this.epoch++;
    const old = this.slot;
    const oldRelease = this.releaseSlot;
    if (old && old !== id) {
      const prev = parseBackup(this.get(slotKey(old)));
      const p = prev && describe(old, prev);
      if (old !== LEGACY_ID && (!p || (p.locKey && !p.unsaved))) this.remove(slotKey(old));
    }
    this.bind(id, release, raw);
    oldRelease?.();
  }

  /**
   * Stores this window's backup. 'quota' = it didn't fit even after removing superseded backups (the
   * previous one stays); 'off' = no storage, or not started yet.
   */
  write(data: BackupData): Promise<WriteResult> {
    // Queued before the window took over another backup (or left its own): never written there (#68).
    const epoch = this.epoch;
    const run = this.chain.then(() => (epoch === this.epoch ? this.doWrite(data, epoch) : ('off' as const)));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async doWrite(data: BackupData, epoch: number): Promise<WriteResult> {
    if (!this.o.storage) return 'off';
    const json = JSON.stringify(data);
    if (!this.supported) return this.put(LEGACY_KEY, json) ? 'ok' : 'quota';
    if (!this.slot) return 'off';
    // Someone else wrote into this window's key (an older version of the app, a second process without
    // shared locks): that content is theirs – this window moves to a new backup.
    const cur = this.get(slotKey(this.slot));
    if (cur !== null && cur !== this.last) {
      const oldRelease = this.releaseSlot;
      if (!(await this.fresh(epoch))) return 'off';
      oldRelease?.();
    }
    const key = slotKey(this.slot!);
    if (!this.put(key, json)) {
      await this.cleanup();
      // The window took over another backup meanwhile: this content belonged to the previous one (the
      // next write goes to the new key).
      if (slotKey(this.slot!) !== key || epoch !== this.epoch) return 'off';
      if (!this.put(key, json)) return 'quota';
    }
    this.last = json;
    return 'ok';
  }

  /**
   * The abandoned backups for the Hub (none without Web Locks): work that isn't anywhere else – a project
   * without a file, or unsaved changes. A saved file's backup only reopens the last project at startup.
   */
  async list(): Promise<BackupInfo[]> {
    if (!this.supported) return [];
    return (await this.abandoned()).map((e) => e.info).filter((i) => !i.locKey || i.unsaved);
  }

  /** An abandoned backup's content (Hub: „Stáhnout“); the backup stays. */
  read(id: string): BackupData | null {
    return ID_RE.test(id) ? parseBackup(this.get(slotKey(id))) : null;
  }

  /**
   * Removes an abandoned backup (Hub: „Zahodit“, confirmed). 'changed' = a window has it now, it isn't what
   * the user saw any more (`at` – another window took it over and wrote meanwhile) or it can't be read (never
   * removed); 'elsewhere' = its file is open in another running window now (#67 – the Hub's card may be
   * older). Decided under the backup's lock (its own lock not counted as a running window).
   */
  async discard(id: string, at?: number): Promise<BackupDiscard> {
    if (!this.supported || !ID_RE.test(id) || id === this.slot || this.holding.has(id)) return 'changed';
    const release = await this.hold(lockName.backup(id), { ifAvailable: true });
    if (!release) return 'changed';
    try {
      const raw = this.get(slotKey(id));
      if (raw === null) return 'done'; // gone already
      const now = parseBackup(raw);
      if (!now) return 'changed';
      const info = describe(id, now);
      if (at !== undefined && info.at !== at) return 'changed';
      if (info.locKey && (await this.openFiles(this.all(), id)).open.has(info.locKey)) return 'elsewhere';
      this.remove(slotKey(id));
      return 'done';
    } finally {
      release();
    }
  }

  /** Removes superseded abandoned backups (each under its own lock). How many were removed. */
  async cleanup(): Promise<number> {
    if (!this.supported) return 0;
    const all = this.all();
    const { backups: alive } = await this.held();
    const infos = all.map((e) => e.info);
    let n = 0;
    for (const e of infos) {
      if (alive.has(e.id) || e.id === this.slot || this.holding.has(e.id) || !superseded(e, infos)) continue;
      const release = await this.hold(lockName.backup(e.id), { ifAvailable: true });
      if (!release) continue;
      // Still what was judged (another window may have taken it over and written meanwhile).
      const now = parseBackup(this.get(slotKey(e.id)));
      if (now && describe(e.id, now).at === e.at) {
        this.remove(slotKey(e.id));
        n++;
      }
      release();
    }
    return n;
  }
}
