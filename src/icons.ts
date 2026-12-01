/**
 * Line icons of the app UI (issue #81): own 16×16 drawings, stroke = currentColor, so they follow the
 * text colour in every theme. No dependency, no emoji (emoji look different on every platform).
 *
 * In the markup: `data-icon="name"` puts the icon before the label, `data-icon-end="name"` after it;
 * an icon-only button has the class `icon-only` and keeps its `aria-label` (the icon is aria-hidden).
 */
const PATHS = {
  home: 'M2.5 7 8 2.5 13.5 7M4 6v7.5h3v-4h2v4h3V6',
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
