import type { ConflictPlace } from './types';

/**
 * Where the user is writing (#695, D-248): the fields say what was typed and saved, and once the writing is over and a
 * collaborator wrote there too, the app says which version is there (sameplace.ts).
 */

/** A place counts as being written in for this long after the last letter. */
export const WRITING_MS = 2_000;

export const samePlace = (a: ConflictPlace | undefined, b: ConflictPlace | undefined): boolean => !!a && !!b && a.col === b.col && a.item === b.item && a.field === b.field;

let told: (place: ConflictPlace, value: string | undefined, was: string | undefined) => void = () => {};
/** Calls `f` with what was written: the place, the project's value there now and before the letter. */
export const onWrote = (f: typeof told): void => void (told = f);

/** `was` = the project's value before the letter; the same as `value` = a field saved only when it is left. */
export const wrote = (place: ConflictPlace, value?: string, was?: string): void => told(place, value, was);
