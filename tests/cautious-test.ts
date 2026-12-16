// Cautious merge (D-063, K2a): markers in longer texts, records, limits, idempotence.
import { findMarkers, formatMarker, stripMarkers, valueConflictId, valueHash, withoutMarkers } from '../src/conflicts';
import { applyEdit } from '../src/revisions';
import { nameTag } from '../src/identity';
import { merge3, mergeNotice, mergeText } from '../src/local/merge';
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
  eq('… the other way round: the same text as merging the two sides that way (#134)', txt(again2.project, 'a1'), txt(merge3(base, r, l, { now: NOW }).project, 'a1'));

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
  eq('deleted on one side, edited on the other: stays deleted, the edit is a record', [m.blocks.some((b) => b.id === 'd1'), rec?.kind, rec?.kept, rec?.other], [false, 'value', '', 'Ahoj, jak se máš?']);
  const long = 'Slovo '.repeat(600);
  const r3 = clone(base);
  r3.blocks[3].text = long;
  const rec3 = (merge3(base, l, r3).project.mergeConflicts ?? []).find((c) => c.place?.item === 'd1');
  eq('… a long edited text (over 2 000 characters) is kept whole', rec3?.other === long, true);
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
  const newRec = (again.project.mergeConflicts ?? []).find((c) => c.state === 'open');
  eq('found again, the rejected version is here: a new open record with a new id', [again.report.total, !!newRec, newRec?.id !== id], [1, true, true]);
  // Its new record resolved choosing the local version -> found once more: nothing
  const l3 = clone(l2);
  l3.mergeConflicts = [...(l2.mergeConflicts ?? []), { ...newRec!, state: 'resolved', res: { how: 'kept', chosen: valueHash('PETR NOVÁK') } }];
  eq('… resolved again choosing the local version: nothing new (along the chain)', merge3(base, l3, r).report.found.length, 0);
}
{
  // K5: who merged is on the records (not in their id); none set -> no name
  const l = clone(base);
  const r = clone(base);
  l.blocks[2].text = 'PETR NOVÁK';
  r.blocks[2].text = 'PETRA';
  const withBy = merge3(base, l, r, { now: NOW, by: 'Jana' }).report.found;
  const noBy = merge3(base, l, r, { now: NOW }).report.found;
  eq('K5: the name of who merged on the record, the same id; none -> no name', [withBy.map((c) => c.by), withBy.map((c) => c.id), noBy.map((c) => 'by' in c)], [['Jana'], noBy.map((c) => c.id), [false]]);
  const many = clone(base);
  const lm = clone(many);
  const rm = clone(many);
  lm.blocks = Array.from({ length: 205 }, (_v, i) => ({ id: `n${i}`, type: 'character' as const, text: `A${i}` }));
  rm.blocks = lm.blocks.map((b) => ({ ...b, text: b.text.replace('A', 'B') }));
  const bm = clone(lm);
  bm.blocks = lm.blocks.map((b) => ({ ...b, text: '' }));
  const sum = merge3(bm, lm, rm, { now: NOW, by: 'Jana' }).report.found.find((c) => c.kind === 'summary');
  eq('K5: the summary record has the name too', sum?.by, 'Jana');
  const long = nameTag('  ' + 'ž'.repeat(150) + '  ');
  eq('K5: a name trimmed, at most 100 characters, none -> nothing', [long?.length, nameTag('   '), nameTag(' Jana ')], [100, undefined, 'Jana']);
  const longRec = merge3(base, l, r, { now: NOW, by: long }).report.found[0];
  eq('K5: a long name (capped) survives validation, the same id', [longRec?.by === long, longRec?.id === noBy[0]?.id], [true, true]);
}
{
  // D-065: a deleted record keeps the chosen version – found again with it: still nothing
  const l = clone(base);
  const r = clone(base);
  l.blocks[2].text = 'PETR NOVÁK';
  r.blocks[2].text = 'PETRA';
  const place = { col: 'blocks', item: 'c1', field: 'text' };
  const id = valueConflictId('value', place, 'PETR NOVÁK', 'PETRA');
  l.mergeConflicts = [{ id, state: 'gone', res: { chosen: valueHash('PETR NOVÁK') } }];
  const m = merge3(base, l, r, { now: NOW });
  eq('deleted (chosen = local) found again: nothing new, the trace stays gone', [m.report.found.length, (m.project.mergeConflicts ?? []).map((c) => `${c.id === id}:${c.state}:${c.res?.chosen === valueHash('PETR NOVÁK')}`)], [0, ['true:gone:true']]);
  // The other side deleted it (trace from there): the same
  const r2 = clone(r);
  r2.mergeConflicts = l.mergeConflicts;
  const l2 = clone(l);
  delete l2.mergeConflicts;
  eq('… the trace came from the other side: nothing new', merge3(base, l2, r2, { now: NOW }).report.found.length, 0);
  // Deleted with the other version chosen: reported again (a new record)
  const l3 = clone(l);
  l3.mergeConflicts = [{ id, state: 'gone', res: { chosen: valueHash('PETRA') } }];
  eq('deleted (chosen = the other) found again: a new record', merge3(base, l3, r, { now: NOW }).report.found.length, 1);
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
  eq('an image over 256 kB: the record keeps it on the device only', [rec?.onDevice, rec?.other, im.report.deviceOnly.length, im.report.deviceOnly[0]?.value.length], [true, undefined, 1, r2.beatBoard.beats[0].image!.length]);  // #35: where it is and which version the other one may replace (kept even though `kept` isn't in the record).
  eq('… with its place and the hash of my version', [im.report.deviceOnly[0]?.place, im.report.deviceOnly[0]?.keptHash, rec?.kept], [{ col: 'beats', item: 'k1', field: 'image' }, valueHash(l2.beatBoard.beats[0].image!), undefined]);
  const l3 = clone(bb);
  l3.beatBoard.beats[0].image = 'data:image/png;base64,small';
  const im3 = merge3(bb, l3, r2, { now: NOW });
  eq('… my version small, the other big: hash of the small one', im3.report.deviceOnly[0]?.keptHash, valueHash(l3.beatBoard.beats[0].image!));
}

