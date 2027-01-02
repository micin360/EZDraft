/**
 * Where the open project lives and how it is saved – local-first.
 *
 * Every project has ONE location and is saved there automatically (autosave a moment after each
 * change, Ctrl+S immediately):
 *  - local (default):  Documents/AIDraft/<Name>/<Name>.aidraft.json – written directly (no network)
 *  - Google Drive:     AIDraft/<Name>/<Name>.aidraft.json – written to the local database first
 *                      (opens offline), then delivered through the `sync_queue` outbox
 *  - memory:           not saved anywhere yet (plain browser / a colleague's shared project)
 *
 * Versioning & conflicts: every save stamps `rev { updatedAt, version }`. The last content that was
 * in sync with the file / Drive is kept as "base" together with its version (file mtime / Drive
 * version). When the file was changed elsewhere in the meantime, the three versions are merged
 * (merge3, CRDT) instead of one silently overwriting the other.
 */
import { MergeConflict, normalizeConflicts, normalizeProject, Project } from './types';
import { confirmPathSize, isTauri, notify } from './fileio';
import {
  createDriveProject,
  type CreateReuse,
  type DriveIds,
  DRIVE_FULL_MSG,
  DRIVE_KEEP_IDS_REASONS,
  DRIVE_NEAR_MAX,
  DRIVE_READ_MAX,
  utf8Bytes,
  DriveError,
  DriveGone,
  DriveMoved,
  drivePlace,
  DriveTooLarge,
  driveFileState,
  driveFileVersion,
  driveLasting,
  type DriveLasting,
  type DriveRevision,
  driveRevisions,
  type DriveState,
  PROJECT_EXT,
  readDriveContent,
  readDriveProject,
  readDriveRevision,
  renameDriveProject,
  updateDriveProject,
} from './cloud/drive';
import { DriveAuthError } from './cloud/auth';
import { readPrint, workPrint } from './cloud/ownersync';
import { heldNow, type Held } from './cloud/heldstate';
import { authorTag, formatDate } from './identity';
import { currentAccount, db, deleteDocs, deviceId, driveBaseKey, driveCacheKey, driveItem, getDoc, keysWithPrefix, legacyDriveBaseKey, legacyDriveCacheKey, legacyDriveClaimKey, legacyOwner, onAccountChange, putDoc, requestPersistence, updateDoc } from './local/db';
import { NotReady, Refused, SyncQueue, syncQueue } from './local/syncqueue';
import type { QueueItem } from './local/db';
import { connectivity, isNetworkError } from './local/connectivity';
import { putImageCopies } from './local/devicecopies';
import { dropHistory, freeHistory, pushHistory, readHistory, sweepHistory, type Known as KnownVersion } from './local/drivehistory';
import { comesWith, contains, contentId, MAX_ANC, covers, joinSeen, named, type Line, type Lineage, lineageOf, type Marks, nextN, overwritten, parseMarks, readLine, type Seen, type Slot, writeMarks, writerId } from './local/drivelineage';
import { moveDone, moveKey, movesAt, placeTaken, readMoves, sameLine, surely, writeMoves, type Move } from './local/moves';
import { IoBusy, localLockKey, type MovedTo, type ProjectLocks } from './local/projectlock';
import { localRename, localWrite, outcomeError, type DamagedToken, type Expect } from './local/localfile';
import { errText, FileForbidden, FORBIDDEN_MSG, FORBIDDEN_NO_GATE_MSG, isForbidden, pickFolderChecked, tauriFolderIO } from './local/access';
import { APP_LEVEL, copyRev, droppedParts, follows, levelOf, LV_NARROW_MARKERS, NewerVersion, nextRev, olderSaved, savedSince, stampOf, tooNewJson, writeLevelOf, type CanvasPart } from './caps';
import { laterBranchLink, merge3, mergeNotice, sameContent, sameExceptRev, sameShared, sameWork, type MergeReport, type NoticeDetail } from './local/merge';
import { BIG_TEXT, breathOver, contentHash, hashAhead, utf8Of } from './bigtext';
import { projectJson, sameContentExceptRev } from './projecttext';
import { addConflicts, copyConflictId, closeOverwritten, copySentence, fileCopyConflict, overwrittenConflict, OVERWRITTEN_WHERE, unionConflicts, unseenCopies, valueHash, type SeenCopies } from './conflicts';
import { imageKey } from './scriptimages';
import { decodeText } from './textdecode';

export type Location =
  | { kind: 'local'; dir: string; file: string }
  | { kind: 'drive'; fileId: string; folderId: string | null }
  | { kind: 'memory' };

/** Where the Hub / Ctrl+N creates a project: Documents, a chosen network folder, or Google Drive. */
export type NewProjectTarget = 'local' | 'network' | 'drive';

export interface LocalProject {
  name: string;
  dir: string;
  file: string;
  modified: number;
}

export interface StoreHost {
  project(): Project;
  /** Name / location / save state changed (window title, status bar, Hub). */
  changed(): void;
  /** The saved revision stamp (kept in the open project). */
  setRev(rev: NonNullable<Project['rev']>): void;
  /** The lowest app level that may write the project shown (D-099, `rev.rw`); none = 1. */
  writeLevel?(): number;
  /** A newer app's version found where a project is saved (#144, `rw` = its write level if known): its card on the start page is marked. */
  newerSeen?(key: string, rw?: number): void;
  /**
   * The file was changed elsewhere and has been merged: `merged` = result for the `snapshot`
   * that was being saved. The host merges in whatever was typed since and shows it; it returns how
   * many new conflicts that second merge found (and stores what they keep on the device only).
   */
  applyMerged(snapshot: Project, merged: Project): MergeReport | void;
  /** Shows the message after a merge (D-064: a bar that stays); without it a dialog. `copies`: conflict copies it names (#29). */
  mergeNotice?(text: string, conflicts: number, copies?: number): void;
  /**
   * Keeps a whole version as its own project (a conflict copy); false = could not. Its name and the
   * content written: the copy is recorded in the project's conflict list (#29). `error`: not kept, why
   * (told by the store, once while it keeps failing – #118).
   */
  saveConflictCopy?(p: Project, why?: string): Promise<boolean | { name: string; content: string } | { error: string }>;
  /**
   * The project file is damaged (#27). `offer`: a good earlier version of it is known here (this window
   * or the device read / wrote it) – the user may replace it (`store.replaceDamaged`); otherwise only
   * Save as. Called once per damaged content, never under a lock.
   */
  fileDamaged?(d: FileDamaged, offer: boolean): void;
  /** The location now holds `content`, written by this device (F6b: the owner's file followed the shared project). */
  fileWritten?(loc: string, content: string): void;
  /** Editing went to another window: end what belongs to the editing window (its live session) before it may start (D-071). */
  afterHandOver?(): Promise<void>;
  /** The lock of the project returned to after a failed opening is this window's again: its live copy may be joined. */
  editingBack?(): void;
  /** The project lock changed (D-071): read-only, editing again, taken over by another window … */
  lockChanged?(): void;
  /**
   * Another window asks to take editing over (D-071): get ready (the typed text into the project) and
   * return null, or say why not (e.g. a Bible entry being edited) – then nothing changes here.
   */
  prepareHandOver?(): string | null;
  /** Another window renamed the local project (issue #52): this window follows it to the new path. */
  locationMoved?(name: string): void;
  /**
   * The project was renamed (also when the app ended in the middle of it, #822): what the device keeps by the place
   * `from` belongs to the project now at `to` (null = not known where: only what a new project there must not have ends).
   */
  placeMoved?(from: string, to: string | null): void | Promise<void>;
  /** Another window discarded the unsent changes of the project shown here (#78): it is an unsaved project now. */
  droppedElsewhere?(): void;
  /**
   * A merge with Drive could not be shown (applyMerged threw, D-096): the project shown is detached – an
   * unsaved project now; the merged version goes to Drive. Tell the user (open it again / Save as).
   * `differs`: what the window shows has work the merged version lacks (typed since its snapshot) – or
   * it can't be told; opening it again from Drive would drop that.
   */
  mergeFailed?(fileId: string, differs: boolean): void;
  /**
   * Saving the local file failed only because access to it is missing (outside the permitted folders,
   * not confirmed in this run, #115): ask the user once (never under a lock). True = reachable now.
   * `auto`: saving asks (a path declined in this run is not asked for again); false = the user's Ctrl+S.
   */
  accessNeeded?(dir: string, file: string, auto: boolean): Promise<boolean>;
  /** The open project has got a new file of its own there, however it was saved (#848). */
  madeFile?(path: string): Promise<void>;
}

/**
 * The project's lock in this window (D-071): none (not on Drive / no locks), own, being handed over,
 * another window edits, nobody edits, or held but the project not loaded under it yet ('taking' –
 * what is shown may be older than what the other window saved: never written).
 */
export type LockState = 'none' | 'own' | 'handing' | 'elsewhere' | 'free' | 'taking';

/** Why a read-only window refuses a change. */
export const LOCKED_MSG = 'Projekt se upravuje v jiném okně – nejdřív převezměte úpravy.';
/** Why the open project's own work was kept as a copy (#128). */
/** Why the unsaved work of a window whose editing was forced away is kept as a copy (#53). */
export const LOST_COPY_WHY = 'Úpravy převzalo jiné okno, takže se vaše poslední změny do projektu neuložily.';
const LOST_UNSAVED = 'úpravy převzalo jiné okno a vaše neuložené změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako';
/** The device row with a Drive project's lock generation (#53): a forced take-over writes a new one. */
export const lockGenKey = (key: string) => `lockgen:${key}`;
export const NEWER_COPY_WHY = 'Soubor projektu mezitím uložila novější verze EZDraftu, takže se do něj vaše verze nezapsala.';
/** A newer EZDraft wrote the project (#128): read-only here. */
export const NEWER_MSG = 'Projekt uložila novější verze EZDraftu – tady ho jde jen číst. Aktualizujte EZDraft.';

export interface StoreOptions {
  /** Project lock between windows (D-071); none = every window edits (as before). */
  locks?: ProjectLocks | null;
  /** The outbox (tests: one per window). */
  queue?: SyncQueue;
  /** How long a local file waits for another window's write (ms; tests shorten it). */
  localIoWaitMs?: number;
  /** How long opening a Drive project waits for a delivery of it (ms; tests shorten it, D-082). */
  driveIoWaitMs?: number;
  /** How long the start waits for a delivery before it shows the project from the device (ms; D-242). */
  startIoWaitMs?: number;
  /** How long after the last save Drive is asked once whether it still has it (ms; D-230). */
  verifyMs?: number;
}

/** A version on Google Drive newer than what is shown (#828, D-272). */
export interface DriveNews {
  /** Which one (`drivePlace`). */
  place: string;
  /** When it was saved (0 = not known). */
  at: number;
  /** This window has work that isn't on Drive yet. */
  unsent: boolean;
}
/** Where the content shown is on Drive; what isn't known is left out. */
type ShownPlace = { version?: string; rev?: string; h?: string; /** What this window saved after that (the window that took editing over sends it). */ saved?: string };
/** Told as the save does it (`unchanged` in deliverDriveRound): by the revision, else the version, else what its writer marked on it. */
function newerThan(pos: DrivePos, shown: ShownPlace): boolean {
  const head = pos.marks?.head?.h;
  if (pos.rev && shown.rev && pos.rev === shown.rev) return false;
  if (head && shown.saved === head && shown.h !== head) return false;
  if (pos.rev && shown.rev) return true;
  if (pos.version && shown.version && pos.version === shown.version) return false;
  if (head && (shown.h || shown.saved)) return head !== shown.h && head !== shown.saved;
  return !!pos.version && !!shown.version;
}
/** Tries of „Načíst“ while the project keeps being saved here meanwhile. */
const LOAD_ROUNDS = 3;

/** A project opened by the start of the window (D-242). */
export interface StartOpen {
  /** Its folder on Drive as the backup knows it. */
  folderId?: string | null;
  /** Another window is sending the project and it can't be shown yet. */
  sending(): void;
  /** The waiting is over: it is being read. */
  reading?(): void;
  /** Another project was opened instead: it is waited for no more (its edit lock is free at once). */
  left: AbortSignal;
}

const AUTOSAVE_DELAY = 1500;

/** The start of a name, at most `n` UTF-16 units – never half of a character (an emoji cut in two). */
export function cutName(s: string, n: number): string {
  return s.slice(0, n).replace(/[\uD800-\uDBFF]$/, '');
}

/** A name usable as a folder / file name on Windows, macOS and Drive. */
export function sanitizeName(s: string): string {
  return (
    cutName(
      s
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      120,
    )
      // After cutting: a name never ends in a dot or a space (Windows).
      .replace(/[. ]+$/, '') || 'Bez názvu'
  );
}

export const projectNameFromFile = (file: string) =>
  file.replace(/\.aidraft\.json$/i, '').replace(/\.(json|fountain|txt|cau)$/i, '') || 'Bez názvu';

/** Is the file named as the folder it is in, as the app makes them? (Letter case aside.) */
/** `localLockKey` of a location key `local:<folder>/<file>`. */
const lockKeyOf = (key: string) => localLockKey(key.slice('local:'.length, key.lastIndexOf('/')), key.slice(key.lastIndexOf('/') + 1));
const namedAsFolder = (l: { dir: string; file: string }) =>
  (l.dir.split(/[\\/]/).filter(Boolean).pop() ?? '').toLowerCase() + PROJECT_EXT === l.file.toLowerCase();

/** Opening this file binds the store to it (`openLocal`); other files (Fountain, text) are imports. */
export const opensAsProjectFile = (file: string) => /\.json$/i.test(file);

/** A screenplay file's text by its bytes: UTF-8, UTF-16 or Windows-1250, as Importovat scénář… reads it (#509). */
export async function readScriptText(path: string): Promise<string> {
  const { readFile } = await import('@tauri-apps/plugin-fs');
  return decodeText(await readFile(path));
}

/** Where the open project is bound and the state of its saving – taken before opening another one. */
/** A Bible entry edited while another window starts sharing the file: looked again after this long (D-203). */
const JOIN_RETRY_MS = 1000;
/** Turning sharing on: how long the other windows with the file have to save what was typed there (D-203). */
const JOIN_WAIT_MS = 400;

/** Another window forced editing of a shared local file away (#53, D-203): nothing is written. */
class LockGone extends Error {
  constructor(readonly key: string) {
    super('úpravy převzalo jiné okno');
  }
}

export interface StoreSnapshot {
  loc: Location;
  /** The account a Drive project was opened under (D-080). */
  driveAccount?: string | null;
  /** The project was edited here (its lock held, its content loaded under it – D-071). */
  ownLock?: boolean;
  /** The edit lock of a shared project's local file (D-203). */
  sharedKey?: string | null;
  name: string;
  pending: boolean;
  savedAt: number;
  error: string | null;
  /** The version of the file a restored backup was made from (#490). */
  restoredBase?: { lk: string; mark: string; had: { content: string; version: string } | undefined } | null;
  /** Its file is gone, nothing else is unsaved (`goneUnchanged`): the changes counted then. */
  goneAt?: number;
}

// A raw file system error in Czech (#485).
const errMsg = errText;
const parse = (s: string) => normalizeProject(JSON.parse(s));

async function fsMtime(path: string): Promise<string> {
  const { stat } = await import('@tauri-apps/plugin-fs');
  return String((await stat(path)).mtime?.getTime() ?? 0);
}

/** The Drive calls of a snapshot upload (replaceable in tests – no network there). */
export interface DriveIO {
  version(id: string): Promise<string>;
  read(id: string): Promise<string>;
  /** `props`: the marks written with the content (D-230); `pos`: the file's place they are made for (an interrupted upload goes on only there, #654). */
  upload(id: string, content: string, props?: Record<string, string | null>, pos?: string): Promise<{ version?: string; headRevisionId?: string; appProperties?: Record<string, string> }>;
  /** The version with the marks of the last writers (D-230); none = a Drive without them (nothing told about overwriting). */
  state?(id: string): Promise<DriveState>;
  /** The file's earlier contents Drive keeps, and one of them. */
  revisions?(id: string): Promise<DriveRevision[]>;
  revision?(id: string, rev: string): Promise<string>;
  /** Opening a project (file metadata, content, folder). */
  open?(id: string): Promise<{ file: { name: string; modifiedTime: string; version?: string; headRevisionId?: string; appProperties?: Record<string, string> }; content: string; folderId: string | null }>;
  /** A new project next to the others (the conflict copy); `tag` makes a retry find an earlier attempt's copy (D-082). */
  copy?(name: string, content: string, tag?: string, reuse?: CreateReuse): Promise<unknown>;
  /** A new Drive project (createDrive); `reuse` takes over what an unfinished earlier attempt made (D-082). */
  create?(name: string, content: string, tag?: string, reuse?: CreateReuse): Promise<{ file: { id: string; version?: string; headRevisionId?: string }; folderId: string; name: string }>;
}
const DRIVE_IO: DriveIO = {
  version: driveFileVersion,
  state: driveFileState,
  revisions: driveRevisions,
  revision: readDriveRevision,
  read: readDriveContent,
  upload: updateDriveProject,
  open: readDriveProject,
  copy: createDriveProject,
  create: createDriveProject,
};

/**
 * Uploads a Drive project's snapshot; when Drive has a version this device hasn't merged yet, the
 * two are merged first (`onMerged` shows it). The merge is recorded atomically before uploading:
 * base = the remote version merged with, the device copy and a queued snapshot = the merged
 * content. So a failed upload is retried with the merged content and never merged again
 * (duplicated text), and never retried with the content from before the merge (that would
 * overwrite the remote changes) – D-037, K0.
 *
 * Drive v3 has no conditional update (D-082): the version is read again right before uploading;
 * changed meanwhile (another device wrote) = merged again in the same run (at most DRIVE_ROUNDS).
 * A write during the upload itself is told by the marks both leave on the file (D-230): what was
 * overwritten is taken from Drive's revisions, merged in and uploaded – only then is the save delivered.
 *
 * Nothing is uploaded that the outbox doesn't have (D-244): a crash, another write or a window that shows the project
 * from the device (D-242) would go on from the version before it – and save over it. What the device can't keep
 * isn't sent (DeviceFull): Drive stays as the other device left it.
 */
export async function deliverDriveSnapshot(
  fileId: string,
  content: string,
  io: DriveIO,
  onMerged?: (snapshot: Project, merged: Project, report?: MergeReport, recorded?: string) => void,
  acc?: DriveAcc,
): Promise<void> {
  const a = acc ?? (await accountFor(fileId));
  const queued: number[] = [];
  let snapshot = content;
  for (let round = 0; round < DRIVE_ROUNDS; round++) {
    const r = await deliverDriveRound(fileId, snapshot, io, a, onMerged);
    queued.push(...r.queued);
    if (r.done) {
      // The merged snapshots queued for a retry are delivered now, and with them the older ones they contain (at once: an
      // older one left alone would be the newest for a moment – another window's save would go over the merge, D-242).
      if (queued.length) {
        const last = Math.max(...queued);
        await db
          .transaction('rw', db.sync_queue, async () => {
            await db.sync_queue.bulkDelete((await driveQueued(fileId, a)).map((i) => i.seq!).filter((seq) => seq <= last));
          })
          .catch(() => undefined);
      }
      await repairDriveCopy(fileId, content, r.upload, a);
      return;
    }
    // Recorded (K0): the next round merges what was queued against the newer version.
    snapshot = r.next;
  }
  throw new Error('Projekt na Google Disku se pořád mění – odešle se o chvíli později.');
}

/** How long opening a Drive project waits for a delivery of it (another window) to finish. */
const DRIVE_IO_WAIT_MS = 60_000;
/** … and the start of a window, before it shows the project from the device (D-242). */
const START_IO_WAIT_MS = 1_000;

/** An unfinished creation of a Drive project (its generated IDs), per account; reused for a day. */
const drivePendingKey = (uid: string) => `pending:drive:${uid}`;
const PENDING_CREATE_MS = 24 * 3600_000;
const PENDING_BLOCKS = 200;
/** Block IDs filled in for a file without them (normalizeProject: block~0, block~1 …) – the same in any such project. */
const FILLED_ID = /^block~\d+$/;
/**
 * Drive refused for good (not a rate limit, nor a full Drive – #185): the same IDs would fail again.
 * Drive's reason decides; without one, its message.
 */
const lastingRefusal = (e: { status: number; message: string; reason?: string }) =>
  !DRIVE_KEEP_IDS_REASONS.has(e.reason ?? '') && ([400, 404, 409].includes(e.status) || (e.status === 403 && !/rate|limit|quota/i.test(e.message)));
function parsePending(row: { content?: string } | undefined): { name: string; ids: DriveIds; at: number; sums: string[]; blocks: string[] } | null {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  try {
    const p = row?.content ? (JSON.parse(row.content) as { name?: unknown; ids?: { folder?: unknown; file?: unknown }; at?: unknown; sums?: unknown; blocks?: unknown }) : null;
    return p && typeof p.name === 'string' && typeof p.at === 'number' && typeof p.ids?.folder === 'string' && typeof p.ids.file === 'string'
      ? { name: p.name, ids: { folder: p.ids.folder, file: p.ids.file }, at: p.at, sums: strings(p.sums), blocks: strings(p.blocks) }
      : null;
  } catch {
    return null;
  }
}
/** Merge rounds of one delivery while Drive keeps changing between the merge and the upload. */
const DRIVE_ROUNDS = 5;

/** How to get the last good version back (#78). */
export const DRIVE_RESTORE_HINT =
  'Poslední nepoškozenou verzi obnovíte na drive.google.com: u souboru zvolte Informace o souboru → Spravovat verze, nejnovější nepoškozenou verzi stáhněte a nahrajte zpět („Nahrát novou verzi“). Nebo projekt uložte jinam přes Soubor → Uložit jako.';
/** A delivery to a damaged Drive file is tried again after this long (only its version is read meanwhile). */
const DRIVE_DAMAGED_RETRY_MS = 5 * 60_000;

/**
 * The Drive file holds no project (cut short, emptied, another program's content – #78): nothing on
 * the device is replaced by it and it is never replaced automatically – unsent changes wait.
 */
export class DriveDamaged extends Refused {
  /** `other`: opened, and it is readable JSON of something else (#659). */
  constructor(when: 'open' | 'other' | 'deliver') {
    super(
      when === 'open'
        ? `Soubor projektu na Google Disku není platný projekt (je poškozený, useknutý nebo prázdný). Projekt se neotevřel a verze v tomto zařízení zůstala beze změny. ${DRIVE_RESTORE_HINT}`
        : when === 'other'
          ? `Soubor na Google Disku jde přečíst, ale není platný projekt EZDraftu (nejspíš ho přepsal jiný program). Projekt se neotevřel a verze v tomto zařízení zůstala beze změny. ${DRIVE_RESTORE_HINT}`
          : `Soubor projektu na Google Disku není platný projekt (je poškozený, prázdný, nebo ho přepsal jiný program) – nic se do něj nezapisuje, změny zůstávají v tomto zařízení. ${DRIVE_RESTORE_HINT}`,
      DRIVE_DAMAGED_RETRY_MS,
      'soubor na Google Disku je poškozený – změny čekají v zařízení',
    );
  }
}

/** A delivery while the account's Drive is full is tried again after this long (or at once with „Zkusit znovu“). */
const DRIVE_FULL_RETRY_MS = 30 * 60_000;

/**
 * The account's Google Drive is full (#185): nothing more is sent until there is room – the changes
 * stay on the device (in the outbox), tried again every half hour, never dropped.
 */
export class DriveFull extends Refused {
  constructor() {
    super(
      `${DRIVE_FULL_MSG} Změny zůstávají uložené v tomto zařízení a odešlou se, až bude na Disku místo.`,
      DRIVE_FULL_RETRY_MS,
      'Google Disk je plný – změny čekají v zařízení',
      'drive-full',
    );
  }
}

/** A delivery whose merge the device couldn't keep is tried again after this long (or when the window is used again). */
const DEVICE_FULL_RETRY_MS = 5 * 60_000;

/**
 * The device's storage is full (or refuses): what is to be sent, or that it was sent, can't be kept there (D-244).
 * Nothing goes over another device's version on Drive; this device's changes stay in the outbox.
 */
export class DeviceFull extends Refused {
  /** `sent`: it is on Drive already, only the device couldn't note it. */
  constructor(readonly sent = false) {
    super(
      sent
        ? 'Poslední odeslaná verze projektu je na Google Disku, ale zařízení si to nemohlo poznamenat: jeho úložiště je plné nebo nedostupné. Novější změny čekají v zařízení. Uvolněte v něm místo, odeslání se potom dokončí samo. Projekt jde také uložit jako soubor přes Soubor → Uložit jako.'
        : 'Odeslání projektu na Google Disk čeká: úložiště v tomto zařízení je plné nebo nedostupné. Vaše změny zůstávají v zařízení a verze na Google Disku se nepřepsala. Uvolněte v zařízení místo, odeslání se potom dokončí samo. Projekt jde také uložit jako soubor přes Soubor → Uložit jako.',
      DEVICE_FULL_RETRY_MS,
      sent ? 'úložiště v zařízení je plné nebo nedostupné – odeslání nejde dokončit' : 'úložiště v zařízení je plné nebo nedostupné – změny čekají v zařízení',
      'device-full',
    );
  }
}

/** What the user is told for a write Drive keeps refusing (#185 follow-up); `full` is DriveFull's. */
const REFUSED_WRITE: Record<Exclude<DriveLasting, 'full'>, { message: string; short: string }> = {
  gone: {
    message:
      'Soubor projektu na Google Disku nejde najít (byl smazán, nebo k němu tento účet nemá přístup) – nic se do něj neodeslalo. Změny zůstávají uložené v tomto zařízení. Pokud je soubor v koši na drive.google.com, obnovte ho (cizí soubor obnoví jeho vlastník); jinak projekt uložte jinam přes Soubor → Uložit jako.',
    short: 'soubor na Google Disku nejde najít – změny čekají v zařízení',
  },
  denied: {
    message:
      'Google Disk zápis do projektu odmítl – tento účet k souboru nemá oprávnění k úpravám, EZDraft ho nesmí měnit, nebo to nedovoluje nastavení organizace. Změny zůstávají uložené v tomto zařízení. Požádejte vlastníka souboru o oprávnění k úpravám, nebo projekt uložte jinam přes Soubor → Uložit jako.',
    short: 'Google Disk zápis odmítl – změny čekají v zařízení',
  },
  limit: {
    message:
      'Google Disk nedovolil vytvořit další soubor nebo složku (limit počtu položek nebo hloubky složek na Disku). Změny zůstávají uložené v tomto zařízení. Uklidit můžete na drive.google.com, nebo projekt uložte jinam přes Soubor → Uložit jako.',
    short: 'Google Disk odmítl další soubor – změny čekají v zařízení',
  },
  large: {
    message:
      'Projekt je větší než 200 MB – na Google Disk se neodesílá ani se z něj nestahuje, aby nezaplnil paměť zařízení. Nic se neodeslalo, změny zůstávají uložené v tomto zařízení. Uložte projekt jako soubor (Uložit jako soubor, nebo Soubor → Uložit jako), případně ho zmenšete, třeba menšími obrázky.',
    short: 'projekt je větší než 200 MB – změny čekají v zařízení',
  },
  invalid: {
    message:
      'Google Disk požadavek na uložení projektu odmítl jako neplatný – nic se neodeslalo. Změny zůstávají uložené v tomto zařízení. Zkuste to znovu později (tlačítko Zkusit znovu), nebo projekt uložte jinam přes Soubor → Uložit jako.',
    short: 'Google Disk uložení odmítl – změny čekají v zařízení',
  },
};

/**
 * Drive keeps refusing this write until the user acts (#185 follow-up: the file gone, no permission, a
 * limit on items): no upload every minute – tried again after half an hour (or at once with „Zkusit
 * znovu“ or on coming back to the app), the changes wait on the device, never dropped.
 */
export class DriveRefusedWrite extends Refused {
  constructor(
    readonly why: Exclude<DriveLasting, 'full'>,
    reason = '',
  ) {
    super(
      // Drive's own reason (a plain identifier) helps when asking for help.
      REFUSED_WRITE[why].message + (reason ? ` (kód Google Disku: ${reason})` : ''),
      DRIVE_FULL_RETRY_MS,
      REFUSED_WRITE[why].short,
      `drive-${why}`,
    );
  }
}

/** Drive projects told this session they near the cap (#192, D-131); told again after falling below it. */
const nearCapTold = new Set<string>();
/**
 * A Drive project nearing the 200 MB cap (#192, D-131: from about 80 %) is told once, so its owner can
 * make it smaller or save it as a file before Drive refuses it; above the cap the refusal says it.
 */
function warnNearCap(fileId: string, n: number): boolean {
  if (n < DRIVE_NEAR_MAX) {
    nearCapTold.delete(fileId);
    return false;
  }
  if (n > DRIVE_READ_MAX || nearCapTold.has(fileId)) return false;
  nearCapTold.add(fileId);
  void notify(
    `Projekt má už ${Math.floor(n / (1024 * 1024))} MB. Na Google Disk se ukládají projekty do 200 MB – větší zůstane jen v tomto zařízení. Zmenšete ho (třeba menšími obrázky), nebo ho uložte jako soubor (Soubor → Uložit jako).`,
  );
  return true;
}
/** Drive projects whose last save here was above the cap (#192). */
const savedTooLarge = new Set<string>();
/**
 * A Drive project's save, by its size (#192, D-131): told once near the cap (`told`); `smallAgain` = its
 * previous save here was above the cap and this one is not (sent at once, not after the half hour – only
 * then: a file too large on Drive is not asked about again at every save).
 */
export function noteSaveSize(fileId: string, content: string): { told: boolean; smallAgain: boolean } {
  // At most three bytes a unit: counted only when it can be near.
  const n = content.length * 3 < DRIVE_NEAR_MAX ? 0 : utf8Bytes(content);
  const told = warnNearCap(fileId, n);
  if (n > DRIVE_READ_MAX) {
    savedTooLarge.add(fileId);
    return { told, smallAgain: false };
  }
  return { told, smallAgain: savedTooLarge.delete(fileId) };
}

/** The lasting refusal a Drive delivery error stands for, or null (a passing failure: tried again soon). */
export function driveRefusal(e: unknown): DriveFull | DriveRefusedWrite | null {
  const why = driveLasting(e);
  if (!why) return null;
  // The app's own reason (too large, #192) is no code of Google Drive's: not shown as one.
  return why === 'full' ? new DriveFull() : new DriveRefusedWrite(why, e instanceof DriveError && why !== 'large' ? e.reason : '');
}

/** A delivery to a Drive file a newer app wrote is tried again after this long (only its version is read meanwhile). */
const DRIVE_NEWER_RETRY_MS = 30 * 60_000;

/**
 * The Drive file (or what this device knows of it) was written by a newer EZDraft (#128, D-099): nothing
 * is merged into it or written over it – the changes wait on the device (in the outbox, merged by the
 * newer app once this one is updated).
 */
export class DriveNewer extends Refused {
  constructor() {
    super(
      'Projekt na Google Disku uložila novější verze EZDraftu – tato verze do něj nezapisuje. Změny z tohoto zařízení čekají v něm; po aktualizaci EZDraftu se odešlou a sloučí.',
      DRIVE_NEWER_RETRY_MS,
      'projekt uložila novější verze EZDraftu – změny čekají v zařízení',
    );
  }
}
/** Drive versions found written by a newer app in this session (`uid:fileId` -> version): not downloaded again until the version changes. */
const newerSeen = new Map<string, string>();

/** Drive versions found unreadable in this session (`uid:fileId` -> version): not downloaded again until the version changes. */
const damagedSeen = new Map<string, string>();
/** Damaged versions the user was told about (once each). */
const damagedTold = new Set<string>();
/**
 * Drive projects (`uid:fileId`) refused in this session as larger than 200 MB (#218, D-131): their unsent
 * changes are offered in the Hub (open, download, discard – kept among the discarded ones as for #78).
 */
const largeSeen = new Set<string>();
/**
 * Lasting Drive refusals the user was told about (#185): a full Drive once per account (`uid:full`),
 * the others once per file and kind (`uid:fileId:code`) – until a delivery goes through again.
 */
const refusalTold = new Set<string>();
const toldKey = (uid: string, fileId: string, r: Refused) => (r.code === 'drive-full' ? `${uid}:full` : `${uid}:${fileId}:${r.code}${r instanceof DeviceFull && r.sent ? ':sent' : ''}`);

/** Notes what was read from Drive: an unreadable version is remembered (not downloaded again), a readable one forgets it. */
function noteRemote(uid: string, fileId: string, version: string, readable: boolean) {
  const k = `${uid}:${fileId}`;
  if (readable) damagedSeen.delete(k);
  else if (version) damagedSeen.set(k, version);
}

/**
 * Drive's content for a merge or a conflict copy, checked (#78): not a project (damaged, emptied) ->
 * DriveDamaged, remembered for its version. `sent` = this device's own upload (always taken).
 */
async function readRemote(fileId: string, version: string, io: DriveIO, a: DriveAcc, sent?: string): Promise<string> {
  const k = `${a.uid}:${fileId}`;
  if (version && damagedSeen.get(k) === version) throw new DriveDamaged('deliver');
  if (version && newerSeen.get(k) === version) throw new DriveNewer();
  const remote = await io.read(fileId);
  const mine = sent !== undefined && remote === sent;
  const ok = mine || !!tryParse(remote);
  noteRemote(a.uid, fileId, version, ok);
  if (!ok) throw new DriveDamaged('deliver');
  // Written by a newer app (#128): never merged, kept as a copy or written over – remembered for its version.
  if (!mine && tooNewJson(remote)) {
    if (version) newerSeen.set(k, version);
    throw new DriveNewer();
  }
  newerSeen.delete(k);
  return remote;
}

/** Why a Drive project's changes can't be sent: its file on Drive is damaged (#78), or the project is larger than 200 MB (#218). */
export type UnsentWhy = 'damaged' | 'large';
/** What `discardDamaged` may drop: exactly the items and device copy shown (#78), and why they wait. */
export type UnsentToken = { uid: string; fileId: string; seqs: number[]; copy: { at: number; hash: string } | null; why: UnsentWhy };
/** A Drive project's changes that can't be sent: its file on Drive is damaged (#78) or it is too large (#218). */
export type UnsentDamaged = { fileId: string; title: string; at: number; count: number; content: string; token: UnsentToken; why: UnsentWhy; /** Shared live: its changes are in the shared copy too. */ shared: boolean };
/**
 * discarded; changed = something new since shown (nothing dropped); repaired = the file on Drive is
 * readable again (delivered as usual); elsewhere = another window edits the project; busy = being
 * delivered or opened; account = another account signed in; open = bound in this window (detach first);
 * storage = the device storage failed (nothing dropped).
 */
export type DiscardResult = 'discarded' | 'changed' | 'repaired' | 'elsewhere' | 'busy' | 'account' | 'open' | 'storage';
/** A discarded version kept until the user deletes it (#78). */
export type DroppedVersion = { key: string; fileId: string; title: string; at: number };
const droppedPrefix = (uid: string) => `dropped:drive:${uid}:`;
const titleOf = (content: string, fallback: string) => tryParse(content)?.meta?.title || fallback;

/**
 * The names of Drive projects as this device knows them (opened, created or renamed here – #34 6c): a
 * conflict copy is named after the project as the user sees it in the list, not after the script's title
 * inside it (which may differ or be empty). In memory; unknown = the title, as before.
 */
const driveNames = new Map<string, { name: string; at: number }>();
const nameDrive = (fileId: string, name: string) => driveNames.set(fileId, { name, at: Date.now() });
/** What a conflict copy of a Drive file is named after (#34 6c). */
const copyTitle = (fileId: string, p: Project | null | undefined) => driveNames.get(fileId)?.name || p?.meta?.title || 'Projekt';
/** A conflict copy's name: the title shortened first, so "(konflikt …)" always fits (a name is at most 120 characters). */
const conflictCopyName = (title: string) => sanitizeName(`${cutName(sanitizeName(title), 80).trim()} (konflikt ${formatDate(new Date().toISOString()).replace(/[:/]/g, '-')})`);

/**
 * Names of Drive projects as listed from Drive (the Hub, #34 6c): a project renamed on another device is
 * named so here too. `since`: when the listing started – a name set here later (renamed meanwhile) stays.
 */
export function noteDriveNames(files: { id: string; name: string }[], since = Date.now()): void {
  for (const f of files) if (f.id && f.name && (driveNames.get(f.id)?.at ?? 0) < since) driveNames.set(f.id, { name: projectNameFromFile(f.name), at: since });
}
/** The account for dropping: earlier versions' data only when it already took them over (never claimed by a discard, D-080). */
async function dropAcc(fileId: string, uid: string): Promise<DriveAcc> {
  return { uid, legacy: (await db.docs.get(legacyDriveClaimKey(fileId)))?.content === uid };
}

