// Pacing: the Beat Board plan against the script (#160, #161) – pure logic.
import { actPaces, beatPace, offCardsOfAct, pagesOf, paceOff, paceText, runsOver, scriptTimes, signedMin, type ScriptTimes } from '../src/pacing';
import { addMoreScene } from '../src/beatscenes';
import { newBeat } from '../src/story';
import { Block, emptyBoard } from '../src/types';
import { getScenes } from '../src/scenes';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

/** Script times by hand: scene ids s0..sN with the given lengths (minutes), one after another. */
function times(lengths: number[]): ScriptTimes {
  const byId = new Map<string, { start: number; length: number }>();
  let t = 0;
  lengths.forEach((l, i) => {
    byId.set('s' + i, { start: t, length: l });
    t += l;
  });
  return { byId, total: t };
}
const scenes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: 's' + i }) as never);

// ------------------------------------------------------------------ script times from real blocks
{
  const blocks = [
    { id: 'h1', type: 'scene', text: 'INT. A - DEN' },
    ...Array.from({ length: 20 }, (_, i) => ({ id: 'a' + i, type: 'action', text: 'Řádek akce.' })),
    { id: 'h2', type: 'scene', text: 'EXT. B - NOC' },
    { id: 'b1', type: 'action', text: 'Krátce.' },
  ] as unknown as Block[];
  const sc = getScenes(blocks);
  const t = scriptTimes(blocks, sc, 'a4');
  const a = t.byId.get('h1')!;
  const b = t.byId.get('h2')!;
  eq('script times: scenes one after another', [a.start, b.start === a.length, t.total === a.length + b.length], [0, true, true]);
  eq('script times: a longer scene takes longer', a.length > b.length, true);
  eq('script times: at least an eighth of a page', b.length >= 1 / 8, true);
  eq('script times: no scenes', scriptTimes([], [], 'a4').total, 0);
}