// ------------------------------------------------------------------ sentences
eq('a full stop after an abbreviation does not end the sentence', mergeText('Petr šel např. domů. Pak spal.', 'Petr šel např. rychle domů. Pak spal.', 'Petr šel např. pomalu domů. Pak spal.').text, 'Petr šel např. rychle domů. ⟦druhá verze: Petr šel např. pomalu domů.⟧ Pak spal.');
eq('… nor after an ordinal (3. května)', mergeText('Přišel 3. května domů.', 'Přišel 3. května pozdě domů.', 'Přišel 3. května brzy domů.').text, 'Přišel 3. května pozdě domů. ⟦druhá verze: Přišel 3. května brzy domů.⟧');
eq('a marker added on one side, the sentence changed on the other: the change, the marker kept', mergeText('Ahoj.', 'Ahoj. ⟦druhá verze: Čau.⟧', 'Ahoj!').text, 'Ahoj! ⟦druhá verze: Čau.⟧');

// ------------------------------------------------------------------ markers and further typing (G4 K2a)
eq('a marker on one side, the next sentence changed on the other: the change, the marker at its sentence', mergeText('A je tu. B je tu.', 'A je tu. ⟦druhá verze: X.⟧ B je tu.', 'A je tu. C je tu.'), { text: 'A je tu. ⟦druhá verze: X.⟧ C je tu.', conflict: false });
eq('… the other order', mergeText('A je tu. B je tu.', 'A je tu. C je tu.', 'A je tu. ⟦druhá verze: X.⟧ B je tu.'), { text: 'A je tu. ⟦druhá verze: X.⟧ C je tu.', conflict: false });
eq('typed after a sentence while it got a marker: the marker stays with its sentence', mergeText('Čeká na Janu.', 'Čeká na Janu. Odejde.', 'Čeká na Janu. ⟦druhá verze: Čeká na vlak.⟧'), { text: 'Čeká na Janu. ⟦druhá verze: Čeká na vlak.⟧ Odejde.', conflict: false });
eq('a new sentence inserted after a sentence with a marker: no false conflict', mergeText('S. Další.', 'S. Nová. Další.', 'S. ⟦druhá verze: T.⟧ Další.'), { text: 'S. ⟦druhá verze: T.⟧ Nová. Další.', conflict: false });
eq('a conflict in the sentence after one with a marker: its own group and marker', mergeText('A je. ⟦druhá verze: X.⟧ B je.', 'A je. ⟦druhá verze: X.⟧ C je.', 'A je. ⟦druhá verze: X.⟧ D je.').text, 'A je. ⟦druhá verze: X.⟧ C je. ⟦druhá verze: D je.⟧');
eq('the same marker on both sides, the sentence changed on one: the marker once', mergeText('Ahoj.', 'Ahoj. ⟦druhá verze: Čau.⟧', 'Ahoj! ⟦druhá verze: Čau.⟧').text, 'Ahoj! ⟦druhá verze: Čau.⟧');
eq('a version with ⟧ ending in }: read back whole', findMarkers('A ' + formatMarker('a ⟧ b}'))[0]?.other, 'a ] b}');
{
  // Dates, times, scene numbers are one value (D-063) – never made up from two
  const d = newProject();
  d.schedule.days.push({ id: 'day1', date: '2026-11-19', title: 'Den 1', callTime: '06:00', notes: '', items: [] });
  const l = clone(d);
  const r = clone(d);
  l.schedule.days[0].date = '2026-12-19';
  r.schedule.days[0].date = '2026-11-25';
  l.schedule.days[0].callTime = '07:00';
  r.schedule.days[0].callTime = '06:30';
  const { project: m, report } = merge3(d, l, r, { now: NOW });
  eq('shooting day date / time: the local value + records, never mixed', [m.schedule.days[0].date, m.schedule.days[0].callTime, report.total], ['2026-12-19', '07:00', 2]);
}
{
  // Edit times are not work: two devices editing different fields of one Bible entry -> no record
  const d = newProject();
  d.bible.entities.push({ id: 'e1', kind: 'character', name: 'Petr', description: 'Popis.', aliases: [], images: [], scenes: [], updatedAt: 1 } as never);
  const l = clone(d);
  const r = clone(d);
  (l.bible.entities[0] as { name: string; updatedAt: number }).name = 'Petr Novák';
  (l.bible.entities[0] as { updatedAt: number }).updatedAt = 2;
  (r.bible.entities[0] as { description: string; updatedAt: number }).description = 'Jiný popis.';
  (r.bible.entities[0] as { updatedAt: number }).updatedAt = 3;
  eq('Bible: different fields edited on each side -> both, no record for the edit time', merge3(d, l, r, { now: NOW }).report.total, 0);
}
{
  // Fuzz with sentences: merging a merge again changes nothing; no marker nested; no doubled version
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const W = ['Petr', 'jde', 'domů', 'Jana', 'čeká', 'venku', 'prší', 'rychle', 'pak', 'spí'];
  let fresh = 0;
  const NEW = () => `Nové${fresh++}`;
  const sent = () => Array.from({ length: 2 + Math.floor(rnd() * 4) }, () => W[Math.floor(rnd() * W.length)]).join(' ') + (rnd() < 0.8 ? '.' : '!');
  const text = (n: number) => Array.from({ length: n }, sent).join(' ');
  const edit = (t: string) => {
    const ss = t.split('. ');
    const i = Math.floor(rnd() * ss.length);
    ss[i] = rnd() < 0.5 ? sent().replace(/[.!]$/, '') + ' ' + NEW() : ss[i] + ' ' + NEW();
    return ss.join('. ');
  };
  let nested = 0;
  let doubled = 0;
  let lost = 0;
  let unstable = 0;
  const words = (t: string) => new Set(t.match(/[\p{L}]+/gu) ?? []);
  // Words a side added (not in the base) are in the result – in the text or in a marker.
  const check = (res: string, base: string, ...sides: string[]) => {
    if (/⟦[^⟧]*⟦/.test(res)) nested++;
    const vs = findMarkers(res).map((x) => x.other);
    if (new Set(vs).size !== vs.length) doubled++;
    const have = words(res);
    const was = words(base);
    for (const side of sides) for (const w of words(side)) if (!was.has(w) && !have.has(w)) lost++;
  };
  for (let i = 0; i < 300; i++) {
    const b = text(3 + Math.floor(rnd() * 3));
    const l = edit(b);
    const r = edit(b);
    const m = mergeText(b, l, r).text;
    check(m, b, l, r);
    // The merge on the other device (its own version vs the merged one), and with an old base.
    check(mergeText(b, r, m).text, b, r, m);
    check(mergeText(b, m, r).text, b, m, r);
    // The same merge twice gives the same text; a merge merged again with either side (the old base,
    // #134) changes nothing.
    if (mergeText(b, l, r).text !== m || mergeText(b, m, m).text !== m) unstable++;
    if ([mergeText(b, m, l), mergeText(b, m, r), mergeText(b, l, m)].some((q) => q.text !== m || q.conflict)) unstable++;
  }
  eq('fuzz 300 (sentences): never nested / doubled markers, no word lost, deterministic', [nested, doubled, lost, unstable], [0, 0, 0, 0]);
}

