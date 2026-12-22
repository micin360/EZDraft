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
 * Working notes (#341, D-165): never in the text; on request in the left margin of their page (marginnotes.ts)
 * – the pages stay the same – and what doesn't fit there in full on a page after the script.
 */
import { pageGeometry, Project, revisionColor, TitleMeta } from './types';
import { MORE_TEXT, pageRules, paginate, type Pagination } from './paginate';
import { setRulesVars } from './pagerules';
import { hasTitlePage } from './fountain';
import { blockRevision } from './revisions';
import { formatDate, formatDay } from './identity';
import type { SceneInfo } from './scenes';
import { sidesLayout } from './sides';
import { setGeometryVars } from './pagelayout';
import { tint } from './scriptcolors';
import { sourcesPage } from './researchreport';
import { altRows } from './alts';
import { ELEMENT_LABELS } from './types';
import { boxWidthPt, fullText, layoutMargin, moreText, shortText, type MarginNote } from './marginnotes';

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
  /** Working notes in the page margin (#341, D-165); absent = left out (never in sides). */
  inlineNotes?: boolean;
}

export const DEFAULT_PRINT: PrintOptions = { titlePage: true, sceneNumbers: false, revisions: 'stripe', onlyRevised: false, notes: 'hide', colors: false, sources: false, alts: false };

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

/** The „Alternativy“ appendix (#346): paragraphs with alternates in the script's order, with their pages. */
export function altsAppendix(project: Project, scenes: readonly SceneInfo[], pageOf: (blockIndex: number) => number): HTMLElement {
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
    item.append(div('pn-head', [`Ve scénáři · ${ELEMENT_LABELS[r.main.type]}`, r.page ? `s. ${r.page}` : ''].filter(Boolean).join(' · ')), div('pn-quote', r.main.text));
    r.alts.forEach((a, i) => {
      item.append(div('pn-head', `Alternativa ${i + 1} · ${ELEMENT_LABELS[a.type]}`), div('pn-text', a.text));
    });
    wrap.append(item);
  }
  return wrap;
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
    // Scene numbers in the left margin: the boxes go around them – with two lines to spare on each side (the
    // browser may wrap a full line the pagination counts as one, so the printed heading can sit a line lower).
    const blocked: [number, number][] = [];
    if (opts.sceneNumbers) {
      project.blocks.forEach((b, i) => {
        if (b.type === 'scene' && pag.blockPage[i] === p) blocked.push([(pag.blockLine?.[i] ?? 0) - 2, (pag.blockLine?.[i] ?? 0) + 3]);
      });
    }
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

export function printProject(project: Project, opts: PrintOptions, ctx: PrintContext) {
  const root = document.getElementById('print-root')!;
  root.replaceChildren();
  root.dataset.revisions = opts.revisions;

  let style = document.getElementById('page-style') as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement('style');
    style.id = 'page-style';
    document.head.appendChild(style);
  }
  style.textContent = `@page { size: ${project.pageSize === 'a4' ? 'A4' : 'letter'}; margin: 0; }`;

  const sides = ctx.sides;
  let appendix: HTMLElement | null = null;
  if (sides || opts.notes !== 'only') {
    const rs = project.revisions;
    const order = new Map(rs.list.map((r, i) => [r.id, i]));
    const current = rs.current;
    if (!sides && opts.titlePage && !opts.onlyRevised && hasTitlePage(project.meta)) root.appendChild(titlePage(project.meta));

    const geo = pageGeometry(project);
    const rules = pageRules(project);
    const pag = paginate(project.blocks, project.pageSize, geo, rules);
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
    /** Working notes to print in the margin (#341, D-165): index, page and line. */
    const margin: { i: number; page: number; line: number }[] = [];
    project.blocks.forEach((b, i) => {
      // A working note is never part of the text (D-165): in the margin on request, never in sides.
      if (b.type === 'note') {
        if (opts.inlineNotes && !sides && b.text.trim()) margin.push({ i, page: pag.blockPage[i], line: pag.blockLine?.[i] ?? 0 });
        return;
      }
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
    const shown = (page: (typeof pages)[number], i: number) => !(printed && !printed.has(i + 1)) && !(!sides && opts.onlyRevised && (!page.rev || (current && page.rev !== current)));
    // A page with no text printed (a script of notes only): its notes go to the appendix; a page left out on
    // purpose (only the revised pages) leaves its notes out too.
    if (margin.length) appendix = marginNotes(project, pag, pages, margin, opts, ctx, (p) => (!pages[p - 1] ? 'appendix' : shown(pages[p - 1], p - 1) ? 'margin' : 'skip'));
    pages.forEach((page, i) => {
      if (!shown(page, i)) return;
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

  if (appendix) root.appendChild(appendix);
  if (!sides && opts.notes !== 'only' && opts.sources) {
    const pag = paginate(project.blocks, project.pageSize, pageGeometry(project), pageRules(project));
    root.appendChild(sourcesPage(project, ctx.scenes, (i) => pag.blockPage[i] ?? 0));
  }
  if (!sides && opts.notes !== 'only' && opts.alts) {
    const pag = paginate(project.blocks, project.pageSize, pageGeometry(project), pageRules(project));
    root.appendChild(altsAppendix(project, ctx.scenes, (i) => pag.blockPage[i] ?? 0));
  }
  if (!sides && opts.notes !== 'hide') root.appendChild(notesSummary(project, ctx));

  const go = () => window.print();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(go, go);
  else go();
}
