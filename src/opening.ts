// Opening projects and the window's crash-recovery backup, without any DOM (#37, #68): main.ts gives
// the UI steps (loading into the editor, dialogs, messages) as callbacks, so these rules run in tests
// with the real ProjectStore and WindowBackups.
import { newProject, normalizeProject, Project, STANDARD_GEOMETRY } from './types';
import { parseFountain } from './fountain';
import { looksLikeCausality, parseCausality } from './causality';
import { importNote, looksLikeFdx, parseFdx } from './fdx';
import { listedItself } from './templates';
import { baseName, confirmPathSize, fileSize, isTauri, LargeFileDeclined, OpenedFile } from './fileio';
import { layoutToScript, looksLaidOut, textLines } from './layoutimport';
import { applyImported, IMPORT_MAX_BYTES, ImportError, pageNotes, type ImportSource } from './scriptimport';
import { IMPORT_BUSY } from './importbusy';
import { NO_CLOUD } from './cloud/nocloud';
import { deviceHas, heldNow, noteHeld } from './cloud/heldstate';
import { currentAccount, legacyOwner } from './local/db';
import { addProjectCopy } from './local/devicecopies';
import { keepGuestCopy } from './local/guestcopy';
import { contentMark, Declined, DeviceUnreadable, DriveDamaged, Location, NewProjectTarget, opensAsProjectFile, ProjectStore, projectNameFromFile, locKeyOf, recordWrote, sanitizeName, StaleOpen, StartOpen, StoreSnapshot } from './store';
import { follows } from './caps';
import { sameContent } from './local/merge';
import { projectJson } from './projecttext';
import { BackupData, type BackupInfo, projectKeyOf, sameProject, Taken, TRY_AGAIN, WindowBackups } from './local/backup';
import { DriveGone } from './cloud/drive';
import { rememberNetworkDir } from './network';
import { FileForbidden, isForbidden, type AccessGate } from './local/access';
import { inBrackets } from './neterror';

// ------------------------------------------------------------------ openings (F8, D-040)

/**
 * One attempt to open another project. When it fails, the app never stays bound to a file whose
 * content isn't the open project (see ProjectStore.restoreAfterFailedOpen). `done`: the project is
 * loaded and bound – an error after that (UI, recent files) no longer undoes anything.
 */
export type OpenAttempt = { project: Project; store: StoreSnapshot; done: boolean; still: () => boolean; locKey: string | null; ended?: boolean };

/** Every opening has a number: only the latest one may load or bind anything (F8). */
export class OpenAttempts {
  private gen = 0;
  /** The latest opening. */
  private cur: OpenAttempt | null = null;

  constructor(private readonly d: { project(): Project; store: Pick<ProjectStore, 'snapshot' | 'restoreAfterFailedOpen' | 'locKey'> }) {}

  begin(): OpenAttempt {
    const gen = ++this.gen;
    const o: OpenAttempt = { project: this.d.project(), store: this.d.store.snapshot(), done: false, still: () => gen === this.gen, locKey: this.d.store.locKey };
    this.cur = o;
    this.notify();
    return o;
  }

  /** The project shown now. */
  shown(): Project {
    return this.d.project();
  }

  /** The project shown is still the one open when `o` began (or was renewed). */
  shows(o: OpenAttempt): boolean {
    return this.d.project() === o.project;
  }

  /** The open project's state taken again (it was saved and left meanwhile, #229) – what a failure restores. */
  renew(o: OpenAttempt) {
    if (!o.still()) return;
    o.project = this.d.project();
    o.store = this.d.store.snapshot();
    o.locKey = this.d.store.locKey;
  }

  fail(o: OpenAttempt) {
    o.ended = true;
    // Overtaken by a newer opening: that one owns the project and the store now – nothing to undo.
    if (!o.done && o.still()) this.d.store.restoreAfterFailedOpen(o.store, this.d.project() !== o.project);
  }

  /** How many openings began (or were superseded) so far. */
  get generation(): number {
    return this.gen;
  }

  /**
   * The latest opening bound the store to another location while the previous project is still shown
   * (#36): nothing may be written as that location's backup now – the state settles when the project
   * is loaded or the opening fails.
   */
  midSwitch(): boolean {
    const o = this.cur;
    if (!o || o.done || o.ended || !o.still()) return false;
    return this.d.project() === o.project && this.d.store.locKey !== o.locKey;
  }

  /** An opening that ended because a newer one took over: quiet (no message). */
  overtaken(o: OpenAttempt, e?: unknown): boolean {
    return e instanceof StaleOpen || !o.still();
  }

  /** The project open now is the choice (Hub „continue“): an opening still running ends without loading. */
  supersede() {
    this.gen++;
    this.notify();
  }

  private next: (() => void)[] = [];
  /** `fn` runs once when the next opening begins (or the open project is chosen) – the current one is overtaken then. */
  onNext(fn: () => void): () => void {
    this.next.push(fn);
    return () => {
      this.next = this.next.filter((f) => f !== fn);
    };
  }

  private notify() {
    const fns = this.next;
    this.next = [];
    for (const fn of fns) fn();
  }

  /** Still the latest opening since now (Save as: another project opened meanwhile is never bound to the copy). */
  stillFn(): () => boolean {
    const gen = this.gen;
    return () => gen === this.gen;
  }
}

// ------------------------------------------------------------------ the window's backup (D-073)

export interface BackupWriterHost {
  backups: Pick<WindowBackups, 'write'> & Partial<Pick<WindowBackups, 'keepAndLeave' | 'writeNow' | 'soon' | 'id' | 'log' | 'supported'>>;
  store: Pick<ProjectStore, 'readOnly' | 'lockReadOnly' | 'newer' | 'pending' | 'loc' | 'name' | 'driveAccount'> & Partial<Pick<ProjectStore, 'baseMark' | 'error' | 'goneUnchanged'>>;
  /** The open project with what is typed in the editor (currentProject). */
  project(): Project;
  /** The open project object (state.project). */
  shown(): Project;
  dirty(): boolean;
  isGuest(): boolean;
  /** The colleague's project the shown content is (joined now) – never the one just being opened (D-204). */
  guestPid(): string | null | undefined;
  /** The account the open project belongs to as a colleague's (D-204); null / missing = not one. */
  copyOwner?(): string | null;
  /** … and it is that account's own (#831). */
  ownCopy?(): boolean;
  /** The shared project without a file now holds this content (F6b). */
  noteFile(key: string, content: string): void;
  /**
   * Work that is nowhere else could not be backed up (said once): 'unsaved' – a project without a file; 'failed' –
   * changes that could not be saved into their file either (#652). Never for a saved project.
   */
  quotaFull(what: Unkept): void;
  attempts: Pick<OpenAttempts, 'midSwitch' | 'generation'>;
  timers?: { set(fn: () => void, ms: number): number; clear(id: number): void };
  /** A colleague's project shown: changes made here aren't all in the device's queue of edits (#720). */
  unsent?(): boolean;
  /** ms (tests). */
  now?(): number;
}

/** Writing on without a pause (#720): what was typed is in the backup after this long at the latest … */
export const BACKUP_LIMIT_MS = 5000;
/** Closing the window waits for its backup at most this long (#765). */
const SETTLE_MS = 10_000;
/** … or, where storing it takes long (a big project), after this many times as long, up to BACKUP_LIMIT_MAX_MS. */
const COST_TIMES = 50;
export const BACKUP_LIMIT_MAX_MS = 20_000;
/** The journal of the backup (#826, D-271): so long after a change, and so often while the user writes on. */
export const LOG_MS = 500;
/** … less often where it takes long: never more than a twenty-fifth of the time. */
const LOG_COST_TIMES = 25;
/** Stored between two keys, not under one: this long after the last change – waited for at most CALM_WAIT_MS. */
const CALM_MS = 50;
const CALM_WAIT_MS = 1500;
const SOON_MS = 200;

export type Unkept = 'unsaved' | 'failed';

/** What is not backed up and what to do (#652). */
export const unkeptMessage = (what: Unkept): string =>
  what === 'failed'
    ? 'Poslední změny se nepodařilo uložit do projektu ani zálohovat v tomto zařízení (úložiště je plné nebo nedostupné). Nezavírejte aplikaci a uložte projekt jinam přes Soubor → Uložit jako, jinak se změny ztratí.'
    : 'Projekt se nepodařilo zálohovat v tomto zařízení (úložiště je plné nebo nedostupné) a není nikde uložený. Uložte ho přes Soubor → Uložit jako – při neočekávaném ukončení by se jinak ztratil.';

/**
 * Which backup this is: new with every project loaded (a downloaded file opened, a failed opening …),
 * kept only by restoring the backup itself – content from elsewhere is never taken for what this
 * backup held (like a file at another path: a copy, never a replay over the shared project).
 */
const newBackupId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** A copy of the open project in the app's local storage (in case the app is closed mid-edit). */
export class BackupWriter {
  id = newBackupId();
  /** What the backup holds as this window knows it (restored / written last). */
  held: { loc: string; content: string } | null = null;
  /** The sample shown at startup, never touched: not backed up (it would end up as a backup to restore). */
  showingSample = false;
  /** The browser storage was full: said once (until a backup fits again). */
  private quotaWarned = false;
  /** The last backup could not hold the content of the project shown (#652). */
  private unkept = false;
  /** The last backup says the file of the project shown is gone, nothing else is unsaved (#841). */
  private gone = false;
  /** … or what was written in it since is in no file either: the backup never gives way to the next project's. */
  private stays = false;
  /** It is being left as it is, the window goes on in another one. */
  left: Promise<unknown> | null = null;
  private noteGone(data: BackupData) {
    this.gone = !!data.gone;
    this.stays = this.gone || (this.stays && !!data.pending);
  }
  /** `pending` as written into the backup last. */
  private writtenPending = false;
  /** What the last backup was made of (`mark`). */
  private written = '';
  private timer = 0;
  /** Held while a backup is being restored (nothing written until it is adopted or let go – #68). */
  private holds = 0;
  /** A write was skipped while held: done once released. */
  private skipped = false;
  private readonly timers: NonNullable<BackupWriterHost['timers']>;

  constructor(private readonly h: BackupWriterHost) {
    this.timers = h.timers ?? { set: (fn, ms) => setTimeout(fn, ms) as unknown as number, clear: (id) => clearTimeout(id) };
  }

  /**
   * An own shared project without a file (web without Drive): the backup is where it lives (F6b, D-066),
   * so the shared project tells by content what changed since – `backup:<pid>`, like a file's location.
   */
  key(): string | null {
    const pid = this.h.shown().share?.pid;
    return this.h.store.loc.kind === 'memory' && pid && !this.h.isGuest() ? `backup:${pid}:${this.id}` : null;
  }

  /** What the backup holds, while it still is this project's backup (for the shared project). */
  file(): { loc: string; content: string } | null {
    return this.held && this.held.loc === this.key() ? this.held : null;
  }

  schedule() {
    this.timers.clear(this.timer);
    this.timer = this.timers.set(() => void this.write(), 1500);
  }

  cancel() {
    this.timers.clear(this.timer);
    this.timers.clear(this.logTimer);
    this.logTimer = 0;
    this.untimed();
  }

  /** The journal beside the backup (#826): written this soon after a change, and again while the user writes on. */
  private logTimer = 0;
  private logCost = 0;
  private loggedPending = false;
  /** A change made since the journal was written last. */
  private logDue = false;
  /** When the journal asked for a whole backup last. */
  private askedAt = -Infinity;
  private logSoon() {
    this.logDue = true;
    if (this.logTimer || !this.h.backups.log) return;
    this.logTimer = this.timers.set(() => {
      this.logTimer = 0;
      this.log();
    }, Math.min(BACKUP_LIMIT_MAX_MS, Math.max(LOG_MS, this.logCost * LOG_COST_TIMES)));
  }
  private log() {
    const h = this.h;
    // (Held or switching: the write asked for then has it.)
    if (!this.logDue || this.blocked() || h.attempts.midSwitch()) return;
    this.logDue = false;
    const began = this.now();
    const { data, pending } = this.content();
    this.loggedPending = pending;
    const done = h.backups.log!(data);
    this.logCost = this.now() - began;
    if (done || began - this.askedAt < BACKUP_LIMIT_MS) return;
    this.askedAt = began;
    void this.write();
  }

  /** Own changes so far / those the device holds (a change is only what the user did here, never what was opened). */
  private changes = 0;
  private loadedAt = 0;
  private stored = 0;
  /** The first change no write has taken yet, 0 = none; the timer of the limit; the last change. */
  private since = 0;
  private limitTimer = 0;
  private changedAt = 0;
  /** How long the last write took. */
  private cost = 0;
  /** The change a big project's content is being stored with (`writeNow`). */
  private storing = -1;
  private now(): number {
    return this.h.now ? this.h.now() : performance.now();
  }

