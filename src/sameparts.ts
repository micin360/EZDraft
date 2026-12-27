/**
 * A view drawn again keeps in the page what would be drawn the same (#725, D-257). Building the new drawing of a
 * whole shooting schedule takes a few milliseconds; the browser's work on it (the style and the layout of thousands
 * of new elements) takes ten times as long. So the new drawing is always made whole and compared with what is in the
 * page: an item that says exactly the same stays, only the others are replaced – never the other way round.
 */

/** What an item of a view is known by; a field or a button is looked for in its item. */
const ITEMS = ['row', 'day', 'shot', 'note', 'ref', 'cat', 'id', 'block'] as const;

export const itemKey = (el: Element): string => {
  const d = (el as HTMLElement).dataset ?? {};
  const k = ITEMS.find((x) => d[x]);
  return k ? `${el.tagName}|${k}|${d[k]}|${d.pane ?? ''}` : '';
};

/** What an element's handlers hold and its page doesn't say. */
const sources = new WeakMap<Element, string>();

/** The data `el` was drawn from, when its handlers hold more of them than it shows: other data = another element. */
export function drawnFrom<T extends Element>(el: T, data: unknown): T {
  sources.set(el, JSON.stringify(data));
  return el;
}

type Field = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
const isField = (el: Element): el is Field => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;

/**
 * Whether `now` (just drawn) would show and do the same as `was` (in the page): the same HTML, the same text, choice
 * and tick of every field – these are not in the HTML – and the same data under the handlers.
 */
export function sameDrawing(was: Element, now: Element): boolean {
  if (!was.isEqualNode(now)) return false;
  const [a, b] = [was, now].map((x) => [x, ...x.querySelectorAll('*')]);
  return (
    a.length === b.length &&
    a.every((x, i) => {
      const y = b[i];
      if (sources.get(x) !== sources.get(y)) return false;
      if (!isField(x) || !isField(y)) return true;
      // (A date half written: its value is '' as that of an empty one.)
      if (x.validity?.badInput) return false;
      return x.value === y.value && x.disabled === y.disabled && (x as HTMLInputElement).checked === (y as HTMLInputElement).checked;
    })
  );
}

const partKey = (el: Element): string => itemKey(el) || `${el.tagName}|${el.className}|${(el as HTMLElement).dataset?.scene ?? ''}`;

/** The attributes of `from` on `el`. */
export function takeAttributes(el: Element, from: Element): void {
  for (const n of el.getAttributeNames()) if (!from.hasAttribute(n)) el.removeAttribute(n);
  for (const n of from.getAttributeNames()) if (el.getAttribute(n) !== from.getAttribute(n)) el.setAttribute(n, from.getAttribute(n)!);
}

/**
 * `parent` gets the children `fresh`. One that is drawn the same stays; of one that isn't, matching `parts` (a selector
 * of what only holds other things: a list, a table, a day – nothing with a handler of its own), the same is done with
 * its children. `stay` = the child holding the focus: never moved, in the place of its `model` of the new drawing.
 */
export function arrange(parent: Element, fresh: readonly Node[], parts: string, stay?: { el: Element; model: Node }): void {
  const pool = new Map<string, Element[]>();
  for (const x of parent.children) {
    if (x === stay?.el) continue;
    const k = partKey(x);
    const list = pool.get(k);
    if (list) list.push(x);
    else pool.set(k, [x]);
  }
  const kept = (n: Node): Node => {
    if (n === stay?.model) return stay.el;
    const was = n instanceof Element ? pool.get(partKey(n))?.shift() : undefined;
    if (!was) return n;
    const now = n as Element;
    if (sameDrawing(was, now)) return was;
    if (!was.matches(parts) || !now.matches(parts)) return n;
    takeAttributes(was, now);
    arrange(was, [...now.childNodes], parts);
    return was;
  };
  const want = fresh.map(kept);
  const there = new Set(want);
  for (const x of [...parent.childNodes]) if (!there.has(x)) x.remove();
  let at: Node | null = parent.firstChild;
  for (const w of want) {
    // (The one with the focus is never moved: what is still before it goes after it as its turn comes.)
    if (w === stay?.el) at = w;
    // One that went further down: it is moved itself, not all those it was before.
    else if (at && at !== stay?.el && at !== w && at.nextSibling === w) at = w;
    if (w === at) at = at.nextSibling;
    else parent.insertBefore(w, at);
  }
}
