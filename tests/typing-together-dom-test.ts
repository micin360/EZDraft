// Two people writing at the same place at once (#695, D-248): two devices (two real engines, D-198), each letter typed
// on its own, sent after a short pause and delivered with a delay, as the app does it. One writing at one place is one
// record in „Konflikty sloučení“ – the whole text of the other version, no half-written ones –, both devices end with
// the same text, and the other version can be used from the list. The clock is the test's own: nothing waits.
import './dom-setup';
import * as Y from 'yjs';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { REMOTE_ORIGIN, SyncEngine } = await import('../src/cloud/engine');
const { watchOverwrites } = await import('../src/cloud/overwrites');
const { mergeTyped } = await import('../src/local/mergetext');
const { applySharedConflicts, CLASH_MSG, CLASH_THEIRS_MSG, dropReplaced, findMarkers, keepOverwritten, placeValue, resolveConflict, viewConflict } = await import('../src/conflicts');
const { fieldPlace, followProject, movedCaret, onClash } = await import('../src/livefield');
const { onWrote, WRITING_MS } = await import('../src/writingplace');
const { applySharedBoard, newBeat } = await import('../src/story');
const { newShot } = await import('../src/shots');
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
/** The texts written in: where they are in the project and in a record. */
interface Field {
  name: string;
  place: ConflictPlace;
  get(p: Project): string;
  set(p: Project, v: string): void;
}
const field = (name: string, place: ConflictPlace, of: (p: Project) => Record<string, unknown> | undefined, key = place.field): Field => ({ name, place, get: (p) => (of(p)?.[key] as string | undefined) ?? '', set: (p, v) => void (of(p)![key] = v) });
const obj = (x: unknown) => x as Record<string, unknown> | undefined;
const NOTES = field('Rešerše', NOTE_PLACE, (p) => obj(p.research?.notes[0]));
const FIELDS: Field[] = [
  field('Záběry, popis', { col: 'shots', item: 'z1', field: 'description' }, (p) => obj(p.shots?.find((x) => x.id === 'z1'))),
  field('Beat Board, text kartičky', { col: 'beats', item: 'k1', field: 'text' }, (p) => obj(p.beatBoard.beats.find((x) => x.id === 'k1'))),
  field('Beat Board, název kartičky', { col: 'beats', item: 'k1', field: 'title' }, (p) => obj(p.beatBoard.beats.find((x) => x.id === 'k1'))),
  field('synopse scény', { col: 'blocks', item: 's1', field: 'synopsis' }, (p) => obj(p.blocks[0])),
  field('Alternativy', { col: 'alt', item: 'l1', field: 'text' }, (p) => obj(p.alts?.find((x) => x.id === 'l1'))),
  field('Překlad', { col: 'tr', item: 'en:s1', field: 'text' }, (p) => obj(p.translations?.find((x) => x.id === 'en:s1'))),
  field('název projektu', { col: 'f', item: 'meta', field: 'title' }, (p) => obj(p.meta)),
];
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
    const from = performance.now();
    for (let k = 0; this.list.length; k++) {
      // (The time is only for a loop whose steps grow: a slow runner needs almost 20 s for the longest note.)
      if (k > 20_000 || performance.now() - from > 180_000) throw new Error('the devices never settle');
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
  others: Device[] = [];
  /** Without a connection: what is to go out and to come once it is back. */
  waiting: (() => void)[] | null = null;
  caret = AT;
  /** The letter it writes by mistake. */
  readonly wrong: string;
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
  readonly watch: ReturnType<typeof watchOverwrites>;

  constructor(private clock: Clock, client: number, private delay: number) {
    this.e.doc.clientID = client;
    this.wrong = client === 1 ? 'x' : 'q';
    this.watch = watchOverwrites(this.e, [REMOTE_ORIGIN], undefined, { writing: () => (this.writing && clock.now - this.writing.at < WRITING_MS ? this.writing : undefined), over: (id) => this.together.isOver(id) });
    this.together = new SamePlace({
      project: () => this.p,
      changed: () => this.changed(),
      say: (text) => void this.told.push([text, this.writing ? placeValue(this.p, this.writing.place) : undefined]),
      knew: (id, place, text) => this.watch.knew(id, place, text),
      now: () => clock.now,
      later: (f, ms) => clock.at(ms, f),
    });
    this.e.doc.on('update', (u: Uint8Array, origin: unknown) => {
      if (origin !== REMOTE_ORIGIN) for (const d of this.others) {
        const go = () => void this.clock.at(this.delay, () => d.receive(u));
        const off = this.waiting ?? d.waiting;
        if (off) off.push(go);
        else go();
      }
    });
  }
  online() {
    const w = this.waiting ?? [];
    this.waiting = null;
    for (const go of w) go();
  }
  /** The text it writes in. */
  field = NOTES;
  get text() {
    return this.field.get(this.p);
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
    onWrote((place, value, was) => this.together.typed(place, value, was));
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
    this.at(this.field.place);
    const t = this.text;
    // („<" = the wrong letter of this device taken back, wherever it is now: the nearest one before the caret.)
    if (ch === '<') {
      const i = t.lastIndexOf(this.wrong, this.caret - 1);
      if (i < 0) return;
      this.caret = i + 1;
    }
    const del = ch === '<' ? 1 : 0;
    this.field.set(this.p, t.slice(0, this.caret - del) + (del ? '' : ch) + t.slice(this.caret));
    this.caret += del ? -1 : ch.length;
    this.writing!.value = this.text;
    this.together.typed(this.field.place, this.text, t);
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
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
    dropReplaced(this.p, this.watch.replaced());
  }
  receive(u: Uint8Array) {
    Y.applyUpdate(this.e.doc, u, REMOTE_ORIGIN);
    this.push();
    this.read();
  }
  read() {
    const next = this.e.read(this.p);
    this.together.before();
    const was = this.p.research ? this.text : undefined;
    for (const k of ['blocks', 'meta', 'research', 'budget', 'shots', 'alts', 'translations'] as const) (this.p as unknown as Record<string, unknown>)[k] = next[k];
    applySharedBoard(this.p.beatBoard, next.beatBoard);
    applySharedConflicts(this.p, next);
    this.together.look();
    if (was !== undefined) this.caret = movedCaret(was, this.text, this.caret);
    this.markers = Math.max(this.markers, findMarkers(this.text).length);
  }
  get open() {
    return (this.p.mergeConflicts ?? []).filter((c) => c.state === 'open');
  }
}

