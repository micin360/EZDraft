// Beat Board canvas gestures (pure state machine): mouse, pen, touch, read-only, cancel.
import { Gestures, GestureEnv, Intent, LONG_PRESS_MS, MENU_ECHO_MS, PALM_MS, PointerKind, PointerSample } from '../src/gesture';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

let clock = 1000;
const P = (id: number, kind: PointerKind, x: number, y: number, o: Partial<PointerSample> = {}): PointerSample => ({ id, kind, x, y, t: (clock += 16), button: 0, shift: false, mod: false, alt: false, ...o });
const env = (o: Partial<GestureEnv> = {}): GestureEnv => ({ readOnly: false, spaceHeld: false, selectMode: false, selected: new Set(), vp: { x: 0, y: 0, zoom: 1 }, ...o });
const kinds = (xs: Intent[]) => xs.map((i) => i.t);
/** Down, moves, up; returns every intent. */
function drag(g: Gestures, kind: PointerKind, hit: string | null, path: [number, number][], e = env(), o: Partial<PointerSample> = {}): Intent[] {
  const out: Intent[] = [...g.pointerDown(P(1, kind, ...path[0], o), hit, e)];
  for (const pt of path.slice(1)) out.push(...g.pointerMove(P(1, kind, ...pt, o), e));
  out.push(...g.pointerUp(P(1, kind, ...path[path.length - 1], o), e));
  return out;
}
const last = <T extends Intent['t']>(xs: Intent[], t: T) => xs.filter((i) => i.t === t).pop() as Extract<Intent, { t: T }> | undefined;

// Mouse
{
  const g = new Gestures();
  const out = drag(g, 'mouse', 'A', [[10, 10], [12, 11], [60, 40], [110, 70]], env({ vp: { x: 0, y: 0, zoom: 2 } }));
  eq('mouse: drag an unselected card = select it, preview, ONE commit at pointer up (world units)', [kinds(out).filter((k, i, a) => a.indexOf(k) === i), last(out, 'move-commit')], [
    ['select', 'move-preview', 'move-commit'],
    { t: 'move-commit', ids: ['A'], dx: 50, dy: 30, free: false },
  ]);
  eq('mouse: below the threshold (4 px) nothing moves', kinds(drag(g, 'mouse', 'A', [[10, 10], [12, 11]], env({ selected: new Set(['A']) }))), ['select']);
  const multi = drag(g, 'mouse', 'B', [[0, 0], [50, 0]], env({ selected: new Set(['A', 'B', 'C']) }));
  eq('mouse: dragging a selected card moves the whole selection', last(multi, 'move-commit')!.ids.sort(), ['A', 'B', 'C']);
  const back = drag(g, 'mouse', 'A', [[0, 0], [50, 0], [2, 1]], env({ selected: new Set(['A']) }));
  eq('mouse: dragged back to the start = cancel, nothing stored', [kinds(back).includes('move-commit'), last(back, 'move-cancel')], [false, { t: 'move-cancel', ids: ['A'] }]);
  eq('mouse: Alt at release = no grid', last(drag(g, 'mouse', 'A', [[0, 0], [30, 0]], env(), { alt: true }), 'move-commit')!.free, true);
  eq('mouse: drag on empty space = lasso, then commit', kinds(drag(g, 'mouse', null, [[0, 0], [40, 30], [80, 60]])), ['lasso', 'lasso', 'lasso', 'lasso-commit']);
  eq('mouse: Shift + lasso adds', last(drag(g, 'mouse', null, [[0, 0], [40, 30]], env(), { shift: true }), 'lasso-commit')!.additive, true);
  eq('mouse: click on empty space clears the selection', drag(g, 'mouse', null, [[0, 0]], env({ selected: new Set(['A']) })), [{ t: 'select', ids: [], mode: 'replace' }]);
  eq('mouse: Ctrl+click toggles', drag(g, 'mouse', 'B', [[0, 0]], env({ selected: new Set(['A']) }), { mod: true }), [{ t: 'select', ids: ['B'], mode: 'toggle' }]);
  const pan = drag(g, 'mouse', 'A', [[0, 0], [30, 20]], env(), { button: 1 });
  eq('mouse: middle button = pan, also over a card', [kinds(pan), last(pan, 'viewport')!.vp], [['viewport'], { x: 30, y: 20, zoom: 1 }]);
  eq('mouse: Space + drag = pan', kinds(drag(g, 'mouse', null, [[0, 0], [30, 20]], env({ spaceHeld: true }))), ['viewport']);
  clock += 1000;
  g.pointerDown(P(1, 'mouse', 100, 100), null, env());
  g.pointerUp(P(1, 'mouse', 100, 100), env());
  g.pointerDown(P(1, 'mouse', 102, 101), null, env());
  eq('mouse: double click on empty space = new card', g.pointerUp(P(1, 'mouse', 102, 101), env()), [{ t: 'create', x: 102, y: 101 }]);
  clock += 1000;
  drag(g, 'mouse', 'A', [[5, 5]], env({ selected: new Set(['A']) }));
  eq('mouse: double click on a card = open it', drag(g, 'mouse', 'A', [[5, 5]], env({ selected: new Set(['A']) })), [{ t: 'open', id: 'A' }]);
  clock += 1000;
  drag(g, 'mouse', null, [[5, 5]]);
  clock += 400;
  eq('mouse: a slow double click (400 ms, Windows allows 500) still creates a card', kinds(drag(g, 'mouse', null, [[5, 5]])), ['create']);
  clock += 1000;
  drag(g, 'mouse', null, [[5, 5]]);
  clock += 600;
  eq('mouse: two clicks too far apart in time = no new card', kinds(drag(g, 'mouse', null, [[5, 5]])), ['select']);
  clock += 1000;
  drag(g, 'touch', null, [[5, 5]]);
  clock += 400;
  eq('touch: taps 400 ms apart are not a double tap', kinds(drag(g, 'touch', null, [[5, 5]])).includes('create'), false);
  eq('pointer bookkeeping: nothing held after a gesture; a held pointer is known', [g.active, (g.pointerDown(P(5, 'mouse', 0, 0), null, env()), g.holds(5)), (g.cancel(5), g.active)], [false, true, false]);
}

