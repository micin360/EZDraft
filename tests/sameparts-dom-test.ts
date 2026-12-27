// What a colleague's change doesn't touch stays in the page (#725, D-257): the screen is still exactly the one a full
// redraw gives – after many random changes, with the focus anywhere – and what stayed works with the project of now.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
(globalThis as unknown as { Option?: unknown }).Option ??= function (text = '', value?: string, _d = false, selected = false) {
  const o = document.createElement('option');
  o.textContent = text;
  if (value !== undefined) o.value = value;
  o.selected = selected;
  return o;
};
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { newItem } = await import('../src/budget');
const { newEntity } = await import('../src/bible');
const { addShot } = await import('../src/shots');
const { Stripboard } = await import('../src/stripboard');
const { BudgetView } = await import('../src/budgetview');
const { ShotView } = await import('../src/shotview');
const { arrange, drawnFrom, sameDrawing } = await import('../src/sameparts');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));
const div = () => document.body.appendChild(document.createElement('div'));

// ==== sameparts.ts itself
{
  const box = (html: string) => {
    const x = document.createElement('div');
    x.innerHTML = html;
    return x;
  };
  const el = (html: string) => box(html).firstElementChild!;
  const [a, b] = [el('<p data-id="a"><input></p>'), el('<p data-id="a"><input></p>')];
  const inp = (x: Element) => x.querySelector('input')!;
  const same: boolean[] = [sameDrawing(a, b)];
  inp(a).value = 'x';
  same.push(sameDrawing(a, b));
  inp(b).value = 'x';
  same.push(sameDrawing(a, b));
  drawnFrom(inp(a), { n: 1 });
  same.push(sameDrawing(a, b));
  drawnFrom(inp(b), { n: 2 });
  same.push(sameDrawing(a, b));
  drawnFrom(inp(b), { n: 1 });
  same.push(sameDrawing(a, b));
  eq('the same drawing: also the text of its fields and the data under its handlers', same, [true, false, true, false, false, true]);
  const [c, d] = [el('<p><input type="checkbox"></p>'), el('<p><input type="checkbox"></p>')];
  inp(d).checked = true;
  eq('… and a tick', sameDrawing(c, d), false);

  // Any order, some gone, some new, one with the focus that is never moved.
  let seed = 7;
  const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  const bad: string[] = [];
  let kept = 0;
  for (let round = 0; round < 400; round++) {
    const ids = () => ['a', 'b', 'c', 'd', 'e', 'f'].filter(() => rnd(4) > 0).sort(() => rnd(3) - 1);
    const [was, now] = [ids(), ids()];
    const html = (list: string[]) => list.map((x) => `<p data-id="${x}">${x}</p>`).join('');
    const live = box(html(was));
    const fresh = box(html(now));
    const old = new Map([...live.children].map((x) => [(x as HTMLElement).dataset.id!, x]));
    const f = was.filter((x) => now.includes(x))[0];
    const stay = round % 2 && f ? { el: old.get(f)!, model: fresh.querySelector(`[data-id="${f}"]`)! } : undefined;
    let moved = false;
    if (stay) stay.el.remove = () => void (moved = true);
    const into = live.insertBefore.bind(live);
    live.insertBefore = ((n: Node, r: Node | null) => {
      if (n === stay?.el) moved = true;
      return into(n, r);
    }) as typeof live.insertBefore;
    arrange(live, [...fresh.childNodes], 'p');
    if (stay) {
      // (Once more with the focus: from the drawing before.)
      live.replaceChildren(...was.map((x) => old.get(x)!));
      const again = box(html(now));
      moved = false;
      arrange(live, [...again.childNodes], 'p', { el: stay.el, model: again.querySelector(`[data-id="${f}"]`)! });
    }
    const got = [...live.children].map((x) => (x as HTMLElement).dataset.id!);
    if (got.join() !== now.join() || moved || [...live.children].some((x) => old.has((x as HTMLElement).dataset.id!) && old.get((x as HTMLElement).dataset.id!) !== x)) bad.push(`${was} > ${now} = ${got}${moved ? ' moved' : ''}`);
    kept += got.filter((x) => old.has(x)).length;
  }
  eq('any order: as drawn, what was there stays the same element, the one with the focus is never moved', [bad.slice(0, 3), kept > 500], [[], true]);

  // One that went from the start to the end: only it is moved.
  const live = box('<p data-id="a"></p><p data-id="b"></p><p data-id="c"></p><p data-id="d"></p>');
  const moves: string[] = [];
  const into = live.insertBefore.bind(live);
  live.insertBefore = ((n: Node, r: Node | null) => (moves.push((n as HTMLElement).dataset.id!), into(n, r))) as typeof live.insertBefore;
  arrange(live, [...box('<p data-id="b"></p><p data-id="c"></p><p data-id="d"></p><p data-id="a"></p>').childNodes], 'p');
  eq('one moved to the end: only that one', [moves, [...live.children].map((x) => (x as HTMLElement).dataset.id)], [['a'], ['b', 'c', 'd', 'a']]);
}