  /** The user changed something: in the backup within the limit, however long they write on (#720). */
  changed() {
    this.changes++;
    this.changedAt = this.now();
    this.logSoon();
    if (this.since) return;
    this.since = this.changedAt || 1;
    this.limitTimer = this.timers.set(() => this.limit(), Math.min(BACKUP_LIMIT_MAX_MS, Math.max(BACKUP_LIMIT_MS, this.cost * COST_TIMES)));
    this.limitAt = 0;
  }
  /** The user changed the project shown since it was loaded. */
  get touched(): boolean {
    return this.changes !== this.loadedAt;
  }
  private limitAt = 0;
  private limit() {
    const now = this.now();
    this.limitAt ||= now;
    const calm = now - this.changedAt;
    if (calm < CALM_MS && now - this.limitAt < CALM_WAIT_MS) {
      this.limitTimer = this.timers.set(() => this.limit(), CALM_MS - calm);
      return;
    }
    this.since = 0;
    void this.write();
  }
  /** The content is being taken: the limit counts from the next change. */
  private untimed() {
    this.timers.clear(this.limitTimer);
    this.since = 0;
  }

  /**
   * The tab is being hidden or closed (#720): what the user changed goes into the backup in this very step. True = all
   * of it is on the device; false = not (yet) – a big project's is on its way.
   */
  writeNow(): boolean {
    if (this.stored === this.changes) return true;
    if (this.storing === this.changes) return false;
    const h = this.h;
    if (!h.backups.writeNow || this.blocked() || h.attempts.midSwitch()) return false;
    const at = this.changes;
    const mark = this.mark();
    const { data, key, pending } = this.content();
    const w = h.backups.writeNow(data);
    if (w.r === 'off') return false;
    this.timers.clear(this.timer);
    this.untimed();
    const id = this.id;
    const kept = () => {
      this.stored = at;
      this.written = mark;
      this.unkept = false;
      this.quotaWarned = false;
      this.writtenPending = pending;
      this.noteGone(data);
      this.noteHeld(key, data.project as Project);
    };
    // Changed again before its row got there: the journal is told from it at once.
    const again = (ok: boolean) => {
      if (!ok || id !== this.id || at === this.changes) return;
      this.logDue = true;
      this.log();
    };
    if (w.r === 'ok') {
      kept();
      void w.done?.then(again);
      if (data.unsent) this.schedule(); // the tab stays: soon they are in the queue, and the backup says so
      return true;
    }
    this.storing = at;
    void w.done.then((ok) => {
      if (this.storing === at) this.storing = -1;
      if (id !== this.id) return;
      if (ok) kept();
      again(ok);
      if (!ok || data.unsent) this.schedule();
    });
    return false;
  }

  /** Nothing is backed up now: a read-only window (D-071) never replaces the backup of the window that edits the project
   * (one locked only by the account keeps its own – what was typed before the change, G4 C7); a newer app's version shown
   * (#128) isn't this app's to keep (own work over one found later, 'found', is); the sample never touched. */
  private blocked(held = this.holds > 0): boolean {
    const { store } = this.h;
    return store.lockReadOnly || store.newer === 'opened' || (this.showingSample && !this.h.dirty()) || held;
  }

  private mark(): string {
    const { store, backups } = this.h;
    return JSON.stringify([this.id, backups.id, this.changes, store.pending, this.h.dirty(), store.loc, !!this.h.unsent?.(), this.h.guestPid() ?? null, !!store.goneUnchanged]);
  }

  /** The window is closing: the backup says how it ended – the changes are saved, or it has them (#765). True = it holds what is shown now. */
  async settle(limit = SETTLE_MS, leaving = false): Promise<boolean> {
    if (this.settled) return true;
    let timer = 0;
    await Promise.race([this.write(leaving), new Promise((r) => (timer = this.timers.set(() => r(null), limit)))]);
    this.timers.clear(timer);
    return this.settled;
  }
  /** The backup holds what is shown now. */
  get settled(): boolean {
    return this.written === this.mark();
  }

  /**
   * The project's file is gone and nothing else is unsaved (#841): is all of it in the backup, which stays when the window
   * closes – or goes on with another project (`leaving`; without Web Locks the next project takes its place)?
   */
  async keepsGone(leaving = false): Promise<boolean> {
    return !(leaving && this.h.backups.supported === false) && (await this.settle(SETTLE_MS, leaving));
  }

  /** In the backup it is told as work that is in no file. */
  private get unsaved(): boolean {
    return this.h.store.pending || !!this.h.store.goneUnchanged;
  }

  /** What the backup is to hold now. */
  private content() {
    const h = this.h;
    const project = h.project();
    const pending = this.unsaved;
    // Taken with the content: the version of the local file it was made from (#490).
    const base = h.store.loc.kind === 'local' ? h.store.baseMark?.() : undefined;
    const held = project.share || h.guestPid() ? heldNow.of?.() : null; // (#742)
    const data: BackupData = {
      project,
      loc: h.store.loc,
      name: h.store.name,
      dirty: h.dirty(),
      guestPid: h.guestPid() ?? null,
      // A colleague's project (also after its session or sharing ended) is its account's only (D-204).
      ...(h.store.loc.kind === 'memory' && h.copyOwner?.() ? { owner: h.copyOwner(), ...(h.ownCopy?.() ? { own: true } : {}) } : {}),
      ...(h.store.loc.kind === 'drive' ? { uid: h.store.driveAccount } : {}),
      backupId: this.id,
      at: Date.now(),
      pending,
      ...(h.store.goneUnchanged ? { gone: true as const } : {}),
      ...(base ? { base } : {}),
      ...(held ? { held } : {}),
      ...(this.changes !== this.loadedAt && h.unsent?.() ? { unsent: true } : {}),
    };
    return { data, key: this.key(), pending };
  }

  /** For a shared project without a file, the backup now holds this content (the same project still). */
  private noteHeld(key: string | null, project: Project): boolean {
    if (!key || key !== this.key()) return false;
    const content = projectJson(project);
    this.held = { loc: key, content };
    void recordWrote(key, content);
    this.h.noteFile(key, content);
    return true;
  }

  /** Saved (or failed): the backup tells whether it holds changes not yet in the file (D-073). */
  storeChanged() {
    if (this.unsaved !== this.writtenPending || !!this.h.store.goneUnchanged !== this.gone) this.schedule();
    if (this.unsaved !== this.loggedPending) this.logSoon(); // (saved: the changes from now on are made from another version of the file)
    this.tellUnkept();
  }

  /**
   * Not backed up (#652): said once, and only while the work is nowhere else. A project with a file is being saved
   * at that moment – said only when saving fails too; a joined project is in its account's shared copy.
   */
  private tellUnkept() {
    const h = this.h;
    if (!this.unkept || this.quotaWarned) return;
    const what: Unkept | null =
      h.store.loc.kind !== 'memory' ? (h.store.pending && h.store.error ? 'failed' : null)
      : !(h.guestPid() && h.isGuest()) && (h.dirty() || this.key()) ? 'unsaved' // (waiting to be joined, it is nowhere else)
      : null;
    if (!what) return;
    this.quotaWarned = true;
    h.quotaFull(what);
  }

  /** The backup of a colleague's project as it is now (D-204); null = nothing to keep (a newer app's version). */
  private guestData(owner: string, guestPid: string | null): (BackupData & { project: Project }) | null {
    const h = this.h;
    if (h.store.newer === 'opened') return null;
    // Taken at once: another project is loaded right after.
    const project = JSON.parse(JSON.stringify(h.project())) as Project;
    return { project, loc: { kind: 'memory' }, name: h.store.name, dirty: h.dirty(), guestPid, owner, ...(h.ownCopy?.() ? { own: true } : {}), backupId: this.id, at: Date.now(), pending: false };
  }

  /**
   * Can what is shown be kept for its account when it signs out (D-204)? Written now; false = no room (the user
   * saves it elsewhere first). No room in the window's backup: among the account's copies on this device.
   */
  async canKeep(owner: string): Promise<boolean> {
    const data = this.guestData(owner, null);
    if (!data || (await this.h.backups.write(data)) === 'ok') return true;
    return this.keepCopy(data, owner, null);
  }

  /** The project's content downloaded as a file last (web „Uložit jako“) – the window still shows it without a file of its own. */
  private taken: string | null = null;
  /** The user agreed to close it kept only in that file. */
  private mayGo = false;
  private contentNow(): string {
    const { rev: _rev, share: _share, ...rest } = this.h.project();
    return JSON.stringify(rest);
  }
  downloaded() {
    this.taken = this.contentNow();
  }

  /**
   * May the colleague's project shown be closed when its account signs out (D-204)? 'full' = it can't be kept on
   * this device and isn't saved elsewhere as it is now. Downloaded and unchanged since: the user decides (`ask`).
   */
  async mayClose(owner: string, ask: () => Promise<boolean>): Promise<'yes' | 'no' | 'full'> {
    this.mayGo = false;
    if (await this.canKeep(owner)) return 'yes';
    const id = this.id;
    const same = () => this.id === id && this.taken !== null && this.taken === this.contentNow();
    if (!same()) return 'full';
    if (!(await ask())) return 'no';
    if (!same()) return 'full'; // changed while asked
    this.mayGo = true;
    return 'yes';
  }

  /** The copy stored by `keepCopy` last: the same content is not stored twice (canKeep, then keepForAccount). */
  private keptCopy: { owner: string; content: string } | null = null;
  private async keepCopy(data: BackupData & { project: Project }, owner: string, pid: string | null): Promise<boolean> {
    const p = data.project;
    delete p.share;
    const content = JSON.stringify(p);
    if (this.keptCopy?.owner === owner && this.keptCopy.content === content) return true;
    const title = sanitizeName(data.name || p.meta.title || 'Sdílený projekt');
    if ((await addProjectCopy({ uid: owner, pid, title, content, guest: true })) === null) return false;
    this.keptCopy = { owner, content };
    return true;
  }

  /**
   * The colleague's project shown is being closed – its account signed out (D-204). Its content is taken now
   * (synchronously) and kept for that account: in this window's backup, which the window then leaves; no room
   * there – a joined project (`guestPid`) is in the account's shared copy on this device (`stored`), any other
   * goes among its copies in the device's storage. False = kept nowhere; 'file' = only in the downloaded file, as
   * the user agreed (`mayClose`).
   */
  keepForAccount(owner: string, guestPid: string | null, stored: Promise<boolean> = Promise.resolve(false)): Promise<boolean | 'file'> {
    this.cancel();
    const agreed = this.mayGo && this.taken === this.contentNow();
    const data = this.guestData(owner, guestPid);
    return (async () => {
      // A newer app's version (nothing written here): the backup it came from stays as it is, the window leaves it.
      // Joined, but not stored in the shared copy: a copy of its own – joining the project would replace it.
      const joined = guestPid ? stored.catch(() => false) : Promise.resolve(false);
      const ownPid = data?.own && data.project.share?.pid;
      const kept = await this.h.backups.keepAndLeave?.(
        data && (ownPid ? stored.catch(() => false).then((ok) => (ok ? { ...data, ownPid } : data)) : joined.then((ok) => (ok ? data : { ...data, guestPid: null }))),
      );
      if (!data || kept === 'ok' || (await joined)) return true;
      return (await this.keepCopy(data, owner, guestPid)) || (agreed && 'file');
    })();
  }

  /** Another project loaded: another backup (and never the sample's). */
  projectLoaded() {
    // All there is of the one before (#841), also when a file is at its place again: its backup stays as it is, offered
    // on the Projects page (`bringBack`, `dropGone` weigh it).
    this.left = this.stays ? (this.h.backups.keepAndLeave?.(null) ?? null) : null;
    this.gone = this.stays = false;
    this.held = null;
    this.unkept = false;
    this.quotaWarned = false;
    this.taken = null;
    this.mayGo = false;
    this.untimed();
    this.timers.clear(this.logTimer);
    this.logTimer = 0;
    this.logDue = false;
    this.logCost = 0;
    this.loggedPending = false;
    this.stored = this.loadedAt = this.changes;
    this.storing = -1;
    this.id = newBackupId();
    this.showingSample = false;
    this.timers.clear(this.soonTimer);
    this.soonTimer = this.timers.set(() => this.soon(this.id), SOON_MS);
  }

  /** A big project just opened: its backup is ready for the first changes before the user makes them (#759). */
  private soonTimer = 0;
  private soon(id: string) {
    const p = this.h.shown();
    // (A shared project without a file, maybe still waiting to be joined, isn't written any sooner than it was.)
    if (id !== this.id || (p.share && this.h.store.loc.kind === 'memory') || !this.h.backups.soon?.(p)) return;
    if (!this.blocked() && !this.h.attempts.midSwitch()) void this.write();
    else if (this.holds) this.soonTimer = this.timers.set(() => this.soon(id), SOON_MS);
  }

  /** The backup is where a shared project without a file lives: the same backup again (its id), and what it holds is known (F6b). */
  continueFrom(data: BackupData) {
    if (typeof data.backupId === 'string' && /^[a-z0-9]{1,40}$/.test(data.backupId)) this.id = data.backupId;
    const key = this.key();
    this.held = key ? { loc: key, content: JSON.stringify(data.project) } : null;
  }

