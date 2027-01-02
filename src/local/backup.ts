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
 * The key of the earlier versions, `aidraft.autosave.v1`, is one more backup with the id `v1`. A window
 * that writes it holds no lock (an older version of the app, a window refused Web Locks), so whether it
 * still runs can't be told: changed lately (`recent`), it is never discarded nor taken over at startup;
 * taken over, it is copied into a key of this window and removed only when unchanged since (#103).
 *
 * Without Web Locks (no secure context, old web views) or localStorage enumeration nothing changes:
 * `supported` is false and the single key `aidraft.autosave.v1` is read and written as before.
 *
 * A project too big for localStorage (#652, D-234): the backup holds only where it is (`{"big":null,…}` – saved,
 * nothing to add to its file) or names the row with its content in the local database (`{"big":"wbak:…",…}`,
 * `BigStore`). Older versions take neither for a backup.
 *
 * A row counts only once the database said it is there: a window that is closed or loaded again takes back what it
 * asked for last. So the backup goes on naming the last row known to be stored (`big`; `from` beside a saved project),
 * and what changed since that very row is beside it (`patch`, #759) – localStorage is surely written in the last step.
 *
 * The browser puts localStorage on the disk only seconds later (an app ended by force loses them, #826), the database at
 * once: beside every backup its journal is there (D-271) – the same backup in small pieces, half a second after every
 * change (`log`). A start puts a journal newer than its backup in the backup's place (`recover`) before it reads any.
 *
 * Storage and locks are passed in (tests use in-memory fakes); this module never touches `window`.
 */
import { breathOver } from '../bigtext';
import { projectJson } from '../projecttext';
import { applyChange, atLeast, type Change, changeOf, snapshot } from './jsonpatch';
import { localLockKey, lockName, type LockApi } from './projectlock';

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

/** Contents too big for localStorage (local/bigbackup.ts – the local database). */
export interface BigStore {
  /**
   * A new row under a key with this beginning; its key, or null when it couldn't be stored. `info`: the backup it belongs to.
   * `spare`: the work is stored elsewhere too – nothing makes room for it.
   */
  put(prefix: string, content: string, info: unknown, now: number, spare?: boolean): Promise<string | null>;
  /** null = there is no such row; throws when the database can't be read. */
  get(key: string): Promise<{ content: string; info: unknown } | null>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
  /** `put` asked for and committed at once, in this very step (the window is closing, #720); null = not possible now. */
  putNow?(prefix: string, content: string, info: unknown, now: number): { key: string; stored: Promise<boolean> } | null;
  /**
   * The journal of a backup (#826), written over in this very step: `entry` (what it says is of the base `n`; null = it is
   * whole) and, when it is a new one, the `base` – both or none. False = not stored. Missing methods = no journal.
   */
  log?(id: string, entry: { at: number; content: string; n: string | null }, base: { n: string; content: string } | null): Promise<boolean>;
  /** The journals there are. */
  logs?(): Promise<{ id: string; at: number; content: string }[]>;
  /** `base`: the content of the entry's own base; null = there is none. */
  readLog?(id: string): Promise<{ at: number; content: string; n: string | null; base: string | null } | null>;
  unlog?(id: string): void;
}
export const BIG_PREFIX = 'wbak:';
/** localStorage of a site holds 5 Mi characters in every browser: a longer value is never tried. */
export const LOCAL_ROOM = 5 * 1024 * 1024;
/** A row no backup names is cleared once it is this old (younger: a window may be just about to name it). */
const ROW_GRACE_MS = 10 * 60_000;
/** `wbak:<time36>-<the backup's id>-<random>` */
const rowAt = (row: string) => parseInt(row.slice(BIG_PREFIX.length), 36);
const rowSlot = (row: string) => row.split('-')[1];
/**
 * The row stored for this backup after the one it names (newest). The browser puts localStorage on the disk seconds
 * later than the database: after a power cut the backup may still name a row that is gone already.
 */
const newerRow = (rows: readonly string[], id: string, named: string): string | null =>
  rows.filter((r) => rowSlot(r) === id && rowAt(r) > rowAt(named)).sort((a, b) => rowAt(b) - rowAt(a))[0] ?? null;
/** A row stored for this whole backup after it was written (each write drops the rows before it). */
const laterRow = (rows: readonly string[], id: string, d: BackupData): string | null =>
  rows.filter((r) => rowSlot(r) === id && rowAt(r) > (d.at ?? Infinity)).sort((a, b) => rowAt(b) - rowAt(a))[0] ?? null;
/** The row asked for when a backup was marked `cut` (its time is that moment's): never one asked for before. */
const lastAsked = (rows: readonly string[], named: readonly unknown[], id: string, d: BackupData): string | null => laterRow(rows.filter((r) => !named.includes(r)), id, { ...d, at: (d.at ?? Infinity) - 1 });
/** The row a stored backup names (`big` is always written first). */
const rowOf = (raw: string | null): string | null => /^\{"big":"(wbak:[a-z0-9]+-[a-z0-9]+-[a-z0-9]+)"/.exec(raw?.slice(0, 100) ?? '')?.[1] ?? null;

/** The row beside a saved project's backup that its changes will be told from (`from` is always written second). */
const fromOf = (raw: string | null): string | null => /^\{"big":null,"from":"(wbak:[a-z0-9]+-[a-z0-9]+-[a-z0-9]+)"/.exec(raw?.slice(0, 120) ?? '')?.[1] ?? null;
/** Changes with more text than this since the row: a new one is stored, so that the next ones surely fit. */
const PATCH_ROOM = 300_000;
/** The same for the journal of a project whole in its backup (#826). */
const LOG_ROOM = 50_000;
/** No room for the journal: tried again after this long. */
const LOG_PAUSE_MS = 30_000;
/** How long a start waits for the journals. */
const LOG_WAIT_MS = 5_000;

/** How long a whole backup waits for the list of rows (ms). */
const LATER_WAIT_MS = 1000;
/** How many rows asked for and not known to be stored a backup names. */
const NEXT_MAX = 4;
/** The rows asked for of a stored backup (`next`, always written last), read without parsing a big one. */
const nextOf = (raw: string | null): string[] => {
  const m = /"next":(\["wbak:[a-z0-9-]+"(?:,"wbak:[a-z0-9-]+")*\])\}$/.exec(raw?.slice(-600) ?? '');
  return m ? (JSON.parse(m[1]) as string[]) : [];
};
/** All rows a stored backup names. */
const rowsOf = (raw: string | null): string[] => {
  const row = rowOf(raw) ?? fromOf(raw);
  return row ? [row, ...nextOf(raw)] : nextOf(raw);
};

/** sessionStorage: the backup this tab's start could not open (#656) – tried again after a reload. '' = none. */
export const UNOPENED_KEY = 'aidraft.unopened';

/** What the Projects page offers for a project that could not be opened (#656). */
export const TRY_AGAIN = 'Zkusit otevřít znovu';

export const LEGACY_KEY = 'aidraft.autosave.v1';
export const LEGACY_ID = 'v1';
const SLOT_PREFIX = `${LEGACY_KEY}:`;
/**
 * Backups whose changes aren't in their file, told to the user once (#66): `{ [id]: at }`. Startup doesn't take
 * such a backup over again (the Hub shows it) – until it changes (another `at`). Outside the backups' prefix.
 */
export const TOLD_KEY = 'aidraft.backupTold';
/** What the start had to say about missing changes and nobody has seen yet (#759): `{ [the project's location]: text }`. */
export const UNTOLD_KEY = 'aidraft.untold';
const UNTOLD_MAX = 10;
/**
 * The windows of the desktop app (#369): a key per window, `aidraft.openWindow:<its backup id>` – no shared list
 * two windows could overwrite; outside the backups' prefix. `1` = a window runs in this backup; `c<time>` = its
 * window was closed then; `p` = a window of the last run waiting to be restored (counts as open until its project is
 * being opened or declined: the app ending before that loses none). The next start restores the windows the app ended with (`endedWith`).
 */
export const OPEN_PREFIX = 'aidraft.openWindow:';
/**
 * When the window of a backup was in front (#629, the desktop app): a key per window, `aidraft.frontWindow:<its backup
 * id>` – its last times (FRONT_KEPT), newest first. The next start restores the window in front last in the first
 * window (`frontOrder`).
 */
export const FRONT_PREFIX = 'aidraft.frontWindow:';
/** More than one: closing the windows gives each the next one the focus, and what was before is still wanted. */
const FRONT_KEPT = 5;
/** Windows closed this long before the last one still ended with the app (#369 – „Zavřít všechna okna“, logging off). */
export const END_BURST_MS = 3000;

/**
 * The windows the app ended with, from the marks (#369): those still open (a crash, a window never closed) – or,
 * when every window was closed, the last one and those closed less than END_BURST_MS before it. A window the user
 * closed earlier is not among them (its backup waits in the Hub).
 */
export function endedWith(marks: Readonly<Record<string, string>>): string[] {
  const ids = Object.keys(marks);
  const open = ids.filter((id) => marks[id] === '1' || marks[id] === 'p');
  // Only waiting ones: the app was closed before it restored them (a question unanswered, #629) – they and the
  // windows it was closed with.
  if (open.some((id) => marks[id] === '1')) return open;
  const closed = ids.flatMap((id) => {
    const m = /^c(\d{1,15})$/.exec(marks[id]);
    return m ? [{ id, at: Number(m[1]) }] : [];
  });
  if (!closed.length) return open;
  const last = Math.max(...closed.map((c) => c.at));
  return [...open, ...closed.filter((c) => c.at >= last - END_BURST_MS).map((c) => c.id)];
}
/**
 * The windows the app ended with (`endedWith`), the one in front last first (#629); those not known to have been in
 * front are left out. What came in front only while the app was closing (the first of the windows was closed) doesn't count.
 */
export function frontOrder(ended: readonly string[], marks: Readonly<Record<string, string>>, fronts: Readonly<Record<string, string>>): string[] {
  const end = Math.min(...ended.map((id) => Number(/^c(\d{1,15})$/.exec(marks[id] ?? '')?.[1] ?? Infinity)));
  return ended
    .map((id) => ({ id, at: Math.max(0, ...(fronts[id] ?? '').split(' ').map(Number).filter((t) => t > 0 && t <= end)) }))
    .filter((w) => w.at > 0)
    .sort((a, b) => b.at - a.at)
    .map((w) => w.id);
}
/** sessionStorage: the id of this tab's backup before a reload. */
export const WINDOW_HINT = 'aidraft.window';
export const ID_RE = /^[a-z0-9]{1,40}$/;
export const slotKey = (id: string): string => (id === LEGACY_ID ? LEGACY_KEY : SLOT_PREFIX + id);
const idOf = (key: string): string => (key === LEGACY_KEY ? LEGACY_ID : key.slice(SLOT_PREFIX.length));

/** What a backup holds (the format of `aidraft.autosave.v1`; `pending` added – older versions ignore it). */
export interface BackupData {
  project: unknown;
  loc?: { kind?: unknown; dir?: unknown; file?: unknown; fileId?: unknown };
  name?: string;
  dirty?: boolean;
  guestPid?: string | null;
  /**
   * A colleague's shared project without an own file (D-204): the account it was opened under – offered and
   * opened only under it, never to another account or signed out. Missing / null = everybody's on this device.
   */
  owner?: string | null;
  /** … it is that account's own, opened from its live copy (#831) – not a colleague's. */
  own?: boolean;
  /** … that shared project, closed by signing out with all of it in the account's shared copy on this device. */
  ownPid?: string;
  /** A Drive project: the account it was opened under (D-080; older versions leave it out). */
  uid?: string | null;
  backupId?: unknown;
  at?: number;
  /** Changes not yet saved to the file / sent (the store's `pending`). */
  pending?: boolean;
  /**
   * A local file: the mark of the file's version the window's work came from (#490; older versions leave
   * it out). Restored, that version on the device isn't taken for another instance's.
   */
  base?: string;
  /**
   * The project's file is gone and nothing else was unsaved (#841): left without a question, so all of it is only here –
   * `pending` beside it, as work that is in no file.
   */
  gone?: true;
  /** How far into the shared document the content goes (`Held`, #742); missing = not known. */
  held?: string;
  /** Without `project` (#652): the row with its content; null = only where the project is. */
  big?: string | null;
  /**
   * Rows with newer content than this backup's own, the newest first, asked for while the window was closing (#720): the
   * first one that is there is the backup's content, else its own. Always written last (`nextOf`).
   */
  next?: string[];
  /** A saved project (`big: null`): the row with an earlier content of it, only to tell the next changes from (#759). */
  from?: string;
  /** What changed since the content in the row `big` – that very row, no other (#759). */
  patch?: Change;
  /** Instead of `pending` (1 = true): there was no room to say more – the last changes may be only in a row not named here (#759). */
  cut?: 0 | 1;
  /** `patch` is of an earlier moment: without the rows in `next` the last changes are missing (#759). */
  behind?: 1;
  /** Its journal was newer than what the browser kept (#826): its window didn't end by itself. Until the next write. */
  logged?: 1;
  /** The project's title, for a backup without `project`. */
  title?: string;
  /** A colleague's project (#720): the last changes weren't in the device's queue of edits yet – only here. */
  unsent?: boolean;
  /** Read (never stored): the state before the last one – that one didn't get into the database (#720). */
  older?: true;
  /** Read (never stored): there is no `project` – only its place is known / its row is gone / can't be read now. */
  missing?: 'place' | 'gone' | 'unread';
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
  /** The only account it is offered to (D-204); '' = a colleague's project of an unknown account (nobody's); null = everybody's. */
  owner: string | null;
  /** Its file is open in another window that is running (restoring it there would be a second copy). */
  elsewhere: boolean;
  /** Its file is the project open in this window (#67). */
  here: boolean;
  /**
   * The old single key changed less than LEGACY_RECENT_MS ago: a window that writes it without a lock (an older
   * version of the app, a window refused Web Locks) may still be running – never discarded nor taken over at
   * startup (#103).
   */
  recent: boolean;
  /** Only where the project is (#652): nothing to download. */
  place?: true;
  /** Its file was gone when its window left it, nothing else is unsaved (#841). */
  gone?: true;
  /** This window tried to open it and couldn't (#656): offered again, saved or not. */
  unopened?: true;
  /** … it wasn't tried to the end: the user opened another project meanwhile (D-242). */
  left?: true;
}

/** The old single key changed less than this ago may still be written by a running window without locks (#103). */
export const LEGACY_RECENT_MS = 10 * 60_000;

/** Is this the old single key, changed less than LEGACY_RECENT_MS ago (either way: a clock moved back)? `at` 0 = unknown = not recent. */
export function recentLegacy(id: string, at: number, now: number): boolean {
  return id === LEGACY_ID && at > 0 && Math.abs(now - at) < LEGACY_RECENT_MS;
}

/** Why „Zahodit“ in the Hub only checks again instead of asking (#67, #103); null = it asks. */
export function discardBlock(b: Pick<BackupInfo, 'elsewhere' | 'recent'>): 'elsewhere' | 'recent' | null {
  return b.elsewhere ? 'elsewhere' : b.recent ? 'recent' : null;
}

/**
 * „Zahodit“ in the Hub: removed (or gone already), not what the user saw / held by a window, its file is open in
 * another window now (#67), or the old single key changed lately – a window without locks may still write it (#103).
 */
export type BackupDiscard = 'done' | 'changed' | 'elsewhere' | 'recent';

/** One backup taken over (its lock held): `adopt` once its project is open, otherwise `abandon`. */
export interface Taken {
  info: BackupInfo;
  data: BackupData;
  /** This window's own backup (a reload) – nothing new for the user. */
  own: boolean;
  /** … which didn't get to its last step before it (a crash, #826). */
  ended?: true;
  /**
   * Web Locks refuse this window and the single key changed lately, not by this tab (#66): another window may
   * still write it – opened as an unsaved copy with a warning, never bound to its file.
   */
  foreign?: boolean;
  adopt(): void;
  abandon(): void;
  /** Its project is being opened now (the access to its file settled). */
  opening?(): void;
}

export type WriteResult = 'ok' | 'quota' | 'off';

export interface BackupOptions {
  storage: KV | null;
  session?: SessionKV | null;
  locks: LockApi | null;
  newId?: () => string;
  /** How long a reloaded tab waits for its own backup's lock (the old page may still hold it). */
  reloadWaitMs?: number;
  /** How long a start waits for the journals (tests: shorter). */
  logWaitMs?: number;
  /** The clock (tests). */
  now?: () => number;
  /** The account signed in now (null = none): a colleague's project is offered to its account only (D-204). Missing = not judged. */
  account?: () => string | null;
  /** Without Web Locks: work of a colleague's project kept among its account's copies on this device (D-204); false = not stored. */
  keepAside?: (d: BackupData & { owner: string | null }) => Promise<boolean>;
  /** Where contents too big for localStorage go (#652); missing = nowhere. */
  big?: BigStore | null;
  /**
   * A build without the cloud (#668): a Drive project or a colleague's can't be opened here. The start never takes
   * its backup nor drops its mark – the version with the cloud restores it; `cloudLast` says it was the last one.
   */
  noCloud?: boolean;
  /**
   * A Drive project's content is in its file by what the device knows (#706): sent meanwhile by whichever window. `read`
   * (a big one from the database) only when it has to be compared. Missing = never asked.
   */
  inFile?: (uid: string, fileId: string, at: number, read: () => Promise<unknown>) => Promise<boolean>;
  /** The abandoned backups changed here (one taken over, discarded, its changes sent): the other windows' lists may be read again. */
  changed?: () => void;
  /** This window began to write a backup: one showing the Projects page waits for its end from now on (#731). */
  began?: () => void;
  /** A window that ended may only be loading again: told after this long (tests: shorter). */
  goneMs?: number;
  /** Mark the windows open now (OPEN_PREFIX – the desktop app, #369). */
  track?: boolean;
  /**
   * The page may end with no step after its events (a browser, #759; any app ended by force, #826): a big project has a row surely stored at all times,
   * the last changes are written beside its name.
   */
  sudden?: boolean;
}

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36);

/** Same as the store's locKeyOf (kept here so this module stays free of the store). */
function locKeyOf(loc: BackupData['loc']): string | null {
  if (loc?.kind === 'local' && typeof loc.dir === 'string' && typeof loc.file === 'string') return `local:${loc.dir}/${loc.file}`;
  if (loc?.kind === 'drive' && typeof loc.fileId === 'string') return `drive:${loc.fileId}`;
  return null;
}

/** A backup, or null when it isn't one (unreadable JSON, no project nor where it is). */
export function parseBackup(raw: string | null): BackupData | null {
  if (!raw) return null;
  try {
    const d = JSON.parse(raw) as BackupData;
    if (!d || typeof d !== 'object' || Array.isArray(d)) return null;
    if (d.cut !== undefined) d.pending ??= d.cut === 1;
    return (d.project && typeof d.project === 'object') || rowOf(raw) || (d.big === null && locKeyOf(d.loc)) ? d : null;
  } catch {
    return null;
  }
}

/** The project's JSON (only what changed is made again, #825) and the whole backup's – as JSON.stringify writes them. */
function textsOf(data: BackupData): { content: string; json: string } {
  const { project, ...place } = data;
  const rest = JSON.stringify(place);
  if (!project || typeof project !== 'object') return { content: JSON.stringify(project), json: JSON.stringify(data) };
  const content = projectJson(project);
  return { content, json: rest === '{}' ? `{"project":${content}}` : `{"project":${content},${rest.slice(1)}` };
}

/** The project's title for a backup that doesn't hold it whole. */
const titleOf = (project: unknown, name?: string): string => {
  const t = (project as { meta?: { title?: unknown } } | null | undefined)?.meta?.title;
  return ((typeof t === 'string' && t.trim()) || name || '').slice(0, 300);
};

/** Which project of which account a backup is of: a row is never the start of another one's changes. */
const whose = (d: BackupData): string => JSON.stringify([locKeyOf(d.loc) ?? d.backupId ?? null, d.uid ?? null, d.owner ?? null, d.guestPid ?? null]);

/** Whose copy a backup kept aside becomes: its owner's (D-204), a Drive project's account's (D-097); null = anybody's. */
export const asideUid = (d: BackupData): string | null => d.owner ?? (d.loc?.kind === 'drive' && typeof d.uid === 'string' ? d.uid : null);

export function describe(id: string, d: BackupData): BackupInfo {
  const kind = d.loc?.kind === 'local' || d.loc?.kind === 'drive' ? d.loc.kind : 'memory';
  const locKey = kind === 'memory' ? null : locKeyOf(d.loc);
  const meta = (d.project as { meta?: { title?: unknown } } | undefined)?.meta ?? { title: d.title };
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
    // Without content there is no work in it, whatever it was then.
    unsaved: mayHave(d) && ((!locKey && !!d.dirty) || !!d.pending),
    guest: typeof d.guestPid === 'string' && !!d.guestPid,
    // A file's backup is never a colleague's project.
    owner: locKey ? null : typeof d.owner === 'string' && d.owner ? d.owner : typeof d.guestPid === 'string' && d.guestPid ? '' : null,
    elsewhere: false,
    here: false,
    recent: false,
    ...(mayHave(d) ? {} : { place: true as const }),
    ...(locKey && d.gone && d.pending ? { gone: true as const } : {}),
  };
}

/** The backup holds the project's content (itself or in its row), not only where it is. */
const hasContent = (d: BackupData): boolean => !!d.project || typeof d.big === 'string';
/** … or a row asked for in the window's last step may have it (#759). */
const mayHave = (d: BackupData): boolean => hasContent(d) || !!d.next?.length || d.cut !== undefined;

const INFO_KEYS = ['id', 'at', 'title', 'kind', 'locKey', 'fileName', 'unsaved', 'guest', 'owner', 'elsewhere', 'here', 'recent', 'place', 'gone', 'unopened', 'left'] as const satisfies readonly (keyof BackupInfo)[];

/** A location key with a local path however it is written (letter case, separators – as its locks are). */
const fileKey = (k: string): string => (k.startsWith('local:') ? localLockKey(k.slice('local:'.length), '') : k);

/** `a` and `b` (keys of `projectKeyOf`) are the same project. */
export const sameProject = (a: string | null, b: string | null): boolean => !!a && !!b && fileKey(a) === fileKey(b);

/** Whose backup it is (#739): its file (`local:…` / `drive:…`), a colleague's shared project (`shared:<pid>`), else null. */
export const projectKeyOf = (d: BackupData): string | null => locKeyOf(d.loc) ?? (typeof d.guestPid === 'string' && d.guestPid ? `shared:${d.guestPid}` : null);

/** It has changes of this project that may be nowhere else: not saved into its file / not in the queue of edits yet (#739). */
const waitsFor = (d: BackupData, key: string): boolean => (key.startsWith('shared:') ? !!d.unsent || !!d.next?.length || d.cut !== undefined : !!d.pending) && sameProject(projectKeyOf(d), key);

/** The Hub's backup list is the same (order included): nothing to redraw (#67). */
export function sameBackups(a: readonly BackupInfo[], b: readonly BackupInfo[]): boolean {
  return a.length === b.length && a.every((x, i) => INFO_KEYS.every((k) => x[k] === b[i][k]));
}

/** Best first: unsaved work, then the newest (one whose file was gone when it was left (#841) is no work to go on with). */
export function byPriority(a: BackupInfo, b: BackupInfo): number {
  const work = (i: BackupInfo) => Number(i.unsaved && !i.gone);
  return work(b) - work(a) || b.at - a.at;
}

/**
 * May an abandoned backup be removed without asking? Only a file's backup with nothing unsent, for
 * whose file a newer backup exists (the file is the source of truth). Never one without a file.
 */
export function superseded(e: BackupInfo, all: BackupInfo[]): boolean {
  // The old single key is never removed automatically (an older version of the app reads it).
  return e.id !== LEGACY_ID && !!e.locKey && !e.unsaved && all.some((o) => o !== e && o.locKey === e.locKey && o.at > e.at);
}

/**
 * An older backup of a colleague's shared project (D-204) next to a newer one of the same project and account:
 * both were written while it was joined – its edits are in the account's shared copy and outbox on this device,
 * the newer one was made on top of them. (Signing out leaves a backup each time: they never pile up.) Not one closed
 * before its edits were in the outbox, or while its content was being stored (#720): that is only there. The same for the
 * account's own one without a file (`ownPid`, #831).
 */
export function supersededGuest(d: BackupData, at: number, all: { info: BackupInfo; data: BackupData }[]): boolean {
  if (d.unsent || d.next || d.cut !== undefined) return false;
  const pid = (b: BackupData) => b.guestPid ?? b.ownPid;
  // The old single key: a window without locks may still write it.
  return all.find((o) => o.data === d)?.info.id !== LEGACY_ID && !!pid(d) && !!d.owner && all.some((o) => o.data !== d && pid(o.data) === pid(d) && o.data.owner === d.owner && o.info.at > at);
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
  /** The windows the last run ended with (#369), read by the first window of a start; null = none read. */
  private lastRun: Set<string> | null = null;
  /** … the one in front last first (#629). */
  private lastFront: string[] = [];
  /** In front before this window had its backup (a slow sign-in). */
  private frontAt = 0;
  /** The window of the last run taken here, its project not there yet. */
  private restoringId: string | null = null;
  /** Backups this window's start or „Obnovit“ could not open (#656): listed until their project is opened here. */
  private unopenedIds = new Set<string>();
  /** … of these the ones the user left while they were being opened (D-242). */
  private leftIds = new Set<string>();
  /** The one the start could not open (UNOPENED_KEY, its mark): given up once another project is backed up here. */
  private again: string | null = null;
  /** This window's own backup being left, locks being let go: the list waits for them. */
  private leaving: Promise<unknown> = Promise.resolve();
  /** A content being stored in the database (closing the window waits a moment for it). */
  private storing: Promise<unknown> | null = null;
  private sweptAt = -Infinity;
  /** The row this window's backup names that is surely stored, with its content (#759). */
  private sure: { row: string; whose: string; snap: unknown } | null = null;
  /** A saved project to store such a row of, once the write under way is over. */
  private spare: { key: string; place: BackupData; title: string; content: string; snap: unknown } | null = null;
  /** No room for one of this project. */
  private noSpare: string | null = null;
  /** One being stored, of this project. */
  private sparing: { whose: string; epoch: number; done: Promise<void> } | null = null;
  /** With no room even for its name (`cut`): a row of this backup that got there after all. */
  private unnamed: { key: string; row: string } | null = null;
  /** The row a read content came from, as it was there. */
  private readonly source = new WeakMap<BackupData, { row: string; project: unknown }>();
  /** What the journal's next changes are told from (#826): the content stored with it, of this project. */
  private logBase: { n: string; whose: string; snap: unknown } | null = null;
  /** The time of the backup in localStorage: the journal counts only when it is later. */
  private over = 0;
  /** The order (`order`) of what the journal says: nothing asked for before takes its place. */
  private notedBy = 0;
  private logPause = -Infinity;
  /** The project worked on last here needs the cloud this build doesn't have (#668) – until another one is backed up. */
  cloudLast = false;

  constructor(private o: BackupOptions) {}

  /** Per-window backups (Web Locks + an enumerable storage); false = the single key as before. */
  get supported(): boolean {
    return !!(this.o.storage && this.o.locks) && !this.failed;
  }

  /** This window's backup id (null before `start`, or without Web Locks). */
  get id(): string | null {
    return this.slot;
  }

  /** A colleague's project of another account than the signed-in one (D-204): never offered nor opened here. */
  private foreign(i: Pick<BackupInfo, 'owner'>): boolean {
    return i.owner !== null && !!this.o.account && (!i.owner || i.owner !== this.o.account());
  }

  /** Only the version with the cloud can open it (#668). */
  private beyond(i: Pick<BackupInfo, 'kind' | 'owner'>): boolean {
    return !!this.o.noCloud && (i.kind === 'drive' || i.owner !== null);
  }

  private clock(): number {
    return (this.o.now ?? Date.now)();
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

  /** Stores a backup; the row the previous one named goes. */
  private replace(k: string, v: string): boolean {
    const old = rowsOf(this.get(k));
    if (!this.put(k, v)) return false;
    this.last = v;
    const named = rowsOf(v);
    this.letGo(old.filter((row) => !named.includes(row)));
    if (this.sure && !named.includes(this.sure.row)) this.sure = null;
    this.dropUnnamed(k);
    return true;
  }

  /** Rows this window's backup names no more: each goes once its journal doesn't name it either (at once without one). */
  private letGo(rows: string[]) {
    if (this.logs) this.leftRows.push(...rows);
    else for (const row of rows) this.dropRow(row);
  }
  private leftRows: string[] = [];

  /** This window's backup has a journal: never the old single key, which windows without locks write. */
  private get logs(): boolean {
    return this.supported && !!this.slot && this.slot !== LEGACY_ID && !!this.o.big?.log && Math.abs(this.clock() - this.logPause) >= LOG_PAUSE_MS;
  }

  /**
   * The journal says what this backup holds (#826): `raw` as it is stored, or the project's changes since the journal's own
   * base. Never waited for; not stored = the backup in localStorage alone, as before.
   */
  private note(data: BackupData, raw: string | null, n: number): Promise<boolean> | null {
    // (What was asked for later is there already.)
    if (!this.logs || n < this.notedBy) return null;
    this.notedBy = n;
    const id = this.slot!;
    const epoch = this.epoch;
    const who = whose(data);
    const at = data.at ?? this.clock();
    const { project, ...place } = data;
    let from: string | null = null;
    let base: { n: string; content: string } | null = null;
    let content = raw;
    if (content === null) {
      let b = this.logBase?.whose === who ? this.logBase : null;
      let patch = b && changeOf(b.snap, project);
      if (!b || (patch && atLeast(patch, LOG_ROOM))) {
        b = this.logBase = { n: randomId(), whose: who, snap: snapshot(project) };
        base = { n: b.n, content: textsOf(data).content };
        patch = null;
      }
      from = b.n;
      content = JSON.stringify({ patch, rest: place });
    } else this.logBase = null;
    const named = raw === null ? [] : rowsOf(raw);
    const left = this.leftRows.filter((row) => !named.includes(row));
    this.leftRows = [];
    return this.o.big!.log!(id, { at, content, n: from }, base).then((ok) => {
      for (const row of left) this.dropRow(row);
      if (!ok && epoch === this.epoch && id === this.slot) {
        this.logBase = null;
        this.logPause = this.clock();
      }
      return ok;
    });
  }

  /** The journal after this window's backup was written as `raw`. */
  private noteStored(data: BackupData, raw: string, n: number) {
    if (this.last !== raw) return;
    this.over = data.at ?? 0;
    void this.note(data, raw.startsWith('{"project":') ? null : raw, n);
  }

  /**
   * What the user changed goes into the journal now (#826) – nothing else is written. False = it can't say it (a big project
   * without a row to tell the changes from, or too many of them): the backup is to be written instead.
   */
  log(data: BackupData): boolean {
    if (!this.logs || this.parting) return true;
    const key = slotKey(this.slot!);
    const cur = this.get(key);
    if (cur !== this.last) return true; // someone else's: the next write moves to a new backup first
    if ((data.at ?? 0) < this.over) return false; // the clock went back
    const { project, ...place } = data;
    const sure = this.sureFor(key, data);
    if (sure) {
      const patch = changeOf(sure.snap, project) ?? ([1, {}] satisfies Change);
      if (atLeast(patch, PATCH_ROOM)) return false;
      void this.note(data, JSON.stringify({ big: sure.row, title: titleOf(project, place.name), patch, ...place }), ++this.order);
      return true;
    }
    if (this.logBase?.whose !== whose(data) && textsOf(data).content.length > LOCAL_ROOM) return false;
    void this.note(data, null, ++this.order);
    return true;
  }

  /** The database didn't answer just now: no backup waits for it again (what the browser kept of it is there). */
  private nodb = -Infinity;
  private get late(): boolean {
    return Math.abs(this.clock() - this.nodb) < LOG_PAUSE_MS;
  }

  /** The journal of a backup newer than what the browser kept of it takes its place (its lock held). */
  private async recover(id: string): Promise<void> {
    if (this.late) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    let over = false;
    const wait = new Promise<void>((r) => (t = setTimeout(() => ((over = true), (this.nodb = this.clock()), r()), this.o.logWaitMs ?? LOG_WAIT_MS)));
    await Promise.race([this.fromLog(id, () => !over), wait]);
    clearTimeout(t);
  }

  private async fromLog(id: string, still: () => boolean): Promise<void> {
    const big = this.o.big;
    if (!big?.readLog || id === LEGACY_ID) return;
    const key = slotKey(id);
    try {
      const j = await big.readLog(id);
      if (!still()) return;
      const cur = this.get(key);
      const had = parseBackup(cur);
      if (!j || (cur !== null && !had) || j.at <= (had?.at ?? 0)) return;
      // A row asked for later is there (#720): what the browser kept leads to it.
      const asked = nextOf(cur).filter((k) => rowAt(k) >= j.at);
      if (asked.length) {
        const rows = await big.keys();
        if (!still() || this.get(key) !== cur || asked.some((k) => rows.includes(k))) return;
      }
      if (j.n !== null) {
        if (j.base === null) {
          if (cur === null) this.unlog(key); // nothing can be read from it
          return;
        }
        const { patch, rest } = JSON.parse(j.content) as { patch: Change | null; rest: BackupData };
        const place = { ...rest, logged: 1 as const };
        const was = JSON.parse(j.base) as unknown;
        const project = patch ? applyChange(was, patch) : was;
        const { content, json } = textsOf({ ...place, project });
        if (json.length <= LOCAL_ROOM && this.put(key, json)) return;
        const row = await big.put(`${BIG_PREFIX}${this.clock().toString(36)}-${id}-`, content, rest, this.clock());
        if (row && !(still() && this.get(key) === cur && this.put(key, JSON.stringify({ big: row, title: titleOf(project, rest.name), ...place })))) this.dropRow(row);
        return;
      }
      const said = parseBackup(j.content);
      if (!said) return;
      const row = rowOf(j.content);
      if (row && had?.big && !nextOf(j.content).length) {
        // Its own row was replaced by a later one just then: the same.
        const rows = await big.keys();
        if (!still() || this.get(key) !== cur || !rows.includes(row)) return;
      }
      const { next, ...rest } = said; // (`next` is always the last)
      this.put(key, JSON.stringify({ ...rest, logged: 1, ...(next ? { next } : {}) }));
    } catch {
      /* can't be read now: the backup as the browser kept it */
    }
  }

  /** `recover` for the backups of the windows that ended. */
  async recoverAll(): Promise<void> {
    const run = this.recoverEach();
    this.recovering = run;
    await run;
    if (this.recovering === run) this.recovering = null;
  }
  private recovering: Promise<void> | null = null;

  private async recoverEach(): Promise<void> {
    const { big } = this.o;
    if (!this.supported || !big?.logs || this.late) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((r) => (t = setTimeout(() => ((this.nodb = this.clock()), r(null)), this.o.logWaitMs ?? LOG_WAIT_MS)));
    try {
      const all = await Promise.race([big.logs(), late]);
      clearTimeout(t);
      for (const { id, at } of all ?? []) {
        if (!ID_RE.test(id) || id === this.slot || this.holding.has(id) || at <= (parseBackup(this.get(slotKey(id)))?.at ?? 0)) continue;
        const release = await this.hold(lockName.backup(id), { ifAvailable: true });
        if (!release) continue; // its window runs: what it wrote is there
        await this.recover(id);
        release();
        if (this.late) break;
      }
      await this.leaving;
    } catch {
      /* the next start */
    } finally {
      clearTimeout(t);
    }
  }

  /** What the backup holds now is surely stored: the row kept without a name isn't needed. */
  private dropUnnamed(k: string) {
    if (this.unnamed?.key !== k) return;
    this.dropRow(this.unnamed.row);
    this.unnamed = null;
  }

  /** Removes a backup with its row. */
  private forget(k: string) {
    const rows = rowsOf(this.get(k));
    this.remove(k);
    this.unlog(k);
    for (const row of rows) this.dropRow(row);
  }

  private unlog(k: string) {
    if (k === LEGACY_KEY) return;
    this.o.big?.unlog?.(idOf(k));
    if (k === slotKey(this.slot ?? '')) this.logBase = null;
  }

  private dropRow(row: string) {
    void this.o.big?.remove(row).catch(() => undefined);
  }

  /** The backup with its project read from its row (or a later one of it, `newerRow`); `missing` says why there is none. */
  private async full(id: string, whole: BackupData): Promise<BackupData> {
    const { cut, ...d } = whole;
    if (cut !== undefined) return this.cutOff(id, d);
    const { next, ...base } = d;
    if (!Array.isArray(next) || !next.length) return this.own(id, d);
    // Asked for while the window was closing (#720): the newest one that got there; else what the backup held before.
    let missed = false;
    for (const key of next) {
      if (typeof key !== 'string' || !key.startsWith(BIG_PREFIX)) continue;
      try {
        const r = await this.o.big?.get(key);
        const own = r && this.stored(id, key, r);
        if (own) return missed ? this.asOlder(own) : own;
      } catch {
        // Can't be read now: it waits, an older content never takes its place.
        return { ...base, project: undefined, missing: 'unread' };
      }
      missed = true;
    }
    const before = await this.own(id, base);
    // (With what changed since beside it, it is the newest one: `own` says when it isn't.)
    return before.project && (!d.patch || d.behind) ? this.asOlder(before) : before;
  }

  /** There was no room to say what was asked for (#759): the row stored since, if it got there; else it is known to be older. */
  private async cutOff(id: string, d: BackupData): Promise<BackupData> {
    try {
      const named = [d.big, d.from, ...(d.next ?? [])];
      const later = lastAsked((await this.o.big?.keys()) ?? [], named, id, d);
      const r = later ? await this.o.big!.get(later) : null;
      const own = r && this.stored(id, later!, r);
      if (own) return own;
    } catch {
      return { ...d, project: undefined, missing: 'unread' };
    }
    const before = await this.full(id, d);
    return before.project ? this.asOlder(before) : before;
  }

  private asOlder(d: BackupData): BackupData {
    const out: BackupData = { ...d, older: true };
    const from = this.source.get(d);
    if (from) this.source.set(out, from);
    return out;
  }

  /** The content of a row (null: the backup's own) with what changed since; only of the very row the changes are of. */
  private patched(d: BackupData, project: unknown, row: string | null): BackupData {
    const { patch, from: _from, behind: _behind, ...rest } = d;
    let out: BackupData = { ...rest, project };
    try {
      if (patch) out.project = applyChange(project, patch);
    } catch {
      out = { ...out, older: true };
    }
    if (row) this.source.set(out, { row, project });
    return out;
  }

  /** What was read is in a row that is surely there: this window may tell its changes from it. (Taken before the project is worked with.) */
  private sureOf(d: BackupData): WindowBackups['sure'] {
    const from = this.o.sudden ? this.source.get(d) : undefined;
    return from ? { row: from.row, whose: whose(d), snap: snapshot(from.project) } : null;
  }

  /** The row the changes of this project can be told from now. */
  private sureFor(key: string, d: BackupData): WindowBackups['sure'] {
    const s = this.sure;
    return s && s.whose === whose(d) && rowsOf(this.get(key)).includes(s.row) ? s : null;
  }

  /** A saved project so big that a row of it is wanted soon (it was just opened). */
  soon(project: unknown): boolean {
    return !!this.o.sudden && !!this.o.big && atLeast(project, LOCAL_ROOM * 0.8);
  }

  /** The backup in a row. Whose it is and where it belongs is what was stored with it, never what the older one says (D-204). */
  private stored(id: string, key: string, r: { content: string; info?: unknown }): BackupData | null {
    const project = parseBackup(`{"project":${r.content}}`)?.project;
    const own = project && r.info && typeof r.info === 'object' ? { ...(r.info as BackupData), project, big: key } : null;
    if (!own || this.foreign(describe(id, own))) return null;
    this.source.set(own, { row: key, project });
    return own;
  }

  private async own(id: string, d: BackupData): Promise<BackupData> {
    // Whole, with no room left to name the row asked for (#720): one newer than the backup is that row.
    if (d.project && (describe(id, d).unsaved || !locKeyOf(d.loc)) && this.o.big) {
      // (A database that doesn't answer never holds up a backup that is here whole.)
      const rows = await Promise.race([this.o.big.keys().catch(() => []), new Promise<string[]>((r) => setTimeout(r, LATER_WAIT_MS, []))]);
      const later = laterRow(rows, id, d);
      if (!later) return d;
      try {
        const r = await this.o.big.get(later);
        return (r && this.stored(id, later, r)) || d;
      } catch {
        return { ...d, project: undefined, missing: 'unread' }; // it waits, as one named (`full`)
      }
    }
    if (d.project) return d;
    if (typeof d.big !== 'string') return { ...d, missing: 'place' };
    const big = this.o.big;
    try {
      if (!big) return { ...d, missing: 'unread' };
      const row = await big.get(d.big);
      if (row) {
        const project = parseBackup(`{"project":${row.content}}`)?.project;
        return project ? this.patched(d, project, d.big) : { ...d, missing: 'gone' };
      }
      const later = newerRow(await big.keys(), id, d.big);
      const r = later ? await big.get(later) : null;
      const own = r && this.stored(id, later!, r);
      // (The changes are of the row that is gone: never put into another one.)
      return own ? (d.patch ? this.asOlder(own) : own) : { ...d, missing: 'gone' };
    } catch {
      return { ...d, missing: 'unread' };
    }
  }

  /** Clears the rows no backup names (a window that ended while storing one). */
  private async sweep() {
    const { big, storage: s } = this.o;
    if (!big || !s || this.late || Math.abs(this.clock() - this.sweptAt) < ROW_GRACE_MS) return;
    this.sweptAt = this.clock();
    try {
      const rows = await big.keys();
      if (!rows.length) return;
      // A row beside a saved project serves only the window that stored it (#759): it goes once that one ended.
      const running = this.supported ? await this.held() : null;
      // Read after the rows, and never guessed: storage that can't be read clears nothing.
      const named = new Set<string>();
      for (const j of (await big.logs?.()) ?? []) {
        const ended = !!running?.ok && !running.backups.has(j.id);
        for (const r of rowsOf(j.content)) if (!ended || r !== fromOf(j.content)) named.add(r);
      }
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        const raw = k?.startsWith(LEGACY_KEY) ? s.getItem(k) : null;
        const ended = !!running?.ok && k !== LEGACY_KEY && !running.backups.has(idOf(k ?? ''));
        for (const r of ended ? rowsOf(raw).filter((x) => x !== fromOf(raw)) : rowsOf(raw)) named.add(r);
        const cut = raw && /,"cut":[01][,}]/.test(raw) ? parseBackup(raw) : null;
        const unnamed = cut?.cut !== undefined ? lastAsked(rows, rowsOf(raw), idOf(k!), cut) : null;
        if (unnamed) named.add(unnamed);
        const row = rowOf(raw);
        if (!row) {
          const whole = raw && rows.some((r) => rowSlot(r) === idOf(k!)) ? parseBackup(raw) : null;
          const after = whole?.project ? laterRow(rows, idOf(k!), whole) : null;
          if (after) named.add(after);
          continue;
        }
        named.add(row);
        const later = rows.includes(row) ? null : newerRow(rows, idOf(k!), row);
        if (later) named.add(later);
      }
      for (const row of rows) if (!named.has(row) && Math.abs(this.clock() - rowAt(row)) > ROW_GRACE_MS) await big.remove(row);
    } catch {
      /* the next time */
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
      const ended = this.o.locks!
        .request(name, opts, (lock) => {
          if (!lock) return void resolve(null);
          resolve(() => {
            release();
            // Free only a moment later: until then the list would take its backup for a running window's.
            this.leaving = Promise.all([this.leaving, ended]);
          });
          return held;
        })
        .then(
          () => undefined,
          () => resolve(null),
        );
    });
  }

  /** Running windows whose end is waited for (`watchWindows`). */
  private watched = new Set<string>();
  /**
   * `gone` once for every other window running now, when it ends – closed or crashed (#731): its backup may be one to
   * offer then. Learned from its lock, asked for as shared (never taken for a running window) and let go at once.
   */
  async watchWindows(gone: () => void): Promise<void> {
    if (!this.supported) return;
    for (const id of (await this.held()).backups) {
      if (id === this.slot || this.holding.has(id) || this.watched.has(id)) continue;
      this.watched.add(id);
      void this.o
        .locks!.request(lockName.backup(id), { mode: 'shared' }, () => undefined)
        .then(
          () => {
            this.watched.delete(id);
            setTimeout(gone, this.o.goneMs ?? 1_500);
          },
          () => void this.watched.delete(id),
        );
    }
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
  private async held(): Promise<{ backups: Set<string>; edited: Set<string>; by: Map<string, string>; ok: boolean }> {
    const backups = new Set<string>();
    const edited = new Set<string>();
    /** Lock name -> the holder's clientId (when the browser tells it). */
    const by = new Map<string, string>();
    let ok = true;
    try {
      const q = await this.o.locks!.query();
      for (const l of q.held ?? []) {
        const n = l.name ?? '';
        // A window only learning whether a project is free (`watchFree`) doesn't edit it.
        if (l.mode === 'shared') continue;
        if (l.clientId) by.set(n, l.clientId);
        if (n.startsWith(lockName.backup(''))) backups.add(n.slice(lockName.backup('').length));
        else if (n.startsWith(lockName.edit(''))) edited.add(n.slice(lockName.edit('').length));
      }
    } catch {
      /* unknown: nothing counts as held – taking a lock still decides */
      ok = false;
    }
    return { backups, edited, by, ok };
  }

  /**
   * Files open in other running windows (D-071 edit locks, running windows' backups) and in this one (`mine`)
   * (#67). This window's locks are told by the clientId of its backup's lock; without one (not reported) an
   * edit lock of the project in this window's backup counts as this window's. `skip`: a backup whose lock
   * this call holds (not a running window).
   */
  private async openFiles(all: { info: BackupInfo }[], skip?: string): Promise<{ alive: Set<string>; open: Set<string>; mine: Set<string>; ok: boolean }> {
    const { backups: alive, edited, by, ok } = await this.held();
    const me = this.slot ? by.get(lockName.backup(this.slot)) : undefined;
    const ownBackup = (this.slot && all.find((e) => e.info.id === this.slot)?.info.locKey) || null;
    const mine = new Set<string>();
    if (ownBackup) mine.add(ownBackup);
    const open = new Set<string>();
    for (const k of edited) {
      const own = me ? by.get(lockName.edit(k)) === me : k === ownBackup || (k.startsWith('local:') && !!ownBackup?.startsWith('local:') && localLockKey(ownBackup.slice('local:'.length), '') === k);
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
    return { alive, open, mine, ok };
  }

  /** The abandoned backups, best first; `elsewhere` / `here` set from the running windows. */
  private async abandoned(): Promise<{ info: BackupInfo; raw: string; data: BackupData }[]> {
    const all = this.all();
    const { alive, open, mine } = await this.openFiles(all);
    const t = this.clock();
    return all
      .filter((e) => !alive.has(e.info.id) && e.info.id !== this.slot && !this.holding.has(e.info.id))
      .map((e) => {
        const k = e.info.locKey;
        return { ...e, info: { ...e.info, elsewhere: !!k && open.has(k), here: !!k && mine.has(k), recent: recentLegacy(e.info.id, e.info.at, t) } };
      })
      .sort((a, b) => byPriority(a.info, b.info));
  }

  private bind(id: string, release: () => void, last: string | null) {
    // The window open now is in this backup, no longer in the one before (#369) – nor was it in front in that one (#629).
    if (this.slot !== id) {
      this.mark(this.slot, null);
      const front = this.slot && this.o.track ? this.get(FRONT_PREFIX + this.slot) : null;
      if (front) {
        this.remove(FRONT_PREFIX + this.slot);
        if (id !== LEGACY_ID) this.put(FRONT_PREFIX + id, front);
      }
    }
    this.mark(id, '1');
    this.slot = id;
    this.sure = null;
    this.logBase = null;
    this.over = parseBackup(last)?.at ?? 0;
    this.leftRows = []; // (of the backup before: cleared by `sweep`)
    this.releaseSlot = release;
    this.last = last;
    this.hint(id);
    if (this.frontAt) this.inFront(this.frontAt);
    this.frontAt = 0;
  }

  /** A new id with its lock held, not bound yet; null = none (or another backup taken over meanwhile). */
  private async newSlot(epoch?: number): Promise<{ id: string; release: () => void } | null> {
    for (let i = 0; i < 3; i++) {
      const id = (this.o.newId ?? randomId)();
      if (!ID_RE.test(id) || id === LEGACY_ID || this.get(slotKey(id)) !== null) continue;
      const release = await this.hold(lockName.backup(id), { ifAvailable: true });
      if (!release) continue;
      // Another backup taken over while waiting for the lock: the window stays in that one.
      if (epoch !== undefined && epoch !== this.epoch) {
        release();
        return null;
      }
      return { id, release };
    }
    return null;
  }

  /** A new backup of this window (a new id; its lock is free). */
  private async fresh(epoch?: number): Promise<boolean> {
    const next = await this.newSlot(epoch);
    if (!next) return false;
    this.bind(next.id, next.release, null);
    this.o.began?.();
    return true;
  }

  /**
   * Startup, once: this window's own backup (a reload), otherwise at most one abandoned backup to
   * restore (its lock held: `adopt` / `abandon` it). Null = nothing to restore. `abandoned: false` – a
   * further window of the desktop app (D-161): only its own backup after a reload, never another one (those
   * wait in the Hub); `only` – a window of the last run (#369): exactly that backup. The first call decides.
   * With `track`, the first window of a start restores the one in front last (#629) – else the best – of the windows open at the end of the last run
   * (when that is known – otherwise as before); `lastRunOthers` names the rest.
   */
  start(o: { abandoned?: boolean; only?: string } = {}): Promise<Taken | null> {
    this.started ??= this.doStart(o.abandoned !== false, o.only);
    return this.started;
  }

  /** A backup's mark (#369; never the old single key): a window runs in it ('1'), waits for it ('p'), none (null). */
  private mark(id: string | null, v: '1' | 'p' | null) {
    if (!this.o.track || !id || id === LEGACY_ID || !ID_RE.test(id)) return;
    if (v) this.put(OPEN_PREFIX + id, v);
    else this.remove(OPEN_PREFIX + id);
  }

  /** This window came in front at `at` (#629). */
  inFront(at = this.clock()) {
    const id = this.slot;
    if (!id) this.frontAt = at;
    if (!this.o.track || !id || id === LEGACY_ID || !ID_RE.test(id)) return;
    const before = (this.get(FRONT_PREFIX + id) ?? '').split(' ').filter((t) => /^\d{1,15}$/.test(t));
    this.put(FRONT_PREFIX + id, [String(at), ...before].slice(0, FRONT_KEPT).join(' '));
  }

  /** A window of the last run started on its backup (taken or not): it waits no more. */
  private unpend(id: string) {
    if (this.get(OPEN_PREFIX + id) === 'p') this.remove(OPEN_PREFIX + id);
  }

  /**
   * … waits until its project is being opened, or it is let go. (Not longer: a project the app ends with while
   * opening it would come back at every start; `adopt` marks this window in it. The window closed meanwhile: `closing`.)
   */
  private unpendWhenLeft(t: Taken): Taken {
    const { adopt, abandon } = t;
    this.restoringId = t.info.id;
    t.opening = () => this.unpend(t.info.id);
    t.adopt = () => {
      this.restoringId = null;
      adopt();
    };
    t.abandon = () => {
      this.restoringId = null;
      if (this.slot !== t.info.id) this.unpend(t.info.id);
      abandon();
    };
    return t;
  }

  /** The marks – or the times in front – by the backup (keys collected first: removing shifts the indexes). */
  private marked(prefix = OPEN_PREFIX): Record<string, string> {
    const s = this.o.storage;
    const out: Record<string, string> = {};
    try {
      const ids: string[] = [];
      for (let i = 0; i < (s?.length ?? 0); i++) {
        const k = s!.key(i);
        const id = k?.startsWith(prefix) ? k.slice(prefix.length) : null;
        if (id) ids.push(id);
      }
      for (const id of ids) {
        const v = this.get(prefix + id);
        if (v !== null) out[id] = v;
      }
    } catch {
      return {};
    }
    return out;
  }

  /**
   * The start of the app (#369): no other window runs (no backup lock held – and the browser said so) – the
   * windows the last run ended with are read once. Their marks become „waiting“ (a crash meanwhile restores them
   * again), every other mark goes (the windows of this run mark themselves). Another window runs (a reload of the
   * first window next to others) or the locks can't be asked: nothing is read or changed.
   */
  private async readLastRun() {
    const { backups, ok } = await this.held();
    if (!ok || backups.size) return;
    const marks = this.marked();
    const ended = endedWith(marks).filter((id) => ID_RE.test(id) && id !== LEGACY_ID);
    for (const id of Object.keys(marks)) if (!ended.includes(id)) this.remove(OPEN_PREFIX + id);
    const fronts = this.marked(FRONT_PREFIX);
    this.lastFront = frontOrder(ended, marks, fronts);
    for (const id of Object.keys(fronts)) if (!ended.includes(id)) this.remove(FRONT_PREFIX + id);
    for (const id of ended) this.put(OPEN_PREFIX + id, 'p');
    if (ended.length) this.lastRun = new Set(ended);
  }

  /**
   * The other windows of the last run to restore (#369), best first, at most `max`: their backups abandoned, not
   * the old single key changed lately (#103), not told about (#66), never the one this window started on. Once
   * (then none); none without a record of the last run. The rest wait no more (the Hub).
   */
  async lastRunOthers(max = Infinity): Promise<string[]> {
    const last = this.lastRun;
    this.lastRun = null;
    if (!last || !this.supported) return [];
    const chosen: string[] = [];
    const all = await this.abandoned();
    // They wait on for the version with the cloud (#668).
    const beyond = new Set(all.filter((e) => this.beyond(e.info)).map((e) => e.info.id));
    for (const e of all) {
      if (chosen.length >= max) break;
      if (!last.has(e.info.id) || beyond.has(e.info.id) || e.info.recent || this.isTold(e.info.id, e.info.at) || this.foreign(e.info)) continue;
      // Its content is gone and it has no file (#652): that window would have nothing to open.
      if (e.data.big && !e.info.locKey && (await this.full(e.info.id, e.data)).missing === 'gone') continue;
      chosen.push(e.info.id);
    }
    for (const id of last) if (!chosen.includes(id) && !beyond.has(id)) this.unpend(id);
    return chosen;
  }

  /**
   * The user closes this window (#369): the time is noted. The next start restores it only when it closed with the
   * app (the last window, or less than END_BURST_MS before it); closed earlier, its backup waits in the Hub.
   */
  async closing(): Promise<void> {
    this.noteClosed();
    if (!this.storing) return;
    let t: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([this.storing, new Promise((r) => (t = setTimeout(r, 2000)))]).finally(() => clearTimeout(t));
  }

  private noteClosed() {
    // The project it could not open (#656) was this window's: closed with it.
    // (One only the version with the cloud opens waits for it, #668.)
    const left = this.again ? parseBackup(this.get(slotKey(this.again))) : null;
    if (this.again && !(left && this.beyond(describe(this.again, left))) && this.get(OPEN_PREFIX + this.again) === 'p') this.put(OPEN_PREFIX + this.again, `c${this.clock()}`);
    // Closed before its project was there (a question unanswered, a slow drive): that is the window closed.
    if (this.o.track && this.restoringId) this.put(OPEN_PREFIX + this.restoringId, `c${this.clock()}`);
    const id = this.slot;
    if (!this.o.track || !id || id === LEGACY_ID || !ID_RE.test(id)) return;
    this.put(OPEN_PREFIX + id, `c${this.clock()}`);
  }

  /** Without (working) Web Locks: the single key, as before – this window continues in it. */
  private async single(): Promise<Taken | null> {
    void this.sweep();
    const data = parseBackup(this.get(LEGACY_KEY));
    this.singleOwn = !!data && !this.foreign(describe(LEGACY_ID, data));
    if (data && this.beyond(describe(LEGACY_ID, data)) && !(this.singleOwn && describe(LEGACY_ID, data).unsaved)) {
      // Unsaved work is opened unsaved instead: there is no list to find it in.
      this.cloudLast = true;
      return null;
    }
    if (!data || !this.singleOwn) return null;
    const full = await this.full(LEGACY_ID, data);
    this.unread = full.missing === 'unread' ? rowsOf(this.get(LEGACY_KEY)).join() : null;
    this.sure = this.sureOf(full);
    return { info: describe(LEGACY_ID, full), data: full, own: true, adopt: () => undefined, abandon: () => undefined };
  }

  /** The single key holds what this window restored or wrote – else a colleague's project in it was never offered here (D-204). */
  private singleOwn = false;
  /** The rows of the single key's backup that could not be read at the start: never replaced before it is kept elsewhere. */
  private unread: string | null = null;

  /** What is told (#66); unreadable = nothing. */
  private toldMap(): Record<string, number> {
    return this.map<number>(TOLD_KEY);
  }
  private map<T>(key: string): Record<string, T> {
    try {
      const m = JSON.parse(this.get(key) ?? '{}') as unknown;
      return m && typeof m === 'object' && !Array.isArray(m) ? (m as Record<string, T>) : {};
    } catch {
      return {};
    }
  }

  /** Changes of this project are missing (#759): kept until it is seen (`text` null) – the page may be loaded again before. */
  untold(place: string, text: string | null) {
    if (!this.o.sudden) return;
    const { [place]: had, ...rest } = this.map<string>(UNTOLD_KEY);
    // No room there: at least this tab remembers it.
    const tab = (v: string) => {
      try {
        if (v || this.o.session?.getItem(UNTOLD_KEY)) this.o.session?.setItem(UNTOLD_KEY, v);
      } catch {
        /* unavailable */
      }
    };
    if (text !== null) {
      if (!this.put(UNTOLD_KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest), [place, text]].slice(-UNTOLD_MAX))))) tab(JSON.stringify([place, text]));
      else if (this.tabUntold(place) !== null) tab('');
      return;
    }
    if (this.tabUntold(place) !== null) tab('');
    if (had === undefined) return;
    if (Object.keys(rest).length) this.put(UNTOLD_KEY, JSON.stringify(rest));
    else this.remove(UNTOLD_KEY);
  }
  private tabUntold(place: string): string | null {
    try {
      const t = JSON.parse(this.o.session?.getItem(UNTOLD_KEY) || 'null') as unknown;
      return Array.isArray(t) && t[0] === place && typeof t[1] === 'string' ? t[1] : null;
    } catch {
      return null;
    }
  }
  stillUntold(place: string): string | null {
    if (!this.o.sudden) return null;
    const t = this.map<unknown>(UNTOLD_KEY)[place];
    return typeof t === 'string' ? t : this.tabUntold(place);
  }

  /**
   * The user was told about this backup (its changes aren't in its file – #66): startup leaves it for the Hub
   * until it changes. An unknown time (0) is never recorded (told again). False = not stored (told again – safe).
   */
  tell(id: string, at: number): boolean {
    if (!this.o.storage || !ID_RE.test(id) || !(at > 0)) return false;
    const m = this.toldMap();
    m[id] = at;
    return this.put(TOLD_KEY, JSON.stringify(m));
  }

  /** Was the user told about this backup as it is (the same `at`)? */
  isTold(id: string, at: number): boolean {
    return at > 0 && this.toldMap()[id] === at;
  }

  private async doStart(abandoned: boolean, only?: string): Promise<Taken | null> {
    // As before: the single key – but never in a further window of the desktop app (D-161): that key is the
    // first window's, live (it writes into it as two tabs without locks do).
    if (!this.supported) return abandoned ? this.single() : null;
    await this.recoverAll();
    // The first window of a start (#369): which windows the last run ended with – before this window marks itself.
    if (abandoned && this.o.track) await this.readLastRun();
    // A reload: this tab's own backup. The page before may still hold its lock for a moment; a
    // duplicated tab (the original holds it for good) gives up after the wait and gets a new id.
    let hint: string | null = null;
    /** This tab's own project needs the cloud (#668). */
    let ownBeyond: string | null = null;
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
      if (release) await this.recover(hint);
      const raw = release ? this.get(slotKey(hint)) : null;
      const data = parseBackup(raw);
      // A colleague's project of another account (signed out meanwhile, D-204): it waits for that account – this
      // window starts in a new backup.
      if (release && data && (this.foreign(describe(hint, data)) || this.beyond(describe(hint, data)))) {
        release();
        if (this.beyond(describe(hint, data))) ownBeyond = hint;
      } else if (release) {
        this.bind(hint, release, raw);
        this.o.began?.();
        if (data) {
          void this.cleanup();
          const full = await this.full(hint, data);
          const sure = this.sureOf(full);
          if (this.slot === hint) this.sure ??= sure;
          let settled = false;
          return {
            info: describe(hint, full),
            data: full,
            own: true,
            ...(data.logged ? { ended: true as const } : {}),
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
      // Web Locks refuse this window: the single key as before – what it holds is restored, never
      // overwritten unseen by the first write (#66).
      this.failed = true;
      const t = await this.single();
      // Changed lately and not by this tab before a reload: another window without locks may still write it.
      if (t && hint !== LEGACY_ID && recentLegacy(LEGACY_ID, t.info.at, this.clock())) return { ...t, own: false, foreign: true };
      return t;
    }
    // A reload of a window that continued in the old single key (no room for its copy – #103 – or a build
    // before it): its own work, recent or not. The page before may still hold the lock for a moment; a
    // duplicated tab (the original holds it for good) gives up after the wait.
    const legacy = hint === LEGACY_ID ? parseBackup(this.get(LEGACY_KEY)) : null;
    if (legacy && this.beyond(describe(LEGACY_ID, legacy))) ownBeyond = LEGACY_ID;
    else if (hint === LEGACY_ID) {
      const ctl = new AbortController();
      const t = setTimeout(() => ctl.abort(), this.o.reloadWaitMs ?? 1000);
      const waited = await this.hold(lockName.backup(LEGACY_ID), { signal: ctl.signal });
      clearTimeout(t);
      const own = waited ? await this.takeHeld(LEGACY_ID, waited) : null;
      if (own) {
        void this.cleanup();
        return { ...own, own: true };
      }
    }
    // The project this tab could not open before the reload (#656): tried again, never another one instead.
    const again = this.unopenedHint();
    if (!ownBeyond && again) {
      const d = parseBackup(this.get(slotKey(again)));
      if (d && this.beyond(describe(again, d))) ownBeyond = again;
    }
    if (ownBeyond) return this.leaveBeyond(ownBeyond);
    if (again) {
      const t = await this.takeFirst((await this.abandoned()).filter((e) => e.info.id === again && !e.info.elsewhere), true);
      if (t) {
        this.lastRun?.delete(again);
        return this.unpendWhenLeft({ ...t, own: true });
      }
    }
    // A window of the last run (#369): exactly its backup – also when its file is open in another window (the
    // same file in two windows, D-161); judged as at startup (#103, #66). No clean-up here: the backups of the
    // other windows of the last run wait for their windows.
    if (only) {
      if (!ID_RE.test(only) || only === LEGACY_ID) return null;
      const t = await this.takeFirst([{ info: { id: only } }], true);
      if (t) return this.unpendWhenLeft(t);
      this.unpend(only);
      return null;
    }
    // The old single key changed lately: its window may still run (#103) – the Hub shows it instead. A backup
    // the user was told about (its changes aren't in its file – #66) waits in the Hub too. The windows the last
    // run ended with known (#369): only those – a window the user closed before stays in the Hub.
    // This window is the one in front of them: it takes the one that was in front last (#629), else the best one.
    const last = this.lastRun;
    const rank = (id: string) => (this.lastFront.indexOf(id) + 1 || Infinity);
    const waiting = abandoned ? (await this.abandoned()).filter((e) => (!last || last.has(e.info.id)) && !e.info.elsewhere && !e.info.recent && !this.isTold(e.info.id, e.info.at)).sort((a, b) => (rank(a.info.id) === rank(b.info.id) ? 0 : rank(a.info.id) - rank(b.info.id))) : [];
    // The one worked on last (never one with older unsaved work, #668) needs the cloud: said, nothing else is opened instead.
    const front = [...waiting].sort((a, b) => (rank(a.info.id) === rank(b.info.id) ? b.info.at - a.info.at : rank(a.info.id) - rank(b.info.id)))[0];
    if (front && this.beyond(front.info)) return this.leaveBeyond(front.info.id);
    const taken = await this.takeFirst(waiting.filter((e) => !this.beyond(e.info)), true);
    // The backup this window started on is never restored in another window too – kept, declined or opened (#369).
    if (taken) {
      this.lastRun?.delete(taken.info.id);
      this.unpendWhenLeft(taken);
    }
    void this.cleanup();
    return taken;
  }

  /** The project worked on last needs the cloud (#668): its backup stays, marked for the next start as one not opened. */
  private leaveBeyond(id: string): null {
    this.cloudLast = true;
    this.unopened(id, true);
    void this.cleanup();
    return null;
  }

  /**
   * The first of these backups whose lock is free (taken `ifAvailable`: never two windows). `atStart`: the
   * old single key is judged again as read under its lock – an older tab may have written it since the list
   * was read (#103); so is a backup told about (#66 – another window may have told it meanwhile).
   */
  private async takeFirst(list: { info: Pick<BackupInfo, 'id'> }[], atStart = false): Promise<Taken | null> {
    for (const e of list) {
      const t = await this.take(e.info.id);
      // Its content is gone and it has no file: nothing to open – left for the Hub, the next one is tried.
      if (t && atStart && ((t.data.missing === 'gone' && !t.info.locKey) || recentLegacy(t.info.id, t.info.at, this.clock()) || this.isTold(t.info.id, t.info.at))) {
        t.abandon();
        continue;
      }
      if (t) return t;
    }
    return null;
  }

  /** Takes over an abandoned backup (Hub: „Obnovit“). Null = gone or taken by another window meanwhile. */
  async take(id: string): Promise<Taken | null> {
    if (!this.supported || !ID_RE.test(id) || id === this.slot || this.holding.has(id)) return null;
    const release = await this.hold(lockName.backup(id), { ifAvailable: true });
    return release ? this.takeHeld(id, release) : null;
  }

  private unopenedHint(): string | null {
    try {
      const id = this.o.session?.getItem(UNOPENED_KEY) ?? '';
      return ID_RE.test(id) ? id : null;
    } catch {
      return null;
    }
  }

  private setUnopenedHint(id: string) {
    try {
      if (id || this.unopenedHint()) this.o.session?.setItem(UNOPENED_KEY, id);
    } catch {
      /* unavailable */
    }
  }

  /**
   * The project of a backup could not be opened (#656): the Projects page offers it again, also when all of it is
   * saved. `atStart`: the next start (a reload, the desktop app) tries it again too – until this window backs up
   * another project.
   */
  unopened(id: string, atStart = false) {
    if (!ID_RE.test(id)) return;
    this.unopenedIds.add(id);
    this.leftIds.delete(id);
    if (!atStart || id === LEGACY_ID) return;
    this.again = id;
    this.setUnopenedHint(id);
    // After the window left it (its mark goes with that).
    this.leaving = this.leaving.then(() => {
      if (this.again === id && this.slot !== id) this.mark(id, 'p');
    });
  }

  /** The user opened another project while this one was being opened by the start (D-242): offered at once, saved or not. */
  leftOpening(id: string) {
    this.unopened(id);
    this.leftIds.add(id);
  }

  /** Another project is backed up in this window: the next start is that one's. */
  private giveUpUnopened(data: BackupData) {
    // The very project, opened another way: it could be opened.
    const loc = locKeyOf(data.loc);
    for (const x of loc ? this.unopenedIds : []) if (locKeyOf(parseBackup(this.get(slotKey(x)))?.loc) === loc) this.unopenedIds.delete(x);
    const id = this.again ?? this.unopenedHint();
    this.cloudLast = false;
    if (!id) return;
    this.again = null;
    this.setUnopenedHint('');
    // One only the version with the cloud opens waits for it (#668).
    const left = parseBackup(this.get(slotKey(id)));
    if (id !== this.slot && !(left && this.beyond(describe(id, left)))) this.unpend(id);
  }

  /** A backup whose lock this window has just taken: read under it; null (the lock let go) when there is nothing. */
  private async takeHeld(id: string, release: () => void): Promise<Taken | null> {
    await this.recover(id);
    // Read under the lock: what it holds now (an older version of the app may have written meanwhile).
    const raw = this.get(slotKey(id));
    const data = parseBackup(raw);
    if (!raw || !data || this.foreign(describe(id, data))) {
      release();
      return null;
    }
    this.holding.add(id);
    const full = await this.full(id, data);
    const sure = this.sureOf(full);
    let settled = false;
    const end = () => {
      if (settled) return false;
      settled = true;
      this.holding.delete(id);
      return true;
    };
    return {
      info: describe(id, full),
      data: full,
      own: false,
      adopt: () => {
        if (!end()) return;
        this.unopenedIds.delete(id);
        this.adopt(id, release, raw);
        if (id !== LEGACY_ID && this.slot === id) this.sure = sure;
        this.o.changed?.();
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
    this.parting++;
    this.chain = this.chain.then(async () => {
      // Another backup taken over meanwhile: this window continues in that one.
      if (epoch !== this.epoch) return;
      const release = this.releaseSlot;
      const id = this.slot;
      if (await this.fresh(epoch)) release?.();
      else if (id && epoch === this.epoch) this.failed = true;
    }).finally(() => void this.parting--);
    this.leaving = Promise.all([this.leaving, this.chain.catch(() => undefined)]);
  }

  /**
   * This window continues in the backup it took over. Its previous backup goes only when it was a saved
   * file's (a project without a file, unsaved changes or the old single key stay – abandoned, never lost).
   */
  private adopt(id: string, release: () => void, raw: string) {
    if (id === LEGACY_ID) return this.adoptLegacy(release, raw);
    this.epoch++;
    this.continueIn(id, release, raw);
  }

  private continueIn(id: string, release: () => void, raw: string) {
    const old = this.slot;
    const oldRelease = this.releaseSlot;
    if (old && old !== id) {
      const prev = parseBackup(this.get(slotKey(old)));
      const p = prev && describe(old, prev);
      if (old !== LEGACY_ID && (!p || (p.locKey && !p.unsaved))) this.forget(slotKey(old));
    }
    this.bind(id, release, raw);
    oldRelease?.();
  }

  /**
   * The old single key taken over (#103): it isn't continued in – an older version of the app or a window
   * without locks may still write it. What was read under its lock is copied byte for byte into a key of this
   * window right away (queued before any write of the restored project), and the old key is removed only when
   * it still holds exactly that. No new key or no room for the copy: the window continues in the old key as
   * before (never no backup).
   */
  private adoptLegacy(release: () => void, raw: string) {
    const epoch = ++this.epoch; // writes queued before belong to the previous project (#68)
    this.holding.add(LEGACY_ID);
    let handed = false; // the old key's lock became this window's own (the fallback)
    const task = async () => {
      if (epoch !== this.epoch) return; // another backup taken over first: the old key stays as it was
      const cur = this.slot;
      // Startup: this window's new key holds nothing yet – the copy goes there (its lock is held already).
      const reuse = !!cur && cur !== LEGACY_ID && this.get(slotKey(cur)) === null;
      const next = reuse ? null : await this.newSlot(epoch);
      if (epoch !== this.epoch) return void next?.release();
      const target = reuse ? cur! : next?.id;
      // Synchronous from here: nothing of this window interleaves.
      if (!target || !this.put(slotKey(target), raw)) {
        next?.release();
        this.holding.delete(LEGACY_ID);
        handed = true; // set first: the lock is the window's own from here, never released by `finally`
        this.continueIn(LEGACY_ID, release, raw);
        return;
      }
      // An older tab wrote meanwhile: that is its own – it stays.
      if (this.get(LEGACY_KEY) === raw) this.remove(LEGACY_KEY);
      if (reuse) this.last = raw;
      else this.continueIn(next!.id, next!.release, raw);
    };
    this.chain = this.chain
      .then(task)
      .catch(() => undefined)
      .finally(() => {
        this.holding.delete(LEGACY_ID);
        if (!handed) release();
      });
  }

  /**
   * The colleague's project shown is closed because its account signed out (D-204) – or a project whose file is gone gives
   * way to another one (#841, `null`): its last state is written into
   * this window's backup, which stays for that account (abandoned – startup, the Hub), and the window continues in
   * a new one. Writes queued before are dropped (older). Not 'ok' = not stored there ('off' without Web Locks:
   * the single key is the next project's; a copy kept aside is 'ok'). `null`: nothing is written, the backup
   * stays as it is.
   */
  keepAndLeave(content: BackupData | null | Promise<BackupData>): Promise<WriteResult> {
    const epoch = ++this.epoch;
    this.parting++;
    const run = this.chain.then(async (): Promise<WriteResult> => {
      // Another backup taken over meanwhile: this window writes into that one now.
      const data = await content;
      if (data?.owner && !this.supported && !data.guestPid && (await this.o.keepAside?.({ ...data, owner: data.owner }).catch(() => false))) {
        // The single key's older state of the same work isn't needed any more.
        const old = parseBackup(this.get(LEGACY_KEY));
        if (old?.owner === data.owner && old.backupId === data.backupId) this.forget(LEGACY_KEY);
        return 'ok';
      }
      if (epoch !== this.epoch || !this.supported || !this.slot) return 'off';
      const r = data ? await this.doWrite(data, epoch, ++this.order) : 'ok';
      if (epoch !== this.epoch) return r;
      const release = this.releaseSlot;
      const id = this.slot;
      if (await this.fresh(epoch)) {
        release?.();
        void this.cleanup();
      } else if (id && epoch === this.epoch) this.failed = true;
      return r;
    }).finally(() => void this.parting--);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Queued backup work done (tests). */
  settled(): Promise<void> {
    return this.chain.then(() => this.sparing?.done);
  }

  /**
   * Stores this window's backup. 'quota' = it didn't fit even after removing superseded backups (the
   * previous one stays); 'off' = no storage, or not started yet.
   */
  write(data: BackupData): Promise<WriteResult> {
    // Queued before the window took over another backup (or left its own): never written there (#68).
    const epoch = this.epoch;
    const n = ++this.order;
    const run = this.chain.then(async () => {
      if (epoch !== this.epoch || n < this.nowOrder) return 'off' as const;
      const r = await this.doWrite(data, epoch, n);
      if (r === 'ok') this.giveUpUnopened(data);
      const spare = this.spare;
      this.spare = null;
      // Not a part of this write: who asked for it doesn't wait.
      if (r === 'ok' && spare && !(this.sparing?.epoch === epoch && this.sparing.whose === whose(spare.place))) {
        const now = { whose: whose(spare.place), epoch, done: this.putSpare(spare, () => epoch === this.epoch).catch(() => undefined) };
        this.sparing = now;
        void now.done.then(() => void (this.sparing === now && (this.sparing = null)));
      }
      return r;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** The writes asked for so far; `nowOrder`: the last one of `writeNow` – an older one never comes over it. */
  private order = 0;
  /** The window is about to leave its backup as it is and continue in another one: nothing is written into it. */
  private parting = 0;
  private nowOrder = 0;

  /**
   * Stores this window's backup in this very step (the tab is being hidden or closed, #720) – nothing after it may run.
   * 'ok' = it is on the device. 'storing' = a big project's (#652): asked for and named by the backup already, `done`
   * says whether it got there (also beside an 'ok': the backup names it from then on). 'off' = can't be told without
   * waiting (`write` is for that).
   */
  writeNow(data: BackupData): { r: 'ok'; done?: Promise<boolean> } | { r: 'off' } | { r: 'storing'; done: Promise<boolean> } {
    if (!this.o.storage || this.parting) return { r: 'off' };
    let key = LEGACY_KEY;
    if (this.supported) {
      if (!this.slot) return { r: 'off' };
      key = slotKey(this.slot);
      const cur = this.get(key);
      if (cur !== null && cur !== this.last) return { r: 'off' }; // someone else's: a new backup first
    } else if (this.othersWork()) return { r: 'off' };
    const n = ++this.order;
    const written = () => {
      this.nowOrder = n;
      if (this.supported) return;
      this.singleOwn = true;
      this.unread = null;
      if (this.failed) this.hint(LEGACY_ID);
    };
    const { project, ...place } = data;
    const { content, json } = textsOf(data);
    if (json.length <= LOCAL_ROOM && this.replace(key, json)) {
      this.noteStored(data, json, n);
      written();
      this.giveUpUnopened(data);
      return { r: 'ok' };
    }
    const title = titleOf(project, place.name);
    const before = this.get(key);
    const put = this.o.big?.putNow?.(`${BIG_PREFIX}${this.clock().toString(36)}-${idOf(key)}-`, content, { ...place, title }, this.clock()) ?? null;
    const next = put ? { next: [put.key] } : {};
    const plain = put ? JSON.stringify({ big: put.key, title, ...place }) : '';
    /** The row asked for is there: the backup names only it, unless a later state took over. */
    const took = (now: string, snap: unknown): boolean => {
      const cur = this.get(key);
      if (cur !== now || !this.put(key, plain)) {
        if (cur === now && parseBackup(now)?.cut !== undefined) {
          this.dropUnnamed(key);
          this.unnamed = { key, row: put!.key }; // (`cutOff` finds it)
          return true;
        }
        if (!rowsOf(cur).includes(put!.key)) this.dropRow(put!.key);
        return false;
      }
      // (The window may be in another backup by now.)
      if (key === (this.supported && this.slot ? slotKey(this.slot) : LEGACY_KEY)) {
        this.last = plain;
        this.sure = snap === undefined ? null : { row: put!.key, whose: whose(data), snap };
        // (The journal may say more already, or of another project: then it is told from the row by who asked.)
        this.letGo(rowsOf(now).filter((row) => row !== put!.key));
        this.noteStored(data, plain, n);
      } else for (const row of rowsOf(now)) if (row !== put!.key) this.dropRow(row);
      this.dropUnnamed(key);
      return true;
    };
    // The last row surely stored and what changed since (#759): nothing depends on the new row getting there.
    const sure = this.sureFor(key, data);
    if (sure) {
      // (Nothing changed: said so – without it the row would be taken for an older state.)
      const patch = changeOf(sure.snap, project) ?? ([1, {}] satisfies Change);
      const now = JSON.stringify({ big: sure.row, title, patch, ...place, ...next });
      if (now.length <= LOCAL_ROOM && this.replace(key, now)) {
        this.noteStored(data, now, n);
        written();
        this.giveUpUnopened(data);
        return { r: 'ok', ...(put ? { done: put.stored.then((ok) => ok && took(now, applyChange(sure.snap, patch))) } : {}) };
      }
    }
    const had = parseBackup(before);
    const same = !!had && whose(had) === whose(data);
    // Not even its name fits: said in fewer characters than there were that something is missing.
    const short = () => {
      const at = same && this.o.sudden ? before!.lastIndexOf(',"at":') : -1;
      const now = at < 0 ? null : before!.slice(0, at) + before!.slice(at).replace(/^,"at":\d+,"(pending|cut)":(true|false|[01])/, `,"at":${place.at},"cut":${place.pending ? 1 : 0}`);
      return now !== before && now !== null && this.put(key, now) ? now : null;
    };
    if (!put) {
      const now = this.o.sudden && (place.pending || !locKeyOf(place.loc)) ? short() : null;
      if (now) this.last = now;
      return { r: 'off' };
    }
    const snap = this.o.sudden ? snapshot(project) : undefined;
    // Work in it that may be nowhere else stays, whole or in its row, until the new content is stored: beside it only
    // the rows asked for are named, the newest first (`full` reads them, #720).
    const work = !!had && hasContent(had) && (describe('x', had).unsaved || !locKeyOf(had.loc));
    let now = plain;
    if (work) {
      const { next: _n, cut: _c, logged: _l, ...kept } = had;
      now = JSON.stringify({ ...kept, ...(kept.patch ? { behind: 1 } : {}), next: [put.key, ...nextOf(before)].slice(0, NEXT_MAX) });
    } else if (this.o.sudden && locKeyOf(place.loc)) {
      // Only its place is sure: a row that doesn't get there is told as missing, never passed over.
      now = JSON.stringify({ big: null, ...(sure ? { from: sure.row } : {}), title, ...place, next: [put.key, ...(same ? nextOf(before) : [])].slice(0, NEXT_MAX) });
    }
    if (!this.put(key, now)) {
      const cut = short();
      if (!work && cut === null) {
        void put.stored.then(() => this.dropRow(put.key));
        return { r: 'off' };
      }
      now = cut ?? before!; // (no room even for the name)
    }
    this.last = now;
    if (this.sure && !rowsOf(now).includes(this.sure.row)) this.sure = null;
    written();
    const done = put.stored.then((ok) => {
      if (ok) return took(now, snap);
      // Not there: the backup says again what it said before. (A page that ends hears this too, #759: there it goes on saying what is missing.)
      if (this.o.sudden || this.get(key) !== now) return false;
      if (before !== null && this.put(key, before)) this.last = before;
      else if (before === null) {
        this.remove(key);
        this.last = null;
      }
      return false;
    });
    return { r: 'storing', done };
  }

  /** A saved project's content in a row of its own, named beside its place (#759): the changes made from now on are told from it. */
  private async putSpare(s: NonNullable<WindowBackups['spare']>, still: () => boolean) {
    const cur = this.get(s.key);
    const own = parseBackup(cur);
    if (!still() || cur !== this.last || !this.o.big || own?.big !== null || whose(own) !== whose(s.place)) return;
    const row = await this.o.big.put(`${BIG_PREFIX}${this.clock().toString(36)}-${idOf(s.key)}-`, s.content, { ...s.place, title: s.title }, this.clock(), true).catch(() => null);
    if (!row) return void (this.noSpare = whose(s.place));
    const now = this.get(s.key);
    const d = still() && now === this.last ? parseBackup(now) : null;
    // (Something was written meanwhile: it has a row of its own.)
    if (d?.big !== null || d.next || d.cut !== undefined || whose(d) !== whose(s.place)) return this.dropRow(row);
    const { big: _big, from: _from, ...rest } = d;
    if (!this.replace(s.key, JSON.stringify({ big: null, from: row, ...rest }))) {
      this.noSpare = whose(s.place);
      return this.dropRow(row);
    }
    this.sure = { row, whose: whose(s.place), snap: s.snap };
  }

  /** The single key holds another account's work that must be moved aside first (D-204). */
  private othersWork(): BackupData | null {
    const old = this.o.account || this.unread !== null ? parseBackup(this.get(LEGACY_KEY)) : null;
    const unread = !!old && this.unread !== null && rowsOf(this.get(LEGACY_KEY)).join() === this.unread;
    return old && (unread || (old.owner && !old.guestPid && (!this.singleOwn || this.foreign(describe(LEGACY_ID, old))))) ? old : null;
  }

  private async doWrite(data: BackupData, epoch: number, n: number): Promise<WriteResult> {
    if (!this.o.storage) return 'off';
    const current = () => epoch === this.epoch && n >= this.nowOrder;
    // Taken at once: the project may change while something is waited for.
    const texts = textsOf(data);
    const { json } = texts;
    const { project, ...place } = data;
    const long = !!this.o.big && json.length > LOCAL_ROOM;
    const content = long ? texts.content : null;
    const title = titleOf(project, place.name);
    this.spare = null;
    const known = this.o.sudden && long ? this.sureFor(this.supported ? slotKey(this.slot ?? '') : LEGACY_KEY, data) : null;
    // The row serves until too much has changed since: a saved project's beside its place, else with the changes (#825).
    const change = known && (changeOf(known.snap, project) ?? ([1, {}] satisfies Change));
    const few = !!change && !atLeast(change, PATCH_ROOM);
    const enough = few && !place.pending && !place.dirty && !!locKeyOf(place.loc);
    const since = few && !enough ? JSON.stringify({ big: known!.row, title, patch: change, ...place }) : null;
    const snap = this.o.sudden && long && !few ? snapshot(project) : undefined;
    if (!this.supported) {
      // Work of another account in the single key that is nowhere else (D-204; also of this one, signed in only after
      // the start, when it could not be offered): moved among its copies, never replaced – with no room there this backup isn't written.
      const old = this.othersWork();
      if (old) {
        const whole = await this.full(LEGACY_ID, old);
        if (!whole.project && whole.missing !== 'gone') return 'quota';
        if (whole.project && !(await this.o.keepAside?.({ ...whole, owner: whole.owner ?? null }).catch(() => false))) return 'quota';
        this.unread = null;
        if (!current()) return 'off';
      }
      const r = since !== null && this.sure === known && this.replace(LEGACY_KEY, since) ? 'ok' : await this.store(LEGACY_KEY, json, place, content, title, () => current() && !this.supported, snap, enough);
      if (r !== 'ok') return r;
      this.singleOwn = true;
      this.unread = null; // (another window took the one not read away: this is the window's own)
      // Web Locks refuse this window: after a reload the single key is told as its own, not another window's (#66).
      if (this.failed) this.hint(LEGACY_ID);
      return 'ok';
    }
    if (!this.slot) return 'off';
    const slot = this.slot;
    // Someone else wrote into this window's key (an older version of the app, a second process without
    // shared locks): that content is theirs – this window moves to a new backup.
    const cur = this.get(slotKey(this.slot));
    if (cur !== null && cur !== this.last) {
      const oldRelease = this.releaseSlot;
      if (!(await this.fresh(epoch))) return 'off';
      oldRelease?.();
    }
    const key = slotKey(this.slot!);
    // The window took over another backup meanwhile: this content belonged to the previous one (the next write
    // goes to the new key).
    const still = () => slotKey(this.slot!) === key && current();
    // (Nothing was waited for: the project is as it was taken.)
    const noted = !long && slot === this.slot && (this.last === null || this.last.startsWith('{"project":'));
    if (!long && slot === this.slot) {
      // (Not a project that has no room in localStorage: stored in its row, and the journal says so.)
      if (noted) void this.note(data, null, n);
      // A long one is stored in a step of its own (#825).
      await breathOver(json);
      if (!still()) return 'off';
    }
    const r = since !== null && this.sure === known && this.replace(key, since) ? 'ok' : await this.store(key, json, place, content, title, still, snap, enough);
    if (r !== 'ok' || !still() || this.last === null) return r;
    if (this.last !== json) this.noteStored(data, this.last, n);
    else {
      this.over = data.at ?? 0;
      // Whole again after a row, which is gone now: the journal still names it.
      if (!noted) {
        await breathOver(json);
        if (still()) void this.note(data, null, n);
      }
    }
    return r;
  }

  /**
   * Stores a backup under `key`: whole; not fitting (`content` = longer than localStorage), a saved project's
   * place only, otherwise its content in the database and the place with the row's key (#652). `still`: the key
   * is this window's own yet (asked after every wait). `snap`: the content as taken; `enough`: the row named beside
   * the place still serves (#759).
   */
  private async store(key: string, json: string, place: Omit<BackupData, 'project'>, content: string | null, title: string, still: () => boolean, snap?: unknown, enough = false): Promise<WriteResult> {
    if (content === null) {
      if (this.replace(key, json)) return 'ok';
      await this.cleanup();
      if (!still()) return 'off';
      if (this.replace(key, json)) return 'ok';
    }
    // Read back from what was taken (never the project as it is by now).
    const read = content === null ? (JSON.parse(json) as BackupData).project : undefined;
    const project = content ?? JSON.stringify(read);
    const own = { ...place, project: undefined };
    const from = () => (this.sureFor(key, own)?.row ?? null);
    const stub = (big: string | null) => JSON.stringify({ big, ...(big === null && from() ? { from: from()! } : {}), title, ...place });
    const loc = locKeyOf(place.loc);
    const before = parseBackup(this.get(key));
    const saved = (d: BackupData | null) => !!d && !!locKeyOf(d.loc) && !describe('x', d).unsaved;
    // A saved project's older backup never stays as this window's instead (its file has everything).
    const putPlace = () => {
      if (this.replace(key, stub(null))) return true;
      if (!saved(before)) return false;
      this.forget(key);
      this.last = null;
      return this.replace(key, stub(null));
    };
    const taken = this.o.sudden ? (snap ?? read ?? (enough ? undefined : JSON.parse(project))) : undefined;
    if (loc && !place.pending && !place.dirty) {
      if (!putPlace()) return 'quota';
      if (taken !== undefined && !enough && this.noSpare !== whose(own) && this.o.big) this.spare = { key, place: own, title, content: project, snap: taken };
      return 'ok';
    }
    // Another project was here: from now on the window's project is this one, whatever happens to its content.
    if (loc && (!before || locKeyOf(before.loc) !== loc)) putPlace();
    const run = (async (): Promise<WriteResult> => {
      const row = (await this.o.big?.put(`${BIG_PREFIX}${this.clock().toString(36)}-${idOf(key)}-`, project, { ...place, title }, this.clock()).catch(() => null)) ?? null;
      if (row && still() && this.replace(key, stub(row))) {
        this.sure = taken === undefined ? null : { row, whose: whose(own), snap: taken };
        this.noSpare = null;
        return 'ok';
      }
      if (row) this.dropRow(row);
      if (!still()) return 'off';
      const now = parseBackup(this.get(key));
      // Its content isn't kept: an older state of this project stays; another, saved project's backup goes.
      if (loc) {
        if (!now || !mayHave(now)) putPlace();
      } else if (saved(now)) {
        this.forget(key);
        this.last = null;
      }
      return 'quota';
    })();
    this.storing = run;
    try {
      return await run;
    } finally {
      if (this.storing === run) this.storing = null;
    }
  }

  /**
   * A project file (`local:<path>` / `drive:<id>`) open in another running window of this device (#507): its
   * backup is held by that window, or it holds the project's edit lock (D-071). A local file is matched however
   * its path is written (letter case, separators – as its locks are). null = can't be told (no Web Locks, or
   * the browser didn't say which locks are held).
   */
  async openElsewhere(locKey: string): Promise<boolean | null> {
    if (!this.supported) return null;
    const { open, ok } = await this.openFiles(this.all());
    if (!ok) return null;
    return [...open].some((k) => sameProject(k, locKey));
  }

  /**
   * Another backup on the device says it has unsaved changes of this project (`projectKeyOf`, #739). Told at once from
   * what is stored: a project without one is opened with nothing asked and nothing waited for. `own`: this window's too
   * (its start has not decided about it yet).
   */
  speaks(key: string, own = false): boolean {
    if (this.recovering && !own) return true; // (can't be told yet: `waiting` asks again)
    const flags = key.startsWith('shared:') ? ['"unsent":true', '"next":[', '"cut":'] : ['"pending":true', '"cut":1'];
    const has = (id: string, raw: string | null) => {
      if (!raw || (!own && id === this.slot) || !flags.some((f) => raw.includes(f))) return false; // (parsed only when it may be one)
      const d = parseBackup(raw);
      return !!d && waitsFor(d, key);
    };
    return has(LEGACY_ID, this.get(LEGACY_KEY)) || Object.entries(this.marked(SLOT_PREFIX)).some(([id, raw]) => has(id, raw));
  }

  /**
   * The newest abandoned backup with unsaved changes of the project just opened (#739), under its lock (`adopt` /
   * `abandon` it): never a running window's, never two windows the same one. The older ones stay on the start page –
   * also when the newest was taken by another window meanwhile. `mine`: may this account have it. `look`: only read, not
   * taken – the window can't put anything into the project, it never stands in the way of the one that can.
   */
  async waiting(key: string, mine: (d: BackupData) => boolean, look = false): Promise<Taken | null> {
    if (!this.supported || !this.speaks(key)) return null;
    await this.recovering;
    if (!this.speaks(key)) return null;
    await this.leaving;
    await this.recoverAll();
    // Its changes reached the file after its window was gone (#706): not told as missing in it.
    if (key.startsWith('drive:')) await this.noteSent(key.slice('drive:'.length));
    const ok = (d: BackupData, i: BackupInfo) => waitsFor(d, key) && mine(d) && !this.foreign(i) && !this.beyond(i);
    const found = (await this.abandoned()).filter((x) => ok(x.data, x.info) && !x.info.recent).sort((a, b) => b.info.at - a.info.at);
    if (look) {
      for (const { info, data: d } of found) {
        const data = await this.full(info.id, d);
        // (A colleague's: whether anything was left unsent may be told only by the row.)
        if (key.startsWith('shared:') && !data.unsent && data.missing !== 'unread') continue;
        return { info: describe(info.id, data), data, own: false, adopt: () => undefined, abandon: () => undefined };
      }
      return null;
    }
    const e = found[0];
    let t: Taken | null = null;
    // (Held for a moment: another window's Projects page learning that its window ended, #731.)
    for (let i = 0; e && !t && i < 10; i++) {
      if (i) await new Promise((r) => setTimeout(r, 50));
      t = await this.take(e.info.id);
    }
    // (Its content may come from a row with a later time than the backup's own, #720: what is stored under the key tells.)
    if (!e || !t || (ok(t.data, t.info) && this.get(slotKey(e.info.id)) === e.raw)) return t;
    t.abandon(); // written meanwhile
    return null;
  }

  /**
   * The abandoned backups for the Hub (none without Web Locks): work that isn't anywhere else – a project
   * without a file, or unsaved changes. A saved file's backup only reopens the last project at startup (the
   * old single key changed lately excepted: startup leaves it, the Hub shows it – #103). Also a project this
   * window could not open (#656) – a Drive project's only to its account, and not once it is open here.
   * `judge` false (#706 – the user just chose one of them): all of them as they are, also one whose changes were sent meanwhile.
   */
  async list(judge = true): Promise<BackupInfo[]> {
    if (!this.supported) return [];
    await this.leaving;
    await this.recoverAll();
    if (judge) await this.noteSent();
    await this.leaving;
    // One left while it was being opened (D-242) isn't open here, though its lock may still be held for a moment.
    const own = this.slot ? parseBackup(this.get(slotKey(this.slot)))?.loc : undefined;
    const leftHere = (i: BackupInfo) => this.leftIds.has(i.id) && i.here && i.locKey !== locKeyOf(own);
    const again = (e: { info: BackupInfo; data: BackupData }) =>
      this.unopenedIds.has(e.info.id) && !e.info.here && !this.beyond(e.info) && !(e.info.kind === 'drive' && !!this.o.account && typeof e.data.uid === 'string' && e.data.uid !== this.o.account());
    // The old single key changed lately isn't taken over at startup (#103): shown even as a saved file's.
    return (await this.abandoned())
      .map((e) => (leftHere(e.info) ? { ...e, info: { ...e.info, here: false } } : e))
      .map((e) => (again(e) ? { ...e.info, unopened: true as const, ...(this.leftIds.has(e.info.id) ? { left: true as const } : {}) } : e.info))
      .filter((i) => (!judge || !i.locKey || i.unsaved || i.recent || i.unopened) && !this.foreign(i));
  }

  /**
   * Drive projects whose changes reached their file after their window was gone (#706): their backups say so from now on, for
   * every window. Only the mark changes, under the backup's lock, and only on what was judged. `only`: that file's.
   */
  async noteSent(only?: string): Promise<void> {
    const { inFile, account } = this.o;
    const uid = account?.();
    if (!inFile || !uid || !this.supported) return;
    // Told after every save: nothing is parsed when no other backup speaks of the file.
    if (only !== undefined && !Object.entries(this.marked(SLOT_PREFIX)).some(([id, raw]) => id !== this.slot && raw.includes(JSON.stringify(only)))) return;
    let n = 0;
    for (const { info, raw, data } of await this.abandoned()) {
      if (info.kind !== 'drive' || !info.unsaved || info.id === LEGACY_ID || data.uid !== uid) continue;
      // Waiting for its window to be restored (#369): that one takes it.
      if (this.get(OPEN_PREFIX + info.id) === 'p') continue;
      const fileId = data.loc!.fileId as string;
      if (only !== undefined && fileId !== only) continue;
      if (!(await inFile(uid, fileId, info.at, async () => {
        const whole = await this.full(info.id, data);
        return whole.older ? null : whole.project; // the last state is missing: never taken for sent
      }).catch(() => false))) continue;
      const release = await this.hold(lockName.backup(info.id), { ifAvailable: true });
      if (!release) continue;
      const key = slotKey(info.id);
      if (this.get(key) === raw && this.put(key, JSON.stringify({ ...data, pending: false, dirty: false }))) n++;
      release();
    }
    if (n) this.o.changed?.();
  }

  /**
   * The project at `key` was opened from its file: a backup kept because that project's file was gone from another place
   * (#841 – its folder was renamed) goes, when `has` finds all of it in the file. Not surely all of it: it stays.
   */
  async dropGone(key: string, has: (d: BackupData) => boolean): Promise<void> {
    if (!this.supported) return;
    await this.chain; // (this window may be just leaving it)
    if (!Object.values(this.marked(SLOT_PREFIX)).some((raw) => raw.includes('"gone":true'))) return;
    await this.leaving;
    for (const { info, data } of await this.abandoned()) {
      if (!info.gone || sameProject(info.locKey, key)) continue; // (of this very place: `waiting`)
      const d = await this.full(info.id, data);
      if (d.project && !d.older && has(d)) await this.discard(info.id, info.at);
    }
  }

  /** `read` with the content of a big project from the database (#652). */
  async readFull(id: string): Promise<BackupData | null> {
    const d = this.read(id);
    return d && this.full(id, d);
  }

  /** An abandoned backup's content (Hub: „Stáhnout“); the backup stays. */
  read(id: string): BackupData | null {
    const d = ID_RE.test(id) ? parseBackup(this.get(slotKey(id))) : null;
    return d && !this.foreign(describe(id, d)) ? d : null;
  }

  /**
   * Removes an abandoned backup (Hub: „Zahodit“, confirmed). 'changed' = a window has it now, it isn't what
   * the user saw any more (`at` – another window took it over and wrote meanwhile) or it can't be read (never
   * removed); 'elsewhere' = its file is open in another running window now (#67 – the Hub's card may be
   * older); 'recent' = the old single key changed lately – a window without locks may still write it (#103).
   * Decided under the backup's lock (its own lock not counted as a running window).
   */
  async discard(id: string, at?: number): Promise<BackupDiscard> {
    if (!this.supported || !ID_RE.test(id) || id === this.slot || this.holding.has(id)) return 'changed';
    const release = await this.hold(lockName.backup(id), { ifAvailable: true });
    if (!release) return 'changed';
    try {
      await this.recover(id);
      const raw = this.get(slotKey(id));
      if (raw === null) {
        this.unlog(slotKey(id));
        return 'done'; // gone already
      }
      const cur = parseBackup(raw);
      if (!cur) return 'changed';
      const info = describe(id, cur);
      if (this.foreign(info)) return 'changed'; // another account's (D-204)
      // Before the `at` check: the more telling reason (an older tab wrote just now).
      if (recentLegacy(id, info.at, this.clock())) return 'recent';
      if (at !== undefined && info.at !== at) return 'changed';
      if (info.locKey && (await this.openFiles(this.all(), id)).open.has(info.locKey)) return 'elsewhere';
      this.forget(slotKey(id));
      this.unpend(id);
      this.o.changed?.();
      return 'done';
    } finally {
      release();
    }
  }

  /** Removes superseded abandoned backups (each under its own lock). How many were removed. */
  async cleanup(): Promise<number> {
    if (!this.supported) {
      void this.sweep();
      return 0;
    }
    const all = this.all();
    const { backups: alive } = await this.held();
    const infos = all.map((e) => e.info);
    let n = 0;
    for (const { info: e, data } of all) {
      if (alive.has(e.id) || e.id === this.slot || this.holding.has(e.id) || this.get(OPEN_PREFIX + e.id) !== null || !(superseded(e, infos) || supersededGuest(data, e.at, all))) continue;
      const release = await this.hold(lockName.backup(e.id), { ifAvailable: true });
      if (!release) continue;
      await this.recover(e.id);
      // Still what was judged (another window may have taken it over and written meanwhile; its journal may say more).
      const now = parseBackup(this.get(slotKey(e.id)));
      if (now && !this.late && describe(e.id, now).at === e.at) {
        this.forget(slotKey(e.id));
        n++;
      }
      release();
    }
    this.pruneTold();
    void this.sweep();
    return n;
  }

  /** Told entries of backups that are gone or changed since (#66) are dropped. */
  private pruneTold() {
    const m = this.toldMap();
    const ids = Object.keys(m);
    if (!ids.length) return;
    const keep: Record<string, number> = {};
    for (const id of ids) {
      const d = ID_RE.test(id) ? parseBackup(this.get(slotKey(id))) : null;
      const at = d ? describe(id, d).at : 0;
      // (Told with the later time of a row its content comes from, #720.)
      if (d && (at === m[id] || (!!d.next?.length && at < m[id]))) keep[id] = m[id];
    }
    if (Object.keys(keep).length === ids.length) return;
    if (Object.keys(keep).length) this.put(TOLD_KEY, JSON.stringify(keep));
    else this.remove(TOLD_KEY);
  }
}
