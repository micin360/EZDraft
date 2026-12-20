// Colours of the script (#278, D-147): validation, heading rules (parts of the heading, case and diacritics,
// the first match), characters' keys and automatic colours, the block colours of the editor and print, the
// steps of Zpět / Znovu, the file (nothing lost after a restart), the shared document, file merges, the
// app level (lv only – older apps may still write the project) and the notice of what an older app dropped.
import * as Y from 'yjs';
import {
  applyColorStep,
  autoColor,
  CHAR_PALETTE,
  charColor,
  charKeys,
  charStep,
  colorMap,
  ensureColors,
  fold,
  headingColor,
  headingPart,
  newRule,
  ruleMatches,
  rulesStep,
  scriptCharacters,
  tint,
  type ColorStep,
} from '../src/scriptcolors';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, contentLevel, droppedParts, nextRev } from '../src/caps';
import { olderNoticeText } from '../src/notices';
import { newEntity } from '../src/bible';
import {
  cleanColor,
  cleanHeadingRule,
  cleanScriptColors,
  colorsPartial,
  COLORS_LEVEL,
  HEADING_RULES_MAX,
  newProject,
  normalizeProject,
  type Block,
  type HeadingRule,
  type Project,
} from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const R = (id: string, field: HeadingRule['field'], text: string, color: string): HeadingRule => ({ id, field, text, color });

function project(): Project {
  return newProject([
    B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
    B('c1', 'character', 'PETR'),
    B('d1', 'dialogue', 'Ahoj.'),
    B('a1', 'action', 'Odejde.'),
    B('s2', 'scene', 'EXT. LES - NOC'),
    B('c2', 'character', 'JANA (V.O.)'),
    B('p2', 'parenthetical', '(tiše)'),
    B('d2', 'dialogue', 'Kde je?'),
    B('c3', 'character', 'PETŘÍK'),
    B('d3', 'dialogue', 'Tady.'),
    B('t2', 'transition', 'STŘIH NA:'),
    B('s3', 'scene', 'INT./EXT. AUTO - NOC'),
  ]);
}

// ---- validation
{
  eq('a colour: #rrggbb lower case, anything else none', [cleanColor('#AABBCC'), cleanColor('red'), cleanColor('#abc'), cleanColor(3)], ['#aabbcc', '', '', '']);
  eq('a rule: fields kept', cleanHeadingRule(R('r1', 'time', 'NOC', '#3E63DD')), R('r1', 'time', 'NOC', '#3e63dd'));
  eq('a rule: an unknown part is „anywhere“, no colour or id = none', [cleanHeadingRule({ id: 'r', field: 'xyz', text: 'A', color: '#000000' })?.field, cleanHeadingRule({ id: 'r', text: 'A' }), cleanHeadingRule({ text: 'A', color: '#000000' })], ['any', null, null]);
  eq('a rule: invisible characters and line breaks cleaned', cleanHeadingRule({ id: 'r', field: 'any', text: 'NO\u200BC\nX', color: '#000000' })?.text.includes('\u200B'), false);
  const raw = { rules: [R('a', 'any', 'X', '#111111'), R('a', 'any', 'dup', '#111111'), 'bad'], chars: { PETR: '#E5484D', JANA: 'nope', __proto__: '#000000', ' X': '#000000' } };
  eq('the section: duplicate / broken rules dropped, broken colours and keys dropped', cleanScriptColors(JSON.parse(JSON.stringify(raw))), { rules: [R('a', 'any', 'X', '#111111')], chars: { PETR: '#e5484d' } });
  eq('none in a file = unknown, never empty', [cleanScriptColors(undefined), cleanScriptColors([]), cleanScriptColors({})], [undefined, undefined, { rules: [], chars: {} }]);
  const many = { rules: Array.from({ length: HEADING_RULES_MAX + 10 }, (_, i) => R(`r${i}`, 'any', 'X', '#111111')), chars: {} };
  eq('at most HEADING_RULES_MAX rules', cleanScriptColors(many)!.rules.length, HEADING_RULES_MAX);
  eq('a new project knows its colours (empty)', newProject().scriptColors, { rules: [], chars: {} });
}

