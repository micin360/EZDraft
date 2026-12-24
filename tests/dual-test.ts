// Dual dialogue (#350, D-170): the pairs and what „Udělat / Zrušit dvojitý“ changes, the data (normalizeProject,
// the shared document, merging files, Zpět over a collaborator's change), pagination (a pair as tall as its
// taller column, kept whole, or broken per column with the rule splitDual), Fountain „^“ and FDX
// <DualDialogue> both ways, the schedule's eighths, the step of the page rules and the CSS geometry.
import * as Y from 'yjs';
import { SyncEngine } from '../src/cloud/engine';
import { workPrint } from '../src/cloud/ownersync';
import { DUAL_COL, DUAL_GEOMETRY, DUAL_RIGHT, dualPairs, dualSides, dualToggle, dualWidth } from '../src/dual';
import { parseFdx, toFdx } from '../src/fdx';
import { parseFountain, toFountain } from '../src/fountain';
import { layoutToScript, type LayoutLine } from '../src/layoutimport';
import { bulkTargets, lineLabel, placeLabel, resolveConflict, valueConflictId, valueHash, viewConflict } from '../src/conflicts';
import { shownVersion } from '../src/conflictwords';
import { merge3, mergeNotice } from '../src/local/merge';
import { restructurePlan } from '../src/local/mergesplit';
import { applyLayoutStep, dualSplitStep } from '../src/pagelayout';
import { blockHeights, contdCue, pageRules, paginate, paginateLines, textLines, type PageRules } from '../src/paginate';
import { sceneEighths } from '../src/schedule';
import { getScenes } from '../src/scenes';
import { scriptStats } from '../src/scriptstats';
import { diffVersions } from '../src/versiondiff';
import { scriptText } from '../src/scripttext';
import { rebaseStep, sameBlocks } from '../src/undorebase';
import { cleanPageLayout, emptyMeta, newProject, normalizeConflicts, normalizeProject, type Block, type ElementType, type MergeConflict } from '../src/types';
import { declMap, readStyle, rules } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
let n = 0;
type Row = [ElementType, string] | [ElementType, string, 1];
const bl = (rows: Row[]): Block[] => rows.map(([type, text, dual]) => ({ id: `b${++n}`, type, text, ...(dual ? { dual } : {}) }));
const lines = (k: number, p: string) => Array.from({ length: k }, (_, i) => `${p}${i + 1}`).join('\n');

