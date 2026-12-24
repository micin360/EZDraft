/**
 * The last versions of a Drive project this device's work was made from (#641, D-230): when another device's
 * save overwrote this one's (or the other way round), the two are merged against the version both come from.
 * Only a store of contents – that a version is here never means the work on hand contains it.
 *
 *   hist:drive:<uid>:<file>       the versions, newest first (without their contents)
 *   hver:drive:<uid>:<file>:<id>  one content, its big data: URLs replaced by their hash
 *   himg:drive:<uid>:<file>       those data: URLs, each once
 *
 * Limited per project (HISTORY_MAX_CHARS with the pictures counted) and altogether (sweepHistory): a big project
 * keeps fewer – a missing version ends as a conflict copy, never as a silent loss.
 */
import { valueHash } from '../conflicts';
import { contentId, type Line, readLine } from './drivelineage';
import { db, keysWithPrefix } from './db';

const HIST = 'hist:drive:';
export const historyKey = (uid: string, fileId: string) => `${HIST}${uid}:${fileId}`;
const versionKey = (uid: string, fileId: string, h: string) => `hver:drive:${uid}:${fileId}:${h}`;
export const historyImagesKey = (uid: string, fileId: string) => `himg:drive:${uid}:${fileId}`;
const HISTORY_MAX = 12;
const HISTORY_MAX_CHARS = 16_000_000;
let maxChars = HISTORY_MAX_CHARS;
/** Tests only. */
export function setHistoryCapForTests(n = HISTORY_MAX_CHARS) {
  maxChars = n;
}

interface Entry extends Line {
  /** Characters of its content without the pictures. */
  size: number;
  /** Hashes of the data: URLs left out of it. */
  img: string[];
}
/** A version known on this device, its content read when needed. */
export interface Known extends Line {
  content(): Promise<string | null>;
}

const BIG = /"(data:[^"\\]{4096,})"/g;
const HOLE = /"@@ezd:([0-9a-z]+)@@"/g;

function pack(content: string): { body: string; images: Map<string, string> } {
  const images = new Map<string, string>();
  const body = content.replace(BIG, (_m, url: string) => {
    const k = valueHash(url);
    images.set(k, url);
    return `"@@ezd:${k}@@"`;
  });
  return { body, images };
}

const entriesOf = (row: { info?: unknown } | undefined): Entry[] => {
  const list = (row?.info as { list?: unknown } | undefined)?.list;
  return Array.isArray(list) ? (list as Entry[]).filter((e) => typeof e?.size === 'number' && Array.isArray(e.img) && !!readLine(e)) : [];
};
const imagesOf = (row: { info?: unknown } | undefined) => ((row?.info as { images?: Record<string, string> } | undefined)?.images ?? {}) as Record<string, string>;

/** Adds versions (the newest first) – inside the caller's transaction over `docs`. */
export async function pushHistory(uid: string, fileId: string, add: (Line & { content: string })[]): Promise<void> {
  if (!add.length) return;
  const old = entriesOf(await db.docs.get(historyKey(uid, fileId)));
  const fresh = new Map<string, string>();
  const bodies = new Map<string, string>();
  const list: Entry[] = [];
  for (const a of add) {
    if (list.some((e) => e.h === a.h)) continue;
    const { body, images } = pack(a.content);
    for (const [k, v] of images) fresh.set(k, v);
    bodies.set(a.h, body);
    list.push({ h: a.h, seen: a.seen, anc: a.anc, ...(a.raw ? { raw: true } : {}), size: body.length, img: [...images.keys()] });
  }
  for (const e of old) if (!list.some((x) => x.h === e.h)) list.push(e);
  const had = new Set(old.flatMap((e) => e.img));
  const row = had.size || fresh.size ? imagesOf(await db.docs.get(historyImagesKey(uid, fileId))) : {};
  const get = (k: string) => fresh.get(k) ?? row[k];
  const kept: Entry[] = [];
  const used = new Set<string>();
  let size = 0;
  for (const e of list) {
    if (kept.length >= HISTORY_MAX) break;
    const more = e.img.filter((k) => !used.has(k));
    // A picture lost = the version can't be put together again.
    if (more.some((k) => get(k) === undefined)) continue;
    const next = size + e.size + more.reduce((n, k) => n + get(k)!.length, 0);
    if (next > maxChars) break;
    size = next;
    for (const k of more) used.add(k);
    kept.push(e);
  }
  const now = Date.now();
  await db.docs.put({ key: historyKey(uid, fileId), info: { list: kept, size }, updatedAt: now });
  const stays = new Set(kept.map((e) => e.h));
  for (const [h, body] of bodies) if (stays.has(h)) await db.docs.put({ key: versionKey(uid, fileId, h), content: body, updatedAt: now });
  await db.docs.bulkDelete(old.filter((e) => !stays.has(e.h)).map((e) => versionKey(uid, fileId, e.h)));
  if (used.size !== Object.keys(row).length || [...used].some((k) => row[k] === undefined)) {
    if (used.size) await db.docs.put({ key: historyImagesKey(uid, fileId), info: { images: Object.fromEntries([...used].map((k) => [k, get(k)!])) }, updatedAt: now });
    else await db.docs.delete(historyImagesKey(uid, fileId));
  }
}

