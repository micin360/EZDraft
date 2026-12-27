/**
 * Text lines of a PDF screenplay (#301): positioned text pieces (from pdf.js, `pdfload.ts`) → lines with
 * their indentation in characters for `layoutimport.ts`. Pure – no pdf.js here, so it is tested in Node.
 *
 * Pieces at one height make a line; a gap wider than 2.5 characters splits it (scene numbers in the margins, dual
 * dialogue – only two names with lines under both, `dualRows`; else it stays one line in its order, #617). A larger vertical gap than a line is an empty line. Revision asterisks are
 * left out; page headers and numbers are marked (`drop`) before the columns are read.
 */
import { CONTD_RE } from './paginate';
import { SCENE_RE } from './scenes';
import { cueName, isContd, isPageNoise, leftOut, marginOf, mostlyCaps, numberPair, pageFurniture, sceneNumber, splitSceneNumber, TITLE_PAGE_LINES, withoutMarks, type LayoutLine } from './layoutimport';

/** A piece of text on a page: PDF user space (points, y up), `x`/`y` its baseline start. */
export interface PdfItem {
  str: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfPage {
  width: number;
  height: number;
  items: PdfItem[];
}

/** Limits of an imported PDF. */
export const PDF_LIMITS = { bytes: 50 * 1024 * 1024, pages: 1000, items: 2_000_000, chars: 20 * 1024 * 1024 };

const median = (xs: number[], dflt: number) => {
  if (!xs.length) return dflt;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

interface Seg {
  x0: number;
  x1: number;
  text: string;
}
interface RawLine {
  page: number;
  y: number;
  /** The height of its letters, and how many times higher the way from the line above is. */
  size: number;
  space: number;
  segs: Seg[];
  width: number;
  gap: boolean;
  /** The distance of two lines of one paragraph on its page. */
  lh: number;
  /** The line's whole text. */
  text: string;
  /** A page header, footer or number (pageFurniture). */
  drop: boolean;
  /** Scene number at the heading's edges; `pair` = at both edges of a line that is no INT. / EXT. */
  sceneNo?: string;
  pair?: boolean;
}

/** Revision marks: a piece of asterisks alone at the right edge. */
const MARKS = /^\*{1,4}$/;

/**
 * Scene numbers around a line ("12   INT. KAVÁRNA - DEN   12", also printed close to it) taken off: one piece of
 * text starting where the heading does.
 */
function takeNumber(l: RawLine, cw: number): void {
  const [a, z] = [l.segs[0], l.segs[l.segs.length - 1]];
  const start = l.segs.length > 1 && sceneNumber(a.text) !== undefined;
  const heading = SCENE_RE.test(l.text);
  // Only after the heading: its own column (a number close to the text is decided by the whole script).
  if (heading) {
    const no = l.segs.length > 1 ? sceneNumber(z.text) : undefined;
    if (no === undefined) return;
    l.sceneNo = no;
    l.segs = l.segs.slice(0, -1);
    return;
  }
  const s = splitSceneNumber(l.text);
  const pair = s.no === undefined ? numberPair(l.text) : null;
  // Without INT. / EXT. the number at the left has a column of its own.
  if (s.no === undefined && !(pair && start)) return;
  const text = pair ? pair.text : s.text;
  l.sceneNo = pair ? pair.no : s.no;
  if (pair) l.pair = true;
  l.segs = [{ x0: start ? l.segs[1].x0 : a.x0 + l.text.indexOf(text) * cw, x1: z.x1, text }];
}

interface TextLine {
  /** Raised pieces joined to it (a hostile page has no end of them). */
  raised?: number;
  y: number;
  h: number;
  items: PdfItem[];
}

/** Superscripts and subscripts („Spielberg™“ as a small „TM“ a little higher) go to the line whose piece they touch. */
function joinRaised(lines: TextLine[], cw: number): TextLine[] {
  const touches = (a: PdfItem, l: TextLine) => l.items.some((b) => a.x - (b.x + Math.max(b.w, 0)) > -cw && a.x - (b.x + Math.max(b.w, 0)) < cw);
  const out: TextLine[] = [];
  for (let l of lines) {
    const prev = out[out.length - 1];
    if (prev && prev.y - l.y <= Math.max(prev.h, l.h) * 0.6) {
      const small = prev.h < l.h ? prev : l;
      const main = small === prev ? l : prev;
      if ((main.raised ?? 0) < 20 && small.h <= main.h * 0.8 && small.items.length <= 3 && small.items.every((it) => touches(it, main))) {
        out.pop();
        l = { y: main.y, h: main.h, raised: (main.raised ?? 0) + 1, items: [...main.items, ...small.items] };
      }
    }
    out.push(l);
  }
  return out;
}

/** The pieces of a line with „(CONT'D)“, „(V.O.)“ joined to the name before them. */
function withExtensions(segs: Seg[]): Seg[] {
  const out: Seg[] = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && /^\([^)]*\)$/.test(s.text)) out[out.length - 1] = { x0: prev.x0, x1: s.x1, text: `${prev.text} ${s.text}` };
    else out.push(s);
  }
  return out;
}

