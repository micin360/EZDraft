/**
 * The dialog „Titulní strana a dokument“ (#344, D-168): three tabs – the title page, intro pages, header
 * and footer – with a live preview of the page. Saving is one step of Zpět / Znovu (the host records it,
 * titlepage.ts metaStep); Zrušit changes nothing. The logic and the page builders are in titlepage.ts.
 */
import { openModal } from './focusreturn';
import { sameProjectStill } from './projectturn';
import { showNote } from './announce';
import { holdsHere } from './askdelete';
import { savedNow, savedOver, tellOver } from './formsave';
import type { PageSize, Project, TitleMeta } from './types';
import { stripInvisible } from './shorttext';
import { SCRIPT_LANGS, isScriptLang, scriptLang, type ScriptLang } from './scriptlang';
import { EDIT_FIELDS, HF_FIELDS, PLACEHOLDERS, hasHeaderFooter, headerFooter, headerFooterEls, hfValuesOf, introPageEls, introPages, joinIntro, metaField, titlePageEls, type EditField, type MetaValues } from './titlepage';

export type TitleTab = 'title' | 'intro' | 'hf';

export interface TitleHost {
  project(): Project;
  /** Why the project can't be changed now (read-only), or null. */
  locked(): string | null;
  /**
   * Applies the values and records one step of Zpět / Znovu (the script's language #303 as before); false = not
   * done (the dialog stays open). Another paper adding A-pages to locked pages (#345) is asked first: a Promise
   * of the answer – declined = the paper back to the project's, the dialog open; 'changed' = a collaborator changed
   * one of the fields under the question, to be put together again. `closing`: nothing is asked (another paper that
   * would need it is left out).
   */
  save(next: MetaValues, size: PageSize, lang: ScriptLang, closing?: boolean): boolean | Promise<boolean | 'changed'>;
  /** The script's pages on paper of this size (for the preview of {{pg}} / {{pages}}). */
  pages(size: PageSize): { pageCount: number; labels?: string[] };
}

const TABS: { id: TitleTab; label: string }[] = [
  { id: 'title', label: 'Titulní strana' },
  { id: 'intro', label: 'Úvodní strany' },
  { id: 'hf', label: 'Záhlaví a zápatí' },
];

const TITLE_LABELS: Partial<Record<EditField, [string, string?]>> = {
  title: ['Název'],
  subtitle: ['Podtitul'],
  credit: ['Označení (Credit)', 'Scénář'],
  author: ['Autor'],
  source: ['Předloha (Source)', 'podle románu…'],
  draftDate: ['Verze / datum'],
};
/** Longer texts: a collaborator's change of another part of them is put together with the user's (#688). */
const TEXT_FIELDS: ReadonlySet<EditField> = new Set<EditField>(['contact', 'contactR', 'intro']);
/** Fields for more lines (#637): one line high until they have more. */
const LINE_FIELDS: ReadonlySet<EditField> = new Set<EditField>(['author', 'source']);
/** Higher than this a field scrolls. */
const LINES_MAX = 8;
const HF_LABELS: Record<(typeof HF_FIELDS)[number], string> = {
  hdrL: 'Záhlaví vlevo',
  hdrC: 'Záhlaví uprostřed',
  hdrR: 'Záhlaví vpravo',
  ftrL: 'Zápatí vlevo',
  ftrC: 'Zápatí uprostřed',
  ftrR: 'Zápatí vpravo',
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(text: string, title?: string, cls = 'btn'): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (title) b.title = title;
  return b;
}

