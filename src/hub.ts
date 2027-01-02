/**
 * Projects Hub – the start page: continue the last project, create a new one from a template
 * (in the computer or on Google Drive), open projects from Documents/AIDraft, Google Drive,
 * projects shared with me and other recent files.
 */
import { announce } from './announce';
import type { StartOpening } from './opening';
import type { CloudController } from './cloud/controller';
import { DriveFile, fileTitle, listDriveProjects } from './cloud/drive';
import type { CloudProjectInfo, Invitation } from './cloud/firestore';
import type { ListEar, ListWhy } from './cloud/serverwait';
import { DriveAuthError } from './cloud/auth';
import { locKeyOf, noteDriveNames, type DroppedVersion, type LocalProject, type NewProjectTarget, type ProjectStore, type UnsentDamaged } from './store';
import { RecentFile, TemplateId, TEMPLATES } from './templates';
import { menuButton, showContextMenu } from './contextmenu';
import { formatDate } from './identity';
import { discardBlock, LEGACY_ID, LEGACY_RECENT_MS, sameBackups, sameProject, TRY_AGAIN, type BackupDiscard, type BackupInfo } from './local/backup';
import { DELETE_MSG, type DeleteResult, type DeviceCopy } from './local/devicecopies';
import { armDownload, ask, baseName, notify, sizeLabel, type ArmedDownload, type Prepared } from './fileio';
import { within } from './libraries';
import { localLockKey } from './local/projectlock';
import { imageBlob, showableImage } from './imagedata';
import { NO_CLOUD, NO_CLOUD_LAST } from './cloud/nocloud';
import { errText, isForbidden } from './local/access';
import { connectivity } from './local/connectivity';

const RECENT_MIN = LEGACY_RECENT_MS / 60_000;
/** „Zahodit“ that removed nothing: why (every result but 'done' – the compiler checks a new one is covered). */
const DISCARD_MSG: Record<Exclude<BackupDiscard, 'done'>, string> = {
  changed: 'Záloha se mezitím změnila nebo ji převzalo jiné okno – nic nebylo zahozeno.',
  elsewhere: 'Soubor této zálohy se mezitím otevřel v jiném okně – nic nebylo zahozeno. Zavřete to okno, pak ji půjde zahodit.',
  recent: `Záloha se změnila před méně než ${RECENT_MIN} minutami – okno, které ji zapisuje, možná ještě běží. Zahodit ji půjde ${RECENT_MIN} minut po poslední změně, stáhnout hned.`,
};
import { networkDirs } from './network';
import { localKeyOfPath } from './newerseen';
import { cleanShortText, iso, stripInvisible } from './shorttext';
import { getSetting } from './settings';
import { personSlot } from './accountkeys';
import { hubStatusNames, statusesOf } from './hubstatus';

export interface HubHost {
  cloud: CloudController;
  store: ProjectStore;
  current(): { name: string; where: string } | null;
  /** `current` is the untouched sample: a project that could not be opened is „Pokračovat“ instead (#656). */
  sampleShown?(): boolean;
  /** The project worked on last needs the cloud this build doesn't have (#668). */
  cloudLast?(): boolean;
  /** The project the start of this window is still opening (D-242): „Pokračovat“ is this one; null = none. */
  opening?(): StartOpening | null;
  continueCurrent(): void;
  /** The page was hidden (left for a project). */
  hidden?(): void;
  /** The device's settings (D-067). */
  openSettings(): void;
  newProject(template: TemplateId, title: string, where: NewProjectTarget): Promise<void>;
  openFile(): Promise<void>;
  /** Importovat scénář… (#301) – the button only when given. */
  importFile?(): Promise<void>;
  openLocal(p: LocalProject): Promise<void>;
  openDrive(f: DriveFile): Promise<void>;
  openShared(pid: string): Promise<void>;
  /** „Uložit jako…“ of the own shared project without a file (#831): opened, then the place is asked for. */
  saveShared?(pid: string): Promise<void>;
  trashDrive(f: DriveFile): Promise<boolean>;
  openRecent(r: RecentFile): Promise<void>;
  recent(): RecentFile[];
  forgetRecent(path: string): void;
  isDesktop(): boolean;
  /** Abandoned crash-recovery backups of windows that ended (D-073). */
  backups(): Promise<BackupInfo[]>;
  /** „Obnovit“: a message for the card, or null (done / cancelled). */
  restoreBackup(id: string): Promise<string | null>;
  /** „Stáhnout“: the file to save, or why not. The backup stays. */
  downloadBackup(id: string): Promise<Prepared | string>;
  /** „Zahodit“ (confirmed in the card): 'changed' = another window has it now, or it changed since shown (`at`); 'elsewhere' = its file is open in another window now (#67). */
  discardBackup(id: string, at: number): Promise<BackupDiscard>;
  /** „Otevřít“ a version kept when a colleague's sharing ended (#60): a message for the card, or null. */
  openRescued(pid: string): Promise<string | null>;
  /** Unsent changes of Drive projects whose file on Drive is damaged (#78). */
  unsentDamaged(): Promise<UnsentDamaged[]>;
  /** „Otevřít jako neuložený“: a message for the card, or null. */
  openUnsent(u: UnsentDamaged): Promise<string | null>;
  /** „Stáhnout“: the file to save. Nothing is dropped. */
  downloadUnsent(u: UnsentDamaged): Promise<Prepared | string>;
  /** „Zahodit“ (confirmed in the card): a message for the card, or null (done). */
  discardUnsent(u: UnsentDamaged): Promise<string | null>;
  /** Discarded versions kept until deleted (#78). */
  droppedVersions(): Promise<DroppedVersion[]>;
  openDropped(d: DroppedVersion): Promise<string | null>;
  downloadDropped(d: DroppedVersion): Promise<Prepared | string>;
  deleteDropped(d: DroppedVersion): Promise<boolean>;
  /** Conflict copies and image versions kept in this device for the account signed in now (#115, #35). */
  deviceCopies(): Promise<DeviceCopy[]>;
  /** Its content, or null (gone / another account's). */
  readDeviceCopy(key: string): Promise<string | null>;
  /** „Otevřít jako neuložený“ a project copy: a message for the card, or null. */
  openDeviceCopy(key: string): Promise<string | null>;
  /** „Zahodit“ (confirmed in the card): only the version shown (`at`). */
  deleteDeviceCopy(key: string, at: number): Promise<DeleteResult>;
  /** A network folder whose access is not confirmed in this run (#115): true = reachable now. */
  confirmFolder?(dir: string): Promise<boolean>;
  /** Project libraries (D-164, desktop): their folders. */
  libraries?(): Promise<string[]>;
  /** „Přidat jako knihovnu“ (a network folder): the folder dialog from `dir`; null = cancelled; throws why it failed. */
  addLibrary?(dir: string): Promise<'added' | 'already' | null>;
  /** Projects this device found saved by a newer EZDraft (#144): `local:<dir>/<file>` / `drive:<id>`. */
  newerKeys?(): Set<string>;
  /** A TV season / an episode of one (#361, D-180), as this device knows it: its card's badge. */
  seasonKind?(key: string): 'season' | 'episode' | null;
  /** Projects another window of this device edits now (#55, D-071 edit locks): `drive:<id>`. */
  editedElsewhere?(): Promise<Set<string>>;
}

type Rescued = { pid: string; title: string; at: number };

/** Header filters of the project lists (not the storage choice of a new project). */
type HubFilter = 'all' | 'local' | 'network' | 'cloud';
const FILTERS: { id: HubFilter; label: string }[] = [
  { id: 'all', label: 'Všechno' },
  { id: 'local', label: 'Lokální' },
  { id: 'network', label: 'Network' },
  { id: 'cloud', label: 'Cloud' },
];

// Project names come from files, Drive, other devices and accounts: every text of the Hub is shown
// without invisible characters (D-120 – a bidi control in a name can't turn the text around it).
function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = stripInvisible(text);
  return e;
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', stripInvisible(label));
  return b;
}

// A raw file system error in Czech (#485).
const errMsg = errText;
/** Its folder, when it is named otherwise than the project's file (#822): two cards of one name are told apart. */
const inFolder = (p: LocalProject): string => {
  const folder = baseName(p.dir);
  return folder.toLowerCase() === p.name.toLowerCase() ? '' : ` · složka „${iso(folder)}“`;
};

/** What a colleague's shared project allows the account: its role by e-mail (D-183), otherwise the link. */
function sharedAccess(p: CloudProjectInfo): string {
  if (p.member === 'admin') return 'správce';
  if (p.member === 'editor' || p.link === 'edit') return 'úpravy';
  if (p.member === 'viewer' || p.link === 'view') return 'jen čtení';
  return 'sdílení vypnuto';
}
/** A device copy's card id (its key may hold ':' and '~' – always looked up with CSS.escape). */
const devId = (d: DeviceCopy) => `dc-${d.key}`;

export class ProjectsHub {
  private root: HTMLElement;
  private body: HTMLElement;
  private query = '';
  /** The script's status filter (#348, D-174): '' = all, else a status' name as this device remembers it. */
  private statusQ = '';
  private filter: HubFilter = 'all';
  /** The invitations' answer buttons drawn now (#566 2): they follow the connection. */
  private answerBtns = new Set<HTMLButtonElement>();
  private local: LocalProject[] = [];
  private network: LocalProject[] = [];
  /** Projects in the project libraries (D-164) and their folders. */
  private libProjects: LocalProject[] = [];
  private libDirs: string[] = [];
  /** Network folders that need access confirmed in this run (#115). */
  private netLocked: string[] = [];
  private netDirs = networkDirs();
  private drive: DriveFile[] | null = null;
  private shared: CloudProjectInfo[] = [];
  /** Invitations waiting for the account (D-191). */
  private invites: Invitation[] = [];
  /** Messages shown above the invitations until the lists are drawn again (D-191). */
  private inviteMsg = '';
  /** The accounts an answer to an invitation is being sent for (D-215: another account's never holds this one's). */
  private answering = new Set<string | null>();
  private get account(): string | null {
    return this.host.cloud.user?.uid ?? null;
  }
  /** An invitation is being answered (its buttons are disabled). */
  private get inviteBusy(): boolean {
    return this.answering.has(this.account);
  }
  /** Invitations answered (or found invalid) during this visit: never shown again by a late list (#560). */
  private answered = new Set<string>();
  /** When the invitations were last read because the window came back (#560: at most every 30 s). */
  private invitesReadAt = 0;
  private invitesGen = 0;
  /** Why „Sdíleno se mnou“ / the invitations are not the server's now (#597); null = they are (or nobody is signed in). */
  private cloudWhy: Record<'shared' | 'invites', ListWhy | null> = { shared: null, invites: null };
  /** Ends what still waits for the server's answer. */
  private asking: AbortController | null = null;
  private retrying = false;
  /** The first word about the cloud's lists is still awaited. */
  private cloudPending = false;
  /** Asked for (or the network came back) while the lists were being read: once more after it. */
  private retryDue = false;
  /** The lists changed while the focus (or an open question) kept them as they are: drawn once it leaves. */
  private redrawDue = false;
  private noteEl: { box: HTMLElement; text: HTMLElement; again: HTMLButtonElement } | null = null;
  private backups: BackupInfo[] = [];
  /** Versions of colleagues' projects kept when their sharing ended (#60). */
  private rescued: Rescued[] = [];
  private unsent: UnsentDamaged[] = [];
  private dropped: DroppedVersion[] = [];
  /** Kept in this device when a merge could not take them (#115, #35). */
  private devCopies: DeviceCopy[] = [];
  /** The result of a recovery action whose card is gone (discarded, repaired): shown above the lists. */
  private recoveryNote: string | null = null;
  /** Messages shown in a backup's card (by id) until the list is drawn again. */
  private backupMsg = new Map<string, string>();
  private msgSaid = new Map<string, string>();
  /** A backup action is running (the cards' buttons are disabled). */
  private backupBusy = false;
  /** Every read of the backup list: only the newest result is shown (#67). */
  private backupsGen = 0;
  /** The backups are being read again because the window came back (#67). */
  private refreshing = false;
  private driveError: string | null = null;
  private loading = false;
  /** A pointer is pressed on the page. */
  private pressed = false;
  private template: TemplateId = 'film';
  /** The new project's name as typed: kept when the page is drawn again (its lists loaded – #544). */
  private newTitle = '';
  private target: NewProjectTarget = 'local';
  visible = false;

