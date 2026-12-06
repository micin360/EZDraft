// Zooming a workspace's content (issue #85, D-089): limits, stored values, two fingers and Ctrl+wheel,
// and gestures that belong to someone else (already handled, or starting in a field).
import './offline-setup';
import { attachPinch, clampZoom, cssZoomOf, parseZoom, pinchZoom, wheelZoom, ZOOM_MAX, ZOOM_MIN } from '../src/contentzoom';
import { getSetting, setSetting, storageChanged } from '../src/settings';
import { readProjectFile } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

eq('limits', [ZOOM_MIN, ZOOM_MAX], [0.5, 2]);
eq('clamp and round', [clampZoom(0.1), clampZoom(3), clampZoom(1.234), clampZoom(NaN), clampZoom(Infinity)], [0.5, 2, 1.23, 1, 1]);
eq('stored value', ['1.5', '0.5', '2', '0.4', '2.1', 'x', '', ' ', 'NaN'].map(parseZoom), [1.5, 0.5, 2, undefined, undefined, undefined, undefined, undefined, undefined]);
eq('pinch: fingers apart / together / no distance', [pinchZoom(1, 100, 150), pinchZoom(1, 100, 50), pinchZoom(1.2, 0, 50), pinchZoom(1, 100, 1000)], [1.5, 0.5, 1.2, 2]);
eq('wheel: up zooms in, down out, within limits', [wheelZoom(1, -100) > 1, wheelZoom(1, 100) < 1, wheelZoom(2, -1000), wheelZoom(0.5, 1000)], [true, true, 2, 0.5]);

// attachPinch on a fake element
type L = (e: unknown) => void;
const listeners = new Map<string, L[]>();
const el = {
  addEventListener: (t: string, fn: L) => listeners.set(t, [...(listeners.get(t) ?? []), fn]),
  removeEventListener: (t: string, fn: L) => listeners.set(t, (listeners.get(t) ?? []).filter((f) => f !== fn)),
} as unknown as HTMLElement;
const fire = (type: string, e: Record<string, unknown>) => {
  const ev = { defaultPrevented: false, target: null, preventDefault() { ev.defaultPrevented = true; }, ...e };
  for (const fn of listeners.get(type) ?? []) fn(ev);
  return ev;
};
const t = (x: number, y = 0) => ({ clientX: x, clientY: y });
let zoom = 1;
const sets: number[] = [];
const detach = attachPinch(el, { get: () => zoom, set: (z) => { zoom = z; sets.push(z); } });

fire('touchstart', { touches: [t(0), t(100)] });
const mv = fire('touchmove', { touches: [t(0), t(150)] });
eq('two fingers apart: zoom in, the page does not scroll', [zoom, mv.defaultPrevented], [1.5, true]);
fire('touchend', { touches: [t(0)] });
fire('touchmove', { touches: [t(0), t(300)] });
eq('after a finger lifts nothing changes', zoom, 1.5);
fire('touchstart', { touches: [t(0)] });
fire('touchmove', { touches: [t(10)] });
eq('one finger never zooms', zoom, 1.5);
fire('touchstart', { touches: [t(0), t(100)] });
fire('touchmove', { touches: [t(0), t(150)], defaultPrevented: true });
eq('a move someone else handled is left alone', zoom, 1.5);

const w = fire('wheel', { ctrlKey: true, metaKey: false, deltaY: -100, clientX: 0, clientY: 0 });
eq('Ctrl+wheel zooms (a touchpad pinch)', [zoom > 1.5, w.defaultPrevented], [true, true]);
const z1 = zoom;
const plain = fire('wheel', { ctrlKey: false, metaKey: false, deltaY: -100 });
eq('a plain wheel scrolls', [zoom, plain.defaultPrevented], [z1, false]);
fire('wheel', { ctrlKey: true, metaKey: false, deltaY: 100, defaultPrevented: true }); // would zoom out
eq('a wheel someone else handled (the timeline) is left alone', zoom, z1);

detach();
fire('wheel', { ctrlKey: true, metaKey: false, deltaY: -100 });
eq('detached: nothing more', zoom, z1);

