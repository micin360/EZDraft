// Sides (#274, D-146): a character's scenes (cues and Bible links), the choice with hand-made exceptions,
// the pages of the chosen scenes and the blocks crossed out on them, the remembered choice. Pure logic.
import { EMPTY_PICK, pageRanges, pickedScenes, readSidesPrefs, SIDES_REMEMBERED, sidesCharacters, sidesLabel, sidesLayout, toggleCharacter, toggleScene, writeSidesPrefs } from '../src/sides';
import { getScenes } from '../src/scenes';
import { paginate } from '../src/paginate';
import { link, newEntity } from '../src/bible';
import { Block, emptyBible } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const filler = (n: string, count: number) => Array.from({ length: count }, (_, i) => B(`${n}${i}`, 'action', `Dlouhá akce ${i} pro posun stránky.`));

// s1 (page 1, Petr speaks), s2 (Jana speaks, Petr silent – linked in the Bible), s3 (Jana only), s4 (Petr (V.O.)).
const blocks: Block[] = [
  B('t0', 'action', 'Text před první scénou.'),
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Ahoj.'),
  ...filler('x', 60),
  B('s2', 'scene', 'EXT. LES - NOC'),
  B('c2', 'character', 'JANA'),
  B('d2', 'dialogue', 'Kde je?'),
  ...filler('y', 60),
  B('s3', 'scene', 'INT. BYT - RÁNO'),
  B('c3', 'character', 'JANA'),
  B('d3', 'dialogue', 'Sama.'),
  ...filler('z', 60),
  B('s4', 'scene', 'INT. AUTO - NOC'),
  B('c4', 'character', 'PETR (V.O.)'),
  B('d4', 'dialogue', 'Jedu.'),
];
const scenes = getScenes(blocks);
const bible = emptyBible();
const petr = newEntity('character', 'Petr', { aliases: ['PETR'] });
bible.entities.push(petr, newEntity('character', 'Bez scén'));
link(bible, 's2', petr.id);

const chars = sidesCharacters(scenes, bible);
eq('characters: Bible names with scenes (cues and links), unknown cues; none without a scene; alphabetical', chars.map((c) => c.name), ['JANA', 'Petr']);
const P = chars.find((c) => c.name === 'Petr')!;
const J = chars.find((c) => c.name === 'JANA')!;
eq('Petr: speaks in s1 and s4 (V.O. is the same character), silent in s2 by the Bible link', P.sceneIds, ['s1', 's2', 's4']);
eq('Jana (cue only, not in the Bible): her scenes', J.sceneIds, ['s2', 's3']);
eq('the remembered key is the comparison form of the name', [P.key, J.key], ['PETR', 'JANA']);
const aliased = emptyBible();
aliased.entities.push(newEntity('character', 'Petr Novák', { aliases: ['PETR'] }));
eq('a Bible character with an alias different from its name: the cue is not a second character', sidesCharacters(scenes, aliased).map((c) => [c.name, c.sceneIds]), [['JANA', ['s2', 's3']], ['Petr Novák', ['s1', 's4']]]);
eq('no Bible: cues only (Petr without the silent s2)', sidesCharacters(scenes, emptyBible()).find((c) => c.key === 'PETR')?.sceneIds, ['s1', 's4']);

// Two Bible entries with the same name (G4): one character with the scenes of both.
const dup = emptyBible();
const j1 = newEntity('character', 'Jana');
const j2 = newEntity('character', 'JANA');
dup.entities.push(j1, j2);
link(dup, 's4', j2.id);
eq('duplicate Bible entries: merged, scenes of both in script order', sidesCharacters(scenes, dup).filter((c) => c.key === 'JANA').map((c) => c.sceneIds), [['s2', 's3', 's4']]);
const nameless = emptyBible();
nameless.entities.push(newEntity('character', '', { aliases: ['PETR'] }));
eq('a Bible entry without a name goes by its alias (its cues are not lost)', sidesCharacters(scenes, nameless).find((c) => c.key === 'PETR')?.sceneIds, ['s1', 's4']);

