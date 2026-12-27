// #196, D-132: one list of story lines – the script's plot lines joined into the Beat Board's lines. The join
// (normalizeProject), its compatibility with the app before it (app level 4, frozen in tests/fixtures/*-v4),
// the shared document (aliases apart from the line, f/rw 5), merge, conflicts and the owner's prints.
import * as Y from 'yjs';
import { cpuMs } from './cputime';
import { rndFrom, tally } from './rnd';
import { emptyBoard, laneOf, lineKey, linesJoined, newProject, normalizeProject, plotMirror, sceneKey, unifyLines, DEFAULT_PLOTLINES, type Block, type PlotLine, type Project, type StoryLane } from '../src/types';
import { removeLane } from '../src/story';
import { getScenes } from '../src/scenes';
import { templateProject } from '../src/templates';
import { APP_LEVEL, nextRev } from '../src/caps';
import { strayLineScenes, strayLineText } from '../src/notices';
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
const scene = (id: string, color?: string): v4.Block => ({ id, type: 'scene', text: `INT. ${id} - DEN`, ...(color ? { color } : {}) });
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
  eq('aka: at most 64', raw(Array.from({ length: 70 }, (_, i) => `a${i}`))?.length, 64);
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
  const rnd = rndFrom(7);
  const names = tally(10);
  const scenes = tally(6);
  const NAMES = ['A-linka', 'a-linka', 'B-linka', 'Postavy', 'Cafe\u0301', 'Café', '', 'X  Y', 'x y', 'Motiv'];
  const bad: string[] = [];
  for (let i = 0; i < 200; i++) {
    const plot = Array.from({ length: rnd(6) }, (_, j) => ({ id: ['a', 'b', 'c', 'lane1', `p${j}`, '__proto__'][rnd(6)], name: NAMES[names.add(rnd(NAMES.length))], color: '#e5484d' }));
    const lanes = Array.from({ length: 1 + rnd(4) }, (_, j) => ({ id: ['lane1', 'lane2', `l${j}`, 'a'][rnd(4)], name: NAMES[rnd(NAMES.length)], color: '#3e8ef7' }));
    const blocks = Array.from({ length: 4 }, (_, j) => scene(`s${j}`, ['a', 'b', 'p0', 'lane1', 'zz', ''][scenes.add(rnd(6))] || undefined));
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
  eq('… and the projects really differ: every name, every line of a scene (#715)', [names.even(), scenes.even()], [true, true]);
}

// ------------------------------------------------------------------ 5. the app before it reads this app's file
{
  const p = normalizeProject(oldProject());
  const saved = JSON.stringify({ ...p, rev: nextRev(p, 9) });
  const old = v4.normalizeProject(JSON.parse(saved));
  eq('a saved file: write level 5 (no sequences, no tags) – the app before it opens it read-only', [JSON.parse(saved).rev.rw, caps4.tooNewJson(saved), APP_LEVEL >= 7], [APP_LEVEL, true, true]);
  eq('… and still shows every scene\'s line (the mirror)', old.blocks.filter((b) => b.color).map((b) => old.plotLines.find((x) => x.id === b.color)?.name), ['A-linka', 'B-linka', 'Motiv']);
  eq('… with the one list\'s colours', old.plotLines.find((x) => x.id === 'a')?.color, '#3e8ef7');
  eq('opening alone writes no level (the stamp unchanged)', [normalizeProject(oldProject()).rev ?? null, normalizeProject({ ...oldProject(), rev: { updatedAt: 1, version: 2 } }).rev], [null, { updatedAt: 1, version: 2 }]);
}

