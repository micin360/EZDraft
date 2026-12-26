// The command palette on a DOM (#302): opens with the available commands, the shortcut on each row,
// type → fuzzy search, Enter runs (after the focus went back), the recent first, no match → the help,
// Esc steps back, Ctrl/⌘+K closes. Real layout and screen readers: /browser.
import './dom-setup';
const { registerCommands } = await import('../src/commands');
const { CommandPalette, COUNT_DELAY } = await import('../src/palette');
const { SAY_DELAY } = await import('../src/announce');

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const log: string[] = [];
registerCommands([
  { id: 'p.save', label: 'Uložit (paleta test)', group: 'Soubor', keys: 'Ctrl+S', run: () => log.push('save') },
  { id: 'p.open', label: 'Otevřít (paleta test)', group: 'Soubor', keys: 'Ctrl+O', run: () => log.push('open') },
  { id: 'p.shot', label: 'Nový záběr (paleta test)', group: 'Záběry', when: { views: ['shots'] }, run: () => log.push('shot') },
  { id: 'p.edit', label: 'Upravit text (paleta test)', when: { write: true }, run: () => log.push('edit') },
  {
    id: 'p.fail',
    label: 'Selže (paleta test)',
    run: () => {
      throw new Error('boom');
    },
  },
]);

let recent: string[] = [];
let readOnly = false;
const events: string[] = [];
const host = {
  mac: false,
  context: () => ({ view: 'editor' as const, scriptOnScreen: true, readOnly }),
  recent: () => recent,
  setRecent: (ids: string[]) => void (recent = ids),
  opened: () => events.push('opened'),
  closed: (ran: boolean) => events.push(`closed ${ran} ${log.length}`),
  failed: (c: { label: string }, e: unknown) => events.push(`failed ${c.label} ${(e as Error).message}`),
};
const pal = new CommandPalette(host);
const input = () => pal.dlg.querySelector<HTMLInputElement>('.pal-input')!;
const rows = () => [...pal.dlg.querySelectorAll('.pal-row')].map((r) => r.querySelector('.pal-label')!.textContent!);
const mineRows = () => rows().filter((t) => t.includes('paleta test'));
const keysOf = (label: string) => [...pal.dlg.querySelectorAll('.pal-row')].find((r) => r.querySelector('.pal-label')!.textContent === label)?.querySelector('.pal-keys')?.textContent ?? null;
const key = (k: string, more: Partial<KeyboardEventInit> = {}) => input().dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...more }));
const type = (text: string) => {
  input().value = text;
  input().dispatchEvent(new Event('input', { bubbles: true }));
};
const selected = () => pal.dlg.querySelector('.pal-row.pal-on .pal-label')?.textContent ?? null;

pal.open();
eq('opens as a modal, the field focused', [pal.isOpen, document.activeElement === input(), events.at(-1)], [true, true, 'opened']);
eq('only commands available here (no Záběry command in the Editor)', mineRows(), ['Uložit (paleta test)', 'Otevřít (paleta test)', 'Upravit text (paleta test)', 'Selže (paleta test)']);
eq('a row shows its shortcut', [keysOf('Uložit (paleta test)'), keysOf('Upravit text (paleta test)')], ['Ctrl+S', null]);
const active = () => input().getAttribute('aria-activedescendant');
const selectedRows = () => pal.dlg.querySelectorAll('.pal-row[aria-selected="true"]').length;
eq('just opened: the field itself is read, with the chosen row in its description (#598)', [active(), input().getAttribute('aria-description')], [null, `Vybráno: ${rows()[0]}`]);
eq('… that row marked for the eye only (a selected one is read before the field)', [selectedRows(), [...pal.dlg.querySelectorAll('.pal-row')].map((r) => r.classList.contains('pal-on')).indexOf(true)], [0, 0]);
key('ArrowDown');
eq('combobox ARIA: the active row is the active descendant', [active(), input().getAttribute('aria-description')], [pal.dlg.querySelectorAll('.pal-row')[1].id, null]);
eq('… and it alone is selected and marked', [selectedRows(), pal.dlg.querySelector('.pal-on') === pal.dlg.querySelector('[aria-selected="true"]'), pal.dlg.querySelectorAll('.pal-on').length], [1, true, 1]);
key('ArrowUp');
eq('… also after moving on', [selectedRows(), pal.dlg.querySelectorAll('.pal-on').length], [1, 1]);

