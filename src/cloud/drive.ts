/**
 * Google Drive storage (Drive API v3, scope drive.file).
 *
 * Layout on the user's Drive (same as on the local disk):
 *   AIDraft/<Project name>/<Project name>.aidraft.json
 * The project file is marked with appProperties { aidraft: 'project' }, its folder with
 * { aidraft: 'projectFolder' }. Older files directly in "AIDraft" (no own folder) still work.
 *
 * Every request has a deadline (D-082): a stuck call never holds a project's lock or the outbox.
 */
import { driveToken } from './auth';
import { isTauri } from '../fileio';
import { onAccountChange } from '../local/db';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,modifiedTime,appProperties,parents,version';
export const PROJECT_EXT = '.aidraft.json';

/** Deadlines: metadata (lists, versions, folders, renames), a project's content downloaded. */
const META_MS = 30_000;
const READ_MS = 120_000;
/** Simple / multipart uploads accept at most 5 MB; above this a resumable upload is used. */
export const SIMPLE_UPLOAD_MAX = 4 * 1024 * 1024;
/** Upload deadline by size: 60 s + 1 s per 25 kB (≥ 25 kB/s), at most `max`. */
export const uploadMs = (bytes: number, max = 300_000) => Math.min(max, 60_000 + Math.ceil(bytes / 25_000) * 1000);
const RESUMABLE_MAX_MS = 900_000;
const byteLength = (s: string) => new TextEncoder().encode(s).length;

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
}

/** Current version of a file on Drive (to detect changes made by another device). */
export async function driveFileVersion(id: string): Promise<string> {
  const r = await gfetch(`${API}/files/${id}?fields=version`, {}, json<{ version?: string }>);
  return String(r.version ?? '');
}

export async function readDriveContent(id: string): Promise<string> {
  return gfetch(`${API}/files/${id}?alt=media`, {}, text, READ_MS);
}

type Read<T> = (r: Response) => Promise<T>;
const json = <T>(r: Response) => r.json() as Promise<T>;
const text = (r: Response) => r.text();
/** Answers whose body is not needed: the body is released (the Tauri HTTP plugin keeps it until read or cancelled). */
const nothing = async (r: Response) => void (await r.body?.cancel().catch(() => undefined));

/**
 * One Drive request within `ms`: the token, the answer and reading its body (`read`) – a body that
 * stops arriving times out too. Late = DriveTimeout, also when a step ignores the abort signal.
 */
async function gfetch<T>(url: string, init: RequestInit, read: Read<T>, ms = META_MS): Promise<T> {
  const ctrl = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort();
      reject(new DriveTimeout(ms));
    }, ms * timeScale);
  });
  late.catch(() => undefined);
  const req = attempt(url, init, read, ctrl.signal, true);
  req.catch(() => undefined); // settles after the deadline: nobody waits for it any more
  try {
    return await Promise.race([req, late]);
  } catch (e) {
    // The HTTP plugin rejects an aborted request with Error('Request cancelled'), not AbortError.
    throw timedOut ? new DriveTimeout(ms) : e;
  } finally {
    clearTimeout(timer);
  }
}

async function attempt<T>(url: string, init: RequestInit, read: Read<T>, signal: AbortSignal, retry: boolean): Promise<T> {
  const token = await driveToken();
  // In Tauri the request goes through the HTTP plugin (no CORS, no webview cookies).
  const f = isTauri() ? (await import('@tauri-apps/plugin-http')).fetch : window.fetch.bind(window);
  const res = await f(url, { ...init, signal, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry) {
    await res.body?.cancel().catch(() => undefined);
    await driveToken(true);
    return attempt(url, init, read, signal, false);
  }
  if (!res.ok) {
    let msg = `${res.status}`;
    try {
      const j = (await res.json()) as { error?: { message?: string } };
      msg = j.error?.message ?? msg;
    } catch {
      /* ignore */
    }
    throw new DriveError(`Google Disk: ${msg}`, res.status);
  }
  return read(res);
}

/** A failed Drive request; `status` is the HTTP status (404: the file doesn't exist; 0: no answer). */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/**
 * Drive didn't answer in time; the request was cancelled (it may still have been carried out). Not a
 * "no connection" error: the message never matches isNetworkError (the outbox is not paused).
 */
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

/** The "AIDraft" folder in My Drive (created on first use). */
export function rootFolderId(): Promise<string> {
  rootPromise ??= (async () => {
    const found = await gfetch(
      `${API}/files?q=${q(`mimeType='${FOLDER_MIME}' and name='AIDraft' and trashed=false and 'root' in parents`)}&fields=files(id)&spaces=drive`,
      {},
      json<{ files: { id: string }[] }>,
    );
    if (found.files.length) return found.files[0].id;
    return createFolder('AIDraft', null, {});
  })().catch((e) => {
    rootPromise = null;
    throw e;
  });
  return rootPromise;
}

async function createFolder(name: string, parent: string | null, appProperties: Record<string, string>): Promise<string> {
  const created = await gfetch(
    `${API}/files?fields=id`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}), appProperties }),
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

