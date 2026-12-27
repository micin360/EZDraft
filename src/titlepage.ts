/**
 * Title page, intro pages, headers and footers (#344, D-168). The logic is here (no DOM except the page
 * builders at the end, used by print.ts and the dialog's preview – titlepageview.ts):
 *
 *  - the fields of the title page and the templates live in the project's `meta` as optional text fields
 *    (absent = empty; nothing is written until the writer uses them);
 *  - intro pages are one text, the pages separated by a line „===“ (a page break in Fountain), so a merge
 *    of two versions works on plain text;
 *  - header / footer templates (left / centre / right) with the placeholders {{pg}}, {{pages}}, {{title}},
 *    {{rev}}, {{draft}}, {{date}} – no template at all = the page number top right as before;
 *  - saving the dialog is one step of Zpět / Znovu: only the fields it changed, skipped when a collaborator
 *    changed one of them meanwhile (D-140).
 */
import type { PageSize, Project, TitleMeta } from './types';
import { lineStarts, lineWidth, linesPerPage, type Pagination } from './paginate';
import { formatDay } from './identity';
import { lastPageNumber, pageLabel } from './pagelock';
import { revisionLook } from './revpalette';

/** The fields of the title page, in the dialog's order. */
export const TITLE_FIELDS = ['title', 'subtitle', 'credit', 'author', 'source', 'draftDate', 'contact', 'contactR'] as const;
/** Header and footer templates: left, centre, right. */
export const HF_FIELDS = ['hdrL', 'hdrC', 'hdrR', 'ftrL', 'ftrC', 'ftrR'] as const;
/** Every field the dialog edits (hfFirst = „1“: header and footer on the script's first page too). */
export const EDIT_FIELDS = [...TITLE_FIELDS, 'intro', ...HF_FIELDS, 'hfFirst'] as const;
export type EditField = (typeof EDIT_FIELDS)[number];
/** Fields every project has (TitleMeta); the others are optional – an empty one is not stored. */
const BASE_FIELDS: ReadonlySet<string> = new Set(['title', 'credit', 'author', 'source', 'draftDate', 'contact']);

type Meta = TitleMeta & Record<string, string | undefined>;

/** The value of a field (absent = ''). */
export function metaField(m: TitleMeta, f: EditField): string {
  const v = (m as Meta)[f];
  return typeof v === 'string' ? v : '';
}

// ------------------------------------------------------------------ placeholders

/** The placeholders of the templates, with the labels of the dialog's buttons. */
export const PLACEHOLDERS: readonly { key: string; label: string }[] = [
  { key: 'pg', label: 'Číslo strany' },
  { key: 'pages', label: 'Počet stran' },
  { key: 'title', label: 'Název' },
  { key: 'rev', label: 'Revize' },
  { key: 'draft', label: 'Verze / datum' },
  { key: 'date', label: 'Datum tisku' },
];

export interface HfValues {
  pg: number;
  /** The page's label when the pages are locked (#345, „12A“); absent = its number. */
  label?: string;
  pages: number;
  title: string;
  /** The current revision's name („Modrá“), '' = none. */
  rev: string;
  /** The title page's „Verze / datum“. */
  draft: string;
  /** The date of printing. */
  date: string;
}

/**
 * What the placeholders stand for on each page (print and the dialog's preview, #726). With locked pages {{pg}} is
 * the page's label and {{pages}} the last page number; {{rev}} is the revision's name in the project's colour order
 * (#345, D-169). `meta` = as being written in the dialog.
 */
export function hfValuesOf(p: Project, pag: Pick<Pagination, 'labels' | 'pageCount'>, meta: TitleMeta = p.meta): (pg: number) => HfValues & { label: string } {
  const rs = p.revisions;
  const rev = revisionLook(rs, rs.list.find((r) => r.id === rs.current)).name;
  return (pg) => ({ pg, label: pageLabel(pag, pg), pages: lastPageNumber(pag), title: meta.title, rev, draft: meta.draftDate, date: formatDay(new Date().toISOString()) });
}

