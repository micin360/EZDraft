/**
 * Script statistics (#181, D-124) – pure logic: the overview, characters, locations, times of day and
 * scenes, and the CSV of all of it. Lengths are eighths of a page, as in the shooting schedule
 * (`sceneEighths`, 1 page = 1 minute). Nothing is saved.
 */
import type { Block, ElementType, PageGeometry, PageSize } from './types';
import { characterName, countWords, isOmittedScene, parseHeading, type SceneInfo } from './scenes';
import { blockLines, linesPerPage, spaceBefore, STANDARD_RULES, textLines, type PageRules, type Pagination } from './paginate';
import { dualSides, dualWidth } from './dual';
import { sceneEighths } from './schedule';
import { stripInvisible } from './shorttext';
import { toCsv } from './csv';

export type Setting = 'INT' | 'EXT' | 'INT/EXT' | 'jiné';

export interface CharacterRow {
  name: string;
  cues: number;
  /** Words in the character's lines. */
  words: number;
  scenes: number;
  /** Their cues, parentheticals and lines – eighths of a page. */
  eighths: number;
  /** Labels of the first and the last scene with a cue ('' before the first scene). */
  first: string;
  last: string;
}

export interface LocationRow {
  name: string;
  scenes: number;
  eighths: number;
  /** INT, EXT … as used in its headings, in this order. */
  settings: Setting[];
  times: string[];
}

export interface TimeRow {
  time: string;
  scenes: number;
  eighths: number;
}

export interface SceneRow {
  id: string;
  label: string;
  heading: string;
  eighths: number;
  words: number;
  /** Share of the scene's words in dialogue (0–1). */
  dialogue: number;
  characters: string[];
}

export interface ScriptStats {
  pages: number;
  minutes: number;
  scenes: number;
  words: number;
  dialogueWords: number;
  /** Words in description: action, shots and general text (#297). */
  actionWords: number;
  /** Shot and act break elements with text (#297, D-153). */
  shots: number;
  acts: number;
  /** Words in dialogue / words in dialogue and action (0–1). */
  dialogueShare: number;
  cues: number;
  /** Scenes by INT / EXT / INT/EXT / other. */
  settings: Record<Setting, number>;
  characters: CharacterRow[];
  locations: LocationRow[];
  times: TimeRow[];
  /** In the script's order. */
  sceneRows: SceneRow[];
}

/** Shown for a heading without a location / a time of day. */
export const NO_LOCATION = '(bez místa)';
export const NO_TIME = '(bez denní doby)';
const SETTINGS: Setting[] = ['INT', 'EXT', 'INT/EXT', 'jiné'];

export function settingOf(prefix: string): Setting {
  const p = prefix.replace(/\.$/, '').toUpperCase();
  if (p === 'INT') return 'INT';
  if (p === 'EXT' || p === 'EST') return 'EXT';
  if (/^(?:INT\.?\/EXT|EXT\.?\/INT|I\/E)$/.test(p)) return 'INT/EXT';
  return 'jiné';
}

/** Description in the script: action, shots and general text (#297) – the counterpart of dialogue. */
export const isDescription = (t: ElementType): boolean => t === 'action' || t === 'shot' || t === 'general';

const share = (a: number, b: number) => (b > 0 ? a / b : 0);

