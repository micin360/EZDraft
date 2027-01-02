/**
 * The dialog „Úkoly a stavy“ (#348, D-174): the script's status and who it is assigned to, the project's task
 * list (text, done, who, due date, what it points at) with the filters Vše / Moje / Otevřené / Hotové, and the
 * project's own statuses (name + colour, order). Every change is one step of the editor's Zpět / Znovu (the
 * host records it, as the colours' – D-147); a text is committed when its field is left or Enter is pressed.
 */
import { announce, showNote } from './announce';
import { showContextMenu, menuButton, type MenuItem } from './contextmenu';
import { openModal, typingTarget } from './focusreturn';
import { shortcutLetter } from './keys';
import type { LostEdit } from './goneedit';
import { LeftBehind, onceLeft } from './leftbehind';
import { tellOver } from './formsave';
import { draftChanged } from './draftsignal';
import { clashed, composingIn, fieldPlace, followProject, keepWith, redrawAround, syncActive } from './livefield';
import type { Project } from './types';
import {
  addStatus,
  addSuggestedStatuses,
  addTask,
  byName,
  deleteStatus,
  deleteTask,
  dueLabel,
  editStatus,
  editTask,
  filterTasks,
  isMine,
  moveStatus,
  moveTask,
  overdue,
  pickStatus,
  scriptMark,
  setWorkMark,
  statusName,
  statusOf,
  statusUses,
  STATUS_COLORS,
  SUGGESTED_STATUSES,
  todayIso,
  workOf,
  type TaskFilter,
} from './work';
import { SCRIPT_KEY, WORK_STATUS_NAME_MAX, WORK_STATUSES_MAX, WORK_TASK_TEXT_MAX, WORK_TASKS_MAX, type ProjectWork, type WorkRef } from './workdata';
import { assignItems, personLabel, statusItems, type WorkUi } from './workmenus';

export interface WorkViewHost {
  project(): Project;
  ui: WorkUi;
  /** Why the section can't be changed now (read-only, the shared section not shown yet), else null. */
  locked(): string | null;
  /** Runs an edit of the section as one step of Zpět / Znovu; false = nothing changed (not recorded). */
  edit(fn: (w: ProjectWork) => unknown, say?: string): boolean;
  undo(): void;
  redo(): void;
  /** Scenes and cards a task can point at, and their names now ('' = gone). */
  scenes(): { id: string; label: string }[];
  cards(): { id: string; label: string }[];
  refName(ref: WorkRef): string;
  /** Opens what a task points at (closes the dialog). */
  openRef(ref: WorkRef): void;
  /** Says a short message (the app's notice bar, over the dialog). */
  say(text: string): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) {
    b.setAttribute('aria-label', label);
    b.title = label;
  }
  return b;
}

const FILTERS: { id: TaskFilter; label: string }[] = [
  { id: 'all', label: 'Vše' },
  { id: 'mine', label: 'Moje' },
  { id: 'open', label: 'Otevřené' },
  { id: 'done', label: 'Hotové' },
];

const tasksWord = (n: number) => (n === 1 ? '1 úkol' : n >= 2 && n <= 4 ? `${n} úkoly` : `${n} úkolů`);

/** The tab of the tasks: „Úkoly (1 otevřený)“, „(2 otevřené)“, „(5 otevřených)“ (#485). */
export const tasksTabLabel = (open: number) => `Úkoly (${open} ${open === 1 ? 'otevřený' : open >= 2 && open <= 4 ? 'otevřené' : 'otevřených'})`;