/** One shared project on two devices; `ids` = which of two concurrent versions the document shows depends on them. */
const pair = (ids: readonly [number, number], delay: number, at = NOTES, text = NOTE) => {
  const clock = new Clock();
  const [a, b] = [new Device(clock, ids[0], delay), new Device(clock, ids[1], delay)];
  a.p = newProject([{ id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' }]);
  a.p.research = { notes: [{ ...newNote({ text }), id: 'n1' }], refs: [], cites: [] } as never;
  a.p.budget.items.push({ ...newItem('crew', { unit: 'day', rate: 100, quantity: 1, description: 'Osvětlovač' }), id: 'r1' });
  a.p.shots = [newShot('s1', { id: 'z1', name: '1A', description: NOTE })];
  newBeat(a.p.beatBoard, a.p.beatBoard.lanes[0]?.id ?? '', 0, { id: 'k1', title: NOTE, text: NOTE });
  a.p.alts = [{ id: 'l1', b: 's1', text: NOTE, type: 'scene', at: 1 }] as never;
  a.p.translations = [{ id: 'en:s1', b: 's1', l: 'en', text: NOTE }] as never;
  a.p.blocks[0].synopsis = NOTE;
  a.p.meta.title = NOTE;
  a.field = b.field = at;
  a.e.seed(a.p);
  Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  b.read();
  a.read();
  [a.others, b.others] = [[b], [a]];
  a.caret = b.caret = AT;
  /** Another device with the project as it is. */
  const more = (client: number) => {
    const c = new Device(clock, client, delay);
    c.field = at;
    Y.applyUpdate(c.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
    c.read();
    c.caret = AT;
    for (const d of [a, b]) (d.others.push(c), c.others.push(d));
    return c;
  };
  return { clock, a, b, more };
};
const texts = (d: Device) => [d.text, ...d.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])];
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
    write(clock, a, A, ea);
    write(clock, b, B, eb, 90);
    clock.run();
    const name = `Rešerše, klienti ${ids.join('/')}, zpoždění ${delay} ms`;
    eq(`${name}: both have the same text`, a.text, b.text);
    eq(`${name}: one record on both devices`, [a.open.length, b.open.length], [1, 1]);
    const all = [a.text, ...a.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])];
    eq(`${name}: both texts whole, in the note or in the list`, [A, B].map((t) => all.some((x) => x.includes(t))), [true, true]);
    eq(`${name}: at most one marker of the other version in the text`, [a.markers <= 1, b.markers <= 1], [true, true]);
    eq(`${name}: „Použít druhou“ goes on both`, [usable(a), usable(b)], [true, true]);
    eq(`${name}: told once, by what is in the note`, [truth(a, (v) => v.includes(A)), truth(b, (v) => v.includes(B))], [true, true]);
  }
}

