import { Block, ElementType, PageSize } from './types';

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
};

/** Blank lines before an element (when it is not first on the page). */
export const SPACE_BEFORE: Record<ElementType, number> = {
  scene: 1,
  action: 1,
  character: 1,
  parenthetical: 0,
  dialogue: 0,
  transition: 1,
};

const CPI = 10;

/** Usable lines per page: (page height − 1" top − 1" bottom) × 6. */
export function linesPerPage(size: PageSize): number {
  return size === 'a4' ? 58 : 54;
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

export function paginate(blocks: Block[], size: PageSize): Pagination {
  const LPP = linesPerPage(size);
  const h = blocks.map(blockLines);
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

    if (used > 0 && used + Math.min(need, LPP) > LPP) {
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

export function formatRuntime(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
