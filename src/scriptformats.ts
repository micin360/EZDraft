/**
 * Format templates of the script (#356, D-178): preset layouts of the elements – Film US (Letter), Film EU
 * (A4), a stage play in the international layout and in the layout of a Czech theatre manuscript. A template
 * sets, for every element type, its indent and width (inches from the 1.5" left margin), the blank lines before
 * it, its alignment, capitals and bold / italic / underline. Only presets: no own element types, no editing.
 *
 * Pure (no DOM): the table, the template of a project, the CSS of the templates (from the same table – one
 * source), the step of Zpět / Znovu that chooses a template. The pagination (paginate.ts) reads the geometry
 * through `PageRules.format`; the paper (paper.css) and print draw a film by the stylesheet, any other
 * template by `formatCss` on `[data-format]` (pagerules.ts setRulesVars).
 *
 * The films differ only by their paper (Film US = Letter, Film EU = A4), so a film is stored as no template
 * at all: every project made before keeps its look and its pages. Any other template is `pageLayout.format`.
 */
import { cleanPageLayout, STORED_FORMATS, type ElementType, type PageLayout, type PageSize, type Project, type StoredFormat } from './types';

export type FormatId = 'us' | 'eu' | StoredFormat;

export interface ElementStyle {
  /** Inches from the left margin (1.5"). */
  indent: number;
  /** Inches of the column. */
  width: number;
  /** Blank lines before the element (when not first on a page). */
  space: number;
  align: 'left' | 'center' | 'right';
  caps: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
}

export interface FormatSpec {
  id: FormatId;
  /** The name in the menu, the palette and Nastavení. */
  name: string;
  /** One sentence on what it looks like. */
  hint: string;
  /** The paper it sets (the films); none = the paper stays as it is. */
  paper?: PageSize;
  el: Readonly<Record<ElementType, Readonly<ElementStyle>>>;
}

const s = (indent: number, width: number, space: number, more: Partial<ElementStyle> = {}): ElementStyle => ({
  indent,
  width,
  space,
  align: 'left',
  caps: false,
  bold: false,
  italic: false,
  underline: false,
  ...more,
});

/**
 * A film (Hollywood standard, Courier 12 pt = 10 characters per inch): what the editor always showed. Must
 * match styles/paper.css (tests/paper-test.ts). A working note and an image paragraph look the same in every
 * template (they are not script text of a format).
 */
const FILM: Record<ElementType, ElementStyle> = {
  scene: s(0, 6, 1, { caps: true, bold: true }),
  action: s(0, 6, 1),
  character: s(2.2, 3.8, 1, { caps: true }),
  parenthetical: s(1.6, 2.4, 0),
  dialogue: s(1.0, 3.5, 0),
  transition: s(0, 6, 1, { caps: true, align: 'right' }),
  shot: s(0, 6, 1, { caps: true }),
  general: s(0, 6, 1),
  act: s(0, 6, 1, { caps: true, align: 'center', underline: true }),
  note: s(0, 6, 1),
  image: s(0, 6, 1, { align: 'center' }),
};

/**
 * A stage play, international layout: the character's name on its own line in the middle, the speech over the
 * whole width, stage directions indented in italics, two blank lines before a scene.
 */
const PLAY: Record<ElementType, ElementStyle> = {
  ...FILM,
  // Two blank lines before a scene: a new scene of a play stands apart.
  scene: s(0, 6, 2, { caps: true, bold: true, underline: true, align: 'center' }),
  action: s(2.0, 4.0, 1, { italic: true }),
  character: s(0, 6, 1, { caps: true, align: 'center' }),
  parenthetical: s(1.5, 3.0, 0, { italic: true }),
  dialogue: s(0, 6, 0),
  act: s(0, 6, 1, { caps: true, bold: true, underline: true, align: 'center' }),
};

/**
 * A stage play as a Czech theatre manuscript: the name on the left in capitals, the speech indented under it,
 * parentheticals (in their brackets) and stage directions in italics.
 */
const PLAY_CZ: Record<ElementType, ElementStyle> = {
  ...FILM,
  action: s(1.0, 5.0, 1, { italic: true }),
  character: s(0, 6, 1, { caps: true }),
  parenthetical: s(1.0, 5.0, 0, { italic: true }),
  dialogue: s(1.0, 5.0, 0),
};

/** The templates in the order of the menu. More can be added here (an id in STORED_FORMATS, a row below). */
export const FORMATS: readonly FormatSpec[] = [
  { id: 'us', name: 'Film US (Letter)', hint: 'Hollywoodský standard na papíru US Letter.', paper: 'letter', el: FILM },
  { id: 'eu', name: 'Film EU (A4)', hint: 'Filmová úprava na papíru A4.', paper: 'a4', el: FILM },
  { id: 'play', name: 'Divadelní hra (mezinárodní)', hint: 'Jméno postavy uprostřed, replika přes celou šířku, scénické poznámky odsazené kurzívou.', el: PLAY },
  { id: 'playcz', name: 'Divadelní hra (český rukopis)', hint: 'Jméno vlevo velkými, replika odsazená pod ním, poznámky kurzívou.', el: PLAY_CZ },
];

const byId = new Map(FORMATS.map((f) => [f.id, f]));
export const formatSpec = (id: FormatId): FormatSpec => byId.get(id) ?? FORMATS[0];

/** The film tables (paginate.ts GEOMETRY / SPACE_BEFORE). */
export const FILM_STYLE: Readonly<Record<ElementType, Readonly<ElementStyle>>> = FILM;