/** Fills the placeholders in; an unknown one stays as written. Only text – never markup. */
export function expandTemplate(t: string, v: HfValues): string {
  return t.replace(/\{\{\s*([a-zA-Z]+)\s*\}\}/g, (all, k: string) => {
    const key = k.toLowerCase();
    if (key === 'pg') return v.label ?? String(v.pg);
    if (key === 'pages') return String(v.pages);
    if (key === 'title' || key === 'rev' || key === 'draft' || key === 'date') return v[key];
    return all;
  });
}

/** The project has a header or footer template (otherwise the page number is printed as before). */
export function hasHeaderFooter(m: TitleMeta): boolean {
  return HF_FIELDS.some((f) => metaField(m, f).trim() !== '');
}

export interface HfLine {
  left: string;
  center: string;
  right: string;
}

/**
 * The header and footer of script page `v.pg` with the placeholders filled in; null = none on this page
 * (no templates, or the first page without „i na první straně“). One line each – line breaks become spaces.
 */
export function headerFooter(m: TitleMeta, v: HfValues): { header: HfLine; footer: HfLine } | null {
  if (!hasHeaderFooter(m)) return null;
  if (v.pg === 1 && metaField(m, 'hfFirst') !== '1') return null;
  const x = (f: EditField) => expandTemplate(metaField(m, f), v).replace(/\s*\n\s*/g, ' ').trim();
  return {
    header: { left: x('hdrL'), center: x('hdrC'), right: x('hdrR') },
    footer: { left: x('ftrL'), center: x('ftrC'), right: x('ftrR') },
  };
}

// ------------------------------------------------------------------ intro pages

/** A line that separates intro pages (as a page break in Fountain). */
const PAGE_SEP = /^={3,}[ \t]*$/;

/** The intro pages written (empty ones left out). */
export function introPages(text: string): string[] {
  const pages: string[][] = [[]];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (PAGE_SEP.test(line)) pages.push([]);
    else pages[pages.length - 1].push(line);
  }
  return pages.map((p) => p.join('\n').replace(/^\n+|\s+$/g, '')).filter((p) => p.trim() !== '');
}

/** Pages back to the stored text; a line „===“ inside a page would split it – it gets a leading space. */
export function joinIntro(pages: readonly string[]): string {
  return pages
    .map((p) => p.replace(/\r\n?/g, '\n').replace(/\s+$/, '').replace(/^(={3,})[ \t]*$/gm, ' $1'))
    .filter((p) => p.trim() !== '')
    .join('\n===\n');
}

export interface IntroLine {
  text: string;
  /** A line written as „>text<“ (Fountain): centred. */
  center: boolean;
}

/**
 * The intro pages as printed: every written page wrapped at the action's width; a page longer than a
 * sheet goes on over the next sheets (nothing is cut off).
 */
export function introLayout(text: string, size: PageSize): IntroLine[][] {
  const width = lineWidth('action');
  const lpp = linesPerPage(size);
  const out: IntroLine[][] = [];
  for (const page of introPages(text)) {
    let sheet: IntroLine[] = [];
    out.push(sheet);
    for (const raw of page.split('\n')) {
      const m = /^\s*>(.*)<\s*$/.exec(raw);
      const line = m ? m[1].trim() : raw;
      const starts = line ? lineStarts(line, width) : [0];
      starts.forEach((s, i) => {
        if (sheet.length >= lpp) out.push((sheet = []));
        sheet.push({ text: line.slice(s, starts[i + 1] ?? line.length).replace(/\s+$/, ''), center: !!m });
      });
    }
  }
  return out;
}

// ------------------------------------------------------------------ Zpět / Znovu

export type MetaValues = Partial<Record<EditField, string>>;

export interface MetaStep {
  /** The changed fields before and after ('' = empty / absent). */
  from: MetaValues;
  to: MetaValues;
  /** The page size, when it changed. */
  size?: { from: PageSize; to: PageSize };
}

