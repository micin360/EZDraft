/**
 * Marks of the script's text – ScriptNotes, citations, marks of the scene breakdown – stay on their words while the text
 * around them is edited (#805). Every edit of an element moves the places in it by exactly what changed before them; the
 * words are looked for (`anchorCite`) only where that is not known: a project of an older app, words somebody rewrote. What
 * cannot be told stays where it is. Opening and drawing a project changes no place (#849): a mark off its words is only shown
 * at the nearest ones, and when somebody writes there its place is a guess – a device that knows better does not take it over.
 *
 * In a shared project each device moves the places with the text it gets, by itself. Only the one who wrote writes the
 * new places down, after a pause (`CloudController.placesMoved`); a device that only reads writes nothing. When two wrote at
 * once, the one whose version is in the shared document puts it right. When the app of the one who wrote ended before that,
 * another device that knows the places for sure writes them, after a longer while (`takeOver`, #817).
 *
 * Pure logic (no DOM); the move of a text to another element is `anchormove.ts`.
 */
import { carry, putMarks } from './anchormove';
import { anchorCite, followTo, placeOf, type Place } from './research';
import { textDiff } from './textdiff';
import type { Project } from './types';

export interface MarkFollowHost {
  project(): Project;
  /** The text of an element as it is shown now; undefined = it is not in the script. */
  text(id: string): string | undefined;
  /** Where the caret is in an element (nothing selected). */
  caret(id: string): number | undefined;
  /** The state of the history the script is in, and the one before the last step. */
  history(): { at: number; from: number };
  /** The connections whose changes are taken in now ('' = not known whose). */
  senders?(): ReadonlySet<string>;
}
/** Who wrote a mark's version in the shared document last (`SyncEngine.placeRecord`); null = not shared. */
export type PlaceRecord = (key: string, block: string) => 'mine' | 'fresh' | 'stale' | 'apart' | null;

/** What is known of a mark. */
interface Known {
  at: Place;
  /** Its words were rewritten: the last text they were in, and where. */
  lost?: { text: string; start: number };
  /** A collaborator's edit cannot be told for sure from the texts; `alt` = where the words may be as well. */
  unsure?: boolean;
  alt?: number;
  /** When a place was found that a collaborator will most likely write themselves: they are waited for. */
  since?: number;
  /** The place the shared document had when it was read last. */
  doc?: number;
  /** … unsure, but the one who wrote put it where it is here: known enough to write it for them later (#817). */
  confirmed?: boolean;
  /** The place was only looked for: the nearest same words (#849). */
  guessed?: boolean;
  /** It is known for sure: followed from a place that held, each edit told exactly. */
  sure?: boolean;
  /** Where a device that did not know it would find the nearest same words; how many times such a place was put right here. */
  guesses?: number[];
  refused?: number;
  /** Another device wrote the place of one only guessed here: it knows better and goes on writing it, since when. */
  yields?: number;
  /** … and where that place is in the text here was found: written from here when that device is gone. */
  found?: boolean;
}

/** Texts of an element whose places are remembered for Zpět / Znovu. */
const TEXTS_MAX = 300;
/** How many places a mark may have that were only looked for, and how many times this device puts such a one right. */
const GUESSES_MAX = 10;
const REFUSED_MAX = 5;
/** Texts of an element with a guessed mark since this device wrote its place. */
const PAST_MAX = 400;
/** How long a collaborator writing before a mark is waited for before this device writes its place. */
const WAIT_MS = 5_000;
/** The one who wrote is not connected for so long, and nobody writes in the paragraph: then another device writes the places (#817). */
export const GONE_MS = 60_000;
/** Not looked for so long: the device slept or was offline, who is connected is not known. */
export const LOOK_GAP_MS = 30_000;
/** … in a hidden window, which looks only once a minute. */
export const LOOK_GAP_HIDDEN_MS = 90_000;
/** The devices write one after another: each waits this much longer than the one before it. */
export const TURN_MS = 20_000;
/** A device knows the places only after such a time: when it opened the project, the shared ones may have just been waiting for that. */
export const SETTLED_MS = 300_000;
const COLS: Record<string, string> = { notes: 'note', rcite: 'cite', bmark: 'mark' };
const isAt = (text: string, m: Place, start = m.start): boolean => !m.quote || (start === m.start ? text.slice(m.start, m.end) === m.quote : text.startsWith(m.quote, start));
const putAt = (m: Place, start: number): Place => ({ ...placeOf(m), start, end: start + m.end - m.start });
const idOf = (key: string) => key.slice(key.indexOf(':') + 1);
/** One piece of text was written, or one deleted. */
const onePiece = (a: string, b: string): boolean => {
  const { p, oldEnd, newEnd } = textDiff(a, b);
  return oldEnd === p || newEnd === p;
};

