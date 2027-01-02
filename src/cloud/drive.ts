/**
 * Google Drive storage (Drive API v3, scope drive.file).
 *
 * Layout on the user's Drive (same as on the local disk):
 *   AIDraft/<Project name>/<Project name>.aidraft.json
 * The project file is marked with appProperties { aidraft: 'project' }, its folder with
 * { aidraft: 'projectFolder' }. Older files directly in "AIDraft" (no own folder) still work. Whether the folder
 * above a file is the project's own is decided in one place, `ownFolder` (#737).
 *
 * Every request has a deadline (D-082): a stuck call never holds a project's lock or the outbox.
 */
import { DriveAuthError, driveToken, RefreshFailed, RefreshTimeout } from './auth';
import { sha256 as sha256Hex } from './sha256';
import { BIG_TEXT, utf8Of } from '../bigtext';
import { isTauri } from '../fileio';
import { currentAccount, onAccountChange } from '../local/db';
import { fromDrive } from '../neterror';
import { noteTrash, onTrashChange, TRASH_FIELDS, trashTurn, type FolderStays, type RestoreResult, type TrashFields } from './drivetrash';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,modifiedTime,appProperties,parents,version,headRevisionId';
export const PROJECT_EXT = '.aidraft.json';

/**
 * Deadlines: metadata (lists, versions, folders, renames); a content download until its answer starts,
 * then while it arrives: READ_IDLE_MS without data (a slow but moving download goes on).
 */
const META_MS = 30_000;
const READ_MS = 120_000;
const READ_IDLE_MS = 30_000;
/** Simple / multipart uploads accept at most 5 MB (Drive): above this only a resumable upload. */
export const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024;
/** Above this a resumable upload: an interrupted attempt goes on from what Drive received. */
export const RESUMABLE_FROM = 1024 * 1024;
/** Upload deadline by size: 60 s + 1 s per 25 kB (≥ 25 kB/s), at most 5 min (a resumable one goes on after it). */
export const uploadMs = (bytes: number, max = 300_000) => Math.min(max, 60_000 + Math.ceil(bytes / 25_000) * 1000);
const encode = (s: string) => new TextEncoder().encode(s);
/** A big project's bytes are made in steps (#825); the count of a small one without making them. */
const bytesIn = async (s: string) => (s.length > BIG_TEXT ? (await utf8Of(s)).length : utf8Bytes(s));

let timeScale = 1;
/** Test-only: every deadline multiplied by `f` (tests never wait 30 s). */
export function scaleDriveTimeouts(f: number) {
  timeScale = f;
}

export interface DriveFile {
  id: string;
  name: string;
  modifiedTime: string;
  appProperties?: Record<string, string>;
  parents?: string[];
  /** Drive's monotonically increasing file version (changes with every write). */
  version?: string;
  /** The revision holding the file's content (a rename or another change of metadata keeps it). */
  headRevisionId?: string;
}

/** Where a file on Drive is (#641, D-230): its version, the revision of its content, and what its last writers marked on it. */
export interface DriveState {
  version: string;
  rev?: string;
  /** When the file was changed last (ISO). */
  modified?: string;
  props: Record<string, string>;
}
/** A request about a project's file: what its answer says about the trash is noted (#731) – never a request more. */
async function notingTrash<T extends TrashFields>(id: string, ask: () => Promise<T>, sent = false): Promise<T> {
  const uid = currentAccount();
  const at = trashTurn();
  try {
    const r = await ask();
    noteTrash(uid, id, r, at, sent);
    // Still there with a folder: by now it may be „AIDraft“ itself.
    if (r.trashed && r.explicitlyTrashed === false) rootPromise = null;
    return r;
  } catch (e) {
    if (e instanceof DriveError && e.status === 404) noteTrash(uid, id, null, at);
    throw e;
  }
}

/** As driveFileVersion (one request, the same refusal above the cap), with the marks (D-230) and the trash (#731). */
export async function driveFileState(id: string): Promise<DriveState> {
  const r = await notingTrash(id, () =>
    gfetch(
      `${API}/files/${id}?fields=version,size,modifiedTime,headRevisionId,appProperties,${TRASH_FIELDS}`,
      {},
      json<{ version?: string; size?: string; modifiedTime?: string; headRevisionId?: string; appProperties?: Record<string, string> } & TrashFields>,
    ),
  );
  if (Number(r.size) > DRIVE_READ_MAX) throw new DriveTooLarge();
  return { version: String(r.version ?? ''), ...(r.headRevisionId ? { rev: r.headRevisionId } : {}), ...(r.modifiedTime ? { modified: r.modifiedTime } : {}), props: r.appProperties ?? {} };
}

/** Where a file's content is: its revision (a version alone also grows without a write). */
export const drivePlace = (s: { rev?: string; version: string }): string => s.rev || s.version;

/** An earlier content of a file Drive keeps (about 30 days, at most 100). */
export interface DriveRevision {
  id: string;
  size?: string;
  modifiedTime?: string;
}
/** The file's revisions. Their order says nothing about the order of writes (seen on the real Drive, D-230). */
export async function driveRevisions(id: string): Promise<DriveRevision[]> {
  const out: DriveRevision[] = [];
  let page = '';
  for (let i = 0; i < 10; i++) {
    const r = await gfetch(
      `${API}/files/${encodeURIComponent(id)}/revisions?pageSize=1000&fields=nextPageToken,revisions(id,size,modifiedTime)${page ? `&pageToken=${q(page)}` : ''}`,
      {},
      json<{ revisions?: DriveRevision[]; nextPageToken?: string }>,
    );
    if (Array.isArray(r.revisions)) out.push(...r.revisions.filter((x) => typeof x?.id === 'string'));
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  return out;
}
/** A revision's content (never past the cap, as every content read). */
export function readDriveRevision(id: string, rev: string): Promise<string> {
  return gfetch(`${API}/files/${encodeURIComponent(id)}/revisions/${encodeURIComponent(rev)}?alt=media`, {}, boundedText(DRIVE_READ_MAX), READ_MS, { idleMs: READ_IDLE_MS });
}

/**
 * Current version of a file on Drive (to detect changes made by another device); with it its size (the same request, #192): a file above the cap is refused here,
 * before a delivery downloads it – a download's own checks hold even without it.
 */
export async function driveFileVersion(id: string): Promise<string> {
  const r = await gfetch(`${API}/files/${id}?fields=version,size`, {}, json<{ version?: string; size?: string }>);
  if (Number(r.size) > DRIVE_READ_MAX) throw new DriveTooLarge();
  return String(r.version ?? '');
}

/**
 * A project is never downloaded or uploaded past this many bytes (#192, D-131): a file too large (or
 * planted) is never read whole into memory – the same cap as versions on Drive (#184, 4B).
 */
export let DRIVE_READ_MAX = 200 * 1024 * 1024;
/** From this size a Drive project's owner is told it nears the cap (#192, D-131: about 80 %). */
export let DRIVE_NEAR_MAX = 160 * 1024 * 1024;
/** Tests only: smaller caps (a test can't hold several 200 MB projects in memory). */
export function setDriveCapsForTests(read: number, near: number): void {
  DRIVE_READ_MAX = read;
  DRIVE_NEAR_MAX = near;
}
/** UTF-8 bytes of a string (as TextEncoder makes them), counted without encoding it (no copy of a large project). */
export function utf8Bytes(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

export async function readDriveContent(id: string, max = DRIVE_READ_MAX): Promise<string> {
  return gfetch(`${API}/files/${id}?alt=media`, {}, boundedText(max), READ_MS, { idleMs: READ_IDLE_MS });
}

/** Reads an answer's body; `tick` = some data arrived (an idle deadline starts again). */
type Read<T> = (r: Response, tick: () => void) => Promise<T>;
const json = <T>(r: Response) => r.json() as Promise<T>;
/**
 * The body as text, piece by piece (each piece is progress for an idle deadline), never past `max`
 * bytes: a size said above it is refused before reading, a body growing past it is cancelled (nothing
 * larger is ever held). Every content read from Drive goes through it (#192) – there is no unbounded one.
 */
const boundedText =
  (max: number): Read<string> =>
  async (r, tick) => {
    const said = Number(r.headers.get('content-length'));
    if (Number.isFinite(said) && said > max) {
      await r.body?.cancel().catch(() => undefined);
      throw new DriveTooLarge();
    }
    // An answer with content always has a body; none = never read whole unchecked (passing: tried again).
    if (!r.body) throw new DriveError('Google Disk neposlal obsah souboru.', 0);
    const reader = r.body.getReader();
    const dec = new TextDecoder();
    let out = '';
    let n = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      n += value.length;
      if (n > max) {
        await reader.cancel().catch(() => undefined);
        throw new DriveTooLarge();
      }
      out += dec.decode(value, { stream: true });
      tick();
    }
    return out + dec.decode();
  };
/** Answers whose body is not needed: the body is released (the Tauri HTTP plugin keeps it until read or cancelled). */
const nothing = async (r: Response) => void (await r.body?.cancel().catch(() => undefined));

interface GOpts {
  /** From the answer on, the deadline is this long without data (`read` reports progress). */
  idleMs?: number;
  /** Statuses besides 2xx handed to `read` (308 of a resumable upload's status). */
  accept?: (status: number) => boolean;
}

/**
 * The address of an upload session lets anybody go on with it: never in a message (the desktop's HTTP client
 * writes the address into its own), and so never in the outbox, the status bar or a log.
 */
const hideUpload = (m: string) => m.replace(/[a-z]+:\/\/[^\s"'<>()]*(?:\/upload\/drive\/|upload_id=)[^\s"'<>()]*/gi, 'Google Disk').replace(/upload_id(?:=|%3D)[^\s"'<>()&]*/gi, 'upload_id');
function withoutAddress(e: unknown): unknown {
  const m = e instanceof Error ? e.message : typeof e === 'string' ? e : '';
  const clean = hideUpload(m);
  if (clean === m) return e;
  // A new one: the stack of the old one has the message too.
  return Object.assign(new Error(clean), e instanceof Error ? { name: e.name } : {});
}

/**
 * One Drive request within `ms`: the token, the answer and reading its body (`read`) – a body that
 * stops arriving times out too. Late = DriveTimeout, also when a step ignores the abort signal.
 */
async function gfetch<T>(url: string, init: RequestInit, read: Read<T>, ms = META_MS, o: GOpts = {}): Promise<T> {
  const ctrl = new AbortController();
  let timedOut = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let fail!: (e: unknown) => void;
  const late = new Promise<never>((_, reject) => (fail = reject));
  late.catch(() => undefined);
  const arm = (t: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = t;
      ctrl.abort();
      fail(new DriveTimeout(t));
    }, t * timeScale);
  };
  arm(ms);
  const tick = o.idleMs ? () => arm(o.idleMs!) : () => undefined;
  const req = attempt(url, init, read, ctrl.signal, true, tick, o.accept);
  req.catch(() => undefined); // settles after the deadline: nobody waits for it any more
  try {
    return await Promise.race([req, late]);
  } catch (e) {
    // The HTTP plugin rejects an aborted request with Error('Request cancelled'), not AbortError.
    throw timedOut ? new DriveTimeout(timedOut) : fromDrive(withoutAddress(e));
  } finally {
    clearTimeout(timer);
  }
}

