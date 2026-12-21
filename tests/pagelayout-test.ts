// Target page count and fitted layout (#281, D-148): lines per page of a geometry, the limits and steps,
// the fitting (shorter and longer, an unreachable target, the standard when it already fits), the pages of
// everything that names pages (eighths too) while the runtime stays standard, the steps of Zpět / Znovu
// (a collaborator's change meanwhile is never overwritten), the file (nothing lost after a restart), the
// shared document, file merges, the app level (lv only) and the notice of what an older app dropped.
import * as Y from 'yjs';
import {
  applyLayoutStep,
  describeGeometry,
  fitLayout,
  fitMessage,
  geometriesByLines,
  geometryStep,
  keepStandardStep,
  keepsStandard,
  layoutCost,
  pagesWord,
  resetStep,
  targetDiff,
  targetStep,
} from '../src/pagelayout';
import { statusTargetLabel, statusTargetText } from '../src/pagetargetview';
import { linesPerPage, paginate, runtimeMinutes } from '../src/paginate';
import { daySummary, sceneEighths, sceneFacts } from '../src/schedule';
import { buildOutline } from '../src/outline';
import { sidesLayout } from '../src/sides';
import { getScenes } from '../src/scenes';
import { scriptStats } from '../src/scriptstats';
import { SyncEngine, projectEntries } from '../src/cloud/engine';
import { merge3 } from '../src/local/merge';
import { APP_LEVEL, contentLevel, droppedParts, nextRev } from '../src/caps';
import { placeLabel, resolveConflict } from '../src/conflicts';
import { olderNoticeText } from '../src/notices';
import {
  cleanPageLayout,
  LAYOUT_LIMITS,
  newProject,
  normalizeProject,
  pageGeometry,
  STANDARD_GEOMETRY,
  TARGET_MAX,
  type Block,
  type PageGeometry,
  type Project,
} from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

/** A script of `n` scenes, each a heading, an action of a few lines and a short dialogue. */
function script(n: number): Block[] {
  const out: Block[] = [];
  for (let i = 0; i < n; i++) {
    out.push({ id: `s${i}`, type: 'scene', text: `INT. MÍSTO ${i} - DEN` });
    out.push({ id: `a${i}`, type: 'action', text: 'Slovo '.repeat(40 + (i % 7) * 9).trim() });
    out.push({ id: `c${i}`, type: 'character', text: i % 2 ? 'PETR' : 'JANA' });
    out.push({ id: `d${i}`, type: 'dialogue', text: 'Řekne něco. '.repeat(3 + (i % 5)).trim() });
  }
  return out;
}
const project = (n = 60): Project => newProject(script(n));
const within = (g: PageGeometry) =>
  g.top >= LAYOUT_LIMITS.top[0] && g.top <= LAYOUT_LIMITS.top[1] && g.bottom >= LAYOUT_LIMITS.bottom[0] && g.bottom <= LAYOUT_LIMITS.bottom[1] && g.lpi >= LAYOUT_LIMITS.lpi[0] && g.lpi <= LAYOUT_LIMITS.lpi[1];

// ---- lines per page
{
  eq('standard: Letter 54, A4 58 lines (with and without the standard geometry)', [linesPerPage('letter'), linesPerPage('a4'), linesPerPage('letter', STANDARD_GEOMETRY), linesPerPage('a4', STANDARD_GEOMETRY)], [54, 58, 54, 58]);
  eq('a smaller bottom margin: more lines', linesPerPage('letter', { top: 1, bottom: 0.75, lpi: 6 }), 55);
  eq('tighter line spacing: more lines', linesPerPage('letter', { top: 1, bottom: 1, lpi: 6.3 }), 56);
  eq('the extremes of the limits', [linesPerPage('letter', { top: 0.75, bottom: 0.5, lpi: 6.3 }), linesPerPage('letter', { top: 1.25, bottom: 1.25, lpi: 5.7 })], [61, 48]);
  const by = geometriesByLines('letter');
  eq('every reachable count has a geometry within the limits; the standard count is the standard', [[...by.values()].every(within), by.get(54)], [true, STANDARD_GEOMETRY]);
  eq('one line more: the bottom margin first (the cheapest change)', by.get(55), { top: 1, bottom: 0.8125, lpi: 6 });
  eq('the cost: the standard 0, the bottom margin cheaper than the top', [layoutCost(STANDARD_GEOMETRY), layoutCost({ top: 1, bottom: 0.9375, lpi: 6 }) < layoutCost({ top: 0.9375, bottom: 1, lpi: 6 })], [0, true]);
}

