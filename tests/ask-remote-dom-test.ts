// A collaborator's change that arrives while a question, a menu, a dialog or a drag is open (#575): what is done
// after the answer goes to the item meant (by its id) in the project as it is then – never by an old place, never
// over what they wrote meanwhile. window.confirm is faked: the change comes before it answers, as with the desktop
// app's question, which doesn't stop the app.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block, Project } from '../src/types';
import type { TextMark } from '../src/textmarks';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const G = globalThis as unknown as Record<string, unknown>;
G.Option ??= function (text = '', value?: string) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  return o;
};
if (typeof G.ResizeObserver === 'undefined')
  G.ResizeObserver = class {
    observe() {}
    disconnect() {}
  };
const dlg = (G.HTMLDialogElement as { prototype: HTMLDialogElement }).prototype;
if (typeof dlg.showModal !== 'function') dlg.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const elp = (G.HTMLElement as { prototype: HTMLElement }).prototype;
elp.getAnimations ??= () => [];
const { newProject } = await import('../src/types');
const { getScenes, moveSceneTo, insertBefore } = await import('../src/scenes');
const { removeScene, SCENE_GONE } = await import('../src/removescene');
const { askDelete, CHANGED_WHILE_ASKING, GONE_MEANWHILE, NOW_READONLY, OTHER_PROJECT, STILL_CHANGING } = await import('../src/askdelete');
const { applySharedBoard, newBeat } = await import('../src/story');
const { newEntity } = await import('../src/bible');
const { addLink } = await import('../src/links');
const { setValue } = await import('../src/beattags');
const { addSequence } = await import('../src/sequences');
const { closeContextMenu } = await import('../src/contextmenu');
const { anotherProject } = await import('../src/projectturn');
const { ScriptEditor } = await import('../src/editor');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const div = () => document.body.appendChild(document.createElement('div'));

/** What each question does before it is answered (and its answer); no more left = „Ano“. */
let during: (() => boolean | void)[] = [];
let asked: string[] = [];
let alerts: string[] = [];
const dialogs = window as unknown as { confirm: (m: string) => boolean; alert: (m: string) => void };
dialogs.confirm = (m) => {
  asked.push(m);
  return during.shift()?.() !== false;
};
dialogs.alert = (m) => void alerts.push(m);
const plan = (...f: (() => boolean | void)[]) => {
  during = f;
  asked = [];
  alerts = [];
};
const twice = () => [asked.length, asked.slice(1).every((m) => m.includes(CHANGED_WHILE_ASKING))];

// ---------------------------------------------------------------- askDelete itself
{
  let v: unknown = { a: 1, b: 2 };
  let ro = false;
  const q = { now: () => v, text: () => 'Smazat?', readOnly: () => ro };
  plan();
  eq('ask: nothing changed – one question, yes', [await askDelete(q), asked], ['yes', ['Smazat?']]);
  plan(() => void (v = { b: 2, a: 1 }));
  eq('ask: the same in another field order is no change', [await askDelete(q), asked.length], ['yes', 1]);
  plan(() => false);
  eq('ask: declined', await askDelete(q), 'no');
  plan(() => void (v = null));
  eq('ask: gone while asking', await askDelete(q), 'gone');
  plan();
  eq('ask: not there at all – nothing asked', [await askDelete(q), asked.length], ['gone', 0]);
  v = 1;
  plan(() => void (v = 2));
  eq('ask: changed while asking – asked once more, saying so', [await askDelete(q), ...twice()], ['yes', 2, true]);
  plan(() => void (v = 3), () => false);
  eq('ask: declined the second time', await askDelete(q), 'no');
  plan(() => void (v = 4), () => void (v = 5));
  eq('ask: changed again – left alone, no third question', [await askDelete(q), asked.length], ['changed', 2]);
  plan(() => void (ro = true));
  eq('ask: read-only meanwhile', await askDelete(q), 'readonly');
  ro = false;
  const m = (...e: [string, string][]) => new Map(e);
  v = m(['a', '1'], ['b', '1']);
  plan(() => void (v = m(['b', '1'])));
  eq('ask: one of several taken away – not asked again', [await askDelete(q), asked.length], ['yes', 1]);
  plan(() => void (v = m(['b', '1'], ['c', '1'])), () => void (v = m(['b', '2'], ['c', '1'])));
  eq('ask: one added, then one changed – asked again, then left', [await askDelete(q), asked.length], ['changed', 2]);
  plan(() => void (v = m()));
  eq('ask: none left – gone', await askDelete(q), 'gone');
}

