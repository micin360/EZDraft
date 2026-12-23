// The Beat Board's status filter and the status of acts and sequences (#525, #348, D-174): „Zobrazit kartičky
// se stavem“ hides the other cards in every view – the acts, the timeline (also „podle děje“) and the canvas –
// and an act's or a sequence's assignment and status are on its bar (the timeline) and its heading (the acts),
// as on the cards. The real BeatBoard and WorkApp.
import { settle } from './dom-setup';
import 'fake-indexeddb/auto';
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
const { newProject } = await import('../src/types');
const { newBeat } = await import('../src/story');
const { addSequence } = await import('../src/sequences');
const { addStatus, ensureWork, setBoardMark } = await import('../src/work');
const { actKey, cardKey, seqKey } = await import('../src/workdata');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const p = newProject();
const w = ensureWork(p);
const done = addStatus(w, 'Hotovo', '#2e7d32');
const review = addStatus(w, 'K revizi', '#f9a825');
const wip = addStatus(w, 'Rozpracováno', '#1565c0');
let board!: InstanceType<typeof BeatBoard>;
const app = new WorkApp({
  project: () => p,
  scenes: () => [],
  readOnly: () => null,
  uid: () => null,
  peers: () => [],
  recordSide: () => {},
  undo: () => {},
  redo: () => {},
  changed: () => board.workChanged(),
  notice: () => {},
  prompt: () => Promise.resolve(null),
  locKey: () => null,
  openScene: () => {},
  openCard: () => {},
});
const host = document.createElement('div');
const bar = document.createElement('div');
document.body.append(bar, host);
board = new BeatBoard(host, { change: () => {}, openScene: () => {}, exportTeam: () => {}, toggleSplit: () => {}, createScene: () => null, workUi: () => app.ui }, bar);
const data = p.beatBoard;
// The cards of the manual test (#525): one „K revizi“, one „Hotovo“, one without a status – in two lanes.
const A = newBeat(data, 'lane1', 2, { title: 'Setkání', length: 4 });
const B = newBeat(data, 'lane2', 8, { title: 'Zrada', length: 4 });
const C = newBeat(data, 'lane1', 14, { title: 'Útěk', length: 4 });
setBoardMark(data, cardKey(A.id), { s: review });
setBoardMark(data, cardKey(B.id), { s: done });
const act2 = data.acts[1];
const seq = addSequence(data, act2.id, 0, 5, 'Honička')!;
board.load(data);
board.setContext({ scenes: [], blocks: [], pageSize: 'A4' as never });
board.setVisible(true);
await settle();

const tl = () => board['timelineHost'] as HTMLElement;
const acts = () => board['actsHost'] as HTMLElement;
const cv = () => (board['canvas'] as unknown as { el: HTMLElement }).el;
const ids = (root: HTMLElement, sel: string, attr: 'beat' | 'id') => [...root.querySelectorAll<HTMLElement>(sel)].map((x) => x.dataset[attr]).sort();
const shown = () => {
  const m = board['mode'] as string;
  return m === 'timeline' ? ids(tl(), '.tl-beat', 'beat') : m === 'acts' ? ids(acts(), '.ab-card', 'id') : ids(cv(), '.cv-card', 'id');
};
const filter = async (v: string) => {
  const f = bar.querySelector<HTMLSelectElement>('.bb-status-filter') ?? host.querySelector<HTMLSelectElement>('.bb-status-filter');
  if (!f) throw new Error('no status filter');
  f.value = v;
  f.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
};
const all = [A.id, B.id, C.id].sort();

// ------------------------------------------------------------------ 1. the filter in every view
for (const mode of ['acts', 'timeline', 'canvas'] as const) {
  board['setMode'](mode);
  await settle();
  await filter('');
  eq(`${mode}: all statuses – every card`, shown(), all);
  await filter(done);
  eq(`${mode}: „Stav: Hotovo“ – only the card with it (the „K revizi“ one is hidden)`, shown(), [B.id]);
  await filter('-');
  eq(`${mode}: „Bez stavu“ – only the card without a status`, shown(), [C.id]);
  await filter(review);
  eq(`${mode}: „Stav: K revizi“ – only that card`, shown(), [A.id]);
  await filter('');
  eq(`${mode}: back to all statuses – every card again`, shown(), all);
}

