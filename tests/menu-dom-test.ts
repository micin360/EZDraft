// Menus wired to the DOM (D-099, issue #39): the real showContextMenu on a tiny fake DOM – keys,
// submenus, where the focus goes, listeners. Sequential Tab and real layout need a browser (/browser).
import { click, dispatch, fakeDocument as doc, fakeWindow as win, FakeEl, key, pointer, tick } from './fakes/minidom';
import { closeContextMenu, MenuItem, menuButton, menuLabel, showContextMenu, typeAhead } from '../src/contextmenu';
import { declMap, readStyle, rules } from './css-util';

let fails = 0;
const eq = (name: string, a: unknown, b: unknown) => {
  const ok = JSON.stringify(a) === JSON.stringify(b);
  if (!ok) fails++;
  console.log(`${ok ? 'OK  ' : 'FAIL'} ${name}${ok ? '' : `\n     got ${JSON.stringify(a)}\n     exp ${JSON.stringify(b)}`}`);
};

const menus = () => doc.body.querySelectorAll('.ctx-menu');
const label = (el: FakeEl | null) => (el?.className.includes('ctx-item') ? el.children[0]?.textContent : el?.tagName === 'button' ? el.id : (el?.id ?? null));
const active = () => label(doc.activeElement);
const item = (text: string) => doc.body.querySelectorAll('.ctx-item').find((b) => b.children[0]?.textContent === text)!;

const log: string[] = [];
/** Like the „Soubor“ menu: two submenus (the bug: ← / Esc focused the first one, always). */
const fileMenu = (): MenuItem[] => [
  { label: 'Nový', action: () => log.push('new') },
  { label: 'Uložit jako', submenu: [{ label: 'Soubor…' }, { label: 'Disk…' }] },
  { label: 'Exportovat', submenu: [{ label: 'PDF', action: () => log.push(`pdf, focus ${active()}`) }, { label: 'Fountain' }] },
  { label: 'Zavřít', disabled: true },
  { label: 'Dny', submenu: [{ label: 'Zatím žádné dny', disabled: true }] },
  { label: 'Konec', action: () => log.push('end') },
];

function opener(id: string): FakeEl {
  const b = doc.createElement('button');
  b.id = id;
  doc.body.append(b);
  b.focus();
  return b;
}

async function open(items = fileMenu(), opts = {}, from = 'opener') {
  const op = opener(from);
  showContextMenu(10, 10, items, opts);
  await tick(); // the listeners are registered after the opening event
  return op;
}

/** Listeners there before any menu (the press on a menu button is watched all the time, #763). */
const base = { pointer: doc.count('pointerdown'), all: doc.count() };