export class TitlePageView {
  private form: HTMLFormElement;
  private tabsEl: HTMLElement;
  private panels = new Map<TitleTab, HTMLElement>();
  private inputs = new Map<EditField, HTMLInputElement | HTMLTextAreaElement>();
  private sizeSel: HTMLSelectElement;
  private langSel: HTMLSelectElement;
  private hfFirst: HTMLInputElement;
  private introList: HTMLElement;
  private paper: HTMLElement;
  private caption: HTMLElement;
  private lockNote: HTMLElement;
  private saveBtn: HTMLButtonElement;
  private tab: TitleTab = 'title';
  /** The header / footer field a placeholder button writes into (the last one focused). */
  private hfTarget: HTMLInputElement | null = null;
  /** The intro page the preview shows (the last one focused). */
  private introShown = 0;
  /** The values as the dialog opened: saving sends only what the writer changed since (a colleague's change meanwhile stays). */
  private initial: { values: MetaValues; stored: MetaValues; size: PageSize; lang: ScriptLang } = { values: {}, stored: {}, size: 'a4', lang: 'cs' };

  constructor(
    private dlg: HTMLDialogElement,
    private host: TitleHost,
  ) {
    dlg.classList.add('tpv-dialog');
    dlg.setAttribute('aria-labelledby', 'tpv-heading');
    this.form = h('form');
    this.form.method = 'dialog';
    this.form.id = 'form-title';
    const heading = h('h2', '', 'Titulní strana a dokument');
    heading.id = 'tpv-heading';

    this.tabsEl = h('div', 'stats-tabs');
    this.tabsEl.setAttribute('role', 'tablist');
    this.tabsEl.setAttribute('aria-label', 'Části dokumentu');
    for (const t of TABS) {
      const b = button(t.label, undefined, 'stats-tab');
      b.id = `tpv-tab-${t.id}`;
      b.dataset.tab = t.id;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-controls', `tpv-panel-${t.id}`);
      b.addEventListener('click', () => this.select(t.id));
      this.tabsEl.append(b);
    }
    this.tabsEl.addEventListener('keydown', (e) => {
      const i = TABS.findIndex((t) => t.id === this.tab);
      const to = e.key === 'ArrowRight' ? i + 1 : e.key === 'ArrowLeft' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? TABS.length - 1 : null;
      if (to === null) return;
      e.preventDefault();
      this.select(TABS[(to + TABS.length) % TABS.length].id, true);
    });

    // -- the title page
    const title = this.panel('title');
    for (const [f, [label]] of Object.entries(TITLE_LABELS) as [EditField, [string, string?]][]) {
      const l = h('label', '', label);
      l.append(' ', this.titleField(f, LINE_FIELDS.has(f)));
      title.append(l);
    }
    const pair = h('div', 'tpv-pair');
    for (const [f, label] of [
      ['contact', 'Kontakt vlevo'],
      ['contactR', 'Kontakt vpravo'],
    ] as [EditField, string][]) {
      const ta = h('textarea');
      ta.name = f;
      ta.rows = 3;
      this.inputs.set(f, ta);
      const l = h('label', '', label);
      l.append(' ', ta);
      pair.append(l);
    }
    title.append(pair);
    this.sizeSel = h('select');
    this.sizeSel.name = 'pageSize';
    for (const [v, t] of [
      ['a4', 'A4'],
      ['letter', 'US Letter'],
    ]) {
      const o = h('option', '', t);
      o.value = v;
      this.sizeSel.append(o);
    }
    const sizeLabel = h('label', '', 'Formát stránky');
    sizeLabel.append(' ', this.sizeSel);
    title.append(sizeLabel);
    // The script's language (#303, D-156): spelling and typography; stored only when changed.
    this.langSel = h('select');
    this.langSel.name = 'lang';
    for (const l of SCRIPT_LANGS) {
      const o = h('option', '', l.label);
      o.value = l.id;
      this.langSel.append(o);
    }
    const langLabel = h('label', '', 'Jazyk scénáře (kontrola pravopisu)');
    langLabel.append(' ', this.langSel);
    title.append(langLabel);

    // -- intro pages
    const intro = this.panel('intro');
    intro.append(h('p', 'muted small', 'Nečíslované strany před stranou 1 – motto, seznam postav, poznámka autora. Řádek >takto< se vycentruje. Při tisku je lze vynechat.'));
    this.introList = h('div', 'tpv-fields');
    this.introList.style.maxHeight = 'none';
    const add = button('+ Přidat stranu', 'Přidat úvodní stranu na konec');
    add.addEventListener('click', () => {
      const pages = this.introValues();
      pages.push('');
      this.renderIntro(pages, pages.length - 1);
    });
    intro.append(this.introList, add);

    // -- header and footer
    const hf = this.panel('hf');
    hf.append(h('p', 'muted small', 'Na stranách scénáře (ne na titulní a úvodních). Bez šablon se tiskne jen číslo strany vpravo nahoře od strany 2.'));
    const grid = h('div', 'tpv-hf-grid');
    for (const f of HF_FIELDS) {
      const input = h('input');
      input.name = f;
      input.autocomplete = 'off';
      input.addEventListener('focus', () => (this.hfTarget = input));
      this.inputs.set(f, input);
      const l = h('label', '', HF_LABELS[f]);
      l.append(' ', input);
      grid.append(l);
    }
    const chips = h('div', 'tpv-chips');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Vložit značku');
    chips.append(h('span', 'muted small', 'Vložit:'));
    for (const p of PLACEHOLDERS) {
      const b = button(p.label, `Vloží {{${p.key}}} do posledního vybraného pole záhlaví nebo zápatí`);
      b.addEventListener('mousedown', (e) => e.preventDefault()); // the field keeps its caret
      b.addEventListener('click', () => this.insertPlaceholder(p.key));
      chips.append(b);
    }
    const first = h('label', 'check');
    this.hfFirst = h('input');
    this.hfFirst.type = 'checkbox';
    this.hfFirst.name = 'hfFirst';
    first.append(this.hfFirst, ' Záhlaví a zápatí i na první straně scénáře');
    hf.append(grid, chips, first);

    // -- preview, actions
    const side = h('div', 'tpv-side');
    const frame = h('div', 'tpv-frame');
    frame.setAttribute('aria-hidden', 'true');
    this.paper = h('div', 'tpv-paper');
    frame.append(this.paper);
    this.caption = h('div', 'muted small');
    side.append(frame, this.caption);
    const cols = h('div', 'tpv-cols');
    const fields = h('div');
    fields.append(...this.panels.values());
    cols.append(fields, side);

    this.lockNote = h('p', 'muted small');
    this.lockNote.hidden = true;
    const actions = h('div', 'dlg-actions');
    const cancel = button('Zrušit', 'Zrušit (Esc)');
    cancel.addEventListener('click', () => this.dlg.close('cancel'));
    this.saveBtn = h('button', 'btn primary', 'Uložit');
    this.saveBtn.value = 'save';
    actions.append(cancel, this.saveBtn);
    this.form.append(heading, this.tabsEl, cols, this.lockNote, actions);
    dlg.replaceChildren(this.form);

    this.form.addEventListener('input', () => this.preview());
    this.form.addEventListener('change', () => this.preview());
    this.form.addEventListener('submit', (e) => {
      const submitter = (e as SubmitEvent).submitter as HTMLButtonElement | null;
      if (submitter && submitter !== this.saveBtn) return;
      e.preventDefault();
      this.save();
    });
  }

