// The table read in a DOM (#336, D-163) with a fake speechSynthesis: plays from the caret with the
// highlight, the narrator and the characters' voices, goes on by itself (also past an edit or a deleted
// element), stops at the scene's end when asked, pause / resume (from the interrupted piece, stale events
// ignored), previous / next, Esc stops, a voice error and a voice that never starts stop with a message,
// no Czech voice / no voices / online voices only say why (never silence), the voices dialog stores a
// hand choice per project on the device (the project gets its id first; read-only without one: until
// closed), the commands with their keys, the wiring in the app. Modules after the DOM (never reordered).
import { settle } from './dom-setup';
import { readProjectFile, readStyle } from './css-util';
const proto = (globalThis as unknown as { HTMLDialogElement: { prototype: HTMLDialogElement } }).HTMLDialogElement.prototype;
if (typeof proto.showModal !== 'function') proto.showModal = function (this: HTMLDialogElement) { this.setAttribute('open', ''); };
const { TableReadView, TABLE_READ_KEY, forgetVoicesAt, CANCEL_SETTLE_MS } = await import('../src/tablereadview');
const { getSetting } = await import('../src/settings');
const { registeredCommand } = await import('../src/commands');
import type { Block } from '../src/types';
import type { UtteranceLike, SpeechApi } from '../src/tablereadview';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

// ---- a fake speech engine
type Voice = { voiceURI: string; name: string; lang: string; localService: boolean; default: boolean };
const V = (name: string, lang: string, localService = true, def = false): Voice => ({ voiceURI: `uri:${name}`, name, lang, localService, default: def });
class FakeUtterance implements UtteranceLike {
  lang = '';
  voice: SpeechSynthesisVoice | null = null;
  pitch = 1;
  rate = 1;
  onstart: UtteranceLike['onstart'] = null;
  onend: UtteranceLike['onend'] = null;
  onerror: UtteranceLike['onerror'] = null;
  constructor(public text: string) {}
}
let voices: Voice[] = [];
let queue: FakeUtterance[] = [];
let spoken: FakeUtterance[] = [];
let cancels = 0;
const changed: (() => void)[] = [];
const synth = {
  speak(u: UtteranceLike) {
    queue.push(u as FakeUtterance);
    spoken.push(u as FakeUtterance);
  },
  cancel() {
    cancels++;
    const q = queue;
    queue = [];
    // As the browsers do: the cancelled utterance ends with an „interrupted“ error.
    for (const u of q) u.onerror?.(Object.assign(new Event('error'), { error: 'interrupted' }));
  },
  getVoices: () => voices as never,
  addEventListener: (_t: 'voiceschanged', fn: () => void) => void changed.push(fn),
};
// No wait after a cancel here (settleMs 0): the wait itself is tested at the end (#524).
const speech = (over: Partial<SpeechApi> = {}): SpeechApi => ({ synth, utter: (t) => new FakeUtterance(t), ua: 'Mozilla/5.0 (Windows NT 10.0) Edg/159.0.0.0', touchPoints: 0, settleMs: 0, ...over });
/** The engine says the piece now speaking (start + end). */
function finish() {
  const u = queue.shift();
  u?.onstart?.(new Event('start'));
  u?.onend?.(new Event('end'));
}
const last = () => spoken[spoken.length - 1];

// ---- the script on screen
const B = (id: string, type: Block['type'], text: string): Block => ({ id, type, text });
// Two sentences too long to be one piece (CHUNK_MAX): read one by one.
const S1 = `Dobré ráno, ${'opravdu '.repeat(17)}krásné.`;
const S2 = `Jak ses ${'vážně '.repeat(22)}vyspala?`;
let blocks: Block[] = [];
const page = document.createElement('div');
document.body.append(page);
function draw() {
  page.replaceChildren(
    ...blocks.map((b) => {
      const e = document.createElement('div');
      e.className = 'el';
      e.dataset.id = b.id;
      e.dataset.type = b.type;
      e.textContent = b.text;
      return e;
    }),
  );
}
const script = () => [
  B('s1', 'scene', 'INT. KUCHYNĚ – DEN'),
  B('a1', 'action', 'Petr vaří kávu.'),
  B('c1', 'character', 'PETR'),
  B('d1', 'dialogue', `${S1} ${S2}`),
  B('c2', 'character', 'JANA'),
  B('p2', 'parenthetical', '(zívá)'),
  B('d2', 'dialogue', 'Ahoj.'),
  B('s2', 'scene', 'EXT. ULICE – NOC'),
  B('a2', 'action', 'Prší.'),
];
let caret: number | null = 1;
let pid: string | null = null;
let writable = true;
let onScreen = true;
const said: string[] = [];
let made = 0;
const host = {
  blocks: () => blocks,
  caretIndex: () => caret,
  blockEl: (id: string) => page.querySelector<HTMLElement>(`.el[data-id="${id}"]`),
  projectKey: () => pid,
  ensureProjectKey: () => {
    if (pid || !writable) return pid;
    made++;
    return (pid = 'pid-test-1');
  },
  writable: () => writable,
  say: (m: string) => void said.push(m),
  scriptOnScreen: () => onScreen,
};
const reset = () => {
  queue = [];
  spoken = [];
  cancels = 0;
  said.length = 0;
  blocks = script();
  draw();
  caret = 1;
};
const lit = () => [...page.querySelectorAll('.tr-now')].map((e) => (e as HTMLElement).dataset.id);