// ------------------------------------------------------------------ G4 K2a round 2
{
  const b0 = 'Čeká na Janu. ⟦druhá verze: Čeká na vlak.⟧';
  for (const [name, mine] of [['marker deleted by hand', 'Čeká na Janu.'], ['the other version chosen', 'Čeká na vlak.']] as const) {
    eq(`${name}, the other side typed on: the marker stays deleted`, [mergeText(b0, mine, b0 + ' Odejde.').text, mergeText(b0, b0 + ' Odejde.', mine).text], [mine + ' Odejde.', mine + ' Odejde.']);
  }
  eq('the whole text deleted locally, edited there: no leading space', mergeText('Text tu je.', '', 'Text tu byl.').text, '⟦druhá verze: Text tu byl.⟧');
  eq('a no-break space between changes is a neighbouring place (conflict)', mergeText('Petr čeká v kavárně.', 'Petr čeká u kavárně.', 'Petr čeká v hospodě.').conflict, true);
}
{
  // The block type merged first: changed to a short type on one side -> no marker in it
  const l = clone(base);
  const r = clone(base);
  l.blocks[1].text = 'Petr stojí.';
  r.blocks[1].text = 'Petr leží.';
  r.blocks[1].type = 'character';
  const m = merge3(base, l, r, { now: NOW }).project;
  eq('type changed to character on one side, text on both: local text, no marker', [m.blocks[1].type, txt(m, 'a1')], ['character', 'Petr stojí.']);
  // A deleted block whose synopsis was edited on the other side -> a record of the synopsis
  const b2 = clone(base);
  b2.blocks[0].synopsis = 'Úvod.';
  const l2 = clone(b2);
  const r2 = clone(b2);
  l2.blocks = l2.blocks.filter((x) => x.id !== 's1');
  r2.blocks[0].synopsis = 'Nový úvod.';
  const rec = (merge3(b2, l2, r2, { now: NOW }).project.mergeConflicts ?? []).find((c) => c.place?.item === 's1');
  eq('deleted vs synopsis edited: a record of the synopsis', [rec?.place?.field, rec?.other], ['synopsis', 'Nový úvod.']);
  // A text conflict resolved with the local version: found again -> no marker, no record
  const l3 = clone(base);
  const r3 = clone(base);
  l3.blocks[1].text = 'Petr sedí u okna. Čeká na Janu.';
  r3.blocks[1].text = 'Petr sedí u okna. Čeká na vlak.';
  const first = merge3(base, l3, r3, { now: NOW }).project.mergeConflicts![0];
  l3.mergeConflicts = [{ ...first, state: 'resolved', res: { how: 'kept', chosen: valueHash(first.kept!) } }];
  const again = merge3(base, l3, r3, { now: NOW });
  eq('a text conflict resolved locally, found again: no marker, no record', [txt(again.project, 'a1'), again.report.found.length], ['Petr sedí u okna. Čeká na Janu.', 0]);
  // The title page's draft date is one value
  const l4 = clone(base);
  const r4 = clone(base);
  base.meta.draftDate = '1. 11. 2026';
  l4.meta.draftDate = '2. 11. 2026';
  r4.meta.draftDate = '1. 12. 2026';
  const m4 = merge3(base, l4, r4, { now: NOW });
  eq('draft date: the local value + a record, never mixed', [m4.project.meta.draftDate, m4.report.total], ['2. 11. 2026', 1]);
  base.meta.draftDate = '';
}
{
  // Long vs short fields across the project (D-063) and the shape of the place
  const d = newProject();
  const lane = d.beatBoard.lanes[0].id;
  d.beatBoard.beats.push({ id: 'k1', title: 'Karta', text: 'Text karty.', color: '', laneId: lane, start: 0, length: 5, comments: [{ id: 'cm1', author: 'A', text: 'Komentář.', at: 1 } as never] });
  d.notes.push({ id: 'n1', blockId: d.blocks[0].id, start: 0, end: 1, quote: 'x', text: 'Poznámka.', tag: '', author: 'A', replies: [{ id: 'rp1', author: 'B', text: 'Odpověď.', at: 1 }] } as never);
  d.bible.entities.push({ id: 'e1', kind: 'character', name: 'Petr', description: 'Popis.', aliases: [], images: [], scenes: [] } as never);
  d.budget.items.push({ id: 'i1', category: 'x', description: 'Položka', quantity: 1, unit: 'ks', rate: 10, note: 'Pozn.' } as never);
  const L = clone(d);
  const R = clone(d);
  const setL = (p: Project, suffix: string) => {
    const k = p.beatBoard.beats[0];
    k.title = 'Karta ' + suffix;
    k.text = 'Text karty ' + suffix + '.';
    k.comments[0].text = 'Komentář ' + suffix + '.';
    (p.notes[0] as { text: string }).text = 'Poznámka ' + suffix + '.';
    (p.notes[0] as unknown as { replies: { text: string }[] }).replies[0].text = 'Odpověď ' + suffix + '.';
    (p.bible.entities[0] as { name: string; description: string }).name = 'Petr ' + suffix;
    (p.bible.entities[0] as { description: string }).description = 'Popis ' + suffix + '.';
    (p.budget.items[0] as { description: string; note: string }).description = 'Položka ' + suffix;
    (p.budget.items[0] as { note: string }).note = 'Pozn. ' + suffix + '.';
  };
  setL(L, 'L');
  setL(R, 'R');
  const { project: m } = merge3(d, L, R, { now: NOW });
  const marked = [m.beatBoard.beats[0].text, m.beatBoard.beats[0].comments[0].text, (m.notes[0] as { text: string }).text, (m.notes[0] as unknown as { replies: { text: string }[] }).replies[0].text, (m.bible.entities[0] as { description: string }).description, (m.budget.items[0] as { note: string }).note].map((t) => findMarkers(t).length);
  const plain = [m.beatBoard.beats[0].title, (m.bible.entities[0] as { name: string }).name, (m.budget.items[0] as { description: string }).description].map((t) => findMarkers(t).length);
  eq('long texts get a marker (card, comment, note, reply, Bible description, budget note)', marked, [1, 1, 1, 1, 1, 1]);
  eq('short texts never do (card title, Bible name, budget item)', plain, [0, 0, 0]);
  const fields = (m.mergeConflicts ?? []).map((c) => `${c.place?.col}:${c.place?.field}`).sort();
  eq('the place of a nested text: replies[id].text, comments[id].text', [fields.includes('notes:replies[rp1].text'), fields.includes('beats:comments[cm1].text')], [true, true]);
  // Canvas positions are not reported
  const L2 = clone(d);
  const R2 = clone(d);
  L2.beatBoard.canvas = { pos: { k1: { x: 10, y: 10 } } };
  R2.beatBoard.canvas = { pos: { k1: { x: 50, y: 50 } } };
  eq('a canvas position moved on both sides: no record', merge3(d, L2, R2, { now: NOW }).report.total, 0);
}

