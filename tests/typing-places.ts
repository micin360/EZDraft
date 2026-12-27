// Several people writing at different places of one text (#695, D-248): two and three devices (real engines, D-198),
// letter by letter, every message with a delay of its own (0.5 to 26 s, the order of the server kept), a window that
// stops for a few seconds now and then. The ordinary merge has all of it: at the end the text has what every one of
// them wrote, exactly – a word changed and put back, one taken out and letters taken back too – with no record, no
// notice and no marker. The clock is the test's own: nothing waits.
// Run by `typing-places-dom-test.ts` (two people) and `typing-places3-dom-test.ts` (three).
import './dom-setup';
import * as Y from 'yjs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { applySharedConflicts, dropReplaced, findMarkers, placeValue } = await import('../src/conflicts');
const { movedCaret } = await import('../src/livefield');
const { WRITING_MS } = await import('../src/writingplace');
const { applySharedBoard } = await import('../src/story');
const { newShot } = await import('../src/shots');
const { newNote } = await import('../src/research');
const { SamePlace } = await import('../src/sameplace');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type ConflictPlace = import('../src/types').ConflictPlace;

let fails = 0;
export const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const BASE = 'Kavárna má dva vchody. Do sálu se chodí dvorem. Vzadu stojí staré piano a u okna spí kocour.';
const WORDS = ['schody', 'sklep', 'okno', 'lampa', 'zrcadlo', 'věšák', 'závěs', 'klavír', 'dveře', 'pult', 'kasa', 'hodiny', 'obraz', 'koberec', 'světlo', 'police'];
interface Field {
  name: string;
  place: ConflictPlace;
  of(p: Project): Record<string, unknown>;
}
const rec = (x: unknown) => x as Record<string, unknown>;
const FIELDS: Field[] = [
  { name: 'Rešerše', place: { col: 'rnote', item: 'n1', field: 'text' }, of: (p) => rec(p.research?.notes[0] ?? {}) },
  { name: 'Záběry', place: { col: 'shots', item: 'z1', field: 'description' }, of: (p) => rec(p.shots?.[0] ?? {}) },
  { name: 'synopse scény', place: { col: 'blocks', item: 's1', field: 'synopsis' }, of: (p) => rec(p.blocks[0] ?? {}) },
  { name: 'název projektu', place: { col: 'f', item: 'meta', field: 'title' }, of: (p) => rec(p.meta) },
];
/** What the app does itself: the pause before an edit is sent (controller.ts). */
const PUSH_MS = 150;

class Clock {
  now = 0;
  private list: { t: number; n: number; f: () => void }[] = [];
  private n = 0;
  at(ms: number, f: () => void): () => void {
    const x = { t: this.now + ms, n: this.n++, f };
    let i = this.list.length;
    while (i > 0 && this.list[i - 1].t > x.t) i--;
    this.list.splice(i, 0, x);
    return () => void (this.list = this.list.filter((y) => y !== x));
  }
  run() {
    const from = performance.now();
    for (let k = 0; this.list.length; k++) {
      if (k > 20_000 || performance.now() - from > 8_000) throw new Error(`the devices never settle (${k} steps, ${Math.round(this.now)} ms)`);
      const x = this.list.shift()!;
      this.now = x.t;
      x.f();
    }
  }
}

class Device {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  others: Device[] = [];
  caret = 0;
  told: string[] = [];
  markers = 0;
  field = FIELDS[0];
  private writing: { place: ConflictPlace; at: number; since: number; value?: string } | null = null;
  private readonly watch: ReturnType<typeof watchOverwrites>;
  private readonly together: InstanceType<typeof SamePlace>;
  private cancel = () => {};
  /** The window stopped: what is to happen in it once it goes on. */
  private stopped: (() => void)[] | null = null;
  /** When its last message gets to the server, and the last one from there here. */
  private sent = 0;
  private last = 0;
  private out: Uint8Array[] = [];
  private sending = false;

