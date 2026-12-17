/**
 * Versions of a project kept on this device only (#176, D-121): named versions the user saved and
 * automatic ones (on opening, hourly while writing, before merged changes are shown). The one owner of
 * these rows – keys, writing, reading, listing, pruning, deleting. No DOM.
 *
 * Rows (IndexedDB `docs`, no schema change):
 *   ver:<uid|~>:<t36>-<rnd>   the version's content: gzip of the project JSON (`state`), or the plain JSON
 *                             (`content`) where compression is not available; images replaced by
 *                             `ezver-img:<sha256>` references
 *   vinf:<same key>           its small description (VersionMeta) – a list never reads the contents
 *   vimg:<sha256>             an image (data: URL) of one or more versions, kept once by its content
 *
 * Rules:
 * - A version is never written over (a new key each time) and never changes the open project.
 * - Named versions are never removed automatically; automatic ones are pruned (pruneAuto).
 * - Deleting is the user's, confirmed, and only of the row the user saw (same `updatedAt`, as D-097).
 * - An image row goes only when no version refers to it any more – decided in the same transaction.
 * - Rows of an account are seen only by that account; rows without one (a local file, an unsaved
 *   project) by all (D-078: this separates accounts, it is no confidentiality).
 */
import { sha256Text } from '../cloud/sha256';
import { db, requestPersistence, type DocRow } from './db';

export type VersionKind = 'named' | 'auto';
/** Why it was kept: by the user, on opening, hourly while writing, before merged changes, from a file. */
export type VersionReason = 'manual' | 'open' | 'hourly' | 'merge' | 'import';

export interface VersionStats {
  pages: number;
  scenes: number;
  words: number;
}

export interface VersionMeta extends VersionStats {
  /** The project it belongs to (`local:<path>`, `drive:<id>`, `shared:<pid>`, `mem:<id>`). */
  proj: string;
  /** The project's name when it was kept. */
  title: string;
  /** The version's name ('' = an automatic version without a name). */
  name: string;
  kind: VersionKind;
  reason: VersionReason;
  /** When it was kept (ms). */
  at: number;
  /** Bytes stored for the content (images not counted – they are shared). */
  size: number;
  /** SHA-256 of the content without its save stamp: the same content = the same print. */
  fp: string;
  /** The account that sees it; null = everybody (no account). */
  owner: string | null;
  /** Images it refers to (hashes of `vimg:` rows). */
  imgs: string[];
}

export interface VersionEntry extends VersionMeta {
  key: string;
  updatedAt: number;
}

export const VER = 'ver:';
export const VINF = 'vinf:';
export const VIMG = 'vimg:';
const IMG_REF = 'ezver-img:';
/** Images shorter than this stay inline (not worth a row). */
const IMG_MIN = 1024;

/**
 * Pruning of automatic versions: the last day's (the newest 60 of them), then the newest of each day for
 * 30 days – a busy day never takes the daily history.
 */
export const AUTO_ALL_MS = 24 * 3600_000;
export const AUTO_DAYS = 30;
export const AUTO_MAX = 60;
/** Automatic versions stop above this share of the storage quota. */
export const QUOTA_SHARE = 0.8;

const metaKey = (key: string) => VINF + key;
const imgKey = (hash: string) => VIMG + hash;
export const versionKey = (owner: string | null, at: number, salt: string) => `${VER}${owner ?? '~'}:${at.toString(36)}-${salt}`;

/** Sees a version: its own account's, or one of everybody. */
export const visibleTo = (m: Pick<VersionMeta, 'owner'>, viewer: string | null) => m.owner === null || (!!viewer && m.owner === viewer);

// ------------------------------------------------------------------ content

async function sha256(s: string): Promise<string> {
  // crypto.subtle only in a secure context (a web served over http has none): the same hash in JS then.
  if (typeof crypto === 'undefined' || !crypto.subtle) return sha256Text(s);
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

const isImage = (v: unknown): v is string => typeof v === 'string' && v.length >= IMG_MIN && v.startsWith('data:image/');

/** Every string of a JSON value mapped (objects and arrays rebuilt, the rest as is). */
function mapStrings(v: unknown, fn: (s: string) => string): unknown {
  if (typeof v === 'string') return fn(v);
  if (Array.isArray(v)) return v.map((x) => mapStrings(x, fn));
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[k] = mapStrings(x, fn);
    return out;
  }
  return v;
}

