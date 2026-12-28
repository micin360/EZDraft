// The Natáčení's own Zpět / Znovu in the view (#830, D-273): each of its controls makes one step that says what it
// did, the date and time fields give Ctrl+Z to the workspace, a text field keeps its own, the focus stays, a text not
// saved yet is a step first, a project only for reading is never changed; main.ts routes the bar's ↶ ↷ here.
import { readFileSync } from 'node:fs';
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { Stripboard } = await import('../src/stripboard');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

let p: Project = newProject(['s1', 's2', 's3'].flatMap((id) => [{ id, type: 'scene' as const, text: `INT. ${id} - DEN` }, { id: `a${id}`, type: 'action' as const, text: 'Text.' }]));
p.schedule.days.push(
  { id: 'd1', date: '2027-01-01', title: 'T1', callTime: '07:00', notes: '', items: [{ id: 'x1', sceneId: 's1', rank: 1 }, { id: 'b1', isBanner: true, bannerKind: 'lunch', label: '12:30', rank: 2 }, { id: 'xx', sceneId: 'pryč', rank: 3 }] },
  { id: 'd2', date: '', title: '', callTime: '', notes: '', items: [] },
);
let ro = false;
let changes = 0;
const said: string[] = [];
const root = document.createElement('div');
document.body.append(root);
const sb = new Stripboard(root, { project: () => p, scenes: () => getScenes(p.blocks), change: () => changes++, openScene: () => {}, readOnly: () => ro, exportPdf: () => {}, stepped: (t) => said.push(t) });
sb.setVisible(true);
await settle();

const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel)!;
const plan = () => JSON.stringify(p.schedule);
const last = () => said[said.length - 1];
const write = (el: HTMLInputElement, v: string) => {
  el.focus();
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const menu = async (open: () => void, ...labels: string[]) => {
  open();
  await settle();
  for (const l of labels) {
    const x = [...document.querySelectorAll<HTMLElement>('.ctx-menu button, .ctx-menu [role="menuitem"]')].filter((b) => b.textContent!.includes(l)).pop();
    if (!x) return eq(`menu item ${l}`, null, l);
    x.dispatchEvent(new MouseEvent('mouseenter', { bubbles: true }));
    x.click();
    await settle();
  }
};
const strip = (id: string) => q(`.strip[data-id="${id}"]`);
const stripMenu = (id: string, ...labels: string[]) => menu(() => strip(id).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), ...labels);
const D1 = '.sched-day[data-day="d1"]';
const byLabel = (l: string) => q<HTMLButtonElement>(`${D1} [aria-label^="${l}"]`);