async function attempt<T>(
  url: string,
  init: RequestInit,
  read: Read<T>,
  signal: AbortSignal,
  retry: boolean,
  tick: () => void,
  accept?: (status: number) => boolean,
): Promise<T> {
  const uid = currentAccount();
  const token = await driveToken();
  // In Tauri the request goes through the HTTP plugin (no CORS, no webview cookies).
  const f = isTauri() ? (await import('@tauri-apps/plugin-http')).fetch : window.fetch.bind(window);
  const res = await f(url, { ...init, signal, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry) {
    await res.body?.cancel().catch(() => undefined);
    await driveToken(true, token);
    // Another account signed in meanwhile: this one's request never goes with its token.
    if (currentAccount() !== uid) throw new DriveAccountChanged();
    return attempt(url, init, read, signal, false, tick, accept);
  }
  if (!res.ok && !accept?.(res.status)) {
    let msg = `${res.status}`;
    let reason = '';
    try {
      const j = (await res.json()) as { error?: { message?: unknown; errors?: { reason?: unknown }[] } };
      if (typeof j.error?.message === 'string') msg = j.error.message;
      // Only plain identifiers (never shown, compared only); a full Drive wins wherever it is listed.
      const all = (Array.isArray(j.error?.errors) ? j.error.errors.slice(0, 10) : [])
        .map((x) => x?.reason)
        .filter((r): r is string => typeof r === 'string' && /^[A-Za-z]{1,64}$/.test(r));
      reason = all.includes(DRIVE_FULL_REASON) ? DRIVE_FULL_REASON : (all[0] ?? '');
    } catch {
      /* ignore */
    }
    // The account's storage is full (#185): said plainly – Drive's own message is English.
    if (reason === DRIVE_FULL_REASON) throw new DriveError(DRIVE_FULL_MSG, res.status, reason);
    throw new DriveError(`Google Disk: ${hideUpload(msg.slice(0, 500))}`, res.status, reason);
  }
  tick(); // the answer came: an idle deadline counts from now
  return read(res, tick);
}

/**
 * A failed Drive request; `status` is the HTTP status (404: the file doesn't exist; 0: no answer),
 * `reason` Drive's own reason of the refusal (`error.errors[0].reason`, e.g. storageQuotaExceeded), or ''.
 */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason = '',
  ) {
    super(message);
  }
}

/** Drive's reason when the account's storage is full (#185). */
export const DRIVE_FULL_REASON = 'storageQuotaExceeded';
/** The app's own reason: a file larger than it reads (#192). */
export const DRIVE_TOO_LARGE_REASON = 'aidraftTooLarge';
export const DRIVE_FULL_MSG =
  'Google Disk je plný – na účtu Google už není volné místo. Uvolněte místo na Disku (smažte nepotřebné soubory a vysypte koš) nebo projekt uložte jinam přes Soubor → Uložit jako.';
/** The write failed because the account's Drive storage is full – not a passing failure. */
export const isDriveFull = (e: unknown): e is DriveError => e instanceof DriveError && e.reason === DRIVE_FULL_REASON;
/**
 * Refusals that say nothing against what was sent (rate limits, a daily limit, a full Drive): the IDs
 * of an unfinished creation stay for the next attempt.
 */
