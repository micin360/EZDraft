/**
 * TV season outline (#361, D-180) – pure logic, testable without a browser.
 *
 * A season is a file of its own (`Project.season`): its Beat Board's acts are the episodes (one column each),
 * its lanes the season's story lines, its Bible the season's recurring characters and places. „Vytvořit
 * scénáře epizod“ makes one project per column (`Project.episode`) with the column's cards in its lane „Ze
 * série“. The two files know each other by ids only; where they are is on the device (seasonview.ts).
 *
 * Exchange: every window writes only its own file and reads the other one. Linked cards are compared three-way
 * against the base both files last agreed on: a change of one side is taken, a change of both keeps this
 * side's version and records the other one as a conflict to resolve (D-180, Q1 a). Deletions never travel.
 * The season's characters and places are linked items of the episode's Bible: their texts and images come
 * from the season (Q2 a).
 */
import { addConflicts, hash53, valueConflictId } from './conflicts';
import { actRanges, beatsByAct, totalLength } from './story';
import {
  Beat,
  BibleEntity,
  CONFLICT_LIMITS,
  EpisodeLink,
  LANE_COLORS,
  MergeConflict,
  newPid,
  newProject,
  plotMirror,
  Project,
  SeasonData,
  StoryAct,
  uid,
  ACT_COLORS,
} from './types';
import { clipText } from './shorttext';

/** The episode's lane with the cards taken from the season (fixed id: two devices adding it make one). */
export const SEASON_LANE = 'season';
export const SEASON_LANE_NAME = 'Ze série';
/** Episodes of a new season. */
export const NEW_SEASON_EPISODES = 6;
/** An act (episode) of a new season, in minutes – only the columns' order matters. */
const EPISODE_LENGTH = 10;
/** Kinds of the season's Bible shared with its episodes: recurring characters and places. */
export const SHARED_KINDS: readonly BibleEntity['kind'][] = ['character', 'location'];

export const isSeason = (p: Pick<Project, 'season'>): boolean => !!p.season;
/** The workspaces of a season's file: its board, its Bible, its research (no script, schedule or budget). */
export const SEASON_VIEWS: readonly string[] = ['beats', 'bible', 'research'];
export const seasonShows = (p: Pick<Project, 'season'>, view: string): boolean => !p.season || SEASON_VIEWS.includes(view);
export const isEpisode = (p: Pick<Project, 'episode'>): boolean => !!p.episode;

/** An id derived from another one (≤ 64 characters, the same on every device). */
const derived = (prefix: string, id: string): string => (id.length + prefix.length <= 64 ? prefix + id : prefix + hash53(id).toString(36));
/** The episode card made of a season card: the same id on every device, so two exchanges never add it twice. */
export const episodeBeatId = (seasonBeat: string): string => derived('se-', seasonBeat);
/** The episode's linked Bible item of a season item. */
export const episodeEntityId = (seasonEntity: string): string => derived('sb-', seasonEntity);

/** A new season: `n` episodes as columns, the usual story lines, no script. */
export function newSeason(title: string, n = NEW_SEASON_EPISODES): Project {
  const p = newProject([{ id: uid(), type: 'action', text: '' }]);
  p.meta.title = title.trim();
  const acts: StoryAct[] = [];
  for (let i = 0; i < n; i++) acts.push({ id: uid(), name: `Epizoda ${i + 1}`, color: ACT_COLORS[i % ACT_COLORS.length], length: EPISODE_LENGTH });
  p.beatBoard.acts = acts;
  p.beatBoard.view = { ...p.beatBoard.view, mode: 'acts' };
  p.season = { id: newPid(), eps: {}, cards: {} };
  return p;
}

/** The name of an episode's project: „<season> – <episode>“ (an unnamed episode by its number). */
export function episodeName(seasonTitle: string, act: StoryAct, index: number): string {
  const ep = act.name.trim() || `Epizoda ${index + 1}`;
  const s = seasonTitle.trim();
  return s ? `${s} – ${ep}` : ep;
}

export interface EpisodeColumn {
  act: StoryAct;
  index: number;
  beats: Beat[];
  /** When its script was made (any device); undefined = not yet. */
  made?: number;
}

