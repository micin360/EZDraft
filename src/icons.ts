/**
 * Line icons of the app UI (issue #81): own 16×16 drawings, stroke = currentColor, so they follow the
 * text colour in every theme. No dependency, no emoji (emoji look different on every platform).
 *
 * In the markup: `data-icon="name"` puts the icon before the label, `data-icon-end="name"` after it;
 * an icon-only button has the class `icon-only` and keeps its `aria-label` (the icon is aria-hidden).
 */
const PATHS = {
  home: 'M2.5 7 8 2.5 13.5 7M4 6v7.5h3v-4h2v4h3V6',
  // The command palette's button (#302): a magnifier.
  search: 'M7 2.75a4.25 4.25 0 1 1 0 8.5 4.25 4.25 0 0 1 0-8.5ZM10.1 10.1l3.15 3.15',
  sidebar: 'M3.5 2.75h9c.7 0 1.25.55 1.25 1.25v8c0 .7-.55 1.25-1.25 1.25h-9c-.7 0-1.25-.55-1.25-1.25V4c0-.7.55-1.25 1.25-1.25ZM6.25 2.75v10.5',
  'chevron-down': 'M4.5 6.5 8 10l3.5-3.5',
  undo: 'M5.5 4 2.75 6.75 5.5 9.5M3 6.75h6.25a3.25 3.25 0 0 1 0 6.5H7',
  redo: 'M10.5 4l2.75 2.75L10.5 9.5M13 6.75H6.75a3.25 3.25 0 0 0 0 6.5H9',
  minus: 'M3.5 8h9',
  plus: 'M8 3.5v9M3.5 8h9',
  lock: 'M4 7.25h8c.4 0 .75.35.75.75v5c0 .4-.35.75-.75.75H4a.75.75 0 0 1-.75-.75V8c0-.4.35-.75.75-.75ZM5.5 7.25V5a2.5 2.5 0 0 1 5 0v2.25',
  unlock: 'M4 7.25h8c.4 0 .75.35.75.75v5c0 .4-.35.75-.75.75H4a.75.75 0 0 1-.75-.75V8c0-.4.35-.75.75-.75ZM5.5 7.25V5a2.5 2.5 0 0 1 4.9-.7',
  note: 'M3 3.25h10c.4 0 .75.35.75.75v6.5c0 .4-.35.75-.75.75H7l-3 2.5v-2.5H3a.75.75 0 0 1-.75-.75V4c0-.4.35-.75.75-.75Z',
  list: 'M6 4.5h7.5M6 8h7.5M6 11.5h7.5M2.75 4.5h.5M2.75 8h.5M2.75 11.5h.5',
  chart: 'M2.75 13.25h10.5M4.75 11V8M8 11V4.5M11.25 11V6.5',
  printer: 'M4.5 6V2.75h7V6M4.5 11.5H3.25a.75.75 0 0 1-.75-.75v-4c0-.4.35-.75.75-.75h9.5c.4 0 .75.35.75.75v4c0 .4-.35.75-.75.75H11.5M4.5 9.5h7v3.75h-7Z',
  x: 'M4 4l8 8M12 4l-8 8',
  /** Režim soustředění (#343): four corners of a frame. */
  focus: 'M2.75 6V2.75H6M10 2.75h3.25V6M13.25 10v3.25H10M6 13.25H2.75V10',
  trash: 'M3 4.5h10M5.75 4.5V3.25c0-.4.35-.75.75-.75h3c.4 0 .75.35.75.75V4.5M4.75 4.5l.55 8.1c0 .4.35.65.75.65h3.9c.4 0 .75-.25.75-.65l.55-8.1M6.5 7v4M9.5 7v4',
  // workspaces (issue #83)
  'file-text': 'M4 1.75h5.5l3 3v9.5H4ZM9.5 1.75v3h3M6 8h4.5M6 10.5h4.5',
  grid: 'M2.75 2.75h4.5v4.5h-4.5ZM8.75 2.75h4.5v4.5h-4.5ZM2.75 8.75h4.5v4.5h-4.5ZM8.75 8.75h4.5v4.5h-4.5Z',
  columns: 'M2.75 2.75h3v10.5h-3ZM6.5 2.75h3v6.5h-3ZM10.25 2.75h3v8.5h-3Z',
  book: 'M3 12V2.75h7.5c.7 0 1.25.55 1.25 1.25v9.25H4.25A1.25 1.25 0 0 1 3 12c0-.7.55-1.25 1.25-1.25h7.5',
  clapper: 'M2.75 6.25h10.5v7h-10.5ZM2.75 6.25 2.4 3.5l10-1.5.4 2.75M5.5 3.1l1.5 2.4M9 2.6l1.5 2.4',
  coins:
    'M8 2.75a5.25 5.25 0 1 0 0 10.5 5.25 5.25 0 1 0 0-10.5ZM9.75 6.25C9.4 5.6 8.8 5.25 8 5.25c-1 0-1.75.55-1.75 1.35 0 1.9 3.5.9 3.5 2.8 0 .8-.75 1.35-1.75 1.35-.8 0-1.4-.35-1.75-1M8 4.25v1M8 10.75v1',
  check: 'M3 8.25 6.5 11.75 13 4.75',
  // Formatting (#353): a highlighter and „clear formatting“ (a T crossed out).
  highlighter: 'M9.25 2.75l4 4-5.5 5.5h-4v-4ZM6.25 5.75l4 4M2.75 13.25h6',
  'clear-format': 'M3.25 3.25h7.5M7 3.25v9.5M10.25 10l3 3M13.25 10l-3 3',
  // A letter over a wavy line: spelling (#303).
  spell: 'M3.25 9.5 6 2.75 8.75 9.5M4.25 7.25h3.5M2.25 12.75c1-.9 2-.9 3 0s2 .9 3 0 2-.9 3 0 2 .9 2.5.4',
  export: 'M8 2.25v7.5M5 5.25 8 2.25l3 3M3 10.25v2.5a.75.75 0 0 0 .75.75h8.5a.75.75 0 0 0 .75-.75v-2.5',
  palette: 'M8 2.25a5.75 5.75 0 0 0 0 11.5c.9 0 1.25-.6 1.25-1.15 0-.75-.6-1-.6-1.6 0-.55.45-.95 1-.95h1.6a2.5 2.5 0 0 0 2.5-2.5c0-2.9-2.6-5.3-5.75-5.3ZM4.9 7.6h.1M6.6 4.9h.1M9.6 4.9h.1',
  // Quotation marks: the Rešerše workspace and citations (#284).
  quote: 'M3 11.75c1.6-.6 2.5-1.9 2.5-3.75V4.25H2.75V7.5H5.5M9.5 11.75c1.6-.6 2.5-1.9 2.5-3.75V4.25H9.25V7.5H12',
  // A picture (#359, D-177): a frame with a sun and a hill.
  image: 'M2.75 3.25h10.5c.4 0 .75.35.75.75v8c0 .4-.35.75-.75.75H2.75A.75.75 0 0 1 2 12V4c0-.4.35-.75.75-.75ZM2.5 11l3.5-3.5 2.5 2.5 1.75-1.75L13.5 11.5M10.25 6.25h.1',
  camera: 'M2.25 4.75h8c.4 0 .75.35.75.75v5c0 .4-.35.75-.75.75h-8a.75.75 0 0 1-.75-.75v-5c0-.4.35-.75.75-.75ZM11 7l3.25-1.75v5.5L11 9',
  // Paragraph alternates (#346): two opposite arrows – one version for another.
  swap: 'M2.75 5.5h10.5M10.5 2.75l2.75 2.75-2.75 2.75M13.25 10.5H2.75M5.5 7.75 2.75 10.5l2.75 2.75',
  // The stash (#355): a box with a lid – material put aside.
  archive: 'M2 3.25h12v2.5H2zM3 5.75v6.5c0 .4.35.75.75.75h8.5c.4 0 .75-.35.75-.75v-6.5M6.5 8.25h3',
  // The chat (#357): two speech bubbles; notifications: a bell.
  chat: 'M2.75 3.25h7.5c.4 0 .75.35.75.75v4.5c0 .4-.35.75-.75.75H6l-2.25 2v-2h-1a.75.75 0 0 1-.75-.75V4c0-.4.35-.75.75-.75ZM11 6.25h2.25c.4 0 .75.35.75.75v4.25c0 .4-.35.75-.75.75h-.75v1.75l-2-1.75H8.5c-.4 0-.75-.35-.75-.75v-1',
  bell: 'M4.25 11.25V7.5a3.75 3.75 0 0 1 7.5 0v3.75l1.25 1.25H3l1.25-1.25ZM6.75 13.25a1.25 1.25 0 0 0 2.5 0',
  // A footnote (#359, D-177): lines of text with a raised „1“ after the first.
  footnote: 'M2.75 5h6.5M2.75 8.5h10.5M2.75 12h10.5M11.25 3.25 12.5 2.5v3.75',
  // Two scripts side by side: the Překlad workspace (#360, D-181).
  translate: 'M2.25 3.75h6.5M5.5 2.25v1.5M3.75 3.75c.5 2 1.75 3.5 3.75 4.5M7.25 3.75c-.5 2-1.75 3.5-3.75 4.5M8.5 13.75l2.5-6 2.5 6M9.25 12h3.5',
} as const;

