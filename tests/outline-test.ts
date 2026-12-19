// Outline export of the Beat Board (#252, D-141): acts, beats in story order, synopses (the card's text,
// else its first scene's synopsis), the script page on which the beat begins, the text form. Pure logic.
import { beatFacts, buildOutline, DEFAULT_OUTLINE, outlineText, readOutlinePrefs, synopsisChunks } from '../src/outline';
import { getScenes } from '../src/scenes';
import { paginate } from '../src/paginate';
import { setCardTypes } from '../src/story';
import { setMoreScenes } from '../src/beatscenes';
import { Block, newProject, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const B = (id: string, type: Block['type'], text: string, synopsis?: string): Block => ({ id, type, text, ...(synopsis ? { synopsis } : {}) });

// Three scenes, the second and third pushed to later pages by long action.
const filler = (n: string) => Array.from({ length: 70 }, (_, i) => B(`${n}${i}`, 'action', `Dlouhá akce ${i} pro posun stránky.`));
const p: Project = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN', 'Setkání v kavárně'),
  ...filler('x'),
  B('s2', 'scene', 'EXT. LES - NOC'),
  ...filler('y'),
  B('s3', 'scene', 'INT. BYT - RÁNO', 'Návrat domů'),
  B('a3', 'action', 'Ticho.'),
]);
p.meta.title = '  Ruiny ';
const board = p.beatBoard;
const lane = board.lanes[0];
const pag = paginate(p.blocks, p.pageSize);
const pageOf = (id: string) => pag.blockPage[p.blocks.findIndex((b) => b.id === id)];
const scenes = getScenes(p.blocks, p.sceneLock, board.lanes);

const beat = (id: string, start: number, patch: Partial<(typeof board.beats)[number]> = {}) =>
  board.beats.push({ id, title: id.toUpperCase(), text: '', color: '', laneId: lane.id, start, length: 2, comments: [], ...patch });
beat('b-late', 40, { text: 'Vlastní text\nna dvou řádcích', sceneId: 's3' });
beat('b-first', 1, { sceneId: 's1' }); // empty text -> the scene's synopsis
beat('b-none', 5); // no scene -> no page
beat('b-multi', 30, { sceneId: 's3' }); // also s2 (earlier in the script) -> its page
setMoreScenes(board, 'b-multi', ['s2']);
beat('b-note', 6, { text: 'Jen poznámka' });
setCardTypes(board, ['b-note'], 'note');
beat('b-act3', 90, { title: '  Konec  ' });
beat('b-gone', 91, { sceneId: 'deleted-scene', text: '' });

const o = buildOutline(p, scenes);
eq('the title is trimmed', o.title, 'Ruiny');
eq('the scenes really lie on different pages (the fixture works)', [pageOf('s1'), pageOf('s2') > 1, pageOf('s3') > pageOf('s2')], [1, true, true]);
eq('every act is listed, in order', o.acts.map((a) => [a.name, a.start, a.end]), board.acts.map((a, i) => [a.name, board.acts.slice(0, i).reduce((s, x) => s + x.length, 0), board.acts.slice(0, i + 1).reduce((s, x) => s + x.length, 0)]));
const ids = o.acts.map((a) => a.sequences.flatMap((s) => s.beats.map((b) => b.id)));
eq('beats grouped by act in story order; note cards left out by default', ids, [['b-first', 'b-none'], ['b-multi', 'b-late'], ['b-act3', 'b-gone']]);
eq('without sequences, beats sit directly under the act (no heading)', o.acts.every((a) => a.sequences.every((s) => s.name === null)), true);
eq('beat count = beats listed', o.beatCount, 6);
eq('page count of the script', o.pageCount, pag.pageCount);
const all = o.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats));
const get = (id: string) => all.find((b) => b.id === id)!;
eq('page and scene of a beat: the page where its scene heading starts', [get('b-first').page, get('b-first').scene], [1, '1']);
eq('a beat with several scenes starts at the earliest one in the script', [get('b-multi').page, get('b-multi').scene], [pageOf('s2'), '2']);
eq('a beat without a scene (or with a deleted one) has no page', [get('b-none').page, get('b-gone').page, get('b-gone').scene], [null, null, '']);
eq('synopsis: the card text first', get('b-late').synopsis, 'Vlastní text\nna dvou řádcích');
eq('synopsis: an empty card takes its scene synopsis', get('b-first').synopsis, 'Setkání v kavárně');
eq('synopsis: empty without text and synopsis', get('b-multi').synopsis, '');
eq('the title is trimmed, the lane named', [get('b-act3').title, get('b-act3').lane], ['Konec', lane.name]);

