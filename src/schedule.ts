/**
 * Shooting Schedule – pure logic (testable without a browser):
 * scene length in 1/8 pages, strip colours, the scene bank, moving strips, day summaries.
 */
import { BannerKind, Block, PageGeometry, PageSize, ProjectBible, ShootingDay, ShootingSchedule, StripItem, uid } from './types';
import { blockLines, linesPerPage, spaceBefore, textLines, type PageRules, withoutNotes } from './paginate';
import { dualPairs, dualWidth } from './dual';
import { isOmittedScene, parseHeading, SceneInfo } from './scenes';
import { findByName, titleCase } from './bible';
import { catInfo, sceneItems } from './breakdowntags';

/** Id of the scene bank in drag & drop (days use their own ids). */
export const BANK = 'bank';

export const BANNER_LABELS: Record<BannerKind, string> = {
  lunch: 'Oběd',
  move: 'Přesun štábu',
  end: 'Konec dne',
  note: 'Poznámka',
};

// ------------------------------------------------------------------ eighths of a page

/**
 * Scene length in 1/8 pages (industry standard, minimum 1/8). `g`: the pages of a fitted layout (#281,
 * D-148) – the schedule's eighths; none = standard pages (runtime, the Beat Board's minutes).
 */
export function sceneEighths(blocks: Block[], scene: Pick<SceneInfo, 'start' | 'end'>, size: PageSize, g?: PageGeometry, rules?: PageRules): number {
  // An omitted scene (#355, D-173 Q2 a): a strip with 0 pages – nothing of it is shot.
  if (isOmittedScene(blocks, scene)) return 0;
  // Footnotes (#359) are no screen time: not counted.
  rules = withoutNotes(rules);
  let lines = 0;
  // `rules`: the project's width preset (#298) – Modern lines of action are counted at 61 characters.
  // Working notes (#341, D-165) take no room on the page.
  // A dual dialogue (#350, D-170): as tall as its taller column.
  const part = blocks.slice(scene.start, scene.end);
  const pairs = new Map(dualPairs(part).map((d) => [d.start, d]));
  const col = (from: number, to: number) => {
    let n = 0;
    for (let k = from; k < to; k++) if (part[k].type !== 'note') n += textLines(part[k].text, dualWidth(part[k].type));
    return n;
  };
  for (let k = 0; k < part.length; k++) {
    const d = pairs.get(k);
    if (d) {
      lines += (k ? spaceBefore('character', rules) : 0) + Math.max(col(d.start, d.mid), col(d.mid, d.end));
      k = d.end - 1;
    } else if (part[k].type !== 'note') lines += (k ? spaceBefore(part[k].type, rules) : 0) + blockLines(part[k], rules);
  }
  return Math.max(1, Math.round((lines * 8) / linesPerPage(size, g)));
}

/** 11 -> "1 3/8", 3 -> "3/8", 16 -> "2". */
export function formatEighths(n: number): string {
  const whole = Math.floor(n / 8);
  const rest = n % 8;
  if (!rest) return String(whole);
  return whole ? `${whole} ${rest}/8` : `${rest}/8`;
}

/** "1 3/8", "3/8", "2", "1,5" -> eighths; null = not a length. */
export function parseEighths(s: string): number | null {
  const t = s.trim().replace(',', '.');
  let m = t.match(/^(\d+)\s+(\d+)\s*\/\s*8$/);
  if (m) return +m[1] * 8 + +m[2];
  m = t.match(/^(\d+)\s*\/\s*8$/);
  if (m) return +m[1];
  if (/^\d+(\.\d+)?$/.test(t)) return Math.round(parseFloat(t) * 8);
  return null;
}

/** Screen time estimate: 1 page = 1 minute. */
export function formatScreenTime(eighths: number): string {
  const sec = Math.round((eighths / 8) * 60);
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  if (m >= 60) return `${Math.floor(m / 60)} h ${m % 60} min`;
  return s ? `${m}:${String(s).padStart(2, '0')} min` : `${m} min`;
}

// ------------------------------------------------------------------ strip colours

export type StripTone = 'int-day' | 'ext-day' | 'int-night' | 'ext-night' | 'twilight' | 'game' | 'cine' | 'other';

// Unicode word boundaries: plain \b doesn't treat Czech letters (Ú, Č …) as word characters.
const NIGHT = /(?<!\p{L})(NOC|NOCI|VEČER|NIGHT|EVENING)(?!\p{L})/u;
const TWILIGHT = /(?<!\p{L})(ÚSVIT|SVÍTÁNÍ|ROZBŘESK|SOUMRAK|SETMĚNÍ|DAWN|DUSK|SUNSET|SUNRISE)(?!\p{L})/u;

