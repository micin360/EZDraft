/**
 * Text lines of a PDF screenplay (#301): positioned text pieces (from pdf.js, `pdfload.ts`) → lines with
 * their indentation in characters for `layoutimport.ts`. Pure – no pdf.js here, so it is tested in Node.
 *
 * Pieces at one height make a line; a gap wider than 2.5 characters splits it into columns (dual dialogue,
 * scene numbers in the margins). A larger vertical gap than a line is an empty line. Revision asterisks are
 * left out; page headers and numbers are marked (`drop`) before the columns are read.
 */
import { SCENE_RE } from './scenes';
import { numberPair, pageFurniture, sceneNumber, splitSceneNumber, withoutMarks, type LayoutLine } from './layoutimport';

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
  segs: Seg[];
  width: number;
  gap: boolean;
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

/** PDF pages → laid-out lines (indentation in characters from the page's left edge). */
export function pdfLines(pages: PdfPage[]): LayoutLine[] {
  // Character width: Courier 12 pt is 7.2 pt; measured from the pieces (other fonts, scaled pages).
  const widths: number[] = [];
  for (const p of pages) for (const it of p.items) if (it.str.trim().length >= 3 && it.w > 0) widths.push(it.w / it.str.length);
  const cw = Math.min(15, Math.max(3, median(widths, 7.2)));

  const raw: RawLine[] = [];
  const spacing: number[] = [];
  pages.forEach((p, pi) => {
    const items = p.items.filter((it) => it.str.trim() && Number.isFinite(it.x) && Number.isFinite(it.y)).sort((a, b) => b.y - a.y || a.x - b.x);
    const lines: { y: number; h: number; items: PdfItem[] }[] = [];
    for (const it of items) {
      const l = lines[lines.length - 1];
      if (l && Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.h, it.h || l.h) * 0.4)) l.items.push(it);
      else lines.push({ y: it.y, h: it.h || 12, items: [it] });
    }
    const deltas = lines.slice(1).map((l, i) => lines[i].y - l.y).filter((d) => d > 0);
    const lh = median(deltas, 12);
    spacing.push(lh);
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
      raw.push({ page: pi + 1, y: l.y, segs: kept, width: p.width, gap: li > 0 && lines[li - 1].y - l.y > lh * 1.5, text: kept.map((s) => s.text).join(' '), drop: false });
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
  const lineHeight = median(spacing, 12) || 12;
  pageFurniture(paged.map((ls) => ls.map((l) => ({ text: l.text, gap: l.gap, y: l.y / lineHeight })))).forEach((out, i) => out.forEach((k) => (paged[i][k].drop = true)));
  for (const l of raw) if (!l.drop) takeNumber(l, cw);

  // The action margin (in points) – the smallest left edge used by several lines.
  const lefts = new Map<number, number>();
  for (const l of raw) {
    if (l.drop) continue;
    const x = Math.round(l.segs[0].x0 / cw);
    lefts.set(x, (lefts.get(x) ?? 0) + 1);
  }
  let many = Infinity;
  let least = Infinity;
  for (const [x, n] of lefts) {
    least = Math.min(least, x);
    if (n > 2) many = Math.min(many, x);
  }
  const margin = (Number.isFinite(many) ? many : Number.isFinite(least) ? least : 0) * cw;

  const out: LayoutLine[] = [];
  let dual: { left: number; right: number } | null = null;
  for (const l of raw) {
    const segs = l.segs;
    const x0 = segs[0].x0;
    const x1 = segs[segs.length - 1].x1;
    const base = { page: l.page, blank: l.gap, indent: x0 / cw, drop: l.drop, sceneNo: l.sceneNo, ...(l.pair ? { pair: true } : {}) };
    if (l.drop) {
      out.push({ ...base, text: l.text });
      continue;
    }
    // Dual dialogue: two columns, both indented, the second one starting in the right half.
    if (segs.length === 2 && (x0 - margin) / cw >= 2.5 && segs[1].x0 > l.width * 0.45 && !SCENE_RE.test(segs[0].text)) {
      dual = { left: x0, right: segs[1].x0 };
      out.push({ ...base, text: segs[0].text, dual: 'left' });
      out.push({ ...base, text: segs[1].text, indent: segs[1].x0 / cw, dual: 'right' });
      continue;
    }
    if (dual && segs.length === 1 && !l.gap) {
      // One column of a dual dialogue goes on longer than the other.
      // Only a line starting where a column's text starts (never at the action margin).
      const inside = (x0 - margin) / cw >= 2.5;
      const side = inside && Math.abs(x0 - dual.right) < 1.5 * cw ? 'right' : inside && Math.abs(x0 - dual.left) < 1.5 * cw ? 'left' : null;
      if (side) {
        out.push({ ...base, text: segs[0].text, dual: side });
        continue;
      }
    }
    dual = null;
    const center = (x0 + x1) / 2;
    const align = (x0 - margin) / cw > 5 && Math.abs(center - l.width / 2) < 2 * cw ? 'center' : x0 > l.width / 2 && x1 > l.width * 0.75 && segs.length === 1 && !/^\(/.test(segs[0].text) ? 'right' : undefined;
    out.push({ ...base, text: segs.map((s) => s.text).join(' '), align });
  }
  return out;
}