const DRIVE_RATE_REASONS = ['rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'sharingRateLimitExceeded'];
/** Drive's limits on the number or depth of items: no new file or folder until the user tidies up. */
const DRIVE_ITEM_LIMIT_REASONS = new Set([
  'activeItemCreationLimitExceeded',
  'numChildrenInNonRootLimitExceeded',
  'myDriveHierarchyDepthLimitExceeded',
  'teamDriveFileLimitExceeded',
  'teamDriveHierarchyTooDeep',
]);
export const DRIVE_KEEP_IDS_REASONS = new Set([...DRIVE_RATE_REASONS, DRIVE_FULL_REASON, ...DRIVE_ITEM_LIMIT_REASONS]);

/**
 * Why Drive keeps refusing a write until the user acts (#185 follow-up): the account's Drive is full,
 * the file is gone (deleted, in the trash, no access), writing is denied (permissions, the app may not
 * change the file), a limit on items, or the request refused as invalid (400). Null = may go through later (rate limits, server
 * errors, timeouts, no answer) – tried again soon.
 */
export type DriveLasting = 'full' | 'gone' | 'denied' | 'limit' | 'invalid' | 'large';
export function driveLasting(e: unknown): DriveLasting | null {
  if (e instanceof DriveGone) return 'gone';
  if (!(e instanceof DriveError) || e instanceof DriveTimeout || e instanceof DriveAccountChanged) return null;
  // Larger than the app moves (#192): the same next time – never downloaded again and again. Its own
  // class, not the reason: a reason from a server never passes for it.
  if (e instanceof DriveTooLarge) return 'large';
  if (e.reason === DRIVE_FULL_REASON) return 'full';
  if (e.status === 404) return 'gone';
  if (e.status !== 400 && e.status !== 403) return null; // 401 (sign-in), 409, 429, 5xx, 0: passing
  if (DRIVE_RATE_REASONS.includes(e.reason)) return null;
  // No reason given (not Drive's JSON – a proxy, a firewall, a captive portal): passing – Drive itself
  // always names why it refuses.
  if (!e.reason) return null;
  if (DRIVE_ITEM_LIMIT_REASONS.has(e.reason)) return 'limit';
  // Another rate or quota reason than the ones known: passing (never told as a missing permission)
  if (/rate|quota/i.test(e.reason)) return null;
  return e.status === 400 ? 'invalid' : 'denied';
}

/**
 * Drive didn't answer in time; the request was cancelled (it may still have been carried out). Not a
 * "no connection" error: the message never matches isNetworkError (the outbox is not paused).
 */
/**
 * A project larger than the app moves to or from Drive (#192, D-131): a download is checked from its
 * size first and while it runs; an upload before anything is sent. Lasting: never tried in a loop.
 */
export class DriveTooLarge extends DriveError {
  constructor(upload = false) {
    super(
      upload
        ? 'Projekt je větší než 200 MB – na Google Disk se neukládá, aby se dal vždy znovu otevřít. Nic se neodeslalo, projekt zůstává v tomto zařízení. Uložte ho jako soubor (Soubor → Uložit jako), nebo ho zmenšete, třeba menšími obrázky.'
        : 'Projekt na Google Disku je větší než 200 MB – aplikace ho nestahuje, aby nezaplnila paměť zařízení. Nic se nezměnilo. Soubor si můžete stáhnout přímo z drive.google.com.',
      0,
      DRIVE_TOO_LARGE_REASON,
    );
  }
}

/** The file changed on Drive while its upload was interrupted (#654): nothing finished – its marks (D-230) are made again for what is there now. */
export class DriveMoved extends DriveError {
  constructor() {
    super('Projekt na Google Disku se během přerušeného nahrávání změnil – uloží se znovu.', 0);
  }
}

/** Drive gave no upload session for a large file (an environment that hides its answer's Location). */
export class DriveUploadNotStarted extends DriveError {
  constructor() {
    super('Google Disk: nahrávání se nepodařilo zahájit.', 0);
  }
}

/** The signed-in account changed during a multi-step write: stopped before writing under the new one (D-080). */
export class DriveAccountChanged extends DriveError {
  constructor() {
    super('Mezitím se změnil účet Google – nic dalšího se neodeslalo.', 0);
  }
}

/** Throws when the account is no longer the one a write started under (each request uses the current account's token). */
function sameAccount(): () => void {
  const uid = currentAccount();
  return () => {
    if (currentAccount() !== uid) throw new DriveAccountChanged();
  };
}

/** Only Drive's own upload address gets the token (the session address comes from the Location header). */
function driveSession(at: string | null): string | null {
  if (!at) return null;
  try {
    const u = new URL(at);
    return u.protocol === 'https:' && u.host === 'www.googleapis.com' && u.pathname.startsWith('/upload/drive/v3/') ? at : null;
  } catch {
    return null;
  }
}

export class DriveTimeout extends DriveError {
  constructor(readonly ms: number) {
    super(`Google Disk neodpověděl do ${Math.round(ms / 1000)} s – zkusí se to znovu.`, 0);
  }
}

/** The project file is gone from Drive (deleted, in the trash, or not available to this account: 404) – not a network or sign-in failure. */
export class DriveGone extends Error {
  constructor() {
    super('Google Disk: soubor projektu nejde najít (byl smazán, je v koši, nebo k němu tento účet nemá přístup).');
  }
}

const q = (s: string) => encodeURIComponent(s);
const quote = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
export const fileTitle = (name: string) => name.replace(/\.aidraft\.json$/i, '').replace(/\.json$/i, '');

let rootPromise: Promise<string> | null = null;
// Another account: its own folder (the previous account's is not reachable with its token, D-080).
onAccountChange(() => {
  rootPromise = null;
});
// A project in the trash (told by any window): „AIDraft“ may be there too – the next new project asks for it again (#731).
onTrashChange(() => {
  rootPromise = null;
});

/** The "AIDraft" folder in My Drive (created on first use). */
export function rootFolderId(): Promise<string> {
  if (rootPromise) return rootPromise;
  const mine: Promise<string> = (async () => {
    const found = await gfetch(
      `${API}/files?q=${q(`mimeType='${FOLDER_MIME}' and name='AIDraft' and trashed=false and 'root' in parents`)}&fields=files(id)&spaces=drive`,
      {},
      json<{ files: { id: string }[] }>,
    );
    if (found.files.length) return found.files[0].id;
    return createFolder('AIDraft', null, {});
  })().catch((e) => {
    if (rootPromise === mine) rootPromise = null;
    throw e;
  });
  return (rootPromise = mine);
}

async function createFolder(name: string, parent: string | null, appProperties: Record<string, string>, id?: string): Promise<string> {
  const created = await gfetch(
    `${API}/files?fields=id`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(id ? { id } : {}), name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}), appProperties }),
    },
    json<{ id: string }>,
  );
  return created.id;
}

function multipart(meta: object, content: string): { body: string; type: string } {
  const b = 'aidraft' + Math.random().toString(36).slice(2);
  return {
    type: `multipart/related; boundary=${b}`,
    body:
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
      `--${b}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${content}\r\n--${b}--`,
  };
}

/** What an interrupted upload may go on with later: a new file, or a file still at `pos` (`now` asks Drive). */
type Resume = { pos: string; now: () => Promise<string> } | 'new';
/**
 * Unfinished upload sessions of this run (#654): what exactly is being sent (the account, the file and where it was
 * on Drive, the metadata with its marks, the content) → the session's address. Anything different = another key, so a
 * new upload. In memory only – the address is never stored; after a restart the upload begins again.
 * `best`: the most bytes Drive said it has; `idle`: calls in a row that ended without getting further.
 */
interface Session {
  url: string;
  best: number;
  idle: number;
}
const sessions = new Map<string, Session>();
const SESSIONS_MAX = 16;
/** So many calls in a row without progress (Drive busy, no answer in time) = the session is broken: a new one. */
const SESSION_IDLE_MAX = 5;
/** Refusals that say nothing about the session: sign-in, too many requests. */
const notOfSession = (e: DriveError) => e.status === 401 || e.status === 429 || (e.status === 403 && DRIVE_RATE_REASONS.includes(e.reason));
/** Drive's word that the session is over: another refusal than a passing one. */
const endsSession = (e: unknown): e is DriveError => e instanceof DriveError && e.status >= 400 && e.status < 500 && e.status !== 408 && !notOfSession(e);

/**
 * A resumable upload session (metadata first, then the content): an interrupted attempt (timed out, the
 * connection lost) goes on from what Drive received (asked with `Content-Range: bytes *\/N`) – at once, or, with
 * `resume`, by the next call with exactly the same upload while Drive keeps the session. The metadata is the
 * session's from its beginning: a file changed meanwhile is never finished with it (DriveMoved). A session Drive
 * doesn't know any more (404, 410; any refusal of one gone on with) = one new from the start. `simple`: used when the session's address
 * can't be read (the web: CORS) and the content fits a simple upload. `url` without uploadType.
 */
