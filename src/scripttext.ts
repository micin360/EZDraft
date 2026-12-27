/**
 * The screenplay as plain text (#335, D-162): Courier layout in characters – the same indents, line
 * widths and page breaks as the editor and the PDF (paginate.ts, #298), „(MORE)“ / „JMÉNO (CONT'D)“ on a
 * speech broken across pages, the page number at the top right of every page but the first. Or, without
 * pagination, one continuous text with the same indents. A dual dialogue (#350, D-170) is two columns side by
 * side, broken across pages per column as the pages say.
 *
 * 10 characters per inch: an indent of 2.2" = 22 spaces. Lines end with CRLF (Windows Notepad, printers).
 */
import type { Block, ElementType, PageGeometry, PageLock, PageSize, TitleMeta } from './types';
import { inLabelRange, pageLabel, pagesOf } from './pagelock';
import { fitFootnotes, FOOTNOTE_INDENT, geometryOf, lineStarts, lineWidth, MORE_TEXT, spaceBefore, type PageRules, STANDARD_RULES } from './paginate';
import { elementStyle } from './scriptformats';
import type { Span } from './textmarks';
import { FOUNTAIN_IMAGE, hasTitlePage } from './fountain';
import { imageBox } from './scriptimages';
import { type PageRange } from './exportopts';
import { DUAL_GEOMETRY, DUAL_RIGHT, dualPairs, dualWidth } from './dual';
import { isOmittedHeading } from './scenes';

export interface ScriptTextOptions {
  titlePage: boolean;
  /** Scene numbers in a left gutter and after the heading, as in the PDF's margins. */
  sceneNumbers: boolean;
  /** Pages with numbers like the PDF; false = continuous text. */
  paginated: boolean;
  /** Only these pages (paginated only; null = all). The title page follows `titlePage` alone (D-162 Q2). */
  range: PageRange | null;
}

export interface ScriptTextInput {
  meta: TitleMeta;
  blocks: Block[];
  size: PageSize;
  geometry?: PageGeometry;
  rules?: PageRules;
  /** Scene id -> its number (scenes.ts labels). */
  labels: ReadonlyMap<string, string>;
  /** Locked pages (#345, D-169): their breaks and labels („12A“). */
  lock?: PageLock;
  /** The formatting by element (#353): only its footnotes (#359, D-177) are written – at the bottom of their page. */
  marks?: ReadonlyMap<string, readonly Span[]>;
}

const EOL = '\r\n';
/** The left gutter for scene numbers (0.75" in the PDF margin, here 6 characters). */
const GUTTER = 6;
const cols = (inches: number) => Math.round(inches * 10);

/**
 * Lines of one piece of a block, laid out in the column (indent, width, alignment, capitals) of the project's
 * format template (#356, D-178; a film without one) – as the editor shows it.
 */
function blockText(type: ElementType, text: string, rules: PageRules): string[] {
  const st = elementStyle(type, rules.format);
  const t = st.caps ? text.toUpperCase() : text;
  const width = lineWidth(type, rules);
  const indent = ' '.repeat(cols(geometryOf(type, rules).indent));
  const starts = lineStarts(t, width);
  return starts.map((s, k) => {
    let line = t.slice(s, k + 1 < starts.length ? starts[k + 1] : t.length).replace(/\s+$/, '');
    if (line.length > width) line = line.slice(0, width);
    if (st.align === 'right') return indent + line.padStart(width);
    if (st.align === 'center') return indent + ' '.repeat(Math.max(0, Math.floor((width - line.length) / 2))) + line;
    return indent + line;
  });
}

/**
 * An image paragraph (#359, D-177): „[Obrázek]“ centred where the picture is, as many lines as it is tall
 * (the pages stay as in the PDF), then its caption centred.
 */
function imageText(b: Block, caption: string, rules: PageRules): string[] {
  const mark = `[${FOUNTAIN_IMAGE}]`;
  const full = rules.width;
  const lines = [' '.repeat(Math.max(0, Math.floor((full - mark.length) / 2))) + mark];
  for (let k = 1; k < imageBox(b.img).lines; k++) lines.push('');
  return [...lines, ...blockText('image', caption, rules)];
}

/** Lines of one piece of a block in a column of a dual dialogue (its own indent and width, #350). */
function columnText(type: ElementType, text: string): string[] {
  const t = type === 'character' ? text.toUpperCase() : text;
  const width = dualWidth(type);
  const g = (DUAL_GEOMETRY as Record<string, { indent: number } | undefined>)[type];
  const indent = ' '.repeat(cols(g?.indent ?? 0));
  const starts = lineStarts(t, width);
  return starts.map((s, k) => indent + t.slice(s, k + 1 < starts.length ? starts[k + 1] : t.length).replace(/\s+$/, '').slice(0, width));
}