/** `pag`: the pages (of a fitted layout, `g` – D-148) and the runtime (always of standard pages). */
export function scriptStats(blocks: Block[], scenes: SceneInfo[], size: PageSize, pag: Pick<Pagination, 'pageCount' | 'minutes'>, g?: PageGeometry, rules?: PageRules): ScriptStats {
  const LPP = linesPerPage(size, g);
  const chars = new Map<string, { row: CharacterRow; lines: number; scenes: Set<number> }>();
  const sceneOf: number[] = [];
  let si = -1;
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type === 'scene') si++;
    sceneOf[i] = si;
  }
  const label = (s: number) => (s >= 0 ? scenes[s]?.label ?? '' : '');

  let dialogueWords = 0;
  let actionWords = 0;
  let shots = 0;
  let acts = 0;
  let words = 0;
  let cues = 0;
  let speaker: { row: CharacterRow; lines: number; scenes: Set<number> } | null = null;
  // A speech in a dual dialogue (#350, D-170) takes the lines of its column.
  const sides = dualSides(blocks);
  // A character's lines in the project's format template (#356); otherwise at the standard widths, as before.
  const own = rules?.format ? { ...STANDARD_RULES, format: rules.format } : undefined;
  const linesOf = (b: Block, i: number) => (sides[i] ? textLines(b.text, dualWidth(b.type)) : blockLines(b, own));
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    // A working note (#341, D-165) is not part of the script: no words, and a speech goes on past it.
    if (b.type === 'note') continue;
    // A picture's caption is no script text (#359, D-177): no words (its lines are on the page – the pages count them).
    const w = b.type === 'image' ? 0 : countWords(b.text);
    words += w;
    if (b.type === 'dialogue') dialogueWords += w;
    else if (isDescription(b.type)) actionWords += w;
    if (w && b.type === 'shot') shots++;
    if (w && b.type === 'act') acts++;
    switch (b.type) {
      case 'character': {
        const name = characterName(b.text).normalize('NFC');
        if (!name) {
          speaker = null;
          break;
        }
        let e = chars.get(name);
        if (!e) {
          e = { row: { name, cues: 0, words: 0, scenes: 0, eighths: 0, first: label(sceneOf[i]), last: '' }, lines: 0, scenes: new Set() };
          chars.set(name, e);
        }
        e.row.cues++;
        cues++;
        e.scenes.add(sceneOf[i]);
        e.row.last = label(sceneOf[i]);
        e.lines += (i ? spaceBefore('character', rules) : 0) + linesOf(b, i);
        speaker = e;
        break;
      }
      case 'dialogue':
      case 'parenthetical':
        if (speaker) {
          if (b.type === 'dialogue') speaker.row.words += w;
          speaker.lines += linesOf(b, i);
        }
        break;
      default:
        speaker = null;
    }
  }
  const characters = [...chars.values()]
    .map(({ row, lines, scenes: set }) => ({ ...row, scenes: set.size, eighths: Math.max(1, Math.round((lines * 8) / LPP)) }))
    .sort((a, b) => b.cues - a.cues || a.name.localeCompare(b.name, 'cs'));

  const settings: Record<Setting, number> = { INT: 0, EXT: 0, 'INT/EXT': 0, jiné: 0 };
  const locs = new Map<string, LocationRow>();
  const times = new Map<string, TimeRow>();
  const sceneRows: SceneRow[] = [];
  for (const s of scenes) {
    // An omitted scene (#355, D-173): no place, time nor pages of its own – it counts only among the scenes.
    if (isOmittedScene(blocks, s)) continue;
    const eighths = sceneEighths(blocks, s, size, g, rules);
    const h = parseHeading(stripInvisible(blocks[s.start].text));
    const setting = settingOf(h.prefix);
    settings[setting]++;
    const loc = h.location || NO_LOCATION;
    const time = h.time || NO_TIME;
    let l = locs.get(loc);
    if (!l) locs.set(loc, (l = { name: loc, scenes: 0, eighths: 0, settings: [], times: [] }));
    l.scenes++;
    l.eighths += eighths;
    if (!l.settings.includes(setting)) l.settings.push(setting);
    if (!l.times.includes(time)) l.times.push(time);
    let t = times.get(time);
    if (!t) times.set(time, (t = { time, scenes: 0, eighths: 0 }));
    t.scenes++;
    t.eighths += eighths;

    let sw = 0;
    let sd = 0;
    for (let i = s.start + 1; i < s.end; i++) {
      const w = countWords(blocks[i].text);
      if (blocks[i].type === 'dialogue') sd += w;
      if (blocks[i].type === 'dialogue' || isDescription(blocks[i].type)) sw += w;
    }
    sceneRows.push({ id: s.id, label: s.label, heading: s.heading, eighths, words: sw, dialogue: share(sd, sw), characters: s.characters });
  }
  for (const l of locs.values()) l.settings.sort((a, b) => SETTINGS.indexOf(a) - SETTINGS.indexOf(b));

  return {
    pages: pag.pageCount,
    minutes: pag.minutes,
    scenes: scenes.length,
    words,
    dialogueWords,
    actionWords,
    shots,
    acts,
    dialogueShare: share(dialogueWords, dialogueWords + actionWords),
    cues,
    settings,
    characters,
    locations: [...locs.values()].sort((a, b) => b.eighths - a.eighths || a.name.localeCompare(b.name, 'cs')),
    times: [...times.values()].sort((a, b) => b.eighths - a.eighths || a.time.localeCompare(b.time, 'cs')),
    sceneRows,
  };
}