  /** The project is being closed with the dialog open (#688): what is written there is saved first, without asking. */
  finish() {
    if (this.isDirty()) this.save(true);
  }

  /** Something written in the open dialog is not saved yet. */
  isDirty(): boolean {
    if (!this.dlg.open) return false;
    const now = this.values();
    return this.size() !== this.initial.size || this.lang() !== this.initial.lang || EDIT_FIELDS.some((f) => now[f] !== this.initial.values[f]);
  }

  /** Whether what is written still belongs to the open project (#775; said in the dialog, the text stays to be copied). */
  private here: () => boolean = () => true;

  private save(closing = false) {
    if (!this.here()) return;
    const locked = this.host.locked();
    if (locked) return showNote(this.lockNote, locked); // (read-only since it was opened)
    const c = this.changes();
    const over = this.over(c.next);
    const wrote = savedNow(() => this.host.project(), EDIT_FIELDS.map((field) => ({ col: 'f', item: 'meta', field })));
    const done = () => {
      this.dlg.close('save');
      const p = this.host.project();
      for (const { field, other } of over) tellOver(p, { col: 'f', item: 'meta', field }, metaField(p.meta, field), other);
      wrote();
    };
    const r = this.host.save(c.next, c.size, c.lang, closing);
    if (typeof r === 'boolean') {
      if (r) done();
      return;
    }
    const still = sameProjectStill();
    void r.then((ok) => {
      if (!still()) return this.dlg.close('cancel'); // another project (#775; the host said it)
      if (ok === true) return done();
      if (ok === 'changed') return void (this.dlg.open && this.save());
      this.sizeSel.value = this.host.project().pageSize;
      this.preview();
    });
  }

