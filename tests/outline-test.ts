// Outline export of the Beat Board (#252, D-141): acts, beats in story order, synopses (the card's text,
// else its first scene's synopsis), the script page on which the beat begins, the text form. Pure logic.
import { beatFacts, buildOutline, DEFAULT_OUTLINE, outlineTags, outlineText, readOutlinePrefs, synopsisChunks } from '../src/outline';
import { setEntity, setExtraLine, setRole, setValue } from '../src/beattags';
import { removeLane } from '../src/story';
import { getScenes } from '../src/scenes';
import { paginate } from '../src/paginate';
import { lockPages } from '../src/pagelock';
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
eq('synopsis: an empty card takes the first of its scenes (in script order) that has one', get('b-multi').synopsis, 'Návrat domů');
eq('the title is trimmed, the lane named', [get('b-act3').title, get('b-act3').lane], ['Konec', lane.name]);

const withNotes = buildOutline(p, scenes, { notes: true, lanes: false, tags: true });
eq('notes included on request, in story order', withNotes.acts[0].sequences[0].beats.map((b) => b.id), ['b-first', 'b-none', 'b-note']);
eq('lanes left out on request', withNotes.acts[0].sequences[0].beats[0].lane, '');
eq('defaults: lanes on, notes off, tags on (#259)', DEFAULT_OUTLINE, { notes: false, lanes: true, tags: true });

eq('facts: page, scene, lane', beatFacts(get('b-first')), `str. 1 · sc. 1 · ${lane.name}`);
eq('facts: no scene', beatFacts({ ...get('b-none'), lane: '' }), 'bez scény');

// ---- text
const txt = outlineText(o);
const lines = txt.split('\n');
eq('text: title line and underline', lines.slice(0, 2), ['Ruiny – osnova', '='.repeat('Ruiny – osnova'.length)]);
eq('text: act headings in order', lines.filter((l) => /^AKT /.test(l)).map((l) => l.replace(/ \(.*$/, '')), board.acts.map((a) => a.name.toUpperCase()));
eq('text: beat line with its page', lines.includes(`  • B-FIRST (str. 1 · sc. 1 · ${lane.name})`), true);
eq('text: a card with several scenes (s2 has no synopsis, s3 has)', txt.includes(`  • B-MULTI (str. ${pageOf('s2')} · sc. 2 · ${lane.name})\n    Návrat domů\n`), true);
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
buildOutline(p, scenes, { notes: true, lanes: true, tags: true });
outlineText(o);
eq('building the outline leaves the project unchanged', JSON.stringify(p), before);

// ---- #259: the tags of a card – one line under its facts, on by default, off on request
{
  const t = newProject([B('t1', 'scene', 'INT. BYT - DEN')]);
  const tb = t.beatBoard;
  const ent = (id: string, kind: 'character' | 'location', name: string) => ({ id, kind, name, description: '', category: '', aliases: [], images: [], updatedAt: 0 });
  t.bible.entities.push(ent('petr', 'character', 'Petr'), ent('jana', 'character', ' Jana\nNová '), ent('byt', 'location', 'Byt'), ent('bez', 'location', ''));
  const L = (i: number) => tb.lanes[i];
  tb.beats.push({ id: 'all', title: 'Vše', text: 'Text', color: '', laneId: L(0).id, start: 1, length: 2, comments: [], sceneId: 't1' });
  tb.beats.push({ id: 'val', title: 'Jen hodnota', text: '', color: '', laneId: L(0).id, start: 3, length: 2, comments: [] });
  tb.beats.push({ id: 'none', title: 'Bez štítků', text: '', color: '', laneId: L(0).id, start: 5, length: 2, comments: [] });
  setRole(tb, 'all', 'midpoint');
  setValue(tb, 'all', '+-');
  setExtraLine(tb, 'all', L(1).id, true);
  setEntity(tb, 'all', 'petr', true);
  setEntity(tb, 'all', 'jana', true);
  setEntity(tb, 'all', 'byt', true);
  setEntity(tb, 'all', 'bez', true);
  setValue(tb, 'val', '-');
  const ts = getScenes(t.blocks);
  const beats = (oo: ReturnType<typeof buildOutline>) => Object.fromEntries(oo.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats)).map((b) => [b.id, b.tags]));
  const on = beats(buildOutline(t, ts));
  eq('tags: role · value · further lines · characters · places (Bible order, names on one line)', on.all, `Střed · hodnota \u00b1 (smíšená) · další linky: ${L(1).name} · postavy: Petr, Jana Nová · místa: Byt, Bez názvu`);
  eq('tags: only the parts there are; none = empty', [on.val, on.none], ['hodnota \u2212 (záporná)', '']);
  eq('tags: off on request', Object.values(beats(buildOutline(t, ts, { notes: false, lanes: true, tags: false }))), ['', '', '']);
  const tt = outlineText(buildOutline(t, ts));
  eq('text: the tags line under the beat line, before the synopsis', tt.includes(`  • Vše (str. 1 · sc. 1 · ${L(0).name})\n    [Střed · hodnota \u00b1 (smíšená) · další linky: ${L(1).name} · postavy: Petr, Jana Nová · místa: Byt, Bez názvu]\n    Text\n`), true);
  eq('text: no tags line for a card without tags', tt.includes('  • Bez štítků (bez scény · ' + L(0).name + ')\n\n'), true);
  // A Bible entry deleted, a further line deleted with a move to the card's main line: neither shown.
  t.bible.entities = t.bible.entities.filter((x) => x.id !== 'petr');
  removeLane(tb, L(1).id, L(0).id);
  eq('tags: a deleted Bible entry and a line merged into the main one are left out', outlineTags(tb, tb.beats[0], t.bible.entities), 'Střed · hodnota \u00b1 (smíšená) · postavy: Jana Nová · místa: Byt, Bez názvu');
  const before2 = JSON.stringify(t);
  buildOutline(t, ts);
  eq('tags: building the outline leaves the project unchanged', JSON.stringify(t), before2);
}

