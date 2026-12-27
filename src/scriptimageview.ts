/**
 * Image paragraphs in the editor (#359, D-177): inserting pictures (a file dialog, dropped into the script),
 * their width (25 / 50 / 75 / 100 % of the column), replacing and removing one – each a step of the editor's
 * Zpět / Znovu (D-140) – and the pictures drawn from blob: URLs (one per picture, made once).
 *
 * The picture is fitted under the script's limits (SCRIPT_IMAGE_PX, SCRIPT_IMAGE_BYTES – D-106's way, owner's
 * decision Q1 c) and remembered by its content address (scriptimages.ts): the project keeps it while an image
 * paragraph shows it.
 */
import type { ScriptEditor } from './editor';
import type { MenuItem } from './contextmenu';
import type { ImageDropHost } from './filedrop';
import { imageAddress } from './cloud/doclayout';
import { collectImages, type PickedFile } from './imagefit';
import { downscaleSized, pickFiles, type SizedImage } from './images';
import { IMAGE_SIZES, limitRefusal, rememberedImage, rememberImage, SCRIPT_IMAGE_BYTES, SCRIPT_IMAGE_PX, type BlockImage, type ImageSize } from './scriptimages';
import type { Block } from './types';
import { holdsHere } from './askdelete';

export interface ScriptImageHost {
  editor: ScriptEditor;
  /** The open project's pictures (address -> data: URL). */
  images(): Readonly<Record<string, string>> | undefined;
  /** Pictures inserted now: into the open project's map. */
  addImages(add: Readonly<Record<string, string>>): void;
  /** The open project (pictures fitted meanwhile never go into another one). */
  project(): object;
  /** Whether the script can't be changed now (read-only, a dialog open). */
  readOnly(): boolean;
  /** A message for the user (refused pictures, limits). */
  notify(msg: string): void;
  /** The script shown (when another workspace is) before a picture goes in. */
  showScript(): void;
}

/** The label of a width („Šířka 50 %“). */
export const sizeLabel = (s: ImageSize | 100): string => `Šířka ${s} %`;

/** A picture's bytes as a blob: URL (null = not a base64 data: URL). */
function blobUrl(data: string): string | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(data);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: m[1] }));
  } catch {
    return null;
  }
}

export class ScriptImages {
  /** blob: URLs by address – made once per picture (the editor draws from them). */
  private urls = new Map<string, string>();
  private dropAt: HTMLElement | null = null;
  private busy = false;

  constructor(private host: ScriptImageHost) {}

  /** The URL to draw a picture from, or null when this window doesn't have it (yet). */
  urlOf(src: string): string | null {
    const have = this.urls.get(src);
    if (have) return have;
    const data = this.host.images()?.[src] ?? rememberedImage(src);
    if (!data) return null;
    const url = blobUrl(data);
    if (url) this.urls.set(src, url);
    return url;
  }

  /** „Vložit obrázek…“: pictures chosen in a file dialog go under the paragraph with the caret. */
  async pick(): Promise<void> {
    if (this.host.readOnly() || this.busy) return;
    // The paragraph with the caret, by its id (#575): its place may be another one's when the dialog closes.
    const at = this.host.editor.caretParagraph();
    const here = this.holds();
    const files = await pickFiles(true);
    if (!files) return;
    await this.insert(files, here, at);
  }

  /** Pictures dropped into the script: under the paragraph they were dropped on. */
  async drop(files: readonly File[], afterId: string | null): Promise<void> {
    if (this.host.readOnly() || this.busy) return;
    const here = this.holds();
    await this.insert(
      files.map((f) => ({ name: f.name, size: f.size, read: async () => f })),
      here,
      afterId,
    );
  }

  /** The width of the image paragraph at the caret (one step of Zpět / Znovu). */
  setSize(size: ImageSize | 100) {
    const at = this.host.editor.imageAtCaret();
    if (!at?.img || this.host.readOnly()) return;
    const { size: _old, ...rest } = at.img;
    this.host.editor.setImage(at.id, size === 100 ? rest : { ...rest, size });
  }

  /** „Vyměnit obrázek…“: another picture in the image paragraph at the caret, its width kept. */
  async replace(): Promise<void> {
    const at = this.host.editor.imageAtCaret();
    if (!at || this.host.readOnly() || this.busy) return;
    const here = this.holds();
    const files = await pickFiles(false);
    if (!files) return;
    const pics = await this.fit(files.slice(0, 1), here, at.id);
    if (!pics.length) return;
    const p = pics[0];
    // The paragraph as it is now (#575): its width may have been changed, or it may be gone, since the dialog opened.
    const now = this.host.editor.getBlocks().find((b) => b.id === at.id && b.type === 'image');
    if (!now) return this.host.notify('Obrázek mezitím někdo ze scénáře odstranil – nic se nevyměnilo.');
    this.host.editor.setImage(at.id, { src: imageAddress(p.url), w: p.w, h: p.h, ...(now.img?.size ? { size: now.img.size } : {}) });
  }