// ------------------------------------------------------------------ K2b messages
eq('notice: no conflict -> nothing lost', mergeNotice('file', 0), 'Soubor projektu mezitím změnil jiný program nebo zařízení. Obě verze byly sloučeny – nic se neztratilo.');
eq('notice: 1 / 3 places (Czech plural), the marker named', [/na 1 místě/.test(mergeNotice('drive', 1)), /na 3 místech/.test(mergeNotice('drive', 3)), /seznamu konfliktů/.test(mergeNotice('drive', 1))], [true, true, true]);
eq('notice: an image only on this device -> never "nothing was lost"', [/nic se neztratilo/i.test(mergeNotice('file', 1, 1)), /jen v tomto zařízení/.test(mergeNotice('file', 1, 1))], [false, true]);

// ------------------------------------------------------------------ #29: copies another device made, deleted vs edited
{
  const cp = (id: string, file: string, src: 'drive' | 'shared' | 'file', state: 'open' | 'resolved' = 'open') => ({ id, state, kind: 'copy' as const, copy: { file, src }, at: NOW });
  const b0 = clone(base);
  const l0 = clone(base);
  l0.blocks.push(B('n1', 'action', 'Nový od B.'));
  const r0 = clone(base);
  r0.blocks = r0.blocks.filter((b) => b.id !== 'd1');
  r0.mergeConflicts = [cp('mccopy1', 'Film (konflikt)', 'drive'), cp('mccopy2', 'Vyřešená', 'drive', 'resolved'), { id: 'mcgone1', state: 'gone' }, { id: 'mcval1', state: 'open', kind: 'value', place: { col: 'meta', item: 'meta', field: 'title' }, kept: '"a"', other: '"b"' }, { id: 'mcxyz1', state: 'open', kind: 'xyz' as never }];
  const m0 = merge3(b0, l0, r0, { now: NOW });
  eq('#29 merge3: the other side\'s new copy records (open and resolved), not traces / values / unknown kinds', m0.report.copies.map((c) => c.id), ['mccopy1', 'mccopy2']);
  eq('#29 merge3: … no conflict counted, the records in the project once', [m0.report.total, (m0.project.mergeConflicts ?? []).filter((c) => c.kind === 'copy').length], [0, 2]);
  const inBase = clone(b0);
  inBase.mergeConflicts = [cp('mccopy1', 'Film (konflikt)', 'drive')];
  eq('#29 merge3: a copy record already in the base is not new', merge3(inBase, l0, r0, { now: NOW }).report.copies.map((c) => c.id), ['mccopy2']);
  const inLocal = clone(l0);
  inLocal.mergeConflicts = [cp('mccopy1', 'Film (konflikt)', 'drive'), cp('mccopy2', 'Vyřešená', 'drive', 'resolved')];
  eq('#29 merge3: copy records this side has (made here) are not new', merge3(b0, inLocal, r0, { now: NOW }).report.copies.length, 0);
  // Deleted on the other side, edited here -> lostEdits; the other way round -> not
  const le = clone(base);
  le.blocks[1].text = 'Petr sedí u okna. Čeká dlouho.';
  const rd = clone(base);
  rd.blocks = rd.blocks.filter((b) => b.id !== 'a1');
  const lost = merge3(base, le, rd, { now: NOW });
  eq('#29 merge3: edited here, deleted there – stays deleted, counted as lost here, no marker', [txt(lost.project, 'a1'), lost.report.total, lost.report.lostEdits, lost.report.marked], [undefined, 1, 1, 0]);
  const back = merge3(base, rd, le, { now: NOW });
  eq('#29 merge3: deleted here, edited there – recorded, not lost here', [txt(back.project, 'a1'), back.report.total, back.report.lostEdits], [undefined, 1, 0]);
  const tl = clone(base);
  const tr = clone(base);
  tl.blocks[1].text = 'Petr sedí u okna. Čeká na Janu.';
  tr.blocks[1].text = 'Petr sedí u okna. Čeká na vlak.';
  const ls = clone(base);
  ls.blocks[1].text = 'Petr sedí u okna. Čeká pořád.';
  ls.blocks[1].synopsis = 'Nová synopse.';
  const both = merge3(base, ls, rd, { now: NOW });
  eq('#29 merge3: text and synopsis of one deleted block – 2 records, 1 block', [both.report.total, both.report.lostEdits, both.report.lostBlocks], [2, 2, 1]);
  const tb = mergeNotice('drive', both.report.total, 0, { lostEdits: both.report.lostEdits, lostBlocks: both.report.lostBlocks, marked: both.report.marked });
  eq('#29 notice: … told as one block, nothing "kept as yours"', [/Blok, který jste upravili/.test(tb), /2 bloky/.test(tb), /zůstala vaše verze/.test(tb)], [true, false, false]);
  eq('#29 merge3: a text conflict is marked', merge3(base, tl, tr, { now: NOW }).report.marked, 1);
}
{
  const cp = (file: string, src: 'drive' | 'shared' | 'file') => ({ id: `mc${file.length}${src}`, state: 'open' as const, kind: 'copy' as const, copy: { file, src } });
  const t0 = mergeNotice('drive', 0, 0, { copies: [cp('Film (konflikt)', 'drive')] });
  eq('#29 notice: a copy, no conflict – named, where, never "both merged / nothing lost"', [/„Film \(konflikt\)“/.test(t0), /Google Disku vedle projektu/.test(t0), /Obě verze byly sloučeny|nic se neztratilo/i.test(t0), /něco chybí/.test(t0)], [true, true, false, true]);
  const ts = mergeNotice('file', 0, 0, { copies: [cp('Sdílená', 'shared')] });
  const tf = mergeNotice('file', 0, 0, { copies: [cp('Soubor', 'file')] });
  eq('#29 notice: a device copy (shared / local file) – on the device, never "on Google Drive"', [/v zařízení/.test(ts), /Google Disk/.test(ts), /v zařízení/.test(tf), /Google Disk/.test(tf)], [true, false, true, false]);
  const tn = mergeNotice('drive', 0, 0, { copies: [{ id: 'mcnoname', state: 'open', kind: 'copy' }] });
  eq('#29 notice: a copy without a name – no empty quotes / undefined', [/„“|undefined/.test(tn), /konfliktní kopie/.test(tn)], [false, true]);
  const tl = mergeNotice('drive', 1, 0, { lostEdits: 1, marked: 0 });
  eq('#29 notice: an edited block deleted by the other version – said so; not "yours kept", no marker', [/druhá verze smazala/.test(tl), /zůstala vaše verze/.test(tl), /⟦/.test(tl), /nic se neztratilo/i.test(tl)], [true, false, false, true]);
  const tm = mergeNotice('drive', 3, 0, { lostEdits: 1, marked: 0, copies: [cp('K', 'drive')] });
  eq('#29 notice: 3 conflicts, 1 of them lost here, a copy – "na 2 místech", no marker, the copy, no "nothing lost"', [/na 2 místech/.test(tm), /⟦/.test(tm), /Blok, který jste upravili/.test(tm), /„K“/.test(tm), /nic se neztratilo/i.test(tm)], [true, false, true, true, false]);
  const tv = mergeNotice('drive', 2, 0, { marked: 1 });
  eq('#29 notice: a marker named only when a text has one', [/⟦/.test(tv), /⟦/.test(mergeNotice('drive', 2, 0, { marked: 0 }))], [true, false]);
  eq('#29 notice: 2 / 6 edited blocks deleted (Czech plural)', [/2 bloky/.test(mergeNotice('drive', 2, 0, { lostEdits: 2 })), /6 bloků/.test(mergeNotice('drive', 6, 0, { lostEdits: 6 }))], [true, true]);
  const many = mergeNotice('drive', 0, 0, { copies: ['A', 'BB', 'CCC', 'DDDD', 'EEEEE', 'FFFFFF'].map((f) => cp(f, 'drive')) });
  eq('#29 notice: many copies – 3 names and the rest counted', [/„A“, „BB“, „CCC“ a 3 dalších/.test(many), /DDDD/.test(many)], [true, false]);
  const two = mergeNotice('drive', 0, 0, { copies: [cp('A', 'drive'), cp('BB', 'shared')] });
  eq('#29 notice: two copies in different places – both names, pointed to the list', [/„A“ a „BB“/.test(two), /seznam konfliktů/.test(two)], [true, true]);
  eq('#29 notice: no details – as before', mergeNotice('drive', 1), mergeNotice('drive', 1, 0, {}));
}