/** The season's columns: its acts with their cards and whether the episode's script exists. */
export function episodeColumns(p: Project): EpisodeColumn[] {
  const eps = p.season?.eps ?? {};
  return beatsByAct(p.beatBoard).map((g) => ({ act: g.act, index: g.index, beats: g.beats, ...(g.act.id in eps ? { made: eps[g.act.id] } : {}) }));
}

/** Columns whose script is still to be made. */
export const columnsToMake = (p: Project): EpisodeColumn[] => episodeColumns(p).filter((c) => c.made === undefined);

/** The episode project of a season's column (its cards and the season's characters and places in it). */
export function makeEpisode(season: Project, actId: string, now = Date.now()): Project | null {
  if (!season.season) return null;
  const col = episodeColumns(season).find((c) => c.act.id === actId);
  if (!col) return null;
  const p = newProject();
  p.meta.title = episodeName(season.meta.title, col.act, col.index);
  p.episode = { sid: season.season.id, eid: actId, name: season.meta.title.trim(), cards: {} };
  exchange(p, season, { now });
  return p;
}

/** Records in the season that a column's episode was made (and its cards' common base). */
export function markMade(season: Project, ep: Project, now = Date.now()): void {
  if (!season.season || !ep.episode || ep.episode.sid !== season.season.id) return;
  const s = season.season;
  s.eps[ep.episode.eid] = s.eps[ep.episode.eid] ?? now;
  for (const c of Object.values(ep.episode.cards)) if (!s.cards[c.s]) s.cards[c.s] = { e: ep.episode.eid, ...(c.t !== undefined ? { t: c.t } : {}), ...(c.x !== undefined ? { x: c.x } : {}) };
}

export type CardLink = { kind: 'episode'; eid: string; beat: string } | { kind: 'season'; beat: string };

/** Where a card is linked to: a season card to its episode's card, an episode card to the season's. */
export function cardLink(p: Project, beatId: string): CardLink | null {
  if (p.season) {
    const c = p.season.cards[beatId];
    if (c) return { kind: 'episode', eid: c.e, beat: episodeBeatId(beatId) };
    return null;
  }
  const e = p.episode?.cards[beatId];
  return e ? { kind: 'season', beat: e.s } : null;
}

/** The act (column) of a season an episode belongs to – null when the season no longer has it. */
export function columnOf(season: Project, eid: string): EpisodeColumn | null {
  return episodeColumns(season).find((c) => c.act.id === eid) ?? null;
}

// ------------------------------------------------------------------ the exchange

export interface ExchangeResult {
  /** Something in the own project changed (cards, links, Bible, names). */
  changed: boolean;
  /** Card fields taken from the other file. */
  taken: number;
  /** Conflicts recorded (both files changed the same field). */
  conflicts: number;
  /** Cards added (episode: new cards of its column). */
  added: number;
  /** The episode's linked Bible items added or updated. */
  entities: number;
}

/**
 * Three-way of one field. `agreed` = the value both files last had (this file's record), `otherAgreed` = the
 * other file's record of it, `reported` = the other version this file already keeps as a conflict. Returns the
 * value to keep, the new records and – when both sides changed – the other version to report.
 */
export function threeWay(
  agreed: string | undefined,
  otherAgreed: string | undefined,
  reported: string | undefined,
  mine: string,
  theirs: string,
): { value: string; agreed: string | undefined; reported?: string; other?: string } {
  if (mine === theirs) return { value: mine, agreed: mine };
  // Already a conflict here: kept as it is until one side changes again.
  if (reported !== undefined && theirs === reported) return { value: mine, agreed, reported };
  // The other file has not changed it since it last agreed (or it is an older copy): nothing to take.
  if (otherAgreed !== undefined && theirs === otherAgreed) return { value: mine, agreed };
  // This file took the reported version, or the other file took this file's value (its record = mine): what
  // differs now is the other file's change.
  const base = reported !== undefined && mine === reported ? reported : otherAgreed !== undefined && otherAgreed === mine ? otherAgreed : (agreed ?? otherAgreed);
  if (base !== undefined && theirs === base) return { value: mine, agreed };
  if (base !== undefined && mine === base) return { value: theirs, agreed: theirs };
  // Both changed (or never agreed): this side's version stays, the other one becomes a conflict (once).
  return { value: mine, agreed, reported: theirs, other: theirs };
}

type Who = { now?: number; by?: string };

