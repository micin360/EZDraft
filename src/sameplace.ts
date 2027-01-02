import { CLASH_MSG, CLASH_OTHER_MSG, CLASH_THEIRS_MSG, keepOverwritten, placeValue, valueHash } from './conflicts';
import { isBesides, type LeftAt } from './cloud/overwrites';
import { isTextPlace } from './local/merge';
import { addedIn, allIn, lostIn, writtenOn } from './local/mergetext';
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
  /** What this device's windows closed since wrote last (#809), `looked`: it is there or told; the rest as `Watch` of overwrites.ts. */
  left?(): { clients: string[]; at: LeftAt[] };
  looked?(clients: readonly string[]): void;
  ordinary?(place: ConflictPlace, version: string, has: (value: string) => boolean): boolean;
  /** Whether what the others wrote can't be shown now (it could not be read). */
  behind?(): boolean;
  decided?(place: ConflictPlace): void;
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

/** A word of a text (a time, a number, „e-mail“ is one, a sign for itself, no punctuation; as `inWord` of mergetext.ts). */
const WORD = /(?:\d[.,:/](?=\d)|[\p{L}\p{M}\p{N}][-'’@](?=[\p{L}\p{N}])|[\p{L}\p{M}\p{N}])+|[^\s\p{P}]/gu;
/** The words of a text, each with how many times it is there. */
function wordsOf(t: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const [w] of t.matchAll(WORD)) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}
/** The words of `t` by twos, as they stand beside one another (also its beginning and its end), with how many times. */
function pairsOf(t: string): Map<string, number> {
  const out = new Map<string, number>();
  const words = ['', ...[...t.matchAll(WORD)].map(([w]) => w), ''];
  for (let i = 1; i < words.length; i++) out.set(`${words[i - 1]} ${words[i]}`, (out.get(`${words[i - 1]} ${words[i]}`) ?? 0) + 1);
  return out;
}
/**
 * Whether `v` may have again something the user took out when they made `last` of `base`: words stand there beside one
 * another as they did before (the same word alone, „a“, may be anybody's new one). Only a sign taken out: it cannot be told.
 */
function cameBack(base: string, last: string, v: string): boolean {
  const [had, has, now] = [pairsOf(base), pairsOf(last), pairsOf(v)];
  if ([...now].some(([x, n]) => n > (has.get(x) ?? 0) && (had.get(x) ?? 0) > (has.get(x) ?? 0))) return true;
  return lostIn(base, last).some(({ gone, put }) => fewer(gone, put).length === 0);
}
/** Whether all the letters of `a` are in `b`, one after another. */
const lettersIn = (a: string, b: string) => {
  let i = 0;
  for (const c of b) if (a.startsWith(c, i)) i += c.length;
  return i === a.length;
};
/** The words of `gone` that are not in `put`. */
function fewer(gone: string, put: string): string[] {
  const has = wordsOf(put);
  return [...wordsOf(gone)].filter(([w, n]) => (has.get(w) ?? 0) < n).map(([w]) => w);
}
/** So many letters before a word say which one of the same words it is. */
const BEFORE = 20;
/** The same word at the same place – also with somebody's words put in further before it meanwhile (#811). */
const sameEnds = (a: string, b?: string) => b !== undefined && (a === b || (Math.min(a.length, b.length) > 4 && (a.endsWith(b) || b.endsWith(a))));
/** What the user wrote: the words they put in and how many times (0 = taken out again), and the last one with what is before it. */
interface Wrote {
  words: Map<string, number>;
  at?: string;
}
/** `had` with the words the user put in and took out when they made `now` of `was`. */
function wroteWords(had: Partial<Wrote> | undefined, was: string, now: string): Wrote {
  const out = new Map(had?.words);
  // (Only the words that were changed: this is done with every letter, in a long text too.)
  let { p, oldEnd, newEnd } = textDiff(was, now);
  while (p > 0 && /\S/.test(was[p - 1])) p--;
  while (oldEnd < was.length && /\S/.test(was[oldEnd])) oldEnd++, newEnd++;
  const [a, b] = [wordsOf(was.slice(p, oldEnd)), wordsOf(now.slice(p, newEnd))];
  /** The word where it stands in the part changed, with what is before it (the last one first). */
  const places = (t: string, end: number, w: string) => [...t.slice(p, end).matchAll(WORD)].filter(([x]) => x === w).map((m) => t.slice(Math.max(0, p + m.index - BEFORE), p + m.index) + w).reverse();
  let put: string | undefined;
  let all: Map<string, number> | undefined;
  for (const w of new Set([...a.keys(), ...b.keys()])) {
    const more = (b.get(w) ?? 0) - (a.get(w) ?? 0);
    let n = out.get(w) ?? 0;
    const within = (x: Map<string, number>) => [...x.keys()].some((y) => y !== w && y.includes(w));
    if (more > 0) {
      // (Written right before somebody's word, „žJana“, and then parted from it: that one is not the user's.)
      if (n < 0 && !within(a)) n = 0;
      if (n + more) out.set(w, n + more);
      else out.delete(w);
      put = w;
    } else if (more < 0) {
      if (n <= 0 && within(b)) out.set(w, n + more);
      // (Is it there more times than the user put it in, the one taken out may be theirs – but for the one just written, #810.)
      else if (n > 0 && ((had?.at?.endsWith(w) && places(was, oldEnd, w).some((x) => sameEnds(x, had.at))) || (all ??= wordsOf(was)).get(w)! <= n)) out.set(w, Math.max(0, n + more));
    }
  }
  // (Looked for once: a long text may be put in at once.)
  return { words: out, at: put === undefined ? had?.at : places(now, newEnd, put)[0] };
}

/** What the user wrote in one go: its last text and the hashes of all it was before (`open`: the place still has it). */
interface Text {
  forms: Set<string>;
  last: string;
  open: boolean;
  /** The words the user put in there and how many times (0 = taken out again); undefined = a collaborator's text. */
  words?: Map<string, number>;
  /** The word the user put in last, with what is before it. */
  at?: string;
}
/** A writing that is over, its records put right and told: they are about nothing that is written there later (#782). */
interface Round {
  at: number;
  ids: Set<string>;
  base?: string;
  /** `told`: the place did not have all of it, it is in a record. */
  texts: (Text & { told: boolean })[];
  /** They are not the user's (`Taken`). */
  theirs?: boolean;
  /** Of a record taken out here (`Taken`): followed since, what the user wrote there later says nothing about their words. */
  taken?: boolean;
}
/**
 * A text (the user's or a collaborator's) whose record was taken out here, all of it being in the place (#800). Who writes on from the other
 * text may not know yet – this device may be without a connection: the first change of theirs there may take it away.
 */
interface Taken {
  place: ConflictPlace;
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
  /** What a closed window wrote there last is to be looked at (#809). */
  left?: boolean;
  cancel: () => void;
}
const blank = (place: ConflictPlace): Writing => ({ place, texts: [], typed: 0, at: 0, ids: new Set(), had: false, tidied: 0, rounds: [], fresh: true, waits: false, cancel: () => {} });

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
    [this.closed, this.leftAt] = [[], []];
    this.known = new Set(this.host.project().mergeConflicts?.map((c) => c.id));
  }

  /** The user decided about the records of a place: what there is now is nothing new. */
  decided(place: ConflictPlace): void {
    this.taken = this.taken.filter((t) => !samePlace(t.place, place));
    this.host.decided?.(place);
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
    if (!w) this.writing.set(key, (w = blank(place)));
    return w;
  }
  /**
   * What is written from now on is another writing: the records of the one before stay as they are. `v` = the text the
   * place has now: what of the user's it has not, or had not before, is told in them.
   */
  private next(w: Writing, v?: string): void {
    const now = this.host.now();
    const there = [w.shown ?? '', ...(v === undefined ? [] : [v])];
    w.rounds.push({ at: now, ids: w.ids, base: w.base, texts: w.texts.map((t) => ({ ...t, told: !there.every((x) => this.inside(w, t.last, x)) })) });
    [w.ids, w.texts, w.base, w.had, w.tidied, w.done] = [new Set(), [], undefined, false, 0, undefined];
  }
  /** The place has another value since it was last seen here: the user's too (a button, a step back). */
  private stepped(w: Writing, value: string): void {
    if (w.done !== undefined) {
      const was = w.shown;
      this.next(w);
      w.base = was;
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
    // (Written a moment ago, before the notice: theirs too.)
    const { words, at } = wroteWords(last ?? this.last(w)?.texts.slice(-1)[0], (last ? w.shown : w.base) ?? value, value);
    // (A number is rewritten as a whole: what it was before is no text to keep.)
    if (last && (last.open || (isNumber(value) && isNumber(last.last)) || allIn(last.last, value))) {
      last.forms.add(valueHash(value));
      last.last = value;
      last.open = true;
      [last.words, last.at] = [words, at];
    } else w.texts.push({ forms: new Set([valueHash(value)]), last: value, open: true, words, at });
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
    if (!w.texts.length) w.base = was;
    // (Changed here otherwise than by typing – a button, a step back.)
    else if (was !== undefined && was !== w.shown && value !== w.shown) this.mine(w, was);
    this.mine(w, value);
    [w.typed, w.tidied, w.fresh] = [now, 0, true];
    if (w.left) this.wait(key);
  }

  /** The user's own change: what they take out themselves is not to be told. */
  private own(place: ConflictPlace, value: string): void {
    // (Written on, or a word of it changed: that is their last one now.)
    for (const t of this.taken) {
      if (t.theirs || !samePlace(t.place, place)) continue;
      const wrote = wroteWords(t.text, t.seen, value);
      // (More of it taken out at once: the words of theirs that stay are still to be there, #811.)
      if (writtenOn(t.seen, value) !== null || [...wrote.words].some(([w, n]) => n > 0 && (t.text.words?.get(w) ?? 0) > 0)) t.text = { forms: new Set([...t.text.forms, valueHash(value)]), last: value, open: false, ...wrote };
    }
    this.taken = this.taken.filter((t) => !samePlace(t.place, place) || (t.text.last !== t.base && this.still(t, value)));
    for (const t of this.taken) if (samePlace(t.place, place)) t.seen = value;
  }
  /** Whether what the user wrote is in `v`, whatever became of the rest of the text. */
  private still(t: Taken, v: string): boolean {
    const { last, words } = t.text;
    if (this.inside(t, last, v)) return true;
    if (!words) return t.base !== undefined && addedIn(t.base, last, v);
    const [had, has] = [wordsOf(last), wordsOf(v)];
    return [...words].every(([w, n]) => n <= 0 || (has.get(w) ?? 0) >= (had.get(w) ?? 0));
  }
  /** The texts whose record was taken out here and that a collaborator's version took out of the place: told again. */
  private lookTaken(now: number): void {
    if (this.host.readOnly?.()) return;
    for (const t of [...this.taken]) {
      const v = this.valueAt(t.place);
      if (v === t.seen) continue;
      // (Somebody decided about it.)
      const decided = (this.host.project().mergeConflicts ?? []).some((c) => c.state === 'resolved' && samePlace(c.place, t.place) && [c.kept, c.other].some((x) => x !== undefined && this.still(t, x)));
      if (v !== undefined && !decided && (t.until === undefined || now <= t.until)) {
        t.until ??= now + RECENT_MS;
        t.seen = v;
        if (this.still(t, v)) continue;
        const w = this.at(t.place);
        if (w.done !== undefined) this.next(w);
        w.rounds.push({ at: now, ids: new Set(), base: t.base, texts: [{ ...t.text, open: false, told: true }], theirs: t.theirs, taken: true });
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
      if (gone.length && !list.some((c) => c.state === 'open' && samePlace(c.place, w.place))) this.take(w, w.rounds.flatMap((r) => r.texts.map((t) => ({ ...t, base: r.base, theirs: r.theirs }))), v);
      if (v === w.shown && !gone.length) continue;
      const last = w.texts[w.texts.length - 1];
      if (last && v !== w.shown) last.open = this.inside(w, last.last, v); // (theirs beside it is no form of the user's text)
      if (v !== w.shown) this.missed(this.last(w)?.texts.slice(-1)[0], v);
      w.shown = v;
      if (ids.length || gone.length || w.left) {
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
      if (writer && !w.texts.length) w.base = writer.base;
      this.pushedOut(w, w.shown ?? '');
      [w.had, w.fresh, w.at, w.done] = [true, true, now, undefined];
      // (Saved at once – a form, a field left: nothing more is coming.)
      if (own) this.wait(key);
      else this.over(key);
    }
    this.lookTaken(now);
  }

  /**
   * The project is open again and has what the others wrote meanwhile (#809): a window closed right after the last letter
   * – or one that just stopped – did not put its records right. Done now, once nothing comes there any more.
   */
  opened(): void {
    if (this.host.readOnly?.()) return;
    const { clients, at } = this.host.left?.() ?? { clients: [], at: [] };
    [this.closed, this.leftAt] = [clients, at];
    for (const { place } of at) {
      const v = this.valueAt(place);
      if (v === undefined) continue;
      const w = this.at(place);
      if (!w.texts.length) w.shown = v;
      [w.left, w.at] = [true, this.host.now()];
      this.wait(keyOf(place));
    }
    this.looked();
  }
  private closed: string[] = [];
  private leftAt: LeftAt[] = [];
  /** Records closed windows left: they stay, also with all of it in the place – nobody would watch over it once this window closes. */
  private readonly stay = new Set<string>();
  private looked(): void {
    if (!this.closed.length || [...this.writing.values()].some((w) => w.left)) return;
    this.host.looked?.(this.closed);
    [this.closed, this.leftAt] = [[], []];
  }
  /** What the closed windows wrote at a place, as they would have it, joins this writing as one before it. */
  private recover(w: Writing, value: string): void {
    const now = this.host.now();
    const list = (this.host.project().mergeConflicts ?? []).filter((c) => c.kind === 'value' && !isBesides(c.id) && samePlace(c.place, w.place));
    for (const l of this.leftAt) {
      // (Too long for a record: nothing would be put right.)
      if (!samePlace(l.place, w.place) || [value, ...l.edits.map((e) => e.now)].some((x) => x.length > CONFLICT_LIMITS.value)) continue;
      const t = Object.assign(blank(w.place), { base: l.base, shown: l.base });
      const last: string[] = [];
      for (const { v, was, now: value } of l.edits) {
        const x = t.texts[t.texts.length - 1];
        if (x && was !== t.shown) {
          x.open = this.inside(t, x.last, was);
          this.missed(x, was);
        }
        t.shown = was;
        this.mine(t, value);
        last[t.texts.length - 1] = v;
      }
      const mine = t.texts[t.texts.length - 1];
      const texts = t.texts.filter((x, i) => {
        const has = (v: string) => this.has(t, x, v, mine);
        // (Decided by somebody, or taken out by one who had it before them.)
        // (Or an earlier form of what they wrote later.)
        return x.last !== t.base && !t.texts.slice(i + 1).some((y) => this.has(t, x, y.last, mine)) && !list.some((c) => c.state === 'resolved' && [c.kept, c.other].some((y) => y !== undefined && has(y))) && (has(value) || !this.host.ordinary?.(w.place, last[i], has));
      });
      if (!texts.length) continue;
      // (Nothing written there since: that writing itself goes on.)
      if (!w.texts.length && !w.rounds.length) {
        mine.open = this.inside(t, mine.last, value);
        [w.texts, w.base, w.shown] = [texts, t.base, value];
      } else w.rounds.push({ at: now, ids: new Set(), base: t.base, texts: texts.map((x) => ({ ...x, told: true })) });
      const forms = new Set(texts.flatMap((x) => [...x.forms]));
      for (const c of list) if (c.state === 'open' && (l.records.includes(c.id) || [c.kept, c.other].some((y) => y !== undefined && y !== t.base && forms.has(valueHash(y))))) (w.ids.add(c.id), this.stay.add(c.id));
      [w.had, w.typed] = [true, now];
    }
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
  /** A word of the user's (`t`) is gone in `v`, the same one is there elsewhere: that one taken out by them later is not theirs. */
  private missed(t: Text | undefined, v: string): void {
    if (!t?.words) return;
    const [had, has] = [wordsOf(t.last), wordsOf(v)];
    for (const [x, n] of t.words) if (n > 0 && has.has(x) && has.get(x)! < (had.get(x) ?? 0)) t.words.set(x, Infinity);
  }
  /**
   * Whether `v` has all the user wrote in `t`: what is missing there of the rest of that text – somebody's slip put right
   * by them (#810) – is for its writer to tell. By every word at its place, and only where it is known who wrote it: an old
   * word nothing came instead of may be a third one's, and one with the user's in it („ženax“, „ženka“ of „žena“) is theirs too.
   * `now` = the user's latest text: a word at 0 there they took out again themselves (a longer one that is still in it: maybe not).
   */
  private has(w: { place: ConflictPlace; base?: string }, t: Text, v: string, now?: Text): boolean {
    if (this.inside(w, t.last, v)) return true;
    // (The latest one may be of another writing, more than a minute later: it knows nothing of these words.)
    const words = new Map([...(t.words ?? []), ...(now?.words ?? [])]);
    if (![...words.values()].some((n) => n > 0) || w.base === undefined || !isTextPlace(w.place, !(isNumber(t.last) && isNumber(v)))) return false;
    if ([w.base, t.last, v].some((x) => x.length > CONFLICT_LIMITS.value)) return false;
    if (cameBack(w.base, t.last, v)) return false;
    const signs = (x: string, y: string) => [...(x.match(/\p{P}/gu) ?? [])].every((c) => x.split(c).length <= y.split(c).length);
    const [there, got, old, mine] = [t.last, v, w.base, now?.last ?? ''].map(wordsOf);
    // (A time or a number is changed by its parts, „12:30“ to „12:45“, a word with a sign in it too.)
    if ([...words].some(([x, n]) => n > 0 && /[^\s\p{P}]\p{P}[^\s\p{P}]/u.test(x) && (there.get(x) ?? 0) > (got.get(x) ?? 0))) return false;
    const grown = [...(t.words ?? [])].filter(([x, n]) => (x.length > 2 || n < Infinity) && n > (there.get(x) ?? 0)).map(([x]) => x);
    return lostIn(t.last, v).every(({ gone, put }) => {
      const right = fewer(put, gone).length > 0;
      return signs(gone, put) && fewer(gone, put).every((x) => (words.get(x) === 0 && (x.length < 3 || !mine.has(x))) || ((right || !old.has(x)) && !words.has(x) && !grown.some((y) => lettersIn(y, x))));
    });
  }
  private open(w: { ids: Set<string> }): MergeConflict[] {
    return (this.host.project().mergeConflicts ?? []).filter((c) => w.ids.has(c.id) && c.state === 'open' && c.kept !== undefined && c.other !== undefined);
  }

  /** The records of a writing with the user's last texts in them, each pair once. */
  private tidy(w: Writing, now: string): void {
    const p = this.host.project();
    const lasts = w.texts.map((t) => t.last);
    /** Those of the writings before, each with what was there when it began. */
    const past = w.rounds.flatMap((r) => r.texts.map((t) => ({ ...t, place: w.place, base: r.base, theirs: r.theirs, taken: r.taken })));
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
      if (k === o && c.kept !== c.other && (this.stay.has(c.id) || !(this.inside(w, c.kept!, now) && this.inside(w, c.other!, now)))) [k, o] = [c.kept!, c.other!];
      const same = k === c.kept && o === c.other;
      return { c, same, ...(o === now && !same ? { kept: o, other: k } : { kept: k, other: o }) };
    });
    const mine = this.last(w)?.texts.slice(-1)[0];
    // (All the user's own words of it are there, or in one of the last texts of theirs: that one is looked at itself.)
    const known = (x: Text, i: number) => this.has(w, x, now, mine) || w.texts.slice(Math.max(i + 1, w.texts.length - 5)).some((y) => this.has(w, x, y.last, mine));
    for (const t of new Set(w.texts.filter((x, i) => !known(x, i)).map((x) => whole(x.last)))) if (t !== now && !pairs.some((x) => this.inside(w, t, x.kept) || this.inside(w, t, x.other))) pairs.push({ same: false, kept: now, other: t });
    const told = [...pairs, ...(p.mergeConflicts ?? []).flatMap((c) => (c.state === 'open' && !w.ids.has(c.id) && samePlace(c.place, w.place) && c.kept !== undefined && c.other !== undefined ? [{ kept: c.kept, other: c.other }] : []))];
    // (The latest first: it has the earlier ones in it.)
    for (const t of [...past].reverse()) if (t.told && t.last !== now && ![now, ...told.flatMap((x) => [x.kept, x.other])].some((x) => (t.theirs ? this.inside(t, t.last, x) : this.has(t, t, x, t.taken ? t : mine)))) {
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
  private take(w: Writing, past: (Text & { base?: string; theirs?: boolean })[], now: string, c?: MergeConflict): void {
    const own = [...w.texts.map((x) => ({ ...x, base: w.base })), ...past.filter((x) => !x.theirs)];
    // (An earlier form of theirs too, with what a collaborator put elsewhere meanwhile – not a text without any word of the user's.)
    // (Of the user's own conflict the other side is left to its writer. Of two others its writer's window may be closed or away; what the two texts differ in is what may be lost.)
    /** A word the user put in (also a part of one they wrote on since) is in `t`: more times than the others' are there – „s“ of „sám“ is not theirs, #811. */
    const wroteIn = (t: string, x: Text) => {
      const [has, last] = [wordsOf(t), wordsOf(x.last)];
      return [...(x.words ?? [])].some(([y, n]) => n >= 0 && (has.get(y) ?? 0) > Math.max(0, (last.get(y) ?? 0) - n));
    };
    const sides = (c ? [[c.kept!, c.other!], [c.other!, c.kept!]] : []).filter(([t]) => !own.some((x) => x.forms.has(valueHash(t)) || (allIn(t, x.last) && wroteIn(t, x))));
    for (const { base, theirs, ...t } of [...own.map((x) => ({ ...x, theirs: false })), ...(sides.length === 2 ? sides : []).map(([last, base]) => ({ forms: new Set([valueHash(last)]), last, base, words: undefined, theirs: true }))]) {
      const x: Taken = { place: w.place, base, text: { forms: t.forms, last: t.last, open: false, words: t.words }, theirs, seen: now };
      if (t.last === base || !isTextPlace(w.place, !isNumber(t.last)) || !this.still(x, now)) continue;
      this.taken = [...this.taken.filter((y) => !samePlace(y.place, w.place) || y.text.last !== t.last), x];
    }
  }

  private over(key: string): void {
    const w = this.writing.get(key)!;
    w.waits = false;
    const now = this.valueAt(w.place);
    // (The others' changes are not shown: looked at when it is opened again.)
    if (w.left && this.host.behind?.()) [this.closed, this.leftAt] = [[], []];
    const left = w.left && !w.texts.length;
    if (w.left && now !== undefined) this.recover(w, now);
    w.left = false;
    // (Nothing can be put right now: looked at when it is opened again.)
    if (this.host.readOnly?.()) return void ([this.closed, this.leftAt] = [[], []]);
    if (now === undefined || !w.had) return this.looked();
    if (now !== w.shown && w.texts.length) this.stepped(w, now);
    w.done = undefined;
    const was = w.tidied;
    this.tidy(w, now);
    w.done = this.host.now();
    // (All was right already: it was told then.)
    if (!left || w.tidied > was) this.tell(key, w, now);
    this.looked();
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
