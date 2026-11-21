// Beat Board canvas gestures (pure state machine): mouse, pen, touch, read-only, cancel.
import { Gestures, GestureEnv, Intent, LONG_PRESS_MS, PointerKind, PointerSample } from '../src/gesture';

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

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
