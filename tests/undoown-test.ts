// Zpět / Znovu of the workspaces next to a collaborator (#829, D-278): a step takes back only its own change. Every
// written text of Nástěnka, Záběry, Překlad and Natáčení: a collaborator writes before, after, around and into the place.
import { boardEntries, BoardHistory } from '../src/boardhistory';
import { addNote, addRef, researchEntries, ResearchHistory, updateNote } from '../src/research';
import { scheduleEntries, ScheduleHistory } from '../src/schedulehistory';
import { shotEntries, ShotHistory } from '../src/shots';
import { applySharedBoard, newBeat } from '../src/story';
import { trEntries, TrHistory } from '../src/translation';
import { rebaseFields, rebaseJson } from '../src/undorebase';
import { CHRONO_LABEL_MAX, LINK_LABEL_MAX, newProject, RNOTE_QUOTE_MAX, RNOTE_TEXT_MAX, RNOTE_TITLE_MAX, SEQ_NAME_MAX, SHOT_DESC_MAX, SHOT_MOVE_MAX, SHOT_NAME_MAX, TRANSLATION_TEXT_MAX, type Project } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
type Rec = Record<string, unknown>;
type Done = 'ok' | 'skipped' | 'none';

/** One workspace with its history. */
interface App {
  p: Project;
  /** My edit = one step. */
  mine(f: (p: Project) => void): void;
  /** A collaborator's change arrives. */
  theirs(f: (p: Project) => void): void;
  step(dir: 'undo' | 'redo'): Done;
}

const project = (): Project => {
  const p = newProject([{ id: 's1', type: 'scene', text: 'INT. BYT - DEN' }, { id: 'a1', type: 'action', text: 'Text.' }]);
  const b = p.beatBoard;
  newBeat(b, 'lane1', 1, { title: 'X' });
  newBeat(b, 'lane2', 2, { title: 'Y' });
  const [x, y] = b.beats;
  b.canvas.links = { l1: { f: x.id, t: y.id } };
  b.canvas.seq = { q1: { a: b.acts[0].id, s: 0, l: 5 } };
  b.canvas.chrono = { [x.id]: { o: 'a' } };
  p.shots = [{ id: 'z1', sceneId: 's1', name: '', size: '', angle: '', move: '', description: '' }];
  p.translations = [{ id: 'en:a1', b: 'a1', l: 'en', text: '', h: 'h1' }];
  p.schedule.days = [{ id: 'd1', date: '', title: '', callTime: '', notes: '', items: [{ id: 'b1', isBanner: true, bannerKind: 'move', label: '', rank: 1 }] }];
  addNote(p, { title: 'T' });
  addRef(p, { title: 'T' });
  return p;
};

const board = (p: Project): App => {
  const h = new BoardHistory(100);
  h.reset(boardEntries(p.beatBoard));
  return {
    p,
    mine(f) {
      h.record();
      f(p);
      h.commit(boardEntries(p.beatBoard));
    },
    theirs(f) {
      const c = clone(p);
      f(c);
      applySharedBoard(p.beatBoard, c.beatBoard);
      h.external(boardEntries(p.beatBoard));
    },
    step(dir) {
      const r = h[dir](p.beatBoard);
      return !r ? 'none' : r.applied && !r.skipped ? 'ok' : 'skipped';
    },
  };
};
const plain = (p: Project, entries: () => unknown, h: { record(before: never): void; step(dir: 'undo' | 'redo'): Done; seal(): void }): App => ({
  p,
  mine(f) {
    const before = entries();
    f(p);
    h.record(before as never);
  },
  theirs(f) {
    f(p);
    h.seal();
  },
  step: (dir) => h.step(dir),
});
const shots = (p: Project): App => {
  const h = new ShotHistory();
  return plain(p, () => shotEntries(p), { record: (b) => h.record(b, p), step: (dir) => h[dir](p), seal: () => h.seal() });
};
const translation = (p: Project): App => {
  const h = new TrHistory();
  const now = () => trEntries(p, ['en:a1']);
  return plain(p, now, { record: (b) => void h.record(b, now()), step: (dir) => h[dir](p), seal: () => h.seal() });
};
const schedule = (p: Project): App => {
  const h = new ScheduleHistory();
  const scenes = new Set(['s1']);
  return plain(p, () => scheduleEntries(p.schedule), { record: (b) => h.record(b, p.schedule, 'krok', scenes, {}), step: (dir) => h.step(dir, p.schedule, scenes).r as Done, seal: () => h.seal() });
};

