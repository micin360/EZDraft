// Merge conflict list (D-036, D-037, K1): validation, ids, union, shared document, merge.
import * as Y from 'yjs';
import { addConflicts, conflictId, copyConflictId, fileCopyConflict, sharedCopyConflict, unionConflicts, unseenCopies, valueConflictId, applySharedConflicts } from '../src/conflicts';
import { SyncEngine } from '../src/cloud/engine';
import { merge3, sameShared, sameWork } from '../src/local/merge';
import { MergeConflict, newProject, normalizeConflicts, normalizeProject, Project } from '../src/types';
import { SyncEngine as SyncEngineV1 } from './fixtures/engine-v1';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = (p: Project): Project => JSON.parse(JSON.stringify(p));
const place = { col: 'blocks', item: 'b1', field: 'text' };
const rec = (id: string, state: MergeConflict['state'], extra: Partial<MergeConflict> = {}): MergeConflict => ({ id, state, kind: 'text', place, kept: 'Moje.', other: 'Jeho.', ...extra });
const states = (l: MergeConflict[] | undefined) => (l ?? []).map((c) => `${c.id}:${c.state}`);
const withList = (list: MergeConflict[] | undefined) => {
  const p = newProject();
  if (list) p.mergeConflicts = list;
  return p;
};

// ------------------------------------------------------------------ validation
{
  const old = newProject();
  eq('a project without conflicts: no section (older files unchanged)', 'mergeConflicts' in normalizeProject(clone(old)), false);
  eq('empty list / not a list -> no section', [normalizeConflicts([]), normalizeConflicts('x'), normalizeConflicts({})], [undefined, undefined, undefined]);
  const raw = [
    rec('mcbbb1', 'resolved', { res: { how: 'other', chosen: 'abc' } }),
    { id: '__proto__', state: 'open' },
    { id: 'BAD ID', state: 'open' },
    'not an object',
    { id: 'mcaaa1', state: 'weird', kind: 'future-kind', extra: 1 },
    rec('mcccc1', 'gone'),
    rec('mcbbb1', 'open'),
    { id: 'mcddd1', state: 'open', kind: 'value', other: 'x'.repeat(20_000) },
    { id: 'mceee1', state: 'open', kind: 'text', kept: 'Krátké.', other: 'y'.repeat(2_001) },
  ];
  const n = normalizeConflicts(raw)!;
  eq('invalid records left out, sorted by id', n.map((c) => c.id), ['mcaaa1', 'mcbbb1', 'mcccc1', 'mcddd1', 'mceee1']);
  eq('unknown state -> open; unknown kind kept; unknown fields dropped', n[0], { id: 'mcaaa1', state: 'open', kind: 'future-kind' });
  eq('the same id twice: the later state, the first content', [n[1].state, n[1].kept, n[1].res], ['resolved', 'Moje.', { how: 'other', chosen: 'abc' }]);
  eq('gone: only id + state', n[2], { id: 'mcccc1', state: 'gone' });
  eq('kept over the limit: left out, marked cut', normalizeConflicts([{ id: 'mcfff1', state: 'open', kind: 'value', kept: 'k'.repeat(20_000), other: 'o' }]), [{ id: 'mcfff1', state: 'open', kind: 'value', cut: true, other: 'o' }]);
  eq('empty resolution details left out', normalizeConflicts([{ id: 'mcggg1', state: 'resolved', res: {} }]), [{ id: 'mcggg1', state: 'resolved' }]);
  eq('a version over the limit: left out, marked cut', [n[3].other, n[3].cut, n[4].other, n[4].cut, n[4].kept], [undefined, true, undefined, true, 'Krátké.']);
  eq('idempotent', normalizeConflicts(n), n);
  eq('never throws on garbage', normalizeConflicts([null, 1, [], { id: 5 }, { id: 'mc' }]), undefined);
  const p = normalizeProject({ ...newProject(), mergeConflicts: raw });
  eq('normalizeProject keeps the list', states(p.mergeConflicts), ['mcaaa1:open', 'mcbbb1:resolved', 'mcccc1:gone', 'mcddd1:open', 'mceee1:open']);
  eq('… and survives a JSON round trip', normalizeProject(JSON.parse(JSON.stringify(p))).mergeConflicts, p.mergeConflicts);
}