// The choice.
let pick = toggleCharacter(EMPTY_PICK, chars, 'PETR', true);
eq('a character chosen: its scenes in script order', pickedScenes(pick, chars, scenes), ['s1', 's2', 's4']);
pick = toggleScene(pick, chars, 's2', false);
eq('a scene of the character unchecked by hand', [pickedScenes(pick, chars, scenes), pick.removed], [['s1', 's4'], ['s2']]);
pick = toggleScene(pick, chars, 's3', true);
eq('another scene checked by hand', [pickedScenes(pick, chars, scenes), pick.added], [['s1', 's3', 's4'], ['s3']]);
eq('header: the characters, then the scenes added by hand', sidesLabel(pick, chars, scenes), 'SIDES – PETR · sc. 3');
const both = toggleCharacter(pick, chars, 'JANA', true);
eq('the second character: its scenes follow, its hand-made exceptions are dropped (s2 back, s3 no longer extra)', [pickedScenes(both, chars, scenes), both.added, both.removed], [['s1', 's2', 's3', 's4'], [], []]);
eq('header with two characters', sidesLabel(both, chars, scenes), 'SIDES – PETR, JANA');
const off = toggleCharacter(both, chars, 'PETR', false);
eq('a character unchecked: only the other one’s scenes stay', pickedScenes(off, chars, scenes), ['s2', 's3']);
// Two characters sharing a scene (s2: Petr and Jana), removed by hand (G4).
let shared = toggleScene(toggleCharacter(toggleCharacter(EMPTY_PICK, chars, 'PETR', true), chars, 'JANA', true), chars, 's2', false);
shared = toggleCharacter(shared, chars, 'PETR', false);
eq('unchecking one of two characters keeps a shared scene removed by hand', pickedScenes(shared, chars, scenes), ['s3']);
eq('checking a character again brings all its scenes back', pickedScenes(toggleCharacter(shared, chars, 'PETR', true), chars, scenes), ['s1', 's2', 's3', 's4']);
eq('scenes only by hand: header with scene numbers', sidesLabel(toggleScene(toggleScene(EMPTY_PICK, chars, 's3', true), chars, 's1', true), chars, scenes), 'SIDES – sc. 1, 3');
eq('nothing chosen: no scenes', pickedScenes(EMPTY_PICK, chars, scenes), []);
eq('a remembered scene no longer in the script is ignored', pickedScenes({ characters: [], added: ['gone', 's4'], removed: [] }, chars, scenes), ['s4']);
eq('a toggle never changes the old choice (a new value)', EMPTY_PICK, { characters: [], added: [], removed: [] });