// ---- file: nothing lost after a restart
{
  const p = project();
  p.scriptColors = { rules: [R('r1', 'time', 'noc', '#3e63dd')], chars: { PETR: '#46a758' } };
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('saved and opened again: the same colours', back.scriptColors, p.scriptColors);
  eq('normalising twice changes nothing', normalizeProject(JSON.parse(JSON.stringify(back))).scriptColors, back.scriptColors);
  const old = JSON.parse(JSON.stringify(p));
  delete old.scriptColors;
  eq('a file of an older app: unknown', normalizeProject(old).scriptColors, undefined);
}

// ---- heading rules
{
  eq('parts of a heading', ['any', 'prefix', 'location', 'time'].map((f) => headingPart('INT. KAVÁRNA - DEN', f as HeadingRule['field'])), ['INT. KAVÁRNA - DEN', 'INT.', 'KAVÁRNA', 'DEN']);
  eq('fold: case, diacritics, spaces', fold('  Kavárna  u   Řeky '), 'KAVARNA U REKY');
  eq('the time of day', [ruleMatches(R('r', 'time', 'noc', ''), 'EXT. LES - NOC'), ruleMatches(R('r', 'time', 'noc', ''), 'INT. NOCLEHÁRNA - DEN')], [true, false]);
  eq('the place, without diacritics', [ruleMatches(R('r', 'location', 'kavarna', ''), 'INT. KAVÁRNA - DEN'), ruleMatches(R('r', 'location', 'den', ''), 'INT. KAVÁRNA - DEN')], [true, false]);
  eq('INT/EXT', [ruleMatches(R('r', 'prefix', 'EXT', ''), 'EXT. LES - NOC'), ruleMatches(R('r', 'prefix', 'EXT', ''), 'INT./EXT. AUTO - NOC'), ruleMatches(R('r', 'prefix', 'EXT', ''), 'INT. EXTRA BYT - DEN')], [true, true, false]);
  eq('anywhere', ruleMatches(R('r', 'any', 'les - n', ''), 'EXT. LES - NOC'), true);
  eq('an empty text matches nothing', [ruleMatches(R('r', 'any', '', ''), 'EXT. LES'), ruleMatches(R('r', 'any', '   ', ''), 'EXT. LES')], [false, false]);
  const rules = [R('a', 'location', 'LES', '#111111'), R('b', 'time', 'NOC', '#222222')];
  eq('the first rule that matches wins', [headingColor('EXT. LES - NOC', rules), headingColor('INT. BYT - NOC', rules), headingColor('INT. BYT - DEN', rules)], ['#111111', '#222222', undefined]);
}

// ---- characters
{
  eq('automatic colour: from the palette, the same every time', [CHAR_PALETTE.includes(autoColor('PETR') as never), autoColor('PETR') === autoColor('PETR')], [true, true]);
  eq('different names spread over the palette', new Set(['PETR', 'JANA', 'KAREL', 'EVA', 'MARIE', 'TOMÁŠ', 'LUCIE', 'ADAM'].map(autoColor)).size > 3, true);
  const p = project();
  const petr = newEntity('character', 'Petr', { aliases: ['Petřík'] });
  p.bible.entities.push(petr);
  const key = charKeys(p.bible);
  eq('a cue key: without extensions; a Bible alias goes to the character', [key('JANA (V.O.)'), key('PETŘÍK'), key('Petr'), key('KAREL')], ['JANA', 'PETR', 'PETR', 'KAREL']);
  eq('own colour first, else automatic', [charColor('PETR', { rules: [], chars: { PETR: '#123456' } }), charColor('JANA', undefined)], ['#123456', autoColor('JANA')]);
  const list = scriptCharacters(p.blocks, { rules: [], chars: { PETR: '#123456', GONE: '#654321' } }, p.bible);
  eq(
    'characters of the script: one per character (aliases joined), the Bible name, cues, own colour; one with an own colour that no longer speaks stays',
    list.map((c) => [c.key, c.name, c.cues, c.own]),
    [['GONE', 'GONE', 0, true], ['JANA', 'JANA', 1, false], ['PETR', 'Petr', 2, true]],
  );
}

