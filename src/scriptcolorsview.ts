/**
 * Dialogs of the script's colours (#278, D-147): „Barvy záhlaví scén“ (rules: the part of the heading, the
 * text, the colour; the first that matches wins) and „Barvy postav“ (every character of the script with its
 * colour; automatic until set). Every change is one step of the editor's Zpět / Znovu (the host records
 * it); a colour picked several times while its picker is open is one step.
 */
import { openColorPop } from './colorpop';
import { shortcutLetter } from './keys';
import { HEADING_FIELDS, type Block, type HeadingField, type Project } from './types';
import { charStep, HEADING_FIELD_LABELS, newRule, ruleColor, ruleMatches, rulesStep, scriptCharacters, type ColorStep } from './scriptcolors';

/** The shortcut of „Zvýraznit postavy“ (tooltips, the File menu, the key handler). */
export const HIGHLIGHT_KEY = 'Ctrl+Shift+H';

export interface ScriptColorsHost {
  project(): Project;
  blocks(): Block[];
  readOnly(): boolean;
  /** Applies a step now and records it as one step of Zpět / Znovu. */
  step(step: ColorStep): void;
  /** The last recorded step changed (a colour picked again while its picker is open): apply its new `after`. */
  restep(step: ColorStep): void;
  /** Zpět / Znovu of the editor's history (Ctrl+Z / Ctrl+Shift+Z in a dialog, outside a text field). */
  undo(): void;
  redo(): void;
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

const scenesWord = (n: number) => (n === 1 ? '1 scéna' : n >= 2 && n <= 4 ? `${n} scény` : `${n} scén`);
const cuesWord = (n: number) => (n === 0 ? 'nemluví' : n === 1 ? '1 replika' : n >= 2 && n <= 4 ? `${n} repliky` : `${n} replik`);

export class ScriptColorsView {
  readonly rulesDlg: HTMLDialogElement;
  readonly charsDlg: HTMLDialogElement;
  private rulesList: HTMLElement;
  private charsList: HTMLElement;
  /** The step a colour picker that is open recorded (picked again = the same step). */
  private live: ColorStep | null = null;

  constructor(private host: ScriptColorsHost) {
    this.rulesDlg = this.dialog('dlg-hrules', 'Barvy záhlaví scén', 'Záhlaví scény dostane barvu prvního pravidla, které mu odpovídá. Velká a malá písmena ani diakritika se nerozlišují.');
    this.rulesList = h('div', 'hr-list');
    this.rulesList.setAttribute('role', 'list');
    const add = btn('btn', '+ Přidat pravidlo');
    add.dataset.add = '';
    add.addEventListener('click', () => this.addRule());
    this.body(this.rulesDlg).append(this.rulesList, add);

    this.charsDlg = this.dialog('dlg-charcolors', 'Barvy postav', `Dialog každé postavy se podbarví její barvou, když je zapnuté Zvýraznit postavy (${HIGHLIGHT_KEY}). Barva je automatická, dokud ji nezměníte.`);
    this.charsList = h('div', 'cc-list');
    this.charsList.setAttribute('role', 'list');
    this.body(this.charsDlg).append(this.charsList);
  }

  private dialog(id: string, title: string, intro: string): HTMLDialogElement {
    const d = h('dialog', 'colors-dialog');
    d.id = id;
    d.setAttribute('aria-labelledby', `${id}-title`);
    const form = h('form');
    form.method = 'dialog';
    const t = h('h2', '', title);
    t.id = `${id}-title`;
    const body = h('div', 'colors-body');
    const actions = h('div', 'dlg-actions');
    const done = h('button', 'btn primary', 'Hotovo');
    done.value = 'done';
    actions.append(done);
    form.append(t, h('p', 'muted', intro), body, actions);
    d.append(form);
    // Enter in a text field commits it (change), never closes the dialog. Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y)
    // outside a text field: Zpět / Znovu of the colours (a text field keeps its own).
    form.addEventListener('keydown', (e) => {
      const t = e.target as HTMLElement;
      if (e.key === 'Enter' && t.tagName === 'INPUT') {
        e.preventDefault();
        t.dispatchEvent(new Event('change', { bubbles: true }));
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || t.tagName === 'INPUT') return;
      const k = shortcutLetter(e);
      if (k !== 'z' && k !== 'y') return;
      e.preventDefault();
      if (k === 'y' || e.shiftKey) this.host.redo();
      else this.host.undo();
      this.refresh();
    });
    document.body.append(d);
    return d;
  }