/**
 * Content above the simple-upload limit (5 MB): a resumable upload session (metadata first, then the
 * content in one request). `url` without uploadType.
 */
async function resumable(url: string, method: 'POST' | 'PATCH', meta: object, content: string): Promise<DriveFile> {
  const n = byteLength(content);
  const session = await gfetch(
    `${url}${url.includes('?') ? '&' : '?'}uploadType=resumable`,
    {
      method,
      headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': 'application/json', 'X-Upload-Content-Length': String(n) },
      body: JSON.stringify(meta),
    },
    async (r) => {
      const at = r.headers.get('Location');
      await nothing(r);
      return at;
    },
  );
  if (!session) throw new DriveError('Google Disk: nahrávání se nepodařilo zahájit.', 0);
  return gfetch(session, { method: 'PUT', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: content }, json<DriveFile>, uploadMs(n, RESUMABLE_MAX_MS));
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

/** Files (or folders) marked with `tag` by an earlier attempt of the same createDriveProject. */
async function tagged(tag: string, folder: boolean): Promise<DriveFile | undefined> {
  const query = `appProperties has { key='aidraftCopy' and value='${quote(tag)}' } and trashed=false and mimeType ${folder ? '=' : '!='} '${FOLDER_MIME}'`;
  const r = await gfetch(`${API}/files?q=${q(query)}&fields=files(${FIELDS})&spaces=drive`, {}, json<{ files: DriveFile[] }>);
  return r.files[0];
}

/**
 * Creates AIDraft/<name>/<name>.aidraft.json. `tag` (a conflict copy of one remote version) makes it
 * repeatable: a retry after a timed-out attempt finds what that attempt created instead of making
 * "<name> (2)" or leaving an empty folder.
 */
export async function createDriveProject(name: string, content: string, tag?: string): Promise<{ file: DriveFile; folderId: string; name: string }> {
  const root = await rootFolderId();
  const mark: Record<string, string> = tag ? { aidraftCopy: tag } : {};
  if (tag) {
    const done = await tagged(tag, false);
    if (done) return { file: done, folderId: done.parents?.[0] ?? root, name: fileTitle(done.name) };
  }
  const folder = tag ? await tagged(tag, true) : undefined;
  const finalName = folder ? folder.name : await uniqueFolderName(name, root);
  const folderId = folder ? folder.id : await createFolder(finalName, root, { aidraft: 'projectFolder', ...mark });
  const meta = { name: finalName + PROJECT_EXT, parents: [folderId], mimeType: 'application/json', appProperties: { aidraft: 'project', ...mark } };
  const n = byteLength(content);
  if (n > SIMPLE_UPLOAD_MAX) return { file: await resumable(`${UPLOAD}/files?fields=${FIELDS}`, 'POST', meta, content), folderId, name: finalName };
  const m = multipart(meta, content);
  const file = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body }, json<DriveFile>, uploadMs(n));
  return { file, folderId, name: finalName };
}

/** Overwrites the content (name stays). */
export async function updateDriveProject(id: string, content: string): Promise<DriveFile> {
  const n = byteLength(content);
  if (n > SIMPLE_UPLOAD_MAX) return resumable(`${UPLOAD}/files/${id}?fields=${FIELDS}`, 'PATCH', {}, content);
  return gfetch(
    `${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS}`,
    { method: 'PATCH', headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: content },
    json<DriveFile>,
    uploadMs(n),
  );
}

export async function readDriveProject(id: string): Promise<{ file: DriveFile; content: string; folderId: string | null }> {
  let file: DriveFile & { trashed?: boolean };
  let content: string;
  try {
    [file, content] = await Promise.all([
      gfetch(`${API}/files/${id}?fields=${FIELDS},trashed`, {}, json<DriveFile & { trashed?: boolean }>),
      gfetch(`${API}/files/${id}?alt=media`, {}, text, READ_MS),
    ]);
  } catch (e) {
    throw e instanceof DriveError && e.status === 404 ? new DriveGone() : e;
  }
  if (file.trashed) throw new DriveGone();
  const root = await rootFolderId().catch(() => null);
  const parent = file.parents?.[0] ?? null;
  return { file, content, folderId: parent && parent !== root ? parent : null };
}

/** Renames the project folder (if it has one) and the project file. */
export async function renameDriveProject(fileId: string, folderId: string | null, newName: string) {
  if (folderId) {
    await gfetch(`${API}/files/${folderId}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName }) }, nothing);
  }
  await gfetch(`${API}/files/${fileId}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: newName + PROJECT_EXT }) }, nothing);
}

/** Moves the project (its folder, or the file for older projects) to the Drive trash. */
export async function trashDriveProject(fileId: string, folderId: string | null) {
  await gfetch(`${API}/files/${folderId ?? fileId}?fields=id`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ trashed: true }) }, nothing);
}
