/**
 * Images in the script (#359, D-177): an image paragraph is an element of type `image` whose text is the
 * caption under the picture and whose `img` names the picture by its content address (D-084) with its size
 * in pixels and its width on the page. The pictures themselves are in the project's `scriptImages`
 * (address -> data: URL), each once however many paragraphs show it; in the shared document they are in
 * the `img/<address>` map next to the Bible's, beats' and shots' images, and the element carries only the
 * reference – editing a caption never sends the picture again.
 *
 * Pure logic, no DOM (testable in Node): validation, the box a picture takes on the page (the pagination,
 * the editor and the print draw the same box), the limits and the images a script uses. The session's own
 * copy of every picture seen (`rememberImage`) lets Zpět bring back a deleted image paragraph with its
 * picture after the project was saved or a collaborator's change was read.
 */
import type { Block } from './types';
import { imageAddress, isAddress, isImageData } from './cloud/doclayout';
import { dataUrlBytes } from './imagefit';

/** The width of an image on the page: a share of the text column (absent = 100 %). */
export type ImageSize = 25 | 50 | 75;
export const IMAGE_SIZES: readonly (ImageSize | 100)[] = [25, 50, 75, 100];

/** What an image paragraph shows: the picture's address, its size in pixels and its width on the page. */
export interface BlockImage {
  src: string;
  w: number;
  h: number;
  size?: ImageSize;
}

/** Longer side of an inserted picture (owner's decision 2026-12-22, Q1 c – print quality). */
export const SCRIPT_IMAGE_PX = 2400;
/** One inserted picture at most (its bytes; D-106's way of fitting, with this limit – Q1 c). */
export const SCRIPT_IMAGE_BYTES = 2 * 1024 * 1024;
/** At most this many pictures in one script (proposed, the owner decides – PR of #359). */
export const MAX_SCRIPT_IMAGES = 100;
/** At most this many bytes of pictures in one script, all together (proposed; = MAX_JOIN_BYTES of D-084). */
export const MAX_SCRIPT_IMAGE_BYTES = 64 * 1024 * 1024;

/** The text column (inches) and lines per inch the pagination counts in (paginate.ts GEOMETRY). */
const COLUMN_IN = 6;
const LINES_PER_IN = 6;
/** The tallest picture (inches): it always fits on a page of any size and fitted layout (D-148). */
export const MAX_IMAGE_IN = 7.5;
/** Lines of the box of an image paragraph whose picture is not known (a damaged element): a placeholder. */
export const MISSING_IMAGE_LINES = 3;

const PX_MAX = 100_000;
const isPx = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= PX_MAX;

/** A valid image reference, or undefined (a stray value never breaks the script). */
export function cleanBlockImage(v: unknown): BlockImage | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const x = v as Record<string, unknown>;
  if (!isAddress(x.src) || !isPx(x.w) || !isPx(x.h)) return undefined;
  const out: BlockImage = { src: x.src, w: x.w, h: x.h };
  if (x.size === 25 || x.size === 50 || x.size === 75) out.size = x.size;
  return out;
}

/**
 * The project's pictures: entries of a known address with a data: URL image (others left out). The content
 * is not hashed here (a whole script's pictures would cost seconds on every open): the shared document
 * checks it before it writes or reads one (D-084). Absent or empty = undefined.
 */
export function cleanScriptImages(v: unknown): Record<string, string> | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Record<string, string> = {};
  let n = 0;
  for (const [k, d] of Object.entries(v as Record<string, unknown>)) {
    if (!isAddress(k) || !isImageData(d)) continue;
    out[k] = d;
    n++;
  }
  return n ? out : undefined;
}

/** An image reference as one comparable string ('' = none) – the keys of merges, prints and undo. */
export const imageKey = (img: BlockImage | undefined): string => (img ? `${img.src}|${img.w}|${img.h}|${img.size ?? 100}` : '');
export const sameImage = (a: BlockImage | undefined, b: BlockImage | undefined): boolean => imageKey(a) === imageKey(b);
/** The reference read back from its key (undo, merges); '' or a broken key = none. */
export function imageFromKey(k: string): BlockImage | undefined {
  const [src, w, h, size] = k.split('|');
  return cleanBlockImage({ src, w: Number(w), h: Number(h), ...(size && size !== '100' ? { size: Number(size) } : {}) });
}

/** The box of a picture on the page: its width (inches) and its height in script lines. */
export interface ImageBox {
  width: number;
  lines: number;
}