// ---- validation (a file, the shared document)
{
  eq('none / not an object / the defaults: none', [cleanPageLayout(undefined), cleanPageLayout([1]), cleanPageLayout({ top: 1, bottom: 1, lpi: 6 })], [undefined, undefined, undefined]);
  eq('a target alone', cleanPageLayout({ target: 90 }), { top: 1, bottom: 1, lpi: 6, target: 90 });
  eq('outside the limits: clamped; off the steps: snapped', cleanPageLayout({ top: 0.1, bottom: 3, lpi: 6.12, target: 5 }), { top: 0.75, bottom: 1.25, lpi: 6.1, target: 5 });
  eq('a broken target dropped (0, too big, not whole, text)', [0, TARGET_MAX + 1, 9.5, '90'].map((t) => cleanPageLayout({ target: t })), [undefined, undefined, undefined, undefined]);
  eq('broken numbers = the standard', cleanPageLayout({ top: 'x', bottom: null, lpi: Infinity, std: true }), { top: 1, bottom: 1, lpi: 6, std: true });
  eq('only std === true counts', cleanPageLayout({ std: 'yes', target: 3 }), { top: 1, bottom: 1, lpi: 6, target: 3 });
  const p = project(3);
  p.pageLayout = { top: 1, bottom: 0.75, lpi: 6.2, target: 90 };
  const back = normalizeProject(clone(p));
  eq('saved and opened again (a restart): the same', back.pageLayout, p.pageLayout);
  eq('normalising twice changes nothing', normalizeProject(clone(back)).pageLayout, back.pageLayout);
  eq('a new project / an older file: none (standard)', [newProject([]).pageLayout, normalizeProject(clone(project(1))).pageLayout], [undefined, undefined]);
  eq('the geometry in use: fitted; kept standard / none = standard (undefined)', [pageGeometry(p), pageGeometry({ pageLayout: { ...p.pageLayout, std: true } }), pageGeometry({})], [{ top: 1, bottom: 0.75, lpi: 6.2 }, undefined, undefined]);
}

// ---- fitting
{
  const p = project();
  const std = paginate(p.blocks, 'letter').pageCount;
  eq('the test script has several pages', std > 10, true);
  const same = fitLayout(p.blocks, 'letter', std);
  eq('the target already met: the standard, reached', [same.geometry, same.pages, same.reached], [STANDARD_GEOMETRY, std, true]);
  for (const target of [std - 1, std + 1]) {
    const r = fitLayout(p.blocks, 'letter', target);
    eq(`target ${target - std > 0 ? 'one more' : 'one fewer'} page: reached within the limits, paginated the same`, [r.reached, r.pages, within(r.geometry), paginate(p.blocks, 'letter', r.geometry).pageCount], [true, target, true, target]);
  }
  const shorter = fitLayout(p.blocks, 'letter', std - 1);
  eq('shorter: more lines per page', linesPerPage('letter', shorter.geometry) > 54, true);
  const longer = fitLayout(p.blocks, 'letter', std + 1);
  eq('longer: fewer lines per page', linesPerPage('letter', longer.geometry) < 54, true);
  const far = fitLayout(p.blocks, 'letter', Math.max(1, Math.round(std / 2)));
  eq('half the pages: not reachable, the closest (fewest pages) within the limits', [far.reached, within(far.geometry), far.pages < std, far.pages === Math.min(...[...geometriesByLines('letter').keys()].map((l) => paginate(p.blocks, 'letter', geometriesByLines('letter').get(l)).pageCount))], [false, true, true, true]);
  const a4 = paginate(p.blocks, 'a4').pageCount;
  const fa4 = fitLayout(p.blocks, 'a4', a4 - 1);
  eq('A4 too', [fa4.reached, paginate(p.blocks, 'a4', fa4.geometry).pageCount], [true, a4 - 1]);
  eq('an empty script: one page, the standard', fitLayout([], 'letter', 1), { geometry: STANDARD_GEOMETRY, pages: 1, reached: true });
  eq('messages', [fitMessage(same, std).includes('standardním'), fitMessage(shorter, std - 1).includes('dolní okraj'), fitMessage(far, 1).includes('splnit nejde')], [true, true, true]);
}