const research = (p: Project): App => {
  const h = new ResearchHistory();
  return plain(p, () => researchEntries(p), { record: (b) => void h.record(b, p), step: (dir) => h[dir](p), seal: () => h.seal() });
};

/** A written text: where it is, its longest length, another field of the same item, and the item's deletion. */
interface Text {
  name: string;
  app: (p: Project) => App;
  /** The item; undefined = it isn't there. */
  of: (p: Project) => Rec | undefined;
  key: string;
  max?: number;
  other: [string, unknown, unknown];
  drop: (p: Project) => void;
}
const rec = (x: unknown) => x as Rec | undefined;
const beat = (p: Project) => rec(p.beatBoard.beats.find((b) => b.laneId === 'lane1'));
const TEXTS: Text[] = [
  ...['title', 'text'].map((key): Text => ({ name: `karta: ${key}`, app: board, of: beat, key, other: ['length', 3, 7], drop: (p) => void (p.beatBoard.beats = p.beatBoard.beats.filter((b) => b.laneId !== 'lane1')) })),
  { name: 'akt', app: board, of: (p) => rec(p.beatBoard.acts[1]), key: 'name', other: ['color', '#111111', '#222222'], drop: (p) => void p.beatBoard.acts.splice(1) },
  { name: 'linka', app: board, of: (p) => rec(p.beatBoard.lanes[2]), key: 'name', other: ['color', '#111111', '#222222'], drop: (p) => void p.beatBoard.lanes.splice(2) },
  { name: 'popisek vazby', app: board, of: (p) => rec(p.beatBoard.canvas.links!.l1), key: 'l', max: LINK_LABEL_MAX, other: ['k', 'setup', 'jiny'], drop: (p) => void delete p.beatBoard.canvas.links!.l1 },
  { name: 'sekvence', app: board, of: (p) => rec(p.beatBoard.canvas.seq!.q1), key: 'n', max: SEQ_NAME_MAX, other: ['l', 6, 8], drop: (p) => void delete p.beatBoard.canvas.seq!.q1 },
  { name: 'popisek v chronologii', app: board, of: (p) => rec(Object.values(p.beatBoard.canvas.chrono!)[0]), key: 'l', max: CHRONO_LABEL_MAX, other: ['o', 'b', 'c'], drop: (p) => void (p.beatBoard.canvas.chrono = {}) },
  ...([['name', SHOT_NAME_MAX], ['move', SHOT_MOVE_MAX], ['description', SHOT_DESC_MAX]] as const).map(([key, max]): Text => ({ name: `záběr: ${key}`, app: shots, of: (p) => rec(p.shots![0]), key, max, other: ['size', 'ms', 'cu'], drop: (p) => void (p.shots = []) })),
  { name: 'překlad', app: translation, of: (p) => rec(p.translations![0]), key: 'text', max: TRANSLATION_TEXT_MAX, other: ['h', 'h2', 'h3'], drop: (p) => void (p.translations = []) },
  ...['title', 'notes'].map((key): Text => ({ name: `natáčecí den: ${key}`, app: schedule, of: (p) => rec(p.schedule.days[0]), key, other: ['date', '2027-01-02', '2027-01-03'], drop: (p) => void (p.schedule.days = []) })),
  ...([['title', RNOTE_TITLE_MAX], ['text', RNOTE_TEXT_MAX], ['quote', RNOTE_QUOTE_MAX]] as const).map(([key, max]): Text => ({ name: `rešerše: ${key}`, app: research, of: (p) => rec(p.research!.notes[0]), key, max, other: [key === 'title' ? 'quote' : 'title', 'ms', 'cu'], drop: (p) => void (p.research!.notes = []) })),
  { name: 'zdroj', app: research, of: (p) => rec(p.research!.refs[0]), key: 'title', other: ['year', '1999', '2001'], drop: (p) => void (p.research!.refs = []) },
  { name: 'oddělovač', app: schedule, of: (p) => rec(p.schedule.days[0]?.items[0]), key: 'label', other: ['bannerKind', 'lunch', 'note'], drop: (p) => void (p.schedule.days[0].items = []) },
];