// Escape / cancel never commit
{
  const g = new Gestures();
  g.pointerDown(P(1, 'mouse', 0, 0), 'A', env());
  g.pointerMove(P(1, 'mouse', 50, 0), env());
  eq('Escape during a move = cancel, nothing committed', [g.escape(), g.pointerUp(P(1, 'mouse', 60, 0), env())], [[{ t: 'move-cancel', ids: ['A'] }], []]);
  g.pointerDown(P(1, 'touch', 0, 0), 'A', env());
  g.pointerMove(P(1, 'touch', 50, 0), env());
  eq('pointercancel during a move = cancel; then idle', [g.cancel(1), g.busy], [[{ t: 'move-cancel', ids: ['A'] }], false]);
  g.pointerDown(P(1, 'mouse', 0, 0), null, env());
  g.pointerMove(P(1, 'mouse', 50, 50), env());
  eq('Escape during a lasso removes it without selecting', g.escape(), [{ t: 'lasso', rect: null, additive: false }]);
  g.pointerUp(P(1, 'mouse', 50, 50), env());
}

// Read-only: select, lasso, pan – never move or create
{
  const g = new Gestures();
  const ro = env({ readOnly: true });
  eq('read-only: dragging a card moves nothing', kinds(drag(g, 'mouse', 'A', [[0, 0], [50, 0], [80, 0]], ro)).includes('move-commit'), false);
  eq('read-only (touch): dragging a card pans instead', kinds(drag(g, 'touch', 'A', [[0, 0], [50, 0]], ro)).includes('viewport'), true);
  clock += 1000;
  drag(g, 'mouse', null, [[0, 0]], ro);
  eq('read-only: double click creates nothing', drag(g, 'mouse', null, [[0, 0]], ro), []);
  eq('read-only: lasso still selects', kinds(drag(g, 'mouse', null, [[0, 0], [40, 40]], ro)).includes('lasso-commit'), true);
}

