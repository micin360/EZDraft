// The start of a window (#602, D-214): the cover until it is decided what is opened, the desktop window shown once
// – with content, or for a question asked meanwhile –, the limit of a start that hangs, the theme told to the app;
// and that index.html, the tokens, the native part and main.ts agree on it.
import { settle, win } from './dom-setup';
import { FakeLockHub } from './fakes/locks';
import { between, declMap, readProjectFile, readStyle, resolve, rules } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const calls: string[] = [];
/** What the page looked like when the window was asked for. */
const coveredAt: boolean[] = [];
const covered = () => !!document.getElementById('start-cover');
/** How long a native dialog waits for its answer. */
let answerAfter = 0;
const invoke = async (cmd: string) => {
  if (cmd === 'window_ready') coveredAt.push(covered());
  calls.push(cmd);
  if (cmd.startsWith('plugin:dialog') && answerAfter) await tick(answerAfter);
  return cmd.startsWith('plugin:dialog') ? 'Ok' : null;
};
for (const o of [globalThis, win] as unknown as Record<string, unknown>[]) o.__TAURI_INTERNALS__ = { invoke, transformCallback: () => 0 };

const { askFirst, beginStart, decided, endStart, inTurn, SAFETY_MS, showWindow, START_QUESTION, starting, startOver } = await import('../src/startcover');
const { ask, notify } = await import('../src/fileio');
const { chooseAction, promptText } = await import('../src/promptdialog');
const { tellTheme } = await import('../src/windows');
const { initTheme } = await import('../src/theme');
const { setSetting } = await import('../src/settings');
const { whatsNewAtStart } = await import('../src/whatsnewview');
const { announce, SAY_DELAY, startAnnouncer } = await import('../src/announce');

const fresh = () => {
  document.body.innerHTML = '<div id="start-cover" aria-hidden="true"></div><div id="app"></div>';
  calls.length = 0;
  coveredAt.length = 0;
};
let late = 0;
const begin = (desktop: boolean, limit = 60_000) => beginStart({ desktop, limit, late: () => void late++, invoke: invoke as never });

// ---- before any start nothing is asked (dialogs of a running app)
await notify('x');
eq('no start: a message shows no window', calls.filter((c) => c === 'window_ready'), []);

// ---- the usual start
fresh();
begin(true);
eq('covered, the cover held by the script', [starting(), covered(), document.getElementById('start-cover')?.hasAttribute('data-live')], [true, true, true]);
await tick(10);
eq('the window waits for the decision', calls, []);
decided();
endStart();
await settle();
eq('decided: uncovered, then the window shown', [starting(), covered(), calls, coveredAt], [false, false, ['window_ready'], [false]]);
endStart();
await showWindow();
eq('shown once', calls, ['window_ready']);
eq('in time: nothing late', late, 0);

// ---- a question during the start: the window first, the page still covered
fresh();
begin(true);
await ask('Otevřít?');
eq('a native question: the window before it, still covered', [calls[0], calls.length, covered(), starting()], ['window_ready', 2, true, true]);
await notify('Zpráva');
decided();
endStart();
await settle();
eq('… and never again', calls.filter((c) => c === 'window_ready').length, 1);
fresh();
begin(true);
const choice = chooseAction('Co s tím?', '…', [{ value: 'a', label: 'A' }]);
await settle();
eq('the app\'s own question: the window shown, still covered', [calls, covered()], [['window_ready'], true]);
document.querySelector('dialog')?.close();
await choice;
decided();
endStart();

// ---- „Co je nového“ waits for the end of the start
fresh();
begin(false);
setSetting('whatsNewSeen', '0.0.1');
whatsNewAtStart(10, 200);
await tick(80);
eq('„Co je nového“ never over the cover', document.querySelectorAll('dialog.whatsnew-dialog').length, 0);
decided();
endStart();
for (let i = 0; i < 100 && !document.querySelector('dialog.whatsnew-dialog'); i++) await tick(10);
eq('… shown after the start', document.querySelectorAll('dialog.whatsnew-dialog').length, 1);