const withNotes = buildOutline(p, scenes, { notes: true, lanes: false });
eq('notes included on request, in story order', withNotes.acts[0].sequences[0].beats.map((b) => b.id), ['b-first', 'b-none', 'b-note']);
eq('lanes left out on request', withNotes.acts[0].sequences[0].beats[0].lane, '');
eq('defaults: lanes on, notes off', DEFAULT_OUTLINE, { notes: false, lanes: true });

eq('facts: page, scene, lane', beatFacts(get('b-first')), `str. 1 · sc. 1 · ${lane.name}`);
eq('facts: no scene', beatFacts({ ...get('b-none'), lane: '' }), 'bez scény');

// ---- text
const txt = outlineText(o);
const lines = txt.split('\n');
eq('text: title line and underline', lines.slice(0, 2), ['Ruiny – osnova', '='.repeat('Ruiny – osnova'.length)]);
eq('text: act headings in order', lines.filter((l) => /^AKT /.test(l)).map((l) => l.replace(/ \(.*$/, '')), board.acts.map((a) => a.name.toUpperCase()));
eq('text: beat line with its page', lines.includes(`  • B-FIRST (str. 1 · sc. 1 · ${lane.name})`), true);
eq('text: multi-line synopsis indented under the beat', txt.includes(`  • B-LATE (str. ${pageOf('s3')} · sc. 3 · ${lane.name})\n    Vlastní text\n    na dvou řádcích\n`), true);
eq('text: beats come in story order', txt.indexOf('B-FIRST') < txt.indexOf('B-NONE') && txt.indexOf('B-NONE') < txt.indexOf('B-MULTI') && txt.indexOf('B-MULTI') < txt.indexOf('B-LATE'), true);
eq('text: ends with one newline', txt.endsWith('\n') && !txt.endsWith('\n\n'), true);
eq('text: the note card is not there by default', txt.includes('B-NOTE'), false);

// A sequence (once the data model has them, #253) gets a heading with its beats indented under it.
const seq = { ...o, acts: [{ ...o.acts[0], sequences: [{ name: 'Útěk', beats: o.acts[0].sequences[0].beats.slice(0, 1) }] }] };
eq('text: sequence heading and indented beats', outlineText(seq).includes(`  SEKVENCE: Útěk\n\n    • B-FIRST (str. 1 · sc. 1 · ${lane.name})\n      Setkání v kavárně\n`), true);

// Empty board and empty script.
const empty = newProject();
const eo = buildOutline(empty, getScenes(empty.blocks));
eq('empty board: no beats, acts listed without beats', [eo.beatCount, eo.acts.every((a) => !a.sequences.length)], [0, true]);
eq('empty board: said in the text', outlineText(eo).includes('Beat Board je prázdný.'), true);
eq('empty script: 0 pages', eo.pageCount, 0);

// The export never changes the project.
const before = JSON.stringify(p);
buildOutline(p, scenes, { notes: true, lanes: true });
outlineText(o);
eq('building the outline leaves the project unchanged', JSON.stringify(p), before);

// ---- synopsis pieces for the PDF (a piece never splits across pages)
eq('chunks: paragraphs', synopsisChunks('Jedna.\n\nDvě.\n  \nTři.'), ['Jedna.', 'Dvě.', 'Tři.']);
const long = Array.from({ length: 50 }, (_, i) => `slovo${i}`).join(' ');
const parts = synopsisChunks(long, 60);
eq('chunks: a long paragraph is cut at spaces, nothing lost', [parts.every((x) => x.length <= 60), parts.join(' ')], [true, long]);
eq('chunks: a word longer than the limit is cut hard', synopsisChunks('a'.repeat(25), 10), ['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
eq('chunks: empty text = none', synopsisChunks('   '), []);

// ---- the dialog's remembered choices (survive a restart)
eq('prefs: nothing stored = defaults', readOutlinePrefs(null), { format: 'pdf', lanes: true, notes: false });
eq('prefs: stored choices come back', readOutlinePrefs(JSON.stringify({ format: 'txt', lanes: false, notes: true })), { format: 'txt', lanes: false, notes: true });
eq('prefs: malformed JSON = defaults', readOutlinePrefs('{oops'), { format: 'pdf', lanes: true, notes: false });
eq('prefs: wrong types fall back per field', readOutlinePrefs(JSON.stringify({ format: 'docx', lanes: 'ano', notes: true })), { format: 'pdf', lanes: true, notes: true });
eq('prefs: not an object = defaults', [readOutlinePrefs('null'), readOutlinePrefs('7')], [{ format: 'pdf', lanes: true, notes: false }, { format: 'pdf', lanes: true, notes: false }]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
