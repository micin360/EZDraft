// The stash and omitted scenes (#355, D-173): validation, cutting a selection out of the script (part of a
// paragraph up to whole scenes), returning at a place, omitting / restoring a scene (its id, number and links
// stay), the schedule's 0 pages and the script check, FDX numbers, Zpět / Znovu (also with a collaborator's
// change – nothing lost), nothing lost after a restart, the shared document, file merges and conflict labels.
import * as Y from 'yjs';
import {
  addItem,
  applyStashStep,
  cutRange,
  diffStash,
  ensureStash,
  insertAt,
  itemBlocks,
  itemLabel,
  omitScene,
  omittedScenes,
  removeItem,
  renameItem,
  returnItem,
  saveItemDoc,
  searchStash,
  setItemBlocks,
  stashEntries,
  stashItems,
  takeSelection,
  unomitScene,
  deleteSceneNote,
  stashExportNote,
  typedIntoStashed,
  type ScriptResult,
} from '../src/stash';
import { sidesCharacters, sidesScenes } from '../src/sides';
import { cardsForScenes, coverage } from '../src/beatscenes';
import { SyncEngine, projectEntries, stableStringify } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { placeLabel, withoutMarkers } from '../src/conflicts';
import { getScenes, isOmittedHeading, isOmittedScene, lockScenes, OMITTED, sceneLabels } from '../src/scenes';
import { sceneEighths, sceneFacts, stripEighths } from '../src/schedule';
import { checkScript } from '../src/scriptcheck';
import { toFdx } from '../src/fdx';
import { cleanStash, cleanStashItem, cleanStashPara, newProject, normalizeProject, STASH_ITEMS_MAX, stashPartial, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const ids = (bs: readonly Block[]) => bs.map((b) => b.id);
const texts = (bs: readonly Block[]) => bs.map((b) => b.text);
let n = 0;
const nid = () => `n${++n}`;
const ok = (r: ScriptResult): { script: Block[]; focus: { id: string; offset: number } } => {
  if ('error' in r) throw new Error(r.error);
  return r;
};

function project(): Project {
  return newProject([
    B('s1', 'scene', 'INT. KUCHYNĚ - DEN'),
    B('a1', 'action', 'Petr vaří kávu.'),
    B('c1', 'character', 'PETR'),
    B('d1', 'dialogue', 'Dobré ráno.'),
    B('s2', 'scene', 'EXT. LES - NOC'),
    B('a2', 'action', 'Tma.'),
    B('s3', 'scene', 'INT. AUTO - NOC'),
    B('a3', 'action', 'Jedou.'),
  ]);
}

// ---- validation (normalizeProject is the only way in)
{
  eq('a valid item', cleanStashItem({ id: 'i', title: ' Nápad ', at: 5, o: -1 }), { id: 'i', title: 'Nápad', at: 5, o: -1 });
  eq('an omitted scene keeps its heading', cleanStashItem({ id: 'i', omit: 's1', heading: 'INT. X - DEN' }), { id: 'i', title: '', at: 0, o: 0, omit: 's1', heading: 'INT. X - DEN' });
  eq('a valid paragraph (unknown type -> action)', cleanStashPara({ id: 'p', s: 'i', type: 'nope', text: 'x', o: 2 }), { id: 'p', s: 'i', type: 'action', text: 'x', o: 2 });
  eq('a paragraph keeps synopsis, colour and a cue’s dual mark', cleanStashPara({ id: 'p', s: 'i', type: 'character', text: 'X', o: 0, synopsis: 'S', color: 'a', dual: 1 }), { id: 'p', s: 'i', type: 'character', text: 'X', o: 0, synopsis: 'S', color: 'a', dual: 1 });
  eq('no id / item / text: dropped', [cleanStashPara({ s: 'i', text: 'x' }), cleanStashPara({ id: 'p', text: 'x' }), cleanStashPara({ id: 'p', s: 'i' })], [null, null, null]);
  eq('a long text is never cut', cleanStashPara({ id: 'p', s: 'i', text: 'x'.repeat(200_000) })!.text.length, 200_000);
  eq('a missing section stays unknown (an older file)', normalizeProject(clone(project())).stash, undefined);
  eq('an empty section is known', normalizeProject({ ...clone(project()), stash: { items: [], paras: [] } }).stash, { items: [], paras: [] });
  eq('duplicate ids dropped', cleanStash({ items: [{ id: 'i' }, { id: 'i', title: 'x' }], paras: [] })!.items.length, 1);
}

// ---- cutting a selection out of the script
{
  const s = project().blocks;
  const part = cutRange(s, { id: 'a1', offset: 5 }, { id: 'a1', offset: 9 }, nid)!;
  eq('part of a paragraph: a new paragraph of its type', part.taken.map((b) => [b.type, b.text]), [['action', 'vaří']]);
  eq('…the rest stays in the paragraph (its id)', part.script.find((b) => b.id === 'a1')!.text, 'Petr  kávu.');
  eq('…the caret where the text was', part.focus, { id: 'a1', offset: 5 });
  const caret = cutRange(s, { id: 'd1', offset: 3 }, { id: 'd1', offset: 3 }, nid)!;
  eq('a caret takes its whole paragraph (its id)', [ids(caret.taken), ids(caret.script).includes('d1')], [['d1'], false]);
  const rev = cutRange(s, { id: 'd1', offset: 3 }, { id: 'a1', offset: 5 }, nid)!;
  eq('reversed points: the same selection', [texts(rev.taken)], [['vaří kávu.', 'PETR', 'Dob']]);
  eq('…partial ends: their rests stay (two paragraphs, their ids)', rev.script.filter((b) => b.id === 'a1' || b.id === 'd1').map((b) => b.text), ['Petr ', 'ré ráno.']);
  eq('…whole paragraphs inside keep their ids', rev.taken[1].id, 'c1');
  const scenes = cutRange(s, { id: 's2', offset: 0 }, { id: 's3', offset: 0 }, nid)!;
  eq('a selection ending at the start of a paragraph does not take it', ids(scenes.taken), ['s2', 'a2']);
  eq('…the script without the scene', ids(scenes.script), ['s1', 'a1', 'c1', 'd1', 's3', 'a3']);
  eq('…the caret on what follows', scenes.focus, { id: 's3', offset: 0 });
  eq('only blank text selected: nothing', cutRange([B('x', 'action', 'a   b')], { id: 'x', offset: 1 }, { id: 'x', offset: 4 }, nid), null);
  const all = cutRange(s, { id: 's1', offset: 0 }, { id: 'a3', offset: 6 }, nid)!;
  eq('the whole script: one empty paragraph stays', all.script.map((b) => [b.type, b.text]), [['action', '']]);
  eq('…every paragraph taken', all.taken.length, s.length);
  eq('an unknown paragraph: nothing', cutRange(s, { id: 'zz', offset: 0 }, { id: 'a1', offset: 1 }), null);
}

// ---- putting paragraphs back at a place
{
  const s = project().blocks;
  const put = [B('x1', 'action', 'Nový.'), B('x2', 'action', 'Další.')];
  eq('at the start of a paragraph: in front of it', ids(insertAt(s, { id: 'a2', offset: 0 }, put, nid).script).slice(4, 8), ['s2', 'x1', 'x2', 'a2']);
  eq('at its end: after it', ids(insertAt(s, { id: 'a2', offset: 4 }, put, nid).script).slice(4, 8), ['s2', 'a2', 'x1', 'x2']);
  const mid = insertAt(s, { id: 'a1', offset: 5 }, put, nid);
  eq('inside: the paragraph is split, its rest after them', mid.script.slice(1, 5).map((b) => b.text), ['Petr ', 'Nový.', 'Další.', 'vaří kávu.']);
  eq('…the caret at the end of the last one', mid.focus, { id: 'x2', offset: 6 });
  const empty = insertAt([B('e', 'action', ''), B('z', 'action', 'Z')], { id: 'e', offset: 0 }, put, nid);
  eq('an empty paragraph at the place is replaced', ids(empty.script), ['x1', 'x2', 'z']);
  const dup = insertAt(s, { id: 'a3', offset: 6 }, [B('a1', 'action', 'Kopie.')], nid);
  eq('an id already in the script is renewed (never two paragraphs with one id)', new Set(ids(dup.script)).size, dup.script.length);
}

// ---- moving into the stash and back: the script exactly as before, ids kept
{
  const p = project();
  const before = clone(p.blocks);
  const r = takeSelection(p, p.blocks, { id: 'c1', offset: 0 }, { id: 'd1', offset: 11 }, 'Replika', 7, nid);
  const t = ok(r);
  p.blocks = t.script;
  const item = stashItems(p)[0];
  eq('a new item with the title, the time and the paragraphs', [item.title, item.at, texts(itemBlocks(p, item.id))], ['Replika', 7, ['PETR', 'Dobré ráno.']]);
  eq('the script without them', ids(p.blocks), ['s1', 'a1', 's2', 'a2', 's3', 'a3']);
  eq('a new project section is partial (an older file’s pushes only add)', stashPartial.has(p), true);
  const back = ok(returnItem(p, p.blocks, item.id, { id: 'a1', offset: 15 }, nid));
  p.blocks = back.script;
  eq('returned at the place: the script as before (ids too)', p.blocks, before);
  eq('…the item left the stash (D-173 Q3 a)', stashItems(p).length, 0);
  eq('returning an item that is gone: said', 'error' in returnItem(p, p.blocks, item.id, { id: 'a1', offset: 0 }), true);
  eq('a normal item without a place: said', (() => {
    const q = project();
    const it = (addItem(q, [B('x', 'action', 'X')], '', 1, 'i1') as { item: { id: string } }).item;
    return 'error' in returnItem(q, q.blocks, it.id, null);
  })(), true);
}

// ---- omitting a scene: the heading stays (its id, number, links), the content in the stash
{
  const p = project();
  p.sceneLock = lockScenes(p.blocks, { locked: true, numbers: {} });
  p.beatBoard.beats.push({ id: 'b1', title: 'Les', text: '', color: '', laneId: p.beatBoard.lanes[0].id, start: 0, length: 1, sceneId: 's2' } as never);
  const before = clone(p.blocks);
  const labels = sceneLabels(p.blocks, p.sceneLock);
  const r = ok(omitScene(p, p.blocks, 's2', 9, nid));
  p.blocks = r.script;
  eq('the heading reads OMITTED, its content is gone', p.blocks.map((b) => b.text), ['INT. KUCHYNĚ - DEN', 'Petr vaří kávu.', 'PETR', 'Dobré ráno.', OMITTED, 'INT. AUTO - NOC', 'Jedou.']);
  eq('…the heading keeps its id', p.blocks[4].id, 's2');
  eq('…every scene keeps its locked number', [...sceneLabels(p.blocks, p.sceneLock)], [...labels]);
  eq('…the Beat Board card still points at it (D-173 Q1 a)', p.beatBoard.beats.find((b) => b.id === 'b1')!.sceneId, 's2');
  const it = omittedScenes(p).get('s2')!;
  eq('…the item remembers the heading and holds the content', [it.heading, texts(itemBlocks(p, it.id)), ids(itemBlocks(p, it.id))], ['EXT. LES - NOC', ['Tma.'], ['a2']]);
  eq('…its label in the list', itemLabel(p, it), 'Vypuštěná scéna: EXT. LES - NOC');
  eq('omitted twice: said', 'error' in omitScene(p, p.blocks, 's2'), true);
  const sc = getScenes(p.blocks, p.sceneLock).find((s) => s.id === 's2')!;
  eq('an omitted scene has no place nor time (no „OMITTED“ location)', [sc.heading, sc.location, sc.time], [OMITTED, '', '']);
  eq('…0 pages in the schedule (D-173 Q2 a)', sceneEighths(p.blocks, sc, 'a4'), 0);
  eq('…another scene at least 1/8', sceneEighths(p.blocks, getScenes(p.blocks)[0], 'a4') >= 1, true);
  eq('…the script check reports nothing for it', checkScript(p).findings.filter((f) => f.blockId === 's2').map((f) => f.kind), []);
  const back = ok(unomitScene(p, p.blocks, 's2', nid));
  p.blocks = back.script;
  eq('restored: the script exactly as before', p.blocks, before);
  eq('…the item left the stash', stashItems(p).length, 0);
  eq('restoring a scene with no item: said', 'error' in unomitScene(p, p.blocks, 's1'), true);
}

// ---- omitted scenes: an act break ends the scene; the last scene; typed text after OMITTED
{
  const p = newProject([B('s1', 'scene', 'INT. A - DEN'), B('a1', 'action', 'Jedna.'), B('k', 'act', 'AKT 2'), B('s2', 'scene', 'INT. B - DEN'), B('a2', 'action', 'Dvě.')]);
  const r = ok(omitScene(p, p.blocks, 's1', 1, nid));
  eq('an act break stays in the script', ids(r.script), ['s1', 'k', 's2', 'a2']);
  const last = ok(omitScene(p, r.script, 's2', 1, nid));
  eq('the last scene: its content into the stash', ids(last.script), ['s1', 'k', 's2']);
  // Text typed after the OMITTED heading meanwhile: the content goes right after the heading, the typed text stays.
  const typed = [...last.script, B('t', 'action', 'Nově napsáno.')];
  const back = ok(unomitScene(p, typed, 's2', nid));
  eq('restored before text typed after it', back.script.map((b) => b.text), ['OMITTED', 'AKT 2', 'INT. B - DEN', 'Dvě.', 'Nově napsáno.']);
}

// ---- an omitted scene whose heading left the script: returned at a place with its heading
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's2', 1, nid)).script;
  const it = omittedScenes(p).get('s2')!;
  p.blocks = p.blocks.filter((b) => b.id !== 's2');
  const r = ok(returnItem(p, p.blocks, it.id, { id: 'a3', offset: 6 }, nid));
  eq('the heading first (its old id), then the content', r.script.slice(-2).map((b) => [b.id, b.text]), [['s2', 'EXT. LES - NOC'], ['a2', 'Tma.']]);
}