export class MarkFollower {
  private p: Project | null = null;
  /** The texts the places are for. */
  private texts = new Map<string, string>();
  /** … of a mark just moved with its text to another element. */
  private ahead = new Map<string, string>();
  private known = new Map<string, Known>();
  /** Element -> the state of the history and the text -> where the marks were in it. */
  private memory = new Map<string, Map<string, Map<string, number>>>();
  private stepNo = 0;
  private stepOf = new Map<string, number>();
  /** Marks moved by an edit made here, their places not written yet. */
  private owed = new Set<string>();
  /** Element with a guessed mark -> its texts since the guess was written. */
  private past = new Map<string, string[]>();
  /** Marks moved by an edit of a collaborator, who writes their places. */
  private awaited = new Set<string>();
  /** Those of them known for sure: whose text moved them last, and since when none of these is connected. */
  private late = new Map<string, { by: ReadonlySet<string>; gone?: number }>();
  /** When it was looked last whether they are to be written here. */
  private looked = 0;
  /** When the project was opened here. */
  private from = 0;
  private open = false;
  private force = false;

  constructor(private host: MarkFollowHost, private clock: () => number = () => Date.now()) {}

  /** A new step of Zpět / Znovu starts: the places before it are remembered. */
  step() {
    this.stepNo++;
  }

  /** The script was edited here (call right after every change; `replay` = by Zpět / Znovu). True = places to be written. */
  edited(replay = false): boolean {
    return this.follow(true, replay);
  }

  /** Nothing was edited: the marks made or changed since are taken in. */
  look() {
    this.follow(false, false);
    const p = this.host.project();
    putMarks(p, (key, m) => {
      const k = this.known.get(key);
      if (!k) this.known.set(key, { at: placeOf(m), doc: m.start });
      else if (k.at.start !== m.start || k.at.end !== m.end || k.at.blockId !== m.blockId || k.at.quote !== m.quote) {
        // (Off its words till now: an edit of the note saved it where it was shown.)
        const text = k.at.blockId === m.blockId && k.at.quote === m.quote ? this.host.text(m.blockId) : undefined;
        if (text !== undefined && !isAt(text, k.at)) k.guessed = true;
        k.at = placeOf(m);
      }
      followTo(m.id, placeOf(m));
      return null;
    });
  }

  /** The marks `keys` went with a text moved to another element: their places are for `text` already. */
  moved(keys: ReadonlySet<string>, text: (id: string) => string | undefined) {
    if (!keys.size) return;
    putMarks(this.host.project(), (key, m) => {
      const t = keys.has(key) ? text(m.blockId) : undefined;
      if (t !== undefined) this.ahead.set(key, t);
      return null;
    });
  }

  /**
   * Another version of the project was put in, its script `blocks` is shown next (a branch's merge, a choice in Konflikty):
   * the marks whose places came with it are for its texts already – where it brought the text too; else they stay where
   * they are here. Call right before that text is shown.
   */
  arrived(blocks: readonly { id: string; text: string }[]) {
    const texts = new Map(blocks.map((b) => [b.id, b.text]));
    putMarks(this.host.project(), (key, m) => {
      const was = this.known.get(key)?.at;
      const [a, b] = [this.texts.get(m.blockId), texts.get(m.blockId)];
      if (b === undefined || !m.quote || (was && was.start === m.start && was.blockId === m.blockId)) return null;
      const here = was && was.blockId === m.blockId && was.quote === m.quote && a !== undefined && isAt(a, was);
      if (here && (a === b || !isAt(b, m))) return was;
      if (!isAt(b, m)) return null;
      this.ahead.set(key, b);
      // (Zpět of it: where it was.)
      if (here) this.remember(m.blockId, `${this.host.history().at}\n${a}`, key, was.start);
      return null;
    });
  }

