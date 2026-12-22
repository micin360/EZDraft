/**
 * Target page count and the fitted page layout (#281, D-148): the project's target, the search for the
 * smallest change of the vertical margins and line spacing (within LAYOUT_LIMITS) that meets it, the
 * steps of Zpět / Znovu and the words shown for them. Pure logic – the dialog is in pagetargetview.ts.
 */
import { blockHeights, paginateLines, linesPerPage, STANDARD_RULES, type PageRules } from './paginate';
import {
  cleanPageLayout,
  isStandardGeometry,
  LAYOUT_LIMITS,
  LPI_STEP,
  MARGIN_STEP,
  STANDARD_GEOMETRY,
  type Block,
  type PageGeometry,
  type PageLayout,
  type PageSize,
  type Project,
} from './types';

// ------------------------------------------------------------------ fitting

/** The grid of a limit: lo, lo + step … hi (rounded to the stored precision). */
function grid([lo, hi]: readonly [number, number], step: number): number[] {
  const out: number[] = [];
  for (let i = 0; lo + i * step <= hi + 1e-9; i++) out.push(Math.round((lo + i * step) * 10000) / 10000);
  return out;
}

/**
 * How far a geometry is from the standard: the bottom margin is changed first, then the line spacing,
 * then the top margin (D-148) – each step of the latter ones costs more.
 */
export function layoutCost(g: PageGeometry): number {
  return (
    (Math.abs(g.bottom - STANDARD_GEOMETRY.bottom) / MARGIN_STEP) * 1 +
    (Math.abs(g.lpi - STANDARD_GEOMETRY.lpi) / LPI_STEP) * 1.5 +
    (Math.abs(g.top - STANDARD_GEOMETRY.top) / MARGIN_STEP) * 2
  );
}

/** For every number of lines per page reachable within the limits: the cheapest geometry giving it. */
export function geometriesByLines(size: PageSize): Map<number, PageGeometry> {
  const best = new Map<number, { g: PageGeometry; cost: number }>();
  for (const top of grid(LAYOUT_LIMITS.top, MARGIN_STEP))
    for (const bottom of grid(LAYOUT_LIMITS.bottom, MARGIN_STEP))
      for (const lpi of grid(LAYOUT_LIMITS.lpi, LPI_STEP)) {
        const g = { top, bottom, lpi };
        const lines = linesPerPage(size, g);
        const cost = layoutCost(g);
        const cur = best.get(lines);
        if (!cur || cost < cur.cost - 1e-9) best.set(lines, { g, cost });
      }
  // The standard's own number of lines is always the standard itself (cost 0).
  best.set(linesPerPage(size), { g: { ...STANDARD_GEOMETRY }, cost: 0 });
  return new Map([...best].map(([k, v]) => [k, v.g]));
}

export interface FitResult {
  /** The geometry to use (the standard = no change needed or none possible). */
  geometry: PageGeometry;
  /** Pages with it. */
  pages: number;
  /** The target is met exactly. */
  reached: boolean;
}

/**
 * The smallest change (D-148) that gives `target` pages – shorter or longer. Not reachable within the
 * limits: the geometry coming closest (the least change among equally close ones).
 */
export function fitLayout(blocks: Block[], size: PageSize, target: number, rules: PageRules = STANDARD_RULES): FitResult {
  const heights = blockHeights(blocks, rules);
  let best: { g: PageGeometry; pages: number; off: number; cost: number } | null = null;
  for (const [lines, g] of geometriesByLines(size)) {
    const pages = paginateLines(blocks, lines, heights, rules).pageCount;
    const off = Math.abs(pages - target);
    const cost = layoutCost(g);
    if (!best || off < best.off || (off === best.off && cost < best.cost - 1e-9)) best = { g, pages, off, cost };
  }
  const b = best!;
  return { geometry: { ...b.g }, pages: b.pages, reached: b.off === 0 };
}

// ------------------------------------------------------------------ steps (Zpět / Znovu)

export type LayoutField = 'target' | 'top' | 'bottom' | 'lpi' | 'std' | 'width' | 'breakAnywhere' | 'splitDual';
type Fields = Partial<Record<LayoutField, number | true | undefined>>;

/** A change of the page layout: the fields it changes, from what to what (D-140: only those are checked). */
export interface LayoutStep {
  from: Fields;
  to: Fields;
}

const FIELDS: LayoutField[] = ['target', 'top', 'bottom', 'lpi', 'std', 'width', 'breakAnywhere', 'splitDual'];

/** The layout's fields as they are (the standard geometry when the project has none). */
export function layoutFields(p: Pick<Project, 'pageLayout'>): Required<Pick<PageLayout, 'top' | 'bottom' | 'lpi'>> & Pick<PageLayout, 'target' | 'std' | 'width' | 'breakAnywhere' | 'splitDual'> {
  const l = p.pageLayout;
  return { ...STANDARD_GEOMETRY, ...(l ?? {}) };
}

/** The step from the layout now to `next` (only the fields `next` names); nothing changes = null. */
export function layoutStep(p: Pick<Project, 'pageLayout'>, next: Fields): LayoutStep | null {
  const cur = layoutFields(p) as Fields;
  const from: Fields = {};
  const to: Fields = {};
  for (const k of FIELDS) {
    if (!(k in next)) continue;
    if (cur[k] === next[k]) continue;
    from[k] = cur[k];
    to[k] = next[k];
  }
  return Object.keys(to).length || Object.keys(from).length ? { from, to } : null;
}

/**
 * Applies a step ('redo') or takes it back ('undo'): only when every field it changes is still as the
 * step left it (a collaborator changed one meanwhile = 'skipped', nothing changes – D-140).
 */