const WAS = 'Ta jde pomalu domu sama';
const NOW = 'Ta jde rychle domu sama';
for (const T of TEXTS) {
  const start = (text = WAS) => {
    const p = project();
    T.of(p)![T.key] = text;
    const a = T.app(p);
    const put = (text: string) => (q: Project) => void (T.of(q)![T.key] = text);
    const get = () => T.of(p)?.[T.key] ?? '';
    return { a, put, get, p };
  };
  const both = (theirs: string, back: string, again: string, what: string) => {
    const { a, put, get } = start();
    a.mine(put(NOW));
    a.theirs(put(theirs));
    eq(`${T.name}: ${what} – Zpět`, [a.step('undo'), get()], ['ok', back]);
    eq(`${T.name}: ${what} – Znovu`, [a.step('redo'), get()], ['ok', again]);
  };
  both(NOW, WAS, NOW, 'nobody else');
  both(`A ${NOW}`, `A ${WAS}`, `A ${NOW}`, 'they wrote before it');
  both(`${NOW} tam`, `${WAS} tam`, `${NOW} tam`, 'they wrote after it');
  both(`A ${NOW} tam`, `A ${WAS} tam`, `A ${NOW} tam`, 'they wrote before and after it');

  const no = (theirs: string, what: string) => {
    const { a, put, get } = start();
    a.mine(put(NOW));
    a.theirs(put(theirs));
    eq(`${T.name}: ${what} – skipped, theirs stays`, [a.step('undo'), get(), a.step('undo')], ['skipped', theirs, 'none']);
  };
  no('Ta jde rychleji domu sama', 'they wrote into it');
  no('A Ta jde rychleji domu sama tam', 'they wrote into it and around');
  no('', 'they cleared the field');
  {
    const { a, put, get } = start();
    a.mine(put(NOW));
    a.theirs(put(WAS));
    eq(`${T.name}: they took it back themselves – nothing to undo`, [a.step('undo'), get()], ['skipped', WAS]);
  }
  {
    const { a, put, p } = start();
    a.mine(put(NOW));
    a.theirs(T.drop);
    eq(`${T.name}: they deleted the item – it stays deleted`, [a.step('undo'), T.of(p)?.[T.key] === NOW || T.of(p)?.[T.key] === WAS], ['skipped', false]);
  }
  {
    const { a, put, get } = start();
    a.mine(put(NOW));
    a.mine(put('Ta jde rychle domu znovu'));
    a.theirs(put('A Ta jde rychle domu znovu'));
    eq(`${T.name}: two steps back`, [a.step('undo'), get(), a.step('undo'), get(), a.step('undo')], ['ok', `A ${NOW}`, 'ok', `A ${WAS}`, 'none']);
    a.theirs(put(`Aha ${WAS}`));
    eq(`${T.name}: … and again, they wrote in between`, [a.step('redo'), get(), a.step('redo'), get(), a.step('redo')], ['ok', `Aha ${NOW}`, 'ok', 'Aha Ta jde rychle domu znovu', 'none']);
  }
  {
    // The step wrote the whole text: with theirs inside there is no place of its own.
    const { a, put, get } = start('');
    a.mine(put(NOW));
    a.theirs(put(`${NOW} tam`));
    eq(`${T.name}: written into an empty field, they went on`, [a.step('undo'), get()], ['skipped', `${NOW} tam`]);
  }
  // Znovu meets them as well.
  for (const [theirs, what] of [['Ta jde pomaleji domu sama', 'wrote into it'], ['', 'cleared the field']]) {
    const { a, put, get } = start();
    a.mine(put(NOW));
    a.step('undo');
    a.theirs(put(theirs));
    eq(`${T.name}: after Zpět they ${what} – Znovu skipped`, [a.step('redo'), get(), a.step('redo')], ['skipped', theirs, 'none']);
  }
  {
    const { a, put, p } = start();
    a.mine(put(NOW));
    a.step('undo');
    a.theirs(T.drop);
    eq(`${T.name}: after Zpět they deleted the item – Znovu skipped`, a.step('redo'), 'skipped');
  }
  const [k, v, w] = T.other;
  {
    const { a, put, get, p } = start();
    a.mine(put(NOW));
    a.theirs((q) => void (T.of(q)![k] = v));
    eq(`${T.name}: they changed another field – both stay right`, [a.step('undo'), get(), T.of(p)![k], a.step('redo'), get(), T.of(p)![k]], ['ok', WAS, v, 'ok', NOW, v]);
  }
  {
    const { a, put, get, p } = start();
    const was = T.of(p)![k];
    a.mine((q) => void (T.of(q)![k] = v));
    a.theirs(put(NOW));
    eq(`${T.name}: my other field, they wrote the text`, [a.step('undo'), T.of(p)![k] ?? null, get(), a.step('redo'), T.of(p)![k], get()], ['ok', was ?? null, NOW, 'ok', v, NOW]);
  }
  {
    const { a, p } = start();
    a.mine((q) => void (T.of(q)![k] = v));
    a.theirs((q) => void (T.of(q)![k] = w));
    eq(`${T.name}: the other field changed by both – theirs stays`, [a.step('undo'), T.of(p)![k]], ['skipped', w]);
  }
  if (T.max) {
    // Together at the limit: put back. One more: not, nothing is cut off.
    for (const over of [0, 1]) {
      const long = `Ta ${'x'.repeat(T.max - 16)} domu sama`;
      const { a, put, get } = start(long); // (max - 3 characters)
      a.mine(put('Ta x domu sama'));
      const theirs = `Ta x domu sama ${'y'.repeat(2 + over)}`;
      a.theirs(put(theirs));
      eq(`${T.name}: ${over ? 'longer than can be – skipped' : 'exactly the longest'}`, [a.step('undo'), get()], over ? ['skipped', theirs] : ['ok', `${long} yy`]);
    }
  }
}

