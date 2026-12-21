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
import './styles/palette.css';
import { availableCommands, allCommands, displayKeys, pushRecent, type Command, type CommandContext } from './commands';
import { searchCommands, searchHelp, type HelpTopic } from './commandsearch';
import { helpTopics } from './helptopics';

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

/** Rows shown at most (the list stays quick to draw; a narrower query finds the rest). */
const MAX_ROWS = 80;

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
  private cmds: Command[] = [];
  private topics: HelpTopic[] = [];
  /** The open topic, or null (the list is shown). */
  private topic: HelpTopic | null = null;
  private readonly id = `pal${++seq}`;

  constructor(private readonly host: PaletteHost) {
    const dlg = document.createElement('dialog');
    dlg.className = 'palette';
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
    head.append(this.modeEl, input);
    const list = document.createElement('ul');
    list.className = 'pal-list';
    list.id = `${this.id}-list`;
    list.setAttribute('role', 'listbox');
    list.setAttribute('aria-label', 'Příkazy');
    const status = document.createElement('p');
    status.className = 'pal-status';
    status.setAttribute('role', 'status');
    const topicEl = document.createElement('div');
    topicEl.className = 'pal-topic';
    topicEl.hidden = true;
    topicEl.tabIndex = -1;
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
    dlg.addEventListener('keydown', (e) => this.onKey(e));
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg) this.close(); // a click on the backdrop
    });
    // Esc the browser turns into `cancel` (our keydown handles it first; this is the fallback).
    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      this.back();
    });
    list.addEventListener('mousemove', (e) => {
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
    this.host.opened?.();
    this.dlg.showModal();
    this.render();
    this.input.focus();
  }

  /** Closes; `closed` runs at once (not on the dialog's later `close` event) – before a chosen command. */
  close(ran = false): void {
    if (!this.dlg.open) return;
    this.dlg.close();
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
      this.render();
      this.input.focus();
    } else if (this.mode === 'help') {
      this.mode = 'commands';
      this.render();
    } else this.close();
  }

  private onKey(e: KeyboardEvent): void {
    if (e.isComposing) return;
    const mod = (e.ctrlKey || e.metaKey) && !e.altKey;
    if (mod && !e.shiftKey && (e.key.toLowerCase() === 'k' || e.code === 'KeyK')) {
      e.preventDefault();
      this.close();
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      this.back();
      return;
    }
    if (this.topic) return; // the topic is read; typing goes to the field (input event)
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

  private setActive(i: number, scroll: boolean): void {
    const prev = this.list.querySelector('[aria-selected="true"]');
    prev?.setAttribute('aria-selected', 'false');
    this.active = i;
    const li = this.list.children[i] as HTMLElement | undefined;
    if (!li) {
      this.input.removeAttribute('aria-activedescendant');
      return;
    }
    li.setAttribute('aria-selected', 'true');
    this.input.setAttribute('aria-activedescendant', li.id);
    if (scroll) li.scrollIntoView({ block: 'nearest' });
  }

  private render(): void {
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
      if (!rows.length) status = `V nápovědě nic pro „${q.trim()}“. Zkuste jiné slovo.`;
    } else {
      const found = searchCommands(this.cmds, q, this.host.recent());
      rows = found.slice(0, MAX_ROWS).map((cmd) => ({ kind: 'cmd', cmd }) as Row);
      if (q.trim()) {
        if (!found.length) status = `Žádný příkaz neodpovídá „${q.trim()}“.`;
        rows.push({ kind: 'help', query: q });
      }
    }
    this.rows = rows;
    this.status.textContent = status;
    this.status.hidden = !status;
    const recent = new Set(this.host.recent());
    this.list.replaceChildren(...rows.map((r, i) => this.rowEl(r, i, !q.trim() && r.kind === 'cmd' && recent.has(r.cmd.id))));
    this.setActive(0, true);
  }

  private rowEl(r: Row, i: number, recent: boolean): HTMLLIElement {
    const li = document.createElement('li');
    li.id = `${this.id}-o${i}`;
    li.dataset.row = String(i);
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
    this.input.setAttribute('aria-expanded', 'false');
    this.status.hidden = true;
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
    back.textContent = '← Zpět na témata (Esc)';
    back.addEventListener('click', () => this.back());
    this.topicEl.replaceChildren(h, ul, back);
    this.topicEl.hidden = false;
    this.topicEl.scrollTop = 0;
  }
}

function tag(cls: string, text: string): HTMLElement {
  const s = document.createElement('span');
  s.className = cls;
  s.textContent = text;
  return s;
}
