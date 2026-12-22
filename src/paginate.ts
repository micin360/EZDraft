import { Block, ElementType, PageGeometry, PageSize } from './types';

/**
 * Page geometry (inches), Hollywood standard: Courier 12pt = 10 characters per inch,
 * 6 lines per inch, left margin 1.5", text column 6".
 * These values must match the CSS in styles/paper.css (tests/paper-test.ts).
 */
export const GEOMETRY: Record<ElementType, { indent: number; width: number }> = {
  scene: { indent: 0, width: 6 },
  action: { indent: 0, width: 6 },
  character: { indent: 2.2, width: 3.8 },
  parenthetical: { indent: 1.6, width: 2.4 },
  dialogue: { indent: 1.0, width: 3.5 },
  transition: { indent: 0, width: 6 },
  shot: { indent: 0, width: 6 },
  general: { indent: 0, width: 6 },
  act: { indent: 0, width: 6 },
};

/** Blank lines before an element (when it is not first on the page). */
export const SPACE_BEFORE: Record<ElementType, number> = {
  scene: 1,
  action: 1,
  character: 1,
  parenthetical: 0,
  dialogue: 0,
  transition: 1,
  shot: 1,
  general: 1,
  act: 1,
};

/** An act break's text that ends an act („KONEC AKTU“, „END OF ACT ONE“): it closes the act's last page. */
export const ACT_END_RE = /^\s*(?:KONEC|END\s+OF)\b/i;
/**
 * An act break (#297, D-153) starts a new page (unless it is the first element on one) – not the end of an
 * act (G4: it stays on the act's last page, as Final Draft's „End of Act“).
 */
export const breaksPage = (b: Pick<Block, 'type' | 'text'>): boolean => b.type === 'act' && !ACT_END_RE.test(b.text);

const CPI = 10;

/** Page height in inches. */
export const PAGE_HEIGHT: Record<PageSize, number> = { letter: 11, a4: 11.69 };

/**
 * Usable lines per page: (page height − top − bottom margin) × lines per inch; the standard (1" margins,
 * 6 lines per inch) without a geometry. A fitted layout (#281, D-148) passes its own.
 */
export function linesPerPage(size: PageSize, g?: PageGeometry): number {
  if (!g) return size === 'a4' ? 58 : 54;
  // The rounding guards against 0.1-style float errors (9 × 6 = 53.99999…).
  // At least one line: a broken geometry never makes the pagination loop forever.
  return Math.max(1, Math.floor(Math.round((PAGE_HEIGHT[size] - g.top - g.bottom) * g.lpi * 1e6) / 1e6) || 1);
}

function wrapPara(p: string, width: number): number {
  if (!p.length) return 1;
  let lines = 1;
  let cur = 0;
  for (let w of p.split(' ')) {
    const need = cur === 0 ? w.length : cur + 1 + w.length;
    if (need <= width) {
      cur = need;
      continue;
    }
    if (cur > 0) lines++;
    while (w.length > width) {
      w = w.slice(width);
      lines++;
    }
    cur = w.length;
  }
  return lines;
}

export function blockLines(b: Block): number {
  const width = Math.floor(GEOMETRY[b.type].width * CPI);
  return b.text.split('\n').reduce((sum, p) => sum + wrapPara(p, width), 0);
}

export interface PageBreak {
  /** Number of the page that starts at this block. */
  page: number;
  /** Unused lines left at the bottom of the previous page. */
  pad: number;
}

export interface Pagination {
  pageCount: number;
  linesPerPage: number;
  /** Block index -> break info (block starts a new page). */
  breaks: Map<number, PageBreak>;
  /** Page (1-based) on which each block starts. */
  blockPage: number[];
  /** Lines used on the last page. */
  lastUsed: number;
  /** Estimated runtime in minutes (1 page = 1 minute). */
  minutes: number;
}

/** `g`: the page geometry of a fitted layout (#281, D-148); none = the standard. */
export function paginate(blocks: Block[], size: PageSize, g?: PageGeometry): Pagination {
  return paginateLines(blocks, linesPerPage(size, g));
}

/** Pagination with a given number of lines per page (the fitting tries several). */
export function paginateLines(blocks: Block[], LPP: number, heights?: number[]): Pagination {
  const h = heights ?? blocks.map(blockLines);
  const breaks = new Map<number, PageBreak>();
  const blockPage: number[] = [];
  let page = 1;
  let used = 0;

  for (let i = 0; i < blocks.length; i++) {
    const t = blocks[i].type;
    let need = (used === 0 ? 0 : SPACE_BEFORE[t]) + h[i];

    // Keep-with-next rules.
    if (t === 'scene' && i + 1 < blocks.length) {
      need += SPACE_BEFORE[blocks[i + 1].type] + Math.min(h[i + 1], 2);
    } else if (t === 'character') {
      // Character cue + all following parentheticals / dialogue stay together.
      for (let j = i + 1; j < blocks.length; j++) {
        const tj = blocks[j].type;
        if (tj !== 'parenthetical' && tj !== 'dialogue') break;
        need += h[j];
      }
    } else if (t === 'parenthetical' && i + 1 < blocks.length && blocks[i + 1].type === 'dialogue') {
      need += Math.min(h[i + 1], 2);
    }

    if (used > 0 && (breaksPage(blocks[i]) || used + Math.min(need, LPP) > LPP)) {
      breaks.set(i, { page: page + 1, pad: Math.max(0, LPP - used) });
      page++;
      used = 0;
    }
    used += (used === 0 ? 0 : SPACE_BEFORE[t]) + h[i];
    blockPage[i] = page;
    // A single element longer than a page simply overflows onto further pages.
    while (used > LPP) {
      used -= LPP;
      page++;
    }
  }

  const pageCount = Math.max(1, page);
  return {
    pageCount,
    linesPerPage: LPP,
    breaks,
    blockPage,
    lastUsed: used,
    minutes: blocks.length ? pageCount - 1 + used / LPP : 0,
  };
}

/**
 * The estimated runtime in minutes (1 page = 1 minute) – always of standard pages: a fitted layout
 * changes the page count, not the film's length (D-148).
 */
export function runtimeMinutes(blocks: Block[], size: PageSize, pag?: Pagination, g?: PageGeometry): number {
  return pag && !g ? pag.minutes : paginate(blocks, size).minutes;
}

export function formatRuntime(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