export interface Prepared {
  /** The project JSON with images replaced by references. */
  body: string;
  /** hash → image. */
  images: Map<string, string>;
  fp: string;
}

/** Splits a project JSON into its body and its images; the print ignores the save stamp (`rev`). */
export async function prepare(json: string): Promise<Prepared> {
  const parsed = JSON.parse(json) as unknown;
  const found: string[] = [];
  mapStrings(parsed, (s) => {
    if (isImage(s)) found.push(s);
    return s;
  });
  const images = new Map<string, string>();
  const byValue = new Map<string, string>();
  for (const s of found) {
    if (byValue.has(s)) continue;
    const h = await sha256(s);
    byValue.set(s, h);
    images.set(h, s);
  }
  const replaced = mapStrings(parsed, (s) => (byValue.has(s) ? IMG_REF + byValue.get(s)! : s));
  const body = JSON.stringify(replaced);
  let unstamped = replaced;
  if (replaced && typeof replaced === 'object' && !Array.isArray(replaced)) {
    const { rev: _rev, ...rest } = replaced as Record<string, unknown>;
    unstamped = rest;
  }
  return { body, images, fp: await sha256(JSON.stringify(unstamped)) };
}

/** The body with its images back; a reference without its image stays (never invented). */
export function restoreImages(body: string, images: Map<string, string>): string {
  const parsed = JSON.parse(body) as unknown;
  return JSON.stringify(
    mapStrings(parsed, (s) => {
      if (!s.startsWith(IMG_REF)) return s;
      return images.get(s.slice(IMG_REF.length)) ?? s;
    }),
  );
}

const canCompress = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

async function streamBytes(input: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([input as BlobPart]).stream().pipeThrough(stream as unknown as TransformStream<Uint8Array, Uint8Array>);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export async function compress(s: string): Promise<Uint8Array | null> {
  if (!canCompress()) return null;
  try {
    return await streamBytes(new TextEncoder().encode(s), new CompressionStream('gzip'));
  } catch {
    return null;
  }
}

export async function decompress(b: Uint8Array): Promise<string> {
  return new TextDecoder().decode(await streamBytes(b, new DecompressionStream('gzip')));
}

// ------------------------------------------------------------------ pruning (pure)

const dayOf = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};

/** Keys of automatic versions to remove (of one project): see AUTO_* above. Named ones never. */
export function pruneAuto(autos: readonly { key: string; at: number }[], now: number): string[] {
  const sorted = [...autos].sort((a, b) => b.at - a.at);
  const drop: string[] = [];
  const days = new Set<string>();
  let recent = 0;
  for (const v of sorted) {
    const age = now - v.at;
    if (age < AUTO_ALL_MS) {
      if (++recent > AUTO_MAX) drop.push(v.key);
    } else if (age < AUTO_DAYS * 24 * 3600_000 && !days.has(dayOf(v.at))) days.add(dayOf(v.at));
    else drop.push(v.key);
  }
  return drop;
}

// ------------------------------------------------------------------ storage

async function allMetas(): Promise<VersionEntry[]> {
  const rows = await db.docs.where('key').startsWith(VINF).toArray();
  const out: VersionEntry[] = [];
  for (const r of rows) {
    const m = r.info as VersionMeta | undefined;
    if (!m || typeof m !== 'object' || typeof m.proj !== 'string' || typeof m.at !== 'number') continue;
    out.push({ ...m, imgs: Array.isArray(m.imgs) ? m.imgs : [], key: r.key.slice(VINF.length), updatedAt: r.updatedAt });
  }
  return out;
}

/** Versions the viewer sees (of one project, or all), newest first. Unreadable storage: none. */
export async function listVersions(viewer: string | null, proj?: string): Promise<VersionEntry[]> {
  try {
    return (await allMetas()).filter((m) => visibleTo(m, viewer) && (proj === undefined || m.proj === proj)).sort((a, b) => b.at - a.at);
  } catch {
    return [];
  }
}

