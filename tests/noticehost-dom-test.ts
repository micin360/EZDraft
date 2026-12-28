// The message bar over modal dialogs (#320): moved into the topmost open modal dialog and back to its place,
// never lost with a dialog taken out of the page; the app counts its 8 s only while no modal dialog is open,
// and in a dialog shows the message without the actions meant for the app under it.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
const { barPart, NoticeHost } = await import('../src/noticehost');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const app = document.createElement('div');
app.id = 'app-test';
const main = document.createElement('main');
const bar = document.createElement('div');
bar.id = 'bar';
const status = document.createElement('footer');
app.append(main, bar, status);
document.body.append(app);

const log: string[] = [];
const host = new NoticeHost(bar, { modal: (open) => log.push(`modal ${open}`) });
const where = () => (bar.parentElement === app ? `app:${[...app.children].indexOf(bar)}` : (bar.parentElement?.id ?? 'none'));
const dialog = (id: string) => {
  const d = document.createElement('dialog');
  d.id = id;
  const form = document.createElement('form');
  const ok = document.createElement('button');
  ok.textContent = 'Hotovo';
  form.append(ok);
  d.append(form);
  document.body.append(d);
  return d;
};

eq('no dialog: the bar at its place, nothing said', [where(), host.modalOpen, host.dialog, log], ['app:1', false, null, []]);
const a = dialog('dlg-a');
a.showModal();
await settle();
eq('a modal dialog opens: the bar moved into it (after its content), counted as open', [where(), a.lastElementChild === bar, bar.classList.contains('in-dialog'), host.modalOpen, log.splice(0)], ['dlg-a', true, true, true, ['modal true']]);
eq('its own controls stay first (the bar never comes before them)', a.querySelector('button')?.textContent, 'Hotovo');
const b = dialog('dlg-b');
b.showModal();
await settle();
eq('a second one over it: the bar goes to the top one', [where(), log.splice(0)], ['dlg-b', []]);
b.close();
await settle();
eq('the top one closed: back into the one under it (still a modal open)', [where(), host.modalOpen, log.splice(0)], ['dlg-a', true, []]);
a.close();
await settle();
eq('the last one closed: back at its place (between the same neighbours), the countdown may run', [where(), bar.nextElementSibling === status, bar.classList.contains('in-dialog'), host.modalOpen, log.splice(0)], ['app:1', true, false, false, ['modal false']]);

// A dialog taken out of the page while it holds the bar (closed and removed at once, or removed open).
const c = dialog('dlg-c');
c.showModal();
await settle();
eq('a dialog removed while open …', where(), 'dlg-c');
c.remove();
await settle();
eq('… the bar back at its place, never lost with it', [where(), bar.isConnected, host.modalOpen], ['app:1', true, false]);
const e = dialog('dlg-e');
e.showModal();
await settle();
e.close();
e.remove();
await settle();
eq('closed and removed in one go: back at its place', [where(), bar.isConnected], ['app:1', true]);
log.splice(0);

// Two opened in one go: the later one is on top (document order).
const f = dialog('dlg-f');
const g = dialog('dlg-g');
f.showModal();
g.showModal();
await settle();
eq('two opened at once: in the later one', where(), 'dlg-g');
g.close();
f.close();
await settle();
eq('both closed: at its place', where(), 'app:1');

// Its place gone missing meanwhile (the neighbour moved): appended to its parent all the same.
status.remove();
const h = dialog('dlg-h');
h.showModal();
await settle();
h.close();
await settle();
eq('the neighbour gone: still back in its parent', [bar.parentElement === app, bar.isConnected], [true, true]);
app.append(status);