// ------------------------------------------------------------------ ids
{
  const a = valueConflictId('text', place, 'Jde domů.', 'Šel domů.');
  eq('id: from the content, deterministic, no time', [a === valueConflictId('text', place, 'Jde domů.', 'Šel domů.'), /^mc[a-z0-9]+$/.test(a)], [true, true]);
  eq('id: symmetric (each device has the other side as its own)', a === valueConflictId('text', place, 'Šel domů.', 'Jde domů.'), true);
  eq('id: NFC = NFD', a === valueConflictId('text', place, 'Jde domů.', 'Šel domů.'.normalize('NFD')), true);
  eq('id: another place -> another id', a === valueConflictId('text', { ...place, item: 'b2' }, 'Jde domů.', 'Šel domů.'), false);
  eq('id: a copy of the same Drive version -> one id', [copyConflictId('drive', 'f1', '7') === copyConflictId('drive', 'f1', '7'), copyConflictId('drive', 'f1', '7') === copyConflictId('drive', 'f1', '8')], [true, false]);
  eq('id: passes validation', normalizeConflicts([{ id: conflictId(['x']), state: 'open' }])?.length, 1);
  const sc1 = sharedCopyConflict('p1', 'Film (konflikt 1)', '{"a":1}');
  const sc2 = sharedCopyConflict('p1', 'Film (konflikt 2)', '{"a":1}');
  eq('shared conflict copy record: kind copy, src shared, the same content -> the same id, passes validation', [sc1.kind, sc1.copy?.src, sc1.id === sc2.id, sc1.id === sharedCopyConflict('p1', 'x', '{"a":2}').id, normalizeConflicts([sc1])?.length], ['copy', 'shared', true, false, 1]);
// #29: a local file's copy (src 'file') – passes validation as it is; unknown sources stay 'drive'
{
  const f1 = fileCopyConflict('C:/Dokumenty/Film/Film.aidraft.json', 'Film (konflikt)', '{"a":1}');
  const back = normalizeConflicts([f1, { ...f1, id: 'mcother1', copy: { file: 'X', src: 'jinde' } }]);
  const olderWrote = normalizeConflicts([{ ...f1, copy: { file: 'Film (konflikt)', src: 'drive' } }]);
  eq('file copy record: the id ends "-file" (valid); a "drive" from an older version is read as file again', [f1.id.endsWith('-file'), normalizeConflicts([f1])?.length, olderWrote?.[0]?.copy?.src], [true, 1, 'file']);
  eq('file copy record: src file kept, the same content -> the same id; an unknown source -> drive', [back?.[0]?.copy, f1.id === fileCopyConflict('C:/Dokumenty/Film/Film.aidraft.json', 'Jiný název', '{"a":1}').id, f1.id === copyConflictId('drive', 'C:/Dokumenty/Film/Film.aidraft.json', 'x'), back?.[1]?.copy?.src], [{ file: 'Film (konflikt)', src: 'file' }, true, false, 'drive']);
  const list: MergeConflict[] = [
    { id: 'mcc1', state: 'open', kind: 'copy', copy: { file: 'A', src: 'drive' }, at: '2026-12-01T10:00:00.000Z' },
    { id: 'mcc2', state: 'resolved', kind: 'copy', copy: { file: 'B', src: 'file' }, at: '2026-12-02T10:00:00.000Z' },
    { id: 'mcc3', state: 'open', kind: 'copy', copy: { file: 'C', src: 'drive' }, at: '2026-11-01T10:00:00.000Z' },
    { id: 'mcc4', state: 'open', kind: 'copy', copy: { file: 'D', src: 'drive' } },
    { id: 'mcc5', state: 'gone' },
    { id: 'mcc6', state: 'open', kind: 'value', at: '2026-12-02T10:00:00.000Z' },
  ];
  eq('unseenCopies: copies not known, found after the device started keeping them (resolved too); not older / without time / traces / other kinds', unseenCopies(list, { since: '2026-11-15T00:00:00.000Z', ids: ['mcc1'] }).map((c) => c.id), ['mcc2']);
}
}

