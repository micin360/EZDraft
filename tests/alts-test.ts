// Paragraph alternates (#346, D-172): validation, save / switch / make main / edit / discard, alternates of a
// deleted paragraph, search, the export's rows, Zpět / Znovu (also with a collaborator's change – nothing is
// lost), nothing lost after a restart, the shared document, file merges and the conflict list's labels.
import * as Y from 'yjs';
import {
  altCounts,
  altEntries,
  altRows,
  altsFor,
  applyAltStep,
  cycleAlt,
  diffAlts,
  discardAlt,
  ensureAlts,
  keepEdit,
  orphanAlts,
  promoteAlt,
  restoreOrphan,
  saveAsAlt,
  searchAlts,
  tooLong,
  updateAltText,
} from '../src/alts';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { placeLabel, resolveConflict, withoutMarkers } from '../src/conflicts';
import { getScenes } from '../src/scenes';
import { ALTS_PER_BLOCK, ALTS_TEXT_TOTAL, ALT_TEXT_MAX, altsPartial, cleanAlt, cleanAlts, newProject, normalizeProject, type Alt, type Block, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const blk = (p: Project, id: string) => p.blocks.find((b) => b.id === id)!;
/** Takes a version into the script as the editor does (the host sets the paragraph). */
const put = (p: Project, id: string, v: { type: Block['type']; text: string } | null) => {
  if (!v) return;
  const b = blk(p, id);
  b.type = v.type;
  b.text = v.text;
};
const texts = (p: Project, id: string) => altsFor(p, id).map((a) => a.text);

function project(): Project {
  return newProject([B('s1', 'scene', 'INT. KUCHYNĚ - DEN'), B('a1', 'action', 'Petr vaří.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Dobré ráno.'), B('s2', 'scene', 'EXT. LES - NOC'), B('a2', 'action', 'Tma.')]);
}

// ---- validation (normalizeProject is the only way in)
{
  eq('a valid alternate', cleanAlt({ id: 'x', b: 'a1', type: 'dialogue', text: 'Ahoj', at: 5, o: 2 }), { id: 'x', b: 'a1', type: 'dialogue', text: 'Ahoj', at: 5, o: 2 });
  eq('unknown type -> action, missing numbers -> 0', cleanAlt({ id: 'x', b: 'a1', type: 'nope', text: '' }), { id: 'x', b: 'a1', type: 'action', text: '', at: 0, o: 0 });
  eq('no id / paragraph / text: dropped', [cleanAlt({ b: 'a1', text: 'x' }), cleanAlt({ id: 'x', text: 'x' }), cleanAlt({ id: 'x', b: 'a1' })], [null, null, null]);
  eq('origin of a merge kept (the label cut and cleaned), a broken one dropped', [cleanAlt({ id: 'x', b: 'a1', text: 't', src: { k: 'merge', l: 'Větev A' } })?.src, cleanAlt({ id: 'x', b: 'a1', text: 't', src: { l: 'x' } })?.src], [{ k: 'merge', l: 'Větev A' }, undefined]);
  eq('a missing section stays unknown (an older file)', normalizeProject(clone(project())).alts, undefined);
  eq('an empty section is known', normalizeProject({ ...clone(project()), alts: [] }).alts, []);
  eq('duplicate ids dropped', cleanAlts([{ id: 'x', b: 'a', text: '1' }, { id: 'x', b: 'a', text: '2' }])!.map((a) => a.text), ['1']);
  const many = Array.from({ length: ALTS_PER_BLOCK + 5 }, (_, i) => ({ id: `x${i}`, b: 'a1', text: `${i}`, o: i }));
  eq('reading never drops alternates past the per-paragraph limit (an undo or a merge may keep more)', cleanAlts(many)!.length, ALTS_PER_BLOCK + 5);
}

// ---- save, switch round, make main, edit, discard
{
  const p = project();
  eq('save: an empty paragraph refused', 'error' in saveAsAlt(p, B('e', 'action', '  ')), true);
  const r = saveAsAlt(p, blk(p, 'd1'), 10, 'k1');
  eq('saved as an alternate, the script unchanged', ['alt' in r, texts(p, 'd1'), blk(p, 'd1').text], [true, ['Dobré ráno.'], 'Dobré ráno.']);
  eq('the section is made known (partial until the shared one is applied)', altsPartial.has(p), true);
  const dup = saveAsAlt(p, blk(p, 'd1'), 11, 'k2');
  eq('the same version again: refused', 'error' in dup ? dup.error : '', 'Tahle verze odstavce už mezi alternativami je.');
  blk(p, 'd1').text = 'Ahoj.';
  saveAsAlt(p, blk(p, 'd1'), 12, 'k2');
  blk(p, 'd1').text = 'Nazdar.';
  eq('three versions: the script and two alternates', [blk(p, 'd1').text, texts(p, 'd1')], ['Nazdar.', ['Dobré ráno.', 'Ahoj.']]);
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), 1, 20));
  eq('next: the first alternate in, the script’s version last', [blk(p, 'd1').text, texts(p, 'd1')], ['Dobré ráno.', ['Ahoj.', 'Nazdar.']]);
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), 1, 21));
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), 1, 22));
  eq('round: after as many steps as versions the same order again', [blk(p, 'd1').text, texts(p, 'd1')], ['Nazdar.', ['Dobré ráno.', 'Ahoj.']]);
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), -1, 23));
  eq('previous: the last alternate in, the script’s version first', [blk(p, 'd1').text, texts(p, 'd1')], ['Ahoj.', ['Nazdar.', 'Dobré ráno.']]);
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), 1, 24));
  eq('next after previous: back where it was', [blk(p, 'd1').text, texts(p, 'd1')], ['Nazdar.', ['Dobré ráno.', 'Ahoj.']]);
  eq('no version ever lost: 3 distinct texts all the time', new Set([blk(p, 'd1').text, ...texts(p, 'd1')]).size, 3);
  eq('a paragraph without alternates: nothing to switch', cycleAlt(p, blk(p, 'a1'), 1), null);
  const target = altsFor(p, 'd1')[1];
  put(p, 'd1', promoteAlt(p, blk(p, 'd1'), target.id, 30));
  eq('make main: it and the script’s version swap places', [blk(p, 'd1').text, texts(p, 'd1')], ['Ahoj.', ['Dobré ráno.', 'Nazdar.']]);
  const t2 = altsFor(p, 'd1')[1];
  eq('…the script’s version a new alternate in the place of the one taken (the taken one removed)', [t2.id !== target.id, t2.o, p.alts!.some((a) => a.id === target.id)], [true, target.o, false]);
  eq('make main of another paragraph’s alternate: nothing', promoteAlt(p, blk(p, 'a1'), t2.id), null);
  eq('edit an alternate', [updateAltText(p, t2.id, 'Nazdar!'), texts(p, 'd1')], [true, ['Dobré ráno.', 'Nazdar!']]);
  eq('edit with the same text: no change', updateAltText(p, t2.id, 'Nazdar!'), false);
  eq('discard', [discardAlt(p, t2.id), texts(p, 'd1'), discardAlt(p, 'nic')], [true, ['Dobré ráno.'], false]);
  eq('counts by paragraph', [...altCounts(p)], [['d1', 1]]);
}

