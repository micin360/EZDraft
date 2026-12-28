// A breakdown mark deleted by one while its text is moved to another paragraph by the other (#782, left from #790): the
// move does not bring it back. An edit of the mark itself does, and so does the deletion taken back.
import './dom-setup';
import * as Y from 'yjs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

class Device {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  constructor(client: number) {
    this.e.doc.clientID = client;
    watchOverwrites(this.e, [REMOTE_ORIGIN]);
  }
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  /** As a session does it: what came goes in, the project's own edits out, then the read. */
  take(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
    this.push();
    this.read();
  }
  read() {
    const next = this.e.read(this.p);
    for (const k of ['blocks', 'bible', 'mergeConflicts'] as const) (this.p as unknown as Record<string, unknown>)[k] = next[k];
  }
  get marks() {
    return (this.p.bible.marks ?? []).map((m) => `${m.id} ${m.blockId} ${m.entityId}`);
  }
  mark(change: Record<string, unknown> | null) {
    const marks = this.p.bible.marks ?? [];
    this.p.bible.marks = change ? marks.map((m) => (m.id === 'm1' ? { ...m, ...change } : m)) : marks.filter((m) => m.id !== 'm1');
    this.push();
  }
}
const MARK = { id: 'm1', blockId: 'a1', start: 0, end: 5, quote: 'lampa', entityId: 'e1' };
const MOVED = { blockId: 'a2', start: 3, end: 8 };
const start = (ids: readonly number[]) => {
  const all = ids.map((id) => new Device(id));
  const p = (all[0].p = newProject([{ id: 'a1', type: 'action', text: 'lampa svítí' }, { id: 'a2', type: 'action', text: 'a lampa' }]));
  p.bible.entities = [{ id: 'e1', kind: 'prop', name: 'lampa' }, { id: 'e2', kind: 'prop', name: 'svítilna' }] as never;
  p.bible.marks = [{ ...MARK }, { ...MARK, id: 'm2', entityId: 'e2' }];
  all[0].e.seed(p);
  const state = Y.encodeStateAsUpdate(all[0].e.doc);
  for (const d of all) {
    if (d !== all[0]) Y.applyUpdate(d.e.doc, state, REMOTE_ORIGIN);
    d.read();
  }
  return all;
};
/** Everybody gets everything, several times (merges written meanwhile too). */
const sync = (all: Device[]) => {
  for (let n = 0; n < 4; n++) for (const from of all) for (const to of all) if (from !== to) to.take(Y.encodeStateAsUpdate(from.e.doc, Y.encodeStateVector(to.e.doc)));
};
const OTHER = 'm2 a1 e2';
const shown = (all: Device[]) => all.map((d) => [d.marks, (d.p.mergeConflicts ?? []).filter((c) => c.state === 'open').length]);
const everywhere = (all: Device[], marks: string[]) => all.map(() => [marks, 0]);