// ------------------------------------------------------------------ union
{
  const S: MergeConflict['state'][] = ['open', 'resolved', 'gone'];
  const order = { open: 0, resolved: 1, gone: 2 };
  let okAll = true;
  for (const x of S)
    for (const y of S) {
      const u1 = unionConflicts([rec('mcx001', x)], [rec('mcx001', y)])!;
      const u2 = unionConflicts([rec('mcx001', y)], [rec('mcx001', x)])!;
      const exp = order[x] >= order[y] ? x : y;
      if (u1[0].state !== exp || u2[0].state !== exp) okAll = false;
    }
  eq('union: the later state wins in all 9 combinations, both orders', okAll, true);
  const u = unionConflicts([rec('mca001', 'open')], [rec('mcb001', 'resolved')]);
  eq('union: records of both sides', states(u), ['mca001:open', 'mcb001:resolved']);
  eq('union: idempotent', unionConflicts(u, u), u);
  eq('union: both empty -> undefined', unionConflicts(undefined, []), undefined);
  const content = unionConflicts([{ id: 'mcc001', state: 'resolved' }], [rec('mcc001', 'open')])!;
  eq('union: content from the side that has it, state the later', [content[0].state, content[0].kept], ['resolved', 'Moje.']);
  const withRes = unionConflicts([rec('mcr001', 'open')], [rec('mcr001', 'resolved', { res: { how: 'other' } })])!;
  eq('union: the resolution details are kept', withRes[0].res, { how: 'other' });
  const x1 = rec('mcs001', 'open', { kept: 'A.', other: 'B.', by: 'Jana' });
  const x2 = rec('mcs001', 'open', { kept: 'B.', other: 'A.', by: 'Petr' });
  eq('union: the same id with different content -> the same choice in both orders', JSON.stringify(unionConflicts([x1], [x2])) === JSON.stringify(unionConflicts([x2], [x1])), true);
  eq('union: … the smaller content (A. before B.)', unionConflicts([x2], [x1])![0].kept, 'A.');
  const b0 = newProject();
  const L = clone(b0);
  L.mergeConflicts = [x1];
  const R = clone(b0);
  R.mergeConflicts = [x2];
  eq('merge3 chooses as union does (both orders)', [JSON.stringify(merge3(b0, L, R).project.mergeConflicts) === JSON.stringify(unionConflicts([x1], [x2])), JSON.stringify(merge3(b0, R, L).project.mergeConflicts) === JSON.stringify(unionConflicts([x1], [x2]))], [true, true]);
  const r1 = rec('mct001', 'resolved', { res: { how: 'kept' } });
  const r2 = rec('mct001', 'resolved', { res: { how: 'other' } });
  eq('union: different resolution details -> the same in both orders', [unionConflicts([r1], [r2])![0].res, unionConflicts([r2], [r1])![0].res], [{ how: 'kept' }, { how: 'kept' }]);
  const p = withList([rec('mca001', 'resolved')]);
  addConflicts(p, [rec('mca001', 'open'), rec('mcd001', 'open')]);
  eq('addConflicts: nothing goes back, new ones added', states(p.mergeConflicts), ['mca001:resolved', 'mcd001:open']);
  const dst = withList([rec('mcl001', 'open')]);
  applySharedConflicts(dst, withList([rec('mcs001', 'open')]));
  eq('applySharedConflicts: local records not yet shared stay', states(dst.mergeConflicts), ['mcl001:open', 'mcs001:open']);
}

// ------------------------------------------------------------------ shared document
{
  const p = withList([rec('mca001', 'open'), rec('mcb001', 'resolved', { res: { how: 'kept' } }), rec('mcc001', 'gone')]);
  const e = new SyncEngine();
  e.seed(p);
  const back = e.read(newProject());
  eq('seed -> read: the list round-trips', back.mergeConflicts, normalizeConflicts(p.mergeConflicts));
  eq('stored as records + marks', [[...e.doc.getMap('conflicts').keys()].sort(), [...e.doc.getMap('cres').keys()], [...e.doc.getMap('cgone').keys()]], [['mca001', 'mcb001'], ['mcb001'], ['mcc001']]);

  // A project without the section (older file, offline device) deletes nothing
  e.pushData(newProject());
  eq('push of a project without the list: nothing deleted', states(e.read(newProject()).mergeConflicts), ['mca001:open', 'mcb001:resolved', 'mcc001:gone']);

  // Deleting a conflict: the gone mark, the record dropped
  const q = e.read(newProject());
  q.mergeConflicts = q.mergeConflicts!.map((c) => (c.id === 'mca001' ? { id: c.id, state: 'gone' as const } : c));
  e.pushData(q);
  eq('gone: mark written, record dropped', [e.doc.getMap('cgone').has('mca001'), e.doc.getMap('conflicts').has('mca001'), states(e.read(newProject()).mergeConflicts)], [true, false, ['mca001:gone', 'mcb001:resolved', 'mcc001:gone']]);

  // An older state pushed again never moves it back
  e.pushData(withList([rec('mca001', 'open'), rec('mcb001', 'open')]));
  eq('an older state pushed: no step back', states(e.read(newProject()).mergeConflicts), ['mca001:gone', 'mcb001:resolved', 'mcc001:gone']);

  // A mark whose value can't be read still counts; a record that can't be read (no mark) is skipped
  e.doc.getMap('cres').set('mcq001', '{nejde');
  e.doc.getMap('cgone').set('mcq002', '{nejde');
  e.doc.getMap('conflicts').set('mcq003', '{nejde');
  const rd = states(e.read(newProject()).mergeConflicts);
  eq('broken marks still count (resolved, gone); a broken record without a mark is skipped', [rd.includes('mcq001:resolved'), rd.includes('mcq002:gone'), rd.some((x) => x.startsWith('mcq003'))], [true, true, false]);

  // A broken record from a faulty client: skipped, never throws
  e.doc.getMap('conflicts').set('mcz001', '{nejde to');
  e.doc.getMap('conflicts').set('BAD', '{}');
  let threw = false;
  try {
    e.read(newProject());
  } catch {
    threw = true;
  }
  eq('broken / invalid records: no read error', threw, false);
}

