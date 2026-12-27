/**
 * Dialogs of the script's colours (#278, D-147): „Barvy záhlaví scén“ (rules: the part of the heading, the
 * text, the colour; the first that matches wins) and „Barvy postav“ (every character of the script with its
 * colour; automatic until set). Every change is one step of the editor's Zpět / Znovu (the host records
 * it); a colour picked several times while its picker is open is one step.
 */
import { showNote } from './announce';
import { openColorPop } from './colorpop';
import { openModal } from './focusreturn';
import { shortcutLetter } from './keys';
import { clashed } from './livefield';
import { HEADING_FIELDS, type Block, type HeadingField, type Project } from './types';
import { charIndex, charStep, emptyStep, HEADING_FIELD_LABELS, newRule, ruleColor, ruleMatches, rulesStep, scriptCharacters, type ColorStep } from './scriptcolors';

/** The shortcut of „Zvýraznit postavy“ (tooltips, the File menu, the key handler). */
export const HIGHLIGHT_KEY = 'Ctrl+Shift+H';

export interface ScriptColorsHost {
  project(): Project;
  blocks(): Block[];
  /** Why the colours can't be changed now (read-only, the shared colours not shown yet), else null. */
  locked(): string | null;
  /** Applies a step now and records it as one step of Zpět / Znovu; false = not done. */
  step(step: ColorStep): boolean;
  /** The last recorded step changed (a colour picked again while its picker is open): its new `after` set. */
  restep(step: ColorStep): void;
  /** A recorded step turned out to change nothing (a colour picked back): out of the history. */
  forget(step: ColorStep): void;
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
const fieldLabel = (f: string) => HEADING_FIELD_LABELS[f as HeadingField] ?? 'Neznámá část (novější verze)';

export class ScriptColorsView {
  readonly rulesDlg: HTMLDialogElement;
  readonly charsDlg: HTMLDialogElement;
  private rulesList: HTMLElement;
  private charsList: HTMLElement;
  /** What the open dialog shows (redrawn only when it changes – a collaborator typing in the script doesn't). */
  private shown = '';
  /** Steps made in the open dialog (its Ctrl+Z / Ctrl+Shift+Z reach only these) and of them undone. */
  private done = 0;
  private undone = 0;
  /** A rule's text being committed in place: the host's redraw after the step waits (#309). */
  private inPlace = false;
  /** The rules are being drawn (a field taken out of the page loses the focus – that commits nothing). */
  private drawing = false;

  constructor(private host: ScriptColorsHost) {
    this.rulesDlg = this.dialog('dlg-hrules', 'Barvy záhlaví scén', 'Záhlaví scény dostane barvu prvního pravidla, které mu odpovídá. Velká a malá písmena ani diakritika se nerozlišují.');
    this.rulesList = h('div', 'hr-list');
    this.rulesList.setAttribute('role', 'list');
    const add = btn('btn', '+ Přidat pravidlo');
    add.dataset.add = '';
    add.dataset.focus = 'add';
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
    const lock = h('p', 'colors-lock');
    lock.hidden = true;
    const body = h('div', 'colors-body');
    const actions = h('div', 'dlg-actions');
    const done = h('button', 'btn primary', 'Hotovo');
    done.value = 'done';
    actions.append(done);
    form.append(t, h('p', 'muted', intro), lock, body, actions);
    d.append(form);
    // Enter in a text field commits it (change), never closes the dialog. Ctrl+Z / Ctrl+Shift+Z (Ctrl+Y)
    // outside a text field: Zpět / Znovu of the changes made in this dialog (a text field keeps its own).
    // On the dialog itself, not only its form (#306): a click on its title focuses the dialog, and a key
    // let through there would be the browser's own undo – the script's typing from before the dialog.
    d.addEventListener('keydown', (e) => {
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
      // In the open colour picker (put into the dialog): nothing – its choice is one step still being made.
      if (t.closest('.color-pop')) return;
      if (k === 'y' || e.shiftKey) {
        if (!this.undone) return;
        this.undone--;
        this.done++;
        this.host.redo();
      } else {
        if (!this.done) return;
        this.done--;
        this.undone++;
        this.host.undo();
      }
      this.refresh(true);
    });
    d.addEventListener('close', () => {
      this.done = 0;
      this.undone = 0;
    });
    document.body.append(d);
    return d;
  }