// ---- editing items: rename, its document, delete, search
{
  const p = project();
  const it = (addItem(p, [B('x1', 'action', 'Žluťoučký kůň.')], '', 1, 'i1') as { item: { id: string } }).item;
  eq('renamed', [renameItem(p, it.id, '  Kůň  '), p.stash!.items[0].title], [true, 'Kůň']);
  eq('the same title again: no change', renameItem(p, it.id, 'Kůň'), false);
  eq('its document edited: paragraphs exactly these (ids kept, places 0, 1 …)', [setItemBlocks(p, it.id, [B('x1', 'action', 'Kůň.'), B('x2', 'dialogue', 'Hý!')]), itemBlocks(p, it.id)], [true, [B('x1', 'action', 'Kůň.'), B('x2', 'dialogue', 'Hý!')]]);
  eq('…the same again: no change', setItemBlocks(p, it.id, [B('x1', 'action', 'Kůň.'), B('x2', 'dialogue', 'Hý!')]), false);
  addItem(p, [B('y1', 'action', 'Jiný text.')], '', 2, 'i2');
  eq('newest first', stashItems(p).map((x) => x.id), ['i2', 'i1']);
  eq('search without case and diacritics (title and text)', [searchStash(p, 'KUN').map((x) => x.id), searchStash(p, 'hy').map((x) => x.id), searchStash(p, '').length], [['i1'], ['i1'], 2]);
  eq('a paragraph id another item has gets a new one', (setItemBlocks(p, 'i2', [B('x1', 'action', 'Kolize.')]), new Set(p.stash!.paras.map((x) => x.id)).size), p.stash!.paras.length);
  eq('deleted with its paragraphs', [removeItem(p, 'i1'), p.stash!.items.map((x) => x.id), p.stash!.paras.every((x) => x.s === 'i2')], [true, ['i2'], true]);
  const full = project();
  ensureStash(full).items = Array.from({ length: STASH_ITEMS_MAX }, (_, i) => ({ id: `f${i}`, title: '', at: 0, o: i }));
  eq('past the limit: refused, nothing changed', ['error' in addItem(full, [B('z', 'action', 'Z')]), full.stash!.paras.length], [true, 0]);
}