// Concurrent: one device resolves while another writes the record again (both orders of delivery)
for (const first of ['A', 'B']) {
  const a = new SyncEngine();
  const b = new SyncEngine();
  a.doc.clientID = 10;
  b.doc.clientID = 20;
  a.seed(withList([rec('mca001', 'open')]));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  a.read(newProject());
  b.read(newProject());
  a.pushData(withList([rec('mca001', 'resolved')]));
  b.pushData(withList([rec('mca001', 'open', { at: '2026-11-29T10:00:00.000Z' })]));
  const ua = Y.encodeStateAsUpdate(a.doc);
  const ub = Y.encodeStateAsUpdate(b.doc);
  if (first === 'A') {
    Y.applyUpdate(b.doc, ua);
    Y.applyUpdate(a.doc, ub);
  } else {
    Y.applyUpdate(a.doc, ub);
    Y.applyUpdate(b.doc, ua);
  }
  eq(`concurrent resolve × rewrite (${first} first): both resolved`, [states(a.read(newProject()).mergeConflicts), states(b.read(newProject()).mergeConflicts)], [['mca001:resolved'], ['mca001:resolved']]);
}

// An older client (v1) never reads nor deletes the conflict maps, even pushing as the owner
{
  const p = withList([rec('mca001', 'open')]);
  const e = new SyncEngine();
  e.seed(p);
  const old = new SyncEngineV1();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(e.doc));
  const seen = old.read(newProject() as never);
  old.pushData(seen as never);
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(old.doc));
  eq('older client: conflict maps untouched', states(e.read(newProject()).mergeConflicts), ['mca001:open']);
  // A document rebuilt only from the older client's state (its compaction) still has the list
  const fresh = new SyncEngine();
  Y.applyUpdate(fresh.doc, Y.encodeStateAsUpdate(old.doc));
  eq('older client compacting: the list survives', states(fresh.read(newProject()).mergeConflicts), ['mca001:open']);
}

