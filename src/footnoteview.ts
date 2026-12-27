/**
 * The bubble of a footnote in the script (#359, D-177): its number and text, „Smazat poznámku“. Opened when a
 * footnote is inserted (palette, format bar, the script's menu) and by a click on its mark. The text is written
 * into the script when the bubble closes (Enter, Esc, a click elsewhere) – one step of Zpět / Znovu; an empty
 * new footnote is removed again (nothing left behind).
 */
import type { ScriptEditor } from './editor';
import type { LostEdit } from './goneedit';
import { savedOver } from './formsave';
import { clashed } from './livefield';
import { FOOTNOTE_MAX } from './textmarks';
import { wrote } from './writingplace';
import { FN_CLASS } from './formatdom';
import { DEFAULT_SCRIPT_LANG } from './scriptlang';
import { setSpellLang } from './spell/system';

export interface FootnoteHost {
  editor: ScriptEditor;
  /** Whether the script can't be changed now (read-only, a dialog open). */
  readOnly(): boolean;
  notify(msg: string): void;
  /** The script shown (when another workspace is) before a footnote goes in. */
  showScript(): void;
  /** The script's language (#535): the footnote's text is part of the script; absent = Czech. */
  lang?(): string;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

/** Said when a footnote can't go where the caret is. */
export const FOOTNOTE_NOT_HERE = 'Poznámku pod čarou vložte za slovo v textu scénáře (ne do pracovní poznámky).';

/** Said when a footnote being deleted was changed by a collaborator meanwhile: their text is shown first. */
export const FOOTNOTE_DELETE_CHANGED = 'Poznámku pod čarou mezitím změnil kolega. Teď vidíte jeho text; smažete ji dalším kliknutím na Smazat poznámku.';

/** Said when a footnote emptied here was changed by a collaborator meanwhile: it stays. */
export const FOOTNOTE_CHANGED = 'Poznámku pod čarou mezitím změnil kolega, proto zůstala s jeho textem.';

export class FootnoteBubble {
  readonly el: HTMLDivElement;
  private label: HTMLSpanElement;
  private input: HTMLTextAreaElement;
  private removeBtn: HTMLButtonElement;
  private cur: { id: string; text: string; fresh: boolean } | null = null;

