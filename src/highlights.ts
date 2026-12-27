/**
 * Marks drawn over the script's text without touching it (CSS Custom Highlight): the spelling, revisions, notes,
 * citations, conflicts, the breakdown and the find bar.
 *
 * A bare `::highlight(name)` rule belongs to every element of the page: the browser worked out over twenty more
 * styles for each of them, several times as long as for the element itself (#773). So the rules name only the
 * paragraphs with a mark in them (`HL_IN`) – which are those, is kept here with the marks.
 */

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};

/** The class of a paragraph with a mark in it. */
const HAS_HL = 'has-hl';
/** Where a mark's rule belongs: `${HL_IN}::highlight(name) { … }` (the stylesheets write the same). */
export const HL_IN = `:is(.${HAS_HL}, .${HAS_HL} *)`;

/** The browser can draw them. */
export const canHighlight = (): boolean => !!registry();

/** The paragraphs of each mark. */
const inside = new Map<string, Set<Element>>();

function keep(name: string, now: Set<Element>) {
  const was = inside.get(name);
  if (now.size) inside.set(name, now);
  else inside.delete(name);
  for (const el of now) if (!el.classList.contains(HAS_HL)) el.classList.add(HAS_HL);
  if (!was) return;
  const all = [...inside.values()];
  for (const el of was) if (!all.some((s) => s.has(el))) el.classList.remove(HAS_HL);
}

/** Draws the mark over these ranges, instead of those it had. */
export function setHighlight(name: string, ranges: readonly Range[], priority = 0): void {
  const reg = registry();
  if (!reg || !HL) return;
  const hl = new HL(...ranges);
  if (priority) hl.priority = priority;
  reg.set(name, hl);
  const els = new Set<Element>();
  for (const r of ranges) {
    const n = r.startContainer;
    const at = n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
    const el = at?.closest('.el') ?? at;
    if (el) els.add(el);
  }
  keep(name, els);
}

/** The mark is drawn nowhere. */
export function dropHighlight(name: string): void {
  registry()?.delete(name);
  keep(name, new Set());
}