const jakub = V('Microsoft Jakub', 'cs-CZ', true, true);
const zuzana = V('Zuzana', 'cs-CZ');
const david = V('David', 'en-US');
const google = V('Google čeština', 'cs-CZ', false);
voices = [jakub, zuzana, google];
localStorage.removeItem('aidraft.tableread');

const view = new TableReadView(host, speech({ startTimeoutMs: 200 }));
reset();

// ---- play from the caret
await view.play();
eq('reads from the caret: the action, by the narrator (the default Czech voice, its own pitch)', [last()?.text, last()?.voice?.name, last()?.pitch, last()?.lang], ['Petr vaří kávu.', 'Microsoft Jakub', 1, 'cs-CZ']);
eq('the read element is highlighted', lit(), ['a1']);
eq('the player is shown with „Pozastavit“ and its key', [view.bar.hidden, view.bar.querySelector('[data-act="toggle"]')?.getAttribute('title'), document.body.classList.contains('table-reading')], [false, `Pozastavit (${TABLE_READ_KEY})`, true]);
eq('who reads is told', view.bar.querySelector('.tr-now-text')?.textContent, 'Vypravěč · Microsoft Jakub');
eq('never an online voice', spoken.some((u) => u.voice?.name === 'Google čeština'), false);
finish();
eq('then the dialogue, sentence by sentence, by the character (not the narrator\'s voice and pitch)', [last()?.text, `${last()?.voice?.name}@${last()?.pitch}` !== 'Microsoft Jakub@1'], [S1, true]);
eq('the highlight moved', lit(), ['d1']);
finish();
eq('the next sentence of the same element', [last()?.text, lit()], [S2, ['d1']]);

// ---- pause / resume
const cBefore = cancels;
view.pause();
eq('pause: the voice stopped, the button says „Pokračovat“, no message for our own stop', [cancels - cBefore, view.playing, view.active, view.bar.querySelector('[data-act="toggle"]')?.textContent, said], [1, false, true, '▶', []]);
const before = spoken.length;
view.resume();
eq('resume: the interrupted sentence again', [spoken.length - before, last()?.text, view.playing], [1, S2, true]);

// ---- edits while reading: the next element is deleted
blocks = blocks.filter((b) => b.id !== 'c2' && b.id !== 'd2');
draw();
view.repaint();
eq('repaint: the highlight back on a drawn-anew element', lit(), ['d1']);
finish();
eq('a deleted element is skipped: the next scene heading', [last()?.text, lit()], ['EXT. ULICE – NOC', ['s2']]);
finish();
finish();
eq('the end of the script: stopped, said', [view.active, view.bar.hidden, lit(), said.at(-1)], [false, true, [], 'Čtená zkouška došla na konec scénáře.']);

// ---- previous / next, Esc
reset();
caret = 0;
await view.play();
eq('from a scene heading: the heading by the narrator', last()?.text, 'INT. KUCHYNĚ – DEN');
view.step(1);
eq('next element', [last()?.text, lit()], ['Petr vaří kávu.', ['a1']]);
view.step(-1);
eq('previous element', [last()?.text, lit()], ['INT. KUCHYNĚ – DEN', ['s1']]);
view.pause();
const n = spoken.length;
view.step(1);
eq('next while paused: moves, stays paused, says nothing', [spoken.length - n, lit(), view.playing], [0, ['a1'], false]);
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
eq('Esc stops', [view.active, view.bar.hidden, lit()], [false, true, []]);

// ---- a second press while the voices load starts one reading; someone else cancelling stops it
reset();
const a1 = view.play();
const a2 = view.play();
await Promise.all([a1, a2]);
eq('two presses at once: one reading', spoken.length, 1);
queue[0]?.onerror?.(Object.assign(new Event('error'), { error: 'interrupted' }));
eq('cancelled by the system / another app: stopped, said', [view.active, /přerušil systém/.test(said.at(-1) ?? '')], [false, true]);
// The script leaves the screen (another workspace): stopped at the next refresh, not at the element's end.
reset();
await view.play();
onScreen = false;
view.repaint();
eq('script off screen at the refresh: stopped now', [view.active, lit()], [false, []]);
onScreen = true;
// „Vyzkoušet“ while paused, then resume: the sample ends first.
reset();
await view.play();
view.pause();
view.openVoices();
view.dlg.querySelector<HTMLElement>('tr[data-who=""] [data-act="try"]')!.click();
const c0 = cancels;
view.resume();
eq('resume after a sample: the sample cancelled first', [cancels > c0, last()?.text], [true, 'Petr vaří kávu.']);
view.dlg.close();
view.stop();

