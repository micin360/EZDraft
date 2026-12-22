/**
 * Sides (#274, D-146): the script pages an actor (or a shooting day) needs – only the pages on which
 * the chosen scenes are, with the script's own page numbers; the other scenes on those pages are
 * crossed out in the PDF (print.ts).
 *
 * A character's scenes are those where it speaks (a cue, SceneInfo.characters) or which the Bible links
 * it to (silent roles too – scenesOf). The choice is characters plus scenes added or removed by hand,
 * so a character's newly written scene is in the sides next time without touching the dialog.
 * Pure logic (testable without a browser); the project is only read.
 */
import type { Block, ProjectBible } from './types';
import type { Pagination } from './paginate';
import type { SceneInfo } from './scenes';
import { matchKey, scenesOf } from './bible';

export interface SidesCharacter {
  /** Comparison key (characterName form of the Bible name / the cue) – what the choice remembers. */
  key: string;
  /** Shown in the dialog: the Bible name, or the cue as written. */
  name: string;
  /** Its scenes, in script order. */
  sceneIds: string[];
}

/** The scenes sides choose from: an omitted scene (#355, D-173) has nothing to act, so it is never among them. */
export const sidesScenes = (scenes: readonly SceneInfo[]): SceneInfo[] => scenes.filter((s) => !s.omitted);

/** Characters with at least one scene: Bible characters (with their aliases) and cues the Bible doesn't know. */
export function sidesCharacters(scenes: SceneInfo[], bible: ProjectBible): SidesCharacter[] {
  const out: SidesCharacter[] = [];
  const known = new Set<string>();
  const order = new Map(scenes.map((s, i) => [s.id, i]));
  for (const e of bible.entities) {
    if (e.kind !== 'character') continue;
    const ids = scenesOf(e, bible, scenes).map((x) => x.scene.id);
    const keys = [e.name, ...e.aliases].map(matchKey).filter(Boolean);
    for (const k of keys) known.add(k);
    // An entry without a name goes by its first alias.
    const key = keys[0];
    if (!ids.length || !key) continue;
    // Two Bible entries with the same name (merged copies, typed twice): one character with both's scenes.
    const same = out.find((c) => c.key === key);
    if (same) {
      same.sceneIds = [...new Set([...same.sceneIds, ...ids])].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
      continue;
    }
    out.push({ key, name: e.name.trim() || e.aliases.find((a) => matchKey(a))!.trim(), sceneIds: ids });
  }
  for (const s of scenes)
    for (const n of s.characters) {
      const key = matchKey(n);
      if (!key || known.has(key)) continue;
      const c = out.find((x) => x.key === key);
      if (c) {
        if (!c.sceneIds.includes(s.id)) c.sceneIds.push(s.id);
      } else out.push({ key, name: n, sceneIds: [s.id] });
    }
  return out.sort((a, b) => a.name.localeCompare(b.name, 'cs'));
}

/** What is chosen: characters (keys) plus scenes added / removed by hand (scene ids). */
export interface SidesPick {
  characters: string[];
  added: string[];
  removed: string[];
}

export interface SidesPrefs extends SidesPick {
  sceneNumbers: boolean;
  revisions: boolean;
  /** Colours of headings and characters as in the editor (#278, D-147). */
  colors: boolean;
}