// ---------------------------------------------------------------- „Smazat scénu“
const script = (): Block[] => [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
  { id: 's2', type: 'scene', text: 'EXT. ULICE - NOC' },
  { id: 'a2', type: 'action', text: 'Prší.' },
  { id: 's3', type: 'scene', text: 'INT. BYT - RÁNO' },
  { id: 'a3', type: 'action', text: 'Petr spí.' },
];
const added: Block[] = [{ id: 'sX', type: 'scene', text: 'INT. OD KOLEGY' }, { id: 'aX', type: 'action', text: 'Nové.' }];
{
  let blocks = script();
  let marks: TextMark[] = [];
  let project = newProject([]);
  let ro = false;
  let writes = 0;
  const said: string[] = [];
  const host = { project: () => project, blocks: () => clone(blocks), marks: () => marks, readOnly: () => ro, replace: (b: Block[]) => { writes++; blocks = b; }, say: (t: string) => void said.push(t) };
  const ids = () => blocks.map((b) => b.id).join(' ');
  const edit = (id: string, text: string) => void (blocks = blocks.map((b) => (b.id === id ? { ...b, text } : b)));
  plan();
  await removeScene(host, 's2');
  eq('scene: deleted with its content', [ids(), asked.length, asked[0].includes('ULICE')], ['s1 a1 s3 a3', 1, true]);

  blocks = script();
  plan(() => { edit('a1', 'Jana pije čaj.'); });
  await removeScene(host, 's2');
  eq('scene: what a collaborator wrote elsewhere while asking stays', [ids(), blocks[1].text, asked.length], ['s1 a1 s3 a3', 'Jana pije čaj.', 1]);

  blocks = script();
  plan(() => void (blocks = [...added, ...blocks]));
  await removeScene(host, 's2');
  eq('scene: one added before it – still the scene meant goes, the new one stays', ids(), 'sX aX s1 a1 s3 a3');

  blocks = script();
  plan(() => void (blocks = blocks.filter((b) => b.id !== 's2' && b.id !== 'a2')));
  writes = 0;
  eq('scene: gone while asking – nothing written, said', [await removeScene(host, 's2'), ids(), writes, said.pop()], [false, 's1 a1 s3 a3', 0, SCENE_GONE]);

  blocks = script();
  plan(() => edit('a2', 'Prší a hřmí.'), () => false);
  await removeScene(host, 's2');
  eq('scene: written into while asking – asked again; declined = kept with their text', [...twice(), ids(), blocks[3].text], [2, true, 's1 a1 s2 a2 s3 a3', 'Prší a hřmí.']);
  plan(() => edit('a2', 'Prší, hřmí.'));
  await removeScene(host, 's2');
  eq('scene: … confirmed = deleted', [asked.length, ids()], [2, 's1 a1 s3 a3']);

  blocks = script();
  plan(() => edit('a2', 'Prší 1'), () => edit('a2', 'Prší 2'));
  await removeScene(host, 's2');
  eq('scene: still being written into – nothing deleted, said', [ids(), said.pop()], ['s1 a1 s2 a2 s3 a3', STILL_CHANGING]);

  blocks = script();
  plan(() => void (blocks = blocks.map((b) => (b.id === 's2' ? { ...b, synopsis: 'Od kolegy' } : b))), () => false);
  await removeScene(host, 's2');
  eq('scene: a synopsis written meanwhile counts', [asked.length, blocks.length], [2, 6]);
  plan(() => void (blocks = blocks.map((b) => (b.id === 's2' ? { ...b, color: 'b' } : b))));
  await removeScene(host, 's2');
  eq('scene: its line changed meanwhile does not ask again', [asked.length, ids()], [1, 's1 a1 s3 a3']);

  const foot = (blockId: string, text: string): TextMark => ({ blockId, start: 0, end: 1, kind: 'footnote', note: { id: `f-${blockId}`, text } });
  blocks = script();
  marks = [foot('a1', 'jinde'), foot('a2', 'stará')];
  plan(() => void (marks = [foot('a1', 'jinde 2'), foot('a2', 'od kolegy')]), () => false);
  await removeScene(host, 's2');
  eq('scene: a footnote rewritten meanwhile counts', [asked.length, blocks.length], [2, 6]);
  blocks = [...script().slice(0, 4), { id: 'act', type: 'act', text: 'AKT 2' }, ...script().slice(4)];
  plan();
  await removeScene(host, 's2');
  eq('scene: an act break after it stays', ids(), 's1 a1 act s3 a3');
  blocks = script();
  plan(() => void (ro = true));
  await removeScene(host, 's2');
  eq('scene: read-only meanwhile – nothing deleted, said', [blocks.length, said.pop()], [6, NOW_READONLY]);
  ro = false;
  plan(() => (anotherProject(), void (project = newProject([]))));
  await removeScene(host, 's2');
  eq('scene: another project opened meanwhile – nothing deleted, said', [blocks.length, said.pop()], [6, OTHER_PROJECT]);
  said.length = 0;
  plan(() => void (project = newProject([])));
  await removeScene(host, 's2');
  eq('#767 scene: the same project loaded again meanwhile – the scene goes from what is shown now', [ids(), said], ['s1 a1 s3 a3', []]);
  blocks = script();
  project.sceneLock = { locked: true, numbers: { s1: '7', s2: '7A', s3: '8' } };
  plan(() => false);
  await removeScene(host, 's2');
  eq('scene: the question names the locked number', asked[0].includes('7A'), true);
}

// ---------------------------------------------------------------- moving and inserting by ids
{
  const order = (b: Block[] | null) => b && getScenes(b).map((s) => s.id).join(' ');
  const b = script();
  eq('move: behind / in front of another scene', [order(moveSceneTo(b, 's1', 's2', true)), order(moveSceneTo(b, 's1', 's3', true)), order(moveSceneTo(b, 's3', 's2', false)), order(moveSceneTo(b, 's3', 's1', false))], ['s2 s1 s3', 's2 s3 s1', 's1 s3 s2', 's3 s1 s2']);
  eq('move: the order turned round meanwhile – still next to the scene meant', [order(moveSceneTo(b, 's3', 's1', true)), order(moveSceneTo(b, 's1', 's3', false))], ['s1 s3 s2', 's2 s1 s3']);
  eq('move: a scene gone / the same place', [moveSceneTo(b, 'x', 's1', true), moveSceneTo(b, 's1', 'x', true), moveSceneTo(b, 's1', 's1', true) === b], [null, null, true]);
  const withAct = [...b.slice(0, 2), { id: 'act', type: 'act', text: 'AKT 2' } as Block, ...b.slice(2)];
  eq('move: across an act break – the break stays between the same places', moveSceneTo(withAct, 's1', 's2', true)?.map((x) => x.id).join(' '), 's2 a2 act s1 a1 s3 a3');
  const n: Block[] = [{ id: 'n', type: 'scene', text: '' }];
  eq('insert: in front of a scene, at the end, the scene gone', [order(insertBefore(b, 's2', n)), order(insertBefore(b, null, n)), insertBefore(b, 'x', n)], ['s1 n s2 s3', 's1 s2 s3 n', null]);
}

