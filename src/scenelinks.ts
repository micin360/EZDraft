/**
 * What points to a scene (its heading's id) from the other parts of the project, and moving it to another
 * scene or dropping it (#245, D-139: „Sloučit“ of a repeated heading). Pure: works on the project given,
 * returns a log that `revertRelink` undoes exactly – only where the data is still as the change left it
 * (a colleague's or a later own edit is never overwritten).
 *
 * Covered: Bible assignments (`bible.links`), strips of the shooting schedule, Beat Board cards
 * (`Beat.sceneId` and the further scenes of a card, `canvas.scenes`), ScriptNotes anchored to the heading,
 * and the locked scene number. Revision marks belong to the heading's own text and stay with it.
 */
import type { Project, SceneEntityLink, StripItem } from './types';

export interface SceneLinkCounts {
  bible: number;
  schedule: number;
  beats: number;
  notes: number;
}

export const linkTotal = (c: SceneLinkCounts) => c.bible + c.schedule + c.beats + c.notes;

/** Cards that have the scene among their further scenes (frozen while the canvas is locked). */
export function moreScenesOf(p: Project, id: string): number {
  const more = p.beatBoard.canvas?.scenes ?? {};
  return Object.values(more).filter((l) => l.includes(id)).length;
}

/** How many links of each kind point to the scene. */
export function sceneLinkCounts(p: Project, id: string): SceneLinkCounts {
  const more = p.beatBoard.canvas?.scenes ?? {};
  return {
    bible: p.bible.links.filter((l) => l.sceneId === id).length,
    schedule: p.schedule.days.reduce((n, d) => n + d.items.filter((it) => it.sceneId === id).length, 0),
    beats: p.beatBoard.beats.filter((b) => b.sceneId === id || (more[b.id] ?? []).includes(id)).length,
    notes: p.notes.filter((n) => n.blockId === id).length,
  };
}

/** „3 přiřazení v Bibli, 1 pruh v natáčecím plánu …“ – only the kinds that are there. */
export function linkSummary(c: SceneLinkCounts): string {
  const part = (n: number, one: string, few: string, many: string) => (n ? `${n} ${n === 1 ? one : n < 5 ? few : many}` : '');
  return [
    part(c.bible, 'přiřazení v Bibli', 'přiřazení v Bibli', 'přiřazení v Bibli'),
    part(c.schedule, 'pruh v natáčecím plánu', 'pruhy v natáčecím plánu', 'pruhů v natáčecím plánu'),
    part(c.beats, 'kartička Beat Boardu', 'kartičky Beat Boardu', 'kartiček Beat Boardu'),
    part(c.notes, 'ScriptNote u záhlaví', 'ScriptNotes u záhlaví', 'ScriptNotes u záhlaví'),
  ]
    .filter(Boolean)
    .join(', ');
}

export type RelinkMode = 'move' | 'drop';

export interface RelinkLog {
  from: string;
  to: string;
  mode: RelinkMode;
  bibleMoved: string[];
  bibleRemoved: { link: SceneEntityLink; index: number }[];
  /** A dropped duplicate's note added to the kept link: its note before and after. */
  bibleNotes: { id: string; before: string; after: string }[];
  stripsMoved: string[];
  stripsRemoved: { dayId: string; index: number; item: StripItem }[];
  /** Cards whose main scene was `from`: their main scene after (undefined = none). */
  beats: { id: string; after?: string }[];
  /** Further scenes of a card: the list before and after (undefined = none). */
  more: { beatId: string; before?: string[]; after?: string[] }[];
  notesMoved: string[];
  /** The locked number taken over by `to` (it had none). */
  number?: string;
}

const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const same = (a?: string[], b?: string[]) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Moves (`move`) what points to scene `from` to scene `to` without duplicates, or drops it (`drop`).
 * Changes `p` in place. ScriptNotes are moved, never dropped: with `drop` they stay as notes of a deleted
 * line (shown so in the panel – a comment of the user is never deleted on its behalf).
 */
