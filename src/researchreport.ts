/**
 * Export of the research (#284, D-149): the PDF of the Rešerše (notes with their quotations and links, then
 * the list of sources in the project's style), the list of sources as text, and the „Zdroje“ page of the
 * script's PDF (where each source is cited – scene and page – and the list). Nothing is inserted into the
 * script's pages: their layout stays as it is.
 *
 * The data parts are pure (`citationRows`, `bibliographyText`); the PDF parts build DOM for printpages.
 */
import type { Project } from './types';
import type { SceneInfo } from './scenes';
import { anchorCite, citedRefs, citeOf, citeStyleOf, lettersOf, linkLabel, noteKindLabel, refById, researchOf } from './research';
import { isLive, textLinks } from './notelinks';
import { contentStart, noteLines, noteSpans, replace, type NoteDoc } from './notedoc';
import { runNodes } from './formatdom';
import { sliceSpans, wholeRuns, type Span } from './textmarks';
import { bibliography, bibliographyTitle, plain, type Run } from './citations';
import { CITE_STYLES } from './types';
import type { PageDoc } from './printpages';
import { textCiteCounts } from './textrefs';

/** One citation of the script as listed on the „Zdroje“ page. */
export interface CitationRow {
  /** „Sc. 12“ (or '' before the first scene). */
  scene: string;
  /** Page of the script (0 = unknown). */
  page: number;
  /** The cited words of the script. */
  text: string;
  /** The citation in the style: „(Novák, 2020, s. 12)“. */
  cite: string;
}

/**
 * The script's citations in its order (only those still anchored), with their scene and page. `pageOf`
 * gives the page of an element (the pagination of the PDF – the same as the editor's).
 */
export function citationRows(p: Pick<Project, 'research' | 'blocks'>, scenes: readonly SceneInfo[], pageOf: (blockIndex: number) => number): CitationRow[] {
  const r = researchOf(p);
  const letters = lettersOf(p);
  const order = new Map(p.blocks.map((b, i) => [b.id, i]));
  const rows: (CitationRow & { i: number; s: number })[] = [];
  for (const c of r.cites) {
    const i = order.get(c.blockId);
    const ref = refById(p, c.ref);
    if (i === undefined || !ref) continue;
    const at = anchorCite(p.blocks[i].text, c);
    if (!at) continue;
    let scene = '';
    for (const s of scenes) if (s.start <= i) scene = `Sc. ${s.label}`;
    rows.push({ scene, page: pageOf(i), text: p.blocks[i].text.slice(at.start, at.end), cite: citeOf(p, ref, c.locator, letters), i, s: at.start });
  }
  return rows.sort((a, b) => a.i - b.i || a.s - b.s).map(({ i: _i, s: _s, ...x }) => x);
}

/**
 * The list of sources (all, or only those cited – in the script and, given the cards and the Bible, in their
 * texts: #286, D-194) as text in the project's style.
 */
