/**
 * Cards and the script (Beat Board stage 3, D-110 / D-112) – pure logic (no DOM, testable in Node).
 *
 * A card covers one scene (`Beat.sceneId`, as before) and optionally further ones, kept apart from the
 * beat in `beatBoard.canvas.scenes` (synchronised as the `bscn` collection). A missing section is
 * UNKNOWN (a file of an older app version): nothing is deleted on its behalf; it becomes known only
 * when the user gives a card a further scene. The script text is never changed here.
 */
import type { Beat, BeatBoardData, BibleEntity } from './types';
import { hasOwn, safeKey, SCENE_LIST_MAX } from './types';
import type { SceneInfo } from './scenes';
import { cardTypeOf, sortBeats } from './story';
import { chainOf, shownLinks } from './links';
import { stripInvisible } from './shorttext';
import { beatsWithTag, type TagHighlight } from './beattags';
import { samePerson } from './work';
import type { WorkPerson } from './workdata';
import { entityKeys, matchKey } from './bible';

/** Every scene of a card: the main one first, then the further ones (no repeats). */
export function scenesOfBeat(b: BeatBoardData, beat: Beat): string[] {
  const out: string[] = [];
  if (beat.sceneId) out.push(beat.sceneId);
  const more = b.canvas.scenes && hasOwn(b.canvas.scenes, beat.id) ? b.canvas.scenes[beat.id] : [];
  for (const id of more) if (!out.includes(id)) out.push(id);
  return out;
}

/** The further scenes of a card (without the main one). */
export function moreScenes(b: BeatBoardData, beatId: string): string[] {
  const beat = b.beats.find((x) => x.id === beatId);
  return beat ? scenesOfBeat(b, beat).slice(beat.sceneId ? 1 : 0) : [];
}

/**
 * Sets the further scenes of a card (the main one stays in `Beat.sceneId`); an empty list removes the
 * entry. Returns false when the card is gone.
 */
export function setMoreScenes(b: BeatBoardData, beatId: string, ids: string[]): boolean {
  const beat = b.beats.find((x) => x.id === beatId);
  if (!beat || !safeKey(beatId)) return false;
  const list = [...new Set(ids.filter((id) => id && id !== beat.sceneId))];
  // Validation keeps no more (the rest would be lost on the next load without a word).
  if (list.length > SCENE_LIST_MAX) return false;
  if (!list.length) {
    if (b.canvas.scenes && hasOwn(b.canvas.scenes, beatId)) delete b.canvas.scenes[beatId];
    return true;
  }
  (b.canvas.scenes ??= {})[beatId] = list;
  return true;
}

/** Adds a further scene to a card (not the main one, not twice). */
export function addMoreScene(b: BeatBoardData, beatId: string, sceneId: string): boolean {
  const cur = moreScenes(b, beatId);
  const beat = b.beats.find((x) => x.id === beatId);
  if (!beat || !sceneId || cur.includes(sceneId) || beat.sceneId === sceneId) return false;
  if (beat.sceneId && cur.length >= SCENE_LIST_MAX) return false;
  // A card without a main scene gets this one as its main scene (the field every view knows).
  if (!beat.sceneId) {
    beat.sceneId = sceneId;
    return true;
  }
  return setMoreScenes(b, beatId, [...cur, sceneId]);
}

/**
 * Sets the main scene of a card. Unlinking it promotes the first further scene (decision of the owner,
 * 2026-12-16): the list itself is left as it is – the scene now main is shown once (scenesOfBeat) – so
 * this changes only the card, also while the canvas is locked.
 */
export function setMainScene(b: BeatBoardData, beat: Beat, sceneId: string): void {
  const next = sceneId || moreScenes(b, beat.id)[0];
  if (next) beat.sceneId = next;
  else delete beat.sceneId;
}

export function removeMoreScene(b: BeatBoardData, beatId: string, sceneId: string): boolean {
  const cur = moreScenes(b, beatId);
  if (!cur.includes(sceneId)) return false;
  return setMoreScenes(
    b,
    beatId,
    cur.filter((id) => id !== sceneId),
  );
}

/** Cards covering a scene, in story order. */
export function beatsOfScene(b: BeatBoardData, sceneId: string): Beat[] {
  return sortBeats(
    b,
    b.beats.filter((x) => scenesOfBeat(b, x).includes(sceneId)),
  );
}

/**
 * Coverage: „Scéna“ cards without an existing scene, scenes without a card (both in their order). An omitted
 * scene (#355, D-173) is never „without a card“: no card is made for it (its title would read OMITTED).
 */
export function coverage(b: BeatBoardData, scenes: SceneInfo[]): { cards: Beat[]; scenes: SceneInfo[] } {
  const exist = new Set(scenes.map((s) => s.id));
  const covered = new Set<string>();
  for (const x of b.beats) for (const id of scenesOfBeat(b, x)) covered.add(id);
  return {
    cards: sortBeats(
      b,
      b.beats.filter((x) => cardTypeOf(b, x.id) === 'scene' && !scenesOfBeat(b, x).some((id) => exist.has(id))),
    ),
    scenes: scenes.filter((s) => !covered.has(s.id) && !s.omitted),
  };
}

