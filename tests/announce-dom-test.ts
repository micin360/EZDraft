// What the app says to screen readers (#598, D-211): two regions that are in the page all the time (and in every
// open modal dialog), each message once – also the same one again, right after a dialog or a menu closed, and
// with a dialog open; work not saved is urgent. No message bar is a live region that appears with its text.
// The WebView's own menu (desktop) only in text. Modules are imported after the DOM is installed.
import { settle } from './dom-setup';
import { readdirSync } from 'node:fs';
import { readProjectFile } from './css-util';
const { announce, LiveLine, SAY_DELAY, SAY_REPEAT, showNote, startAnnouncer } = await import('../src/announce');
const { blockNativeMenu, hasTextMenu } = await import('../src/nativemenu');
const { Board } = await import('../src/board');
const { showContextMenu } = await import('../src/contextmenu');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const said = () => wait(SAY_DELAY * 2 + 60);

startAnnouncer();
const regions = (host: Element) => {
  const box = [...host.children].find((c) => c.classList.contains('sr-say'));
  return box ? ([...box.children] as HTMLElement[]) : [];
};
const lines = (r: Element | undefined) => [...(r?.children ?? [])].map((x) => x.textContent);
const [polite, assertive] = regions(document.body);

// ---- the regions: there before any message, never hidden, never replaced
eq('both regions in the page from the start, empty', [regions(document.body).map((r) => [r.getAttribute('aria-live'), r.getAttribute('role'), r.childElementCount]), !!polite.closest('[hidden], [aria-hidden]')], [
  [['polite', 'log', 0], ['assertive', 'log', 0]],
  false,
]);
announce('Uloženo.');
eq('not in the same moment (the focus settles first)', lines(polite), []);
await said();
eq('a message: once, politely', [lines(polite), lines(assertive)], [['Uloženo.'], []]);
await wait(SAY_REPEAT + 50);
const before = polite.childElementCount;
announce('Uloženo.');
announce('Uloženo.');
await said();
eq('the same words again: read again (a new node), told twice at once only one; the region the same element', [polite.childElementCount - before, regions(document.body)[0] === polite], [1, true]);
announce('Neuloženo A.', { urgent: true });
announce('Druhá.');
announce('Neuloženo B.', { urgent: true });
await said();
eq('urgent ones at once and together, the others politely', [lines(assertive), lines(polite).at(-1)], [['Neuloženo A. Neuloženo B.'], 'Druhá.']);
announce('  ');
await said();
eq('nothing to say: nothing', lines(polite).at(-1), 'Druhá.');

// ---- a modal dialog: its own regions, the message there and only there
{
  const dlg = document.createElement('dialog');
  dlg.innerHTML = '<form><button>Hotovo</button></form>';
  document.body.append(dlg);
  eq('a closed dialog has no regions', regions(dlg).length, 0);
  dlg.showModal();
  await settle();
  eq('it opens: its own pair, empty, there before any message', regions(dlg).map((r) => [r.getAttribute('aria-live'), r.childElementCount]), [['polite', 0], ['assertive', 0]]);
  const own = regions(dlg)[0];
  announce('V dialogu.');
  await said();
  eq('said in the dialog, not in the page under it (inert)', [lines(own), lines(polite).includes('V dialogu.')], [['V dialogu.'], false]);
  // Its content drawn anew takes the regions away: made again, and the message still said, once.
  dlg.replaceChildren(document.createElement('p'));
  announce('Po překreslení.');
  await said();
  await said();
  eq('the dialog re-rendered: new regions, the message in them once', lines(regions(dlg)[0]), ['Po překreslení.']);
  announce('Po zavření.');
  dlg.close();
  await said();
  eq('the dialog closed right after the message: said in the page, once', [lines(polite).filter((t) => t === 'Po zavření.').length, lines(regions(dlg)[0]).includes('Po zavření.')], [1, false]);
  dlg.remove();
}

// ---- right after a menu closed (its item says it)
{
  const b = document.createElement('button');
  b.textContent = 'Něco ▾';
  document.body.append(b);
  b.focus();
  showContextMenu(0, 0, [{ label: 'Udělat', action: () => announce('Uděláno.') }], { opener: b });
  document.querySelector<HTMLElement>('.ctx-item')!.click();
  eq('the item chosen: the focus back on the button, nothing said yet', [document.activeElement === b, lines(polite).includes('Uděláno.')], [true, false]);
  await said();
  eq('… then the message, once', lines(polite).filter((t) => t === 'Uděláno.').length, 1);
  b.remove();
}

// ---- a visible note
{
  const p = document.createElement('p');
  p.hidden = true;
  document.body.append(p);
  const count = (t: string) => lines(polite).filter((x) => x === t).length;
  showNote(p, 'Zpráva.');
  showNote(p, 'Zpráva.');
  await said();
  eq('a note shown and drawn again with the same words: once', [p.hidden, p.textContent, count('Zpráva.')], [false, 'Zpráva.', 1]);
  await wait(SAY_REPEAT);
  showNote(p, 'Zpráva.');
  await said();
  eq('… also much later', count('Zpráva.'), 1);
  showNote(p, null);
  showNote(p, 'Zpráva.');
  await said();
  eq('hidden and shown again: said again', [count('Zpráva.'), p.hidden], [2, false]);
  p.remove();
}