// ---- block colours (editor and print)
{
  const p = project();
  p.scriptColors = { rules: [R('n', 'time', 'NOC', '#3e63dd')], chars: { JANA: '#e5484d' } };
  const off = colorMap(p.blocks, p.scriptColors, { characters: false, bible: p.bible });
  eq('characters off: only the headings the rules colour', [...off], [['s2', '#3e63dd'], ['s3', '#3e63dd']]);
  const on = colorMap(p.blocks, p.scriptColors, { characters: true, bible: p.bible });
  eq(
    'characters on: a cue, its parentheticals and dialogue; the run ends at an action or a transition',
    [...on].map(([id, c]) => [id, c === '#e5484d' ? 'JANA' : c === autoColor('PETR') ? 'PETR' : c === autoColor('PETŘÍK') ? 'PETŘÍK' : c]),
    [['c1', 'PETR'], ['d1', 'PETR'], ['s2', '#3e63dd'], ['c2', 'JANA'], ['p2', 'JANA'], ['d2', 'JANA'], ['c3', 'PETŘÍK'], ['d3', 'PETŘÍK'], ['s3', '#3e63dd']],
  );
  eq('unknown colours, characters off: nothing', colorMap(p.blocks, undefined, { characters: false }).size, 0);
  eq('a dialogue without a cue before it: no colour', colorMap([B('d', 'dialogue', 'x'), B('s', 'scene', 'INT. X'), B('d2', 'dialogue', 'y')], undefined, { characters: true }).size, 0);
  eq('tint', [tint('#ff8000', 0.2), tint('bad', 1)], ['rgba(255, 128, 0, 0.2)', 'rgba(154, 156, 168, 1)']);
}

// ---- steps (Zpět / Znovu)
{
  const p = project();
  const c = ensureColors(p);
  const r1 = newRule('time', ' NOC ', '#3E63DD');
  eq('a new rule: text cleaned, colour stored lower case', [r1.text, r1.color, r1.id.startsWith('r')], ['NOC', '#3e63dd', true]);
  const add = rulesStep(c.rules, { add: r1 })!;
  eq('adding a rule: a step', [add.kind, (add as Extract<ColorStep, { kind: 'rules' }>).after.length], ['rules', 1]);
  eq('applied', [applyColorStep(p, add, 'redo'), p.scriptColors!.rules.length], [true, 1]);
  eq('applied again: nothing to change', applyColorStep(p, add, 'redo'), false);
  const r2 = newRule('location', 'LES', '#46a758');
  applyColorStep(p, rulesStep(p.scriptColors!.rules, { add: r2 })!, 'redo');
  const move = rulesStep(p.scriptColors!.rules, { move: r2.id, by: -1 })!;
  applyColorStep(p, move, 'redo');
  eq('moving a rule up', p.scriptColors!.rules.map((r) => r.text), ['LES', 'NOC']);
  eq('moving past the ends: no step', [rulesStep(p.scriptColors!.rules, { move: r2.id, by: -1 }), rulesStep(p.scriptColors!.rules, { move: 'none', by: 1 })], [null, null]);
  const set = rulesStep(p.scriptColors!.rules, { set: r1.id, patch: { text: 'RÁNO', field: 'any', color: '#ABCDEF' } })!;
  applyColorStep(p, set, 'redo');
  eq('changing a rule', p.scriptColors!.rules.find((r) => r.id === r1.id), { id: r1.id, field: 'any', text: 'RÁNO', color: '#abcdef' });
  eq('a change to the same values: no step', rulesStep(p.scriptColors!.rules, { set: r1.id, patch: { text: 'RÁNO' } }), null);
  eq('a broken colour is ignored', rulesStep(p.scriptColors!.rules, { set: r1.id, patch: { color: 'red' } }), null);
  const del = rulesStep(p.scriptColors!.rules, { remove: r2.id })!;
  applyColorStep(p, del, 'redo');
  eq('removing a rule', p.scriptColors!.rules.map((r) => r.id), [r1.id]);
  applyColorStep(p, del, 'undo');
  applyColorStep(p, set, 'undo');
  applyColorStep(p, move, 'undo');
  eq('undone step by step: the rules as they were', p.scriptColors!.rules.map((r) => [r.text, r.field]), [['NOC', 'time'], ['LES', 'location']]);
  const full = { rules: Array.from({ length: HEADING_RULES_MAX }, (_, i) => R(`r${i}`, 'any', 'X', '#111111')), chars: {} };
  eq('no rule past the limit', rulesStep(full.rules, { add: newRule('any', 'Y', '#111111') }), null);

  const own = charStep(p.scriptColors, 'PETR', '#123456')!;
  eq('a character’s colour: a step from automatic', own, { kind: 'char', key: 'PETR', before: '', after: '#123456' });
  applyColorStep(p, own, 'redo');
  eq('stored', p.scriptColors!.chars, { PETR: '#123456' });
  eq('picking the automatic colour = back to automatic (nothing stored)', charStep(p.scriptColors, 'PETR', autoColor('PETR')), { kind: 'char', key: 'PETR', before: '#123456', after: '' });
  eq('the same colour again: no step; a bad key: no step', [charStep(p.scriptColors, 'PETR', '#123456'), charStep(p.scriptColors, '__proto__', '#123456'), charStep(p.scriptColors, '', '#123456')], [null, null, null]);
  applyColorStep(p, own, 'undo');
  eq('undone: automatic again', p.scriptColors!.chars, {});
  applyColorStep(p, own, 'redo');
  eq('redone', p.scriptColors!.chars.PETR, '#123456');

  const old = project();
  delete old.scriptColors;
  ensureColors(old);
  eq('unknown colours made known: partial until the shared ones come', [old.scriptColors, colorsPartial.has(old)], [{ rules: [], chars: {} }, true]);
  eq('known colours are not partial', colorsPartial.has(p), false);
}

