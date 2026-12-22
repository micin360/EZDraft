/**
 * Size limits of images inserted into a project (#94): a picked file over MAX_INPUT_BYTES is refused,
 * the downscaled image is fitted under MAX_IMAGE_BYTES (lower JPEG quality, then smaller sizes).
 * Applies only to new insertions – images already in a project stay as they are (no migration).
 * Kept free of the DOM: the encoder is passed in (canvas in the app, a fake in the tests).
 */

/** A picked file larger than this is refused before it is decoded. */
export const MAX_INPUT_BYTES = 25 * 1024 * 1024;
/** One inserted image (its bytes, decoded from the data: URL) at most. */
export const MAX_IMAGE_BYTES = 1024 * 1024;

/** Encodes the image scaled by `scale` (≤ 1) as a data: URL of `type` (`quality` for JPEG). */
export type Encode = (scale: number, type: 'image/png' | 'image/jpeg', quality?: number) => Promise<string>;

/** Bytes a base64 data: URL holds (what the image takes once decoded). */
export function dataUrlBytes(url: string): number {
  const i = url.indexOf(',');
  const b64 = i < 0 ? url : url.slice(i + 1);
  const pad = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - pad;
}

/** Tries, in order: smaller sizes are the last resort (a transparent image stays PNG). */
const STEPS = 6;
const SHRINK = 0.75;

/**
 * The image under `limit` bytes: as encoded first (PNG for transparency, else JPEG 0.85), a JPEG with
 * lower quality, then smaller (× 0.75, at most 6 steps). Null when even the smallest does not fit.
 */
export async function fitImage(encode: Encode, alpha: boolean, limit = MAX_IMAGE_BYTES): Promise<string | null> {
  const type = alpha ? 'image/png' : 'image/jpeg';
  const tries: [number, number | undefined][] = alpha ? [[1, undefined]] : [[1, 0.85], [1, 0.7]];
  for (let k = 1, s = SHRINK; k <= STEPS; k++, s *= SHRINK) tries.push([s, alpha ? undefined : 0.7]);
  for (const [scale, q] of tries) {
    const url = await encode(scale, type, q);
    if (dataUrlBytes(url) <= limit) return url;
  }
  return null;
}

const mb = (n: number) => (n / (1024 * 1024)).toLocaleString('cs-CZ', { maximumFractionDigits: 1 });

/** Why a picked file is refused (Czech, for the user), or null when it may be inserted. */
export function inputRefusal(name: string, bytes: number): string | null {
  if (bytes <= MAX_INPUT_BYTES) return null;
  // Rounded up (G4): just over the limit never reads as the limit itself.
  const over = (Math.ceil((bytes / (1024 * 1024)) * 10) / 10).toLocaleString('cs-CZ', { maximumFractionDigits: 1 });
  return `Obrázek „${name}“ je příliš velký (${over} MB). Vložit jde obrázek do ${mb(MAX_INPUT_BYTES)} MB.`;
}

/** The message for an image that does not fit even when made smaller. */
export function fitRefusal(name: string, limit = MAX_IMAGE_BYTES): string {
  return `Obrázek „${name}“ se nepodařilo zmenšit pod ${mb(limit)} MB.`;
}

/** A picked file: its name, its size if known before reading (null = only after), and how to read it. */
export interface PickedFile<B> {
  name: string;
  size: number | null;
  read: () => Promise<B>;
  /** The size of what was read (when `size` was not known). */
  sizeOf?: (b: B) => number;
}

/**
 * The picked files fitted one by one (#94): a file over the input limit refused before it is read (after
 * it, when its size was not known), one that can't be read or fitted refused with its name – the others
 * are inserted. `fit` throws a message for the user.
 */
export async function collectImages<B, R = string>(files: readonly PickedFile<B>[], fit: (b: B, name: string) => Promise<R>): Promise<{ out: R[]; refused: string[] }> {
  const out: R[] = [];
  const refused: string[] = [];
  for (const f of files) {
    const early = f.size === null ? null : inputRefusal(f.name, f.size);
    if (early) {
      refused.push(early);
      continue;
    }
    let b: B;
    try {
      b = await f.read();
    } catch {
      refused.push(`Obrázek „${f.name}“ se nepodařilo načíst.`);
      continue;
    }
    const late = f.size === null && f.sizeOf ? inputRefusal(f.name, f.sizeOf(b)) : null;
    if (late) {
      refused.push(late);
      continue;
    }
    try {
      out.push(await fit(b, f.name));
    } catch (e) {
      refused.push(e instanceof Error ? e.message : String(e));
    }
  }
  return { out, refused };
}

/** Whether RGBA pixel data has a pixel that is not fully opaque (#94: only then the image stays PNG). */
export function hasAlpha(rgba: ArrayLike<number>): boolean {
  for (let i = 3; i < rgba.length; i += 4) if (rgba[i] < 255) return true;
  return false;
}