  /**
   * Nothing is written until the returned function is called: the window's backup may be the one being
   * restored (a reload) or about to be adopted – a write meanwhile would replace it (#68).
   */
  hold(): () => void {
    this.holds++;
    this.timers.clear(this.timer);
    let done = false;
    return () => {
      if (done) return;
      done = true;
      this.holds--;
      if (this.holds === 0 && this.skipped) {
        this.skipped = false;
        this.schedule();
      }
    };
  }

  /**
   * Writes the backup. True only when it now holds the shown content as the backup of a shared project
   * without a file (its location, F6b) – what `saveCurrent` means for such a project (#31). `leaving`: another backup is
   * held to be opened next – this project's own is written before that (#841).
   */
  async write(leaving = false): Promise<boolean> {
    const h = this.h;
    if (this.blocked(leaving ? false : undefined)) {
      if (this.holds) this.skipped = true;
      return false;
    }
    // #36: an opening bound the store elsewhere while the previous project is still shown – never
    // written as that location's backup; tried again (loading or a failed opening settles it).
    if (h.attempts.midSwitch()) {
      this.schedule();
      return false;
    }
    const gen = h.attempts.generation;
    const id = this.id;
    const began = this.now();
    const at = this.changes;
    this.untimed();
    const mark = this.mark();
    const { data, key, pending } = this.content();
    const r = await h.backups.write(data);
    this.cost = this.now() - began;
    if (r === 'ok' && id === this.id) this.stored = Math.max(this.stored, at);
    // (Changed while it was written: the journal of that moment may be told from what has just been replaced.)
    if (id === this.id && at !== this.changes) this.logSoon();
    // Another project loaded meanwhile: nothing is said (or taken back) about it.
    if (id === this.id && r !== 'off') {
      this.unkept = r === 'quota';
      // Its place says „pending“: written again once saved.
      if (r === 'quota') this.writtenPending = pending;
      if (r === 'quota') this.tellUnkept();
      else this.quotaWarned = false;
    }
    if (r !== 'ok') return false;
    this.written = mark;
    if (id === this.id) this.noteGone(data);
    // Another project opened while writing: what it has written (or not) is its own.
    if (gen === h.attempts.generation) this.writtenPending = pending;
    // Stored: for a shared project without a file, the backup now holds this content (the same project still).
    return this.noteHeld(key, data.project as Project) && gen === h.attempts.generation;
  }
}

// ------------------------------------------------------------------ opening projects

/** The file was opened, its backup holds changes that aren't in it – kept on the start page (D-073, #66). */
export function keptNote(title: string): string {
  return `Záloha projektu „${title || 'Bez názvu'}“ obsahuje změny, které nejsou v souboru. Otevřel jsem soubor. Zálohu můžete otevřít jako neuložený projekt, stáhnout, nebo nechat na úvodní stránce.`;
}

/** The project was opened without its last changes – they could not be backed up (#652). */
export function lostNote(title: string): string {
  return `Projekt „${title || 'Bez názvu'}“ jsem otevřel tak, jak byl naposledy uložený. Záloha změn, které se před ukončením ještě neuložily, chybí – zkontrolujte poslední úpravy.`;
}

/** A backup whose content is missing (#652). */
export const contentMissing = (why: 'place' | 'gone' | 'unread'): string =>
  why === 'unread' ? 'Obsah zálohy teď nejde z úložiště tohoto zařízení přečíst. Zkuste to za chvíli znovu.' : 'Obsah zálohy v tomto zařízení už není.';

/** The last changes from the backup went on into the project (#720). */
export function aheadNote(title: string, older = false): string {
  if (older) return `Poslední změny projektu „${title || 'Bez názvu'}“ se před zavřením nestihly uložit celé. Doplnil jsem, co je v záloze – zkontrolujte poslední úpravy.`;
  return `Poslední změny projektu „${title || 'Bez názvu'}“ se před zavřením nestihly uložit. Doplnil jsem je ze zálohy.`;
}

/** What is said beside it when the backup holds the state before the last one (#720). */
export const OLDER_NOTE = ' Úplně poslední změny v záloze chybí, zkontrolujte poslední úpravy.';

/** A colleague's project whose last changes may not have got into the queue: its shared version is shown soon (#720). */
export function copiedNote(title: string, kept = true): string {
  if (!kept) return `Poslední změny ve sdíleném projektu „${title || 'Bez názvu'}“ se před zavřením možná nestihly připravit k odeslání a v zařízení není místo na jejich kopii. Otevřel jsem je jako neuložený projekt – uložte ho přes Soubor → Uložit jako.`;
  return `Poslední změny ve sdíleném projektu „${title || 'Bez názvu'}“ se před zavřením možná nestihly připravit k odeslání. Verzi s nimi najdete na stránce Projekty jako kopii.`;
}

/** Of a colleague's project loaded again that is not joined to any sharing (#767). */
export const UNJOINED = 'Projekt není připojený ke sdílení – co do něj napíšete, se kolegům neodešle. Uložte si ho přes Soubor → Uložit jako.';

/** A backup opened with its content: of a colleague's project without a sharing to join, not a file (#767). */
export const neverJoined = (o: { used: boolean; data: BackupData }): boolean => o.used && !!o.data.owner && !o.data.guestPid && !o.data.own && (o.data.loc?.kind ?? 'memory') === 'memory';

/** Written into a colleague's project shown before it was joined to its sharing: the shared version took its place (#767). */
export const unjoinedCopyNote = (title: string): string =>
  `Do sdíleného projektu „${title || 'Bez názvu'}“ jste psali, když zrovna nebyl připojený ke sdílení. Kolegům se to neodeslalo. Verzi s těmito úpravami najdete na stránce Projekty jako kopii.`;

/** What stays said once the shared version of a colleague's project takes the place of its backup (#720); null = nothing. */
export function sharedTell(o: Pick<BackupOpen, 'detached' | 'copied' | 'older'>, title: string): string | null {
  if (o.detached || o.copied === false) return null; // not joined
  return o.copied ? copiedNote(title) + (o.older ? OLDER_NOTE : '') : o.older ? OLDER_NOTE.trim() : null;
}

/**
 * The backup goes on from exactly what the project holds (#720): made over this very save, or over one that comes from
 * it (its own save cut off by the closing). A shared project isn't: its shared copy has the changes, put in twice they could double.
 */
export function goesOn(file: Project, backup: Project): boolean {
  if (file.share || backup.share || !file.rev || !backup.rev) return false;
  if (file.rev.id || backup.rev.id) return file.rev.id === backup.rev.id || follows(file, backup);
  return file.rev.version === backup.rev.version && file.rev.updatedAt === backup.rev.updatedAt;
}

/** What a backup's unsaved changes are to the content of its file: `kept` – not put into it, `lost` – not there. */
type Weighed = { kept: boolean; lost: boolean; /** Not a project. */ damaged?: true; /** The project with them, when they only wait to be saved into it. */ ahead: Project | null };

/**
 * The one place that decides it, however the project is opened (D-073, D-256, D-263). `content`: the file as it is. A
 * file on the computer may be changed by any program: the backup goes on from it only when it names exactly this content (#826).
 */
export function weigh(data: BackupData, file: Project, content: string): Weighed {
  if (!data.pending) return { kept: false, lost: false, ahead: null };
  // Its content can't be read now: kept for later. Not there at all: said.
  if (!data.project) return { kept: data.missing === 'unread', lost: data.missing !== 'unread', ahead: null };
  try {
    const own = normalizeProject(data.project);
    const kept = !sameContent(file, own);
    return { kept, lost: false, ahead: kept && goesOn(file, own) && (data.loc?.kind === 'drive' || (data.loc?.kind === 'local' && data.base === contentMark(content))) ? own : null };
  } catch {
    return { kept: true, lost: false, damaged: true, ahead: null };
  }
}

/** Everything in the backup is in the file (`content`) too. */
function holdsAll(content: string, data: BackupData): boolean {
  try {
    return sameContent(normalizeProject(JSON.parse(content)), normalizeProject(data.project));
  } catch {
    return false;
  }
}

/** What to say about the changes of a backup whose file was opened; null = nothing. */
function fileNote(o: { kept?: boolean; lost?: boolean; ahead?: unknown; older?: boolean }, title: string): string | null {
  return (
    o.kept ? keptNote(title) + (o.older ? OLDER_NOTE : '')
    : o.lost ? lostNote(title)
    : o.ahead ? aheadNote(title, o.older)
    : o.older ? lostNote(title)
    : null
  );
}

/** Said right after a project was opened (#739): its changes came from a backup, or `backup` with them waits for a decision. */
export type OpenedNote = { text: string; backup?: { id: string; at: number }; stay?: boolean };

/** A colleague's project shown while a closed window's backup of it may have changes that were never sent (#739). */
export const sharedKeptNote = (title: string): string =>
  `Záloha sdíleného projektu „${title || 'Bez názvu'}“ obsahuje změny, které se před zavřením možná nestihly připravit k odeslání. Zálohu můžete otevřít jako neuložený projekt, stáhnout, nebo nechat na úvodní stránce.`;

/** How the window ended isn't said: often it was closed as usual (a project saved nowhere, an access taken away – #819). */
export function restoreMessage(t: Taken): string {
  return t.info.locKey
    ? `Obnovena záloha projektu „${t.info.title || 'Bez názvu'}“.`
    : 'Obnovena záloha. Projekt zatím není uložený – uložte ho přes Soubor → Uložit jako.';
}

/** What is told once a colleague's project could not be joined (#739), beside a message still waiting; saved somewhere meanwhile = only that one. */
export function unjoinedNote<T extends { text: string; stay?: boolean }>(waits: T | null, advice: string, saved: boolean): T | { text: string } | null {
  if (saved) return waits;
  return waits ? { ...waits, text: `${advice} ${waits.text}` } : { text: advice };
}

/**
 * A backup opened: `used` – its content (not the file's); `kept` – the file was opened, but the backup
 * holds changes that aren't in it (saving had failed), so the backup is kept (abandoned, in the Hub) –
 * never replaced by the file's content (D-073).
 */
export type BackupOpen = { r: boolean | 'stale'; used: boolean; kept: boolean; detached?: Detached | null; why?: string; /** Opened from its file, its last changes were not backed up (#652). */ lost?: boolean; /** … and its last changes put into it from the backup (#720). */ ahead?: true; /** The content of its file, when that was opened. */ file?: string; /** The backup lacks the very last changes (#720). */ older?: true; /** A colleague's project: kept as a copy too (#720); false = no room for it: opened unsaved, not joined. */ copied?: boolean };

/** How a backup is opened. */
export interface BackupOpenOpts {
  /**
   * Its file is not read: 'access' – access to it was not confirmed (#115); 'differs' – the user chose the
   * backup's content over its file (#66); 'foreign' – another window may still write it (Web Locks refused,
   * #66). Opened unsaved either way ('differs' / 'foreign' as a copy without its sharing).
   */
  force?: 'access' | 'differs' | 'foreign' | 'large';
  /** Its file's size was confirmed already (above 200 MB, #219): not asked again. */
  sized?: boolean;
  /**
   * The backup holds changes that aren't in its file: 'file' (startup) – the file is opened and the backup kept;
   * 'unsaved' (Hub „Obnovit“, a window without Web Locks) – decided before anything is bound: the backup is
   * opened unsaved, the file untouched (#66).
   */
  onDiffers?: 'file' | 'unsaved';
  /** Opened by the start of the window (D-242), see StartOpen. */
  start?: Pick<StartOpen, 'sending' | 'reading' | 'left'>;
}

/** The project the start of this window is opening (D-242): „Pokračovat“ on the Projects page until it is open. */
export interface StartOpening {
  /** Its backup; null = which project it is isn't known yet. */
  readonly id: string | null;
  readonly title: string;
  readonly kind: BackupInfo['kind'];
  readonly fileName: string;
  readonly guest: boolean;
  /**
   * 'finding' – what was open last is being found out; 'access' – access to its file is being confirmed; 'opening';
   * 'sending' – another window is sending its changes, waited for.
   */
  readonly phase: 'finding' | 'access' | 'opening' | 'sending';
  /** „Pokračovat v psaní“ was chosen meanwhile: the project is shown as soon as it is open. */
  readonly go: boolean;
}
const FINDING: StartOpening = { id: null, title: '', kind: 'memory', fileName: '', guest: false, phase: 'finding', go: false };

/**
 * Why a backup of a Drive project was opened unsaved instead of written into its file (D-077): the file
 * holds no project, this device's storage can't be read (unsent changes could be replaced), or the file
 * is gone from Drive (deleted, in the trash).
 */
export type Detached = 'damaged' | 'device' | 'gone' | 'account' | 'discarded' | 'access' | 'differs' | 'foreign' | 'large';

