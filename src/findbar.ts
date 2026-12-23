/**
 * Najít a nahradit ve scénáři (#340, D-166): the find bar above the script page. Ctrl/⌘+F opens it where
 * the script is on screen (the Rešerše keeps its own Ctrl+F – D-149, D-159), Ctrl+H (⌘+⌥+F on a Mac)
 * with the replace row. Matches are painted with the CSS Custom Highlight API (as ScriptNotes) – the
 * script's text and DOM never change for the search; replacing goes through the editor's history (one
 * step of Zpět / Znovu each, D-140). The options are a device preference (D-067); the query is not stored.
 * The logic is in findreplace.ts (tested in Node).
 */
import { displayKeys, registerCommands, withKeys } from './commands';
import type { ScriptEditor } from './editor';
import {
  excerpt,
  fieldText,
  findMatches,
  MATCH_LIMIT,
  matchFrom,
  replaceEdits,
  type FindMatch,
  type FindOptions,
  type SpanEdit,
} from './findreplace';
import { icon, type IconName } from './icons';
import { shortcutLetter } from './keys';
import { plural } from './workspacestatus';
import { getSetting, setSetting } from './settings';
import { ELEMENT_LABELS, ELEMENT_ORDER, type Block, type BlockRevision } from './types';

/** The parts of the „Kde hledat“ button: „Scénář“ or „8 typů“ (#485), and „Synopse“. */
export function whereParts(o: Pick<FindOptions, 'script' | 'synopsis' | 'types'>): string[] {
  return [o.script ? (o.types.length ? plural(o.types.length, 'typ', 'typy', 'typů') : 'Scénář') : '', o.synopsis ? 'Synopse' : ''].filter(Boolean);
}

export interface FindHost {
  editor: ScriptEditor;
  /** The scrolling script view the bar sits on top of (#editor-view). */
  mount: HTMLElement;
  /** The script page is on screen and nothing covers it (no hub, dialog or menu): the keys act. */
  available(): boolean;
  /** The script page is shown (a hub or dialog over it may be): the matches follow its changes. */
  shown(): boolean;
  /** After each pass of a replacement (editor.replaceSpans): the revision marks follow at once. */
  replaced?(): void;
  /**
   * The revision marks (revisions.ts), when the app keeps them: a replacement's Zpět / Znovu gives the marks
   * of its elements back exactly as they were before / after it, instead of marking the undone text as new.
   */
  revisions?: {
    /** The project's marks per element (live – changed in place). */
    marks(): Record<string, BlockRevision>;
    /** Takes the script's current text into the marks (as the app's refresh does). */
    track(): void;
    /** Marks were put back: save and repaint. */
    changed(): void;
  };
  /** The project may be changed (not read-only). */
  canEdit(): boolean;
  /** A Mac / iPad keyboard (⌘ instead of Ctrl). */
  mac: boolean;
}

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};
const HL_ALL = 'find-all';
const HL_CUR = 'find-cur';
/** On the white page in every theme (the page stays white – #81). */
const HL_STYLE = `::highlight(${HL_ALL}) { background-color: rgba(255, 204, 0, 0.42); }\n::highlight(${HL_CUR}) { background-color: rgba(255, 128, 0, 0.75); color: #000; }`;

/** The shortcuts as written in tooltips and the registry (⌘ on a Mac – displayKeys). */
export const FIND_KEYS = {
  find: 'Ctrl+F',
  replace: 'Ctrl+H',
  replaceMac: 'Ctrl+Alt+F',
  next: 'F3',
  prev: 'Shift+F3',
  replaceAll: 'Ctrl+Alt+Enter',
} as const;

/** Per element: its text and revision marks at one moment (a replacement's Zpět / Znovu). */
type MarksSnapshot = Map<string, { text: string; marks: BlockRevision | undefined }>;
const copyMarks = (m: BlockRevision | undefined): BlockRevision | undefined => (m ? (JSON.parse(JSON.stringify(m)) as BlockRevision) : undefined);

export type FindKey = 'find' | 'replace' | 'next' | 'prev' | null;