// ---- the type goes with a version (a conflict of a merge may change it – branches, feature 9)
{
  const p = project();
  p.alts = [{ id: 'm', b: 'a1', type: 'shot', text: 'DETAIL – HRNEC', at: 1, o: 0, src: { k: 'merge', l: 'Větev B' } }];
  put(p, 'a1', cycleAlt(p, blk(p, 'a1'), 1, 5, 'n'));
  eq('a merge’s alternate in: its type and text; the old version a new alternate without the origin', [blk(p, 'a1'), p.alts], [B('a1', 'shot', 'DETAIL – HRNEC'), [{ id: 'n', b: 'a1', type: 'action', text: 'Petr vaří.', at: 5, o: 0 }]]);
}

// ---- a paragraph too long, the total, an edit of an alternate that is gone
{
  const p = project();
  const long = 'x'.repeat(ALT_TEXT_MAX + 1);
  blk(p, 'a1').text = long;
  eq('too long: not saved (never cut)', ['error' in saveAsAlt(p, blk(p, 'a1')), tooLong(blk(p, 'a1'))], [true, true]);
  p.alts = [{ id: 'k', b: 'a1', type: 'action', text: 'krátké', at: 0, o: 0 }];
  eq('too long: not switched nor made main – the text stays whole', [cycleAlt(p, blk(p, 'a1'), 1), promoteAlt(p, blk(p, 'a1'), 'k'), blk(p, 'a1').text.length, texts(p, 'a1')], [null, null, ALT_TEXT_MAX + 1, ['krátké']]);
  const q = project();
  q.alts = Array.from({ length: Math.ceil(ALTS_TEXT_TOTAL / ALT_TEXT_MAX) }, (_, i) => ({ id: `t${i}`, b: `x${i}`, type: 'action' as const, text: 'y'.repeat(ALT_TEXT_MAX), at: 0, o: 0 }));
  eq('past the total text of alternates: refused', 'error' in saveAsAlt(q, blk(q, 'a1')), true);
  const r = project();
  eq('typing into a gone alternate: kept as a new one', [keepEdit(r, { b: 'd1', type: 'dialogue' }, 'Napsáno.', 1, 'g')?.id, texts(r, 'd1')], ['g', ['Napsáno.']]);
  eq('…not twice, not empty', [keepEdit(r, { b: 'd1', type: 'dialogue' }, 'Napsáno.'), keepEdit(r, { b: 'd1', type: 'dialogue' }, ' ')], [null, null]);
}

