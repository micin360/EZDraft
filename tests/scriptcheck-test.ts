// Script check (#180, D-123): each check, what it must not report, Bible exceptions, ids, hidden findings.
import { applyFix, checkScript, fixFinding, scriptOrder, stepFinding, type Finding, editDistance, fold, ignoredKey, moveIgnored, SIM_LEN_MAX, SIMILAR_MAX, IGNORED_KEY, IGNORED_PER_PROJECT, IGNORED_PROJECTS, loadIgnored, NAME_CAP, saveIgnored, similarNames, similarPlaces, type CheckKind } from '../src/scriptcheck';
import { cpuMs } from './cputime';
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
  eq('order: by group, then by place', f.map((x) => x.kind), ['cue-no-dialogue', 'cue-no-dialogue', 'dialogue-no-cue', 'dialogue-no-cue', 'blank-line', 'empty-scene', 'heading-prefix', 'heading-prefix', 'heading-time']);
  eq('cue at the very end', kinds([['scene', 'INT. A - DEN'], ['character', 'PETR']]), ['cue-no-dialogue']);
  eq('empty last scene', kinds([['scene', 'INT. A - DEN'], ['action', 'x'], ['scene', 'INT. B - DEN']]), ['empty-scene']);
  eq('GAMEPLAY / CINEMATIC without a time: fine', kinds([['scene', 'CINEMATIC. ÚVOD'], ['action', 'x']]), []);
  // #241: an empty element is an extra line (also one being typed) – but no reply without a cue.
  eq('empty dialogue block being typed: only an extra line', kinds([['scene', 'INT. A - DEN'], ['action', 'x'], ['dialogue', ' ']]), ['blank-line']);
}

