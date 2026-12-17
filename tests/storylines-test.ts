// #196, D-132: one list of story lines – the script's plot lines joined into the Beat Board's lines. The join
// (normalizeProject), its compatibility with the app before it (app level 4, frozen in tests/fixtures/*-v4),
// the shared document (aliases apart from the line, f/rw 5), merge, conflicts and the owner's prints.
import * as Y from 'yjs';
import { emptyBoard, laneOf, lineKey, newProject, normalizeProject, plotMirror, sceneKey, unifyLines, DEFAULT_PLOTLINES, type Block, type PlotLine, type Project, type StoryLane } from '../src/types';
import { removeLane } from '../src/story';
import { getScenes } from '../src/scenes';
import { templateProject } from '../src/templates';
import { APP_LEVEL, nextRev } from '../src/caps';
import { projectEntries, stableStringify, SyncEngine } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { hash53, resolveConflict } from '../src/conflicts';
import { decideOwner, decideOwnerOf, workPrint, workPrintBefore } from '../src/cloud/ownersync';
import * as v4 from './fixtures/types-v4';
import * as caps4 from './fixtures/caps-v4';
import { SyncEngine as EngineV4, projectEntries as entriesV4, stableStringify as stableV4 } from './fixtures/engine-v4';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const brief = (lanes: StoryLane[]) => lanes.map((l) => [l.id, l.name, l.color, l.aka ?? []]);
const scene = (id: string, color?: string): Block => ({ id, type: 'scene', text: `INT. ${id} - DEN`, ...(color ? { color } : {}) });
/** A project as the app before one list of lines saved it (level 4): its own validation, its own stamp. */
const oldProject = (patch: Record<string, unknown> = {}) => clone(v4.normalizeProject({ ...v4.newProject([scene('s1', 'a'), scene('s2', 'b'), scene('s3', 'e')]), ...patch }));

// ------------------------------------------------------------------ 1. the join of the two default lists
{
  const p = normalizeProject(oldProject());
  eq('film: the Beat Board\'s lines first (their names and colours), then the script\'s other plot lines', brief(p.beatBoard.lanes), [
    ['lane1', 'A-linka', '#3e8ef7', ['a']],
    ['lane2', 'B-linka', '#e5484d', ['b']],
    ['lane3', 'Postavy', '#b18cf0', []],
    ['c', 'C-linka', '#30a46c', []],
    ['d', 'D-linka', '#f5a524', []],
    ['e', 'Motiv', '#8e4ec6', []],
    ['f', 'Flashback', '#12a594', []],
  ]);
  eq('film: the plot lines are the mirror (ids the scenes have)', p.plotLines.map((l) => l.id), ['a', 'b', 'lane3', 'c', 'd', 'e', 'f']);
  eq('film: no id rewritten – scenes and cards as they were', [p.blocks.map((b) => b.color ?? ''), p.beatBoard.beats.length], [['a', '', 'b', '', 'e', ''].filter((_, i) => i % 2 === 0), 0]);
  eq('film: the scenes\' lines by id or alias', getScenes(p.blocks, undefined, p.beatBoard.lanes).map((s) => laneOf(p.beatBoard.lanes, s.color)?.name), ['A-linka', 'B-linka', 'Motiv']);
  const game = normalizeProject(clone(v4.normalizeProject({ ...v4.newProject(), beatBoard: v4.emptyBoard('game') })));
  eq('game (older): its three lines, then all six plot lines (nothing deleted, D-132 4)', game.beatBoard.lanes.map((l) => [l.id, l.aka ?? []]), [['lane1', []], ['lane2', []], ['lane3', []], ['a', []], ['b', []], ['c', []], ['d', []], ['e', []], ['f', []]]);
  const n = newProject();
  eq('a new project is one list already, a fixed point', [brief(n.beatBoard.lanes).length, stableStringify(normalizeProject(clone(n)).beatBoard.lanes) === stableStringify(n.beatBoard.lanes), stableStringify(n.plotLines) === stableStringify(plotMirror(n.beatBoard.lanes))], [7, true, true]);
  const g = templateProject('game', 'Hra');
  eq('a new game: only Příběh, Gameplay, Postavy (D-132 5), a fixed point', [g.beatBoard.lanes.map((l) => l.name), stableStringify(normalizeProject(clone(g)).beatBoard.lanes) === stableStringify(g.beatBoard.lanes)], [['Příběh', 'Gameplay', 'Postavy'], true]);
}