/** The account's unsent changes of a file (read in a transaction): the newest content, its items and the device copy. */
async function unsentOf(fileId: string, a: DriveAcc): Promise<{ content: string; at: number; seqs: number[]; copy: { at: number; hash: string } | null } | null> {
  const queued = await driveQueued(fileId, a);
  const newest = queued[queued.length - 1];
  if (!newest) return null;
  const copy = await readDriveRow('cache', fileId, a);
  // As newestOnDevice: a device copy newer than the newest snapshot is what was saved last.
  const newer = unqueued(newest, copy) || (!!copy?.content && copy.content !== newest.payload && copy.updatedAt > newest.timestamp);
  return {
    content: newer ? copy!.content! : (newest.payload as string),
    at: newer ? copy!.updatedAt : newest.timestamp,
    seqs: queued.map((i) => i.seq!),
    copy: copy?.content !== undefined ? { at: copy.updatedAt, hash: contentHash(copy.content) } : null,
  };
}
/** The content this device last started uploading to a Drive file (D-082): a timed-out upload Drive carried out is recognised. */
const driveSentKey = (uid: string, fileId: string) => `sent:drive:${uid}:${fileId}`;

/** What a base row says about its version (D-230): its line; `plus` = writes merged only into this device's work, not in it; `rev` = its revision on Drive. */
type DriveLine = Line & { plus?: Seen; rev?: string };
type BaseRow = { content: string; version: string; info?: DriveLine };
const lineInfo = (l: Line, rev?: string, plus?: Seen): DriveLine => ({ h: l.h, seen: l.seen, anc: l.anc, ...(l.raw ? { raw: true } : {}), ...(rev ? { rev } : {}), ...(plus && Object.keys(plus).length ? { plus } : {}) });

/** A row's version with its line (an earlier app's row has none: only its content is known). */
async function versionOf(row: { content?: string; info?: unknown } | undefined): Promise<(DriveLine & { content: string }) | null> {
  if (!row?.content) return null;
  const l = readLine(row.info);
  return { ...(l ?? { h: await contentId(row.content), seen: {}, anc: [], raw: true }), content: row.content };
}

/** The base stored with the versions it replaces (`push`) and other rows – all or none; false = the storage failed. */
async function putBase(fileId: string, a: DriveAcc, base: BaseRow, push: (Line & { content: string })[] = [], ...rows: { key: string; content: string }[]): Promise<boolean> {
  try {
    await withHistory(push, (more) =>
      db.transaction('rw', db.docs, async () => {
        const now = Date.now();
        await db.docs.put({ key: driveBaseKey(a.uid, fileId), ...base, updatedAt: now });
        for (const r of rows) await db.docs.put({ ...r, updatedAt: now });
        await pushHistory(a.uid, fileId, more);
      }),
    );
    return true;
  } catch {
    return false;
  }
}

const roomKey = (uid: string, fileId: string) => `room:drive:${uid}:${fileId}`;

/**
 * After an upload: what it delivered leaves the outbox and becomes the base – in one step (D-244). Without the base the
 * device's newest version would be the one before the merge: a window would take this device's own text for deleted. The
 * outbox goes first, it makes the room. Refused all the same = still queued (DeviceFull); the next run finds it on Drive.
 */
async function storeSent(fileId: string, a: DriveAcc, base: BaseRow, push: (Line & { content: string })[], upload: string, ...rows: { key: string; content: string }[]): Promise<void> {
  try {
    await withHistory(push, (more) =>
      db.transaction('rw', db.docs, db.sync_queue, async () => {
        const items = await driveQueued(fileId, a);
        const last = items.map((i) => i.payload).lastIndexOf(upload);
        await db.sync_queue.bulkDelete(items.slice(0, last + 1).map((i) => i.seq!));
        const copy = await readDriveRow('cache', fileId, a);
        if (copy?.content && last >= 0 && last === items.length - 1 && copy.content !== upload && !marked(copy)) {
          // (The content the base replaces is never newer, whatever a clock set back says.)
          const was = push.some((v) => v.content === copy.content);
          // Newer than what was sent: a save that never reached the outbox (its mark lost, an earlier version's) – queued now.
          if (copy.updatedAt > items[last].timestamp && !was) await db.sync_queue.add(driveItem(fileId, copy.content, a.uid));
          // Older (it couldn't be written then): never opened offline – written again after this, or the base opens.
          // (With an earlier version's copy there an empty row stays: that one would be read instead.)
          else if (was || copy.updatedAt < items[last].timestamp) {
            const key = driveCacheKey(a.uid, fileId);
            if (a.legacy) await db.docs.put({ key, content: '', updatedAt: Date.now() });
            else await db.docs.delete(key);
          }
        }
        await db.docs.bulkDelete([driveSentKey(a.uid, fileId), roomKey(a.uid, fileId)]);
        const now = Date.now();
        await db.docs.put({ key: driveBaseKey(a.uid, fileId), ...base, updatedAt: now });
        for (const r of rows) await db.docs.put({ ...r, updatedAt: now });
        await pushHistory(a.uid, fileId, more);
      }),
    );
  } catch {
    throw new DeviceFull(true);
  }
}

/**
 * A write that also keeps earlier versions (one transaction). They are only a help: when the storage refuses, they
 * are dropped (room for the work itself) and the write is tried without them.
 */
async function withHistory<T>(push: (Line & { content: string })[], write: (push: (Line & { content: string })[]) => PromiseLike<T>): Promise<T> {
  try {
    return await write(push);
  } catch (e) {
    if (!(await freeHistory()) && !push.length) throw e;
    return await write([]);
  }
}

/** Where a file on Drive is; `marks` null = this Drive tells none (tests). */
type DrivePos = { version: string; rev?: string; marks: Marks | null };
async function drivePos(io: DriveIO, fileId: string): Promise<DrivePos> {
  if (!io.state) return { version: await io.version(fileId), marks: null };
  const s = await io.state(fileId);
  return { version: s.version, ...(s.rev ? { rev: s.rev } : {}), marks: parseMarks(s.props) };
}
/** The content changed between the two (a version alone also grows without a write – the revision decides when known). */
const movedOn = (a: DrivePos, b: DrivePos) => (a.rev && b.rev ? a.rev !== b.rev : !!b.version && b.version !== a.version);

/**
 * What a content read after `pos` is made from. Not what the marks said: asked again – written in between = `moving`
 * (both read again, never taken for anything); else something wrote it without marks.
 */
async function placed(io: DriveIO, fileId: string, pos: DrivePos, content: string): Promise<{ line: Lineage | null; moving: boolean }> {
  if (!pos.marks) return { line: null, moving: false };
  const h = await contentId(content);
  let moving = false;
  if (pos.marks.head && pos.marks.head.h !== h) {
    moving = movedOn(pos, await drivePos(io, fileId));
  }
  return { line: lineageOf(pos.marks, h), moving };
}

/** Overwritten saves the user was told can't be found on Drive (their content's ids): not looked for again here. */
const lostKey = (uid: string, fileId: string) => `lost:drive:${uid}:${fileId}`;
/** The file's last save here, not yet seen on Drive afterwards (D-230): asked once later, or at the next start. */
const verifyPrefix = (uid: string) => `verify:drive:${uid}:`;
/** How long after the last save Drive is asked once whether it is still there. */
const DRIVE_VERIFY_MS = 30_000;
/** Looking for an overwritten save among the file's revisions: this many deliveries (the outbox spaces them), then told. */
const LOST_TRIES = 3;
const lostTries = new Map<string, number>();
/** Files whose version on Drive was kept as a project of its own, not merged: „Načíst“ (#828) never says it is loaded. */
const keptApart = new Set<string>();
/** … and this many deliveries when the revisions can't be read at all. */
const READ_TRIES = 6;
const readTries = new Map<string, number>();

/** Overwritten saves whose revisions could not be read in this run: the mark on the file stays, looked for again after the next start. */
const unread = new Set<string>();
/** Reads the revisions; failing every time = null after READ_TRIES deliveries (the device's own work isn't held back by it for good). */
async function readOrGiveUp(key: string, uid: string, read: () => Promise<string | null>): Promise<{ content: string | null; gaveUp?: true }> {
  try {
    const content = await read();
    readTries.delete(key);
    return { content };
  } catch (e) {
    if (currentAccount() !== uid || !connectivity.up('drive')) throw e;
    const n = (readTries.get(key) ?? 0) + 1;
    readTries.set(key, n);
    if (n < READ_TRIES) throw e;
    readTries.delete(key);
    return { content: null, gaveUp: true };
  }
}

/** Those told in this run (also when the device storage can't keep it). */
const lostTold = new Set<string>();

/** This device's writer for an account; without Web Locks two windows may upload at once – each is its own. */
const winId = Math.random().toString(36).slice(2);
const ownWriter = (uid: string) => writerId(deviceId, uid, typeof navigator !== 'undefined' && 'locks' in navigator ? '' : winId);

/** `w`, or the writer that stands in for it while its own mark is of a write not contained (the same one every time – the list of writers is short). */
function freeWriter(marks: Marks, uid: string, w: string, contained: (s: Slot) => boolean): string {
  for (let i = 0; i < 8; i++) {
    const s = marks.slots.find((x) => x.w === w);
    if (!s || contained(s)) return w;
    w = writerId(`${deviceId}|${s.h}`, uid, w);
  }
  return writerId(`${deviceId}|${Math.random()}`, uid);
}

/** Overwritten writes marked on the file that this device's work wasn't made from and that can still be looked for. */
async function openOverwritten(uid: string, fileId: string, marks: Marks, have: Seen, made: Iterable<string>): Promise<Slot[]> {
  if (!overwritten(marks, have, made).length) return [];
  const kept = ((await getDoc(lostKey(uid, fileId)))?.info as { ids?: unknown } | undefined)?.ids;
  const lost = [...(Array.isArray(kept) ? (kept as string[]) : []), ...marks.slots.map((x) => x.h).filter((h) => lostTold.has(`${uid}:${fileId}:${h}`) || unread.has(`${uid}:${fileId}:${h}`))];
  return overwritten(marks, have, made, lost);
}

const REVISIONS_MAX_BYTES = 100 * 1024 * 1024;
/** The first of the versions (by id) the file's revisions still have (their order says nothing); null = none. The sizes the marks tell spare downloads. */
async function revisionOf(fileId: string, ids: string[], io: DriveIO, marks: Marks): Promise<string | null> {
  if (!io.revisions || !io.revision || !ids.length) return null;
  let best: string | null = null;
  let failed: unknown;
  let rank = ids.length;
  const sizes = ids.map((h) => marks.slots.find((x) => x.h === h)?.size);
  let bytes = 0;
  try {
    const list = (await io.revisions(fileId)).filter((r) => !r.size || sizes.some((n) => !n || n === Number(r.size)));
    list.sort((x, y) => (Date.parse(y.modifiedTime ?? '') || 0) - (Date.parse(x.modifiedTime ?? '') || 0));
    for (const r of list.slice(0, 12)) {
      // A big project: not many of its contents downloaded in search of one.
      if (bytes && bytes + (Number(r.size) || 0) > REVISIONS_MAX_BYTES) break;
      bytes += Number(r.size) || 0;
      const c = await io.revision(fileId, r.id).catch((e: unknown) => {
        // This one can't be read (gone for good, or just now): the others still may have it.
        if (!driveLasting(e)) failed ??= e;
        return null;
      });
      if (c === null) continue;
      const at = ids.indexOf(await contentId(c));
      if (at >= 0 && at < rank) [best, rank] = [c, at];
      if (!rank) break;
    }
  } catch (e) {
    // Refused for good (gone, not allowed): as not there. A passing failure: the delivery is tried again.
    if (!driveLasting(e)) throw e;
  }
  if (best === null && failed) throw failed;
  return best;
}
/** The newest version both `anc` (what the other one was made from) and `known` have: kept here, else in the file's revisions. */
async function commonVersion(fileId: string, anc: string[], known: KnownVersion[], io: DriveIO, marks: Marks): Promise<string | null> {
  for (const h of anc) {
    const c = await known.find((k) => k.h === h)?.content();
    if (typeof c === 'string') return c;
  }
  const mine = new Set(known.flatMap((k) => [k.h, ...k.anc]));
  return revisionOf(fileId, anc.filter((h) => mine.has(h)), io, marks);
}

const OVERWRITTEN_COPY_WHY = 'Jiné zařízení uložilo projekt na Google Disk ve stejnou chvíli jako toto a obě verze nešlo bezpečně sloučit – jeho verze je proto uložená celá.';

/** An overwritten save that is not on Drive any more: the user is told where it is, also later (Konflikty sloučení). */
async function tellLost(fileId: string, m: Slot, a: DriveAcc, title: string) {
  const note = overwrittenConflict(fileId, m.h, title, authorTag());
  pendingNotes.set(fileId, unionConflicts(pendingNotes.get(fileId), [note]) ?? []);
  // Only in memory it could be lost: said as told once the device has it (D-244).
  if (!(await putDoc({ key: copyNotesKey(fileId), content: JSON.stringify(await copyNotes(fileId)) }))) throw new DeviceFull();
  await noteCopiesSeen([note]);
  lostTold.add(`${a.uid}:${fileId}:${m.h}`);
  await updateDoc(lostKey(a.uid, fileId), (old) => {
    const ids = (old?.info as { ids?: unknown } | undefined)?.ids;
    return { info: { ids: [...(Array.isArray(ids) ? ids : []), m.h].slice(-50) } };
  });
  void notify(`Projekt „${title}“ uložilo na Google Disk ve stejnou chvíli i jiné zařízení a jeho uložení se přepsalo. ${OVERWRITTEN_WHERE}`);
}

type DriveRound = { done: true; upload: string; queued: number[] } | { done: false; next: string; queued: number[] };

/** The content sent last: made of an open project, so it can be read (a big one isn't read again to know that, #825). */
let lastSent = '';
async function deliverDriveRound(
  fileId: string,
  content: string,
  io: DriveIO,
  a: DriveAcc,
  onMerged?: (snapshot: Project, merged: Project, report?: MergeReport, recorded?: string) => void,
): Promise<DriveRound> {
  const base = await readDriveRow('base', fileId, a).catch(() => undefined);
  // A snapshot or a base of a newer app (#128: queued by its window, or this device went back to an older
  // app): never merged or uploaded – also not "blindly" when Drive's version is the base's.
  if (tooNewJson(content) || tooNewJson(base?.content)) throw new DriveNewer();
  // Above the cap (#192, D-131): refused before anything is read, merged, kept as a copy or noted as
  // sent – nothing of it is ever written on the device or Drive. Counted only when it can be above.
  if (content.length * 3 > DRIVE_READ_MAX && utf8Bytes(content) > DRIVE_READ_MAX) throw new DriveTooLarge(true);
  let upload = content;
  const queued: number[] = [];
  /** The merged snapshot recorded in the outbox (K0) – what a next round starts from. */
  let recorded = content;
  // Conflict copies made from this file and not yet uploaded in its list (K1c).
  let notes = await copyNotes(fileId);
  const pos = await drivePos(io, fileId);
  // Nothing (conflict copies included) is written to Drive with another account's access (G4 Z2).
  if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
  // What this device last started uploading (D-082): Drive having it = an upload that timed out but
  // was carried out. It is the base then – merging against an older one (or keeping it as a conflict
  // copy) would bring this device's own edits back as "the other version" (duplicated text).
  const sentRow = await getDoc(driveSentKey(a.uid, fileId));
  const sent = sentRow?.content;
  // An unreadable base is no base (nothing can be merged against it).
  const good = !!base?.content && (base.content === lastSent || (await readableNow(base.content)));
  const marked = !!pos.marks;
  const baseV = good && marked ? await versionOf(base) : null;
  const sentV = marked && sent ? await versionOf(sentRow) : null;
  /** The other devices' writes this snapshot contains (D-230). */
  let have = marked ? joinSeen(sentV?.seen, baseV?.seen, baseV?.plus) : {};
  /** The versions this snapshot was made from, the newest first (what an overwritten save may be merged against). */
  const known: KnownVersion[] = marked ? [...(sentV ? [asKnown(sentV)] : []), ...(baseV ? [asKnown(baseV)] : []), ...(await readHistory(a.uid, fileId))] : [];
  /** The versions it was really made from (ids, the newest first) – the ones only kept on the device say nothing. */
  let made: string[] = [...(sentV ? [sentV.h] : []), ...(baseV ? [baseV.h, ...baseV.anc] : [])];
  /** What is recorded as the base now: Drive's version this snapshot is merged with. */
  let at: BaseRow = { content: base?.content ?? '', version: base?.version ?? '', ...(baseV ? { info: lineInfo(baseV, baseV.rev, baseV.plus) } : {}) };
  /** The version the base replaces goes among the ones kept. */
  const push = () => (baseV && baseV.h !== at.info?.h ? [baseV] : []);
  const takeBase = (remote: string, line: Lineage | null) => {
    if (line) {
      have = joinSeen(line.seen, have);
      known.unshift(asKnown({ ...line, content: remote }));
      made = [line.h, ...made.slice(0, 1), ...line.anc, ...made.slice(1)];
    }
    at = { content: remote, version: pos.version, ...(line ? { info: lineInfo(line, pos.rev, have) } : {}) };
  };
  /** Records what is going to be uploaded (K0): the base, the device copy and the outbox together. Refused by the storage = not sent (D-244). */
  const record = async (more: (Line & { content: string })[] = []) => {
    const q = await recordDriveMerge(fileId, recorded, at, upload, a, [...more, ...push()]);
    // A newer snapshot was saved while merging: it is merged on the next run instead (this one
    // would drop it – the outbox sends its newest item, D-037 K0).
    if (q === 'stale') throw new NotReady('Mezitím se uložila novější verze.', 'merge');
    if (q === null) throw new DeviceFull();
    queued.push(q);
    recorded = upload;
  };
  /** Nothing to merge Drive's version against: kept as a conflict copy before this snapshot replaces it. */
  const keepBoth = async (remote: string, line: Lineage | null) => {
    takeBase(remote, line);
    await keepRemoteAsCopy(fileId, content, pos.version, io, a, remote, { info: at.info, push: push() });
    keptApart.add(fileId); // (only now: until it is written as the base, a check still takes it for a newer one)
    notes = await copyNotes(fileId);
  };
  const unchanged = good && ((!!base!.version && pos.version === base!.version) || (!!pos.rev && pos.rev === baseV?.rev));
  // A base from before the marks that is still what Drive has: contains what the file's marks say.
  if (unchanged && baseV?.raw && pos.marks) have = joinSeen(pos.marks.seen, have);
  // Read and checked before anything is kept or replaced: an unreadable file (damaged, emptied) is
  // never replaced automatically – the snapshot waits (#78). An unknown version (either side) is read
  // too – never uploaded blindly over what Drive has (#78).
  if (!unchanged) {
    const remote = await readRemote(fileId, pos.version, io, a, sent);
    const got = await placed(io, fileId, pos, remote);
    // Written again while it was read: read again in the next round, nothing taken for its ancestor.
    if (got.moving) return { done: false, next: recorded, queued };
    const line = got.line;
    if (!good) {
      if (sent && pos.version && remote === sent) {
        takeBase(remote, line);
        await putBase(fileId, a, at, push());
      } else await keepBoth(remote, line);
    } else if ((sent === remote || content === remote) && remote !== base!.content) {
      takeBase(remote, line);
      await putBase(fileId, a, at, push());
    } else {
      // The newest version both come from: this device's last save when Drive's version contains it – never
      // when it was overwritten there (its text would be taken for deleted, #641).
      // (Not what the marks say – written by something else: taken as made from the base, as before D-230.)
      // Unless this device's save was overwritten before that: then as the head the marks tell.
      const own = ownWriter(a.uid);
      const head = line && !line.trusted && pos.marks?.head ? lineageOf(pos.marks, pos.marks.head.h) : null;
      const by = line?.trusted ? line : head && baseV && !contains(head, baseV, own) ? head : null;
      let from: string | null = by ? null : base!.content!;
      // (One from before the marks: only its id tells – a noted snapshot may never have got there.)
      if (by) for (const k of known) if ((!k.raw || named(by, k.h)) && contains(by, k, own) && (from = await k.content()) !== null) break;
      if (by && from === null) from = (await readOrGiveUp(`${a.uid}:${fileId}:from`, a.uid, () => commonVersion(fileId, by.anc, known, io, pos.marks!))).content;
      // The base is from before the marks, the versions named begin later: made from the base, as before D-230.
      // (A file uploaded by hand over marked ones isn't such: not named = overwritten, unless none of those named was there before it – taken
      // for later ones then: ten saves after an ordinary one look the same.)
      const over = Object.values(baseV?.seen ?? {});
      const later = by && by.anc.length >= MAX_ANC && !by.anc.some((h) => over.some((x) => h.startsWith(x.h)));
      if (by && from === null && baseV?.raw && (!over.length || later)) from = base!.content!;
      // Never a copy made under another account that signed in meanwhile (its token answers 404, G4 Z2).
      if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
      if (from === null) await keepBoth(remote, line);
      // A branch's base moved meanwhile (#507) counts as a difference: merged in, never uploaded over it.
      else if (remote !== from && (!sameShared(parse(remote), parse(content)) || laterBranchLink(parse(content), parse(remote)))) {
        tellOlder(`drive:${fileId}`, olderSince(from, remote));
        const snapshot = parse(content);
        const res = merge3(parse(from), snapshot, parse(remote), { by: authorTag() });
        // Other versions kept on this device only: stored before the merge is recorded (K2b).
        await storeDeviceOnly(res.report, { loc: `drive:${fileId}`, title: copyTitle(fileId, snapshot), uid: a.uid });
        // More conflicts than records (D-063): the other side's whole version kept as a copy first.
        if (res.report.overflow) {
          await needRoom(fileId, a, remote, content);
          const note = await keepOverflowCopy(fileId, remote, pos.version, io);
          if (note) notes = unionConflicts(notes, [note]) ?? notes;
        }
        takeBase(remote, line);
        // The waiting records too: one of a save found meanwhile is closed with the others.
        if (notes.length) addConflicts(res.project, notes);
        closeOverwritten(res.project, fileId, made);
        upload = JSON.stringify(res.project);
        await record();
        onMerged?.(snapshot, parse(upload), res.report, upload);
      } else if (line) have = joinSeen(line.seen, have);
    }
  }
  // Saves of other devices overwritten on Drive (by this one, or by anyone – D-230): brought back from the
  // file's revisions and merged against the version both come from, before anything more is uploaded.
  for (const m of pos.marks ? await openOverwritten(a.uid, fileId, pos.marks, have, made) : []) {
    const tryKey = `${a.uid}:${fileId}:${m.h}`;
    const kept = (await known.find((k) => k.h === m.h)?.content()) ?? null;
    const read = kept !== null ? { content: kept } : await readOrGiveUp(tryKey, a.uid, () => revisionOf(fileId, [m.h], io, pos.marks!));
    if ('gaveUp' in read) {
      unread.add(tryKey);
      continue;
    }
    const got = read.content;
    if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
    if (got === null) {
      const tries = (lostTries.get(tryKey) ?? 0) + 1;
      lostTries.set(tryKey, tries);
      if (tries < LOST_TRIES) throw new Error('Uložení z jiného zařízení se na Google Disku přepsalo a v historii souboru zatím není – zkusí se to znovu.');
      await tellLost(fileId, m, a, copyTitle(fileId, parse(content)));
      notes = await copyNotes(fileId);
      continue;
    }
    lostTries.delete(tryKey);
    const other = tooNewJson(got) ? null : tryParse(got);
    // Only against a version this work really contains (one merely kept on the device could say its text was deleted).
    const inWork = known.filter((k) => made.includes(k.h) || (!k.raw && Object.entries(k.seen).every(([w, x]) => covers(have, w, x.n, x.h))));
    const { content: from } = await readOrGiveUp(`${a.uid}:${fileId}:from`, a.uid, () => commonVersion(fileId, m.anc, inWork, io, pos.marks!));
    if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
    have = joinSeen(have, comesWith(pos.marks!, m));
    made.splice(1, 0, m.h);
    if (at.info) at.info = { ...at.info, plus: have };
    if (other && from !== null) {
      const snapshot = parse(upload);
      const res = merge3(parse(from), snapshot, other, { by: authorTag() });
      await storeDeviceOnly(res.report, { loc: `drive:${fileId}`, title: copyTitle(fileId, snapshot), uid: a.uid });
      if (res.report.overflow) await keepOverflowCopy(fileId, got, `rev-${m.h}`, io);
      notes = await copyNotes(fileId);
      if (notes.length) addConflicts(res.project, notes);
      closeOverwritten(res.project, fileId, made);
      upload = JSON.stringify(res.project);
      const v = { h: m.h, seen: { [m.w]: { n: m.n, h: m.h } }, anc: m.anc, content: got };
      await record([v]);
      known.unshift(asKnown(v));
      onMerged?.(snapshot, parse(upload), res.report, upload);
    } else {
      // The version both come from isn't on this device any more (or a newer app wrote it): kept whole.
      await keepOverflowCopy(fileId, got, `rev-${m.h}`, io, OVERWRITTEN_COPY_WHY);
      notes = await copyNotes(fileId);
      // Done with, also when this delivery ends before the upload (another one can't be read just now).
      // (With the copy's record: never done with while the record is only in memory, D-244.)
      await putBase(fileId, a, at, push(), ...(notes.length ? [{ key: copyNotesKey(fileId), content: JSON.stringify(notes) }] : []));
    }
  }
  // … joined into every upload until one has them – a failed upload or a newer snapshot never loses
  // the record. Recorded like a merge, then the open project shows it.
  const withN = withNotes(upload, notes);
  if (withN !== upload) {
    const from = upload;
    upload = withN;
    await record();
    onMerged?.(parse(from), parse(withN), undefined, withN);
  }
  // Drive has this content already but for its revision stamp (the save right after a shown merge, #34):
  // not uploaded twice. Nothing is written – the device copy becomes the base again (repairDriveCopy),
  // so it is never taken for an unsent save.
  if (!queued.length && upload === content && good && unchanged && (await sameContentExceptRev(content, base!.content!))) {
    await recordWrote(`drive:${fileId}`, base!.content!);
    // Conflict copy records already in it (and so on Drive): done with (G4 Z6).
    if (notes.length) {
      await deleteDocs(copyNotesKey(fileId));
      pendingNotes.delete(fileId);
    }
    return { done: true, upload: base!.content!, queued: [] };
  }
  // Drive has exactly this content (an upload whose answer never came, #654) and its marks name everything this
  // work contains: done, not sent again.
  const onDrive = marked && !!at.info && !at.info.raw && pos.marks!.head?.h === at.info.h && at.version === pos.version ? at.info : null;
  if (onDrive && !queued.length && upload === content && at.content === upload && Object.entries(have).every(([x, y]) => covers(onDrive.seen, x, y.n, y.h))) {
    await recordWrote(`drive:${fileId}`, upload);
    await storeSent(fileId, a, at, push(), upload, { key: verifyPrefix(a.uid) + fileId, content: onDrive.h });
    if (notes.length) {
      await deleteDocs(copyNotesKey(fileId));
      pendingNotes.delete(fileId);
    }
    return { done: true, upload, queued };
  }
  // (A merge was shown right when it was recorded – onMerged above, D-037 K0: from then on every save
  // of the open project contains it; nothing that can wait on the network comes between.)
  // Changed on Drive since it was read (another device wrote): not overwritten – merged again (#28).
  if (pos.version && movedOn(pos, await drivePos(io, fileId))) return { done: false, next: recorded, queued };
  // This write's marks (D-230): what it contains and which versions it was made from.
  let mine: (Line & { props: Record<string, string | null> }) | null = null;
  if (pos.marks) {
    // An own write that isn't in this one (another window's, not found any more) keeps its mark: written as another writer.
    const w = freeWriter(pos.marks, a.uid, ownWriter(a.uid), (x) => covers(have, x.w, x.n, x.h) || made.includes(x.h));
    const h = await contentId(upload);
    // The write noted last, tried again with nothing learned since: the same one, its number and marks too – so an
    // interrupted upload can go on (#654). Never once the file has that number (it got there, whatever came then).
    const last = sentV && !sentV.raw && sentV.h === h ? sentV.seen[w] : undefined;
    const retry = !!last && covers(sentV!.seen, w, last.n, h) && nextN(w, pos.marks) <= last.n && Object.entries(have).every(([x, y]) => sentV!.seen[x]?.n === y.n && sentV!.seen[x].h === y.h);
    const n = retry ? last!.n : nextN(w, pos.marks, have);
    const line = retry ? { h, seen: sentV!.seen, anc: sentV!.anc } : { h, seen: joinSeen({ [w]: { n, h } }, have), anc: [...new Set([...(at.info ? [at.info.h] : []), ...made])].filter((x) => x !== h).slice(0, 12) };
    mine = { ...line, props: writeMarks(pos.marks, w, { ...line, n, size: upload.length > BIG_TEXT ? (await utf8Of(upload)).length : utf8Bytes(upload) }) };
  }
  // Noted before uploading: when the upload times out but Drive carries it out, the next run knows it.
  // (Also a cancelled one may be written later: an earlier one noted here stays among the known versions.)
  const noted = { key: driveSentKey(a.uid, fileId), content: upload, ...(mine ? { info: lineInfo(mine) } : {}), updatedAt: Date.now() };
  await withHistory(mine && sentV && sentV.h !== mine.h ? [sentV] : [], (more) =>
    db.transaction('rw', db.docs, async () => {
      await db.docs.put(noted);
      await pushHistory(a.uid, fileId, more);
    }),
  ).catch(() => undefined);
  // The account signed in now is still the one this snapshot is delivered for: never uploaded with
  // another account's Drive access (G4 Z2).
  if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
  let f: Awaited<ReturnType<DriveIO['upload']>>;
  try {
    f = mine ? await io.upload(fileId, upload, mine.props, drivePlace(pos)) : await io.upload(fileId, upload);
  } catch (e) {
    // Another device wrote while the upload was interrupted: merged first, as when it is seen before uploading.
    if (e instanceof DriveMoved) return { done: false, next: recorded, queued };
    throw e;
  }
  const after = mine && f.appProperties ? parseMarks(f.appProperties) : null;
  // Another device's write came right after this one: its version is not this content's – read next time.
  const ours = !after?.head || after.head.h === mine!.h;
  const row: BaseRow = { content: upload, version: ours ? (f.version ?? (await io.version(fileId))) : '', ...(mine ? { info: lineInfo(mine, ours ? f.headRevisionId : undefined) } : {}) };
  const before = mine ? await versionOf(at.content ? at : undefined) : null;
  const prior = before ? [before] : [];
  const verify = mine ? [{ key: verifyPrefix(a.uid) + fileId, content: mine.h }] : [];
  await recordWrote(`drive:${fileId}`, upload);
  // This upload went over another device's save (told by Drive's answer, D-230): not delivered until it is brought back.
  if (after && (!ours || (await openOverwritten(a.uid, fileId, after, mine!.seen, mine!.anc)).length)) {
    // The note goes only with the base written (else the next round still knows Drive has this upload).
    if (await putBase(fileId, a, row, prior, ...verify)) await deleteDocs(driveSentKey(a.uid, fileId));
    return { done: false, next: recorded, queued };
  }
  lastSent = upload;
  await breathOver(upload);
  await storeSent(fileId, a, row, prior, upload, ...verify);
  if (notes.length) {
    await deleteDocs(copyNotesKey(fileId));
    pendingNotes.delete(fileId);
  }
  return { done: true, upload, queued };
}

const asKnown = (v: Line & { content: string }): KnownVersion => ({ h: v.h, seen: v.seen, anc: v.anc, ...(v.raw ? { raw: true } : {}), content: async () => v.content });

/**
 * The account a Drive file's rows are read and written for (D-080): each account has its own device
 * copy and merge base (`cache:` / `base:drive:<uid>:<fileId>`) – another account's never shown, sent or
 * merged against. `legacy` = it also reads the file's rows of earlier versions (no account), as a
 * fallback when it has none of its own: the account that took them over (`legacy:drive:<fileId>`).
 */
export type DriveAcc = { uid: string; legacy: boolean };

/** The signed-in account for a file; not signed in = nothing is read or written (NotReady). */
async function accountFor(fileId: string): Promise<DriveAcc> {
  const uid = currentAccount();
  if (!uid) throw new NotReady('Pro projekt z Google Disku se přihlaste.');
  return driveAcc(fileId, uid);
}

/**
 * Whether `uid` takes over the file's rows and queued snapshots of earlier versions – decided once per
 * file (recorded in one transaction; `record` false = a read-only window: decided, nothing written):
 *  - the account that owns the earlier data (restored at the first start after the update, D-078) – no other;
 *  - nobody owns it: the account that needs it – it delivers the earlier snapshots still queued (made
 *    against the earlier base, so merged against it), or has its own unsent snapshots of the file but no
 *    base of its own (saved by a version before this one, against the earlier base).
 * Nothing of earlier versions = nothing to take over. Throws when the device storage can't be read.
 */
export async function driveAcc(fileId: string, uid: string, record = true): Promise<DriveAcc> {
  const claimKey = legacyDriveClaimKey(fileId);
  const claim = (await db.docs.get(claimKey))?.content;
  if (claim) return { uid, legacy: claim === uid };
  const [c, b] = await Promise.all([db.docs.get(legacyDriveCacheKey(fileId)), db.docs.get(legacyDriveBaseKey(fileId))]);
  const items = (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => i.kind === 'drive-save');
  const oldItems = items.some((i) => !i.uid);
  if (!c && !b && !oldItems) return { uid, legacy: false };
  const owner = legacyOwner();
  const eligible = owner ? owner === uid : oldItems || (items.some((i) => i.uid === uid) && !(await db.docs.get(driveBaseKey(uid, fileId))));
  if (!eligible) return { uid, legacy: false };
  if (!record) return { uid, legacy: true };
  let mine = false;
  await db.transaction('rw', db.docs, async () => {
    const now = (await db.docs.get(claimKey))?.content;
    if (!now) await db.docs.put({ key: claimKey, content: uid, updatedAt: Date.now() });
    mine = !now || now === uid;
  });
  return { uid, legacy: mine };
}

/** Backups found not to be in their file: `<uid>:<file>:<its time>` -> the versions they were compared with. */
const notInFile = new Map<string, Set<string>>();
/** After so many of them it is not looked for any more: what is written later is further and further from it. */
const COMPARED_MAX = 15;

/**
 * A project's content is in its Drive file by what this device knows (#706) – nothing is asked: nothing of the file waits
 * here, and it is the version last sent or read, or one of those that version was made from – not an earlier one than the
 * content comes from (`rev`: work put back as it was once is not that version). `at`: of the backup it is from.
 */
export async function driveHas(uid: string, fileId: string, at: number, read: () => Promise<unknown>): Promise<boolean> {
  if (currentAccount() !== uid) return false;
  const queued = await db.sync_queue.where('key').equals(fileId).and((i) => i.kind === 'drive-save').count();
  if (queued || marked(await db.docs.get(driveCacheKey(uid, fileId)))) return false;
  const base = await versionOf(await db.docs.get(driveBaseKey(uid, fileId)));
  if (!base) return false;
  const key = `${uid}:${fileId}:${at}`;
  const not = notInFile.get(key) ?? new Set<string>();
  if (not.size >= COMPARED_MAX) return false;
  const versions = [asKnown(base), ...(await readHistory(uid, fileId)).filter((v) => base.anc.includes(v.h))].filter((v) => !not.has(v.h));
  if (!versions.length) return false;
  const project = await read();
  const json = project ? JSON.stringify(project) : '';
  // A newer app's: what this one doesn't know would not be seen.
  if (!json || tooNewJson(json) || levelOf(stampOf(json)) > APP_LEVEL) return false;
  const mine = parse(json);
  for (const v of versions) {
    const content = await v.content();
    if (content === null) continue; // not read now
    if (content && !tooNewJson(content) && readable(content)) {
      const p = parse(content);
      if (sameContent(mine, p) && (v.h === base.h || (p.rev?.version ?? 0) >= (mine.rev?.version ?? 0))) return true;
    }
    not.add(v.h);
  }
  notInFile.set(key, not);
  return false;
}

/** The account's device copy / base of a file (earlier versions' row only as its taken-over fallback). */
async function readDriveRow(kind: 'cache' | 'base', fileId: string, a: DriveAcc) {
  const own = await db.docs.get(kind === 'cache' ? driveCacheKey(a.uid, fileId) : driveBaseKey(a.uid, fileId));
  if (own || !a.legacy) return own;
  return db.docs.get(kind === 'cache' ? legacyDriveCacheKey(fileId) : legacyDriveBaseKey(fileId));
}

/** A queued Drive snapshot is the account's: its own, or one of earlier versions it took over. */
const queuedFor = (i: QueueItem, a: DriveAcc) => i.kind === 'drive-save' && (i.uid === a.uid || (!i.uid && a.legacy));

/**
 * Other versions too big for the project (images over 256 kB) kept on this device (`cimg:<record id>`)
 * – stored before the merge is written, so they are never only in memory (D-063, K2b).
 */
export async function storeDeviceOnly(report: MergeReport, ctx: ImageCtx = {}): Promise<void> {
  // Not stored = the merge isn't finished (tried again later): the record must never claim a version
  // the device doesn't have (D-065). Never deleted automatically; never over another version (#35).
  if (!report.deviceOnly.length) return;
  try {
    await putImageCopies(report.deviceOnly.map((d) => ({ rec: d.id, value: d.value, place: d.place, keptHash: d.keptHash, loc: ctx.loc, title: ctx.title, uid: ctx.uid })));
  } catch {
    throw new DeviceStorageError('druhou verzi obrázku se nepodařilo uložit v zařízení');
  }
}