// ---- #241: format checks and their one-click fixes
{
  const find = (p: ReturnType<typeof proj>, k: CheckKind) => only(k, p);
  /** Applies the fix of the first finding of a kind; the script after it (types and texts). */
  const fixed = (p: ReturnType<typeof proj>, k: CheckKind) => {
    const f = find(p, k)[0];
    const r = f ? fixFinding(p.blocks, f) : null;
    return r ? r.blocks.map((b) => [b.type, b.text]) : null;
  };

  // Extra empty lines: every empty element (not a whole empty scene), empty Shift+Enter lines inside one.
  const blanks = proj([
    ['scene', 'INT. A - DEN'],
    ['action', 'x'],
    ['action', ''],
    ['action', '\u200b '],
    ['character', 'PETR'],
    ['dialogue', ''],
    ['action', 'Řádek\n\n  \nDruhý'],
    ['scene', 'INT. B - DEN'],
    ['action', ''],
  ]);
  const bf = find(blanks, 'blank-line');
  eq('blank lines: empty elements and empty lines inside one', bf.map((f) => f.blockId), [blanks.blocks[2].id, blanks.blocks[3].id, blanks.blocks[6].id]);
  eq('blank lines: an empty reply right after a cue is the one being written', bf.some((f) => f.blockId === blanks.blocks[5].id), false);
  eq('blank lines: an empty scene is its own finding', [bf.some((f) => f.blockId === blanks.blocks[8].id), find(blanks, 'empty-scene').length], [false, 1]);
  eq('blank lines: texts', bf.map((f) => f.text), ['Prázdný řádek (Akce).', 'Prázdný řádek (Akce).', 'Akce obsahuje prázdné řádky (2): \u2068Řádek\u2069']);
  eq('fix: the empty element goes', fixFinding(blanks.blocks, bf[0])!.blocks.map((b) => b.id), blanks.blocks.filter((_, i) => i !== 2).map((b) => b.id));
  eq('fix: empty lines inside go', fixFinding(blanks.blocks, bf[2])!.blocks[6], { ...blanks.blocks[6], text: 'Řádek\nDruhý' });
  eq('fix: nothing else changes (same objects)', fixFinding(blanks.blocks, bf[2])!.blocks.filter((b, i) => b !== blanks.blocks[i]).length, 1);
  eq('fix caret (#290): into the element fixed in place, none for a deleted one', [fixFinding(blanks.blocks, bf[2])!.focus, fixFinding(blanks.blocks, bf[0])!.focus], [blanks.blocks[6].id, undefined]);
  eq('empty script: no extra lines', kinds([['action', '']]), []);
  // #245: the empty element with the caret is being written – reported once the caret leaves it.
  const typing = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['action', ''], ['action', ''], ['action', 'a\n\nb']]);
  const at = (id: string | null) => checkScript(typing, { caretBlockId: id }).findings.filter((f) => f.kind === 'blank-line').map((f) => f.blockId);
  eq('caret in an empty element: not reported, the other one is', at(typing.blocks[2].id), [typing.blocks[3].id, typing.blocks[4].id]);
  eq('caret left (or the script not focused): reported', at(null), [typing.blocks[2].id, typing.blocks[3].id, typing.blocks[4].id]);
  eq('caret in a non-empty element: its empty lines still reported', at(typing.blocks[4].id), [typing.blocks[2].id, typing.blocks[3].id, typing.blocks[4].id]);
  eq('empty script with an empty heading only: no extra lines', kinds([['scene', 'INT. A - DEN'], ['action', ''], ['action', '']]), ['empty-scene']);
  eq('empty lines before the first scene of a script', kinds([['action', ''], ['scene', 'INT. A - DEN'], ['action', 'x']]), ['blank-line']);
  eq('fix never empties the script', fixFinding([{ id: 'z', type: 'action', text: '' }], { id: 'x', kind: 'blank-line', severity: 'warn', blockId: 'z', where: '', text: '' }), null);

  // Leading spaces: on any line of a non-empty element; the fix keeps the rest of the text.
  const lead = proj([
    ['scene', ' INT. A - DEN'],
    ['action', '  Petr vaří.'],
    ['action', 'Bez mezery.\n\tDruhý řádek'],
    ['character', 'PETR'],
    ['dialogue', 'Ahoj  světe. '],
  ]);
  const lf = find(lead, 'leading-space');
  eq('leading spaces: heading, action, a later line; not inside the text', lf.map((f) => f.blockId), [lead.blocks[0].id, lead.blocks[1].id, lead.blocks[2].id]);
  eq('leading spaces: text', lf[1].text, 'Akce začíná mezerou: \u2068Petr vaří.\u2069');
  eq('leading spaces: heading still checked as a heading', find(lead, 'heading-prefix').length, 0);
  eq('fix: spaces at the start of each line go', [fixFinding(lead.blocks, lf[1])!.blocks[1].text, fixFinding(lead.blocks, lf[2])!.blocks[2].text], ['Petr vaří.', 'Bez mezery.\nDruhý řádek']);

  // A cue without a reply: an empty reply after the cue (and its parentheticals), the caret goes there.
  const cue = proj([['scene', 'INT. A - DEN'], ['character', 'PETR'], ['parenthetical', '(tiše)'], ['action', 'Odejde.']]);
  const cf = find(cue, 'cue-no-dialogue')[0];
  const cr = fixFinding(cue.blocks, cf)!;
  eq('fix cue: an empty reply after the parenthetical', cr.blocks.map((b) => [b.type, b.text]), [['scene', 'INT. A - DEN'], ['character', 'PETR'], ['parenthetical', '(tiše)'], ['dialogue', ''], ['action', 'Odejde.']]);
  eq('fix cue: caret into the new reply', cr.focus, cr.blocks[3].id);
  eq('fix cue: fixed – no finding, not even an extra line', checkScript(newProject(cr.blocks)).findings, []);

  // A parenthetical outside a dialogue: its own group; the fix makes it an action without the brackets.
  const par = proj([['scene', 'INT. A - DEN'], ['action', 'Petr vaří.'], ['parenthetical', '(smutně)'], ['character', 'JANA'], ['parenthetical', '(tiše)'], ['dialogue', 'Ahoj.']]);
  eq('parenthetical outside: own group, not the one in the dialogue', find(par, 'paren-no-dialogue').map((f) => [f.blockId, f.text]), [[par.blocks[2].id, 'Poznámka v závorce \u2068(smutně)\u2069 je mimo dialog.']]);
  eq('parenthetical outside: no longer a reply without a cue', find(par, 'dialogue-no-cue').length, 0);
  eq('fix parenthetical: action, brackets gone', fixed(par, 'paren-no-dialogue')![2], ['action', 'smutně']);
  // Fixed in place (#290): the caret goes to the fixed element (the toolbar then shows its new type).
  const ppf = find(par, 'paren-no-dialogue')[0];
  eq('fix parenthetical: caret into the fixed element', fixFinding(par.blocks, ppf)!.focus, par.blocks[2].id);
  eq('fix leading spaces: caret into the fixed element', fixFinding(lead.blocks, lf[1])!.focus, lead.blocks[1].id);
  eq('parenthetical then a reply, both without a cue: both reported', kinds([['scene', 'INT. A - DEN'], ['parenthetical', '(x)'], ['dialogue', 'y']]), ['paren-no-dialogue', 'dialogue-no-cue']);

  // A heading repeated at once (nothing, or only empty elements, between): merged into the first scene.
  const dup = newProject([
    { id: 'h1', type: 'scene', text: 'INT. KUCHYŇ - DEN', synopsis: 'Ráno' },
    { id: 'e1', type: 'action', text: '' },
    { id: 'h2', type: 'scene', text: 'int.  kuchyň - den ', synopsis: 'Snídaně', color: 'L1' },
    { id: 'a2', type: 'action', text: 'Petr vaří.' },
    { id: 'h3', type: 'scene', text: 'INT. KUCHYŇ - DEN' },
    { id: 'a3', type: 'action', text: 'Znovu.' },
  ]);
  const df = find(dup, 'dup-heading');
  eq('duplicate heading: only right after the same one (case, spaces aside)', df.map((f) => [f.blockId, f.where]), [['h2', 'Scéna 2']]);
  const dr = fixFinding(dup.blocks, df[0])!;
  eq('fix duplicate: second heading and the empty lines between gone, content joins the first', dr.blocks.map((b) => b.id), ['h1', 'a2', 'h3', 'a3']);
  eq('fix duplicate: synopses joined, the plot line kept', [dr.blocks[0].synopsis, dr.blocks[0].color, dr.blocks[0].text], ['Ráno\nSnídaně', 'L1', 'INT. KUCHYŇ - DEN']);
  eq('fixed duplicate: no finding left', find(newProject(dr.blocks), 'dup-heading').length, 0);
  eq('the same place later in the script: fine', kinds([['scene', 'INT. A - DEN'], ['action', 'x'], ['scene', 'INT. B - DEN'], ['action', 'y'], ['scene', 'INT. A - DEN'], ['action', 'z']]), []);
  eq('two empty headings: not duplicates', only('dup-heading', proj([['scene', ''], ['scene', '']])).length, 0);

  // Stale findings (the script changed meanwhile): nothing to fix.
  eq('stale: element gone', fixFinding([{ id: 'q', type: 'action', text: 'x' }], lf[1]), null);
  eq('stale: already fixed', fixFinding(fixFinding(lead.blocks, lf[1])!.blocks, lf[1]), null);
  eq('stale: cue got a reply', fixFinding(cr.blocks, cf), null);
  eq('stale: duplicate already merged', fixFinding(dr.blocks, { ...df[0], blockId: 'h3' }), null);
  // applyFix: only while the same finding is still reported (G4: its context may have changed).
  const par2 = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['parenthetical', '(smutně)'], ['dialogue', 'Ahoj.']]);
  const pf = find(par2, 'paren-no-dialogue')[0];
  eq('applyFix: a valid finding is fixed', applyFix(par2, pf)?.blocks[2].type, 'action');
  par2.blocks[1] = { ...par2.blocks[1], type: 'character', text: 'PETR' }; // a cue typed before it meanwhile
  eq('applyFix: parenthetical now in a dialogue – stale, nothing changes', applyFix(par2, pf), null);
  const bl2 = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['action', '']]);
  const b2 = find(bl2, 'blank-line')[0];
  bl2.blocks[0] = { ...bl2.blocks[0], type: 'action', text: '' }; // the whole script emptied meanwhile
  eq('applyFix: empty line no longer reported – stale', applyFix(newProject([{ id: 'only', type: 'action', text: '' }, bl2.blocks[2]]), b2), null);
  // G4 (mutations): what the fixes keep, edges of the checks.
  const both = newProject([
    { id: 'c1', type: 'scene', text: 'INT. A - DEN', color: 'L1' },
    { id: 'c2', type: 'scene', text: 'INT. A - DEN', color: 'L2' },
    { id: 'c3', type: 'action', text: 'x' },
  ]);
  eq('merge: the first scene keeps its own plot line', fixFinding(both.blocks, find(both, 'dup-heading')[0])!.blocks[0].color, 'L1');
  const meta = newProject([{ id: 'm1', type: 'scene', text: '  INT. A - DEN', synopsis: 'Ráno', color: 'L1' }, { id: 'm2', type: 'action', text: 'x' }]);
  eq('leading spaces of a heading: synopsis and plot line kept', fixFinding(meta.blocks, find(meta, 'leading-space')[0])!.blocks[0], { id: 'm1', type: 'scene', text: 'INT. A - DEN', synopsis: 'Ráno', color: 'L1' });
  eq('an empty reply after a written one: an extra line', kinds([['scene', 'INT. A - DEN'], ['character', 'PETR'], ['dialogue', 'Ahoj.'], ['dialogue', '']]), ['blank-line']);
  eq('a line of spaces only is no leading space', kinds([['scene', 'INT. A - DEN'], ['action', 'a\n   \nb']]), ['blank-line']);
  eq('an empty heading is never deleted as an extra line', fixFinding([{ id: 'e1', type: 'scene', text: '' }, { id: 'e2', type: 'action', text: 'x' }], { id: 'x', kind: 'blank-line', severity: 'warn', blockId: 'e1', where: '', text: '' }), null);
  const sp = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['parenthetical', '( tiše )']]);
  const spr = fixFinding(sp.blocks, find(sp, 'paren-no-dialogue')[0])!;
  eq('to action: the spaces inside the brackets go too – no new finding', [spr.blocks[2].text, checkScript(newProject(spr.blocks)).findings.length], ['tiše', 0]);
  const ep = proj([['scene', 'INT. A - DEN'], ['action', 'x'], ['parenthetical', '( )']]);
  eq('empty brackets are an empty line (as in the editor), deleted by the fix', [kinds(ep), fixFinding(ep.blocks, find(ep, 'blank-line')[0])!.blocks.length], [['blank-line'], 2]);
  eq('applyFix: no fix for other kinds', applyFix(dup, { id: 'x', kind: 'heading-time', severity: 'tip', blockId: 'h1', where: '', text: '' }), null);
  eq('no fix for other kinds', fixFinding(dup.blocks, { id: 'x', kind: 'heading-time', severity: 'tip', blockId: 'h1', where: '', text: '' }), null);
}

