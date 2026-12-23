/**
 * The device's own spelling check (the WebView's – #506): the one place that says in which language it checks.
 *
 * The WebView checks every field with `spellcheck` on in ONE language, the device's (Windows WebView2: the
 * language of the app / the system's display language), whatever the field's `lang` says – a Czech check over
 * an English text marks right words as wrong and misses the wrong ones. The page cannot ask the WebView which
 * dictionaries it has; the language it reports first (`navigator.language`) is that language. The rest of the
 * list (`navigator.languages`) is no sign of a dictionary: Chromium adds languages such as en-US to it for web
 * pages (#506 – an English translation was checked in Czech). So a field is checked by the device only when
 * its language is that first one; otherwise its check is off. Used by the translation fields and by the
 * script when the app's own check (src/spell/dicts.ts) does not run there.
 */

/** A language tag's base, lower case: `en-GB` → `en`, `pt_BR` → `pt`; empty = none. */
export const baseLang = (l: string): string => l.trim().toLowerCase().split(/[-_]/)[0];

/** The language the device's spelling check works in (its base; empty = not known). */
export function deviceSpellLang(nav: { language?: string; languages?: readonly string[] } | undefined = typeof navigator !== 'undefined' ? navigator : undefined): string {
  return baseLang(nav?.language || nav?.languages?.[0] || '');
}

/** Whether the device's spelling check may check text in `lang` (the same base language as the device's). */
export function systemSpellcheck(lang: string, device: string = deviceSpellLang()): boolean {
  const l = baseLang(lang);
  return !!l && l === baseLang(device);
}
