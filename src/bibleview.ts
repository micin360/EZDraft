/**
 * Project Bible view: tabs Postavy / Lokace / Produkční položky (D-171), real-time search + category filter,
 * quick editing (name, category, description, aliases, images), scenes the entity appears in,
 * and suggestions for characters / locations found in the script but missing in the Bible.
 */
import { backlinks } from './research';
import { noteName } from './researchview';
import { BibleEntity, BibleKind, BIBLE_KINDS, Project, type ProjectBible } from './types';
import { shortcutLetter } from './keys';
import type { SceneInfo } from './scenes';
import { allCats, catInfo, catOf, setCategory } from './breakdowntags';
import { BIBLE_CATEGORIES, BIBLE_LABELS, link, linkAllDetected, newEntity, removeEntity, scenesOf, titleCase, unknownInScript } from './bible';
import { pickImages } from './images';
import { enableSortable } from './sortable';
import { formatNumber, parseAmount } from './budget';
import { typingTarget } from './focusreturn';
import { composingIn, followProject, inStep, keepWith, movedCaret, syncActive } from './livefield';
import { savedList, savedNow, savedOver, tellOver } from './formsave';
import { placeValue } from './conflicts';
import { afterClick, focusView, LeftBehind } from './leftbehind';
import { holdScroll, redrawKeeping } from './redraw';
import { initialsOf, iso, stripInvisible } from './shorttext';

/** Person silhouette for the "use as avatar" button (static markup). */
const AVATAR_ICON =
  '<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><circle cx="12" cy="8" r="4.2" fill="currentColor"/><path d="M3.5 21c.6-4.6 4.1-7.4 8.5-7.4s7.9 2.8 8.5 7.4z" fill="currentColor"/></svg>';
import type { LostEdit } from './goneedit';
import { notify } from './fileio';
import { chooseAction } from './promptdialog';
import { askDelete, goesOn, holdsHere, OTHER_PROJECT } from './askdelete';
import { showContextMenu } from './contextmenu';
import { citeField, TEXT_CITE_KEY, type CiteFieldHost } from './textrefsview';
import { citePieces, citeTip, plainCiteText } from './textrefs';
import { revealMenu, showFound } from './navigate';

