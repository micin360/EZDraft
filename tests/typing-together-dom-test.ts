// Two people writing at the same place at once (#695, D-248): two devices (two real engines, D-198), each letter typed
// on its own, sent after a short pause and delivered with a delay, as the app does it. One writing at one place is one
// record in „Konflikty sloučení“ – the whole text of the other version, no half-written ones –, both devices end with
// the same text, and the other version can be used from the list. The clock is the test's own: nothing waits.
import './dom-setup';
import * as Y from 'yjs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { applySharedConflicts, CLASH_MSG, CLASH_THEIRS_MSG, dropReplaced, findMarkers, keepOverwritten, placeValue, resolveConflict, viewConflict } = await import('../src/conflicts');
const { fieldPlace, followProject, movedCaret, onClash } = await import('../src/livefield');
const { samePlace, WRITING_MS } = await import('../src/writingplace');
const { newItem } = await import('../src/budget');
const { newNote } = await import('../src/research');
const { SamePlace } = await import('../src/sameplace');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type ConflictPlace = import('../src/types').ConflictPlace;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const NOTE = 'Kavárna má dva vchody. Do sálu se chodí dvorem.';
const AT = 'Kavárna má dva vchody'.length;
const NOTE_PLACE: ConflictPlace = { col: 'rnote', item: 'n1', field: 'text' };
const RATE_PLACE: ConflictPlace = { col: 'budget', item: 'r1', field: 'rate' };
/** What the app does itself: the pause before an edit is sent (controller.ts). */
const PUSH_MS = 150;

/** The test's clock: what is to happen, in the order of time. */
class Clock {
  now = 0;
  private list: { t: number; n: number; f: () => void }[] = [];
  private n = 0;
  at(ms: number, f: () => void): () => void {
    const x = { t: this.now + ms, n: this.n++, f };
    this.list.push(x);
    return () => void (this.list = this.list.filter((y) => y !== x));
  }
  run() {
    for (let k = 0; this.list.length; k++) {
      if (k > 20_000) throw new Error('the devices never settle');
      this.list.sort((a, b) => a.t - b.t || a.n - b.n);
      const x = this.list.shift()!;
      this.now = x.t;
      x.f();
    }
  }
}

class Device {
  readonly e = new SyncEngine();
  p: Project = newProject([]);
  other: Device | null = null;
  caret = AT;
  /** The rate's field (the real following of the project, `livefield.ts`). */
  readonly el = document.body.appendChild(document.createElement('input'));
  /** Where it writes, when it did last and what the project had there then. */
  writing: { place: ConflictPlace; at: number; since: number; value?: string } | null = null;
  /** Most markers of the other version seen in the note's text. */
  markers = 0;
  /** What it was told, with the value of the place at that moment. */
  told: [string, string | undefined][] = [];
  readonly together: InstanceType<typeof SamePlace>;
  private cancel = () => {};
  private watch: ReturnType<typeof watchOverwrites>;