  private body(d: HTMLDialogElement): HTMLElement {
    return d.querySelector<HTMLElement>('.colors-body')!;
  }

  openRules() {
    if (this.rulesDlg.open || this.charsDlg.open) return;
    this.renderRules();
    this.rulesDlg.showModal();
    if (!this.host.project().scriptColors?.rules.length && !this.host.readOnly()) this.rulesDlg.querySelector<HTMLElement>('[data-add]')?.focus();
  }

  openChars() {
    if (this.rulesDlg.open || this.charsDlg.open) return;
    this.renderChars();
    this.charsDlg.showModal();
  }

  /** Redraws an open dialog (after Zpět / Znovu or a collaborator's change); the focused control stays. */
  refresh() {
    const keep = document.activeElement as HTMLElement | null;
    const sel = keep?.dataset.focus;
    if (this.rulesDlg.open) this.renderRules();
    if (this.charsDlg.open) this.renderChars();
    if (sel) (this.rulesDlg.open ? this.rulesDlg : this.charsDlg).querySelector<HTMLElement>(`[data-focus="${CSS.escape(sel)}"]`)?.focus();
  }

  // ------------------------------------------------------------------ rules

  private rules() {
    return this.host.project().scriptColors?.rules ?? [];
  }

  private addRule() {
    const rules = this.rules();
    const s = rulesStep(rules, { add: newRule('location', '', ruleColor(rules.length)) });
    if (!s || this.host.readOnly()) return;
    this.host.step(s);
    this.renderRules();
    // The new rule's text field: type what it looks for.
    const rows = this.rulesList.querySelectorAll<HTMLInputElement>('input[data-text]');
    rows[rows.length - 1]?.focus();
  }

  private change(change: Parameters<typeof rulesStep>[1]) {
    if (this.host.readOnly()) return;
    const s = rulesStep(this.rules(), change);
    if (s) this.host.step(s);
    this.renderRules();
  }

  renderRules() {
    const rules = this.rules();
    const ro = this.host.readOnly();
    const heads = this.host.blocks().filter((b) => b.type === 'scene').map((b) => b.text);
    const rows = rules.map((r, i) => {
      const row = h('div', 'hr-row');
      row.setAttribute('role', 'listitem');
      row.dataset.rule = r.id;
      const sw = btn('swatch', '', `Barva pravidla ${i + 1}`);
      sw.style.background = r.color;
      sw.dataset.focus = `c:${r.id}`;
      sw.disabled = ro;
      sw.addEventListener('click', () => this.pick(sw, r.color, (c) => rulesStep(this.rules(), { set: r.id, patch: { color: c } }), () => this.renderRules()));
      const field = h('select');
      field.setAttribute('aria-label', `Část záhlaví – pravidlo ${i + 1}`);
      field.dataset.focus = `f:${r.id}`;
      for (const f of HEADING_FIELDS) {
        const o = h('option', '', HEADING_FIELD_LABELS[f]);
        o.value = f;
        field.append(o);
      }
      field.value = r.field;
      field.disabled = ro;
      field.addEventListener('change', () => this.change({ set: r.id, patch: { field: field.value as HeadingField } }));
      const text = h('input');
      text.type = 'text';
      text.value = r.text;
      text.placeholder = r.field === 'time' ? 'např. NOC' : r.field === 'prefix' ? 'např. EXT' : 'např. KAVÁRNA';
      text.setAttribute('aria-label', `Text, který záhlaví obsahuje – pravidlo ${i + 1}`);
      text.dataset.text = '';
      text.dataset.focus = `t:${r.id}`;
      text.maxLength = 200;
      text.readOnly = ro;
      text.addEventListener('change', () => this.change({ set: r.id, patch: { text: text.value } }));
      const n = r.text.trim() ? heads.filter((t) => ruleMatches(r, t)).length : 0;
      const count = h('span', 'hr-count muted', r.text.trim() ? scenesWord(n) : '—');
      const up = btn('btn icon-only', '↑', `Posunout pravidlo ${i + 1} výš`);
      up.dataset.focus = `u:${r.id}`;
      up.disabled = ro || i === 0;
      up.addEventListener('click', () => this.change({ move: r.id, by: -1 }));
      const down = btn('btn icon-only', '↓', `Posunout pravidlo ${i + 1} níž`);
      down.dataset.focus = `d:${r.id}`;
      down.disabled = ro || i === rules.length - 1;
      down.addEventListener('click', () => this.change({ move: r.id, by: 1 }));
      const del = btn('btn icon-only', '✕', `Smazat pravidlo ${i + 1}`);
      del.disabled = ro;
      del.addEventListener('click', () => {
        this.change({ remove: r.id });
        this.rulesDlg.querySelector<HTMLElement>('[data-add]')?.focus();
      });
      row.append(sw, field, text, count, up, down, del);
      return row;
    });
    this.rulesList.replaceChildren(...(rows.length ? rows : [h('p', 'muted', 'Zatím žádné pravidlo. Například: Denní doba obsahuje NOC → tmavě modrá.')]));
    const add = this.rulesDlg.querySelector<HTMLButtonElement>('[data-add]');
    if (add) add.disabled = ro;
  }

