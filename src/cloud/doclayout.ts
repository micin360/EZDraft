/**
 * Images in the shared document (D-084, variant A): pure helpers of the layout layer under
 * `SyncEngine`. The project model, `projectEntries`, files and merges never see this layout.
 *
 *  - inline (every document so far): an image is a data: URL inside its item –
 *    `bible/<id>` { …, images: [url, …] }, `beats/<id>` { …, image: url }
 *  - split: the item without its data: URL images, the references next to it and every image once,
 *    by its content address:
 *      `bimg/<id>`    JSON array of addresses (the order of the images; duplicates allowed)
 *      `beatimg/<id>` JSON address, or null (the beat has no image)
 *      `shotimg/<id>` JSON address, or null (the shot has no image – #271, D-144; like a beat)
 *      `img/<h>`      the data: URL itself (raw, not JSON)
 *    An image paragraph of the script (#359, D-177) always works this way: its element in `blocks` carries
 *    `img` = JSON { src: address, w, h, size? }, the picture is in `img/<h>`.
 *    An address is `1.` + the first 128 bits of the SHA-256 of the data: URL (hex). It is checked on
 *    every read: an image whose content does not give its address is never used.
 *
 * Phase 1 (`WRITE_SPLIT` false): items already split are edited split, nothing is converted and no
 * image is deleted. Phase 2 (true): items with images are written split and unused images removed.
 */
import { sha256Text } from './sha256';

/** Phase 2 – writing the split layout (on since the release of #61/#30 – user's decision 2026-12-06, D-084). */
export const WRITE_SPLIT = true;

/** inline: never split (merges); follow: split only what the document has split (phase 1); split: phase 2. */
export type ImageMode = 'inline' | 'follow' | 'split';
export const DEFAULT_IMAGE_MODE: ImageMode = WRITE_SPLIT ? 'split' : 'follow';

/**
 * `layout/img` = 1: the owner opened the project with a version that reads the split layout – only then
 * does phase 2 convert items (an owner with an earlier version would lose their images, D-084).
 */
export const LAYOUT_MAP = 'layout';
/** `imggone/<h>` = when an image was first seen unused (ms): removed only after `IMG_GRACE_MS`. */
export const GONE_MAP = 'imggone';
export const IMG_GRACE_MS = 24 * 3600_000;

/** Collections of references (JSON) and the map of the images (raw data: URLs). */
export const REF_COLLECTIONS = ['bimg', 'beatimg', 'shotimg'] as const;
export type RefCollection = (typeof REF_COLLECTIONS)[number];
export const IMG_MAP = 'img';
/** Collections whose items may have split images: Bible items (a list), beats and shots (one image each). */
export const IMAGE_COLLECTIONS = ['bible', 'beats', 'shots'] as const;
export type ImageCollection = (typeof IMAGE_COLLECTIONS)[number];
export const isImageCollection = (col: string): col is ImageCollection => (IMAGE_COLLECTIONS as readonly string[]).includes(col);
export const refCollection = (col: ImageCollection): RefCollection => (col === 'bible' ? 'bimg' : col === 'beats' ? 'beatimg' : 'shotimg');

const ADDRESS = /^1\.[0-9a-f]{32}$/;
/** An address of the schema this version knows (others – a later version's – are kept, never deleted). */
export const isAddress = (h: unknown): h is string => typeof h === 'string' && ADDRESS.test(h);
export const isImageData = (s: unknown): s is string => typeof s === 'string' && s.startsWith('data:image/');

/**
 * Addresses of image strings, in two generations: `rotate()` (after each read) forgets what was not
 * used since the previous one, so the cache only holds strings that are in memory anyway.
 */
class AddressCache {
  private cur = new Map<string, string>();
  private prev = new Map<string, string>();
  of(s: string): string {
    let h = this.cur.get(s);
    if (h) return h;
    h = this.prev.get(s) ?? `1.${sha256Text(s).slice(0, 32)}`;
    this.cur.set(s, h);
    return h;
  }
  rotate() {
    this.prev = this.cur;
    this.cur = new Map();
  }
}
const cache = new AddressCache();

/** The content address of a data: URL. */
export const imageAddress = (s: string) => cache.of(s);
export const rotateAddresses = () => cache.rotate();

/** `raw` stored under `h` is a valid image: a data: URL whose content gives exactly that address. */
export const validImage = (h: string, raw: unknown): raw is string => isAddress(h) && isImageData(raw) && imageAddress(raw) === h;

/**
 * Every data: URL image of a project (Bible, beats, shots and the script's image paragraphs – #359, D-177) by
 * address – the local copy to repair from, and what the cleanup never removes.
 */
export function imagesByAddress(p: { bible: { entities: { images?: unknown }[] }; beatBoard: { beats: { image?: unknown }[] }; shots?: { image?: unknown }[]; scriptImages?: Readonly<Record<string, string>> }): Map<string, string> {
  const out = new Map<string, string>();
  // Taken as they are (the address is checked before one is written into the document).
  for (const [h, s] of Object.entries(p.scriptImages ?? {})) if (isAddress(h) && isImageData(s)) out.set(h, s);
  for (const e of p.bible.entities) if (Array.isArray(e.images)) for (const s of e.images) if (isImageData(s)) out.set(imageAddress(s), s);
  for (const b of p.beatBoard.beats) if (isImageData(b.image)) out.set(imageAddress(b.image), b.image);
  for (const x of p.shots ?? []) if (isImageData(x.image)) out.set(imageAddress(x.image), x.image);
  return out;
}

/** References as read from a `bimg` / `beatimg` / `shotimg` value: the strings (other values are junk, skipped). */
export function refList(col: RefCollection, v: unknown): string[] {
  if (col !== 'bimg') return typeof v === 'string' ? [v] : [];
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Most bytes of REPEATED split images one read joins into the project (each address's first occurrence
 * is free – its bytes are in the document anyway): a few bytes of repeated references never become
 * hundreds of megabytes (G4). Beyond it only what the local project's item itself has is shown.
 */
export const MAX_JOIN_BYTES = 64 * 1024 * 1024;

/**
 * `refs` with the references the user never saw put back where they were (`unseen` by position,
 * ascending) – one pass, however many there are. One the user's references now have is not added again
 * (they set that image themselves); repeated unseen ones all stay (an item may show an image twice).
 */
export function reinsert(refs: string[], unseen: { pos: number; h: string }[]): string[] {
  const has = new Set(refs);
  const out: string[] = [];
  let i = 0;
  for (const u of unseen) {
    if (has.has(u.h)) continue;
    while (out.length < u.pos && i < refs.length) out.push(refs[i++]);
    out.push(u.h);
  }
  while (i < refs.length) out.push(refs[i++]);
  return out;
}