// --- the board: two items in one step, one of them changed by both
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  a.mine(() => {
    b.beats[0].text = 'moje';
    b.beats[1].text = 'moje';
  });
  a.theirs((q) => void (q.beatBoard.beats.find((x) => x.id === b.beats[1].id)!.text = 'kolega'));
  const other = b.beats[1].id;
  eq('board: the other item of the step goes back, theirs stays', [a.step('undo'), b.beats.map((x) => [x.id === other, x.text])], ['skipped', [[false, ''], [true, 'kolega']]]);
}
// A link's end, a sequence's place: never put together from two
{
  const p = project();
  const a = board(p);
  const q1 = () => p.beatBoard.canvas.seq!.q1;
  a.mine(() => void (q1().s = 3));
  a.theirs((q) => void (q.beatBoard.canvas.seq!.q1.l = 9));
  eq('sequence: I moved it, they made it longer – skipped', [a.step('undo'), q1().s, q1().l], ['skipped', 3, 9]);
}
// A collaborator writes into a card while I drag it: Zpět takes back the drag only
{
  const { beatBoard: b } = project();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const x = b.beats[0];
  h.record();
  x.start = 5;
  h.commit(boardEntries(b));
  x.text = 'kolega';
  h.external(boardEntries(b), true);
  x.start = 8;
  h.commit(boardEntries(b));
  const r = h.undo(b)!;
  eq('a card dragged while they write: only the drag goes back', [r.skipped, b.beats[0].start, b.beats[0].text], [0, 1, 'kolega']);
  h.redo(b);
  eq('… and again', [b.beats[0].start, b.beats[0].text], [8, 'kolega']);
}
// Dragged into another line at another time, they change the time: the line goes back, the time stays theirs
{
  const { beatBoard: b } = project();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const x = b.beats[0];
  h.record();
  Object.assign(x, { start: 5, laneId: 'lane2' });
  h.commit(boardEntries(b));
  x.start = 20;
  h.external(boardEntries(b), true);
  x.start = 8;
  h.commit(boardEntries(b));
  h.undo(b);
  eq('a card both drag: the line is mine, the time theirs', [x.laneId, x.start], ['lane1', 20]);
}
// A card put into the chronology by a drag, they give it a label meanwhile
{
  const { beatBoard: b } = project();
  const id = b.beats[1].id;
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  h.record();
  b.canvas.chrono![id] = { o: 'm' };
  h.commit(boardEntries(b));
  b.canvas.chrono![id] = { o: 'm', l: 'kolega' };
  h.external(boardEntries(b), true);
  b.canvas.chrono![id] = { o: 'q', l: 'kolega' };
  h.commit(boardEntries(b));
  h.undo(b);
  eq('a card put into the chronology, labelled by them: the label stays', [b.canvas.chrono![id]?.o, b.canvas.chrono![id]?.l], ['m', 'kolega']);
}
// … and when they move it as well, Zpět goes to their place
{
  const { beatBoard: b } = project();
  const h = new BoardHistory(100);
  h.reset(boardEntries(b));
  const x = b.beats[0];
  h.record();
  x.start = 5;
  h.commit(boardEntries(b));
  x.start = 20;
  x.text = 'kolega';
  h.external(boardEntries(b), true);
  x.start = 8;
  h.commit(boardEntries(b));
  h.undo(b);
  eq('a card both drag: Zpět of mine leaves theirs', [b.beats[0].start, b.beats[0].text], [20, 'kolega']);
}