type('otevrit paleta');
eq('typing searches without diacritics', rows()[0], 'Otevřít (paleta test)');
// #598: while typing, the active descendant never points at a row that isn't there; a row still found stays.
{
  const missing: string[] = [];
  const list = pal.dlg.querySelector('.pal-list')!;
  const remove = Element.prototype.remove;
  // Every row that goes: is the active descendant in the list at that moment?
  Element.prototype.remove = function (this: Element) {
    const inList = this.parentElement === list;
    remove.call(this);
    if (inList && !document.getElementById(active() ?? '')) missing.push(this.id);
  };
  // The active row itself goes.
  type('selze');
  type('ulozit paleta');
  type('otevrit paleta');
  const first = pal.dlg.querySelector('.pal-row')!;
  type('otevrit palet');
  type('otevrit');
  Element.prototype.remove = remove;
  eq('#598 a row still found stays the same element', [pal.dlg.querySelector('.pal-row') === first, first.isConnected], [true, true]);
  eq('#598 the active descendant is in the list all the time', [missing, active() === first.id], [[], true]);
  const found = Number(pal.dlg.querySelector('.pal-status')!.textContent!.match(/\d+/)![0]);
  const place = [...pal.dlg.querySelectorAll('.pal-row')].map((r) => [r.getAttribute('aria-posinset'), r.getAttribute('aria-setsize')]);
  const all = String(found + 1);
  eq('#598 „2 z N“ counts the commands said and the help row said with them', [pal.dlg.querySelector('.pal-status')!.textContent, place[0], place.at(-1), place.length], [`Nalezeno příkazů: ${found} a hledání v nápovědě`, ['1', all], [all, all], found + 1]);
  type('otevrit paleta');
}
eq('the last row offers the help', rows().at(-1), 'Hledat „otevrit paleta“ v nápovědě');
key('Enter');
eq('Enter runs the chosen command after the palette closed (focus back first)', [log.at(-1), pal.isOpen, events.at(-1)], ['open', false, 'closed true 0']);
eq('the command is remembered as recent', recent, ['p.open']);
eq('closed: no active row left to change as it opens again (#598)', active(), null);

pal.open();
eq('recent first on an empty query, marked', [rows()[0], pal.dlg.querySelector('.pal-row .pal-recent')?.textContent], ['Otevřít (paleta test)', 'naposledy']);
key('ArrowDown');
const second = selected();
key('ArrowUp');
key('ArrowUp');
eq('↑ from the first row goes to the last; ↓ to the next', [second !== rows()[0], selected()], [true, rows().at(-1)]);
key('Escape');
eq('Esc closes without running', [pal.isOpen, events.at(-1), log.length], [false, 'closed false 1', 1]);

pal.open();
type('qxzqxzq');
eq('no match: a status and only the help row', [pal.dlg.querySelector('.pal-status')!.textContent, rows()], ['Žádný příkaz neodpovídá „qxzqxzq“.', ['Hledat „qxzqxzq“ v nápovědě']]);
type('zkratky');
type('xqxqxq');
key('Enter');
eq('Enter on the help row: the help mode with the same text', [pal.dlg.querySelector<HTMLElement>('.pal-mode')!.hidden, input().value], [false, 'xqxqxq']);
type('zkratky');
eq('the help finds the shortcuts topic', rows()[0], 'Klávesové zkratky');
key('Enter');
const topic = pal.dlg.querySelector<HTMLElement>('.pal-topic')!;
eq('Enter opens the topic inside the palette, with the registered shortcuts', [topic.hidden, topic.querySelector('h3')!.textContent, [...topic.querySelectorAll('li')].some((li) => li.textContent === 'Ctrl+S – Uložit (paleta test) (Soubor)')], [false, 'Klávesové zkratky', true]);
key('Escape');
eq('Esc in a topic: back to the topics', [topic.hidden, rows()[0], pal.isOpen], [true, 'Klávesové zkratky', true]);
eq('… the field is read, no row selected before it (#598)', [active(), selectedRows(), input().getAttribute('aria-description')], [null, 0, 'Vybráno: Klávesové zkratky']);
type('qxzqxzq');
eq('#598 nothing found in the help: no active descendant (never a row just removed)', [rows(), active(), input().getAttribute('aria-description')], [[], null, null]);
type('zkratky');
eq('… found again: the active one is in the list', !!document.getElementById(active() ?? ''), true);
key('Escape');
eq('Esc in the help: back to the commands', pal.dlg.querySelector<HTMLElement>('.pal-mode')!.hidden, true);
key('k', { ctrlKey: true });
eq('Ctrl+K closes it', pal.isOpen, false);

