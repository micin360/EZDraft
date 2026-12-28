/**
 * Marks of the script's text – ScriptNotes, citations, marks of the scene breakdown – stay on their words while the text
 * around them is edited (#805). Every edit of an element moves the places in it by exactly what changed before them; the
 * words are looked for (`anchorCite`, `ScriptNotes.reanchor`) only where that is not known: a project of an older app,
 * words somebody rewrote. What cannot be told stays where it is.
 *
 * In a shared project each device moves the places with the text it gets, by itself. Only the one who wrote writes the
 * new places down, after a pause (`CloudController.placesMoved`); a device that only reads writes nothing.
 *
 * Pure logic (no DOM); the move of a text to another element is `anchormove.ts`.
 */
import { carry, putMarks, type Mark } from './anchormove';
import { anchorCite, followGone, placeOf, type Place } from './research';
import type { Project } from './types';

export interface MarkFollowHost {
  project(): Project;
  /** The text of an element as it is shown now; undefined = it is not in the script. */
  text(id: string): string | undefined;
  /** Where the caret is in an element (nothing selected). */
  caret(id: string): number | undefined;
}
/** Who wrote a mark's version in the shared document last (`SyncEngine.placeRecord`); null = not shared. */
export type PlaceRecord = (key: string, block: string) => 'mine' | 'fresh' | 'stale' | 'apart' | null;

/** What is known of a mark. */
interface Known {
  at: Place;
  /** Its words were rewritten: the last text they were in, and where. */
  lost?: { text: string; start: number };
  /** A collaborator's edit beside its words, which may be here as well; `since` = when it came. */
  alt?: number;
  since?: number;
  /** The place was taken from the shared document or is not sure, and nothing was written there here since: theirs counts. */
  theirs?: boolean;
}

/** Texts of an element whose places are remembered for Zpět / Znovu. */
const TEXTS_MAX = 300;
/** How long the one who wrote beside a mark is waited for before this device's own place of it is written. */
const DOUBT_MS = 5_000;
const COLS: Record<string, string> = { notes: 'note', rcite: 'cite', bmark: 'mark' };
const isAt = (text: string, m: Place, start = m.start): boolean => !m.quote || (start === m.start ? text.slice(m.start, m.end) === m.quote : text.startsWith(m.quote, start));
const putAt = (m: Place, start: number): Place => ({ ...placeOf(m), start, end: start + m.end - m.start });

export class MarkFollower {
  private p: Project | null = null;
  /** The texts the places are for. */
  private texts = new Map<string, string>();
  /** … of a mark just moved with its text to another element. */
  private ahead = new Map<string, string>();
  private known = new Map<string, Known>();
  /** Element -> its text -> where the marks were in it, for the steps of the history. */
  private memory = new Map<string, Map<string, Map<string, number>>>();
  private stepNo = 0;
  private stepOf = new Map<string, number>();
  /** Marks moved by an edit made here, their places not written yet. */
  private owed = new Set<string>();
  /** Marks moved by an edit of a collaborator, who writes their places. */
  private awaited = new Set<string>();
  private open = false;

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
      if (!k) this.known.set(key, { at: placeOf(m), theirs: true });
      else if (k.at.start !== m.start || k.at.end !== m.end || k.at.blockId !== m.blockId || k.at.quote !== m.quote) k.at = placeOf(m);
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

