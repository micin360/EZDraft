// Script check (#180, D-123): each check, what it must not report, Bible exceptions, ids, hidden findings.
import { checkScript, editDistance, fold, ignoredKey, moveIgnored, SIM_LEN_MAX, SIMILAR_MAX, IGNORED_KEY, IGNORED_PER_PROJECT, IGNORED_PROJECTS, loadIgnored, NAME_CAP, saveIgnored, similarNames, similarPlaces, type CheckKind } from '../src/scriptcheck';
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
  eq('clean script: nothing', checkScript(clean), { findings: [], similarSkipped: false, similarMore: 0 });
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

// ---- G4: endings are other people / places, limits keep the panel quick
{
  const no: [string, string][] = [['POLICISTA', 'POLICISTKA'], ['PRODAVAČ', 'PRODAVAČKA'], ['ZÁCHRANÁŘ', 'ZÁCHRANÁŘKA'], ['POLICISTA', 'POLICISTA 2'], ['KAREL', 'KAREN']];
  eq('names: an ending is another person (G4)', no.map(([a, b]) => similarNames(a, b)), no.map(() => false));
  eq('names: a typo inside a long name still found', [similarNames('POLICISTKA', 'POLCIISTKA'), similarNames('ALEXANDER', 'ALEXNADR')], [true, true]);
  const pn: [string, string][] = [['ŠKOLA', 'ŠKOLKA'], ['SKLAD', 'SKLEP'], ['PEKÁRNA', 'PEKAŘSTVÍ']];
  eq('places: another word with the same beginning (G4)', pn.map(([a, b]) => similarPlaces(a, b)), pn.map(() => false));
  eq('places: case endings', [similarPlaces('KAVÁRNA', 'KAVÁRNĚ'), similarPlaces('BYT PETRA', 'BYT PETRY'), similarPlaces('KUCHYNĚ', 'KUCHYNÍ')], [true, true, true]);
  eq('banded distance = full distance on short words', [editDistance('KITTEN', 'SITTING', 3), editDistance('ABCDEF', 'ABDCEF', 1), editDistance('A', 'B', 0)], [3, 1, 1]);

  // 1000 spellings of one name that differ only in diacritics: capped, quick.
  const letters = 'ACDEINORSTU';
  const marks: Record<string, string> = { A: 'Á', C: 'Č', D: 'Ď', E: 'É', I: 'Í', N: 'Ň', O: 'Ó', R: 'Ř', S: 'Š', T: 'Ť', U: 'Ú' };
  const rows: [ElementType, string][] = [];
  for (let m = 0; m < 1000; m++) {
    const name = [...letters.slice(0, 10)].map((c, i) => ((m >> i) & 1 ? marks[c] : c)).join('');
    rows.push(['character', name], ['dialogue', 'x']);
  }
  let t = Date.now();
  const r = checkScript(proj(rows));
  const ms = Date.now() - t;
  eq('similar pairs capped, the rest counted', [r.findings.filter((f) => f.kind === 'similar-character').length, r.similarMore], [SIMILAR_MAX, (1000 * 999) / 2 - SIMILAR_MAX]);
  eq(`1000 spellings checked quickly (${ms} ms)`, ms < 3000, true);
  // Two very long names: not compared.
  t = Date.now();
  const long = checkScript(proj([['character', 'X' + 'A'.repeat(20000)], ['dialogue', 'x'], ['character', 'Y' + 'A'.repeat(20000)], ['dialogue', 'y']]));
  eq(`long names: skipped (${Date.now() - t} ms)`, [long.findings.length, Date.now() - t < 1000], [0, true]);
  const typo = (len: number) => checkScript(proj([['character', 'MARTIN' + 'A'.repeat(len - 6)], ['dialogue', 'x'], ['character', 'MRATIN' + 'A'.repeat(len - 6)], ['dialogue', 'y']])).findings.filter((f) => f.kind === 'similar-character').length;
  eq('a typo: found at 60 characters, not at 61', [typo(SIM_LEN_MAX), typo(SIM_LEN_MAX + 1)], [1, 0]);
  t = Date.now();
  editDistance('X' + 'A'.repeat(200000), 'Y' + 'A'.repeat(200000), 2);
  eq('distance of 200 000 characters in the band: quick', Date.now() - t < 2000, true);
}