// ==== the views
/** All one sees: the HTML and what is in the fields. (An item that got the focus for a control that is off has a tabindex.) */
const screen = (root: Element): string => {
  const c = root.cloneNode(true) as Element;
  for (const x of c.querySelectorAll('[tabindex="-1"]')) x.removeAttribute('tabindex');
  const f = [...root.querySelectorAll<HTMLInputElement>('input, select, textarea')].map((x) => [x.value, x.checked, x.disabled]);
  return `${c.innerHTML}\n${JSON.stringify(f)}`;
};
const differ = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return a === b ? '' : `${a.slice(Math.max(0, i - 90), i + 60)}  <<>>  ${b.slice(Math.max(0, i - 90), i + 60)}`;
};

let p: Project = newProject();
let ro = false;
const scenes = () => getScenes(p.blocks);
const NAMES = ['JANA', 'PETR', 'KAREL', 'EVA'];
const start = () => {
  p = newProject(
    Array.from({ length: 24 }, (_, i) => [
      { id: `s${i}`, type: 'scene' as const, text: `${i % 3 ? 'INT' : 'EXT'}. MÍSTO ${i % 5} - ${i % 4 ? 'DEN' : 'NOC'}` },
      { id: `c${i}`, type: 'character' as const, text: NAMES[i % 4] },
      { id: `d${i}`, type: 'dialogue' as const, text: 'Ahoj. '.repeat(1 + (i % 9) * 12) },
    ]).flat(),
  );
  p.schedule.days = Array.from({ length: 5 }, (_, d) => ({
    id: `D${d}`, date: `2027-03-0${d + 1}`, title: `Den ${d}`, callTime: '07:00', notes: '',
    items: [...Array.from({ length: 3 }, (_, k) => ({ id: `I${d}-${k}`, sceneId: `s${d * 3 + k}`, rank: k + 1 })), { id: `B${d}`, isBanner: true, bannerKind: 'lunch' as const, label: '12:30', rank: 9 }],
  }));
  p.budget.items = Array.from({ length: 12 }, (_, i) => ({ ...newItem((['atl', 'crew', 'post'] as const)[i % 3], i % 3 === 1 ? { unit: 'day' as const, perShootDay: true } : {}), id: `R${i}`, description: `Položka ${i}`, rate: 100 * i }));
  p.bible.entities = NAMES.map((n, i) => ({ ...newEntity('character', n), id: `E${i}`, dayRate: i ? 1000 * i : undefined }) as never);
  for (let i = 0; i < 14; i++) addShot(p, i < 9 ? 's0' : `s${i - 7}`, undefined, { name: `Záběr ${i}` });
};