// ------------------------------------------------------------------ 2. pairing rules
{
  const lanes = (...names: string[]): StoryLane[] => names.map((name, i) => ({ id: `l${i}`, name, color: '#000000' }));
  const lines = (...names: string[]): PlotLine[] => names.map((name, i) => ({ id: `p${i}`, name, color: '#ffffff' }));
  const pairs = (ls: StoryLane[]) => ls.map((l) => (l.aka ? `${l.id}=${l.aka.join('+')}` : l.id));
  eq('names: NFC, case, spaces', pairs(unifyLines(lines('Cafe\u0301', 'hlavní  LINKA', ' x '), lanes('Café', 'Hlavní linka', 'X'), [], false)), ['l0=p0', 'l1=p1', 'l2=p2']);
  eq('lineKey: one space, lower case', lineKey('  A\u00a0 Linka '), 'a linka');
  eq('empty names never paired', pairs(unifyLines(lines(''), lanes(''), [], false)), ['l0', 'p0']);
  eq('duplicates: 1 : 1 in order', pairs(unifyLines(lines('A', 'A', 'A'), lanes('A', 'A'), [], false)), ['l0=p0', 'l1=p1', 'p2']);
  eq('the line\'s name and colour win (D-132 2)', unifyLines(lines('A'), lanes('a'), [], false).map((l) => [l.name, l.color]), [['a', '#000000']]);
  eq('a plot line that is a line already (its id) is left', pairs(unifyLines([{ id: 'l0', name: 'jiné', color: '' }], lanes('A'), [], false)), ['l0']);
  eq('unsafe / too long ids never become a line', pairs(unifyLines([{ id: '__proto__', name: 'x', color: '' }, { id: 'y'.repeat(201), name: 'y', color: '' }], lanes('A'), [], false)), ['l0']);
  eq('an unpaired one without a colour gets one', unifyLines([{ id: 'q', name: 'Q', color: '' }], lanes('A'), [], false)[1].color.startsWith('#'), true);
  // Joined already (`migrated`): a stale mirror entry no scene uses never comes back; one a scene uses does.
  const joined = unifyLines(lines('A', 'Smazaná'), lanes('A'), [], false).slice(0, 1);
  eq('joined: a stale mirror entry is not taken over', pairs(unifyLines(lines('A', 'Smazaná'), joined, [], true)), ['l0=p0']);
  eq('joined: one a scene uses is (an app before levels wrote it)', pairs(unifyLines(lines('A', 'Smazaná'), joined, [scene('s', 'p1')], true)), ['l0=p0', 'p1']);
}

// ------------------------------------------------------------------ 3. aliases: validated, resolved, moved
{
  const raw = (aka: unknown, more: Partial<StoryLane>[] = []) =>
    normalizeProject({ blocks: [], plotLines: [{ id: 'z', name: 'Z', color: '#111111' }], beatBoard: { acts: [], beats: [], lanes: [{ id: 'k', name: 'K', color: '#222222', aka }, ...more] } }).beatBoard.lanes[0].aka;
  eq('aka: only strings 1…200, safe, unique', raw(['x', 'x', '', 5, '__proto__', 'y'.repeat(201), 'w']), ['x', 'w']);
  eq('aka: never another line\'s id, never an alias an earlier line has', raw(['m', 'n', 'x'], [{ id: 'm', name: 'M', color: '' }]), ['n', 'x']);
  eq('aka: the own id only first', [raw(['k', 'x']), raw(['x', 'k'])], [['k', 'x'], ['x']]);
  eq('aka: at most 16', raw(Array.from({ length: 20 }, (_, i) => `a${i}`))?.length, 16);
  eq('aka: none = no field at all', 'aka' in normalizeProject({ blocks: [], plotLines: [{ id: 'k', name: 'K', color: '' }], beatBoard: { acts: [], beats: [], lanes: [{ id: 'k', name: 'K', color: '', aka: [] }] } }).beatBoard.lanes[0], false);
  const two = (b: ReturnType<typeof emptyBoard>) => b;
  const b = two(normalizeProject(oldProject()).beatBoard);
  eq('sceneKey: the first alias, else the id', [sceneKey(b.lanes[0]), sceneKey(b.lanes[2])], ['a', 'lane3']);
  const moved = clone(b);
  removeLane(moved, 'lane1', 'lane3');
  eq('a line deleted into another: its id and aliases go along, the target keeps its scene key', [moved.lanes.find((l) => l.id === 'lane3')?.aka, sceneKey(moved.lanes.find((l) => l.id === 'lane3')!), laneOf(moved.lanes, 'a')?.id], [['lane3', 'lane1', 'a'], 'lane3', 'lane3']);
  eq('… and survives validation (the own id first)', normalizeProject({ ...oldProject(), rev: { updatedAt: 1, version: 1, rw: 5 }, beatBoard: moved }).beatBoard.lanes.find((l) => l.id === 'lane3')?.aka, ['lane3', 'lane1', 'a']);
  const gone = clone(b);
  removeLane(gone, 'lane1', null);
  eq('a line deleted without a target: its scenes show no line (their key stays)', [laneOf(gone.lanes, 'a'), getScenes([scene('s', 'a')], undefined, gone.lanes)[0].color], [undefined, 'a']);
  eq('getScenes: a scene\'s line key follows the alias to the line\'s scene key', getScenes([scene('s', 'lane1')], undefined, moved.lanes)[0].color, 'lane3');
}