// ---- Two collaborators beside the one who writes, their edits read at once
for (const ids of [[1, 2, 3], [3, 1, 2], [2, 3, 1]] as const) {
  const { clock, a, b, more } = pair([ids[0], ids[1]], 300);
  const c = more(ids[2]);
  write(clock, a, A, 120);
  clock.at(2000, () => {
    // (Both arrive before the next read.)
    for (const [d, was, now] of [[b, 'dva vchody', 'dva velké vchody'], [c, 'chodí dvorem', 'chodí zadním dvorem']] as const) {
      d.field.set(d.p, NOTE.replace(was, now));
      const u: Uint8Array[] = [];
      const add = (x: Uint8Array) => void u.push(x);
      d.e.doc.on('update', add);
      d.push();
      d.e.doc.off('update', add);
      for (const x of u) Y.applyUpdate(a.e.doc, x, REMOTE_ORIGIN);
    }
    a.push();
    a.read();
  });
  clock.run();
  eq(`three people in one note, klienti ${ids.join('/')}: the words of all are there`, [a.text === b.text && b.text === c.text, [A.trim(), 'velké', 'zadním'].map((w) => texts(a).some((t) => t.includes(w)))], [true, [true, true, true]]);
}
/** The edits of a device sent now, given to `to` before its next read. */
const sent = (d: Device, to: Device, edit: () => void) => {
  const u: Uint8Array[] = [];
  const add = (x: Uint8Array) => void u.push(x);
  edit();
  d.e.doc.on('update', add);
  d.push();
  d.e.doc.off('update', add);
  for (const x of u) Y.applyUpdate(to.e.doc, x, REMOTE_ORIGIN);
  return u;
};
for (const ids of [[1, 2, 3], [3, 1, 2], [2, 3, 1]] as const) {
  // … and one of them writes on before the merge of the three gets there.
  const { clock, a, b, more } = pair([ids[0], ids[1]], 300);
  const c = more(ids[2]);
  write(clock, a, A, 40);
  clock.at(2000, () => {
    sent(b, a, () => b.field.set(b.p, b.text.replace('dva', 'dva velké')));
    sent(c, a, () => c.field.set(c.p, c.text.replace('chodí', 'chodí zadním')));
    a.push();
    a.read();
  });
  clock.at(2100, () => {
    b.field.set(b.p, b.text.replace('velké', 'velké staré'));
    b.push();
  });
  clock.run();
  eq(`three people, one writes on, klienti ${ids.join('/')}: the words of all are in the note, nothing to decide`, [a.text, b.text === a.text, c.text === a.text, a.open.length], [`Kavárna má dva velké staré vchody${A}. Do sálu se chodí zadním dvorem.`, true, true, 0]);
}
for (const ids of [[1, 2, 3], [1, 3, 2], [3, 1, 2], [2, 3, 1]] as const) {
  // … or changes something else of the note, having an earlier text of the other one.
  const { clock, a, b, more } = pair([ids[0], ids[1]], 300);
  const c = more(ids[2]);
  write(clock, a, A, 40);
  clock.at(2000, () => {
    for (const x of sent(b, a, () => b.field.set(b.p, b.text.replace('dva', 'dva velké')))) Y.applyUpdate(c.e.doc, x, REMOTE_ORIGIN);
    c.read();
    sent(b, a, () => b.field.set(b.p, b.text.replace('velké', 'velké staré')));
    sent(c, a, () => (c.p.research!.notes[0].title = 'Kavárna U Jelena'));
    a.push();
    a.read();
  });
  clock.run();
  eq(`three people, an earlier text beside another change, klienti ${ids.join('/')}: the last text and the change are there`, [a.text, b.text === a.text, c.text === a.text, a.open.length, a.p.research!.notes[0].title], [`Kavárna má dva velké staré vchody${A}. Do sálu se chodí dvorem.`, true, true, 0, 'Kavárna U Jelena']);
}
for (const ids of [[1, 2, 3], [1, 3, 2], [3, 1, 2], [3, 2, 1], [2, 1, 3], [2, 3, 1]] as const) {
  for (const title of [false, true]) {
    // … one of them right where the user writes, the other one elsewhere – or with an earlier text of the first one.
    const { clock, a, b, more } = pair([ids[0], ids[1]], 3000);
    const c = more(ids[2]);
    write(clock, a, A, 40);
    const put = (t: string) => () => b.field.set(b.p, NOTE.slice(0, AT) + t + NOTE.slice(AT));
    clock.at(2000, () => {
      for (const x of sent(b, a, put(' i malé'))) if (title) Y.applyUpdate(c.e.doc, x, REMOTE_ORIGIN);
      if (title) {
        c.read();
        sent(b, a, put(' i malé okno'));
      }
      sent(c, a, () => (title ? (c.p.research!.notes[0].title = 'Kavárna U Jelena') : c.field.set(c.p, NOTE.replace('chodí', 'chodí zadním'))));
      a.push();
      a.read();
    });
    if (!title)
      clock.at(2100, () => {
        sent(b, a, put(' i malé okno'));
        a.push();
        a.read();
      });
    clock.run();
    eq(`three people, one at the same place, klienti ${ids.join('/')}${title ? ', an earlier text beside another change' : ''}: all of all is there`, [b.text === a.text, c.text === a.text, [A.trim(), 'i malé okno', ...(title ? [] : ['zadním'])].filter((w) => !texts(a).some((t) => t.includes(w))), a.open.length > 0, b.open.length === a.open.length, title ? a.p.research!.notes[0].title : ''], [true, true, [], true, true, title ? 'Kavárna U Jelena' : '']);
  }
}
// ---- An edit made before the connection was lost comes while the user writes on elsewhere in the note, or right there
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const same of [false, true]) {
    const { clock, a, b } = pair(ids, 300);
    [a, b][ids[0] - 1].waiting = [];
    b.field.set(b.p, NOTE.replace('chodí', 'chodí zadním'));
    b.push();
    write(clock, a, ' a za barem', 100);
    const rest = ' Vrchní spí.';
    clock.at(4500, () => void (same || (a.caret = a.text.length)));
    write(clock, a, rest, 170, 4600);
    clock.at(5400, () => [a, b].forEach((d) => d.waiting && d.online()));
    clock.run();
    const own = same ? `Kavárna má dva vchody a za barem${rest}. Do sálu se chodí zadním dvorem.` : `Kavárna má dva vchody a za barem. Do sálu se chodí zadním dvorem.${rest}`;
    eq(`an edit from before the connection was lost, klienti ${ids.join('/')}, ${same ? 'the same place' : 'another place'}: all of both in the note, nothing to decide`, [a.text, b.text === a.text, a.open.length, b.open.length, a.told.length], [own, true, 0, 0, 0]);
  }
}
for (const ids of [[1, 2], [2, 1]] as const) {
  // … and where the user writes now: a conflict – what they wrote before is in the note all the same.
  const { clock, a, b } = pair(ids, 300);
  [a, b][ids[0] - 1].waiting = [];
  b.field.set(b.p, `${NOTE} Zavírá se v deset.`);
  b.push();
  write(clock, a, ' a za barem', 100);
  clock.at(4500, () => void (a.caret = a.text.length));
  write(clock, a, ' Vrchní spí.', 170, 4600);
  clock.at(5400, () => [a, b].forEach((d) => d.waiting && d.online()));
  clock.run();
  eq(`an edit from before the connection was lost, klienti ${ids.join('/')}, a conflict: all of both is there`, [b.text === a.text, [' a za barem', 'Zavírá se v deset.', ' Vrchní spí.'].filter((w) => !texts(a).some((t) => t.includes(w)))], [true, []]);
}
// ---- An old edit of a third device comes over the collaborator's one the user has read, a letter not sent yet
for (const ids of [[1, 2, 3], [1, 3, 2], [3, 1, 2], [3, 2, 1], [2, 1, 3], [2, 3, 1]] as const) {
  // … in the middle of the collaborator's word: a conflict, all of what was there before is there still.
  const { clock, a, b, more } = pair([ids[0], ids[1]], 100);
  const c = more(ids[2]);
  c.waiting = [];
  c.field.set(c.p, NOTE.replace('chodí', 'chodí zadním'));
  c.push();
  clock.at(1500, () => {
    b.field.set(b.p, `${b.text.replace('dva', 'dva velké')} Zavírá se v deset.`);
    b.push();
  });
  clock.at(4500, () => void (a.caret = a.text.indexOf('velké') + 5));
  write(clock, a, 'ho', 170, 4600);
  clock.at(4650, () => a.receive(Y.encodeStateAsUpdate(c.e.doc)));
  clock.at(5400, () => c.online());
  clock.run();
  eq(`an old edit of a third device, a letter in the collaborator's word, klienti ${ids.join('/')}: nothing is lost`, [b.text === a.text, c.text === a.text, ['velké', 'velkého', 'zadním', 'Zavírá se v deset.'].filter((w) => !texts(a).some((t) => t.includes(w)))], [true, true, []]);
}
for (const ids of [[1, 2, 3], [3, 1, 2], [2, 3, 1]] as const) {
  const { clock, a, b, more } = pair([ids[0], ids[1]], 100);
  const c = more(ids[2]);
  c.waiting = [];
  c.field.set(c.p, NOTE.replace('chodí', 'chodí zadním'));
  c.push();
  write(clock, a, ' a za barem', 40);
  clock.at(1500, () => {
    b.field.set(b.p, b.text.replace('dva', 'dva velké'));
    b.push();
  });
  const rest = ' Vrchní spí.';
  clock.at(4500, () => void (a.caret = a.text.length));
  write(clock, a, rest, 170, 4600);
  clock.at(4650, () => a.receive(Y.encodeStateAsUpdate(c.e.doc)));
  clock.at(5400, () => c.online());
  clock.run();
  eq(`an old edit of a third device, klienti ${ids.join('/')}: the words of all are in the note, nothing to decide`, [a.text, b.text === a.text, c.text === a.text, a.open.length], [`Kavárna má dva velké vchody a za barem. Do sálu se chodí zadním dvorem.${rest}`, true, true, 0]);
}
// ---- The collaborator takes their version of a conflict while the user has just stopped writing: a choice, not an echo
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 100);
  write(clock, a, ' tam', 100);
  write(clock, b, ' i okno', 100, 50);
  clock.at(6000, () => void (a.caret = a.text.indexOf(' dvorem')));
  let chosen = '';
  write(clock, a, ' x', 100, 6100);
  clock.at(6700, () => {
    chosen = `${b.text} Zavřeno.`.replace(/ (tam|i okno)/, (w) => (w === ' tam' ? ' i okno' : ' tam'));
    b.field.set(b.p, chosen);
    b.push();
  });
  clock.run();
  eq(`the other version taken while the user has just written, klienti ${ids.join('/')}: it stays`, [a.text, b.text], [chosen, chosen]);
}
// ---- What the collaborator takes back meanwhile is taken back
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const [typing, old] of [[false, false], [true, false], [false, true], [true, true]] as const) {
    for (const [was, now, end] of [['dva', 'tři', true], [' Do sálu se chodí dvorem.', '', false], ['Kavárna', 'Kavárna U Jelena', true]] as const) {
      const { clock, a, b } = pair(ids, 300);
      a.caret = end ? NOTE.length : 'Kavárna'.length;
      // (The note may have a record not decided since long ago.)
      if (old) keepOverwritten(a.p, NOTE_PLACE, 'Starý text.', 'Jiný text.');
      a.push();
      write(clock, a, ' Vrchní spí.', 250);
      const edit = (text: string) => {
        if (typing) b['at'](NOTE_PLACE);
        const t = b.text;
        b.field.set(b.p, text);
        if (typing) b.together.typed(NOTE_PLACE, text, t);
        b.push();
      };
      clock.at(200, () => edit(b.text.replace(was, now)));
      clock.at(1900, () => edit(now ? b.text.replace(now, was) : `${b.text}${was}`));
      clock.run();
      const name = `„${was}“ changed and put back, klienti ${ids.join('/')}${typing ? ', written' : ''}${old ? ', an old record there' : ''}`;
      // (Half of the note gone: a conflict – nothing is lost.)
      if (!end || old) eq(`${name}: all of it is there`, [b.text === a.text, texts(a).some((t) => t.includes(was === 'dva' ? 'má dva vchody' : was)), texts(a).some((t) => t.includes(' Vrchní spí.'))], [true, true, true]);
      else eq(`${name}: it is there as it was, nothing to decide`, [a.text, b.text === a.text, a.open.length, b.open.length], [`${NOTE} Vrchní spí.`, true, 0, 0]);
    }
  }
}
// ---- The text of an old record is not lost when another conflict comes at the same place
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 60);
  const put = (d: Device, t: string) => {
    d.field.set(d.p, NOTE.slice(0, AT) + t + NOTE.slice(AT));
    d.push();
  };
  put(a, ' a za barem');
  put(b, ' i okno');
  b.waiting = [];
  clock.at(5_000, () => put(b, ' i okno na dvůr'));
  write(clock, a, ' tam', 200, 80_000);
  clock.at(80_500, () => b.online());
  clock.run();
  eq(`an old record and another conflict, klienti ${ids.join('/')}: all texts are there`, [a.text === b.text, [' a za barem', 'i okno na dvůr', ' tam'].filter((w) => !texts(a).some((t) => t.includes(w)))], [true, []]);
}
// ---- Saved once each, sent over the other's edit not read yet: no marker, one record
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 60);
  for (const [d, t, at] of [[a, A, 0], [b, B, 100]] as const)
    clock.at(at, () => {
      d.field.set(d.p, NOTE.slice(0, AT) + t + NOTE.slice(AT));
      d.changed();
    });
  clock.run();
  eq(`saved once each, klienti ${ids.join('/')}: one record with both texts whole, no marker`, [a.text === b.text, a.open.length, b.open.length, [A, B].map((t) => texts(a).some((x) => x.includes(t))), a.markers + b.markers], [true, 1, 1, [true, true], 0]);
}
// ---- A word being typed next to the same one is no conflict; two changes of one word are, whichever of the same ones it is
for (const [base, mine, theirs, both] of [
  ['staré piano a u okna', 'staré piano a a u okna', 'staré piano a bílé u okna', 'staré piano a a bílé u okna'],
  ['malý stůl', 'malý stůl velký stůl', 'malý stolek', null],
  ['u okna malý stůl', 'u okna malý stůl a u dveří malý stůl', 'u okna malý', null],
  ['[[Malý dům]]', '[[Malý dům]] [[Velký dům]]', '[[Malý domek]]', '[[Malý domek]] [[Velký dům]]'],
  ['malý stůl', 'malý stůl velký stůl', 'malý stůl s lampou', null],
  ['První.\n\nDruhý.', 'První. Dovětek\n\nDruhý.', 'První.\nN\nDruhý.', 'První. Dovětek\nN\nDruhý.'],
  ['První.\n\nDruhý.', 'První. Dovětek\n\nDruhý.', 'První. Kousek\n\nDruhý.', null],
] as const) {
  const [x, y] = [mergeTyped(base, mine, theirs), mergeTyped(base, theirs, mine)];
  eq(`„${base}“, „${mine}“ and „${theirs}“`, [x.text, x.other, y.text, y.other], both ? [both, undefined, both, undefined] : [mine, theirs, theirs, mine]);
}
eq('a link is one piece all the same', mergeTyped('[[Dům a zahrada]]', '[[Dům a a zahrada]]', '[[Dům a velká zahrada]]', true), { text: '[[Dům a a zahrada]]', other: '[[Dům a velká zahrada]]' });
// … on an empty line between two paragraphs, letter by letter
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 700, NOTES, 'První odstavec.\n\nDruhý odstavec.');
  [a.caret, b.caret] = [15, 16];
  write(clock, a, A, 170);
  write(clock, b, B.trim(), 210, 90);
  clock.run();
  eq(`an empty line between two paragraphs, klienti ${ids.join('/')}: both texts are there, nothing to decide`, [a.text, b.text === a.text, a.open.length, b.open.length], [`První odstavec.${A}\n${B.trim()}\nDruhý odstavec.`, true, 0, 0]);
}
// … in a title too, sent over the other's edit not read yet
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const first of [true, false]) {
    const was = 'Staré piano a u okna';
    const { clock, a, b } = pair(ids, 60, FIELDS[6]);
    a.p.meta.title = was;
    a.push();
    for (const [d, t, at] of [[a, ' a', first ? 1_000 : 1_100], [b, ' bílé', first ? 1_100 : 1_000]] as const)
      clock.at(at, () => {
        d.field.set(d.p, was.replace(' a ', ` a${t} `));
        d.changed();
      });
    clock.run();
    eq(`a title, a word next to the same one, klienti ${ids.join('/')}: both are there, nothing to decide`, [a.text, b.text, a.open.length, b.open.length], [...Array(2).fill('Staré piano a a bílé u okna'), 0, 0]);
  }
}
// ---- Two windows of one person: what the other one wrote is not lost either
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 300);
  for (const d of [a, b]) for (const id of ids) (d.watch.ancestors as unknown as { mine: Set<string> }).mine.add(String(id));
  write(clock, a, A, 170);
  write(clock, b, B, 210, 90);
  clock.run();
  eq(`two windows of one person, klienti ${ids.join('/')}: both texts are there, a record or two`, [a.text === b.text, [A, B].map((w) => texts(a).some((t) => t.includes(w))), a.open.length === 1 || a.open.length === 2], [true, [true, true], true]);
}
// ---- A note too long for a record
{
  const long = `${NOTE} ${'Slovo za slovem o kavárně. '.repeat(700)}`;
  const LONG: Field = { ...NOTES, name: 'dlouhá poznámka' };
  const { clock, a, b } = pair([2, 1], 300, LONG, long);
  write(clock, a, A, 170);
  write(clock, b, B, 210, 90);
  clock.run();
  const all = [a.text, ...a.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])];
  eq('Rešerše, text delší než záznam: both texts there, the same on both, a few records, no marker', [a.text === b.text, [A, B].map((t) => all.some((x) => x.includes(t))), a.open.length === b.open.length, a.open.length >= 1 && a.open.length <= 3 ? true : a.open.length, a.markers <= 1], [true, [true, true], true, true, true]);
}
// ---- At two places of one note: both texts are in it, nothing to decide
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const delay of [60, 300, 700]) {
    const { clock, a, b } = pair(ids, delay);
    b.caret = NOTE.length;
    write(clock, a, A, 170);
    write(clock, b, B, 210, 90);
    clock.run();
    eq(`Rešerše, dvě místa, klienti ${ids.join('/')}, zpoždění ${delay} ms: both texts in the note, no record, nothing said`, [a.text, b.text === a.text, a.open.map((c) => [c.kept, c.other]), b.open.length, a.told.length + b.told.length], [`Kavárna má dva vchody${A}. Do sálu se chodí dvorem.${B}`, true, [], 0, 0]);
  }
}
// ---- … and the other texts saved while they are written, the pictures and formatting of none of them in the way
for (const f of FIELDS) {
  const { clock, a, b } = pair([2, 1], 300, f);
  write(clock, a, A, 170);
  write(clock, b, B, 210, 90);
  clock.run();
  const all = [a.text, ...a.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])];
  eq(`${f.name}: one record, both texts whole, the same on both devices, usable`, [a.text === b.text, a.open.length, b.open.length, [A, B].map((t) => all.some((x) => x.includes(t))), a.markers, usable(a), usable(b)], [true, 1, 1, [true, true], 0, true, true]);
}