// ---- the next element after the read one was deleted: the one now at its place (none skipped)
reset();
caret = 3; // PETR's dialogue
await view.play();
blocks = blocks.filter((b) => b.id !== 'd1');
draw();
view.step(1);
eq('next after a deleted element: the one at its place', last()?.text, 'Ahoj.');
view.stop();
// The read element deleted, the next one right after it readable: that one (not the one after it).
reset();
caret = 6;
await view.play();
blocks = blocks.filter((b) => b.id !== 'd2');
draw();
view.step(1);
eq('next after a deleted element: the one right at its place', last()?.text, 'EXT. ULICE – NOC');
// An older utterance ending late after a skip (some engines fire onend on cancel): never skips another.
const old = spoken[spoken.length - 2];
const sk = spoken.length;
old?.onend?.(new Event('end'));
eq('a stale end after a skip: nothing skipped', [spoken.length - sk, lit()], [0, ['s2']]);
view.stop();
// Edited during the pause: resume reads the text there now; deleted: goes on after it.
reset();
caret = 6;
await view.play();
view.pause();
blocks = blocks.map((b) => (b.id === 'd2' ? { ...b, text: 'Nazdar.' } : b));
view.resume();
eq('resume after an edit: the new text', last()?.text, 'Nazdar.');
view.pause();
blocks = blocks.filter((b) => b.id !== 'd2');
draw();
view.resume();
eq('resume after a deletion: on after it', [last()?.text, lit()], ['EXT. ULICE – NOC', ['s2']]);
view.stop();
// An utterance ending late after our own pause (some engines fire onend on cancel): never goes on.
reset();
await view.play();
const late = queue[0];
view.pause();
const sp = spoken.length;
late?.onend?.(new Event('end'));
eq('a stale end after pause: nothing more spoken, still paused', [spoken.length - sp, view.active, view.playing], [0, true, false]);
view.stop();
// Stopped while the voices still load: the reading never begins.
reset();
voices = [];
const st = view.play();
await settle(10);
view.stop();
voices = [jakub, zuzana, google];
changed.forEach((f) => f());
await st;
eq('stopped while starting: never begins', [view.active, spoken.length], [false, 0]);
// Esc over an open dialog leaves reading on; reading never makes the project's id.
reset();
const madeBefore = made;
await view.play();
eq('reading makes no project id', made - madeBefore, 0);
view.openVoices();
document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
eq('Esc with a dialog open: reading goes on', view.active, true);
// „Vyzkoušet“ while playing pauses the reading first.
view.dlg.querySelector<HTMLElement>('tr[data-who="PETR"] [data-act="try"]')!.click();
eq('„Vyzkoušet“ while playing: reading paused, the sample said', [view.playing, view.active, last()?.text], [false, true, 'PETR. Takhle zní můj hlas.']);
view.dlg.close();
view.stop();

// ---- the scene's end, the options
reset();
const prefs = getSetting('tableRead');
const { setSetting } = await import('../src/settings');
setSetting('tableRead', { ...prefs, next: false, parens: true });
caret = 4;
await view.play();
eq('parenthetical on: read by the narrator', [last()?.text, last()?.voice?.name], ['(zívá)', 'Microsoft Jakub']);
finish();
eq('JANA gets her own voice (the narrator\'s at another pitch – the pool is used round)', [last()?.text, last()?.voice?.name !== undefined, last()?.pitch !== 1 || last()?.voice?.name !== 'Microsoft Jakub'], ['Ahoj.', true, true]);
finish();
eq('„Pokračovat další scénou“ off: stops at the scene\'s end', [view.active, said.at(-1)], [false, 'Čtená zkouška došla na konec scény.']);
setSetting('tableRead', { ...prefs, next: true, parens: false });

// ---- a voice error, a voice that never starts
reset();
await view.play();
queue.shift()?.onerror?.(Object.assign(new Event('error'), { error: 'synthesis-failed' }));
eq('a voice error: stopped, said', [view.active, /chybu \(synthesis-failed\)/.test(said.at(-1) ?? '')], [false, true]);
reset();
await view.play();
await settle(80);
eq('a voice that never starts: stopped after the time, said', [view.active, /neodpovídá/.test(said.at(-1) ?? '')], [false, true]);
reset();
await view.play();
queue[0]?.onstart?.(new Event('start'));
await settle(80);
eq('a voice that started is not stopped by the time', view.active, true);
view.stop();
// The device voices went away mid-reading (only an online one left): never the browser's default voice.
reset();
await view.play();
voices = [google];
const k = spoken.length;
finish();
eq('voices gone: stopped, nothing spoken without a device voice, said', [view.active, spoken.length - k, spoken.every((u) => !!u.voice && u.voice.localService !== false), /není k dispozici/.test(said.at(-1) ?? '')], [false, 0, true, true]);
voices = [jakub, zuzana, google];