// ------------------------------------------------------------------ 4. idempotent, deterministic; 200 projects against the app before it
{
  const once = normalizeProject(oldProject());
  eq('idempotent: a second validation, also after JSON', stableStringify(normalizeProject(clone(once))), stableStringify(once));
  eq('deterministic: two devices', stableStringify(normalizeProject(oldProject())), stableStringify(normalizeProject(oldProject())));
  let seed = 7;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const NAMES = ['A-linka', 'a-linka', 'B-linka', 'Postavy', 'Cafe\u0301', 'Café', '', 'X  Y', 'x y', 'Motiv'];
  const bad: string[] = [];
  for (let i = 0; i < 200; i++) {
    const plot = Array.from({ length: rnd(6) }, (_, j) => ({ id: ['a', 'b', 'c', 'lane1', `p${j}`, '__proto__'][rnd(6)], name: NAMES[rnd(NAMES.length)], color: '#e5484d' }));
    const lanes = Array.from({ length: 1 + rnd(4) }, (_, j) => ({ id: ['lane1', 'lane2', `l${j}`, 'a'][rnd(4)], name: NAMES[rnd(NAMES.length)], color: '#3e8ef7' }));
    const blocks = Array.from({ length: 4 }, (_, j) => scene(`s${j}`, ['a', 'b', 'p0', 'lane1', 'zz', ''][rnd(6)] || undefined));
    const beats = [{ id: 'k', title: '', text: '', color: '', laneId: lanes[rnd(lanes.length)].id, start: 0, length: 4, comments: [] }];
    const raw = { format: 'aidraft', version: 1, meta: {}, blocks, plotLines: plot, beatBoard: { acts: [], lanes, beats } };
    const old = v4.normalizeProject(clone(raw));
    const now = normalizeProject(clone(raw));
    const { plotLines: _a, beatBoard: ob, rev: _r, ...oRest } = old as Project;
    const { plotLines: _b, beatBoard: nb, rev: _s, ...nRest } = now;
    const why: string[] = [];
    if (stableStringify(oRest) !== stableStringify(nRest)) why.push('rest');
    if (stableStringify({ ...ob, lanes: [] }) !== stableStringify({ ...nb, lanes: [] })) why.push('board');
    if (stableStringify(ob.lanes) !== stableStringify(nb.lanes.slice(0, ob.lanes.length).map(({ aka: _k, ...l }) => l))) why.push('lanes first');
    for (const pl of old.plotLines) if (pl.id !== '__proto__' && !laneOf(nb.lanes, pl.id)) why.push(`plot ${pl.id} lost`);
    for (const blk of now.blocks) {
      const sawLine = !!blk.color && old.plotLines.some((x) => x.id === blk.color);
      if (sawLine && !plotMirror(nb.lanes).some((x) => laneOf(nb.lanes, x.id) === laneOf(nb.lanes, blk.color))) why.push(`scene ${blk.id}`);
    }
    if (stableStringify(normalizeProject(clone(now))) !== stableStringify(now)) why.push('not idempotent');
    if (why.length) bad.push(`${i}: ${why.join(', ')}`);
  }
  eq('200 random projects: only the lines differ from the app before it, nothing lost, idempotent', bad.slice(0, 5), []);
}

