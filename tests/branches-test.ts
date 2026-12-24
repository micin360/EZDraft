// Branches of a project (#358, D-179): validation of the branch link and the branch records (older files without
// them stay without), records and their states, Zpět / Znovu of a state (a collaborator's change meanwhile kept),
// making a branch (no sharing, no records, the base with images as references) and its base restored, the shared
// document (records synchronised, the link never) and file merges, the places on this device.
import './offline-setup';
import * as Y from 'yjs';
import {
  addBranchRecord,
  applyBranchStep,
  branchBase,
  branchFileName,
  branchList,
  branchPlaces,
  cleanBranchName,
  cleanPlaces,
  keepMergedBase,
  makeBranch,
  mergeBaseFor,
  mergeBaseOf,
  MERGED_BASE,
  MERGED_BASES_KEPT,
  MERGED_BASE_MAX,
  nextBase,
  recordMergedBranch,
  rememberMergedParts,
  staleBase,
  rememberPlaces,
  setBranchState,
  withMovedBase,
} from '../src/branches';
import { applyMerge, planMerge } from '../src/branchmerge';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { placeLabel } from '../src/conflicts';
import { BRANCHES_MAX, cleanBranchLink, cleanBranchRecord, cleanBranches, newProject, normalizeProject, type Block, type BranchRecord, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
const project = (): Project => normalizeProject(JSON.parse(JSON.stringify(newProject([B('s1', 'scene', 'INT. BYT – NOC'), B('a1', 'action', 'Petr vejde.')]))));
const rec = (id: string, over: Partial<BranchRecord> = {}): BranchRecord => ({ id, name: `Větev ${id}`, at: 100, state: 'active', st: 100, ...over });
// An image as the app keeps one (data: URL, over 1 kB – versions.ts keeps those by reference).
const IMG = `data:image/png;base64,${'A'.repeat(2000)}`;

// ---- validation
{
  const p = project();
  eq('a project without branches has no section (unknown, never empty)', ['branch' in p, 'branches' in p], [false, false]);
  eq('an empty list stays known (a project whose branches were all removed)', normalizeProject({ ...clone(p), branches: [] }).branches, []);
  eq('a record: unknown state = active, bad times = 0, a long name cut', cleanBranchRecord({ id: 'r1', name: 'x'.repeat(200), state: 'weird', at: 'no', st: -5 }), { id: 'r1', name: 'x'.repeat(80), at: 0, state: 'active', st: 0 });
  eq('a record without a safe id is dropped', cleanBranches([{ id: '' }, { id: '__proto__' }, { id: 'ok', state: 'merged', m: 7 }]), [{ id: 'ok', name: '', at: 0, state: 'merged', st: 0, m: 7 }]);
  eq('records: duplicates dropped, at most BRANCHES_MAX', cleanBranches(Array.from({ length: BRANCHES_MAX + 10 }, (_, i) => rec(`r${i % (BRANCHES_MAX + 5)}`)))!.length, BRANCHES_MAX);
  eq('a link: name, main version, time, base (a non-string base = unknown)', cleanBranchLink({ id: 'b1', name: ' Konec ', of: 'Film', at: 5, base: 7 }), { id: 'b1', name: 'Konec', of: 'Film', at: 5, base: '' });
  eq('a link without an id is no link', cleanBranchLink({ name: 'x', base: '{}' }), undefined);
  const both = normalizeProject({ ...clone(p), branch: { id: 'b1', name: 'Konec', of: 'Film', at: 5, base: '{"x":1}' }, branches: [rec('r1')] });
  eq('a file with a link and records keeps both (validation idempotent)', normalizeProject(clone(both)), both);
  eq('branch names: one line, cut, empty = none', [cleanBranchName('  a\nb  '), cleanBranchName('   '), cleanBranchName('y'.repeat(100)).length], ['a b', '', 80]);
  eq('the branch file name', branchFileName('Film', 'Varianta konce'), 'Film – Varianta konce');
}

// ---- records and states
{
  const p = project();
  const r = addBranchRecord(p, 'Varianta konce', 1000, 'b1');
  eq('a record added (active)', r, { record: { id: 'b1', name: 'Varianta konce', at: 1000, state: 'active', st: 1000 } });
  eq('no name, no record', addBranchRecord(p, '  ', 1000, 'b2'), { error: 'Zadejte název větve.' });
  addBranchRecord(p, 'Starší', 500, 'b0');
  addBranchRecord(p, 'Novější', 2000, 'b3');
  const step = setBranchState(p, 'b0', 'archived', 3000);
  eq('archived: state and its time', p.branches!.find((x) => x.id === 'b0'), { id: 'b0', name: 'Starší', at: 500, state: 'archived', st: 3000 });
  eq('the same state again changes nothing', setBranchState(p, 'b0', 'archived', 4000), null);
  eq('an unknown branch changes nothing', setBranchState(p, 'zz', 'archived'), null);
  eq('the list: active newest first, then the others', branchList(p).map((x) => x.id), ['b3', 'b1', 'b0']);
  eq('undo puts the record back', [applyBranchStep(p, step!, 'undo'), p.branches!.find((x) => x.id === 'b0')!.state], ['applied', 'active']);
  eq('redo archives it again', [applyBranchStep(p, step!, 'redo'), p.branches!.find((x) => x.id === 'b0')!.state], ['applied', 'archived']);
  // Renamed meanwhile (#507): the state still goes back, the new name stays.
  p.branches!.find((x) => x.id === 'b0')!.name = 'Přejmenovaná';
  eq('renamed meanwhile: undo applies, the name stays', [applyBranchStep(p, step!, 'undo'), p.branches!.find((x) => x.id === 'b0')], ['applied', { id: 'b0', name: 'Přejmenovaná', at: 500, state: 'active', st: 500 }]);
  applyBranchStep(p, step!, 'redo');
  // A collaborator changed the state meanwhile: undo leaves theirs.
  setBranchState(p, 'b0', 'active', 3500);
  eq('state changed meanwhile: undo keeps it', [applyBranchStep(p, step!, 'undo'), p.branches!.find((x) => x.id === 'b0')!.st], ['kept', 3500]);
  const m = setBranchState(p, 'b1', 'merged', 5000, true);
  eq('merged: the state and the merge time', p.branches!.find((x) => x.id === 'b1'), { id: 'b1', name: 'Varianta konce', at: 1000, state: 'merged', st: 5000, m: 5000 });
  eq('…undone: active again, no merge time', [applyBranchStep(p, m!, 'undo'), p.branches!.find((x) => x.id === 'b1')], ['applied', { id: 'b1', name: 'Varianta konce', at: 1000, state: 'active', st: 1000 }]);
  const unknown = recordMergedBranch(p, { id: 'bx', name: 'Odjinud', at: 10 }, true, 6000);
  eq('a merged branch the project did not know gets a record', p.branches!.find((x) => x.id === 'bx'), { id: 'bx', name: 'Odjinud', at: 10, state: 'merged', st: 6000, m: 6000 });
  eq('…and undo removes it again', [applyBranchStep(p, unknown!, 'undo'), p.branches!.some((x) => x.id === 'bx')], ['applied', false]);
  const kept = recordMergedBranch(p, { id: 'b3', name: 'Novější', at: 2000 }, false, 7000);
  eq('merged without archiving: stays active, the merge time recorded', [p.branches!.find((x) => x.id === 'b3')!.state, p.branches!.find((x) => x.id === 'b3')!.m, !!kept], ['active', 7000, true]);
  const arch = recordMergedBranch(p, { id: 'b3', name: 'Novější', at: 2000 }, true, 8000);
  eq('merged and archived: a known branch becomes merged', [p.branches!.find((x) => x.id === 'b3')!.state, p.branches!.find((x) => x.id === 'b3')!.m], ['merged', 8000]);
  eq('…undone: back as it was before', [applyBranchStep(p, arch!, 'undo'), p.branches!.find((x) => x.id === 'b3')!.state, p.branches!.find((x) => x.id === 'b3')!.m], ['applied', 'active', 7000]);
  // #580: a merge that left some of the branch out of the script: no merge time; archived by hand = „archived“.
  const q = clone(p);
  eq('#580: nothing whole, not archived: the record stays as it is', [recordMergedBranch(q, { id: 'b3', name: 'Novější', at: 2000 }, false, 8500, false), JSON.stringify(q.branches) === JSON.stringify(p.branches)], [null, true]);
  recordMergedBranch(q, { id: 'b3', name: 'Novější', at: 2000 }, true, 8500, false);
  eq('#580: …archived by hand: archived, the earlier merge time stays', [q.branches!.find((x) => x.id === 'b3')!.state, q.branches!.find((x) => x.id === 'b3')!.m], ['archived', 7000]);
  recordMergedBranch(q, { id: 'by', name: 'Cizí', at: 20 }, false, 8600, false);
  const t = clone(p);
  recordMergedBranch(t, { id: 'b3', name: 'Novější', at: 2000 }, true, 8700, false, true);
  eq('#580: …its other parts merged: the merge time too, still „archived“', [t.branches!.find((x) => x.id === 'b3')!.state, t.branches!.find((x) => x.id === 'b3')!.m], ['archived', 8700]);
  eq('#580: …a branch not known: active, no merge time', q.branches!.find((x) => x.id === 'by'), { id: 'by', name: 'Cizí', at: 20, state: 'active', st: 8600 });
  // #580: whether the base is older than a merge that already brought the other parts.
  {
    const st = (mt: number | undefined, m: number | undefined) => staleBase({ id: 'bs', name: 'S', of: 'F', at: 1, base: '', ...(mt ? { mt } : {}) }, m ? { m } : {});
    eq('#580: base in step with the record – not stale', [await st(undefined, undefined), await st(100, 100)], [null, null]);
    eq('#580: the file not written / the merge undone', [await st(undefined, 100), await st(100, 200), await st(200, 100), await st(100, undefined)], ['unwritten', 'unwritten', 'undone', 'undone']);
    await rememberMergedParts('bs', 150);
    eq('#580: not written and undone: known from this device', [await st(undefined, undefined), await st(100, 100), await st(100, 150), await st(150, 150), await st(200, 200)], ['undone', 'undone', 'unwritten', null, null]);
  }
  // #507: the first merge of a branch, then its record through the shared document (fields sorted, the id last).
  const first = recordMergedBranch(p, { id: 'b1', name: 'Varianta konce', at: 1000 }, true, 9000);
  const docOrder = (r: BranchRecord) => ({ ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'id').sort(([a], [b]) => a.localeCompare(b))), id: r.id }) as unknown as BranchRecord;
  p.branches = p.branches!.map(docOrder);
  eq('#507: undo of a first merge after the shared document – active again, no merge time', [applyBranchStep(p, first!, 'undo'), p.branches!.find((x) => x.id === 'b1')], ['applied', { id: 'b1', name: 'Varianta konce', at: 1000, state: 'active', st: 1000 }]);
  p.branches = p.branches!.map(docOrder);
  eq('#507: …redo too', [applyBranchStep(p, first!, 'redo'), p.branches!.find((x) => x.id === 'b1')?.m], ['applied', 9000]);
  p.branches!.find((x) => x.id === 'b1')!.name = 'Jinak';
  eq('#507: renamed after the merge – its undo still applies (no merge time, the name stays)', [applyBranchStep(p, first!, 'undo'), p.branches!.find((x) => x.id === 'b1')], ['applied', { id: 'b1', name: 'Jinak', at: 1000, state: 'active', st: 1000 }]);
  applyBranchStep(p, first!, 'redo');
  setBranchState(p, 'b1', 'merged', 9500, true);
  eq('#507: merged again meanwhile – the undo keeps that merge', [applyBranchStep(p, first!, 'undo'), p.branches!.find((x) => x.id === 'b1')?.m], ['kept', 9500]);
  const full = project();
  full.branches = Array.from({ length: BRANCHES_MAX }, (_, i) => rec(`f${i}`));
  eq('no room past BRANCHES_MAX (said)', 'error' in addBranchRecord(full, 'Další'), true);
}