  constructor(private clock: Clock, client: number, delay: () => number, private joins: boolean) {
    this.e.doc.clientID = client;
    this.watch = watchOverwrites(this.e, [REMOTE_ORIGIN], undefined, { writing: () => (this.writing && clock.now - this.writing.at < WRITING_MS ? this.writing : undefined) });
    this.together = new SamePlace({
      project: () => this.p,
      changed: () => this.changed(),
      say: (text) => void this.told.push(text),
      now: () => clock.now,
      later: (f, ms) => clock.at(ms, () => this.does(f)),
    });
    this.e.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin === REMOTE_ORIGIN) return;
      this.out.push(u);
      if (!this.sending) this.send(delay);
    });
  }
  /** What waits goes out as one message once the one before it is there (`joins`), as the app sends it. */
  private send(delay: () => number) {
    const u = this.out.length === 1 ? this.out[0] : Y.mergeUpdates(this.out);
    this.out = [];
    this.sent = Math.max(this.sent, this.clock.now + delay() / 2);
    this.sending = this.joins;
    this.clock.at(this.sent - this.clock.now, () => {
      // (On the server: from there everybody gets all the messages in the one order it has them.)
      for (const d of this.others) {
        d.last = Math.max(d.last, this.clock.now + delay() / 2);
        this.clock.at(d.last - this.clock.now, () => d.does(() => d.receive(u)));
      }
      this.sending = false;
      if (this.out.length) this.send(delay);
    });
  }
  /** `f` in this window – later when it does nothing just now. */
  does(f: () => void) {
    if (this.stopped) this.stopped.push(f);
    else f();
  }
  stop(ms: number) {
    if (this.stopped) return;
    this.stopped = [];
    this.clock.at(ms, () => {
      const list = this.stopped!;
      this.stopped = null;
      for (const f of list) f();
    });
  }
  get text() {
    return (this.field.of(this.p)[this.field.place.field] as string | undefined) ?? '';
  }
  /** A letter („<" = the one before the caret taken back). */
  key(ch: string) {
    const w = this.writing;
    this.writing = { place: this.field.place, at: this.clock.now, since: w && this.clock.now - w.at < WRITING_MS ? w.since : this.clock.now };
    this.steps++;
    const was = this.text;
    const del = ch === '<' ? 1 : 0;
    this.field.of(this.p)[this.field.place.field] = was.slice(0, this.caret - del) + (del ? '' : ch) + was.slice(this.caret);
    this.caret += del ? -1 : 1;
    this.writing.value = this.text;
    this.together.typed(this.field.place, this.text, was);
    this.changed();
  }
  changed() {
    this.cancel();
    this.cancel = this.clock.at(PUSH_MS, () => this.does(() => this.push()));
  }
  // TEMP
  num = 0;
  steps = 0;
  states: string[] = [];
  check: (d: Device, what: string) => void = () => {};
  dbg() {
    return (this.e as unknown as { dbg: { closure(x: string[]): { set: Set<string> }; from(x: string): string[] | null; tip(p: ConflictPlace): string; base(p: ConflictPlace, a: string[], b: string): unknown; text(p: ConflictPlace, id: string): string } }).dbg;
  }
  push() {
    this.push0();
    this.check(this, 'push');
  }
  push0() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
    dropReplaced?.(this.p, this.watch.replaced());
  }
  receive(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
    this.push();
    this.read();
    this.check(this, 'read');
  }
  read() {
    const next = this.e.read(this.p);
    this.together.before();
    const was = this.text;
    for (const k of ['blocks', 'meta', 'research', 'shots'] as const) (this.p as unknown as Record<string, unknown>)[k] = next[k];
    applySharedBoard(this.p.beatBoard, next.beatBoard);
    applySharedConflicts(this.p, next);
    this.together.look();
    this.caret = movedCaret(was, this.text, this.caret);
    this.markers = Math.max(this.markers, findMarkers(this.text).length);
  }
  get open() {
    return (this.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  }
}

type Kind = 'write' | 'back' | 'out' | 'typo' | 'rewrite';
const KINDS: [Kind, string][] = [
  ['write', 'words written'],
  ['back', 'a word changed and put back'],
  ['out', 'a word taken out'],
  ['typo', 'letters taken back'],
  ['rewrite', 'words written and taken out again'],
];

