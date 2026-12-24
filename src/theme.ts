/**
 * Colour theme of the app UI (issue #81). The preference is a device setting (D-067, `aidraft.theme`):
 * 'system' follows the operating system, 'light' / 'dark' override it. The CSS reads the `data-theme`
 * attribute on <html> (src/styles/tokens.css): no attribute = system. The script page and print keep
 * their fixed colours in every theme.
 */
import { getSetting, onSetting, type ThemePref } from './settings';

/** The value of `data-theme` for a preference; null = no attribute (follow the system). */
export function themeAttr(pref: ThemePref): 'light' | 'dark' | null {
  return pref === 'light' || pref === 'dark' ? pref : null;
}

/** The theme actually shown (for code that has to know it, e.g. a canvas drawing colours). */
export function resolveTheme(pref: ThemePref, systemDark: boolean): 'light' | 'dark' {
  return themeAttr(pref) ?? (systemDark ? 'dark' : 'light');
}

function apply(pref: ThemePref): void {
  const root = document.documentElement;
  const attr = themeAttr(pref);
  if (attr) root.dataset.theme = attr;
  else delete root.dataset.theme;
}

/**
 * Applies the stored theme now and on every later change (here or in another window). `tell`: who else has to know
 * the preference (the desktop app – its windows' colour before the page is there, D-214).
 */
export function initTheme(tell?: (pref: ThemePref) => void): void {
  const set = (pref: ThemePref) => {
    apply(pref);
    tell?.(pref);
  };
  set(getSetting('theme'));
  onSetting('theme', set);
}
