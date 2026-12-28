import type { ConflictPlace } from './types';

/**
 * Where the user is writing right now (#695, D-248): the last places typed into and the project's value there after the
 * last letter. While a place is being written in, a collaborator's version of it never takes the place of the user's
 * own (cloud/overwrites.ts); once both are done, the app says which version is there (sameplace.ts).
 */
export interface Written {
  place: ConflictPlace;
  /** When the last letter came (Unix ms). */
  at: number;
  /** When this writing began: no pause as long as `WRITING_MS` since. */
  since: number;
  /** The place's value then, as a record has it; undefined = not known. */
  value?: string;
}

/** A place counts as being written in for this long after the last letter. */
export const WRITING_MS = 2_000;
/** Places kept at most. */
const PLACES_MAX = 50;

export const samePlace = (a: ConflictPlace | undefined, b: ConflictPlace | undefined): boolean => !!a && !!b && a.col === b.col && a.item === b.item && a.field === b.field;

let last: Written[] = [];
let told: (place: ConflictPlace, value: string | undefined, was: string | undefined) => void = () => {};
/** Calls `f` with what was written: the place, the project's value there now and before the letter. */
export const onWrote = (f: typeof told): void => void (told = f);

/** `was` = the project's value before the letter; the same as `value` = a field saved only when it is left. */
export function wrote(place: ConflictPlace, value?: string, was?: string, at = Date.now()): void {
  const had = writtenAt(place);
  last = [{ place, at, since: had && at - had.at < WRITING_MS ? had.since : at, ...(value === undefined ? {} : { value }) }, ...last.filter((x) => !samePlace(x.place, place))].slice(0, PLACES_MAX);
  told(place, value, was);
}

/** What was last written at a place in this window. */
export const writtenAt = (place: ConflictPlace): Written | undefined => last.find((x) => samePlace(x.place, place));

/** The place being written in now. */
export const writingNow = (now = Date.now()): Written | undefined => (last[0] && now - last[0].at < WRITING_MS ? last[0] : undefined);

let over: (record: string) => boolean = () => false;
/** Calls `f` to ask whether the writing a record is about is over (sameplace.ts). */
export const onWritingOver = (f: typeof over): void => void (over = f);
/** Whether the writing a record is about is over (#782): what is written there now is another one. */
export const writingOver = (record: string): boolean => over(record);

let knew: (record: string, place: ConflictPlace, text: string) => boolean = () => false;
/** Calls `f` to ask whether both who wrote the two texts of a record had seen `text` there (cloud/overwrites.ts). */
export const onKnew = (f: typeof knew): void => void (knew = f);
/** Whether both of them wrote over `text` of this device knowing it (#800): false = not known for certain. */
export const bothKnew = (record: string, place: ConflictPlace, text: string): boolean => knew(record, place, text);

/** Another project: nothing was written in it yet. */
export const forgetWritten = (): void => void (last = []);
