// The message bar over modal dialogs (#320): moved into the topmost open modal dialog and back to its place,
// never lost with a dialog taken out of the page; the app counts its 8 s only while no modal dialog is open,
// and in a dialog shows the message without the actions meant for the app under it.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { readProjectFile } from './css-util';
const { NoticeHost } = await import('../src/noticehost');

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
const host = new NoticeHost(bar, { modal: (open) => log.push(`modal ${open}`), moved: (inDialog) => log.push(`moved ${inDialog}`) });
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
eq('a modal dialog opens: the bar moved into it (after its content), counted as open', [where(), a.lastElementChild === bar, bar.classList.contains('in-dialog'), host.modalOpen, log.splice(0)], ['dlg-a', true, true, true, ['moved true', 'modal true']]);
eq('its own controls stay first (the bar never comes before them)', a.querySelector('button')?.textContent, 'Hotovo');
const b = dialog('dlg-b');
b.showModal();
await settle();
eq('a second one over it: the bar goes to the top one', [where(), log.splice(0)], ['dlg-b', ['moved true']]);
b.close();
await settle();
eq('the top one closed: back into the one under it (still a modal open)', [where(), host.modalOpen, log.splice(0)], ['dlg-a', true, ['moved true']]);
a.close();
await settle();
eq('the last one closed: back at its place (between the same neighbours), the countdown may run', [where(), bar.nextElementSibling === status, bar.classList.contains('in-dialog'), host.modalOpen, log.splice(0)], ['app:1', true, false, false, ['moved false', 'modal false']]);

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
host.disconnect();

// The app (main.ts can't be loaded in Node: its wiring read from the source) and the bar's look in a dialog.
{
  const m = readProjectFile('src/main.ts');
  const css = readProjectFile('src/styles/conflicts.css');
  eq('the bar of the app is moved over modal dialogs', /new NoticeHost\(\$\('#notice'\)/.test(m), true);
  eq('the 8 s only while no modal dialog is open; paused when one opens, counted anew when the last closes', [/!sticky\(n\) && !noticeHost\.modalOpen\) noticeTimer = window\.setTimeout\(hideNotice, 8000\)/.test(m), /modal: \(open\) => \(open \? clearTimeout\(noticeTimer\) : noticeCountdown\(\)\)/.test(m)], [true, true]);
  eq('a shown message counts through the same place (no other 8 s timer)', [/function renderNotice[\s\S]*?noticeCountdown\(\);\n\}/.test(m), (m.match(/setTimeout\(hideNotice/g) ?? []).length], [true, 1]);
  eq('moved: said again there (the text set anew)', /moved: \(\) => \{[\s\S]{0,300}\$\('#notice-text'\)\.textContent = '';[\s\S]{0,200}requestAnimationFrame/.test(m), true);
  eq('a message that stays is marked (its close waits for the dialog)', /\$\('#notice'\)\.classList\.toggle\('keep', sticky\(n\)\)/.test(m), true);
  eq('in a dialog: kept in view at its bottom; the actions for the app wait; one that stays can’t be closed there', [/\.notice\.in-dialog \{[^}]*position: sticky;[^}]*bottom:/.test(css), /\.notice\.in-dialog \.btn:not\(#notice-close\),\s*\.notice\.in-dialog\.keep #notice-close \{\s*display: none;/.test(css)], [true, true]);
  const html = readProjectFile('index.html');
  eq('the bar is a live region (read out where it is)', /id="notice"[^>]*role="status"[^>]*aria-live="polite"/.test(html), true);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
