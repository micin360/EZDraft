/**
 * Playhead of the Beat Board timeline (#162) – pure logic: what lies under it, keyboard steps and the
 * text for screen readers. The playhead is a place in story time (minutes); it is never saved.
 */
import type { Beat, BeatBoardData } from './types';
import { actRanges, fmtMin, sortBeats, totalLength } from './story';
import type { SceneSpan } from './story';

/** Small / large keyboard step (minutes). */
export const STEP = 0.5;
export const BIG_STEP = 5;

/** Tolerance of "at the same place": the playhead is rounded to 0.01 min, a card start need not be. */
const EPS = 0.005;

export const clampTime = (b: BeatBoardData, t: number): number => {
  const total = totalLength(b);
  return Math.round(Math.min(Math.max(0, t), total) * 100) / 100;
};

/** Cards under the playhead (start ≤ t < end; a card of no length only at its start), in story order. */
export function cardsAt(b: BeatBoardData, t: number, visible: (beat: Beat) => boolean = () => true): Beat[] {
  return sortBeats(
    b,
    b.beats.filter((x) => visible(x) && x.start <= t + EPS && (t < x.start + x.length - EPS || Math.abs(x.start - t) < EPS)),
  );
}

/** The scene of the script row at a place (the spans are scaled to the timeline, see scriptTimeline). */
export function spanAt(spans: readonly SceneSpan[], t: number): SceneSpan | null {
  let hit: SceneSpan | null = null;
  for (const s of spans) if (s.start <= t + 1e-9) hit = s;
  if (!hit) return spans[0] ?? null;
  // Beyond the last scene's end = no scene (the script is shorter than the timeline only by rounding).
  return t <= hit.start + hit.length + 1e-9 ? hit : null;
}

/** Where a scene starts on the timeline (null = not in the script). */
export function timeOfScene(spans: readonly SceneSpan[], sceneId: string): number | null {
  return spans.find((s) => s.scene.id === sceneId)?.start ?? null;
}

/**
 * The playhead after a key (null = the key does nothing): arrows by STEP (Shift = BIG_STEP),
 * PageUp / PageDown to the start of the previous / next card, Home / End.
 */
export function keyTime(b: BeatBoardData, t: number, key: string, shift: boolean, visible: (beat: Beat) => boolean = () => true): number | null {
  const total = totalLength(b);
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return clampTime(b, t - (shift ? BIG_STEP : STEP));
    case 'ArrowRight':
    case 'ArrowUp':
      return clampTime(b, t + (shift ? BIG_STEP : STEP));
    case 'Home':
      return 0;
    case 'End':
      return clampTime(b, total);
    case 'PageUp': {
      const starts = [...new Set(b.beats.filter(visible).map((x) => x.start))].filter((s) => s < t - EPS).sort((x, y) => y - x);
      return starts.length ? clampTime(b, starts[0]) : 0;
    }
    case 'PageDown': {
      const starts = [...new Set(b.beats.filter(visible).map((x) => x.start))].filter((s) => s > t + EPS).sort((x, y) => x - y);
      return starts.length ? clampTime(b, starts[0]) : clampTime(b, total);
    }
  }
  return null;
}

const cardsWord = (n: number) => (n === 1 ? 'kartička' : n >= 2 && n <= 4 ? 'kartičky' : 'kartiček');

/** "12,5 min · Akt 2 · Sc. 3 KAVÁRNA (str. 6) · 2 kartičky" – the value text of the slider and the readout. */
export function playheadText(b: BeatBoardData, t: number, span: SceneSpan | null, cards: readonly Beat[]): string {
  const parts = [`${fmtMin(t)} min`];
  const r = actRanges(b);
  const act = r.find((x) => t < x.end) ?? r[r.length - 1];
  if (act) parts.push(act.act.name || `Akt ${act.index + 1}`);
  if (span) parts.push(`Sc. ${span.scene.label}${span.scene.location ? ` ${span.scene.location}` : ''} (str. ${Math.floor(span.realStart + 1e-6) + 1})`);
  else parts.push('mimo scénář');
  parts.push(cards.length ? `${cards.length} ${cardsWord(cards.length)}` : 'žádná kartička');
  return parts.join(' · ');
}
