/**
 * Google Drive storage (Drive API v3, scope drive.file).
 *
 * Layout on the user's Drive (same as on the local disk):
 *   AIDraft/<Project name>/<Project name>.aidraft.json
 * The project file is marked with appProperties { aidraft: 'project' }, its folder with
 * { aidraft: 'projectFolder' }. Older files directly in "AIDraft" (no own folder) still work.
 */
import { driveToken } from './auth';
import { isTauri } from '../fileio';
import { onAccountChange } from '../local/db';

const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,modifiedTime,appProperties,parents,version';
export const PROJECT_EXT = '.aidraft.json';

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
  const res = await gfetch(`${API}/files/${id}?fields=version`);
  return String(((await res.json()) as { version?: string }).version ?? '');
}

export async function readDriveContent(id: string): Promise<string> {
  return (await gfetch(`${API}/files/${id}?alt=media`)).text();
}

async function gfetch(url: string, init: RequestInit = {}, retry = true): Promise<Response> {
  const token = await driveToken();
  // In Tauri the request goes through the HTTP plugin (no CORS, no webview cookies).
  const f = isTauri() ? (await import('@tauri-apps/plugin-http')).fetch : window.fetch.bind(window);
  const res = await f(url, { ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${token}` } });
  if (res.status === 401 && retry) {
    await driveToken(true);
    return gfetch(url, init, false);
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
  return res;
}

/** A failed Drive request; `status` is the HTTP status (404: the file doesn't exist). */
export class DriveError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** The project file is gone from Drive (deleted, in the trash, or not available to this account: 404) – not a network or sign-in failure. */
export class DriveGone extends Error {
  constructor() {
    super('Google Disk: soubor projektu nejde najít (byl smazán, je v koši, nebo k němu tento účet nemá přístup).');
  }
}

const q = (s: string) => encodeURIComponent(s);
export const fileTitle = (name: string) => name.replace(/\.aidraft\.json$/i, '').replace(/\.json$/i, '');

let rootPromise: Promise<string> | null = null;
// Another account: its own folder (the previous account's is not reachable with its token, D-080).
onAccountChange(() => {
  rootPromise = null;
});

/** The "AIDraft" folder in My Drive (created on first use). */
export function rootFolderId(): Promise<string> {
  rootPromise ??= (async () => {
    const found = (await (
      await gfetch(`${API}/files?q=${q(`mimeType='${FOLDER_MIME}' and name='AIDraft' and trashed=false and 'root' in parents`)}&fields=files(id)&spaces=drive`)
    ).json()) as { files: { id: string }[] };
    if (found.files.length) return found.files[0].id;
    return createFolder('AIDraft', null, {});
  })().catch((e) => {
    rootPromise = null;
    throw e;
  });
  return rootPromise;
}

async function createFolder(name: string, parent: string | null, appProperties: Record<string, string>): Promise<string> {
  const created = (await (
    await gfetch(`${API}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME, ...(parent ? { parents: [parent] } : {}), appProperties }),
    })
  ).json()) as { id: string };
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

export async function listDriveProjects(): Promise<DriveFile[]> {
  const query = `appProperties has { key='aidraft' and value='project' } and trashed=false`;
  const res = await gfetch(`${API}/files?q=${q(query)}&orderBy=modifiedTime desc&pageSize=200&fields=files(${FIELDS})&spaces=drive`);
  return ((await res.json()) as { files: DriveFile[] }).files;
}

/** Folder name taken by another project in AIDraft? -> "Name (2)", "Name (3)" … */
async function uniqueFolderName(name: string, root: string): Promise<string> {
  const res = await gfetch(`${API}/files?q=${q(`'${root}' in parents and mimeType='${FOLDER_MIME}' and trashed=false`)}&fields=files(name)&pageSize=1000`);
  const taken = new Set(((await res.json()) as { files: { name: string }[] }).files.map((f) => f.name.toLocaleLowerCase('cs')));
  let n = name;
  for (let i = 2; taken.has(n.toLocaleLowerCase('cs')); i++) n = `${name} (${i})`;
  return n;
}

/** Creates AIDraft/<name>/<name>.aidraft.json. */
export async function createDriveProject(name: string, content: string): Promise<{ file: DriveFile; folderId: string; name: string }> {
  const root = await rootFolderId();
  const finalName = await uniqueFolderName(name, root);
  const folderId = await createFolder(finalName, root, { aidraft: 'projectFolder' });
  const m = multipart({ name: finalName + PROJECT_EXT, parents: [folderId], mimeType: 'application/json', appProperties: { aidraft: 'project' } }, content);
  const res = await gfetch(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', headers: { 'Content-Type': m.type }, body: m.body });
  return { file: (await res.json()) as DriveFile, folderId, name: finalName };
}

/** Overwrites the content (name stays). */
export async function updateDriveProject(id: string, content: string): Promise<DriveFile> {
  const res = await gfetch(`${UPLOAD}/files/${id}?uploadType=media&fields=${FIELDS}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: content,
  });
  return (await res.json()) as DriveFile;
}

export async function readDriveProject(id: string): Promise<{ file: DriveFile; content: string; folderId: string | null }> {
  let meta: Response;
  let body: Response;
  try {
    [meta, body] = await Promise.all([gfetch(`${API}/files/${id}?fields=${FIELDS},trashed`), gfetch(`${API}/files/${id}?alt=media`)]);
  } catch (e) {
    throw e instanceof DriveError && e.status === 404 ? new DriveGone() : e;
  }
  const file = (await meta.json()) as DriveFile & { trashed?: boolean };
  if (file.trashed) throw new DriveGone();
  const root = await rootFolderId().catch(() => null);
  const parent = file.parents?.[0] ?? null;
  return { file, content: await body.text(), folderId: parent && parent !== root ? parent : null };
}

/** Renames the project folder (if it has one) and the project file. */
export async function renameDriveProject(fileId: string, folderId: string | null, newName: string) {
  if (folderId) {
    await gfetch(`${API}/files/${folderId}?fields=id`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: newName }),
    });
  }
  await gfetch(`${API}/files/${fileId}?fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: newName + PROJECT_EXT }),
  });
}

/** Moves the project (its folder, or the file for older projects) to the Drive trash. */
export async function trashDriveProject(fileId: string, folderId: string | null) {
  await gfetch(`${API}/files/${folderId ?? fileId}?fields=id`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  });
}
