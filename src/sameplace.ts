import { CLASH_MSG, CLASH_OTHER_MSG, CLASH_THEIRS_MSG, keepOverwritten, placeValue, valueHash } from './conflicts';
import { isBesides } from './cloud/overwrites';
import { isTextPlace } from './local/merge';
import { addedIn, allIn, mergeTyped, writtenOn } from './local/mergetext';
import { CONFLICT_LIMITS, type ConflictPlace, type MergeConflict, type Project } from './types';
import { textDiff } from './textdiff';
import { samePlace, WRITING_MS } from './writingplace';

/**
 * Two people wrote at the same place at once (#695, D-248). While they write, the shared document makes records of
 * texts half written. Which texts are earlier forms of one another only their writer knows for certain – so when the
 * writing is over, each device puts its user's last text for every earlier form of it in the records of that writing
 * (never touching the other side of them, unless all of it is in the place), the same ones become one, and a text of
 * the user that is neither in the place nor in a record gets one. Then it is said, once, which version is there.
 *
 * That writing is over then (#782): what is written there afterwards is another one, its records are left as they are.
 * Remembered of it (`Round`): its texts – a record that comes late may have an earlier form of them, and one somebody
 * takes out is made again.
 */
export interface SamePlaceHost {
  project(): Project;
  /** The value of a place now, when the project itself has it later (the script's own fields). */
  value?(place: ConflictPlace): string | undefined;
  /** Nothing may be changed: nothing is put right nor said. */
  readOnly?(): boolean;
  /** Whether both who wrote the two texts of a record wrote over the user's `text` there knowing it (#800). */
  knew?(record: string, place: ConflictPlace, text: string): boolean;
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
/** A change this soon after the notice may belong to the same writing; later it is an ordinary edit. */
const LATE_MS = 5_000;

const keyOf = (p: ConflictPlace) => JSON.stringify([p.col, p.item, p.field]);
const isNumber = (t: string) => /^-?[\d.,\s]*$/.test(t);

/** The text `rest` (`shown` without the user's words) with what a collaborator changed in `shown` to get `v`. */
function restWith(shown: string, rest: string, v: string): string {
  const d = textDiff(shown, v);
  const u = textDiff(shown, rest);
  const put = (at: number, s: number, e: number) => rest.slice(0, at) + v.slice(s, e) + rest.slice(at + d.oldEnd - d.p);
  // (The space beside the user's words may be the one before them or after them: „žena “ is „ žena“ as well.)
  let end = u.oldEnd;
  if (u.newEnd === u.p) for (let p = u.p; p > 0 && end > d.p && shown[p - 1] === shown[end - 1]; p--) end--;
  // Before the user's words or after them: there.
  if (d.oldEnd <= u.p) return put(d.p, d.p, d.newEnd);
  if (d.p >= end) return put(d.p - u.oldEnd + u.newEnd, d.p, d.newEnd);
  const m = mergeTyped(shown, rest, v);
  if (m.other === undefined || d.oldEnd > d.p) return m.text;
  // (Before them too, where the letters repeat: „žena“ and „žen a žena“.)
  let [s, e] = [d.p, d.newEnd];
  while (s > u.p && v[s - 1] === v[e - 1]) s--, e--;
  if (s === u.p) return put(s, s, e);
  // Among them: beside the rest, as words of its own.
  const [left, mid, right] = [rest.slice(0, u.newEnd), v.slice(d.p, d.newEnd).trim(), rest.slice(u.newEnd)];
  return left + (/\S$/.test(left) && /^[\p{L}\p{N}]/u.test(mid) ? ' ' : '') + mid + (/^[\p{L}\p{N}]/u.test(right) ? ' ' : '') + right;
}

/** What the user wrote in one go: its last text and the hashes of all it was before (`open`: the place still has it). */
interface Text {
  forms: Set<string>;
  last: string;
  open: boolean;
}
/** A writing that is over, its records put right and told: they are about nothing that is written there later (#782). */
interface Round {
  at: number;
  ids: Set<string>;
  base?: string;
  rest?: string;
  /** `told`: the place did not have all of it, it is in a record. */
  texts: (Text & { told: boolean })[];
  /** They are not the user's (`Taken`). */
  theirs?: boolean;
}
/**
 * A text (the user's or a collaborator's) whose record was taken out here, all of it being in the place (#800). Who writes on from the other
 * text may not know yet – this device may be without a connection: the first change of theirs there may take it away.
 */
interface Taken {
  place: ConflictPlace;
  /** What was there before the text, … */
  from?: string;
  /** … and with what the collaborators changed in it since (`Writing.rest`). */
  base?: string;
  text: Text;
  theirs?: boolean;
  /** The place's value as last seen. */
  seen: string;
  /** Set by the first change that comes: later ones are ordinary edits. */
  until?: number;
}
interface Writing {
  place: ConflictPlace;
  /** The place's value before the first letter; undefined = not known. */
  base?: string;
  /** … with what the collaborators changed elsewhere in it since: the rest of the text without the user's. */
  rest?: string;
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
  /** When its records were found right and told; undefined = something is to be done yet. */
  done?: number;
  /** The writings there before this one. */
  rounds: Round[];
  /** Written in, or a new record, since the last notice. */
  fresh: boolean;
  waits: boolean;
  cancel: () => void;
}

export class SamePlace {
  /** Records seen already. */
  private known = new Set<string>();
  private writing = new Map<string, Writing>();
  private said = new Map<string, { at: number; text: string }>();
  private taken: Taken[] = [];