  constructor(private host: HubHost) {
    this.root = h('section', 'hub');
    this.root.id = 'hub';
    this.root.hidden = true;
    this.root.setAttribute('aria-label', 'Projekty');
    this.body = h('div', 'hub-inner');
    this.root.append(this.body);
    document.body.append(this.root);
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.host.current()) {
        e.preventDefault();
        // It failed just now (D-242): never the sample instead.
        if (!this.settling) this.chooseCurrent();
      }
    });
    const redraw = () => this.redrawDue && this.visible && !this.loading && this.redrawLists();
    this.root.addEventListener('focusout', () => {
      if (this.redrawDue) setTimeout(redraw, 0);
    });
    // Never drawn again between a press and its click: the click would be lost.
    let released = 0;
    this.root.addEventListener('pointerdown', () => {
      clearTimeout(released);
      this.pressed = true;
    });
    for (const up of ['pointerup', 'pointercancel']) {
      window.addEventListener(up, () => {
        clearTimeout(released);
        // By touch the click comes a moment after it.
        released = window.setTimeout(() => {
          this.pressed = false;
          redraw();
        }, 50);
      });
    }
    host.cloud.subscribe(() => {
      if (this.visible) void this.reload();
    });
    // Back in this window: another one may have been closed or opened meanwhile – the backups only (#67).
    const back = () => {
      if (document.visibilityState !== 'hidden') {
        void this.refreshBackups();
        void this.refreshElsewhere();
        void this.refreshInvites();
      }
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    // The invitations' answers follow the connection (#566 2): never pressable offline, read again when back.
    connectivity.onChange('firebase', (on) => {
      if (!this.visible) return;
      this.syncInviteButtons();
      if (!on) return;
      if (this.cloudUnread()) void this.retryCloud();
      else void this.refreshInvites();
    });
  }

  /** `focus` false: the caller places the focus once the lists are read (showUnsent). */
  show(focus = true): Promise<void> {
    this.visible = true;
    this.inviteMsg = '';
    this.answered.clear();
    this.root.hidden = false;
    document.body.classList.add('hub-open');
    this.netDirs = networkDirs();
    this.render();
    const loaded = this.reload();
    if (focus) requestAnimationFrame(() => this.root.querySelector<HTMLElement>('.hub-again .btn.primary, .hub-nocloud, .hub-card:not([hidden]) > .hub-primary, .hub-new .hub-primary')?.focus());
    return loaded;
  }

  hide() {
    if (this.visible) this.recoveryNote = null; // read by now, not said again next time
    this.visible = false;
    this.asking?.abort(); // nothing waits for the server unseen
    this.root.hidden = true;
    this.body.querySelector('.hub-again')?.remove(); // a question open in it is over
    this.newTitle = '';
    document.body.classList.remove('hub-open');
    this.host.hidden?.();
  }

  /** „Pokračovat v psaní“ chosen before the project was open (D-242): now. */
  goOn() {
    this.host.continueCurrent();
  }

  /** „Pokračovat v psaní“ (Escape too): of a project still being opened it is said that it will be shown by itself. */
  private chooseCurrent() {
    const o = this.host.opening?.();
    if (o && !o.go) announce(o.id ? 'Projekt se ukáže, jakmile bude otevřený.' : 'Zjišťuji, co bylo naposledy otevřené.');
    this.host.continueCurrent();
  }

  /** The backups as read now – the one the start could not open is among them. */
  private gotBackups(b: BackupInfo[]) {
    this.backups = b;
    this.settling = null;
  }

  /** What the start was opening, until the backups are read again after it failed (never the sample meanwhile, D-242). */
  private settling: StartOpening | null = null;
  /** The last one shown, and the backup whose opening was said. */
  private wasOpening: StartOpening | null = null;
  private saidOpening: string | null = null;

  /** The project being opened by the start is another one, goes on or is over (D-242). */
  startChanged() {
    const now = this.host.opening?.() ?? null;
    const was = this.wasOpening;
    this.wasOpening = now;
    if (now || !was?.id || !this.host.sampleShown?.()) {
      this.settling = null;
      this.paintStart();
      return;
    }
    // It could not be opened: offered again (#656) as soon as the backups are read.
    this.settling = was;
    const gen = ++this.backupsGen;
    void this.host
      .backups()
      .catch(() => null)
      .then((b) => {
        // Read again by something else meanwhile (the page just shown): that one replaces it when it is there.
        if (b && (gen === this.backupsGen || this.settling === was)) this.gotBackups(b);
        else if (this.settling === was) this.settling = null;
        this.paintStart();
      });
  }

  /** „Pokračovat“ as the start left it; nothing moves under a press (its click would be lost) – only words may change. */
  private paintStart() {
    if (!this.visible) return;
    if (this.pressed && !(this.opening() && this.body.querySelector('.hub-opening'))) return void setTimeout(() => this.paintStart(), 100);
    this.paintAgain();
    // Open (or none): the name and place of the project shown now.
    if (!this.opening()) this.paintCurrent();
  }

  private opening(): StartOpening | null {
    return this.host.opening?.() ?? this.settling;
  }

  /** The lists shown are not what they were (#831). */
  listsChanged() {
    if (this.visible) void this.reload();
  }

  /** The account the lists were read for. */
  private listsFor: string | null = null;

  private async reload() {
    const c = this.host.cloud;
    this.loading = true;
    const uid = c.user?.uid ?? null;
    // Another account (D-204): nothing of the previous one is shown while its own lists are read.
    if (uid !== this.listsFor) {
      this.listsFor = uid;
      this.backups = [];
      this.shared = [];
      this.rescued = [];
      this.devCopies = [];
      this.unsent = [];
      this.dropped = [];
      this.invites = [];
      this.drive = null;
      this.recoveryNote = null;
      this.inviteMsg = '';
      this.asking?.abort(); // its answer still on the way (#597)
      this.invitesGen++; // … also refreshInvites'
      this.cloudWhy = { shared: null, invites: null };
      this.answered.clear();
      this.backupMsg.clear();
      this.driveError = null;
    }
    const gen = ++this.backupsGen;
    this.render();
    const lists = await this.recoveryLists();
    // The account changed while reading: its own reading (started by the change) fills the lists.
    const stale = () => (c.user?.uid ?? null) !== uid;
    if (stale()) return;
    [this.unsent, this.dropped, this.devCopies] = lists;
    const listedAt = Date.now();
    const cloud = this.askCloud();
    const backupsRead = this.host.backups().catch(() => [] as BackupInfo[]);
    // „Pokračovat“ doesn't wait for slow lists (Drive, a network folder) – #656.
    void backupsRead.then((b) => {
      if (stale() || !this.loading || !this.visible || gen !== this.backupsGen) return;
      const before = this.listedBackups();
      this.gotBackups(b);
      // Nothing moves under a press; a question open stays: drawn with the lists then.
      if (this.pressed || this.cardInUse(this.body.querySelector('.hub-again'))) return;
      // The others neither (the one left for another project is there at once, D-242).
      if (sameBackups(before, this.listedBackups()) || !this.redrawLists()) this.paintAgain();
    });
    const [local, drive, backups, rescued, network, libs] = await Promise.all([
      this.host.store.listLocal().catch(() => [] as LocalProject[]),
      c.hasDrive
        ? listDriveProjects().catch((e) => {
            this.driveError = e instanceof DriveAuthError ? 'drive-auth' : errMsg(e);
            return null;
          })
        : Promise.resolve(null),
      backupsRead,
      c.listRescued().catch(() => [] as Rescued[]),
      this.listNetwork(),
      this.listLibraries(),
    ]);
    if (stale()) return;
    this.libProjects = libs;
    if (drive) this.driveError = null;
    // Their names as on Drive now: a conflict copy is named after them (#34 6c).
    if (drive) noteDriveNames(drive, listedAt);
    this.local = local;
    this.network = network;
    this.drive = drive;
    // A backup action ended meanwhile: its list is newer than this one (#67).
    if (gen === this.backupsGen) this.gotBackups(backups);
    this.rescued = rescued;
    // Read after the lists (a Drive listing may take seconds; one local query), the newest read wins (#55).
    const eg = ++this.elsewhereGen;
    const elsewhere = await this.readElsewhere();
    if (eg === this.elsewhereGen) this.elsewhere = elsewhere;
    this.loading = false;
    if (this.visible) this.render();
    // The projects of this device never wait for the cloud's (#597).
    if (this.cloudPending) {
      await cloud;
      if (this.visible && !this.loading) this.redrawLists();
    }
    this.retryIfDue();
  }

  /**
   * „Sdíleno se mnou“ and the invitations (#597): done as soon as something is known – the server's answer, or after
   * a few seconds what this device remembers (and why). The server's later answer is shown when it comes.
   */
  private async askCloud(): Promise<void> {
    this.asking?.abort();
    if (!this.visible) return; // left before it was asked
    this.cloudPending = true;
    const asking = (this.asking = new AbortController());
    const c = this.host.cloud;
    const { signal } = asking;
    const ask = async <T>(part: 'shared' | 'invites', list: (ear: ListEar<T>) => Promise<T[]>, take: (l: T[]) => void) => {
      let heard = false;
      const told = (l: T[], why: ListWhy | null) => {
        if (signal.aborted) return;
        const later = heard;
        heard = true;
        take(l);
        this.cloudWhy[part] = why;
        if (later && !this.loading && !this.retrying) this.redrawLists();
      };
      // Never holds up or fails the lists (D-191).
      const l = await Promise.resolve().then(() => list({ signal, told })).catch(() => [] as T[]);
      if (!heard) told(l, null);
    };
    await Promise.all([
      ask<CloudProjectInfo>('shared', (ear) => c.listShared(ear), (l) => (this.shared = l)),
      ask<Invitation>('invites', (ear) => c.listInvites(ear), (l) => {
        this.invites = l.filter((v) => !this.answered.has(v.pid));
        this.invitesGen++;
        this.invitesReadAt = Date.now();
      }),
    ]);
    if (this.asking === asking) this.cloudPending = false;
  }

  private cloudUnread(): ListWhy | null {
    const { shared, invites } = this.cloudWhy;
    return (['offline', 'refused', 'failed', 'silent'] as const).find((w) => shared === w || invites === w) ?? null;
  }

  /** „Zkusit znovu“, or the network is back: only the lists from the cloud are asked for again. */
  private async retryCloud() {
    if (!this.visible) return;
    if (this.retrying || this.loading || this.cloudPending) return void (this.retryDue = true);
    this.retrying = true;
    this.redrawLists();
    await this.askCloud();
    this.retrying = false;
    if (this.visible) this.redrawLists();
    this.retryIfDue();
  }

  private retryIfDue() {
    if (!this.retryDue || this.loading || this.cloudPending) return;
    this.retryDue = false;
    if (this.cloudUnread()) void this.retryCloud();
  }

  /** The lists drawn again while the page is used: the focus stays on the same control. False = left for the next drawing. */
  private redrawLists(): boolean {
    const lists = this.body.querySelector<HTMLElement>('.hub-lists');
    const f = document.activeElement;
    const inLists = !!lists && !!f && lists.contains(f);
    const label = inLists ? f!.getAttribute('aria-label') : null;
    // A control without a name would lose the focus, a question open in a card its answer: drawn once it is left.
    this.redrawDue = this.pressed || (inLists && !label) || !!this.body.querySelector('.hub-lists .hub-backup-confirm, .hub-again .hub-backup-confirm');
    // Said at once whatever keeps the lists; it stays while they do – and nothing moves under a press.
    // „Načítám…“ never stays once it is over.
    if (!this.pressed && (!this.redrawDue || this.cloudUnread() || this.noteLoading)) this.paintNote();
    if (this.redrawDue) return false;
    // More of them may have the same name („Další akce“): the one in the same place.
    const named = () => Array.from(this.body.querySelectorAll<HTMLElement>('.hub-lists [aria-label]')).filter((e) => e.getAttribute('aria-label') === label && !e.closest('[hidden]'));
    const at = label ? named().indexOf(f as HTMLElement) : -1;
    this.renderLists();
    if (!label) return true;
    const same = named()[at] as HTMLElement | undefined;
    (same ?? this.body.querySelector<HTMLElement>('.hub-tools .hub-search'))?.focus();
    return true;
  }

  /** Said above the lists from the cloud while they are not the server's (#597) – one element, so a change is announced. */
  private cloudNote(): HTMLElement {
    if (!this.noteEl) {
      const box = h('div', 'hub-note hub-cloud-note');
      const text = h('p', 'small');
      text.setAttribute('role', 'status');
      const again = btn('btn small', 'Zkusit znovu', 'Zkusit znovu načíst sdílené projekty a pozvánky');
      again.addEventListener('click', () => this.retrying || void this.retryCloud());
      box.append(text, again);
      this.noteEl = { box, text, again };
    }
    this.paintNote();
    return this.noteEl.box;
  }

  /** The note says „Načítám…“. */
  private noteLoading = false;

  private paintNote() {
    if (!this.noteEl) return;
    const { box, text, again } = this.noteEl;
    const why = this.cloudUnread();
    this.noteLoading = !!why && this.retrying;
    // The focus never stays on what disappears: to „Zpět“ of the question open in a card, if there is one.
    if (!why && box.contains(document.activeElement)) this.body.querySelector<HTMLElement>('.hub-lists .hub-backup-confirm button:last-of-type')?.focus();
    box.hidden = !why;
    if (!why) return;
    const { shared, invites } = this.cloudWhy;
    const what = shared && invites ? 'Sdílené projekty a pozvánky' : shared ? 'Sdílené projekty' : 'Pozvánky';
    const reason = {
      offline: 'Zařízení je offline.',
      silent: 'Server sdílených projektů zatím neodpověděl (pomalé připojení, nebo je vyčerpaný denní limit cloudu).',
      refused: 'Server teď požadavky nepřijímá (nejspíš je vyčerpaný denní limit cloudu).',
      failed: 'Načtení ze serveru se nepodařilo dokončit.',
    }[why];
    const some = (shared && this.shared.length) || (invites && this.invites.length);
    const now = this.retrying
      ? 'Načítám sdílené projekty a pozvánky ze serveru…'
      : `${reason} ${what} ze serveru teď nejde načíst – ${some ? 'vidíte jen to, co je uložené v tomto zařízení, a nemusí to být aktuální' : 'v tomto zařízení nic z nich uložené není'}.${why === 'silent' || why === 'offline' ? ' Doplní se, jakmile server odpoví.' : ''}`;
    if (text.textContent !== now) text.textContent = now;
    // Not `disabled` while it runs: the focus would be lost.
    if (this.retrying) again.setAttribute('aria-disabled', 'true');
    else again.removeAttribute('aria-disabled');
  }

  /** The network folders' projects; a folder that only lacks access is remembered for its card (#115). */
  private async listNetwork(): Promise<LocalProject[]> {
    const locked: string[] = [];
    const lists = await Promise.all(
      this.netDirs.map((d) =>
        this.host.store.listLocal(d).catch((e: unknown) => {
          if (isForbidden(e)) locked.push(d);
          return [] as LocalProject[];
        }),
      ),
    );
    this.netLocked = this.host.confirmFolder ? locked : [];
    return lists.flat().sort((a, b) => b.modified - a.modified);
  }

  /** The project libraries' projects (D-164); a library that is gone or unreadable lists none. */
  private async listLibraries(): Promise<LocalProject[]> {
    const dirs = this.host.libraries ? await this.host.libraries().catch(() => [] as string[]) : [];
    this.libDirs = dirs;
    const lists = await Promise.all(dirs.map((d) => this.host.store.listLocal(d).catch(() => [] as LocalProject[])));
    return lists.flat().sort((a, b) => b.modified - a.modified);
  }

  /** „Přidat jako knihovnu“ for a network folder (D-164): picked again in the dialog, then the lists are read again. */
  private async addAsLibrary(d: string, say?: HTMLElement) {
    const r = await this.host.addLibrary!(d).catch((e: unknown) => errMsg(e));
    const text =
      r === 'added' ? 'Složka je přidaná mezi knihovny projektů.'
      : r === 'already' ? 'Složka už mezi knihovnami projektů je.'
      : r === null ? ''
      : `Složka se mezi knihovny nepřidala: ${r}`;
    if (say) say.textContent = text;
    else if (text) void notify(text);
    if (r === 'added') await this.reload();
  }

  /** A network folder that needs access confirmed (#115): a card that asks, then the lists are read again. */
  private lockedCard(d: string): HTMLElement {
    const card = h('article', 'hub-card hub-locked');
    // An id without spaces (aria-labelledby is a list of ids, G4 Z5).
    const id = `nl-${this.netDirs.indexOf(d)}`;
    card.setAttribute('aria-labelledby', id);
    const t = h('strong', 'hub-title', d.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || d);
    t.id = id;
    const b = btn('btn', 'Potvrdit přístup', `Potvrdit přístup ke složce ${d}`);
    const say = h('p', 'small hub-locked-msg hub-dl-msg');
    say.setAttribute('role', 'status');
    b.addEventListener('click', async () => {
      b.disabled = true;
      const ok = await this.host.confirmFolder!(d).catch(() => false);
      b.disabled = false;
      if (!ok) {
        say.textContent = 'Přístup se nepotvrdil – zkuste to znovu.';
        b.focus();
        return;
      }
      await this.reload();
      this.body.querySelector<HTMLElement>('.hub-tools .hub-search')?.focus();
    });
    card.append(
      t,
      h('span', 'muted small hub-path', d),
      h('span', 'small', 'Složka je mimo Dokumenty, Plochu a Stažené soubory. Potvrďte k ní přístup, aby se ukázaly její projekty.'),
      b,
    );
    // Kept as a project library (D-164): no confirming at every start.
    if (this.host.addLibrary) {
      const lib = btn('btn', 'Přidat jako knihovnu', `Přidat jako knihovnu – složka ${d}`);
      lib.addEventListener('click', async () => {
        lib.disabled = true;
        await this.addAsLibrary(d, say);
        lib.disabled = false;
      });
      card.append(lib);
    }
    card.append(say);
    return card;
  }

  // ------------------------------------------------------------------ rendering

  /** Projects found saved by a newer EZDraft (#144), read for each drawing. */
  private newer = new Set<string>();
  /** Projects another window edits (#55), read with the lists and again when the window is in front. */
  private elsewhere = new Set<string>();
  private elsewhereGen = 0;

  private readElsewhere(): Promise<Set<string>> {
    return (this.host.editedElsewhere?.() ?? Promise.resolve(new Set<string>())).catch(() => new Set<string>());
  }

  /** „Otevřeno v jiném okně“ in a project card's button (#55): opening it shows it read-only. */
  private elsewhereBadge(): HTMLElement {
    const b = h('span', 'hub-badge elsewhere hub-edited', 'Otevřeno v jiném okně');
    b.title = 'Projekt teď upravuje jiné okno – tady se otevře jen ke čtení.';
    b.append(h('span', 'hub-sr', ' – tady jen ke čtení'));
    return b;
  }

  /**
   * The window is in front again: another one may have opened or closed a project – only the badges
   * change (added / removed in place), nothing is redrawn and the focus stays (#55).
   */
  private async refreshElsewhere() {
    if (!this.visible || this.loading) return;
    const gen = ++this.elsewhereGen;
    const next = await this.readElsewhere();
    if (!this.visible || this.loading || gen !== this.elsewhereGen) return;
    this.elsewhere = next;
    for (const main of this.body.querySelectorAll<HTMLElement>('.hub-project .hub-open[data-lock-key]')) {
      const on = next.has(main.dataset.lockKey!);
      const badge = main.querySelector('.hub-edited');
      if (on && !badge) main.append(this.elsewhereBadge());
      else if (!on && badge) badge.remove();
    }
  }

  private render() {
    this.newer = this.host.newerKeys?.() ?? new Set();
    // Typing the new project's name while the page is drawn again: it goes on there (#544).
    const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('hub-new-title') ? document.activeElement : null;
    const caret = typing && ([typing.selectionStart, typing.selectionEnd, typing.selectionDirection ?? undefined] as const);
    const c = this.host.cloud;
    const parts: HTMLElement[] = [];

    const head = h('header', 'hub-head');
    const brand = h('div', 'hub-brand');
    brand.append(h('strong', '', 'EZDraft'), h('span', 'muted', 'Projekty'));
    const acct = h('div', 'hub-account');
    const gear = btn('btn icon', '⚙');
    gear.setAttribute('aria-label', 'Nastavení');
    gear.title = 'Nastavení (Ctrl+,)';
    gear.addEventListener('click', () => this.host.openSettings());
    acct.append(gear);
    if (c.configured && !c.user) {
      const s = btn('btn', 'Přihlásit se');
      s.title = 'Přes Google, nebo e-mailem a heslem – pro Google Disk a sdílení s kolegy';
      s.addEventListener('click', () => void c.signInInteractive());
      acct.append(s);
    } else if (c.user) {
      if (c.user.photo) {
        const img = h('img', 'account-photo');
        img.src = c.user.photo;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        acct.append(img);
      }
      acct.append(h('span', '', c.user.name));
      if (!c.hasDrive) {
        const s = btn('btn', c.user.password && !c.user.google ? 'Připojit Google Disk' : 'Povolit Google Disk');
        s.addEventListener('click', () => void c.connectDrive());
        acct.append(s);
      }
    }
    const nav = h('nav', 'hub-seg hub-nav');
    nav.setAttribute('aria-label', 'Filtr projektů');
    for (const f of FILTERS) {
      const b = btn('hub-seg-btn', f.label);
      b.setAttribute('aria-pressed', String(this.filter === f.id));
      b.addEventListener('click', () => {
        this.filter = f.id;
        for (const x of Array.from(nav.children)) x.setAttribute('aria-pressed', String(x === b));
        this.renderLists();
        // Without the cloud its section only says so, maybe under the cards of the backups (#690).
        if (f.id === 'cloud' && !this.host.cloud.configured) {
          this.body.querySelector('.hub-why-cloud')?.scrollIntoView({ block: 'nearest' });
          announce(NO_CLOUD);
        }
      });
      nav.append(b);
    }
    head.append(brand, nav, acct);
    parts.push(head);

    const top = h('div', 'hub-top');
    const cur = this.host.current();
    if (cur) top.append(this.currentCard(cur));

    const create = h('form', 'hub-card hub-new');
    create.append(h('span', 'hub-kicker', 'Nový projekt'));
    const title = h('input', 'hub-input hub-new-title');
    title.placeholder = 'Název projektu';
    title.setAttribute('aria-label', 'Název nového projektu');
    title.value = this.newTitle;
    title.addEventListener('input', () => (this.newTitle = title.value));
    create.append(title);
    const tpl = h('div', 'hub-templates');
    for (const t of TEMPLATES) {
      const b = btn('hub-template', '');
      b.setAttribute('aria-pressed', String(this.template === t.id));
      b.append(h('strong', '', t.name), h('span', 'muted small', t.description));
      b.addEventListener('click', () => {
        this.template = t.id;
        for (const x of Array.from(tpl.children)) x.setAttribute('aria-pressed', String(x === b));
      });
      tpl.append(b);
    }
    create.append(tpl);
    const row = h('div', 'hub-row');
    const where = h('div', 'hub-seg');
    const options: [NewProjectTarget, string, boolean][] = [
      ['local', 'Lokální', true],
      ['network', 'Network', this.host.isDesktop()],
      ['drive', 'Cloud', c.hasDrive],
    ];
    if (!options.find(([v, , ok]) => v === this.target && ok)) this.target = 'local';
    const titles: Record<NewProjectTarget, string> = {
      local: 'Dokumenty › AIDraft › <název projektu>',
      network: 'Vyberete složku na síti (např. sdílený disk)',
      drive: 'Google Disk › AIDraft › <název projektu>',
    };
    for (const [v, label, ok] of options) {
      const b = btn('hub-seg-btn', label);
      b.disabled = !ok;
      b.setAttribute('aria-pressed', String(this.target === v));
      b.title = ok
        ? titles[v]
        : v === 'drive'
          ? 'Nejprve se přihlaste účtem Google s přístupem na Disk'
          : 'Síťovou složku lze vybrat v desktopové aplikaci';
      if (v === 'drive' && !c.configured) {
        // Never to be signed in to (#668): stays reachable and says why.
        b.disabled = false;
        b.setAttribute('aria-disabled', 'true');
        b.title = NO_CLOUD;
        b.addEventListener('click', () => c.explainNoCloud());
        where.append(b);
        continue;
      }
      b.addEventListener('click', () => {
        this.target = v;
        for (const x of Array.from(where.children)) x.setAttribute('aria-pressed', String(x === b));
      });
      where.append(b);
    }
    const make = btn('btn primary', 'Vytvořit');
    make.type = 'submit';
    if (!cur) make.classList.add('hub-primary');
    row.append(where, make);
    create.append(row);
    create.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.host.newProject(this.template, title.value, this.target);
    });
    top.append(create);
    parts.push(top);

    const tools = h('div', 'hub-tools');
    const search = h('input', 'hub-input hub-search');
    search.type = 'search';
    search.placeholder = 'Hledat projekty…';
    search.value = this.query;
    search.setAttribute('aria-label', 'Hledat projekty');
    search.addEventListener('input', () => {
      this.query = search.value;
      this.renderLists();
    });
    const open = btn('btn', 'Otevřít soubor…');
    open.addEventListener('click', () => void this.host.openFile());
    tools.append(search, open);
    // The script's status as this device last saw it (#348, D-174): only when some project has one.
    const names = hubStatusNames(this.statuses());
    if (this.statusQ && !names.includes(this.statusQ)) this.statusQ = '';
    if (names.length) {
      const st = h('select', 'hub-input hub-status-filter');
      st.setAttribute('aria-label', 'Filtrovat podle stavu scénáře');
      st.title = 'Stav scénáře, jak ho toto zařízení vidělo naposledy (projekt z jiného zařízení ukáže stav až po otevření tady)';
      st.append(new Option('Všechny stavy', ''), ...names.map((n) => new Option(`Stav: ${n}`, n)));
      st.value = this.statusQ;
      st.addEventListener('change', () => {
        this.statusQ = st.value;
        this.renderLists();
      });
      tools.append(st);
    }
    if (this.host.importFile) {
      const imp = btn('btn', 'Importovat scénář…');
      imp.title = 'Final Draft, Fountain, text, Markdown, Word nebo PDF jako nový projekt (Ctrl+Shift+O) – nebo soubor přetáhněte do okna';
      imp.addEventListener('click', () => void this.host.importFile?.());
      tools.append(imp);
    }
    parts.push(tools);

    const lists = h('div', 'hub-lists');
    parts.push(lists);
    // „Pokračovat“ is there before the slow lists (#656): what the user does in it goes on.
    const was = this.body.querySelector<HTMLElement>('.hub-again');
    const at = was?.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    const onCurrent = !!this.body.querySelector('.hub-current')?.contains(document.activeElement);
    const link = this.focusedDownload();
    // Read again because of another window (#706): writing in the search goes on.
    const old = document.activeElement;
    const sought = old instanceof HTMLInputElement && old.matches('.hub-search') && this.body.contains(old) ? ([old.selectionStart, old.selectionEnd] as const) : null;
    this.asked = !this.backupBusy && was?.querySelector('.hub-backup-confirm') && was.dataset.at === String(this.againBackup()?.at) ? was : null;
    this.body.replaceChildren(...parts);
    if (caret) {
      const again = this.body.querySelector<HTMLInputElement>('.hub-new-title');
      again?.focus();
      again?.setSelectionRange(...caret);
    }
    if (sought) {
      const search = this.body.querySelector<HTMLInputElement>('.hub-search');
      search?.focus();
      search?.setSelectionRange(...sought);
    }
    this.renderLists();
    const { asked } = this;
    this.asked = null;
    const now = this.body.querySelector<HTMLElement>('.hub-again');
    if (onCurrent) this.body.querySelector<HTMLElement>('.hub-current:not([hidden]) .btn')?.focus();
    if (link?.isConnected) link.focus(); // (in the new „Pokračovat“ too: it took it over)
    if (!was || !now || was.getAttribute('aria-labelledby') !== now.getAttribute('aria-labelledby')) return;
    if (asked) {
      now.replaceWith(was);
      at?.focus();
    } else if (at && !link?.isConnected) (now.querySelector<HTMLElement>(`[data-act="${at.dataset.act ?? 'restore'}"]`) ?? now.querySelector<HTMLElement>('.btn.primary, .hub-nocloud'))?.focus();
  }

  /** Something goes on in the card that a new one would end: a question open, a file being prepared or ready to be saved. */
  private cardInUse(card: HTMLElement | null): boolean {
    return !this.backupBusy && !!card?.querySelector('.hub-backup-confirm, a[download], [data-act="download"]:disabled');
  }

  private currentCard(cur: { name: string; where: string }): HTMLElement {
    const card = h('div', 'hub-card hub-continue hub-current');
    card.append(h('span', 'hub-kicker', 'Pokračovat'), h('strong', 'hub-title', cur.name), h('span', 'muted small hub-path', cur.where));
    const go = btn('btn primary hub-primary', 'Pokračovat v psaní');
    go.addEventListener('click', () => this.host.continueCurrent());
    card.append(go);
    return card;
  }
  /** „Pokračovat“ is the project open now (it was just opened by the start), the focus stays on its button. */
  private paintCurrent() {
    const old = this.body.querySelector<HTMLElement>('.hub-current');
    const cur = this.host.current();
    if (!cur) return old?.remove();
    const card = this.currentCard(cur);
    card.hidden = !!this.body.querySelector('.hub-again');
    const focus = !!old?.contains(document.activeElement);
    if (old) old.replaceWith(card);
    else this.body.querySelector('.hub-top')?.prepend(card);
    if (focus) card.querySelector<HTMLElement>('.btn')?.focus();
  }

  /** The project this window's start could not open (#656): „Pokračovat“ is this one, unless another is open. */
  private againBackup(): BackupInfo | null {
    if (this.opening()) return null;
    return this.host.current() && !this.host.sampleShown?.() ? null : (this.backups.find((b) => b.unopened) ?? null);
  }
  /** The backups of the section – all but the one in „Pokračovat“. */
  private listedBackups(): BackupInfo[] {
    const again = this.againBackup();
    return this.backups.filter((b) => b !== again);
  }
  /** „Pokračovat“ of a project still being opened (D-242) or one that could not be opened: drawn, drawn again or gone. */
  private paintAgain() {
    const top = this.body.querySelector<HTMLElement>('.hub-top');
    const old = top?.querySelector<HTMLElement>('.hub-again') ?? null;
    const b = this.againBackup();
    // Always the same text (#668): the one there stays, with its focus.
    const opening = this.opening();
    const card = opening ? this.openingCard(opening, old) : b ? this.backupCard(b, true) : this.cloudLastCard(old);
    // The sample is not what the user goes on with then.
    const cur = top?.querySelector<HTMLElement>('.hub-current');
    const onSample = !!cur?.contains(document.activeElement);
    const onOpening = !!old?.classList.contains('hub-opening') && old.contains(document.activeElement);
    if (cur) cur.hidden = !!card;
    const act = old?.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.act : undefined;
    if (card && card === old) return;
    if (card && old) {
      old.replaceWith(card);
      if (act) card.querySelector<HTMLElement>(`[data-act="${act}"]`)?.focus();
      else if (onOpening) card.querySelector<HTMLElement>('.btn.primary, .hub-nocloud')?.focus();
    } else if (card) {
      top?.prepend(card);
      if (onSample) card.querySelector<HTMLElement>('.btn.primary, .hub-nocloud')?.focus();
    } else {
      old?.remove();
      if (onOpening) cur?.querySelector<HTMLElement>('.btn')?.focus();
    }
  }

  /**
   * „Pokračovat“ while the start is still opening the project (D-242): its name, place and what it waits for. The card
   * stays the same element (its focus too), only its words change; a screen reader is told once per project.
   */
  private openingCard(o: StartOpening, old: HTMLElement | null): HTMLElement {
    const title = stripInvisible(o.title || (o.id ? 'Bez názvu' : 'Poslední projekt'));
    if (o.id && this.visible && this.host.opening?.() && this.saidOpening !== o.id) {
      this.saidOpening = o.id;
      announce(`Otevírá se projekt „${title}“.`);
    }
    const kept = old?.classList.contains('hub-opening') ? old : null;
    const card = kept ?? h('article', 'hub-card hub-continue hub-again hub-opening');
    if (!kept) {
      const name = h('strong', 'hub-title');
      name.id = 'hub-opening-h';
      card.setAttribute('aria-labelledby', name.id);
      const go = btn('btn primary hub-primary', 'Pokračovat v psaní');
      // Over meanwhile: open – that is it; it failed just now – nothing else (the sample) is opened instead.
      go.addEventListener('click', () => {
        if (this.host.opening?.() || !this.host.sampleShown?.()) this.chooseCurrent();
      });
      card.append(h('span', 'hub-kicker', 'Pokračovat'), name, h('span', 'muted small hub-path'), h('p', 'small hub-opening-why'), go);
    }
    const put = (sel: string, text: string) => {
      const e = card.querySelector<HTMLElement>(sel)!;
      if (e.textContent !== text) e.textContent = text;
      e.hidden = !text;
    };
    put('.hub-title', title);
    put('.hub-path', !o.id ? '' : stripInvisible(o.kind === 'local' ? `soubor ${o.fileName}` : o.kind === 'drive' ? `Google Disk: ${o.fileName || title}` : o.guest ? 'sdílený projekt' : 'bez souboru'));
    const what =
      o.phase === 'finding' ? 'Zjišťuji, co bylo naposledy otevřené…'
      : o.phase === 'sending' ? 'Čeká na odeslání v jiném okně…'
      : o.phase === 'access' ? 'Otevírá se… Možná bude potřeba potvrdit přístup k souboru.'
      : 'Otevírá se…';
    put('.hub-opening-why', o.go && o.id ? `${what} Jakmile to půjde, ukáže se sám.` : what);
    const go = card.querySelector<HTMLElement>('.btn')!;
    if (o.go) go.setAttribute('aria-disabled', 'true');
    else go.removeAttribute('aria-disabled');
    return card;
  }

  /** „Pokračovat“ when the project worked on last needs the cloud this build doesn't have (#668): why it isn't there. */
  private cloudLastCard(old: HTMLElement | null): HTMLElement | null {
    if (!this.host.cloudLast?.() || (this.host.current() && !this.host.sampleShown?.())) return null;
    if (old?.querySelector('.hub-nocloud')) return old;
    const card = h('article', 'hub-card hub-continue hub-again');
    const title = h('strong', 'hub-title', NO_CLOUD_LAST);
    title.id = 'hub-nocloud-h';
    card.setAttribute('aria-labelledby', title.id);
    const why = h('p', 'small hub-nocloud', NO_CLOUD);
    why.tabIndex = -1;
    card.append(h('span', 'hub-kicker', 'Pokračovat'), title, why);
    return card;
  }

  /** The scripts' statuses this account saw here. */
  private statuses() {
    return statusesOf(getSetting('hubStatus'), personSlot());
  }

  private matches(s: string, key?: string | null): boolean {
    const q = this.query.trim().toLocaleLowerCase('cs');
    if (this.statusQ && (!key || this.statuses()[key]?.n !== this.statusQ)) return false;
    return !q || s.toLocaleLowerCase('cs').includes(q);
  }

  /** The script's status at a project (#348, D-174), as this device remembers it; null = none. */
  private statusBadge(key: string | null | undefined): HTMLElement | null {
    const map = this.statuses();
    const st = key && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
    if (!st) return null;
    const b = h('span', 'hub-badge hub-status');
    b.style.setProperty('--c', st.c);
    b.append(h('span', 'wk-dot'), h('span', '', st.n));
    b.title = `Stav scénáře: ${st.n} (jak ho toto zařízení vidělo naposledy)`;
    return b;
  }

  private clickRecent(r: RecentFile) {
    if (sameProject(locKeyOf(this.host.store.loc), localKeyOfPath(r.path))) this.host.continueCurrent();
    else void this.openRecent(r);
  }

  /** A recent file that turned out to be gone left the list: its card goes at once, the focus to the one beside (#680). */
  private async openRecent(r: RecentFile) {
    await this.host.openRecent(r);
    if (!this.visible || this.host.recent().some((x) => x.path === r.path)) return;
    const cards = [...this.body.querySelectorAll<HTMLElement>('[data-recent]')];
    const at = cards.findIndex((c) => c.dataset.recent === r.path);
    if (at < 0) return;
    const f = document.activeElement;
    const had = !f || f === document.body || cards[at].contains(f);
    const beside = cards[at + 1] ?? cards[at - 1];
    (beside ? cards[at] : (cards[at].closest('.hub-section') ?? cards[at])).remove();
    if (had) (beside?.querySelector<HTMLElement>('.hub-open') ?? this.body.querySelector<HTMLElement>('.hub-tools .hub-search'))?.focus();
  }

  private section(title: string, cards: HTMLElement[], empty?: string): HTMLElement {
    const sec = h('section', 'hub-section');
    sec.append(h('h2', '', title));
    if (!cards.length && empty) sec.append(h('p', 'muted', empty));
    if (cards.length) {
      const grid = h('div', 'hub-grid');
      grid.append(...cards);
      sec.append(grid);
    }
    return sec;
  }

  /** A list panel: a card like „Pokračovat“, where the detected projects are listed. */
  private panel(title: string, cards: HTMLElement[], empty?: string): HTMLElement {
    const panel = h('div', 'hub-card hub-continue');
    panel.append(h('h2', 'hub-title', title));
    if (!cards.length && empty) panel.append(h('p', 'muted', empty));
    if (cards.length) {
      const grid = h('div', 'hub-grid');
      grid.append(...cards);
      panel.append(grid);
    }
    return panel;
  }

  private renderLists() {
    this.redrawDue = false;
    const lists = this.body.querySelector<HTMLElement>('.hub-lists');
    if (!lists) return;
    this.answerBtns.clear();
    this.sayMsgs();
    const link = this.focusedDownload();
    const c = this.host.cloud;
    const out: HTMLElement[] = [];
    const showLocal = this.filter === 'all' || this.filter === 'local';
    const showNetwork = this.filter === 'all' || this.filter === 'network';
    const showCloud = this.filter === 'all' || this.filter === 'cloud';

    this.paintAgain();
    // Unsaved backups of windows that ended (D-073): first, never filtered by the search or the tabs – data first.
    if (this.listedBackups().length) out.push(this.backupSection());
    // Kept when a colleague's sharing ended (#60): next to the backups, never filtered either.
    if (this.rescued.length) out.push(this.rescuedSection());
    // Changes waiting for a damaged Drive file and the discarded ones (#78): data first, never filtered.
    if (this.recoveryNote) {
      const note = h('p', 'hub-note small', this.recoveryNote);
      note.id = 'hub-recovery-note';
      note.tabIndex = -1;
      out.push(note);
    }
    if (this.unsent.length) out.push(this.unsentSection());
    if (this.dropped.length) out.push(this.droppedSection());
    if (this.devCopies.length) out.push(this.deviceSection());

    // The „Všechno“ view: one heading above all the lists.
    if (this.filter === 'all') {
      const all = this.panel('Všechno', [], 'Všechny projekty na jednom místě');
      all.classList.add('hub-all');
      out.push(all);
    }

    // Local disk (Documents/AIDraft)
    if (showLocal && (this.host.isDesktop() || this.filter === 'local')) {
      const cards: HTMLElement[] = this.host.isDesktop()
        ? this.local
            .filter((p) => this.matches(p.name, locKeyOf({ kind: 'local', dir: p.dir, file: p.file })))
            .map((p) => {
              return this.card(
                p.name,
                `${formatDate(new Date(p.modified).toISOString())}${inFolder(p)}${this.isOpen(p) ? ' · otevřený' : ''}`,
                () => this.openLocal(p),
                locKeyOf({ kind: 'local', dir: p.dir, file: p.file }),
              );
            })
        : [];
      const empty = !this.host.isDesktop()
        ? 'Projekty v počítači jsou dostupné v desktopové aplikaci.'
        : this.loading
          ? 'Načítám…'
          : this.query
            ? 'Nic nenalezeno.'
            : 'Zatím žádné projekty.';
      out.push(this.panel('Lokální (Dokumenty › AIDraft)', cards, empty));
    }

    // Project libraries (D-164): folders the user added in Nastavení.
    if (showLocal && this.host.isDesktop() && this.libDirs.length) {
      const cards = this.libProjects
        .filter((p) => this.matches(p.name, locKeyOf({ kind: 'local', dir: p.dir, file: p.file })))
        .map((p) => {
          return this.card(
            p.name,
            `${formatDate(new Date(p.modified).toISOString())} · ${p.dir}${this.isOpen(p) ? ' · otevřený' : ''}`,
            () => this.openLocal(p),
            locKeyOf({ kind: 'local', dir: p.dir, file: p.file }),
          );
        });
      out.push(this.panel('Knihovny projektů', cards, this.loading ? 'Načítám…' : this.query ? 'Nic nenalezeno.' : 'V knihovnách nejsou žádné projekty.'));
    }

    // Network folders (chosen when a network project was created)
    if (showNetwork && (this.filter === 'network' || this.network.length || this.netLocked.length)) {
      const locked = this.netLocked.filter((d) => this.matches(d)).map((d) => this.lockedCard(d));
      // A network folder that is also a library: its projects only there (never twice).
      const netShown = this.network.filter((p) => this.matches(p.name, locKeyOf({ kind: 'local', dir: p.dir, file: p.file })) && !this.libDirs.some((l) => within(p.dir, l)));
      const cards = netShown.map((p) => {
          return this.card(
            p.name,
            `${formatDate(new Date(p.modified).toISOString())} · ${p.dir}${this.isOpen(p) ? ' · otevřený' : ''}`,
            () => this.openLocal(p),
            locKeyOf({ kind: 'local', dir: p.dir, file: p.file }),
          );
        });
      // „Přidat jako knihovnu“ (D-164) from a project of a network folder that isn't one yet.
      if (this.host.addLibrary) {
        netShown.forEach((p, i) => {
          const dir = this.netDirs.find((d) => within(p.dir, d));
          if (!dir || this.libDirs.some((l) => within(dir, l))) return;
          cards[i].addEventListener('contextmenu', (e) => {
            e.preventDefault();
            showContextMenu(e.clientX, e.clientY, [{ label: 'Přidat složku jako knihovnu projektů…', action: () => void this.addAsLibrary(dir) }]);
          });
        });
      }
      cards.unshift(...locked);
      const empty = !this.host.isDesktop()
        ? 'Síťové složky jsou dostupné v desktopové aplikaci.'
        : this.loading
          ? 'Načítám…'
          : this.query
            ? 'Nic nenalezeno.'
            : this.netDirs.length
              ? 'V síťových složkách nejsou žádné projekty.'
              : 'Zatím žádné projekty na síti. Nový projekt uložte do síťové složky přes tab Network u „Nový projekt“.';
      out.push(this.panel('Na síti', cards, empty));
    }

    // Google Drive (Cloud)
    if (showCloud && c.configured) {
      let empty = '';
      let cards: HTMLElement[] = [];
      if (!c.user) empty = 'Po přihlášení s Google Diskem sem můžete projekty ukládat (Soubor → Uložit jako → Uložit na Google Disk).';
      else if (!c.hasDrive || this.driveError === 'drive-auth') empty = 'Povolte přístup ke Google Disku (tlačítko nahoře).';
      else if (this.driveError) empty = `Seznam se nepodařilo načíst: ${this.driveError}`;
      else if (!this.drive) empty = 'Načítám…';
      else {
        cards = this.drive.filter((f) => this.matches(fileTitle(f.name), locKeyOf({ kind: 'drive', fileId: f.id, folderId: null }))).map((f) => this.driveCard(f));
        if (!cards.length) empty = this.query ? 'Nic nenalezeno.' : 'Zatím žádné projekty na Disku.';
      }
      out.push(this.panel('Cloud (Google Disk)', cards, empty));
    } else if (showCloud && this.filter === 'cloud') {
      const why = this.panel('Cloud (Google Disk)', [], NO_CLOUD);
      why.classList.add('hub-why-cloud');
      out.push(why);
    }

    // Always there (hidden when there is nothing to say): it can be said also while the lists wait to be drawn.
    if (showCloud && c.user) out.push(this.cloudNote());

    // Invitations (D-191): only the title and the inviter's verified e-mail – nothing opens before „Přijmout“.
    // Never hidden by the search (#566): a waiting invitation never disappears because of a forgotten text.
    const invites = this.invites;
    if (showCloud && (invites.length || this.inviteMsg)) {
      const sec = this.section('Pozvánky', invites.map((v) => this.inviteCard(v)));
      sec.classList.add('hub-invites');
      if (this.inviteMsg) {
        const note = h('p', 'small hub-invite-msg', this.inviteMsg);
        const head = sec.querySelector('h2')!;
        head.tabIndex = -1;
        head.after(note);
      }
      out.push(sec);
    }

    // The own ones without a file (#831): nothing else leads to them.
    const isMine = (p: CloudProjectInfo) => !!this.account && p.owner === this.account;
    const searched = !!this.query.trim() || !!this.statusQ;
    const own = this.shared.filter(isMine);
    const ownShown = own.filter((p) => this.matches(p.title, `share:${p.id}`));
    if (showCloud && (ownShown.length || (searched && own.length))) out.push(this.section('Vaše sdílené projekty bez souboru', ownShown.map((p) => this.ownCard(p)), 'Nic nenalezeno.'));

    // Shared with me
    const theirs = this.shared.filter((p) => !isMine(p));
    const shared = theirs.filter((p) => this.matches(p.title, `share:${p.id}`));
    // Searched and none matches: the section says so (#566) – not hidden as if nothing were shared.
    if (showCloud && (shared.length || (searched && theirs.length))) {
      out.push(
        this.section(
          'Sdíleno se mnou',
          shared.map((p) => {
            const card = this.card(
              p.title,
              `sdílí ${p.ownerName || 'kolega'} · ${sharedAccess(p)}`,
              // Still here after it (the opening failed – no access any more, #560): the lists are read again.
              p.link === 'off' && !p.member ? null : () =>
                    void this.host.openShared(p.id).then(() => {
                      if (this.visible) void this.reload();
                    }),
            );
            card.classList.add('shared');
            const sb = this.statusBadge(`share:${p.id}`);
            if (sb) card.querySelector('.hub-open')?.append(sb);
            // An accepted person may leave (D-191).
            if (p.member) this.leaveMenu(card, p);
            return card;
          }),
          'Nic nenalezeno.',
        ),
      );
    }

    // Other recent files (outside Documents/AIDraft and the network folders)
    if (this.host.isDesktop() && (this.filter === 'all' || this.filter === 'local')) {
      // Hidden with what has its card: the whole folder of a project, or (a folder named otherwise, #822) only the file.
      const listed = [...this.local, ...this.network, ...this.libProjects];
      const folders = new Set(listed.filter((p) => !inFolder(p)).map((p) => p.dir));
      const files = new Set(listed.map((p) => localLockKey(p.dir, p.file)));
      const recent = this.host.recent().filter((r) => this.matches(r.name, localKeyOfPath(r.path)) && !files.has(localLockKey(r.path, '')) && ![...folders].some((d) => within(r.path, d)));
      if (recent.length) {
        out.push(
          this.section(
            'Další nedávné soubory',
            recent.map((r) => {
              const card = this.card(r.name, r.path, () => this.clickRecent(r), localKeyOfPath(r.path));
              card.dataset.recent = r.path;
              card.addEventListener('contextmenu', (e) => {
                e.preventDefault();
                showContextMenu(e.clientX, e.clientY, [
                  { label: 'Otevřít', action: () => this.clickRecent(r) },
                  {
                    label: 'Odebrat ze seznamu',
                    action: () => {
                      this.host.forgetRecent(r.path);
                      this.renderLists();
                    },
                  },
                ]);
              });
              return card;
            }),
          ),
        );
      }
    }

    lists.replaceChildren(...out);
    this.downloads = this.downloads.filter((d) => d.dl.held() || d.say.isConnected || this.asked?.contains(d.say));
    if (link?.isConnected) link.focus();
  }

  private backupSection(): HTMLElement {
    const sec = h('section', 'hub-section hub-recovery');
    sec.setAttribute('aria-labelledby', 'hub-recovery-h');
    const list = this.listedBackups();
    // Also a saved project that could not be opened (#656), while another one is open.
    const head = h('h2', '', list.some((b) => b.unopened && !b.unsaved) ? 'Projekty k obnovení' : 'Neuložené zálohy z jiných oken');
    head.id = 'hub-recovery-h';
    sec.append(head, h('p', 'muted small hub-recovery-lead', 'Zálohy po zavřených nebo spadlých oknech. Zálohu můžete obnovit, stáhnout jako soubor, nebo zahodit.'));
    const grid = h('div', 'hub-grid');
    grid.append(...list.map((b) => this.backupCard(b)));
    sec.append(grid);
    return sec;
  }

  /** `again`: as „Pokračovat“ (#656). */
  private backupCard(b: BackupInfo, again = false): HTMLElement {
    const title = b.title || 'Bez názvu';
    const card = h('article', again ? 'hub-card hub-backup hub-again' : 'hub-card hub-backup');
    const tid = `bk-${b.id}`;
    card.setAttribute('aria-labelledby', tid);
    card.dataset.at = String(b.at); // its content
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', title);
    t.id = tid;
    const meta = h('span', 'muted small hub-path');
    const where = b.kind === 'local' ? `soubor ${b.fileName}` : b.kind === 'drive' ? `Google Disk: ${b.fileName || title}` : b.guest ? 'sdílený projekt' : 'bez souboru';
    if (b.at) {
      const iso = new Date(b.at).toISOString();
      const when = h('time', '', formatDate(iso));
      when.dateTime = iso;
      meta.append(when, ' · ');
    }
    meta.append(where);
    if (again) body.append(h('span', 'hub-kicker', 'Pokračovat'));
    body.append(t, meta);
    // Its file is open in a running window (as read when drawn; read again when the window comes back):
    // „Obnovit“ stays – it works once that window is closed, otherwise it says why. „Zahodit“ looks disabled
    // while another window has it and checks again when clicked (#67).
    const badges = h('div', 'hub-badges');
    if (b.elsewhere) badges.append(h('span', 'hub-badge elsewhere', 'Otevřeno v jiném okně'));
    else if (b.here) badges.append(h('span', 'hub-badge elsewhere', 'Otevřeno v tomto okně'));
    // Outlined (information); amber only while its window may still run.
    if (b.id === LEGACY_ID) badges.append(h('span', b.recent ? 'hub-badge elsewhere' : 'hub-badge', 'Ze starší verze'));
    // A file's backup with changes not yet in it (#66) – not „unsaved“ like a project without a file.
    if (b.unsaved) badges.append(h('span', 'hub-badge', b.gone ? 'Soubor chybí' : b.locKey ? 'Změny mimo soubor' : 'Neuloženo'));
    if (b.unopened) badges.append(h('span', 'hub-badge', b.left ? 'Otevírání přerušeno' : 'Nepodařilo se otevřít'));
    if (badges.childElementCount) body.append(badges);
    // The old single key: written without a lock, whether its window still runs can't be told (#103).
    let legacy: HTMLElement | null = null;
    if (b.id === LEGACY_ID) {
      legacy = h(
        'p',
        'small hub-elsewhere',
        b.recent
          ? `Zapisuje ji starší verze aplikace a změnila se před méně než ${RECENT_MIN} minutami – to okno možná ještě běží. Před obnovením zavřete ostatní okna. Zahodit půjde ${RECENT_MIN} minut po poslední změně, stáhnout hned.`
          : 'Zapisuje ji starší verze aplikace. Nedá se poznat, jestli to okno ještě běží – před obnovením nebo zahozením zavřete ostatní okna. Stáhnout jde hned.',
      );
      legacy.id = `${tid}-legacy`;
      body.append(legacy);
    }
    let hint: HTMLElement | null = null;
    // Changes not yet in its file (#66): „Obnovit“ opens them unsaved whenever they differ – even over the
    // file open in this window.
    const outside = !!b.locKey && b.unsaved;
    if (b.elsewhere || b.here || outside) {
      hint = h(
        'p',
        'small hub-elsewhere',
        b.elsewhere ? `Zavřete to okno, pak půjde záloha obnovit nebo zahodit.${b.place ? '' : ' Stáhnout ji můžete hned.'}`
        : b.here && outside ? 'Obnovit ji otevře jako neuložený projekt – soubor zůstane beze změny. Stáhnout nebo zahodit ji můžete hned.'
        : b.here ? `Obnovit půjde, až tu otevřete jiný projekt. ${b.place ? 'Zahodit' : 'Stáhnout nebo zahodit'} ji můžete hned.`
        : b.gone ? 'Soubor projektu nebyl na svém místě (přejmenovaný, přesunutý nebo smazaný). Máte-li ho jinde, otevřete ho odtamtud. Jinak zálohu obnovte a uložte přes Soubor → Uložit jako.'
        : 'Změny v ní nemusí být v souboru. Pokud se liší, Obnovit ji otevře jako neuložený projekt – soubor zůstane beze změny.',
      );
      hint.id = `${tid}-elsewhere`;
      body.append(hint);
    }
    card.append(body);
    const msg = this.backupMsg.get(b.id);
    if (msg) {
      const p = h('p', 'hub-error small', msg);
      card.append(p);
    }
    const actions = h('div', 'hub-backup-actions');
    const restore = b.unopened ? btn('btn primary', TRY_AGAIN, `${TRY_AGAIN}: ${title}`) : btn('btn primary', 'Obnovit', `Obnovit zálohu: ${title}`);
    const download = btn('btn', 'Stáhnout', `Stáhnout zálohu: ${title}`);
    const discard = btn('btn hub-discard', 'Zahodit', `Zahodit zálohu: ${title}`);
    const described = [hint?.id, legacy?.id].filter(Boolean).join(' ');
    if (described) restore.setAttribute('aria-describedby', described);
    const blocked = discardBlock(b);
    if (blocked) discard.setAttribute('aria-disabled', 'true');
    // The old single key's note concerns „Zahodit“ too (close the other windows first).
    if (described && (blocked || legacy)) discard.setAttribute('aria-describedby', described);
    for (const x of [restore, download, discard]) x.disabled = this.backupBusy;
    restore.dataset.act = 'restore';
    download.dataset.act = 'download';
    discard.dataset.act = 'discard';
    // The old single key: whether it changed lately is read again when clicked (an older tab may have
    // written it since the card was drawn); changed lately = asked first (two copies of one project, #103).
    restore.addEventListener('click', () =>
      b.recent ? this.confirmRestore(b, actions, restore) : b.id === LEGACY_ID ? void this.recheckRestore(b) : this.doRestore(b),
    );
    const save = this.arm(card, `${tid} ${b.at || Math.random()}`, download, () => this.host.downloadBackup(b.id));
    discard.addEventListener('click', () => (blocked ? void this.recheckDiscard(b) : this.confirmDiscard(b, actions)));
    // Only its place is known (#652): nothing to download.
    actions.append(restore, ...(b.place ? [] : [save]), discard);
    card.append(actions);
    return card;
  }

  private rescuedSection(): HTMLElement {
    const sec = h('section', 'hub-section hub-recovery');
    sec.setAttribute('aria-labelledby', 'hub-rescued-h');
    const head = h('h2', '', 'Zachráněné ze sdílení');
    head.id = 'hub-rescued-h';
    sec.append(
      head,
      h('p', 'muted small hub-recovery-lead', 'Sdílení těchto projektů skončilo. Vaše verze včetně případných neodeslaných úprav zůstala v zařízení – otevřete ji a uložte, nebo ji zahoďte.'),
    );
    const grid = h('div', 'hub-grid');
    grid.append(...this.rescued.map((r) => this.rescuedCard(r)));
    sec.append(grid);
    return sec;
  }

  private rescuedCard(r: Rescued): HTMLElement {
    const id = `rs-${r.pid}`;
    const card = h('article', 'hub-card hub-backup');
    card.setAttribute('aria-labelledby', id);
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', r.title);
    t.id = id;
    const meta = h('span', 'muted small hub-path');
    const iso = new Date(r.at).toISOString();
    const when = h('time', '', formatDate(iso));
    when.dateTime = iso;
    meta.append(when, ' · sdílený projekt');
    body.append(t, meta, h('span', 'hub-badge', 'Neuloženo'));
    card.append(body);
    const msg = this.backupMsg.get(id);
    if (msg) {
      const p = h('p', 'hub-error small', msg);
      card.append(p);
    }
    const actions = h('div', 'hub-backup-actions');
    const open = btn('btn primary', 'Otevřít', `Otevřít zachráněnou verzi: ${r.title}`);
    const discard = btn('btn hub-discard', 'Zahodit', `Zahodit zachráněnou verzi: ${r.title}`);
    for (const x of [open, discard]) x.disabled = this.backupBusy;
    open.addEventListener('click', () =>
      void this.rescuedAction(id, async () => {
        const m = await this.host.openRescued(r.pid);
        if (m) this.backupMsg.set(id, m);
      }),
    );
    discard.addEventListener('click', () => {
      const ask = h('div', 'hub-backup-actions hub-backup-confirm');
      ask.setAttribute('role', 'group');
      const q = h('p', 'small hub-confirm-text', 'Zahodit zachráněnou verzi? Případné neodeslané úpravy v ní nepůjde vrátit. Můžete ji nejdřív otevřít a uložit.');
      q.id = `${id}-q`;
      ask.setAttribute('aria-labelledby', q.id);
      const yes = btn('btn hub-discard', 'Zahodit', `Opravdu zahodit zachráněnou verzi: ${r.title}`);
      const back = btn('btn', 'Zpět');
      back.setAttribute('aria-describedby', q.id);
      back.addEventListener('click', () => {
        ask.replaceWith(actions);
        discard.focus();
      });
      yes.addEventListener('click', () =>
        void this.rescuedAction(id, async () => {
          if (!(await this.host.cloud.discardRescued(r.pid, r.at))) this.backupMsg.set(id, 'Verze se mezitím změnila – nic nebylo zahozeno.');
        }),
      );
      ask.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          back.click();
        }
      });
      ask.append(q, yes, back);
      actions.replaceWith(ask);
      back.focus();
    });
    actions.append(open, discard);
    card.append(actions);
    return card;
  }

  /** A message above the lists (a colleague's project closed on signing out, D-204). */
  tell(text: string) {
    this.recoveryNote = text;
    announce(text); // the line comes with its text (#598); after an action on a card the focus reads it instead
    if (this.visible) this.renderLists();
  }

  /** The account an action started under is signed out meanwhile (D-204): its result is not shown to the next one. */
  private accountIs(): () => boolean {
    const uid = this.host.cloud.user?.uid ?? null;
    return () => (this.host.cloud.user?.uid ?? null) === uid;
  }

  /** Shows the Hub at the unsent changes of a damaged Drive file (the status bar's warning). */
  async showUnsent() {
    this.recoveryNote = null;
    await this.show(false);
    // The heading first (its explanation is read next); none (repaired meanwhile): the Hub as usual.
    const head = this.body.querySelector<HTMLElement>('#hub-unsent-h') ?? this.body.querySelector<HTMLElement>('#hub-dropped-h');
    if (!head) {
      this.root.querySelector<HTMLElement>('.hub-primary')?.focus();
      return;
    }
    head.tabIndex = -1;
    head.scrollIntoView({ block: 'start' });
    head.focus();
  }

  private unsentSection(): HTMLElement {
    const sec = h('section', 'hub-section hub-recovery');
    sec.setAttribute('aria-labelledby', 'hub-unsent-h');
    const damaged = this.unsent.some((u) => u.why === 'damaged');
    const large = this.unsent.some((u) => u.why === 'large');
    const head = h('h2', '', damaged && large ? 'Neodeslané změny projektů z Google Disku' : large ? 'Neodeslané změny – projekt je větší než 200 MB' : 'Neodeslané změny – soubor na Disku je poškozený');
    head.id = 'hub-unsent-h';
    sec.append(head);
    if (damaged)
      sec.append(
        h(
          'p',
          'muted small hub-recovery-lead',
          'Soubor projektu na Google Disku není platný projekt, proto se do něj nic nezapisuje a změny čekají v tomto zařízení. Obnovte poslední nepoškozenou verzi na Disku (Informace o souboru → Spravovat verze) – změny se pak odešlou samy. Nebo je otevřete a uložte jinam přes Soubor → Uložit jako, případně je zahoďte.',
        ),
      );
    // #218 (D-131): a project above 200 MB is neither sent to Drive nor read from it.
    if (large)
      sec.append(
        h(
          'p',
          'muted small hub-recovery-lead',
          'Projekt (v tomto zařízení nebo na Google Disku) je větší než 200 MB, proto se na Disk nic neodesílá a změny čekají v tomto zařízení. Zmenšete ho (třeba menšími obrázky) – změny se pak odešlou samy. Nebo je otevřete a uložte jako soubor přes Soubor → Uložit jako, případně je zahoďte.',
        ),
      );
    const grid = h('div', 'hub-grid');
    grid.append(...this.unsent.map((u) => this.unsentCard(u)));
    sec.append(grid);
    return sec;
  }

  private unsentCard(u: UnsentDamaged): HTMLElement {
    const id = `un-${u.fileId}`;
    const card = h('article', 'hub-card hub-backup');
    card.setAttribute('aria-labelledby', id);
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', u.title);
    t.id = id;
    const meta = h('span', 'muted small hub-path');
    const iso = new Date(u.at).toISOString();
    const when = h('time', '', formatDate(iso));
    when.dateTime = iso;
    meta.append(when, ' · Google Disk');
    body.append(t, meta, h('span', 'hub-badge', 'Neodesláno'));
    if (this.unsent.some((x) => x.why !== u.why)) body.append(h('span', 'muted small', u.why === 'large' ? 'Větší než 200 MB.' : 'Soubor na Disku je poškozený.'));
    card.append(body);
    this.cardMsg(card, id);
    const actions = h('div', 'hub-backup-actions');
    const open = btn('btn primary', 'Otevřít jako neuložený', `Otevřít jako neuložený: ${u.title}`);
    const download = btn('btn', 'Stáhnout', `Stáhnout neodeslané změny: ${u.title}`);
    const discard = btn('btn hub-discard', 'Zahodit', `Zahodit neodeslané změny: ${u.title}`);
    for (const x of [open, download, discard]) x.disabled = this.backupBusy;
    open.addEventListener('click', () => void this.recoveryAction(id, async () => this.note(id, await this.host.openUnsent(u))));
    const save = this.arm(card, `${id} ${u.at}`, download, () => this.host.downloadUnsent(u));
    if (u.shared) body.append(h('span', 'muted small', 'Živě sdílený – změny jsou i ve sdílené kopii.'));
    discard.addEventListener('click', () =>
      this.confirmIn(actions, discard, id, `Zahodit neodeslané změny projektu „${u.title}“? Uloží se mezi zahozené změny níže (dokud je nesmažete); do souboru na Disku se nic nezapíše.${u.shared ? ' Zahodí se jen odesílání do souboru na Disku – sdílená kopie a kolegové o změny nepřijdou.' : ''}`, `Opravdu zahodit neodeslané změny: ${u.title}`, () =>
        void this.recoveryAction(id, async () => this.note(id, await this.host.discardUnsent(u))),
      ),
    );
    actions.append(open, save, discard);
    card.append(actions);
    return card;
  }

  private droppedSection(): HTMLElement {
    const sec = h('section', 'hub-section hub-recovery');
    sec.setAttribute('aria-labelledby', 'hub-dropped-h');
    const head = h('h2', '', 'Zahozené změny');
    head.id = 'hub-dropped-h';
    sec.append(head, h('p', 'muted small hub-recovery-lead', 'Neodeslané změny, které jste zahodili. Zůstávají v tomto zařízení, dokud je nesmažete.'));
    const grid = h('div', 'hub-grid');
    grid.append(...this.dropped.map((d) => this.droppedCard(d)));
    sec.append(grid);
    return sec;
  }

  private droppedCard(d: DroppedVersion): HTMLElement {
    const id = `dr-${d.at}-${d.fileId}`;
    const card = h('article', 'hub-card hub-backup');
    card.setAttribute('aria-labelledby', id);
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', d.title);
    t.id = id;
    const meta = h('span', 'muted small hub-path');
    const iso = new Date(d.at).toISOString();
    const when = h('time', '', formatDate(iso));
    when.dateTime = iso;
    meta.append('zahozeno ', when);
    body.append(t, meta);
    card.append(body);
    this.cardMsg(card, id);
    const actions = h('div', 'hub-backup-actions');
    const open = btn('btn primary', 'Otevřít', `Otevřít zahozené změny: ${d.title}`);
    const download = btn('btn', 'Stáhnout', `Stáhnout zahozené změny: ${d.title}`);
    const del = btn('btn hub-discard', 'Smazat', `Smazat zahozené změny: ${d.title}`);
    for (const x of [open, download, del]) x.disabled = this.backupBusy;
    open.addEventListener('click', () => void this.recoveryAction(id, async () => this.note(id, await this.host.openDropped(d))));
    const save = this.arm(card, id, download, () => this.host.downloadDropped(d));
    del.addEventListener('click', () =>
      this.confirmIn(actions, del, id, 'Smazat zahozené změny? Nepůjde je vrátit. Můžete je nejdřív otevřít a uložit.', `Opravdu smazat zahozené změny: ${d.title}`, () =>
        void this.recoveryAction(id, async () => {
          if (!(await this.host.deleteDropped(d))) this.backupMsg.set(id, 'Verze se mezitím změnila – nic nebylo smazáno.');
        }),
        'Smazat',
      ),
    );
    actions.append(open, save, del);
    card.append(actions);
    return card;
  }

  /** The lists of kept data (read again after every recovery action). */
  private recoveryLists() {
    return Promise.all([
      this.host.unsentDamaged().catch(() => [] as UnsentDamaged[]),
      this.host.droppedVersions().catch(() => [] as DroppedVersion[]),
      this.host.deviceCopies().catch(() => [] as DeviceCopy[]),
    ]);
  }

  /** The cards' downloads (`arm`): the content of each and the line that tells of it. */
  private downloads: { key: string; dl: ArmedDownload; say: HTMLElement }[] = [];
  /** „Pokračovat“ with a question open, put back after the page is drawn: its download stays in it. */
  private asked: HTMLElement | null = null;

  /**
   * „Stáhnout“ in two steps (Safari allows a download only in the click itself): the file is prepared, then saved by a
   * real link in its place; said in the card. The card drawn again takes both over (#672) – `key` tells its content, so a
   * changed one never gets the file of the earlier one. Returns what belongs among the card's buttons.
   */
  private arm(card: HTMLElement, key: string, b: HTMLButtonElement, prepare: () => Promise<Prepared | string>): HTMLElement {
    for (const d of this.downloads) {
      const held = d.key === key ? d.dl.held() : null;
      if (!held || this.asked?.contains(d.say)) continue;
      card.append(d.say);
      return held;
    }
    const say = h('p', 'small hub-dl-msg');
    say.setAttribute('role', 'status');
    card.append(say);
    this.downloads.push({ key, dl: armDownload(b, prepare, (m) => (say.textContent = m), () => (say.textContent = '')), say });
    return b;
  }

  /** The link „Uložit soubor“ with the focus: moved into a card drawn again it loses it. */
  private focusedDownload(): HTMLElement | null {
    const f = document.activeElement;
    return f instanceof HTMLElement && this.downloads.some((d) => d.dl.held() === f) ? f : null;
  }

  private deviceSection(): HTMLElement {
    const sec = h('section', 'hub-section hub-recovery');
    sec.setAttribute('aria-labelledby', 'hub-dcopy-h');
    const head = h('h2', '', 'Kopie z konfliktů v tomto zařízení');
    head.id = 'hub-dcopy-h';
    const web = this.host.isDesktop()
      ? ''
      : ' Prohlížeče mohou data stránky smazat, když ji delší dobu neotevřete (Safari po 7 dnech) – důležité kopie si stáhněte.';
    sec.append(
      head,
      h('p', 'muted small hub-recovery-lead', `Druhé verze, které se při slučování nedaly převzít do projektu. Jsou jen v tomto zařízení, dokud je nezahodíte.${web}`),
    );
    const grid = h('div', 'hub-grid');
    grid.append(...this.devCopies.map((d) => this.deviceCard(d)));
    sec.append(grid);
    return sec;
  }

  private deviceCard(d: DeviceCopy): HTMLElement {
    const id = devId(d);
    const image = d.kind === 'image';
    const what = !image ? 'kopie projektu' : d.role === 'mine' ? 'původní obrázek' : 'druhá verze obrázku';
    // An image's project may have no name: then at least what it is (G4 UI 2.11).
    const name = d.title || (image ? 'Obrázek z projektu bez názvu' : 'Bez názvu');
    const card = h('article', 'hub-card hub-backup');
    card.setAttribute('aria-labelledby', id);
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', name);
    t.id = id;
    const meta = h('span', 'muted small hub-path');
    const iso = new Date(d.at).toISOString();
    const when = h('time', '', formatDate(iso));
    when.dateTime = iso;
    meta.append(when, ` · ${sizeLabel(d.size)}`);
    body.append(t, meta, h('span', 'hub-badge', what));
    card.append(body);
    this.cardMsg(card, id);
    const actions = h('div', 'hub-backup-actions');
    const first = image
      ? btn('btn primary', 'Náhled', `Náhled: ${what} – ${name}`)
      : btn('btn primary', 'Otevřít jako neuložený', `Otevřít kopii jako neuložený projekt: ${name}`);
    const download = btn('btn', 'Stáhnout', `Stáhnout: ${what} – ${name}`);
    const discard = btn('btn hub-discard', 'Zahodit', `Zahodit: ${what} – ${name}`);
    for (const x of [first, download, discard]) x.disabled = this.backupBusy;
    if (image) {
      first.setAttribute('aria-expanded', 'false');
      first.addEventListener('click', () => void this.togglePreview(card, body, first, d, what));
    } else first.addEventListener('click', () => void this.recoveryAction(id, async () => this.note(id, await this.host.openDeviceCopy(d.key))));
    const save = this.arm(card, `${id} ${d.updatedAt}`, download, async () => {
      const content = await this.host.readDeviceCopy(d.key);
      if (content === null) return 'Uložená verze už tu není.';
      if (!image) return { name: `${name}.aidraft.json`, content, filter: { name: 'Projekt AIDraft (.json)', extensions: ['json'] } };
      const img = imageBlob(content);
      return img ? { name: `${name} – ${what}.${img.ext}`, content: img.blob, filter: { name: 'Obrázek', extensions: [img.ext] } } : 'Uložený obrázek nejde stáhnout (není to podporovaný obrázek).';
    });
    discard.addEventListener('click', () =>
      this.confirmIn(
        actions,
        discard,
        id,
        `Zahodit ${image ? (d.role === 'mine' ? 'uložený původní obrázek' : 'uloženou druhou verzi obrázku') : `kopii projektu „${name}“`} z tohoto zařízení? Uvolní se ${sizeLabel(d.size)}. Pokud jste ${image ? 'obrázek' : 'kopii'} nestáhli${image ? '' : ' ani neuložili'}, nepůjde vrátit.`,
        `Opravdu zahodit: ${what} – ${name}`,
        () =>
          void this.recoveryAction(id, async () => {
            const r = await this.host.deleteDeviceCopy(d.key, d.updatedAt);
            this.backupMsg.set(id, r === 'deleted' ? `Zahozeno: ${what} – ${name}.` : DELETE_MSG[r]);
          }),
      ),
    );
    actions.append(first, save, discard);
    card.append(actions);
    return card;
  }

  /** An image shown only when asked for (a list of many large images would load them all). */
  private async togglePreview(card: HTMLElement, body: HTMLElement, b: HTMLButtonElement, d: DeviceCopy, what: string) {
    const shown = body.querySelector('.hub-dthumb, .hub-dthumb-missing');
    if (shown) {
      shown.remove();
      b.setAttribute('aria-expanded', 'false');
      return;
    }
    const value = await this.host.readDeviceCopy(d.key);
    if (!card.isConnected || body.querySelector('.hub-dthumb, .hub-dthumb-missing')) return;
    if (showableImage(value)) {
      const img = h('img', 'hub-dthumb');
      img.alt = stripInvisible(`${what} – ${d.title || 'Bez názvu'}`);
      img.decoding = 'async';
      img.src = value;
      body.append(img);
    } else {
      const miss = h('p', 'small hub-dthumb-missing', value === null ? 'Uložená verze už tu není.' : 'Obrázek nejde zobrazit (není to podporovaný obrázek).');
      body.append(miss);
      announce(miss.textContent ?? '');
    }
    b.setAttribute('aria-expanded', 'true');
  }

  private clearMsgs() {
    this.backupMsg.clear();
    this.msgSaid.clear();
  }

  /** The cards' messages for screen readers: each one once – the cards are drawn anew at every change (#598). */
  private sayMsgs() {
    for (const [id, m] of this.backupMsg) if (this.msgSaid.get(id) !== m) announce(m);
    this.msgSaid = new Map(this.backupMsg);
  }

  private note(id: string, m: string | null) {
    if (m) this.backupMsg.set(id, m);
  }

  private cardMsg(card: HTMLElement, id: string) {
    const msg = this.backupMsg.get(id);
    if (!msg) return;
    const p = h('p', 'hub-error small', msg);
    card.append(p);
  }

  /** A destructive action asks in the card: the buttons replaced by the question, „Zpět“ focused (the safe choice). */
  private confirmIn(actions: HTMLElement, from: HTMLButtonElement, id: string, question: string, label: string, yesDo: () => void, yesText = 'Zahodit', yesClass = 'btn hub-discard') {
    const ask = h('div', 'hub-backup-actions hub-backup-confirm');
    ask.setAttribute('role', 'group');
    const q = h('p', 'small hub-confirm-text', question);
    q.id = `${id}-q`;
    ask.setAttribute('aria-labelledby', q.id);
    const yes = btn(yesClass, yesText, label);
    const back = btn('btn', 'Zpět');
    back.setAttribute('aria-describedby', q.id);
    back.addEventListener('click', () => {
      ask.replaceWith(actions);
      from.focus();
    });
    yes.addEventListener('click', yesDo);
    ask.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        back.click();
      }
    });
    ask.append(q, yes, back);
    actions.replaceWith(ask);
    back.focus();
  }

  /** One recovery action at a time (shared with the backups); the unsent and discarded lists are read again. */
  private async recoveryAction(id: string, run: () => Promise<void>) {
    if (this.backupBusy) return;
    this.backupBusy = true;
    this.clearMsgs();
    this.recoveryNote = null;
    const same = this.accountIs();
    for (const b of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-backup .btn'))) b.disabled = true;
    try {
      await run();
    } catch (e) {
      this.backupMsg.set(id, errMsg(e));
    } finally {
      this.backupBusy = false;
    }
    if (!same()) this.backupMsg.delete(id);
    if (!this.visible || !same()) return;
    const lists = await this.recoveryLists();
    if (!same()) return;
    [this.unsent, this.dropped, this.devCopies] = lists;
    // The card is gone (discarded, repaired, deleted): its message shown above the lists instead.
    const gone =
      !this.unsent.some((u) => `un-${u.fileId}` === id) && !this.dropped.some((d) => `dr-${d.at}-${d.fileId}` === id) && !this.devCopies.some((d) => devId(d) === id);
    if (gone && this.backupMsg.has(id)) {
      this.recoveryNote = this.backupMsg.get(id)!;
      this.backupMsg.delete(id);
    }
    this.renderLists();
    const card = this.body.querySelector<HTMLElement>(`#${CSS.escape(id)}`)?.closest('.hub-backup');
    (card?.querySelector<HTMLButtonElement>('.btn.primary') ??
      this.body.querySelector<HTMLElement>('#hub-recovery-note') ??
      this.body.querySelector<HTMLElement>('.hub-recovery .btn.primary') ??
      this.body.querySelector<HTMLElement>('.hub-tools .hub-search'))?.focus();
  }

  /** One action at a time (shared with the backups); the list is read again afterwards. */
  private async rescuedAction(id: string, run: () => Promise<void>) {
    if (this.backupBusy) return;
    const same = this.accountIs();
    this.backupBusy = true;
    this.clearMsgs();
    for (const b of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-backup .btn'))) b.disabled = true;
    try {
      await run();
    } catch (e) {
      this.backupMsg.set(id, errMsg(e));
    } finally {
      this.backupBusy = false;
    }
    if (!same()) this.backupMsg.delete(id);
    if (!this.visible || !same()) return;
    const rescued = await this.host.cloud.listRescued().catch(() => [] as Rescued[]);
    if (!same()) return;
    this.rescued = rescued;
    this.renderLists();
    const card = this.body.querySelector<HTMLElement>(`#${id}`)?.closest('.hub-backup');
    (card?.querySelector<HTMLButtonElement>('.btn.primary') ?? this.body.querySelector<HTMLElement>('.hub-tools .hub-search'))?.focus();
  }

  /** „Zahodit“ asks in the card: the buttons replaced by the question, „Zpět“ focused (the safe choice). */
  private confirmDiscard(b: BackupInfo, actions: HTMLElement) {
    const ask = h('div', 'hub-backup-actions hub-backup-confirm');
    ask.setAttribute('role', 'group');
    const q = h(
      'p',
      'small hub-confirm-text',
      b.unsaved || !b.locKey
        ? 'Zahodit zálohu? Obsahuje neuložené změny a nepůjde ji vrátit. Můžete ji nejdřív stáhnout.'
        : 'Zahodit zálohu? Samotný soubor zůstane beze změny.',
    );
    q.id = `bk-q-${b.id}`;
    ask.setAttribute('aria-labelledby', q.id);
    const yes = btn('btn hub-discard', 'Zahodit', `Opravdu zahodit zálohu: ${b.title || 'Bez názvu'}`);
    const back = btn('btn', 'Zpět');
    back.setAttribute('aria-describedby', q.id);
    back.addEventListener('click', () => {
      ask.replaceWith(actions);
      actions.querySelector<HTMLButtonElement>('.hub-discard')?.focus();
    });
    yes.addEventListener('click', () =>
      void this.backupAction(b.id, 'discard', async () => {
        const r = await this.host.discardBackup(b.id, b.at);
        if (r !== 'done') this.backupMsg.set(b.id, DISCARD_MSG[r]);
      }),
    );
    ask.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        back.click();
      }
    });
    ask.append(q, yes, back);
    actions.replaceWith(ask);
    back.focus();
  }

  /** One backup action at a time; the list is read again afterwards (another window may have taken one). */
  private async backupAction(id: string, act: 'restore' | 'download' | 'discard', run: () => Promise<void>) {
    if (this.backupBusy) return;
    this.backupBusy = true;
    this.clearMsgs();
    this.recoveryNote = null;
    const same = this.accountIs();
    for (const b of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-backup .btn'))) b.disabled = true;
    try {
      await run();
    } catch (e) {
      this.backupMsg.set(id, errMsg(e));
    }
    if (!this.visible) {
      this.backupBusy = false;
      return;
    }
    const ids = this.backups.map((b) => b.id);
    // Busy until the list is read again: a read started before the action can't show it any more (#67).
    ++this.backupsGen;
    this.gotBackups(await this.host.backups().catch(() => [] as BackupInfo[]));
    this.backupBusy = false;
    if (!same()) this.backupMsg.delete(id); // never told to another account (D-204)
    // The card is gone (its changes were sent meanwhile, #706): what was said about it is shown above the lists instead.
    const said = this.backups.some((b) => b.id === id) ? undefined : this.backupMsg.get(id);
    if (said) {
      this.recoveryNote = said;
      this.backupMsg.delete(id);
    }
    this.renderLists();
    if (said) this.body.querySelector<HTMLElement>('#hub-recovery-note')?.focus();
    else this.focusBackup(id, act, ids);
  }

  /** Focus stays in the list: the same button of the same card, the next card, or the search (list empty). */
  private focusBackup(id: string, act: string, ids: string[]) {
    const at = Math.max(0, ids.indexOf(id));
    const same = this.backups.find((b) => b.id === id);
    const next = same ?? this.backups[Math.min(at, this.backups.length - 1)];
    const card = next ? this.body.querySelector<HTMLElement>(`#bk-${next.id}`)?.closest('.hub-backup') : null;
    const target = card
      ? card.querySelector<HTMLButtonElement>(same ? `[data-act="${act}"]` : '.btn.primary')
      : this.body.querySelector<HTMLElement>('.hub-tools .hub-search');
    target?.focus();
  }

  private doRestore(b: BackupInfo) {
    void this.backupAction(b.id, 'restore', async () => {
      const m = await this.host.restoreBackup(b.id);
      if (m) this.backupMsg.set(b.id, m);
    });
  }

  /** „Obnovit“ of the old single key changed lately: asked in the card first (#103). */
  private confirmRestore(b: BackupInfo, actions: HTMLElement, from: HTMLButtonElement) {
    this.confirmIn(
      actions,
      from,
      `bk-r-${b.id}`,
      'Obnovit zálohu? Okno starší verze ji možná ještě zapisuje a projekt by pak byl otevřený dvakrát. Nejdřív zavřete ostatní okna.',
      `Opravdu obnovit zálohu: ${b.title || 'Bez názvu'}`,
      () => this.doRestore(b),
      'Obnovit',
      'btn primary', // not destructive: two copies of one project, nothing lost
    );
  }

  /** „Obnovit“ of the old single key drawn as not recent: read again – changed lately since: the question; otherwise restored (#103). */
  private async recheckRestore(b: BackupInfo) {
    if (this.backupBusy) return;
    this.backupBusy = true;
    this.clearMsgs();
    for (const x of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-backup .btn'))) x.disabled = true;
    ++this.backupsGen;
    const next = await this.host.backups().catch(() => null);
    this.backupBusy = false;
    if (!this.visible) return;
    const now = next?.find((x) => x.id === b.id);
    if (!next || !now?.recent) {
      // Not recent (or not read: restoring decides under the backup's lock as before).
      if (next) this.gotBackups(next);
      if (next && !now) {
        this.renderLists();
        this.focusBackup(b.id, 'restore', [b.id]);
        return;
      }
      this.doRestore(now ?? b);
      return;
    }
    this.gotBackups(next);
    this.renderLists();
    const card = this.body.querySelector<HTMLElement>(`#bk-${now.id}`)?.closest('.hub-backup');
    const actions = card?.querySelector<HTMLElement>('.hub-backup-actions');
    const restore = card?.querySelector<HTMLButtonElement>('[data-act="restore"]');
    if (actions && restore) this.confirmRestore(now, actions, restore);
  }

  /** „Zahodit“ of a card whose file was open in another window or whose old single key changed lately: read again – still so: why; otherwise the question (#67, #103). */
  private async recheckDiscard(b: BackupInfo) {
    if (this.backupBusy) return;
    this.backupBusy = true;
    this.clearMsgs();
    for (const x of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-backup .btn'))) x.disabled = true;
    const ids = this.backups.map((x) => x.id);
    ++this.backupsGen;
    const next = await this.host.backups().catch(() => null);
    this.backupBusy = false;
    if (next) this.gotBackups(next);
    if (!this.visible) return;
    const now = this.backups.find((x) => x.id === b.id);
    const block = now ? discardBlock(now) : null;
    if (!next && now) this.backupMsg.set(b.id, b.elsewhere ? 'Nepodařilo se ověřit, jestli je soubor pořád otevřený v jiném okně. Zkuste to znovu.' : 'Nepodařilo se ověřit zálohu. Zkuste to znovu.');
    else if (block === 'elsewhere') this.backupMsg.set(b.id, 'Soubor je pořád otevřený v jiném okně. Zavřete to okno, pak půjde záloha zahodit.');
    else if (block === 'recent') this.backupMsg.set(b.id, DISCARD_MSG.recent);
    this.renderLists();
    const actions = next && now && !block ? this.body.querySelector<HTMLElement>(`#bk-${now.id}`)?.closest('.hub-backup')?.querySelector<HTMLElement>('.hub-backup-actions') : null;
    if (now && actions) this.confirmDiscard(now, actions);
    else this.focusBackup(b.id, 'discard', ids);
  }

  private newsTimer = 0;
  private laterSet = false;

  /** They changed, but the focus or a question kept them from being drawn: once it is left. */
  private backupsLater() {
    if (this.laterSet) return;
    this.laterSet = true;
    const left = () => {
      this.laterSet = false;
      this.backupsChanged();
    };
    this.body.addEventListener('focusout', left, { once: true });
  }

  /** The backups changed or their changes were sent, here or in another window (#706): read once for more of it. */
  backupsChanged() {
    if (this.newsTimer || !this.visible) return;
    this.newsTimer = window.setTimeout(() => {
      this.newsTimer = 0;
      // Nothing moves under a press; what is being read now may have been read before the news.
      if (this.pressed || this.loading || this.refreshing || this.backupBusy) return this.backupsChanged();
      if (document.visibilityState !== 'hidden') void this.refreshBackups(); // (hidden: on coming back)
    }, 500);
  }

  /**
   * The window is in front again: the backups only (no Drive / Firestore reads), redrawn only when they
   * changed, never while an action runs or a question is open in a card; the focus stays where it was (#67).
   */
  private async refreshBackups() {
    if (!this.visible || this.loading || this.backupBusy || this.refreshing) return;
    this.refreshing = true;
    const gen = ++this.backupsGen;
    try {
      const next = await this.host.backups().catch(() => null); // an error: the cards stay
      if (!next || gen !== this.backupsGen || !this.visible || this.loading) return;
      if (sameBackups(this.backups, next)) return;
      // Pressed, or an action started, while it was being read (#706): once that is over.
      if (this.pressed || this.backupBusy) return this.backupsChanged();
      if (this.body.querySelector('.hub-backup-confirm')) return this.backupsLater();
      const lists = this.body.querySelector<HTMLElement>('.hub-lists');
      const sec = this.body.querySelector<HTMLElement>('#hub-recovery-h')?.closest('section') ?? null;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      // The section appears / goes away: not while the focus is elsewhere in the lists (it would move).
      const before = this.backups;
      const settling = this.settling;
      this.gotBackups(next);
      const listed = this.listedBackups();
      if (!sec !== !listed.length && active && lists?.contains(active) && !sec?.contains(active)) {
        this.backups = before;
        this.settling = settling;
        return this.backupsLater();
      }
      const top = this.body.querySelector<HTMLElement>('.hub-again');
      const link = this.focusedDownload();
      const inCards = !!active && !!(sec?.contains(active) || top?.contains(active));
      const card = inCards ? active!.closest<HTMLElement>('.hub-backup') : null;
      const keepId = card?.getAttribute('aria-labelledby')?.replace(/^bk-/, '') ?? null;
      const keepAct = active?.dataset.act ?? 'restore';
      const ids = before.map((x) => x.id);
      // „Changed lately“ said earlier: no longer true once the card isn't recent (#103).
      for (const b of next) if (!b.recent && this.backupMsg.get(b.id) === DISCARD_MSG.recent) this.backupMsg.delete(b.id);
      this.paintAgain();
      if (sec && listed.length) sec.replaceWith(this.backupSection());
      else if (sec) sec.remove();
      else if (listed.length) lists?.prepend(this.backupSection());
      if (inCards && document.activeElement !== active) {
        if (link?.isConnected) link.focus();
        else if (keepId) this.focusBackup(keepId, keepAct, ids);
        else (this.body.querySelector<HTMLElement>('.hub-recovery .btn.primary') ?? this.body.querySelector<HTMLElement>('.hub-tools .hub-search'))?.focus();
      }
    } finally {
      this.refreshing = false;
    }
  }

  /**
   * The window is in front again (#560): an invitation may have arrived (or been revoked) meanwhile – the
   * invitations are read again (one query, at most every 30 s) and, when they changed, the lists are drawn
   * again; the focus stays on the same control (or the lists are drawn once it is left).
   */
  private async refreshInvites() {
    // Offline nothing is read (the list would be empty – the invitations shown stay until the next drawing).
    // The server doesn't answer: asked again only as `retryCloud` does.
    if (!this.visible || this.loading || this.inviteBusy || this.cloudPending || this.cloudUnread() || !this.host.cloud.online || Date.now() - this.invitesReadAt < 30_000) return;
    this.invitesReadAt = Date.now();
    const gen = ++this.invitesGen;
    const next = await Promise.resolve()
      .then(() => this.host.cloud.listInvites())
      .catch(() => null);
    if (!next || !this.visible || this.loading || this.inviteBusy || gen !== this.invitesGen) return;
    const list = next.filter((v) => !this.answered.has(v.pid));
    if (JSON.stringify(list) === JSON.stringify(this.invites)) return;
    this.invites = list;
    this.redrawLists(); // now, or once the focus or the press is over
  }

  /** An invitation (D-191): the title (text), who invites (verified e-mail), „Přijmout“ / „Odmítnout“. */
  private inviteCard(v: Invitation): HTMLElement {
    const card = h('article', 'hub-card hub-invite');
    const id = `inv-${v.pid}`;
    card.setAttribute('aria-labelledby', id);
    const body = h('div', 'hub-backup-body');
    const t = h('strong', 'hub-title', v.title);
    t.id = id;
    const meta = h('span', 'muted small hub-path', `zve vás ${v.from}`);
    if (v.at) {
      const iso = new Date(v.at).toISOString();
      const when = h('time', '', formatDate(iso));
      when.dateTime = iso;
      meta.append(' · ', when);
    }
    body.append(t, meta, h('span', 'small', 'Projekt uvidíte, až pozvánku přijmete. Přijměte ji, jen když odesílatele znáte.'));
    const actions = h('div', 'hub-backup-actions');
    const yes = btn('btn primary hub-answer', 'Přijmout', `Přijmout pozvánku do projektu ${v.title}`);
    const no = btn('btn hub-answer', 'Odmítnout', `Odmítnout pozvánku do projektu ${v.title}`);
    for (const b of [yes, no]) this.answerState(b);
    yes.addEventListener('click', () => void this.answerInvite(v, 'joined'));
    no.addEventListener('click', () => {
      this.confirmIn(actions, no, id, `Odmítnout pozvánku do „${v.title}“? Projekt neuvidíte, dokud vás nepozvou znovu.`, `Opravdu odmítnout pozvánku: ${v.title}`, () => void this.answerInvite(v, 'declined'), 'Odmítnout', 'btn hub-answer');
      card.querySelectorAll<HTMLButtonElement>('.hub-backup-confirm .hub-answer').forEach((b) => this.answerState(b));
    });
    actions.append(yes, no);
    card.append(body, actions);
    return card;
  }

  /** An invitation's answer button: offline (or while another answer is sent) it can't be pressed and says why. */
  private answerState(b: HTMLButtonElement) {
    this.answerBtns.add(b);
    const offline = !this.host.cloud.online;
    b.disabled = this.inviteBusy || offline;
    if (offline) b.title = 'Pozvánku přijmete nebo odmítnete po připojení k internetu.';
    else b.removeAttribute('title');
  }

  /** The connection changed while the invitations are shown (#566 2): their answer buttons follow it. */
  private syncInviteButtons() {
    // Also the card's buttons put aside while its question is shown (they come back with „Zpět“).
    for (const b of this.answerBtns) this.answerState(b);
  }

  /** „Přijmout“ / „Odmítnout“ (D-191): one at a time; the lists are read again (the project moves over). */
  private async answerInvite(v: Invitation, answer: 'joined' | 'declined') {
    if (this.inviteBusy) return;
    const uid = this.account;
    this.answering.add(uid);
    for (const b of Array.from(this.body.querySelectorAll<HTMLButtonElement>('.hub-invite .btn'))) b.disabled = true;
    let done = true;
    let msg: string;
    try {
      await this.host.cloud.answerInvite(v.pid, answer);
      msg = answer === 'joined' ? `Projekt „${v.title}“ je mezi sdílenými (Sdíleno se mnou).` : `Pozvánka do „${v.title}“ je odmítnutá.`;
    } catch (e) {
      // InviteGoneError (firestore.ts – not loaded here): its own message says why.
      done = e instanceof Error && e.name === 'InviteGoneError';
      msg = done || (e as Error | null)?.name === 'UnconfirmedError' ? (e as Error).message : `Pozvánku se nepodařilo ${answer === 'joined' ? 'přijmout' : 'odmítnout'}: ${errMsg(e)}`;
    } finally {
      this.answering.delete(uid);
    }
    if (this.account !== uid) return; // another account now: nothing of it is shown or changed
    this.inviteMsg = msg;
    // Answered (or no longer valid): its card goes at once (#560) – the other lists follow when read again.
    if (done) {
      this.answered.add(v.pid);
      this.invites = this.invites.filter((x) => x.pid !== v.pid);
    }
    if (this.visible) {
      // Said here, once – the lists are drawn twice; the focus waits at the heading above it (#598).
      announce(this.inviteMsg);
      this.renderLists();
      this.body.querySelector<HTMLElement>('.hub-invites h2')?.focus();
      await this.reload();
    }
    this.body.querySelector<HTMLElement>('.hub-invites h2')?.focus();
  }

  /** An own shared project without a file (#831): opened as the owner's, or saved somewhere. */
  private ownCard(p: CloudProjectInfo): HTMLElement {
    const what = p.ended ? 'Sdílení skončilo. V tomto zařízení zůstala kopie – otevřete ji a uložte.' : p.waits ? 'Sdílený, čekají v něm neodeslané úpravy. Otevřete ho, ať se odešlou.' : p.filed === false ? 'Sdílený, zatím bez souboru' : 'Sdílený. Pokud má soubor, otevřete radši ten a tato karta zmizí.';
    // Still here after it (the opening failed or was cancelled): the lists are read again.
    const uid = this.account;
    const run = (go: (pid: string) => Promise<void>) => {
      if (this.account !== uid) return;
      void go(p.id).then(() => {
        if (this.visible) void this.reload();
      });
    };
    const card = this.card(p.title, what, () => run((pid) => this.host.openShared(pid)), `share:${p.id}`);
    card.classList.add('shared', 'hub-own');
    const { saveShared } = this.host;
    if (!p.ended && saveShared) {
      const save = btn('btn hub-save', 'Uložit jako…', `Uložit jako – ${p.title}`);
      save.addEventListener('click', () => run(saveShared));
      card.append(save);
    }
    return card;
  }

  /** „Opustit projekt“ in a shared project's menu (D-191): asked first; the lists are read again. */
  private leaveMenu(card: HTMLElement, p: CloudProjectInfo) {
    const uid = this.account;
    const mine = () => this.account === uid;
    const leave = async () => {
      if (!mine()) return;
      const unsent = await this.host.cloud.unsentFor(p.id).catch(() => 0);
      const warn = unsent ? '\n\nMáte u něj úpravy, které se kolegům ještě neodeslaly – po opuštění se už neodešlou (zůstanou jen v tomto zařízení). Počkejte s opuštěním, až budete připojení a úpravy se odešlou.' : '';
      if (!mine() || !(await ask(`Opustit projekt „${iso(cleanShortText(p.title, 120) || 'Bez názvu')}“? Zmizí vám ze seznamu a otevřít ho půjde jen s novou pozvánkou (nebo odkazem, je-li zapnutý).${warn}`, { ok: 'Opustit', cancel: 'Zrušit' })) || !mine()) return;
      try {
        await this.host.cloud.leaveShared(p.id);
      } catch (e) {
        if (mine()) void notify((e as Error | null)?.name === 'UnconfirmedError' ? (e as Error).message : `Projekt se nepodařilo opustit.\n${errMsg(e)}`);
      }
      if (this.visible && mine()) void this.reload();
    };
    const items = () => [
      { label: 'Otevřít', action: () => mine() && card.querySelector<HTMLButtonElement>('.hub-open')?.click() },
      { label: 'Opustit projekt…', danger: true, action: () => void leave() },
    ];
    const more = menuButton(btn('hub-more', '⋯', `Další akce – ${p.title}`));
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, items(), { opener: more });
    });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      showContextMenu(e.clientX, e.clientY, items());
    });
    card.append(more);
  }

  private card(title: string, meta: string, open: (() => void) | null, key?: string | null): HTMLElement {
    const card = h('article', 'hub-card hub-project');
    const main = btn('hub-open', '');
    main.append(h('strong', 'hub-title', title || 'Bez názvu'), h('span', 'muted small hub-path', meta));
    const status = this.statusBadge(key);
    if (status) main.append(status);
    const kind = key ? this.host.seasonKind?.(key) : null;
    if (kind) main.append(h('span', 'hub-badge hub-season', kind === 'season' ? 'Série' : 'Epizoda'));
    // Saved by a newer EZDraft, as found here before (#144): it opens read-only until this one is updated.
    if (key && this.newer.has(key)) {
      const b = h('span', 'hub-badge', 'Novější verze');
      b.title = 'Projekt uložila novější verze EZDraftu – tady ho jde jen číst. Aktualizujte EZDraft.';
      b.append(h('span', 'hub-sr', ' EZDraftu – tady jen ke čtení'));
      main.append(b);
    }
    // Edited by another window of this device (#55): shown for Drive projects (a shared local file has a lock too, D-203).
    if (key?.startsWith('drive:')) {
      main.dataset.lockKey = key;
      if (this.elsewhere.has(key)) main.append(this.elsewhereBadge());
    }
    if (open) main.addEventListener('click', open);
    else main.disabled = true;
    card.append(main);
    return card;
  }

  /** The project open now – asked again by a click: the start may have opened it since the card was drawn (#739). */
  private isOpen(p: { dir: string; file: string } | { id: string }): boolean {
    const { loc } = this.host.store;
    // (The file too: a folder may hold more projects, #822.)
    return 'id' in p ? loc.kind === 'drive' && loc.fileId === p.id : loc.kind === 'local' && localLockKey(loc.dir, loc.file) === localLockKey(p.dir, p.file);
  }
  private openLocal(p: LocalProject) {
    if (this.isOpen(p)) this.host.continueCurrent();
    else void this.host.openLocal(p);
  }

  private driveCard(f: DriveFile): HTMLElement {
    const isOpen = this.isOpen(f);
    const card = this.card(
      fileTitle(f.name),
      `${formatDate(f.modifiedTime)}${isOpen ? ' · otevřený' : ''}`,
      () => (this.isOpen(f) ? this.host.continueCurrent() : void this.host.openDrive(f)),
      locKeyOf({ kind: 'drive', fileId: f.id, folderId: null }),
    );
    const more = menuButton(btn('hub-more', '⋯', 'Další akce'));
    const menu = (x: number, y: number, opener?: HTMLElement) =>
      showContextMenu(x, y, [
        { label: 'Otevřít', action: () => card.querySelector<HTMLButtonElement>('.hub-open')?.click() },
        {
          label: 'Přesunout do koše na Disku',
          danger: true,
          disabled: isOpen,
          action: async () => {
            if (await this.host.trashDrive(f)) void this.reload();
          },
        },
      ], { opener });
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      menu(r.left, r.bottom + 4, more);
    });
    card.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      menu(e.clientX, e.clientY);
    });
    card.append(more);
    return card;
  }
}
