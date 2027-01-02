/**
 * Google account + live collaboration.
 *
 * Storage is handled by ProjectStore (local disk / Google Drive). This controller only adds:
 *  - Google sign-in (identity + Drive access)
 *  - sharing: the owner shares the open project -> a temporary live copy is created in Firestore,
 *    colleagues join via link (view / edit), presence avatars and cursors; every change of the
 *    collaborators shown in the owner's app is saved to the project's own location (`fileChanged`,
 *    D-034). "Ukončit sdílení" deletes the live copy from Firebase again.
 * Without a Firebase configuration everything stays offline.
 */
import { announce, describeDialog, OnceSaid, unannounce } from '../announce';
import { openModal } from '../focusreturn';
import { titleKind } from '../notices';
import * as Y from 'yjs';
import { newProject, normalizeProject, Project, uid as newId } from '../types';
import { groupMarks } from '../textmarks';
import { APP_LEVEL, withWriteLevel, writeLevelOf } from '../caps';
import { forgetTails, readTails } from './tails';
import { asTypedOn, heldNow, heldOf, typedOnHeld } from './heldstate';
import { decideOpened, placelessPrint, readPrint, workPrint, type decideOwner, type OwnerDecision } from './ownersync';
import type { ScriptEditor } from '../editor';
import { cloudConfig } from './config';
import { NO_CLOUD } from './nocloud';
import { ACCOUNT_SEEN_MS, adoptTokens, CloudUser, connectGoogle, hasDriveAccess, onDriveAccessElsewhere, onSignedInElsewhere, signIn, signOutUser, wasSignedIn, watchUser } from './auth';
import { OtherAccountError } from './autherrors';
import * as account from './account';
import { changePasswordDialog, signInDialog, type AccountCalls, type AccountHost } from './accountview';
import { passwordStrength } from './password';
import { peopleSection, type PeopleSink } from './peopleview';
import { linkSection, type LiveView } from './linkview';
import { accountChanged, AccountChangedError, firestoreErrText, unconfirmed } from './firestoreerrors';
import { answered, CACHED_WAIT_MS, type ListEar, type ListWhy } from './serverwait';
import { dropWaiting, prepareWaiting, waiting, waitingModal } from './waiting';
import { chooseAction, promptText } from '../promptdialog';
import { inviteMail, inviteTitle, memberRole, readPeople, verifiedEmail, type PersonRole } from './people';
import { openMail } from '../mailopen';
import { cleanShortText, clipText, iso, stripInvisible } from '../shorttext';
import { canvasMarkKey, CollabSession } from './session';
import { CanvasCollection, SyncEngine, SyncReadError } from './engine';
import type { PutAway } from './paragraphs';
import { clientId, colorFor, LOCAL_HOST_ANSWER_WAIT_MS, LOCAL_ANSWER_WAIT_MS, LocalTransport, NoAccessError, noAccessHere, Peer, RoleChangedError, SharedGoneError } from './transport';
import {
  CloudProjectInfo,
  createCloudProject,
  deleteCloudProject,
  dropCloudProject,
  FirestoreTransport,
  joinCloudProject,
  StopSharingError,
  LinkAccess,
  listCloudProjects,
  markFiled,
  parseShareLink,
  Role,
  chooseLink,
  shareLink,
  updatePeople,
  readTeam,
  watchSharing,
  NotManagerError,
  renameCloudProject,
  TitleTakenError,
  answerInvite,
  leaveProject,
  listInvites,
  OpenCancelledError,
  type Invitation,
  type LinkQuestion,
} from './firestore';
import { CursorLayer, renderAvatars } from './cursors';
import { claimLegacy, copyKey, db, deleteDocs, getDoc, goneKey, itemForAccount, keysWithPrefix, legacyCopyKey, legacyShareKey, ownsLegacy, putDoc, setCurrentAccount, shareKey, takeDoc, titleKey, titleToldKey, updateDoc, type QueueItem } from '../local/db';
import { LIMIT, syncQueue } from '../local/syncqueue';
import { connectivity, isNetworkError } from '../local/connectivity';
import { sameShared } from '../local/merge';
import { MenuItem, menuButton, showContextMenu } from '../contextmenu';
import { holdsHere } from '../askdelete';
import type { SharedAtClose } from '../closing';
import { ask, notify } from '../fileio';
import { getAuthor } from '../identity';

export interface CloudHost {
  editor: ScriptEditor;
  paperWrap: HTMLElement;
  /** The open project with what is typed tracked for the revisions (#345): goes through the whole script. */
  project(): Project;
  /** Its alternates only, nothing tracked (asked for with every key, #715). Missing = `project()`'s. */
  alts?(): Project['alts'];
  /**
   * Places of notes, citations and breakdown marks moved by edits of their text (#805): `hold` = not written now, `release` =
   * those moved here may be written (false = some have to wait yet for a collaborator; `all` = they don't), `sent` = they were.
   * Of a collaborator who did not write theirs (#817): `waits` = there are some, `takeOver` = true: some are written from here now.
   */
  places?: { hold(k: string): boolean; release(all: boolean): boolean; sent(): void; waits?(): boolean; takeOver?(peers: readonly string[], me: string, hidden: boolean): boolean };
  /** A colleague's shared project was opened (it has no location of its own yet). `same` = it is the one shown already. */
  loadShared(p: Project, title: string, same: boolean): void;
  /** The user opens a shared project by its link: the open one is left first, as from the Projects page (#761). */
  openShared?(pid: string): Promise<void>;
  /** Another project is about to replace the one shown, after a wait: what was written meanwhile is asked about. False = it stays. */
  mayReplace?(): Promise<boolean>;
  /** What was written and not sent went with the colleague's project just closed: a sentence about it, or ''. */
  lostWith?(): string;
  /**
   * Merge collaborators' changes into the open document. `live`: a change of the session shown (the
   * script's Zpět / Znovu stay, #248); otherwise another history of the document is shown (cleared).
   */
  applyRemote(p: Project, live?: boolean): void;
  /** … whose plot line / dual mark set here did not go on: a collaborator joined or deleted the line meanwhile (#624). */
  notCarried?(what: readonly { id: string; field: 'color' | 'dual' }[]): void;
  /** The open project shows what the others wrote, and windows closed since left something to look at (#809). */
  leftOver?(): void;
  setReadOnly(ro: boolean): void;
  /** Account / session changed – window title, status bar, Hub. */
  stateChanged(): void;
  /** Owner started / ended sharing: store it in the project (it is then autosaved). */
  setShare(share: { pid: string; owner: string } | null): void;
  openHub(): void;
  /**
   * Sharing of a colleague's project ended: `p` (with the edits that were never sent) stays open as an
   * unsaved project – `replace` = it is the open project already (only marked unsaved), otherwise it is
   * loaded (`same` = over another version of the same project).
   */
  keepUnsaved(p: Project, title: string, replace: boolean, same: boolean): void;
  /**
   * The colleague's project shown is being closed – its account signed out (D-204): what is shown is taken at
   * once and kept for that account on this device. False = it could not be kept.
   */
  keepForAccount?(uid: string, guestPid: string | null, stored: Promise<boolean>): Promise<boolean | 'file'>;
  /** The colleague's project shown is kept as a copy of `uid` before its shared version replaces it (#767): taken at once; true = it is there. */
  keepGuestCopy?(uid: string, pid: string): Promise<boolean>;
  /** … before it is taken: what is being written (a footnote, a field, an entry) goes into the project, windows over it close. */
  finishEditing?(): void;
  /** … and once its account is out: told where the work waits (`joined`: also in the shared project itself). */
  sharedClosed?(joined: boolean, own?: boolean): void;
  /** … then nothing of it is shown any more: the Projects page, as after a start without a project. */
  closeShared?(): void;
  /** Before signing out: a project being saved to a new place gets there first (#765); false = stay signed in. */
  beforeSignOut?(signal: AbortSignal): Promise<boolean>;
  /** Before signing out with a colleague's project open: false = stay signed in (the user cancelled, or it can't be kept). `seen` after a question that may have stopped the window: false = another account (D-225). */
  mayCloseShared?(uid: string, stored: () => Promise<boolean>, seen: () => Promise<boolean>): Promise<boolean>;
  /**
   * Keeps a version that can't be merged automatically as a separate project; true = really kept.
   * Not kept: false, or why (not told by the host – the controller says it once, #33).
   */
  saveConflictCopy(p: Project, why?: string, uid?: string | null): Promise<boolean | { error: string }>;
  /** Key of the open project's location (`local:<path>`, `drive:<id>`); none in memory (F6b). */
  locKey(): string | null;
  /** What is in the location as far as this window knows (last read / written); none if unknown (F6b). */
  currentFile(): { loc: string; content: string } | null;
  /**
   * Owner: the open project's content changed through the session (collaborators' changes shown) –
   * save it to the project's location (debounced). Otherwise the file falls behind the shared copy
   * and replaying it later would delete the collaborators' work (F6, D-034).
   */
  fileChanged(): void;
  /** Saves the open project's current content to its location if `still()` holds right before; true = saved. */
  saveCurrent(still: () => boolean): Promise<boolean>;
  /**
   * False = the open project is edited in another window of this device (D-071): its live copy is not
   * opened here as the owner (that window keeps the file and the shared copy in step). Missing = true.
   */
  mayOpenOwn?(): boolean;
  /** What is typed in the editor goes into `project()` now (it follows 200 ms after the last key). */
  refresh?(): void;
  /** Before the open project becomes shared (D-203): only this window edits it from now on. False = another one shares it. */
  claimShared?(): Promise<boolean>;
  /** Its sharing is to end and it has no file (#831): saved first, or the user ends it without; false = it goes on. */
  endWithoutFile?(): Promise<boolean>;
  /** Is the local file `loc` (`local:…`) there (#831)? Throws, or null, when it can't be found out (its folder not allowed in this run). */
  localFile?(loc: string): Promise<boolean | null>;
  /** The lock `claimShared` took is still this window's (D-203). Missing = true. */
  holdsShared?(): boolean;
  /** The sharing was not turned on after all. */
  unclaimShared?(): void;
  /** Why the open project can't be shared at all now (#144: a newer EZDraft saved it), or null. */
  shareBlocked?(): string | null;
  /** The Projects page is shown over the open project (its messages wait until it is shown again, #566). */
  hubShown?(): boolean;
  /** The open project's name as the owner sees it (file / Drive name) – the shared title (#566); '' = none. */
  projectName?(): string;
  /** `name` as a file's name (a shared title may hold characters a file name can't, #660). */
  asFileName?(name: string): string;
  /** The own project's file gets the shared title (#660). */
  renameFile?(name: string): void;
  /** Said without stopping the work (a notice that stays; not over the Projects page). `kind`: the last one of it only (#678). */
  say?(text: string, kind?: string): void;
  /** The notice of `kind` is no longer true: taken back. True = the user had not closed it. */
  unsay?(kind: string): boolean;
  /** A notice of `kind` is there, not closed by the user. */
  saying?(kind: string): boolean;
  /** `canvasLock()` changed (D-090 (4)). */
  canvasLockChanged?(): void;
  /** What this user wrote in the script went among a paragraph's alternates (#619): where it is. */
  putAway?(text: string): void;
}

/**
 * Why the canvas of the open project may not be edited now (D-090 (4)): its file may hold only part of
 * the shared canvas until the shared state is shown. 'signin' = nobody signed in, 'account' = another
 * account than the one sharing it, 'connect' = the shared state isn't shown yet (opening, offline, failed).
 */
export type CanvasLockWhy = 'signin' | 'account' | 'connect';

/**
 * Where the version or the words of this user are when another device switched, joined … the same paragraph at once
 * (#619; „jinde“: it may be another device of the same user). `names` = the beginnings of the paragraphs' texts.
 */
export function putAwayMsg(kind: PutAway, names: readonly string[]): string {
  const many = names.length > 1;
  const one = names[0] ? `Odstavec „${names[0]}“` : 'Odstavec';
  if (kind === 'text') return many ? `Víc odstavců (${names.length}) bylo mezitím jinde přepnuto na jinou alternativu. Co jste do nich napsali, je mezi jejich alternativami.` : `${one} byl mezitím jinde přepnutý na jinou alternativu. Co jste do něj napsali, je mezi jeho alternativami.`;
  if (kind === 'gone') return many ? `Víc odstavců (${names.length}) už ve scénáři není – jinde byly mezitím spojeny s vedlejšími, odloženy nebo smazány. Verze, na které jste přepnuli, jsou mezi alternativami.` : `${one} už ve scénáři není – jinde byl mezitím spojený s vedlejším, odložený nebo smazaný. Verze, na kterou jste přepnuli, je mezi alternativami.`;
  return many ? `Víc odstavců (${names.length}) se ve stejnou chvíli změnilo i jinde. Ve scénáři jsou tamní verze, vaše jsou mezi jejich alternativami.` : `${one} se ve stejnou chvíli změnil i jinde. Ve scénáři je tamní verze, vaše je mezi jeho alternativami.`;
}

const CANVAS_COLS: readonly CanvasCollection[] = ['bpos', 'btype', 'bedge', 'bscn', 'bchr', 'bseq', 'btag'];

/** A shared project's id: a Firestore document id without ':' or '/' (they would reach other local keys). */
const SHARED_PID = /^[A-Za-z0-9_-]{1,100}$/;

/** Why the owner's file was kept as a conflict copy (F6b). */
const BOTH_CHANGED = 'Vaše verze ze souboru projektu se liší od sdílené kopie – od poslední synchronizace se změnily obě, nebo soubor pochází z jiného zařízení či zálohy – a nešla automaticky spojit.';
/** The own version could not be kept as a conflict copy: one message with why (#33). */
const copyFailed = (r: boolean | { error: string }) =>
  new Error(`Vaši verzi se nepodařilo uložit jako konfliktní kopii, proto se sdílená verze nezobrazila. Soubor projektu zůstal beze změny.${typeof r === 'object' && r.error ? `\nDůvod: ${r.error}` : ''}`);

/** The "canvas unknown" marks of a project stored on this device (missing / unreadable = none). */
async function readCanvasMarks(pid: string): Promise<Set<CanvasCollection>> {
  const out = new Set<CanvasCollection>();
  for (const col of CANVAS_COLS) if (await getDoc(canvasMarkKey(pid, col))) out.add(col);
  return out;
}

/** A new shared title waiting to be sent (`title:<uid>:<pid>`, #660). `from`: the names it may replace; `id`: this choice. */
interface PendingTitle {
  title: string;
  from: string[];
  id: string;
}
/**
 * What the notice about a shared project's name says (#678): the two names that differ, or `unsent` = the name not sent
 * yet. The notice goes when it is no longer so.
 */
type TitleSaid = { uid: string } & ({ shared: string; own: string } | { unsent: string });
/** A name changed under the user's hand: a click sooner than this belongs to the one before. */
export const TITLE_SEEN_MS = 1000;
/** New places of marks are written after such a pause in writing, at the latest after so long (#805). */
export const PLACES_QUIET_MS = 1500;
export const PLACES_MAX_MS = 10_000;
/** How often it is looked whether places are to be written for a collaborator who is gone (#817; nothing is sent by that). */
export const PLACES_LOOK_MS = 10_000;
/** Not sent though the device is online (the server doesn't answer): tried again after this. */
const TITLE_RETRY_MS = 60_000;
/** … then less and less often, at least this often (a spent daily limit: hours). */
const TITLE_RETRY_MAX_MS = 30 * 60_000;

/** … said in the dialog: nothing was done. */
const TITLE_MISSED = 'Názvy se právě změnily. Zkontrolujte je a vyberte znovu.';

export interface SessionInfo {
  pid: string | null;
  title: string;
  role: Role;
  local: boolean;
  ownerName: string;
  /**
   * The account's own role among the people (D-183), kept by the session. The link and the people themselves are
   * never kept here (#588): another Správce changes them – the sharing dialog follows the server while open.
   */
  member?: PersonRole | null;
  /** The server knows that the own project has a file (#831). */
  filed?: boolean;
  /** … it has one as far as it is known: maybe on another device, so it has no card. */
  hasFile?: boolean;
}

/** A place of a project that is a file – not the window's backup. */
const isFile = (loc: string | null | undefined): boolean => !!loc && !loc.startsWith('backup:');

/** The e-mail + password calls of the account dialogs (D-183). */
const accountCalls: AccountCalls = {
  signInEmail: account.signInEmail,
  signUpEmail: account.signUpEmail,
  resetPassword: account.resetPassword,
  resendVerification: account.resendVerification,
  changePassword: account.changePassword,
  strength: passwordStrength,
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  return b;
}

/** A project's name in a message: as text, in one line. */
const quoted = (name: string) => `„${iso(cleanShortText(name, 120))}“`;

/** What went wrong, in Czech (#588: never Firestore's own English text). */
const errMsg = (e: unknown): string => firestoreErrText(e instanceof StopSharingError ? e.reason : e) ?? (e instanceof Error ? e.message : String(e));

/** Firestore's error thrown on with its Czech text; the app's own as it is. */
const inCzech = (e: unknown): never => {
  const text = firestoreErrText(e);
  throw text ? new Error(text) : e;
};

/** The whole content of a shared project this device has no copy of may take this long (said meanwhile). */
const OPEN_WAIT_MS = 300_000;

/** A shared project that can be opened neither from the server nor from this device: why (#597). */
const notHere = (e?: unknown): Error =>
  connectivity.browser && e !== undefined
    ? new Error(`${errMsg(e)}\nTento projekt zatím v zařízení uložený není.`)
    : new Error('Jste offline a tento sdílený projekt zatím v zařízení uložený není.');

/** `what` wasn't confirmed in time – it may have gone through: said so, never as a failure (its message is the whole text). */
const notConfirmed = (what: string) => (e: unknown): never => {
  if (unconfirmed(e)) throw Object.assign(new Error(what), { name: 'UnconfirmedError' });
  return inCzech(e);
};

/** Closing the project took longer than this: a question may have been open. */
const ASKED_MS = 300;

/** The question of signing out was answered after another account signed in (D-225). */
const NOT_SIGNED_OUT = 'Účet se mezitím změnil, proto nebyl nikdo odhlášen. Chcete-li odhlásit současný účet, zvolte Odhlásit znovu.';

/** Said to the account that comes back to a sharing it was turning on (D-215). */
const NOT_SHARED = 'Sdílení se nezapnulo – účet se mezitím změnil. Zapněte ho znovu.';

/** The server didn't say how the sharing is set within this time: said so (it is shown whenever it answers). */
const SHARE_WAIT_MS = 10_000;

const LATER = 'Část vašich posledních úprav se ukáže až po připojení. Nic se neztratilo.';

/** What this device knows of the owner's file and the shared copy (F6b); `loaded` = the project as loaded into this window, `held` = how far that goes (from a backup, #742). */
type OwnPrints = Pick<Parameters<typeof decideOwner>[0], 'loc' | 'synced' | 'wrote'> & { loaded: string | null; rest?: string | null; held: string | null };

export type RemoteRead = { ok: true; project: Project } | { ok: false; error: SyncReadError };

/**
 * Reads collaborators' changes (the session's "remote" event). When the shared data can't be read
 * (`SyncReadError`), the error is returned instead of thrown: nothing is applied, the session keeps
 * its last valid synchronised state and keeps running, and the next remote change is read again.
 * Any other error is rethrown – it is never silently ignored.
 */
export function readRemoteChanges(session: { read(base: Project): Project }, base: Project): RemoteRead {
  try {
    return { ok: true, project: session.read(base) };
  } catch (e) {
    if (e instanceof SyncReadError) return { ok: false, error: e };
    throw e;
  }
}

/** Status bar text while collaborators' changes can't be read. */
export const REMOTE_READ_FAILED =
  'změny od kolegů se nepodařilo načíst – pracujete s poslední platnou verzí, další změny se zkusí načíst automaticky';

/** Status bar text after collaborators' changes could not be shown (safe read-only mode). */
export const REMOTE_APPLY_FAILED =
  'změny od kolegů se nepodařilo zobrazit – úpravy jsou pozastavené, aby se nepřepsala data kolegů; opusťte sdílený projekt a otevřete ho znovu';

/** Status bar text while a newer app writes the shared project (#140): this one only shows it. */
export const NEWER_SHARED = 'sdílený projekt upravuje novější verze EZDraftu – tato verze ho jen zobrazuje; aktualizujte EZDraft';
/** Why the window's unsent edits were kept as a conflict copy (#140). */
/** #140: the edits not sent could not be kept as a copy – they stay shown here. */
export const NEWER_SHARED_UNSAVED = `${NEWER_SHARED} – vaše neodeslané úpravy se nepodařilo uložit jako kopii, uložte je přes Soubor → Uložit jako`;
const NEWER_SHARED_COPY = 'Sdílený projekt upravuje novější verze EZDraftu. Vaše úpravy, které se nestihly odeslat, jsou uložené jako konfliktní kopie.';
/** How long the notice of a role that only reads waits for what the device knows of unsent edits (#819). */
const VIEWER_WAIT_MS = 1_000;

/** The colleague's project shown stays not joined (#767): why, and what to do. */
const STAYS_APART = 'Otevřený projekt zůstal i s úpravami, které kolegové ještě nemají, ale ke sdílení se znovu nepřipojil. Uložte si ho přes Soubor → Uložit jako a sdílený projekt pak otevřete znovu.';

/** … refused in the question about its link: not asked again by itself. */
const NOT_JOINED = 'Otevřený projekt zůstal nepřipojený ke sdílení – co do něj napíšete, se kolegům neodešle. Uložte si ho přes Soubor → Uložit jako, nebo sdílený projekt otevřete znovu.';

