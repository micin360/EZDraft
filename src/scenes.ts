import { Block, lineMap, PlotLine, sceneKey, SceneLock, StoryLane } from './types';
import { stripInvisible, clipText } from './shorttext';

/**
 * Scene heading prefixes. Besides the film standard (INT., EXT., INT./EXT., I/E, EST) AIDraft knows
 * the video-game prefixes GAMEPLAY. and CINEMATIC.
 */
const PREFIX_SRC = String.raw`INT\.?\/EXT|EXT\.?\/INT|INT|EXT|EST|I\/E|GAMEPLAY|CINEMATIC`;
export const SCENE_RE = new RegExp(`^(?:${PREFIX_SRC})[.\\s]`, 'i');
export const SCENE_PREFIX_RE = new RegExp(`^((?:${PREFIX_SRC})\\.?)\\s*(.*)$`, 'i');
/** Prefixes other Fountain apps recognise without a forcing "." */
export const FOUNTAIN_SCENE_RE = /^(?:INT\.?\/EXT|EXT\.?\/INT|INT|EXT|EST|I\/E)[.\s]/i;
/** Offered by the autocomplete in an empty / partially typed scene heading. */
export const SCENE_PREFIXES = ['INT. ', 'EXT. ', 'INT./EXT. ', 'GAMEPLAY. ', 'CINEMATIC. '];
const PREFIX_RE = SCENE_PREFIX_RE;

/**
 * The heading of an omitted scene (#355, D-173): the industry's word, as (MORE) / (CONT'D). The scene's content
 * is in the stash; the heading keeps its id – its number and every link to it stay.
 */
export const OMITTED = 'OMITTED';
/** Whether a scene heading is an omitted scene's („OMITTED“, whatever the case and spaces). */
export const isOmittedHeading = (b: Pick<Block, 'type' | 'text'>): boolean => b.type === 'scene' && stripInvisible(b.text).trim().toUpperCase() === OMITTED;

/**
 * An omitted scene (#355): its heading reads OMITTED and nothing but blank paragraphs follow it. A scene someone
 * titled „OMITTED“ and wrote into stays an ordinary scene (its pages are counted).
 */
export function isOmittedScene(blocks: readonly Pick<Block, 'type' | 'text'>[], s: { start: number; end: number }): boolean {
  if (!blocks[s.start] || !isOmittedHeading(blocks[s.start])) return false;
  for (let i = s.start + 1; i < s.end; i++) if (blocks[i].type !== 'note' && stripInvisible(blocks[i].text).trim()) return false;
  return true;
}

export interface HeadingParts {
  prefix: string;
  location: string;
  time: string;
}

/** Splits "INT. KAVÁRNA - DEN" into prefix / location / time of day. */
export function parseHeading(text: string): HeadingParts {
  const t = text.trim().toUpperCase();
  let prefix = '';
  let rest = t;
  if (SCENE_RE.test(t)) {
    const m = t.match(PREFIX_RE);
    if (m) {
      prefix = m[1];
      rest = m[2];
    }
  }
  const d = rest.match(/^(.*\S)\s+[-–—]\s*([^-–—]*)$/);
  if (d) return { prefix, location: d[1].trim(), time: d[2].trim() };
  return { prefix, location: rest.trim(), time: '' };
}

