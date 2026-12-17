// Script check (#180, D-123): each check, what it must not report, Bible exceptions, ids, hidden findings.
import { checkScript, editDistance, fold, IGNORED_KEY, IGNORED_PER_PROJECT, IGNORED_PROJECTS, loadIgnored, NAME_CAP, saveIgnored, similarNames, similarPlaces, type CheckKind } from '../src/scriptcheck';
import { newEntity } from '../src/bible';
import { newProject, type Block, type ElementType } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
let n = 0;
const bl = (rows: [ElementType, string][]): Block[] => rows.map(([type, text]) => ({ id: `b${++n}`, type, text }));
const proj = (rows: [ElementType, string][]) => newProject(bl(rows));
const kinds = (rows: [ElementType, string][] | ReturnType<typeof proj>) => {
  const p = Array.isArray(rows) ? proj(rows) : rows;
  return checkScript(p).findings.map((f) => f.kind);
};
const only = (k: CheckKind, p: ReturnType<typeof proj>) => checkScript(p).findings.filter((f) => f.kind === k);

// ---- a clean script reports nothing
{
  const clean = proj([
    ['scene', 'INT. KUCHYŇ - DEN'],
    ['action', 'Petr vaří.'],
    ['character', 'PETR'],
    ['parenthetical', '(potichu)'],
    ['dialogue', 'Ahoj.'],
    ['dialogue', 'Druhý odstavec repliky.'],
    ['character', 'JANA (V.O.)'],
    ['dialogue', 'Ahoj.'],
    ['transition', 'STŘIH NA:'],
    ['scene', 'GAMEPLAY. ARÉNA'],
    ['action', 'Souboj.'],
  ]);
  eq('clean script: nothing', checkScript(clean), { findings: [], similarSkipped: false });
}

// ---- format
{
  const p = proj([
    ['action', 'Před první scénou.'],
    ['scene', 'INT. DŮM - DEN'],
    ['character', 'PETR'],
    ['action', 'Odejde.'],
    ['dialogue', 'Bez jména.'],
    ['parenthetical', '(mimo)'],
    ['character', 'JANA'],
    ['parenthetical', '(tiše)'],
    ['scene', 'INT. SKLEP - NOC'],
    ['action', '   '],
    ['scene', 'ZAHRADA - DEN'],
    ['action', 'x'],
    ['scene', 'EXT. ULICE'],
    ['action', 'y'],
    ['scene', ''],
    ['character', ''],
    ['dialogue', 'Replika po prázdném jménu.'],
  ]);
  const f = checkScript(p).findings;
  const pick = (k: CheckKind) => f.filter((x) => x.kind === k).map((x) => [x.text, x.where]);
  eq('cue without a line (also with only a parenthetical)', pick('cue-no-dialogue'), [
    ['Postava \u2068PETR\u2069 nemá repliku.', 'Scéna 1'],
    ['Postava \u2068JANA\u2069 nemá repliku.', 'Scéna 1'],
  ]);
  eq('line or parenthetical without a cue', pick('dialogue-no-cue'), [
    ['Replika nemá jméno postavy.', 'Scéna 1'],
    ['Replika nemá jméno postavy.', 'Scéna 5'],
  ]);
  eq('a parenthetical right after a line without a cue is in that dialogue', f.filter((x) => x.kind === 'dialogue-no-cue').length, 2);
  eq('empty scene (blank action only)', pick('empty-scene').map((x) => x[1]), ['Scéna 2']);
  eq('heading without a prefix, empty heading', pick('heading-prefix'), [
    ['Záhlaví \u2068ZAHRADA - DEN\u2069 nezačíná INT., EXT. ani jinou předponou.', 'Scéna 3'],
    ['Záhlaví scény je prázdné.', 'Scéna 5'],
  ]);
  eq('heading without a time of day', pick('heading-time').map((x) => x[1]), ['Scéna 4']);
  eq('jump target = the block', f.find((x) => x.kind === 'cue-no-dialogue')?.blockId, p.blocks[2].id);
  eq('order: by group, then by place', f.map((x) => x.kind), ['cue-no-dialogue', 'cue-no-dialogue', 'dialogue-no-cue', 'dialogue-no-cue', 'empty-scene', 'heading-prefix', 'heading-prefix', 'heading-time']);
  eq('cue at the very end', kinds([['scene', 'INT. A - DEN'], ['character', 'PETR']]), ['cue-no-dialogue']);
  eq('empty last scene', kinds([['scene', 'INT. A - DEN'], ['action', 'x'], ['scene', 'INT. B - DEN']]), ['empty-scene']);
  eq('GAMEPLAY / CINEMATIC without a time: fine', kinds([['scene', 'CINEMATIC. ÚVOD'], ['action', 'x']]), []);
  eq('empty dialogue block being typed: nothing', kinds([['scene', 'INT. A - DEN'], ['action', 'x'], ['dialogue', ' ']]), []);
}