// ---- the line of the Beat Board and the canvas
{
  const l = new LiveLine('bb-sr');
  document.body.append(l.el);
  l.textContent = 'Kartička: 2–6 min';
  eq('a live line: a polite region, set at once', [l.el.getAttribute('aria-live'), l.el.textContent], ['polite', 'Kartička: 2–6 min']);
  l.textContent = 'Kartička: 2–6 min';
  const emptied = l.el.textContent;
  await said();
  eq('the same words again: emptied, then set (else nothing changes and nothing is read)', [emptied, l.el.textContent, l.textContent], ['', 'Kartička: 2–6 min', 'Kartička: 2–6 min']);
  l.textContent = '';
  await said();
  eq('emptied: stays empty', [l.el.textContent, l.textContent], ['', '']);
  l.el.remove();
}

// ---- a bar of the app: Nástěnka
{
  const host = document.createElement('div');
  document.body.append(host);
  const board = new Board(host, new Proxy({}, { get: () => () => undefined }) as never);
  const bar = host.querySelector<HTMLElement>('.board-notice')!;
  eq('the bar of the Nástěnka: no live region of its own', [bar.getAttribute('role'), bar.getAttribute('aria-live')], ['group', null]);
  board.lineNotice('Linka smazána.');
  await said();
  eq('… shown and said once', [bar.hidden, lines(polite).filter((t) => t === 'Linka smazána.').length], [false, 1]);
  host.remove();
}

// ---- no message in the app is a live region hidden until its text comes
{
  const src = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`);
  // An element that is a live region by itself is made without its text and never hidden: „role … status“ on one
  // that `hidden` is set on is what #598 was about.
  const hiddenLive: string[] = [];
  for (const f of [...src('src'), ...src('src/cloud'), ...src('src/spell')].filter((f) => f !== 'src/announce.ts')) {
    const s = readProjectFile(f);
    for (const x of s.matchAll(/([\w.]+)\.setAttribute\('(?:role', '(?:status|alert)|aria-live)'/g)) if (s.includes(`${x[1]}.hidden = `)) hiddenLive.push(`${f} ${x[1]}`);
    for (const x of s.matchAll(/<[^>]*(?:aria-live|role="(?:status|alert)")[^>]*>/g)) if (/\shidden/.test(x[0])) hiddenLive.push(`${f} ${x[0]}`);
  }
  eq('no live region in the code that is shown and hidden', hiddenLive, []);
  const css = ['cloud', 'findbar', 'research', 'palette', 'conflicts'].map((n) => readProjectFile(`src/styles/${n}.css`)).join('\n');
  eq('empty status lines stay in the accessibility tree', ['acc-error', 'find-status', 'zt-status', 'pal-status', 'cf-dev-msg'].map((c) => /display: none/.test(css.match(new RegExp(`\\.${c}:empty \\{[^}]*\\}`))?.[0] ?? 'display: none')), [false, false, false, false, false]);
  eq('index.html: no live region that starts hidden', [...readProjectFile('index.html').matchAll(/<[^>]*(?:aria-live|role="(?:status|alert|log)")[^>]*>/g)].map((m) => m[0]).filter((t) => /\shidden/.test(t)), []);
  const m = readProjectFile('src/main.ts');
  eq('the app: the announcer started, the native menu off in the desktop app only', [/^startAnnouncer\(\);$/m.test(m), /^if \(isTauri\(\)\) blockNativeMenu\(\);$/m.test(m)], [true, true]);
}

// ---- the WebView's own menu
{
  const box = document.createElement('div');
  box.innerHTML = '<p id="p">text</p><input id="t"><input id="c" type="checkbox"><textarea id="a"></textarea><input id="d" disabled><div id="e" contenteditable="true"><span id="s">scéna</span><i id="n" contenteditable="false">x</i></div><button id="b">OK</button>';
  document.body.append(box);
  const at = (id: string) => box.querySelector(`#${id}`)!;
  eq('text to write in: a field, the script and what is in it', ['t', 'a', 'e', 's'].map((i) => hasTextMenu(at(i))), [true, true, true, true]);
  eq('nowhere else', [...['p', 'c', 'd', 'n', 'b'].map((i) => hasTextMenu(at(i))), hasTextMenu(document), hasTextMenu(null)], [false, false, false, false, false, false, false]);
  const open = (id: string, shiftKey = false) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, shiftKey });
    at(id).dispatchEvent(e);
    return !e.defaultPrevented;
  };
  eq('off (the web): the browser\'s menu everywhere', [open('p'), open('s')], [true, true]);
  blockNativeMenu();
  eq('on: never outside text, also with Shift', [open('p'), open('b'), open('c'), open('p', true)], [false, false, false, false]);
  eq('on: in text it stays (Shift + right click: spelling, D-129)', [open('t'), open('s'), open('s', true)], [true, true, true]);
  const own: boolean[] = [];
  at('p').addEventListener('contextmenu', (e) => own.push(e.defaultPrevented));
  open('p');
  eq('the app\'s own menu gets the event untouched (the Beat Board opens none for one already taken)', own, [false]);
  box.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
