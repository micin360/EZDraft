/**
 * The command palette (#302): Ctrl/⌘+K (or the toolbar's search button) opens a modal list of the commands
 * available here (commands.ts), searched as one types (commandsearch.ts, Fuse.js); each row shows the
 * command's shortcut, the recently used are first (a device preference). Enter runs the chosen one; with
 * no match Enter searches the help (helptopics.ts) and shows the topic inside the palette.
 * Loaded on first use (dynamic import from main.ts) – the search library is not part of the start.
 *
 * Keyboard: ↑ / ↓ (Home / End, PageUp / PageDown) choose, Enter runs, Esc goes back (topic → help) or
 * closes, Ctrl/⌘+K closes. ARIA: a combobox with a listbox (aria-activedescendant), the focus stays in
 * the field. The palette runs commands only – the edits are theirs, with their own Zpět / Znovu.
 */
import { announce, unannounce } from './announce';
import { availableCommands, allCommands, displayKeys, pushRecent, type Command, type CommandContext } from './commands';
import { searchCommands, searchHelp, type HelpTopic } from './commandsearch';
import { helpTopics } from './helptopics';
import { setIcon } from './icons';
import { shortcutLetter } from './keys';

export interface PaletteHost {
  /** The state availability is decided in, read when the palette opens. */
  context(): CommandContext;
  /** ⌘ instead of Ctrl in the shown shortcuts. */
  readonly mac: boolean;
  recent(): string[];
  setRecent(ids: string[]): void;
  /** Called when the palette opens (e.g. remember the caret in the script). */
  opened?(): void;
  /** Called after it closed, before a chosen command runs; `ran` = a command will run. */
  closed?(ran: boolean): void;
  /** A command threw (or its promise failed). */
  failed?(c: Command, err: unknown): void;
}

type Row = { kind: 'cmd'; cmd: Command } | { kind: 'help'; query: string } | { kind: 'topic'; topic: HelpTopic };
type Mode = 'commands' | 'help';

/** The count is said this long after the last change of the text: only the last one, not one for every letter (#694). */
export const COUNT_DELAY = 600;

/** Rows shown at most (the list stays quick to draw; a narrower query finds the rest). */
const MAX_ROWS = 300;

/** The kind of the count among the messages: a new one takes the place of the old (announce.ts). */
const COUNT = 'palette-count';

let seq = 0;

export class CommandPalette {
  readonly dlg: HTMLDialogElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private readonly status: HTMLElement;
  private readonly topicEl: HTMLElement;
  private readonly modeEl: HTMLElement;
  private mode: Mode = 'commands';
  private rows: Row[] = [];
  private active = 0;
  /** The rows shown, by what they stand for: a row still found stays the same element (#598). */
  private els = new Map<string, HTMLLIElement>();
  private elSeq = 0;
  private cmds: Command[] = [];
  private topics: HelpTopic[] = [];
  /** The open topic, or null (the list is shown). */
  private topic: HelpTopic | null = null;
  private countTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly id = `pal${++seq}`;
  /** Where the mouse was seen last over the list since it opened. */
  private mouse: { x: number; y: number } | null = null;