/** A name of a character: capitals („MacDONALD“, „OLGA a PETR“ too), no sentence and no heading. */
const isName = (t: string) => {
  if (t.length > 60) return false;
  const name = t.replace(/\([^()]*\)/g, '').trim();
  return /^[\p{L}\d"“„#]/u.test(name) && mostlyCaps(name) && !/[.!?:;,…]$/.test(name.replace(/\b(?:JR|SR|DR|ST)\.$/, '')) && !SCENE_RE.test(t);
};

/**
 * Where the right column of a dual dialogue starts: between the two names, behind the widest space no piece of the
 * lines goes across – first of all where both have something under them („Ne.“ alone is narrower than the name over it;
 * a long left name may reach over the start of the right column).
 */
function columnStart(cues: Seg[], under: Seg[][], cw: number): number | null {
  const segs = [...cues, ...under.flat()];
  const right = (s: Seg, x: number) => s.x0 >= x - cw * 1.5;
  let at: number | null = null;
  let best = 0;
  for (const { x0 } of segs) {
    const across = (s: Seg) => s.x0 < x0 - cw * 0.5 && s.x1 > x0 - cw * 0.5;
    if (right(cues[0], x0) || !right(cues[1], x0) || segs.some((s) => s !== cues[0] && across(s))) continue;
    let left = -Infinity;
    for (const s of segs) if (s.x0 < x0 - cw * 0.5) left = Math.max(left, s.x1);
    const both = under.some((l) => l.some((s) => right(s, x0))) && under.some((l) => l.some((s) => !right(s, x0)));
    if (across(cues[0]) && !(both && x0 > cues[1].x0 - cw * 12)) continue;
    const width = x0 - left + (both ? 10_000 : 0);
    if (width > best) {
      at = x0;
      best = width;
    }
  }
  return at;
}

/** „(CONT'D)“ in line `i`, or alone under it (a long name in a narrow column). */
const saysContd = (raw: readonly RawLine[], i: number) => CONTD_RE.test(raw[i].text) || (raw[i + 1]?.page === raw[i].page && raw[i + 1].segs.some((s) => isContd(s.text)));

interface Dual {
  /** The lines of the dual dialogue (indexes), each with its left and right text. */
  rows: Map<number, { left: Seg[]; right: Seg[] }>;
  start: number;
  end: number;
  split: number;
  names: string[];
  /** Starts with two names (else the rest of one from the page before). */
  started: boolean;
  /** Where its names stand. */
  cueAt: number[];
  /** Where its lines start and how far one is from the next. */
  starts: number[];
  spacing: number;
}

/** Lines and pieces of one dual dialogue, and tries of a file that came to nothing: a hostile file must not make it slow. */
const DUAL_MAX = { lines: 60, pieces: 120, tries: 200 };

/**
 * A dual dialogue starting at line `i` (#617): two names side by side with lines under both and a free column between
 * them; or its rest on the next page (`before` = the one that ended the page). Else null – a wide space within a line.
 */
function dualRows(raw: readonly RawLine[], i: number, margin: number, cw: number, before: Dual | null): Dual | null {
  const inside = (l: RawLine) => (l.segs[0].x0 - margin) / cw >= 2.5;
  const near = (a: number, b: number) => Math.abs(a - b) < cw * 1.5;
  const first = raw[i];
  if (first.segs.length > 20) return null;
  const cues = withExtensions(first.segs);
  const started = cues.length === 2 && inside(first) && cues.every((s) => isName(s.text)) && cues[1].x0 > first.width * 0.45;
  if (!started && !before) return null;
  let split = before?.split ?? 0;
  const names = started ? cues.map((s) => cueName(s.text).toUpperCase()) : before!.names;
  const cueAt = started ? cues.map((s) => s.x0) : before!.cueAt;
  const isRight = (s: { x0: number }) => s.x0 >= split - cw * 1.5;
  const starts: number[] = started ? [] : [...before!.starts];
  if (!started && !inside(first) && !starts.some((x) => near(x, first.segs[0].x0))) return null;
  const contd = (s: Seg) => CONTD_RE.test(s.text) && names.includes(cueName(s.text).toUpperCase());
  // Without names each column goes on where it stood: a wide space of an action or a header does not.
  const tops = [first.segs.find((s) => !isRight(s)), first.segs.find(isRight)].filter((s) => s !== undefined);
  if (!started && tops.length === 2 && (tops.every((s) => s.text.startsWith('(')) || !tops.every((s) => s.text.startsWith('(') || contd(s) || starts.some((x) => near(x, s.x0))))) return null;
  // The lines under the names as long as they keep to the two columns: a larger space than under the names, or a line
  // across both columns ends them; a line of one column starts where its others do (or goes on with „(…“).
  const at: { k: number; segs: Seg[] }[] = started ? [{ k: i, segs: cues }] : [];
  const open = { left: false, right: false };
  let spacing = started ? 0 : before!.spacing;
  let pieces = 0;
  let last = first;
  let end = started ? i + 1 : i;
  for (; end < raw.length && raw[end].page === first.page && at.length < DUAL_MAX.lines; end++) {
    const l = raw[end];
    if (l.drop || isPageNoise(l.text)) continue;
    const segs = l.segs;
    pieces += segs.length;
    if (end > i) {
      const d = last.y - l.y;
      if (l.gap || (spacing > 0 && d > spacing * 1.4)) break;
      if (!spacing) spacing = d;
    }
    if (l.sceneNo !== undefined || segs.length > 20 || pieces > DUAL_MAX.pieces) break;
    if (started) {
      const next = columnStart(cues, [...at.slice(1).map((x) => x.segs), segs], cw);
      if (next === null) break;
      split = next;
    } else if (segs.some((s) => s.x0 < split - cw * 1.5 && s.x1 > split - cw * 0.5)) break;
    const cue = end === i && !started && segs.length === 1; // „PETR (CONT'D)“ in the middle of his column
    const sides = { left: segs.filter((s) => !isRight(s)), right: segs.filter(isRight) };
    if (segs.length === 1 && !cue) {
      const side = isRight(segs[0]) ? 'right' : 'left';
      const mine = starts.filter((x) => isRight({ x0: x }) === (side === 'right'));
      const goesOn = open[side] || segs[0].text.startsWith('(');
      if (!goesOn && (mine.length ? !mine.some((x) => near(x, segs[0].x0)) : (!started && !inside(l)) || isName(segs[0].text))) break;
    }
    for (const side of ['left', 'right'] as const) {
      const list = sides[side];
      if (!list.length) continue;
      const aside = open[side] || list[0].text.startsWith('(');
      if (!aside && !cue) starts.push(list[0].x0);
      open[side] = aside && !/\)\s*$/.test(list[list.length - 1].text);
    }
    at.push({ k: end, segs });
    last = l;
  }
  const said = started ? at.slice(1) : at;
  // Two columns of capitals are a table, not two speeches.
  if (!said.length || (started && said.every((x) => x.segs.every((s) => s.text === s.text.toUpperCase())))) return null;
  const rows: Dual['rows'] = new Map(at.map((x) => [x.k, { left: x.segs.filter((s) => !isRight(s)), right: x.segs.filter(isRight) }]));
  const under = said.map((x) => rows.get(x.k)!);
  const both = under.some((x) => x.left.length) && under.some((x) => x.right.length);
  // Only one of the two goes on over the page: „PETR (CONT'D)“ in his column.
  const goesOn = !started && first.segs.length <= 2 && (CONTD_RE.test(first.text) || (saysContd(raw, i) && cueAt.some((x) => near(x, first.segs[0].x0)))) && names.includes(cueName(first.text).toUpperCase());
  return both || goesOn ? { rows, start: i, end, split, names, started, cueAt, starts, spacing } : null;
}