export class CloudController {
  user: CloudUser | null = null;
  session: CollabSession | null = null;
  info: SessionInfo | null = null;
  /** The workspace on screen (presence), also for a session that starts later. */
  private view = 'editor';
  private cursors: CursorLayer;
  private dataTimer = 0;
  private status: 'online' | 'offline' | 'error' = 'online';
  private statusMsg = '';
  /** The error said last to screen readers. */
  private readonly errorSaid = new OnceSaid({ urgent: true });
  /** Technical detail of the status (shown as a tooltip). */
  private statusDetail = '';
  /** Why the last read of collaborators' changes failed; null when it succeeded (cleared by the next successful read). */
  private remoteReadError: string | null = null;
  /**
   * Collaborators' changes could not be shown (`host.applyRemote` failed). The engine already counts
   * them as synchronised but the open document doesn't have them, so sending the local state now
   * would write old data over the colleagues' changes. Until the session is left, nothing is sent
   * and the project is read-only. Only `leave()` clears it – not a reconnect.
   */
  private remoteApplyFailed = false;
  private remoteApplyDetail = '';
  /**
   * The shared document is written by a newer app (#140, `f/rw` above APP_LEVEL): read-only like the
   * safe mode – shown, never written to (edits, data, leaving) nor saved into the owner's file.
   */
  private docTooNew = false;
  /**
   * #140: edits not sent when the newer app's level arrived are shown as they are until they are kept in
   * a conflict copy (the shared state is not shown over them before); `newerCopyFailed`: never kept.
   */
  private newerKeepOwn = false;
  private newerCopyFailed = false;
  private newerKeeping: Promise<void> | null = null;
  /**
   * The open document shows this session's shared content. Until it does (while the session is
   * being opened, or when opening failed) the local state belongs to another project or an older
   * version and is never sent. Always false for a new session; set only after a successful load.
   * Incoming changes are not affected (see the `remote` event).
   */
  private loaded = false;
  /**
   * Own shared projects (pid) whose file was loaded without (part of) the canvas – saved by an app
   * version without it. Replaying such a file must not delete the shared positions / types it lacks
   * (D-060 (1)). In memory (this run, also without IndexedDB) and in IndexedDB (`canvasMarkKey`,
   * survives a restart, shared by the windows); cleared only once the complete canvas was saved.
   */
  private canvasUnknown = new Map<string, Set<CanvasCollection>>();
  /** The loaded own shared project (`loads` = which load): its canvas is locked until its shared state is shown. */
  private canvasLoad: { pid: string; owner: string; loads: number } | null = null;
  /** `loads` of the load whose shared state was shown (the canvas complete). */
  private canvasShownAt = -1;
  private lockSeen: CanvasLockWhy | null = null;
  /** Loads per pid – a mark is cleared only if the project wasn't loaded again meanwhile. */
  private markGen = new Map<string, number>();
  /** Mark reads / writes of this window, in order. */
  private markIO: Promise<unknown> = Promise.resolve();
  /** Writes of the owner's sync print, in order (F6b). */
  private syncIO: Promise<unknown> = Promise.resolve();
  /**
   * Openings of a session (D-033): `leave()` and every new opening make older ones stale; `loads`
   * counts the projects loaded in the app (main.ts loadProject -> noteLoaded, which runs before the
   * open project changes, with no wait in between). An opening goes on after a wait only while both
   * are unchanged – otherwise it would write / show its project in another one.
   */
  private openSeq = 0;
  /** Opening requests (each click): the latest one wins, whichever finishes leave() first. */
  private requests = 0;
  private loads = 0;
  /** A session's own project is being loaded (host.loadShared) – that load doesn't end the session. */
  private ownLoad = false;
  /** `loads` of the project the current session belongs to (-1 = none). */
  private sessionLoads = -1;

  /** host.loadShared for the current session: its own load (no leave in noteLoaded); `sessionLoads` follows it. */
  private loadSharedOwn(p: Project, title: string) {
    this.ownLoad = true;
    try {
      this.host.loadShared(p, title, !!this.info?.pid && this.shows(this.info.pid));
    } finally {
      this.ownLoad = false;
    }
    this.sessionLoads = this.loads;
  }

  /** May the project `pid` (its shared version `next`) replace what is shown? (Written while it was waited for, #761, #767.) */
  private async mayShow(pid: string, next: () => Project): Promise<boolean> {
    if (this.shows(pid)) return this.keepShown(pid, next);
    if (!this.host.mayReplace) return true;
    // (Its sharing ended while asked: one question for both.)
    this.askingShown ??= this.host.mayReplace().finally(() => (this.askingShown = null));
    return this.askingShown;
  }
  /** The question is open: the session is connected already, but what is shown is another project – nothing of it is shown there. */
  private askingShown: Promise<boolean> | null = null;

  /**
   * The colleague's project shown belongs to this sharing (#767): joined to it, or to be joined again – until another
   * project is loaded, the user leaves the sharing, it ends, the account loses the access, or joining would replace the
   * only place that has something (`apart`). The window's backup carries it (`shownGuestPid`).
   */
  private rejoin: string | null = null;
  /** … not joined now, but it will be. */
  private get rejoinPid(): string | null {
    return this.rejoin && this.shows(this.rejoin) ? this.rejoin : null;
  }
  /** The colleague's project shown can't be joined: its shared version would replace what is nowhere else. Said once. */
  private apart: string | null = null;
  /** The colleague's project as it was when its session was left, or loaded from its backup: all of that is sent, queued or in a copy ('' = some of it is not). */
  private leftPrint: { pid: string; print: string } | null = null;

  /** The opening of `failed` ended in vain: the project still shown is joined to its sharing again. */
  private stayWithOpen(failed: string) {
    if (this.rejoinPid === failed) {
      this.rejoin = null;
      this.ownWaitOver();
      return void notify(NOT_JOINED);
    }
    if (this.rejoinPid) this.pendingShared = this.rejoinPid;
    void this.reconnect(true);
  }

  private staysApart() {
    this.rejoin = this.apart = null;
    void notify(STAYS_APART);
  }

  /** Written in the colleague's project shown since it was left or restored – nothing sends that. */
  private changedApart(pid: string): boolean {
    return this.leftPrint?.pid !== pid || this.leftPrint.print !== workPrint(this.host.project()); // (not known: changed)
  }

  /**
   * The shared version is about to take the place of the same project shown here: what was written into it while it was
   * not joined goes into a copy first (D-256) – never sent, it could double. No room for it: false, it stays as it is.
   */
  private keeping = false; // nothing of the session is shown meanwhile
  private async keepShown(pid: string, next: () => Project): Promise<boolean> {
    if (this.apart === pid) {
      this.staysApart();
      return false;
    }
    this.host.refresh?.(); // the last keys typed
    if (!this.changedApart(pid) || workPrint(next()) === workPrint(this.host.project())) return true;
    const owner = this.copyOwner;
    const s = this.session;
    // Nothing typed while the copy is being saved could be kept: read-only meanwhile.
    this.host.setReadOnly(true);
    this.keeping = true;
    let kept = false;
    try {
      kept = !!owner && ((await this.host.keepGuestCopy?.(owner, pid)) ?? false);
    } catch {
      /* not kept */
    } finally {
      this.keeping = false;
      if (this.session === s) this.host.setReadOnly(s?.role === 'viewer' || !!s?.noAccess || this.holdReadOnly || this.docTooNew);
    }
    if (!kept && this.shows(pid)) this.staysApart();
    return kept;
  }

  /** The current session belongs to the open project (no other project was loaded since). */
  private belongs(): boolean {
    return this.sessionLoads === this.loads;
  }

  /** A stale opening ends: its session is stopped, nothing else is touched. */
  private async stale(s: CollabSession | null): Promise<false> {
    await this.abandon(s);
    return false;
  }

  /** Stops a session of a stale opening without sending anything (loaded = false, D-032). */
  private async abandon(s: CollabSession | null) {
    if (!s) return;
    if (this.session === s) await this.endSession();
    else await s.stop().catch(() => undefined);
  }

  /** Collaborators' changes were shown while the own shared project was being opened – save it once it is open. */
  private unsavedRemote = false;

  /** Local changes may be sent to the shared document. */
  private get canSend(): boolean {
    // Never into a document a newer app writes (#140) – also before its remote event is handled.
    return this.mayWrite && !this.docTooNew && (this.session?.engine.writeLevel() ?? 1) <= APP_LEVEL;
  }

  /** The session may write, the write level aside (#140). */
  private get mayWrite(): boolean {
    // Never into a session whose project is not the open one any more (D-033).
    return this.loaded && !this.remoteApplyFailed && this.belongs();
  }
  private accountEl = document.getElementById('account')!;
  private presenceEl = document.getElementById('presence')!;
  private statusEl = document.getElementById('cloud-status')!;
  private dlg: HTMLDialogElement;
  private listeners: (() => void)[] = [];
  private watching = false;
  /** A colleague's shared project was open before a restart – reconnect after sign-in. */
  get pendingShared(): string | null {
    return this.pending;
  }
  set pendingShared(pid: string | null) {
    this.pending = pid;
    this.tellConnecting();
  }
  private pending: string | null = null;
  /** The colleague's project whose content was loaded last – also from a backup, after its session ended, or while it waits to be joined. */
  private shownPid: string | null = null;
  /** A colleague's project was loaded from its backup: joined again once possible (null = never). */
  restoredShared(pid: string | null) {
    this.pendingShared = this.shownPid = this.rejoin = pid;
    this.apart = null;
    this.leftPrint = pid ? { pid, print: workPrint(this.host.project()) } : null;
  }
  /** The colleague's project `pid` is the one shown: opened again, it is no other project (#761). Not an own file made of it since. */
  shows(pid: string): boolean {
    const at = this.host.locKey();
    return this.shownPid === pid && (!at || at.startsWith('backup:'));
  }

  /** The shared project being opened now (`openCloud`; the latest one asked for – an earlier one still running is stale). */
  private openingNow: { pid: string } | null = null;
  /** The shared project whose connection is only being made (#682): its edits wait for that, not for being opened. */
  get connectingPid(): string | null {
    const i = this.info;
    if (this.session && i && !i.local) return i.role === 'viewer' || this.session.noAccess || this.session.isConnected ? null : i.pid;
    return this.openingNow?.pid ?? this.pending;
  }
  private connectingTold: string | null = null;
  /** The status bar speaks of it: told when it changes. */
  private tellConnecting() {
    if (this.connectingPid === this.connectingTold) return;
    this.connectingTold = this.connectingPid;
    syncQueue.tell();
  }

  constructor(private host: CloudHost) {
    prepareWaiting();
    heldNow.of = () => this.heldState();
    this.cursors = new CursorLayer(host.editor, host.paperWrap);
    this.dlg = h('dialog', 'cloud-dialog');
    this.dlg.addEventListener('click', (e) => e.target === this.dlg && this.dlg.close());
    // A password never stays in the closed dialog (the account dialogs, D-183).
    this.dlg.addEventListener('close', () => this.dlg.querySelectorAll<HTMLInputElement>('.acc-form input:not([type="checkbox"])').forEach((i) => i.name !== 'email' && i.name !== 'name' && (i.value = '')));
    // (Closed and opened again before the event came: the new content keeps its listeners.)
    this.dlg.addEventListener('close', () => !this.dlg.open && this.stopShareWatch());
    document.body.append(this.dlg);
    this.renderAccount();
    this.renderStatus();
    // Back online with the canvas still locked (the shared state never shown): opened again by itself (D-090 (4)).
    // Only when a server answered: a report taken back comes also while a project is being left (#675).
    connectivity.onChange('firebase', (on, sure) => {
      if (on && sure && this.ownWait) this.ownWait.back = true; // (also while it is just being tried)
      if (on && sure && (this.canvasLock() === 'connect' || this.ownNotLive())) void this.reconnect(true).catch(() => undefined);
    });
    // The open shared project's edits not sent yet: never „synchronizováno“ while they wait (#559).
    syncQueue.subscribe(() => this.countUnsent());
    // A shared title chosen without a connection (#660).
    connectivity.onChange('firebase', (on) => on && void this.sendTitles());
    // Drive connected (or lost) in another window (#706), also while this one is starting: the account button and Projekty follow.
    onDriveAccessElsewhere(() => {
      if (!this.user) return;
      const focused = this.accountEl.contains(document.activeElement);
      this.renderAccount();
      if (focused) this.accountEl.querySelector<HTMLElement>('button')?.focus();
    });
  }

  /** The work print of the own shared project as it was loaded (what is typed before its shared state is shown is told by it, D-203). */
  private loadedPrint: { pid: string; print: string; held: string | null; rest?: string } | null = null;

  /** Its own live copy again, unless something is being opened already. */
  reconnectIdle() {
    if (!this.openings) void this.reconnect(true);
  }

  /** Openings running (`openCloud`). */
  private openings = 0;

  /** The open project is shared by this account and edited here, but its live copy isn't open – the network failed (D-203). */
  private ownNotLive(): boolean {
    const share = this.host.project().share;
    if (!share && this.ownWait) return !!this.user && this.ownWait.pid === this.rejoinPid && !this.session && !this.openings;
    return !!share && !!this.user && share.owner === this.user.uid && !this.session && !this.openings && this.sharingEnds !== this.loads && this.host.mayOpenOwn?.() !== false;
  }

  /**
   * The own shared project whose opening got no answer and which this device has no copy of (#682): nobody follows that
   * server, so it is tried again here – with growing gaps, or once the network is back.
   */
  private ownWait: { pid: string; loads: number; gap: number; /** The network came back: from the shortest gap again. */ back?: boolean } | null = null;
  private ownTimer = 0;
  /** The sharing of the project shown: its own, or the colleague's it is to be joined to (#767). */
  private sharedHere(): string | undefined {
    return this.host.project().share?.pid ?? this.rejoinPid ?? undefined;
  }
  /** … it is still the open one, and edited here. */
  private ownWaits(pid = this.sharedHere()): boolean {
    return this.ownWait?.pid === pid && !this.ownWaitEnds() && this.host.mayOpenOwn?.() !== false;
  }
  /** Nothing to wait for any more. (Edited in another window: only not tried – a handover may still fail.) */
  private ownWaitEnds(): boolean {
    const w = this.ownWait;
    if (!w || w.loads !== this.loads || this.sharedHere() !== w.pid || !this.user) return true;
    return !!this.session || this.sharingEnds === this.loads;
  }
  private waitForOwn(pid: string) {
    // (A colleague's is asked for less often: its project is shown from its backup.)
    const guest = this.host.project().share?.pid !== pid;
    const [first, most] = guest ? [10_000, 300_000] : [2_000, 60_000];
    if (guest) this.pendingShared = pid;
    this.ownWait = { pid, loads: this.loads, gap: this.ownWaits(pid) && !this.ownWait!.back ? Math.min(most, this.ownWait!.gap * 2) : first };
    this.ownAgain();
    this.renderStatus();
  }
  private ownAgain() {
    clearTimeout(this.ownTimer);
    this.ownTimer = window.setTimeout(() => {
      this.ownTimer = 0;
      if (this.openings) return; // it goes on once that ends
      if (this.ownWaitEnds()) return this.ownWaitOver();
      if (this.sharingStarts === this.loads) return this.ownAgain();
      // Edited in another window, or no network at all.
      if (!this.ownNotLive() || !connectivity.mayAsk) return this.ownAgain();
      void this.reconnect(true).catch(() => undefined);
    }, this.ownWait!.gap);
  }
  /** An opening ended, whichever (also one the user cancelled, or another project's in vain): waited on, or not any more. */
  private ownWaitOn() {
    if (!this.ownWait || this.openings) return;
    if (this.ownWaitEnds()) this.ownWaitOver();
    else if (!this.ownTimer) this.ownAgain();
  }
  private ownWaitOver() {
    clearTimeout(this.ownTimer);
    this.ownTimer = 0;
    if (!this.ownWait) return;
    this.ownWait = null;
    this.renderStatus();
  }

  async init() {
    const params = new URLSearchParams(location.search);
    const room = params.get('collab');
    if (room) {
      await this.startLocal(room, params.has('host'));
      return;
    }
    // Nobody signed in at the start: Firebase isn't loaded until another window signs in (#672).
    if (cloudConfig) {
      let told = false;
      const follow = () => void (told && wasSignedIn() && this.watch(false, true));
      onSignedInElsewhere(() => ((told = true), follow()));
      connectivity.onChange('firebase', (on) => on && follow()); // (Firebase couldn't be loaded then)
    }
    if (cloudConfig && wasSignedIn()) await this.watch(true);
    // No sign-in to restore: the earlier versions' data belongs to nobody (#63, decided once).
    // (A build without the cloud decides nothing for an account signed in here before, #668.)
    else if (!wasSignedIn()) claimLegacy(null);
  }

  /**
   * Start-up, before any project is restored: the account of the persistent sign-in is known first, so
   * a restored Drive project is never saved without it (D-080). Waits for Firebase's first answer (at most
   * a few seconds). Not signed in: nothing to wait for. Not for the local collaboration test room.
   */
  async startAccount(): Promise<void> {
    if (new URLSearchParams(location.search).get('collab')) return;
    if (!(cloudConfig && wasSignedIn())) return;
    const known = new Promise<void>((r) => (this.firstAuth = r));
    // Never longer than this, whatever hangs (loading Firebase, its first answer).
    await Promise.race([Promise.all([this.watch(true), known]), new Promise<void>((r) => setTimeout(r, 8_000))]);
  }

  /** Resolved by Firebase's first answer about the account (startAccount). */
  private firstAuth: (() => void) | null = null;

  /** `restoring` = started for the persistent sign-in at start-up (not an interactive sign-in). `quiet`: a failure isn't shown (tried again later). */
  private async watch(restoring = false, quiet = false) {
    if (this.watching) return;
    this.watching = true;
    let first = true;
    try {
      await watchUser((u) => {
        // The account restored at start-up owns the earlier versions' data – decided once (#63) – and the
        // Drive tokens of an earlier version (D-080).
        if (first && restoring) {
          claimLegacy(u?.uid ?? null);
          if (u) adoptTokens(u.uid);
        }
        // Asked because of the dialog, and nobody is signed in: nothing changes (what is under the dialog keeps the focus).
        const same = first && quiet && !u && !this.user;
        if (!same) this.accountTold(u);
        first = false;
      });
    } catch (e) {
      this.watching = false;
      if (!quiet) this.setStatus('error', errMsg(e));
      // No answer will come: start-up doesn't wait for one.
      this.firstAuth?.();
      this.firstAuth = null;
    }
  }

  /** Firebase says who is signed in – also changed in another window. */
  private accountTold(u: CloudUser | null) {
    this.setUser(u);
    this.firstAuth?.();
    this.firstAuth = null;
    this.renderAccount();
    this.renderStatus();
    this.accountBack();
  }

  /** The account signed in now: its own shared project shown here connects again – once, whoever tells of the account first. */
  private accountBack() {
    if (!this.user || this.backTurn === this.accountTurn) return;
    if (this.sharingEnds === this.loads) return; // its live copy is being deleted: `endSharing` connects it again if it stays
    this.backTurn = this.accountTurn;
    void this.reconnect();
  }
  private backTurn = -1;

  /**
   * Counts the changes of the account (D-215). An action that waits for the server belongs to the account that started
   * it: its result is shown only to that one (`user.uid`), and an answer that came after any change isn't trusted –
   * the server may have refused it because of the account signed in now.
   */
  private accountTurn = 0;
  /** Aborted when the account changes. */
  private accountEnd = new AbortController();
  /** „Odhlašuji…“ is waiting: closed now, the window would leave the account signed in (D-225). */
  signingOut = false;
  /** The account whose own dialog (a new password) is open; null = any other dialog (D-225). */
  private dlgOf: string | null = null;
  /** The sign-in dialog shown: told when the account changes (D-232). */
  private dlgWatch: (() => void) | null = null;

  /**
   * The signed-in account. Another account now (signed in / out here, in another window, or another account picked when
   * signing in again): the previous account's session ends and an opening still running becomes stale –
   * nothing of it may continue under the new one (G4 F1). A local room (no account data) stays.
   */
  private setUser(u: CloudUser | null) {
    const changed = (u?.uid ?? null) !== (this.user?.uid ?? null);
    // A colleague's project open under another account: closed before the new one is known (D-204).
    if (this.copyOwner && this.copyOwner !== (u?.uid ?? null)) void this.closeShared().then((told) => told?.());
    // A colleague's project to join again belongs to the account that left it (G4 #234) – never joined
    // under another one. (Known before sign-in, after a restart, it is kept: nobody was signed in before.)
    if (changed && this.user) this.pendingShared = this.rejoin = null;
    this.user = u;
    if (changed) {
      if (this.dlgOf && this.dlg.open) this.dlg.close(); // the previous account's password
      this.accountTurn++;
      this.ownWaitOver();
      this.accountEnd.abort(); // questions about the previous account close
      this.accountEnd = new AbortController();
      dropWaiting();
      this.titleCheck();
    }
    setCurrentAccount(u?.uid ?? null);
    if (changed) syncQueue.accountChanged();
    if (changed && u) void this.sendTitles();
    if (changed && !this.info?.local) void this.endSession();
    if (changed && this.dlg.open) this.dlgWatch?.();
    this.canvasLockChanged();
  }

  /**
   * The account the open project belongs to when it is a colleague's opened here (D-204) – also after its session
   * or its sharing ended; null = not one (an own project, a file, another project loaded since).
   */
  private guestOwner: string | null = null;
  /** … it is that account's own project, opened from its live copy (#831). */
  private guestOwn = false;
  get ownCopy(): boolean {
    return this.guestOwn && !!this.copyOwner;
  }
  /** The colleague's project whose content is shown now – `info` names the next one while it is still being opened. */
  private shownGuest: string | null = null;
  /** The colleague's project the shown content belongs to (its backup joins it again); null = the content is another project's. */
  get shownGuestPid(): string | null {
    // What is shown could not follow the shared project and has no copy: joined again, it would be replaced.
    if (this.remoteApplyFailed || this.newerCopyFailed) return null;
    // (Shown, but not joined yet or not any more: it will be, #767.)
    return this.guestJoined ? this.shownGuest : this.rejoinPid;
  }
  /** The own shared project shown has no file, and is joined (#831): it is opened again from the Projects page. */
  private get ownUnfiled(): boolean {
    const i = this.info;
    return !!i?.pid && !i.local && i.role === 'owner' && this.loaded && this.belongs() && this.host.project().share?.pid === i.pid && !isFile(this.host.locKey());
  }
  private get guestJoined(): boolean {
    return this.isGuest && !!this.shownGuest && this.info?.pid === this.shownGuest;
  }
  get copyOwner(): string | null {
    if (!this.guestOwner) return null;
    // Saved as an own file since (Uložit jako): the user's own. (Without a file its backup is its place, F6b.)
    const at = this.host.locKey();
    return at && !at.startsWith('backup:') ? null : this.guestOwner;
  }

  /** The project just loaded came from a colleague's project of `uid` (a backup, a kept version, a copy; D-204). */
  setCopyOwner(uid: string | null, own = false) {
    this.guestOwner = uid;
    this.guestOwn = own;
    if (uid) return;
    // An own file now: never joined to the colleague's sharing any more, nor by an attempt that runs (#767).
    const was = this.rejoin;
    this.shownPid = this.rejoin = this.apart = null;
    if (!was) return;
    if (this.pendingShared === was) this.pendingShared = null;
    this.ownWaitOver();
    if (this.openingNow?.pid !== was) return;
    this.requests++;
    void this.endSession();
  }

  /**
   * What is shown now goes into the account's shared copy on this device (as leave() does): true = stored there.
   * False: not joined, not sent from here (opening, the safe read-only mode, a newer app's), or not stored.
   */
  private storeShown(): Promise<boolean> {
    const s = this.session;
    if (!s || !(this.shownGuestPid || this.ownUnfiled) || !this.canSend) return Promise.resolve(false);
    this.pushScript(s);
    this.pushProject(s, 'all');
    return s.persistNow().catch(() => false);
  }

  /** The signed-in account when `pid` is a colleague's project for it (its copies are its own, D-204), else null. */
  async guestAccountOf(pid: string | null): Promise<string | null> {
    const uid = this.user?.uid;
    if (!uid || !pid || !SHARED_PID.test(pid)) return null;
    const c = await this.cachedShare(uid, pid).catch(() => undefined);
    return c && c.role !== 'owner' ? uid : null;
  }

