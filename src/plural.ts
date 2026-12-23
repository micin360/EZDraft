/**
 * Czech plural forms (#485, #508): 1 / 2–4 / 0 and 5+. Pure, without imports – also for the file formats
 * (fdx.ts) that must not pull in the workspace modules.
 */

/** `n` and its form: „1 kartička“, „2 kartičky“, „5 kartiček“. */
export function plural(n: number, one: string, few: string, many: string): string {
  return `${n} ${pluralForm(n, one, few, many)}`;
}

/** Only the form that goes with `n` (the number written by the caller, e.g. „1 234 slov“). */
export function pluralForm(n: number, one: string, few: string, many: string): string {
  return n === 1 ? one : n >= 2 && n <= 4 ? few : many;
}
