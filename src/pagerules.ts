/**
 * Industry-standard pagination (#298): the page rules of a project in the UI – the width preset (Standard
 * 60 / Modern 61 characters on a full-width line) as CSS variables of the paper and the printed pages, the
 * words for the settings and the menu, and the one-time message that page counts may have changed. The
 * pagination itself is in paginate.ts, the steps of Zpět / Znovu in pagelayout.ts (widthStep, breakStep).
 */
import { writeStyle } from './domwrite';
import type { PageRules, Pagination } from './paginate';
import { getSetting, setSetting } from './settings';
import { formatCss } from './scriptformats';

/**
 * The width preset as a CSS variable (paper.css `--full-w`); Standard = none (6in from the stylesheet). The
 * format template (#356, D-178) as `data-format` – its CSS (scriptformats.ts formatCss) is added to the page once.
 */
export function setRulesVars(el: HTMLElement, rules: PageRules) {
  writeStyle(el, '--full-w', rules.width === 61 ? '6.1in' : null);
  if (rules.format) {
    addFormatCss(el.ownerDocument);
    if (el.dataset.format !== rules.format) el.dataset.format = rules.format;
  } else if (el.dataset.format !== undefined) delete el.dataset.format;
}

function addFormatCss(doc: Document) {
  if (doc.getElementById('format-templates')) return;
  const style = doc.createElement('style');
  style.id = 'format-templates';
  style.textContent = formatCss();
  doc.head.append(style);
}

/** The width presets: value, name, hint (Nastavení, Soubor › Stránky). */
export const WIDTHS: [60 | 61, string, string][] = [
  [60, 'Standard – 60 znaků', 'Řádek akce, záhlaví scény a přechodu má 60 znaků (6″ Courier 12 pt) – průmyslový standard.'],
  [61, 'Modern – 61 znaků', 'Řádek akce, záhlaví scény a přechodu má 61 znaků; dialog a postava se nemění.'],
];

/** The break rules: value (anywhere), name, hint. */
export const BREAKS: [boolean, string, string][] = [
  [false, 'Jen na konci věty', 'Akce, obecný text a dialog se přes stranu dělí jen mezi větami (aspoň 2 řádky na každé straně); dlouhá replika dostane (MORE) a (CONT’D).'],
  [true, 'Kdekoli mezi řádky', 'Akce, obecný text a dialog se dělí mezi kterýmikoli dvěma řádky – strany jsou plnější.'],
];

/** A dual dialogue across pages (#350, D-170): value (split), name, hint. */
export const DUAL_SPLITS: [boolean, string, string][] = [
  [false, 'Nedělit', 'Dvojitý dialog zůstane celý na jedné straně – když se nevejde, přejde celý na další.'],
  [true, 'Dělit s (MORE) a (CONT’D)', 'Dvojitý dialog se může rozdělit přes stranu: každý sloupec zvlášť, dole (MORE), nahoře jméno s (CONT’D).'],
];

/** The rules in words for the status / dialog: „Standard 60 · jen na konci věty“. */
export function describeRules(r: PageRules): string {
  return `${r.width === 61 ? 'Modern 61' : 'Standard 60'} znaků · ${r.anywhere ? 'dělení kdekoli mezi řádky' : 'dělení jen na konci věty'}`;
}

export const PAGINATION_NOTICE =
  'Stránkování teď odpovídá průmyslovému standardu: dlouhá replika se přes stranu dělí s (MORE) a (CONT’D), akce mezi větami. ' +
  'Počty stran se proto mohly změnit – zkontrolujte cílový počet stran a Sides. Pravidla najdete v Soubor › Nastavení › Stránky.';

/**
 * Whether to tell the one-time message now (and remember it is told): on this device once, the first time a
 * project opens whose pages break inside a block (only then the new pagination differs visibly).
 */
export function paginationNoticeDue(pag: Pick<Pagination, 'splits'> | null): boolean {
  if (!pag || !pag.splits.size || getSetting('paginationNotice') === 'seen') return false;
  setSetting('paginationNotice', 'seen');
  return true;
}
