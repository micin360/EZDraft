import { CLASH_MSG, CLASH_OTHER_MSG, CLASH_THEIRS_MSG, keepOverwritten, placeValue, valueHash } from './conflicts';
import { isTextPlace } from './local/merge';
import { writtenOn } from './local/mergetext';
import { CONFLICT_LIMITS, type ConflictPlace, type MergeConflict, type Project } from './types';
import { samePlace, WRITING_MS } from './writingplace';

/**
 * Two people wrote at the same place at once (#695, D-248). While they write, the shared document makes records of
 * texts half written. Which texts are earlier forms of one another only their writer knows for certain – so when the
 * writing is over, each device puts its user's last text for every earlier form of it in the records of that writing
 * (never touching the other side of them, unless all of it is in the place), the same ones become one, and a text of
 * the user that is neither in the place nor in a record gets one. Then it is said, once, which version is there.
 */
export interface SamePlaceHost {
  project(): Project;
  /** The project's records changed here. */
  changed(): void;
  say(text: string): void;
  now(): number;
  /** Calls `f` later; returns what cancels it. */
  later(f: () => void, ms: number): () => void;
}

/** The writing is over: no letter, no new record and no change for this long (longer than a place counts as written in). */
const QUIET_MS = WRITING_MS + 500;
/** A record at a place written in this long ago is still about that writing; nor is it said again sooner. */
const RECENT_MS = 60_000;
/** The records of one writing are put right this many times at most (two devices would go on for ever). */
const TIDY_MAX = 8;

const keyOf = (p: ConflictPlace) => JSON.stringify([p.col, p.item, p.field]);
const isNumber = (t: string) => /^-?[\d.,\s]*$/.test(t);

/** What the user wrote in one go: its last text and the hashes of all it was before (`open`: the place still has it). */
interface Text {
  forms: Set<string>;
  last: string;
  open: boolean;
}
interface Writing {
  place: ConflictPlace;
  /** The place's value before the first letter; undefined = not known. */
  base?: string;
  /** The project's value as last seen here. */
  shown?: string;
  /** The user's texts: another one begins when a collaborator's version without the last one took its place. */
  texts: Text[];
  /** When the user last wrote there. */
  typed: number;
  /** The last change of its records or its value. */
  at: number;
  /** The records of this writing. */
  ids: Set<string>;
  /** There were some. */
  had: boolean;
  tidied: number;
  cancel: () => void;
}

export class SamePlace {
  /** Records seen already. */
  private known = new Set<string>();
  private writing = new Map<string, Writing>();
  private said = new Map<string, { at: number; text: string }>();

  constructor(private host: SamePlaceHost) {}

  /** Another project is open, or the user decided about the records: what there is now is nothing new. */
  reset(): void {
    for (const w of this.writing.values()) w.cancel();
    this.writing.clear();
    this.said.clear();
    this.known = new Set(this.host.project().mergeConflicts?.map((c) => c.id));
  }

  private at(place: ConflictPlace): Writing {
    const key = keyOf(place);
    let w = this.writing.get(key);
    if (!w) this.writing.set(key, (w = { place, texts: [], typed: 0, at: 0, ids: new Set(), had: false, tidied: 0, cancel: () => {} }));
    return w;
  }
  private mine(w: Writing, value: string): void {
    const last = w.texts[w.texts.length - 1];
    // (A number is rewritten as a whole: what it was before is no text to keep.)
    if (last && (last.open || (isNumber(value) && isNumber(last.last)) || writtenOn(last.last, value) === 'whole')) {
      last.forms.add(valueHash(value));
      last.last = value;
      last.open = true;
    } else w.texts.push({ forms: new Set([valueHash(value)]), last: value, open: true });
    w.shown = value;
  }