// #598: the pointer standing where the palette opens chooses nothing; a real move does.
{
  pal.open();
  const over = (i: number, clientX: number) => pal.dlg.querySelectorAll('.pal-row')[i].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX, clientY: 5 }));
  over(1, 5);
  over(1, 5);
  const still = [selected() === rows()[0], active()];
  over(1, 6);
  eq('the mouse: only a real move chooses a row', [still, selected() === rows()[1], selectedRows()], [[true, null], true, 1]);
  pal.close();
  pal.open();
  over(1, 9);
  eq('… also when it opens again', [selected() === rows()[0], active()], [true, null]);
  pal.close();
}

readOnly = true;
pal.open();
eq('a read-only project: no writing command', mineRows().includes('Upravit text (paleta test)'), false);
pal.close();
readOnly = false;

pal.open();
type('selze paleta');
key('Enter');
eq('a failing command is reported, the palette closed', [events.at(-1), pal.isOpen], ['failed Selže (paleta test) boom', false]);

pal.open('help');
eq('opens in the help mode (Nápověda command)', [pal.dlg.querySelector<HTMLElement>('.pal-mode')!.hidden, rows()[0]], [false, 'Klávesové zkratky']);
pal.dlg.querySelectorAll<HTMLElement>('.pal-row')[0].click();
eq('a click opens a topic', pal.dlg.querySelector<HTMLElement>('.pal-topic')!.hidden, false);
pal.close();

host.mac = true;
pal.open();
eq('on a Mac the shortcut shows ⌘', keysOf('Uložit (paleta test)'), '⌘+S');
pal.close();

// ---------------------------------------------------------------- keys never leak, other keys stay
let leaked = 0;
window.addEventListener('keydown', () => leaked++);
pal.open();
key('k', { ctrlKey: true, shiftKey: true });
eq('Ctrl+Shift+K (citation) does not close the palette', pal.isOpen, true);
key('e', { ctrlKey: true });
key('k', { ctrlKey: true });
eq('no key reaches the app under the palette (Ctrl+E, Ctrl+K never reopen / switch)', [leaked, pal.isOpen], [0, false]);
pal.open();
type('otevrit paleta');
const runs = log.length;
key('Enter', { isComposing: true });
eq('Enter while composing (IME) runs nothing', [log.length, pal.isOpen], [runs, true]);
pal.dlg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
eq('a click on the backdrop that did not start there keeps it open', pal.isOpen, true);
pal.dlg.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
pal.dlg.dispatchEvent(new MouseEvent('click', { bubbles: true }));
eq('a click on the backdrop closes it, nothing runs', [pal.isOpen, log.length, events.at(-1)], [false, runs, `closed false ${runs}`]);

// ---------------------------------------------------------------- a workspace's bar as commands
const { barCommands } = await import('../src/barcommands');
const bar = document.createElement('div');
bar.innerHTML = `<button title="Nová poznámka (Ctrl+Enter)">+ Poznámka</button><button disabled>Smazat</button><button aria-disabled="true">Neaktivní</button><span hidden><button>Skrytá</button></span><button aria-label="Hledat (Ctrl+F)">⌕</button>`;
document.body.append(bar);
const clicks: string[] = [];
bar.addEventListener('click', (e) => clicks.push((e.target as HTMLElement).textContent!));
const bc = barCommands(bar, 'Rešerše – lišta', 'bar:research', (el) => !el.closest('[hidden]'));
eq('bar buttons: enabled and shown only, named, with keys', bc.map((c) => [c.id, c.label, c.keys ?? null]), [
  ['bar:research/+ poznamka', '+ Poznámka', 'Ctrl+Enter'],
  ['bar:research/hledat', 'Hledat', 'Ctrl+F'],
]);
bc[0].run();
eq('running a bar command clicks its button', clicks, ['+ Poznámka']);
eq('no root, no commands', barCommands(null, 'x', 'bar:x'), []);
bar.remove();