/**
 * The distance of two lines of one paragraph in the whole document (#635) – a page of short elements has more empty
 * lines than others. The distance under names (what they say follows right away), else the smallest usual one.
 */
function lineHeightOf(pages: readonly TextLine[][], cw: number, type: number): number {
  const all: number[] = [];
  const under: number[] = [];
  const start = (l: TextLine) => l.items.reduce((x, it) => Math.min(x, it.x), Infinity);
  const textOf = (l: TextLine) => (l.items.length > 20 ? '' : [...l.items].sort((a, b) => a.x - b.x).map((it) => it.str.trim()).join(' '));
  for (const ls of pages) {
    ls.forEach((l, i) => {
      const next = ls[i + 1];
      if (!next || next.y >= l.y) return;
      all.push(l.y - next.y);
      if (isName(textOf(l)) && start(l) > start(next) + cw * 4 && !isName(textOf(next))) under.push(l.y - next.y);
    });
  }
  if (under.length >= 5) return median(under, 12);
  const usual = all.filter((d) => d >= type * 0.7).sort((a, b) => a - b);
  for (let i = 0, k = 0; i < usual.length; i++) {
    while (k < usual.length && usual[k] <= usual[i] * 1.1) k++;
    if (k - i >= all.length * 0.15) return usual[(i + k - 1) >> 1];
  }
  return median(all, 12);
}

