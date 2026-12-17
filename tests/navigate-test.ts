// "Ukázat v …" between workspaces (#193): places per target, the menu items, the one registered revealer.
import { beatRelated, canReveal, lineRelated, FLASH_MS, flash, placeLabel, PLACES, RELATED_MAX, relatedMenu, reveal, revealItems, revealMenu, sceneRelated, setRelated, setRevealer, type RevealTarget } from '../src/navigate';
import { emptyBoard, newProject } from '../src/types';
import { newBeat } from '../src/story';
import { link, newEntity } from '../src/bible';
import { addMoreScene } from '../src/beatscenes';
import { getScenes } from '../src/scenes';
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
  eq('a shooting day: only the Natáčení', [PLACES.day, canReveal({ kind: 'day', id: 'd' }, 'budget')], [['schedule'], false]);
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

{
  // What a scene is connected to (#193): its cards in story order, its Bible entries (assigned or found).
  const blocks = [
    { id: 's1', type: 'scene' as const, text: 'INT. KAVÁRNA - DEN' },
    { id: 'c1', type: 'character' as const, text: 'PETR' },
    { id: 'd1', type: 'dialogue' as const, text: 'Ahoj.' },
    { id: 's2', type: 'scene' as const, text: 'EXT. LES - NOC' },
  ];
  const scenes = getScenes(blocks);
  const p = newProject(blocks);
  const b = emptyBoard();
  const late = newBeat(b, 'lane1', 50, { title: 'Pozdě' });
  late.sceneId = 's1';
  const early = newBeat(b, 'lane1', 5, { title: '  ' });
  early.sceneId = 's1';
  newBeat(b, 'lane1', 20, { title: 'Jinde' }).sceneId = 's2';
  const petr = newEntity('character', 'Petr');
  const cup = newEntity('prop', 'Hrnek');
  const kav = newEntity('location', 'Kavárna');
  const les = newEntity('location', 'Les');
  p.bible.entities.push(cup, les, petr, kav);
  link(p.bible, 's1', cup.id);
  const g = sceneRelated(b, p.bible, scenes[0]);
  eq('related: cards in story order (empty title named), entries by kind then name', g.map((x) => [x.label, x.items.map((i) => i.label)]), [
    ['Kartičky na Beat Boardu', ['Bez názvu', 'Pozdě']],
    ['V Bibli', ['Petr', 'Kavárna', 'Hrnek']],
  ]);
  eq('related: targets and windows', [g[0].items[0].target, g[0].items[0].place, g[1].items[0].target, g[1].items[0].place], [{ kind: 'beat', id: early.id }, 'beats', { kind: 'entity', id: petr.id }, 'bible']);
  eq('related: one card = singular label', sceneRelated(b, p.bible, scenes[1])[0].label, 'Kartička na Beat Boardu');
  // A card covering the scene only as a further scene; an entry assigned and found (shown once); a
  // second place by name; an assignment to an entry no longer in the Bible.
  const more = newBeat(b, 'lane1', 30, { title: 'Další' });
  more.sceneId = 's2';
  addMoreScene(b, more.id, 's1');
  link(p.bible, 's1', petr.id);
  link(p.bible, 's1', les.id);
  p.bible.links.push({ sceneId: 's1', entityId: 'gone' } as never);
  const g2 = sceneRelated(b, p.bible, scenes[0]);
  eq('related: further scenes count, each entry once, names in order, missing entries left out', g2.map((x) => x.items.map((i) => i.label)), [
    ['Bez názvu', 'Další', 'Pozdě'],
    ['Petr', 'Kavárna', 'Les', 'Hrnek'],
  ]);
  // A card's Bible entries: of all its scenes (main first), each once.
  eq('card: Bible entries of its scenes, each once', beatRelated(b, p.bible, scenes, more).map((x) => [x.label, x.items.map((i) => i.label)]), [['V Bibli', ['Les', 'Petr', 'Kavárna', 'Hrnek']]]);
  eq('card: without a scene – nothing', beatRelated(b, p.bible, scenes, newBeat(b, 'lane3', 1, { title: 'X' }))[0].items, []);
  const gone = newBeat(b, 'lane3', 2, { title: 'Y' });
  gone.sceneId = 'deleted';
  addMoreScene(b, gone.id, 's1');
  eq('card: a deleted main scene skipped, its further scene counts', beatRelated(b, p.bible, scenes, gone)[0].items.map((i) => i.label), ['Petr', 'Kavárna', 'Les', 'Hrnek']);
  for (let i = 0; i < RELATED_MAX + 3; i++) {
    const e = newEntity('prop', i ? `R${String(i).padStart(2, '0')}` : '  ');
    p.bible.entities.push(e);
    link(p.bible, 's2', e.id);
  }
  const bib = sceneRelated(b, p.bible, scenes[1])[1].items;
  eq('related: Bible group capped too; the place first, an empty name is named', [bib.length, bib[0].label, bib[1].label], [RELATED_MAX, 'Les', 'Bez názvu']);
  for (let i = 0; i < RELATED_MAX + 3; i++) newBeat(b, 'lane2', i, { title: `K${i}` }).sceneId = 's2';
  const both = newBeat(b, 'lane3', 3, { title: 'Obě' });
  both.sceneId = 's2';
  addMoreScene(b, both.id, 's1');
  eq('card: capped at RELATED_MAX across its scenes', beatRelated(b, p.bible, scenes, both)[0].items.length, RELATED_MAX);
  eq('related: at most RELATED_MAX items', sceneRelated(b, p.bible, scenes[1])[0].items.length, RELATED_MAX);

  const went: string[] = [];
  setRevealer((t, place) => went.push(`${t.kind}:${t.id}@${place}`));
  setRelated((t) => (t.kind === 'scene' && t.id === 's1' ? g : []));
  const m = revealMenu({ kind: 'scene', id: 's1' }, ['board', 'editor']);
  eq('menu: Ukázat v, then the related groups (empty ones left out)', m.map((x) => x.label), ['Ukázat v', 'Kartičky na Beat Boardu', 'V Bibli']);
  m[2].submenu?.[0].action?.();
  eq('menu: a related item goes through the revealer', went, [`entity:${petr.id}@bible`]);
  eq('relatedMenu: the groups alone, without „Ukázat v“', relatedMenu({ kind: 'scene', id: 's1' }).map((x) => x.label), ['Kartičky na Beat Boardu', 'V Bibli']);
  setRelated(() => [{ label: 'Prázdné', items: [] }]);
  eq('menu: an empty group is not shown', revealMenu({ kind: 'scene', id: 's1' }, ['board', 'editor']).map((x) => x.label), ['Ukázat v']);
  setRelated(null);
  setRevealer(null);
}