// ------------------------------------------------------------------ merge
{
  const base = withList([rec('mcb001', 'open')]);
  const local = clone(base);
  const remote = clone(base);
  local.mergeConflicts = [rec('mcb001', 'open'), rec('mcl001', 'open')];
  remote.mergeConflicts = [rec('mcb001', 'resolved', { res: { how: 'other' } }), rec('mcr001', 'open')];
  for (const [name, m] of [
    ['local, remote', merge3(base, local, remote).project],
    ['remote, local', merge3(base, remote, local).project],
  ] as const) {
    eq(`merge (${name}): union, later state`, states(m.mergeConflicts), ['mcb001:resolved', 'mcl001:open', 'mcr001:open']);
  }
  // A side saved by an older version (no list): nothing lost
  const oldSide = clone(base);
  delete oldSide.mergeConflicts;
  eq('merge with a side without the list: the base\'s and the other side\'s records stay', states(merge3(base, oldSide, local).project.mergeConflicts), ['mcb001:open', 'mcl001:open']);
  // Gone beats resolved, both orders
  const g = clone(base);
  g.mergeConflicts = [{ id: 'mcb001', state: 'gone' }];
  const r2 = clone(base);
  r2.mergeConflicts = [rec('mcb001', 'resolved')];
  eq('merge: gone beats resolved (both orders)', [states(merge3(base, g, r2).project.mergeConflicts), states(merge3(base, r2, g).project.mergeConflicts)], [['mcb001:gone'], ['mcb001:gone']]);
  // New on both sides with a different time: local, not a mix
  const b0 = newProject();
  const l3 = withList([rec('mcn001', 'open', { at: '2026-11-29T10:00:00.000Z', by: 'Jana' })]);
  const r3 = withList([rec('mcn001', 'open', { at: '2026-11-29T11:00:00.000Z', by: 'Petr' })]);
  const m3 = merge3(b0, l3, r3).project.mergeConflicts![0];
  const m3r = merge3(b0, r3, l3).project.mergeConflicts![0];
  eq('merge: the same record found on both sides -> one of them whole (not mixed), the same in both orders', [m3.at, m3.by, m3.kept, JSON.stringify(m3r) === JSON.stringify(m3)], ['2026-11-29T10:00:00.000Z', 'Jana', 'Moje.', true]);
  // Base has the record; each side changes another field -> one side whole, never a mix
  const bb = withList([rec('mcm001', 'open', { at: '2026-11-29T09:00:00.000Z', by: 'X' })]);
  const ll = clone(bb);
  ll.mergeConflicts![0].at = '2026-11-29T12:00:00.000Z';
  const rr = clone(bb);
  rr.mergeConflicts![0].by = 'Y';
  const mm = merge3(bb, ll, rr).project.mergeConflicts![0];
  eq('merge: different fields changed on each side -> one side whole, not mixed', [mm.at === '2026-11-29T12:00:00.000Z' && mm.by === 'Y'], [false]);
  // Projects without any list: no section
  eq('merge without lists: no section', 'mergeConflicts' in merge3(newProject(), newProject(), newProject()), false);
}

// ------------------------------------------------------------------ sameShared / sameWork
{
  const a = withList([rec('mca001', 'open')]);
  const b = clone(a);
  b.mergeConflicts = [rec('mca001', 'resolved')];
  eq('sameShared sees a difference in the list (it is merged, saved, sent)', sameShared(a, b), false);
  eq('sameWork ignores it (no conflict copy just for the list)', sameWork(a, b), true);
  const c = clone(a);
  c.meta.title = 'Jiný';
  eq('sameWork still sees real work', sameWork(a, c), false);
}