/** Which project an image version kept on the device belongs to (shown in the Hub, #35). */
export interface ImageCtx {
  loc?: string;
  title?: string;
  /** A Drive project's account (a local file has none: every account sees it). */
  uid?: string;
}

/** The conflict copies this device knows (#29): announced here or made here – each told once. */
const SEEN_KEY = 'cseen';
const SEEN_MAX = 2000;

function parseSeen(row: { content?: string } | undefined): SeenCopies | null {
  try {
    const v = row?.content ? (JSON.parse(row.content) as { since?: unknown; ids?: unknown }) : null;
    if (v && typeof v.since === 'string' && Array.isArray(v.ids)) return { since: v.since, ids: v.ids.filter((x): x is string => typeof x === 'string') };
  } catch {
    /* unreadable: started again */
  }
  return null;
}

/**
 * Reads the known copies and adds `ids`, in ONE transaction (another window's ids are never lost);
 * none kept yet -> started now (older records are never announced). null = storage unusable.
 */
async function updateSeen(ids: string[] = []): Promise<SeenCopies | null> {
  let out: SeenCopies | null = null;
  const ok = await updateDoc(SEEN_KEY, (old) => {
    const s = parseSeen(old) ?? { since: new Date().toISOString(), ids: [] };
    const add = ids.filter((id) => !s.ids.includes(id));
    out = add.length ? { since: s.since, ids: [...s.ids, ...add].slice(-SEEN_MAX) } : s;
    return { content: JSON.stringify(out) };
  });
  return ok ? out : null;
}

/** Starts keeping known copies (at the app's start): a copy another device makes from now on is told when it is first seen. */
export function startCopyLog(): Promise<void> {
  return updateSeen().then(() => undefined);
}

/** Conflict copies made or announced on this device (#29): never announced (again) here. */
export function noteCopiesSeen(copies: MergeConflict[]): Promise<void> {
  if (!copies.length) return Promise.resolve();
  return updateSeen(copies.map((c) => c.id)).then(() => undefined);
}

/**
 * Of the copies a merge brought, the ones not yet announced here – known from now on, if still
 * shown (`still`). Storage unusable: all (never hidden).
 */
async function takeMergedCopies(copies: MergeConflict[], still: () => boolean): Promise<MergeConflict[]> {
  if (!copies.length) return [];
  const s = await updateSeen();
  if (!s) return still() ? copies : [];
  const known = new Set(s.ids);
  const fresh = copies.filter((c) => !known.has(c.id));
  if (!still()) return [];
  await updateSeen(fresh.map((c) => c.id));
  return fresh;
}

/**
 * Copies in an opened project this device doesn't know yet (#29) – known from now on, if it is still
 * open (`still`). Storage unusable: none (never announced repeatedly).
 */
export async function takeUnseenCopies(p: Project, still: () => boolean = () => true): Promise<MergeConflict[]> {
  const s = await updateSeen();
  if (!s) return [];
  const fresh = unseenCopies(p.mergeConflicts, s);
  if (!fresh.length || !still()) return [];
  await updateSeen(fresh.map((c) => c.id));
  return fresh;
}

/** The name of a conflict copy as created on Drive (createDriveProject's `name`), else the one asked for. */
function copyName(got: unknown, asked: string): string {
  const n = (got as { name?: unknown } | null | undefined)?.name;
  return typeof n === 'string' && n ? n : asked;
}

/** The IDs of an unfinished conflict copy of a file (D-096): a later attempt takes its folder over (no empty folder left). */
const copyPendingKey = (uid: string, fileId: string) => `pcopy:drive:${uid}:${fileId}`;

/**
 * Makes a conflict copy of a Drive file. The IDs it uses are kept on the device until it is done (a day
 * at most): an attempt that failed after making the folder is followed by one that takes that folder
 * over – also for another version (another tag) or none. An existing copy file is never overwritten
 * (`known` empty: only this attempt's own content is taken); in the trash, moved or changed = new IDs.
 * Nothing on Drive is ever deleted.
 */
async function makeCopy(io: DriveIO, fileId: string, name: string, content: string, tag: string | undefined): Promise<unknown> {
  const uid = currentAccount();
  const key = uid ? copyPendingKey(uid, fileId) : null;
  const rec = key ? parsePending(await getDoc(key)) : null;
  const ids = rec && Date.now() - rec.at < PENDING_CREATE_MS ? rec.ids : undefined;
  try {
    const got = await (io.copy ?? createDriveProject)(name, content, tag, {
      ids,
      known: [],
      onPending: async (got: DriveIds) => {
        if (key && currentAccount() === uid) await putDoc({ key, content: JSON.stringify({ name, ids: got, at: Date.now() }) });
      },
    });
    if (key) await deleteDocs(key).catch(() => undefined);
    return got;
  } catch (e) {
    // A lasting refusal (bad or gone IDs, no permission): forgotten; a passing failure keeps them.
    if (key && e instanceof DriveError && lastingRefusal(e)) {
      await deleteDocs(key).catch(() => undefined);
      // Refused for the earlier attempt's IDs only (bad, gone, taken): the next try makes new ones –
      // a passing failure, not a lasting refusal of the delivery (#185 follow-up).
      if (ids && [400, 404, 409].includes(e.status))
        throw new DriveError('Google Disk: rozpracovanou záložní kopii nešlo dokončit – zkusí se to znovu s novou.', 0);
    }
    throw e;
  }
}

/**
 * Before a conflict copy is made on Drive: the device must have room for what is recorded after it (D-244) – else every
 * try would make another copy of whatever Drive has by then. Tried with a row of that size.
 */
async function needRoom(fileId: string, a: DriveAcc, ...contents: string[]) {
  const row = { key: roomKey(a.uid, fileId), content: contents.join('') };
  const ok = (await putDoc(row)) || ((await freeHistory()) && (await putDoc(row)));
  await deleteDocs(row.key);
  if (!ok) throw new DeviceFull();
}

/** The version on Drive kept whole as a conflict copy (more conflicts than records), once per version. */
async function keepOverflowCopy(fileId: string, remote: string, remoteVersion: string, io: DriveIO, why?: string): Promise<MergeConflict | undefined> {
  const made = `${fileId}@${remoteVersion}`;
  if (conflictCopies.has(made)) return undefined;
  const title = copyTitle(fileId, tryParse(remote));
  let name = conflictCopyName(title);
  const got = await makeCopy(io, fileId, name, withoutShare(remote), remoteVersion ? made : undefined);
  // A retry finds the copy an earlier attempt made (D-082): its name is the one on Drive.
  name = copyName(got, name);
  conflictCopies.add(made);
  // Into the conflict list (K1c) like any conflict copy; told to the user.
  const note: MergeConflict = { id: copyConflictId('drive', fileId, remoteVersion || valueHash(remote)), state: 'open', kind: 'copy', copy: { file: name, src: 'drive' }, at: new Date().toISOString(), ...(authorTag() ? { by: authorTag() } : {}) };
  pendingNotes.set(fileId, unionConflicts(pendingNotes.get(fileId), [note]) ?? []);
  await putDoc({ key: copyNotesKey(fileId), content: JSON.stringify(await copyNotes(fileId)) });
  // Made here: never announced to this device as another device's copy (#29).
  await noteCopiesSeen([note]);
  void notify(
    why
      ? `${why} Je to samostatný projekt „${name}“ na Google Disku – nic se neztratilo.`
      : `Projekt na Google Disku mezitím upravilo jiné zařízení a konfliktů bylo víc, než seznam pojme. Verze z Disku je uložena celá jako samostatný projekt „${name}“ – nic se neztratilo.`,
  );
  return note;
}

/** Records of conflict copies not yet uploaded, also in memory (if the device storage failed). */
const pendingNotes = new Map<string, MergeConflict[]>();

const copyNotesKey = (fileId: string) => `cnote:drive:${fileId}`;
/** Records of conflict copies made from a Drive file (and those of a version replaced by one), waiting to reach its list. */
async function copyNotes(fileId: string): Promise<MergeConflict[]> {
  let stored: MergeConflict[] = [];
  try {
    const doc = await getDoc(copyNotesKey(fileId));
    if (doc?.content) stored = normalizeConflicts(JSON.parse(doc.content)) ?? [];
  } catch {
    /* unreadable: the ones in memory still count */
  }
  return unionConflicts(stored, pendingNotes.get(fileId)) ?? [];
}

/** A project's JSON with the noted records in its conflict list (unchanged when they're there). */
function withNotes(content: string, notes: MergeConflict[]): string {
  if (!notes.length) return content;
  const p = parse(content);
  const before = JSON.stringify(p.mergeConflicts ?? []);
  addConflicts(p, notes);
  return JSON.stringify(p.mergeConflicts ?? []) === before ? content : JSON.stringify(p);
}

/**
 * No base to merge with (storage failed before): which device changed what can't be told. The
 * version on Drive is kept as a separate project ("konflikt") before this snapshot replaces it –
 * nothing is lost (D-037, decision 2026-11-29). Its conflict list and the copy's record wait for this
 * snapshot's upload, or a newer one's (`copyNotes`). Throws when the copy can't be made (retried later).
 */
async function keepRemoteAsCopy(fileId: string, content: string, remoteVersion: string, io: DriveIO, a: DriveAcc, given?: string, line: { info?: DriveLine; push?: (Line & { content: string })[] } = {}): Promise<void> {
  const remote = given ?? (await io.read(fileId));
  let rp: Project | null = null;
  try {
    rp = parse(remote);
  } catch {
    /* not readable as a project: kept as it is */
  }
  const made = `${fileId}@${remoteVersion}`;
  let madeNote: MergeConflict | undefined;
  let title = '';
  if (remote !== content && remote.trim() && !(rp && sameWork(rp, parse(content))) && !conflictCopies.has(made)) {
    await needRoom(fileId, a, remote, content);
    title = conflictCopyName(copyTitle(fileId, rp));
    const got = await makeCopy(io, fileId, title, rp ? withoutShare(remote) : remote, remoteVersion ? made : undefined);
    // A retry finds the copy an earlier attempt made (D-082): its name is the one on Drive.
    title = copyName(got, title);
    // Even if recording the base below fails, this version is not copied again in this session.
    if (remoteVersion) conflictCopies.add(made);
    // The copy goes into the project's conflict list (other devices see it): noted on the device
    // first, joined into the upload (deliverDriveSnapshot).
    madeNote = {
      id: copyConflictId('drive', fileId, remoteVersion || valueHash(remote)),
      state: 'open',
      kind: 'copy',
      copy: { file: title, src: 'drive' },
      at: new Date().toISOString(),
      ...(authorTag() ? { by: authorTag() } : {}),
    };
    // Made here: never announced to this device as another device's copy (#29).
    await noteCopiesSeen([madeNote]);
    void notify(`Verzi projektu na Google Disku nešlo porovnat s verzí v tomto zařízení. Verze z Disku je uložena jako samostatný projekt „${title}“ – nic se neztratilo.`);
  }
  // Drive's conflict list is joined into this one, also when its version was kept as a copy: a
  // state never goes back and other devices' records stay.
  const notes = unionConflicts(unionConflicts(await copyNotes(fileId), rp?.mergeConflicts), madeNote && [madeNote]) ?? [];
  if (notes.length) pendingNotes.set(fileId, notes);
  const row = { key: copyNotesKey(fileId), content: JSON.stringify(notes) };
  // The Drive version is known now (kept or the same): a retry after a failed upload makes no
  // second copy; a later change on Drive is merged against it. Together with the records (D-244): with the
  // base alone, a newer save would go over Drive's list as if it had them. (Neither stored: tried once more with
  // what is sent – `record` in deliverDriveRound.)
  if (remoteVersion) await putBase(fileId, a, { content: remote, version: remoteVersion, info: line.info }, line.push, ...(notes.length ? [row] : []));
  else if (notes.length) await putDoc(row);
}

/**
 * The newest content of a Drive project on this device: the unsent snapshot, or the device copy
 * when that is newer (its snapshot never reached the outbox – it is queued now), or the copy
 * alone. `unsent` = waiting in the outbox (E2).
 */
async function newestOnDevice(fileId: string, a: DriveAcc, write = true): Promise<{ content?: string; unsent: boolean; known: boolean; head?: unknown }> {
  let found: { content?: string; unsent: boolean; queue: boolean };
  let head: unknown;
  try {
    found = await db.transaction('r', db.docs, db.sync_queue, async () => {
      const { newest, copy } = await driveState(fileId, a);
      const base = await readDriveRow('base', fileId, a);
      // The head of the device's line read with it (#117): what a window showing this content knows.
      head = newest ? newest.payload : base?.content || undefined;
      // A save whose snapshot never reached the outbox (marked, D-096) – whatever the times say.
      if (unqueued(newest, copy) && (newest || copy.content !== base?.content)) return { content: copy.content, unsent: true, queue: true };
      // Strictly newer: a copy written in the same millisecond as the snapshot is that same save.
      if (newest && saveInFlight(newest, copy) && copy!.updatedAt > newest.timestamp) return { content: copy!.content, unsent: true, queue: true };
      if (newest) return { content: newest.payload as string, unsent: true, queue: false };
      // Nothing queued, but the copy is newer than the last delivered / merged version: its
      // snapshot never reached the outbox.
      if (copy?.content && base?.content && copy.content !== base.content && copy.updatedAt > base.updatedAt) return { content: copy.content, unsent: true, queue: true };
      // No copy (it didn't fit, storeSent): what was sent or read last.
      if (!copy?.content && base?.content && readable(base.content)) return { content: base.content, unsent: false, queue: false };
      return { content: copy?.content, unsent: false, queue: false };
    });
  } catch {
    return { unsent: false, known: false }; // storage unreadable: nothing on the device is touched
  }
  // A read-only window (D-071) writes nothing: the window that edits the project queues it.
  if (found.queue && write) {
    try {
      await db.transaction('rw', db.docs, db.sync_queue, () => queueCopy(fileId, found.content!, a));
      head = found.content;
    } catch {
      /* storage full: still shown and kept as unsent (the base and the copy stay), saved again later */
    }
    syncQueue.flushSoon('drive');
  }
  return { content: found.content, unsent: found.unsent, known: true, head };
}

/** The device copy has no base to merge with and differs from Drive's version (both readable). */
async function lostWithoutBase(fileId: string, copy: string, remote: string, a: DriveAcc): Promise<boolean> {
  if ((await readDriveRow('base', fileId, a).catch(() => undefined))?.content) return false;
  try {
    // Any difference, the conflict list too (it is joined on delivery, never dropped).
    return !sameShared(parse(copy), parse(remote));
  } catch {
    return false;
  }
}

/**
 * Why a window restored from its backup keeps the device's version of the file as a conflict copy
 * (#490): the backup wasn't made from it (or doesn't tell which version it was made from) – never merged.
 * Followed by "Uložil jsem ji…": the last feminine noun is the other version.
 */
export const RESTORED_COPY_WHY = 'Okno se obnovilo ze zálohy a v zařízení byla jiná verze projektu, než ze které záloha vychází (nebo to záloha neuvádí). Tuto jinou verzi nešlo s obnovenou prací sloučit.';

/** A content's mark (#490): which version a backup was made from. The last one kept – a base changes rarely. */
let markMemo = { content: '', mark: '' };
export function contentMark(content: string): string {
  if (content !== markMemo.content) markMemo = { content, mark: `${content.length}.${contentHash(content)}` };
  return markMemo.mark;
}

/** Why the file's version was kept as a conflict copy: its image couldn't be stored on the device. */
const IMAGE_COPY_WHY = 'Druhou verzi obrázku se při slučování nepodařilo uložit v zařízení – druhá verze projektu je proto uložená celá.';

/** An opening overtaken by a newer one (F8): nothing was bound – the newer opening owns the project. */
/** What is on this device can't be read: a Drive project isn't opened (unsent changes could be replaced). */
export class DeviceUnreadable extends Error {
  constructor() {
    super('Úložiště v zařízení teď nejde přečíst – projekt se neotevřel, aby se nepřepsaly neodeslané změny. Zkuste to znovu.');
  }
}

/** A Drive project read to be opened (not bound yet). */
/** `newer`: Drive has a newer app's version while this device's own unsent work is shown (#128) – read-only. */
type DriveRead = {
  fileId: string;
  content: string;
  folderId: string | null;
  name: string;
  savedAt: number | null;
  write: boolean;
  uid: string;
  head?: unknown;
  /** Own work over a newer app's version (#128): that version's write level. */
  newer?: number;
  /** An older app saved it since this device knew it (#127): told by openDrive once the user decided (G4 #229). */
  older?: OlderSave | null;
  /** The content is Drive's: where it is there (#828). */
  place?: ShownPlace;
  /** Too large on Drive (#192, D-131): this device's copy is what opens – said only once it is opened. */
  tooLarge?: boolean;
};

const TOO_LARGE_COPY_MSG =
  'Projekt na Google Disku je větší než 200 MB, proto se otevřela jeho kopie z tohoto zařízení (může být starší než verze na Disku). Dokud je projekt na Disku tak velký, nic se do něj neodešle – změny zůstávají v zařízení. Uložte ho jako soubor (Soubor → Uložit jako).';

/**
 * An older app saved a project here since this device last knew it (#127, D-098): `loc` = `drive:<id>`
 * or `local:<dir>/<file>`. Told to every listener (the app shows it) after the current step (never under
 * a file's lock), once per saved version – also when the opening or save that found it did not finish,
 * so the project at `loc` may not be (or not yet be) the open one. Never for other windows of this app.
 * `lost`: the canvas parts the device's version had and the older app's doesn't (#149) – may be missing now.
 */
const olderListeners = new Set<(loc: string, lost: CanvasPart[]) => void>();
export function onOlderVersionSaved(fn: (loc: string, lost: CanvasPart[]) => void): () => void {
  olderListeners.add(fn);
  return () => olderListeners.delete(fn);
}
/** Saved versions already told (location + their stamp), in this window. */
const olderTold = new Set<string>();
/** An older app's save found: the version's key and the canvas parts it may have left out (#149). */
type OlderSave = { version: string; lost: CanvasPart[] };
/**
 * `other` saved by an older app since `base` (both JSON; anything unreadable = no), else null (#149, D-114):
 * told when that save has no canvas part the device's version had something in (whatever its level – a
 * merge with an older version gets the lower level, and a later save of that app must still be told), or
 * when an app before levels saved it (D-098: conflict versions may be shown swapped). A level-2 app that
 * lost nothing isn't told – it writes the narrow markers.
 */
function olderSince(base: string | undefined, other: string | undefined): OlderSave | null {
  if (!base || !other) return null;
  const b = stampOf(base);
  const o = stampOf(other);
  if (!savedSince(b, o)) return null;
  const lost = droppedParts(base, other);
  if (!lost.length && !(olderSaved(b, o) && levelOf(o) < LV_NARROW_MARKERS)) return null;
  return { version: `${o!.rev!.version}:${o!.rev!.updatedAt}`, lost };
}
function tellOlder(loc: string, older: OlderSave | null): void {
  if (older === null) return;
  const key = `${loc}\u0000${older.version}`;
  if (olderTold.has(key)) return;
  olderTold.add(key);
  setTimeout(() => {
    for (const fn of [...olderListeners]) {
      try {
        fn(loc, older.lost);
      } catch {
        /* a listener's failure never stops a save */
      }
    }
  }, 0);
}

/** What a Drive project's content in a window already holds (#117): see ProjectStore.syncs. */
type DriveSync = { last: string; seen: string[]; bases: string[]; opened?: string };
/** A content is in a window's record (#117): one of the versions kept whole first (the usual case), else by hash. */
function isKnown(r: DriveSync, content: unknown): boolean {
  return typeof content === 'string' && (content === r.opened || r.bases.includes(content) || r.seen.includes(contentHash(content)));
}
/** What a save knew of the device when it took its content: the window's record, else the content it last queued. */
type Known = { rec: DriveSync | null; plain: string | null };
/** How many device contents a window remembers knowing per Drive project (#117), as hashes – what it opened besides. */
const KNOWN_MAX = 64;
/** … of them kept whole, to merge a version it never showed against (#117). */
const BASES_MAX = 4;

/**
 * How far two versions of a project are apart (#117): blocks only in one of them, other parts that differ.
 * The known version nearest to one this window never showed is taken as what that version was made from.
 */
export function distance(a: Project, b: Project): number {
  // A cue's dual dialogue mark (#350, D-170) makes another block.
  const key = (x: Project['blocks'][number]) => `${x.id}\u0000${x.type}\u0000${x.text}${x.dual === 1 ? '\u0000^' : ''}${x.img ? `\u0000${imageKey(x.img)}` : ''}`;
  const ka = new Set(a.blocks.map(key));
  const kb = new Set(b.blocks.map(key));
  let d = 0;
  for (const k of ka) if (!kb.has(k)) d++;
  for (const k of kb) if (!ka.has(k)) d++;
  const ra = a as unknown as Record<string, unknown>;
  const rb = b as unknown as Record<string, unknown>;
  for (const k of new Set([...Object.keys(ra), ...Object.keys(rb)])) if (k !== 'blocks' && k !== 'rev' && JSON.stringify(ra[k]) !== JSON.stringify(rb[k])) d++;
  return d;
}

/** An opening its caller declined once the content was read – nothing was bound to it (#66). */
export class Declined extends Error {
  constructor() {
    super('Otevření souboru bylo odmítnuto.');
  }
}

export class StaleOpen extends Error {
  constructor() {
    super('Otevírání bylo nahrazeno novějším.');
  }
}

/** The folder of a new project was there already: the next name. */
class FolderTaken extends Error {}

/** Key of a location (`local:<path>`, `drive:<id>`); none in memory (F6b). */
export function locKeyOf(loc: Location): string | null {
  return loc.kind === 'local' ? `local:${loc.dir}/${loc.file}` : loc.kind === 'drive' ? `drive:${loc.fileId}` : null;
}

/** How many times a location was written by this window: of two prints being made only the later one stays. */
const wroteLast = new Map<string, number>();

/** What this device last wrote to a location, as a work print (F6b, D-066). Unreadable content: nothing. */
export async function recordWrote(loc: string, content: string, held: Held | null = null): Promise<void> {
  // Only a shared project needs it (no parsing of every autosave of the others).
  if (!content.includes('"share":{')) return;
  let print: string;
  const n = (wroteLast.get(loc) ?? 0) + 1;
  wroteLast.set(loc, n);
  try {
    const raw = JSON.parse(content) as unknown;
    await breathOver(content);
    const p = normalizeProject(raw);
    await breathOver(content);
    print = workPrint(p);
  } catch {
    return;
  }
  if (wroteLast.get(loc) !== n) return; // written again meanwhile: that one says it
  await putDoc({ key: `wrote:${loc}`, content: print, version: loc, ...(held ? { info: { held } } : {}) });
}

