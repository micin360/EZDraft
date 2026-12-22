/**
 * The password strength meter (D-183): zxcvbn-ts (MIT) with the common and the Czech dictionaries and Czech
 * advice, loaded only when a dialog that sets a password is opened (never at start-up). Computed on the
 * device – the password goes nowhere. A weak password may still be used (owner's decision 2026-12-22);
 * only the minimum length is enforced (Firebase's own minimum is 6).
 */

export const MIN_PASSWORD = 8;

export type Score = 0 | 1 | 2 | 3 | 4;

export interface Strength {
  score: Score;
  /** „velmi slabé“ … „silné“ */
  label: string;
  /** What to improve (Czech); '' = nothing to add. */
  advice: string;
}

export const SCORE_LABEL: readonly string[] = ['velmi slabé', 'slabé', 'průměrné', 'dobré', 'silné'];

/** Said when the dictionaries gave no advice of their own. */
const SCORE_ADVICE: readonly string[] = [
  'Takové heslo se dá snadno uhodnout – zvolte delší, třeba několik nesouvisejících slov.',
  'Heslo je slabé – přidejte další slova nebo znaky. Uložit ho můžete i tak.',
  'Delší heslo by bylo bezpečnější.',
  '',
  '',
];

/** Why the password can't be used; null = it can (only the length is a hard rule). */
export function lengthError(pw: string): string | null {
  return [...pw].length < MIN_PASSWORD ? `Heslo musí mít aspoň ${MIN_PASSWORD} znaků.` : null;
}

/** The meter's result from zxcvbn's (score + feedback). */
export function strengthOf(r: { score: number; feedback?: { warning?: string | null; suggestions?: readonly string[] } }): Strength {
  const score = Math.max(0, Math.min(4, Math.round(Number(r.score) || 0))) as Score;
  const own = (r.feedback?.warning || r.feedback?.suggestions?.[0] || '').trim();
  return { score, label: SCORE_LABEL[score], advice: score >= 3 ? '' : own || SCORE_ADVICE[score] };
}

type Checker = { check(pw: string, inputs?: string[]): { score: number; feedback: { warning: string | null; suggestions: string[] } } };
let checker: Promise<Checker> | null = null;

async function load(): Promise<Checker> {
  const [core, common, cs] = await Promise.all([import('@zxcvbn-ts/core'), import('@zxcvbn-ts/language-common'), import('@zxcvbn-ts/language-cs')]);
  const translations = {
    ...cs.translations,
    // The package's text of this one has an editing leftover in it (4.1.2).
    suggestions: { ...cs.translations.suggestions, capitalization: 'Velkým písmenem pište víc než jen první písmeno.' },
  };
  return new core.ZxcvbnFactory({
    translations,
    graphs: common.adjacencyGraphs,
    dictionary: { ...common.dictionary, ...cs.dictionary },
  });
}

/** The strength of `pw`; `inputs` = the account's e-mail and name (a password made of them is weak). */
export async function passwordStrength(pw: string, inputs: string[] = []): Promise<Strength> {
  checker ??= load().catch((e) => {
    checker = null; // tried again next time (e.g. the first start offline in the browser)
    throw e;
  });
  const z = await checker;
  const words = inputs.flatMap((s) => s.toLowerCase().split(/[\s@.]+/)).filter((w) => w.length > 2);
  return strengthOf(z.check(pw.slice(0, 256), words));
}