// ---- #241: next / previous finding
{
  const list = [{ id: 'a', pos: 2 }, { id: 'b', pos: 2 }, { id: 'c', pos: 5 }];
  eq('next from the caret', stepFinding(list, 3, null, 1), 'c');
  eq('next round the end', stepFinding(list, 5, null, 1), 'a');
  eq('previous from the caret (the nearest one before it)', stepFinding(list, 3, null, -1), 'b');
  eq('previous round the start', stepFinding(list, 0, null, -1), 'c');
  eq('from the last one while the caret is on it (two on one element)', [stepFinding(list, 2, 'a', 1), stepFinding(list, 2, 'b', -1), stepFinding(list, 5, 'c', 1)], ['b', 'a', 'a']);
  eq('caret moved away from the last one: from the caret', stepFinding(list, 4, 'a', 1), 'c');
  eq('nothing to go to', stepFinding([], 0, null, 1), null);
  const fs: Finding[] = [
    { id: 'x', kind: 'leading-space', severity: 'warn', blockId: 'b2', where: '', text: '' },
    { id: 'y', kind: 'dup-heading', severity: 'warn', blockId: 'b2', where: '', text: '' },
    { id: 'z', kind: 'bible-unused', severity: 'tip', entityId: 'e', where: '', text: '' },
    { id: 'w', kind: 'blank-line', severity: 'warn', blockId: 'b1', where: '', text: '' },
  ];
  eq('script order: by place, then group; Bible findings left out', scriptOrder([{ id: 'b1', type: 'action', text: '' }, { id: 'b2', type: 'scene', text: '' }], fs), [{ id: 'w', pos: 0 }, { id: 'y', pos: 1 }, { id: 'x', pos: 1 }]);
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
  let t = cpuMs();
  const r = checkScript(proj(rows));
  const ms = cpuMs() - t;
  eq('similar pairs capped, the rest counted', [r.findings.filter((f) => f.kind === 'similar-character').length, r.similarMore], [SIMILAR_MAX, (1000 * 999) / 2 - SIMILAR_MAX]);
  eq(`1000 spellings checked quickly (${ms.toFixed(0)} ms)`, ms < 3000, true);
  // Two very long names: not compared.
  t = cpuMs();
  const long = checkScript(proj([['character', 'X' + 'A'.repeat(20000)], ['dialogue', 'x'], ['character', 'Y' + 'A'.repeat(20000)], ['dialogue', 'y']]));
  const msLong = cpuMs() - t;
  eq(`long names: skipped (${msLong.toFixed(0)} ms)`, [long.findings.length, msLong < 1000], [0, true]);
  const typo = (len: number) => checkScript(proj([['character', 'MARTIN' + 'A'.repeat(len - 6)], ['dialogue', 'x'], ['character', 'MRATIN' + 'A'.repeat(len - 6)], ['dialogue', 'y']])).findings.filter((f) => f.kind === 'similar-character').length;
  eq('a typo: found at 60 characters, not at 61', [typo(SIM_LEN_MAX), typo(SIM_LEN_MAX + 1)], [1, 0]);
  t = cpuMs();
  editDistance('X' + 'A'.repeat(200000), 'Y' + 'A'.repeat(200000), 2);
  eq('distance of 200 000 characters in the band: quick', cpuMs() - t < 2000, true);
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