export class WorkView {
  readonly dlg: HTMLDialogElement;
  private body: HTMLElement;
  private lock: HTMLElement;
  private tab: 'tasks' | 'statuses' = 'tasks';
  private filter: TaskFilter = 'all';
  /** Steps made in the open dialog (its Ctrl+Z / Ctrl+Shift+Z reach only these) and of them undone. */
  private done = 0;
  private undone = 0;
  private shown = '';
  /** A new task being written (#572): kept when the dialog is drawn again (a collaborator's change) and when it closes (#819); it goes with its project. */
  private newText = '';
  /** Whether a new task is written and not added. */
  get unsent(): boolean {
    return !!this.newText.trim();
  }
  /** The new task being written, '' = none. */
  get draft(): string {
    return this.unsent ? this.newText : '';
  }
  /** One kept in the device is back in its field (#827). False = another one is being written. */
  putDraft(text: string): boolean {
    if (this.unsent) return this.newText === text;
    this.write(text);
    return true;
  }
  private write(text: string) {
    this.newText = text;
    const field = this.body.querySelector<HTMLInputElement>('input[data-key="new-task"]');
    if (field) field.value = text;
    draftChanged();
  }
  /** The dialog is being drawn again. */
  private drawing = false;
  /** The day written over a collaborator's while its field is being typed into (#688, #695), as its record has it. */
  private dueOver: { id: string; kept: string; other: string } | null = null;

  /** A task / status deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;

  constructor(private host: WorkViewHost) {
    const d = (this.dlg = h('dialog', 'work-dialog'));
    d.id = 'dlg-work';
    d.setAttribute('aria-labelledby', 'dlg-work-title');
    const form = h('form');
    form.method = 'dialog';
    const t = h('h2', '', 'Úkoly a stavy');
    t.id = 'dlg-work-title';
    this.lock = h('p', 'colors-lock');
    this.lock.hidden = true;
    this.body = h('div', 'wk-body');
    const actions = h('div', 'dlg-actions');
    const close = h('button', 'btn primary', 'Hotovo');
    close.value = 'done';
    actions.append(close);
    form.append(t, this.lock, this.body, actions);
    d.append(form);
    this.left = new LeftBehind({
      root: this.body,
      items: () => this.body.querySelectorAll<HTMLElement>('[data-item]'),
      key: (x) => x.dataset.item!,
      there: (kind, id) => {
        const w = workOf(this.host.project());
        return (kind === 'task' ? w.tasks : w.statuses).some((x) => x.id === id);
      },
      project: () => this.host.project(),
      draw: () => {
        this.shown = '';
        this.render();
      },
      drawsAround: true,
      home: () => this.focus(this.tab === 'tasks' ? 'new-task' : 'add-status'),
      writing: (el) => el instanceof HTMLInputElement && this.writing(el),
    });
    d.addEventListener('keydown', (e) => this.onKey(e));
    d.addEventListener('close', () => {
      this.done = 0;
      this.undone = 0;
    });
    document.body.append(d);
  }

  /** A project was opened: a new task being written goes with the previous one (stays when it is the `same` one again). */
  projectChanged(same: boolean) {
    if (same) return;
    this.shown = '';
    this.write('');
  }

  /** Opens the dialog on its tasks (or its statuses). */
  open(tab: 'tasks' | 'statuses' = 'tasks') {
    this.tab = tab;
    this.done = 0;
    this.undone = 0;
    this.shown = '';
    this.render();
    if (!this.dlg.open) openModal(this.dlg);
    this.focus(tab === 'tasks' ? 'new-task' : 'add-status');
  }

  /** The project changed (a collaborator, Zpět): redrawn when open, typing in a field is kept. */
  refresh(force = false) {
    if (!this.dlg.open) return;
    this.render(force);
  }