type Change = (q: Project, r: (n: number) => number) => void;
const pick = <T>(list: T[], r: (n: number) => number): T | undefined => list[r(list.length || 1)];
let made = 0;
const DAYS: Change[] = [
  (q, r) => void (pick(q.schedule.days, r)!.title = `Název ${r(5)}`),
  (q, r) => void (pick(q.schedule.days, r)!.notes = `Déšť ${r(3)}`),
  (q, r) => void (pick(q.schedule.days, r)!.date = `2027-04-1${r(9)}`),
  (q, r) => void (pick(q.schedule.days, r)!.callTime = `0${r(9)}:30`),
  // Strips moved between days, within one, to the bank and back.
  (q, r) => { const [a, b] = [pick(q.schedule.days, r)!, pick(q.schedule.days, r)!]; const it = a.items.splice(r(a.items.length || 1), 1)[0]; if (it) b.items.splice(r(b.items.length + 1), 0, it); },
  (q, r) => { const d = pick(q.schedule.days, r)!; d.items = d.items.filter((_, i) => i !== r(4)); },
  (q, r) => { const used = new Set(q.schedule.days.flatMap((d) => d.items.map((x) => x.sceneId))); const id = getScenes(q.blocks).map((s) => s.id).filter((x) => !used.has(x))[r(6)]; if (id) pick(q.schedule.days, r)!.items.push({ id: `N${++made}`, sceneId: id }); },
  (q, r) => { const it = pick(pick(q.schedule.days, r)!.items, r); if (it && !it.isBanner) { if (it.pageCountEighths) delete it.pageCountEighths; else it.pageCountEighths = 1 + r(12); } else if (it) it.label = `Pauza ${r(4)}`; },
  (q, r) => void q.schedule.days.splice(r(q.schedule.days.length), 0, ...q.schedule.days.splice(r(q.schedule.days.length), 1)),
  (q, r) => void (q.schedule.days.length < 8 && q.schedule.days.splice(r(q.schedule.days.length), 0, { id: `X${++made}`, date: '', title: '', callTime: '', notes: '', items: [] })),
  (q, r) => void (q.schedule.days.length > 3 && q.schedule.days.splice(r(q.schedule.days.length), 1)),
];
const SCRIPT: Change[] = [
  (q, r) => { const b = pick(q.blocks.filter((x) => x.type === 'scene'), r)!; b.text = `${r(2) ? 'INT' : 'EXT'}. JINÉ ${r(4)} - ${r(2) ? 'DEN' : 'NOC'}`; },
  (q, r) => void (pick(q.blocks.filter((x) => x.type === 'character'), r)!.text = NAMES[r(4)]),
  (q, r) => void (pick(q.blocks.filter((x) => x.type === 'dialogue'), r)!.text = 'Text. '.repeat(r(200))),
  (q, r) => { const at = r(q.blocks.length / 3) * 3; q.blocks.splice(at, 0, { id: `sn${++made}`, type: 'scene', text: `INT. NOVÁ ${made} - DEN` }); },
  (q, r) => { const s = pick(getScenes(q.blocks), r)!; if (q.blocks.length > 50) q.blocks = q.blocks.filter((b) => b.id !== s.id); },
  (q) => void (q.pageSize = q.pageSize === 'a4' ? 'letter' : 'a4'),
  // The language of the script.
  (q) => void (q.meta = { ...q.meta, lang: (q.meta as { lang?: string }).lang === 'en' ? 'cs' : 'en' } as never),
  (q, r) => void (pick(q.bible.entities, r)!.name = `${NAMES[r(4)]} ${r(3)}`),
];
const MONEY: Change[] = [
  (q, r) => { const it = pick(q.budget.items, r); if (it) it.rate = r(900); },
  (q, r) => { const it = pick(q.budget.items, r); if (it) it.description = `Jiná ${r(9)}`; },
  (q, r) => { const it = pick(q.budget.items, r); if (it) { it.unit = r(2) ? 'day' : 'flat'; if (it.unit !== 'day') delete it.perShootDay; } },
  (q, r) => void q.budget.items.push({ ...newItem('crew', {}), id: `Rn${++made}`, rate: r(500) }),
  (q, r) => void (q.budget.items.length > 6 && q.budget.items.splice(r(q.budget.items.length), 1)),
  (q, r) => { const e = pick(q.bible.entities, r)!; if (e.dayRate) delete e.dayRate; else e.dayRate = 100 + r(900); },
  (q, r) => void (q.budget.currency = (['CZK', 'EUR', 'USD'] as const)[r(3)]),
  (q, r) => void q.budget.items.splice(r(q.budget.items.length), 0, ...q.budget.items.splice(r(q.budget.items.length), 1)),
];
const SHOTS: Change[] = [
  (q, r) => void (pick(q.shots!, r)!.name = `Jiný ${r(9)}`),
  (q, r) => void (pick(q.shots!.slice(0, 9), r)!.description = `Popis ${r(9)}`),
  (q, r) => void (pick(q.shots!.slice(0, 9), r)!.size = ['cu', 'ws', 'ms', 'novější'][r(4)]),
  (q, r) => void (pick(q.shots!.slice(0, 9), r)!.sceneId = r(2) ? 's0' : 's3'),
  (q, r) => void q.shots!.splice(r(q.shots!.length), 0, ...q.shots!.splice(r(q.shots!.length), 1)),
  (q, r) => void (q.shots!.length > 8 && q.shots!.splice(r(q.shots!.length), 1)),
  (q, r) => { const s = pick(q.shots!.slice(0, 9), r)!; if (s.image) delete s.image; else s.image = `data:image/png;base64,iVBORw0KGgo${r(9)}`; },
  (q) => void addShot(q, 's0', undefined, { name: 'Přidaný' }),
];