/** `canConfirm`: access can be confirmed here (desktop, #115) – iPadOS and Android can't. `noCloud`: this build has none (#668). */
export function detachedMessage(why: Detached, title: string, canConfirm = true, noCloud = false, shared = false): string {
  const name = title || 'Bez názvu';
  if (why === 'differs' && shared) {
    return `Zálohu sdíleného projektu „${name}“ jsem otevřel jako neuložený projekt – sdílený projekt zůstal beze změny. Uložte ji přes Soubor → Uložit jako (jinak se její změny při otevření jiného projektu ztratí).`;
  }
  if (why === 'account' && noCloud) {
    return `Zálohu projektu „${name}“ z Google Disku jsem otevřel jako neuložený projekt – na Disk se nic nezapíše. Uložte ji přes Soubor → Uložit jako. ${NO_CLOUD}`;
  }
  if (why === 'large') {
    return `Soubor projektu „${name}“ je větší než 200 MB a jeho otevření jste zrušili. Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapsalo. Uložte ji přes Soubor → Uložit jako (jinak se její změny při otevření jiného projektu ztratí).`;
  }
  if (why === 'foreign') {
    return `Poslední záloha (projekt „${name}“) se změnila před chvílí a může ji ještě používat jiné otevřené okno aplikace. Otevřel jsem ji jako neuložený projekt – do souboru se nic nezapsalo. Zavřete ostatní okna aplikace a uložte ji přes Soubor → Uložit jako.`;
  }
  if (why === 'differs') {
    return `Záloha projektu „${name}“ obsahuje změny, které nejsou v souboru. Otevřel jsem ji jako neuložený projekt – soubor zůstal beze změny. Uložte ji přes Soubor → Uložit jako (jinak se její změny při otevření jiného projektu ztratí).`;
  }
  if (why === 'access' && !canConfirm) {
    return `Aplikace nemá přístup k souboru projektu „${name}“. Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapsalo. Uložte ji přes Soubor → Uložit jako (jinak se její změny při otevření jiného projektu ztratí).`;
  }
  if (why === 'access') {
    return `Soubor projektu „${name}“ je mimo složky Dokumenty, Plocha a Stažené soubory a přístup k němu nebyl potvrzen. Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapsalo. Uložte ji přes Soubor → Uložit jako (jinak se její změny při otevření jiného projektu ztratí).`;
  }
  if (why === 'device') {
    return `Projekt „${name}“ z Google Disku teď nejde bezpečně otevřít: úložiště v zařízení nejde přečíst a mohly by se přepsat neodeslané změny. Otevřel jsem poslední zálohu jako neuložený projekt – na Disk se nic nezapíše. Uložte ji přes Soubor → Uložit jako; dokud ji neuložíte, je jen v tomto okně a v záloze.`;
  }
  if (why === 'account') {
    return `Záloha projektu „${name}“ z Google Disku patří jinému účtu, než je teď přihlášený (nebo nejste přihlášení). Otevřel jsem ji jako neuložený projekt – na Disk ani do kopie toho účtu se nic nezapíše. Uložte ji přes Soubor → Uložit jako, nebo se přihlaste tím účtem a projekt otevřete z Hubu.`;
  }
  if (why === 'discarded') {
    return `Neodeslané změny projektu „${name}“ do poškozeného souboru na Google Disku jste zahodili. Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapíše. Uložte ji přes Soubor → Uložit jako, nebo ji zavřete.`;
  }
  if (why === 'gone') {
    return `Soubor projektu „${name}“ na Google Disku nejde najít (byl smazán, je v koši, nebo k němu tento účet nemá přístup). Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapíše. Uložte ji přes Soubor → Uložit jako.`;
  }
  return `Soubor projektu „${name}“ na Google Disku není platný projekt (je poškozený nebo ho změnil jiný program). Otevřel jsem poslední zálohu jako neuložený projekt – do souboru se nic nezapíše. Uložte ji přes Soubor → Uložit jako.`;
}

/**
 * Uložit jako of a colleague's shared project (G4 #229, #234): the step run once the folder is chosen – leaves
 * the session and drops the sharing before the copy is made. Only while that very session is still open and
 * the Save as still the latest action (`still`); otherwise nothing is left or changed (StaleOpen: quiet).
 * Undefined when not a guest now.
 */
export function guestSaveAsStep(h: { guestPid(): string | null; still(): boolean; leave(): Promise<void>; dropShare(): void }): (() => Promise<void>) | undefined {
  const pid = h.guestPid();
  if (!pid) return undefined;
  return async () => {
    if (!h.still() || h.guestPid() !== pid) throw new StaleOpen();
    await h.leave();
    h.dropShare();
  };
}

/**
 * Uložit jako (D-204): only a window that got a file of its own (desktop, Google Drive) shows the user's own
 * project from then on. In a browser it is a downloaded copy – a colleague's project stays its account's. Cancelled
 * or failed (thrown on), or another project opened meanwhile: nothing changes. True = saved.
 */
export async function saveAsStep(h: { save(): Promise<boolean>; still(): boolean; locKey(): string | null; ownFile(): void; downloaded(): void }): Promise<boolean> {
  if (!(await h.save()) || !h.still()) return false;
  if (h.locKey()) h.ownFile();
  else h.downloaded();
  return true;
}

/** What leaving the open project (before another one is opened) needs. */
export interface LeaveHost {
  store: Pick<ProjectStore, 'pending' | 'error' | 'readOnly' | 'saveCurrent'> & Partial<Pick<ProjectStore, 'goneUnchanged'>>;
  /** The project whose file is gone stays whole in its backup (`keepsGone`); missing = it doesn't. */
  kept?(): Promise<boolean>;
  /** Leaves the live session of a shared project (nothing when none is open). */
  leave(): Promise<void>;
  /** Back to the live session (the switch was cancelled after leaving it). */
  reconnect(): void;
  ask(msg: string): Promise<boolean>;
}

export const unsavedSwitchQuestion = (error: string | null) =>
  `Poslední změny se nepodařilo uložit${error ? ` (${inBrackets(error)})` : ''}. Pokud jiný projekt otevřete, mohou se ztratit – doporučujeme nejdřív Soubor → Uložit jako. Přesto pokračovat?`;

/**
 * Nothing of the project is lost by leaving it or closing its window: saved – or its file is gone, nothing else is unsaved,
 * and its backup holds all of it and stays (#841). False = the user is asked.
 */
export async function savedOrKept(store: LeaveHost['store'], kept: () => Promise<boolean>): Promise<boolean> {
  if (store.pending && !(await store.saveCurrent()) && !store.goneUnchanged) return false;
  return !store.goneUnchanged || kept();
}

/**
 * Saves the open project and leaves its live session before another project is opened. False = stay
 * (a failed save, the user cancelled). Saved again after leaving: collaborators' changes shown while
 * saving are otherwise only in the device's shared copy, not in the owner's file (D-034, #33). Asked at
 * most once (accepted = the save after leaving is still tried, quietly); cancelled after leaving = back
 * to the live session.
 */
export async function saveAndLeave(h: LeaveHost): Promise<boolean> {
  let accepted = false;
  const saved = async () => {
    if (await savedOrKept(h.store, async () => !!(await h.kept?.()))) return true;
    // Accepted already: tried once more quietly (it may work now), never asked again.
    return accepted || (accepted = await h.ask(unsavedSwitchQuestion(h.store.error)));
  };
  if (!(await saved())) return false;
  await h.leave();
  if (await saved()) return true;
  if (!h.store.readOnly) h.reconnect();
  return false;
}

export interface OpenerHost {
  store: ProjectStore;
  backups: Pick<WindowBackups, 'start' | 'take' | 'list'> & Partial<Pick<WindowBackups, 'supported' | 'unopened' | 'leftOpening' | 'speaks' | 'recoverAll' | 'waiting' | 'dropGone' | 'isTold' | 'untold' | 'stillUntold'>>;
  attempts: OpenAttempts;
  writer: BackupWriter;
  /** Loads a project into the app (may fail midway – the editor, the UI). `same` = the open one again: what is written and not sent stays (#761). */
  load(p: Project, same?: boolean): void;
  /** After a project was loaded from somewhere (the UI shown, the live copy reconnected). */
  afterOpen(): void;
  /** Before switching to another project: false = stay (asked, cancelled). `same` = the open one is only loaded again. */
  beforeSwitch(same?: boolean): Promise<boolean>;
  /**
   * An opening ended without replacing the open project (#229): its live session joined again when it
   * was left for nothing (nothing happens when it is still joined).
   */
  rejoin?(): void;
  /** Another project is opened while the restore of the start still waits for a question (#629). */
  startLeft?(): void;
  /** What the start is opening changed (`starting`, D-242). */
  startChanged?(): void;
  setDirty(d: boolean): void;
  /** A colleague's shared project the backup came from (opened once signed in). */
  setPendingShared(pid: string | null): void;
  /** The project just loaded from a backup is a colleague's, opened under this account (D-204; null = not one). */
  setCopyOwner?(uid: string | null, own?: boolean): void;
  /** The project's file on Drive is gone (`drive:<id>`, #831). */
  fileGone?(loc: string): void;
  notify(msg: string): void;
  /** A project is open, this is to be said about the backup of it that waited (#739). */
  opened?(note: OpenedNote): void;
  /** Remembers a file opened from outside the projects folder. */
  addRecent(path: string, name: string): void;
  errMsg(e: unknown): string;
  /** Desktop: access to files outside the permitted folders, confirmed once per run (#115). */
  access?: Pick<AccessGate, 'file'> & Partial<Pick<AccessGate, 'folder'>>;
  /** The project was found under the new name of a rename that was cut off (#765): what is kept by its place goes with it. */
  moved?(from: string, to: string): void;
  /**
   * A script import runs (read, previewed, opened – #536): no other project is opened meanwhile (its preview
   * would replace that one); said like a second import (#521).
   */
  importing?(): boolean;
  /** This build has no cloud (#668). */
  noCloud?: boolean;
}

/** Not opened because access to the file was not confirmed; the backup stays (#115). */
export const ACCESS_KEPT = 'K souboru projektu nebyl potvrzen přístup – nic se neotevřelo. Projekt najdete na úvodní stránce; zkuste ho otevřít znovu a přístup potvrďte.';
/** The same where access can't be confirmed (iPadOS, Android). */
export const ACCESS_KEPT_NO_GATE = 'Aplikace nemá přístup k souboru projektu – nic se neotevřelo. Záloha zůstala na úvodní stránce, kde ji můžete stáhnout.';
/** … and the backup holds only where the project is (#652). */
export const ACCESS_PLACE_NO_GATE = 'Aplikace nemá přístup k souboru projektu – nic se neotevřelo. Soubor zůstal beze změny.';

/** A file's content parsed before anything is switched (#229). */
export type PreparedContent = { kind: 'import'; project: Project; name: string; note: string | null } | { kind: 'project'; project: Project };

/** How the window's backup is taken at startup (WindowBackups.start, D-161). */
export type BackupStart = { abandoned?: boolean; /** A window of the last run (#369): exactly this backup. */ only?: string };

export class ProjectOpener {
  constructor(private readonly h: OpenerHost) {}

  private startNow: StartOpening | null = null;
  /** The project the start of this window is opening (D-242); null = none (any more). */
  get starting(): StartOpening | null {
    return this.startNow;
  }
  /** The project the start is opening (`projectKeyOf`), and who waits until it is known (#739). */
  private startKey: string | null = null;
  private asking: (() => void)[] = [];
  private setStarting(s: StartOpening | null) {
    if (s === this.startNow) return;
    this.startNow = s;
    this.h.startChanged?.();
    if (s && !s.id) return;
    for (const fn of this.asking.splice(0)) fn();
  }
  private startPhase(phase: StartOpening['phase']) {
    if (this.startNow && this.startNow.phase !== phase) this.setStarting({ ...this.startNow, phase });
  }
  /**
   * „Pokračovat v psaní“ while the start is still opening the project (D-242): it goes on and the project is shown once
   * it is open. False = nothing is being opened, what is open now is the choice.
   */
  continueStart(): boolean {
    this.wentOn = this.joins; // the last choice: a card clicked before gives way
    return this.goOnStart();
  }
  private goOnStart(): boolean {
    // A project chosen is open already, only the changes of its backup are being looked for (#739): it is shown in a moment.
    if (!this.startNow) return !!this.finishing?.();
    if (!this.startNow.go) this.setStarting({ ...this.startNow, go: true });
    return true;
  }

  /**
   * The user opens the very project the start is opening (#739): the same as „Pokračovat v psaní“ – its opening goes
   * on, nothing is begun beside it. Which one it is may not be known yet: waited for only when a backup on the device
   * has unsaved changes of it. True = nothing more to do.
   */
  async joinsStart(key: string): Promise<boolean> {
    const n = ++this.joins;
    if (this.startNow && !this.startNow.id) {
      if (!this.h.backups.speaks?.(key, true)) return false;
      const { go } = this.startNow;
      this.goOnStart();
      const gen = this.h.attempts.generation;
      await new Promise<void>((r) => this.asking.push(r));
      if (this.h.attempts.generation !== gen || n !== this.joins) return true; // something else chosen meanwhile
      if (this.startNow && this.wentOn === n) return true; // „Pokračovat“ (with nothing to go on with, the card is opened)
      if (this.startNow && !go && !sameProject(this.startKey, key)) this.setStarting({ ...this.startNow, go });
    }
    return !!this.startNow && sameProject(this.startKey, key) && this.goOnStart();
  }
  private joins = 0;
  private wentOn = -1;
  /** A project is open and its backup is being looked for: is it still the one chosen last? */
  private finishing: (() => boolean) | null = null;