const EDITS: [string, () => unknown][] = [
  ['přidání dne 3', () => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '+ Natáčecí den')!.click()],
  ['posunutí dne 1 později', () => byLabel('Posunout den později').click()],
  ['posunutí dne 2 dříve', () => q<HTMLButtonElement>('.sched-day[data-day="d2"] [aria-label="Posunout den dříve"]').click()],
  ['datum dne 1', () => write(q(`${D1} .sched-date`), '2027-05-05')],
  ['sraz štábu dne 1', () => write(q(`${D1} .sched-call`), '05:30')],
  ['poznámka ke dni 1', () => write(root.querySelectorAll<HTMLInputElement>(`${D1} .sched-day-title`)[0], 'Les')],
  ['poznámky pro call sheet dne 1', () => write(root.querySelectorAll<HTMLInputElement>(`${D1} .sched-day-title`)[1], 'Déšť')],
  ['přidání oddělovače Oběd (den 1)', () => q<HTMLButtonElement>('[data-lunch="d1"]').click()],
  ['přidání oddělovače Přesun štábu (den 1)', () => menu(() => q<HTMLButtonElement>(`${D1} [aria-haspopup="menu"]`).click(), 'Přesun štábu')],
  ['text oddělovače Oběd', () => write(q('[data-id="b1"] .banner-label'), '13:00')],
  ['odebrání oddělovače Oběd (den 1)', () => q<HTMLButtonElement>('[data-id="b1"] .banner-del').click()],
  ['odebrání smazané scény (den 1)', () => q<HTMLButtonElement>('[data-id="xx"] .banner-del').click()],
  ['přesun scény 1 na 2. den', () => stripMenu('x1', 'Přesunout do dne', 'Den 2')],
  ['přesun scény 2 na 1. den', () => stripMenu('s2', 'Přesunout do dne', 'Den 1')],
  ['vrácení scény 1 do banky', () => stripMenu('x1', 'Vrátit do banky')],
  ['délka scény 1', async () => {
    await stripMenu('x1', 'Nastavit délku ručně');
    const f = q<HTMLInputElement>('.strip-pages-input');
    f.value = '2 3/8';
    f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  }],
  ['délka scény 1', async () => {
    p.schedule.days[0].items[0].pageCountEighths = 9;
    sb.refresh();
    await settle();
    await stripMenu('x1', 'Délka podle scénáře');
  }],
];
for (const [label, f] of EDITS.slice(0, -1)) {
  const was = plan();
  await f();
  await settle();
  const now = plan();
  const n = changes;
  sb.undo();
  await settle();
  const back = [plan() === was, last(), changes > n];
  sb.redo();
  await settle();
  eq(`${label}: a step, back and again`, [was !== now, ...back, plan() === now, last()], [true, true, `Zpět: ${label}`, true, true, `Znovu: ${label}`]);
  sb.undo();
  await settle();
}
eq('the view shows the plan as it is', [...root.querySelectorAll<HTMLElement>('.sched-day .strip')].map((x) => x.dataset.id), ['x1', 'b1', 'xx']);

{
  await EDITS[EDITS.length - 1][1]();
  const none = p.schedule.days[0].items[0].pageCountEighths;
  sb.undo();
  eq('the length by the script, back to the one by hand', [none, p.schedule.days[0].items[0].pageCountEighths, last()], [undefined, 9, 'Zpět: délka scény 1']);
  delete p.schedule.days[0].items[0].pageCountEighths;
  sb.refresh();
  await settle();
}

// The focus: on the button pressed, on the view when its day is gone, on the bar's button.
{
  const at = () => (document.activeElement as HTMLElement).getAttribute('aria-label') ?? document.activeElement?.textContent;
  byLabel('Posunout den později').focus();
  byLabel('Posunout den později').click();
  byLabel('Smazat den').focus();
  sb.undo();
  eq('the focus stays on the button of the day', [at(), !!document.activeElement?.closest(D1)], ['Smazat den 1', true]);
  [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '+ Natáčecí den')!.click();
  await settle();
  q<HTMLElement>('.sched-day:last-of-type .sched-date').focus();
  sb.undo();
  eq('its day is gone: the view', document.activeElement === root, true);
  const [bar, view] = [document.createElement('div'), document.createElement('div')];
  document.body.append(bar, view);
  const two = new Stripboard(view, { project: () => p, scenes: () => getScenes(p.blocks), change: () => {}, openScene: () => {}, readOnly: () => false, exportPdf: () => {} }, bar);
  two.setVisible(true);
  bar.querySelectorAll('button')[1].click();
  bar.querySelectorAll('button')[0].focus();
  two.undo();
  eq('a button of the bar', document.activeElement === bar.querySelectorAll('button')[0], true);
  bar.remove();
  view.remove();
  sb.setVisible(true);
}