// ---- making a branch and its base
await (async () => {
  const main = project();
  main.share = { pid: 'p1', owner: 'u1' };
  main.branches = [rec('old')];
  main.rev = { updatedAt: 5, version: 3 };
  main.beatBoard.beats.push({ id: 'bt1', title: 'Beat', text: 'Text', color: '', laneId: main.beatBoard.lanes?.[0]?.id ?? 'lane', start: 0, length: 4, comments: [], image: IMG } as never);
  const p = normalizeProject(clone(main));
  const made = await makeBranch(p, { id: 'b1', name: 'Konec', at: 1000 }, 'Film');
  if ('error' in made) throw new Error(made.error);
  eq('the branch: no sharing, no records of the main version, no save stamp', ['share' in made, 'branches' in made, 'rev' in made], [false, false, false]);
  eq('the branch keeps the content (script, Beat Board image)', [made.blocks, made.beatBoard.beats[0]?.image === IMG], [p.blocks, true]);
  eq('the link', [made.branch!.id, made.branch!.name, made.branch!.of, made.branch!.at], ['b1', 'Konec', 'Film', 1000]);
  eq('the base holds the image only as a reference', [made.branch!.base.includes(IMG), made.branch!.base.includes('ezver-img:')], [false, true]);
  eq('the main version itself is untouched', [p.share?.pid, p.branches?.length, p.rev?.version], ['p1', 1, 3]);
  const base = await branchBase(made.branch!.base, [made]);
  eq('the base back: the main version then (image from the branch), without sharing and link', [base?.blocks, base?.beatBoard.beats[0]?.image === IMG, base?.share, base?.branch], [p.blocks, true, undefined, undefined]);
  const noImg = await branchBase(made.branch!.base, []);
  eq('an image none of the projects has any more: left out, never a reference', [!!noImg, JSON.stringify(noImg).includes('ezver-img:')], [true, false]);
  eq('no base / a damaged one: null', [await branchBase('', [made]), await branchBase('{broken', [made])], [null, null]);
  eq('the branch file round-trips (the link stays)', normalizeProject(clone(made)).branch, made.branch);
})();