  constructor(private readonly host: PaletteHost) {
    const dlg = document.createElement('dialog');
    dlg.className = 'palette';
    // Named, and a dialog by its attribute too: in a bare <dialog> NVDA reads all its plain text with the name (#694).
    dlg.setAttribute('role', 'dialog');
    dlg.setAttribute('aria-label', 'Paleta příkazů');
    const head = document.createElement('div');
    head.className = 'pal-head';
    this.modeEl = document.createElement('span');
    this.modeEl.className = 'pal-mode';
    this.modeEl.hidden = true;
    this.modeEl.textContent = 'Nápověda';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'pal-input';
    input.setAttribute('role', 'combobox');
    input.setAttribute('aria-autocomplete', 'list');
    input.setAttribute('aria-expanded', 'true');
    input.setAttribute('aria-controls', `${this.id}-list`);
    input.setAttribute('aria-label', 'Hledat příkaz');
    input.autocomplete = 'off';
    input.spellcheck = false;
    // A visible way out on touch, where there is no Esc (shown only there – CSS).
    const x = document.createElement('button');
    x.type = 'button';
    x.className = 'btn icon-only pal-close';
    x.setAttribute('aria-label', 'Zavřít paletu');
    setIcon(x, 'x');
    x.addEventListener('click', () => this.close());
    head.append(this.modeEl, input, x);
    const list = document.createElement('ul');
    list.className = 'pal-list';
    list.id = `${this.id}-list`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Příkazy');
    const status = document.createElement('p');
    status.className = 'pal-status';
    const topicEl = document.createElement('div');
    topicEl.className = 'pal-topic';
    topicEl.hidden = true;
    topicEl.tabIndex = -1;
    topicEl.setAttribute('role', 'region');
    const foot = document.createElement('p');
    foot.className = 'pal-foot';
    foot.textContent = '↑ ↓ vybrat · Enter spustit · Esc zpět / zavřít';
    dlg.append(head, status, list, topicEl, foot);
    document.body.append(dlg);
    this.dlg = dlg;
    this.input = input;
    this.list = list;
    this.status = status;
    this.topicEl = topicEl;

    input.addEventListener('input', () => {
      this.topic = null;
      this.render();
    });
    dlg.addEventListener('keydown', (e) => {
      this.onKey(e);
      // A modal: the app's shortcuts (Ctrl+E, Ctrl+S, Ctrl+K …) never act under the palette.
      e.stopPropagation();
    });
    // A click on the backdrop closes – only when it also started there (not a text selection dragged out).
    let downOnBackdrop = false;
    dlg.addEventListener('pointerdown', (e) => void (downOnBackdrop = e.target === dlg));
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg && downOnBackdrop) this.close();
      downOnBackdrop = false;
    });
    // Esc the browser turns into `cancel` (our keydown handles it first; this is the fallback).
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.back();
    });
    // Closed also from outside (another project opened): no count is said after it (#694).
    dlg.addEventListener('close', () => !dlg.open && this.sayCount(''));
    // Only a real move of the mouse chooses a row (Chromium sends one after scrolling, or as the palette opens,
    // under a still pointer: the first one only tells where it is).
    list.addEventListener('mousemove', (e) => {
      const was = this.mouse;
      if (was?.x === e.clientX && was.y === e.clientY) return;
      this.mouse = { x: e.clientX, y: e.clientY };
      if (!was) return;
      const i = this.rowIndex(e.target);
      if (i >= 0 && i !== this.active) this.setActive(i, false);
    });
    list.addEventListener('click', (e) => {
      const i = this.rowIndex(e.target);
      if (i >= 0) this.choose(i);
    });
  }

  get isOpen(): boolean {
    return this.dlg.open;
  }

  /** Opens with the commands (or the help) for the current state. */
  open(mode: Mode = 'commands', query = ''): void {
    if (this.dlg.open) return;
    this.cmds = availableCommands(this.host.context());
    this.topics = helpTopics(allCommands(), this.host.mac);
    this.mode = mode;
    this.topic = null;
    this.input.value = query;
    this.mouse = null;
    this.host.opened?.();
    // Drawn before it is shown, and the first row is neither the active descendant nor selected yet: a screen
    // reader then reads the focused field – NVDA read a row selected in the field's list even before it (#598).
    this.els.clear();
    this.render(false);
    clearTimeout(this.countTimer); // just opened: the field is read, not a count
    this.dlg.showModal();
    this.list.scrollTop = 0;
    if (document.activeElement !== this.input) this.input.focus(); // (showModal() focuses it as the first control)
  }

  /** Closes; `closed` runs at once (not on the dialog's later `close` event) – before a chosen command. */
  close(ran = false): void {
    if (!this.dlg.open) return;
    clearTimeout(this.countTimer);
    unannounce(COUNT);
    this.dlg.close();
    this.input.removeAttribute('aria-activedescendant'); // nothing of it changes as it opens the next time
    this.host.closed?.(ran);
  }

  toggle(): void {
    if (this.dlg.open) this.close();
    else this.open();
  }

  private rowIndex(t: EventTarget | null): number {
    const li = t instanceof Element ? t.closest<HTMLElement>('[data-row]') : null;
    return li ? Number(li.dataset.row) : -1;
  }

  /** Esc: a topic → its list; the help → the commands (with the same text); the commands → close. */
  private back(): void {
    if (this.topic) {
      this.topic = null;
      this.render(false);
      this.input.focus();
    } else if (this.mode === 'help') {
      this.mode = 'commands';
      this.render();
    } else this.close();
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && !e.shiftKey && shortcutLetter(e) === 'k') {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.back();
      return;
    }
    if (this.topic) {
      // The topic has the focus (read aloud); a typed letter goes back to the field and searches again.
      if (e.key.length === 1 && !mod && !e.altKey && document.activeElement !== this.input) this.input.focus();
      return;
    }
    const n = this.rows.length;
    const step: Record<string, number> = { ArrowDown: 1, ArrowUp: -1, PageDown: 8, PageUp: -8 };
    if (e.key in step && n) {
      e.preventDefault();
      const s = step[e.key];
      const next = Math.abs(s) === 1 ? (this.active + s + n) % n : Math.max(0, Math.min(n - 1, this.active + s));
      this.setActive(next, true);
      return;
    }
    if ((e.key === 'Home' || e.key === 'End') && e.ctrlKey && n) {
      e.preventDefault();
      this.setActive(e.key === 'Home' ? 0 : n - 1, true);
      return;
    }
    if (e.key === 'Enter' && !mod && !e.altKey) {
      e.preventDefault();
      if (n) this.choose(this.active);
    }
  }

  private choose(i: number): void {
    const r = this.rows[i];
    if (!r) return;
    if (r.kind === 'help') {
      this.mode = 'help';
      this.input.value = r.query;
      this.render();
      return;
    }
    if (r.kind === 'topic') {
      this.topic = r.topic;
      this.render();
      return;
    }
    this.run(r.cmd);
  }

  private run(c: Command): void {
    this.host.setRecent(pushRecent(this.host.recent(), c.id));
    this.close(true); // `closed(true)` puts the focus back first – the command may need the caret
    try {
      const out = c.run();
      if (out instanceof Promise) out.catch((err) => this.host.failed?.(c, err));
    } catch (err) {
      this.host.failed?.(c, err);
    }
  }

  /** `tell` = the active row to screen readers now; else only in the field's description (just focused). */
  private setActive(i: number, scroll: boolean, tell = true): void {
    const prev = this.list.querySelector('.pal-on');
    prev?.classList.remove('pal-on');
    prev?.setAttribute('aria-selected', 'false');
    this.active = i;
    // Rows no longer found may still be in the list (render): never one of them.
    const li = this.rows[i] ? (this.list.children[i] as HTMLElement | undefined) : undefined;
    if (!li) {
      this.input.removeAttribute('aria-activedescendant');
      this.input.removeAttribute('aria-description');
      return;
    }
    li.classList.add('pal-on');
    li.setAttribute('aria-selected', String(tell));
    if (tell) {
      this.input.setAttribute('aria-activedescendant', li.id);
      this.input.removeAttribute('aria-description');
    } else {
      this.input.removeAttribute('aria-activedescendant');
      this.input.setAttribute('aria-description', `Vybráno: ${li.querySelector('.pal-label')?.textContent ?? ''}`);
    }
    if (scroll) li.scrollIntoView({ block: 'nearest' });
  }

  private render(tell = true): void {
    const q = this.input.value;
    const help = this.mode === 'help';
    this.modeEl.hidden = !help;
    this.input.placeholder = help ? 'Hledat v nápovědě…' : 'Hledat příkaz…';
    this.input.setAttribute('aria-label', help ? 'Hledat v nápovědě' : 'Hledat příkaz');
    this.list.setAttribute('aria-label', help ? 'Témata nápovědy' : 'Příkazy');
    if (this.topic) {
      this.showTopic(this.topic);
      return;
    }
    this.topicEl.hidden = true;
    this.list.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    let rows: Row[];
    let status = '';
    if (help) {
      rows = searchHelp(this.topics, q).map((topic) => ({ kind: 'topic', topic }) as Row);
      status = rows.length ? `Témat nápovědy: ${rows.length}` : `V nápovědě nic pro „${q.trim()}“. Zkuste jiné slovo.`;
    } else {
      const found = searchCommands(this.cmds, q, this.host.recent());
      rows = found.slice(0, MAX_ROWS).map((cmd) => ({ kind: 'cmd', cmd }) as Row);
      if (q.trim()) {
        // The last row, the search in the help, is no command but a row like the others („2 z 34“).
        status = found.length ? `Nalezeno příkazů: ${found.length} a hledání v nápovědě` : `Žádný příkaz neodpovídá „${q.trim()}“.`;
        rows.push({ kind: 'help', query: q });
      } else if (!found.length) status = 'Tady nejsou k dispozici žádné příkazy.';
    }
    this.rows = rows;
    this.status.textContent = status;
    this.sayCount(status);
    const recent = new Set(this.host.recent());
    // The rows in their order first, then the active one, and only then the rows no longer found go: the active
    // descendant is never missing, not even for a moment – screen readers would read the dialog instead (#598).
    const els = new Map<string, HTMLLIElement>();
    const now = rows.map((r, i) => {
      const rec = !q.trim() && r.kind === 'cmd' && recent.has(r.cmd.id);
      const key = r.kind === 'cmd' ? `c:${r.cmd.id}:${rec}` : r.kind === 'help' ? `h:${r.query.trim()}` : `t:${r.topic.title}`;
      const li = (els.has(key) ? undefined : this.els.get(key)) ?? this.rowEl(r, rec);
      els.set(els.has(key) ? `${key}:${i}` : key, li);
      li.dataset.row = String(i);
      // All the rows, as Chromium counts them anyway; rows no longer found are still in the list for a moment.
      li.setAttribute('aria-setsize', String(rows.length));
      li.setAttribute('aria-posinset', String(i + 1));
      return li;
    });
    const stale = [...this.list.children].filter((x) => !now.includes(x as HTMLLIElement));
    now.forEach((li, i) => {
      if (this.list.children[i] !== li) this.list.insertBefore(li, this.list.children[i] ?? null);
    });
    this.els = els;
    this.setActive(0, true, tell);
    for (const x of stale) x.remove();
  }

  /** The line under the field is seen at once, heard after a pause in the typing – the last one only (#694). */
  private sayCount(text: string): void {
    clearTimeout(this.countTimer);
    unannounce(COUNT);
    if (text) this.countTimer = setTimeout(() => announce(text, { kind: COUNT }), COUNT_DELAY);
  }

  private rowEl(r: Row, recent: boolean): HTMLLIElement {
    const li = document.createElement('li');
    li.id = `${this.id}-o${++this.elSeq}`;
    li.setAttribute('role', 'option');
    li.setAttribute('aria-selected', 'false');
    li.className = 'pal-row';
    const label = document.createElement('span');
    label.className = 'pal-label';
    const meta = document.createElement('span');
    meta.className = 'pal-meta';
    if (r.kind === 'cmd') {
      label.textContent = r.cmd.label;
      if (recent) meta.append(tag('pal-recent', 'naposledy'));
      if (r.cmd.group) meta.append(tag('pal-group', r.cmd.group));
      if (r.cmd.keys) {
        const k = document.createElement('kbd');
        k.className = 'pal-keys';
        k.textContent = displayKeys(r.cmd.keys, this.host.mac);
        meta.append(k);
      }
    } else if (r.kind === 'help') {
      li.classList.add('pal-row-help');
      label.textContent = `Hledat „${r.query.trim()}“ v nápovědě`;
      meta.append(tag('pal-group', 'Nápověda'));
    } else {
      label.textContent = r.topic.title;
      meta.append(tag('pal-group', 'Nápověda'));
    }
    li.append(label, meta);
    return li;
  }

  private showTopic(t: HelpTopic): void {
    this.list.hidden = true;
    this.list.replaceChildren();
    this.rows = [];
    this.input.removeAttribute('aria-activedescendant');
    this.input.removeAttribute('aria-description');
    this.input.setAttribute('aria-expanded', 'false');
    this.status.textContent = '';
    this.sayCount('');
    const h = document.createElement('h3');
    h.textContent = t.title;
    const ul = document.createElement('ul');
    for (const line of t.lines) {
      const li = document.createElement('li');
      li.textContent = line;
      ul.append(li);
    }
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'btn pal-back';
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '← ';
    const hint = document.createElement('span');
    hint.className = 'pal-kbdhint';
    hint.textContent = ' (Esc)';
    back.append(arrow, 'Zpět na témata', hint);
    back.addEventListener('click', () => this.back());
    this.topicEl.replaceChildren(h, ul, back);
    this.topicEl.setAttribute('aria-label', t.title);
    this.topicEl.hidden = false;
    this.topicEl.scrollTop = 0;
    this.topicEl.focus(); // a screen reader reads the topic; Esc / typing go on working (keys of the dialog)
  }
}

function tag(cls: string, text: string): HTMLElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}