const cases = [
  { name: 'Natáčení', changes: [...DAYS, ...SCRIPT], items: '.sched-day', make: (root: HTMLElement, bar: HTMLElement) => new Stripboard(root, { project: () => p, scenes, change: () => {}, readOnly: () => ro, openScene: () => {}, exportPdf: () => {} }, bar) },
  { name: 'Rozpočet', changes: [...MONEY, ...DAYS, ...SCRIPT], items: '[data-row]', make: (root: HTMLElement, bar: HTMLElement) => new BudgetView(root, { project: () => p, scenes, change: () => {}, readOnly: () => ro, openInBible: () => {}, openSchedule: () => {} }, bar) },
  { name: 'Záběry', changes: [...SHOTS, ...SHOTS, ...SCRIPT], items: '[data-shot]', make: (root: HTMLElement, bar: HTMLElement) => new ShotView(root, { project: () => p, scenes, change: () => {}, readOnly: () => ro, skipped: () => {}, openScene: () => {}, say: () => {} }, bar) },
];
for (const c of cases) {
  let seed = 20261227;
  const r = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
  start();
  ro = false;
  const [root, bar, all, allBar] = [div(), div(), div(), div()];
  const v = c.make(root, bar);
  const full = c.make(all, allBar);
  v.setVisible(true);
  full.setVisible(true);
  const wrong: string[] = [];
  let [same, focused, lost] = [0, 0, 0];
  for (let step = 0; step < 220 && wrong.length < 3; step++) {
    const f = document.activeElement as HTMLElement;
    const next = clone(p);
    const n = 1 + r(3);
    let act = '';
    for (let i = 0; i < n; i++) {
      const at = r(c.changes.length);
      act += ` ${at}`;
      c.changes[at](next, r);
    }
    if (r(12) === 0) {
      ro = !ro;
      act += ' ro';
      f.blur();
    }
    // (An item gone under the focus stays for a while: D-199, tested in leftbehind-dom.)
    const item = root.contains(f) ? f.closest<HTMLElement>('[data-id], [data-day], [data-row], [data-shot]') : null;
    const id = item && (item.dataset.id ?? item.dataset.day ?? item.dataset.row ?? item.dataset.shot);
    if (id && (!JSON.stringify([next.schedule, next.budget, next.shots, next.bible, next.blocks]).includes(`"${id}"`) || c.name !== 'Natáčení' || item!.matches('.strip'))) f.blur();
    // What is written here without a redraw is on the screen only.
    if (!ro && r(6) === 0) {
      const t = pick([...root.querySelectorAll<HTMLInputElement>('.sched-day-title, .budget-desc, .shot-name')], r);
      if (t && t !== document.activeElement) {
        t.value = 'Psáno tady';
        act += ' typed';
      }
    }
    if (v instanceof Stripboard && r(8) === 0)
      for (const [box, view] of [[root, v], [all, full]] as const) {
        const s = box.querySelector<HTMLInputElement>('.sched-search')!;
        s.value = ['', 'jana', 'místo 1'][step % 3];
        s.dispatchEvent(new Event('input', { bubbles: true }));
        (view as InstanceType<typeof Stripboard>).follow(`s${step % 24}`);
      }
    const before = new Map([...root.querySelectorAll<HTMLElement>(c.items)].map((x) => [x, screen(x)]));
    p = next;
    v.refresh();
    await settle();
    full.setVisible(true);
    const d = differ(screen(root), screen(all)) || differ(screen(bar), screen(allBar));
    if (d) wrong.push(`${step}:${act}: ${d}`);
    const now = new Set(root.querySelectorAll<HTMLElement>(c.items));
    for (const x of before.keys()) if (now.has(x)) same++;
    // What says the same has no reason to be another element.
    const kept = new Set([...now].filter((x) => before.has(x)).map((x) => screen(x)));
    for (const [x, s] of before) if (!now.has(x) && x.outerHTML && !kept.has(s) && [...now].some((y) => y.outerHTML === x.outerHTML && screen(y) === s)) lost++;
    if (root.contains(document.activeElement)) focused++;
    if (r(3) === 0) pick([...root.querySelectorAll<HTMLElement>('input, button, select')].filter((x) => !(x as HTMLInputElement).disabled && !x.closest('[hidden]')), r)?.focus();
  }
  eq(`${c.name}: after every random change the screen is that of a full redraw`, wrong, []);
  eq(`${c.name}: … and much of it stayed in the page, also with the focus in it (${same} items, ${focused}× the focus, ${lost} new needlessly)`, [same > 100, focused > 5], [true, true]);
  (document.activeElement as HTMLElement)?.blur?.();
  for (const x of [root, bar, all, allBar]) x.remove();
}