export function bibliographyText(p: Pick<Project, 'research' | 'blocks'> & Partial<Pick<Project, 'beatBoard' | 'bible'>>, onlyCited = false): string {
  const style = citeStyleOf(p);
  let refs = onlyCited ? citedRefs(p) : researchOf(p).refs;
  if (onlyCited && p.beatBoard && p.bible) {
    const inText = textCiteCounts({ beatBoard: p.beatBoard, bible: p.bible });
    const have = new Set(refs.map((r) => r.id));
    refs = [...refs, ...researchOf(p).refs.filter((r) => inText.has(r.id) && !have.has(r.id))];
  }
  const title = bibliographyTitle(style);
  return `${title}\n${'='.repeat(title.length)}\n\n${bibliography(refs, style, lettersOf(p)).map((x) => plain(x)).join('\n\n')}\n`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
const runs = (r: readonly Run[]): Node[] => r.map((x) => (x.i ? el('i', '', x.t) : document.createTextNode(x.t)));

/** A note's text without the brackets of its links (`[[Petr]]` → `Petr`, D-176) – its formatting moved along. */
export function withoutBrackets(text: string, spans: readonly Span[] | undefined): NoteDoc {
  let d: NoteDoc = { text, spans: noteSpans(spans, text.length) };
  for (const l of textLinks(text).reverse()) {
    d = replace(d, l.end - 2, l.end, '');
    d = replace(d, l.start, l.start + 2, '');
  }
  return d;
}

/**
 * A note's text as it is printed (#352 part B): headings, list items with bullets, checklist items with their
 * boxes, pictures, bold / italic / underline; links as their names. `image`: a picture by its address.
 */
export function noteBody(text: string, fm: readonly Span[] | undefined, image: (h: string) => string | undefined): HTMLElement {
  const d = withoutBrackets(text, fm);
  const box = el('div', 'rr-text');
  for (const l of noteLines(d.text)) {
    if (l.kind === 'img') {
      const fig = el('figure', 'rr-fig');
      const src = image(l.img!);
      if (src) {
        const img = el('img');
        img.src = src;
        img.alt = l.alt || 'Obrázek';
        fig.append(img);
      } else fig.append(el('div', 'rr-missing', '[obrázek chybí]'));
      if (l.alt) fig.append(el('figcaption', '', l.alt));
      box.append(fig);
      continue;
    }
    const row = el('div', `rr-line rr-${l.kind}`);
    if (l.kind === 'ul') row.append(el('span', 'rr-mark', '•'));
    if (l.kind === 'todo' || l.kind === 'done') row.append(el('span', 'rr-mark', l.kind === 'done' ? '☑' : '☐'));
    const c = contentStart(l);
    const own = d.text.slice(c, l.end);
    if (own) row.append(...runNodes(wholeRuns(own, sliceSpans(d.spans, c, l.end))));
    else row.append(document.createElement('br'));
    box.append(row);
  }
  return box;
}

/** The PDF of the Rešerše: notes (title, text, quotation with its citation, links), then the sources. */
export function researchDocs(p: Project, scenes: readonly SceneInfo[], image: (h: string) => string | undefined = (h) => p.scriptImages?.[h]): PageDoc[] {
  const letters = lettersOf(p);
  const r = researchOf(p);
  // Templates are not notes of the research (D-176): never in its PDF.
  const notes = r.notes.filter(isLive);
  const style = citeStyleOf(p);
  const title = p.meta.title || 'Bez názvu';
  const first = el('header', 'sr-head');
  const top = el('div', 'sr-head-top');
  const left = el('div');
  left.append(el('div', 'sr-project', title), el('div', 'sr-kind', 'Rešerše – poznámky a zdroje'));
  top.append(left);
  const facts = el('div', 'sr-facts');
  for (const [k, v] of [
    ['Poznámek', String(notes.length)],
    ['Zdrojů', String(r.refs.length)],
    ['Styl', CITE_STYLES.find((s) => s.id === style)?.label ?? ''],
  ]) {
    const x = el('div', 'sr-fact');
    x.append(el('span', 'sr-fact-k', k), el('span', 'sr-fact-v', v));
    facts.append(x);
  }
  first.append(top, facts);
  const cont = () => {
    const c = el('header', 'sr-head sr-head-cont');
    c.append(el('span', 'sr-project', title), el('span', '', 'Rešerše – pokračování'));
    return c;
  };
  const blocks: HTMLElement[] = [];
  if (notes.length) blocks.push(el('h3', 'sr-sec-title', 'Poznámky'));
  for (const n of notes) {
    const box = el('div', 'rr-note');
    const head = el('div', 'rr-title', n.title || 'Bez názvu');
    head.append(' ', el('span', 'rr-kind', `· ${noteKindLabel(n)}`));
    box.append(head);
    if (n.quote) {
      const q = el('blockquote', 'rr-quote', `„${n.quote}“`);
      const ref = n.ref ? refById(p, n.ref) : undefined;
      if (ref) q.append(' ', el('span', 'rr-cite', citeOf(p, ref, n.page, letters)));
      box.append(q);
    }
    // `[[Název]]` printed as the name (D-176); formatted as in the editor (#352 part B). The first line stays with
    // the title, every next one is a block of its own – a long note (pictures) goes on to the next page.
    let last = box;
    if (n.text) {
      const body = noteBody(n.text, n.fm, image);
      // The lines after the first move into blocks of their own (out of the body).
      const rows = Array.from(body.children);
      box.append(body);
      blocks.push(box);
      for (const row of rows.slice(1)) {
        last = el('div', 'rr-text rr-note-cont');
        last.append(row);
        blocks.push(last);
      }
    } else blocks.push(box);
    const links = n.links.map((l) => linkLabel(p, l, scenes)).filter((x): x is string => !!x);
    if (links.length) last.append(el('div', 'rr-links', `Propojeno: ${links.join(' · ')}`));
    last.classList.add('rr-note-end');
  }
  if (r.refs.length) {
    blocks.push(el('h3', 'sr-sec-title', bibliographyTitle(style)));
    for (const entry of bibliography(r.refs, style, letters)) {
      const x = el('p', 'rr-bib');
      x.append(...runs(entry));
      blocks.push(x);
    }
  }
  return [{ first, cont, blocks }];
}

/**
 * The „Zdroje“ page at the end of the script's PDF: where each source is cited, then the list of the cited sources.
 * `labelOf`: a page's label (locked pages „12A“, #345); default its number.
 */
export function sourcesPage(p: Project, scenes: readonly SceneInfo[], pageOf: (blockIndex: number) => number, labelOf: (page: number) => string = String): HTMLElement {
  const style = citeStyleOf(p);
  const wrap = el('div', 'print-notes print-sources');
  wrap.append(el('div', 'pn-title', `Zdroje – ${p.meta.title || 'scénář'}`));
  const rows = citationRows(p, scenes, pageOf);
  if (!rows.length) {
    wrap.append(el('div', 'pn-empty', 'Ve scénáři nejsou žádné citace.'));
    return wrap;
  }
  wrap.append(el('div', 'pn-scene', 'Citace ve scénáři'));
  for (const r of rows) {
    const item = el('div', 'pn-item');
    item.append(el('div', 'pn-head', [r.scene, r.page ? `s. ${labelOf(r.page)}` : ''].filter(Boolean).join(' · ')), el('div', 'pn-quote', `„${r.text}“ ${r.cite}`));
    wrap.append(item);
  }
  wrap.append(el('div', 'pn-scene', bibliographyTitle(style)));
  for (const entry of bibliography(citedRefs(p), style, lettersOf(p))) {
    const x = el('div', 'pn-text rr-bib');
    x.append(...runs(entry));
    wrap.append(x);
  }
  return wrap;
}
