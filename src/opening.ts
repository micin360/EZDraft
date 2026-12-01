// Opening projects and the window's crash-recovery backup, without any DOM (#37, #68): main.ts gives
// the UI steps (loading into the editor, dialogs, messages) as callbacks, so these rules run in tests
// with the real ProjectStore and WindowBackups.
import { newProject, normalizeProject, Project } from './types';
import { parseFountain } from './fountain';
import { isTauri, OpenedFile } from './fileio';
import { Location, opensAsProjectFile, ProjectStore, projectNameFromFile, recordWrote, sanitizeName, StaleOpen, StoreSnapshot } from './store';
import { sameContent } from './local/merge';
import { BackupData, Taken, WindowBackups } from './local/backup';

// ------------------------------------------------------------------ openings (F8, D-040)

/**
 * One attempt to open another project. When it fails, the app never stays bound to a file whose
 * content isn't the open project (see ProjectStore.restoreAfterFailedOpen). `done`: the project is
 * loaded and bound – an error after that (UI, recent files) no longer undoes anything.
 */
export type OpenAttempt = { project: Project; store: StoreSnapshot; done: boolean; still: () => boolean };

/** Every opening has a number: only the latest one may load or bind anything (F8). */
export class OpenAttempts {
  private gen = 0;

  constructor(private readonly d: { project(): Project; store: Pick<ProjectStore, 'snapshot' | 'restoreAfterFailedOpen'> }) {}

  begin(): OpenAttempt {
    const gen = ++this.gen;
    return { project: this.d.project(), store: this.d.store.snapshot(), done: false, still: () => gen === this.gen };
  }

  fail(o: OpenAttempt) {
    // Overtaken by a newer opening: that one owns the project and the store now – nothing to undo.
    if (!o.done && o.still()) this.d.store.restoreAfterFailedOpen(o.store, this.d.project() !== o.project);
  }

  /** An opening that ended because a newer one took over: quiet (no message). */
  overtaken(o: OpenAttempt, e?: unknown): boolean {
    return e instanceof StaleOpen || !o.still();
  }

  /** The project open now is the choice (Hub „continue“): an opening still running ends without loading. */
  supersede() {
    this.gen++;
  }

  /** Still the latest opening since now (Save as: another project opened meanwhile is never bound to the copy). */
  stillFn(): () => boolean {
    const gen = this.gen;
    return () => gen === this.gen;
  }
}

// ------------------------------------------------------------------ the window's backup (D-073)

export interface BackupWriterHost {
  backups: Pick<WindowBackups, 'write'>;
  store: Pick<ProjectStore, 'readOnly' | 'pending' | 'loc' | 'name'>;
  /** The open project with what is typed in the editor (currentProject). */
  project(): Project;
  /** The open project object (state.project). */
  shown(): Project;
  dirty(): boolean;
  isGuest(): boolean;
  guestPid(): string | null | undefined;
  /** The shared project without a file now holds this content (F6b). */
  noteFile(key: string, content: string): void;
  /** The browser storage is full (said once). */
  quotaFull(): void;
  timers?: { set(fn: () => void, ms: number): number; clear(id: number): void };
}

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
  /** `pending` as written into the backup last. */
  private writtenPending = false;
  private timer = 0;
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
  }

  /** Saved (or failed): the backup tells whether it holds changes not yet in the file (D-073). */
  storeChanged() {
    if (this.h.store.pending !== this.writtenPending) this.schedule();
  }

  /** Another project loaded: another backup (and never the sample's). */
  projectLoaded() {
    this.held = null;
    this.id = newBackupId();
    this.showingSample = false;
  }

  /** The backup is where a shared project without a file lives: the same backup again (its id), and what it holds is known (F6b). */
  continueFrom(data: BackupData) {
    if (typeof data.backupId === 'string' && /^[a-z0-9]{1,40}$/.test(data.backupId)) this.id = data.backupId;
    const key = this.key();
    this.held = key ? { loc: key, content: JSON.stringify(data.project) } : null;
  }

  async write() {
    const h = this.h;
    // A read-only window (D-071) never replaces the backup of the window that edits the project.
    if (h.store.readOnly) return;
    if (this.showingSample && !h.dirty()) return;
    const project = h.project();
    const key = this.key();
    const pending = h.store.pending;
    const r = await h.backups.write({
      project,
      loc: h.store.loc,
      name: h.store.name,
      dirty: h.dirty(),
      guestPid: h.isGuest() ? h.guestPid() : null,
      backupId: this.id,
      at: Date.now(),
      pending,
    });
    if (r === 'quota' && !this.quotaWarned) {
      this.quotaWarned = true;
      h.quotaFull();
    }
    if (r !== 'ok') return;
    this.quotaWarned = false;
    this.writtenPending = pending;
    // Stored: for a shared project without a file, the backup now holds this content (the same project still).
    if (key && key === this.key()) {
      const content = JSON.stringify(project);
      this.held = { loc: key, content };
      void recordWrote(key, content);
      h.noteFile(key, content);
    }
  }
}