// ------------------------------------------------------------------ the pace of a card
{
  // Plan: 100 min (default board). Script: 10 scenes × 5 min = 50 min.
  const t = times(Array(10).fill(5));
  const b = emptyBoard();
  const ok = newBeat(b, 'lane1', 20, { sceneId: 's2', length: 5 }); // plan 20 % · script 10/50 = 20 %
  const long = newBeat(b, 'lane1', 40, { sceneId: 's4', length: 2 }); // script 5 min: +3 > 50 % of 2 and ≥ 2
  const shift = newBeat(b, 'lane1', 80, { sceneId: 's1', length: 5 }); // plan 80 % · script 10 %
  const none = newBeat(b, 'lane1', 50, { sceneId: 'gone' });
  const multi = newBeat(b, 'lane1', 60, { sceneId: 's7', length: 10 });
  addMoreScene(b, multi.id, 's6'); // script: s6 + s7 = 30–40 min, 10 min
  newBeat(b, 'lane1', 95, { sceneId: 's9', length: 5 }); // the script covers the whole plan
  const p = beatPace(b, ok, t)!;
  eq('pace: plan and script', [p.planStart, p.planLength, p.realStart, p.realLength, p.lengthDiff], [20, 5, 10, 5, 0]);
  eq('pace: relative positions', [p.planPos, p.realPos], [0.2, 0.2]);
  eq('pace: in line with the plan', [p.lengthOff, p.posOff, paceOff(p)], [false, false, false]);
  const pl = beatPace(b, long, t)!;
  eq('pace: longer than planned', [pl.lengthDiff, pl.lengthOff, pl.posOff], [3, true, false]);
  const ps = beatPace(b, shift, t)!;
  eq('pace: shifted in the story', [ps.posOff, ps.lengthOff], [true, false]);
  eq('pace: a card without an existing scene -> null', beatPace(b, none, t), null);
  eq('pace: a card without a scene -> not off', paceOff(null), false);
  const pm = beatPace(b, multi, t)!;
  eq('pace: several scenes – earliest start, sum of lengths', [pm.realStart, pm.realLength, pm.lengthOff], [30, 10, false]);
  // Thresholds: +50 % exactly is not off, under 2 minutes is not off.
  const b2 = emptyBoard();
  const half = newBeat(b2, 'lane1', 0, { sceneId: 's0', length: 4 });
  const t2 = times([6]);
  eq('pace: +50 % exactly -> not off', beatPace(b2, half, t2)!.lengthOff, false);
  half.length = 3.9;
  eq('pace: over 50 % and ≥ 2 min -> off', beatPace(b2, half, t2)!.lengthOff, true);
  const b2s = emptyBoard();
  const small = newBeat(b2s, 'lane1', 0, { sceneId: 's0', length: 2.5 });
  eq('pace: under 2 minutes -> not off', beatPace(b2s, small, times([1]))!.lengthOff, false);
  small.length = 4.5;
  eq('pace: shorter than planned -> off', [beatPace(b2s, small, times([1.5]))!.lengthDiff, beatPace(b2s, small, times([1.5]))!.lengthOff], [-3, true]);
  // Position: 10 % exactly is not off (the script covers the whole plan).
  const b3 = emptyBoard();
  const at = newBeat(b3, 'lane1', 30, { sceneId: 's2', length: 5 });
  newBeat(b3, 'lane1', 90, { sceneId: 's9', length: 10 });
  eq('pace: 10 % apart -> not off', beatPace(b3, at, times(Array(10).fill(5)))!.posOff, false);
  at.start = 30.5;
  eq('pace: more than 10 % apart -> off', beatPace(b3, at, times(Array(10).fill(5)))!.posOff, true);
  // Edges: exactly 2 minutes over 50 % -> off; 40 % against 30 % is exactly 10 % -> not off.
  const e2 = emptyBoard();
  const ex = newBeat(e2, 'lane1', 0, { sceneId: 's0', length: 3 });
  eq('pace: exactly 2 min (over 50 %) -> off', beatPace(e2, ex, times([5]))!.lengthOff, true);
  const e3 = emptyBoard();
  const ey = newBeat(e3, 'lane1', 40, { sceneId: 's3', length: 5 });
  newBeat(e3, 'lane1', 95, { sceneId: 's9', length: 5 });
  eq('pace: 40 % against 30 % -> not off (no rounding error)', beatPace(e3, ey, times(Array(10).fill(5)))!.posOff, false);
  // Pages of a card with scenes far apart: from the first to the last one.
  const far = emptyBoard();
  const fc = newBeat(far, 'lane1', 0, { sceneId: 's1', length: 10 });
  addMoreScene(far, fc.id, 's7');
  const fp = beatPace(far, fc, times(Array(10).fill(5)))!;
  eq('pace: scenes far apart -> pages from the first to the last', [fp.realStart, fp.realEnd, fp.realLength, pagesOf(fp.realStart, fp.realEnd - fp.realStart)], [5, 40, 10, 'str. 6–40']);
  // A script still being written: half the plan has scenes (cards up to 50 min) – the script is laid
  // over that half, so a card in its place is not shifted.
  const w = emptyBoard();
  const w1 = newBeat(w, 'lane1', 20, { sceneId: 's2', length: 5 });
  newBeat(w, 'lane1', 45, { sceneId: 's4', length: 5 });
  const wt = times([10, 10, 10, 10, 10]); // 50 min written
  const wp = beatPace(w, w1, wt)!;
  eq('pace: a half-written script -> laid over the covered half', [wp.planPos, wp.realPos, wp.posOff], [0.2, 0.2, false]);
  // A scene shared by two cards is split by their planned lengths (no false ± on both).
  const sh = emptyBoard();
  const sa = newBeat(sh, 'lane1', 0, { sceneId: 's0', length: 3 });
  const sb = newBeat(sh, 'lane2', 3, { sceneId: 's0', length: 3 });
  const st = times([6]);
  eq('pace: a shared scene split by plan', [beatPace(sh, sa, st)!.realLength, beatPace(sh, sb, st)!.lengthOff], [3, false]);
  const sz = emptyBoard();
  const za = newBeat(sz, 'lane1', 0, { sceneId: 's0', length: 0 });
  newBeat(sz, 'lane1', 0, { sceneId: 's0', length: 0 });
  eq('pace: shared, no planned length -> equal shares', beatPace(sz, za, st)!.realLength, 3);
  eq('pace: an empty script -> position 0', beatPace(b3, at, { byId: new Map([['s2', { start: 0, length: 0 }]]), total: 0 })!.realPos, 0);
  eq('pace text', [paceText(pl), paceText(ps), paceText(p)], [
    'Tempo se liší od plánu: délka ve scénáři +3 min proti plánu.',
    'Tempo se liší od plánu: ve scénáři dříve (10 % místo 80 % příběhu).',
    'Tempo odpovídá plánu.',
  ]);
}