  /**
   * The colleague's project shown is closed (its account signed out, D-204). In one step, so the next account
   * never sees it: its content is taken, the session ends (what was typed goes into the account's shared copy
   * and outbox), another project is shown. Resolves once everything is stored, with what tells the user where it is.
   */
  private async closeShared(): Promise<(() => void) | null> {
    const owner = this.copyOwner;
    if (!owner) return null;
    this.host.finishEditing?.();
    // Only what is sent into the shared copy counts as joined: anything else is kept as a copy of its own –
    // joining the project again would replace it.
    const joined = this.canSend ? this.shownGuestPid : null;
    const own = this.ownCopy;
    const stored = this.storeShown();
    const kept = this.host.keepForAccount?.(owner, joined, stored) ?? Promise.resolve(true);
    const left = this.endSession();
    this.guestOwner = this.shownGuest = this.shownPid = this.rejoin = this.apart = null;
    if (this.dlg.open) this.dlg.close(); // the project's people
    this.host.closeShared?.();
    await left;
    const where = (await kept.catch(() => false as const)) || (own && (await stored));
    if (where === 'file') return null; // the user agreed to it: nothing to tell
    if (where) return () => this.host.sharedClosed?.(!!joined, own);
    return () => void notify('Kopii sdíleného projektu se po odhlášení nepodařilo uložit – úložiště zařízení je plné nebo nedostupné.' + (this.host.lostWith?.() ?? ''));
  }

  /** The alternate shown instead of `id`, put away by a colleague's switch at once (#619); null = none. */
  altTwin(id: string): string | null {
    return this.session?.engine.altTwin(id) ?? null;
  }
  /** Why the open project's canvas may not be edited now; null = it may (D-090 (4)). */
  canvasLock(): CanvasLockWhy | null {
    const c = this.canvasLoad;
    if (!c || c.loads !== this.loads || this.canvasShownAt === this.loads) return null;
    if (!this.canvasUnknown.get(c.pid)?.size) return null;
    if (!this.user) return 'signin';
    return c.owner === this.user.uid ? 'connect' : 'account';
  }

  private canvasLockChanged() {
    const now = this.canvasLock();
    if (now === this.lockSeen) return;
    this.lockSeen = now;
    this.host.canvasLockChanged?.();
  }

  /** Sharing of `pid` ended: its canvas is the file's alone – nothing to protect any more. */
  private canvasUnshared(pid: string) {
    this.canvasUnknown.delete(pid);
    if (this.canvasLoad?.pid === pid) this.canvasLoad = null;
    this.canvasLockChanged();
  }

  /** Cached share info + role of the account (an earlier version's row only for its owner, #63). */
  private async cachedShare(uid: string, pid: string) {
    const row = (await getDoc(shareKey(uid, pid))) ?? (ownsLegacy(uid) ? await getDoc(legacyShareKey(pid)) : undefined);
    return row?.info as { info: CloudProjectInfo; role: Role } | undefined;
  }

  // ------------------------------------------------------------------ kept versions (#60, Hub)

  /** Versions of colleagues' projects kept when their sharing ended – the signed-in account's only. */
  async listRescued(): Promise<{ pid: string; title: string; at: number }[]> {
    const uid = this.user?.uid;
    if (!uid) return [];
    try {
      const prefix = goneKey(uid, '');
      const rows = await db.docs.where('key').startsWith(prefix).toArray();
      return rows
        .filter((r) => r.state)
        .map((r) => {
          const info = r.info as { title?: string } | undefined;
          return { pid: r.key.slice(prefix.length), title: info?.title || 'Sdílený projekt', at: r.updatedAt };
        })
        .sort((a, b) => b.at - a.at);
    } catch {
      return [];
    }
  }

  /** A kept version as a project (shown as an unsaved one by the caller); null = gone or unreadable. */
  async rescuedProject(pid: string): Promise<{ project: Project; title: string; own?: boolean } | null> {
    const uid = this.user?.uid;
    if (!uid) return null;
    const row = await getDoc(goneKey(uid, pid));
    if (!row?.state) return null;
    const eng = new SyncEngine();
    try {
      Y.applyUpdate(eng.doc, row.state);
      if (eng.isEmpty()) return null;
      const project = eng.read(newProject());
      const title = (row.info as { title?: string } | undefined)?.title || 'Sdílený projekt';
      if (!project.meta.title.trim()) project.meta.title = title;
      return { project, title, own: !!(row.info as { own?: boolean } | undefined)?.own };
    } catch {
      return null;
    } finally {
      eng.doc.destroy();
    }
  }

  /** Removes a kept version – only the one shown (`at`): false = it changed meanwhile (kept again). */
  async discardRescued(pid: string, at: number): Promise<boolean> {
    const uid = this.user?.uid;
    if (!uid) return false;
    const key = goneKey(uid, pid);
    let done = false;
    try {
      await db.transaction('rw', db.docs, async () => {
        const row = await db.docs.get(key);
        if (row && row.updatedAt === at) {
          await db.docs.delete(key);
          done = true;
        }
      });
    } catch {
      return false;
    }
    return done;
  }

  /** Reopens the live copy of the open project (owner) or a colleague's project after a restart. */
  /** `byItself`: nobody asked for it now – a failure already said is not said again. */
  async reconnect(byItself = false) {
    // A session that belongs to an earlier project (switched meanwhile) doesn't block it.
    if (!this.user || (this.session && this.belongs())) return;
    const share = this.host.project().share;
    if (share && share.owner === this.user.uid) {
      if (this.host.mayOpenOwn?.() === false) return;
      await this.openCloud(share.pid, true, byItself);
    }
    // (Being shared by the user as their own: nothing gets in the way of that.)
    else if (this.sharingStarts === this.loads) return;
    else if (this.pendingShared ?? this.rejoinPid) await this.openCloud((this.pendingShared ?? this.rejoinPid)!, false, byItself);
    else if (this.apart && this.shows(this.apart)) this.staysApart();
  }

  // ------------------------------------------------------------------ Hub / app API

