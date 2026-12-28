// Zpět / Znovu of the Natáčení (#830, D-273): every edit of the plan undone and redone exactly (what goes to the
// shared document is the same as before it), with a collaborator's change of something else kept – and, when they
// changed the same thing, refused with the reason and nothing written. Two devices over the real shared document.
import * as Y from 'yjs';
import { projectEntries, REMOTE_ORIGIN, SyncEngine } from '../src/cloud/engine';
import { addBanner, addDay, BANK, moveStrip as move, removeDay } from '../src/schedule';
import { scheduleEntries, ScheduleHistory, stepText, WHY } from '../src/schedulehistory';
import { newProject, type Project, type ShootingSchedule } from '../src/types';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
type S = ShootingSchedule;

const base = (): Project => {
  const p = newProject(['s1', 's2', 's3', 's4', 's5', 's6'].flatMap((id) => [{ id, type: 'scene' as const, text: `INT. ${id} - DEN` }, { id: `a${id}`, type: 'action' as const, text: 'Text.' }]));
  p.schedule.days = [
    { id: 'd1', date: '2027-01-01', title: 'T1', callTime: '07:00', notes: 'N1', items: [{ id: 'x1', sceneId: 's1', rank: 1 }, { id: 'x2', sceneId: 's2', rank: 2, pageCountEighths: 5 }, { id: 'b1', isBanner: true, bannerKind: 'lunch', label: '12:30', rank: 3 }, { id: 'x3', sceneId: 's3', rank: 4 }] },
    { id: 'd2', date: '', title: '', callTime: '08:00', notes: '', items: [{ id: 'x4', sceneId: 's4', rank: 1 }] },
    { id: 'd3', date: '', title: 'T3', callTime: '', notes: '', items: [] },
  ];
  return p;
};
const scenesOf = (p: Project) => new Set(p.blocks.filter((b) => b.type === 'scene').map((b) => b.id));
const cloud = (p: Project) => JSON.stringify([...projectEntries(p)].filter(([k]) => /^(sdays|strips)\//.test(k)).sort());
const day = (s: S, id: string) => s.days.find((d) => d.id === id);
const at = (s: S, id: string) => day(s, id)?.items.map((x) => x.sceneId ?? x.id);
const item = (s: S, id: string) => s.days.flatMap((d) => d.items).find((x) => x.id === id);

/** What the edit moves, as the view tells it. */
let moving: string | undefined;
const moveStrip = (s: S, id: string, to: string, i: number) => {
  moving = s.days.flatMap((d) => d.items).find((x) => x.id === id || x.sceneId === id)?.id;
  return move(s, id, to, i);
};
/** ▲ / ▼ of a day, `by` places. */
const shift = (s: S, id: string, by: number) => {
  moving = id;
  const i = s.days.findIndex((d) => d.id === id);
  s.days.splice(i + by, 0, ...s.days.splice(i, 1));
};

class App {
  e = new SyncEngine();
  p!: Project;
  h = new ScheduleHistory();
  push() {
    this.e.pushBlocks(this.p.blocks);
    this.e.pushData(this.p);
  }
  read() {
    this.p = clone(this.e.read(base()));
  }
  do(label: string, f: (s: S) => unknown, group?: string) {
    const before = scheduleEntries(this.p.schedule);
    moving = undefined;
    f(this.p.schedule);
    this.h.record(before, this.p.schedule, label, scenesOf(this.p), { group, moved: moving });
    this.push();
  }
  step(dir: 'undo' | 'redo') {
    const r = this.h.step(dir, this.p.schedule, scenesOf(this.p));
    this.push();
    return stepText(dir, r, (id) => id.slice(1));
  }
}
const sync = (a: App, b: App) => {
  for (const [x, y] of [[a, b], [b, a]]) Y.applyUpdate(y.e.doc, Y.encodeStateAsUpdate(x.e.doc, Y.encodeStateVector(y.e.doc)), REMOTE_ORIGIN);
  a.read();
  b.read();
  a.h.seal();
  b.h.seal();
};
const pair = (): [App, App] => {
  const [a, b] = [new App(), new App()];
  a.p = base();
  a.push();
  Y.applyUpdate(b.e.doc, Y.encodeStateAsUpdate(a.e.doc), REMOTE_ORIGIN);
  a.read();
  b.read();
  return [a, b];
};
const same = (a: App, b: App) => cloud(a.p) === cloud(b.p);

/** Every edit the Natáčení can make; `other`: a collaborator's change of something else, `clash`: of the same thing. */
interface Kind {
  name: string;
  f: (s: S) => unknown;
  other: (s: S) => unknown;
  stays: (s: S) => unknown;
  clash: (s: S) => unknown;
  why: string;
}
const note = (id: string) => (s: S) => void (day(s, id)!.notes = 'kolega');
const noteOf = (id: string) => (s: S) => day(s, id)?.notes;
const drop = (id: string) => (s: S) => s.days.forEach((d) => (d.items = d.items.filter((x) => x.id !== id)));
const KINDS: Kind[] = [
  { name: 'přidání dne', f: (s) => (addDay(s).id = 'dN'), other: note('d1'), stays: noteOf('d1'), clash: (s) => moveStrip(s, 's5', 'dN', 0), why: WHY.added },
  { name: 'smazání dne', f: (s) => removeDay(s, 'd1'), other: note('d2'), stays: noteOf('d2'), clash: () => {}, why: '' },
  { name: 'pořadí dnů', f: (s) => shift(s, 'd3', -2), other: note('d3'), stays: noteOf('d3'), clash: (s) => shift(s, 'd3', 1 - s.days.findIndex((d) => d.id === 'd3')), why: WHY.order },
  { name: 'datum', f: (s) => (day(s, 'd1')!.date = '2027-02-02'), other: note('d1'), stays: noteOf('d1'), clash: (s) => (day(s, 'd1')!.date = '2027-03-03'), why: WHY.changed },
  { name: 'název dne', f: (s) => (day(s, 'd1')!.title = 'Nový'), other: note('d1'), stays: noteOf('d1'), clash: (s) => removeDay(s, 'd1'), why: WHY.dayGone },
  { name: 'sraz', f: (s) => (day(s, 'd1')!.callTime = '05:00'), other: note('d1'), stays: noteOf('d1'), clash: (s) => (day(s, 'd1')!.callTime = '06:00'), why: WHY.changed },
  { name: 'poznámky', f: (s) => (day(s, 'd1')!.notes = 'Déšť'), other: (s) => (day(s, 'd1')!.title = 'kolega'), stays: (s) => day(s, 'd1')!.title, clash: (s) => (day(s, 'd1')!.notes = 'Slunce'), why: WHY.changed },
  { name: 'scéna z banky do dne', f: (s) => moveStrip(s, 's5', 'd1', 1), other: (s) => moveStrip(s, 's6', 'd1', 5), stays: (s) => at(s, 'd1')!.includes('s6'), clash: (s) => moveStrip(s, 's5', 'd3', 0), why: WHY.changed },
  { name: 'scéna mezi dny', f: (s) => moveStrip(s, 's2', 'd2', 0), other: (s) => moveStrip(s, 's6', 'd1', 0), stays: (s) => at(s, 'd1')![0], clash: (s) => moveStrip(s, 's2', 'd3', 0), why: WHY.changed },
  { name: 'pořadí ve dni', f: (s) => moveStrip(s, 's1', 'd1', 2), other: (s) => moveStrip(s, 's6', 'd1', 4), stays: (s) => at(s, 'd1')!.includes('s6'), clash: (s) => moveStrip(s, 's1', 'd1', 3), why: WHY.order },
  { name: 'scéna do banky', f: (s) => moveStrip(s, 's2', BANK, 0), other: (s) => moveStrip(s, 's6', 'd1', 0), stays: (s) => at(s, 'd1')![0], clash: (s) => moveStrip(s, 's2', 'd3', 0), why: WHY.elsewhere },
  { name: 'přidání oddělovače', f: (s) => (addBanner(day(s, 'd1')!, 'move').id = 'bN'), other: note('d1'), stays: noteOf('d1'), clash: (s) => (item(s, 'bN')!.label = 'do lesa'), why: WHY.changed },
  { name: 'přesun oddělovače', f: (s) => moveStrip(s, 'b1', 'd2', 1), other: (s) => (item(s, 'b1')!.label = '13:00'), stays: (s) => item(s, 'b1')!.label, clash: drop('b1'), why: WHY.stripGone },
  { name: 'text oddělovače', f: (s) => (item(s, 'b1')!.label = '14:00'), other: (s) => moveStrip(s, 'b1', 'd3', 0), stays: (s) => at(s, 'd3'), clash: (s) => (item(s, 'b1')!.label = '15:00'), why: WHY.changed },
  { name: 'smazání oddělovače', f: drop('b1'), other: (s) => moveStrip(s, 's6', 'd1', 0), stays: (s) => at(s, 'd1')![0], clash: (s) => removeDay(s, 'd1'), why: WHY.dayGone },
  { name: 'ruční délka', f: (s) => (item(s, 'x1')!.pageCountEighths = 9), other: (s) => moveStrip(s, 's1', 'd3', 0), stays: (s) => at(s, 'd3'), clash: (s) => (item(s, 'x1')!.pageCountEighths = 4), why: WHY.changed },
  { name: 'délka podle scénáře', f: (s) => delete item(s, 'x2')!.pageCountEighths, other: (s) => moveStrip(s, 's2', 'd3', 0), stays: (s) => at(s, 'd3'), clash: (s) => (item(s, 'x2')!.pageCountEighths = 4), why: WHY.changed },
];

for (const k of KINDS) {
  // Alone: exactly back and exactly again, twice.
  const [a, b] = pair();
  const was = cloud(a.p);
  a.do(k.name, k.f);
  const now = cloud(a.p);
  eq(`${k.name}: something changed`, was === now, false);
  const got: unknown[] = [];
  for (let i = 0; i < 2; i++) {
    got.push(a.step('undo'), cloud(a.p) === was);
    if (i) sync(a, b);
    got.push(a.step('redo'), cloud(a.p) === now);
  }
  eq(`${k.name}: Zpět and Znovu exactly`, got, [`Zpět: ${k.name}`, true, `Znovu: ${k.name}`, true, `Zpět: ${k.name}`, true, `Znovu: ${k.name}`, true]);
  sync(a, b);
  eq(`${k.name}: the collaborator has the same`, [same(a, b), cloud(b.p) === now], [true, true]);

  // A collaborator changed something else: undone, theirs stays.
  const [c, d] = pair();
  c.do(k.name, k.f);
  sync(c, d);
  d.do('kolega', k.other);
  sync(c, d);
  const theirs = k.stays(c.p.schedule);
  eq(`${k.name} + jiná změna kolegy: Zpět`, c.step('undo'), `Zpět: ${k.name}`);
  eq(`${k.name} + jiná změna kolegy: jejich zůstala`, k.stays(c.p.schedule), theirs);
  sync(c, d);
  eq(`${k.name} + jiná změna kolegy: oba mají totéž`, same(c, d), true);
  eq(`${k.name} + jiná změna kolegy: Znovu`, [c.step('redo'), k.stays(c.p.schedule)], [`Znovu: ${k.name}`, theirs]);

  // A collaborator changed the same thing: nothing written, the reason said; the step is used up.
  if (!k.why) continue;
  const [e, f] = pair();
  e.do(k.name, k.f);
  sync(e, f);
  f.do('kolega', k.clash);
  sync(e, f);
  const before = cloud(e.p);
  eq(`${k.name} × kolega: odmítnuto s důvodem`, e.step('undo'), `Nejde vrátit: ${k.name} – ${k.why}.`);
  eq(`${k.name} × kolega: nic se nezměnilo`, cloud(e.p) === before, true);
  eq(`${k.name} × kolega: krok je pryč`, [e.step('undo'), e.step('redo')], [null, null]);
}

// The same for Znovu, and the step before a refused one is still there.
for (const [name, why] of Object.entries({ 'datum': WHY.changed, 'název dne': WHY.dayGone, 'sraz': WHY.changed, 'poznámky': WHY.changed, 'scéna z banky do dne': WHY.elsewhere, 'scéna mezi dny': WHY.changed, 'pořadí ve dni': WHY.order, 'pořadí dnů': WHY.order, 'text oddělovače': WHY.changed, 'přesun oddělovače': WHY.stripGone, 'smazání oddělovače': WHY.stripGone, 'ruční délka': WHY.changed, 'délka podle scénáře': WHY.changed })) {
  const k = KINDS.find((x) => x.name === name)!;
  const [a, b] = pair();
  a.do('dřív', (s) => (day(s, 'd2')!.title = 'dřív'));
  a.do(name, k.f);
  a.step('undo');
  sync(a, b);
  b.do('kolega', k.clash);
  sync(a, b);
  const before = cloud(a.p);
  eq(`Znovu ${name} × kolega: odmítnuto, nic se nezměnilo`, [a.step('redo'), cloud(a.p) === before], [`Nejde zopakovat: ${name} – ${why}.`, true]);
  eq(`Znovu ${name} × kolega: krok před ním zůstal`, a.step('undo'), 'Zpět: dřív');
}

// A deleted day: everything it had; what was planned elsewhere or deleted from the script meanwhile is never doubled.
{
  const [a, b] = pair();
  const was = clone(day(a.p.schedule, 'd1'));
  a.do('smazání dne 1', (s) => removeDay(s, 'd1'));
  sync(a, b);
  eq('its scenes are in the bank', a.p.schedule.days.map((d) => d.id), ['d2', 'd3']);
  a.step('undo');
  sync(a, b);
  eq('the day is back with its fields, scenes, order, length and separator, in its place', [clone(day(b.p.schedule, 'd1')), b.p.schedule.days.map((d) => d.id)], [was, ['d1', 'd2', 'd3']]);
  a.step('redo');
  sync(a, b);
  b.do('kolega', (s) => moveStrip(s, 's2', 'd3', 0));
  b.p.blocks = b.p.blocks.filter((x) => x.id !== 's3');
  b.push();
  sync(a, b);
  eq('back without the scene planned elsewhere and the one deleted, said', a.step('undo'), 'Zpět: smazání dne 1. Scény zařazené mezitím jinam zůstaly tam: 2. Scény, které už ve scénáři nejsou, se nevrátily (počet: 1).');
  eq('… each scene once', [at(a.p.schedule, 'd1'), at(a.p.schedule, 'd3')], [['s1', 'b1'], ['s2']]);
  sync(a, b);
  eq('… also at the collaborator', [at(b.p.schedule, 'd1'), at(b.p.schedule, 'd3')], [['s1', 'b1'], ['s2']]);
  eq('Znovu deletes the day again, theirs stays', [a.step('redo'), a.p.schedule.days.map((d) => d.id), at(a.p.schedule, 'd3')], ['Znovu: smazání dne 1', ['d2', 'd3'], ['s2']]);
  eq('… and Zpět once more', [a.step('undo'), at(a.p.schedule, 'd1'), at(a.p.schedule, 'd3')], ['Zpět: smazání dne 1', ['s1', 'b1'], ['s2']]);
}
// Znovu of the deletion never takes what a collaborator put into the day, or their order; what they took out stays out.
for (const [name, f, why] of [
  ['přidaná scéna', (s: S) => moveStrip(s, 's5', 'd1', 0), WHY.added],
  ['upravený oddělovač', (s: S) => (item(s, 'b1')!.label = 'x'), WHY.added],
  ['upravená poznámka', note('d1'), WHY.changed],
  ['jiné pořadí', (s: S) => moveStrip(s, 's3', 'd1', 0), WHY.order],
] as const) {
  const [a, b] = pair();
  a.do('smazání dne 1', (s) => removeDay(s, 'd1'));
  a.step('undo');
  sync(a, b);
  b.do('kolega', f as (s: S) => unknown);
  sync(a, b);
  eq(`Znovu smazání dne × ${name}`, [a.step('redo'), a.p.schedule.days.length], [`Nejde zopakovat: smazání dne 1 – ${why}.`, 3]);
}
{
  const [a, b] = pair();
  a.do('smazání dne 1', (s) => removeDay(s, 'd1'));
  a.step('undo');
  sync(a, b);
  b.do('kolega', (s) => moveStrip(s, 's2', 'd2', 0));
  b.do('kolega', (s) => moveStrip(s, 's1', BANK, 0));
  sync(a, b);
  eq('Znovu smazání dne, z něhož kolega scény odebral', [a.step('redo'), at(a.p.schedule, 'd2'), a.p.schedule.days.length], ['Znovu: smazání dne 1', ['s2', 's4'], 2]);
  eq('… Zpět vrátí jen to, co v něm bylo', [a.step('undo'), at(a.p.schedule, 'd1'), at(a.p.schedule, 'd2')], ['Zpět: smazání dne 1', ['b1', 's3'], ['s2', 's4']]);
}

// A scene deleted from the script meanwhile is not planned again; one missing already then comes back as it was.
{
  const [a, b] = pair();
  a.do('vrácení scény 2 do banky', (s) => moveStrip(s, 's2', BANK, 0));
  sync(a, b);
  b.p.blocks = b.p.blocks.filter((x) => x.id !== 's2');
  b.push();
  sync(a, b);
  eq('the scene is no more in the script', a.step('undo'), `Nejde vrátit: vrácení scény 2 do banky – ${WHY.noScene}.`);
  a.p.blocks = a.p.blocks.filter((x) => x.id !== 's1');
  a.push();
  a.do('odebrání smazané scény', drop('x1'));
  eq('a strip of a scene missing already then', [a.step('undo'), at(a.p.schedule, 'd1')], ['Zpět: odebrání smazané scény', ['s1', 'b1', 's3']]);
}
// Placed from the bank, then moved within the day by a collaborator: their place is not lost by Zpět.
{
  const [a, b] = pair();
  a.do('přesun', (s) => moveStrip(s, 's5', 'd1', 0));
  sync(a, b);
  b.do('kolega', (s) => moveStrip(s, 's5', 'd1', 3));
  sync(a, b);
  eq('a strip the collaborator placed elsewhere in the day', [a.step('undo'), at(a.p.schedule, 'd1')], [`Nejde vrátit: přesun – ${WHY.order}.`, ['s1', 's2', 'b1', 's5', 's3']]);
  a.do('přesun', (s) => moveStrip(s, 's6', 'd1', 1));
  sync(a, b);
  b.do('kolega', (s) => moveStrip(s, 's1', 'd1', 4));
  sync(a, b);
  eq('another strip moved by them over it: undone', [a.step('undo'), at(a.p.schedule, 'd1')], ['Zpět: přesun', ['s2', 'b1', 's5', 's1', 's3']]);
}
// Znovu into a day a collaborator deleted.
{
  const [a, b] = pair();
  a.do('přesun', (s) => moveStrip(s, 's5', 'd3', 0));
  a.step('undo');
  sync(a, b);
  b.do('kolega', (s) => removeDay(s, 'd3'));
  sync(a, b);
  eq('Znovu into a deleted day', a.step('redo'), `Nejde zopakovat: přesun – ${WHY.dayGone}.`);
}
// Days added by a collaborator keep their place when the order of days is undone.
{
  const [a, b] = pair();
  a.do('posunutí', (s) => shift(s, 'd2', -1));
  sync(a, b);
  b.do('kolega', (s) => (addDay(s).id = 'dK'));
  sync(a, b);
  eq('a day added meanwhile', [a.step('undo'), a.p.schedule.days.map((d) => d.id)], ['Zpět: posunutí', ['d1', 'd2', 'd3', 'dK']]);
}
// A plan of an older file has no ranks: back in the same order, nothing but the moved strip is written.
{
  const a = new App();
  a.p = base();
  for (const d of a.p.schedule.days) for (const x of d.items) delete x.rank;
  a.do('mezi dny', (s) => moveStrip(s, 's1', 'd2', 1));
  a.do('ve dni', (s) => moveStrip(s, 's3', 'd1', 0));
  a.do('smazání', (s) => removeDay(s, 'd1'));
  for (let i = 0; i < 3; i++) a.step('undo');
  const order = () => a.p.schedule.days.map((d) => d.items.map((x) => x.id));
  const grow = () => a.p.schedule.days.every((d) => d.items.every((x, i) => !i || x.rank! > d.items[i - 1].rank!));
  const first = base().schedule.days.map((d) => d.items.map((x) => x.id));
  eq('without ranks: the same order, ranks that grow', [order(), grow()], [first, true]);
  for (let i = 0; i < 3; i++) a.step('redo');
  for (let i = 0; i < 3; i++) a.step('undo');
  eq('… also after Znovu', [order(), grow()], [first, true]);
}
// What a collaborator did meanwhile beside the step (G4): their strips keep their day, place and rank.
{
  /** The strips of the shared document `f` writes. */
  const wrote = (a: App, f: () => unknown): string[] => {
    const [was, m] = [new Map(projectEntries(a.p)), a];
    f();
    const now = projectEntries(m.p);
    return [...new Set([...was.keys(), ...now.keys()])].filter((k) => k.startsWith('strips/') && was.get(k) !== now.get(k)).map((k) => k.slice(7)).sort();
  };
  const meet = (mine: (s: S) => unknown, theirs: (s: S) => unknown): [App, App] => {
    const [a, b] = pair();
    a.do('krok', mine);
    sync(a, b);
    b.do('kolega', theirs);
    sync(a, b);
    return [a, b];
  };
  // Reordered in the day, then moved to another day by them – with the very same rank (0).
  {
    const [a] = meet((s) => moveStrip(s, 's3', 'd1', 0), (s) => moveStrip(s, 's3', 'd2', 0));
    const was = cloud(a.p);
    eq('a reordered scene they moved to another day', [a.step('undo'), cloud(a.p) === was], [`Nejde vrátit: krok – ${WHY.moved}.`, true]);
  }
  {
    const [a] = meet((s) => moveStrip(s, 's3', 'd1', 0), (s) => moveStrip(s, 's3', BANK, 0));
    eq('… or back to the bank', a.step('undo'), `Nejde vrátit: krok – ${WHY.stripGone}.`);
  }
  {
    const [a] = meet((s) => shift(s, 'd1', 1), (s) => removeDay(s, 'd1'));
    eq('a moved day they deleted', a.step('undo'), `Nejde vrátit: krok – ${WHY.dayGone}.`);
  }
  // A strip they put between two others stays between them.
  {
    const [a, b] = meet((s) => moveStrip(s, 's1', 'd1', 3), (s) => moveStrip(s, 's5', 'd1', 1));
    const w = wrote(a, () => a.step('undo'));
    eq('theirs stays behind its neighbour, only the moved strip is written', [at(a.p.schedule, 'd1'), w], [['s1', 's2', 's5', 'b1', 's3'], ['x1']]);
    sync(a, b);
    eq('… at both', at(b.p.schedule, 'd1'), at(a.p.schedule, 'd1'));
  }
  {
    const [a] = meet((s) => shift(s, 'd1', 2), (s) => (s.days.splice(1, 0, { ...clone(s.days[0]), id: 'dK', items: [] })));
    a.step('undo');
    eq('a day they put between two others', a.p.schedule.days.map((d) => d.id), ['d1', 'd2', 'dK', 'd3']);
  }
  {
    const [a] = meet((s) => moveStrip(s, 's1', 'd1', 3), (s) => moveStrip(s, 's3', 'd1', 0));
    eq('another strip they moved: undone, theirs stays', [a.step('undo'), at(a.p.schedule, 'd1')], ['Zpět: krok', ['s1', 's3', 's2', 'b1']]);
  }
  // Their strip at the place (and rank) of the one that comes back.
  {
    const [a] = meet((s) => moveStrip(s, 's2', BANK, 0), (s) => moveStrip(s, 's5', 'd1', 1));
    const w = wrote(a, () => a.step('undo'));
    eq('the same rank: theirs is not written', [at(a.p.schedule, 'd1'), w], [['s1', 's2', 's5', 'b1', 's3'], ['x2']]);
  }
  // Only taken out of a day whose ranks are not valid: nothing else there is written.
  {
    const a = new App();
    a.p = base();
    a.do('krok', (s) => moveStrip(s, 's5', 'd1', 4));
    item(a.p.schedule, 'x2')!.rank = 1;
    const id = day(a.p.schedule, 'd1')!.items[4].id;
    eq('a strip taken out: only it is written', wrote(a, () => a.step('undo')), [id]);
  }
  // Put at the same rank (2) as in the day before, then placed elsewhere in the day by them.
  {
    const [a] = meet((s) => moveStrip(s, 's2', 'd2', 1), (s) => moveStrip(s, 's2', 'd2', 0));
    eq('the same rank in both days: their place is known', [a.step('undo'), at(a.p.schedule, 'd2')], [`Nejde vrátit: krok – ${WHY.order}.`, ['s2', 's4']]);
  }
  // A separator of a deleted day that lives on in another one; a scene elsewhere that is no more in the script.
  {
    const a = new App();
    a.p = base();
    a.do('krok', (s) => removeDay(s, 'd1'));
    day(a.p.schedule, 'd3')!.items.push({ id: 'b1', isBanner: true, bannerKind: 'lunch', label: '12:30', rank: 1 }, { id: 'zz', sceneId: 's3', rank: 2 });
    a.p.blocks = a.p.blocks.filter((x) => x.id !== 's3');
    eq('a separator moved elsewhere is not doubled', [a.step('undo'), at(a.p.schedule, 'd1'), at(a.p.schedule, 'd3')], ['Zpět: krok. Scény, které už ve scénáři nejsou, se nevrátily (počet: 1). Oddělovače přesunuté mezitím jinam zůstaly tam (počet: 1).', ['s1', 's2'], ['b1', 's3']]);
  }
  // Two neighbours changed places: the one moved is known, also when they moved the same one on.
  {
    const [a] = meet((s) => shift(s, 'd1', 1), (s) => shift(s, 'd1', 1));
    eq('▼ of the same day by both', [a.step('undo'), a.p.schedule.days.map((d) => d.id)], [`Nejde vrátit: krok – ${WHY.order}.`, ['d2', 'd3', 'd1']]);
    const [c, d] = pair();
    c.do('krok', (s) => shift(s, 'd2', -1));
    c.step('undo');
    sync(c, d);
    d.do('kolega', (s) => shift(s, 'd2', 1));
    sync(c, d);
    eq('… and Znovu of ▲', [c.step('redo'), c.p.schedule.days.map((x) => x.id)], [`Nejde zopakovat: krok – ${WHY.order}.`, ['d1', 'd3', 'd2']]);
  }
  {
    const a = new App();
    a.p = base();
    for (const x of day(a.p.schedule, 'd1')!.items) delete x.rank;
    a.do('krok', (s) => moveStrip(s, 's1', 'd1', 1));
    moveStrip(a.p.schedule, 's1', 'd1', 3); // a collaborator's
    eq('neighbours without ranks', [a.step('undo'), at(a.p.schedule, 'd1')], [`Nejde vrátit: krok – ${WHY.order}.`, ['s2', 'b1', 's3', 's1']]);
  }
  // Two steps of one scene, its neighbour moved by them: its new rank is not taken for their move.
  for (const [name, second] of [['into another day', (s: S) => moveStrip(s, 's5', 'd2', 0)], ['in the day', (s: S) => moveStrip(s, 's5', 'd1', 4)]] as const) {
    const [a, b] = pair();
    a.do('první', (s) => moveStrip(s, 's5', 'd1', 1));
    a.do('druhý', second);
    sync(a, b);
    b.do('kolega', (s) => moveStrip(s, 's1', 'd1', 2));
    sync(a, b);
    const got = [a.step('undo'), a.step('undo'), at(a.p.schedule, 'd1')!.includes('s5'), at(a.p.schedule, 'd2')!.includes('s5')];
    eq(`two steps of a scene, the second ${name}`, got, ['Zpět: druhý', 'Zpět: první', false, false]);
    eq(`… and Znovu of both`, [a.step('redo'), a.step('redo'), a.step('undo'), a.step('undo')], ['Znovu: první', 'Znovu: druhý', 'Zpět: druhý', 'Zpět: první']);
  }
  // A day numbered anew by a later step of ours, their strip moved over the scene: it is still where we put it.
  {
    const a = new App();
    a.p = base();
    a.do('první', (s) => moveStrip(s, 's5', 'd1', 1)); // rank 1.5, then 2
    item(a.p.schedule, 'b1')!.rank = 2;
    a.do('druhý', (s) => moveStrip(s, 's6', 'd1', 0));
    a.step('undo');
    const d1 = day(a.p.schedule, 'd1')!;
    d1.items.push(...d1.items.splice(0, 1).map((x) => ({ ...x, rank: 99 }))); // a collaborator's move of s1
    eq('numbered anew by our own later step', [a.step('undo'), at(a.p.schedule, 'd1')], ['Zpět: první', ['s2', 'b1', 's3', 's1']]);
  }
  // They moved the same strip, though it stands at the same number again.
  {
    const [a] = meet((s) => moveStrip(s, 's1', 'd1', 1), (s) => (moveStrip(s, 's2', 'd1', 3), moveStrip(s, 's1', 'd1', 1)));
    eq('the same number among the others', [a.step('undo'), at(a.p.schedule, 'd1')], [`Nejde vrátit: krok – ${WHY.order}.`, ['b1', 's1', 's3', 's2']]);
    const [c, d] = meet((s) => moveStrip(s, 's1', 'd1', 3), (s) => moveStrip(s, 's3', 'd1', 0));
    c.step('undo');
    sync(c, d);
    d.do('kolega', (s) => moveStrip(s, 's1', 'd1', 2));
    sync(c, d);
    const was = cloud(c.p);
    eq('… for Znovu too', [c.step('redo'), cloud(c.p) === was], [`Nejde zopakovat: krok – ${WHY.order}.`, true]);
  }
  {
    const [a, b] = pair();
    a.do('čtvrtý den', (s) => (addDay(s).id = 'd4'));
    a.do('krok', (s) => shift(s, 'd1', 1));
    sync(a, b);
    b.do('kolega', (s) => (shift(s, 'd1', 2), shift(s, 'd4', -1)));
    sync(a, b);
    eq('a day they moved along with another one', [a.step('undo'), a.p.schedule.days.map((d) => d.id)], [`Nejde vrátit: krok – ${WHY.order}.`, ['d2', 'd4', 'd3', 'd1']]);
  }
  // Its neighbour went away: it goes where it stands among the most of the others, never after the neighbour.
  {
    const [a] = meet((s) => removeDay(s, 'd1'), (s) => shift(s, 'd2', 1));
    eq('the first day comes back as the first one', [a.step('undo'), a.p.schedule.days.map((d) => d.id)], ['Zpět: krok', ['d1', 'd3', 'd2']]);
    const [c] = meet((s) => moveStrip(s, 's1', 'd1', 2), (s) => moveStrip(s, 's2', 'd1', 3));
    eq('the first scene is the first one again', [c.step('undo'), at(c.p.schedule, 'd1')], ['Zpět: krok', ['s1', 'b1', 's3', 's2']]);
    const [e] = meet((s) => shift(s, 'd1', 1), (s) => shift(s, 'd2', 2));
    eq('it is there already: nothing done, and nothing said as done', [e.step('undo'), e.p.schedule.days.map((d) => d.id)], [`Nejde vrátit: krok – ${WHY.changed}.`, ['d1', 'd3', 'd2']]);
  }
  // Their strip stands at its old rank: it gets another one, and its earlier step knows it.
  {
    const [a, b] = pair();
    a.do('první', (s) => moveStrip(s, 's5', 'd1', 1));
    a.do('druhý', (s) => moveStrip(s, 's5', 'd2', 0));
    sync(a, b);
    b.do('kolega', (s) => moveStrip(s, 's6', 'd1', 1));
    sync(a, b);
    eq('another rank for its old place, the earlier step goes as well', [a.step('undo'), at(a.p.schedule, 'd1'), a.step('undo'), at(a.p.schedule, 'd1')], ['Zpět: druhý', ['s1', 's5', 's6', 's2', 'b1', 's3'], 'Zpět: první', ['s1', 's6', 's2', 'b1', 's3']]);
  }
  // They moved the scene; the day numbered anew by us gives it by chance the number our step had.
  {
    const [a, b] = pair();
    a.do('první', (s) => moveStrip(s, 's1', 'd1', 3)); // rank 5
    sync(a, b);
    b.do('kolega', (s) => moveStrip(s, 's1', 'd1', 2)); // 3.5
    a.do('druhý', (s) => moveStrip(s, 's5', 'd1', 2)); // 3.5 too
    a.do('třetí', (s) => moveStrip(s, 's6', 'd1', 2));
    sync(a, b);
    a.do('čtvrtý', (s) => moveStrip(s, 's4', 'd1', 0));
    eq('the number of our step by chance', [item(a.p.schedule, 'x1')!.rank, a.step('undo'), a.step('undo'), a.step('undo'), a.step('undo'), at(a.p.schedule, 'd1')], [5, 'Zpět: čtvrtý', 'Zpět: třetí', 'Zpět: druhý', `Nejde vrátit: první – ${WHY.order}.`, ['s2', 'b1', 's1', 's3']]);
  }
  // A strip whose place in our step is no more known comes back alone: it still gets a number.
  {
    const a = new App();
    a.p = base();
    const items = () => day(a.p.schedule, 'd1')!.items;
    a.do('do banky', (s) => moveStrip(s, 's2', BANK, 0));
    a.do('smazání', (s) => removeDay(s, 'd1'));
    a.step('undo');
    for (const x of items()) x.rank = 0; // collaborators', at once
    a.step('undo');
    a.step('redo');
    day(a.p.schedule, 'd3')!.items = items().splice(0, 2); // a collaborator's
    eq('always a number', [a.step('redo'), a.step('undo')?.slice(0, 14), at(a.p.schedule, 'd1'), items().every((x) => Number.isFinite(x.rank))], ['Znovu: smazání', 'Zpět: smazání.', ['s3'], true]);
  }
  // The same rank in two days: a new one in the second is no news for the step in the first.
  {
    const [a, b] = pair();
    a.do('do banky', (s) => moveStrip(s, 's2', BANK, 0));
    a.do('první', (s) => moveStrip(s, 's5', 'd1', 1));
    a.do('druhý', (s) => moveStrip(s, 's5', 'd2', 1));
    a.step('undo');
    sync(a, b);
    b.do('kolega', (s) => (moveStrip(s, 's6', 'd2', 1), moveStrip(s, 's1', 'd1', 2)));
    sync(a, b);
    eq('the same rank in two days', [a.step('redo'), a.step('undo'), a.step('undo'), a.step('redo'), a.step('redo'), at(a.p.schedule, 'd2')!.includes('s5')], ['Znovu: druhý', 'Zpět: druhý', 'Zpět: první', 'Znovu: první', 'Znovu: druhý', true]);
  }
  // Two strips with the same rank elsewhere in the day (put there at once by both): not written.
  {
    const a = new App();
    a.p = base();
    a.do('krok', (s) => moveStrip(s, 's2', BANK, 0));
    item(a.p.schedule, 'b1')!.rank = 4;
    eq('others that only stand there are not numbered anew', wrote(a, () => a.step('undo')), ['x2']);
  }
  // Elsewhere, and in the Odkladiště since: it has no number to say.
  eq('a scene without a number', stepText('undo', { r: 'ok', label: 'krok', elsewhere: ['s1'], noScene: [], separators: 0 }, () => ''), 'Zpět: krok. Scény zařazené mezitím jinam zůstaly tam (počet: 1).');
  // They did the same: nothing done, nothing said as done.
  {
    const [a] = meet((s) => moveStrip(s, 's1', 'd2', 0), (s) => moveStrip(s, 's1', 'd1', 0));
    eq('they moved it back already', a.step('undo'), `Nejde vrátit: krok – ${WHY.changed}.`);
  }
  // Undone into a day they reordered: Znovu goes as well.
  {
    const [a] = meet((s) => moveStrip(s, 's2', 'd2', 0), (s) => moveStrip(s, 's1', 'd1', 2));
    eq('Zpět and Znovu over their order', [a.step('undo'), at(a.p.schedule, 'd1'), a.step('redo'), at(a.p.schedule, 'd1')], ['Zpět: krok', ['s2', 'b1', 's3', 's1'], 'Znovu: krok', ['b1', 's3', 's1']]);
  }
}
// Two strips with no room between their ranks: the order holds, the ranks grow.
{
  const a = new App();
  a.p = base();
  const d1 = day(a.p.schedule, 'd1')!;
  a.do('do banky', (s) => moveStrip(s, 's2', BANK, 0));
  d1.items.find((x) => x.id === 'b1')!.rank = 1 + 1e-9;
  day(a.p.schedule, 'd1')!.items.find((x) => x.id === 'x3')!.rank = 1.5;
  a.step('undo');
  const r = day(a.p.schedule, 'd1')!.items.map((x) => x.rank!);
  eq('no room for the old place: the day is numbered anew', [at(a.p.schedule, 'd1'), r], [['s1', 's2', 'b1', 's3'], [1, 2, 3, 4]]);
}

// Alone, no step is ever refused: moved to the very same rank, the day numbered anew twice, any edits in a row.
{
  const a = new App();
  a.p = base();
  const l = day(a.p.schedule, 'd1')!.items;
  [1, 1, 1.5, 2].forEach((r, i) => (l[i].rank = r));
  a.do('krok', (s) => moveStrip(s, 'b1', 'd1', 1));
  eq('the same rank after the day was numbered anew', [item(a.p.schedule, 'b1')!.rank, a.step('undo'), at(a.p.schedule, 'd1'), a.step('redo'), at(a.p.schedule, 'd1')], [1.5, 'Zpět: krok', ['s1', 's2', 'b1', 's3'], 'Znovu: krok', ['s1', 'b1', 's2', 's3']]);
}
{
  const a = new App();
  a.p = base();
  const was = scheduleEntries(a.p.schedule);
  const orders = () => a.p.schedule.days.map((d) => d.items.map((x) => x.sceneId ?? x.id));
  const first = orders();
  a.do('první', (s) => moveStrip(s, 's4', 'd1', 2));
  const squeeze = () => {
    for (let i = 0; i < 34; i++) a.do('střídání', (s) => moveStrip(s, i % 2 ? 's5' : 's6', 'd1', 1));
  };
  squeeze();
  a.do('na začátek', (s) => addBanner(day(s, 'd1')!, 'note', '', 0));
  squeeze();
  let n = 0;
  while (/^Zpět/.test(a.step('undo') ?? '')) n++;
  eq('numbered anew twice: all undone', [n, orders(), was.size > 0], [70, first, true]);
}
{
  let seed = 830;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const bad: unknown[] = [];
  for (let run = 0; run < 150; run++) {
    const a = new App();
    a.push = () => {}; // (the shared document has its own tests above)
    a.p = base();
    for (const d of a.p.schedule.days) for (const x of d.items) {
      if (run % 3 === 1) delete x.rank;
      if (run % 3 === 2) x.rank = 1 + rnd(3) / 2;
    }
    const shape = () => JSON.stringify(a.p.schedule.days.map((d) => ({ ...d, items: d.items.map(({ rank: _r, ...x }) => x) })));
    const states = [shape()];
    for (let i = 0; i < 14; i++) {
      const s = a.p.schedule;
      const d = s.days[rnd(s.days.length)];
      const kind = rnd(9);
      a.do(`${kind}`, (x) => {
        if (kind === 0) addDay(x);
        else if (kind === 1 && x.days.length > 1) removeDay(x, d.id);
        else if (kind === 2) shift(x, d.id, x.days.indexOf(d) ? -1 : Math.min(1, x.days.length - 1));
        else if (kind === 3) addBanner(d, 'note');
        else if (kind === 4 && d.items.length) drop(d.items[rnd(d.items.length)].id)(x);
        else if (kind === 5) moveStrip(x, `s${1 + rnd(6)}`, BANK, 0);
        else moveStrip(x, `s${1 + rnd(6)}`, d.id, rnd(d.items.length + 1));
      });
      if (shape() !== states[states.length - 1]) states.push(shape());
    }
    for (const dir of ['undo', 'redo', 'undo'] as const) {
      const want = dir === 'undo' ? states.slice(0, -1).reverse() : states.slice(1);
      want.forEach((w, i) => {
        const said = a.step(dir);
        if (!said || /^Nejde/.test(said) || shape() !== w) bad.push([run, dir, i, said]);
      });
      if (a.step(dir) !== null) bad.push([run, dir, 'one more']);
    }
  }
  eq('any edits in a row: every one undone, redone and undone exactly', bad.slice(0, 5), []);
}

// Steps of the history: a group (a date saved with every digit) is one, sealed it is not; a new edit ends Znovu.
{
  const a = new App();
  a.p = base();
  const set = (v: string) => a.do('datum', (s) => (day(s, 'd1')!.date = v), 'date:d1');
  set('0002-01-01');
  set('2028-01-01');
  a.step('undo');
  eq('one step for a date being written', day(a.p.schedule, 'd1')!.date, '2027-01-01');
  a.step('redo');
  eq('… Znovu to the last one', day(a.p.schedule, 'd1')!.date, '2028-01-01');
  a.h.clear();
  set('2028-02-02');
  a.h.seal();
  set('2028-03-03');
  a.step('undo');
  eq('left between: two steps', [day(a.p.schedule, 'd1')!.date, a.h.canUndo, a.h.canRedo], ['2028-02-02', true, true]);
  a.do('název', (s) => (day(s, 'd1')!.title = 'X'));
  eq('a new edit ends Znovu', a.h.canRedo, false);
  a.do('nic', (s) => (day(s, 'd1')!.title = 'X'));
  a.step('undo');
  eq('an edit that changed nothing is no step', day(a.p.schedule, 'd1')!.title, 'T1');
  a.h.clear();
  set('2029-01-01');
  set('2028-02-02');
  eq('back at the same date: no step', a.h.canUndo, false);
  set('2029-01-01');
  day(a.p.schedule, 'd1')!.date = '2030-01-01'; // a collaborator's
  set('2031-01-01');
  a.step('undo');
  eq('a collaborator’s change between never joins', day(a.p.schedule, 'd1')!.date, '2030-01-01');
  a.h.clear();
  eq('another project: nothing to undo, nothing said', [a.step('undo'), a.step('redo')], [null, null]);
  for (let i = 0; i < 205; i++) a.do('název', (s) => (day(s, 'd1')!.title = `n${i}`));
  let n = 0;
  while (a.step('undo')) n++;
  eq('at most 200 steps', n, 200);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
