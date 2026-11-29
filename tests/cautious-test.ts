// Cautious merge (D-063, K2a): markers in longer texts, records, limits, idempotence.
import { findMarkers, formatMarker, stripMarkers, valueConflictId, valueHash } from '../src/conflicts';
import { merge3, mergeText } from '../src/local/merge';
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
const base = newProject([B('s1', 'scene', 'INT. KAVÁRNA - DEN'), B('a1', 'action', 'Petr sedí u okna. Čeká.'), B('c1', 'character', 'PETR'), B('d1', 'dialogue', 'Ahoj.')]);
const txt = (p: Project, id: string) => p.blocks.find((b) => b.id === id)?.text;

// ------------------------------------------------------------------ markers
{
  eq('marker: format and find', findMarkers('Věta. ' + formatMarker('Jiná věta.')), [{ start: 6, end: 6 + formatMarker('Jiná věta.').length, other: 'Jiná věta.' }]);
  eq('marker: {{…}}, upper case, NFD accepted', ['{{druhá verze: x}}', '{{DRUHÁ VERZE: y}}', '⟦druhá verze: z⟧'].map((m) => findMarkers('A ' + m)[0]?.other), ['x', 'y', 'z']);
  eq('marker: empty other version (deleted there)', findMarkers('A ⟦druhá verze: ⟧')[0]?.other, '');
  eq('marker: a version with ⟧ uses the {{ }} form and reads back', findMarkers('A ' + formatMarker('a ⟧ b'))[0]?.other, 'a ⟧ b');
  eq('stripMarkers: the text without markers', stripMarkers('Věta. ⟦druhá verze: X.⟧ Další. {{druhá verze: Y}}'), 'Věta. Další.');
  eq('plain {{ }} without the words is text', findMarkers('A {{jiné}} B').length, 0);
}

// ------------------------------------------------------------------ records and fields
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr sedí u okna. Čeká na Janu.';
  r.blocks[1].text = 'Petr sedí u okna. Čeká na vlak.';
  l.blocks[0].text = 'INT. KAVÁRNA - NOC';
  r.blocks[0].text = 'INT. KAVÁRNA - RÁNO';
  l.blocks[3].type = 'action';
  r.blocks[3].type = 'parenthetical';
  l.meta.title = 'Film A';
  r.meta.title = 'Film B';
  const { project: m, report } = merge3(base, l, r, { now: NOW });
  eq('action: the local sentence + a marker with the other', txt(m, 'a1'), 'Petr sedí u okna. Čeká na Janu. ⟦druhá verze: Čeká na vlak.⟧');
  eq('scene heading: no marker, the local text stays', txt(m, 's1'), 'INT. KAVÁRNA - NOC');
  eq('type, title: local values', [m.blocks[3].type, m.meta.title], ['action', 'Film A']);
  const recs = (m.mergeConflicts ?? []).map((c) => `${c.kind}:${c.place?.col}/${c.place?.item}/${c.place?.field}:${c.kept}|${c.other}`).sort();
  eq('records: text, heading, type, title (all four)', recs, [
    'text:blocks/a1/text:Čeká na Janu.|Čeká na vlak.',
    'value:blocks/d1/type:action|parenthetical',
    'value:blocks/s1/text:INT. KAVÁRNA - NOC|INT. KAVÁRNA - RÁNO',
    'value:f/meta/title:Film A|Film B',
  ]);
  eq('report: 4 found, all open, time set', [report.total, report.found.length, report.found.every((c) => c.state === 'open' && c.at === NOW)], [4, 4, true]);
  const { project: m2 } = merge3(base, r, l, { now: NOW });
  eq('the other order: the same record ids', (m2.mergeConflicts ?? []).map((c) => c.id).sort(), (m.mergeConflicts ?? []).map((c) => c.id).sort());

  // Merged again (the result against either side): nothing new, no nested / doubled markers
  const again = merge3(base, m, r, { now: NOW });
  eq('merge of a merge: the text unchanged, no new records', [txt(again.project, 'a1'), again.report.found.length], [txt(m, 'a1'), 0]);
  const again2 = merge3(base, r, m, { now: NOW });
  eq('… the other way round: no nested marker, no new record', [findMarkers(txt(again2.project, 'a1') ?? '').length <= 1, (txt(again2.project, 'a1') ?? '').includes('⟦⟦'), again2.report.found.length], [true, false, 0]);

  // What was typed while merging (applyMerged: merge3(snapshot, cur, merged)) – no new marker
  const cur = clone(l);
  cur.blocks[3].text = 'Ahoj, Jano.';
  const typed = merge3(l, cur, m, { now: NOW });
  eq('typed elsewhere during a merge: the marker kept once, the typing kept, no new record', [txt(typed.project, 'a1'), txt(typed.project, 'd1'), typed.report.found.length], [txt(m, 'a1'), 'Ahoj, Jano.', 0]);
}

// ------------------------------------------------------------------ automatic merges stay automatic
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr sedí u velkého okna. Čeká.';
  r.blocks[1].text = 'Petr sedí u okna. Čeká dlouho.';
  const { project: m, report } = merge3(base, l, r, { now: NOW });
  eq('changes in different sentences: both, no record', [txt(m, 'a1'), report.total], ['Petr sedí u velkého okna. Čeká dlouho.', 0]);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.blocks[2].text = 'PETR NOVÁK';
  r2.blocks[2].text = 'PETRA';
  eq('short text, the same place differently: local + record', [txt(merge3(base, l2, r2).project, 'c1'), merge3(base, l2, r2).report.total], ['PETR NOVÁK', 1]);
}