// ---------------------------------------------------------------- the Nástěnka and the panel of scenes: menus, a drag
for (const which of ['Nástěnka', 'panel'] as const) {
  const calls: unknown[][] = [];
  let onMove: (() => void) | null = null;
  const ev = {
    open: () => {}, select: () => {}, synopsis: () => {}, color: () => {}, renamePlotLine: () => {}, addPlotLine: () => '', removePlotLine: () => {}, setPlotLineColor: () => {},
    move: (...a: unknown[]) => {
      calls.push(['move', ...a]);
      onMove?.();
    },
    remove: (...a: unknown[]) => void calls.push(['remove', ...a]),
    insert: (...a: unknown[]) => void calls.push(['insert', ...a]),
  };
  const root = div();
  const isBoard = which === 'Nástěnka';
  const board = isBoard ? new (await import('../src/board')).Board(root, ev) : null;
  const side = isBoard ? null : new (await import('../src/sidebar')).Sidebar(root, ev);
  const show = (b: Block[]) => (board ? board.update(getScenes(b), []) : side!.update(getScenes(b), [], -1));
  const item = isBoard ? '.card' : '.scene-item';
  const items = () => [...root.querySelectorAll<HTMLElement>(item)];
  show(script());
  await settle();
  items()[1].dispatchEvent(new PointerEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
  show([...added, ...script()]); // a collaborator's scene at the start while the menu is open
  [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((x) => x.textContent!.includes('Smazat scénu'))!.click();
  eq(`${which}: „Smazat scénu“ of a menu opened before goes to the scene meant`, calls.splice(0), [['remove', 's2']]);
  closeContextMenu();

  show(script());
  const btn = (i: number, cls: string) => items()[i].querySelector<HTMLButtonElement>(cls)!;
  btn(1, isBoard ? '.left' : '.up').click();
  btn(1, isBoard ? '.right' : '.down').click();
  const adds = [...root.querySelectorAll<HTMLButtonElement>(isBoard ? '.card-add' : '.scene-add')];
  adds[1].click();
  adds[adds.length - 1].click();
  eq(`${which}: ◀ ▶ and + say the scenes by their ids`, calls.splice(0), [['move', 's2', 's1', false], ['move', 's2', 's3', true], ['insert', 's2'], ['insert', null]]);

  // A drag of scene 1 behind the last one; a collaborator's scene comes meanwhile (no layout here: right = the end).
  const pe = (type: string, x: number, target: EventTarget) => target.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: 0, button: 0, bubbles: true, cancelable: true, pointerId: 1, pointerType: 'mouse' }));
  const drag = async (end: () => void, i = 0, x = 40, came = [...added, ...script()]) => {
    pe('pointerdown', 0, items()[i].querySelector('.drag-handle')!);
    pe('pointermove', x, window);
    show([...added, ...script()]);
    if (came.length !== 8) show(came);
    eq(`${which}: nothing is redrawn under a drag`, items().filter((x) => !x.classList.contains('sort-placeholder')).length, 3);
    end();
    await wait(260);
  };
  await drag(() => pe('pointerup', 40, window));
  eq(`${which}: a drag moves the scene dragged, behind the one it was dropped at`, calls.splice(0), [['move', 's1', 's3', true]]);
  eq(`${which}: what came during the drag is drawn after it`, items().length, 4);
  show(script());
  await drag(() => pe('pointercancel', 40, window));
  eq(`${which}: … after a drag given up too`, [calls.splice(0), items().length], [[], 4]);
  show(script());
  await drag(() => pe('pointercancel', 40, window), 0, 40, script());
  eq(`${which}: a change taken back during the drag is not drawn after it`, items().length, 3);
  if (!isBoard) {
    // Back to the front (no layout: left = the start); the app draws the moved script while the drop is being done.
    onMove = () => show([...script().slice(4), ...script().slice(0, 4)]);
    await drag(() => pe('pointerup', -40, window), 2, -40);
    eq('panel: a drag back goes in front; what the drop drew stays', [calls.splice(0), items().map((x) => x.querySelector('.heading')!.textContent)], [[['move', 's3', 's1', false]], ['INT. BYT - RÁNO', 'INT. KAVÁRNA - DEN', 'EXT. ULICE - NOC']]);
  }
  root.remove();
}

// ---------------------------------------------------------------- the views
const p: Project = newProject(script());
const scenes = () => getScenes(p.blocks);
let changes = 0;
const change = () => void changes++;
/** A collaborator's edit as main.ts applies it: every section a new object in the same project, the view told. */
const remote = (edit: (q: Project) => void, refresh: () => void) => {
  const next = clone(p);
  edit(next);
  applySharedBoard(p.beatBoard, next.beatBoard);
  for (const k of ['blocks', 'noteTags', 'notes', 'schedule', 'bible', 'budget', 'shots', 'research'] as const) (p as unknown as Record<string, unknown>)[k] = next[k];
  refresh();
};