// ---- Zpět / Znovu: exactly the step; a collaborator's change meanwhile is never lost
{
  const p = project();
  const e0 = stashEntries(p);
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'a2', offset: 0 }, { id: 'a2', offset: 4 }, '', 1, nid)).script;
  const step = diffStash(e0, stashEntries(p))!;
  const after = clone(p.stash);
  eq('undo: the stash as before', [applyStashStep(p, step, 'undo'), p.stash], ['applied', { items: [], paras: [] }]);
  eq('redo: the stash as after', [applyStashStep(p, step, 'redo'), p.stash], ['applied', after]);
  // A collaborator edits the item's paragraph meanwhile: undo keeps it (and its item – never hidden text).
  const itemId = p.stash!.items[0].id;
  setItemBlocks(p, itemId, [B('a2', 'action', 'Tma, upraveno.')]);
  eq('undo with the paragraph changed meanwhile: kept', applyStashStep(p, step, 'undo'), 'kept');
  eq('…the edited text stays, its item too', [texts(itemBlocks(p, itemId)), p.stash!.items.map((x) => x.id)], [['Tma, upraveno.'], [itemId]]);
}

// ---- nothing lost after a restart (saved and read through normalizeProject)
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's3', 3, nid)).script;
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'c1', offset: 0 }, { id: 'd1', offset: 11 }, 'Replika', 4, nid)).script;
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('saved and read: the same stash and script', [back.stash, back.blocks], [p.stash, p.blocks]);
  eq('…the omitted heading is still marked', [...omittedScenes(back).keys()], ['s3']);
}