// #491: a dialog holding the bar re-rendered (its content replaced) or removed, and a message shown in the same
// task – before the observer runs. The bar is out of the page then: its parts are found in the bar itself, and
// update() (called before the bar is shown) brings it back at once.
{
  const text = document.createElement('span');
  text.id = 'bar-text';
  const dl = document.createElement('button');
  dl.id = 'bar-dl';
  bar.append(text, dl);
  const r = dialog('dlg-r');
  r.showModal();
  await settle();
  eq('#491 in the dialog', where(), 'dlg-r');
  r.replaceChildren(document.createElement('form'));
  eq('#491 the dialog re-rendered: the bar out of the page, a lookup in the page misses its parts', [bar.isConnected, document.querySelector('#bar-dl')], [false, null]);
  eq('#491 … its parts found in the bar all the same (no error)', [barPart(bar, '#bar-dl') === dl, barPart(bar, '#bar-text') === text], [true, true]);
  host.update();
  eq('#491 … update() brings it back into the open dialog at once', [where(), bar.isConnected, document.querySelector('#bar-dl') === dl, r.lastElementChild === bar], ['dlg-r', true, true, true]);
  r.remove();
  host.update();
  eq('#491 the dialog removed: at its place at once', [where(), bar.isConnected], ['app:1', true]);
  const s2 = dialog('dlg-s');
  s2.showModal();
  await settle();
  s2.close();
  s2.replaceChildren();
  host.update();
  eq('#491 closed and re-rendered in one go: at its place at once', [where(), bar.isConnected], ['app:1', true]);
  await settle();
  eq('#491 the observer afterwards leaves it there', [where(), host.modalOpen], ['app:1', false]);
  let err = '';
  try {
    barPart(bar, '#bar-none');
  } catch (e) {
    err = (e as Error).message;
  }
  eq('#491 a part the bar really doesn’t have is still an error', err, 'Missing element #bar-none');
  text.remove();
  dl.remove();
  s2.remove();
  log.splice(0);
}
host.disconnect();

