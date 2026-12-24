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
 *   vdrv:<same key>           its copy on the owner's Google Drive (#184, D-125): DriveCopy – queued,
 *                             sent, or kept on the device only (why); not in `vinf` (an open dialog
 *                             would see the description change)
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
import { cleanShortText } from '../shorttext';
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
export const VDRV = 'vdrv:';
export const IMG_REF = 'ezver-img:';
/**
 * A version's content is never read past this many bytes (unpacked): a damaged or planted gzip that
 * unpacks without end stops here (D-125).
 */
export const MAX_VERSION_BYTES = 64 * 1024 * 1024;
/** Images put back into one version at most (bytes, every reference counted) and images a version lists. */
export const MAX_RESTORED_IMAGE_BYTES = 512 * 1024 * 1024;
export const MAX_VERSION_IMAGES = 2000;
/** Automatic versions waiting for Drive that pruning keeps (the newest ones; older waiting ones may go). */
export const HOLD_MAX = 30;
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
const driveKey = (key: string) => VDRV + key;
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
export function restoreImages(body: string, images: Map<string, string>, max = MAX_RESTORED_IMAGE_BYTES): string {
  const parsed = JSON.parse(body) as unknown;
  // A body referring to its images over and over never grows past the cap (a damaged or crafted row).
  let added = 0;
  return JSON.stringify(
    mapStrings(parsed, (s) => {
      if (!s.startsWith(IMG_REF)) return s;
      const img = images.get(s.slice(IMG_REF.length));
      if (img === undefined) return s;
      added += img.length;
      if (added > max) throw new Error('Verze je větší, než může být.');
      return img;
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

/** Unpacks a gzip read piece by piece: more than `max` bytes = an error (nothing larger is ever built). */
export async function decompress(b: Uint8Array, max = MAX_VERSION_BYTES): Promise<string> {
  const reader = new Blob([b as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>).getReader();
  const dec = new TextDecoder();
  let out = '';
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) {
      await reader.cancel().catch(() => undefined);
      throw new Error('Verze je větší, než může být.');
    }
    out += dec.decode(value, { stream: true });
  }
  return out + dec.decode();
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

const KINDS: readonly VersionKind[] = ['named', 'auto'];
const REASONS: readonly VersionReason[] = ['manual', 'open', 'hourly', 'merge', 'import'];
const HASH = /^[0-9a-f]{64}$/;
const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/**
 * A description as stored, checked field by field (D-125: never trusted as written – a damaged row or one
 * another program wrote must not break the list): texts short and clean, numbers numbers, kinds known.
 * An unknown kind counts as named (never pruned). Null = not a version's description.
 */
export function cleanMeta(v: unknown): VersionMeta | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Record<string, unknown>;
  if (typeof m.proj !== 'string' || !m.proj || m.proj.length > 4096 || typeof m.at !== 'number' || !Number.isFinite(m.at)) return null;
  const text = (s: unknown, max: number) => (typeof s === 'string' ? cleanShortText(s, max) : '');
  return {
    proj: m.proj,
    title: text(m.title, 200),
    name: text(m.name, 200),
    kind: KINDS.includes(m.kind as VersionKind) ? (m.kind as VersionKind) : 'named',
    reason: REASONS.includes(m.reason as VersionReason) ? (m.reason as VersionReason) : 'manual',
    at: m.at,
    size: count(m.size),
    fp: typeof m.fp === 'string' && HASH.test(m.fp) ? m.fp : '',
    owner: typeof m.owner === 'string' && m.owner ? m.owner : null,
    imgs: Array.isArray(m.imgs) ? m.imgs.filter((h): h is string => typeof h === 'string' && HASH.test(h)).slice(0, MAX_VERSION_IMAGES) : [],
    pages: count(m.pages),
    scenes: count(m.scenes),
    words: count(m.words),
  };
}

async function allMetas(): Promise<VersionEntry[]> {
  const rows = await db.docs.where('key').startsWith(VINF).toArray();
  const out: VersionEntry[] = [];
  for (const r of rows) {
    const m = cleanMeta(r.info);
    if (m) out.push({ ...m, key: r.key.slice(VINF.length), updatedAt: r.updatedAt });
  }
  return out;
}

// ------------------------------------------------------------------ the copy on Drive (#184, D-125)

/** Where a version's copy on Drive stands: queued, sent, or kept on the device only (and why). */
export type DriveCopyState = 'pending' | 'sent' | 'local' | 'limit' | 'full';

/**
 * Why a copy stays on the device only: larger than Drive versions may be, the project's versions over
 * their limit, a full Drive, an image missing on the device, a damaged version, not the account's own
 * project, Drive versions turned off, refused by Drive, an upload that never started, or its file on
 * Drive gone (trashed or deleted there).
 */
export type DriveWhy = 'size' | 'limit' | 'full' | 'missing-image' | 'damaged' | 'not-own' | 'off' | 'denied' | 'upload' | 'drive-gone';

export interface DriveCopy {
  state: DriveCopyState;
  proj: string;
  owner: string;
  kind: VersionKind;
  /** When the version was kept (ms) and its day in UTC (one automatic version a day goes to Drive). */
  at: number;
  day: string;
  fp: string;
  /** The ID generated for its file (kept from the first attempt: a retry never makes a second file). */
  id?: string;
  /** Its file on Drive once sent. */
  fileId?: string;
  /** Why it stays on the device only (states local, limit, full). */
  why?: DriveWhy;
  /** The name and kind its file on Drive has (as last sent): another one on the device = sent again (renamed). */
  sentName?: string;
  sentKind?: VersionKind;
}

const utcDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/** The copy rows of the device (checked; a damaged one is skipped). */
async function allCopies(): Promise<Map<string, DriveCopy>> {
  const out = new Map<string, DriveCopy>();
  for (const r of await db.docs.where('key').startsWith(VDRV).toArray()) {
    const c = r.info as DriveCopy | undefined;
    if (!c || typeof c !== 'object' || typeof c.proj !== 'string' || typeof c.owner !== 'string' || typeof c.at !== 'number' || typeof c.state !== 'string') continue;
    out.set(r.key.slice(VDRV.length), c);
  }
  return out;
}

/** A version's copy row, or null. */
export async function driveCopy(key: string): Promise<DriveCopy | null> {
  try {
    const c = (await db.docs.get(driveKey(key)))?.info as DriveCopy | undefined;
    return c && typeof c === 'object' && typeof c.state === 'string' ? c : null;
  } catch {
    return null;
  }
}

/** Removes the copy row of a version no longer on the device (nothing left to send). */
export async function dropDriveCopy(key: string): Promise<void> {
  await db.transaction('rw', db.docs, async () => {
    if (!(await db.docs.get(metaKey(key)))) await db.docs.delete(driveKey(key));
  });
}

/**
 * Keeps a generated Drive file ID for the version unless one is kept already: the kept one (another
 * window's first wins), or null when the version is gone.
 */
export async function keepDriveId(key: string, id: string): Promise<string | null> {
  let out: string | null = null;
  await db.transaction('rw', db.docs, async () => {
    const row = await db.docs.get(driveKey(key));
    const c = row?.info as DriveCopy | undefined;
    if (!row || !c || !(await db.docs.get(metaKey(key)))) return;
    if (typeof c.id === 'string' && c.id) {
      out = c.id;
      return;
    }
    await db.docs.put({ key: driveKey(key), info: { ...c, id }, updatedAt: Date.now() });
    out = id;
  });
  return out;
}

/** Changes a version's copy row (only while the version is still on the device). False = gone. */
export async function setDriveCopy(key: string, change: Partial<DriveCopy>): Promise<boolean> {
  let ok = false;
  await db.transaction('rw', db.docs, async () => {
    const row = await db.docs.get(driveKey(key));
    const c = row?.info as DriveCopy | undefined;
    if (!row || !c || !(await db.docs.get(metaKey(key)))) return;
    await db.docs.put({ key: driveKey(key), info: { ...c, ...change }, updatedAt: Date.now() });
    ok = true;
  });
  return ok;
}

/**
 * Goes to Drive: a named version always; an automatic one only as the first of its day (UTC) with other
 * content than the project's newest one queued or sent (one a day, D-125).
 */
async function forDrive(a: AddVersion, fp: string, now: number): Promise<boolean> {
  if (a.kind === 'named') return true;
  const mine = [...(await allCopies()).values()].filter((c) => c.proj === a.proj && c.owner === a.owner);
  // At most one try a day: also one kept on the device (not the account's project, a limit, a full Drive).
  if (mine.some((c) => c.kind === 'auto' && c.day === utcDay(now))) return false;
  const newest = mine.filter((c) => c.state === 'pending' || c.state === 'sent').sort((x, y) => y.at - x.at)[0];
  return !newest || newest.fp !== fp;
}

/**
 * Keys of automatic versions waiting for Drive that pruning keeps: the newest HOLD_MAX (named ones are
 * never pruned, so they never take a place).
 */
async function held(): Promise<Set<string>> {
  try {
    const waiting = [...(await allCopies())].filter(([, c]) => c.state === 'pending' && c.kind === 'auto').sort((x, y) => y[1].at - x[1].at);
    return new Set(waiting.slice(0, HOLD_MAX).map(([k]) => k));
  } catch {
    return new Set();
  }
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

/**
 * Keeping the version on Drive too (#184): `enqueue` adds the version's outbox item in one transaction
 * with what `write` writes (SyncQueue.enqueue with a guard). Given only for a project on the owner's
 * Drive, under its signed-in account, with Drive versions on.
 */
export interface VersionToDrive {
  enqueue: (key: string, write: () => Promise<boolean>) => Promise<boolean>;
}

/** 'account': the project's account is not signed in (decided by the app – no version then). */
export type AddResult = { kind: 'added'; key: string } | { kind: 'same' } | { kind: 'full' } | { kind: 'failed' } | { kind: 'account' };

/**
 * Keeps a version. An automatic one is not kept when the project's newest version has the same content,
 * or when the storage is nearly full; then the project's automatic versions are pruned.
 */
export async function addVersion(a: AddVersion, now = Date.now(), drive?: VersionToDrive): Promise<AddResult> {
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
  const write = async () => {
    const row: DocRow = packed ? { key, state: packed, version: 'gzip', updatedAt: now } : { key, content: prep.body, updatedAt: now };
    await db.docs.add(row);
    await db.docs.put({ key: metaKey(key), info: meta, updatedAt: now });
    for (const [h, v] of prep.images) {
      if (!(await db.docs.get(imgKey(h)))) await db.docs.put({ key: imgKey(h), content: v, updatedAt: now });
    }
  };
  // On Drive too: the version and its outbox item in one transaction (both or neither).
  const toDrive = drive && a.owner && a.proj.startsWith('drive:') && (await forDrive(a, prep.fp, now).catch(() => false)) ? drive : null;
  let queued = false;
  if (toDrive && a.owner) {
    const copy: DriveCopy = { state: 'pending', proj: a.proj, owner: a.owner, kind: a.kind, at: now, day: utcDay(now), fp: prep.fp };
    queued = await toDrive
      .enqueue(key, async () => {
        await write();
        await db.docs.put({ key: driveKey(key), info: copy, updatedAt: now });
        return true;
      })
      .catch(() => false);
  }
  // Not queued (no Drive, or the outbox could not be written): the version is kept on the device anyway.
  if (!queued) {
    try {
      await db.transaction('rw', db.docs, write);
    } catch {
      return { kind: 'failed' };
    }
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
    // Its Drive copy row too (a queued copy then finds the version gone and is dropped; one on Drive stays there).
    await db.docs.bulkDelete([...keys, ...keys.map(metaKey), ...keys.map(driveKey), ...[...candidates].map(imgKey)]);
  });
}

/** Prunes the automatic versions of a project of an owner (named ones never go). */
export async function pruneProject(proj: string, owner: string | null, now = Date.now()): Promise<number> {
  try {
    const autos = (await allMetas()).filter((m) => m.proj === proj && m.owner === owner && m.kind === 'auto');
    // Waiting for Drive: kept until sent (D-125).
    const keep = await held();
    const drop = pruneAuto(autos, now).filter((k) => !keep.has(k));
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
    const keep = await held();
    const drop = [...groups.values()].flatMap((g) => pruneAuto(g, now)).filter((k) => !keep.has(k));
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
  /** Its description (checked). */
  meta: VersionMeta;
}

/** For the versions' window: why there is nothing (#659); a storage error reads as gone. */
export const readVersionOrWhy = (key: string, viewer: string | null): Promise<ReadResult | 'gone' | 'damaged'> => readVersionForDrive(key, viewer).catch(() => 'gone' as const);

/** The version's project JSON (images back), or null (gone, not the viewer's, unreadable). */
export async function readVersion(key: string, viewer: string | null): Promise<ReadResult | null> {
  try {
    const r = await readVersionForDrive(key, viewer);
    return typeof r === 'string' ? null : r;
  } catch {
    return null;
  }
}

/**
 * readVersion telling why there is nothing: 'gone' (deleted, or not the viewer's), 'damaged' (a row
 * that can never be read). A storage error throws (passing: the outbox tries again).
 */
export async function readVersionForDrive(key: string, viewer: string | null): Promise<ReadResult | 'gone' | 'damaged'> {
  const metaRow = await db.docs.get(metaKey(key));
  if (!metaRow) return 'gone';
  const m = cleanMeta(metaRow.info);
  if (!m) return 'damaged';
  if (!visibleTo(m, viewer)) return 'gone';
  const row = await db.docs.get(key);
  if (!row) return 'gone';
  let body: string | null;
  try {
    body = row.state ? await decompress(row.state) : (row.content ?? null);
  } catch {
    return 'damaged';
  }
  if (body === null || body.length > MAX_VERSION_BYTES) return 'damaged';
  const images = new Map<string, string>();
  let missing = 0;
  for (const h of m.imgs) {
    const img = await db.docs.get(imgKey(h));
    // Only an image whose content is its print (the project's own image: its type as the project had it,
    // D-125; shown only through the app's own checks).
    if (typeof img?.content === 'string' && img.content.startsWith('data:image/') && (await sha256(img.content)) === h) images.set(h, img.content);
    else missing++;
  }
  try {
    return { content: restoreImages(body, images), missing, meta: m };
  } catch {
    return 'damaged';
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
export async function nameVersion(key: string, seen: number, name: string, viewer: string | null, now = Date.now(), drive?: VersionToDrive): Promise<ChangeResult> {
  const r = await changeMeta(key, seen, viewer, (m) => ({ ...m, name, kind: 'named' }), Math.max(now, seen + 1));
  // Named now: it goes to Drive like every named one (D-125); one there already gets its new name (also
  // offline: through the outbox, owner's decision 2A).
  if (r === 'done' && drive) await queueCopy(key, viewer, drive, now, false).catch(() => false);
  return r;
}

/**
 * Queues a version for Drive (its project on Drive, the viewer's own): one not sent yet (named, or
 * `retry` = the user asked again) as a new upload; one sent already for its name to be sent again.
 * One queued already gets another item (a delivery running now may have read the old name).
 */
async function queueCopy(key: string, viewer: string | null, drive: VersionToDrive, now: number, retry: boolean, anew = false): Promise<boolean> {
  const m = cleanMeta((await db.docs.get(metaKey(key)))?.info);
  if (!m || !m.owner || m.owner !== viewer || !m.proj.startsWith('drive:')) return false;
  if (!retry && m.kind !== 'named') return false;
  return drive.enqueue(key, async () => {
    const meta = cleanMeta((await db.docs.get(metaKey(key)))?.info);
    if (!meta) return false;
    const c = (await db.docs.get(driveKey(key)))?.info as DriveCopy | undefined;
    let copy: DriveCopy;
    if (!anew && c && typeof c === 'object' && (c.state === 'pending' || c.state === 'sent')) copy = { ...c, kind: meta.kind };
    else {
      const { why: _why, fileId: _fileId, sentName: _n, sentKind: _k, ...rest } = c && typeof c === 'object' ? c : ({} as Partial<DriveCopy>);
      // Sent anew (its file gone from Drive): a new file, never the old ID.
      const { id: _id, ...kept } = rest;
      copy = { ...(anew ? kept : rest), state: 'pending', proj: meta.proj, owner: m.owner!, kind: meta.kind, at: meta.at, day: utcDay(meta.at), fp: meta.fp, ...(!anew && c?.id ? { id: c.id } : {}) };
    }
    await db.docs.put({ key: driveKey(key), info: copy, updatedAt: now });
    return true;
  });
}

/**
 * The user asks again for a version kept on the device only to go to Drive ("Zkusit znovu odeslat"):
 * false = not one that may (not the viewer's, not a Drive project's, queued, or sent and still there).
 * `gone`: sent, but its file is not on Drive any more (the dialog's listing says so) – sent anew.
 */
export async function retryDriveCopy(key: string, viewer: string | null, drive: VersionToDrive, now = Date.now(), gone = false): Promise<boolean> {
  const c = await driveCopy(key);
  if (c && (c.state === 'pending' || (c.state === 'sent' && !gone))) return false;
  return queueCopy(key, viewer, drive, now, true, !!c && c.state === 'sent').catch(() => false);
}

/**
 * Once a run (owner's decision 7A, 2A after G4): the viewer's named versions kept on the device because
 * Drive was full or their limit reached are queued again; named ones sent whose file on Drive does not
 * have their name yet (renamed while Drive versions were off, or sent before names went to Drive) get it.
 * The number queued.
 */
export async function retryNamedCopies(viewer: string | null, drive: (proj: string) => VersionToDrive | undefined, now = Date.now()): Promise<number> {
  if (!viewer) return 0;
  let n = 0;
  try {
    for (const [key, c] of await allCopies()) {
      if (c.owner !== viewer) continue;
      // The version's own kind (named on the device even when its copy row still says auto).
      const m = cleanMeta((await db.docs.get(metaKey(key)))?.info);
      if (!m || m.kind !== 'named') continue;
      const held = c.state === 'full' || c.state === 'limit';
      const unnamed = c.state === 'sent' && (c.sentKind !== 'named' || c.sentName !== m.name);
      if (!held && !unnamed) continue;
      const to = drive(c.proj);
      if (to && (await queueCopy(key, viewer, to, now, true).catch(() => false))) n++;
    }
  } catch {
    /* nothing this run */
  }
  return n;
}

/** The copy rows of the viewer's versions of a project (the dialog's sources). */
export async function driveCopiesOf(viewer: string | null, proj: string): Promise<Map<string, DriveCopy>> {
  const out = new Map<string, DriveCopy>();
  if (!viewer) return out;
  try {
    for (const [k, c] of await allCopies()) if (c.owner === viewer && c.proj === proj) out.set(k, c);
  } catch {
    /* none */
  }
  return out;
}

/** A version's description as stored (checked), if the viewer sees it. */
export async function versionMeta(key: string, viewer: string | null): Promise<VersionEntry | null> {
  const row = await db.docs.get(metaKey(key));
  const m = cleanMeta(row?.info);
  return row && m && visibleTo(m, viewer) ? { ...m, key, updatedAt: row.updatedAt } : null;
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
