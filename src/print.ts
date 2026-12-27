/**
 * PDF export via the system print dialog ("Uložit jako PDF" / "Microsoft Print to PDF" /
 * macOS & iPadOS "Save to PDF"). A dedicated print DOM is built from the same pagination
 * as the editor, so page breaks and page numbers match what the writer sees.
 *
 * Options: title page, scene numbers in both margins, revision colours (stripe or full coloured
 * pages, asterisks, revision header), only the pages changed in the current revision, and the
 * ScriptNotes summary for the director / script editor (or notes hidden entirely).
 * Sides (#274): only the pages of chosen scenes, the other scenes on them crossed out.
 * Colours of the script (#278, D-147): headings and characters' dialogue tinted as in the editor.
 * Industry-standard pagination (#298): a block broken across pages is printed in pieces, a speech with
 * „(MORE)“ / „JMÉNO (CONT'D)“ – the same pages as the editor.
 * Sources (#284, D-149): a „Zdroje“ page at the end – where each source is cited and the list of the cited
 * sources in the project's style; nothing is inserted into the script's pages.
 * Paragraph alternates (#346, D-172): an „Alternativy“ appendix at the end – each paragraph with alternates
 * (scene, page, the version in the script and its alternates); the script's pages stay as the editor's.
 * Export dialog (#335, D-162): a watermark on every printed page, only a range of pages, the paper of this
 * export (the project's own size is not changed).
 * Working notes (#341, D-165): never in the text; on request in the left margin of their page (marginnotes.ts)
 * – the pages stay the same – and what doesn't fit there in full on a page after the script.
 * Title page, intro pages, header and footer templates (#344, D-168): titlepage.ts.
 * Nothing is cut off at the paper's edge without saying so (#745, D-261): the pagination leaves nothing below a
 * page, footnotes with no room on their page are printed in full on a page after the script.
 */
import { inPair } from './textdiff';
import { pageGeometry, PageSize, Project, TitleMeta } from './types';
import { revisionColorOf, revisionHeader } from './revpalette';
import { inLabelRange, pageLabel, pagesOf } from './pagelock';
import { type PageRange } from './exportopts';
import { footnoteLines, lineWidth, MORE_TEXT, pageRules, spaceBefore, textLines, type DualPlace, type Pagination } from './paginate';
import { dualWidth } from './dual';
import { setRulesVars } from './pagerules';
import { hasTitlePage } from './fountain';
import { blockRevision } from './revisions';
import { groupMarks, sliceSpans, wholeRuns } from './textmarks';
import { FN_CLASS, runNodes } from './formatdom';
import { formatDate, formatDay } from './identity';
import { isOmittedHeading, type SceneInfo } from './scenes';
import { sidesLayout } from './sides';
import { setGeometryVars } from './pagelayout';
import { tint } from './scriptcolors';
import { sourcesPage } from './researchreport';
import { altRows } from './alts';
import { ELEMENT_LABELS } from './types';
import { boxWidthPt, fullText, layoutMargin, moreText, shortText, type MarginNote } from './marginnotes';
import { headerFooter, headerFooterEls, hfValuesOf, introPageEls, metaField, titlePageEls } from './titlepage';
import { imageBox, rememberedImage, type BlockImage } from './scriptimages';

export interface PrintOptions {
  titlePage: boolean;
  sceneNumbers: boolean;
  revisions: 'stripe' | 'page' | 'off';
  onlyRevised: boolean;
  notes: 'hide' | 'appendix' | 'only';
  /** Colours of headings and characters as the editor shows them (#278, D-147). */
  colors: boolean;
  /** A „Zdroje“ page with the script's citations and the cited sources (#284, D-149). */
  sources: boolean;
  /** An „Alternativy“ appendix with the paragraphs' alternates (#346, D-172). */
  alts: boolean;
  /** Watermark text on every printed page – the title page and the notes too (#335, D-162); absent / '' = none. */
  watermark?: string;
  /** Only these pages of the script (#335); absent / null = all. The title page follows `titlePage` alone. */
  range?: PageRange | null;
  /** The paper of this export (#335); absent = the project's. */
  paper?: PageSize;
  /** Working notes in the page margin (#341, D-165); absent = left out (never in sides). */
  inlineNotes?: boolean;
  /** Highlights of the text (#353, D-175); absent = left out. Bold, italic, underline and strikethrough always print. */
  highlight?: boolean;
  /** The intro pages before page 1 (#344, D-168). */
  intro: boolean;
}