  constructor(private host: SamePlaceHost) {}

  /** Another project is open, or the user decided about the records: what there is now is nothing new. */
  reset(): void {
    for (const w of this.writing.values()) w.cancel();
    this.writing.clear();
    this.said.clear();
    this.taken = [];
    this.known = new Set(this.host.project().mergeConflicts?.map((c) => c.id));
  }

  /** The user decided about the records of a place: what there is now is nothing new. */
  decided(place: ConflictPlace): void {
    this.taken = this.taken.filter((t) => !samePlace(t.place, place));
    const w = this.writing.get(keyOf(place));
    if (!w) return;
    w.cancel();
    this.writing.delete(keyOf(place));
    for (const c of this.host.project().mergeConflicts ?? []) if (samePlace(c.place, place)) this.known.add(c.id);
  }

  private valueAt(place: ConflictPlace): string | undefined {
    return this.host.value ? this.host.value(place) : placeValue(this.host.project(), place);
  }
  private at(place: ConflictPlace): Writing {
    const key = keyOf(place);
    let w = this.writing.get(key);
    if (!w) this.writing.set(key, (w = { place, texts: [], typed: 0, at: 0, ids: new Set(), had: false, tidied: 0, rounds: [], fresh: true, waits: false, cancel: () => {} }));
    return w;
  }
  /**
   * What is written from now on is another writing: the records of the one before stay as they are. `v` = the text the
   * place has now: what of the user's it has not, or had not before, is told in them.
   */
  private next(w: Writing, v?: string): void {
    const now = this.host.now();
    const there = [w.shown ?? '', ...(v === undefined ? [] : [v])];
    w.rounds.push({ at: now, ids: w.ids, base: w.base, rest: w.rest, texts: w.texts.map((t) => ({ ...t, told: !there.every((x) => this.inside(w, t.last, x)) })) });
    [w.ids, w.texts, w.base, w.rest, w.had, w.tidied, w.done] = [new Set(), [], undefined, undefined, false, 0, undefined];
  }
  /** The place has another value since it was last seen here: the user's too (a button, a step back). */
  private stepped(w: Writing, value: string): void {
    if (w.done !== undefined) {
      const was = w.shown;
      this.next(w);
      [w.base, w.rest] = [was, was];
    }
    this.mine(w, value);
  }
  /** The last writing there with a text of the user's: this one, or one before it. */
  private last(w: Writing): Writing | Round | undefined {
    return w.texts.length ? w : [...w.rounds].reverse().find((r) => r.texts.length && !r.theirs);
  }
  /** The user's last text was in the place when its writing was over, and is not now (`v`): told, if it is nowhere. */
  private pushedOut(w: Writing, v: string): void {
    const r = w.texts.length ? undefined : [...w.rounds].reverse().find((x) => x.texts.length && !x.theirs);
    for (const t of r?.texts ?? []) t.told ||= !this.inside({ place: w.place, base: r!.base }, t.last, v);
  }
  private mine(w: Writing, value: string): void {
    const last = w.texts[w.texts.length - 1];
    // (A number is rewritten as a whole: what it was before is no text to keep.)
    if (last && (last.open || (isNumber(value) && isNumber(last.last)) || allIn(last.last, value))) {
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
    this.own(place, value);
    for (const [k, x] of this.writing) if (!x.waits && now - Math.max(x.typed, x.at) > RECENT_MS) x.cancel(), this.writing.delete(k);
    const key = keyOf(place);
    const w = this.at(place);
    if (w.done !== undefined) {
      // (The collaborator's version got there a moment ago, not told yet: now.)
      if (w.waits && w.shown !== undefined) this.tell(key, w, w.shown);
      w.cancel();
      w.waits = false;
      this.next(w);
    }
    if (!w.texts.length) [w.base, w.rest] = [was, was];
    // (Changed here otherwise than by typing – a button, a step back.)
    else if (was !== undefined && was !== w.shown && value !== w.shown) this.mine(w, was);
    this.mine(w, value);
    [w.typed, w.tidied, w.fresh] = [now, 0, true];
  }

  /** The user's own change: what they take out themselves is not to be told. */
  private own(place: ConflictPlace, value: string): void {
    // (Written on, or a word of it changed, where the place had nothing but the user's text: that is their last one now.)
    for (const t of this.taken) if (!t.theirs && samePlace(t.place, place) && t.seen === t.text.last && writtenOn(t.seen, value) !== null) t.text = { forms: new Set([...t.text.forms, valueHash(value)]), last: value, open: false };
    this.taken = this.taken.filter((t) => !samePlace(t.place, place) || (t.text.last !== t.base && this.still(t, value)));
    for (const t of this.taken) if (samePlace(t.place, place)) t.seen = value;
  }
  /** Whether what the user wrote is in `v`, whatever became of the rest of the text. */
  private still(t: Taken, v: string): boolean {
    return this.inside(t, t.text.last, v) || this.inside({ place: t.place, base: t.from }, t.text.last, v) || (t.base !== undefined && addedIn(t.base, t.text.last, v));
  }
  /** The texts whose record was taken out here and that a collaborator's version took out of the place: told again. */
  private lookTaken(now: number): void {
    if (this.host.readOnly?.()) return;
    for (const t of [...this.taken]) {
      const v = this.valueAt(t.place);
      if (v === t.seen) continue;
      // (Somebody decided about it.)
      const decided = (this.host.project().mergeConflicts ?? []).some((c) => c.state === 'resolved' && samePlace(c.place, t.place) && [c.kept, c.other].some((x) => x !== undefined && this.inside(t, t.text.last, x)));
      if (v !== undefined && !decided && (t.until === undefined || now <= t.until)) {
        t.until ??= now + RECENT_MS;
        t.seen = v;
        if (this.still(t, v)) continue;
        const w = this.at(t.place);
        if (w.done !== undefined) this.next(w);
        w.rounds.push({ at: now, ids: new Set(), base: t.base, texts: [{ ...t.text, open: false, told: true }], theirs: t.theirs });
        [w.shown, w.had, w.fresh, w.at] = [v, true, true, now];
        this.wait(keyOf(t.place));
      }
      this.taken = this.taken.filter((x) => x !== t);
    }
  }

  /** The collaborators' changes are about to be shown. */
  before(): void {
    for (const t of [...this.taken]) {
      const now = this.valueAt(t.place);
      if (now !== undefined && now !== t.seen) this.own(t.place, now);
    }
    for (const w of this.writing.values()) {
      const now = this.valueAt(w.place);
      if (now !== undefined && now !== w.shown && w.texts.length) this.stepped(w, now);
    }
  }

  /** The records may have changed (a collaborator's edit shown, a field of this window saved: `here` = its place). */
  look(here?: ConflictPlace): void {
    if (here) this.before();
    const list = this.host.project().mergeConflicts ?? [];
    const now = this.host.now();
    const state = new Map(list.map((c) => [c.id, c.state]));
    for (const [key, w] of this.writing) {
      if (!w.waits && now - w.typed > RECENT_MS) {
        this.writing.delete(key); // (over long ago: what changes there now is an ordinary edit)
        continue;
      }
      const v = this.valueAt(w.place);
      w.rounds = w.rounds.filter((r) => w.waits || now - r.at < RECENT_MS); // (a window asleep: still to be told)
      // (A moment after the notice it may be the same writing still: the other version of its record got there after all.)
      const late = () => now - w.done! <= LATE_MS && this.open(w).some((c) => [c.kept!, c.other!].some((t) => !this.inside(w, t, w.shown ?? '') && this.inside(w, t, v ?? '')));
      if (v !== w.shown && w.done !== undefined && !w.waits && !late()) {
        // (With it a record came or went: another conflict – a text of the user's gone from the place is told, if nowhere.)
        const news = [...w.ids].some((id) => state.get(id) !== 'open') || list.some((c) => c.state === 'open' && c.kind === 'value' && !this.known.has(c.id) && !isBesides(c.id) && samePlace(c.place, w.place));
        this.next(w, news ? v : undefined);
      }
      const ids = [...w.ids];
      const before = w.rounds.flatMap((r) => [...r.ids]);
      // (Decided by somebody: nothing is added or put right after them.)
      if (v === undefined || [...ids, ...before].some((id) => state.get(id) === 'resolved')) {
        w.cancel();
        this.writing.delete(key);
        continue;
      }
      const gone = [...ids, ...before].filter((id) => state.get(id) !== 'open');
      for (const id of gone) for (const x of [w, ...w.rounds]) x.ids.delete(id);
      // (One of an earlier writing taken out: whether its texts are still told is looked at again.)
      if (gone.length) [w.had, w.done] = [true, undefined];
      if (gone.length) this.pushedOut(w, v);
      // (Taken out elsewhere, and no other one instead: the same as taken out here.)
      if (gone.length && !list.some((c) => c.state === 'open' && samePlace(c.place, w.place))) this.take(w, w.rounds.flatMap((r) => r.texts.map((t) => ({ ...t, base: r.base, rest: r.rest, theirs: r.theirs }))), v);
      if (v === w.shown && !gone.length) continue;
      const last = w.texts[w.texts.length - 1];
      // (The user's text back in the place is no change of the collaborator's.)
      const back = !!last && this.inside(w, last.last, v) && !this.inside(w, last.last, w.shown ?? '');
      if (v !== w.shown && w.shown !== undefined && w.rest !== undefined && !back) w.rest = restWith(w.shown, w.rest, v);
      if (last && v !== w.shown) last.open = this.inside(w, last.last, v); // (theirs beside it is no form of the user's text)
      w.shown = v;
      if (ids.length || gone.length) {
        w.at = now;
        this.wait(key);
      }
    }
    for (const c of list) {
      if (this.known.has(c.id)) continue;
      this.known.add(c.id);
      if (c.state !== 'open' || c.kind !== 'value' || !c.place || isBesides(c.id)) continue; // (one told besides, D-249, is about no writing)
      const key = keyOf(c.place);
      const had = this.writing.get(key);
      // (Also one that comes only after the writing is over: it may have an earlier form of the user's text.)
      const writer = had && now - had.typed < RECENT_MS ? this.last(had) : undefined;
      // (Nor is it about the user's writing when both of the others wrote over it knowing it: an ordinary edit of it, #800.)
      const own = !!writer && !writer.texts.every((t) => this.host.knew?.(c.id, c.place!, t.last));
      if (!own && !samePlace(here, c.place)) continue;
      const w = this.at(c.place);
      w.ids.add(c.id);
      if (writer && !w.texts.length) [w.base, w.rest] = [writer.base, writer.rest];
      this.pushedOut(w, w.shown ?? '');
      [w.had, w.fresh, w.at, w.done] = [true, true, now, undefined];
      // (Saved at once – a form, a field left: nothing more is coming.)
      if (own) this.wait(key);
      else this.over(key);
    }
    this.lookTaken(now);
  }

  /** Whether the writing a record is about is over (seen here, told, or of nobody writing here). */
  isOver(id: string): boolean {
    return this.known.has(id) && ![...this.writing.values()].some((w) => w.done === undefined && w.ids.has(id));
  }

  /** The very same two values met once more, their record is still open: no other one, said again all the same. */
  again(place: ConflictPlace): void {
    const had = this.said.get(keyOf(place));
    if (had && this.host.now() - had.at < LATE_MS) return;
    this.said.set(keyOf(place), { at: this.host.now(), text: CLASH_MSG });
    this.host.say(CLASH_MSG);
  }

  private wait(key: string): void {
    const w = this.writing.get(key)!;
    const left = () => Math.max(w.at, w.typed) + QUIET_MS - this.host.now();
    w.cancel();
    w.waits = true;
    w.cancel = this.host.later(() => (left() > 0 ? this.wait(key) : this.over(key)), Math.max(0, left()));
  }

  /** Whether `text` has all of `part`, itself written on from what was there before: nothing of it is missing there. */
  private inside(w: { place: ConflictPlace; base?: string }, part: string, text: string): boolean {
    if (part === text) return true;
    if (w.base === undefined || !isTextPlace(w.place, !(isNumber(part) && isNumber(text)))) return false;
    return writtenOn(w.base, part) === 'whole' && allIn(part, text);
  }
  private open(w: { ids: Set<string> }): MergeConflict[] {
    return (this.host.project().mergeConflicts ?? []).filter((c) => w.ids.has(c.id) && c.state === 'open' && c.kept !== undefined && c.other !== undefined);
  }

  /** The records of a writing with the user's last texts in them, each pair once. */
  private tidy(w: Writing, now: string): void {
    const p = this.host.project();
    const lasts = w.texts.map((t) => t.last);
    /** Those of the writings before, each with what was there when it began. */
    const past = w.rounds.flatMap((r) => r.texts.map((t) => ({ ...t, place: w.place, base: r.base, rest: r.rest, theirs: r.theirs })));
    if (!(w.texts.length || past.length) || w.tidied >= TIDY_MAX || [now, ...lasts].some((t) => t.length > CONFLICT_LIMITS.value)) return;
    /** The text that has all of the user's `t` now. */
    const whole = (t: string) => (this.inside(w, t, now) ? now : ([...lasts].reverse().find((x) => x !== t && this.inside(w, t, x)) ?? t));
    // (Of a record that came when the writing was over: its other text is the collaborator's – nothing they write later
    // elsewhere gets into it.)
    const side = (t: string, rest: string): string => {
      const hash = valueHash(t);
      if (t === now) return now;
      const own = [...w.texts].reverse().find((x) => x.forms.has(hash));
      if (own) return whole(own.last);
      const old = [...past].reverse().find((x) => x.forms.has(hash));
      if (old) return this.inside(old, old.last, now) ? now : old.last;
      return (w.texts.length || rest === now) && this.inside(w, t, now) ? now : t;
    };
    let changed = false;
    const put = (kept: string, other: string, instead?: MergeConflict) => {
      if (keepOverwritten(p, w.place, kept, other, instead && { kept: instead.kept!, other: instead.other! })) changed = true;
      for (const c of p.mergeConflicts ?? [])
        if (!this.known.has(c.id) && !isBesides(c.id) && samePlace(c.place, w.place)) {
          this.known.add(c.id);
          w.ids.add(c.id);
        }
    };
    const pairs: { c?: MergeConflict; same: boolean; kept: string; other: string }[] = this.open(w).map((c) => {
      let [k, o] = [side(c.kept!, c.other!), side(c.other!, c.kept!)];
      // (The collaborator's may be the very same as something the user had on the way – 15 and 157: both stay.)
      if (k === o && c.kept !== c.other && !(this.inside(w, c.kept!, now) && this.inside(w, c.other!, now))) [k, o] = [c.kept!, c.other!];
      const same = k === c.kept && o === c.other;
      return { c, same, ...(o === now && !same ? { kept: o, other: k } : { kept: k, other: o }) };
    });
    for (const t of new Set(lasts.map(whole))) if (t !== now && !pairs.some((x) => this.inside(w, t, x.kept) || this.inside(w, t, x.other))) pairs.push({ same: false, kept: now, other: t });
    const told = [...pairs, ...(p.mergeConflicts ?? []).flatMap((c) => (c.state === 'open' && !w.ids.has(c.id) && samePlace(c.place, w.place) && c.kept !== undefined && c.other !== undefined ? [{ kept: c.kept, other: c.other }] : []))];
    // (The latest first: it has the earlier ones in it.)
    for (const t of [...past].reverse()) if (t.told && t.last !== now && ![now, ...told.flatMap((x) => [x.kept, x.other])].some((x) => this.inside(t, t.last, x))) {
      pairs.push({ same: false, kept: now, other: t.last });
      told.push(pairs[pairs.length - 1]);
    }
    // (Those right already first: another one put right may become the very same record.)
    // (Of the same two texts every device keeps the same one: each another one, and none would be left.)
    pairs.sort((a, b) => Number(b.same) - Number(a.same) || ((a.c?.id ?? '~') < (b.c?.id ?? '~') ? -1 : 1));
    const done: string[] = [];
    for (const [i, x] of pairs.entries()) {
      const id = JSON.stringify([x.kept, x.other].sort());
      // (One with a part of the other text only, beside one with all of it.)
      const rest = (y: { kept: string; other: string }) => (y.kept === now ? y.other : y.other === now ? y.kept : null);
      const [part, all] = [rest(x), pairs.map(rest)];
      const less = part !== null && all.some((y, j) => y !== null && y !== part && this.inside(w, part, y) && (j < i || !this.inside(w, y, part))); // (they differ in a space only: the first one stays)
      if (x.kept === x.other || done.includes(id) || less) {
        if (x.c) put('', '', x.c);
        if (x.c && x.kept === x.other) this.take(w, past, now, x.c);
      } else {
        done.push(id);
        if (!x.same) put(x.kept, x.other, x.c);
      }
    }
    // One of a writing before, both of its texts written on since at the same place: the record of this one has all of it.
    for (const r of w.rounds)
      for (const c of this.open(r)) {
        const has = (x: string, y: string) => this.inside({ place: w.place, base: r.base }, x, y);
        const all = (a: MergeConflict, b: MergeConflict) => (has(a.kept!, b.kept!) && has(a.other!, b.other!)) || (has(a.kept!, b.other!) && has(a.other!, b.kept!));
        // (They differ in a space only: every device takes out the same one.)
        if (this.open(w).some((x) => x.id !== c.id && all(c, x) && (x.id < c.id || !all(x, c)))) put('', '', c);
      }
    if (!changed) return;
    // (Taken out here: nobody else did it.)
    const open = new Set((p.mergeConflicts ?? []).flatMap((c) => (c.state === 'open' ? [c.id] : [])));
    for (const x of [w, ...w.rounds]) for (const id of [...x.ids]) if (!open.has(id)) x.ids.delete(id);
    w.tidied++;
    this.host.changed();
  }

  /** A record `c` was taken out, all of it being in the place (`now`): the user's texts are remembered, and its own. */
  private take(w: Writing, past: (Text & { base?: string; rest?: string; theirs?: boolean })[], now: string, c?: MergeConflict): void {
    const own = [...w.texts.map((x) => ({ ...x, from: w.base, base: w.rest ?? w.base })), ...past.filter((x) => !x.theirs).map((x) => ({ ...x, from: x.base, base: x.rest ?? x.base }))];
    // (An earlier form of theirs too, with what a collaborator put elsewhere meanwhile – unless the text has it without them.)
    // (Of the user's own conflict the other side is left to its writer. Of two others its writer's window may be closed or away; what the two texts differ in is what may be lost.)
    const sides = (c ? [[c.kept!, c.other!], [c.other!, c.kept!]] : []).filter(([t]) => !own.some((x) => x.forms.has(valueHash(t)) || (allIn(t, x.last) && !(x.base !== undefined && allIn(t, x.base)))));
    for (const { from, base, theirs, ...t } of [...own.map((x) => ({ ...x, theirs: false })), ...(sides.length === 2 ? sides : []).map(([last, base]) => ({ forms: new Set([valueHash(last)]), last, from: base, base, theirs: true }))]) {
      const x: Taken = { place: w.place, from, base, text: { forms: t.forms, last: t.last, open: false }, theirs, seen: now };
      if (t.last === base || !isTextPlace(w.place, !isNumber(t.last)) || !this.still(x, now)) continue;
      this.taken = [...this.taken.filter((y) => !samePlace(y.place, w.place) || y.text.last !== t.last), x];
    }
  }

  private over(key: string): void {
    const w = this.writing.get(key)!;
    w.waits = false;
    const now = this.valueAt(w.place);
    if (now === undefined || !w.had || this.host.readOnly?.()) return;
    if (now !== w.shown && w.texts.length) this.stepped(w, now);
    w.done = undefined;
    this.tidy(w, now);
    w.done = this.host.now();
    this.tell(key, w, now);
  }

  /** Says which version the place has (`now`), once. */
  private tell(key: string, w: Writing, now: string): void {
    // (Of two others: they are told.)
    const theirs = w.rounds.flatMap((r) => (r.theirs ? r.texts.map((t) => t.last) : []));
    const recs = this.open(w).filter((c) => !theirs.includes(c.kept!) && !theirs.includes(c.other!));
    if (!recs.length) return; // (all of it is in the place)
    const c = recs.find((x) => x.kept === now || x.other === now) ?? recs[recs.length - 1];
    const rest = c.kept === now ? c.other! : c.kept!;
    const writer = this.last(w);
    const own = (t: string) => !!writer?.texts.some((x) => x.forms.has(valueHash(t)) || (x.last !== writer.base && this.inside({ place: w.place, base: writer.base }, x.last, t)));
    const text = !writer ? CLASH_MSG : own(now) ? (own(rest) ? CLASH_OTHER_MSG : CLASH_MSG) : CLASH_THEIRS_MSG;
    const had = this.said.get(key);
    const ago = had ? this.host.now() - had.at : 0;
    if (had && (had.text === text ? !w.fresh || ago < RECENT_MS : !w.fresh && ago > LATE_MS)) return;
    w.fresh = false;
    this.said.set(key, { at: this.host.now(), text });
    this.host.say(text);
  }
}