// ------------------------------------------------------------------ 5b. „Uložit kopii“ in the app before it (#195)
{
  // A line moved into another one when deleted (D-132): the target gets the deleted line's key as a further
  // alias. The app before it drops `aka` when it saves a copy and its mirror names only the first alias: the
  // moved line's scene shows without a line in the copy – told, never fixed.
  const p = normalizeProject(oldProject({ blocks: [scene('s1', 'a'), scene('s2', 'b'), scene('s3', 'e'), { id: 'x', type: 'action', text: 'Akce', color: 'zz' } as Block, scene('s5')] }));
  removeLane(p.beatBoard, laneOf(p.beatBoard.lanes, 'e')!.id, 'lane1'); // Motiv moved into A-linka
  // Saved as the app saves (main.ts: the mirror derived from the lines).
  const saved = JSON.stringify({ ...p, plotLines: plotMirror(p.beatBoard.lanes), rev: nextRev(p, 9) });
  eq('this app\'s file: nothing to tell (its lines are its own)', strayLineScenes(normalizeProject(JSON.parse(saved))), 0);
  const old = v4.normalizeProject(JSON.parse(saved));
  const copy = JSON.stringify({ ...old, rev: caps4.nextRev(old, 10) });
  const back = normalizeProject(JSON.parse(copy));
  eq('the copy the app before it saved: level 4, no write level, the moved line\'s scene without a line', [JSON.parse(copy).rev.lv, JSON.parse(copy).rev.rw ?? null, back.blocks.filter((b) => b.type === 'scene' && b.color && !laneOf(back.beatBoard.lanes, b.color)).map((b) => b.id)], [4, null, ['s3']]);
  eq('… counted for the message (not an action block, not a scene without a line)', strayLineScenes(back), 1);
  eq('… the other scenes keep their lines (by name, D-132)', ['s1', 's2'].map((id) => laneOf(back.beatBoard.lanes, back.blocks.find((b) => b.id === id)!.color)?.name), ['A-linka', 'B-linka']);
  eq('a merge with this app\'s work (level 4, write level 5): nothing to tell', strayLineScenes({ ...back, rev: { updatedAt: 1, version: 3, lv: 4, rw: 5 } }), 0);
  eq('no stamp (new, imported, a shared project read as a guest): nothing to tell', strayLineScenes({ ...back, rev: undefined }), 0);
  // A line deleted without a target in this app: its scenes keep its key on purpose – never told.
  const q = normalizeProject(oldProject());
  removeLane(q.beatBoard, laneOf(q.beatBoard.lanes, 'e')!.id, null);
  eq('this app\'s file with a line deleted without a target: nothing to tell', strayLineScenes(normalizeProject(JSON.parse(JSON.stringify({ ...q, plotLines: plotMirror(q.beatBoard.lanes), rev: nextRev(q, 9) })))), 0);
  eq('an older app\'s project with every line known: nothing to tell', strayLineScenes(normalizeProject({ ...oldProject(), rev: { updatedAt: 1, version: 2, lv: 4 } })), 0);
  eq('the message in Czech: one scene / 2–4 / 5+', [strayLineText(1).slice(0, 13), /Scéna se teď ukazuje bez linky; linku jí/.test(strayLineText(1)), strayLineText(4).slice(0, 15), strayLineText(5).slice(0, 12), /Scény se teď ukazují bez linky; linku jim/.test(strayLineText(5))], ['1 scéna má dě', true, '4 scény mají dě', '5 scén má dě', true]);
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
  // D-132: opened only (a remote update, leaving) – nothing written, the older app may still write it.
  eq('opening alone, a remote update or leaving writes nothing (still the older level)', [writes(a, () => a.pushData(pa)), writes(a, () => a.pushData(a.read(pa))), writes(a, () => a.pushData(pa)), a.doc.getMap('f').get('rw') ?? null, a.doc.getMap('laka').size], [0, 0, 0, null, 0]);
  // The first real edit (here a script one) takes the join along, once.
  const typed = pa.blocks.map((x, i) => (i === 1 ? { ...x, text: x.text + ' – noc' } : x));
  eq('the first push after a script edit writes the join once', [writes(a, () => a.pushBlocks(typed)), writes(a, () => a.pushData({ ...pa, blocks: typed })), writes(a, () => a.pushData(a.read(pa)))], [1, 1, 0]);
  eq('in the document: aliases apart (laka), lines without them, f/rw 5, the old plot lines left as they were', [a.doc.getMap('laka').get('lane1'), JSON.parse(a.doc.getMap<string>('lanes').get('lane1')!).aka, a.doc.getMap('f').get('rw'), a.doc.getMap('f').get('plotLines') === plotBefore, a.doc.getMap('lanes').has('c')], ['{"a":["a"]}', undefined, String(APP_LEVEL), true, true]);
  // The other device joined it too, offline – with a board edit (no script edit): that is a real edit too.
  eq('… a board edit alone too, and only then', [writes(b, () => b.pushData(pb)), writes(b, () => b.pushData({ ...pb, pageSize: 'letter' })), b.doc.getMap('f').get('rw')], [0, 1, String(APP_LEVEL)]);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  const ra = a.read(pa);
  const rb = b.read(pb);
  eq('both joined offline, then synchronised: the same, a further push writes nothing', [stableStringify(projectEntries(ra)) === stableStringify(projectEntries(rb)), writes(a, () => a.pushData(ra)), brief(ra.beatBoard.lanes).length], [true, 0, 7]);
  // An older client's write of the line (an update queued before it saw the level) never takes its alias.
  const o2 = new EngineV4();
  Y.applyUpdate(o2.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the app before it: the document is too new for it', [o2.writeLevel(), o2.writeLevel() > caps4.APP_LEVEL], [APP_LEVEL, true]);
  o2.doc.getMap('lanes').set('lane1', JSON.stringify({ id: 'lane1', name: 'Hlavní', color: '#3e8ef7', o: 0 }));
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(o2.doc));
  const r2 = a.read(ra);
  eq('an older write of the line: renamed, the alias kept, the scenes still in it', [r2.beatBoard.lanes[0].name, r2.beatBoard.lanes[0].aka, getScenes(r2.blocks, undefined, r2.beatBoard.lanes)[0].color, r2.plotLines[0]], ['Hlavní', ['a'], 'a', { id: 'a', name: 'Hlavní', color: '#3e8ef7', m: 1 }]);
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
  eq('merge: the aliases kept, the mirror derived, write level 5', [m.project.beatBoard.lanes[0].aka, m.project.plotLines[0].name === m.project.beatBoard.lanes[0].name, m.project.rev?.rw], [['a'], true, APP_LEVEL]);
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

// ------------------------------------------------------------------ 9. G4: the stale mirror, an older app's queue, limits
{
  const writes = (e: { doc: Y.Doc }, f: () => void) => {
    let n = 0;
    const on = () => n++;
    e.doc.on('update', on);
    f();
    e.doc.off('update', on);
    return n;
  };
  /** A project already one list (saved by this app: write level 5). */
  const joined = () => normalizeProject(clone({ ...normalizeProject(oldProject()), rev: nextRev(normalizeProject(oldProject()), 1) }));
  const j = joined();
  eq('this app\'s mirror is marked (m: 1); a file saved by it as well', [j.plotLines.every((x) => x.m === 1), j.rev?.rw], [true, APP_LEVEL]);
  eq('a file of this app (rw 5): a stale unmarked entry no scene uses never becomes a line', normalizeProject(clone({ ...j, plotLines: [...j.plotLines, { id: 'zz', name: 'Stará', color: '#000000' }] })).beatBoard.lanes.some((l) => l.id === 'zz'), false);
  eq('the app before it drops the mark (its validation) – and still shows every scene\'s line', (() => {
    const o = v4.normalizeProject(clone(j));
    return [o.plotLines.some((x) => 'm' in x), o.blocks.filter((b) => b.color).map((b) => o.plotLines.find((x) => x.id === b.color)?.name)];
  })(), [false, ['A-linka', 'B-linka', 'Motiv']]);

  // A line deleted without moving (its scene keeps the key) while another device edits another line: the
  // other device's mirror (with the deleted line) may win – the line never comes back.
  const gone = (p: Project) => [p.beatBoard.lanes.some((l) => l.id === 'e'), laneOf(p.beatBoard.lanes, 'e')?.id ?? null, getScenes(p.blocks, undefined, p.beatBoard.lanes).find((x) => x.id === 's3')?.color];
  const deleteE = (p: Project) => {
    removeLane(p.beatBoard, 'e', null);
    p.plotLines = plotMirror(p.beatBoard.lanes);
    return p;
  };
  const renameD = (p: Project) => {
    p.beatBoard.lanes.find((l) => l.id === 'd')!.name = 'Déčko';
    p.plotLines = plotMirror(p.beatBoard.lanes);
    return p;
  };
  for (const [x, y] of [[1, 2], [2, 1]]) {
    const a = new SyncEngine();
    const b = new SyncEngine();
    a.doc.clientID = x;
    b.doc.clientID = y;
    a.seed(j);
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const pa = a.read(j);
    const pb = b.read(j);
    a.pushData(deleteE(clone(pa)));
    b.pushData(renameD(clone(pb)));
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
    const ra = a.read(pa);
    const rb = b.read(pb);
    a.pushData(ra);
    b.pushData(rb);
    eq(`a line deleted while another device edits another (clients ${x}/${y}): it stays deleted, its scene keeps the key`, [gone(ra), gone(rb), a.doc.getMap('lanes').has('e'), ra.beatBoard.lanes.find((l) => l.id === 'd')?.name], [[false, null, 'e'], [false, null, 'e'], false, 'Déčko']);
  }
  for (const flip of [false, true]) {
    const l = deleteE(clone(j));
    const r = renameD(clone(j));
    const m = flip ? merge3(j, r, l) : merge3(j, l, r);
    eq(`merge: a line deleted on one side, another renamed on the other (${flip ? 'remote' : 'local'} deletes): it stays deleted`, [gone(m.project), m.project.beatBoard.lanes.find((x) => x.id === 'd')?.name], [[false, null, 'e'], 'Déčko']);
  }

  // The app before it, offline from before the join, queued a new plot line and gave a scene it: after the
  // join it still arrives (its entries have no mark) and becomes a line.
  {
    const raw = oldProject();
    const old = new EngineV4();
    old.seed(raw as never);
    const a = new SyncEngine();
    const o = new EngineV4();
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(old.doc));
    Y.applyUpdate(o.doc, Y.encodeStateAsUpdate(old.doc));
    const pa = a.read(newProject());
    a.pushData({ ...pa, pageSize: 'letter' }); // joined (a real edit)
    const po = o.read(raw as never);
    po.plotLines = [...po.plotLines, { id: 'q', name: 'Nová', color: '#123456' }];
    po.blocks = po.blocks.map((x) => (x.id === 's1' ? { ...x, color: 'q' } : x));
    o.pushBlocks(po.blocks as never);
    o.pushData(po as never);
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(o.doc));
    const ra = a.read(pa);
    eq('an older app\'s queued plot line (no mark) used by a scene: a line after the join', [a.writeLevel(), laneOf(ra.beatBoard.lanes, 'q')?.name, getScenes(ra.blocks, undefined, ra.beatBoard.lanes).find((x) => x.id === 's1')?.color], [APP_LEVEL, 'Nová', 'q']);
    eq('… the app before it reads the joined document: every scene\'s line shown', (() => {
      const o2 = new EngineV4();
      Y.applyUpdate(o2.doc, Y.encodeStateAsUpdate(a.doc));
      const r = o2.read(raw as never);
      return r.blocks.filter((x) => x.color).map((x) => r.plotLines.find((pl) => pl.id === x.color)?.name ?? null);
    })(), ['Nová', 'B-linka', 'Motiv']);
  }

  // A script edit other than text (a scene's synopsis) is a real edit too: the join goes with it.
  {
    const old = new EngineV4();
    old.seed(oldProject() as never);
    const a = new SyncEngine();
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(old.doc));
    const pa = a.read(newProject());
    const meta = pa.blocks.map((x, i) => (i === 0 ? { ...x, synopsis: 'Začátek' } : x));
    a.pushBlocks(meta);
    eq('a synopsis edit (no text): the next push joins', [writes(a, () => a.pushData({ ...pa, blocks: meta })), a.writeLevel()], [1, APP_LEVEL]);
  }
  // A damaged f/plotLines in an older document: the join is the same on every client (never the local project's).
  {
    const old = new EngineV4();
    old.seed(oldProject() as never);
    old.doc.getMap<string>('f').set('plotLines', '{broken');
    const a = new SyncEngine();
    const b = new SyncEngine();
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(old.doc));
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(old.doc));
    const mine = newProject();
    mine.plotLines = [{ id: 'mine', name: 'Moje', color: '#000000' }];
    eq('damaged plot lines: two clients with different local projects join the same', brief(a.read(newProject()).beatBoard.lanes), brief(b.read(mine).beatBoard.lanes));
  }

  // The level of a document: the same in both readings (a faulty client's non-JSON value = unreadable).
  {
    const e = new SyncEngine();
    e.seed(j);
    (e.doc.getMap('f') as Y.Map<unknown>).set('rw', 5);
    e.doc.getMap<string>('f').set('plotLines', JSON.stringify([...j.plotLines, { id: 'zz', name: 'Stará', color: '#000000' }]));
    eq('f/rw not a JSON text: as damaged (newer) – read-only, never read as level 1', [e.writeLevel() > APP_LEVEL, brief(e.read(j).beatBoard.lanes)], [true, brief(j.beatBoard.lanes)]);
  }

  // A huge list from a collaborator joins in linear time.
  {
    const n = 20000;
    const plots: PlotLine[] = Array.from({ length: n }, (_, i) => ({ id: `p${i}`, name: `Linka ${i}`, color: '#111111' }));
    const lanes: StoryLane[] = Array.from({ length: n }, (_, i) => ({ id: `l${i}`, name: `Jiná ${i}`, color: '#222222' }));
    const t = cpuMs();
    const out = unifyLines(plots, lanes, [], false);
    eq('20 000 plot lines × 20 000 lines: joined in under a second', [out.length, cpuMs() - t < 1000], [2 * n, true]);
    const same = unifyLines(plots.slice(0, 3), lanes.slice(0, 2).concat([{ id: 'l9', name: ' linka  1 ', color: '' }, { id: 'l8', name: 'LINKA 1', color: '' }]), [], false);
    eq('… pairing still 1 : 1 in order by name', same.map((l) => [l.id, l.aka ?? []]), [['l0', []], ['l1', []], ['l9', ['p1']], ['l8', []], ['p0', []], ['p2', []]]);
  }

  // linesJoined: only for an older app's lists that the join changed.
  eq('linesJoined: an older app\'s project yes; a new one, a joined one, an unchanged one no', [linesJoined(normalizeProject(oldProject()).beatBoard), linesJoined(newProject().beatBoard), linesJoined(j.beatBoard), linesJoined(normalizeProject({ blocks: [], plotLines: [{ id: 'k', name: 'K', color: '#222222' }], beatBoard: { acts: [], beats: [], lanes: [{ id: 'k', name: 'K', color: '#222222' }] } }).beatBoard)], [true, false, false, false]);

  // An old conflict record of a plot line's colour still finds its line.
  {
    const p = normalizeProject(oldProject());
    p.mergeConflicts = [{ id: 'mcC', state: 'open', kind: 'value', place: { col: 'f', item: 'plotLines', field: 'plotLines[b].color' }, kept: '#e5484d', other: '#000000' }];
    eq('an old record of a plot line\'s colour: „Použít druhou“ recolours its line', [resolveConflict(p, 'mcC', 'other').ok, p.beatBoard.lanes[1].color], [true, '#000000']);
  }

  // The owner edited the file in the app before it, the shared copy unchanged: replayed, never a copy.
  {
    const printV4 = (p: v4.Project) => {
      const blocks = p.blocks.map((x) => [x.id, x.type, x.text, x.synopsis ?? '', x.color ?? '']);
      const entries = [...entriesV4(p)].filter(([k]) => !/^(conflicts|cres|cgone)\//.test(k)).sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
      const text = stableV4([blocks, entries]);
      return `${hash53(text, 1).toString(36)}.${hash53(text, 2).toString(36)}.${text.length.toString(36)}`;
    };
    const raw = oldProject();
    const old = new EngineV4();
    old.seed(raw as never);
    const s = new SyncEngine();
    Y.applyUpdate(s.doc, Y.encodeStateAsUpdate(old.doc));
    const editedRaw = clone({ ...raw, blocks: raw.blocks.map((x, i) => (i === 0 ? { ...x, text: 'INT. JINDE - DEN' } : x)) });
    const file = normalizeProject(clone(editedRaw));
    const shared = s.read(normalizeProject(clone(raw)));
    const prints = { loc: 'local:x', synced: { print: printV4(v4.normalizeProject(clone(raw))), loc: 'local:x' }, wrote: { print: printV4(v4.normalizeProject(clone(editedRaw))), loc: 'local:x' } };
    eq('only the file changed (in the app before it), the shared copy not: replayed, never a copy', decideOwnerOf(file, shared, new Set<never>(), prints), 'replay');
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