async function resumable(url: string, method: 'POST' | 'PATCH', meta: object, content: string, simple?: () => Promise<DriveFile>, resume?: Resume): Promise<DriveFile> {
  const same = sameAccount();
  const uid = currentAccount();
  const bytes = await utf8Of(content);
  const n = bytes.length;
  // No SHA-256 here (an insecure page) = only within this call.
  const sum = resume ? await sha256(content).catch(() => '') : '';
  const key = resume && sum ? JSON.stringify([uid, method, url, resume === 'new' ? '' : resume.pos, meta, n, sum]) : '';
  const begin = async (): Promise<Session | null> => {
    same();
    const at = await gfetch(
      `${url}${url.includes('?') ? '&' : '?'}uploadType=resumable`,
      {
        method,
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json', 'X-Upload-Content-Length': String(n) },
        body: JSON.stringify(meta),
      },
      async (r) => {
        const to = driveSession(r.headers.get('Location'));
        await nothing(r);
        return to;
      },
    );
    same(); // never another account's session under this one's key
    if (!at) return null;
    const s: Session = { url: at, best: 0, idle: 0 };
    if (key) {
      sessions.set(key, s);
      for (const k of sessions.keys()) if (sessions.size > SESSIONS_MAX) sessions.delete(k);
    }
    return s;
  };
  const forget = () => void sessions.delete(key);
  /** The marks sent with the session's beginning are of the file as it was then. */
  const unmoved = async () => {
    if (!resume || resume === 'new' || (await resume.now()) === resume.pos) return;
    forget();
    throw new DriveMoved();
  };
  let session = sessions.get(key) ?? null;
  /** Drive is asked how much it has first. */
  let ask = !!session;
  /** Gone on with after an interruption (of this call or an earlier one). */
  let resumed = ask;
  const earlier = ask;
  session ??= await begin();
  if (!session) {
    if (simple && n <= SIMPLE_UPLOAD_MAX) return simple();
    throw new DriveUploadNotStarted();
  }
  let from = 0;
  let stuck = 0;
  let gotOn = false;
  let again = false;
  /** What interrupted the last attempt of this call. */
  let cause: unknown;
  for (;;) {
    same(); // the status query carries the token too
    let e: unknown;
    try {
      if (ask) {
        const st = await uploadStatus(session.url, n);
        if (st.file) {
          forget();
          // A new file an earlier call made: it may have been changed or trashed since – looked at as any other
          // file that is there already (`taken`).
          if (earlier && resume === 'new') throw new DriveError('Google Disk: soubor už existuje.', 409);
          return st.file;
        }
        same();
        await unmoved();
        same();
        // Drive's count is what counts (even below what was sent); never past the last byte.
        const got = Math.min(Math.max(st.got, 0), n - 1);
        // Progress = more than ever before (a count going up and down isn't).
        if (got > session.best) {
          session.best = got;
          session.idle = stuck = 0;
          gotOn = true;
        } else if (cause && ++stuck >= 3) {
          // No progress three times in a row: given up for now; what Drive has stays for the next call.
          if (!session.best) forget();
          throw cause;
        }
        from = got;
        ask = false;
      }
      const part: Record<string, string> = from ? { 'Content-Range': `bytes ${from}-${n - 1}/${n}` } : {};
      const file = await gfetch(session.url, { method: 'PUT', headers: { 'Content-Type': 'application/json; charset=UTF-8', ...part }, body: from ? bytes.slice(from) : bytes }, json<DriveFile>, uploadMs(n - from));
      forget();
      return file;
    } catch (x) {
      e = x;
    }
    if (e instanceof DriveMoved || e instanceof DriveAccountChanged) throw e;
    if (!ask && (e instanceof DriveTimeout || !(e instanceof DriveError))) {
      // Interrupted while sending: Drive may have a part of it, or all.
      cause = e;
      ask = resumed = true;
      continue;
    }
    if (!endsSession(e)) {
      // Kept for the next call – but not for ever when Drive itself (not the connection) lets it nowhere.
      if (!gotOn && (stuck >= 3 || (e instanceof DriveError && !notOfSession(e))) && ++session.idle >= SESSION_IDLE_MAX) forget();
      throw e;
    }
    forget();
    // Another file under the ID (409) or a full Drive is no matter of the session.
    const over = e.status === 404 || e.status === 410 || (resumed && e.status !== 409 && !isDriveFull(e));
    if (!over) throw e;
    if (again) {
      // The new one is unknown to Drive too, though the file is there: passing (never "the file is gone").
      if (e.status !== 404 && e.status !== 410) throw e;
      same();
      await unmoved();
      throw new DriveError(e.message, 0);
    }
    // The session is over (Drive keeps it about a week): one more from the start – what is refused then is refused.
    again = true;
    same();
    await unmoved();
    session = await begin();
    if (!session) throw new DriveUploadNotStarted();
    [from, stuck, cause, ask, resumed, gotOn] = [0, 0, undefined, false, false, false];
  }
}

/** How much of an upload Drive has: 308 + Range "bytes=0-<last>", or the finished file (it completed meanwhile). */
function uploadStatus(session: string, n: number): Promise<{ file: DriveFile | null; got: number }> {
  return gfetch(
    session,
    { method: 'PUT', headers: { 'Content-Range': `bytes */${n}` } },
    async (r) => {
      if (r.status !== 308) return { file: (await r.json()) as DriveFile, got: n };
      const range = r.headers.get('Range');
      await nothing(r);
      return { file: null, got: range ? Number(/bytes=0-(\d+)/.exec(range)?.[1] ?? -1) + 1 : 0 };
    },
    META_MS,
    { accept: (s) => s === 308 },
  );
}

export async function listDriveProjects(): Promise<DriveFile[]> {
  const query = `appProperties has { key='aidraft' and value='project' } and trashed=false`;
  const r = await gfetch(`${API}/files?q=${q(query)}&orderBy=modifiedTime desc&pageSize=200&fields=files(${FIELDS})&spaces=drive`, {}, json<{ files: DriveFile[] }>);
  return r.files;
}