// ---- similar names and places
{
  eq('fold', fold('Petř Kuchyně'), 'PETR KUCHYNE');
  eq('edit distance (a swap is one typo)', [editDistance('PETR', 'PETER', 2), editDistance('KAREL', 'KARLE', 1), editDistance('KAREL', 'KRAEL', 1), editDistance('ABC', 'ABCDEFG', 2), editDistance('ABCD', 'WXYZ', 1)], [1, 1, 1, 3, 2]);
  const yes: [string, string][] = [['PETR', 'PETŘ'], ['MARTIN', 'MARTNI'], ['ALEXANDER', 'ALEKSANDER'], ['DOKTORKA', 'DOKOTRKA'], ['KAREL', 'KAERL']];
  eq('similar names', yes.filter(([a, b]) => a !== b).map(([a, b]) => similarNames(a, b)), yes.filter(([a, b]) => a !== b).map(() => true));
  const no: [string, string][] = [['PETR', 'PETRA'], ['STRÁŽNÝ', 'STRÁŽNÁ'], ['POLICISTA 1', 'POLICISTA 2'], ['EVA', 'IVA'], ['JAN', 'JANA'], ['PETR', 'PAVEL'], ['MARIE', 'MARIE']];
  eq('not similar: gender endings, digits, short names, other names', no.map(([a, b]) => similarNames(a, b)), no.map(() => false));
  const py: [string, string][] = [['KUCHYŇ', 'KUCHYNĚ'], ['KAVÁRNA', 'KAVARNA'], ['NÁDRAŽÍ', 'NÁDRAŽÍM']];
  eq('similar places', py.map(([a, b]) => similarPlaces(a, b)), py.map(() => true));
  const pn: [string, string][] = [['DŮM A', 'DŮM B'], ['POKOJ 1', 'POKOJ 2'], ['BYT', 'BYTY'], ['KUCHYŇ', 'KOUPELNA'], ['ULICE', 'ULICE']];
  eq('not similar places', pn.map(([a, b]) => similarPlaces(a, b)), pn.map(() => false));

  const p = proj([
    ['scene', 'INT. KUCHYŇ - DEN'],
    ['character', 'MARTIN'],
    ['dialogue', 'a'],
    ['character', 'MARTIN'],
    ['dialogue', 'b'],
    ['scene', 'INT. KUCHYNĚ - NOC'],
    ['character', 'MARTNI'],
    ['dialogue', 'c'],
  ]);
  const sc = only('similar-character', p);
  eq('similar character: rarer one is the target', [sc.length, sc[0]?.blockId, sc[0]?.where], [1, p.blocks[6].id, 'Scéna 2']);
  eq('similar character: text with counts', sc[0]?.text, 'Postava \u2068MARTNI\u2069 (1×) a \u2068MARTIN\u2069 (2×) – překlep, nebo dvě postavy?');
  const sl = only('similar-location', p);
  eq('similar location (equal counts: the later one)', [sl.length, sl[0]?.blockId], [1, p.blocks[5].id]);
  // A Bible entity with both spellings: one character / place – not reported.
  p.bible.entities.push(newEntity('character', 'Martin', { aliases: ['MARTNI'] }), newEntity('location', 'Kuchyň', { aliases: ['KUCHYNĚ'] }));
  eq('Bible aliases cover both spellings: nothing', [only('similar-character', p).length, only('similar-location', p).length], [0, 0]);
  // Ids stay while the names stay (and do not depend on counts).
  const id1 = only('similar-character', proj([['character', 'MARTIN'], ['dialogue', 'a'], ['character', 'MARTNI'], ['dialogue', 'b']]))[0].id;
  const id2 = only('similar-character', proj([['character', 'MARTNI'], ['dialogue', 'a'], ['character', 'MARTIN'], ['dialogue', 'b'], ['character', 'MARTIN'], ['dialogue', 'c']]))[0].id;
  eq('pair id: the same names, any order or count', id1, id2);
}

// ---- too many names: similarity skipped
{
  const rows: [ElementType, string][] = [];
  for (let i = 0; i <= NAME_CAP; i++) rows.push(['character', `POSTAVA ${String.fromCharCode(65 + (i % 26))}${i}`], ['dialogue', 'x']);
  const r = checkScript(proj(rows));
  eq('over the cap: skipped and said', [r.similarSkipped, r.findings.length], [true, 0]);
}