export interface BibleViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Bible data changed (autosave / sync). */
  change(): void;
  openScene(sceneId: string): void;
  readOnly(): boolean;
  /** A research note linked to the entry (#284, D-149: „Poznámky rešerše“). */
  openResearchNote?(noteId: string): void;
  /** Citations of research sources in a description (#286, D-194); none = the text as it is. */
  cites?(): CiteFieldHost | undefined;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
}

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** Images chosen here, with those a collaborator added or took away since the entry was opened (#575). */
function mergeImages(was: readonly string[], mine: readonly string[], now: readonly string[]): string[] {
  // The order not changed here: the project's (its first one = the avatar), the pictures added here after those of before.
  const added = mine.filter((x) => !was.includes(x));
  const [known, before] = [mine.filter((x) => was.includes(x)), was.filter((x) => mine.includes(x))];
  if (JSON.stringify(known) === JSON.stringify(before) && !(was.length && added.includes(mine[0]))) {
    const out = now.filter((x) => !was.includes(x) || mine.includes(x));
    const last = out.map((x) => was.includes(x)).lastIndexOf(true);
    out.splice(last < 0 ? out.length : last + 1, 0, ...added.filter((x) => !now.includes(x)));
    return out;
  }
  return [...mine.filter((x) => !was.includes(x) || now.includes(x)), ...now.filter((x) => !was.includes(x) && !mine.includes(x))];
}

/** The kind in the accusative: „Smazat postavu / lokaci / rekvizitu“ (#310). */
const DELETE_OBJECT: Record<BibleKind, string> = { character: 'postavu', location: 'lokaci', prop: 'rekvizitu' };

function btn(cls: string, text: string, label?: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  if (label) b.setAttribute('aria-label', label);
  return b;
}

const initials = (s: string) => initialsOf(s) || '?';

/** Editable copy of an entity – changes reach the project only after „Uložit“. */
/** A picture told from the others without its whole data. */
const thumbKey = (src: string) => {
  let n = 0;
  for (let i = 0; i < src.length; i += 1 + (src.length >> 12)) n = (n * 31 + src.charCodeAt(i)) | 0;
  return `${src.length}-${n}`;
};

interface Draft {
  id: string;
  name: string;
  category: string;
  description: string;
  aliases: string;
  images: string[];
  /** Day rate as typed ("12 500"). */
  dayRate: string;
  /** Category of the scene breakdown (D-171). */
  bd: string;
}

/** The names in the script as typed: one after another, each once. */
const names = (s: string) => [...new Set(s.split(',').map((x) => stripInvisible(x).trim()).filter(Boolean))];

type DraftField = Exclude<keyof Draft, 'id'>;
const DRAFT_FIELDS: DraftField[] = ['name', 'category', 'description', 'aliases', 'images', 'dayRate', 'bd'];

const toDraft = (e: BibleEntity, bible?: ProjectBible): Draft => ({
  bd: catOf(e, bible),
  id: e.id,
  name: e.name,
  category: e.category,
  description: e.description,
  aliases: e.aliases.join(', '),
  images: [...e.images],
  dayRate: e.dayRate ? formatNumber(e.dayRate) : '',
});

/** (A rate is a number however it is written: „1000“ = „1 000“.) */
const sameField = (a: Draft, b: Draft, f: DraftField) =>
  JSON.stringify(a[f]) === JSON.stringify(b[f]) || (f === 'dayRate' && parseAmount(a.dayRate) !== null && parseAmount(a.dayRate) === parseAmount(b.dayRate));

const KIND_COLOR: Record<BibleKind, string> = { character: '#8e4ec6', location: '#12a594', prop: '#d4a20a' };

export function avatar(e: BibleEntity, cls = 'bible-avatar'): HTMLElement {
  const a = h('span', cls);
  a.style.setProperty('--kind', KIND_COLOR[e.kind]);
  if (e.images[0]) {
    const img = h('img');
    img.src = e.images[0];
    img.alt = '';
    a.append(img);
  } else a.textContent = initials(e.name);
  return a;
}

/** Edits that can't be saved now: they stay in the entry, shown (#655). */
const READ_ONLY_EDITS = 'Projekt je teď jen pro čtení – změny nejde uložit. Text si zkopírujte, nebo změny zahoďte.';

export class BibleView {
  private tab: BibleKind = 'character';
  private query = '';
  private category = '';
  private selected: string | null = null;
  private tabsEl: HTMLElement;
  private search: HTMLInputElement;
  private catSel: HTMLSelectElement;
  private addBtn: HTMLButtonElement;
  private suggestEl: HTMLElement;
  private listEl: HTMLElement;
  private detailEl: HTMLElement;
  /** Edited values and the entity as it was when editing started (so a save only writes what changed). */
  private draft: Draft | null = null;
  private orig: Draft | null = null;
  /** Once both sides changed the same place of the description: what they started from there, with all else the
   *  collaborator changed (taken in already) – told when it is saved (#688). */
  private clashBase = new WeakMap<Draft, string>();
  /** The drawn fields of the entry and what shows their content beside them. */
  private shown = new Map<Exclude<DraftField, 'images'>, { el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement; after?: () => void }>();
  /** The project the draft is of. */
  private draftOf: Project | null = null;
  /** The draft the open question of `confirmLeave` is about. */
  private asking: Draft | null = null;
  /** The field of the entry written in last and its caret. */
  private caret: { id: string; field: string; at: [number, number] | null } | null = null;
  /** Whether the detail was drawn read-only. */
  private drawnRo = false;
  private saveBar: { bar: HTMLElement } | null = null;
  /** A change from elsewhere waits for the click in progress. */
  private pending = false;
  /** It is being drawn: what has the focus stays as it is (#696, D-246). */
  private arriving = false;
  visible = false;

  /** The open entry deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;

  constructor(
    private root: HTMLElement,
    private host: BibleViewHost,
    /** Where the view's own bar goes (a slot of the app's context bar – D-088); none = above the view. */
    bar?: HTMLElement,
  ) {
    root.classList.add('bible');
    this.tabsEl = h('div', 'bible-tabs');
    this.tabsEl.setAttribute('role', 'tablist');
    const tools = h('div', 'bible-tools');
    this.search = h('input', 'bible-input bible-search');
    this.search.type = 'search';
    // Short enough for the context bar; what it searches is in the tooltip.
    this.search.placeholder = 'Hledat v Bibli…';
    this.search.title = 'Hledá ve jménech, popisech, kategoriích a aliasech';
    this.search.setAttribute('aria-label', 'Hledat v Bibli');
    this.search.addEventListener('input', () => {
      this.query = this.search.value;
      this.renderList();
    });
    this.catSel = h('select', 'bible-input');
    this.catSel.setAttribute('aria-label', 'Filtrovat podle kategorie');
    this.catSel.addEventListener('change', () => {
      this.category = this.catSel.value;
      this.renderList();
    });
    this.addBtn = btn('btn primary', '+');
    this.addBtn.addEventListener('click', () => this.create(''));
    tools.append(this.search, this.catSel, this.addBtn);
    this.suggestEl = h('div', 'bible-suggest');
    const body = h('div', 'bible-body');
    this.listEl = h('div', 'bible-list');
    this.listEl.setAttribute('role', 'list');
    this.detailEl = h('div', 'bible-detail');
    this.left = new LeftBehind({
      root: this.detailEl,
      items: () => (this.detailEl.querySelector('.bible-detail-head') ? [this.detailEl] : []),
      list: () => this.listEl.querySelectorAll<HTMLElement>('.bible-item'),
      key: (x) => `entity:${(x === this.detailEl ? this.selected : x.dataset.id) ?? ''}`,
      there: (_kind, id) => this.bible.entities.some((e) => e.id === id),
      project: () => this.host.project(),
      draw: () => {
        if (!this.listEl.contains(document.activeElement)) this.renderList(); // (else the focus would be lost)
        this.renderDetail();
      },
      drawsAround: true,
      home: () => focusView(root, 'Bible'),
    });
    // The field written in last and its caret: „Zrušit“ of the question about unsaved edits goes back there (#655).
    this.detailEl.addEventListener('focusout', (ev) => {
      this.noteField(ev.target as HTMLElement);
    });
    // What came during a composition is shown once it ends (not with the next change).
    this.detailEl.addEventListener('compositionend', (ev) => {
      // (A browser may send the last `input` only after this: the draft has the field's text first.)
      for (const f of ['description', 'aliases'] as const) if (this.draft && this.shown.get(f)?.el === ev.target) this.draft[f] = this.shown.get(f)!.el.value;
      this.showMerged();
    });
    // Enter in a one-line field or Ctrl/Cmd+S saves the open entity (instead of the global "save project").
    this.detailEl.addEventListener('keydown', (ev) => {
      const t = ev.target as HTMLElement;
      const isSaveKey = shortcutLetter(ev) === 's' && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey; // D-134
      const isEnter = ev.key === 'Enter' && t instanceof HTMLInputElement && !ev.isComposing && !ev.shiftKey;
      if (!isSaveKey && !isEnter) return;
      if (!this.isDirty()) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.save();
    });
    body.append(this.listEl, this.detailEl);
    if (bar) {
      bar.replaceChildren(this.tabsEl, tools);
      root.replaceChildren(this.suggestEl, body);
    } else root.replaceChildren(this.tabsEl, tools, this.suggestEl, body);
  }

  private get bible() {
    return this.host.project().bible;
  }

  setVisible(v: boolean) {
    this.visible = v;
    if (v) this.render();
  }

  /** Opens the view on an entity (e.g. from the Scene Breakdown). */
  async focus(entityId: string) {
    const there = () => this.bible.entities.find((x) => x.id === entityId);
    if (!there() || !(await this.mayShow(entityId))) return;
    const e = there(); // (deleted while the question was open)
    if (!e) return;
    this.tab = e.kind;
    this.selected = e.id;
    this.query = '';
    this.search.value = '';
    this.category = '';
    this.render();
    // Shown like elsewhere (#193): the entry in the list in view, focused, highlighted.
    const item = this.listEl.querySelector<HTMLElement>('.bible-item.selected');
    if (item) requestAnimationFrame(() => item.isConnected && showFound(item));
  }

  /** Whether the entry may be opened now: unsaved edits of another one are asked about first (before the view is shown). */
  async mayShow(entityId: string): Promise<boolean> {
    return entityId === this.selected || this.confirmLeave();
  }

  /** Script / data changed elsewhere – refresh without disturbing what is being typed. */
  refresh() {
    if (!this.visible) return;
    this.pending = true;
    // Never under the button being pressed or an open menu.
    afterClick(() => {
      if (!this.pending || !this.visible) return;
      this.pending = false;
      this.arriving = true;
      try {
        this.arrive();
      } finally {
        this.arriving = false;
      }
    });
  }

  /** `nodes` into `box`; from elsewhere: around what has the focus. */
  private put(box: HTMLElement, nodes: Node[]) {
    if (!this.arriving) return void box.replaceChildren(...nodes);
    const fresh = h('div');
    fresh.append(...nodes);
    if (redrawKeeping(box, fresh, () => focusView(this.root, 'Bible'))) return;
    // The field can't be written in any more (the entry is the season's, read-only): it goes on by the draft drawn now –
    // left in the page it would write into the one before.
    this.noteField(document.activeElement as HTMLElement);
    box.replaceChildren(...fresh.childNodes);
    this.backToField();
  }

  private arrive() {
    // Under the question about the edits (#655) nothing is drawn: they stay as they are, drawn after the answer.
    if (this.asking && this.draft === this.asking && this.draftOf === this.host.project()) return;
    this.followKind();
    const drawn = this.left.mark(); // before the list is drawn: the neighbours are in it
    this.renderTabs();
    this.renderCategories();
    this.renderSuggestions();
    if (drawn) return;
    const scroll = holdScroll(this.listEl, '', '.bible-item');
    this.renderList();
    scroll();
    // Read-only began or ended: the field with the focus follows too, the caret stays in it (#655).
    const a = document.activeElement;
    if (this.drawnRo !== this.host.readOnly() && a instanceof HTMLElement && a.dataset.field && this.detailEl.contains(a)) {
      this.noteField(a);
      this.arriving = false; // (what works with the field is another one now: all is drawn again)
      this.renderDetail();
      this.backToField();
      return;
    }
    // A picture being dragged, an entry that is gone (its text stays until it is left), a project closed meanwhile: later.
    const inside = this.detailEl.contains(typingTarget());
    const shown = this.bible.entities.some((e) => e.id === this.selected && e.kind === this.tab) && this.draftOf === this.host.project();
    if (this.detailEl.querySelector('[data-sorting="1"]') || (inside && !shown)) {
      syncActive(this.detailEl);
      this.showMerged();
    } else this.renderDetail();
  }

  /** The entry being edited was given another kind (a collaborator, the breakdown): its tab follows, the edits stay (#655). */
  private followKind(): boolean {
    const e = this.entityOf(this.draft);
    if (!e || e.id !== this.selected || e.kind === this.tab || !this.isDirty()) return false;
    this.tab = e.kind;
    return true;
  }

  private render() {
    this.followKind();
    this.renderTabs();
    this.renderCategories();
    this.renderSuggestions();
    this.renderList();
    this.renderDetail();
  }

  // ------------------------------------------------------------------ draft (explicit save)

  /** True when the open entity has edits that were not saved yet. */
  isDirty(): boolean {
    const d = this.draft;
    const o = this.orig;
    return !!d && !!o && DRAFT_FIELDS.some((f) => !sameField(d, o, f));
  }

  /**
   * The draft brought up to the entry as it is now (#688): a field not edited here shows it, the texts of an edited one
   * are put together. A short value (a name, a rate) stays as written: it meets the entry's when it is saved.
   */
  private takeIn(fields: readonly DraftField[] = DRAFT_FIELDS) {
    const [d, o, e] = [this.draft, this.orig, this.entityOf(this.draft)];
    if (!d || !o || !e) return;
    const now = toDraft(e, this.bible);
    for (const f of fields) {
      if (sameField(now, o, f)) continue;
      const edited = !sameField(d, o, f);
      if (f === 'images') {
        d.images = edited ? mergeImages(o.images, d.images, now.images) : [...now.images];
        o.images = now.images;
        continue;
      }
      if (edited && f === 'description') {
        const m = savedOver(o.description, d.description, now.description, 'marks');
        const from = this.clashBase.get(d) ?? (m.other !== undefined ? o.description : undefined);
        if (from !== undefined) this.clashBase.set(d, savedOver(d.description, from, m.value, 'marks').value);
        d.description = m.value;
      } else if (edited && f === 'aliases') {
        const both = savedList(names(o.aliases), names(d.aliases), names(now.aliases)).join(', ');
        if (both !== names(d.aliases).join(', ')) d.aliases = both; // (else as it is typed, a comma at its end too)
      } else if (edited && !sameField(d, now, f)) continue; // (its base stays: what is written over is known by it)
      else d[f] = now[f];
      o[f] = now[f];
      if (f === 'description' && d.description === o.description) this.clashBase.delete(d); // (nothing apart any more)
    }
  }

  /** Edited texts with a collaborator's change put into them shown in their fields (not under a composition), the caret in its place. */
  private showMerged() {
    for (const f of ['description', 'aliases'] as const) {
      const x = this.shown.get(f);
      if (!x || !this.draft || !this.orig || sameField(this.draft, this.orig, f) || composingIn(x.el)) continue;
      // A name half written would grow together with one put after it: the list is put together once it is left.
      if (f === 'aliases' && x.el === typingTarget()) continue;
      this.takeIn([f]);
      const el = x.el as HTMLInputElement | HTMLTextAreaElement;
      const [was, is] = [el.value, this.draft[f]];
      // (Both wrote the same: nothing is edited any more.)
      const same = sameField(this.draft, this.orig, f);
      if (was === is) {
        if (same) inStep(el);
        continue;
      }
      const [s, e, dir, top] = [el.selectionStart ?? 0, el.selectionEnd ?? 0, el.selectionDirection ?? undefined, el.scrollTop];
      el.value = is;
      if (same) inStep(el);
      if (el !== typingTarget()) {
        x.after?.();
        continue;
      }
      // (Also while the focus is in the open command palette: it gives it back there.)
      const from = movedCaret(was, is, s, s !== e);
      el.setSelectionRange(from, Math.max(from, movedCaret(was, is, e)), dir);
      el.scrollTop = top;
      x.after?.();
    }
    this.updateSaveBar();
  }

  private entityOf(d: Draft | null): BibleEntity | undefined {
    return d ? this.bible.entities.find((x) => x.id === d.id) : undefined;
  }

  /** The same project was loaded again (#767): the entry being edited goes on in it. */
  loadedAgain(was: Project) {
    if (this.draftOf === was) this.draftOf = this.host.project();
  }

  /** The entry being edited was deleted meanwhile: its edited texts are not lost (#571). True = there were some.
   *  `now`: saved by the user (the window may be closing); else once the change that deleted it is applied whole. */
  private keepGoneDraft(now = false): boolean {
    const [d, o, p] = [this.draft, this.orig, this.host.project()];
    if (!d || !o || this.draftOf !== p || this.entityOf(d) || !this.isDirty()) return false;
    this.draft = this.orig = null;
    const edited = (['name', 'category', 'description', 'aliases', 'dayRate'] as const).filter((f) => !sameField(d, o, f));
    const keep = () => {
      if (this.host.project() === p) for (const f of edited) this.host.lost?.('bible', o, f, d[f]);
    };
    if (now) keep();
    else setTimeout(keep, 0);
    return true;
  }

  /** Writes the changed fields into the project. Fields a colleague changed meanwhile and we didn't touch stay theirs. */
  save() {
    if (this.host.readOnly() && this.entityOf(this.draft) && this.isDirty()) return void notify(READ_ONLY_EDITS);
    this.write();
  }

  private write() {
    const d = this.draft;
    const o = this.orig;
    const e = this.entityOf(d);
    // Written in a project no longer open (#775: a copy has the same entries): shown on, never written into this one.
    if (d && o && this.draftOf !== this.host.project() && this.isDirty()) return void notify(OTHER_PROJECT);
    if (this.keepGoneDraft(true)) return void (this.left.go() || this.render()); // the focus to its neighbour (#620)
    if (!d || !o || !e || !this.isDirty()) return;
    // No bidirectional controls or zero-width characters in a name (D-120).
    const name = stripInvisible(d.name).trim();
    if (!name) {
      void notify('Jméno nesmí být prázdné.');
      this.detailEl.querySelector<HTMLInputElement>('input[name="name"]')?.focus();
      return;
    }
    const rate = parseAmount(d.dayRate);
    if (rate === null) {
      void notify('Denní sazba musí být číslo, např. 12 500.');
      this.detailEl.querySelector<HTMLInputElement>('input[name="dayRate"]')?.focus();
      return;
    }
    this.takeIn();
    // The same place of the description changed on both sides: once more from what both started from – one record of
    // theirs as it is now; own words taken back meanwhile are no change (theirs stay).
    const base = sameField(d, o, 'description') ? undefined : this.clashBase.get(d);
    const text = base === undefined ? undefined : savedOver(base, d.description, o.description, 'marks');
    if (text) d.description = text.value;
    if (!this.isDirty()) {
      // (A collaborator wrote the very same.)
      this.draft = this.orig = null;
      return this.render();
    }
    // What a collaborator changed meanwhile and is written over now (#688).
    const place = (field: string) => ({ col: 'bible', item: e.id, field });
    const now = toDraft(e, this.bible);
    const over = (['name', 'category', 'dayRate', 'bd'] as const)
      .filter((f) => !sameField(d, o, f) && !sameField(now, o, f))
      .map((f) => ({ f, other: f === 'bd' ? now.bd : (placeValue(this.host.project(), place(f)) ?? '') }));
    const wrote = savedNow(() => this.host.project(), (['name', 'category', 'description', 'dayRate'] as const).map(place));
    if (!sameField(d, o, 'name')) e.name = name;
    if (!sameField(d, o, 'category')) e.category = stripInvisible(d.category).trim();
    if (!sameField(d, o, 'description')) e.description = stripInvisible(d.description);
    if (!sameField(d, o, 'aliases')) e.aliases = names(d.aliases);
    if (!sameField(d, o, 'images')) e.images = [...d.images];
    if (!sameField(d, o, 'dayRate')) {
      if (rate > 0) e.dayRate = rate;
      else delete e.dayRate;
    }
    // The breakdown category (D-171): the kind follows, so the item may move to another tab.
    if (!sameField(d, o, 'bd')) setCategory(this.bible, e.id, d.bd);
    this.tab = e.kind;
    e.updatedAt = Date.now();
    this.draft = this.orig = null;
    this.host.change();
    const p = this.host.project();
    for (const { f, other } of over) tellOver(p, place(f), placeValue(p, place(f)) ?? '', other);
    if (text?.other !== undefined) tellOver(p, place('description'), e.description, text.other);
    wrote();
    this.render();
  }

  /** Throws the edits away. */
  discard() {
    this.draft = this.orig = null;
    this.renderDetail();
  }

  /** Ended without asking (the project is being closed, D-204): what is written goes into the entry when it can. */
  finish() {
    const d = this.draft;
    const o = this.orig;
    // What can't be saved (an empty name, a rate that isn't a number) goes back; the rest is kept.
    if (d && o && !stripInvisible(d.name).trim()) d.name = o.name;
    if (d && o && parseAmount(d.dayRate) === null) d.dayRate = o.dayRate;
    this.write();
    this.draft = this.orig = null;
  }

  /**
   * Before switching to another entity / tab / project or closing the app: „Uložit“, „Zahodit“ or „Zrušit“ (#655).
   * False = stay, with everything as it was: „Zrušit“ / Esc, a refused save (an empty name, read-only), or
   * another way out tried while the question is open.
   */
  async confirmLeave(): Promise<boolean> {
    if (this.asking) return false;
    // (The entry stays shown when what follows is given up: its fields go on writing into this draft.)
    if (!this.isDirty()) return true;
    // Deleted meanwhile: nothing to ask, its texts are kept in the conflicts (#620).
    if (this.keepGoneDraft(true)) {
      if (this.visible && !this.left.go()) this.render(); // (what follows may be given up: its fields write nowhere)
      return true;
    }
    const d = this.draft;
    this.asking = d;
    let answer: string | null;
    try {
      answer = await chooseAction('Uložit změny?', `„${iso(this.entityOf(d)?.name ?? '')}“ má neuložené změny. Uložit je?`, [
        { value: 'save', label: 'Uložit' },
        { value: 'discard', label: 'Zahodit' },
      ]);
    } finally {
      this.asking = null;
    }
    // Ended meanwhile without an answer (the project closed, its texts saved – `finish`).
    if (this.draft !== d) {
      this.refresh();
      return false;
    }
    if (answer === 'discard') {
      this.draft = this.orig = null;
      if (this.visible) this.render(); // (what follows may still be given up: never the thrown away texts)
      return true;
    }
    const from = document.activeElement;
    let refused = false;
    if (answer === 'save') {
      this.save();
      if (!this.isDirty()) return true;
      refused = !this.host.readOnly(); // (said why, the focus is in the wrong field)
    }
    // Under the Projects page the focus stays there.
    if (document.body.classList.contains('hub-open')) {
      if (from instanceof HTMLElement && document.activeElement !== from) from.focus();
    } else if (!refused) this.backToField();
    this.refresh(); // what came while the question was open
    return false;
  }

  private noteField(t: HTMLElement) {
    if (!t.dataset.field || !this.draft) return;
    const text = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
    this.caret = { id: this.draft.id, field: t.dataset.field, at: text ? [t.selectionStart ?? 0, t.selectionEnd ?? 0] : null };
  }

  /** The focus and the caret back in the field written in last. */
  private backToField() {
    const c = this.caret;
    if (!this.visible || !c || c.id !== this.draft?.id) return;
    const el = this.detailEl.querySelector<HTMLElement>(`[data-field="${c.field}"]`);
    if (!el) return;
    el.focus({ preventScroll: true });
    if (c.at && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.setSelectionRange(c.at[0], c.at[1]);
  }

  private updateSaveBar() {
    const bar = this.saveBar;
    if (!bar) return;
    // The bar appears only while there is something to save.
    bar.bar.hidden = !this.isDirty();
  }

  // ------------------------------------------------------------------ parts

  private renderTabs() {
    const counts = Object.fromEntries(BIBLE_KINDS.map((k) => [k, this.bible.entities.filter((e) => e.kind === k).length]));
    this.put(
      this.tabsEl,
      BIBLE_KINDS.map((k) => {
        const b = btn('bible-tab', `${BIBLE_LABELS[k].plural} (${counts[k]})`);
        b.dataset.key = k;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(this.tab === k));
        b.style.setProperty('--kind', KIND_COLOR[k]);
        b.addEventListener('click', async () => {
          if (this.tab === k || !(await this.confirmLeave())) return;
          this.tab = k;
          this.selected = null;
          this.category = '';
          this.render();
        });
        return b;
      }),
    );
    this.addBtn.textContent = `+ ${BIBLE_LABELS[this.tab].add}`;
    this.addBtn.disabled = this.host.readOnly();
  }

  private renderCategories() {
    const used = this.bible.entities.filter((e) => e.kind === this.tab).map((e) => e.category).filter(Boolean);
    const all = [...new Set([...BIBLE_CATEGORIES[this.tab], ...used])];
    // Categories of the scene breakdown of this kind (D-171) as `bd:<id>`.
    const bd = allCats(this.bible).filter((c) => c.kind === this.tab).map((c) => `bd:${c.id}`);
    if (this.category && !all.includes(this.category) && !bd.includes(this.category)) this.category = '';
    const group = h('optgroup');
    group.label = 'Rozpis scény';
    group.append(...bd.map((v) => new Option(catInfo(v.slice(3), this.bible)?.label ?? v, v, false, v === this.category)));
    const own = h('optgroup');
    own.label = 'Kategorie v Bibli';
    own.append(...all.map((c) => new Option(c, c, false, c === this.category)));
    const next = h('select');
    next.append(new Option('Všechny kategorie', ''), ...(bd.length > 1 ? [group] : []), own);
    // (The same choices: an open list is left alone.)
    if (next.innerHTML === this.catSel.innerHTML) this.catSel.value = this.category;
    else {
      this.catSel.replaceChildren(...next.childNodes);
      this.catSel.value = this.category;
    }
  }

  private renderSuggestions() {
    const el = h('div');
    const kind = this.tab;
    const unknown = kind === 'prop' || this.host.readOnly() ? [] : unknownInScript(this.host.scenes(), this.bible, kind);
    const show = () => {
      this.put(this.suggestEl, [...el.childNodes]);
      this.suggestEl.hidden = !unknown.length;
    };
    if (kind === 'prop' || !unknown.length) return show();
    el.append(h('span', 'bible-suggest-text', kind === 'character' ? `Ve scénáři jsou postavy, které v Bibli nejsou (${unknown.length}):` : `Ve scénáři jsou lokace, které v Bibli nejsou (${unknown.length}):`));
    for (const n of unknown.slice(0, 12)) {
      const c = btn('bible-chip add', `+ ${n}`, `Přidat ${n} do Bible`);
      c.addEventListener('click', async () => {
        const here = holdsHere(notify, () => this.host.readOnly());
        if (!(await this.confirmLeave())) return;
        if (!here()) return this.render(); // (#775)
        // Added by a collaborator, or read-only, while the question was open (#655).
        if (this.host.readOnly() || !unknownInScript(this.host.scenes(), this.bible, kind).includes(n)) return this.render();
        const e = newEntity(kind, titleCase(n), { aliases: [n] });
        this.bible.entities.push(e);
        // Link it to every scene it appears in.
        for (const s of this.host.scenes()) {
          const names = kind === 'character' ? s.characters : [s.location];
          if (names.includes(n)) link(this.bible, s.id, e.id);
        }
        this.selected = e.id;
        this.host.change();
        this.render();
      });
      el.append(c);
    }
    const all = btn('btn', 'Přidat všechny a propojit se scénami');
    all.addEventListener('click', () => {
      const r = linkAllDetected(this.bible, this.host.scenes(), [kind]);
      this.host.change();
      this.render();
      void notify(`Přidáno do Bible: ${r.created}, propojení se scénami: ${r.linked}.`);
    });
    el.append(all);
    show();
  }

  private filtered(): BibleEntity[] {
    const q = this.query.trim().toLocaleLowerCase('cs');
    return this.bible.entities
      .filter((e) => e.kind === this.tab)
      .filter((e) => !this.category || (this.category.startsWith('bd:') ? catOf(e, this.bible) === this.category.slice(3) : e.category === this.category))
      .filter((e) => !q || [e.name, plainCiteText(this.host.project(), e.description), e.category, ...e.aliases].join(' ').toLocaleLowerCase('cs').includes(q))
      .sort((a, b) => a.name.localeCompare(b.name, 'cs'));
  }

  private renderList() {
    const list = this.filtered();
    const scenes = this.host.scenes();
    if (!list.length) {
      this.put(this.listEl, [
        h(
          'p',
          'bible-empty',
          this.query || this.category
            ? 'Nic nenalezeno.'
            : this.tab === 'prop'
              ? 'Zatím žádné produkční položky (rekvizity, kostýmy, vozidla …). Přidejte je tlačítkem nahoře, nebo je označte ve scénáři v režimu rozpisu (Rozpis scény).'
              : `Zatím prázdné. Přidejte ${this.tab === 'character' ? 'postavu' : 'lokaci'} tlačítkem nahoře, nebo je převezměte ze scénáře.`,
        ),
      ]);
      return;
    }
    this.put(
      this.listEl,
      list.map((e) => {
        const n = scenesOf(e, this.bible, scenes).length;
        const item = btn('bible-item' + (e.id === this.selected ? ' selected' : ''), '');
        item.dataset.id = e.id;
        item.setAttribute('role', 'listitem');
        const text = h('span', 'bible-item-text');
        const bdLabel = e.kind === 'location' ? '' : catInfo(catOf(e, this.bible), this.bible)?.label ?? '';
        text.append(h('strong', '', e.name || 'Bez jména'), h('span', 'muted small', [bdLabel !== e.category ? bdLabel : '', e.category, `${n} ${n === 1 ? 'scéna' : n >= 2 && n <= 4 ? 'scény' : 'scén'}`].filter(Boolean).join(' · ')));
        // Its description's citations as labels (#286, D-194; #486) – the sources as they are now.
        const cp = this.host.cites?.()?.project();
        if (cp && e.description.includes('[@')) {
          const labels = h('span', 'bible-item-cites');
          for (const x of citePieces(cp, e.description)) {
            if ('t' in x) continue;
            const l = h('span', x.ref ? 'tcite' : 'tcite gone', x.label);
            l.title = citeTip(cp, x.cite);
            labels.append(l);
          }
          if (labels.childElementCount) text.append(labels);
        }
        item.append(avatar(e), text);
        item.addEventListener('click', async () => {
          if (e.id === this.selected || !(await this.confirmLeave())) return;
          this.selected = e.id;
          this.renderList();
          this.renderDetail();
        });
        return item;
      }),
    );
  }

  private async create(name: string) {
    if (this.host.readOnly()) return;
    const here = holdsHere(notify, () => this.host.readOnly());
    if (!(await this.confirmLeave()) || !here()) return;
    const e = newEntity(this.tab, name || BIBLE_LABELS[this.tab].add, this.category ? { category: this.category } : {});
    this.bible.entities.push(e);
    this.selected = e.id;
    this.host.change();
    this.render();
    requestAnimationFrame(() => {
      const input = this.detailEl.querySelector<HTMLInputElement>('input[name="name"]');
      input?.focus();
      input?.select();
    });
  }

  private renderDetail() {
    // (Edited only after the kind had changed, then drawn by itself – a picture added.)
    if (this.followKind()) {
      this.renderTabs();
      this.renderCategories();
      this.renderSuggestions();
      this.renderList();
    }
    // Drawn beside the page, put into it at the end.
    const d = h('div');
    const e = this.bible.entities.find((x) => x.id === this.selected && x.kind === this.tab);
    this.saveBar = null;
    // Written in a project no longer open, and this one has no such entry: gone, never without a word (#775).
    const lost = this.draft && this.draftOf !== this.host.project() && !this.entityOf(this.draft) && this.isDirty();
    if (lost) void notify('Mezitím se otevřel jiný projekt – rozepsaná položka Bible se neuložila.');
    if (!e) {
      this.keepGoneDraft();
      this.draft = this.orig = null;
      this.detailEl.replaceChildren(h('p', 'bible-empty', 'Vyberte položku vlevo, nebo vytvořte novou.'));
      return;
    }
    const ro = (this.drawnRo = this.host.readOnly());
    // Drawn around the field with the focus: it stays, with what works with it.
    const at = this.arriving ? typingTarget() : null;
    const held = [...this.shown].map(([f, x]) => ({ f, x })).find(({ x }) => x.el === at && this.detailEl.contains(at));
    if (this.draft?.id !== e.id) this.keepGoneDraft();
    // (Not edited, of a project closed meanwhile: the entry of this one.)
    // (Read-only now: edits not saved stay to be copied, never dropped quietly – #655.)
    if ((ro && !this.isDirty()) || this.draft?.id !== e.id || (this.draftOf !== this.host.project() && !this.isDirty())) this.draft = this.orig = null;
    if (!this.draft) {
      this.draftOf = this.host.project();
      this.draft = toDraft(e, this.bible);
      this.orig = toDraft(e, this.bible);
    } else {
      // The entity changed meanwhile (a merge of duplicates, a colleague – #522): the fields not edited here
      // show it as it is now; the edited ones stay (in place – an image being read keeps its draft).
      this.orig ??= toDraft(e, this.bible);
      // (An edited field written in stays: what came into it is put together there – `showMerged` below.)
      // (The rate typed and put back doesn't show theirs while the focus is there: what was seen stays its beginning,
      // or theirs would be written over silently; once the field shows theirs, it takes it over by itself.)
      const own = held && (held.f === 'dayRate' || !sameField(this.draft, this.orig, held.f) || composingIn(held.x.el)) ? held.f : null;
      this.takeIn(DRAFT_FIELDS.filter((f) => f !== own));
    }
    const dr = this.draft;
    const edited = () => this.updateSaveBar();
    // A field not edited here, entered after a collaborator's change, shows it (#572); an edited one stays.
    const follow = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, f: Exclude<DraftField, 'images'>, after?: () => void) => {
      el.dataset.field = f;
      this.shown.set(f, { el, after });
      const theirs = () => {
        // An edited one is never overwritten, also after it was drawn again with the edit in it (#655).
        const x = this.draft === dr && this.orig && sameField(dr, this.orig, f) ? this.entityOf(dr) : undefined;
        return x && toDraft(x, this.bible)[f];
      };
      followProject(
        el,
        theirs,
        () => {
          const v = theirs();
          if (v === undefined || !this.orig) return;
          dr[f] = this.orig[f] = v;
          edited();
          after?.();
        },
      );
    };

    const head = h('div', 'bible-detail-head');
    head.append(avatar({ ...e, name: dr.name, images: dr.images }, 'bible-avatar big'), h('span', 'bible-kind', BIBLE_LABELS[e.kind].one));
    d.replaceChildren(head);
    // A season's character / place in an episode (#361, D-180): its texts and images are the season's.
    const sro = ro || !!e.src;
    if (e.src) d.append(h('p', 'bible-season-note', 'Ze série – jméno, kategorie, popis, aliasy a obrázky se upravují v souboru série a sem se převezmou. Scény, rozpis a sazba patří epizodě.'));

    const field = (label: string, control: HTMLElement) => {
      // <label> only around a single form control – a label around buttons would forward clicks to the first one.
      const isControl = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement;
      const l = h(isControl ? 'label' : 'div', 'bible-field');
      l.append(h('span', '', label), control);
      d.append(l);
    };

    const name = h('input', 'bible-input');
    name.name = 'name';
    name.value = dr.name;
    name.disabled = sro;
    name.addEventListener('input', () => {
      dr.name = name.value;
      edited();
    });
    follow(name, 'name');
    field('Jméno', name);

    const cat = h('input', 'bible-input');
    cat.value = dr.category;
    cat.disabled = sro;
    const dl = h('datalist');
    dl.id = `bible-cats-${e.kind}`;
    for (const c of BIBLE_CATEGORIES[e.kind]) dl.append(new Option(c));
    cat.setAttribute('list', dl.id);
    cat.addEventListener('input', () => {
      dr.category = cat.value;
      edited();
    });
    follow(cat, 'category');
    field('Kategorie', cat);
    d.append(dl);

    // The category of the scene breakdown (D-171); another kind's category moves the item to its tab.
    const bdSel = h('select', 'bible-input');
    bdSel.disabled = ro;
    for (const c of allCats(this.bible)) bdSel.append(new Option(c.label, c.id, false, c.id === dr.bd));
    bdSel.addEventListener('change', () => {
      dr.bd = bdSel.value;
      edited();
    });
    follow(bdSel, 'bd');
    field('Kategorie rozpisu scény', bdSel);

    const desc = h('textarea', 'bible-input');
    desc.rows = 5;
    desc.value = dr.description;
    desc.disabled = sro;
    desc.placeholder =
      e.kind === 'character' ? 'Věk, povaha, motivace, oblouk postavy…' : e.kind === 'location' ? 'Jak místo vypadá, atmosféra, kde se točí…' : 'Popis, kde se používá, kdo ji má…';
    desc.addEventListener('input', () => {
      dr.description = desc.value;
      if (dr.description === this.orig?.description) this.clashBase.delete(dr); // (theirs taken over by hand)
      edited();
    });
    let citesOf: ReturnType<typeof citeField> | undefined;
    follow(desc, 'description', () => citesOf?.refresh());
    field('Popis', desc);
    const cites = this.host.cites?.();
    if (cites) {
      // Citations of research sources (#286, D-194): the key and button insert one, the labels below edit it.
      const cf = (citesOf = citeField(desc, cites));
      const row = h('div', 'bible-field tcite-field');
      if (!ro) {
        const add = btn('btn small tcite-add', 'Citace');
        add.title = `Vložit citaci zdroje z Rešerše (${TEXT_CITE_KEY})`;
        add.addEventListener('click', () => {
          desc.focus();
          cf.insert();
        });
        row.append(add);
      }
      row.append(cf.row);
      // They write into this very field: with it they stay, without it they are drawn again.
      row.dataset.fresh = '';
      keepWith(desc, row);
      d.append(row);
    }

    // Day rate for the Production Budget (× shooting days the entity appears in).
    {
      const rate = h('input', 'bible-input');
      rate.name = 'dayRate';
      rate.inputMode = 'decimal';
      rate.value = dr.dayRate;
      rate.disabled = ro;
      rate.placeholder = e.kind === 'character' ? 'Honorář herce za natáčecí den' : e.kind === 'location' ? 'Pronájem lokace za natáčecí den' : 'Pronájem nebo cena za natáčecí den';
      rate.addEventListener('input', () => {
        dr.dayRate = rate.value;
        edited();
      });
      follow(rate, 'dayRate');
      field(`Denní sazba (${this.host.project().budget.currency}) – pro rozpočet × natáčecí dny`, rate);
    }

    {
      const al = h('input', 'bible-input');
      al.value = dr.aliases;
      al.disabled = sro;
      al.placeholder = e.kind === 'character' ? 'Jak se postava píše ve scénáři: PETR, PETŘÍK' : e.kind === 'location' ? 'Jak se lokace píše v záhlaví: KAVÁRNA U MOSTU' : 'Jak se píše ve scénáři: revolver, bouchačka';
      al.addEventListener('input', () => {
        dr.aliases = al.value;
        edited();
      });
      follow(al, 'aliases');
      field(e.kind === 'character' ? 'Jména ve scénáři (aliasy)' : e.kind === 'location' ? 'Názvy v záhlaví scén (aliasy)' : 'Názvy ve scénáři (aliasy)', al);
    }

    // Images (first = avatar) – also part of the draft
    const gal = h('div', 'bible-gallery');
    gal.dataset.fresh = ''; // (its buttons and its sorting know the pictures by their place)
    dr.images.forEach((src, i) => {
      const t = h('figure', 'bible-thumb img' + (i === 0 ? ' main' : ''));
      const img = h('img');
      img.src = src;
      img.alt = '';
      img.draggable = false;
      t.append(img);
      if (!sro) {
        t.title = 'Přetažením změníte pořadí';
        const av = btn('bible-thumb-btn avatar-btn', '', i === 0 ? 'Avatar' : 'Použít jako avatar');
        av.dataset.key = `avatar-${thumbKey(src)}`; // (found again by its picture, never by its place)
        av.innerHTML = AVATAR_ICON;
        av.title = i === 0 ? 'Avatar (první obrázek)' : 'Použít jako avatar';
        av.setAttribute('aria-pressed', String(i === 0));
        av.addEventListener('click', () => {
          if (i === 0) return;
          dr.images.unshift(...dr.images.splice(i, 1));
          this.renderDetail();
        });
        const del = btn('bible-thumb-btn del', '×', 'Odebrat obrázek');
        del.dataset.key = `del-${thumbKey(src)}`;
        del.addEventListener('click', () => {
          dr.images.splice(i, 1);
          this.renderDetail();
        });
        t.append(av, del);
      }
      gal.append(t);
    });
    if (!sro) {
      const add = btn('bible-thumb add', '+ Obrázek', 'Přidat obrázky');
      add.addEventListener('click', async () => {
        const here = holdsHere(notify, () => this.host.readOnly());
        try {
          const imgs = await pickImages(800);
          if (!imgs.length || !here() || this.draft !== dr) return;
          dr.images.push(...imgs);
          this.renderDetail();
        } catch (err) {
          void notify(`Obrázek se nepodařilo načíst.\n${err instanceof Error ? err.message : String(err)}`);
        }
      });
      gal.append(add);
      // Drag & drop reordering (mouse / pen: drag; touch: long-press). The first image is the avatar.
      if (dr.images.length > 1) {
        enableSortable(gal, {
          item: '.bible-thumb.img',
          ignore: 'button',
          layout: 'grid',
          scroller: this.detailEl,
          onDrop: (from, to) => {
            dr.images.splice(to, 0, ...dr.images.splice(from, 1));
            this.renderDetail();
          },
        });
      }
    }
    field(e.kind === 'character' ? 'Obrázky (první = avatar)' : 'Obrázky', gal);

    // Save bar: nothing above changes the project until „Uložit“ (Enter in a field / Ctrl+S).
    const kept = ro && this.isDirty();
    if (kept) for (const el of d.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input[data-field], textarea[data-field]')) [el.disabled, el.readOnly] = [false, true];
    if (!ro || kept) {
      const bar = h('div', 'bible-savebar');
      const status = h('span', 'bible-save-status', 'Neuložené změny');
      const cancel = btn('btn', 'Zrušit změny');
      cancel.addEventListener('click', () => this.discard());
      const save = btn('btn primary', 'Uložit');
      save.disabled = kept;
      save.addEventListener('click', () => this.save());
      bar.append(status, h('span', 'spacer'), cancel, save);
      d.append(bar);
      this.saveBar = { bar };
      this.updateSaveBar();
    }

    // Scenes
    const sc = scenesOf(e, this.bible, this.host.scenes());
    const sl = h('div', 'bible-scenes');
    if (!sc.length) sl.append(h('p', 'muted small', 'Zatím v žádné scéně. Přiřadíte ji v Rozpisu scény.'));
    for (const { scene, linked, detected } of sc) {
      const row = h('div', 'bible-scene');
      const open = btn('bible-scene-open', `${scene.label}. ${scene.heading}`);
      open.dataset.key = `scene-${scene.id}`;
      open.addEventListener('click', () => this.host.openScene(scene.id));
      open.title = 'Otevřít ve scénáři (pravé tlačítko = ukázat v jiném okně)';
      open.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        showContextMenu(ev.clientX, ev.clientY, [{ label: 'Otevřít ve scénáři', action: () => this.host.openScene(scene.id) }, ...revealMenu({ kind: 'scene', id: scene.id }, ['editor'])], { label: `Scéna ${scene.label}` });
      });
      row.append(open, h('span', 'muted small', linked ? (detected ? 'přiřazeno · ve scénáři' : 'přiřazeno') : 've scénáři'));
      if (!linked && !ro) {
        const l = btn('btn small-btn', 'Propojit');
        l.dataset.key = `link-${scene.id}`;
        l.addEventListener('click', () => {
          link(this.bible, scene.id, e.id);
          this.host.change();
          this.renderDetail();
        });
        row.append(l);
      }
      sl.append(row);
    }
    field(`Scény (${sc.length})`, sl);

    // Research notes linked to the entry (#284, D-149).
    const notes = backlinks(this.host.project(), 'ent', e.id);
    const rl = h('div', 'bible-scenes');
    if (!notes.length) rl.append(h('p', 'muted small', 'Žádná poznámka rešerše na ni neodkazuje. Propojíte ji v pracovišti Rešerše (Alt+9).'));
    for (const n of notes) {
      const open = btn('bible-scene-open', noteName(n));
      open.dataset.key = `note-${n.id}`;
      open.title = 'Otevřít poznámku v Rešerši';
      open.addEventListener('click', () => this.host.openResearchNote?.(n.id));
      rl.append(open);
    }
    field(`Poznámky rešerše (${notes.length})`, rl);

    if (!ro && !e.src) {
      const del = btn('btn danger', `Smazat ${DELETE_OBJECT[e.kind]}`);
      del.addEventListener('click', async () => {
        // What the entry holds now, read again after the question (#575).
        const now = () => this.bible.entities.find((x) => x.id === e.id);
        const answer = await askDelete({
          now: () => {
            const x = now();
            if (!x) return null;
            // All that goes with it (removeEntity): its scenes and its marks in the script too.
            const lost = new Map<string, unknown>([['', [x.name, x.description, x.aliases, x.images, x.dayRate ?? 0, x.category, x.bd ?? '']]]);
            for (const l of this.bible.links) if (l.entityId === e.id) lost.set(`link:${l.sceneId}`, l);
            for (const m of this.bible.marks ?? []) if (m.entityId === e.id) lost.set(`mark:${m.id}`, m);
            return lost;
          },
          text: () => `Smazat „${iso(now()?.name ?? e.name)}“ z Bible? Odeberou se i její přiřazení ke scénám a značky ve scénáři (text scénáře zůstane).`,
          readOnly: () => this.host.readOnly(),
        });
        if (!goesOn(answer, notify)) return;
        removeEntity(this.bible, e.id);
        this.selected = null;
        this.draft = this.orig = null;
        this.host.change();
        this.render();
      });
      d.append(del);
    }
    const scroll = holdScroll(this.detailEl, '', '.bible-field');
    this.put(this.detailEl, [...d.childNodes]);
    if (held?.x.el.isConnected) {
      this.shown.set(held.f, held.x);
      this.showMerged();
    }
    scroll();
    // (Around a button of the save bar its own bar stayed.)
    const bar = this.detailEl.querySelector<HTMLElement>('.bible-savebar');
    this.saveBar = bar && { bar };
    this.updateSaveBar();
    // (Nothing to save any more, the focus on its „Uložit“.)
    if (this.arriving && bar?.hidden && bar.contains(document.activeElement)) focusView(this.root, 'Bible');
  }
}