// ---- FDX: an omitted scene always has its number („12 OMITTED 12“)
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's2', 1, nid)).script;
  const x = toFdx(p.meta, p.blocks);
  eq('unlocked: only the omitted heading numbered', [/Number="2"/.test(x), /Number="1"/.test(x)], [true, false]);
  eq('the word is recognised whatever the case', isOmittedHeading(B('h', 'scene', ' omitted ')), true);
}

// ---- the shared document: an item and each paragraph one record; an unknown section deletes nothing
{
  const p = project();
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'c1', offset: 0 }, { id: 'd1', offset: 11 }, 'R', 1, () => 'i1')).script;
  const a = new SyncEngine('inline');
  a.seed(p);
  eq('entries: the item and its paragraphs', [...projectEntries(p).keys()].filter((k) => /^(stash|sblk)\//.test(k)).sort(), ['sblk/c1', 'sblk/d1', 'stash/i1']);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('read back', [got.stash!.items, itemBlocks(got, 'i1')], [p.stash!.items, itemBlocks(p, 'i1')]);
  // A collaborator edits one paragraph: only it is written.
  const q = clone(got);
  const writes: string[] = [];
  b.doc.getMap('sblk').observe((ev) => writes.push(...ev.keysChanged));
  setItemBlocks(q, 'i1', [B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Dobrý večer.')]);
  b.pushData(q);
  eq('one paragraph edited: one record written', writes, ['d1']);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…and arrives', texts(itemBlocks(a.read(p), 'i1')), ['PETR', 'Dobrý večer.']);
  const old = a.read(p);
  delete old.stash;
  a.pushData(old);
  eq('an unknown section deletes nothing', [a.doc.getMap('stash').size, a.doc.getMap('sblk').size], [1, 2]);
  const part = clone(old);
  addItem(part, [B('z1', 'action', 'Z.')], '', 2, 'i2');
  eq('…a first item marks it partial', stashPartial.has(part), true);
  a.pushData(part);
  eq('a partial section adds, never deletes', [a.doc.getMap('stash').size, a.doc.getMap('sblk').size], [2, 3]);
  const del = a.read(p);
  removeItem(del, 'i2');
  a.pushData(del);
  eq('deleting an item deletes its records', [a.doc.getMap('stash').size, a.doc.getMap('sblk').size], [1, 2]);
}

// ---- file merges: by fields; a paragraph edited on both sides = a conflict in the list
{
  const base = project();
  addItem(base, [B('p1', 'action', 'Jedna věta.')], '', 1, 'i1');
  const local = clone(base);
  const remote = clone(base);
  addItem(local, [B('l1', 'action', 'Moje.')], '', 2, 'il');
  addItem(remote, [B('r1', 'action', 'Jejich.')], '', 3, 'ir');
  const m = merge3(base, local, remote).project;
  eq('items added on both sides: both kept', m.stash!.items.map((x) => x.id).sort(), ['i1', 'il', 'ir']);
  const l2 = clone(base);
  const r2 = clone(base);
  setItemBlocks(l2, 'i1', [B('p1', 'action', 'Jedna věta. Moje.')]);
  setItemBlocks(r2, 'i1', [B('p1', 'action', 'Jedna věta. Jejich.')]);
  const m2 = merge3(base, l2, r2);
  const t = m2.project.stash!.paras[0].text;
  const found = m2.report.found.find((c) => c.place?.col === 'sblk');
  eq('a paragraph edited on both sides: both kept, in the conflict list', [t.includes('Moje') && t.includes('Jejich'), !!found], [true, true]);
  eq('…its place in words', found ? placeLabel(m2.project, found) : '', 'Odstavec v odkladišti · text');
  eq('…the export strips the markers', /Jejich/.test(withoutMarkers(m2.project).stash!.paras[0].text), false);
  const l3 = clone(base);
  const r3 = clone(base);
  removeItem(l3, 'i1');
  setItemBlocks(r3, 'i1', [B('p1', 'action', 'Upraveno.')]);
  eq('deleted here, edited there: the edit kept', merge3(base, l3, r3).project.stash!.paras.map((x) => x.text), ['Upraveno.']);
  eq('…and an item to show it in', merge3(base, l3, r3).project.stash!.items.map((x) => x.id), ['i1']);
  eq('a paragraph without its item gets one when read (never hidden)', cleanStash({ items: [], paras: [{ id: 'p', s: 'gone', text: 'x' }] })!.items.map((x) => x.id), ['gone']);
  // Footnotes and formatting of a stash paragraph changed on both sides (#631): each footnote by its id, never the whole list as one value.
  const fn = (s: number, id: string, text: string) => ({ s, e: s + 1, k: 'footnote' as const, n: { id, text } });
  const withMarks = (f: (x: { text: string; fm?: unknown }) => void, of = base) => {
    const p = clone(of);
    f(p.stash!.paras[0]);
    return p;
  };
  const marksOf = (r: ReturnType<typeof merge3>) => (r.project.stash!.paras[0].fm ?? []).map((x) => `${x.k} ${x.s} ${x.n?.text ?? ''}`.trim());
  const both = merge3(base, withMarks((x) => (x.fm = [fn(4, 'f1', 'Naše')])), withMarks((x) => (x.fm = [{ s: 0, e: 5, k: 'bold' }, fn(10, 'f2', 'Jejich')])));
  eq('a footnote on each side and bold: all there, no record', [marksOf(both), both.report.found.length], [['bold 0', 'footnote 4 Naše', 'footnote 10 Jejich'], 0]);
  const same = merge3(base, withMarks((x) => (x.fm = [fn(4, 'f1', 'Naše')])), withMarks((x) => (x.fm = [fn(4, 'f2', 'Jejich')])));
  eq('… at the same character: both, the second one next to it', marksOf(same), ['footnote 3 Jejich', 'footnote 4 Naše']);
  const old = withMarks((x) => (x.fm = [fn(4, 'f1', 'Staré')]));
  const gone = (f: (x: { text: string; fm?: unknown }) => void) => merge3(old, withMarks((x) => void delete x.fm, old), withMarks(f, old));
  eq('… deleted here, its text new there: it stays', marksOf(gone((x) => (x.fm = [fn(4, 'f1', 'Nové')]))), ['footnote 4 Nové']);
  eq('… deleted here, only the words around it changed there: it goes', marksOf(gone((x) => (x.text = 'Jedna krátká věta.'))), []);
  const two = merge3(old, withMarks((x) => (x.fm = [fn(4, 'f1', 'Moje')]), old), withMarks((x) => (x.fm = [fn(4, 'f1', 'Jejich')]), old));
  const rec = two.report.found[0];
  eq('… a new text on both sides: one there, the other one in the list', [marksOf(two), two.report.found.length, rec?.place?.col, rec?.kept, rec?.other, rec && placeLabel(two.project, rec)], [['footnote 4 Moje'], 1, 'footnote', 'Moje', 'Jejich', 'Poznámka pod čarou']);
  // … a copy whose base may not be this one's (#548): what it has not is not deleted there.
  const careful = (r: typeof base) => merge3(old, clone(old), r, { unsure: true });
  const bare = careful(withMarks((x) => void delete x.fm, old));
  eq('… a careful merge: a footnote missing in the copy stays', marksOf(bare), ['footnote 4 Staré']);
  const other = careful(withMarks((x) => (x.fm = [fn(4, 'f1', 'Jiné')]), old));
  eq('… another text in the copy: told', [marksOf(other), other.report.found.map((c) => c.other)], [['footnote 4 Staré'], ['Jiné']]);
  const boldOld = withMarks((x) => (x.fm = [{ s: 0, e: 5, k: 'bold' }]));
  eq('… and the formatting stays', marksOf(merge3(boldOld, clone(boldOld), base, { unsure: true })), ['bold 0']);
  const marked = merge3(base, withMarks((x) => (x.text = 'Jedna věta. Moje.')), withMarks((x) => ((x.text = 'Jedna věta. Jejich je ta druhá.'), (x.fm = [fn(23, 'f1', 'Jejich')]))));
  const mp = marked.project.stash!.paras[0];
  eq('… its words in a conflict: the footnote stands outside the marker', [mp.fm?.length, mp.fm?.[0].n?.text, mp.fm![0].s < mp.text.search(/\{\{|⟦/), withoutMarkers(marked.project).stash!.paras[0].fm?.length], [1, 'Jejich', true, 1]);
  const empty = merge3(base, withMarks((x) => (x.text = '')), withMarks((x) => (x.fm = [fn(4, 'f1', 'Jejich')])));
  eq('… no character left for it: told', [marksOf(empty), empty.report.found.map((c) => [c.place?.col, c.other])], [[], [['footnote', 'Jejich']]]);
  const noBase = project();
  eq('neither side knows the stash: stays unknown', merge3(noBase, clone(noBase), clone(noBase)).project.stash, undefined);
}

// ---- G4 fixes: ids never twice in the stash; a document saved over a collaborator's change; stable places;
// a rewritten heading is never overwritten; the schedule ignores a manual length and links of an omitted scene
{
  const p = project();
  const e0 = stashEntries(p);
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'a2', offset: 0 }, { id: 'a2', offset: 0 }, '', 1, nid)).script;
  const step = diffStash(e0, stashEntries(p));
  const it1 = stashItems(p)[0].id;
  setItemBlocks(p, it1, [B('a2', 'action', 'Tma, upraveno.')]);
  applyStashStep(p, step!, 'undo');
  p.blocks = project().blocks; // the script's undo puts a2 back
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'a2', offset: 0 }, { id: 'a2', offset: 0 }, '', 2, nid)).script;
  const all = p.stash!.paras;
  eq('moved again after an undo kept its edited copy: ids never twice in the stash', new Set(all.map((x) => x.id)).size, all.length);
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('…both texts survive a restart', back.stash!.paras.map((x) => x.text).sort(), ['Tma, upraveno.', 'Tma.']);
}
{
  const p = project();
  addItem(p, [B('x', 'action', 'Jedna.'), B('y', 'action', 'Dvě.')], '', 1, 'i1');
  const base = itemBlocks(p, 'i1');
  // A collaborator edits y and adds z meanwhile; here x is edited in the open document.
  setItemBlocks(p, 'i1', [B('x', 'action', 'Jedna.'), B('y', 'action', 'Dvě – kolega.'), B('z', 'action', 'Tři.')]);
  eq('the document saved: only my paragraph written, the collaborator’s edit and paragraph kept', [saveItemDoc(p, 'i1', base, [B('x', 'action', 'Jedna – já.'), B('y', 'action', 'Dvě.')]), texts(itemBlocks(p, 'i1'))], [true, ['Jedna – já.', 'Dvě – kolega.', 'Tři.']]);
  const b2 = itemBlocks(p, 'i1');
  eq('…a paragraph removed here (unchanged there) is removed', (saveItemDoc(p, 'i1', b2, b2.filter((b) => b.id !== 'z')), ids(itemBlocks(p, 'i1'))), ['x', 'y']);
  const before = new Map(p.stash!.paras.map((x) => [x.id, x.o]));
  setItemBlocks(p, 'i1', [B('w', 'action', 'Nula.'), ...itemBlocks(p, 'i1')]);
  eq('a paragraph added on top: the others keep their places (their records unchanged)', p.stash!.paras.filter((x) => x.id !== 'w').every((x) => before.get(x.id) === x.o), true);
  eq('…the order is right', texts(itemBlocks(p, 'i1')), ['Nula.', 'Jedna – já.', 'Dvě – kolega.']);
}
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's2', 1, nid)).script;
  p.blocks = p.blocks.map((b) => (b.id === 's2' ? { ...b, text: 'EXT. NOVÉ - DEN' } : b));
  eq('a rewritten heading is never overwritten by a restore (said)', ['error' in unomitScene(p, p.blocks, 's2'), p.blocks.find((b) => b.id === 's2')!.text], [true, 'EXT. NOVÉ - DEN']);
  const it = omittedScenes(p).get('s2')!;
  const r = ok(returnItem(p, p.blocks, it.id, { id: 'a3', offset: 6 }, nid));
  eq('…returned at a place: the old heading as a new scene (a new id), the rewritten one stays', [r.script.find((b) => b.id === 's2')!.text, r.script.slice(-2).map((b) => b.text), r.script.slice(-2)[0].id !== 's2'], ['EXT. NOVÉ - DEN', ['EXT. LES - NOC', 'Tma.'], true]);
}
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's2', 1, nid)).script;
  const sc = getScenes(p.blocks).find((s) => s.id === 's2')!;
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'Jana', description: '', category: '', aliases: [], images: [], updatedAt: 0 });
  p.bible.links.push({ id: 'l1', entityId: 'e1', sceneId: 's2', note: '' });
  const f = sceneFacts(sc, p.blocks, 'a4', p.bible, 12);
  eq('an omitted scene’s facts: 0 pages whatever was set, no cast nor place (its links stay in the data)', [f.eighths, f.cast, f.location, f.omitted, p.bible.links.length], [0, [], '', true, 1]);
  eq('…a strip with a manual length: 0', stripEighths({ pageCountEighths: 9 }, f), 0);
  eq('…an ordinary strip keeps its manual length', stripEighths({ pageCountEighths: 9 }, sceneFacts(getScenes(p.blocks)[0], p.blocks, 'a4', p.bible)), 9);
  const at = p.blocks.findIndex((b) => b.id === 's2') + 1;
  const typed = [...p.blocks.slice(0, at), B('t', 'action', 'Někdo sem psal.'), ...p.blocks.slice(at)];
  const s2 = getScenes(typed).find((s) => s.id === 's2')!;
  eq('a scene titled OMITTED with text in it is an ordinary scene (its pages count)', [isOmittedScene(typed, s2), sceneEighths(typed, s2, 'a4') >= 1], [false, true]);
}