// Touch
{
  const g = new Gestures();
  eq('touch: one finger on empty space = pan', kinds(drag(g, 'touch', null, [[0, 0], [20, 20]])), ['timer', 'viewport']);
  eq('touch: threshold 8 px', kinds(drag(g, 'touch', 'A', [[0, 0], [5, 5]])), ['timer', 'select']);
  eq('touch: one finger on a card = move it', last(drag(g, 'touch', 'A', [[0, 0], [30, 0]]), 'move-commit')!.ids, ['A']);
  eq('touch in "Vybrat" mode: empty space = lasso (adds), tap toggles', [
    last(drag(g, 'touch', null, [[0, 0], [40, 40]], env({ selectMode: true })), 'lasso-commit')!.additive,
    last(drag(g, 'touch', 'B', [[300, 300]], env({ selectMode: true })), 'select'),
  ], [true, { t: 'select', ids: ['B'], mode: 'toggle' }]);

  // Two fingers: a running move is cancelled and becomes a pinch; lifting one finger does nothing more
  const e = env();
  g.pointerDown(P(1, 'touch', 100, 100), 'A', e);
  g.pointerMove(P(1, 'touch', 120, 100), e);
  const second = g.pointerDown(P(2, 'touch', 200, 100), null, e);
  const zoom = g.pointerMove(P(2, 'touch', 300, 100), e);
  g.pointerUp(P(2, 'touch', 300, 100), e);
  const after = g.pointerMove(P(1, 'touch', 160, 140), e);
  eq('touch: second finger cancels the move and pinches; one finger left = nothing', [second, (zoom[0] as { vp: { zoom: number } }).vp.zoom > 1, after, g.pointerUp(P(1, 'touch', 160, 140), e), g.busy], [
    [{ t: 'move-cancel', ids: ['A'] }],
    true,
    [],
    [],
    false,
  ]);

  // Long press
  const d = g.pointerDown(P(1, 'touch', 50, 50), 'A', e);
  const t0 = clock;
  eq('touch: long press asks for a timer', d, [{ t: 'timer', ms: LONG_PRESS_MS }]);
  eq('touch: long press = select + menu, then the lifted finger does nothing', [g.timer(t0 + LONG_PRESS_MS, e), g.pointerUp(P(1, 'touch', 50, 50), e)], [
    [
      { t: 'select', ids: ['A'], mode: 'replace' },
      { t: 'menu', x: 50, y: 50, hit: 'A' },
    ],
    [],
  ]);
  g.pointerDown(P(1, 'touch', 50, 50), 'A', e);
  g.pointerMove(P(1, 'touch', 80, 50), e);
  eq('touch: the timer after the finger moved does nothing', g.timer(clock + LONG_PRESS_MS, e), []);
  g.pointerUp(P(1, 'touch', 80, 50), e);
  clock += 1000;
  drag(g, 'touch', null, [[10, 10]]);
  eq('touch: double tap on empty space = new card', last(drag(g, 'touch', null, [[12, 12]]), 'create'), { t: 'create', x: 12, y: 12 });
}

// Pen behaves like a mouse
{
  const g = new Gestures();
  eq('pen: drag on empty space = lasso', kinds(drag(g, 'pen', null, [[0, 0], [30, 30]])).includes('lasso-commit'), true);
  eq('pen: drag a card = move', last(drag(g, 'pen', 'A', [[0, 0], [30, 0]]), 'move-commit')!.ids, ['A']);
}

// Other pointers / buttons
{
  const g = new Gestures();
  eq('right button down starts nothing (context menu comes from the DOM event)', g.pointerDown(P(1, 'mouse', 0, 0, { button: 2 }), 'A', env()), []);
  eq('contextmenu on an unselected card selects it + menu', g.contextMenu(5, 6, 'A', env()), [
    { t: 'select', ids: ['A'], mode: 'replace' },
    { t: 'menu', x: 5, y: 6, hit: 'A' },
  ]);
  eq('moves of an unknown pointer are ignored', g.pointerMove(P(9, 'mouse', 5, 5), env()), []);
}