// ---- Nothing is ever lost: pauses, letters taken back, any delay and speed – every word is in the text or in the list
{
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
  const lost: string[] = [];
  let most = 0;
  const N = 40;
  let records = 0;
  for (let k = 0; k < N; k++) {
    const from = seed;
    const { clock, a, b } = pair(rnd(2) ? [1, 2] : [2, 1], k % 4 ? 60 + rnd(900) : 3000 + rnd(7000), k % 3 ? NOTES : FIELDS[k % FIELDS.length]);
    for (const [d, t] of [[a, A], [b, B]] as const) {
      let at = rnd(1500);
      for (const ch of t) {
        // A letter wrong, taken back; a pause between words.
        if (rnd(12) === 0 && ch !== ' ') {
          clock.at((at += 90 + rnd(200)), () => d.key(d.wrong));
          clock.at((at += 90 + rnd(200)), () => d.key('<'));
        }
        if (ch === ' ' && rnd(5) === 0) at += rnd(6000);
        // (… or on at the end of the note.)
        if (ch === ' ' && rnd(12) === 0) clock.at(at + 1, () => void (d.caret = d.text.length));
        clock.at((at += 90 + rnd(250)), () => d.key(ch));
      }
    }
    clock.run();
    const all = [a.text, ...a.open.flatMap((c) => [c.kept ?? '', c.other ?? ''])].join(' ').replace(/[xq]/g, '');
    // (A collaborator's text may come into the middle of a word being written, or take its place – the rest is written
    // into theirs then: the two parts of the word are there.)
    const ends = (i: number, w: string) => all.includes(` ${w.slice(0, i)}`) && (new RegExp(`${w.slice(i)}(?![\\p{L}])`, 'u').test(all) || (w.length - i > 1 && all.includes(w.slice(i))));
    const words = `${A}${B}`.split(' ').filter((w) => w.length > 2 && !all.includes(w) && ![...w].some((_, i) => i > 0 && ends(i, w)));
    if (words.length || a.text !== b.text || a.open.length !== b.open.length || a.markers + b.markers) lost.push(`${from}: ${JSON.stringify([words, a.text === b.text, a.open.length, b.open.length, a.markers, a.text])}`);
    most = Math.max(most, a.open.length);
    records += a.open.length;
  }
  eq(`${N} random writings at one place: every word of both is there, the same on both devices, no marker`, lost, []);
  // (Pauses let the text of one of them be replaced, wrong letters go into the other's text, a quarter of them is
  // delivered after 3 to 10 seconds: in doubt more records stay.)
  eq('… and a few records in the worst of them, three or so on average', [most <= 12 || most, records / N <= 3.5 || records / N], [true, true]);
}