export function relinkScene(p: Project, from: string, to: string, mode: RelinkMode, opts: { canvas?: boolean } = {}): RelinkLog {
  const log: RelinkLog = { from, to, mode, bibleMoved: [], bibleRemoved: [], bibleNotes: [], stripsMoved: [], stripsRemoved: [], beats: [], more: [], notesMoved: [] };
  if (from === to) return log;

  // Bible: an entity assigned to both scenes stays once (its note kept, the other one's added).
  const links = p.bible.links;
  for (let i = links.length - 1; i >= 0; i--) {
    const l = links[i];
    if (l.sceneId !== from) continue;
    const kept = mode === 'move' ? links.find((x) => x.sceneId === to && x.entityId === l.entityId) : undefined;
    if (mode === 'drop' || kept) {
      if (kept && l.note.trim() && !kept.note.includes(l.note.trim())) {
        const before = kept.note;
        kept.note = before.trim() ? `${before}\n${l.note.trim()}` : l.note.trim();
        log.bibleNotes.push({ id: kept.id, before, after: kept.note });
      }
      log.bibleRemoved.unshift({ link: clone(l), index: i });
      links.splice(i, 1);
    } else {
      l.sceneId = to;
      log.bibleMoved.push(l.id);
    }
  }

  // Schedule: a scene is planned once – the first scene's strip wins, else the second's becomes its.
  const planned = p.schedule.days.some((d) => d.items.some((it) => it.sceneId === to));
  let taken = planned || mode === 'drop';
  for (const d of p.schedule.days) {
    for (let i = d.items.length - 1; i >= 0; i--) {
      const it = d.items[i];
      if (it.sceneId !== from) continue;
      if (taken) {
        log.stripsRemoved.unshift({ dayId: d.id, index: i, item: clone(it) });
        d.items.splice(i, 1);
      } else {
        it.sceneId = to;
        log.stripsMoved.push(it.id);
        taken = true;
      }
    }
  }

  // Beat Board: the card's main scene, then its further scenes (never twice, never the main one again).
  // Dropped: the first further scene becomes the main one (D-112, as `setMainScene` – the card itself only,
  // so also while the canvas is locked).
  const changedMain = new Set<string>();
  for (const b of p.beatBoard.beats) {
    if (b.sceneId !== from) continue;
    const next = mode === 'move' ? to : (p.beatBoard.canvas?.scenes?.[b.id] ?? []).find((x) => x !== from);
    if (next) b.sceneId = next;
    else delete b.sceneId;
    log.beats.push({ id: b.id, ...(next ? { after: next } : {}) });
    changedMain.add(b.id);
  }
  // `canvas: false` – the canvas is locked (D-090 (4)): its further scenes are frozen, never written (the
  // shared value may be newer); they stay on the deleted scene, as after deleting a scene.
  const more = opts.canvas === false ? undefined : p.beatBoard.canvas?.scenes;
  if (more) {
    for (const beatId of Object.keys(more)) {
      const before = more[beatId];
      const main = p.beatBoard.beats.find((b) => b.id === beatId)?.sceneId;
      // A further scene that became the main one leaves the list too (never both).
      if (!before.includes(from) && !(changedMain.has(beatId) && main && before.includes(main))) continue;
      const list = [...new Set(before.flatMap((x) => (x !== from ? [x] : mode === 'move' ? [to] : [])))].filter((x) => x !== main);
      if (list.length) more[beatId] = list;
      else delete more[beatId];
      log.more.push({ beatId, before: [...before], after: list.length ? [...list] : undefined });
    }
  }

  // ScriptNotes of the heading: to the heading that stays (moved only).
  if (mode === 'move') {
    for (const n of p.notes) {
      if (n.blockId !== from) continue;
      n.blockId = to;
      log.notesMoved.push(n.id);
    }
  }

  // The locked number: the heading that stays had none (it always has one while locked – a safeguard).
  const nums = p.sceneLock.numbers;
  if (mode === 'move' && nums && nums[from] !== undefined && nums[to] === undefined) {
    nums[to] = nums[from];
    log.number = nums[to];
  }
  return log;
}

/**
 * Undoes a relink: each change only where the data is still as the relink left it; what was removed comes
 * back unless it is there again. Changes `p` in place.
 */
export function revertRelink(p: Project, log: RelinkLog, opts: { canvas?: boolean } = {}): void {
  const { from, to } = log;
  const links = p.bible.links;
  for (const id of log.bibleMoved) {
    const l = links.find((x) => x.id === id);
    if (l && l.sceneId === to) l.sceneId = from;
  }
  for (const n of log.bibleNotes) {
    const l = links.find((x) => x.id === n.id);
    if (l && l.note === n.after) l.note = n.before;
  }
  for (const r of log.bibleRemoved) {
    if (links.some((x) => x.id === r.link.id)) continue;
    if (!p.bible.entities.some((e) => e.id === r.link.entityId)) continue; // the entity is gone meanwhile
    if (links.some((x) => x.sceneId === from && x.entityId === r.link.entityId)) continue;
    links.splice(Math.min(r.index, links.length), 0, clone(r.link));
  }

  for (const id of log.stripsMoved) {
    for (const d of p.schedule.days) for (const it of d.items) if (it.id === id && it.sceneId === to) it.sceneId = from;
  }
  const isPlanned = (sid: string) => p.schedule.days.some((d) => d.items.some((it) => it.sceneId === sid));
  for (const r of log.stripsRemoved) {
    const d = p.schedule.days.find((x) => x.id === r.dayId);
    if (!d || p.schedule.days.some((x) => x.items.some((it) => it.id === r.item.id)) || isPlanned(from)) continue;
    d.items.splice(Math.min(r.index, d.items.length), 0, clone(r.item));
  }

  for (const m of log.beats) {
    const b = p.beatBoard.beats.find((x) => x.id === m.id);
    if (b && b.sceneId === m.after) b.sceneId = from;
  }
  // The canvas locked meanwhile: its further scenes stay frozen (D-090 (4)).
  const more = opts.canvas === false ? undefined : p.beatBoard.canvas?.scenes;
  if (more) {
    for (const m of log.more) {
      if (!same(more[m.beatId], m.after)) continue;
      if (m.before?.length) more[m.beatId] = [...m.before];
      else delete more[m.beatId];
    }
  }

  for (const id of log.notesMoved) {
    const n = p.notes.find((x) => x.id === id);
    if (n && n.blockId === to) n.blockId = from;
  }

  if (log.number !== undefined && p.sceneLock.numbers?.[to] === log.number) delete p.sceneLock.numbers[to];
}