/**
 * The box of an image paragraph's picture: the chosen share of the 6" column, the height by the picture's
 * proportions – a picture taller than MAX_IMAGE_IN is made narrower (never cut, never stretched). The height
 * is whole lines (the pagination counts lines); the picture is drawn centred in it, its proportions kept.
 */
export function imageBox(img: BlockImage | undefined): ImageBox {
  if (!img) return { width: COLUMN_IN, lines: MISSING_IMAGE_LINES };
  let width = (COLUMN_IN * (img.size ?? 100)) / 100;
  let height = (width * img.h) / img.w;
  if (height > MAX_IMAGE_IN) {
    height = MAX_IMAGE_IN;
    width = (height * img.w) / img.h;
  }
  // The rounding guards against float errors (an exact 7.5" is 45 lines, not 46).
  const lines = Math.max(1, Math.ceil(Math.round(height * LINES_PER_IN * 1e6) / 1e6));
  return { width: Math.round(width * 1000) / 1000, lines };
}

export const isImageBlock = (b: Pick<Block, 'type'> | null | undefined): boolean => b?.type === 'image';

/** Addresses of the pictures a script shows (in order, each once). */
export function usedAddresses(blocks: readonly Block[]): string[] {
  const out = new Set<string>();
  for (const b of blocks) if (b.type === 'image' && b.img) out.add(b.img.src);
  return [...out];
}

// ------------------------------------------------------------------ the session's copy

/**
 * Every picture this window saw (inserted, opened, read from a collaborator), by address: Zpět may bring
 * back an image paragraph whose picture the project no longer holds (saved without it, replaced by a read).
 * The oldest are forgotten above CACHE_BYTES – only ever pictures of other projects in practice.
 */
const cache = new Map<string, string>();
let cacheBytes = 0;
const CACHE_BYTES = 256 * 1024 * 1024;

export function rememberImage(h: string, data: string) {
  if (!isAddress(h) || !isImageData(data)) return;
  const had = cache.get(h);
  if (had !== undefined) {
    cache.delete(h); // to the end: recently used
    cache.set(h, had);
    return;
  }
  cache.set(h, data);
  cacheBytes += data.length;
  for (const [k, v] of cache) {
    if (cacheBytes <= CACHE_BYTES || k === h) break;
    cache.delete(k);
    cacheBytes -= v.length;
  }
}

/** The session's copy of a picture, if it saw one. */
export const rememberedImage = (h: string): string | undefined => cache.get(h);

/** Remembers every picture of a project's map (on opening it, on reading a collaborator's change). */
export function rememberImages(images: Readonly<Record<string, string>> | undefined) {
  if (images) for (const [h, d] of Object.entries(images)) rememberImage(h, d);
}

/**
 * The pictures to keep with a script: exactly those its image paragraphs show, from `images` (the project's
 * map) or else the session's copy. A picture nobody shows any more is not saved; one that is nowhere to be
 * found is left out (its paragraph shows a placeholder and keeps its reference – it may come back from a
 * collaborator). Undefined = the script shows no picture (the section stays absent).
 */
export function keptImages(blocks: readonly Block[], images: Readonly<Record<string, string>> | undefined): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  let n = 0;
  for (const h of usedAddresses(blocks)) {
    const d = images?.[h] ?? cache.get(h);
    if (d === undefined) continue;
    if (images?.[h] !== undefined) rememberImage(h, d);
    out[h] = d;
    n++;
  }
  return n ? out : undefined;
}

// ------------------------------------------------------------------ limits

/**
 * Why `adding` pictures (data: URLs) can't be added to a script that shows `blocks` with `images` – a
 * sentence for the user – or null. A picture the script already shows costs nothing again.
 */
export function limitRefusal(blocks: readonly Block[], images: Readonly<Record<string, string>> | undefined, adding: readonly string[]): string | null {
  const used = usedAddresses(blocks);
  const have = new Set(used);
  let bytes = 0;
  for (const h of used) {
    const d = images?.[h] ?? cache.get(h);
    if (d) bytes += dataUrlBytes(d);
  }
  let count = used.length;
  for (const d of adding) {
    const h = imageAddress(d);
    if (have.has(h)) continue;
    have.add(h);
    count++;
    bytes += dataUrlBytes(d);
  }
  if (count > MAX_SCRIPT_IMAGES) return `Do scénáře jde vložit nejvýš ${MAX_SCRIPT_IMAGES} různých obrázků.`;
  if (bytes > MAX_SCRIPT_IMAGE_BYTES) return `Obrázky ve scénáři smějí mít dohromady nejvýš ${Math.round(MAX_SCRIPT_IMAGE_BYTES / (1024 * 1024))} MB.`;
  return null;
}
