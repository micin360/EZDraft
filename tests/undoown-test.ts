// Zpět / Znovu of the workspaces next to a collaborator (#829, D-278): a step takes back only its own change. Every
// written text of Nástěnka, Záběry, Překlad and Natáčení: a collaborator writes before, after, around and into the place.
import { boardEntries, BoardHistory } from '../src/boardhistory';
import { scheduleEntries, ScheduleHistory } from '../src/schedulehistory';
import { shotEntries, ShotHistory } from '../src/shots';
import { applySharedBoard, newBeat } from '../src/story';
import { trEntries, TrHistory } from '../src/translation';
import { rebaseFields, rebaseJson } from '../src/undorebase';
import { CHRONO_LABEL_MAX, LINK_LABEL_MAX, newProject, SEQ_NAME_MAX, SHOT_DESC_MAX, SHOT_MOVE_MAX, SHOT_NAME_MAX, TRANSLATION_TEXT_MAX, type Project } from '../src/types';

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

// --- the shared function
const T1 = { t: 100 };
const f = (from: string, to: string, cur: string) => rebaseFields({ t: from }, { t: to }, { t: cur }, T1)?.t ?? null;
eq('a time changed by both is never a third one', f('14:00', '14:30', '15:00'), null);
eq('a shot number neither', f('12A', '12B', '13A'), null);
eq('a word with a digit next to other words: put together', f('Den 1 doma', 'Den 2 doma', 'Den 1 doma venku'), 'Den 2 doma venku');
eq('one word without digits: by the place', f('nejkrasnejsi', 'krasnejsi', 'nejkrasnejsich'), 'krasnejsich');
eq('the nearest word rewritten, and more elsewhere: not certain', f('a b c d e f', 'a b X d e f', 'z a b c Q e f g'), null);
eq('two words off is enough', f('a b c d e f', 'a b X d e f', 'z a b c d e Q'), 'z a b X d e Q');
eq('my several places with their one', f('a b c d e f g h', 'X b c d e f g Y', 'a b c d Q f g h'), 'X b c d Q f g Y');
eq('a field gone by the step goes', rebaseFields({ t: 'a', x: 1 }, { t: 'a' }, { t: 'b', x: 1 }, T1), { t: 'b' });
eq('a field of the prototype is no text', rebaseFields({ toString: 'a b c' }, { toString: 'a X c' }, { toString: 'a b c d' }, {}), null);
eq('added or deleted: null', [rebaseJson(undefined, '{}', '{}', T1), rebaseJson('{}', undefined, '{}', T1), rebaseJson('{}', '{}', undefined, T1)], [null, null, null]);
{
  const [a, b, c] = [{ t: 'a b' }, { t: 'x b' }, { t: 'a b c' }].map((x) => Object.freeze(x));
  rebaseFields(a, b, c, T1);
  eq('the inputs stay', [a.t, b.t, c.t], ['a b', 'x b', 'a b c']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