/** Industry colours: INT day white, EXT day yellow, INT night blue, EXT night green; games have their own. */
export function stripTone(heading: string): StripTone {
  const h = parseHeading(heading);
  const p = h.prefix.replace(/\.$/, '');
  if (p === 'GAMEPLAY') return 'game';
  if (p === 'CINEMATIC') return 'cine';
  const time = h.time.toUpperCase();
  const ext = /^(EXT|I\/E|INT\.?\/EXT|EXT\.?\/INT|EST)/.test(p);
  if (!p) return 'other';
  if (TWILIGHT.test(time)) return 'twilight';
  const night = NIGHT.test(time);
  return ext ? (night ? 'ext-night' : 'ext-day') : night ? 'int-night' : 'int-day';
}

/** Short I/E and D/N codes for the strip. */
export function stripCodes(heading: string): { ie: string; dn: string } {
  const h = parseHeading(heading);
  const p = h.prefix.replace(/\.$/, '');
  const ie = p === 'GAMEPLAY' ? 'GAME' : p === 'CINEMATIC' ? 'CIN' : /\//.test(p) ? 'I/E' : p ? p.slice(0, 3) : '–';
  // D = day, N = night, S = dawn / dusk (from the time of day, also for GAMEPLAY / CINEMATIC)
  const dn = TWILIGHT.test(h.time) ? 'S' : NIGHT.test(h.time) ? 'N' : h.time ? 'D' : '';
  return { ie, dn };
}

// ------------------------------------------------------------------ bank & moving strips

export function scheduledSceneIds(s: ShootingSchedule): Set<string> {
  const ids = new Set<string>();
  for (const d of s.days) for (const it of d.items) if (it.sceneId) ids.add(it.sceneId);
  return ids;
}

/** Scenes of the script that are not in any shooting day (in script order). */
export function bankScenes(scenes: SceneInfo[], s: ShootingSchedule): SceneInfo[] {
  const ids = scheduledSceneIds(s);
  return scenes.filter((x) => !ids.has(x.id));
}

/** Gives every strip of the day a strictly increasing rank (only where the order isn't valid yet). */
export function ensureRanks(day: ShootingDay) {
  let prev = -Infinity;
  const ok = day.items.every((it) => {
    const good = typeof it.rank === 'number' && it.rank > prev && it.rank - prev > 1e-9;
    prev = it.rank ?? prev;
    return good;
  });
  if (!ok) day.items.forEach((it, i) => (it.rank = i + 1));
}

/** Rank for the strip at `index` – between its neighbours, so no other strip changes. */
function rankAt(day: ShootingDay, index: number) {
  const before = day.items[index - 1]?.rank;
  const after = day.items[index + 1]?.rank;
  const r = before === undefined ? (after === undefined ? 1 : after - 1) : after === undefined ? before + 1 : (before + after) / 2;
  day.items[index].rank = r;
  // Ran out of precision between two neighbours (after very many moves): renumber the day.
  if ((before !== undefined && r - before < 1e-9) || (after !== undefined && after - r < 1e-9)) day.items.forEach((it, i) => (it.rank = i + 1));
}

function findItem(s: ShootingSchedule, id: string): { day: ShootingDay; index: number } | null {
  for (const day of s.days) {
    const index = day.items.findIndex((it) => it.id === id || it.sceneId === id);
    if (index !== -1) return { day, index };
  }
  return null;
}

/**
 * Moves a strip. `id` = strip id, or a scene id when it comes from the bank.
 * `to` = BANK or a day id, `index` = final position in the target day (counted without the moved strip).
 * Banners can't go to the bank. Returns false when nothing changed.
 */
export function moveStrip(s: ShootingSchedule, id: string, to: string, index: number): boolean {
  const found = findItem(s, id);
  const item: StripItem | undefined = found ? found.day.items[found.index] : undefined;
  if (to === BANK) {
    if (!found || item?.isBanner) return false;
    found.day.items.splice(found.index, 1);
    return true;
  }
  const target = s.days.find((d) => d.id === to);
  if (!target) return false;
  let moving: StripItem;
  if (found) {
    if (found.day === target && found.index === index) return false;
    moving = found.day.items.splice(found.index, 1)[0];
  } else {
    moving = { id: 's' + uid(), sceneId: id };
  }
  ensureRanks(target);
  const at = Math.max(0, Math.min(index, target.items.length));
  target.items.splice(at, 0, moving);
  rankAt(target, at);
  return true;
}

