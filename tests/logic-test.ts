import { parseFountain, toFountain } from '../src/fountain';
import { paginate } from '../src/paginate';
import { getScenes, moveScene, characterStats, deleteScene, sceneLabels, lockScenes } from '../src/scenes';
import { applyEdit, blockRevision } from '../src/revisions';
import { nextRevision } from '../src/revpalette';
import { suggestions } from '../src/autocomplete';
import { sampleBlocks } from '../src/sample';
import { emptyMeta, normalizeProject } from '../src/types';
import { teamReport } from '../src/report';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const src = `Title: Ukázka
Credit: Scénář
Author: Jan Novák
Contact:
    jan@example.com
    +420 123

INT. KAVÁRNA - DEN

= Petr čeká.

Petr sedí u okna.
Míchá kávu.

PETR
(pro sebe)
Ještě pět minut.
Pak jdu.

@McCLANE
Yippee.

STŘIH NA:

.SNOVÁ SEKVENCE

> ROZETMÍVÁNÍ

!BUM!
`;
const p = parseFountain(src);
eq('meta title', p.meta.title, 'Ukázka');
eq('meta contact', p.meta.contact, 'jan@example.com\n+420 123');
eq('types', p.blocks.map((b) => b.type), ['scene', 'action', 'character', 'parenthetical', 'dialogue', 'character', 'dialogue', 'transition', 'scene', 'transition', 'action']);
eq('synopsis', p.blocks[0].synopsis, 'Petr čeká.');
eq('multiline action', p.blocks[1].text, 'Petr sedí u okna.\nMíchá kávu.');
eq('multiline dialogue', p.blocks[4].text, 'Ještě pět minut.\nPak jdu.');
eq('forced char', p.blocks[5].text, 'McCLANE');

const meta = { ...emptyMeta(), title: 'Ukázka', author: 'Jan Novák', contact: 'jan@example.com\n+420 123' };
const out = toFountain(meta, p.blocks);
const p2 = parseFountain(out);
eq('roundtrip types', p2.blocks.map((b) => [b.type, b.text, b.synopsis ?? null]), p.blocks.map((b) => [b.type, b.type === 'character' || b.type === 'scene' || b.type === 'transition' ? b.text.toUpperCase() : b.text, b.synopsis ?? null]));
eq('roundtrip meta', [p2.meta.title, p2.meta.author, p2.meta.contact], ['Ukázka', 'Jan Novák', 'jan@example.com\n+420 123']);

const sample = sampleBlocks();
const sp = toFountain(emptyMeta(), sample);
eq('sample roundtrip', parseFountain(sp).blocks.map((b) => b.type), sample.map((b) => b.type));

// pagination
const many = Array.from({ length: 200 }, (_, i) => ({ id: String(i), type: 'action' as const, text: 'x'.repeat(70) }));
const pg = paginate(many, 'letter');
// each action = 2 lines + 1 blank -> 54 lines: first 2 + 17*3 = 53, so 18 per page
eq('page count letter', pg.pageCount, Math.ceil(200 / 18));
eq('first break index', [...pg.breaks.keys()][0], 18);
eq('pad', pg.breaks.get(18)!.pad, 1);

// keep character with dialogue
const kb = [
  ...Array.from({ length: 26 }, (_, i) => ({ id: 'a' + i, type: 'action' as const, text: 'x' })),
  { id: 'c', type: 'character' as const, text: 'PETR' },
  { id: 'd', type: 'dialogue' as const, text: 'y '.repeat(40) },
];
// 26 actions = 1 + 25*2 = 51 lines; character needs 1+1+3 = 5 -> break before character
const kp = paginate(kb, 'letter');
eq('keep char+dialogue', kp.breaks.has(26), true);

// scenes
const sc = getScenes(sample);
eq('scene count', sc.length, 2);
eq('scene chars', sc[0].characters, ['PETR', 'JANA']);
const moved = moveScene(sample, 1, 0);
eq('move scene', getScenes(moved).map((s) => s.heading), ['EXT. NÁBŘEŽÍ - NOC', 'INT. KAVÁRNA U MOSTU - DEN']);
eq('stats', characterStats(sample).map((s) => [s.name, s.cues]), [['PETR', 3], ['JANA', 2]]);