  constructor(private clock: Clock, client: number, private delay: number) {
    this.e.doc.clientID = client;
    this.watch = watchOverwrites(this.e, [REMOTE_ORIGIN], undefined, { writing: () => (this.writing && clock.now - this.writing.at < WRITING_MS ? this.writing : undefined) });
    this.together = new SamePlace({
      project: () => this.p,
      written: (place) => (samePlace(this.writing?.place, place) ? this.writing! : undefined),
      changed: () => this.changed(),
      say: (text) => void this.told.push([text, this.writing ? placeValue(this.p, this.writing.place) : undefined]),
      now: () => clock.now,
      later: (f, ms) => clock.at(ms, f),
    });
    this.e.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== REMOTE_ORIGIN && this.other) this.clock.at(this.delay, () => this.other!.receive(u));
    });
  }
  get note() {
    return this.p.research!.notes[0];
  }
  get rate() {
    return this.p.budget.items[0].rate;
  }
  /** The rate's field drawn and entered, its whole value selected. */
  enter() {
    this.el.inputMode = 'decimal';
    this.el.value = String(this.rate);
    this.el.addEventListener('input', () => {
      this.p.budget.items[0].rate = Number(this.el.value);
      this.changed();
    });
    followProject(fieldPlace(this.el, 'budget', 'r1', 'rate'), () => String(this.rate));
    this.el.dispatchEvent(new Event('focus'));
  }
  /** `f` with the conflicts of its fields kept in this device's project (main.ts). */
  private mine(f: () => void) {
    onClash({
      value: (place) => placeValue(this.p, place),
      keep: (c) => {
        if (!keepOverwritten(this.p, c.place!, c.kept, c.other, c.instead)) return;
        this.changed();
        if (!c.instead) this.together.look(c.place);
      },
    });
    f();
  }
  private at(place: ConflictPlace) {
    const w = this.writing;
    this.writing = { place, at: this.clock.now, since: w && this.clock.now - w.at < WRITING_MS ? w.since : this.clock.now };
  }
  key(ch: string) {
    this.at(NOTE_PLACE);
    const t = this.note.text;
    this.note.text = t.slice(0, this.caret) + ch + t.slice(this.caret);
    this.note.updated = this.clock.now;
    this.caret += ch.length;
    this.writing!.value = this.note.text;
    this.changed();
  }
  digits(v: string) {
    this.at(RATE_PLACE);
    this.mine(() => {
      this.el.value = v;
      this.el.dispatchEvent(new Event('input', { bubbles: true }));
      this.writing!.value = String(this.rate);
    });
  }
  leave() {
    this.mine(() => this.el.dispatchEvent(new Event('blur')));
  }
  changed() {
    this.cancel();
    this.cancel = this.clock.at(PUSH_MS, () => this.push());
  }
  /** As a session does (session.ts). */
  push() {
    this.e.pushData(this.p);
    this.trace('push');
    dropReplaced(this.p, this.watch.replaced());
  }
  receive(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
    this.push();
    this.read();
  }
  read() {
    const next = this.e.read(this.p);
    const was = this.p.research?.notes[0]?.text;
    [this.p.research, this.p.budget] = [next.research, next.budget];
    applySharedConflicts(this.p, next);
    this.together.look();
    this.trace('read');
    if (was !== undefined) this.caret = movedCaret(was, this.note.text, this.caret);
    this.markers = Math.max(this.markers, findMarkers(this.note.text).length);
  }
  trace(what: string) {
    if (!TRACE.on || !TRACE.want) return;
    const m = this.e.doc.getMap('conflicts');
    const f = (x: string) => x.replace('Kavárna má dva vchody', '~').replace('. Do sálu se chodí dvorem.', '.');
    console.log(`FAIL T ${this.clock.now} ${this.e.doc.clientID} ${what} p=${f(this.note.text)}/${this.rate} doc=${f(String((JSON.parse(this.e.doc.getMap('rnote').get('n1') as string) as { text: string }).text))}/${(JSON.parse(this.e.doc.getMap('budget').get('r1') as string) as { rate: number }).rate} recs=${[...m.entries()].map(([id, r]) => { const c = JSON.parse(r as string); return `${id.slice(-4)}(${f(c.kept)}|${f(c.other)}) ${this.e.doc.getMap('mv').get(`r:${id}`)}`; }).join(' ; ')}`);
  }
  get open() {
    return (this.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  }
}

