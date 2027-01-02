// Several people writing at different places of one text (#695, D-248): two and three devices (real engines, D-198),
// letter by letter, every message with a delay of its own (up to 30 s, the order of the server kept, what comes at once read at once), a window that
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
type AncestorRow = import('../src/cloud/overwrites').AncestorRow;
/** The stored copy and the queue of a window opened again (session.ts). */
const COPY = 'copy';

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
export const FIELDS: Field[] = [
  { name: 'Rešerše', place: { col: 'rnote', item: 'n1', field: 'text' }, of: (p) => rec(p.research?.notes[0] ?? {}) },
  { name: 'Záběry', place: { col: 'shots', item: 'z1', field: 'description' }, of: (p) => rec(p.shots?.[0] ?? {}) },
  { name: 'synopse scény', place: { col: 'blocks', item: 's1', field: 'synopsis' }, of: (p) => rec(p.blocks[0] ?? {}) },
  { name: 'název projektu', place: { col: 'f', item: 'meta', field: 'title' }, of: (p) => rec(p.meta) },
  { name: 'Nástěnka', place: { col: 'beats', item: 'k1', field: 'text' }, of: (p) => rec(p.beatBoard.beats[0] ?? {}) },
];
let trace: string[] | null = null;
/** The steps of what `f` runs. */
export const traced = (f: () => void): string[] => {
  const out = (trace = [] as string[]);
  try {
    f();
  } finally {
    trace = null;
  }
  return out;
};
/** The time of the runs, in the database's rows, too. */
const START = Date.UTC(2026, 11, 28);
let ticking: Clock | null = null;
const realNow = Date.now;
Date.now = () => (ticking ? Math.round(START + ticking.now) : realNow());

/** What the app does itself: the pause before an edit is sent (controller.ts). */
export const PUSH_MS = 150;

export class Clock {
  now = 0;
  constructor() {
    ticking = this;
  }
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

export class Device {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  others: Device[] = [];
  caret = 0;
  told: string[] = [];
  markers = 0;
  field = FIELDS[0];
  /** What the closed windows wrote last, when it was looked at: what was there before it, and their last text. */
  left: string[][] = [];
  /** Whether what is not in the place was decided about or taken out knowingly, each time it was asked. */
  answers: boolean[] = [];
  /** What it wrote to the database beside the text. */
  stored: string[] = [];
  private putAt = new Map<string, number>();
  private writing: { place: ConflictPlace; at: number; since: number; value?: string } | null = null;
  private readonly watch: ReturnType<typeof watchOverwrites>;
  private readonly together: InstanceType<typeof SamePlace>;
  private cancel = () => {};
  /** Without a connection from … to …: what goes out or comes meanwhile is there only after it. */
  off: readonly [number, number] = [0, 0];
  private online = (t: number) => (t >= this.off[0] && t < this.off[1] ? this.off[1] : t);
  /** The window stopped: what is to happen in it once it goes on. */
  private stopped: (() => void)[] | null = null;
  /** When its last message gets to the server, and the last one from there here. */
  private sent = 0;
  private last = 0;
  private out: Uint8Array[] = [];
  private sending = false;