// A scene put into the Odkladiště meanwhile keeps its strip (D-173).
{
  const keep = p;
  p = clone(p);
  sb.load();
  sb.setVisible(true);
  await stripMenu('x1', 'Vrátit do banky');
  const heading = p.blocks.find((b) => b.id === 's1')!;
  p.blocks = p.blocks.filter((b) => b.id !== 's1');
  p.stash = { items: [], paras: [{ id: 's1', s: 'i', type: 'scene', text: heading.text, o: 1 }] };
  sb.undo();
  eq('a scene in the Odkladiště gets its strip back', p.schedule.days[0].items.map((x) => x.id), ['x1', 'b1', 'xx']);
  p = keep;
  sb.load();
  sb.setVisible(true);
}

// A dropped strip (multisort calls onDrop): the order within a day says so.
{
  const place = (sb as unknown as { place(id: string, s: string | undefined, to: string, i: number): void }).place.bind(sb);
  const n = changes;
  place('x1', 's1', 'd1', 0);
  eq('dropped where it was: nothing to save', changes, n);
  place('x1', 's1', 'd1', 1);
  sb.undo();
  eq('the order within a day', [last(), p.schedule.days[0].items.map((x) => x.id)], ['Zpět: pořadí scény 1 (den 1)', ['x1', 'b1', 'xx']]);
}

// The day deleted after the question comes back whole.
{
  const was = plan();
  (globalThis as { confirm?: unknown }).confirm = (window as unknown as { confirm: unknown }).confirm = () => true;
  byLabel('Smazat den').click();
  await settle();
  await settle();
  eq('the day is deleted', p.schedule.days.map((d) => d.id), ['d2']);
  sb.undo();
  eq('… and back as it was', [last(), plan() === was], ['Zpět: smazání dne 1', true]);
}

// Keys: the date and time give them to the workspace, a text field and the search keep theirs; the focus stays.
{
  const key = (el: Element, k: string, m: Partial<KeyboardEventInit> = {}) => {
    const e = new KeyboardEvent('keydown', { key: k, code: `Key${k.toUpperCase()}`, ctrlKey: true, bubbles: true, cancelable: true, ...m });
    el.dispatchEvent(e);
    return e.defaultPrevented;
  };
  const date = () => q<HTMLInputElement>(`${D1} .sched-date`);
  write(date(), '2027-06-06');
  eq('Ctrl+Z in a date: the workspace’s', [key(date(), 'z'), p.schedule.days[0].date, date().value], [true, '2027-01-01', '2027-01-01']);
  eq('… the focus stays in it', document.activeElement === date(), true);
  eq('Ctrl+Y', [key(date(), 'y'), p.schedule.days[0].date], [true, '2027-06-06']);
  key(date(), 'z');
  eq('Ctrl+Shift+Z', [key(date(), 'z', { shiftKey: true }), p.schedule.days[0].date], [true, '2027-06-06']);
  const title = () => q<HTMLInputElement>(`${D1} .sched-day-title`);
  title().focus();
  eq('a text field keeps its own', [key(title(), 'z'), key(q('.sched-search'), 'z'), p.schedule.days[0].date], [false, false, '2027-06-06']);
  key(date(), 'z');

  // ↶ in the bar while a text is being written: the browser saves it when the field is left.
  title().focus();
  title().value = 'Rozepsané';
  const el = title();
  el.addEventListener('blur', () => el.dispatchEvent(new Event('change', { bubbles: true })), { once: true });
  sb.undo();
  eq('a text not saved yet is a step first', [last(), p.schedule.days[0].title, title().value, document.activeElement === title()], ['Zpět: poznámka ke dni 1', 'T1', 'T1', true]);
  sb.redo();
  eq('… and Znovu has it', p.schedule.days[0].title, 'Rozepsané');
  sb.undo();
}

// A date written digit by digit is one step until the field is left.
{
  const date = () => q<HTMLInputElement>(`${D1} .sched-date`);
  write(date(), '0002-01-01');
  write(date(), '2029-01-01');
  date().blur();
  await settle();
  write(date(), '2030-01-01');
  sb.undo();
  const one = p.schedule.days[0].date;
  sb.undo();
  eq('one step until the field is left', [one, p.schedule.days[0].date], ['2029-01-01', '2027-01-01']);
}

