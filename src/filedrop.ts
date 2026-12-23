/**
 * A file dropped on the window (#301): imported as a script. Only drags that carry files from outside
 * the app react – dragging cards, rows or text inside the app is untouched. A dropped file is never opened
 * by the web view itself (that would leave the app). The window's native drop is off (tauri.conf.json
 * `dragDropEnabled: false`), so the desktop app gets the same HTML drop events as the browser – the file's
 * content, never its path. So a drop needs no access confirmation (#115, #543): no path is read and the fs
 * scope is not widened – the bytes are those of a file the user dropped (a drop forged by a script carries only
 * bytes the page already has).
 */

const carriesFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');
/** Whether every file dragged is an image (known while dragging from the items' types, on the drop from the files). */
export function onlyImages(e: DragEvent): boolean {
  const dt = e.dataTransfer;
  if (!dt) return false;
  const files = Array.from(dt.files ?? []);
  if (files.length) return files.every((f) => f.type.startsWith('image/'));
  const items = Array.from(dt.items ?? []).filter((i) => i.kind === 'file');
  return items.length > 0 && items.every((i) => i.type.startsWith('image/'));
}

/** Images dropped into the script (#359, D-177): taken there instead of an import. */
export interface ImageDropHost {
  /** Whether images dragged at this point go into the script (it may show where); false = the import's overlay. */
  over(e: DragEvent): boolean;
  /** The drag ended (left the window, dropped elsewhere): no place shown any more. */
  leave(): void;
  dropped(files: File[], e: DragEvent): void;
}

export interface FileDropHost {
  /** Whether a drop is taken now (no dialog open, not read-only …); else the drop is refused. */
  accepts(): boolean;
  /** The dropped file (the first one; `count` = how many were dropped). */
  dropped(file: File, count: number): void;
  /** Images dropped into the script (#359, D-177). */
  images?: ImageDropHost;
}

/** Listens on the window; returns a function that stops it. */
export function installFileDrop(host: FileDropHost, win: Window = window): () => void {
  const doc = win.document;
  const overlay = doc.createElement('div');
  overlay.className = 'file-drop';
  overlay.hidden = true;
  overlay.setAttribute('aria-hidden', 'true');
  const box = doc.createElement('div');
  box.className = 'file-drop-box';
  const big = doc.createElement('strong');
  big.textContent = 'Pusťte soubor – import scénáře';
  const small = doc.createElement('span');
  small.textContent = 'Final Draft (.fdx), Fountain, .txt, Markdown (.md), Word (.docx) nebo PDF. Vznikne nový projekt.';
  box.append(big, small);
  overlay.append(box);
  doc.body.append(overlay);

  let depth = 0;
  const hide = () => {
    depth = 0;
    overlay.hidden = true;
    host.images?.leave();
  };
  /** Images over the script (#359): they go in there – no import overlay hiding where. */
  const intoScript = (e: DragEvent) => !!host.images && onlyImages(e) && host.accepts() && host.images.over(e);
  const over = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    // Always prevented: a file dropped anywhere must never navigate the web view away from the app.
    e.preventDefault();
    if (intoScript(e)) {
      e.dataTransfer!.dropEffect = 'copy';
      overlay.hidden = true;
      return;
    }
    host.images?.leave();
    const ok = host.accepts();
    e.dataTransfer!.dropEffect = ok ? 'copy' : 'none';
    overlay.hidden = !ok;
  };
  const enter = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    depth++;
    over(e);
  };
  const leave = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    depth = Math.max(0, depth - 1);
    if (depth === 0 || !e.relatedTarget) hide();
  };
  const drop = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    e.preventDefault();
    const files = e.dataTransfer?.files;
    if (files?.length && intoScript(e)) {
      const list = Array.from(files);
      hide();
      host.images!.dropped(list, e);
      return;
    }
    hide();
    if (!files?.length || !host.accepts()) return;
    host.dropped(files[0], files.length);
  };
  win.addEventListener('dragenter', enter, true);
  win.addEventListener('dragover', over, true);
  win.addEventListener('dragleave', leave, true);
  win.addEventListener('drop', drop, true);
  return () => {
    win.removeEventListener('dragenter', enter, true);
    win.removeEventListener('dragover', over, true);
    win.removeEventListener('drop', drop, true);
    win.removeEventListener('dragleave', leave, true);
    overlay.remove();
  };
}