  /** „Odstranit obrázek“: the image paragraph at the caret goes (with its caption). */
  remove() {
    const at = this.host.editor.imageAtCaret();
    if (!at || this.host.readOnly()) return;
    this.host.editor.removeImage(at.id);
  }

  /** The items of an image paragraph's menu (right click on it). */
  menuItems(): MenuItem[] {
    const at = this.host.editor.imageAtCaret();
    if (!at) return [];
    const ro = this.host.readOnly();
    const cur = at.img?.size ?? 100;
    return [
      ...IMAGE_SIZES.map((s): MenuItem => ({ label: `${s === cur ? '✓ ' : ''}${sizeLabel(s)}`, disabled: ro || !at.img, action: () => this.setSize(s) })),
      { label: '', separator: true },
      { label: 'Vyměnit obrázek…', disabled: ro, action: () => void this.replace() },
      { label: 'Odstranit obrázek', danger: true, disabled: ro, action: () => this.remove() },
    ];
  }

  /** The place images dropped at this point go (#359): the paragraph under the pointer is outlined. */
  readonly dropHost: ImageDropHost = {
    over: (e) => {
      const el = this.host.readOnly() ? null : this.paragraphAt(e.clientX, e.clientY);
      if (el !== this.dropAt) {
        this.dropAt?.classList.remove('img-drop');
        el?.classList.add('img-drop');
        this.dropAt = el;
      }
      return !!el;
    },
    leave: () => {
      this.dropAt?.classList.remove('img-drop');
      this.dropAt = null;
    },
    dropped: (files, e) => {
      const el = this.paragraphAt(e.clientX, e.clientY);
      void this.drop(files, el?.dataset.id ?? null);
    },
  };

  /** The script's paragraph at a point of the window (by geometry – an overlay may be above it); null = not over the script. */
  private paragraphAt(x: number, y: number): HTMLElement | null {
    const root = this.host.editor.root;
    const r = root.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    const els = Array.from(root.children) as HTMLElement[];
    let hit: HTMLElement | null = null;
    for (const el of els) {
      if (el.getBoundingClientRect().top > y) break;
      hit = el;
    }
    return hit ?? els[0] ?? null;
  }

  /** Taken when the user begins – before the file dialog, not only before the pictures are fitted (#775). */
  private holds = () => holdsHere((t) => this.host.notify(t), () => this.host.readOnly());

  /** Picked files fitted under the limits; refused ones said (each by its name). `here` = whether the choice still holds. */
  private async fit(files: readonly PickedFile<Blob>[], here: () => boolean, replacingId?: string): Promise<SizedImage[]> {
    this.busy = true;
    try {
      const { out, refused } = await collectImages(files, (b, name) => downscaleSized(b, SCRIPT_IMAGE_PX, name, SCRIPT_IMAGE_BYTES));
      // Another project opened, or read-only, since the user began: nothing goes into it.
      if (!here()) return [];
      // The script's limits: count and size of all its pictures together (the paragraph whose picture is
      // replaced no longer counts – the same picture in another one still does).
      const blocks: Block[] = this.host.editor.getBlocks().filter((b) => b.id !== replacingId);
      const over = limitRefusal(blocks, this.host.images(), out.map((p) => p.url));
      if (over) {
        this.host.notify([...refused, over].join('\n'));
        return [];
      }
      if (refused.length) this.host.notify(refused.join('\n'));
      const add: Record<string, string> = {};
      for (const p of out) {
        const h = imageAddress(p.url);
        rememberImage(h, p.url);
        add[h] = p.url;
      }
      if (out.length) this.host.addImages(add);
      return out;
    } finally {
      this.busy = false;
    }
  }

  private async insert(files: readonly PickedFile<Blob>[], here: () => boolean, afterId?: string | null): Promise<void> {
    const pics = await this.fit(files, here);
    if (!pics.length) return;
    this.host.showScript();
    const list: BlockImage[] = pics.map((p) => ({ src: imageAddress(p.url), w: p.w, h: p.h }));
    if (!this.host.editor.insertImages(list, afterId)) this.host.notify('Obrázek sem nejde vložit – scénář je jen pro čtení, je tato část zamčená („Jen piš dál“), nebo odstavec mezitím někdo smazal.');
  }
}