// ---- Beat Board: cards, a line
{
  const { BeatBoard } = await import('../src/beatboard');
  const host = div();
  const board = new BeatBoard(host, { change, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null }, div());
  const add = (title: string, lane = 'lane1') => newBeat(p.beatBoard, lane, 0, { title, text: 'popis' }).id;
  const [k1, k2] = [add('K1'), add('K2')];
  board.load(p.beatBoard);
  board.setVisible(true);
  await settle();
  const swap = (edit: (q: Project) => void) => {
    board.beforeExternal();
    remote(edit, () => board.refreshExternal());
  };
  const del = (...ids: string[]) => (board as unknown as { deleteBeatsAsk(ids: string[]): Promise<void> }).deleteBeatsAsk(ids);
  const cards = () => p.beatBoard.beats.map((b) => b.title);
  const text = (id: string, t: string) => () => swap((q) => (q.beatBoard.beats.find((b) => b.id === id)!.text = t));
  plan(text(k2, 'jinde'));
  await del(k1);
  eq('Beat Board: a card deleted, another one changed meanwhile does not matter', [cards(), asked.length, p.beatBoard.beats[0].text], [['K2'], 1, 'jinde']);
  plan(text(k2, 'od kolegy'), () => false);
  await del(k2);
  eq('Beat Board: a card written into while asking – asked again, declined = kept', [...twice(), p.beatBoard.beats[0].text], [2, true, 'od kolegy']);
  plan(text(k2, 'x1'), text(k2, 'x2'));
  await del(k2);
  eq('Beat Board: … still being written into = kept, said', [cards(), host.textContent!.includes(STILL_CHANGING)], [['K2'], true]);
  plan(() => swap((q) => (q.beatBoard.beats[0].start = 5)));
  await del(k2);
  eq('Beat Board: a card only moved meanwhile – one question, deleted', [asked.length, cards()], [1, []]);
  // Everything lost with a card counts; one of several deleted by the collaborator does not.
  for (const [what, edit] of [
    ['a comment', (q: Project, id: string) => void q.beatBoard.beats.find((b) => b.id === id)!.comments.push({ id: 'c1', author: 'A', text: 'Pozor', created: '2026-12-24T10:00:00Z' })],
    ['a link', (q: Project, id: string) => void addLink(q.beatBoard, id, undefined, 'setup', 'Zbraň')],
    ['a value', (q: Project, id: string) => void setValue(q.beatBoard, id, '+')],
  ] as const) {
    const id = add('Kx');
    board.refreshExternal();
    plan(() => swap((q) => edit(q, id)), () => false);
    await del(id);
    eq(`Beat Board: ${what} added while asking – asked again, declined = kept`, [asked.length, cards()], [2, ['Kx']]);
    plan();
    await del(id);
  }
  const several = [add('M1'), add('M2'), add('M3')];
  board.refreshExternal();
  plan(() => swap((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.id !== several[0]))));
  await del(...several);
  eq('Beat Board: one of three deleted by a collaborator – one question, the rest deleted', [asked.length, cards()], [1, []]);
  const k3 = add('K3');
  board.refreshExternal();
  plan(() => swap((q) => (q.beatBoard.beats = [])));
  const undo = board.undoMark();
  await del(k3);
  eq('Beat Board: gone while asking – no step of the history, said', [board.undoMark() === undo, host.textContent!.includes(GONE_MEANWHILE)], [true, true]);

  // „Smazat linku i s kartičkami“ of a menu opened before.
  add('L1', 'lane2');
  board.refreshExternal();
  const menu = () => board.lineDeleteMenu('lane2')!;
  const last = (m: { action?: () => void }[]) => m[m.length - 1].action!();
  let m = menu();
  swap((q) => void newBeat(q.beatBoard, 'lane2', 1, { title: 'Od kolegy' }));
  last(m);
  eq('Beat Board: a card added into the line since the menu opened – nothing deleted, said', [cards(), p.beatBoard.lanes.some((l) => l.id === 'lane2'), host.textContent!.includes('Kolega mezitím změnil obsah této linky')], [['L1', 'Od kolegy'], true, true]);
  {
    // From the Nástěnka: refused there, said by it only (#598: twice to screen readers otherwise).
    const said: string[] = [];
    const bar = host.querySelector<HTMLElement>('.bb-notice')!;
    bar.textContent = '';
    const own = board.lineDeleteMenu('lane2', (t) => said.push(t))!;
    swap((q) => void newBeat(q.beatBoard, 'lane2', 2, { title: 'Další' }));
    last(own);
    eq('Beat Board: a refusal the caller says itself – handed over once, not said here', [said.length, said[0]?.startsWith('Kolega mezitím změnil obsah'), bar.textContent, cards().includes('Další')], [1, true, '', true]);
    swap((q) => (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.title !== 'Další')));
  }
  m = menu();
  swap((q) => (q.beatBoard.beats[0].text = 'přepsáno'));
  last(m);
  eq('Beat Board: … nor one written into', cards(), ['L1', 'Od kolegy']);
  // The target, or the line itself, deleted meanwhile: nothing done, no step of the history, said.
  swap((q) => void q.beatBoard.lanes.push({ id: 'laneX', name: 'Cíl', color: '#3e63dd' }));
  m = menu();
  const moved: string[] = [];
  const mine = board.lineDeleteMenu('lane2', (t) => moved.push(t))!;
  swap((q) => (q.beatBoard.lanes = q.beatBoard.lanes.filter((l) => l.id !== 'laneX')));
  host.querySelector<HTMLElement>('.bb-notice')!.textContent = '';
  mine.find((x) => (x as { label?: string }).label?.includes('„Cíl“'))!.action!();
  eq('Beat Board: … moving into it, the caller says it itself (#598)', [moved.length, moved[0]?.startsWith('Cílovou linku mezitím smazal'), host.querySelector('.bb-notice')!.textContent], [1, true, '']);
  let mark = board.undoMark();
  m.find((x) => (x as { label?: string }).label?.includes('„Cíl“'))!.action!();
  eq('Beat Board: the target line gone since the menu opened', [cards(), p.beatBoard.lanes.some((l) => l.id === 'lane2'), board.undoMark() === mark, host.textContent!.includes('Cílovou linku mezitím smazal kolega')], [['L1', 'Od kolegy'], true, true, true]);
  swap((q) => (q.beatBoard.lanes.push({ id: 'laneX', name: 'Cíl', color: '#3e63dd' }), void newBeat(q.beatBoard, 'laneX', 3, { title: 'X' })));
  const mx = board.lineDeleteMenu('laneX')!;
  swap((q) => ((q.beatBoard.lanes = q.beatBoard.lanes.filter((l) => l.id !== 'laneX')), (q.beatBoard.beats = q.beatBoard.beats.filter((b) => b.title !== 'X'))));
  mark = board.undoMark();
  mx[0].action!();
  eq('Beat Board: the line itself gone since the menu opened', [cards(), board.undoMark() === mark, host.textContent!.includes('Linku mezitím smazal kolega')], [['L1', 'Od kolegy'], true, true]);
  m = menu();
  swap((q) => (q.beatBoard.beats = q.beatBoard.beats.slice(1)));
  last(m);
  eq('Beat Board: fewer cards than seen – the line goes with the rest', [cards(), p.beatBoard.lanes.some((l) => l.id === 'lane2')], [[], false]);
  // An empty line's menu on the timeline.
  const other = p.beatBoard.lanes[1].id;
  (board as unknown as { laneContextMenu(id: string, x: number, y: number): void }).laneContextMenu(other, 5, 5);
  swap((q) => void newBeat(q.beatBoard, other, 1, { title: 'Nová' }));
  [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((x) => x.textContent!.includes('Smazat linku'))!.click();
  eq('Beat Board: an empty line that got a card since its menu opened stays', [cards(), p.beatBoard.lanes.some((l) => l.id === other)], [['Nová'], true]);
  closeContextMenu();
  const priv = board as unknown as { select(s: unknown): void; seqMenu(id: string, x: number, y: number): void; useTemplate(id: string): Promise<boolean>; laneContextMenu(id: string, x: number, y: number): void };
  const menuItem = (t: string) => [...document.querySelectorAll<HTMLButtonElement>('.ctx-item')].find((x) => x.textContent!.includes(t))!;

  // A line that got a scene since its menu opened.
  p.beatBoard.beats = [];
  board.refreshExternal();
  const setScenes = (color?: string) => board.setContext({ scenes: getScenes(script().map((b) => (b.id === 's1' && color ? { ...b, color } : b)), undefined, p.beatBoard.lanes), blocks: p.blocks, pageSize: 'a4' });
  setScenes();
  priv.laneContextMenu(other, 5, 5);
  setScenes(other);
  menuItem('Smazat linku').click();
  eq('Beat Board: an empty line that got a scene since its menu opened stays', p.beatBoard.lanes.some((l) => l.id === other), true);
  closeContextMenu();

  // The menu of a sequence.
  const seq = addSequence(p.beatBoard, p.beatBoard.acts[0].id, 0, 5)!;
  board.refreshExternal();
  const q1 = () => p.beatBoard.canvas.seq![seq];
  priv.seqMenu(seq, 5, 5);
  swap((q) => Object.assign(q.beatBoard.canvas.seq![seq], { s: 2, l: 8 }));
  menuItem('Prodloužit').click();
  eq('Beat Board: a sequence made longer by its menu goes on from the collaborator\'s', [q1().s, q1().l], [2, 8.5]);
  closeContextMenu();

  // A template, an act.
  const acts = () => p.beatBoard.acts.map((a) => a.name);
  const act = p.beatBoard.acts[0].id;
  const nameAct = (n: string) => () => swap((q) => (q.beatBoard.acts.find((a) => a.id === act)!.name = n));
  const { STRUCTURE_TEMPLATES } = await import('../src/story');
  plan(nameAct('Od kolegy'), () => false);
  eq('Beat Board: an act renamed while a template is asked about – asked again, declined = kept', [await priv.useTemplate(STRUCTURE_TEMPLATES[0].id), asked.length, acts()[0]], [false, 2, 'Od kolegy']);
  // #767: the same project loaded again while asked (other objects) – done in it; another one – nothing, said
  const again = (other: boolean) => () => {
    p.beatBoard = clone(p.beatBoard);
    board.load(p.beatBoard, !other);
    if (other) anotherProject();
  };
  const was = clone(p.beatBoard);
  plan(again(false));
  eq('#767 Beat Board: loaded again while a template is asked about – used', [await priv.useTemplate(STRUCTURE_TEMPLATES[0].id), acts()[0] !== 'Od kolegy'], [true, true]);
  p.beatBoard = clone(was);
  board.load(p.beatBoard, true);
  plan(again(true));
  eq('#767 Beat Board: another project – no template, said', [await priv.useTemplate(STRUCTURE_TEMPLATES[0].id), acts()[0], host.textContent!.includes(OTHER_PROJECT)], [false, 'Od kolegy', true]);
  p.beatBoard = clone(was);
  board.load(p.beatBoard, true);
  const [d1, d2] = [add('Smazat 1'), add('Smazat 2')];
  board.refreshExternal();
  plan(again(true));
  await del(d1, d2);
  const still2 = cards().includes('Smazat 1');
  plan(again(false));
  await del(d1, d2);
  eq('#767 Beat Board: cards deleted in the same project loaded again, not in another', [still2, cards().includes('Smazat 1')], [true, false]);
  const chrono = board as unknown as { clearChronoAsk(): Promise<void>; chronoEdit(f: () => string[]): boolean };
  let cleared = 0;
  const editWas = chrono.chronoEdit;
  chrono.chronoEdit = () => (cleared++, true);
  plan(again(false));
  await chrono.clearChronoAsk();
  plan(again(true));
  await chrono.clearChronoAsk();
  eq('#767 Beat Board: the order of the story cleared in the same project loaded again, not in another', [cleared, asked.length], [1, 1]);
  chrono.chronoEdit = editWas;
  const delAct = async () => {
    priv.select({ kind: 'act', id: act });
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.bb-inspector .btn.danger')].find((b) => b.textContent === 'Smazat akt')!.click();
    await settle();
  };
  const inAct = add('V aktu');
  board.refreshExternal();
  plan(nameAct('Znovu'), () => false);
  await delAct();
  eq('Beat Board: an act renamed while its deletion is asked about – kept', [asked.length, acts()[0]], [2, 'Znovu']);
  plan();
  await delAct();
  eq('Beat Board: … confirmed = deleted, its card stays', [asked.length, p.beatBoard.acts.some((a) => a.id === act), p.beatBoard.beats.some((b) => b.id === inAct)], [1, false, true]);
  host.remove();
}