// C1 (D-060 (5)): a long press with a pen opens the menu too
{
  const g = new Gestures();
  clock += 2000;
  const down = g.pointerDown(P(1, 'pen', 50, 50), 'A', env());
  eq('C1 pen: pressing a card starts the long-press timer', kinds(down), ['select', 'timer']);
  const fired = g.timer(clock + LONG_PRESS_MS, env({ selected: new Set(['A']) }));
  eq('C1 pen: held 400 ms -> select + menu', kinds(fired), ['select', 'menu']);
  g.pointerUp(P(1, 'pen', 50, 50), env());
  // A pen tap (lifted before the timer) is a click; the timer firing later does nothing
  clock += 2000;
  g.pointerDown(P(1, 'pen', 10, 10), 'B', env());
  g.pointerUp(P(1, 'pen', 10, 10), env());
  eq('C1 pen: a quick tap is no long press', g.timer(clock + LONG_PRESS_MS, env()), []);
  // The mouse never long-presses
  clock += 2000;
  eq('C1 mouse: no long-press timer', kinds(g.pointerDown(P(1, 'mouse', 10, 10), 'B', env())).includes('timer'), false);
  g.pointerUp(P(1, 'mouse', 10, 10), env());
}
// C1: palm rejection
{
  const g = new Gestures();
  clock += 2000;
  g.pointerDown(P(1, 'pen', 10, 10), null, env());
  eq('C1 palm: a touch while the pen is down is ignored', g.pointerDown(P(2, 'touch', 200, 200), null, env()), []);
  clock += PALM_MS + 200; // the pen held still for a while
  eq('C1 palm: … also when the pen has been held still for long', g.pointerDown(P(9, 'touch', 220, 220), null, env()), []);
  g.pointerUp(P(9, 'touch', 220, 220), env());
  eq('C1 palm: … and its moves too (no pan)', g.pointerMove(P(2, 'touch', 260, 260), env()), []);
  g.pointerUp(P(2, 'touch', 260, 260), env());
  const lasso = [...g.pointerMove(P(1, 'pen', 60, 60), env()), ...g.pointerUp(P(1, 'pen', 60, 60), env())];
  eq('C1 palm: the pen\'s lasso goes on undisturbed', kinds(lasso).includes('lasso-commit'), true);
  eq('C1 palm: a touch right after the pen left is ignored', g.pointerDown(P(3, 'touch', 200, 200), null, env()), []);
  g.pointerUp(P(3, 'touch', 200, 200), env());
  clock += PALM_MS + 10;
  eq('C1 palm: a touch a moment later works again (pan)', kinds([...g.pointerDown(P(4, 'touch', 0, 0), null, env()), ...g.pointerMove(P(4, 'touch', 40, 0), env())]).includes('viewport'), true);
  g.pointerUp(P(4, 'touch', 40, 0), env());
  // The palm first, then the pen: the palm's move is cancelled, the pen takes over
  clock += 2000;
  g.pointerDown(P(5, 'touch', 0, 0), 'A', env({ selected: new Set(['A']) }));
  g.pointerMove(P(5, 'touch', 50, 0), env({ selected: new Set(['A']) }));
  const pen = g.pointerDown(P(6, 'pen', 300, 300), null, env());
  eq('C1 palm: a pen after a palm cancels the palm\'s move', last(pen, 'move-cancel'), { t: 'move-cancel', ids: ['A'] });
  eq('C1 palm: … the palm\'s further moves do nothing', g.pointerMove(P(5, 'touch', 90, 0), env()), []);
  const penLasso = [...g.pointerMove(P(6, 'pen', 340, 340), env()), ...g.pointerUp(P(6, 'pen', 340, 340), env())];
  g.pointerUp(P(5, 'touch', 90, 0), env());
  eq('C1 palm: … and the pen works normally', kinds(penLasso).includes('lasso-commit'), true);
}
// C1: the system's context menu after a long press is not a second menu
{
  const g = new Gestures();
  clock += 2000;
  g.pointerDown(P(1, 'touch', 50, 50), 'A', env());
  const t = clock + LONG_PRESS_MS;
  eq('C1 menu: long press opens the menu', kinds(g.timer(t, env())).includes('menu'), true);
  eq('C1 menu: the system\'s contextmenu right after = nothing (no second menu)', g.contextMenu(50, 50, 'A', env(), t + 100), []);
  g.pointerUp(P(1, 'touch', 50, 50), env());
  eq('C1 menu: … also when it comes after the finger was lifted', g.contextMenu(50, 50, 'A', env(), t + 300), []);
  eq('C1 menu: a right click later opens the menu again', kinds(g.contextMenu(50, 50, 'A', env(), t + MENU_ECHO_MS + 10)), ['select', 'menu']);
  // A contextmenu while a finger is still held (before the 400 ms) = the long press decides
  clock += 2000;
  g.pointerDown(P(2, 'touch', 10, 10), null, env());
  eq('C1 menu: contextmenu while a finger is held = nothing', g.contextMenu(10, 10, null, env(), clock + 5000), []);
  g.pointerUp(P(2, 'touch', 10, 10), env());
}