export const DEFAULT_PRINT: PrintOptions = { titlePage: true, sceneNumbers: false, revisions: 'stripe', onlyRevised: false, notes: 'hide', colors: false, sources: false, alts: false, intro: true };

export interface PrintContext {
  labels: Map<string, string>;
  scenes: SceneInfo[];
  blockOrder: Map<string, number>;
  /**
   * Sides (#274, D-146): only the pages of these scenes, with their own page numbers and the page
   * header `label`; the other scenes on them crossed out. No title page and no notes.
   */
  sides?: { sceneIds: ReadonlySet<string>; label: string };
  /** Block colours to print (#278, D-147: scriptcolors.ts colorMap); absent = none. */
  colors?: ReadonlyMap<string, string>;
}

/**
 * The picture of an image paragraph (#359, D-177): `--img-w` inches wide and `--img-lines` lines tall, the
 * picture centred in it with its proportions (print.css); a picture that is not there – a frame saying so.
 */
export function imageEl(img: BlockImage | undefined, images: Readonly<Record<string, string>> | undefined): HTMLElement {
  const box = imageBox(img);
  const data = img ? (images?.[img.src] ?? rememberedImage(img.src)) : undefined;
  const el = data ? document.createElement('img') : document.createElement('div');
  el.className = 'pimg';
  el.style.setProperty('--img-w', `${box.width}in`);
  el.style.setProperty('--img-lines', String(box.lines));
  if (data) {
    (el as HTMLImageElement).src = data;
    (el as HTMLImageElement).alt = '';
  } else el.textContent = 'Obrázek není k dispozici';
  return el;
}

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

function notesSummary(project: Project, ctx: PrintContext): HTMLElement {
  const wrap = div('print-notes');
  wrap.append(div('pn-title', `Přehled poznámek – ${project.meta.title || 'scénář'}`));
  wrap.append(div('pn-sub', `Vytištěno ${formatDate(new Date().toISOString())}${project.meta.draftDate ? ` · ${project.meta.draftDate}` : ''}`));
  const tags = new Map(project.noteTags.map((t) => [t.id, t]));
  const sceneOf = (blockId: string) => {
    const i = ctx.blockOrder.get(blockId);
    if (i === undefined) return 'Smazaný řádek';
    let label = 'Před první scénou';
    for (const s of ctx.scenes) if (s.start <= i) label = `Scéna ${s.label} – ${s.heading}`;
    return label;
  };
  const notes = [...project.notes].sort(
    (a, b) => (ctx.blockOrder.get(a.blockId) ?? 1e9) - (ctx.blockOrder.get(b.blockId) ?? 1e9) || a.start - b.start,
  );
  if (!notes.length) wrap.append(div('pn-empty', 'Ve scénáři nejsou žádné poznámky.'));
  let lastScene = '';
  for (const n of notes) {
    const scene = sceneOf(n.blockId);
    if (scene !== lastScene) {
      wrap.append(div('pn-scene', scene));
      lastScene = scene;
    }
    const tag = tags.get(n.tag) ?? project.noteTags[0];
    const item = div('pn-item');
    item.style.setProperty('--tag', tag?.color ?? '#999');
    item.append(div('pn-head', `${tag?.name ?? 'Poznámka'} · ${n.resolved ? 'Vyřešeno' : 'Otevřeno'}`));
    if (n.quote) item.append(div('pn-quote', `„${n.quote}“`));
    if (n.text) item.append(div('pn-text', n.text));
    item.append(div('pn-meta', [n.author || 'Anonym', formatDate(n.created), n.draft].filter(Boolean).join(' · ')));
    for (const r of n.replies) item.append(div('pn-reply', `${r.author || 'Anonym'} (${formatDate(r.created)}): ${r.text}`));
    wrap.append(item);
  }
  return wrap;
}

