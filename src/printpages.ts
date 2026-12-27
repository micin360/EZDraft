/**
 * Generic paginated print layout (used by the budget report): fixed-size pages with a header,
 * tables whose header row repeats on every page, a footer "Strana X z Y" + creation date,
 * printed via the system dialog ("Uložit jako PDF"). Uses the .sr-* print styles.
 */
export interface PageTable {
  title: string;
  /** Column label + class (width / alignment, see .sr-table .c-* in styles.css). */
  columns: { label: string; cls: string }[];
  rows: HTMLTableRowElement[];
}

export interface PageDoc {
  /** Full header on the first page. */
  first: HTMLElement;
  /** Compact header on continuation pages. */
  cont: () => HTMLElement;
  blocks: (PageTable | HTMLElement)[];
}

export interface PageSetup {
  paper: 'a4' | 'letter';
  orientation: 'portrait' | 'landscape';
  /** Left part of the footer (project · report name). */
  footer: string;
  created: Date;
}

const PAPER = { a4: { w: '210mm', h: '297mm', css: 'A4' }, letter: { w: '8.5in', h: '11in', css: 'letter' } };

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export function stamp(d: Date): string {
  return `${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const isTable = (b: PageTable | HTMLElement): b is PageTable => !(b instanceof HTMLElement);

/**
 * A page whose content is taller than the paper (#745: one row, a note or a header that alone doesn't fit) is let
 * go on over the next sheets (`sr-tall`, schedulereport.css) – cut off, its end would be missing without a word.
 * Then numbers the pages, such a one with all its sheets. The pages must be in the document (measured).
 */
export function finishPages(pages: readonly HTMLElement[]): void {
  const sheets = pages.map((page) => {
    const body = page.querySelector<HTMLElement>('.sr-body');
    if (page.scrollHeight <= page.clientHeight + 1 && (!body || body.scrollHeight <= body.clientHeight + 1)) return 1;
    const sheet = page.clientHeight;
    page.classList.add('sr-tall');
    page.style.minHeight = page.style.height;
    page.style.height = 'auto';
    // Every sheet has the page's margins (box-decoration-break).
    const s = getComputedStyle(page);
    const margins = (parseFloat(s.paddingTop) || 0) + (parseFloat(s.paddingBottom) || 0);
    return Math.max(2, Math.ceil((page.scrollHeight - margins) / Math.max(1, sheet - margins)));
  });
  const total = sheets.reduce((a, b) => a + b, 0);
  let n = 1;
  pages.forEach((page, i) => {
    page.querySelector('.sr-pageno')!.textContent = `Strana ${sheets[i] > 1 ? `${n}–${n + sheets[i] - 1}` : n} z ${total}`;
    n += sheets[i];
  });
}

/** Lays the documents out on pages attached to `host` (must be in the document to be measured). */
export function layoutPages(docs: PageDoc[], setup: PageSetup, host: HTMLElement): HTMLElement[] {
  const p = PAPER[setup.paper];
  const [w, h] = setup.orientation === 'landscape' ? [p.h, p.w] : [p.w, p.h];
  const pages: HTMLElement[] = [];
  let body!: HTMLElement;

  const newPage = (head: HTMLElement) => {
    const page = el('section', `sr-page sr-${setup.orientation}`);
    page.style.width = w;
    page.style.height = h;
    body = el('div', 'sr-body');
    const foot = el('footer', 'sr-foot');
    foot.append(el('span', '', setup.footer), el('span', '', `Vytvořeno ${stamp(setup.created)}`), el('span', 'sr-pageno'));
    page.append(head, body, foot);
    host.append(page);
    pages.push(page);
  };
  const fits = () => body.scrollHeight <= body.clientHeight + 1;

  const startTable = (t: PageTable, continued: boolean) => {
    const wrap = el('div', 'sr-section');
    wrap.append(el('h3', 'sr-sec-title', continued ? `${t.title} (pokračování)` : t.title));
    const table = el('table', 'sr-table');
    const tr = el('tr');
    for (const c of t.columns) tr.append(el('th', c.cls, c.label));
    table.createTHead().append(tr);
    const tbody = table.createTBody();
    wrap.append(table);
    body.append(wrap);
    return tbody;
  };

  for (const doc of docs) {
    newPage(doc.first);
    for (const b of doc.blocks) {
      if (!isTable(b)) {
        body.append(b);
        if (!fits() && body.childElementCount > 1) {
          b.remove();
          newPage(doc.cont());
          body.append(b);
        }
        continue;
      }
      if (!b.rows.length) continue;
      let tbody = startTable(b, false);
      if (!fits() && body.childElementCount > 1) {
        tbody.closest('.sr-section')!.remove();
        newPage(doc.cont());
        tbody = startTable(b, false);
      }
      let placed = 0;
      for (const tr of b.rows) {
        tbody.append(tr);
        if (fits()) {
          placed++;
          continue;
        }
        tr.remove();
        if (!tbody.childElementCount) tbody.closest('.sr-section')!.remove();
        newPage(doc.cont());
        tbody = startTable(b, placed > 0);
        tbody.append(tr);
        placed++;
      }
    }
  }
  finishPages(pages);
  return pages;
}

/** Lays out and prints (system dialog → "Uložit jako PDF"). Returns the page count. */
export async function printPages(docs: PageDoc[], setup: PageSetup): Promise<number> {
  if (document.fonts?.ready) await document.fonts.ready;
  const host = el('div', 'sr-measure');
  document.body.append(host);
  const pages = layoutPages(docs, setup, host);
  const root = document.getElementById('print-root')!;
  root.replaceChildren(...pages);
  root.dataset.revisions = '';
  host.remove();
  let style = document.getElementById('page-style') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${PAPER[setup.paper].css} ${setup.orientation}; margin: 0; }`;
  window.print();
  return pages.length;
}