  private reset(p: Project) {
    this.p = p;
    for (const x of [this.texts, this.ahead, this.known, this.memory, this.stepOf, this.owed, this.awaited, this.late, this.past]) x.clear();
    this.from = this.clock();
    followTo(null);
    this.open = this.force = false;
  }

  /** The elements with marks whose text is another one now: before and after. */
  private changes(p: Project): Map<string, { a: string; b: string }> {
    const out = new Map<string, { a: string; b: string }>();
    for (const [id, a] of this.texts) {
      const b = this.host.text(id);
      if (b !== undefined && b !== a) out.set(id, { a, b });
    }
    // An element marked since: its text is the one the project had until now.
    let had: Map<string, string> | null = null;
    for (const list of [p.notes, p.research?.cites, p.bible.marks])
      for (const { blockId: id } of list ?? []) {
        if (this.texts.has(id)) continue;
        const b = this.host.text(id);
        if (b === undefined) continue;
        had ??= new Map(p.blocks.map((x) => [x.id, x.text]));
        const a = had.get(id) ?? b;
        this.texts.set(id, b);
        if (a !== b) out.set(id, { a, b });
      }
    for (const [id, { b }] of out) this.texts.set(id, b);
    return out;
  }

  private follow(local: boolean, replay: boolean): boolean {
    const p = this.host.project();
    if (p !== this.p) this.reset(p);
    const changed = this.changes(p);
    let owes = false;
    if (changed.size) {
      const seen = new Set<string>();
      const carets = new Map<string, number | undefined>();
      const caretIn = (id: string) => {
        if (!carets.has(id)) carets.set(id, this.host.caret(id));
        return carets.get(id);
      };
      const next = (key: string, m: Place): Place | null => {
        const c = changed.get(m.blockId);
        const a = this.ahead.get(key) ?? c?.a;
        if (!c || a === undefined || a === c.b) return null;
        return this.next(key, m, a, c.b, replay, local && !replay ? () => caretIn(m.blockId) : undefined);
      };
      putMarks(p, (key, m) => {
        seen.add(key);
        const to = next(key, m);
        const { a, b } = changed.get(m.blockId) ?? {};
        if (a === undefined || b === undefined) return null;
        const k = this.of(key, m);
        this.others(k, m, this.ahead.get(key) ?? a, b, k.doc, (to ?? m).start);
        if (k.guessed || k.lost || !isAt(b, to ?? m)) delete k.sure;
        if (k.guessed) this.keepText(m.blockId, a, b);
        k.at = to ?? placeOf(m);
        followTo(m.id, k.at);
        if (this.ahead.has(key)) {
          delete k.lost;
          delete k.alt;
        }
        if (local) {
          if (to ? to.start !== m.start || to.end !== m.end : !isAt(b, m)) {
            if (k.guessed && k.yields !== undefined && this.clock() - k.yields < GONE_MS) this.awaited.add(key);
            else {
              this.owed.add(key);
              this.awaited.delete(key);
              owes = true;
            }
          }
        }
        return to;
      });
      this.followRemoved(seen, next);
      for (const id of changed.keys()) this.stepOf.set(id, this.stepNo);
    }
    this.ahead.clear();
    return owes;
  }

  private of(key: string, m: Place): Known {
    let k = this.known.get(key);
    if (!k) this.known.set(key, (k = { at: placeOf(m), doc: m.start }));
    return k;
  }

  /** Marks not in the project now (a step may bring them back) go with their text too. */
  private followRemoved(seen: ReadonlySet<string>, next: (key: string, m: Place) => Place | null) {
    for (const [key, k] of this.known) {
      if (seen.has(key)) continue;
      const to = next(key, k.at);
      if (!to) continue;
      k.at = to;
      followTo(idOf(key), to);
    }
  }