/// ---- One's word and the other's right after its beginning, both with the same end (#800): the field has the beginning of
// the one and the end of the other – no whole word. It is in the list then.
{
  /** A word on its own in one of the texts. */
  const whole = (all: readonly string[], w: string) => all.some((t) => new RegExp(`(?<![\\p{L}\\p{N}])${w}(?![\\p{L}\\p{N}])`, 'u').test(t));
  const TEXT = 'Rybář stojí u řeky.';
  // (`alone`: nobody's window puts the records right – the shared document alone.)
  for (const [first, second, alone] of [[' žena', ' a Jana'], [' běžela', ' a křičela'], [' b41iy', ' c51iy'], [' spí', ' a bdí'], [' žena', ' a Jana', true], [' b41iy', ' c51iy', true]] as const) {
    const lost: string[] = [];
    let runs = 0;
    let records = 0;
    for (const ids of [[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1]] as const) {
      for (const delay of [40, 150]) {
        for (const seen of [first.length - 1, first.length - 2, 3]) {
          for (const off of [0, 60, 200, 480, null]) {
            const { clock, a, b, more } = pair([ids[0], ids[1]], delay, NOTES, TEXT);
            const c = more(ids[2]);
            for (const d of [a, b, c]) d.caret = TEXT.length;
            if (alone) for (const d of [a, b, c]) Object.assign(d.together, { typed: () => {}, before: () => {}, look: () => {}, isOver: () => false });
            write(clock, b, first, 170);
            // (The other one has just been shown so many letters of it.)
            const at = (seen - 1) * 170 + PUSH_MS + delay + 20;
            clock.at(at - 1, () => void (c.caret = c.text.length));
            write(clock, c, second, 160, at);
            if (off !== null) {
              clock.at(at + off, () => void (b.waiting = []));
              clock.at(at + off + 3_000, () => b.online());
            }
            clock.run();
            runs++;
            records = Math.max(records, a.open.length);
            const gone = [a, b, c].map((d) => [first, second.split(' ').pop()!].map((w) => w.trim()).filter((w) => !whole(texts(d), w)));
            if (gone.some((x) => x.length) || new Set([a, b, c].map((d) => d.text)).size > 1) lost.push(`${ids.join('/')} ${delay} ${seen} ${off}: ${JSON.stringify([gone, a.text, b.text, c.text, b.open.map((x) => [x.kept, x.other])])}`);
          }
        }
      }
    }
    eq(`„${first.trim()}“ and „${second.trim()}“ right after its beginning${alone ? ', the document alone' : ''}, ${runs} runs: both words whole in the field or in the list, the same text everywhere`, [lost.length, lost.slice(0, 3)], [0, []]);
    eq('… and few records', records <= 3 || records, true);
  }
}
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const delay of [60, 700]) {
    // The user parts their own word: nothing to tell – not when the other one writes elsewhere meanwhile either.
    const { clock, a, b } = pair(ids, delay);
    a.caret = b.caret = NOTE.length;
    write(clock, a, ' spolupráce', 170);
    clock.at(2_500, () => void (a.caret = a.text.indexOf('práce')));
    write(clock, a, ' ', 170, 2_600);
    clock.at(1_000, () => void (b.caret = AT));
    write(clock, b, ' vzadu', 200, 1_100);
    clock.run();
    eq(`one's own word parted, klienti ${ids.join('/')}, zpoždění ${delay} ms: no record, nothing said`, [a.text, b.text, a.open.length, b.open.length, a.told.length + b.told.length], [...Array(2).fill('Kavárna má dva vchody vzadu. Do sálu se chodí dvorem. spolu práce'), 0, 0, 0]);
  }
}