/** "PETR (V.O.)" -> "PETR" (without invisible characters, D-120). */
export function characterName(text: string): string {
  return stripInvisible(text)
    .toUpperCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/\^\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ------------------------------------------------------------------ scene numbers / Script Lock

const LETTERS = /^([A-Z]*)(\d+)([A-Z]*)$/;

function incLetters(s: string): string {
  if (!s) return 'A';
  const chars = s.split('');
  for (let i = chars.length - 1; i >= 0; i--) {
    if (chars[i] !== 'Z') {
      chars[i] = String.fromCharCode(chars[i].charCodeAt(0) + 1);
      return chars.join('');
    }
    chars[i] = 'A';
  }
  return 'A' + chars.join('');
}

/** Label for a new scene inserted after `prev` ("5" -> "5A", "5A" -> "5B", "A1" -> "B1"). */
function labelAfter(prev: string, used: Set<string>): string {
  const m = LETTERS.exec(prev);
  if (!m) {
    // A number of another form ("12.1", "12-15"): its own letters after it ("12.1A").
    const [, base, letters] = /^(.*?)([A-Z]*)$/.exec(prev)!;
    let s = incLetters(letters);
    while (used.has(base + s)) s = incLetters(s);
    return base + s;
  }
  const [, pre, n, suf] = m;
  let cand: string;
  if (pre && !suf) {
    let p = incLetters(pre);
    cand = p + n;
    while (used.has(cand)) cand = (p = incLetters(p)) + n;
  } else {
    let s = incLetters(suf);
    cand = n + s;
    while (used.has(cand)) cand = n + (s = incLetters(s));
  }
  return cand;
}

/** Label for a new scene before the first locked one ("1" -> "A1"). */
function labelBefore(next: string, used: Set<string>): string {
  const n = LETTERS.exec(next)?.[2] ?? '1';
  let p = 'A';
  while (used.has(p + n)) p = incLetters(p);
  return p + n;
}

/**
 * Scene number for every scene heading. Unlocked: 1, 2, 3 … Locked: frozen numbers are kept,
 * scenes added later get letter suffixes, numbers of deleted scenes are never reused.
 */
export function sceneLabels(blocks: Block[], lock?: SceneLock): Map<string, string> {
  const heads = blocks.filter((b) => b.type === 'scene');
  const out = new Map<string, string>();
  if (!lock?.locked) {
    heads.forEach((b, i) => out.set(b.id, String(i + 1)));
    return out;
  }
  const used = new Set(Object.values(lock.numbers));
  let prev: string | null = null;
  heads.forEach((b, i) => {
    let label = lock.numbers[b.id];
    if (!label) {
      if (prev) label = labelAfter(prev, used);
      else {
        const nextFixed = heads.slice(i + 1).map((x) => lock.numbers[x.id]).find(Boolean) ?? '1';
        label = labelBefore(nextFixed, used);
      }
      used.add(label);
    }
    out.set(b.id, label);
    prev = label;
  });
  return out;
}

/** Freezes the current numbering. */
export function lockScenes(blocks: Block[], lock: SceneLock): SceneLock {
  const labels = sceneLabels(blocks, lock);
  return { locked: true, numbers: { ...lock.numbers, ...Object.fromEntries(labels) } };
}

export interface SceneInfo {
  /** 0-based position among scenes. */
  index: number;
  number: number;
  /** Displayed scene number ("12", "12A" when the numbering is locked). */
  label: string;
  id: string;
  heading: string;
  /** Block index range [start, end). */
  start: number;
  end: number;
  location: string;
  time: string;
  characters: string[];
  synopsis: string;
  color?: string;
  preview: string;
  /** An omitted scene (#355, D-173): the heading reads OMITTED and nothing but notes follows it. */
  omitted?: true;
}

/**
 * The script's plot line of a scene (its heading's colour holds the line's id; #195). Undefined = none,
 * or a line that is gone (deleted, or by a collaborator meanwhile).
 */
export function scenePlotLine(s: Pick<SceneInfo, 'color'>, lines: readonly PlotLine[]): PlotLine | undefined {
  return s.color ? lines.find((l) => l.id === s.color) : undefined;
}

/**
 * The scenes of the script. With the project's lines (D-132), a scene's `color` is its line's key as the
 * views know it (`sceneKey` – the old plot line list's id), also when the heading holds another alias of
 * the line (a line merged into it); a line that is gone stays as it is (shown as no line).
 */
export function getScenes(blocks: Block[], lock?: SceneLock, lanes?: readonly StoryLane[]): SceneInfo[] {
  const labels = sceneLabels(blocks, lock);
  const lines = lanes ? lineMap(lanes) : null;
  const lineKeyOf = (c: string | undefined) => {
    const l = c && lines ? lines.get(c) : undefined;
    return l ? sceneKey(l) : c;
  };
  const scenes: SceneInfo[] = [];
  let cur: SceneInfo | null = null;
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    // An act break (#297, D-153) is a boundary, not a part of the scene before it: it ends that scene
    // (moving or deleting the scene leaves it in place; its lines are no part of the scene's length).
    if (b.type === 'act') {
      if (cur) cur.end = i;
      cur = null;
      continue;
    }
    if (b.type === 'scene') {
      if (cur) cur.end = i;
      // Shown outside the script (sidebar, Beat Board, breakdown, plan, reports): without invisible
      // characters (D-120); the script's text itself stays as it is.
      const text = stripInvisible(b.text);
      // An omitted scene (#355) has no place nor time of day (no „OMITTED“ location in the Bible or the plan).
      const h = isOmittedHeading(b) ? { prefix: '', location: '', time: '' } : parseHeading(text);
      cur = {
        index: scenes.length,
        number: scenes.length + 1,
        label: labels.get(b.id) ?? String(scenes.length + 1),
        id: b.id,
        heading: text.trim().toUpperCase() || '(scéna bez záhlaví)',
        start: i,
        end: blocks.length,
        location: h.location,
        time: h.time,
        characters: [],
        synopsis: stripInvisible(b.synopsis ?? ''),
        color: lineKeyOf(b.color),
        preview: '',
      };
      scenes.push(cur);
    } else if (cur) {
      if (b.type === 'character') {
        const n = characterName(b.text);
        if (n && !cur.characters.includes(n)) cur.characters.push(n);
      } else if (b.type === 'action' && !cur.preview && b.text.trim()) {
        cur.preview = clipText(stripInvisible(b.text).trim(), 180);
      }
    }
  }
  for (const s of scenes) if (isOmittedScene(blocks, s)) s.omitted = true;
  return scenes;
}