// ---- app level (D-114, D-147): lv only
{
  const p = project();
  p.scriptColors = { rules: [R('r', 'time', 'NOC', '#3e63dd')], chars: { PETR: '#123456' } };
  eq('this app knows colours', APP_LEVEL >= COLORS_LEVEL, true);
  eq('colours never raise the write level (older apps may still edit the project)', [contentLevel(p), nextRev(p).rw], [contentLevel(project()), nextRev(project()).rw]);
  eq('saved with this app’s level', nextRev(p).lv, APP_LEVEL);
  const base = JSON.stringify(p);
  const older = JSON.parse(base);
  delete older.scriptColors;
  eq('an older app’s save without colours: named as missing', droppedParts(base, JSON.stringify(older)).includes('colors'), true);
  eq('emptied colours are known (nothing missing)', droppedParts(base, JSON.stringify({ ...JSON.parse(base), scriptColors: { rules: [], chars: {} } })).includes('colors'), false);
  const none = clone(p);
  none.scriptColors = { rules: [], chars: {} };
  eq('nothing in the colours: nothing to lose', droppedParts(JSON.stringify(none), JSON.stringify(older)).includes('colors'), false);
  eq('the notice names the colours', olderNoticeText('local:x', ['colors']).includes('barvy záhlaví scén a postav'), true);
}