/** The „Alternativy“ appendix (#346): paragraphs with alternates in the script's order, with their pages (labels of locked pages, #345). */
export function altsAppendix(project: Project, scenes: readonly SceneInfo[], pageOf: (blockIndex: number) => number, labelOf: (page: number) => string = String): HTMLElement {
  const wrap = div('print-notes print-alts');
  wrap.append(div('pn-title', `Alternativy – ${project.meta.title || 'scénář'}`));
  const rows = altRows(project, scenes, pageOf);
  if (!rows.length) wrap.append(div('pn-empty', 'Ve scénáři nejsou žádné alternativy.'));
  let lastScene = '';
  for (const r of rows) {
    if (r.scene !== lastScene) {
      wrap.append(div('pn-scene', r.scene));
      lastScene = r.scene;
    }
    const item = div('pn-item');
    item.append(div('pn-head', [`Ve scénáři · ${ELEMENT_LABELS[r.main.type]}`, r.page ? `s. ${labelOf(r.page)}` : ''].filter(Boolean).join(' · ')), div('pn-quote', r.main.text));
    r.alts.forEach((a, i) => {
      item.append(div('pn-head', `Alternativa ${i + 1} · ${ELEMENT_LABELS[a.type]}`), div('pn-text', a.text));
    });
    wrap.append(item);
  }
  return wrap;
}

/** Font size of a watermark: a short word large, a long text smaller, so it fits across the page diagonally. */
export function watermarkSize(text: string): number {
  const n = [...text].length;
  return Math.max(24, Math.min(110, Math.round(1100 / Math.max(1, n))));
}

/**
 * Puts the working notes into the left margin of their printed pages (#341, D-165) – numbered in the order of
 * the script – and returns the page with the full text of those that didn't fit (null = all fit).
 */
function marginNotes(
  project: Project,
  pag: Pagination,
  pages: { el: HTMLElement }[],
  notes: { i: number; page: number; line: number }[],
  opts: PrintOptions,
  ctx: PrintContext,
  where: (page: number) => 'margin' | 'appendix' | 'skip',
): HTMLElement | null {
  const byPage = new Map<number, (MarginNote & { i: number })[]>();
  const rest: { m: MarginNote & { i: number }; page: number }[] = [];
  let n = 0;
  for (const x of notes) {
    const w = where(x.page);
    if (w === 'skip') continue;
    const m = { n: ++n, anchor: x.line, text: project.blocks[x.i].text.trim(), i: x.i };
    if (w === 'appendix') {
      rest.push({ m, page: x.page });
      continue;
    }
    const list = byPage.get(x.page) ?? [];
    list.push(m);
    byPage.set(x.page, list);
  }
  for (const [p, list] of byPage) {
    // Scene numbers in the left margin (on the heading's first line – the lines printed are the lines counted,
    // #374): the boxes go around them.
    const blocked: [number, number][] = [];
    project.blocks.forEach((b, i) => {
      const at = pag.blockLine?.[i] ?? 0;
      // An omitted scene's heading is always numbered (#355, D-173).
      if (b.type === 'scene' && (opts.sceneNumbers || isOmittedHeading(b)) && pag.blockPage[i] === p) blocked.push([at, at + 1]);
    });
    const lay = layoutMargin(list, pag.linesPerPage + 1, blocked);
    const box = (y: number, text: string, cls: string) => {
      const d = div(`pmn ${cls}`, text);
      d.style.setProperty('--y', String(y));
      d.style.setProperty('--fs', `${lay.font.size}pt`);
      d.style.setProperty('--lh', String(lay.font.lh));
      d.style.setProperty('--bw', `${boxWidthPt(lay.font)}pt`);
      pages[p - 1].el.appendChild(d);
    };
    lay.places.forEach((pl, k) => {
      const m = list[k];
      if (pl.mode === 'full') box(pl.y, fullText(m), 'pmn-full');
      else {
        if (pl.mode === 'short') box(pl.y, shortText(m), 'pmn-short');
        rest.push({ m, page: p });
      }
    });
    if (lay.more) box(lay.more.y, moreText(lay.more.n), 'pmn-short');
  }
  if (!rest.length) return null;
  rest.sort((a, b) => a.m.n - b.m.n);
  // The full text of the notes the margin had no room for – nothing is cut off without saying so.
  const wrap = div('print-notes print-wnotes');
  wrap.append(div('pn-title', `Pracovní poznámky – celé znění (${rest.length})`));
  wrap.append(div('pn-sub', 'Poznámky, které se na okraj stránky nevešly celé.'));
  for (const { m, page } of rest) {
    let scene = 'Před první scénou';
    for (const s of ctx.scenes) if (s.start <= m.i) scene = `Scéna ${s.label} – ${s.heading}`;
    const item = div('pn-item');
    item.append(div('pn-head', `Poznámka ${m.n} · strana ${page} · ${scene}`));
    item.append(div('pn-text', m.text));
    wrap.append(item);
  }
  return wrap;
}