// ---- the per-paragraph limit
{
  const p = project();
  for (let i = 0; i < ALTS_PER_BLOCK; i++) saveAsAlt(p, B('a1', 'action', `v${i}`), i, `x${i}`);
  const r = saveAsAlt(p, B('a1', 'action', 'navíc'));
  eq('past the limit: refused, said why', ['error' in r, altsFor(p, 'a1').length], [true, ALTS_PER_BLOCK]);
}

// ---- a deleted paragraph: its alternates stay, can be put back or discarded
{
  const p = project();
  saveAsAlt(p, blk(p, 'a2'), 1, 'o1');
  blk(p, 'a2').text = 'Světlo.';
  saveAsAlt(p, blk(p, 'a2'), 2, 'o2');
  saveAsAlt(p, blk(p, 'a1'), 3, 'k');
  p.blocks = p.blocks.filter((b) => b.id !== 'a2');
  const ids = new Set(p.blocks.map((b) => b.id));
  eq('alternates of the deleted paragraph listed, in order; the others not', orphanAlts(p, ids).map((a) => a.id), ['o1', 'o2']);
  const back = restoreOrphan(p, 'o1', ids);
  eq('put back: the paragraph again with that version, the alternate removed', [back, altsFor(p, 'a2').map((a) => a.id)], [B('a2', 'action', 'Tma.'), ['o2']]);
  p.blocks.push(back!);
  eq('…its other alternates are with it again (same id)', orphanAlts(p, new Set(p.blocks.map((b) => b.id))), []);
  eq('putting back an alternate whose paragraph is in the script: nothing', restoreOrphan(p, 'k', new Set(p.blocks.map((b) => b.id))), null);
}

// ---- search: case and diacritics do not matter
{
  const p = project();
  p.alts = [
    { id: '1', b: 'd1', type: 'dialogue', text: 'Žluťoučký kůň', at: 0, o: 0 },
    { id: '2', b: 'a1', type: 'action', text: 'Les', at: 0, o: 0 },
  ];
  eq('found without diacritics and case', searchAlts(p, 'ZLUTOUCKY').map((a) => a.id), ['1']);
  eq('empty query: all', searchAlts(p, ' ').length, 2);
  eq('nothing', searchAlts(p, 'xyz'), []);
}