  /**
   * After every opening of a project from its file (`content`, just loaded; #739, D-263): the newest backup of it left by
   * a window that ended is weighed as at the start – its changes go on in the project, or it stays and is told. Without
   * such a backup nothing is waited for and nothing asked. What to say, null = nothing.
   */
  private async bringBack(content: string, still: () => boolean): Promise<OpenedNote | null> {
    const { store, backups, writer, attempts } = this.h;
    const key = store.locKey;
    if (key?.startsWith('local:')) void backups.dropGone?.(key, (d) => holdsAll(content, d)).catch(() => undefined); // (not waited for)
    if (!key || !backups.waiting || !backups.speaks) return null;
    const shown = attempts.shown();
    // (A merge changes the project shown in place: its stamp tells.)
    const stamp = () => JSON.stringify(attempts.shown().rev ?? null);
    const rev = stamp();
    this.finishing = still;
    if (writer.left) await writer.left.catch(() => undefined); // (it may be of this very place)
    if (!backups.speaks(key)) {
      // A window may have ended only now, with its last words in the journal (#826).
      await backups.recoverAll?.();
      if (!still() || !backups.speaks(key)) {
        if (this.finishing === still) this.finishing = null;
        return null;
      }
    }
    // What the window's backup says of the project before is over: it isn't left behind as unsaved (#739).
    await writer.write().catch(() => false);
    if (!still()) {
      if (this.finishing === still) this.finishing = null;
      return null;
    }
    // The window's backup may become the one taken (#68).
    const release = writer.hold();
    // Another project opened meanwhile is backed up at once.
    const off = attempts.onNext(release);
    // Read-only: the backup is only looked at, not taken – so never put into the project, whatever changes meanwhile.
    const look = store.readOnly;
    try {
      const t = await backups.waiting(key, (d) => d.loc?.kind !== 'drive' || this.isMine(d), look).catch(() => null);
      if (!t) return null;
      let used = false;
      try {
        // Its unsent changes were discarded after this backup (#78): never put back by itself.
        const dropped = store.loc.kind === 'drive' && (await store.droppedAt(store.loc.fileId)) >= Math.max(1, t.info.at);
        if (!still() || !sameProject(store.locKey, key)) return null;
        const w = weigh(t.data, normalizeProject(JSON.parse(content)), content);
        // Read-only here, or changed since it was loaded: the backup stays (D-073).
        const ahead = w.ahead && !look && !store.readOnly && !dropped && attempts.shown() === shown && stamp() === rev && !writer.touched ? w.ahead : null;
        const o = { ...w, ahead, kept: w.kept && !ahead, older: t.data.older };
        const text = fileNote(o, t.data.name || t.info.title);
        if (o.kept) return backups.isTold?.(t.info.id, t.info.at) ? null : { text: text!, backup: { id: t.info.id, at: t.info.at } };
        if (ahead) this.goOn(ahead);
        used = true;
        t.adopt();
        return text === null ? null : { text, ...(o.lost || o.older ? { stay: true } : {}) };
      } finally {
        if (!used) t.abandon();
      }
    } finally {
      if (this.finishing === still) this.finishing = null;
      off();
      release();
      writer.schedule(); // (what was planned before is off)
    }
  }

  /** The changes of a backup go on in the project shown (its lock held, nothing ran since it was shown). */
  private goOn(p: Project) {
    this.h.load(p, true);
    this.h.store.changed();
    this.h.writer.changed();
  }

  /**
   * A colleague's project is shown (its shared version): a closed window's backup of it with changes that may never
   * have been sent is told (#739) – never put into it, they could double (D-204, D-256).
   */
  async sharedWaiting(pid: string): Promise<OpenedNote | null> {
    const { backups, attempts } = this.h;
    const t = (await backups.waiting?.(`shared:${pid}`, () => true, true).catch(() => null)) ?? null;
    if (!t) return null;
    if (backups.isTold?.(t.info.id, t.info.at) || (!t.data.project && t.data.missing !== 'unread')) return null;
    try {
      if (t.data.project && sameContent(attempts.shown(), normalizeProject(t.data.project))) return null;
    } catch {
      /* told */
    }
    const acc = currentAccount();
    if (acc && (await deviceHas(acc, pid, t.data.held))) return null; // it got into the queue after all (#742)
    return { text: sharedKeptNote(t.data.name || t.info.title) + (t.data.older ? OLDER_NOTE : ''), backup: { id: t.info.id, at: t.info.at } };
  }

  /**
   * The backup's Drive project is the signed-in account's: its `uid`, or for a backup of an earlier version (no `uid`)
   * the account that owns the earlier data (none known = the signed-in one, as before).
   */
  private isMine(data: BackupData): boolean {
    const acc = currentAccount();
    if (!acc) return false;
    return (typeof data.uid === 'string' ? data.uid : (legacyOwner() ?? acc)) === acc;
  }

  /** A script import runs (#536): no other opening now – said, nothing changes. */
  private importRuns(say = true): boolean {
    if (!this.h.importing?.()) return false;
    if (say) this.h.notify(IMPORT_BUSY);
    return true;
  }

  /**
   * Startup: reopen the last project of this window (a reload) or of a window that ended (D-073). The saved
   * file is the source of truth; the backup is used when the file can't be read (or the project was never saved).
   * `note`: what to tell once the Hub is left; `go`: the user chose to go on with the project meanwhile (D-242);
   * `unjoined`: what to tell if the colleague's project can't be joined to its sharing.
   */
  async restoreLast(before?: () => Promise<void>, start: BackupStart | Promise<BackupStart> = {}): Promise<{ r: boolean | 'stale'; note: string | null; kept?: { id: string; at: number }; stay?: boolean; lacks?: true; tell?: string; unjoined?: string; go?: true }> {
    this.setStarting(FINDING);
    try {
      const res = await this.restoreStart(before, start);
      // Said once the Projects page is left; the page loaded again before that says it then (#759).
      if (res.r === true && res.tell === undefined && res.unjoined === undefined) {
        const had = res.lacks ? null : (this.h.backups.stillUntold?.(this.placeKey) ?? null);
        if (had) Object.assign(res, { note: res.note ? `${had} ${res.note}` : had, stay: true });
        else if (res.note && res.lacks) this.h.backups.untold?.(this.placeKey, res.note);
      }
      return this.startNow?.go ? { ...res, go: true } : res;
    } finally {
      this.setStarting(null);
    }
  }

  /** What a message about the project shown is kept under until it is seen (#759). */
  get placeKey(): string {
    return JSON.stringify([this.h.store.locKey ?? this.h.writer.id, currentAccount()]);
  }

  /** `bringBack`, or what the start had to say about this project and nobody has seen. */
  private async openedNote(content: string, still: () => boolean): Promise<OpenedNote | null> {
    const n = await this.bringBack(content, still);
    const text = still() ? (this.h.backups.stillUntold?.(this.placeKey) ?? null) : null;
    if (text === null) return n;
    this.h.backups.untold?.(this.placeKey, null);
    return n ? { ...n, text: `${text} ${n.text}`, stay: true } : { text, stay: true };
  }

  private async restoreStart(before: (() => Promise<void>) | undefined, start: BackupStart | Promise<BackupStart>): Promise<{ r: boolean | 'stale'; note: string | null; kept?: { id: string; at: number }; stay?: boolean; /** The last changes are missing. */ lacks?: true; tell?: string; unjoined?: string }> {
    // The sample shown until now is not saved anywhere – its pending backup must not replace the
    // user's backup (or end up there bound to the user's file while it is being opened); nothing typed
    // into the sample (or opened meanwhile) is written into the window's backup until it is decided (#68).
    const release = this.h.writer.hold();
    const gen = this.h.attempts.generation;
    // Another project opened meanwhile (D-242): that one is „Pokračovat“, the one left is offered at once.
    let id: string | null = null;
    const gone = new AbortController();
    const left = () => {
      gone.abort();
      this.setStarting(null);
      if (id) this.h.backups.leftOpening?.(id);
    };
    let off = this.h.attempts.onNext(left);
    try {
      // E.g. the signed-in account being known first (D-080): held from the very start, so a project the
      // user opens meanwhile is never replaced by the backup and nothing overwrites the backup (G4 C1).
      if (before) await before().catch(() => undefined);
      let taken: Taken | null = null;
      try {
        // A further window of the desktop app (D-161): only its own backup after a reload. (Asked while the
        // writer is held already: a project opened meanwhile is never replaced by the backup.)
        taken = await this.h.backups.start(await start);
      } catch {
        taken = null;
      }
      if (!taken) return { r: false, note: null };
      id = taken.info.id;
      // Another project opened while waiting: it stays – the backup is let go as it was (in the Hub).
      if (this.h.attempts.generation !== gen) {
        taken.abandon();
        left();
        return { r: 'stale', note: null };
      }
      const { title: named, kind, fileName, guest } = taken.info;
      // (Another account's is opened as a copy only: a card of the file isn't it.)
      this.startKey = taken.data.loc?.kind === 'drive' && !this.isMine(taken.data) ? null : projectKeyOf(taken.data);
      this.setStarting({ ...(this.startNow ?? FINDING), id, title: taken.data.name || named, kind, fileName, guest, phase: this.h.access && taken.data.loc?.kind === 'local' ? 'access' : 'opening' });
      // Its file outside the permitted folders (#115): access confirmed first – before anything is bound.
      // (It may wait for a question of another window – #629: a project opened meanwhile is backed up at once.)
      const t = taken;
      off();
      off = this.h.attempts.onNext(() => {
        t.abandon();
        left();
        release();
        this.h.startLeft?.();
      });
      const overtaken = () => this.h.attempts.generation !== gen;
      const access = await this.backupAccess(taken.data, true, () => !overtaken()).finally(off);
      if (this.startKey) this.startKey = projectKeyOf(taken.data); // (renamed)
      if (access === 'none' || overtaken()) {
        taken.abandon();
        if (overtaken()) return { r: 'stale', note: null };
        this.h.backups.unopened?.(taken.info.id, true);
        // Told once the Hub is shown: why the last project did not open (G4 C8).
        return { r: false, note: this.accessKept(taken.data) };
      }
      // From here on it doesn't wait for the next start: a project the app can't live through is not opened at every one.
      taken.opening?.();
      this.startPhase('opening');
      // Without (working) Web Locks the single key is this window's backup: its first write would replace
      // changes that aren't in the file – the backup is opened unsaved instead (#66).
      const onDiffers = this.h.backups.supported === false ? 'unsaved' : 'file';
      const force = taken.foreign ? 'foreign' : access === 'denied' ? 'access' : undefined;
      const overtakenNow = () => {
        left();
        release();
      };
      const o = await this.openBackup(taken, overtakenNow, { force, onDiffers, start: { sending: () => this.startPhase('sending'), reading: () => this.startPhase('opening'), left: gone.signal } });
      if (o.r === 'stale') left();
      // Told now: the backup says it no more.
      if (o.r === true && o.lost) this.h.writer.schedule();
      // Offered again on the Projects page, and at the next start (#656).
      if (o.r === false) this.h.backups.unopened?.(taken.info.id, true);
      const title = taken.data.name || taken.info.title;
      // A colleague's project is joined to its sharing right away: saving it elsewhere is advised only when it isn't (#739).
      const joins = !!taken.data.guestPid && !!currentAccount();
      const unjoined = joins && o.r === true && o.used && !o.detached && !taken.foreign && (!taken.own || o.older) && o.copied === undefined ? { unjoined: restoreMessage(taken) } : {};
      // A colleague's project that is never joined again by itself (#767): said by the same tab too.
      const apart = neverJoined({ used: o.used, data: taken.data });
      const note =
        o.r !== true ? (o.why ?? null)
        : o.detached ? detachedMessage(o.detached, title, !!this.h.access, this.h.noCloud) + (o.older ? OLDER_NOTE : '')
        : taken.foreign ? detachedMessage('foreign', title) + (o.older ? OLDER_NOTE : '')
        : o.copied !== undefined ? copiedNote(title, o.copied) + (o.older ? OLDER_NOTE : '')
        : o.ahead && taken.own && !o.older && !taken.ended ? null // (the same tab again)
        : apart ? (taken.own ? '' : 'Obnovena záloha. ') + UNJOINED + (o.older ? OLDER_NOTE : '')
        : o.used && joins ? (o.older ? OLDER_NOTE.trim() : null)
        : o.used ? (o.older || !taken.own ? restoreMessage(taken) + (o.older ? OLDER_NOTE : '') : null)
        : fileNote(o, title);
      // Kept: told with its actions once shown (and then left for the Hub – #66).
      if (o.r === true && o.kept) return { r: o.r, note, kept: { id: taken.info.id, at: taken.info.at } };
      // Opened as its file is: another closed window may have left changes of it (#739).
      if (o.r === true && note === null && !o.ahead && o.file !== undefined) {
        const still = this.h.attempts.stillFn();
        off = this.h.attempts.onNext(() => {
          release();
          this.setStarting(null);
        });
        const n = await this.bringBack(o.file, still);
        if (!still()) return { r: 'stale', note: null };
        if (n) return { r: true, note: n.text, ...(n.backup ? { kept: n.backup } : {}), ...(n.stay ? { stay: true, lacks: true } : {}) };
      }
      const tell = o.r === true && taken.data.guestPid && !taken.foreign ? sharedTell(o, title) : null;
      // Opened unsaved: the advice to save it elsewhere stays until closed (#66).
      return o.r === true && (o.detached || taken.foreign || o.lost || o.older || apart || o.copied !== undefined) ? { r: o.r, note, stay: true, ...(o.lost || o.older ? { lacks: true as const } : {}), ...(tell ? { tell } : {}), ...unjoined } : { r: o.r, note, ...unjoined };
    } finally {
      off();
      release();
    }
  }

