/**
 * Cut and pasted in the same project = moved (#804, D-286): the paragraphs cut whole come back with their ids, so all that
 * points to them (synopsis, notes, citations, breakdown, shots, plan, cards, numbers …) is theirs again. Here: what a
 * paragraph gone for a while would lose meanwhile, and what else in the project points to one.
 *
 * Pure logic (no DOM).
 */
import type { CutTies, StepScripts, StepSide } from './editor';
import { placeOf, type Place } from './research';
import type { Revisions } from './revisions';
import { linkTotal, sceneLinkCounts } from './scenelinks';
import { diffShots, orphanMode, shotEntries, type ShotStep } from './shots';
import type { Project, Shot } from './types';
import { sceneKey } from './workdata';

/** Of the paragraphs `texts` those that will read so after a step of Zpět / Znovu (all of them outside a step). */
export function sameAfter(texts: ReadonlyMap<string, string>, on?: StepScripts): Map<string, string> {
  if (!on) return new Map(texts);
  const next = new Map(on.next.map((b) => [b.id, b.text]));
  return new Map([...texts].filter(([id, text]) => next.get(id) === text));
}

/**
 * Where the notes, citations and breakdown marks of the paragraphs are now. The result puts those of the paragraphs asked
 * for back there: a note of an emptied paragraph is kept at its start, and would come back to the first of the same words.
 * One put elsewhere meanwhile stays. True = a place changed.
 */
export function markPlaces(p: Project, ids: ReadonlySet<string>): (q: Project, back: ReadonlySet<string>) => boolean {
  type Mark = Place & { id: string };
  const kinds = (q: Project): [string, readonly Mark[]][] => [['note', q.notes], ['cite', q.research?.cites ?? []], ['mark', q.bible.marks ?? []]];
  const was = new Map<string, Place>();
  for (const [kind, list] of kinds(p)) for (const m of list) if (ids.has(m.blockId)) was.set(`${kind}:${m.id}`, placeOf(m));
  return (q, back) => {
    let changed = false;
    const to = <T extends Mark>(kind: string, m: T): Place | null => {
      const w = was.get(`${kind}:${m.id}`);
      if (!w || !back.has(w.blockId) || m.blockId !== w.blockId || m.quote !== w.quote || (m.start === w.start && m.end === w.end)) return null;
      changed = true;
      return w;
    };
    // (A note is written into – its open dialog holds it; the other lists are new ones, as in anchormove.ts.)
    for (const n of q.notes) Object.assign(n, to('note', n));
    const moved = <T extends Mark>(kind: string, list: readonly T[]): T[] => list.map((m) => ({ m, w: to(kind, m) })).map(({ m, w }) => (w ? { ...m, ...w } : m));
    if (q.research?.cites.length) q.research.cites = moved('cite', q.research.cites);
    if (q.bible.marks?.length) q.bible.marks = moved('mark', q.bible.marks);
    return changed;
  };
}

/** The shots deleted with their scenes by the edits here (the option „Smazat se scénou“, D-144) – a scene pasted back has them again. */
export class DeletedShots {
  private lost = new Map<string, Shot>();
  /** The shots an edit deleted: the lists before and after it. */
  add(before: readonly Shot[], after: readonly Shot[]) {
    const stay = new Set(after.map((s) => s.id));
    for (const s of before) if (!stay.has(s.id)) this.lost.set(s.id, s);
  }
  /** What was deleted with these scenes before is no longer theirs (they are being cut anew). */
  forget(scenes: ReadonlySet<string>) {
    for (const [id, s] of this.lost) if (scenes.has(s.sceneId)) this.lost.delete(id);
  }
  clear() {
    this.lost.clear();
  }
  /** The shots these scenes have now go with them (a step of Zpět / Znovu). */
  keep(p: Project, scenes: ReadonlySet<string>) {
    for (const s of p.shots ?? []) if (scenes.has(s.sceneId)) this.lost.set(s.id, s);
  }
  /** Gives the scenes their shots back; null = none was deleted. */
  back(p: Project, scenes: ReadonlySet<string>): ShotStep | null {
    const have = new Set((p.shots ?? []).map((s) => s.id));
    const add = [...this.lost.values()].filter((s) => scenes.has(s.sceneId) && !have.has(s.id));
    this.forget(scenes); // (theirs again: one deleted by the user from now on is not given back)
    if (!add.length) return null;
    const was = shotEntries(p);
    p.shots = [...(p.shots ?? []), ...add];
    return diffShots(was, shotEntries(p));
  }
}

