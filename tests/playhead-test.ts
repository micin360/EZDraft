// Playhead of the Beat Board timeline (#162) – pure logic.
import { BIG_STEP, cardsAt, clampTime, keyTime, playheadText, spanAt, STEP, timeOfScene } from '../src/playhead';
import { newBeat, type SceneSpan } from '../src/story';
import { emptyBoard } from '../src/types';
import type { SceneInfo } from '../src/scenes';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const span = (id: string, label: string, start: number, length: number, realStart = start / 10): SceneSpan => ({
  scene: { id, label, location: 'MÍSTO ' + label, characters: [] } as unknown as SceneInfo,
  start,
  length,
  realStart,
  realLength: length / 10,
});

{
  const b = emptyBoard(); // 100 min, acts 25 / 50 / 25
  const a = newBeat(b, 'lane1', 10, { title: 'A', length: 5 });
  const c = newBeat(b, 'lane2', 12, { title: 'C', length: 10 });
  const z = newBeat(b, 'lane1', 40, { title: 'Z', length: 0 });
  eq('clamp: within the timeline, rounded', [clampTime(b, -3), clampTime(b, 140), clampTime(b, 12.345)], [0, 100, 12.35]);
  eq('cards at: overlapping, in story order', cardsAt(b, 12).map((x) => x.title), ['A', 'C']);
  eq('cards at: the end is outside', cardsAt(b, 15).map((x) => x.title), ['C']);
  eq('cards at: the start is inside', cardsAt(b, 10).map((x) => x.title), ['A']);
  eq('cards at: a card of no length only at its start', [cardsAt(b, 40).map((x) => x.id), cardsAt(b, 40.1).length], [[z.id], 0]);
  eq('cards at: a filter', cardsAt(b, 12, (x) => x.laneId === 'lane2').map((x) => x.id), [c.id]);

  eq('keys: arrows', [keyTime(b, 10, 'ArrowRight', false), keyTime(b, 10, 'ArrowLeft', false), keyTime(b, 10, 'ArrowUp', false), keyTime(b, 10, 'ArrowDown', false)], [10 + STEP, 10 - STEP, 10 + STEP, 10 - STEP]);
  eq('keys: Shift = big step', [keyTime(b, 10, 'ArrowRight', true), keyTime(b, 2, 'ArrowLeft', true)], [10 + BIG_STEP, 0]);
  eq('keys: Home / End', [keyTime(b, 50, 'Home', false), keyTime(b, 50, 'End', false)], [0, 100]);
  eq('keys: PageDown = the next card start', [keyTime(b, 10, 'PageDown', false), keyTime(b, 12, 'PageDown', false), keyTime(b, 40, 'PageDown', false)], [12, 40, 100]);
  eq('keys: PageUp = the previous card start', [keyTime(b, 12, 'PageUp', false), keyTime(b, 11, 'PageUp', false), keyTime(b, 10, 'PageUp', false)], [10, 10, 0]);
  eq('keys: past the end -> clamped', keyTime(b, 99.8, 'ArrowRight', false), 100);
  {
    // A start finer than the playhead's 0.01 (typed in the inspector): found, and PageDown goes past it.
    const f = emptyBoard();
    const x = newBeat(f, 'lane1', 0, { length: 3 });
    x.start = 12.344;
    const y = newBeat(f, 'lane1', 20, { length: 3 });
    eq('cards at: a start finer than the playhead', cardsAt(f, clampTime(f, 12.344)).map((q) => q.id), [x.id]);
    eq('keys: PageDown / PageUp past a fine start', [keyTime(f, 12.34, 'PageDown', false), keyTime(f, 12.34, 'PageUp', false), keyTime(f, 20, 'PageUp', false)], [y.start, 0, 12.34]);
  }
  eq('keys: PageUp with a filter and equal starts', keyTime(b, 40, 'PageUp', false, (x) => x.laneId === 'lane2'), 12);
  eq('keys: other keys do nothing', [keyTime(b, 10, 'a', false), keyTime(b, 10, 'Enter', false)], [null, null]);
  eq('keys: PageDown with a filter', keyTime(b, 10, 'PageDown', false, (x) => x.laneId === 'lane1'), 40);

  const spans = [span('s1', '1', 0, 30), span('s2', '2', 30, 50), span('s3', '3', 80, 20)];
  eq('span at: inside, at the start, at the very end', [spanAt(spans, 10)?.scene.id, spanAt(spans, 30)?.scene.id, spanAt(spans, 100)?.scene.id], ['s1', 's2', 's3']);
  eq('span at: no scenes', spanAt([], 10), null);
  eq('span at: beyond the last scene', spanAt([span('s1', '1', 0, 30)], 50), null);
  eq('time of a scene', [timeOfScene(spans, 's2'), timeOfScene(spans, 'nope')], [30, null]);

  eq('text: act, scene with page, cards', playheadText(b, 12, spans[0], cardsAt(b, 12)), '12 min · Akt 1 · Sc. 1 MÍSTO 1 (str. 1) · 2 kartičky');
  eq('text: an act boundary belongs to the next act', playheadText(b, 25, null, []), '25 min · Akt 2 · mimo scénář · žádná kartička');
  eq('text: no scene, no card', playheadText(b, 60, null, []), '60 min · Akt 2 · mimo scénář · žádná kartička');
  eq('text: the end belongs to the last act; page from the real start', playheadText(b, 100, spans[2], [z, a, c, a, c]), '100 min · Akt 3 · Sc. 3 MÍSTO 3 (str. 9) · 5 kartiček');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
