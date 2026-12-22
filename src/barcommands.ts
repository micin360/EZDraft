/**
 * The buttons of a workspace's own bar (Beat Board, Bible, Natáčení, Rozpočet, Záběry, Rešerše – drawn by
 * their modules into the context bar, D-088) as palette commands (#302): what is visible and enabled there
 * is offered, named as the button is, with the shortcut its tooltip gives. Running one clicks the button,
 * so it does exactly what the button does.
 */
import { labelKey, type Command } from './commands';

/** The shortcut a tooltip or a name gives in parentheses: „Nová poznámka (Ctrl+Enter)“ → „Ctrl+Enter“. */
export function keysFromText(text: string): string | undefined {
  const re = /\(([^()]*)\)/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    // Key combinations only, to the end („Ctrl+Enter“, „Alt+↑ / Alt+↓“, „F2“), possibly after a word
    // („Zvýraznit postavy: Ctrl+Shift+H“); anything after them („F8: další“) is no shortcut of the button.
    const k = KEYS_AT_END.exec(m[1].trim());
    if (k) return k[1].trim();
  }
  return undefined;
}
const COMBO = String.raw`(?:(?:Ctrl\/⌘|Ctrl|Alt|Shift|⌘)(?:\+[^\s+/]+)+|F\d{1,2})`;
const KEYS_AT_END = new RegExp(String.raw`(?:^|[\s:])(${COMBO}(?:\s*\/\s*${COMBO})*)$`, 'u');

/** A button's name for the palette: its words, else its accessible name; without the „(keys)“ and ▾. */
export function buttonLabel(text: string, aria: string | null, title: string | null): string {
  const clean = (s: string) => s.replace(/[▾▸]/gu, '').replace(/\s*\([^()]*\)\s*$/u, '').replace(/\s+/g, ' ').trim();
  const t = clean(text);
  if (/[\p{L}]{2,}/u.test(t)) return t;
  return clean(aria ?? '') || clean(title ?? '') || t;
}

/** Shown on screen: not inside [hidden] and laid out (display: none somewhere above gives no boxes). */
export function laidOut(el: Element): boolean {
  return !el.closest('[hidden]') && el.getClientRects().length > 0;
}

/** The visible, enabled buttons in `root` as commands of `group`. */
export function barCommands(root: ParentNode | null, group: string, idPrefix: string, visible: (el: Element) => boolean = laidOut): Command[] {
  if (!root) return [];
  const out: Command[] = [];
  for (const b of Array.from(root.querySelectorAll<HTMLButtonElement>('button'))) {
    if (b.disabled || b.getAttribute('aria-disabled') === 'true' || !visible(b)) continue;
    const label = buttonLabel(b.textContent ?? '', b.getAttribute('aria-label'), b.getAttribute('title'));
    if (!label) continue;
    const keys = keysFromText(b.getAttribute('title') ?? '') ?? keysFromText(b.getAttribute('aria-label') ?? '');
    const id = `${idPrefix}/${labelKey(label)}`;
    out.push({ id, label, group, keys, run: () => b.click() });
  }
  return out;
}