// ---- the shared document: records synchronised, the link never
{
  const p = project();
  p.branches = [rec('b1'), rec('b2', { state: 'archived', st: 300 })];
  p.branch = { id: 'me', name: 'Já', of: 'Film', at: 1, base: '{"big":"base"}' };
  const keys = [...projectEntries(p).keys()];
  eq('entries: one per record', keys.filter((k) => k.startsWith('brn/')).sort(), ['brn/b1', 'brn/b2']);
  eq('the link and its base are never in the shared document', keys.some((k) => /branch|base/.test(k) && !k.startsWith('brn/')) || [...projectEntries(p).values()].some((v) => v.includes('"big"')), false);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const plain = project();
  const got = b.read(plain);
  eq('records read back', got.branches, p.branches);
  eq('a collaborator gets no link (it is the file’s own)', got.branch, undefined);
  eq('the window keeps its own link when reading', b.read(p).branch, p.branch);
  // A collaborator archives one: only that record is written.
  const q = clone(got);
  const writes: string[] = [];
  b.doc.getMap('brn').observe((ev) => writes.push(...ev.keysChanged));
  setBranchState(q, 'b1', 'archived', 900);
  b.pushData(q);
  eq('one record changed: one written', writes, ['b1']);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('…and arrives', a.read(p).branches!.find((x) => x.id === 'b1')!.state, 'archived');
  // An older file (no records) pushed into a document with records deletes none.
  const older = project();
  const c = new SyncEngine('inline');
  Y.applyUpdate(c.doc, Y.encodeStateAsUpdate(a.doc));
  c.read(older);
  c.pushData(older);
  eq('a file without records deletes none of the document’s', c.read(project()).branches?.length, 2);
  eq('a project that never had branches reads without the section', new SyncEngine('inline').read(project()).branches, undefined);
}

