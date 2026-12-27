// A footnote put into a paragraph that somebody else writes over, deletes, moves, puts into the stash or swaps for an
// alternate meanwhile (#631, D-200, D-209): its text is always somewhere exactly once – at a text or in the conflict
// list – on every device alike, in whatever pieces and order the other one's changes come and whenever they are read.
// The clock is the test's own.
import * as Y from 'yjs';
import { REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { conflictRecord, watchOverwrites, type AncestorRow } from '../src/cloud/overwrites';
import { cycleAlt, type Version } from '../src/alts';
import { flatMarks, groupMarks, shiftMany, spansRecord } from '../src/textmarks';
import { type Alt, newProject, type Project } from '../src/types';

let clock = Date.parse('2026-01-05T08:00:00Z');
Date.now = () => clock;

let fails = 0;
let checks = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  checks++;
  if (!ok) fails++;
  console.log(ok ? `OK   ${name}` : `FAIL ${name}\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const T = 'Jde k oknu.';
const blank = (): Project => newProject([]);
const start = (): Project => {
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN' },
    { id: 'a1', type: 'action', text: 'Petr vstane z postele.' },
    { id: 'a2', type: 'action', text: T },
    { id: 'a3', type: 'action', text: 'Venku prší.' },
    { id: 'a4', type: 'action', text: 'Zazvoní telefon.' },
  ]);
  p.alts = [{ id: 'v0', b: 'a2', type: 'action', text: 'Usne v křesle.', at: 5, o: 0 }, { id: 'v1', b: 'a2', type: 'action', text: 'Otočí se ke dveřím.', at: 5, o: 1 }] as Alt[];
  return p;
};
interface Dev {
  e: SyncEngine;
  out: Uint8Array[];
  rows: Map<string, AncestorRow>;
}
const dev = (client: number, rows = new Map<string, AncestorRow>()): Dev => {
  const e = new SyncEngine();
  e.doc.clientID = client;
  const h = watchOverwrites(e, [REMOTE_ORIGIN], { put: (l) => l.forEach((x) => rows.set(x.id, clone(x))), del: (ids) => ids.forEach((i) => rows.delete(i)) });
  if (rows.size) h.ancestors.load([...rows.values()]);
  const out: Uint8Array[] = [];
  e.doc.on('update', (u: Uint8Array, o: unknown) => void (o !== REMOTE_ORIGIN && out.push(u)));
  return { e, out, rows };
};
const read = (d: Dev): Project => clone(d.e.read(blank()));
const send = (from: Dev, to: Dev) => Y.applyUpdate(to.e.doc, Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)), REMOTE_ORIGIN);
/** `late`: what comes from the others after the last read, before this edit (a slow or busy window). */
const change = (d: Dev, f: (p: Project) => void, late?: () => void) => {
  const p = read(d);
  late?.();
  f(p);
  const ids = new Set(p.blocks.map((b) => b.id));
  d.e.pushBlocks(p.blocks, groupMarks((p.textMarks ?? []).filter((m) => ids.has(m.blockId))), () => p.alts);
  d.e.pushData(p);
};
const devs = (...clients: number[]): Dev[] => {
  const list = clients.map((c) => dev(c));
  list[0].e.seed(start());
  list[0].e.pushData(start());
  for (const d of list) {
    if (d !== list[0]) send(list[0], d);
    read(d);
    d.out.length = 0;
  }
  return list;
};
const settle = (...list: Dev[]) => {
  for (let i = 0; i < 6; i++) {
    for (const x of list) for (const y of list) if (x !== y) send(x, y);
    for (const d of list) read(d);
  }
};
const all = (d: Dev) => JSON.stringify([d.e.blocks.toJSON(), ...['sblk', 'alt', 'conflicts', 'cgone', 'pd'].map((c) => Object.entries(d.e.doc.getMap(c).toJSON()).sort(([x], [y]) => (x < y ? -1 : 1)))]);
const blk = (p: Project, id = 'a2') => p.blocks.find((b) => b.id === id)!;
const open = (p: Project) => (p.mergeConflicts ?? []).filter((c) => c.state === 'open');
/** Where the word of a footnote's text is: at a text of the script, of the stash, of an alternate, in the list. */
const where = (p: Project, word: string): string[] => [
  ...(p.textMarks ?? []).filter((m) => m.note?.text.includes(word)).map((m) => `script ${m.blockId}`),
  ...(p.stash?.paras ?? []).flatMap((x) => (x.fm ?? []).filter((m) => m.n?.text.includes(word)).map(() => `stash ${x.id}`)),
  ...(p.alts ?? []).flatMap((x) => (x.fm ?? []).filter((m) => m.n?.text.includes(word)).map(() => `alternate ${x.b}`)),
  ...open(p).filter((c) => String(c.other).includes(word)).map((c) => `list ${c.place?.col}`),
];

type Step = (p: Project) => void;
/** (As the editor: a footnote stays at its character, or goes with it.) */
const type = (text: string): Step => (p) => {
  const by = groupMarks(p.textMarks);
  const spans = by.get('a2');
  if (spans) by.set('a2', shiftMany(spans, blk(p).text, text));
  blk(p).text = text;
  p.textMarks = flatMarks(by, p.blocks);
};
const drop: Step = (p) => void ((p.blocks = p.blocks.filter((b) => b.id !== 'a2')), (p.textMarks = p.textMarks?.filter((m) => m.blockId !== 'a2')));
const stash: Step = (p) => {
  const x = blk(p);
  const fm = groupMarks(p.textMarks).get('a2');
  drop(p);
  p.stash = { items: [{ id: 'st1', title: '', at: 1, o: 0 } as never], paras: [{ id: x.id, s: 'st1', type: x.type, text: x.text, o: 0, ...(fm?.length ? { fm } : {}) }] } as never;
};
const inStash = (text: string): Step => (p) => {
  const x = p.stash!.paras[0];
  const fm = spansRecord(shiftMany(x.fm ?? [], x.text, text), text.length);
  delete x.fm;
  Object.assign(x, { text }, fm ? { fm } : {});
};
const unstash: Step = (p) => {
  const x = p.stash!.paras[0];
  p.stash = { items: [], paras: [] } as never;
  p.blocks.splice(2, 0, { id: x.id, type: x.type, text: x.text });
  const by = groupMarks(p.textMarks);
  by.set('a2', x.fm ?? []);
  p.textMarks = flatMarks(by, p.blocks);
};
const down: Step = (p) => void p.blocks.splice(4, 0, p.blocks.splice(2, 1)[0]);
const join: Step = (p) => void ((blk(p, 'a1').text += ` ${blk(p).text}`), drop(p));
const split: Step = (p) => void ((blk(p).text = 'Jde'), p.blocks.splice(3, 0, { id: 'n1', type: 'action', text: 'k oknu.' }));
const next: Step = (p) => {
  const v: Version | null = cycleAlt(p, { ...blk(p), fm: groupMarks(p.textMarks).get('a2') }, 1);
  if (!v) return;
  Object.assign(blk(p), { type: v.type, text: v.text });
  const by = groupMarks(p.textMarks);
  by.set('a2', v.fm ?? []);
  p.textMarks = flatMarks(by, p.blocks);
};
const note = (at: number, text: string, id = 'f1'): Step => (p) => {
  p.textMarks = [...(p.textMarks ?? []).filter((m) => m.note?.id !== id), { blockId: 'a2', start: at, end: at + 1, kind: 'footnote', note: { id, text } }];
};

const NEW = 'Okno do dvora';
/** What the other one does meanwhile; the paragraph (or its text) is gone or another one. */
const AWAY: [string, Step[]][] = [
  ['written over', [type('Usne.')]],
  ['written over, deleted', [type('Usne.'), drop]],
  ['written over, put into the stash', [type('Usne.'), stash]],
  ['written over, put into the stash, edited there', [type('Usne.'), stash, inStash('Usne hned.')]],
  ['written over, moved', [type('Usne.'), down]],
  ['written over, joined', [type('Usne.'), join]],
  ['written over twice, deleted', [type('Usne.'), type('Zpívá si.'), drop]],
  ['cleared, deleted', [type(''), drop]],
  ['cleared, written, put into the stash', [type(''), type('Usne.'), stash]],
  ['cleared, taken back, put into the stash', [type(''), type(T), stash]],
  ['most of it deleted, then all', [type('Jde.'), drop]],
  ['its word deleted, put into the stash', [type('Jde.'), stash]],
  ['deleted', [drop]],
  ['moved', [down]],
  ['joined', [join]],
  ['split', [split]],
  ['split, the end deleted', [split, (p) => void (p.blocks = p.blocks.filter((b) => b.id !== 'n1'))]],
  ['split, both deleted', [split, (p) => void (p.blocks = p.blocks.filter((b) => b.id !== 'n1')), drop]],
  ['put into the stash', [stash]],
  ['put into the stash edited already', [(p) => (stash(p), inStash('Jde k oknu a stojí.')(p))]],
  ['put into the stash written over already', [(p) => (stash(p), inStash('Usne.')(p))]],
  ['put into the stash, deleted there', [stash, (p) => void (p.stash = { items: [], paras: [] } as never)]],
  ['put into the stash, edited there', [stash, inStash('Jde k oknu a stojí.')]],
  ['put into the stash, written over there', [stash, inStash('Usne.')]],
  ['put into the stash, edited there, taken back', [stash, inStash('Usne.'), unstash]],
  ['put into the stash, taken back', [stash, unstash]],
  ['an alternate taken in', [next]],
  ['an alternate taken in, the old text thrown away', [next, (p) => void (p.alts = p.alts!.filter((x) => x.text !== T))]],
  ['an alternate taken in, deleted', [next, drop]],
  ['an alternate taken in, put into the stash', [next, stash]],
  ['an alternate taken in, moved', [next, down]],
  ['an alternate taken in, written over, deleted', [next, type('Zpívá si.'), drop]],
  ['two alternates taken in', [next, next]],
  ['all alternates round', [next, next, next]],
  ['all alternates round, deleted', [next, next, next, drop]],
  ['written over, an alternate taken in', [type('Usne.'), next]],
  ['written over, an alternate taken in, deleted', [type('Usne.'), next, drop]],
];
const EDITS: [string, boolean, Step][] = [
  ['a footnote', false, note(9, NEW)],
  ['a footnote at the beginning', false, note(2, NEW)],
  ['a word with a footnote', false, (p) => (type('Jde pomalu k oknu.')(p), note(6, NEW)(p))],
  ['a new text of a footnote', true, note(9, NEW)],
];
const MODES = ['at once', 'one by one', 'backwards', 'queued', 'restarted'] as const;
/** Where it is then, by the edit (`EDITS`) and in each of the modes: s = in the script, t = in the stash, a = at an alternate, l = in the list. */
const PLACES: Record<string, string> = {
  'written over': 'sssss sssss sssss lllll',
  'written over, deleted': 'lllll lllll lllll lllll',
  'written over, put into the stash': 'ttttt ttttt ttttt lllll',
  'written over, put into the stash, edited there': 'ltllt ltllt ltllt lllll',
  'written over, moved': 'sssss sssss sssss lllll',
  'written over, joined': 'lslss lslss lslls lllll',
  'written over twice, deleted': 'lllll lllll lllll lllll',
  'cleared, deleted': 'lllll lllll lllll lllll',
  'cleared, written, put into the stash': 'ttttt ttttt ttttt lllll',
  'cleared, taken back, put into the stash': 'ttttt ttttt ttttt lllll',
  'most of it deleted, then all': 'lllll lllll lllll lllll',
  'its word deleted, put into the stash': 'ttttt ttttt ttttt lllll',
  'deleted': 'lllll lllll lllll lllll',
  'moved': 'sssss sssss sssss sssss',
  'joined': 'sssss sssss sssss sssss',
  'split': 'sssss sssss sssss sssss',
  'split, the end deleted': 'slssl sssss sssss slssl',
  'split, both deleted': 'lllll lllll lllll lllll',
  'put into the stash': 'ttttt ttttt ttttt ttttt',
  'put into the stash edited already': 'lllll lllll lllll lllll',
  'put into the stash written over already': 'lllll lllll lllll lllll',
  'put into the stash, deleted there': 'ltllt ltllt ltllt ltllt',
  'put into the stash, edited there': 'ltllt ltllt ltllt ltllt',
  'put into the stash, written over there': 'ltllt ltllt ltllt ltllt',
  'put into the stash, edited there, taken back': 'slssl slssl slssl lllll',
  'put into the stash, taken back': 'slssl slssl slssl sssss',
  'an alternate taken in, the old text thrown away': 'sassa sassa sassa lalla',
  'an alternate taken in': 'aaaaa aaaaa aaaaa aaaaa',
  'an alternate taken in, deleted': 'aaaaa aaaaa aaaaa aaaaa',
  'an alternate taken in, put into the stash': 'aaaaa aaaaa aaaaa aaaaa',
  'an alternate taken in, moved': 'aaaaa aaaaa aaaaa aaaaa',
  'an alternate taken in, written over, deleted': 'aaaaa aaaaa aaaaa aaaaa',
  'two alternates taken in': 'aaaaa aaaaa aaaaa aaaaa',
  'all alternates round': 'sassa sassa sassa sssss',
  'all alternates round, deleted': 'lalaa lalaa lalla lllal',
  'written over, an alternate taken in': 'sasaa sasaa sassa lllll',
  'written over, an alternate taken in, deleted': 'lalaa lalaa lalla lllll',
};
const LETTER: Record<string, string> = { script: 's', stash: 't', alternate: 'a', list: 'l' };
const bad = new Map<string, number>();
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const [what, old, edit] of EDITS) for (const [how, steps] of AWAY) for (const mode of MODES) {
    const [a, b0] = devs(ca, cb);
    let b = b0;
    if (old) {
      change(a, note(9, 'Staré okno'));
      settle(a, b);
    }
    a.out.length = 0;
    change(b, edit);
    for (const f of steps) change(a, f);
    const us = mode === 'backwards' ? [...a.out].reverse() : a.out;
    if (mode === 'at once') send(a, b);
    else for (const u of us) {
      Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      if (mode === 'queued') continue;
      read(b);
      if (mode === 'restarted') {
        const n = dev(b.e.doc.clientID + 10, b.rows);
        Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
        read(n);
        b = n;
      }
    }
    settle(a, b);
    clock += 61_000; // (nothing is told once more, or given up, by whoever waited)
    settle(a, b);
    const [pa, pb] = [read(a), read(b)];
    const at = where(pa, NEW);
    const ok = at.length === 1 && all(a) === all(b) && JSON.stringify(where(pb, NEW)) === JSON.stringify(at);
    if (!ok) bad.set(`${what} × ${how}`, (bad.get(`${what} × ${how}`) ?? 0) + 1);
    eq(`clients ${ca}/${cb}, ${mode}: ${what} × ${how}`, [at.map((x) => LETTER[x.split(' ')[0]]), all(a) === all(b), where(pb, NEW)], [[PLACES[how].split(' ')[EDITS.findIndex((x) => x[0] === what)][MODES.indexOf(mode)]], true, at]);
  }
  // Seen by the one who then deletes it: a deletion he meant, no record.
  for (const [how, steps] of [['written over, deleted', [type('Usne.')]], ['deleted', []], ['an alternate taken in, deleted', [next]]] as [string, Step[]][]) {
    for (const before of [true, false]) {
      const [a, b] = devs(ca, cb);
      change(b, note(9, NEW));
      if (before) settle(a, b);
      for (const f of steps) change(a, f);
      settle(a, b);
      change(a, drop);
      settle(a, b);
      clock += 61_000;
      settle(a, b);
      const p = read(a);
      const alt = how.startsWith('an alternate');
      eq(`clients ${ca}/${cb}: a footnote seen ${before ? 'before' : 'after'} × ${how}: nothing told`, [where(p, NEW), all(a) === all(b)], [alt ? ['alternate a2'] : [], true]);
    }
  }
  // Its writer is not heard of any more: another device that has it tells it, after a minute and not sooner.
  for (const [how, steps] of [['written over, deleted', [type('Usne.'), drop]], ['put into the stash, edited there', [stash, inStash('Usne.')]]] as [string, Step[]][]) {
    const [a, b, c] = devs(ca, cb, 3);
    a.out.length = 0;
    change(b, note(9, NEW));
    send(b, c);
    read(c);
    for (const f of steps) change(a, f);
    for (const u of a.out) {
      Y.applyUpdate(c.e.doc, u, REMOTE_ORIGIN);
      read(c);
    }
    clock += 30_000;
    read(c);
    const soon = where(read(c), NEW).filter((x) => x.startsWith('list'));
    clock += 31_000;
    settle(a, c);
    const late = where(read(c), NEW);
    settle(a, b, c);
    eq(`clients ${ca}/${cb}: told by a third device × ${how}`, [soon, late.length, where(read(a), NEW).length, all(a) === all(b) && all(a) === all(c)], [[], 1, 1, true]);
  }
}

// The new text of a footnote the other one deletes meanwhile: the deletion holds, the text is in the list – once.
const without: Step = (p) => void (p.textMarks = p.textMarks?.filter((m) => m.note?.id !== 'f1'));
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  for (const [how, step] of [['the footnote deleted', without], ['its word deleted', type('Jde.')], ['written over', type('Zazpívá.')], ['cleared', type('')]] as [string, Step][]) {
    for (const mode of ['at once', 'restarted', 'told by a third device'] as const) {
      const [a, b0, c] = devs(ca, cb, 3);
      let b = b0;
      change(a, note(9, 'Staré okno'));
      settle(a, b, c);
      change(b, note(9, NEW));
      change(a, step);
      let soon: string[] = [];
      let now = true;
      if (mode === 'told by a third device') {
        send(b, c);
        read(c);
        settle(a, c);
        clock += 30_000;
        settle(a, c);
        soon = where(read(a), NEW);
        // (No sooner and no later than the two of them are to look again by themselves, #703.)
        const due = Math.min(...[a, c].map((d) => d.e.concurrent!.paras.nextLook()));
        eq(`clients ${ca}/${cb}: a new text of a footnote × ${how}: the two look again within a minute`, due - clock > 0 && due - clock <= 31_000, true);
        clock += 31_000;
        settle(a, c);
      } else if (mode === 'restarted') {
        send(a, b);
        b = dev(b.e.doc.clientID + 10, b.rows);
        Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(b0.e.doc), REMOTE_ORIGIN);
        read(b);
      }
      settle(a, b, c);
      now = where(read(a), NEW).length === 1 && a.e.doc.getMap('fnt').size === 0;
      clock += 61_000;
      settle(a, b, c);
      eq(`clients ${ca}/${cb}: a new text of a footnote × ${how}, ${mode}`, [now, soon, where(read(a), NEW), where(read(b), NEW), where(read(a), 'Staré okno'), all(a) === all(b) && all(a) === all(c)], [true, [], ['list footnote'], ['list footnote'], [], true]);
      // Closed by the user, it never comes back.
      change(a, (p) => void (p.mergeConflicts = p.mergeConflicts!.map((x) => ({ ...x, state: 'resolved' as const }))));
      settle(a, b, c);
      clock += 61_000;
      settle(a, b, c);
      eq('… resolved, not told again', [where(read(a), NEW), where(read(b), NEW)], [[], []]);
    }
  }
  // The same footnote deleted and its old text: nothing to tell.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, NEW));
    settle(a, b);
    change(b, type('Jde k oknu a zpět.'));
    change(a, without);
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    eq(`clients ${ca}/${cb}: a footnote deleted by one who knew it: nothing told`, [where(read(a), NEW), open(read(a)).length, blk(read(a)).text], [[], 0, 'Jde k oknu a zpět.']);
  }
  // Two footnotes of two people, a third one writes over and deletes.
  for (const mode of ['at once', 'one by one'] as const) {
    const [a, b, c] = devs(ca, cb, 3);
    a.out.length = 0;
    change(b, note(9, NEW));
    change(c, note(2, 'Druhé okno', 'f2'));
    change(a, type('Usne.'));
    if (mode === 'one by one') settle(a, b, c);
    const [x] = [read(a)];
    const seen = mode === 'one by one' ? [where(x, NEW), where(x, 'Druhé okno')] : [['script a2'], ['script a2']];
    if (mode === 'at once') change(a, drop);
    else {
      // (Read and then deleted with the paragraph: meant.)
      change(a, stash);
    }
    settle(a, b, c);
    clock += 61_000;
    settle(a, b, c);
    const p = read(a);
    const to = mode === 'at once' ? 'list footnote' : 'stash a2';
    eq(`clients ${ca}/${cb}: two footnotes, written over and gone, ${mode}`, [seen, where(p, NEW), where(p, 'Druhé okno'), all(a) === all(b) && all(a) === all(c)], [[['script a2'], ['script a2']], [to], [to], true]);
  }
  // Both write a new text of the same footnote of a stash paragraph / of an alternate: one there, the other one in the list.
  for (const col of ['the stash', 'an alternate'] as const) {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    change(a, col === 'the stash' ? stash : next);
    settle(a, b);
    const spans = (p: Project) => (col === 'the stash' ? p.stash!.paras[0].fm! : p.alts!.find((x) => x.fm?.length)!.fm!);
    change(a, (p) => void (spans(p)[0].n = { id: 'f1', text: 'Okno A' }));
    change(b, (p) => void (spans(p)[0].n = { id: 'f1', text: 'Okno B' }));
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    const p = read(a);
    const at = [where(p, 'Okno A').concat(open(p).filter((x) => x.kept === 'Okno A').map(() => 'kept')), where(p, 'Okno B').concat(open(p).filter((x) => x.kept === 'Okno B').map(() => 'kept'))].map((l) => l.sort().join()).sort();
    eq(`clients ${ca}/${cb}: two new texts of a footnote in ${col}`, [at, all(a) === all(b)], [['list footnote', col === 'the stash' ? 'kept,stash a2' : 'alternate a2,kept'].sort(), true]);
  }
  // One formats the stash paragraph, the other one puts a footnote into it: both stay.
  {
    const [a, b] = devs(ca, cb);
    change(a, stash);
    settle(a, b);
    change(a, (p) => void (p.stash!.paras[0].fm = [{ s: 0, e: 3, k: 'bold' }]));
    change(b, (p) => void (p.stash!.paras[0].fm = [{ s: 9, e: 10, k: 'footnote', n: { id: 'f1', text: NEW } }]));
    settle(a, b);
    eq(`clients ${ca}/${cb}: bold and a footnote in the stash at once`, [read(a).stash!.paras[0].fm!.map((m) => m.k).sort(), open(read(a)).length, all(a) === all(b)], [['bold', 'footnote'], 0, true]);
  }
}
// Come to the one who deletes, not read by them yet.
for (const [ca, cb] of [[1, 2], [2, 1]] as const) {
  const steps: [string, Step, string, string][] = [
    ['the footnote deleted', without, 'list footnote', 'script a2'],
    ['its word deleted', type('Jde.'), 'list footnote', 'script a2'],
    ['written over', type('Zazpívá.'), 'list footnote', 'script a2'],
    ['deleted', drop, 'list footnote', 'list footnote'],
    ['an alternate taken in', next, 'alternate a2', 'alternate a2'],
  ];
  for (const [how, step, text, fresh] of steps) for (const isNew of [false, true]) {
    const [a, b] = devs(ca, cb);
    if (!isNew) change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    change(a, step, () => send(b, a));
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    const p = read(a);
    eq(`clients ${ca}/${cb}: ${isNew ? 'a footnote' : 'a new text of a footnote'} come, not read yet × ${how}`, [where(p, NEW), where(p, 'Staré okno'), all(a) === all(b)], [[isNew ? fresh : text], [], true]);
  }
  // The other way round: a new text of a footnote whose deletion has come, not read yet.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(a, without);
    change(b, note(9, NEW), () => send(a, b));
    settle(a, b);
    eq(`clients ${ca}/${cb}: a new text of a footnote whose deletion was not read yet`, [where(read(a), NEW), all(a) === all(b)], [['list footnote'], true]);
  }
  // Where in the text: by the character it was shown at when its own was deleted.
  const pos = (p: Project) => [...(p.textMarks ?? []).filter((m) => m.note).map((m) => `${blk(p, m.blockId).text.slice(0, m.end)}|`), ...(p.stash?.paras ?? []).flatMap((x) => (x.fm ?? []).map((m) => `${x.text.slice(0, m.e)}|`))];
  for (const [how, edit, step, text] of [
    ['put into the stash', note(9, NEW), stash, 'Jde|'],
    ['joined', note(9, NEW), join, 'Petr vstane z postele. Jde|'],
    ['put into the stash, by a word of its writer', (p) => (type('Jde pomalu k oknu.')(p), note(16, NEW)(p)), stash, 'Jdepomalu|'],
    ['joined, by a word of its writer', (p) => (type('Jde pomalu k oknu.')(p), note(16, NEW)(p)), join, 'Petr vstane z postele. Jdepomalu|'],
  ] as [string, Step, Step, string][]) {
    const [a, b] = devs(ca, cb);
    a.out.length = 0;
    change(b, edit);
    change(a, type('Jde.'));
    change(a, step);
    for (const u of a.out) {
      Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      read(b);
    }
    settle(a, b);
    eq(`clients ${ca}/${cb}: its place, ${how}`, [pos(read(a)), all(a) === all(b)], [[text], true]);
  }
  {
    const [a, b] = devs(ca, cb);
    a.out.length = 0;
    change(b, note(9, NEW));
    for (const f of [type('Usne.'), next, next]) change(a, f);
    for (const u of a.out) Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
    settle(a, b);
    eq(`clients ${ca}/${cb}: written over, two alternates taken in: at the first one it was shown in`, read(a).alts!.filter((x) => x.fm?.length).map((x) => x.text), ['Usne.']);
  }
  // Shown in the text taken in over the one it was put into, that one deleted by who does not know it.
  {
    const [a, b] = devs(ca, cb);
    change(b, note(9, NEW));
    change(a, type('Usne.'));
    change(a, next);
    send(a, b);
    const seen = where(read(b), NEW);
    change(a, drop);
    send(a, b);
    read(b);
    settle(a, b);
    eq(`clients ${ca}/${cb}: shown at another text, that one deleted`, [seen, where(read(a), NEW), all(a) === all(b)], [['script a2'], ['list footnote'], true]);
  }
  // Put into an alternate taken in by both; one hears of it together with the move of the third one, its writer is away.
  {
    const [a, b, c] = devs(ca, cb, 3);
    change(b, next);
    send(b, c);
    read(c);
    change(b, note(8, NEW));
    change(a, down);
    send(b, c);
    send(a, c);
    settle(a, c);
    const p = read(a);
    eq(`clients ${ca}/${cb}: in an alternate, moved, its writer away`, [blk(p).text, where(p, NEW)], ['Usne v křesle.', ['script a2']]);
    settle(a, b, c);
    eq('… and back', [where(read(a), NEW).length, all(a) === all(b) && all(a) === all(c)], [1, true]);
  }
  // Two alternates taken in before a read: it belongs to the text it was put into.
  {
    const [a, b] = devs(ca, cb);
    a.out.length = 0;
    change(b, note(9, NEW));
    change(a, next);
    change(a, next);
    for (const u of a.out) Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
    settle(a, b);
    eq(`clients ${ca}/${cb}: two alternates taken in: at its own text`, read(a).alts!.filter((x) => x.fm?.length).map((x) => x.text), [T]);
  }
  // Put into an alternate just taken in, its word deleted by a third one, the paragraph moved by one who knows none of it:
  // taken in there by its writer – or by the third one at the same time, then the writer's is an alternate again.
  for (const together of [true, false]) {
    const [a, b, c] = devs(ca, cb, 3);
    change(b, next);
    send(b, c);
    read(c);
    change(b, note(8, NEW));
    change(c, type('Usne.'));
    send(c, b);
    read(b);
    change(a, down);
    if (!together) settle(a, b);
    settle(a, b, c);
    const p = read(a);
    const alts = p.alts!.flatMap((x) => (x.fm ?? []).map((m) => `${x.text.slice(0, m.e)}|`));
    eq(`clients ${ca}/${cb}: in an alternate, its word deleted, moved${together ? ', taken in there by two' : ''}`, [where(p, NEW), pos(p), all(a) === all(b) && all(a) === all(c), alts], together ? [['alternate a2'], [], true, ['Usne|']] : [['script a2'], ['Usne|'], true, []]);
  }
  // Shown in the text taken in over the one it was put into, seen there and deleted with it: meant.
  {
    const [a, b] = devs(ca, cb);
    change(b, note(9, NEW));
    change(a, type('Usne.'));
    change(a, next);
    settle(a, b);
    const seen = where(read(a), NEW);
    change(a, drop);
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    eq(`clients ${ca}/${cb}: seen at another text and deleted: nothing told`, [seen, where(read(a), NEW), all(a) === all(b)], [['script a2'], [], true]);
  }
  // A stash paragraph edited by one, put back into the script (come here, not read; or read later) by the other one.
  for (const late of [true, false]) for (const [what, edit] of [['a word', inStash('Jde pomalu k oknu.')], ['a footnote', (p) => void (p.stash!.paras[0].fm = [{ s: 9, e: 10, k: 'footnote', n: { id: 'f1', text: 'pomalu' } }])]] as [string, Step][]) {
    const [a, b] = devs(ca, cb);
    change(a, stash);
    settle(a, b);
    change(b, edit);
    change(a, unstash, late ? () => send(b, a) : undefined);
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    const p = read(a);
    eq(`clients ${ca}/${cb}: put back over ${what}${late ? ' come, not read' : ''}`, [blk(p).text, p.stash?.paras.length ?? 0, open(p).filter((x) => String(x.other).includes('pomalu')).length, all(a) === all(b)], [T, 0, 1, true]);
    // (Another conflict later looks at the records again: it stays.)
    change(a, (x) => void (x.meta.title = 'Dům A'));
    change(b, (x) => void (x.meta.title = 'Byt B'));
    settle(a, b);
    eq('… still told', [open(read(a)).filter((x) => String(x.other).includes('pomalu')).length, open(read(a)).length], [1, 2]);
  }
  // Only made bold there, deleted by the other one: the edit wins, as before (D-199).
  {
    const [a, b] = devs(ca, cb);
    change(a, stash);
    settle(a, b);
    change(b, (p) => void (p.stash!.paras[0].fm = [{ s: 0, e: 3, k: 'bold' }]));
    change(a, (p) => void (p.stash = { items: [], paras: [] } as never));
    settle(a, b);
    const p = read(a);
    eq(`clients ${ca}/${cb}: made bold in the stash, deleted there`, [p.stash?.paras[0]?.fm?.[0].k, open(p).map((x) => x.other), all(a) === all(b)], ['bold', ['(formátování)'], true]);
  }
  // Put back into the script by one, a footnote put into it in the stash by the other one.
  {
    const [a, b] = devs(ca, cb);
    change(a, stash);
    settle(a, b);
    change(b, (p) => void (p.stash!.paras[0].fm = [{ s: 9, e: 10, k: 'footnote', n: { id: 'f1', text: NEW } }]));
    change(a, unstash);
    settle(a, b);
    clock += 61_000;
    settle(a, b);
    const p = read(a);
    eq(`clients ${ca}/${cb}: taken back, a footnote put into it in the stash`, [where(p, NEW), p.blocks.filter((x) => x.id === 'a2').length, p.stash?.paras.length ?? 0, all(a) === all(b)], [['list footnote'], 1, 0, true]);
  }
  // Left from an older version: another device's text is nobody's to tell when the document is only opened.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, NEW));
    settle(a, b);
    a.e.doc.getMap('fngone').set('f1', '1');
    const c = dev(7);
    Y.applyUpdate(c.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
    read(c);
    clock += 61_000;
    read(c);
    eq(`clients ${ca}/${cb}: an old rest: opening writes nothing`, [c.out.length, where(read(c), NEW)], [0, []]);
  }
}
// More at once: what an earlier reading of these rules left out.
const prev: Step = (p) => {
  const v: Version | null = cycleAlt(p, { ...blk(p), fm: groupMarks(p.textMarks).get('a2') }, -1);
  if (!v) return;
  Object.assign(blk(p), { type: v.type, text: v.text });
  const by = groupMarks(p.textMarks);
  by.set('a2', v.fm ?? []);
  p.textMarks = flatMarks(by, p.blocks);
};
for (const [ca, cb, cc] of [[1, 2, 3], [2, 1, 3], [3, 2, 1], [1, 3, 2]] as const) {
  const name = `clients ${ca}/${cb}/${cc}`;
  const same = (...list: Dev[]) => list.every((d) => all(d) === all(list[0]) && JSON.stringify(where(read(d), NEW)) === JSON.stringify(where(read(list[0]), NEW)));
  const rest = (...list: Dev[]) => {
    settle(...list);
    clock += 61_000;
    settle(...list);
  };
  // It came into a paragraph cleared here, where it cannot be shown: whoever then deletes that one has not seen it.
  for (const [how, step] of [['deleted', drop], ['put into the stash', stash]] as [string, Step][]) for (const before of ['read', 'come before it was cleared, not read']) for (const mode of ['at once', 'one by one', 'queued']) {
    const [a, b] = devs(ca, cb);
    a.out.length = 0;
    change(b, note(9, NEW));
    if (before === 'read') {
      change(a, type(''));
      send(b, a);
      read(a);
    } else change(a, type(''), () => send(b, a));
    change(a, step);
    if (mode === 'at once') send(a, b);
    else for (const u of a.out) {
      Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      if (mode === 'one by one') read(b);
    }
    rest(a, b);
    eq(`${name}: ${before} in a cleared paragraph, ${how}, ${mode}`, [where(read(a), NEW), same(a, b)], [['list footnote'], true]);
    // … and taken back: at one place still.
    change(a, (p) => void (p.stash?.paras.length ? unstash(p) : p.blocks.splice(2, 0, { id: 'a2', type: 'action', text: T })));
    rest(a, b);
    eq('… taken back', [where(read(a), NEW).length, same(a, b)], [1, true]);
  }
  // Told, then the paragraph is taken back from the stash: at one place still.
  for (const [how, steps] of AWAY.filter(([x]) => /stash$|there$|already$/.test(x))) for (const [what, , edit] of EDITS.filter((x) => !x[1])) {
    const [a, b] = devs(ca, cb);
    change(b, edit);
    for (const f of steps) change(a, f);
    rest(a, b);
    const told = where(read(a), NEW);
    if (!read(a).stash?.paras.length) continue;
    change(a, unstash);
    rest(a, b);
    eq(`${name}: ${what} × ${how}, taken back`, [told.length, where(read(a), NEW).length, same(a, b)], [1, 1, true]);
  }
  // Put into the old text over a switch not read here, that text thrown away too.
  for (const old of [false, true]) {
    const [a, c] = devs(ca, cb);
    if (old) change(a, note(9, 'Staré okno'));
    settle(a, c);
    change(c, next);
    change(c, (p) => void (p.alts = p.alts!.filter((x) => x.text !== T)));
    change(a, note(9, NEW), () => send(c, a));
    rest(a, c);
    eq(`${name}: ${old ? 'a new text' : 'a footnote'} over a switch, its text thrown away`, [where(read(a), NEW), where(read(a), 'Staré okno'), same(a, c)], [['list footnote'], [], true]);
  }
  // Shown at the alternate taken in, given a place there by an edit elsewhere before its writer comes back.
  for (const [how, steps] of [['an alternate', [next]], ['two alternates', [next, prev]]] as [string, Step[]][]) for (const mode of ['at once', 'one by one', 'restarted']) {
    const [a, b0, c] = devs(ca, cb, cc);
    let b = b0;
    change(b, note(9, NEW));
    c.out.length = 0;
    change(c, steps[0]);
    send(b, c);
    read(c);
    change(c, (p) => void (blk(p, 'a4').text = 'Zazvoní zvonek.'));
    for (const f of steps.slice(1)) change(c, f);
    for (const u of c.out) {
      Y.applyUpdate(b.e.doc, u, REMOTE_ORIGIN);
      if (mode !== 'at once') read(b);
      if (mode !== 'restarted') continue;
      const n = dev(b.e.doc.clientID + 10, b.rows);
      Y.applyUpdate(n.e.doc, Y.encodeStateAsUpdate(b.e.doc), REMOTE_ORIGIN);
      read(n);
      b = n;
    }
    rest(a, b, c);
    eq(`${name}: given a place at ${how}, ${mode}`, [where(read(a), NEW).length, same(a, b, c)], [1, true]);
  }
  // Told, then in the script again: taken back by the one who deleted, or moved by a third one at the same time.
  for (const old of [true, false]) {
    const [a, b] = devs(ca, cb);
    if (old) change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    const had = clone(read(a));
    change(a, drop, () => send(b, a));
    const told = where(read(a), NEW);
    const back: Step = (p) => {
      p.blocks = clone(had.blocks);
      p.textMarks = clone(had.textMarks ?? []);
    };
    change(a, back);
    rest(a, b);
    const once = where(read(a), NEW).length;
    change(b, note(9, 'Okno 2'));
    change(a, drop, () => send(b, a));
    rest(a, b);
    eq(`${name}: ${old ? 'a new text' : 'a footnote'} not read, deleted, taken back`, [told, once, where(read(a), 'Okno 2').length, same(a, b)], [['list footnote'], 1, 1, true]);
  }
  for (const knew of [true, false]) for (const step of [down, stash, next]) {
    const [a, b, c] = devs(ca, cb, cc);
    change(b, note(9, NEW));
    if (knew) {
      send(b, c);
      read(c);
    }
    change(c, step);
    change(a, drop, () => send(b, a));
    rest(a, b, c);
    eq(`${name}: deleted unread, taken elsewhere by one who ${knew ? 'knew' : 'did not know'} it, ${step === down ? 'moved' : step === stash ? 'stash' : 'alternate'}`, [where(read(a), NEW).length, same(a, b, c)], [1, true]);
  }
  // Told from the stash paragraph taken back, its writer goes on without knowing.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    change(a, stash);
    settle(a, b);
    const edit = (text: string): Step => (p) => void (p.stash!.paras[0].fm![0].n = { id: 'f1', text });
    change(b, edit('Okno B'));
    change(a, unstash);
    send(b, a);
    read(a);
    change(b, edit(NEW));
    rest(a, b);
    eq(`${name}: told from the stash, edited on`, [where(read(a), 'Okno B'), where(read(a), NEW), same(a, b)], [[], ['list footnote'], true]);
  }
  // Saved as an alternate too by its writer (that copy is the writer's own to throw away), the paragraph deleted by one who did not read it.
  const save: Step = (p) => {
    const fm = groupMarks(p.textMarks).get('a2');
    p.alts!.push({ id: 'y', b: 'a2', type: 'action', text: blk(p).text, at: 7, o: 9, ...(fm ? { fm: spansRecord(fm, blk(p).text.length) } : {}) } as Alt);
  };
  {
    const [a, b] = devs(ca, cb);
    change(b, note(9, NEW));
    change(b, save);
    change(a, drop, () => send(b, a));
    read(a);
    read(a);
    change(b, (p) => void (p.alts = p.alts!.filter((x) => x.id !== 'y')));
    rest(a, b);
    eq(`${name}: saved as an alternate, deleted unread, the saved one thrown away`, [where(read(a), NEW), same(a, b)], [['list footnote'], true]);
  }
  // … a new text of it, saved too, the paragraph put away by the other one at the same time.
  for (const [how, step, at] of [['put into the stash', stash, 'stash a2'], ['an alternate taken in', next, '']] as [string, Step, string][]) {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    change(b, save);
    change(a, step);
    rest(a, b);
    eq(`${name}: a new text saved as an alternate too, ${how}`, [where(read(a), NEW).sort(), where(read(a), 'Staré okno'), same(a, b)], [['alternate a2', at].filter(Boolean).sort(), [], true]); // (the same alternate twice is shown once)
  }
  // A word and a new text told, both back with the paragraph while their writer is away.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    const had = clone(read(a));
    change(b, (p) => (type('Jde pomalu k oknu.')(p), note(16, NEW)(p)));
    change(a, drop);
    settle(a, b);
    const told = open(read(a)).length;
    change(a, (p) => {
      p.blocks = clone(had.blocks);
      p.textMarks = clone(had.textMarks);
    });
    settle(a);
    clock += 61_000;
    settle(a);
    rest(a, b);
    const p = read(a);
    eq(`${name}: a word and a new text told, taken back`, [told, blk(p).text, where(p, NEW), open(p).length, same(a, b)], [2, 'Jde pomalu k oknu.', ['script a2'], 0, true]);
  }
  // Deleted, taken back and deleted again before anything is read: told once.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    const p = read(a);
    const push = (blocks: Project['blocks'], marks: Project['textMarks']) => a.e.pushBlocks(blocks, groupMarks(marks ?? []), () => p.alts);
    send(b, a);
    const less = p.blocks.filter((x) => x.id !== 'a2');
    push(less, []);
    push(p.blocks, p.textMarks);
    push(less, []);
    rest(a, b);
    eq(`${name}: deleted, taken back, deleted without a read`, [where(read(a), NEW), same(a, b)], [['list footnote'], true]);
  }
  // … and its record withdrawn by the other one, who saw it back.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    const p = read(a);
    const push = (blocks: Project['blocks'], marks: Project['textMarks']) => a.e.pushBlocks(blocks, groupMarks(marks ?? []), () => p.alts);
    send(b, a);
    const less = p.blocks.filter((x) => x.id !== 'a2');
    push(less, []);
    push(p.blocks, p.textMarks);
    send(a, b);
    const back = where(read(b), NEW);
    push(less, []);
    rest(a, b);
    eq(`${name}: … its record withdrawn meanwhile`, [back, where(read(a), NEW), same(a, b)], [['script a2'], ['list footnote'], true]);
  }
  // Told with a word, put into an alternate by a third one: withdrawn once, nothing goes round.
  {
    const [a, b, c] = devs(ca, cb, cc);
    change(b, (p) => (type('Jde pomalu k oknu.')(p), note(6, NEW)(p)));
    send(b, c);
    read(c);
    change(c, next);
    change(a, drop);
    rest(a, b);
    const told = where(read(a), NEW);
    rest(a, b, c);
    const size = () => [a.e.doc.getMap('cgone').size, open(read(a)).length];
    const was = size();
    for (let i = 0; i < 4; i++) {
      change(a, (p) => void (blk(p, 'a4').text += '!'));
      rest(a, b, c);
    }
    eq(`${name}: told, in an alternate of a third one`, [told, where(read(a), NEW), JSON.stringify(size()) === JSON.stringify(was), same(a, b, c)], [['list footnote'], ['alternate a2'], true, true]);
  }
  // Told by a third device with an older text; its writer comes with a newer one.
  {
    const [a, b, c] = devs(ca, cb, cc);
    change(b, note(9, 'První okno'));
    send(b, c);
    read(c);
    change(b, note(9, NEW));
    change(a, drop);
    rest(a, c);
    const soon = where(read(a), 'První okno');
    rest(a, b, c);
    eq(`${name}: told with an older text`, [soon, where(read(a), NEW), where(read(a), 'První okno'), same(a, b, c)], [['list footnote'], ['list footnote'], [], true]);
  }
  // Deleted over an unread text twice, taken back in between.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, 'První okno'));
    change(a, without, () => send(b, a));
    settle(a, b);
    change(a, note(9, 'Staré okno'));
    settle(a, b);
    change(b, note(9, NEW));
    change(a, without, () => send(b, a));
    rest(a, b);
    eq(`${name}: deleted over an unread text twice`, [where(read(a), 'První okno'), where(read(a), NEW), same(a, b)], [['list footnote'], ['list footnote'], true]);
  }
  // A collaborator took in the alternate with the footnote, not read here; another one taken in here.
  for (const [x, y] of [[prev, next], [next, prev]]) {
    const [a, b] = devs(ca, cb);
    change(a, (p) => void p.alts!.forEach((v, i) => (v.fm = [{ s: 3, e: 4, k: 'footnote', n: { id: `f${i}`, text: i === (x === prev ? 1 : 0) ? NEW : 'Jiná' } }])));
    settle(a, b);
    change(b, x);
    change(a, y, () => send(b, a));
    rest(a, b);
    eq(`${name}: another alternate taken in over the one with it`, [where(read(a), NEW), where(read(a), 'Jiná'), same(a, b)], [['alternate a2'], ['script a2'], true]);
  }
  // Two people take in two alternates at once, the third one's footnote is in the text both put away.
  for (const [x, y] of [[prev, next], [next, prev]]) for (const mode of ['at once', 'one by one']) {
    const [a, b, c] = devs(ca, cb, cc);
    change(b, note(9, NEW));
    change(a, x);
    change(c, y);
    send(a, b);
    if (mode === 'one by one') read(b);
    send(c, b);
    rest(a, b, c);
    eq(`${name}: two alternates taken in at once, ${mode}`, [where(read(a), NEW), read(a).alts!.filter((v) => v.fm?.length).map((v) => v.text), same(a, b, c)], [['alternate a2'], [T], true]);
  }
  // Written on over a switch not read here, which took a footnote not read either into the alternate.
  for (const [how, step, to] of [['written on', type('Jde k oknu hned.'), 'alternate a2'], ['its word deleted', type('Jde k.'), 'alternate a2'], ['formatted', (p) => void (p.textMarks = [...(p.textMarks ?? []), { blockId: 'a2', start: 0, end: 3, kind: 'bold' }]), 'alternate a2']] as [string, Step, string][]) for (const old of [false, true]) {
    const [a, b, c] = devs(ca, cb, cc);
    if (old) change(b, note(9, 'Staré okno'));
    settle(a, b, c);
    change(b, note(9, NEW));
    change(c, next, () => send(b, c));
    change(a, step, () => {
      send(b, a);
      send(c, a);
    });
    rest(a, b, c);
    eq(`${name}: ${old ? 'a new text' : 'a footnote'} in the alternate ${how} over the switch`, [where(read(a), NEW).length, where(read(a), NEW)[0] === to || how === 'its word deleted', where(read(a), 'Staré okno'), same(a, b, c)], [1, true, [], true]);
  }
  // A footnote known here deleted, or its text written here too, over a switch not read.
  for (const [how, step, at] of [['deleted', without, []], ['its text written too', note(9, 'Okno A'), ['alternate a2']]] as [string, Step, string[]][]) {
    const [a, b, c] = devs(ca, cb, cc);
    change(a, note(9, 'Staré okno'));
    settle(a, b, c);
    if (at.length) change(b, note(9, NEW));
    change(c, next, () => send(b, c));
    change(a, step, () => {
      send(b, a);
      send(c, a);
    });
    rest(a, b, c);
    eq(`${name}: a footnote ${how} over a switch`, [where(read(a), 'Okno A'), where(read(a), NEW), where(read(a), 'Staré okno'), same(a, b, c)], [at, at.length ? ['list footnote'] : [], [], true]);
  }
  // The text put away was saved as an alternate before.
  {
    const [a, b] = devs(ca, cb);
    change(a, (p) => void p.alts!.push({ id: 'v2', b: 'a2', type: 'action', text: T, at: 6, o: 2 } as Alt));
    settle(a, b);
    change(b, note(9, NEW));
    change(a, (p) => {
      const v = p.alts!.find((x) => x.id === 'v0')!;
      p.alts = p.alts!.filter((x) => x !== v);
      blk(p).text = v.text;
      p.textMarks = [];
    }, () => send(b, a));
    rest(a, b);
    eq(`${name}: an alternate taken in, its text saved before, a footnote not read`, [where(read(a), NEW).length, same(a, b)], [1, true]);
  }
  // One edited in the stash and put back with that very text, deleted and put back before: it stands in the script.
  {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    change(a, without);
    change(a, note(9, 'Staré okno'));
    change(a, stash);
    settle(a, b);
    const edit: Step = (p) => void (p.stash!.paras[0].fm![0].n = { id: 'f1', text: NEW });
    change(b, edit);
    change(a, (p) => (edit(p), unstash(p)));
    rest(a, b);
    eq(`${name}: the same new text in the stash and in the script`, [where(read(a), NEW), same(a, b)], [['script a2'], true]);
  }
  // One edits a footnote in the stash again without knowing of the conflict: one record, of the last text.
  for (const col of ['the stash', 'an alternate']) {
    const [a, b] = devs(ca, cb);
    change(a, note(9, 'Staré okno'));
    change(a, col === 'the stash' ? stash : next);
    settle(a, b);
    const edit = (text: string): Step => (p) => void ((col === 'the stash' ? p.stash!.paras[0] : p.alts!.find((x) => x.fm?.length)!).fm![0].n = { id: 'f1', text });
    change(b, edit('Okno B'));
    change(a, edit('Okno A'));
    send(a, b);
    read(b);
    change(a, edit(NEW));
    rest(a, b);
    const p = read(a);
    eq(`${name}: a footnote in ${col} edited on`, [open(p).length, open(p).map((x) => [x.kept, x.other].sort()), same(a, b)], [1, [['Okno B', NEW].sort()], true]);
  }
}
{
  const rec = (kept: string) => JSON.parse(conflictRecord({ kind: 'value', place: { col: 'footnote', item: 'f1', field: 'text' }, kept, other: NEW }, '2026-01-05T08:00:00Z')[1]) as { kind: string; other: string };
  eq('a footnote the version kept has not is told as deleted', [rec('').kind, rec('').other, rec('A').kind], ['deleted', NEW, 'value']);
}
for (const [k, n] of bad) console.log(`     ${n}× ${k}`);
console.log(`${checks} checks`);
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