  private reset(p: Project) {
    this.p = p;
    for (const x of [this.texts, this.ahead, this.known, this.memory, this.stepOf, this.owed, this.awaited]) x.clear();
    this.open = false;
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
        const { b } = changed.get(m.blockId) ?? {};
        if (b === undefined) return null;
        const k = this.of(key, m);
        k.at = to ?? placeOf(m);
        if (local) {
          delete k.theirs;
          if (to ? to.start !== m.start || to.end !== m.end : !isAt(b, m)) {
            this.owed.add(key);
            this.awaited.delete(key);
            owes = true;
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
    if (!k) this.known.set(key, (k = { at: placeOf(m), theirs: true }));
    return k;
  }

  /** Marks not in the project now (a step may bring them back) go with their text too. */
  private followRemoved(seen: ReadonlySet<string>, next: (key: string, m: Place) => Place | null) {
    for (const [key, k] of this.known) {
      if (seen.has(key)) continue;
      const to = next(key, k.at);
      if (!to) continue;
      k.at = to;
      followGone(key.slice(key.indexOf(':') + 1), to);
    }
  }

  /** Where a mark of the text `a` is in `b`; null = it stays as it is. */
  private next(key: string, m: Place, a: string, b: string, replay: boolean, caret?: () => number | undefined): Place | null {
    const k = this.of(key, m);
    const exact = isAt(a, m);
    if (exact && (replay || this.stepOf.get(m.blockId) !== this.stepNo)) this.remember(m.blockId, a, key, m.start);
    if (replay) {
      const start = this.memory.get(m.blockId)?.get(b)?.get(key);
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

  /** (A note whose words were rewritten holds its whole line: its length is that of its words again.) */
  private at(m: Place, start: number): Place {
    return m.quote ? { ...placeOf(m), start, end: start + m.quote.length } : putAt(m, start);
  }

  private remember(id: string, text: string, key: string, start: number) {
    let of = this.memory.get(id);
    if (!of) this.memory.set(id, (of = new Map()));
    const was = of.get(text) ?? new Map<string, number>();
    of.delete(text); // (the last ones used stay)
    of.set(text, was.set(key, start));
    if (of.size > TEXTS_MAX) of.delete(of.keys().next().value!);
  }

  /**
   * Collaborators' changes were taken into the project and shown (`look` right before that). The places here go on with
   * their text; the shared ones count for marks new or moved to another element, and where this device cannot tell.
   * True = a place this device wrote is another one now: to be written again.
   */
  remote(record: PlaceRecord): boolean {
    const p = this.host.project();
    if (p !== this.p) this.reset(p);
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
        this.known.set(key, { at: placeOf(m), theirs: true });
        this.owed.delete(key);
        this.awaited.delete(key);
        return null;
      }
      // (Its element was deleted: the place is kept for the text it had.)
      const to = now === undefined ? k.at : this.agreed(key, k, m, a.get(m.blockId) ?? now, now, record);
      k.at = placeOf(to);
      if (to.start === m.start && to.end === m.end) this.awaited.delete(key);
      else if (this.owed.has(key)) owes = true;
      else this.awaited.add(key);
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

  /** The place of a mark both here (`k.at`, in the text `a`) and in the shared document (`m`), in the text `b`. */
  private agreed(key: string, k: Known, m: Place, a: string, b: string, record: PlaceRecord): Place {
    const own = k.at;
    const shared = isAt(b, m);
    if (k.lost) {
      const { text, start } = k.lost;
      const back = text === b ? { start, sure: true } : carry(start, start + m.quote.length, m.quote, text, b);
      if (back?.sure) {
        delete k.lost;
        return this.at(m, back.start);
      }
    }
    const to = !isAt(a, own) ? null : a === b ? { start: own.start, sure: true } : carry(own.start, own.end, own.quote, a, b);
    if (!to) {
      if (m.quote && isAt(a, own)) k.lost ??= { text: a, start: own.start };
      return shared ? m : own;
    }
    if (k.alt !== undefined) k.alt += to.start - own.start;
    if (to.alt !== undefined) {
      k.alt = to.alt;
      k.since = this.clock();
    } else if (!to.sure) k.theirs = true;
    // (The same place there proves nothing about the other one: it may be put together from two versions.)
    if (m.start === to.start && m.end === to.start + own.end - own.start) return m;
    const by = record(this.shared(key), m.blockId);
    // Theirs: written after all they wrote here, and this device cannot tell or wrote nothing there itself.
    if (shared && (by === null ? !to.sure : by === 'fresh' && (k.theirs || k.alt === m.start))) {
      delete k.alt;
      return m;
    }
    // (Written by this device, or by one that did not know what was written here: this one puts it right.)
    if (by === 'mine' || by === 'apart') {
      this.owed.add(key);
      this.awaited.delete(key);
    }
    return putAt(own, to.start);
  }

  /** The key of a mark's item in the shared document. */
  private shared(key: string): string {
    const at = key.indexOf(':');
    return `${Object.keys(COLS).find((c) => COLS[c] === key.slice(0, at))}/${key.slice(at + 1)}`;
  }

  // ------------------------------------------------------------------ writing into the shared document

  /** The new place of the item `k` of the shared document is not written now. */
  hold(k: string): boolean {
    const at = k.indexOf('/');
    const key = `${COLS[k.slice(0, at)]}:${k.slice(at + 1)}`;
    return this.awaited.has(key) || (this.owed.has(key) && (!this.open || this.doubted(key)));
  }
  private doubted(key: string): boolean {
    const k = this.known.get(key);
    return k?.alt !== undefined && this.clock() - (k.since ?? 0) < DOUBT_MS;
  }
  /** The places moved here may be written now; false = some wait for a collaborator writing beside them. */
  release(): boolean {
    this.open = true;
    return ![...this.owed].some((k) => this.doubted(k));
  }
  /** They were written. */
  sent() {
    this.open = false;
    for (const k of [...this.owed]) if (!this.doubted(k)) this.owed.delete(k);
  }
}