// ---- synopsis pieces for the PDF (a piece never splits across pages)
eq('chunks: paragraphs', synopsisChunks('Jedna.\n\nDvě.\n  \nTři.'), ['Jedna.', 'Dvě.', 'Tři.']);
const long = Array.from({ length: 50 }, (_, i) => `slovo${i}`).join(' ');
const parts = synopsisChunks(long, 60);
eq('chunks: a long paragraph is cut at spaces, nothing lost', [parts.every((x) => x.length <= 60), parts.join(' ')], [true, long]);
eq('chunks: a word longer than the limit is cut hard', synopsisChunks('a'.repeat(25), 10), ['a'.repeat(10), 'a'.repeat(10), 'a'.repeat(5)]);
eq('chunks: empty text = none', synopsisChunks('   '), []);

// ---- G4: CRLF, Letter, empty acts, a card of spaces, locked scene numbers, one-line titles, line-rich synopses
{
  const q = newProject([B('h1', 'scene', 'INT. DŮM - DEN', 'Řádek A\r\nŘádek B'), ...filler('z'), ...filler('z2'), ...filler('z3'), ...filler('z4'), B('h2', 'scene', 'EXT. ULICE - NOC')]);
  q.meta.title = 'Dvou\nřádkový';
  q.pageSize = 'letter';
  q.sceneLock = { locked: true, numbers: { h1: '12A', h2: '13' } };
  const qb = q.beatBoard;
  qb.beats.push({ id: 'w', title: 'Mezery', text: '  \r\n  ', color: '', laneId: qb.lanes[0].id, start: 1, length: 2, comments: [], sceneId: 'h1' });
  qb.beats.push({ id: 'c', title: 'Raz\r\ndva', text: 'Jedna\r\nDvě', color: '', laneId: qb.lanes[0].id, start: 2, length: 2, comments: [], sceneId: 'h2' });
  const qo = buildOutline(q, getScenes(q.blocks, q.sceneLock, qb.lanes));
  const qbeats = qo.acts.flatMap((a) => a.sequences.flatMap((x) => x.beats));
  const letter = paginate(q.blocks, 'letter');
  const a4 = paginate(q.blocks, 'a4');
  eq('Letter: pages counted on the project\'s paper', [qo.pageCount, qbeats[1].page], [letter.pageCount, letter.blockPage[q.blocks.findIndex((b) => b.id === 'h2')]]);
  eq('the fixture differs between A4 and Letter (the check means something)', letter.blockPage[q.blocks.findIndex((b) => b.id === 'h2')] !== a4.blockPage[q.blocks.findIndex((b) => b.id === 'h2')], true);
  eq('a card of spaces takes the scene synopsis; CRLF becomes LF', qbeats[0].synopsis, 'Řádek A\nŘádek B');
  eq('CRLF in the card text and title', [qbeats[1].synopsis, qbeats[1].title], ['Jedna\nDvě', 'Raz dva']);
  eq('locked scene numbers („12A“)', qbeats.map((b) => b.scene), ['12A', '13']);
  eq('a multi-line project title becomes one line', [qo.title, outlineText(qo).split('\n')[1].length], ['Dvou řádkový', 'Dvou řádkový – osnova'.length]);
  eq('text: an act without beats says so', outlineText(qo).includes('  (bez beatů)\n'), true);
  // A beat linked to the empty heading of an empty script: still its page, never „bez scény“.
  const e2 = newProject();
  e2.beatBoard.beats.push({ id: 'x', title: 'X', text: '', color: '', laneId: e2.beatBoard.lanes[0].id, start: 1, length: 1, comments: [], sceneId: e2.blocks[0].id });
  const eb = buildOutline(e2, getScenes(e2.blocks)).acts[0].sequences[0].beats[0];
  eq('empty script, linked heading: page 1 and its scene, not „bez scény“', [eb.page, beatFacts({ ...eb, lane: '' })], [1, 'str. 1 · sc. 1']);
}
eq('chunks: at most 15 lines a piece (a list of short lines)', synopsisChunks(Array.from({ length: 40 }, (_, i) => `b${i}`).join('\n')).map((x) => x.split('\n').length), [15, 15, 10]);
eq('chunks: never inside an emoji', synopsisChunks('😀'.repeat(10), 5).every((x) => !/[\ud800-\udbff]$/.test(x) && !/^[\udc00-\udfff]/.test(x)), true);

