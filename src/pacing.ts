/**
 * Pacing: the plan of the Beat Board against the script (#160, #161) – pure logic, nothing is written.
 *
 * A scene's real length is the estimate the script row of the timeline uses (eighths of a page,
 * 1 page = 1 minute). A card's plan is its place on the timeline (`start`, `length`); its reality is
 * the scenes it covers (D-112); a scene shared by several cards is split among them by their planned
 * lengths. Positions are compared relatively: the script is laid over the part of the plan it already
 * covers (up to the end of the latest card with a scene), so a script still being written – or one that
 * is shorter or longer as a whole – is not reported as shifted everywhere.
 */
import type { Beat, BeatBoardData, Block, PageSize } from './types';
import type { SceneInfo } from './scenes';
import { sceneEighths } from './schedule';
import { actIndexAt, actRanges, sortBeats, totalLength } from './story';
import { scenesOfBeat } from './beatscenes';

/** Length differs by more than this share of the plan … */
export const LENGTH_RATIO = 0.5;
/** … and by at least this many minutes. */
export const LENGTH_MIN = 2;
/** Relative position differs by more than this share of the story. */
export const POS_SHARE = 0.1;
/** An act (or the whole script) runs over its plan by more than this share … */
export const OVER_RATIO = 0.1;
/** … and by at least this many minutes. */
export const OVER_MIN = 2;

export interface SceneTime {
  start: number;
  length: number;
}