// The timeline: a hidden card takes no sub-row of its lane (the lane does not stay tall for it).
board['setMode']('timeline');
await settle();
{
  const D = newBeat(data, 'lane1', 3, { title: 'Souběh', length: 4 }); // overlaps A: a second sub-row
  setBoardMark(data, cardKey(D.id), { s: done });
  board['render']();
  await settle();
  const laneH = () => (tl().querySelector<HTMLElement>('.tl-lane[data-lane="lane1"] .tl-track')!.style.minHeight);
  const two = laneH();
  await filter(review);
  eq('timeline: the overlapping „Hotovo“ card filtered out – lane 1 one row lower, only „K revizi“ shown', [parseFloat(laneH()) < parseFloat(two), shown()], [true, [A.id]]);
  await filter('');
  data.beats.splice(data.beats.indexOf(D), 1);
  delete data.canvas.work![cardKey(D.id)];
  board['render']();
  await settle();
}

// The timeline „podle děje“ (#167): the same filter.
board['order'] = 'story';
board['render']();
await settle();
eq('timeline by story: all cards', shown(), all);
await filter(done);
eq('timeline by story: „Stav: Hotovo“ – only that card', shown(), [B.id]);
await filter('');
board['order'] = 'script';
board['render']();
await settle();

// The canvas: Ctrl+A selects only the cards the filter shows.
board['setMode']('canvas');
await settle();
await filter('-');
cv().dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
await settle();
eq('canvas: Ctrl+A with „Bez stavu“ selects only the shown card', [...(board['multi'] as Set<string>)].sort(), [C.id]);
await filter('');

// The selection (#525, as the lane filter #195): the cards the filter hides leave it – no key on the canvas
// (Delete, arrows, H, 1–3) acts on a card unseen.
cv().dispatchEvent(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true, cancelable: true }));
await settle();
eq('canvas: Ctrl+A with all statuses selects all three', [...(board['multi'] as Set<string>)].sort(), all);
await filter(done);
eq('canvas: „Stav: Hotovo“ – the hidden cards leave the selection', [[...(board['selectedBeats']() as Set<string>)], (board['sel'] as { id?: string } | null)?.id], [[B.id], B.id]);
cv().dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true }));
await settle();
await settle();
{
  const has = (id: string) => (board['data'] as typeof data).beats.some((b) => b.id === id);
  eq('canvas: Delete deletes only the shown card, never a hidden one', [has(B.id), has(A.id), has(C.id)], [false, true, true]);
}
board.undo();
await settle();
await filter('');
eq('… all three cards back', (board['data'] as typeof data).beats.map((b) => b.id).sort(), all);

// A card hidden by the status filter shown from outside (the panel of scenes, „Přejít na kartičku“): the filter
// goes off, the card is seen and selected (#525).
await filter(done);
board.revealBeat(A.id);
await settle();
eq('reveal of a card hidden by the status filter: the filter off, the card shown and selected', [board['statusFilter'], shown().includes(A.id), (board['sel'] as { id?: string } | null)?.id], ['', true, A.id]);
// A selected card whose status changes under the filter goes out of sight – and out of the selection too.
await filter(done);
board['select']({ kind: 'beat', id: B.id });
await settle();
board['setMarks']([cardKey(B.id)], { s: review }, 'Stav: K revizi.');
await settle();
eq('a selected card given another status under the filter: hidden, no longer selected (no key acts on it)', [shown(), [...(board['selectedBeats']() as Set<string>)]], [[], []]);
board.undo();
await settle();
await filter('');
board['setMode']('timeline');
await settle();

// ------------------------------------------------------------------ 2. the status of acts and sequences
const actBar = () => tl().querySelector<HTMLElement>('.tl-act[data-act="1"]')!;
const seqBar = () => tl().querySelector<HTMLElement>(`.tl-seq[data-seq="${seq}"]`)!;
const chip = (el: HTMLElement | null) => el?.querySelector('.wk-status-name')?.textContent ?? null;
eq('no status yet: no chip on the act\'s bar or the sequence\'s', [chip(actBar()), chip(seqBar())], [null, null]);

