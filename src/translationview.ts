/**
 * The Překlad workspace (#360, D-181): the script's paragraphs on the left, their translation into the chosen
 * language on the right, row by row. Typing into a translation saves it in the project (by the paragraph's id);
 * a translation whose original changed since is marked („Originál se změnil“) until edited or marked current.
 * Every edit is a step of the workspace's own history (Zpět / Znovu, `TrHistory`); typing into one field is one
 * step until a pause or leaving the field. The original is edited only in the Editor.
 *
 * Keys (in the workspace; also in the tooltips and in the palette): Ctrl/⌘+Enter the next paragraph to
 * translate, Ctrl/⌘+Shift+Enter „Hotovo“ (the translation fits the changed original), ↑ / ↓ at the start / end of
 * a field the previous / next field, Alt+Enter the paragraph in the Editor, Ctrl/⌘+Z / Ctrl/⌘+Shift+Z (Ctrl+Y)
 * Zpět / Znovu – in the fields too (the workspace's history, not the field's).
 */
import { ELEMENT_LABELS, trId, type Block, type Project } from './types';
import type { SceneInfo } from './scenes';
import {
  deleteLang,
  isRtl,
  langIds,
  langLabel,
  langsOf,
  markCurrent,
  progress,
  setTranslation,
  stateOf,
  TR_KEYS,
  TR_LANGS,
  TrHistory,
  trEntries,
  trMap,
  trRows,
  type TrFilter,
  type TrCommand,
  startLang,
  trKey,
} from './translation';
import { ask } from './fileio';
import { showContextMenu, type MenuItem } from './contextmenu';
import { iso } from './shorttext';
import { pageKeyFree } from './workspaces';

export interface TranslationViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Translations changed (saved, synchronised, the status bar). */
  change(): void;
  /** What the status bar says changed (another language). */
  status(): void;
  readOnly(): boolean;
  /** Zpět / Znovu skipped a step: a collaborator changed it meanwhile. */
  skipped(): void;
  say(text: string): void;
  /** The language of the script (its BCP 47 tag). */
  sourceLang(): string;
  /** Shows a paragraph in the Editor. */
  openBlock(id: string): void;
  /** Opens the export dialog with this language's translation chosen. */
  exportTranslation(lang: string): void;
}

/** The language last chosen on this device. */
export const TR_LANG_KEY = 'aidraft.trLang';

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
function opt(label: string, value: string): HTMLOptionElement {
  const o = h('option', '', label);
  o.value = value;
  return o;
}

function readKey(): string | null {
  try {
    return localStorage.getItem(TR_LANG_KEY);
  } catch {
    return null;
  }
}
function writeKey(v: string) {
  try {
    localStorage.setItem(TR_LANG_KEY, v);
  } catch {
    /* storage blocked: the choice lasts this run */
  }
}

/** How many rows are drawn at once; more come as the list scrolls (a long script stays quick). */
const CHUNK = 300;

export class TranslationView {
  readonly history = new TrHistory();
  private visible = false;
  private pending = false;
  private lang = '';
  private filter: TrFilter = 'all';
  private shown = CHUNK;
  /** The paragraph whose field had the focus last (commands from the palette act on it). */
  private lastRow: string | null = null;

  constructor(
    private root: HTMLElement,
    private host: TranslationViewHost,
    private bar?: HTMLElement,
  ) {
    root.classList.add('translation');
    root.addEventListener('keydown', (e) => this.onKey(e));
    root.addEventListener('focusin', (e) => {
      const id = (e.target as Element | null)?.closest?.<HTMLElement>('.tr-row')?.dataset.id;
      if (id) this.lastRow = id;
    });
    bar?.addEventListener('keydown', (e) => this.onKey(e));
    // Keys pressed outside the workspace's fields while it is shown (the page after Alt+0).
    document.addEventListener('keydown', (e) => this.onPageKey(e));
    root.addEventListener('focusout', () =>
      setTimeout(() => {
        const a = document.activeElement;
        if (!a || !this.root.contains(a) || !a.matches('textarea')) {
          this.history.seal();
          if (this.pending) this.render();
        }
      }, 0),
    );
    root.addEventListener('scroll', () => this.more(), { passive: true });
  }

  /** The language the workspace shows. */
  get language(): string {
    if (!this.lang) this.lang = startLang(this.host.project(), this.host.sourceLang(), readKey());
    return this.lang;
  }

  /** Another project: its own history, its language. */
  load() {
    this.history.clear();
    this.lang = '';
    this.shown = CHUNK;
    this.lastRow = null;
    this.refresh();
  }