/** The storage is nearly full (automatic versions pause); unknown = not full. */
export async function storageNearlyFull(): Promise<boolean> {
  try {
    const s = typeof navigator !== 'undefined' ? (navigator as Navigator & { storage?: StorageManager }).storage : undefined;
    const e = await s?.estimate?.();
    return !!e && !!e.quota && (e.usage ?? 0) / e.quota > QUOTA_SHARE;
  } catch {
    return false;
  }
}

export interface AddVersion {
  proj: string;
  title: string;
  name: string;
  kind: VersionKind;
  reason: VersionReason;
  /** The project as JSON. */
  content: string;
  stats: VersionStats;
  owner: string | null;
}

/** 'account': the project's account is not signed in (decided by the app – no version then). */
export type AddResult = { kind: 'added'; key: string } | { kind: 'same' } | { kind: 'full' } | { kind: 'failed' } | { kind: 'account' };

/**
 * Keeps a version. An automatic one is not kept when the project's newest version has the same content,
 * or when the storage is nearly full; then the project's automatic versions are pruned.
 */
export async function addVersion(a: AddVersion, now = Date.now()): Promise<AddResult> {
  let prep: Prepared;
  try {
    prep = await prepare(a.content);
  } catch {
    return { kind: 'failed' };
  }
  if (a.kind === 'auto') {
    const latest = (await listVersions(a.owner, a.proj)).find((m) => m.owner === a.owner);
    if (latest && latest.fp === prep.fp) return { kind: 'same' };
    if (await storageNearlyFull()) return { kind: 'full' };
  }
  const packed = await compress(prep.body);
  const meta: VersionMeta = {
    proj: a.proj,
    title: a.title,
    name: a.name,
    kind: a.kind,
    reason: a.reason,
    at: now,
    size: packed ? packed.byteLength : prep.body.length,
    fp: prep.fp,
    owner: a.owner,
    imgs: [...prep.images.keys()],
    pages: a.stats.pages,
    scenes: a.stats.scenes,
    words: a.stats.words,
  };
  const key = versionKey(a.owner, now, Math.random().toString(36).slice(2, 10));
  try {
    await db.transaction('rw', db.docs, async () => {
      const row: DocRow = packed ? { key, state: packed, version: 'gzip', updatedAt: now } : { key, content: prep.body, updatedAt: now };
      await db.docs.add(row);
      await db.docs.put({ key: metaKey(key), info: meta, updatedAt: now });
      for (const [h, v] of prep.images) {
        if (!(await db.docs.get(imgKey(h)))) await db.docs.put({ key: imgKey(h), content: v, updatedAt: now });
      }
    });
  } catch {
    return { kind: 'failed' };
  }
  requestPersistence();
  if (a.kind === 'auto') await pruneProject(a.proj, a.owner, now);
  return { kind: 'added', key };
}

/**
 * Removes the rows of versions and the images nobody refers to any more – one transaction. `seen`: only
 * rows that are still automatic and unchanged since (pruning must never take a version named meanwhile).
 */
export async function removeRows(keys: string[], seen?: Map<string, number>): Promise<void> {
  if (!keys.length) return;
  await db.transaction('rw', db.docs, async () => {
    const metas = await allMetas();
    if (seen) {
      const still = new Set(metas.filter((m) => m.kind === 'auto' && seen.get(m.key) === m.updatedAt).map((m) => m.key));
      keys = keys.filter((k) => still.has(k));
      if (!keys.length) return;
    }
    const gone = new Set(keys);
    const candidates = new Set<string>();
    for (const m of metas) if (gone.has(m.key)) for (const h of m.imgs) candidates.add(h);
    for (const m of metas) if (!gone.has(m.key)) for (const h of m.imgs) candidates.delete(h);
    await db.docs.bulkDelete([...keys, ...keys.map(metaKey), ...[...candidates].map(imgKey)]);
  });
}

/** Prunes the automatic versions of a project of an owner (named ones never go). */
export async function pruneProject(proj: string, owner: string | null, now = Date.now()): Promise<number> {
  try {
    const autos = (await allMetas()).filter((m) => m.proj === proj && m.owner === owner && m.kind === 'auto');
    const drop = pruneAuto(autos, now);
    await removeRows(drop, new Map(autos.map((m) => [m.key, m.updatedAt])));
    return drop.length;
  } catch {
    return 0;
  }
}

