// Treatment and story-bible export of the Beat Board (#268): acts, sequences and beats as prose (the card's
// text, else its first scene's synopsis), the lane filter of the view, the Bible's characters and places, the
// story lines with their colours, the text form and the remembered choices. Pure logic.
import { beatProse, buildTreatment, DEFAULT_TREATMENT, hasContent, proseLead, readTreatmentPrefs, safeColor, treatmentText } from '../src/treatment';
import { addSequence } from '../src/sequences';
import { setEntity, setExtraLine } from '../src/beattags';
import { setCardTypes } from '../src/story';
import { getScenes } from '../src/scenes';
import { Block, BibleEntity, newProject, normalizeProject } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string, synopsis?: string): Block => ({ id, type, text, ...(synopsis ? { synopsis } : {}) });

const p = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN', 'Setkání v kavárně.'), B('a1', 'action', 'Ticho.')]);
p.meta.title = ' Ruiny ';
const board = p.beatBoard;
const [A, Bl] = board.lanes;
const beat = (id: string, start: number, patch: Partial<(typeof board.beats)[number]> = {}) =>
  board.beats.push({ id, title: id.toUpperCase(), text: '', color: '', laneId: A.id, start, length: 2, comments: [], ...patch });
beat('b1', 1, { title: 'Úvod', sceneId: 's1' }); // empty text -> the scene's synopsis
beat('b2', 5, { title: 'Otázka?', text: 'Petr se ptá.' });
beat('note', 6, { text: 'Jen poznámka' });
setCardTypes(board, ['note'], 'note');
beat('b3', 32, { title: 'Útěk', text: 'Utíkají lesem.', laneId: Bl.id });
beat('b4', 50, { title: '', text: 'Bez názvu, jen text.' });
beat('b5', 90, { title: 'Konec', text: '' });
const seq = addSequence(board, board.acts[1].id, 5, 10, 'Les');
const ent = (id: string, kind: BibleEntity['kind'], name: string, extra: Partial<BibleEntity> = {}): BibleEntity => ({ id, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0, ...extra });
p.bible.entities.push(
  ent('petr', 'character', 'Petr', { category: 'Hlavní', description: 'Kapitán.\nUnavený.' }),
  ent('les', 'location', 'Les'),
  ent('nuz', 'prop', 'Nůž'),
);
setEntity(board, 'b2', 'petr', true);
setEntity(board, 'b3', 'petr', true);
setEntity(board, 'b3', 'les', true);
setExtraLine(board, 'b2', Bl.id, true);

const scenes = getScenes(p.blocks, p.sceneLock, board.lanes);
const input = { title: p.meta.title, board, blocks: p.blocks, scenes, entities: p.bible.entities };
const before = JSON.stringify(p);
const t = buildTreatment(input);
eq('the fixture: the sequence was made', !!seq, true);
eq('title trimmed', t.title, 'Ruiny');
eq('every act listed in order', t.acts.map((a) => a.name), board.acts.map((a) => a.name));
eq('beats by act and sequence in story order; Poznámka left out', t.acts.map((a) => a.sequences.map((s) => [s.name, s.beats.map((b) => b.id)])), [
  [[null, ['b1', 'b2']]],
  [['Les', ['b3']], [null, ['b4']]],
  [[null, ['b5']]],
]);
eq('beat count without notes', t.beatCount, 5);
const all = t.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats));
const get = (id: string) => all.find((b) => b.id === id)!;
eq('an empty card takes its scene\'s synopsis; own text wins', [get('b1').synopsis, get('b2').synopsis], ['Setkání v kavárně.', 'Petr se ptá.']);
eq('the colour of the beat = its main line\'s', [get('b1').color, get('b3').color], [A.color, Bl.color]);
eq('prose: „Title. Synopsis“, no second mark, no title = the text alone', [beatProse(get('b1')), beatProse(get('b2')), beatProse(get('b4')), beatProse(get('b5'))], [
  'Úvod. Setkání v kavárně.',
  'Otázka? Petr se ptá.',
  'Bez názvu, jen text.',
  'Konec.',
]);
eq('proseLead: marks kept, a full stop added otherwise, empty stays empty', [proseLead('Konec…'), proseLead('Konec:'), proseLead(' Konec '), proseLead('  ')], ['Konec…', 'Konec:', 'Konec.', '']);
eq('characters: name, category, description, tagged beats (story order)', t.characters, [{ name: 'Petr', category: 'Hlavní', description: 'Kapitán.\nUnavený.', beats: ['Otázka?', 'Útěk'] }]);
eq('places: only locations (no props)', t.places.map((x) => [x.name, x.beats]), [['Les', ['Útěk']]]);
const lineOf = (name: string) => t.lines.find((l) => l.name === name);
eq('lines: every line with its colour; a beat on a further line is listed there too', [lineOf(A.name)?.beats, lineOf(Bl.name)?.beats, lineOf(Bl.name)?.color], [['Úvod', 'Otázka?', 'Bez názvu', 'Konec'], ['Otázka?', 'Útěk'], Bl.color]);
eq('lines in the board\'s order', t.lines.map((l) => l.name), board.lanes.map((l) => l.name));