  constructor(private clock: Clock, client: number, private delay: () => number, private joins: boolean, private any: (n: number) => number, readonly disk = new Map<string, AncestorRow>()) {
    this.e.doc.clientID = client;
    const store = { put: (rows: AncestorRow[]) => rows.forEach((r) => this.dead || (this.stored.push(r.id), (this.putAt.set(r.id, clock.now), disk.set(r.id, r)))), del: (ids: string[]) => ids.forEach((id) => this.dead || disk.delete(id)) };
    this.watch = watchOverwrites(this.e, [REMOTE_ORIGIN, COPY], store, { writing: () => (this.writing && clock.now - this.writing.at < WRITING_MS ? this.writing : undefined), over: (id) => this.together.isOver(id) });
    this.together = new SamePlace({
      project: () => this.p,
      changed: () => this.changed(),
      say: (text) => void this.told.push(text),
      knew: (id, place, text) => this.watch.knew(id, place, text),
      left: () => {
        const x = this.watch.left();
        this.left = x.at.map((l) => [l.base, l.edits[l.edits.length - 1].now]);
        if (trace) for (const l of x.at) trace.push(`LEFT ${this.e.doc.clientID} base ${l.base} records ${l.records.map((i) => i.slice(-6))}${l.edits.map((e) => `\n${e.v} ${e.was} -> ${e.now}`).join('')}`);
        return x;
      },
      looked: (clients) => this.watch.looked(clients),
      ordinary: (place, v, has) => {
        const x = this.watch.ordinary(place, v, has);
        this.answers.push(x);
        return x;
      },
      decided: (place) => this.watch.decided(place),
      now: () => clock.now,
      later: (f, ms) => clock.at(ms, () => this.does(() => (f(), this.log('over')))),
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
    this.sent = Math.max(this.sent, this.online(this.clock.now + delay() / 2));
    this.sending = this.joins;
    this.clock.at(this.sent - this.clock.now, () => {
      // (On the server: from there everybody gets all the messages in the one order it has them.)
      this.server.push(u);
      for (const d of this.others) {
        d.last = Math.max(d.last, d.online(this.clock.now + delay() / 2));
        this.clock.at(d.last - this.clock.now, () => d.does(() => d.receive(u)));
      }
      this.sending = false;
      if (this.out.length && !this.dead) this.send(delay);
    });
  }
  /** Connected again: its whole state goes out, all that is gone in it too – also what others wrote over (#748). */
  back(delay: () => number, ahead = false) {
    const u = Y.encodeStateAsUpdate(this.e.doc, Y.encodeStateVector(this.e.doc));
    if (ahead) {
      // (Straight there, before the messages on their way: what it says is gone is known before what is new, #757.)
      for (const d of this.others) this.clock.at(delay() / 8, () => d.does(() => d.receive(u)));
      return;
    }
    this.out.push(u);
    if (!this.sending) this.send(delay);
  }
  /** What the window does about the records is left out. */
  alone() {
    Object.assign(this.together, { typed: () => {}, before: () => {}, look: () => {}, isOver: () => false });
  }
  /** Closed: nothing comes here any more. */
  closed = false;
  /** All the messages the server has, in its order (one list for all the devices). */
  server: Uint8Array[] = [];
  /** The window is gone: nothing runs in it. What it had not sent waits in the queue on the device. */
  private dead = false;
  /** The window is closed by its user, or just stops (`crash`): what was not pushed yet is gone. */
  close(crash = false, lossy = false) {
    if (this.dead) return;
    if (!crash) {
      this.push();
    }
    // (The database gets nothing asked for in the last moment of a page.)
    if (lossy) for (const [id, at] of this.putAt) if (at >= this.clock.now - (crash ? 400 : 0)) this.disk.delete(id);
    this.closed = this.dead = true;
    this.cancel();
  }
  /** The user took the records of the place out themselves. */
  decides() {
    for (const c of this.p.mergeConflicts ?? []) c.state = 'resolved';
    this.together.decided(this.field.place);
    this.changed();
  }
  /** The project opened again on this device: its copy and queue first, then what the server has. */
  reopen(client: number): Device {
    const d = new Device(this.clock, client, this.delay, this.joins, this.any, this.disk);
    d.field = this.field;
    d.server = this.server;
    d.others = this.others;
    for (const x of this.others) x.others = [...x.others.filter((y) => y !== this), d];
    d.watch.ancestors.load([...this.disk.values()]);
    d.watch.ancestors.opened(true, [this.e.doc.clientID]);
    Y.applyUpdate(d.e.doc, Y.encodeStateAsUpdate(this.e.doc), COPY);
    d.read();
    d.together.reset();
    d.told = [];
    if (this.out.length) {
      d.out = this.out;
      d.send(this.delay);
    }
    d.receive(Y.mergeUpdates(this.server));
    this.clock.at(60, () => d.does(() => d.together.opened()));
    return d;
  }
  /** `f` in this window – later when it does nothing just now. */
  does(f: () => void) {
    if (this.dead) return;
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
    const was = this.text;
    const del = ch === '<' ? 1 : 0;
    this.field.of(this.p)[this.field.place.field] = was.slice(0, this.caret - del) + (del ? '' : ch) + was.slice(this.caret);
    this.caret += del ? -1 : 1;
    this.writing.value = this.text;
    this.together.typed(this.field.place, this.text, was);
    this.changed();
  }
  /** The whole value changed in one step (all of it taken out, a piece put back). */
  put(value: string) {
    const w = this.writing;
    const was = this.text;
    this.writing = { place: this.field.place, at: this.clock.now, since: w && this.clock.now - w.at < WRITING_MS ? w.since : this.clock.now, value };
    this.field.of(this.p)[this.field.place.field] = value;
    this.caret = value.length;
    this.together.typed(this.field.place, value, was);
    this.changed();
  }
  changed() {
    this.log('here');
    this.cancel();
    this.cancel = this.clock.at(PUSH_MS, () => this.does(() => this.push()));
  }
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
    dropReplaced?.(this.p, this.watch.replaced());
  }
  /** What came since the last read: all of it goes into the document at once, in any order, and is read once (session.ts). */
  private came: Uint8Array[] = [];
  receive(u: Uint8Array) {
    if (this.closed) return;
    if (this.came.push(u) > 1) return;
    this.clock.at(16, () => this.does(() => {
      const list = this.came;
      this.came = [];
      while (list.length) Y.applyUpdate(this.e.doc, list.splice(this.any(list.length), 1)[0], REMOTE_ORIGIN);
      this.push();
      this.read();
    }));
  }
  /** What the records and the text were in this window, step by step (`trace`: of the run looked at). */
  private log(why: string) {
    if (!trace) return;
    const short = (t?: string) => (t ?? '').replace(/^Kavárna má dva /, '…').replace(/ Vzadu stojí.*$/, '…');
    const now = `${short(this.text)}${this.open.map((c) => `\n        ${c.id.slice(-6)} [${short(c.kept)} | ${short(c.other)}]`).join('')}`;
    type W = { done?: number; waits: boolean; had: boolean; tidied: number; ids: Set<string>; texts: { last: string }[]; rounds: { ids: Set<string>; texts: { last: string; told: boolean }[] }[] };
    const w = [...(this.together as unknown as { writing: Map<string, W> }).writing.values()].map((x) => `${x.done} ${x.waits} ${x.had} ${x.tidied} ${[...x.ids].map((i) => i.slice(-6))} (${x.texts.map((t) => short(t.last).slice(9, 25))}) ${x.rounds.map((r) => `<${[...r.ids].map((i) => i.slice(-6))} (${r.texts.map((t) => `${t.told} ${short(t.last).slice(9, 25)}`)})>`).join('')}`).join();
    if (now !== this.logged || why === 'over') trace.push(`${Math.round(this.clock.now)} ${this.e.doc.clientID} ${why}: {${w}} ${now}`);
    this.logged = now;
  }
  private logged = '';
  read() {
    const next = this.e.read(this.p);
    this.together.before();
    const was = this.text;
    for (const k of ['blocks', 'meta', 'research', 'shots'] as const) (this.p as unknown as Record<string, unknown>)[k] = next[k];
    applySharedBoard(this.p.beatBoard, next.beatBoard);
    applySharedConflicts(this.p, next);
    this.log('read');
    this.together.look();
    this.caret = movedCaret(was, this.text, this.caret);
    this.markers = Math.max(this.markers, findMarkers(this.text).length);
  }
  /** The open records, as the list shows them. */
  records() {
    // (Two devices may have told the very same one each the other way round.)
    return this.open.map((c) => `${c.id} ${[c.kept, c.other].sort().join(' | ')}`).sort();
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

/** One shared project open on all the devices. */
export const opened = (all: Device[], field: Field, text = BASE): Device[] => {
  const p = (all[0].p = newProject([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]));
  p.research = { notes: [{ ...newNote({ text }), id: 'n1' }], refs: [], cites: [] } as never;
  p.shots = [newShot('s1', { id: 'z1', name: '1A', description: text })];
  p.beatBoard.beats.push({ id: 'k1', title: 'Karta', text, color: '', laneId: p.beatBoard.lanes[0]?.id ?? '', start: 0, length: 5, comments: [] });
  p.blocks[0].synopsis = text;
  p.meta.title = text;
  all[0].e.seed(p);
  const state = Y.encodeStateAsUpdate(all[0].e.doc);
  all[0].server.push(state);
  for (const d of all) {
    d.field = field;
    if (d !== all[0]) Y.applyUpdate(d.e.doc, state, REMOTE_ORIGIN);
    d.read();
    d.others = all.filter((x) => x !== d);
    d.server = all[0].server;
  }
  return all;
};
/** Two of them write into one word at once (all of it is there and read at the end): a conflict. */
const meetIn = (clock: Clock, [a, b]: Device[], word: string, texts: readonly [string, string], pause: () => number = () => 170) => {
  for (const [d, t] of [[a, texts[0]], [b, texts[1]]] as const) {
    d.caret = d.text.indexOf(word) + 3;
    [...t].forEach((c, i) => clock.at(200 + i * pause(), () => d.key(c)));
  }
  clock.run();
};
/** … and one of them takes the whole text out and writes it again. */
const anew = (clock: Clock, d: Device, text: string) => {
  clock.at(1_000, () => d.put(''));
  [...text].forEach((c, i) => clock.at(1_500 + i * 150, () => d.key(c)));
};

/** What becomes of the place after the conflict the runs with an older record begin with. */
type Old = 'written anew' | 'put right' | 'left';
const OLD: Old[] = ['written anew', 'put right', 'left'];

/** One random run; what went wrong in it. */
const run = (seed0: number, people: number, kind: Kind, together = false, leaves = false, old?: Old) => {
  let seed = seed0;
  // (The upper bits: the lower ones of such a generator go round in a few steps.)
  const rnd = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
  const pick = <T>(list: readonly T[]): T => list[rnd(list.length)];
  // (Of its own: the runs stay as they were before #748.)
  let seed2 = seed0 + 1;
  const rnd2 = (n: number) => Math.floor(((seed2 = (seed2 * 48271) % 2147483647) / 2147483647) * n);
  const clock = new Clock();
  const most = pick([300, 1_000, 4_000, 12_000, 30_000]);
  const delay = () => (rnd(3) ? rnd(most) : Math.min(most, 500));
  const mixed = rnd(2) > 0;
  // (Two people also with every edit a message of its own.)
  const joins = people > 2 || rnd(2) > 0;
  let field = FIELDS[Math.max(0, rnd(6) - 2)];
  if (leaves) field = FIELDS[rnd2(FIELDS.length)];
  const ids = pick([[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1]]);
  const all = opened(ids.slice(0, people).map((id) => new Device(clock, id, delay, joins, (n) => (mixed ? rnd(n) : 0))), field);
  // An older record there, still open (#782): two of them wrote into one word at once.
  let before: string[] = [];
  if (old) {
    meetIn(clock, all, 'kocour', ['xá', 'yé'], () => 150 + rnd2(60));
    before = all[0].records();
    for (const x of all) x.told = [];
    const d = all[rnd2(2)];
    if (old === 'written anew') anew(clock, d, BASE);
    else if (old === 'put right') clock.at(1_000, () => d.put(BASE));
    clock.run();
    // (At once, or when nothing of it is remembered as one writing any more.)
    if (rnd2(2)) clock.at(90_000, () => {});
    clock.run();
  }
  // Everybody has a place of their own, a word at least between them.
  const base = (old ? all[0].text : BASE).split(' ');
  const places: number[] = [];
  while (places.length < people) {
    const i = 1 + rnd(base.length - 1);
    // (`together`: the first two right at the same one.)
    if (together && places.length === 1) places.push(places[0]);
    else if (places.every((x) => Math.abs(x - i) > 1)) places.push(i);
  }
  const end = [...base];
  // (`together`: none that is a part of the text there is – „okno“ would be found in „okna“.)
  const words = WORDS.filter((w) => !together || !['okno', 'schody'].includes(w));
  /** What the two at the same place write. */
  const both: string[] = [];
  // (Now and then a short one that the text has next to it already.)
  const word = () => (!together && rnd(5) === 0 ? pick(['a', 'u', 'se', 'má']) : words.splice(rnd(words.length), 1)[0]);
  /** When each of them writes for the last time. */
  const ends: number[] = [];
  all.forEach((d, n) => {
    const i = places[n];
    d.caret = base.slice(0, i + 1).join(' ').length;
    const meets = together && n < 2;
    const how = meets ? 'write' : n && !together && rnd(2) ? pick(KINDS)[0] : kind;
    const own = base[i];
    const [x, y] = [` ${word()} ${word()}`, ` ${word()}`];
    if (meets) both.push(...`${x}${y}`.trim().split(' '));
    let keys: string;
    if (how === 'write') [keys, end[i]] = [x + y, own + x + y];
    else if (how === 'typo') [keys, end[i]] = [[...(x + y)].map((c) => (c !== ' ' && rnd(6) === 0 ? 'xq<<' : '') + c).join(''), own + x + y];
    else if (how === 'back') {
      const other = y.trim();
      [keys, end[i]] = ['<'.repeat(own.length) + other + '<'.repeat(other.length) + own, own];
    } else if (how === 'out') [keys, end[i]] = ['<'.repeat(own.length + 1), ''];
    else [keys, end[i]] = [x + y + '<'.repeat(y.length) + '<'.repeat(x.length), own];
    let at = rnd(1_500);
    for (const c of keys) {
      at += 120 + rnd(131);
      if (rnd(12) === 0) at += 500 + rnd(500);
      if (rnd(40) === 0 && !meets) at += rnd(6_000);
      clock.at(at, () => d.does(() => d.key(c)));
    }
    ends.push(at);
    if (!meets) for (let t = rnd(8_000); t < at; t += 3_000 + rnd(12_000)) if (rnd(2)) clock.at(t, () => d.stop(1_000 + rnd(4_000)));
  });
  // Connected again now and then; with `leaves` the last one goes away for good once all of its own is sent.
  for (const d of all) for (let n = rnd2(4); n > 0; n--) clock.at(rnd2(25_000), () => d.does(() => d.back(delay, leaves && rnd2(2) > 0)));
  const last = all[people - 1];
  if (leaves) clock.at(ends[people - 1] + PUSH_MS + 6_000, () => void (last.closed = true));
  clock.run();
  if (leaves) all.pop();
  let want = end.filter(Boolean).join(' ');
  const shared = all.map((d) => placeValue(d.p, field.place));
  let lost: string[] = [];
  if (together) {
    // (The place of the two aside: what the text has in it is one of theirs, every word is there or in a record.)
    const [before, after] = [end.slice(0, places[0]), end.slice(places[0] + 1)].map((x) => x.filter(Boolean).join(' '));
    const now = shared[0] ?? '';
    if (now.startsWith(`${before} ${base[places[0]]}`.trim()) && now.endsWith(after)) want = now;
    lost = all.flatMap((d) => {
      const texts = [placeValue(d.p, field.place) ?? '', ...d.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])].join(' ');
      // (One's word may be cut by the other's, or taken out of the text half written: its two parts are there then.)
      const list = texts.split(/[^\p{L}]+/u);
      const known = BASE.split(/[^\p{L}]+/u);
      const parts = (w: string) => [...w].some((_, i) => i > 0 && list.some((x) => x.startsWith(w.slice(0, i)) && !known.includes(x)) && list.some((x) => x.endsWith(w.slice(i)) && !known.includes(x)));
      return [...both, ...(old ? ['kocxá', 'kocyé'] : [])].filter((w) => !texts.includes(w) && !parts(w));
    });
  }
  return {
    text: shared.some((t) => t !== want) || lost.length > 0,
    differ: shared.some((t) => t !== shared[0]),
    records: Math.max(...all.map((d) => d.records().filter((x) => !before.includes(x)).length)),
    /** The older record is there as it was. */
    old: !old || (before.length > 0 && all.every((d) => before.every((x) => d.records().includes(x)))),
    told: all.reduce((n, d) => n + d.told.length, 0),
    markers: Math.max(...all.map((d) => d.markers)),
    say: `${seed0} ${field.name} ${ids.slice(0, people).join('/')} ${most}: ${JSON.stringify(shared[0])} instead of ${JSON.stringify(want)}${lost.length ? `, lost ${lost.join(' ')}` : ''}${old ? ` (${old}, ${before.length} before)` : ''}${all[0].open.map((c) => ` [${c.kept} | ${c.other}]`).join('')}`,
  };
};

/** `n` random runs of each kind with so many people, every one at a place of their own. */
export const places = (people: number, n: number, leaves = false) => {
  for (const [kind, name] of KINDS) {
    const sum = { text: 0, differ: 0, records: 0, told: 0, markers: 0 };
    const bad: string[] = [];
    const from = performance.now();
    for (let k = 0; k < n; k++) {
      if (performance.now() - from > 20_000) {
        eq(`${people} people, ${name}: the runs take less than 20 s`, k, n);
        break;
      }
      let r: ReturnType<typeof run>;
      try {
        r = run(1 + k * 7919 + people * 104_729 + kind.length * 1_299_709 + kind.charCodeAt(0) * 15_485, people, kind, false, leaves);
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
    eq(`${people} people at different places${leaves ? ', one leaves' : ''}, ${name}, ${n} random runs: runs with another text at the end, with different texts, records, notices, markers (${Math.round(performance.now() - from)} ms)`, [sum, bad], [{ text: 0, differ: 0, records: 0, told: 0, markers: 0 }, []]);
  }
};
/** The same with an older record there still open (#782): no other one, and that one as it was. */
export const older = (people: number, n: number) => {
  for (const old of OLD) {
    for (const [kind, name] of KINDS) {
      const sum = { text: 0, differ: 0, records: 0, told: 0, markers: 0, old: 0 };
      const bad: string[] = [];
      for (let k = 0; k < n; k++) {
        let r: ReturnType<typeof run>;
        try {
          r = run(oldSeed(people, kind, old, k), people, kind, false, false, old);
        } catch (e) {
          eq(`${people} people, an older record, ${old}, ${name}, run ${k}`, (e as Error).stack?.split('\n').slice(0, 6), 'ends');
          continue;
        }
        const now = { text: Number(r.text), differ: Number(r.differ), records: Number(r.records > 0), told: Number(r.told > 0), markers: Number(r.markers > 0), old: Number(!r.old) };
        for (const x of Object.keys(sum) as (keyof typeof sum)[]) sum[x] += now[x];
        if (Object.values(now).some(Boolean) && bad.length < 3) bad.push(`${r.say} · ${r.records} new records, ${r.told} notices, ${r.markers} markers${r.old ? '' : ', the older one is not as it was'}`);
      }
      eq(`${people} people at different places, an older record open there, the text ${old}, ${name}, ${n} random runs: runs with another text at the end, with different texts, new records, notices, markers, the older record changed`, [sum, bad], [{ text: 0, differ: 0, records: 0, told: 0, markers: 0, old: 0 }, []]);
    }
  }
};
/** The very steps of #782: one word written into by both, the note taken out and written again, then each elsewhere (or at one place again). */
export const steps = () => {
  const NOTE = 'Ranní mlha leží nad řekou a rybář čeká u starého mostu.';
  for (const ids of [[1, 2], [2, 1]] as const) {
    for (const [ms, wait] of [[60, 0], [700, 0], [4_000, 0], [700, 4_000], [700, 90_000]] as const) {
      for (const [how, a, b] of [
        ['elsewhere', ' Potom zatáhne za prut.', ' a pára'],
        ['elsewhere, letters taken back', ' Potomx< zatq<áhne zaq<.', ' a pox<<ára'],
        ['at one place', ' a za ním pes', ' i starý převozník'],
      ] as const) {
        const clock = new Clock();
        const field = FIELDS[0];
        const all = opened(ids.map((id) => new Device(clock, id, () => ms, true, () => 0)), field);
        const [x, y] = all;
        x.put(NOTE);
        clock.run();
        meetIn(clock, all, 'rybář', ['xá', 'yé']);
        const before = x.records();
        for (const d of all) d.told = [];
        const name = `#782, klienti ${ids.join('/')}, zpoždění ${ms} ms, po ${wait} ms, ${how}`;
        eq(`${name}: one record of the first conflict`, [before.length, y.records()], [1, before]);
        anew(clock, x, NOTE);
        clock.run();
        clock.at(wait, () => {});
        clock.run();
        const same = how === 'at one place';
        x.caret = same ? NOTE.indexOf(' čeká') : NOTE.length;
        y.caret = same ? NOTE.indexOf(' čeká') : 'Ranní mlha'.length;
        [...a].forEach((c, i) => clock.at(i * 190, () => x.key(c)));
        [...b].forEach((c, i) => clock.at(90 + i * 230, () => y.key(c)));
        clock.run();
        const added = (d: Device) => d.records().filter((r) => !before.includes(r));
        eq(`${name}: the first record is there as it was`, all.map((d) => before.every((r) => d.records().includes(r))), [true, true]);
        if (same) {
          eq(`${name}: one more record, both texts whole`, [x.text === y.text, added(x).length, added(y).length, [a, b].map((t) => [x.text, ...added(x)].some((r) => r.includes(t)))], [true, 1, 1, [true, true]]);
        } else eq(`${name}: all of it in the note, no other record, nothing said`, [x.text, y.text, added(x), added(y), x.told, y.told], [...Array(2).fill(`Ranní mlha a pára${NOTE.slice(10)}${how === 'elsewhere' ? a : ' Potom zatáhne za.'}`), [], [], [], []]);
      }
    }
  }
};
/**
 * Two people write at places of their own and put their slips right, then both write at one place within a minute (#810): one
 * record of that, no text with a slip long put right, whoever made it. Every word is there or in the record.
 */
export const typos = (n: number, slips: 'none' | 'one' | 'more', first: boolean) => {
  const NOTE = 'Ranní mlha leží nad řekou a rybář čeká u starého mostu.';
  const [A, B] = [' Zvoní v dálce zvon a loďka pluje pomalu dolů.', ' hustá a studená jako mléko z ranního trhu'];
  const [C, D] = [' kamenného', ' dřevěného'];
  const bad: string[] = [];
  let [more, lost, mixed] = [0, 0, 0];
  for (let k = 0; k < n; k++) {
    let seed = 41 + k * 7853 + slips.length * 104_711;
    const rnd = (m: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * m);
    for (let i = 0; i < 5; i++) rnd(2);
    const clock = new Clock();
    const most = [60, 200, 500, 1_200][rnd(4)];
    const all = opened((rnd(2) ? [1, 2] : [2, 1]).map((id) => new Device(clock, id, () => 20 + rnd(most), rnd(2) > 0, () => 0)), FIELDS[0]);
    const [x, y] = all;
    x.put(NOTE);
    clock.run();
    if (first) {
      meetIn(clock, all, 'rybář', ['xá', 'yé'], () => 130 + rnd(80));
      anew(clock, x, NOTE);
      clock.run();
    }
    const before = x.records();
    // (A letter of each: the same one alone, of both at once, may be anybody's – a record more.)
    const slip = (t: string, wrong: string) => {
      const at = 2 + rnd(t.length - 3);
      return [...t].map((c, i) => c + ((slips === 'one' ? i === at : slips === 'more' && rnd(6) === 0) ? `${wrong}<` : '')).join('');
    };
    x.caret = x.text.length;
    y.caret = 'Ranní mlha'.length;
    for (const [d, t] of [[x, slip(A, 'x')], [y, slips === 'one' ? B : slip(B, 'q')]] as const) {
      let at = rnd(400);
      for (const c of t) clock.at((at += 110 + rnd(120)), () => d.key(c));
    }
    clock.run();
    const between = all.flatMap((d) => d.records()).filter((r) => !before.includes(r));
    for (const [d, t] of [[x, C], [y, D]] as const) {
      d.caret = d.text.indexOf(' mostu') + 6;
      // (Both at once: who begins later writes into the other's word, and that one is mixed – not what is looked at here.)
      let at = 3_000;
      for (const c of t) clock.at((at += 130 + (c === ' ' ? 0 : rnd(60))), () => d.key(c));
    }
    clock.run();
    const added = (d: Device) => d.records().filter((r) => !before.includes(r));
    // (Both within one another's letters: one word of the two, „křevěného“. It is so without any slip too: a second record may be there.)
    const texts = [...all.map((d) => d.text), ...all.flatMap(added).map((r) => r.slice(r.indexOf(' ')))];
    const last = texts.flatMap((t) => [...t.matchAll(/ mostu (\p{L}+)/gu)].map((m) => m[1]));
    const both = last.some((w) => ![C, D].some((t) => t.trim().startsWith(w)));
    mixed += Number(both);
    const words = (both ? [A, B] : [A, B, C, D]).flatMap((t) => t.trim().split(' '));
    const wrong = between.length > 0 || texts.some((t) => /[xq]/.test(t)) || all.some((d) => added(d).length < 1 || added(d).length > (both ? 2 : 1));
    const gone = all.flatMap((d) => words.filter((w) => ![d.text, ...added(d)].join(' ').includes(w)));
    lost += Number(gone.length > 0 || x.text !== y.text);
    more += Number(wrong);
    if ((gone.length || x.text !== y.text || wrong) && bad.length < 3) bad.push(`${k} (${most} ms): ${JSON.stringify(x.text)}${gone.length ? ` lost ${gone.join()}` : ''} between ${between.length}, ${added(x).join(' ¶ ')}`);
  }
  eq(`two people elsewhere, slips put right: ${slips}${first ? ', a conflict before' : ''}, then at one place, ${n} random runs: with a word lost or two texts, with other records than the one, with a slip in them`, [lost, more, bad], [0, 0, []]);
  eq(`… and few with one word of the two (${mixed} in ${n} runs)`, mixed <= n / 12 || mixed, true);
};
const oldSeed = (people: number, kind: Kind, old: Old, k: number) => 5 + k * 7907 + people * 104_723 + old.length * 15_487_469 + kind.length * 1_299_721 + kind.charCodeAt(0) * 15_473;
/** Two at one place, the third one elsewhere: the third one's text is as they left it, no word of the two is lost. */
export const meeting = (n: number, old?: Old) => {
  for (const [kind, name] of KINDS) {
    const bad: string[] = [];
    let records = 0;
    for (let k = 0; k < n; k++) {
      const seed = 17 + k * 6151 + kind.length * 1_299_709 + kind.charCodeAt(0) * 15_485;
      try {
        const r = run(seed, 3, kind, true, false, old);
        records += r.records;
        if ((r.text || r.differ || r.markers || !r.old) && !bad.length) {
          trace = [];
          run(seed, 3, kind, true, false, old);
          // (Beside the result: what the runner shows of a suite are its failures.)
          for (const x of [`the last steps of the run ${seed}`, ...trace.slice(-45)]) console.log(`FAIL @ ${x.replace(/\n\s*/g, ' ¶ ')}`);
          trace = null;
        }
        if (r.text || r.differ || r.markers || !r.old) bad.push(`${r.say} · ${r.records} records, ${r.markers} markers${r.old ? '' : ', the older one is not as it was'}`);
      } catch (e) {
        bad.push(`${seed}: ${(e as Error).message}`);
      }
    }
    eq(`two people at one place and the third one elsewhere${old ? `, an older record there, ${old}` : ''}, ${name}, ${n} random runs: that text is as it was left, every word of the two is there`, bad.slice(0, 4), []);
    eq(`… and few records (${records} in ${n} runs)`, records <= (old ? 12 : 10) * n || records, true);
  }
};
/** Words that end alike: the end of one may pass for the end of another (#800). */
const ALIKE = ['žena', 'Jana', 'vrána', 'brána', 'stěna', 'pěna', 'strana', 'hrana', 'fontána', 'ozvěna', 'záclona', 'siréna', 'běžela', 'křičela', 'seděla', 'viděla', 'mlčela', 'spěchala'];
/**
 * One writes, another one goes on right after what they have just been shown of it – in the middle of a word –, the
 * third one writes elsewhere; one of them is without a connection for a while (#800). At the end every word is whole or in
 * two pieces that are its own (both wrote into one word), in the text or in a record.
 */
export const following = (n: number, alone = false, from = 0, reopened = false) => {
  const bad: string[] = [];
  let [lost, records] = [0, 0];
  for (let k = from; k < from + n; k++) {
    let seed = 29 + k * 7877;
    const rnd = (m: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * m);
    for (let i = 0; i < 5; i++) rnd(2);
    const clock = new Clock();
    const most = [60, 200, 600, 2_000][rnd(4)];
    const ids = [[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1], [1, 3, 2], [2, 1, 3]][rnd(6)];
    const all = opened(ids.map((id) => new Device(clock, id, () => 20 + rnd(most), rnd(2) > 0, () => 0)), FIELDS[rnd(FIELDS.length)]);
    // (No window puts the records right: the shared document alone.)
    if (alone) for (const d of all) d.alone();
    const [a, b, c] = all;
    const list = [...ALIKE];
    const word = () => list.splice(rnd(list.length), 1)[0];
    const [first, second] = [` ${word()}${rnd(2) ? ` a ${word()}` : ''}`, ` ${rnd(2) ? 'a ' : ''}${word()}`];
    // (The one elsewhere before that place: what follows it stays as it is.)
    const after = [' Vzadu stojí', ' a u okna', '.'][rnd(3)];
    const rest = BASE.slice(after === '.' ? BASE.length - 1 : BASE.indexOf(after));
    b.caret = BASE.length - rest.length;
    let at = 0;
    /** What each of the two saw there after their last letter. */
    const saw = ['', ''];
    const times = [...first].map((ch) => {
      at += 120 + rnd(130);
      clock.at(at, () => (b.key(ch), (saw[0] = b.text)));
      return at;
    });
    // (A letter of the first word is there already.)
    let t = times[1 + rnd(times.length - 1)] + PUSH_MS + rnd(most + 100);
    clock.at(t, () => void (c.caret = c.text.length - rest.length));
    for (const ch of second) clock.at((t += 120 + rnd(130)), () => (c.key(ch), (saw[1] = c.text)));
    a.caret = 'Kavárna'.length;
    if (rnd(2)) [...' Praha'].forEach((ch, i) => clock.at(300 + i * 190, () => a.key(ch)));
    if (rnd(4)) {
      const off = rnd(at + 1_500);
      [b, b, c, a][rnd(4)].off = [off, off + 500 + rnd(rnd(4) ? 5_000 : 90_000)];
    }
    let error = '';
    try {
      clock.run();
      // (The windows did nothing about the records and are gone: done when the project is open again, #809.)
      if (reopened) {
        for (const d of all) d.close(true);
        for (const [i, d] of all.entries()) all[i] = d.reopen(d.e.doc.clientID + 10);
        clock.run();
      }
    } catch (e) {
      error = (e as Error).message;
    }
    // (Both wrote into one word: the text has all of the one's in the middle of all of the other's, not a letter less.)
    const within = (t: string, x: string, y: string) => t.includes(x) || [...x].some((_, i) => t.includes(x.slice(0, i) + y + x.slice(i)));
    const known = [...BASE.split(/[^\p{L}]+/u), 'Praha'];
    const typed = `${first}${second}`.split(' ').filter((w) => w.length > 1);
    /** The word whole, or in two pieces, none of them a part of another word written. */
    const there = (has: readonly string[], w: string, own: string) => {
      const list = has.flatMap((t) => {
        // (Those that were there, each as many times as it was: „se“ may be a piece of „seděla“ too.)
        const old = [...known];
        return t.split(/[^\p{L}]+/u).filter((x) => x && !(old.includes(x) && old.splice(old.indexOf(x), 1)));
      });
      if (list.includes(w)) return true;
      const pieces = list.flatMap((x) => typed.filter((y) => y !== w).reduce((l, y) => l.flatMap((z) => z.split(y)), [x])).filter(Boolean);
      // (In more pieces only where its writer had it so before their eyes when they stopped.)
      const seen = !own.split(/[^\p{L}]+/u).includes(w);
      const all = () => {
        let i = 0;
        while (i < w.length) {
          let e = w.length;
          while (e > i && !pieces.some((x) => x.includes(w.slice(i, e)))) e--;
          if (e === i) return false;
          i = e;
        }
        return true;
      };
      return pieces.some((x) => x.includes(w)) || (seen && all()) || [...w].some((_, i) => i > 0 && pieces.some((x) => x.startsWith(w.slice(0, i))) && pieces.some((x) => x.endsWith(w.slice(i))));
    };
    const gone = all.map((d) => {
      const has = [d.text, ...d.open.flatMap((x) => [x.kept ?? '', x.other ?? ''])];
      return ([[first, second, saw[0]], [second, first, saw[1]]] as const).flatMap(([x, y, own]) =>
        has.some((t) => within(t, x, y)) ? [] : x.split(' ').filter((w) => w.length > 1 && !there(has, w, own)));
    });
    records += all[0].open.length;
    if (!error && gone.every((x) => !x.length) && all.every((d) => d.text === all[0].text && d.records().join() === all[0].records().join())) continue;
    lost++;
    if (bad.length < 4) bad.push(`${k} ${ids.join('/')} ${most} ${error}: ${JSON.stringify([first, second, gone, all.map((d) => d.text), all[0].open.map((x) => [x.kept, x.other])])}`);
  }
  eq(`one goes on right after a word half written, words that end alike${alone ? ', the document alone' : ''}${reopened ? ', then the project opened again' : ''}, ${n} random run${n > 1 ? 's' : ` (${from})`}: no letter of either is lost, the same everywhere`, [lost, bad], [0, []]);
  eq(`… and few records (${records} in ${n} runs)`, records <= 3 * n || records, true);
};
export const end = () => {
  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
};