// ---- the export's rows (PDF appendix): script order, scene, page; the script itself never changes
{
  const p = project();
  p.alts = [
    { id: 'z', b: 'a2', type: 'action', text: 'Světlo.', at: 0, o: 0 },
    { id: 'y', b: 'd1', type: 'dialogue', text: 'Ahoj.', at: 0, o: 1 },
    { id: 'x', b: 'd1', type: 'dialogue', text: 'Čau.', at: 0, o: 0 },
    { id: 'gone', b: 'nic', type: 'action', text: 'smazaný', at: 0, o: 0 },
  ];
  const rows = altRows(p, getScenes(p.blocks, p.sceneLock), (i) => i + 1);
  eq('rows in the script’s order with scene and page; alternates of deleted paragraphs left out', rows.map((r) => [r.scene, r.page, r.main.text, r.alts.map((a) => a.text)]), [
    ['Scéna 1 – INT. KUCHYNĚ - DEN', 4, 'Dobré ráno.', ['Čau.', 'Ahoj.']],
    ['Scéna 2 – EXT. LES - NOC', 6, 'Tma.', ['Světlo.']],
  ]);
  eq('no alternates: no rows', altRows(project(), [], () => 1), []);
  // Working notes (D-165): no alternates of their own, never in the export's list.
  const q = project();
  q.blocks.push(B('n1', 'note', 'Zkrátit?'));
  eq('a working note: not saved as an alternate', 'error' in saveAsAlt(q, blk(q, 'n1')), true);
  q.alts = [{ id: 'z', b: 'n1', type: 'note', text: 'Jiná poznámka', at: 0, o: 0 }];
  eq('…a note’s alternate (from elsewhere) not in the export', altRows(q, [], () => 1), []);
}

// ---- Zpět / Znovu: steps of entries, nothing lost when a collaborator changed one meanwhile
{
  const p = project();
  const e0 = altEntries(p);
  saveAsAlt(p, blk(p, 'd1'), 1, 'k');
  const save = diffAlts(e0, altEntries(p))!;
  eq('undo save: gone; redo: back', [applyAltStep(p, save, 'undo'), texts(p, 'd1'), applyAltStep(p, save, 'redo'), texts(p, 'd1')], ['applied', [], 'applied', ['Dobré ráno.']]);
  const e1 = altEntries(p);
  blk(p, 'd1').text = 'Nové.';
  put(p, 'd1', cycleAlt(p, blk(p, 'd1'), 1, 2, 'n1'));
  const cyc = diffAlts(e1, altEntries(p))!;
  eq('a switch removes the alternate taken in and adds the script’s version – no other alternate touched', [...cyc.before.keys()].sort(), ['alt:k', 'alt:n1']);
  applyAltStep(p, cyc, 'undo');
  eq('undo switch: the alternate as before (the editor puts the text back)', texts(p, 'd1'), ['Dobré ráno.']);
  applyAltStep(p, cyc, 'redo');
  // A collaborator edits the alternate meanwhile: undo keeps theirs (and the step's version is back too).
  updateAltText(p, 'n1', 'Nové – kolega.');
  let n = 0;
  eq('undo over a collaborator’s edit: kept, both versions there', [applyAltStep(p, cyc, 'undo', () => `x${n++}`), texts(p, 'd1').sort()], ['kept', ['Dobré ráno.', 'Nové – kolega.']]);
  // Repeated Zpět / Znovu over it never piles up copies (the step's own versions come back once each).
  applyAltStep(p, cyc, 'redo', () => `x${n++}`);
  applyAltStep(p, cyc, 'undo', () => `x${n++}`);
  const once = texts(p, 'd1').sort();
  for (let i = 0; i < 3; i++) {
    applyAltStep(p, cyc, 'redo', () => `x${n++}`);
    applyAltStep(p, cyc, 'undo', () => `x${n++}`);
  }
  eq('repeated Zpět / Znovu: no copies piled up, every version there', [texts(p, 'd1').sort(), once], [once, ['Dobré ráno.', 'Nové – kolega.', 'Nové.']]);
  const q0 = project();
  saveAsAlt(q0, blk(q0, 'a1'), 1, 'k');
  blk(q0, 'a1').text = 'Petr jí.';
  const h0 = altEntries(q0);
  updateAltText(q0, 'k', 'Petr vaří oběd.');
  const ed = diffAlts(h0, altEntries(q0))!;
  updateAltText(q0, 'k', 'Kolega.');
  applyAltStep(q0, ed, 'undo', () => 'c1');
  applyAltStep(q0, ed, 'undo', () => 'c2');
  eq('undo of an edit over a collaborator’s, twice: one copy only', texts(q0, 'a1').sort(), ['Kolega.', 'Petr vaří.']);
  // Undo of a save whose alternate a collaborator edited: the alternate stays.
  const q = project();
  const f0 = altEntries(q);
  saveAsAlt(q, blk(q, 'a1'), 1, 'k');
  const s2 = diffAlts(f0, altEntries(q))!;
  updateAltText(q, 'k', 'Petr vaří polévku.');
  eq('undo save of an edited alternate: kept', [applyAltStep(q, s2, 'undo'), texts(q, 'a1')], ['kept', ['Petr vaří polévku.']]);
  // Undo of a discard whose alternate came back meanwhile (nothing to lose): the step’s version again.
  const r = project();
  saveAsAlt(r, blk(r, 'a1'), 1, 'k');
  const g0 = altEntries(r);
  discardAlt(r, 'k');
  const d = diffAlts(g0, altEntries(r))!;
  eq('undo discard', [applyAltStep(r, d, 'undo'), texts(r, 'a1')], ['applied', ['Petr vaří.']]);
}

