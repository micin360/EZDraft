/**
 * The notification centre (#357, D-182): a panel under the bell of the top bar – the tabs „Vše“ and „Zmínky a
 * odpovědi“, a notification opens its place (the chat, a note, a card, the tasks), „Označit vše jako přečtené“
 * (with „Vrátit“), and how the project notifies („Upozorňovat: Na vše / Jen zmínky a odpovědi / Ztlumeno“).
 * Esc or a click outside closes it. Only in the app – nothing goes out of it.
 */
import { formatDate } from './identity';
import { isPersonal, kindText, MUTE_LABELS, type MuteLevel, type Notif } from './notify';

export interface NotifyViewHost {
  /** This build has no cloud (#668). */
  noCloud?: boolean;
  list(): readonly Notif[];
  unread(n: Notif): boolean;
  mute(): MuteLevel;
  setMute(m: MuteLevel): void;
  /** Why nothing can be marked or muted now (the project has no key), else null. */
  blocked?(): string | null;
  /** Marks all read; returns how to take it back (null = nothing was unread). */
  readAll(): (() => void) | null;
  open(n: Notif): void;
  progress(): void;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

const MUTES: MuteLevel[] = ['all', 'mine', 'none'];

export class NotifyView {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private tabs: HTMLButtonElement[];
  private tab: 'all' | 'mine' = 'all';
  private readBtn: HTMLButtonElement;
  private muteSel: HTMLSelectElement;
  private undoRead: (() => void) | null = null;
  private undoTimer = 0;
  private anchor: HTMLElement | null = null;