  /**
   * Opens a backup taken over; adopts it when its project is open, otherwise lets it go (it stays as it was).
   * `release` ends holding the window's backup back: as soon as another project is opened meanwhile, the
   * backup is let go at once and the window backs up that project (an opening that hangs – a network
   * request, another window's lock – never stops the backup).
   */
  async openBackup(t: Taken, release?: () => void, opts: BackupOpenOpts = {}): Promise<BackupOpen> {
    let o: BackupOpen = { r: false, used: false, kept: false };
    const run = this.openBackupData(t.data, opts); // its opening begins right away (synchronously)
    const off = this.h.attempts.onNext(() => {
      t.abandon();
      release?.();
    });
    try {
      o = await run;
    } finally {
      off();
      // A Drive project opened as a copy without the cloud (#668): its backup waits for the version that has it.
      if (o.r === true && !o.kept && !(this.h.noCloud && t.data.loc?.kind === 'drive')) t.adopt();
      else t.abandon();
    }
    return o;
  }

  /** Why a backup was not opened (#115): confirming access is offered only where it can be. */
  private accessKept(data: BackupData): string {
    return this.h.access ? ACCESS_KEPT : data.project ? ACCESS_KEPT_NO_GATE : ACCESS_PLACE_NO_GATE;
  }

  /** Where to try a project that could not be opened again (#656): without Web Locks nothing is listed. */
  private tryAgain(): string {
    return this.h.backups.supported === false ? 'Zkuste to za chvíli znovu – znovu načtěte stránku.' : `Zkuste to za chvíli znovu na úvodní stránce tlačítkem „${TRY_AGAIN}“.`;
  }

  /** The backup holds unsaved work that can be opened (a big project's may be missing, #652). */
  private work(data: BackupData): boolean {
    return !!data.project && !!(data.pending || data.dirty);
  }

  /**
   * A backup of a local file outside the permitted folders (#115): access confirmed before anything is
   * switched. 'ok' = open as usual; 'denied' = not confirmed (or another file picked – never bound to it)
   * and the backup holds unsaved work: opened unsaved; 'none' = not confirmed, nothing unsaved: not opened.
   */

  private async backupAccess(data: BackupData, auto: boolean, still?: () => boolean): Promise<'ok' | 'denied' | 'none'> {
    const old = data.loc as Location | undefined;
    // The app ended while the project was being renamed (#765): its file is under the new name.
    if (old?.kind === 'local' && typeof old.dir === 'string' && typeof old.file === 'string' && isTauri()) {
      const find = () => this.h.store.movedOff(old, data.at);
      const now = await find().catch(async (e) => {
        const ok = e instanceof FileForbidden && (await this.h.access?.folder?.(e.path, { auto, why: 'šel najít projekt, který se před ukončením přejmenovával' }).catch(() => false));
        return ok ? find().catch(() => null) : null;
      });
      if (now) {
        if (now.own) this.h.moved?.(locKeyOf(old)!, locKeyOf(now.loc)!);
        Object.assign(data, { loc: now.loc, name: now.name });
      }
    }
    const l = data.loc as Location | undefined;
    if (!this.h.access || l?.kind !== 'local' || typeof l.dir !== 'string' || typeof l.file !== 'string' || !isTauri()) return 'ok';
    const { join } = await import('@tauri-apps/api/path');
    const a = await this.h.access.file(await join(l.dir, l.file), { auto, still }).catch(() => ({ kind: 'cancel' }) as const);
    if (a.kind === 'same') return 'ok';
    return this.work(data) ? 'denied' : 'none';
  }

  /**
   * A local backup's file above 200 MB (#219), asked before anything is switched: 'ok' = not above it or
   * confirmed; 'declined' = not confirmed, the backup holds unsaved work (opened unsaved); 'none' = not
   * confirmed, nothing unsaved (not opened). Not a local file / not the desktop: 'ok'.
   */
  private async backupSize(data: BackupData): Promise<'ok' | 'declined' | 'none'> {
    const l = data.loc as Location | undefined;
    if (l?.kind !== 'local' || !isTauri()) return 'ok';
    const { join } = await import('@tauri-apps/api/path');
    try {
      await confirmPathSize(await join(l.dir, l.file));
      return 'ok';
    } catch (e) {
      if (!(e instanceof LargeFileDeclined)) return 'ok'; // read (and failing) as before
      return this.work(data) ? 'declined' : 'none';
    }
  }

  /** See BackupOpenOpts: `force` – the file is not read, the backup opened unsaved. */
  async openBackupData(data: BackupData, opts: BackupOpenOpts = {}): Promise<BackupOpen> {
    const { store } = this.h;
    let kept = false;
    let detached: Detached | null = null;
    let lost = false;
    /** Changes that only wait to be saved into the project (#720, #826). */
    let ahead: Project | null = null;
    let copied: boolean | null = null;
    let file: string | null = null;
    const res = (r: boolean | 'stale', used = false): BackupOpen => ({ r, used, kept, detached, ...(lost ? { lost } : {}), ...(data.older ? { older: true } : {}), ...(copied !== null ? { copied } : {}), ...(file !== null && !used ? { file } : {}) });
    const backupIsMine = () => this.isMine(data);
    /** Opened from the file: a backup with unsaved changes that differ from it is kept. */
    const fromFile = (content: string) => {
      const p = normalizeProject(JSON.parse(content));
      ({ kept, lost, ahead } = weigh(data, p, content));
      file = content;
      return p;
    };
    /**
     * #66: changes that aren't in the file make the backup open unsaved – decided on the file's content before
     * anything is bound to it (the window's base would be the file: a save would put the backup over it). A
     * file or a backup that isn't a project: the file is opened as before.
     */
    const accept =
      opts.onDiffers === 'unsaved' && data.pending && data.project
        ? (content: string) => {
            try {
              const w = weigh(data, normalizeProject(JSON.parse(content)), content);
              return !w.kept || !!w.damaged || !!w.ahead;
            } catch {
              return true;
            }
          }
        : undefined;
    const l = data.loc as Location | undefined;
    const loc: Location = l && ['local', 'drive', 'memory'].includes(l.kind) ? l : { kind: 'memory' };
    const name = data.name || 'Bez názvu';
    const o = this.h.attempts.begin();
    // A colleague's project of another account (it changed since the backup was offered, D-204): stays as it is.
    const owner = typeof data.owner === 'string' && data.owner ? data.owner : null;
    if (owner && owner !== currentAccount()) {
      this.h.attempts.fail(o);
      return res(false);
    }
    // Without its content (#652) there is nothing to open instead of the file – and nothing may take the place of a
    // content that only can't be read now.
    const missing = data.project ? null : (data.missing ?? 'gone');
    if (missing && (loc.kind === 'memory' || opts.force || (missing === 'unread' && data.pending && opts.onDiffers === 'unsaved'))) {
      this.h.attempts.fail(o);
      const why =
        opts.force === 'foreign' && missing !== 'unread' ? `Projekt „${name}“ může mít ještě otevřený jiné okno aplikace, proto jsem ho neotevřel. Zavřete ostatní okna a otevřete ho znovu.`
        : contentMissing(missing);
      return { ...res(false), why };
    }
    let failed: unknown = null;
    try {
      // (A colleague's project told about (#739): as a copy too, never joined.)
      if (opts.force && (loc.kind !== 'memory' || (opts.force === 'differs' && data.guestPid))) detached = opts.force;
      else if (loc.kind === 'local' && isTauri()) {
        const { join } = await import('@tauri-apps/api/path');
        const content = await store.openLocal(await join(loc.dir, loc.file), o.still, accept, opts.sized);
        if (!o.still()) return res('stale'); // the user opened something else meanwhile: that one stays
        this.h.load(fromFile(content));
        if (ahead && !store.readOnly) {
          kept = false;
          this.goOn(ahead);
          return { ...res(true), ahead: true };
        }
        return res(true);
      }
      // A Drive project's backup of another account (or none signed in): never bound to its file (D-080).
      // Without unsaved work it is not opened at all – it stays in the Hub for its account.
      if (detached) {
        /* not read: opened unsaved below */
      } else if (loc.kind === 'drive' && !backupIsMine()) {
        if (!this.work(data)) {
          this.h.attempts.fail(o); // nothing bound or loaded: the open project stays as it was
          return res(false);
        }
        detached = 'account';
      } else if (loc.kind === 'drive' && !missing && (await store.droppedAt(loc.fileId)) >= Math.max(1, data.at ?? 0)) {
        // Its unsent changes were discarded after this backup (#78): never bound to the file again
        // (offline it would be queued again) – opened unsaved.
        detached = 'discarded';
      } else if (loc.kind === 'drive') {
        // Loaded in the same step it is bound (#36). Its content isn't a project: the backup is opened unsaved (D-077).
        await store.openDrive(loc.fileId, name, o.still, (content) => {
          let p: Project;
          try {
            p = fromFile(content);
          } catch (e) {
            detached = 'damaged';
            throw e;
          }
          this.h.load(p);
          o.done = true;
        }, accept, undefined, opts.start && { ...opts.start, folderId: loc.folderId ?? null });
        if (!o.still()) return res('stale');
        // Bound, its lock held, nothing ran since it was shown: the user's changes go on in it (read-only: the backup stays, D-073).
        if (ahead && !store.readOnly) {
          kept = false;
          this.goOn(ahead);
          return { ...res(true), ahead: true };
        }
        return res(true);
      }
    } catch (e) {
      kept = false;
      lost = false;
      failed = e;
      if (this.h.attempts.overtaken(o, e)) return res('stale');
      // Its changes aren't in the file (#66): nothing was bound – the backup is opened unsaved.
      if (e instanceof Declined) detached = 'differs';
      else if (e instanceof DeviceUnreadable) detached = 'device';
      else if (e instanceof DriveGone) detached = 'gone';
      // Damaged on Drive (#78): found before loading – the backup is opened unsaved, never into the file (D-077).
      else if (e instanceof DriveDamaged) detached = 'damaged';
      // A file above 200 MB the user chose not to open (#219): never bound to it – the backup is opened
      // unsaved when it holds unsaved work, else nothing is opened (it stays in the Hub).
      else if (loc.kind === 'local' && e instanceof LargeFileDeclined) {
        if (!this.work(data)) {
          this.h.attempts.fail(o);
          return { ...res(false), why: `${e.message} Projekt můžete zkusit otevřít znovu na úvodní stránce.` };
        }
        detached = 'large';
      } else if (loc.kind === 'local' && isForbidden(e)) {
        // Access to the file missing (#115): never bound to a file that can't be read or written. With
        // unsaved work the backup is opened unsaved; without, nothing is opened (it stays in the Hub).
        if (!this.work(data)) {
          this.h.attempts.fail(o);
          return { ...res(false), why: this.accessKept(data) };
        }
        detached = 'access';
      }
      /* fall back to the backup below */
    }
    if (!o.still()) return res('stale');
    // Its Drive project could not be opened (e.g. a snapshot of it being delivered) while the device holds a
    // version of it: the backup is never bound to the file instead – what it was made from isn't known here,
    // it could go over a newer version (#117). Not opened: it stays in the Hub, to be restored again (or
    // downloaded). Nothing of it on the device (offline, never opened here): bound as before.
    // What to say follows where the work is (#656): in the backup, or saved on this device already.
    if (loc.kind === 'drive' && !detached && backupIsMine() && (await store.heldOnDevice(loc.fileId))) {
      if (!o.still()) return res('stale');
      this.h.attempts.fail(o);
      const cant = `Projekt „${name}“ z Google Disku se teď nepodařilo otevřít (například se právě odesílá).`;
      const where = this.work(data) ? 'Vaše neuložené změny jsou v záloze.' : missing === 'unread' ? 'Zálohu posledních změn teď nejde z úložiště tohoto zařízení přečíst.' : data.pending ? 'Poslední změny před ukončením se nepodařilo zálohovat.' : 'Vaše změny jsou uložené v tomto zařízení.';
      return { ...res(false), why: [cant, where, this.tryAgain()].filter(Boolean).join(' ') };
    }
    // Only where it is was backed up (#652) and it can't be opened from there: nothing else to show.
    if (missing) {
      this.h.attempts.fail(o);
      const from = loc.kind === 'drive' ? 'z Google Disku' : 'ze souboru';
      const reason =
        detached === 'gone' ? 'Soubor na Disku nejde najít (byl smazán, je v koši, nebo k němu tento účet nemá přístup).'
        : detached === 'damaged' ? 'Soubor není platný projekt (je poškozený nebo ho změnil jiný program).'
        : detached === 'device' ? 'Úložiště v zařízení teď nejde přečíst.'
        : failed ? this.h.errMsg(failed)
        : '';
      return { ...res(false), why: [`Projekt „${name}“ se nepodařilo znovu otevřít ${from}.`, reason, this.tryAgain()].filter(Boolean).join(' ') };
    }
    try {
      const p = normalizeProject(data.project);
      noteHeld(p, data.held);
      // #66: a copy of its own shared project, never its sharing (like „Pracovat s kopií“) – what it holds is
      // shown, never sent into the shared project or replaced by it.
      // A backup another window may still write (#66): the same – a copy.
      const copy = detached === 'differs' || opts.force === 'foreign';
      if (copy) delete p.share;
      // A colleague's project is replaced by its shared version once joined: changes that may be in the backup only
      // are kept as a copy of that account (#720). Never sent again – they could double. (Not when all of it got into the
      // device's queue or shared copy after all, #742.)
      const here = !!data.unsent && !!owner && !!data.guestPid && !copy && (await deviceHas(owner, data.guestPid, data.held));
      if (!o.still()) return res('stale');
      if (data.unsent && owner && data.guestPid && !copy && !here) {
        copied = await keepGuestCopy(owner, data.guestPid, sanitizeName(name || p.meta.title || 'Sdílený projekt'), p);
        if (!o.still()) return res('stale');
      }
      this.h.load(p);
      this.h.setCopyOwner?.(owner, !!data.own);
      if (detached === 'gone') this.h.fileGone?.(locKeyOf(loc)!);
      if (detached && (loc.kind === 'drive' || detached === 'access' || detached === 'differs' || detached === 'foreign' || detached === 'large')) {
        // D-077: never written into that file, its device copy or the outbox – unsaved, the user saves it elsewhere.
        store.set({ kind: 'memory' }, name);
        o.done = true;
        this.h.setPendingShared(copy ? null : (data.guestPid ?? null));
        this.h.setDirty(true);
        return res(true, true);
      }
      // Bound only under its account – checked again now (the account may have changed meanwhile, G4 C2).
      if (loc.kind === 'drive' && !backupIsMine()) {
        store.set({ kind: 'memory' }, name);
        o.done = true;
        this.h.setPendingShared(null);
        this.h.setDirty(true);
        detached = 'account';
        return res(true, true);
      }
      store.set(loc, name);
      // Bound without reading the file: the version of it the backup was made from, if known (#490).
      store.adoptBackupBase(data.base);
      // Write the backup to the file when possible – a Drive or shared project only when no other window edits it (D-071, D-203).
      if (loc.kind !== 'memory') {
        const mine = await store.claimLock();
        // Another project opened while waiting for the lock: it owns the app now (nothing of this backup).
        if (!o.still()) return res('stale', true);
        if (mine) store.restoredFromBackup(!!((data.pending && !data.gone) || data.dirty));
        else if (loc.kind === 'local' && (data.pending || data.dirty)) {
          // A shared local file edited in another window (D-203), not readable now: unsaved work never stays bound
          // to it read-only (taking editing over would replace it) – opened unsaved, as a copy.
          detached = 'differs';
          delete p.share;
          this.h.load(p, true);
          store.set({ kind: 'memory' }, name);
          o.done = true;
          this.h.setPendingShared(null);
          this.h.setDirty(true);
          return res(true, true);
        }
      } else if (!copy) this.h.writer.continueFrom(data);
      o.done = true;
      // (No room for the copy: not joined – the shared version would replace the only place that has them.)
      this.h.setPendingShared(copy || copied === false ? null : (data.guestPid ?? null));
      // A copy (#66) is unsaved work of this window.
      this.h.setDirty(copy || copied === false || !!data.dirty);
      return res(true, true);
    } catch {
      // Neither the file nor the backup could be opened: never stay bound to the file (the sample
      // or a half-loaded project would be saved into it).
      this.h.attempts.fail(o);
      return res(false);
    }
  }