// ---- what uses the fitted pages, and the runtime (standard)
{
  const p = project();
  const g = fitLayout(p.blocks, 'letter', paginate(p.blocks, 'letter').pageCount - 2).geometry;
  const stdPag = paginate(p.blocks, 'letter');
  const fitPag = paginate(p.blocks, 'letter', g);
  eq('the runtime stays that of standard pages', [runtimeMinutes(p.blocks, 'letter', fitPag, g), runtimeMinutes(p.blocks, 'letter', stdPag)], [stdPag.minutes, stdPag.minutes]);
  const scenes = getScenes(p.blocks);
  const sumStd = scenes.reduce((n, s) => n + sceneEighths(p.blocks, s, 'letter'), 0);
  const sumFit = scenes.reduce((n, s) => n + sceneEighths(p.blocks, s, 'letter', g), 0);
  eq('eighths of the schedule follow the fitted pages (fewer with more lines per page)', sumFit < sumStd, true);
  const st = scriptStats(p.blocks, scenes, 'letter', { pageCount: fitPag.pageCount, minutes: stdPag.minutes }, g);
  const st0 = scriptStats(p.blocks, scenes, 'letter', stdPag);
  eq('statistics: the fitted pages, the standard runtime, the fitted eighths', [st.pages, st.minutes, st.sceneRows.reduce((n, r) => n + r.eighths, 0) < st0.sceneRows.reduce((n, r) => n + r.eighths, 0)], [fitPag.pageCount, stdPag.minutes, true]);
}

// ---- the schedule, outline and sides use the fitted pages; the schedule's screen time stays standard (G4)
{
  const p = project();
  p.pageLayout = { ...fitLayout(p.blocks, 'letter', paginate(p.blocks, 'letter').pageCount - 2).geometry };
  p.pageSize = 'letter';
  const g = pageGeometry(p)!;
  const scenes = getScenes(p.blocks);
  const fitted = scenes.map((s) => sceneFacts(s, p.blocks, p.pageSize, p.bible, undefined, g));
  const plain = scenes.map((s) => sceneFacts(s, p.blocks, p.pageSize, p.bible));
  const sum = (xs: { eighths: number }[]) => xs.reduce((n, f) => n + f.eighths, 0);
  eq('schedule facts: eighths of the fitted pages, the standard ones kept for the screen time', [sum(fitted) < sum(plain), fitted.map((f) => f.std), plain.map((f) => f.std)], [true, plain.map((f) => f.eighths), plain.map(() => undefined)]);
  eq('a manual length is both', sceneFacts(scenes[0], p.blocks, p.pageSize, p.bible, 12, g), { eighths: 12, location: fitted[0].location, cast: fitted[0].cast });
  const day = { id: 'd', items: scenes.map((s, i) => ({ id: `i${i}`, sceneId: s.id })) } as unknown as Parameters<typeof daySummary>[0];
  const byId = new Map(scenes.map((s, i) => [s.id, fitted[i]]));
  const byIdStd = new Map(scenes.map((s, i) => [s.id, plain[i]]));
  const dFit = daySummary(day, (it) => byId.get(it.sceneId!) ?? null);
  const dStd = daySummary(day, (it) => byIdStd.get(it.sceneId!) ?? null);
  eq('a day: fewer eighths, the same screen time', [dFit.eighths < dStd.eighths, dFit.time, dFit.stdEighths], [true, dStd.time, dStd.eighths]);
  const out = buildOutline(p, scenes);
  eq('the outline: pages of the fitted layout', out.pageCount, paginate(p.blocks, 'letter', g).pageCount);
  const sides = sidesLayout(p.blocks, paginate(p.blocks, 'letter', g), new Set([scenes[scenes.length - 1].id])).pages;
  eq('sides: the pages of the fitted layout', Math.max(...sides), paginate(p.blocks, 'letter', g).pageCount);
}