// autocomplete
const others = sample.map((b) => ({ type: b.type, text: b.text }));
eq('ac prefixes', suggestions('scene', 'e', others).items, ['EXT. ']);
eq('ac locations', suggestions('scene', 'int. ', others).items, ['INT. KAVÁRNA U MOSTU - ', 'INT. NÁBŘEŽÍ - ']);
eq('ac locations filter', suggestions('scene', 'INT. K', others).items, ['INT. KAVÁRNA U MOSTU - ']);
eq('ac times', suggestions('scene', 'INT. SKLEP - ', others).items, ['INT. SKLEP - DEN', 'INT. SKLEP - NOC', 'INT. SKLEP - RÁNO', 'INT. SKLEP - VEČER', 'INT. SKLEP - KONTINUÁLNÍ']);
eq('ac times prefix', suggestions('scene', 'INT. SKLEP - N', others).items, ['INT. SKLEP - NOC']);
eq('ac character', suggestions('character', 'j', others).items, ['JANA']);
eq('ac character exact', suggestions('character', 'Petr', others), { items: [], exact: true });
// #518: the Bible's characters (its own and, in an episode, the season's – D-180) are offered before they first
// speak, after the script's names, each once; their aliases too; written as cues are (capitals, no extension).
eq('#518 ac Bible character not yet in the script', suggestions('character', 'e', others, ['Eva']).items, ['EVA']);
eq('#518 ac script names first, then the Bible\'s, each once', suggestions('character', '', others, ['Olga', 'Petr', 'Jana (V.O.)', 'Petřík']).items, ['PETR', 'JANA', 'OLGA', 'PETŘÍK']);
eq('#518 ac a Bible name typed whole: exact', suggestions('character', 'olga', others, ['Olga']), { items: [], exact: true });
eq('#518 ac no Bible names: as before', suggestions('character', 'o', others).items, []);
eq('#518 ac Bible names only for cues', suggestions('transition', 'E', others, ['Eva']).items.includes('EVA'), false);

// game prefixes
eq('ac prefixes empty', suggestions('scene', '', others).items, ['INT. ', 'EXT. ', 'INT./EXT. ', 'GAMEPLAY. ', 'CINEMATIC. ']);
eq('ac prefix G', suggestions('scene', 'g', others).items, ['GAMEPLAY. ']);
eq('ac gameplay locations', suggestions('scene', 'gameplay. ', others).items, ['GAMEPLAY. KAVÁRNA U MOSTU - ', 'GAMEPLAY. NÁBŘEŽÍ - ']);
const game = parseFountain('GAMEPLAY. LES - DEN\n\nHráč prochází lesem.\n\nCINEMATIC. HRAD - NOC\n\n.GAMEPLAY. JESKYNĚ\n');
eq('parse game headings', game.blocks.map((b) => [b.type, b.text]), [['scene', 'GAMEPLAY. LES - DEN'], ['action', 'Hráč prochází lesem.'], ['scene', 'CINEMATIC. HRAD - NOC'], ['scene', 'GAMEPLAY. JESKYNĚ']]);
const gameOut = toFountain(emptyMeta(), game.blocks);
eq('export forces game headings', gameOut.split('\n').filter((l) => /GAMEPLAY|CINEMATIC/.test(l)), ['.GAMEPLAY. LES - DEN', '.CINEMATIC. HRAD - NOC', '.GAMEPLAY. JESKYNĚ']);
eq('game roundtrip', parseFountain(gameOut).blocks.map((b) => b.text), game.blocks.map((b) => b.text));
eq('game scene parts', getScenes(game.blocks).map((s) => [s.location, s.time]), [['LES', 'DEN'], ['HRAD', 'NOC'], ['JESKYNĚ', '']]);

// delete scene
const del = deleteScene(sample, 0);
eq('delete scene', getScenes(del).map((s) => s.heading), ['EXT. NÁBŘEŽÍ - NOC']);
eq('delete scene blocks', del.length, sample.length - getScenes(sample)[0].end);