// Picked as in the inspector (Práce › Stav): one board step each.
board['select']({ kind: 'act', id: act2.id });
await settle();
board['setMarks']([actKey(act2.id)], { s: wip }, 'Stav: Rozpracováno.');
await settle();
board['select']({ kind: 'seq', id: seq });
await settle();
board['setMarks']([seqKey(seq)], { s: done, a: { n: 'Jana Nová' } }, 'Stav: Hotovo.');
await settle();
eq('timeline: the act\'s bar shows „Rozpracováno“, the sequence\'s „Hotovo“ and its person', [chip(actBar()), chip(seqBar()), seqBar().querySelector('.wk-person')?.textContent], ['Rozpracováno', 'Hotovo', 'JN']);
eq('timeline: the chips are hidden from screen readers, the bars say them', [
  actBar().querySelector('.wk-chips')?.getAttribute('aria-hidden'),
  actBar().title.includes('stav: Rozpracováno'),
  actBar().querySelector('.bb-sr')?.textContent,
  seqBar().getAttribute('aria-label')?.includes('přiřazeno: Jana Nová, stav: Hotovo'),
  seqBar().title.includes('stav: Hotovo'),
], ['true', true, ', stav: Rozpracováno', true, true]);
eq('timeline: the other acts have no chip', [...tl().querySelectorAll('.tl-act')].filter((x) => x.querySelector('.wk-chips')).length, 1);

board['setMode']('acts');
await settle();
const colHead = () => acts().querySelectorAll<HTMLElement>('.ab-col-head')[1];
const seqHead = () => [...acts().querySelectorAll<HTMLElement>('.ab-seq')].find((x) => x.textContent?.startsWith('Honička')) ?? null;
eq('acts: the act\'s column head shows „Rozpracováno“ and says it', [chip(colHead()), colHead().querySelector('.bb-sr')?.textContent], ['Rozpracováno', ', stav: Rozpracováno']);
eq('acts: the sequence\'s heading shows „Hotovo“', [chip(seqHead()), seqHead()?.title.includes('stav: Hotovo')], ['Hotovo', true]);

// Zpět takes the status off the bar; a deleted status shows no chip (the filter takes it as none, D-174).
board.undo();
await settle();
eq('Zpět: the sequence\'s chip goes, the act\'s stays', [chip(seqHead()), chip(colHead())], [null, 'Rozpracováno']);
w.statuses.splice(w.statuses.findIndex((x) => x.id === wip), 1);
board.workChanged();
await settle();
eq('a deleted status: no chip on the act', chip(colHead()), null);

// ------------------------------------------------------------------ 3. follow-up of the manual test (#525)
const live = () => (board['phLive'] as HTMLElement).textContent;
const fsel = () => (bar.querySelector<HTMLSelectElement>('.bb-status-filter') ?? host.querySelector<HTMLSelectElement>('.bb-status-filter'))!;
const cur = () => board['data'] as typeof data;
board['setMode']('timeline');
await settle();

// „Otevřít kartičku …“ from the editor while the filter hides it: the select and the screen reader say
// „Všechny stavy“ at once (it kept the old status until the next view).
await filter(review);
board.revealBeat(C.id);
await settle();
eq('reveal under the filter: the select shows „Všechny stavy“, the screen reader hears the filter is off', [fsel().value, fsel().selectedOptions[0]?.textContent, live(), shown().includes(C.id)], ['', 'Všechny stavy', 'Filtr stavu vypnut – zobrazeny kartičky všech stavů.', true]);