  setVisible(v: boolean) {
    const was = this.visible;
    this.visible = v;
    if (!v) return;
    this.render();
    // Shown by Alt+0 / the switcher: the first field to translate takes the focus (its keys work at once).
    const a = document.activeElement;
    if (!was && (!a || a === document.body || !(a as HTMLElement).isConnected || (a as HTMLElement).offsetParent === null)) {
      (this.root.querySelector<HTMLElement>('.tr-row[data-state="none"] .tr-text, .tr-row[data-state="stale"] .tr-text') ?? this.root.querySelector<HTMLElement>('.tr-text'))?.focus();
    }
  }

  get isVisible() {
    return this.visible;
  }

  /** Data changed elsewhere (sync, the Editor). Typing in a field is never interrupted. */
  refresh() {
    if (!this.visible) return;
    const a = document.activeElement;
    if (a && this.root.contains(a) && a.matches('textarea')) {
      this.pending = true;
      return;
    }
    this.render();
  }

  /** The status bar's summary: how far the translation is. */
  statusText(): string {
    const p = this.host.project();
    const g = progress(p, this.language);
    if (!g.total) return `Překlad – ${langLabel(this.language)}`;
    return `${langLabel(this.language)}: přeloženo ${g.done} z ${g.total} odstavců${g.stale ? ` · ${g.stale} se změněným originálem` : ''}`;
  }

  setLang(l: string) {
    if (l === this.lang) return;
    this.history.seal();
    this.lang = l;
    this.shown = CHUNK;
    writeKey(l);
    this.render();
    this.host.status();
  }

  undo() {
    if (this.host.readOnly()) return;
    this.history.seal();
    this.step(this.history.undo(this.host.project()));
  }
  redo() {
    if (this.host.readOnly()) return;
    this.history.seal();
    this.step(this.history.redo(this.host.project()));
  }
  private step(r: 'ok' | 'skipped' | 'none') {
    if (r === 'none') return;
    if (r === 'skipped') this.host.skipped();
    else this.host.change();
    this.render();
  }

  // ------------------------------------------------------------------ edits

  /** An edit of the translations `ids` (record ids) as a step of the history (`group`: typing into one field joins). */
  private edit(ids: string[], f: (p: Project) => unknown, group?: string): boolean {
    if (this.host.readOnly()) return false;
    const p = this.host.project();
    const before = trEntries(p, ids);
    f(p);
    const s = this.history.record(before, trEntries(p, ids), group);
    if (s) this.host.change();
    return !!s;
  }

  /** The paragraph as the script has it now (a collaborator may have changed it since it was drawn). */
  private blockNow(id: string): Block | undefined {
    return this.host.project().blocks.find((b) => b.id === id);
  }

  private typed(row: HTMLElement, ta: HTMLTextAreaElement) {
    const id = row.dataset.id!;
    const b = this.blockNow(id) ?? { id, text: row.dataset.orig ?? '' };
    const l = this.language;
    this.edit([trId(l, id)], (p) => setTranslation(p, l, b, ta.value), `t:${l}:${id}`);
    this.updateRow(row);
  }

  /** „Hotovo“: the translation fits the changed original (a step). */
  markDone(id: string) {
    const b = this.blockNow(id);
    if (!b) return;
    const l = this.language;
    this.history.seal();
    if (!this.edit([trId(l, id)], (p) => markCurrent(p, l, b))) return;
    const row = this.rowEl(id);
    if (row) this.updateRow(row);
  }

  /** Every translation into the language deleted, after asking (one step – Zpět brings it back). */
  async deleteLanguage() {
    if (this.host.readOnly()) return;
    const l = this.language;
    const ids = langIds(this.host.project(), l);
    if (!ids.length) return this.host.say(`Projekt nemá překlad do jazyka ${langLabel(l)}.`);
    const ok = await ask(`Smazat celý překlad do jazyka ${langLabel(l)} (${ids.length} ${ids.length === 1 ? 'odstavec' : ids.length < 5 ? 'odstavce' : 'odstavců'})? Originál scénáře se nemění. Vrátíte ho jedním Zpět.`, { ok: 'Smazat překlad', cancel: 'Zrušit' }).catch(() => false);
    if (!ok || this.host.readOnly()) return;
    this.history.seal();
    let n = 0;
    this.edit(ids, (p) => (n = deleteLang(p, l)));
    this.render();
    if (n) this.host.say(`Překlad do jazyka ${langLabel(l)} smazán. Vrátíte ho přes Zpět (Ctrl+Z).`);
  }