// ---- Z4: one item returned on two devices at once – the copies of a paragraph meet in the shared document
{
  const p = project();
  p.blocks = ok(takeSelection(p, p.blocks, { id: 'a3', offset: 0 }, { id: 'a3', offset: 0 }, 'R', 1, () => 'i1')).script;
  // `imgA` / `imgB`: the returned paragraph is an image paragraph with this picture (its reference).
  const run = (mineA: string, mineB: string, imgA?: object, imgB?: object) => {
    const a = new SyncEngine('inline');
    a.seed(p);
    const b = new SyncEngine('inline');
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const pa = a.read(clone(p));
    const pb = b.read(clone(p));
    // Both return it (its paragraph keeps its id) and write into it before the other's change arrives.
    const back = (q: Project, text: string) => [...q.blocks, B('a3', 'action', text)];
    a.pushBlocks(back(pa, mineA));
    b.pushBlocks(back(pb, mineB));
    const picture = (e: SyncEngine, img?: object) => {
      if (!img) return;
      const m = e.blocks.get(e.blocks.length - 1) as Y.Map<unknown>;
      m.set('type', 'image');
      m.set('img', stableStringify(img));
    };
    picture(a, imgA);
    picture(b, imgB);
    const ua = Y.encodeStateAsUpdate(a.doc);
    const ub = Y.encodeStateAsUpdate(b.doc);
    Y.applyUpdate(a.doc, ub);
    Y.applyUpdate(b.doc, ua);
    const ra = a.read(clone(pa));
    const rb = b.read(clone(pb));
    // Each device's dedupe reaches the other.
    const va = Y.encodeStateAsUpdate(a.doc);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    Y.applyUpdate(b.doc, va);
    return { a: a.read(ra), b: b.read(rb) };
  };
  const one = (q: Project) => q.blocks.filter((x) => x.id === 'a3');
  {
    const { a, b } = run('Jedou.', 'Jedou.');
    eq('Z4: the same text returned twice: one paragraph, no record', [one(a).length, one(b).length, a.mergeConflicts?.length ?? 0], [1, 1, 0]);
  }
  {
    const { a, b } = run('Jedou rychle.', 'Jedou pomalu.');
    const kept = one(a)[0]?.text;
    const rec = (a.mergeConflicts ?? []).filter((c) => c.place?.col === 'blocks' && c.place.item === 'a3');
    eq('Z4: different texts: one paragraph in the script, on both devices the same', [one(a).length, one(b).length, one(b)[0]?.text === kept], [1, 1, true]);
    eq('…the other text is a conflict record (kept + other = both texts), one record on both devices', [rec.length, [rec[0]?.kept, rec[0]?.other].sort(), rec[0]?.kept === kept, rec[0]?.kind, rec[0]?.state, (b.mergeConflicts ?? []).map((c) => c.id)], [1, ['Jedou pomalu.', 'Jedou rychle.'], true, 'value', 'open', rec.map((c) => c.id)]);
    eq('…it says where (the paragraph)', placeLabel(a, rec[0]).startsWith('Scéna 3'), true);
  }
  {
    const long = 'x'.repeat(20_000);
    const { a, b } = run('Jedou.', long);
    const texts2 = (q: Project) => q.blocks.filter((x) => x.text === 'Jedou.' || x.text === long).map((x) => x.text.length).sort((x, y) => x - y);
    eq('Z4: a copy too long for a record stays in the script under a new id (both texts, ids unique)', [texts2(a), texts2(b), new Set(a.blocks.map((x) => x.id)).size === a.blocks.length, a.mergeConflicts?.length ?? 0], [[6, 20_000], [6, 20_000], true, 0]);
  }
  {
    // An image paragraph returned twice (#441): the picture counts as a difference too.
    const pic = (hex: string, size?: 50) => ({ src: `1.${hex.repeat(32)}`, w: 1600, h: 900, ...(size ? { size } : {}) });
    const ids = (q: Project) => q.blocks.filter((x) => x.text === 'Obraz.').map((x) => x.id);
    {
      const { a, b } = run('Obraz.', 'Obraz.', pic('a'), pic('a'));
      eq('#441: the same picture and caption: one paragraph, silently', [ids(a), ids(b), a.mergeConflicts?.length ?? 0], [['a3'], ['a3'], 0]);
    }
    {
      const { a, b } = run('Obraz.', 'Obraz.', pic('a'), pic('b'));
      const got = [...new Set(a.blocks.filter((x) => x.text === 'Obraz.').map((x) => x.img?.src))].sort();
      eq('#441: another picture, the same caption: both copies stay (the second under a new id), on both devices', [ids(a).length, ids(a).includes('a3'), new Set(ids(a)).size, ids(b).sort(), a.mergeConflicts?.length ?? 0], [2, true, 2, ids(a).sort(), 0]);
      eq('…both pictures are in the script', got, [pic('a').src, pic('b').src]);
    }
    {
      const { a } = run('Obraz.', 'Obraz.', pic('a'), pic('a', 50));
      eq('#441: the same picture at another width: both copies stay', ids(a).length, 2);
    }
  }
}

