// #598, D-211: the focused card stays the very same element when it moves (Alt + arrows on the timeline and in
// the acts), its value changes (H) or anything else redraws the board – a new element is read whole again by
// screen readers. Its new name waits until the focus leaves it; the arrows still read the current names.
// Also: the names and roles of „Stav“ / „Přiřazeno“, their menus and the scenes of the panel „Scény“.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _def = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { BeatBoard } = await import('../src/beatboard');
const { WorkApp } = await import('../src/workapp');
const { Sidebar } = await import('../src/sidebar');
const { getScenes } = await import('../src/scenes');
const { swapKeeping } = await import('../src/keepel');
const { closeContextMenu } = await import('../src/contextmenu');
const { DEFAULT_PLOTLINES, newProject } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { addStatus, addTask, ensureWork, setBoardMark } = await import('../src/work');
const { cardKey } = await import('../src/workdata');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ------------------------------------------------------------------ swapKeeping
{
  const make = (html: string) => {
    const t = document.createElement('div');
    t.innerHTML = html;
    return t;
  };
  const root = make('<section class="a" data-x="1"><i>1</i><b id="k" title="old" class="c">K</b><i>2</i></section><p>end</p>');
  document.body.append(root);
  const keep = root.querySelector('b')!;
  const parent = keep.parentElement!;
  const next = make('text<p>top</p><section class="z"><i>new</i><i>3</i><b class="d" lang="cs"><u>N</u></b></section>');
  const fresh = [...next.children];
  eq('swapKeeping: the element and its parent stay, the rest is new', swapKeeping(root, fresh, keep, next.querySelector('b')), true);
  eq('… content, order and attributes as drawn', root.innerHTML, '<p>top</p><section class="z"><i>new</i><i>3</i><b class="d" lang="cs"><u>N</u></b></section>');
  eq('… the same elements', [root.querySelector('b') === keep, keep.parentElement === parent, keep.isConnected], [true, true, true]);
  const skipped = make('<section class="z"><b class="e" lang="en">M</b></section>');
  swapKeeping(root, [...skipped.children], keep, skipped.querySelector('b'), ['lang']);
  eq('… a skipped attribute stays as it was', [keep.getAttribute('lang'), keep.className, keep.textContent], ['cs', 'e', 'M']);
  const deeper = make('<section><div><b>D</b></div></section>');
  eq('another depth: all replaced', [swapKeeping(root, [...deeper.children], keep, deeper.querySelector('b')), root.innerHTML, keep.isConnected], [false, '<section><div><b>D</b></div></section>', false]);
  const gone = make('<p>x</p>');
  eq('its counterpart gone: all replaced', [swapKeeping(root, [...gone.children], root.querySelector('b'), null), root.innerHTML], [false, '<p>x</p>']);
  root.remove();
}

// ------------------------------------------------------------------ the Beat Board
const p = newProject();
const wip = addStatus(ensureWork(p), 'Rozpracováno', '#aa5500')!;
const app = new WorkApp({
  project: () => p,
  scenes: () => [],
  readOnly: () => null,
  uid: () => null,
  peers: () => [],
  recordSide: () => {},
  undo: () => {},
  redo: () => {},
  changed: () => {},
  notice: () => {},
  prompt: () => Promise.resolve(null),
  locKey: () => null,
  openScene: () => {},
  openCard: () => {},
});
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
const board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, workUi: () => app.ui }, bar);
const data = p.beatBoard;
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 4 });
const B = newBeat(data, 'lane1', 10, { title: 'Zrada', length: 5 });
const C = newBeat(data, 'lane2', 20, { title: 'Návrat', length: 5 });
setBoardMark(data, cardKey(B.id), { s: typeof wip === 'string' ? wip : (wip as { id: string }).id });
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

// The view on the screen only (the other one keeps its last drawing, hidden).
const el = (id: string) => [...host.querySelectorAll<HTMLElement>(`.tl-beat[data-beat="${id}"], .ab-card[data-id="${id}"]`)].find((x) => !x.closest('[hidden]'))!;
const key = (k: string, o: KeyboardEventInit = {}) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
const live = () => board['phLive'].textContent;
const beat = (id: string) => board['data'].beats.find((b: { id: string }) => b.id === id)!;
let focuses: string[] = [];
document.addEventListener('focusin', (e) => focuses.push((e.target as HTMLElement).dataset?.beat ?? (e.target as HTMLElement).dataset?.id ?? '?'));
/** A key on the focused card: the card is still the same element with the focus, no other focus happened. */
const kept = async (k: string, o: KeyboardEventInit = {}) => {
  const was = document.activeElement;
  focuses = [];
  key(k, o);
  await settle();
  const c = document.activeElement as HTMLElement;
  return [c === was, c.isConnected, c === el(c.dataset.beat ?? c.dataset.id ?? ''), focuses.length];
};
const same = [true, true, true, 0];
const go = async (id: string) => {
  (document.activeElement as HTMLElement | null)?.blur();
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
  el(id).focus();
  await settle();
};