async function main() {
  // Opening
  {
    const op = await open();
    eq('opens one menu, the focus on its first enabled item', [menus().length, active()], [1, 'Nový']);
    eq('items with a submenu: aria-haspopup + aria-expanded=false', [item('Exportovat').getAttribute('aria-haspopup'), item('Exportovat').getAttribute('aria-expanded')], ['menu', 'false']);
    eq('the opening event itself does not close it (listeners come a tick later)', menus().length, 1);
    key('Escape');
    eq('Esc in the root: closed, focus back on the opener, every listener removed', [menus().length, active(), win.count('keydown'), doc.count('pointerdown') - base.pointer, doc.count('scroll')], [0, 'opener', 0, 0, 0]);
    op.remove();
  }

  // Esc / ← in a submenu: only that level, focus on the item that opened it (D-099)
  {
    const op = await open();
    // Below the menu (the canvas clearing its selection, main.ts closing a panel): bubbling listeners.
    const seen: string[] = [];
    const below = (e: { key?: string }) => (e.key === 'Escape' || e.key === 'Tab') && seen.push(e.key);
    doc.addEventListener('keydown', below);
    win.addEventListener('keydown', below);
    key('ArrowDown');
    key('ArrowDown');
    eq('↓↓ -> the second submenu item', active(), 'Exportovat');
    key('ArrowRight');
    eq('→ opens the submenu and goes into it; aria-expanded=true', [menus().length, active(), item('Exportovat').getAttribute('aria-expanded')], [2, 'PDF', 'true']);
    key('Escape');
    eq('Esc in the submenu: only the submenu closes, focus on „Exportovat“ (not „Uložit jako“)', [menus().length, active(), item('Exportovat').getAttribute('aria-expanded')], [1, 'Exportovat', 'false']);
    key('ArrowRight');
    key('ArrowLeft');
    eq('← in the submenu: the same – focus on „Exportovat“', [menus().length, active()], [1, 'Exportovat']);
    key('Escape');
    eq('the next Esc closes the menu, focus on the opener (kept over the submenu Esc)', [menus().length, active()], [0, 'opener']);
    eq('Esc never reaches the element under the menu (e.g. the canvas clearing its selection)', seen, []);
    const opT = await open(fileMenu(), {}, 'opener-tab');
    key('Tab');
    eq('nor does Tab', seen, []);
    opT.remove();
    doc.removeEventListener('keydown', below);
    win.removeEventListener('keydown', below);
    op.remove();
  }

  // Enter / Space open a submenu and go into it
  {
    const op = await open();
    key('ArrowDown');
    const enter = key('Enter');
    eq('Enter on „Uložit jako“: into its submenu, no native click after it', [menus().length, active(), enter.defaultPrevented], [2, 'Soubor…', true]);
    key('Escape');
    const space = key(' ');
    eq('Space: the same', [menus().length, active(), space.defaultPrevented], [2, 'Soubor…', true]);
    closeContextMenu();
    op.remove();
  }

  // A submenu opened by the mouse while the focus stayed in the root
  {
    const op = await open();
    pointer('pointerenter', item('Exportovat'));
    eq('hover opens the submenu, the focus stays in the root', [menus().length, active()], [2, 'Nový']);
    key('Escape');
    eq('Esc closes the topmost submenu only, focus on the item that opened it', [menus().length, active()], [1, 'Exportovat']);
    pointer('pointerenter', item('Exportovat'));
    pointer('pointerenter', item('Nový'));
    eq('hovering a plain item closes the deeper submenu (collapsed again)', [menus().length, item('Exportovat').getAttribute('aria-expanded')], [1, 'false']);
    pointer('pointerenter', item('Exportovat'), 'touch');
    eq('touch does not open a submenu by hover', menus().length, 1);
    closeContextMenu();
    op.remove();
  }

  // A submenu with only disabled items
  {
    const op = await open();
    item('Dny').focus();
    key('ArrowRight');
    eq('→ on a submenu with nothing enabled: it opens, the focus stays on its item', [menus().length, active()], [2, 'Dny']);
    key('Escape');
    eq('Esc closes it, focus on its item', [menus().length, active()], [1, 'Dny']);
    closeContextMenu();
    op.remove();
  }

  // ↑ / ↓ wrap, Home / End, disabled items skipped
  {
    const op = await open();
    key('End');
    eq('End -> the last enabled item', active(), 'Konec');
    key('ArrowDown');
    eq('↓ past the end wraps to the first', active(), 'Nový');
    key('ArrowUp');
    key('ArrowUp');
    eq('↑ skips the disabled „Zavřít“', active(), 'Dny');
    key('Home');
    eq('Home -> the first', active(), 'Nový');
    closeContextMenu();
    op.remove();
  }

  // Tab closes the whole menu (also from a submenu), focus back where it was
  {
    const op = await open();
    key('ArrowDown');
    key('ArrowRight');
    const e = key('Tab');
    eq('Tab in a submenu: every level closed, focus on the opener, no native Tab out of the menu', [menus().length, active(), e.defaultPrevented], [0, 'opener', true]);
    const op2 = await open(fileMenu(), {}, 'opener2');
    key('Tab', true);
    eq('Shift+Tab: the same', [menus().length, active()], [0, 'opener2']);
    op.remove();
    op2.remove();
  }

  // A chosen item: the focus goes back first, then the action runs
  {
    log.length = 0;
    const op = await open();
    item('Exportovat').focus();
    key('ArrowRight');
    click(item('PDF'));
    eq('an item in a submenu: menu closed, the action ran with the focus already back', [menus().length, log], [0, ['pdf, focus opener']]);
    op.remove();
  }

  // Elsewhere: the focus is left alone
  {
    const op = await open();
    const other = doc.createElement('div');
    other.id = 'other';
    doc.body.append(other);
    other.focus();
    dispatch('pointerdown', other);
    eq('a press outside closes, the focus is not moved back', [menus().length, active()], [0, 'other']);
    const op3 = await open(fileMenu(), {}, 'opener3');
    dispatch('pointerdown', item('Nový'));
    eq('a press inside the menu keeps it open', menus().length, 1);
    win.fire({ type: 'blur', target: doc.body, defaultPrevented: false, stopped: false, preventDefault() {}, stopPropagation() {} }, null);
    eq('the window losing focus closes it', menus().length, 0);
    op.remove();
    op3.remove();
    other.remove();
  }

  // The opener is gone meanwhile: the fallback
  {
    const fb = doc.createElement('div');
    fb.id = 'canvas';
    doc.body.append(fb);
    const op = await open(fileMenu(), { fallbackFocus: fb }, 'card');
    op.remove();
    key('Escape');
    eq('the opener was removed (deleted card): focus on the fallback', active(), 'canvas');
    fb.remove();
  }

  // `restore` (the script: caret + selection back, D-099)
  {
    const calls: string[] = [];
    const ed = doc.createElement('div');
    ed.id = 'script';
    ed.isContentEditable = true;
    doc.body.append(ed);
    ed.focus();
    const opts = { restore: (r: string) => calls.push(`${r}, menus ${menus().length}`) };
    showContextMenu(0, 0, [{ label: 'Kopírovat', action: () => calls.push('copy') }, { label: 'Víc', submenu: [{ label: 'A' }] }], opts);
    await tick();
    key('ArrowDown');
    key('ArrowRight');
    key('Escape');
    eq('Esc in a submenu does not restore yet (the menu is still open)', calls, []);
    key('Escape');
    eq('Esc closing the menu: restore("escape") after the menu is gone', calls, ['escape, menus 0']);
    calls.length = 0;
    showContextMenu(0, 0, [{ label: 'Kopírovat', action: () => calls.push('copy') }], opts);
    await tick();
    click(item('Kopírovat'));
    eq('a chosen item: restore("item") first, then the action (copy sees the selection)', calls, ['item, menus 0', 'copy']);
    calls.length = 0;
    showContextMenu(0, 0, [{ label: 'Kopírovat' }], opts);
    await tick();
    dispatch('pointerdown', doc.body);
    eq('a press elsewhere: no restore', calls, []);
    showContextMenu(0, 0, [{ label: 'Kopírovat' }], opts);
    await tick();
    key('Tab');
    eq('Tab: restore like Esc', calls, ['escape, menus 0']);
    calls.length = 0;
    ed.focus();
    showContextMenu(0, 0, [{ label: 'Kopírovat' }]);
    await tick();
    key('Escape');
    eq('without restore the focus is never put into a contenteditable (its caret could move)', [active() === 'script', calls], [false, []]);
    ed.remove();
  }

  // A new menu replaces an open one; the focus returns to the element before both
  {
    const op = await open(fileMenu(), {}, 'first');
    showContextMenu(0, 0, [{ label: 'Jiné' }]);
    await tick();
    eq('a second menu replaces the first', [menus().length, active()], [1, 'Jiné']);
    key('Escape');
    eq('Esc: back on the element focused before the first menu', active(), 'first');
    eq('no listener left behind', [win.count(), doc.count() - base.all], [0, 0]);
    op.remove();
  }

  // #131: every menu is named
  {
    const op = opener('file');
    op.textContent = 'Soubor';
    op.setAttribute('aria-label', 'Soubor (Nový, Otevřít, Uložit jako …)');
    showContextMenu(0, 0, fileMenu());
    await tick();
    eq('the root menu is named by the opening button\'s visible word', menus()[0].getAttribute('aria-label'), 'Soubor');
    closeContextMenu();
    op.focus();
    showContextMenu(0, 24, fileMenu()); // below the button, like every button menu (r.bottom + 4)
    await tick();
    eq('opened just below the focused button: named by it', menus()[0].getAttribute('aria-label'), 'Soubor');
    key('ArrowDown');
    key('ArrowDown');
    key('ArrowRight');
    eq('a submenu is named by its item', menus()[1].getAttribute('aria-label'), 'Exportovat');
    closeContextMenu();
    op.focus();
    showContextMenu(0, 0, fileMenu(), { label: 'Kartička' });
    await tick();
    eq('an explicit name wins', menus()[0].getAttribute('aria-label'), 'Kartička');
    closeContextMenu();
    op.focus();
    showContextMenu(600, 500, fileMenu());
    await tick();
    eq('a right click elsewhere while the button keeps the focus: not named by it', menus()[0].getAttribute('aria-label'), 'Nabídka');
    closeContextMenu();
    op.remove();
    const div = doc.createElement('div');
    doc.body.append(div);
    div.focus();
    showContextMenu(0, 0, fileMenu());
    await tick();
    eq('opened from no button (a card, the script): „Nabídka“', menus()[0].getAttribute('aria-label'), 'Nabídka');
    closeContextMenu();
    div.remove();
    const b = (text: string, aria: string | null = null) => ({ tagName: 'BUTTON', textContent: text, getAttribute: () => aria });
    const card = { tagName: 'BUTTON', textContent: 'Můj filmC:/cesta', getAttribute: () => null, children: [{ textContent: 'Můj film' }, { textContent: 'C:/cesta' }] };
    eq('menuLabel: a button made of parts is named by its first part', menuLabel(card), 'Můj film');
    eq('menuLabel: decorative arrow dropped, symbol-only = its explanation, none = „Nabídka“', [menuLabel(b('Struktura ▾')), menuLabel(b('⋯', 'Další akce')), menuLabel(b('⋯')), menuLabel(null)], ['Struktura', 'Další akce', 'Nabídka', 'Nabídka']);
  }

  // #131: type-ahead
  {
    const op = await open();
    const hit = key('e');
    eq('a letter: the next item starting with it (the key is used)', [active(), hit.defaultPrevented], ['Exportovat', true]);
    const ctrl = [key('k', false, { ctrlKey: true }), key('k', false, { metaKey: true }), key('k', false, { altKey: true })];
    eq('with Ctrl / Cmd / Alt it is a shortcut, not a search', [active(), ctrl.map((x) => x.defaultPrevented)], ['Exportovat', [false, false, false]]);
    key('K');
    eq('upper case is the same', active(), 'Konec');
    key('n');
    eq('cyclic: past the end from the start', active(), 'Nový');
    key('z');
    eq('only a disabled item starts with it: the focus stays', active(), 'Nový');
    const e = key('x');
    eq('no item: nothing happens, the key is not swallowed', [active(), e.defaultPrevented, menus().length], ['Nový', false, 1]);
    item('Exportovat').focus();
    key('ArrowRight');
    key('f');
    eq('in a submenu: searches that submenu', [menus().length, active()], [2, 'Fountain']);
    key('Escape');
    key('Escape');
    op.remove();
    eq('typeAhead: the next one after the current, cyclic; diacritics ignored', [typeAhead(['Nový', 'Uložit', 'Účty'], 1, 'u'), typeAhead(['Nový', 'Uložit', 'Účty'], 2, 'ú'), typeAhead(['A', 'B'], 0, ' ')], [2, 1, -1]);
  }

  // #131: hovering the item of an open submenu keeps it (and the focus in it)
  {
    const op = await open();
    item('Exportovat').focus();
    key('ArrowRight');
    const sub = menus()[1];
    pointer('pointerenter', item('Exportovat'));
    eq('the open submenu is not rebuilt, the focus stays in it', [menus().length, menus()[1] === sub, active()], [2, true, 'PDF']);
    pointer('pointerenter', item('Uložit jako'));
    eq('hovering another submenu item opens that one', [menus().length, menus()[1].getAttribute('aria-label')], [2, 'Uložit jako']);
    closeContextMenu();
    op.remove();
  }

  // #131: a menu button given as `opener` (WebKit does not focus a clicked button)
  {
    const other = opener('elsewhere'); // the focus stays on another element, as after a click in Safari
    const mb = doc.createElement('button');
    const asOpener = mb as unknown as HTMLElement;
    mb.id = 'menu-button';
    mb.textContent = 'Soubor';
    doc.body.append(mb);
    showContextMenu(0, 24, fileMenu(), { opener: asOpener });
    await tick();
    eq('named by its opener (not by the focused element)', menus()[0].getAttribute('aria-label'), 'Soubor');
    eq('the opener is a menu button, expanded while open', [mb.getAttribute('aria-haspopup'), mb.getAttribute('aria-expanded')], ['menu', 'true']);
    key('ArrowDown');
    key('ArrowRight');
    key('Escape');
    eq('closing a submenu does not collapse the opener', mb.getAttribute('aria-expanded'), 'true');
    key('Escape');
    eq('Esc: collapsed, the focus on the opener', [mb.getAttribute('aria-expanded'), active()], ['false', 'menu-button']);
    other.focus();
    showContextMenu(0, 24, fileMenu(), { opener: asOpener });
    await tick();
    dispatch('pointerdown', doc.body);
    eq('closed by a click elsewhere: collapsed too, the focus not pulled back to it', [mb.getAttribute('aria-expanded'), active() === 'menu-button'], ['false', false]);
    showContextMenu(0, 24, fileMenu(), { opener: asOpener, label: 'Účet' });
    await tick();
    eq('an explicit label still wins', menus()[0].getAttribute('aria-label'), 'Účet');
    closeContextMenu();
    eq('closed by code: collapsed', mb.getAttribute('aria-expanded'), 'false');
    mb.remove();
    other.remove();
  }

  // #136: menu buttons – announced from the start, a second press closes, one replaces another,
  // an item collapses before its action, a menu without an opener leaves buttons alone
  {
    const mk = (id: string, text: string) => {
      const b = doc.createElement('button');
      b.id = id;
      b.textContent = text;
      doc.body.append(b);
      return b;
    };
    const a = mk('btn-a', 'Více ▾');
    const b = mk('btn-b', 'Struktura ▾');
    const A = a as unknown as HTMLElement;
    const B = b as unknown as HTMLElement;
    eq('menuButton: a collapsed menu button before its first menu', [menuButton(A) === A, a.getAttribute('aria-haspopup'), a.getAttribute('aria-expanded')], [true, 'menu', 'false']);
    a.focus();
    showContextMenu(0, 24, fileMenu(), { opener: A });
    await tick();
    pointer('pointerdown', a);
    eq('pressing its own button does not close it on pointerdown (the click toggles)', [menus().length, a.getAttribute('aria-expanded')], [1, 'true']);
    showContextMenu(0, 24, fileMenu(), { opener: A });
    eq('the second press closes it, the focus on the button', [menus().length, a.getAttribute('aria-expanded'), active()], [0, 'false', 'btn-a']);
    showContextMenu(0, 24, fileMenu(), { opener: A });
    await tick();
    showContextMenu(0, 24, fileMenu(), { opener: B });
    await tick();
    eq('another button opens its menu over it: the first collapsed, the second expanded', [menus().length, a.getAttribute('aria-expanded'), b.getAttribute('aria-expanded'), menus()[0].getAttribute('aria-label')], [1, 'false', 'true', 'Struktura']);
    log.length = 0;
    click(item('Nový'));
    eq('an item: collapsed and the focus on its button before the action', [b.getAttribute('aria-expanded'), active(), log], ['false', 'btn-b', ['new']]);
    eq('the first button untouched since', a.getAttribute('aria-expanded'), 'false');
    // returnFocus next to opener: returnFocus wins (conflicts' bulk button passes both).
    const back = opener('back');
    showContextMenu(0, 24, fileMenu(), { opener: A, returnFocus: back as unknown as HTMLElement });
    await tick();
    key('Escape');
    eq('returnFocus wins over opener', active(), 'back');
    // A right click elsewhere while a menu button has the focus: that button is no opener.
    a.focus();
    showContextMenu(600, 400, fileMenu());
    await tick();
    eq('a menu without an opener does not expand the focused button', a.getAttribute('aria-expanded'), 'false');
    closeContextMenu();
    // The opener removed while its menu is open (a re-rendered toolbar): Esc goes to the fallback.
    const fb = opener('fallback');
    showContextMenu(0, 24, fileMenu(), { opener: B, fallbackFocus: fb as unknown as HTMLElement });
    await tick();
    b.remove();
    key('Escape');
    eq('a vanished opener: the focus on the fallback', [menus().length, active()], [0, 'fallback']);
    // At the bottom of the window the menu opens above its button, not over it.
    a.rect = { left: 0, top: 760 };
    showContextMenu(0, 784, fileMenu(), { opener: A });
    eq('no room below: above the button (760 − 20 − 4)', menus()[0].style.top, '736px');
    closeContextMenu();
    a.rect = { left: 0, top: 100 };
    showContextMenu(0, 124, fileMenu(), { opener: A });
    eq('room below: below the button', menus()[0].style.top, '124px');
    closeContextMenu();
    showContextMenu(0, 784, fileMenu());
    eq('a context menu without a button is only pushed into the window', menus()[0].style.top, '772px');
    closeContextMenu();
    // A submenu stays beside its item (only a menu button's own menu goes above it).
    showContextMenu(0, 24, fileMenu());
    await tick();
    item('Exportovat').rect = { left: 0, top: 780 };
    item('Exportovat').focus();
    key('ArrowRight');
    eq('a submenu low in the window: pushed in beside its item, not above it', menus()[1].style.top, '772px');
    closeContextMenu();
    // A right click at a focused plain button: that button is not made a menu button.
    const plain = mk('plain', 'Kopírovat');
    plain.focus();
    showContextMenu(10, 10, fileMenu());
    await tick();
    key('Escape');
    eq('a context menu at a focused plain button: no aria-expanded added to it', plain.getAttribute('aria-expanded'), null);
    plain.remove();
    a.remove();
    back.remove();
    fb.remove();
  }

  // A menu taller than the window (#483): capped at the window, scrolls inside; a scroll inside closes
  // only its submenus (they no longer sit beside their items), a scroll elsewhere the whole menu.
  {
    const css = rules(readStyle('contextmenu.css')).find((r) => r.path.join(' ') === '.ctx-menu');
    eq('.ctx-menu scrolls inside itself (overflow-y: auto)', declMap(css?.body ?? '').get('overflow-y'), 'auto');
    const d = declMap(css?.body ?? '');
    eq('.ctx-menu: the cap includes its padding and border (box-sizing: border-box), the width as before (190 + 2 × 4 + 2 × 1)', [d.get('box-sizing'), d.get('min-width')], ['border-box', '200px']);
    eq('.ctx-menu: a scroll at its end does not go on to the page (which would close it)', d.get('overscroll-behavior'), 'contain');
    eq('.ctx-menu: never wider than the window, a long label wraps (#582)', [d.get('max-width'), declMap(rules(readStyle('contextmenu.css')).find((r) => r.path.join(' ') === '.ctx-item > span:first-child')?.body ?? '').get('overflow-wrap')], ['calc(100vw - 16px)', 'anywhere']);
    const op = await open();
    eq('the menu is never taller than the window (800 − 2 × 8)', menus()[0].style.maxHeight, '784px');
    item('Exportovat').focus();
    key('ArrowRight');
    eq('its submenu too', menus()[1].style.maxHeight, '784px');
    dispatch('scroll', menus()[1]);
    eq('a scroll inside the submenu keeps both menus', [menus().length, active()], [2, 'PDF']);
    dispatch('scroll', menus()[0]);
    eq('a scroll inside the root: the submenu closes, the focus back on its item, the menu stays', [menus().length, active(), item('Exportovat').getAttribute('aria-expanded')], [1, 'Exportovat', 'false']);
    pointer('pointerenter', item('Uložit jako'));
    eq('a submenu opened by the mouse', menus().length, 2);
    dispatch('scroll', menus()[0]);
    eq('the root scrolled: that submenu closes, the focus stays on the root item', [menus().length, active()], [1, 'Exportovat']);
    dispatch('scroll', menus()[0]);
    eq('a scroll inside the root alone keeps it open', menus().length, 1);
    dispatch('scroll', doc.body);
    eq('a scroll elsewhere closes the menu', menus().length, 0);
    op.remove();
    // Three levels: a scroll closes every level above the scrolled one; the focus back in the scrolled one.
    const deep = (): MenuItem[] => [{ label: 'Hloubka', submenu: [{ label: 'Druhá', submenu: [{ label: 'Třetí' }] }, { label: 'Vedle' }] }, { label: 'Konec' }];
    const op3 = await open(deep(), {}, 'opener-3');
    key('ArrowRight');
    key('ArrowRight');
    eq('three levels open by the keyboard, the focus in the third', [menus().length, active()], [3, 'Třetí']);
    dispatch('scroll', menus()[0]);
    eq('the root scrolled, the focus in the third level: one menu left, the focus on the root item', [menus().length, active(), item('Hloubka').getAttribute('aria-expanded')], [1, 'Hloubka', 'false']);
    key('ArrowRight');
    pointer('pointerenter', item('Druhá'));
    eq('the third level opened by the mouse, the focus in the second', [menus().length, active()], [3, 'Druhá']);
    dispatch('scroll', menus()[1]);
    eq('the second level scrolled: only the third closes, the focus stays', [menus().length, active()], [2, 'Druhá']);
    pointer('pointerenter', item('Druhá'));
    dispatch('scroll', menus()[0]);
    eq('the root scrolled, the focus in the second level: one menu left, the focus on the root item', [menus().length, active()], [1, 'Hloubka']);
    closeContextMenu();
    op3.remove();
    const h = win.innerHeight;
    win.innerHeight = 600;
    showContextMenu(10, 10, fileMenu());
    eq('a smaller window: a lower cap (600 − 16)', menus()[0].style.maxHeight, '584px');
    closeContextMenu();
    win.innerHeight = h;
  }

  // The menu of a button that fits neither below it nor above it (#796) never covers the button: lower, scrolled
  // inside, or next to it. A taller window and a right click: as before.
  {
    const H = win.innerHeight;
    const W = win.innerWidth;
    const b = opener('btn-file');
    const B = b as unknown as HTMLElement;
    const make = doc.createElement;
    /** Opens a menu whose content is `tall` px high; [left, top, the height it has]. */
    const place = (x: number, y: number, tall: number, opts: object = { opener: B }) => {
      doc.createElement = (tag: string) => Object.assign(new FakeEl(tag), tag === 'div' ? { tall } : {});
      showContextMenu(x, y, fileMenu(), opts);
      doc.createElement = make;
      const m = menus()[0];
      return [parseFloat(m.style.left), parseFloat(m.style.top), m.offsetHeight];
    };
    win.innerHeight = 750;
    b.rect = { left: 40, top: 60 }; // (its bottom: 80)
    eq('#796 „Soubor“ in a low window: stays under its button, lower (750 − 8 − 84)', place(40, 84, 720), [40, 84, 658]);
    await tick();
    eq('#796 … the focus on the first item', active(), 'Nový');
    key('End');
    eq('#796 … the last item reached by the keyboard', active(), 'Konec');
    dispatch('scroll', menus()[0]);
    eq('#796 … scrolled inside: stays open', menus().length, 1);
    pointer('pointerdown', b);
    showContextMenu(40, 84, fileMenu(), { opener: B });
    eq('#796 … the second press on the button closes it', [menus().length, active()], [0, 'btn-file']);
    const at = (x: number, y: number, tall: number, opts?: object) => {
      const r = place(x, y, tall, opts);
      closeContextMenu();
      return r;
    };
    eq('#796 it just fits below: as before', at(40, 84, 658), [40, 84, 658]);
    eq('#796 a taller window: as before', ((win.innerHeight = 900), at(40, 84, 720)), [40, 84, 720]);
    win.innerHeight = 750;
    b.rect = { left: 40, top: 600 };
    eq('#796 more room above: above the button, lower (600 − 4 − 8)', at(40, 624, 720), [40, 8, 588]);
    eq('#796 it just fits above: as before', at(40, 624, 588), [40, 8, 588]);
    eq('#796 opened upwards (the status bar): above too', at(40, 596, 720), [40, 8, 588]);
    b.rect = { left: 40, top: 100 };
    eq('#796 … opened upwards near the top of the window: under the button', at(40, 96, 720), [40, 124, 618]);
    b.rect = { left: 40, top: 60 };
    eq('#796 a right click on the button: only pushed into the window, as before', at(50, 70, 720), [50, 22, 720]);
    eq('#796 … at its very top edge too', at(50, 60, 720), [50, 22, 720]);
    b.rect = { left: 40, top: 60.4 };
    eq('#796 … at an edge within a pixel (125 %)', at(50, 60, 720), [50, 22, 720]);
    b.rect = { left: 40, top: 30 };
    eq('#796 opened upwards, no room above but enough below: whole under the button, not over it', at(40, 26, 40), [40, 54, 40]);
    b.rect = { left: 1160, top: 60 };
    eq('#796 lower at the right edge: its scrollbar is in the window too (1280 − 8 − 115)', at(1160, 84, 720), [1157, 84, 658]);
    b.rect = { left: 40, top: 60 };
    eq('#796 a menu without a button: only pushed into the window, as before', at(40, 84, 720, {}), [40, 22, 720]);
    win.innerHeight = 200;
    b.rect = { left: 40, top: 38 };
    eq('#796 room for a few items (130) under it: stays there', at(40, 62, 150), [40, 62, 130]);
    b.rect = { left: 40, top: 50 };
    eq('#796 opened upwards, whole in the little room below (118): there, not next to it', at(40, 46, 40), [40, 74, 40]);
    b.rect = { left: 40, top: 58 };
    eq('#796 less (110): next to the button', at(40, 82, 150), [144, 42, 150]);
    b.rect = { left: 40, top: 90 };
    eq('#796 hardly any room below or above: next to the button, whole', at(40, 114, 150), [144, 42, 150]);
    b.rect = { left: 1160, top: 90 };
    eq('#796 … no room on the right: on its left', at(1160, 114, 150), [1056, 42, 150]);
    win.innerWidth = 200;
    b.rect = { left: 40, top: 80 };
    eq('#796 … no room beside it either: under it, lower', at(40, 104, 150), [40, 104, 88]);
    win.innerHeight = H;
    win.innerWidth = W;
    b.remove();
  }

  // Opened from a modal dialog (#348): the menu goes into the dialog – the page under a modal is inert.
  {
    const dlg = doc.createElement('dialog');
    doc.body.append(dlg);
    const b = doc.createElement('button');
    b.id = 'in-dialog';
    dlg.append(b);
    (b as unknown as { closest: (s: string) => FakeEl | null }).closest = (sel: string) => (sel === 'dialog[open]' ? dlg : null);
    b.focus();
    showContextMenu(10, 10, fileMenu());
    await tick();
    eq('a menu opened from a dialog is inside the dialog', menus().map((m) => m.parentNode === dlg), [true]);
    item('Uložit jako').focus();
    key('ArrowRight');
    eq('its submenu too', menus().map((m) => m.parentNode === dlg), [true, true]);
    closeContextMenu();
    dlg.remove();
  }

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
  process.exit(fails ? 1 : 0);
}

void main();
