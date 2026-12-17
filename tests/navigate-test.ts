// "Ukázat v …" between workspaces (#193): places per target, the menu items, the one registered revealer.
import { canReveal, FLASH_MS, flash, placeLabel, PLACES, reveal, revealItems, revealMenu, setRevealer, type RevealTarget } from '../src/navigate';
import { isWorkspaceId } from '../src/workspaces';
import type { MenuItem } from '../src/contextmenu';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const labels = (items: MenuItem[]) => items.map((i) => i.label);
const scene: RevealTarget = { kind: 'scene', id: 's1' };

{
  eq('every place is a real workspace', Object.values(PLACES).flat().every((p) => isWorkspaceId(p)), true);
  eq('a scene: script, Nástěnka, Beat Board, Natáčení', PLACES.scene, ['editor', 'board', 'beats', 'schedule']);
  eq('place labels: the Editor reads „Scénář“', ['editor', 'board', 'beats', 'schedule', 'bible'].map((p) => placeLabel(p as never)), ['Scénář', 'Nástěnka', 'Beat Board', 'Natáčení', 'Bible']);
  eq('canReveal: a scene not in the Bible, a card only on the Beat Board', [canReveal(scene, 'bible'), canReveal({ kind: 'beat', id: 'b' }, 'beats'), canReveal({ kind: 'beat', id: 'b' }, 'board')], [false, true, false]);
}

{
  eq('items: the own window left out', labels(revealItems(scene, 'board')), ['Scénář', 'Beat Board', 'Natáčení']);
  eq('items: several skipped, null ignored', labels(revealItems(scene, ['schedule', 'editor', null])), ['Nástěnka', 'Beat Board']);
  eq('items: nothing skipped', labels(revealItems(scene)), ['Scénář', 'Nástěnka', 'Beat Board', 'Natáčení']);
  const m = revealMenu(scene, ['board', 'editor']);
  eq('menu: one „Ukázat v“ entry with a submenu', [m.length, m[0].label, labels(m[0].submenu ?? [])], [1, 'Ukázat v', ['Beat Board', 'Natáčení']]);
  eq('menu: nowhere else to go = no entry', revealMenu({ kind: 'entity', id: 'e' }, 'bible'), []);
}

{
  const calls: string[] = [];
  setRevealer(null);
  reveal(scene, 'board'); // nothing registered (e.g. before main.ts): no error, nothing happens
  setRevealer((t, p) => calls.push(`${t.kind}:${t.id}@${p}`));
  revealItems(scene, 'editor').find((i) => i.label === 'Natáčení')?.action?.();
  reveal(scene, 'bible'); // a place that cannot show a scene: never reaches the revealer
  reveal({ kind: 'beat', id: 'b1' }, 'beats');
  eq('reveal: the menu item and direct calls go through the one revealer, only to valid places', calls, ['scene:s1@schedule', 'beat:b1@beats']);
  setRevealer(null);
}

{
  const cls = new Set<string>();
  const timers: [() => void, number][] = [];
  const el = { classList: { add: (c: string) => cls.add(c), remove: (c: string) => cls.delete(c) } };
  flash(el, (fn, ms) => timers.push([fn, ms]));
  eq('flash: highlighted, removed after FLASH_MS', [cls.has('reveal-flash'), timers.length, timers[0][1]], [true, 1, FLASH_MS]);
  timers[0][0]();
  eq('flash: the highlight goes away', cls.has('reveal-flash'), false);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