  private body(d: HTMLDialogElement): HTMLElement {
    return d.querySelector<HTMLElement>('.colors-body')!;
  }

  private ro(): boolean {
    return this.host.locked() !== null;
  }

  /** The lock's reason shown above the list (none = hidden). */
  private showLock(d: HTMLDialogElement) {
    const why = this.host.locked();
    const p = d.querySelector<HTMLElement>('.colors-lock')!;
    showNote(p, why);
  }

  private record(s: ColorStep | null): boolean {
    if (!s || !this.host.step(s)) return false;
    this.done++;
    this.undone = 0;
    return true;
  }

  openRules() {
    if (this.rulesDlg.open || this.charsDlg.open) return;
    this.renderRules();
    openModal(this.rulesDlg);
    if (!this.rules().length && !this.ro()) this.rulesDlg.querySelector<HTMLElement>('[data-add]')?.focus();
  }

  openChars() {
    if (this.rulesDlg.open || this.charsDlg.open) return;
    this.renderChars();
    openModal(this.charsDlg);
  }

  /**
   * Redraws an open dialog when what it shows changed (Zpět / Znovu, a collaborator's colours); `force` always.
   * The focused control stays focused, a rule's text being typed (not committed yet) stays as typed.
   */
  refresh(force = false) {
    const d = this.rulesDlg.open ? this.rulesDlg : this.charsDlg.open ? this.charsDlg : null;
    if (!d || (this.inPlace && !force)) return;
    if (!force && this.sig(d) === this.shown) return;
    const keep = document.activeElement as HTMLElement | null;
    const sel = keep && d.contains(keep) ? keep.dataset.focus : undefined;
    const typed = keep instanceof HTMLInputElement && keep.dataset.text !== undefined && keep.value !== keep.dataset.saved ? { value: keep.value, base: keep.dataset.base ?? keep.dataset.saved } : null;
    if (d === this.rulesDlg) this.renderRules();
    else this.renderChars();
    const el = sel ? d.querySelector<HTMLElement>(`[data-focus="${CSS.escape(sel)}"]`) : null;
    if (el && typed !== null && el instanceof HTMLInputElement) [el.value, el.dataset.base] = [typed.value, typed.base];
    el?.focus();
  }

  private sig(d: HTMLDialogElement): string {
    const p = this.host.project();
    if (d === this.rulesDlg) return JSON.stringify([p.scriptColors?.rules ?? [], this.heads(), this.host.locked()]);
    return JSON.stringify([scriptCharacters(this.host.blocks(), p.scriptColors, p.bible), this.host.locked()]);
  }

  /** A character's colour set: a step from the project as it is now (its characters, their colours). */
  private charStep(key: string, color: string): ColorStep | null {
    const p = this.host.project();
    return charStep(p.scriptColors, key, color, charIndex(this.host.blocks(), p.bible));
  }

  private heads(): string[] {
    return this.host.blocks().filter((b) => b.type === 'scene').map((b) => b.text);
  }

  // ------------------------------------------------------------------ rules

  private rules() {
    return this.host.project().scriptColors?.rules ?? [];
  }

  private addRule() {
    const rules = this.rules();
    if (this.ro() || !this.record(rulesStep(rules, { add: newRule('location', '', ruleColor(rules.length)) }))) return;
    this.renderRules();
    // The new rule's text field: type what it looks for.
    const rows = this.rulesList.querySelectorAll<HTMLInputElement>('input[data-text]');
    rows[rows.length - 1]?.focus();
  }

