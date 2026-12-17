// The write level of a project (#128, D-099): `rev.rw` = the lowest app level that may write it. Read
// from the stamp (also damaged), kept by saves up to this app's level, never taken for "anyone".
import { APP_LEVEL, droppedParts, nextRev, NewerVersion, tooNew, tooNewJson, writeLevelOf } from '../src/caps';
import { normalizeProject, normalizeRev, RW_UNREADABLE } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const rev = (rw: unknown) => ({ updatedAt: 1, version: 1, rw }) as never;

eq('this app: level 5 (#196: one list of story lines, D-132)', APP_LEVEL, 5);
// Normalised: 2…1000 kept, 1 = anyone (dropped), anything else there = unreadable (as if newer).
eq('rw normalised', [2, 3, 1000, 1, undefined].map((rw) => normalizeRev(rev(rw)).rw ?? null), [2, 3, 1000, null, null]);
eq('rw damaged -> unreadable', [0, -1, 2.5, '3', null, 1001, {}, true].map((rw) => normalizeRev(rev(rw)).rw), Array(8).fill(RW_UNREADABLE));
eq('no rw at all -> none', 'rw' in normalizeRev({ updatedAt: 1, version: 1 }), false);
eq('a whole project keeps it', normalizeProject({ blocks: [], rev: { updatedAt: 1, version: 2, lv: 3, rw: 3 } }).rev, { updatedAt: 1, version: 2, lv: 3, rw: 3 });

// Too new = a write level above this app's.
const at = (rw?: number) => ({ rev: { updatedAt: 1, version: 1, ...(rw ? { rw } : {}) } });
eq('writeLevelOf: missing = 1', [writeLevelOf(null), writeLevelOf(at()), writeLevelOf(at(2))], [1, 1, 2]);
eq('tooNew: only above this app', [tooNew(null), tooNew(at()), tooNew(at(APP_LEVEL)), tooNew(at(APP_LEVEL + 1)), tooNew(at(RW_UNREADABLE))], [false, false, false, true, true]);
const json = (r: unknown) => JSON.stringify({ blocks: [], rev: r });
eq('tooNewJson: from the raw stamp', [json({ updatedAt: 1, version: 1, rw: 6 }), json({ updatedAt: 1, version: 1, rw: 'x' }), json({ updatedAt: 1, version: 1, lv: 9 }), json(undefined), '{', '', undefined].map((j) => tooNewJson(j)), [true, true, false, false, false, false, false]);
eq('a higher lv alone is no lock (D-099: only rw)', tooNewJson(json({ updatedAt: 1, version: 1, lv: 50 })), false);

// The next stamp keeps a write level up to this app's – a copy of a newer app's project is this app's own.
eq('nextRev: every save at least the write level of one list of lines (D-132)', [nextRev(null, 5), nextRev(at(2), 5), nextRev(at(4), 5), nextRev(at(5), 5)], [{ updatedAt: 5, version: 1, lv: 5, rw: 5 }, { updatedAt: 5, version: 2, lv: 5, rw: 5 }, { updatedAt: 5, version: 2, lv: 5, rw: 5 }, { updatedAt: 5, version: 2, lv: 5, rw: 5 }]);
eq('nextRev: rw above this app not kept (a copy is this app\'s)', [nextRev(at(6), 5), nextRev(at(RW_UNREADABLE), 5)], [{ updatedAt: 5, version: 2, lv: 5, rw: 5 }, { updatedAt: 5, version: 2, lv: 5, rw: 5 }]);
// #149 (D-114): the canvas parts a version this device knew had and an older app's save doesn't have at all.
{
  const pj = (canvas: unknown) => JSON.stringify({ blocks: [], beatBoard: canvas === undefined ? {} : { canvas } });
  const full = { pos: { b1: { x: 1, y: 2 } }, type: { b1: 'scene' }, links: { l1: { f: 'b1', t: 'b2' } }, scenes: { b1: ['s2'] } };
  eq('#149: an app before links / scenes -> they are named', droppedParts(pj(full), pj({ pos: full.pos, type: full.type })), ['links', 'scenes']);
  eq('#149: an app before the canvas -> all parts', droppedParts(pj(full), pj(undefined)), ['pos', 'type', 'links', 'scenes']);
  eq('#149: present but empty = known (emptied by the user)', droppedParts(pj(full), pj({ pos: {}, type: {}, links: {}, scenes: {} })), []);
  eq('#149: empty in the base -> nothing to lose', droppedParts(pj({ pos: {}, type: {}, links: {}, scenes: {} }), pj(undefined)), []);
  eq('#149: unreadable -> none / all missing', [droppedParts('{', pj(full)), droppedParts(pj(full), '{')], [[], ['pos', 'type', 'links', 'scenes']]);
}
eq('NewerVersion says to update', /Aktualizujte EZDraft/.test(new NewerVersion().message), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
