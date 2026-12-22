/**
 * Picking images for the Project Bible: native file dialog + Tauri FS API (readFile) in the app,
 * <input type=file> in a plain browser. Images are downscaled and stored as data: URLs inside the
 * project, so they travel with it (local folder, Google Drive, live sharing). Size limits (#94):
 * src/imagefit.ts.
 */
import { isTauri, notify } from './fileio';
import { collectImages, fitImage, fitRefusal, hasAlpha, MAX_IMAGE_BYTES, type PickedFile } from './imagefit';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** The image at most `max` px on its longer side, under the size limit (else an error to show). */
export async function downscale(blob: Blob, max: number, name = 'obrázek'): Promise<string> {
  return (await downscaleSized(blob, max, name)).url;
}

/** A fitted image and its size in pixels (#359, D-177: the script's image paragraphs need its proportions). */
export interface SizedImage {
  url: string;
  w: number;
  h: number;
}

/** As `downscale`, with the size of the result and a limit of its own (`limit` bytes – the script's 2 MB). */
export async function downscaleSized(blob: Blob, max: number, name = 'obrázek', limit = MAX_IMAGE_BYTES): Promise<SizedImage> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error(`Obrázek „${name}“ se nepodařilo načíst.`));
      i.src = url;
    });
    const base = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    // Kept PNG only when it really has transparent pixels (checked on a small copy – smoothing keeps any
    // transparency in it); a photo saved as PNG becomes a smaller JPEG.
    const alpha = (blob.type === 'image/png' || blob.type === 'image/webp' || blob.type === 'image/gif') && transparent(img);
    /** The size of every try by its data: URL – the one returned tells its size. */
    const sizes = new Map<string, [number, number]>();
    const out = await fitImage(async (scale, type, quality) => {
      const w = Math.max(1, Math.round(img.naturalWidth * base * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * base * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const g = c.getContext('2d')!;
      // A JPEG has no transparency: what was transparent becomes white, never black.
      if (type === 'image/jpeg') {
        g.fillStyle = '#fff';
        g.fillRect(0, 0, w, h);
      }
      g.drawImage(img, 0, 0, w, h);
      const d = c.toDataURL(type, quality);
      sizes.set(d, [w, h]);
      return d;
    }, alpha, limit);
    if (!out) throw new Error(fitRefusal(name, limit));
    const [w, h] = sizes.get(out) ?? [img.naturalWidth, img.naturalHeight];
    return { url: out, w, h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Whether a loaded image has a pixel that is not fully opaque (unknown = assumed it has). */
function transparent(img: HTMLImageElement): boolean {
  try {
    const k = Math.min(1, 256 / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * k));
    const h = Math.max(1, Math.round(img.naturalHeight * k));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true })!;
    g.drawImage(img, 0, 0, w, h);
    return hasAlpha(g.getImageData(0, 0, w, h).data);
  } catch {
    return true;
  }
}

/**
 * Lets the user choose one or more images; returns them as downscaled data: URLs. Images over the
 * limits are left out with a message; when none is left, the message is thrown (the caller shows it).
 */
export async function pickImages(max = 800, multiple = true): Promise<string[]> {
  const fit = (b: Blob, name: string) => downscale(b, max, name);
  const picked = await pickFiles(multiple);
  if (!picked) return [];
  const { out, refused } = await collectImages(picked, fit);
  if (refused.length && !out.length) throw new Error(refused.join('\n'));
  if (refused.length) void notify(refused.join('\n'));
  return out;
}

/**
 * The image files the user chooses (native dialog in the app, <input type=file> in a browser), not read yet;
 * null = none chosen.
 */
export async function pickFiles(multiple = true): Promise<PickedFile<Blob>[] | null> {
  let picked: PickedFile<Blob>[] = [];
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readFile, stat } = await import('@tauri-apps/plugin-fs');
    const chosen = await open({ multiple, directory: false, filters: [{ name: 'Obrázky', extensions: Object.keys(MIME) }] });
    if (!chosen) return null;
    const paths = Array.isArray(chosen) ? chosen : [chosen];
    for (const p of paths) {
      const ext = (p.split('.').pop() ?? '').toLowerCase();
      const type = MIME[ext] ?? 'image/jpeg';
      // The size before reading; if it can't be told, the bytes read are checked instead.
      const size = await stat(p).then((s) => s.size, () => null);
      picked.push({ name: p.split(/[\\/]/).pop() ?? p, size, read: async () => new Blob([await readFile(p)], { type }), sizeOf: (b) => b.size });
    }
  } else {
    const files = await new Promise<File[]>((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/*';
      input.multiple = multiple;
      input.addEventListener('change', () => resolve(Array.from(input.files ?? [])));
      input.click();
    });
    picked = files.map((f) => ({ name: f.name, size: f.size, read: async () => f }));
  }
  return picked.length ? picked : null;
}