// project model: old files (without board / notes) still load
const old = normalizeProject({ format: 'aidraft', version: 1, meta: { title: 'X' }, blocks: [{ id: 'b1', type: 'scene', text: 'INT. A - DEN' }] });
// One list of lines (D-132): the Beat Board's three, then the script's C, D, Motiv, Flashback (A and B joined).
eq('old project board', [old.beatBoard.beats.length, old.beatBoard.acts.length, old.beatBoard.lanes.map((l) => [l.id, l.aka ?? []]), old.beatBoard.view.mode], [0, 3, [['lane1', ['a']], ['lane2', ['b']], ['lane3', []], ['c', []], ['d', []], ['e', []], ['f', []]], 'timeline']);
eq('old project tags', old.noteTags.map((t) => t.name), ['Dialog', 'Struktura', 'Postava', 'Gameplay', 'Otázka', 'Opravit']);
eq('old project notes', old.notes, []);
const withBoard = normalizeProject({
  blocks: [{ id: 'b1', type: 'scene', text: 'INT. A - DEN' }],
  beatBoard: {
    beats: [
      { id: 'x', kind: 'plot', title: 'Hook', x: 10, y: 20 },
      { id: 'y', kind: 'bogus' },
      { id: 'z', kind: 'act', title: 'AKT 1' },
    ],
    links: [{ id: 'l1', from: 'x', to: 'z' }, { id: 'l2', from: 'x', to: 'y' }],
    view: { x: 1, y: 2, zoom: 9 },
  },
  notes: [{ id: 'n1', blockId: 'b1', start: 0, end: 3, quote: 'INT', tag: 'tfix', text: 'fix', replies: [{ author: 'A', text: 'ok' }] }, { id: 'bad' }],
});
eq('old board converted: act banner -> act', withBoard.beatBoard.acts.map((a) => [a.id, a.name, a.length]), [['z', 'AKT 1', 100]]);
eq('old board converted: beats in lanes (unknown kind -> notes)', withBoard.beatBoard.beats.map((b) => [b.id, b.title, b.laneId, b.color]), [['y', '', 'lane-note', ''], ['x', 'Hook', 'lane-plot', '']]);
eq('old board view reset', withBoard.beatBoard.view, { mode: 'timeline', zoom: 0 });
eq('notes normalized', withBoard.notes.map((n) => [n.id, n.resolved, n.replies.length]), [['n1', false, 1]]);