// ------------------------------------------------------------------ K2c: print / export without markers, revisions
{
  const p = clone(base);
  p.blocks[1].text = 'Petr sedí. ⟦druhá verze: Petr stojí.⟧ Čeká na Janu.';
  p.blocks[1].synopsis = 'Úvod. {{druhá verze: Jiný úvod.}}';
  p.beatBoard.beats.push({ id: 'k1', title: 'K', text: 'Karta. ⟦druhá verze: Jiná.⟧', color: '', laneId: p.beatBoard.lanes[0].id, start: 0, length: 5, comments: [] });
  // A revision mark on "Čeká na Janu." (after the marker)
  const at = p.blocks[1].text.indexOf('Čeká');
  p.revisions.marks.a1 = { m: [[at, at + 'Čeká na Janu.'.length, 'r1']] };
  const shift = (m: unknown, a: string, b: string) => applyEdit(m as never, a, b, null);
  const out = withoutMarkers(p, shift);
  eq('printed / exported text: the kept version, no markers', [out.blocks[1].text, out.blocks[1].synopsis, out.beatBoard.beats[0].text], ['Petr sedí. Čeká na Janu.', 'Úvod.', 'Karta.']);
  const [s0, e0] = out.revisions.marks.a1.m[0];
  eq('… a revision mark still covers its text', out.blocks[1].text.slice(s0, e0), 'Čeká na Janu.');
  eq('… the project itself unchanged', p.blocks[1].text.includes('⟦'), true);
}
{
  // Merge: revision marks of the local side follow the merged text
  const b = clone(base);
  b.blocks[1].text = 'Petr sedí. Čeká na Janu.';
  b.revisions.list = [{ id: 'r1', colorIndex: 0, name: 'Modrá', date: '2026-11-01', locked: false }];
  const l = clone(b);
  const r = clone(b);
  l.blocks[1].text = 'Petr stojí. Čeká na Janu.';
  r.blocks[1].text = 'Petr leží. Čeká na Janu.';
  const at = l.blocks[1].text.indexOf('Čeká');
  l.revisions.marks.a1 = { m: [[at, at + 'Čeká na Janu.'.length, 'r1']] };
  const m = merge3(b, l, r, { now: NOW }).project;
  const [s0, e0] = m.revisions.marks.a1.m[0];
  eq('merge with a marker: the revision mark still covers its text', m.blocks[1].text.slice(s0, e0), 'Čeká na Janu.');
}