/**
 * Characters who speak in a card's scenes that exist (#165), most of its scenes first, then
 * alphabetically. A card without an existing scene knows no characters.
 */
export function charactersOfBeat(b: BeatBoardData, beat: Beat, scenes: readonly SceneInfo[]): string[] {
  const byId = new Map(scenes.map((s) => [s.id, s]));
  const n = new Map<string, number>();
  for (const id of scenesOfBeat(b, beat)) for (const c of byId.get(id)?.characters ?? []) n.set(c, (n.get(c) ?? 0) + 1);
  return [...n.entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0], 'cs')).map(([c]) => c);
}

/** Ids of the cards in whose existing scenes a character speaks (#165). */
export function beatsWithCharacter(b: BeatBoardData, scenes: readonly SceneInfo[], name: string): Set<string> {
  const has = new Set(scenes.filter((s) => s.characters.includes(name)).map((s) => s.id));
  return new Set(b.beats.filter((x) => scenesOfBeat(b, x).some((id) => has.has(id))).map((x) => x.id));
}

/**
 * What is highlighted on the Beat Board (#165 / #166): one at a time, kept only in the session. The tags of
 * cards (#257, D-143) add a Bible place, a story value and a line (main or further). A character is one
 * choice (#296): `name` = who speaks in the script, `id` = the Bible character it is (by its name or an alias)
 * – the cards with them in a scene OR in the tags are lit.
 */
export type Highlight = { kind: 'character'; name: string; id?: string } | { kind: 'chain'; id: string } | TagHighlight | WorkHighlight;

/** Cards assigned to a person (`mine` = it is me, „Moje kartičky“) or with a status (#348, D-174). */
export type WorkHighlight = { kind: 'person'; p: WorkPerson; mine?: boolean } | { kind: 'status'; id: string };

/** The cards a work highlight lights: assigned to the person / with the status (their own mark – D-174). */
export function beatsWithWork(b: BeatBoardData, hl: WorkHighlight): Set<string> {
  const out = new Set<string>();
  const marks = b.canvas.work;
  if (!marks) return out;
  for (const beat of b.beats) {
    const m = hasOwn(marks, `c:${beat.id}`) ? marks[`c:${beat.id}`] : undefined;
    if (hl.kind === 'person' ? samePerson(m?.a, hl.p) : m?.s === hl.id) out.add(beat.id);
  }
  return out;
}

/** The Bible character a name of the script is (its name or an alias, D-120 key), if any. */
export function bibleCharacterOf(name: string, entities: readonly BibleEntity[]): BibleEntity | undefined {
  const k = matchKey(name);
  return k ? entities.find((e) => e.kind === 'character' && entityKeys(e).has(k)) : undefined;
}

/** The script's names of a highlighted character: its own and those of its Bible character (aliases). */
export function namesOfCharacter(hl: { name: string; id?: string }, scenes: readonly SceneInfo[], entities: readonly BibleEntity[]): Set<string> {
  const names = new Set(hl.name ? [hl.name] : []);
  const e = hl.id ? entities.find((x) => x.id === hl.id && x.kind === 'character') : undefined;
  if (e) {
    const keys = entityKeys(e);
    for (const s of scenes) for (const c of s.characters) if (keys.has(matchKey(c))) names.add(c);
  }
  return names;
}

/** The cards and links that stay undimmed. */
export interface HighlightSet {
  ids: Set<string>;
  links: Set<string>;
}

/**
 * Cards and links of a highlight; null = nothing to highlight (none, or the chain's card is gone).
 * A link stays lit when both its cards are lit (an open setup: its card, for a character), and every
 * link the chain walked.
 */
export function highlightSet(b: BeatBoardData, scenes: readonly SceneInfo[], hl: Highlight | null, entities: readonly BibleEntity[] = []): HighlightSet | null {
  if (!hl) return null;
  let ids: Set<string>;
  const links = new Set<string>();
  if (hl.kind === 'chain') {
    if (!b.beats.some((x) => x.id === hl.id)) return null;
    const c = chainOf(b, hl.id);
    ids = new Set([hl.id, ...c.before.map((x) => x.id), ...c.after.map((x) => x.id)]);
    for (const id of c.links) links.add(id);
  } else if (hl.kind === 'character') {
    // In a scene (by any of its names) or in the tags (#296).
    ids = new Set();
    for (const n of namesOfCharacter(hl, scenes, entities)) for (const id of beatsWithCharacter(b, scenes, n)) ids.add(id);
    if (hl.id) for (const id of beatsWithTag(b, { kind: 'entity', id: hl.id })) ids.add(id);
  }
  else if (hl.kind === 'person' || hl.kind === 'status') ids = beatsWithWork(b, hl);
  else ids = beatsWithTag(b, hl);
  // An open setup stays lit with its card (everything but a chain, which lights the links it walked).
  for (const l of shownLinks(b)) if (ids.has(l.from) && (l.to === undefined ? hl.kind !== 'chain' : ids.has(l.to))) links.add(l.id);
  return { ids, links };
}

