// A collaborator's change that arrives while a question, a menu, a dialog or a drag is open (#575): what is done
// after the answer goes to the item meant (by its id) in the project as it is then – never by an old place, never
// over what they wrote meanwhile. window.confirm is faked: the change comes before it answers, as with the desktop
// app's question, which doesn't stop the app.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block, Project } from '../src/types';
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
const { askDelete, CHANGED_WHILE_ASKING, STILL_CHANGING } = await import('../src/askdelete');
const { applySharedBoard, newBeat } = await import('../src/story');
const { newEntity } = await import('../src/bible');
const { closeContextMenu } = await import('../src/contextmenu');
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
  eq('ask: read-only meanwhile – no', await askDelete(q), 'no');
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
  let project = newProject([]);
  let ro = false;
  let writes = 0;
  const said: string[] = [];
  const host = { project: () => project, blocks: () => clone(blocks), readOnly: () => ro, replace: (b: Block[]) => { writes++; blocks = b; }, say: (t: string) => void said.push(t) };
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

  blocks = script();
  plan(() => void (ro = true));
  await removeScene(host, 's2');
  eq('scene: read-only meanwhile – nothing deleted', blocks.length, 6);
  ro = false;
  plan(() => void (project = newProject([])));
  await removeScene(host, 's2');
  eq('scene: another project opened meanwhile – nothing deleted', blocks.length, 6);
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
  const n: Block[] = [{ id: 'n', type: 'scene', text: '' }];
  eq('insert: in front of a scene, at the end, the scene gone', [order(insertBefore(b, 's2', n)), order(insertBefore(b, null, n)), insertBefore(b, 'x', n)], ['s1 n s2 s3', 's1 s2 s3 n', null]);
}

// ---------------------------------------------------------------- the Nástěnka and the panel of scenes: menus, a drag
for (const which of ['Nástěnka', 'panel'] as const) {
  const calls: unknown[][] = [];
  const ev = {
    open: () => {}, select: () => {}, synopsis: () => {}, color: () => {}, renamePlotLine: () => {}, addPlotLine: () => '', removePlotLine: () => {}, setPlotLineColor: () => {},
    move: (...a: unknown[]) => void calls.push(['move', ...a]),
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
  const drag = async (end: () => void) => {
    pe('pointerdown', 0, items()[0].querySelector('.drag-handle')!);
    pe('pointermove', 40, window);
    show([...added, ...script()]);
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
  for (const k of ['noteTags', 'notes', 'schedule', 'bible', 'budget', 'shots', 'research'] as const) (p as unknown as Record<string, unknown>)[k] = next[k];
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
  const k3 = add('K3');
  board.refreshExternal();
  plan(() => swap((q) => (q.beatBoard.beats = [])));
  const undo = board.undoMark();
  await del(k3);
  eq('Beat Board: gone while asking – no step of the history, said', [board.undoMark() === undo, host.textContent!.includes('už mezitím smazal kolega')], [true, true]);

  // „Smazat linku i s kartičkami“ of a menu opened before.
  add('L1', 'lane2');
  board.refreshExternal();
  const menu = () => board.lineDeleteMenu('lane2')!;
  const last = (m: { action?: () => void }[]) => m[m.length - 1].action!();
  let m = menu();
  swap((q) => void newBeat(q.beatBoard, 'lane2', 1, { title: 'Od kolegy' }));
  last(m);
  eq('Beat Board: a card added into the line since the menu opened – nothing deleted, said', [cards(), p.beatBoard.lanes.some((l) => l.id === 'lane2'), host.textContent!.includes('Kolega mezitím změnil kartičky')], [['L1', 'Od kolegy'], true, true]);
  m = menu();
  swap((q) => (q.beatBoard.beats[0].text = 'přepsáno'));
  last(m);
  eq('Beat Board: … nor one written into', cards(), ['L1', 'Od kolegy']);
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
  host.remove();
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
  said.length = 0;
  plan(() => remote((q) => { q.research!.refs = []; q.research!.cites = []; }, () => v.refresh()));
  await del();
  eq('Rešerše: the source gone while asking – said so, not that it was deleted here', said, ['Zdroj už mezitím někdo smazal.']);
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