// The view's lane filter: as in the board's other views, the cards whose main line it is (G4).
const f = buildTreatment({ ...input, laneId: Bl.id });
eq('lane filter: the beats whose main line it is', f.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats.map((b) => b.id))), ['b3']);

// The text.
const txt = treatmentText(t, DEFAULT_TREATMENT);
const has = (s: string) => txt.includes(s);
eq('text: title, acts, sequence, prose', [has('Ruiny – treatment\n================='), has(`${board.acts[0].name.toUpperCase()}\n`), has('[Les]'), has('Úvod. Setkání v kavárně.\n')], [true, true, true, true]);
eq('text: in order', [txt.indexOf('Úvod.') < txt.indexOf('Otázka?'), txt.indexOf('Otázka?') < txt.indexOf('Útěk.'), txt.indexOf('Útěk.') < txt.indexOf('Bez názvu, jen text.')], [true, true, true]);
eq('text: the note card never appears', has('Jen poznámka'), false);
eq('text: bible sections', [has('POSTAVY'), has('Petr (Hlavní)\n  Kapitán.\n  Unavený.\n  Beaty: Otázka?, Útěk'), has('MÍSTA'), has('DĚJOVÉ LINKY'), has(`${Bl.name} (${Bl.color}) – 2 beaty\n  1. Otázka?\n  2. Útěk`)], [true, true, true, true, true]);
const noColor = treatmentText(t, { ...DEFAULT_TREATMENT, colors: false });
eq('text: colours off = no colour codes', [noColor.includes(Bl.color), noColor.includes(`${Bl.name} – 2 beaty`)], [false, true]);
const onlyBible = treatmentText(t, { ...DEFAULT_TREATMENT, beats: false, lines: false });
eq('text: beats off = titled as a story bible', onlyBible.startsWith('Ruiny – bible příběhu\n'), true);
eq('text: beats off = no prose; lines off = no lines section', [onlyBible.includes('Úvod.'), onlyBible.includes('DĚJOVÉ LINKY'), onlyBible.includes('POSTAVY'), onlyBible.includes('MÍSTA')], [false, false, true, true]);
const onlyBeats = treatmentText(t, { ...DEFAULT_TREATMENT, characters: false, places: false, lines: false });
eq('text: only the beats', [onlyBeats.includes('Úvod.'), onlyBeats.includes('POSTAVY'), onlyBeats.includes('MÍSTA')], [true, false, false]);
eq('text ends with one newline', [txt.endsWith('\n'), txt.endsWith('\n\n')], [true, false]);

// Empty board and Bible.
const e = newProject();
const et = buildTreatment({ title: '', board: e.beatBoard, blocks: e.blocks, scenes: [], entities: [] });
const etx = treatmentText(et, DEFAULT_TREATMENT);
eq('empty: titled „Bez názvu“, says the board and the Bible are empty', [et.title, etx.includes('Beat Board je prázdný.'), etx.includes('Bible nemá žádné postavy.'), etx.includes('Bible nemá žádná místa.')], ['Bez názvu', true, true, true]);

eq('the export never changes the project', JSON.stringify(p), before);

// The remembered choices.
eq('prefs: default = PDF, everything on', readTreatmentPrefs(null), { format: 'pdf', ...DEFAULT_TREATMENT });
eq('prefs: broken JSON = defaults', readTreatmentPrefs('{x'), readTreatmentPrefs(null));
eq('prefs: read back, wrong types ignored', readTreatmentPrefs(JSON.stringify({ format: 'txt', beats: false, colors: 'no', places: false })), { format: 'txt', beats: false, characters: true, places: false, lines: true, colors: true });
eq('hasContent: colours alone are nothing', [hasContent({ beats: false, characters: false, places: false, lines: false, colors: true }), hasContent({ ...DEFAULT_TREATMENT, beats: false, characters: false, places: false })], [false, true]);
eq('safeColor: only #rgb / #rrggbb', [safeColor('#3e8ef7'), safeColor(' #abc '), safeColor('red; x'), safeColor('url(x)')], ['#3e8ef7', '#abc', '', '']);

// The view is remembered with the project's local view settings; older values stay valid.
{
  const q = newProject();
  q.beatBoard.view.mode = 'treatment';
  const back = normalizeProject(JSON.parse(JSON.stringify(q)));
  eq('the Treatment view survives saving and loading', back.beatBoard.view.mode, 'treatment');
  const odd = normalizeProject(JSON.parse(JSON.stringify({ ...q, beatBoard: { ...q.beatBoard, view: { mode: 'nonsense', zoom: 0 } } })));
  eq('an unknown view falls back to the timeline', odd.beatBoard.view.mode, 'timeline');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