  /** Where a mark of the text `a` is in `b`; null = it stays as it is. */
  private next(key: string, m: Place, a: string, b: string, replay: boolean, caret?: () => number | undefined): Place | null {
    // (A note put on a line, not on words: it stays there.)
    if (!m.quote) return null;
    const k = this.of(key, m);
    const exact = isAt(a, m);
    const { at, from: last } = this.host.history();
    if (exact && (replay || this.stepOf.get(m.blockId) !== this.stepNo)) this.remember(m.blockId, `${last}\n${a}`, key, m.start);
    if (replay) {
      const start = this.memory.get(m.blockId)?.get(`${at}\n${b}`)?.get(key);
      if (start !== undefined && isAt(b, m, start)) {
        delete k.lost;
        delete k.alt;
        return this.at(m, start);
      }
    }
    // Rewritten words that are there again.
    if (k.lost) {
      const { text, start } = k.lost;
      const back = text === b ? { start, sure: true } : carry(start, start + m.quote.length, m.quote, text, b);
      if (back?.sure) {
        delete k.lost;
        return this.at(m, back.start);
      }
    }
    if (exact || !k.lost) {
      // (A place of an older app is only near its words.)
      const from = exact ? m : anchorCite(a, m);
      if (!from) return null;
      if (!exact) k.guessed = true;
      const to = carry(from.start, from.end, m.quote, a, b, caret);
      if (to) {
        if (k.alt !== undefined) k.alt += to.start - from.start;
        return { ...placeOf(m), start: to.start, end: to.start + from.end - from.start };
      }
      if (m.quote && !k.lost) k.lost = { text: a, start: from.start };
      return null;
    }
    // Still rewritten: where the words were goes with the text (a note is on its whole line then).
    if (m.start === 0 && m.end === a.length) return null;
    const to = carry(m.start, m.end, '', a, b, caret);
    return to && to.start !== m.start ? putAt(m, to.start) : null;
  }

  /**
   * Where a device that opened the project with the shared place `doc` may take the mark of the text `a` to be in `b` – not on
   * `own`: those places are only guesses (#849).
   */
  private others(k: Known, m: Place, a: string, b: string, doc: number | undefined, own: number) {
    const len = m.quote.length;
    if (!len || (doc === undefined && !k.guesses)) return;
    const near = (text: string) => (doc === undefined ? null : anchorCite(text, { start: doc, end: doc + len, quote: m.quote }));
    const was = [...(k.guesses ?? []), near(a)?.start].filter((x): x is number => x !== undefined);
    const now: (number | undefined)[] =
      a === b
        ? was
        : was.flatMap((x) => {
            const c = carry(x, x + len, m.quote, a, b);
            return c ? [c.start, c.alt] : [];
          });
    const all = [...new Set([...now, near(b)?.start])].filter((x): x is number => x !== undefined && x !== own);
    if (all.length) k.guesses = all.slice(-GUESSES_MAX);
    else delete k.guesses;
  }

  private keepText(id: string, a: string, b: string) {
    const texts = this.past.get(id) ?? [a];
    if (texts[texts.length - 1] !== b) texts.push(b);
    this.past.set(id, texts.slice(-PAST_MAX));
  }
  /**
   * The place `m` is of a text this element had since the guess was written: where it is in the last one. More than one such place
   * = not `sure`: `own` when it is among them, else `m` as it is, when it holds.
   */
  private fromPast(m: Place, own?: number): { start: number; sure: boolean } | null {
    const texts = this.past.get(m.blockId) ?? [];
    const found = new Set<number>();
    for (let i = 0; i < texts.length; i++) {
      if (!isAt(texts[i], m)) continue;
      let start: number | undefined = m.start;
      for (let j = i; start !== undefined && j + 1 < texts.length; j++) start = carry(start, start + m.quote.length, m.quote, texts[j], texts[j + 1])?.start;
      if (start !== undefined) found.add(start);
    }
    if (own !== undefined && found.has(own)) return { start: own, sure: true };
    if (!found.size) return null;
    // (Of a very long writing the first texts are not here any more.)
    if (found.size === 1 && texts.length < PAST_MAX) return { start: [...found][0], sure: true };
    return { start: found.has(m.start) ? m.start : [...found][0], sure: false };
  }
  /** What was believed of a mark is not right: Zpět does not put it back there. */
  private forget(key: string, id: string) {
    for (const of of this.memory.get(id)?.values() ?? []) of.delete(key);
  }