  /** The user typed at a place: the project has `value` there, `was` before. */
  typed(place: ConflictPlace, value: string | undefined, was: string | undefined): void {
    if (value === undefined || value === was) return; // (saved later: nothing of it is in the project yet)
    const now = this.host.now();
    for (const [k, x] of this.writing) if (now - Math.max(x.typed, x.at) > RECENT_MS) x.cancel(), this.writing.delete(k);
    const w = this.at(place);
    if (!w.texts.length) w.base = was;
    // (Changed here otherwise than by typing – a button, a step back.)
    else if (was !== undefined && was !== w.shown && value !== w.shown) this.mine(w, was);
    this.mine(w, value);
    [w.typed, w.tidied] = [now, 0];
  }

  /** The collaborators' changes are about to be shown. */
  before(): void {
    for (const w of this.writing.values()) {
      const now = placeValue(this.host.project(), w.place);
      if (now !== undefined && now !== w.shown && w.texts.length) this.mine(w, now);
    }
  }

  /** The records may have changed (a collaborator's edit shown, a field of this window saved: `here` = its place). */
  look(here?: ConflictPlace): void {
    if (here) this.before();
    const list = this.host.project().mergeConflicts ?? [];
    const now = this.host.now();
    const state = new Map(list.map((c) => [c.id, c.state]));
    for (const [key, w] of this.writing) {
      const v = placeValue(this.host.project(), w.place);
      const ids = [...w.ids];
      // (Decided by somebody: nothing is added or put right after them.)
      if (v === undefined || ids.some((id) => state.get(id) === 'resolved')) {
        w.cancel();
        this.writing.delete(key);
        continue;
      }
      const gone = ids.filter((id) => state.get(id) !== 'open');
      for (const id of gone) w.ids.delete(id);
      if (v === w.shown && !gone.length) continue;
      const last = w.texts[w.texts.length - 1];
      if (last && v !== w.shown) {
        last.open = this.inside(w, last.last, v);
        if (last.open) last.forms.add(valueHash(v));
      }
      w.shown = v;
      if (ids.length) {
        w.at = now;
        this.wait(key);
      }
    }
    for (const c of list) {
      if (this.known.has(c.id)) continue;
      this.known.add(c.id);
      if (c.state !== 'open' || c.kind !== 'value' || !c.place) continue;
      const key = keyOf(c.place);
      const had = this.writing.get(key);
      const own = !!had?.texts.length && now - Math.max(had.typed, had.at) < RECENT_MS;
      if (!own && !samePlace(here, c.place)) continue;
      const w = this.at(c.place);
      w.ids.add(c.id);
      w.had = true;
      w.at = now;
      // (Saved at once – a form, a field left: nothing more is coming.)
      if (own) this.wait(key);
      else this.over(key);
    }
  }

  /** The very same two values met once more, their record is still open: no other one, said again all the same. */
  again(place: ConflictPlace): void {
    this.before();
    const key = keyOf(place);
    const w = this.at(place);
    const own = w.texts.length > 0 && this.host.now() - Math.max(w.typed, w.at) < RECENT_MS;
    for (const c of this.host.project().mergeConflicts ?? []) if (c.state === 'open' && c.kind === 'value' && samePlace(c.place, place)) w.ids.add(c.id);
    [w.had, w.at] = [true, this.host.now()];
    this.said.delete(key);
    if (own) this.wait(key);
    else this.over(key);
  }

  private wait(key: string): void {
    const w = this.writing.get(key)!;
    const left = () => Math.max(w.at, w.typed) + QUIET_MS - this.host.now();
    w.cancel();
    w.cancel = this.host.later(() => (left() > 0 ? this.wait(key) : this.over(key)), Math.max(0, left()));
  }

  /** Whether `text` has all of `part`, itself written on from what was there before: nothing of it is missing there. */
  private inside(w: Writing, part: string, text: string): boolean {
    if (part === text) return true;
    if (w.base === undefined || !isTextPlace(w.place, !(isNumber(part) && isNumber(text)))) return false;
    return writtenOn(w.base, part) === 'whole' && writtenOn(part, text) === 'whole';
  }
  private open(w: Writing): MergeConflict[] {
    return (this.host.project().mergeConflicts ?? []).filter((c) => w.ids.has(c.id) && c.state === 'open' && c.kept !== undefined && c.other !== undefined);
  }

