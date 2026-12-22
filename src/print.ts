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
 * Export dialog (#335, D-162): a watermark on every printed page, only a range of pages, the paper of this
 * export (the project's own size is not changed).
 */
import { pageGeometry, PageSize, Project, revisionColor, TitleMeta } from './types';
import { inPageRange, type PageRange } from './exportopts';
import { MORE_TEXT, pageRules, paginate } from './paginate';
import { setRulesVars } from './pagerules';
import { hasTitlePage } from './fountain';
import { blockRevision } from './revisions';
import { formatDate, formatDay } from './identity';
import type { SceneInfo } from './scenes';
import { sidesLayout } from './sides';
import { setGeometryVars } from './pagelayout';
import { tint } from './scriptcolors';
import { sourcesPage } from './researchreport';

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
  /** Watermark text on every printed page – the title page and the notes too (#335, D-162); absent / '' = none. */
  watermark?: string;
  /** Only these pages of the script (#335); absent / null = all. The title page follows `titlePage` alone. */
  range?: PageRange | null;
  /** The paper of this export (#335); absent = the project's. */
  paper?: PageSize;
}

export const DEFAULT_PRINT: PrintOptions = { titlePage: true, sceneNumbers: false, revisions: 'stripe', onlyRevised: false, notes: 'hide', colors: false, sources: false };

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

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

function titlePage(m: TitleMeta): HTMLElement {
  const page = div('print-page screenplay title-page');
  const center = div('tp-center');
  center.append(div('tp-title', m.title || 'Bez názvu'));
  if (m.credit.trim()) center.append(div('tp-credit', m.credit));
  if (m.author.trim()) center.append(div('tp-author', m.author));
  if (m.source.trim()) center.append(div('tp-source', m.source));
  page.append(center);
  if (m.contact.trim()) page.append(div('tp-contact', m.contact));
  if (m.draftDate.trim()) page.append(div('tp-date', m.draftDate));
  return page;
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

/** Font size of a watermark: a short word large, a long text smaller, so it fits across the page diagonally. */
export function watermarkSize(text: string): number {
  const n = [...text].length;
  return Math.max(24, Math.min(110, Math.round(1100 / Math.max(1, n))));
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
  if (sides || opts.notes !== 'only') {
    const rs = project.revisions;
    const order = new Map(rs.list.map((r, i) => [r.id, i]));
    const current = rs.current;
    if (!sides && opts.titlePage && !opts.onlyRevised && hasTitlePage(project.meta)) root.appendChild(titlePage(project.meta));

    const geo = pageGeometry(project);
    const rules = pageRules(project);
    const pag = paginate(project.blocks, size, geo, rules);
    const pages: { el: HTMLElement; body: HTMLElement; rev: string | null; cut: HTMLElement | null }[] = [];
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
        if (n > 1 || sides) page.appendChild(div('pnum', `${n}.`));
        if (sides) page.appendChild(div('sides-head', sides.label));
        const body = div('print-body');
        page.appendChild(body);
        pages.push({ el: page, body, rev: null, cut: null });
      }
      return pages[p - 1];
    };
    /** Puts an element on a page – into the crossed-out box of other scenes' blocks on sides. */
    const put = (page: (typeof pages)[number], el: HTMLElement, out: boolean) => {
      if (out) {
        // A run of blocks of other scenes: one box, crossed out by a diagonal line (print.css).
        if (!page.cut) page.body.appendChild((page.cut = div('sides-cut')));
        page.cut.appendChild(el);
      } else {
        page.cut = null;
        page.body.appendChild(el);
      }
    };
    project.blocks.forEach((b, i) => {
      const out = !!layout?.out.has(i);
      // Colours (D-147): as in the editor – never on a crossed-out scene of sides.
      const hl = !opts.colors || out ? undefined : ctx.colors?.get(b.id);
      // Sides: a crossed-out scene's revision neither marks its lines nor colours the page.
      const revId = opts.revisions === 'off' || out ? null : blockRevision(rs.marks[b.id], order);
      const r = revId ? rs.list.find((x) => x.id === revId) : undefined;
      /** One piece of the block on one page (a block broken across pages has several – #298). */
      const piece = (p: number, text: string) => {
        const page = pageAt(p);
        const el = div('el', text);
        el.dataset.type = b.type;
        if (hl) {
          el.dataset.hl = hl;
          el.style.setProperty('--hl', tint(hl, b.type === 'scene' ? 0.22 : 0.14));
          el.style.setProperty('--hl-mark', hl);
        }
        if (opts.sceneNumbers && b.type === 'scene') {
          const label = ctx.labels.get(b.id) ?? '';
          el.append(div('psn psn-l', label), div('psn psn-r', label));
        }
        if (revId) {
          const star = div('prev-star', '*');
          star.style.color = revisionColor(r).mark;
          el.append(star);
          if ((order.get(revId) ?? -1) > (page.rev ? (order.get(page.rev) ?? -1) : -1)) page.rev = revId;
        }
        put(page, el, out);
      };
      /** „(MORE)“ at the bottom of a page / the cue „JMÉNO (CONT'D)“ on top of the next (#298). */
      const mark = (p: number, text: string, cls: string) => {
        const el = div(`el ${cls}`, text);
        el.dataset.type = 'character';
        put(pageAt(p), el, out);
      };
      let start = 0;
      let p = pag.blockPage[i];
      for (const s of pag.splits.get(i) ?? []) {
        // As the editor shows it: trailing spaces hang, a blank line before the break stays on this page.
        if (s.offset > start) piece(p, b.text.slice(start, s.offset));
        if (s.more) mark(s.page - 1, MORE_TEXT, 'pmore');
        if (s.contd) mark(s.page, s.contd, 'pcontd');
        start = s.offset;
        p = s.page;
      }
      piece(p, start ? b.text.slice(start) : b.text);
    });

    const printed = layout ? new Set(layout.pages) : null;
    pages.forEach((page, i) => {
      if (printed && !printed.has(i + 1)) return;
      if (!sides && opts.onlyRevised && (!page.rev || (current && page.rev !== current))) return;
      if (!sides && !inPageRange(opts.range ?? null, i + 1)) return;
      if (page.rev) {
        const r = rs.list.find((x) => x.id === page.rev);
        const c = revisionColor(r);
        page.el.classList.add('revised');
        page.el.style.setProperty('--rev-paper', c.paper);
        page.el.style.setProperty('--rev-mark', c.mark);
        page.el.append(div('prev-head', `${r?.name ?? ''} revize · ${formatDay(r?.date ?? '')}`));
      }
      root.appendChild(page.el);
    });
  }

  if (!sides && opts.notes !== 'only' && opts.sources) {
    const pag = paginate(project.blocks, size, pageGeometry(project), pageRules(project));
    root.appendChild(sourcesPage(project, ctx.scenes, (i) => pag.blockPage[i] ?? 0));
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