// What Zpět left to them, Znovu leaves too
{
  const p = project();
  const a = board(p);
  const c = () => p.beatBoard.beats[0];
  const was = 'Eva odejde. Adam zustane.';
  c().text = was;
  a.theirs(() => undefined);
  a.mine(() => void (c().text = 'Eva odejde. V noci prsi. Adam zustane.'));
  a.theirs((q) => void (q.beatBoard.beats[0].text = `V noci prsi. ${was}`));
  eq('a sentence they moved: Zpět skipped, Znovu does not write it twice', [a.step('undo'), a.step('redo'), c().text], ['skipped', 'none', `V noci prsi. ${was}`]);
}
{
  const p = project();
  const a = board(p);
  const c = () => p.beatBoard.beats[0];
  a.mine(() => {
    c().laneId = 'lane2';
    c().start = 20;
  });
  a.theirs((q) => void (q.beatBoard.beats[0].laneId = 'lane1'));
  eq('they took back one field: Zpět the other one', [a.step('undo'), c().laneId, c().start], ['ok', 'lane1', 1]);
  eq('… and Znovu only that too', [a.step('redo'), c().laneId, c().start], ['ok', 'lane1', 20]);
}
{
  const p = project();
  const a = board(p);
  a.mine(() => p.beatBoard.beats.forEach((x) => (x.color = '#111111')));
  a.theirs((q) => void (q.beatBoard.beats[1].color = '#222222'));
  a.step('undo');
  a.theirs((q) => void (q.beatBoard.beats[1].color = '#111111'));
  const colors = () => p.beatBoard.beats.map((x) => x.color);
  eq('two cards, one left to them: Znovu and Zpět leave it as well', [a.step('redo'), colors(), a.step('undo'), colors()], ['ok', ['#111111', '#111111'], 'ok', ['', '#111111']]);
}
{
  const p = project();
  const a = board(p);
  a.mine(() => void (p.beatBoard.beats[1].laneId = 'lane1'));
  a.theirs((q) => void (q.beatBoard.lanes = q.beatBoard.lanes.filter((l) => l.id !== 'lane2')));
  eq('a card is not put back into a line they deleted', [a.step('undo'), p.beatBoard.beats[1].laneId], ['skipped', 'lane1']);
}
{
  const p = project();
  const a = board(p);
  const l = () => p.beatBoard.canvas.links!.l1;
  const [x, y] = p.beatBoard.beats.map((b) => b.id);
  const z = newBeat(p.beatBoard, 'lane3', 3, { title: 'Z' }).id;
  a.theirs(() => undefined);
  a.mine(() => void (l().t = z));
  a.theirs((q) => void (q.beatBoard.canvas.links!.l1 = { f: y, t: z }));
  eq('a link: I moved one end, they the other – skipped', [a.step('undo'), l().f, l().t], ['skipped', y, z]);
  a.mine(() => void (l().k = 'setup'));
  a.theirs((q) => void (q.beatBoard.canvas.links!.l1 = { f: z, t: y, k: 'setup' }));
  eq('a link: my kind, they turned it round – both', [a.step('undo'), l().f, l().t, l().k ?? null, x === y], ['ok', z, y, null, false]);
}
// Several items in one step: shots and translations all or nothing
{
  const p = project();
  p.shots!.push({ ...p.shots![0], id: 'z2' });
  const a = shots(p);
  a.mine(() => p.shots!.forEach((s) => (s.size = 'ms')));
  a.theirs(() => void (p.shots![1].size = 'cu'));
  eq('shots: one of two changed by them – neither goes back', [a.step('undo'), p.shots!.map((s) => s.size)], ['skipped', ['ms', 'cu']]);
}
{
  const p = project();
  p.translations!.push({ ...p.translations![0], id: 'de:a1', l: 'de' });
  const h = new TrHistory();
  const now = () => trEntries(p, ['en:a1', 'de:a1']);
  const before = now();
  p.translations!.forEach((t) => (t.text = 'moje'));
  h.record(before, now());
  p.translations![1].text = 'kolega';
  eq('translations: one of two changed by them – neither goes back', [h.undo(p), p.translations!.map((t) => t.text)], ['skipped', ['moje', 'kolega']]);
}
{
  const p = project();
  const a = shots(p);
  for (const name of ['X', 'X ', 'X  auta', 'X  auta b']) a.mine(() => void (p.shots![0].name = name));
  eq('a space typed alone is a step like any other', [a.step('undo'), a.step('undo'), a.step('undo'), a.step('undo'), p.shots![0].name], ['ok', 'ok', 'ok', 'ok', '']);
}
// Spaces at the end are tidied away by loading and sharing: no change of anybody
{
  const p = project();
  const a = shots(p);
  const s = () => p.shots![0];
  a.mine(() => void (s().name = 'Prijezd '));
  a.mine(() => void (s().name = 'Prijezd auta'));
  a.step('undo');
  a.theirs(() => void (s().name = s().name.trim()));
  a.step('redo');
  eq('a pause after a space: both steps back', [a.step('undo'), a.step('undo'), s().name], ['ok', 'ok', '']);
  eq('… and again', [a.step('redo'), a.step('redo'), s().name], ['ok', 'ok', 'Prijezd auta']);
}

