/**
 * Image data URLs checked before they are shown as a preview or saved as a file (#35).
 *
 * A second version of an image may come from someone else (a file edited elsewhere, a project on Drive
 * shared by another account). A `blob:` URL inherits the app's origin, so an SVG opened from it in a new
 * tab could run a script with access to the app's data. Only PNG, JPEG, WebP and GIF are accepted, and
 * the type is taken from the file's own first bytes – never from the header of the data URL.
 */

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export interface CheckedImage {
  bytes: Uint8Array;
  type: ImageType;
  ext: 'png' | 'jpg' | 'webp' | 'gif';
}

/** Decoded size limit: the app's images are at most 900 px (images.ts), so this leaves a wide margin. */
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024;

const HEAD = /^data:image\/(png|jpeg|webp|gif);base64,/;

/** The type by the file's own first bytes (magic bytes), or null when it is none of the accepted ones. */
export function sniffImage(b: Uint8Array): Pick<CheckedImage, 'type' | 'ext'> | null {
  const at = (i: number, ...xs: number[]) => xs.every((x, k) => b[i + k] === x);
  if (b.length >= 8 && at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { type: 'image/png', ext: 'png' };
  if (b.length >= 3 && at(0, 0xff, 0xd8, 0xff)) return { type: 'image/jpeg', ext: 'jpg' };
  if (b.length >= 6 && (at(0, 0x47, 0x49, 0x46, 0x38, 0x37, 0x61) || at(0, 0x47, 0x49, 0x46, 0x38, 0x39, 0x61))) return { type: 'image/gif', ext: 'gif' };
  if (b.length >= 12 && at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return { type: 'image/webp', ext: 'webp' };
  return null;
}

/**
 * The image in a data URL, or null when it isn't an accepted image (other type, SVG, parameters,
 * bad base64, empty, too big). Never throws.
 */
export function checkImageDataUrl(s: unknown, max = MAX_IMAGE_BYTES): CheckedImage | null {
  if (typeof s !== 'string') return null;
  const m = HEAD.exec(s);
  if (!m) return null;
  const b64 = s.slice(m[0].length);
  // Checked before decoding: 4 base64 characters = 3 bytes.
  if (!b64 || Math.floor((b64.length * 3) / 4) > max + 3) return null;
  let bin: string;
  try {
    bin = atob(b64);
  } catch {
    return null;
  }
  if (!bin.length || bin.length > max) return null;
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const t = sniffImage(bytes);
  return t ? { bytes, ...t } : null;
}

/**
 * Cheap check for showing a data URL in an <img> (no decoding): a raster type only, never SVG. An <img>
 * runs no script and a data: URL can't be opened as a page of the app's origin – unlike a blob: URL,
 * which is why files to save always go through imageBlob (bytes checked).
 */
export const showableImage = (s: unknown): s is string => typeof s === 'string' && HEAD.test(s);

/** A Blob with the type found in the bytes (never the header's), or null. */
export function imageBlob(s: unknown): { blob: Blob; ext: CheckedImage['ext'] } | null {
  const c = checkImageDataUrl(s);
  return c ? { blob: new Blob([c.bytes as BlobPart], { type: c.type }), ext: c.ext } : null;
}