// ------------------------------------------------------------------ acts against the plan
{
  // Acts 25 / 50 / 25 min. Scenes 0–5 of 10 min each.
  const t = times([10, 10, 10, 10, 10, 10]);
  const b = emptyBoard();
  newBeat(b, 'lane1', 30, { sceneId: 's1' }); // act 2
  newBeat(b, 'lane1', 80, { sceneId: 's4' }); // act 3
  newBeat(b, 'lane1', 5, { sceneId: 's4' }); // earlier card of s4 in act 1 -> s4 counts to act 1
  const a = actPaces(b, scenes(6), t);
  // s0 before any card -> act 1; s1 act 2; s2, s3 follow s1 -> act 2; s4 -> act 1 (earliest card); s5 follows -> act 1.
  eq('acts: scenes counted', a.map((x) => [x.index, x.plan, x.real, x.scenes]), [
    [0, 25, 30, 3],
    [1, 50, 30, 3],
    [2, 25, 0, 0],
  ]);
  eq('acts: over the plan', a.map((x) => x.over), [true, false, false]);
  const nolink = emptyBoard();
  newBeat(nolink, 'lane1', 10, { title: 'bez scény' });
  newBeat(nolink, 'lane1', 20, { sceneId: 'gone' });
  eq('acts: no card with an existing scene -> nothing shown (not all in act 1)', actPaces(nolink, scenes(6), t), []);
  eq('acts: no scenes -> nothing real', actPaces(b, [], t).map((x) => x.real), [0, 0, 0]);
  // A card beyond the timeline counts to the last act.
  const c = emptyBoard();
  newBeat(c, 'lane1', 500, { sceneId: 's0' });
  eq('acts: a card beyond the timeline -> the last act', actPaces(c, scenes(1), times([3])).map((x) => x.real), [0, 0, 3]);
  eq('runs over: >10 % and ≥ 2 min', [runsOver(28, 25), runsOver(27.5, 25), runsOver(11.5, 10), runsOver(12, 10), runsOver(10, 25)], [true, false, false, true, false]);
  // Off cards of an act, in story order.
  const d = emptyBoard();
  const x1 = newBeat(d, 'lane1', 20, { sceneId: 's0', length: 1 }); // 10 min in script: off
  newBeat(d, 'lane1', 10, { sceneId: 's1', length: 10 }); // s1 at 10/60 ≈ 17 %, plan 10 %: fine
  const x3 = newBeat(d, 'lane1', 5, { sceneId: 's5', length: 10 }); // s5 at 83 %, plan 5 %: off
  eq('acts: off cards in story order', offCardsOfAct(d, 0, t).map((x) => x.id), [x3.id, x1.id]);
  eq('acts: none off in another act', offCardsOfAct(d, 1, t), []);
}

// ------------------------------------------------------------------ texts
{
  eq('pages', [pagesOf(0, 1), pagesOf(0, 2.5), pagesOf(2.25, 0.5), pagesOf(3, 2), pagesOf(0, 0)], ['str. 1', 'str. 1–3', 'str. 3', 'str. 4–5', 'str. 1']);
  eq('signed minutes', [signedMin(6), signedMin(-2.25), signedMin(0), signedMin(0.01)], ['+6 min', '−2,3 min', '±0 min', '±0 min']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