// C1 G4: a palm's pointercancel never ends the pen's work
{
  const g = new Gestures();
  clock += 2000;
  g.pointerDown(P(1, 'pen', 0, 0), 'A', env({ selected: new Set(['A']) }));
  g.pointerMove(P(1, 'pen', 40, 0), env({ selected: new Set(['A']) }));
  g.pointerDown(P(2, 'touch', 300, 300), null, env()); // palm, ignored
  eq('C1 G4: cancel of an ignored palm = nothing', g.cancel(2), []);
  eq('C1 G4: cancel of a pointer never held (a press on the panel) = nothing', g.cancel(77), []);
  eq('C1 G4: … the pen still moves and commits', last([...g.pointerMove(P(1, 'pen', 60, 0), env({ selected: new Set(['A']) })), ...g.pointerUp(P(1, 'pen', 60, 0), env({ selected: new Set(['A']) }))], 'move-commit')!.dx, 60);
}
// C1 G4: a pen hovering (moves without touching) never blocks fingers
{
  const g = new Gestures();
  clock += 2000;
  g.pointerMove(P(1, 'pen', 10, 10), env());
  eq('C1 G4: a hovering pen doesn\'t block a finger', kinds([...g.pointerDown(P(2, 'touch', 0, 0), null, env()), ...g.pointerMove(P(2, 'touch', 40, 0), env())]).includes('viewport'), true);
  g.pointerUp(P(2, 'touch', 40, 0), env());
}
// C1 G4: the pen after a palm's pan puts the view back
{
  const g = new Gestures();
  clock += 2000;
  const vp0 = { x: 5, y: 7, zoom: 1 };
  g.pointerDown(P(1, 'touch', 0, 0), null, env({ vp: vp0 }));
  g.pointerMove(P(1, 'touch', 80, 0), env({ vp: vp0 }));
  eq('C1 G4: pen after a palm pan -> the view back where it was', last(g.pointerDown(P(2, 'pen', 300, 300), null, env()), 'viewport')!.vp, vp0);
  g.pointerUp(P(2, 'pen', 300, 300), env());
  g.pointerUp(P(1, 'touch', 80, 0), env());
}
// C1 G4: a long press held long – the system menu at lifting is still the same press
{
  let now = 0;
  const g = new Gestures(() => now);
  clock += 2000;
  g.pointerDown(P(1, 'touch', 50, 50), 'A', env());
  const t0 = clock + LONG_PRESS_MS;
  g.timer(t0, env()); // the menu at t0
  now = t0 + 2000; // lifted 2 s later
  g.pointerUp(P(1, 'touch', 50, 50), env());
  eq('C1 G4: held long, system menu right after lifting = nothing', g.contextMenu(50, 50, 'A', env(), t0 + 2100), []);
  eq('C1 G4: … a right click a while later works', kinds(g.contextMenu(50, 50, 'A', env(), t0 + 4000)), ['select', 'menu']);
}
// C1 G4: the pen's barrel button (button 2) still opens the menu; a cancel without id clears palms
{
  let now = 0;
  const g = new Gestures(() => now);
  clock += 2000;
  g.pointerDown(P(1, 'pen', 10, 10, { button: 2 }), null, env());
  eq('C1 G4: pen barrel button held -> the system menu opens', kinds(g.contextMenu(10, 10, null, env(), 100)), ['menu']);
  g.pointerUp(P(1, 'pen', 10, 10, { button: 2 }), env());
  clock += 2000;
  g.pointerDown(P(2, 'pen', 10, 10), null, env());
  g.pointerDown(P(3, 'touch', 200, 200), null, env()); // palm
  g.pointerUp(P(2, 'pen', 10, 10), env());
  eq('C1 G4: a palm still lying -> no right-click menu meanwhile', g.contextMenu(10, 10, null, env(), 50_000), []);
  g.pointerUp(P(3, 'touch', 200, 200), env());
  eq('C1 G4: the palm lifted -> the right click works', kinds(g.contextMenu(10, 10, null, env(), 55_000)), ['menu']);
  // A palm first, then the pen: the palm stays ignored until lifted
  clock += 2000;
  g.pointerDown(P(4, 'touch', 0, 0), null, env());
  g.pointerMove(P(4, 'touch', 30, 0), env());
  g.pointerDown(P(5, 'pen', 300, 300), null, env());
  g.pointerUp(P(5, 'pen', 300, 300), env());
  eq('C1 G4: the palm the pen took over -> no right-click menu while it lies', g.contextMenu(10, 10, null, env(), 58_000), []);
  g.pointerDown(P(3, 'touch', 200, 200), null, env());
    g.cancel(); // blur: the palm's lift may never come
  eq('C1 G4: after a cancel (blur) the right click works again', kinds(g.contextMenu(10, 10, null, env(), 60_000)), ['menu']);
}

