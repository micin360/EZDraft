/**
 * Tags of Beat Board cards (#256, D-143) – pure logic (no DOM, testable in Node).
 *
 * A card keeps its main story line in `Beat.laneId`; its tags are in `beatBoard.canvas.tags` (synchronised
 * as the `btag` collection, one item per card): further story lines (`l`, ids of `beatBoard.lanes`),
 * characters and places of the Project Bible (`e`, entity ids), the story value's charge (`v`, +1 / -1) and
 * the structural role (`r`, a key of STORY_ROLES).
 *
 * A line or entity that is gone is shown as nothing and never written away: a colleague may have deleted
 * it, and an undo brings it back. A line deleted with „move to X“ becomes X's alias (D-132), so its tag
 * resolves to X on its own (laneOf). An empty record is never stored. A section that is unknown (`tags`
 * undefined – a file of an older app) is written only by an edit of the user (the canvas lock prevents
 * it while the shared section may hold more – D-090).
 */
import type { Beat, BeatBoardData, BeatTags, BibleEntity, StoryLane, StoryValue } from './types';
import { stableStringify } from './cloud/engine';
import { cleanTags, hasOwn, laneOf, safeKey, STORY_ROLES, STORY_VALUES, TAG_ENTITIES_MAX, TAG_LINES_MAX } from './types';

/** The card's tags (none = undefined). */
export function tagsOf(b: BeatBoardData, id: string): BeatTags | undefined {
  const t = b.canvas.tags;
  return t && safeKey(id) && hasOwn(t, id) ? t[id] : undefined;
}

/**
 * Writes a card's tags (`fn` edits a copy); an empty result removes the record. False = nothing changed
 * (no such card, or the same tags) – the caller then records no step.
 */
export function editTags(b: BeatBoardData, id: string, fn: (t: BeatTags) => void): boolean {
  if (!safeKey(id) || !b.beats.some((x) => x.id === id)) return false;
  const before = tagsOf(b, id);
  const t: BeatTags = before ? { ...before, l: before.l && [...before.l], e: before.e && [...before.e] } : {};
  fn(t);
  const next = cleanTags(t);
  // By content, not key order (a record put back by Zpět may have its keys in another order).
  if (stableStringify(next) === stableStringify(before ?? null)) return false;
  const all = (b.canvas.tags ??= {});
  if (next) all[id] = next;
  else delete all[id];
  return true;
}

/** The line a key names, by id or alias (D-132). */
const lineFor = (b: BeatBoardData, key: string): StoryLane | undefined => laneOf(b.lanes, key);

/** The card's further lines that exist, resolved (aliases), distinct, without its main line; in tag order. */
export function extraLines(b: BeatBoardData, beat: Beat): StoryLane[] {
  const main = lineFor(b, beat.laneId)?.id ?? beat.laneId;
  const out: StoryLane[] = [];
  for (const k of tagsOf(b, beat.id)?.l ?? []) {
    const line = lineFor(b, k);
    if (line && line.id !== main && !out.includes(line)) out.push(line);
  }
  return out;
}

/** The card belongs to the line: its main one or a further one. */
export function hasLine(b: BeatBoardData, beat: Beat, laneId: string): boolean {
  if (beat.laneId === laneId || lineFor(b, beat.laneId)?.id === laneId) return true;
  return extraLines(b, beat).some((l) => l.id === laneId);
}

/** Adds (`on`) or removes a further line of a card. Its main line is never a further one. */
export function setExtraLine(b: BeatBoardData, id: string, laneId: string, on: boolean): boolean {
  const beat = b.beats.find((x) => x.id === id);
  const line = lineFor(b, laneId);
  if (!beat || !line) return false;
  if (on && (lineFor(b, beat.laneId)?.id ?? beat.laneId) === line.id) return false;
  // Already a further line (also by an alias – a line deleted into it): nothing to write.
  if (on && extraLines(b, beat).includes(line)) return false;
  return editTags(b, id, (t) => {
    // Any key naming the same line goes (an alias written by an older edit included).
    const rest = (t.l ?? []).filter((k) => lineFor(b, k)?.id !== line.id);
    if (on && rest.length >= TAG_LINES_MAX) return;
    t.l = on ? [...rest, line.id] : rest;
  });
}

/** Bible characters and places of a card that exist, in tag order. */
export function cardEntities(b: BeatBoardData, beat: Beat, entities: readonly BibleEntity[]): BibleEntity[] {
  const keys = tagsOf(b, beat.id)?.e;
  if (!keys?.length) return [];
  const by = new Map(entities.map((x) => [x.id, x]));
  const out: BibleEntity[] = [];
  for (const k of keys) {
    const x = by.get(k);
    if (x && (x.kind === 'character' || x.kind === 'location')) out.push(x);
  }
  return out;
}

/** Adds (`on`) or removes a Bible character / place of a card. */
export function setEntity(b: BeatBoardData, id: string, entityId: string, on: boolean): boolean {
  if (!entityId || entityId.length > 64 || !safeKey(entityId)) return false;
  return editTags(b, id, (t) => {
    const rest = (t.e ?? []).filter((k) => k !== entityId);
    if (on && rest.length >= TAG_ENTITIES_MAX) return;
    t.e = on ? [...rest, entityId] : rest;
  });
}