// ---- the browser: the same cover, no window
fresh();
begin(false);
decided();
endStart();
await settle();
eq('browser: uncovered, no command', [covered(), calls], [false, []]);

// ---- decided in time: the limit does nothing any more
fresh();
begin(true, 30);
decided();
endStart();
await tick(120);
late = 0;
begin(true, 30);
decided();
await tick(120);
eq('the limit after the decision (a file still opening): only uncovered', [late, starting()], [0, false]);
begin(true);
endStart();
eq('a start that failed undecided: as a late one', late, 1);
begin(true, 30);
endStart();
await tick(120);
eq('… once', late, 2);
late = 0;
fresh();
begin(true);
const name = promptText('Název', 'Název', '', 'OK');
await settle();
eq('a text asked for: the window shown', calls, ['window_ready']);
document.querySelector('dialog')?.close();
await name;
decided();
endStart();

// ---- a start that hangs
fresh();
begin(true, 20);
await tick(120);
eq('the limit: the late start told, uncovered, shown', [late, covered(), starting(), calls], [1, false, false, ['window_ready']]);
fresh();
beginStart({ desktop: true, limit: 60_000, late: () => undefined, invoke: (async () => Promise.reject(new Error('old app'))) as never });
endStart();
await settle();
eq('a failed command never stops the start', covered(), false);

// ---- a message for screen readers waits for the window (a hidden one is not read)
{
  const heard = () => [...document.querySelectorAll('.sr-say [data-say] > *')].map((x) => x.textContent);
  const wait = () => tick(SAY_DELAY * 2 + 60);
  // (Shown by the app itself only where that is tested – never because the machine is slow.)
  const start = (desktop: boolean, safety = 60_000) => {
    fresh();
    startAnnouncer();
    beginStart({ desktop, limit: 60_000, late: () => undefined, invoke: invoke as never, safety });
  };
  start(true);
  announce('Program minule spadl.');
  await wait();
  announce('Druhá.');
  await wait();
  eq('the window hidden: nothing said', [heard(), calls], [[], []]);
  decided();
  endStart();
  await wait();
  eq('… both once it is shown, each once', heard(), ['Program minule spadl.', 'Druhá.']);
  announce('Po startu.');
  await wait();
  eq('… and then as usual', heard().at(-1), 'Po startu.');
  start(true);
  announce('Před otázkou.');
  await wait();
  await showWindow();
  await wait();
  eq('shown for a question: said, the page still covered', [heard(), covered()], [['Před otázkou.'], true]);
  decided();
  endStart();
  start(true, SAY_DELAY * 6);
  announce('Dlouhý start.');
  await tick(SAY_DELAY * 2);
  const early = heard();
  await tick(SAY_DELAY * 10);
  eq('a long start, the window shown by the app itself: said then', [early, heard(), starting(), calls], [[], ['Dlouhý start.'], true, []]);
  decided();
  endStart();
  await settle(); // (the window of this start shown before the next one begins)
  fresh();
  startAnnouncer();
  beginStart({ desktop: true, limit: 60_000, late: () => undefined, invoke: (async () => Promise.reject(new Error('old app'))) as never });
  announce('Starší aplikace.');
  endStart();
  await wait();
  eq('the command failed: said all the same', heard(), ['Starší aplikace.']);
  start(false);
  announce('V prohlížeči.');
  await wait();
  eq('the browser: never held', [heard(), starting()], [['V prohlížeči.'], true]);
  decided();
  endStart();
  const rust = /const SAFETY: Duration = Duration::from_millis\((\d+)\)/.exec(readProjectFile('src-tauri/src/reveal.rs'));
  eq('the app shows the window by then', Number(rust?.[1]), SAFETY_MS);
}

