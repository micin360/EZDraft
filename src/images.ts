/**
 * Picking images for the Project Bible: native file dialog + Tauri FS API (readFile) in the app,
 * <input type=file> in a plain browser. Images are downscaled and stored as data: URLs inside the
 * project, so they travel with it (local folder, Google Drive, live sharing).
 */
import { isTauri } from './fileio';

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

export async function downscale(blob: Blob, max: number): Promise<string> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => {
      const i = new Image();
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('Obrázek se nepodařilo načíst.'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.getContext('2d')!.drawImage(img, 0, 0, w, h);
    const alpha = blob.type === 'image/png' || blob.type === 'image/webp' || blob.type === 'image/gif';
    return c.toDataURL(alpha ? 'image/png' : 'image/jpeg', 0.85);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Lets the user choose one or more images; returns them as downscaled data: URLs. */
export async function pickImages(max = 800, multiple = true): Promise<string[]> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readFile } = await import('@tauri-apps/plugin-fs');
    const picked = await open({ multiple, directory: false, filters: [{ name: 'Obrázky', extensions: Object.keys(MIME) }] });
    if (!picked) return [];
    const paths = Array.isArray(picked) ? picked : [picked];
    const out: string[] = [];
    for (const p of paths) {
      const ext = (p.split('.').pop() ?? '').toLowerCase();
      const bytes = await readFile(p);
      out.push(await downscale(new Blob([bytes], { type: MIME[ext] ?? 'image/jpeg' }), max));
    }
    return out;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = multiple;
    input.addEventListener('change', async () => {
      const files = Array.from(input.files ?? []);
      resolve(await Promise.all(files.map((f) => downscale(f, max))));
    });
    input.click();
  });
}