  // ------------------------------------------------------------------ characters

  renderChars() {
    const p = this.host.project();
    const ro = this.host.readOnly();
    const chars = scriptCharacters(this.host.blocks(), p.scriptColors, p.bible);
    const rows = chars.map((c) => {
      const row = h('div', 'cc-row');
      row.setAttribute('role', 'listitem');
      row.dataset.char = c.key;
      const sw = btn('swatch', '', `Barva postavy ${c.name}`);
      sw.style.background = c.color;
      sw.dataset.focus = `c:${c.key}`;
      sw.disabled = ro;
      sw.addEventListener('click', () => this.pick(sw, c.color, (col) => charStep(this.host.project().scriptColors, c.key, col), () => this.renderChars()));
      const name = h('span', 'cc-name', c.name);
      const info = h('span', 'muted', `${cuesWord(c.cues)} · ${c.own ? 'vlastní barva' : 'automatická'}`);
      const reset = btn('btn', 'Automaticky', `Vrátit automatickou barvu postavy ${c.name}`);
      reset.dataset.focus = `r:${c.key}`;
      reset.disabled = ro || !c.own;
      reset.addEventListener('click', () => {
        const s = charStep(this.host.project().scriptColors, c.key, '');
        if (s && !this.host.readOnly()) this.host.step(s);
        this.renderChars();
        this.charsList.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`c:${c.key}`)}"]`)?.focus();
      });
      row.append(sw, name, info, reset);
      return row;
    });
    this.charsList.replaceChildren(...(rows.length ? rows : [h('p', 'muted', 'Ve scénáři zatím nejsou žádné postavy.')]));
  }

  // ------------------------------------------------------------------ colour picker

  /**
   * Opens the colour picker of a swatch. The first pick records a step; picking again while it is open
   * changes that step (one Zpět for the whole choice).
   */
  private pick(anchor: HTMLElement, current: string, make: (color: string) => ColorStep | null, redraw: () => void) {
    if (this.host.readOnly()) return;
    this.live = null;
    let first: ColorStep | null = null;
    openColorPop(
      anchor,
      current,
      (color) => {
        if (this.host.readOnly()) return;
        if (!this.live) {
          const s = make(color);
          if (!s) return;
          first = s;
          this.live = s;
          this.host.step(s);
        } else {
          const s = make(color);
          // From the state before the first pick: the step's `after` is the new colour.
          if (!s || !first) return;
          if (first.kind === 'rules' && s.kind === 'rules') first.after = s.after;
          else if (first.kind === 'char' && s.kind === 'char') first.after = s.after;
          this.host.restep(first);
        }
        anchor.style.background = color;
      },
      {
        label: 'Výběr barvy',
        container: anchor.closest('dialog') ?? undefined,
        onClose: () => {
          this.live = null;
          redraw();
        },
      },
    );
  }
}