// ---- Bible characters without a line
{
  const p = proj([['scene', 'INT. A - DEN'], ['character', 'PEŤA (V.O.)'], ['dialogue', 'x']]);
  const petr = newEntity('character', 'Petr', { aliases: ['PEŤA'] });
  const jana = newEntity('character', 'Jana');
  const tichy = newEntity('character', 'Tichý');
  const misto = newEntity('location', 'Les');
  p.bible.entities.push(petr, jana, tichy, misto);
  p.bible.links.push({ id: 'l1', sceneId: p.blocks[0].id, entityId: tichy.id, note: '' });
  const f = only('bible-unused', p);
  eq('Bible character without a line (alias counts, assigned to a scene = silent role, locations not)', f.map((x) => [x.entityId, x.where, x.text]), [[jana.id, 'Bible', 'Postava \u2068Jana\u2069 je v Bibli, ale ve scénáři nemá repliku ani přiřazenou scénu.']]);
}

// ---- locked numbers repeated
{
  const p = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['scene', 'INT. B - DEN'], ['action', 'y'], ['scene', 'INT. C - DEN'], ['action', 'z']]);
  const [a, b, c] = [p.blocks[0].id, p.blocks[2].id, p.blocks[4].id];
  p.sceneLock = { locked: true, numbers: { [a]: '1', [b]: '2', [c]: '2' } };
  const f = only('dup-number', p);
  eq('repeated locked number: the second scene, an error, first in the list', [f.map((x) => [x.blockId, x.severity, x.text]), checkScript(p).findings[0].kind], [[[c, 'error', 'Číslo scény \u20682\u2069 už má jiná scéna – zamčená čísla se opakují.']], 'dup-number']);
  p.sceneLock = { locked: false, numbers: {} };
  eq('unlocked: never', only('dup-number', p).length, 0);
}

// ---- ids follow the text
{
  const p = proj([['scene', 'INT. A - DEN'], ['character', 'PETR']]);
  const id = only('cue-no-dialogue', p)[0].id;
  eq('same text: same id', only('cue-no-dialogue', p)[0].id, id);
  p.blocks[1].text = 'PETR (O.S.)';
  eq('changed text: another id (a hidden finding comes back)', only('cue-no-dialogue', p)[0].id !== id, true);
}

// ---- hidden findings on this device
{
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  eq('nothing hidden yet', [...loadIgnored(st, 'p1')], []);
  eq('saved', saveIgnored(st, 'p1', ['a', 'b'], 1), true);
  eq('loaded', [...loadIgnored(st, 'p1')], ['a', 'b']);
  eq('another project apart', [...loadIgnored(st, 'p2')], []);
  saveIgnored(st, 'p1', [], 2);
  eq('empty list removes the project', JSON.parse(mem.get(IGNORED_KEY)!), {});
  const many = Array.from({ length: IGNORED_PER_PROJECT + 5 }, (_, i) => `id${i}`);
  saveIgnored(st, 'p1', many, 3);
  const back = [...loadIgnored(st, 'p1')];
  eq('per project: the newest kept', [back.length, back[0], back[back.length - 1]], [IGNORED_PER_PROJECT, 'id5', `id${IGNORED_PER_PROJECT + 4}`]);
  for (let i = 0; i < IGNORED_PROJECTS + 3; i++) saveIgnored(st, `q${i}`, ['x'], 10 + i);
  const keys = Object.keys(JSON.parse(mem.get(IGNORED_KEY)!));
  eq('projects: the least recently changed dropped', [keys.length, keys.includes('p1'), keys.includes('q0'), keys.includes(`q${IGNORED_PROJECTS + 2}`)], [IGNORED_PROJECTS, false, false, true]);
  mem.set(IGNORED_KEY, '{not json');
  eq('broken storage: nothing hidden', [...loadIgnored(st, 'p1')], []);
  mem.set(IGNORED_KEY, JSON.stringify({ __proto__: { ids: ['evil'] }, p1: { t: 'x', ids: ['ok', 5, 'z'.repeat(300)] }, p2: 'bad' }));
  eq('odd values filtered', [[...loadIgnored(st, 'p1')], [...loadIgnored(st, 'p2')], [...loadIgnored(st, 'toString')]], [['ok'], [], []]);
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  eq('storage full: false, no throw', saveIgnored(full, 'p1', ['a']), false);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