// ------------------------------------------------------------------ G4 K2b/K2c
{
  // T1: only the other side changed the revision marks (it typed before them): they fit its text
  const b = clone(base);
  b.blocks[1].text = 'Petr sedí. Čeká na Janu.';
  b.revisions.list = [{ id: 'r1', colorIndex: 0, name: 'Modrá', date: '2026-11-01', locked: false }];
  b.revisions.marks.a1 = { m: [[11, 24, 'r1']] };
  const l = clone(b);
  const r = clone(b);
  l.blocks[3].text = 'Ahoj, Jano.'; // the local side changed another element
  r.blocks[1].text = 'Petr dlouho sedí. Čeká na Janu.';
  r.revisions.marks.a1 = { m: [[18, 31, 'r1']] };
  const m = merge3(b, l, r, { now: NOW }).project;
  const [s0, e0] = m.revisions.marks.a1.m[0];
  eq('revisions changed only on the other side: still cover their text', m.blocks[1].text.slice(s0, e0), 'Čeká na Janu.');
  // T2: merged again with what was typed meanwhile elsewhere (applyMerged) – unchanged marks
  const b2 = clone(base);
  b2.blocks[1].text = 'Petr sedí. Čeká na Janu.';
  b2.revisions.list = [{ id: 'r1', colorIndex: 0, name: 'Modrá', date: '2026-11-01', locked: false }];
  const l2 = clone(b2);
  const r2 = clone(b2);
  l2.blocks[1].text = 'Petr stojí. Čeká na Janu.';
  r2.blocks[1].text = 'Petr leží. Čeká na Janu.';
  const at = l2.blocks[1].text.indexOf('Čeká');
  l2.revisions.marks.a1 = { m: [[at, at + 13, 'r1']] };
  const first = merge3(b2, l2, r2, { now: NOW }).project;
  const cur = clone(l2);
  cur.blocks[3].text = 'Ahoj, Jano.';
  const second = merge3(l2, cur, first, { now: NOW }).project;
  const [s1, e1] = second.revisions.marks.a1.m[0];
  eq('merged twice (typing elsewhere meanwhile): the revision still covers its text', second.blocks[1].text.slice(s1, e1), 'Čeká na Janu.');
}
{
  // T6: two markers in one element, a revision across a marker; every longer text cleaned; the project unchanged
  const p = clone(base);
  p.blocks[1].text = 'Jde. ⟦druhá verze: Běží.⟧ Sedne si. ⟦druhá verze: Lehne si.⟧ Konec.';
  const at = p.blocks[1].text.indexOf('Sedne');
  p.revisions.marks.a1 = { m: [[at, p.blocks[1].text.length, 'r1']] };
  const before = JSON.stringify(p);
  p.notes.push({ id: 'n1', blockId: 'a1', start: 0, end: 1, quote: 'J', text: 'Pozn. ⟦druhá verze: X.⟧', tag: '', author: '', replies: [{ id: 'rp', author: '', text: 'Odp. ⟦druhá verze: Y.⟧', at: 1 }] } as never);
  const out = withoutMarkers(p, (m, a, b) => applyEdit(m as never, a, b, null));
  const [s0, e0] = out.revisions.marks.a1.m[0];
  eq('two markers removed, the revision covers the same words', [out.blocks[1].text, out.blocks[1].text.slice(s0, e0)], ['Jde. Sedne si. Konec.', 'Sedne si. Konec.']);
  eq('notes and replies cleaned too', [(out.notes[0] as { text: string }).text, (out.notes[0] as unknown as { replies: { text: string }[] }).replies[0].text], ['Pozn.', 'Odp.']);
  eq('the project itself unchanged', JSON.stringify({ ...p, notes: [] }) === before, true);
}

