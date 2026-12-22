/**
 * A file dropped on the window (#301): imported as a script. Only drags that carry files from outside
 * the app react – dragging cards, rows or text inside the app is untouched. A dropped file is never opened
 * by the web view itself (that would leave the app). The window's native drop is off (tauri.conf.json
 * `dragDropEnabled: false`), so the desktop app gets the same HTML drop events as the browser – the file's
 * content, never its path.
 */

const carriesFiles = (e: DragEvent) => !!e.dataTransfer && Array.from(e.dataTransfer.types).includes('Files');

export interface FileDropHost {
  /** Whether a drop is taken now (no dialog open, not read-only …); else the drop is refused. */
  accepts(): boolean;
  /** The dropped file (the first one; `count` = how many were dropped). */
  dropped(file: File, count: number): void;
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
  };
  const over = (e: DragEvent) => {
    if (!carriesFiles(e)) return;
    // Always prevented: a file dropped anywhere must never navigate the web view away from the app.
    e.preventDefault();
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
    hide();
    const files = e.dataTransfer?.files;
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
