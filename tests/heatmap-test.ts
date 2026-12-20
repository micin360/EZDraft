// Layer (heat map) of the Beat Board timeline (#162) – pure logic.
import { characterLayer, characters, densityLayer, paceLayer, signed, summary, valueArc, valueCells, valueSummary, windows } from '../src/heatmap';
import { setValue } from '../src/beattags';
import { newBeat, setCardTypes, type SceneSpan } from '../src/story';
import { addLink } from '../src/links';
import { emptyBoard } from '../src/types';
import type { SceneInfo } from '../src/scenes';
import type { ScriptTimes } from '../src/pacing';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const sc = (id: string, label: string, characters: string[]) => ({ id, label, characters }) as unknown as SceneInfo;
const span = (scene: SceneInfo, start: number, length: number): SceneSpan => ({ scene, start, length, realStart: start, realLength: length });

{
  const b = emptyBoard(); // 100 min
  eq('windows: cut by size, the last one shorter', windows(b, 30).map((w) => [w.start, w.end]), [[0, 30], [30, 60], [60, 90], [90, 100]]);
  eq('windows: no size / no length', [windows(b, 0).length, windows({ ...b, acts: [] }, 10).length], [0, 0]);
}

{
  const b = emptyBoard();
  const a = newBeat(b, 'lane1', 0, { length: 5 });
  const t = newBeat(b, 'lane1', 8, { length: 4 }); // 8–12: windows 0–10 and 10–20
  setCardTypes(b, [t.id], 'turn');
  const n = newBeat(b, 'lane2', 30, { length: 0 }); // no length: only its start window
  addLink(b, a.id, n.id, 'cause');
  const d = densityLayer(b, 10);
  eq('density: values (a card 1, a turn 2, link ends 1)', d.slice(0, 4).map((c) => c.value), [1 + 2 + 1, 2, 0, 1 + 1]);
  eq('density: strength against the strongest window', d.slice(0, 4).map((c) => Math.round(c.strength * 100)), [100, 50, 0, 50]);
  eq('density: words', [d[0].text, d[2].text], ['2 kartičky, 1 dějový zlom, 1 konec vazby', '0 kartiček']);
  const far = newBeat(b, 'lane1', 120, { length: 2 }); // beyond the timeline: the last window
  eq('density: a card beyond the timeline counts in the last window', densityLayer(b, 10)[9].value, 1);
  void far;
  eq('density: empty board -> all zero, strength 0', densityLayer(emptyBoard(), 25).map((c) => [c.value, c.strength]), [[0, 0], [0, 0], [0, 0], [0, 0]]);
}

{
  const scenes = [sc('s1', '1', ['JANA', 'PETR']), sc('s2', '2', ['PETR']), sc('s3', '3', ['JANA']), sc('s4', '4', ['ADAM', 'PETR'])];
  eq('characters: most scenes first, then alphabetically', characters(scenes), ['PETR', 'JANA', 'ADAM']);
  const b = emptyBoard();
  const spans = [span(scenes[0], 0, 20), span(scenes[1], 20, 30), span(scenes[2], 50, 5), span(scenes[3], 55, 45)];
  const c = characterLayer(b, 25, spans, 'JANA');
  eq('character: share of each window with the character', c.map((x) => x.value), [0.8, 0, 0.2, 0]);
  eq('character: words', [c[0].text, c[3].text], ['JANA: sc. 1 (80 % úseku)', 'JANA: není ve scéně']);
  eq('character: the last, shorter window counts against its own length', characterLayer(b, 30, spans, 'ADAM')[3].value, 1);
  eq('character: nobody of that name -> all zero', characterLayer(b, 25, spans, 'NIKDO').every((x) => x.value === 0 && x.strength === 0), true);
}