// ---- windows starting together ask one after another (#629)
{
  const hub = new FakeLockHub();
  const cover = () => {
    fresh();
    document.getElementById('start-cover')!.innerHTML = '<div><span>Otevírám…</span></div>';
  };
  const text = () => document.querySelector('#start-cover span')?.textContent;
  const told: unknown[] = [];
  /** What the cover said each time the window was asked for. */
  const saidAt: unknown[] = [];
  const inv = (async (cmd: string, args?: unknown) => {
    saidAt.push(text());
    calls.push(cmd);
    told.push(args);
  }) as never;
  const go = (limit = 60_000, locks: ReturnType<FakeLockHub['client']> | null = hub.client('me')) => beginStart({ desktop: true, limit, safety: 60_000, late: () => void late++, invoke: inv, locks });
  /** Another window's question; answered by the returned function. */
  const other = () => {
    let answer!: () => void;
    void hub.client('other').request(START_QUESTION, {}, () => new Promise<void>((r) => (answer = r)));
    return () => answer();
  };
  late = 0;
  cover();
  let answer = other();
  go(40);
  const q = ask('Otevřít?');
  await tick(150);
  eq('another window asks: this one waits, says so, stays covered and hidden, its start is not late', [calls, text(), starting(), late], [[], 'Čeká se na odpověď v jiném okně…', true, 0]);
  // The answer takes longer than the limit (as on a slow machine): what the cover said is read as the window is shown.
  answerAfter = 120;
  answer();
  await q;
  answerAfter = 0;
  await settle();
  eq('… its turn: what it opens said again before it is shown, then asked', [calls[0], saidAt[0], calls[1]?.startsWith('plugin:dialog')], ['window_ready', 'Otevírám…', true]);
  eq('… then the focus given back, the next window may ask', [calls.at(-1), told.at(-1), hub.holder(START_QUESTION)], ['window_ready', { answered: true }, undefined]);
  eq('… and the limit holds again, from its turn on', [late, covered()], [1, false]);

  cover();
  answer = other();
  go();
  // The whole question of access is one turn, the dialogs in it don't wait for themselves.
  const two = inTurn(async () => [await ask('Jedna?'), (await notify('Dvě'), 2)]);
  await settle();
  answer();
  eq('a question of more dialogs: one turn', (await two).length, 2);
  await settle();
  // One question at a time, whatever was asked before.
  answer = other();
  await settle();
  const seen: string[] = [];
  const again = inTurn(async () => void seen.push('asked'));
  const third = inTurn(async () => void seen.push('third'));
  await settle();
  eq('the next question waits for another window again', [seen, text()], [[], 'Čeká se na odpověď v jiném okně…']);
  answer();
  await Promise.all([again, third]);
  await settle();
  eq('… then both, the cover says what it did', [seen, text()], [['asked', 'third'], 'Otevírám…']);
  // One that came beside it: the turn ends with the last of them, each has its answer at once.
  const real = document.hasFocus;
  document.hasFocus = () => false;
  let close!: () => void;
  let close2!: () => void;
  const first = inTurn(() => new Promise<string>((r) => (close = () => r('první'))));
  await settle();
  const second = inTurn(() => new Promise<string>((r) => (close2 = () => r('druhá'))));
  const before = told.length;
  close();
  const one = await first;
  await settle();
  eq('two side by side: the first answered, the turn goes on, the focus stays', [one, hub.holder(START_QUESTION), told.length - before], ['první', 'me', 0]);
  close2();
  eq('… until the second one is', await second, 'druhá');
  await settle();
  eq('… then it is free, the focus given back once', [hub.holder(START_QUESTION), told.length - before], [undefined, 1]);
  document.hasFocus = real;
  // The user is in this window already: the focus stays.
  await showWindow();
  const hasFocus = document.hasFocus;
  document.hasFocus = () => true;
  const count = told.length;
  await inTurn(async () => 1);
  document.hasFocus = () => false;
  const stays = told.length - count;
  await inTurn(async () => 1);
  document.hasFocus = hasFocus;
  eq('the focus given back only by a window that didn’t have it before', [stays, told.length - count], [0, 1]);
  const failed = await inTurn(() => Promise.reject(new Error('dialog'))).catch((e: Error) => e.message);
  eq('a failed one is thrown, the next one goes on', [failed, await inTurn(async () => 'dál')], ['dialog', 'dál']);
  decided();
  endStart();
  startOver();
  answer = other();
  eq('after the start: at once', await inTurn(async () => 'hned'), 'hned');
  await settle();
  answer();
  await settle();

  // Another project opened while waiting: it goes on, asked or not (that is for `still` of the access).
  cover();
  answer = other();
  go();
  const left = inTurn(async () => 'dál');
  await settle();
  startOver(true);
  eq('the start left: nothing waits any more', [await left, hub.holder(START_QUESTION)], ['dál', 'other']);
  answer();
  await settle();
  decided();
  endStart();

  // A window the user opened: at once – and the others wait for it when they can.
  cover();
  answer = other();
  go();
  askFirst();
  const mine: unknown[] = [];
  await inTurn(async () => void mine.push(text(), hub.holder(START_QUESTION)));
  answer();
  await settle();
  await inTurn(async () => void mine.push(text(), hub.holder(START_QUESTION)));
  eq('a window the user opened: asked at once, the others wait for it', mine, ['Otevírám…', 'other', 'Otevírám…', 'me']);
  decided();
  endStart();
  startOver();
  await settle();

  let n = 0;
  cover();
  go(60_000, { ...hub.client('me'), request: () => Promise.reject(new Error('refused')) });
  await inTurn(async () => ++n);
  go(60_000, null);
  await inTurn(async () => ++n);
  eq('locks refused, or none: asked, once', n, 2);
  decided();
  endStart();
  startOver();
}