/** Next calendar day after the last dated day (or empty). */
export function nextDate(s: ShootingSchedule): string {
  const last = [...s.days].reverse().find((d) => d.date)?.date;
  if (!last) return '';
  const d = new Date(last + 'T12:00:00');
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function addDay(s: ShootingSchedule, date = nextDate(s)): ShootingDay {
  // Call time like the previous day (crews usually keep the same call).
  const callTime = s.days[s.days.length - 1]?.callTime ?? '';
  const day: ShootingDay = { id: 'd' + uid(), date, title: '', callTime, notes: '', items: [] };
  s.days.push(day);
  return day;
}

/** Removes a day; its scenes return to the bank. */
export function removeDay(s: ShootingSchedule, dayId: string) {
  s.days = s.days.filter((d) => d.id !== dayId);
}

export function addBanner(day: ShootingDay, kind: BannerKind, label = '', index = day.items.length): StripItem {
  const it: StripItem = { id: 's' + uid(), isBanner: true, bannerKind: kind, label };
  ensureRanks(day);
  day.items.splice(index, 0, it);
  rankAt(day, index);
  return it;
}

// ------------------------------------------------------------------ summaries

export interface SceneFacts {
  /** Length in eighths of the project's pages (a fitted layout's – D-148). */
  eighths: number;
  /**
   * Length in eighths of standard pages – the screen time (D-148: never of fitted pages); missing = `eighths`.
   * A manual length (`pageCountEighths`) is both.
   */
  std?: number;
  /** Display names. */
  location: string;
  cast: string[];
  /** Further items of the scene breakdown (D-171), by category in its order: „Rekvizity: pistole, kufr“. */
  items?: { cat: string; label: string; names: string[] }[];
  /** An omitted scene (#355, D-173): 0 pages whatever was set by hand, no cast nor place – its links stay in the data. */
  omitted?: true;
}

/** A strip's length: its manual one, else the scene's; an omitted scene's always 0 (#355). */
export const stripEighths = (it: { pageCountEighths?: number } | null | undefined, f: SceneFacts): number => (f.omitted ? 0 : (it?.pageCountEighths ?? f.eighths));

/** Display name of a location / character: from the Bible when known, else from the script. */
function bibleName(bible: ProjectBible, kind: 'character' | 'location', name: string): string {
  return findByName(bible, kind, name)?.name || titleCase(name);
}

/** Length, location and cast of a scene (script cues + characters assigned in the Scene Breakdown). */
export function sceneFacts(scene: SceneInfo, blocks: Block[], size: PageSize, bible: ProjectBible, override?: number, g?: PageGeometry, rules?: PageRules): SceneFacts {
  if (isOmittedScene(blocks, scene)) return { eighths: 0, location: '', cast: [], omitted: true };
  const cast: string[] = [];
  const add = (n: string) => {
    if (n && !cast.includes(n)) cast.push(n);
  };
  for (const c of scene.characters) add(bibleName(bible, 'character', c));
  let location = scene.location ? bibleName(bible, 'location', scene.location) : '';
  // Assigned in the Rozpis scény or marked in the text (D-171): the cast joins the cast, the rest is listed by category.
  const items: NonNullable<SceneFacts['items']> = [];
  for (const it of sceneItems({ blocks, bible }, scene)) {
    const e = it.entity;
    // Cast only: extras and stunts are listed with the scene's other items (their own lines of a breakdown).
    if (e.kind === 'character' && it.cat === 'cast') {
      if (it.linked || it.marks) add(e.name);
      continue;
    }
    if (e.kind === 'character' && it.detected && !it.linked && !it.marks) continue; // a cue's speaker – in the cast above
    if (e.kind === 'location') {
      if (!location) location = e.name;
      continue;
    }
    let grp = items.find((x) => x.cat === it.cat);
    if (!grp) items.push((grp = { cat: it.cat, label: catInfo(it.cat, bible)?.label ?? it.cat, names: [] }));
    const name = e.name || 'Bez jména';
    if (!grp.names.includes(name)) grp.names.push(name);
  }
  const eighths = override ?? sceneEighths(blocks, scene, size, g, rules);
  return { eighths, ...(g && override === undefined ? { std: sceneEighths(blocks, scene, size, undefined, rules) } : {}), location, cast, ...(items.length ? { items } : {}) };
}

export interface DaySummary {
  scenes: number;
  eighths: number;
  /** Eighths of standard pages (the screen time, D-148). */
  stdEighths: number;
  /** Screen time estimate, e.g. "3:45 min". */
  time: string;
  locations: string[];
  cast: string[];
}

export function daySummary(day: ShootingDay, facts: (it: StripItem) => SceneFacts | null): DaySummary {
  let eighths = 0;
  let std = 0;
  let scenes = 0;
  const locations: string[] = [];
  const cast: string[] = [];
  for (const it of day.items) {
    if (it.isBanner) continue;
    const f = facts(it);
    if (!f) continue;
    scenes++;
    eighths += f.eighths;
    std += f.std ?? f.eighths;
    if (f.location && !locations.includes(f.location)) locations.push(f.location);
    for (const c of f.cast) if (!cast.includes(c)) cast.push(c);
  }
  return { scenes, eighths, stdEighths: std, time: formatScreenTime(std), locations, cast };
}