  constructor(private host: FootnoteHost) {
    this.el = document.createElement('div');
    this.el.className = 'fn-bubble';
    this.el.hidden = true;
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Poznámka pod čarou');
    this.label = document.createElement('span');
    this.label.className = 'fn-bubble-n';
    this.input = document.createElement('textarea');
    this.input.className = 'fn-bubble-text';
    this.input.rows = 3;
    this.input.maxLength = FOOTNOTE_MAX;
    this.input.placeholder = 'Text poznámky pod čarou';
    this.input.setAttribute('aria-label', 'Text poznámky pod čarou');
    const done = document.createElement('button');
    done.type = 'button';
    done.className = 'btn';
    done.textContent = 'Hotovo';
    done.title = 'Uložit text poznámky (Enter)';
    done.addEventListener('click', () => this.close(true));
    this.removeBtn = document.createElement('button');
    this.removeBtn.type = 'button';
    this.removeBtn.className = 'btn danger';
    this.removeBtn.textContent = 'Smazat poznámku';
    this.removeBtn.addEventListener('click', () => this.remove());
    const row = document.createElement('div');
    row.className = 'fn-bubble-actions';
    row.append(this.removeBtn, done);
    const head = document.createElement('div');
    head.className = 'fn-bubble-head';
    head.append(this.label);
    this.el.append(head, this.input, row);
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.close(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        this.close(true);
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.cur || this.el.contains(e.target as Node) || (e.target as Element).closest?.('dialog')) return; // (a dialog over it is no place outside)
      // A click on another mark opens that one (the script's click handler) – this one is closed first.
      this.close(false);
    }, true);
    document.body.append(this.el);
  }

  get isOpen(): boolean {
    return !!this.cur;
  }

  /** „Vložit poznámku pod čarou“: a footnote after the character before the caret, its bubble opened. */
  insert(): boolean {
    if (this.host.readOnly()) return false;
    this.close(true);
    this.host.showScript();
    const n = this.host.editor.insertFootnote();
    if (!n) {
      this.host.notify(FOOTNOTE_NOT_HERE);
      return false;
    }
    this.open(n.id, n.text, n.fresh);
    return true;
  }

  /**
   * A click in the script on a footnote's number (`x`: right of its character – a click on the character itself
   * only puts the caret there) – its bubble. True = handled.
   */
  click(target: EventTarget | null, x?: number): boolean {
    const n = this.host.editor.footnoteAt(target as Node | null);
    if (!n) return false;
    const t = target as Node | null;
    const span = (t instanceof HTMLElement ? t : t?.parentElement)?.closest<HTMLElement>(`.${FN_CLASS}`);
    if (x !== undefined && span && x < span.getBoundingClientRect().right - 1) return false;
    this.open(n.id, n.text, false);
    return true;
  }

  /** The script changed by someone else: a bubble whose footnote is gone closes (nothing to write it to). */
  refresh() {
    if (this.cur && !this.markOf(this.cur.id)) {
      // What was being written is not lost (#571).
      const [c, text] = [this.cur, this.input.value.replace(/\s+/g, ' ').trim()];
      this.cur = null;
      if (text !== c.text) this.host.lost?.('footnote', c, 'text', text);
      this.el.hidden = true;
    }
  }

  /** Opens the bubble of a footnote by its id (next to its mark). */
  open(id: string, text: string, fresh: boolean) {
    this.close(true);
    const mark = this.markOf(id);
    if (!mark) return;
    this.cur = { id, text, fresh };
    const no = this.numberOf(id);
    this.label.textContent = no ? `Poznámka pod čarou ${no}` : 'Poznámka pod čarou';
    this.input.value = text;
    // The device's spelling check only in its own language (#535, as #506 – src/spell/system.ts).
    setSpellLang(this.input, this.host.lang?.() ?? DEFAULT_SCRIPT_LANG);
    const ro = this.host.readOnly();
    this.input.readOnly = ro;
    this.removeBtn.disabled = ro;
    this.el.hidden = false;
    const r = mark.getBoundingClientRect();
    const w = Math.min(360, window.innerWidth - 16);
    this.el.style.width = `${w}px`;
    this.el.style.left = `${Math.max(8, Math.min(r.left - 16, window.innerWidth - w - 8))}px`;
    const below = r.bottom + 8;
    const h = this.el.offsetHeight || 140;
    this.el.style.top = `${below + h > window.innerHeight - 8 ? Math.max(8, r.top - h - 8) : below}px`;
    this.input.focus();
    this.input.setSelectionRange(text.length, text.length);
  }

  /**
   * What is written goes into the script with the bubble left open (the tab is hidden, or the browser asks before closing
   * it, #720). An emptied text waits for the closing: only that removes the footnote.
   */
  keep() {
    const c = this.cur;
    const text = this.input.value.replace(/\s+/g, ' ').trim();
    if (!c || !text || text === c.text || this.input.readOnly || !this.markOf(c.id)) return;
    if (!this.write(c, text)) return; // (read-only meanwhile: what is written stays in the bubble)
    const now = this.host.editor.footnoteAt(this.markOf(c.id))?.text ?? text;
    c.text = now;
    if (now !== text) this.input.value = now; // with a collaborator's words
  }

  /** Closes the bubble; `save`: its text written (a new footnote left empty is removed). */
  close(save: boolean) {
    const c = this.cur;
    if (!c) return;
    this.cur = null;
    this.el.hidden = true;
    const text = this.input.value.replace(/\s+/g, ' ').trim();
    // Read-only now (a dialog opened over the bubble): the editor itself refuses when the script can't change.
    // A new footnote and its text are one step of Zpět / Znovu; one left empty goes again (a new one with its
    // step – as if never inserted; an emptied one as a step of its own).
    // Changed by a collaborator while the bubble was open (#688): both, the same place = the user's and theirs told.
    const theirs = this.host.editor.footnoteAt(this.markOf(c.id))?.text ?? c.text;
    if (!text && theirs !== c.text) {
      this.host.notify(FOOTNOTE_CHANGED);
      if (save) this.host.editor.focusFootnote(c.id);
      return;
    }
    if (!text) {
      if (this.host.editor.removeFootnote(c.id, c.fresh) && c.fresh) this.host.editor.dropStep();
      return;
    }
    if (text !== c.text) this.write(c, text);
    if (save) this.host.editor.focusFootnote(c.id);
  }

  private write(c: { id: string; text: string; fresh: boolean }, text: string): boolean {
    const theirs = this.host.editor.footnoteAt(this.markOf(c.id))?.text ?? c.text;
    let m = savedOver(c.text, text, theirs, true);
    if (m.value.length > FOOTNOTE_MAX) m = { value: text, other: theirs };
    const place = { col: 'footnote', item: c.id, field: 'text' };
    if (!this.host.editor.setFootnote(c.id, m.value, c.fresh)) return false;
    if (m.other !== undefined) clashed({ place, kept: m.value, other: m.other });
    wrote(place, m.value, theirs);
    return true;
  }

  private remove() {
    const c = this.cur;
    if (!c || this.host.readOnly()) return;
    const theirs = this.host.editor.footnoteAt(this.markOf(c.id))?.text;
    if (theirs !== undefined && theirs !== c.text) {
      this.input.value = c.text = theirs; // never deleted unseen (#688)
      return this.host.notify(FOOTNOTE_DELETE_CHANGED);
    }
    this.cur = null;
    this.el.hidden = true;
    this.host.editor.removeFootnote(c.id);
  }

  private markOf(id: string): HTMLElement | null {
    return this.host.editor.root.querySelector<HTMLElement>(`.${FN_CLASS}[data-fn="${CSS.escape(id)}"]`);
  }

  /** The footnote's number: its place among the marks of the script (working notes' own not counted). */
  private numberOf(id: string): number {
    let n = 0;
    for (const m of Array.from(this.host.editor.root.querySelectorAll<HTMLElement>(`.${FN_CLASS}`))) {
      if (m.closest('.el')?.getAttribute('data-type') === 'note') continue;
      n++;
      if (m.dataset.fn === id) return n;
    }
    return 0;
  }
}