// ---- Natáčení: a day, a strip sent back to the bank
{
  const { Stripboard } = await import('../src/stripboard');
  const root = div();
  const sb = new Stripboard(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => ro, exportPdf: () => {} });
  let ro = false;
  const day = (id: string, ...items: string[]) => ({ id, date: '', title: '', callTime: '', notes: '', items: items.map((s) => ({ id: `st-${s}`, sceneId: s })) });
  p.schedule.days = [day('d1', 's1'), day('d2', 's2')];
  sb.setVisible(true);
  await settle();
  const days = () => p.schedule.days.map((d) => d.id);
  const edit = (f: (s: Project['schedule']) => void) => () => remote((q) => f(q.schedule), () => sb.refresh());
  const del = async (id: string) => {
    root.querySelector<HTMLButtonElement>(`[data-day="${id}"] [aria-label^="Smazat den"]`)!.click();
    await settle();
  };
  plan(edit((s) => (s.days[1].notes = 'Parkování za domem')), () => false);
  await del('d2');
  eq('Natáčení: notes written into a day while asking – asked again, declined = kept', [...twice(), days(), p.schedule.days[1].notes], [2, true, ['d1', 'd2'], 'Parkování za domem']);
  plan(edit((s) => s.days.unshift(day('d0'))));
  await del('d2');
  eq('Natáčení: a day added before it – the day meant goes, one question', [asked.length, days()], [1, ['d0', 'd1']]);
  plan(() => void (ro = true));
  await del('d1');
  eq('Natáčení: read-only while asking – the day stays, said', [days(), alerts], [['d0', 'd1'], [NOW_READONLY]]);
  ro = false;
  // A day without scenes (D-201): asked when its notes or banners would go, else deleted at once.
  const banner = (id: string) => ({ id, isBanner: true, bannerKind: 'note' as const, label: 'Oběd' });
  edit((s) => s.days.push({ ...day('dn'), notes: 'Parkování' }, { ...day('db'), items: [banner('b1'), banner('b2')] }, { ...day('dv', 's2'), notes: 'x', items: [{ id: 'st2', sceneId: 's2' }, banner('b3')] }, day('de')))();
  plan(() => false);
  await del('dn');
  eq('Natáčení: a day with notes only is asked about', [asked[0].replace(/^.*\? /, ''), days().includes('dn')], ['Smaže se i obsah dne: poznámky ke dni.', true]);
  plan();
  await del('db');
  eq('Natáčení: a day with banners only – asked, confirmed = deleted', [asked.map((m) => m.replace(/^.*\? /, '')), days().includes('db')], [['Smaže se i obsah dne: 2 oddělovače.'], false]);
  plan(edit((s) => (s.days = s.days.filter((d) => d.id !== 'dv'))));
  await del('dv');
  eq('Natáčení: scenes, notes and banners named together; the day gone meanwhile – said', [asked[0].replace(/^.*\? /, ''), alerts], ['1 scéna se vrátí do banky. Smaže se i obsah dne: poznámky ke dni a 1 oddělovač.', [GONE_MEANWHILE]]);
  plan();
  await del('de');
  eq('Natáčení: an empty day goes without a question', [asked.length, days()], [0, ['d0', 'd1', 'dn']]);
  const strip = () => root.querySelector<HTMLElement>('.strip[data-scene="s1"]')!;
  strip().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 5, clientY: 5 }));
  const place = (sb as unknown as { place(id: string, scene: string | undefined, to: string, i: number): boolean }).place.bind(sb);
  edit((s) => (s.days[1].items = []))();
  eq('Natáčení: a strip sent back to the bank meanwhile is moved as its scene', [place('st-s1', 's1', 'd0', 0), p.schedule.days[0].items.map((x) => x.sceneId)], [true, ['s1']]);
  eq('Natáčení: a banner deleted meanwhile is not made a scene', [place('sBanner', undefined, 'd0', 0), p.schedule.days[0].items.length], [false, 1]);
  closeContextMenu();
  root.remove();
}