// ---- no Czech voice, no voices, only online voices, no Web Speech API
reset();
voices = [david, google];
await view.play();
eq('no Czech voice: reads with the device voice and says where to add a Czech one (once)', [last()?.voice?.name, /není český hlas.*„David“.*Windows/.test(said[0] ?? ''), (view.bar.querySelector('.tr-warn') as HTMLElement).hidden], ['David', true, false]);
view.stop();
await view.play();
eq('told only once per session (the bar keeps it)', said.filter((s) => /není český hlas/.test(s)).length, 1);
view.stop();
reset();
voices = [google];
await view.play();
eq('online voices only: nothing spoken, says why', [spoken.length, view.active, /jen online hlasy/.test(said.at(-1) ?? '')], [0, false, true]);
reset();
voices = [];
const pending = view.play();
await settle(10);
changed.forEach((f) => f()); // the voices came – still none
await pending;
eq('no voices: nothing spoken, says why (never silence)', [spoken.length, view.active, /nejsou žádné hlasy/.test(said.at(-1) ?? '')], [0, false, true]);
const none = new TableReadView(host, null);
await none.play();
eq('no Web Speech API: says why', /nemá předčítání textu/.test(said.at(-1) ?? ''), true);
none.bar.remove();
none.dlg.remove();
voices = [jakub, zuzana, google];
// The commands belong to the last view set up: the main one again.
let main = new TableReadView(host, speech({ startTimeoutMs: 200 }));
view.bar.remove();
view.dlg.remove();

// ---- the voices dialog
reset();
main.openVoices();
await settle(10);
const rows = () => [...main.dlg.querySelectorAll<HTMLElement>('tbody tr')].map((r) => r.querySelector('th')?.textContent);
eq('dialog: the narrator and the characters in order of their first cue', rows(), ['Vypravěč', 'PETR', 'JANA']);
const jana = main.dlg.querySelector<HTMLElement>('tr[data-who="JANA"]')!;
let vSel = jana.querySelector<HTMLSelectElement>('select[name="voice"]')!;
eq('voices offered: automatic + the device voices only', [...vSel.options].map((o) => o.textContent), ['Automaticky – Microsoft Jakub', 'Microsoft Jakub (cs-CZ)', 'Zuzana (cs-CZ)']);
eq('checkboxes: the defaults', ['heads', 'parens', 'trans', 'next'].map((k) => main.dlg.querySelector<HTMLInputElement>(`input[name="${k}"]`)!.checked), [true, false, false, true]);
eq('writable project: no read-only note', main.dlg.querySelector<HTMLElement>('.tr-ro')!.hidden, true);
vSel.value = '';
vSel.dispatchEvent(new Event('change', { bubbles: true }));
eq('„Automaticky“ chosen: no id made', [made, pid], [0, null]);
vSel = main.dlg.querySelector<HTMLSelectElement>('tr[data-who="JANA"] select[name="voice"]')!; // the table is drawn anew
vSel.value = 'uri:Zuzana';
vSel.dispatchEvent(new Event('change', { bubbles: true }));
eq('a hand choice: the project gets its id first, the choice is stored on the device per project', [made, pid, getSetting('tableRead').projects['pid-test-1']?.chars.JANA?.voiceURI], [1, 'pid-test-1', 'uri:Zuzana']);
eq('stored in localStorage (survives a restart)', JSON.parse(localStorage.getItem('aidraft.tableread') ?? '{}').projects?.['pid-test-1']?.chars?.JANA?.voiceURI, 'uri:Zuzana');
main.dlg.querySelector<HTMLElement>('tr[data-who="JANA"] [data-act="try"]')!.click();
eq('„Vyzkoušet“ says a sample with the chosen voice', [last()?.text, last()?.voice?.name], ['JANA. Takhle zní můj hlas.', 'Zuzana']);
main.dlg.close();
const tBefore = getSetting('tableRead').projects['pid-test-1']?.t ?? 0;
await settle(5);
caret = 6;
await main.play();
eq('reading uses the hand choice', [last()?.text, last()?.voice?.name], ['Ahoj.', 'Zuzana']);
eq('reading marks the project as used now (the newest kept)', (getSetting('tableRead').projects['pid-test-1']?.t ?? 0) > tBefore, true);
main.stop();
const box = main.dlg.querySelector<HTMLInputElement>('input[name="trans"]')!;
main.openVoices();
box.checked = true;
box.dispatchEvent(new Event('change', { bubbles: true }));
eq('an option is stored', getSetting('tableRead').trans, true);
box.checked = false;
box.dispatchEvent(new Event('change', { bubbles: true }));
main.dlg.querySelector<HTMLElement>('[data-act="reset"]')!.click();
{
  const e = getSetting('tableRead').projects['pid-test-1'];
  eq('„Obnovit automatické“: the project\'s choices gone, its automatic voices kept', [e?.narrator, e?.chars, Object.keys(e?.auto ?? {}).sort()], [undefined, {}, ['JANA', 'PETR']]);
}
main.dlg.close();

