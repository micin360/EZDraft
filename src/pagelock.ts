/**
 * Locked pages (#345, D-169). Pure logic (no DOM, testable in Node).
 *
 * Locking keeps where every page starts (an anchor: the element and the offset in it, with the page's
 * number). The script is then paginated page by page between the anchors: every locked page starts where
 * it started, what no longer fits on it flows onto A-pages (12A, 12B … Z, AA …), new material before the
 * first page makes A1, B1 …, and a locked page whose text is gone joins its number with the page before
 * („11–12“). Anchors move with local edits of their element (`shiftAnchors`); an anchor that no longer fits
 * (its element deleted, moved before an earlier page) is skipped – its number joins the page before.
 */
import { MORE_TEXT, STANDARD_RULES, contdOn, textLines, lineWidth, linesPerPage, paginate, paginateLines, pageRules, type DualPlace, type PageBreak, type PageRules, type PageSplit, type Pagination } from './paginate';
import { dualPairs, type DualPair } from './dual';
import { inPageRange, type PageRange } from './exportopts';
import { textDiff } from './textdiff';
import { pageGeometry, type Block, type PageAnchor, type PageLock, type PageSize, type PageGeometry, type Project } from './types';

/** Letters of A-pages: A … Z, AA, AB … (bijective base 26). `n` ≥ 1. */
export function pageLetters(n: number): string {
  let s = '';
  for (let k = Math.floor(n); k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
  return s;
}

/** Whether the place `o` in element `i` is inside a dual dialogue (#350, D-170) – after the start of its left cue: no page is anchored there. */
const inPair = (pairs: readonly DualPair[], i: number, o: number) => pairs.some((d) => (i > d.start || (i === d.start && o > 0)) && i < d.end);

/**
 * The anchors of the pages of a pagination: where each page starts (page 1 = the first element). A page that
 * starts inside a dual dialogue gets no anchor of its own: the pair stays whole, its pages keep their numbers.
 */
export function lockPages(blocks: Block[], pag: Pagination): PageLock | undefined {
  if (!blocks.length) return undefined;
  const pairs = pag.duals ?? [];
  const at = new Map<number, PageAnchor>();
  at.set(1, { b: blocks[0].id, o: 0, p: 1 });
  for (const [i, br] of pag.breaks) if (blocks[i] && !at.has(br.page) && !inPair(pairs, i, 0)) at.set(br.page, { b: blocks[i].id, o: 0, p: br.page });
  for (const [i, list] of pag.splits)
    for (const s of list) if (blocks[i] && !at.has(s.page) && !inPair(pairs, i, s.offset)) at.set(s.page, { b: blocks[i].id, o: s.offset, p: s.page });
  return { pages: [...at.values()].sort((a, b) => a.p - b.p) };
}

/**
 * Anchors moved with an edit of one element's text (local typing – as revision marks move): an anchor in
 * the edited part goes to its start. Returns whether any anchor moved.
 */
export function shiftAnchors(lock: PageLock | undefined, blockId: string, oldText: string, newText: string): boolean {
  if (!lock || oldText === newText) return false;
  const { p, oldEnd, newEnd } = textDiff(oldText, newText);
  const delta = newText.length - oldText.length;
  let moved = false;
  for (const a of lock.pages) {
    if (a.b !== blockId || a.o === 0) continue;
    const o = a.o <= p ? a.o : a.o >= oldEnd ? a.o + delta : Math.min(p, newEnd);
    if (o !== a.o) {
      a.o = o;
      moved = true;
    }
  }
  return moved;
}

/**
 * Anchors carried across a split or a join of elements (local typing): Enter inside an element moves the
 * anchors after the caret into the new element after it ('split', before `shiftAnchors`); Backspace joining an
 * element into the one before moves its anchors there ('join', after `shiftAnchors`). `last` = the elements'
 * texts before (by id). Returns whether any moved.
 */
export function carryAnchors(lock: PageLock | undefined, last: ReadonlyMap<string, string>, blocks: readonly Block[], phase: 'split' | 'join'): boolean {
  if (!lock) return false;
  let moved = false;
  const ids = new Set(blocks.map((b) => b.id));
  blocks.forEach((b, i) => {
    const old = last.get(b.id);
    if (old === undefined || old === b.text) return;
    // Split: this element kept the start, a new element right after it got the rest.
    const next = blocks[i + 1];
    if (phase === 'split' && next && !last.has(next.id) && old.startsWith(b.text) && old.endsWith(next.text) && b.text.length + next.text.length <= old.length) {
      const k = old.length - next.text.length;
      for (const a of lock.pages) {
        if (a.b !== b.id || a.o === 0 || a.o < b.text.length) continue;
        a.b = next.id;
        a.o = Math.max(0, a.o - k);
        moved = true;
      }
    }
    // Join: an element gone whose text now ends this one – after this one's text (Backspace), or after what is
    // left of it when a selection from inside it to the gone element was deleted (a whole page selected, #511).
    if (phase !== 'join') return;
    for (const a of lock.pages) {
      if (ids.has(a.b)) continue;
      const gone = last.get(a.b);
      if (!gone || !b.text.endsWith(gone)) continue;
      const head = b.text.slice(0, b.text.length - gone.length);
      if (!head.startsWith(old) && !old.startsWith(head)) continue;
      a.o += head.length;
      a.b = b.id;
      moved = true;
    }
  });
  return moved;
}

/**
 * The locked pages to send to the shared document (#345, D-169), as a value or null = send nothing. `base` = the
 * value this window last saw there (its shadow), `local` = this window's, `shared` = the document's now (all as
 * stored; undefined = unlocked). Typing only moves anchors inside their elements (`shiftAnchors`): such a change
 * never brings back pages a colleague unlocked meanwhile, and goes onto the colleague's concurrent lock anchor by
 * anchor (an anchor both moved: theirs). Locking anew or unlocking here is sent as it is (the last one wins).
 */
export function lockToSend(base: string | undefined, local: string, shared: string | undefined, stringify: (v: unknown) => string = JSON.stringify): string | null {
  if (shared === base || base === undefined) return local;
  const read = (v: string): PageLock | null => {
    try {
      const l = JSON.parse(v) as PageLock;
      return Array.isArray(l?.pages) ? l : null;
    } catch {
      return null;
    }
  };
  const b = read(base);
  const l = read(local);
  const key = (x: PageLock | null) => JSON.stringify(x?.pages.map((a) => [a.b, a.p]) ?? null);
  // Not only anchors moved here (locked anew): this window's lock.
  if (!b || !l || key(b) !== key(l)) return local;
  // Unlocked by a colleague meanwhile: stays unlocked.
  if (shared === undefined) return null;
  const s = read(shared);
  if (!s) return local;
  const moved = new Map<string, number>();
  l.pages.forEach((a, i) => {
    if (a.o !== b.pages[i].o) moved.set(`${a.b} ${a.p}`, a.o);
  });
  const was = new Map(b.pages.map((a) => [`${a.b} ${a.p}`, a.o]));
  const pages = s.pages.map((a) => {
    const k = `${a.b} ${a.p}`;
    const o = moved.get(k);
    return o !== undefined && was.get(k) === a.o ? { ...a, o } : a;
  });
  return stringify({ ...s, pages });
}

/** A position in the script: element `i`, offset `o` in it. */
interface Pos {
  i: number;
  o: number;
  p: number;
}

/** An offset inside a text with `width` characters on a line, snapped back to the start of a word (0 = the element's start). */
function snap(text: string, o: number, width: number): number {
  if (o <= 0) return 0;
  if (o >= text.length) return -1;
  let k = o;
  while (k > 0 && !/\s/.test(text[k - 1])) k--;
  // (A word longer than a line is cut between lines anyway: a page may start inside it, #745.)
  let end = o;
  while (end < text.length && !/\s/.test(text[end])) end++;
  return textLines(text.slice(k, end), width) > 1 ? o : k;
}

/**
 * The anchors that still fit: the most of them in both the script's order and the pages' order (the longest
 * increasing run – a page moved elsewhere loses only its own anchor, not the pages after it); one whose
 * element is gone, past its end or inside a dual dialogue (the pair is never cut) is skipped.
 */
export function resolveAnchors(blocks: Block[], lock: PageLock, rules: PageRules = STANDARD_RULES): Pos[] {
  const index = new Map(blocks.map((b, i) => [b.id, i]));
  const pairs = dualPairs(blocks);
  const all: Pos[] = [];
  for (const a of lock.pages) {
    const i = index.get(a.b);
    if (i === undefined) continue;
    const o = snap(blocks[i].text, a.o, lineWidth(blocks[i].type, rules));
    if (o >= 0 && !inPair(pairs, i, o)) all.push({ i, o, p: a.p });
  }
  // Longest strictly increasing subsequence by (i, o), O(n log n): tails[k] = the index in `all` of the smallest
  // end of a run of length k + 1; prev = the run's link back.
  const before = (x: Pos, y: Pos) => x.i < y.i || (x.i === y.i && x.o < y.o);
  const tails: number[] = [];
  const prev: number[] = new Array(all.length).fill(-1);
  all.forEach((x, j) => {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (before(all[tails[mid]], x)) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[j] = tails[lo - 1];
    tails[lo] = j;
  });
  const out: Pos[] = [];
  for (let j = tails.length ? tails[tails.length - 1] : -1; j >= 0; j = prev[j]) out.push(all[j]);
  return out.reverse();
}

/**
 * The anchors whose page still has text (#511): a page whose text was deleted – its elements emptied, or only
 * spaces left before the next page – is no page of its own, its number joins the page before („10–11“). The
 * first page always stays.
 */
function withText(blocks: Block[], anchors: Pos[]): Pos[] {
  return anchors.filter((a, k) => {
    if (k === 0) return true;
    const end = anchors[k + 1];
    for (let i = a.i; i < blocks.length && (!end || i <= end.i); i++) {
      const from = i === a.i ? a.o : 0;
      const to = end && i === end.i ? end.o : blocks[i].text.length;
      if (/\S/.test(blocks[i].text.slice(from, to))) return true;
    }
    return false;
  });
}

/** The cue of the speech element `i` belongs to (a parenthetical / dialogue after a character), else null. */
function speechCue(blocks: Block[], i: number): string | null {
  const t = blocks[i]?.type;
  if (t !== 'dialogue' && t !== 'parenthetical') return null;
  for (let k = i - 1; k >= 0; k--) {
    const tk = blocks[k].type;
    if (tk === 'character') return blocks[k].text;
    if (tk !== 'dialogue' && tk !== 'parenthetical') return null;
  }
  return null;
}

/** Whether a page (of `LPP` lines) starting at `pos` continues a speech (its cue repeated with „(CONT'D)“, „(MORE)“ before). */
function continues(blocks: Block[], pos: { i: number; o: number }, LPP: number, rules: PageRules): string | null {
  const cue = speechCue(blocks, pos.i);
  if (cue === null) return null;
  // At the start of the speech's first element after the cue: not a continuation.
  if (pos.o === 0 && blocks[pos.i - 1]?.type === 'character') return null;
  return contdOn(cue, lineWidth('character', rules), LPP);
}

/** The labels of a segment's pages: its own numbers first, the rest A-pages; fewer pages join the numbers. */
function segmentLabels(base: number, own: number, count: number, before: boolean): string[] {
  const out: string[] = [];
  if (before) {
    // New material before the first page: A1, B1 …
    for (let k = 1; k <= count; k++) out.push(`${pageLetters(k)}${base}`);
    return out;
  }
  for (let k = 0; k < count; k++) {
    if (k < own) out.push(String(base + k));
    else out.push(`${base + own - 1}${pageLetters(k - own + 1)}`);
  }
  if (count < own && count > 0) out[count - 1] = `${base + count - 1}–${base + own - 1}`;
  return out;
}

/**
 * Pagination with locked pages: as `paginateLines`, every anchor starting a page, with the pages' labels.
 * No anchor that fits = the plain pagination (numbered as it would be).
 */
export function paginateLocked(blocks: Block[], LPP: number, rules: PageRules, lock: PageLock): Pagination {
  const anchors = withText(blocks, resolveAnchors(blocks, lock, rules));
  if (!anchors.length || !blocks.length) return paginateLines(blocks, LPP, undefined, rules);
  // Segments: [start, end) positions; the first starts at the script's start.
  const starts: (Pos & { before?: boolean })[] = [];
  if (anchors[0].i > 0 || anchors[0].o > 0) starts.push(anchors[0].p > 1 ? { i: 0, o: 0, p: 1 } : { i: 0, o: 0, p: 1, before: true });
  starts.push(...anchors);
  const breaks = new Map<number, PageBreak>();
  const splits = new Map<number, PageSplit[]>();
  const blockPage: number[] = new Array(blocks.length).fill(0);
  const blockLine: number[] = new Array(blocks.length).fill(0);
  const duals: DualPlace[] = [];
  const labels: string[] = [];
  const addSplit = (i: number, s: PageSplit) => {
    const list = splits.get(i);
    if (list) list.push(s);
    else splits.set(i, [s]);
  };
  let pages = 0;
  let lastUsed = 0;
  const lastLocked = Math.max(...anchors.map((a) => a.p), ...lock.pages.map((a) => a.p));
  starts.forEach((s, k) => {
    const end = starts[k + 1];
    const endI = end ? end.i : blocks.length;
    // The segment's elements: [global index, offset of the piece in it, its text]; a cue / „(MORE)“ added.
    const parts: { gi: number; off: number }[] = [];
    const seg: Block[] = [];
    const cont = k > 0 || s.i > 0 || s.o > 0 ? continues(blocks, s, LPP, rules) : null;
    if (cont) seg.push({ id: '~cue', type: 'character', text: cont }), parts.push({ gi: -1, off: 0 });
    for (let i = s.i; i <= endI && i < blocks.length; i++) {
      const from = i === s.i ? s.o : 0;
      const to = end && i === end.i ? end.o : blocks[i].text.length;
      if (end && i === end.i && end.o === 0) break;
      // A piece cut at the next page's anchor: without the spaces before it (they'd wrap to a line of their own).
      const text = blocks[i].text.slice(from, to);
      const b: Block = { ...blocks[i], text: to < blocks[i].text.length ? text.replace(/\s+$/, '') : text };
      // An element broken over pages keeps no room for its footnotes, as when it is not locked (paginate.ts `flow`).
      if (from > 0 || to < blocks[i].text.length) b.id = `${b.id}~`;
      // A caption going on on the next page: the picture is on the page before (#745).
      if (from > 0 && b.type === 'image') {
        b.type = 'shot';
        delete b.img;
      }
      seg.push(b);
      parts.push({ gi: i, off: from });
    }
    if (end && continues(blocks, end, LPP, rules)) seg.push({ id: '~more', type: 'parenthetical', text: MORE_TEXT }), parts.push({ gi: -1, off: 0 });
    const pag = seg.length ? paginateLines(seg, LPP, undefined, rules) : null;
    const count = pag ? pag.pageCount : 1;
    const first = pages + 1;
    // Where this segment starts: a page break (or a split inside an element) on the previous page.
    if (k > 0) {
      const pad = Math.max(0, LPP - lastUsed);
      if (s.o > 0 || cont) addSplit(s.i, { offset: s.o, page: first, pad, ...(cont ? { more: true as const, contd: cont } : {}) });
      else breaks.set(s.i, { page: first, pad });
    }
    if (pag) {
      parts.forEach((x, j) => {
        if (x.gi < 0) return;
        // The page an element starts on: where its first piece is (a piece after an anchor inside it isn't).
        if (x.off === 0) {
          blockPage[x.gi] = pages + (pag.blockPage[j] ?? 1);
          blockLine[x.gi] = pag.blockLine?.[j] ?? 0;
        }
        const br = pag.breaks.get(j);
        if (br) breaks.set(x.gi, { page: pages + br.page, pad: br.pad });
        for (const sp of pag.splits.get(j) ?? []) addSplit(x.gi, { ...sp, offset: sp.offset + x.off, page: pages + sp.page });
      });
      // Dual dialogues (#350): a pair is always whole inside one segment; its end may be past the segment.
      const real = (j: number) => {
        for (let k = j; k < parts.length; k++) if (parts[k].gi >= 0) return parts[k].gi;
        return endI;
      };
      for (const d of pag.duals ?? []) duals.push({ ...d, start: real(d.start), mid: real(d.mid), end: real(d.end) });
      lastUsed = pag.lastUsed;
    } else lastUsed = 0;
    // The last page's numbers go to the last locked one: a last page whose text is gone joins it (#511).
    const own = Math.max(1, (end ? end.p : lastLocked + 1) - s.p);
    labels.push(...segmentLabels(s.p, own, count, !!s.before));
    pages += count;
  });
  // Labels on the breaks (the editor draws them): a break's page → its label.
  for (const br of breaks.values()) br.label = labels[br.page - 1];
  for (const list of splits.values()) {
    list.sort((a, b) => a.offset - b.offset);
    for (const sp of list) sp.label = labels[sp.page - 1];
  }
  for (let i = 0; i < blockPage.length; i++) if (!blockPage[i]) blockPage[i] = i ? blockPage[i - 1] : 1;
  const pageCount = Math.max(1, pages);
  return { pageCount, linesPerPage: LPP, breaks, splits, blockPage, blockLine, lastUsed, minutes: pageCount - 1 + lastUsed / LPP, labels, ...(duals.length ? { duals } : {}) };
}

/** A project's pages: locked ones when its pages are locked (#345), else the plain pagination. `size`: an export's paper. */
export function pagesOf(
  p: Pick<Project, 'pageSize' | 'pageLayout' | 'pageLock'>,
  blocks: Block[],
  g: PageGeometry | undefined = pageGeometry(p as Project),
  rules: PageRules = pageRules(p),
  size: PageSize = p.pageSize as PageSize,
): Pagination {
  if (!p.pageLock) return paginate(blocks, size, g, rules);
  return paginateLocked(blocks, linesPerPage(size, g), rules, p.pageLock);
}

/** The label of a page (1-based) of a pagination: „12A“ with locked pages, else its number. */
export const pageLabel = (pag: Pick<Pagination, 'labels'>, page: number): string => pag.labels?.[page - 1] ?? String(page);

/**
 * A change of the paper or the layout with locked pages (#345, D-169): the question asked before it when it adds
 * A-pages or joined numbers („12A“, „11–12“), the first one as the example; null = it adds none (or not locked).
 */
export function lockedPagesQuestion(before: readonly string[] | undefined, after: readonly string[] | undefined): string | null {
  if (!after) return null;
  const had = new Set(before ?? []);
  const added = after.find((l) => !/^\d+$/.test(l) && !had.has(l));
  return added ? `Strany jsou zamčené – po změně vzniknou A-strany (například ${added}). Změnit?` : null;
}

/** The page numbers a label stands for: „12“ → 12, „12A“ → 12, „11–12“ → 11…12, „A1“ → 1. */
export function labelNumbers(label: string): [number, number] {
  const m = /(\d+)(?:\D+(\d+))?/.exec(label);
  const a = m ? Number(m[1]) : 0;
  return [a, m?.[2] ? Number(m[2]) : a];
}

/**
 * Is page `n` (1-based) in an export's page range (#335)? With locked pages by its label: „12“ takes 12 and its
 * A-pages (12A, 12B …), a joined „11–12“ is in a range with 11 or 12.
 */
export function inLabelRange(range: PageRange | null, pag: Pick<Pagination, 'labels'>, n: number): boolean {
  if (!range || !pag.labels) return inPageRange(range, n);
  const [a, b] = labelNumbers(pageLabel(pag, n));
  return range.some((r) => b >= r.from && a <= r.to);
}

/** The last page number of a pagination (its count; with locked pages the last label's number). */
export const lastPageNumber = (pag: Pick<Pagination, 'labels' | 'pageCount'>): number => (pag.labels ? labelNumbers(pageLabel(pag, pag.pageCount))[1] : pag.pageCount);