{
  // Pace: one card 4 min against a scene of 10 min (+6 > 50 %), one in line.
  const times: ScriptTimes = {
    byId: new Map([
      ['s0', { start: 0, length: 10 }],
      ['s1', { start: 10, length: 90 }],
    ]),
    total: 100,
  };
  const b = emptyBoard();
  newBeat(b, 'lane1', 0, { sceneId: 's0', length: 4, title: 'Krátká' });
  newBeat(b, 'lane1', 10, { sceneId: 's1', length: 90, title: 'Dlouhá' });
  const p = paceLayer(b, b.acts[0].length, times);
  eq('pace: only the windows of the card off its plan', p.map((x) => x.value > 0), [true, false, false, false]);
  eq('pace: words', [p[0].text, p[1].text], ['mimo tempo: Krátká', 'v tempu']);
  eq('pace: strength by how much (capped at 1)', p[0].value, 1);
}

{
  const b = emptyBoard();
  newBeat(b, 'lane1', 0, { length: 5 });
  newBeat(b, 'lane1', 2, { length: 5 });
  newBeat(b, 'lane1', 80, { length: 5 });
  const d = densityLayer(b, 20);
  eq('summary: strongest and empty stretches', summary(d, 'Hustota děje'), 'Hustota děje: nejvíc 0–20 min (2 kartičky); prázdné úseky: 20–80 min.');
  eq('summary: nothing anywhere', summary(densityLayer(emptyBoard(), 20), 'Hustota děje'), 'Hustota děje: nikde nic.');
  eq('summary: no windows', summary([], 'X'), 'X: časová osa je prázdná.');
  const many = emptyBoard();
  for (const t of [0, 20, 40, 60, 80]) newBeat(many, 'lane1', t, { length: 5 });
  eq('summary: at most three empty stretches', summary(densityLayer(many, 10), 'H'), 'H: nejvíc 0–10 min (1 kartička); prázdné úseky: 10–20 min, 30–40 min, 50–60 min a další (2).');
}

// #258: the story value arc – the cards with a value in the timeline's order, the running sum (+1, −1, ± 0).
{
  const b = emptyBoard();
  const a = newBeat(b, 'lane1', 30, { title: 'A', length: 5 });
  const c = newBeat(b, 'lane2', 10, { title: 'C', length: 5 });
  const d = newBeat(b, 'lane1', 30, { title: 'D', length: 5 }); // the same start as A: after it (board order)
  const e = newBeat(b, 'lane1', 60, { title: '', length: 5 });
  newBeat(b, 'lane1', 50, { title: 'bez hodnoty', length: 5 });
  setValue(b, a.id, '-');
  setValue(b, c.id, '+');
  setValue(b, d.id, '-');
  setValue(b, e.id, '+-');
  const arc = valueArc(b);
  eq('arc: by start, then the board order; sum +1 / −1 / ± 0; no title said', arc.map((p) => [p.title, p.t, p.v, p.sum]), [['C', 10, '+', 1], ['A', 30, '-', 0], ['D', 30, '-', -1], ['Bez názvu', 60, '+-', -1]]);
  eq('arc: a board without values is empty', valueArc(emptyBoard()), []);
  eq('signed: a real minus sign', [signed(2), signed(-3), signed(0)], ['+2', '\u22123', '0']);
  eq('summary: counts, the end, the highest and lowest point', valueSummary(arc), 'Hodnota příběhu: kladná 1, záporná 2, smíšená 1; průběh končí na \u22121; nejvýš +1 v 10 min („C“), nejníž \u22121 v 30 min („D“).');
  eq('summary: nothing yet, where to add it', valueSummary([]), 'Hodnota příběhu: žádná kartička zatím nemá hodnotu (dáte ji v inspektoru kartičky nebo klávesou H).');
  const cells = valueCells(b, 25, arc);
  eq('cells: the cards in each window and the sum at its end', cells.map((x) => x.text), ['C +; průběh +1', 'A \u2212, D \u2212; průběh \u22121', 'Bez názvu \u00b1; průběh \u22121', 'průběh \u22121']);
  eq('cells: windows of the timeline', cells.map((x) => [x.start, x.end]), [[0, 25], [25, 50], [50, 75], [75, 100]]);
  const far = newBeat(b, 'lane1', 140, { title: 'Za koncem', length: 5 });
  setValue(b, far.id, '+');
  eq('cells: a card beyond the timeline counts in the last window', valueCells(b, 25, valueArc(b))[3].text, 'Za koncem +; průběh 0');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
