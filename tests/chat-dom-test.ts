// The chat panel and the notification centre in a DOM (#357, D-182): Enter sends (Shift+Enter is a new line), a reply
// carries the quotation and its click goes to the message, a mention is suggested and inserted, deleting („Zpráva
// smazána“) and Ctrl+Z / Ctrl+Y outside the text box, a reader only reads; the centre's tabs, „Označit vše jako
// přečtené“ with „Vrátit“, the mute and a click that opens the place.
// The app's modules are imported after the DOM is installed (never reordered before it).
import { settle } from './dom-setup';
import { declMap, readStyle, rules } from './css-util';
(import.meta as unknown as { env?: Record<string, string> }).env ??= {};
const { ChatView } = await import('../src/chatview');
const { NotifyView } = await import('../src/notifyview');
const { ChatHistory, chatOf, deleteMessage, newMessage, sendMessage } = await import('../src/chat');
const { notificationsOf } = await import('../src/notify');
const { newProject } = await import('../src/types');
type Project = import('../src/types').Project;
type Notif = import('../src/notify').Notif;
type MuteLevel = import('../src/notify').MuteLevel;

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};
const key = (el: Element, k: string, o: KeyboardEventInit = {}) => el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));

const p: Project = newProject([{ id: 'a1', type: 'action', text: 'Petr vejde.' }]);
const me = { n: 'Jana', u: 'uJ' };
const petr = { n: 'Petr Svoboda', u: 'uP' };
sendMessage(p, newMessage(petr, 'Ahoj @Jana, jak to jde?', 1000, 'm1')!);
let ro: string | null = null;
let seen = 0;
const h = new ChatHistory();
const said: string[] = [];
// (before the panel is made)
let sized = null as (() => void) | null;
const watched: string[] = [];
(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
  constructor(f: () => void) {
    sized = f;
  }
  observe(e: Element) {
    watched.push(e.id);
  }
  disconnect() {
    sized = null;
  }
};
const view = new ChatView({
  messages: () => chatOf(p),
  writeBlocked: () => ro,
  mine: (m) => m.u === me.u,
  canDelete: (m) => !m.del && m.u === me.u,
  names: () => ['Petr Svoboda'],
  send: async (t, q) => {
    const m = newMessage(me, t, Date.now(), `x${chatOf(p).length}`, q);
    if (!m) return false;
    h.record(sendMessage(p, m));
    view.refresh();
    return true;
  },
  remove: (id) => {
    h.record(deleteMessage(p, id)!);
    view.refresh();
  },
  undo: () => {
    said.push(String(h.undo(p)));
    view.refresh();
  },
  redo: () => {
    said.push(String(h.redo(p)));
    view.refresh();
  },
  seen: () => seen++,
  closed: () => undefined,
});
const panel = document.getElementById('chat-panel')!;
const input = panel.querySelector<HTMLTextAreaElement>('.chat-input')!;
const items = () => [...panel.querySelectorAll<HTMLElement>('li.chat-msg')];
const texts = () => items().map((li) => li.querySelector('.chat-text')?.textContent);

// The page around it (#819): the bars above and below the workspace are never under the panel.
document.body.insertAdjacentHTML('beforeend', '<header id="toolbar"></header><div id="lock-banner"></div><div id="trash-banner"></div><div id="news-banner"></div><div id="main"></div><div id="notice"></div><footer id="statusbar"></footer>');
const box = (id: string, top: number, bottom: number) => (document.getElementById(id)!.getBoundingClientRect = () => ({ top, bottom, height: bottom - top, left: 0, right: 1280, width: 1280, x: 0, y: top }) as DOMRect);
const at = () => [panel.style.top, panel.style.bottom];
const H = window.innerHeight;
box('toolbar', 0, 88);
box('main', 88, H - 28);
box('statusbar', H - 28, H);

