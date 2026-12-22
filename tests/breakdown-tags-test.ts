// Scene breakdown with categories (#349, D-171): categories, marks in the text, the items of a scene,
// suggestions (Czech word forms), duplicates and merging, the history step (all or nothing), the file
// (normalizeProject), the shared document and the merge of two devices, the schedule and the budget.
import * as Y from 'yjs';
import { getScenes } from '../src/scenes';
import { newProject, normalizeProject, BD_MARKS_MAX, BUDGET_CATEGORIES, type Block, type Project } from '../src/types';
import { stableStringify, SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { link, newEntity, removeEntity } from '../src/bible';
import {
  acceptSuggestions,
  addCustomCat,
  addMark,
  allCats,
  applyBdStep,
  BD_CATEGORIES,
  bdEntries,
  catInfo,
  catOf,
  diffBd,
  duplicateGroups,
  entityScenes,
  markedScenes,
  mergeEntities,
  nameFromQuote,
  phraseStem,
  removeCustomCat,
  removeFromScene,
  removeMark,
  sceneItems,
  setCategory,
  stem,
  suggestMarks,
  suggestionChecked,
  tagSpan,
  trimAnchor,
} from '../src/breakdowntags';
import { sceneFacts } from '../src/schedule';
import { budgetLines } from '../src/budget';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });

