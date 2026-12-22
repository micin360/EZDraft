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

function makeView() {
  const bar = document.createElement('footer');
  const chip = document.createElement('button');
  chip.innerHTML = '<span class="st-sprint-text">Sprint</span>';
  bar.append(chip);
  document.body.append(bar);
  const v = new SprintView(
    {
      // The app's refresh reports the numbers of the open project.
      flush: () => v.report({ key: sprintKey(project), title: 'Film <b>', words, eighths }),
      say: (t, stay) => void (said.push(t), stay && stays.push(t)),
      save: async (name, text) => void saved.push({ name, text }),
      confirm: async () => (asked++, answer),
      now: () => now,
    },
    chip,
    bar,
  );
  return { v, chip, bar };
}
const typed = (v: InstanceType<typeof SprintView>, w: number, e = eighths) => {
  words = w;
  eighths = e;
  v.report({ key: sprintKey(project), title: 'Film <b>', words, eighths });
};
const btn = (v: InstanceType<typeof SprintView>, sel: string) => v.dlg.querySelector<HTMLButtonElement>(sel)!;
const text = (el: Element) => el.textContent ?? '';

localStorage.clear();
const { v, chip, bar } = makeView();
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
  eq('stored on the device at once', JSON.parse(localStorage.getItem(ACTIVE_KEY)!).id, v.running!.id);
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
  eq('the running sprint is gone from the device, the record is there', [localStorage.getItem(ACTIVE_KEY), JSON.parse(localStorage.getItem(HISTORY_KEY)!).length], [null, 1]);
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
  const again = makeView();
  again.v.init();
  eq('after a restart: the same sprint, paused, nothing lost', [again.v.running?.id, again.v.running?.pausedAt !== null, again.v.running?.words], [id, true, 20]);
  eq('said how to go on', said[said.length - 1].startsWith('Psací sprint je pozastavený od zavření aplikace'), true);
  eq('the history survived too', again.v.records.length, 3);
  again.v.togglePause();
  typed(again.v, 5000); // the first numbers after a restart are only the base
  typed(again.v, 5010);
  eq('counting goes on from the new base', again.v.running?.words, 30);
  // The first window follows the second (storage event).
  window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_KEY }));
  eq('another window follows the same sprint', v.running?.words, 30);
  again.v.stop();
  window.dispatchEvent(new StorageEvent('storage', { key: HISTORY_KEY }));
  eq('ended in one window: one record, the other window has it too', [again.v.records.length, v.records.length, v.records[0].id], [4, 4, id]);
  again.v.dlg.close();
  window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_KEY }));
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
  answer = true;
  btn(v, '[data-act="clear"]').click();
  await settle();
  eq('confirmed: the history is empty, removed from the device', [v.records.length, localStorage.getItem(HISTORY_KEY)], [0, null]);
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
  // Two windows: each keeps its own base; one replaced / ended the sprint – the other takes it, one record
  v.start({ kind: 'time', minutes: 45 });
  const w2 = makeView();
  w2.v.init();
  typed(v, words + 4); // this window: base = its own project
  const before = v.running!.base;
  localStorage.setItem(ACTIVE_KEY, JSON.stringify({ ...v.running!, words: 9, base: { key: 'other-window', words: 1, eighths: 0, layout: '' } }));
  window.dispatchEvent(new StorageEvent('storage', { key: ACTIVE_KEY }));
  eq('another window\'s change: its words, this window\'s own base kept', [v.running?.words, v.running?.base], [9, before]);
  typed(v, words + 1);
  eq('…so typing here counts from here', v.running?.words, 10);
  // The other window started another sprint meanwhile (its storage event not here yet): taken, nothing recorded.
  const n = v.records.length;
  const other = { ...v.running!, id: 'other-sprint' };
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(other));
  v.stop();
  eq('ended here while another window replaced it: its sprint taken, no record', [v.running?.id, v.records.length], ['other-sprint', n]);
  // The other window ended it (record stored, active removed) before this one heard: no second record, no second summary.
  w2.v.init();
  w2.v.stop();
  const said0 = said.length;
  localStorage.setItem(ACTIVE_KEY, JSON.stringify(other)); // this window's storage still had it
  localStorage.removeItem(ACTIVE_KEY);
  v.stop();
  eq('ended in another window first: one record, said once', [v.running, v.records.filter((r) => r.id === 'other-sprint').length, said.slice(said0).filter((x) => x.startsWith('Sprint skončil')).length], [null, 1, 0]);
  w2.v.dlg.close();
  v.dlg.close();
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
  eq('the clock is not a live region; the state is', [r.v.dlg.querySelector('.sp-now')!.hasAttribute('aria-live'), live.getAttribute('role'), text(live)], [false, 'status', 'Sprint je pozastavený.']);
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
  // The app: the command with its key in the File menu, the status bar's button, the key handler
  const html = readProjectFile('index.html');
  const main = readProjectFile('src/main.ts');
  eq('status bar: the sprint button with its key (tooltip, aria-keyshortcuts)', /id="st-sprint"[^>]*data-tool="stSprint"[^>]*aria-keyshortcuts="Control\+Shift\+G"[^>]*title="[^"]*Ctrl\+Shift\+G/.test(html), true);
  eq('status bar: the word count right after the pages', /id="st-pages-btn"[\s\S]*?<\/button>\s*<span class="st" data-tool="stWords">/.test(html), true);
  eq('File menu: „Psací sprint…“ with its key', /label: 'Psací sprint…', hint: SPRINT_KEY/.test(main), true);
  eq('Ctrl/⌘+Shift+G opens the dialog (not under a dialog, menu or the hub)', /letter === 'g'[\s\S]{0,300}!c\.hubOpen && !c\.modalOpen\) sprintView\.open\(\)/.test(main), true);
  eq('the refresh reports the numbers of the open project', /sprintView\.report\(sprintNumbers\(blocks, pag, words\)\)/.test(main), true);
  eq('a collaborator\'s changes are announced before they are applied (and a version chosen in the conflicts panel)', [/function applyRemoteProject\([^)]*\) \{\n  const pr = state\.project;\n[^\n]*\n  sprintRemote\(\);\n  editor\.applyExternal/.test(main), /if \(why\) return why;\n[^\n]*\n  sprintRemote\(\);/.test(main), /function sprintRemote\(\) \{\n  sprintView\.remote\(/.test(main)], [true, true, true]);
  eq('no sprint: the button hidden where no script is written', /\[data-view='research'\]\) \.st-sprint:not\(\.on, \.paused, \.done\)/.test(readStyle('layout.css')), true);
  eq('styles: the hidden word count and the dialog', [/st-words-off \[data-tool='stWords'\]/.test(readStyle('layout.css')), /\.sprint-dialog/.test(readStyle('dialogs.css'))], [true, true]);
}

{
  // The command palette (D-151): the sprint's own actions; „Psací sprint…“ with its key comes from the File menu
  const { registeredCommand } = await import('../src/commands');
  const c = (id: string) => registeredCommand(id)!;
  localStorage.removeItem(ACTIVE_KEY);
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
console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
if (fails) process.exitCode = 1;