/** What a page's text takes, element by element: the blank lines before it and its lines (a dual dialogue: of each column). */
interface PageUse {
  dual?: number;
  space: number;
  cols: [number, number];
}

/** Lines a page's text takes: a dual dialogue is as tall as its taller column. */
const usedLines = (use: readonly PageUse[]): number => use.reduce((n, u, k) => n + (k ? u.space : 0) + Math.max(...u.cols), 0);

interface Footnote {
  n: number;
  text: string;
  el: HTMLElement;
}

/**
 * Footnotes that don't fit under the text of their page (#745: a note – or an element – as long as a page) leave
 * it; a line there says where they are. Returns those that left, [] = all fit.
 */
function crowdedNotes(box: HTMLElement, notes: readonly Footnote[], room: number, lines: (text: string) => number): Footnote[] {
  const sum = (l: readonly Footnote[]) => l.reduce((n, f) => n + lines(f.text), 0);
  if (sum(notes) <= room) return [];
  const say = (l: readonly Footnote[]) => `Celé znění na konci: ${l.map((f) => f.n).join(', ')}`;
  // The longest go first, until the rest and the line about them fit.
  const out: Footnote[] = [];
  const left = [...notes];
  while (left.length && sum(left) + (out.length ? lines(say(out)) : 0) > room) {
    const longest = left.reduce((a, b) => (lines(b.text) > lines(a.text) ? b : a));
    left.splice(left.indexOf(longest), 1);
    out.push(longest);
    out.sort((a, b) => a.n - b.n);
  }
  for (const f of out) f.el.remove();
  if (sum(left) + lines(say(out)) <= room) {
    const note = div('pfoot-note');
    note.append(div('pfoot-n', '→'), div('pfoot-t', say(out)));
    box.appendChild(note);
  } else box.remove();
  return out;
}

/** The page after the script with the footnotes that had no room on theirs. */
function footnotesPage(list: readonly { n: number; text: string; page: string }[]): HTMLElement {
  const wrap = div('print-notes print-fnotes');
  wrap.append(div('pn-title', `Poznámky pod čarou – celé znění (${list.length})`), div('pn-sub', 'Poznámky, které se pod text své strany nevešly.'));
  for (const f of list) {
    const item = div('pn-item');
    item.append(div('pn-head', `Poznámka pod čarou ${f.n} · strana ${f.page}`), div('pn-text', f.text));
    wrap.append(item);
  }
  return wrap;
}