// ---- Bible, Rozpočet: an entry, its daily rate
{
  const { BibleView } = await import('../src/bibleview');
  const { BudgetView } = await import('../src/budgetview');
  const jana = { ...newEntity('character', 'JANA'), dayRate: 100 };
  p.bible.entities.push(jana);
  const root = div();
  const v = new BibleView(root, { project: () => p, scenes, change, openScene: () => {}, readOnly: () => false });
  v.setVisible(true);
  const now = () => p.bible.entities.find((x) => x.id === jana.id);
  const set = (f: (e: NonNullable<ReturnType<typeof now>>) => void) => () => remote((q) => f(q.bible.entities.find((x) => x.id === jana.id)!), () => v.refresh());
  const del = async () => {
    await v.focus(jana.id);
    await settle();
    [...root.querySelectorAll<HTMLButtonElement>('.btn.danger')].find((b) => b.textContent!.startsWith('Smazat postavu'))!.click();
    await settle();
  };
  plan(set((e) => (e.description = 'od kolegy')), () => false);
  await del();
  eq('Bible: described while asking – asked again, declined = kept', [...twice(), now()?.description], [2, true, 'od kolegy']);
  plan(set((e) => (e.description = '1')), set((e) => (e.description = '2')));
  await del();
  eq('Bible: still being changed – kept, said', [now()?.description, alerts], ['2', [STILL_CHANGING]]);

  plan(() => remote((q) => (q.bible.marks = [{ id: 'm1', blockId: 'a1', start: 0, end: 4, quote: 'Jana', entityId: jana.id }]), () => v.refresh()), () => false);
  await del();
  eq('Bible: marked in the script while asking – asked again, declined = kept', [asked.length, p.bible.marks?.length], [2, 1]);

  // Pictures: added here (unsaved) and by the collaborator.
  set((e) => (e.images = ['A', 'B']))();
  await v.focus(jana.id);
  await settle();
  const draft = (v as unknown as { draft: { images: string[] } }).draft;
  root.querySelector<HTMLInputElement>('.bible-detail input[name="name"]')!.focus();
  draft.images.push('C');
  set((e) => (e.images = ['B', 'D']))();
  v.save();
  eq('Bible: a picture added here, one added and one taken away by the collaborator', now()?.images, ['B', 'C', 'D']);

  const broot = div();
  const bv = new BudgetView(broot, { project: () => p, scenes, change, readOnly: () => false, openInBible: () => {}, openSchedule: () => {} });
  bv.setVisible(true);
  const rate = async () => {
    [...broot.querySelectorAll<HTMLButtonElement>('.banner-del')].find((b) => b.getAttribute('aria-label')!.startsWith('Odebrat denní sazbu'))!.click();
    await settle();
  };
  plan(set((e) => (e.dayRate = 250)), () => false);
  await rate();
  eq('Rozpočet: the rate changed while asking – asked again, declined = theirs kept', [asked.length, now()?.dayRate], [2, 250]);
  plan();
  await rate();
  eq('Rozpočet: … confirmed = removed', [asked.length, now()?.dayRate], [1, undefined]);
  broot.remove();

  plan();
  await del();
  eq('Bible: nothing changed – one question, deleted', [asked.length, !!now()], [1, false]);
  root.remove();
}