// ---- steps (Zpět / Znovu)
{
  const p = project();
  const t = targetStep(p, 90)!;
  eq('setting a target: a step of the target alone', t, { from: { target: undefined }, to: { target: 90 } });
  eq('applied', [applyLayoutStep(p, t, 'redo'), p.pageLayout], ['applied', { top: 1, bottom: 1, lpi: 6, target: 90 }]);
  eq('the same target again: no step', targetStep(p, 90), null);
  const fit = geometryStep(p, { top: 1, bottom: 0.75, lpi: 6.2 })!;
  applyLayoutStep(p, fit, 'redo');
  eq('fitted: only the changed fields in the step', [Object.keys(fit.to).sort(), p.pageLayout], [['bottom', 'lpi'], { top: 1, bottom: 0.75, lpi: 6.2, target: 90 }]);
  const reset = resetStep(p)!;
  applyLayoutStep(p, reset, 'redo');
  eq('reset: the standard, the target stays', p.pageLayout, { top: 1, bottom: 1, lpi: 6, target: 90 });
  eq('reset of the standard: no step', resetStep(p), null);
  applyLayoutStep(p, reset, 'undo');
  eq('Zpět of the reset: fitted again', p.pageLayout, { top: 1, bottom: 0.75, lpi: 6.2, target: 90 });
  const keep = keepStandardStep(p, true)!;
  applyLayoutStep(p, keep, 'redo');
  eq('„Zachovat standard“: the fitted layout kept but not used', [keepsStandard(p), pageGeometry(p), p.pageLayout!.bottom], [true, undefined, 0.75]);
  applyLayoutStep(p, keep, 'undo');
  eq('Zpět: used again', pageGeometry(p), { top: 1, bottom: 0.75, lpi: 6.2 });
  const clear = targetStep(p, null)!;
  applyLayoutStep(p, clear, 'redo');
  applyLayoutStep(p, fit, 'undo');
  eq('target cleared and the fit undone: nothing left (no section)', p.pageLayout, undefined);
  applyLayoutStep(p, fit, 'redo');
  applyLayoutStep(p, clear, 'undo');
  eq('Znovu step by step: all back', p.pageLayout, { top: 1, bottom: 0.75, lpi: 6.2, target: 90 });
  // A collaborator's change meanwhile (D-140): only the fields the step names are checked, never overwritten.
  const q = project();
  const mine = targetStep(q, 100)!;
  applyLayoutStep(q, mine, 'redo');
  q.pageLayout!.bottom = 0.5; // theirs: a fitted layout
  eq('Zpět of my target keeps their layout', [applyLayoutStep(q, mine, 'undo'), q.pageLayout], ['applied', { top: 1, bottom: 0.5, lpi: 6 }]);
  applyLayoutStep(q, mine, 'redo');
  q.pageLayout!.target = 120; // theirs: another target
  eq('the target changed by a collaborator: Zpět skipped, theirs kept', [applyLayoutStep(q, mine, 'undo'), q.pageLayout!.target], ['skipped', 120]);
}

