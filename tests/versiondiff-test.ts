// Comparing two versions of a screenplay (#176, D-121): matching, pairing as changed, moves, scenes, limits.
import { diffVersions, matchSequences, similarity, wordDiff } from '../src/versiondiff';
import { cpuMs } from './cputime';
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
  eq('changed element keeps the old text (words on demand)', [d.scenes[0].changes[0].old, wordDiff(d.scenes[0].changes[0].old!, d.scenes[0].changes[0].text).filter((w) => w.k === 'ins').map((w) => w.t)], ['Petr vaří.', [' polévku']]);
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


// ---- pairing, scenes, moves (G4)
{
  // The same id with a different text: changed (pairing by id first).
  const byId = diffVersions([A('Úplně jiný text.', 'x1')], [A('Nic společného tady.', 'x1')]);
  eq('same id, unlike text: changed', [byId.changed, byId.added, byId.deleted], [1, 0, 0]);
  // Different ids: paired only with ≥ 50 % common words.
  const half = diffVersions([A('jedna dva tři čtyři', 'o1')], [A('jedna dva pět šest', 'n1')]);
  eq('50 % common words: changed', [half.changed, half.added, half.deleted], [1, 0, 0]);
  const less = diffVersions([A('jedna dva tři čtyři', 'o1')], [A('jedna pět šest sedm', 'n1')]);
  eq('under 50 %: deleted + added', [less.changed, less.added, less.deleted], [0, 1, 1]);
  // Scene headings compared by their location: another room is another scene.
  const rooms = diffVersions([S('INT. KUCHYŇ - DEN', 'k')], [S('INT. LOŽNICE - DEN', 'l')]);
  eq('another location: not a changed heading', [rooms.changed, rooms.scenes.map((x) => [x.heading, !!x.removed])], [
    0,
    [
      ['INT. KUCHYŇ - DEN', true],
      ['INT. LOŽNICE - DEN', false],
    ],
  ]);
  eq('the same location, other time: changed', diffVersions([S('INT. KUCHYŇ - DEN', 'k')], [S('INT. KUCHYŇ - NOC', 'k2')]).changed, 1);
  // A deletion right before a new scene stays in the scene it was in.
  const old = [S('INT. A', 'a'), A('zůstává', 'a1'), A('smazaná věta', 'a2')];
  const neu = [S('INT. A', 'a'), A('zůstává', 'a1'), S('INT. NOVÁ', 'n'), A('úplně nový obsah scény', 'n1')];
  eq('deleted element stays in its scene', diffVersions(old, neu).scenes.map((x) => [x.heading, x.changes.map((c) => c.kind)]), [
    ['INT. A', ['del']],
    ['INT. NOVÁ', ['add', 'add']],
  ]);
  // Cues are never moves.
  const cue = diffVersions([C('PETR', 'c1'), D('Ahoj.', 'd1'), A('akce', 'x')], [A('akce', 'x'), C('PETR', 'c2'), D('Nashle.', 'd2')]);
  eq('a repeated cue is not a move', cue.moved, 0);
  // Exact counts of a moved scene: heading + action moved, nothing else.
  const o2 = [S('INT. K - DEN', 'k'), A('Petr vaří.', 'k1'), S('EXT. Z - NOC', 'z'), A('Tma venku.', 'z1')];
  const n2 = [S('EXT. Z - NOC', 'z'), A('Tma venku.', 'z1'), S('INT. K - DEN', 'k'), A('Petr vaří.', 'k1')];
  const mv = diffVersions(o2, n2);
  eq('a moved scene: two moved elements', [mv.moved, mv.added, mv.deleted, mv.changed], [2, 0, 0, 0]);
  // A move wins over similarity: the exact text found elsewhere is a move, not a change.
  const o3 = [A('Petr jde do kuchyně a vaří.', 'p'), A('Mezi tím', 'm'), A('Jana čte knihu.', 'j')];
  const n3 = [A('Mezi tím', 'm2'), A('Jana čte knihu.', 'j2'), A('Petr jde do kuchyně a vaří.', 'p2'), A('Petr jde do kuchyně a peče.', 'q')];
  const d3 = diffVersions(o3, n3);
  eq('exact text elsewhere: a move', [d3.moved, d3.added], [1, 1]);
  // Empty inputs.
  eq('both empty', diffVersions([], []).scenes, []);
  eq('older empty: all added', diffVersions([], [A('x', 'x')]).added, 1);
  eq('newer empty: all deleted', diffVersions([A('x', 'x')], []).deleted, 1);
  // Limits and speed.
  const big = Array.from({ length: 20_000 }, (_, i) => A(`věta číslo ${i} se slovy`, `g${i}`));
  const big2 = big.map((x, i) => (i % 40 === 0 ? { ...x, text: x.text + ' změna' } : x));
  let t = cpuMs();
  const db = diffVersions(big, big2);
  eq('20 000 elements, 500 changes: element by element in under 2 s', [db.rough, db.changed, cpuMs() - t < 2000], [false, 500, true]);
  const gapOld = Array.from({ length: 1000 }, (_, i) => A(`starý text ${i} alfa beta`, `o${i}`));
  const gapNew = Array.from({ length: 1000 }, (_, i) => A(`nový text ${i} gama delta`, `n${i}`));
  t = cpuMs();
  const dg = diffVersions(gapOld, gapNew);
  eq('a 1000 × 1000 gap in under 2 s', [dg.rough, cpuMs() - t < 2000], [false, true]);
  eq('exactly at the edit limit: element by element; one more: rough', [diffVersions([A('a'), A('b')], [A('c'), A('d')], 4).rough, diffVersions([A('a'), A('b')], [A('c'), A('d')], 3).rough], [false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