/** Locations in the overview: without the row of headings with no location. */
export const placeCount = (s: ScriptStats) => s.locations.filter((l) => l.name !== NO_LOCATION).length;

/** 0.456 → "46 %" */
export const percent = (x: number) => `${Math.round(x * 100)} %`;

/**
 * The whole overview as one CSV file with sections (Excel, Czech locale – csv.ts). Lengths as numbers
 * (pages with a decimal comma, eighths), never "1 3/8": a spreadsheet would read "3/8" as a date.
 */
export function statsCsv(s: ScriptStats, title: string): string {
  const rows: (string | number)[][] = [];
  rows.push([`Statistiky scénáře: ${stripInvisible(title) || 'Bez názvu'}`]);
  rows.push([]);
  rows.push(['Přehled']);
  rows.push(['Stran', s.pages]);
  rows.push(['Odhad stopáže (min)', Math.round(s.minutes)]);
  rows.push(['Scén', s.scenes]);
  rows.push(['Slov', s.words]);
  rows.push(['Slov v dialogu', s.dialogueWords]);
  rows.push(['Slov v akci', s.actionWords]);
  rows.push(['Podíl dialogu (%)', Math.round(s.dialogueShare * 100)]);
  rows.push(['Postav', s.characters.length]);
  rows.push(['Replik', s.cues]);
  if (s.shots) rows.push(['Záběrů', s.shots]);
  if (s.acts) rows.push(['Aktů', s.acts]);
  rows.push(['Míst', placeCount(s)]);
  for (const k of SETTINGS) rows.push([`Scén ${k}`, s.settings[k]]);
  rows.push([]);
  rows.push(['Postavy']);
  rows.push(['Postava', 'Replik', 'Slov', 'Scén', 'Stran', 'Osmin stránky', 'První scéna', 'Poslední scéna']);
  for (const c of s.characters) rows.push([c.name, c.cues, c.words, c.scenes, c.eighths / 8, c.eighths, c.first, c.last]);
  rows.push([]);
  rows.push(['Místa']);
  rows.push(['Místo', 'Scén', 'Stran', 'Osmin stránky', 'INT/EXT', 'Denní doby']);
  for (const l of s.locations) rows.push([l.name, l.scenes, l.eighths / 8, l.eighths, l.settings.join(', '), l.times.join(', ')]);
  rows.push([]);
  rows.push(['Denní doba']);
  rows.push(['Denní doba', 'Scén', 'Stran', 'Osmin stránky']);
  for (const t of s.times) rows.push([t.time, t.scenes, t.eighths / 8, t.eighths]);
  rows.push([]);
  rows.push(['Scény']);
  rows.push(['Číslo', 'Záhlaví', 'Stran', 'Osmin stránky', 'Slov', 'Podíl dialogu (%)', 'Postavy']);
  for (const r of s.sceneRows) rows.push([r.label, r.heading, r.eighths / 8, r.eighths, r.words, Math.round(r.dialogue * 100), r.characters.join(', ')]);
  return toCsv(rows);
}
