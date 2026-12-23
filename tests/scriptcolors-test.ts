// Colours of the script (#278, D-147): validation, heading rules (parts of the heading, case and diacritics,
// the first match), characters' keys and automatic colours, the block colours of the editor and print, the
// steps of Zpět / Znovu, the file (nothing lost after a restart), the shared document, file merges, the
// app level (lv only – older apps may still write the project) and the notice of what an older app dropped.
import * as Y from 'yjs';
import {
  applyColorStep,
  autoColor,
  charKey,
  emptyStep,
  CHAR_PALETTE,
  charColor,
  charIndex,
  charKeys,
  charStep,
  ENTITY_KEY,
  GONE_ENTITY,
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
  cleanCharKey,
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
  uid,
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
  eq('a rule: a broken part is „anywhere“, no colour or id = none', [cleanHeadingRule({ id: 'r', field: 'X Y!', text: 'A', color: '#000000' })?.field, cleanHeadingRule({ id: 'r', text: 'A' }), cleanHeadingRule({ text: 'A', color: '#000000' })], ['any', null, null]);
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
  const pk = ENTITY_KEY + petr.id;
  eq('a cue key: without extensions; a Bible character’s name and alias go to its entity', [key('JANA (V.O.)'), key('PETŘÍK'), key('Petr'), key('KAREL')], ['JANA', pk, pk, 'KAREL']);
  eq('own colour first, else automatic', [charColor('PETR', { rules: [], chars: { PETR: '#123456' } }), charColor('JANA', undefined)], ['#123456', autoColor('JANA')]);
  const list = scriptCharacters(p.blocks, { rules: [], chars: { PETR: '#123456', GONE: '#654321' } }, p.bible);
  eq(
    'characters of the script: one per character (aliases joined), the Bible name, cues, own colour; one with an own colour that no longer speaks stays',
    list.map((c) => [c.key, c.name, c.cues, c.own]),
    [['GONE', 'GONE', 0, true], ['JANA', 'JANA', 1, false], [pk, 'Petr', 2, true]],
  );
}

// ---- block colours (editor and print)
{
  const p = project();
  p.scriptColors = { rules: [R('n', 'time', 'NOC', '#3e63dd')], chars: { JANA: '#e5484d' } };
  const off = colorMap(p.blocks, p.scriptColors, { characters: false, bible: p.bible });
  eq('characters off: only the headings the rules colour', [...off], [['s2', '#3e63dd'], ['s3', '#3e63dd']]);
  const on = colorMap(p.blocks, p.scriptColors, { characters: true, bible: p.bible });
  const auto = charIndex(p.blocks, p.bible).auto;
  eq(
    'characters on: a cue, its parentheticals and dialogue; the run ends at an action or a transition',
    [...on].map(([id, c]) => [id, c === '#e5484d' ? 'JANA' : c === auto.get('PETR') ? 'PETR' : c === auto.get('PETŘÍK') ? 'PETŘÍK' : c]),
    [['c1', 'PETR'], ['d1', 'PETR'], ['s2', '#3e63dd'], ['c2', 'JANA'], ['p2', 'JANA'], ['d2', 'JANA'], ['c3', 'PETŘÍK'], ['d3', 'PETŘÍK'], ['s3', '#3e63dd']],
  );
  eq('unknown colours, characters off: nothing', colorMap(p.blocks, undefined, { characters: false }).size, 0);
  eq('an empty rule first: never colours anything (the next rule decides)', [...colorMap(p.blocks, { rules: [R('e', 'any', '  ', '#000000'), R('n', 'time', 'NOC', '#3e63dd')], chars: {} }, { characters: false })], [['s2', '#3e63dd'], ['s3', '#3e63dd']]);
  eq('an action ends the run: a dialogue after it is not the character’s', [...colorMap([B('c', 'character', 'PETR'), B('d', 'dialogue', 'A'), B('a', 'action', 'B'), B('d2', 'dialogue', 'C')], undefined, { characters: true }).keys()], ['c', 'd']);
  eq('a dialogue without a cue before it: no colour', colorMap([B('d', 'dialogue', 'x'), B('s', 'scene', 'INT. X'), B('d2', 'dialogue', 'y')], undefined, { characters: true }).size, 0);
  eq('tint', [tint('#ff8000', 0.2), tint('bad', 1)], ['rgba(255, 128, 0, 0.2)', 'rgba(154, 156, 168, 1)']);
}

