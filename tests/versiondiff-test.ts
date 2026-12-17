// Comparing two versions of a screenplay (#176, D-121): matching, pairing as changed, moves, scenes, limits.
import { diffVersions, matchSequences, similarity, wordDiff } from '../src/versiondiff';
import type { Block, ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let n = 0;
const b = (type: ElementType, text: string, id = `b${n++}`): Block => ({ id, type, text });
const S = (t: string, id?: string) => b('scene', t, id);
const A = (t: string, id?: string) => b('action', t, id);
const C = (t: string, id?: string) => b('character', t, id);
const D = (t: string, id?: string) => b('dialogue', t, id);

// ---- matchSequences
{
  eq('identical sequences match fully', matchSequences(['a', 'b', 'c'], ['a', 'b', 'c']), [[0, 0], [1, 1], [2, 2]]);
  eq('an insertion in the middle', matchSequences(['a', 'c'], ['a', 'b', 'c']), [[0, 0], [1, 2]]);
  eq('a deletion in the middle', matchSequences(['a', 'b', 'c'], ['a', 'c']), [[0, 0], [2, 1]]);
  eq('nothing in common', matchSequences(['a', 'b'], ['c', 'd']), []);
  eq('empty older', matchSequences([], ['a']), []);
  const lcs = matchSequences(['x', 'a', 'b', 'y', 'c'], ['a', 'z', 'b', 'c', 'w']);
  eq('longest common subsequence a b c', lcs?.map(([i]) => ['x', 'a', 'b', 'y', 'c'][i]), ['a', 'b', 'c']);
  eq('over the edit limit: null', matchSequences(['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h'], 3), null);
  // Matched pairs are increasing on both sides and really equal (random sequences).
  let bad = 0;
  for (let t = 0; t < 200; t++) {
    const r = () => Array.from({ length: Math.floor(Math.random() * 30) }, () => 'abcde'[Math.floor(Math.random() * 5)]);
    const x = r();
    const y = r();
    const p = matchSequences(x, y)!;
    for (let k = 0; k < p.length; k++) {
      if (x[p[k][0]] !== y[p[k][1]]) bad++;
      if (k && (p[k][0] <= p[k - 1][0] || p[k][1] <= p[k - 1][1])) bad++;
    }
    // Optimal: the same length as a plain dynamic-programming LCS.
    const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0));
    for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) dp[i][j] = x[i - 1] === y[j - 1] ? dp[i - 1][j - 1] + 1 : Math.max(dp[i - 1][j], dp[i][j - 1]);
    if (dp[x.length][y.length] !== p.length) bad++;
  }
  eq('random sequences: valid and longest matches', bad, 0);
}

// ---- words
{
  eq('similarity of the same words', similarity('Petr jde domů', 'petr jde domů.'), 1);
  eq('similarity of different words', similarity('ahoj', 'nashle'), 0);
  eq('word diff marks the changed word', wordDiff('Petr jde domů', 'Petr běží domů'), [
    { t: 'Petr ', k: 'same' },
    { t: 'jde', k: 'del' },
    { t: 'běží', k: 'ins' },
    { t: ' domů', k: 'same' },
  ]);
  const long = Array.from({ length: 500 }, (_, i) => `w${i}`).join(' ');
  eq('a very long text is replaced whole', wordDiff(long, long + ' x').map((p) => p.k), ['del', 'ins']);
}

// ---- diffVersions
{
  const old = [S('INT. KUCHYŇ - DEN', 's1'), A('Petr vaří.', 'a1'), C('PETR', 'c1'), D('Kde je sůl?', 'd1'), S('EXT. ZAHRADA - NOC', 's2'), A('Tma.', 'a2')];
  eq('no change: nothing listed', diffVersions(old, old.map((x) => ({ ...x }))), { scenes: [], added: 0, deleted: 0, changed: 0, moved: 0, rough: false });

  const edited = [S('INT. KUCHYŇ - DEN', 's1'), A('Petr vaří polévku.', 'a1'), C('PETR', 'c1'), D('Kde je sůl?', 'd1'), A('Ozve se zvonek.', 'n1'), S('EXT. ZAHRADA - NOC', 's2')];
  const d = diffVersions(old, edited);
  eq('counts: changed, added, deleted', [d.changed, d.added, d.deleted, d.moved], [1, 1, 1, 0]);
  eq('changes grouped by scene', d.scenes.map((s) => [s.heading, s.changes.map((c) => c.kind)]), [
    ['INT. KUCHYŇ - DEN', ['chg', 'add']],
    ['EXT. ZAHRADA - NOC', ['del']],
  ]);
  eq('a scene heading id to jump to', d.scenes[0].headingId, 's1');
  eq('changed element keeps the old text and the words', [d.scenes[0].changes[0].old, d.scenes[0].changes[0].words?.filter((w) => w.k === 'ins').map((w) => w.t)], ['Petr vaří.', [' polévku']]);
  eq('added element has its id', d.scenes[0].changes[1].id, 'n1');

  // Imported version: all ids differ – still matched by text, edited text paired by similar words.
  const fresh = edited.map((x, i) => ({ ...x, id: `z${i}` }));
  const di = diffVersions(old, fresh);
  eq('different ids: matched by text', [di.changed, di.added, di.deleted], [1, 1, 1]);

  // A whole scene moved before another one.
  const moved = [S('EXT. ZAHRADA - NOC', 's2'), A('Tma.', 'a2'), S('INT. KUCHYŇ - DEN', 's1'), A('Petr vaří.', 'a1'), C('PETR', 'c1'), D('Kde je sůl?', 'd1')];
  const dm = diffVersions(old, moved);
  eq('a moved scene is a move, not delete + add', [dm.added, dm.deleted, dm.moved > 0], [0, 0, true]);

  // A removed scene.
  const removed = [S('INT. KUCHYŇ - DEN', 's1'), A('Petr vaří.', 'a1'), C('PETR', 'c1'), D('Kde je sůl?', 'd1')];
  const dr = diffVersions(old, removed);
  eq('a removed scene is listed as removed', dr.scenes.map((s) => [s.heading, !!s.removed, s.changes.length]), [['EXT. ZAHRADA - NOC', true, 2]]);

  // Changes before the first scene.
  const pre = [A('Titulek.', 'p1'), ...old];
  eq('changes before the first scene', diffVersions(old, pre).scenes.map((s) => s.heading), ['']);

  // Rough comparison over the limit.
  const big = Array.from({ length: 30 }, (_, i) => A(`věta ${i}`));
  const other = Array.from({ length: 30 }, (_, i) => A(`jiná ${i}`));
  const rough = diffVersions([S('INT. A', 'h1'), ...big], [S('INT. A', 'h1'), ...other], 5);
  eq('over the limit: rough, by scenes', [rough.rough, rough.scenes.map((s) => s.heading)], [true, ['INT. A']]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