  /** The next paragraph to translate after the one with the focus (round); false = everything is translated. */
  next(): boolean {
    const p = this.host.project();
    const todo = trRows(p, this.language, 'todo');
    if (!todo.length) {
      this.host.say(`Všechny odstavce jsou přeložené (${langLabel(this.language)}).`);
      return false;
    }
    const cur = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('.tr-row')?.dataset.id ?? this.lastRow ?? undefined;
    const at = cur ? p.blocks.findIndex((b) => b.id === cur) : -1;
    const row = todo.find((r) => r.index > at && r.block.id !== cur) ?? todo[0];
    this.history.seal();
    this.focusRow(row.block.id);
    return true;
  }

  /** Shows a paragraph's translation field (a conflict, the palette): the filter opens up when it hides it. */
  focusRow(id: string) {
    if (this.visible && !this.rowEl(id)) {
      const rows = trRows(this.host.project(), this.language, this.filter);
      const i = rows.findIndex((r) => r.block.id === id);
      if (i < 0) this.filter = 'all';
      this.shown = Math.max(this.shown, (i < 0 ? trRows(this.host.project(), this.language).findIndex((r) => r.block.id === id) : i) + CHUNK);
      this.render();
    }
    const ta = this.rowEl(id)?.querySelector<HTMLTextAreaElement>('.tr-text');
    if (!ta) return;
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);
    ta.closest('.tr-row')?.scrollIntoView({ block: 'center' });
  }

  /** Shows the translation of a record (`<lang>:<paragraph id>`, a conflict): its language and field. */
  focusRecord(id: string) {
    const t = this.host.project().translations?.find((x) => x.id === id);
    if (!t) return;
    if (t.l !== this.language) this.setLang(t.l);
    this.focusRow(t.b);
  }

  private rowEl(id: string): HTMLElement | null {
    return this.root.querySelector<HTMLElement>(`.tr-row[data-id="${CSS.escape(id)}"]`);
  }

  // ------------------------------------------------------------------ keys

  private onKey(e: KeyboardEvent) {
    const t = e.target as HTMLElement | null;
    const ta = t instanceof HTMLTextAreaElement && t.classList.contains('tr-text') ? t : null;
    if (ta && !e.isComposing && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      // ↑ at the start / ↓ at the end of a field: the field above / below.
      const atEdge = e.key === 'ArrowDown' ? ta.selectionStart === ta.value.length && ta.selectionEnd === ta.value.length : ta.selectionStart === 0 && ta.selectionEnd === 0;
      if (!atEdge) return;
      const all = Array.from(this.root.querySelectorAll<HTMLTextAreaElement>('.tr-text'));
      const other = all[all.indexOf(ta) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (!other) return;
      e.preventDefault();
      this.history.seal();
      other.focus();
      const at = e.key === 'ArrowDown' ? 0 : other.value.length;
      other.setSelectionRange(at, at);
      return;
    }
    const k = trKey(e);
    if (!k) return;
    // In a select of the bar Ctrl+Z is nothing of the select's: the workspace's too.
    e.preventDefault();
    e.stopPropagation();
    this.run(k, ta?.closest<HTMLElement>('.tr-row')?.dataset.id);
  }

  private onPageKey(e: KeyboardEvent) {
    if (!this.visible || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : null;
    if (t && (this.root.contains(t) || this.bar?.contains(t))) return; // the workspace's own listeners
    const k = trKey(e);
    // Zpět / Znovu outside the workspace: the page's (the toolbar's ↶ / ↷ route them here).
    if (!k || k === 'undo' || k === 'redo' || k === 'editor' || k === 'done') return;
    if (!pageKeyFree(document, t as (Element & { isContentEditable?: boolean }) | null)) return;
    e.preventDefault();
    this.run(k);
  }

  /** A command of the workspace (keys, the palette); `at` = the paragraph of the field with the focus. */
  run(k: TrCommand, at: string | undefined = this.lastRow ?? undefined) {
    if (k === 'undo') return this.undo();
    if (k === 'redo') return this.redo();
    if (k === 'next') return void this.next();
    if (k === 'export') return this.host.exportTranslation(this.language);
    if (k === 'editor') {
      if (at) this.host.openBlock(at);
      return;
    }
    if (k === 'done' && at) this.markDone(at);
  }

  menu(): MenuItem[] {
    const l = langLabel(this.language);
    return [
      { label: `Exportovat překlad (${l})…`, action: () => this.host.exportTranslation(this.language) },
      { label: `Smazat překlad (${l})…`, danger: true, disabled: this.host.readOnly() || !langIds(this.host.project(), this.language).length, action: () => void this.deleteLanguage() },
    ];
  }

  // ------------------------------------------------------------------ drawing

  private updateRow(row: HTMLElement) {
    const id = row.dataset.id!;
    const b = this.blockNow(id);
    if (!b) return;
    const tr = trMap(this.host.project(), this.language).get(id);
    const state = stateOf(b, tr);
    row.dataset.state = state;
    const stale = row.querySelector<HTMLElement>('.tr-stale');
    if (stale) stale.hidden = state !== 'stale';
  }

  private renderBar(p: Project): HTMLElement[] {
    const lang = h('select', 'bible-input tr-lang');
    lang.setAttribute('aria-label', 'Jazyk překladu');
    lang.title = 'Jazyk překladu (originál je v jazyce scénáře – Soubor › Pravopis › Jazyk scénáře)';
    const have = new Set(langsOf(p));
    const list = [...TR_LANGS.map((x) => x.id), ...[...have].filter((x) => !TR_LANGS.some((y) => y.id === x))];
    for (const id of list) {
      const g = have.has(id) ? progress(p, id) : null;
      lang.append(opt(g ? `${langLabel(id)} (${g.done}/${g.total})` : langLabel(id), id));
    }
    lang.value = this.language;
    lang.addEventListener('change', () => this.setLang(lang.value));
    const label = h('label', 'tr-lang-label', 'Překlad do ');
    label.append(lang);

    const filter = h('select', 'bible-input tr-filter');
    filter.setAttribute('aria-label', 'Zobrazit odstavce');
    filter.title = 'Které odstavce ukázat';
    filter.append(opt('Všechny odstavce', 'all'), opt('K překladu', 'todo'), opt('Změněný originál', 'stale'));
    filter.value = this.filter;
    filter.addEventListener('change', () => {
      this.filter = filter.value as TrFilter;
      this.shown = CHUNK;
      this.render();
    });

    const next = btn('btn tr-next', 'Další k překladu', `Další nepřeložený odstavec nebo odstavec se změněným originálem (${TR_KEYS.next})`);
    next.addEventListener('click', () => this.next());

    const exp = btn('btn tr-export', 'Exportovat…', `Exportovat nebo vytisknout přeložený scénář (PDF, Final Draft, Fountain, text)`);
    exp.addEventListener('click', () => this.host.exportTranslation(this.language));

    const more = btn('btn tr-more', '⋯', 'Další akce překladu');
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, this.menu(), { opener: more });
    });
    // Reading a translation, choosing its language and exporting it are never refused – only the fields are read-only.
    return [label, filter, next, exp, more];
  }

  private renderRow(r: { block: Block; tr?: { text: string }; state: string }, scene: SceneInfo | undefined, ro: boolean, src: string, l: string): HTMLElement {
    const row = h('div', `tr-row tr-el-${r.block.type}`);
    row.setAttribute('role', 'listitem');
    row.dataset.id = r.block.id;
    row.dataset.state = r.state;
    row.dataset.orig = r.block.text;

    const orig = h('div', 'tr-orig');
    orig.lang = src;
    const go = btn('tr-goto', scene ? `${scene.label}` : ELEMENT_LABELS[r.block.type], `Ukázat v Editoru (${TR_KEYS.editor} v poli překladu) – ${ELEMENT_LABELS[r.block.type]}${scene ? ` ${scene.label}` : ''}`);
    go.tabIndex = -1;
    go.addEventListener('click', () => this.host.openBlock(r.block.id));
    const text = h('div', 'tr-src', r.block.text);
    orig.append(go, text);

    const cell = h('div', 'tr-cell');
    const ta = h('textarea', 'tr-text');
    ta.value = r.tr?.text ?? '';
    ta.lang = l;
    ta.dir = isRtl(l) ? 'rtl' : 'auto';
    ta.spellcheck = true;
    ta.rows = Math.max(1, Math.min(12, r.block.text.split('\n').length));
    ta.readOnly = ro;
    ta.setAttribute('aria-label', `Překlad – ${ELEMENT_LABELS[r.block.type]}: ${iso(r.block.text.length > 60 ? `${r.block.text.slice(0, 60)}…` : r.block.text)}`);
    ta.title = `${TR_KEYS.next}: další k překladu · ↑ ↓ na kraji pole: sousední odstavec`;
    ta.addEventListener('input', () => this.typed(row, ta));
    const stale = h('div', 'tr-stale');
    stale.setAttribute('role', 'note');
    stale.append(h('span', '', 'Originál se od překladu změnil. '));
    const done = btn('btn tr-done', 'Hotovo', `Překlad odpovídá změněnému originálu (${TR_KEYS.done})`);
    done.disabled = ro;
    done.addEventListener('click', () => this.markDone(r.block.id));
    stale.append(done);
    stale.hidden = r.state !== 'stale';
    cell.append(ta, stale);
    row.append(orig, cell);
    return row;
  }

  private render() {
    this.pending = false;
    const ro = this.host.readOnly();
    const p = this.host.project();
    const l = this.language;
    const src = this.host.sourceLang();
    const f = document.activeElement instanceof HTMLElement && (this.root.contains(document.activeElement) || this.bar?.contains(document.activeElement)) ? document.activeElement : null;
    const back = f ? { id: f.closest<HTMLElement>('.tr-row')?.dataset.id, label: f.getAttribute('aria-label'), sel: f instanceof HTMLTextAreaElement ? [f.selectionStart, f.selectionEnd] : null } : null;
    const scroll = this.root.scrollTop;

    const tools = this.renderBar(p);

    const head = h('div', 'tr-head');
    head.append(h('div', 'tr-col', `Originál – ${langLabel(src)}`), h('div', 'tr-col', `Překlad – ${langLabel(l)}`));
    const list = h('div', 'tr-list');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', `Odstavce scénáře a jejich překlad do jazyka ${langLabel(l)}`);
    const rows = trRows(p, l, this.filter);
    const scenes = new Map(this.host.scenes().map((s) => [s.id, s]));
    for (const r of rows.slice(0, this.shown)) list.append(this.renderRow(r, scenes.get(r.block.id), ro, src, l));
    const body: HTMLElement[] = [head, list];
    if (!rows.length) {
      const all = trRows(p, l);
      body.push(h('p', 'sn-empty', !all.length ? 'Scénář zatím nemá text k překladu – napište ho v Editoru (Alt+1).' : this.filter === 'stale' ? 'Žádný přeložený odstavec nemá změněný originál.' : `Všechny odstavce jsou přeložené (${langLabel(l)}).`));
    } else if (rows.length > this.shown) body.push(h('p', 'tr-more-rows muted', `Další odstavce se ukážou při posunu dolů (${rows.length - this.shown}).`));

    if (this.bar) {
      this.bar.replaceChildren(...tools);
      this.root.replaceChildren(...body);
    } else {
      const bar = h('div', 'tr-tools');
      bar.append(...tools);
      this.root.replaceChildren(bar, ...body);
    }
    this.root.classList.toggle('read-only', ro);
    this.root.scrollTop = scroll;
    if (back && !(document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))) {
      const el =
        (back.id ? this.rowEl(back.id)?.querySelector<HTMLTextAreaElement>('.tr-text') : null) ??
        (back.label ? (this.bar ?? this.root).querySelector<HTMLElement>(`[aria-label="${CSS.escape(back.label)}"]`) : null);
      el?.focus();
      if (el instanceof HTMLTextAreaElement && back.sel) el.setSelectionRange(Math.min(back.sel[0], el.value.length), Math.min(back.sel[1], el.value.length));
    }
  }

  /** More rows when the list is scrolled near its end. */
  private more() {
    if (!this.visible) return;
    const el = this.root;
    if (el.scrollTop + el.clientHeight < el.scrollHeight - 400) return;
    const list = this.root.querySelector<HTMLElement>('.tr-list');
    if (!list) return;
    const rows = trRows(this.host.project(), this.language, this.filter);
    if (this.shown >= rows.length) return;
    // Appended, never drawn again: a field being typed in keeps its focus and text.
    const scenes = new Map(this.host.scenes().map((s) => [s.id, s]));
    const ro = this.host.readOnly();
    const src = this.host.sourceLang();
    for (const r of rows.slice(this.shown, this.shown + CHUNK)) list.append(this.renderRow(r, scenes.get(r.block.id), ro, src, this.language));
    this.shown += CHUNK;
    const note = this.root.querySelector<HTMLElement>('.tr-more-rows');
    if (note) {
      note.textContent = `Další odstavce se ukážou při posunu dolů (${rows.length - this.shown}).`;
      note.hidden = rows.length <= this.shown;
    }
  }
}

/** Fills the export dialog's „Text scénáře“ choice: the original and the project's translations (hidden when it has none). */
export function fillTextLangs(select: HTMLSelectElement, p: Project, source: string, chosen: string) {
  const langs = langsOf(p);
  select.replaceChildren(opt(`Originál (${langLabel(source)})`, ''));
  for (const l of langs) {
    const g = progress(p, l);
    select.append(opt(`Překlad – ${langLabel(l)} (${g.done} z ${g.total} odstavců)`, l));
  }
  select.value = langs.includes(chosen) ? chosen : '';
  const label = select.closest<HTMLElement>('label');
  if (label) label.hidden = !langs.length;
}