// ---- automatic colours: distinct while the palette lasts, never moved by a new or renamed character
{
  // Ids as uid() makes them: the creation time first (a block typed later has a later id).
  const at = (n: number) => (Date.UTC(2026, 0, 1) + n * 1000).toString(36) + '0abcd';
  const cue = (n: number, name: string) => B(at(n), 'character', name);
  const names = ['PETR', 'JANA', 'KAREL', 'EVA', 'MARIE', 'TOMÁŠ', 'LUCIE', 'ADAM', 'OTA', 'IVA', 'DAN', 'ZDENĚK'];
  const script = names.map((n, i) => cue(i, n));
  const a = charIndex(script, undefined).auto;
  eq('as many characters as colours: every one its own colour', new Set(names.map((n) => a.get(n))).size, CHAR_PALETTE.length);
  eq('every automatic colour is from the palette', names.every((n) => CHAR_PALETTE.includes(a.get(n) as never)), true);
  // A new character written later – placed in the first scene – takes a free colour; nobody else moves.
  const few = script.slice(0, 5);
  const before = charIndex(few, undefined).auto;
  const after = charIndex([cue(99, 'NOVÁK'), ...few], undefined).auto;
  eq('a new character (written later, placed first): the others keep their colours', names.slice(0, 5).map((n) => after.get(n)), names.slice(0, 5).map((n) => before.get(n)));
  eq('… and it gets a colour nobody has', names.slice(0, 5).some((n) => after.get(n) === after.get('NOVÁK')), false);
  eq('the same on every device and every run', [...charIndex(script, undefined).auto], [...a]);
  // The palette full: a character written later and placed first is the thirteenth – nobody moves; a new
  // cue of an old character placed first changes nothing either (its earliest cue counts).
  const full = charIndex([cue(98, 'JANA'), cue(99, 'NOVÁK'), ...script], undefined).auto;
  eq('palette full, a new character placed first: all twelve keep their colours', names.map((n) => full.get(n)), names.map((n) => a.get(n)));
  // Renamed in the script (the cue's text changed, the blocks are the same): the colour stays.
  const renamed = script.map((b) => (b.text === 'JANA' ? { ...b, text: 'JANINA' } : b));
  eq('renamed in the script: the same automatic colour', charIndex(renamed, undefined).auto.get('JANINA'), a.get('JANA'));
  // More characters than colours: a second round of the palette, again distinct within it.
  const more = [...script, cue(50, 'X1'), cue(51, 'X2')];
  const m = charIndex(more, undefined).auto;
  eq('past the palette: the colours go round again (the first twelve unchanged)', [names.map((n) => m.get(n)), m.get('X1') !== m.get('X2')], [names.map((n) => a.get(n)), true]);
  // Blocks of other id forms (an older project): the order of the script.
  const plain = names.slice(0, 4).map((n, i) => B(`c${i}`, 'character', n));
  eq('ids without a time: the place in the script decides, still distinct', new Set(charIndex(plain, undefined).auto.values()).size, 4);
  // A Bible character's automatic colour does not move when it is added to the Bible or renamed there.
  const bible = newProject().bible;
  const ent = newEntity('character', 'Jana', { aliases: ['JANA'] });
  bible.entities.push(ent);
  const withBible = charIndex(script, bible).auto.get(ENTITY_KEY + ent.id);
  ent.name = 'Johana';
  ent.aliases = ['JANA', 'JOHANA'];
  eq('added to the Bible and renamed there: the same automatic colour', [withBible, charIndex(script, bible).auto.get(ENTITY_KEY + ent.id)], [a.get('JANA'), a.get('JANA')]);
  eq('an entity key is a valid stored key, never a cue’s', [cleanCharKey(ENTITY_KEY + ent.id), charKeys(bible)(ENTITY_KEY + ent.id)], [ENTITY_KEY + ent.id, (ENTITY_KEY + ent.id).toUpperCase()]);
  eq('ids are unique (uid)', uid() !== uid(), true);
  // #510: a name that becomes an alias (PETŘÍK of the Bible's Petr) keeps its place – a character after it in
  // the order whose colour PETŘÍK's had pushed on keeps it. JANA's earliest cue is found so that it wants
  // PETŘÍK's colour (the next free one without him): a colour moved back would show.
  const P = cue(0, 'PETR');
  const PK = cue(1, 'PETŘÍK');
  let J = cue(2, 'JANA');
  for (let k = 0; k < 2000; k++) {
    const j = B(at(2).slice(0, 8) + k.toString(36).padStart(5, '0'), 'character', 'JANA');
    if (charIndex([P, PK, j], undefined).auto.get('JANA') !== charIndex([P, j], undefined).auto.get('JANA')) {
      J = j;
      break;
    }
  }
  const s3 = [P, PK, J];
  const was = charIndex(s3, undefined).auto;
  eq('#510 (a JANA pushed on by PETŘÍK found)', was.get('JANA') !== charIndex([P, J], undefined).auto.get('JANA'), true);
  const b3 = newProject().bible;
  const petr = newEntity('character', 'Petr', { aliases: ['PETR'] });
  b3.entities.push(petr);
  const added = charIndex(s3, b3).auto;
  eq('#510 Petr added to the Bible: JANA and PETR keep their colours', [added.get('JANA'), added.get(ENTITY_KEY + petr.id)], [was.get('JANA'), was.get('PETR')]);
  petr.aliases = ['PETR', 'PETŘÍK'];
  const merged = charIndex(s3, b3).auto;
  eq('#510 … PETŘÍK made his alias: JANA keeps hers, Petr has the colour of his earliest name', [merged.get('JANA'), merged.get(ENTITY_KEY + petr.id), merged.has('PETŘÍK')], [was.get('JANA'), was.get('PETR'), false]);
  const more3 = charIndex([...s3, cue(10, 'PETŘÍK'), cue(11, 'JANA'), cue(12, 'NOVÁ')], b3).auto;
  eq('#510 … new cues of PETŘÍK and JANA and a new character: nobody else moves', [more3.get('JANA'), more3.get(ENTITY_KEY + petr.id), more3.get('NOVÁ') !== more3.get('JANA') && more3.get('NOVÁ') !== more3.get(ENTITY_KEY + petr.id)], [was.get('JANA'), was.get('PETR'), true]);
}