await go(A.id);
const name0 = el(A.id).getAttribute('aria-label');
eq('timeline: Alt+→ – the same element, the focus never left it', await kept('ArrowRight', { altKey: true }), same);
eq('… drawn at its new place, the result said', [beat(A.id).start, el(A.id).style.left !== '', el(A.id).title.includes('2,5–6,5'), live()], [2.5, true, true, 'Setkání: 2,5–6,5 min']);
eq('… its name not changed under the focus (it would be read whole)', el(A.id).getAttribute('aria-label'), name0);
eq('timeline: Alt+↓ to the next lane – the same element there', [await kept('ArrowDown', { altKey: true }), beat(A.id).laneId, el(A.id).closest<HTMLElement>('.tl-lane')!.dataset.lane, el(A.id).parentElement!.getAttribute('aria-label')], [same, 'lane2', 'lane2', 'Linka B-linka']);
eq('… every lane and card drawn once, each card where it belongs', [host.querySelectorAll('.tl-lane').length, [...host.querySelectorAll<HTMLElement>('.tl-beat')].map((x) => [x.dataset.beat, x.closest<HTMLElement>('.tl-lane')!.dataset.lane])], [
  board['data'].lanes.length,
  [[B.id, 'lane1'], [A.id, 'lane2'], [C.id, 'lane2']],
]);
const nameH = el(A.id).getAttribute('aria-label');
eq('H: the value – the same element, the result said, the name not changed under the focus', [await kept('h'), live().startsWith('Hodnota příběhu:'), el(A.id).getAttribute('aria-label') === nameH], [same, true, true]);
key('ArrowRight');
await settle();
eq('→ to the next card: the name of the one left is current again', [document.activeElement === el(C.id), el(A.id).getAttribute('aria-label')!.includes('linka B-linka'), el(A.id).getAttribute('aria-label')!.includes('2,5–6,5 min')], [true, true, true]);
key('ArrowLeft');
await settle();
eq('← back: its full current name is there to be read', [document.activeElement === el(A.id), el(A.id).getAttribute('aria-label')!.startsWith('Scéna: Setkání, linka B-linka')], [true, true]);
await kept('ArrowRight', { altKey: true });
focuses = [];
const was = document.activeElement;
board.undo();
await settle();
eq('Zpět (nothing else says it): the same element, its name current at once', [document.activeElement === was, was === el(A.id), focuses.length, el(A.id).getAttribute('aria-label')!.includes('2,5–6,5 min')], [true, true, 0, true]);
await kept('ArrowRight', { altKey: true });
beat(A.id).title = 'Shledání';
board['renderMain']();
await settle();
eq('redrawn by anything else after a key: the same element, its name current at once', [document.activeElement === was, was === el(A.id), el(A.id).getAttribute('aria-label')!.startsWith('Scéna: Shledání')], [true, true, true]);
beat(A.id).title = 'Setkání';
board.undo();
await settle();
// The scroll and the drawn timeline go on working on the kept elements.
eq('the timeline\'s scroller is the one in the page', board['scroll'] === host.querySelector('.tl-scroll'), true);

// A lane's head.
{
  const head = () => host.querySelector<HTMLElement>('.tl-lane-head[data-lane-head="lane1"]')!;
  head().focus();
  const h0 = head();
  board['renderMain']();
  await settle();
  eq('a lane head keeps its element and the focus', [head() === h0, document.activeElement === h0], [true, true]);
}

// The story's order.
board['setOrder']('story');
await go(A.id);
eq('by the story: Alt+→ – the same element', await kept('ArrowRight', { altKey: true }), same);
eq('… the help above the places is there once', host.querySelectorAll('.tl-chrono-help').length, 1);

for (const story of [false, true]) {
  board['setOrder'](story ? 'story' : 'script');
  board['setMode']('acts');
  await settle();
  await go(B.id);
  const list = () => [...el(B.id).parentElement!.querySelectorAll<HTMLElement>('.ab-card')].map((x) => x.dataset.id);
  const o0 = list();
  const k = o0.indexOf(B.id) > 0 ? 'ArrowUp' : 'ArrowDown';
  eq(`acts${story ? ' by the story' : ''}: Alt+${k} – the same element, the focus never left it`, await kept(k, { altKey: true }), same);
  eq('… at its new place, the result said', [list().indexOf(B.id) !== o0.indexOf(B.id), list().length, live().startsWith(story ? `V ději: ${list().indexOf(B.id) + 1}. z ` : 'Zrada: ')], [true, o0.length, true]);
}
board['setOrder']('script');
await go(B.id);
eq('acts: Alt+→ to the next act – the same element', [await kept('ArrowRight', { altKey: true }), el(B.id).closest<HTMLElement>('.ab-list')!.dataset.act], [same, '1']);

