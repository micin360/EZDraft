// Conflict list in the app (D-064, K3): place labels, what a record means now, resolving.
import { markerRange, placeLabel, removeLeftoverMarker, resolveConflict, viewConflict } from '../src/conflicts';
import { visibleConflicts, whenText } from '../src/conflictview';
import { merge3 } from '../src/local/merge';
import { Block, newProject, Project } from '../src/types';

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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
