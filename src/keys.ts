/**
 * The letter of a shortcut (Ctrl/⌘ + a letter, #195, D-134): the Latin letter the keyboard's layout types on
 * that key (`e.key`) – the key labelled Z on a Czech QWERTZ keyboard is Ctrl+Z, as in the system's other
 * apps (its physical place, `e.code`, is the QWERTY Y). A layout without Latin letters (Russian, Greek …)
 * types a letter of its own script: the physical key then, as the system does. Anything else – a symbol, a
 * Latin letter with a mark (AltGr: ż, ą), a dead key – is no letter ('' – never a shortcut by its place).
 * Lower case. Digits and punctuation stay by the physical key (`e.code`, D-081, D-088) – a Czech layout
 * types „+ ě š …“ on the number row. No `key` (tests' plain objects): the physical key.
 */
export function shortcutLetter(e: { readonly key?: string; readonly code: string }): string {
  const k = e.key;
  if (k !== undefined) {
    if (/^[a-z]$/i.test(k)) return k.toLowerCase();
    // One letter of another script (not Latin): the physical key. Everything else: no letter.
    if (!(k.length <= 2 && /^\p{L}$/u.test(k) && !/\p{Script=Latin}/u.test(k))) return '';
  }
  const m = /^Key([A-Z])$/.exec(e.code);
  return m ? m[1].toLowerCase() : '';
}