// ---- a colour set by hand follows the character (renamed in the Bible, an alias added)
{
  const p = project();
  ensureColors(p);
  // A colour set while PETŘÍK was a character of its own; then the Bible joins him to Petr as an alias.
  applyColorStep(p, charStep(p.scriptColors, 'PETŘÍK', '#123456')!, 'redo');
  const petr = newEntity('character', 'Petr', { aliases: ['PETŘÍK'] });
  p.bible.entities.push(petr);
  const pk = ENTITY_KEY + petr.id;
  let ix = charIndex(p.blocks, p.bible);
  const colourOf = (id: string) => colorMap(p.blocks, p.scriptColors, { characters: true, bible: p.bible }).get(id);
  eq('an alias added: the colour set under the alias is the character’s (all its cues)', [colourOf('c1'), colourOf('c3')], ['#123456', '#123456']);
  eq('… one row in the dialog, with its own colour', scriptCharacters(p.blocks, p.scriptColors, p.bible).filter((c) => c.own).map((c) => [c.key, c.name, c.cues, c.color]), [[pk, 'Petr', 2, '#123456']]);
  // Renamed in the Bible: the colour stays.
  petr.name = 'Pavel';
  petr.aliases = ['PETŘÍK', 'PETR'];
  eq('renamed in the Bible: the colour stays', colourOf('c1'), '#123456');
  // A new colour moves to the entity key; the one under the old name goes in the same step.
  ix = charIndex(p.blocks, p.bible);
  const set = charStep(p.scriptColors, pk, '#abcdef', ix)!;
  eq('set: the entity key, the name’s colour dropped in the same step', set, { kind: 'char', key: pk, before: '', after: '#abcdef', drop: { PETŘÍK: '#123456' } });
  eq('… applied', [applyColorStep(p, set, 'redo'), p.scriptColors!.chars], ['applied', { [pk]: '#abcdef' }]);
  eq('… undone: as it was', [applyColorStep(p, set, 'undo'), p.scriptColors!.chars], ['applied', { PETŘÍK: '#123456' }]);
  eq('… redone', [applyColorStep(p, set, 'redo'), p.scriptColors!.chars], ['applied', { [pk]: '#abcdef' }]);
  applyColorStep(p, set, 'undo');
  // Back to automatic: every colour the character reads from goes.
  const reset = charStep(p.scriptColors, pk, '', ix)!;
  eq('automatic again: the name’s colour goes too', [applyColorStep(p, reset, 'redo'), p.scriptColors!.chars, colourOf('c1')], ['applied', {}, ix.auto.get(pk)]);
  eq('… undone', [applyColorStep(p, reset, 'undo'), p.scriptColors!.chars], ['applied', { PETŘÍK: '#123456' }]);
  // A collaborator changed the old name's colour meanwhile (D-140): skipped, theirs kept.
  applyColorStep(p, set, 'redo');
  p.scriptColors!.chars.PETŘÍK = '#999999';
  eq('a dropped colour written again by a collaborator: Zpět skipped', [applyColorStep(p, set, 'undo'), p.scriptColors!.chars.PETŘÍK], ['skipped', '#999999']);
  eq('picking the shown automatic colour: back to automatic', charStep(p.scriptColors, pk, ix.auto.get(pk)!, ix)?.after, '');
  eq('a step that only drops a name’s colour is not empty', emptyStep({ kind: 'char', key: pk, before: '', after: '', drop: { X: '#111111' } }), false);
  // A Bible character who does not speak, with a colour under its name: listed as the character.
  {
    const q = project();
    const eva = newEntity('character', 'Eva', { aliases: ['EVA'] });
    q.bible.entities.push(eva);
    eq('a silent Bible character’s colour under its name: its row', scriptCharacters(q.blocks, { rules: [], chars: { EVA: '#111111' } }, q.bible).filter((c) => c.own).map((c) => [c.key, c.name, c.cues]), [[ENTITY_KEY + eva.id, 'Eva', 0]]);
  }
  // Removed from the Bible: its stored colour is listed (it can be reset), the cues are automatic again.
  p.bible.entities = [];
  const gone = scriptCharacters(p.blocks, p.scriptColors, p.bible).find((c) => c.key === pk);
  eq('a removed Bible character’s colour: listed for resetting', [gone?.name, gone?.cues, gone?.own], [GONE_ENTITY, 0, true]);
  // Shared document and file: the entity key travels like any other.
  const e = new SyncEngine('inline');
  e.seed(p);
  eq('shared: the entity key survives the document', e.read(project()).scriptColors?.chars[pk], '#abcdef');
  eq('file: the entity key survives a restart', normalizeProject(clone(p)).scriptColors?.chars[pk], '#abcdef');
}