export const EMPTY_PICK: SidesPick = { characters: [], added: [], removed: [] };
const DEFAULT_PREFS: SidesPrefs = { ...EMPTY_PICK, sceneNumbers: true, revisions: true, colors: false };
/** Projects whose choice a device remembers (the oldest is forgotten). */
export const SIDES_REMEMBERED = 30;

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** The remembered choice of one project (`raw` = the device's stored JSON, keyed by project). */
export function readSidesPrefs(raw: string | null, project: string): SidesPrefs {
  let all: unknown;
  try {
    all = JSON.parse(raw ?? '{}');
  } catch {
    return { ...DEFAULT_PREFS };
  }
  const v = all && typeof all === 'object' ? (all as Record<string, unknown>)[project] : undefined;
  if (!v || typeof v !== 'object') return { ...DEFAULT_PREFS };
  const o = v as Record<string, unknown>;
  return {
    characters: strings(o.characters),
    added: strings(o.added),
    removed: strings(o.removed),
    sceneNumbers: typeof o.sceneNumbers === 'boolean' ? o.sceneNumbers : DEFAULT_PREFS.sceneNumbers,
    revisions: typeof o.revisions === 'boolean' ? o.revisions : DEFAULT_PREFS.revisions,
    colors: typeof o.colors === 'boolean' ? o.colors : DEFAULT_PREFS.colors,
  };
}

/** The stored JSON with this project's choice saved (most recent last; at most SIDES_REMEMBERED projects). */
export function writeSidesPrefs(raw: string | null, project: string, prefs: SidesPrefs): string {
  let all: Record<string, unknown> = {};
  try {
    const v = JSON.parse(raw ?? '{}');
    if (v && typeof v === 'object' && !Array.isArray(v)) all = v as Record<string, unknown>;
  } catch {
    /* start over */
  }
  delete all[project];
  all[project] = prefs;
  const keys = Object.keys(all);
  for (const k of keys.slice(0, Math.max(0, keys.length - SIDES_REMEMBERED))) delete all[k];
  return JSON.stringify(all);
}

/** Scenes of the chosen characters. */
function characterScenes(pick: SidesPick, chars: SidesCharacter[]): Set<string> {
  const ids = new Set<string>();
  for (const c of chars) if (pick.characters.includes(c.key)) for (const id of c.sceneIds) ids.add(id);
  return ids;
}

/** The chosen scenes' ids in script order (choices of things no longer in the script are ignored). */
export function pickedScenes(pick: SidesPick, chars: SidesCharacter[], scenes: SceneInfo[]): string[] {
  const of = characterScenes(pick, chars);
  return scenes.filter((s) => (of.has(s.id) || pick.added.includes(s.id)) && !pick.removed.includes(s.id)).map((s) => s.id);
}

/**
 * Checks / unchecks a character; its scenes follow. Checking drops the hand-made exceptions for its scenes
 * (the writer asked for all of them); unchecking keeps a scene removed by hand that another chosen character
 * still brings in.
 */
export function toggleCharacter(pick: SidesPick, chars: SidesCharacter[], key: string, on: boolean): SidesPick {
  const c = chars.find((x) => x.key === key);
  const own = new Set(c?.sceneIds ?? []);
  const characters = on ? [...pick.characters.filter((k) => k !== key), key] : pick.characters.filter((k) => k !== key);
  const others = characterScenes({ characters, added: [], removed: [] }, chars);
  return {
    characters,
    added: pick.added.filter((id) => !own.has(id)),
    removed: pick.removed.filter((id) => (on ? !own.has(id) : others.has(id))),
  };
}

/** Checks / unchecks one scene by hand. */
export function toggleScene(pick: SidesPick, chars: SidesCharacter[], sceneId: string, on: boolean): SidesPick {
  const byChar = characterScenes(pick, chars).has(sceneId);
  const added = pick.added.filter((id) => id !== sceneId);
  const removed = pick.removed.filter((id) => id !== sceneId);
  if (on && !byChar) added.push(sceneId);
  if (!on && byChar) removed.push(sceneId);
  return { characters: [...pick.characters], added, removed };
}

/** The page header: „SIDES – PETR, JANA“, scenes chosen by hand as „sc. 3, 7“. */
export function sidesLabel(pick: SidesPick, chars: SidesCharacter[], scenes: SceneInfo[]): string {
  // In the order they were chosen (the actor the sides are for first).
  const names = pick.characters.flatMap((k) => chars.filter((c) => c.key === k)).map((c) => c.name.toLocaleUpperCase('cs'));
  const of = characterScenes(pick, chars);
  const extra = scenes.filter((s) => pick.added.includes(s.id) && !of.has(s.id)).map((s) => s.label);
  const parts = [...(names.length ? [names.join(', ')] : []), ...(extra.length ? [`sc. ${extra.join(', ')}`] : [])];
  return `SIDES – ${parts.join(' · ') || 'vybrané scény'}`;
}

export interface SidesLayout {
  /** Script pages to print (1-based, ascending). */
  pages: number[];
  /** Indices of blocks outside the chosen scenes (crossed out where their page is printed). */
  out: Set<number>;
}

/**
 * Which pages hold the chosen scenes and which blocks to cross out. A scene runs from its heading's page
 * to the page its last block ends on (a block longer than a page fills the pages after its own).
 */
export function sidesLayout(blocks: Block[], pag: Pagination, sceneIds: ReadonlySet<string>): SidesLayout {
  const pages = new Set<number>();
  const out = new Set<number>();
  let inside = false;
  for (let i = 0; i < blocks.length; i++) {
    // A working note (#341, D-165) takes no room on the pages: never printed in sides, no page of its own.
    if (blocks[i].type === 'note') continue;
    if (blocks[i].type === 'scene') inside = sceneIds.has(blocks[i].id);
    // An act break is no part of the scene before it (#297, D-153): crossed out, its page not added.
    else if (blocks[i].type === 'act') inside = false;
    if (!inside) {
      out.add(i);
      continue;
    }
    const first = pag.blockPage[i];
    // Last page of this block: the next block's page, one less when the next one opens a fresh page;
    // the script's last block: its own page (the PDF has no page after it).
    // A block broken across pages (#298) ends on the page of its last piece; a speech going on in the next
    // block on a new page („(MORE)“, offset 0) ends this block on the page before.
    const next = i + 1 < blocks.length ? pag.blockPage[i + 1] - (pag.breaks.has(i + 1) || pag.splits.get(i + 1)?.[0]?.offset === 0 ? 1 : 0) : first;
    const pieces = pag.splits.get(i);
    const last = Math.max(next, pieces?.length ? pieces[pieces.length - 1].page : first);
    for (let p = first; p <= Math.max(first, last); p++) pages.add(p);
  }
  return { pages: [...pages].sort((a, b) => a - b), out };
}

/** „3–4, 7, 9–11“. */
export function pageRanges(pages: number[], label: (page: number) => string = String): string {
  const parts: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    // `label`: a locked page's label („12A“, #345).
    parts.push(j > i ? `${label(pages[i])}–${label(pages[j])}` : label(pages[i]));
    i = j;
  }
  return parts.join(', ');
}