  constructor(private host: NotifyViewHost) {
    const el = (this.el = h('div', 'notify-pop'));
    el.id = 'notify-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-labelledby', 'notify-title');
    el.hidden = true;
    const head = h('div', 'notify-head');
    const title = h('h2', '', 'Oznámení');
    title.id = 'notify-title';
    this.readBtn = h('button', 'btn notify-read', 'Označit vše jako přečtené');
    this.readBtn.type = 'button';
    this.readBtn.addEventListener('click', () => this.onRead());
    head.append(title, this.readBtn);
    const tabs = h('div', 'notify-tabs');
    tabs.setAttribute('role', 'tablist');
    this.tabs = (['all', 'mine'] as const).map((k) => {
      const b = h('button', 'notify-tab', k === 'all' ? 'Vše' : 'Zmínky a odpovědi');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.id = `notify-tab-${k}`;
      b.setAttribute('aria-controls', 'notify-list');
      b.addEventListener('click', () => this.setTab(k));
      b.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          e.preventDefault();
          this.setTab(this.tab === 'all' ? 'mine' : 'all');
          this.tabs[this.tab === 'all' ? 0 : 1].focus();
        }
      });
      return b;
    });
    tabs.append(...this.tabs);
    this.body = h('ul', 'notify-list');
    this.body.id = 'notify-list';
    this.body.setAttribute('role', 'tabpanel');
    const foot = h('div', 'notify-foot');
    const lab = h('label', 'notify-mute');
    lab.append(document.createTextNode('Upozorňovat: '));
    this.muteSel = h('select');
    for (const m of MUTES) {
      const o = h('option', '', MUTE_LABELS[m]);
      o.value = m;
      this.muteSel.append(o);
    }
    this.muteSel.title = 'Co tento projekt počítá na zvonečku a ohlásí hláškou (oznámení se v seznamu ukládají vždy)';
    this.muteSel.addEventListener('change', () => this.host.setMute(this.muteSel.value as MuteLevel));
    lab.append(this.muteSel);
    const prog = h('button', 'btn notify-progress', 'Přehled postupu…');
    prog.type = 'button';
    prog.addEventListener('click', () => {
      this.close(false);
      this.host.progress();
    });
    foot.append(lab, prog);
    el.append(head, tabs, this.body, foot);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (this.el.hidden) return;
      const t = e.target as Node;
      if (!this.el.contains(t) && !this.anchor?.contains(t)) this.close(false);
    });
    window.addEventListener('resize', () => {
      if (this.isOpen) this.place();
    });
    document.body.append(el);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  toggle(anchor: HTMLElement) {
    if (this.isOpen) this.close();
    else this.open(anchor);
  }

  open(anchor: HTMLElement) {
    this.anchor = anchor;
    anchor.setAttribute('aria-expanded', 'true');
    this.el.hidden = false;
    this.render();
    this.place();
    this.tabs[this.tab === 'all' ? 0 : 1].focus();
  }

  /** Under the bell, its right edge at the bell's; never past the window's edges (as contextmenu.ts, #582). */
  private place() {
    if (!this.anchor) return;
    const r = this.anchor.getBoundingClientRect();
    const w = this.el.offsetWidth;
    // The bell hidden meanwhile (the bars tucked away in Režim soustředění): the panel stays where it is, inside the window.
    const shown = r.width > 0;
    const left = Math.min(shown ? r.right - w : parseFloat(this.el.style.left) || 0, window.innerWidth - w - 8);
    this.el.style.left = `${Math.max(8, Math.round(left))}px`;
    if (shown) this.el.style.top = `${Math.round(r.bottom + 4)}px`;
  }

  close(focusBack = true) {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.anchor?.setAttribute('aria-expanded', 'false');
    if (focusBack) this.anchor?.focus();
  }

  refresh() {
    if (this.isOpen) this.render();
  }

  /** „Vrátit“ no longer applies (another account signed in – #594). */
  forgetUndo() {
    this.undoRead = null;
    window.clearTimeout(this.undoTimer);
  }

  private setTab(k: 'all' | 'mine') {
    this.tab = k;
    this.render();
  }

  private onRead() {
    if (this.undoRead) {
      // „Vrátit“: the marks as they were before.
      const u = this.undoRead;
      this.undoRead = null;
      window.clearTimeout(this.undoTimer);
      u();
      this.render();
      return;
    }
    const undo = this.host.readAll();
    if (undo) {
      this.undoRead = undo;
      window.clearTimeout(this.undoTimer);
      this.undoTimer = window.setTimeout(() => {
        this.undoRead = null;
        this.render();
      }, 10_000);
    }
    this.render();
    this.readBtn.focus();
  }

  private render() {
    this.tabs.forEach((b, i) => {
      const on = (i === 0) === (this.tab === 'all');
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
    });
    this.body.setAttribute('aria-labelledby', `notify-tab-${this.tab}`);
    this.muteSel.value = this.host.mute();
    const all = this.host.list();
    const list = this.tab === 'all' ? all : all.filter(isPersonal);
    const unread = all.filter((n) => this.host.unread(n)).length;
    this.readBtn.textContent = this.undoRead ? 'Vrátit' : 'Označit vše jako přečtené';
    const why = this.host.blocked?.() ?? null;
    this.readBtn.title = why && !this.undoRead ? why : this.undoRead ? 'Vrátit oznámení mezi nepřečtená, jak byla' : `Označit všechna oznámení tohoto projektu jako přečtená${this.host.noCloud ? '' : ' (ve všech vašich zařízeních po přihlášení)'}`;
    this.readBtn.disabled = !this.undoRead && (!!why || !unread);
    const items = list.map((n) => {
      const li = h('li');
      const b = h('button', 'notify-item');
      b.type = 'button';
      if (this.host.unread(n)) b.classList.add('unread');
      const top = h('span', 'notify-top');
      top.append(h('strong', '', n.who || 'Někdo'), document.createTextNode(` ${kindText(n)}`));
      const when = h('time', 'notify-time', formatDate(new Date(n.at).toISOString()));
      b.append(top, h('span', 'notify-text', n.text), when);
      b.setAttribute('aria-label', `${this.host.unread(n) ? 'Nepřečtené: ' : ''}${n.who || 'Někdo'} ${kindText(n)}: ${n.text}, ${when.textContent}`);
      b.addEventListener('click', () => {
        this.close(false);
        this.host.open(n);
      });
      li.append(b);
      return li;
    });
    if (!items.length) {
      const li = h('li', 'notify-empty', this.tab === 'all' ? 'Žádná oznámení v tomto projektu.' : 'Žádné zmínky ani odpovědi.');
      items.push(li);
    }
    this.body.replaceChildren(...items);
  }
}