export interface CutHost {
  project(): Project;
  revisions: Pick<Revisions, 'cutOut' | 'handAnchor'>;
  shots: DeletedShots;
  /** A change of the shots as a part of a step. */
  shotSide(step: ShotStep): StepSide;
  /** A mark changed: it is sent with the text. */
  marked(): void;
  /** The shots deleted with the scenes are back. */
  shotsBack(): void;
}

/** What the app keeps of the paragraphs being cut, until they are pasted back. */
export function cutTies(h: CutHost, paras: readonly { id: string; text: string }[]): CutTies {
  const texts = new Map(paras.map((x) => [x.id, x.text]));
  const ids: ReadonlySet<string> = new Set(texts.keys());
  const marks = h.revisions.cutOut(texts);
  const places = markPlaces(h.project(), ids);
  h.shots.forget(ids);
  const moved = (...changed: boolean[]) => changed.includes(true) && h.marked();
  /** The locked page that began with the paragraph `from`, now with `to`. */
  let handed: { from: string; to: string; at?: number } | null = null;
  /** The scenes the step takes away: the option deletes their shots. */
  const gone = (of: Iterable<string>, on?: StepScripts) => new Set(on && orphanMode(h.project()) === 'delete' ? [...of].filter((id) => !on.next.some((b) => b.id === id)) : []);
  return {
    free: (id) => !h.project().stash?.paras.some((x) => x.id === id),
    cut: {
      undo: (on) => {
        h.shots.forget(ids);
        moved(marks.undo(on), places(h.project(), new Set(sameAfter(texts, on).keys())));
      },
      redo: (on) => h.shots.keep(h.project(), gone(ids, on)),
    },
    back: (back) => {
      const own = marks.back(back);
      const read = new Map([...texts].filter(([id]) => back.has(id)));
      const step = h.shots.back(h.project(), back);
      const side = step && h.shotSide(step);
      if (step) h.shotsBack();
      let first = true;
      return {
        undo: (on) => {
          if (side) h.shots.keep(h.project(), gone(back, on));
          side?.undo(on);
          moved(own.undo(on));
        },
        redo: (on) => {
          if (!first) {
            h.shots.forget(back);
            side?.redo(on);
          }
          first = false;
          moved(own.redo(on), places(h.project(), new Set(sameAfter(read, on).keys())));
        },
      };
    },
    place: (from, to, over) => {
      const at = h.project().pageLock?.pages.find((x) => x.b === from)?.o;
      const done = h.revisions.handAnchor(from, to, over);
      if (!over) handed = done ? { from, to, at } : null;
      moved(done);
    },
    home: (under, back) => {
      // (Still as it was given: the pages were not locked anew meanwhile.)
      if (handed?.to === under && back.has(handed.from) && h.project().pageLock?.pages.find((x) => x.b === under)?.o === 0) moved(h.revisions.handAnchor(under, handed.from, false, handed.at));
    },
  };
}

/** Whether anything of the project outside the script points to the paragraph: an empty one is then not taken away by a paste. */
export function pointedTo(p: Project, id: string): boolean {
  return (
    linkTotal(sceneLinkCounts(p, id)) > 0 ||
    p.sceneLock.numbers[id] !== undefined ||
    !!p.shots?.some((s) => s.sceneId === id) ||
    !!p.research?.cites.some((c) => c.blockId === id) ||
    !!p.research?.notes.some((n) => n.links.some((l) => l.k === 'scene' && l.id === id)) ||
    !!p.bible.marks?.some((m) => m.blockId === id) ||
    !!p.alts?.some((a) => a.b === id) ||
    !!p.translations?.some((t) => t.b === id) ||
    p.work?.marks[sceneKey(id)] !== undefined ||
    !!p.work?.tasks.some((t) => t.ref?.k === 'scene' && t.ref.id === id)
  );
}