/** The step from the project as it is to the values of the dialog; null = nothing changed. */
export function metaStep(p: Pick<Project, 'meta' | 'pageSize'>, next: MetaValues, size: PageSize = p.pageSize): MetaStep | null {
  const from: MetaValues = {};
  const to: MetaValues = {};
  for (const f of EDIT_FIELDS) {
    const v = next[f];
    if (v === undefined) continue;
    const cur = metaField(p.meta, f);
    if (cur !== v) {
      from[f] = cur;
      to[f] = v;
    }
  }
  const s: MetaStep = { from, to };
  if (size !== p.pageSize) s.size = { from: p.pageSize, to: size };
  return Object.keys(to).length || s.size ? s : null;
}

/**
 * Applies a step ('redo') or takes it back ('undo') – only when every field it changes is still as the
 * step found / left it (a collaborator changed one meanwhile = 'skipped', nothing changes – D-140).
 * Unknown fields of `meta` (a newer feature's) are always kept.
 */
export function applyMetaStep(p: Pick<Project, 'meta' | 'pageSize'>, s: MetaStep, dir: 'undo' | 'redo'): 'applied' | 'skipped' {
  const want = dir === 'redo' ? s.from : s.to;
  const set = dir === 'redo' ? s.to : s.from;
  for (const f of Object.keys(want) as EditField[]) if (metaField(p.meta, f) !== want[f]) return 'skipped';
  if (s.size && p.pageSize !== (dir === 'redo' ? s.size.from : s.size.to)) return 'skipped';
  const meta: Meta = { ...p.meta };
  for (const f of Object.keys(set) as EditField[]) {
    const v = set[f] ?? '';
    if (v === '' && !BASE_FIELDS.has(f)) delete meta[f];
    else meta[f] = v;
  }
  p.meta = meta;
  if (s.size) p.pageSize = dir === 'redo' ? s.size.to : s.size.from;
  return 'applied';
}

// ------------------------------------------------------------------ pages (DOM)

function div(cls: string, text?: string): HTMLDivElement {
  const d = document.createElement('div');
  d.className = cls;
  if (text !== undefined) d.textContent = text;
  return d;
}

/** The title page (class print-page for print; the preview uses the same content). */
export function titlePageEl(m: TitleMeta, cls = 'print-page screenplay title-page'): HTMLElement {
  const page = div(cls);
  const f = (k: EditField) => metaField(m, k);
  const center = div('tp-center');
  center.append(div('tp-title', f('title') || 'Bez názvu'));
  if (f('subtitle').trim()) center.append(div('tp-subtitle', f('subtitle')));
  if (f('credit').trim()) center.append(div('tp-credit', f('credit')));
  if (f('author').trim()) center.append(div('tp-author', f('author')));
  if (f('source').trim()) center.append(div('tp-source', f('source')));
  page.append(center);
  if (f('contact').trim()) page.append(div('tp-contact', f('contact')));
  if (f('contactR').trim() || f('draftDate').trim()) {
    const right = div('tp-right');
    if (f('contactR').trim()) right.append(div('tp-contact-r', f('contactR')));
    if (f('draftDate').trim()) right.append(div('tp-date', f('draftDate')));
    page.append(right);
  }
  return page;
}

/** The sheets of the intro pages (no page numbers, no header or footer). */
export function introPageEls(text: string, size: PageSize, cls = 'print-page screenplay intro-page'): HTMLElement[] {
  return introLayout(text, size).map((lines) => {
    const page = div(cls);
    const body = div('intro-body');
    for (const l of lines) body.append(div(l.center ? 'intro-line center' : 'intro-line', l.text));
    page.append(body);
    return page;
  });
}

/** Header and footer of a script page (absolutely placed in the top / bottom margin). */
export function headerFooterEls(hf: { header: HfLine; footer: HfLine }): HTMLElement[] {
  const row = (cls: string, l: HfLine) => {
    const r = div(`phf ${cls}`);
    r.append(div('phf-l', l.left), div('phf-c', l.center), div('phf-r', l.right));
    return r;
  };
  const out: HTMLElement[] = [];
  if (hf.header.left || hf.header.center || hf.header.right) out.push(row('phf-top', hf.header));
  if (hf.footer.left || hf.footer.center || hf.footer.right) out.push(row('phf-bottom', hf.footer));
  return out;
}
