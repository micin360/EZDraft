/**
 * pdf.js (Mozilla, Apache-2.0) for the PDF import (#301) – loaded only through a dynamic import when a PDF is
 * imported, never at start. The PDF is untrusted input: it is parsed in pdf.js's own worker (its script a file
 * of the app – CSP `script-src 'self'`), (pdf.js 6 has no eval at all – the CVE-2024-4367 class is gone), no fonts installed into the page,
 * no XFA forms, no scripting, no network (no URLs given for CMaps, fonts or WASM; the data is in memory), only
 * the text and its positions are read; pages, pieces of text and characters are capped and a stuck file is given
 * up after a time limit.
 */
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { PDF_LIMITS, type PdfItem, type PdfPage } from './pdfimport';
import { ImportError } from './scriptimport';

/** A PDF that takes longer than this to read is given up (a hostile file must not hang the app). */
const PDF_TIMEOUT_MS = 120_000;

GlobalWorkerOptions.workerSrc = workerUrl;

/** `progress`: told after each page read (the import's status line, #521). */
export async function pdfPages(bytes: Uint8Array, progress?: (done: number, all: number) => void): Promise<PdfPage[]> {
  if (bytes.byteLength > PDF_LIMITS.bytes) throw new ImportError(`PDF je na import příliš velké (víc než ${PDF_LIMITS.bytes / (1024 * 1024)} MB).`);
  const task = getDocument({
    // A copy: pdf.js hands the buffer over to its worker.
    data: bytes.slice(),
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
    disableRange: true,
    isOffscreenCanvasSupported: false,
    isImageDecoderSupported: false,
    useWasm: false,
    useWorkerFetch: false,
    stopAtErrors: false,
    verbosity: 0,
  } as Parameters<typeof getDocument>[0]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new ImportError('Čtení PDF trvalo příliš dlouho – soubor se neimportoval.')), PDF_TIMEOUT_MS);
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    clearTimeout(timer);
    // Ends the worker too (and an unfinished read).
    void task.destroy().catch(() => undefined);
  }

  async function read(): Promise<PdfPage[]> {
    const doc = await task.promise;
    if (doc.numPages > PDF_LIMITS.pages) throw new ImportError(`PDF má víc než ${PDF_LIMITS.pages} stran – na scénář je příliš dlouhé.`);
    const pages: PdfPage[] = [];
    let items = 0;
    let chars = 0;
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent({ includeMarkedContent: false });
      const out: PdfItem[] = [];
      for (const it of content.items) {
        if (!('str' in it) || !it.str) continue;
        if (++items > PDF_LIMITS.items) throw new ImportError('PDF obsahuje příliš mnoho textu.');
        chars += it.str.length;
        if (chars > PDF_LIMITS.chars) throw new ImportError('PDF obsahuje příliš mnoho textu.');
        // Into the page's view (rotation, crop box), y turned to point up as in PDF user space.
        const [x, y] = vp.convertToViewportPoint(it.transform[4], it.transform[5]);
        out.push({ str: it.str, x, y: vp.height - y, w: it.width * vp.scale, h: Math.abs(it.height || it.transform[3] || 12) });
      }
      pages.push({ width: vp.width, height: vp.height, items: out });
      page.cleanup();
      progress?.(n, doc.numPages);
    }
    return pages;
  }
}