/** Which command of the find bar a key press is, wherever the focus is (pure: tested in Node). */
export function findKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }, mac: boolean): FindKey {
  if (e.isComposing) return null;
  if (e.key === 'F3' && !e.ctrlKey && !e.metaKey && !e.altKey) return e.shiftKey ? 'prev' : 'next';
  const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (!mod || e.shiftKey) return null;
  // On a Mac ⌥ changes the letter (ƒ): ⌘+⌥+F by the physical key. Ctrl+Alt is AltGr elsewhere – never.
  if (e.altKey) return mac && e.code === 'KeyF' ? 'replace' : null;
  const l = shortcutLetter({ key: e.key, code: e.code ?? '' });
  if (l === 'f') return 'find';
  // ⌘+H hides the app on a Mac: replace is ⌘+⌥+F there.
  if (l === 'h' && !mac) return 'replace';
  return null;
}

/** „3 z 17“, „3 z 5000+“, „Žádný výsledek“ – the counter's text. */
export function counterText(index: number, count: number, capped: boolean, query: string): string {
  if (!query) return '';
  if (!count) return 'Žádný výsledek';
  return `${index + 1} z ${count}${capped ? '+' : ''}`;
}

/** „1 výskyt“, „3 výskyty“, „5 výskytů“. */
export function occurrences(n: number): string {
  return `${n} ${n === 1 ? 'výskyt' : n >= 2 && n <= 4 ? 'výskyty' : 'výskytů'}`;
}

/** Said in „Kde hledat“: the stash (#355, D-173) is not searched – its panel has a filter. */
export const STASH_FIND_NOTE = 'Odkladiště se neprohledává – hledejte filtrem v jeho panelu.';

const mk = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, attrs: Record<string, string> = {}): HTMLElementTagNameMap[K] => {
  const el = document.createElement(tag);
  if (cls) el.className = cls;
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
};

export class FindBar {
  readonly host: HTMLElement;
  private bar: HTMLElement;
  private input: HTMLInputElement;
  private replaceInput: HTMLInputElement;
  private replaceRow: HTMLElement;
  private counter: HTMLElement;
  private status: HTMLElement;
  private whereBtn: HTMLButtonElement;
  private wherePop: HTMLElement;
  private toggleReplaceBtn: HTMLButtonElement;
  private replaceBtns: HTMLButtonElement[] = [];
  private opts: FindOptions;
  private matches: FindMatch[] = [];
  private capped = false;
  private cur = -1;
  private timer = 0;
  private styleEl: HTMLStyleElement | null = null;
  private optBtns = new Map<keyof FindOptions, HTMLButtonElement>();
  /** What the bar says after an action (Nahradit vše) – kept until the next action. */
  private said = '';