/** The versions kept, newest first; an unreadable storage = none. */
export async function readHistory(uid: string, fileId: string): Promise<Known[]> {
  try {
    return entriesOf(await db.docs.get(historyKey(uid, fileId))).map((e) => ({
      h: e.h,
      seen: e.seen,
      anc: e.anc,
      ...(e.raw ? { raw: true } : {}),
      content: async () => {
        const body = (await db.docs.get(versionKey(uid, fileId, e.h)).catch(() => undefined))?.content;
        if (body === undefined) return null;
        const images = e.img.length ? imagesOf(await db.docs.get(historyImagesKey(uid, fileId)).catch(() => undefined)) : {};
        const s = body.replace(HOLE, (m, k: string) => (images[k] === undefined ? m : `"${images[k]}"`));
        // Exactly what it was, or not used at all.
        return (await contentId(s)) === e.h ? s : null;
      },
    }));
  } catch {
    return [];
  }
}

/** Drops a project's versions – inside the caller's transaction over `docs` or alone. */
export async function dropHistory(uid: string, fileId: string): Promise<void> {
  const list = entriesOf(await db.docs.get(historyKey(uid, fileId)));
  await db.docs.bulkDelete([historyKey(uid, fileId), historyImagesKey(uid, fileId), ...list.map((e) => versionKey(uid, fileId, e.h))]);
}

const SWEEP_MS = 30 * 24 * 3600_000;
const ALL_MAX_CHARS = 64_000_000;
/** Versions of projects not saved here for 30 days are dropped (Drive keeps its revisions about as long), and the oldest projects' above the limit for all – of every account. */
export async function sweepHistory(now = Date.now(), max = ALL_MAX_CHARS): Promise<void> {
  const all: { uid: string; fileId: string; at: number; size: number }[] = [];
  for (const key of await keysWithPrefix(HIST)) {
    const row = await db.docs.get(key);
    const id = key.slice(HIST.length);
    const cut = id.lastIndexOf(':');
    if (row) all.push({ uid: id.slice(0, cut), fileId: id.slice(cut + 1), at: row.updatedAt, size: Number((row.info as { size?: unknown } | undefined)?.size) || 0 });
  }
  let total = 0;
  for (const x of all.sort((a, b) => b.at - a.at)) {
    total += x.size;
    if (now - x.at > SWEEP_MS || total > max) await db.transaction('rw', db.docs, () => dropHistory(x.uid, x.fileId));
  }
}

/** The storage is full: every version kept only to help merging goes, the work itself needs the room. False = there was none. */
export async function freeHistory(): Promise<boolean> {
  try {
    const keys = (await Promise.all([HIST, 'hver:drive:', 'himg:drive:'].map(keysWithPrefix))).flat();
    await db.docs.bulkDelete(keys);
    return keys.length > 0;
  } catch {
    return false;
  }
}