/** One random run; what went wrong in it. */
const run = (seed0: number, people: number, kind: Kind) => {
  let seed = seed0;
  // (The upper bits: the lower ones of such a generator go round in a few steps.)
  const rnd = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
  const pick = <T>(list: readonly T[]): T => list[rnd(list.length)];
  const clock = new Clock();
  const most = pick([1_000, 4_000, 12_000, 26_000]);
  const delay = () => (rnd(3) ? 500 + rnd(most - 499) : 500);
  // (Two people also with every edit a message of its own.)
  const joins = people > 2 || rnd(2) > 0;
  const field = FIELDS[Math.max(0, rnd(6) - 2)];
  const ids = pick([[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1]]);
  const all = Array.from({ length: people }, (_, i) => new Device(clock, ids[i], delay, joins));
  const p = (all[0].p = newProject([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]));
  p.research = { notes: [{ ...newNote({ text: BASE }), id: 'n1' }], refs: [], cites: [] } as never;
  p.shots = [newShot('s1', { id: 'z1', name: '1A', description: BASE })];
  p.blocks[0].synopsis = BASE;
  p.meta.title = BASE;
  all[0].e.seed(p);
  const state = Y.encodeStateAsUpdate(all[0].e.doc);
  for (const d of all) {
    d.field = field;
    if (d !== all[0]) Y.applyUpdate(d.e.doc, state, REMOTE_ORIGIN);
    d.read();
    d.others = all.filter((x) => x !== d);
  }
  // Everybody has a place of their own, a word at least between them.
  const base = BASE.split(' ');
  const places: number[] = [];
  while (places.length < people) {
    const i = 1 + rnd(base.length - 1);
    if (places.every((x) => Math.abs(x - i) > 1)) places.push(i);
  }
  const end = [...base];
  const words = [...WORDS];
  const word = () => words.splice(rnd(words.length), 1)[0];
  all.forEach((d, n) => {
    const i = places[n];
    d.caret = base.slice(0, i + 1).join(' ').length;
    const how = n && rnd(2) ? pick(KINDS)[0] : kind;
    const own = base[i];
    const [x, y] = [` ${word()} ${word()}`, ` ${word()}`];
    let keys: string;
    if (how === 'write') [keys, end[i]] = [x + y, own + x + y];
    else if (how === 'typo') [keys, end[i]] = [[...(x + y)].map((c) => (c !== ' ' && rnd(6) === 0 ? 'xq<<' : '') + c).join(''), own + x + y];
    else if (how === 'back') {
      const other = y.trim();
      [keys, end[i]] = ['<'.repeat(own.length) + other + '<'.repeat(other.length) + own, own];
    } else if (how === 'out') [keys, end[i]] = ['<'.repeat(own.length + 1), ''];
    else [keys, end[i]] = [x + y + '<'.repeat(y.length) + '<'.repeat(x.length), own];
    let st = ` ${own}`;
    d.states.push(st);
    for (const c of keys) d.states.push((st = c === '<' ? st.slice(0, -1) : st + c));
    let at = rnd(1_500);
    for (const c of keys) {
      at += 120 + rnd(131);
      if (rnd(12) === 0) at += 500 + rnd(500);
      if (rnd(40) === 0) at += rnd(6_000);
      clock.at(at, () => d.does(() => d.key(c)));
    }
    for (let t = rnd(8_000); t < at; t += 3_000 + rnd(12_000)) if (rnd(2)) clock.at(t, () => d.stop(1_000 + rnd(4_000)));
  });
  const log: string[] = [];
  const idx = new Map<string, [number, number]>();
  const checked = new Set<string>();
  const bad: string[] = [];
  all.forEach((d, n) => {
    d.num = n;
    d.check = (x, what) => {
      const g = x.dbg();
      const id = g.tip(field.place);
      if (checked.has(id) || bad.length) return;
      checked.add(id);
      if (what === 'push') idx.set(id, [n, x.steps]);
      const look = (v: string) => {
        const max = all.map(() => 0);
        for (const y of g.closure([v]).set) { const z = idx.get(y); if (z) max[z[0]] = Math.max(max[z[0]], z[1]); }
        const words = base.map((w, i) => { const k = places.indexOf(i); return k < 0 ? ` ${w}` : all[k].states[max[k]]; });
        return [max.join('/'), words.join('').slice(1), g.text(field.place, v)];
      };
      const [m, exp, got] = look(id);
      if (exp !== got) bad.push(JSON.stringify([Math.round(clock.now), n, what, id, m, exp, got, (g.from(id) ?? []).map((y) => [y, ...look(y)])]) + ' BASE ' + JSON.stringify(g.base(field.place, [(g.from(id) ?? [])[0]], (g.from(id) ?? [])[1])));
    };
  });
  (globalThis as unknown as { T: unknown }).T = (...x: unknown[]) => void (log.length < 2 && log.push(JSON.stringify([Math.round(clock.now), ...x])));
  try {
    clock.run();
  } catch (e) {
    console.log(`FAIL T ${seed0} ${kind} BAD ${bad[0]}`);
    console.log(`FAIL T ${seed0} ${kind} ${log.join(' ')}`);
    throw e;
  }
  const want = end.filter(Boolean).join(' ');
  const shared = all.map((d) => placeValue(d.p, field.place));
  if (bad.length) console.log(`FAIL T ${seed0} ${kind} BAD ${bad[0]}`);
  if (shared.some((t) => t !== want) || log.length) console.log(`FAIL T ${seed0} ${kind} ${JSON.stringify(end.map((w, i) => (w === base[i] ? '' : `${i} ${base[i]}>${w}`)).filter(Boolean))} ${places.join(',')} ${log.join(' ')}`);
  return {
    text: shared.some((t) => t !== want),
    differ: shared.some((t) => t !== shared[0]),
    records: Math.max(...all.map((d) => d.open.length)),
    told: all.reduce((n, d) => n + d.told.length, 0),
    markers: Math.max(...all.map((d) => d.markers)),
    say: `${seed0} ${field.name} ${ids.slice(0, people).join('/')} ${most}: ${JSON.stringify(shared[0])} instead of ${JSON.stringify(want)}`,
  };
};