// A read-only project without an id: the choice holds until the project is closed.
pid = null;
writable = false;
made = 0;
main.openVoices();
eq('read-only without an id: the note says so', main.dlg.querySelector<HTMLElement>('.tr-ro')!.hidden, false);
const pSel = main.dlg.querySelector<HTMLSelectElement>('tr[data-who="PETR"] select[name="pitch"]')!;
pSel.value = '0.7';
pSel.dispatchEvent(new Event('change', { bubbles: true }));
main.dlg.close();
eq('no id made, nothing stored', [made, Object.keys(getSetting('tableRead').projects).filter((k) => k !== 'pid-test-1')], [0, []]);
caret = 3;
await main.play();
eq('the choice holds now', last()?.pitch, 0.7);
main.projectChanged();
eq('another project: reading stopped', main.active, false);
await main.play();
eq('…and the choice forgotten', last()?.pitch !== 0.7, true);
main.stop();
writable = true;

// ---- the script leaves the screen: reading stops at the next element
reset();
await main.play();
onScreen = false;
finish();
eq('script off screen: stopped', main.active, false);
onScreen = true;

// ---- commands
const c = (id: string) => registeredCommand(id)!;
eq('commands registered', ['tableread.toggle', 'tableread.stop', 'tableread.next', 'tableread.prev', 'tableread.voices'].map((id) => !!registeredCommand(id)), [true, true, true, true, true]);
eq('play has its key; stop has Esc', [c('tableread.toggle').keys, c('tableread.stop').keys, c('tableread.toggle').when?.script], [TABLE_READ_KEY, 'Esc', true]);
eq('idle: stop / next / prev not offered', [c('tableread.stop').enabled!(), c('tableread.next').enabled!()], [false, false]);
c('tableread.toggle').run();
for (let i = 0; i < 10; i++) await Promise.resolve(); // play() awaits the voices (there already)
queue[0]?.onstart?.(new Event('start')); // the voice started (else the test limit stops it)
eq('the palette starts reading', [main.active, c('tableread.stop').enabled!(), said.at(-1) ?? ''], [true, true, '']);
c('tableread.stop').run();
eq('and stops it', main.active, false);

// ---- the player's place: the status bar, right after the sprint
{
  const sb = document.createElement('footer');
  sb.id = 'statusbar-test';
  sb.innerHTML = '<span class="st">Stran</span><button id="st-sprint" class="st st-sprint">Sprint</button><span class="st">Scén</span>';
  document.body.append(sb);
  const placed = new TableReadView(host, speech({ startTimeoutMs: 200 }), sb);
  eq('in the status bar right after the sprint', [placed.bar.parentElement === sb, placed.bar.previousElementSibling?.id], [true, 'st-sprint']);
  placed.bar.remove();
  placed.dlg.remove();
  sb.remove();
  // The last view set up owns the commands: the main one again.
  main = new TableReadView(host, speech({ startTimeoutMs: 200 }));
}

// ---- the project's id changes under the open project: the hand-chosen voices go over
{
  main.projectChanged();
  pid = 'pid-before-1';
  writable = true;
  main.repaint(); // the refresh sees the key
  main.openVoices();
  const sel = main.dlg.querySelector<HTMLSelectElement>('tr[data-who="PETR"] select[name="pitch"]')!;
  sel.value = '0.7';
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  main.dlg.close();
  pid = 'pid-after-11'; // a colleague's change / a restored version
  main.repaint();
  eq('a changed id: the voices went over to the new key', getSetting('tableRead').projects['pid-after-11']?.chars.PETR?.pitch, 0.7);
  // A read-only project without an id: its choices go over when it gets a key.
  main.projectChanged();
  pid = null;
  writable = false;
  main.openVoices();
  const sel2 = main.dlg.querySelector<HTMLSelectElement>('tr[data-who="JANA"] select[name="pitch"]')!;
  sel2.value = '1.35';
  sel2.dispatchEvent(new Event('change', { bubbles: true }));
  main.dlg.close();
  pid = 'pid-shared-1';
  main.repaint();
  eq('the choices of a project without a key go over when it gets one', getSetting('tableRead').projects['pid-shared-1']?.chars.JANA?.pitch, 1.35);
  writable = true;
  pid = null;
  main.projectChanged();
}