/** Real place of every scene in the script (minutes) and the script's length. */
export interface ScriptTimes {
  byId: Map<string, SceneTime>;
  total: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const EPS = 1e-9;

export function scriptTimes(blocks: Block[], scenes: SceneInfo[], size: PageSize): ScriptTimes {
  const byId = new Map<string, SceneTime>();
  let t = 0;
  for (const s of scenes) {
    const length = sceneEighths(blocks, s, size) / 8;
    byId.set(s.id, { start: t, length });
    t += length;
  }
  return { byId, total: t };
}

export interface BeatPace {
  planStart: number;
  planLength: number;
  realStart: number;
  /** End of the latest scene of the card (pages: realStart … realEnd). */
  realEnd: number;
  realLength: number;
  /** Share of the plan the script covers so far (positions are compared within it). */
  covered: number;
  /** real − plan (minutes) */
  lengthDiff: number;
  /** Relative position 0–1 on the timeline / in the script. */
  planPos: number;
  realPos: number;
  lengthOff: boolean;
  posOff: boolean;
}

/**
 * What the pace of every card needs, computed once per render: the cards of each existing scene (story
 * order) and the planned share of the story the script covers so far.
 */
export interface PaceIndex {
  cards: Map<string, Beat[]>;
  /** End of the latest card with an existing scene / timeline length (0–1; 0 = no such card). */
  covered: number;
}

export function paceIndex(b: BeatBoardData, times: ScriptTimes): PaceIndex {
  const cards = new Map<string, Beat[]>();
  let end = 0;
  for (const beat of sortBeats(b, b.beats)) {
    let has = false;
    for (const id of scenesOfBeat(b, beat)) {
      if (!times.byId.has(id)) continue;
      has = true;
      const list = cards.get(id);
      if (list) list.push(beat);
      else cards.set(id, [beat]);
    }
    if (has) end = Math.max(end, beat.start + beat.length);
  }
  const plan = totalLength(b);
  return { cards, covered: plan > 0 ? Math.min(1, end / plan) : 0 };
}

/** The pace of a card, or null when it covers no existing scene. */
export function beatPace(b: BeatBoardData, beat: Beat, times: ScriptTimes, idx: PaceIndex = paceIndex(b, times)): BeatPace | null {
  const own = scenesOfBeat(b, beat).filter((id) => times.byId.has(id));
  if (!own.length) return null;
  const realStart = Math.min(...own.map((id) => times.byId.get(id)!.start));
  const realEnd = Math.max(...own.map((id) => times.byId.get(id)!.start + times.byId.get(id)!.length));
  // A scene shared by several cards counts to each by its planned length (equal shares if none has one).
  const realLength = own.reduce((a, id) => {
    const with_ = idx.cards.get(id) ?? [beat];
    const sum = with_.reduce((x, c) => x + Math.max(0, c.length), 0);
    const share = sum > 0 ? Math.max(0, beat.length) / sum : 1 / with_.length;
    return a + times.byId.get(id)!.length * share;
  }, 0);
  const plan = totalLength(b);
  const planPos = plan > 0 ? beat.start / plan : 0;
  const realPos = times.total > 0 ? (realStart / times.total) * (idx.covered || 1) : 0;
  const lengthDiff = r2(realLength - beat.length);
  return {
    planStart: beat.start,
    planLength: beat.length,
    realStart: r2(realStart),
    realEnd: r2(realEnd),
    realLength: r2(realLength),
    covered: idx.covered || 1,
    lengthDiff,
    planPos,
    realPos,
    // EPS: the thresholds hold for the numbers as shown (0.4 − 0.3 is not more than 0.1).
    lengthOff: Math.abs(lengthDiff) > LENGTH_RATIO * beat.length + EPS && Math.abs(lengthDiff) >= LENGTH_MIN - EPS,
    posOff: Math.abs(planPos - realPos) > POS_SHARE + EPS,
  };
}

export const paceOff = (p: BeatPace | null): boolean => !!p && (p.lengthOff || p.posOff);

export interface ActPace {
  index: number;
  plan: number;
  real: number;
  /** Scenes counted to the act. */
  scenes: number;
  over: boolean;
}

/** More than the plan by OVER_RATIO and OVER_MIN minutes. */
export const runsOver = (real: number, plan: number): boolean => real - plan > OVER_RATIO * plan + EPS && real - plan >= OVER_MIN - EPS;

/**
 * Scenes counted to acts: a covered scene belongs to the act of its earliest card, an uncovered one to
 * the act of the scene before it (scenes before the first card = the first act). Empty when no card
 * covers an existing scene yet – everything would land in the first act.
 */
export function actPaces(b: BeatBoardData, scenes: SceneInfo[], times: ScriptTimes, idx: PaceIndex = paceIndex(b, times)): ActPace[] {
  if (!idx.cards.size) return [];
  const ranges = actRanges(b);
  const out = ranges.map((r) => ({ index: r.index, plan: r.act.length, real: 0, scenes: 0, over: false }));
  if (!out.length) return out;
  let cur = 0;
  for (const s of scenes) {
    const first = idx.cards.get(s.id)?.[0];
    if (first) cur = Math.max(0, Math.min(actIndexAt(b, first.start), out.length - 1));
    out[cur].real += times.byId.get(s.id)?.length ?? 0;
    out[cur].scenes++;
  }
  for (const a of out) {
    a.real = r2(a.real);
    a.over = runsOver(a.real, a.plan);
  }
  return out;
}

/** Cards of an act whose pace is off, in story order. */
export function offCardsOfAct(b: BeatBoardData, actIndex: number, times: ScriptTimes, idx: PaceIndex = paceIndex(b, times)): Beat[] {
  return sortBeats(
    b,
    b.beats.filter((x) => actIndexAt(b, x.start) === actIndex && paceOff(beatPace(b, x, times, idx))),
  );
}

/** "str. 3–5": the pages a stretch of the script lies on (1 page = 1 minute). */
export function pagesOf(start: number, length: number): string {
  const a = Math.floor(start + 1e-6) + 1;
  const z = Math.max(a, Math.ceil(start + length - 1e-6));
  return a === z ? `str. ${a}` : `str. ${a}–${z}`;
}

/** "+6 min", "−2 min", "±0 min". */
export function signedMin(n: number): string {
  const v = (Math.sign(n) * Math.round(Math.abs(n) * 10)) / 10;
  const s = Math.abs(v).toLocaleString('cs-CZ');
  return v > 0 ? `+${s} min` : v < 0 ? `−${s} min` : '±0 min';
}

/** One sentence about the pace of a card (title of the mark, accessible name). */
export function paceText(p: BeatPace): string {
  const parts: string[] = [];
  if (p.lengthOff) parts.push(`délka ve scénáři ${signedMin(p.lengthDiff)} proti plánu`);
  if (p.posOff) parts.push(`ve scénáři ${p.realPos > p.planPos ? 'později' : 'dříve'} (${Math.round(p.realPos * 100)} % místo ${Math.round(p.planPos * 100)} % příběhu)`);
  return parts.length ? `Tempo se liší od plánu: ${parts.join(', ')}.` : 'Tempo odpovídá plánu.';
}
