/**
 * A part of the app loaded at its first use could not be downloaded (#597): the web version offline, or a newer
 * version published meanwhile. The browsers' own texts are English and carry the address.
 */
const FAILED = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export const PART_NOT_LOADED =
  'Tuhle část aplikace se nepodařilo stáhnout. Připojte se k internetu a zkuste to znovu; když to nepomůže, uložte si práci a načtěte stránku znovu.';

export function partErrText(e: unknown): string | null {
  return e instanceof Error && FAILED.test(e.message) ? PART_NOT_LOADED : null;
}