  /** (A note whose words were rewritten held its whole line in an older app: its length is that of its words again.) */
  private at(m: Place, start: number): Place {
    return m.quote ? { ...placeOf(m), start, end: start + m.quote.length } : putAt(m, start);
  }

  private remember(id: string, state: string, key: string, start: number) {
    let of = this.memory.get(id);
    if (!of) this.memory.set(id, (of = new Map()));
    const was = of.get(state) ?? new Map<string, number>();
    of.delete(state); // (the last ones used stay)
    of.set(state, was.set(key, start));
    if (of.size > TEXTS_MAX) of.delete(of.keys().next().value!);
  }

  /**
   * Collaborators' changes were taken into the project and shown (`look` right before that). The places here go on with
   * their text; the shared ones count for marks new or moved to another element, where this device cannot tell, and when
   * somebody wrote them knowing the whole text. `live` = a change of the document shown (else it was only opened now).
   * `record` null = two versions of the project were merged here: this device writes the places.
   * True = places to be written by this device.
   */
  remote(record: PlaceRecord | null, live = true): boolean {
    const p = this.host.project();
    if (p !== this.p) this.reset(p);
    if (!live) this.from = this.clock();
    const a = new Map(this.texts);
    const b = new Map<string, string | undefined>();
    const textOf = (id: string) => (b.has(id) ? b.get(id) : (b.set(id, this.host.text(id)), b.get(id)));
    let owes = false;
    const seen = new Set<string>();
    putMarks(p, (key, m) => {
      seen.add(key);
      const k = this.known.get(key);
      const now = textOf(m.blockId);
      if (!k || k.at.blockId !== m.blockId || k.at.quote !== m.quote) {
        this.known.set(key, { at: placeOf(m), doc: m.start });
        followTo(m.id, placeOf(m));
        this.owed.delete(key);
        this.awaited.delete(key);
        return null;
      }
      // (Its element was deleted: the place is kept for the text it had.)
      const was = a.get(m.blockId) ?? now;
      const exact = was !== undefined && isAt(was, k.at);
      const { start } = k.at;
      const waited = this.awaited.has(key);
      const told = () => !k.lost && !k.guessed && (!k.unsure || !!k.confirmed);
      const settled = this.clock() - this.from >= SETTLED_MS;
      // Known for sure till now (moved by what was written here, or as it was in the shared document for long enough).
      const sure = live && exact && told() && (!!k.sure || (!waited && settled));
      // (Moved by what was written here, but from a place this device has only since a moment ago: put right once, then not.)
      const trust = sure ? REFUSED_MAX : live && exact && told() && this.owed.has(key) ? 1 : 0;
      const to = now === undefined ? k.at : this.agreed(key, k, m, was ?? now, now, record, live, trust);
      if (sure && told() && now !== undefined && isAt(now, to)) k.sure = true;
      else delete k.sure;
      k.at = placeOf(to);
      followTo(m.id, k.at);
      if (to.start === m.start && to.end === m.end) {
        this.awaited.delete(key);
        this.owed.delete(key);
      } else if (!record) {
        this.owed.add(key);
        owes = true;
      } else if (this.owed.has(key)) owes = true;
      else this.awaited.add(key);
      // Known for sure: it was as in the shared document until this text came, and nothing had to be guessed since.
      const known = this.awaited.has(key) && (!waited || this.late.has(key)) && exact && told() && now !== undefined && isAt(now, to);
      const found = !!k.found && this.awaited.has(key) && now !== undefined && isAt(now, to);
      if (known ? !this.late.has(key) && (was === now || !settled) : !found) this.late.delete(key);
      else if (known && was !== now) {
        // (Written after the words: the places are still the other one's to write.)
        const by = to.start === start ? this.late.get(key)?.by : this.host.senders?.();
        this.late.set(key, { by: by ?? new Set() });
      }
      return k.at;
    });
    this.followRemoved(seen, (key, m) => {
      const [was, now] = [a.get(m.blockId), textOf(m.blockId)];
      return was === undefined || now === undefined || was === now ? null : this.next(key, m, was, now, false);
    });
    for (const id of [...this.texts.keys(), ...b.keys()]) {
      const t = textOf(id);
      if (t !== undefined) this.texts.set(id, t);
    }
    this.ahead.clear();
    return owes;
  }

