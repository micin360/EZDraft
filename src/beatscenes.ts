/**
 * Cards and the script (Beat Board stage 3, D-110 / D-112) – pure logic (no DOM, testable in Node).
 *
 * A card covers one scene (`Beat.sceneId`, as before) and optionally further ones, kept apart from the
 * beat in `beatBoard.canvas.scenes` (synchronised as the `bscn` collection). A missing section is
 * UNKNOWN (a file of an older app version): nothing is deleted on its behalf; it becomes known only
 * when the user gives a card a further scene. The script text is never changed here.
 */
import type { Beat, BeatBoardData } from './types';
import { hasOwn, safeKey, SCENE_LIST_MAX } from './types';
import type { SceneInfo } from './scenes';
import { cardTypeOf, sortBeats } from './story';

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

/** Coverage: „Scéna“ cards without an existing scene, scenes without a card (both in their order). */
export function coverage(b: BeatBoardData, scenes: SceneInfo[]): { cards: Beat[]; scenes: SceneInfo[] } {
  const exist = new Set(scenes.map((s) => s.id));
  const covered = new Set<string>();
  for (const x of b.beats) for (const id of scenesOfBeat(b, x)) covered.add(id);
  return {
    cards: sortBeats(
      b,
      b.beats.filter((x) => cardTypeOf(b, x.id) === 'scene' && !scenesOfBeat(b, x).some((id) => exist.has(id))),
    ),
    scenes: scenes.filter((s) => !covered.has(s.id)),
  };
}

/** Short label of a card's scenes, e.g. "Sc. 3" or "Sc. 3, 5, 7" (only scenes that exist). */
export function sceneLabelOf(b: BeatBoardData, beat: Beat, label: ReadonlyMap<string, string>): string {
  const parts = scenesOfBeat(b, beat)
    .map((id) => label.get(id))
    .filter((x): x is string => !!x);
  return parts.length ? `Sc. ${parts.join(', ')}` : '';
}
