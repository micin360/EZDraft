/**
 * The chat panel (#357, D-182): the project's messages with their author and time, a reply with a quotation
 * (a click on the quotation goes to the message), deleting (the author, the owner anyone's – D-182 Q2), and
 * mentions with suggestions (@jméno, @všichni). A panel at the right edge over every workspace (not modal).
 *
 * Keys (in the tooltips and the palette): Enter sends, Shift+Enter a new line, ↑ / ↓ on the messages,
 * Alt+R replies to the message chosen, Alt+Delete deletes it, Ctrl/⌘+Z / Ctrl/⌘+Y outside the text box =
 * Zpět / Znovu of the chat, Esc closes the panel (or the suggestions, or the reply).
 */
import { showNote } from './announce';
import { cleanQuote, type ChatMessage, type ChatQuote } from './chatdata';
import { draftChanged } from './draftsignal';
import { insertMention, mentionAt, mentionChoices, mentionParts, quoteOf } from './chat';
import { captureFocus, returnFocus, writtenIn, type FocusReturn } from './focusreturn';
import { formatDate } from './identity';
import { shortcutLetter } from './keys';
import { afterClick } from './leftbehind';

export interface ChatViewHost {
  messages(): readonly ChatMessage[];
  /** null = may write; else why not (read-only, a reader of a shared project …). */
  writeBlocked(): string | null;
  mine(m: ChatMessage): boolean;
  canDelete(m: ChatMessage): boolean;
  /** Names for the mentions (people of the project, without me). */
  names(): string[];
  /** Sends; false = not sent (said by the host). */
  send(text: string, quote: ChatQuote | null): Promise<boolean>;
  remove(id: string): void;
  undo(): void;
  redo(): void;
  /** The panel shows the messages now (the chat's notifications are read). */
  seen(): void;
  closed(): void;
}

export const CHAT_KEYS = { reply: 'Alt+R', del: 'Alt+Delete', send: 'Enter', undo: 'Ctrl+Z', redo: 'Ctrl+Y' } as const;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** What moves the page's place in the window. */
const BARS = ['main', 'lock-banner', 'trash-banner', 'news-banner', 'notice'];
/** What is written in is seen even when the bars and the keyboard of a small phone leave less: only then the panel lies over a bar. */
const WRITING_H = 96;
/** One suggested name. */
const SUGG_MIN_H = 34;

