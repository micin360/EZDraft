// Writing sprints in a DOM (#300): a preset starts a sprint (the base = the script when it starts), the
// status bar follows it, pause / resume, a words goal ends it by itself, „Ukončit“ shows the summary, the
// history stays on the device (and survives a restart, where a running sprint is paused), clearing asks
// first, the live word count can be hidden; the app offers the command with its key (menu, tooltip, key).
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile, readStyle } from './css-util';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { SprintView, sprintKey, ACTIVE_KEY, HISTORY_KEY, GOAL_KEY } = await import('../src/sprintview');
const { getSetting, setSetting } = await import('../src/settings');
const { SPRINT_KEY, remainingMs } = await import('../src/sprint');
type Measure = import('../src/sprint').Measure;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const MIN = 60000;
let now = 1_800_000_000_000;
let project = { id: 'p1' };
let words = 1000;
let eighths = 80;
const said: string[] = [];
const stays: string[] = [];
let answer = true;
let asked = 0;
const saved: { name: string; text: string }[] = [];
let lastAsk = '';
/** The ids of the running sprints stored on the device (every window's key – #488). */
const allKeys = () => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!);
const storedIds = () =>
  allKeys()
    .filter((k) => k === ACTIVE_KEY || k.startsWith(`${ACTIVE_KEY}:`))
    .map((k) => (JSON.parse(localStorage.getItem(k)!) as { id: string }).id);

/** A window of the app: by default with the shared `project` / `words` / `eighths` (`numbers` = its own project). */
const views: InstanceType<typeof SprintView>[] = [];
function makeView(numbers: () => Measure = () => ({ key: sprintKey(project), title: 'Film <b>', words, eighths })) {
  const mine: string[] = [];
  let gone = 0;
  const bar = document.createElement('footer');
  const chip = document.createElement('button');
  chip.innerHTML = '<span class="st-sprint-text">Sprint</span>';
  bar.append(chip);
  document.body.append(bar);
  const v = new SprintView(
    {
      // The app's refresh reports the numbers of the open project.
      flush: () => v.report(numbers()),
      say: (t, stay) => void (said.push(t), mine.push(t), stay && stays.push(t)),
      save: async (name, text) => void saved.push({ name, text }),
      confirm: async (_title, message) => (asked++, (lastAsk = message), answer),
      gone: () => void gone++,
      now: () => now,
    },
    chip,
    bar,
  );
  views.push(v);
  return { v, chip, bar, said: mine, report: () => v.report(numbers()), gone: () => gone };
}
const typed = (v: InstanceType<typeof SprintView>, w: number, e = eighths) => {
  words = w;
  eighths = e;
  v.report({ key: sprintKey(project), title: 'Film <b>', words, eighths });
};
const btn = (v: InstanceType<typeof SprintView>, sel: string) => v.dlg.querySelector<HTMLButtonElement>(sel)!;
const text = (el: Element) => el.textContent ?? '';