// ------------------------------------------------------------------ mergeText helpers
eq('mergeText: conflict flag', [mergeText('Jde.', 'Šel.', 'Běží.').conflict, mergeText('Jde.', 'Šel.', 'Jde.').conflict], [true, false]);

// ------------------------------------------------------------------ #32: the order of versions
{
  // Both orders of the sides, the same text and no conflict.
  const same = (name: string, b: string, l: string, r: string, t: string) => {
    eq(name, [mergeText(b, l, r), mergeText(b, r, l)], [
      { text: t, conflict: false },
      { text: t, conflict: false },
    ]);
  };
  same('order: the same versions on both sides in another order – one fixed order (the smaller one kept)', 'Šel domů.', 'Jde pryč domů. ⟦druhá verze: Šel domů.⟧', 'Šel domů. ⟦druhá verze: Jde pryč domů.⟧', 'Jde pryč domů. ⟦druhá verze: Šel domů.⟧');
  same('order: a side that only reordered the base\'s versions did not edit (B3)', 'A je. ⟦druhá verze: B je.⟧ Pak.', 'B je. ⟦druhá verze: A je.⟧ Pak.', 'A je. ⟦druhá verze: B je.⟧ Potom.', 'A je. ⟦druhá verze: B je.⟧ Potom.');
  same('order: a resolved version never comes back from the other side\'s reordering', 'A je. ⟦druhá verze: B je.⟧', 'A je.', 'B je. ⟦druhá verze: A je.⟧', 'A je.');
  same('order: resolved here, the kept sentence edited there: the resolved version never comes back', 'A je. ⟦druhá verze: B je.⟧ Pak.', 'A je. Pak.', 'A je teď. ⟦druhá verze: B je.⟧ Pak.', 'A je teď. Pak.');
  eq('order: resolved and edited here, edited there: a conflict without the resolved version (both orders)', [mergeText('A je. ⟦druhá verze: B je.⟧', 'A byl.', 'A je teď. ⟦druhá verze: B je.⟧').text, mergeText('A je. ⟦druhá verze: B je.⟧', 'A je teď. ⟦druhá verze: B je.⟧', 'A byl.').text], [
    'A byl. ⟦druhá verze: A je teď.⟧',
    'A je teď. ⟦druhá verze: A byl.⟧',
  ]);
  same('order: resolved to the other version, the other side unchanged', 'A je. ⟦druhá verze: B je.⟧', 'B je.', 'A je. ⟦druhá verze: B je.⟧', 'B je.');
  same('order: three versions in different orders – one fixed order', 'A je.', 'C je. ⟦druhá verze: A je.⟧ ⟦druhá verze: B je.⟧', 'B je. ⟦druhá verze: C je.⟧ ⟦druhá verze: A je.⟧', 'A je. ⟦druhá verze: B je.⟧ ⟦druhá verze: C je.⟧');
  same('order: only the markers reordered', 'A je. ⟦druhá verze: B je.⟧ ⟦druhá verze: C je.⟧', 'A je. ⟦druhá verze: C je.⟧ ⟦druhá verze: B je.⟧', 'A je. ⟦druhá verze: B je.⟧ ⟦druhá verze: C je.⟧', 'A je. ⟦druhá verze: B je.⟧ ⟦druhá verze: C je.⟧');
  same('order: the same form on both sides (not the fixed order) – nobody changed it, it stays', 'Úvod. Šel. ⟦druhá verze: Jde.⟧ Pak.', 'Úvod nový. Šel. ⟦druhá verze: Jde.⟧ Pak.', 'Úvod. Šel. ⟦druhá verze: Jde.⟧ Potom.', 'Úvod nový. Šel. ⟦druhá verze: Jde.⟧ Potom.');
  same('order: a deleted (empty) version is never the one kept in the text', 'Text tu je.', '⟦druhá verze: Text tu byl.⟧', 'Text tu byl. ⟦druhá verze: ⟧', 'Text tu byl. ⟦druhá verze: ⟧');
  // Merged again against an old base (#32): the result never changes.
  const reb = 'qabdx. qabdy qabdz qabea. qabeb.';
  const rem = 'qabdx. qabdy qabed qabdz qabea. ⟦druhá verze: qabdy qabef qabdz qabea.⟧ qabec qabeb. qabee';
  const rex = 'qabdx. qabdy qabed qabdz qabea. qabec qabeb.';
  same('again: both typed the same, one with a marker – the marker stays at its sentence', reb, rem, rex, rem);
  same('again: only a marker differs where both deleted – it stays at its sentence', 'qaacg. qaach qaaci.', 'qaaco qaacg. ⟦druhá verze: qaacp qaacg.⟧ qaaci.', 'qaaco qaacg. qaaci.', 'qaaco qaacg. ⟦druhá verze: qaacp qaacg.⟧ qaaci.');
  same('both deleted a word, one typed another there: no conflict, the typed word', 'Jde. Sedne ', 'Jde.  Lehne', 'Jde. ', 'Jde.  Lehne');
  same('both only deleted, one deleted more: that side (the same edits plus more)', 'A B C D', 'A D', 'A C D', 'A D');
  eq('a side that only deleted words but carries a marker: the marker stays, a conflict', [mergeText('A je. B je', 'A je. Cvičí', 'A je. ⟦druhá verze: X.⟧').text.includes('X.'), mergeText('A je. B je', 'A je. ⟦druhá verze: X.⟧', 'A je. Cvičí').text.includes('X.')], [true, true]);
  eq('… a word one side kept, the other replaced: a conflict as before', [mergeText('Jde. Sedne.', 'Jde. Lehne.', 'Jde. Sedne si.').conflict, mergeText('Jde. Sedne.', 'Jde. Sedne si.', 'Jde. Lehne.').conflict], [true, true]);
  eq('order: a new conflict keeps the local version (D-063)', [mergeText('Šel domů.', 'Jde pryč domů.', 'Šel rychle domů.').text, mergeText('Šel domů.', 'Šel rychle domů.', 'Jde pryč domů.').text], [
    'Jde pryč domů. ⟦druhá verze: Šel rychle domů.⟧',
    'Šel rychle domů. ⟦druhá verze: Jde pryč domů.⟧',
  ]);
  // Three devices, merged in different orders: each keeps its own first; merging their results then
  // gives every device the same text (they converge instead of swapping versions back and forth).
  const b = 'Šel domů.';
  const [d1, d2, d3] = ['Jde pryč domů.', 'Šel rychle domů.', 'Šel pomalu domů.'];
  const t = (x: string, y: string) => mergeText(b, x, y).text;
  const results = [t(t(d1, d2), d3), t(t(d2, d1), d3), t(d3, t(d1, d2)), t(t(d3, d2), d1)];
  const canon = 'Jde pryč domů. ⟦druhá verze: Šel pomalu domů.⟧ ⟦druhá verze: Šel rychle domů.⟧';
  const pairs = results.flatMap((x) => results.filter((y) => y !== x).map((y) => t(x, y)));
  eq('order: three devices converge to one text', [...new Set(pairs)], [canon]);
  eq('order: … and it stays (merged again with any device’s result)', [...new Set(results.flatMap((x) => [t(canon, x), t(x, canon)]))], [canon]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