// C2: auto-scroll at the edge, moves and lassos anchored in the world
{
  const area = { left: 100, top: 30, right: 1000, bottom: 700 };
  const g = new Gestures();
  clock += 2000;
  const e0 = env({ selected: new Set(['A']), area });
  g.pointerDown(P(1, 'mouse', 500, 300), 'A', e0);
  const mid = g.pointerMove(P(1, 'mouse', 600, 300), e0);
  eq('C2: away from the edge -> no auto-scroll', kinds(mid).includes('autoscroll'), false);
  const near = g.pointerMove(P(1, 'mouse', 990, 300), e0);
  eq('C2: 10 px from the right edge -> scroll right, faster the closer', last(near, 'autoscroll'), { t: 'autoscroll', vx: 600, vy: 0 });
  eq('C2: the same speed again -> not told again', kinds(g.pointerMove(P(1, 'mouse', 990, 300), e0)).includes('autoscroll'), false);
  // The view scrolled by 200 px meanwhile (vp.x -200): the same pointer position = 200 world px further
  const scrolled = env({ selected: new Set(['A']), area, vp: { x: -200, y: 0, zoom: 1 } });
  eq('C2: the card stays under the pointer while the view scrolls (world anchor)', last(g.pointerMove(P(1, 'mouse', 990, 300), scrolled), 'move-preview')!.dx, 690);
  const up = g.pointerUp(P(1, 'mouse', 990, 300), scrolled);
  eq('C2: release -> scrolling stops, the commit in world px', [kinds(up)[0], last(up, 'autoscroll'), last(up, 'move-commit')!.dx], ['autoscroll', { t: 'autoscroll', vx: 0, vy: 0 }, 690]);
  // Lasso near the top-left (inside the rulers' inset)
  clock += 2000;
  const e1 = env({ area });
  g.pointerDown(P(2, 'mouse', 400, 400), null, e1);
  const l = g.pointerMove(P(2, 'mouse', 105, 35), e1);
  eq('C2: lasso at the top-left edge (next to the rulers) -> scroll up-left', last(l, 'autoscroll'), { t: 'autoscroll', vx: -700, vy: -700 });
  // The view scrolled 100 px to the left/up: the lasso's start stays where it was in the world
  const e2 = env({ area, vp: { x: 100, y: 100, zoom: 1 } });
  eq('C2: the lasso keeps its start in the world', last(g.pointerMove(P(2, 'mouse', 105, 35), e2), 'lasso')!.rect, { x: 105, y: 35, w: 395, h: 465 });
  eq('C2: Esc stops scrolling too', kinds(g.escape()), ['autoscroll', 'lasso']);
  g.pointerUp(P(2, 'mouse', 105, 35), e2);
  // A pinch out of a move near the edge stops scrolling; a cancel too
  clock += 2000;
  const t0 = env({ selected: new Set(['A']), area });
  g.pointerDown(P(3, 'touch', 500, 300), 'A', t0);
  g.pointerMove(P(3, 'touch', 995, 300), t0);
  eq('C2: a second finger (pinch) stops scrolling', kinds(g.pointerDown(P(4, 'touch', 600, 300), null, t0)).includes('autoscroll'), true);
  g.pointerUp(P(4, 'touch', 600, 300), t0);
  g.pointerUp(P(3, 'touch', 995, 300), t0);
  clock += 2000;
  g.pointerDown(P(5, 'mouse', 500, 300), 'A', t0);
  g.pointerMove(P(5, 'mouse', 500, 695), t0);
  eq('C2: pointercancel stops scrolling', last(g.cancel(5), 'autoscroll'), { t: 'autoscroll', vx: 0, vy: 0 });
  // Pan (not a move / lasso) never auto-scrolls
  clock += 2000;
  eq('C2: panning near the edge never auto-scrolls', kinds([...g.pointerDown(P(6, 'touch', 500, 300), null, t0), ...g.pointerMove(P(6, 'touch', 995, 300), t0)]).includes('autoscroll'), false);
  g.pointerUp(P(6, 'touch', 995, 300), t0);
}