// ---- automatic voices once given stay with the character (on this device), also after reopening
{
  const autoOf = (k: string) => getSetting('tableRead').projects[k]?.auto ?? {};
  const voiceOf = (name: string) => {
    main.openVoices();
    const row = main.dlg.querySelector<HTMLElement>(`tr[data-who="${name}"]`);
    const v = row ? [row.querySelector<HTMLSelectElement>('select[name="voice"]')!.selectedOptions[0]?.textContent, row.querySelector<HTMLSelectElement>('select[name="pitch"]')!.selectedOptions[0]?.textContent] : null;
    main.dlg.close();
    return v;
  };
  const cast = ['ADAM', 'BETA', 'CYRIL', 'DORA', 'EMIL', 'FILIP', 'GABI', 'HUGO', 'IVA', 'JAN', 'KAREL', 'LEA', 'MIRA', 'NORA', 'OTA', 'PAVLA', 'RITA'];
  const scr = (names: string[]) => names.flatMap((n, i) => [B(`c${i}${n}`, 'character', n), B(`d${i}${n}`, 'dialogue', 'Ano.')]);
  // A project with an id: the voices go to its entry; one read only, never written to the project.
  main.projectChanged();
  localStorage.removeItem('aidraft.tableread');
  voices = [jakub, zuzana];
  pid = 'pid-auto-1';
  writable = true;
  made = 0;
  blocks = scr(cast);
  draw();
  const before = Object.fromEntries(cast.map((n) => [n, voiceOf(n)]));
  eq('the automatic voices stored on the device (no id made)', [made, Object.keys(autoOf('pid-auto-1')).sort()], [0, [...cast].sort()]);
  // The characters change (a new first one, one gone), then the project is opened again.
  main.projectChanged();
  blocks = scr(['AAA', 'ZORA', ...cast.slice(1)]);
  draw();
  main.repaint();
  const after = Object.fromEntries(cast.slice(1).map((n) => [n, voiceOf(n)]));
  eq('reopened with other characters: each keeps its voice and pitch', after, Object.fromEntries(cast.slice(1).map((n) => [n, before[n]])));
  // Without the stored voices the same reopening gives some of them another voice (the test means something).
  const stored = localStorage.getItem('aidraft.tableread')!;
  localStorage.removeItem('aidraft.tableread');
  window.dispatchEvent(new StorageEvent('storage', { key: 'aidraft.tableread' }));
  main.projectChanged();
  const fresh = Object.fromEntries(cast.slice(1).map((n) => [n, voiceOf(n)]));
  eq('(control: computed anew, a character would sound otherwise)', JSON.stringify(fresh) !== JSON.stringify(after), true);
  localStorage.setItem('aidraft.tableread', stored);
  window.dispatchEvent(new StorageEvent('storage', { key: 'aidraft.tableread' }));
  // A project without an id: kept by its place; the id made later takes them over.
  main.projectChanged();
  pid = null;
  const place = 'local:C:/scenare/test-auto.aidraft';
  (host as { location?: () => string | null }).location = () => place;
  blocks = scr(cast.slice(0, 5));
  draw();
  const noId = Object.fromEntries(cast.slice(0, 5).map((n) => [n, voiceOf(n)]));
  const locKeys = Object.keys(getSetting('tableRead').projects).filter((k) => k.startsWith('loc:'));
  eq('without an id: kept by the place, the place in the entry', locKeys.map((k) => getSetting('tableRead').projects[k].l), [place]);
  main.projectChanged();
  blocks = scr(['ALFA', ...cast.slice(0, 5)]);
  draw();
  eq('…and reopened there: the same voices', Object.fromEntries(cast.slice(0, 5).map((n) => [n, voiceOf(n)])), noId);
  pid = 'pid-auto-2';
  main.repaint();
  voiceOf('ADAM');
  eq('the id made: the voices go over to it, the place entry gone', [Object.keys(autoOf('pid-auto-2')).length >= 5, Object.keys(getSetting('tableRead').projects).some((k) => k.startsWith('loc:'))], [true, false]);
  eq('…the same voices under the id', Object.fromEntries(cast.slice(0, 5).map((n) => [n, voiceOf(n)])), noId);
  // The app deletes the project at its place: its voices go too.
  forgetVoicesAt(place);
  eq('deleted by the app: its automatic voices gone too', getSetting('tableRead').projects['pid-auto-2'], undefined);
  // The id was made in another session: the place's entry is still there and gives the voices.
  main.projectChanged();
  localStorage.setItem('aidraft.tableread', stored);
  window.dispatchEvent(new StorageEvent('storage', { key: 'aidraft.tableread' }));
  pid = null;
  // More characters than voice pairs: computed anew, some would sound otherwise (as the control above).
  blocks = scr(cast);
  draw();
  const atPlace = Object.fromEntries(cast.map((n) => [n, voiceOf(n)]));
  main.projectChanged();
  pid = 'pid-auto-3';
  blocks = scr(['AAA', 'ALFA', 'BRAVO', ...cast.slice(1)]);
  draw();
  const later = cast.slice(1);
  eq('opened later with an id: the voices kept by its place', Object.fromEntries(later.map((n) => [n, voiceOf(n)])), Object.fromEntries(later.map((n) => [n, atPlace[n]])));
  // Nothing new: nothing written (the dialog and reading draw it again and again).
  const setItem = localStorage.setItem.bind(localStorage);
  let writes = 0;
  localStorage.setItem = (k: string, v: string) => {
    if (k === 'aidraft.tableread') writes++;
    setItem(k, v);
  };
  voiceOf('BETA');
  voiceOf('BETA');
  eq('a steady state: the dialog writes nothing', writes, 0);
  caret = 0;
  await main.play();
  finish();
  finish();
  main.stop();
  eq('…reading writes only its „used now“ mark (once, not per element)', writes, 1);
  writes = 0;
  // Another language of the script for a while: nothing stored changes, back again = the same voices.
  (host as { lang?: () => string }).lang = () => 'en';
  voices = [jakub, zuzana, david];
  main.repaint();
  voiceOf('BETA');
  eq('another language: a stand-in voice now, nothing written', [voiceOf('BETA')?.[0]?.includes('David'), writes], [true, 0]);
  delete (host as { lang?: () => string }).lang;
  voices = [jakub, zuzana];
  eq('…the language back: the same voices', Object.fromEntries(later.map((n) => [n, voiceOf(n)])), Object.fromEntries(later.map((n) => [n, atPlace[n]])));
  localStorage.setItem = setItem;
  // A read-only session's hand choice goes over to a key that has only automatic voices.
  main.projectChanged();
  pid = null;
  writable = false;
  main.openVoices();
  const ro = main.dlg.querySelector<HTMLSelectElement>('tr[data-who="BETA"] select[name="pitch"]')!;
  ro.value = '1.35';
  ro.dispatchEvent(new Event('change', { bubbles: true }));
  main.dlg.close();
  pid = 'pid-auto-3';
  main.repaint();
  const e3 = getSetting('tableRead').projects['pid-auto-3'];
  eq('a read-only choice goes over to a key with only automatic voices (they stay)', [e3?.chars.BETA?.pitch, Object.keys(e3?.auto ?? {}).length >= 5], [1.35, true]);
  writable = true;
  delete (host as { location?: () => string | null }).location;
  pid = null;
  main.projectChanged();
  voices = [jakub, zuzana, google];
}