  /** A change from a row's control: one step; the list redrawn only when it changed (the focus kept). */
  private change(change: Parameters<typeof rulesStep>[1]) {
    if (this.ro()) return;
    if (this.record(rulesStep(this.rules(), change))) this.refresh(true);
  }

  renderRules() {
    const rules = this.rules();
    const ro = this.ro();
    const heads = this.heads();
    this.showLock(this.rulesDlg);
    const rows = rules.map((r, i) => {
      const row = h('div', 'hr-row');
      row.setAttribute('role', 'listitem');
      row.dataset.rule = r.id;
      const sw = btn('swatch', '', `Barva pravidla ${i + 1}`);
      sw.style.background = r.color;
      sw.dataset.focus = `c:${r.id}`;
      sw.disabled = ro;
      sw.addEventListener('click', () => this.pick(sw, r.color, (c) => rulesStep(this.rules(), { set: r.id, patch: { color: c } })));
      const field = h('select');
      field.setAttribute('aria-label', `Část záhlaví – pravidlo ${i + 1}`);
      field.dataset.focus = `f:${r.id}`;
      const fields: string[] = HEADING_FIELDS.includes(r.field as HeadingField) ? [...HEADING_FIELDS] : [...HEADING_FIELDS, r.field];
      for (const f of fields) {
        const o = h('option', '', fieldLabel(f));
        o.value = f;
        field.append(o);
      }
      field.value = r.field;
      field.disabled = ro;
      field.addEventListener('change', () => this.change({ set: r.id, patch: { field: field.value } }));
      const text = h('input');
      text.type = 'text';
      text.value = r.text;
      text.placeholder = r.field === 'time' ? 'např. NOC' : r.field === 'prefix' ? 'např. EXT' : 'např. KAVÁRNA';
      text.setAttribute('aria-label', `Text, který záhlaví obsahuje – pravidlo ${i + 1}`);
      text.dataset.text = '';
      text.dataset.saved = r.text;
      text.dataset.focus = `t:${r.id}`;
      text.maxLength = 200;
      text.readOnly = ro;
      const n = r.text.trim() ? heads.filter((t) => ruleMatches(r, t)).length : 0;
      const count = h('span', 'hr-count muted', r.text.trim() ? scenesWord(n) : '—');
      // The text is committed in place: the row is not redrawn (a click on another row's button right after
      // typing lands on that button, never on a redrawn one).
      // The step's redraw by the host (colours changed) waits too (#309): the change comes on the pointer
      // going down on ✕ / ↑ / ↓ (the field loses focus), and a redrawn row would swallow that click.
      const commit = () => {
        if (this.ro()) return;
        // Written back to what it was: no change – the collaborator's text stays (#688).
        if (text.dataset.base !== undefined && text.value === text.dataset.base) {
          text.value = text.dataset.saved!;
          delete text.dataset.base;
          return;
        }
        const theirs = this.rules().find((x) => x.id === r.id)?.text;
        const over = text.dataset.base !== undefined && theirs !== undefined && theirs !== text.dataset.base ? theirs : undefined;
        delete text.dataset.base;
        this.inPlace = true;
        let ok: boolean;
        try {
          ok = this.record(rulesStep(this.rules(), { set: r.id, patch: { text: text.value } }));
        } finally {
          this.inPlace = false;
        }
        if (!ok) return;
        const now = this.rules().find((x) => x.id === r.id);
        if (!now) return;
        text.value = now.text;
        text.dataset.saved = now.text;
        // Written over a collaborator's (#688): the rules have no place in the list of conflicts (D-147), so it is said.
        if (over !== undefined) clashed({ kept: now.text, other: over });
        count.textContent = now.text.trim() ? scenesWord(heads.filter((t) => ruleMatches(now, t)).length) : '—';
        this.shown = this.sig(this.rulesDlg);
      };
      // #571: the text of a rule deleted meanwhile is dropped (to be kept as a conflict).
      text.addEventListener('change', commit);
      // Text put back after a collaborator's change drew the row again (refresh) is no typing for the browser –
      // no `change` would come and it would be lost when the field is left (#572).
      text.addEventListener('blur', () => {
        if (!this.drawing && text.value !== text.dataset.saved) commit();
      });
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
    this.drawing = true;
    this.rulesList.replaceChildren(...(rows.length ? rows : [h('p', 'muted', 'Zatím žádné pravidlo. Například: Denní doba obsahuje NOC → tmavě modrá.')]));
    this.drawing = false;
    const add = this.rulesDlg.querySelector<HTMLButtonElement>('[data-add]');
    if (add) add.disabled = ro;
    this.shown = this.sig(this.rulesDlg);
  }

  // ------------------------------------------------------------------ characters

  renderChars() {
    const p = this.host.project();
    const ro = this.ro();
    this.showLock(this.charsDlg);
    const chars = scriptCharacters(this.host.blocks(), p.scriptColors, p.bible);
    const rows = chars.map((c) => {
      const row = h('div', 'cc-row');
      row.setAttribute('role', 'listitem');
      row.dataset.char = c.key;
      const sw = btn('swatch', '', `Barva postavy ${c.name}`);
      sw.style.background = c.color;
      sw.dataset.focus = `c:${c.key}`;
      sw.disabled = ro;
      sw.addEventListener('click', () => this.pick(sw, c.color, (col) => this.charStep(c.key, col)));
      const name = h('span', 'cc-name', c.name);
      const info = h('span', 'muted', `${cuesWord(c.cues)} · ${c.own ? 'vlastní barva' : 'automatická'}`);
      const reset = btn('btn', 'Automaticky', `Vrátit automatickou barvu postavy ${c.name}`);
      reset.dataset.focus = `r:${c.key}`;
      reset.disabled = ro || !c.own;
      reset.addEventListener('click', () => {
        if (this.ro()) return;
        this.record(this.charStep(c.key, ''));
        this.renderChars();
        this.charsList.querySelector<HTMLElement>(`[data-focus="${CSS.escape(`c:${c.key}`)}"]`)?.focus();
      });
      row.append(sw, name, info, reset);
      return row;
    });
    this.charsList.replaceChildren(...(rows.length ? rows : [h('p', 'muted', 'Ve scénáři zatím nejsou žádné postavy.')]));
    this.shown = this.sig(this.charsDlg);
  }

  // ------------------------------------------------------------------ colour picker

  /**
   * Opens the colour picker of a swatch. The first pick records a step; picking again while it is open
   * changes that step (one Zpět for the whole choice); picked back to where it was = no step at all.
   */
  private pick(anchor: HTMLElement, current: string, make: (color: string) => ColorStep | null) {
    if (this.ro()) return;
    let first: ColorStep | null = null;
    const focusKey = anchor.dataset.focus;
    const dlg = anchor.closest('dialog');
    openColorPop(
      anchor,
      current,
      (color) => {
        if (this.ro()) return;
        const s = make(color);
        if (!first) {
          if (!s || !this.record(s)) return;
          first = s;
        } else {
          // From the state after the earlier pick: only its `after` is new (the same rule / character).
          if (!s || s.kind !== first.kind) return;
          first.after = s.after as never;
          this.host.restep(first);
        }
        anchor.style.background = color;
      },
      {
        label: 'Výběr barvy',
        container: dlg ?? undefined,
        onClose: () => {
          if (first && emptyStep(first)) {
            this.host.forget(first);
            this.done = Math.max(0, this.done - 1);
          }
          first = null;
          this.refresh(true);
          // The swatch was drawn anew: the focus goes back to it.
          if (focusKey && dlg?.open) dlg.querySelector<HTMLElement>(`[data-focus="${CSS.escape(focusKey)}"]`)?.focus();
        },
      },
    );
  }
}