  /** The records of a writing with the user's last texts in them, each pair once. */
  private tidy(w: Writing, now: string): void {
    const p = this.host.project();
    const lasts = w.texts.map((t) => t.last);
    if (!w.texts.length || w.tidied >= TIDY_MAX || [now, ...lasts].some((t) => t.length > CONFLICT_LIMITS.value)) return;
    /** The text that has all of the user's `t` now. */
    const whole = (t: string) => (this.inside(w, t, now) ? now : ([...lasts].reverse().find((x) => x !== t && this.inside(w, t, x)) ?? t));
    const side = (t: string): string => {
      const hash = valueHash(t);
      const own = [...w.texts].reverse().find((x) => x.forms.has(hash));
      return own ? whole(own.last) : this.inside(w, t, now) ? now : t;
    };
    let changed = false;
    const put = (kept: string, other: string, instead?: MergeConflict) => {
      if (keepOverwritten(p, w.place, kept, other, instead && { kept: instead.kept!, other: instead.other! })) changed = true;
      for (const c of p.mergeConflicts ?? [])
        if (!this.known.has(c.id) && samePlace(c.place, w.place)) {
          this.known.add(c.id);
          w.ids.add(c.id);
        }
    };
    const pairs: { c?: MergeConflict; same: boolean; kept: string; other: string }[] = this.open(w).map((c) => {
      const [k, o] = [side(c.kept!), side(c.other!)];
      const same = k === c.kept && o === c.other;
      return { c, same, ...(o === now && !same ? { kept: o, other: k } : { kept: k, other: o }) };
    });
    for (const t of new Set(lasts.map(whole))) if (t !== now && !pairs.some((x) => this.inside(w, t, x.kept) || this.inside(w, t, x.other))) pairs.push({ same: false, kept: now, other: t });
    // (Those right already first: another one put right may become the very same record.)
    pairs.sort((a, b) => Number(b.same) - Number(a.same));
    const done: string[] = [];
    for (const x of pairs) {
      const id = JSON.stringify([x.kept, x.other].sort());
      // (One with a part of the other text only, beside one with all of it.)
      const rest = (y: { kept: string; other: string }) => (y.kept === now ? y.other : y.other === now ? y.kept : null);
      const [part, all] = [rest(x), pairs.map(rest)];
      const less = part !== null && all.some((y) => y !== null && y !== part && this.inside(w, part, y));
      if (x.kept === x.other || done.includes(id) || less) {
        if (x.c) put('', '', x.c);
      } else {
        done.push(id);
        if (!x.same) put(x.kept, x.other, x.c);
      }
    }
    if (!changed) return;
    w.tidied++;
    this.host.changed();
  }

  private over(key: string): void {
    const w = this.writing.get(key)!;
    const now = placeValue(this.host.project(), w.place);
    if (now === undefined || !w.had) return;
    this.tidy(w, now);
    const recs = this.open(w);
    if (!recs.length) return; // (all of it is in the place)
    const c = recs.find((x) => x.kept === now || x.other === now) ?? recs[recs.length - 1];
    const rest = c.kept === now ? c.other! : c.kept!;
    const last = w.texts[w.texts.length - 1];
    const own = (t: string) => w.texts.some((x) => x.forms.has(valueHash(t)) || this.inside(w, x.last, t));
    const text = !last ? CLASH_MSG : own(now) ? (own(rest) ? CLASH_OTHER_MSG : CLASH_MSG) : CLASH_THEIRS_MSG;
    const had = this.said.get(key);
    if (had && had.text === text && this.host.now() - had.at < RECENT_MS) return;
    this.said.set(key, { at: this.host.now(), text });
    this.host.say(text);
  }
}