  /**
   * Hub: „Obnovit“ an abandoned backup. `msg` for its card (null = done / cancelled); `opened` when the
   * backup's project is open now (the caller finishes the UI).
   */
  async restoreBackup(id: string, opts: { unsaved?: boolean; at?: number } = {}): Promise<{ msg: string | null; opened?: BackupOpen & { data: BackupData } }> {
    // Said on the backup's card; the backup stays (#536).
    if (this.importRuns(false)) return { msg: IMPORT_BUSY };
    const info = (await this.h.backups.list(false)).find((b) => b.id === id);
    // The backup's content, not its file (#66): „Otevřít zálohu“ in the message about it, or a backup with
    // changes that aren't in its file while that file is open in this window – opened unsaved, the file untouched.
    const unsaved = !!opts.unsaved || (!!info?.here && !!info.locKey && info.unsaved);
    if (unsaved) {
      /* the file isn't read: not opened twice */
    } else if (info?.elsewhere) return { msg: 'Tento soubor je stále otevřený v jiném okně. Zavřete to okno a zkuste to znovu, nebo zálohu stáhněte jako soubor.' };
    else if (info?.here) return { msg: 'Tento soubor je otevřený v tomto okně. Nejdřív otevřete jiný projekt, nebo zálohu stáhněte jako soubor.' };
    const t = await this.h.backups.take(id);
    if (!t) return { msg: 'Tuto zálohu už obnovilo nebo zahodilo jiné okno.' };
    // Not what the user was told about any more (another window wrote it meanwhile): the Hub shows it as it is.
    if (opts.at !== undefined && t.info.at !== opts.at) {
      t.abandon();
      return { msg: t.info.unsaved || !t.info.locKey ? 'Záloha se mezitím změnila. Najdete ji na úvodní stránce.' : 'Záloha se mezitím změnila – projekt se v jejím okně uložil, nebo tam byl otevřený jiný.' };
    }
    // A big project's content (#652): said why there is none; the backup stays as it is.
    // (Gone, but it has a file: that is opened, the missing changes are said.)
    if (t.data.missing === 'unread' || (t.data.missing === 'gone' && (unsaved || !t.info.locKey))) {
      t.abandon();
      return { msg: contentMissing(t.data.missing) };
    }
    // A backup of the project open until now must not land while the backup is being opened (or be
    // written after it is adopted as the restored project's – #68): held until it is decided.
    const release = this.h.writer.hold();
    try {
      // Its file outside the permitted folders (#115): asked before the open project is left (not read when unsaved).
      const access = unsaved ? 'ok' : await this.backupAccess(t.data, false);
      if (access === 'none') {
        t.abandon();
        return { msg: this.accessKept(t.data) };
      }
      // Its file above 200 MB (#219): asked before the open project is left (a live session is never left
      // for an opening the user then cancels). Declined: opened unsaved with unsaved work, else not opened.
      const size = unsaved || access === 'denied' ? 'ok' : await this.backupSize(t.data);
      if (size === 'none') {
        t.abandon();
        return { msg: null };
      }
      let ok = false;
      try {
        ok = await this.h.beforeSwitch();
      } catch {
        ok = false;
      }
      if (!ok) {
        t.abandon();
        return { msg: null };
      }
      const o = await this.openBackup(
        t,
        release,
        unsaved ? { force: 'differs' } : { force: access === 'denied' ? 'access' : size === 'declined' ? 'large' : undefined, onDiffers: 'unsaved', sized: size === 'ok' },
      );
      if (o.r !== true) {
        if (o.r === false) {
          this.h.backups.unopened?.(id);
          this.h.rejoin?.(); // the project still shown (#767)
        }
        const other = t.data.loc?.kind === 'drive' && (!currentAccount() || (typeof t.data.uid === 'string' && t.data.uid !== currentAccount()));
        return { msg: o.r === 'stale' ? null : (o.why ?? (other ? this.h.noCloud ? NO_CLOUD : 'Projekt z Google Disku otevřete po přihlášení účtem, pod kterým jste ho měli otevřený.' : 'Zálohu se nepodařilo otevřít.')) };
      }
      this.h.afterOpen();
      return { msg: null, opened: { ...o, data: t.data } };
    } finally {
      release();
    }
  }