// ------------------------------------------------------------------ opening projects

export const KEPT_NOTE = 'Záloha obsahuje změny, které nejsou v souboru. Otevřel jsem soubor; záloha zůstává v přehledu projektů, kde ji můžete stáhnout.';

export function restoreMessage(t: Taken): string {
  return t.info.locKey
    ? `Obnovena záloha projektu „${t.info.title || 'Bez názvu'}“ po neočekávaném ukončení.`
    : 'Obnovena záloha po neočekávaném ukončení. Projekt zatím není uložený – uložte ho přes Soubor → Uložit jako.';
}

/**
 * A backup opened: `used` – its content (not the file's); `kept` – the file was opened, but the backup
 * holds changes that aren't in it (saving had failed), so the backup is kept (abandoned, in the Hub) –
 * never replaced by the file's content (D-073).
 */
export type BackupOpen = { r: boolean | 'stale'; used: boolean; kept: boolean };

export interface OpenerHost {
  store: ProjectStore;
  backups: Pick<WindowBackups, 'start' | 'take' | 'list'>;
  attempts: OpenAttempts;
  writer: BackupWriter;
  /** Loads a project into the app (may fail midway – the editor, the UI). */
  load(p: Project): void;
  /** After a project was loaded from somewhere (the UI shown, the live copy reconnected). */
  afterOpen(): void;
  /** Before switching to another project: false = stay (asked, cancelled). */
  beforeSwitch(): Promise<boolean>;
  setDirty(d: boolean): void;
  /** A colleague's shared project the backup came from (opened once signed in). */
  setPendingShared(pid: string | null): void;
  notify(msg: string): void;
  /** Remembers a file opened from outside the projects folder. */
  addRecent(path: string, name: string): void;
  errMsg(e: unknown): string;
}

export class ProjectOpener {
  constructor(private readonly h: OpenerHost) {}

  /**
   * Startup: reopen the last project of this window (a reload) or of a window that ended (D-073). The saved
   * file is the source of truth; the backup is used when the file can't be read (or the project was never saved).
   * `note`: what to tell once the Hub is left.
   */
  async restoreLast(): Promise<{ r: boolean | 'stale'; note: string | null }> {
    // The sample shown until now is not saved anywhere – its pending backup must not replace the
    // user's backup (or end up there bound to the user's file while it is being opened).
    this.h.writer.cancel();
    let taken: Taken | null = null;
    try {
      taken = await this.h.backups.start();
    } catch {
      taken = null;
    }
    if (!taken) return { r: false, note: null };
    const o = await this.openBackup(taken);
    const note = o.r === true && o.kept ? KEPT_NOTE : o.r === true && !taken.own && o.used ? restoreMessage(taken) : null;
    return { r: o.r, note };
  }

  /** Opens a backup taken over; adopts it when its project is open, otherwise lets it go (it stays as it was). */
  async openBackup(t: Taken): Promise<BackupOpen> {
    let o: BackupOpen = { r: false, used: false, kept: false };
    try {
      o = await this.openBackupData(t.data);
    } finally {
      if (o.r === true && !o.kept) t.adopt();
      else t.abandon();
    }
    return o;
  }