// ---- A sentence two others have seen and both rewrite without a connection (#800): theirs is the conflict, not the sentence
for (const ids of [[1, 2, 3], [3, 1, 2], [2, 3, 1], [3, 2, 1]] as const) {
  for (const seen of [true, false]) {
    const TEXT = 'Rybář stojí u řeky.';
    const { clock, a, b, more } = pair([ids[0], ids[1]], 100, NOTES, TEXT);
    const c = more(ids[2]);
    a.caret = TEXT.length;
    write(clock, a, ' Vzadu štěká pes', 170);
    // (Not seen: the last word came to one of them only after their edit.)
    const off = seen ? 6_000 : 2_500;
    clock.at(off, () => void (c.waiting = []));
    clock.at(6_000, () => void (b.waiting = []));
    const rewrite = (d: Device, was: string, now: string) => {
      const t = d.text;
      d.field.set(d.p, t.replace(was, now));
      d.together.typed(NOTE_PLACE, d.text, t);
      d.changed();
    };
    const was: string[] = [];
    clock.at(9_000, () => (was.push(b.text), rewrite(b, 'štěká', 'vrčí')));
    clock.at(10_000, () => (was.push(c.text), rewrite(c, 'štěká', 'kňučí')));
    clock.at(20_000, () => b.online());
    clock.at(21_000, () => c.online());
    clock.run();
    const name = `a sentence ${seen ? 'both others had seen' : 'one of the others had only a part of'}, rewritten by both, klienti ${ids.join('/')}`;
    const all = [a, b, c];
    eq(`${name}: the same everywhere, both texts of the others there`, [new Set(all.map((d) => d.text)).size, all.map((d) => ['vrčí', 'kňučí'].filter((w) => !texts(d).some((t) => t.includes(w))))], [1, [[], [], []]]);
    if (seen) {
      eq(`${name}: one record, none with the sentence`, [was, all.map((d) => d.open.length), texts(a).some((t) => t.includes('štěká'))], [Array(2).fill(`${TEXT} Vzadu štěká pes`), [1, 1, 1], false]);
      eq(`${name}: who wrote it is told nothing, the others once`, all.map((d) => d.told.length), [0, 1, 1]);
    } else eq(`${name}: the whole sentence is there`, all.map((d) => texts(d).some((t) => t.includes('štěká pes'))), [true, true, true]);
    eq(`${name}: ${seen ? 'known' : 'not known'} to both`, a.open.every((x) => a.watch.knew(x.id, NOTE_PLACE, `${TEXT} Vzadu štěká pes`)), seen);
  }
}