// Rešerše: the time of the last edit is nobody's conflict
{
  const p = project();
  const a = research(p);
  const n = () => p.research!.notes[0];
  updateNote(p, n().id, { text: WAS }, '2027-01-01T10:00:00.000Z');
  a.mine(() => void updateNote(p, n().id, { text: NOW }, '2027-01-01T11:00:00.000Z'));
  a.theirs(() => void updateNote(p, n().id, { text: `${NOW} tam` }, '2027-01-01T12:00:00.000Z'));
  eq('a note edited by both at other times: back', [a.step('undo'), n().text, n().updated], ['ok', `${WAS} tam`, '2027-01-01T12:00:00.000Z']);
}
// A card's place on the canvas is one value
{
  const p = project();
  const a = board(p);
  const [x] = p.beatBoard.beats.map((b) => b.id);
  p.beatBoard.canvas.pos![x] = { x: 1, y: 1 };
  a.theirs(() => undefined);
  a.mine(() => void (p.beatBoard.canvas.pos![x] = { x: 10, y: 10 }));
  a.theirs((q) => void (q.beatBoard.canvas.pos![x] = { x: 99, y: 10 }));
  eq('a card moved by both on the canvas: theirs stays', [a.step('undo'), p.beatBoard.canvas.pos![x]], ['skipped', { x: 99, y: 10 }]);
}
// A card the step would remove, written into by them: stays with everything that belongs to it
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  const id = b.beats[0].id;
  b.canvas.pos![id] = { x: 1, y: 1 };
  b.beats[0].image = 'data:image/png;base64,AAAA';
  a.theirs(() => undefined);
  a.mine(() => {
    b.beats.shift();
    delete b.canvas.pos![id];
    delete b.canvas.links!.l1;
    delete b.canvas.chrono![id];
  });
  a.step('undo');
  a.theirs((q) => void (q.beatBoard.beats.find((x) => x.id === id)!.text = 'kolega'));
  a.step('redo');
  const x = b.beats.find((c) => c.id === id);
  eq('a card deleted again, they wrote into it: stays with its picture, place, link and chronology', [x?.text, !!x?.image, !!b.canvas.pos![id], !!b.canvas.links!.l1, !!b.canvas.chrono![id]], ['kolega', true, true, true, true]);
}
// … but a link goes when the card at its other end goes
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  const [x, y] = b.beats.map((c) => c.id);
  a.mine(() => {
    b.beats = [];
    b.canvas.links = {};
    b.canvas.chrono = {};
  });
  a.step('undo');
  a.theirs((q) => void (q.beatBoard.beats.find((c) => c.id === x)!.text = 'kolega'));
  a.step('redo');
  eq('two cards deleted again, they wrote into one: no link to the other', [b.beats.map((c) => c.id), Object.keys(b.canvas.links!), x === y], [[x], [], false]);
}
// A deleted card whose line they deleted comes back into the first line; Znovu deletes it again
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  const id = b.beats[1].id;
  a.mine(() => {
    b.beats.pop();
    delete b.canvas.links!.l1;
  });
  a.theirs((q) => void (q.beatBoard.lanes = q.beatBoard.lanes.filter((l) => l.id !== 'lane2')));
  eq('a deleted card of a line they deleted: into the first line', [a.step('undo'), b.beats.find((x) => x.id === id)?.laneId], ['ok', 'lane1']);
  eq('… and Znovu', [a.step('redo'), b.beats.some((x) => x.id === id)], ['ok', false]);
}
// A card I only moved, they deleted it with the line it was in: stays deleted
{
  const p = project();
  const a = board(p);
  const id = p.beatBoard.beats[1].id;
  a.mine(() => void (p.beatBoard.beats[1].laneId = 'lane1'));
  a.theirs((q) => {
    q.beatBoard.beats.pop();
    delete q.beatBoard.canvas.links!.l1;
    q.beatBoard.lanes = q.beatBoard.lanes.filter((l) => l.id !== 'lane2');
  });
  eq('a moved card they deleted with its line: stays deleted', [a.step('undo'), p.beatBoard.beats.some((x) => x.id === id)], ['skipped', false]);
}
// A line deleted again, they put a card into it: stays where it is
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  const order = () => b.lanes.map((l) => l.id);
  const was = order();
  a.mine(() => void (b.lanes = b.lanes.filter((l) => l.id !== 'lane3')));
  a.step('undo');
  a.theirs((q) => void newBeat(q.beatBoard, 'lane3', 9, { title: 'K' }));
  eq('a line deleted again with their card in it: stays at its place, no step is left', [a.step('redo'), order(), a.step('undo')], ['skipped', was, 'none']);
}
// A line I added, they put a card into it: stays. Only my card in it: goes, the card back where it was.
for (const theirs of [true, false]) {
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  a.mine(() => {
    b.lanes = [...b.lanes, { id: 'nova', name: 'N', color: '#111111' }];
    b.beats[0].laneId = 'nova';
  });
  a.theirs((q) => void (theirs ? newBeat(q.beatBoard, 'nova', 9, { title: 'K' }) : (q.beatBoard.beats[0].text = 'kolega')));
  eq(`a line I added, ${theirs ? 'their card in it' : 'my card in it written into'}`, [a.step('undo'), b.lanes.some((l) => l.id === 'nova'), b.beats[0].laneId], [theirs ? 'skipped' : 'ok', theirs, 'lane1']);
}
// A line deleted with its cards moved by the same step comes back with them
{
  const p = project();
  const a = board(p);
  const b = p.beatBoard;
  a.mine(() => {
    b.beats[1].laneId = 'lane1';
    b.lanes = b.lanes.filter((l) => l.id !== 'lane2');
  });
  eq('a line I deleted myself comes back with its card', [a.step('undo'), b.lanes.some((l) => l.id === 'lane2'), b.beats[1].laneId], ['ok', true, 'lane2']);
}
// Rešerše: a title with a space at its end (being written) is no reason to refuse a step in the text
{
  const p = project();
  const a = research(p);
  const n = () => p.research!.notes[0];
  Object.assign(n(), { title: 'T ', text: WAS });
  a.mine(() => void (n().text = NOW));
  a.theirs(() => void (n().text = `${NOW} tam`));
  eq('a note with an untidy title: the text goes back', [a.step('undo'), n().text], ['ok', `${WAS} tam`]);
}
// Natáčení: two days in one step, all or nothing
{
  const p = project();
  p.schedule.days.push({ ...clone(p.schedule.days[0]), id: 'd2', items: [] });
  const a = schedule(p);
  a.mine(() => p.schedule.days.forEach((d) => (d.callTime = '07:00')));
  a.theirs(() => void (p.schedule.days[1].callTime = '09:00'));
  eq('schedule: one of two days changed by them – neither goes back', [a.step('undo'), p.schedule.days.map((d) => d.callTime)], ['skipped', ['07:00', '09:00']]);
}