localStorage.clear();
const { v, chip, bar, said: saidHere } = makeView();
v.init();
{
  eq('idle: „Sprint“ with the key in its tooltip', [text(chip), chip.title.includes(SPRINT_KEY)], ['Sprint', true]);
  words = 1000;
  v.open();
  eq('the dialog: presets 15 / 25 / 45 min, the last goal offered (25 min)', [[...v.dlg.querySelectorAll<HTMLElement>('[data-act="preset"]')].map((b) => b.dataset.min), (v.dlg.querySelector('input[name="minutes"]') as HTMLInputElement).value], [['15', '25', '45'], '25']);
  eq('no sprint yet: the history says so, export and clear disabled', [text(v.dlg.querySelector('.sp-totals')!), btn(v, '[data-act="csv"]').disabled, btn(v, '[data-act="clear"]').disabled], ['Zatím žádné sprinty v tomto zařízení.', true, true]);
  // Typing not yet tracked counts before the start: the base is 1010 words.
  words = 1010;
  btn(v, '[data-act="preset"][data-min="15"]').click();
  eq('a preset starts the sprint and closes the dialog', [v.running?.goal, v.running?.base?.words, v.dlg.open], [{ kind: 'time', minutes: 15 }, 1010, false]);
  eq('stored on the device at once', storedIds(), [v.running!.id]);
  eq('the goal is remembered', localStorage.getItem(GOAL_KEY), JSON.stringify({ kind: 'time', minutes: 15 }));
  typed(v, 1060, 84);
  now += 65000;
  v.tick();
  eq('status bar: the time left and the words written', [text(chip), chip.classList.contains('on')], ['⏱ 13:55 · +50 slov', true]);
  v.togglePause();
  now += 10 * MIN;
  v.tick();
  eq('paused: the time stands, shown as paused', [text(chip), chip.classList.contains('paused')], ['⏸ 13:55 · +50 slov', true]);
  v.togglePause();
  // The timer ticks every second (here every 5 s: a gap of minutes would be a computer asleep).
  for (let t = 0; t < 13 * MIN + 55000; t += 5000) {
    now += 5000;
    v.tick();
  }
  eq('its time ran out: ended by itself, in the history', [v.running, v.records.length, v.records[0].end, v.records[0].words, v.records[0].eighths], [null, 1, 'time', 50, 4]);
  eq('the summary is said (words, pages, time) and stays until closed', [said[said.length - 1].startsWith('Sprint skončil (čas vypršel): +50 slov, +4/8 strany za 15:00.'), stays.length], [true, 1]);
  eq('the status bar shows the result until it is seen', [text(chip), chip.classList.contains('done')], ['✓ +50 slov', true]);
  eq('the running sprint is gone from the device, the record is there', [storedIds(), JSON.parse(localStorage.getItem(HISTORY_KEY)!).length], [[], 1]);
  v.open();
  eq('the dialog: the summary and the history row (the project name as text)', [text(v.dlg.querySelector('.sp-now')!).startsWith('Sprint skončil – +50 slov · +4/8 strany · 15:00'), [...v.dlg.querySelectorAll('tbody td')].map(text).slice(1)], [true, ['15 min', '15:00', '+50', '+4/8 strany', 'čas vypršel', 'Film <b>']]);
  v.dlg.close();
  eq('closed: „Sprint“ again', text(chip), 'Sprint');
}
{
  // A words goal: bad input refused, reached = ended by itself
  v.open();
  const w = v.dlg.querySelector<HTMLInputElement>('input[name="words"]')!;
  w.value = '0';
  btn(v, '[data-act="words"]').click();
  eq('a bad number of words: said, nothing started', [v.running, v.dlg.querySelector<HTMLElement>('.sp-err')!.hidden, w.getAttribute('aria-invalid')], [null, false, 'true']);
  w.value = '100';
  words = 1010;
  w.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  eq('Enter in the field starts it', v.running?.goal, { kind: 'words', words: 100 });
  typed(v, 1100);
  eq('90 of 100 words: goes on', [v.running?.words, text(chip)], [90, '⏱ 0:00 · +90 / 100 slov']);
  typed(v, 1110);
  eq('100 words: ended (cíl splněn)', [v.running, v.records[0].end, v.records[0].words], [null, 'words', 100]);
}
{
  // Stop by hand: the summary in the dialog
  v.open();
  btn(v, '[data-act="preset"][data-min="45"]').click();
  typed(v, 1130);
  now += 5 * MIN;
  v.open();
  eq('running: the dialog shows pause and stop, not the new sprint', [v.dlg.querySelector<HTMLElement>('.sp-run')!.hidden, v.dlg.querySelector<HTMLElement>('.sp-new')!.hidden, text(btn(v, '[data-act="pause"]'))], [false, true, 'Pozastavit']);
  eq('running: the dialog says the time left and the words', text(v.dlg.querySelector('.sp-now')!), 'Běží: zbývá 40:00 z 45 min · +20 slov · 0 stran');
  btn(v, '[data-act="stop"]').click();
  eq('stopped: in the history, the summary in the dialog', [v.running, v.records[0].end, v.dlg.open, text(v.dlg.querySelector('.sp-now')!).startsWith('Sprint skončil – +20 slov')], [null, 'stopped', true, true]);
  eq('totals of the history', text(v.dlg.querySelector('.sp-totals')!).startsWith('3 sprinty · +170 slov'), true);
  v.dlg.close();
}
{
  // Restart: the running sprint is paused since the app was last seen; another project is a new base
  v.open();
  btn(v, '[data-act="preset"][data-min="25"]').click();
  typed(v, 1150);
  now += 2 * MIN;
  v.tick(); // stores „seen“ (every 5 s)
  const id = v.running!.id;
  v.togglePause();
  v.togglePause(); // running again; the app is closed now
  now += 3 * 3600000;
  project = { id: 'p1' }; // the app started again: the project is opened anew (another key)
  words = 5000; // the first numbers after a restart are only the base
  const again = makeView();
  again.v.init(); // its project shown in this window already: taken at once (#532)
  eq('after a restart: the same sprint, paused, nothing lost', [again.v.running?.id, again.v.running?.pausedAt !== null, again.v.running?.words], [id, true, 20]);
  eq('said how to go on', said[said.length - 1].startsWith('Psací sprint je pozastavený od zavření aplikace'), true);
  eq('the history survived too', again.v.records.length, 3);
  again.v.togglePause();
  typed(again.v, 5000); // the first numbers after a restart are only the base
  typed(again.v, 5010);
  eq('counting goes on from the new base', again.v.running?.words, 30);
  // The window of before the restart (here still in memory) no longer has it: taken by the window started (#488).
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('the sprint moved to the window started; one stored', [v.running, storedIds()], [null, [id]]);
  again.v.stop();
  window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
  eq('ended in one window: one record, the other window has it too (one history for the device)', [again.v.records.length, v.records.length, v.records[0].id], [4, 4, id]);
  again.v.dlg.close();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('…and no sprint runs there either', v.running, null);
}
{
  // A collaborator's changes are not written here; what was typed before them is
  v.open();
  btn(v, '[data-act="preset"][data-min="25"]').click();
  typed(v, words + 7);
  v.remote(() => ({ key: sprintKey(project), title: 'Film <b>', words: words + 3, eighths })); // 3 more typed, not yet reported
  typed(v, words + 503); // the shared document brought 500 words
  typed(v, words + 2);
  eq('a collaborator\'s changes: not counted; typing before and after is', v.running?.words, 12);
  // The computer slept: paused from the last tick, said
  const n = said.length;
  now += 1000;
  v.tick();
  now += 60 * MIN;
  v.tick();
  eq('the computer slept an hour: paused since the last tick, said', [v.running?.pausedAt !== null, said.slice(n).some((x) => x.startsWith('Psací sprint je pozastavený – počítač byl nečinný')), text(chip).startsWith('⏸')], [true, true, true]);
  v.stop();
  v.dlg.close();
}
{
  // Export and clearing (asked first)
  v.open();
  btn(v, '[data-act="csv"]').click();
  await settle();
  eq('CSV export of the history', [saved.length, /^sprinty-\d{4}-\d{2}-\d{2}\.csv$/.test(saved[0]?.name ?? ''), saved[0]?.text.split('\r\n').length], [1, true, 7]);
  answer = false;
  btn(v, '[data-act="clear"]').click();
  await settle();
  eq('clearing asks first; „Zrušit“ keeps the history', [asked, v.records.length], [1, 5]);
  eq('… it says how many (5: „Smaže se 5 záznamů“)', lastAsk.startsWith('Smaže se 5 záznamů sprintů v tomto zařízení.'), true);
  // #488: the plural of the verb too – „Smažou se 2 záznamy“, „Smaže se 1 záznam“.
  const all = localStorage.getItem(HISTORY_KEY)!;
  const asks: string[] = [];
  for (const n of [2, 4, 1]) {
    localStorage.setItem(HISTORY_KEY, JSON.stringify((JSON.parse(all) as unknown[]).slice(0, n)));
    window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
    btn(v, '[data-act="clear"]').click();
    await settle();
    asks.push(lastAsk.split(' sprintů')[0]);
  }
  eq('… 2 / 4 / 1 records', asks, ['Smažou se 2 záznamy', 'Smažou se 4 záznamy', 'Smaže se 1 záznam']);
  localStorage.setItem(HISTORY_KEY, all);
  window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
  answer = true;
  btn(v, '[data-act="clear"]').click();
  await settle();
  eq('confirmed: the history is empty, removed from the device', [v.records.length, localStorage.getItem(HISTORY_KEY)], [0, null]);
  // „N slov za hodinu“ declined by the number (as #485): 1 slovo, 2 slova, 5 slov.
  const perHour: string[] = [];
  for (const w of [1, 2, 5]) {
    localStorage.setItem(HISTORY_KEY, JSON.stringify([{ id: `ph${w}`, goal: { kind: 'time', minutes: 60 }, started: now - 60 * MIN, ended: now, activeMs: 60 * MIN, words: w, eighths: 0, end: 'time', title: 'Film' }]));
    window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
    perHour.push(/· (\d+ \S+) za hodinu/.exec(text(v.dlg.querySelector('.sp-totals')!))?.[1] ?? '');
  }
  eq('the words per hour declined', perHour, ['1 slovo', '2 slova', '5 slov']);
  localStorage.removeItem(HISTORY_KEY);
  window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
  v.dlg.close();
}
{
  // The live word count in the status bar: a device preference, on by default
  eq('shown by default', [getSetting('statusWords'), bar.classList.contains('st-words-off')], ['on', false]);
  v.open();
  const pref = v.dlg.querySelector<HTMLInputElement>('input[name="liveWords"]')!;
  pref.checked = false;
  pref.dispatchEvent(new Event('change'));
  eq('unchecked: hidden, stored on the device', [bar.classList.contains('st-words-off'), localStorage.getItem('aidraft.status.words')], [true, 'off']);
  setSetting('statusWords', 'on');
  eq('changed elsewhere (Nastavení, another window): followed', [bar.classList.contains('st-words-off'), pref.checked], [false, true]);
  v.dlg.close();
}
{
  // Two windows with their own projects (#488): a sprint belongs to the window it was started in – only its
  // project counted, recorded under its project, its messages and state only there; one history for the device.
  v.start({ kind: 'time', minutes: 45 });
  const first = v.running!.id;
  const p2 = { id: 'p2' };
  let w2words = 50;
  const w2 = makeView(() => ({ key: sprintKey(p2), title: 'Jiný projekt', words: w2words, eighths: 8 }));
  w2.v.init();
  eq('a window started while another one runs its sprint: none here (a running window\'s sprint never taken)', [w2.v.running, text(w2.chip), storedIds()], [null, 'Sprint', [first]]);
  typed(v, words + 4);
  w2words = 105;
  w2.report();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('typing in the other window: never counted here, nothing shown there', [v.running?.words, v.running?.title, w2.v.running, text(w2.chip)], [4, 'Film <b>', null, 'Sprint']);
  const said1 = w2.said.length;
  w2.v.start({ kind: 'words', words: 20 });
  eq('a sprint of its own in the second window: both run, each its own', [w2.v.running?.goal, v.running?.id, storedIds().length, w2.said.slice(said1).some((x) => x.startsWith('Sprint začal'))], [{ kind: 'words', words: 20 }, first, 2, true]);
  typed(v, words + 2);
  const vSaid = saidHere.length;
  w2words = 130;
  w2.report();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('reached in its window: recorded under its own project with its own words', [w2.v.running, v.records[0]?.title, v.records[0]?.words, v.records[0]?.goal], [null, 'Jiný projekt', 25, { kind: 'words', words: 20 }]);
  eq('… said in its window only; the first window\'s sprint goes on with its own words', [w2.said.some((x) => x.startsWith('Sprint skončil (cíl splněn)')), v.running?.id, v.running?.words, text(chip).includes('+6 slov')], [true, first, 6, true]);
  eq('… the first window said nothing of it', saidHere.slice(vSaid).filter((x) => x.startsWith('Sprint')).length, 0);
  // A window closed: its sprint is free – the next window started takes it (the other windows never do).
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('closed: stored as free, no other open window took it', [storedIds(), w2.v.running], [[first], null]);
  const w3 = makeView();
  w3.v.init();
  w3.report(); // with its project
  eq('the next window started takes it', [w3.v.running?.id, storedIds()], [first, [first]]);
  w3.v.stop();
  w3.v.dlg.close();
  w2.v.dlg.close();
}
{
  // #488: a running sprint of an older app version (one key for the device) is taken at once, however fresh.
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({ id: 'legacy', goal: { kind: 'time', minutes: 45 }, started: now - MIN, pausedMs: 0, pausedAt: null, seen: now - 1000, words: 3, eighths: 0, base: null, title: 'Film' }));
  const a = makeView();
  a.v.init();
  a.report(); // another project („Film <b>“)
  eq('#532: an older version\'s sprint, its project open in no window: not taken at once', a.v.running, null);
  a.v['adoptAny'](); // after a while
  eq('an older version\'s running sprint: taken by the window started, under its own key', [a.v.running?.id, storedIds(), localStorage.getItem(ACTIVE_KEY)], ['legacy', ['legacy'], null]);
  // Paused in a window that still runs (its timer keeps „seen“): never taken by a window started minutes later.
  a.v.togglePause();
  for (let t = 0; t < 5 * MIN; t += 5000) {
    now += 5000;
    a.v.tick();
  }
  const b2 = makeView();
  b2.v.init();
  eq('a paused sprint of a running window: not taken by a window started 5 min later', [b2.v.running, a.v.running?.id], [null, 'legacy']);
  // Hidden and shown again from the back-forward cache: its own again.
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  const b3 = makeView();
  b3.v.init();
  eq('shown again (pageshow): the window has its sprint, no other window took it', [a.v.running?.id, b3.v.running, storedIds()], ['legacy', null, ['legacy']]);
  // Closed by the desktop app (its close, not only `pagehide`): free for the next window started.
  a.v.closing();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  const c2 = makeView();
  c2.v.init();
  c2.v['adoptAny']();
  eq('closed by the app: the next window started takes it', [c2.v.running?.id, a.v.running], ['legacy', null]);
  c2.v.stop();
  c2.v.dlg.close();
}
{
  // Restart after its time ran out: ended at once, recorded with the moment its time ran out
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({ id: 'expired', goal: { kind: 'time', minutes: 15 }, started: now - 60 * MIN, pausedMs: 0, pausedAt: null, seen: now - 40 * MIN, words: 77, eighths: 3, base: null, title: 'Film' }));
  const r = makeView();
  r.v.init();
  eq('a sprint whose time ran out before the app was closed: recorded at its end', [r.v.running, r.v.records[0]?.id, r.v.records[0]?.ended, r.v.records[0]?.words, r.v.records[0]?.end], [null, 'expired', now - 45 * MIN, 77, 'time']);
  // Paused after its time ran out (the timer had not ticked yet): it ends instead
  r.v.start({ kind: 'time', minutes: 15 });
  now += 15 * MIN;
  r.v.togglePause();
  eq('„Pozastavit“ after its time ran out: it ends at its end', [r.v.running, r.v.records[0]?.end, r.v.records[0]?.ended - r.v.records[0]?.started], [null, 'time', 15 * MIN]);
  // The computer slept with the window hidden, shown again before the first tick: paused, not counted
  r.v.start({ kind: 'time', minutes: 45 });
  now += 1000;
  r.v.tick();
  now += 60 * MIN;
  document.dispatchEvent(new Event('visibilitychange'));
  eq('shown again after the computer slept: paused from before the sleep', [r.v.running?.pausedAt, remainingMs(r.v.running!, now)], [now - 60 * MIN, 45 * MIN - 1000]);
  // Stopped in the dialog: the focus goes to „Zavřít“; the screen reader hears the state, not the clock
  r.v.open();
  const live = r.v.dlg.querySelector<HTMLElement>('.sp-live')!;
  eq('neither the clock nor the state is a live region: the state is said by host.say (once, #598)', [r.v.dlg.querySelector('.sp-now')!.hasAttribute('aria-live'), live.getAttribute('role'), text(live)], [false, null, 'Sprint je pozastavený.']);
  r.v.stop();
  eq('stopped: the focus on „Zavřít“, the summary said', [(document.activeElement as HTMLButtonElement).value, text(live).startsWith('Sprint skončil')], ['close', true]);
  r.v.dlg.close();
}
{
  // Storage failing: the sprint still runs, said once
  const real = globalThis.localStorage;
  const full = { getItem: (k: string) => real.getItem(k), removeItem: (k: string) => real.removeItem(k), setItem: () => { throw new Error('QuotaExceededError'); } };
  Object.defineProperty(globalThis, 'localStorage', { value: full, configurable: true, writable: true });
  const n = said.length;
  try {
    v.start({ kind: 'time', minutes: 15 });
    typed(v, words + 5);
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: real, configurable: true, writable: true });
  }
  eq('storage full: the sprint runs, said once that it is not kept', [!!v.running, said.slice(n).filter((s) => s.includes('nejde v zařízení uložit')).length], [true, 1]);
  v.stop();
  v.dlg.close();
}
{
  // #532: after a restart a sprint goes back to the window that restores its project (by its place – the key
  // of a project is new after a restart), never to the first window started with another project; when no
  // window opens it, the first one takes it after a while, without counting its own project into it.
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const pa = { id: 'A' };
  const pc = { id: 'C' };
  let aw = 21;
  let cw = 100;
  const mA = (): Measure => ({ key: sprintKey(pa), title: 'TG-zaloha2', words: aw, eighths: 1 });
  const mC = (): Measure => ({ key: sprintKey(pc), title: 'TC-dlouhy', words: cw, eighths: 8, place: 'local:C/TC-dlouhy.aidraft.json' });
  const sample = (o: object): Measure => ({ key: sprintKey(o), title: 'Ukázkový scénář', words: 50, eighths: 8 });
  const paused = (x: string[]) => x.some((t) => t.startsWith('Psací sprint je pozastavený od zavření aplikace'));
  const c1 = makeView(mC);
  c1.v.start({ kind: 'time', minutes: 15 });
  cw = 107;
  c1.report();
  const id = c1.v.running!.id;
  eq('started in window C: +7, its project\'s place kept', [c1.v.running?.words, c1.v.running?.place], [7, 'local:C/TC-dlouhy.aidraft.json']);
  c1.v.closing(); // the app closed
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  now += MIN;
  // Started again: every window shows the sample first, then restores its project – window A first.
  let aShows = sample({});
  let cShows = sample({});
  const wA = makeView(() => aShows);
  wA.v.init();
  const wC = makeView(() => cShows);
  wC.v.init();
  wA.report();
  wC.report();
  eq('the sample shown first: no window takes it', [wA.v.running, wC.v.running, storedIds()], [null, null, [id]]);
  aShows = mA();
  wA.report();
  eq('window A restored another project: not its sprint', [wA.v.running, text(wA.chip), paused(wA.said)], [null, 'Sprint', false]);
  cShows = mC();
  wC.report();
  eq('window C restored the sprint\'s project: C has it, paused, nothing lost', [wC.v.running?.id, wC.v.running?.pausedAt !== null, wC.v.running?.words, wC.v.running?.title, storedIds()], [id, true, 7, 'TC-dlouhy', [id]]);
  eq('…said in window C, not in A', [paused(wC.said), paused(wA.said)], [true, false]);
  wA.v['adoptAny']();
  eq('after a while window A takes nothing (window C runs it)', [wA.v.running, storedIds()], [null, [id]]);
  wC.v.togglePause();
  cw = 110;
  cShows = mC();
  wC.report();
  wC.v.stop();
  wC.v.dlg.close();
  eq('recorded under its project with its words', [wC.v.records[0]?.id, wC.v.records[0]?.title, wC.v.records[0]?.words], [id, 'TC-dlouhy', 10]);

  // No window opens its project: the first one takes it after a while – its project, name and base kept.
  const c2 = makeView(mC);
  c2.v.start({ kind: 'time', minutes: 15 });
  cw = 120;
  c2.report();
  const id2 = c2.v.running!.id;
  c2.v.closing();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  now += MIN;
  aShows = mA();
  const wA2 = makeView(() => aShows);
  wA2.v.init();
  wA2.report();
  eq('its project in no window: not taken at once', wA2.v.running, null);
  wA2.v['adoptAny']();
  eq('after a while the first window takes it, paused, said', [wA2.v.running?.id, wA2.v.running?.pausedAt !== null, paused(wA2.said)], [id2, true, true]);
  wA2.v.togglePause();
  aw = 500;
  aShows = mA();
  wA2.report();
  eq('this window\'s project is never counted, its name and base never taken', [wA2.v.running?.words, wA2.v.running?.title, wA2.v.running?.place, wA2.v.running?.base?.words], [10, 'TC-dlouhy', 'local:C/TC-dlouhy.aidraft.json', 120]);
  aShows = mC();
  wA2.report();
  cw = 125;
  aShows = mC();
  wA2.report();
  eq('…its own project opened there: counted again', wA2.v.running?.words, 15);
  wA2.v.stop();
  wA2.v.dlg.close();
  eq('recorded under its own project', [wA2.v.records[0]?.id, wA2.v.records[0]?.title, wA2.v.records[0]?.words], [id2, 'TC-dlouhy', 15]);
  eq('…nothing left stored (it moved to the window\'s own key when its project was opened)', storedIds(), []);

  // The first window took it without its project before the window with it was opened (windows open one by
  // one after a restart): the window that opens its project takes it from there.
  const c3 = makeView(mC);
  c3.v.start({ kind: 'time', minutes: 15 });
  cw = 130;
  c3.report();
  const id3 = c3.v.running!.id;
  c3.v.closing();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  now += MIN;
  aShows = mA();
  const wA3 = makeView(() => aShows);
  wA3.v.init();
  wA3.v['adoptAny']();
  eq('held by the first window without its project', [wA3.v.running?.id, storedIds()], [id3, [id3]]);
  now += 10000;
  cShows = sample({});
  const wC3 = makeView(() => cShows);
  wC3.v.init();
  cShows = mC();
  wC3.report();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('…the window that opens its project takes it from there, paused, said', [wC3.v.running?.id, wC3.v.running?.pausedAt !== null, wC3.v.running?.words, paused(wC3.said), wA3.v.running, storedIds()], [id3, true, 5, true, null, [id3]]);
  wC3.v.stop();
  wC3.v.dlg.close();

  // Its project opened later than the 20 s (every window begins on the start page after a restart): taken all
  // the same while it is paused there – not once the window holding it has run it.
  const heldOnce = (n: number) => {
    const c = makeView(mC);
    c.v.start({ kind: 'time', minutes: 15 });
    cw += n;
    c.report();
    const sid = c.v.running!.id;
    c.v.closing();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    now += MIN;
    aShows = mA();
    const a = makeView(() => aShows);
    a.v.init();
    a.v['adoptAny']();
    cShows = sample({});
    const later = makeView(() => cShows);
    later.v.init();
    later.v['adoptAny'](); // its 20 s over, its project not opened yet
    now += 5 * MIN;
    a.v.tick(); // the holding window still runs („seen“)
    return { c, a, later, sid };
  };
  const h1 = heldOnce(3);
  eq('held, the other window\'s while over: nothing taken yet', [h1.a.v.running?.id, h1.later.v.running], [h1.sid, null]);
  cShows = mC();
  h1.later.report();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('…its project opened minutes later: taken from the window holding it, paused, said', [h1.later.v.running?.id, h1.later.v.running?.pausedAt !== null, paused(h1.later.said), h1.a.v.running, storedIds()], [h1.sid, true, true, null, [h1.sid]]);
  eq('#555 the window that held it: its messages go (said there, maybe still waiting)', [paused(h1.a.said), h1.a.gone(), h1.later.gone()], [true, 1, 0]);
  h1.later.v.stop();
  h1.later.v.dlg.close();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('#555 …ended there: nothing more in the window that held it', [h1.a.gone(), h1.later.gone()], [1, 0]);
  const h2 = heldOnce(2);
  h2.a.v.togglePause(); // run in the window holding it: its own from now on
  eq('run where it is held: stored as that window\'s own, its project still not counted', [h2.a.v.running?.pausedAt, storedIds(), allKeys().some((k) => k.startsWith(`${ACTIVE_KEY}:foreign:`)), h2.a.v.running?.title], [null, [h2.sid], false, 'TC-dlouhy']);
  h2.a.v.togglePause(); // paused again: still that window's own
  cShows = mC();
  h2.later.report();
  window.dispatchEvent(new StorageEvent('storage', { key: null }));
  eq('…never taken by the window that opens its project then (also paused again)', [h2.later.v.running, h2.a.v.running?.id], [null, h2.sid]);
  h2.a.v.stop();
  h2.a.v.dlg.close();
  eq('…recorded under its project, nothing left stored', [h2.a.v.records[0]?.id, h2.a.v.records[0]?.title, storedIds()], [h2.sid, 'TC-dlouhy', []]);
  for (const x of [h1.c, h1.a, h1.later, h2.c, h2.a, h2.later]) x.bar.remove();
  for (const x of [c1, c2, c3, wA, wC, wA2, wA3, wC3]) x.bar.remove();
}
{
  // #532 (G4): a race – the window holding it without its project ticks before it hears it was taken.
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const pc = { id: 'C4' };
  const mC = (): Measure => ({ key: sprintKey(pc), title: 'TC', words: 10, eighths: 0, place: 'local:C4' });
  const other = (): Measure => ({ key: sprintKey(pc), title: 'Jiný', words: 99, eighths: 0, place: 'local:X' });
  localStorage.setItem(`${ACTIVE_KEY}:free:gone4`, JSON.stringify({ id: 'race', goal: { kind: 'time', minutes: 15 }, started: now - 10 * MIN, pausedMs: 0, pausedAt: null, seen: now - MIN, words: 4, eighths: 0, base: null, title: 'TC', place: 'local:C4' }));
  const a = makeView(other);
  a.v.init();
  a.v['adoptAny']();
  const c = makeView(mC);
  c.v.init();
  eq('taken by the window with its project', c.v.running?.id, 'race');
  now += 6000;
  a.v.tick(); // stores „seen“ – before the storage event
  eq('…never written back by the other window, which lets it go', [storedIds(), a.v.running, a.gone(), c.gone()], [['race'], null, 1, 0]);
  c.v.stop();
  c.v.dlg.close();
  a.bar.remove();
  c.bar.remove();
}
{
  // #532 (G4): sprints whose time ran out end at the start – every one, once, also when nothing can be stored.
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const old = (id: string) => JSON.stringify({ id, goal: { kind: 'time', minutes: 15 }, started: now - 60 * MIN, pausedMs: 0, pausedAt: null, seen: now - 40 * MIN, words: 5, eighths: 0, base: null, title: 'Film', place: '' });
  localStorage.setItem(`${ACTIVE_KEY}:free:x1`, old('due1'));
  localStorage.setItem(`${ACTIVE_KEY}:free:x2`, old('due2'));
  const d = makeView();
  d.v.init();
  eq('two ended at the start, both recorded, none left', [d.v.running, d.v.records.slice(0, 2).map((r) => r.id).sort(), storedIds()], [null, ['due1', 'due2'], []]);
  // Storage that can't be written (with its keys): the start still ends (each one tried once).
  localStorage.setItem(`${ACTIVE_KEY}:free:x3`, old('due3'));
  const real = globalThis.localStorage;
  let reads = 0;
  const full = {
    get length() {
      return real.length;
    },
    key: (i: number) => real.key(i),
    getItem: (k: string) => (reads++, real.getItem(k)),
    removeItem: (k: string) => real.removeItem(k),
    setItem: () => {
      throw new Error('QuotaExceededError');
    },
  };
  Object.defineProperty(globalThis, 'localStorage', { value: full, configurable: true, writable: true });
  let f: ReturnType<typeof makeView>;
  try {
    f = makeView();
    f.v.init();
  } finally {
    Object.defineProperty(globalThis, 'localStorage', { value: real, configurable: true, writable: true });
  }
  eq('full storage: the start ends, the sprint left where it was', [reads < 1000, f.v.running, storedIds()], [true, null, ['due3']]);
  localStorage.removeItem(`${ACTIVE_KEY}:free:x3`);
  d.bar.remove();
  f.bar.remove();
}
{
  // #532 (G4): waiting a while (20 s) for the window with its project; a sprint of its own ends the wait;
  // a window that had nothing to wait for never takes one freed later (it is the next window started's – #488).
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const realSet = window.setTimeout;
  const delays: number[] = [];
  const free = (id: string) => localStorage.setItem(`${ACTIVE_KEY}:free:${id}`, JSON.stringify({ id, goal: { kind: 'time', minutes: 15 }, started: now - 5 * MIN, pausedMs: 0, pausedAt: null, seen: now - MIN, words: 2, eighths: 0, base: null, title: 'Cizí', place: 'local:Z' }));
  const quiet = makeView();
  quiet.v.init();
  free('w1');
  (window as unknown as { setTimeout: unknown }).setTimeout = (fn: () => void, ms?: number) => (delays.push(ms ?? 0), realSet(fn, ms));
  let w: ReturnType<typeof makeView>;
  try {
    w = makeView();
    w.v.init();
  } finally {
    (window as unknown as { setTimeout: unknown }).setTimeout = realSet;
  }
  eq('a window started with a sprint left: waits 20 s for the window with its project', delays.includes(20000), true);
  quiet.report();
  quiet.v['adoptAny']();
  eq('a window that had nothing to wait for takes nothing', quiet.v.running, null);
  w.v.start({ kind: 'time', minutes: 25 });
  const own = w.v.running!.id;
  w.v.stop();
  w.v.dlg.close();
  w.v['adoptAny']();
  eq('its own sprint ended the wait: the left one stays for another window', [w.v.running, own !== 'w1', storedIds()], [null, true, ['w1']]);
  localStorage.removeItem(`${ACTIVE_KEY}:free:w1`);
  quiet.bar.remove();
  w.bar.remove();
}
{
  // #532 (a crash): a sprint of an earlier run of the desktop app is gone at once – its windows can't be running
  // (one instance) – without waiting the minutes for a sprint not seen; one of this run is a running window's.
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const pk = { id: 'K' };
  const mK = (): Measure => ({ key: sprintKey(pk), title: 'TK-pad', words: 40, eighths: 4, place: 'local:K/TK-pad.aidraft.json' });
  const left = (key: string, id: string, run?: string) =>
    localStorage.setItem(`${ACTIVE_KEY}:${key}`, JSON.stringify({ id, goal: { kind: 'time', minutes: 15 }, started: now - 2 * MIN, pausedMs: 0, pausedAt: null, seen: now - 68000, words: 5, eighths: 0, base: null, title: 'TK-pad', place: 'local:K/TK-pad.aidraft.json', ...(run ? { run } : {}) }));
  left('crashed', 'cr1', 'a1-1');
  const web = makeView(mK);
  web.v.init(); // the browser (no run known): as before, a sprint seen 68 s ago is a running window's
  web.report();
  web.v['adoptAny']();
  eq('#532 crash: no run known (the browser) – a sprint seen 68 s ago is not taken', [web.v.running, storedIds()], [null, ['cr1']]);
  const k1 = makeView(mK);
  k1.v.init();
  k1.v.setRun('b2-2'); // the app started again: another run
  eq('#532 crash: started again within a minute – the window with its project takes it at once, paused, said', [k1.v.running?.id, k1.v.running?.pausedAt !== null, k1.v.running?.words, k1.said.some((t) => t.startsWith('Psací sprint je pozastavený od zavření aplikace'))], ['cr1', true, 5, true]);
  eq('…stored with this run, the crashed copy gone', [storedIds(), JSON.parse(localStorage.getItem(`${ACTIVE_KEY}:${k1.v['owner']}`)!).run], [['cr1'], 'b2-2']);
  // A window of the same run started a minute later never takes it (its window runs).
  const k2 = makeView(mK);
  k2.v.init();
  k2.v.setRun('b2-2');
  k2.report();
  k2.v['adoptAny']();
  eq('#532 crash: a window of the same run never takes the running window\'s sprint', [k2.v.running, k1.v.running?.id], [null, 'cr1']);
  // Not one with its project open: the first window takes it after a while (without counting its own project).
  k1.v.stop();
  k1.v.dlg.close();
  left('crashed2', 'cr2', 'a1-1');
  const k3 = makeView();
  k3.v.init();
  k3.v.setRun('b2-2');
  k3.report();
  eq('#532 crash: another project shown – not at once', k3.v.running, null);
  k3.v['adoptAny']();
  eq('…after the while the first window holds it', [k3.v.running?.id, k3.v.running?.title], ['cr2', 'TK-pad']);
  k3.v.stop();
  k3.v.dlg.close();
  // Taken before its run is known (the native part answers a moment after the start): never stored with the
  // earlier run (a window of this run would take it) – with this run as soon as it is known.
  left('free:f9', 'cr3', 'a1-1');
  const k4 = makeView(mK);
  k4.v.init();
  const ownRec = () => JSON.parse(localStorage.getItem(`${ACTIVE_KEY}:${k4.v['owner']}`) ?? 'null') as { run?: string } | null;
  eq('#532 taken before its run is known: stored without the earlier run', [k4.v.running?.id, ownRec()?.run ?? null], ['cr3', null]);
  k4.v.setRun('c3');
  eq('…its run known: stored with it at once', ownRec()?.run ?? null, 'c3');
  k4.v.stop();
  k4.v.dlg.close();
  // Held without its project and closed: only the free copy is left.
  left('h5', 'cr5', 'a1-1');
  const k5 = makeView();
  k5.v.init();
  k5.v.setRun('b2-2');
  k5.v['adoptAny']();
  const held = k5.v.running?.id;
  k5.v.closing();
  document.dispatchEvent(new Event('visibilitychange'));
  eq('#532 held without its project, then closed: only the free copy left', [held, allKeys().filter((k) => k.startsWith(ACTIVE_KEY)).map((k) => k.slice(0, k.lastIndexOf(':')))], ['cr5', [`${ACTIVE_KEY}:free`]]);
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  for (const x of [web, k1, k2, k3, k4, k5]) x.bar.remove();
}
{
  // #532: an ended sprint never comes back – a closing window never writes it back under its own key, a copy
  // with the same id goes when it is taken, and one whose id is in the history is dropped.
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const pe = { id: 'E' };
  let ew = 30;
  const mE = (): Measure => ({ key: sprintKey(pe), title: 'TE-konec', words: ew, eighths: 2, place: 'local:E/TE-konec.aidraft.json' });
  const e1 = makeView(mE);
  e1.v.init();
  e1.v.start({ kind: 'time', minutes: 15 });
  ew = 34;
  e1.report();
  const id = e1.v.running!.id;
  e1.v.closing(); // closed by the app – then hidden, saved and still ticking a moment
  document.dispatchEvent(new Event('visibilitychange'));
  ew = 35;
  e1.report();
  now += 6000;
  e1.v.tick();
  window.dispatchEvent(new Event('pagehide'));
  eq('#532 closed: only the free copy is left (nothing written back under its own key)', [storedIds(), allKeys().filter((k) => k.startsWith(`${ACTIVE_KEY}:free:`)).length], [[id], 1]);
  now += MIN;
  const e2 = makeView(mE);
  e2.v.init();
  e2.report();
  e2.v.togglePause();
  e2.v.stop();
  e2.v.dlg.close();
  eq('…taken by the window with its project and ended: no copy left, one row in the history', [storedIds(), e2.v.records.filter((r) => r.id === id).length], [[], 1]);
  // Two copies with the same id (an older app's close): taking one drops the other.
  const two = (key: string, seen: number) =>
    localStorage.setItem(`${ACTIVE_KEY}:${key}`, JSON.stringify({ id: 'dup1', goal: { kind: 'time', minutes: 15 }, started: now - 10 * MIN, pausedMs: 0, pausedAt: null, seen, words: 4, eighths: 0, base: null, title: 'TE-konec', place: 'local:E/TE-konec.aidraft.json' }));
  two('free:old', now - MIN);
  two('old', now - 5 * MIN);
  const e3 = makeView(mE);
  e3.v.init();
  e3.report();
  eq('#532 two copies with the same id: taking one drops the other', [e3.v.running?.id, storedIds()], ['dup1', ['dup1']]);
  e3.v.stop();
  e3.v.dlg.close();
  // A copy whose id is in the history: ended already – never taken, dropped.
  two('old2', now - 5 * MIN);
  const e4 = makeView(mE);
  e4.v.init();
  e4.report();
  e4.v['adoptAny']();
  eq('#532 a copy of an ended sprint (its id in the history): never taken, dropped', [e4.v.running, storedIds()], [null, []]);
  // Shown again from the back-forward cache after its close: its own again, stored.
  e4.v.start({ kind: 'time', minutes: 15 });
  const id4 = e4.v.running!.id;
  window.dispatchEvent(new Event('pagehide'));
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
  now += 6000;
  e4.v.tick();
  eq('#532 shown again after pagehide: stored under its own key again', [storedIds(), allKeys().includes(`${ACTIVE_KEY}:${e4.v['owner']}`)], [[id4], true]);
  e4.v.stop();
  e4.v.dlg.close();
  for (const x of [e1, e2, e3, e4]) x.bar.remove();
}
{
  // The app: the command with its key in the File menu, the status bar's button, the key handler
  const html = readProjectFile('index.html');
  const main = readProjectFile('src/main.ts');
  eq('status bar: the sprint button with its key (tooltip, aria-keyshortcuts)', /id="st-sprint"[^>]*data-tool="stSprint"[^>]*aria-keyshortcuts="Control\+Shift\+G"[^>]*title="[^"]*Ctrl\+Shift\+G/.test(html), true);
  eq('status bar: the word count right after the pages', /id="st-pages-btn"[\s\S]*?<\/button>\s*<span class="st" data-tool="stWords">/.test(html), true);
  eq('File menu: „Psací sprint…“ with its key', /label: 'Psací sprint…', hint: SPRINT_KEY/.test(main), true);
  eq('Ctrl/⌘+Shift+G opens the dialog (not under a dialog, menu or the hub)', /letter === 'g'[\s\S]{0,300}!c\.hubOpen && !c\.modalOpen\) sprintView\.open\(\)/.test(main), true);
  eq('the refresh reports the numbers of the open project', /sprintView\.report\(sprintNumbers\(blocks, pag, words\)\)/.test(main), true);
  eq('#522: the history\'s „Projekt“ is the project\'s name (as in the status bar), not the title page\'s title', /function sprintNumbers\([\s\S]*?const place = placeKey\(openIds\(\)\);[^\n]*\n  return \{ key: sprintKey\(p\), title: cloud\.copyOwner \? \(cloud\.ownCopy \? 'Sdílený projekt' : 'Projekt kolegy'\) : projectName\(\) \|\| p\.meta\.title,/.test(main), true);
  eq('#584: the sample\'s name is set before it is loaded', /function showSample\(\)[\s\S]*?store\.set\(\{ kind: 'memory' \}[\s\S]*?loadProject\(p\);/.test(main), true);
  eq('#532: the numbers say where the project is kept (the same after a restart)', /function sprintNumbers\([\s\S]*?title: cloud\.copyOwner \? \(cloud\.ownCopy \? 'Sdílený projekt' : 'Projekt kolegy'\) : projectName\(\) \|\| p\.meta\.title, \.\.\.\(place \? \{ place \} : \{\}\), \.\.\.\(writer\.showingSample \? \{ sample: true \} : \{\}\),/.test(main), true);
  eq('#532: a sprint\'s message waits while the app starts and on the start page, shown when it is left', [
    /say: \(t, stay, urgent\) => sprintSay\(t, !!stay, !!urgent\),/.test(main),
    /function sprintSay\(text: string, stay: boolean, urgent = false\) \{\n  if \(sprintStarting \|\| document\.body\.classList\.contains\('hub-open'\)\) sprintPending = \{ text, stay, urgent \};\n  else showNotice\(/.test(main),
    /hidden: \(\) => \{\n    sprintSayPending\(\);/.test(main),
    /\}\)\(\)\.finally\(\(\) => \{\n  endStart\(\);\n  startOver\(\);\n[^\n]*\n  sprintStarting = false;\n  if \(!hub\.visible\) sprintSayPending\(\);\n\}\);/.test(main),
    /document\.body\.classList\.remove\('hub-open'\);\n    this\.host\.hidden\?\.\(\);/.test(readProjectFile('src/hub.ts')),
  ], [true, true, true, true, true]);
  eq('#488: a desktop window closing frees its sprint (after the questions, not left to pagehide)', /new WindowClosing\(\{[\s\S]*?closing: async \(\) => \{\n[^\n]*\n      await backups\.closing\(\)[^\n]*\n[^\n]*\n      sprintView\.closing\(\);\n    \},/.test(main), true);
  eq('a collaborator\'s changes are announced before they are applied (and a version chosen in the conflicts panel)', [/function applyRemoteProject\([^)]*\) \{\n  const pr = state\.project;\n[^\n]*\n  sprintRemote\(\);\n  sameplace\.before\(\);\n  markPlaces\.look\(\);\n  editor\.applyExternal/.test(main), /if \(why\) return why;\n[^\n]*\n  sprintRemote\(\);/.test(main), /function sprintRemote\(\) \{\n  sprintView\.remote\(/.test(main)], [true, true, true]);
  eq('no sprint: the button hidden where no script is written', /\[data-view='research'\]\) \.st-sprint:not\(\.on, \.paused, \.done\)/.test(readStyle('layout.css')), true);
  eq('styles: the hidden word count and the dialog', [/st-words-off \[data-tool='stWords'\]/.test(readStyle('layout.css')), /\.sprint-dialog/.test(readStyle('dialogs.css'))], [true, true]);
}

{
  // The command palette (D-151): the sprint's own actions; „Psací sprint…“ with its key comes from the File menu
  const { registeredCommand } = await import('../src/commands');
  const c = (id: string) => registeredCommand(id)!;
  for (const k of allKeys()) if (k.startsWith(ACTIVE_KEY)) localStorage.removeItem(k);
  const { v } = makeView(); // the app has one: the commands belong to the last one set up
  v.init();
  eq('registered: start 15 / 25 / 45, pause, stop, the word count', ['sprint.start15', 'sprint.start25', 'sprint.start45', 'sprint.pause', 'sprint.stop', 'sprint.liveWords'].map((id) => !!registeredCommand(id)), [true, true, true, true, true, true]);
  eq('no sprint: start offered, pause / stop not', [c('sprint.start25').enabled!(), c('sprint.pause').enabled!(), c('sprint.stop').enabled!()], [true, false, false]);
  c('sprint.start25').run();
  eq('started from the palette', [v.running?.goal, c('sprint.start25').enabled!(), c('sprint.pause').enabled!()], [{ kind: 'time', minutes: 25 }, false, true]);
  c('sprint.pause').run();
  eq('paused from the palette', v.running?.pausedAt !== null, true);
  c('sprint.stop').run();
  eq('stopped from the palette: recorded', [v.running, v.records[0]?.end], [null, 'stopped']);
  v.dlg.close();
  const before = getSetting('statusWords');
  c('sprint.liveWords').run();
  eq('the word count toggled from the palette', getSetting('statusWords') !== before, true);
}

await settle();
// Windows still waiting for a gone window's sprint (#532): their while ends with the test.
for (const x of views) x['stopWaiting']();
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