export function printProject(project: Project, opts: PrintOptions, ctx: PrintContext) {
  const root = document.getElementById('print-root')!;
  root.replaceChildren();
  root.dataset.revisions = opts.revisions;
  const size: PageSize = opts.paper ?? project.pageSize;
  // The page box of this export: tokens.css sets it on the body from the project's size (D-162 Q1).
  root.style.setProperty('--page-w', size === 'a4' ? '8.27in' : '8.5in');
  root.style.setProperty('--page-h', size === 'a4' ? '11.69in' : '11in');

  let style = document.getElementById('page-style') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${size === 'a4' ? 'A4' : 'letter'}; margin: 0; }`;

  const sides = ctx.sides;
  let appendix: HTMLElement | null = null;
  const crowded: { n: number; text: string; page: string }[] = [];
  if (sides || opts.notes !== 'only') {
    const rs = project.revisions;
    const order = new Map(rs.list.map((r, i) => [r.id, i]));
    const current = rs.current;
    if (!sides && opts.titlePage && !opts.onlyRevised && hasTitlePage(project.meta)) root.append(...titlePageEls(project.meta, size));
    // Intro pages (#344): unnumbered, before page 1.
    if (!sides && opts.intro && !opts.onlyRevised) root.append(...introPageEls(metaField(project.meta, 'intro'), size));

    const geo = pageGeometry(project);
    const rules = pageRules(project);
    // Locked pages (#345): their labels („12A“) as in the editor.
    const pag = pagesOf(project, project.blocks, geo, rules, size);
    // Header and footer templates (#344): the placeholders' values; no template = the page number as before.
    const hfValues = hfValuesOf(project, pag);
    const pages: { el: HTMLElement; body: HTMLElement; rev: string | null; cut: HTMLElement | null; duals?: Map<number, HTMLElement[]>; notes?: HTMLElement; foot: Footnote[]; use: PageUse[] }[] = [];
    /** Footnotes (#359, D-177): numbered through the script; each at the bottom of the page its mark is on. */
    let footnoteNo = 0;
    // Dual dialogues (#350, D-170): the pair each element is in.
    const pairOf: (DualPlace | undefined)[] = [];
    for (const d of pag.duals ?? []) for (let i = d.start; i < d.end; i++) pairOf[i] = d;
    const layout = sides ? sidesLayout(project.blocks, pag, sides.sceneIds) : null;
    const pageAt = (p: number) => {
      while (pages.length < p) {
        const n = pages.length + 1;
        const page = div('print-page screenplay');
        // A fitted layout (D-148): its margins and line spacing on the script's pages (not the title page).
        if (geo) setGeometryVars(page, geo);
        // The width preset (#298): Modern = full-width lines of 61 characters.
        setRulesVars(page, rules);
        // Sides: every page says its number (an actor gets pages out of order) and whose sides they are.
        const hf = sides ? null : headerFooter(project.meta, hfValues(n));
        if (hf) {
          // Only a header with text moves the revision line under it.
          if (hf.header.left || hf.header.center || hf.header.right) page.classList.add('has-hf');
          page.append(...headerFooterEls(hf));
          // A first page labelled otherwise than 1 (A1 – new text before the locked first page, #345) says it too.
        } else if (n > 1 || sides || pageLabel(pag, n) !== '1') page.appendChild(div('pnum', `${pageLabel(pag, n)}.`));
        if (sides) page.appendChild(div('sides-head', sides.label));
        const body = div('print-body');
        page.appendChild(body);
        pages.push({ el: page, body, rev: null, cut: null, foot: [], use: [] });
      }
      return pages[p - 1];
    };
    /**
     * Puts an element on a page – into the crossed-out box of other scenes' blocks on sides; an element of a
     * dual dialogue into its column of the pair's row on that page (print.css: both columns side by side).
     */
    const put = (page: (typeof pages)[number], el: HTMLElement, out: boolean, i?: number) => {
      const d = i === undefined ? undefined : pairOf[i];
      if (d && i !== undefined) {
        el.dataset.dual = i < d.mid ? 'l' : 'r';
        const rows = (page.duals ??= new Map());
        let cols = rows.get(d.start);
        if (!cols) {
          cols = [div('pcol'), div('pcol')];
          const row = div('pdual');
          row.append(...cols);
          put(page, row, out);
          rows.set(d.start, cols);
        }
        cols[i < d.mid ? 0 : 1].appendChild(el);
        return;
      }
      if (out) {
        // A run of blocks of other scenes: one box, crossed out by a diagonal line (print.css).
        if (!page.cut) page.body.appendChild((page.cut = div('sides-cut')));
        page.cut.appendChild(el);
      } else {
        page.cut = null;
        page.body.appendChild(el);
      }
    };
    /** Counts the lines of element `i` (its piece) on a page, as the pagination does – the footnotes get the rest (#745). */
    const count = (page: (typeof pages)[number], i: number, lines: number, space: number) => {
      const d = pairOf[i];
      if (!d) return void page.use.push({ space, cols: [lines, 0] });
      let u = page.use.find((x) => x.dual === d.start);
      if (!u) page.use.push((u = { dual: d.start, space: spaceBefore('character', rules), cols: [0, 0] }));
      u.cols[i < d.mid ? 0 : 1] += lines;
    };
    /** Working notes to print in the margin (#341, D-165): index, page and line. */
    const margin: { i: number; page: number; line: number }[] = [];
    // Formatting of the text (#353): highlights only when asked for.
    const fmt = groupMarks(opts.highlight ? project.textMarks : project.textMarks?.filter((m) => m.kind !== 'highlight'));
    project.blocks.forEach((b, i) => {
      // A working note is never part of the text (D-165): in the margin on request, never in sides, never in
      // a print of only the revised pages (#372, #499 – neither in the margin nor at the end).
      if (b.type === 'note') {
        if (opts.inlineNotes && !sides && !opts.onlyRevised && b.text.trim()) margin.push({ i, page: pag.blockPage[i], line: pag.blockLine?.[i] ?? 0 });
        return;
      }
      const out = !!layout?.out.has(i);
      // Colours (D-147): as in the editor – never on a crossed-out scene of sides.
      const hl = !opts.colors || out ? undefined : ctx.colors?.get(b.id);
      // Sides: a crossed-out scene's revision neither marks its lines nor colours the page.
      const revId = opts.revisions === 'off' || out ? null : blockRevision(rs.marks[b.id], order);
      /** One piece of the block on one page (a block broken across pages has several – #298). */
      const piece = (p: number, from: number, to = b.text.length) => {
        const page = pageAt(p);
        const width = pairOf[i] ? dualWidth(b.type) : lineWidth(b.type, rules);
        // A piece that goes on on the next page: the spaces and the line break at its end take no line.
        const text = to < b.text.length ? b.text.slice(from, to).replace(/ +$/, '').replace(/\n$/, '') : b.text.slice(from);
        count(page, i, (b.type === 'image' && !from ? imageBox(b.img).lines : 0) + textLines(text, width), from ? 0 : spaceBefore(b.type, rules));
        const el = div('el');
        const spans = sliceSpans(fmt.get(b.id) ?? [], from, to);
        const shown = b.text.slice(from, to);
        el.append(...runNodes(wholeRuns(shown, spans)));
        el.dataset.type = b.type;
        const marks = Array.from(el.querySelectorAll<HTMLElement>(`.${FN_CLASS}`));
        let k = -1;
        let last = -1;
        spans
          .filter((m) => m.k === 'footnote' && m.n)
          .sort((x, y) => x.s - y.s)
          .forEach((m) => {
            const no = String(++footnoteNo);
            // Two footnotes on one emoji (a file of another program): one mark with both numbers (#614).
            const on = inPair(shown, m.s) ? m.s - 1 : m.s;
            if (on !== last) k++;
            if (marks[k]) marks[k].dataset.n = on === last ? `${marks[k].dataset.n}, ${no}` : no;
            last = on;
            if (!page.notes) page.el.appendChild((page.notes = div('pfoot')));
            const note = div('pfoot-note');
            note.append(div('pfoot-n', `${no}`), div('pfoot-t', m.n!.text));
            page.notes.appendChild(note);
            page.foot.push({ n: footnoteNo, text: m.n!.text, el: note });
          });
        // An image paragraph (#359, D-177): the picture in its box (the lines the pagination counted), the caption under it.
        if (b.type === 'image' && !from) {
          // An empty caption keeps its line, as the pagination counts it.
          if (from >= to) el.textContent = '\u00a0';
          el.prepend(imageEl(b.img, project.scriptImages));
        }
        if (hl) {
          el.dataset.hl = hl;
          el.style.setProperty('--hl', tint(hl, b.type === 'scene' ? 0.22 : 0.14));
          el.style.setProperty('--hl-mark', hl);
        }
        // An omitted scene is always numbered – „12 OMITTED 12“ (#355, D-173 Q2 a).
        if (b.type === 'scene' && !from && (opts.sceneNumbers || isOmittedHeading(b))) {
          const label = ctx.labels.get(b.id) ?? '';
          el.append(div('psn psn-l', label), div('psn psn-r', label));
        }
        if (revId) {
          const star = div('prev-star', '*');
          star.style.color = revisionColorOf(rs, revId).mark;
          el.append(star);
          if ((order.get(revId) ?? -1) > (page.rev ? (order.get(page.rev) ?? -1) : -1)) page.rev = revId;
        }
        put(page, el, out, i);
      };
      /** „(MORE)“ at the bottom of a page / the cue „JMÉNO (CONT'D)“ on top of the next (#298). */
      const mark = (p: number, text: string, cls: string) => {
        const el = div(`el ${cls}`, text);
        el.dataset.type = 'character';
        count(pageAt(p), i, textLines(text, pairOf[i] ? dualWidth('character') : lineWidth('character', rules)), 0);
        put(pageAt(p), el, out, i);
      };
      let start = 0;
      let p = pag.blockPage[i];
      for (const s of pag.splits.get(i) ?? []) {
        // As the editor shows it: trailing spaces hang, a blank line before the break stays on this page.
        if (s.offset > start) piece(p, start, s.offset);
        if (s.more) mark(s.page - 1, MORE_TEXT, 'pmore');
        if (s.contd) mark(s.page, s.contd, 'pcontd');
        start = s.offset;
        p = s.page;
      }
      piece(p, start);
    });

    const printed = layout ? new Set(layout.pages) : null;
    const shown = (page: (typeof pages)[number], i: number) =>
      !(printed && !printed.has(i + 1)) && !(!sides && opts.onlyRevised && (!page.rev || (current && page.rev !== current))) && (!!sides || inLabelRange(opts.range ?? null, pag, i + 1));
    // A page with no text printed (a script of notes only): its notes go to the appendix; a page left out on
    // purpose (only the revised pages) leaves its notes out too.
    if (margin.length) appendix = marginNotes(project, pag, pages, margin, opts, ctx, (p) => (!pages[p - 1] ? 'appendix' : shown(pages[p - 1], p - 1) ? 'margin' : 'skip'));
    pages.forEach((page, i) => {
      if (!shown(page, i)) return;
      if (page.notes)
        for (const f of crowdedNotes(page.notes, page.foot, pag.linesPerPage - usedLines(page.use), (t) => footnoteLines(t, rules))) crowded.push({ n: f.n, text: f.text, page: pageLabel(pag, i + 1) });
      if (page.rev) {
        // The page's latest revision in its header, in its colour (#345, D-169).
        const head = revisionHeader(rs, page.rev, formatDay);
        page.el.classList.add('revised');
        page.el.style.setProperty('--rev-paper', head.paper);
        page.el.style.setProperty('--rev-mark', head.mark);
        page.el.append(div('prev-head', head.text));
      }
      root.appendChild(page.el);
    });
  }

  if (crowded.length) root.appendChild(footnotesPage(crowded));
  if (appendix) root.appendChild(appendix);
  if (!sides && opts.notes !== 'only' && opts.sources) {
    // Locked pages (#345): the page labels („12A“) as printed.
    const pag = pagesOf(project, project.blocks, pageGeometry(project), pageRules(project), size);
    root.appendChild(sourcesPage(project, ctx.scenes, (i) => pag.blockPage[i] ?? 0, (n) => pageLabel(pag, n)));
  }
  if (!sides && opts.notes !== 'only' && opts.alts) {
    // The pages of this export's paper (#335) – as the printed script.
    const pag = pagesOf(project, project.blocks, pageGeometry(project), pageRules(project), size);
    root.appendChild(altsAppendix(project, ctx.scenes, (i) => pag.blockPage[i] ?? 0, (n) => pageLabel(pag, n)));
  }
  if (!sides && opts.notes !== 'hide') root.appendChild(notesSummary(project, ctx));
  // One fixed element: the print engine repeats it on every printed page, the flowing notes and sources too.
  const wm = opts.watermark?.trim();
  if (wm) {
    const el = div('print-watermark', wm);
    el.setAttribute('aria-hidden', 'true');
    el.style.setProperty('--wm-size', `${watermarkSize(wm)}pt`);
    // First: the pages keep their :last-child rules (no blank page after the last one).
    root.prepend(el);
  }

  const go = () => window.print();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(go, go);
  else go();
}