// ------------------------------------------------------------------ D-065: deletion keeps the chosen version
{
  const t = normalizeConflicts([rec('mcg001', 'gone', { res: { how: 'kept', chosen: 'abc', at: '2026-11-29T10:00:00.000Z', by: 'Jana' } }), rec('mcg002', 'gone')]);
  eq('a trace: id, state and only the chosen version', t, [{ id: 'mcg001', state: 'gone', res: { chosen: 'abc' } }, { id: 'mcg002', state: 'gone' }]);
  // Union: resolved (full) + gone (trace) -> gone with the chosen version, both orders
  const a = [rec('mcg003', 'resolved', { res: { how: 'kept', chosen: 'abc', by: 'Jana' } })];
  const b: MergeConflict[] = [{ id: 'mcg003', state: 'gone', res: { chosen: 'abc' } }];
  eq('union: resolved + trace -> trace with the chosen version (both orders)', [unionConflicts(a, b), unionConflicts(b, a)], [b, b]);
  // A trace without the chosen version (older device) + one with it: kept
  eq('union: trace without + with the chosen version -> with', unionConflicts([{ id: 'mcg003', state: 'gone' }], b), b);
  // A resolved record without the chosen version + a trace with it: the trace's, both orders
  const nr = [rec('mcg003', 'resolved', { res: { how: 'edited', by: 'Jana' } })];
  eq('union: resolved without chosen + trace with chosen -> the trace (both orders)', [unionConflicts(nr, b), unionConflicts(b, nr)], [b, b]);
  // Shared document: a deleted record's chosen version in its resolved mark; read back
  const e = new SyncEngine();
  e.seed(withList([rec('mcg004', 'resolved', { res: { how: 'other', chosen: 'xyz', by: 'Petr' } })]));
  const q = e.read(newProject());
  q.mergeConflicts = [{ id: 'mcg004', state: 'gone', res: { chosen: 'xyz' } }];
  e.pushData(q);
  eq('shared: deleted -> gone mark, record dropped, chosen read back', [e.doc.getMap('cgone').has('mcg004'), e.doc.getMap('conflicts').has('mcg004'), e.read(newProject()).mergeConflicts], [true, false, [{ id: 'mcg004', state: 'gone', res: { chosen: 'xyz' } }]]);
  // Deleted offline before ever being resolved in the document: the chosen version written with it
  const e2 = new SyncEngine();
  e2.seed(withList([{ id: 'mcg005', state: 'gone', res: { chosen: 'k1' } }]));
  eq('shared: a trace seeded keeps its chosen version', e2.read(newProject()).mergeConflicts, [{ id: 'mcg005', state: 'gone', res: { chosen: 'k1' } }]);
  // An older list (record open again, content) pushed: the record's content isn't written back
  const e3 = new SyncEngine();
  e3.seed(withList([rec('mcg006', 'open')]));
  const g = e3.read(newProject());
  g.mergeConflicts = [{ id: 'mcg006', state: 'gone', res: { chosen: 'c1' } }];
  e3.pushData(g);
  const e4 = new SyncEngine();
  Y.applyUpdate(e4.doc, Y.encodeStateAsUpdate(e3.doc));
  e4.read(newProject());
  let wrote = 0;
  e4.doc.getMap('conflicts').observe(() => wrote++);
  e4.pushData(withList([rec('mcg006', 'open', { other: 'Jiná.' })]));
  eq('shared: an older list with a deleted record: its content not written again, still gone', [wrote, e4.doc.getMap('conflicts').has('mcg006'), states(e4.read(newProject()).mergeConflicts)], [0, false, ['mcg006:gone']]);
  // An older list with the record resolved: the trace's resolved mark isn't replaced (no name / time back)
  const e5 = new SyncEngine();
  e5.seed(withList([{ id: 'mcg007', state: 'gone', res: { chosen: 'c7' } }]));
  e5.read(newProject());
  e5.pushData(withList([rec('mcg007', 'resolved', { res: { how: 'kept', chosen: 'c7', by: 'Jana' } })]));
  eq('shared: an older resolved list: the trace\'s mark keeps only the chosen version', e5.doc.getMap('cres').get('mcg007'), JSON.stringify({ chosen: 'c7' }));
  // A trace without a resolved mark yet + an older resolved list: written as a trace (no name / time)
  const e6 = new SyncEngine();
  e6.seed(withList([{ id: 'mcg008', state: 'gone' }]));
  e6.read(newProject());
  e6.pushData(withList([rec('mcg008', 'resolved', { res: { how: 'kept', chosen: 'c8', by: 'Jana', at: '2026-11-29T10:00:00.000Z' } })]));
  eq('shared: no mark yet, an older resolved list: only the chosen version written', e6.doc.getMap('cres').get('mcg008'), JSON.stringify({ chosen: 'c8' }));
  // merge3: a trace on one side, resolved (another choice, with a time) on the other: the same choice as the union
  const bx = withList([rec('mcg009', 'open')]);
  const lx = withList([{ id: 'mcg009', state: 'gone', res: { chosen: 'aa' } }]);
  const rx = withList([rec('mcg009', 'resolved', { res: { how: 'other', chosen: 'zz', at: '2026-11-29T10:00:00.000Z' } })]);
  const u = unionConflicts(lx.mergeConflicts, rx.mergeConflicts);
  eq('merge: a trace vs a resolved record -> the same chosen version as the union, both orders', [merge3(bx, lx, rx).project.mergeConflicts, merge3(bx, rx, lx).project.mergeConflicts], [u, u]);
  // Validation: the same id twice (open + trace) in either order -> the trace keeps its chosen version
  const t1 = normalizeConflicts([rec('mcg010', 'open'), { id: 'mcg010', state: 'gone', res: { chosen: 'q1' } }]);
  const t2 = normalizeConflicts([{ id: 'mcg010', state: 'gone', res: { chosen: 'q1' } }, rec('mcg010', 'open')]);
  eq('validation: duplicate id, open + trace in either order -> the same trace', [t1, t2], [[{ id: 'mcg010', state: 'gone', res: { chosen: 'q1' } }], [{ id: 'mcg010', state: 'gone', res: { chosen: 'q1' } }]]);
  // An older engine (K1–K3) reads the trace as gone and pushes nothing back that changes it
  const old = new SyncEngineV1();
  Y.applyUpdate(old.doc, Y.encodeStateAsUpdate(e.doc));
  const op = old.read(newProject() as never);
  old.pushData(op);
  Y.applyUpdate(e.doc, Y.encodeStateAsUpdate(old.doc));
  eq('an older app: the trace stays gone with its chosen version', e.read(newProject()).mergeConflicts, [{ id: 'mcg004', state: 'gone', res: { chosen: 'xyz' } }]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