/** Folder name taken by another project in AIDraft? -> "Name (2)", "Name (3)" … */
async function uniqueFolderName(name: string, root: string): Promise<string> {
  const r = await gfetch(`${API}/files?q=${q(`'${root}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`)}&fields=files(name)&pageSize=1000`, {}, json<{ files: { name: string }[] }>);
  const taken = new Set(r.files.map((f) => f.name.toLocaleLowerCase('cs')));
  let n = name;
  for (let i = 2; taken.has(n.toLocaleLowerCase('cs')); i++) n = `${name} (${i})`;
  return n;
}

/** The file (or folder) marked with `tag` by an earlier createDriveProject call (a conflict copy the outbox retries). */
async function tagged(tag: string, folder: boolean): Promise<DriveFile | undefined> {
  const query = `appProperties has { key='aidraftTag' and value='${quote(tag)}' } and 'me' in owners and trashed=false and mimeType ${folder ? '=' : '!='} '${FOLDER_MIME}'`;
  const r = await gfetch(`${API}/files?q=${q(query)}&fields=files(${FIELDS})&spaces=drive`, {}, json<{ files: DriveFile[] }>);
  return r.files[0];
}

/**
 * Creates AIDraft/<name>/<name>.aidraft.json. Repeatable (D-082): the folder and the file get IDs
 * generated up front, so an attempt that timed out is tried again (up to CREATE_TRIES) and what an
 * earlier attempt created answers 409 and is taken (no "<name> (2)", no empty folder). `tag` (a conflict
 * copy of one remote version) also finds a copy made by an earlier call (the outbox's next run).
 */
export async function createDriveProject(
  name: string,
  content: string,
  tag?: string,
  reuse: CreateReuse = {},
): Promise<{ file: DriveFile; folderId: string; name: string }> {
  // Above the cap nothing is created (#192): never a project the app could not open again.
  if (utf8Bytes(content) > DRIVE_READ_MAX) throw new DriveTooLarge(true);
  const same = sameAccount();
  // Only when a takeover can happen (no SHA-256 here = nothing is taken over, "<name> (2)" instead).
  const sum = reuse.onPending || reuse.ids ? await sha256(content).catch(() => '') : '';
  let ids = reuse.ids;
  // IDs of an earlier call (tried again by hand): its file is overwritten only while it holds what an
  // attempt of ours sent (`known`); changed since (opened, edited elsewhere) -> new IDs, "<name> (2)".
  let earlier = !!ids;
  let noted = false;
  for (let i = 1; ; i++) {
    try {
      if (!ids) ids = await newIds();
      if (!noted) {
        await reuse.onPending?.(ids, sum);
        noted = true;
      }
      // This call's own content counts too: a takeover's overwrite that timed out but was carried out.
      return await createOnce(name, content, tag, same, ids, earlier ? [...(reuse.known ?? []), sum].filter(Boolean) : null);
    } catch (e) {
      if (e instanceof NotOurs) {
        ids = undefined;
        earlier = false;
        noted = false;
        i--; // not a failed attempt
        continue;
      }
      if (!(e instanceof DriveTimeout) || i >= CREATE_TRIES) throw e;
    }
  }
}

/** The earlier call's file holds something none of its attempts sent: not ours to overwrite. */
class NotOurs extends Error {}

/** SHA-256 (hex) of the UTF-8 content, as Drive's `sha256Checksum`. */
async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', s.length > BIG_TEXT ? await utf8Of(s) : (encode(s) as Uint8Array<ArrayBuffer>));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const CREATE_TRIES = 3;

export type DriveIds = { folder: string; file: string };
type Ids = DriveIds;
/**
 * `ids`: an earlier, unfinished call's IDs (its folder and file are taken over); `known`: SHA-256 of what
 * its attempts sent; `onPending`: the IDs this call uses and its content's SHA-256 (kept until done).
 */
export type CreateReuse = { ids?: DriveIds; known?: string[]; onPending?: (ids: DriveIds, sum: string) => unknown };
async function newIds(): Promise<Ids> {
  const r = await gfetch(`${API}/files/generateIds?count=2&space=drive&type=files`, {}, json<{ ids?: string[] }>);
  const [folder, file] = r.ids ?? [];
  if (!folder || !file) throw new DriveError('Google Disk nevydal identifikátory nových souborů.', 0);
  return { folder, file };
}

/** Created already (409 for a generated ID): what is there. */
async function taken<T>(make: () => Promise<T>, existing: () => Promise<T>): Promise<T> {
  try {
    return await make();
  } catch (e) {
    if (e instanceof DriveError && e.status === 409) return existing();
    throw e;
  }
}

/** What an earlier attempt created under a generated ID – only when it is still where it was made. */
async function takenOver(id: string, parent: string, earlier = false): Promise<DriveFile & { sha256Checksum?: string }> {
  const f = await gfetch(`${API}/files/${id}?fields=${FIELDS},trashed,sha256Checksum`, {}, json<DriveFile & { trashed?: boolean; sha256Checksum?: string }>).catch((e: unknown) => {
    // An earlier call's item deleted for good meanwhile: a new project instead.
    throw earlier && e instanceof DriveError && e.status === 404 ? new NotOurs() : e;
  });
  if (f.trashed || !f.parents?.includes(parent)) {
    // An earlier call's item trashed or moved meanwhile: left alone, a new project instead.
    if (earlier) throw new NotOurs();
    throw new DriveError('Google Disk: rozpracovaný projekt mezitím zmizel – zkusí se to znovu.', 409);
  }
  return f;
}

async function createOnce(name: string, content: string, tag: string | undefined, same: () => void, ids: Ids, known: string[] | null = null): Promise<{ file: DriveFile; folderId: string; name: string }> {
  same();
  const root = await rootFolderId();
  const mark: Record<string, string> = tag ? { aidraftTag: tag } : {};
  if (tag) {
    const done = await tagged(tag, false);
    if (done) return { file: done, folderId: done.parents?.[0] ?? root, name: fileTitle(done.name) };
  }
  const folder = tag ? await tagged(tag, true) : undefined;
  let finalName = folder ? folder.name : await uniqueFolderName(name, root);
  same();
  const folderId = folder
    ? folder.id
    : await taken(
        () => createFolder(finalName, root, { aidraft: 'projectFolder', ...mark }, ids.folder),
        async () => {
          // An earlier attempt made it (the name check above then saw it as taken): its name stays.
          finalName = (await takenOver(ids.folder, root, !!known)).name;
          return ids.folder;
        },
      );
  same();
  const meta = { id: ids.file, name: finalName + PROJECT_EXT, parents: [folderId], mimeType: 'application/json', appProperties: { aidraft: 'project', ...mark } };
  const n = encode(content).length;
  same();
  const simple = async () => {
    const m = multipart(meta, content);
    return gfetch(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body }, json<DriveFile>, uploadMs(n));
  };
  const file = await taken(
    () => (n > RESUMABLE_FROM ? resumable(`${UPLOAD}/files?fields=${FIELDS}`, 'POST', meta, content, simple, 'new') : simple()),
    async () => {
      const f = await takenOver(ids.file, folderId, !!known);
      if (!known) return f; // this call's content
      if (!f.sha256Checksum || !known.includes(f.sha256Checksum)) throw new NotOurs();
      // Whole there already (only the answer was lost): not sent again.
      if (f.sha256Checksum === (await sha256(content).catch(() => ''))) return f;
      same();
      return updateDriveProject(f.id, content);
    },
  );
  return { file, folderId, name: fileTitle(file.name) };
}

/**
 * Overwrites the content (name stays). `props`: marks set by the same request (D-230; null = removed,
 * the ones not named stay) – Drive applies them together with the content, a resumable upload when it is finished.
 * `pos`: where the file is (drivePlace) – an interrupted large upload then goes on by the next same call (#654), only
 * while the file is still there.
 */
export async function updateDriveProject(id: string, content: string, props?: Record<string, string | null>, pos?: string): Promise<DriveFile> {
  const n = await bytesIn(content);
  // Above the cap nothing is sent (#192): the file on Drive stays as it was, readable by every device.
  if (n > DRIVE_READ_MAX) throw new DriveTooLarge(true);
  const meta = props ? { appProperties: props } : {};
  const simple = () => {
    if (props) {
      const m = multipart(meta, content);
      return gfetch(`${UPLOAD}/files/${id}?uploadType=multipart&fields=${FIELDS},${TRASH_FIELDS}`, { method: 'PATCH', headers: { 'Content-Type': m.type }, body: m.body }, json<DriveFile>, uploadMs(n));
    }
    return gfetch(
      `${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS},${TRASH_FIELDS}`,
      { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: content },
      json<DriveFile>,
      uploadMs(n),
    );
  };
  const upload = () =>
    n > RESUMABLE_FROM ? resumable(`${UPLOAD}/files/${id}?fields=${FIELDS},${TRASH_FIELDS}`, 'PATCH', meta, content, simple, pos ? { pos, now: async () => drivePlace(await driveFileState(id)) } : undefined) : simple();
  return notingTrash(id, upload, true);
}

export async function readDriveProject(id: string): Promise<{ file: DriveFile; content: string; folderId: string | null }> {
  let file: DriveFile & TrashFields & { size?: string };
  let content: string;
  try {
    // Its size first (#192): a file above the cap is never downloaded.
    file = await notingTrash(id, () => gfetch(`${API}/files/${id}?fields=${FIELDS},size,${TRASH_FIELDS}`, {}, json<DriveFile & TrashFields & { size?: string }>));
    if (file.trashed) throw new DriveGone();
    if (Number(file.size) > DRIVE_READ_MAX) throw new DriveTooLarge();
    content = await gfetch(`${API}/files/${id}?alt=media`, {}, boundedText(DRIVE_READ_MAX), READ_MS, { idleMs: READ_IDLE_MS });
  } catch (e) {
    throw e instanceof DriveError && e.status === 404 ? new DriveGone() : e;
  }
  const root = await rootFolderId().catch(() => null);
  const parent = file.parents?.[0] ?? null;
  return { file, content, folderId: parent && parent !== root ? parent : null };
}

/** A file or folder looked at for what it is and where. */
type Item = TrashFields & { parents?: string[]; mimeType?: string; appProperties?: Record<string, string> };
/** Null = not there, or not to be seen by this app (only what it made or was given, `drive.file`). */
const lookAt = (id: string): Promise<Item | null> =>
  gfetch(`${API}/files/${encodeURIComponent(id)}?fields=parents,mimeType,appProperties,${TRASH_FIELDS}`, {}, json<Item>).catch((e: unknown) => {
    if (e instanceof DriveError && e.status === 404) return null;
    throw e;
  });