// C2 G4: released at the start on the screen after the view scrolled = still a move; lasso commit
// after scrolling; the anchor with a zoom
{
  const area = { left: 100, top: 30, right: 1000, bottom: 700 };
  const g = new Gestures();
  clock += 2000;
  const e0 = env({ selected: new Set(['A']), area });
  g.pointerDown(P(1, 'mouse', 500, 300), 'A', e0);
  g.pointerMove(P(1, 'mouse', 990, 300), e0);
  const moved = env({ selected: new Set(['A']), area, vp: { x: -300, y: 0, zoom: 1 } });
  g.pointerMove(P(1, 'mouse', 501, 300), moved);
  eq('C2 G4: back at the start on the screen after scrolling 300 px -> still a move of 301 px', last(g.pointerUp(P(1, 'mouse', 501, 300), moved), 'move-commit')?.dx, 301);
  clock += 2000;
  g.pointerDown(P(2, 'mouse', 400, 400), null, env({ area }));
  g.pointerMove(P(2, 'mouse', 105, 35), env({ area }));
  const up = g.pointerUp(P(2, 'mouse', 105, 35), env({ area, vp: { x: 100, y: 100, zoom: 1 } }));
  eq('C2 G4: the lasso committed after scrolling covers from its start in the world', last(up, 'lasso-commit')!.rect, { x: 105, y: 35, w: 395, h: 465 });
  clock += 2000;
  const z = env({ selected: new Set(['A']), area, vp: { x: 0, y: 0, zoom: 2 } });
  g.pointerDown(P(3, 'mouse', 400, 300), 'A', z);
  g.pointerMove(P(3, 'mouse', 410, 300), z);
  const zs = env({ selected: new Set(['A']), area, vp: { x: -100, y: 0, zoom: 2 } });
  eq('C2 G4: anchored in the world with zoom 2 (10 screen px + the view scrolled 100 px = 55 world px)', last(g.pointerMove(P(3, 'mouse', 410, 300), zs), 'move-preview')!.dx, 55);
  g.pointerDown(P(8, 'pen', 600, 300), null, zs); // another pointer held meanwhile
  eq('C2 G4: the driving pointer is known (not another one held)', [g.drives(3), g.drives(8), g.moving], [true, false, true]);
  g.pointerUp(P(8, 'pen', 600, 300), zs);
  g.pointerUp(P(3, 'mouse', 400, 300), zs);
  eq('C2 G4: nothing moving after release', g.moving, false);
}

// D-098: the wheel during a gesture – pans during a move / lasso only, never zooms then
{
  const g = new Gestures();
  const w = () => [g.wheelAllowed(false), g.wheelAllowed(true)];
  eq('wheel: no gesture -> pan and zoom', w(), [true, true]);
  g.pointerDown(P(1, 'mouse', 0, 0), 'A', env());
  eq('wheel: pressed on a card, not yet moving -> nothing (the anchor is the view at the press)', w(), [false, false]);
  g.pointerMove(P(1, 'mouse', 50, 0), env());
  eq('wheel: moving a card -> pan only', w(), [true, false]);
  g.pointerUp(P(1, 'mouse', 50, 0), env());
  g.pointerDown(P(1, 'mouse', 0, 0), null, env());
  g.pointerMove(P(1, 'mouse', 40, 30), env());
  eq('wheel: drawing a lasso -> pan only', [g.moving, ...w()], [true, true, false]);
  g.pointerUp(P(1, 'mouse', 40, 30), env());
  g.pointerDown(P(1, 'mouse', 0, 0), null, env({ spaceHeld: true }));
  g.pointerMove(P(1, 'mouse', 40, 30), env({ spaceHeld: true }));
  eq('wheel: panning (Space + drag) -> nothing', [g.busy, g.moving, ...w()], [true, false, false, false]);
  g.pointerUp(P(1, 'mouse', 40, 30), env({ spaceHeld: true }));
  g.pointerDown(P(1, 'touch', 0, 0), null, env());
  g.pointerDown(P(2, 'touch', 100, 0), null, env());
  g.pointerMove(P(2, 'touch', 140, 0), env());
  eq('wheel: two fingers -> nothing', [g.busy, ...w()], [true, false, false]);
  g.cancel();
  eq('wheel: after the gesture -> pan and zoom again', w(), [true, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
