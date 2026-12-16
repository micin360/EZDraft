/**
 * Pacing: the plan of the Beat Board against the script (#160, #161) – pure logic, nothing is written.
 *
 * A scene's real length is the estimate the script row of the timeline uses (eighths of a page,
 * 1 page = 1 minute). A card's plan is its place on the timeline (`start`, `length`); its reality is
 * the scenes it covers (D-112). Positions are compared relatively (plan / timeline length against
 * script / script length), so a script still being written is not reported as shifted everywhere.
 */
import type { Beat, BeatBoardData, Block, PageSize } from './types';
import type { SceneInfo } from './scenes';
import { sceneEighths } from './schedule';
import { actIndexAt, actRanges, sortBeats, totalLength } from './story';
import { beatsOfScene, scenesOfBeat } from './beatscenes';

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
  realLength: number;
  /** real − plan (minutes) */
  lengthDiff: number;
  /** Relative position 0–1 on the timeline / in the script. */
  planPos: number;
  realPos: number;
  lengthOff: boolean;
  posOff: boolean;
}

/** The pace of a card, or null when it covers no existing scene. */
export function beatPace(b: BeatBoardData, beat: Beat, times: ScriptTimes): BeatPace | null {
  const own = scenesOfBeat(b, beat)
    .map((id) => times.byId.get(id))
    .filter((x): x is SceneTime => !!x);
  if (!own.length) return null;
  const realStart = Math.min(...own.map((x) => x.start));
  const realLength = own.reduce((a, x) => a + x.length, 0);
  const plan = totalLength(b);
  const planPos = plan > 0 ? beat.start / plan : 0;
  const realPos = times.total > 0 ? realStart / times.total : 0;
  const lengthDiff = r2(realLength - beat.length);
  return {
    planStart: beat.start,
    planLength: beat.length,
    realStart: r2(realStart),
    realLength: r2(realLength),
    lengthDiff,
    planPos,
    realPos,
    lengthOff: Math.abs(lengthDiff) > LENGTH_RATIO * beat.length && Math.abs(lengthDiff) >= LENGTH_MIN,
    posOff: Math.abs(planPos - realPos) > POS_SHARE,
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
export const runsOver = (real: number, plan: number): boolean => real - plan > OVER_RATIO * plan && real - plan >= OVER_MIN;

/**
 * Scenes counted to acts: a covered scene belongs to the act of its earliest card, an uncovered one to
 * the act of the scene before it (scenes before the first card = the first act).
 */
export function actPaces(b: BeatBoardData, scenes: SceneInfo[], times: ScriptTimes): ActPace[] {
  const ranges = actRanges(b);
  const out = ranges.map((r) => ({ index: r.index, plan: r.act.length, real: 0, scenes: 0, over: false }));
  if (!out.length) return out;
  let cur = 0;
  for (const s of scenes) {
    const first = beatsOfScene(b, s.id)[0];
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
export function offCardsOfAct(b: BeatBoardData, actIndex: number, times: ScriptTimes): Beat[] {
  return sortBeats(
    b,
    b.beats.filter((x) => actIndexAt(b, x.start) === actIndex && paceOff(beatPace(b, x, times))),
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