// ---- nothing lost after a restart: a saved project read back
{
  const p = project();
  saveAsAlt(p, blk(p, 'd1'), 1, 'k');
  p.alts!.push({ id: 'm', b: 'a1', type: 'shot', text: 'DETAIL', at: 2, o: 0, src: { k: 'merge', l: 'B' } });
  const back = normalizeProject(JSON.parse(JSON.stringify(p)));
  eq('saved and read: the same alternates', back.alts, p.alts);
}

// ---- the shared document: one item per alternate; an unknown section deletes nothing
{
  const p = project();
  saveAsAlt(p, blk(p, 'd1'), 1, 'k1');
  saveAsAlt(p, blk(p, 'a1'), 2, 'k2');
  const a = new SyncEngine('inline');
  a.seed(p);
  eq('entries: one per alternate', [...projectEntries(p).keys()].filter((k) => k.startsWith('alt/')).sort(), ['alt/k1', 'alt/k2']);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const got = b.read(project());
  eq('read back', got.alts!.slice().sort((x, y) => (x.id < y.id ? -1 : 1)), p.alts);
  // A collaborator switches d1: only the alternate taken in (removed) and the new one are written.
  const q = clone(got);
  const writes: string[] = [];
  b.doc.getMap('alt').observe((ev) => writes.push(...ev.keysChanged));
  put(q, 'd1', cycleAlt(q, blk(q, 'd1'), 1, 5, 'n1'));
  b.pushData(q);
  eq('a switch writes two items (taken in, taken out) – no other', writes.sort(), ['k1', 'n1']);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…and arrives', a.read(p).alts!.map((x) => x.id).sort(), ['k2', 'n1']);
  // Unknown alternates (an older file) delete nothing.
  const old = a.read(p);
  delete old.alts;
  a.pushData(old);
  eq('an unknown section deletes nothing', a.doc.getMap('alt').size, 2);
  // A partial section (first alternate made before the shared one was shown) only adds.
  const part = clone(old);
  ensureAlts(part);
  saveAsAlt(part, blk(part, 'a2'), 3, 'k3');
  a.pushData(part);
  eq('a partial section adds, never deletes', a.doc.getMap('alt').size, 3);
  // Discarding really deletes.
  const del = a.read(p);
  del.alts = del.alts!.filter((x) => x.id !== 'k3');
  a.pushData(del);
  eq('discarding deletes the item', a.doc.getMap('alt').size, 2);
}