// A new card under the filter (+ Beat): never vanishes unexplained – the filter goes off with a notice.
await filter(done);
const before = new Set(cur().beats.map((b) => b.id));
[...bar.querySelectorAll<HTMLButtonElement>('button'), ...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '+ Beat')!.click();
await settle();
const made = cur().beats.find((b) => !before.has(b.id));
eq('+ Beat under „Stav: Hotovo“: the card made, selected and shown, the filter off in the select, said', [
  !!made,
  (board['sel'] as { id?: string } | null)?.id === made?.id,
  !!made && shown().includes(made.id),
  board['statusFilter'],
  fsel().value,
  (board['notice'] as HTMLElement).textContent?.startsWith('Nová kartička nemá stav vybraný ve filtru'),
], [true, true, true, '', '', true]);
// The screen reader hears the filter is off too – never the words of the filter that was (manual test of #551).
eq('+ Beat under the filter: the screen reader hears „Filtr stavu vypnut“ as after a reveal', live(), 'Filtr stavu vypnut – zobrazeny kartičky všech stavů.');
// … under „Bez stavu“ it is shown anyway: the filter stays.
await filter('-');
const before2 = new Set(cur().beats.map((b) => b.id));
[...bar.querySelectorAll<HTMLButtonElement>('button'), ...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === '+ Beat')!.click();
await settle();
const made2 = cur().beats.find((b) => !before2.has(b.id));
eq('+ Beat under „Bez stavu“: shown, the filter stays', [!!made2 && shown().includes(made2.id), board['statusFilter']], [true, '-']);
// A colleague's new card (not selected) stays filtered: no notice, the filter stays.
(board['notice'] as HTMLElement).textContent = '';
await filter(done);
const theirs = newBeat(cur(), 'lane2', 40, { title: 'Od kolegy', length: 2 });
board['render']();
await settle();
eq('a card made elsewhere (not selected): the filter stays, it is hidden', [board['statusFilter'], shown().includes(theirs.id)], [done, false]);
await filter('');

// The empty canvas under the status filter says why and offers to show all statuses.
const empty = addStatus(w, 'Nikdo', '#555555');
board.workChanged();
board['setMode']('canvas');
await settle();
await filter(empty);
const emptyEl = () => cv().querySelector<HTMLElement>('.cv-empty')!;
eq('canvas: no card with the status – the empty state says the status filter hides them', [emptyEl().hidden, emptyEl().querySelector('.cv-empty-title')?.textContent, emptyEl().querySelector('button')?.textContent], [false, 'Filtr stavu skrývá všechny kartičky.', 'Zobrazit všechny stavy']);
emptyEl().querySelector('button')!.click();
await settle();
eq('… „Zobrazit všechny stavy“: the filter off, the cards back', [board['statusFilter'], fsel().value, shown().length > 0, emptyEl().hidden], ['', '', true, true]);

// The canvas' ruler shows the act's status as the timeline does.
board['setMarks']([actKey(act2.id)], { s: done }, 'Stav: Hotovo.');
await settle();
const rulerChips = () => [...cv().querySelectorAll<HTMLElement>('.cv-ruler-top .cv-rlabel')].map((x) => x.querySelector('.wk-status-name')?.textContent ?? null);
eq('canvas ruler: „Hotovo“ by Akt 2 only', rulerChips().filter(Boolean), ['Hotovo']);

// The sequence's status for screen readers: the cards in it say it (its heading in Akty is hidden from them).
board['setMode']('timeline');
await settle();
const inSeq = newBeat(cur(), 'lane1', 26, { title: 'V sekvenci', length: 2 });
board['setMarks']([seqKey(seq)], { s: done }, 'Stav: Hotovo.');
await settle();
const label = () => tl().querySelector<HTMLElement>(`.tl-beat[data-beat="${inSeq.id}"]`)?.getAttribute('aria-label') ?? '';
eq('a card in the sequence says its status', label().includes('sekvence Honička (stav: Hotovo)'), true);
board['setMode']('acts');
await settle();
eq('… in Akty too', acts().querySelector<HTMLElement>(`.ab-card[data-id="${inSeq.id}"]`)?.getAttribute('aria-label')?.includes('sekvence Honička (stav: Hotovo)'), true);

// The filtered status deleted (Úkoly a stavy, a colleague, Zpět): the select shows all statuses, the screen
// reader hears the filter is off (not its last „Zobrazeny jen kartičky se stavem …“).
{
  const gone = addStatus(w, 'Dočasný', '#666666');
  board.workChanged();
  await settle();
  await filter(gone);
  eq('a status filter on: the screen reader says it', live(), 'Zobrazeny jen kartičky se stavem Dočasný.');
  w.statuses.splice(w.statuses.findIndex((x) => x.id === gone), 1);
  board.workChanged();
  await settle();
  eq('its status deleted: the select „Všechny stavy“, the screen reader hears the filter is off', [board['statusFilter'], fsel().value, live()], ['', '', 'Filtr stavu vypnut – zobrazeny kartičky všech stavů.']);
}
// Another project: the screen reader's words about the previous project's filter go.
await filter(done);
board.load(newProject().beatBoard);
await settle();
eq('another project loaded: no word about the previous filter left', [board['statusFilter'], live()], ['', '']);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