function conflictOf(beat: string, field: 'title' | 'text', kept: string, other: string, who: Who): MergeConflict {
  const place = { col: 'beats', item: beat, field };
  const fits = other.length <= CONFLICT_LIMITS.value && kept.length <= CONFLICT_LIMITS.value;
  return {
    id: valueConflictId('value', place, kept, other),
    state: 'open',
    kind: 'value',
    place,
    ...(fits ? { kept, other } : { kept: clipText(kept, CONFLICT_LIMITS.value), cut: true as const }),
    at: new Date(who.now ?? Date.now()).toISOString(),
    ...(who.by ? { by: who.by } : {}),
  };
}

type CardRec = { t?: string; x?: string; ot?: string; ox?: string };

/** Exchanges a pair of linked cards: `own` gets what changed on the other side; `rec` (this file's) is updated. */
function exchangeCard(own: Beat, theirs: Beat, rec: CardRec, otherRec: CardRec | undefined, who: Who, out: ExchangeResult, found: MergeConflict[]): boolean {
  let changed = false;
  for (const [field, key, rkey] of [['title', 't', 'ot'], ['text', 'x', 'ox']] as const) {
    const r = threeWay(rec[key], otherRec?.[key], rec[rkey], own[field], theirs[field]);
    if (r.value !== own[field]) {
      own[field] = r.value;
      out.taken++;
      out.changed = true;
    }
    if (r.other !== undefined) found.push(conflictOf(own.id, field, own[field], r.other, who));
    if (rec[key] !== r.agreed) {
      if (r.agreed === undefined) delete rec[key];
      else rec[key] = r.agreed;
      changed = true;
    }
    if (rec[rkey] !== r.reported) {
      if (r.reported === undefined) delete rec[rkey];
      else rec[rkey] = r.reported;
      changed = true;
    }
  }
  return changed;
}

/**
 * Exchanges a season and one of its episodes from `own`'s side: `own` is changed (never `other`). Files of
 * another season, or a season and a project that is not its episode, change nothing.
 */
export function exchange(own: Project, other: Project, who: Who = {}): ExchangeResult {
  const out: ExchangeResult = { changed: false, taken: 0, conflicts: 0, added: 0, entities: 0 };
  const found: MergeConflict[] = [];
  if (own.season && other.episode?.sid === own.season.id) seasonSide(own, other, own.season, other.episode, who, out, found);
  else if (own.episode && other.season?.id === own.episode.sid) episodeSide(own, other, own.episode, who, out, found);
  if (found.length) {
    const had = new Set((own.mergeConflicts ?? []).map((c) => c.id));
    const fresh = found.filter((c) => !had.has(c.id));
    if (fresh.length) {
      addConflicts(own, fresh);
      out.conflicts = fresh.length;
      out.changed = true;
    }
  }
  return out;
}

function seasonSide(own: Project, ep: Project, s: SeasonData, link: EpisodeLink, who: Who, out: ExchangeResult, found: MergeConflict[]) {
  // An episode made on another device: its column is marked made here too.
  if (!(link.eid in s.eps)) {
    s.eps[link.eid] = who.now ?? Date.now();
    out.changed = true;
  }
  const mine = new Map(own.beatBoard.beats.map((b) => [b.id, b]));
  const theirs = new Map(ep.beatBoard.beats.map((b) => [b.id, b]));
  for (const [epBeat, ec] of Object.entries(link.cards)) {
    const sb = mine.get(ec.s);
    const eb = theirs.get(epBeat);
    let rec = s.cards[ec.s];
    if (!rec) {
      // Linked on another device: the episode's base is the common one.
      rec = s.cards[ec.s] = { e: link.eid, ...(ec.t !== undefined ? { t: ec.t } : {}), ...(ec.x !== undefined ? { x: ec.x } : {}) };
      out.changed = true;
    }
    // A season card belongs to one episode: the one it was first taken to (never two exchanging it in turns).
    if (rec.e !== link.eid) continue;
    if (!sb || !eb) continue; // deleted on one side: nothing travels
    if (exchangeCard(sb, eb, rec, ec, who, out, found)) out.changed = true;
  }
}