// ---- steps (Zpět / Znovu)
{
  const p = project();
  const c = ensureColors(p);
  const r1 = newRule('time', ' NOC ', '#3E63DD');
  eq('a new rule: text cleaned, colour stored lower case', [r1.text, r1.color, r1.id.startsWith('r')], ['NOC', '#3e63dd', true]);
  const add = rulesStep(c.rules, { add: r1 })!;
  eq('adding a rule: a step naming only that rule, at the end', [add.kind, (add as Extract<ColorStep, { kind: 'rule' }>).before, (add as Extract<ColorStep, { kind: 'rule' }>).after?.i], ['rule', null, 0]);
  eq('applied', [applyColorStep(p, add, 'redo'), p.scriptColors!.rules.length], ['applied', 1]);
  eq('applied again: nothing to change', applyColorStep(p, add, 'redo'), 'noop');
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

  eq('empty steps', [emptyStep(set), emptyStep({ kind: 'char', key: 'X', before: '#111111', after: '#111111' }), emptyStep({ ...(set as Extract<ColorStep, { kind: 'rule' }>), after: (set as Extract<ColorStep, { kind: 'rule' }>).before })], [false, true, true]);

  // A collaborator's change meanwhile (D-140): a step changes only the rule it names, and never over theirs.
  {
    const q = project();
    q.scriptColors = { rules: [R('a', 'time', 'NOC', '#111111')], chars: {} };
    const mine = rulesStep(q.scriptColors.rules, { add: R('m', 'location', 'LES', '#222222') })!;
    applyColorStep(q, mine, 'redo');
    q.scriptColors.rules.push(R('their', 'any', 'BYT', '#333333'));
    eq('Zpět of my rule keeps the rule a collaborator added', [applyColorStep(q, mine, 'undo'), q.scriptColors.rules.map((r) => r.id)], ['applied', ['a', 'their']]);
    eq('Znovu puts mine back where it was', [applyColorStep(q, mine, 'redo'), q.scriptColors.rules.map((r) => r.id)], ['applied', ['a', 'm', 'their']]);
    const recolor = rulesStep(q.scriptColors.rules, { set: 'a', patch: { color: '#444444' } })!;
    applyColorStep(q, recolor, 'redo');
    q.scriptColors.rules[0] = { ...q.scriptColors.rules[0], text: 'VEČER' };
    eq('the same rule changed by a collaborator: Zpět skipped, theirs kept', [applyColorStep(q, recolor, 'undo'), q.scriptColors.rules[0]], ['skipped', R('a', 'time', 'VEČER', '#444444')]);
    const gone = rulesStep(q.scriptColors.rules, { remove: 'their' })!;
    applyColorStep(q, gone, 'redo');
    q.scriptColors.rules.push(R('their', 'any', 'JINÝ', '#333333'));
    eq('a removed rule a collaborator wrote again: Zpět skipped', applyColorStep(q, gone, 'undo'), 'skipped');
    const ch = charStep(q.scriptColors, 'PETR', '#555555')!;
    applyColorStep(q, ch, 'redo');
    q.scriptColors.chars.PETR = '#666666';
    eq('a character’s colour changed by a collaborator: Zpět skipped, theirs kept', [applyColorStep(q, ch, 'undo'), q.scriptColors.chars.PETR], ['skipped', '#666666']);
    eq('force (a colour picked again in an open picker): set whatever is there', [applyColorStep(q, ch, 'redo', true), q.scriptColors.chars.PETR], ['applied', '#555555']);
  }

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
  eq('entries: a rule one item each (its place in o), a character’s colour one item each', [...projectEntries(p).keys()].filter((k) => k.startsWith('hrule/') || k.startsWith('ccol/')), ['hrule/r1', 'hrule/r2', 'ccol/PETR', 'ccol/A/B']);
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
  part.scriptColors!.rules.push(R('new', 'any', 'BYT', '#222222'));
  a.pushData(part);
  eq('partial colours add (a rule too), never delete', [a.read(p).scriptColors!.rules.map((x) => x.id).sort(), Object.keys(a.read(p).scriptColors!.chars).sort()], [['new', 'r1'], ['A/B', 'JANA', 'PETR']]);
  // Two collaborators add a rule each at the same time: both kept (a rule is one item).
  {
    const x = new SyncEngine('inline');
    const y = new SyncEngine('inline');
    Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(a.doc));
    Y.applyUpdate(y.doc, Y.encodeStateAsUpdate(a.doc));
    const px = x.read(project());
    const py = y.read(project());
    px.scriptColors!.rules.push(R('fromX', 'any', 'X', '#111111'));
    py.scriptColors!.rules.push(R('fromY', 'any', 'Y', '#222222'));
    x.pushData(px);
    y.pushData(py);
    Y.applyUpdate(x.doc, Y.encodeStateAsUpdate(y.doc));
    eq('two collaborators’ new rules: both kept', x.read(project()).scriptColors!.rules.map((r) => r.id).sort(), ['fromX', 'fromY', 'new', 'r1']);
  }
  // Known colours: removing the last rule and a colour really removes them.
  const known = a.read(p);
  known.scriptColors = { rules: [], chars: { PETR: '#000000' } };
  a.pushData(known);
  eq('the last rule and a colour removed', [a.doc.getMap('hrule').size, a.read(p).scriptColors], [0, { rules: [], chars: { PETR: '#000000' } }]);
  eq('a document without colours reads as known and empty', new SyncEngine('inline').read(project()).scriptColors, { rules: [], chars: {} });
  // A broken item from a collaborator is dropped by the validation.
  a.doc.getMap<string>('ccol').set('BAD', JSON.stringify({ c: 'red' }));
  eq('a broken colour from a collaborator is dropped', 'BAD' in a.read(p).scriptColors!.chars, false);
}

// ---- character keys in the shared document
{
  const keys = ['A.B', 'KAVÁRNA U ŘEKY', 'x'.repeat(200)];
  const p = project();
  p.scriptColors = { rules: [], chars: Object.fromEntries(keys.map((k) => [k, '#123456'])) };
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('keys with a dot, diacritics and spaces, 200 characters: read back the same', Object.keys(b.read(project()).scriptColors!.chars).sort(), [...keys].sort());
  eq('keys: one Unicode form (a decomposed Š is the same character), never a lone surrogate or past 200', [charKey('S\u030cTE\u030cPA\u0301N') === charKey('ŠTĚPÁN'), cleanScriptColors({ chars: { ['A\uD800']: '#123456', ['x'.repeat(201)]: '#123456', ['S\u030c']: '#123456' } })!.chars], [true, {}]);
  eq('a part of a newer app: kept, matches nothing', [cleanHeadingRule({ id: 'r', field: 'scene-number', text: '1', color: '#111111' })?.field, ruleMatches({ field: 'scene-number', text: 'INT' }, 'INT. BYT')], ['scene-number', false]);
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