export class ChatView {
  readonly el: HTMLElement;
  private list: HTMLOListElement;
  private empty: HTMLElement;
  private lock: HTMLElement;
  private quoteBox: HTMLElement;
  private input: HTMLTextAreaElement;
  private sendBtn: HTMLButtonElement;
  private sugg: HTMLUListElement;
  private quote: ChatQuote | null = null;
  /** The message chosen with ↑ / ↓ (its id). */
  private current = '';
  private choices: string[] = [];
  private choice = 0;
  private returnTo: FocusReturn | null = null;
  private shownSig = '';
  /** The bars around the page come and go (#819). */
  private sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());

  constructor(private host: ChatViewHost) {
    const el = (this.el = h('aside', 'chat-panel'));
    el.id = 'chat-panel';
    el.hidden = true;
    el.setAttribute('aria-labelledby', 'chat-title');
    const head = h('div', 'chat-head');
    const title = h('h2', '', 'Chat');
    title.id = 'chat-title';
    const close = h('button', 'btn icon-only chat-close', '×');
    close.type = 'button';
    close.setAttribute('aria-label', 'Zavřít chat (Esc)');
    close.title = 'Zavřít chat (Esc)';
    close.addEventListener('click', () => this.close());
    head.append(title, close);
    this.lock = h('p', 'chat-lock');
    this.lock.hidden = true;
    this.list = h('ol', 'chat-list');
    this.list.setAttribute('role', 'log');
    this.list.setAttribute('aria-label', 'Zprávy');
    this.list.setAttribute('aria-live', 'polite');
    this.empty = h('p', 'chat-empty', 'Zatím žádné zprávy. Zprávy uvidí všichni, kdo mají projekt – ve sdíleném projektu hned, jinak se souborem projektu.');
    const form = h('form', 'chat-form');
    this.quoteBox = h('div', 'chat-quote-box');
    this.quoteBox.hidden = true;
    this.input = h('textarea', 'chat-input');
    this.input.rows = 2;
    this.input.placeholder = 'Napište zprávu… (Enter odešle, Shift+Enter nový řádek, @ zmíní)';
    this.input.setAttribute('aria-label', 'Zpráva');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.setAttribute('aria-controls', 'chat-sugg');
    this.sugg = h('ul', 'chat-sugg');
    this.sugg.id = 'chat-sugg';
    this.sugg.setAttribute('role', 'listbox');
    this.sugg.setAttribute('aria-label', 'Zmínit');
    this.sugg.hidden = true;
    this.sendBtn = h('button', 'btn primary chat-send', 'Odeslat');
    this.sendBtn.type = 'submit';
    this.sendBtn.title = 'Odeslat (Enter)';
    form.append(this.quoteBox, this.sugg, this.input, this.sendBtn);
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.submit();
    });
    this.input.addEventListener('keydown', (e) => this.onInputKey(e));
    this.input.addEventListener('input', () => {
      this.suggest();
      draftChanged();
    });
    this.input.addEventListener('focus', () => this.place());
    this.input.addEventListener('blur', () => setTimeout(() => afterClick(() => this.place()), 0)); // (a tap on a button comes first)
    this.input.addEventListener('blur', () => setTimeout(() => this.hideSugg(), 150));
    el.append(head, this.lock, this.list, this.empty, form);
    el.addEventListener('keydown', (e) => this.onKey(e));
    // Written elsewhere meanwhile, then back to the chat or its button: closing it returns there (#763).
    document.addEventListener('pointerdown', () => {
      const a = document.activeElement;
      if (this.isOpen && writtenIn(a) && !el.contains(a) && !a.closest('dialog')) this.returnTo = captureFocus(document, false);
    }, true);
    document.body.append(el);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  open(focus = true) {
    if (!this.isOpen) {
      this.returnTo = this.el.contains(document.activeElement) ? null : captureFocus(document, false);
      this.place();
      this.el.hidden = false;
      for (const id of BARS) {
        const bar = document.getElementById(id);
        if (bar) this.sizes?.observe(bar);
      }
      document.body.classList.add('chat-open');
    }
    this.shownSig = '';
    this.render();
    this.scrollEnd();
    this.host.seen();
    if (focus) (this.input.disabled ? this.list : this.input).focus();
  }

  /** Over the page only, never over the bars above it (another window edits, the Drive trash), the messages and the status bar (#819). */
  private place() {
    const page = document.getElementById('main')?.getBoundingClientRect();
    if (!page) return;
    // (In the focus mode the status bar lies over the page.)
    const sb = document.getElementById('statusbar')?.getBoundingClientRect();
    const end = sb?.height ? Math.min(page.bottom, sb.top) : page.bottom;
    const writing = document.activeElement === this.input && !this.input.disabled;
    const top = writing ? Math.min(page.top, Math.max(0, end - WRITING_H)) : page.top;
    const at = [`${Math.round(top)}px`, `${Math.max(0, Math.round(window.innerHeight - end))}px`];
    if (this.el.style.top === at[0] && this.el.style.bottom === at[1]) return;
    [this.el.style.top, this.el.style.bottom] = at;
    if (writing) this.input.scrollIntoView?.({ block: 'nearest' });
    this.fitSugg();
  }

  close() {
    if (!this.isOpen) return;
    this.sizes?.disconnect();
    this.el.hidden = true;
    document.body.classList.remove('chat-open');
    this.hideSugg();
    this.host.closed();
    const back = this.returnTo;
    this.returnTo = null;
    returnFocus(back);
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.open();
  }

  /** The project changed (a message arrived, Zpět, another project): redrawn when open; typing is kept. */
  refresh() {
    if (!this.isOpen) return;
    this.place();
    const atEnd = this.list.scrollHeight - this.list.scrollTop - this.list.clientHeight < 40;
    const had = this.el.contains(document.activeElement);
    this.render();
    if (atEnd) this.scrollEnd();
    // A redraw removed the focused button (Smazat): the focus stays in the chat, so Ctrl+Z there is the chat's.
    if (had && !this.el.contains(document.activeElement)) (this.item(this.current) ?? this.input).focus();
    if (document.hasFocus()) this.host.seen();
  }

  /** Whether a message is written and not sent. */
  get unsent(): boolean {
    return !!this.input.value.trim();
  }

  /** The message being written, with what it replies to; null = none. */
  get draft(): { t: string; q?: ChatQuote } | null {
    return this.unsent ? { t: this.input.value, ...(this.quote ? { q: this.quote } : {}) } : null;
  }
  /** One kept in the device is back in its field (#827). False = another one is being written. */
  putDraft(d: { t: string; q?: unknown }): boolean {
    if (this.unsent) return this.input.value === d.t;
    this.input.value = d.t;
    this.quote ??= cleanQuote(d.q);
    this.renderQuote();
    return true;
  }

  /** Another project: the reply and the text being written belong to the previous one. Or another account. */
  reset() {
    this.quote = null;
    this.input.value = '';
    this.renderQuote();
    draftChanged();
    this.current = '';
    this.shownSig = '';
    this.refresh();
  }

  /** Goes to a message (a notification, a quotation): shown, chosen and focused. */
  reveal(id: string) {
    this.open(false);
    const li = this.item(id);
    if (!li) return this.input.focus();
    this.choose(id);
    li.scrollIntoView({ block: 'center' });
    li.classList.add('chat-flash');
    setTimeout(() => li.classList.remove('chat-flash'), 1600);
  }

  /** Starts a reply to a message (the quotation over the box). */
  replyTo(id: string) {
    const m = this.host.messages().find((x) => x.id === id);
    if (!m || m.del) return;
    if (this.host.writeBlocked()) return;
    this.quote = quoteOf(m);
    this.renderQuote();
    draftChanged();
    this.input.focus();
  }

  /** The message chosen with ↑ / ↓ (else the newest) – for the palette's „odpovědět“ / „smazat“. */
  private chosen(): string {
    const items = this.msgItems();
    return (items.find((x) => x.dataset.id === this.current) ?? items[items.length - 1])?.dataset.id ?? '';
  }

  replyCurrent() {
    this.open(false);
    const id = this.chosen();
    if (id) this.replyTo(id);
    else this.input.focus();
  }

  deleteCurrent() {
    this.open(false);
    const id = this.chosen();
    const m = this.host.messages().find((x) => x.id === id);
    if (m && this.host.canDelete(m) && !this.host.writeBlocked()) this.host.remove(id);
  }

  private item(id: string): HTMLLIElement | null {
    return this.msgItems().find((x) => x.dataset.id === id) ?? null;
  }

  private scrollEnd() {
    this.list.scrollTop = this.list.scrollHeight;
  }

  private render() {
    const blocked = this.host.writeBlocked();
    showNote(this.lock, blocked);
    this.input.disabled = this.sendBtn.disabled = !!blocked;
    this.renderQuote();
    const msgs = this.host.messages();
    const names = this.host.names();
    const sig = JSON.stringify([msgs.length, msgs[msgs.length - 1]?.id, msgs.filter((m) => m.del).length, msgs[0]?.id, names, blocked, msgs.map((m) => this.host.canDelete(m)).join('')]);
    this.empty.hidden = msgs.length > 0;
    if (sig === this.shownSig) return;
    this.shownSig = sig;
    const focused = this.list.contains(document.activeElement) ? this.current : '';
    const byId = new Map(msgs.map((m) => [m.id, m]));
    const frag = document.createDocumentFragment();
    let lastDay = '';
    for (const m of msgs) {
      const day = new Date(m.at).toLocaleDateString('cs-CZ');
      if (day !== lastDay) {
        const sep = h('li', 'chat-day', day);
        sep.setAttribute('role', 'presentation');
        frag.append(sep);
        lastDay = day;
      }
      frag.append(this.renderMsg(m, byId, names));
    }
    this.list.replaceChildren(frag);
    if (this.current && !byId.has(this.current)) this.current = '';
    this.updateTabStops();
    if (focused) this.item(focused)?.focus();
  }

  private renderMsg(m: ChatMessage, byId: Map<string, ChatMessage>, names: string[]): HTMLLIElement {
    const li = h('li', 'chat-msg');
    li.dataset.id = m.id;
    li.tabIndex = -1;
    if (this.host.mine(m)) li.classList.add('mine');
    if (m.k === 'report') li.classList.add('report');
    const meta = h('div', 'chat-meta');
    meta.append(h('strong', '', m.a || 'Anonym'), h('time', '', formatDate(new Date(m.at).toISOString())));
    if (m.k === 'report') meta.append(h('span', 'chat-tag', 'automaticky'));
    li.append(meta);
    if (m.del) {
      li.classList.add('deleted');
      li.append(h('p', 'chat-text chat-gone', 'Zpráva smazána'));
      li.setAttribute('aria-label', `${m.a || 'Anonym'}: zpráva smazána`);
      return li;
    }
    if (m.q) {
      const orig = byId.get(m.q.id);
      const q = h('button', 'chat-quote');
      q.type = 'button';
      q.append(h('strong', '', m.q.a || 'Anonym'), h('span', '', orig?.del || !m.q.t ? 'Zpráva smazána' : m.q.t));
      q.title = orig ? 'Přejít na citovanou zprávu' : 'Citovaná zpráva už v historii chatu není';
      q.disabled = !orig;
      q.addEventListener('click', () => this.reveal(m.q!.id));
      li.append(q);
    }
    const text = h('p', 'chat-text');
    for (const part of mentionParts(m.t, names)) text.append(part.m ? h('span', 'chat-mention', part.t) : document.createTextNode(part.t));
    li.append(text);
    const acts = h('div', 'chat-acts');
    if (!this.host.writeBlocked()) {
      const r = h('button', 'btn chat-act', 'Odpovědět');
      r.type = 'button';
      r.tabIndex = -1;
      r.title = `Odpovědět s citací (${CHAT_KEYS.reply})`;
      r.addEventListener('click', () => this.replyTo(m.id));
      acts.append(r);
    }
    if (this.host.canDelete(m) && !this.host.writeBlocked()) {
      const d = h('button', 'btn chat-act danger', 'Smazat');
      d.type = 'button';
      d.tabIndex = -1;
      d.title = `Smazat zprávu (${CHAT_KEYS.del}; Ctrl+Z v chatu ji vrátí)`;
      d.addEventListener('click', () => {
        this.current = m.id;
        this.host.remove(m.id);
      });
      acts.append(d);
    }
    if (acts.childElementCount) li.append(acts);
    li.setAttribute('aria-label', `${m.a || 'Anonym'}, ${formatDate(new Date(m.at).toISOString())}${m.q ? `, odpověď na ${m.q.a}` : ''}: ${m.t}`);
    return li;
  }

  private renderQuote() {
    this.quoteBox.replaceChildren();
    this.quoteBox.hidden = !this.quote || this.input.disabled; // (read-only: it waits with its message)
    if (this.quoteBox.hidden || !this.quote) return;
    const x = h('button', 'btn icon-only', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Zrušit odpověď (Esc)');
    x.title = 'Zrušit odpověď (Esc)';
    x.addEventListener('click', () => {
      this.quote = null;
      this.renderQuote();
      draftChanged();
      this.input.focus();
    });
    const body = h('div', 'chat-quote');
    body.append(h('strong', '', `Odpověď: ${this.quote.a || 'Anonym'}`), h('span', '', this.quote.t));
    this.quoteBox.append(body, x);
  }

  private msgItems(): HTMLLIElement[] {
    return [...this.list.querySelectorAll<HTMLLIElement>('li.chat-msg')];
  }

  /** One message in the tab order (the chosen one, else the newest). */
  private updateTabStops() {
    const items = this.msgItems();
    const cur = items.find((x) => x.dataset.id === this.current) ?? items[items.length - 1];
    for (const x of items) x.tabIndex = x === cur ? 0 : -1;
  }

  private choose(id: string) {
    this.current = id;
    this.updateTabStops();
    this.item(id)?.focus();
  }

  private async submit() {
    if (this.host.writeBlocked()) return;
    const text = this.input.value;
    if (!text.trim()) return this.input.focus();
    if (await this.host.send(text, this.quote)) {
      this.input.value = '';
      this.quote = null;
      draftChanged();
      this.renderQuote();
      this.render();
      this.scrollEnd();
      this.input.focus();
    }
  }

  private suggest() {
    const at = mentionAt(this.input.value, this.input.selectionStart ?? this.input.value.length);
    this.choices = at ? mentionChoices(this.host.names(), at.query) : [];
    this.choice = 0;
    this.renderSugg();
  }

  private renderSugg() {
    this.sugg.replaceChildren();
    this.sugg.hidden = !this.choices.length;
    this.input.setAttribute('aria-expanded', String(!!this.choices.length));
    this.choices.forEach((n, i) => {
      const li = h('li', 'chat-sugg-item', n);
      li.id = `chat-sugg-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === this.choice));
      li.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.pick(i);
      });
      this.sugg.append(li);
    });
    this.fitSugg();
    if (this.choices.length) this.input.setAttribute('aria-activedescendant', `chat-sugg-${this.choice}`);
    else this.input.removeAttribute('aria-activedescendant');
  }

  /** The names stay inside the panel, the chosen one is seen. */
  private fitSugg() {
    if (!this.choices.length) return;
    const form = this.sugg.parentElement!.getBoundingClientRect();
    const room = Math.round(form.top - this.el.getBoundingClientRect().top);
    // (Not even one name would be seen: Enter sends then, it never picks an unseen one.)
    if (form.height && room < SUGG_MIN_H) return this.hideSugg();
    this.sugg.style.maxHeight = `${Math.max(0, room)}px`;
    this.sugg.children[this.choice]?.scrollIntoView?.({ block: 'nearest' });
  }

  private hideSugg() {
    this.choices = [];
    this.renderSugg();
  }

  private pick(i: number) {
    const caret = this.input.selectionStart ?? this.input.value.length;
    const at = mentionAt(this.input.value, caret);
    const name = this.choices[i];
    if (!at || !name) return this.hideSugg();
    const r = insertMention(this.input.value, at.start, caret, name);
    this.input.value = r.text;
    draftChanged();
    this.input.setSelectionRange(r.caret, r.caret);
    this.hideSugg();
    this.input.focus();
  }

  private onInputKey(e: KeyboardEvent) {
    if (this.choices.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.choice = (this.choice + (e.key === 'ArrowDown' ? 1 : this.choices.length - 1)) % this.choices.length;
        this.renderSugg();
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        this.pick(this.choice);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.hideSugg();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing) {
      e.preventDefault();
      void this.submit();
      return;
    }
    if (e.key === 'Escape' && this.quote) {
      e.preventDefault();
      e.stopPropagation();
      this.quote = null;
      this.renderQuote();
      draftChanged();
    }
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    const inBox = t === this.input;
    if (e.key === 'Escape' && !e.defaultPrevented) {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }
    // Zpět / Znovu of the chat – outside the text box (there the text's own).
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !inBox) {
      const k = shortcutLetter(e);
      if (k === 'z' || k === 'y') {
        e.preventDefault();
        e.stopPropagation();
        if (k === 'y' || e.shiftKey) this.host.redo();
        else this.host.undo();
        return;
      }
    }
    const li = t.closest<HTMLLIElement>('li.chat-msg');
    if (!li || inBox) return;
    const id = li.dataset.id ?? '';
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      const items = this.msgItems();
      const i = items.indexOf(li);
      const j = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : Math.max(0, Math.min(items.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
      const next = items[j];
      if (next?.dataset.id) this.choose(next.dataset.id);
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyR' || e.key.toLowerCase() === 'r')) {
      e.preventDefault();
      this.replyTo(id);
      return;
    }
    if (e.altKey && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      const m = this.host.messages().find((x) => x.id === id);
      if (m && this.host.canDelete(m) && !this.host.writeBlocked()) this.host.remove(id);
    }
  }
}