// The app (main.ts can't be loaded in Node: its wiring read from the source) and the bar's look in a dialog.
{
  const m = readProjectFile('src/main.ts');
  const css = readProjectFile('src/styles/conflicts.css');
  eq('the bar of the app is moved over modal dialogs', /const noticeBar = \$\('#notice'\);[\s\S]*new NoticeHost\(noticeBar, /.test(m), true);
  // #491: the bar's parts are never looked up in the page (out of it while a dialog holding it is re-rendered).
  eq('#491 no part of the bar looked up in the page; found in the bar', [/(\$|querySelector|getElementById)(<[^>]*>)?\(['"]#?notice[-'"]/.test(m.replace("const noticeBar = $('#notice');", '')), /const np = <T extends HTMLElement = HTMLElement>\(sel: string\): T => barPart<T>\(noticeBar, sel\);/.test(m)], [false, true]);
  eq('#491 before a message is shown, the bar is brought where it belongs', /function renderNotice\(n: Notice\) \{\n  clearTimeout\(noticeTimer\);\n[^\n]*\n  noticeHost\.update\(\);\n[\s\S]*?noticeBar\.hidden = false;/.test(m), true);
  eq('#491 a sprint’s messages are of one kind (a newer one replaces the older one)', [/say: \(t, stay, urgent\) => sprintSay\(t, !!stay, !!urgent\)/.test(m) && /function sprintSay\([^)]*\) \{\n[^\n]*\n  else showNotice\(text, 0, 0, undefined, undefined, stay, false, 'sprint', urgent\);/.test(m), /notices\.offer\(\{[^\n]*\.\.\.\(kind \? \{ kind \} : \{\}\), [^\n]*\}\) === 'show'/.test(m)], [true, true]);
  eq('#678 a notice about a shared project’s name: of its kind, taken back when no longer true, also said as one', [
    /say: \(text, kind\) => showNotice\(text, 0, 0, undefined, undefined, true, false, kind\),\n  unsay,\n  saying: \(kind\) => notices\.has\(kind\),/.test(m),
    /function unsay\(kind: string\): boolean \{\n  unannounce\(kind\);\n  const had = notices\.has\(kind\);\n  const shown = notices\.shown\?\.kind === kind;\n  if \(notices\.unsay\(kind, hub\.visible\)\) \{\n    hideNotice\(\);\n    noticeSwapped = performance\.now\(\);\n  \} else if \(shown\) noticeBar\.hidden = true;\n  return had;\n\}/.test(m),
    /function dropNotices\(\) \{\n  cloud\.noticesDropped\(\);\n  notices\.drop\(\);/.test(m),
    /hidden: \(\) => \{\n    sprintSayPending\(\);\n[^\n]*\n[^\n]*\n    void cloud\.projectShown\(\)\.finally\(\(\) => \{\n      if \(!hub\.visible && notices\.uncover\(\)\) hideNotice\(\);\n    \}\);/.test(m),
    /noticeSay\(n\.text, !!n\.urgent, isTitleKind\(n\.kind\) \? n\.kind : undefined\);/.test(m),
    /function updateTitle\(\) \{[\s\S]*?\n  cloud\.titleCheck\(\);[^\n]*\n\}/.test(m),
    /let noticeSwapped = -Infinity;\nnoticeBar\.addEventListener\(\n  'click',\n  \(e\) => \{\n    if \(performance\.now\(\) - noticeSwapped >= TITLE_SEEN_MS\) return;\n    e\.stopPropagation\(\);\n    e\.preventDefault\(\);\n  \},\n  true,\n\);/.test(m),
    /if \(isTitleKind\(kind\) && notices\.shown && !noticeBar\.hidden && \(notices\.shown\.kind === kind \|\| !sticky\(notices\.shown\)\)\) noticeSwapped = performance\.now\(\);/.test(m),
  ], [true, true, true, true, true, true, true, true]);
  eq('the 8 s only while no modal dialog is open; paused when one opens, counted anew when the last closes', [/!sticky\(n\) && !noticeHost\.modalOpen\) noticeTimer = window\.setTimeout\(hideNotice, 8000\)/.test(m), /modal: \(open\) => \(open \? clearTimeout\(noticeTimer\) : noticeCountdown\(\)\)/.test(m)], [true, true]);
  eq('a shown message counts through the same place (no other 8 s timer)', [/function renderNotice[\s\S]*?noticeCountdown\(\);\n\}/.test(m), (m.match(/setTimeout\(hideNotice/g) ?? []).length], [true, 1]);
  eq('its words shown and said in one place (#598), the bar itself no live region', [/function noticeSay\(text: string, urgent = false, kind\?: string\) \{\n  np\('#notice-text'\)\.textContent = text;\n  announce\(text, \{ urgent, \.\.\.\(kind \? \{ kind \} : \{\}\) \}\);\n\}/.test(m), (m.match(/'#notice-text'\)\.textContent =/g) ?? []).length], [true, 1]);
  eq('a message that stays is marked (its close waits for the dialog)', /noticeBar\.classList\.toggle\('keep', sticky\(n\)\)/.test(m), true);
  eq('in a dialog: at the bottom of the window, out of the dialog’s layout (#645); the actions for the app wait; one that stays can’t be closed there', [/\.notice\.in-dialog \{[^}]*position: fixed;\s*inset: auto 0 0;/.test(css) && !/\.notice\.in-dialog \{[^}]*margin:/.test(css), /\.notice\.in-dialog \.btn:not\(#notice-close\),\s*\.notice\.in-dialog\.keep #notice-close \{\s*display: none;/.test(css)], [true, true]);
  const html = readProjectFile('index.html');
  for (const id of ['notice', 'lock-banner', 'trash-banner', 'news-banner']) {
    const tag = html.match(new RegExp(`<div id="${id}"[^>]*>`))![0];
    eq(`#${id}: a named group, not a live region (hidden before its message it is never read, #598)`, [/role="group"/.test(tag), /aria-label="[^"]+"/.test(tag), /aria-live|role="(status|alert)"/.test(tag)], [true, true, false]);
  }
}

// #645: the bar's height told to the styles (a tall dialog ends above it).
{
  const G = globalThis as unknown as { ResizeObserver?: unknown };
  const before = G.ResizeObserver;
  let fire: () => void = () => undefined;
  const seen: unknown[] = [];
  G.ResizeObserver = class {
    constructor(f: () => void) {
      fire = f;
    }
    observe(el: unknown) {
      seen.push(el);
    }
  };
  const h2 = new NoticeHost(bar);
  let height = 62;
  Object.defineProperty(bar, 'offsetHeight', { configurable: true, get: () => height });
  fire();
  // Only on the dialog under it, never on the page: that would restyle all of it (#773).
  const varH = () => [document.documentElement, ...document.querySelectorAll<HTMLElement>('dialog')].map((d) => d.style.getPropertyValue('--notice-h') && `${d.id} ${d.style.getPropertyValue('--notice-h')}`).filter(Boolean);
  const under = () => [...document.querySelectorAll('.under-notice')].map((d) => d.id);
  eq('#645 no dialog under the bar: its height written nowhere', [seen.length === 1 && seen[0] === bar, varH(), under()], [true, [], []]);
  const x = dialog('dlg-x');
  x.showModal();
  await settle();
  eq('#645 shown over a dialog: that one marked', [varH(), under()], [['dlg-x 62px'], ['dlg-x']]);
  const y = dialog('dlg-y');
  y.showModal();
  await settle();
  eq('#645 … a second one over it: only the top one', [varH(), under()], [['dlg-y 62px'], ['dlg-y']]);
  height = 0; // the bar hidden
  fire();
  eq('#645 the bar closed: none marked', [varH(), under()], [[], []]);
  height = 40;
  fire();
  eq('#645 shown again in the open dialog', [varH(), under()], [['dlg-y 40px'], ['dlg-y']]);
  y.close();
  x.close();
  await settle();
  eq('#645 the dialogs closed: none marked', [varH(), under()], [[], []]);
  h2.disconnect();
  G.ResizeObserver = before;
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