// ---- shared document
{
  const p = project();
  p.scriptColors = { rules: [R('r1', 'time', 'NOC', '#3e63dd'), R('r2', 'location', 'LES', '#46a758')], chars: { PETR: '#123456', 'A/B': '#654321' } };
  eq('entries: the rules one item, a character’s colour one item each', [...projectEntries(p).keys()].filter((k) => k === 'f/hrules' || k.startsWith('ccol/')), ['f/hrules', 'ccol/PETR', 'ccol/A/B']);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const r = b.read(project());
  eq('read back (a key with a slash too)', r.scriptColors, p.scriptColors);
  const plain = new SyncEngine('inline');
  plain.seed(project());
  eq('colours never raise the document’s write level', a.doc.getMap('f').get('rw'), plain.doc.getMap('f').get('rw'));
  // A collaborator changes a character's colour and removes a rule.
  const q = clone(r);
  q.scriptColors!.chars.PETR = '#000000';
  q.scriptColors!.rules = q.scriptColors!.rules.filter((x) => x.id !== 'r2');
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('a collaborator’s change arrives', a.read(p).scriptColors, { rules: [R('r1', 'time', 'NOC', '#3e63dd')], chars: { PETR: '#000000', 'A/B': '#654321' } });
  // An unknown section (a file of an older app) deletes nothing.
  const old = clone(a.read(p));
  delete old.scriptColors;
  a.pushData(old);
  eq('unknown colours delete nothing', a.read(p).scriptColors!.rules.length, 1);
  // Partial colours (made before the shared ones were shown): add, never delete.
  const part = clone(old);
  ensureColors(part).chars.JANA = '#111111';
  a.pushData(part);
  eq('partial colours add, never delete', [a.read(p).scriptColors!.rules.length, Object.keys(a.read(p).scriptColors!.chars).sort()], [1, ['A/B', 'JANA', 'PETR']]);
  // Known colours: removing the last rule and a colour really removes them.
  const known = a.read(p);
  known.scriptColors = { rules: [], chars: { PETR: '#000000' } };
  a.pushData(known);
  eq('the last rule and a colour removed', [a.doc.getMap('f').has('hrules'), a.read(p).scriptColors], [false, { rules: [], chars: { PETR: '#000000' } }]);
  eq('a document without colours reads as known and empty', new SyncEngine('inline').read(project()).scriptColors, { rules: [], chars: {} });
  // A broken item from a collaborator is dropped by the validation.
  a.doc.getMap<string>('ccol').set('BAD', JSON.stringify({ c: 'red' }));
  eq('a broken colour from a collaborator is dropped', 'BAD' in a.read(p).scriptColors!.chars, false);
}

// ---- file merges (D-035)
{
  const base = project();
  base.scriptColors = { rules: [R('r1', 'time', 'NOC', '#3e63dd')], chars: { PETR: '#123456' } };
  base.rev = { updatedAt: 1, version: 1, lv: 9 };
  const local = clone(base);
  const remote = clone(base);
  local.scriptColors!.rules.push(R('l', 'location', 'LES', '#111111'));
  remote.scriptColors!.rules.push(R('r', 'location', 'BYT', '#222222'));
  local.scriptColors!.chars.JANA = '#333333';
  remote.scriptColors!.chars.PETR = '#444444';
  const m = merge3(base, local, remote);
  eq('rules of both sides kept; colours of both sides', [m.project.scriptColors!.rules.map((r) => r.id).sort(), Object.entries(m.project.scriptColors!.chars).sort()], [['l', 'r', 'r1'], [['JANA', '#333333'], ['PETR', '#444444']]]);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.scriptColors!.chars.PETR = '#aaaaaa';
  r2.scriptColors!.chars.PETR = '#bbbbbb';
  l2.scriptColors!.rules[0].color = '#cccccc';
  r2.scriptColors!.rules[0].color = '#dddddd';
  const m2 = merge3(base, l2, r2);
  eq('a colour changed on both sides: local, silently (no conflict record for a colour)', [m2.project.scriptColors!.chars.PETR, m2.project.scriptColors!.rules[0].color, m2.report.found.length], ['#aaaaaa', '#cccccc', 0]);
  const noBase = project();
  delete noBase.scriptColors;
  const nl = clone(noBase);
  const nr = clone(noBase);
  eq('neither side knows colours: stays unknown', merge3(noBase, nl, nr).project.scriptColors, undefined);
  const known = clone(noBase);
  known.scriptColors = { rules: [R('k', 'any', 'X', '#111111')], chars: {} };
  eq('one side unknown (an older app): the other side’s colours kept', merge3(noBase, nl, known).project.scriptColors!.rules.map((r) => r.id), ['k']);
  const olderSaved = clone(base);
  delete olderSaved.scriptColors;
  eq('the base had colours, an older app saved without them: kept (their absence is no deletion)', merge3(base, clone(base), olderSaved).project.scriptColors, base.scriptColors);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