// ---- follow-ups (#355): sides, the Beat Board, the export and delete texts, text typed while stashed (Z6)
{
  const p = project();
  p.blocks = ok(omitScene(p, p.blocks, 's2', 1, nid)).script;
  const scenes = getScenes(p.blocks);
  eq('an omitted scene is marked in the scene list (only it)', scenes.map((s) => !!s.omitted), [false, true, false]);
  eq('…never among the scenes of sides', sidesScenes(scenes).map((s) => s.id), ['s1', 's3']);
  p.bible.entities.push({ id: 'e1', kind: 'character', name: 'Jana', description: '', category: '', aliases: [], images: [], updatedAt: 0 });
  p.bible.links.push({ id: 'l1', entityId: 'e1', sceneId: 's2', note: '' });
  eq('…a character linked only to it has no sides', sidesCharacters(sidesScenes(scenes), p.bible).some((c) => c.name === 'Jana'), false);
  eq('…not „without a card“ on the Beat Board', coverage(p.beatBoard, scenes).scenes.some((s) => s.id === 's2'), false);
  const cards = cardsForScenes(p.beatBoard, scenes, scenes.map((_, i) => ({ start: i * 10, length: 10 })), 60);
  eq('…no card made for it (no card titled OMITTED)', [cards.some((c) => c.sceneId === 's2'), cards.some((c) => c.title === OMITTED)], [false, false]);
  eq('…a scene titled OMITTED with text is an ordinary one', getScenes([B('h', 'scene', OMITTED), B('x', 'action', 'Text.')])[0].omitted, undefined);
  eq('the export says the stash stays out', stashExportNote(p), 'Odkladiště (1 položka) se neexportuje – zůstává jen v projektu. Vypuštěné scény mají ve výstupu jen řádek s číslem a „OMITTED“.');
  eq('…nothing to say without a stash', stashExportNote(project()), '');
  eq('…an OMITTED heading without a stash: only the line about it', stashExportNote({ blocks: [B('h', 'scene', OMITTED)] }), 'Vypuštěné scény mají ve výstupu jen řádek s číslem a „OMITTED“.');
  eq('…a heading typed as OMITTED by hand (nothing in the stash): deleting it deletes all of it', deleteSceneNote({ blocks: [B('h', 'scene', OMITTED), B('x', 'action', 'Text.')] }, 'h').startsWith('Smaže se záhlaví i celý obsah scény'), true);
  eq('deleting an omitted scene: its content stays in the stash', deleteSceneNote(p, 's2').startsWith('Smaže se jen záhlaví OMITTED. Obsah scény zůstane v odkladišti'), true);
  eq('…an ordinary scene: all of it, nothing into the stash', deleteSceneNote(p, 's1').startsWith('Smaže se záhlaví i celý obsah scény (do odkladiště se nepřesune'), true);
}
{
  // Z6: a collaborator moved a paragraph into the stash while this device typed into it.
  const before = project();
  const mine = before.blocks.map((b) => (b.id === 'a1' ? { ...b, text: 'Petr vaří kávu a píská.' } : { ...b }));
  const theirs = clone(before);
  theirs.blocks = cutRange(theirs.blocks, { id: 'a1', offset: 0 }, { id: 'a1', offset: 0 }, nid)!.script;
  ensureStash(theirs);
  addItem(theirs, [B('a1', 'action', 'Petr vaří kávu.')], '', 1, 'i1');
  const typed = typedIntoStashed(mine, before, theirs);
  eq('Z6: my text of a paragraph stashed meanwhile is found', typed.map((b) => [b.id, b.text]), [['a1', 'Petr vaří kávu a píská.']]);
  eq('…not when I typed nothing into it', typedIntoStashed(before.blocks, before, theirs), []);
  eq('…not for a paragraph that was in the stash already (my own move)', typedIntoStashed(mine, theirs, theirs), []);
  eq('…not for a paragraph still in the script', typedIntoStashed(mine, before, { blocks: mine, stash: theirs.stash }), []);
  // Kept as a new item with fresh ids: their stashed paragraph untouched, both texts survive.
  const r = addItem(theirs, typed, 'Psáno během odložení', 2, 'i2');
  const full = project();
  ensureStash(full).items.push(...Array.from({ length: STASH_ITEMS_MAX }, (_, i) => ({ id: `f${i}`, title: '', at: 0, o: i })));
  eq('…a full stash refuses a move, but takes the typed text (force – it exists nowhere else)', ['error' in addItem(full, typed, '', 3, 'x1'), 'item' in addItem(full, typed, '', 3, 'x2', true), normalizeProject(clone(full)).stash!.paras.some((x) => x.s === 'x2')], [true, true, true]);
  eq('…kept as a new item, theirs untouched (nothing overwritten)', ['item' in r, texts(itemBlocks(theirs, 'i1')), texts(itemBlocks(theirs, 'i2')), new Set(theirs.stash!.paras.map((x) => x.id)).size], [true, ['Petr vaří kávu.'], ['Petr vaří kávu a píská.'], 2]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