// ---- G4 qa: edges of the limits, the Bible, other spellings of one name, a line after an empty one
{
  eq('8 characters: distance 2 allowed, 7: not', [similarNames('KRISTÝNA', 'KRYSTINA'), similarNames('KRISTÝN', 'KRYSTIN')], [true, false]);
  eq('places shorter than 5 characters: never', [similarPlaces('LESY', 'LESA'), similarPlaces('LESNÍ', 'LESNÁ')], [false, true]);
  eq('another word after a space', similarPlaces('POKOJ', 'POKOJ A'), false);
  const exactly = (n: number, kind: 'character' | 'location') => {
    const rows: [ElementType, string][] = [];
    for (let i = 0; i < n; i++) rows.push(kind === 'character' ? ['character', `P${i.toString(36).toUpperCase()}Q`] : ['scene', `INT. M${i.toString(36).toUpperCase()}Q - DEN`], kind === 'character' ? ['dialogue', 'x'] : ['action', 'x']);
    return checkScript(proj(rows)).similarSkipped;
  };
  eq('exactly NAME_CAP names / places: checked; one more: skipped', [exactly(NAME_CAP, 'character'), exactly(NAME_CAP + 1, 'character'), exactly(NAME_CAP, 'location'), exactly(NAME_CAP + 1, 'location')], [false, true, false, true]);
  const p = proj([['character', 'MARTIN'], ['dialogue', 'a'], ['character', 'MARTNI'], ['dialogue', 'b']]);
  p.bible.entities.push(newEntity('character', 'Martin'));
  eq('only one spelling in the Bible: still reported', only('similar-character', p).length, 1);
  p.bible.entities = [newEntity('location', 'Martin', { aliases: ['MARTNI'] })];
  eq('a location in the Bible does not cover two characters', only('similar-character', p).length, 1);
  const nfd = proj([['character', 'PETŘ'.normalize('NFD')], ['dialogue', 'a'], ['character', 'PETŘ'], ['dialogue', 'b']]);
  eq('one name typed with a combining caron: one name, nothing similar', checkScript(nfd).findings, []);
  eq('a line after an empty line without a cue: reported', only('dialogue-no-cue', proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['dialogue', ''], ['dialogue', 'Text.']])).length, 1);
  eq('dual dialogue (^) and ZWSP in a cue: one name with lines', kinds([['scene', 'INT. A - DEN'], ['character', 'JANA'], ['dialogue', 'a'], ['character', 'JA\u200BNA ^'], ['dialogue', 'b']]), []);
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
  mem.set(IGNORED_KEY, '{"__proto__":{"t":1,"ids":["evil"]},"p1":{"t":"x","ids":["ok",5,"' + 'z'.repeat(300) + '"]},"p2":"bad"}');
  eq('odd values filtered, "__proto__" only an own key', [[...loadIgnored(st, 'p1')], [...loadIgnored(st, 'p2')], [...loadIgnored(st, 'toString')], [...loadIgnored(st, '__proto__')], ({} as { ids?: unknown }).ids], [['ok'], [], [], ['evil'], undefined]);
  const full = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } };
  eq('storage full: false, no throw', saveIgnored(full, 'p1', ['a']), false);
}

// ---- hidden findings: per account, and they follow the project (PM 2026-12-17, D-123)
{
  const mem = new Map<string, string>();
  const st = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v) };
  eq('key per account (none = ~)', [ignoredKey('uidA', 'drive:f1'), ignoredKey(null, 'local:C:/x.json'), ignoredKey('', 'mem:1')], ['uidA|drive:f1', '~|local:C:/x.json', '~|mem:1']);
  saveIgnored(st, ignoredKey('uidA', 'drive:f1'), ['a1']);
  eq('another account on the same computer: nothing hidden', [...loadIgnored(st, ignoredKey('uidB', 'drive:f1'))], []);
  eq('signed out: nothing of the account', [...loadIgnored(st, ignoredKey(null, 'drive:f1'))], []);
  saveIgnored(st, ignoredKey(null, 'mem:9'), ['x', 'y']);
  saveIgnored(st, ignoredKey('uidB', 'mem:9'), ['b']);
  saveIgnored(st, ignoredKey(null, 'local:C:/f.json'), ['y', 'z']);
  const read = () => JSON.parse(mem.get(IGNORED_KEY)!) as Record<string, { ids: string[] }>;
  eq('moved for every account: merged into the new place, gone from the old', [moveIgnored(st, 'mem:9', 'local:C:/f.json'), Object.keys(read()).sort(), read()['~|local:C:/f.json'].ids.sort(), read()['uidB|local:C:/f.json'].ids], [true, ['uidA|drive:f1', 'uidB|local:C:/f.json', '~|local:C:/f.json'], ['x', 'y', 'z'], ['b']]);
  const before = mem.get(IGNORED_KEY);
  eq('nothing to move / the same place: nothing written', [moveIgnored(st, 'mem:none', 'x'), moveIgnored(st, 'a', 'a'), mem.get(IGNORED_KEY) === before], [true, true, true]);
  eq('a place that only ends the same is not moved', [moveIgnored(st, 'f1', 'g1'), Object.keys(read()).includes('uidA|drive:f1')], [true, true]);
  const full = { getItem: st.getItem, setItem: () => { throw new Error('QuotaExceededError'); } };
  eq('storage full: one write, nothing changed (never lost)', [moveIgnored(full, 'local:C:/f.json', 'local:C:/g.json'), mem.get(IGNORED_KEY) === before], [false, true]);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
