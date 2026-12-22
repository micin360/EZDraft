// The write level of a project (#128, D-099): `rev.rw` = the lowest app level that may write it. Read
// from the stamp (also damaged), kept by saves up to this app's level, never taken for "anyone".
import { APP_LEVEL, contentLevel, droppedParts, nextRev, NewerVersion, tooNew, tooNewJson, writeLevelOf } from '../src/caps';
import { normalizeProject, normalizeRev, RW_UNREADABLE } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const rev = (rw: unknown) => ({ updatedAt: 1, version: 1, rw }) as never;

eq('this app: level 12 (#298: the width preset and the sentence rule of the pages)', APP_LEVEL, 12);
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
eq('tooNewJson: from the raw stamp', [json({ updatedAt: 1, version: 1, rw: APP_LEVEL + 1 }), json({ updatedAt: 1, version: 1, rw: 'x' }), json({ updatedAt: 1, version: 1, lv: 9 }), json(undefined), '{', '', undefined].map((j) => tooNewJson(j)), [true, true, false, false, false, false, false]);
eq('a higher lv alone is no lock (D-099: only rw)', tooNewJson(json({ updatedAt: 1, version: 1, lv: 50 })), false);

// The next stamp keeps a write level up to this app's – a copy of a newer app's project is this app's own.
eq('nextRev: every save at least the write level of one list of lines (D-132)', [nextRev(null, 5), nextRev(at(2), 5), nextRev(at(4), 5), nextRev(at(5), 5)], [{ updatedAt: 5, version: 1, lv: APP_LEVEL, rw: 5 }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 5 }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 5 }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 5 }]);
eq('nextRev: a write level up to this app kept, above it not (a copy is this app\'s)', [nextRev(at(6), 5), nextRev(at(APP_LEVEL), 5), nextRev(at(APP_LEVEL + 1), 5), nextRev(at(RW_UNREADABLE), 5)], [{ updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 6 }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: APP_LEVEL }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 5 }, { updatedAt: 5, version: 2, lv: APP_LEVEL, rw: 5 }]);
// D-142: a project with a sequence is written at level 6 – older apps open it read-only; the level stays when the last one goes.
{
  const withSeq = (seq: Record<string, unknown> | undefined) => ({ ...at(5), beatBoard: { canvas: seq === undefined ? {} : { seq } } }) as never;
  eq('nextRev: a sequence -> rw 6; none, empty or unknown -> 5', [nextRev(withSeq({ q1: { a: 'act1', s: 0, l: 5 } }), 5).rw, nextRev(withSeq({}), 5).rw, nextRev(withSeq(undefined), 5).rw], [6, 5, 5]);
  eq('nextRev: rw 6 kept after the last sequence is deleted', nextRev({ ...(withSeq({}) as object), rev: { updatedAt: 1, version: 1, rw: 6 } } as never, 5).rw, 6);
  eq('contentLevel: only with a sequence', [contentLevel(withSeq({ q1: { a: 'act1', s: 0, l: 5 } })), contentLevel(withSeq({})), contentLevel(null), contentLevel({} as never)], [6, 0, 0, 0]);
}
// D-143: a project with a tagged card is written at level 7 (above sequences); the level stays when the last tag goes.
{
  const withTags = (tags: Record<string, unknown> | undefined, seq?: Record<string, unknown>) => ({ ...at(5), beatBoard: { canvas: { ...(tags === undefined ? {} : { tags }), ...(seq ? { seq } : {}) } } }) as never;
  eq('nextRev: a tag -> rw 7 (also with sequences); none, empty or unknown -> 5', [nextRev(withTags({ c1: { v: '+' } }), 5).rw, nextRev(withTags({ c1: { v: '+' } }, { q1: { a: 'act1', s: 0, l: 5 } }), 5).rw, nextRev(withTags({}), 5).rw, nextRev(withTags(undefined), 5).rw], [7, 7, 5, 5]);
  eq('nextRev: rw 7 kept after the last tag is deleted', nextRev({ ...(withTags({}) as object), rev: { updatedAt: 1, version: 1, rw: 7 } } as never, 5).rw, 7);
  eq('contentLevel: 7 with a tag, 6 with only a sequence', [contentLevel(withTags({ c1: { r: 'climax' } })), contentLevel(withTags({}, { q1: { a: 'act1', s: 0, l: 5 } }))], [7, 6]);
}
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
eq('#253: sequences are a part an older app may drop', droppedParts(JSON.stringify({ beatBoard: { canvas: { seq: { q1: { a: 'act1', s: 0, l: 5 } } } } }), JSON.stringify({ beatBoard: { canvas: {} } })), ['seq']);
eq('NewerVersion says to update', /Aktualizujte EZDraft/.test(new NewerVersion().message), true);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
