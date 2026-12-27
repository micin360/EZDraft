// What the app says to screen readers (#598, D-211): two regions that are in the page all the time (and in every
// open modal dialog), each message once – also the same one again, right after a dialog or a menu closed, and
// with a dialog open; work not saved is urgent. No message bar is a live region that appears with its text.
// The WebView's own menu (desktop) only in text. Modules are imported after the DOM is installed.
import { settle } from './dom-setup';
import { readdirSync } from 'node:fs';
import { readProjectFile } from './css-util';
const { announce, describeDialog, unannounce, LiveLine, OnceSaid, SAY_DELAY, SAY_REPEAT, showNote, startAnnouncer } = await import('../src/announce');
const { blockNativeMenu, hasTextMenu, keepSelectionOnShiftMenu, onSelection } = await import('../src/nativemenu');
const { Board } = await import('../src/board');
const { closeContextMenu, showContextMenu } = await import('../src/contextmenu');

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

// A held key: every repeat starts the while anew – said once, not every 0.7 s.
{
  const n = () => lines(polite).filter((t) => t === 'Držená klávesa.').length;
  for (let i = 0; i < 4; i++) {
    announce('Držená klávesa.');
    await wait(SAY_REPEAT * 0.6);
  }
  await said();
  eq('a held key: once', n(), 1);
}
// A state that goes on (a save failing at every try): once, and anew after it was over.
{
  const o = new OnceSaid({ urgent: true });
  const n = (t: string) => lines(assertive).filter((x) => x === t).length;
  o.tell('disk plný', 'Neuloženo: disk plný');
  await wait(SAY_REPEAT + 50);
  o.tell('disk plný', 'Neuloženo: disk plný');
  o.tell('');
  o.tell('disk plný', 'Neuloženo: disk plný');
  await said();
  eq('a failing state: urgent, once', n('Neuloženo: disk plný'), 1);
  o.reset();
  o.tell('disk plný', 'Neuloženo: disk plný');
  await said();
  eq('… over and back: said again', n('Neuloženo: disk plný'), 2);
  o.reset('jiná');
  o.tell('jiná');
  await said();
  eq('… one said another way (a dialog): not again', n('jiná'), 0);
}

// ---- #678: only the last one of a kind (a shared project's name) is said and found in the page
{
  const kind = 'title:p';
  const now = () => lines(polite).filter((t) => t?.startsWith('Název'));
  announce('Název n1.', { kind });
  announce('Jiná zpráva.');
  announce('Název n2.', { kind });
  await said();
  eq('#678 two in a moment: the last one only, others stay', [now(), lines(polite).includes('Jiná zpráva.')], [['Název n2.'], true]);
  announce('Název n3.', { kind });
  await said();
  eq('… the older one is no longer in the page', now(), ['Název n3.']);
  announce('Název n4.', { kind });
  announce('Název n3.', { kind });
  await said();
  eq('… back to the one before at once: that one', now(), ['Název n3.']);
  announce('Název n3.', { kind });
  const node = [...polite.children].find((x) => x.textContent === 'Název n3.');
  await said();
  eq('… the same at once again: not read twice', [now().length, node?.isConnected], [1, true]);
  announce('Název n5.', { kind });
  announce('Název cizí.', { kind: 'title:q' });
  unannounce(kind);
  await said();
  eq('… no longer true: not said, another project’s is', now(), ['Název cizí.']);
  announce('Název n5.', { kind });
  await said();
  eq('… true again at once: said', now(), ['Název cizí.', 'Název n5.']);
}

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
  const atFirst: number[] = [];
  const seen = new MutationObserver((ms) => {
    for (const m of ms) for (const n of m.addedNodes) if ((n as Element).classList?.contains('sr-say')) atFirst.push((n as Element).querySelectorAll('[aria-live] > *').length);
  });
  seen.observe(dlg, { childList: true });
  announce('Po překreslení.');
  await said();
  await said();
  seen.disconnect();
  eq('… in the page empty first, filled a moment later (else not read)', atFirst, [0]);
  eq('the dialog re-rendered: new regions, the message in them once', lines(regions(dlg)[0]), ['Po překreslení.']);
  announce('Po zavření.');
  dlg.close();
  await said();
  eq('the dialog closed right after the message: said in the page, once', [lines(polite).filter((t) => t === 'Po zavření.').length, lines(regions(dlg)[0]).includes('Po zavření.')], [1, false]);
  dlg.remove();
}