function episodeSide(own: Project, season: Project, link: EpisodeLink, who: Who, out: ExchangeResult, found: MergeConflict[]) {
  const name = clipText(season.meta.title.trim(), 200);
  if (link.name !== name) {
    link.name = name;
    out.changed = true;
  }
  const s = season.season!;
  const mine = new Map(own.beatBoard.beats.map((b) => [b.id, b]));
  const theirs = new Map(season.beatBoard.beats.map((b) => [b.id, b]));
  const linked = new Set(Object.values(link.cards).map((c) => c.s));
  // Linked cards: exchanged.
  for (const [epBeat, ec] of Object.entries(link.cards)) {
    const eb = mine.get(epBeat);
    const sb = theirs.get(ec.s);
    if (!eb || !sb) continue;
    const sc = s.cards[ec.s];
    // Taken to another episode first (it was moved to this column later): exchanged there only.
    if (sc && sc.e !== link.eid) continue;
    if (exchangeCard(eb, sb, ec, sc, who, out, found)) out.changed = true;
  }
  // New cards of its column: added to the lane „Ze série“ (a card the episode deleted keeps its link – never back).
  const col = columnOf(season, link.eid);
  if (col) {
    // Never a card the season has linked to another episode (moved here from its column, its act deleted).
    const fresh = col.beats.filter((b) => !linked.has(b.id) && !mine.has(episodeBeatId(b.id)) && (!s.cards[b.id] || s.cards[b.id].e === link.eid));
    if (fresh.length) {
      const lane = ensureSeasonLane(own);
      const total = totalLength(own.beatBoard) || 1;
      const span = Math.max(col.act.length, 0.0001);
      const start = actRanges(season.beatBoard)[col.index]?.start ?? 0;
      for (const b of fresh) {
        const id = episodeBeatId(b.id);
        const at = Math.min(Math.max(0, ((b.start - start) / span) * total), Math.max(0, total - 0.01));
        own.beatBoard.beats.push({ id, title: b.title, text: b.text, color: b.color, laneId: lane, start: Math.round(at * 100) / 100, length: Math.max(0.5, Math.min(b.length, total / 4)), comments: [] });
        const type = season.beatBoard.canvas.type?.[b.id];
        if (type && own.beatBoard.canvas.type) own.beatBoard.canvas.type[id] = type;
        link.cards[id] = { s: b.id, t: b.title, x: b.text };
        out.added++;
      }
      out.changed = true;
    }
  }
  // The season's characters and places: linked items of the episode's Bible, their texts from the season.
  const bySrc = new Map(own.bible.entities.filter((e) => e.src).map((e) => [e.src!, e]));
  for (const se of season.bible.entities) {
    if (!SHARED_KINDS.includes(se.kind) || se.src) continue;
    const have = bySrc.get(se.id);
    if (!have) {
      const id = episodeEntityId(se.id);
      if (own.bible.entities.some((e) => e.id === id)) continue;
      own.bible.entities.push({ ...copyFields(se), id, src: se.id, ...(se.dayRate ? { dayRate: se.dayRate } : {}) });
      out.entities++;
      out.changed = true;
    } else if (differs(have, se)) {
      Object.assign(have, copyFields(se));
      out.entities++;
      out.changed = true;
    }
  }
}

/** The fields an episode's linked item takes from the season (its scene links, budget rate and breakdown stay its own). */
function copyFields(se: BibleEntity): Omit<BibleEntity, 'id'> {
  return { kind: se.kind, name: se.name, description: se.description, category: se.category, aliases: [...se.aliases], images: [...se.images], updatedAt: se.updatedAt };
}

function differs(a: BibleEntity, b: BibleEntity): boolean {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i]);
  return a.kind !== b.kind || a.name !== b.name || a.description !== b.description || a.category !== b.category || !same(a.aliases, b.aliases) || !same(a.images, b.images);
}

/** The lane „Ze série“ of an episode (made again when deleted); its id. */
export function ensureSeasonLane(p: Project): string {
  if (!p.beatBoard.lanes.some((l) => l.id === SEASON_LANE)) {
    p.beatBoard.lanes.unshift({ id: SEASON_LANE, name: SEASON_LANE_NAME, color: LANE_COLORS[LANE_COLORS.length - 1] });
    p.plotLines = plotMirror(p.beatBoard.lanes);
  }
  return SEASON_LANE;
}

/** An episode's linked Bible item: its texts and images are edited in the season. */
export const isSeasonItem = (e: Pick<BibleEntity, 'src'>): boolean => !!e.src;
