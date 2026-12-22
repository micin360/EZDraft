import { Block, cleanPageLayout, ElementType, PageGeometry, PageSize, Project } from './types';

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
  note: { indent: 0, width: 6 },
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
  note: 1,
};

/** An act break's text that ends an act („KONEC AKTU“, „END OF ACT ONE“): it closes the act's last page. */
export const ACT_END_RE = /^\s*(?:KONEC|END\s+OF)\b/i;
/**
 * An act break (#297, D-153) starts a new page (unless it is the first element on one) – not the end of an
 * act (G4: it stays on the act's last page, as Final Draft's „End of Act“).
 */
export const breaksPage = (b: Pick<Block, 'type' | 'text'>): boolean => b.type === 'act' && !ACT_END_RE.test(b.text);

const CPI = 10;

// ------------------------------------------------------------------ rules (#298)

/**
 * The words of a split speech (#298): „(MORE)“ at the bottom of the page, „JMÉNO (CONT'D)“ at the top of
 * the next one. The only place they are written – the language of the script may choose others later.
 */
export const MORE_TEXT = '(MORE)';
export const CONTD_TEXT = "(CONT'D)";
/** A cue that already says it continues (any common spelling) gets no second „(CONT'D)“. */
const CONTD_RE = /\(\s*(?:cont['’]?d\.?|cont\.|continued|pokrač\.?|pokračuje)\s*\)/i;

/**
 * How a project's pages break (#298): the width of a full-width line (action, scene heading, transition)
 * in characters – Standard 60 or Modern 61 – and whether a paragraph may break between any two lines
 * (`anywhere`) or only at the end of a sentence (the default).
 */
export interface PageRules {
  width: 60 | 61;
  anywhere: boolean;
}

export const STANDARD_RULES: Readonly<PageRules> = { width: 60, anywhere: false };

/** The rules of a project's pages (read through the validation – a stray value never breaks the pages). */
export function pageRules(p: Pick<Project, 'pageLayout'>): PageRules {
  const l = cleanPageLayout(p.pageLayout);
  return { width: l?.width === 61 ? 61 : 60, anywhere: l?.breakAnywhere === true };
}

/** A full-width element (no indent, the whole 6" column): its width follows the width preset. */
const isFull = (t: ElementType): boolean => GEOMETRY[t].indent === 0 && GEOMETRY[t].width === 6;

/** Characters on a line of an element. */
export function lineWidth(t: ElementType, rules: PageRules = STANDARD_RULES): number {
  return isFull(t) ? rules.width : Math.floor(GEOMETRY[t].width * CPI);
}

// ------------------------------------------------------------------ lines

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

/**
 * Greedy word wrap of `text` (soft line breaks `\n` included) at `width` characters, as the browser
 * wraps the pre-wrap Courier column: words are separated by single spaces, a word longer than a line
 * is cut. `starts` (when given) receives the offset at which every line begins. Returns the line count.
 */
function wrap(text: string, width: number, starts?: number[]): number {
  let lines = 0;
  let i = 0;
  const n = text.length;
  for (;;) {
    // One paragraph: text[i, end).
    let end = text.indexOf('\n', i);
    if (end < 0) end = n;
    lines++;
    starts?.push(i);
    let cur = 0;
    let w = i;
    for (;;) {
      let we = text.indexOf(' ', w);
      if (we < 0 || we > end) we = end;
      let len = we - w;
      const need = cur === 0 ? len : cur + 1 + len;
      if (need <= width) cur = need;
      else {
        if (cur > 0) {
          lines++;
          starts?.push(w);
        }
        let ws = w;
        while (len > width) {
          len -= width;
          ws += width;
          lines++;
          starts?.push(ws);
        }
        cur = len;
      }
      if (we >= end) break;
      w = we + 1;
    }
    if (end >= n) break;
    i = end + 1;
  }
  return lines;
}

/** Lines of an element on the page; a working note (#341, D-165) takes none. */
export function blockLines(b: Block, rules: PageRules = STANDARD_RULES): number {
  if (b.type === 'note') return 0;
  return wrap(b.text, lineWidth(b.type, rules));
}

/** Lines of `text` at `width` characters. */
export const textLines = (text: string, width: number): number => wrap(text, width);

/** Offsets at which the lines of `text` begin (the first is 0). */
export function lineStarts(text: string, width: number): number[] {
  const out: number[] = [];
  wrap(text, width, out);
  return out;
}

/** Ends of a sentence: a terminator, optionally closing quotes / brackets, then a space or a line break. */
const SENTENCE_END = /[.!?…]["'“”‘’«»)\]]*(?=[ \n])/g;
/** A sentence begins with a capital, a digit, an opening quote / bracket or a dash. */
const SENTENCE_START = /[\p{Lu}\d"'„“‘‚«»(\[–—-]/u;
/**
 * A full stop after one of these is no end of a sentence: a number („5. května“), a single letter (an
 * initial) and common abbreviations (Czech and English, lower case).
 */
const NOT_AN_END = /(?:^|[\s(„“"'])(?:\d+|\p{L}|např|tzv|atd|apod|resp|tj|tzn|mj|cca|str|č|sv|ul|nám|tel|odst|ing|mgr|doc|prof|dr|mr|mrs|ms|st|jr|sr|vs|etc|viz)\.$/iu;

/**
 * Offsets in `text` where a sentence (or a paragraph after a soft line break) begins, after the first
 * character – the places a paragraph may break at when it breaks only at the end of a sentence.
 */
export function sentenceStarts(text: string): number[] {
  const out: number[] = [];
  const add = (at: number) => {
    // Skip the spaces / line breaks: the next page begins with the sentence itself.
    while (at < text.length && (text[at] === ' ' || text[at] === '\n')) at++;
    if (at > 0 && at < text.length && out[out.length - 1] !== at) out.push(at);
  };
  SENTENCE_END.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = SENTENCE_END.exec(text)); ) {
    const end = m.index + m[0].length;
    let next = end;
    while (next < text.length && text[next] === ' ') next++;
    // „Já… nevím“, „"Hello." he said“: the text goes on in lower case – the same sentence.
    if (next < text.length && text[next] !== '\n' && !SENTENCE_START.test(text[next])) continue;
    if (text[m.index] === '.' && NOT_AN_END.test(text.slice(Math.max(0, m.index - 12), m.index + 1))) continue;
    add(end);
  }
  for (let i = text.indexOf('\n'); i >= 0; i = text.indexOf('\n', i + 1)) add(i + 1);
  return [...new Set(out)].sort((a, b) => a - b);
}

/** The least lines of a broken paragraph on either page. */
export const MIN_SPLIT_LINES = 2;

/**
 * Where to break `text` from `from` on when only `room` lines are left on the page: the latest place that
 * leaves at least MIN_SPLIT_LINES lines on both pages (`lines` = those on this page). Only at the start of
 * a sentence unless `anywhere`. None fits = null.
 */
export function findSplit(text: string, from: number, width: number, room: number, anywhere: boolean): { at: number; lines: number } | null {
  if (room < MIN_SPLIT_LINES) return null;
  const rest = text.slice(from);
  const starts = lineStarts(rest, width);
  const total = starts.length;
  if (total < MIN_SPLIT_LINES * 2) return null;
  if (anywhere) {
    const k = Math.min(room, total - MIN_SPLIT_LINES);
    return k >= MIN_SPLIT_LINES ? { at: from + starts[k], lines: k } : null;
  }
  const cands = sentenceStarts(rest);
  for (let c = cands.length - 1; c >= 0; c--) {
    const s = cands[c];
    // Lines before the break: the wrap of a prefix is that of the whole up to its end. Trailing spaces hang
    // and the last line break ends the line – an empty line before it (a blank line between paragraphs)
    // stays on this page, as the editor and the PDF show it.
    let e = s;
    while (e > 0 && rest[e - 1] === ' ') e--;
    if (e > 0 && rest[e - 1] === '\n') e--;
    let lines = 0;
    while (lines < total && starts[lines] < e) lines++;
    if (e > 0 && rest[e - 1] === '\n') lines++;
    if (lines > room) continue;
    if (lines < MIN_SPLIT_LINES) return null;
    if (wrap(rest.slice(s), width) >= MIN_SPLIT_LINES) return { at: from + s, lines };
  }
  return null;
}

/** The repeated cue on the next page: „JMÉNO (CONT'D)“ (one that already says so stays as it is). */
export function contdCue(cue: string): string {
  const t = cue.replace(/\s+/g, ' ').trim();
  return CONTD_RE.test(t) ? t : `${t} ${CONTD_TEXT}`.trim();
}

// ------------------------------------------------------------------ pagination

export interface PageBreak {
  /** Number of the page that starts at this block. */
  page: number;
  /** Unused lines left at the bottom of the previous page. */
  pad: number;
  /** The page's label when the pages are locked (#345, D-169): „12A“, „11–12“; absent = its number. */
  label?: string;
}

/**
 * A page break inside a block or between the blocks of a speech (#298): the text from `offset` on is on
 * page `page`. `more`: „(MORE)“ ends the previous page (its line is not part of `pad`); `contd`: the cue
 * repeated at the top of the new page (one line).
 */
export interface PageSplit extends PageBreak {
  offset: number;
  more?: true;
  contd?: string;
}

export interface Pagination {
  pageCount: number;
  linesPerPage: number;
  /** Block index -> break info (the whole block starts a new page). */
  breaks: Map<number, PageBreak>;
  /**
   * Block index -> the page breaks inside it, by offset (#298). Offset 0 = the block starts a new page
   * inside a speech, with „(MORE)“ / „(CONT'D)“ (such a block is not in `breaks`).
   */
  splits: Map<number, PageSplit[]>;
  /** Page (1-based) on which each block starts. */
  blockPage: number[];
  /**
   * The line of its page each block starts on (0 = the top line, after the blank lines before it) – where the
   * margin notes of a printed page go (#341, D-165). A working note: the line of the text after it on its page
   * (the last line used when that text starts the next page).
   */
  blockLine?: number[];
  /** Lines used on the last page. */
  lastUsed: number;
  /** Estimated runtime in minutes (1 page = 1 minute). */
  minutes: number;
  /** Labels of the pages (index = page − 1) when the pages are locked (#345, `pagelock.ts`); absent = numbers. */
  labels?: string[];
}

/**
 * `g`: the page geometry of a fitted layout (#281, D-148); none = the standard. `rules`: the width preset
 * and the sentence rule (#298); none = the standard.
 */
export function paginate(blocks: Block[], size: PageSize, g?: PageGeometry, rules?: PageRules): Pagination {
  return paginateLines(blocks, linesPerPage(size, g), undefined, rules);
}

/** Blocks broken across pages (#298): a paragraph of action or general text (#339) and a speech's dialogue. */
const SPLITS: ReadonlySet<ElementType> = new Set<ElementType>(['action', 'general', 'dialogue']);

/**
 * Pagination with a given number of lines per page (the fitting tries several). Working notes (#341, D-165)
 * are never counted: the pages break as if they weren't there; a note is on the page the text after it
 * starts on (on the page before when that text starts a new one – the note stays at the bottom), after the
 * last text on the last page. They get no break of their own.
 */
export function paginateLines(blocks: Block[], LPP: number, heights?: number[], rules: PageRules = STANDARD_RULES): Pagination {
  if (!blocks.some((b) => b.type === 'note')) return paginateText(blocks, LPP, heights, rules);
  const keep: number[] = [];
  blocks.forEach((b, i) => {
    if (b.type !== 'note') keep.push(i);
  });
  const p = paginateText(
    keep.map((i) => blocks[i]),
    LPP,
    heights && keep.map((i) => heights[i]),
    rules,
  );
  const remap = <V>(m: Map<number, V>) => new Map([...m].map(([k, v]) => [keep[k], v] as [number, V]));
  const breaks = remap(p.breaks);
  const splits = remap(p.splits);
  const blockPage: number[] = new Array(blocks.length);
  const blockLine: number[] = new Array(blocks.length);
  keep.forEach((i, k) => {
    blockPage[i] = p.blockPage[k];
    blockLine[i] = p.blockLine?.[k] ?? 0;
  });
  let next = p.pageCount;
  let line = p.lastUsed;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].type !== 'note') {
      const br = breaks.get(i) ?? splits.get(i)?.find((s) => s.offset === 0);
      next = br ? br.page - 1 : blockPage[i];
      // At the bottom of the page before the text that starts a new one: the lines its page used.
      line = br ? Math.max(0, p.linesPerPage - br.pad) : blockLine[i];
    } else {
      blockPage[i] = Math.max(1, next);
      blockLine[i] = line;
    }
  }
  return { ...p, breaks, splits, blockPage, blockLine };
}

function paginateText(blocks: Block[], LPP: number, heights?: number[], rules: PageRules = STANDARD_RULES): Pagination {
  const h = heights ?? blocks.map((b) => blockLines(b, rules));
  const breaks = new Map<number, PageBreak>();
  const splits = new Map<number, PageSplit[]>();
  const blockPage: number[] = [];
  const blockLine: number[] = [];
  const anywhere = rules.anywhere;
  let page = 1;
  let used = 0;

  const addSplit = (i: number, s: PageSplit) => {
    const list = splits.get(i);
    if (list) list.push(s);
    else splits.set(i, [s]);
  };
  /** The last scene heading placed and the lines used on its page before it. */
  let sceneAt = -1;
  let sceneUsed = 0;
  /**
   * The whole block `i` starts the next page – with the scene heading right before it, when that is on
   * this page below other text: a heading never stays alone at the bottom of a page.
   */
  const breakBefore = (i: number) => {
    if (i > 0 && sceneAt === i - 1 && blockPage[i - 1] === page && sceneUsed > 0) {
      breaks.set(i - 1, { page: page + 1, pad: Math.max(0, LPP - sceneUsed) });
      page++;
      blockPage[i - 1] = page;
      blockLine[i - 1] = 0;
      used = h[i - 1];
      sceneUsed = 0;
      return;
    }
    breaks.set(i, { page: page + 1, pad: Math.max(0, LPP - used) });
    page++;
    used = 0;
  };
  /** Block `i` follows a scene heading that tops this page: moving it would leave the heading alone. */
  const underTopHeading = (i: number) => i > 0 && sceneAt === i - 1 && blockPage[i - 1] === page && sceneUsed === 0;
  /** Lines of block `i` from `from` on. */
  const linesFrom = (i: number, from: number) => (from ? wrap(blocks[i].text.slice(from), lineWidth(blocks[i].type, rules)) : h[i]);

  /**
   * Places block `i` (already on this page – `blockPage` set) from `from` on, broken across as many pages
   * as it needs: at the end of a sentence (or any line), at least MIN_SPLIT_LINES lines on each page; a
   * paragraph that can't break overflows as before.
   */
  const flow = (i: number, from: number) => {
    let rest = linesFrom(i, from);
    const w = lineWidth(blocks[i].type, rules);
    while (used + rest > LPP) {
      const room = LPP - used;
      let sp = findSplit(blocks[i].text, from, w, room, anywhere);
      // A paragraph that doesn't fit even on a page of its own breaks between lines when no sentence ends fit.
      // So does one under a heading on top of the page (it can't move on without leaving the heading alone).
      if (!sp && !anywhere && (used === 0 || rest > LPP || (from === 0 && underTopHeading(i)))) sp = findSplit(blocks[i].text, from, w, room, true);
      if (!sp) break;
      used += sp.lines;
      addSplit(i, { offset: sp.at, page: page + 1, pad: Math.max(0, LPP - used) });
      page++;
      used = 0;
      from = sp.at;
      rest = linesFrom(i, from);
    }
    used += rest;
    // A paragraph that can't break simply overflows onto further pages.
    while (used > LPP) {
      used -= LPP;
      page++;
    }
  };

  for (let i = 0; i < blocks.length; i++) {
    const t = blocks[i].type;

    if (t === 'character') {
      i = speech(i) - 1;
      continue;
    }

    let need = (used === 0 ? 0 : SPACE_BEFORE[t]) + h[i];
    // Keep-with-next rules.
    if (t === 'scene' && i + 1 < blocks.length) {
      need += SPACE_BEFORE[blocks[i + 1].type] + Math.min(h[i + 1], 2);
    } else if (t === 'parenthetical' && i + 1 < blocks.length && blocks[i + 1].type === 'dialogue') {
      need += Math.min(h[i + 1], 2);
    }

    // An act break starts a new page (#297, D-153) – never broken, never taking a heading along.
    if (used > 0 && breaksPage(blocks[i])) {
      breaks.set(i, { page: page + 1, pad: Math.max(0, LPP - used) });
      page++;
      used = 0;
    } else if (used > 0 && used + Math.min(need, LPP) > LPP) {
      // A paragraph breaks at the end of a sentence rather than move whole to the next page.
      const sb = SPACE_BEFORE[t];
      const room = LPP - used - sb;
      const w = lineWidth(t, rules);
      // One taller than a page breaks between lines here rather than leave the rest of the page empty.
      // So does one under a heading on top of the page (moving it would leave the heading alone).
      const force = h[i] > LPP || underTopHeading(i);
      const sp = SPLITS.has(t) ? (findSplit(blocks[i].text, 0, w, room, anywhere) ?? (force ? findSplit(blocks[i].text, 0, w, room, true) : null)) : null;
      if (sp) {
        used += sb;
        blockPage[i] = page;
        blockLine[i] = used;
        flow(i, 0);
        continue;
      }
      breakBefore(i);
    }
    if (t === 'scene') {
      sceneAt = i;
      sceneUsed = used;
    }
    used += used === 0 ? 0 : SPACE_BEFORE[t];
    blockPage[i] = page;
    blockLine[i] = used;
    if (SPLITS.has(t)) flow(i, 0);
    else {
      used += h[i];
      while (used > LPP) {
        used -= LPP;
        page++;
      }
    }
  }

  /**
   * A speech: the cue at `c` and the parentheticals / dialogue after it. Kept together when it fits; else
   * broken (#298) – between its blocks or inside a dialogue, never after the cue or a parenthetical, with
   * at least MIN_SPLIT_LINES lines of it on each page: „(MORE)“ at the bottom, „JMÉNO (CONT'D)“ on top of
   * the next page. Returns the index after the speech.
   */
  function speech(c: number): number {
    let end = c + 1;
    while (end < blocks.length && (blocks[end].type === 'parenthetical' || blocks[end].type === 'dialogue')) end++;
    const contd = contdCue(blocks[c].text);
    const contdLines = wrap(contd, lineWidth('character', rules));
    /**
     * The latest place to break the speech from block `start` / offset `from` on when `room` lines are left
     * for it on this page (the cue and „(MORE)“ already taken off): `j` the block the next page starts in,
     * `at` the offset in it (0 = between blocks), `lines` the speech's lines left on this page.
     */
    const breakAt = (room: number, start: number, from: number, anywhereNow: boolean): { j: number; at: number; lines: number } | null => {
      let best: { j: number; at: number; lines: number } | null = null;
      let before = 0;
      for (let j = start; j < end && before <= room; j++) {
        const lj = j === start ? linesFrom(j, from) : h[j];
        // Between blocks: only after a dialogue, at least MIN_SPLIT_LINES lines on each page.
        if (j > start && blocks[j - 1].type === 'dialogue' && before >= MIN_SPLIT_LINES) {
          let after = 0;
          for (let k = j; k < end; k++) after += h[k];
          if (after >= MIN_SPLIT_LINES) best = { j, at: 0, lines: before };
        }
        if (blocks[j].type === 'dialogue' && before < room) {
          const sp = findSplit(blocks[j].text, j === start ? from : 0, lineWidth('dialogue', rules), room - before, anywhereNow);
          if (sp) best = { j, at: sp.at, lines: before + sp.lines };
        }
        before += lj;
      }
      return best;
    };

    let j = c + 1;
    let from = 0;
    let cueLines = h[c];
    let cont = false; // on a page the speech continues on („(CONT'D)“)
    const restLines = () => {
      let n = 0;
      for (let k = j; k < end; k++) n += k === j ? linesFrom(k, from) : h[k];
      return n;
    };
    for (;;) {
      const sb = !cont && used > 0 ? SPACE_BEFORE.character : 0;
      if (used + sb + cueLines + restLines() <= LPP) break;
      // On top of the page – or under a heading that is: moving on would leave the heading alone.
      const top = used === 0 || (!cont && underTopHeading(c));
      const room = LPP - used - sb - cueLines - 1;
      let sp = breakAt(room, j, from, anywhere);
      // On top of a page the speech can't move on: it breaks between lines when no sentence ends fit.
      if (!sp && top && !anywhere) sp = breakAt(room, j, from, true);
      if (!sp) {
        if (!top && !cont) {
          breakBefore(c);
          continue;
        }
        break; // can't break at all: it overflows
      }
      used += sb;
      if (!cont) {
        blockPage[c] = page;
        blockLine[c] = used;
      }
      let at = used + cueLines;
      for (let k = j; k < sp.j; k++) {
        if (!(k === j && from > 0)) {
          blockPage[k] = page;
          blockLine[k] = at;
        }
        at += k === j ? linesFrom(k, from) : h[k];
      }
      if (sp.at > 0 && !(sp.j === j && from > 0)) {
        blockPage[sp.j] = page;
        blockLine[sp.j] = at;
      }
      used += cueLines + sp.lines;
      addSplit(sp.j, { offset: sp.at, page: page + 1, pad: Math.max(0, LPP - used - 1), more: true, contd });
      page++;
      used = 0;
      if (sp.at === 0) {
        blockPage[sp.j] = page;
        blockLine[sp.j] = contdLines;
      }
      j = sp.j;
      from = sp.at;
      cueLines = contdLines;
      cont = true;
    }
    // The (rest of the) speech on this page.
    used += !cont && used > 0 ? SPACE_BEFORE.character : 0;
    if (!cont) {
      blockPage[c] = page;
      blockLine[c] = used;
    }
    used += cueLines;
    for (let k = j; k < end; k++) {
      if (!(k === j && from > 0)) {
        blockPage[k] = page;
        blockLine[k] = used;
      }
      used += k === j ? linesFrom(k, from) : h[k];
    }
    while (used > LPP) {
      used -= LPP;
      page++;
    }
    return end;
  }

  const pageCount = Math.max(1, page);
  return {
    pageCount,
    linesPerPage: LPP,
    breaks,
    splits,
    blockPage,
    blockLine,
    lastUsed: used,
    minutes: blocks.length ? pageCount - 1 + used / LPP : 0,
  };
}

/**
 * The estimated runtime in minutes (1 page = 1 minute) – always of standard pages: a fitted layout
 * changes the page count, not the film's length (D-148).
 */
export function runtimeMinutes(blocks: Block[], size: PageSize, pag?: Pagination, g?: PageGeometry, rules?: PageRules): number {
  return pag && !g ? pag.minutes : paginate(blocks, size, undefined, rules).minutes;
}

export function formatRuntime(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