// ---- words
{
  eq('pages: Czech plural', [1, 2, 4, 5, 22].map(pagesWord), ['strana', 'strany', 'strany', 'stran', 'stran']);
  eq('against the target', [targetDiff(90, 90), targetDiff(94, 90), targetDiff(89, 90)], ['cíl splněn', 'o 4 strany víc', 'o 1 strana méně']);
  eq('the status bar', [statusTargetText(90, undefined), statusTargetText(90, 90), statusTargetText(94, 90), statusTargetText(88, 90)], ['', '/ 90 ✓', '/ 90 (+4)', '/ 90 (−2)']);
  eq('the status bar for a screen reader', [statusTargetLabel(94, 90), statusTargetLabel(1, undefined).startsWith('1 strana')], ['94 stran, cíl 90 – o 4 strany víc', true]);
  eq('the geometry in words', [describeGeometry(STANDARD_GEOMETRY).startsWith('standardní'), describeGeometry({ top: 0.75, bottom: 0.5, lpi: 6.25 })], [true, 'horní okraj 0,75″, dolní okraj 0,5″, řádkování 6,25 ř./palec']);
}

// ---- app level (D-114, D-148): lv only
{
  const p = project(3);
  p.pageLayout = { top: 1, bottom: 0.75, lpi: 6, target: 3 };
  eq('this app knows the layout (level 10 or newer)', APP_LEVEL >= 10, true);
  eq('the layout never raises the write level', [contentLevel(p), nextRev(p).rw], [contentLevel(project(3)), nextRev(project(3)).rw]);
  const base = JSON.stringify(p);
  const older = JSON.parse(base);
  delete older.pageLayout;
  eq('an older app’s save without the layout: named as missing', droppedParts(base, JSON.stringify(older)).includes('layout'), true);
  const newer = JSON.parse(base);
  delete newer.pageLayout; // this app leaves the section out when the target is cleared (standard layout)
  newer.rev = { updatedAt: 2, version: 2, lv: APP_LEVEL };
  eq('this app’s own save without the layout (target cleared): never named as missing (G4)', droppedParts(base, JSON.stringify(newer)).includes('layout'), false);
  older.rev = { updatedAt: 2, version: 2, lv: 9 };
  eq('… an app of level 9 without it: named', droppedParts(base, JSON.stringify(older)).includes('layout'), true);
  eq('no layout before: nothing to lose', droppedParts(JSON.stringify(project(3)), JSON.stringify(older)).includes('layout'), false);
  eq('the notice names it', olderNoticeText('local:x', ['layout']).includes('cílový počet stran'), true);
}

// ---- shared document
{
  const p = project(3);
  p.pageLayout = { top: 1, bottom: 0.75, lpi: 6.2, target: 3 };
  eq('one setting in the document', projectEntries(p).has('f/pageLayout'), true);
  eq('none: no entry', projectEntries(project(3)).has('f/pageLayout'), false);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('read back', b.read(project(3)).pageLayout, p.pageLayout);
  const q = clone(b.read(project(3)));
  delete q.pageLayout; // reset to the standard and the target cleared
  b.pushData(q);
  Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc));
  eq('a collaborator’s reset arrives (no layout)', a.read(project(3)).pageLayout, undefined);
  a.doc.getMap<string>('f').set('pageLayout', JSON.stringify({ top: 9, target: -1 }));
  eq('a broken layout from a collaborator is cleaned', a.read(project(3)).pageLayout, { top: 1.25, bottom: 1, lpi: 6 });
}