// team report
const rp = normalizeProject({
  meta: { title: 'Hra' },
  blocks: [{ id: 's1', type: 'scene', text: 'GAMEPLAY. LES - DEN' }, { id: 'a1', type: 'action', text: 'Hráč běží.' }],
  beatBoard: {
    beats: [
      { id: 'act', kind: 'act', title: 'AKT 1', x: 0, y: 0 },
      { id: 'p', kind: 'plot', title: 'Útěk', text: 'Hráč utíká', x: 0, y: 100, sceneId: 's1', comments: [{ author: 'Eva', text: 'Víc napětí', created: '2026-11-16T10:00:00Z' }] },
    ],
    links: [{ id: 'l', from: 'act', to: 'p', label: 'začíná' }],
  },
  notes: [{ id: 'n', blockId: 'a1', start: 0, end: 5, quote: 'Hráč', tag: 'tgameplay', text: 'Přidat QTE', author: 'Jan', draft: 'Verze 2' }],
});
const report = teamReport(rp, getScenes(rp.blocks), new Map([['s1', 0], ['a1', 1]]));
eq('report act', report.includes('### AKT 1 _(0–100 min)_'), true);
eq('report beat', report.includes('- **Útěk** [Děj, 0 min] _(scéna 1: GAMEPLAY. LES - DEN)_ – Hráč utíká'), true);
eq('report comment', report.includes('💬 **Eva**'), true);
eq('report note', report.includes('🚩 **[Gameplay]** Scéna 1: „Hráč“'), true);
eq('report note text', report.includes('Přidat QTE — Jan'), true);
eq('report: no open conflicts -> no conflict section (#45)', report.includes('konflikty sloučení'), false);
// #45: open merge conflicts in the team report – place, both versions; resolved ones and image data left out.
{
  const cp = normalizeProject(JSON.parse(JSON.stringify(rp)));
  cp.mergeConflicts = [
    { id: 'mc1', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Hráč běží.', other: 'Hráč\nutíká.', at: '2026-12-01T10:00:00Z', by: 'Eva' },
    { id: 'mc2', state: 'resolved', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Vyřešeno.', other: 'Jinak.' },
    { id: 'mc3', state: 'open', kind: 'value', place: { col: 'f', item: 'meta', field: 'title' }, kept: '"Hra"', other: '"Hra 2"' },
    { id: 'mc4', state: 'open', kind: 'image', place: { col: 'beats', item: 'p', field: 'image' }, kept: 'data:image/png;base64,AAAA', other: 'data:image/png;base64,BBBB' },
    { id: 'mc5', state: 'open', kind: 'copy', copy: { file: 'Hra (konflikt).aidraft.json', src: 'drive' } },
    { id: 'mc6', state: 'gone' },
  ];
  const r = teamReport(cp, getScenes(cp.blocks), new Map([['s1', 0], ['a1', 1]]));
  const sec = r.slice(r.indexOf('## Otevřené konflikty'));
  eq('#45 report: the section with the open ones only', [sec.startsWith('## Otevřené konflikty sloučení (4)'), sec.includes('Vyřešeno'), sec.includes('Jinak')], [true, false, false]);
  eq('#45 report: a text conflict – where, who, both versions on one line', [sec.includes('- ⚠️ **Scéna 1 · Akce** _(Eva, '), sec.includes('  - Ponecháno: „Hráč běží.“'), sec.includes('  - Druhá verze: „Hráč utíká.“')], [true, true, true]);
  eq('#45 report: a value shown as text, an image only named (no data), a copy only its name', [sec.includes('„Hra 2“'), sec.includes('base64'), sec.includes('(obrázek)'), sec.includes('Konfliktní kopie projektu „Hra (konflikt).aidraft.json“')], [true, false, true, true]);
  eq('#45 report: a copy without versions (none „nezachováno“)', sec.includes('nezachováno'), false);
  // G4: long text cut at 300 characters (an emoji never in half), a version not kept, a data: URL in a text record.
  const long = '😀'.repeat(301);
  cp.mergeConflicts = [
    { id: 'mc7', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: long, other: 'data:image/png;base64,CCCC' },
    { id: 'mc8', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, other: '' },
  ];
  const r2 = teamReport(cp, getScenes(cp.blocks), new Map([['s1', 0], ['a1', 1]]));
  eq('#45 report: cut at 300 characters, data: URL only named, not kept, empty', [r2.includes(`  - Ponecháno: „${'😀'.repeat(300)}…“`), r2.includes('CCCC'), r2.includes('  - Druhá verze: _(obrázek)_'), r2.includes('  - Ponecháno: _(nezachováno)_'), r2.includes('  - Druhá verze: _(prázdné)_')], [true, false, true, true, true]);
  // Only resolved ones -> no section.
  cp.mergeConflicts = [{ id: 'mc2', state: 'resolved', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'A', other: 'B' }];
  eq('#45 report: only resolved conflicts -> no section', teamReport(cp, getScenes(cp.blocks), new Map()).includes('konflikty sloučení'), false);
}

// revisions
{
  let br = applyEdit(undefined, 'Petr sedí u okna.', 'Petr sedí doma u okna.', 'B');
  eq('rev insert', br, { m: [[10, 15, 'B']] });
  br = applyEdit(br, 'Petr sedí doma u okna.', 'Jan Petr sedí doma u okna.', null);
  eq('rev shift (mode off)', br, { m: [[14, 19, 'B']] });
  br = applyEdit(br, 'Jan Petr sedí doma u okna.', 'Jan Petr sedí dole u okna.', 'Y');
  eq('rev overwrite inside mark', br, { m: [[14, 16, 'B'], [16, 18, 'Y'], [18, 19, 'B']] });
  eq('rev deletion flags line', applyEdit(undefined, 'abc def', 'abc', 'B'), { m: [], l: 'B' });
  eq('rev typing into own mark merges', applyEdit({ m: [[0, 3, 'B']] }, 'abc', 'abcd', 'B'), { m: [[0, 4, 'B']] });
  eq('rev mode off insert stays plain', applyEdit({ m: [[0, 3, 'B']] }, 'abc', 'aXbc', null), { m: [[0, 1, 'B'], [2, 4, 'B']] });
  eq('rev no-op', applyEdit(undefined, 'x', 'x', 'B'), undefined);
  eq('blockRevision latest', blockRevision({ m: [[0, 1, 'B'], [2, 3, 'Y']] }, new Map([['B', 0], ['Y', 1]])), 'Y');
  // The industry order (D-169): White → Blue → Pink …, the tenth revision White 2.
  const r1 = nextRevision({ list: [] });
  const r2 = nextRevision({ list: [r1] });
  eq('revision colours', [r1.name, r2.name, nextRevision({ list: Array(8).fill(r1) }).name], ['Modrá', 'Růžová', 'Bílá 2']);
}

// script lock
{
  const mk = (ids: string[]) => ids.map((id) => ({ id, type: 'scene' as const, text: `INT. ${id} - DEN` }));
  const b = mk(['a', 'b', 'c']);
  eq('labels unlocked', [...sceneLabels(b).values()], ['1', '2', '3']);
  const lock = lockScenes(b, { locked: false, numbers: {} });
  eq('lock freezes', lock.numbers, { a: '1', b: '2', c: '3' });
  const after = mk(['x0', 'a', 'x1', 'x2', 'b', 'c', 'x3']);
  eq('labels locked inserts', [...sceneLabels(after, lock).values()], ['A1', '1', '1A', '1B', '2', '3', '3A']);
  const deleted = mk(['a', 'c', 'y']);
  eq('deleted numbers not reused', [...sceneLabels(deleted, lock).values()], ['1', '3', '3A']);
  const relock = lockScenes(after, lock);
  eq('relock keeps letters', [...sceneLabels([...mk(['x0', 'a', 'x1', 'n', 'x2']), ...mk(['b'])], relock).values()], ['A1', '1', '1A', '1C', '1B', '2']);
  eq('scene info label', getScenes(after, lock).map((s) => s.label), ['A1', '1', '1A', '1B', '2', '3', '3A']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