  /**
   * A field of the title page. An <input> would drop the ends of the lines (#637): a value of more lines is in a
   * <textarea> as high as its lines. Enter saves there as in the other fields, Shift+Enter adds a line.
   */
  private titleField(f: EditField, lines: boolean): HTMLInputElement | HTMLTextAreaElement {
    const input = h(lines ? 'textarea' : 'input');
    input.name = f;
    input.autocomplete = 'off';
    input.placeholder = TITLE_LABELS[f]?.[1] ?? '';
    if (input instanceof HTMLTextAreaElement) {
      input.className = 'tpv-lines';
      input.rows = 1;
      input.title = 'Enter uloží, Shift+Enter přidá řádek';
      input.addEventListener('input', () => this.fitLines(input));
      input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        this.saveBtn.click();
      });
    }
    this.inputs.set(f, input);
    return input;
  }

  private fitLines(ta: HTMLTextAreaElement) {
    ta.rows = Math.min(LINES_MAX, ta.value.split('\n').length);
  }

  /** Fills a field in; one of the title page is replaced when the value needs the other kind. */
  private fill(f: EditField, value: string) {
    let input = this.inputs.get(f)!;
    if (TITLE_LABELS[f]) {
      const lines = LINE_FIELDS.has(f) || /[\r\n]/.test(value);
      if (lines !== input instanceof HTMLTextAreaElement) {
        const old = input;
        old.replaceWith((input = this.titleField(f, lines)));
      }
    }
    input.value = value;
    if (TITLE_LABELS[f] && input instanceof HTMLTextAreaElement) this.fitLines(input);
  }

  private panel(id: TitleTab): HTMLElement {
    const p = h('div', 'tpv-fields');
    p.id = `tpv-panel-${id}`;
    p.setAttribute('role', 'tabpanel');
    p.setAttribute('aria-labelledby', `tpv-tab-${id}`);
    this.panels.set(id, p);
    return p;
  }

  open(tab: TitleTab = 'title') {
    this.here = holdsHere((t) => showNote(this.lockNote, t));
    const p = this.host.project();
    for (const f of [...this.inputs.keys()]) this.fill(f, metaField(p.meta, f));
    this.hfFirst.checked = metaField(p.meta, 'hfFirst') === '1';
    this.sizeSel.value = p.pageSize;
    this.langSel.value = scriptLang(p);
    this.renderIntro(introPages(metaField(p.meta, 'intro')), 0);
    const locked = this.host.locked();
    showNote(this.lockNote, locked);
    this.saveBtn.disabled = !!locked;
    this.hfTarget = null;
    this.initial = { values: this.values(), stored: Object.fromEntries(EDIT_FIELDS.map((f) => [f, metaField(p.meta, f)])), size: this.size(), lang: this.lang() };
    if (!this.dlg.open) openModal(this.dlg);
    this.select(tab, false);
    this.panels.get(tab)?.querySelector<HTMLElement>('input, textarea, button')?.focus();
  }

  select(tab: TitleTab, focusTab = false) {
    this.tab = tab;
    for (const b of Array.from(this.tabsEl.querySelectorAll<HTMLElement>('[role=tab]'))) {
      const on = b.dataset.tab === tab;
      b.setAttribute('aria-selected', String(on));
      b.tabIndex = on ? 0 : -1;
      if (on && focusTab) b.focus();
    }
    for (const [id, p] of this.panels) p.hidden = id !== tab;
    this.preview();
  }

  // ---------------------------------------------------------------- intro pages

  private introValues(): string[] {
    return Array.from(this.introList.querySelectorAll('textarea')).map((t) => t.value);
  }

  private renderIntro(pages: string[], focus: number | null) {
    this.introList.replaceChildren();
    if (!pages.length) this.introList.append(h('p', 'muted small', 'Žádné úvodní strany.'));
    pages.forEach((text, i) => {
      const box = h('div', 'tpv-intro-page');
      const head = h('div', 'tpv-intro-head');
      const move = (to: number) => {
        const v = this.introValues();
        const [x] = v.splice(i, 1);
        v.splice(to, 0, x);
        this.renderIntro(v, to);
      };
      const up = button('↑', 'Posunout stranu dopředu');
      up.disabled = i === 0;
      up.addEventListener('click', () => move(i - 1));
      const down = button('↓', 'Posunout stranu dozadu');
      down.disabled = i === pages.length - 1;
      down.addEventListener('click', () => move(i + 1));
      const del = button('Odebrat', 'Odebrat tuto úvodní stranu (vrátí ji Zrušit)');
      del.addEventListener('click', () => {
        const v = this.introValues();
        v.splice(i, 1);
        this.renderIntro(v, Math.min(i, v.length - 1));
      });
      for (const b of [up, down, del]) b.setAttribute('aria-label', `${b.title} ${i + 1}`);
      head.append(h('span', '', `Strana ${i + 1}`), up, down, del);
      const ta = h('textarea');
      ta.rows = 6;
      ta.value = text;
      ta.setAttribute('aria-label', `Text úvodní strany ${i + 1}`);
      ta.addEventListener('focus', () => {
        this.introShown = i;
        this.preview();
      });
      box.append(head, ta);
      this.introList.append(box);
    });
    this.introShown = Math.max(0, Math.min(focus ?? this.introShown, pages.length - 1));
    if (focus !== null && focus >= 0 && this.dlg.open) this.introList.querySelectorAll('textarea')[focus]?.focus();
    this.preview();
  }

  // ---------------------------------------------------------------- values

  private insertPlaceholder(key: string) {
    const input = this.hfTarget ?? (this.inputs.get('hdrR') as HTMLInputElement);
    const token = `{{${key}}}`;
    const s = input.selectionStart ?? input.value.length;
    const e = input.selectionEnd ?? s;
    input.setRangeText(token, s, e, 'end');
    input.focus();
    this.preview();
  }

  /** The chosen language (an unknown value = the project's). */
  lang(): ScriptLang {
    return isScriptLang(this.langSel.value) ? this.langSel.value : scriptLang(this.host.project());
  }

  private size(): PageSize {
    return this.sizeSel.value === 'letter' ? 'letter' : 'a4';
  }

  /**
   * What saving sends: only the fields changed since the dialog opened; the page size and the language the
   * project's own when untouched (so a colleague's change that came meanwhile is never put back – D-140). Longer texts
   * changed on both sides are put together (#688).
   */
  changes(): { next: MetaValues; size: PageSize; lang: ScriptLang } {
    const p = this.host.project();
    const now = this.values();
    const next: MetaValues = {};
    for (const f of Object.keys(now) as EditField[]) if (now[f] !== this.initial.values[f]) next[f] = this.met(f, now[f]!).value;
    return {
      next,
      size: this.size() !== this.initial.size ? this.size() : p.pageSize,
      lang: this.lang() !== this.initial.lang ? this.lang() : scriptLang(p),
    };
  }

  /** What is written in a field against the project as it is now: what is saved, and the collaborator's version it replaces. */
  private met(f: EditField, mine: string): { value: string; other?: string } {
    const theirs = metaField(this.host.project().meta, f);
    if (theirs === this.initial.stored[f]) return { value: mine };
    const as = f === 'intro' ? joinIntro(introPages(theirs)) : theirs.replace(/\r\n?/g, '\n');
    return savedOver(this.initial.values[f] ?? '', mine, as, TEXT_FIELDS.has(f));
  }

  /**
   * The collaborator's versions written over by the changes (before they are saved). (The paper, the language and the
   * switch of the first page have two values only: changed on both sides, they are the same.)
   */
  private over(next: MetaValues): { field: EditField; other: string }[] {
    const now = this.values();
    const out: { field: EditField; other: string }[] = [];
    for (const f of Object.keys(next) as EditField[]) {
      const { other } = this.met(f, now[f]!);
      if (other !== undefined) out.push({ field: f, other });
    }
    return out;
  }

  /** The values of every field as they would be stored (invisible characters removed – D-120). */
  values(): MetaValues {
    const out: MetaValues = {};
    for (const f of EDIT_FIELDS) {
      const input = this.inputs.get(f);
      if (input) out[f] = stripInvisible(input.value);
    }
    out.intro = stripInvisible(joinIntro(this.introValues()));
    out.hfFirst = this.hfFirst.checked ? '1' : '';
    return out;
  }

  // ---------------------------------------------------------------- preview

  private preview() {
    const meta = { ...this.host.project().meta, ...this.values() } as TitleMeta;
    // (As `changes`: a paper not chosen here is the project's of now.)
    const size = this.size() === this.initial.size ? this.host.project().pageSize : this.size();
    // The frame and the sheet both follow the chosen paper (not the project's, set on the body).
    for (const el of [this.paper, this.paper.parentElement]) {
      el?.style.setProperty('--page-w', size === 'a4' ? '8.27in' : '8.5in');
      el?.style.setProperty('--page-h', size === 'a4' ? '11.69in' : '11in');
    }
    let page: HTMLElement;
    if (this.tab === 'title') {
      const sheets = titlePageEls(meta, size, 'screenplay title-page');
      page = sheets[0];
      this.caption.textContent = `Náhled titulní strany${sheets.length > 1 ? ` – pokračuje na ${sheets.length} listech` : ''}`;
    } else if (this.tab === 'intro') {
      // The focused page's first sheet (a long page goes on over more sheets).
      const all = this.introValues();
      const i = Math.min(this.introShown, all.length - 1);
      const sheets = i >= 0 ? introPageEls(joinIntro([all[i]]), size, 'screenplay intro-page') : [];
      page = sheets[0] ?? h('div', 'screenplay');
      const more = sheets.length > 1 ? ` – pokračuje na ${sheets.length} listech` : '';
      this.caption.textContent = sheets.length ? `Náhled úvodní strany ${i + 1}${more}` : 'Bez úvodních stran';
    } else {
      page = h('div', 'screenplay');
      // (Without a template nothing is printed on the first page, whatever is ticked – #719.)
      const pg = hasHeaderFooter(meta) && metaField(meta, 'hfFirst') === '1' ? 1 : 2;
      // As printed (#726); a script of one page: the second one as if it were there.
      const pages = this.host.pages(size);
      const v = hfValuesOf(this.host.project(), pages.pageCount < pg ? { pageCount: pg } : pages, meta)(pg);
      const hf = headerFooter(meta, v);
      // No template: the page number as printed today.
      const none = { left: '', center: '', right: '' };
      page.append(...headerFooterEls(hf ?? { header: { ...none, right: `${v.label}.` }, footer: none }));
      this.caption.textContent = `Náhled strany ${v.label}`;
    }
    page.style.position = 'absolute';
    page.style.inset = '0';
    this.paper.replaceChildren(page);
  }
}