// A story line (#193, D-132): on the Nástěnka (legend) and the Beat Board; its scenes and its cards.
{
  const line: RevealTarget = { kind: 'line', id: 'lane2' };
  eq('a line: the Nástěnka and the Beat Board', [PLACES.line, canReveal(line, 'editor')], [['board', 'beats'], false]);
  eq('a line\'s menu on the Beat Board: „Ukázat v ▸ Nástěnka“', labels(revealMenu(line, ['beats'])[0].submenu ?? []), ['Nástěnka']);
  eq('… in the legend: „Ukázat v ▸ Beat Board“; never the Natáčení', [labels(revealMenu(line, ['board'])[0].submenu ?? []), canReveal(line, 'schedule')], [['Beat Board'], false]);
  const p = newProject([
    { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN', color: 'a' },
    { id: 's2', type: 'scene', text: 'EXT. NÁBŘEŽÍ - NOC', color: 'b' },
    { id: 's3', type: 'scene', text: '', color: 'lane2' },
    { id: 's4', type: 'scene', text: 'INT. BYT - NOC' },
  ]);
  const b = p.beatBoard;
  newBeat(b, 'lane2', 8, { title: 'Druhá' });
  newBeat(b, 'lane2', 2, { title: '' });
  newBeat(b, 'lane1', 1, { title: 'Jinde' });
  const scenes = getScenes(p.blocks, undefined, b.lanes);
  const g = lineRelated(b, scenes, 'lane2');
  eq('a line\'s scenes (by alias or id, script order) and cards (story order)', g.map((x) => [x.label, x.items.map((i) => [i.label, i.target.kind, i.place])]), [
    ['Scény v lince', [['2. EXT. NÁBŘEŽÍ - NOC', 'scene', 'editor'], ['3. (scéna bez záhlaví)', 'scene', 'editor']]],
    ['Kartičky v lince', [['Bez názvu', 'beat', 'beats'], ['Druhá', 'beat', 'beats']]],
  ]);
  eq('one of each: singular labels; none = empty groups', [lineRelated(b, scenes, 'lane1').map((x) => x.label), lineRelated(b, scenes, 'lane3').map((x) => x.items.length)], [['Scéna v lince', 'Kartička v lince'], [0, 0]]);
  for (let i = 0; i < RELATED_MAX + 3; i++) newBeat(b, 'lane3', i);
  eq('at most RELATED_MAX cards', lineRelated(b, scenes, 'lane3')[1].items.length, RELATED_MAX);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