// ---- #524: never a speak right after our own cancel (Chromium / WebView2 may start it without a sound)
{
  const SETTLE = 60;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  type Ev = { op: 'speak' | 'cancel'; t: number; text?: string };
  const evs: Ev[] = [];
  let q: FakeUtterance[] = [];
  let waiting = false; // an utterance waits in the engine while none is spoken (`pending` without `speaking`)
  const s2 = {
    // As the browsers: what is spoken or waits tells `speaking` / `pending`.
    get speaking() {
      return q.length > 0;
    },
    get pending() {
      return q.length > 1 || waiting;
    },
    speak(u: UtteranceLike) {
      q.push(u as FakeUtterance);
      evs.push({ op: 'speak', t: Date.now(), text: u.text });
    },
    cancel() {
      evs.push({ op: 'cancel', t: Date.now() });
      const was = q;
      q = [];
      for (const u of was) u.onerror?.(Object.assign(new Event('error'), { error: 'interrupted' }));
    },
    getVoices: () => voices as never,
  };
  const ops = () => evs.map((e) => e.op);
  /** The gap between the last cancel and the speak after it (ms); null = no such pair. */
  const gap = () => {
    const i = evs.map((e) => e.op).lastIndexOf('speak');
    const c = evs.slice(0, i).map((e) => e.op).lastIndexOf('cancel');
    return i < 0 || c < 0 ? null : evs[i].t - evs[c].t;
  };
  blocks = script();
  draw();
  caret = 1;
  said.length = 0;
  const v = new TableReadView(host, { synth: s2, utter: (t) => new FakeUtterance(t), ua: 'Mozilla/5.0 (Windows NT 10.0) Edg/159.0.0.0', touchPoints: 0, startTimeoutMs: 5000, settleMs: SETTLE });
  eq('the real wait is a few hundred ms (enough for the engine, short for the user)', CANCEL_SETTLE_MS >= 200 && CANCEL_SETTLE_MS <= 500, true);

  await v.play();
  eq('play with nothing spoken: no cancel, the piece at once', [ops(), evs[0]?.text], [['speak'], 'Petr vaří kávu.']);

  v.pause();
  eq('pause: the voice cancelled', ops(), ['speak', 'cancel']);
  v.resume();
  eq('resume right after: no second cancel, the piece not yet sent (the cancel settles)', [ops(), v.playing], [['speak', 'cancel'], true]);
  await sleep(SETTLE + 30);
  eq('…then the piece again, a full wait after the cancel', [ops(), evs.at(-1)?.text, (gap() ?? 0) >= SETTLE - 2], [['speak', 'cancel', 'speak'], 'Petr vaří kávu.', true]);

  v.pause();
  await sleep(SETTLE + 30);
  const n = evs.length;
  v.resume();
  eq('resume long after the pause: at once, no cancel', [ops().slice(n), evs.at(-1)?.text], [['speak'], 'Petr vaří kávu.']);

  v.step(1);
  eq('next while playing: cancelled, the next element waits', ops().slice(n), ['speak', 'cancel']);
  await sleep(SETTLE + 30);
  eq('…and is then said once', [ops().slice(n), evs.at(-1)?.text, (gap() ?? 0) >= SETTLE - 2], [['speak', 'cancel', 'speak'], S1, true]);

  // Two skips in a row while the first next element waits: only the last one is said.
  const w = evs.length;
  v.step(1);
  v.step(1);
  await sleep(SETTLE + 30);
  eq('two quick skips: one element said, the second', [evs.slice(w).filter((e) => e.op === 'speak').map((e) => e.text)], [['EXT. ULICE – NOC']]);
  v.step(-1);
  await sleep(SETTLE + 30);

  // Paused again before the waiting piece went out: it never goes out.
  v.step(1);
  v.pause();
  const m = evs.length;
  await sleep(SETTLE + 30);
  eq('paused while a piece waits: nothing said, still paused', [evs.length - m, v.playing, v.active], [0, false, true]);

  // Something still waiting in the engine (`pending`, nothing spoken): resume cancels it first.
  await sleep(SETTLE + 30);
  waiting = true;
  const p = evs.length;
  v.resume();
  waiting = false;
  eq('resume with an utterance pending in the engine: cancelled first', ops().slice(p), ['cancel']);
  await sleep(SETTLE + 30);

  // „Vyzkoušet“ while playing: the reading pauses (a cancel), the sample waits for it to settle.
  v.openVoices();
  const k = evs.length;
  v.dlg.querySelector<HTMLElement>('tr[data-who=""] [data-act="try"]')!.click();
  eq('„Vyzkoušet“ while playing: paused, the sample not right after the cancel', [v.playing, ops().slice(k)], [false, ['cancel']]);
  await sleep(SETTLE + 30);
  eq('…the sample then said (#524 point 2)', [ops().slice(k), /Takhle zní hlas/.test(evs.at(-1)?.text ?? ''), (gap() ?? 0) >= SETTLE - 2], [['cancel', 'speak'], true, true]);
  // A sample waiting while the reading goes on again: the sample is dropped, the reading speaks.
  v.pause();
  v.dlg.querySelector<HTMLElement>('tr[data-who=""] [data-act="try"]')!.click();
  v.resume();
  const j = evs.length;
  await sleep(SETTLE + 30);
  eq('resume while a sample waits: only the reading said', [evs.slice(j).filter((e) => e.op === 'speak').map((e) => /Takhle/.test(e.text ?? '')), v.playing], [[false], true]);
  v.dlg.close();
  v.stop();
  eq('no message along the way', said, []);
}

