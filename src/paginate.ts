import { imageBox } from './scriptimages';
import { Block, cleanPageLayout, ElementType, PageGeometry, PageSize, Project, type StoredFormat } from './types';
import { dualPairs, dualSides, dualWidth, type DualPair } from './dual';
import { elementStyle, FILM_STYLE } from './scriptformats';
import { inPair } from './textdiff';

/**
 * Page geometry (inches), Hollywood standard: Courier 12pt = 10 characters per inch,
 * 6 lines per inch, left margin 1.5", text column 6" – the film template (scriptformats.ts FILM_STYLE).
 * These values must match the CSS in styles/paper.css (tests/paper-test.ts). Another format template
 * (#356, D-178) comes through `PageRules.format` (`geometryOf`, `spaceBefore`).
 */
export const GEOMETRY: Readonly<Record<ElementType, { indent: number; width: number }>> = Object.fromEntries(
  (Object.keys(FILM_STYLE) as ElementType[]).map((t) => [t, { indent: FILM_STYLE[t].indent, width: FILM_STYLE[t].width }]),
) as Record<ElementType, { indent: number; width: number }>;

/** Blank lines before an element (when it is not first on the page) – the film template. */
export const SPACE_BEFORE: Readonly<Record<ElementType, number>> = Object.fromEntries(
  (Object.keys(FILM_STYLE) as ElementType[]).map((t) => [t, FILM_STYLE[t].space]),
) as Record<ElementType, number>;

/** The geometry of an element in the project's format template (#356). */
export function geometryOf(t: ElementType, rules: PageRules = STANDARD_RULES): { indent: number; width: number } {
  if (!rules.format) return GEOMETRY[t] ?? GEOMETRY.action;
  const e = elementStyle(t, rules.format);
  return { indent: e.indent, width: e.width };
}