/** The style of an element in a stored template (none = a film). */
export function elementStyle(t: ElementType, format?: StoredFormat): Readonly<ElementStyle> {
  const f = format ? byId.get(format) : undefined;
  return (f?.el ?? FILM)[t] ?? FILM.action;
}

/** The template of a project: its stored one, else a film by its paper. Read through the validation. */
export function formatOf(p: Pick<Project, 'pageLayout' | 'pageSize'>): FormatId {
  return cleanPageLayout(p.pageLayout)?.format ?? (p.pageSize === 'letter' ? 'us' : 'eu');
}

/** The template the menu's „Obnovit výchozí šablonu“ returns to: the film of the project's paper. */
export const defaultFormat = (p: Pick<Project, 'pageSize'>): FormatId => (p.pageSize === 'letter' ? 'us' : 'eu');

// ------------------------------------------------------------------ CSS

/** The element types a template lays out (a working note and an image look the same in all of them). */
const STYLED: ElementType[] = ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'transition', 'shot', 'general', 'act'];

const inch = (n: number) => `${Math.round(n * 1000) / 1000}in`;
const full = (e: ElementStyle) => e.indent === 0 && e.width === 6;

/**
 * The CSS of the stored templates, on `[data-format='…']` (the paper wrap, a printed page). Only custom
 * properties for the geometry (paper.css reads --indent / --w / --sb), so a page break, a dual dialogue
 * (#350: its columns keep their own geometry, D-170) or the first element of a page keep their rules; the
 * look (alignment, capitals, bold, italic, underline) everywhere. --cue-x / --cue-w / --cue-align place the
 * repeated cue and „(MORE)“ of a speech broken across pages, --cue-tint the end of a cue's colour (D-147).
 */
export function formatCss(): string {
  const out: string[] = [];
  for (const id of STORED_FORMATS) {
    const f = byId.get(id);
    if (!f) continue;
    const root = `[data-format='${id}']`;
    const cue = f.el.character;
    const dlg = f.el.dialogue;
    const cueW = full(cue) ? 'var(--full-w, 6in)' : inch(cue.width);
    out.push(`${root} { --cue-x: ${inch(1.5 + cue.indent)}; --cue-w: ${cueW}; --cue-align: ${cue.align}; --cue-tint: ${inch(Math.max(dlg.indent + dlg.width, cue.indent + cue.width) - cue.indent)}; }`);
    for (const t of STYLED) {
      const e = f.el[t];
      // The geometry and the alignment: not in a dual dialogue's columns (they keep theirs, D-170).
      out.push(`${root} .el[data-type='${t}']:not([data-dual]) { --indent: ${inch(e.indent)}; --w: ${full(e) ? 'var(--full-w, 6in)' : inch(e.width)}; --sb: ${e.space}; text-align: ${e.align}; }`);
      out.push(
        `${root} .el[data-type='${t}'] { text-transform: ${e.caps ? 'uppercase' : 'none'}; font-weight: ${e.bold ? 700 : 400}; font-style: ${e.italic ? 'italic' : 'normal'}; text-decoration: ${e.underline ? 'underline' : 'none'}; }`,
      );
      // Underlined and starting a page: the page number floats, so it is not underlined too (paper.css).
      if (e.underline) out.push(`${root} .el[data-type='${t}'][data-break]::before { float: left; }`);
    }
    // The other scenes on the pages of Sides stay crossed out (print.css .sides-cut).
    out.push(`${root} .sides-cut .el { text-decoration: line-through; }`);
  }
  return out.join('\n');
}

// ------------------------------------------------------------------ the step (Zpět / Znovu)

/** Choosing a template: its stored field and the paper, from what to what (D-140: only these are checked). */
export interface FormatStep {
  format: { from: StoredFormat | undefined; to: StoredFormat | undefined };
  size?: { from: PageSize; to: PageSize };
}

/** The step to template `id` (a film sets its paper; a play keeps the paper); nothing changes = null. */
export function formatStep(p: Pick<Project, 'pageLayout' | 'pageSize'>, id: FormatId): FormatStep | null {
  const spec = formatSpec(id);
  const from = cleanPageLayout(p.pageLayout)?.format;
  const to = spec.paper ? undefined : (spec.id as StoredFormat);
  const step: FormatStep = { format: { from, to } };
  if (spec.paper && spec.paper !== p.pageSize) step.size = { from: p.pageSize, to: spec.paper };
  return from === to && !step.size ? null : step;
}

/**
 * Applies a step ('redo') or takes it back ('undo'): only when the template and the paper are still as the
 * step left them (a collaborator changed one meanwhile = 'skipped', nothing changes – D-140).
 */
export function applyFormatStep(p: Pick<Project, 'pageLayout' | 'pageSize'>, st: FormatStep, dir: 'undo' | 'redo'): 'applied' | 'skipped' {
  const want = dir === 'redo' ? 'from' : 'to';
  const set = dir === 'redo' ? 'to' : 'from';
  if (cleanPageLayout(p.pageLayout)?.format !== st.format[want]) return 'skipped';
  if (st.size && p.pageSize !== st.size[want]) return 'skipped';
  const next: Partial<PageLayout> = { ...(cleanPageLayout(p.pageLayout) ?? {}) };
  if (st.format[set]) next.format = st.format[set];
  else delete next.format;
  const clean = cleanPageLayout(next);
  if (clean) p.pageLayout = clean;
  else delete p.pageLayout;
  if (st.size) p.pageSize = st.size[set];
  return 'applied';
}

/** Locked pages (#345, D-169): a template changes every page, so it can't be chosen while they are locked. */
export const FORMAT_LOCKED_MSG = 'Strany jsou zamčené – šablonu změníte po odemčení stran.';