// ---- file merges
{
  const base = project();
  base.branches = [rec('b1')];
  const local = clone(base);
  const remote = clone(base);
  addBranchRecord(local, 'Moje', 200, 'l1');
  addBranchRecord(remote, 'Jejich', 300, 'r1');
  setBranchState(remote, 'b1', 'archived', 400);
  const m = merge3(base, local, remote).project;
  eq('both sides’ new records kept, the other side’s archiving too', m.branches!.map((x) => `${x.id}:${x.state}`).sort(), ['b1:archived', 'l1:active', 'r1:active']);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.branches![0].name = 'Tady';
  r2.branches![0].name = 'Tam';
  const m2 = merge3(base, l2, r2);
  eq('a name changed on both sides: a short-text conflict, labelled as a branch', m2.report.found.filter((c) => c.place?.col === 'brn').map((c) => placeLabel(m2.project, c)), ['Větev „Tady“ · jméno']);
  const noBase = project();
  eq('neither side knows branches: stay unknown', merge3(noBase, clone(noBase), clone(noBase)).project.branches, undefined);
  const withLink = clone(noBase);
  withLink.branch = { id: 'me', name: 'Já', of: 'Film', at: 1, base: '{}' };
  eq('a branch file merged with another device’s copy keeps its link', merge3(clone(withLink), clone(withLink), clone(noBase)).project.branch, withLink.branch);
}

