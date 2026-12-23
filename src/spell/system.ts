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

/**
 * An element's `spellcheck` set to `on` – written only when it differs. Chromium takes a script's setting of it to
 * on (even to the value it has) as no user's action and stops the page's pending spelling check
 * (IdleSpellCheckController::RespondToChangedEnablement → Deactivate – the whole page's, not the element's): set on
 * every keystroke, the words typed were never underlined (#535 – the stash document); set while drawing a panel, it
 * stops the check of the field being typed into elsewhere.
 */
export function setSpellcheck(el: HTMLElement, on: boolean): void {
  if (el.spellcheck !== on) el.spellcheck = on;
}

/** An element's `lang` and its device spelling check by it (`setSpellcheck`): both written only when they differ. */
export function setSpellLang(el: HTMLElement, lang: string, device?: string): void {
  if (el.lang !== lang) el.lang = lang;
  setSpellcheck(el, systemSpellcheck(lang, device));
}