/**
 * Prunes the automatic versions of every project on the device – also of projects that are not opened
 * any more (deleted, renamed outside the app, unsaved). Named ones never go. The number removed.
 */
export async function pruneAll(now = Date.now()): Promise<number> {
  try {
    const autos = (await allMetas()).filter((m) => m.kind === 'auto');
    const groups = new Map<string, VersionEntry[]>();
    for (const m of autos) {
      const g = `${m.owner ?? '~'}\u0000${m.proj}`;
      groups.set(g, [...(groups.get(g) ?? []), m]);
    }
    const drop = [...groups.values()].flatMap((g) => pruneAuto(g, now));
    await removeRows(drop, new Map(autos.map((m) => [m.key, m.updatedAt])));
    return drop.length;
  } catch {
    return 0;
  }
}

export interface ReadResult {
  /** The project JSON with its images back. */
  content: string;
  /** Images that are not on the device any more (their references stay in the content). */
  missing: number;
}

/** The version's project JSON (images back), or null (gone, not the viewer's, unreadable). */
export async function readVersion(key: string, viewer: string | null): Promise<ReadResult | null> {
  try {
    const metaRow = await db.docs.get(metaKey(key));
    const m = metaRow?.info as VersionMeta | undefined;
    if (!m || !visibleTo(m, viewer)) return null;
    const row = await db.docs.get(key);
    if (!row) return null;
    const body = row.state ? await decompress(row.state) : (row.content ?? null);
    if (body === null) return null;
    const images = new Map<string, string>();
    let missing = 0;
    for (const h of Array.isArray(m.imgs) ? m.imgs : []) {
      const img = await db.docs.get(imgKey(h));
      if (typeof img?.content === 'string') images.set(h, img.content);
      else missing++;
    }
    return { content: restoreImages(body, images), missing };
  } catch {
    return null;
  }
}

export type ChangeResult = 'done' | 'changed' | 'gone' | 'failed';

/** Changes the description of the row the user saw (same `updatedAt`), if the viewer sees it. */
async function changeMeta(key: string, seen: number, viewer: string | null, fn: (m: VersionMeta) => VersionMeta | null, now: number): Promise<ChangeResult> {
  try {
    let r: ChangeResult = 'gone';
    await db.transaction('rw', db.docs, async () => {
      const row = await db.docs.get(metaKey(key));
      const m = row?.info as VersionMeta | undefined;
      if (!row || !m || !visibleTo(m, viewer)) return;
      if (row.updatedAt !== seen) {
        r = 'changed';
        return;
      }
      const next = fn(m);
      if (next) await db.docs.put({ key: metaKey(key), info: next, updatedAt: now });
      r = 'done';
    });
    return r;
  } catch {
    return 'failed';
  }
}

/** Names a version (an automatic one becomes named – it is kept). */
export function nameVersion(key: string, seen: number, name: string, viewer: string | null, now = Date.now()): Promise<ChangeResult> {
  return changeMeta(key, seen, viewer, (m) => ({ ...m, name, kind: 'named' }), Math.max(now, seen + 1));
}

/** Deletes the version the user saw (same `updatedAt`) and the images only it referred to. */
export async function deleteVersion(key: string, seen: number, viewer: string | null): Promise<ChangeResult> {
  try {
    let r: ChangeResult = 'gone';
    await db.transaction('rw', db.docs, async () => {
      const row = await db.docs.get(metaKey(key));
      const m = row?.info as VersionMeta | undefined;
      if (!row || !m || !visibleTo(m, viewer)) return;
      if (row.updatedAt !== seen) {
        r = 'changed';
        return;
      }
      await removeRows([key]);
      r = 'done';
    });
    return r;
  } catch {
    return 'failed';
  }
}

/** The project moved (renamed in the app): its versions go with it. The number moved. */
export async function moveVersions(from: string, to: string): Promise<number> {
  if (from === to) return 0;
  try {
    let n = 0;
    await db.transaction('rw', db.docs, async () => {
      for (const m of await allMetas()) {
        if (m.proj !== from) continue;
        const { key, updatedAt, ...meta } = m;
        await db.docs.put({ key: metaKey(key), info: { ...meta, proj: to }, updatedAt: updatedAt + 1 });
        n++;
      }
    });
    return n;
  } catch {
    return 0;
  }
}