// skip: a gesture starting in a field
const listeners2 = new Map<string, L[]>();
const el2 = { addEventListener: (ty: string, fn: L) => listeners2.set(ty, [...(listeners2.get(ty) ?? []), fn]), removeEventListener: () => {} } as unknown as HTMLElement;
let z2 = 1;
attachPinch(el2, { get: () => z2, set: (z) => (z2 = z), skip: () => true });
class FakeEl {}
(globalThis as Record<string, unknown>).Element ??= FakeEl;
const target = Object.create((globalThis as unknown as { Element: { prototype: object } }).Element.prototype);
for (const fn of listeners2.get('touchstart') ?? []) fn({ touches: [t(0), t(100)], target });
for (const fn of listeners2.get('touchmove') ?? []) fn({ touches: [t(0), t(200)], target, preventDefault() {} });
eq('a pinch starting where skip() says is not ours', z2, 1);

// the device settings
eq('content zoom settings default to 100 %', [getSetting('zoomBoard'), getSetting('zoomActs')], [1, 1]);
setSetting('zoomBoard', 1.4);
eq('stored under its own key', [localStorage.getItem('aidraft.zoom.board'), getSetting('zoomBoard')], ['1.4', 1.4]);
localStorage.setItem('aidraft.zoom.board', '9');
storageChanged('aidraft.zoom.board');
eq('an impossible stored zoom -> 100 %', getSetting('zoomBoard'), 1);
localStorage.removeItem('aidraft.zoom.board');
storageChanged('aidraft.zoom.board');

// The Beat Board timeline scale lives on the device (D-089); -1 = not set, the project's value applies.
eq('timeline scale: not set on a new device', getSetting('timelineZoom'), -1);
setSetting('timelineZoom', 0);
eq('timeline scale: 0 = the whole story, stored as text', [getSetting('timelineZoom'), localStorage.getItem('aidraft.zoom.timeline')], [0, '0']);
setSetting('timelineZoom', 12.5);
eq('timeline scale: px per unit kept', getSetting('timelineZoom'), 12.5);
for (const bad of ['-3', 'abc', '', '5000']) {
  localStorage.setItem('aidraft.zoom.timeline', bad);
  storageChanged('aidraft.zoom.timeline');
  eq(`timeline scale: "${bad}" stored -> not set`, getSetting('timelineZoom'), -1);
}
localStorage.removeItem('aidraft.zoom.timeline');
storageChanged('aidraft.zoom.timeline');
const bb = readProjectFile('src/beatboard.ts');
eq('beatboard.ts never writes the scale into the project any more', /view\.zoom\s*=/.test(bb), false);
eq('beatboard.ts reads the device scale first, the project value only when unset', /const d = getSetting\('timelineZoom'\);\s*return d >= 0 \? d : this\.data\.view\.zoom;/.test(bb), true);

// The page itself never zooms: the bars keep their size, the content zooms (D-089).
const vp = /<meta name="viewport" content="([^"]+)"/.exec(readProjectFile('index.html'))?.[1] ?? '';
eq('viewport: the page does not zoom', /user-scalable=no/.test(vp) && /maximum-scale=1(,|$)/.test(vp), true);
const main = readProjectFile('src/main.ts');
eq('main.ts zooms the content of Nástěnka and the acts (their own zoom elsewhere)', ['zoomBoard', 'zoomActs'].filter((k) => !main.includes(`key: '${k}'`)), []);
eq('Bible, Natáčení, Rozpočet and Export have no content zoom (fixed layout)', ['#bible-view', '#schedule-view', '#budget-view', '#export-view'].filter((s) => main.includes(`querySelector<HTMLElement>('${s}'), key:`)), []);

// Drag code divides by the effective zoom (sortable / multisort under a zoomed workspace).
{
  eq('cssZoomOf: the browser value when there is one', cssZoomOf({ currentCSSZoom: 1.5 } as unknown as Element), 1.5);
  const g = globalThis as { getComputedStyle?: unknown };
  const saved = g.getComputedStyle;
  g.getComputedStyle = (e: { z: string }) => ({ zoom: e.z });
  const parent = { z: '2', parentElement: null };
  const child = { z: 'normal', parentElement: { z: '0.75', parentElement: parent } };
  eq("cssZoomOf: else the product of own and ancestors' zoom", [cssZoomOf(child as unknown as Element), cssZoomOf(null)], [1.5, 1]);
  g.getComputedStyle = saved;
  const sortable = readProjectFile('src/sortable.ts');
  const multisort = readProjectFile('src/multisort.ts');
  const scaled = (src: string) => (src.match(/\/ z\b/g) ?? []).length;
  eq('sortable and multisort scale what they write by the zoom', [/const z = cssZoomOf\(container\)/.test(sortable), scaled(sortable), /const z = cssZoomOf\(root\)/.test(multisort), scaled(multisort)], [true, 14, true, 12]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
