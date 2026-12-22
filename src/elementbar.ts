/**
 * The element type buttons of the editor's context bar (#297, D-153): one button per type (Ctrl/⌘+1…9, 0 in
 * the tooltip), and when the bar is too narrow (a narrow window, an iPad) the last types fold into
 * „Další ▾“ – a menu with the same types and shortcuts – instead of scrolling out of sight (#291).
 */
import { ELEMENT_LABELS, ELEMENT_ORDER, type ElementType } from './types';
import { menuButton, showContextMenu } from './contextmenu';

/** The digit of a type: its place in ELEMENT_ORDER, the tenth (the working note, D-165) is 0. */
export const typeDigit = (t: ElementType): string => String((ELEMENT_ORDER.indexOf(t) + 1) % 10);
/** The shortcut of a type: Ctrl/⌘ + its digit. */
export const typeShortcut = (t: ElementType): string => `Ctrl/⌘+${typeDigit(t)}`;
/** What a type is for, where its name alone doesn't say (the tooltip). */
const TYPE_HINTS: Partial<Record<ElementType, string>> = {
  note: 'vlastní poznámka v textu scénáře – nepočítá se do stran a netiskne se (na okraj jen na přání); „[[“ na začátku prázdného odstavce. Komentář k označenému textu je ScriptNote.',
};

/**
 * From which button on the types fold into „Další ▾“ (pure, for the tests): `widths` of the buttons in
 * order, `more` the width of „Další ▾“, `excess` how far the bar overflows now (all buttons shown). Folds
 * from the end until the freed width minus „Další ▾“ covers the excess; `keep` buttons always stay.
 * Nothing to fold = `widths.length`.
 */
export function foldFrom(widths: readonly number[], more: number, excess: number, keep = 2): number {
  if (excess <= 0.5) return widths.length;
  let freed = -more;
  let i = widths.length;
  while (i > keep && freed < excess) freed += widths[--i];
  return i;
}

export interface ElementBar {
  /** Marks the type at the caret. */
  setCurrent(t: ElementType): void;
  /** Fits the buttons into the bar again (after a resize or other tools appearing). */
  fit(): void;
}

/** Builds the buttons into `group` (inside the scrolling context bar `bar`); `pick` sets a type at the caret. */
export function elementBar(group: HTMLElement, bar: HTMLElement, pick: (t: ElementType) => void, keepFocus: (el: HTMLElement) => void): ElementBar {
  let current: ElementType | null = null;
  const buttons = ELEMENT_ORDER.map((t) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn el-btn';
    b.dataset.type = t;
    b.textContent = ELEMENT_LABELS[t];
    b.setAttribute('aria-pressed', 'false');
    b.setAttribute('aria-label', `${ELEMENT_LABELS[t]} (${typeShortcut(t)})`);
    b.setAttribute('aria-keyshortcuts', `Control+${typeDigit(t)} Meta+${typeDigit(t)}`);
    b.title = `${ELEMENT_LABELS[t]} (${typeShortcut(t)})${TYPE_HINTS[t] ? ` – ${TYPE_HINTS[t]}` : ''}`;
    keepFocus(b);
    b.addEventListener('click', () => pick(t));
    return b;
  });
  const more = menuButton(document.createElement('button'));
  more.type = 'button';
  more.className = 'btn el-btn el-more';
  more.textContent = 'Další ▾';
  more.title = 'Další typy prvků';
  more.hidden = true;
  keepFocus(more);
  more.addEventListener('click', () => {
    const r = more.getBoundingClientRect();
    const folded = buttons.filter((b) => b.hidden).map((b) => b.dataset.type as ElementType);
    showContextMenu(
      r.left,
      r.bottom + 4,
      folded.map((t) => ({ label: (t === current ? '✓ ' : '') + ELEMENT_LABELS[t], hint: typeShortcut(t), action: () => pick(t) })),
      { opener: more, label: 'Další typy prvků' },
    );
  });
  group.replaceChildren(...buttons, more);

  const markMore = () => {
    const folded = buttons.some((b) => b.hidden && b.dataset.type === current);
    // Pressed while the type at the caret is folded in it (the label stays: its width was measured).
    more.setAttribute('aria-pressed', String(folded));
  };

  let fitting = false;
  const fit = () => {
    if (fitting || group.hidden || !group.isConnected || !group.offsetParent) return;
    fitting = true;
    try {
      for (const b of buttons) b.hidden = false;
      more.hidden = true;
      const excess = bar.scrollWidth - bar.clientWidth;
      if (excess <= 0.5) return;
      const widths = buttons.map((b) => b.getBoundingClientRect().width + 2); // + the group's gap
      more.hidden = false;
      const moreW = more.getBoundingClientRect().width + 2;
      const from = foldFrom(widths, moreW, excess);
      buttons.forEach((b, i) => (b.hidden = i >= from));
      more.hidden = from >= buttons.length;
    } finally {
      fitting = false;
      markMore();
    }
  };

  let raf = 0;
  const later = () => {
    if (!raf)
      raf = requestAnimationFrame(() => {
        raf = 0;
        fit();
      });
  };
  window.addEventListener('resize', later);
  // Other tools of the bar appearing or hiding change the room left; the buttons' own folding doesn't count.
  new MutationObserver((records) => {
    if (records.some((r) => r.target === group || !group.contains(r.target))) later();
  }).observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(later).observe(bar);
  // The read-only mode hides the buttons by a class of the body (revisions.css); the font changes widths.
  new MutationObserver(later).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  void document.fonts?.ready.then(later);
  later();

  return {
    setCurrent(t) {
      current = t;
      for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.type === t));
      markMore();
    },
    fit,
  };
}
