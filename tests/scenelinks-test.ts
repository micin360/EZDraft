// „Sloučit“ of a repeated heading with the second scene's links (#245, D-138): moved to the first scene
// without duplicates, or dropped; undone exactly (only what is still as the merge left it); the result
// survives a save and a load (normalizeProject). On the real sample script with links of every kind.
import { fixFinding, checkScript } from '../src/scriptcheck';
import { linkSummary, linkTotal, relinkScene, revertRelink, sceneLinkCounts } from '../src/scenelinks';
import { sampleBlocks } from '../src/sample';
import { newEntity } from '../src/bible';
import { newProject, normalizeProject, type Beat, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
/** Saved and loaded again (the file / IndexedDB path: JSON, then the one validation). */
const reload = (p: Project) => normalizeProject(JSON.parse(JSON.stringify(p)));

const beat = (id: string, sceneId?: string): Beat => ({ id, title: id, text: '', color: '', laneId: 'l1', start: 0, length: 5, comments: [], ...(sceneId ? { sceneId } : {}) });

/**
 * The sample script with the first scene's heading written again right after it (a repeated heading),
 * and links of every kind to both scenes.
 */
function fixture() {
  const blocks: Block[] = sampleBlocks();
  const first = blocks.find((b) => b.type === 'scene')!;
  const i = blocks.indexOf(first);
  const second: Block = { id: 'dup', type: 'scene', text: first.text.toLowerCase() };
  blocks.splice(i + 1, 0, second);
  const p = newProject(blocks);
  const other = blocks.filter((b) => b.type === 'scene')[2];
  const petr = newEntity('character', 'Petr');
  const jana = newEntity('character', 'Jana');
  const kava = newEntity('prop', 'Káva');
  p.bible.entities.push(petr, jana, kava);
  p.bible.links.push(
    { id: 'L1', sceneId: first.id, entityId: petr.id, note: 'u okna' },
    { id: 'L2', sceneId: 'dup', entityId: petr.id, note: 'nervózní' }, // the same entity: once, notes joined
    { id: 'L3', sceneId: 'dup', entityId: kava.id, note: '' },
    { id: 'L4', sceneId: other.id, entityId: jana.id, note: '' },
  );
  p.schedule.days.push(
    { id: 'D1', date: '2026-12-20', title: '', callTime: '', notes: '', items: [{ id: 'S1', sceneId: 'dup', pageCountEighths: 3 }, { id: 'S2', sceneId: other.id }] },
  );
  p.beatBoard.beats.push(beat('B1', 'dup'), beat('B2', first.id), beat('B3', other.id));
  p.beatBoard.canvas = { ...(p.beatBoard.canvas ?? {}), scenes: { B2: ['dup', other.id], B3: ['dup'] } };
  p.notes.push({ id: 'N1', blockId: 'dup', start: 0, end: 3, quote: 'int', tag: '', text: 'Zkontrolovat', author: 'A', created: '2026-12-19', draft: '', resolved: false, replies: [] });
  return { p: reload(p), first: first.id, other: other.id, petr: petr.id, kava: kava.id };
}

// ---- what the merge finds and asks about
{
  const { p, first } = fixture();
  const f = checkScript(p).findings.find((x) => x.kind === 'dup-heading')!;
  eq('the sample with a repeated heading: found', [f.blockId, f.where], ['dup', 'Scéna 2']);
  const r = fixFinding(p.blocks, f)!;
  eq('the fix says which scene joins which', r.merged, { from: 'dup', to: first });
  const c = sceneLinkCounts(p, 'dup');
  eq('links of the second scene counted', c, { bible: 2, schedule: 1, beats: 3, notes: 1 });
  eq('total', linkTotal(c), 7);
  eq('summary for the question', linkSummary(c), '2 přiřazení v Bibli, 1 pruh v natáčecím plánu, 3 kartičky Beat Boardu, 1 ScriptNote u záhlaví');
  eq('a scene without links: nothing to ask', linkTotal(sceneLinkCounts(newProject([{ id: 'x', type: 'scene', text: 'INT. A' }]), 'x')), 0);
}

// ---- move: to the first scene, without duplicates
{
  const { p, first, other, petr, kava } = fixture();
  const before = clone(p);
  const log = relinkScene(p, 'dup', first, 'move');
  eq('Bible: the entity of both once, its notes joined', p.bible.links.filter((l) => l.sceneId === first).map((l) => [l.entityId, l.note]), [[petr, 'u okna\nnervózní'], [kava, '']]);
  eq('Bible: nothing left on the second scene, other scenes untouched', [p.bible.links.some((l) => l.sceneId === 'dup'), p.bible.links.find((l) => l.id === 'L4')?.sceneId], [false, other]);
  eq('schedule: the first scene (not planned) takes the strip with its length', p.schedule.days[0].items, [{ id: 'S1', sceneId: first, pageCountEighths: 3 }, { id: 'S2', sceneId: other }]);
  eq('Beat Board: main scenes moved', p.beatBoard.beats.map((b) => [b.id, b.sceneId]), [['B1', first], ['B2', first], ['B3', other]]);
  eq('Beat Board: further scenes moved, never twice, never the main one', p.beatBoard.canvas?.scenes, { B2: [other], B3: [first] });
  eq('ScriptNote of the heading moved', p.notes[0].blockId, first);
  eq('no links of the second scene left', linkTotal(sceneLinkCounts(p, 'dup')), 0);
  const saved = reload(p);
  eq('survives a save and a load', [saved.bible.links, saved.schedule, saved.beatBoard.beats.map((b) => b.sceneId), saved.beatBoard.canvas?.scenes, saved.notes], [p.bible.links, p.schedule, p.beatBoard.beats.map((b) => b.sceneId), p.beatBoard.canvas?.scenes, p.notes]);
  revertRelink(p, log);
  eq('undo: exactly as before', p, before);
  const again = relinkScene(p, 'dup', first, 'move');
  eq('redo: the same result again', [p.bible.links.length, p.schedule.days[0].items[0].sceneId, again.bibleRemoved.length], [3, first, 1]);
}

// ---- the first scene already planned: the second's strip goes (a scene is planned once)
{
  const { p, first } = fixture();
  p.schedule.days.push({ id: 'D2', date: '', title: '', callTime: '', notes: '', items: [{ id: 'S9', sceneId: first }] });
  const before = clone(p);
  const log = relinkScene(p, 'dup', first, 'move');
  eq('first scene planned: the second strip removed, the first kept', p.schedule.days.map((d) => d.items.map((it) => it.id)), [['S2'], ['S9']]);
  eq('survives normalizeProject (a scene once)', reload(p).schedule.days.map((d) => d.items.map((it) => it.id)), [['S2'], ['S9']]);
  revertRelink(p, log);
  eq('undo: the strip back at its place', p, before);
}

// ---- drop
{
  const { p, first, other } = fixture();
  const before = clone(p);
  const log = relinkScene(p, 'dup', first, 'drop');
  eq('drop: Bible links of the second scene gone, the first scene untouched', p.bible.links.map((l) => [l.id, l.note]), [['L1', 'u okna'], ['L4', '']]);
  eq('drop: its strip gone', p.schedule.days[0].items.map((it) => it.id), ['S2']);
  eq('drop: cards without the scene', [p.beatBoard.beats.map((b) => b.sceneId ?? null), p.beatBoard.canvas?.scenes], [[null, first, other], { B2: [other] }]);
  eq('drop: the ScriptNote is kept (a note of a deleted line, never deleted)', p.notes[0].blockId, 'dup');
  revertRelink(p, log);
  eq('undo of drop: exactly as before', p, before);
}

// ---- undo changes only what is still as the merge left it
{
  const { p, first, petr } = fixture();
  const log = relinkScene(p, 'dup', first, 'move');
  // Edits after the merge (own or a colleague's):
  p.bible.links.find((l) => l.id === 'L3')!.sceneId = 'elsewhere'; // reassigned
  p.bible.links.find((l) => l.id === 'L1')!.note = 'přepsáno'; // the joined note rewritten
  p.beatBoard.beats.find((b) => b.id === 'B1')!.sceneId = 'elsewhere';
  p.beatBoard.canvas!.scenes!.B3 = [first, 'x'];
  p.beatBoard.beats = p.beatBoard.beats.filter((b) => b.id !== 'B2'); // a card deleted
  p.notes[0].blockId = 'elsewhere';
  p.schedule.days[0].items[0].sceneId = 'elsewhere';
  revertRelink(p, log);
  eq('later edits kept: links', p.bible.links.map((l) => [l.id, l.sceneId === first ? 'first' : l.sceneId, l.note]), [
    ['L1', 'first', 'přepsáno'],
    ['L2', 'dup', 'nervózní'],
    ['L3', 'elsewhere', ''],
    ['L4', p.bible.links[3].sceneId, ''],
  ]);
  eq('later edits kept: cards, further scenes, note, strip', [p.beatBoard.beats.find((b) => b.id === 'B1')?.sceneId, p.beatBoard.canvas?.scenes?.B3, p.notes[0].blockId, p.schedule.days[0].items[0].sceneId], ['elsewhere', [first, 'x'], 'elsewhere', 'elsewhere']);
  eq('a removed link of a deleted entity does not come back', (() => {
    const q = fixture();
    const l2 = relinkScene(q.p, 'dup', q.first, 'move');
    q.p.bible.entities = q.p.bible.entities.filter((e) => e.id !== petr && e.id !== q.petr);
    q.p.bible.links = q.p.bible.links.filter((l) => l.entityId !== q.petr);
    revertRelink(q.p, l2);
    return q.p.bible.links.map((l) => l.id);
  })(), ['L3', 'L4']);
}

// ---- edges
{
  const p = newProject([{ id: 'a', type: 'scene', text: 'INT. A' }]);
  eq('the same scene: nothing', linkTotal(sceneLinkCounts(p, 'a')), 0);
  const log = relinkScene(p, 'a', 'a', 'move');
  eq('from = to: no change logged', [log.bibleMoved, log.stripsMoved, log.beatsMoved], [[], [], []]);
  // Canvas section unknown (an older app saved it): never created.
  const q = fixture();
  delete q.p.beatBoard.canvas.scenes;
  relinkScene(q.p, 'dup', q.first, 'move');
  eq('unknown section of further scenes stays unknown', q.p.beatBoard.canvas.scenes, undefined);
  // Locked numbers: the first heading has its own; the second's is not taken.
  const lk = fixture();
  lk.p.sceneLock = { locked: true, numbers: { [lk.first]: '1', dup: '1A' } };
  relinkScene(lk.p, 'dup', lk.first, 'move');
  eq('locked number of the first heading kept', lk.p.sceneLock.numbers[lk.first], '1');
  const lk2 = fixture();
  lk2.p.sceneLock = { locked: true, numbers: { dup: '2' } };
  const l3 = relinkScene(lk2.p, 'dup', lk2.first, 'move');
  eq('the first heading without a number takes the second one’s', lk2.p.sceneLock.numbers[lk2.first], '2');
  revertRelink(lk2.p, l3);
  eq('undo: the number taken back', lk2.p.sceneLock.numbers[lk2.first], undefined);
}

// ---- G4 data-sync: the locked canvas (D-090 (4)) – further scenes of a card are never written
{
  const { p, first } = fixture();
  const more = clone(p.beatBoard.canvas?.scenes);
  const log = relinkScene(p, 'dup', first, 'move', { canvas: false });
  eq('locked canvas: further scenes untouched, everything else moved', [p.beatBoard.canvas?.scenes, log.more, p.bible.links.some((l) => l.sceneId === 'dup'), p.beatBoard.beats.find((b) => b.id === 'B1')?.sceneId], [more, [], false, first]);
  const q = fixture();
  const log2 = relinkScene(q.p, 'dup', q.first, 'move');
  const after = clone(q.p.beatBoard.canvas?.scenes);
  revertRelink(q.p, log2, { canvas: false });
  eq('locked meanwhile: undo leaves the further scenes frozen, the rest back', [q.p.beatBoard.canvas?.scenes, q.p.bible.links.filter((l) => l.sceneId === 'dup').length], [after, 2]);
}

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