// ---- ScriptNotes: a reply comes while asking
{
  const { ScriptNotes } = await import('../src/scriptnotes');
  const wrap = div();
  const ed = new ScriptEditor(wrap.appendChild(document.createElement('div')), { change: () => {}, caret: () => {} });
  ed.load(p.blocks);
  p.notes.push({ id: 'N1', blockId: 'a1', start: 0, end: 4, quote: 'Jana', tag: p.noteTags[0].id, text: 'Pozn', author: 'A', created: '2026-12-23T10:00:00Z', draft: '', resolved: false, replies: [] });
  const panel = div();
  const v = new ScriptNotes({ editor: ed, paperWrap: wrap, panel, project: () => p, change, showPanel: () => {}, count: () => {} });
  v.open(true);
  const del = async () => {
    panel.querySelector<HTMLButtonElement>('[data-id="N1"] .btn.danger')!.click();
    await settle();
  };
  plan(() => remote((q) => q.notes[0].replies.push({ id: 'r1', author: 'B', text: 'Odpověď', created: '2026-12-24T10:00:00Z' }), () => v.refresh()), () => false);
  await del();
  eq('ScriptNotes: a reply sent while asking – asked again, declined = kept', [...twice(), p.notes[0].replies.length], [2, true, 1]);
  const tag = p.noteTags[0].id;
  const tags = (v as unknown as { tagDlg: HTMLDialogElement }).tagDlg;
  (v as unknown as { renderTagRows(): void }).renderTagRows();
  const delTag = async () => {
    tags.querySelector<HTMLButtonElement>('[aria-label^="Smazat štítek"]')!.click();
    await settle();
  };
  plan(() => remote((q) => (q.noteTags[0].name = 'Od kolegy'), () => v.refresh()), () => false);
  await delTag();
  eq('ScriptNotes: a tag renamed while asking – asked again, declined = kept', [asked.length, p.noteTags[0].name], [2, 'Od kolegy']);
  plan(() => document.body.classList.add('read-only'));
  await delTag();
  await del();
  eq('ScriptNotes: read-only while asking – the tag and the note stay', [p.noteTags[0].id === tag, p.notes.length], [true, 1]);
  document.body.classList.remove('read-only');
  plan(() => remote((q) => (q.notes[0].resolved = true), () => v.refresh()));
  await del();
  eq('ScriptNotes: resolved meanwhile – one question, deleted', [asked.length, p.notes.length], [1, 0]);
  panel.remove();
}

// ---- Rešerše: a source cited once more while asking
{
  const { ResearchView } = await import('../src/researchview');
  const { addRef, addCite, researchOf } = await import('../src/research');
  const said: string[] = [];
  const root = div();
  const v = new ResearchView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, say: (t) => said.push(t), openScene: () => {}, openEntity: () => {}, openCite: () => {} });
  const ref = addRef(p, { title: 'Dějiny' });
  addCite(p, { blockId: 'a1', start: 0, end: 4, quote: 'Jana' }, ref.id);
  v.setVisible(true);
  const del = async () => {
    v.focusRef(ref.id);
    await settle();
    root.querySelector<HTMLButtonElement>('.rs-detail > .rs-acts .btn.danger')!.click();
    await settle();
  };
  plan(() => remote((q) => void addCite(q, { blockId: 'a2', start: 0, end: 4, quote: 'Prší' }, ref.id), () => v.refresh()), () => false);
  await del();
  eq('Rešerše: cited once more while asking – asked again with both, declined = kept', [...twice(), asked[0].includes('citovaný 1×'), asked[1].includes('citovaný 2×'), researchOf(p).cites.length], [2, true, true, true, 2]);
  plan(() => remote((q) => (q.research!.cites = q.research!.cites.slice(1)), () => v.refresh()), () => false);
  await del();
  eq('Rešerše: a citation taken away while asking – no second question', [asked.length, researchOf(p).refs.length], [1, 0]);
  v.undo();
  said.length = 0;
  plan(() => remote((q) => { q.research!.refs = []; q.research!.cites = []; }, () => v.refresh()));
  await del();
  eq('Rešerše: the source gone while asking – said so, not that it was deleted here', said, [GONE_MEANWHILE]);
  root.remove();
}