/** Rows stored together – all or none (D-096); false when the storage failed. */
async function putDocs(...rows: { key: string; content: string; version?: string }[]): Promise<boolean> {
  try {
    const now = Date.now();
    await db.transaction('rw', db.docs, async () => {
      for (const r of rows) await db.docs.put({ ...r, updatedAt: now });
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * A local file was renamed (#33): what this device wrote there and the sync print taken there follow it
 * (the content is the same), or the next opening of the shared project would make a needless conflict
 * copy. A print taken at another location (Save as, another copy) stays as it is. A `wrote:` row left at
 * the new path by an earlier file is dropped (it is not this file's). No new key, nothing migrated.
 */
export async function movePrints(from: string, to: string, pid: string | undefined): Promise<void> {
  if (from === to) return;
  const wrote = readPrint(await getDoc(`wrote:${from}`));
  if (wrote?.loc === from) {
    if (await putDoc({ key: `wrote:${to}`, content: wrote.print, version: to, ...(wrote.held ? { info: { held: wrote.held } } : {}) })) await deleteDocs(`wrote:${from}`);
  } else await deleteDocs(`wrote:${to}`);
  // Read and moved in one transaction: never over a print written meanwhile (e.g. by a save's noteFile).
  if (pid) {
    await updateDoc(`synced:${pid}`, (old) => {
      const synced = readPrint(old);
      if (!old || synced?.loc !== from) throw new Error('not taken here'); // aborts: nothing written
      return { ...old, content: synced.print, version: to };
    });
  }
}

/** The outbox could not store a Drive save (IndexedDB full / unavailable). */
class DeviceStorageError extends Error {
  constructor(msg = 'úložiště v zařízení je plné nebo nedostupné') {
    super(msg);
  }
}
/** The file this window read / wrote is no longer there (renamed, moved or deleted elsewhere, #52). */
export const FILE_MISSING_MSG = 'soubor projektu už na původním místě není (přejmenovaný, přesunutý nebo smazaný) – změny jsou v tomto okně a v záloze, použijte Uložit jako…';
class FileMissing extends Error {
  constructor() {
    super(FILE_MISSING_MSG);
  }
}
/** The file kept changing while this window was about to write it (another program / app instance). */
class FileBusy extends Error {
  constructor() {
    super('soubor projektu se právě mění jinde – zkusím to znovu');
  }
}
/**
 * The project file is not JSON at all – cut short or emptied (a crash, a full disk, #27). Nothing was
 * written; the user may replace exactly this content (`token`) after it is kept as a copy.
 */
export class FileDamaged extends Error {
  constructor(
    readonly where: string,
    readonly token: DamagedToken,
  ) {
    super('soubor projektu je poškozený (useknutý nebo prázdný) – nic se nepřepsalo; nahraďte ho verzí z editoru, nebo použijte Uložit jako…');
  }
}
/** What replacing a damaged project file did (#27). */
/** `scope`: the copy can't be written only because access to the folder is missing (#115). */
export type ReplaceResult = { kind: 'replaced'; copy: string } | { kind: 'copyfailed'; why: string; scope?: boolean } | { kind: 'changed' } | { kind: 'stale' };
/** Content that is a project (as opened); null = not (damaged or another file). */
function tryParse(s: string): Project | null {
  try {
    return parse(s);
  } catch {
    return null;
  }
}
function isJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}
/** One damaged content of one file (asked once each). */
const damagedKey = (d: FileDamaged) => `${d.where}|${d.token.mtime}|${d.token.len}|${d.token.hash}`;
/** The local time as a file name part: 2026-12-01 14-03-22. */
function copyLabel(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}
/** How long a local file waits for another window's write before trying again later (#52). */
const LOCAL_IO_WAIT_MS = 15_000;
/** How soon a Drive save that could not be stored on the device is tried again. */
const STORAGE_RETRY_MS = 15_000;
const STORAGE_RETRY_MAX_MS = 5 * 60_000;

/** Drive versions already kept as a conflict copy in this session (`fileId@version`). */
const conflictCopies = new Set<string>();

function readable(content: string): boolean {
  try {
    parse(content);
    return true;
  } catch {
    return false;
  }
}

/** The same of a big one, in two steps (#825). */
async function readableNow(content: string): Promise<boolean> {
  if (content.length <= BIG_TEXT) return readable(content);
  try {
    const raw = JSON.parse(content) as unknown;
    await breathOver(content);
    normalizeProject(raw);
    return true;
  } catch {
    return false;
  }
}

/** A copy is a project of its own: not bound to the original's live sharing (as in main.ts). */
function withoutShare(content: string): string {
  const o = JSON.parse(content) as Record<string, unknown>;
  delete o.share;
  return JSON.stringify(o);
}

/**
 * The Drive snapshots of a file the account may deliver, oldest first (its own and the earlier
 * versions' it took over – one line of saves, G4 C1). Throws when the queue can't be read (retried).
 */
async function driveQueued(fileId: string, a: DriveAcc): Promise<QueueItem[]> {
  return (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => queuedFor(i, a)).sort((x, y) => x.seq! - y.seq!);
}

/** The account's newest queued Drive snapshot of a file and its device copy (read inside a transaction). */
async function driveState(fileId: string, a: DriveAcc) {
  const newest = (await driveQueued(fileId, a)).pop();
  const copy = await readDriveRow('cache', fileId, a);
  return { newest, copy };
}

/**
 * A save that has written the device copy but not yet queued its snapshot (two steps in `save`):
 * the copy differs from the newest queued snapshot and is not older than it.
 */
function saveInFlight(newest: { payload: unknown; timestamp: number } | undefined, copy: { content?: string; updatedAt: number } | undefined) {
  return !!copy?.content && !!newest && copy.content !== newest.payload && copy.updatedAt >= newest.timestamp;
}

/**
 * A device copy written by a save that has not reached the outbox yet (D-096): `save` writes the copy
 * with this mark and clears it in the transaction that queues the snapshot. Any other write of the row
 * (an earlier version's too) drops the mark – then the time rules below decide, as before.
 */
function marked(copy: { content?: string; info?: unknown } | undefined): copy is { content: string; info: unknown; updatedAt: number } {
  const unq = (copy?.info as { unq?: unknown } | null | undefined)?.unq;
  return !!copy?.content && typeof unq === 'string' && unq === contentHash(copy.content);
}
/** A marked copy that is not the newest queued snapshot: its save never queued it (or is about to) – it is queued now. */
function unqueued(newest: { payload: unknown } | undefined, copy: { content?: string; info?: unknown } | undefined): copy is { content: string; info: unknown; updatedAt: number } {
  return marked(copy) && copy.content !== newest?.payload;
}
/** Queues a device copy (inside the caller's transaction over docs + sync_queue); its "not queued" mark goes with it. */
async function queueCopy(fileId: string, content: string, a: DriveAcc) {
  await db.sync_queue.add(driveItem(fileId, content, a.uid));
  const key = driveCacheKey(a.uid, fileId);
  const c = await db.docs.get(key);
  if (c?.content === content && marked(c)) await db.docs.put({ key, content, updatedAt: c.updatedAt });
}

/** Longer than a save takes: a newer copy older than this was never queued (the outbox write failed). */
const SAVE_IN_FLIGHT_MS = 10_000;

/**
 * A newer device copy whose snapshot never reached the outbox is queued now (inside the caller's
 * transaction), so it is delivered (and merged) instead of being stuck or overwritten.
 */
async function requeueLostSave(fileId: string, copy: { content?: string; updatedAt: number } | undefined, a: DriveAcc): Promise<boolean> {
  if (!copy?.content || Date.now() - copy.updatedAt < SAVE_IN_FLIGHT_MS) return false;
  await db.sync_queue.add(driveItem(fileId, copy.content, a.uid));
  return true;
}

/**
 * After an upload the device copy = what was uploaded, unless a newer snapshot is saved or being
 * saved (the copy must never go back to older content – it is what opens offline).
 */
async function repairDriveCopy(fileId: string, content: string, upload: string, a: DriveAcc) {
  try {
    await db.transaction('rw', db.docs, db.sync_queue, async () => {
      const { newest, copy } = await driveState(fileId, a);
      if (copy?.content === upload) return;
      // A save's copy not queued yet (D-096): queued, never replaced by older content.
      if (unqueued(newest, copy)) {
        await queueCopy(fileId, copy.content, a);
        return;
      }
      if (newest ? newest.payload !== content && newest.payload !== upload : !!copy?.content) return;
      if (saveInFlight(newest, copy)) {
        await requeueLostSave(fileId, copy, a);
        return;
      }
      await db.docs.put({ key: driveCacheKey(a.uid, fileId), content: upload, updatedAt: Date.now() });
    });
  } catch {
    /* storage unavailable */
  }
}

/**
 * Base, device copy and outbox after a merge – all or nothing. 'stale' = a newer snapshot than the
 * merged one is queued (nothing recorded); null = storage unavailable.
 */
async function recordDriveMerge(
  fileId: string,
  snapshot: string,
  base: BaseRow,
  merged: string,
  a: DriveAcc,
  push: (Line & { content: string })[] = [],
): Promise<number | 'stale' | null> {
  try {
    return await withHistory(push, (more) => db.transaction('rw', db.docs, db.sync_queue, async () => {
      const { newest, copy } = await driveState(fileId, a);
      // A newer save not queued yet (D-096): queued now and merged on the next run instead.
      if (unqueued(newest, copy)) {
        await queueCopy(fileId, copy.content, a);
        return 'stale' as const;
      }
      if (newest && newest.payload !== snapshot) return 'stale' as const;
      if (saveInFlight(newest, copy)) {
        await requeueLostSave(fileId, copy, a);
        return 'stale' as const;
      }
      const now = Date.now();
      await db.docs.put({ key: driveBaseKey(a.uid, fileId), ...base, updatedAt: now });
      await pushHistory(a.uid, fileId, more);
      await db.docs.put({ key: driveCacheKey(a.uid, fileId), content: merged, updatedAt: now });
      return (await db.sync_queue.add(driveItem(fileId, merged, a.uid, now))) as number;
    }));
  } catch {
    return null;
  }
}

/**
 * The write of `rewriteAt` with its marks (D-230): a write of another device it went over is brought back from
 * the file's revisions, merged in and written again.
 */
async function rewriteMarked(io: DriveIO, id: string, uid: string, read: string, next: string, line: Lineage, at: DrivePos & { marks: Marks }): Promise<'written' | 'raced' | 'changed'> {
  let { marks } = at;
  let place = drivePlace(at);
  const versions = new Map([[line.h, read]]);
  // Overwritten before this write: not its doing (the next device that saves the project brings them back).
  const before = new Set(overwritten(marks, line.seen).map((s) => s.h));
  let cur = next;
  let seen = line.seen;
  let anc = [line.h, ...line.anc];
  for (let round = 0; round < DRIVE_ROUNDS; round++) {
    let up: Awaited<ReturnType<DriveIO['upload']>>;
    const h = await contentId(cur);
    try {
      // Not this device's line of saves (its own unsent work isn't in it); an own overwritten one is never said to be contained.
      const has = seen;
      const w = freeWriter(marks, uid, writerId(deviceId, uid, 'rewrite'), (x) => covers(has, x.w, x.n, x.h));
      const n = nextN(w, marks, seen);
      seen = joinSeen({ [w]: { n, h } }, seen);
      up = await io.upload(id, cur, writeMarks(marks, w, { h, seen, anc, n, size: utf8Bytes(cur) }), place);
    } catch (e) {
      if (!round && e instanceof DriveMoved) return 'changed';
      if (!round) throw e;
      return 'raced';
    }
    if (!up.appProperties) return 'written';
    const after = parseMarks(up.appProperties);
    versions.set(h, cur);
    anc = [h, ...anc];
    if (after.head && after.head.h !== h) return 'raced';
    const lost = overwritten(after, seen, anc).filter((s) => !before.has(s.h));
    if (!lost.length) return 'written';
    try {
      for (const m of lost) {
        const got = await revisionOf(id, [m.h], io, after);
        const from = m.anc.map((x) => versions.get(x)).find((x) => x !== undefined);
        if (got === null || from === undefined || tooNewJson(got)) return 'raced';
        const res = merge3(parse(from), parse(cur), parse(got), { by: authorTag() });
        if (res.report.overflow || res.report.deviceOnly.length) return 'raced';
        cur = JSON.stringify(res.project);
        seen = joinSeen(seen, comesWith(after, m));
        anc = [...anc, m.h];
        versions.set(m.h, got);
      }
      const now = await drivePos(io, id);
      if (now.marks?.head?.h !== h || currentAccount() !== uid) return 'raced';
      marks = now.marks;
      place = drivePlace(now);
    } catch {
      return 'raced';
    }
  }
  return 'raced';
}

export class ProjectStore {
  loc: Location = { kind: 'memory' };
  /** The content last read from / written to the current location (F6b). */
  private fileAt: { loc: string; content: string } | null = null;

  /** Key of the current location (`local:<path>`, `drive:<id>`); none in memory. */
  get locKey(): string | null {
    return locKeyOf(this.loc);
  }

  /** What an image version kept on the device says about its project (#35). */
  private imageCtx(uid?: string): ImageCtx {
    return { ...(this.locKey ? { loc: this.locKey } : {}), title: this.name, ...(uid ? { uid } : {}) };
  }

  /** What is in the current location as far as this window knows (read or written last); none if unknown. */
  currentFile(): { loc: string; content: string } | null {
    return this.fileAt && this.fileAt.loc === this.locKey ? this.fileAt : null;
  }

  /** The location now holds `content` (written by this device): remembered, and the host told. */
  private fileWritten(loc: Location, content: string, held: Held | null = null) {
    const key = locKeyOf(loc);
    if (!key) return;
    if (this.loc === loc) this.fileAt = { loc: key, content };
    void recordWrote(key, content, held);
    this.host.fileWritten?.(key, content);
  }

  /**
   * Merge bases of THIS window per location key (`local:<path>`, F9 / D-070): what this window last
   * read from or wrote to the file. The device's `base:` row in IndexedDB is shared by all windows –
   * it is only a signal (another window wrote) and the fallback when this window has no base of its own.
   */
  private bases = new Map<string, { content: string; version: string }>();

  private fileOpened(content: string) {
    const key = this.locKey;
    this.fileAt = key ? { loc: key, content } : null;
  }
  name = 'Bez názvu';
  private timer = 0;
  /** Saves that failed in a row because the device storage was full (retry back-off). */
  private storageRetries = 0;
  /** Quiet time before the pending autosave (the shortest asked for since the last save). */
  private quietMs = AUTOSAVE_DELAY;
  private saving: Promise<boolean> | null = null;
  private again = false;
  pending = false;
  /**
   * Changes marked so far (#114): a save clears `pending` only when none came after it took its
   * content – a change made while the file is written stays unsaved until it is written too.
   */
  private edits = 0;
  /** `edits` of a project bound from a backup with nothing unsaved, its file not readable (#841); -1 = none. */
  private sameAt = -1;
  private markPending() {
    this.pending = true;
    this.edits++;
  }
  savedAt = 0;
  error: string | null = null;

  private locks: ProjectLocks | null;
  private queue: SyncQueue;
  private localIoWaitMs: number;
  private driveIoWaitMs: number;
  private startIoWaitMs: number;
  private verifyMs: number;
  /** A local rename running in this window: saves wait for it (they then write to the new path, #52). */
  private renaming: Promise<void> | null = null;
  /**
   * Other versions of images of a merge already shown being kept (#35): no save may queue what is shown
   * (it has only this device's version) before they are safe – not storable = detached instead (D-097).
   */
  private keeping: Promise<void> | null = null;
  /** Local files renamed meanwhile (by this or another window): old location key -> where it is now (#52). */
  private moves = new Map<string, { loc: Location; name: string }>();
  /** Lock keys of local files another window reported renamed: never re-created here (#52). */
  private movedAway = new Set<string>();
  /** The app's own file commands (D-075): unknown until tried, false = not here (iPadOS) – the fs plugin writes. */
  private native: boolean | undefined;
  /** Editing is being handed over to another window: nothing new is accepted (D-071). */
  private handing = false;
  /** The window that edited the project left – editing can continue here (D-071). */
  private lockFree = false;
  /** Why this window is read-only: the project was edited elsewhere when opened, or editing was taken over. */
  /** 'lost': another window forced editing away (#53); `lostCopy` says what became of the unsaved work here. */
  lockNote: 'opened' | 'handed' | 'lost' = 'opened';
  /** After a forced take-over (#53): the unsaved work kept as a conflict copy, nothing unsaved, or not kept. */
  lostCopy: 'copy' | 'none' | 'failed' = 'none';
  /** The shown project was loaded while holding its lock (only then may it be written, D-071). */
  private loadedOwn = false;
  /** Editing was taken over from another window and the project not loaded since. */
  private takenOver = false;
  /** Openings of a Drive project running in this window (a newer one keeps the lock of an overtaken one). */
  private openingKeys = new Map<string, number>();
  /** This Drive project is being opened here (not bound yet). */
  isOpening(key: string): boolean {
    return this.openingKeys.has(key);
  }
  /**
   * The account a Drive project was opened (or created) under: its device copy, base and saves are that
   * account's (D-080). Another account signed in now = read-only until it is back (what was typed is saved
   * under it first).
   */
  driveAccount: string | null = null;

  constructor(
    private host: StoreHost,
    private driveIO: DriveIO = DRIVE_IO,
    opts: StoreOptions = {},
  ) {
    this.locks = opts.locks?.supported ? opts.locks : null;
    this.queue = opts.queue ?? syncQueue;
    this.localIoWaitMs = opts.localIoWaitMs ?? LOCAL_IO_WAIT_MS;
    this.driveIoWaitMs = opts.driveIoWaitMs ?? DRIVE_IO_WAIT_MS;
    this.startIoWaitMs = opts.startIoWaitMs ?? START_IO_WAIT_MS;
    this.verifyMs = opts.verifyMs ?? DRIVE_VERIFY_MS;
    // Outbox delivery of Drive saves (latest snapshot per file, with conflict merge).
    this.queue.register('drive-save', (items) => this.deliverQueued(items));
    this.locks?.setHandOver(
      (key) => this.handOver(key),
      (key) => this.handedOver(key),
      (key, shared) => this.lockTaken(key, shared),
    );
    // Forced take-over (#53): the lock generation lives in the device's storage, checked by every write.
    this.locks?.setGenStore(
      {
        read: async (k) => {
          const c = (await db.docs.get(lockGenKey(k)))?.content;
          return typeof c === 'string' ? c : null;
        },
        write: async (k, gen) => {
          await db.docs.put({ key: lockGenKey(k), content: gen, updatedAt: Date.now() });
        },
      },
      (key) => void this.lockLost(key),
    );
    this.locks?.setMoved((key, to) => void this.localMoved(key, to));
    this.locks?.setDropped((key) => void this.droppedElsewhere(key));
    this.verifyLeft(currentAccount());
    onAccountChange((uid) => {
      this.verifyLeft(uid);
      if (this.loc.kind !== 'drive') return;
      // Typed but not saved yet: saved now – under the account the project belongs to (sent when it is back).
      if (this.pending && this.accountLocked) void this.saveCurrent(() => this.loc.kind === 'drive');
      this.lockChanged();
    });
  }

  /** A Drive project of another account than the one signed in now (or none): read-only (D-080). */
  get accountLocked(): boolean {
    return this.loc.kind === 'drive' && (!this.driveAccount || this.driveAccount !== currentAccount());
  }

  // ------------------------------------------------------------------ project lock (D-071)

  /** The edit lock of the open project: a Drive project's, or a shared local file's (D-203); null = every window edits (D-074). */
  get editKey(): string | null {
    return this.loc.kind === 'drive' ? `drive:${this.loc.fileId}` : this.loc.kind === 'local' ? this.localEdit : null;
  }

  /**
   * The lock key of the open local file when its project is shared (#581, D-203); null = not shared. Two live
   * windows with one file would bring each other's text into the shared document twice – by the file and live.
   */
  private localEdit: string | null = null;

  /** Another window edits the project at `loc` now (its edit lock). Unknown = false (opening decides again). */
  async editedElsewhere(loc: Location): Promise<boolean> {
    const k = loc.kind === 'drive' ? `drive:${loc.fileId}` : loc.kind === 'local' ? localLockKey(loc.dir, loc.file) : null;
    return !!k && !!this.locks && (await this.locks.editedElsewhere()).has(k);
  }

  /**
   * Sharing of the open project is being turned on here (D-203): a local file is edited by this window only from
   * now on (the others turn read-only, `sharedElsewhere`). False = another window shares it, or the project changed.
   */
  async claimShared(): Promise<boolean> {
    const loc = this.loc;
    if (!this.locks || loc.kind !== 'local') return !this.readOnly;
    if (this.localEdit && this.lockState !== 'own') return false;
    const k = localLockKey(loc.dir, loc.file);
    if (this.localEdit) {
      // Still held from a sharing that ended or failed: a save running now must not give it up any more.
      this.endKey = null;
    } else {
      const ok = await this.locks.acquire(k, 300, true);
      if (this.loc !== loc || this.localEdit) {
        if (ok && this.editKey !== k) this.locks.release(k);
        return false;
      }
      if (!ok) return false;
      this.localEdit = k;
      this.endKey = null;
      this.loadedOwn = true; // what is shown is this window's own work, as saved until now
      this.lockFree = false;
      this.lockNote = 'opened';
      this.lockChanged();
    }
    // What the other windows save now is merged here before the shared copy is made of the project.
    await new Promise((r) => setTimeout(r, JOIN_WAIT_MS));
    const still = () => this.loc === loc && this.localEdit === k;
    if (still()) await this.saveCurrent(still);
    if (still() && this.lockState === 'own') return true;
    // Renamed meanwhile: the lock went along to the new path – not shared now, so not kept.
    if (this.localEdit) void this.unshared();
    return false;
  }

  /** The open project may become shared here: a local file's lock is held (`claimShared`; without Web Locks as before). */
  get holdsShared(): boolean {
    return !this.locks || this.loc.kind !== 'local' ? !this.readOnly : !!this.localEdit && this.lockState === 'own';
  }

  /** Sharing ended here (D-203): once the file says so too, a local file may be edited in every window again (D-074). */
  async unshared(): Promise<void> {
    const k = this.localEdit;
    // (Also while handing over: refused, the lock is given up after a later save.)
    if (!k || (this.lockState !== 'own' && this.lockState !== 'handing') || this.host.project().share) return;
    this.endKey = k; // not saved now: given up after the save that succeeds later
    await this.saveCurrent(() => this.endKey === k && this.localEdit === k && !this.host.project().share);
  }

  /** The lock to give up once the file is saved without the sharing (`unshared`). */
  private endKey: string | null = null;
  private endShared() {
    const k = this.endKey;
    if (!k || this.localEdit !== k || this.lockState !== 'own' || this.host.project().share) return;
    this.endKey = null;
    this.localEdit = null;
    this.loadedOwn = false;
    this.locks?.release(k);
    this.lockChanged();
  }

  /** Files another window said it is sharing – also before this window follows their rename (D-203). */
  private saidShared = new Set<string>();

  /** The location `sharedElsewhere` runs for, and whether the other window said it is sharing the project. */
  private joining: { loc: Location; sure: boolean } | null = null;

  /**
   * Another window took the lock of the local file open here, not shared until now (D-203). When it shares the
   * project (`sure`: it said so; else the file says it): what was typed is saved into the file first (that window
   * merges it), then read-only. Not saved = kept as a copy, as after a forced take-over. A Bible entry being
   * edited is waited for – until then this window saves into the file only (it isn't live), nothing comes twice.
   */
  private async sharedElsewhere(key: string, sure: boolean) {
    const loc = this.loc;
    if (loc.kind !== 'local') return;
    // Used once: a sharing that ended says nothing about the next lock.
    if (this.saidShared.delete(key)) sure = true;
    if (this.joining?.loc === loc) {
      this.joining.sure ||= sure;
      return;
    }
    const join = (this.joining = { loc, sure });
    const here = () => this.loc === loc && !this.localEdit;
    try {
      while (this.host.prepareHandOver?.()) {
        await new Promise((r) => setTimeout(r, JOIN_RETRY_MS));
        if (!here()) return;
      }
      if (!join.sure && !(await this.fileShared(loc))) return;
      if (!(await this.editedElsewhere(loc)) || !here()) return;
      const ok = await this.flush(here).catch(() => false);
      // Renamed by the other window right now: its message comes in a moment (`localMoved` decides for the new path).
      for (let i = 0; !ok && this.error === FILE_MISSING_MSG && here() && i < 20; i++) await new Promise((r) => setTimeout(r, 100));
      if (!here()) return;
      this.localEdit = key;
      if (!ok || this.pending) {
        this.loadedOwn = true;
        return await this.lockLost(key);
      }
      this.loadedOwn = false;
      this.lockFree = false;
      this.lockNote = 'opened';
      this.watchLock();
      this.lockChanged();
      if (this.host.project().share) await this.host.afterHandOver?.().catch(() => undefined);
    } finally {
      if (this.joining === join) this.joining = null;
    }
  }

  /** The local file holds a shared project; not readable = yes (the lock held elsewhere decides). */
  private async fileShared(loc: Location & { kind: 'local' }): Promise<boolean> {
    try {
      const { join } = await import('@tauri-apps/api/path');
      return !!tryParse(await this.peekLocal(await join(loc.dir, loc.file)))?.share;
    } catch {
      return true;
    }
  }

  /** The open local file was renamed to `l` in this window: its lock follows (never without one in between). */
  private async moveEditLock(l: Location & { kind: 'local' }) {
    const old = this.localEdit;
    const next = localLockKey(l.dir, l.file);
    if (!this.locks || !old || this.loc !== l || next === old) return;
    const ok = await this.locks.acquire(next, 300);
    if (this.loc !== l || this.localEdit !== old) {
      if (ok && this.editKey !== next) this.locks.release(next);
      return;
    }
    this.localEdit = next;
    if (this.endKey === old) this.endKey = next;
    this.locks.release(old);
    // Another window holds the new path: editing is gone (what isn't saved is kept as a copy, the live session ends).
    if (!ok) return void this.lockLost(next);
    this.lockChanged();
  }

  /** The lock's state for the user: held only until the project being opened is loaded is no take-over that did not finish (#819). */
  get lockSaid(): LockState {
    const s = this.lockState;
    return s === 'taking' && !this.takenOver ? 'none' : s;
  }

  get lockState(): LockState {
    const k = this.editKey;
    if (!this.locks || !k) return 'none';
    if (!this.locks.holds(k)) return this.lockFree ? 'free' : 'elsewhere';
    if (!this.loadedOwn) return 'taking';
    return this.handing ? 'handing' : 'own';
  }

  /** Another window edits the project (or editing is being handed over), another account's, or a newer app's: nothing is written here. */
  get readOnly(): boolean {
    return this.lockReadOnly || this.accountLocked || !!this.newer;
  }

  /**
   * Locations where a newer app's version was found under the open project (#128, D-099): its own
   * content is shown (it has nothing of the newer app's), kept on the device / as a copy – never written there.
   */
  private newerAt = new Set<string>();
  /** The last new Drive project that wasn't finished: what was shown and the stamp it was sent with (#654). */
  private triedCreate: { uid: string; name: string; shown: string; rev: NonNullable<Project['rev']> } | null = null;

  /**
   * A newer EZDraft wrote the project (#128, D-099) – read-only: 'opened' = what is shown is its version
   * (this app can't keep all of it: never saved, only Save as a copy); 'found' = it was found where the
   * project is saved while this window's own work is shown (that work waits on the device / in a copy).
   */
  get newer(): 'opened' | 'found' | null {
    if ((this.host.writeLevel?.() ?? 1) > APP_LEVEL) return 'opened';
    const k = this.locKey;
    return k && this.newerAt.has(k) ? 'found' : null;
  }

  /** A newer app's version found where the open project is saved (#128): read-only from now on. */
  private foundNewer(key: string) {
    if (this.newerAt.has(key)) return;
    this.newerAt.add(key);
    this.host.newerSeen?.(key);
    clearTimeout(this.timer);
    this.timer = 0;
    // Drive: what was typed before it was found still goes to the device and the outbox (delivered and merged
    // once this app is updated – nothing reaches the newer version before).
    if (this.pending && this.loc.kind === 'drive') {
      this.savingFound = true;
      void this.saveCurrent(() => this.locKey === key).finally(() => (this.savingFound = false));
    }
    this.lockChanged();
  }

  /** The last save of a Drive project's own work after a newer app's version was found (#128) is running. */
  private savingFound = false;

  /** Nothing may be saved: a newer app's version shown, or found (except the last save of what was typed, Drive). */
  private get newerBlocks(): boolean {
    const n = this.newer;
    return !!n && !(n === 'found' && this.savingFound && this.loc.kind === 'drive');
  }

  /**
   * Saving found a newer app's version in the local file (#128): nothing is written there. This window's
   * work is kept as a conflict copy (D-065) and the window turns read-only. True = the work is safe in the
   * copy (nothing left to save – switching projects or closing goes on); false = not kept, still unsaved
   * (the window's backup keeps it; Save as).
   */
  private async newerFile(loc: Location, where: string): Promise<boolean> {
    const kept = this.host.saveConflictCopy ? await this.host.saveConflictCopy(this.host.project(), NEWER_COPY_WHY).catch(() => false) : false;
    if (this.loc !== loc) return false;
    // The copy was taken now: it has whatever was typed during the save too.
    const ok = kept === true || (typeof kept === 'object' && 'name' in kept);
    if (ok) {
      this.pending = false;
      this.error = null;
    } else this.error = 'soubor projektu uložila novější verze EZDraftu a vaše změny se nepodařilo uložit jako kopii – uložte je přes Soubor → Uložit jako';
    // Read-only from now on – the bar says whether the work is in the copy (after the result is known).
    this.foundNewer(`local:${where}`);
    return ok;
  }

  /** Why nothing can be changed here, for a refused action (rename, the conflict panel). */
  get readOnlyWhy(): string {
    if (this.newer) return NEWER_MSG;
    if (this.accountLocked) return 'Projekt patří účtu, který tu teď není přihlášený – přihlaste se jím.';
    return LOCKED_MSG;
  }

  /** Read-only because another window edits the project (D-071) – not because of the account. */
  get lockReadOnly(): boolean {
    const s = this.lockState;
    return s !== 'none' && s !== 'own';
  }

  /** Not even a save of what was typed may be written (the lock is not this window's). */
  private get locked(): boolean {
    const s = this.lockState;
    return s === 'elsewhere' || s === 'free' || s === 'taking';
  }

  private lockChanged() {
    this.host.lockChanged?.();
    this.host.changed();
  }

  /** Read-only: learn when nobody edits the project any more (offered „Pokračovat v úpravách“). */
  private watchLock() {
    const k = this.editKey;
    if (!this.locks || !k || this.locks.holds(k)) return;
    this.locks.watchFree(k, () => {
      if (this.editKey !== k || this.locks?.holds(k)) return;
      this.lockFree = true;
      this.lockChanged();
    });
  }

  /** Another window took the project's lock: nobody's offer to continue holds any more (D-071). */
  private lockTaken(key: string, shared = false) {
    if (shared) this.saidShared.add(key);
    // The local file open here is shared by another window from now on (D-203).
    if (this.loc.kind === 'local' && !this.localEdit && localLockKey(this.loc.dir, this.loc.file) === key) return void this.sharedElsewhere(key, shared);
    if (this.editKey !== key || !this.lockFree || this.locks?.holds(key)) return;
    this.lockFree = false;
    this.watchLock();
    this.lockChanged();
  }

  /** Takes the lock of the open project when free (a backup bound to it at start-up). True = may write. */
  async claimLock(): Promise<boolean> {
    const l = this.loc;
    if (this.locks && l.kind === 'local' && !this.localEdit && (this.host.project().share || (await this.editedElsewhere(l)))) {
      if (this.loc !== l) return false;
      this.localEdit = localLockKey(l.dir, l.file);
    }
    const k = this.editKey;
    if (!this.locks || !k) return true;
    const ok = await this.locks.acquire(k, 300);
    if (this.editKey !== k) {
      if (ok) this.locks.release(k); // another project opened meanwhile
      return false;
    }
    if (ok) {
      this.lockFree = false;
      this.loadedOwn = true; // the content shown (the backup) is what gets saved, as before (D-071)
    } else this.watchLock();
    this.lockChanged();
    return ok;
  }

  /**
   * Takes editing of the open Drive project over (the window that edits it saves first). Ok = this
   * window holds the lock – the project must be loaded again (what the other window saved): until
   * then it stays read-only ('taking').
   */
  async takeOver(): Promise<{ ok: true } | { ok: false; why: string }> {
    const k = this.editKey;
    if (!this.locks || !k) return { ok: true };
    const keep = await this.keepLostWork();
    if (keep) return { ok: false, why: keep };
    if (this.editKey !== k) return { ok: false, why: 'Mezitím se otevřel jiný projekt.' };
    const r = await this.locks.takeOver(k);
    if (this.editKey !== k) {
      if (r.ok) this.locks.release(k);
      return { ok: false, why: 'Mezitím se otevřel jiný projekt.' };
    }
    if (r.ok) {
      this.lockFree = false;
      this.lockNote = 'opened';
      this.takenOver = true;
    } else this.watchLock();
    this.lockChanged();
    return r;
  }

  /**
   * The window editing the project is known to notice a forced take-over (#53). False = possibly an older
   * app's: what it saves later is merged with the work here (D-096), not refused.
   */
  get forceAware(): boolean {
    const k = this.editKey;
    return !!k && !!this.locks?.holderAware(k);
  }

  /** Editing can be forced over from a window that doesn't answer (#53). */
  get canForce(): boolean {
    return !!this.locks?.canForce && !!this.editKey;
  }

  /**
   * Forces editing of the open Drive project over from a window that doesn't answer (#53, confirmed by
   * the user): that window's writes are refused from now on. Ok = the project must be loaded again (as
   * after `takeOver`).
   */
  async forceTakeOver(): Promise<{ ok: true } | { ok: false; why: string }> {
    const k = this.editKey;
    if (!this.locks || !k) return { ok: true };
    const keep = await this.keepLostWork();
    if (keep) return { ok: false, why: keep };
    if (this.editKey !== k) return { ok: false, why: 'Mezitím se otevřel jiný projekt.' };
    const r = await this.locks.forceTakeOver(k);
    if (this.editKey !== k) {
      if (r.ok) this.locks.release(k);
      return { ok: false, why: 'Mezitím se otevřel jiný projekt.' };
    }
    if (r.ok) {
      this.lockFree = false;
      this.lockNote = 'opened';
      this.takenOver = true;
    } else this.watchLock();
    this.lockChanged();
    return r;
  }

  /**
   * Before a window that lost editing (#53) takes it again: what was typed and is kept nowhere (its copy
   * failed) goes to a copy first – loading the project would replace it. Null = may go on, else why not.
   */
  private async keepLostWork(): Promise<string | null> {
    if (this.lockNote !== 'lost' || !this.pending) return null;
    const kept = this.host.saveConflictCopy ? await this.host.saveConflictCopy(this.host.project(), LOST_COPY_WHY).catch(() => false) : false;
    if (kept === true || (typeof kept === 'object' && 'name' in kept)) {
      this.pending = false;
      this.error = null;
      this.lostCopy = 'copy';
      this.lockChanged();
      return null;
    }
    return 'Vaše neuložené změny se nepodařilo uložit jako kopii – uložte je nejdřív přes Soubor → Uložit jako (převzetím by se nahradily).';
  }

  /**
   * The lock generation is still the one this window saw when it took the lock (#53) – checked in the
   * transaction of a write. False = another window forced editing away: nothing is written.
   */
  private async genOk(loc: Location): Promise<boolean> {
    return loc.kind !== 'drive' || this.genKept(`drive:${loc.fileId}`);
  }

  private async genKept(k: string | null): Promise<boolean> {
    if (!this.locks || !k) return true;
    const mine = this.locks.genOf(k);
    if (mine === undefined) return true; // never learned here: as before
    const now = (await db.docs.get(lockGenKey(k)))?.content;
    return (typeof now === 'string' ? now : null) === mine;
  }

  /**
   * Another window forced editing of `key` away (#53 – the lock was stolen, or a write found a newer lock
   * generation): read-only from now on, nothing more is saved here; what was typed and not saved is kept
   * as a conflict copy (the device's copies, D-097), else the window keeps it and asks for Save as.
   */
  private async lockLost(key: string) {
    if (this.editKey !== key || (this.lockNote === 'lost' && !this.loadedOwn)) return;
    clearTimeout(this.timer);
    this.timer = 0;
    if (this.locks?.holds(key)) this.locks.release(key);
    this.loadedOwn = this.takenOver = false;
    this.handing = false;
    this.lockFree = false;
    this.lockNote = 'lost';
    this.lostCopy = 'none';
    this.lockChanged();
    // A save running now is refused (the generation): it leaves the work pending – kept by the copy.
    if (this.saving) await this.saving.catch(() => false);
    if (this.editKey !== key) return;
    if (this.pending) {
      const kept = this.host.saveConflictCopy ? await this.host.saveConflictCopy(this.host.project(), LOST_COPY_WHY).catch(() => false) : false;
      if (this.editKey !== key) return;
      const ok = kept === true || (typeof kept === 'object' && 'name' in kept);
      this.lostCopy = ok ? 'copy' : 'failed';
      if (ok) {
        this.pending = false;
        this.error = null;
      } else this.error = LOST_UNSAVED;
    }
    this.watchLock();
    this.lockChanged();
    // Its live session ends (as after handing editing over).
    await this.host.afterHandOver?.().catch(() => undefined);
  }

  /** Gives the lock `key` (`editKey`) up when it is held but its content not loaded (taking over ended without loading). */
  releaseLock(key: string) {
    const k = this.editKey;
    if (!this.locks || !k || k !== key || !this.locks.holds(k) || this.loadedOwn) return;
    clearTimeout(this.timer);
    this.timer = 0;
    this.pending = false;
    this.takenOver = false;
    if (this.openingKeys.has(k)) return; // opened again meanwhile, counting on the lock: decided when that ends (`notOpened`)
    this.locks.release(k);
    this.watchLock();
    this.lockChanged();
  }

  /** Another window asks for editing: what was typed is saved first; refused when it can't be. */
  private async handOver(key: string): Promise<{ ok: true } | { ok: false; why: string }> {
    if (this.editKey !== key) return { ok: true };
    const why = this.host.prepareHandOver?.() ?? null;
    if (why) return { ok: false, why };
    this.handing = true;
    this.lockChanged();
    let ok = true;
    try {
      ok = await this.flush(() => this.editKey === key);
    } catch {
      ok = false;
    }
    if (!ok || this.pending) {
      this.handing = false;
      this.lockChanged();
      return { ok: false, why: `Druhé okno nemohlo uložit poslední změny${this.error ? ` (${this.error})` : ''} – úpravy zůstávají tam.` };
    }
    return { ok: true };
  }

  /** Editing went to another window: read-only now (its live session ended before the other window starts). */
  private async handedOver(key: string) {
    this.handing = false;
    if (this.editKey !== key) return;
    this.endKey = null;
    this.loadedOwn = this.takenOver = false;
    this.lockNote = 'handed';
    this.lockFree = false;
    this.watchLock();
    this.lockChanged();
    await this.host.afterHandOver?.().catch(() => undefined);
  }

  get autosaves(): boolean {
    return this.loc.kind !== 'memory';
  }

  /** Human description of the location (Hub, status bar). */
  get where(): string {
    if (this.loc.kind === 'local') return this.loc.dir;
    if (this.loc.kind === 'drive') return `Google Disk › AIDraft › ${this.name}`;
    return 'Neuloženo';
  }

  /** `sharedKey`: the edit lock of a local file whose project is shared (D-203). */
  set(loc: Location, name: string, sharedKey: string | null = null) {
    // The previous project's lock is given up (another window may edit it now, D-071).
    const prevKey = this.editKey;
    const nextKey = loc.kind === 'drive' ? `drive:${loc.fileId}` : loc.kind === 'local' ? sharedKey : null;
    if (this.locks && prevKey && prevKey !== nextKey) {
      this.locks.release(prevKey);
      this.locks.stopWatch(prevKey);
    }
    // The new location's base and the previous one's (restoreAfterFailedOpen returns to it) are kept.
    const keep = new Set([locKeyOf(loc), locKeyOf(this.loc)]);
    for (const k of [...this.bases.keys()]) if (!keep.has(k)) this.bases.delete(k);
    for (const k of [...this.syncs.keys()]) if (!keep.has(`drive:${k.slice(k.indexOf(':') + 1)}`)) this.syncs.delete(k);
    this.fileAt = null;
    clearTimeout(this.timer);
    this.timer = 0;
    this.loc = loc;
    this.localEdit = loc.kind === 'local' ? sharedKey : null;
    this.name = name;
    this.pending = false;
    this.sameAt = -1;
    this.error = null;
    this.copyFailTold = false;
    this.wholeKept.clear();
    // Told again by the opening that binds a backup (#490).
    this.restoredBase = null;
    this.savedAt = loc.kind === 'memory' ? 0 : Date.now();
    this.driveAccount = loc.kind === 'drive' ? currentAccount() : null;
    if (prevKey !== nextKey) {
      this.lockFree = false;
      this.lockNote = 'opened';
      this.loadedOwn = this.takenOver = false;
      this.lastQueued = null;
      this.refusedNewest = null;
    }
    this.handing = false;
    this.watchLock();
    this.host.lockChanged?.();
    this.host.changed();
  }

  snapshot(): StoreSnapshot {
    return { loc: this.loc, driveAccount: this.driveAccount, ownLock: this.lockState === 'own', sharedKey: this.localEdit, name: this.name, pending: this.pending, savedAt: this.savedAt, error: this.error, restoredBase: this.restoredBase, ...(this.goneUnchanged ? { goneAt: this.edits } : {}) };
  }

  /**
   * Opening another project failed. The store must never stay bound to a file whose content isn't
   * the open project:
   *  - `replaced` (the open project was replaced, even partly): detached – nothing is autosaved
   *    anywhere (neither the previous nor the new file / Drive project);
   *  - otherwise the open project is still the previous one: its binding and save state come back
   *    exactly as they were (a save that failed stays visible and is tried again).
   * The outbox is not touched: what is queued is content that was really saved.
   */
  restoreAfterFailedOpen(s: StoreSnapshot, replaced: boolean) {
    // A binding given up meanwhile (a merge couldn't be shown, D-096) is never returned to: stays unsaved.
    if (replaced || s.loc === this.abandoned) {
      this.set({ kind: 'memory' }, this.name);
      return;
    }
    // Its file is gone and something was written in it meanwhile: unsaved, nowhere else (#841).
    if (s.goneAt !== undefined && s.goneAt !== this.edits) s = { ...s, pending: true };
    clearTimeout(this.timer);
    this.timer = 0;
    // The lock of a project bound meanwhile is given up (D-071).
    const cur = this.editKey;
    // Renamed meanwhile (#52): back to where the file is now, never to the old path.
    const moved = locKeyOf(s.loc) ? this.moves.get(locKeyOf(s.loc)!) : undefined;
    const to = moved?.loc ?? s.loc;
    const back = to.kind === 'drive' ? `drive:${to.fileId}` : to.kind === 'local' && s.sharedKey ? localLockKey(to.dir, to.file) : null;
    if (this.locks && cur && cur !== back) {
      this.locks.release(cur);
      this.locks.stopWatch(cur);
    }
    this.loc = to;
    this.localEdit = to.kind === 'local' ? back : null;
    // Shared by another window while the other project was being opened (D-203).
    if (to.kind === 'local' && !back)
      void this.editedElsewhere(to).then((yes) => {
        if (yes && this.loc === to && !this.localEdit) void this.sharedElsewhere(localLockKey(to.dir, to.file), false);
      });
    this.name = moved?.name ?? s.name;
    this.driveAccount = s.driveAccount ?? null;
    this.savedAt = s.savedAt;
    this.error = s.error;
    // The backup's version of the file (#490): only for that file (a rename meanwhile drops it – a copy, never a loss).
    this.restoredBase = s.restoredBase ?? null;
    this.pending = false;
    this.sameAt = s.goneAt ?? -1;
    if (this.locks && back && cur !== back) {
      // The other project's state belongs to it: this one's comes back with its own lock.
      this.lockFree = false;
      this.lockNote = 'opened';
      this.loadedOwn = this.takenOver = false;
      // It was edited here: its lock (given up when the other project was bound) taken again when
      // free – the content shown is still its own. Read-only before: stays read-only (what is shown
      // may be older than what the other window saved).
      if (s.ownLock) {
        void this.claimLock().then((ok) => {
          if (ok && s.pending && this.loc === s.loc) this.changed();
          if (ok) this.host.editingBack?.(); // its live copy again
        });
      } else {
        this.watchLock();
        this.lockChanged();
      }
      return;
    }
    // Unsaved changes of that project: saved (to its own location) again – or, read-only because of a newer
    // app's version (#128), still unsaved (never taken for saved: switching asks again, the backup keeps them).
    if (s.pending && this.newer) {
      this.pending = true;
      this.host.changed();
    } else if (s.pending) this.changed();
    else this.host.changed();
  }

  /**
   * Something in the project changed – autosave once things are quiet for a moment: `delayMs` after
   * the last change (e.g. longer for collaborators' changes on Google Drive). While changes keep
   * coming the shortest delay asked for since the last save is used (a local edit is never slowed
   * down by a collaborator's change).
   */
  changed(delayMs = AUTOSAVE_DELAY) {
    // Locked by the account only: what was typed is still saved (retried) under the project's account (G4 C7).
    if (!this.autosaves || this.lockReadOnly || this.newer || (this.accountLocked && !this.driveAccount)) return;
    this.markPending();
    this.quietMs = this.timer ? Math.min(this.quietMs, delayMs) : delayMs;
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => {
      this.timer = 0;
      void this.save();
    }, this.quietMs);
    this.host.changed();
  }

  /**
   * The tab is being hidden or closed (#720): an own change waiting for its quiet moment is saved at once. Others'
   * changes and retries keep their longer wait – nothing is sent more often.
   */
  saveNow() {
    if (this.timer && this.quietMs <= AUTOSAVE_DELAY) void this.save();
  }

  /**
   * Bound from a backup because its file couldn't be read; `work` = the backup holds unsaved work. Saved into the file
   * when possible. Without work and with the file gone nothing is unsaved (#841): leaving asks nothing until something changes.
   */
  restoredFromBackup(work: boolean) {
    this.changed();
    if (!work && this.pending && this.loc.kind === 'local') this.sameAt = this.edits;
  }

  /** The save failed only because the file is gone, and nothing was unsaved (`restoredFromBackup`): may be left without a question. */
  get goneUnchanged(): boolean {
    return !this.pending && this.edits === this.sameAt && this.error === FILE_MISSING_MSG;
  }

  /** Writes the project to its location now (Drive: to the local database + outbox). */
  async save(): Promise<boolean> {
    clearTimeout(this.timer);
    this.timer = 0;
    // A newer app's version (#128): its content is never saved here; own work found over one waits (device / copy).
    if (!this.autosaves || this.locked || this.newerBlocks) return false;
    // A rename in this window first: this save then writes to the new path (#52).
    if (this.renaming) {
      while (this.renaming) await this.renaming;
      if (!this.autosaves || this.locked || this.newerBlocks) return false;
    }
    if (this.keeping) {
      while (this.keeping) await this.keeping;
      if (!this.autosaves || this.locked || this.newerBlocks) return false;
    }
    if (this.saving) {
      this.again = true;
      return this.saving;
    }
    this.saving = (async () => {
      this.host.changed();
      const loc = this.loc;
      // Taken together with the content (same synchronous step): a later change is not in this write.
      const at = this.edits;
      try {
        // What this window knew of the device when the content was taken (a merge shown later is not in it, D-096, #117).
        const known = this.knownOf(loc, this.driveAccount);
        const p = this.host.project();
        const held = p.share ? (heldNow.of?.() ?? null) : null;
        p.rev = nextRev(p);
        this.host.setRev(p.rev);
        if (loc.kind === 'local') await this.writeLocal(loc.dir, loc.file, p, false, held);
        else if (loc.kind === 'drive') {
          const content = projectJson(p);
          const size = noteSaveSize(loc.fileId, content);
          // Under the account the project was opened with (D-080) – never under none or another one.
          const uid = this.driveAccount;
          if (!uid) throw new Error('přihlaste se účtem Google, se kterým jste projekt otevřeli');
          // (A big one's hash is worked out before the transactions that ask for it, #825.)
          await hashAhead(content);
          // Local first: the newest content is in the device (opens offline), marked as not queued yet –
          // written only when no merge was recorded since the content was taken (checked in the same
          // transaction, D-096): a crash before it is queued can't bring content without the merge back.
          let wrote = await this.writeCopy(loc, uid, content, known);
          // The storage may be full: earlier versions kept for merging (D-230) make room for the work itself.
          if (wrote === 'failed' && (await freeHistory())) wrote = await this.writeCopy(loc, uid, content, known);
          // Another window forced editing away (#53): nothing written – the work is kept as a copy.
          let lost = wrote === 'lost';
          let refused = wrote === 'refused' || lost;
          // In the device copy: this window's own content, known even when the outbox write fails (and it is queued later).
          if (!refused) this.know(loc.fileId, uid, content);
          // … and goes to Drive through the outbox (retried until delivered). Not stored there =
          // not saved anywhere: shown as unsaved and saved again with the next change.
          const put = () =>
            this.queue.enqueue('drive-save', loc.fileId, content, true, uid, async () => {
              // In the same transaction (#53): the device copy written before stays as it is (the new holder takes it as a leftover).
              if (!(await this.genOk(loc))) {
                lost = refused = true;
                return false;
              }
              if (await this.mayQueue(loc, uid, content, known)) return true;
              refused = true;
              return false;
            });
          const stored = !refused && ((await put()) || (!refused && (await freeHistory()) && (await put())));
          if (lost) {
            if (this.loc === loc) void this.lockLost(`drive:${loc.fileId}`);
            return false;
          }
          if (refused) {
            // A merge was recorded (or the project detached) since this content was taken: saved again
            // shortly with what is shown then – never queued over the merge (D-037 K0, D-096).
            // Given up (the merge couldn't be shown, D-096): never saved again – nor tried again.
            if (loc === this.abandoned) return false;
            if (this.loc === loc) this.refused(loc.fileId, uid);
            else this.again = true;
            return false;
          }
          if (!stored) throw new DeviceStorageError();
          // Known to this window (kept per file: a project it returns to keeps it, #117).
          this.know(loc.fileId, uid, content);
          if (this.loc === loc) {
            this.lastQueued = content;
            this.refusedNewest = null;
          }
          this.fileWritten(loc, content, held);
          // Refused as too large (#192) and small enough now: sent at once, not after the half hour.
          if (size.smallAgain) this.queue.retryRefusedAs('drive-save', loc.fileId, 'drive-large');
        }
        // Another project may have been opened meanwhile: its state is not this save's.
        if (this.loc === loc) {
          // A change made during this write stays unsaved: its own timer (or the next save) writes it (#114).
          if (this.edits === at) this.pending = false;
          this.savedAt = Date.now();
          this.error = null;
          this.storageRetries = 0;
          if (loc.kind === 'local' && this.endKey && !p.share) this.endShared();
        }
        return true;
      } catch (e) {
        if (this.loc !== loc) return false;
        // Another window forced editing away (#53, D-203): nothing written – the work is kept as a copy.
        if (e instanceof LockGone) {
          void this.lockLost(e.key);
          return false;
        }
        // The file was written by a newer app meanwhile (#128): this save's content kept as a copy, the window read-only.
        if (e instanceof NewerVersion && loc.kind === 'local') return await this.newerFile(loc, `${loc.dir}/${loc.file}`);
        this.error = e instanceof DriveAuthError ? 'přihlaste se znovu (přístup k Disku)' : isForbidden(e) ? (this.host.accessNeeded ? FORBIDDEN_MSG : FORBIDDEN_NO_GATE_MSG) : errMsg(e);
        if (e instanceof FileMissing && this.edits === this.sameAt) this.pending = false;
        // Access missing (#115): never retried by itself – asked once (outside any lock); the backup keeps the work.
        if (loc.kind === 'local' && isForbidden(e)) void this.offerAccess(loc);
        // Device storage may free up (another tab closed, space cleared): tried again later, less
        // and less often while it stays full (15 s, 30 s, … up to 5 min).
        // The same for a local file another window is writing or that keeps changing (#52).
        if (e instanceof DeviceStorageError || e instanceof IoBusy || e instanceof FileBusy) this.changed(Math.min(STORAGE_RETRY_MS * 2 ** this.storageRetries++, STORAGE_RETRY_MAX_MS));
        // A damaged file: never retried by itself – the user is asked once (outside any lock).
        if (e instanceof FileDamaged) this.damagedOffer = this.offerDamaged(e).catch(() => undefined);
        return false;
      } finally {
        this.saving = null;
        this.host.changed();
      }
    })();
    const ok = await this.saving;
    if (this.again) {
      this.again = false;
      return this.save();
    }
    return ok;
  }

  /**
   * Saves the CURRENT content. `save()` joins a save that is already running – that one may have
   * taken older content (e.g. from before collaborators' changes were shown); this waits for it and
   * saves again. `still`: checked right before saving – false (e.g. another project is being opened,
   * the location may already be the new one) = nothing is saved. True = the current content is at
   * the project's location – an edit made while that save was writing is saved too (`flush`, #34 G4):
   * closing the window, Save as, working on a copy and switching projects never leave it behind.
   */
  async saveCurrent(still: () => boolean = () => true): Promise<boolean> {
    if (this.saving) await this.saving.catch(() => false);
    if (!still() || !(await this.save())) return false;
    return this.flush(still);
  }

  /**
   * Everything changed so far is at the project's location (true) – before switching projects, closing
   * the window, renaming, Save as or handing editing over (#34). Waits for a running save (and the round
   * it was asked for again), saves only what is still pending. False = it could not be saved (or `still`
   * stopped holding); nothing pending (a project in memory, a read-only window) = true.
   */
  async flush(still: () => boolean = () => true): Promise<boolean> {
    for (let i = 0; i < 8; i++) {
      if (this.renaming) {
        await this.renaming.catch(() => undefined);
        continue;
      }
      if (this.saving) {
        await this.saving.catch(() => false);
        continue;
      }
      if (!this.pending) return true;
      if (!still() || !(await this.save())) return false;
    }
    return !this.pending && !this.saving;
  }

  /**
   * What this window's content of a Drive project already holds (#117), per account and file, in memory
   * (kept for the previous project too, like `bases` – restoreAfterFailedOpen returns to it):
   * `seen` = device contents it knows (newest first) – what it opened, saved and showed; `last` = the
   * newest of them it holds, the base a version it never showed is merged against. Another content at the
   * head of the device's line (newest queued item, else the base) = a merge it never showed (D-096).
   */
  private syncs = new Map<string, DriveSync>();

  /**
   * `content` is known to this window for the file; `keepLast`: known, but not what it holds (only seen).
   * A record starts only where the project is opened or created here (`fresh`): a window bound to it
   * otherwise (a backup) goes on as before.
   */
  private know(fileId: string, uid: string, content: string, o: { fresh?: boolean; keepLast?: boolean; also?: unknown[] } = {}) {
    const k = `${uid}:${fileId}`;
    if (!o.fresh && !this.syncs.has(k)) return;
    const prev = o.fresh ? undefined : this.syncs.get(k);
    const add = [content, ...(o.also ?? [])].filter((x): x is string => typeof x === 'string');
    const uniq = <T>(xs: T[]) => xs.filter((x, i) => xs.indexOf(x) === i);
    this.syncs.set(k, {
      last: o.keepLast && prev ? prev.last : content,
      seen: uniq([...add.map(contentHash), ...(prev?.seen ?? [])]).slice(0, KNOWN_MAX),
      bases: uniq([...add, ...(prev?.bases ?? [])]).slice(0, BASES_MAX),
      opened: o.fresh ? content : prev?.opened,
    });
  }

  /** The window knows this content of the Drive project (#117); no record = as before (known). */
  private knows(fileId: string, uid: string, content: unknown): boolean {
    const r = this.syncs.get(`${uid}:${fileId}`);
    return !r || isKnown(r, content);
  }

  /**
   * What this window knows of a Drive project now (a copy: later changes are not in it): its record (#117),
   * or – no record – the content it last queued (D-096, as before).
   */
  private knownOf(loc: Location, uid: string | null): Known {
    const r = loc.kind === 'drive' && uid ? this.syncs.get(`${uid}:${loc.fileId}`) : undefined;
    return r ? { rec: { last: r.last, seen: [...r.seen], bases: [...r.bases], opened: r.opened }, plain: null } : { rec: null, plain: this.lastQueued };
  }

  /** A window without a record of its Drive project (bound without opening it here): the content it last queued (D-096). */
  private lastQueued: string | null = null;
  /** The Drive binding given up because a merge could not be shown (D-096): a save still running for it queues nothing. */
  private abandoned: Location | null = null;

  /**
   * In the transaction that queues a Drive save (D-096): it may be queued only when nothing was queued
   * for the file since this window's last save (a merge recorded meanwhile has the newer content – the
   * save took its content before) and the binding was not given up. Refused = the device copy this
   * save wrote goes back to the newest queued (else the base) content; the save runs again.
   * Allowed = the copy's "not queued" mark is cleared with the item added.
   */
  private async mayQueue(loc: Location, uid: string, content: string, known: Known): Promise<boolean> {
    if (loc.kind !== 'drive') return true;
    const { fileId } = loc;
    const head = await this.deviceHead(fileId, uid);
    const newest = head.queued ? { payload: head.now } : undefined;
    const key = driveCacheKey(uid, fileId);
    const copy = await db.docs.get(key);
    const ours = copy?.content === content && marked(copy);
    if (this.mayGo(loc, head, content, known)) {
      // (Big: read in one task, written in the next – #825.)
      if (content.length > BIG_TEXT) await db.docs.get('');
      if (ours) await db.docs.put({ key, content, updatedAt: copy.updatedAt });
      // An older save's copy still marked (its own copy write failed this time, G4 Z1): this newer
      // content replaces it – never queued later over this one.
      else if (marked(copy)) await db.docs.put({ key, content, updatedAt: Date.now() });
      return true;
    }
    if (ours) {
      const base = await db.docs.get(driveBaseKey(uid, fileId));
      const back = typeof newest?.payload === 'string' ? newest.payload : base?.content && readable(base.content) ? base.content : null;
      await db.docs.put(back !== null ? { key, content: back, updatedAt: Date.now() } : { key, content, updatedAt: copy.updatedAt });
    }
    this.seenNewest = head.now;
    return false;
  }

  /**
   * The head of a Drive file's line on the device for the account (#117): its newest queued snapshot (and
   * earlier versions' ones), else – nothing queued – the base (what was last uploaded or merged against).
   */
  private async deviceHead(fileId: string, uid: string): Promise<{ now: unknown; queued: boolean }> {
    // As delivery sees them (queuedFor): earlier versions' items only for the account that took them over (G4 Z4).
    const legacy = (await db.docs.get(legacyDriveClaimKey(fileId)))?.content === uid;
    const items = (await db.sync_queue.where('key').equals(fileId).toArray()).filter((i) => queuedFor(i, { uid, legacy })).sort((x, y) => x.seq! - y.seq!);
    const newest = items[items.length - 1];
    if (newest) return { now: newest.payload, queued: true };
    return { now: (await readDriveRow('base', fileId, { uid, legacy }))?.content || undefined, queued: false };
  }

  /**
   * A save may go on: the binding was not given up and nothing was queued since the content was taken
   * other than what this window knew then (`known`) – a merge shown later is not in the content (D-096).
   */
  private mayGo(loc: Location, head: { now: unknown; queued: boolean }, content: string, known: Known): boolean {
    if (loc === this.abandoned) return false;
    if (head.now === undefined || head.now === content) return true;
    // Known to this window (#117); no record (bound without being opened here): as before, only a queued item is checked.
    const r = known.rec;
    if (r) return isKnown(r, head.now);
    return !head.queued || head.now === known.plain;
  }

  /** The device copy of a Drive save, marked as not queued – only when the save may go on (one transaction, D-096). */
  private async writeCopy(loc: Location, uid: string, content: string, known: Known): Promise<'ok' | 'refused' | 'failed' | 'lost'> {
    if (loc.kind !== 'drive') return 'ok';
    const { fileId } = loc;
    try {
      return await db.transaction('rw', db.docs, db.sync_queue, async () => {
        // Another window forced editing away (#53): nothing written.
        if (!(await this.genOk(loc))) return 'lost' as const;
        const head = await this.deviceHead(fileId, uid);
        if (!this.mayGo(loc, head, content, known)) {
          this.seenNewest = head.now;
          return 'refused' as const;
        }
        if (content.length > BIG_TEXT) await db.docs.get('');
        await db.docs.put({ key: driveCacheKey(uid, fileId), content, info: { unq: contentHash(content) }, updatedAt: Date.now() });
        return 'ok' as const;
      });
    } catch {
      return 'failed'; // the outbox decides (as before: a copy that couldn't be written is repaired later)
    }
  }

  /** What the last refusal found at the head of the device's line (D-096, #117). */
  private seenNewest: unknown;
  /** What a previous refusal found: found again = no merge of it is coming to this window (#117: merged into it here). */
  private refusedNewest: unknown = null;

  /**
   * A save was refused (D-096): it runs again at once. A merge recorded meanwhile is shown by then – it
   * is shown in the step that recorded it, which ends before any later transaction (this refusal's) gives
   * its answer – so the next save takes content with it. Found the same twice = a version this window
   * never showed (delivered while it showed another project, written by a window without locks, a lost
   * save queued again): merged into what is shown (#117); with no record of the project here, taken as known.
   */
  private refused(fileId: string, uid: string) {
    const n = this.seenNewest;
    if (typeof n === 'string' && n === this.refusedNewest) {
      this.refusedNewest = null;
      if (this.syncs.has(`${uid}:${fileId}`)) return this.takeMissed(fileId, uid, n);
      this.lastQueued = n;
    } else this.refusedNewest = n ?? null;
    this.again = true;
  }

  /**
   * A version on the device this window never showed (#117): merged into what is shown and saved again, so
   * it is never saved over. Merged against the version this window knows that is nearest to it (what it
   * was made from: the snapshot a merge started from, what the window opened or last saved) – never
   * against a newer one, which would take this window's later work for removed there. Only a revision
   * stamp apart from one (or unreadable, nothing to merge): known. Not shown, or more conflicts than
   * records: detached as unsaved (D-096) – the version on the device stays and is delivered.
   */
  private takeMissed(fileId: string, uid: string, now: string, base: Project | null = null) {
    const rec = this.syncs.get(`${uid}:${fileId}`)!;
    const to = tryParse(now);
    let from = base; // known for certain, else looked for
    if (to && !from) {
      const all = [...new Set([...rec.bases, rec.opened ?? rec.last])].map(tryParse).filter((p): p is Project => !!p);
      // A version is only ever followed by higher revision numbers (saves and merges count up): a known one
      // with a higher number is not what it came from.
      const v = to.rev?.version;
      const older = v === undefined ? all : all.filter((p) => (p.rev?.version ?? 0) <= v);
      let best = Infinity;
      // Nearest first; on a tie the older one (newest first in the list) – merged against a newer one would
      // take this window's later work for removed. None as old: it is older than all this window knows
      // (what it holds comes from it) – known, not merged.
      for (const p of older) {
        const d = distance(p, to);
        if (d <= best) [from, best] = [p, d];
      }
    }
    if (!from || !to || sameExceptRev(from, to)) {
      this.know(fileId, uid, now, { keepLast: true });
      this.again = true;
      return;
    }
    let more: MergeReport | undefined;
    try {
      more = this.host.applyMerged(from, to) || undefined;
    } catch {
      return this.detachFailedMerge(fileId, from);
    }
    if (more?.overflow) return this.detachFailedMerge(fileId, from);
    this.know(fileId, uid, now);
    // Conflicts the unseen merge recorded are new here too.
    const had = new Set((from.mergeConflicts ?? []).map((c) => c.id));
    const fresh = (to.mergeConflicts ?? []).filter((c) => !had.has(c.id) && c.state === 'open').length;
    if (more?.total || fresh || !sameWork(from, to)) this.notice('drive', (more?.total ?? 0) + fresh, more?.deviceOnly.length ?? 0, ProjectStore.detail(undefined, more));
    if (!more?.deviceOnly.length) {
      this.markPending();
      this.again = true;
      return;
    }
    // Other images of the merge shown: stored on the device before what is shown is saved (D-065);
    // not storable -> the device's version they come from kept whole on Drive (#35).
    // Neither: detached as unsaved like a merge not shown (D-096) – the version they come from stays queued.
    const saveAfter = this.loc;
    this.keepImagesThen(fileId, uid, more, to, (ok) => {
      if (this.loc !== saveAfter) return;
      if (!ok) return this.detachFailedMerge(fileId, from);
      this.markPending();
      void this.save();
    });
  }

  /** `keepShownImages`, saves held until `then` (with whether they are safe) has run. */
  private keepImagesThen(fileId: string, uid: string, more: MergeReport, other: Project, then: (ok: boolean) => void) {
    const p: Promise<void> = this.keepShownImages(fileId, uid, more, other).then((ok) => {
      if (this.keeping === p) this.keeping = null;
      then(ok);
    });
    this.keeping = p;
  }

  /**
   * A merge already shown kept other versions of images too big for the conflict list. Stored on this
   * device; when that fails, the version they come from is kept whole as a conflict copy on Drive and the
   * merge is finished (D-065 as for a local file; decided by the user 2026-12-15). Both failing: false –
   * told, the caller detaches the window (decided by the user 2026-12-15, D-097).
   */
  private async keepShownImages(fileId: string, uid: string, more: MergeReport, other: Project): Promise<boolean> {
    try {
      await storeDeviceOnly(more, this.imageCtx(uid));
      return true;
    } catch {
      /* kept on Drive instead */
    }
    try {
      // Never with another account's access (D-080).
      if (currentAccount() !== uid) throw new Error('jiný účet');
      const content = JSON.stringify(other);
      const note = await keepOverflowCopy(fileId, content, valueHash(content), this.driveIO, IMAGE_COPY_WHY);
      // Its record shown at once (the panel names the copy, not only the device – G4 C4); still this file only.
      if (note && this.loc.kind === 'drive' && this.loc.fileId === fileId) {
        try {
          const cur = this.host.project();
          this.host.applyMerged(cur, ProjectStore.withCopies(cur, [note]));
        } catch {
          /* the copy is made: its record joins the next upload anyway (cnote) */
        }
      }
      return true;
    } catch {
      /* told below */
    }
    void notify('Druhou verzi obrázku se nepodařilo uložit v zařízení ani jako kopii na Google Disku. Zůstane v souboru na Disku; okno se proto od Disku odpojí.');
    return false;
  }

  /**
   * The merge just recorded could not be shown (D-096): the window keeps content without it, so the
   * project is detached at once – kept as an unsaved project, its live session untouched (as D-086) –
   * before any save could queue that content over the merge. The merged snapshot is delivered.
   */
  private detachFailedMerge(fileId: string, snapshot: Project) {
    this.abandoned = this.loc;
    this.set({ kind: 'memory' }, this.name);
    let differs = true;
    try {
      // Work of the window the merged version may lack: anything changed here since the snapshot it was
      // merged from (text, Bible, breakdown, … – not only blocks).
      differs = !sameWork(this.host.project(), snapshot);
    } catch {
      /* what is shown can't be read: said to differ (the safer offer first) */
    }
    this.host.mergeFailed?.(fileId, differs);
  }

  /** The last base content found to be a project (each autosave needn't parse it again). */
  private okBase = '';
  private validBase(content: string): boolean {
    if (content === this.okBase) return true;
    if (!tryParse(content)) return false;
    this.okBase = content;
    return true;
  }

  /** Damaged contents already offered for replacing (asked once each, #27). */
  private damagedAsked = new Set<string>();
  /**
   * The offer for the last damaged file, while it is being decided (it may read the device's last good
   * version first): settles once the host was told or it was not asked. Lets a caller wait for it.
   */
  damagedOffer: Promise<void> = Promise.resolve();
  /** Conflict copies `replaceDamaged` made of another instance's version (file + content hash -> records). */
  private wholeKept = new Map<string, MergeConflict[]>();

  /**
   * A backup bound to the open local file without reading it (#490): the mark of the version the backup
   * was made from (its window's base). The device's record with that mark is this window's base – the
   * work shown came from it. `had`: the base this window held for the file before (not what the backup came from).
   */
  private restoredBase: { lk: string; mark: string; had: { content: string; version: string } | undefined } | null = null;

  /** The open local file's base as a mark for the window's backup (#490); undefined = not known. */
  baseMark(): string | undefined {
    const lk = locKeyOf(this.loc);
    if (this.loc.kind !== 'local' || !lk) return undefined;
    const r = this.restoredBase?.lk === lk ? this.restoredBase : null;
    const b = this.bases.get(lk);
    if (b && (!r || b !== r.had)) return contentMark(b.content);
    return r?.mark;
  }

  /** A backup bound to the open local file (the file not read): the mark of the version it was made from, if it has one (#490). */
  adoptBackupBase(mark: unknown) {
    const lk = locKeyOf(this.loc);
    this.restoredBase = this.loc.kind === 'local' && lk && typeof mark === 'string' && mark ? { lk, mark, had: this.bases.get(lk) } : null;
  }

  /** The device's record as this window's base: the restored backup was made from exactly it (#490). */
  private restoredFrom(lk: string, shared: { content?: string; version?: string } | undefined): { content: string; version: string } | undefined {
    const r = this.restoredBase;
    if (!r || r.lk !== lk || !shared?.content || !shared.version || contentMark(shared.content) !== r.mark) return undefined;
    return { content: shared.content, version: shared.version };
  }

  /** A failed conflict copy of this project was told (#118): not again until one is kept or another project is opened. */
  private copyFailTold = false;

  /** Files whose missing access was asked for in this window (once each; the user asks again with Ctrl+S). */
  private accessAsked = new Set<string>();

  /** Missing access to the open file (#115): asked once per file; confirmed = saved again. */
  private async offerAccess(loc: Location & { kind: 'local' }, again = false) {
    const key = localLockKey(loc.dir, loc.file);
    if (!this.host.accessNeeded || (!again && this.accessAsked.has(key))) return;
    this.accessAsked.add(key);
    // (The window closing waits for the answer, #840: confirmed, the project is saved then.)
    const ok = await this.place(() => this.host.accessNeeded!(loc.dir, loc.file, !again)).catch(() => false);
    if (ok && this.loc === loc) this.changed();
  }

  /** Ctrl+S while access to the open file is missing: asked again (the user's own action). */
  async confirmAccess(): Promise<void> {
    const loc = this.loc;
    if (loc.kind === 'local') await this.offerAccess(loc, true);
  }

  /** Tells the host about a damaged project file once per content; offered for replacing only when a good earlier version is known here. */
  private async offerDamaged(d: FileDamaged) {
    const key = damagedKey(d);
    if (this.damagedAsked.has(key) || !this.host.fileDamaged) return;
    const lk = `local:${d.where}`;
    const mine = this.bases.get(lk);
    // Without the app's command (iPadOS, no token) it can't be replaced: Save as only.
    const known = !!(mine && tryParse(mine.content)) || !!(await getDoc(`base:${lk}`).then((r) => r?.content && tryParse(r.content)).catch(() => false));
    const offer = known && !!d.token.hash && this.native !== false;
    // Asked only while this file is open here (another project opened meanwhile: asked when it is saved again).
    if (this.loc.kind !== 'local' || `${this.loc.dir}/${this.loc.file}` !== d.where || this.damagedAsked.has(key)) return;
    this.damagedAsked.add(key);
    this.host.fileDamaged(d, offer);
  }

  /**
   * Replaces the damaged project file with the open project, after the user agreed (#27): only exactly
   * the damaged content reported (the app's command checks it under the OS lock), kept first as a copy
   * next to it. Another app instance's newer version known on this device is merged in first – its
   * changes are never dropped. `changed`: the file changed meanwhile (saved as usual instead).
   */
  async replaceDamaged(d: FileDamaged): Promise<ReplaceResult> {
    while (this.renaming || this.saving) {
      if (this.renaming) await this.renaming;
      if (this.saving) await this.saving.catch(() => false);
    }
    const loc = this.loc;
    // Another project, or editing handed over to another window meanwhile (D-071): nothing written here.
    if (loc.kind !== 'local' || `${loc.dir}/${loc.file}` !== d.where || !this.autosaves || this.locked || this.newer) return { kind: 'stale' };
    if (this.native === false || !d.token.hash) return { kind: 'copyfailed', why: 'na tomto zařízení to aplikace neumí' };
    const { dir, file } = loc;
    const lk = `local:${dir}/${file}`;
    const key = `base:${lk}`;
    // Not done (busy, gone, failed): offered again with the next save – never left without a way back.
    let at = this.edits;
    const r = await this.localIo(dir, file, async () => {
      if (!this.autosaves || this.locked || this.newer) return { kind: 'stale' } as const;
      at = this.edits;
      const snapshot = this.host.project();
      snapshot.rev = nextRev(snapshot);
      this.host.setRev(snapshot.rev);
      let toWrite = snapshot;
      const shared = await getDoc(key);
      // Restored from the backup (no base of this window): the device's version the backup was made from
      // is its base – the work shown already holds it, nothing to keep as a copy (#490).
      const mine = this.bases.get(lk) ?? this.restoredFrom(lk, shared);
      // A newer app's version known here (#128): nothing replaced – the save finds it and keeps this work as a copy.
      if (tooNewJson(shared?.content) || tooNewJson(mine?.content)) return { kind: 'changed' } as const;
      const minePrj = mine && tryParse(mine.content);
      const sharedPrj = shared?.content && shared.content !== mine?.content ? tryParse(shared.content) : null;
      // The device's version counts only when it is newer than this window's base (a device record left
      // behind by a full storage is never taken for another instance's changes). Without a base of this
      // window (restored from the backup after a crash) any other version counts: it can't be told apart.
      const newer = !!sharedPrj && (!minePrj || (sharedPrj.rev?.updatedAt ?? 0) > (minePrj.rev?.updatedAt ?? 0));
      /** Copies of the other version made here (#29: recorded in the file written). */
      const made: MergeConflict[] = [];
      // Kept once per version (G4 C6): a retry (e.g. after access to the folder was confirmed) reuses the copy.
      const keepWhole = async (why?: string) => {
        const k = `${d.where}\n${valueHash(shared?.content ?? '')}`;
        const had = this.wholeKept.get(k);
        if (had) {
          made.push(...had);
          return true;
        }
        const from = made.length;
        if (!(await this.keepFileCopy(d.where, sharedPrj!, made, why))) return false;
        this.wholeKept.set(k, made.slice(from));
        return true;
      };
      if (newer && !minePrj) {
        // No base of this window (restored from the backup after a crash): another instance's newer
        // version can't be merged – kept whole as a conflict copy before the file is replaced (D-065).
        if (!sameShared(sharedPrj!, snapshot) && !(await keepWhole(RESTORED_COPY_WHY))) throw new FileBusy();
      } else if (newer && minePrj) {
        const res = merge3(minePrj, snapshot, sharedPrj!, { by: authorTag() });
        // As a save's merge (writeLocal): what can't be kept on the device or recorded (D-063) -> the
        // other version kept whole as a conflict copy; that failing too -> nothing written.
        let copied = false;
        try {
          await storeDeviceOnly(res.report, this.imageCtx());
        } catch {
          if (!(await keepWhole(IMAGE_COPY_WHY))) throw new DeviceStorageError('druhou verzi se nepodařilo uložit');
          copied = true;
        }
        if (res.report.overflow && !copied) {
          if (!(await keepWhole())) throw new DeviceStorageError('druhou verzi se nepodařilo uložit jako konfliktní kopii');
          copied = true;
        }
        toWrite = ProjectStore.withCopies(res.project, made);
        const more = this.host.applyMerged(snapshot, toWrite) || undefined;
        // Merged in from now on: the next attempt doesn't merge the same change again (D-037, K0). Only once
        // shown – the window's backup marks the base it holds (#490), never a version the work lacks.
        if (shared?.content && shared.version) this.bases.set(lk, { content: shared.content, version: shared.version });
        if (more?.deviceOnly.length) {
          try {
            await storeDeviceOnly(more, this.imageCtx());
          } catch {
            if (!copied && !(await keepWhole(IMAGE_COPY_WHY))) throw new DeviceStorageError('druhou verzi obrázku se nepodařilo uložit v zařízení');
          }
        }
        // Conflicts, or a copy another device made while the work here changed (#29).
        if (res.report.total || more?.total || (res.report.copies.length && !sameWork(snapshot, toWrite))) this.notice('file', res.report.total + (more?.total ?? 0), copied ? 0 : res.report.deviceOnly.length, ProjectStore.detail(res.report, more));
        else void noteCopiesSeen(res.report.copies);
      }
      toWrite = await this.recordCopies(toWrite, made, dir, file, d.where);
      const text = JSON.stringify(toWrite);
      const out = await localWrite(dir, file, text, { kind: 'damaged', ...d.token, label: copyLabel() });
      if (out.kind === 'forbidden' && isForbidden(out)) throw new FileForbidden(d.where);
      const why = outcomeError(out);
      if (why) throw new Error(why);
      switch (out.kind) {
        case 'written':
          this.bases.set(lk, { content: text, version: out.mtime });
          await putDoc({ key, content: text, version: out.mtime });
          return { kind: 'replaced', copy: out.copy ?? '', text } as const;
        case 'changed':
        case 'damaged':
          return { kind: 'changed' } as const;
        case 'copyfailed':
          return { kind: 'copyfailed', why: out.why, scope: isForbidden(out) } as const;
        case 'missing':
          throw new FileMissing();
        case 'busy':
          throw new FileBusy();
        case 'unsupported':
          this.native = false;
          return { kind: 'copyfailed', why: 'na tomto zařízení to aplikace neumí' } as const;
        default:
          throw new Error(`neočekávaná odpověď (${out.kind})`);
      }
    }).catch((e: unknown) => {
      this.damagedAsked.delete(damagedKey(d));
      throw e;
    });
    if (r.kind === 'replaced') {
      this.fileWritten(loc, r.text);
      if (this.loc === loc) {
        if (this.edits === at) this.pending = false; // a change made meanwhile stays unsaved (#114)
        this.savedAt = Date.now();
        this.error = null;
        this.host.changed();
      }
      // Its copies are in the file now: a later replace keeps the other version again.
      this.wholeKept.clear();
      return { kind: 'replaced', copy: r.copy };
    }
    // Changed meanwhile (repaired, or damaged otherwise – asked again then): saved as usual.
    if (r.kind === 'changed' && this.loc === loc) void this.save();
    return r;
  }

  /** Runs `fn` under the short lock of a local file between windows (#52); without locks directly (as before). */
  private localIo<T>(dir: string, file: string, fn: () => Promise<T>): Promise<T> {
    return this.locks ? this.locks.withIo(localLockKey(dir, file), fn, this.localIoWaitMs) : fn();
  }

  /**
   * Writes the file if it is still as `expect` says: through the app's command – under the OS lock
   * shared by all running app instances, atomically (#69, #70, D-075) – or, where there is none
   * (iPadOS), through the fs plugin with the same checks (not atomic, no lock between instances).
   * The file's new time; null = not as expected (decide again). A file that vanished: FileMissing –
   * an existing file is never re-created.
   */
  private async putFile(dir: string, file: string, path: string, text: string, expect: Expect): Promise<string | null> {
    if (this.native !== false) {
      const r = await localWrite(dir, file, text, expect);
      if (isForbidden(r)) throw new FileForbidden(path);
      const why = outcomeError(r);
      if (why) throw new Error(why);
      switch (r.kind) {
        case 'written':
          this.native = true;
          return r.mtime;
        case 'changed':
        case 'exists':
          return null;
        case 'missing':
          throw new FileMissing();
        case 'busy':
          throw new FileBusy();
        case 'damaged':
          throw new FileDamaged(`${dir}/${file}`, { mtime: r.mtime, len: r.len, hash: r.hash });
        case 'unsupported':
          this.native = false;
          break;
        default:
          throw new Error(`neočekávaná odpověď (${r.kind})`);
      }
    }
    const { writeTextFile, readTextFile, exists, mkdir } = await import('@tauri-apps/plugin-fs');
    if (expect.kind === 'newfolder') {
      // Created without `recursive`: one made meanwhile is somebody else's.
      try {
        await mkdir(dir);
      } catch (e) {
        if (await exists(dir)) return null;
        throw e;
      }
      expect = { kind: 'absent' };
    }
    if (expect.kind !== 'absent' && !(await exists(path))) throw new FileMissing();
    if (expect.kind === 'mtime' && (await fsMtime(path)) !== expect.mtime) return null;
    if (expect.kind !== 'absent') {
      // The same checks as the app's command (D-075): never over another file; a damaged one reported (#27).
      const there = await readTextFile(path);
      let json: unknown;
      try {
        json = JSON.parse(there);
      } catch {
        throw new FileDamaged(`${dir}/${file}`, { mtime: await fsMtime(path), len: there.length, hash: '' });
      }
      if (!json || typeof json !== 'object' || !Array.isArray((json as { blocks?: unknown }).blocks)) throw new Error(outcomeError({ kind: 'notproject' })!);
    }
    await writeTextFile(path, text, expect.kind === 'absent' ? { createNew: true } : { create: false });
    return fsMtime(path);
  }

  /**
   * `p` with the sharing the file has (#581, D-203): another window turned it on – a save of this one never takes
   * it out. Only the window that edits the shared project (`edit`) ends it; without locks between windows: one
   * whose last version had it.
   */
  private withFileShare(p: Project, content: string, base: string, edit: string | null): Project {
    const has = (c: string) => (/"share"\s*:\s*\{/.test(c) ? tryParse(c)?.share : undefined);
    const share = p.share || edit || (!this.locks && has(base)) ? undefined : has(content);
    return share ? { ...p, share } : p;
  }

  /**
   * Writes a local file; merges first when someone else changed it since we last read / wrote it.
   * From reading the base to recording the written file under the file's short lock (#52): two windows
   * never both pass the time check before either has written. Inside only file / IndexedDB calls and
   * synchronous host calls – never a dialog awaited, never another save, write or rename (not reentrant).
   */
  private async writeLocal(dir: string, file: string, p: Project, fresh = false, held: Held | null = null) {
    /** The file holds what `p` does and nothing merged in: how far it goes is known (#742). */
    let asTaken = false;
    /** A shared project's file (D-203): written only while its lock is this window's. */
    const edit = !fresh && this.loc.kind === 'local' && this.loc.dir === dir && this.loc.file === file ? this.localEdit : null;
    const { readTextFile, exists } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');
    const path = await join(dir, file);
    const lk = `local:${dir}/${file}`;
    const key = `base:${lk}`;
    const content = await this.localIo(dir, file, async () => {
      // Checked under the file's short lock: a window that took editing over reads the file under it, after this write.
      const mayWrite = async () => {
        // Unreadable storage never stops saving the file (as D-071: checked only as before).
        if (edit && !(await this.genKept(edit).catch(() => true))) throw new LockGone(edit);
      };
      await mayWrite();
      if (fresh) {
        // A new project with its folder (`makeFolder`): no base of an earlier file here counts; a folder already
        // there (another window / app instance created it meanwhile) is never written into.
        const text = JSON.stringify(p);
        const version = await this.putFile(dir, file, path, text, { kind: 'newfolder' });
        if (version === null) throw new FolderTaken();
        this.bases.set(lk, { content: text, version });
        await putDoc({ key, content: text, version });
        await this.takePlace({ dir, file });
        return text;
      }
      let toWrite = p;
      /** The last round found a file that wasn't there / had changed (another app instance wrote it). */
      let raced = false;
      /** Copies of the file's other version made here (#29: recorded in the file written). */
      const made: MergeConflict[] = [];
      const keep = (q: Project, why?: string) => this.keepFileCopy(`${dir}/${file}`, q, made, why);
      for (let round = 0; ; round++) {
        const shared = await getDoc(key);
        // This window's own base; none (e.g. restored from the backup at start-up) -> the device's, as before.
        const held = this.bases.get(lk);
        // Restored from a backup that tells which version it was made from (#490) – a base this window held
        // before the backup was bound is not that version.
        const restored = this.restoredBase?.lk === lk && (!held || held === this.restoredBase.had) ? this.restoredBase : null;
        const mine = restored ? undefined : held;
        // The device's record isn't the backup's version (another instance wrote the file meanwhile, or the
        // record is missing, #494): not this work's base – the file is read and, unless it is the backup's
        // version, never written over unseen (kept as a copy when it really differs, D-065).
        const foreign = !!restored && !(shared?.content && contentMark(shared.content) === restored.mark);
        const known = mine ?? (shared?.content && shared.version && !foreign ? { content: shared.content, version: shared.version } : null);
        // A base that isn't a project (recorded from a damaged file by an older version) can't be merged
        // against: as if none – a file there is then never overwritten unseen (#27).
        const base = known && this.validBase(known.content) ? known : null;
        // Found in the file by an earlier save of this window (it doesn't show it, D-203).
        const own = toWrite;
        if (base && this.locks && !edit) toWrite = this.withFileShare(toWrite, base.content, '', null);
        // What this window or device last read there was a newer app's (#128): never written over – also
        // when the file looks unchanged since.
        if (tooNewJson(known?.content) || (foreign && tooNewJson(shared?.content))) throw new NewerVersion();
        const there = await exists(path);
        // The file this window read or wrote is gone (renamed in another window, moved, deleted): never
        // re-created unseen – the project would split into two files (#52). Kept here and in the backup.
        // Restored, and another instance wrote the file after the backup was made: the same (#494).
        if (!there && (held || (foreign && shared?.content) || this.movedAway.has(localLockKey(dir, file)))) throw new FileMissing();
        /** The file's time the content to write was decided against (null: nothing to compare). */
        let seen: string | null = null;
        if ((raced || foreign || (known && !base)) && !base && there) {
          // No base to merge against and another instance just wrote the file: its version kept whole
          // as a conflict copy (D-065) before this one replaces it – never overwritten unseen (G4).
          // A damaged file: nothing to keep here – the command reports it (#27).
          seen = await fsMtime(path);
          const text = await readTextFile(path);
          // A newer app's version (#128): not kept as a copy here (this app would drop what it can't read) – not written over.
          if (tooNewJson(text)) throw new NewerVersion();
          const disk = tryParse(text);
          // The file is the version the restored backup was made from (the device's record behind, e.g. a full storage): nothing to keep.
          const backupsBase = foreign && contentMark(text) === restored!.mark;
          if (disk && !backupsBase && !sameShared(disk, toWrite)) {
            if (!foreign) {
              if (!(await keep(disk))) throw new FileBusy();
            } else {
              // Kept once per version (#494): a save tried again (busy, failed) reuses the copy.
              const k = `${dir}/${file}\n${valueHash(text)}`;
              const had = this.wholeKept.get(k);
              if (had) made.push(...had);
              else {
                const from = made.length;
                if (!(await keep(disk, RESTORED_COPY_WHY))) throw new FileBusy();
                this.wholeKept.set(k, made.slice(from));
              }
            }
          }
        }
        if (base?.version && base.content && there) {
          const now = await fsMtime(path);
          seen = now;
          // Another window wrote the file since this one did (F9): the device's base is no longer ours –
          // also within one mtime tick. The file is read and merged, never overwritten unseen.
          const otherWindow = !!mine && !!shared && (shared.version !== mine.version || shared.content !== mine.content);
          if (now !== base.version || otherWindow) {
            const disk = await readTextFile(path);
            // Written by a newer app meanwhile (#128): never merged or written over.
            if (tooNewJson(disk)) throw new NewerVersion();
            // Shared by another window since (#581): this window's save never takes the sharing out of the file.
            // (What the file says now counts, not the last version of it: the sharing may have ended.)
            toWrite = this.withFileShare(own, disk, base.content, edit);
            // Only a real difference is merged and reported (not e.g. another window saving the same content).
            // A file that isn't a project (damaged, #27) is never merged: the command reports it.
            // A branch's base moved meanwhile (#507) counts as a difference: merged in, never written over.
            if (disk !== base.content && tryParse(disk) && (!sameShared(parse(disk), toWrite) || laterBranchLink(toWrite, parse(disk)))) {
              if (!otherWindow) tellOlder(`local:${dir}/${file}`, olderSince(base.content, disk));
              const snapshot = toWrite;
              // Only a file that comes from this window's last save (its ancestors, #554) is merged as its later
              // save; a copy that went its own way (#548) or a file without the record: cautiously – nothing it lacks
              // counts as deleted there.
              const baseP = parse(base.content);
              const diskP = parse(disk);
              const res = merge3(baseP, snapshot, diskP, { by: authorTag(), unsure: !follows(baseP, diskP) });
              toWrite = res.project;
              // The other image can't be kept on the device (storage full / unavailable): the file's version
              // kept whole as a conflict copy instead and the merge finished (D-065); that failing too ->
              // nothing written (tried again with the next save).
              let copied = false;
              try {
                await storeDeviceOnly(res.report, this.imageCtx());
              } catch (e) {
                if (!(await keep(parse(disk), IMAGE_COPY_WHY))) throw e;
                copied = true;
              }
              // More conflicts than records (D-063): the other version kept whole as its own project
              // first; if that fails nothing is written (tried again with the next save).
              // Images kept in the copy aren't on the device (the message must not say they are).
              const imagesCopied = copied;
              if (res.report.overflow && !copied && this.host.saveConflictCopy) {
                if (!(await keep(parse(disk)))) throw new DeviceStorageError('druhou verzi se nepodařilo uložit jako konfliktní kopii');
                copied = true;
              }
              toWrite = ProjectStore.withCopies(toWrite, made);
              // From now on the file's content is merged in: it is the base. If writing fails, the next
              // save writes the merged project without merging the same change again (D-037, K0).
              const more = this.host.applyMerged(snapshot, toWrite) || undefined;
              // Already shown (a retry would not find it again): not stored -> the file's version kept
              // whole as a conflict copy before the file is overwritten; that failing too -> not written.
              // (The file's version already kept whole as a copy: nothing more needed.)
              let moreCopied = copied;
              if (more?.deviceOnly.length) {
                try {
                  await storeDeviceOnly(more, this.imageCtx());
                  moreCopied = false;
                } catch {
                  if (!copied && !(await keep(parse(disk), IMAGE_COPY_WHY))) throw new DeviceStorageError('druhou verzi obrázku se nepodařilo uložit v zařízení');
                  moreCopied = true;
                }
              }
              this.bases.set(lk, { content: disk, version: now });
              await putDoc({ key, content: disk, version: now });
              // Only the conflict lists joined (nothing new found): quietly. New conflicts are always
              // reported, also when this side's version stayed everywhere (a value, an image, D-064).
              const onDevice = (imagesCopied ? 0 : res.report.deviceOnly.length) + (moreCopied ? 0 : more?.deviceOnly.length ?? 0);
              const found = res.report.total + (more?.total ?? 0);
              if (found || !sameWork(snapshot, toWrite)) this.notice('file', found, onDevice, ProjectStore.detail(res.report, more));
              else void noteCopiesSeen(res.report.copies);
            }
          }
        }
        // No base at all (a backup bound to the file): what is there is not merged, as before – but a newer
        // app's version is never written over (#128).
        if (!known && there && seen === null && tooNewJson(await readTextFile(path).catch(() => undefined))) throw new NewerVersion();
        // Copies made in this round not yet in the project (no merge shown them): recorded and shown.
        toWrite = await this.recordCopies(toWrite, made, dir, file, path);
        // Written only if the file is still as decided – another program or app instance may have
        // written meanwhile (#52, #69). Changed -> decided (merged) again; still changing -> later.
        const text = projectJson(toWrite);
        asTaken = toWrite === p;
        await hashAhead(text); // the window's backup names it from now on (`baseMark`)
        await mayWrite(); // a window frozen meanwhile
        const version = await this.putFile(dir, file, path, text, !there ? { kind: 'absent' } : seen !== null ? { kind: 'mtime', mtime: seen } : { kind: 'exists' });
        if (version === null) {
          raced = true;
          if (round < 2) continue;
          throw new FileBusy();
        }
        this.bases.set(lk, { content: text, version });
        this.okBase = text;
        await breathOver(text);
        await putDoc({ key, content: text, version });
        return text;
      }
    });
    this.fileWritten(this.loc.kind === 'local' && this.loc.dir === dir && this.loc.file === file ? this.loc : { kind: 'local', dir, file }, content, asTaken ? held : null);
  }

  /**
   * Keeps a local file's other version whole as a conflict copy (D-065). Its record is collected in
   * `made` – it goes into the project written, so another device using the file learns of it (#29).
   * false = not kept.
   */
  private async keepFileCopy(path: string, p: Project, made: MergeConflict[], why?: string): Promise<boolean> {
    const kept = this.host.saveConflictCopy ? await this.host.saveConflictCopy(p, why) : false;
    if (typeof kept === 'object' && 'error' in kept) {
      // Retried with each save (15 s … 5 min while it fails): said once, not with every try (#118).
      if (!this.copyFailTold) {
        this.copyFailTold = true;
        void notify(`Konfliktní kopii se nepodařilo uložit.\n${kept.error}`);
      }
      return false;
    }
    if (!kept) return false;
    this.copyFailTold = false;
    if (typeof kept === 'object') {
      const rec = fileCopyConflict(path, kept.name, kept.content, authorTag());
      made.push(rec);
      // Made here: never announced to this device as another device's copy.
      await noteCopiesSeen([rec]);
    }
    return true;
  }

  /** `p` with the records of the copies in `made` (a new object – the shown one is the host's); `made` emptied. */
  private static withCopies(p: Project, made: MergeConflict[]): Project {
    if (!made.length) return p;
    const out = parse(JSON.stringify(p));
    addConflicts(out, made.splice(0));
    return out;
  }

  /**
   * The copies' records into the project to write, shown by the host too when it still shows that
   * file (the next save keeps them; another project shown meanwhile never gets them).
   */
  private async recordCopies(p: Project, made: MergeConflict[], dir: string, file: string, path: string): Promise<Project> {
    if (!made.length) return p;
    let out = ProjectStore.withCopies(p, made);
    if (this.loc.kind !== 'local' || this.loc.dir !== dir || this.loc.file !== file) return out;
    const more = this.host.applyMerged(p, out) || undefined;
    // Already shown: the other images stored before the file is written (D-065, #35); not storable ->
    // the version they come from kept whole as a conflict copy; that failing too -> nothing written.
    if (more?.deviceOnly.length) {
      try {
        await storeDeviceOnly(more, this.imageCtx());
      } catch {
        const extra: MergeConflict[] = [];
        if (!(await this.keepFileCopy(path, out, extra, IMAGE_COPY_WHY))) throw new DeviceStorageError('druhou verzi obrázku se nepodařilo uložit v zařízení');
        // Shown too (G4 C5) – only while this file is still shown (another project opened meanwhile never gets it).
        const prev = out;
        out = ProjectStore.withCopies(out, extra);
        if (this.loc.kind === 'local' && this.loc.dir === dir && this.loc.file === file) this.host.applyMerged(prev, out);
      }
    }
    return out;
  }

  /**
   * The message after a merge: the host's bar, or a dialog. Conflict copies another device made are
   * named once per device (#29); with one the bar stays until closed, as with conflicts.
   */
  private notice(where: 'file' | 'drive', conflicts: number, deviceOnly: number, d: NoticeDetail = {}) {
    const show = (copies: MergeConflict[]) => {
      const text = mergeNotice(where, conflicts, deviceOnly, { ...d, copies, hadCopies: !!d.copies?.length });
      if (this.host.mergeNotice) this.host.mergeNotice(text, conflicts + copies.length, copies.length);
      else void notify(text);
    };
    if (!d.copies?.length) return show([]);
    // Told about the project shown when it merged – another one shown meanwhile: not told there.
    const loc = this.loc;
    void takeMergedCopies(d.copies, () => this.loc === loc).then((copies) => {
      if (this.loc === loc) show(copies);
    });
  }

  /** The details of a merge's message: the first merge's copies (a second merge finds them again), both merges' counts. */
  private static detail(report: MergeReport | undefined, more: MergeReport | undefined): NoticeDetail {
    return { copies: report?.copies ?? [], lostEdits: (report?.lostEdits ?? 0) + (more?.lostEdits ?? 0), lostBlocks: (report?.lostBlocks ?? 0) + (more?.lostBlocks ?? 0), splitBlocks: (report?.splitBlocks ?? 0) + (more?.splitBlocks ?? 0), ...ProjectStore.lostFields(report, more), marked: (report?.marked ?? 0) + (more?.marked ?? 0), ...(report?.careful || more?.careful ? { careful: true } : {}), ...((report?.takenSilent ?? 0) + (more?.takenSilent ?? 0) ? { takenSilent: (report?.takenSilent ?? 0) + (more?.takenSilent ?? 0) } : {}) };
  }

  /** A colour / dual mark of a joined or deleted element in either merge (#350): summed, left out when none. */
  private static lostFields(report: MergeReport | undefined, more: MergeReport | undefined): Pick<NoticeDetail, 'lostFields'> {
    const a = report?.lostFields;
    const b = more?.lostFields;
    if (!a && !b) return {};
    return { lostFields: { here: (a?.here ?? 0) + (b?.here ?? 0), there: (a?.there ?? 0) + (b?.there ?? 0), records: (a?.records ?? 0) + (b?.records ?? 0), color: !!(a?.color || b?.color), dual: !!(a?.dual || b?.dual) } };
  }

  /**
   * An opened project with conflict copies another device made that this device doesn't know yet
   * (#29: opened without a merge shown here – taken over from Drive, merged in the background): told
   * once, in the bar.
   */
  async announceCopies(p: Project): Promise<void> {
    if (this.loc.kind !== 'drive' && this.loc.kind !== 'local') return;
    if (!(p.mergeConflicts ?? []).some((c) => c.kind === 'copy')) return;
    const loc = this.loc;
    // Known from now on only when told (another project opened meanwhile: told when this one is opened again).
    const copies = await takeUnseenCopies(p, () => this.loc === loc);
    if (!copies.length) return;
    const text = copySentence(copies);
    if (this.host.mergeNotice) this.host.mergeNotice(text, copies.length, copies.length);
    else void notify(text);
  }

  /**
   * Outbox handler for Drive saves. With project locks (D-071) only the window that edits the project
   * delivers its snapshots (it shows a merge and saves again); a leftover of a window that is gone is
   * delivered by any window, without showing it. Another window's snapshots stay in the queue.
   */
  async deliverQueued(items: QueueItem[]) {
    const last = items[items.length - 1];
    const fileId = last.key;
    // The account signed in now, decided once for this delivery (D-080).
    const uid = currentAccount();
    if (!uid) throw new NotReady('Pro odeslání na Google Disk se přihlaste.');
    // Only an earlier version's snapshot can make it take something over (never another account's group).
    const a = await driveAcc(fileId, uid, !last.uid).catch(() => {
      throw new NotReady('Úložiště v zařízení teď nejde přečíst.', 'device');
    });
    // Another account's snapshots wait for it; earlier versions' ones for the account that took them over.
    if (!queuedFor(last, a)) throw new NotReady('Uložení jiného účtu – odešle se, až se přihlásí.', 'account');
    const L = this.locks;
    if (!L) {
      // Being opened in this window: delivered once bound and shown (as with locks, #36, G4 #229).
      if (this.openingKeys.has(`drive:${fileId}`)) throw new NotReady('Projekt se právě otevírá.', 'opening');
      // One line of saves per file (G4 C1): the newest the account may deliver; the older ones with it.
      const queued = await driveQueued(fileId, a);
      const newest = queued[queued.length - 1];
      if (!newest) return; // delivered meanwhile (with an earlier group)
      await this.deliverDrive(fileId, newest.payload as string, this.driveAccount === uid, a);
      await db.sync_queue.bulkDelete(queued.map((i) => i.seq!)).catch(() => undefined);
      return;
    }
    const key = `drive:${fileId}`;
    // Busy (another window delivers or opens it): tried later – the rest of the outbox is not held up.
    const ran = await L.tryIo(key, async () => {
      // Being opened in this window: delivered once bound and shown (a merge must reach what is shown, #36).
      if (this.openingKeys.has(key)) throw new NotReady('Projekt se právě otevírá.', 'opening');
      // A merge is shown (and saved again) only where the project is edited, loaded under the lock.
      // … and only when it was opened under the account delivering now (G4 Z5).
      const mine = L.holds(key) && this.editKey === key && this.lockState === 'own' && this.driveAccount === uid;
      if (!L.holds(key) && (await L.heldElsewhere(key))) throw new NotReady('Projekt upravuje jiné okno – odešle ho to okno.', 'window');
      // Decided under the lock: what is queued NOW (delivered or replaced meanwhile).
      // One line of saves per file for the signed-in account: its own snapshots and those without an
      // account together – only the newest is uploaded, the older ones go with it (G4 C1).
      const mineQueued = await driveQueued(fileId, a);
      const newest = mineQueued[mineQueued.length - 1];
      if (!newest) return;
      await this.deliverDrive(fileId, newest.payload as string, mine, a);
      // Delivered: removed still under the lock (an opening window must not take them for unsent),
      // a newer item than the ones handed over too.
      await db.sync_queue.bulkDelete([...items.map((i) => i.seq!), ...mineQueued.map((i) => i.seq!)]).catch(() => undefined);
    });
    if (!ran) throw new NotReady('Projekt se právě odesílá nebo otevírá v jiném okně.', 'soon');
  }

  /** Uploads the newest snapshot of a Drive project, merging remote changes first (`shown`: this window shows the merge). */
  private async deliverDrive(fileId: string, content: string, shown: boolean, a: DriveAcc) {
    const turn = () => void (this.locKey === `drive:${fileId}` && this.driveTurn++);
    turn();
    let merged = false;
    const told = this.news;
    await this.deliverDriveMerged(fileId, content, shown, a, () => (merged = true)).finally(turn).then(
      async () => {
        if (shown) await this.sentFrom(fileId, a).catch(() => undefined);
        refusalTold.delete(`${a.uid}:full`);
        for (const k of [...refusalTold]) if (k.startsWith(`${a.uid}:${fileId}:`)) refusalTold.delete(k);
        largeSeen.delete(`${a.uid}:${fileId}`);
        if (shown) this.verifySoon(fileId, a.uid);
      },
      async (e) => {
        if (shown && this.locKey === `drive:${fileId}`) {
          if (merged) await this.mergedNews(fileId, a, told).catch(() => undefined);
          // „Načíst“ waits for it no more. (Saved again while it was merged: that goes next, in this flush or in another one.)
          if (e instanceof NotReady && e.why === 'merge') this.savedAgain = true;
          else this.newsGone?.();
        }
        // Drive keeps refusing (#185: full, the file gone, no permission, a limit on items): a lasting
        // refusal – waits on the device, the open project told once (the status bar keeps saying it);
        // never retried every few seconds.
        // Another account signed in meanwhile (its token answered – 404, 403): nothing said about this
        // account's file – it waits for its account (D-080), never a lasting refusal (#185 follow-up).
        if (currentAccount() !== a.uid) throw new NotReady('Přihlášený účet se změnil – odešle se pod původním účtem.', 'account');
        const r = e instanceof DeviceFull ? e : e instanceof DeviceStorageError ? new DeviceFull() : driveRefusal(e);
        // Too large (#218): its changes are offered in the Hub; another reason that holds (another refusal, a
        // damaged file, a newer app's version) = no longer (it says its own). A passing failure says nothing.
        if (r?.code === 'drive-large') largeSeen.add(`${a.uid}:${fileId}`);
        else if (r || e instanceof DriveDamaged || e instanceof DriveNewer) largeSeen.delete(`${a.uid}:${fileId}`);
        if (r) {
          const k = toldKey(a.uid, fileId, r);
          if (shown && this.loc.kind === 'drive' && this.loc.fileId === fileId && !refusalTold.has(k)) {
            refusalTold.add(k);
            void notify(r.message);
          }
          throw r;
        }
        // The open project's file is damaged on Drive (#78): told once per damaged version.
        if (e instanceof DriveDamaged && shown && this.loc.kind === 'drive' && this.loc.fileId === fileId) {
          const k = `${a.uid}:${fileId}:${damagedSeen.get(`${a.uid}:${fileId}`) ?? ''}`;
          if (!damagedTold.has(k)) {
            damagedTold.add(k);
            void notify(e.message);
          }
        }
        // A newer app wrote it (#128): the open project turns read-only – its work waits on the device.
        if (e instanceof DriveNewer && shown && this.loc.kind === 'drive' && this.loc.fileId === fileId) this.foundNewer(`drive:${fileId}`);
        throw e;
      },
    );
  }

  private async deliverDriveMerged(fileId: string, content: string, shown: boolean, a: DriveAcc, onShown: () => void) {
    await deliverDriveSnapshot(fileId, content, this.driveIO, (snapshot, merged, report, recorded) => {
      // … made from a snapshot this window knows (#117): another window's (no locks) would be merged against
      // as if this window had removed what only that one wrote – merged here when it saves (takeMissed).
      if (shown && this.loc.kind === 'drive' && this.loc.fileId === fileId && this.knows(fileId, a.uid, content)) {
        let more: MergeReport | undefined;
        try {
          more = this.host.applyMerged(snapshot, merged) || undefined;
        } catch {
          // Synchronously, before anything else runs (D-096): no save may queue what is shown now.
          this.detachFailedMerge(fileId, snapshot);
          return; // this round still uploads the merged snapshot it recorded
        }
        onShown();
        // Shown: the recorded snapshot is known here – the next save (with it) may replace it (D-096).
        // The snapshot it was made from too: what this window shows comes from it (never merged against again as unknown).
        if (recorded !== undefined) {
          this.know(fileId, a.uid, recorded, { also: [content] });
          this.lastQueued = recorded;
        }
        // Only the conflict lists joined (nothing new found, nothing here changed): quietly – a copy
        // another device made is then only in the list (#29: nothing of this device's work is gone).
        // New conflicts are always reported.
        const quiet = !(report?.total || more?.total) && sameWork(snapshot, merged);
        if (quiet) void noteCopiesSeen(report?.copies ?? []);
        // Save what is shown now (merged + typed meanwhile): it replaces any snapshot from before the
        // merge still queued, which would otherwise be uploaded over the merge (D-037, K0).
        // What the second merge keeps on the device only (typed meanwhile vs merged) is stored first (D-065, #35).
        const saveShown = () => {
          this.markPending();
          void this.saveCurrent(() => this.loc.kind === 'drive' && this.loc.fileId === fileId);
        };
        // Not storable: detached (D-097) – the merged snapshot this round uploads keeps the other version.
        if (more?.deviceOnly.length)
          this.keepImagesThen(fileId, a.uid, more, merged, (ok) => {
            if (ok) return saveShown();
            if (this.loc.kind === 'drive' && this.loc.fileId === fileId) this.detachFailedMerge(fileId, snapshot);
          });
        else saveShown();
        if (!quiet) this.notice('drive', (report?.total ?? 0) + (more?.total ?? 0), (report?.deviceOnly.length ?? 0) + (more?.deviceOnly.length ?? 0), ProjectStore.detail(report, more));
      }
    }, a);
  }

  // ------------------------------------------------------------------ a newer version on Drive (#828, D-272)

  private news: (DriveNews & { loc: Location }) | null = null;
  /** Which version on Drive is in what this window shows (opened, loaded or sent here last). */
  private shownPlace: (ShownPlace & { loc: Location }) | null = null;
  /** Grows with every delivery (its beginning and end) and loading: an answer asked for before says nothing any more. */
  private driveTurn = 0;

  /** What is known to be newer on Drive than the project shown (as of the last question, nothing is asked). */
  get driveNews(): DriveNews | null {
    const n = this.news;
    if (!n || n.loc !== this.loc || this.accountLocked || this.newer === 'found') return null;
    if (this.pending && !this.readOnly) n.unsent = true;
    return n;
  }

  /** One small question about the file, never its content. False = nothing to ask about now. */
  async checkNewer(): Promise<boolean> {
    const { loc } = this;
    const uid = this.driveAccount;
    if (loc.kind !== 'drive' || !uid || this.accountLocked || this.newer === 'found' || !this.driveIO.state) return false;
    const { fileId } = loc;
    if (this.openingKeys.has(`drive:${fileId}`)) return false;
    const turn = this.driveTurn;
    const s = await this.driveIO.state(fileId);
    const pos: DrivePos = { version: s.version, ...(s.rev ? { rev: s.rev } : {}), marks: parseMarks(s.props) };
    const a = await driveAcc(fileId, uid, false);
    const write = !this.readOnly;
    const { newer, unsent } = await this.compare(loc, a, write, pos);
    // Sent, loaded or opened meanwhile: that has looked at Drive itself.
    if (this.loc !== loc || this.driveTurn !== turn || this.accountLocked) return true;
    if (newer && this.news?.place !== drivePlace(pos)) keptApart.delete(loc.fileId);
    this.news = newer ? { loc, place: drivePlace(pos), at: Date.parse(s.modified ?? '') || 0, unsent: unsent || this.pending } : null;
    this.host.changed();
    return true;
  }

  /** Is what Drive has newer than what is shown? The window that edits knows by its base, another one by what it opened. */
  private async compare(loc: Location & { kind: 'drive' }, a: DriveAcc, write: boolean, pos: DrivePos): Promise<{ newer: boolean; unsent: boolean }> {
    const own = this.shownPlace?.loc === loc ? this.shownPlace : null;
    const { unsent, head } = await newestOnDevice(loc.fileId, a, false);
    // (The base may be behind it: a full device storage.)
    if (pos.rev && pos.rev === own?.rev) return { newer: false, unsent };
    if (!write) {
      // Another window's work waits to be sent: what the device has is newer, and that window merges it.
      if (unsent) return { newer: false, unsent: false };
      const content = this.currentFile()?.content;
      return { newer: newerThan(pos, { version: own?.version, rev: own?.rev, h: own?.h, ...(content ? { saved: await contentId(content) } : {}) }), unsent: false };
    }
    const row = await readDriveRow('base', loc.fileId, a);
    const base = await versionOf(row);
    // Its own upload got there, only the answer was lost: the next delivery finds that out.
    if (unsent && pos.marks?.head && readLine((await getDoc(driveSentKey(a.uid, loc.fileId)))?.info)?.h === pos.marks.head.h) return { newer: false, unsent };
    // No base (it never fitted into the device's storage): by what is shown.
    if (!base) return { newer: !!own && newerThan(pos, own), unsent };
    // A version this window never showed (another window without locks loaded it): newer than what is here. (The newest on the
    // device is asked about: under this window's own unsent work the base may be one it never showed by itself.)
    return { newer: (typeof head === 'string' && !this.knows(loc.fileId, a.uid, head)) || newerThan(pos, { version: row?.version, rev: base.rev, h: base.h }), unsent };
  }

  /** Sent by this window: what Drive has now is what it shows – when the merge was really shown. */
  private async sentFrom(fileId: string, a: DriveAcc): Promise<void> {
    const { loc } = this;
    if (loc.kind !== 'drive' || loc.fileId !== fileId) return;
    const row = await readDriveRow('base', fileId, a);
    const base = await versionOf(row);
    if (this.loc !== loc || !base || !this.knows(fileId, a.uid, base.content)) return;
    this.shownPlace = { loc, version: row?.version, rev: base.rev, h: base.h };
    const had = this.news;
    this.news = null;
    this.newsGone?.();
    if (had) this.host.changed();
  }
  /** Drive's version merged and shown here, only the upload failed: it is news no more, nor is what was `told` before Drive was read for it. */
  private async mergedNews(fileId: string, a: DriveAcc, told: DriveNews | null): Promise<void> {
    const row = await readDriveRow('base', fileId, a);
    const base = await versionOf(row);
    const { news } = this;
    if (!news || news.loc !== this.loc || (news !== told && (!base || (base.rev || row?.version) !== news.place))) return;
    this.news = null;
    this.host.changed();
  }
  /** „Načíst“ waiting for the unsent work: merged, or it couldn't be sent. */
  private newsGone: (() => void) | null = null;
  /** What was being sent for it was saved again meanwhile: not a failure. */
  private savedAgain = false;

  /**
   * „Načíst“: Drive's version into the project shown. With nothing unsent here it only takes the place of the one it was
   * made from – nothing is uploaded, or two devices would offer each other their loading for ever. Unsent work goes the way
   * of every save: the delivery merges it. `reopen` = it has to be opened anew (a newer app's, shared meanwhile …);
   * `left` = another project is open. Throws why it could not be loaded.
   */
  async loadNewer(): Promise<'loaded' | 'reopen' | 'left'> {
    const { loc } = this;
    const uid = this.driveAccount;
    if (loc.kind !== 'drive' || !uid || this.accountLocked) return 'left';
    const { fileId } = loc;
    const here = () => this.loc === loc && !this.accountLocked;
    const a = await driveAcc(fileId, uid, false);
    for (let round = 0; round < LOAD_ROUNDS; round++) {
      if (!here()) return 'left';
      const write = !this.readOnly;
      const { name } = this;
      // Editing was taken away before this work was saved (#53): kept as a copy first, never replaced.
      if (!write && this.pending) {
        const why = await this.keepLostWork();
        if (why || (this.pending && here())) throw new Error(why ?? 'vaše neuložené změny by se nahradily. Uložte je nejdřív přes Soubor → Uložit jako.');
        if (!here()) return 'left';
      }
      if (write && !(await this.flush(here))) {
        if (!here()) return 'left';
        throw new Error(this.error ?? 'vaše změny se nepodařilo uložit');
      }
      const own = await newestOnDevice(fileId, a, false);
      if (!own.known) throw new DeviceStorageError('úložiště v zařízení teď nejde přečíst');
      if (own.unsent && !write) return 'reopen';
      if (own.unsent) {
        await newestOnDevice(fileId, a); // (a save that never reached the outbox is queued)
        // (The whole outbox goes: the merge of this project is all that is waited for.)
        this.savedAgain = false;
        const merged = new Promise<void>((r) => (this.newsGone = r));
        await Promise.race([this.queue.flush(), merged]).finally(() => (this.newsGone = null));
        // (A newer app's version there: nothing merged, its own bar says so.)
        if (!here() || this.newer) return 'left';
        if (!this.driveNews) return keptApart.has(fileId) ? 'left' : 'loaded'; // (kept apart: that was said)
        if (!this.savedAgain && (await newestOnDevice(fileId, a, false)).unsent) throw new Error('vaše změny se teď nepodařilo odeslat. Zůstávají v zařízení a sloučí se, jakmile to půjde.');
        continue;
      }
      const base = await readDriveRow('base', fileId, a);
      const got = await this.openPlaced(fileId);
      if (!here()) return 'left';
      const { content } = got.r;
      const p = tryParse(content);
      if (!p) throw new DriveDamaged(isJson(content) ? 'other' : 'open');
      if (tooNewJson(content) || p.share || write === this.readOnly) return 'reopen';
      if (!write) {
        this.host.applyMerged(this.host.project(), p);
        this.know(fileId, uid, content);
      } else {
        // Bound to a backup, nothing opened here: this window has no record of what it shows (#117).
        if (!this.syncs.has(`${uid}:${fileId}`)) return 'reopen';
        const r = await this.takeDrive(loc, a, own.content, base, got, p);
        if (r === 'again') continue;
        if (r !== 'taken') return r;
      }
      const h = await contentId(content);
      // (Another project opened meanwhile, or saved elsewhere: nothing of this is its.)
      if (!here()) return 'left';
      this.driveTurn++;
      this.news = null;
      this.shownPlace = { loc, version: got.r.file.version, rev: got.r.file.headRevisionId, h };
      this.fileOpened(content);
      // (Renamed here while it was downloaded: that name stays.)
      if (this.name === name) {
        this.name = projectNameFromFile(got.r.file.name);
        nameDrive(fileId, this.name);
      }
      if (!this.pending) this.savedAt = Date.parse(got.r.file.modifiedTime) || Date.now();
      this.host.changed();
      void this.announceCopies(p);
      return 'loaded';
    }
    throw new Error('projekt se právě ukládá, zkuste to za chvíli znovu');
  }

  /**
   * Drive's version becomes the device's base and copy, then it is shown. Only while nothing was saved or sent here since
   * it was asked for (`copy`, `base`), looked at in the same transaction: else `again`, the unsent work goes first.
   */
  private async takeDrive(loc: Location & { kind: 'drive' }, a: DriveAcc, copy: string | undefined, base: { content?: string } | undefined, got: Awaited<ReturnType<ProjectStore['openPlaced']>>, p: Project): Promise<'taken' | 'again' | 'reopen'> {
    const { fileId } = loc;
    const { content } = got.r;
    const was = await versionOf(base);
    // (The base may be behind what is shown – it didn't fit into the device's storage: then what was read from Drive last.)
    const last = this.syncs.get(`${a.uid}:${fileId}`)?.last;
    const ahead = last !== undefined && this.shownPlace?.loc === loc && this.shownPlace.h === (await contentId(last));
    const from = was && tryParse(ahead ? last : was.content);
    // Nothing to merge against, or a version this window never showed: decided by opening it.
    if (!from || !copy || !this.knows(fileId, a.uid, was.content)) return 'reopen';
    // This device's last save was overwritten there (D-230): sent again, the delivery merges the two.
    if (got.line && was.content !== content && !contains(got.line, was, ownWriter(a.uid))) {
      await this.queueAgain(fileId, copy, a, was.content);
      return 'again';
    }
    const row = { content, version: got.pos?.version ?? got.r.file.version ?? '', ...(got.line ? { info: lineInfo(got.line, got.pos?.rev) } : {}) };
    let stored: boolean;
    try {
      stored = await withHistory(got.line && was.h !== got.line.h ? [was] : [], (more) =>
        db.transaction('rw', db.docs, db.sync_queue, async () => {
          const { newest, copy: now } = await driveState(fileId, a);
          const b = await readDriveRow('base', fileId, a);
          if (newest || unqueued(newest, now) || b?.content !== was.content || (now?.content || b.content) !== copy || !(await this.genOk(loc))) return false;
          const updatedAt = Date.now();
          await db.docs.put({ key: driveBaseKey(a.uid, fileId), ...row, updatedAt });
          await db.docs.put({ key: driveCacheKey(a.uid, fileId), content, updatedAt });
          await pushHistory(a.uid, fileId, more);
          return true;
        }),
      );
    } catch {
      throw new DeviceStorageError();
    }
    if (!stored) return 'again';
    noteRemote(a.uid, fileId, row.version, true);
    tellOlder(`drive:${fileId}`, olderSince(was.content, content));
    // Another project opened meanwhile: it has it on the device, nothing is shown here.
    if (this.loc !== loc) return 'again';
    const cur = this.host.project();
    if (!this.pending && !this.saving && sameWork(from, cur)) {
      try {
        this.host.applyMerged(cur, p);
      } catch {
        this.detachFailedMerge(fileId, cur);
        return 'again';
      }
      this.know(fileId, a.uid, content);
    } else {
      // Typed while it was being stored: merged as a version this window has not shown (#117), then saved.
      // Against the very version it was made from, never a guessed one.
      this.takeMissed(fileId, a.uid, content, from);
      if (this.loc !== loc) return 'again';
      if (this.again && !this.saving) {
        this.again = false;
        void this.saveCurrent(() => this.loc === loc);
      }
    }
    // Another device's save was overwritten and nobody has brought it back yet (D-230): the delivery does.
    if (got.line && got.pos?.marks && (await openOverwritten(a.uid, fileId, got.pos.marks, got.line.seen, [got.line.h, ...got.line.anc])).length) {
      await this.queueAgain(fileId, content, a, content);
      this.queue.flushSoon('drive');
    }
    return this.loc === loc ? 'taken' : 'again';
  }

  // ------------------------------------------------------------------ a save overwritten by another device (#641, D-230)

  private verifyTimer = 0;
  /**
   * Asked once a while after the last save: is it still on Drive? A device that saved first can't know from its
   * own upload that another one went over it. Only for the open project with nothing new to save, online.
   */
  private verifySoon(fileId: string, uid: string) {
    if (!this.driveIO.state) return;
    clearTimeout(this.verifyTimer);
    this.verifyTimer = window.setTimeout(() => {
      this.verifyTimer = 0;
      if (this.loc.kind !== 'drive' || this.loc.fileId !== fileId || this.pending || this.saving) return;
      // Offline just now: asked once it is back, with the ones left by earlier runs.
      if (!connectivity.up('drive')) {
        this.verifiedFor = null;
        return this.verifyLeft(uid);
      }
      void this.verifyDrive(fileId, uid).catch(() => undefined);
    }, this.verifyMs);
    (this.verifyTimer as unknown as { unref?: () => void }).unref?.();
  }

  /** The account whose saves left unasked by an earlier run were looked at. */
  private verifiedFor: string | null = null;
  /** Saves of an earlier run nobody asked about (closed or crashed right after the upload): each asked once after the start. */
  private verifyLeft(uid: string | null) {
    if (!uid || uid === this.verifiedFor || !this.driveIO.state) return;
    this.verifiedFor = uid;
    const later = () => {
      const off = connectivity.onChange('drive', (on) => {
        if (!on) return;
        off();
        void run();
      });
    };
    const run = async () => {
      if (currentAccount() !== uid) return void (this.verifiedFor = null);
      if (!connectivity.up('drive')) {
        return later();
      }
      for (const k of (await keysWithPrefix(verifyPrefix(uid)).catch(() => [])).slice(0, 20)) {
        const id = k.slice(verifyPrefix(uid).length);
        // Saved here meanwhile: asked a while after that save (once, not twice).
        if (this.verifyTimer && this.locKey === `drive:${id}`) continue;
        let lost = false;
        await this.verifyDrive(id, uid).catch(async (e: unknown) => {
          lost = isNetworkError(e);
          // The file is gone: nothing to ask about any more.
          if (e instanceof DriveError && e.status === 404) await deleteDocs(k);
        });
        // Online was only a guess (an outage's report taken back, #675): asked when the connection changes again.
        if (lost) return later();
      }
      await sweepHistory().catch(() => undefined);
    };
    const t = window.setTimeout(() => void run(), Math.min(5_000, this.verifyMs));
    (t as unknown as { unref?: () => void }).unref?.();
  }

  /**
   * One request: Drive's marks. This device's last save not contained in the file, or another device's save
   * overwritten – queued again (the delivery merges). Something queued already = it is looked at then.
   */
  async verifyDrive(fileId: string, uid: string): Promise<'ok' | 'queued' | 'skipped'> {
    const key = `drive:${fileId}`;
    const L = this.locks;
    let res: 'ok' | 'queued' | 'skipped' = 'skipped';
    // Never while the project is being opened, delivered or edited by another window (that one asks itself).
    const run = async () => {
      if (this.openingKeys.has(key) || (L && !L.holds(key) && (await L.heldElsewhere(key)))) return;
      res = await this.askDrive(fileId, uid);
    };
    if (L) await L.tryIo(key, run);
    else await run();
    if ((res as string) === 'queued') this.queue.flushSoon('drive');
    return res;
  }

  private async askDrive(fileId: string, uid: string): Promise<'ok' | 'queued' | 'skipped'> {
    if (currentAccount() !== uid) return 'skipped';
    const a = await driveAcc(fileId, uid, false);
    if ((await driveQueued(fileId, a)).length) return 'skipped';
    const pos = await drivePos(this.driveIO, fileId);
    const baseRow = await readDriveRow('base', fileId, a);
    const base = await versionOf(baseRow);
    const done = () => deleteDocs(verifyPrefix(uid) + fileId);
    if (!pos.marks?.head || !base) {
      await done();
      return 'ok';
    }
    const line = lineageOf(pos.marks, pos.marks.head.h);
    if (contains(line, base, ownWriter(uid)) && !(await openOverwritten(uid, fileId, pos.marks, line.seen, [line.h, ...line.anc])).length) {
      // Its revisions couldn't be read in this run: asked again after the next start.
      if (!pos.marks.slots.some((x) => unread.has(`${uid}:${fileId}:${x.h}`))) await done();
      return 'ok';
    }
    if (currentAccount() !== uid) return 'skipped';
    const content = (await readDriveRow('cache', fileId, a))?.content || base.content;
    if (this.openingKeys.has(`drive:${fileId}`)) return 'skipped';
    return (await this.queueAgain(fileId, content, a, base.content)) ? 'queued' : 'skipped';
  }

  /** The device copy queued for another delivery – unless something is queued already, or `base` it was read with is not the base any more (it would go over what was sent or loaded meanwhile). */
  private queueAgain(fileId: string, content: string, a: DriveAcc, base?: string): Promise<boolean> {
    const { uid } = a;
    return this.queue.enqueue('drive-save', fileId, content, false, uid, async () => (base === undefined || (await readDriveRow('base', fileId, a))?.content === base) && !(await db.sync_queue.where('key').equals(fileId).toArray()).some((i) => i.kind === 'drive-save' && (!i.uid || i.uid === uid)));
  }

  // ------------------------------------------------------------------ unsent changes of a damaged Drive file (#78)

  /**
   * Drive projects of the signed-in account whose changes wait because the file on Drive is damaged (#78)
   * or the project is larger than 200 MB (#218); a damaged file is said first.
   */
  async unsentDamaged(): Promise<UnsentDamaged[]> {
    const uid = currentAccount();
    if (!uid) return [];
    const out: UnsentDamaged[] = [];
    const whys = new Map<string, UnsentWhy>();
    for (const k of largeSeen) whys.set(k, 'large');
    for (const k of damagedSeen.keys()) whys.set(k, 'damaged');
    for (const [k, why] of whys) {
      if (!k.startsWith(`${uid}:`)) continue;
      const fileId = k.slice(uid.length + 1);
      try {
        const a = await dropAcc(fileId, uid);
        const u = await db.transaction('r', db.docs, db.sync_queue, () => unsentOf(fileId, a));
        if (!u) continue;
        // A project near or above the cap (#218) is not parsed for its card (the Hub is the start screen –
        // two parses of 200 MB could exhaust the memory): its name on Drive, sharing looked for in the text.
        const big = u.content.length * 3 > DRIVE_NEAR_MAX;
        const p = big ? null : tryParse(u.content);
        const title = big ? driveNames.get(fileId)?.name || 'Projekt z Google Disku' : p?.meta?.title || 'Projekt z Google Disku';
        const shared = big ? /"share"\s*:\s*\{/.test(u.content) : !!p?.share;
        out.push({ fileId, title, at: u.at, count: u.seqs.length, content: u.content, token: { uid, fileId, seqs: u.seqs, copy: u.copy, why }, why, shared });
      } catch {
        /* storage unreadable: not offered */
      }
    }
    return out.sort((x, y) => y.at - x.at);
  }

  /** The project bound here is the damaged file: kept open as an unsaved project (D-077), never written into the file. */
  async detachDamaged(fileId: string): Promise<boolean> {
    if (this.loc.kind !== 'drive' || this.loc.fileId !== fileId) return false;
    // Another window edits it (D-071): this one stays as it is (that window decides).
    const k = `drive:${fileId}`;
    if (this.locks && !this.locks.holds(k) && (await this.locks.heldElsewhere(k))) return false;
    while (this.renaming) await this.renaming.catch(() => undefined);
    while (this.saving) await this.saving.catch(() => false);
    if (this.loc.kind !== 'drive' || this.loc.fileId !== fileId) return false;
    this.set({ kind: 'memory' }, this.name);
    this.host.changed();
    return true;
  }

  /**
   * Drops the unsent changes shown (`t`) of a file that is still damaged on Drive (checked online):
   * the items, the device copy back to the last good version (the base) – never the base, another
   * account's or not taken-over earlier data. What is dropped is kept first (`dropped:`), in the same
   * transaction: nothing is dropped when it can't be kept.
   */
  async discardDamaged(t: UnsentToken): Promise<DiscardResult> {
    const { uid, fileId } = t;
    if (currentAccount() !== uid) return 'account';
    const key = `drive:${fileId}`;
    if (this.editKey === key) return 'open';
    if (this.openingKeys.has(key)) return 'busy';
    const L = this.locks;
    const had = !!L?.holds(key);
    // Waited for briefly: a lock just given up (this window detached it) is released asynchronously.
    if (L && !had && !(await L.acquire(key, 300))) return 'elsewhere';
    try {
      const run = () => this.dropUnsent(t);
      if (!L) return await run();
      const r = await L.withIo(key, run, this.driveIoWaitMs).catch((e) => {
        if (e instanceof IoBusy) return 'busy' as const;
        throw e;
      });
      // Windows showing it read-only keep what they show as an unsaved project.
      if (r === 'discarded') L.dropped(key);
      return r;
    } finally {
      if (L && !had && this.editKey !== key) L.release(key);
    }
  }

  /** Another window discarded this project's unsent changes (#78): shown here read-only, kept as an unsaved project. */
  private async droppedElsewhere(key: string) {
    if (this.editKey !== key || this.locks?.holds(key)) return;
    while (this.saving) await this.saving.catch(() => false);
    if (this.editKey !== key || this.locks?.holds(key)) return;
    this.set({ kind: 'memory' }, this.name);
    this.host.droppedElsewhere?.();
    this.host.changed();
  }

  /**
   * The file on Drive checked now (online, its content downloaded – never what was remembered): false =
   * readable again (its changes are delivered as usual). Throws offline; DriveGone when it is gone.
   */
  async stillDamaged(fileId: string): Promise<boolean> {
    const uid = currentAccount();
    const version = await this.driveIO.version(fileId);
    const ok = !!tryParse(await this.driveIO.read(fileId));
    if (uid) noteRemote(uid, fileId, version, ok);
    if (ok) this.queue.flushSoon('drive');
    return !ok;
  }

  /**
   * Still too large to send (#218, checked now, online): this device's newest unsent content above the cap,
   * or the file on Drive above it (its size read with the version). False = sendable again (delivered as
   * usual). Throws offline; DriveGone when the file is gone.
   */
  async stillTooLarge(fileId: string, content: string): Promise<boolean> {
    if (content.length * 3 > DRIVE_READ_MAX && utf8Bytes(content) > DRIVE_READ_MAX) return true;
    try {
      await this.driveIO.version(fileId);
    } catch (e) {
      if (e instanceof DriveTooLarge) return true;
      throw e instanceof DriveError && e.status === 404 ? new DriveGone() : e;
    }
    const uid = currentAccount();
    if (uid) largeSeen.delete(`${uid}:${fileId}`);
    this.queue.flushSoon('drive');
    return false;
  }

  /**
   * Still unsendable for the reason shown (checked now): false = sendable again (repaired). Too large: on
   * what is unsent now (not what was shown – it may have been made smaller since); nothing unsent = false
   * (sent meanwhile – the open project is not detached for nothing).
   */
  async stillUnsendable(u: { fileId: string; why: UnsentWhy }): Promise<boolean> {
    if (u.why !== 'large') return this.stillDamaged(u.fileId);
    const uid = currentAccount();
    if (!uid) return true;
    const now = await dropAcc(u.fileId, uid).then((a) => db.transaction('r', db.docs, db.sync_queue, () => unsentOf(u.fileId, a)));
    return now ? this.stillTooLarge(u.fileId, now.content) : false;
  }

  private async dropUnsent(t: UnsentToken): Promise<DiscardResult> {
    const { uid, fileId } = t;
    if (t.why === 'large') {
      // Still too large (checked now, on what is unsent now): made small enough meanwhile = sent as usual.
      const now = await dropAcc(fileId, uid).then((a) => db.transaction('r', db.docs, db.sync_queue, () => unsentOf(fileId, a)));
      if (!now) return 'changed';
      if (!(await this.stillTooLarge(fileId, now.content))) return 'repaired';
    }
    // Still damaged on Drive (checked now): a file restored meanwhile is delivered as usual instead.
    else if (!(await this.stillDamaged(fileId))) return 'repaired';
    if (currentAccount() !== uid) return 'account';
    const a = await dropAcc(fileId, uid);
    let res = 'changed' as DiscardResult;
    try {
      await db.transaction('rw', db.docs, db.sync_queue, async () => {
        const u = await unsentOf(fileId, a);
        const copyNow = u?.copy ?? null;
        if (!u || u.seqs.join() !== t.seqs.join() || JSON.stringify(copyNow) !== JSON.stringify(t.copy)) return;
        const at = Date.now();
        // Never bound to the live sharing when opened later (the shared copy keeps its changes – F6b).
        const kept = tryParse(u.content)?.share ? withoutShare(u.content) : u.content;
        await db.docs.put({ key: `${droppedPrefix(uid)}${fileId}:${at}`, content: kept, info: { fileId, title: titleOf(u.content, 'Projekt z Google Disku') }, updatedAt: at });
        await db.sync_queue.bulkDelete(u.seqs);
        // The device copy back to the last good version: a copy newer than the base would be queued again.
        const base = await readDriveRow('base', fileId, a);
        await db.docs.put({ key: driveCacheKey(uid, fileId), content: base?.content && tryParse(base.content) ? base.content : '', updatedAt: at });
        await db.docs.delete(driveSentKey(uid, fileId));
        await dropHistory(uid, fileId);
        // Writes of other devices merged only into what is dropped now: not contained any more (D-230).
        const line = readLine(base?.info);
        if (base && line?.plus) await db.docs.put({ ...base, key: driveBaseKey(uid, fileId), info: { ...line, plus: undefined } });
        res = 'discarded';
      });
    } catch {
      return 'storage';
    }
    // Kept only in this device now: the browser asked not to evict it (#115).
    if (res === 'discarded') requestPersistence();
    // The queue's state of the target (refusal, back-off) forgotten here; other windows on their next pass.
    if (res === 'discarded') {
      largeSeen.delete(`${uid}:${fileId}`);
      await this.queue.discard('drive-save', fileId, () => false);
    }
    return res;
  }

  /** Discarded versions of the signed-in account, newest first. */
  async listDropped(): Promise<DroppedVersion[]> {
    const uid = currentAccount();
    if (!uid) return [];
    try {
      const rows = await db.docs.where('key').startsWith(droppedPrefix(uid)).toArray();
      return rows
        .map((r) => {
          const info = r.info as { fileId?: string; title?: string } | undefined;
          return { key: r.key, fileId: info?.fileId ?? '', title: info?.title || 'Projekt z Google Disku', at: r.updatedAt };
        })
        .sort((x, y) => y.at - x.at);
    } catch {
      return [];
    }
  }

  /** A discarded version's content; null = gone. */
  async droppedContent(key: string): Promise<string | null> {
    return (await getDoc(key))?.content ?? null;
  }

  /** Deletes a discarded version – only the one shown (`at`). */
  async deleteDropped(key: string, at: number): Promise<boolean> {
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

  /**
   * This device holds a version of a Drive project for the signed-in account – its device copy or a queued
   * snapshot (#117): a backup is never bound over it (what the backup was made from isn't known).
   * Unreadable = held (nothing on the device may be gone over).
   */
  async heldOnDevice(fileId: string): Promise<boolean> {
    const uid = currentAccount();
    if (!uid) return false;
    try {
      const a = await driveAcc(fileId, uid, false);
      // The base alone too: the copy may not have fitted (D-244).
      return !!(await readDriveRow('cache', fileId, a))?.content || !!(await readDriveRow('base', fileId, a))?.content || (await driveQueued(fileId, a)).length > 0;
    } catch {
      return true;
    }
  }

  /** The newest time this account discarded a file's unsent changes (0 = never): an older backup isn't bound to it again. */
  async droppedAt(fileId: string): Promise<number> {
    const uid = currentAccount();
    if (!uid) return 0;
    try {
      const rows = await db.docs.where('key').startsWith(`${droppedPrefix(uid)}${fileId}:`).toArray();
      return Math.max(0, ...rows.map((r) => r.updatedAt));
    } catch {
      return 0;
    }
  }

  /** Short status text for the status bar. */
  statusText(): string {
    if (this.loc.kind === 'memory') return '';
    if (this.readOnly) return 'Jen pro čtení';
    if (this.saving) return 'Ukládám…';
    if (this.error) return `⚠ Neuloženo: ${this.error}`;
    if (this.pending) return 'Neuložené změny…';
    const where = this.loc.kind === 'drive' ? 'v zařízení (Google Disk)' : 'v počítači';
    return `✓ Uloženo ${where} ${this.savedAt ? new Date(this.savedAt).toLocaleTimeString('cs-CZ', { hour: '2-digit', minute: '2-digit' }) : ''}`;
  }

  // ------------------------------------------------------------------ local disk

  /** Documents/AIDraft (created when needed). */
  async localBase(): Promise<string> {
    const { documentDir, join } = await import('@tauri-apps/api/path');
    return join(await documentDir(), 'AIDraft');
  }

  /**
   * A new project folder <parent>/<name> (or „<name> (2)“ …) with `p` in its file – never one that exists: another
   * window / app instance creating the same name at the same moment makes this one take the next name (#71). Both are
   * made in one step (#765): never an empty folder left when the write fails or the window closes (iPadOS and Android
   * have no such command and may not remove a folder: one stays there). `still` (F8) is checked before anything is created.
   */
  private async makeFolder(parent: string, name: string, p: Project, still?: () => boolean): Promise<{ dir: string; name: string; file: string }> {
    const { exists, mkdir } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');
    if (!(await exists(parent))) await mkdir(parent, { recursive: true });
    for (let i = 1; i < 1000; i++) {
      const n = i === 1 ? name : `${name} (${i})`;
      const dir = await join(parent, n);
      if (await exists(dir)) continue;
      if (still && !still()) throw new StaleOpen();
      const file = n + PROJECT_EXT;
      try {
        await this.writeLocal(dir, file, p, true);
        return { dir, name: n, file };
      } catch (e) {
        if (!(e instanceof FolderTaken)) throw e;
      }
    }
    throw new Error(`Pro „${name}“ se nepodařilo najít volný název složky.`);
  }

  /** Where the project goes to a new place now: a new file or folder, a rename (#765). */
  private placings = new Set<Promise<unknown>>();
  /**
   * The one way there: whatever closes the project (the window, signing out) knows of it and waits (`placed`). Also for
   * what belongs to it (the versions going with the project, a batch of episodes). With the question where to: the
   * answer of a dialog comes a moment after it is gone, so the dialog is waited for too (#840); cancelled = over.
   */
  async place<T>(run: () => Promise<T>): Promise<T> {
    if (!this.placings.size) this.placeFailed = false;
    const p = run();
    this.placings.add(p);
    try {
      return await p;
    } catch (e) {
      // (Overtaken by another opening; a folder not permitted yet is asked about by who asked, #115.)
      if (!(e instanceof StaleOpen || e instanceof FileForbidden)) this.placeFailed = true;
      throw e;
    } finally {
      this.placings.delete(p);
    }
  }
  /** The project (or a new one made from it) is on its way to a new place. */
  get placing(): boolean {
    return this.placings.size > 0;
  }
  /** Something of what is under way failed, also inside what tells it by itself. */
  private placeFailed = false;
  /** It has got there and who asked for it has gone on; false = it failed. */
  async placed(): Promise<boolean> {
    let ok = true;
    while (this.placings.size) {
      await Promise.allSettled([...this.placings]);
      ok = ok && !this.placeFailed;
      await new Promise((r) => setTimeout(r));
    }
    return ok;
  }

  /**
   * A new project folder <parent>/<name>/ with `p` as it is (stamped by the caller), NOT bound to this window – an
   * episode made from its season (#361, D-180), a copy of a version. Never over an existing folder or file.
   */
  createLocalDetached(name: string, parent: string, p: Project): Promise<{ path: string; name: string }> {
    return this.place(async () => {
      const { join } = await import('@tauri-apps/api/path');
      const u = await this.makeFolder(parent, sanitizeName(name), p);
      return { path: await join(u.dir, u.file), name: u.name };
    });
  }

  /** The same on Google Drive: the new file's id. */
  createDriveDetached(name: string, content: string): Promise<string> {
    return this.place(async () => (await (this.driveIO.create ?? createDriveProject)(sanitizeName(name), content)).file.id);
  }

  /**
   * A new project folder <parent>/<name>/<name>.aidraft.json with the open project, becomes the location. `still`:
   * whether this is still what the user wants (F8) – the project is taken at the start (never a project opened
   * meanwhile), and nothing is bound when a newer opening took over (StaleOpen).
   */
  createLocal(name: string, parent?: string, still?: () => boolean): Promise<void> {
    return this.place(() => this.newLocal(name, parent, still));
  }
  private async newLocal(name: string, parent?: string, still?: () => boolean): Promise<void> {
    const p = { ...this.host.project() }; // stamped below – the shown project only once bound (#128)
    const base = parent ?? (await this.localBase());
    // Stamped like every save (D-098: this app's level) – the shown project only once bound to the new file:
    // a newer app's project (#128) stays read-only where it is when this fails.
    p.rev = nextRev(p);
    const taken = JSON.stringify({ ...p, rev: undefined }); // what is written: the shown one may be further by now
    // A new file: never merged into whatever was there before (#52 G4) – and never written over one.
    const { file, ...u } = await this.makeFolder(base, sanitizeName(name), p, still);
    // The sharing goes with the project: the new file is edited by this window only (D-203).
    const key = this.locks && p.share ? localLockKey(u.dir, file) : null;
    const own = !!key && (await this.locks!.acquire(key, 300));
    if (still && !still()) {
      if (key && this.editKey !== key) this.locks!.release(key);
      throw new StaleOpen();
    }
    this.set({ kind: 'local', dir: u.dir, file }, u.name, key);
    this.loadedOwn = own && this.locks!.holds(key!);
    const at = locKeyOf(this.loc)!;
    const wrote = this.bases.get(at)?.content;
    if (wrote !== undefined) this.fileAt = { loc: at, content: wrote }; // (written before it was bound, #831)
    this.newerAt.delete(`local:${u.dir}/${file}`);
    this.host.setRev(p.rev);
    this.lockChanged();
    if (this.shownBare() !== taken) this.changed();
    const { join } = await import('@tauri-apps/api/path');
    await this.host.madeFile?.(await join(u.dir, file)).catch(() => undefined);
  }

  /** The shown project without its stamp: what was typed while a new file was being made isn't in it, so it is saved next (#731). */
  private shownBare(): string {
    return JSON.stringify({ ...this.host.project(), rev: undefined });
  }

  /**
   * Projects in a project folder (default Documents/AIDraft): each subfolder with
   * <folder>.aidraft.json. A network folder uses the same layout. A subfolder without that file (renamed in the file
   * manager, a rename cut off – #822): every project file right in it, nothing guessed and nothing left out.
   */
  async listLocal(root?: string): Promise<LocalProject[]> {
    if (!isTauri()) return [];
    const { exists, readDir, stat } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');
    const base = root ?? (await this.localBase());
    if (!(await exists(base))) return [];
    const at = async (name: string, dir: string, file: string): Promise<LocalProject> => {
      let modified = 0;
      try {
        modified = (await stat(await join(dir, file))).mtime?.getTime() ?? 0;
      } catch {
        /* ignore */
      }
      return { name, dir, file, modified };
    };
    const inFolder = async (name: string): Promise<LocalProject[]> => {
      const dir = await join(base, name);
      // („.git“ and the like: macOS and Linux don't let the app look there – no reason to list nothing.)
      const named = exists(await join(dir, name + PROJECT_EXT));
      if (await (name.startsWith('.') ? named.catch(() => false) : named)) return [await at(name, dir, name + PROJECT_EXT)];
      // (A folder that can't be read is none of ours. „._name“ = what macOS leaves on a network disk.)
      const files = (await readDir(dir).catch(() => [])).filter((f) => !f.isDirectory && !f.name.startsWith('.') && f.name.toLowerCase().endsWith(PROJECT_EXT));
      return Promise.all(files.map((f) => at(projectNameFromFile(f.name), dir, f.name)));
    };
    const folders = (await readDir(base)).filter((e) => e.isDirectory);
    const found: LocalProject[][] = [];
    // A few folders at once: on a network disk most of the time is waiting for answers.
    let next = 0;
    const reader = async () => {
      for (let i = next++; i < folders.length; i = next++) found[i] = await inFolder(folders[i].name);
    };
    await Promise.all(Array.from({ length: 8 }, reader));
    return found.flat().sort((a, b) => b.modified - a.modified);
  }

  /** A file's content read without binding or recording anything (#229: checked before the open project is left). */
  async peekLocal(path: string): Promise<string> {
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const { dirname, basename } = await import('@tauri-apps/api/path');
    const file = await basename(path);
    // A screenplay (Fountain, text, FDX): its encoding recognised as on import (#509: Windows-1250 too).
    if (!opensAsProjectFile(file)) return readScriptText(path);
    // A project file under its short lock, as when it is opened (#52: never half written by another window).
    const dir = await dirname(path);
    const read = () => readTextFile(path);
    return this.localIo(dir, file, read).catch((e) => (e instanceof IoBusy ? read() : Promise.reject(e)));
  }

  /**
   * Rewrites another project's file in place (a branch's base after its merge, #358): `change` gets the content
   * and returns the new one (null = leave it). Written only while the file is what was read – a local file
   * under its short lock with its time checked, as every save; on Drive its version the same before reading and
   * before writing. 'changed' = changed meanwhile, 'left' = `change` declined; nothing written then. Another
   * device's write overwritten at that moment (told by the marks on the file, D-230) is merged back in and
   * written; 'raced' = that did not work out now – its mark stays, the next device that opens or saves the
   * file brings it back (it is in the file's history on Drive).
   */
  async rewriteAt(loc: string, change: (content: string) => string | null): Promise<'written' | 'changed' | 'left' | 'raced'> {
    if (loc.startsWith('drive:')) {
      const id = loc.slice('drive:'.length);
      // Under the file's lock, as this device's deliveries of it: never between another window's reading and
      // uploading; a file another window edits is left to it.
      const run = async (): Promise<'written' | 'changed' | 'left' | 'raced'> => {
        if (this.locks && !this.locks.holds(loc) && (await this.locks.heldElsewhere(loc))) return 'changed';
        const uid = currentAccount();
        const io = this.driveIO;
        const before = await drivePos(io, id);
        const content = await io.read(id);
        if (tooNewJson(content)) return 'left'; // a newer app's file is never written by this one (D-099)
        const got = await placed(io, id, before, content);
        if (got.moving) return 'changed';
        const next = change(content);
        if (next === null) return 'left';
        if (movedOn(before, await drivePos(io, id)) || currentAccount() !== uid) return 'changed';
        if (got.line && before.marks && uid) return await rewriteMarked(io, id, uid, content, next, got.line, { ...before, marks: before.marks });
        await io.upload(id, next);
        return 'written';
      };
      return this.locks ? this.locks.withIo(loc, run, this.driveIoWaitMs) : run();
    }
    const path = loc.slice('local:'.length);
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const { dirname, basename } = await import('@tauri-apps/api/path');
    const dir = await dirname(path);
    const file = await basename(path);
    return this.localIo(dir, file, async () => {
      const mtime = await fsMtime(path);
      const content = await readTextFile(path);
      if (tooNewJson(content)) return 'left';
      const next = change(content);
      if (next === null) return 'left';
      return (await this.putFile(dir, file, path, next, { kind: 'mtime', mtime })) === null ? 'changed' : 'written';
    });
  }

  /** Opens a project file from disk; returns its raw content and sets the location. */
  /** Reads a local file; binds to it only while `still()` holds (F8: a newer opening wins). */
  async openLocal(path: string, still?: () => boolean, accept?: (content: string) => boolean, sized = false): Promise<string> {
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const { dirname, basename } = await import('@tauri-apps/api/path');
    const file = await basename(path);
    // Above 200 MB only when the user confirms (#219, D-131): declined = nothing read, nothing bound.
    // `sized`: confirmed by the caller already (before the open project was left).
    if (!sized) await confirmPathSize(path);
    // A screenplay (Fountain, text, FDX): its encoding recognised as on import (#509: Windows-1250 too).
    if (!opensAsProjectFile(file)) return readScriptText(path);
    const dir = await dirname(path);
    const read = async () => {
      // The time of change BEFORE the content, and again after: a write in between (another program,
      // window) is never recorded as the base with the newer time (it would be overwritten unseen).
      let version = await fsMtime(path);
      let content = await readTextFile(path);
      for (let i = 0; i < 3; i++) {
        const after = await fsMtime(path);
        if (after === version) break;
        version = after;
        content = await readTextFile(path);
      }
      // (A file still changing after that: the time from before the last read – never newer than the content.)
      // Recorded BEFORE binding: nothing may wait between binding the store to the file and loading
      // its content (main.ts) – a save in between would write the open project into this file. An
      // overtaken opening (F8) records only what really is in the file (harmless for other windows).
      // A file that isn't a project (damaged, #27) never replaces the device's last good version.
      // The base known before (#127): read before it is replaced.
      const prev = tryParse(content) ? await getDoc(`base:local:${dir}/${file}`).catch(() => undefined) : undefined;
      if (tryParse(content)) await putDoc({ key: `base:local:${dir}/${file}`, content, version });
      await this.takePlace({ dir, file }, tryParse(content));
      return { content, version, older: olderSince(prev?.content, content) };
    };
    // Read under the file's short lock (#52: never in the middle of another window's write or rename);
    // another window not finishing it -> read without the lock, as before (the base never newer than the content).
    const readIo = () => this.localIo(dir, file, read).catch((e) => (e instanceof IoBusy ? read() : Promise.reject(e)));
    const L = this.locks;
    const key = localLockKey(dir, file);
    this.openingKeys.set(key, (this.openingKeys.get(key) ?? 0) + 1);
    try {
      let got = await readIo();
      const { older } = got;
      // A shared project (#581, D-203): edited by one window, as on Drive – edited elsewhere = opened read-only.
      let sharedKey: string | null = null;
      let own = false;
      if (L && tryParse(got.content)?.share) {
        own = L.holds(key);
        if (!own && (own = await L.acquire(key, 250))) got = await readIo(); // what its last window saved before the lock came
        sharedKey = own && !tryParse(got.content)?.share ? null : key;
      } else if (L && !L.holds(key) && (await L.editedElsewhere()).has(key)) sharedKey = key; // shared there a moment ago, not saved yet
      const { content, version } = got;
      tellOlder(`local:${dir}/${file}`, older);
      // Bound only after the lock (no wait between binding and loading the content, see above).
      if (still && !still()) throw new StaleOpen();
      // The caller decides on the content before anything is bound (#66: a backup opened unsaved instead).
      if (accept && !accept(content)) throw new Declined();
      this.saidShared.delete(key); // decided by the lock and the file read now
      this.set({ kind: 'local', dir, file }, projectNameFromFile(file), sharedKey);
      // Read again: a newer app's version found before is decided by what is shown now (#128).
      this.newerAt.delete(`local:${dir}/${file}`);
      if (tryParse(content)) this.bases.set(`local:${dir}/${file}`, { content, version });
      this.fileOpened(content);
      if (sharedKey) {
        this.loadedOwn = own && L!.holds(sharedKey);
        this.takenOver = false;
        if (own) this.lockFree = false;
        this.lockChanged();
      }
      return content;
    } finally {
      const n = (this.openingKeys.get(key) ?? 1) - 1;
      if (n > 0) this.openingKeys.set(key, n);
      else {
        this.openingKeys.delete(key);
        // Not bound to it (failed, declined, overtaken) or not shared any more: the lock is given up.
        if (L) this.notOpened(key);
      }
    }
  }

  /**
   * An opening of `key` ended and no other one of it runs: its lock is given up unless the project is edited here. Also
   * when it is the project shown (only to be read, and opening it again failed – #819): nobody could edit it otherwise.
   */
  private notOpened(key: string) {
    const L = this.locks!;
    if (this.editKey !== key) return L.release(key);
    if (this.loadedOwn || this.takenOver || !L.holds(key) || L.isAcquiring(key)) return; // (taken over: `releaseLock`)
    L.release(key);
    this.watchLock();
    this.lockChanged();
  }

  // ------------------------------------------------------------------ Google Drive

  /** A new Drive project with the open project; bound only while `still()` holds (F8). */
  createDrive(name: string, still?: () => boolean): Promise<void> {
    return this.place(() => this.newDrive(name, still));
  }
  private async newDrive(name: string, still?: () => boolean): Promise<void> {
    const p = { ...this.host.project() };
    const shown = JSON.stringify(p);
    const taken = this.shownBare();
    const tried = this.triedCreate;
    // Tried again with nothing changed since: the same stamp, so the same content – an interrupted upload goes on (#654).
    const again = tried && tried.uid === currentAccount() && tried.name === name && tried.shown === shown;
    // The shown project stamped only once bound to the new file (#128: a newer app's stays read-only when this fails).
    p.rev = again ? tried.rev : nextRev(p);
    const content = JSON.stringify(p);
    // Under the signed-in account (D-080) – without one nothing is created.
    const uid = currentAccount();
    if (!uid) throw new Error('Pro projekt na Google Disku se přihlaste účtem Google.');
    this.triedCreate = { uid, name, shown, rev: p.rev };
    // An earlier attempt under this name that did not finish (timed out, offline): its IDs again, so
    // what it made on Drive is taken over instead of a second "<name> (2)" (D-082).
    // Drive itself overwrites the earlier file only while it holds what those attempts sent.
    const clean = sanitizeName(name);
    const pendingKey = drivePendingKey(uid);
    const create = async () => {
      const pending = parsePending(await getDoc(pendingKey));
      // The same project (it shares blocks with what was sent – block IDs are random), the same name, within a day.
      let reuse = pending && pending.name === clean && Date.now() - pending.at < PENDING_CREATE_MS && p.blocks.some((b) => !FILLED_ID.test(b.id) && pending.blocks.includes(b.id)) ? pending : null;
      // A file this device knows (opened, saved, queued) is never taken over.
      if (reuse && ((await getDoc(driveBaseKey(uid, reuse.ids.file))) || (await getDoc(driveCacheKey(uid, reuse.ids.file))))) reuse = null;
      if (currentAccount() !== uid) throw new StaleOpen();
      try {
        const made = await (this.driveIO.create ?? createDriveProject)(clean, content, undefined, {
          ids: reuse?.ids,
          known: reuse?.sums ?? [],
          onPending: async (got: DriveIds, sum: string) => {
            if (currentAccount() !== uid) return;
            const sums = reuse && got.file === reuse.ids.file ? reuse.sums : [];
            await putDoc({
              key: pendingKey,
              content: JSON.stringify({ name: clean, ids: got, at: Date.now(), sums: [...sums, sum].filter(Boolean).slice(-8), blocks: p.blocks.slice(0, PENDING_BLOCKS).map((b) => b.id) }),
            });
          },
        });
        // Known on this device before the lock is let go: a leftover record is never used for it.
        await putDocs({ key: driveBaseKey(uid, made.file.id), content, version: made.file.version ?? '' }, { key: driveCacheKey(uid, made.file.id), content });
        await deleteDocs(pendingKey).catch(() => undefined);
        this.triedCreate = null;
        return made;
      } catch (e) {
        // A lasting refusal (bad or gone IDs, no permission): forgotten; a passing failure keeps them (Drive may have made something).
        if (e instanceof DriveError && lastingRefusal(e)) await deleteDocs(pendingKey).catch(() => undefined);
        throw e;
      }
    };
    // One creation at a time per account across windows: never two windows on one earlier attempt's IDs.
    const r = this.locks
      ? await this.locks.withIo(`create:drive:${uid}`, create, this.driveIoWaitMs).catch((e: unknown) => {
          throw e instanceof IoBusy ? new Error('Jiné okno právě vytváří projekt na Google Disku – zkuste to znovu.') : e;
        })
      : await create();
    // A new file: nobody else edits it (D-071).
    if (this.locks) await this.locks.acquire(`drive:${r.file.id}`, 300);
    if (still && !still()) {
      if (this.editKey !== `drive:${r.file.id}`) this.locks?.release(`drive:${r.file.id}`);
      throw new StaleOpen();
    }
    // Another account signed in meanwhile: the new file is the creating account's (D-080).
    if (currentAccount() !== uid) {
      this.locks?.release(`drive:${r.file.id}`);
      throw new StaleOpen();
    }
    this.set({ kind: 'drive', fileId: r.file.id, folderId: r.folderId }, r.name);
    this.fileAt = { loc: `drive:${r.file.id}`, content };
    this.host.setRev(p.rev);
    nameDrive(r.file.id, r.name);
    this.shownPlace = { loc: this.loc, version: r.file.version, rev: r.file.headRevisionId };
    this.know(r.file.id, uid, content, { fresh: true });
    this.loadedFor(r.file.id, true);
    if (this.shownBare() !== taken) this.changed();
  }

  /**
   * Opens a Drive project. Online: from Drive (unsent local changes are kept and merged on
   * delivery). Offline: from the copy in the local database. `start`: while another window is sending the
   * project, its unsent version is shown from the device (`unsentHere`, D-242).
   */
  async openDrive(
    fileId: string,
    nameHint = '',
    still?: () => boolean,
    load?: (content: string) => void,
    accept?: (content: string) => boolean,
    ready?: (content: string) => Promise<boolean>,
    start?: StartOpen,
  ): Promise<string> {
    // `ready`: asked once the content is read, before anything is bound (#229: the open project and its
    // live session are left only then); false = declined, as `accept`.
    const bind = async (r: DriveRead) => {
      let ok = true;
      try {
        // Overtaken, or another account signed in while it was read: never asked (nothing left for it).
        if (ready && ((still && !still()) || currentAccount() !== r.uid)) throw new StaleOpen();
        if (ready) {
          // Being opened while the user is asked about leaving the open project (#229): delivery waits –
          // also without Web Locks (G4), where it may otherwise run while the project is read.
          this.openingKeys.set(key, (this.openingKeys.get(key) ?? 0) + 1);
          try {
            ok = await ready(r.content);
          } finally {
            const n = (this.openingKeys.get(key) ?? 1) - 1;
            if (n > 0) this.openingKeys.set(key, n);
            else this.openingKeys.delete(key);
          }
        }
      } finally {
        // After the user decided (G4 #229) – whatever it was: the base may be replaced already (#127, D-098).
        tellOlder(`drive:${fileId}`, r.older ?? null);
      }
      if (!ok) throw new Declined();
      const content = this.bindDrive(r, still, load, accept);
      if (r.tooLarge) void notify(TOO_LARGE_COPY_MSG);
      return content;
    };
    const key = `drive:${fileId}`;
    const L = this.locks;
    if (!L) return bind(await this.readDrive(fileId, nameHint, true));
    // D-071: edited by another window -> opened read-only (nothing written on the device).
    this.openingKeys.set(key, (this.openingKeys.get(key) ?? 0) + 1);
    try {
      const had = L.holds(key);
      if (!had && !(await L.acquire(key, 250))) return await bind(await this.readDrive(fileId, nameHint, false));
      // Never while a leftover snapshot of the project is being delivered (both decide on the device's state).
      // Waited for at most DRIVE_IO_WAIT_MS (a delivery's requests all have deadlines, D-082).
      const busy = () => new Error('Projekt se právě odesílá na Google Disk – zkuste to znovu.');
      const read = (ms: number) =>
        L.withIo(key, () => (start?.reading?.(), this.readDrive(fileId, nameHint, true)), ms, start?.left);
      for (const until = Date.now() + this.driveIoWaitMs; start; ) {
        const got = await read(this.startIoWaitMs).catch((e) => {
          if (e instanceof IoBusy) return null;
          throw e;
        });
        if (got) return await bind(got);
        if (start.left.aborted) throw new StaleOpen();
        const own = await this.unsentHere(fileId, nameHint, start.folderId ?? null);
        if (own) {
          const content = await bind(own);
          void this.catchUp(fileId, own.uid).catch(() => undefined); // (failed: the next save finds it, D-096)
          return content;
        }
        // Not yet: looked for again (its upload may begin meanwhile).
        if (Date.now() >= until) throw busy();
        start.sending();
      }
      const got = await read(this.driveIoWaitMs).catch((e) => {
        throw e instanceof IoBusy ? busy() : e;
      });
      // Bound only after the io lock (#36): between its release and here the previous project is
      // still shown – the store must not be bound to this one yet (a backup or a delivery would
      // take the previous content for this project's). Delivery waits meanwhile (openingKeys).
      return await bind(got);
    } finally {
      const n = (this.openingKeys.get(key) ?? 1) - 1;
      if (n > 0) this.openingKeys.set(key, n);
      else {
        this.openingKeys.delete(key);
        // Not bound to it and no other opening of it running here: the lock is given up (also one an overtaken opening got, #819).
        this.notOpened(key);
      }
    }
  }

  /**
   * The unsent version of a project another window is sending right now (D-242), read without the short lock and
   * without writing anything: shown and edited here like one opened offline. Safe, as this window holds the edit
   * lock and knows exactly this version: the running delivery never replaces a newer save made here, and what it
   * merges is not saved over (#117) – `catchUp` shows it. Null = the device doesn't tell for sure (nothing queued,
   * a save not queued yet, not the version noted as being uploaded, an earlier version's data, a newer app's version,
   * unreadable): waited for.
   */
  private async unsentHere(fileId: string, nameHint: string, folderId: string | null): Promise<DriveRead | null> {
    const uid = currentAccount();
    if (!uid) return null;
    const a = await driveAcc(fileId, uid, false).catch(() => null);
    if (!a || a.legacy) return null;
    const { content, unsent, known, head } = await newestOnDevice(fileId, a, false);
    if (!known || !unsent || !content || head !== content || !tryParse(content) || tooNewJson(content)) return null;
    // Only once its upload has begun: what the delivery merges before that is then in it already (not merged and told here again).
    if ((await getDoc(driveSentKey(uid, fileId)).catch(() => undefined))?.content !== content) return null;
    return { fileId, content, folderId, name: nameHint || projectNameFromFile(this.name), savedAt: null, write: true, uid, head };
  }

  /**
   * Shown from the device while another window was sending it (`unsentHere`): once that ends, what the delivery merged
   * is shown here too. What it left unsent is sent by this window.
   */
  private async catchUp(fileId: string, uid: string): Promise<void> {
    const open = () => this.loc.kind === 'drive' && this.loc.fileId === fileId && this.driveAccount === uid && currentAccount() === uid;
    const here = () => open() && this.lockState === 'own';
    for (let done = false; !done && open(); ) {
      // Being handed over to another window: it may still stay here.
      if (this.lockState === 'handing') {
        await new Promise((r) => setTimeout(r, 200));
        continue;
      }
      if (!here()) break;
      done = await this.locks!.withIo(`drive:${fileId}`, async () => {
        const { now } = await this.deviceHead(fileId, uid);
        if (this.saving || this.lockState === 'handing') return false; // the head may be that save, not noted yet
        if (here() && typeof now === 'string' && !this.knows(fileId, uid, now)) this.takeMissed(fileId, uid, now);
        return true;
      });
      if (!done) await this.saving?.catch(() => false);
    }
    // `takeMissed` asks the save it runs in to go again; here there is none.
    if (this.again && !this.saving) {
      this.again = false;
      if (this.pending) await this.saveCurrent(here);
    }
    this.queue.flushSoon();
  }

  /** The project was loaded: under its lock (it may be written from now on) or read-only. */
  private loadedFor(fileId: string, write: boolean) {
    const k = `drive:${fileId}`;
    this.loadedOwn = write && !!this.locks?.holds(k);
    this.takenOver = false;
    if (this.loadedOwn) this.lockFree = false;
    this.host.lockChanged?.();
    this.host.changed();
  }

  /**
   * The project read: bound and loaded in one synchronous step (nothing may run between binding the
   * store to it and showing its content – #36). `load` throws = not loaded (the caller undoes the binding).
   * `accept` false = declined before anything is bound or known (#66; the lock is given up by openDrive).
   */
  private bindDrive(r: DriveRead, still?: () => boolean, load?: (content: string) => void, accept?: (content: string) => boolean): string {
    if (still && !still()) throw new StaleOpen();
    // Another account signed in while it was read: its rows are not this one's (D-080).
    if (currentAccount() !== r.uid) throw new StaleOpen();
    if (accept && !accept(r.content)) throw new Declined();
    this.set({ kind: 'drive', fileId: r.fileId, folderId: r.folderId }, r.name);
    // A newer app's version on Drive under this device's own work (#128): read-only; read again = decided again.
    if (r.newer) {
      this.newerAt.add(`drive:${r.fileId}`);
      this.host.newerSeen?.(`drive:${r.fileId}`, r.newer);
    } else this.newerAt.delete(`drive:${r.fileId}`);
    // Read from Drive (online): its name there. Opened offline the name is only a hint (a backup may have none).
    if (r.savedAt !== null) nameDrive(r.fileId, r.name);
    if (r.savedAt !== null) this.savedAt = r.savedAt;
    // Shown now: what is on the device then is this window's to replace (D-096, #117).
    this.know(r.fileId, r.uid, r.content, { fresh: true, also: [r.head] });
    this.fileOpened(r.content);
    this.shownPlace = r.place ? { ...r.place, loc: this.loc } : null;
    load?.(r.content);
    // Editable only once its content is shown: not loaded = never edited (or saved) as this project –
    // the lock is given up by the failed opening (D-040, D-071).
    this.loadedFor(r.fileId, r.write);
    // What waited while the project was being opened here is delivered now (a merge reaches what is shown).
    if (r.write) this.queue.flushSoon('drive');
    return r.content;
  }

  /** Reading a Drive project to open it; `write` false = read-only (D-071): the device copy, base and outbox untouched. */
  private async readDrive(fileId: string, nameHint: string, write: boolean): Promise<DriveRead> {
    // The device copy and the base are the signed-in account's (D-080): none = not opened.
    const uid = currentAccount();
    if (!uid) throw new Error('Projekt z Google Disku otevřete po přihlášení účtem Google (vpravo nahoře).');
    // A read-only window (D-071) takes nothing over; unreadable storage = not opened (unsent work could be hidden).
    const a = await driveAcc(fileId, uid, write).catch(() => {
      throw new DeviceUnreadable();
    });
    const before = await newestOnDevice(fileId, a, write);
    try {
      const got = await this.openPlaced(fileId);
      const r = got.r;
      // The base known before (#127): read before it may be replaced below.
      const prevBase = await getDoc(driveBaseKey(uid, fileId)).catch(() => undefined);
      // Told by openDrive once the user decided about leaving the open project (G4 #229) – the base may be
      // replaced below, so it is told then even when the opening is cancelled (D-098: once per saved version).
      const older = olderSince(prevBase?.content, r.content);
      // Not a project (damaged, emptied – #78): never the device copy or the base; remembered, so a
      // delivery doesn't download it again.
      const damaged = !tryParse(r.content);
      // Only forgotten here, never remembered: the version comes with the metadata, read before the
      // content (#192) – the content may be newer than it (changed meanwhile). A delivery reads it in order.
      if (!damaged) noteRemote(uid, fileId, r.file.version ?? '', true);
      // Written by a newer app (#128): shown read-only – nothing on the device replaced by it (own unsent work
      // waits, merged by the newer app once this one is updated).
      const newer = !damaged && tooNewJson(r.content);
      // Delivery may have run while opening: decide on what is on the device now.
      let now = before.unsent ? await newestOnDevice(fileId, a, write) : before;
      if (!now.known && before.known) now = before; // re-reading failed: what was read before still holds
      // What is on the device can't be read: opening it bound to Drive would let the first save
      // replace unsent changes this device may have – not opened (try again).
      if (!now.known) throw new DeviceUnreadable();
      let content: string;
      let head = now.head;
      /** This device's own work shown over a newer app's version on Drive. */
      let ownOverNewer = false;
      if (now.unsent) {
        ownOverNewer = newer;
        // Unsent changes stay on top; the base stays what they were made from, so delivering
        // them merges what changed on Drive meanwhile instead of overwriting it (Z4).
        content = now.content!;
        if (write) {
          // The same content already there keeps its mark: a save that didn't fit into the outbox yet (D-096).
          if ((await getDoc(driveCacheKey(uid, fileId)))?.content !== content) await putDoc({ key: driveCacheKey(uid, fileId), content });
          this.queue.flushSoon('drive');
        }
      } else if (before.unsent && now.content) {
        content = now.content; // delivered while opening: the device copy is what was uploaded
      } else if (damaged) {
        throw new DriveDamaged(isJson(r.content) ? 'other' : 'open');
      } else if (now.content && (await lostWithoutBase(fileId, now.content, r.content, a))) {
        // A device copy with no base and nothing queued that differs from Drive (storage failed
        // before): kept and sent; delivery keeps Drive's version as a conflict copy first
        // (decision 2026-11-29).
        content = now.content;
        ownOverNewer = newer;
        if (write) {
          try {
            await db.sync_queue.add(driveItem(fileId, content, uid));
            head = content;
          } catch {
            /* storage full: still shown, the copy stays */
          }
          this.queue.flushSoon('drive');
        }
      } else if (now.content && got.line && (await this.ownOverwritten(fileId, a, got.line, r.content))) {
        // This device's last save was overwritten by another device's made at the same time (D-230): never
        // replaced by what Drive has – shown and queued, the delivery merges the two.
        content = now.content;
        ownOverNewer = newer;
        if (write) {
          await this.queueAgain(fileId, content, a);
          head = content;
          this.queue.flushSoon('drive');
        }
      } else {
        content = r.content;
        // Base and device copy together (D-096): never a base newer than the copy (an offline opening
        // would show the older copy and its next save could go over what Drive has). Not stored: as before.
        if (write && !newer) {
          const old = await versionOf(await readDriveRow('base', fileId, a).catch(() => undefined));
          const row = { content: r.content, version: got.pos?.version ?? r.file.version ?? '', info: got.line ? lineInfo(got.line, got.pos?.rev) : undefined };
          if (await putBase(fileId, a, row, got.line && old && old.h !== got.line.h ? [old] : [], { key: driveCacheKey(uid, fileId), content })) head = content;
          // Another device's save was overwritten and nobody has brought it back yet (D-230): queued, the delivery does.
          if (got.line && got.pos?.marks && (await openOverwritten(uid, fileId, got.pos.marks, got.line.seen, [got.line.h, ...got.line.anc])).length) {
            await this.queueAgain(fileId, content, a);
            this.queue.flushSoon('drive');
          }
        }
      }
      return { fileId, content, folderId: r.folderId, name: projectNameFromFile(r.file.name), savedAt: Date.parse(r.file.modifiedTime) || Date.now(), write, uid, head, older, ...(content === r.content ? { place: { version: r.file.version, rev: r.file.headRevisionId, h: await contentId(content) } } : {}), ...(ownOverNewer ? { newer: writeLevelOf(stampOf(r.content)) } : {}) };
    } catch (e) {
      // Damaged on Drive (#78): not opened from the device copy as if offline.
      if (e instanceof DeviceUnreadable || e instanceof DriveDamaged) throw e;
      // Gone from Drive (deleted, in the trash): not opened bound to it – unless this device has work not sent yet (shown, kept in the outbox).
      if (e instanceof DriveGone && !before.unsent) throw e;
      // Offline: the newest content on this device now (E2; a delivery may have merged meanwhile).
      if (!before.known) throw new DeviceUnreadable();
      const now = before.unsent ? await newestOnDevice(fileId, a, write) : before;
      const content = now.content ?? before.content;
      if (!content) throw e;
      // Too large on Drive (#192, D-131): this device's copy opens – said at once (once it is opened), not only after an edit.
      return { fileId, content, folderId: null, name: nameHint || projectNameFromFile(this.name), savedAt: null, write, uid, head: now.content ? now.head : before.head, tooLarge: e instanceof DriveTooLarge };
    }
  }

  /** A Drive project's content with what it is made from (D-230); written while it was read = read again. */
  private async openPlaced(fileId: string) {
    const io = this.driveIO;
    for (let i = 0; ; i++) {
      const r = await (io.open ?? readDriveProject)(fileId);
      if (!io.state) return { r, pos: null, line: null };
      const first: DrivePos = { version: r.file.version ?? '', ...(r.file.headRevisionId ? { rev: r.file.headRevisionId } : {}), marks: parseMarks(r.file.appProperties) };
      const { line, moving } = await placed(io, fileId, first, r.content);
      if (!moving) return { r, pos: first, line };
      if (i >= 4) throw new Error('Projekt na Google Disku se právě mění – zkuste to za chvíli znovu.');
    }
  }

  /** This device's last save isn't in the version Drive has: another device's went over it (D-230). */
  private async ownOverwritten(fileId: string, a: DriveAcc, line: Lineage, remote: string): Promise<boolean> {
    const base = await versionOf(await readDriveRow('base', fileId, a).catch(() => undefined));
    return !!base && base.content !== remote && !!tryParse(base.content) && !contains(line, base, ownWriter(a.uid));
  }

  // ------------------------------------------------------------------ save as / rename

  /**
   * Asks for a parent folder (Uložit jako, a new network project). null = cancelled / no dialog here.
   * The dialog starts in Documents/AIDraft; a network share is reached by navigating there. Asked inside `place`.
   */
  async pickFolder(title: string): Promise<string | null> {
    if (!isTauri()) return null;
    const base = await this.localBase();
    const { exists, mkdir } = await import('@tauri-apps/plugin-fs');
    if (!(await exists(base))) await mkdir(base, { recursive: true });
    // Granted only after the check for a disk's root or the home folder (#123).
    return pickFolderChecked(tauriFolderIO, { defaultPath: base, title });
  }

  /** The name Save as gives: a newer app's project is copied under another name, never mistaken for it (#128). */
  get saveAsName(): string {
    return this.newer === 'opened' ? `${cutName(this.name, 100).trim()} (kopie)` : this.name;
  }

  /**
   * Uložit jako → lokální disk: asks for a parent folder, creates the project folder there. `before`: runs
   * once the folder is chosen, before the content is taken (e.g. leaving a colleague's live session, G4 #229);
   * cancelled = never run.
   */
  async saveAsLocal(still?: () => boolean, before?: () => Promise<void>): Promise<boolean> {
    if (!isTauri()) {
      await before?.();
      const { downloadText } = await import('./fileio');
      const p = { ...this.host.project() };
      const name = this.saveAsName;
      // A newer app's version saved as a copy (#128): this app's own (what it couldn't read is not in it) –
      // stamped as every new file, so it never passes for the newer app's. The window takes it over only when
      // it is bound nowhere (else it stays read-only at the newer app's file / Drive project).
      if (this.newer === 'opened') {
        p.rev = nextRev(p);
        if (this.loc.kind === 'memory') {
          this.host.setRev(p.rev);
          this.lockChanged();
        }
      } else p.rev = copyRev(p); // a sequence: older apps open the file read-only (D-142)
      downloadText(name + PROJECT_EXT, JSON.stringify(p, null, 2));
      return true;
    }
    return this.place(async () => {
      const parent = await this.pickFolder('Kam uložit složku projektu');
      if (!parent) return false;
      await before?.();
      await this.createLocal(this.saveAsName, parent, still);
      return true;
    });
  }

  /** Uložit jako → Google Disk (`before` as for saveAsLocal). */
  async saveAsDrive(still?: () => boolean, before?: () => Promise<void>): Promise<boolean> {
    await this.place(async () => {
      await before?.();
      await this.createDrive(this.saveAsName, still);
    });
    return true;
  }

  /** Renames the project: its folder (if it is a project folder) and its file. */
  rename(newName: string): Promise<void> {
    return this.place(() => this.renameTo(newName));
  }
  private async renameTo(newName: string): Promise<void> {
    if (this.readOnly) throw new Error(this.readOnlyWhy);
    const name = sanitizeName(newName);
    if (name === this.name) return;
    const at = this.loc;
    // (Nothing waited for with a project named as its folder: the rename takes its turn for the file at once.)
    const cut = at.kind === 'local' && !namedAsFolder(at) ? await this.unfinishedRename() : null;
    if (this.readOnly) throw new Error(this.readOnlyWhy); // (editing went to another window meanwhile)
    // (Also what is kept by the place it had: nothing brought it when that couldn't be read yet.)
    if (cut?.own) await this.host.placeMoved?.(locKeyOf(cut.from)!, locKeyOf(at)!);
    // What a rename cut off left is finished first (#822): the folder and the file go on together again.
    if (cut?.free && cut.name !== name) await this.renameStep(at, cut.name).catch(() => undefined);
    const now = this.moves.get(locKeyOf(at) ?? '')?.loc ?? at;
    if (cut && this.loc !== at && this.loc !== now) throw new Error('Projekt se mezitím přejmenoval nebo zavřel – zkuste to znovu.');
    await this.renameStep(this.loc === at ? at : now, name);
  }

  /** The open project may be one the app ended in the middle of renaming (`leftBehind`, `unfinishedRename`). */
  get maybeCutOff(): boolean {
    return this.loc.kind === 'local' && isTauri();
  }

  /**
   * Another file comes to the place (`placeTaken`). What is kept by it since a rename the app ended in the middle of
   * goes to the project that was renamed first – the new one doesn't get it (#822).
   */
  private async takePlace(loc: { dir: string; file: string }, there?: Project | null) {
    try {
      const m = (await readMoves(loc)).pop();
      const { basename } = await import('@tauri-apps/api/path');
      const from: Location = { kind: 'local', dir: m?.was ?? loc.dir, file: m?.was ? (await basename(m.was)) + PROJECT_EXT : loc.file };
      if (m?.going && !m.until && moveKey(m) === moveKey(loc)) {
        // A name changed only in letter case: the very same file (opened by the old path, e.g. from a backup: the note waits).
        if (there && surely(there, m)) {
          if (from.dir === loc.dir) return;
          await this.bringPrints(from, { kind: 'local', ...loc }, there.share?.pid);
          await this.host.placeMoved?.(locKeyOf(from)!, `local:${loc.dir}/${loc.file}`);
        }
      } else if (m?.going && !m.until && !(there && surely(there, m))) {
        const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
        const { join } = await import('@tauri-apps/api/path');
        let to: string | null = null;
        for (const file of [m.file, loc.file]) {
          const path = await join(m.dir, file);
          const p = !to && (await exists(path).catch(() => false)) ? tryParse(await readTextFile(path).catch(() => '')) : null;
          if (!p || !surely(p, m)) continue;
          const now: Location = { kind: 'local', dir: m.dir, file };
          to = locKeyOf(now);
          await this.bringPrints(from, now, p.share?.pid);
        }
        // (Maybe the project itself, never renamed: what is kept by it stays.)
        if (to || !there || !sameLine(there, m.rev)) await this.host.placeMoved?.(locKeyOf(from)!, to);
        if (to) there = null;
      }
    } catch {
      /* it stays by the place, as before */
    }
    await placeTaken(loc, there);
  }

  /**
   * The open project has its new name whole, but the app ended before what is kept by its old place went along (#822):
   * it goes now. Only by the note about this very project.
   */
  async leftBehind(): Promise<void> {
    const loc = this.loc;
    if (loc.kind !== 'local' || !isTauri()) return;
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    const { join, basename } = await import('@tauri-apps/api/path');
    for (const [key, list] of await this.goingMoves()) {
      const m = list.find((x) => x.going && x.was && moveKey(x) === moveKey(loc));
      if (!m) continue;
      const from: Location & { kind: 'local' } = { kind: 'local', dir: m.was!, file: (await basename(m.was!)) + PROJECT_EXT };
      const here = tryParse(await readTextFile(await join(loc.dir, loc.file)));
      if (moveKey(from) !== key || !here || !surely(here, m)) continue;
      await this.dropOldName(loc.dir, from.file, loc.file);
      if (!m.until) {
        const old = await join(from.dir, from.file);
        const there = (await exists(old)) ? tryParse(await readTextFile(old)) : undefined;
        if (there === null || (there && surely(there, m))) continue; // the project itself there: this one is a copy of it
        if (this.loc !== loc) return;
        // (Another file there the app hasn't met yet: what is kept by the place is still this project's.)
        await this.bringPrints(from, loc, here.share?.pid);
        await this.host.placeMoved?.(locKeyOf(from)!, locKeyOf(loc));
      }
      await moveDone(from, loc);
    }
  }

  /**
   * The app ended between giving the file its new name and taking the old one away (#841): the old one goes, only when
   * the system says both are one and the same file (the app's command; never on its content or time). True = it went.
   */
  private async dropOldName(dir: string, old: string, file: string): Promise<boolean> {
    if (this.native === false || localLockKey(dir, old) === localLockKey(dir, file)) return false;
    try {
      const { exists } = await import('@tauri-apps/plugin-fs');
      const { join } = await import('@tauri-apps/api/path');
      if (!(await exists(await join(dir, old))) || !(await exists(await join(dir, file)))) return false;
      return await this.localIo(dir, old, async () => {
        if ((await localRename(dir, old, null, file)).kind !== 'renamed') return false;
        this.locks?.moved(localLockKey(dir, old), { dir, file, name: projectNameFromFile(file), from: `${dir}/${old}` });
        return true;
      });
    } catch {
      return false; // it stays
    }
  }

  /** The notes of renames that didn't get to their end, by their keys. */
  private async goingMoves(): Promise<[string, Move[]][]> {
    const all = await Promise.all((await keysWithPrefix('move:')).map(async (k): Promise<[string, Move[]]> => [k, await movesAt(k)]));
    return all.filter(([, list]) => list.some((m) => m.going));
  }
  /** Is there any (else there is nothing to finish and nothing to wait for)? */
  async renameNoted(): Promise<boolean> {
    return isTauri() && (await this.goingMoves()).length > 0;
  }

  /** Where this window knows the file went by a rename: a card or a list read before names the old place (#822). */
  async nowAt(path: string): Promise<string> {
    const { exists } = await import('@tauri-apps/plugin-fs');
    const { join, dirname, basename } = await import('@tauri-apps/api/path');
    for (let i = 0; i < 20; i++) {
      const key = localLockKey(await dirname(path), await basename(path));
      const to = [...this.moves].reverse().find(([k, m]) => m.loc.kind === 'local' && k.startsWith('local:') && lockKeyOf(k) === key)?.[1].loc;
      // (Something is there: that one is meant.)
      if (to?.kind !== 'local' || (await exists(path).catch(() => true))) break;
      path = await join(to.dir, to.file);
    }
    return path;
  }

  /**
   * The open project's folder was renamed by the app and its file not yet, because the app ended in between (#822): the
   * name it was getting. Null = nothing to finish, no note about this very file. Never the folder's: one the user named
   * otherwise stays. `free` = the name isn't taken; `from` = the place it had; `own` = what is
   * kept by it is this project's (its sync prints are brought here); it isn't once another one came there (`takePlace`). Throws FileForbidden when the old place can't be read yet.
   */
  async unfinishedRename(): Promise<{ name: string; free: boolean; from: Location & { kind: 'local' }; own: boolean } | null> {
    const loc = this.loc;
    if (loc.kind !== 'local' || !isTauri() || namedAsFolder(loc) || !loc.file.toLowerCase().endsWith(PROJECT_EXT)) return null;
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    const { join, dirname } = await import('@tauri-apps/api/path');
    try {
      const was = loc.file.slice(0, -PROJECT_EXT.length);
      const from: Location & { kind: 'local' } = { kind: 'local', dir: await join(await dirname(loc.dir), was), file: loc.file };
      const m = (await readMoves(from)).reverse().find((x) => x.going && localLockKey(x.dir, '') === localLockKey(loc.dir, ''));
      if (!m) return null;
      if (m.was) from.dir = m.was;
      const here = tryParse(await readTextFile(await join(loc.dir, loc.file)));
      if (!here || !surely(here, m)) return null;
      // Opened under its new name already: the rename did end, the file was named back by the user.
      const opened = tryParse((await getDoc(`base:local:${loc.dir}/${m.file}`))?.content ?? '');
      if (opened && surely(opened, m)) return null;
      const own = !m.until;
      const old = await join(from.dir, from.file);
      if (await exists(old)) {
        // The project itself there: this one is a copy of it.
        const there = tryParse(await readTextFile(old));
        if (!there || surely(there, m)) return null;
      }
      const free = !(await exists(await join(loc.dir, m.file)));
      if (own) await this.bringPrints(from, loc, here.share?.pid);
      return this.loc === loc ? { name: m.name, free, from, own } : null;
    } catch (e) {
      if (isForbidden(e)) throw new FileForbidden(await dirname(loc.dir));
      return null; // (not readable now: it stays as it is)
    }
  }

  private async renameStep(loc: Location, name: string): Promise<void> {
    if (loc.kind === 'local') {
      // Saves of this window wait (they then write to the new path); one already running finishes
      // first – never awaited under the lock (not reentrant, #52).
      let done!: () => void;
      this.renaming = new Promise<void>((r) => (done = r));
      try {
        while (this.saving) await this.saving.catch(() => false);
        const disk: { noted: Move[] | null; moved: boolean } = { noted: null, moved: false };
        await this.localIo(loc.dir, loc.file, () => this.renameLocal(loc, name, disk)).catch(async (e) => {
          if (disk.noted && !disk.moved) await writeMoves(loc, disk.noted); // nothing moved
          throw e instanceof IoBusy ? new Error('Projekt právě ukládá jiné okno – zkuste to znovu.') : e;
        });
      } finally {
        this.renaming = null;
        done();
      }
    } else if (loc.kind === 'drive') {
      await renameDriveProject(loc.fileId, name);
      nameDrive(loc.fileId, name);
    }
    // Another project opened meanwhile: renamed on the disk only – this window stays with that project.
    if (this.loc !== (this.moves.get(locKeyOf(loc) ?? '')?.loc ?? loc)) return;
    this.name = name;
    this.host.changed();
  }

  /** The local part of a rename, under the old file's short lock (#52). */
  private async renameLocal(loc: Location & { kind: 'local' }, name: string, disk: { noted: Move[] | null; moved: boolean }) {
    const { rename, exists } = await import('@tauri-apps/plugin-fs');
    const { join, dirname, basename } = await import('@tauri-apps/api/path');
    // Another window may have renamed it meanwhile (this one followed it, or the file is gone).
    if (this.loc !== loc) throw new Error('Projekt se mezitím přejmenoval nebo zavřel – zkuste to znovu.');
    const isProjectFolder = (await basename(loc.dir)) === this.name && loc.file === this.name + PROJECT_EXT;
    /** The folder a rename needs access to (#115): the one around the project's folder, or the file's own. */
    const needs = isProjectFolder ? await dirname(loc.dir) : loc.dir;
    const there = await exists(await join(loc.dir, loc.file)).catch((e: unknown) => {
      if (isForbidden(e)) throw new FileForbidden(needs);
      throw e;
    });
    if (!there) throw new Error('Soubor projektu mezitím přejmenovalo nebo přesunulo jiné okno či program.');
    // Taken now: another project may be opened while the disk is renamed (its pid and name are not this one's).
    const pid = this.host.project().share?.pid;
    const wasName = this.name;
    /** Where the project is now – bound here only while it is still the open one (never over another project, G4). */
    let at: Location & { kind: 'local' } = loc;
    const follow = (l: Location & { kind: 'local' }) => {
      at = l;
      disk.moved = true;
      if (this.loc === loc) this.loc = l;
    };
    const oldBase = await getDoc(`base:local:${loc.dir}/${loc.file}`);
    let half: unknown = null;
    // A file outside its own project folder: rename only the file, never the folder around it.
    const newDir = isProjectFolder ? await join(await dirname(loc.dir), name) : loc.dir;
    const newFile = isProjectFolder ? name + PROJECT_EXT : name + (/\.aidraft\.json$/i.test(loc.file) ? PROJECT_EXT : '.json');
    const taken = isProjectFolder ? `Složka „${name}“ už existuje.` : `Soubor „${newFile}“ už existuje.`;
    // The app may end in the middle: the next start finds the project where it went (#765).
    // (Which project it is says the file itself – the open one may be further, a save having failed, or behind.)
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const was = tryParse(await readTextFile(await join(loc.dir, loc.file)).catch(() => ''));
    disk.noted = await readMoves(loc);
    await writeMoves(loc, [...disk.noted.filter((m) => m.until), { dir: newDir, file: newFile, name, rev: was?.rev, ...(isProjectFolder ? { going: true, was: loc.dir } : {}) }]);
    let done = false;
    if (this.native !== false) {
      // Under the OS lock of the old path: another app instance's write never re-creates it (#69).
      const r = await localRename(loc.dir, loc.file, isProjectFolder ? newDir : null, newFile);
      if (isForbidden(r)) throw new FileForbidden(needs);
      const why = outcomeError(r);
      if (why) throw new Error(why.charAt(0).toUpperCase() + why.slice(1) + '.');
      if (r.kind === 'exists') throw new Error(taken);
      if (r.kind === 'missing') throw new Error('Soubor projektu mezitím přejmenovalo nebo přesunulo jiné okno či program.');
      if (r.kind === 'busy') throw new Error('Projekt právě ukládá jiné spuštění aplikace – zkuste to znovu.');
      // (The folder as it is written here, not the system's way of the answer – „\\?\C:\…“, a network drive's
      // „\\?\UNC\…“: what is kept by the place is found again when it is opened from the list, #822.)
      if (r.kind === 'renamed') follow({ kind: 'local', dir: newDir, file: r.file });
      else if (r.kind === 'half') {
        half = r.why;
        follow({ kind: 'local', dir: newDir, file: r.file });
      } else if (r.kind !== 'unsupported') throw new Error(`neočekávaná odpověď (${r.kind})`);
      if (r.kind === 'unsupported') this.native = false;
      else done = true;
    }
    if (!done && isProjectFolder) {
      if (await exists(newDir)) throw new Error(taken);
      await rename(loc.dir, newDir);
      try {
        await rename(await join(newDir, loc.file), await join(newDir, newFile));
        follow({ kind: 'local', dir: newDir, file: newFile });
      } catch (e) {
        // The folder renamed, its file not (#72): the folder back – nothing changed. That failing too:
        // the project is where it really is now (the new folder, the old file name) – followed, then said.
        try {
          await rename(newDir, loc.dir);
        } catch {
          half = e;
          follow({ kind: 'local', dir: newDir, file: loc.file });
        }
        if (!half) throw e;
      }
    } else if (!done) {
      const target = await join(loc.dir, newFile);
      if (await exists(target)) throw new Error(taken);
      await rename(await join(loc.dir, loc.file), target);
      follow({ kind: 'local', dir: loc.dir, file: newFile });
    }
    // The sync base follows the file (this window's and the device's).
    const nl = at;
    if (moveKey(nl) !== moveKey(loc)) await this.takePlace(nl, was);
    const mine = this.bases.get(`local:${loc.dir}/${loc.file}`);
    this.bases.delete(`local:${loc.dir}/${loc.file}`);
    if (mine) this.bases.set(`local:${nl.dir}/${nl.file}`, mine);
    if (oldBase) await putDoc({ ...oldBase, key: `base:local:${nl.dir}/${nl.file}` });
    await deleteDocs(`base:local:${loc.dir}/${loc.file}`);
    // … and so do the owner's sync prints (F6b): where the file really is now, also after a half rename.
    await movePrints(locKeyOf(loc)!, locKeyOf(nl)!, pid).catch(() => undefined);
    // … and the versions and the rest (`placeMoved`): only then is the rename at its end (#822).
    try {
      await this.host.placeMoved?.(locKeyOf(loc)!, locKeyOf(nl)!);
      if (!isProjectFolder) await this.cutOffDone(loc, newFile);
      else if (!half) await moveDone(loc, { dir: newDir, file: newFile });
      if (moveKey(nl) === moveKey(loc)) await placeTaken(nl, was); // (only the letter case changed)
    } catch {
      /* brought when the project is opened next */
    }
    this.moves.set(locKeyOf(loc)!, { loc: nl, name });
    await this.moveEditLock(nl);
    // Still under the lock: the other windows with this project follow it before anything is written there.
    this.locks?.moved(localLockKey(loc.dir, loc.file), { dir: nl.dir, file: nl.file, name, from: `${loc.dir}/${loc.file}` });
    if (half) {
      if (this.loc === nl) {
        this.name = name;
        this.host.changed();
      }
      throw new Error(`Složka projektu se přejmenovala, ale soubor v ní ne (${errMsg(half)}). Projekt se dál ukládá do nové složky pod původním názvem souboru.`);
    }
  }

  /** The owner's sync prints that didn't get along with the project (F6b): the app ended before. */
  private async bringPrints(from: Location, now: Location, pid: string | undefined) {
    const [was, key] = [locKeyOf(from)!, locKeyOf(now)!];
    if ((await getDoc(`wrote:${was}`)) && !(await getDoc(`wrote:${key}`))) await movePrints(was, key, pid).catch(() => undefined);
  }

  /** The file has the name its folder has already: the rename that was cut off is finished (#822). */
  private async cutOffDone(loc: Location & { kind: 'local' }, file: string) {
    const { join, dirname } = await import('@tauri-apps/api/path');
    await moveDone({ dir: await join(await dirname(loc.dir), projectNameFromFile(loc.file)), file: loc.file }, { dir: loc.dir, file });
  }

  /**
   * The project's file is not where its backup says (the app ended in the middle of a rename, #765): where it is now.
   * Only the very project that was renamed, never another one of the same name; `at` = when the backup was made (one
   * made after another file came to the old place means that one). The note about a rename stays, more backups may name
   * the old place. `own`: what the device keeps by the old place is this project's. Throws FileForbidden when the folder can't be read yet.
   */
  async movedOff(from: Location & { kind: 'local' }, at = 0): Promise<{ loc: Location & { kind: 'local' }; name: string; own: boolean } | null> {
    const { exists, readTextFile } = await import('@tauri-apps/plugin-fs');
    const { join, dirname } = await import('@tauri-apps/api/path');
    let own = true;
    // Renamed more than once: the places in turn, each with what is known of the project (`revs`).
    const ways: { loc: typeof from; revs: Project['rev'][] }[] = [{ loc: from, revs: [] }];
    const seen = new Set<string>();
    for (let way = ways[0], i = 0; way; way = ways[++i]) {
      const { loc } = way;
      const list = await readMoves(loc);
      // (Later on the way the time of the backup says nothing: whichever of them leads to this project.)
      const next = way === ways[0] ? list.filter((m) => !m.until || at < m.until).slice(0, 1) : list;
      for (const to of next) {
        // Its folder was renamed too, or only the file.
        const needs = localLockKey(to.dir, '') !== localLockKey(loc.dir, '') ? await dirname(loc.dir) : loc.dir;
        const revs = [...way.revs, to.rev];
        const ours = (p: Project) => revs.every((rev) => sameLine(p, rev));
        let unread = false;
        try {
          if (way === ways[0]) {
            own = !to.until;
            const path = await join(loc.dir, loc.file);
            if (own && (await exists(path))) {
              const there = tryParse(await readTextFile(path));
              // (Only the file was being renamed and it has both names: it goes on under the new one, #841.)
              const two = !!there && ours(there) && localLockKey(to.dir, '') === localLockKey(loc.dir, '') && (await this.dropOldName(loc.dir, loc.file, to.file));
              if (!two && (!there || ours(there))) {
                // Never renamed, or back again (only the letter case changing: the note is still needed, `takePlace`).
                if (!to.going || moveKey(to) !== moveKey(loc)) await writeMoves(loc, list.slice(0, -1));
                return null;
              }
              if (!two) own = false; // another project was put there (not by this app)
            }
          }
          // Its folder may have been renamed and the file in it not yet.
          for (const file of [to.file, loc.file]) {
            const path = await join(to.dir, file);
            if (!(await exists(path))) continue;
            const there = tryParse(await readTextFile(path));
            unread ||= !there;
            if (!there || !ours(there)) continue; // another project came there: it went on
            const now: Location = { kind: 'local', dir: to.dir, file };
            if (to.going && file === to.file) await this.dropOldName(to.dir, loc.file, file); // (before it is saved: then they are two files)
            if (own) await this.bringPrints(from, now, there.share?.pid);
            return { loc: now, name: file === to.file ? to.name : projectNameFromFile(file), own };
          }
        } catch (e) {
          if (isForbidden(e)) throw new FileForbidden(needs);
          unread = true;
        }
        // Not readable: maybe it went on. (Nothing known of what it held: further on any project would pass for it.)
        if (unread && !revs.some(Boolean)) continue;
        // (Cut off and renamed from there, its file still under the old name: that way too, #822.)
        for (const file of to.going ? [to.file, loc.file] : [to.file]) {
          const on = { kind: 'local' as const, dir: to.dir, file };
          const key = JSON.stringify([moveKey(on), [...new Set(revs.map((r) => r?.id ?? ''))].sort()]);
          if (seen.has(key) || ways.length > 100) continue;
          seen.add(key);
          ways.push({ loc: on, revs });
        }
      }
    }
    return null;
  }

  /**
   * Another window renamed a local project (#52). Its old file is never re-created here; when it is the
   * project open here (the same path) and its old path really is gone, this window follows it – its location, its merge base (a rename
   * keeps the content) and name; what is unsaved is saved to the new path.
   */
  private async localMoved(key: string, to: MovedTo) {
    this.movedAway.add(key);
    const loc = this.loc;
    if (loc.kind !== 'local' || localLockKey(loc.dir, loc.file) !== key) return;
    // Only the very same path (separators aside) is followed – a file whose name differs only in letter
    // case may be another project (Linux); not followed -> at worst „file missing“ here, never a wrong file.
    // (Windows' long way „\\?\“ is the same path too.)
    const sep = (x: string) => x.replace(/\\/g, '/').replace(/^\/\/\?\/(UNC\/)?/i, (_, unc) => (unc ? '//' : '')).replace(/\/{2,}/g, '/');
    if (sep(`${loc.dir}/${loc.file}`) !== sep(to.from)) return;
    const { exists } = await import('@tauri-apps/plugin-fs');
    const { join } = await import('@tauri-apps/api/path');
    if (await exists(await join(loc.dir, loc.file)).catch(() => true)) return;
    if (this.loc !== loc) return; // another project opened meanwhile
    const from = `local:${loc.dir}/${loc.file}`;
    const next: Location & { kind: 'local' } = { kind: 'local', dir: to.dir, file: to.file };
    const mine = this.bases.get(from);
    this.bases.delete(from);
    if (mine) this.bases.set(`local:${to.dir}/${to.file}`, mine);
    this.moves.set(from, { loc: next, name: to.name });
    // A newer app's version found in the file (#128) is still there under its new name.
    if (this.newerAt.delete(from)) this.newerAt.add(`local:${to.dir}/${to.file}`);
    // Not set(): what is unsaved stays unsaved (and is saved below).
    this.loc = next;
    this.name = to.name;
    // The lock watched here is the new path's too (D-203).
    const was = this.localEdit;
    // Not read-only yet (a Bible entry waited for in `sharedElsewhere`): decided again for the new path.
    if (!was) {
      const sure = this.joining?.loc === loc && this.joining.sure;
      void this.editedElsewhere(next).then((yes) => {
        if (yes && this.loc === next && !this.localEdit) void this.sharedElsewhere(localLockKey(next.dir, next.file), sure);
      });
    }
    if (was && this.locks?.holds(was)) void this.moveEditLock(next);
    else if (was && was !== localLockKey(to.dir, to.file)) {
      this.locks?.stopWatch(was);
      this.localEdit = localLockKey(to.dir, to.file);
      this.loadedOwn = false;
      this.lockFree = false;
      this.watchLock();
      this.lockChanged();
    }
    if (this.error === FILE_MISSING_MSG) this.error = null;
    this.host.locationMoved?.(to.name);
    if (this.pending) this.changed();
    else this.host.changed();
  }

  describeModified(ms: number): string {
    return ms ? formatDate(new Date(ms).toISOString()) : '';
  }

  /** Not used locally (kept for the location key in diagnostics). */
  get key(): string | null {
    return this.locKey;
  }
}