// ---- the theme told to the app
{
  const told: unknown[] = [];
  const inv = (async (cmd: string, args: unknown) => void told.push([cmd, args])) as never;
  await tellTheme(false, 'dark', inv);
  await tellTheme(true, 'dark', inv);
  eq('the theme: only the desktop app', told, [['theme_set', { theme: 'dark' }]]);
  await tellTheme(true, 'dark', (async () => Promise.reject(new Error('x'))) as never);
  const prefs: string[] = [];
  initTheme((p) => prefs.push(p));
  setSetting('theme', 'dark');
  setSetting('theme', 'system');
  eq('told at the start and at every change', prefs, ['system', 'dark', 'system']);
}

// ---- the colours are one: tokens, index.html, the native window
{
  const tokens = readStyle('tokens.css');
  const light = declMap(rules(tokens).find((r) => r.path.length === 1 && r.path[0] === ':root')!.body);
  const darkBody = rules(between(tokens, 'DARK-BEGIN (explicit)', 'DARK-END (explicit)')).find((r) => r.path[0] === ":root[data-theme='dark']")!.body;
  const dark = new Map([...light, ...declMap(darkBody)]);
  const [l, d] = [light, dark].map((t) => ['--bg-app', '--text-2'].map((k) => resolve(t, k).toLowerCase()));
  const html = readProjectFile('index.html');
  const style = /<style>([\s\S]*?)<\/style>/.exec(html)?.[1] ?? '';
  const pairs = [...style.matchAll(/background: (#\w+); color: (#\w+);/g)].map((m) => [m[1], m[2]]);
  eq('index.html: light, dark by the system, light / dark chosen', pairs, [l, d, l, d]);
  eq('index.html: the cover comes before the app, not read out', html.indexOf('<div id="start-cover" aria-hidden="true">') > 0 && html.indexOf('id="start-cover" aria-hidden') < html.indexOf('<div id="app">'), true);
  eq('index.html: a script that never came is said after 10 s, the cover stays', [/\.slow \{[^}]*animation-delay: 10s/.test(style), /visibility: hidden/.test(style), html.includes('<span class="slow">')], [true, false, true]);
  const rs = readProjectFile('src-tauri/src/reveal.rs');
  const rust = (name: string) => `#${[...(new RegExp(`const ${name}: Color = Color\\(([^)]*)\\)`).exec(rs)?.[1] ?? '').matchAll(/0x(\w\w)/g)].map((m) => m[1]).slice(0, 3).join('')}`;
  eq('the native window has the page\'s colours', [rust('LIGHT'), rust('DARK')], [l[0], d[0]]);
}

// ---- the wiring (main.ts and the native start can't run here)
{
  const main = readProjectFile('src/main.ts');
  const start = main.slice(main.indexOf('beginStart({'));
  const at = (s: string) => start.indexOf(s);
  eq('main.ts: covered before the restore, uncovered after the Projects page is there', at('beginStart({') === 0 && at('opener.restoreLast(') > 0 && at('opener.restoreLast(') < at('hub.show(end.focus)') && at('hub.show(end.focus)') < at('decided();') && at('decided();') < at('if (end.uncover) endStart();'), true);
  eq('main.ts: a project opened during the start is uncovered, never under the Projects page of a late start', /function afterOpen\(\) \{\n  hub\.hide\(\);\n  showView\(state\.view\);\n[^\n]*\n  decided\(\);\n  endStart\(\);/.test(main.replace(/\r/g, '')), true);
  eq('main.ts: whatever happens, uncovered at the end', /\.finally\(\(\) => \{\n\s*endStart\(\);/.test(start.replace(/\r/g, '')), true);
  const m = main.replace(/\r/g, '');
  eq('main.ts (#683): „Pokračovat v psaní“ never cancels the project being opened; shown once it is open, before the cloud', [/continueCurrent: \(\) => \{\n[^\n]*\n\s*if \(opener\.continueStart\(\)\) return;\n/.test(m), /startChanged: \(\) => hub\.startChanged\(\),/.test(m), /opening: \(\) => opener\.starting,/.test(m), at('if (restored === true && go && hub.visible) hub.goOn();') > at('restoredNote = {') && at('hub.goOn();') < at('await cloud.init();')], [true, true, true, true]);
  const lib = readProjectFile('src-tauri/src/lib.rs').replace(/\r/g, '');
  const windows = readProjectFile('src-tauri/src/windows.rs').replace(/\r/g, '');
  eq('lib.rs: the windows start hidden', /reveal::hide_at_first\(context\.config_mut\(\)\);\n\s*builder\n\s*\.build\(context\)/.test(lib), true);
  eq('lib.rs, windows.rs: every window is prepared once it has its place', [/fit_to_work_area\(&win\);\n\s*reveal::prepare\(&win, false\);/.test(lib), /place_window\(&win, near\);\n[^\n]*\n\s*crate::reveal::prepare\(&win, behind\);/.test(windows)], [true, true]);
  eq('lib.rs: the kept theme read at the start, focus and system theme followed; main.ts tells the theme', [/ThemePref>\(\)\.load\(/.test(lib), /on_window_event\(reveal::on_event\)/.test(lib), /initTheme\(\(pref\) => void tellTheme\(isTauri\(\), pref\)\);/.test(main)], [true, true, true]);
  eq('windows.rs: a window shown for a link never takes the focus again', /force\(w\.label\(\)\);\n\s*let _ = w\.unminimize\(\);/.test(windows), true);
  const perms = JSON.parse(readProjectFile('src-tauri/capabilities/default.json')).permissions as unknown[];
  eq('the page may only say it is ready and its theme – not show, hide or focus windows', [perms.includes('allow-window-ready'), perms.includes('allow-theme-set'), perms.filter((p) => /window:allow-(show|hide|set-focus|set-background)/.test(String(p)))], [true, true, []]);
  const foot = rules(readStyle('settings.css')).find((r) => r.path[0] === '.set-foot .btn');
  eq('Nastavení: „Hotovo“ on one line', [declMap(foot?.body ?? '').get('white-space'), declMap(foot?.body ?? '').get('flex')], ['nowrap', 'none']);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