// ------------------------------------------------------------------ deleted vs edited element
{
  const l = clone(base);
  const r = clone(base);
  l.blocks = l.blocks.filter((b) => b.id !== 'd1');
  r.blocks[3].text = 'Ahoj, jak se máš?';
  const { project: m } = merge3(base, l, r, { now: NOW });
  const rec = (m.mergeConflicts ?? []).find((c) => c.place?.item === 'd1');
  eq('deleted on one side, edited on the other: stays deleted, the edit is a record', [m.blocks.some((b) => b.id === 'd1'), rec?.kind, rec?.kept, rec?.other], [false, 'text', '', 'Ahoj, jak se máš?']);
}

// ------------------------------------------------------------------ found again after resolving
{
  const l = clone(base);
  const r = clone(base);
  l.blocks[2].text = 'PETR NOVÁK';
  r.blocks[2].text = 'PETRA';
  const place = { col: 'blocks', item: 'c1', field: 'text' };
  const id = valueConflictId('value', place, 'PETR NOVÁK', 'PETRA');
  // Resolved choosing the local version: found again -> nothing
  l.mergeConflicts = [{ id, state: 'resolved', kind: 'value', place, kept: 'PETR NOVÁK', other: 'PETRA', res: { how: 'kept', chosen: valueHash('PETR NOVÁK') } }];
  eq('found again, the chosen version is here: nothing new', merge3(base, l, r, { now: NOW }).report.found.length, 0);
  // Resolved the other way: reported again
  const l2 = clone(l);
  l2.mergeConflicts = [{ id, state: 'resolved', kind: 'value', place, kept: 'PETR NOVÁK', other: 'PETRA', res: { how: 'other', chosen: valueHash('PETRA') } }];
  const again = merge3(base, l2, r, { now: NOW });
  eq('found again, the rejected version is here: reported', again.report.total, 1);
}

// ------------------------------------------------------------------ limit
{
  const many = newProject(Array.from({ length: 250 }, (_v, i) => B(`c${i}`, 'character', `JMÉNO${i}`)));
  const l = clone(many);
  const r = clone(many);
  l.blocks.forEach((b, i) => (b.text = `LEVÁ${i}`));
  r.blocks.forEach((b, i) => (b.text = `PRAVÁ${i}`));
  const { project: m, report } = merge3(many, l, r, { now: NOW });
  const summary = (m.mergeConflicts ?? []).filter((c) => c.kind === 'summary');
  eq('over 200: 200 records + one summary of the other 50, overflow reported', [report.total, (m.mergeConflicts ?? []).length, summary.length, JSON.parse(summary[0]?.other ?? '{}').n, report.overflow], [250, 201, 1, 50, true]);
  const swapped = merge3(many, r, l, { now: NOW }).project.mergeConflicts ?? [];
  eq('… the same 200 chosen in either order', swapped.map((c) => c.id).sort(), (m.mergeConflicts ?? []).map((c) => c.id).sort());
}

// ------------------------------------------------------------------ positions are not reported
{
  const bb = clone(base);
  bb.beatBoard.beats.push({ id: 'k1', title: 'Karta', text: 'Text.', color: '', laneId: bb.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
  const l = clone(bb);
  const r = clone(bb);
  l.beatBoard.beats[0].start = 10;
  r.beatBoard.beats[0].start = 20;
  const { project: m, report } = merge3(bb, l, r, { now: NOW });
  eq('a beat moved differently on each side: local position, no record', [m.beatBoard.beats[0].start, report.total], [10, 0]);
  const l2 = clone(bb);
  const r2 = clone(bb);
  l2.beatBoard.beats[0].image = 'data:image/png;base64,' + 'A'.repeat(300_000);
  r2.beatBoard.beats[0].image = 'data:image/png;base64,' + 'B'.repeat(300_000);
  const im = merge3(bb, l2, r2, { now: NOW });
  const rec = (im.project.mergeConflicts ?? []).find((c) => c.kind === 'image');
  eq('an image over 256 kB: the record keeps it on the device only', [rec?.onDevice, rec?.other, im.report.deviceOnly.length, im.report.deviceOnly[0]?.value.length], [true, undefined, 1, r2.beatBoard.beats[0].image!.length]);
}

// ------------------------------------------------------------------ sentences
eq('a full stop after an abbreviation does not end the sentence', mergeText('Petr šel např. domů. Pak spal.', 'Petr šel např. rychle domů. Pak spal.', 'Petr šel např. pomalu domů. Pak spal.').text, 'Petr šel např. rychle domů. ⟦druhá verze: Petr šel např. pomalu domů.⟧ Pak spal.');
eq('… nor after an ordinal (3. května)', mergeText('Přišel 3. května domů.', 'Přišel 3. května pozdě domů.', 'Přišel 3. května brzy domů.').text, 'Přišel 3. května pozdě domů. ⟦druhá verze: Přišel 3. května brzy domů.⟧');
eq('a marker added on one side, the sentence changed on the other: the change, the marker kept', mergeText('Ahoj.', 'Ahoj. ⟦druhá verze: Čau.⟧', 'Ahoj!').text, 'Ahoj! ⟦druhá verze: Čau.⟧');

// ------------------------------------------------------------------ mergeText helpers
eq('mergeText: conflict flag', [mergeText('Jde.', 'Šel.', 'Běží.').conflict, mergeText('Jde.', 'Šel.', 'Jde.').conflict], [true, false]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