for (const ids of [[1, 2], [2, 1], [1, 2, 3], [3, 1, 2], [2, 3, 1]] as const) {
  const name = `klienti ${ids.join('/')}`;
  const [moves, deletes] = [0, 1];
  {
    const all = start(ids);
    eq(`${name}: both marks are there`, shown(all), everywhere(all, ['m1 a1 e1', OTHER]));
    all[moves].mark(MOVED);
    all[deletes].mark(null);
    sync(all);
    eq(`${name}: deleted while its text is moved: gone everywhere, nothing to decide`, shown(all), everywhere(all, [OTHER]));
    all[moves].mark(MOVED);
    sync(all);
    eq(`${name}: … for good`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // Moved twice, a third device (if any) deletes it too.
    const all = start(ids);
    all[moves].mark(MOVED);
    all[moves].mark({ start: 4, end: 9 });
    for (const d of all.slice(1)) d.mark(null);
    sync(all);
    eq(`${name}: moved twice, deleted by all the others: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // The deletion comes before the move is sent.
    const all = start(ids);
    all[deletes].mark(null);
    all[moves].p.bible.marks = all[moves].p.bible.marks!.map((m) => (m.id === 'm1' ? { ...m, ...MOVED } : m));
    sync(all);
    eq(`${name}: moved, the deletion comes before that is sent: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    const all = start(ids);
    all[moves].mark({ ...MOVED, entityId: 'e2' });
    all[deletes].mark(null);
    sync(all);
    eq(`${name}: given to another entity by one, deleted by the other: the edit stays`, all.map((d) => d.marks), all.map(() => ['m1 a2 e2', OTHER]));
    all[moves].mark({ entityId: 'e1' });
    sync(all);
    eq(`${name}: … and given back to the first one: it stays`, all.map((d) => d.marks), all.map(() => ['m1 a2 e1', OTHER]));
  }
  for (const seen of [false, true]) {
    const all = start(ids);
    all[deletes].mark(null);
    if (seen) sync(all);
    else all[moves].mark(MOVED);
    // (A step back.)
    all[deletes].p.bible.marks = [{ ...MARK }, ...(all[deletes].p.bible.marks ?? [])];
    all[deletes].push();
    sync(all);
    eq(`${name}: deleted and taken back${seen ? '' : ' while its text is moved'}: it is there, the same everywhere`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
    all[moves].mark({ blockId: 'a2', start: 5, end: 10 });
    sync(all);
    eq(`${name}: … moved after that: there`, all.map((d) => d.marks), all.map(() => ['m1 a2 e1', OTHER]));
    all[deletes].mark(null);
    sync(all);
    eq(`${name}: … deleted again: gone`, shown(all), everywhere(all, [OTHER]));
  }
  // Deleted, taken back, then deleted once more while its text is moved: known to the other one, or not yet.
  for (const seen of [true, false]) {
    const all = start(ids);
    const back = () => {
      all[deletes].mark(null);
      all[deletes].p.bible.marks = [{ ...MARK }, ...(all[deletes].p.bible.marks ?? [])];
      all[deletes].push();
    };
    if (seen) {
      back();
      sync(all);
      all[moves].mark(MOVED);
    } else {
      all[moves].mark(MOVED);
      back();
    }
    all[deletes].mark(null);
    sync(all);
    eq(`${name}: taken back${seen ? '' : ', the other one does not know'}, deleted again while its text is moved: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // Deleted by itself, its entity deleted later, both back in one step.
    const all = start(ids);
    const bible = JSON.parse(JSON.stringify(all[deletes].p.bible)) as Project['bible'];
    all[deletes].mark(null);
    sync(all);
    all[deletes].p.bible.entities = all[deletes].p.bible.entities.filter((x) => x.id !== 'e1');
    all[deletes].push();
    sync(all);
    all[deletes].p.bible = bible;
    all[deletes].push();
    sync(all);
    eq(`${name}: deleted, then its entity too, both back in one step: there`, shown(all), everywhere(all, ['m1 a1 e1', OTHER]));
  }
  {
    // Taken back after the other one has got the deletion and before the move of its text comes.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    a.mark(null);
    b.mark(MOVED);
    b.take(Y.encodeStateAsUpdate(a.e.doc, Y.encodeStateVector(b.e.doc)));
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    sync(all);
    eq(`${name}: taken back before the move of its text comes: there`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
  }
  {
    // The same, moved here after it was taken back.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    a.mark(null);
    b.mark(MOVED);
    b.take(Y.encodeStateAsUpdate(a.e.doc, Y.encodeStateVector(b.e.doc)));
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    a.mark({ start: 1, end: 6 });
    sync(all);
    eq(`${name}: taken back and moved before the other move comes: there, nothing told`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size, shown(all).map((x) => x[1])], [all.map(() => 2), 1, all.map(() => 0)]);
    // … deleted on purpose after that.
    b.mark(null);
    sync(all);
    eq(`${name}: … deleted again: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // The same, deleted once more on purpose before the other one's word of it comes.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    const take = () => b.take(Y.encodeStateAsUpdate(a.e.doc, Y.encodeStateVector(b.e.doc)));
    a.mark(null);
    b.mark(MOVED);
    take();
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    take();
    a.mark(null);
    sync(all);
    eq(`${name}: taken back and deleted again before the move of its text comes: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // Taken back by a merge on both devices at once, then deleted on purpose.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    const from = (d: Device) => Y.encodeStateAsUpdate(d.e.doc);
    a.mark(null);
    b.mark(MOVED);
    b.take(from(a));
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    const [ua, ub] = [from(a), from(b)];
    a.take(ub);
    b.take(ua);
    b.mark(null);
    sync(all);
    eq(`${name}: taken back by both devices, deleted again: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // The move comes before its device reads the deletion, and that device deletes it before it reads it was taken back.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    const from = (d: Device) => Y.encodeStateAsUpdate(d.e.doc);
    a.mark(null);
    const gone = from(a);
    b.mark(MOVED);
    const moved = from(b);
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    a.take(moved);
    b.take(gone);
    sync(all);
    eq(`${name}: taken back and merged with the move the other one has just deleted: there`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
    b.mark(null);
    sync(all);
    eq(`${name}: … deleted on purpose: gone`, shown(all), everywhere(all, [OTHER]));
  }
  {
    // … its entity deleted by the other one before it reads that the mark is back, then taken back.
    const all = start(ids);
    const [a, b] = [all[deletes], all[moves]];
    a.mark(null);
    b.mark(MOVED);
    b.take(Y.encodeStateAsUpdate(a.e.doc));
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    const entities = b.p.bible.entities;
    b.p.bible.entities = entities.filter((x) => x.id !== 'e1');
    b.push();
    sync(all);
    b.p.bible.entities = entities;
    b.push();
    sync(all);
    eq(`${name}: taken back while its entity is deleted, the entity taken back too: there`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
  }
  if (ids.length > 2) {
    // Taken back by one, given another entity by the second, moved and deleted by the third: everything read at once.
    const all = start(ids);
    const [a, b, c] = [all[deletes], all[moves], all[2]];
    const from = (d: Device) => Y.encodeStateAsUpdate(d.e.doc);
    a.mark(null);
    b.mark(MOVED);
    b.take(from(a));
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    c.mark({ entityId: 'e2' });
    const states = all.map(from);
    for (const d of all) {
      for (const [n, u] of states.entries()) if (all[n] !== d) Y.applyUpdate(d.e.doc, u, REMOTE_ORIGIN);
      d.push();
      d.read();
    }
    sync(all);
    eq(`${name}: taken back, given another entity by one and moved by another, read at once: there, the same everywhere`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
    // (The same mark made again, not taken over from the one deleted, has nothing in common with it: the other edit is told.)
    eq(`${name}: … the entity given by the other one is there or told`, all.map((d) => (d.marks[0]?.split(' ')[2] === 'e2' ? 'e2' : (d.p.mergeConflicts ?? []).filter((c) => c.state === 'open').map((c) => JSON.stringify([c.kind, c.place, c.kept, c.other])).join())).map((x) => (x.includes('e2') || x.includes('svítilna') ? '' : `lost ${x}`)), all.map(() => ''));
  }
  {
    // Any order: one deletes the mark and takes it back, the others move its text, each state comes to anybody any time.
    const bad: string[] = [];
    for (let seed = 1; seed <= 200; seed++) {
      let s = seed * 7919;
      const rnd = (n: number) => ((s = (s * 1103515245 + 12345) % 2147483648), Math.floor((s / 2147483648) * n));
      const all = start(ids);
      const log: string[] = [];
      const states: Uint8Array[] = [];
      const steps = [2, ...all.slice(1).map(() => 1)]; // (of the one who deletes, of each other one)
      let back = false;
      const who = [all[deletes], ...all.filter((d) => d !== all[deletes])];
      while (steps.some((n) => n)) {
        const i = rnd(who.length);
        const d = who[i];
        const kind = rnd(3);
        if (kind === 0 && steps[i]) {
          steps[i]--;
          if (i) d.mark({ blockId: 'a2', start: 3 + i, end: 8 + i });
          else if (steps[0]) d.mark(null);
          else if (!d.marks.some((m) => m.startsWith('m1'))) {
            d.p.bible.marks = [{ ...MARK }, ...(d.p.bible.marks ?? [])];
            d.push();
            back = true;
          }
          log.push(`${i}!`);
        } else if (kind === 1) {
          states.push(Y.encodeStateAsUpdate(d.e.doc));
          log.push(`${i}>${states.length - 1}`);
        } else if (kind === 2 && states.length) {
          const n = rnd(states.length);
          d.take(states[n]);
          log.push(`${i}<${n}`);
        }
      }
      for (let n = rnd(6); n > 0; n--) {
        const [to, by] = [who[rnd(who.length)], who[rnd(who.length)]];
        if (to !== by) to.take(Y.encodeStateAsUpdate(by.e.doc));
      }
      sync(all);
      // (Moved by two at once and come back by itself before its device knew all of it: there was nothing to take back.)
      const there = all.every((d) => d.marks.length === (back ? 2 : all[0].marks.length)) && new Set(all.map((d) => d.marks.join())).size === 1;
      who[rnd(who.length)].mark(null);
      sync(all);
      const gone = all.every((d) => d.marks.join() === OTHER);
      if (!there || !gone) bad.push(`${seed} ${there ? 'not deleted' : 'lost or different'}: ${log.join(' ')}`);
    }
    eq(`${name}: any order: taken back = there, the same everywhere; deleted on purpose = gone`, [bad.length, ...bad.slice(0, 3)], [0]);
  }
  if (ids.length > 2) {
    // Taken back while two others, who know only of the deletion, have moved its text: their words of it come one by one.
    const all = start(ids);
    const [a, b, c] = [all[deletes], all[moves], all[2]];
    const from = (d: Device) => Y.encodeStateAsUpdate(d.e.doc);
    a.mark(null);
    const gone = from(a);
    b.mark(MOVED);
    c.mark({ blockId: 'a2', start: 5, end: 10 });
    a.p.bible.marks = [{ ...MARK }, ...(a.p.bible.marks ?? [])];
    a.push();
    b.take(gone);
    c.take(gone);
    a.take(from(b));
    a.take(from(c));
    sync(all);
    eq(`${name}: taken back while two others moved its text: there`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
  }
  {
    // Its entity deleted (the mark goes with it) while the other one renames it: the edit wins, the mark comes back too.
    const all = start(ids);
    all[deletes].p.bible.entities = all[deletes].p.bible.entities.filter((x) => x.id !== 'e1');
    all[deletes].mark(null);
    all[moves].p.bible.entities.find((x) => x.id === 'e1')!.name = 'stará lampa';
    all[moves].push();
    sync(all);
    eq(`${name}: gone with its entity, renamed by the other one: both are there`, all.map((d) => [d.p.bible.entities.length, d.marks.length]), all.map(() => [2, 2]));
  }
  {
    // Its entity deleted (the mark goes with it) and taken back.
    const all = start(ids);
    const bible = JSON.parse(JSON.stringify(all[deletes].p.bible)) as Project['bible'];
    all[deletes].p.bible.entities = all[deletes].p.bible.entities.filter((x) => x.id !== 'e1');
    all[deletes].mark(null);
    all[moves].mark(MOVED);
    all[deletes].p.bible = bible;
    all[deletes].push();
    sync(all);
    eq(`${name}: gone with its entity, taken back, moved meanwhile: there`, [all.map((d) => d.marks.length), new Set(all.map((d) => d.marks.join())).size], [all.map(() => 2), 1]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
