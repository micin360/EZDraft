import { CLASH_MSG, CLASH_OTHER_MSG, CLASH_THEIRS_MSG, keepOverwritten, placeValue } from './conflicts';
import { writtenOn } from './local/mergetext';
import type { ConflictPlace, MergeConflict, Project } from './types';
import { samePlace, WRITING_MS, type Written } from './writingplace';

/**
 * Two people wrote at the same place at once (#695, D-248): said once, when the writing is over – which version is in
 * the field now, by what is really there. The record follows what its own writer added after it, so that the other
 * version can be used from the list for as long as the field has the text the record shows.
 */
export interface SamePlaceHost {
  project(): Project;
  /** What was last written at a place in this window (`writingplace.ts`). */
  written(place: ConflictPlace): Written | undefined;
  /** The project's records changed here. */
  changed(): void;
  say(text: string): void;
  now(): number;
  /** Calls `f` later; returns what cancels it. */
  later(f: () => void, ms: number): () => void;
}

/** The writing is over: no letter and no new record for this long (longer than a place counts as being written in). */
const QUIET_MS = WRITING_MS + 500;
/** A record at a place written in this long ago is still about that writing; nor is it said again sooner. */
const RECENT_MS = 60_000;

const keyOf = (p: ConflictPlace) => JSON.stringify([p.col, p.item, p.field]);
const isValue = (c: MergeConflict) => c.kind === 'value' && !!c.place;

export class SamePlace {
  /** Records seen already. */
  private known = new Set<string>();
  private writing = new Map<string, { place: ConflictPlace; ids: Set<string>; at: number; cancel: () => void }>();
  private said = new Map<string, { at: number; text: string }>();

  constructor(private host: SamePlaceHost) {}

  /** Another project is open: what it has is nothing new. */
  reset(): void {
    for (const w of this.writing.values()) w.cancel();
    this.writing.clear();
    this.said.clear();
    this.known = new Set(this.host.project().mergeConflicts?.map((c) => c.id));
  }

  /** The records may have changed (a collaborator's edit shown, a field of this window saved: `here` = its place). */
  look(here?: ConflictPlace): void {
    for (const c of this.host.project().mergeConflicts ?? []) {
      if (this.known.has(c.id)) continue;
      this.known.add(c.id);
      if (c.state !== 'open' || !isValue(c)) continue;
      const w = this.host.written(c.place!);
      const own = w && this.host.now() - w.at < RECENT_MS;
      if (!own && !samePlace(here, c.place)) continue;
      const key = keyOf(c.place!);
      const x = this.writing.get(key) ?? { place: c.place!, ids: new Set<string>(), at: 0, cancel: () => {} };
      this.writing.set(key, x);
      x.ids.add(c.id);
      x.at = this.host.now();
      // (Saved at once – a form, a field left: nothing more is coming.)
      if (own) this.wait(key);
      else this.over(key);
    }
  }

  private wait(key: string): void {
    const x = this.writing.get(key)!;
    x.cancel();
    const last = Math.max(x.at, this.host.written(x.place)?.at ?? 0);
    const left = last + QUIET_MS - this.host.now();
    x.cancel = this.host.later(() => (this.host.now() - Math.max(x.at, this.host.written(x.place)?.at ?? 0) >= QUIET_MS ? this.over(key) : this.wait(key)), Math.max(0, left));
  }

  private over(key: string): void {
    const { place, ids } = this.writing.get(key)!;
    this.writing.delete(key);
    const p = this.host.project();
    const now = placeValue(p, place);
    const recs = (p.mergeConflicts ?? []).filter((c) => ids.has(c.id) && c.state === 'open' && c.kept !== undefined && c.other !== undefined);
    if (now === undefined || !recs.length) return;
    const mine = this.host.written(place)?.value;
    let c = recs.find((x) => x.kept === now) ?? recs.find((x) => x.other === now) ?? recs[recs.length - 1];
    if (mine === now && c.kept !== now && c.other !== now) {
      // Written on after the record, by this window only: the record has the text that stays.
      const on = recs.find((x) => writtenOn(x.kept!, now));
      if (on && keepOverwritten(p, place, now, on.other!, { kept: on.kept!, other: on.other! })) {
        for (const x of p.mergeConflicts ?? []) this.known.add(x.id);
        c = p.mergeConflicts!.find((x) => x.state === 'open' && samePlace(x.place, place) && x.kept === now && x.other === on.other) ?? c;
        this.host.changed();
      }
    }
    const rest = c.kept === now ? c.other! : c.kept!;
    // (An earlier or a later form of the user's text is theirs too.)
    const own = (t: string) => writtenOn(mine!, t) === 'whole' || writtenOn(t, mine!) === 'whole';
    const text = mine === undefined || now === mine ? CLASH_MSG : rest === mine ? CLASH_THEIRS_MSG : own(now) === own(rest) ? CLASH_OTHER_MSG : own(now) ? CLASH_MSG : CLASH_THEIRS_MSG;
    const had = this.said.get(key);
    if (had && had.text === text && this.host.now() - had.at < RECENT_MS) return;
    this.said.set(key, { at: this.host.now(), text });
    this.host.say(text);
  }
}