// ---------------------------------------------------------------- the recent list survives a restart (device setting)
const { getSetting, setSetting, storageChanged } = await import('../src/settings');
setSetting('recentCommands', ['p.save', 'p.open']);
eq('recent stored under its own device key', localStorage.getItem('aidraft.commands.recent'), '["p.save","p.open"]');
localStorage.setItem('aidraft.commands.recent', '{broken');
storageChanged('aidraft.commands.recent');
eq('a broken stored value reads as none', getSetting('recentCommands'), []);
localStorage.setItem('aidraft.commands.recent', '["p.open"]');
storageChanged('aidraft.commands.recent');
eq('as read after a restart', getSetting('recentCommands'), ['p.open']);
localStorage.removeItem('aidraft.commands.recent');

// ---------------------------------------------------------------- what a screen reader hears (#694)
{
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const heard = COUNT_DELAY + SAY_DELAY * 2 + 80;
  const said = () => [...pal.dlg.querySelectorAll('[data-say="polite"] > div')].map((x) => x.textContent);
  const status = pal.dlg.querySelector('.pal-status')!;
  if (pal.isOpen) pal.close();
  await wait(heard);
  for (const x of pal.dlg.querySelectorAll('.sr-say')) x.remove();
  let again = 0;
  const showModal = pal.dlg.showModal;
  const field = input();
  const focus = field.focus;
  field.blur();
  pal.dlg.showModal = () => (showModal.call(pal.dlg), focus.call(field)); // as browsers do: the first control
  field.focus = () => void again++;
  pal.open('commands', 'otevrit');
  field.focus = focus;
  pal.dlg.showModal = showModal;
  eq('#694 a named dialog with its role written out (NVDA adds no plain text of it to the name)', [pal.dlg.getAttribute('role'), pal.dlg.getAttribute('aria-label'), pal.dlg.hasAttribute('aria-describedby')], ['dialog', 'Paleta příkazů', false]);
  eq('#694 opening: the focus comes into the palette once', [again, document.activeElement === field], [0, true]);
  await wait(heard);
  eq('#694 … and only the field is read, no count', [said(), status.textContent !== ''], [[], true]);
  for (const q of ['u', 'ul', 'ulo', 'uloz', 'ulozit paleta']) {
    type(q);
    await wait(40);
  }
  const last = status.textContent;
  eq('#694 typing: the count is seen at once, not heard yet; the line is no live region', [/^Nalezeno příkazů: /.test(last ?? ''), said(), status.hasAttribute('role'), status.hasAttribute('aria-live')], [true, [], false, false]);
  await wait(COUNT_DELAY / 2);
  eq('#694 … nor in the middle of the pause', said(), []);
  await wait(heard);
  eq('#694 … after the pause only the last one, once', said(), [last]);
  type('qxzqxzq');
  await wait(heard);
  eq('#694 the next one takes its place', said(), ['Žádný příkaz neodpovídá „qxzqxzq“.']);
  // A topic of the help: no count of the list it covers.
  const before = said().length;
  type('nic takoveho');
  key('Enter');
  type('klavesy');
  if (!rows().length) type('');
  key('Enter');
  eq('#694 a topic is open', pal.dlg.querySelector<HTMLElement>('.pal-topic')!.hidden, false);
  await wait(heard);
  eq('#694 … no count of the list it covers', said().length <= before && !said().some((t) => /Témat/.test(t ?? '')), true);
  pal.close();
  pal.open();
  type('ulozit');
  await wait(COUNT_DELAY + 40); // on its way to the region
  pal.close();
  await wait(heard);
  eq('#694 closed as the count was about to be said: not said', said().filter((t) => /Nalezeno/.test(t ?? '')), []);
  for (const x of document.querySelectorAll('.sr-say [data-say] > div')) x.remove();
  pal.open();
  type('ulozit');
  pal.close();
  await wait(heard);
  pal.open();
  type('ulozit');
  pal.dlg.close(); // from outside
  await wait(heard);
  eq('#694 closed before the pause ended: nothing said', [said(), document.querySelectorAll('body > .sr-say [data-say] > div').length], [[], 0]);
}

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