// ---- places on this device
await (async () => {
  eq('places: only location keys', cleanPlaces({ branch: 'local:C:/a/b.aidraft.json', main: 'http://x', other: 1 }), { branch: 'local:C:/a/b.aidraft.json' });
  eq('nothing known yet', await branchPlaces('pl1'), {});
  await rememberPlaces('pl1', { main: 'drive:abc' });
  await rememberPlaces('pl1', { branch: 'local:/x/y.aidraft.json' });
  eq('both remembered, one at a time', await branchPlaces('pl1'), { branch: 'local:/x/y.aidraft.json', main: 'drive:abc' });
})();

// ---- the base after a merge (#358 „Nenabízet sloučené“): moved to the branch as merged, only in an unchanged
// file; the next merge offers only what changed since; the merge not in the main version (Zpět, an older version,
// another project) = the base the branch was made with – never a change hidden.
await (async () => {
  eq('a link: the merge time and the first base kept', cleanBranchLink({ id: 'b1', base: 'B', mt: 50, ob: 'A' }), { id: 'b1', name: '', of: '', at: 0, base: 'B', mt: 50, ob: 'A' });
  eq('…no merge time: no first base either', cleanBranchLink({ id: 'b1', base: 'B', ob: 'A' }), { id: 'b1', name: '', of: '', at: 0, base: 'B' });
  eq('…a bad time, a non-string first base', cleanBranchLink({ id: 'b1', base: 'B', mt: -1, ob: 'A' }), { id: 'b1', name: '', of: '', at: 0, base: 'B' });
  eq('…a non-string first base dropped', cleanBranchLink({ id: 'b1', base: 'B', mt: 5, ob: 3 }), { id: 'b1', name: '', of: '', at: 0, base: 'B', mt: 5 });

  const link = { id: 'b1', name: 'V', of: 'F', at: 1, base: 'NEW', mt: 50, ob: 'FIRST' };
  eq('base: never merged = the first', mergeBaseOf({ id: 'b1', name: '', of: '', at: 1, base: 'FIRST' }, rec('b1')), 'FIRST');
  eq('base: the main version has the last merge = the moved one', mergeBaseOf(link, rec('b1', { m: 50 })), 'NEW');
  eq('base: an older merge there (the last one undone) = the first', mergeBaseOf(link, rec('b1', { m: 20 })), 'FIRST');
  eq('base: no merge there = the first', mergeBaseOf(link, rec('b1')), 'FIRST');
  eq('base: a project without the record = the first', mergeBaseOf(link, undefined), 'FIRST');

  // A whole round: made, changed, merged, the base moved, merged again, then twice more.
  const main = project();
  main.branches = [rec('b1')];
  const made = await makeBranch(main, { id: 'b1', name: 'V', at: 1 }, 'F');
  if ('error' in made) throw new Error(made.error);
  const br = normalizeProject(clone(made));
  br.blocks.push(B('n1', 'action', 'Z větve.'));
  const file = JSON.stringify(br, null, 2);
  const baseFor = async (b: Project, m: Project) => (await branchBase(mergeBaseOf(b.branch!, m.branches?.find((x) => x.id === 'b1')), [m, b]))!;
  const plan1 = planMerge(await baseFor(br, main), main, br, 'V');
  eq('first merge: the new paragraph offered', plan1.items.map((x) => x.key), ['add:n1']);
  const merged = applyMerge(plan1, new Map());
  recordMergedBranch(merged, br.branch!, true, 500);
  const next = (await nextBase(br))!;
  const moved = withMovedBase(file, br, next, 500);
  eq('moved: the link has the merge and the first base, the rest of the file as it was', [!!moved, (() => {
    const raw = JSON.parse(moved!);
    return [raw.branch.mt, raw.branch.ob === br.branch!.base, raw.branch.base === next, JSON.stringify({ ...raw, branch: null }) === JSON.stringify({ ...JSON.parse(file), branch: null })];
  })()], [true, [500, true, true, true]]);
  eq('moved: the same layout of the file', moved!.startsWith('{\n  '), true);
  eq('not moved: the file changed since', withMovedBase(file.replace('Z větve.', 'Z větve!'), br, next, 500), null);
  eq('not moved: another branch', withMovedBase(file.replace('"b1"', '"b2"'), br, next, 500), null);
  eq('not moved: not a project', withMovedBase('{', br, next, 500), null);

  const br2 = normalizeProject(JSON.parse(moved!));
  eq('merged again, nothing new: nothing offered', planMerge(await baseFor(br2, merged), merged, br2, 'V').items, []);
  br2.blocks.push(B('n2', 'action', 'Ještě z větve.'));
  const plan2 = planMerge(await baseFor(br2, merged), merged, br2, 'V');
  eq('merged again after a new change: only it', plan2.items.map((x) => x.key), ['add:n2']);
  // A second merge: the first base stays the one the branch was made with.
  const merged2 = applyMerge(plan2, new Map());
  recordMergedBranch(merged2, br2.branch!, true, 900);
  const moved2 = withMovedBase(JSON.stringify(br2), br2, (await nextBase(br2))!, 900);
  const br3 = normalizeProject(JSON.parse(moved2!));
  eq('second move: the first base kept', [br3.branch!.mt, br3.branch!.ob === br.branch!.base], [900, true]);
  // Zpět of the merge in the main version: its record as before – the first base: both offered again.
  eq('the last merge undone: its change offered again', planMerge(await baseFor(br3, merged), merged, br3, 'V').items.map((x) => x.key), ['add:n2']);
  eq('both merges undone: everything offered again', planMerge(await baseFor(br3, main), main, br3, 'V').items.map((x) => x.key), ['add:n1', 'add:n2']);

  // #507: the bases of earlier merges kept on this device – the merge after the last one undone starts from the one before.
  eq('device base: none kept = as mergeBaseOf', [await mergeBaseFor(link, rec('b1', { m: 20 })), await mergeBaseFor(link, rec('b1', { m: 50 })), await mergeBaseFor(link, rec('b1'))], ['FIRST', 'NEW', 'FIRST']);
  await keepMergedBase('b1', 20, 'AT20');
  eq('device base: the main version has the earlier merge = its base', await mergeBaseFor(link, rec('b1', { m: 20 })), 'AT20');
  eq('device base: …the last merge there = the file\'s; no merge there = the first; another branch = the first', [await mergeBaseFor(link, rec('b1', { m: 50 })), await mergeBaseFor(link, rec('b1')), await mergeBaseFor({ ...link, id: 'b2' }, rec('b2', { m: 20 }))], ['NEW', 'FIRST', 'FIRST']);
  await keepMergedBase('b1', 70, 'AT70');
  eq('device base: a merge later than the branch file\'s (an older file restored) = the first', await mergeBaseFor(link, rec('b1', { m: 70 })), 'FIRST');
  await keepMergedBase('b1', 30, 'x'.repeat(MERGED_BASE_MAX + 1));
  eq('device base: one too large is not kept', await mergeBaseFor(link, rec('b1', { m: 30 })), 'FIRST');
  eq('device base: a link never merged ignores it', await mergeBaseFor({ id: 'b1', name: '', of: '', at: 1, base: 'FIRST' }, rec('b1', { m: 20 })), 'FIRST');
  const { deleteDocs, getDoc } = await import('../src/local/db');
  await deleteDocs(`${MERGED_BASE}b1:70`);
  for (const t of [21, 22, 23, 24]) await keepMergedBase('b1', t, `AT${t}`);
  const keptRows = await Promise.all([20, 21, 22, 23, 24].map(async (t) => !!(await getDoc(`${MERGED_BASE}b1:${t}`))));
  eq('device base: only the newest MERGED_BASES_KEPT per branch', [MERGED_BASES_KEPT, keptRows], [3, [false, false, true, true, true]]);
})();

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