// ---- the pairs
{
  const s = bl([['character', 'ANNA'], ['dialogue', 'Ahoj.'], ['character', 'BOB', 1], ['parenthetical', '(tiše)'], ['dialogue', 'Čau.'], ['action', 'Odejdou.']]);
  eq('a marked cue right after a speech: a pair', dualPairs(s), [{ start: 0, mid: 2, end: 5 }]);
  eq('… the columns', dualSides(s), ['l', 'l', 'r', 'r', 'r', undefined]);
  eq('a mark with no speech right before it: none', dualPairs(bl([['action', 'x'], ['character', 'BOB', 1], ['dialogue', 'Čau.']])), []);
  eq('a mark after action between: none', dualPairs(bl([['character', 'A'], ['dialogue', 'a'], ['action', 'x'], ['character', 'B', 1], ['dialogue', 'b']])), []);
  eq('never a third column', dualPairs(bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B', 1], ['dialogue', 'b'], ['character', 'C', 1], ['dialogue', 'c']])), [{ start: 0, mid: 2, end: 4 }]);
  eq('two pairs one after another', dualPairs(bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B', 1], ['dialogue', 'b'], ['character', 'C'], ['dialogue', 'c'], ['character', 'D', 1], ['dialogue', 'd']])).length, 2);
  eq('a working note inside / after a speech belongs to its column', dualPairs(bl([['character', 'A'], ['note', 'n'], ['dialogue', 'a'], ['note', 'n2'], ['character', 'B', 1], ['dialogue', 'b'], ['note', 'n3'], ['action', 'x']])), [{ start: 0, mid: 4, end: 7 }]);
  eq('a cue alone (no dialogue yet) pairs too', dualPairs(bl([['character', 'A'], ['character', 'B', 1]])), [{ start: 0, mid: 1, end: 2 }]);
  eq('column widths: 20 / 22 / 28 characters', [dualWidth('character'), dualWidth('parenthetical'), dualWidth('dialogue')], [20, 22, 28]);
}

// ---- „Udělat / Zrušit dvojitý“
{
  const s = bl([['scene', 'INT. A - DEN'], ['character', 'ANNA'], ['dialogue', 'Ahoj.'], ['character', 'BOB'], ['parenthetical', '(tiše)'], ['dialogue', 'Čau.'], ['action', 'x'], ['character', 'CYRIL'], ['dialogue', 'c']]);
  eq('caret in the second speech: paired with the one before (it goes right)', dualToggle(s, 4), { cue: 3, make: true });
  eq('caret in the first speech: paired with the one after', dualToggle(s, 2), { cue: 3, make: true });
  eq('a selection over both speeches', dualToggle(s, 2, 4), { cue: 3, make: true });
  eq('a selection beyond the speeches: nothing', dualToggle(s, 2, 6), null);
  eq('a speech alone: nothing', dualToggle(s, 8), null);
  eq('in action / a heading: nothing', [dualToggle(s, 6), dualToggle(s, 0)], [null, null]);
  const p = s.map((b, i) => (i === 3 ? { ...b, dual: 1 as const } : b));
  eq('in a pair (either column): break it', [dualToggle(p, 1), dualToggle(p, 5), dualToggle(p, 2, 4)], [{ cue: 3, make: false }, { cue: 3, make: false }, { cue: 3, make: false }]);
  const three = bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B', 1], ['dialogue', 'b'], ['character', 'C'], ['dialogue', 'c']]);
  eq('a speech after a pair: not a third column', dualToggle(three, 5), null);
  eq('a selection from a pair on: breaks that pair', dualToggle(three, 3, 5), { cue: 2, make: false });
  const before = bl([['action', 'x'], ['character', 'A'], ['dialogue', 'a'], ['character', 'B'], ['dialogue', 'b'], ['character', 'C', 1], ['dialogue', 'c']]);
  eq('a speech alone right before a pair: nothing (never a third column)', dualToggle(before, 2), null);
}

// ---- the data
{
  const raw = { blocks: [{ id: 'a', type: 'character', text: 'A' }, { id: 'b', type: 'character', text: 'B', dual: 1 }, { id: 'c', type: 'action', text: 'x', dual: 1 }, { id: 'd', type: 'character', text: 'D', dual: true }] };
  const p = normalizeProject(JSON.parse(JSON.stringify(raw)));
  eq('normalizeProject keeps the mark only on a cue, only as 1', p.blocks.map((b) => b.dual ?? 0), [0, 1, 0, 0]);
  eq('a file without marks opens as before', normalizeProject({ blocks: [{ id: 'a', type: 'character', text: 'A' }] }).blocks, [{ id: 'a', type: 'character', text: 'A' }]);
  eq('the rule splitDual kept by the validation', [cleanPageLayout({ top: 1, bottom: 1, lpi: 6, splitDual: true })?.splitDual, cleanPageLayout({ top: 1, bottom: 1, lpi: 6, splitDual: 'yes' })], [true, undefined]);
}

// ---- shared document: the mark goes to a collaborator and comes back from them
{
  const p = { ...newProject(), blocks: bl([['character', 'ANNA'], ['dialogue', 'a'], ['character', 'BOB'], ['dialogue', 'b']]) };
  const a = new SyncEngine();
  a.seed(p);
  const b = new Y.Doc();
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
  const updates: Uint8Array[] = [];
  a.doc.on('update', (u: Uint8Array) => updates.push(u));
  const blocks = a.read(p).blocks.map((x) => ({ ...x }));
  blocks[2].dual = 1;
  a.pushBlocks(blocks);
  for (const u of updates) Y.applyUpdate(b, u);
  eq("the collaborator's document has the mark", b.getArray<Y.Map<unknown>>('blocks').toArray().map((m) => m.get('dual') ?? 0), [0, 0, 1, 0]);
  eq('read back with the mark', a.read(p).blocks.map((x) => x.dual ?? 0), [0, 0, 1, 0]);
  // The collaborator breaks it: back here without the mark.
  const theirs = b.getArray<Y.Map<unknown>>('blocks').get(2);
  const back: Uint8Array[] = [];
  b.on('update', (u: Uint8Array) => back.push(u));
  b.transact(() => theirs.delete('dual'));
  for (const u of back) Y.applyUpdate(a.doc, u);
  eq("a collaborator's break comes back", a.read(p).blocks.map((x) => x.dual ?? 0), [0, 0, 0, 0]);
  const again = a.read(p).blocks.map((x) => ({ ...x }));
  a.pushBlocks(again);
  eq('… never written back (not my change)', b.getArray<Y.Map<unknown>>('blocks').get(2).get('dual'), undefined);
}

// ---- merging files and Zpět next to a collaborator
{
  const base = { ...newProject(), blocks: bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B'], ['dialogue', 'b']]) };
  const local = { ...base, blocks: base.blocks.map((b, i) => (i === 2 ? { ...b, dual: 1 as const } : b)) };
  const remote = { ...base, blocks: base.blocks.map((b, i) => (i === 1 ? { ...b, text: 'a!' } : b)) };
  const m = merge3(base, local, remote);
  eq('merge: the mark made here and their text both kept', [m.project.blocks[2].dual ?? 0, m.project.blocks[1].text], [1, 'a!']);
  const m2 = merge3(local, remote, local);
  eq('merge: the mark broken on one side stays broken', m2.project.blocks[2].dual ?? 0, 0);
  eq('a mark makes another script (sameBlocks)', sameBlocks(base.blocks, local.blocks), false);
  const r = rebaseStep(base.blocks, local.blocks, remote.blocks);
  eq('Zpět / Znovu of a mark next to their text edit', r?.map((b) => [b.text, b.dual ?? 0]), [['A', 0], ['a!', 0], ['B', 1], ['b', 0]]);
}

// ---- G4: the owner's file print, a cue made another type at once with the mark
{
  const p = { ...newProject(), blocks: bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B'], ['dialogue', 'b']]) };
  const q = { ...p, blocks: p.blocks.map((b, i) => (i === 2 ? { ...b, dual: 1 as const } : b)) };
  eq("the owner's file print sees the mark (a file changed only in it is no „same“)", workPrint(p) === workPrint(q), false);
  const base = [{ id: 'c', type: 'character' as const, text: 'BOB' }];
  const r = rebaseStep(base, [{ ...base[0], dual: 1 }], [{ ...base[0], type: 'action' }]);
  eq('Zpět / Znovu of a mark on a cue a collaborator made action: no hidden mark', r, [{ id: 'c', type: 'action', text: 'BOB' }]);
  const r2 = rebaseStep([{ ...base[0], dual: 1 }], base, [{ ...base[0], type: 'action' }]);
  eq('… Znovu of making the mark there: no hidden mark either', r2, [{ id: 'c', type: 'action', text: 'BOB' }]);
  const a = new SyncEngine();
  a.seed(q);
  const m = a.doc.getArray<Y.Map<unknown>>('blocks').get(2);
  a.doc.transact(() => m.set('type', 'action'));
  const shown = a.read(q).blocks.map((x) => ({ ...x }));
  eq('a mark left on an element made action is not read', shown[2].dual, undefined);
  a.pushBlocks(shown);
  eq('… and removed from the shared document (never comes back with the type)', m.get('dual'), undefined);
}

// ---- follow-ups: a join in a merge, the comparison of versions, the characters' eighths
{
  // A join on one side; the other side changed only the joined element's colour / mark: no join planned
  // (the field would be lost in it). The same with nothing changed there: joined.
  const P = (blocks: Block[]) => ({ ...newProject(), blocks });
  const base = P([{ id: 'a', type: 'action', text: 'Začátek.' }, { id: 'd1', type: 'action', text: 'Petr sedí u okna.' }, { id: 'd2', type: 'action', text: 'Jana stojí u dveří.' }, { id: 'z', type: 'action', text: 'Konec.' }]);
  const joined = P([base.blocks[0], { ...base.blocks[1], text: 'Petr sedí u okna. Jana stojí u dveří.' }, base.blocks[3]]);
  const coloured = P(base.blocks.map((b) => (b.id === 'd2' ? { ...b, color: '#e5484d' } : b)));
  const cues = P([{ id: 'a', type: 'action', text: 'Začátek.' }, { id: 'c1', type: 'character', text: 'ANNA' }, { id: 'c2', type: 'character', text: 'BOB' }, { id: 'z', type: 'dialogue', text: 'Ahoj.' }]);
  const cuesJoined = P([cues.blocks[0], { ...cues.blocks[1], text: 'ANNA BOB' }, cues.blocks[3]]);
  const marked = P(cues.blocks.map((b) => (b.id === 'c2' ? { ...b, dual: 1 as const } : b)));
  const regions = (b: typeof base, l: typeof base, r: typeof base) => restructurePlan(b, l, r).regions.length;
  eq('merge: a join planned when the other side kept the element as it was', [regions(base, joined, base), regions(cues, cuesJoined, cues)], [1, 1]);
  eq('merge: no join when the other side changed its colour (both orders)', [regions(base, joined, coloured), regions(base, coloured, joined)], [0, 0]);
  eq('merge: no join when the other side changed its dual mark (both orders)', [regions(cues, cuesJoined, marked), regions(cues, marked, cuesJoined)], [0, 0]);

  // The owner's decision (2026-12-22, option 2): the join wins, the colour / mark set on the other side is
  // told after the merge and kept as a record – never lost silently. Both orders: set there / set here.
  const sum = (r: ReturnType<typeof merge3>) => ({
    texts: r.project.blocks.map((b) => b.text),
    recs: r.report.found.map((c) => [c.place?.item, c.place?.field, c.other]),
    lostEdits: r.report.lostEdits,
    lostFields: r.report.lostFields,
    total: r.report.total,
  });
  const joinedTexts = ['Začátek.', 'Petr sedí u okna. Jana stojí u dveří.', 'Konec.'];
  eq('join here, colour there: joined, the colour told as set there', sum(merge3(base, joined, coloured)), { texts: joinedTexts, recs: [['d2', 'color', '#e5484d']], lostEdits: 0, lostFields: { here: 0, there: 1, records: 1, color: true, dual: false }, total: 1 });
  eq('colour here, join there: joined, the colour told as set here', sum(merge3(base, coloured, joined)), { texts: joinedTexts, recs: [['d2', 'color', '#e5484d']], lostEdits: 0, lostFields: { here: 1, there: 0, records: 1, color: true, dual: false }, total: 1 });
  // Which line it was on, and the change in words (#618).
  {
    const heads = P([{ id: 's0', type: 'scene', text: 'INT. BYT – DEN' }, { id: 'a0', type: 'action', text: 'Petr čeká.' }, { id: 's1', type: 'scene', text: 'EXT. ULICE – NOC' }, { id: 'z', type: 'action', text: 'Konec.' }]);
    const joinedHead = P([heads.blocks[0], { ...heads.blocks[1], text: 'Petr čeká. EXT. ULICE – NOC' }, heads.blocks[3]]);
    const lined = P(heads.blocks.map((b) => (b.id === 's1' ? { ...b, color: 'a' } : b)));
    for (const [name, r] of [['set there', merge3(heads, joinedHead, lined)], ['set here', merge3(heads, lined, joinedHead)]] as const) {
      const c = r.report.found[0];
      const p = r.project;
      const line = p.beatBoard.lanes.find((l) => l.id === 'a' || l.aka?.includes('a'))!;
      line.name = 'Pomsta';
      const kept = JSON.parse(JSON.stringify(p.mergeConflicts)) as unknown;
      eq(`#618 ${name}: one record, which line and which plot line in words`, [r.report.found.length, placeLabel(p, c), shownVersion(p, c, c.other!)], [1, 'Hlavička scény „EXT. ULICE – NOC“ · dějová linka', 'Dějová linka: Pomsta']);
      eq(`#618 ${name}: the value itself stays in the record, reading keeps it`, [c.other, normalizeConflicts(kept)], ['a', kept]);
      const v = viewConflict(p, c);
      eq(`#618 ${name}: told what happened, nothing to use, can be marked with the others`, [v.canUseOther, /smazán nebo spojen s jiným/.test(v.why ?? ''), bulkTargets(p, [c], 'stale').length, resolveConflict(p, c.id, 'done').ok], [false, true, 1, true]);
      line.name = '';
      const noLine = { ...c, other: 'x9' };
      eq(`#618 ${name}: a line without a name, a line that is gone`, [shownVersion(p, c, 'a'), shownVersion(p, noLine, 'x9')], ['Dějová linka: Bez názvu', 'Dějová linka: smazaná linka']);
      const again = P([...p.blocks, { ...heads.blocks[2], color: 'a' }]);
      eq(`#618 ${name}: the line back in the script – with the change, without it`, [viewConflict(again, c).why?.includes('i s touto'), viewConflict(P([...p.blocks, heads.blocks[2]]), c).why?.includes('bez téhle'), placeLabel(again, c)], [true, true, 'Scéna 2 · Hlavička scény · dějová linka']);
    }
    // Found again: open – no second record; marked resolved – decided. Also a record made by an app before #618.
    const r1 = merge3(heads, joinedHead, lined);
    const old = { ...r1.report.found[0], kind: 'value', kept: '' };
    const withRec = (c: MergeConflict) => merge3(heads, { ...joinedHead, mergeConflicts: [c] }, lined).project.mergeConflicts;
    eq('#618: found again beside the record it has – also one of an earlier app: no second one', [withRec(r1.report.found[0])?.length, withRec(old)?.length], [1, 1]);
    eq('#618: a record of an earlier app says the plot line too', [shownVersion(r1.project, old, 'a').startsWith('Dějová linka: '), shownVersion(r1.project, old, '')], [true, '']);
    eq('#618: resolved – not reported again', merge3(heads, { ...joinedHead, mergeConflicts: [{ ...r1.report.found[0], state: 'resolved', res: { how: 'edited', chosen: valueHash('') } }] }, lined).report.found.length, 0);
    eq('#618: the id is the one an earlier app gives', r1.report.found[0].id, valueConflictId('value', { col: 'blocks', item: 's1', field: 'color' }, '', 'a'));
    const bob = merge3(cues, cuesJoined, marked);
    const bc = bob.report.found[0];
    const withBob = (dual?: 1) => viewConflict(P([...cuesJoined.blocks, { id: 'c2', type: 'character', text: 'BOB', ...(dual ? { dual } : {}) }]), bc).why ?? '';
    eq('#618: a dual mark – what happened, marked with the others; the character back with it, without it', [viewConflict(bob.project, bc).why?.includes('spojen s jiným'), bulkTargets(bob.project, [bc], 'stale').length, withBob(1).includes('i s touto'), withBob().includes('bez téhle')], [true, 1, true, true]);
    const two = P([{ id: 's1', type: 'scene', text: 'EXT. ULICE – NOC', color: 'x-alias' }]);
    two.beatBoard.lanes[0] = { ...two.beatBoard.lanes[0], id: 'lx', aka: ['a', 'x-alias'] };
    eq('#618: back with the same plot line under its other id', viewConflict(two, r1.report.found[0]).why?.includes('i s touto'), true);
    const rows: Block[] = [{ id: 'h1', type: 'scene', text: 'INT. A' }, { id: 'h2', type: 'scene', text: 'INT. B' }, { id: 'e', type: 'shot', text: ' ' }];
    eq('#618: the scene right before the line; an empty line; a line not known', [lineLabel(rows, 'e', 'color'), lineLabel(rows, 'zz', 'color')], ['Záběr ve scéně „INT. B“ · dějová linka', 'Řádek scénáře · dějová linka']);
    eq('#618: a dual mark in words, the character named', [placeLabel(bob.project, bob.report.found[0]), shownVersion(bob.project, bob.report.found[0], 'ano')], ['Postava „BOB“ · dvojitý dialog', 'Dvojitý dialog: ano']);
    const long = lineLabel([{ id: 's', type: 'scene', text: 'INT. BYT – DEN' }, { id: 'x', type: 'action', text: 'a'.repeat(80) }, { id: 'e', type: 'action', text: ' ' }], 'x', 'color');
    eq('#618: a long line cut, its scene said', long, `Akce „${'a'.repeat(59)}…“ ve scéně „INT. BYT – DEN“ · dějová linka`);
  }
  const cueTexts = ['Začátek.', 'ANNA BOB', 'Ahoj.'];
  eq('join here, dual mark there: joined, the mark told as set there', sum(merge3(cues, cuesJoined, marked)), { texts: cueTexts, recs: [['c2', 'dual', 'ano']], lostEdits: 0, lostFields: { here: 0, there: 1, records: 1, color: false, dual: true }, total: 1 });
  eq('dual mark here, join there: joined, the mark told as set here', sum(merge3(cues, marked, cuesJoined)), { texts: cueTexts, recs: [['c2', 'dual', 'ano']], lostEdits: 0, lostFields: { here: 1, there: 0, records: 1, color: false, dual: true }, total: 1 });
  // Deleted on one side, colour and text changed on the other: the text a lost edit as before, the colour told apart.
  const deleted = P(base.blocks.filter((b) => b.id !== 'd2'));
  const both = P(base.blocks.map((b) => (b.id === 'd2' ? { ...b, text: 'Jana stojí u dveří a čeká.', color: '#e5484d' } : b)));
  const db = merge3(base, both, deleted);
  eq('deleted there, text and colour here: one lost text edit, one colour told', [db.report.lostEdits, db.report.lostBlocks, db.report.lostFields, db.report.total], [1, 1, { here: 1, there: 0, records: 1, color: true, dual: false }, 2]);
  eq('nothing set on the joined element: nothing told', merge3(base, joined, base).report.lostFields, undefined);
  eq('the colour taken away on the kept side (nothing to lose): nothing told', merge3(P(base.blocks.map((b) => (b.id === 'd2' ? { ...b, color: '#e5484d' } : b))), joined, P(base.blocks)).report.lostFields, undefined);

  // The message after the merge says it – and never „nothing was lost“ or „not clear“ for it.
  const there = mergeNotice('file', 1, 0, { lostFields: { here: 0, there: 1, records: 1, color: true, dual: false } });
  eq('notice: set there', there, 'Soubor projektu mezitím změnil jiný program nebo zařízení. Druhá verze změnila barvu u 1 řádku, který jste ale mezitím spojili s jiným řádkem nebo smazali – změna se nepřenesla, najdete ji v seznamu konfliktů.');
  const here = mergeNotice('drive', 2, 0, { lostFields: { here: 2, there: 0, records: 2, color: false, dual: true } });
  eq('notice: set here (two rows, dual dialogue)', here, 'Projekt na Google Disku mezitím upravilo jiné zařízení. Změnili jste dvojitý dialog u 2 řádků, které ale druhá verze mezitím spojila s jinými řádky nebo smazala – změna se nepřenesla, najdete ji v seznamu konfliktů.');
  const mixed = mergeNotice('file', 3, 0, { lostEdits: 1, lostBlocks: 1, lostFields: { here: 1, there: 0, records: 2, color: true, dual: true } });
  eq('notice: with a lost text, one element with both records – no place called „not clear“', [mixed.includes('nebylo'), mixed.includes('Blok, který jste upravili'), mixed.includes('Změnili jste barvu nebo dvojitý dialog u 1 řádku'), mixed.includes('Nic se neztratilo')], [false, true, true, false]);

  const older = bl([['character', 'ANNA'], ['dialogue', 'Ahoj.'], ['character', 'BOB'], ['dialogue', 'Čau.']]);
  const newer = older.map((b, i) => (i === 2 ? { ...b, dual: 1 as const } : b));
  const on = diffVersions(older, newer);
  eq('versions: a cue made the right column is a change, with the mark now', [on.changed, on.scenes[0]?.changes.map((c) => [c.kind, c.text, c.dual])], [1, [['chg', 'BOB', true]]]);
  const off = diffVersions(newer, older);
  eq('… and the mark taken off', off.scenes[0]?.changes.map((c) => [c.kind, c.dual]), [['chg', false]]);
  eq('… a text change without the mark changing says nothing of it', diffVersions(older, older.map((b, i) => (i === 3 ? { ...b, text: 'Čau, Anno.' } : b))).scenes[0]?.changes.map((c) => c.dual), [undefined]);
  eq('… no change, no entry', diffVersions(newer, newer.map((b) => ({ ...b }))).scenes.length, 0);

  // 40 lines of 33 characters: one line each at the full dialogue width (35), two in a column (28).
  const speech = Array.from({ length: 40 }, (_, k) => `Řádek ${String(k).padStart(2, '0')} – tak akorát dlouhý text`).join('\n');
  const pairStats = (dual: boolean) => {
    const s = bl([['scene', 'INT. A - DEN'], ['character', 'ANNA'], ['dialogue', speech], ['character', 'BOB', ...(dual ? [1 as const] : [])] as Row, ['dialogue', speech]]);
    const st = scriptStats(s, getScenes(s), 'a4', { pageCount: 1, minutes: 1 });
    return ['ANNA', 'BOB'].map((n) => st.characters.find((c) => c.name === n)?.eighths ?? 0);
  };
  const [plain, dual] = [pairStats(false), pairStats(true)];
  eq('characters: a speech in a pair counts the lines of its column (more lines, more eighths)', [dual[0] > plain[0], dual[1] > plain[1], dual[0] === dual[1]], [true, true, true]);
}

// ---- pagination
const R: PageRules = { width: 60, anywhere: false };
const RS: PageRules = { ...R, splitDual: true };
{
  const long = 'Slovo '.repeat(30).trim();
  const s = bl([['character', 'ANNA'], ['dialogue', lines(4, 'A')], ['character', 'BOB', 1], ['dialogue', long]]);
  const h = blockHeights(s, R);
  eq('heights at the widths of the columns', h, [1, 4, 1, textLines(long, 28)]);
  const p = paginateLines(s, 54, undefined, R);
  eq('a pair is as tall as its taller column', p.lastUsed, Math.max(5, 1 + textLines(long, 28)));
  eq('… its columns for the editor', p.duals, [{ start: 0, mid: 2, end: 4, cols: [{ lines: 5, pads: 0, marks: 0 }, { lines: 1 + textLines(long, 28), pads: 0, marks: 0 }] }]);
  const plain = paginateLines(s.map((b) => ({ ...b, dual: undefined })), 54, undefined, R);
  eq('… shorter than the two speeches one after another', p.lastUsed < plain.lastUsed, true);
  eq('… the right cue on the line of the left one', [p.blockLine?.[0], p.blockLine?.[2], p.blockLine?.[3]], [0, 0, 1]);
}
{
  // 10 lines a page: a shot of 3 lines, then a pair: left 1 + 6, right 1 + 2.
  const s = bl([['shot', lines(3, 'X')], ['character', 'LEFT'], ['dialogue', lines(6, 'L')], ['character', 'RIGHT', 1], ['dialogue', lines(2, 'R')], ['action', 'Konec.']]);
  const whole = paginateLines(s, 10, undefined, R);
  eq('kept whole: the pair starts the next page', [whole.breaks.get(1), whole.splits.size, s.slice(1, 5).map((_, i) => whole.blockPage[i + 1])], [{ page: 2, pad: 7 }, 0, [2, 2, 2, 2]]);
  eq('… the text after it below the taller column', [whole.blockPage[5], whole.blockLine?.[5]], [2, 8]);
  const split = paginateLines(s, 10, undefined, RS);
  eq('splitDual: the left column breaks with (MORE), the right one fits', [...split.splits], [[2, [{ offset: 12, page: 2, pad: 0, more: true, contd: contdCue('LEFT') }]]]);
  eq('… the pair starts on page 1', [split.blockPage[1], split.blockPage[3], split.breaks.size], [1, 1, 0]);
  eq('… the heights of the columns', split.duals?.[0].cols, [{ lines: 6 + 1 + 2, pads: 0, marks: 1 }, { lines: 3, pads: 0, marks: 0 }]);
  eq('… page 2: the cue (CONT’D) and the rest, then the action', [split.pageCount, split.blockPage[5], split.blockLine?.[5]], [2, 2, 4]);
  const both = bl([['shot', lines(3, 'X')], ['character', 'LEFT'], ['dialogue', lines(6, 'L')], ['character', 'RIGHT', 1], ['dialogue', lines(7, 'R')]]);
  const sb = paginateLines(both, 10, undefined, RS);
  eq('both columns break at the same page break; the right one says no page number of its own', [...sb.splits].map(([i, l]) => [i, l.map((x) => [x.page, !!x.twin])]), [[2, [[2, false]]], [4, [[2, true]]]]);
  eq('… after the pair: the taller rest on page 2', sb.lastUsed, 1 + Math.max(2, 3));
  const one = paginateLines(both, 10, undefined, R);
  eq('kept whole and taller than the room: moves on, never split', [one.splits.size, one.breaks.get(1)?.page], [0, 2]);
}
{
  // Notes never count and never break a pair; its place is said in the indices of the whole script.
  const s = bl([['shot', 'X'], ['note', 'n0'], ['character', 'A'], ['dialogue', 'a'], ['note', 'n1'], ['character', 'B', 1], ['dialogue', 'b'], ['note', 'n2'], ['action', 'x']]);
  const p = paginateLines(s, 54, undefined, R);
  eq('with working notes: the pair in the whole script', p.duals?.map(({ start, mid, end }) => ({ start, mid, end })), dualPairs(s));
  eq('… and the pages as without them', p.lastUsed, paginateLines(s.filter((b) => b.type !== 'note'), 54, undefined, R).lastUsed);
}
{
  // Only the right column breaks: its mark is no twin (the page number is drawn there).
  const s = bl([['shot', lines(3, 'X')], ['character', 'LEFT'], ['dialogue', lines(2, 'L')], ['character', 'RIGHT', 1], ['dialogue', lines(8, 'R')]]);
  const p = paginateLines(s, 10, undefined, RS);
  eq('only the right column breaks: no twin', [...p.splits].map(([i, l]) => [i, l.map((x) => [x.page, !!x.twin])]), [[4, [[2, false]]]]);
  // Sentences of several wrapped lines at the column's width: the break at a sentence's end leaves room below.
  const sent = 'Tohle je dost dlouhá věta, která se v úzkém sloupci zalomí.';
  const w = bl([['shot', 'X'], ['character', 'LEFT'], ['dialogue', [sent, sent, sent, sent].join(' ')], ['character', 'RIGHT', 1], ['dialogue', 'Ne.']]);
  const pw = paginateLines(w, 8, undefined, RS);
  const sp = pw.splits.get(2)?.[0];
  eq('a break at a sentence end in a column: the room left is padded (the editor moves the right cue by it)', [!!sp && sp.pad > 0, pw.duals?.[0].cols[0].pads, sp && w[2].text.slice(0, sp.offset).trim().endsWith('.')], [true, sp?.pad, true]);
  const cut = sp?.offset ?? 0;
  eq('… the lines at the column width (28): cue, both parts, (MORE), (CONT’D)', pw.duals?.[0].cols[0].lines, 1 + textLines(w[2].text.slice(0, cut).trim(), 28) + textLines(w[2].text.slice(cut).trim(), 28) + 2);
}
eq('pageRules reads splitDual', [pageRules({ pageLayout: { top: 1, bottom: 1, lpi: 6, splitDual: true } }).splitDual, pageRules({}).splitDual], [true, undefined]);
{
  const p = { ...newProject() };
  const s = dualSplitStep(p, true)!;
  applyLayoutStep(p, s, 'redo');
  eq('the rule as a step of Zpět / Znovu', [p.pageLayout?.splitDual, applyLayoutStep(p, s, 'undo'), p.pageLayout], [true, 'applied', undefined]);
}
{
  const s = bl([['scene', 'INT. A - DEN'], ['character', 'A'], ['dialogue', lines(8, 'A')], ['character', 'B', 1], ['dialogue', lines(8, 'B')]]);
  const plain = s.map((b) => ({ ...b, dual: undefined }));
  const tall = bl([['scene', 'INT. A - DEN'], ['character', 'A'], ['dialogue', lines(20, 'A')], ['character', 'B', 1], ['dialogue', lines(2, 'B')]]);
  eq('the schedule: a pair counts its taller column', sceneEighths(tall, { start: 0, end: tall.length }, 'letter'), sceneEighths(tall.slice(0, 3), { start: 0, end: 3 }, 'letter'));
  eq('the schedule: a pair is 1/8 shorter', sceneEighths(s, { start: 0, end: s.length }, 'letter') < sceneEighths(plain, { start: 0, end: s.length }, 'letter'), true);
}

// ---- PDF / text layout: the right column marked; a column broken over a page (MORE / CONT'D) read as one
{
  const L = (text: string, indent: number, x: Partial<LayoutLine> = {}): LayoutLine => ({ text, indent, ...x });
  const s = layoutToScript([
    L('INT. KAVÁRNA - DEN', 15),
    L('Petr čeká.', 15, { blank: true }),
    L('JANA', 25, { dual: 'left', blank: true }), L('PETR', 55, { dual: 'right', blank: true }),
    L('Tady jsem.', 18, { dual: 'left' }), L('Konečně.', 48, { dual: 'right' }),
    L('(MORE)', 25, { dual: 'left' }), L('(MORE)', 55, { dual: 'right' }),
    L("JANA (CONT'D)", 25, { dual: 'left' }), L("PETR (CONT'D)", 55, { dual: 'right' }),
    L('A ty?', 18, { dual: 'left' }), L('Já taky.', 48, { dual: 'right' }),
    L('Odcházejí.', 15, { blank: true }),
  ]);
  eq('PDF: the right cue marked, a broken pair read as one', s.blocks.map((b) => [b.type, b.text, b.dual ?? 0]), [
    ['scene', 'INT. KAVÁRNA - DEN', 0],
    ['action', 'Petr čeká.', 0],
    ['character', 'JANA', 0],
    ['dialogue', 'Tady jsem. A ty?', 0],
    ['character', 'PETR', 1],
    ['dialogue', 'Konečně. Já taky.', 0],
    ['action', 'Odcházejí.', 0],
  ]);
}

// ---- the text export (#335): two columns side by side, broken per column as the pages say
{
  const txt = (blocks: Block[], paginated: boolean, rules?: PageRules) => scriptText({ meta: emptyMeta(), blocks, size: 'a4', labels: new Map(), ...(rules ? { rules } : {}) }, { titlePage: false, sceneNumbers: false, paginated, range: null }).split('\r\n');
  const pair = bl([['character', 'Anna'], ['dialogue', 'Ahoj.'], ['note', 'n'], ['character', 'Bob', 1], ['parenthetical', '(tiše)'], ['dialogue', 'Čau.']]);
  const t = txt([...bl([['action', 'Začátek.']]), ...pair, ...bl([['action', 'Konec.']])], false);
  eq('text: the cues on one row (left 9 in, right at 3.1" + 9)', t[2], ' '.repeat(9) + 'ANNA' + ' '.repeat(31 - 13 + 9) + 'BOB');
  eq('… then the speeches side by side, the note left out, the action after it', [t[3], t[4], t[5], t[6]], ['Ahoj.' + ' '.repeat(31 - 5 + 3) + '(tiše)', ' '.repeat(31) + 'Čau.', '', 'Konec.']);
  // A note last in the pair (it belongs to the right column): the pair still written before what follows.
  const noteLast = txt(bl([['character', 'A'], ['dialogue', 'Ahoj.'], ['character', 'B', 1], ['dialogue', 'Čau.'], ['note', 'n'], ['action', 'Konec.']]), false);
  eq('text: a note last in the pair – the columns, then the action', noteLast.filter(Boolean).map((l) => l.trim().replace(/\s+/g, ' ')), ['A B', 'Ahoj. Čau.', 'Konec.']);
  // Wrapped at the column's width (28), not the full dialogue width (35).
  const long = 'Tohle je dost dlouhá věta, která se v úzkém sloupci zalomí.';
  const wrapped = txt(bl([['character', 'A'], ['dialogue', long], ['character', 'B', 1], ['dialogue', long]]), false).slice(1).filter(Boolean);
  eq('text: both columns wrapped at 28 characters', [wrapped.length > 1, wrapped.every((l) => l.slice(0, 31).trimEnd().length <= 28 && l.slice(31).length <= 28)], [true, true]);
  // Pushed to the bottom of a page, both columns broken (splitDual): (MORE) twice, both cues (CONT'D) on page 2.
  const fill = (k: number) => bl(Array.from({ length: k }, (_, j): Row => ['action', `Řádek ${j}.`]));
  const cols2 = bl([['character', 'LEFT'], ['dialogue', lines(10, 'L')], ['character', 'RIGHT', 1], ['dialogue', lines(10, 'R')]]);
  let found: string[] | null = null;
  for (let k = 10; k < 40 && !found; k++) {
    const s = [...fill(k), ...cols2];
    const p = paginate(s, 'a4', undefined, RS);
    if ((p.splits.get(k + 1)?.length ?? 0) && (p.splits.get(k + 3)?.length ?? 0)) found = txt(s, true, RS);
  }
  const rows = found ?? [];
  const more = rows.filter((l) => l.trim().startsWith('(MORE)'));
  const contd = rows.filter((l) => l.includes('LEFT (CONT') && l.includes('RIGHT (CONT'));
  eq('text, split: (MORE) under both columns on one row, both cues (CONT’D) on one row of the next page', [more.length, more[0]?.indexOf('(MORE)', 12), contd.length], [1, 31 + 9, 1]);
  eq('… every line of both columns written once', ['L1', 'L10', 'R1', 'R10'].map((w) => rows.filter((l) => new RegExp(`\\b${w}\\b`).test(l)).length), [1, 1, 1, 1]);
}

// ---- Fountain „^“
{
  const s = bl([['scene', 'INT. A - DEN'], ['character', 'ANNA'], ['dialogue', 'Ahoj.'], ['character', 'BOB', 1], ['parenthetical', '(tiše)'], ['dialogue', 'Čau.'], ['action', 'x'], ['character', 'CYRIL', 1], ['dialogue', 'c']]);
  const f = toFountain(emptyMeta(), s);
  eq('export: „^“ after the right cue', f.includes('BOB ^\n(tiše)\nČau.'), true);
  eq('… an unpaired mark is not written', f.includes('CYRIL ^'), false);
  const back = parseFountain(f).blocks;
  eq('import: the pair back', [back.map((b) => [b.type, b.text]), dualPairs(back).length], [s.map((b) => [b.type, b.text]), 1]);
  const forced = parseFountain('INT. A - DEN\n\n@anna\nAhoj.\n\n@bob ^\nČau.\n').blocks;
  eq('a forced cue with „^“', [forced[3].text, forced[3].dual], ['bob', 1]);
}

// ---- FDX <DualDialogue>
{
  const s = bl([['scene', 'INT. A - DEN'], ['character', 'ANNA'], ['dialogue', 'Ahoj.'], ['note', 'jen pro mě'], ['character', 'BOB', 1], ['dialogue', 'Čau.'], ['action', 'x']]);
  const x = toFdx(emptyMeta(), s);
  const inside = x.slice(x.indexOf('<DualDialogue>'), x.indexOf('</DualDialogue>'));
  eq('export: both speeches in one DualDialogue', [(x.match(/<DualDialogue>/g) ?? []).length, (inside.match(/Type="Character"/g) ?? []).length, inside.includes('jen pro mě'), x.indexOf('</DualDialogue>') < x.indexOf('>x<')], [1, 2, false, true]);
  const back = parseFdx(x).blocks;
  eq('import: the pair back (the note is left out of FDX)', [back.map((b) => [b.type, b.text]), back.map((b) => b.dual ?? 0)], [s.filter((b) => b.type !== 'note').map((b) => [b.type, b.type === 'character' ? b.text.toUpperCase() : b.text]), [0, 0, 0, 1, 0, 0]]);
  const fd =
    '<?xml version="1.0"?><FinalDraft DocumentType="Script" Version="5"><Content><Paragraph><DualDialogue><Paragraph Type="Character"><Text>A</Text></Paragraph><Paragraph Type="Dialogue"><Text>a</Text></Paragraph><Paragraph Type="Character"><Text>B</Text></Paragraph><Paragraph Type="Dialogue"><Text>b</Text></Paragraph></DualDialogue></Paragraph></Content></FinalDraft>';
  eq('a Final Draft file: the second cue marked', parseFdx(fd).blocks.map((b) => b.dual ?? 0), [0, 0, 1, 0]);
  eq('a pair at the very end is closed', toFdx(emptyMeta(), bl([['character', 'A'], ['dialogue', 'a'], ['character', 'B', 1], ['dialogue', 'b']])).includes('</DualDialogue></Paragraph>\n  </Content>'), true);
}

// ---- CSS: the columns as dual.ts says
{
  const paper = rules(readStyle('paper.css'));
  const decl = (sel: string) => {
    const r = paper.find((x) => x.path.length === 1 && x.path[0] === sel);
    if (!r) throw new Error(`Rule ${sel} not found`);
    return declMap(r.body);
  };
  eq('the right column starts at DUAL_RIGHT', [decl(".el[data-dual='l']").get('--col'), decl(".el[data-dual='r']").get('--col')], ['0in', `${DUAL_RIGHT}in`]);
  for (const t of ['character', 'parenthetical', 'dialogue'] as const) {
    const d = decl(`.el[data-dual][data-type='${t}']`);
    const g = DUAL_GEOMETRY[t];
    eq(`${t} in a column`, [d.get('--indent'), d.get('--w')], [g.indent ? `calc(var(--col) + ${g.indent}in)` : 'var(--col)', `${g.width}in`]);
  }
  eq('a note in a column: the whole column', decl(".el[data-dual][data-type='note']").get('--w'), `${DUAL_COL}in`);
  eq('the columns never overlap', DUAL_GEOMETRY.dialogue.width <= DUAL_COL && DUAL_COL < DUAL_RIGHT && DUAL_RIGHT + DUAL_COL <= 6 + 1e-9, true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