  async openBackupData(data: BackupData): Promise<BackupOpen> {
    const { store } = this.h;
    let kept = false;
    const res = (r: boolean | 'stale', used = false): BackupOpen => ({ r, used, kept });
    /** Opened from the file: a backup with unsaved changes that differ from it is kept. */
    const fromFile = (content: string) => {
      const p = normalizeProject(JSON.parse(content));
      if (data.pending) {
        try {
          kept = !sameContent(p, normalizeProject(data.project));
        } catch {
          kept = true;
        }
      }
      return p;
    };
    const l = data.loc as Location | undefined;
    const loc: Location = l && ['local', 'drive', 'memory'].includes(l.kind) ? l : { kind: 'memory' };
    const name = data.name || 'Bez názvu';
    const o = this.h.attempts.begin();
    try {
      if (loc.kind === 'local' && isTauri()) {
        const { join } = await import('@tauri-apps/api/path');
        const content = await store.openLocal(await join(loc.dir, loc.file), o.still);
        if (!o.still()) return res('stale'); // the user opened something else meanwhile: that one stays
        this.h.load(fromFile(content));
        return res(true);
      }
      if (loc.kind === 'drive') {
        const content = await store.openDrive(loc.fileId, '', o.still);
        if (!o.still()) return res('stale');
        this.h.load(fromFile(content));
        return res(true);
      }
    } catch (e) {
      kept = false;
      if (this.h.attempts.overtaken(o, e)) return res('stale');
      /* fall back to the backup below */
    }
    if (!o.still()) return res('stale');
    try {
      this.h.load(normalizeProject(data.project));
      store.set(loc, name);
      // Write the backup to the file when possible – a Drive project only when no other window edits it (D-071).
      if (loc.kind !== 'memory') {
        const mine = await store.claimLock();
        // Another project opened while waiting for the lock: it owns the app now (nothing of this backup).
        if (!o.still()) return res('stale', true);
        if (mine) store.changed();
      } else this.h.writer.continueFrom(data);
      o.done = true;
      this.h.setPendingShared(data.guestPid ?? null);
      this.h.setDirty(!!data.dirty);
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
  async restoreBackup(id: string): Promise<{ msg: string | null; opened?: BackupOpen & { data: BackupData } }> {
    const info = (await this.h.backups.list()).find((b) => b.id === id);
    if (info?.elsewhere) return { msg: 'Tento soubor je otevřený v jiném okně. Stáhněte zálohu jako soubor, nebo ji zahoďte.' };
    const t = await this.h.backups.take(id);
    if (!t) return { msg: 'Tuto zálohu už obnovilo nebo zahodilo jiné okno.' };
    // A pending backup of the project open until now must not land while the backup is being opened.
    this.h.writer.cancel();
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
    const o = await this.openBackup(t);
    if (o.r !== true) return { msg: o.r === 'stale' ? null : 'Zálohu se nepodařilo otevřít.' };
    this.h.afterOpen();
    return { msg: null, opened: { ...o, data: t.data } };
  }

  /** A project file (or a Fountain screenplay) on the device. Throws what failed (reported already). */
  async openPath(path: string) {
    const { store } = this.h;
    if (!(await this.h.beforeSwitch())) return;
    const o = this.h.attempts.begin();
    try {
      // The name first: nothing may wait between binding the store to the file and loading its content.
      const { basename } = await import('@tauri-apps/api/path');
      const name = await basename(path);
      if (!o.still()) return;
      const content = await store.openLocal(path, o.still);
      // A newer opening took over while waiting: it owns the project (never this content in its file).
      if (!o.still()) return;
      await this.loadContent({ path, name, content }, o);
      // Projects in Documents/AIDraft are listed in the Hub anyway; remember the others.
      if (!path.startsWith(await store.localBase())) this.h.addRecent(path, name);
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return;
      this.h.attempts.fail(o);
      this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
  }

  async openDrive(f: { id: string; name: string }) {
    if (!(await this.h.beforeSwitch())) return;
    const o = this.h.attempts.begin();
    try {
      const content = await this.h.store.openDrive(f.id, projectNameFromFile(f.name), o.still);
      if (!o.still()) return;
      this.h.load(normalizeProject(JSON.parse(content)));
      o.done = true;
      this.h.afterOpen();
    } catch (e) {
      if (this.h.attempts.overtaken(o, e)) return;
      this.h.attempts.fail(o);
      this.h.notify(`Projekt z Google Disku se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
    }
  }

  /** A new project from a template. False when not created here (cancelled, overtaken). */
  async newProject(p: Project, name: string, where: 'local' | 'drive'): Promise<boolean> {
    const { store } = this.h;
    if (!(await this.h.beforeSwitch())) return false;
    const o = this.h.attempts.begin();
    try {
      // Not bound to the previous file while the new content is shown: a save or a merge of the
      // previous project still running must not reach it (D-037, K0).
      store.set({ kind: 'memory' }, name);
      this.h.load(p);
    } catch (e) {
      this.h.attempts.fail(o);
      throw e;
    }
    try {
      if (where === 'drive') await store.createDrive(name, o.still);
      else if (isTauri()) await store.createLocal(name, undefined, o.still);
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

  /** A file chosen in the browser (no path): opened unsaved. Throws what failed (reported already). */
  async openChosen(pick: () => Promise<OpenedFile | null>) {
    if (!(await this.h.beforeSwitch())) return;
    // Chosen first: cancelling the file dialog never cancels another opening still running.
    let o: OpenAttempt | null = null;
    try {
      const f = await pick();
      if (!f) return;
      o = this.h.attempts.begin();
      await this.loadContent(f, o);
    } catch (e) {
      if (o && this.h.attempts.overtaken(o, e)) return;
      if (o) this.h.attempts.fail(o);
      this.h.notify(`Soubor se nepodařilo otevřít.\n${this.h.errMsg(e)}`);
      throw e;
    }
  }

  /** Loads a JSON project or imports a Fountain screenplay (imports get their own project folder). */
  async loadContent(f: OpenedFile, o: OpenAttempt) {
    const { store } = this.h;
    const isJson = /\.json$/i.test(f.name) || f.content.trimStart().startsWith('{');
    if (isJson) {
      this.h.load(normalizeProject(JSON.parse(f.content)));
      // Only a project file binds the store when it is opened (.txt / .fountain with a project
      // inside don't): anything else must not stay bound to the previously open file.
      if (!f.path || !opensAsProjectFile(f.name)) store.set({ kind: 'memory' }, projectNameFromFile(f.name));
    } else {
      const { meta, blocks } = parseFountain(f.content);
      const p = newProject(blocks);
      p.meta = { ...p.meta, ...meta };
      const name = sanitizeName(meta.title || projectNameFromFile(f.name));
      store.set({ kind: 'memory' }, name); // not bound to the previous file (D-037, K0)
      this.h.load(p);
      if (isTauri()) await store.createLocal(name, undefined, o.still);
      else store.set({ kind: 'memory' }, name);
    }
    if (!o.still()) throw new StaleOpen();
    o.done = true;
    this.h.afterOpen();
  }

  /** A colleague's shared project shown (the live copy). */
  loadShared(p: unknown, title: string) {
    const o = this.h.attempts.begin();
    try {
      this.h.load(normalizeProject(p));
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
  async reloadTakenOver(fileId: string, name: string): Promise<string | null> {
    const { store } = this.h;
    const o = this.h.attempts.begin();
    try {
      const content = await store.openDrive(fileId, name, o.still);
      if (!o.still()) {
        store.releaseLock(fileId);
        return null;
      }
      this.h.load(normalizeProject(JSON.parse(content)));
      o.done = true;
      this.h.afterOpen();
      return null;
    } catch (e) {
      const quiet = this.h.attempts.overtaken(o, e);
      if (!quiet) this.h.attempts.fail(o);
      store.releaseLock(fileId); // only while held without the project loaded under it
      return quiet ? null : `Úpravy se nepodařilo převzít – projekt nejde znovu načíst.\n${this.h.errMsg(e)}`;
    }
  }
}