/** First pages of up to this many lines (all of them counted) have no dual dialogue, whatever is on them. */
const SHORT_PAGE = 20;
/** A piece that is nothing but an e-mail, a „www.“ address or a phone number (nine digits or more: „1939-1945“ is none). */
const CONTACT_PIECE = /^(?:\p{L}[\p{L}-]{0,9}\.?\s?:?\s?)?(?:[^\s@]{1,64}@[^\s@]{1,190}|www\.\S{1,190}|(?=(?:\D*\d){9})\+?[\d(][\d ()/-]{8,20})$/u;
const CONTACT_LABEL = /^(?:kontakty?|contacts?)\s?:?$/iu;
/**
 * Whether the first page (without a heading) is a title page, so two columns of it („SCÉNÁŘ“, „REŽIE“) are no names: a
 * short one. A longer one (#734) only when it surely is – all above its columns stands in the middle, the columns go
 * on to its end (none of it at the margin of the action, a watermark in the middle aside) and an e-mail or a phone is
 * in them: a script starting without a heading has its dual dialogue on a page as long, and its text must not end in
 * the fields of the title page.
 */
function isFront(ls: readonly RawLine[], margin: number, cw: number): boolean {
  if (ls.some((l) => l.sceneNo !== undefined || SCENE_RE.test(l.text))) return false;
  if (ls.length <= SHORT_PAGE) return true;
  const kept = ls.filter((l) => !leftOut(l));
  if (kept.length > TITLE_PAGE_LINES) return false;
  const middle = (l: RawLine) => l.segs.length === 1 && Math.abs((l.segs[0].x0 + l.segs[0].x1 - l.width) / 2) < 2 * cw;
  const at = kept.findIndex((l) => l.segs.length > 1);
  if (at < 1 || kept[at].segs.length !== 2 || !kept[at].segs.every((s) => isName(s.text))) return false;
  if (!kept.slice(0, at).every((l) => middle(l) || CONTACT_LABEL.test(l.text))) return false;
  const columns = kept.slice(at);
  if (middle(columns[columns.length - 1])) columns.pop();
  const starts = columns.filter((l) => l.segs.length > 1).flatMap((l) => l.segs.map((s) => s.x0));
  return columns.every((l) => l.segs.length > 1 || (l.segs[0].x0 - margin >= cw * 2.5 && starts.some((x) => Math.abs(x - l.segs[0].x0) < cw * 1.5))) && columns.some((l) => l.segs.some((s) => CONTACT_PIECE.test(s.text)));
}

/** PDF pages → laid-out lines (indentation in characters from the page's left edge). */
export function pdfLines(pages: PdfPage[]): LayoutLine[] {
  // Character width: Courier 12 pt is 7.2 pt; measured from the pieces (other fonts, scaled pages).
  const widths: number[] = [];
  for (const p of pages) for (const it of p.items) if (it.str.trim().length >= 3 && it.w > 0) widths.push(it.w / it.str.length);
  const cw = Math.min(15, Math.max(3, median(widths, 7.2)));

  const raw: RawLine[] = [];
  const read = pages.map((p) => {
    const items = p.items.filter((it) => it.str.trim() && Number.isFinite(it.x) && Number.isFinite(it.y)).sort((a, b) => b.y - a.y || a.x - b.x);
    const found: TextLine[] = [];
    for (const it of items) {
      const l = found[found.length - 1];
      if (l && Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.h, it.h || l.h) * 0.4)) l.items.push(it);
      else found.push({ y: it.y, h: it.h || 12, items: [it] });
    }
    return joinRaised(found, cw);
  });
  const typeOf = (ls: readonly TextLine[], dflt: number) => median(ls.map((l) => l.h), dflt);
  const type = typeOf(read.flat(), 12);
  const lineHeight = lineHeightOf(read, cw, type) || 12;
  pages.forEach((p, pi) => {
    const lines = read[pi];
    // A page in a smaller or larger type has its own.
    const scale = typeOf(lines, type) / type;
    const lh = Math.abs(scale - 1) > 0.15 ? lineHeight * scale : lineHeight;
    lines.forEach((l, li) => {
      const its = l.items.sort((a, b) => a.x - b.x);
      // Pieces collected in arrays (never a growing string tested again and again – a hostile page has many, G4).
      const segs: (Seg & { parts: string[]; endsSpace: boolean })[] = [];
      for (const it of its) {
        const s = segs[segs.length - 1];
        if (s && MARKS.test(it.str.trim()) && it.x > p.width * 0.75) continue;
        const gap = s ? it.x - s.x1 : 0;
        const startsSpace = it.str.length > 0 && it.str[0].trim() === '';
        const endsSpace = it.str.length > 0 && it.str[it.str.length - 1].trim() === '';
        if (!s || gap > 2.5 * cw) segs.push({ x0: it.x, x1: it.x + Math.max(it.w, 0), text: '', parts: [it.str], endsSpace });
        else {
          if (gap > 0.3 * cw && !s.endsSpace && !startsSpace) s.parts.push(' ');
          s.parts.push(it.str);
          s.endsSpace = endsSpace;
          s.x1 = Math.max(s.x1, it.x + Math.max(it.w, 0));
        }
      }
      for (const s of segs) s.text = s.parts.join('');
      const kept = segs.filter((s) => !(MARKS.test(s.text.trim()) && s.x0 > p.width * 0.75)).map((s) => ({ ...s, text: withoutMarks(s.text.replace(/\s+/g, ' ').trim()) }));
      if (!kept.length) return;
      raw.push({ page: pi + 1, y: l.y, size: l.h, space: li > 0 ? (lines[li - 1].y - l.y) / Math.max(l.h, lines[li - 1].h, 1) : 0, segs: kept, width: p.width, gap: li > 0 && lines[li - 1].y - l.y > lh * 1.5, lh, text: kept.map((s) => s.text).join(' '), drop: false });
    });
  });

  // Headers and page numbers first: their columns are neither dual dialogue nor a margin (#604).
  const byPage = new Map<number, RawLine[]>();
  for (const l of raw) {
    const ls = byPage.get(l.page);
    if (ls) ls.push(l);
    else byPage.set(l.page, [l]);
  }
  const paged = [...byPage.values()];
  // Heights in lines: headers stand outside of the area where the pages have their text.
  pageFurniture(paged.map((ls) => ls.map((l) => ({ text: l.text, gap: l.gap, y: l.y / lineHeight })))).forEach((out, i) => out.forEach((k) => (paged[i][k].drop = true)));
  for (const l of raw) if (!l.drop) takeNumber(l, cw);

  // The action margin (in points).
  const left = marginOf(raw.filter((l) => !l.drop).map((l) => ({ indent: l.segs[0].x0 / cw, text: l.segs[0].text })));
  const margin = (Number.isFinite(left) ? left : 0) * cw;

  // Speeches printed on every other line (a sitcom), their names right over them: that space is no empty line.
  const said = (l: RawLine) => !l.drop && (l.segs[0].x0 - margin) / cw >= 5 && (l.segs[0].x0 - margin) / cw < 20 && !isName(l.text);
  const spaced = (i: number) => i > 0 && raw[i].page === raw[i - 1].page && said(raw[i]) && said(raw[i - 1]) && raw[i - 1].y - raw[i].y <= raw[i].lh * 2.2;
  let [close, wide] = [0, 0];
  raw.forEach((l, i) => spaced(i) && (l.gap ? wide++ : close++));
  const everyOther = wide >= 3 && wide > close * 2;

  const out: LayoutLine[] = [];
  let dual: Dual | null = null;
  let tries = 0;
  const first = paged[0]?.[0].page;
  const front = paged.length > 1 && isFront(paged[0], margin, cw) ? first : 0;
  let newPair = false;
  raw.forEach((l, i) => {
    const segs = l.segs;
    const x0 = segs[0].x0;
    const x1 = segs[segs.length - 1].x1;
    // How long a title page may be is decided in one place (`layoutToScript`): the whole first page has them (#734).
    const base = { page: l.page, blank: l.gap && !(everyOther && spaced(i)), indent: x0 / cw, drop: l.drop, sceneNo: l.sceneNo, ...(l.pair ? { pair: true } : {}), ...(l.page === first ? { size: l.size, space: l.space } : {}) };
    if (l.drop || isPageNoise(l.text)) {
      out.push({ ...base, text: l.text });
      return;
    }
    if (!dual || i >= dual.end) {
      const top = !raw.slice(Math.max(0, i - 8), i).some((b) => b.page === l.page && !b.drop && !isPageNoise(b.text));
      const before: Dual | null = top ? dual : null;
      const next: Dual | null = tries < DUAL_MAX.tries && l.page !== front ? dualRows(raw, i, margin, cw, before) : null;
      if (!next && segs.length > 1) tries += withExtensions(segs.slice(0, 20)).filter((s) => isName(s.text)).length === 2 ? 1 : 0;
      // The same two over the page: their speeches go on (#350), else a new pair.
      newPair = !!next?.started && !(before && saysContd(raw, i) && next.names.join() === before.names.join());
      dual = next;
    }
    const row = dual?.rows.get(i);
    if (row) {
      // On top of the next page the speeches go on: the space under its header is none of theirs.
      const goesOn = dual?.start === i && !newPair;
      const side = (list: Seg[], name: 'left' | 'right') => {
        if (list.length) out.push({ ...base, text: list.map((s) => s.text).join(' '), indent: list[0].x0 / cw, dual: name, ...(goesOn ? { blank: false } : {}), ...(newPair && dual?.start === i ? { pairStart: true } : {}) });
      };
      side(row.left, 'left');
      side(row.right, 'right');
      return;
    }
    const center = (x0 + x1) / 2;
    const align = (x0 - margin) / cw > 5 && Math.abs(center - l.width / 2) < 2 * cw ? 'center' : x0 > l.width / 2 && x1 > l.width * 0.75 && segs.length === 1 && !/^\(/.test(segs[0].text) ? 'right' : undefined;
    out.push({ ...base, text: segs.map((s) => s.text).join(' '), align });
  });
  return out;
}