  subscribe(fn: () => void) {
    this.listeners.push(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  /** The device has a network (a server that doesn't answer is found out, and said, by asking it – #597). */
  get online(): boolean {
    return connectivity.browser;
  }

  get configured(): boolean {
    return !!cloudConfig;
  }

  get hasDrive(): boolean {
    return !!this.user && hasDriveAccess();
  }

  get active(): boolean {
    return !!this.session;
  }

  /** A colleague's shared project whose shared content is shown now: its id (the guest's card status, #566). */
  get guestPidShown(): string | null {
    return this.isGuest && this.loaded ? (this.info?.pid ?? null) : null;
  }

  /** Viewing / editing someone else's shared project (it is saved in their copy, not ours). */
  get isGuest(): boolean {
    return !!this.info && !this.info.local && this.info.role !== 'owner';
  }

  /** „Přihlásit se“: Google, or e-mail and password (D-183). */
  signInInteractive(): Promise<void> {
    if (!cloudConfig) {
      this.explainNoCloud();
      return Promise.resolve();
    }
    signInDialog(this.accountHost(), accountCalls);
    return Promise.resolve();
  }

  /** „Povolit / Připojit Google Disk“: a password account links Google (same account), any other signs in again. */
  connectDrive(): Promise<void> {
    return this.user?.password ? this.doConnectGoogle() : this.doSignIn(this.user?.uid);
  }

  /** The account dialogs draw into the cloud dialog; a sign-in there is taken like a Google one. */
  private accountHost(): AccountHost {
    return {
      open: (build) => this.open(build),
      close: () => this.dlg.close(),
      say: (text) => void notify(text),
      account: () => this.user && { uid: this.user.uid, email: this.user.email },
      watch: (f) => {
        this.dlgWatch = f;
        void this.watch(false, true); // nobody was signed in at the start: Firebase isn't asked yet
      },
      google: async (known) => {
        // As after an e-mail sign-in: the lane's shared project connects under the new account.
        const was = this.user?.uid;
        await this.doSignIn(undefined, known);
        if (this.user && this.user.uid !== was) this.accountBack();
      },
      signedIn: async (u) => {
        const was = this.user?.uid;
        this.setUser(u);
        this.renderAccount();
        this.host.stateChanged();
        await this.watch();
        if (was !== u.uid) this.accountBack();
      },
    };
  }

  /** The same for a dialog of one account: another one never sees it (D-225). */
  private hostOf(uid: string): AccountHost {
    return {
      ...this.accountHost(),
      open: (build) => {
        if (this.user?.uid !== uid) return;
        this.open(build);
        this.dlgOf = uid;
      },
    };
  }

  private async doConnectGoogle() {
    const uid = this.user?.uid ?? null;
    try {
      this.setUser(await connectGoogle());
      this.renderAccount();
      this.host.stateChanged();
    } catch (e) {
      if ((this.user?.uid ?? null) === uid) void notify(`Google Disk se nepodařilo připojit.\n${errMsg(e)}`); // never told to another account (D-215)
    }
  }

  /** Items of the account menu (also in the command palette, D-151). */
  accountMenuItems(): MenuItem[] {
    const u = this.user;
    if (!cloudConfig) return [];
    if (!u) return [{ label: 'Přihlásit se…', action: () => void this.signInInteractive() }];
    const items: MenuItem[] = [];
    /** Still this account's? (A menu opened before another one signed in.) */
    const mine = () => {
      if (this.user?.uid === u.uid) return true;
      void notify('Účet se mezitím změnil. Otevřete nabídku účtu znovu.');
      return false;
    };
    if (!hasDriveAccess()) items.push({ label: u.password && !u.google ? 'Připojit Google Disk…' : '⚠ Povolit přístup ke Google Disku', action: () => void (mine() && this.connectDrive()) });
    if (u.password) items.push({ label: 'Změnit heslo…', action: () => void (mine() && changePasswordDialog(this.hostOf(u.uid), accountCalls, u)) });
    return items;
  }

  /** „Odhlásit“ for the command palette (the account menu adds it with the e-mail). */
  signOutItems(): MenuItem[] {
    const uid = this.user?.uid;
    return uid ? [{ label: 'Odhlásit se', action: () => void this.doSignOut(uid) }] : [];
  }

  /**
   * Opening a project through its link for the first time (D-191): the title (as text) and the owner's
   * verified e-mail, „Otevřít“ / „Zrušit“. Nothing in a link decides anything before this.
   */
  private confirmLink(q: LinkQuestion): Promise<boolean> {
    // Who first, then the title – one line, isolated: a crafted title can't push the e-mail out of view or
    // pretend to be another sender (D-120).
    return ask(
      `Projekt od ${iso(q.ownerEmail)}:\n„${iso(cleanShortText(q.title, 120) || 'Bez názvu')}“\n\nOtevřít ho? Poslali vám ho odkazem – otevřete ho, jen když odesílatele znáte. Po otevření se objeví mezi sdílenými projekty.`,
      { ok: 'Otevřít', cancel: 'Zrušit' },
    ).catch(() => false);
  }

  /**
   * Invitations waiting for the account (D-191). Without `ear` only the server's answer (none offline, otherwise
   * an error); with it never fails: what the device remembers comes with the reason (#597).
   */
  async listInvites(ear?: ListEar<Invitation>): Promise<Invitation[]> {
    if (!this.user || !connectivity.browser) {
      ear?.told([], this.user ? 'offline' : null);
      return [];
    }
    return listInvites(this.user, ear).catch((e: unknown) => {
      if (!ear) throw e;
      ear.told([], 'failed'); // Firebase itself could not be loaded
      return [];
    });
  }

  /** „Přijmout“ / „Odmítnout“ an invitation (D-191): needs a connection; the lists are read again after. */
  async answerInvite(pid: string, answer: 'joined' | 'declined'): Promise<void> {
    if (!this.user) throw new Error('Nejdřív se přihlaste.');
    if (!connectivity.browser) throw new Error('Jste offline – pozvánku přijmete nebo odmítnete po připojení k internetu.');
    const user = this.user;
    const { accountTurn } = this;
    const done = waiting(answer === 'joined' ? 'Přijímám pozvánku – čekám na server…' : 'Odmítám pozvánku – čekám na server…');
    await answerInvite(user, pid, answer, () => accountTurn === this.accountTurn)
      .catch(this.ifSameAccount(accountTurn))
      .catch(notConfirmed(`Server ${answer === 'joined' ? 'přijetí' : 'odmítnutí'} pozvánky včas nepotvrdil. Než to zkusíte znovu, podívejte se, jestli už není ${answer === 'joined' ? 'projekt mezi sdílenými' : 'pryč'}.`))
      .finally(done);
    // Open already through the link: connected again, so the role and the place among the people are the new ones (#588).
    if (answer === 'joined' && this.user?.uid === user.uid && this.isGuest && this.info?.pid === pid) void this.session?.listenAgain();
  }

  /** An error that came after the account changed says nothing about the action (the server may have refused the other account). */
  private ifSameAccount = (turn: number) => (e: unknown): never => {
    throw turn === this.accountTurn ? e : new AccountChangedError();
  };

  /** Changes of a colleague's project not sent yet from this device (asked before leaving it, D-191). */
  async unsentFor(pid: string): Promise<number> {
    const uid = this.user?.uid;
    return uid ? this.queuedFor(pid, uid).catch(() => 0) : 0;
  }

  /** … throws when it can't be found out. */
  private async queuedFor(pid: string, uid: string): Promise<number> {
    const rows = await db.sync_queue.where('key').equals(pid).toArray();
    return rows.filter((i) => i.kind === 'yjs' && itemForAccount(i, uid)).length;
  }

  /**
   * „Opustit projekt“ (D-191): an accepted person leaves a colleague's project. Open now: its session ends
   * first (nothing more is sent into it; the shown content stays as it is).
   */
  async leaveShared(pid: string): Promise<void> {
    if (!this.user) throw new Error('Nejdřív se přihlaste.');
    if (!connectivity.browser) throw new Error('Jste offline – projekt opustíte po připojení k internetu.');
    const user = this.user;
    const uid = user.uid;
    const done = waiting('Opouštím projekt – čekám na server…');
    const wasOpen = (this.isGuest && this.info?.pid === pid) || this.rejoinPid === pid;
    // Not left: what is shown stays, not connected (as after leaving) – never joined again by itself, which would replace
    // what was typed since.
    const { loads, accountTurn } = this;
    const apart = () => (wasOpen && this.user?.uid === uid && this.loads === loads && !this.session ? '\nOtevřený projekt je teď odpojený – úpravy v něm se kolegům neposílají. Co v něm teď napíšete, si uložte přes Soubor → Uložit jako. Kolegův projekt znovu otevřete ze seznamu „Sdíleno se mnou“, pokud v něm ještě je.' : '');
    try {
      if (wasOpen) await this.leave();
      if (accountTurn !== this.accountTurn) throw new AccountChangedError(); // nothing sent under another account
      await leaveProject(user, pid)
        .catch(this.ifSameAccount(accountTurn))
        .catch(notConfirmed('Server opuštění projektu včas nepotvrdil. Zkontrolujte, jestli je projekt ještě mezi sdílenými.'))
        .catch((e: unknown) => {
          throw apart() ? Object.assign(new Error(errMsg(e) + apart()), { name: e instanceof Error ? e.name : 'Error' }) : e;
        });
    } finally {
      done();
    }
    // Not listed offline any more (the device's copy of the content stays, like after sharing ended).
    await deleteDocs(shareKey(uid, pid));
  }

  /**
   * Projects colleagues shared with me – from the server; while it can't be asked, what this device knows (the ones
   * opened here and Firestore's memory). `ear` is told which of the two it is, and again once the server answers (#597).
   * Of the own ones, which the same answer has, those without a file (#831): nothing else leads to them.
   */
  async listShared(ear?: ListEar<CloudProjectInfo>): Promise<CloudProjectInfo[]> {
    if (!this.user) return [];
    const uid = this.user.uid;
    const [kept, own] = await Promise.all([this.keptShared(uid), this.keptOwn(uid)]);
    let out = [...kept, ...own.only];
    const told = (list: CloudProjectInfo[], why: ListWhy | null) => {
      const theirs = list.filter((p) => p.owner !== uid);
      if (!why) void this.noteServer(uid, list).catch(() => undefined);
      const mine = list.filter((p) => p.owner === uid && (!p.filed || own.gone.has(p.id) || own.waits.has(p.id)) && !own.here.has(p.id)).map((p) => (own.waits.has(p.id) ? { ...p, waits: true } : p));
      // Not among the server's: its sharing ended elsewhere, and maybe only this device has it.
      const only = own.only.filter((k) => !list.some((p) => p.id === k.id)).map((k) => (why ? k : { ...k, ended: true }));
      out = [...theirs, ...(why ? kept.filter((k) => !theirs.some((p) => p.id === k.id)) : []), ...mine, ...only];
      ear?.told(out, why);
    };
    const once = new AbortController();
    try {
      if (!connectivity.browser) told([], 'offline');
      else await listCloudProjects(this.user, { signal: ear?.signal ?? once.signal, told });
    } catch {
      told([], 'failed'); // Firebase itself could not be loaded
    }
    if (!ear) once.abort();
    return out;
  }

  /** The account's own shared projects this device knows: those it wrote into a file, and those it has a copy of and no file is known of (#831). */
  private async keptOwn(uid: string): Promise<{ here: Set<string>; gone: Set<string>; waits: Set<string>; only: CloudProjectInfo[] }> {
    const here = new Set<string>();
    const waits = new Set<string>();
    const gone = new Set<string>();
    const only: CloudProjectInfo[] = [];
    try {
      const rows = await db.docs.where('key').startsWith(shareKey(uid, '')).toArray();
      for (const r of rows) {
        const { info, role } = (r.info ?? {}) as { info?: CloudProjectInfo; role?: Role };
        if (!info || role !== 'owner' || info.owner !== uid) continue;
        if (info.untold && !info.filed) gone.add(info.id);
        // (Also before the server was told; `false` = the file is gone since.)
        if ((info.untold && info.filed) || (info.filed !== false && isFile((await getDoc(`synced:${info.id}`))?.version))) here.add(info.id);
        else {
          // Its file is elsewhere, but not what waits here to be sent: nothing else would lead to it.
          const unsent = (await this.queuedFor(info.id, uid)) > 0 || (await readTails(uid, info.id)).length > 0;
          if (unsent) waits.add(info.id);
          if (unsent || (!info.filed && (await db.docs.where('key').equals(copyKey(uid, info.id)).count()))) only.push(unsent ? { ...info, waits: true } : info);
        }
      }
    } catch {
      /* the server's list alone */
    }
    return { here, gone, waits, only };
  }

  /** What the server says of the own projects' files stays known without it – and what it wasn't told goes again (#831). */
  private async noteServer(uid: string, list: CloudProjectInfo[]): Promise<void> {
    this.filedThere = { uid, list: list.filter((p) => p.owner === uid && p.filed !== false) };
    for (const p of list) {
      if (p.owner !== uid) continue;
      const known = (await this.cachedShare(uid, p.id))?.info;
      if (p.filed === undefined && !known?.untold) continue;
      if (known?.untold && !!known.filed !== p.filed) {
        await this.sayFiled(uid, p.id, !!known.filed);
        continue;
      }
      // Another device put an older file into the trash: the project still has the one here (null = can't tell now).
      const here = known && !known.untold && known.filed !== false && p.filed === false ? await this.fileHere(p.id) : false;
      if (here === null) continue;
      if (here) await this.sayFiled(uid, p.id, true);
      else if (known && p.filed !== undefined && (known.filed !== p.filed || known.untold)) await this.keepFiled(uid, p.id, p.filed);
    }
  }

  /** The own projects of the last list that may have a file somewhere (#831). */
  private filedThere: { uid: string; list: CloudProjectInfo[] } | null = null;

  private async fileHere(pid: string): Promise<boolean | null> {
    const loc = (await getDoc(`synced:${pid}`))?.version;
    if (!loc?.startsWith('local:')) return false;
    return (await this.host.localFile?.(loc).catch(() => null)) ?? null;
  }

  /** Known here at once; the server told now, or with the next list when that fails. */
  private async sayFiled(uid: string, pid: string, filed: boolean): Promise<void> {
    await this.keepFiled(uid, pid, filed, true);
    if (this.info?.pid === pid && !isFile(this.host.locKey())) {
      this.info.hasFile = filed;
      if (!filed) this.info.filed = false; // (told again once it is saved)
    }
    if (this.user?.uid !== uid || !connectivity.up('firebase')) return;
    await markFiled(uid, pid, filed);
    await this.keepFiled(uid, pid, filed);
  }

  /** What is shown was saved as an own file (#831: its card goes at once, not with the next change). */
  inFile() {
    this.setCopyOwner(null);
    const cf = this.host.currentFile();
    if (cf) this.noteFile(cf.loc, cf.content);
    this.noteFiled();
  }

  /** The open own shared project is in a file: the owner's other devices don't offer it as one without (#831). Told once. */
  private noteFiled() {
    const { info, user } = this;
    if (!info?.pid || info.local || info.role !== 'owner' || info.filed || !user || !this.loaded || !this.belongs()) return;
    if (this.host.project().share?.pid !== info.pid || !isFile(this.host.locKey())) return;
    info.filed = connectivity.up('firebase'); // (otherwise once connected)
    void this.sayFiled(user.uid, info.pid, true).catch(() => (info.filed = false));
  }

  private keepFiled(uid: string, pid: string, filed: boolean, untold = false): Promise<unknown> {
    const key = shareKey(uid, pid);
    return getDoc(key).then((row) => row && updateDoc(key, (old) => {
      const was = (old ?? row).info as { info: CloudProjectInfo; role: Role };
      return { ...(old ?? row), info: { ...was, info: { ...was.info, filed, untold } } };
    }));
  }

  /**
   * The file at `loc` is gone (the trash, deleted): the own project shared from it has none now (#831). `sharing`: the
   * sharing its content carries – read only when this device doesn't know the file. True = it was one.
   */
  async fileGone(loc: string, sharing?: () => Promise<Project['share']>): Promise<boolean> {
    const uid = this.user?.uid;
    if (!uid) return false;
    // Only an older or a copied file: the project shown is saved elsewhere since.
    const shown = isFile(this.host.locKey()) && this.host.locKey() !== loc ? this.host.project().share?.pid : null;
    const rows = await db.docs.where('key').startsWith(shareKey(uid, '')).toArray().catch(() => []);
    for (const r of rows) {
      const { info, role } = (r.info ?? {}) as { info?: CloudProjectInfo; role?: Role };
      if (info && role === 'owner' && info.id !== shown && (await getDoc(`synced:${info.id}`))?.version === loc) return this.sayFiled(uid, info.id, false).then(() => true);
    }
    const there = this.filedThere?.uid === uid ? this.filedThere.list : null;
    if (there && !there.length) return false; // no content is read for nothing
    const share = await sharing?.();
    if (share?.owner !== uid || !SHARED_PID.test(share.pid)) return false;
    if (share.pid === shown || isFile((await getDoc(`synced:${share.pid}`))?.version)) return false;
    // Never opened here: known from now on, so that the server is told also when it doesn't answer now.
    const info = there?.find((p) => p.id === share.pid);
    if (info && !(await this.cachedShare(uid, share.pid))) await putDoc({ key: shareKey(uid, share.pid), info: { info, role: 'owner' } });
    await this.sayFiled(uid, share.pid, false);
    return true;
  }

  /** Colleagues' projects opened on this device. */
  private async keptShared(uid: string): Promise<CloudProjectInfo[]> {
    try {
      // Only this account's rows (and an earlier version's, if they are its own) – never another's (#63).
      const legacy = ownsLegacy(uid);
      const rows = (await db.docs.where('key').startsWith('share:').toArray()).filter((r) =>
        r.key.startsWith(`share:${uid}:`) || (legacy && !r.key.slice(6).includes(':')),
      );
      const seen = new Set<string>();
      return rows
        .map((r) => (r.info as { info: CloudProjectInfo } | undefined)?.info)
        .filter((p) => !!p && !seen.has(p.id) && !!seen.add(p.id))
        .filter((p): p is CloudProjectInfo => !!p && p.owner !== uid);
    } catch {
      return [];
    }
  }

  /** Every local script edit (synchronous, keeps the shared text in step with the DOM). */
  localEdit() {
    if (!this.canSend) return;
    if (this.session) this.pushScript(this.session);
  }

  /** The script as it is in the editor goes into the shared document – read once (#715: this runs with every key). */
  private pushScript(s: CollabSession) {
    s.pushBlocks(this.host.editor.getBlocks(), this.host.editor.marksById?.(), () => (this.host.alts ? this.host.alts() : this.host.project().alts));
  }

  /** Anything in the project changed. */
  changed() {
    if (!this.session || !this.canSend) return;
    clearTimeout(this.dataTimer);
    this.dataTimer = window.setTimeout(() => this.sendData(), 150);
  }

  /** What `changed` waits with is sent right after this edit (#790: it belongs together with the text already sent). */
  sendSoon() {
    if (!this.dataTimer) return;
    clearTimeout(this.dataTimer);
    this.dataTimer = window.setTimeout(() => this.sendData(), 0);
  }

  /** What `changed` waits with goes into the shared document – and the device's queue – now (the tab is hidden or closed, #720). */
  sendNow() {
    this.sendData('all');
    this.session?.storeNow();
  }

  /** How far into the shared document the open project goes, everything written in it included (#742); null = not known. */
  private heldState(): string | null {
    const s = this.session;
    if (!s || !this.loaded) return this.heldWaiting();
    if (!this.canSend || this.info?.local || this.remoteReadError !== null || !this.belongs()) return null;
    // (All that is shown: also what a merge with the file brought in, which nothing has sent yet.)
    clearTimeout(this.dataTimer);
    this.dataTimer = 0;
    this.pushScript(s);
    this.pushProject(s, true);
    return s.held();
  }

  /** … while the own project waits for the server: as far as it was loaded, and what was typed since. */
  private heldWaiting(): string | null {
    const [p, l] = [this.host.project(), this.loadedPrint];
    if (!l?.held || p.share?.pid !== l.pid || p.share.owner !== this.user?.uid) return null;
    return workPrint(p) === l.print ? l.held : asTypedOn(l.held);
  }

  private sendData(places: boolean | 'all' = false) {
    if (!this.dataTimer && !(places && this.placesTimer)) return;
    clearTimeout(this.dataTimer);
    this.dataTimer = 0;
    if (!this.canSend) return;
    if (!this.session) return;
    this.pushScript(this.session);
    this.pushProject(this.session, places);
  }

  /** Everything but the script goes into the shared document; the places of marks moved by typing only with `places` ('all' = the last time). */
  private pushProject(s: CollabSession, places: boolean | 'all' = false) {
    const m = this.host.places;
    const all = !places || !m || m.release(places === 'all');
    s.pushData(this.host.project(), undefined, m && ((k) => m.hold(k)));
    if (!places) return;
    m?.sent();
    clearTimeout(this.placesTimer);
    this.placesTimer = this.placesFrom = 0;
    if (!all) this.placesMoved();
  }

  private placesTimer = 0;
  private placesFrom = 0;
  /**
   * The text of marks was edited before them (#805): their new places are written once the writing pauses, not with every
   * letter – until then each device has them from the text itself.
   */
  placesMoved() {
    if (!this.session || !this.canSend) return;
    const now = Date.now();
    this.placesFrom ||= now;
    clearTimeout(this.placesTimer);
    this.placesTimer = window.setTimeout(() => {
      this.placesTimer = this.placesFrom = 0;
      const s = this.session;
      if (!s || !this.canSend || !this.belongs()) return;
      this.pushScript(s);
      this.pushProject(s, true);
    }, Math.max(0, Math.min(PLACES_QUIET_MS, this.placesFrom + PLACES_MAX_MS - now)));
  }

  /** Whose changes are shown now (#817). */
  senders: ReadonlySet<string> = new Set();
  private lateTimer = 0;
  /**
   * The app of the one who wrote may have ended before it wrote the places of the marks (#817): as long as some are waited
   * for, it is looked from time to time whether they are to be written from here (`MarkFollower.takeOver`).
   */
  private watchPlaces() {
    if (this.lateTimer || !this.canSend || !this.host.places?.waits?.()) return;
    this.lateTimer = window.setTimeout(() => {
      this.lateTimer = 0;
      const s = this.session;
      if (!s || !this.canSend || !this.belongs()) return;
      const ready = s.hearing && this.remoteReadError === null;
      if (ready && this.host.places?.takeOver?.(s.peers.map((p) => p.id), clientId, document.hidden) && !this.placesTimer) {
        this.pushScript(s);
        this.pushProject(s, true);
      }
      this.watchPlaces();
    }, PLACES_LOOK_MS);
  }

  /** The shared document's version of a mark (engine.ts `placeRecord`); null = no session. */
  placeRecord(k: string, block: string) {
    return this.session?.engine.placeRecord(k, block) ?? null;
  }

  /** Some of what the user changed in the colleague's project shown is not in the device's queue: said in the window's backup, which then keeps a copy of it when opened (#720, #767). `typed`: the last keys wait in the editor. */
  guestUnsent(typed: boolean): boolean {
    const pid = this.guestJoined ? null : this.rejoinPid;
    return pid ? typed || this.changedApart(pid) : this.isGuest && !this.guestStored;
  }

  /** Another project may be opened over the colleague's shown without asking: joined, or unchanged since it was (#767). `typed` as above. */
  guestKept(typed: boolean): boolean {
    return !!this.guestPidShown || (!!this.rejoinPid && !typed && !this.changedApart(this.rejoinPid));
  }

  /** The own shared project shown has no file: all that is written in it is on the device, and it has its card on the Projects page (#831). */
  async ownKept(typed: boolean): Promise<boolean> {
    if (!this.ownUnfiled || !this.canSend || this.info?.hasFile) return false;
    const s = this.session!;
    if (typed) this.host.refresh?.();
    this.sendData('all');
    return (await s.onDevice().catch(() => false)) && this.session === s;
  }

  /** What is shown stopped following the shared project: only opening it again helps. */
  get applyFailed(): boolean {
    return this.remoteApplyFailed;
  }

  /**
   * The window closes (#787): waits until what the user changed in the colleague's project shown is on the device.
   * 'stored' = it is, or nothing was changed; 'unstored' = it could not be (or a newer app writes the project now and
   * what was not sent has no copy);
   * 'apart' = written while it was not joined, or it won't be joined any more: only the window's backup has it; null = no
   * colleague's project is shown (or it was saved as an own file). `typed`: the last keys wait in the editor.
   */
  async guestAtClose(typed: boolean): Promise<SharedAtClose | null> {
    await this.stopping; // (just left: its last edits are being stored)
    // The own one without a file (#831): offered on the Projects page again, with all that is in the device's queue.
    if (await this.ownKept(typed)) return 'stored';
    if (this.guestJoined && this.loaded) {
      const s = this.session!;
      if (typed) this.host.refresh?.();
      this.checkWriteLevel(s);
      await this.newerKeeping; // (what was not sent is being saved as a copy)
      if (this.newerKeepOwn) return 'unstored';
      this.sendData('all');
      const ok = await s.onDevice();
      return this.session === s ? (ok ? 'stored' : 'unstored') : this.guestAtClose(typed); // (ended meanwhile)
    }
    const pid = this.rejoinPid;
    if (!pid && !this.copyOwner) return null;
    if (typed) this.host.refresh?.();
    if (!pid) return 'apart';
    return this.changedApart(pid) ? 'apart' : 'stored';
  }

  /** Something written in the colleague's project shown isn't on the device yet. `backedUp`: the window's backup holds what is shown, or nothing in it is unsaved. */
  guestWaits(typed: boolean, backedUp: () => boolean): boolean {
    if (!this.guestJoined || !this.loaded) {
      const pid = this.rejoinPid;
      return (!!pid || !!this.copyOwner) && (typed || (!backedUp() && (!pid || this.changedApart(pid))));
    }
    return this.canSend && (typed || !!this.dataTimer || !!this.placesTimer || !!this.session?.storingEdits);
  }

  /** What the user changed in the colleague's project shown is all in the device's queue (#720). */
  get guestStored(): boolean {
    return (this.isGuest || (this.ownUnfiled && !this.info?.hasFile)) && this.canSend && !this.dataTimer && !this.placesTimer && !!this.session?.stored;
  }

  /**
   * Shows collaborators' changes in the open document. When that fails, the session switches to the
   * safe read-only mode (see `remoteApplyFailed`) and the error is thrown on – never ignored.
   */
  private applyRemote(p: Project, live = false) {
    this.loadedPrint = null; // more than what was loaded is shown from now on (D-203)
    // Owner of this live copy, and the shown content really changes -> the file must follow it.
    const before = this.host.project();
    // (Never what a newer app wrote, #140: this app would save it incompletely.)
    // A higher write level of the document alone too (#140): the file keeps it, an older app opens it read-only.
    const raised = withWriteLevel(before.rev, writeLevelOf(p)) !== before.rev;
    const save = this.info?.role === 'owner' && !this.info.local && !!this.info.pid && before.share?.pid === this.info.pid && !this.docTooNew && (raised || !sameShared(before, p));
    try {
      this.host.applyRemote(p, live);
    } catch (e) {
      this.unsavedRemote = false;
      this.remoteApplyFailed = true;
      this.remoteApplyDetail = errMsg(e);
      clearTimeout(this.dataTimer);
      this.dataTimer = 0;
      this.host.setReadOnly(true);
      this.setStatus('error', REMOTE_APPLY_FAILED, this.remoteApplyDetail);
      throw e;
    }
    const away = [...(this.session?.engine.takePutAway() ?? [])];
    if (away.length) {
      const name = (id: string) => {
        const text = (p.blocks.find((b) => b.id === id)?.text || p.alts?.find((a) => a.b === id)?.text || '').trim();
        return text.length > 40 ? `${clipText(text, 40).trimEnd()}…` : text;
      };
      const say = (['switch', 'text', 'gone'] as const).map((kind) => [kind, away.filter(([, x]) => x === kind).map(([id]) => name(id))] as const);
      this.host.putAway?.(say.filter(([, names]) => names.length).map(([kind, names]) => putAwayMsg(kind, names)).join(' '));
    }
    if (this.loaded) this.sayNotCarried();
    if (!save) return;
    // Saved only once the opening succeeded (the own version may still have to be kept as a conflict copy).
    if (this.loaded) this.host.fileChanged();
    else this.unsavedRemote = true;
  }

  /** Plot lines / dual marks set here whose line is gone (#624), found by any read or write of the session: said once. */
  private sayNotCarried(s = this.session) {
    const missed = s?.notCarried() ?? [];
    if (missed.length) this.host.notCarried?.(missed);
  }

  caret() {
    this.session?.setCursor(this.host.editor.selectionInfo());
  }

  /** The workspace on screen: kept for a session that starts later (it would say "Editor" until the next switch). */
  setView(v: string) {
    this.view = v;
    this.session?.setView(v);
  }

  layout() {
    this.cursors.render();
  }

  // ------------------------------------------------------------------ sessions

  private me(user: CloudUser | null = this.user) {
    const uid = user?.uid ?? clientId;
    return {
      uid,
      name: user?.name || getAuthor() || 'Host',
      photo: user?.photo ?? null,
      color: colorFor(uid + clientId),
    };
  }

  /** The session connected with what closed windows wrote last (#809): told once the open project shows it. */
  private leftOver: CollabSession | null = null;
  /** What the others wrote could not be read or shown: the project here is older than the shared one. */
  get unread(): boolean {
    return this.remoteReadError !== null || this.remoteApplyFailed;
  }
  private tellLeft() {
    if (!this.leftOver || this.leftOver !== this.session || !this.canSend || this.remoteReadError !== null) return;
    this.leftOver = null;
    this.host.leftOver?.();
  }

  /** Session events; `mine` = the session they come from – events of any other (stopped) session are ignored. */
  private events(mine: () => CollabSession | null = () => this.session) {
    const current = () => {
      const s = this.session;
      return s && s === mine() ? s : null;
    };
    return {
      waits: () => void (current() && this.countUnsent()),
      remote: () => {
        const s = current();
        // Safe read-only mode: nothing is read, applied or sent until the session is opened again.
        // A session that doesn't belong to the open project (switched while opening) shows nothing.
        if (!s || this.remoteApplyFailed || !this.belongs() || this.askingShown || this.keeping) return;
        // A newer app writes the project now: read-only before anything of ours is sent (#140); edits not
        // sent stay shown until they are kept in a copy.
        this.checkWriteLevel(s);
        if (this.newerKeepOwn) return;
        // Outgoing: local changes not yet pushed go first, so nothing of ours is overwritten – but
        // only once the open document shows this session (before that it isn't the shared state).
        if (this.canSend) {
          this.pushScript(s);
          this.pushProject(s);
        }
        // Incoming: read and shown also while the session is still being opened.
        const r = readRemoteChanges(s, this.host.project());
        if (!r.ok) {
          // Nothing is applied: the open document stays at the last valid state, the session keeps
          // running and the next remote change triggers another read.
          this.remoteReadError = r.error.message;
          this.setStatus('error', REMOTE_READ_FAILED, r.error.message);
          return;
        }
        this.senders = s.takeSenders();
        // Live (#248): what was shown was just sent, so the script's history stays – unless nothing could be
        // sent yet (the session is still being opened: another history of the document).
        this.applyRemote(r.project, this.canSend);
        this.watchPlaces();
        // Images the shared document lacked were taken from this project: written back (D-084).
        if (s.needsPush()) this.changed();
        this.cursors.render();
        // Only now – after the changes were really shown – the read error is gone.
        if (this.remoteReadError !== null) {
          this.remoteReadError = null;
          this.setStatus('online');
        }
        this.tellLeft();
      },
      leftOver: () => {
        this.leftOver = current();
        this.tellLeft();
      },
      peers: (p: Peer[]) => {
        if (!current()) return;
        renderAvatars(this.presenceEl, p);
        this.cursors.set(p);
      },
      status: (st: 'online' | 'offline' | 'error', m?: string) => {
        if (!current()) return;
        // The safe read-only mode stays visible whatever the connection does.
        if (this.remoteApplyFailed) this.setStatus('error', REMOTE_APPLY_FAILED, this.remoteApplyDetail);
        else if (this.docTooNew) this.setStatus('error', NEWER_SHARED);
        // A failed read of collaborators' changes stays visible until they are read successfully again
        // (also after the connection dropped and came back).
        else if (this.remoteReadError !== null && st === 'online') this.setStatus('error', REMOTE_READ_FAILED, this.remoteReadError);
        else this.setStatus(st, m);
        if (st === 'online') this.noteFiled();
      },
      // No access any more while open (#559: removed, the link switched off) – read-only at once and said why;
      // null = connected again with the same role (another role reopens the project, roleChanged).
      access: (message: string | null) => {
        const s = current();
        if (!s) return;
        this.host.setReadOnly(s.role === 'viewer' || !!s.noAccess || this.holdReadOnly || this.remoteApplyFailed || this.docTooNew);
        if (message) {
          this.errorSaid.reset(message); // the dialog below says it (#598)
          this.setStatus('error', message);
          const title = this.info?.title ? ` „${iso(cleanShortText(this.info.title, 120))}“` : '';
          const kept = s.role === 'viewer' ? '' : '\nCo jste napsali a nestihlo se odeslat, zůstává v tomto zařízení a odešle se, jestli vám přístup k úpravám vrátí. Svou verzi si můžete uložit přes Soubor → Uložit jako.';
          const text = `Sdílený projekt${title} je teď jen pro čtení.\n${message}${kept}`;
          // Not shown now (the Projects page over it): said when the user goes back to it, if still so (#566).
          if (this.host.hubShown?.()) this.accessNotice = { s, text };
          else void notify(text);
        } else {
          // The loss never said (the Projects page was shown): its return is not said either.
          const unseen = this.accessNotice?.s === s;
          this.accessNotice = null;
          // Connected again: the safe read-only modes stay said (as in `status`); editing is promised only when it is.
          if (this.remoteApplyFailed) this.setStatus('error', REMOTE_APPLY_FAILED, this.remoteApplyDetail);
          else this.setStatus('online');
          if (!unseen && s.role !== 'viewer' && !this.holdReadOnly && !this.remoteApplyFailed && !this.docTooNew)
            void notify('Přístup ke sdílenému projektu se vrátil – můžete ho znovu upravovat.');
        }
      },
      // Made a Správce or no longer one while open (#560): „Sdílení…“ in the menu follows.
      member: (m: PersonRole | null) => {
        if (current() && this.info && !this.info.local) this.info.member = m;
      },
      title: (t: string, asked: number) => {
        // (Asked before an own name was confirmed: it may be the one before it.)
        if (current() && asked >= (this.titleConfirmed.get(this.info?.pid ?? '') ?? 0)) this.sharedTitle(t);
      },
      roleChanged: (role: Role) => {
        if (!current()) return;
        const pid = this.info?.pid;
        const uid = this.user?.uid;
        if (!pid || !uid || this.info?.local) return;
        void this.reopenWithRole(pid, uid, this.info?.role === 'owner', role);
      },
      gone: () => {
        if (!current()) return; // a stopped session's "deleted" must never end the current one
        const pid = this.info?.pid;
        // (Only being opened from its card: what this device has of it is kept, as a colleague's.)
        const own = this.info?.role === 'owner' && this.host.project().share?.pid === pid;
        const title = this.info?.title ?? '';
        const uid = this.user?.uid; // the session's account (another account would have ended the session)
        // The session's project is the open one (no other project loaded since): it keeps the content.
        const showing = this.belongs() && !this.askingShown && this.loaded;
        const loads = this.loads;
        const req = this.requests;
        void this.endSession().then(() => {
          if (pid && uid) void this.sharedGone(pid, uid, own, title, showing, () => this.loads === loads && this.requests === req && this.user?.uid === uid);
        });
      },
    };
  }

  /** Kept read-only while a session is reopened with another role (nothing typed in between is lost). */
  private holdReadOnly = false;
  /** Reopenings because of a changed role (pid -> times): never a loop. */
  private roleReopens = new Map<string, number[]>();

  /**
   * The owner changed this account's role since the session was opened (#63 follow-up): the cached
   * role follows the server's and the project is reopened with it. Read-only meanwhile – the reopened
   * session replaces the shown content, so nothing may be typed in between (G4 C4).
   */
  private async reopenWithRole(pid: string, uid: string, own: boolean, role: Role) {
    const now = Date.now();
    const times = (this.roleReopens.get(pid) ?? []).filter((t) => now - t < 60_000);
    if (times.length >= 3) {
      // Never editable under a role the server no longer gives (#559): read-only until opened again.
      this.host.setReadOnly(true);
      this.setStatus('error', 'Oprávnění k projektu se nepodařilo ověřit – zkuste ho otevřít znovu.');
      return;
    }
    this.roleReopens.set(pid, [...times, now]);
    try {
      const cached = await this.cachedShare(uid, pid);
      if (cached) await putDoc({ key: shareKey(uid, pid), info: { info: cached.info, role } });
    } catch {
      /* the reopening asks the server anyway when online */
    }
    if (this.user?.uid !== uid) return; // another account now: neither told nor opened
    if (role !== 'viewer') void notify('Vlastník vám u tohoto projektu změnil oprávnění – projekt se znovu otevírá.');
    this.holdReadOnly = true;
    this.host.setReadOnly(true);
    try {
      const s = this.session;
      const { loads } = this;
      const title = this.info?.title ?? '';
      const tails = s?.tailsWaiting().catch(() => null); // (asked before the session ends)
      const opened = this.openCloud(pid, own); // the session left right now puts its last edits into the queue
      if (role === 'viewer') void this.tellViewer(pid, uid, { title, loads }, s, tails);
      await opened;
    } finally {
      this.holdReadOnly = false;
      const s = this.session;
      this.host.setReadOnly(!!s && (s.role === 'viewer' || !!s.noAccess || this.remoteApplyFailed || this.docTooNew));
    }
  }

  /** Only reading from now on; the edits that wait are spoken of only when there are some, or it isn't known (#819). */
  private async tellViewer(pid: string, uid: string, was: { title: string; loads: number }, s: CollabSession | null, tails?: Promise<number | null>) {
    const waits = async (): Promise<boolean | null> => {
      const all = await s?.allQueued();
      const left = await tails; // (of windows closed before)
      if ((await this.queuedFor(pid, uid)) || left) return true;
      return all && left === 0 ? false : null;
    };
    const known = await Promise.race([waits().catch(() => null), new Promise<null>((r) => setTimeout(() => r(null), VIEWER_WAIT_MS))]);
    if (this.user?.uid !== uid) return; // another account meanwhile: not told
    const kept = known === false ? '' : ` ${known ? 'Vaše' : 'Případné'} neodeslané úpravy počkají, až vám úpravy znovu povolí.`;
    const here = this.loads === was.loads || this.info?.pid === pid || this.shows(pid) || !was.title; // (else another one was opened meanwhile)
    void notify(`Vlastník vám u ${here ? 'tohoto projektu' : `projektu „${iso(cleanShortText(was.title, 120))}“`} nechal jen čtení.${kept}`);
  }

  /**
   * Leaves the session before another project is opened (#229): a colleague's project stays the one to
   * join again (`reconnect`) until another project is loaded (`noteLoaded` forgets it) – an opening that
   * fails or is cancelled after leaving never leaves a guest bound to nothing with the sharing kept.
   */
  async leaveForSwitch() {
    const pid = this.rejoinPid ?? (this.isGuest ? (this.info?.pid ?? null) : null); // (the one shown before one only being opened)
    const { accountTurn } = this;
    await this.endSession();
    if (pid && this.apart !== pid && accountTurn === this.accountTurn) this.pendingShared = pid;
  }

  /** Takes back what an opening says it waits for (left meanwhile: nobody waits for it). */
  private openWait: () => void = () => undefined;

  /** The user leaves the sharing: what is shown is not joined again by itself. */
  async leave() {
    this.pendingShared = this.rejoin = null;
    const left = this.endSession();
    this.apart = null;
    await left;
  }

  /** The colleague's session left last is storing its last edits, or has. */
  private stopping: Promise<void> | null = null;

  private async endSession() {
    this.openWait();
    this.openSeq++; // any opening still waiting is stale now (D-033)
    this.accessNotice = null;
    const s = this.session;
    if (!s) {
      if (this.ownWait) this.renderStatus(); // (another window took over the editing: nothing is promised here)
      return;
    }
    clearTimeout(this.dataTimer);
    this.dataTimer = 0;
    // Not loaded yet (opening failed) or the safe read-only mode: the local state is another project
    // or older than the shared one – never send it.
    if (this.canSend) {
      this.pushScript(s);
      this.pushProject(s, 'all');
      this.sayNotCarried(s);
      // Joined again later (the end of the sharing failed, the network): only what is typed until then is new (D-203)
      // – never when a colleague's change arrived that isn't shown here yet.
      if (this.info?.pid && this.info.role === 'owner') {
        try {
          this.host.refresh?.();
          const there = s.peek(this.host.project());
          const print = workPrint(there);
          const rest = placelessPrint(there);
          this.loadedPrint = placelessPrint(this.host.project()) === rest ? { pid: this.info.pid, print, held: null, rest } : null;
        } catch {
          this.loadedPrint = null;
        }
      }
    } else if (this.loaded) this.loadedPrint = null; // it has shown more than was loaded
    const guest = this.loaded && this.guestJoined;
    if (guest) {
      const pid = this.shownGuest!;
      try {
        this.host.refresh?.(); // the last keys typed
        this.leftPrint = { pid, print: workPrint(this.host.project()) };
      } catch {
        this.leftPrint = { pid, print: '' }; // (unknown: kept as a copy)
      }
      if (this.newerCopyFailed || this.newerKeepOwn) this.leftPrint.print = ''; // (its copy failed, or is only being saved)
      // What is shown could not follow the shared project, or was never sent and has no copy.
      if (this.remoteApplyFailed || this.newerCopyFailed) [this.rejoin, this.apart] = [null, pid];
    }
    this.session = null;
    this.sessionLoads = -1;
    this.unsavedRemote = false;
    this.info = null;
    this.closeShare(); // the dialog is about the session that ends
    this.loaded = false;
    this.remoteReadError = null;
    this.remoteApplyFailed = false;
    this.remoteApplyDetail = '';
    this.docTooNew = false;
    this.newerKeepOwn = false;
    this.newerCopyFailed = false;
    this.status = 'online';
    this.statusMsg = '';
    this.statusDetail = '';
    this.errorSaid.reset();
    const left = guest ? this.leftPrint : null;
    const stopping = s.stop().catch(() => undefined);
    if (guest) this.stopping = stopping;
    await stopping;
    if (left && s.lost) left.print = ''; // no room on the device: only what is shown has it
    this.cursors.clear();
    renderAvatars(this.presenceEl, []);
    this.host.setReadOnly(this.holdReadOnly);
    this.host.stateChanged();
    this.renderStatus();
    this.renderAccount();
  }

  /** Local real-time session between windows of this browser (?collab=room[&host]) – for testing. */
  async startLocal(room: string, isHost: boolean) {
    const req = ++this.requests;
    const loads = this.loads;
    await this.leave();
    if (this.requests !== req) return; // a later click is being opened – never take its turn
    const op = ++this.openSeq;
    const live = () => this.openSeq === op && this.requests === req && this.loads === loads;
    if (!live()) return;
    let mine: CollabSession | null = null;
    // The host goes on after a short wait (its own document); a window joining waits longer for the host's (#381).
    const t = new LocalTransport(room, { answerWaitMs: isHost ? LOCAL_HOST_ANSWER_WAIT_MS : LOCAL_ANSWER_WAIT_MS });
    const s = new CollabSession(t, 'editor', this.me(), this.events(() => mine));
    mine = s;
    this.session = s;
    this.sessionLoads = loads;
    this.loaded = false;
    try {
      await s.start(isHost ? this.host.project() : undefined);
    } catch (e) {
      if (!live()) return void (await this.abandon(s));
      throw e;
    }
    if (!live()) return void (await this.abandon(s));
    if (s.isEmpty()) {
      await this.leave();
      void notify(`V místnosti „${room}“ zatím nikdo není. Otevřete ji nejdřív v okně s parametrem &host.`);
      return;
    }
    this.info = { pid: null, title: `Místnost ${room}`, role: 'editor', local: true, ownerName: '' };
    try {
      this.loadSharedOwn(s.read(this.host.project()), this.info.title); // the room's project is the open one now
    } catch (e) {
      // The room's content could not be shown: leave without sending the local project.
      await this.leave();
      throw e;
    }
    if (this.session === s) this.loaded = true;
    this.host.stateChanged();
    this.renderStatus();
  }

  /**
   * Opens a live shared project – offline-first:
   *  - with a local copy (IndexedDB) it opens instantly, edits are queued and the connection is
   *    made in the background (merged on arrival)
   *  - without one it has to load from the server first
   * `own`: the owner opening their own shared project (it keeps its location; changes made in the
   * file outside the session are merged in instead of being overwritten).
   * `agreed`: the user opens it (again) knowingly, also over what could not be joined by itself.
   */
  async openCloud(pid: string, own = false, byItself = false, agreed = false): Promise<boolean> {
    this.openings++;
    const opening = { pid };
    this.openingNow = opening;
    this.tellConnecting();
    try {
      return await this.openLive(pid, own, byItself, agreed);
    } finally {
      this.openings--;
      if (this.openingNow === opening) this.openingNow = null;
      this.ownWaitOn();
      this.tellConnecting();
    }
  }

  private async openLive(pid: string, own: boolean, byItself: boolean, agreed: boolean): Promise<boolean> {
    if (!this.user) {
      if (cloudConfig) void notify('Nejdřív se přihlaste (tlačítko vpravo nahoře).');
      else this.explainNoCloud();
      return false;
    }
    // A shared project's id (Firestore auto id) – never anything else, e.g. from a project file: it is
    // part of the local keys (G4 F2).
    if (!SHARED_PID.test(pid)) {
      void notify('Sdílený projekt má neplatný identifikátor – nelze ho otevřít.');
      return false;
    }
    const user = this.user;
    const { accountTurn } = this;
    const req = ++this.requests; // before leave(): a later click wins even if its leave() ends first
    let loads = this.loads; // before leave(): a project loaded while leaving makes this opening stale
    // Before leave(): it waits for the server too (the presence), and what is waited for is said on time (#597).
    const WAITS = 'Otevírám sdílený projekt – čekám na server…';
    // Tried again by itself: the status says it all the time.
    let done = byItself && this.ownWaits(pid) ? () => undefined : waiting(WAITS);
    const stale = () => {
      done();
      return false;
    };
    const left = this.endSession(); // takes back what an older opening waits for
    const seq = this.openSeq;
    // (What was written in it meanwhile goes into a copy first all the same – `keepShown`.)
    if (agreed && !own && this.shows(pid)) {
      this.apart = null;
      this.rejoin = pid;
    }
    this.openWait = () => done(); // a newer one takes back this, also while leaving
    await left.catch((e: unknown) => {
      done();
      throw e;
    });
    // A later click is being opened – never take its turn; given up while the session before it was still being left (the
    // user opens a file, leaves the sharing – #767); or another account signed in meanwhile.
    if (this.requests !== req || this.openSeq !== seq || this.accountTurn !== accountTurn) return stale();
    const op = ++this.openSeq;
    // Still the opening the user wants: no newer opening / leave, no other project loaded (D-033).
    const live = () => this.openSeq === op && this.requests === req && this.loads === loads;
    this.pendingShared = null;
    if (!live() || (own && this.host.project().share?.pid !== pid)) return stale();
    let s: CollabSession | null = null;
    let dropCopy = false;
    let copied = false;
    let noAnswer = false; // the server didn't answer, and this device has no copy
    try {
      // Share info: from the server when possible, otherwise the cached copy (offline).
      const cached = await this.cachedShare(user.uid, pid);
      let info: CloudProjectInfo;
      let role: Role;
      let asked = true; // the server answered just now
      try {
        if (cached ? !connectivity.up('firebase') : !connectivity.browser) throw new Error('offline');
        const confirm = async (q: LinkQuestion) => {
          if (!live()) return false; // never asked (whose project, its title) under another account
          done(); // now it waits for the user
          const yes = await this.confirmLink(q);
          if (!live()) return false;
          done = waiting(WAITS);
          return yes;
        };
        ({ info, role } = await joinCloudProject(user, pid, confirm, cached ? CACHED_WAIT_MS : undefined));
        if (role === 'owner') {
          const known = (await this.cachedShare(user.uid, pid).catch(() => null))?.info;
          if (known?.untold) info = { ...info, filed: known.filed, untold: true };
          // (Shared by an earlier version, its file known here: it is told before that is forgotten.)
          else if (!isFile(this.host.locKey()) && info.filed === undefined && isFile((await getDoc(`synced:${pid}`))?.version)) {
            info = { ...info, filed: true };
            void markFiled(user.uid, pid, true).catch(() => undefined);
          }
        }
        await putDoc({ key: shareKey(user.uid, pid), info: { info, role } });
      } catch (e) {
        // Gone / no access / not confirmed: decided by the server or the user. Anything else (offline, a lost
        // connection): the cached copy.
        if (e instanceof SharedGoneError || e instanceof NoAccessError || e instanceof OpenCancelledError) throw e;
        if (!cached) {
          noAnswer = isNetworkError(e);
          throw notHere(e);
        }
        ({ info, role } = cached);
        asked = false;
      }
      // Known before anything is said about the session: never „synchronizováno“ while they wait (#682).
      const unsent = await this.unsentFor(pid);
      if (!live()) return false;

      let mine: CollabSession | null = null;
      // The same project as before: an own one opened as the owner, a colleague's with the owner it had
      // (its id deleted and created again by another account = sharing ended, G4 Z1).
      if (own && role !== 'owner') throw new SharedGoneError();
      if (cached?.info.owner && info.owner !== cached.info.owner) throw new SharedGoneError();
      // The account the opening started with – for the transport, the role and the local data alike.
      s = new CollabSession(new FirestoreTransport(pid, user, role !== 'viewer', info.owner || undefined), role, this.me(user), this.events(() => mine), pid);
      mine = s;
      this.session = s;
      s.setView(this.view);
      this.sessionLoads = loads;
      this.loaded = false;
      this.info = { pid, title: info.title, role, local: false, ownerName: info.ownerName, member: info.member ?? null, filed: asked && info.filed && !info.untold, hasFile: !!info.filed };
      // The own project opened from its card or link (#831): it is the owner's as when opened from a file.
      const shown = (from: CollabSession): Project => {
        const p = from.read(newProject());
        return role === 'owner' ? { ...p, share: { pid, owner: user.uid } } : p;
      };
      this.unsentHere = unsent;
      this.host.setReadOnly(role === 'viewer' || this.holdReadOnly);

      // Own project: the "canvas unknown" marks are read alongside the local copy (no extra wait).
      const gen = this.markGen.get(pid) ?? 0;
      // … and, for the owner, what this device knows of the file and the shared copy (F6b).
      const loc = own ? this.host.locKey() : null;
      const [persisted, keepCanvas, syncedRow, wroteRow] = await Promise.all([
        s.loadPersisted(),
        own ? this.canvasMarks(pid) : new Set<CanvasCollection>(),
        own ? getDoc(`synced:${pid}`) : undefined,
        own && loc ? getDoc(`wrote:${loc}`) : undefined,
      ]);
      if (!live()) return this.stale(s);
      const prints: OwnPrints = { loc, synced: readPrint(syncedRow), wrote: readPrint(wroteRow), loaded: this.loadedPrint?.pid === pid ? this.loadedPrint.print : null, rest: this.loadedPrint?.pid === pid ? this.loadedPrint.rest : null, held: this.loadedPrint?.pid === pid ? this.loadedPrint.held : null };
      // Edits of this device follow up on what only the server has, and the file isn't simply shown: decided once it
      // answers, as without a copy (#742).
      const waits = persisted && own && this.undecided(s, keepCanvas, prints);
      if (persisted && !waits) {
        // Instant, works offline.
        s.markReady();
        this.checkWriteLevel(s);
        if (own) {
          const r = await this.reconcileOwner(s, keepCanvas, prints, live, user?.uid ?? null);
          if (r === 'stale') return this.stale(s);
          copied = r === 'copied';
          this.unsentHere += s.queuedCount; // what the file brought into the shared copy waits too (counted again in a moment)
        } else {
          done(); // now it may wait for the user
          const from = s;
          if (!(await this.mayShow(pid, () => from.read(newProject())))) throw new OpenCancelledError();
          if (!live()) return this.stale(s);
          this.checkWriteLevel(s); // (what came while asked was not looked at)
          // The shared project is the open one now (also if showing it failed: the error is reported).
          try {
            this.loadSharedOwn(shown(s), info.title);
          } finally {
            loads = this.loads;
          }
        }
        this.setStatus(asked && connectivity.up('firebase') ? 'online' : 'offline');
        // Edits that follow up on what only the server has aren't shown before it answers (#742): said, not to be written twice.
        const later = `later:${pid}`;
        if (s.lacks && !connectivity.up('firebase')) this.host.say?.(LATER, later);
        const session = s;
        void s.connectInBackground().then(() => {
          if (!session.lacks) this.host.unsay?.(later);
          this.renderStatus();
        });
      } else {
        if (!connectivity.browser) {
          noAnswer = true;
          throw waits ? new Error('Jste offline. Část posledních změn v tomto zařízení ještě není – projekt se se sdíleným spojí sám, až server odpoví.') : notHere();
        }
        await answered(s.start(), OPEN_WAIT_MS).catch((e: unknown) => {
          noAnswer = isNetworkError(e);
          throw e;
        });
        if (!live()) return this.stale(s);
        this.setStatus('online');
        this.checkWriteLevel(s);
        if (own) {
          this.host.refresh?.(); // the last keys typed: never overwritten by what is shown below
          const file = this.host.project();
          const server = s.read(file);
          // No local copy to replay into: the file is kept as a copy unless it is the shared state or
          // unchanged since it last was (F6b). A difference only in the conflict list is no reason for one.
          const d1 = this.decideOwn(s, file, server, keepCanvas, prints, true);
          // … or only typed on since it was loaded as the shared state is (the sharing turned on just now, D-203).
          const typedOn = d1 === 'replay' && !this.docTooNew && (prints.loaded === workPrint(server) || (!!prints.rest && prints.rest === placelessPrint(server)) || waits || this.fillsIn(s, file, prints));
          if (typedOn) {
            s.pushBlocks(file.blocks, groupMarks(file.textMarks), () => file.alts);
            s.pushData(file, keepCanvas);
          }
          const d0 = typedOn ? 'same' : d1;
          // A newer app writes it (#140): a copy once per content of the file (never saved from the session).
          const memo = this.docTooNew ? `newercopy:${pid}` : null;
          const filePrint = memo ? workPrint(file) : '';
          const d = memo && (d0 === 'copy' || d0 === 'replay') && (await getDoc(memo))?.content === filePrint ? 'show' : d0;
          if (!live()) return this.stale(s);
          if (d === 'copy' || d === 'replay') {
            // The own version as it is now: the open project may change in place while the copy is saved.
            const own = JSON.parse(JSON.stringify(file)) as Project;
            // Kept under the account the opening started with (#115), never one signed in meanwhile.
            // Nothing typed meanwhile could be kept: read-only until it is saved.
            this.host.setReadOnly(true);
            let r: boolean | { error: string } = false;
            try {
              r = await this.host.saveConflictCopy(file, BOTH_CHANGED, user?.uid ?? null);
            } finally {
              if (this.session === s) this.host.setReadOnly(role === 'viewer' || !!s.noAccess || this.holdReadOnly || this.remoteApplyFailed || this.docTooNew);
            }
            const kept = r === true;
            copied = kept;
            if (!live()) return this.stale(s);
            // The own version could not be kept: never show (and then save) the shared state over it –
            // and don't leave the local copy this opening created, or the next opening would take the
            // shared side over the file (it would count as the newer one).
            if (!kept) {
              dropCopy = !persisted; // (one this device had before stays, D-066)
              // Collaborators' changes may already be shown (read during the opening): show the own version again.
              if (!sameShared(this.host.project(), own)) this.host.applyRemote(own);
              throw copyFailed(r);
            }
            if (memo) await putDoc({ key: memo, content: filePrint }).catch(() => undefined);
            if (!live()) return this.stale(s);
          }
          // Collaborators' changes may have arrived (and been shown) while the copy was being saved:
          // show the latest state, never the older `server` read.
          this.applyRemote(s.read(file));
        } else {
          done();
          const from = s;
          if (!(await this.mayShow(pid, () => from.read(newProject())))) throw new OpenCancelledError();
          if (!live()) return this.stale(s);
          this.checkWriteLevel(s);
          try {
            this.loadSharedOwn(shown(s), info.title);
          } finally {
            loads = this.loads;
          }
        }
      }
      // The open document now shows the shared content – only from now on are local edits sent.
      if (this.session === s) this.loaded = true;
      this.watchPlaces();
      this.tellLeft();
      if (this.session === s) this.sayNotCarried();
      // … and the complete shared canvas: it may be edited now (D-090 (4)).
      if (role === 'owner' && this.session === s && !this.remoteApplyFailed && this.belongs()) {
        this.canvasShownAt = this.loads;
        this.canvasLockChanged();
      }
      if (s.adoptedRescue && this.session === s)
        void notify('Vaše úpravy, které se uchovaly, když sdílení tohoto projektu nebylo dostupné, se vrátily do projektu – kolegům se odešlou po připojení.');
      // Records only the open project had (a conflict copy, K1c; the file's list) go to collaborators now.
      // (Places of marks the file has elsewhere are not written over the shared ones, #805.)
      if ((copied || own) && this.session === s && this.canSend) this.pushProject(s, 'all');
      // Collaborators' changes shown during the opening: now the file follows them (D-034).
      if ((this.unsavedRemote || copied) && this.session === s && !this.docTooNew) {
        this.host.fileChanged(); // unsaved until written: saved with the next change or before a switch / closing
        // The file still holds the version kept as a copy: saved at once, or an opening before the
        // autosave (a closed tab, a crash) would copy it again (#33, D-095). With canvas collections to
        // fill, canvasSynced below saves at once.
        if (copied && !keepCanvas.size) void this.saveAfterCopy(s, pid).catch(() => undefined);
      }
      this.unsavedRemote = false;
      // The file as opened may already be the shared state: remembered as synchronised (F6b).
      const cf = own && this.session === s ? this.host.currentFile() : null;
      if (cf) this.noteFile(cf.loc, cf.content);
      if (own) this.noteFiled();
      // It now has the complete shared canvas: save it to the file, then drop the marks (background).
      if (own && keepCanvas.size && this.session === s) void this.canvasSynced(s, pid, gen).catch(() => undefined);
      this.ownWaitOver();
      this.host.stateChanged();
      this.renderStatus();
      this.renderAccount();
      this.countUnsent(); // what waits from before (another role, no access, offline – #559)
      void this.tellRenamed(); // by a colleague while this device was away (#660)
      return true;
    } catch (e) {
      // A stale opening never touches the newer session or the project open now.
      if (!live()) return this.stale(s);
      await this.endSession();
      if (dropCopy) await Promise.all([deleteDocs(copyKey(user.uid, pid)), forgetTails(user.uid, pid)]);
      // Only a project that no longer exists is forgotten (#60) – what this device kept of it is opened
      // instead (the user wanted to open it). No access now = nothing forgotten.
      // Another role than the cached one (the server was not reachable for the share info): reopened with it.
      if (e instanceof RoleChangedError) {
        void this.reopenWithRole(pid, user.uid, own, e.role);
        return false;
      }
      if (e instanceof SharedGoneError) {
        if (own || this.rejoinPid === pid) this.ownWaitOver(); // the server answered
        // `loads` of this opening (live()): a project loaded while it was leaving is never replaced.
        await this.sharedGone(pid, user.uid, own, '', false, () => this.loads === loads && this.requests === req && this.user?.uid === user.uid);
      }
      // Declined in the question (D-191, #761): nothing to tell – the project open before is joined to its sharing
      // again (its content is still shown), unless something else was loaded meanwhile.
      else if (e instanceof OpenCancelledError) {
        if (this.loads === loads && this.requests === req) this.stayWithOpen(pid);
      } else {
        let why = errMsg(e);
        if (e instanceof NoAccessError) {
          const keys = [copyKey(user.uid, pid), ...(ownsLegacy(user.uid) ? [legacyCopyKey(pid)] : [])]; // also from an earlier version
          const known = await this.cachedShare(user.uid, pid).catch(() => null);
          const copies = await Promise.all(keys.map((k) => getDoc(k).catch(() => undefined)));
          why = noAccessHere(why, !!known, copies.some(Boolean));
        }
        if (this.accountTurn !== accountTurn) return false;
        done(); // not under the message
        // The colleague's project shown itself, not joined now (#767).
        const here = !own && this.rejoinPid === pid;
        if (noAnswer && this.sharedHere() === pid && (own || here)) {
          const said = byItself && this.ownWaits(pid);
          this.waitForOwn(pid);
          if (said) return false;
        } else {
          if (own || here) this.ownWaitOver();
          if (here && e instanceof NoAccessError) this.rejoin = null;
        }
        void notify(
          !here ? `Sdílený projekt se nepodařilo otevřít.\n${why}`
          : noAnswer ? `Otevřený projekt se nepodařilo připojit ke sdílení.\n${why}\nPřipojí se sám, až server odpoví. Co do něj mezitím napíšete, se kolegům neodešle.`
          : `Otevřený projekt se nepodařilo připojit ke sdílení.\n${why}\nCo do něj napíšete, se kolegům neodešle – uložte si ho přes Soubor → Uložit jako.`,
        );
        if (!own && !here && this.loads === loads && this.requests === req) this.stayWithOpen(pid);
      }
      return false;
    } finally {
      done();
    }
  }

  /**
   * A project was loaded (file, Drive, backup – main.ts loadProject). An own shared project without
   * (part of) the canvas gets the "canvas unknown" mark: in memory at once (before any edit can make
   * the section known but incomplete), in IndexedDB in the background; marks of earlier runs and
   * other windows are taken over.
   */
  noteLoaded(p: Project) {
    // Another project is open now: openings still waiting are stale, a colleague's project from
    // before a restart is not reopened over it (D-033).
    this.loads++;
    this.ownWaitOver();
    this.pendingShared = null;
    // A colleague's project belongs to the account that opened it (D-204).
    const guest = this.ownLoad && this.isGuest;
    // (So does the own one loaded from its live copy, without a file: closed when the account signs out, #831.)
    this.guestOwn = !guest && this.ownLoad && !!this.info?.pid;
    this.guestOwner = guest || this.guestOwn ? (this.user?.uid ?? null) : null;
    this.leftPrint = this.apart = null;
    this.shownGuest = this.shownPid = this.rejoin = guest ? (this.info?.pid ?? null) : null;
    // A session of the previous project ends: it must never get this project's content (D-033).
    if (this.session && !this.ownLoad) {
      this.loaded = false;
      void this.endSession();
    }
    const pid = p.share?.pid;
    this.loadedPrint = pid && p.share!.owner === this.user?.uid ? { pid, print: workPrint(p), held: heldOf(p), rest: placelessPrint(p) } : null;
    this.canvasLoad = pid ? { pid, owner: p.share!.owner, loads: this.loads } : null;
    if (!pid) return this.canvasLockChanged();
    const unknown = new Set<CanvasCollection>();
    if (!p.beatBoard.canvas.pos) unknown.add('bpos');
    if (!p.beatBoard.canvas.type) unknown.add('btype');
    if (!p.beatBoard.canvas.links) unknown.add('bedge');
    if (!p.beatBoard.canvas.scenes) unknown.add('bscn');
    if (!p.beatBoard.canvas.chrono) unknown.add('bchr');
    if (!p.beatBoard.canvas.seq) unknown.add('bseq');
    if (!p.beatBoard.canvas.tags) unknown.add('btag');
    // Not the Beat Board's marks (D-174): an older file without them opens unlocked; their edits only add (boardWorkPartial).
    this.markGen.set(pid, (this.markGen.get(pid) ?? 0) + 1);
    this.addMarks(pid, unknown);
    // Locked at once – before any edit can make the section known but incomplete (D-090 (4)).
    this.canvasLockChanged();
    this.markIO = this.markIO.then(async () => {
      for (const col of unknown) await putDoc({ key: canvasMarkKey(pid, col) });
      this.addMarks(pid, await readCanvasMarks(pid));
      // Marks of other windows / runs: also a file with a known but incomplete canvas is locked.
      this.canvasLockChanged();
    });
  }

  private addMarks(pid: string, cols: Set<CanvasCollection>) {
    if (!cols.size) return;
    const set = this.canvasUnknown.get(pid) ?? new Set<CanvasCollection>();
    for (const c of cols) set.add(c);
    this.canvasUnknown.set(pid, set);
  }

  /** Memory + IndexedDB marks of a pid, after this window's pending mark writes. */
  private async canvasMarks(pid: string): Promise<Set<CanvasCollection>> {
    await this.markIO;
    const marks = await readCanvasMarks(pid);
    for (const c of this.canvasUnknown.get(pid) ?? []) marks.add(c);
    return marks;
  }

  /**
   * The own version was kept as a conflict copy and the shared state is shown: the file is saved at
   * once (#33, D-095) – same session and project, still allowed to follow the shared state (D-031 –
   * D-033), checked right before saving. The save remembers the file as synchronised (noteFile).
   */
  private async saveAfterCopy(s: CollabSession, pid: string) {
    const still = () => this.session === s && this.canSend && this.host.project().share?.pid === pid;
    if (still()) await this.host.saveCurrent(still);
  }

  /**
   * The open project shows the complete shared canvas: once it is saved to the file, the marks are
   * not needed any more. Not saved (error, no location) -> the marks stay (safe direction). Nothing
   * saved and nothing cleared when the session or project changed or the project was loaded again.
   * Another window of the same project keeps its own marks in memory, and its saves merge against its
   * own base (no canvas) – a union, nothing deleted. Accepted limit (#31): a window restored from an
   * abandoned backup after its marks were dropped here merges against the device's base and may lose
   * the other positions. Without a file, the window's backup is the save (main.ts, F6b).
   */
  private async canvasSynced(s: CollabSession, pid: string, gen: number) {
    // Same session and project, not loaded again meanwhile – checked before saving (never write this
    // project into another one's location while that one is being opened) and again after. Never in
    // the safe mode (D-031): the shown state may be partly applied – the marks then stay (#118).
    const still = () => this.session === s && this.canSend && this.host.project().share?.pid === pid && (this.markGen.get(pid) ?? 0) === gen;
    await this.markIO;
    if (!still() || !(await this.host.saveCurrent(still)) || !still()) return;
    this.canvasUnknown.delete(pid);
    this.markIO = this.markIO.then(() => deleteDocs(...CANVAS_COLS.map((col) => canvasMarkKey(pid, col))));
    await this.markIO;
    this.canvasLockChanged();
  }

  /**
   * Owner: the project file and the shared copy on this device, decided by content (F6b, D-066):
   * the same / only the shared copy changed -> shown; only the file changed and it is what this device
   * wrote -> replayed as local edits (and queued); otherwise the file is kept as a conflict copy first
   * and the shared state shown. Kept failed -> the own version shown again and an error thrown (nothing
   * of the local copy or the print is deleted). `keepCanvas`: canvas collections the file may hold only
   * partly (see `canvasUnknown`) – nothing in them is deleted.
   */
  /**
   * #140: the shared document says a newer app writes it (`f/rw` above this app's level) – the session
   * turns read-only (nothing more is sent, the owner's file is not saved from it) and stays so until it
   * is opened again. Edits shown here but not sent yet are kept as a conflict copy (when they differ).
   */
  private checkWriteLevel(s: CollabSession) {
    if (this.docTooNew || this.session !== s || s.engine.writeLevel() <= APP_LEVEL) return;
    const unsent = this.mayWrite ? (JSON.parse(JSON.stringify(this.host.project())) as Project) : null;
    this.docTooNew = true;
    s.engine.noWrites = true;
    clearTimeout(this.dataTimer);
    this.dataTimer = 0;
    this.host.setReadOnly(true);
    this.setStatus('error', NEWER_SHARED);
    if (!unsent || !s.engine.differsFromRead(unsent)) return;
    // Shown as they are until kept in a copy; the copy failed = they stay shown (Save as).
    this.newerKeepOwn = true;
    this.newerKeeping = this.host
      .saveConflictCopy(unsent, NEWER_SHARED_COPY, this.user?.uid ?? null)
      .catch(() => false as const)
      .then((r) => {
        if (this.session !== s || !this.docTooNew) return;
        if (r !== true) {
          this.newerCopyFailed = true;
          this.setStatus('error', NEWER_SHARED_UNSAVED);
          return;
        }
        this.newerKeepOwn = false;
        // Kept: the shared state is shown now.
        const rr = readRemoteChanges(s, this.host.project());
        if (rr.ok) this.applyRemote(rr.project);
      });
  }

  /**
   * `decideOpened`, made certain where it is known how far into the shared document the file goes (#742, D-264): all of
   * it is here – shown, never copied; it has the last words typed here, which never got into the queue – they are
   * filled in; 'wait' = only the server can tell (`asked`: it has answered).
   */
  private decideOwn(s: CollabSession, file: Project, shared: Project, keep: ReadonlySet<CanvasCollection>, prints: OwnPrints, asked = false): OwnerDecision | 'wait' {
    const d = decideOpened(file, shared, keep, prints, prints.loaded, prints.rest);
    if (d === 'same' || d === 'show') return d;
    const held = this.heldBy(file, prints);
    const r = s.relation(held, asked);
    const typedOn = typedOnHeld(held) || (!!prints.held && prints.loaded !== workPrint(file)); // `held` is of what was loaded
    if (r === 'older' && !typedOn) return 'show';
    if (r === 'newer' || (r === 'level' && typedOn)) return 'replay';
    if (r === 'server') return 'wait';
    // Edits follow up on what only the server has: nothing is copied or written over before it answers.
    return s.lacks && !asked ? 'wait' : d;
  }

  /** The file only has more of this device's words than the shared project (asked just now). */
  private fillsIn(s: CollabSession, file: Project, prints: OwnPrints): boolean {
    return ['newer', 'level'].includes(s.relation(this.heldBy(file, prints), true) ?? '');
  }

  /** How far into the shared document the file goes: from the backup it was read from, or as this device wrote it there. */
  private heldBy(file: Project, prints: OwnPrints): string | null {
    const { wrote } = prints;
    return prints.held ?? (wrote?.held && wrote.loc === prints.loc && wrote.print === workPrint(file) ? wrote.held : null);
  }

  /** The file can't be decided about before the server answers. How far it goes is kept: it may be typed on meanwhile. */
  private undecided(s: CollabSession, keep: ReadonlySet<CanvasCollection>, prints: OwnPrints): boolean {
    if (!s.asks([prints.held, prints.wrote?.held])) return false;
    this.host.refresh?.();
    const file = this.host.project();
    if (this.decideOwn(s, file, s.peek(file), keep, prints) !== 'wait') return false;
    if (prints.loaded === workPrint(file)) {
      prints.held = this.heldBy(file, prints);
      if (this.loadedPrint) this.loadedPrint.held = prints.held;
    }
    return true;
  }

  private async reconcileOwner(
    s: CollabSession,
    keepCanvas: ReadonlySet<CanvasCollection>,
    prints: OwnPrints,
    live: () => boolean,
    uid: string | null = this.user?.uid ?? null,
  ): Promise<'shown' | 'copied' | 'stale'> {
    this.host.refresh?.(); // the last keys typed: never overwritten by what is shown below
    const file = this.host.project();
    const shared = s.peek(file);
    const d0 = this.decideOwn(s, file, shared, keepCanvas, prints);
    // A newer app writes the shared project (#140): the file is never replayed into it – kept as a copy,
    // once per content of the file (it is not saved from the session: the next opening finds it the same).
    const memo = this.docTooNew && this.info?.pid ? `newercopy:${this.info.pid}` : null;
    const filePrint = memo ? workPrint(file) : '';
    const copiedBefore = !!memo && (d0 === 'replay' || d0 === 'copy') && (await getDoc(memo))?.content === filePrint;
    if (!live()) return 'stale';
    const d = copiedBefore ? 'show' : d0 === 'replay' && this.docTooNew ? 'copy' : d0;
    if (d === 'replay') {
      s.read(file);
      s.pushBlocks(file.blocks, groupMarks(file.textMarks), () => file.alts);
      s.pushData(file, keepCanvas);
      this.applyRemote(s.read(file));
      return 'shown';
    }
    if (d === 'copy') {
      // Nothing typed while the copy is being saved could be kept: read-only meanwhile. The own version
      // as it is now (the open project may change in place meanwhile).
      const own = JSON.parse(JSON.stringify(file)) as Project;
      this.host.setReadOnly(true);
      let r: boolean | { error: string } = false;
      try {
        r = await this.host.saveConflictCopy(file, BOTH_CHANGED, uid);
      } finally {
        if (this.session === s) this.host.setReadOnly(s.role === 'viewer' || !!s.noAccess || this.remoteApplyFailed || this.docTooNew);
      }
      if (!live()) return 'stale';
      if (r !== true) {
        if (!sameShared(this.host.project(), own)) this.host.applyRemote(own);
        throw copyFailed(r);
      }
      if (memo) await putDoc({ key: memo, content: filePrint }).catch(() => undefined);
      if (!live()) return 'stale';
      this.applyRemote(s.read(this.host.project()));
      return 'copied';
    }
    this.applyRemote(s.read(file));
    return 'shown';
  }

  /**
   * Owner: the project's location now holds `content` (saved / opened). When that is the shared state
   * on this device too, it is remembered as synchronised (`synced:<pid>`, F6b) – only after the local
   * shared copy is stored, and never for another session, project or location, a viewer, the safe mode
   * or an opening not finished.
   */
  noteFile(loc: string, content: string) {
    const s = this.session;
    const pid = this.info?.pid;
    if (!s || !pid) return;
    const ok = () =>
      this.session === s &&
      this.info?.pid === pid &&
      this.info.role === 'owner' &&
      !this.info.local &&
      this.loaded &&
      !this.remoteApplyFailed &&
      !this.docTooNew &&
      this.host.project().share?.pid === pid &&
      this.host.locKey() === loc;
    if (ok()) this.noteFiled();
    this.syncIO = this.syncIO
      .then(async () => {
        if (!ok()) return;
        let print: string;
        let rest: string;
        try {
          const p = normalizeProject(JSON.parse(content));
          print = workPrint(p);
          rest = placelessPrint(p);
        } catch {
          return;
        }
        // (The places of the marks may wait for the collaborator who writes, #805.)
        if (rest !== placelessPrint(s.peek(this.host.project()))) return;
        const held = s.held(); // (of this very content: writing the copy takes a while)
        if (!(await s.persistNow()) || !ok()) return;
        // The location verified to hold this content: an older file there later (a restored backup)
        // is never what this device last wrote or saw – kept as a copy, not replayed (D-066).
        if (!(await putDoc({ key: `wrote:${loc}`, content: print, version: loc, ...(held ? { info: { held } } : {}) })) || !ok()) return;
        await putDoc({ key: `synced:${pid}`, content: print, version: loc, info: { rest } });
      })
      .catch(() => undefined);
  }

  /** Test hook: pending print writes done. */
  synced(): Promise<unknown> {
    return this.syncIO;
  }

  /**
   * The shared copy no longer exists on the server. Owner: the file has the project – the local copy is
   * forgotten. Guest (#60): the local copy and the unsent queue are kept as `gone:<uid>:<pid>` first (nothing
   * is forgotten when that fails) and shown as an unsaved project – `showing` = the session's project is
   * the open one (changed in place), otherwise it is loaded (an opening the user asked for); only while
   * `still()` holds (no other project loaded or opened meanwhile, D-033) – otherwise it stays stored.
   */
  private async sharedGone(pid: string, uid: string, own: boolean, title = '', showing = false, still: () => boolean = () => false) {
    if (own) {
      // Without a file (an older backup restored, #831) this device's copy may have more than what is shown: kept first.
      let more = false;
      if (!(this.host.project().share?.pid === pid && isFile(this.host.locKey()))) {
        try {
          more = await this.keepRest(pid, uid, title);
        } catch {
          if (this.user?.uid === uid) void notify('Sdílení projektu skončilo. Jeho kopii v tomto zařízení se nepodařilo uschovat, proto zůstává beze změny. Otevřený projekt si uložte přes Soubor → Uložit jako.');
          return;
        }
      }
      await CollabSession.forget(pid, uid);
      // Sharing ended elsewhere – keep working with the project file (only if it is still open).
      if (this.host.project().share?.pid === pid) {
        this.host.setShare(null);
        if (!isFile(this.host.locKey()) && this.user?.uid === uid) void notify('Sdílení projektu skončilo a projekt tu není otevřený ze souboru. Zůstává otevřený – uložte si ho přes Soubor → Uložit jako.' + (more ? ' Jinou jeho verzi z tohoto zařízení najdete v Projektech v části Zachráněné ze sdílení.' : ''));
      }
      this.canvasUnshared(pid);
      return;
    }
    if (this.rejoin === pid) this.rejoin = null; // nothing to join
    const here = () => still() && (showing || this.shows(pid)); // (the open one, also when it was not joined just now)
    // The project still shown is joined again, unless this one takes its place.
    const back = () => void (!showing && still() && this.stayWithOpen(pid));
    const cached = await this.cachedShare(uid, pid);
    const before = (await getDoc(goneKey(uid, pid)))?.info as { title?: string } | undefined;
    const name = title || cached?.info?.title || before?.title || 'Sdílený projekt';
    const by = cached?.role === 'owner' ? '' : ' (vlastník ho ukončil)';
    let state: Uint8Array | null;
    try {
      state = await CollabSession.rescue(pid, uid, name, cached?.role === 'owner');
    } catch {
      if (this.user?.uid !== uid) return;
      void notify(`Sdílení tohoto projektu skončilo${by}. Případné neodeslané úpravy se nepodařilo zachránit do nového úložiště, proto zůstávají v zařízení beze změny. Otevřený projekt si uložte přes Soubor → Uložit jako.`);
      back();
      return;
    }
    await CollabSession.forget(pid, uid);
    let kept: Project | null = null;
    if (state) {
      const eng = new SyncEngine();
      try {
        Y.applyUpdate(eng.doc, state);
        // Edits without the document they belong to (its base was only on the server) show nothing.
        // The open project (showing) is never replaced: what is typed there now is newer (G4 C4).
        if (!eng.isEmpty()) kept = showing ? this.host.project() : eng.read(newProject());
      } catch {
        kept = null; // unreadable: it stays stored in gone:<pid>
      } finally {
        eng.doc.destroy();
      }
    }
    let shown = false;
    const next = kept;
    if (next && !showing && still() && !(await this.mayShow(pid, () => next))) kept = null; // (it stays stored)
    if (kept && still()) {
      try {
        this.host.keepUnsaved(kept, name, showing, this.shows(pid));
        this.guestOwner = uid; // still the account's only (D-204), its own too (#831)
        this.guestOwn = cached?.role === 'owner';
        shown = true;
      } catch {
        /* stays stored in gone:<pid> */
      }
    }
    // Another account now (D-204): the project of the previous one is not named to it.
    if (this.user?.uid !== uid) return;
    // Never opened on this device (no cached info, nothing kept): maybe just a wrong link (G4 F5).
    const ended = cached || title || state ? `Sdílení projektu „${name}“ skončilo${by}.` : 'Sdílený projekt neexistuje – sdílení skončilo, nebo odkaz není platný.';
    void notify(
      shown
        ? `${ended} Vaše verze projektu – včetně případných úprav, které se nestihly odeslat – je otevřená jako neuložený projekt. Uložte si ji přes Soubor → Uložit jako.`
        : here()
          ? `${ended} Projekt zůstává otevřený – uložit si ho můžete přes Soubor → Uložit jako.`
          : state
            ? `${ended} Vaše verze projektu zůstala uložená v tomto zařízení – otevře se jako neuložený projekt, když sdílený odkaz otevřete znovu.`
            : ended,
    );
    if (!shown) back();
  }

  /** The device's copy of the own project whose sharing ended, kept unless it is what is shown (#831). True = kept. */
  private async keepRest(pid: string, uid: string, title: string): Promise<boolean> {
    const name = title || (await this.cachedShare(uid, pid))?.info?.title || 'Sdílený projekt';
    const state = await CollabSession.rescue(pid, uid, name, true);
    if (!state) return false;
    const eng = new SyncEngine();
    try {
      Y.applyUpdate(eng.doc, state);
      this.host.refresh?.();
      const shown = this.host.project();
      if (eng.isEmpty() || placelessPrint(eng.read(shown)) !== placelessPrint(shown)) return !eng.isEmpty();
    } catch {
      return true; // unreadable: it stays
    } finally {
      eng.doc.destroy();
    }
    await deleteDocs(goneKey(uid, pid));
    return false;
  }

  /** The lost access of the open project, said while the Projects page was over it: waits for „Pokračovat“. */
  private accessNotice: { s: CollabSession; text: string } | null = null;

  /** Back to the open project from the Projects page („Pokračovat“): a lost access not said yet is said now. */
  async projectShown(): Promise<void> {
    const n = this.accessNotice;
    this.accessNotice = null;
    if (n && n.s === this.session && n.s.noAccess) void notify(n.text);
    await this.tellRenamed();
  }

  /**
   * The owner renamed the file of the open shared project from `old` (#566): its shared title follows – the
   * invitations, colleagues' „Sdíleno se mnou“ and the Sharing dialog – unless a Správce gave it another name
   * (#660): that one stays until the owner chooses otherwise in the Sharing dialog.
   */
  async renamed(title: string, old: string): Promise<void> {
    const info = this.info;
    const t = title.trim();
    if (!info?.pid || info.local || info.role !== 'owner' || !t) return;
    const { pid } = info;
    const { loads } = this;
    const uid = this.user?.uid;
    const at = await this.wantedTitle(info);
    if (this.user?.uid !== uid) return;
    if (this.sameName(at, t)) return this.tellRenamed(true); // the same name again (taken over): told of the next other one
    if (!this.sameName(at, old)) {
      if (this.info !== info || !uid) return;
      return this.sayTitle(pid, `Projekt je přejmenovaný jen u vás. Sdílený se dál jmenuje ${quoted(at)} – změníte to v dialogu Sdílení.`, { uid, shared: info.title, own: this.host.projectName?.() ?? t });
    }
    await this.setTitle(pid, t, info.title, loads);
  }

  /** A rename finished before the project was joined to its sharing (#822): the shared title follows once it is. */
  private titleFollows: { loads: number } | null = null;
  private renamedBefore: { title: string; old: string; loads: number } | null = null;
  renamedEarly(title: string, old: string): void {
    if (this.info?.pid && !this.info.local) return void this.renamed(title, old);
    this.renamedBefore = { title, old, loads: this.loads };
  }

  // ------------------------------------------------------------------ the shared title (D-183, #660)

  /** A Správce may rename the open colleague's project (its owner's file keeps its name). */
  get canRenameShared(): boolean {
    const i = this.info;
    return !!i?.pid && !i.local && i.role !== 'owner' && i.member === 'admin' && !this.session?.noAccess;
  }

  /** „Přejmenovat…“ of a Správce: asked for the name, then sent (or kept until it can be). */
  async renameShared(): Promise<void> {
    if (!this.canRenameShared) return;
    const info = this.info!;
    const { pid } = info;
    const { accountTurn } = this;
    const old = await this.wantedTitle(info);
    const from = info.title; // the one the user sees
    const name = await promptText('Přejmenovat sdílený projekt', 'Nový název pro všechny (soubor vlastníka se nepřejmenuje)', old, 'Přejmenovat');
    if (!name) return;
    // The question belongs to that project and that account (D-225).
    if (this.accountTurn !== accountTurn || this.info?.pid !== pid) return this.say('Mezitím se změnil otevřený projekt nebo účet – název se nezměnil.');
    if (!this.canRenameShared) return this.say('Název se nezměnil – už nejste správce projektu.');
    const title = inviteTitle(name);
    if (title !== old) await this.setTitle(pid!, title, from);
  }

  private say(text: string, kind?: string) {
    if (this.host.say) this.host.say(text, kind);
    else void notify(text);
  }

  /** The notices about names said and not known to be over, by project (#678). */
  private titleSaid = new Map<string, TitleSaid>();

  /** Said in the place of what was said of that project's name before. */
  private sayTitle(pid: string, text: string, said: TitleSaid) {
    this.titleSaid.set(pid, said);
    this.say(text, titleKind(pid));
  }

  /** No longer true. Not read by the user: told again if it comes back (the project connected again, the same account). */
  private unsayTitle(pid: string) {
    const said = this.titleSaid.get(pid);
    this.titleSaid.delete(pid);
    if (this.host.unsay?.(titleKind(pid)) && said && 'shared' in said) void takeDoc(titleToldKey(said.uid, pid), (row) => row.content === said.shared);
  }

  /** Another project is loaded, the notices go: a name not read yet is told again when its project is back. */
  noticesDropped() {
    for (const [pid, said] of this.titleSaid) {
      unannounce(titleKind(pid));
      if ('shared' in said && this.host.saying?.(titleKind(pid))) void takeDoc(titleToldKey(said.uid, pid), (row) => row.content === said.shared);
    }
    this.titleSaid.clear();
  }

  /**
   * The names or the account may be others now: a notice that is no longer true goes. (Another shared title is told by
   * `tellRenamed`, in the place of the older one.)
   */
  titleCheck() {
    const own = this.host.projectName?.() ?? '';
    if (this.titleView && own !== this.titleOwn) this.titleView();
    this.titleOwn = own;
    for (const [pid, said] of this.titleSaid) {
      const info = this.info?.pid === pid && !this.info.local ? this.info : null;
      if (this.user?.uid !== said.uid) this.unsayTitle(pid);
      else if ('unsent' in said) {
        if (info?.title === said.unsent) this.unsayTitle(pid);
      } else if (!info) {
        // Not connected for now: it stays. Another own name, not shared any more, edited in another window: told anew when due.
        // (A moment later: a project being loaded has its name first, and then all the notices go – `noticesDropped`.)
        const over = () => (this.host.projectName?.() ?? '') !== said.own || this.host.project().share?.pid !== pid || this.host.mayOpenOwn?.() === false;
        if (over()) queueMicrotask(() => this.titleSaid.get(pid) === said && over() && this.unsayTitle(pid));
      } else if (!own || this.sameName(info.title, own)) this.unsayTitle(pid);
      else if (own !== said.own) void this.tellRenamed();
    }
  }
  private titleOwn = '';

  /** Names sent, refused or chosen anew (here or in another window): nothing says any more that they wait. */
  private async unsentCheck(uid: string): Promise<void> {
    for (const [pid, said] of [...this.titleSaid]) {
      if (!('unsent' in said) || said.uid !== uid) continue;
      const p = (await getDoc(titleKey(uid, pid)))?.info as PendingTitle | undefined;
      if (p?.title !== said.unsent && this.titleSaid.get(pid) === said) this.unsayTitle(pid);
    }
  }
  /** Choices being made right now: each tells of its own name at its end. */
  private titleChoices = 0;

  /** The same name, as a file can have it. */
  private sameName(a: string, b: string): boolean {
    const f = (t: string) => {
      const s = stripInvisible(t); // as the shared title is read
      return this.host.asFileName?.(s) ?? s.trim();
    };
    return f(a) === f(b);
  }

  /** The name chosen on this device and not sent yet, otherwise the shared one – also when somebody else gave it another meanwhile. */
  private async wantedTitle(info: SessionInfo): Promise<string> {
    const uid = this.user?.uid;
    const p = uid && info.pid ? ((await getDoc(titleKey(uid, info.pid)))?.info as PendingTitle | undefined) : undefined;
    return p?.from.includes(info.title) ? p.title : info.title;
  }

  /** The shared project gets `title` instead of `from`: kept on this device first, then sent – now, or once it can be. */
  private async setTitle(pid: string, name: string, from: string, loads = this.loads): Promise<void> {
    const uid = this.user?.uid;
    const title = stripInvisible(name).trim() || 'Bez názvu'; // as it is read back: known again the next time
    if (!uid) return;
    const id = newId();
    const kept = await updateDoc(titleKey(uid, pid), (row) => {
      // Chosen again before the last one was confirmed: that one may be on the server already.
      const was = row?.info as PendingTitle | undefined;
      const info: PendingTitle = { title, from: [...new Set([from, ...(was ? [...was.from, was.title] : [])])], id };
      return { info };
    });
    if (!kept) return void notify('Sdílený název se nezměnil – úložiště zařízení je plné nebo nedostupné.');
    this.titleView?.(); // the dialog covers the bar below
    const done = waiting('Přejmenovávám sdílený projekt – čekám na server…');
    this.titleChoices++;
    await this.sendTitles().finally(() => this.titleChoices--);
    done();
    const left = (await getDoc(titleKey(uid, pid)))?.info as PendingTitle | undefined;
    if (left?.id === id && this.user?.uid === uid) {
      // Not over another project loaded meanwhile (#678).
      if (this.loads === loads) this.sayTitle(pid, `Sdílený název ${quoted(title)} se zatím neodeslal. Odešle se sám, až bude spojení se serverem.`, { uid, unsent: title });
    } else {
      await this.unsentCheck(uid);
      if (this.info?.pid === pid && this.info.title === title) announce(`Sdílený projekt se teď jmenuje ${quoted(title)}.`, { kind: titleKind(pid) });
    }
    this.titleView?.();
  }

  private titlesSent: Promise<void> | null = null;
  private titlesAgain = false;
  private titlesTimer = 0;
  private titlesWait = TITLE_RETRY_MS;
  /** When the server last confirmed a name given here, by project. */
  private titleConfirmed = new Map<string, number>();

  /** Sends the shared titles chosen on this device and not sent yet – of the signed-in account, also of projects not open. */
  private sendTitles(again = false): Promise<void> {
    this.titlesWait = again ? Math.min(this.titlesWait * 2, TITLE_RETRY_MAX_MS) : TITLE_RETRY_MS;
    this.titlesAgain = true; // chosen while the others are being sent: read once more
    return (this.titlesSent ??= (async () => {
      await null; // `titlesSent` is set before it may end
      try {
        while (this.titlesAgain) {
          this.titlesAgain = false;
          clearTimeout(this.titlesTimer);
          const user = this.user;
          if (!user || !connectivity.browser) return;
          const prefix = titleKey(user.uid, '');
          let left = false;
          for (const key of await keysWithPrefix(prefix)) {
            if (this.user?.uid !== user.uid) break;
            if (!(await this.sendTitle(user, key, key.slice(prefix.length)))) left = true;
            this.titleView?.();
          }
          if (!this.titleChoices) await this.unsentCheck(user.uid);
          if (left) this.titlesTimer = window.setTimeout(() => void this.sendTitles(true), this.titlesWait);
        }
      } catch {
        /* storage unavailable: nothing is kept there */
      } finally {
        this.titlesSent = null;
      }
    })());
  }

  /** One of them; false = not known yet (no connection, no answer): tried again later. */
  private async sendTitle(user: CloudUser, key: string, pid: string): Promise<boolean> {
    const p = (await getDoc(key))?.info as PendingTitle | undefined;
    if (!p) return true;
    /** Nothing more to send – true for the window that tells of it, and unless another name was chosen meanwhile. */
    const settled = () => takeDoc(key, (row) => (row.info as PendingTitle | undefined)?.id === p.id);
    const { accountTurn } = this;
    const mine = () => this.accountTurn === accountTurn;
    const show = (t: string) => {
      if (mine() && this.info?.pid === pid) this.sharedTitle(t, false);
    };
    // It may be another project than the open one, and the page over it may hide a notice: said in a dialog, with its name.
    const refused = async (why: string) => {
      if ((await settled()) && mine()) void notify(`Sdílený projekt ${quoted(p.from[0])} se nepřejmenoval na ${quoted(p.title)} – ${why}`);
    };
    try {
      await renameCloudProject(pid, p.title, p.from, user);
      this.titleConfirmed.set(pid, Date.now());
      show(p.title); // first: until then the row tells of the name
      // The owner's name again: told of the next other one, also of the same (another window may have told of this one).
      await takeDoc(titleToldKey(user.uid, pid), (row) => row.content !== p.title);
      await settled();
      if (mine() && this.info?.pid === pid) void this.tellRenamed(); // the file may have another name by now
    } catch (e) {
      if (!mine() || accountChanged(e)) return true; // that account's: sent when it is signed in again
      if (e instanceof TitleTakenError) {
        show(e.title);
        await putDoc({ key: titleToldKey(user.uid, pid), content: e.title }); // told here
        await refused(`mezitím ho někdo přejmenoval na ${quoted(e.title)}.`);
        if (mine() && this.info?.pid === pid) void this.tellRenamed(); // an older name in the notice goes
      } else if (e instanceof NotManagerError) await refused('už nejste jeho správce.');
      else if ((e as { code?: unknown }).code === 'permission-denied') await refused('už k tomu nemáte oprávnění.');
      else if (e instanceof SharedGoneError) await refused('jeho sdílení skončilo.');
      else return false;
    }
    return true;
  }

  /** The open shared project has this title on the server now; `tell`: the owner who calls it otherwise is told. */
  private sharedTitle(title: string, tell = true) {
    const { info } = this;
    const uid = this.user?.uid;
    if (!info?.pid || info.local || !uid || title === info.title) return;
    info.title = title;
    const key = shareKey(uid, info.pid);
    // Also without a connection the next time.
    void getDoc(key).then((row) => row && updateDoc(key, (old) => {
      const was = (old ?? row).info as { info: CloudProjectInfo; role: Role };
      return { info: { ...was, info: { ...was.info, title } } };
    }));
    this.host.stateChanged();
    this.renderStatus();
    this.titleView?.();
    if (!tell) return;
    void this.tellRenamed();
    // The own choice that waits is refused now (or sent already by another window): known at once, not at the next try.
    const { pid } = info;
    void getDoc(titleKey(uid, pid)).then((row) => {
      const p = row?.info as PendingTitle | undefined;
      if (this.user?.uid !== uid) return;
      if (p && p.title !== title && !p.from.includes(title)) void this.sendTitles();
      else if (!this.titleChoices) void this.unsentCheck(uid); // refused in another window
    });
  }

  /**
   * The owner is told – once for each name – that the shared project has another one than here. Never while an own name
   * is being sent; over the Projects page only when the project is shown again (`projectShown`).
   */
  private async tellRenamed(within = false) {
    const { info } = this;
    const uid = this.user?.uid;
    if (!info?.pid || info.local || info.role !== 'owner' || !uid) return;
    const before = this.renamedBefore;
    this.renamedBefore = null;
    if (before?.loads === this.loads) {
      // (Asked again meanwhile – the project shown – nothing is told: its title is just changing.)
      const going = (this.titleFollows = { loads: this.loads });
      try {
        return await this.renamed(before.title, before.old);
      } finally {
        if (this.titleFollows === going) this.titleFollows = null;
      }
    }
    if (this.titleFollows?.loads === this.loads && !within) return;
    const told = titleToldKey(uid, info.pid);
    const differs = () => {
      const name = this.host.projectName?.();
      return this.info === info && this.user?.uid === uid && !!name && !this.sameName(info.title, name) ? name : '';
    };
    if (!differs()) {
      this.titleCheck();
      return deleteDocs(told); // the same name again: told of the next one
    }
    if (await getDoc(titleKey(uid, info.pid))) return;
    const { pid } = info;
    const said = () => {
      const s = this.titleSaid.get(pid);
      return s && 'shared' in s ? s : null;
    };
    if (this.host.hubShown?.()) {
      // Told when the project is shown again; the older one isn't true (a window over the page would show it).
      const s = said();
      if (s && (s.shared !== info.title || s.own !== differs())) this.unsayTitle(pid);
      return;
    }
    if (!differs()) return this.titleCheck();
    let fresh = false;
    const { title } = info;
    await updateDoc(told, (old) => {
      fresh = old?.content !== title;
      return { content: title };
    });
    const name = differs();
    if (!name || info.title !== title || this.host.hubShown?.()) {
      // Another name meanwhile (that one is told), the session ended …: this one was not told.
      if (fresh) await takeDoc(told, (row) => row.content === title);
      return this.titleCheck();
    }
    const s = said();
    // Told already: again only when the notice is still there and the owner's name in it is another one now.
    if (!fresh && !(s?.shared === title && s.own !== name && this.host.saying?.(titleKind(pid)))) {
      if (s && (s.shared !== title || s.own !== name)) this.unsayTitle(pid);
      return;
    }
    this.sayTitle(pid, `Sdílený projekt se jmenuje ${quoted(title)}, u vás má název ${quoted(name)}. V dialogu Sdílení můžete název převzít, nebo vrátit svůj.`, { uid, shared: title, own: name });
  }

  /** The open sharing dialog follows the title. */
  private titleView: (() => void) | null = null;

  /** The name in the sharing dialog: a Správce changes it, the owner who calls it otherwise chooses. */
  private titleSection(info: SessionInfo, head: HTMLElement): HTMLElement {
    const box = h('div', 'share-name');
    const text = h('p', 'muted small');
    const row = h('div', 'share-row');
    const owner = info.role === 'owner';
    // The buttons belong to the names the user sees: a click in the moment they change does nothing yet (#678).
    const names = () => `${info.title}\n${this.host.projectName?.() ?? ''}`;
    let seen = names();
    let changedAt = -Infinity;
    let missed = false;
    const look = () => {
      if (names() === seen) return;
      seen = names();
      changedAt = performance.now();
      missed = false;
    };
    const justChanged = () => {
      look();
      missed = performance.now() - changedAt < TITLE_SEEN_MS;
      void draw();
      if (missed) announce(TITLE_MISSED);
      return missed;
    };
    const rename = btn('btn', 'Přejmenovat…');
    rename.addEventListener('click', () => void this.renameShared());
    const take = btn('btn', 'Převzít název');
    take.addEventListener('click', () => {
      if (justChanged()) return;
      this.dlg.close();
      this.host.renameFile?.(info.title);
    });
    const back = btn('btn', 'Vrátit můj název');
    back.addEventListener('click', async () => {
      if (justChanged()) return;
      const name = this.host.projectName?.().trim();
      if (!name) return;
      back.disabled = take.disabled = true;
      await this.setTitle(info.pid!, name, info.title);
      back.disabled = take.disabled = false;
      await draw();
      const at = document.activeElement;
      if (!box.isConnected || !this.dlg.open || (at && at !== document.body && at !== this.dlg && at !== back)) return;
      if (!row.hidden) return back.focus();
      head.tabIndex = -1;
      head.focus(); // the button is gone
    });
    if (owner) row.append(take, back);
    else row.append(rename);
    box.append(text, row);
    const draw = async () => {
      const wanted = await this.wantedTitle(info);
      const waits = wanted !== info.title ? `Nový název ${quoted(wanted)} čeká na odeslání.` : '';
      const name = this.host.projectName?.() ?? '';
      const differs = owner && !!name && !this.sameName(info.title, name);
      const t = [missed && differs && !waits ? TITLE_MISSED : '', differs && !waits ? `U vás má projekt název ${quoted(name)}.` : '', waits].filter(Boolean).join(' ');
      if (text.textContent !== t) text.textContent = t;
      text.hidden = !t;
      row.hidden = owner && (!differs || !!waits);
      box.hidden = text.hidden && row.hidden;
    };
    box.hidden = owner;
    const heading = this.titleView;
    this.titleView = () => {
      heading?.();
      look();
      void draw();
    };
    void draw();
    return box;
  }

  /**
   * Sharing is being turned on / off for the project of this load (`loads`; -1 = none): turned on twice would make
   * two live copies, turned on while the end of the previous one still runs would lose the lock to it (D-203).
   */
  private sharingStarts = -1;
  private sharingEnds = -1;

  /** The live copy of the open project is being deleted now: its editing isn't handed over until that is done (D-203). */
  get endingSharing(): boolean {
    return this.sharingEnds === this.loads;
  }

  /** Owner: share the open project (creates the temporary live copy in Firestore). */
  async startSharing() {
    if (!cloudConfig && !this.user) return this.explainNoCloud();
    if (!this.user) return void notify('Pro sdílení se nejdřív přihlaste (tlačítko vpravo nahoře).');
    // Saved by a newer EZDraft (#144): not shared from an app that can't write it.
    const blocked = this.host.shareBlocked?.();
    if (blocked) return void notify(blocked);
    // Edited in another window of this device: shared from there (its file keeps the live copy, D-071).
    if (this.host.mayOpenOwn?.() === false) return void notify('Projekt se upravuje v jiném okně – sdílení zapněte tam, nebo úpravy nejdřív převezměte.');
    if (this.info && !this.info.local) return this.openShare();
    if (this.sharingStarts === this.loads) return void notify('Sdílení se právě zapíná – chvíli počkejte.');
    if (this.sharingEnds === this.loads) return void notify('Sdílení se právě ukončuje – chvíli počkejte.');
    // Shared already, its live copy only isn't open (being opened, the network failed): opened, never a second one.
    const share = this.host.project().share;
    if (share && share.owner === this.user.uid) {
      if (this.openings) return void notify('Sdílený projekt se právě otevírá – chvíli počkejte.');
      const at = this.loads;
      const who = this.user.uid;
      await this.reconnect();
      // Another project was opened meanwhile, or another account: never that one shared.
      if (this.loads !== at || this.user?.uid !== who) return;
      if (this.info && !this.info.local) return this.info.pid === share.pid ? this.openShare() : undefined;
      if (this.host.project().share) return;
      // Its live copy is gone (the sharing ended elsewhere): shared anew.
    }
    // Offline the live copy would wait for the connection, with the project held by this window meanwhile.
    // (Only a missing network counts: a server's failure reported before may be over.)
    if (!connectivity.browser) return void notify('Zapnout sdílení jde jen s připojením k internetu.');
    const { loads, accountTurn } = this;
    const user = this.user;
    this.sharingStarts = loads;
    let claimed = false;
    let shared = false;
    const done = waiting('Zapínám sdílení – čekám na server…', 0);
    try {
      const p = this.host.project();
      const req = this.requests;
      const mine = () => this.loads === loads && this.requests === req && this.host.project() === p && this.accountTurn === accountTurn;
      // Only this window edits it from now on, with what the others saved last (D-203) – before the copy is made of it.
      if (!((await this.host.claimShared?.()) ?? true)) {
        if (mine()) void notify('Projekt se upravuje v jiném okně – sdílení zapněte tam, nebo úpravy nejdřív převezměte.');
        return;
      }
      claimed = true;
      if (!mine()) return;
      this.host.refresh?.(); // the last keys typed
      const eng = new SyncEngine();
      eng.seed(p);
      // What is typed until the live copy is open is told apart by it (never a conflict copy).
      const seeded = workPrint(eng.read(p));
      // The project's name (as in the window title and on the Projects page), not the title page's (#566).
      const title = this.host.projectName?.().trim() || p.meta.title.trim() || 'Bez názvu';
      const state = Y.encodeStateAsUpdate(eng.doc);
      const filed = isFile(this.host.locKey());
      const pid = await createCloudProject(user, title, state, filed);
      eng.doc.destroy();
      // The device's copy of it, and what it was made of: also for a window that takes the editing over before it is
      // open here (what was typed meanwhile goes into it).
      const at = mine() ? this.host.locKey() : null;
      if (at) {
        const info: CloudProjectInfo = { id: pid, title, owner: user.uid, ownerName: user.name, ownerEmail: '', link: 'off', updatedAt: Date.now(), people: [], member: null, filed };
        await putDoc({ key: copyKey(user.uid, pid), state }).catch(() => undefined);
        await putDoc({ key: shareKey(user.uid, pid), info: { info, role: 'owner' } }).catch(() => undefined);
        await putDoc({ key: `synced:${pid}`, content: seeded, version: at }).catch(() => undefined);
      }
      // Another project was opened meanwhile: the new live copy belongs to nobody – delete it.
      // (Or the user started opening something else: never cancel that newer opening.)
      // The same when another window took the editing over: its file doesn't know of this copy (D-203).
      const taken = this.host.mayOpenOwn?.() === false || this.host.holdsShared?.() === false;
      if (!mine() || taken) {
        if (mine()) void notify('Sdílení se nezapnulo – úpravy projektu mezitím převzalo jiné okno. Zapněte ho tam.');
        // Back again as the same account, the same project: it is not shared.
        else if (this.accountTurn !== accountTurn && this.user?.uid === user.uid && this.loads === loads) void notify(NOT_SHARED);
        await deleteDocs(copyKey(user.uid, pid), shareKey(user.uid, pid), `synced:${pid}`).catch(() => undefined);
        dropCloudProject(user.uid, pid);
        return;
      }
      shared = true;
      this.loadedPrint = { pid, print: seeded, held: null };
      this.host.setShare({ pid, owner: user.uid });
      // Shared by this account now: its own project (D-204) – one opened from its live copy stays the account's only (#831).
      const only = this.ownCopy && this.copyOwner === user.uid;
      this.setCopyOwner(only ? user.uid : null, only);
      done();
      if (await this.openCloud(pid, true)) this.openShare();
    } catch (e) {
      done(); // not under the message
      if (this.user?.uid === user.uid && (this.accountTurn !== accountTurn || !accountChanged(e))) void notify(shared ? `Sdílení je zapnuté, ale jeho dialog se nepodařilo otevřít.\n${errMsg(e)}` : this.accountTurn === accountTurn ? `Sdílení se nepodařilo zapnout – projekt zůstává nesdílený.\n${errMsg(e)}` : NOT_SHARED);
    } finally {
      done();
      if (this.sharingStarts === loads) this.sharingStarts = -1;
      if (!shared && !this.openings && this.loads === loads && this.rejoinPid) void this.reconnect(true); // still the colleague's
      if (claimed && !shared) this.host.unclaimShared?.();
    }
  }

  /** Owner: end sharing – the live copy is deleted from Firebase, the project stays where it is saved. */
  async stopSharing() {
    const info = this.info;
    if (!info?.pid || info.role !== 'owner') return;
    const { accountTurn } = this;
    const here = holdsHere((t) => this.say(t));
    // Without a file nothing would be left of it but this window (#831): saved first.
    const unfiled = !!this.host.endWithoutFile && !isFile(this.host.locKey());
    const ok = unfiled ? await this.host.endWithoutFile!() : await ask(
      'Ukončit sdílení?\n\nKolegové ztratí přístup a živá kopie projektu se smaže z Firebase. Projekt (včetně jejich dosavadních úprav) zůstane uložený u vás.',
    );
    if (!ok || accountTurn !== this.accountTurn || !here()) return;
    if (unfiled && this.info?.pid !== info.pid) return;
    // Being handed over to another window right now (D-203): that one shares it from now on.
    if (this.host.mayOpenOwn?.() === false) return void notify('Úpravy projektu mezitím převzalo jiné okno – ukončete sdílení tam.');
    const loads = this.loads;
    this.sharingEnds = loads;
    try {
      await this.endSharing(info.pid);
    } finally {
      if (this.sharingEnds === loads) this.sharingEnds = -1;
    }
  }

  private async endSharing(pid: string) {
    const uid = this.user?.uid;
    if (!uid) return;
    const { accountTurn } = this;
    // Another account meanwhile: the server's answers may be about that one, so nothing is concluded from them. The project
    // keeps its share; joined again under its own account, it finds out whether the live copy is gone.
    const changed = (e?: unknown) => {
      const told = this.accountTurn !== accountTurn;
      if (!told && !accountChanged(e)) return false;
      done();
      if (told && this.user?.uid === uid) void this.reconnect();
      return true;
    };
    // The live copy is deleted first: only then are the project's share and the local copy dropped –
    // a failure leaves everything as it was (#60).
    if (!connectivity.browser) return void notify('Ukončit sdílení jde jen s připojením k internetu – živá kopie se musí smazat z Firebase.');
    const WAITS = 'Ukončuji sdílení – čekám na server…';
    let done = waiting(WAITS); // leaving waits for the server too (#597)
    await this.leave().catch((e: unknown) => {
      done();
      throw e;
    });
    if (changed()) return;
    // Run again on request after a part failed (D-191): it finishes what is left. Once the access ended, it
    // stays ended whatever a later attempt reports.
    let ended = false;
    for (;;) {
      try {
        await deleteCloudProject(pid, uid);
        done();
        if (changed()) return;
        break;
      } catch (e) {
        done(); // before what is said or asked now
        if (changed(e)) return;
        ended ||= e instanceof StopSharingError && e.accessEnded;
        if (!ended) {
          void notify(`Sdílení se nepodařilo ukončit – kolegové můžou mít k projektu přístup dál. Zkuste to znovu.\n${errMsg(e)}`);
          void this.reconnect();
          return;
        }
        const again = await ask(
          'Přístup kolegů k projektu skončil, ale sdílenou kopii se nepodařilo úplně smazat z Firebase (třeba kvůli připojení).\n\nZopakovat úklid teď? Jinak ho dokončíte později znovu volbou „Ukončit sdílení“.',
          { ok: 'Zopakovat', cancel: 'Později' },
        ).catch(() => false);
        if (changed()) return;
        if (again && !connectivity.browser) void notify('Jste offline – úklid dokončíte po připojení k internetu znovu volbou „Ukončit sdílení“.');
        if (!again || !connectivity.browser) {
          void this.reconnect();
          return;
        }
        done = waiting(WAITS);
      }
    }
    // Only the project whose sharing ended – another one may have been opened during the deletion (D-033).
    if (this.host.project().share?.pid === pid) this.host.setShare(null);
    this.canvasUnshared(pid);
    await CollabSession.forget(pid, uid);
  }

  // ------------------------------------------------------------------ UI

  private setStatus(s: 'online' | 'offline' | 'error', message?: string, detail?: string) {
    // A newer app writes the shared project (#140): that stays visible whatever else happens (but the safe mode).
    if (this.docTooNew && !this.remoteApplyFailed) {
      s = 'error';
      message = this.newerCopyFailed ? NEWER_SHARED_UNSAVED : NEWER_SHARED;
      detail = undefined;
    }
    this.status = s;
    this.statusMsg = message ?? '';
    this.statusDetail = detail ?? '';
    this.renderStatus();
    // An error of the shared project: said once, until it is online again (#598).
    if (s === 'online') this.errorSaid.reset();
    else if (s === 'error' && this.info) this.errorSaid.tell(this.statusMsg, `Sdílený projekt – chyba: ${this.statusMsg}`);
  }

  /** Edits of the open shared project this device has not sent yet (this account's, #559). */
  private unsentHere = 0;
  /** … because the cloud's daily limit is most likely used up (#649). */
  private limitHere = false;
  private unsentTimer = 0;

  /** Counts them again (shortly after the queue changed; one local query) and shows the status when it changed. */
  private countUnsent() {
    clearTimeout(this.unsentTimer);
    this.unsentTimer = window.setTimeout(async () => {
      const pid = this.info && !this.info.local ? this.info.pid : null;
      // (What a closed window left and nobody has taken over yet waits too, #788.)
      const n = pid ? (await this.unsentFor(pid).catch(() => 0)) + ((await this.session?.tailsWaiting()) ?? 0) : 0;
      if ((this.info && !this.info.local ? this.info.pid : null) !== pid) return;
      const limit = !!pid && n > 0 && syncQueue.refusedAs('yjs', pid) === LIMIT;
      if (n === this.unsentHere && limit === this.limitHere) return;
      this.unsentHere = n;
      this.limitHere = limit;
      this.renderStatus();
    }, 250);
  }

  private renderStatus() {
    this.tellConnecting();
    const el = this.statusEl;
    if (!this.info) {
      const waits = this.ownWaits();
      el.hidden = !waits;
      if (waits) {
        el.textContent = '👥 Sdíleno živě · offline – připojí se samo, až server odpoví';
        el.title = '';
        el.dataset.state = 'offline';
      }
      this.unsentHere = 0;
      this.limitHere = false;
      return;
    }
    const role = this.info.role === 'viewer' || this.session?.noAccess ? 'jen pro čtení' : this.info.role === 'owner' ? 'sdílíte' : 'úpravy';
    const where = this.info.local ? 'Lokální spolupráce' : this.info.role === 'owner' ? 'Sdíleno živě' : `Sdílí ${this.info.ownerName || 'kolega'}`;
    // Connected, but edits of this device still wait (#559): never „synchronizováno“ – the shared project does
    // not have them. Without the right to edit they are seen only here until it is given back.
    const n = this.unsentHere;
    const waits = `${n} ${n === 1 ? 'změna čeká' : n < 5 ? 'změny čekají' : 'změn čeká'} na odeslání`;
    const st =
      this.status === 'online'
        ? n
          ? this.info.role === 'viewer' || this.session?.noAccess
            ? `neodesláno – ${waits} (vidíte ${n === 1 ? 'ji jen vy, odešle' : 'je jen vy, odešlou'} se, až budete mít právo úprav)`
            : waits + (this.limitHere ? ' (nejspíš je vyčerpaný denní limit cloudu)' : '')
          : 'synchronizováno'
        : this.status === 'offline'
          ? 'offline – změny se odešlou po připojení'
          : `chyba: ${this.statusMsg}`;
    el.hidden = false;
    el.textContent = `👥 ${where} · ${role} · ${st}`;
    el.title = this.statusDetail;
    el.dataset.state = this.status === 'online' && this.limitHere ? 'offline' : this.status; // (its warning colour)
  }

  /** Items for the "Soubor" menu. Without the cloud they stay and say why (#668) – a grey item would not. */
  shareMenuItems(): MenuItem[] {
    const owner = this.info?.role === 'owner' && !this.info.local;
    const items: MenuItem[] = [];
    // A Správce manages the people and the link like the owner (D-183, #560).
    if (this.isGuest && this.info?.member === 'admin' && !this.session?.noAccess) items.push({ label: 'Sdílení…', action: () => this.openShare() });
    if (this.isGuest) items.push({ label: 'Odpojit se od sdíleného projektu', action: () => void this.leave() });
    else items.push({ label: owner ? 'Sdílení…' : 'Sdílet s kolegy…', action: () => void this.startSharing() });
    if (owner) items.push({ label: 'Ukončit sdílení', danger: true, action: () => void this.stopSharing() });
    items.push({ label: 'Otevřít sdílený odkaz…', action: () => this.openSharedPrompt() });
    return items;
  }

  private renderAccount() {
    this.emit();
    const el = this.accountEl;
    el.replaceChildren();
    if (!cloudConfig && !this.info?.local) {
      const b = btn('btn', '☁ Cloud');
      b.title = NO_CLOUD;
      b.addEventListener('click', () => this.explainNoCloud());
      el.append(b);
      return;
    }
    if (!this.user) {
      const b = btn('btn', '☁ Přihlásit se');
      b.title = 'Přihlásit se přes Google, nebo e-mailem a heslem';
      b.addEventListener('click', () => void this.signInInteractive());
      el.append(b);
      return;
    }
    const b = menuButton(btn('btn account-btn', ''));
    if (this.user.photo) {
      const img = h('img', 'account-photo');
      img.src = this.user.photo;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      b.append(img);
    }
    b.append(document.createTextNode(this.user.name.split(' ')[0]));
    if (!hasDriveAccess() && !this.user.password) b.append(document.createTextNode(' ⚠'));
    b.setAttribute('aria-label', `Účet ${this.user.name}`);
    b.addEventListener('click', () => {
      const r = b.getBoundingClientRect();
      const items: MenuItem[] = [];
      items.push(...this.accountMenuItems());
      items.push({ label: 'Projekty…', action: () => this.host.openHub() });
      items.push({ separator: true, label: '' }, ...this.shareMenuItems(), { separator: true, label: '' });
      const { uid, email } = this.user!;
      items.push({ label: `Odhlásit (${email})`, action: () => void this.doSignOut(uid) });
      showContextMenu(r.left, r.bottom + 4, items, { opener: b, label: 'Účet' });
    });
    el.append(b);
  }

  /** `same`: the account Drive access is given again to. `was`: the signed-in account the user knows of (null = nobody, D-232). */
  private async doSignIn(same?: string, was = this.user?.uid ?? null) {
    try {
      this.setUser(await signIn(was, !!same));
      this.renderAccount();
      await this.watch();
    } catch (e) {
      if (same && this.user?.uid !== same) return; // never told to another account (D-215)
      if (e instanceof OtherAccountError) await this.watch(); // shown here too, so that it can be signed out
      void notify(e instanceof OtherAccountError ? e.message : `Přihlášení se nezdařilo.\n${errMsg(e)}`);
    }
  }

  /** Signs out the account it was chosen for – never one signed in from another window before it was agreed to (D-225). */
  private async doSignOut(uid = this.user?.uid ?? null) {
    let said = false;
    const other = () => {
      if ((this.user?.uid ?? null) === uid) return false;
      if (this.user && !said) void notify(NOT_SIGNED_OUT); // (none = signed out already)
      return (said = true);
    };
    // Unsent changes of this account wait for it (never sent under another, #63) – said before signing out.
    const mine = uid ? (await db.sync_queue.toArray().catch(() => [] as QueueItem[])).filter((i) => itemForAccount(i, uid)) : [];
    // Versions waiting for Drive (#184) counted apart from the projects' changes.
    if (other()) return;
    const versions = mine.filter((i) => i.kind === 'drive-version').length;
    const unsent = mine.length - versions;
    const parts = [
      unsent ? `${unsent} ${unsent === 1 ? 'změnu, která se ještě neodeslala' : unsent < 5 ? 'změny, které se ještě neodeslaly' : 'změn, které se ještě neodeslaly'}` : '',
      versions ? `${versions} ${versions === 1 ? 'verzi, která se ještě neuložila' : versions < 5 ? 'verze, které se ještě neuložily' : 'verzí, které se ještě neuložily'} na Google Disk` : '',
    ].filter(Boolean);
    // Never `ask`: in the browser window.confirm stops the whole window, which then doesn't know of another account (D-225).
    if (parts.length) {
      const one = mine.length === 1;
      const text = `Máte ${parts.join(' a ')}.\n\n${one ? 'Zůstane' : 'Zůstanou'} v tomto zařízení a ${one ? 'odešle' : 'odešlou'} se, až se tímto účtem znovu přihlásíte.`;
      const yes = await chooseAction('Odhlásit se?', text, [{ value: 'out', label: 'Odhlásit se' }], 'Zrušit', this.accountEnd.signal);
      if (!yes) return void other();
    }
    this.signingOut = true; // (the window isn't closed meanwhile: the account would stay signed in)
    const may = (await this.host.beforeSignOut?.(this.accountEnd.signal).finally(() => (this.signingOut = false))) ?? true;
    this.signingOut = false;
    if (!may) return void other();
    if (other()) return;
    // Nothing is written meanwhile into what will be closed, and the window stays open until it is done.
    let uncover: (() => void) | null = null;
    const cover = (on: boolean) => {
      uncover?.();
      uncover = on ? waitingModal('Odhlašuji…') : null;
      this.signingOut = on;
    };
    const seen = async () => {
      cover(true);
      for (let i = 0; i < 3; i++) {
        const from = Date.now();
        await new Promise((r) => setTimeout(r, ACCOUNT_SEEN_MS));
        if (Date.now() - from < 1.5 * ACCOUNT_SEEN_MS) break; // longer = the window stood still (a message), Firebase too
      }
      cover(false); // a question may follow
    };
    await seen();
    if (other()) return;
    // A colleague's project open: closed, its work kept for this account (D-204).
    const owner = this.copyOwner;
    let told: (() => void) | null = null;
    if (owner) {
      const from = Date.now();
      const still = async () => {
        if (Date.now() - from > ASKED_MS) await seen(); // the Bible asked (window.confirm)
        return !other();
      };
      if (!((await this.host.mayCloseShared?.(owner, () => this.storeShown(), still)) ?? true)) return void other();
      if (other()) return;
    }
    let out: boolean;
    cover(true);
    try {
      if (owner) told = await this.closeShared();
      else await this.leave(); // (offline it waits for the server a moment)
      // Firebase may know of another account a moment before the app is told.
      out = await signOutUser(uid).catch(() => true);
    } finally {
      cover(false);
    }
    if (!out) {
      told?.();
      return void notify(NOT_SIGNED_OUT);
    }
    if (!this.user || this.user.uid === uid) this.setUser(null); // (another one signed in right after: it stays)
    this.host.stateChanged();
    this.renderAccount();
    told?.();
  }

  private open(build: (form: HTMLFormElement) => void) {
    this.stopShareWatch(); // whatever the dialog showed is replaced
    this.dlgOf = this.dlgWatch = this.titleView = null;
    const form = h('form');
    form.method = 'dialog';
    build(form);
    // Named by its heading, whose words may change while it is open (a shared project renamed); a heading that has
    // more to say (`aria-label`) says that itself as it gets the focus.
    const head = form.querySelector('h2');
    if (head) head.id = 'cloud-dlg-title';
    if (head && !head.hasAttribute('aria-label')) {
      this.dlg.setAttribute('aria-labelledby', head.id);
      this.dlg.removeAttribute('aria-label');
    } else {
      this.dlg.setAttribute('aria-label', head?.textContent || 'Účet a sdílení');
      this.dlg.removeAttribute('aria-labelledby');
    }
    // One without a field is a message („Zkontrolujte e-mail“): its text is read, the focus is on a button.
    describeDialog(this.dlg, form.querySelector('input, textarea, select') ? [] : form.querySelectorAll(':scope > p'));
    this.dlg.replaceChildren(form);
    if (!this.dlg.open) openModal(this.dlg);
  }

  /** A build without the cloud (#668): what it can't do and that nothing is lost. */
  explainNoCloud() {
    this.open((f) => {
      f.append(
        h('h2', '', 'Verze bez cloudu'),
        h('p', '', NO_CLOUD),
      );
      // For developers only: gone from a build.
      if (import.meta.env.DEV) f.append(h('p', 'muted small', 'Vývojový server: cloud se zapne doplněním Firebase a Google OAuth do .env.local. Postup je v README v části „Cloud a spolupráce“.'));
      const actions = h('div', 'dlg-actions');
      const ok = h('button', 'btn primary', 'Rozumím');
      ok.value = 'close';
      actions.append(ok);
      f.append(actions);
    });
  }

  openSharedPrompt() {
    if (!cloudConfig && !this.user) return this.explainNoCloud();
    if (!this.user) return void notify('Pro otevření sdíleného projektu se nejdřív přihlaste (tlačítko vpravo nahoře).');
    this.open((f) => {
      f.append(h('h2', '', 'Otevřít sdílený projekt'));
      const input = h('input');
      input.placeholder = 'aidraft://project/…';
      input.setAttribute('aria-label', 'Odkaz na projekt');
      const label = h('label', '', 'Odkaz, který vám poslal kolega');
      label.append(input);
      f.append(label);
      const actions = h('div', 'dlg-actions');
      const cancel = h('button', 'btn', 'Zrušit');
      cancel.type = 'button'; // Enter in the link field must not cancel (it is the first button)
      cancel.value = 'cancel';
      cancel.addEventListener('click', () => this.dlg.close());
      const go = btn('btn primary', 'Otevřít');
      go.addEventListener('click', () => {
        const pid = parseShareLink(input.value);
        if (!pid) return input.focus();
        this.dlg.close();
        void (this.host.openShared ? this.host.openShared(pid) : this.openCloud(pid));
      });
      // Enter in the link field opens it (both buttons are plain buttons).
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing) return;
        e.preventDefault();
        go.click();
      });
      actions.append(cancel, go);
      f.append(actions);
      setTimeout(() => input.focus());
    });
  }

  /** Ends following the server's sharing state – while the sharing dialog is open (#588). */
  private shareWatch: (() => void) | null = null;

  private stopShareWatch() {
    const stop = this.shareWatch;
    this.shareWatch = null;
    stop?.();
  }

  /** The sharing dialog, if open, is closed. */
  private closeShare() {
    if (!this.shareWatch) return;
    this.stopShareWatch();
    if (this.dlg.open) this.dlg.close();
  }

  /**
   * The open dialog follows the link and the people on the server (#588). Not known: still loading, offline
   * (said at once when the device knows it, or when the server didn't answer in time), refused. Back online
   * without an answer since: asked again. `manage` = what the dialog was built for: made a Správce or no longer
   * one, it is built anew.
   */
  private followShare(info: SessionInfo, manage: boolean, link: LiveView<LinkAccess> | null, people: PeopleSink) {
    const pid = info.pid!;
    const known = { link: !link, team: false };
    let stop = () => {};
    let slow = 0;
    const unknown = (part: 'link' | 'team', why: 'loading' | 'offline' | 'denied' | 'gone' | 'error') => {
      known[part] = false;
      if (part === 'team') people.unknown(why);
      else link?.unknown(why);
    };
    const missing = (why: 'loading' | 'offline') => {
      if (!known.link) unknown('link', why);
      if (!known.team) unknown('team', why);
    };
    const start = () => {
      stop();
      clearTimeout(slow);
      missing(connectivity.up('firebase') ? 'loading' : 'offline');
      const refused = new Set<string>();
      stop = watchSharing(pid, {
        link: link
          ? (v) => {
              known.link = true;
              link.show(v);
            }
          : undefined,
        team: (t) => {
          if (info.role !== 'owner') {
            info.member = memberRole(t, this.user ?? {});
            if (!info.member) {
              refused.add('link').add('team');
              if (link) unknown('link', 'denied');
              return unknown('team', 'denied');
            }
            if ((info.member === 'admin') !== manage)
              return this.openShare(manage ? 'Už nejste správce projektu – sdílení teď jen vidíte.' : 'Jste správce projektu – sdílení teď můžete měnit.');
          }
          known.team = true;
          people.show(readPeople(t));
        },
        unread: (part, why) => {
          if (why !== 'offline') refused.add(part);
          unknown(part, why);
        },
      });
      slow = window.setTimeout(() => {
        for (const part of ['link', 'team'] as const) if (!known[part] && !refused.has(part)) unknown(part, 'offline');
      }, SHARE_WAIT_MS);
    };
    const off = connectivity.onChange('firebase', (on) => {
      if (on) {
        if (!known.link || !known.team) start();
      } else {
        if (link) unknown('link', 'offline');
        unknown('team', 'offline');
      }
    });
    this.shareWatch = () => {
      off();
      clearTimeout(slow);
      stop();
    };
    start();
  }

  /** `note`: why the open dialog was built anew (said, the focus on its heading). */
  openShare(note = '') {
    const info = this.info;
    if (!info || !info.pid) return;
    // Built first, followed once shown (`open` ends what the dialog followed before).
    let follow = () => {};
    this.open((f) => {
      const head = h('h2', '', `Sdílet „${info.title}“`);
      f.append(head);
      if (note) {
        f.append(h('p', 'muted small', note));
        head.tabIndex = -1;
        head.setAttribute('aria-label', `Sdílet „${info.title}“. ${note}`);
        follow = () => head.focus();
      }
      const link = h('input', 'share-link');
      link.readOnly = true;
      link.value = shareLink(info.pid!);
      const copy = btn('btn', 'Kopírovat');
      copy.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(link.value);
          copy.textContent = 'Zkopírováno ✓';
        } catch {
          link.select();
          document.execCommand('copy');
        }
      });
      const row = h('div', 'share-row');
      row.append(link, copy);
      f.append(row);

      // The link: the owner and a Správce (D-183) set it.
      const manage = info.role === 'owner' || info.member === 'admin';
      this.titleView = () => {
        const h2 = `Sdílet „${info.title}“`;
        if (head.textContent === h2) return;
        head.textContent = h2;
        head.removeAttribute('aria-label');
        this.dlg.setAttribute('aria-labelledby', head.id);
        this.dlg.removeAttribute('aria-label');
      };
      if (manage) head.after(this.titleSection(info, head));
      // Failed after the dialog closed: said only to the account that did it.
      const { accountTurn } = this;
      const uid = this.user?.uid;
      const unseen = (m: string) => {
        if (this.user?.uid === uid) void notify(this.accountTurn === accountTurn ? m : new AccountChangedError().message);
      };
      const linkView = manage ? linkSection((v) => chooseLink(info.pid!, v), unseen) : null;
      if (linkView) {
        f.append(linkView.el);
        if (info.role === 'owner') f.append(
          h(
            'p',
            'muted small',
            'Projekt zůstává uložený u vás (v počítači nebo na vašem Google Disku); po dobu sdílení existuje jeho živá kopie ve Firebase. Kolega otevře odkaz přes Soubor → „Otevřít sdílený odkaz…“.',
          ),
        );
      } else {
        f.append(h('p', 'muted', `Máte právo: ${info.role === 'viewer' ? 'pouze číst' : 'upravovat'}.`));
      }
      // People by e-mail (D-183): managed by the owner and a Správce, seen by the others.
      if (manage || info.member) {
        const pid = info.pid!;
        const user = this.user;
        f.append(
          peopleSection({
            people: null,
            manage,
            ownEmails: user?.email ? [user.email] : [],
            calls: {
              // (Asked for later than the click: the people of another project are read first.)
              update: async (change, resend) => {
                if (this.accountTurn !== accountTurn) throw new AccountChangedError();
                return updatePeople(pid, change, verifiedEmail(user), resend);
              },
              mail: (email) => openMail(inviteMail(email, info.title)),
              otherProjects: async () => {
                if (!user) return [];
                const all = (await listCloudProjects(user)).filter((p) => p.id !== pid && (p.owner === user.uid || p.member === 'admin'));
                // The owner's own teams are not in the list (it reads only the teams with the account's e-mail).
                return Promise.all(all.map(async (p) => (p.owner === user.uid ? { ...p, people: readPeople(await readTeam(p.id, true)) } : p)));
              },
              peopleOf: (id) => readTeam(id, true, true).then(readPeople),
            },
            unseen,
            live: (sink) => {
              const focus = follow;
              follow = () => {
                focus();
                this.followShare(info, manage, linkView, sink);
              };
            },
          }),
        );
      }
      const people = this.session?.peers ?? [];
      f.append(h('h3', '', `Právě v dokumentu (${people.length + 1})`));
      const list = h('div', 'share-people');
      list.append(h('div', '', `• ${this.me().name} (vy)`));
      for (const p of people) list.append(h('div', '', `• ${p.name}`));
      f.append(list);
      const actions = h('div', 'dlg-actions');
      if (info.role === 'owner') {
        const stop = btn('btn danger', 'Ukončit sdílení');
        stop.addEventListener('click', () => void this.stopSharing());
        actions.append(stop, h('span', 'spacer'));
      }
      const close = h('button', 'btn primary', 'Hotovo');
      close.value = 'close';
      actions.append(close);
      f.append(actions);
    });
    follow();
  }
}