// ---- the dialog's remembered choices (survive a restart)
eq('prefs: nothing stored = defaults', readOutlinePrefs(null), { format: 'pdf', lanes: true, notes: false, tags: true });
eq('prefs: stored choices come back', readOutlinePrefs(JSON.stringify({ format: 'txt', lanes: false, notes: true, tags: false })), { format: 'txt', lanes: false, notes: true, tags: false });
eq('prefs: remembered before #259 (no tags) = tags on', readOutlinePrefs(JSON.stringify({ format: 'txt', lanes: false, notes: true })), { format: 'txt', lanes: false, notes: true, tags: true });
eq('prefs: malformed JSON = defaults', readOutlinePrefs('{oops'), { format: 'pdf', lanes: true, notes: false, tags: true });
eq('prefs: wrong types fall back per field', readOutlinePrefs(JSON.stringify({ format: 'docx', lanes: 'ano', notes: true, tags: 1 })), { format: 'pdf', lanes: true, notes: true, tags: true });
eq('prefs: not an object = defaults', [readOutlinePrefs('null'), readOutlinePrefs('7')], [{ format: 'pdf', lanes: true, notes: false, tags: true }, { format: 'pdf', lanes: true, notes: false, tags: true }]);

// Locked pages (#345): a beat's page as its label („2A“), the page count the last page number.
{
  const q: Project = JSON.parse(JSON.stringify(p));
  q.pageLock = lockPages(q.blocks, paginate(q.blocks, q.pageSize))!;
  // New text before the third scene's page: it flows onto an A-page, the scene keeps its page.
  const at = q.blocks.findIndex((b) => b.id === 's2');
  q.blocks.splice(at, 0, ...Array.from({ length: 60 }, (_, i) => B(`new${i}`, 'action', `Nová akce ${i}.`)));
  const lo = buildOutline(q, getScenes(q.blocks, q.sceneLock, q.beatBoard.lanes));
  const lb = lo.acts.flatMap((a) => a.sequences.flatMap((s) => s.beats));
  const s3 = lb.find((x) => x.id === 'b-late')!;
  eq('locked: the beat’s page keeps its number, a label given', s3.pageLabel, String(pageOf('s3')));
  eq('locked: the page count is the last page number (A-pages not counted)', lo.pageCount, pag.pageCount);
  eq('locked: the text says the label', outlineText(lo).includes(`str. ${pageOf('s3')}`), true);
  eq('unlocked: no label', get('b-first').pageLabel, undefined);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