const TRACE = { on: false, want: false };
/** One shared project on two devices; `ids` = which of two concurrent versions the document shows depends on them. */
const pair = (ids: readonly [number, number], delay: number) => {
  const clock = new Clock();
  const [a, b] = [new Device(clock, ids[0], delay), new Device(clock, ids[1], delay)];
  a.p = newProject([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]);
  a.p.research = { notes: [{ ...newNote({ text: NOTE }), id: 'n1' }], refs: [], cites: [] } as never;
  a.p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 100, quantity: 1, description: 'Osvětlovač' }), id: 'r1' });
  a.e.seed(a.p);
  Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  b.read();
  a.read();
  [a.other, b.other] = [b, a];
  return { clock, a, b };
};
const write = (clock: Clock, d: Device, text: string, every: number, from = 0) => [...text].forEach((ch, i) => clock.at(from + i * every, () => d.key(ch)));
/** What a device was told: once, and by what the field has. */
const truth = (d: Device, own: (v: string) => boolean) => {
  if (d.told.length !== 1) return d.told;
  const [text, value] = d.told[0];
  return text === (own(value ?? '') ? CLASH_MSG : CLASH_THEIRS_MSG) || d.told;
};
const usable = (d: Device) => {
  const c = d.open[0];
  if (!c) return 'no record';
  const v = viewConflict(d.p, c);
  const p = clone(d.p);
  const r = resolveConflict(p, c.id, 'other');
  return r.ok ? placeValue(p, c.place!) === v.other || 'another value' : r.why;
};

// ---- Rešerše: both write in the middle of one note
const A = ' a za barem vedou schody do sklepa';
const B = ' i jedno malé okno na dvůr';
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const [delay, ea, eb] of [[60, 170, 210], [300, 170, 210], [700, 120, 260]] as const) {
    const { clock, a, b } = pair(ids, delay);
    TRACE.on = delay === (ids[0] === 1 ? 300 : 700);
    write(clock, a, A, ea);
    write(clock, b, B, eb, 90);
    clock.run();
    const name = `Rešerše, klienti ${ids.join('/')}, zpoždění ${delay} ms`;
    eq(`${name}: both have the same text`, a.note.text, b.note.text);
    eq(`${name}: one record on both devices`, [a.open.length, b.open.length], [1, 1]);
    const all = [a.note.text, ...a.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])];
    eq(`${name}: both texts whole, in the note or in the list`, [A, B].map((t) => all.some((x) => x.includes(t))), [true, true]);
    eq(`${name}: at most one marker of the other version in the text`, [a.markers <= 1, b.markers <= 1], [true, true]);
    eq(`${name}: „Použít druhou“ goes on both`, [usable(a), usable(b)], [true, true]);
    eq(`${name}: told once, by what is in the note`, [truth(a, (v) => v.includes(A)), truth(b, (v) => v.includes(B))], [true, true]);
  }
}

// ---- Rozpočet: the rate of one item, digit by digit
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const delay of [60, 300, 700]) {
    for (const [what, second, third] of [['at once', 100, 900], ['within a second', 500, 1600], ['one after the other', 3000, 9000]] as const) {
      const { clock, a, b } = pair(ids, delay);
      TRACE.on = ids[0] === 1 && delay === 300 && what === 'at once';
      a.enter();
      clock.at(0, () => a.digits('1'));
      clock.at(200, () => a.digits('15'));
      clock.at(second, () => (b.enter(), b.digits('2')));
      clock.at(second + 180, () => b.digits('20'));
      clock.at(second + 390, () => b.digits('200'));
      clock.at(third, () => a.digits('157'));
      clock.at(third + 6000, () => a.leave());
      clock.at(third + 6100, () => b.leave());
      clock.run();
      const name = `Rozpočet, klienti ${ids.join('/')}, zpoždění ${delay} ms, ${what}`;
      eq(`${name}: the same rate on both`, a.rate, b.rate);
      eq(`${name}: one record, the two whole values, „Moje verze“ is what the field has`, [a, b].map((d) => d.open.map((c) => [c.kept === String(d.rate) || c.other === String(d.rate), [c.kept, c.other].sort()])), [[[true, ['157', '200']]], [[true, ['157', '200']]]]);
      eq(`${name}: „Použít druhou“ goes on both`, [usable(a), usable(b)], [true, true]);
      if (what !== 'one after the other') eq(`${name}: told once at most, by what the field has`, [a, b].map((d, i) => !d.told.length || truth(d, (v) => v === ['157', '200'][i])), [true, true]);
    }
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