function titleText(m: TitleMeta, width: number): string[] {
  const center = (s: string) => ' '.repeat(Math.max(0, Math.floor((width - s.length) / 2))) + s;
  const lines = (v: string) => v.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: string[] = ['', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''];
  out.push(...lines((m.title || 'Bez názvu').toUpperCase()).map(center));
  // The subtitle and the right-hand contact (#344, D-168): optional fields.
  if (m.subtitle?.trim()) out.push('', ...lines(m.subtitle).map(center));
  if (m.credit.trim()) out.push('', '', '', ...lines(m.credit).map(center));
  if (m.author.trim()) out.push('', ...lines(m.author).map(center));
  if (m.source.trim()) out.push('', ...lines(m.source).map(center));
  out.push('', '', '', '', '', '', '', '', '', '', '', '', '', '');
  out.push(...lines(m.contact));
  if (m.contactR?.trim()) out.push('', ...lines(m.contactR).map((l) => l.padStart(width)));
  if (m.draftDate.trim()) out.push('', ...lines(m.draftDate).map((l) => l.padStart(width)));
  return out;
}

/** A footnote's lines (#359, D-177): its number, then its text at the full width – as the pagination counts them. */
export function footnoteText(no: number | null, text: string, width: number): string[] {
  // A placeholder word as wide as the number and its space (the wrap counts no leading spaces) – as paginate.ts.
  const t = 'x'.repeat(FOOTNOTE_INDENT - 1) + ' ' + text.replace(/\s+/g, ' ').trim();
  const starts = lineStarts(t, width);
  const lines = starts.map((s, k) => t.slice(s, k + 1 < starts.length ? starts[k + 1] : t.length).replace(/\s+$/, ''));
  lines[0] = `${no ?? '→'} `.padEnd(FOOTNOTE_INDENT) + lines[0].slice(FOOTNOTE_INDENT);
  return lines;
}

/** The line above the footnotes of a page (2 inches, as printed). */
const FOOTNOTE_RULE = '_'.repeat(20);

