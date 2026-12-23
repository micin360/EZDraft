// A day's field written while a collaborator's edit arrives (#564): the Natáčení postpones its re-render while a
// field is being written, and the collaborator's edit replaces the project's schedule – what is written then goes
// into the day as the project has it now (found by id), never into the object of the last render (saved by no one).
// „Smazání jiného dne × psaní poznámky“ and the other fields of a day, its banners and its strips; a day deleted
// meanwhile takes nothing – the text goes into „Konflikty sloučení“ and it is said (#571, D-199).
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
import type { Block, Project } from '../src/types';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { Stripboard } = await import('../src/stripboard');
const { newProject } = await import('../src/types');
const { getScenes } = await import('../src/scenes');
const { DELETED_EDIT_MSG } = await import('../src/conflicts');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

const blocks: Block[] = [
  { id: 's1', type: 'scene', text: 'INT. KAVÁRNA - DEN' },
  { id: 'a1', type: 'action', text: 'Jana pije kávu.' },
];
const day = (n: number) => ({ id: `d${n}`, date: `2027-01-0${n}`, title: `T${n}`, callTime: '07:00', notes: `D${n}`, items: [] as Project['schedule']['days'][number]['items'] });
let p = newProject(blocks);
p.schedule.days.push(day(1), day(2), day(3), day(4));
p.schedule.days[3].items.push({ id: 'b4', isBanner: true, bannerKind: 'note', label: 'L4' } as never);
const scenes = getScenes(p.blocks);
let changes = 0;
const said: string[] = [];

const root = document.createElement('div');
document.body.append(root);
const sb = new Stripboard(root, { project: () => p, scenes: () => scenes, change: () => changes++, openScene: () => {}, readOnly: () => false, exportPdf: () => {}, say: (t) => said.push(t) });
sb.setVisible(true);
await settle();

const field = (dayId: string, sel: string) => root.querySelector<HTMLInputElement>(`[data-day="${dayId}"] ${sel}`)!;
const fields = (dayId: string) => root.querySelectorAll<HTMLInputElement>(`[data-day="${dayId}"] .sched-day-title`);
/** A collaborator's edit arriving (main.ts applyRemoteProject: the schedule replaced), then the view told. */
const remote = (edit: (s: Project['schedule']) => void) => {
  const next = clone(p);
  edit(next.schedule);
  p = { ...p, schedule: next.schedule };
  sb.refresh();
};
const write = (el: HTMLInputElement, v: string) => {
  el.value = v;
  el.dispatchEvent(new Event('change', { bubbles: true }));
};
const d = (id: string) => p.schedule.days.find((x) => x.id === id);

// Typing the note of day 4 while the other side deletes day 1 – the reported case.
{
  const notes = fields('d4')[1];
  notes.focus();
  remote((s) => (s.days = s.days.filter((x) => x.id !== 'd1')));
  eq('the re-render waits while the field is written', notes.isConnected, true);
  const before = changes;
  write(notes, 'D4 a text od B');
  eq('the note goes into the day as the project has it now', d('d4')?.notes, 'D4 a text od B');
  eq('… the other side\'s deletion stays', p.schedule.days.map((x) => x.id), ['d2', 'd3', 'd4']);
  eq('… and it is saved (a change reported)', changes > before, true);
  notes.blur();
  await settle();
}

// The other fields of a day, and a banner's text, written across another such edit.
{
  const title = fields('d3')[0];
  title.focus();
  remote((s) => (s.days = s.days.filter((x) => x.id !== 'd2')));
  write(title, 'Nová lokace');
  write(field('d3', '.sched-call'), '06:30');
  write(field('d3', '.sched-date'), '2027-02-01');
  eq('title, call time and date into the current day', [d('d3')?.title, d('d3')?.callTime, d('d3')?.date], ['Nová lokace', '06:30', '2027-02-01']);
  remote((s) => (s.days.find((x) => x.id === 'd3')!.notes = 'D3 od A'));
  write(root.querySelector<HTMLInputElement>('[data-id="b4"] .banner-label')!, 'Oběd 12:30');
  eq('a banner\'s text into the current day', (d('d4')?.items.find((x) => x.id === 'b4') as { label?: string } | undefined)?.label, 'Oběd 12:30');
  eq('… the collaborator\'s edit of another field stays', d('d3')?.notes, 'D3 od A');
  title.blur();
  await settle();
}

// A banner the collaborator moved to another day meanwhile: × removes it from where it is now.
{
  const title = fields('d3')[0];
  title.focus();
  remote((s) => {
    const from = s.days.find((x) => x.id === 'd4')!;
    const it = from.items.find((x) => x.id === 'b4')!;
    from.items = from.items.filter((x) => x.id !== 'b4');
    s.days.find((x) => x.id === 'd3')!.items.push(it);
  });
  root.querySelector<HTMLButtonElement>('[data-id="b4"] .banner-del')!.click();
  eq('× of a banner moved meanwhile: removed from the day it is in now', [d('d3')?.items.some((x) => x.id === 'b4'), d('d4')?.items.some((x) => x.id === 'b4')], [false, false]);
  await settle();
}

// The day written into deleted by the collaborator meanwhile: nothing written, nothing comes back.
{
  const notes = fields('d4')[1];
  notes.focus();
  remote((s) => (s.days = s.days.filter((x) => x.id !== 'd4')));
  const before = changes;
  write(notes, 'D4 a text od B');
  eq('an unchanged text: nothing to say', [said.length, p.mergeConflicts], [0, undefined]);
  write(notes, 'pozdě');
  const rec = p.mergeConflicts?.[0];
  eq('the text written into the deleted day is in the conflict list', [p.mergeConflicts?.length, rec?.kind, rec?.state, rec?.place, rec?.kept, rec?.other], [1, 'deleted', 'open', { col: 'sdays', item: 'd4', field: 'notes' }, 'Natáčecí den „T4“ · poznámky', 'pozdě']);
  eq('… said, and saved (a change reported)', [said, changes > before], [[DELETED_EDIT_MSG], true]);
  eq('a day deleted meanwhile is not brought back', p.schedule.days.map((x) => x.id), ['d3']);
  notes.blur();
  await settle();
  eq('the view shows the current days after the field is left', Array.from(root.querySelectorAll<HTMLElement>('.sched-day')).map((x) => x.dataset.day), ['d3']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
