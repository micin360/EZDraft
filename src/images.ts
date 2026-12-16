/**
 * Picking images for the Project Bible: native file dialog + Tauri FS API (readFile) in the app,
 * <input type=file> in a plain browser. Images are downscaled and stored as data: URLs inside the
 * project, so they travel with it (local folder, Google Drive, live sharing). Size limits (#94):
 * src/imagefit.ts.
 */
import { isTauri, notify } from './fileio';
import { fitImage, fitRefusal, inputRefusal } from './imagefit';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** The image at most `max` px on its longer side, under the size limit (else an error to show). */
export async function downscale(blob: Blob, max: number, name = 'obrázek'): Promise<string> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error(`Obrázek „${name}“ se nepodařilo načíst.`));
      i.src = url;
    });
    const base = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const alpha = blob.type === 'image/png' || blob.type === 'image/webp' || blob.type === 'image/gif';
    const out = await fitImage(async (scale, type, quality) => {
      const w = Math.max(1, Math.round(img.naturalWidth * base * scale));
      const h = Math.max(1, Math.round(img.naturalHeight * base * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      c.getContext('2d')!.drawImage(img, 0, 0, w, h);
      return c.toDataURL(type, quality);
    }, alpha);
    if (!out) throw new Error(fitRefusal(name));
    return out;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * Lets the user choose one or more images; returns them as downscaled data: URLs. Images over the
 * limits are left out with a message; when none is left, the message is thrown (the caller shows it).
 */
export async function pickImages(max = 800, multiple = true): Promise<string[]> {
  const out: string[] = [];
  const refused: string[] = [];
  const one = async (name: string, size: number, read: () => Promise<Blob>) => {
    const why = inputRefusal(name, size);
    if (why) {
      refused.push(why);
      return;
    }
    try {
      out.push(await downscale(await read(), max, name));
    } catch (e) {
      refused.push(e instanceof Error ? e.message : String(e));
    }
  };
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readFile, stat } = await import('@tauri-apps/plugin-fs');
    const picked = await open({ multiple, directory: false, filters: [{ name: 'Obrázky', extensions: Object.keys(MIME) }] });
    if (!picked) return [];
    const paths = Array.isArray(picked) ? picked : [picked];
    for (const p of paths) {
      const ext = (p.split('.').pop() ?? '').toLowerCase();
      const name = p.split(/[\\/]/).pop() ?? p;
      const type = MIME[ext] ?? 'image/jpeg';
      // The size before reading; if it can't be told, the bytes read are checked instead.
      const size = await stat(p).then((s) => s.size, () => null);
      if (size !== null) await one(name, size, async () => new Blob([await readFile(p)], { type }));
      else {
        // Read here (a failure only this file's, G4).
        const bytes = await readFile(p).catch(() => null);
        if (bytes) await one(name, bytes.length, async () => new Blob([bytes], { type }));
        else refused.push(`Obrázek „${name}“ se nepodařilo načíst.`);
      }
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
    for (const f of files) await one(f.name, f.size, async () => f);
  }
  if (refused.length && !out.length) throw new Error(refused.join('\n'));
  if (refused.length) void notify(refused.join('\n'));
  return out;
}