  /** The place of a mark both here (`k.at`, in the text `a`, others' guesses put right `trust` times at most) and in the shared document (`m`), in the text `b`. */
  private agreed(key: string, k: Known, m: Place, a: string, b: string, record: PlaceRecord | null, live: boolean, trust: number): Place {
    if (!m.quote) return m;
    const own = k.at;
    const shared = isAt(b, m);
    const before = k.doc;
    k.doc = m.start;
    if (k.lost) {
      const { text, start } = k.lost;
      const back = text === b ? { start, sure: true } : carry(start, start + m.quote.length, m.quote, text, b);
      if (back?.sure) {
        delete k.lost;
        return this.at(m, back.start);
      }
    }
    const exact = isAt(a, own);
    if (!exact && !k.lost) {
      // Not known here: the shared place counts when somebody wrote one that holds; without an edit nothing is changed (#849).
      const wrote = shared && (!live || m.start !== before);
      if (wrote) delete k.guessed;
      if (wrote || !live || a === b) return m;
      k.guessed = true;
    }
    // (A place of an older app is only near its words.)
    const from = exact ? own : k.lost ? null : anchorCite(a, own);
    const to = !from ? null : a === b ? { start: from.start, sure: true } : carry(from.start, from.end, m.quote, a, b);
    if (!from || !to) {
      if (from) k.lost ??= { text: a, start: from.start };
      return shared ? m : own;
    }
    if (k.alt !== undefined) k.alt += to.start - from.start;
    this.others(k, m, a, b, before, to.start);
    const told = to.sure && (a === b || onePiece(a, b));
    if (!told) {
      k.unsure = true;
      delete k.confirmed;
      k.alt = to.alt;
      k.since = this.clock();
    }
    // (Asked for only when needed: it goes through the script.)
    const recordOf = () => record?.(this.shared(key), m.blockId) ?? null;
    if (k.guessed && a !== b) this.keepText(m.blockId, a, b);
    if (k.guessed && live && m.start !== before && !(k.found && m.start === to.start)) {
      const wrote = recordOf();
      if (wrote && wrote !== 'mine' && (wrote !== 'fresh' || !shared)) {
        // Only found here, and written by another one that did not know the last of this text: that one puts it right again.
        k.yields = this.clock();
        this.owed.delete(key);
        this.forget(key, m.blockId);
        const at = this.fromPast(m, k.found ? to.start : undefined);
        k.found = !!at?.sure;
        if (k.found) this.late.set(key, { by: this.host.senders?.() ?? new Set() });
        return this.at(m, at?.start ?? to.start);
      }
    }
    if (m.start === to.start && m.end === to.start + m.quote.length) {
      // (Never when the same words stand side by side: the other one may have only guessed as well.)
      if (live && k.unsure && k.alt === undefined && m.start !== before && recordOf() === 'fresh') k.confirmed = true;
      // (Found here only as the nearest one, and now written by another device.)
      if (live && k.guessed && m.start !== before && recordOf() !== 'mine') {
        delete k.guessed;
        delete k.yields;
        delete k.found;
      }
      return m;
    }
    const by = recordOf();
    // Written by somebody since the last time – who knew the whole text, or better than this device does.
    const doubt = k.unsure || k.guessed;
    const theirs = live ? by !== 'mine' && m.start !== before && (by === 'fresh' || doubt || k.alt === m.start) : !told;
    // … or by one that opened the project before the right place was written, and only found the nearest same words (#849).
    const guess = live && told && !!by && by !== 'mine' && m.start !== before && !!k.guesses?.includes(m.start) && (k.refused ?? 0) < trust;
    if (shared && theirs && !guess) {
      this.forget(key, m.blockId);
      delete k.yields;
      delete k.found;
      delete k.unsure;
      delete k.guessed;
      delete k.alt;
      delete k.since;
      return m;
    }
    // (Written by this device, or by one that did not know what was written here: this one puts it right – unless the one
    // who writes now does it first. Opened now: only a shared place that is not on
    // the words; any other one is left.)
    if (guess) k.refused = (k.refused ?? 0) + 1;
    if (live ? by === 'mine' || (by === 'apart' && !doubt) || guess : !shared && told) {
      this.owed.add(key);
      this.awaited.delete(key);
      k.since = this.clock();
    }
    return this.at(m, to.start);
  }

