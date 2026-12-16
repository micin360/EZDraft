/**
 * Accessible name of a button (WCAG 2.5.3 Label in Name, #130): a button with words says what is
 * written on it – voice control („click Vše“) finds it and a screen reader reads what is seen; the
 * longer explanation stays in `title` (tooltip, read as the description). Only a symbol-only button
 * (−, +, ?, ×, an empty one with an icon) is named by its explanation.
 *
 * Returns the aria-label to set, or null when the visible text itself is the name.
 */
const DECOR = /[▾▸▴◂▼▶▲◀]/gu;

export function buttonName(text: string, label?: string): string | null {
  const visible = text.replace(DECOR, '').replace(/\s+/g, ' ').trim();
  if (/[\p{L}\p{N}]/u.test(visible)) return visible === text.trim() ? null : visible;
  return label ?? null;
}
