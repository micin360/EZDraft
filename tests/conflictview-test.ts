// Conflict list in the app (D-064, K3): place labels, what a record means now, resolving.
import { DELETED_EDIT_MSG, bulkResolve, bulkTargets, canDeleteConflict, keepDeletedEdit, deviceCopyWhere, imageCopyOf, deleteConflicts, deviceOtherFits, markerRange, placeLabel, removeLeftoverMarker, resolveConflict, valueHash, viewConflict } from '../src/conflicts';
import { colorWords, shownVersion } from '../src/conflictwords';
import { plural, summaryNote, visibleConflicts, whenText } from '../src/conflictview';
import { merge3 } from '../src/local/merge';
import { Block, newProject, normalizeProject, Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const NOW = '2026-11-29T12:00:00.000Z';
const base = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí. Čeká na Janu.'), B('s2', 'scene', 'EXT. ULICE - NOC'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.')]);

// A merged project with a text conflict (a1) and a value conflict (heading s2)
const l = clone(base);
const r = clone(base);
l.blocks[1].text = 'Petr sedí. Čeká na Janu dlouho.';
r.blocks[1].text = 'Petr sedí. Čeká na vlak.';
l.blocks[2].text = 'EXT. ULICE - RÁNO';
r.blocks[2].text = 'EXT. ULICE - VEČER';
const merged = () => merge3(base, l, r, { now: NOW }).project;
const rec = (p: Project, item: string) => p.mergeConflicts!.find((c) => c.place?.item === item)!;

{
  const m = merged();
  eq('labels: scene number + element', [placeLabel(m, rec(m, 'a1')), placeLabel(m, rec(m, 's2'))], ['Scéna 1 · Akce', 'Scéna 2 · Hlavička scény']);
  const v = viewConflict(m, rec(m, 'a1'));
  eq('text record: mine / other / marker / can use the other', [v.mine, v.other, v.status, v.canUseOther], ['Čeká na Janu dlouho.', 'Čeká na vlak.', 'marker', true]);
  const vv = viewConflict(m, rec(m, 's2'));
  eq('value record: mine is what is here', [vv.mine, vv.other, vv.status], ['EXT. ULICE - RÁNO', 'EXT. ULICE - VEČER', 'value']);
}
{
  // Ponechat moji: the marker goes, the record is resolved with my version chosen
  const m = merged();
  const res = resolveConflict(m, rec(m, 'a1').id, 'kept', { now: NOW, by: 'Jana' });
  eq('keep mine: the marker removed, resolved', [res.ok, m.blocks[1].text, rec(m, 'a1').state, rec(m, 'a1').res?.how], [true, 'Petr sedí. Čeká na Janu dlouho.', 'resolved', 'kept']);
  // Found again by a later merge of the same versions: nothing new
  const again = merge3(base, m, r, { now: NOW });
  eq('… merged again with the same other version: no marker, no new record', [again.project.blocks[1].text, again.report.found.length], ['Petr sedí. Čeká na Janu dlouho.', 0]);
}
{
  // Použít druhou: the sentence replaced, the marker gone
  const m = merged();
  const res = resolveConflict(m, rec(m, 'a1').id, 'other', { now: NOW });
  eq('use the other: the sentence replaced, the marker gone', [res.ok, m.blocks[1].text, rec(m, 'a1').res?.how], [true, 'Petr sedí. Čeká na vlak.', 'other']);
  const res2 = resolveConflict(m, rec(m, 's2').id, 'other', { now: NOW });
  eq('use the other for a value: the heading replaced', [res2.ok, m.blocks[2].text], [true, 'EXT. ULICE - VEČER']);
  eq('a resolved record cannot be resolved again', resolveConflict(m, rec(m, 's2').id, 'kept').ok, false);
}
{
  // The marker removed by hand: stale, only "mark resolved"
  const m = merged();
  m.blocks[1].text = 'Petr sedí. Čeká.';
  const v = viewConflict(m, rec(m, 'a1'));
  eq('marker removed by hand: stale, cannot use the other', [v.status, v.canUseOther], ['stale', false]);
  eq('… marked resolved with one click', [resolveConflict(m, rec(m, 'a1').id, 'done').ok, rec(m, 'a1').res?.how, m.blocks[1].text], [true, 'edited', 'Petr sedí. Čeká.']);
}
{
  // The sentence changed meanwhile: "use the other" refuses, nothing changed
  const m = merged();
  m.blocks[1].text = m.blocks[1].text.replace('Čeká na Janu dlouho.', 'Čeká na Janu velmi dlouho.');
  const before = m.blocks[1].text;
  const res = resolveConflict(m, rec(m, 'a1').id, 'other');
  eq('the kept sentence edited since: refused, text unchanged, still open', [res.ok, m.blocks[1].text === before, rec(m, 'a1').state], [false, true, 'open']);
}
{
  // On the other device the versions are the other way round (canonical record): still right
  const m2 = merge3(base, r, l, { now: NOW }).project;
  const v = viewConflict(m2, rec(m2, 'a1'));
  eq('the other device: mine is its own sentence', [v.mine, v.other], ['Čeká na vlak.', 'Čeká na Janu dlouho.']);
  resolveConflict(m2, rec(m2, 'a1').id, 'other');
  eq('… use the other there', m2.blocks[1].text, 'Petr sedí. Čeká na Janu dlouho.');
}
{
  // A place no longer in the project; a number value; a copy record
  const m = merged();
  m.blocks = m.blocks.filter((b) => b.id !== 's2');
  eq('gone: label and view', [placeLabel(m, rec(m, 's2')).startsWith('Místo už v projektu není'), viewConflict(m, rec(m, 's2')).status], [true, 'gone']);
  const d = newProject();
  d.budget.items.push({ id: 'i1', category: 'x', description: 'Kamera', quantity: 1, unit: 'den', rate: 100, note: '' } as never);
  const dl = clone(d);
  const dr = clone(d);
  (dl.budget.items[0] as { rate: number }).rate = 120;
  (dr.budget.items[0] as { rate: number }).rate = 150;
  const dm = merge3(d, dl, dr, { now: NOW }).project;
  const br = dm.mergeConflicts!.find((c) => c.place?.col === 'budget')!;
  eq('budget value: label, use the other (a number stays a number)', [placeLabel(dm, br), resolveConflict(dm, br.id, 'other').ok, (dm.budget.items[0] as { rate: number }).rate], ['Rozpočet · Kamera · sazba', true, 150]);
  const cp = newProject();
  cp.mergeConflicts = [{ id: 'mccopy1', state: 'open', kind: 'copy', copy: { file: 'Film (konflikt 1)', src: 'drive' } }];
  eq('a copy record: label, information only', [placeLabel(cp, cp.mergeConflicts[0]), viewConflict(cp, cp.mergeConflicts[0]).status], ['Konfliktní kopie projektu „Film (konflikt 1)“', 'info']);
}