view.open();
await settle();
{
  const plain = at();
  box('main', 88 + 62 + 60, H - 28 - 50); // two bars above, a message below
  sized?.();
  eq('#819 the chat starts under the bars above the page and ends over the message below it', [plain, at()], [['88px', '28px'], ['210px', '78px']]);
  eq('… whatever of them comes or goes', ['lock-banner', 'trash-banner', 'news-banner', 'main', 'notice'].filter((x) => !watched.includes(x)), []);
  // The focus mode: the status bar is fixed over the page.
  box('main', 62, H);
  sized?.();
  eq('… over the status bar lying over the page', at(), ['62px', '28px']);
  // A small phone with the keyboard: the field written in is seen, only as long as it is written in.
  box('main', 200, 230);
  box('statusbar', 230, 258);
  sized?.();
  const writing = at();
  input.blur();
  eq('… a tap on a button takes the focus: nothing moves under it', at(), writing);
  await settle();
  eq('… next to no room: the field written in stays seen, left it is over the page only', [writing, at()], [['134px', `${H - 230}px`], ['200px', `${H - 230}px`]]);
  input.focus();
  input.disabled = true;
  sized?.();
  eq('… nothing can be written (another window edits): never over the bar', at()[0], '200px');
  input.disabled = false;
  // Room for no name: none offered (Enter has nothing to pick).
  const form = panel.querySelector<HTMLElement>('.chat-form')!;
  const rect = (top: number) => () => ({ top, bottom: top + 90, height: 90, left: 0, right: 300, width: 300, x: 0, y: top }) as DOMRect;
  panel.getBoundingClientRect = rect(100);
  const names = (top: number) => {
    form.getBoundingClientRect = rect(top);
    input.value = '@pe';
    input.setSelectionRange(3, 3);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    const list = panel.querySelector<HTMLElement>('.chat-sugg')!;
    return [list.hidden, list.style.maxHeight, input.hasAttribute('aria-activedescendant')];
  };
  eq('… the names fit the panel; no room for one: none offered', [names(180), names(110).filter((_, i) => i !== 1)], [[false, '80px', true], [true, false]]);
  input.value = '';
  delete (form as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect;
  delete (panel as unknown as { getBoundingClientRect?: unknown }).getBoundingClientRect;
  box('main', 88, H - 28);
  box('statusbar', H - 28, H);
  view.close();
  eq('… closed: nothing is watched', sized, null);
  view.open();
}
eq('opened: the messages, the mention marked, seen, the box focused', [panel.hidden, texts(), panel.querySelector('.chat-mention')?.textContent, seen > 0, document.activeElement === input], [false, ['Ahoj @Jana, jak to jde?'], null, true, true]);
input.value = '  ';
const blank = view.unsent;
input.value = 'První řádek';
const unsent = view.unsent;
key(input, 'Enter', { shiftKey: true });
eq('Shift+Enter does not send', chatOf(p).length, 1);
key(input, 'Enter');
await settle();
eq('#680 a message not sent is known until it is', [blank, unsent, view.unsent], [false, true, false]);
eq('Enter sends, the box empties', [chatOf(p).length, chatOf(p)[1].t, input.value], [2, 'První řádek', '']);
// A reply with the quotation.
items()[0].focus();
key(items()[0], 'r', { altKey: true, code: 'KeyR' });
eq('Alt+R: the quotation over the box', panel.querySelector('.chat-quote-box')?.textContent?.includes('Petr Svoboda'), true);
input.value = 'Jde to';
key(input, 'Enter');
await settle();
eq('the reply carries the quotation', chatOf(p)[2].q?.id, 'm1');
const q = items()[2].querySelector<HTMLButtonElement>('button.chat-quote')!;
q.click();
eq('a click on the quotation chooses the original', document.activeElement?.getAttribute('data-id'), 'm1');
// A mention suggested and inserted.
input.focus();
input.value = 'Díky @sv';
input.setSelectionRange(8, 8);
input.dispatchEvent(new Event('input'));
const sugg = panel.querySelector<HTMLElement>('.chat-sugg')!;
eq('suggestions', [sugg.hidden, [...sugg.querySelectorAll('li')].map((x) => x.textContent)], [false, ['Petr Svoboda']]);
key(input, 'Enter');
eq('Enter takes the suggestion (does not send)', [input.value, chatOf(p).length], ['Díky @Petr Svoboda ', 3]);
input.value = '';
// Deleting and Zpět / Znovu of the chat.
const mine = items()[1];
mine.focus();
key(mine, 'Delete', { altKey: true });
await settle();
eq('Alt+Delete deletes my message: „Zpráva smazána“', [chatOf(p)[1].del, items()[1].querySelector('.chat-text')?.textContent], [true, 'Zpráva smazána']);
eq('… only mine can be deleted (no button at a colleague’s)', items()[0].querySelector('.chat-act.danger'), null);
items()[0].focus();
key(items()[0], 'z', { ctrlKey: true, code: 'KeyZ' });
eq('Ctrl+Z outside the box brings it back', [said.at(-1), chatOf(p)[1].t], ['applied', 'První řádek']);
items()[0].focus();
key(items()[0], 'y', { ctrlKey: true, code: 'KeyY' });
eq('Ctrl+Y deletes it again', [said.at(-1), chatOf(p)[1].del], ['applied', true]);
// The Smazat button: the redraw removes it, the focus stays on the message (so Ctrl+Z is the chat's, not the editor's).
items()[1].focus();
key(items()[1], 'z', { ctrlKey: true, code: 'KeyZ' });
const delBtn = items()[1].querySelector<HTMLButtonElement>('.chat-act.danger')!;
delBtn.focus();
delBtn.click();
await settle();
eq('Smazat: deleted, the focus on that message in the chat', [chatOf(p)[1].del, document.activeElement === items()[1]], [true, true]);
// ↑ / ↓ move between the messages.
items()[0].focus();
key(items()[0], 'ArrowDown');
eq('↓ to the next message', document.activeElement === items()[1], true);
// A reader only reads.
ro = 'Máte jen čtení.';
view.refresh();
eq('read-only: said, the box off, no actions', [panel.querySelector('.chat-lock')?.textContent, input.disabled, panel.querySelectorAll('.chat-act').length], ['Máte jen čtení.', true, 0]);
ro = null;
key(items()[0], 'Escape');
eq('Esc closes the panel', panel.hidden, true);

// ---- the notification centre
const list: Notif[] = notificationsOf(p, me);
let mute: MuteLevel = 'all';
let read = false;
let noKey: string | null = null;
const opened: string[] = [];
const bell = document.createElement('button');
document.body.append(bell);
const center = new NotifyView({
  list: () => list,
  unread: () => !read,
  mute: () => mute,
  blocked: () => noKey,
  setMute: (m) => (mute = m),
  readAll: () => {
    read = true;
    return () => (read = false);
  },
  open: (n) => opened.push(n.id),
  progress: () => undefined,
});
const pop = document.getElementById('notify-pop')!;
center.open(bell);
const rows = () => [...pop.querySelectorAll<HTMLElement>('.notify-item')];
eq('the centre: all, unread marked', [pop.hidden, rows().length, rows().every((r) => r.classList.contains('unread'))], [false, list.length, true]);
pop.querySelector<HTMLButtonElement>('#notify-tab-mine')!.click();
eq('the tab „Zmínky a odpovědi“', rows().map((r) => r.querySelector('.notify-top')?.textContent), ['Petr Svoboda vás zmínil(a)']);
const readBtn = pop.querySelector<HTMLButtonElement>('.notify-read')!;
readBtn.click();
eq('all read, „Vrátit“ offered', [read, readBtn.textContent, rows().some((r) => r.classList.contains('unread'))], [true, 'Vrátit', false]);
readBtn.click();
eq('„Vrátit“ takes it back', [read, readBtn.textContent], [false, 'Označit vše jako přečtené']);
noKey = 'Projekt ještě není uložený.';
center.refresh();
eq('no key (#591): the button off and says why', [readBtn.disabled, readBtn.title], [true, noKey]);
noKey = null;
center.refresh();
eq('… with a key it works again', [readBtn.disabled, readBtn.title.startsWith('Označit všechna')], [false, true]);
const sel = pop.querySelector<HTMLSelectElement>('.notify-mute select')!;
sel.value = 'mine';
sel.dispatchEvent(new Event('change'));
eq('the mute set', mute, 'mine');
// Its place (#582): under the bell with the right edges together, moved into a narrow window, again on a resize.
{
  const w0 = window.innerWidth;
  let right = 0;
  let width = 382;
  Object.defineProperty(pop, 'offsetWidth', { configurable: true, get: () => (pop.hidden ? 0 : width) });
  bell.getBoundingClientRect = () => ({ left: right - 32, right, top: 6, bottom: 38, width: 32, height: 32, x: right - 32, y: 6 }) as DOMRect;
  const boxOf = bell.getBoundingClientRect;
  const at = (win: number, bellRight: number, w: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: win });
    right = bellRight;
    width = w;
  };
  const place = () => [pop.style.left, pop.style.top];
  at(1280, 1000, 382);
  center.close(false);
  center.open(bell);
  eq('a wide window: right edge at the bell’s, under it', place(), ['618px', '42px']);
  at(400, 205, 382);
  window.dispatchEvent(new Event('resize'));
  eq('narrowed to 400 px while open: inside the window', place(), ['8px', '42px']);
  at(320, 125, 304);
  center.close(false);
  center.open(bell);
  eq('opened at 320 px: inside the window', place(), ['8px', '42px']);
  at(1280, 1278, 382);
  window.dispatchEvent(new Event('resize'));
  eq('a bell at the right edge: 8 px stay free', place(), ['890px', '42px']);
  // The bell hidden (display: none – an empty box): the panel keeps its place, moved only into the window.
  bell.getBoundingClientRect = () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }) as DOMRect;
  at(1100, 0, 382);
  window.dispatchEvent(new Event('resize'));
  eq('the bell hidden: never thrown to the corner', place(), ['710px', '42px']);
  at(1280, 0, 382);
  window.dispatchEvent(new Event('resize'));
  eq('… and stays where it is in a window made wider', place(), ['710px', '42px']);
  bell.getBoundingClientRect = boxOf;
  at(w0, 1000, 382);
}
{
  const decl = (sel: string) => declMap(rules(readStyle('chat.css')).find((r) => r.path.join(' ') === sel)?.body ?? '');
  eq('the widths with the borders fit a narrow window (#582): 8 px free around the centre, the chat to the edges', [decl('.notify-pop').get('width'), decl('.chat-panel').get('width')], ['min(380px, calc(100vw - 18px))', 'min(380px, calc(100vw - 1px))']);
}
rows()[0].click();
eq('a click opens the place and closes the centre', [opened, pop.hidden], [['c:m1'], true]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