// ---- the app's wiring
{
  const src = readProjectFile('src/main.ts');
  eq('Ctrl/⌘+Shift+Space toggles where the script is on screen, not under a dialog or the hub', /e\.shiftKey && e\.code === 'Space'[\s\S]{0,400}!c\.hubOpen && !c\.modalOpen && scriptOnScreen\([^)]*\)\)\) tableRead\.toggle\(\)/.test(src), true);
  eq('menu: „Čtená zkouška“ with the key', /label: 'Čtená zkouška'[\s\S]{0,400}hint: TABLE_READ_KEY/.test(src), true);
  eq('a project opened: reading stops', /tableRead\.projectChanged\(\);\n  editor\.load\(p\.blocks[,)]/.test(src), true);
  eq('the refresh puts the highlight back', /tableRead\.repaint\(\)/.test(src), true);
  // #487: the Bible (and every other workspace without the script) stopped nothing – only the Board's refresh did.
  eq('every workspace switch checks the script is still on screen (reading stops on leaving it), after the view changed', /function showView\(v: View\) \{(?:(?!\n\}\n)[\s\S])*\n  state\.view = v;\n(?:(?!\n\}\n)[\s\S])*\n  \/\/ Čtená zkouška stops[^\n]*\n  tableRead\.repaint\(\);\n/.test(src), true);
  // The dialog is titlepageview.ts since #344 (D-168): a step of only its fields over a copy of the metadata (titlepage-test checks pid stays).
  eq('the title page dialog changes only its own fields (meta.pid stays)', /applyMetaStep\(state\.project, s, 'redo'\)/.test(src) && /const meta: Meta = \{ \.\.\.p\.meta \};/.test(readProjectFile('src/titlepage.ts')), true);
  eq('the voices of the script\'s language (#303)', /lang: \(\) => scriptLang\(state\.project\),/.test(src), true);
  eq('the player in the status bar; the project\'s place known', /location: \(\) => locKeyOf\(store\.loc\),\n\}, undefined, \$\('#statusbar'\)\);/.test(src), true);
  eq('a project moved to the Drive trash: its voices on the device forgotten', /const loc = locKeyOf\(\{ kind: 'drive', fileId: f\.id, folderId: null \}\)!;\n  const done = await trashProject\([\s\S]*?\n  \}\);\n[^\n]*\n  if \(done\) forgetVoicesAt\(loc\);/.test(src), true);
  const css2 = readStyle('tableread.css');
  eq('the player is never a floating layer (no fixed / absolute position)', /\.tr-bar \{[^}]*position:/.test(css2), false);
  const css = readStyle('tableread.css');
  // #524 point 3: the voices come a moment after the dialog opens – its columns (and the „Vyzkoušet“ buttons) stay put.
  eq('the voices table has fixed columns in a wide enough window (by its content in a narrow one)', /@media \(min-width: 681px\) \{\s*\.tr-table \{\s*table-layout: fixed;\s*\}[^@]*\.tr-table thead th:last-child \{\s*width: \d[^@]*\.tr-table select \{\s*width: 100%/.test(css), true);
  eq('styles: the highlight with paper tokens only, the bar not printed', [/\.el\.tr-now \{[^}]*var\(--paper-reading-bg\)/.test(css), /var\(--(bg-|text-|accent)[^)]*\)/.test(css.split('.tr-bar {')[0]), /@media print \{\s*\.tr-bar \{\s*display: none/.test(css)], [true, false, true]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