// --- the shared function
const T1 = { t: 100 };
const f = (from: string, to: string, cur: string) => rebaseFields({ t: from }, { t: to }, { t: cur }, T1)?.t ?? null;
eq('a time changed by both is never a third one', f('14:00', '14:30', '15:00'), null);
eq('a shot number neither', f('12A', '12B', '13A'), null);
eq('a sum with spaces neither', [f('20 000 Kc', '10 000 Kc', '20 500 Kc'), f('2 3/8 strany', '1 3/8 strany', '2 5/8 strany'), f('3. 5.', '4. 5.', '3. 6.')], [null, null, null]);
eq('one of two same lines deleted by them: not certain which', f('rychle jde\nrychle jde', 'pomalu jde\nrychle jde', 'rychle jde'), null);
eq('… and one added', f('a x\nq\nb y', 'a x\nq\nc y', 'a x\na x\nq\nb y'), 'a x\na x\nq\nc y');
eq('the nearest word on the left rewritten: not certain', f('a b c d e f', 'a b X d e f', 'z a Q c d e f g'), null);
eq('two numbers side by side neither', f('2h 30m', '1h 30m', '2h 45m'), null);
eq('a number between two changed words is in nobody’s way', f('jen 5 lidi', 'asi 5 lidi', 'jen 5 osob'), 'asi 5 osob');
eq('a word and a number next to it', f('bezi 5 krat', 'jde 5 krat', 'bezi 6 krat'), 'jde 6 krat');
eq('a number and a word next to it', f('Den 2 doma', 'Den 1 doma', 'Den 2 venku'), 'Den 1 venku');
eq('two numbers with a word between', f('2 lidi a 3 psi', '1 lidi a 3 psi', '2 lidi a 4 psi'), '1 lidi a 4 psi');
eq('a word with a digit next to other words: put together', f('Den 1 doma', 'Den 2 doma', 'Den 1 doma venku'), 'Den 2 doma venku');
eq('one word without digits: by the place', f('nejkrasnejsi', 'krasnejsi', 'nejkrasnejsich'), 'krasnejsich');
eq('the nearest word rewritten, and more elsewhere: not certain', f('a b c d e f', 'a b X d e f', 'z a b c Q e f g'), null);
eq('two words off is enough', f('a b c d e f', 'a b X d e f', 'z a b c d e Q'), 'z a b X d e Q');
eq('my several places with their one', f('a b c d e f g h', 'X b c d e f g Y', 'a b c d Q f g h'), 'X b c d Q f g Y');
eq('a field gone by the step goes', rebaseFields({ t: 'a', x: 1 }, { t: 'a' }, { t: 'b', x: 1 }, T1), { t: 'b' });
eq('… not left there empty', Object.keys(rebaseFields({ t: 'a', x: 1 }, { t: 'a' }, { t: 'b', x: 1 }, T1)!), ['t']);
eq('a field of the prototype is no text', rebaseFields({ toString: 'a b c' }, { toString: 'a X c' }, { toString: 'a b c d' }, {}), null);
eq('added or deleted: null', [rebaseJson(undefined, '{}', '{}', T1), rebaseJson('{}', undefined, '{}', T1), rebaseJson('{}', '{}', undefined, T1)], [null, null, null]);
{
  const [a, b, c] = [{ t: 'a b' }, { t: 'x b' }, { t: 'a b c' }].map((x) => Object.freeze(x));
  rebaseFields(a, b, c, T1);
  eq('the inputs stay', [a.t, b.t, c.t], ['a b', 'x b', 'a b c']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
