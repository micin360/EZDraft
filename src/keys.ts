/**
 * The letter of a shortcut (Ctrl/⌘ + a letter, #195): the letter the keyboard's layout types on that key
 * (`e.key`) – the key labelled Z on a Czech QWERTZ keyboard is Ctrl+Z, as in the system's other apps (its
 * physical place, `e.code`, is the QWERTY Y). A layout without Latin letters (Russian, Greek …) types none:
 * the physical key then, as the system does. Lower case; '' = not a letter key. Digits and punctuation stay
 * by the physical key (`e.code`, D-081, D-088) – a Czech layout types „+ě š …“ on the number row.
 */
export function shortcutLetter(e: { readonly key?: string; readonly code: string }): string {
  const k = e.key ?? '';
  if (/^[a-z]$/i.test(k)) return k.toLowerCase();
  const m = /^Key([A-Z])$/.exec(e.code);
  return m ? m[1].toLowerCase() : '';
}