  /**
   * A project file (or a Fountain screenplay) on the device. Throws what failed (reported already, unless
   * `report` is false: then the caller says it its own way – Otevřít nedávné: whether the file is gone, lacks
   * access…, G4 #229).
   */
  async openPath(path: string, report = true) {
    if (this.importRuns()) return;
    if (this.starting) {
      const { basename, dirname } = await import('@tauri-apps/api/path');
      if (await this.joinsStart(`local:${await dirname(path)}/${await basename(path)}`)) return;
    }
    const { store } = this.h;
    // Outside the permitted folders (#115): access confirmed before the open project is left. Another
    // file picked instead: that one is opened (and remembered) – the original stays in the recent list.
    if (this.h.access) {
      const a = await this.h.access.file(path, { auto: false });
      if (a.kind === 'cancel') return;
      if (a.kind === 'other') path = a.path;
    }
    // Above 200 MB (#219): confirmed before the open project is left too – cancelling leaves it as it was
    // (a live session is never left for nothing).
    // Its content read and checked before the open project is left too (#229): a file that is gone, can't
    // be read or isn't a project / screenplay changes nothing. (Read again below: leaving saves the open
    // project – into this very file when it is the one open: that one is left first, as on Drive.)
    let same = false;
    try {
      await confirmPathSize(path);
      const { basename, dirname } = await import('@tauri-apps/api/path');
      const name = await basename(path);
      same = store.loc.kind === 'local' && store.loc.file === name && store.loc.dir === (await dirname(path));
      if (!same) this.prepareContent({ path, name, content: await store.peekLocal(path) });
    } catch (e) {
      if (e instanceof LargeFileDeclined) return;
      if (report) this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
    if (!(await this.h.beforeSwitch(same))) return;
    const o = this.h.attempts.begin();
    try {
      // The name first: nothing may wait between binding the store to the file and loading its content.
      const { basename } = await import('@tauri-apps/api/path');
      const name = await basename(path);
      if (!o.still()) return;
      const content = await store.openLocal(path, o.still, undefined, true);
      // A newer opening took over while waiting: it owns the project (never this content in its file).
      if (!o.still()) return;
      await this.loadContent({ path, name, content }, o, same);
      // Projects in Documents/AIDraft are listed in the Hub anyway; remember the others.
      if (!listedItself(path, await store.localBase())) this.h.addRecent(path, name);
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return this.rejoinIf(o);
      this.h.attempts.fail(o);
      this.rejoinIf(o);
      // The user chose not to open a file above 200 MB (#219): nothing to say – nothing changed.
      if (e instanceof LargeFileDeclined) return;
      if (report) this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
  }

  /**
   * After an opening that left the open project and then failed or ended (#229): the session joined
   * again – only while this opening is still the latest (a newer one decides) and the open project is
   * still the one it left (never another one's session).
   */
  private rejoinIf(o: OpenAttempt) {
    if (o.still() && !o.done && this.h.attempts.shows(o)) this.h.rejoin?.();
  }

  /**
   * A Drive project. The open project (and its live session) is left only once the project is
   * downloaded and its content can be opened (#229): a download that fails, a damaged file or a
   * cancelled question change nothing. Except the project open now itself: left first, so that what
   * leaving saves is the content then opened. `shown`: the window shows this project already, only not bound to its
   * file any more (a merge that failed).
   */
  async openDrive(f: { id: string; name: string }, shown = false) {
    if (this.importRuns()) return;
    if (this.starting && (await this.joinsStart(`drive:${f.id}`))) return;
    const { store } = this.h;
    const same = store.loc.kind === 'drive' && store.loc.fileId === f.id;
    if (same && !(await this.h.beforeSwitch(true))) return;
    const o = this.h.attempts.begin();
    let left = same;
    let parsed: Project | null = null;
    let read = '';
    try {
      // Loaded in the same step it is bound: never bound without its content (#36).
      await store.openDrive(
        f.id,
        projectNameFromFile(f.name),
        o.still,
        (content) => {
          this.h.load(parsed ?? normalizeProject(JSON.parse(content)), same || shown);
          read = content;
          o.done = true;
        },
        undefined,
        same
          ? undefined
          : async (content) => {
              parsed = normalizeProject(JSON.parse(content));
              if (!o.still()) throw new StaleOpen();
              if (!(await this.h.beforeSwitch(shown))) return false;
              left = true;
              // What leaving changed (saved) belongs to the open project: a failure from here on restores that.
              this.h.attempts.renew(o);
              return true;
            },
      );
      if (!o.still()) return;
      const note = await this.openedNote(read, o.still);
      if (!o.still()) return;
      this.h.afterOpen();
      if (note) this.h.opened?.(note);
    } catch (e) {
      // Left and then overtaken, or another account signed in meanwhile: the session joined again.
      if (this.h.attempts.overtaken(o, e)) return left ? this.rejoinIf(o) : undefined;
      if (!left) {
        // Nothing switched or bound yet (the open project still saves as before): nothing to undo.
        o.ended = true;
        if (e instanceof Declined) return;
      } else {
        this.h.attempts.fail(o);
        this.rejoinIf(o);
      }
      this.h.notify(`Projekt z Google Disku se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
    }
  }

  /** A new project from a template. False when not created here (cancelled, overtaken). */
  async newProject(p: Project, name: string, where: NewProjectTarget): Promise<boolean> {
    if (this.importRuns()) return false;
    // Closing the window waits for the answer of the folder dialog too (#840).
    return where === 'network' ? this.h.store.place(() => this.makeProject(p, name, where)) : this.makeProject(p, name, where);
  }

  private async makeProject(p: Project, name: string, where: NewProjectTarget): Promise<boolean> {
    const { store } = this.h;
    // A network project asks for its folder before anything is switched: cancelling changes nothing.
    let networkParent: string | null = null;
    if (where === 'network') {
      if (!isTauri()) {
        this.h.notify('Síťovou složku lze vybrat jen v desktopové aplikaci.');
        return false;
      }
      networkParent = await store.pickFolder('Vyberte složku na síti pro nový projekt');
      if (!networkParent) return false;
    }
    if (!(await this.h.beforeSwitch())) return false;
    const o = this.h.attempts.begin();
    try {
      // Not bound to the previous file while the new content is shown: a save or a merge of the
      // previous project still running must not reach it (D-037, K0).
      store.set({ kind: 'memory' }, name);
      this.h.load(p);
    } catch (e) {
      this.h.attempts.fail(o);
      this.rejoinIf(o);
      throw e;
    }
    try {
      if (where === 'drive') await store.createDrive(name, o.still);
      else if (where === 'network') {
        await store.createLocal(name, networkParent ?? undefined, o.still);
        if (networkParent) rememberNetworkDir(networkParent);
      } else if (isTauri()) await store.createLocal(name, undefined, o.still);
      else store.set({ kind: 'memory' }, name);
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return false;
      store.set({ kind: 'memory' }, name);
      this.h.notify(`Projekt se nepodařilo uložit.\n${this.h.errMsg(e)}\n\nPracujete s neuloženou verzí – zkuste Soubor → Uložit jako.`);
    }
    if (!o.still()) return false;
    this.h.afterOpen();
    return true;
  }

  /**
   * A file chosen in the browser (no path): opened unsaved. Throws what failed (reported already).
   * The open project (and its live session) is left only once a file was chosen and its content can be
   * opened (#229): cancelling the dialog, a file that can't be read or parsed – nothing changes.
   */
  async openChosen(pick: () => Promise<OpenedFile | null>) {
    // Before the file dialog too: none is opened while an import runs (#536).
    if (this.importRuns()) return;
    let f: OpenedFile;
    let c: PreparedContent;
    try {
      const picked = await pick();
      if (!picked) return;
      f = picked;
      c = this.prepareContent(f);
    } catch (e) {
      // The user chose not to open a file above 200 MB (#219): nothing to say – nothing changed.
      if (e instanceof LargeFileDeclined) return;
      this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
    if (!(await this.h.beforeSwitch())) return;
    // Begun only now: cancelling the file dialog never cancels another opening still running.
    const o = this.h.attempts.begin();
    try {
      await this.applyContent(c, f, o);
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return this.rejoinIf(o);
      this.h.attempts.fail(o);
      this.rejoinIf(o);
      this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
  }

  /**
   * A script import (#301): the file read and parsed, the user shown a preview – only then is the open project
   * (and its live session) left (#229) and the script opened as a new project, like a Fountain import. A
   * cancelled picker or preview, a file that can't be read or parsed: nothing changes (said, unless cancelled).
   */
  async openImport(read: () => Promise<ImportSource | null>, preview: (src: ImportSource) => Promise<{ project: Project; name: string; note: string | null } | null>) {
    let c: PreparedContent & { kind: 'import' };
    try {
      const src = await read();
      if (!src) return;
      const r = await preview(src);
      if (!r) return;
      c = { kind: 'import', ...r };
    } catch (e) {
      if (e instanceof LargeFileDeclined) return;
      this.h.notify(`Scénář se nepodařilo importovat.\n${e instanceof ImportError ? e.message : this.h.errMsg(e)}`);
      return;
    }
    if (!(await this.h.beforeSwitch())) return;
    const o = this.h.attempts.begin();
    try {
      await this.applyContent(c, { path: null, name: c.name, content: '' }, o);
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return this.rejoinIf(o);
      this.h.attempts.fail(o);
      this.rejoinIf(o);
      this.h.notify(`Scénář se nepodařilo importovat.\n${this.h.errMsg(e)}`);
    }
  }

  /**
   * A file on this device read for an import (desktop): outside the permitted folders access confirmed first
   * (#115; another file picked instead is read), above the format's limit refused before reading. Null = cancelled.
   * `reading`: told with the file's name when its reading starts (the import's status line, #521).
   */
  async readImportPath(path: string, maxBytes = Math.max(...Object.values(IMPORT_MAX_BYTES)), reading?: (name: string) => void): Promise<ImportSource | null> {
    if (this.h.access) {
      const a = await this.h.access.file(path, { auto: false });
      if (a.kind === 'cancel') return null;
      if (a.kind === 'other') path = a.path;
    }
    if ((await fileSize(path)) > maxBytes) throw new ImportError(`Soubor je na import příliš velký (víc než ${Math.round(maxBytes / (1024 * 1024))} MB).`);
    reading?.(baseName(path));
    const { readFile } = await import('@tauri-apps/plugin-fs');
    return { name: baseName(path), bytes: await readFile(path) };
  }

  /** Loads a JSON project, imports a Fountain screenplay, or imports a Causality (.cau) project. */
  async loadContent(f: OpenedFile, o: OpenAttempt, same = false) {
    await this.applyContent(this.prepareContent(f), f, o, same);
  }

  /**
   * What a file's content opens as, parsed and validated without changing anything (#229): a file that
   * can't be opened throws here – before the open project (and its live session) is left.
   */
  prepareContent(f: OpenedFile): PreparedContent {
    const isCausality = looksLikeCausality(f.name, f.content);
    const isFdx = !isCausality && looksLikeFdx(f.name, f.content);
    const isJson = !isFdx && (/\.json$/i.test(f.name) || f.content.trimStart().startsWith('{'));
    if (isFdx) {
      // Final Draft (#177, D-122): a new project – never bound to the .fdx file; through the one
      // validation path (normalizeProject) like a project file.
      const parsed = parseFdx(f.content);
      const p = newProject(parsed.blocks);
      p.meta = { ...p.meta, ...parsed.meta };
      if (parsed.sceneLock) p.sceneLock = parsed.sceneLock;
      if (parsed.textMarks) p.textMarks = parsed.textMarks; // formatting (#353)
      if (parsed.format) p.pageLayout = { ...STANDARD_GEOMETRY, format: parsed.format }; // the file's format template (#356)
      applyImported(p, { revisions: parsed.revisions ?? null, scriptNotes: parsed.scriptNotes ?? [] }); // revision marks (#301), ScriptNotes (#601)
      const name = sanitizeName(parsed.meta.title || projectNameFromFile(f.name.replace(/\.fdx$/i, '')));
      return { kind: 'import', project: normalizeProject(JSON.parse(JSON.stringify(p))), name, note: importNote(parsed) };
    }
    if (isCausality) {
      const { meta, blocks } = parseCausality(f.content);
      const p = newProject(blocks);
      p.meta = { ...p.meta, ...meta };
      return { kind: 'import', project: p, name: sanitizeName(meta.title || projectNameFromFile(f.name)), note: null };
    }
    if (isJson) return { kind: 'project', project: normalizeProject(JSON.parse(f.content)) };
    // Plain text laid out like a printed screenplay (#301): elements by their indentation, else Fountain.
    // Only up to the import limit (20 MB, D-150); a larger text is read as Fountain as before.
    const lines = /\.txt$/i.test(f.name) && f.content.length <= IMPORT_MAX_BYTES.txt ? textLines(f.content) : null;
    if (lines && looksLaidOut(lines)) {
      const r = layoutToScript(lines);
      const p = newProject(r.blocks.length ? r.blocks : undefined);
      p.meta = { ...p.meta, ...r.meta };
      if (r.sceneLock) p.sceneLock = r.sceneLock;
      return { kind: 'import', project: normalizeProject(JSON.parse(JSON.stringify(p))), name: sanitizeName(r.meta.title || projectNameFromFile(f.name)), note: [r.numbersNote, ...pageNotes(r)].filter(Boolean).join(' ') || null };
    }
    const { meta, blocks, notes, textMarks } = parseFountain(f.content, { notes: true });
    const p = newProject(blocks);
    p.meta = { ...p.meta, ...meta };
    if (textMarks) p.textMarks = textMarks; // emphasis (#353)
    applyImported(p, { revisions: null, scriptNotes: notes }); // notes [[ ]] as ScriptNotes (#301)
    return { kind: 'import', project: normalizeProject(JSON.parse(JSON.stringify(p))), name: sanitizeName(meta.title || projectNameFromFile(f.name)), note: null };
  }

  /** Loads what `prepareContent` found. */
  private async applyContent(c: PreparedContent, f: OpenedFile, o: OpenAttempt, same = false) {
    const { store } = this.h;
    if (c.kind === 'import') {
      // An import: never bound to the imported file, nor to the previous file while it is shown (D-037, K0).
      store.set({ kind: 'memory' }, c.name);
      this.h.load(c.project);
      if (isTauri()) await store.createLocal(c.name, undefined, o.still);
      else store.set({ kind: 'memory' }, c.name);
      if (c.note && o.still()) this.h.notify(c.note);
    } else {
      this.h.load(c.project, same);
      // Only a project file binds the store when it is opened (.txt / .fountain with a project
      // inside don't): anything else must not stay bound to the previously open file.
      if (!f.path || !opensAsProjectFile(f.name)) store.set({ kind: 'memory' }, projectNameFromFile(f.name));
    }
    if (!o.still()) throw new StaleOpen();
    o.done = true;
    const note = c.kind === 'project' ? await this.openedNote(f.content, o.still) : null;
    if (!o.still()) throw new StaleOpen();
    this.h.afterOpen();
    if (note) this.h.opened?.(note);
  }

  /** A colleague's shared project shown (the live copy); `same` = it is the one shown already. */
  loadShared(p: unknown, title: string, same = false) {
    const o = this.h.attempts.begin();
    try {
      this.h.load(normalizeProject(p), same);
      this.h.store.set({ kind: 'memory' }, title);
    } catch (e) {
      this.h.attempts.fail(o);
      throw e;
    }
  }

  /**
   * Editing taken over from another window (D-071): what that window saved is loaded (never this
   * window's older content). Not loaded = the lock given up again. A message when it failed.
   */
  async reloadTakenOver(from: string | { dir: string; file: string }, name: string): Promise<string | null> {
    const { store } = this.h;
    const key = store.editKey;
    const o = this.h.attempts.begin();
    try {
      let shown = '';
      const show = (content: string) => {
        this.h.load(normalizeProject(JSON.parse(content)), true);
        shown = content;
        o.done = true;
      };
      if (typeof from === 'string') await store.openDrive(from, name, o.still, show);
      else {
        // A shared project's local file (D-203); its size was confirmed when it was opened here.
        const { join } = await import('@tauri-apps/api/path');
        const content = await store.openLocal(await join(from.dir, from.file), o.still, undefined, true);
        if (o.still()) show(content);
      }
      if (!o.still()) return null;
      // The window that edited it may have ended with changes in its backup only (#739).
      const note = await this.openedNote(shown, o.still);
      if (!o.still()) return null;
      this.h.afterOpen();
      if (note) this.h.opened?.(note);
      return null;
    } catch (e) {
      const quiet = this.h.attempts.overtaken(o, e);
      if (!quiet) this.h.attempts.fail(o);
      if (key) store.releaseLock(key); // only while held without the project loaded under it
      return quiet ? null : `Úpravy se nepodařilo převzít – projekt nejde znovu načíst.\n${this.h.errMsg(e)}`;
    }
  }
}