/** The screenplay as plain text. */
export function scriptText(input: ScriptTextInput, opts: ScriptTextOptions): string {
  const rules = input.rules ?? STANDARD_RULES;
  const width = rules.width;
  const gutter = opts.sceneNumbers ? ' '.repeat(GUTTER) : '';
  /** Pages (1-based in the map); continuous text uses page 1 only. */
  const pages = new Map<number, string[]>();
  const page = (p: number) => {
    let l = pages.get(p);
    if (!l) pages.set(p, (l = []));
    return l;
  };
  /** Appends lines of an element to a page, with the blank lines before it (not at the top of a page). */
  const put = (p: number, lines: string[], space: number, sceneLabel?: string) => {
    const l = page(p);
    if (l.length) for (let k = 0; k < space; k++) l.push('');
    lines.forEach((line, k) => {
      let s = gutter + line;
      if (sceneLabel && k === 0) s = (sceneLabel.length < GUTTER ? sceneLabel.padEnd(GUTTER) : `${sceneLabel} `) + line.padEnd(width) + '  ' + sceneLabel;
      l.push(s);
    });
  };

  const pag = opts.paginated ? pagesOf({ pageSize: input.size, pageLock: input.lock }, input.blocks, input.geometry, rules, input.size) : null;
  // Dual dialogues (#350, D-170): the columns of a pair gathered per page, then written side by side.
  const pairs = pag ? pag.duals ?? [] : dualPairs(input.blocks);
  const pairAt = new Map<number, { end: number; mid: number }>();
  for (const d of pairs) for (let i = d.start; i < d.end; i++) pairAt.set(i, d);
  let columns: Map<number, [string[], string[]]> | null = null;
  const column = (p: number, side: 0 | 1, lines: string[]) => {
    columns ??= new Map();
    if (!columns.has(p)) columns.set(p, [[], []]);
    columns.get(p)![side].push(...lines);
  };
  const flushColumns = () => {
    if (!columns) return;
    const right = cols(DUAL_RIGHT);
    [...columns.keys()].sort((a, b) => a - b).forEach((p, k) => {
      const [l, r] = columns!.get(p)!;
      const rows = Array.from({ length: Math.max(l.length, r.length) }, (_, j) => (r[j] ? (l[j] ?? '').padEnd(right) + r[j] : l[j] ?? ''));
      put(p, rows, k === 0 ? spaceBefore('character', rules) : 0);
    });
    columns = null;
  };
  // Footnotes (#359, D-177): numbered through the script, at the bottom of the page their mark is on – those with no
  // room there after the script, as printed (#745); continuous text – after their element.
  let fnNo = 0;
  const notesAt = new Map<number, { n: number; text: string }[]>();
  /** Continuous text: the footnotes of the element just written (put after it – after a dual dialogue's columns). */
  let after: string[][] = [];
  const putAfter = () => {
    for (const f of after) put(1, f, 1);
    after = [];
  };
  const footnotes = (b: Block): { n: number; at: number; text: string }[] =>
    (input.marks?.get(b.id) ?? [])
      .filter((m) => m.k === 'footnote' && m.n)
      .sort((x, y) => x.e - y.e)
      .map((m) => ({ n: ++fnNo, at: m.s, text: m.n!.text }));
  input.blocks.forEach((b, i) => {
    // After the whole speech (and the whole dual dialogue): never between its cue and its lines.
    if (!columns && b.type !== 'dialogue' && b.type !== 'parenthetical' && b.type !== 'note') putAfter();
    const d = pairAt.get(i);
    // A working note is no part of the script's text (#341, D-165): left out, the pages skip it too.
    if (b.type === 'note') {
      if (d && i === d.end - 1) flushColumns();
      return;
    }
    const fns = footnotes(b);
    if (fns.length) {
      if (pag)
        for (const f of fns) {
          const p = (pag.splits.get(i) ?? []).filter((s) => s.offset <= f.at).pop()?.page ?? pag.blockPage[i];
          if (!notesAt.has(p)) notesAt.set(p, []);
          notesAt.get(p)!.push(f);
        }
      else after.push(...fns.map((f) => footnoteText(f.n, f.text, width)));
    }
    if (d) {
      const side = i < d.mid ? 0 : 1;
      if (!pag) column(1, side, columnText(b.type, b.text));
      else {
        let start = 0;
        let p = pag.blockPage[i];
        for (const s of pag.splits.get(i) ?? []) {
          if (s.offset > start) column(p, side, columnText(b.type, b.text.slice(start, s.offset).replace(/\s+$/, '')));
          if (s.more) column(s.page - 1, side, columnText('character', MORE_TEXT));
          if (s.contd) column(s.page, side, columnText('character', s.contd));
          start = s.offset;
          p = s.page;
        }
        column(p, side, columnText(b.type, start ? b.text.slice(start) : b.text));
      }
      if (i === d.end - 1) flushColumns();
      return;
    }
    // An omitted scene is always numbered – „12 OMITTED 12“ as in PDF and FDX (#355, D-173).
    const label = b.type === 'scene' && (opts.sceneNumbers || isOmittedHeading(b)) ? input.labels.get(b.id) ?? '' : undefined;
    const space = spaceBefore(b.type, rules);
    if (!pag) {
      put(1, b.type === 'image' ? imageText(b, b.text, rules) : blockText(b.type, b.text, rules), space, label || undefined);
      return;
    }
    // A long caption may go on on the next page (#745): the picture is on the first one only.
    const lines = (from: number, to?: number) => {
      const text = b.text.slice(from, to);
      const t = to === undefined ? text : text.replace(/\s+$/, '');
      return b.type === 'image' && !from ? imageText(b, t, rules) : blockText(b.type, t, rules);
    };
    let start = 0;
    let p = pag.blockPage[i];
    let first = true;
    for (const s of pag.splits.get(i) ?? []) {
      if (s.offset > start) {
        // A piece ending at a soft line break: the break itself is no line at the bottom of the page.
        put(p, lines(start, s.offset), first ? space : 0, first ? label || undefined : undefined);
        first = false;
      }
      if (s.more) put(s.page - 1, blockText('character', MORE_TEXT, rules), 0);
      if (s.contd) put(s.page, blockText('character', s.contd, rules), 0);
      start = s.offset;
      p = s.page;
    }
    put(p, lines(start), first ? space : 0, first ? label || undefined : undefined);
  });
  putAfter();

  const out: string[] = [];
  const pageBreak = () => {
    if (out.length) out.push('', '', '');
  };
  if (opts.titlePage && hasTitlePage(input.meta)) {
    out.push(...titleText(input.meta, width).map((l) => (l ? gutter + l : l)));
  }
  const count = pag ? pag.pageCount : 1;
  const rest: { n: number; text: string; page: string }[] = [];
  for (let n = 1; n <= count; n++) {
    if (pag && !inLabelRange(opts.range, pag, n)) continue;
    const lines = pages.get(n) ?? [];
    pageBreak();
    // The page number at the top right, from page 2 on (as printed).
    if (pag && (n > 1 || pageLabel(pag, n) !== '1')) out.push(gutter + `${pageLabel(pag, n)}.`.padStart(width), '');
    out.push(...lines);
    // The footnotes of the page under its text: the rule, each note after one line (as reserved).
    const notes = notesAt.get(n);
    if (!pag || !notes) continue;
    const fit = fitFootnotes(notes, pag.linesPerPage - lines.length, rules);
    fit.left.forEach((f, k) => out.push(gutter + (k ? '' : FOOTNOTE_RULE), ...footnoteText(f.n, f.text, width).map((l) => gutter + l)));
    if (fit.say) out.push(gutter + (fit.left.length ? '' : FOOTNOTE_RULE), ...footnoteText(null, fit.say, width).map((l) => gutter + l));
    for (const f of fit.out) rest.push({ ...f, page: pageLabel(pag, n) });
  }
  if (rest.length) {
    pageBreak();
    out.push(gutter + `Poznámky pod čarou – celé znění (${rest.length})`);
    for (const f of rest) out.push('', gutter + `Strana ${f.page}`, ...footnoteText(f.n, f.text, width).map((l) => gutter + l));
  }
  return out.map((l) => l.replace(/\s+$/, '')).join(EOL) + EOL;
}