// A collaborator's change (the schedule replaced) stays; the same thing changed: refused, said.
{
  const remote = (f: (s: Project['schedule']) => void) => {
    const next = clone(p.schedule);
    f(next);
    p = { ...p, schedule: next };
    sb.history.seal();
    sb.refresh();
  };
  write(q(`${D1} .sched-call`), '04:00');
  remote((s) => (s.days[0].notes = 'kolega'));
  sb.undo();
  eq('theirs stays', [last(), p.schedule.days[0].callTime, p.schedule.days[0].notes], ['Zpět: sraz štábu dne 1', '07:00', 'kolega']);
  // The very day / strip moved on by them: refused as such (the view says what it moved).
  sb.history.clear();
  remote((s) => s.days.push({ id: 'd3', date: '', title: '', callTime: '', notes: '', items: [] }));
  await settle();
  byLabel('Posunout den později').click();
  remote((s) => s.days.push(...s.days.splice(1, 1)));
  sb.undo();
  eq('a day they moved on', [last(), p.schedule.days.map((d) => d.id)], ['Nejde vrátit: posunutí dne 1 později – pořadí mezitím někdo změnil.', ['d2', 'd3', 'd1']]);
  remote((s) => s.days.sort((a, b) => (a.id < b.id ? -1 : 1)));
  sb.history.clear();
  const place = (sb as unknown as { place(id: string, s: string | undefined, to: string, i: number): void }).place.bind(sb);
  place('x1', 's1', 'd1', 1);
  remote((s) => {
    const l = s.days[0].items;
    l.push({ ...l.splice(1, 1)[0], rank: 99 });
  });
  sb.undo();
  eq('a strip they moved on', [last(), p.schedule.days[0].items.map((x) => x.id)], ['Nejde vrátit: pořadí scény 1 (den 1) – pořadí mezitím někdo změnil.', ['b1', 'xx', 'x1']]);

  write(q(`${D1} .sched-call`), '04:00');
  remote((s) => (s.days[0].callTime = '09:00'));
  const n = changes;
  sb.undo();
  eq('the same field: refused with the reason', [last(), p.schedule.days[0].callTime, changes === n], ['Nejde vrátit: sraz štábu dne 1 – mezitím to někdo změnil.', '09:00', true]);
}

// Only for reading: said, nothing changed, the step stays for later. Another project: no steps.
{
  write(q(`${D1} .sched-call`), '03:00');
  ro = true;
  const n = changes;
  sb.undo();
  sb.redo();
  eq('only for reading: nothing changed and it is said', [p.schedule.days[0].callTime, changes === n, last()?.includes('jen pro čtení')], ['03:00', true, true]);
  ro = false;
  sb.undo();
  eq('… the step stayed', p.schedule.days[0].callTime, '09:00');
  sb.load();
  const m = said.length;
  sb.redo();
  sb.undo();
  eq('another project: nothing to undo or redo', [said.length, p.schedule.days[0].callTime], [m, '09:00']);
}

// The app: ↶ ↷ and the keys lead here, another project clears it, a collaborator's change ends a group.
{
  const main = readFileSync('src/main.ts', 'utf8').replace(/\r\n/g, '\n');
  eq('↶ ↷ of the Natáčení', ['undo', 'redo'].map((d) => main.includes(`else if (owner === 'schedule') stripboard.${d}();`)), [true, true]);
  eq('another project', /\n  stripboard\.load\(\);\n/.test(main), true);
  eq('a conflict decided in the panel', /\n    stripboard\.history\.seal\(\);\n    pr\.schedule = p\.schedule;/.test(main), true);
  eq('a collaborator’s change', /if \(keepHistory\) stripboard\.history\.seal\(\);\n  else stripboard\.history\.clear\(\);\n  pr\.schedule = p\.schedule;/.test(main), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