  private ro(): boolean {
    return this.host.locked() !== null;
  }

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement;
    // Enter in a text field commits it (change), never closes the dialog.
    if (e.key === 'Enter' && t.tagName === 'INPUT' && (t as HTMLInputElement).type !== 'checkbox') {
      e.preventDefault();
      t.dispatchEvent(new Event('change', { bubbles: true }));
      return;
    }
    // Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y) outside a text field: Zpět / Znovu of the changes made in this dialog.
    if (!(e.ctrlKey || e.metaKey) || e.altKey || (t.tagName === 'INPUT' && (t as HTMLInputElement).type === 'text')) return;
    const k = shortcutLetter(e);
    if (k !== 'z' && k !== 'y') return;
    e.preventDefault();
    if (k === 'y' || e.shiftKey) {
      if (!this.undone) return;
      this.undone--;
      this.done++;
      this.left.quietly(() => this.host.redo());
    } else {
      if (!this.done) return;
      this.done--;
      this.undone++;
      this.left.quietly(() => this.host.undo());
    }
    this.refresh(true);
  }

  /** One recorded change of the section; the dialog redraws. */
  private edit(fn: (w: ProjectWork) => unknown, say?: string): boolean {
    if (this.ro()) return false;
    if (!this.left.quietly(() => this.host.edit(fn, say))) return false;
    this.done++;
    this.undone = 0;
    this.render(true);
    return true;
  }

  private focus(key: string) {
    this.body.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus();
  }

  private menu(anchor: HTMLElement, label: string, items: MenuItem[]) {
    const r = anchor.getBoundingClientRect();
    showContextMenu(r.left, r.bottom + 4, items, { opener: anchor, label });
  }

  /** A change not saved yet: a text other than the one drawn, a date half typed. „Nový úkol“ is kept in `newText`. */
  private writing(f: HTMLInputElement): boolean {
    if (f.type === 'date') return !!f.validity?.badInput;
    return f.type === 'text' && f.dataset.saved !== undefined && f.value !== f.dataset.saved;
  }

  /** The project's text of a task / name of a status by the key of its field. */
  private savedNow(key: string): string | undefined {
    const w = workOf(this.host.project());
    const id = key.slice(5);
    return key.startsWith('text-') ? w.tasks.find((t) => t.id === id)?.text : key.startsWith('name-') ? w.statuses.find((s) => s.id === id)?.name : undefined;
  }

  private render(force = false, arrived = false) {
    // A text just left (its `change` saves it): drawn once the focus is where it goes (#636).
    const later = () => {
      this.shown = '';
      if (this.dlg.open) this.render(false, true);
    };
    if (onceLeft(this.body, later)) return;
    if (!force && this.left.mark()) return;
    const p = this.host.project();
    const w = workOf(p);
    const me = this.host.ui.me();
    const sig = JSON.stringify([w, this.tab, this.filter, me, this.host.locked()]);
    if (!force && sig === this.shown) return;
    // A text being written is never interrupted by a collaborator's change: its field stays, all around it is
    // drawn again. A field only focused is drawn too – its text, focus and caret are put back (#572).
    // (The palette open over the field counts as typing there – src/focusreturn.ts, #535.)
    const active = typingTarget(this.dlg) as HTMLElement | null;
    const field = active instanceof HTMLInputElement && this.body.contains(active) ? active : null;
    // The text being written takes in a colleague's change of it (#679); what of it isn't saved is against theirs then.
    syncActive(this.body);
    const saved = field && this.savedNow(field.dataset.key ?? '');
    if (field && saved !== undefined && saved !== null) field.dataset.saved = saved;
    // A day or a colour just being picked: drawn again, its picker would close (#636).
    const picks = arrived && (field?.type === 'date' || field?.type === 'color');
    const stays = !force && field && (this.writing(field) || composingIn(field) || picks || (field.dataset.key === 'new-task' && !this.ro())) ? field : null;
    const caret = field?.type === 'text' ? ([field.selectionStart ?? 0, field.selectionEnd ?? 0, field.selectionDirection ?? undefined] as const) : null;
    this.shown = sig;
    const why = this.host.locked();
    showNote(this.lock, why);
    const focusKey = active && this.body.contains(active) ? active.dataset.key : undefined;
    const ro = this.ro();

    // The script's status and who it is assigned to.
    const head = h('div', 'wk-script');
    const sm = scriptMark(p);
    const st = statusOf(w, sm?.s);
    const stBtn = menuButton(btn('btn small-btn wk-pick', `${st ? statusName(st) : 'Bez stavu'} ▾`, 'Stav scénáře'));
    stBtn.dataset.key = 'script-status';
    stBtn.setAttribute('aria-label', `Stav: ${st ? statusName(st) : 'Bez stavu'}`);
    if (st) {
      stBtn.classList.add('wk-has-status');
      stBtn.style.setProperty('--c', st.color);
    }
    stBtn.disabled = ro;
    stBtn.addEventListener('click', () =>
      this.menu(
        stBtn,
        'Stav scénáře',
        statusItems(this.host.ui, sm?.s, (c) => {
          // A suggested status is added in the same step as the mark (one Zpět).
          let id = '';
          const ok = this.edit((x) => {
            id = pickStatus(x, c);
            if (id || typeof c === 'string') setWorkMark(x, SCRIPT_KEY, { s: id });
          });
          if (!ok) return;
          const now = statusOf(workOf(this.host.project()), id);
          this.host.say(now ? `Stav scénáře: ${statusName(now)}.` : 'Stav scénáře zrušen.');
        }),
      ),
    );
    const aBtn = menuButton(btn('btn small-btn wk-pick', `${sm?.a ? personLabel(sm.a, me) : 'Nikomu'} ▾`, 'Komu je scénář přiřazený'));
    aBtn.dataset.key = 'script-assign';
    aBtn.setAttribute('aria-label', `Přiřazeno: ${sm?.a ? personLabel(sm.a, me) : 'Nikomu'}`);
    aBtn.disabled = ro;
    aBtn.addEventListener('click', () => this.menu(aBtn, 'Přiřazeno', assignItems(this.host.ui, sm?.a, (x) => this.edit((y) => setWorkMark(y, SCRIPT_KEY, { a: x }), x ? `Scénář přiřazen: ${x.n}.` : 'Přiřazení scénáře zrušeno.'))));
    head.append(h('span', 'wk-label', 'Scénář:'), h('span', 'muted small', 'stav'), stBtn, h('span', 'muted small', 'přiřazeno'), aBtn);

    // Tabs
    const tabs = h('div', 'wk-tabs');
    tabs.setAttribute('role', 'tablist');
    const tabBtn = (id: 'tasks' | 'statuses', label: string) => {
      const b = btn('btn small-btn wk-tab', label);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(this.tab === id));
      b.dataset.key = `tab-${id}`;
      b.addEventListener('click', () => {
        this.tab = id;
        this.render(true);
        this.focus(`tab-${id}`);
      });
      return b;
    };
    tabs.append(tabBtn('tasks', tasksTabLabel(w.tasks.filter((x) => !x.done).length)), tabBtn('statuses', `Stavy (${w.statuses.length})`));
    const panel = h('div', 'wk-panel');
    panel.setAttribute('role', 'tabpanel');
    if (this.tab === 'tasks') this.renderTasks(panel, w, ro);
    else this.renderStatuses(panel, w, ro);
    if (stays) {
      const fresh = h('div');
      fresh.append(head, tabs, panel);
      if (redrawAround(this.body, fresh, stays)) {
        // Left as it was drawn first (typed and put back): nothing is saved, the project's text shows.
        if (this.writing(stays) || picks) stays.addEventListener('blur', () => stays.isConnected && !this.writing(stays) && this.refresh(true), { once: true });
        return;
      }
      // Its task is gone or filtered out: drawn once the field is left.
      if (this.writing(stays) || picks) {
        this.shown = '';
        if (!this.left.holds(stays)) stays.addEventListener('blur', () => this.refresh(), { once: true });
        return;
      }
    }
    this.drawing = true; // (a field taken out of the page is told it is left)
    this.body.replaceChildren(head, tabs, panel);
    this.drawing = false;
    if (!focusKey) return;
    this.focus(focusKey);
    const again = document.activeElement;
    if (caret && again instanceof HTMLInputElement && again.dataset.key === focusKey) again.setSelectionRange(...caret);
  }

  private renderTasks(panel: HTMLElement, w: ProjectWork, ro: boolean) {
    const me = this.host.ui.me();
    const add = h('div', 'wk-add');
    const input = h('input', 'hub-input wk-new');
    input.type = 'text';
    input.placeholder = 'Nový úkol… (Enter přidá)';
    input.setAttribute('aria-label', 'Text nového úkolu');
    input.maxLength = WORK_TASK_TEXT_MAX * 2;
    input.dataset.key = 'new-task';
    input.disabled = ro;
    input.value = this.newText;
    input.addEventListener('input', () => {
      this.newText = input.value;
      draftChanged();
    });
    const addBtn = btn('btn small-btn', 'Přidat', 'Přidat úkol (Enter)');
    addBtn.disabled = ro;
    // The field keeps the focus: leaving it may draw the dialog again and this click would be lost (#572). Another
    // field being written in is saved by `doAdd`.
    addBtn.addEventListener('mousedown', (e) => e.preventDefault());
    const doAdd = () => {
      const text = input.value;
      if (!text.trim()) return;
      const a = document.activeElement;
      if (a instanceof HTMLInputElement && a !== input && this.body.contains(a) && this.writing(a)) a.blur(); // saves it
      this.newText = ''; // the edit draws the dialog again, with an empty field
      if (this.edit((x) => addTask(x, { text, by: byName(this.host.ui.me()?.n ?? ''), a: this.filter === 'mine' ? this.host.ui.me() : undefined }), 'Úkol přidán.')) {
        input.value = '';
        draftChanged();
        this.focus('new-task');
        return;
      }
      this.newText = text;
      draftChanged();
      if (!this.ro() && workOf(this.host.project()).tasks.length >= WORK_TASKS_MAX) {
        this.host.say(`Úkolů je nejvíc, kolik projekt unese (${WORK_TASKS_MAX}) – nejdřív hotové smažte.`);
      }
    };
    // Enter only (not 'change'): blur followed by a click on „Přidat“ must not add the task twice.
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); doAdd(); }
    });
    addBtn.addEventListener('click', doAdd);
    add.append(input, addBtn);
    keepWith(input, addBtn);

    const seg = h('div', 'bb-seg wk-filter');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Zobrazit úkoly');
    for (const f of FILTERS) {
      const b = btn('btn small-btn', f.label);
      b.setAttribute('aria-pressed', String(this.filter === f.id));
      b.dataset.key = `filter-${f.id}`;
      b.addEventListener('click', () => {
        this.filter = f.id;
        this.render(true);
        this.focus(`filter-${f.id}`);
        announce(this.body.querySelector('.wk-count')?.textContent ?? '');
      });
      seg.append(b);
    }

    const list = h('ul', 'wk-tasks');
    list.setAttribute('aria-label', 'Úkoly projektu');
    const shown = filterTasks(w.tasks, this.filter, me);
    const today = todayIso();
    for (const t of shown) {
      const li = h('li', 'wk-task' + (t.done ? ' done' : '') + (overdue(t, today) ? ' overdue' : ''));
      li.dataset.item = `task:${t.id}`;
      const cb = h('input');
      cb.type = 'checkbox';
      cb.checked = !!t.done;
      cb.disabled = ro;
      cb.dataset.key = `done-${t.id}`;
      cb.setAttribute('aria-label', `Hotovo: ${t.text}`);
      cb.addEventListener('change', () => this.edit((x) => editTask(x, t.id, { done: cb.checked }), cb.checked ? 'Úkol je hotový.' : 'Úkol je znovu otevřený.'));
      const text = h('input', 'hub-input wk-text');
      text.type = 'text';
      text.value = text.dataset.saved = t.text;
      text.maxLength = WORK_TASK_TEXT_MAX * 2;
      text.disabled = ro;
      text.dataset.key = `text-${t.id}`;
      text.setAttribute('aria-label', 'Text úkolu');
      text.addEventListener('change', () => {
        if (!text.value.trim()) {
          text.value = workOf(this.host.project()).tasks.find((x) => x.id === t.id)?.text ?? t.text;
          this.host.say('Úkol bez textu nejde uložit – smažete ho tlačítkem ×.');
          return;
        }
        // Deleted meanwhile: the text is not lost (#571).
        if (!workOf(this.host.project()).tasks.some((x) => x.id === t.id)) return this.host.lost?.('wtask', t, 'text', text.value);
        this.edit((x) => editTask(x, t.id, { text: text.value }));
      });
      followProject(fieldPlace(text, 'wtask', t.id, 'text'), () => this.savedNow(text.dataset.key!), undefined, { max: WORK_TASK_TEXT_MAX });
      const who = menuButton(btn('btn small-btn wk-pick', `${t.a ? personLabel(t.a, me) : 'Nikomu'} ▾`, 'Komu je úkol přiřazený'));
      if (isMine(t.a, me)) who.classList.add('mine');
      who.dataset.key = `who-${t.id}`;
      who.setAttribute('aria-label', `Přiřazeno: ${t.a ? personLabel(t.a, me) : 'Nikomu'}`);
      who.disabled = ro;
      who.addEventListener('click', () => this.menu(who, 'Přiřazeno', assignItems(this.host.ui, t.a, (x) => this.edit((y) => editTask(y, t.id, { a: x }), x ? `Úkol přiřazen: ${x.n}.` : 'Přiřazení úkolu zrušeno.'))));
      const due = h('input', 'hub-input wk-due');
      due.type = 'date';
      due.value = t.due ?? '';
      due.disabled = ro;
      due.dataset.key = `due-${t.id}`;
      due.setAttribute('aria-label', `Termín${t.due ? ` (${dueLabel(t.due)}${overdue(t, today) ? ', po termínu' : ''})` : ''}`);
      due.title = overdue(t, today) ? 'Po termínu' : 'Termín (nepovinný)';
      // (The field stays while the rest is drawn again: what it saved last, not what it was drawn with.)
      let seen = t.due;
      due.addEventListener('change', () => {
        const theirs = workOf(this.host.project()).tasks.find((x) => x.id === t.id)?.due;
        if (!this.edit((x) => editTask(x, t.id, { due: due.value }))) return;
        const was = seen;
        seen = due.value || undefined;
        // Written over a day a collaborator set meanwhile (#688).
        const place = { col: 'wtask', item: t.id, field: 'due' };
        if (theirs !== was) {
          this.dueOver = { id: t.id, kept: due.value, other: theirs ?? '' };
          return tellOver(this.host.project(), place, due.value, theirs ?? '');
        }
        // Typed on (a day comes digit by digit): its record has the day that stays, so the other can be used. (The
        // other one on the way – 2. on the way to 21.: the record waits, only the day that stays decides.)
        const over = this.dueOver?.id === t.id ? this.dueOver : null;
        if (!over || due.value === over.other) return;
        clashed({ place, kept: due.value, other: over.other, instead: { kept: over.kept, other: over.other } });
        over.kept = due.value;
      });
      due.addEventListener('blur', () => {
        if (this.drawing) return;
        const over = this.dueOver?.id === t.id ? this.dueOver : null;
        this.dueOver = null;
        // The same day after all: nothing to choose from.
        if (over && due.value === over.other) clashed({ place: { col: 'wtask', item: t.id, field: 'due' }, kept: due.value, other: over.other, instead: { kept: over.kept, other: over.other } });
      });
      const refName = t.ref ? this.host.refName(t.ref) : '';
      const ref = menuButton(btn('btn small-btn wk-pick', t.ref ? `→ ${refName || 'smazané'} ▾` : 'Odkaz ▾', 'Na co úkol odkazuje (scéna nebo kartička)'));
      ref.dataset.key = `ref-${t.id}`;
      ref.addEventListener('click', () => this.menu(ref, 'Odkaz úkolu', this.refItems(t.id, t.ref, ro)));
      const up = btn('btn small-btn', '↑', 'Posunout výš');
      up.dataset.key = `up-${t.id}`;
      const down = btn('btn small-btn', '↓', 'Posunout níž');
      down.dataset.key = `down-${t.id}`;
      const i = w.tasks.indexOf(t);
      up.disabled = ro || i <= 0;
      down.disabled = ro || i >= w.tasks.length - 1;
      up.addEventListener('click', () => this.edit((x) => moveTask(x, t.id, -1)) && this.focus(up.disabled ? `down-${t.id}` : `up-${t.id}`));
      down.addEventListener('click', () => this.edit((x) => moveTask(x, t.id, 1)) && this.focus(`down-${t.id}`));
      const del = btn('btn small-btn danger', '×', `Smazat úkol „${t.text}“ (Ctrl+Z vrátí)`);
      del.dataset.key = `del-${t.id}`;
      del.disabled = ro;
      del.addEventListener('click', () => {
        const next = shown[shown.indexOf(t) + 1] ?? shown[shown.indexOf(t) - 1];
        if (this.edit((x) => deleteTask(x, t.id), 'Úkol smazán (Ctrl+Z ho vrátí).')) this.focus(next ? `text-${next.id}` : 'new-task');
      });
      const meta = h('div', 'wk-task-meta');
      meta.append(who, due, ref, up, down, del);
      if (t.by) meta.append(h('span', 'muted small', `přidal(a) ${t.by}`));
      li.append(cb, text, meta);
      list.append(li);
    }
    const count = h('p', 'muted small wk-count', shown.length ? `${tasksWord(shown.length)}${shown.length !== w.tasks.length ? ` z ${w.tasks.length}` : ''}` : w.tasks.length ? 'Filtru neodpovídá žádný úkol.' : 'Zatím žádné úkoly.');
    panel.append(add, seg, count, list);
  }

  private refItems(id: string, cur: WorkRef | undefined, ro: boolean): MenuItem[] {
    const items: MenuItem[] = [];
    if (cur) items.push({ label: `Otevřít: ${this.host.refName(cur) || 'smazané'}`, disabled: !this.host.refName(cur), action: () => this.host.openRef(cur) });
    if (!ro) {
      const scenes = this.host.scenes();
      const cards = this.host.cards();
      const on = (k: WorkRef['k'], x: string) => cur?.k === k && cur.id === x;
      items.push(
        { label: 'Scéna', disabled: !scenes.length, submenu: scenes.length ? scenes.map((s) => ({ label: `${on('scene', s.id) ? '✓ ' : ''}${s.label}`, action: () => void this.edit((x) => editTask(x, id, { ref: { k: 'scene', id: s.id } })) })) : undefined },
        { label: 'Kartička', disabled: !cards.length, submenu: cards.length ? cards.map((c) => ({ label: `${on('card', c.id) ? '✓ ' : ''}${c.label}`, action: () => void this.edit((x) => editTask(x, id, { ref: { k: 'card', id: c.id } })) })) : undefined },
        { label: 'Bez odkazu', disabled: !cur, action: () => void this.edit((x) => editTask(x, id, { ref: null })) },
      );
    }
    return items;
  }

  private renderStatuses(panel: HTMLElement, w: ProjectWork, ro: boolean) {
    const p = this.host.project();
    panel.append(h('p', 'muted small', 'Stavy platí pro scénář, scény, kartičky, akty a sekvence. Co měl smazaný stav, se ukáže bez stavu (Ctrl+Z ho vrátí).'));
    const list = h('ul', 'wk-statuses');
    list.setAttribute('aria-label', 'Stavy projektu');
    w.statuses.forEach((s, i) => {
      const li = h('li', 'wk-status-row');
      li.dataset.item = `status:${s.id}`;
      li.style.setProperty('--c', s.color);
      const color = h('input', 'wk-color');
      color.type = 'color';
      color.value = s.color;
      color.disabled = ro;
      color.dataset.key = `color-${s.id}`;
      color.setAttribute('aria-label', `Barva stavu ${statusName(s)}`);
      color.addEventListener('change', () => {
        const theirs = workOf(this.host.project()).statuses.find((x) => x.id === s.id)?.color;
        if (!this.edit((x) => editStatus(x, s.id, { color: color.value }))) return;
        if (theirs !== undefined && theirs !== s.color) tellOver(this.host.project(), { col: 'wst', item: s.id, field: 'color' }, color.value, theirs); // (as a task's day)
      });
      const name = h('input', 'hub-input wk-status-input');
      name.type = 'text';
      name.value = name.dataset.saved = s.name;
      name.placeholder = 'Bez názvu';
      name.maxLength = WORK_STATUS_NAME_MAX * 2;
      name.disabled = ro;
      name.dataset.key = `name-${s.id}`;
      name.setAttribute('aria-label', 'Název stavu');
      name.addEventListener('change', () => {
        // Deleted meanwhile: the name is not lost (#620, as a task's text).
        if (!workOf(this.host.project()).statuses.some((x) => x.id === s.id)) return this.host.lost?.('wst', s, 'name', name.value);
        this.edit((x) => editStatus(x, s.id, { name: name.value }));
      });
      followProject(fieldPlace(name, 'wst', s.id, 'name'), () => this.savedNow(name.dataset.key!), undefined, { max: WORK_STATUS_NAME_MAX });
      const uses = statusUses(p, s.id);
      const up = btn('btn small-btn', '↑', 'Posunout výš');
      up.dataset.key = `sup-${s.id}`;
      up.disabled = ro || i === 0;
      up.addEventListener('click', () => this.edit((x) => moveStatus(x, s.id, -1)) && this.focus(`sup-${s.id}`));
      const down = btn('btn small-btn', '↓', 'Posunout níž');
      down.dataset.key = `sdown-${s.id}`;
      down.disabled = ro || i === w.statuses.length - 1;
      down.addEventListener('click', () => this.edit((x) => moveStatus(x, s.id, 1)) && this.focus(`sdown-${s.id}`));
      const del = btn('btn small-btn danger', '×', `Smazat stav „${statusName(s)}“${uses ? ` (používá ho ${uses}×)` : ''}`);
      del.dataset.key = `sdel-${s.id}`;
      del.disabled = ro;
      del.addEventListener('click', () => {
        const next = w.statuses[i + 1] ?? w.statuses[i - 1];
        if (this.edit((x) => deleteStatus(x, s.id), `Stav smazán${uses ? ` – ${uses}× se teď ukazuje bez stavu` : ''} (Ctrl+Z ho vrátí).`)) this.focus(next ? `name-${next.id}` : 'add-status');
      });
      li.append(color, name, h('span', 'muted small wk-uses', uses ? `${uses}×` : 'nepoužitý'), up, down, del);
      list.append(li);
    });
    const actions = h('div', 'wk-add');
    const add = btn('btn small-btn', '+ Přidat stav');
    add.dataset.key = 'add-status';
    add.disabled = ro || w.statuses.length >= WORK_STATUSES_MAX;
    if (w.statuses.length >= WORK_STATUSES_MAX) add.title = `Stavů je nejvíc, kolik projekt unese (${WORK_STATUSES_MAX}).`;
    add.addEventListener('click', () => {
      let id = '';
      if (this.edit((x) => (id = addStatus(x, 'Nový stav', STATUS_COLORS[x.statuses.length % STATUS_COLORS.length])), 'Stav přidán.')) this.focus(`name-${id}`);
    });
    actions.append(add);
    if (!w.statuses.length) {
      const sug = btn('btn small-btn', 'Přidat navržené stavy', SUGGESTED_STATUSES.map((x) => x.name).join(', '));
      sug.dataset.key = 'add-suggested';
      sug.disabled = ro;
      sug.addEventListener('click', () => this.edit((x) => addSuggestedStatuses(x), 'Přidány navržené stavy.') && this.focus('add-status'));
      actions.append(sug);
    }
    panel.append(list, actions);
  }
}