// ---- the rules of the pages (#298): lv only, synchronised and merged as the layout's other fields
{
  const p = project(3);
  p.pageLayout = { top: 1, bottom: 1, lpi: 6, width: 61, breakAnywhere: true };
  eq('the rules never raise the write level', [contentLevel(p), nextRev(p).rw], [contentLevel(project(3)), nextRev(project(3)).rw]);
  eq('saved and opened again (a restart): the same', normalizeProject(clone(p)).pageLayout, p.pageLayout);
  const base = JSON.stringify(p);
  const older = JSON.parse(base);
  delete older.pageLayout; // an app of level 11 keeps a layout, but drops the rules (and a standard layout then)
  older.rev = { updatedAt: 2, version: 2, lv: 11 };
  const lost = droppedParts(base, JSON.stringify(older));
  eq('an older app’s save without the rules: named as missing (not the layout – it knows that)', [lost.includes('rules'), lost.includes('layout')], [true, false]);
  const kept = JSON.parse(base);
  kept.pageLayout = { top: 1, bottom: 0.75, lpi: 6 };
  kept.rev = { updatedAt: 2, version: 2, lv: 11 };
  eq('… also when it kept the rest of the layout', droppedParts(base, JSON.stringify(kept)).includes('rules'), true);
  const newer = JSON.parse(base);
  delete newer.pageLayout; // this app: Standard and sentences again = no section
  newer.rev = { updatedAt: 2, version: 2, lv: APP_LEVEL };
  eq('this app’s own save back to the standard: never named as missing', droppedParts(base, JSON.stringify(newer)).includes('rules'), false);
  eq('the notice names them', olderNoticeText('local:x', ['rules']).includes('šířku řádku'), true);
  const a = new SyncEngine('inline');
  a.seed(p);
  const b = new SyncEngine('inline');
  Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc));
  eq('the shared document carries them', b.read(project(3)).pageLayout, p.pageLayout);
  const base2 = project(3);
  base2.pageLayout = { top: 1, bottom: 1, lpi: 6, target: 90 };
  const l = clone(base2);
  const r = clone(base2);
  l.pageLayout!.width = 61;
  r.pageLayout!.breakAnywhere = true;
  eq('different rules on both sides: both kept', merge3(base2, l, r).project.pageLayout, { top: 1, bottom: 1, lpi: 6, target: 90, width: 61, breakAnywhere: true });
  const l2 = clone(base2);
  const r2 = clone(base2);
  l2.pageLayout!.width = 61;
  delete r2.pageLayout!.target;
  r2.pageLayout!.top = 1.25;
  eq('the rule on one side, the geometry on the other: both kept', merge3(base2, l2, r2).project.pageLayout, { top: 1.25, bottom: 1, lpi: 6, width: 61 });
}

// ---- file merges
{
  const base = project(3);
  base.pageLayout = { top: 1, bottom: 1, lpi: 6, target: 90 };
  const local = clone(base);
  const remote = clone(base);
  local.pageLayout!.target = 95;
  remote.pageLayout!.bottom = 0.75;
  const m = merge3(base, local, remote);
  eq('different fields on both sides: both kept', m.project.pageLayout, { top: 1, bottom: 0.75, lpi: 6, target: 95 });
  const l2 = clone(base);
  const r2 = clone(base);
  l2.pageLayout!.target = 80;
  r2.pageLayout!.target = 100;
  const m2 = merge3(base, l2, r2);
  eq('the same field on both sides: a conflict record', [m2.report.found.length > 0, [80, 100].includes(m2.project.pageLayout!.target!)], [true, true]);
  const l3 = clone(base);
  const r3 = clone(base);
  l3.pageLayout!.lpi = 6.2;
  r3.pageLayout!.lpi = 5.8;
  const m3 = merge3(base, l3, r3);
  const c = (m3.project.mergeConflicts ?? []).find((x) => x.place?.item === 'pageLayout');
  eq('the conflict names the field in Czech', !!c && placeLabel(m3.project, c).includes('řádkování'), true);
  if (c) {
    c.other = '0'; // a broken record (G4): „Použít druhou“ writes past the validation
    resolveConflict(m3.project, c.id, 'other');
    const pag = paginate(m3.project.blocks, m3.project.pageSize, pageGeometry(m3.project));
    eq('a broken value applied: the pages still computed, the geometry within the limits', [pag.pageCount >= 1, pageGeometry(m3.project) === undefined || within(pageGeometry(m3.project)!)], [true, true]);
  }
  eq('lines per page never below one', linesPerPage('letter', { top: 1, bottom: 1, lpi: 0 }), 1);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