/** Blank lines before an element in the project's format template (#356). */
export function spaceBefore(t: ElementType, rules: PageRules = STANDARD_RULES): number {
  return rules.format ? elementStyle(t, rules.format).space : (SPACE_BEFORE[t] ?? 1);
}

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
export const CONTD_RE = /\(\s*(?:cont['’]?d\.?|cont\.|continued|pokrač\.?|pokračuje)\s*\)/i;

/**
 * How a project's pages break (#298): the width of a full-width line (action, scene heading, transition)
 * in characters – Standard 60 or Modern 61 – and whether a paragraph may break between any two lines
 * (`anywhere`) or only at the end of a sentence (the default).
 */
export interface PageRules {
  width: 60 | 61;
  anywhere: boolean;
  /**
   * A dual dialogue may break across pages, each column with (MORE) / (CONT'D) (#350, D-170); else kept whole –
   * unless it is taller than a page: that one always breaks (#745, D-261).
   */
  splitDual?: boolean;
  /**
   * Footnotes (#359, D-177): the lines the footnotes of an element take at the bottom of its page, by element
   * id (`footnoteReserve`). Counted with the element – so its page keeps room for them – which is then never
   * broken across pages (a mark and its note always on one page).
   */
  notes?: ReadonlyMap<string, number>;
  /** The format template (#356, D-178) other than a film: the geometry and blank lines of its elements. */
  format?: StoredFormat;
}

export const STANDARD_RULES: Readonly<PageRules> = { width: 60, anywhere: false };

/** The rules of a project's pages (read through the validation – a stray value never breaks the pages). */
export function pageRules(p: Pick<Project, 'pageLayout'> & { textMarks?: Project['textMarks'] }): PageRules {
  const l = cleanPageLayout(p.pageLayout);
  // splitDual only when on: the rules of a project without it read as before.
  const out: PageRules = { width: l?.width === 61 ? 61 : 60, anywhere: l?.breakAnywhere === true, ...(l?.splitDual ? { splitDual: true } : {}), ...(l?.format ? { format: l.format } : {}) };
  // Footnotes (#359) only when there are some: the pages of a script without them break as before.
  const notes = footnoteReserve(p.textMarks, out);
  if (notes.size) out.notes = notes;
  return out;
}

/**
 * The rules for the length of the script on screen (#359): the runtime and the eighths of scenes count no
 * footnotes (they take room on the printed page, not time).
 */
export function withoutNotes(rules: PageRules | undefined): PageRules | undefined {
  if (!rules?.notes) return rules;
  const { notes: _notes, ...rest } = rules;
  return rest;
}

/** Characters before a footnote's text at the bottom of the page (its number and a space). */
export const FOOTNOTE_INDENT = 4;
/** Lines a footnote takes at the bottom of its page: its text after its number, at the full width, and the line above it. */
export function footnoteLines(text: string, rules: PageRules = STANDARD_RULES): number {
  // A placeholder word as wide as the number and its space (the wrap counts no leading spaces).
  return 1 + wrap('x'.repeat(FOOTNOTE_INDENT - 1) + ' ' + text.replace(/\s+/g, ' ').trim(), rules.width);
}

/**
 * The footnotes of a page that fit in the `room` lines under its text (#745, D-261). When not all do, the longest go
 * first (of equally long ones the last, #781) – after the script, whole (`out`) – until the rest and a line saying so
 * (`say`) fit; `low` = not even that line does: the page is full of text.
 */
export function fitFootnotes<T extends { n: number; text: string }>(notes: readonly T[], room: number, rules: PageRules = STANDARD_RULES): { left: T[]; out: T[]; say: string; low: boolean } {
  const lines = (text: string) => footnoteLines(text, rules);
  const sum = (l: readonly T[]) => l.reduce((n, f) => n + lines(f.text), 0);
  const left = [...notes];
  const out: T[] = [];
  let say = '';
  while (left.length && sum(left) + (say ? lines(say) : 0) > room) {
    const longest = left.reduce((a, b) => (lines(b.text) >= lines(a.text) ? b : a));
    left.splice(left.indexOf(longest), 1);
    out.push(longest);
    out.sort((a, b) => a.n - b.n);
    say = `Celé znění na konci: ${out.map((f) => f.n).join(', ')}`;
  }
  return { left, out, say, low: out.length > 0 && lines(say) > room };
}

/** The lines the footnotes of each element take at the bottom of its page (#359, D-177). */
export function footnoteReserve(marks: Project['textMarks'], rules: PageRules = STANDARD_RULES): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of marks ?? []) if (m.kind === 'footnote' && m.note) out.set(m.blockId, (out.get(m.blockId) ?? 0) + footnoteLines(m.note.text, rules));
  return out;
}

/** A full-width element (no indent, the whole 6" column): its width follows the width preset. */
const isFull = (g: { indent: number; width: number }): boolean => g.indent === 0 && g.width === 6;

/** Characters on a line of an element (in the project's format template, #356). */
export function lineWidth(t: ElementType, rules: PageRules = STANDARD_RULES): number {
  const g = geometryOf(t, rules);
  return isFull(g) ? rules.width : Math.floor(g.width * CPI + 1e-9);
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
          // Never inside an emoji: the line would start with its half.
          if (inPair(text, ws)) {
            ws--;
            len++;
          }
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
  // An image paragraph (#359, D-177): its picture's box, then the caption (an empty one keeps its line, as
  // any empty element). Never broken across pages (not in SPLITS).
  const fn = rules.notes?.get(b.id) ?? 0;
  if (b.type === 'image') return imageBox(b.img).lines + wrap(b.text, lineWidth(b.type, rules)) + fn;
  return wrap(b.text, lineWidth(b.type, rules)) + fn;
}

/**
 * Lines of every element on the page: a speech of a dual dialogue (#350, D-170) at the widths of its column.
 * Its column = `dualSides` (given when known).
 */
export function blockHeights(blocks: Block[], rules: PageRules = STANDARD_RULES, sides = dualSides(blocks)): number[] {
  const h = blocks.map((b, i) => (sides[i] && b.type !== 'note' ? wrap(b.text, dualWidth(b.type)) : blockLines(b, rules)));
  // Footnotes of a dual dialogue (#359): the page holds those of both columns – all of them on each column's
  // cue (the pair is as tall as its taller column).
  const notes = rules.notes;
  if (notes?.size) {
    for (let i = 0; i < blocks.length; i++) {
      if (sides[i] !== 'l' || sides[i - 1] === 'l') continue;
      let mid = i;
      while (sides[mid] === 'l') mid++;
      let end = mid;
      while (sides[end] === 'r') end++;
      let n = 0;
      for (let k = i; k < end; k++) n += notes.get(blocks[k].id) ?? 0;
      if (n && mid < end) {
        h[i] += n;
        h[mid] += n;
      }
    }
  }
  return h;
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

/**
 * The cue repeated on a page of `LPP` lines (`width` characters a line): `contdCue`, unless it is so long that
 * the speech would never get on (#745) – then one line of its beginning.
 */
export function contdOn(cue: string, width: number, LPP: number): string {
  const full = contdCue(cue);
  if (wrap(full, width) + 1 + MIN_SPLIT_LINES <= LPP) return full;
  let k = Math.max(1, width - CONTD_TEXT.length - 2);
  if (inPair(full, k)) k--;
  return `${full.slice(0, k).trimEnd()}… ${CONTD_TEXT}`;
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
  /** In the right column of a dual dialogue whose left column breaks at the same place (#350): one page number. */
  twin?: true;
}

/**
 * A dual dialogue laid out (#350, D-170): the pair and the height of each column as the editor draws it – its
 * lines (cue, text, „(MORE)“ and „(CONT'D)“ cues), the unused lines at the bottom of the pages it breaks over
 * and the number of those breaks (each adds the margins and the gap between sheets).
 */
export interface DualPlace extends DualPair {
  cols: [DualColumn, DualColumn];
}
export interface DualColumn {
  lines: number;
  pads: number;
  marks: number;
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
  /** The dual dialogues (#350, D-170): where they are and how tall their columns are. */
  duals?: DualPlace[];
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
  // A pair's end: the element after it (the notes right after it are in its right column – dual.ts).
  const at = (k: number) => (k < keep.length ? keep[k] : blocks.length);
  const duals = p.duals?.map((d) => ({ ...d, start: keep[d.start], mid: keep[d.mid], end: at(d.end) }));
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
  return { ...p, breaks, splits, blockPage, blockLine, ...(duals ? { duals } : {}) };
}

function paginateText(blocks: Block[], LPP: number, heights?: number[], rules: PageRules = STANDARD_RULES): Pagination {
  // Dual dialogues (#350, D-170): their speeches at the widths of the columns.
  const pairs = dualPairs(blocks);
  const sides = dualSides(blocks, pairs);
  const pairAt = new Map(pairs.map((d) => [d.start, d]));
  const duals: DualPlace[] = [];
  let h = heights ?? blockHeights(blocks, rules, sides);
  let ownHeights = !heights;
  /** Another height of element `i` (never written into the caller's list). */
  const setHeight = (i: number, lines: number) => {
    if (!ownHeights) h = h.slice();
    ownHeights = true;
    h[i] = lines;
  };
  /** An element with footnotes stays on one page with them (#359) – unless it is taller than a page. */
  const whole = (i: number) => !!rules.notes?.has(blocks[i].id) && h[i] <= LPP;
  /** Characters on a line of block `i` (in its column when it is in a dual dialogue). */
  const widthOf = (i: number) => (sides[i] ? dualWidth(blocks[i].type) : lineWidth(blocks[i].type, rules));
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
  const linesFrom = (i: number, from: number) => (from ? wrap(blocks[i].text.slice(from), widthOf(i)) : h[i]);

  /**
   * Places block `i` (already on this page – `blockPage` set) from `from` on, broken across as many pages
   * as it needs: at the end of a sentence (or any line), at least MIN_SPLIT_LINES lines on each page.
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
    if (used + rest <= LPP) used += rest;
    else overflow(i, from);
  };

  /**
   * The last resort (#745): block `i` from `from` on, which has no better place to break and doesn't fit on the
   * rest of this page, goes on over the next pages line by line – the print cuts off whatever is below the
   * paper's edge, so nothing may ever stay there.
   */
  const overflow = (i: number, from: number) => {
    const b = blocks[i];
    const w = widthOf(i);
    // A picture's box never breaks: the lines after it are its caption's.
    const box = b.type === 'image' && from === 0 ? imageBox(b.img).lines : 0;
    // The footnotes of an element: as much room as its last page has (the rest is printed after the script).
    const notes = from === 0 ? Math.max(0, h[i] - box - wrap(b.text, w)) : 0;
    let head = box;
    for (;;) {
      const starts = lineStarts(b.text.slice(from), w);
      const room = LPP - used - head;
      // (A blank line at the very end is no page of its own.)
      if (starts.length <= room || (room > 0 && from + starts[room] >= b.text.length)) {
        used = Math.min(LPP, used + head + starts.length + notes);
        return;
      }
      if (room < 1) {
        if (from > 0 || used === 0) break; // a page too small even for a picture or one line
        breaks.set(i, { page: page + 1, pad: Math.max(0, LPP - used) });
        page++;
        used = 0;
        blockPage[i] = page;
        blockLine[i] = 0;
        continue;
      }
      from += starts[room];
      addSplit(i, { offset: from, page: page + 1, pad: 0 });
      page++;
      used = 0;
      head = 0;
    }
    used += head + wrap(b.text.slice(from), w);
    while (used > LPP) {
      used -= LPP;
      page++;
    }
  };

  for (let i = 0; i < blocks.length; i++) {
    const t = blocks[i].type;

    if (t === 'character') {
      i = (pairAt.has(i) ? dualSpeech(i) : speech(i)) - 1;
      continue;
    }

    let need = (used === 0 ? 0 : spaceBefore(t, rules)) + h[i];
    // Keep-with-next rules.
    if (t === 'scene' && i + 1 < blocks.length) {
      need += spaceBefore(blocks[i + 1].type, rules) + Math.min(h[i + 1], 2);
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
      const sb = spaceBefore(t, rules);
      const room = LPP - used - sb;
      const w = lineWidth(t, rules);
      // One taller than a page breaks between lines here rather than leave the rest of the page empty.
      // So does one under a heading on top of the page (moving it would leave the heading alone).
      const force = h[i] > LPP || underTopHeading(i);
      const sp = SPLITS.has(t) && !whole(i) ? (findSplit(blocks[i].text, 0, w, room, anywhere) ?? (force ? findSplit(blocks[i].text, 0, w, room, true) : null)) : null;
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
    used += used === 0 ? 0 : spaceBefore(t, rules);
    blockPage[i] = page;
    blockLine[i] = used;
    if (SPLITS.has(t) && !whole(i)) flow(i, 0);
    else if (used + h[i] <= LPP) used += h[i];
    else overflow(i, 0);
  }

  /**
   * The latest place to break a speech ending at `end` from block `start` / offset `from` on when `room`
   * lines are left for it on this page (the cue and „(MORE)“ already taken off): `j` the block the next page
   * starts in, `at` the offset in it (0 = between blocks), `lines` the speech's lines left on this page.
   * `hard` (#745): after any line of any of its elements – for what has no such place and is taller than a page.
   */
  function speechBreak(end: number, room: number, start: number, from: number, anywhereNow: boolean, hard = false): { j: number; at: number; lines: number } | null {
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
      if (blocks[j].type === 'dialogue' && before < room && !whole(j)) {
        const sp = findSplit(blocks[j].text, j === start ? from : 0, widthOf(j), room - before, anywhereNow);
        if (sp) best = { j, at: sp.at, lines: before + sp.lines };
      }
      if (hard) {
        if (j > start && before > 0) best = { j, at: 0, lines: before };
        const f = j === start ? from : 0;
        const starts = lineStarts(blocks[j].text.slice(f), widthOf(j));
        const k = Math.min(room - before, starts.length - 1);
        if (k > 0 && f + starts[k] < blocks[j].text.length) best = { j, at: f + starts[k], lines: before + k };
      }
      before += lj;
    }
    return best;
  }

  /** A cue that leaves no room for a line of its speech and „(MORE)“ under it is broken as well (#745). */
  function longCue(lines: number): boolean {
    return lines + 1 + MIN_SPLIT_LINES > LPP;
  }
  /** A page that starts in element `j` at `at` goes on with the speech of cue `c` (as pagelock.ts `continues`). */
  function goesOn(c: number, j: number, at: number): boolean {
    return j > c + 1 || (j === c + 1 && at > 0);
  }

  /**
   * A speech: the cue at `c` and the parentheticals / dialogue after it. Kept together when it fits; else
   * broken (#298) – between its blocks or inside a dialogue, never after the cue or a parenthetical, with
   * at least MIN_SPLIT_LINES lines of it on each page: „(MORE)“ at the bottom, „JMÉNO (CONT'D)“ on top of
   * the next page. One that has no such place and doesn't fit on a page either breaks after any line (#745).
   * Returns the index after the speech.
   */
  function speech(c: number): number {
    let end = c + 1;
    while (end < blocks.length && (blocks[end].type === 'parenthetical' || blocks[end].type === 'dialogue')) end++;
    const contd = contdOn(blocks[c].text, lineWidth('character', rules), LPP);
    const contdLines = wrap(contd, lineWidth('character', rules));
    const breakAt = (room: number, start: number, from: number, anywhereNow: boolean, hard = false) => speechBreak(end, room, start, from, anywhereNow, hard);

    let j = c + 1;
    let from = 0;
    let cueLines = h[c];
    let all = cueLines;
    for (let k = j; k < end; k++) all += h[k];
    /**
     * The speech whole in `room` lines, its footnotes with what its text leaves (#745); false = nothing to gain by it.
     * Only where there is no place to break it: the pages of a script that had one stay as they were.
     */
    const fitNotes = (room: number): boolean => {
      if (!rules.notes) return false;
      const text: number[] = [];
      for (let k = c; k < end; k++) text.push(rules.notes.has(blocks[k].id) ? Math.min(h[k], wrap(blocks[k].text, widthOf(k))) : h[k]);
      let left = room - text.reduce((a, b) => a + b, 0);
      if (left < 0) return false;
      let cut = false;
      text.forEach((n, x) => {
        const keep = Math.min(h[c + x] - n, left);
        left -= keep;
        if (n + keep < h[c + x]) cut = true;
        setHeight(c + x, n + keep);
      });
      cueLines = h[c];
      return cut;
    };
    if (all > LPP) {
      // Footnotes that would not fit on a page even with their element alone take the room there is.
      if (rules.notes) {
        for (let k = j; k < end; k++) {
          // (Under the cue, or under the repeated one, which has none; a line for „(MORE)“ but after the last element.)
          const most = LPP - (k === c + 1 ? cueLines : contdLines) - (k < end - 1 ? 1 : 0);
          if (!rules.notes.has(blocks[k].id) || h[k] <= most) continue;
          const text = wrap(blocks[k].text, widthOf(k));
          if (blocks[k].type !== 'dialogue' || text < MIN_SPLIT_LINES * 2) setHeight(k, Math.max(text, most));
        }
        // Those of the cue itself leave the speech its room – or some of it, when it doesn't fit on a page.
        // (Under a heading – but not one so long that the cue has no room under it.)
        const above = c > 0 && sceneAt === c - 1 ? h[c - 1] + spaceBefore('character', rules) : 0;
        const heading = longCue(above + wrap(blocks[c].text, widthOf(c))) ? 0 : above;
        if (longCue(cueLines + heading) && !fitNotes(LPP - heading)) setHeight(c, Math.min(cueLines, Math.max(wrap(blocks[c].text, widthOf(c)), LPP - heading - 1 - MIN_SPLIT_LINES)));
        cueLines = h[c];
      }
      if (longCue(cueLines)) {
        j = c;
        cueLines = 0;
      }
    }
    let cont = false; // on a page the speech continues on („(CONT'D)“)
    const restLines = () => {
      let n = 0;
      for (let k = j; k < end; k++) n += k === j ? linesFrom(k, from) : h[k];
      return n;
    };
    for (;;) {
      const sb = !cont && used > 0 ? spaceBefore('character', rules) : 0;
      if (used + sb + cueLines + restLines() <= LPP) break;
      // On top of the page – or under a heading that is: moving on would leave the heading alone.
      const top = used === 0 || (!cont && underTopHeading(c));
      const room = LPP - used - sb - cueLines - 1;
      let sp = breakAt(room, j, from, anywhere);
      // On top of a page the speech can't move on: it breaks between lines when no sentence ends fit.
      if (!sp && top && !anywhere) sp = breakAt(room, j, from, true);
      if (!sp && top && !cont && j > c && fitNotes(LPP - used - sb)) continue;
      if (!sp && top) sp = breakAt(room, j, from, true, true);
      if (!sp) {
        if (used > 0 && !cont) {
          breakBefore(c);
          continue;
        }
        break; // no room for a line of it at all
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
      const on = goesOn(c, sp.j, sp.at);
      addSplit(sp.j, { offset: sp.at, page: page + 1, pad: Math.max(0, LPP - used - (on ? 1 : 0)), ...(on ? { more: true as const, contd } : {}) });
      page++;
      used = 0;
      cueLines = on ? contdLines : 0;
      if (sp.at === 0) {
        blockPage[sp.j] = page;
        blockLine[sp.j] = cueLines;
      }
      j = sp.j;
      from = sp.at;
      cont = true;
    }
    // The (rest of the) speech on this page.
    used += !cont && used > 0 ? spaceBefore('character', rules) : 0;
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
      const start = k === j ? from : 0;
      const lines = linesFrom(k, start);
      if (used + lines <= LPP) used += lines;
      else overflow(k, start);
    }
    return end;
  }

  /**
   * A dual dialogue (#350, D-170): the pair from its left cue `c` – the two speeches side by side, as tall as
   * the taller column. Kept whole (moved on to the next page as a speech is); with the rule `splitDual` – and
   * always when it is taller than a page (#745, D-261) – broken as a speech is, each column on its own at the
   * same page break: „(MORE)“ under a column that goes on, its cue with „(CONT'D)“ on top of the next page.
   * Returns the index after the pair.
   */
  function dualSpeech(c: number): number {
    const pr = pairAt.get(c)!;
    const height = (from: number, to: number) => {
      let n = 0;
      for (let k = from; k < to; k++) n += h[k];
      return n;
    };
    // The pair's footnotes are counted on its cues, the same lines on both: they alone never make it tall.
    const cueText = [pr.start, pr.mid].map((cue) => Math.min(h[cue], wrap(blocks[cue].text, widthOf(cue))));
    const notes = h[pr.start] - cueText[0];
    const text = Math.max(height(pr.start, pr.mid) - notes, height(pr.mid, pr.end) - (h[pr.mid] - cueText[1]));
    const tall = text > LPP;
    const split = tall || !!rules.splitDual;
    /** The footnotes take at most `room` lines. */
    const cutNotes = (room: number) => [pr.start, pr.mid].forEach((cue, k) => setHeight(cue, cueText[k] + Math.min(notes, Math.max(0, room))));
    const column = (cue: number, end: number) => {
      const contd = contdOn(blocks[cue].text, dualWidth('character'), LPP);
      const long = tall && longCue(wrap(blocks[cue].text, widthOf(cue)));
      return { cue, end, j: long ? cue : cue + 1, from: 0, cueLines: long ? 0 : h[cue], contd, contdLines: wrap(contd, dualWidth('character')), started: false, done: false, next: -1, stat: { lines: 0, pads: 0, marks: 0 } };
    };
    const cols = [column(pr.start, pr.mid), column(pr.mid, pr.end)];
    type Col = (typeof cols)[number];
    const rest = (x: Col) => {
      if (x.done) return 0;
      let n = x.cueLines;
      for (let k = x.j; k < x.end; k++) n += k === x.j ? linesFrom(k, x.from) : h[k];
      return n;
    };
    /** Lays out column `x` on this page from line `base` on up to block `stop` (offset 0 there); its lines. */
    const place = (x: Col, base: number, stop: number) => {
      let at = base;
      if (!x.started) {
        blockPage[x.cue] = page;
        blockLine[x.cue] = at;
        x.started = true;
      }
      at += x.cueLines;
      for (let k = x.j; k < stop; k++) {
        if (!(k === x.j && x.from > 0)) {
          blockPage[k] = page;
          blockLine[k] = at;
        }
        at += k === x.j ? linesFrom(k, x.from) : h[k];
      }
      return at;
    };
    /**
     * Where each column breaks with `room` lines left (null = it fits whole); a column that can't = null. `hard`:
     * a column with no better place breaks after any line (#745).
     */
    const plan = (room: number, anywhereNow: boolean, hard = false) => {
      const at = (x: Col, h?: boolean) => speechBreak(x.end, room - x.cueLines - 1, x.j, x.from, anywhereNow, h);
      const out = cols.map((x) => (x.done || rest(x) <= room ? null : (at(x) ?? (hard ? at(x, true) : null))));
      return cols.some((x, k) => !out[k] && !x.done && rest(x) > room) ? null : out;
    };
    let cont = false;
    for (;;) {
      const sb = !cont && used > 0 ? spaceBefore('character', rules) : 0;
      const room = LPP - used - sb;
      if (Math.max(rest(cols[0]), rest(cols[1])) <= room) break;
      // On top of the page – or under a heading that is: moving on would leave the heading alone.
      const top = used === 0 || (!cont && underTopHeading(c));
      let sps = split ? plan(room, anywhere) : null;
      if (!sps && split && top && !anywhere) sps = plan(room, true);
      if (!sps && top && !cont && !tall && notes > 0 && text <= room) {
        // Its text fits here, only the footnotes don't: they take the room there is.
        cutNotes(room - text);
        for (const x of cols) x.cueLines = h[x.cue];
        break;
      }
      const some = Math.max(0, room - 1 - MIN_SPLIT_LINES - Math.max(...cueText));
      if (!sps && top && !cont && tall && h[pr.start] - cueText[0] > some) {
        // Those of a tall pair with no place to break leave some room for its text.
        cutNotes(some);
        for (const x of cols) if (x.j > x.cue) x.cueLines = h[x.cue];
        continue;
      }
      if (!sps && split && top) sps = plan(room, true, true);
      if (!sps) {
        // (Also one that fits on a page but not under the heading on top of this one: whole on the next page.)
        if (used > 0 && !cont) {
          breakBefore(c);
          if (tall) {
            // On the next page there is room for the footnotes again.
            cutNotes(notes);
            for (const x of cols) if (x.j > x.cue) x.cueLines = h[x.cue];
          }
          continue;
        }
        break; // no room for a line of it at all
      }
      used += sb;
      const base = used;
      cols.forEach((x, k) => {
        if (x.done) return;
        const sp = sps![k];
        const at = place(x, base, sp ? sp.j : x.end);
        if (!sp) {
          x.stat.lines += at - base;
          x.done = true;
          return;
        }
        if (sp.at > 0 && !(sp.j === x.j && x.from > 0)) {
          blockPage[sp.j] = page;
          blockLine[sp.j] = at;
        }
        const lines = x.cueLines + sp.lines;
        const on = goesOn(x.cue, sp.j, sp.at);
        const pad = Math.max(0, LPP - base - lines - (on ? 1 : 0));
        addSplit(sp.j, { offset: sp.at, page: page + 1, pad, ...(on ? { more: true as const, contd: x.contd } : {}), ...(k === 1 && sps![0] ? { twin: true as const } : {}) });
        x.stat.lines += lines + (on ? 1 : 0);
        x.stat.pads += pad;
        x.stat.marks++;
        x.next = sp.at === 0 ? sp.j : -1;
        x.j = sp.j;
        x.from = sp.at;
        x.cueLines = on ? x.contdLines : 0;
      });
      page++;
      used = 0;
      cont = true;
      for (const x of cols) {
        if (x.done || x.next < 0) continue;
        blockPage[x.next] = page;
        blockLine[x.next] = x.cueLines;
      }
    }
    // The (rest of the) pair on this page.
    used += !cont && used > 0 ? spaceBefore('character', rules) : 0;
    const base = used;
    let tallest = 0;
    for (const x of cols) {
      if (x.done) continue;
      const n = place(x, base, x.end) - base;
      x.stat.lines += n;
      tallest = Math.max(tallest, n);
    }
    used = base + tallest;
    while (used > LPP) {
      used -= LPP;
      page++;
    }
    // The room of the pair's footnotes (on its cues) is not drawn in the columns: the editor would move the right
    // one up by it.
    for (const x of cols) x.stat.lines -= h[x.cue] - wrap(blocks[x.cue].text, widthOf(x.cue));
    duals.push({ ...pr, cols: [cols[0].stat, cols[1].stat] });
    return pr.end;
  }

  const pageCount = Math.max(1, page);
  return {
    pageCount,
    linesPerPage: LPP,
    breaks,
    splits,
    blockPage,
    blockLine,
    ...(duals.length ? { duals } : {}),
    lastUsed: used,
    minutes: blocks.length ? pageCount - 1 + used / LPP : 0,
  };
}

/**
 * The estimated runtime in minutes (1 page = 1 minute) – always of standard pages: a fitted layout or a
 * format template (#356) changes the page count, not the film's length (D-148).
 */
export function runtimeMinutes(blocks: Block[], size: PageSize, pag?: Pagination, g?: PageGeometry, rules?: PageRules): number {
  // Footnotes (#359) are no screen time: the pages counted without them. A format template other than a film
  // (#356, D-178) neither: the runtime is of the film's pages.
  if (pag && !g && !rules?.notes && !rules?.format) return pag.minutes;
  const { format: _format, ...film } = withoutNotes(rules) ?? STANDARD_RULES;
  return paginate(blocks, size, undefined, film).minutes;
}

export function formatRuntime(minutes: number): string {
  const m = Math.round(minutes);
  if (m < 60) return `${m} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}