// ------------------------------------------------------------------ „Stav“ / „Přiřazeno“
{
  board['select']({ kind: 'beat', id: B.id });
  await settle();
  const pick = (k: string) => host.querySelector<HTMLButtonElement>(`.bb-work-sec [data-tag-key="${k}"]`)!;
  const face = (b: HTMLElement) => [b.tagName, b.getAttribute('aria-label'), b.getAttribute('aria-haspopup'), b.getAttribute('aria-expanded')];
  eq('the inspector\'s buttons say what they are', [face(pick('wk-status')), face(pick('wk-assign'))], [
    ['BUTTON', 'Stav: Rozpracováno', 'menu', 'false'],
    ['BUTTON', 'Přiřazeno: Nikomu', 'menu', 'false'],
  ]);
  for (const [k, name] of [['wk-status', 'Stav'], ['wk-assign', 'Přiřazeno']]) {
    pick(k).focus();
    pick(k).click();
    await settle();
    const menu = document.querySelector<HTMLElement>('.ctx-menu')!;
    const g = document.activeElement!.closest('[role="group"]');
    eq(`the menu „${name}“: named, also by the group around its items (read with the first one)`, [menu.getAttribute('role'), menu.getAttribute('aria-label'), g?.getAttribute('aria-label'), g?.parentElement === menu, document.activeElement!.getAttribute('role'), pick(k).getAttribute('aria-expanded')], ['menu', name, name, true, 'menuitem', 'true']);
    closeContextMenu();
  }
}

// ------------------------------------------------------------------ the dialog „Úkoly a stavy“
{
  addTask(ensureWork(p), { text: 'Ověřit rok' });
  app.open();
  await settle();
  const dlg = document.querySelector<HTMLElement>('#dlg-work')!;
  const names = ['script-status', 'script-assign'].map((k) => dlg.querySelector(`[data-key="${k}"]`)?.getAttribute('aria-label'));
  const who = dlg.querySelector<HTMLButtonElement>('[data-key^="who-"]')!;
  eq('the dialog\'s buttons say what they are', [...names, who.getAttribute('aria-label')], ['Stav: Bez stavu', 'Přiřazeno: Nikomu', 'Přiřazeno: Nikomu']);
  who.click();
  await settle();
  eq('… their menu is named', document.querySelector('.ctx-group')?.getAttribute('aria-label'), 'Přiřazeno');
  closeContextMenu();
  (dlg as HTMLDialogElement).close();
}

// ------------------------------------------------------------------ the scenes of the panel
{
  const blocks: Block[] = [
    { id: 's1', type: 'scene', text: 'INT. BYT - DEN', synopsis: 'Anna čeká.' } as Block,
    { id: 'c1', type: 'character', text: 'ANNA' },
    { id: 'd1', type: 'dialogue', text: 'Ahoj.' },
    { id: 's2', type: 'scene', text: 'EXT. LES - NOC' },
  ];
  const sh = document.createElement('div');
  document.body.append(sh);
  const sb = new Sidebar(sh, { select: () => {}, move: () => {}, remove: () => {}, insert: () => {}, plotLine: () => {} });
  sb.update(getScenes(blocks), DEFAULT_PLOTLINES.map((x) => ({ ...x })), 0);
  await settle();
  const mains = [...sh.querySelectorAll<HTMLElement>('.scene-main')];
  eq('a scene\'s name: its parts apart (never „DENANNA“)', mains.map((m) => m.getAttribute('aria-label')), ['INT. BYT - DEN, ANNA, Anna čeká.', 'EXT. LES - NOC']);
  const omitted = getScenes(blocks).map((s) => ({ ...s, omitted: true as const }));
  sb.update(omitted, DEFAULT_PLOTLINES.map((x) => ({ ...x })), 0);
  await settle();
  eq('an omitted scene says so', sh.querySelector('.scene-main')!.getAttribute('aria-label'), 'INT. BYT - DEN, vypuštěno, v odkladišti, ANNA, Anna čeká.');
  eq('… it starts with the visible heading (WCAG 2.5.3)', mains.every((m) => m.getAttribute('aria-label')!.startsWith(m.querySelector('.heading')!.textContent!)), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