// ---- Natáčení: exactly what differs is new, and what stayed works with the project of now
{
  start();
  ro = false;
  const root = div();
  let saved = 0;
  const v = new Stripboard(root, { project: () => p, scenes, change: () => void saved++, readOnly: () => ro, openScene: () => {}, exportPdf: () => {} }, div());
  v.setVisible(true);
  const theirs = async (f: (q: Project) => void) => {
    const q = clone(p);
    f(q);
    p = q;
    v.refresh();
    await settle();
  };
  const day = (id: string) => root.querySelector<HTMLElement>(`.sched-day[data-day="${id}"]`)!;
  const title = (id: string) => day(id).querySelector<HTMLInputElement>('.sched-day-title')!;
  const strip = (id: string) => root.querySelector<HTMLElement>(`.strip[data-id="${id}"]`)!;
  const all = () => [...root.querySelectorAll('*')];
  let was = new Set(all());
  const fresh = () => all().filter((x) => !was.has(x));
  await theirs((q) => (q.schedule.days[1].title = 'Jinak'));
  const names = fresh().map((x) => x.className);
  eq('a day renamed: nothing else is new (its fields know the day as shown)', [title('D1').value, names.length < 8, names.every((x) => !/strip|sched-day-stats|btn small-btn$/.test(x)), was.has(title('D0'))], ['Jinak', true, true, true]);

  was = new Set(all());
  await theirs((q) => q.schedule.days[3].items.push(...q.schedule.days[0].items.splice(0, 1)));
  eq('a strip moved: the two days are the same elements, the others untouched', [was.has(day('D0')), was.has(day('D3')), was.has(day('D1')), fresh().some((x) => day('D1').contains(x) || day('D2').contains(x)), strip('I0-0').closest<HTMLElement>('.sched-day')?.dataset.day], [true, true, true, false, 'D3']);
  eq('… their totals are of now', [day('D0').querySelector('.sched-day-stats')!.textContent!.includes('2 scény'), day('D3').querySelector('.sched-day-stats')!.textContent!.includes('4 scény')], [true, true]);

  // A text saved here (no redraw), then put back by the colleague: the field shows theirs.
  const t = title('D2');
  t.focus();
  t.value = 'Moje';
  t.dispatchEvent(new Event('change', { bubbles: true }));
  t.blur();
  await settle();
  eq('written here: saved', [p.schedule.days[2].title, saved], ['Moje', 1]);
  await theirs((q) => (q.schedule.days[2].title = 'Den 2'));
  eq('… the colleague put the old one back: shown', title('D2').value, 'Den 2');

  // What stayed since the first drawing: written into the project of now.
  const old = title('D4');
  await theirs((q) => (q.schedule.days[0].notes = 'Mlha'));
  old.value = 'Po změnách';
  old.dispatchEvent(new Event('change', { bubbles: true }));
  const later = [...day('D4').querySelectorAll('button')].find((b) => b.textContent === '▲')!;
  later.click();
  eq('a control that stayed works with the project of now', [title('D4') !== old || old.value === 'Po změnách', p.schedule.days.map((d) => d.id), p.schedule.days[3].title], [true, ['D0', 'D1', 'D2', 'D4', 'D3'], 'Po změnách']);

  // The weekday beside a date follows it, whichever of the two stayed.
  const date = day('D4').querySelector<HTMLInputElement>('.sched-date')!;
  await theirs((q) => (q.schedule.days.find((d) => d.id === 'D4')!.title = 'Zase jinak'));
  const date2 = day('D4').querySelector<HTMLInputElement>('.sched-date')!;
  date2.value = '2026-12-24';
  date2.dispatchEvent(new Event('change', { bubbles: true }));
  eq('the weekday follows a date of which only one of the two is new', [date2 !== date, day('D4').querySelector('.sched-weekday')!.textContent], [true, 'čtvrtek']);

  // The strip's menu says the length of now.
  await theirs((q) => (q.schedule.days[1].items[0].pageCountEighths = 11));
  strip('I1-0').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  eq('the menu of a strip whose length the colleague set', /1 3\/8/.test(document.querySelector('.ctx-menu')?.textContent ?? ''), true);
  root.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