  /** The key of a mark's item in the shared document. */
  private shared(key: string): string {
    const at = key.indexOf(':');
    return `${Object.keys(COLS).find((c) => COLS[c] === key.slice(0, at))}/${idOf(key)}`;
  }

  // ------------------------------------------------------------------ writing into the shared document

  /** The new place of the item `k` of the shared document is not written now. */
  hold(k: string): boolean {
    const at = k.indexOf('/');
    const key = `${COLS[k.slice(0, at)]}:${k.slice(at + 1)}`;
    if (this.owed.has(key)) return !this.open || this.doubted(key);
    // (Words rewritten by somebody else: each device shows the note on the whole line by itself.)
    return this.awaited.has(key) || !!this.known.get(key)?.lost;
  }
  private doubted(key: string): boolean {
    const since = this.known.get(key)?.since;
    return !this.force && since !== undefined && this.clock() - since < WAIT_MS;
  }
  /** Some places are waited for that this device could write itself (#817). */
  waits(): boolean {
    return this.late.size > 0;
  }
  /**
   * The places the one who wrote has not written for a long time, and is not connected any more (`peers` = who is, `me` = this
   * device's connection, `hidden` = its window is): from now on this device's to write. True = there are some.
   */
  takeOver(peers: readonly string[], me: string, hidden = false): boolean {
    const now = this.clock();
    const wait = GONE_MS + peers.filter((id) => id < me).length * TURN_MS;
    const slept = now - this.looked > (hidden ? LOOK_GAP_HIDDEN_MS : LOOK_GAP_MS);
    this.looked = now;
    let owes = false;
    for (const [key, l] of this.late) {
      const at = this.known.get(key)?.at;
      if (!this.awaited.has(key) || !at || !isAt(this.host.text(at.blockId) ?? '', at) || !l.by.size || l.by.has('')) {
        this.late.delete(key);
        continue;
      }
      if (peers.some((id) => l.by.has(id))) {
        delete l.gone;
        continue;
      }
      if (slept) l.gone = now;
      l.gone ??= now;
      if (now - l.gone < wait) continue;
      this.late.delete(key);
      this.awaited.delete(key);
      this.owed.add(key);
      owes = true;
    }
    return owes;
  }
  /** The places moved here may be written now; false = some wait for a collaborator writing there (`all` = no more). */
  release(all = false): boolean {
    this.open = true;
    this.force = all;
    return ![...this.owed].some((k) => this.doubted(k));
  }
  /** They were written. */
  sent() {
    for (const key of [...this.owed]) {
      if (this.doubted(key)) continue;
      this.owed.delete(key);
      const k = this.known.get(key);
      if (!k) continue;
      k.doc = k.at.start;
      const text = k.guessed ? this.host.text(k.at.blockId) : undefined;
      if (text !== undefined) this.past.set(k.at.blockId, [text]);
      delete k.unsure;
      delete k.alt;
      delete k.since;
    }
    this.open = this.force = false;
  }
}