/** Why a card is dimmed by a highlight ('' = it is not). */
export type DimReason = '' | 'no-scene' | 'not-speaking' | 'not-in-chain' | 'no-tag';

export function dimReason(b: BeatBoardData, scenes: readonly SceneInfo[], hl: Highlight | null, set: HighlightSet | null, beat: Beat): DimReason {
  if (!hl || !set || set.ids.has(beat.id)) return '';
  if (hl.kind === 'chain') return 'not-in-chain';
  if (hl.kind !== 'character') return 'no-tag';
  const exist = new Set(scenes.map((s) => s.id));
  return scenesOfBeat(b, beat).some((id) => exist.has(id)) ? 'not-speaking' : 'no-scene';
}

/** Short label of a card's scenes, e.g. "Sc. 3" or "Sc. 3, 5, 7" (only scenes that exist). */
export function sceneLabelOf(b: BeatBoardData, beat: Beat, label: ReadonlyMap<string, string>): string {
  const parts = scenesOfBeat(b, beat)
    .map((id) => label.get(id))
    .filter((x): x is string => !!x);
  return parts.length ? `Sc. ${parts.join(', ')}` : '';
}

/** A card to create for a scene without one (cardsForScenes). */
export interface SceneCard {
  sceneId: string;
  title: string;
  text: string;
  start: number;
  length: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Cards for the scenes no card covers, in script order (nothing is written). Their times keep the
 * script's order on the timeline: a run of uncovered scenes is spread between the cards of the
 * covered scenes around it, by the scenes' relative positions in the script (`spans`, one per scene,
 * see scriptTimeline); with no covered scene at all the script's own positions are used. Everything
 * stays within the timeline (`total` minutes).
 */
export function cardsForScenes(b: BeatBoardData, scenes: SceneInfo[], spans: { start: number; length: number }[], total: number): SceneCard[] {
  const uncovered = new Set(coverage(b, scenes).scenes.map((s) => s.id));
  if (!uncovered.size || total <= 0) return [];
  const last = Math.max(0, r2(total - 0.01));
  // Time of a covered scene = its earliest card (story order).
  const anchor = (i: number): number | undefined => (i >= 0 && i < scenes.length && !uncovered.has(scenes[i].id) ? beatsOfScene(b, scenes[i].id)[0]?.start : undefined);
  const spanStart = (i: number) => spans[i]?.start ?? 0;
  const out: SceneCard[] = [];
  for (let i = 0; i < scenes.length; ) {
    if (!uncovered.has(scenes[i].id)) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < scenes.length && uncovered.has(scenes[j + 1].id)) j++;
    const ta = anchor(i - 1);
    const tb = anchor(j + 1);
    const lo = ta ?? 0;
    const hi = tb ?? total;
    const s0 = i > 0 ? spanStart(i - 1) : 0;
    const s1 = j + 1 < scenes.length ? spanStart(j + 1) : total;
    const n = j - i + 1;
    const times: number[] = [];
    for (let k = 0; k < n; k++) {
      let t: number;
      if (ta === undefined && tb === undefined) t = spanStart(i + k);
      else if (hi > lo) {
        // Relative place of the scene between its neighbours in the script (even spacing if unknown).
        const u = s1 > s0 ? (spanStart(i + k) - s0) / (s1 - s0) : (k + (ta === undefined ? 0 : 1)) / (n + (ta === undefined ? 0 : 1));
        t = lo + (hi - lo) * Math.min(Math.max(u, 0), 1);
        if (ta !== undefined && t <= ta) t = ta + 0.01 * (k + 1);
      } else t = lo + (ta === undefined ? 0 : 0.01 * (k + 1)); // neighbours out of order: right after the previous card
      // Keep the script order among the new cards (rounding never swaps two of them).
      const prev = times[times.length - 1];
      t = r2(Math.max(t, prev === undefined ? 0 : prev + 0.01));
      times.push(t);
    }
    // Past the end of the timeline (or of the room before the next card): pull the run back, 0.01 min
    // apart, but never before the previous card (no room left = the same time as it; sortBeats then
    // decides by lane and id – only on an extremely crowded timeline).
    const cap = Math.min(last, tb !== undefined && tb > lo ? r2(tb - 0.01) : last);
    const floor = ta !== undefined && ta <= last ? ta : 0;
    for (let k = n - 1; k >= 0; k--) {
      const max = k === n - 1 ? cap : r2(times[k + 1] - 0.01);
      if (times[k] > max) times[k] = Math.max(r2(max), floor);
    }
    for (let k = 0; k < n; k++) {
      const s = scenes[i + k];
      const next = k + 1 < n ? times[k + 1] : Math.min(hi, total);
      const room = next - times[k];
      const len = Math.max(0.5, Math.min(spans[i + k]?.length ?? 0.5, room));
      out.push({ sceneId: s.id, title: stripInvisible(s.location.trim() || s.heading).trim(), text: s.synopsis, start: times[k], length: r2(len) });
    }
    i = j + 1;
  }
  return out;
}