// Pages and the crossed-out blocks.
const pag = paginate(blocks, 'a4');
const pageOf = (id: string) => pag.blockPage[blocks.findIndex((b) => b.id === id)];
const first = (id: string) => pageOf(id);
const layoutS3 = sidesLayout(blocks, pag, new Set(['s3']));
const lastOf = (prefix: string) => pag.blockPage[blocks.map((b) => b.id).lastIndexOf(blocks.filter((b) => b.id.startsWith(prefix)).pop()!.id)];
eq('a scene over several pages: from its heading’s page to the page of its last block', layoutS3.pages, Array.from({ length: lastOf('z') - first('s3') + 1 }, (_, i) => first('s3') + i));
eq('the pages have the script’s own numbers (not 1, 2, …)', layoutS3.pages[0] > 1, true);
const idx = (id: string) => blocks.findIndex((b) => b.id === id);
eq('blocks of the other scenes are crossed out, the chosen scene’s are not', [layoutS3.out.has(idx('y59')), layoutS3.out.has(idx('s4')), layoutS3.out.has(idx('s3')), layoutS3.out.has(idx('z0'))], [true, true, false, false]);
const layoutS1 = sidesLayout(blocks, pag, new Set(['s1']));
eq('text before the first scene is crossed out', layoutS1.out.has(0), true);
eq('scene 1 starts on page 1', layoutS1.pages[0], 1);
eq('nothing chosen: no pages, everything crossed out', [sidesLayout(blocks, pag, new Set()).pages, sidesLayout(blocks, pag, new Set()).out.size], [[], blocks.length]);
const last = sidesLayout(blocks, pag, new Set(['s4']));
eq('the last scene: up to the last page', last.pages[last.pages.length - 1], pag.pageCount);
// A scene ending exactly at the bottom of a page: the next scene's fresh page is not its page.
const edge: Block[] = [B('e1', 'scene', 'INT. A - DEN'), ...filler('f', 200), B('e2', 'scene', 'INT. B - DEN'), B('e2a', 'action', 'Konec.')];
const ep = paginate(edge, 'a4');
const e2 = edge.findIndex((b) => b.id === 'e2');
const fresh = [...ep.breaks.keys()].find((k) => k < e2 && edge[k].type === 'action')!;
const cut = edge.slice(0, fresh).concat(B('n2', 'scene', 'INT. C - DEN'), B('n2a', 'action', 'Dál.'));
const cp = paginate(cut, 'a4');
eq('(setup) the next scene opens a fresh page', cp.breaks.has(fresh), true);
eq('a scene ending at the bottom of a page: not the next page', sidesLayout(cut, cp, new Set(['e1'])).pages, Array.from({ length: cp.blockPage[fresh] - 1 }, (_, i) => i + 1));
// The last block longer than a page: only the pages the PDF has (its own page).
const tail: Block[] = [B('t1', 'scene', 'INT. A - DEN'), B('tl', 'action', Array.from({ length: 130 }, (_, i) => `Řádek ${i}`).join('\n'))];
const tp = paginate(tail, 'a4');
eq('the script’s last block over several pages (#298: broken across them): every page it is on', sidesLayout(tail, tp, new Set(['t1'])).pages, Array.from({ length: tp.pageCount }, (_, i) => i + 1));
eq('(setup) the long block runs past its own page', tp.pageCount > tp.blockPage[1], true);
// A block longer than a page fills the pages after its own.
const long: Block[] = [B('a', 'scene', 'INT. A - DEN'), B('al', 'action', Array.from({ length: 130 }, (_, i) => `Řádek ${i}`).join('\n')), B('b', 'scene', 'INT. B - DEN'), B('bt', 'action', 'Konec.')];
const lp = paginate(long, 'a4');
eq('a block longer than a page: its overflow pages belong to its scene', sidesLayout(long, lp, new Set(['a'])).pages, Array.from({ length: lp.blockPage[2] - 1 + (lp.breaks.has(2) ? 0 : 1) }, (_, i) => i + 1));

eq('page ranges', [pageRanges([3, 4, 7, 9, 10, 11]), pageRanges([5]), pageRanges([])], ['3–4, 7, 9–11', '5', '']);

// The remembered choice (per project, on this device).
const prefs = { ...pick, sceneNumbers: false, revisions: true, colors: true };
let raw = writeSidesPrefs(null, 'local:a', prefs);
eq('remembered per project', readSidesPrefs(raw, 'local:a'), prefs);
eq('another project: defaults (scene numbers and revisions on, nothing chosen)', readSidesPrefs(raw, 'drive:b'), { characters: [], added: [], removed: [], sceneNumbers: true, revisions: true, colors: false });
eq('unreadable or foreign data: defaults', [readSidesPrefs('{', 'local:a').characters, readSidesPrefs('{"local:a":{"characters":[1,"X"],"sceneNumbers":"y"}}', 'local:a')], [[], { characters: ['X'], added: [], removed: [], sceneNumbers: true, revisions: true, colors: false }]);
for (let i = 0; i < SIDES_REMEMBERED + 5; i++) raw = writeSidesPrefs(raw, `p${i}`, prefs);
const kept = Object.keys(JSON.parse(raw));
eq('at most SIDES_REMEMBERED projects, the oldest forgotten first', [kept.length, kept.includes('local:a'), kept[kept.length - 1]], [SIDES_REMEMBERED, false, `p${SIDES_REMEMBERED + 4}`]);
raw = writeSidesPrefs(raw, 'p6', { ...prefs, sceneNumbers: true });
eq('saving again makes it the most recent', Object.keys(JSON.parse(raw)).pop(), 'p6');

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