// ---------------------------------------------------------------- dialogs and files chosen: citations, images
{
  const { CiteMarks } = await import('../src/citeview');
  const { addRef, researchOf } = await import('../src/research');
  const wrap = div();
  const er = wrap.appendChild(document.createElement('div'));
  er.contentEditable = 'true';
  const ed = new ScriptEditor(er, { change: () => {}, caret: () => {} });
  ed.load(script());
  await settle();
  const said: string[] = [];
  let steps = 0;
  const marks = new CiteMarks({ editor: ed, paperWrap: wrap, project: () => p, readOnly: () => false, step: (f) => (steps++, f(p)), say: (t) => void said.push(t), openRef: () => {}, openResearch: () => {} });
  const r1 = addRef(p, { title: 'První' });
  const r2 = addRef(p, { title: 'Druhý' });
  const submit = (fill: (d: HTMLDialogElement) => void = () => {}) => {
    const d = document.querySelector<HTMLDialogElement>('dialog.cite-dialog')!;
    fill(d);
    const e = new Event('submit', { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'submitter', { value: d.querySelector('.btn.primary') });
    d.querySelector('form')!.dispatchEvent(e);
    d.close();
    d.dispatchEvent(new Event('close'));
  };
  const insert = (blockId: string) => {
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(ed.rangeFor(blockId, 0, 4)!);
    marks.insert();
  };
  const cites = () => researchOf(p).cites;
  const pick = (id: string) => (d: HTMLDialogElement) => {
    const l = d.querySelector<HTMLSelectElement>('.cite-list')!;
    l.value = id;
    l.dispatchEvent(new Event('change'));
  };
  insert('a1');
  remote((q) => (q.research!.refs = q.research!.refs.filter((x) => x.id !== r1.id)), () => {});
  submit(pick(r1.id));
  eq('citation: its source deleted while the dialog was open – not cited, said', [cites().length, said.pop()?.startsWith('Zdroj mezitím')], [0, true]);
  insert('a2');
  ed.applyExternal(script().filter((b) => b.id !== 'a2'), true, []);
  submit(pick(r2.id));
  eq('citation: its paragraph deleted meanwhile – not cited, said', [cites().length, said.pop()?.startsWith('Odstavec')], [0, true]);
  insert('a1');
  submit(pick(r2.id));
  eq('citation: nothing changed – cited', cites().map((c) => [c.blockId, c.ref === r2.id]), [['a1', true]]);
  const c = clone(cites()[0]);
  const open = () => (marks as unknown as { openDialog(c: unknown): void }).openDialog(c);
  const r3 = addRef(p, { title: 'Třetí' });
  open();
  remote((q) => (q.research!.cites[0].locator = 's. 9'), () => {});
  submit(pick(r3.id));
  eq('citation: another source chosen – the page a collaborator gave stays', [cites()[0].ref === r3.id, cites()[0].locator], [true, 's. 9']);
  Object.assign(c, clone(cites()[0]));
  open();
  remote((q) => (q.research!.cites[0].ref = r2.id), () => {});
  submit((d) => {
    const l = d.querySelector<HTMLInputElement>('input:not([type="search"])')!;
    l.value = '12';
    l.dispatchEvent(new Event('input'));
  });
  eq('citation: another page given – the source a collaborator chose stays', [cites()[0].ref === r2.id, cites()[0].locator], [true, '12']);
  open();
  remote((q) => (q.research!.cites = []), () => {});
  steps = 0;
  submit();
  eq('citation: removed while being edited – said, nothing written', [cites().length, steps, said.pop()?.startsWith('Citaci mezitím')], [0, 0, true]);
  wrap.remove();
}
{
  // Pictures chosen in a file dialog: the browser's own parts (the dialog, decoding, a canvas) are faked.
  const { ScriptImages } = await import('../src/scriptimageview');
  const { ShotView } = await import('../src/shotview');
  const { addShot } = await import('../src/shots');
  let chosen: () => void = () => {};
  const make = document.createElement.bind(document);
  (document as unknown as { createElement: unknown }).createElement = (tag: string, o?: never) => {
    const e = make(tag, o) as HTMLElement;
    if (tag === 'input')
      e.click = () => {
        chosen(); // a collaborator's change while the dialog is open
        Object.defineProperty(e, 'files', { value: [new File([new Uint8Array(10)], 'a.jpg', { type: 'image/jpeg' })] });
        e.dispatchEvent(new Event('change'));
      };
    if (tag === 'canvas') Object.assign(e, { getContext: () => ({ fillRect() {}, drawImage() {} }), toDataURL: () => 'data:image/jpeg;base64,QUJD' });
    return e;
  };
  G.Image = class {
    naturalWidth = 40;
    naturalHeight = 20;
    onload: () => void = () => {};
    set src(_v: string) {
      setTimeout(() => this.onload());
    }
  };
  const wrap = div();
  const er = wrap.appendChild(make('div'));
  er.contentEditable = 'true';
  const ed = new ScriptEditor(er, { change: () => {}, caret: () => {} });
  const doc = (size?: 50 | 75): Block[] => [...script(), { id: 'i1', type: 'image', text: '', img: { src: 'stary', w: 10, h: 10, ...(size ? { size } : {}) } }];
  const said: string[] = [];
  const si = new ScriptImages({ editor: ed, images: () => undefined, addImages: () => {}, project: () => p, readOnly: () => false, notify: (m) => void said.push(m), showScript: () => {} });
  const replace = async (b: Block[], then: Block[]) => {
    ed.load(b);
    (ed as unknown as { imageAtCaret: unknown }).imageAtCaret = () => ({ id: 'i1', img: b.find((x) => x.id === 'i1')?.img });
    chosen = () => void ed.applyExternal(then, true, []);
    await si.replace();
    return ed.getBlocks().find((x) => x.id === 'i1')?.img;
  };
  const got = await replace(doc(50), doc(75));
  eq('image: replaced – the width a collaborator set meanwhile stays', [got?.src !== 'stary', got?.w, got?.size, said], [true, 40, 75, []]);
  eq('image: removed meanwhile – nothing replaced, said', [await replace(doc(50), script()), said.length], [undefined, 1]);
  // „Vložit obrázek…“ at the last caret, a collaborator's paragraphs before it while the dialog is open.
  ed.load(script());
  delete (ed as unknown as { imageAtCaret?: unknown }).imageAtCaret;
  ed.focusBlockEnd('a1');
  chosen = () => {
    window.getSelection()!.removeAllRanges();
    ed.applyExternal([...added, ...script()], true, []);
    window.getSelection()!.removeAllRanges();
  };
  await si.pick();
  eq('image: inserted under the paragraph the caret was in', ed.getBlocks().map((x) => (x.type === 'image' ? 'IMG' : x.id)).join(' '), 'sX aX s1 a1 IMG s2 a2 s3 a3');
  wrap.remove();

  const shot = addShot(p, 's1') as unknown as { id: string };
  const root = div();
  const note: string[] = [];
  const sv = new ShotView(root, { project: () => p, scenes, change, readOnly: () => false, skipped: () => {}, openScene: () => undefined, say: (t) => void note.push(t) }, div());
  sv.setVisible(true);
  const set = async (id: string) => {
    (sv as unknown as { setImage(id: string): void }).setImage(id);
    await wait(20);
  };
  chosen = () => {};
  await set(shot.id);
  eq('Záběry: the picture chosen goes to the shot', !!p.shots!.find((s) => s.id === shot.id)?.image, true);
  chosen = () => remote((q) => (q.shots = []), () => sv.refresh());
  changes = 0;
  await set(shot.id);
  eq('Záběry: the shot deleted meanwhile – nothing written, said', [p.shots!.length, changes, note.length], [0, 0, 1]);
  root.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