export type IconName = keyof typeof PATHS;
export const ICON_NAMES = Object.keys(PATHS) as IconName[];

export function isIconName(name: string): name is IconName {
  return Object.prototype.hasOwnProperty.call(PATHS, name);
}

/** The path data of an icon (exported for tests). */
export function iconPath(name: IconName): string {
  return PATHS[name];
}

const NS = 'http://www.w3.org/2000/svg';

export function icon(name: IconName): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'icon-svg');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.dataset.name = name;
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', PATHS[name]);
  p.setAttribute('fill', 'none');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.append(p);
  return svg;
}

/** Replaces the content of `el` with one icon (e.g. the lock state). */
export function setIcon(el: Element, name: IconName): void {
  if (el.firstElementChild instanceof SVGElement && (el.firstElementChild as SVGElement).dataset.name === name) return;
  el.replaceChildren(icon(name));
}

/** Puts the icons named by data-icon / data-icon-end into the elements under `root` (once each). */
export function applyIcons(root: ParentNode = document): void {
  for (const el of Array.from(root.querySelectorAll<HTMLElement>('[data-icon], [data-icon-end]'))) {
    if (el.dataset.iconDone) continue;
    el.dataset.iconDone = '1';
    const start = el.dataset.icon;
    const end = el.dataset.iconEnd;
    if (start && isIconName(start)) el.prepend(icon(start));
    if (end && isIconName(end)) el.append(icon(end));
  }
}