/** Sets the story value's charge ('' = none). */
export function setValue(b: BeatBoardData, id: string, v: StoryValue | ''): boolean {
  return editTags(b, id, (t) => {
    if (v) t.v = v;
    else delete t.v;
  });
}

/** The order the key H goes through (Shift+H backwards): none, +, −, ±. */
const VALUE_CYCLE: readonly (StoryValue | '')[] = ['', ...STORY_VALUES];

/** The next charge in the cycle of the key H (`dir` -1 = Shift+H). */
export function nextValue(v: StoryValue | undefined, dir: 1 | -1 = 1): StoryValue | '' {
  const i = VALUE_CYCLE.indexOf(v ?? '');
  return VALUE_CYCLE[(i + dir + VALUE_CYCLE.length) % VALUE_CYCLE.length];
}

/** Sets the structural role ('' = none). */
export function setRole(b: BeatBoardData, id: string, role: string): boolean {
  return editTags(b, id, (t) => {
    if (role) t.r = role;
    else delete t.r;
  });
}

/** The label of a role ('' = none; a key of a newer app: „Jiná role“). */
export function roleLabel(r: string | undefined): string {
  if (!r) return '';
  return STORY_ROLES.find((x) => x.id === r)?.label ?? 'Jiná role';
}

/** The sign of a charge as shown (true minus sign, ±). */
export const valueSign = (v: StoryValue | '' | undefined): string => (v === '+' ? '+' : v === '-' ? '\u2212' : v === '+-' ? '\u00b1' : '');

/** The charge in words (inspector, menu, screen readers). */
export const valueName = (v: StoryValue | '' | undefined): string => (v === '+' ? 'Kladná' : v === '-' ? 'Záporná' : v === '+-' ? 'Smíšená' : 'Žádná');

/** The charge for screen readers and tooltips ('' = none). */
export const valueLabel = (v: StoryValue | '' | undefined): string => (v ? `hodnota ${valueSign(v)} (${valueName(v).toLowerCase()})` : '');

/**
 * What a card's tags say (for screen readers and tooltips): role, value, further lines, characters and places.
 * '' = no tags.
 */
export function tagsText(b: BeatBoardData, beat: Beat, entities: readonly BibleEntity[]): string {
  const t = tagsOf(b, beat.id);
  if (!t) return '';
  const parts: string[] = [];
  const role = roleLabel(t.r);
  if (role) parts.push(`role ${role}`);
  if (t.v) parts.push(valueLabel(t.v));
  const lines = extraLines(b, beat);
  if (lines.length) parts.push(`další linky ${lines.map((l) => l.name).join(', ')}`);
  const ents = cardEntities(b, beat, entities);
  const chars = ents.filter((x) => x.kind === 'character').map((x) => x.name);
  const places = ents.filter((x) => x.kind === 'location').map((x) => x.name);
  if (chars.length) parts.push(`postavy ${chars.join(', ')}`);
  if (places.length) parts.push(`místa ${places.join(', ')}`);
  return parts.join('; ');
}

// ------------------------------------------------------------------ highlight by tags (#257)

/** A highlight by the tags of cards: a Bible character / place, a story value, a line (main or further). */
export type TagHighlight = { kind: 'entity'; id: string } | { kind: 'value'; v: StoryValue } | { kind: 'line'; id: string };

/** The cards a tag highlight lights (a line: its main and further cards; a line or entity gone: none). */
export function beatsWithTag(b: BeatBoardData, hl: TagHighlight): Set<string> {
  const out = new Set<string>();
  for (const beat of b.beats) {
    const t = tagsOf(b, beat.id);
    const lit = hl.kind === 'entity' ? !!t?.e?.includes(hl.id) : hl.kind === 'value' ? t?.v === hl.v : !!lineFor(b, hl.id) && hasLine(b, beat, hl.id);
    if (lit) out.add(beat.id);
  }
  return out;
}

/**
 * What the highlight select offers from the tags (#257): the Bible characters and places on at least one
 * card (Bible order), the values used (+, −, ± order) and the lines with at least one card (main or further).
 */
export function tagHighlightChoices(b: BeatBoardData, entities: readonly BibleEntity[]): { characters: BibleEntity[]; places: BibleEntity[]; values: StoryValue[]; lines: StoryLane[] } {
  const used = new Set<string>();
  const values = new Set<StoryValue>();
  for (const beat of b.beats) {
    const t = tagsOf(b, beat.id);
    for (const e of t?.e ?? []) used.add(e);
    if (t?.v) values.add(t.v);
  }
  const ents = entities.filter((x) => used.has(x.id));
  return {
    characters: ents.filter((x) => x.kind === 'character'),
    places: ents.filter((x) => x.kind === 'location'),
    values: STORY_VALUES.filter((v) => values.has(v)),
    lines: b.lanes.filter((l) => b.beats.some((beat) => hasLine(b, beat, l.id))),
  };
}