/** … a folder that may not be looked at is one more that can't be seen. */
const lookAtFolder = (id: string): Promise<Item | null> => lookAt(id).catch((e: unknown) => (outOfReach(e) ? null : Promise.reject(e)));
const patchItem = <T>(id: string, body: { name?: string; trashed?: boolean }, fields: string, read: Read<T>): Promise<T> =>
  gfetch(`${API}/files/${encodeURIComponent(id)}?fields=${fields}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, read);

/** Drive lets this app see or change it no more (404, 403) – not a passing failure. */
const outOfReach = (e: unknown): boolean => ['gone', 'denied'].includes(driveLasting(e) ?? '');

/**
 * The one rule about the folder above a project's file (#737, D-262) – for the trash, renaming and taking out of it:
 * it goes with the project only when both are the account's own, it was made by this app for a project (`projectFolder`)
 * and nothing of another project is seen in it (what this app was never given isn't shown to it). „AIDraft“ itself (also a second one), a folder of the user's or another
 * project's is left alone. Asked of Drive, never while saving. `file`: the project's; `dir`: looked at already.
 */
async function ownFolder(fileId: string, file: Item, dir?: Item | null): Promise<string | null> {
  const parent = file.parents?.[0];
  if (!parent || file.ownedByMe !== true) return null;
  const d = dir === undefined ? await lookAtFolder(parent) : dir;
  if (!d || d.ownedByMe !== true || d.mimeType !== FOLDER_MIME || d.appProperties?.aidraft !== 'projectFolder') return null;
  // Also what is in the trash by itself, and a folder this app made (another project moved there with its own).
  const r = await gfetch(
    `${API}/files?q=${q(`'${quote(parent)}' in parents`)}&fields=nextPageToken,files(id,name,mimeType,appProperties)&pageSize=1000&spaces=drive`,
    {},
    json<{ nextPageToken?: string; files?: { id: string; name?: string; mimeType?: string; appProperties?: Record<string, string> }[] }>,
  );
  if (r.nextPageToken || !Array.isArray(r.files)) return null;
  const others = r.files.some((f) => f.id !== fileId && (f.mimeType === FOLDER_MIME || f.appProperties?.aidraft === 'project' || !!f.name?.endsWith(PROJECT_EXT)));
  // The project itself has to be there (moved away meanwhile?).
  return !others && r.files.some((f) => f.id === fileId) ? parent : null;
}

/**
 * Renames the project's file, then its own folder (`ownFolder`). The file is what the project is called by: once it is
 * renamed, a folder that keeps its old name is no failure.
 */
export async function renameDriveProject(fileId: string, newName: string) {
  const same = sameAccount();
  // (Renamed already: an answer that can't be read only says nothing about the trash nor the folder.)
  const f = await notingTrash(fileId, () => patchItem<Item>(fileId, { name: newName + PROJECT_EXT }, `id,parents,${TRASH_FIELDS}`, (r) => json<Item>(r).catch(() => ({}))));
  try {
    same();
    const folder = await ownFolder(fileId, f);
    same();
    if (folder) await patchItem(folder, { name: newName }, 'id', nothing);
  } catch (e) {
    console.warn('The project folder on Google Drive keeps its name', e);
  }
}

/** A write that failed so may have been carried out all the same: only a plain refusal, or one never sent (no valid sign-in), says it was not. */
export const mayBeDone = (e: unknown): boolean =>
  ![DriveAccountChanged, DriveAuthError, RefreshFailed, RefreshTimeout].some((c) => e instanceof c) && !(e instanceof DriveError && e.status >= 400 && e.status < 500);

/** The folder that goes to the trash with the project (`ownFolder`); null = only its file does. Another owner's is refused, as Drive would. */
export async function driveTrashFolder(fileId: string): Promise<string | null> {
  const f = await lookAt(fileId);
  if (!f) throw new DriveGone();
  if (f.ownedByMe === false) throw new DriveError('Projekt patří jinému účtu, do koše ho může dát jen jeho vlastník.', 0);
  return ownFolder(fileId, f);
}

/**
 * Moves the project to the Drive trash: with `agreed`, the folder the user was asked about (`driveTrashFolder`), when it
 * still is the project's own – looked at again, another project may have come there meanwhile – else only its file.
 * `may`: asked right before each thing is sent. True = with the folder, null = not to be done any more.
 */
export async function trashDriveProject(fileId: string, agreed: string | null, may: () => Promise<boolean> = async () => true): Promise<boolean | null> {
  const uid = currentAccount();
  const same = sameAccount();
  let folder = agreed && (await driveTrashFolder(fileId)) === agreed ? agreed : null;
  let refused = false;
  const at = trashTurn();
  if (!(await may())) return null;
  same();
  if (folder)
    await patchItem(folder, { trashed: true }, 'id', nothing).catch((e: unknown) => {
      if (!outOfReach(e)) throw e;
      refused = true;
      folder = null;
      same();
    });
  if (!folder) {
    if (refused && !(await may())) return null;
    await patchItem(fileId, { trashed: true }, 'id', nothing);
  }
  // Open in a window: said there at once (only an owner may do this).
  noteTrash(uid, fileId, { trashed: true, ownedByMe: true, explicitlyTrashed: !folder }, at);
  return !!folder;
}

/** How often, and how long apart, a file just taken out (or its folder) is looked at again (Drive takes a moment). */
const RESTORE_WAITS = 3;
const RESTORE_WAIT_MS = 1_000;
/** The folder a file was in when it was taken out, until it is known how that ended: also for another try. */
const takenFrom = new Map<string, string | undefined>();

/**
 * Takes the project's file out of the Drive trash (#731, D-260) – asked for by the user, the account's own file only.
 * In the trash with its folder: the project's own folder is taken out (`ownFolder`, never one above it or another's),
 * always before the file: Drive moves a file taken out of a folder that is still there to the top of My Drive (#749).
 * A folder that must not or can't be taken out stays; the file, when it is there by itself, comes out alone ('alone-…').
 * Only `trashed: false` is ever sent. 'ok' = looked at afterwards: neither the file nor its folder is there;
 * 'unsure' = no answer that says so (Drive may have done it).
 */
export async function restoreDriveProject(id: string): Promise<RestoreResult> {
  if (!isDriveId(id)) return 'gone';
  const same = sameAccount();
  const takeOut = async (x: string) => {
    same();
    sent.add(x);
    await patchItem(x, { trashed: false }, 'id', nothing).catch((e: unknown) => {
      if (e instanceof DriveError && e.status >= 400 && e.status < 500) refusal = e;
      throw e;
    });
    same();
  };
  const sent = new Set<string>();
  let refusal: unknown = null;
  const mine = `${currentAccount()}\n${id}`;
  /** The folder this try leaves in the trash, and why. */
  let stays: { dir: string; why: FolderStays } | null = null;
  try {
    return await restoring();
  } catch (e) {
    same();
    // Drive refused: it says why. Any other failure once it was asked: the file may be out.
    if (e instanceof DriveTimeout || (sent.size && e !== refusal)) return 'unsure';
    throw e;
  }
  async function restoring(): Promise<RestoreResult> {
    for (let waits = 0; ; ) {
      const uid = currentAccount();
      const at = trashTurn();
      const f = await lookAt(id);
      same();
      if (!f) {
        noteTrash(uid, id, null, at);
        return 'gone';
      }
      const parent = f.parents?.[0];
      const dir = parent ? await lookAtFolder(parent) : null;
      same();
      if (typeof f.trashed !== 'boolean' || (dir && typeof dir.trashed !== 'boolean')) return 'unsure';
      // What is seen on the way is noted too: the file out and only its folder left there is said so.
      if (f.trashed || !dir?.trashed) noteTrash(uid, id, f, at);
      if (!f.trashed && !dir?.trashed) {
        const from = takenFrom.get(mine);
        takenFrom.delete(mine);
        // My Drive itself has no folder above it, or isn't shown. (Another folder by now: the user's doing, nothing to say.)
        const top = !dir?.parents?.length;
        if (!from || parent === from || !top) return 'ok';
        // (What an earlier try left in the trash may have changed since: only where the file is.)
        return stays?.dir === from ? `alone-${stays.why}` : 'moved';
      }
      if (f.ownedByMe !== true) return 'other';
      const itself = f.trashed && f.explicitlyTrashed !== false;
      if (parent && dir?.trashed && !sent.has(parent) && stays?.dir !== parent) {
        // A folder above it, someone else's, the user's own, or one with another project: not this project's to touch.
        const why = await folderStays(f, dir);
        same();
        if (!why) {
          try {
            await takeOut(parent);
            continue;
          } catch (e) {
            if (!itself || e !== refusal || !outOfReach(e)) throw e;
          }
        }
        if (!itself) return 'above';
        stays = { dir: parent, why: why ?? 'refused' };
      }
      // The file only once its folder is out, or is known to stay.
      if (itself && !sent.has(id) && (!dir?.trashed || stays?.dir === parent)) {
        if (parent && !dir) stays = { dir: parent, why: 'hidden' };
        waits = 0;
        takenFrom.set(mine, parent);
        await takeOut(id);
      } else if (f.trashed && !itself && !dir && !sent.has(id)) return 'above'; // its folder can't be seen by this app
      else if (waits++ < RESTORE_WAITS) await new Promise((r) => setTimeout(r, RESTORE_WAIT_MS * timeScale));
      else return stays && stays.dir === parent && !itself ? 'above' : 'still';
    }
  }
  /** Why the folder is to be left in the trash; null = it is the project's own and may be taken out. */
  async function folderStays(f: Item, dir: Item): Promise<FolderStays | null> {
    if (dir.ownedByMe !== true) return 'theirs';
    if (dir.explicitlyTrashed === false) return 'above';
    if (dir.appProperties?.aidraft !== 'projectFolder') return 'plain';
    if (!(await ownFolder(id, f, dir))) return 'more';
    // One above it in the trash too: Drive would move this one to My Drive just the same.
    const above = dir.parents?.[0];
    return above && (await lookAtFolder(above))?.trashed ? 'above' : null;
  }
}

// ------------------------------------------------------------------ versions (#184, D-125)
//
// „AIDraft – verze projektů“/<project>/<version>.aidraft.json in My Drive – a tree apart from AIDraft
// (sharing AIDraft or a project's folder never shares the history; trashing a project never trashes
// its versions). Folders
// and files are found by their marks (appProperties `aidraftVer`, `of` = the project's file ID), never
// by name, and only the account's own ('me' in owners). Never marked `aidraft` (no version is ever
// listed as a project).

export const VER_TAG = 'aidraftVer';
const VFIELDS = 'id,name,size,appProperties,version,parents,description,createdTime,shared';
export const VERSIONS_FOLDER_NAME = 'AIDraft – verze projektů';

/** A version file (or folder) on Drive as listed. */
export interface DriveVersionFile {
  id: string;
  name: string;
  /** Bytes (Drive's `size`, a string; folders have none). */
  size?: string;
  appProperties?: Record<string, string>;
  version?: string;
  parents?: string[];
  description?: string;
  /** When Drive made it (Drive's clock). */
  createdTime?: string;
  /** Shared with anyone: never used for versions (a folder or file another account can edit or handed over). */
  shared?: boolean;
}

/**
 * Whether the signed-in account owns the project file: 'gone' = deleted or not reachable (404). One in the trash is
 * still the account's (#731): its versions are in a folder of their own and stay after it.
 */
export async function driveProjectOwnership(fileId: string): Promise<'own' | 'other' | 'gone'> {
  try {
    const f = await notingTrash(fileId, () => gfetch(`${API}/files/${encodeURIComponent(fileId)}?fields=${TRASH_FIELDS}`, {}, json<TrashFields>));
    return f.ownedByMe ? 'own' : 'other';
  } catch (e) {
    if (e instanceof DriveError && e.status === 404) return 'gone';
    throw e;
  }
}

/** Items of the account marked with all of `marks` (not in the trash); `folder` = folders only, else files only. */
async function findMarked(marks: Record<string, string>, folder: boolean, maxPages = 20): Promise<DriveVersionFile[]> {
  const conds = Object.entries(marks).map(([k, v]) => `appProperties has { key='${quote(k)}' and value='${quote(v)}' }`);
  const query = `${conds.join(' and ')} and 'me' in owners and trashed=false and mimeType ${folder ? '=' : '!='} '${FOLDER_MIME}'`;
  const out: DriveVersionFile[] = [];
  let page = '';
  for (let i = 0; i < maxPages; i++) {
    const r = await gfetch(
      `${API}/files?q=${q(query)}&fields=nextPageToken,files(${VFIELDS})&pageSize=1000&spaces=drive&orderBy=createdTime${page ? `&pageToken=${q(page)}` : ''}`,
      {},
      json<{ files?: DriveVersionFile[]; nextPageToken?: string }>,
    );
    // Shared items are never the account's versions tree (someone else may edit them, or handed them over).
    if (Array.isArray(r.files)) out.push(...r.files.filter((f) => f.shared !== true));
    if (!r.nextPageToken) break;
    page = r.nextPageToken;
  }
  return out;
}

/** The folders' IDs generated up front and kept until made (`root` = AIDraft – verze projektů, `folder` = the project's). */
export interface VersionFolderIds {
  id(slot: 'root' | 'folder'): Promise<string>;
  /** The kept ID is not ours (taken by something else): a new one next time. */
  drop(slot: 'root' | 'folder'): Promise<void>;
}

/**
 * Makes a marked folder under its generated ID. Made already by an earlier attempt (409, the list not
 * showing it yet): that folder, when it is the account's own with the same marks in the same place.
 */
async function markedFolder(name: string, parent: string | null, marks: Record<string, string>, ids: VersionFolderIds, slot: 'root' | 'folder'): Promise<string> {
  const id = await ids.id(slot);
  return taken(
    () => createFolder(name, parent, marks, id),
    async () => {
      const f = await gfetch(
        `${API}/files/${encodeURIComponent(id)}?fields=id,mimeType,parents,appProperties,trashed,ownedByMe,shared`,
        {},
        json<{ id: string; mimeType?: string; parents?: string[]; appProperties?: Record<string, string>; trashed?: boolean; ownedByMe?: boolean; shared?: boolean }>,
      );
      const same = Object.entries(marks).every(([k, v]) => f.appProperties?.[k] === v);
      if (f.trashed || f.shared === true || f.ownedByMe !== true || f.mimeType !== FOLDER_MIME || !same || (parent !== null && !f.parents?.includes(parent))) {
        await ids.drop(slot);
        throw new DriveError('Google Disk: identifikátor složky verzí je obsazený jiným souborem.', 409);
      }
      return f.id;
    },
  );
}

/**
 * The project's versions folder (made on first use, in „AIDraft – verze projektů“ in My Drive). Repeatable: a folder an
 * earlier attempt made is found by its marks or under its kept ID (no second one); of several, always
 * the oldest.
 */
export async function versionsFolderId(projFileId: string, title: string, ids: VersionFolderIds): Promise<string> {
  const same = sameAccount();
  const mine = (await findMarked({ [VER_TAG]: 'folder', of: projFileId }, true))[0];
  if (mine) return mine.id;
  same();
  let root = (await findMarked({ [VER_TAG]: 'root' }, true))[0]?.id;
  same();
  // In My Drive itself, never inside AIDraft (whose sharing it would inherit, D-125).
  root ??= await markedFolder(VERSIONS_FOLDER_NAME, null, { [VER_TAG]: 'root' }, ids, 'root');
  same();
  return markedFolder(Array.from(title).slice(0, 200).join('') || 'Projekt', root, { [VER_TAG]: 'folder', of: projFileId }, ids, 'folder');
}

/** The version file made under a kept ID (the list not showing it yet), when it is the account's own of this version. */
export async function versionFileById(id: string, vid: string): Promise<DriveVersionFile | undefined> {
  try {
    const f = await gfetch(`${API}/files/${encodeURIComponent(id)}?fields=${VFIELDS},trashed,ownedByMe`, {}, json<DriveVersionFile & { trashed?: boolean; ownedByMe?: boolean }>);
    return !f.trashed && f.shared !== true && f.ownedByMe === true && f.appProperties?.[VER_TAG] === 'v' && f.appProperties.vid === vid ? f : undefined;
  } catch (e) {
    if (e instanceof DriveError && e.status === 404) return undefined; // not made (yet)
    throw e;
  }
}

/** The version file of a project with this version ID (an earlier attempt's upload), if any. */
export async function findVersionFile(projFileId: string, vid: string): Promise<DriveVersionFile | undefined> {
  return (await findMarked({ [VER_TAG]: 'v', of: projFileId, vid }, false))[0];
}

/** Every version file of a project (the account's, not in the trash). */
export function listVersionFiles(projFileId: string): Promise<DriveVersionFile[]> {
  return findMarked({ [VER_TAG]: 'v', of: projFileId }, false);
}

/** The account's storage: `limit` null = unlimited (or not said). */
export async function driveStorageQuota(): Promise<{ limit: number | null; usage: number }> {
  const r = await gfetch(`${API}/about?fields=storageQuota(limit,usage)`, {}, json<{ storageQuota?: { limit?: string; usage?: string } }>);
  const limit = Number(r.storageQuota?.limit);
  const usage = Number(r.storageQuota?.usage);
  return { limit: Number.isFinite(limit) && limit > 0 ? limit : null, usage: Number.isFinite(usage) && usage > 0 ? usage : 0 };
}

/** One ID for a new Drive file, generated up front (a retried upload answers 409 instead of making a second file). */
export async function newDriveFileId(): Promise<string> {
  const r = await gfetch(`${API}/files/generateIds?count=1&space=drive&type=files`, {}, json<{ ids?: string[] }>);
  const id = r.ids?.[0];
  if (!id) throw new DriveError('Google Disk nevydal identifikátor nového souboru.', 0);
  return id;
}

/**
 * Uploads a version file under its generated ID into the versions folder. Made already by an earlier
 * attempt (409): that file, when it is the same version (`vid`) still in that folder; anything else
 * under the ID is never touched.
 */
export async function createVersionFile(
  folderId: string,
  id: string,
  name: string,
  description: string,
  marks: { of: string; vid: string; sha: string; kind: string; at: string; nm?: string; st?: string },
  content: string,
): Promise<DriveVersionFile> {
  const same = sameAccount();
  const meta = { id, name, description, parents: [folderId], mimeType: 'application/json', appProperties: { [VER_TAG]: 'v', ...marks } };
  const n = encode(content).length;
  const simple = async () => {
    const m = multipart(meta, content);
    return gfetch(`${UPLOAD}/files?uploadType=multipart&fields=${VFIELDS}`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body }, json<DriveVersionFile>, uploadMs(n));
  };
  same();
  // resumable() is typed for project files; the fields asked here are the version file's
  const upload = () => resumable(`${UPLOAD}/files?fields=${VFIELDS}`, 'POST', meta, content, simple as unknown as () => Promise<DriveFile>, 'new') as unknown as Promise<DriveVersionFile>;
  return taken<DriveVersionFile>(
    () => (n > RESUMABLE_FROM ? upload() : simple()),
    async () => {
      const f = await gfetch(`${API}/files/${encodeURIComponent(id)}?fields=${VFIELDS},trashed,ownedByMe`, {}, json<DriveVersionFile & { trashed?: boolean; ownedByMe?: boolean }>);
      if (f.trashed || f.shared === true || f.ownedByMe !== true || f.appProperties?.[VER_TAG] !== 'v' || f.appProperties.vid !== marks.vid || !f.parents?.includes(folderId))
        throw new DriveError('Google Disk: identifikátor verze je obsazený jiným souborem.', 409);
      return f;
    },
  );
}

/** A version file's metadata as Drive gives it now (unchecked – drive data is never trusted as it is). */
export interface DriveVersionMeta extends DriveVersionFile {
  mimeType?: string;
  ownedByMe?: boolean;
  trashed?: boolean;
  createdTime?: string;
  sha256Checksum?: string;
}

const VMETA = `${VFIELDS},mimeType,ownedByMe,trashed,createdTime,sha256Checksum`;

/** A version file's metadata read again (before anything is done with it); undefined = gone (404). */
export async function versionFileMeta(id: string): Promise<DriveVersionMeta | undefined> {
  if (!isDriveId(id)) return undefined;
  try {
    return await gfetch(`${API}/files/${encodeURIComponent(id)}?fields=${VMETA}`, {}, json<DriveVersionMeta>);
  } catch (e) {
    if (e instanceof DriveError && e.status === 404) return undefined;
    throw e;
  }
}

/** A downloaded version file larger than it may be (its content never read past the cap). */
export class DriveVersionTooLarge extends DriveError {
  constructor() {
    super('Verze na Google Disku je větší, než může být.', 0, DRIVE_TOO_LARGE_REASON);
  }
}

/** A downloaded version file that is not text (invalid UTF-8). */
export class DriveVersionNotText extends DriveError {
  constructor() {
    super('Verze na Google Disku není čitelný soubor projektu.', 0, 'aidraftNotText');
  }
}

/**
 * A version file's content, read piece by piece and never past `max` bytes (the raw bytes counted,
 * the download cancelled above). Its SHA-256 is of the raw bytes; invalid UTF-8 is refused. `expected`
 * (Drive's size): the buffer made once at that size – the download held once in memory, not twice.
 */
export async function readVersionFile(id: string, max: number, expected?: number): Promise<{ text: string; sha256: string }> {
  if (!isDriveId(id)) throw new DriveVersionNotText();
  const bytes = await gfetch(
    `${API}/files/${encodeURIComponent(id)}?alt=media`,
    {},
    async (r, tick) => {
      const said = Number(r.headers.get('content-length'));
      if (Number.isFinite(said) && said > max) {
        await r.body?.cancel().catch(() => undefined);
        throw new DriveVersionTooLarge();
      }
      if (!r.body) {
        const all = new Uint8Array(await r.arrayBuffer());
        if (all.length > max) throw new DriveVersionTooLarge();
        return all;
      }
      let buf = new Uint8Array(Math.min(max, Math.max(64 * 1024, expected ?? 0)));
      let n = 0;
      const reader = r.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (n + value.length > max) {
          await reader.cancel().catch(() => undefined);
          throw new DriveVersionTooLarge();
        }
        // Larger than said: grown (doubled, never past the cap).
        if (n + value.length > buf.length) {
          const bigger = new Uint8Array(Math.min(max, Math.max(n + value.length, buf.length * 2)));
          bigger.set(buf.subarray(0, n));
          buf = bigger;
        }
        buf.set(value, n);
        n += value.length;
        tick();
      }
      return n === buf.length ? buf : buf.subarray(0, n);
    },
    READ_MS,
    { idleMs: READ_IDLE_MS },
  );
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DriveVersionNotText();
  }
  return { text, sha256: await sha256Bytes(bytes) };
}

async function sha256Bytes(b: Uint8Array): Promise<string> {
  if (typeof crypto === 'undefined' || !crypto.subtle) return sha256Hex(b);
  const buf = await crypto.subtle.digest('SHA-256', b as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(buf), (x) => x.toString(16).padStart(2, '0')).join('');
}

/** A Drive ID as Drive makes them (anything else is never put into a request). */
export const isDriveId = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(id);

/** The versions folders of a project (the account's own, marked; normally one). */
export async function versionFolderIds(projFileId: string): Promise<string[]> {
  return (await findMarked({ [VER_TAG]: 'folder', of: projFileId }, true)).map((f) => f.id);
}

/** What may change on a version file: its name, description, marks (null = removed) and the trash. Never its content or place. */
export interface VersionFileChange {
  name?: string;
  description?: string;
  appProperties?: Record<string, string | null>;
  trashed?: boolean;
}

/** Changes a version file's metadata; Drive's answer (the metadata after the change). */
export async function patchVersionFile(id: string, change: VersionFileChange): Promise<DriveVersionMeta> {
  if (!isDriveId(id)) throw new DriveError('Google Disk: neplatný identifikátor verze.', 400, 'aidraftBadId');
  const body: VersionFileChange = {};
  if (change.name !== undefined) body.name = change.name;
  if (change.description !== undefined) body.description = change.description;
  if (change.appProperties) body.appProperties = change.appProperties;
  if (change.trashed !== undefined) body.trashed = change.trashed;
  return gfetch(`${API}/files/${encodeURIComponent(id)}?fields=${VMETA}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, json<DriveVersionMeta>);
}