{
  // The panel's list: filter, order of the script, gone records never shown
  const m = merged();
  resolveConflict(m, rec(m, 's2').id, 'kept');
  m.mergeConflicts!.push({ id: 'mcgone1', state: 'gone' });
  eq('open: in the order of the script', visibleConflicts(m, 'open').map((c) => c.place?.item), ['a1']);
  eq('resolved / all (no gone)', [visibleConflicts(m, 'resolved').map((c) => c.place?.item), visibleConflicts(m, 'all').length], [['s2'], 2]);
  const now = Date.parse(NOW);
  eq('when: just now / minutes / hours', [whenText(NOW, now), whenText('2026-11-29T11:50:00.000Z', now), whenText('2026-11-29T09:00:00.000Z', now)], ['právě teď', 'před 10 min', 'před 3 h']);
}

{
  // G4 K3: a value changed since -> shown as it is now, not overwritten
  const m = merged();
  m.blocks[2].text = 'EXT. ULICE - POLEDNE';
  const v = viewConflict(m, rec(m, 's2'));
  eq('a value changed since: mine = now, cannot use the other', [v.mine, v.canUseOther], ['EXT. ULICE - POLEDNE', false]);
  eq('… "use the other" refused, nothing overwritten', [resolveConflict(m, rec(m, 's2').id, 'other').ok, m.blocks[2].text], [false, 'EXT. ULICE - POLEDNE']);
}
{
  // Two markers with the same other version (two deleted sentences): each record its own
  const p = newProject([B('a1', 'action', 'První. ⟦druhá verze: ⟧ Druhá. ⟦druhá verze: ⟧')]);
  p.mergeConflicts = [
    { id: 'mcx1', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Druhá.', other: '' },
    { id: 'mcx2', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'První.', other: '' },
  ];
  resolveConflict(p, 'mcx1', 'kept');
  eq('same other version twice: the marker after its own sentence removed', p.blocks[0].text, 'První. ⟦druhá verze: ⟧ Druhá.');
}
{
  // A text too long for the record (cut): the marker after the kept sentence is found, not "stale"
  const p = newProject([B('a1', 'action', 'Moje věta. ⟦druhá verze: ' + 'x'.repeat(2500) + '⟧')]);
  p.mergeConflicts = [{ id: 'mccut1', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Moje věta.', cut: true }];
  const v = viewConflict(p, p.mergeConflicts[0]);
  eq('cut text: marker found, cannot use the other, keep mine removes it', [v.status, v.canUseOther, resolveConflict(p, 'mccut1', 'kept').ok, p.blocks[0].text], ['marker', false, true, 'Moje věta.']);
}
{
  // Undo after resolving: the marker is back, removed with one click; the record stays resolved
  const m = merged();
  const before = m.blocks[1].text;
  resolveConflict(m, rec(m, 'a1').id, 'other');
  m.blocks[1].text = before; // undo
  eq('undo brought the marker back: found, removed, still resolved', [!!markerRange(m, rec(m, 'a1')), removeLeftoverMarker(m, rec(m, 'a1').id), m.blocks[1].text, rec(m, 'a1').state], [true, true, 'Petr sedí. Čeká na Janu dlouho.', 'resolved']);
}
{
  // An open record: "remove marker" is not offered (the marker is the open conflict itself)
  const m = merged();
  const before = m.blocks[1].text;
  eq('open record: leftover marker not removed', [removeLeftoverMarker(m, rec(m, 'a1').id), m.blocks[1].text], [false, before]);
}
{
  // Settings: the revision setting and the currency are found
  const p = newProject();
  p.mergeConflicts = [
    { id: 'mcrev1', state: 'open', kind: 'value', place: { col: 'f', item: 'budgetCur', field: 'budgetCur' }, kept: 'CZK', other: 'EUR' },
  ];
  p.budget.currency = 'CZK' as never;
  eq('currency: label, use the other', [placeLabel(p, p.mergeConflicts[0]), resolveConflict(p, 'mcrev1', 'other').ok, p.budget.currency], ['Rozpočet · měna', true, 'EUR']);
}

// ------------------------------------------------------------------ K4 (D-065): deletion, bulk actions
{
  const m = merged();
  const a1 = rec(m, 'a1').id;
  const s2 = rec(m, 's2').id;
  eq('an open record can\'t be deleted', [canDeleteConflict(m, rec(m, 'a1')), deleteConflicts(m, [a1]), rec(m, 'a1').state], [false, [], 'open']);
  resolveConflict(m, a1, 'other', { now: NOW, by: 'Jana' });
  const chosen = rec(m, 'a1').res?.chosen;
  eq('a resolved record deleted: a trace with the chosen version', [deleteConflicts(m, [a1]), m.mergeConflicts!.find((c) => c.id === a1)], [[a1], { id: a1, state: 'gone', res: { chosen } }]);
  eq('… not shown in any filter; the text unchanged', [visibleConflicts(m, 'all').map((c) => c.id), m.blocks[1].text], [[s2], 'Petr sedí. Čeká na vlak.']);
  eq('… deleting again: nothing', deleteConflicts(m, [a1]), []);
}
{
  // Undo brought the marker back: the resolved record can't be deleted until the marker is removed
  const m = merged();
  const before = m.blocks[1].text;
  const a1 = rec(m, 'a1').id;
  resolveConflict(m, a1, 'kept');
  m.blocks[1].text = before;
  eq('marker back in the text: not deletable', [canDeleteConflict(m, rec(m, 'a1')), deleteConflicts(m, [a1]), rec(m, 'a1').state], [false, [], 'resolved']);
  removeLeftoverMarker(m, a1);
  eq('… marker removed: deletable', deleteConflicts(m, [a1]), [a1]);
}
{
  // Bulk: a mix of a marker, a value, a stale record (marker removed by hand), a copy record, a resolved one
  const m = merged();
  m.blocks[1].text = 'Petr sedí. Čeká na Janu dlouho.'; // marker removed by hand -> stale
  m.mergeConflicts!.push({ id: 'mccopy1', state: 'open', kind: 'copy', copy: { file: 'Projekt (konflikt).aidraft', src: 'drive' } });
  m.mergeConflicts!.push({ id: 'mcdone1', state: 'resolved', kind: 'value', place: { col: 'blocks', item: 'c1', field: 'text' }, kept: 'PETR', other: 'PAVEL', res: { how: 'kept', chosen: 'x' } });
  const list = visibleConflicts(m, 'all');
  const ids = (l: { id: string }[]) => l.map((c) => c.id).sort();
  eq('bulk targets: keep = values / markers, stale = gone marker / copy, delete = resolved', [ids(bulkTargets(m, list, 'keep')), ids(bulkTargets(m, list, 'stale')), ids(bulkTargets(m, list, 'delete'))], [[rec(m, 's2').id], [rec(m, 'a1').id, 'mccopy1'].sort(), ['mcdone1']]);
  const r1 = bulkResolve(m, [rec(m, 's2').id, 'mcdone1'], 'keep', { now: NOW });
  eq('bulk keep mine: the open one resolved, an already resolved one left unchanged', [r1.done.length, r1.failed, rec(m, 's2').state, rec(m, 's2').res?.how, m.blocks[2].text], [1, ['mcdone1'], 'resolved', 'kept', 'EXT. ULICE - RÁNO']);
  const r2 = bulkResolve(m, ['mccopy1'], 'stale');
  eq('bulk mark resolved: done, text unchanged', [r2.done, m.mergeConflicts!.find((c) => c.id === 'mccopy1')?.res?.how], [['mccopy1'], 'edited']);
  const del = deleteConflicts(m, bulkTargets(m, visibleConflicts(m, 'all'), 'delete').map((c) => c.id));
  eq('bulk delete of all resolved: only the stale text record (not resolved) left', [del.length, visibleConflicts(m, 'all').map((c) => c.state)], [3, ['open']]);
}
{
  // Several markers in one text kept at once: all removed, nothing else changed
  const p = newProject([B('a1', 'action', 'První. ⟦druhá verze: Jiná první.⟧ Druhá. ⟦druhá verze: Jiná druhá.⟧')]);
  p.mergeConflicts = [
    { id: 'mcm1', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'První.', other: 'Jiná první.' },
    { id: 'mcm2', state: 'open', kind: 'text', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Druhá.', other: 'Jiná druhá.' },
  ];
  const r = bulkResolve(p, ['mcm1', 'mcm2'], 'keep');
  eq('bulk keep, two markers in one text: both removed', [r.done.length, p.blocks[0].text], [2, 'První. Druhá.']);
}
{
  // An open value record (no marker involved) can't be deleted either; place gone + summary are "stale"
  const m = merged();
  eq('an open value record: not deletable', canDeleteConflict(m, rec(m, 's2')), false);
  m.blocks = m.blocks.filter((b) => b.id !== 's2');
  m.mergeConflicts!.push({ id: 'mcsum1', state: 'open', kind: 'summary', other: '{"n":5}' });
  const st = bulkTargets(m, visibleConflicts(m, 'all'), 'stale').map((c) => c.id).sort();
  eq('stale targets: a record whose place is gone, a summary', st, [rec(m, 's2').id, 'mcsum1'].sort());
  eq('summary note declined by the count', [1, 3, 5].map((k) => summaryNote(k).split('.')[0]), ['Další 1 místo se do seznamu nevešlo', 'Další 3 místa se do seznamu nevešla', 'Dalších 5 míst se do seznamu nevešlo']);
}
eq('plural forms', [plural(1, 'a', 'b', 'c'), plural(3, 'a', 'b', 'c'), plural(5, 'a', 'b', 'c'), plural(0, 'a', 'b', 'c')], ['a', 'b', 'c', 'c']);

// ---- #35: the other image version kept on this device only – shown and used only over "my" version
{
  const png = (fill: number, n = 300_000) => {
    const b = new Uint8Array(8 + n);
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    b.fill(fill, 8);
    return 'data:image/png;base64,' + Buffer.from(b).toString('base64');
  };
  const MINE = png(1);
  const THEIRS = png(2);
  const bb = clone(base);
  bb.beatBoard.beats.push({ id: 'k1', title: 'K', text: '', color: '', laneId: bb.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
  const l2 = clone(bb);
  const r2 = clone(bb);
  l2.beatBoard.beats[0].image = MINE;
  r2.beatBoard.beats[0].image = THEIRS;
  const res = merge3(bb, l2, r2, { now: NOW });
  const dev = { value: res.report.deviceOnly[0].value, keptHash: res.report.deviceOnly[0].keptHash };
  const img = (p: Project) => p.mergeConflicts!.find((c) => c.kind === 'image')!;
  const fresh = () => clone(res.project);

  eq('D-064: without the kept version only the record (no use)', viewConflict(fresh(), img(fresh())).canUseOther, false);
  const v = viewConflict(fresh(), img(fresh()), dev);
  eq('#35 with the version on this device: may be used, said so', [v.canUseOther, v.other === THEIRS, v.why], [true, true, 'Druhá verze je uložená v tomto zařízení.']);

  {
    const p = fresh();
    const r = resolveConflict(p, img(p).id, 'other', { now: NOW, by: 'Jana' }, dev);
    eq('D26 used: the card has the other image, resolved, chosen = its hash', [r.ok, p.beatBoard.beats[0].image === THEIRS, img(p).state, img(p).res?.how, img(p).res?.chosen === valueHash(THEIRS)], [true, true, 'resolved', 'other', true]);
    // D27 the record deleted: its trace keeps the chosen version – the same conflict found again stays decided.
    deleteConflicts(p, [img(p).id]);
    const again = merge3(p, p, r2, { now: NOW });
    eq('D27 found again after use + delete: nothing new', again.report.total, 0);
  }
  {
    const p = fresh();
    p.beatBoard.beats[0].image = png(3);
    eq('D28 the image changed meanwhile: not offered', viewConflict(p, img(p), dev).canUseOther, false);
    const r = resolveConflict(p, img(p).id, 'other', {}, dev);
    eq('D28 … forced: refused, nothing changed', [r.ok, p.beatBoard.beats[0].image === png(3), img(p).state], [false, true, 'open']);
  }
  {
    const p = fresh();
    p.beatBoard.beats[0].image = THEIRS;
    eq('D29 the card already has the other version: not offered', deviceOtherFits(p, img(p), dev).ok, false);
  }
  {
    const p = fresh();
    p.beatBoard.beats = [];
    eq('D30 the card deleted: not offered', [viewConflict(p, img(p), dev).canUseOther, resolveConflict(p, img(p).id, 'other', {}, dev).ok], [false, false]);
    const q = fresh();
    delete q.beatBoard.beats[0].image;
    eq('D30 the image removed: not offered', deviceOtherFits(q, img(q), dev).ok, false);
  }
  {
    // D32 an earlier version's row (no keptHash): the record id decides.
    const p = fresh();
    eq('D32 earlier row, my version still there: offered', deviceOtherFits(p, img(p), { value: THEIRS }).ok, true);
    p.beatBoard.beats[0].image = png(4);
    eq('D32 earlier row, image changed: not offered', deviceOtherFits(p, img(p), { value: THEIRS }).ok, false);
  }
  {
    // D31 an "again" id: the earlier-row check can't match it – never offered without keptHash.
    const p = fresh();
    const c = img(p);
    c.id = 'mcagain1';
    eq('D31 an id that is not from the two versions: not offered (earlier row)', deviceOtherFits(p, c, { value: THEIRS }).ok, false);
  }
  {
    // D33 an image record elsewhere than a Beat Board card.
    const p = fresh();
    const c = { ...img(p), place: { col: 'bible', item: 'x', field: 'image' } };
    eq('D33 not a Beat Board card: not offered', deviceOtherFits(p, c, dev).ok, false);
  }
  {
    // security: only an accepted image may be used (SVG never).
    const p = fresh();
    const svg = 'data:image/svg+xml;base64,' + Buffer.from('<svg/>').toString('base64');
    eq('an SVG kept as the other version: never used', deviceOtherFits(p, img(p), { value: svg, keptHash: dev.keptHash }).ok, false);
  }
}

eq('U1 a copy of a local file: only in the app\'s folder (short)', [deviceCopyWhere('file'), /prohlížeč/.test(deviceCopyWhere('file'))], ['v zařízení, kde vznikla, ve složce Dokumenty › AIDraft', false]);
eq('U1 a shared project\'s copy: app or browser of the device that made it', [/Dokumenty › AIDraft/.test(deviceCopyWhere('shared')), /prohlížeči na úvodní stránce/.test(deviceCopyWhere('shared'))], [true, true]);
{
  const img = { id: 'i1', state: 'open', kind: 'image', onDevice: true, at: '2026-12-15T10:00:00.000Z' } as const;
  const copy = (at: string, file = 'P (konflikt)') => ({ id: `c${at}`, state: 'open', kind: 'copy', copy: { file, src: 'drive' }, at }) as const;
  const p = (...cs: object[]) => ({ ...newProject(), mergeConflicts: [img, ...cs] }) as unknown as Project;
  eq('C4 a copy made right after the image record: named', imageCopyOf(p(copy('2026-12-15T10:00:02.000Z')), img as never)?.copy?.file, 'P (konflikt)');
  eq('C4 a copy from before, or much later: not that one', [imageCopyOf(p(copy('2026-12-15T09:59:00.000Z')), img as never), imageCopyOf(p(copy('2026-12-15T10:30:00.000Z')), img as never)], [undefined, undefined]);
  eq('C4 two copies then: the nearest one named', imageCopyOf(p(copy('2026-12-15T10:05:00.000Z', 'Pozdější'), copy('2026-12-15T10:00:02.000Z')), img as never)?.copy?.file, 'P (konflikt)');
  eq('C4 a copy already gone: not named', imageCopyOf(p({ ...copy('2026-12-15T10:00:02.000Z'), state: 'gone' }), img as never), undefined);
  eq('C4 a record not on the device only: none', imageCopyOf(p(copy('2026-12-15T10:00:02.000Z')), { ...img, onDevice: undefined } as never), undefined);
}
// #112 (D-098): narrow markers – "use the other" and "keep mine" for each, on both devices.
{
  const P = (bs: Block[]) => {
    const p = newProject(bs);
    p.rev = { updatedAt: 1, version: 1, lv: 2 };
    return p;
  };
  const b0 = P([B('a1', 'action', 'Dé jde ven.')]);
  const x = P([B('a1', 'action', 'Gé hraje. Dé jde domů.')]);
  const y = P([B('a1', 'action', 'Há spí. Dé jde pryč.')]);
  for (const [dev, l, r, mine, other] of [
    ['X', x, y, ['Gé hraje.', 'Dé jde domů.'], ['Há spí.', 'Dé jde pryč.']],
    ['Y', y, x, ['Há spí.', 'Dé jde pryč.'], ['Gé hraje.', 'Dé jde domů.']],
  ] as const) {
    const m0 = merge3(b0, l, r, { now: NOW }).project;
    const recs = (p: Project) => p.mergeConflicts!.filter((c) => c.place?.item === 'a1');
    eq(`#112 ${dev}: two narrow records`, recs(m0).map((c) => [c.kept, c.other]), [[mine[0], other[0]], [mine[1], other[1]]]);
    for (const how of ['other', 'kept'] as const) {
      const m = JSON.parse(JSON.stringify(m0)) as Project;
      const ok = recs(m).map((c) => resolveConflict(m, c.id, how, { now: NOW }).ok);
      const want = how === 'other' ? `${other[0]} ${other[1]}` : `${mine[0]} ${mine[1]}`;
      eq(`#112 ${dev}: ${how === 'other' ? 'use the other' : 'keep mine'} for both narrow markers`, [ok, m.blocks[0].text], [[true, true], want]);
    }
  }
}

// Neither version is in the paragraph any more (#728, D-258): the one kept at the merge is shown too, to be copied.
{
  const p = clone(base);
  p.blocks[1].text = 'Ne, Eva jde.';
  p.mergeConflicts = [{ id: 'mc1abc', state: 'open', kind: 'value', place: { col: 'blocks', item: 'a1', field: 'text' }, kept: 'Eva spí.', other: 'Jan volá.', at: NOW }];
  const c = p.mergeConflicts[0];
  const see = (text: string) => ((v) => [v.mine, v.other, v.was ?? null, v.canUseOther])(viewConflict({ ...p, blocks: p.blocks.map((b) => (b.id === 'a1' ? { ...b, text } : b)) }, c));
  eq('#728 changed since: all three texts, the other one is not offered', see('Ne, Eva jde.'), ['Ne, Eva jde.', 'Jan volá.', 'Eva spí.', false]);
  eq('#728 the kept one is there: two texts, the other one may be used', see('Eva spí.'), ['Eva spí.', 'Jan volá.', null, true]);
  eq('#728 the other one is there: the two texts', see('Jan volá.'), ['Jan volá.', 'Eva spí.', null, true]);
  eq('#728 written on from the kept one: nothing of it is missing', see('Eva spí. Dlouho.'), ['Eva spí. Dlouho.', 'Jan volá.', null, false]);
  eq('#728 cleared: the kept one is shown', see(''), ['', 'Jan volá.', 'Eva spí.', false]);
  const q = clone(p);
  eq('#728 „Použít druhou“ does nothing, „Ponechat moji“ leaves the text and the record', [resolveConflict(q, c.id, 'other').ok, resolveConflict(q, c.id, 'kept').ok, q.blocks[1].text, viewConflict(q, q.mergeConflicts![0]).was], [false, true, 'Ne, Eva jde.', 'Eva spí.']);
  c.kept = '';
  eq('#728 nothing was there: nothing more to show', see('Ne, Eva jde.')[2], null);
}

// An edit of an item a collaborator deleted (#571, D-199): recorded, readable whether the item is gone or back.
{
  const p = clone(base);
  const was = { id: 'd9', date: '2027-01-09', title: 'Hrad', callTime: '', notes: 'Staré' };
  const at = { col: 'sdays', item: 'd9', field: 'notes' };
  eq('deleted item: empty or unchanged text – nothing recorded', [keepDeletedEdit(p, at, was, ' '), keepDeletedEdit(p, at, was, 'Staré'), p.mergeConflicts], [false, false, undefined]);
  eq('deleted item: the text recorded', [keepDeletedEdit(p, at, was, 'Nové', 'Jana'), p.mergeConflicts?.length, p.mergeConflicts?.[0].by], [true, 1, 'Jana']);
  eq('deleted item: another text – another record, the same one – none', [keepDeletedEdit(p, at, was, 'Jiné'), keepDeletedEdit(p, at, was, 'Nové'), p.mergeConflicts?.length], [true, true, 2]);
  const c = p.mergeConflicts!.find((x) => x.other === 'Nové')!;
  const v = viewConflict(p, c);
  eq('deleted item: label and text shown, nothing to choose', [placeLabel(p, c), v.other, v.canUseOther, v.status, v.why?.includes('zůstal jen tady')], ['Natáčecí den „Hrad“ · poznámky', 'Nové', false, 'info', true]);
  eq('deleted item: the other version cannot be used from the list', resolveConflict(clone(p), c.id, 'other').ok, false);
  const q = clone(p);
  eq('deleted item: marked resolved', [resolveConflict(q, c.id, 'done').ok, q.mergeConflicts!.find((x) => x.id === c.id)?.state], [true, 'resolved']);
  p.schedule.days.push({ ...was, notes: 'Teď', items: [] });
  eq('deleted item back with another text: the text of the edit stays shown, said so', [viewConflict(p, c).other, viewConflict(p, c).why?.includes('něco jiného')], ['Nové', true]);
  p.schedule.days[p.schedule.days.length - 1].notes = 'Nové';
  eq('deleted item back with the edit: said that it is back', [viewConflict(p, c).other, viewConflict(p, c).why?.includes('vrátila do projektu')], ['Nové', true]);
  eq('deleted item: never among the outdated ones', bulkTargets(p, [c], 'stale').length, 0);
  const t = clone(base);
  eq('deleted item: a time typed digit by digit – one record, the last value', [keepDeletedEdit(t, { ...at, field: 'callTime' }, was, '01:00'), keepDeletedEdit(t, { ...at, field: 'callTime' }, was, '12:00'), t.mergeConflicts?.filter((x) => x.state === 'open').map((x) => x.other)], [true, true, ['12:00']]);
  eq('… back to the first value: that one', [keepDeletedEdit(t, { ...at, field: 'callTime' }, was, '01:00'), t.mergeConflicts?.filter((x) => x.state === 'open').map((x) => x.other)], [true, ['01:00']]);
  eq('an item that is there: nothing recorded', keepDeletedEdit(p, at, was, 'Další'), false);
  // A footnote (#359): no item of its own – in the script's marks, or with a paragraph put away.
  const f = clone(base);
  const fn = { id: 'fn1', text: 'Viz archiv' };
  const fat = { col: 'footnote', item: 'fn1', field: 'text' };
  f.textMarks = [{ blockId: 'a1', start: 1, end: 2, kind: 'footnote', note: { ...fn } }];
  eq('footnote in the script: nothing recorded', keepDeletedEdit(f, fat, fn, 'Delší text'), false);
  const away = clone(base);
  away.alts = [{ id: 'al1', b: 'a1', type: 'action', text: 'Petr sedí.', at: 1, o: 0, fm: [{ s: 1, e: 2, k: 'footnote', n: { ...fn } }] }];
  eq('footnote with a paragraph put away: nothing recorded', keepDeletedEdit(away, fat, fn, 'Delší text'), false);
  f.textMarks = [];
  eq('footnote deleted: its text recorded', [keepDeletedEdit(f, fat, fn, 'Viz archiv, s. 12'), f.mergeConflicts?.[0].kind, f.mergeConflicts?.[0].other], [true, 'deleted', 'Viz archiv, s. 12']);
  const fr = normalizeProject(clone(f)).mergeConflicts![0];
  eq('footnote: the record survives saving, named by its text', [fr.place, placeLabel(f, fr), viewConflict(f, fr).other], [fat, 'Poznámka pod čarou „Viz archiv“ · text', 'Viz archiv, s. 12']);
  f.textMarks = [{ blockId: 'a1', start: 1, end: 2, kind: 'footnote', note: { id: 'fn1', text: 'Vrácená' } }];
  eq('footnote back with another text: the text of the edit', [placeLabel(f, fr), viewConflict(f, fr).other], ['Poznámka pod čarou „Viz archiv“ · text', 'Viz archiv, s. 12']);
  eq('the message names the list', DELETED_EDIT_MSG.includes('Konflikty sloučení'), true);
}

// ---- every value kept as a mark or a number, in words (#618)
{
  const p = clone(base);
  p.beatBoard.lanes[0] = { ...p.beatBoard.lanes[0], id: 'a', name: 'Pomsta' };
  p.noteTags = [{ id: 't1', name: 'Opravit', color: '#e5484d' }];
  p.bible.entities = [{ id: 'e1', kind: 'prop', name: 'Lucerna', description: '', category: '', aliases: [], images: [], updatedAt: 0 }];
  p.bible.cats = [{ id: 'cx', name: 'Zvířata' }];
  p.notes = [{ id: 'n1', blockId: 'a1', start: 0, end: 1, quote: 'P', tag: 't1', text: '', author: '', created: '', draft: '', resolved: false, replies: [] }];
  p.budget.items = [{ id: 'b1', category: 'cast', description: 'X', unit: 'day', quantity: 1, rate: 1, note: '' }];
  p.shots = [{ id: 'h1', sceneId: 's1', name: '', size: 'cu', angle: 'low', move: '', description: '' }];
  p.research = { notes: [{ id: 'r1', title: 'R', text: '', links: [], created: '', updated: '' }], refs: [{ id: 'f1', type: 'book', title: 'Kniha snů', authors: [] }], cites: [] };
  p.revisions.list = [{ id: 'v1', colorIndex: 1, name: 'Modrá', date: '', locked: false }];
  p.work = { statuses: [{ id: 'st1', name: 'K revizi', color: '#3e8ef7' }], marks: { p: { s: 'st1' } }, tasks: [{ id: 'k1', text: 'U', created: '' }] };
  p.beatBoard.beats = [{ id: 'k1', title: 'K', text: '', color: '', laneId: 'a', start: 0, length: 1, comments: [] }];
  p.alts = [{ id: 'l1', b: 'a1', type: 'action', text: 'X', at: 1, o: 0 }];
  p.schedule.days = [{ id: 'y1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'q1', isBanner: true, bannerKind: 'move' }] }];
  const w = (col: string, item: string, field: string, v: string) => shownVersion(p, { id: 'mcw', state: 'open', kind: 'value', place: { col, item, field }, kept: '', other: v }, v);
  const all: [string, string, string, string, string][] = [
    ['blocks', 's1', 'color', 'a', 'Dějová linka: Pomsta'],
    ['blocks', 's1', 'color', '', 'Dějová linka: žádná'],
    ['blocks', 's1', 'color', 'nic', 'Dějová linka: smazaná linka'],
    ['blocks', 'c1', 'dual', '1', 'Dvojitý dialog: ano'],
    ['blocks', 'c1', 'dual', '', 'Dvojitý dialog: ne'],
    ['blocks', 'c1', 'type', 'dialogue', 'Dialog'],
    ['blocks', 'c1', 'type', 'constructor', 'constructor'],
    ['blocks', 'zz', 'color', '', ''],
    ['wmark', 'p', 's', 'st1', 'K revizi'],
    ['wmark', 'p', 's', 'xx', 'smazaný stav'],
    ['wmark', 'p', 's', '', ''],
    ['f', 'lock', 'lock', 'true', 'zamčeno'],
    ['f', 'lock', '', 'false', 'odemčeno'],
    ['f', 'pageSize', 'pageSize', 'letter', 'US Letter'],
    ['f', 'rstyle', 'rstyle', 'apa', 'APA 7'],
    ['f', 'rev', 'current', 'v1', 'Modrá'],
    ['f', 'rev', 'current', '"v1"', 'Modrá'],
    ['f', 'rev', 'current', 'null', 'žádná'],
    ['f', 'pageLayout', 'width', '61', '61 znaků (Modern)'],
    ['f', 'pageLayout', 'width', '', '60 znaků (Standard)'],
    ['beats', 'k1', 'color', '', 'barva linky'],
    ['alt', 'l1', 'type', 'shot', 'Záběr'],
    ['strips', 'q1', 'bannerKind', 'lunch', 'Oběd'],
    ['f', 'rev', 'active', 'true', 'ano'],
    ['f', 'shotOpts', 'orphans', 'delete', 'záběry smazat se scénou'],
    ['f', 'pageLayout', 'format', 'playcz', 'Divadelní hra (český rukopis)'],
    ['f', 'pageLayout', 'format', '', 'Film'],
    ['f', 'pageLayout', 'std', '', 'ne'],
    ['f', 'pageLayout', 'top', '1.25', '1.25'],
    ['f', 'meta', 'hfFirst', '1', 'ano'],
    ['f', 'meta', 'title', 'true', 'true'],
    ['f', 'noteTags', 'noteTags[t1].color', '#e5484d', 'červená (#e5484d)'],
    ['f', 'noteTags', 'noteTags[t1].name', '#e5484d', '#e5484d'],
    ['notes', 'n1', 'tag', 't1', 'Opravit'],
    ['notes', 'n1', 'resolved', 'true', 'ano'],
    ['budget', 'b1', 'category', 'crew', 'Štáb (Crew)'],
    ['budget', 'b1', 'unit', 'week', 'týden'],
    ['budget', 'b1', 'perShootDay', '', 'ne'],
    ['budget', 'b1', 'rate', '1500', '1500'],
    ['shots', 'h1', 'size', 'ms', 'MS – Polocelek (medium shot)'],
    ['shots', 'h1', 'angle', 'eye', 'Úroveň očí (eye level)'],
    ['shots', 'h1', 'sceneId', 's2', 'EXT. ULICE - NOC'],
    ['shots', 'h1', 'sceneId', 'xx', 'smazaná scéna'],
    ['beats', 'b', 'laneId', 'xx', 'smazaná linka'],
    ['bible', 'e1', 'kind', 'location', 'Lokace'],
    ['bible', 'e1', 'bd', 'cx', 'Zvířata'],
    ['bible', 'e1', 'bd', 'xx', 'smazaná kategorie'],
    ['bible', 'e1', 'aliases', '["A","B"]', 'A, B'],
    ['rnote', 'r1', 'kind', '', 'Rešerše'],
    ['rnote', 'r1', 'ref', 'f1', 'Kniha snů'],
    ['rref', 'f1', 'type', 'film', 'Film / video'],
    ['rref', 'f1', 'authors', '[{"family":"Nová","given":"Jana"},{"literal":"ÚJČ"}]', 'Jana Nová, ÚJČ'],
    ['wtask', 'k1', 'done', 'true', 'ano'],
    ['wtask', 'k1', 'done', '', 'ne'],
    ['wtask', 'k1', 'a', '{"n":"Jana","u":"u1"}', 'Jana'],
    ['wst', 'st1', 'color', '#2FBF71', 'zelená (#2fbf71)'],
    ['f', 'rev', 'palette', '[{"mark":"#111111","name":"Bílá","paper":"#ffffff"},{"mark":"#222222","name":"Modrá","paper":"#aaccff"}]', 'Bílá (#ffffff / #111111), Modrá (#aaccff / #222222)'],
    ['f', 'meta', 'author', '"Kolektiv"', '"Kolektiv"'],
    ['f', 'meta', 'author', 'true', 'true'],
    ['bible', 'e1', 'category', '"Zbraň"', '"Zbraň"'],
    ['rref', 'f1', 'x', '{"n":"Jana","jiné":1}', '{"n":"Jana","jiné":1}'],
  ];
  for (const [col, item, field, v, want] of all) eq(`#618 words: ${col}.${field} „${v}“`, w(col, item, field, v), want);
  eq('#618 words: the bookmark item, its deleted one', [w('bmark', 'xx', 'entityId', 'e1'), w('bmark', 'xx', 'entityId', 'e9')], ['Lucerna', 'smazaná položka']);
  eq('#618 words: card types', [w('btype', 'k', '', '{"t":"note"}'), w('btype', 'k', 't', 'turn')], ['Poznámka', 'Dějový zlom']);
  eq('#618 words: colours', ['#3e8ef7', '#e5484d', '#b18cf0', '#2ec4b6', '#f5a524', '#f5c451', '#46a758', '#e66fb3', '#9a9ca8', '#ffffff', '#000000', 'x'].map((c) => colorWords(c)?.replace(/ .*/, '') ?? null), ['modrá', 'červená', 'fialová', 'tyrkysová', 'oranžová', 'žlutá', 'zelená', 'růžová', 'šedá', 'bílá', 'černá', null]);
  {
    // A revision started on one side, the revisions left on the other: the record has it by name.
    const at = (current: string | null): Project => ({ ...clone(p), revisions: { ...clone(p).revisions, current, list: ['v1', 'v2'].map((id, i) => ({ id, colorIndex: i + 1, name: i ? 'Růžová' : 'Modrá', date: '', locked: false })) } });
    const m = merge3(at('v1'), at('v2'), at(null));
    const c = m.report.found.find((x) => x.place?.field === 'current');
    eq('#618 words: a revision against none, from a merge', c ? [shownVersion(m.project, c, c.kept!), shownVersion(m.project, c, c.other!)] : m.report.found, ['Růžová', 'žádná']);
  }
  const text = { id: 'mct', state: 'open' as const, kind: 'text' as const, place: { col: 'blocks', item: 'a1', field: 'text' }, kept: '', other: 'true' };
  eq('#618 words: a text stays as it is', shownVersion(p, text, 'true'), 'true');
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
