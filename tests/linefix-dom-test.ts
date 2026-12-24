// #196, D-132: one list of story lines in the views. A card in another line than its main scene is said
// (the inspector, the panel of scenes) and put right by one click either way – one undo step; the Beat
// Board's lines changed from another view (the Nástěnka's legend) are one step of its history; deleting
// a line asks where its cards and scenes go; the Nástěnka's last line can't be deleted and its changes of
// the lines are said with „Zpět“. The real BeatBoard, Sidebar and Board in a DOM.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
if (typeof (globalThis as { ResizeObserver?: unknown }).ResizeObserver === 'undefined') {
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
}
const { BeatBoard } = await import('../src/beatboard');
const { Sidebar } = await import('../src/sidebar');
const { Board } = await import('../src/board');
const { getScenes } = await import('../src/scenes');
const { newProject, laneOf, plotMirror, sceneKey } = await import('../src/types');
const { newBeat, sceneLineMismatch, addLane } = await import('../src/story');
const { closeContextMenu } = await import('../src/contextmenu');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// A project: scene s1 in A-linka (its old id 'a'), scene s2 in B-linka; a card of s1 in B-linka (lane2).
const p = newProject([
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a' },
  { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC', color: 'b' },
]);
const data = p.beatBoard;
const card = newBeat(data, 'lane2', 2, { title: 'Setkání', sceneId: 's1' });
let blocks = p.blocks;
const scenes = () => getScenes(blocks, undefined, data.lanes);

// ------------------------------------------------------------------ the rule
eq('mismatch: the card\'s main scene is in another (known) line', sceneLineMismatch(data, card, scenes())?.id, 'lane1');
eq('… none in the same line (by alias), none without a main scene or with a scene without a line', [
  sceneLineMismatch(data, { ...card, laneId: 'lane1' }, scenes()),
  sceneLineMismatch(data, { ...card, sceneId: undefined }, scenes()),
  sceneLineMismatch(data, card, [{ id: 's1' }]),
  sceneLineMismatch(data, card, [{ id: 's1', color: 'gone' }]),
], [undefined, undefined, undefined, undefined]);

// ------------------------------------------------------------------ the Beat Board's inspector
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
let changes = 0;
const sceneWrites: [string, string][] = [];
let undone = 0;
const bb = new BeatBoard(
  host,
  {
    change: () => changes++,
    openScene: () => {},
    exportTeam: () => {},
    toggleSplit: () => {},
    createScene: () => null,
    sceneLine: (sid, key) => {
      sceneWrites.push([sid, key]);
      blocks = blocks.map((b) => (b.id === sid ? { ...b, color: key } : b));
      return () => {
        undone++;
        blocks = blocks.map((b) => (b.id === sid ? { ...b, color: 'a' } : b));
      };
    },
  },
  bar,
);
bb.load(data);
bb.setContext({ scenes: scenes(), blocks, pageSize: 'a4' });
bb.setVisible(true);
await settle();
bb.revealBeat(card.id);
await settle();
const fix = () => host.querySelector<HTMLElement>('.bb-linefix');
eq('the inspector says it: both lines named', fix()?.querySelector('p')?.textContent, 'Scéna 1 je v lince „A-linka“, kartička v lince „B-linka“.');
const btns = () => [...(fix()?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
eq('… with both ways', btns().map((b) => b.textContent), ['Dát kartičku do linky „A-linka“', 'Dát scéně linku „B-linka“']);
btns()[0].click();
await settle();
eq('the card into the scene\'s line: one step, the note gone', [card.laneId, fix(), changes > 0], ['lane1', null, true]);
bb.undo();
await settle();
eq('… one undo brings the card back (and the note)', [data.beats[0].laneId, !!fix()], ['lane2', true]);
btns()[1].click();
await settle();
eq('the scene gets the card\'s line (its scene key), in the script\'s history', sceneWrites, [['s1', 'b']]);
bb.setContext({ scenes: scenes(), blocks, pageSize: 'a4' });
await settle();
eq('… the note gone; „Zpět“ said on the Beat Board', [fix(), host.querySelector('.bb-notice')?.textContent?.startsWith('Scéna 1 je teď v lince „B-linka“.'), !!host.querySelector('.bb-notice-undo')], [null, true, true]);
host.querySelector<HTMLButtonElement>('.bb-notice-undo')!.click();
bb.setContext({ scenes: scenes(), blocks, pageSize: 'a4' });
await settle();
eq('„Zpět“ undoes the scene\'s step (the note back)', [undone, !!fix()], [1, true]);
bb.setReadOnly(true);
await settle();
eq('read-only: said, no buttons', [!!fix(), btns().length], [true, 0]);
bb.setReadOnly(false);
await settle();

// ------------------------------------------------------------------ lines changed from another view
const before = changes;
eq('lineEdit: one step, the change emitted', [bb.lineEdit((b) => ((b.lanes[0].name = 'Hlavní'), true)), data.lanes[0].name, changes > before], [true, 'Hlavní', true]);
eq('lineEdit that changes nothing: no step', bb.lineEdit(() => false), false);
bb.undo();
eq('… undone on the Beat Board', data.lanes[0].name, 'A-linka');
bb.setReadOnly(true);
eq('lineEdit read-only: refused', [bb.lineEdit((b) => ((b.lanes[0].name = 'X'), true)), data.lanes[0].name], [false, 'A-linka']);
bb.setReadOnly(false);
// Deleting: where the cards and scenes go.
const menu = bb.lineDeleteMenu('lane2');
eq('deleting a line with a card and a scene: where they go (counted), or delete with the cards', menu?.filter((m) => !m.separator).map((m) => [m.label, m.hint ?? '']).slice(0, 2).concat(menu.filter((m) => m.danger).map((m) => [m.label, m.hint ?? ''])), [
  ['Přesunout 1 beat a 1 scénu do „A-linka“ a smazat', ''],
  ['Přesunout 1 beat a 1 scénu do „Postavy“ a smazat', ''],
  ['Smazat linku i s 1 beatem', 'scény zůstanou bez linky'],
]);
const empty = addLane(data, 'Prázdná');
eq('an empty line: nothing asked', bb.lineDeleteMenu(empty.id), null);
eq('a line with a scene only (no card): still asked where the scene goes', (bb.lineDeleteMenu('lane1') ?? []).filter((m) => !m.separator).map((m) => [m.label, m.hint ?? '']).filter(([l]) => l.includes('scén') || l.startsWith('Smazat')).slice(0, 1).concat((bb.lineDeleteMenu('lane1') ?? []).filter((m) => m.danger).map((m) => [m.label, m.hint ?? ''])), [['Přesunout 1 scénu do „B-linka“ a smazat', ''], ['Smazat linku', 'scény zůstanou bez linky']]);
eq('… deleted at once', [bb.deleteLine(empty.id), data.lanes.some((l) => l.id === empty.id)], [true, false]);
menu!.find((m) => m.label.includes('„A-linka“'))!.action!();
eq('moved into A-linka: the card there, B-linka\'s scenes too (its keys are A-linka\'s aliases)', [data.beats[0].laneId, laneOf(data.lanes, 'b')?.id, sceneKey(data.lanes[0])], ['lane1', 'lane1', 'a']);
bb.undo();
eq('… one undo: the line, its card and its scenes back', [data.lanes.map((l) => l.id).includes('lane2'), data.beats[0].laneId, laneOf(data.lanes, 'b')?.id, data.lanes[0].aka], [true, 'lane2', 'lane2', ['a']]);
// Deleting with its cards (no move): the scenes keep their key (without a line); one undo brings it all back.
const menu2 = bb.lineDeleteMenu('lane2');
menu2!.find((m) => m.danger)!.action!();
eq('deleted with its card: the line and card gone, its scene\'s key names no line', [data.lanes.some((l) => l.id === 'lane2'), data.beats.some((b) => b.laneId === 'lane2'), laneOf(data.lanes, 'b')], [false, false, undefined]);
bb.undo();
eq('… one undo: the line and its card back, the scene in it again', [data.lanes.some((l) => l.id === 'lane2'), data.beats[0].laneId, laneOf(data.lanes, 'b')?.id], [true, 'lane2', 'lane2']);
// „Zpět“ from another view undoes only its own step (G4).
bb.lineEdit((b) => ((b.lanes[0].name = 'První'), true));
const mark1 = bb.undoMark();
bb.lineEdit((b) => ((b.lanes[1].name = 'Druhá'), true));
eq('a step made since: the other view\'s „Zpět“ undoes nothing', [bb.undoStep(mark1), data.lanes[0].name, data.lanes[1].name], [false, 'První', 'Druhá']);
eq('… its own step (still the last): undone', [bb.undoStep(bb.undoMark()), data.lanes[1].name, bb.undoStep(undefined)], [true, 'B-linka', false]);
bb.undo();
// Typing a name on: joined into the step still open – one undo gives the whole name back.
bb.lineEdit((b) => ((b.lanes[0].name = 'H'), true), 'line-name:lane1');
const typing = bb.undoMark();
// (no tag – only `join` keeps it in the step, as after the 500 ms of a tag)
bb.lineEdit((b) => ((b.lanes[0].name = 'Hlavní linka'), true), '', true);
eq('typing a name on: one step', [bb.undoMark() === typing, bb.undoStep(typing), data.lanes[0].name], [true, true, 'A-linka']);
eq('the last line can\'t be deleted', (() => {
  const one = new BeatBoard(document.createElement('div'), { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null });
  const d = newProject().beatBoard;
  d.lanes = d.lanes.slice(0, 1);
  one.load(d);
  return [one.lineDeleteMenu('lane1'), one.deleteLine('lane1'), d.lanes.length];
})(), [null, false, 1]);

// ------------------------------------------------------------------ a line shown from another window (#193)
{
  const { setRevealer } = await import('../src/navigate');
  const shown: string[] = [];
  setRevealer((t, place) => shown.push(`${t.kind}:${t.id}@${place}`));
  // The lane's menu (on its name, the timeline): „Ukázat v ▸ Nástěnka“, its scenes and cards.
  host.querySelector<HTMLElement>('[data-lane-head="lane2"]')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
  await settle();
  const items = () => [...document.querySelectorAll<HTMLElement>('.ctx-menu .ctx-item')].map((x) => x.textContent ?? '');
  eq('the lane\'s menu offers „Ukázat v“ (no Beat Board in it)', items().some((x) => x.startsWith('Ukázat v')), true);
  document.querySelector<HTMLElement>('.ctx-menu .ctx-item')!.parentElement!.querySelectorAll<HTMLElement>('.ctx-item').forEach((x) => x.textContent?.startsWith('Ukázat v') && x.click());
  await settle();
  eq('… its submenu: the Nástěnka only', items().filter((x) => ['Nástěnka', 'Beat Board', 'Scénář'].includes(x)), ['Nástěnka']);
  closeContextMenu();
  // From the acts: the timeline (the line's row); a filter of this very line stays.
  (bb as unknown as { setMode(m: string): void }).setMode('acts');
  (bb as unknown as { setLaneFilter(id: string): void }).setLaneFilter('lane2');
  bb.showLine('lane2');
  await settle();
  eq('showLine from the acts: the timeline; the same line\'s filter kept', [(bb as unknown as { mode: string }).mode, (bb as unknown as { laneFilter: string }).laneFilter, document.activeElement === host.querySelector('[data-lane-head="lane2"]')], ['timeline', 'lane2', true]);
  (bb as unknown as { setLaneFilter(id: string): void }).setLaneFilter('');
  (bb as unknown as { setLaneFilter(id: string): void }).setLaneFilter('lane1');
  bb.showLine('lane2');
  await settle();
  const head = host.querySelector<HTMLElement>('[data-lane-head="lane2"]');
  eq('showLine: the timeline, the line selected and its name focused (a filter for another line dropped)', [!!head, head?.classList.contains('selected'), document.activeElement === head], [true, true, true]);
  bb.showLine('nope');
  eq('showLine of a line that isn\'t there: nothing (no error)', document.activeElement === head, true);
  setRevealer(null);
}

// ------------------------------------------------------------------ the panel of scenes
const sbHost = document.createElement('div');
document.body.append(sbHost);
const fixes: string[] = [];
const sb = new Sidebar(sbHost, {
  select: () => {},
  move: () => {},
  remove: () => {},
  insert: () => {},
  beatsOf: (sid) => data.beats.filter((b) => b.sceneId === sid).map((b) => ({ id: b.id, title: b.title, ...(sceneLineMismatch(data, b, scenes()) ? { line: 'B-linka' } : {}) })),
  lineFix: (sid) => (sid === 's1' ? [{ label: 'Srovnat', action: () => fixes.push(sid) }] : []),
});
sb.update(scenes(), plotMirror(data.lanes), 0);
await settle();
const chip = sbHost.querySelector<HTMLElement>('.scene-beat');
eq('the panel marks the card: ≠ and a dashed edge, said to screen readers', [chip?.classList.contains('off-line'), chip?.querySelector('.scene-beat-off')?.textContent, chip?.getAttribute('aria-label')], [true, '≠', 'Otevřít kartičku „Setkání“ na Beat Boardu, kartička je v jiné lince („B-linka“) než scéna']);
sbHost.querySelector<HTMLElement>('.scene-item')!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
await settle();
const it = [...document.querySelectorAll<HTMLElement>('.ctx-menu .ctx-item')].find((x) => x.textContent === 'Srovnat');
it?.click();
eq('… and its scene\'s menu offers putting it right', fixes, ['s1']);
closeContextMenu();

// ------------------------------------------------------------------ the Nástěnka's legend
const bHost = document.createElement('div');
document.body.append(bHost);
const removed: string[] = [];
const board = new Board(bHost, {
  open: () => {},
  move: () => {},
  synopsis: () => {},
  color: () => {},
  renamePlotLine: () => {},
  addPlotLine: () => '',
  insert: () => {},
  removePlotLine: (id, anchor) => removed.push(`${id}:${anchor.className}`),
  setPlotLineColor: () => {},
  remove: () => {},
});
board.render(scenes(), plotMirror(data.lanes));
await settle();
bHost.querySelector<HTMLButtonElement>('.legend-del[data-plot="a"]')!.click();
eq('deleting from the legend: the line\'s key and where to ask from', removed, ['a:legend-del']);
board.render(scenes(), plotMirror(data.lanes).slice(0, 1));
await settle();
const last = bHost.querySelector<HTMLButtonElement>('.legend-del');
last?.click();
eq('the last line in the legend: its delete disabled, nothing asked', [last?.disabled, last?.title, removed.length], [true, 'Poslední linku smazat nejde', 1]);
// The legend's line menu (#193): what lineMenu gives, under the line for the menu key.
{
  const asked: string[] = [];
  const b2Host = document.createElement('div');
  document.body.append(b2Host);
  const b2 = new Board(b2Host, { open: () => {}, move: () => {}, synopsis: () => {}, color: () => {}, renamePlotLine: () => {}, addPlotLine: () => '', insert: () => {}, removePlotLine: () => {}, setPlotLineColor: () => {}, remove: () => {}, lineMenu: (id) => (asked.push(id), id === 'b' ? [{ label: 'Ukázat na Beat Boardu', action: () => asked.push('go') }] : []) });
  b2.render(scenes(), plotMirror(data.lanes));
  await settle();
  const input = (k: string) => b2Host.querySelector<HTMLInputElement>(`input[data-plot="${k}"]`)!;
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  input('b').dispatchEvent(ev);
  await settle();
  const it2 = [...document.querySelectorAll<HTMLElement>('.ctx-menu .ctx-item')].find((x) => x.textContent === 'Ukázat na Beat Boardu');
  it2?.click();
  eq('the legend\'s menu: asked for the line\'s key, shown, its item works', [asked, ev.defaultPrevented], [['b', 'go'], true]);
  const ev2 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
  input('a').dispatchEvent(ev2);
  eq('… no items: the browser\'s own menu (spelling) stays', ev2.defaultPrevented, false);
  const ev3 = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, shiftKey: true });
  input('b').dispatchEvent(ev3);
  eq('… Shift: the browser\'s own menu too (as in the script, D-129)', ev3.defaultPrevented, false);
  b2.revealLine('b');
  eq('revealLine: the line\'s name focused', document.activeElement === input('b'), true);
}
let undo = 0;
board.lineNotice('Linka přejmenována na „X“.', () => undo++);
const note = bHost.querySelector<HTMLElement>('.board-notice')!;
eq('a change of the lines said with „Zpět“ (a named group; announce.ts says it)', [note.hidden, note.getAttribute('role'), note.querySelector('span')?.textContent], [false, 'group', 'Linka přejmenována na „X“.']);
note.querySelector('button')!.click();
eq('„Zpět“ undoes it and the note goes', [undo, note.hidden], [1, true]);
board.lineNotice('Mezitím přibyla jiná změna.');
eq('a note without „Zpět“: no button', [note.hidden, note.querySelector('button')!.hidden], [false, true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