  constructor(private h: FindHost) {
    this.opts = getSetting('findOptions');
    const k = (keys: string) => displayKeys(keys, h.mac);

    this.host = h.mount.ownerDocument.createElement('div');
    this.host.className = 'find-host';
    this.bar = mk('div', 'find-bar', { role: 'search', 'aria-label': 'Hledat ve scénáři' });
    this.bar.hidden = true;
    this.host.append(this.bar);

    // ---- row 1: the query, counter, previous / next, options, where, replace, close
    const row = mk('div', 'find-row');
    this.toggleReplaceBtn = this.button('chevron-down', 'Zobrazit nahrazení', withKeys('Nahradit', k(h.mac ? FIND_KEYS.replaceMac : FIND_KEYS.replace)), () => this.showReplace(this.replaceRow.hidden));
    this.toggleReplaceBtn.classList.add('find-toggle-replace');
    this.toggleReplaceBtn.setAttribute('aria-expanded', 'false');
    this.input = mk('input', 'find-input', { type: 'search', 'aria-label': 'Hledat', placeholder: 'Hledat', autocomplete: 'off', spellcheck: 'false' });
    this.input.title = withKeys('Hledat ve scénáři', k(FIND_KEYS.find));
    this.counter = mk('span', 'find-count', { 'aria-hidden': 'true' });
    const prev = this.button('chevron-down', 'Předchozí výskyt', withKeys('Předchozí výskyt', 'Shift+Enter, Shift+F3'), () => this.step(-1));
    prev.classList.add('find-prev');
    const next = this.button('chevron-down', 'Další výskyt', withKeys('Další výskyt', 'Enter, F3'), () => this.step(1));
    const caseBtn = this.option('matchCase', 'Aa', 'Rozlišovat velká a malá písmena');
    const wordBtn = this.option('wholeWord', 'Slova', 'Jen celá slova');
    const diaBtn = this.option('ignoreDiacritics', 'Bez háčků', 'Bez diakritiky – „kocka“ najde i „kočka“');
    this.whereBtn = mk('button', 'btn find-where', { type: 'button', 'aria-haspopup': 'true', 'aria-expanded': 'false' });
    this.whereBtn.title = 'Kde hledat – oblasti a typy prvků';
    this.whereBtn.addEventListener('click', () => this.openWhere(this.wherePop.hidden));
    const close = this.button('x', 'Zavřít hledání', withKeys('Zavřít hledání', 'Esc'), () => this.close());
    row.append(this.toggleReplaceBtn, this.input, this.counter, prev, next, close);
    const optRow = mk('div', 'find-row find-opts');
    optRow.append(caseBtn, wordBtn, diaBtn, this.whereBtn);

    // ---- the „Kde“ popover: areas and element types (from the registry of types – a new type is listed by itself)
    this.wherePop = mk('div', 'find-where-pop', { role: 'group', 'aria-label': 'Kde hledat' });
    this.wherePop.hidden = true;

    // ---- row 2: the replacement
    this.replaceRow = mk('div', 'find-row find-replace-row');
    this.replaceRow.hidden = true;
    this.replaceInput = mk('input', 'find-input', { type: 'text', 'aria-label': 'Nahradit čím', placeholder: 'Nahradit čím', autocomplete: 'off', spellcheck: 'false' });
    const keepBtn = this.option('preserveCase', 'AB→Ab', 'Zachovat velikost písmen nahrazovaného textu (PETR → JAN, Petr → Jan)');
    const one = mk('button', 'btn', { type: 'button' });
    one.textContent = 'Nahradit';
    one.title = withKeys('Nahradit tento výskyt a přejít na další', 'Enter');
    one.addEventListener('click', () => this.replaceOne());
    const all = mk('button', 'btn', { type: 'button' });
    all.textContent = 'Nahradit vše';
    all.title = withKeys('Nahradit všechny výskyty – jeden krok Zpět', k(FIND_KEYS.replaceAll));
    all.addEventListener('click', () => this.replaceAll());
    this.replaceBtns = [one, all];
    this.replaceRow.append(this.replaceInput, keepBtn, one, all);

    this.status = mk('div', 'find-status', { role: 'status', 'aria-live': 'polite' });
    this.bar.append(row, optRow, this.wherePop, this.replaceRow, this.status);
    h.mount.prepend(this.host);

    this.input.addEventListener('input', () => {
      this.said = '';
      this.schedule(0, true);
    });
    this.input.addEventListener('keydown', (e) => this.onFieldKey(e, 'find'));
    this.replaceInput.addEventListener('keydown', (e) => this.onFieldKey(e, 'replace'));
    this.bar.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        e.stopPropagation();
        if (!this.wherePop.hidden) {
          this.openWhere(false);
          this.whereBtn.focus();
        } else this.close();
      }
    });
    // A click outside the popover closes it.
    h.mount.ownerDocument.addEventListener('pointerdown', (e) => {
      if (!this.wherePop.hidden && !this.wherePop.contains(e.target as Node) && e.target !== this.whereBtn) this.openWhere(false);
    });
    h.mount.ownerDocument.addEventListener('keydown', (e) => this.onGlobalKey(e));

    this.renderWhere();
    this.syncOptions();
    this.registerCommands();
  }

  get isOpen(): boolean {
    return !this.bar.hidden;
  }

  /** Opens the bar (with the replace row): the selected text of one element becomes the query. */
  open(replace = false) {
    if (!this.h.available()) return;
    const sel = this.h.editor.selectionInfo();
    // Only a selection inside one element (one across elements is clamped to the first – never the query).
    const range = window.getSelection()?.rangeCount ? window.getSelection()!.getRangeAt(0) : null;
    const oneElement = !!sel && !!range && !!this.h.editor.blockEl(sel.blockId)?.contains(range.endContainer);
    if (sel && oneElement && sel.end > sel.start) {
      const t = this.h.editor.getBlocks().find((b) => b.id === sel.blockId)?.text.slice(sel.start, sel.end) ?? '';
      if (t && !t.includes('\n') && t.length <= 200) this.input.value = t;
    }
    const was = this.isOpen;
    this.said = '';
    this.bar.hidden = false;
    this.applyEditable();
    if (replace && this.h.canEdit()) this.showReplace(true);
    if (replace && this.h.canEdit() && this.input.value) this.replaceInput.focus();
    else {
      this.input.focus();
      this.input.select();
    }
    if (!was) this.recompute(true);
    else this.schedule(0, true);
  }

  close() {
    if (!this.isOpen) return;
    const m = this.matches[this.cur];
    this.said = '';
    this.bar.hidden = true;
    this.openWhere(false);
    this.clearPaint();
    this.status.textContent = '';
    // Back to the script: the current match selected (a synopsis's match: its scene heading).
    if (m && this.h.available()) {
      if (m.field === 'text') this.h.editor.selectRange(m.blockId, m.start, m.end);
      else this.h.editor.focusBlock(m.blockId);
    } else if (this.h.available()) this.h.editor.restoreCaret();
  }

  /**
   * The script changed (typing, a colleague, another project), the view or read-only did: the matches
   * follow – without scrolling (the writer may be typing elsewhere; only the bar's own actions scroll).
   */
  refresh() {
    if (!this.isOpen) return;
    this.applyEditable();
    if (!this.h.shown()) {
      clearTimeout(this.timer);
      this.clearPaint();
      return;
    }
    this.schedule(150, false);
  }

  // ------------------------------------------------------------------ searching

  private schedule(ms: number, reveal: boolean) {
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.recompute(false, undefined, reveal), ms);
  }

  private blocks(): Block[] {
    return this.h.editor.getBlocks();
  }

  /** The matches anew; the current one stays where it was (or the first after the caret when `fromCaret`). */
  private recompute(fromCaret: boolean, after?: { blockId: string; field: string; offset: number }, reveal = true) {
    clearTimeout(this.timer);
    const old = this.matches[this.cur];
    const blocks = this.blocks();
    this.matches = findMatches(blocks, this.input.value, this.opts, MATCH_LIMIT + 1);
    this.capped = this.matches.length > MATCH_LIMIT;
    if (this.capped) this.matches.length = MATCH_LIMIT;
    const order = this.h.editor.blockOrder();
    const at = after ?? (old ? { blockId: old.blockId, field: old.field, offset: old.start } : null);
    if (fromCaret || !at) {
      const sel = this.h.editor.selectionInfo();
      this.cur = matchFrom(this.matches, order, sel ? { blockId: sel.blockId, offset: sel.start } : null);
    } else {
      // The same place or the next one: a synopsis's match sorts after its element's text.
      const key = (m: { blockId: string; field: string }, offset: number) => [order.get(m.blockId) ?? -1, m.field === 'synopsis' ? 1 : 0, offset];
      const target = key(at, at.offset);
      const i = this.matches.findIndex((m) => {
        const k = key(m, m.start);
        return k[0] > target[0] || (k[0] === target[0] && (k[1] > target[1] || (k[1] === target[1] && k[2] >= target[2])));
      });
      this.cur = this.matches.length ? (i < 0 ? 0 : i) : -1;
    }
    this.paint(reveal);
  }

  private step(dir: 1 | -1) {
    if (!this.matches.length) {
      this.recompute(false);
      if (!this.matches.length) return;
    }
    this.said = '';
    this.cur = (this.cur + dir + this.matches.length) % this.matches.length;
    this.paint(true);
  }

  // ------------------------------------------------------------------ painting

  private clearPaint() {
    const reg = registry();
    reg?.delete(HL_ALL);
    reg?.delete(HL_CUR);
  }

  private paint(reveal: boolean) {
    const reg = registry();
    if (reg && HL) {
      if (!this.styleEl) {
        this.styleEl = document.createElement('style');
        this.styleEl.textContent = HL_STYLE;
        document.head.append(this.styleEl);
      }
      const all: Range[] = [];
      let cur: Range | null = null;
      this.matches.forEach((m, i) => {
        if (m.field !== 'text') return;
        const r = this.h.editor.rangeFor(m.blockId, m.start, m.end);
        if (!r || r.collapsed) return;
        if (i === this.cur) cur = r;
        else all.push(r);
      });
      const a = new HL(...all);
      a.priority = 10;
      const c = cur ? new HL(cur) : new HL();
      c.priority = 11;
      reg.set(HL_ALL, a);
      reg.set(HL_CUR, c);
    }
    this.counter.textContent = counterText(this.cur, this.matches.length, this.capped, this.input.value);
    this.input.classList.toggle('find-none', !!this.input.value && !this.matches.length);
    for (const b of this.replaceBtns) b.disabled = !this.matches.length || !this.h.canEdit();
    this.renderStatus();
    if (reveal) this.reveal();
  }

  /** The current match into view (without taking the focus from the bar). */
  private reveal() {
    const m = this.matches[this.cur];
    if (!m) return;
    const el = this.h.editor.blockEl(m.blockId);
    if (!el) return;
    const r = m.field === 'text' ? this.h.editor.rangeFor(m.blockId, m.start, m.end) : null;
    const box = (r && !r.collapsed ? r.getBoundingClientRect() : null) ?? el.getBoundingClientRect();
    const view = this.h.mount.getBoundingClientRect();
    const barBottom = this.bar.getBoundingClientRect().bottom;
    if (box.top < Math.max(view.top, barBottom) || box.bottom > view.bottom) {
      this.h.mount.scrollBy({ top: box.top - view.top - view.height / 2 + box.height / 2 });
    }
  }

  /** The status line: the synopsis around a synopsis's match; otherwise only what is said. */
  private renderStatus(said = this.said) {
    this.status.replaceChildren();
    // Only the counter for screen readers: the line itself takes no room.
    this.status.classList.remove('find-sr');
    const m = this.matches[this.cur];
    const count = this.counter.textContent ?? '';
    if (said) {
      this.status.textContent = said;
      return;
    }
    if (m?.field === 'synopsis') {
      const b = this.blocks().find((x) => x.id === m.blockId);
      const [pre, hit, post] = excerpt(fieldText(b, 'synopsis'), m.start, m.end);
      const label = mk('span', 'find-status-label');
      label.textContent = `Synopse scény ${b?.text.trim() || '(bez záhlaví)'}: `;
      const mark = mk('mark', 'find-status-hit');
      mark.textContent = hit;
      // The counter is hidden from screen readers – the status says it once.
      const sr = mk('span', 'find-sr');
      sr.textContent = ` (${count})`;
      this.status.append(label, pre, mark, post, sr);
      return;
    }
    // Screen readers hear the counter through the status (the counter itself is aria-hidden).
    this.status.textContent = count;
    this.status.classList.add('find-sr');
  }

  // ------------------------------------------------------------------ replacing

  private replaceOne() {
    if (!this.h.canEdit()) return;
    this.said = '';
    this.recompute(false);
    const m = this.matches[this.cur];
    if (!m) return;
    const blocks = this.blocks();
    const [edit] = replaceEdits(blocks, [m], this.replaceInput.value, this.opts);
    const marks = this.marksBefore([edit]);
    const n = this.h.editor.replaceSpans([edit], { blockId: m.blockId, offset: m.field === 'text' ? m.start : 0 }, () => this.h.replaced?.());
    if (!n) return;
    this.keepMarks(marks);
    // The next match after the replaced text (a replacement that contains the query is not found again).
    this.recompute(false, { blockId: m.blockId, field: m.field, offset: m.start + edit.text.length });
  }

  private replaceAll() {
    if (!this.h.canEdit()) return;
    const blocks = this.blocks();
    // Every match – beyond the counter's limit too.
    const all = findMatches(blocks, this.input.value, this.opts, Number.MAX_SAFE_INTEGER);
    if (!all.length) return;
    const first = all[0];
    const edits = replaceEdits(blocks, all, this.replaceInput.value, this.opts);
    const marks = this.marksBefore(edits);
    const n = this.h.editor.replaceSpans(edits, { blockId: first.blockId, offset: first.field === 'text' ? first.start : 0 }, () => this.h.replaced?.());
    if (n) this.keepMarks(marks);
    if (n) this.said = `Nahrazeno: ${occurrences(n)}. Zpět (${displayKeys('Ctrl+Z', this.h.mac)} ve scénáři nebo ↶) je vrátí najednou.`;
    this.recompute(false);
    // The button is disabled now (nothing left to find): the focus stays in the bar.
    if (document.activeElement instanceof HTMLButtonElement && document.activeElement.disabled) this.replaceInput.focus();
  }

  // ------------------------------------------------------------------ revision marks across Zpět / Znovu

  /** The text and revision marks of the elements a replacement changes (null = the app keeps no marks). */
  private marksBefore(edits: readonly SpanEdit[]): MarksSnapshot | null {
    if (!this.h.revisions) return null;
    const ids = [...new Set(edits.filter((e) => e.field === 'text').map((e) => e.blockId))];
    return ids.length ? this.marksOf(ids) : null;
  }

  private marksOf(ids: readonly string[]): MarksSnapshot {
    const marks = this.h.revisions?.marks() ?? {};
    const text = new Map(this.blocks().map((b) => [b.id, b.text]));
    return new Map(ids.map((id) => [id, { text: text.get(id) ?? '', marks: copyMarks(marks[id]) }]));
  }

  /**
   * The replacement's step gets a side (after #340): its Zpět puts the marks of its elements back as they were
   * before it, Znovu as they were after it – the undone text compared with the replaced one would otherwise
   * be marked new from the first replaced word to the last. After the editor restored the text (a microtask:
   * the side runs before the text comes back), the script is tracked first, so other changes keep theirs.
   */
  private keepMarks(before: MarksSnapshot | null) {
    if (!before) return;
    const after = this.marksOf([...before.keys()]);
    this.h.editor.addSide({
      undo: () => queueMicrotask(() => this.putMarks(before)),
      redo: () => queueMicrotask(() => this.putMarks(after)),
    });
  }

  /** The marks of elements whose text is again exactly what it was (a colleague's change since: left to tracking). */
  private putMarks(snap: MarksSnapshot) {
    const r = this.h.revisions;
    if (!r) return;
    r.track();
    const marks = r.marks();
    const text = new Map(this.blocks().map((b) => [b.id, b.text]));
    let changed = false;
    for (const [id, s] of snap) {
      if (text.get(id) !== s.text || JSON.stringify(marks[id]) === JSON.stringify(s.marks)) continue;
      const m = copyMarks(s.marks);
      if (m) marks[id] = m;
      else delete marks[id];
      changed = true;
    }
    if (changed) r.changed();
  }

  // ------------------------------------------------------------------ keys

  private onFieldKey(e: KeyboardEvent, field: 'find' | 'replace') {
    if (e.isComposing || e.key !== 'Enter') return;
    e.preventDefault();
    const mod = this.h.mac ? e.metaKey : e.ctrlKey;
    if (field === 'replace' && mod && e.altKey) this.replaceAll();
    else if (field === 'replace' && !e.shiftKey) this.replaceOne();
    else this.step(e.shiftKey ? -1 : 1);
  }

  private onGlobalKey(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    // Esc with the focus nowhere (a button of the bar went disabled, a click on the desk) closes the bar too.
    if (e.key === 'Escape' && this.isOpen && e.target === document.body && this.h.available()) {
      e.preventDefault();
      this.close();
      return;
    }
    const k = findKey(e, this.h.mac);
    if (!k) return;
    // Only where the script is on screen (elsewhere Ctrl+F stays the Rešerše's / the browser's).
    if (!this.h.available()) return;
    e.preventDefault();
    if (k === 'find' || k === 'replace') this.open(k === 'replace');
    else if (!this.isOpen) this.open(false);
    else this.step(k === 'prev' ? -1 : 1);
  }

  // ------------------------------------------------------------------ options

  private button(name: IconName, aria: string, title: string, run: () => void): HTMLButtonElement {
    const b = mk('button', 'btn icon-only', { type: 'button', 'aria-label': aria });
    b.title = title;
    b.append(icon(name));
    b.addEventListener('click', run);
    return b;
  }

  private option(key: 'matchCase' | 'wholeWord' | 'ignoreDiacritics' | 'preserveCase', text: string, title: string): HTMLButtonElement {
    const b = mk('button', 'btn find-opt', { type: 'button', 'aria-label': title, 'aria-pressed': 'false' });
    b.textContent = text;
    b.title = title;
    b.addEventListener('click', () => this.setOptions({ [key]: !this.opts[key] }));
    this.optBtns.set(key, b);
    return b;
  }

  private setOptions(patch: Partial<FindOptions>) {
    this.said = '';
    this.opts = { ...this.opts, ...patch };
    if (!this.opts.script && !this.opts.synopsis) this.opts.script = true;
    if (this.opts.types.length === ELEMENT_ORDER.length) this.opts.types = [];
    const stored = setSetting('findOptions', this.opts);
    this.syncOptions();
    this.renderWhere();
    this.recompute(false);
    if (!stored) this.renderStatus('Volby hledání se nepodařilo uložit – platí do zavření aplikace.');
  }

  private syncOptions() {
    for (const [k, b] of this.optBtns) b.setAttribute('aria-pressed', String(!!this.opts[k]));
    const parts = whereParts(this.opts);
    this.whereBtn.textContent = `${parts.join(' + ')} ▾`;
    this.whereBtn.setAttribute('aria-label', `Kde hledat: ${parts.join(' a ')}`);
  }

  private openWhere(open: boolean) {
    this.wherePop.hidden = !open;
    this.whereBtn.setAttribute('aria-expanded', String(open));
    if (open) this.wherePop.querySelector('input')?.focus();
  }

  private renderWhere() {
    const o = this.opts;
    const check = (label: string, checked: boolean, change: (on: boolean) => void, disabled = false) => {
      const l = mk('label', 'find-check');
      const c = mk('input', '', { type: 'checkbox' });
      c.checked = checked;
      c.disabled = disabled;
      c.addEventListener('change', () => change(c.checked));
      l.append(c, ` ${label}`);
      return l;
    };
    const focused = this.wherePop.contains(document.activeElement) ? [...this.wherePop.querySelectorAll('input')].indexOf(document.activeElement as HTMLInputElement) : -1;
    const areas = mk('div', 'find-where-sec');
    const ah = mk('div', 'find-where-head');
    ah.textContent = 'Oblasti';
    areas.append(ah, check('Scénář', o.script, (on) => this.setOptions({ script: on })), check('Synopse scén', o.synopsis, (on) => this.setOptions({ synopsis: on })));
    // The stash (#355) is not searched: it has its own filter.
    areas.append(Object.assign(mk('p', 'find-where-note'), { textContent: STASH_FIND_NOTE }));
    const types = mk('div', 'find-where-sec');
    const th = mk('div', 'find-where-head');
    th.textContent = 'Typy prvků ve scénáři';
    types.append(th);
    const chosen = (t: (typeof ELEMENT_ORDER)[number]) => o.types.length === 0 || o.types.includes(t);
    for (const t of ELEMENT_ORDER) {
      types.append(
        check(
          ELEMENT_LABELS[t],
          chosen(t),
          (on) => {
            const now = ELEMENT_ORDER.filter((x) => (x === t ? on : chosen(x)));
            // None left = all again (an empty choice would find nothing).
            this.setOptions({ types: now.length ? now : [] });
          },
          !o.script,
        ),
      );
    }
    const allBtn = mk('button', 'btn find-where-all', { type: 'button' });
    allBtn.textContent = 'Všechny typy';
    allBtn.disabled = !o.script || o.types.length === 0;
    allBtn.addEventListener('click', () => this.setOptions({ types: [] }));
    types.append(allBtn);
    this.wherePop.replaceChildren(areas, types);
    if (focused >= 0) this.wherePop.querySelectorAll('input')[focused]?.focus();
  }

  private showReplace(on: boolean) {
    const show = on && this.h.canEdit();
    this.replaceRow.hidden = !show;
    this.toggleReplaceBtn.setAttribute('aria-expanded', String(show));
    this.toggleReplaceBtn.setAttribute('aria-label', show ? 'Skrýt nahrazení' : 'Zobrazit nahrazení');
    this.bar.classList.toggle('replacing', show);
  }

  /** Read-only (a viewer, a newer app's project, another window's lock): searching only. */
  private applyEditable() {
    const can = this.h.canEdit();
    this.toggleReplaceBtn.hidden = !can;
    if (!can) this.showReplace(false);
    for (const b of this.replaceBtns) b.disabled = !this.matches.length || !can;
  }

  private registerCommands() {
    const scriptOnly = { script: true } as const;
    registerCommands([
      { id: 'find.open', label: 'Hledat ve scénáři', group: 'Úpravy', keys: FIND_KEYS.find, keywords: 'najít search find', when: scriptOnly, run: () => this.open(false) },
      {
        id: 'find.replace',
        label: 'Nahradit ve scénáři',
        group: 'Úpravy',
        keys: this.h.mac ? FIND_KEYS.replaceMac : FIND_KEYS.replace,
        keywords: 'najít a nahradit replace',
        when: { script: true, write: true },
        run: () => this.open(true),
      },
      { id: 'find.next', label: 'Další výskyt', group: 'Úpravy', keys: FIND_KEYS.next, keywords: 'hledat najít další', when: scriptOnly, run: () => (this.isOpen ? this.step(1) : this.open(false)) },
      { id: 'find.prev', label: 'Předchozí výskyt', group: 'Úpravy', keys: FIND_KEYS.prev, keywords: 'hledat najít předchozí', when: scriptOnly, run: () => (this.isOpen ? this.step(-1) : this.open(false)) },
    ]);
  }
}