// ------------------------------------------------------------------ 5. the app before it reads this app's file
{
  const p = normalizeProject(oldProject());
  const saved = JSON.stringify({ ...p, rev: nextRev(p, 9) });
  const old = v4.normalizeProject(JSON.parse(saved));
  eq('a saved file: write level 5 – the app before it opens it read-only', [JSON.parse(saved).rev.rw, caps4.tooNewJson(saved), APP_LEVEL], [5, true, 5]);
  eq('… and still shows every scene\'s line (the mirror)', old.blocks.filter((b) => b.color).map((b) => old.plotLines.find((x) => x.id === b.color)?.name), ['A-linka', 'B-linka', 'Motiv']);
  eq('… with the one list\'s colours', old.plotLines.find((x) => x.id === 'a')?.color, '#3e8ef7');
  eq('opening alone writes no level (the stamp unchanged)', [normalizeProject(oldProject()).rev ?? null, normalizeProject({ ...oldProject(), rev: { updatedAt: 1, version: 2 } }).rev], [null, { updatedAt: 1, version: 2 }]);
}

// ------------------------------------------------------------------ 6. the shared document
{
  const writes = (e: { doc: Y.Doc }, f: () => void) => {
    let n = 0;
    const on = () => n++;
    e.doc.on('update', on);
    f();
    e.doc.off('update', on);
    return n;
  };
  const old = new EngineV4();
  old.seed(oldProject() as never);
  const plotBefore = old.doc.getMap('f').get('plotLines');
  const a = new SyncEngine();
  const b = new SyncEngine();
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(old.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(old.doc));
  const pa = a.read(newProject());
  const pb = b.read(newProject());
  eq('two devices read the older document the same', stableStringify(projectEntries(pa)), stableStringify(projectEntries(pb)));
  eq('the first push writes the join once', [writes(a, () => a.pushData(pa)), writes(a, () => a.pushData(a.read(pa)))], [1, 0]);
  eq('in the document: aliases apart (laka), lines without them, f/rw 5, the old plot lines left as they were', [a.doc.getMap('laka').get('lane1'), JSON.parse(a.doc.getMap<string>('lanes').get('lane1')!).aka, a.doc.getMap('f').get('rw'), a.doc.getMap('f').get('plotLines') === plotBefore, a.doc.getMap('lanes').has('c')], ['{"a":["a"]}', undefined, '5', true, true]);
  b.pushData(pb); // the other device joined it too, offline
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(pa);
  const rb = b.read(pb);
  eq('both joined offline, then synchronised: the same, a further push writes nothing', [stableStringify(projectEntries(ra)) === stableStringify(projectEntries(rb)), writes(a, () => a.pushData(ra)), brief(ra.beatBoard.lanes).length], [true, 0, 7]);
  // An older client's write of the line (an update queued before it saw the level) never takes its alias.
  const o2 = new EngineV4();
  Y.applyUpdate(o2.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the app before it: the document is too new for it', [o2.writeLevel(), o2.writeLevel() > caps4.APP_LEVEL], [5, true]);
  o2.doc.getMap('lanes').set('lane1', JSON.stringify({ id: 'lane1', name: 'Hlavní', color: '#3e8ef7', o: 0 }));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(o2.doc));
  const r2 = a.read(ra);
  eq('an older write of the line: renamed, the alias kept, the scenes still in it', [r2.beatBoard.lanes[0].name, r2.beatBoard.lanes[0].aka, getScenes(r2.blocks, undefined, r2.beatBoard.lanes)[0].color, r2.plotLines[0]], ['Hlavní', ['a'], 'a', { id: 'a', name: 'Hlavní', color: '#3e8ef7' }]);
  // Deleting a line deletes its aliases; the mirror is written with the change.
  const del = clone(r2);
  removeLane(del.beatBoard, 'lane1', 'lane2');
  del.plotLines = plotMirror(del.beatBoard.lanes);
  a.pushData(del);
  eq('a line deleted into another: its aliases go with it, the target\'s are written, the mirror too', [a.doc.getMap('laka').has('lane1'), a.doc.getMap('laka').get('lane2'), JSON.parse(a.doc.getMap<string>('f').get('plotLines')!).map((x: PlotLine) => x.id)[0]], [false, '{"a":["b","lane1","a"]}', 'b']);
  // A level above this app (a newer app) is never joined over: the session stays read-only (#140) – the read only.
  eq('a newer document is read as one list (its level)', a.read(del).beatBoard.lanes.find((l) => l.id === 'lane2')?.aka, ['b', 'lane1', 'a']);
}