// TEMP
const inspector = await import('node:inspector');
const prof = new inspector.Session();
prof.connect();
const top = (name: string) => prof.post('Profiler.stop', (_e: unknown, r: { profile: { nodes: { id: number; callFrame: { functionName: string; lineNumber: number } }[]; samples?: number[] } }) => {
  const by = new Map<string, number>();
  const names = new Map(r.profile.nodes.map((x) => [x.id, `${x.callFrame.functionName}:${x.callFrame.lineNumber}`]));
  for (const x of r.profile.samples ?? []) by.set(names.get(x)!, (by.get(names.get(x)!) ?? 0) + 1);
  console.log(`FAIL T ${name} ${[...by].sort((a, b) => b[1] - a[1]).slice(0, 14).map((x) => x.join(' ')).join(', ')}`);
});
/** `n` random runs of each kind with so many people. */
export const places = (people: number, n: number) => {
  prof.post('Profiler.enable');
  prof.post('Profiler.setSamplingInterval', { interval: 5000 });
  for (const [kind, name] of KINDS) {
    const sum = { text: 0, differ: 0, records: 0, told: 0, markers: 0 };
    const bad: string[] = [];
    const from = performance.now();
    prof.post('Profiler.start');
    for (let k = 0; k < n; k++) {
      if (performance.now() - from > 20_000) {
        eq(`${people} people, ${name}: the runs take less than 20 s`, k, n);
        break;
      }
      let r: ReturnType<typeof run>;
      try {
      r = run(1 + k * 7919 + people * 104_729 + kind.length * 1_299_709 + kind.charCodeAt(0) * 15_485, people, kind);
      } catch (e) {
        eq(`${people} people, ${name}, run ${k}`, (e as Error).stack?.split('\n').slice(0, 6), 'ends');
        continue;
      }
      sum.text += Number(r.text);
      sum.differ += Number(r.differ);
      sum.records += Number(r.records > 0);
      sum.told += Number(r.told > 0);
      sum.markers += Number(r.markers > 0);
      if ((r.text || r.differ || r.records || r.told || r.markers) && bad.length < 3) bad.push(`${r.say} · ${r.records} records, ${r.told} notices, ${r.markers} markers`);
    }
    top(kind);
    eq(`${people} people at different places, ${name}, ${n} random runs: runs with another text at the end, with different texts, records, notices, markers (${Math.round(performance.now() - from)} ms)`, [sum, bad], [{ text: 0, differ: 0, records: 0, told: 0, markers: 0 }, []]);
  }
};
export const end = () => {
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
};