export function applyLayoutStep(p: Pick<Project, 'pageLayout'>, s: LayoutStep, dir: 'undo' | 'redo'): 'applied' | 'skipped' {
  const want = dir === 'redo' ? s.from : s.to;
  const set = dir === 'redo' ? s.to : s.from;
  const cur = layoutFields(p) as Fields;
  for (const k of Object.keys(want) as LayoutField[]) if (cur[k] !== want[k]) return 'skipped';
  const next: Record<string, unknown> = { ...cur };
  for (const k of Object.keys(set) as LayoutField[]) {
    if (set[k] === undefined) delete next[k];
    else next[k] = set[k];
  }
  const clean = cleanPageLayout(next);
  if (clean) p.pageLayout = clean;
  else delete p.pageLayout;
  return 'applied';
}

/** Sets (a number) or clears (null) the target. */
export const targetStep = (p: Pick<Project, 'pageLayout'>, target: number | null) => layoutStep(p, { target: target ?? undefined });
/** Uses a fitted geometry. */
export const geometryStep = (p: Pick<Project, 'pageLayout'>, g: PageGeometry) => layoutStep(p, { top: g.top, bottom: g.bottom, lpi: g.lpi });
/** Back to the standard geometry (the target stays). */
export const resetStep = (p: Pick<Project, 'pageLayout'>) => geometryStep(p, STANDARD_GEOMETRY);
/** „Zachovat standard“ (true) or let the app fit the layout (false). */
export const keepStandardStep = (p: Pick<Project, 'pageLayout'>, keep: boolean) => layoutStep(p, { std: keep ? true : undefined });

/** The width preset (#298): Modern = full-width lines of 61 characters, Standard = 60. */
export const widthStep = (p: Pick<Project, 'pageLayout'>, width: 60 | 61) => layoutStep(p, { width: width === 61 ? 61 : undefined });
/** Paragraphs and speeches break between any lines (true) or only at the end of a sentence (#298). */
export const breakStep = (p: Pick<Project, 'pageLayout'>, anywhere: boolean) => layoutStep(p, { breakAnywhere: anywhere ? true : undefined });
/** A dual dialogue may break across pages (true) or is kept whole (#350, D-170). */
export const dualSplitStep = (p: Pick<Project, 'pageLayout'>, split: boolean) => layoutStep(p, { splitDual: split ? true : undefined });

/** The project keeps the standard layout (Nastavení, D-148). */
export const keepsStandard = (p: Pick<Project, 'pageLayout'>): boolean => p.pageLayout?.std === true;
/** The project has a fitted geometry stored (used unless it keeps the standard). */
export const hasFitted = (p: Pick<Project, 'pageLayout'>): boolean => !!p.pageLayout && !isStandardGeometry(p.pageLayout);

// ------------------------------------------------------------------ words

const num = (x: number, digits = 2) => x.toLocaleString('cs-CZ', { maximumFractionDigits: digits });
const inch = (x: number) => `${num(x, 4)}″`;

/** „dolní okraj 0,75″, řádkování 6,2 ř./palec“ – only what differs from the standard; standard = „standardní“. */
export function describeGeometry(g: PageGeometry): string {
  const parts: string[] = [];
  if (g.top !== STANDARD_GEOMETRY.top) parts.push(`horní okraj ${inch(g.top)}`);
  if (g.bottom !== STANDARD_GEOMETRY.bottom) parts.push(`dolní okraj ${inch(g.bottom)}`);
  if (g.lpi !== STANDARD_GEOMETRY.lpi) parts.push(`řádkování ${num(g.lpi)} ř./palec`);
  return parts.length ? parts.join(', ') : 'standardní (okraje 1″, 6 ř./palec)';
}

/** Czech plural of „strana“. */
export function pagesWord(n: number): string {
  return n === 1 ? 'strana' : n >= 2 && n <= 4 ? 'strany' : 'stran';
}

/** How the pages now compare with the target: „cíl splněn“ / „o 4 strany víc“ / „o 2 strany méně“. */
export function targetDiff(pages: number, target: number): string {
  if (pages === target) return 'cíl splněn';
  const d = Math.abs(pages - target);
  return `o ${d} ${pagesWord(d)} ${pages > target ? 'víc' : 'méně'}`;
}

/** What the fitting did, for the status message. */
export function fitMessage(r: FitResult, target: number): string {
  if (r.reached && isStandardGeometry(r.geometry)) return `Cíl ${target} ${pagesWord(target)} je splněn se standardním rozvržením.`;
  if (r.reached) return `Rozvržení přizpůsobeno na ${target} ${pagesWord(target)}: ${describeGeometry(r.geometry)}. Vrátíte ho přes Zpět (Ctrl+Z) nebo Obnovit standard.`;
  return `Cíl ${target} ${pagesWord(target)} v bezpečných mezích splnit nejde – nejblíž je ${r.pages} ${pagesWord(r.pages)} (${describeGeometry(r.geometry)}).`;
}

// ------------------------------------------------------------------ rendering

/** The geometry as CSS variables of the paper (editor) / a printed page; none = the standard (from tokens.css). */
export function setGeometryVars(el: HTMLElement, g: PageGeometry | undefined) {
  if (!g) {
    el.style.removeProperty('--line');
    el.style.removeProperty('--mt');
    el.style.removeProperty('--mb');
    return;
  }
  el.style.setProperty('--line', `calc(1in / ${g.lpi})`);
  el.style.setProperty('--mt', `${g.top}in`);
  el.style.setProperty('--mb', `${g.bottom}in`);
}