// ------------------------------------------------------------------ 7. merge and conflicts
{
  const base = normalizeProject(oldProject());
  const local = clone(base);
  const remote = clone(base);
  local.beatBoard.lanes[0].name = 'Hlavní';
  remote.beatBoard.lanes[0].name = 'Ústřední';
  const m = merge3(base, local, remote);
  const recs = m.report.found.filter((c) => c.place?.col === 'lanes' || c.place?.item === 'plotLines');
  eq('a line renamed on both sides: one conflict record (the line), never one for the mirror', recs.map((c) => [c.place?.col, c.place?.item]), [['lanes', 'lane1']]);
  eq('merge: the aliases kept, the mirror derived, write level 5', [m.project.beatBoard.lanes[0].aka, m.project.plotLines[0].name === m.project.beatBoard.lanes[0].name, m.project.rev?.rw], [['a'], true, 5]);
  const l2 = clone(base);
  const r2 = clone(base);
  l2.beatBoard.lanes[2].aka = ['x1'];
  r2.beatBoard.lanes[2].aka = ['x2'];
  eq('merge: aliases added on both sides are both kept', merge3(base, l2, r2).project.beatBoard.lanes[2].aka, ['x1', 'x2']);
  // A record of the old list (found before the update) still finds its line.
  const p = clone(base);
  p.mergeConflicts = [{ id: 'mcOld', state: 'open', kind: 'value', place: { col: 'f', item: 'plotLines', field: 'plotLines[a].name' }, kept: 'A-linka', other: 'Hlavní linka' }];
  const r = resolveConflict(p, 'mcOld', 'other');
  eq('an old record of a plot line: „Použít druhou“ renames the line it names (by its alias), kept by validation', [r.ok, p.beatBoard.lanes[0].name, normalizeProject(clone(p)).plotLines[0].name], [true, 'Hlavní linka', 'Hlavní linka']);
}

// ------------------------------------------------------------------ 8. the owner's prints taken before the update (F6b)
{
  /** The work print as the app before it took it (its entries; the same hashing). */
  const printV4 = (p: v4.Project) => {
    const blocks = p.blocks.map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '']);
    const entries = [...entriesV4(p)].filter(([k]) => !/^(conflicts|cres|cgone)\//.test(k)).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    const text = stableV4([blocks, entries]);
    return `${hash53(text, 1).toString(36)}.${hash53(text, 2).toString(36)}.${text.length.toString(36)}`;
  };
  const raw = oldProject();
  const file = normalizeProject(clone(raw));
  eq('the print before the join = the older app\'s print of the same file', workPrintBefore(file), printV4(v4.normalizeProject(clone(raw))));
  eq('… none for a project of this app (nothing older to compare)', workPrintBefore(newProject()), null);
  const old = new EngineV4();
  old.seed(raw as never);
  const s = new SyncEngine();
  Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(old.doc));
  const colleague = v4.normalizeProject(clone(raw));
  colleague.notes = [{ id: 'n1', blockId: 's1', start: 0, end: 1, quote: 'I', tag: 'note', text: 'od kolegy', author: 'K', created: '2026-12-17', resolved: false, replies: [] }] as never;
  const o2 = new EngineV4();
  Y.applyUpdate(o2.doc, Y.encodeStateAsUpdate(old.doc));
  o2.read(raw as never);
  o2.pushData(colleague as never);
  Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(o2.doc));
  const shared = s.read(file);
  const prints = { loc: 'local:x', synced: { print: printV4(v4.normalizeProject(clone(raw))), loc: 'local:x' }, wrote: null };
  const keep = new Set<never>();
  eq('only the shared copy changed since the update: shown, never a conflict copy', [decideOwner({ file: workPrint(file, { keep, shared }), fileOwn: workPrint(file), shared: workPrint(shared), ...prints }), decideOwnerOf(file, shared, keep, prints)], ['copy', 'show']);
  const edited = clone(file);
  edited.blocks[0].text = 'INT. JINDE - DEN';
  eq('both changed: still a copy', decideOwnerOf(normalizeProject(clone({ ...raw, blocks: edited.blocks })), shared, keep, prints), 'copy');
  eq('the file\'s lines changed since it was opened: no print before the join (never mistaken)', (() => {
    file.beatBoard.lanes[0].name = 'Jiné';
    return workPrintBefore(file);
  })(), null);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