// ---- live: one switches a paragraph while another edits the alternate taken in – nothing lost
{
  const p = project();
  saveAsAlt(p, blk(p, 'd1'), 1, 'k1');
  blk(p, 'd1').text = 'T0';
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const pa = a.read(project());
  const pb = b.read(project());
  put(pa, 'd1', cycleAlt(pa, blk(pa, 'd1'), 1, 5, 'n1'));
  a.pushData(pa);
  updateAltText(pb, 'k1', 'Dobré ráno, Petře.');
  b.pushData(pb);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(project());
  const rb = b.read(project());
  const all = (x: Project) => [blk(x, 'd1').text, ...x.alts!.map((y) => y.text)];
  eq('both see the same', JSON.stringify(ra.alts!.slice().sort((x, y) => (x.id < y.id ? -1 : 1))), JSON.stringify(rb.alts!.slice().sort((x, y) => (x.id < y.id ? -1 : 1))));
  eq('the script’s old version and the colleague’s edit both kept', ['T0', 'Dobré ráno, Petře.'].every((t) => all(ra).includes(t)), true);
}

// ---- file merges: by fields; a text edited on both sides = a conflict in the list
{
  const base = project();
  base.alts = [{ id: 'k', b: 'd1', type: 'dialogue', text: 'Jedna věta.', at: 1, o: 0 }];
  const local = clone(base);
  const remote = clone(base);
  local.alts!.push({ id: 'l', b: 'a1', type: 'action', text: 'Moje.', at: 2, o: 0 });
  remote.alts!.push({ id: 'r', b: 'a1', type: 'action', text: 'Jejich.', at: 3, o: 0 });
  const m = merge3(base, local, remote).project;
  eq('alternates added on both sides: both kept', m.alts!.map((a) => a.id).sort(), ['k', 'l', 'r']);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.alts![0].text = 'Jedna věta. Moje.';
  r2.alts![0].text = 'Jedna věta. Jejich.';
  const m2 = merge3(base, l2, r2);
  const t = m2.project.alts![0].text;
  const found = m2.report.found.find((c) => c.place?.col === 'alt');
  eq('an alternate’s text edited on both sides: both kept, in the conflict list', [t.includes('Moje') && t.includes('Jejich'), !!found], [true, true]);
  eq('…its place in words', found ? placeLabel(m2.project, found) : '', 'Alternativa odstavce · text');
  eq('…the export strips the markers', /Jejich/.test(withoutMarkers(m2.project).alts![0].text), false);
  // Dual dialogue (#350, D-170): alternates of a pair's paragraphs merge, the pair stays.
  const dualBase = clone(base);
  blk(dualBase, 'c1').dual = 1;
  dualBase.blocks.splice(2, 0, B('c0', 'character', 'JANA'), B('d0', 'dialogue', 'Ahoj.'));
  const dl = clone(dualBase);
  const dr = clone(dualBase);
  dl.alts![0].text = 'Jedna věta, moje.';
  dr.alts!.push({ id: 'rc', b: 'c1', type: 'character', text: 'PETR (O.S.)', at: 4, o: 0 });
  const dm = merge3(dualBase, dl, dr).project;
  eq('dual pair: alternates merged on both sides, the pair kept', [dm.alts!.map((a) => a.text).sort(), blk(dm, 'c1').dual, normalizeProject(clone(dm)).blocks.find((b) => b.id === 'c1')?.dual], [['Jedna věta, moje.', 'PETR (O.S.)'], 1, 1]);
  const tc = m2.project.mergeConflicts!.find((c) => c.place?.col === 'alt')!;
  eq('…„Ponechat“ resolves it', resolveConflict(m2.project, tc.id, 'kept').ok, true);
  const l3 = clone(base);
  const r3 = clone(base);
  l3.alts = [];
  r3.alts![0].text = 'Upraveno.';
  eq('discarded here, edited there: the edit kept', merge3(base, l3, r3).project.alts!.map((a) => a.text), ['Upraveno.']);
  const noBase = project();
  eq('neither side knows alternates: stays unknown', merge3(noBase, clone(noBase), clone(noBase)).project.alts, undefined);
  const known = clone(noBase);
  known.alts = [{ id: 'k', b: 'a1', type: 'action', text: 'x', at: 0, o: 0 } as Alt];
  eq('one side unknown (an older file): the other side’s alternates kept', merge3(noBase, clone(noBase), known).project.alts!.map((a) => a.id), ['k']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