/**
 * Moves scene `from` so it ends up at position `to` (both scene indices). What lies between scenes (an act
 * break and what follows it before the next heading, #297) stays between the same positions: a scene moved
 * across an act break crosses it, the act break never travels with a scene.
 */
export function moveScene(blocks: Block[], from: number, to: number): Block[] {
  const scenes = getScenes(blocks);
  if (from === to || from < 0 || to < 0 || from >= scenes.length || to >= scenes.length) return blocks;
  const preamble = blocks.slice(0, scenes[0].start);
  const chunks = scenes.map((s) => blocks.slice(s.start, s.end));
  // gaps[i]: the blocks after the i-th scene up to the next heading (the end of the script for the last).
  const gaps = scenes.map((s, i) => blocks.slice(s.end, i + 1 < scenes.length ? scenes[i + 1].start : blocks.length));
  const [moved] = chunks.splice(from, 1);
  chunks.splice(to, 0, moved);
  return [...preamble, ...chunks.flatMap((c, i) => [...c, ...gaps[i]])];
}

/**
 * Moves scene `id` next to scene `targetId` (`after` = behind it, else in front) in the script as it is now
 * (#575: the list it was moved in may be older – a collaborator's scenes added meanwhile change the positions,
 * never the ids). null = one of them is no longer in the script.
 */
export function moveSceneTo(blocks: Block[], id: string, targetId: string, after: boolean): Block[] | null {
  const scenes = getScenes(blocks);
  const from = scenes.findIndex((s) => s.id === id);
  const t = scenes.findIndex((s) => s.id === targetId);
  if (from < 0 || t < 0) return null;
  if (from === t) return blocks;
  return moveScene(blocks, from, after ? (from < t ? t : t + 1) : from < t ? t - 1 : t);
}

/** Puts new blocks in front of scene `beforeId` (null = at the end of the script); null = that scene is gone (#575). */
export function insertBefore(blocks: Block[], beforeId: string | null, add: Block[]): Block[] | null {
  const at = beforeId === null ? blocks.length : blocks.findIndex((b) => b.id === beforeId && b.type === 'scene');
  return at < 0 ? null : [...blocks.slice(0, at), ...add, ...blocks.slice(at)];
}

/** Removes a scene (its heading and everything up to the next heading or act break). */
export function deleteScene(blocks: Block[], index: number): Block[] {
  const s = getScenes(blocks)[index];
  if (!s) return blocks;
  return [...blocks.slice(0, s.start), ...blocks.slice(s.end)];
}

/** Words of the script – without its working notes (#341, D-165: no part of the script). */
// Nor captions of pictures (#359, D-177).
export const scriptWords = (blocks: readonly Block[]): number => blocks.reduce((n, b) => (b.type === 'note' || b.type === 'image' ? n : n + wordsOf(b.text)), 0);

/** The words of the paragraphs counted lately (#715): the script is counted after every pause, one of them changed. */
const counted = new Map<string, number>();
const COUNTED_MAX = 20_000;
function wordsOf(text: string): number {
  let n = counted.get(text);
  if (n === undefined) {
    if (counted.size >= COUNTED_MAX) counted.clear();
    counted.set(text, (n = countWords(text)));
  }
  return n;
}

export function countWords(s: string): number {
  const m = s.match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

export interface CharacterStat {
  name: string;
  cues: number;
  words: number;
  scenes: number;
}

export function characterStats(blocks: Block[]): CharacterStat[] {
  const map = new Map<string, { stat: CharacterStat; sceneSet: Set<number> }>();
  let speaker: { stat: CharacterStat; sceneSet: Set<number> } | null = null;
  let sceneIdx = -1;
  for (const b of blocks) {
    switch (b.type) {
      case 'scene':
        sceneIdx++;
        speaker = null;
        break;
      case 'character': {
        const name = characterName(b.text);
        if (!name) {
          speaker = null;
          break;
        }
        let entry = map.get(name);
        if (!entry) {
          entry = { stat: { name, cues: 0, words: 0, scenes: 0 }, sceneSet: new Set() };
          map.set(name, entry);
        }
        entry.stat.cues++;
        entry.sceneSet.add(sceneIdx);
        speaker = entry;
        break;
      }
      case 'dialogue':
        if (speaker) speaker.stat.words += countWords(b.text);
        break;
      case 'parenthetical':
      case 'note': // a working note (#341, D-165) doesn't end a speech
        break;
      default:
        speaker = null;
    }
  }
  return [...map.values()]
    .map(({ stat, sceneSet }) => ({ ...stat, scenes: sceneSet.size }))
    .sort((a, b) => b.cues - a.cues || a.name.localeCompare(b.name, 'cs'));
}
