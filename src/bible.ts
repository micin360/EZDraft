/**
 * Project Bible – characters, locations and props with links to scenes.
 * Pure logic (testable without a browser): matching, auto-detection from the script, links.
 */
import { BibleEntity, BibleKind, ProjectBible, SceneEntityLink, uid } from './types';
import { characterName, SceneInfo } from './scenes';
import { stripInvisible } from './shorttext';

export const BIBLE_LABELS: Record<BibleKind, { plural: string; one: string; add: string }> = {
  character: { plural: 'Postavy', one: 'Postava', add: 'Nová postava' },
  location: { plural: 'Lokace', one: 'Lokace', add: 'Nová lokace' },
  // Props and every other item of the scene breakdown (D-171: wardrobe, vehicles, effects …).
  prop: { plural: 'Produkční položky', one: 'Produkční položka', add: 'Nová položka' },
};

export const BIBLE_CATEGORIES: Record<BibleKind, string[]> = {
  character: ['Hlavní', 'Vedlejší', 'Epizodní', 'Komparz', 'Hráčská postava', 'NPC'],
  location: ['Interiér', 'Exteriér', 'Herní úroveň', 'Studio', 'Exteriér – noc'],
  prop: ['Rekvizita', 'Kostým', 'Vozidlo', 'Zbraň', 'Speciální efekt', 'Herní předmět'],
};

/** Comparison key: uppercase, without extensions like (V.O.), extra spaces and invisible characters (characterName, D-120). */
export function matchKey(s: string): string {
  return characterName(s);
}

export function entityKeys(e: BibleEntity): Set<string> {
  return new Set([e.name, ...e.aliases].map(matchKey).filter(Boolean));
}

export function newEntity(kind: BibleKind, name: string, extra: Partial<BibleEntity> = {}): BibleEntity {
  return { id: 'e' + uid(), kind, name: stripInvisible(name).trim(), description: '', category: '', aliases: [], images: [], updatedAt: Date.now(), ...extra };
}

/** Nicer name for an entity created from a script cue ("PETR" -> "Petr", "INT. KAVÁRNA" stays readable). */
export function titleCase(s: string): string {
  return s
    .toLocaleLowerCase('cs')
    .replace(/(^|[\s\-–(])(\p{L})/gu, (_m, a: string, b: string) => a + b.toLocaleUpperCase('cs'));
}

/** Bible entity matching a name (name or alias). */
export function findByName(bible: ProjectBible, kind: BibleKind, name: string): BibleEntity | undefined {
  const k = matchKey(name);
  return bible.entities.find((e) => e.kind === kind && entityKeys(e).has(k));
}

export interface SceneDetection {
  /** Bible entities whose name / alias appears in the scene (characters: cues, location: heading). */
  matched: BibleEntity[];
  /** Names in the scene that are not in the Bible yet. */
  unknown: string[];
}

/** What the script itself says about a scene (character cues, heading location). */
export function detectInScene(scene: SceneInfo, bible: ProjectBible, kind: 'character' | 'location'): SceneDetection {
  const names = kind === 'character' ? scene.characters : scene.location ? [scene.location] : [];
  const matched: BibleEntity[] = [];
  const unknown: string[] = [];
  for (const n of names) {
    const e = findByName(bible, kind, n);
    if (e) {
      if (!matched.includes(e)) matched.push(e);
    } else if (!unknown.includes(n)) unknown.push(n);
  }
  return { matched, unknown };
}

/** Names used in the whole script that the Bible doesn't know yet. */
export function unknownInScript(scenes: SceneInfo[], bible: ProjectBible, kind: 'character' | 'location'): string[] {
  const out: string[] = [];
  for (const s of scenes) for (const n of detectInScene(s, bible, kind).unknown) if (!out.includes(n)) out.push(n);
  return out;
}

export function linksOfScene(bible: ProjectBible, sceneId: string): SceneEntityLink[] {
  return bible.links.filter((l) => l.sceneId === sceneId);
}

export function isLinked(bible: ProjectBible, sceneId: string, entityId: string): boolean {
  return bible.links.some((l) => l.sceneId === sceneId && l.entityId === entityId);
}

export function link(bible: ProjectBible, sceneId: string, entityId: string): boolean {
  if (isLinked(bible, sceneId, entityId)) return false;
  bible.links.push({ id: 'l' + uid(), sceneId, entityId, note: '' });
  return true;
}

export function unlink(bible: ProjectBible, sceneId: string, entityId: string) {
  bible.links = bible.links.filter((l) => !(l.sceneId === sceneId && l.entityId === entityId));
}

export function removeEntity(bible: ProjectBible, id: string) {
  bible.entities = bible.entities.filter((e) => e.id !== id);
  bible.links = bible.links.filter((l) => l.entityId !== id);
  // Its marks in the script go too (D-171); the text stays.
  if (bible.marks) {
    bible.marks = bible.marks.filter((m) => m.entityId !== id);
    if (!bible.marks.length) delete bible.marks;
  }
}

/** Scenes an entity appears in: assigned in the breakdown, and/or detected in the script. */
export function scenesOf(e: BibleEntity, bible: ProjectBible, scenes: SceneInfo[]): { scene: SceneInfo; linked: boolean; detected: boolean }[] {
  const keys = entityKeys(e);
  const out: { scene: SceneInfo; linked: boolean; detected: boolean }[] = [];
  for (const s of scenes) {
    const linked = isLinked(bible, s.id, e.id);
    const detected =
      e.kind === 'character' ? s.characters.some((c) => keys.has(matchKey(c))) : e.kind === 'location' ? !!s.location && keys.has(matchKey(s.location)) : false;
    if (linked || detected) out.push({ scene: s, linked, detected });
  }
  return out;
}

/**
 * Creates Bible entries for names found in the script and links every detected
 * character / location to its scenes. Returns how many entries and links were added.
 */
export function linkAllDetected(bible: ProjectBible, scenes: SceneInfo[], kinds: ('character' | 'location')[] = ['character', 'location']) {
  let created = 0;
  let linked = 0;
  for (const kind of kinds) {
    for (const s of scenes) {
      const d = detectInScene(s, bible, kind);
      for (const n of d.unknown) {
        const e = newEntity(kind, titleCase(n), { aliases: [n] });
        bible.entities.push(e);
        d.matched.push(e);
        created++;
      }
      for (const e of d.matched) if (link(bible, s.id, e.id)) linked++;
    }
  }
  return { created, linked };
}
