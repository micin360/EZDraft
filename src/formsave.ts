import { placeValue } from './conflicts';
import { clashed } from './livefield';
import { mergeTyped } from './local/mergetext';
import type { ConflictPlace, Project } from './types';
import { wrote } from './writingplace';

/**
 * Forms that write into the project only once confirmed (Uložit, OK, a bubble closed – #688, D-243). What the user
 * changed there meets the project as it is at that moment; `base` = what the form got from the project.
 *
 * `text`: both sides' words ('marks': a citation in them whole), the same place changed differently = the user's,
 * `other` = theirs. Else a short value
 * (a name, a number, a header): the last save holds whole, `other` = theirs written over.
 */
export function savedOver(base: string, mine: string, theirs: string, text: boolean | 'marks' = false): { value: string; other?: string } {
  if (theirs === base || theirs === mine) return { value: mine };
  if (mine === base) return { value: theirs };
  if (!text) return { value: mine, other: theirs };
  const m = mergeTyped(base, mine, theirs, text === 'marks');
  return m.other === undefined ? { value: m.text } : { value: m.text, other: m.other };
}

/** The other version among the conflicts and said (`kept` is in the project already); a place the list can't show = only said. */
export function tellOver(p: Project, place: ConflictPlace, kept: string, other: string): void {
  const now = placeValue(p, place); // (as the project keeps it: spaces, a number)
  clashed({ place: now === undefined ? undefined : place, kept: now ?? kept, other });
}

/**
 * A form saved these places at once: written in there now, as in a field saved while typing – a collaborator who saved
 * the same place at that moment is told too (#695). Call it before saving, the result after it.
 */
export function savedNow(p: () => Project, places: readonly ConflictPlace[]): () => void {
  const was = places.map((x) => placeValue(p(), x));
  return () =>
    places.forEach((x, i) => {
      const now = placeValue(p(), x);
      if (now !== was[i]) wrote(x, now, was[i]);
    });
}

/** A list (names in the script): additions of both, what either side took away is gone. */
export function savedList(base: readonly string[], mine: readonly string[], theirs: readonly string[]): string[] {
  const out = mine.filter((x) => theirs.includes(x) || !base.includes(x));
  return [...out, ...theirs.filter((x) => !base.includes(x) && !out.includes(x))];
}