// Two dialogs: the top one; and one opened just after the message takes it along.
{
  const [d1, d2] = [document.createElement('dialog'), document.createElement('dialog')];
  document.body.append(d1, d2);
  d1.showModal();
  await settle();
  announce('Pod druhým.');
  d2.showModal();
  await said();
  eq('a dialog opened right after the message: said in it, once', [lines(regions(d2)[0]), lines(regions(d1)[0])], [['Pod druhým.'], []]);
  d2.close();
  announce('Zpět v prvním.');
  await said();
  eq('the top one closed: in the one under it', lines(regions(d1)[0]), ['Zpět v prvním.']);
  d1.close();
  d1.remove();
  d2.remove();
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

{
  const l = new LiveLine('acc-error', true);
  document.body.append(l.el);
  l.textContent = 'Napište heslo.';
  l.textContent = '';
  l.textContent = 'Napište heslo.';
  const button = document.createElement('button');
  l.el.append(button);
  const emptied = l.el.textContent;
  await said();
  eq('a form\'s error, the same after being emptied: emptied, then set; a button added meanwhile stays', [l.el.getAttribute('role'), emptied, l.el.textContent, l.el.lastChild === button], ['alert', '', 'Napište heslo.', true]);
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

// ---- the bars of the app itself (an update)
{
  const { hideBar, showBar } = await import('../src/shellbar');
  const n = (t: string) => lines(polite).filter((x) => x === t).length;
  showBar('t', { text: 'Stahuje se verze 9.', progress: 1 });
  showBar('t', { text: 'Stahuje se verze 9.', progress: 60 });
  await said();
  eq('an update bar: its message once, never every percent', n('Stahuje se verze 9.'), 1);
  await wait(SAY_REPEAT);
  showBar('t', { text: 'Nešlo to.', again: true });
  await wait(SAY_REPEAT + 50);
  showBar('t', { text: 'Nešlo to.', again: true });
  await said();
  eq('… the answer to a click: said each time', n('Nešlo to.'), 2);
  hideBar('t');
}

// ---- every place with a message says it (a view losing its call would only show it)
{
  const calls: [string, RegExp][] = [
    ['src/altsview.ts', /announce\(this\.panel/], ['src/beatboard.ts', /this\.notice\.textContent = text;\n    announce\(text\)/], ['src/branchview.ts', /announce\(text\)/],
    ['src/canvasview.ts', /announce\(lock\.text\)/], ['src/chatapp.ts', /announce\(text\)/], ['src/chatview.ts', /showNote\(this\.lock, blocked\)/],
    ['src/cloud/controller.ts', /errorSaid\.tell\(this\.statusMsg/], ['src/cloud/peopleview.ts', /announce\(undo\./], ['src/conflictview.ts', /announce\(text\)/],
    ['src/crashlogview.ts', /announce\(t\)/], ['src/exportdialog.ts', /announce\(msg, \{ urgent: true \}\)/], ['src/hub.ts', /!== m\) announce\(m\)/], ['src/importbusy.ts', /announce\(text\)/],
    ['src/libraryview.ts', /announce\(text\)/], ['src/pagetargetview.ts', /announce\(this\.err/], ['src/scriptcheckview.ts', /announce\(this\.flash\)/], ['src/scriptcolorsview.ts', /showNote\(p, why\)/],
    ['src/seasonview.ts', /announce\(text\)/], ['src/settingsview.ts', /announce\(BAR_TEXT\)/], ['src/sprintview.ts', /if \(say\) announce\(msg\)/], ['src/titlepageview.ts', /showNote\(this\.lockNote, locked\)/],
    ['src/versionsview.ts', /announce\(text\)/], ['src/workview.ts', /showNote\(this\.lock, why\)/],
    ['src/main.ts', /if \(fresh\) announce\(text, \{ urgent \}\)/], ['src/main.ts', /saveError\.tell\(store\.error, `Neuloženo: /], ['src/main.ts', /refusedSaid\.tell\(refused/],
  ];
  eq('every place with a message says it', calls.filter(([f, r]) => !r.test(readProjectFile(f))).map(([f]) => f), []);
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

// ---- every dialog has a name and says it is one (#694)
{
  const files = ['src', 'src/cloud', 'src/spell', 'src/local'].flatMap((dir) => readdirSync(dir).filter((f) => f.endsWith('.ts')).map((f) => `${dir}/${f}`));
  const unnamed: string[] = [];
  let made = 0;
  for (const f of files) {
    const parts = readProjectFile(f).split(/(?=\b(?:h|el|createElement)\('dialog')/);
    for (let i = 1; i < parts.length; i++) {
      made++;
      // The name it is made under, then its label before the next one is made.
      const v = parts[i - 1].match(/([\w.]+) = \(?(?:this\.dlg = )?(?:document\.)?$/)?.[1];
      if (!v || !new RegExp(`(?<![\\w.])${v.replace('.', '\\.')}\\.setAttribute\\('aria-label(?:ledby)?'`).test(parts[i])) unnamed.push(`${f} #${i}`);
    }
  }
  eq('#694 every dialog made in the code is named', [unnamed, made > 20], [[], true]);
  // The heading it is named by is there (an id written out, given to something in the same file).
  const lost = files.flatMap((f) => {
    const s = readProjectFile(f);
    return [...s.matchAll(/setAttribute\('aria-labelledby', '([\w-]+)'\)/g)].map((m) => m[1]).filter((id) => !s.includes(`.id = '${id}'`) && !s.includes(`id="${id}"`)).map((id) => `${f} ${id}`);
  });
  eq('#694 … by a heading that exists', lost, []);
  const page = document.createElement('div');
  page.innerHTML = readProjectFile('index.html').replace(/[\s\S]*<body[^>]*>/, '').replace(/<script[\s\S]*?<\/script>/g, '');
  const bare = [...page.querySelectorAll('dialog')].filter((d) => !page.querySelector(`[id="${d.getAttribute('aria-labelledby')}"]`)?.textContent?.trim()).map((d) => d.id);
  eq('#694 … and in index.html (Titulní strana names itself in titlepageview.ts)', [bare, page.querySelectorAll('dialog').length > 3, /dlg\.setAttribute\('aria-labelledby', 'tpv-heading'\)/.test(readProjectFile('src/titlepageview.ts'))], [['dlg-title'], true, true]);
  eq('#694 the statistics by their heading', page.querySelector(`[id="${page.querySelector('#dlg-stats')?.getAttribute('aria-labelledby')}"]`)?.textContent, 'Statistiky scénáře');
  const d = document.createElement('dialog');
  d.innerHTML = '<h2>A</h2><p>jedna</p><p id="two">dvě</p><button>OK</button>';
  document.body.append(d);
  d.showModal();
  await settle();
  eq('#694 a dialog says its role by the attribute as it opens', d.getAttribute('role'), 'dialog');
  describeDialog(d, d.querySelectorAll('p'));
  eq('#694 a message is described by its texts', d.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)?.textContent), ['jedna', 'dvě']);
  describeDialog(d, []);
  eq('#694 … no longer once it is none', d.hasAttribute('aria-describedby'), false);
  d.close();
  d.remove();
  const { showImportPreview } = await import('../src/importpreview');
  const done = showImportPreview('film.fdx', { format: 'fdx', layout: false, meta: { title: 'Dům', subtitle: 'Drama', author: 'Eva Malá' }, blocks: [{ id: 'a', type: 'action', text: 'Prší.' }], notes: ['Něco chybí.'], sceneLock: null, modes: false, revisions: null, scriptNotes: [] });
  await settle();
  const pv = document.querySelector<HTMLDialogElement>('dialog.import-preview')!;
  const told = pv.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent);
  eq('#697 the import preview says its role too, and what was found and is warned of, not the script', [pv.getAttribute('role'), told[0].includes('film.fdx'), told.slice(1)], ['dialog', true, ['Titulní strana: Dům (podtitul: Drama) – Eva Malá', '1 akce', 'Něco chybí.']]);
  pv.close();
  await done;
  // The focus goes to a button past the text: these say it as their description.
  const texts: [string, RegExp][] = [['branchview', /describeDialog\(d, \[sum, other\]\)/], ['crashlogview', /describeDialog\(d, \[intro\]\)/], ['whatsnewview', /describeDialog\(d, \[body\]\)/], ['researchview', /describeDialog\(d, .*\[h2, body\]\)/], ['translationview', /if \(!focus\) describeDialog\(d, /], ['cloud/controller', /describeDialog\(this\.dlg, /], ['importpreview', /describeDialog\(d, \[file, title, summary, notes\]\)/]];
  eq('#694 dialogs that are a message are described by it', texts.filter(([f, r]) => !r.test(readProjectFile(`src/${f}.ts`))).map(([f]) => f), []);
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
  eq('on: in text it stays (the script with Shift + right click, D-129)', [open('t'), open('s'), open('s', true)], [true, true, true]);
  const sel = (text: string, collapsed = false) => ({ isCollapsed: collapsed, rangeCount: 1, toString: () => text, getRangeAt: () => ({ getClientRects: () => [{ left: 10, right: 50, top: 10, bottom: 30 }] }) }) as unknown as Selection;
  eq('on selected text (also only to read), not beside it', [onSelection(20, 20, sel('text')), onSelection(60, 20, sel('text')), onSelection(20, 40, sel('text')), onSelection(20, 20, sel('', true)), onSelection(20, 20, null)], [true, false, false, false, false]);
  const getSelection = window.getSelection;
  const range = document.createRange();
  range.selectNodeContents(at('p'));
  const put: string[] = [];
  const live = { ...sel('text'), getRangeAt: () => ({ getClientRects: sel('').getRangeAt(0).getClientRects, cloneRange: () => range }), removeAllRanges: () => put.push('clear'), addRange: (r: Range) => put.push(r === range ? 'the range' : 'other') } as unknown as Selection;
  window.getSelection = () => live;
  const menus = () => [...document.querySelectorAll('.ctx-menu')].map((m) => [...m.querySelectorAll('.ctx-item')].map((x) => x.textContent));
  const on = (clientX: number, target = at('p')) => {
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX, clientY: 20 });
    target.dispatchEvent(e);
    return !e.defaultPrevented;
  };
  eq('#694 selected text to read: the app\'s menu with only „Kopírovat“, never the WebView\'s', [on(20), menus()], [false, [['Kopírovat']]]);
  (at('t') as HTMLElement).focus();
  closeContextMenu();
  on(20);
  const exec = document.execCommand;
  document.execCommand = (c: string) => (put.push(c), true);
  document.querySelector<HTMLElement>('.ctx-item')!.click();
  document.execCommand = exec;
  eq('#694 … it copies the text selected, put back first', [put, menus(), document.activeElement === at('t')], [['clear', 'the range', 'copy'], [], true]);
  eq('#694 … beside it no menu; in a field the WebView\'s own', [on(60), on(20, at('t')), menus()], [false, true, []]);
  const taken = (e: Event) => e.preventDefault();
  at('p').addEventListener('contextmenu', taken);
  on(20);
  eq('#694 … none over a menu the app has opened for it', menus(), []);
  at('p').removeEventListener('contextmenu', taken);
  {
    // The text of a modal dialog clicked: the focus is on nothing in it.
    const d = document.createElement('dialog');
    d.innerHTML = '<p>text</p>';
    document.body.append(d);
    d.showModal();
    (document.activeElement as HTMLElement | null)?.blur();
    on(20, d.querySelector('p')!);
    eq('#694 … in a modal dialog the menu is in it, also with the focus nowhere', d.querySelectorAll('.ctx-menu').length, 1);
    closeContextMenu();
    d.close();
    d.remove();
  }
  window.getSelection = getSelection;
  {
    const script = at('e') as HTMLElement;
    let focus = 0;
    keepSelectionOnShiftMenu(script, () => void focus++);
    const down = (button: number, shiftKey: boolean) => {
      const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button, shiftKey });
      at('s').dispatchEvent(e);
      return e.defaultPrevented;
    };
    eq('#694 Shift + the right button in the script selects nothing; the other presses are the browser\'s', [down(2, true), down(2, false), down(0, true), focus], [true, false, false, 1]);
    script.tabIndex = 0;
    const s = window.getSelection()!;
    const r = document.createRange();
    r.selectNodeContents(at('s'));
    s.removeAllRanges();
    s.addRange(r);
    down(2, true);
    eq('#694 … text selected in it stays selected as it gets the focus', [s.toString(), document.activeElement === script, focus], ['scéna', true, 1]);
    s.removeAllRanges();
    down(2, true); // has the focus already: nothing to give
    eq('#694 … nothing moves when it has it', focus, 1);
    script.blur();
    s.addRange(r);
    script.setAttribute('contenteditable', 'false');
    eq('#694 … only to read: left alone', [down(2, true), document.activeElement === script, focus, s.toString()], [true, false, 1, 'scéna']);
    script.setAttribute('contenteditable', 'true');
    s.removeAllRanges();
    eq('#694 … wired to the script', /^keepSelectionOnShiftMenu\(\$\('#script'\)/m.test(readProjectFile('src/main.ts')), true);
  }
  const own: boolean[] = [];
  at('p').addEventListener('contextmenu', (e) => own.push(e.defaultPrevented));
  open('p');
  eq('the app\'s own menu gets the event untouched (the Beat Board opens none for one already taken)', own, [false]);
  box.remove();
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
