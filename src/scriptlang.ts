/**
 * Language of the script (#303): a project setting kept in the title page metadata as `meta.lang` – the
 * existing section, whose unknown text keys every version keeps (normalizeMeta), so no format change and
 * no write level. Absent or unknown = Czech. Read only through scriptLang(): spelling, the editor's `lang`
 * attribute, typography (#299) and later the (MORE) / (CONT'D) texts of the pagination.
 */
import type { Project, TitleMeta } from './types';

export type ScriptLang = 'cs' | 'en';

/** The languages offered, in the order of the choice (BCP 47 tags = the `lang` attribute). */
export const SCRIPT_LANGS: readonly { id: ScriptLang; label: string }[] = [
  { id: 'cs', label: 'čeština' },
  { id: 'en', label: 'angličtina' },
];

export const DEFAULT_SCRIPT_LANG: ScriptLang = 'cs';

export function isScriptLang(v: unknown): v is ScriptLang {
  return SCRIPT_LANGS.some((l) => l.id === v);
}

/** The script's language (absent / unknown = Czech). */
export function scriptLang(p: Pick<Project, 'meta'>): ScriptLang {
  const v = (p.meta as { lang?: unknown }).lang;
  return isScriptLang(v) ? v : DEFAULT_SCRIPT_LANG;
}

/** Sets the language (stored even when it is the default); true when the stored value changed. */
export function setScriptLang(p: Pick<Project, 'meta'>, lang: ScriptLang): boolean {
  if ((p.meta as { lang?: unknown }).lang === lang) return false;
  p.meta = { ...p.meta, lang } as TitleMeta;
  return true;
}

export function scriptLangLabel(lang: ScriptLang): string {
  return SCRIPT_LANGS.find((l) => l.id === lang)?.label ?? lang;
}
