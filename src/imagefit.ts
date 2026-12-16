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
export function fitRefusal(name: string): string {
  return `Obrázek „${name}“ se nepodařilo zmenšit pod ${mb(MAX_IMAGE_BYTES)} MB.`;
}