const base = newProject([
  B('s1', 'scene', 'INT. KAVÁRNA - DEN'),
  B('a1', 'action', 'Petr položí pistoli na stůl. Venku stojí auto a štěká pes.'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', 'Kde je pistole?'),
  B('s2', 'scene', 'EXT. ULICE - NOC'),
  B('a2', 'action', 'Pistolí míří na auto. Výbuch.'),
]);
const scenes = getScenes(base.blocks);
const at = (p: Project, id: string, word: string) => {
  const t = p.blocks.find((b) => b.id === id)!.text;
  const s = t.indexOf(word);
  return { blockId: id, start: s, end: s + word.length, quote: word };
};

// ---- categories
{
  eq('the built-in set has the owner’s extended categories (Q1 b)', ['stunts', 'vfx', 'weapons', 'equipment'].every((id) => BD_CATEGORIES.some((c) => c.id === id)), true);
  eq('every built-in category has a unique key code', new Set(BD_CATEGORIES.map((c) => c.code)).size, BD_CATEGORIES.length);
  eq('no category key is a key the editor types with Ctrl (the mode uses them bare)', BD_CATEGORIES.every((c) => c.code && /^(Digit\d|Key[A-Z])$/.test(c.code)), true);
  const old = newEntity('prop', 'Kabát', { category: 'Kostým' });
  const extra = newEntity('character', 'Číšník', { category: 'komparz' });
  eq('an item from before D-171 reads its category from its kind and text', [catOf(old), catOf(extra), catOf(newEntity('location', 'Byt')), catOf(newEntity('prop', 'Hrnek'))], ['wardrobe', 'extras', 'location', 'props']);
  eq('a category of another kind is not taken (a prop never „cast“)', catOf(newEntity('prop', 'X', { bd: 'cast' })), 'props');
  const p = clone(base);
  const c = addCustomCat(p.bible, ' Drony ');
  eq('own category added', [p.bible.cats?.length, c && 'name' in c ? c.name : null], [1, 'Drony']);
  eq('the same name again (any case) finds it', [addCustomCat(p.bible, 'DRONY')?.id, p.bible.cats!.length], [p.bible.cats![0].id, 1]);
  eq('a built-in name finds the built-in one', (addCustomCat(p.bible, 'zbraně') as { id: string }).id, 'weapons');
  eq('own categories come after the built-in ones', allCats(p.bible).slice(-1)[0].label, 'Drony');
  const dron = newEntity('prop', 'Dron');
  p.bible.entities.push(dron);
  eq('setCategory to an own category', [setCategory(p.bible, dron.id, p.bible.cats![0].id), catOf(dron, p.bible)], [true, p.bible.cats![0].id]);
  const pes = newEntity('prop', 'Pes');
  p.bible.entities.push(pes);
  setCategory(p.bible, pes.id, 'stunts');
  eq('setCategory to a character category changes the kind', [pes.kind, catOf(pes, p.bible)], ['character', 'stunts']);
  eq('removing an own category returns its items to the derived one', [removeCustomCat(p.bible, p.bible.cats![0].id), catOf(dron, p.bible), p.bible.cats], [true, 'props', undefined]);
  eq('an own category of a missing list reads as derived', catOf(newEntity('prop', 'Y', { bd: 'kzzz' }), p.bible), 'props');
  eq('catInfo of an unknown id', catInfo('nope'), null);
}

// ---- marks, tagging, the items of a scene
{
  const p = clone(base);
  eq('trimAnchor takes off spaces and punctuation', trimAnchor({ blockId: 'a1', start: 10, end: 20, quote: ' pistoli, ' }), { blockId: 'a1', start: 11, end: 18, quote: 'pistoli' });
  eq('trimAnchor of punctuation only', trimAnchor({ blockId: 'a1', start: 0, end: 2, quote: '. ' }), null);
  eq('nameFromQuote: a word starts with a capital, a cue in capitals is title-cased', [nameFromQuote('pistoli'), nameFromQuote('PETR NOVÁK')], ['Pistoli', 'Petr Novák']);
  const r = tagSpan(p.bible, at(p, 'a1', 'pistoli'), 'weapons')!;
  eq('tagging creates the item in the Bible with its category (named by the text – no alias of the same name)', [r.created, r.entity.kind, r.entity.bd, r.entity.aliases, p.bible.marks?.length], [true, 'prop', 'weapons', [], 1]);
  const r2 = tagSpan(p.bible, at(p, 'a2', 'Pistolí'), 'weapons')!;
  eq('another word form finds the same item (stem)', [r2.created, r2.entity.id], [false, r.entity.id]);
  eq('the same span twice is not marked again', tagSpan(p.bible, at(p, 'a1', 'pistoli'), 'weapons'), null);
  eq('the item is in both scenes by its marks', [...(markedScenes(p, scenes).get(r.entity.id) ?? [])], ['s1', 's2']);
  const petr = newEntity('character', 'Petr', { aliases: ['PETR'] });
  p.bible.entities.push(petr);
  const loc = newEntity('location', 'Kavárna', { aliases: ['KAVÁRNA'] });
  p.bible.entities.push(loc);
  const hat = newEntity('prop', 'Klobouk', { bd: 'wardrobe' });
  p.bible.entities.push(hat);
  link(p.bible, 's1', hat.id);
  const items = sceneItems(p, scenes[0]);
  eq(
    'scene items: cast from the cue, the location from the heading, a linked costume, a marked weapon – in the order of the categories',
    items.map((i) => [i.entity.name, i.cat, i.linked, i.marks, i.detected]),
    [
      ['Petr', 'cast', false, 0, true],
      ['Kavárna', 'location', false, 0, true],
      ['Klobouk', 'wardrobe', true, 0, false],
      ['Pistoli', 'weapons', false, 1, false],
    ],
  );
  eq('entityScenes: marks, links, cues', [[...entityScenes(p, r.entity, scenes)].sort(), [...entityScenes(p, petr, scenes)], [...entityScenes(p, hat, scenes)]], [['s1', 's2'], ['s1'], ['s1']]);
  // A mark follows its text when the text around it is edited; gone when its text is gone.
  p.blocks[1].text = 'Nejdřív. ' + p.blocks[1].text;
  eq('a mark is re-anchored by its text', sceneItems(p, scenes[0]).find((i) => i.entity.id === r.entity.id)?.marks, 1);
  eq('removeFromScene removes its link and its marks in that scene only', [removeFromScene(p, scenes[0], r.entity.id), p.bible.marks?.length, sceneItems(p, scenes[0]).some((i) => i.entity.id === r.entity.id)], [true, 1, false]);
  eq('removeFromScene of a linked item', [removeFromScene(p, scenes[0], hat.id), p.bible.links.length], [true, 0]);
  const id = p.bible.marks![0].id;
  eq('removeMark', [removeMark(p.bible, id), p.bible.marks], [true, undefined]);
  // removeEntity takes its marks along
  tagSpan(p.bible, at(p, 'a2', 'auto'), 'vehicles');
  const car = p.bible.entities.find((e) => e.name === 'Auto')!;
  removeEntity(p.bible, car.id);
  eq('removing an item removes its marks', p.bible.marks, undefined);
  // The cap
  const q = clone(base);
  q.bible.marks = Array.from({ length: BD_MARKS_MAX }, (_, i) => ({ id: `m${i}`, blockId: 'a1', start: 0, end: 4, quote: 'Petr', entityId: 'x' }));
  eq('a full list takes no more marks', addMark(q.bible, at(q, 'a1', 'auto'), 'x'), null);
}

// ---- suggestions (Q2 a: the Bible and a built-in dictionary; confirmed only)
{
  eq('Czech word forms share a stem', [stem('pistole'), stem('pistoli'), stem('Pistolí'), stem('auto'), stem('auta')], ['pistol', 'pistol', 'pistol', 'aut', 'aut']);
  eq('phraseStem of more words', phraseStem('Starého golfu'), 'stareh golf');
  const p = clone(base);
  const s1 = suggestMarks(p, scenes, 's1');
  // Contains (the dictionary may grow – D-138): these words, each in its category, none from the dialogue.
  const has = (l: typeof s1, q: string, cat: string) => l.some((s) => s.quote === q && s.cat === cat);
  eq('scene 1: words of the dictionary in the action', [has(s1, 'pistoli', 'weapons'), has(s1, 'auto', 'vehicles'), has(s1, 'pes', 'animals')], [true, true, true]);
  eq('… never from the dialogue', s1.some((s) => s.blockId === 'd1'), false);
  eq('nothing is marked by suggesting', p.bible.marks, undefined);
  const golf = newEntity('prop', 'Golf', { bd: 'vehicles', aliases: ['auto'] });
  p.bible.entities.push(golf);
  const s2 = suggestMarks(p, scenes, 's2');
  eq('a Bible item takes the word before the dictionary', s2.find((s) => s.quote === 'auto')?.entityId, golf.id);
  eq('the whole script', suggestMarks(p, scenes, null).length, s1.length + s2.length);
  eq('without the dictionary only the Bible', suggestMarks(p, scenes, null, false).map((s) => s.quote), ['auto', 'auto']);
const both = suggestMarks(p, scenes, null);
eq('checked in advance: only the Bible’s suggestions, never the dictionary’s (owner after G4)', [both.filter(suggestionChecked).every((s) => s.entityId === golf.id), both.filter(suggestionChecked).length, both.some((s) => !s.entityId && suggestionChecked(s))], [true, 2, false]);
  const all = suggestMarks(p, scenes, null);
  const n = acceptSuggestions(p.bible, all);
  eq('accepted: the marks, a new item per word once (both forms of „pistole“ – one item)', [n, p.bible.entities.filter((e) => e.bd === 'weapons').length], [all.length, 1]);
  eq('marked text is not suggested again', suggestMarks(p, scenes, null), []);
  eq('a limit', suggestMarks(clone(base), scenes, null, true, 2).length, 2);
  // A full list: no item is created without its mark
  const f = clone(base);
  f.bible.marks = Array.from({ length: BD_MARKS_MAX }, (_, i) => ({ id: `m${i}`, blockId: 'a1', start: 0, end: 4, quote: 'Petr', entityId: 'x' }));
  eq('a full list: nothing accepted, no item left without a mark', [acceptSuggestions(f.bible, suggestMarks(clone(base), scenes, null)), f.bible.entities.length], [0, 0]);
}

// ---- names of people and places match exactly (Jan ≠ Jana), things by word forms
{
  const p = clone(base);
  const jan = newEntity('character', 'Jan');
  p.bible.entities.push(jan, newEntity('character', 'Jana'), newEntity('location', 'Brno'), newEntity('location', 'Brna'));
  eq('no duplicates among people / places of other names', duplicateGroups(p.bible), []);
  p.bible.entities.push(newEntity('character', 'JAN'));
  eq('… the same name in other case and diacritics is a duplicate', duplicateGroups(p.bible).map((g) => g.map((e) => e.name)), [['Jan', 'JAN']]);
  const t = newProject([B('s1', 'scene', 'INT. BYT - DEN'), B('a1', 'action', 'Přijde Jana.')]);
  t.bible.entities.push(newEntity('character', 'Jan'));
  const r = tagSpan(t.bible, { blockId: 'a1', start: 7, end: 11, quote: 'Jana' }, 'cast')!;
  eq('tagging „Jana“ never joins „Jan“', [r.created, r.entity.name], [true, 'Jana']);
}

// ---- duplicates and merging
{
  const p = clone(base);
  const a = newEntity('prop', 'Pistole', { description: 'Stará', dayRate: 500 });
  const b = newEntity('prop', 'pistolí', { description: 'Rezavá', images: ['data:image/png;base64,AA'] });
  const c = newEntity('character', 'Pistole'); // another kind – never the same item
  p.bible.entities.push(a, b, c);
  link(p.bible, 's1', a.id);
  link(p.bible, 's1', b.id);
  link(p.bible, 's2', b.id);
  addMark(p.bible, at(p, 'a2', 'Pistolí'), b.id);
  p.research = { refs: [], cites: [], notes: [{ id: 'n1', title: 'X', text: '', links: [{ k: 'ent', id: b.id }, { k: 'ent', id: a.id }], created: '', updated: '' }] } as unknown as Project['research'];
  p.beatBoard.beats.push({ id: 'bt1', title: 'T', text: '', color: '', laneId: '', start: 0, length: 1 } as Project['beatBoard']['beats'][number]);
  p.beatBoard.canvas = { ...(p.beatBoard.canvas ?? {}), tags: { bt1: { e: [b.id] } } } as Project['beatBoard']['canvas'];
  eq('duplicate groups: forms of one name in one kind', duplicateGroups(p.bible).map((g) => g.map((e) => e.name)), [['Pistole', 'pistolí']]);
  const before = bdEntries(p);
  eq('merge', mergeEntities(p, a.id, b.id), true);
  const kept = p.bible.entities.find((e) => e.id === a.id)!;
  eq('merged: names as aliases, descriptions, images, the rate kept', [kept.aliases, kept.description, kept.images.length, kept.dayRate], [['pistolí'], 'Stará\n\nRezavá', 1, 500]);
  eq('merged: scenes without a double link, the mark re-pointed', [p.bible.links.map((l) => [l.sceneId, l.entityId]), p.bible.marks?.map((m) => m.entityId)], [[['s1', a.id], ['s2', a.id]], [a.id]]);
  eq('merged: the research note’s links once, the card’s tag', [p.research!.notes[0].links, p.beatBoard.canvas!.tags!.bt1.e], [[{ k: 'ent', id: a.id }], [a.id]]);
  eq('merged: the other item gone', p.bible.entities.some((e) => e.id === b.id), false);
  eq('merging an item with itself does nothing', mergeEntities(p, a.id, a.id), false);
  // Nothing lost: every image, a link's note, one mark per span
  const q = clone(base);
  const img = (i: number) => `data:image/png;base64,A${i}`;
  const x = newEntity('prop', 'Kufr', { images: Array.from({ length: 8 }, (_, i) => img(i)) });
  const y = newEntity('prop', 'kufru', { images: Array.from({ length: 8 }, (_, i) => img(i + 8)) });
  q.bible.entities.push(x, y);
  q.bible.links.push({ id: 'lx', sceneId: 's1', entityId: x.id, note: 'Hnědý' }, { id: 'ly', sceneId: 's1', entityId: y.id, note: 'Otlučený' });
  addMark(q.bible, at(q, 'a1', 'auto'), x.id);
  addMark(q.bible, at(q, 'a1', 'auto'), y.id);
  mergeEntities(q, x.id, y.id);
  eq('merged: all 16 images, the notes joined, one mark of the span', [x.images.length, q.bible.links.map((l) => l.note), q.bible.marks?.length], [16, ['Hnědý\nOtlučený'], 1]);
  // History: one step, undone and redone exactly
  const step = diffBd(before, bdEntries(p))!;
  const after = stableStringify(p.bible);
  eq('undo of the merge', [applyBdStep(p, step, 'undo'), p.bible.entities.map((e) => e.name), p.research!.notes[0].links.length, p.beatBoard.canvas!.tags!.bt1.e], [true, ['Pistole', 'pistolí', 'Pistole'], 2, [b.id]]);
  eq('redo of the merge', [applyBdStep(p, step, 'redo'), stableStringify(p.bible)], [true, after]);
  applyBdStep(p, step, 'undo');
  eq('undo of the merge brings the other item’s images back', p.bible.entities.find((e) => e.id === b.id)?.images, ['data:image/png;base64,AA']);
}

// ---- history: all or nothing (D-140)
{
  const p = clone(base);
  const e0 = bdEntries(p);
  tagSpan(p.bible, at(p, 'a1', 'pistoli'), 'weapons');
  const step = diffBd(e0, bdEntries(p))!;
  eq('undo of a tag removes the mark and the new item', [applyBdStep(p, step, 'undo'), p.bible.entities.length, p.bible.marks], [true, 0, undefined]);
  eq('redo brings them back', [applyBdStep(p, step, 'redo'), p.bible.entities.length, p.bible.marks?.length], [true, 1, 1]);
  // A collaborator renamed the item meanwhile: the undo is skipped, nothing changes.
  p.bible.entities[0].name = 'Revolver';
  const snap = JSON.stringify(p.bible);
  eq('changed meanwhile: skipped', [applyBdStep(p, step, 'undo'), JSON.stringify(p.bible)], [false, snap]);
  // An own category and the category of an item
  const q = clone(base);
  const e1 = bdEntries(q);
  addCustomCat(q.bible, 'Drony');
  const s1 = diffBd(e1, bdEntries(q))!;
  eq('undo of an own category', [applyBdStep(q, s1, 'undo'), q.bible.cats], [true, undefined]);
  eq('no change – no step', diffBd(bdEntries(q), bdEntries(q)), null);
  // A collaborator's mark of the item the undo would remove: skipped, the mark stays (never taken along)
  const c = clone(base);
  const c0 = bdEntries(c);
  const made = tagSpan(c.bible, at(c, 'a1', 'pistoli'), 'weapons')!;
  const cs = diffBd(c0, bdEntries(c))!;
  addMark(c.bible, at(c, 'a2', 'Pistolí'), made.entity.id); // theirs, not in the step
  const csnap = JSON.stringify(c.bible);
  eq('undo that would delete a collaborator’s mark: skipped, nothing changes', [applyBdStep(c, cs, 'undo'), JSON.stringify(c.bible)], [false, csnap]);
  // A collaborator put an item into the own category the undo would remove
  const k = clone(base);
  const k0 = bdEntries(k);
  const own = addCustomCat(k.bible, 'Drony')!;
  const ks = diffBd(k0, bdEntries(k))!;
  k.bible.entities.push(newEntity('prop', 'Dron', { bd: own.id }));
  eq('undo of an own category in use: skipped', [applyBdStep(k, ks, 'undo'), k.bible.cats?.length], [false, 1]);
}

// ---- the file: kept on load, nothing lost, dangling marks dropped (D-020: no migration)
{
  const p = clone(base);
  const r = tagSpan(p.bible, at(p, 'a1', 'pistoli'), 'weapons')!;
  addCustomCat(p.bible, 'Drony');
  const n = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('normalize keeps marks, own categories and the category of an item', [n.bible.marks, n.bible.cats, n.bible.entities[0].bd], [p.bible.marks, p.bible.cats, 'weapons']);
  const bad = JSON.parse(JSON.stringify(p));
  bad.bible.marks.push({ id: 'mx', blockId: 'a1', start: 0, end: 4, quote: 'Petr', entityId: 'gone' }, { id: 'my', blockId: 'a1', start: 5, end: 2, quote: 'x', entityId: r.entity.id }, 'junk');
  bad.bible.cats.push({ id: 'kx', name: '' }, { id: 'ky', name: 'x'.repeat(200) });
  const m = normalizeProject(bad);
  eq('a mark of a missing item, a broken mark and junk are dropped', m.bible.marks?.map((x) => x.id), [p.bible.marks![0].id]);
  eq('an unnamed category is dropped, a long name cut', [m.bible.cats?.length, (m.bible.cats?.[1]?.name.length ?? 0) <= 40], [2, true]);
  // Marks of missing items are dropped before the cap; two devices' marks above the cap of adding are kept.
  const many = JSON.parse(JSON.stringify(p));
  many.bible.marks = [
    ...Array.from({ length: 50 }, (_, i) => ({ id: `a${i}`, blockId: 'a1', start: 0, end: 4, quote: 'Petr', entityId: 'gone' })),
    ...Array.from({ length: BD_MARKS_MAX + 10 }, (_, i) => ({ id: `z${i}`, blockId: 'a1', start: 0, end: 4, quote: 'Petr', entityId: r.entity.id })),
  ];
  eq('read: orphans dropped first, nothing valid cut at the cap of adding', normalizeProject(many).bible.marks?.length, BD_MARKS_MAX + 10);
  const old = normalizeProject(JSON.parse(JSON.stringify(base)));
  eq('a project without a breakdown reads as before (no new keys)', [Object.keys(old.bible).sort(), 'marks' in old.bible, 'cats' in old.bible], [['entities', 'links'], false, false]);
}

// ---- the shared document and the merge of two devices
{
  const p = clone(base);
  tagSpan(p.bible, at(p, 'a1', 'pistoli'), 'weapons');
  addCustomCat(p.bible, 'Drony');
  const a = new SyncEngine();
  a.seed(p);
  const b = new SyncEngine();
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const rb = b.read(clone(base)).bible;
  eq('a replica reads marks, own categories and categories', [rb.marks, rb.cats, rb.entities[0].bd], [p.bible.marks, p.bible.cats, 'weapons']);
  // Concurrent: A tags „auto“, B tags „pes“ and adds a category
  const pa = a.read(clone(base));
  const pb = b.read(clone(base));
  tagSpan(pa.bible, at(pa, 'a1', 'auto'), 'vehicles');
  tagSpan(pb.bible, at(pb, 'a1', 'pes'), 'animals');
  addCustomCat(pb.bible, 'Pyro');
  a.pushData(pa);
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const xa = a.read(clone(base)).bible;
  const xb = b.read(clone(base)).bible;
  eq('concurrent marks converge', JSON.stringify(xa), JSON.stringify(xb));
  eq('both marks and both categories kept', [xa.marks?.length, xa.cats?.map((c) => c.name)], [3, ['Drony', 'Pyro']]);
  // The order of own categories travels (moved on one replica, read on the other)
  const pc = a.read(clone(base));
  pc.bible.cats = [...pc.bible.cats!].reverse();
  a.pushData(pc);
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the order of own categories on the other replica', b.read(clone(base)).bible.cats?.map((c) => c.name), pc.bible.cats.map((c) => c.name));
  // Offline on two devices, merged from files
  const l = clone(p);
  const r = clone(p);
  tagSpan(l.bible, at(l, 'a2', 'auto'), 'vehicles');
  setCategory(r.bible, r.bible.entities[0].id, 'props');
  addCustomCat(r.bible, 'Pyro');
  const m = merge3(p, l, r).project;
  eq('merge3 keeps a mark from one side and the category and own category from the other', [m.bible.marks?.length, m.bible.entities[0].bd, m.bible.cats?.map((c) => c.name)], [2, 'props', ['Drony', 'Pyro']]);
  // Both devices changed the same item's category / a mark's item differently: one wins, the other is a conflict
  const l2 = clone(p);
  const r2 = clone(p);
  setCategory(l2.bible, l2.bible.entities[0].id, 'props');
  setCategory(r2.bible, r2.bible.entities[0].id, 'sfx');
  const other = newEntity('prop', 'Jiná');
  l2.bible.entities.push(other);
  r2.bible.entities.push(JSON.parse(JSON.stringify(other)));
  l2.bible.marks![0].entityId = other.id;
  const m2 = merge3(p, l2, r2).project;
  const fields = (m2.mergeConflicts ?? []).map((c) => `${c.place?.col}.${c.place?.field}`);
  eq('both devices changed one item’s category: one wins, the other a conflict of „bd“', [fields.some((f) => f.endsWith('.bd')), m2.bible.entities[0].bd !== undefined], [true, true]);
  const r3 = clone(p);
  const l3 = clone(p);
  const o3 = newEntity('prop', 'Třetí');
  l3.bible.entities.push(o3);
  r3.bible.entities.push(JSON.parse(JSON.stringify(o3)));
  const o4 = newEntity('prop', 'Čtvrtá');
  l3.bible.entities.push(o4);
  r3.bible.entities.push(JSON.parse(JSON.stringify(o4)));
  l3.bible.marks![0].entityId = o3.id;
  r3.bible.marks![0].entityId = o4.id;
  const m3 = merge3(p, l3, r3).project;
  eq('… and of the item a mark belongs to (reported, not silent)', (m3.mergeConflicts ?? []).some((c) => c.place?.col === 'bmark'), true);
}

// ---- the schedule and the budget use the breakdown
{
  const p = clone(base);
  const r = tagSpan(p.bible, at(p, 'a2', 'auto'), 'vehicles')!;
  r.entity.dayRate = 1000;
  const facts = sceneFacts(scenes[1], p.blocks, p.pageSize, p.bible);
  eq('the schedule lists the scene’s items by category', facts.items, [{ cat: 'vehicles', label: 'Vozidla', names: ['Auto'] }]);
  p.schedule.days.push({ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'i1', sceneId: 's2' }] } as Project['schedule']['days'][number]);
  const lines = budgetLines(p, scenes);
  const line = lines.find((x) => x.id === 'auto:' + r.entity.id);
  eq('the budget has a line for a marked item with a day rate (equipment)', [!!line, line?.category], [true, 'equipment']);
  const coat = tagSpan(p.bible, at(p, 'a2', 'Výbuch'), 'wardrobe')!;
  coat.entity.dayRate = 200;
  eq('… its budget category by the breakdown’s (Kostýmy → kostýmy a masky), not by its kind', budgetLines(p, scenes).find((x) => x.id === 'auto:' + coat.entity.id)?.category, 'wardrobe');
  eq('… masks too, in the same own group, not the crew (owner after G4)', [catInfo('makeup', p.bible)?.budget, catInfo('wardrobe', p.bible)?.budget], ['wardrobe', 'wardrobe']);
  eq('… the group is in the budget, after the crew', BUDGET_CATEGORIES.map((c) => c.id).indexOf('wardrobe') - BUDGET_CATEGORIES.map((c) => c.id).indexOf('crew'), 1);
  // A character marked in a scene without its cue joins the cast; an extra is listed with the items
  const q = clone(base);
  tagSpan(q.bible, at(q, 'a2', 'auto'), 'cast');
  tagSpan(q.bible, at(q, 'a2', 'Výbuch'), 'extras');
  const f2 = sceneFacts(scenes[1], q.blocks, q.pageSize, q.bible);
  eq('a marked cast member in the cast, an extra among the items', [f2.cast, f2.items?.map((x) => [x.cat, x.names])], [['Auto'], [['extras', ['Výbuch']]]]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