// … a letter written and taken back while the other one rewrites the word: the user's own conflict, told to them (#800)
for (const ids of [[1, 2], [2, 1]] as const) {
  const { clock, a, b } = pair(ids, 700);
  a.caret = b.caret = NOTE.length;
  write(clock, a, ` žena${a.wrong}<`, 170);
  clock.at(1_710, () => {
    const t = b.text;
    b.field.set(b.p, t.replace(`žena${a.wrong}`, 'muž'));
    b.together.typed(NOTE_PLACE, b.text, t);
    b.changed();
  });
  clock.run();
  eq(`a letter taken back, the word rewritten meanwhile, klienti ${ids.join('/')}: both are there, both told once`, [a.text === b.text, ['žena', 'muž'].filter((w) => !texts(a).some((t) => t.endsWith(w))), a.open.length, a.told.length, b.told.length], [true, [], 1, 1, 1]);
}

// ---- Rozpočet: the rate of one item, digit by digit
for (const ids of [[1, 2], [2, 1]] as const) {
  for (const delay of [60, 300, 700]) {
    for (const [what, second, third] of [['at once', 100, 900], ['within a second', 500, 1600], ['one after the other', 3000, 9000]] as const) {
      const { clock, a, b } = pair(ids, delay);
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

// ---- One value on the way to the other (15 and 157): neither is lost, whichever stays
for (const ids of [[1, 2], [2, 1]] as const) {
  // (Sooner than that B's 15 is written after A's was seen there: one value of both, 157 an ordinary edit of it.)
  for (const delay of [300, 700]) {
    const { clock, a, b } = pair(ids, delay);
    a.enter();
    b.enter();
    ['1', '15', '157'].forEach((v, i) => clock.at(i * 200, () => a.digits(v)));
    ['1', '15'].forEach((v, i) => clock.at(100 + i * 200, () => b.digits(v)));
    clock.at(8000, () => a.leave());
    clock.at(8100, () => b.leave());
    clock.run();
    const all = (d: Device) => new Set([String(d.rate), ...d.open.flatMap((c) => [c.kept, c.other])]);
    eq(`Rozpočet, 157 a 15, klienti ${ids.join('/')}, zpoždění ${delay} ms: both are there`, [a.rate === b.rate, ...[a, b].flatMap((d) => ['157', '15'].map((v) => all(d).has(v)))], [true, true, true, true, true]);
  }
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
