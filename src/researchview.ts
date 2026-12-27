/**
 * The Rešerše workspace (#284, D-149): research notes and sources on the left (two lists with a search),
 * the chosen note or source on the right. Notes link to Bible entries, scenes and other notes (backlinks
 * shown); a note with a source is a quotation. Sources come by hand or from a reference manager's export
 * (CSL-JSON, BibTeX, RIS, Zotero's Markdown notes – no account). Every edit is a step of the workspace's own
 * history (Zpět / Znovu, `ResearchHistory`); typing into one field is one step until a pause.
 *
 * Keys (in the workspace; also in the tooltips and in Soubor ▾ → Rešerše): Ctrl/⌘+Enter new note,
 * Ctrl/⌘+Shift+Enter new source, Alt+↑ / Alt+↓ move the note, Alt+Delete delete the note / source,
 * Ctrl/⌘+F search, Ctrl/⌘+P PDF of the research, Ctrl/⌘+Z / Ctrl/⌘+Shift+Z Zpět / Znovu (outside a field).
 *
 * Linked notes (#352, D-176): kinds of notes with a filter, `[[` in a note's text suggests another note (or a
 * Bible entry) and writes `[[Název]]`; Ctrl/⌘+Enter on a link or Ctrl/⌘+click follows it, Alt+Enter opens
 * it beside (two notes side by side); Alt+← / Alt+→ go back / forward through visited notes; templates
 * (built-in and the project's own); the project's README opens by itself when it is new or changed here.
 * In a note's text Ctrl/⌘+Z / Y are the workspace's history (a link inserted is a step too).
 */
import { describeDialog } from './announce';
import type { LostEdit } from './goneedit';
import { CITE_STYLES, LOCATOR_MAX, NOTE_KINDS, REF_TYPES, RNOTE_QUOTE_MAX, RNOTE_TEXT_MAX, isNoteKind, type NoteKind, type Citation, type CiteStyle, type Project, type RefName, type Reference, type ResearchLink, type ResearchNote } from './types';
import type { SceneInfo } from './scenes';
import {
  addLink,
  addNote,
  addRef,
  anchorCite,
  backlinks,
  citeOf,
  citeStyleOf,
  entryOf,
  deleteNote,
  deleteRef,
  filterNotes,
  filterRefs,
  linkLabel,
  moveNote,
  noteById,
  notesFull,
  refById,
  refsFull,
  refTypeLabel,
  refUsage,
  removeLink,
  ResearchHistory,
  researchEntries,
  researchOf,
  setCiteStyle,
  updateNote,
  updateRef,
  type ResearchEntries,
  addFromTemplate,
  noteKindLabel,
  noteKindOf,
  readmeNote,
  saveAsTemplate,
  setReadme,
  type NoteFilter,
  type NoteSeed,
} from './research';
import { formatBibliography, formatInText, plain, type Run } from './citations';
import { applyImport, detectFormat, findDuplicate, IMPORT_MAX_BYTES, importSummaryText, parseImport, toCslJson, type DuplicateMode } from './refimport';
import { errText } from './local/access';
import { researchDocs, bibliographyText } from './researchreport';
import { textCiteCounts, textCiteUsage } from './textrefs';
import { printPages } from './printpages';
import { baseName, fileSize, isTauri, notify, saveTextFile } from './fileio';
import { askDelete, goesOn, holdsHere } from './askdelete';
import { chooseAction } from './promptdialog';
import { withoutMarkers } from './conflicts';
import { menuButton, showContextMenu, type MenuItem } from './contextmenu';
import { iso, stripInvisible, clipText } from './shorttext';
import { shortcutLetter } from './keys';
import { pageKeyFree } from './workspaces';
import { openZoteroImport, zoteroUpdate, type ZoteroHost } from './zoteroview';
import { openSettings } from './settingsview';
import { fold, insertLink, linkAt, linkResolver, openLink, plainLinks, rememberName, renameLinks, suggest, textLinks, VisitHistory, type Suggestion } from './notelinks';
import { NOTE_TEMPLATES } from './notetemplates';
import { scriptLang } from './scriptlang';
import { setSpellcheck, systemSpellcheck } from './spell/system';
import { openModal, typingTarget } from './focusreturn';
import { noteMemo, readmeDue, setNoteMemo } from './notememo';
import { wrote } from './writingplace';
import { clashed, fieldPlace, followProject, keepWith, movedCaret, syncActive } from './livefield';
import { holdScroll, redrawBar, redrawKeeping } from './redraw';
import { afterClick, focusView, LeftBehind, leavingField } from './leftbehind';
import { editorOf, NOTE_KEYS, NoteEditor, type NoteCommand } from './noteeditor';
import { insertImages, NOTE_IMAGE_PX, NOTE_IMAGES_MAX, noteImages, notePictures, plainNote } from './notedoc';
import { downscale, pickFiles } from './images';
import { collectImages, dataUrlBytes, type PickedFile } from './imagefit';
import { MAX_SCRIPT_IMAGE_BYTES, rememberedImage, rememberImage, usedAddresses } from './scriptimages';
import { imageAddress } from './cloud/doclayout';

export interface ResearchViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Research changed (saved, synchronised). */
  change(): void;
  readOnly(): boolean;
  /** Zpět / Znovu skipped a step: a collaborator changed it meanwhile. */
  skipped(): void;
  say(text: string): void;
  /** A text written into an item deleted meanwhile (goneedit.ts). */
  lost?: LostEdit;
  openScene(sceneId: string): void;
  openEntity(entityId: string): void;
  /** Shows a citation in the script (selects its text). */
  openCite(c: Citation): void;
  /** Shows a Beat Board card (its text cites a source – #286, D-194). */
  openBeat?(beatId: string): void;
  /** Which project this is on the device (what the workspace remembers there – D-176); none = nothing kept. */
  projectKey?(): string | null;
  /** The project is shared, also a colleague's (that one has no `share` of its own – #591): others' notes are never rewritten. */
  shared?(): boolean;
  /** Shows the Rešerše workspace (the README's „Otevřít v Rešerši“). */
  showWorkspace?(): void | Promise<void>;
  /** The project's pictures by address (#352 part B – one map with the script's, D-177). */
  images?(): Readonly<Record<string, string>> | undefined;
  /** Pictures added to the project's map (before the note showing them is changed). */
  addImages?(add: Record<string, string>): void;
}

/** A field of the workspace that keeps its own keys and is never redrawn under the typing. */
const FIELD = 'input, textarea, select, .rs-note-text';
/** A field whose Alt+↑ / ↓ / Delete are its own. */
const TEXT_FIELD = 'input, textarea, .rs-note-text';

/** The commands of a note's text in Soubor ▾ → Rešerše (and so the palette Ctrl+K). */
const NOTE_COMMANDS: readonly { c: NoteCommand; label: string; glyph: string }[] = [
  { c: 'bold', label: 'Tučné', glyph: 'B' },
  { c: 'italic', label: 'Kurzíva', glyph: 'I' },
  { c: 'underline', label: 'Podtržení', glyph: 'U' },
  { c: 'h1', label: 'Nadpis 1', glyph: 'H1' },
  { c: 'h2', label: 'Nadpis 2', glyph: 'H2' },
  { c: 'h3', label: 'Nadpis 3', glyph: 'H3' },
  { c: 'ul', label: 'Seznam s odrážkami', glyph: '•' },
  { c: 'todo', label: 'Zaškrtávací seznam / zaškrtnout', glyph: '☐' },
];

/** The key hints (one place: tooltips, menu, tests). */
export const RESEARCH_KEYS = {
  addNote: 'Ctrl+Enter',
  addRef: 'Ctrl+Shift+Enter',
  up: 'Alt+↑',
  down: 'Alt+↓',
  del: 'Alt+Delete',
  find: 'Ctrl+F',
  print: 'Ctrl+P',
  follow: 'Ctrl+Enter',
  beside: 'Alt+Enter',
  back: 'Alt+←',
  fwd: 'Alt+→',
} as const;

export type ResearchCommand = 'addNote' | 'addRef' | 'up' | 'down' | 'del' | 'find' | 'undo' | 'redo' | 'back' | 'fwd' | 'beside';

const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/.test(navigator.platform ?? '');
const ENT_LABEL: Record<string, string> = { character: 'Bible · postava', location: 'Bible · lokace', prop: 'Bible · rekvizita' };
const FILTERS: readonly { id: NoteFilter; label: string }[] = [{ id: 'all', label: 'Vše' }, ...NOTE_KINDS.map((k) => ({ id: k.id as NoteFilter, label: k.plural })), { id: 'tpl', label: 'Šablony' }];

/** Which command of the workspace a key press is (null = not ours). Pure: tested in Node. */
export function researchKey(e: { key: string; code?: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean; isComposing?: boolean }): ResearchCommand | null {
  if (e.isComposing) return null;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && !e.altKey) {
    // Z / Y by the letter the layout types (D-134); never with Alt / AltGr.
    const l = shortcutLetter({ key: e.key, code: e.code ?? '' });
    if (l === 'z') return e.shiftKey ? 'redo' : 'undo';
    if (l === 'y' && !e.shiftKey) return 'redo';
    if (l === 'f' && !e.shiftKey) return 'find';
    if (e.key === 'Enter') return e.shiftKey ? 'addRef' : 'addNote';
  }
  if (e.altKey && !mod && !e.shiftKey) {
    if (e.key === 'ArrowUp') return 'up';
    if (e.key === 'ArrowDown') return 'down';
    if (e.key === 'Delete') return 'del';
    if (e.key === 'ArrowLeft') return 'back';
    if (e.key === 'ArrowRight') return 'fwd';
    if (e.key === 'Enter') return 'beside';
  }
  return null;
}

/** Names as lines of a text field: „Příjmení, Jméno“, one name in a line without a comma = an institution. */
export function namesToText(names: readonly RefName[] | undefined): string {
  return (names ?? []).map((n) => (n.literal ? n.literal : [n.family, n.given].filter(Boolean).join(', '))).join('\n');
}
export function textToNames(text: string): RefName[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l): RefName => {
      const i = l.indexOf(',');
      if (i < 0) return { literal: l };
      const family = l.slice(0, i).trim();
      const given = l.slice(i + 1).trim();
      return { ...(family ? { family } : {}), ...(given ? { given } : {}) };
    });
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
function opt(text: string, value = text): HTMLOptionElement {
  const o = document.createElement('option');
  o.textContent = text;
  o.value = value;
  return o;
}
/** Runs of a formatted entry as nodes (italics as <i>; text only – never HTML). */
export function runsToNodes(runs: readonly Run[]): Node[] {
  return runs.map((r) => (r.i ? h('i', '', r.t) : document.createTextNode(r.t)));
}

/** A note's name in a list: its title, else the start of its quotation or text. */
export function noteName(n: ResearchNote): string {
  const t = n.title || n.quote || plainNote(n.text.split('\n')[0] ?? '') || '';
  return t ? (t.length > 80 ? `${clipText(t, 80)}…` : t) : 'Bez názvu';
}
/** A source's name in a list: „Novák 2020 – Dějiny filmu“. */
export function refName(r: Reference): string {
  const a = r.authors[0] ?? r.editors?.[0];
  const who = a ? a.literal ?? a.family ?? a.given ?? '' : '';
  const head = [who, r.year].filter(Boolean).join(' ');
  return `${head ? `${head} – ` : ''}${r.title || 'Bez názvu'}`;
}

const REF_FIELDS: { key: keyof Reference; label: string; wide?: boolean; hint?: string }[] = [
  { key: 'year', label: 'Rok' },
  { key: 'container', label: 'Časopis / kniha / web', wide: true, hint: 'U článku časopis, u kapitoly sborník, u stránky název webu' },
  { key: 'publisher', label: 'Nakladatel' },
  { key: 'place', label: 'Místo vydání' },
  { key: 'edition', label: 'Vydání' },
  { key: 'volume', label: 'Ročník' },
  { key: 'issue', label: 'Číslo' },
  { key: 'pages', label: 'Strany' },
  { key: 'doi', label: 'DOI' },
  { key: 'url', label: 'URL', wide: true },
  { key: 'isbn', label: 'ISBN / ISSN' },
  { key: 'accessed', label: 'Citováno dne', hint: 'Datum, kdy jste webový zdroj četli (RRRR-MM-DD)' },
  { key: 'lang', label: 'Jazyk' },
  { key: 'key', label: 'Citační klíč', hint: 'Z importovaného souboru (BibTeX) – podle něj se poznají duplicity' },
];

export class ResearchView {
  readonly history = new ResearchHistory();
  private visible = false;
  private pending = false;
  /** An edit made here is being told: typing alone never draws the workspace. */
  private own = false;
  /** Whether it was drawn read-only. */
  private drawnRo = false;
  tab: 'notes' | 'refs' = 'notes';
  private drawnTab = this.tab;
  private selNote: string | null = null;
  private selRef: string | null = null;
  private query = '';
  /** Which notes the list shows (D-176). */
  filter: NoteFilter = 'all';
  /** The note open beside (two notes side by side); null = one note. */
  private selNote2: string | null = null;
  private visits = new VisitHistory();
  private readmeShown = false;
  /** The last place of the caret in a note's text (Následovat odkaz from the menu / palette). */
  private caret: { id: string; pos: number } | null = null;
  private sugg: { box: HTMLElement; items: Suggestion[]; index: number; ta: NoteEditor; id: string } | null = null;
  /** The editor of a note's text last focused (menu commands). */
  private lastEd: { ed: NoteEditor; id: string } | null = null;
  /**
   * Tools of the bar that go into „Další ▾“ when the context bar is too narrow (#520, as the Beat Board's –
   * D-157), in the order they go (the least used first); `items` = the same actions in the menu.
   */
  private overflow: { el: HTMLElement; items: () => MenuItem[] }[] = [];
  private moreBtn: HTMLButtonElement | null = null;
  private fitObserver: ResizeObserver | null = null;

  constructor(
    private root: HTMLElement,
    private host: ResearchViewHost,
    private bar?: HTMLElement,
  ) {
    root.classList.add('research');
    this.left = new LeftBehind({
      root,
      items: () => root.querySelectorAll<HTMLElement>('[data-note], [data-ref]'),
      list: () => root.querySelectorAll<HTMLElement>('.rs-item[data-id]'),
      key: (x) => (x.dataset.note ? `note:${x.dataset.note}` : x.dataset.ref ? `ref:${x.dataset.ref}` : `${this.tab === 'refs' ? 'ref' : 'note'}:${x.dataset.id}`),
      there: (kind, id) => !!(kind === 'ref' ? refById(this.host.project(), id) : noteById(this.host.project(), id)),
      project: () => this.host.project(),
      draw: () => {
        this.history.seal();
        this.render();
      },
      home: () => focusView(root, 'Rešerše'),
    });
    root.addEventListener('keydown', (e) => this.onKey(e));
    bar?.addEventListener('keydown', (e) => this.onKey(e));
    // The focus outside the workspace (the page after Alt+9 or a click on a heading): its keys still work
    // while it is shown (#304); never in another field, a dialog, a menu or the hub.
    document.addEventListener('keydown', (e) => this.onPageKey(e));
    for (const x of [root, bar]) x?.addEventListener('focusout', () => setTimeout(() => this.fieldLeft(), 0));
    // A press of the mouse (a finger) in progress: its click comes only after the release (#486).
    document.addEventListener('pointerdown', () => (this.pressed = true), true);
    const released = () => {
      this.pressed = false;
      const f = this.afterPress;
      this.afterPress = null;
      // After the click (it is dispatched right after the release, before any timer).
      if (f) setTimeout(f, 0);
    };
    document.addEventListener('pointerup', released, true);
    document.addEventListener('pointercancel', released, true);
  }

  /** A note / source deleted by a collaborator under the caret (#620). */
  private left: LeftBehind;
  private pressed = false;
  private afterPress: (() => void) | null = null;

  /**
   * The focus left a field: its typing sealed, a change that came meanwhile drawn. Never while a mouse button
   * is pressed – the redraw would replace the button under the pointer and its click would be lost (a click on
   * „+ Poznámka“ right after typing a title only finished the title – #486); drawn after the click instead.
   */
  private fieldLeft() {
    // The focus in the command palette counts as in the field it comes back to (src/focusreturn.ts, #535): the
    // field is never drawn again meanwhile – drawn once it is left.
    const a = typingTarget();
    if (a && this.root.contains(a) && a.matches(FIELD)) {
      // Into another field: the texts beside it have the renamed link at once (#636).
      if (this.pending) this.syncTexts();
      return;
    }
    this.history.seal();
    // (A list of the bar just opened by the click would be closed: drawn once it is left.)
    const list = (x: Element | null) => !!x?.matches('select') && !!this.bar?.contains(x);
    if (!this.pending || list(a)) return;
    if (this.pressed) {
      this.afterPress = () => this.fieldLeft();
      return;
    }
    // Not under a menu the click opened (#636).
    afterClick(() => {
      const b = typingTarget();
      if (this.pending && !list(b) && !(b && this.root.contains(b) && b.matches(FIELD))) this.render();
    });
  }

  /** Another project: its own history, nothing chosen (the last visited note again – kept on the device). */
  load() {
    this.loads++;
    this.history.clear();
    this.selNote = this.selRef = this.selNote2 = null;
    this.query = '';
    this.filter = 'all';
    this.caret = null;
    this.closeSuggest();
    this.visits = new VisitHistory();
    this.readmeShown = false;
    this.refresh();
    // What the device remembers for the project: read once its location is bound (a backup or a
    // colleague's project is bound right after it is loaded), never under the previous project's key.
    const p = this.host.project();
    setTimeout(() => {
      if (this.host.project() !== p) return;
      const key = this.memoKey();
      if (key) this.visits = VisitHistory.load(noteMemo(key).visits);
      // The last visited note that is still in the project (#501: the newest may be gone after a crash).
      const last = this.selNote ? null : this.visits.resume(this.exists);
      if (!this.selNote && last && noteById(p, last)) {
        this.selNote = last;
        this.listed(last);
      }
      this.memoReady = true;
      this.checkReadme(true);
      this.refresh();
    }, 0);
    this.memoReady = false;
  }
  /** The device memory of this project is read (README and visits wait for it). */
  private memoReady = false;

  private shared(): boolean {
    return !!this.host.project().share || !!this.host.shared?.();
  }

  private memoKey(): string | null {
    return this.host.projectKey?.() ?? null;
  }
  private exists = (id: string) => !!noteById(this.host.project(), id);

  /** The filter (and search) show the note: a template under „Šablony“, a note of another kind under „Vše“. */
  private listed(id: string) {
    const p = this.host.project();
    const n = noteById(p, id);
    if (!n) return;
    if (n.tpl ? this.filter !== 'tpl' : this.filter !== 'all' && this.filter !== noteKindOf(n)) this.filter = n.tpl ? 'tpl' : 'all';
    if (this.query && !filterNotes(p, this.query, this.filter).some((x) => x.id === id)) this.query = '';
  }

  /** Shows a note on the left – a visit of the history (D-176). */
  private show(id: string) {
    this.tab = 'notes';
    this.selNote = id;
    if (this.selNote2 === id) this.selNote2 = null;
    this.visits.visit(id);
    this.saveVisits();
  }
  private saveVisits() {
    const key = this.memoReady ? this.memoKey() : null;
    if (key) setNoteMemo(key, { visits: this.visits.save() });
  }

  /** Alt+← / Alt+→: the previous / next visited note (notes deleted meanwhile are skipped). */
  goBack() {
    this.goTo(this.visits.goBack(this.exists));
  }
  goForward() {
    this.goTo(this.visits.goForward(this.exists));
  }
  private goTo(id: string | null) {
    if (!id) return void this.host.say('V historii poznámek už dál nic není.');
    this.saveVisits();
    this.tab = 'notes';
    this.selNote = id;
    if (this.selNote2 === id) this.selNote2 = null;
    this.listed(id);
    this.render();
    this.root.querySelector<HTMLElement>(`.rs-item[data-id="${CSS.escape(id)}"]`)?.focus();
  }

  /** Opens a note beside the chosen one (two notes side by side); the chosen one when nothing is chosen. */
  openBeside(id: string) {
    if (!this.exists(id)) return;
    this.tab = 'notes';
    if (!this.selNote || this.selNote === id) {
      this.show(id);
      this.render();
      return;
    }
    this.selNote2 = id;
    this.render();
    this.root.querySelector<HTMLElement>('[data-pane="right"] [data-field="title"]')?.focus();
  }
  closeBeside() {
    if (!this.selNote2) return;
    this.selNote2 = null;
    this.render();
    this.root.querySelector<HTMLElement>('[data-pane="left"] [data-field="title"]')?.focus();
  }
  /** Two notes side by side on / off (Alt+Enter outside a link or a list item; the palette). */
  toggleBeside() {
    if (this.selNote2) return this.closeBeside();
    const p = this.host.project();
    const list = filterNotes(p, this.query, this.filter);
    if ((!this.selNote || !noteById(p, this.selNote)) && list[0]) this.show(list[0].id);
    const i = list.findIndex((n) => n.id === this.selNote);
    const other = list[i + 1] ?? list[i - 1] ?? list.find((n) => n.id !== this.selNote);
    if (other && other.id !== this.selNote) this.openBeside(other.id);
    else this.host.say(this.query || this.filter !== 'all' ? 'Vedle není co otevřít – seznam ukazuje jen jednu poznámku (zrušte hledání nebo filtr).' : 'Vedle není co otevřít – rešerše má jen jednu poznámku.');
  }

  setFilter(f: NoteFilter) {
    this.filter = f;
    this.tab = 'notes';
    this.render();
    this.root.querySelector<HTMLElement>(`.rs-kinds [data-filter="${f}"]`)?.focus();
  }

  // ------------------------------------------------------------------ README (D-176)

  /** The README opens by itself once per opening of the project, when it is new or changed on this device. */
  checkReadme(opening = false) {
    if (this.readmeShown || !this.memoReady) return;
    // Later (a README arriving from a collaborator): never over typing – it waits for the next change.
    const a = typeof document === 'undefined' ? null : document.activeElement;
    if (!opening && a instanceof HTMLElement && (a.isContentEditable || a.matches('input, textarea, select'))) return;
    const key = this.memoKey();
    const n = readmeNote(this.host.project());
    if (!key || !n) return;
    if (!readmeDue(n, noteMemo(key).readme)) return;
    // Not over another dialog (it comes with the next change of the project).
    if (typeof document === 'undefined' || document.querySelector('dialog[open]')) return;
    this.readmeShown = true;
    setNoteMemo(key, { readme: n.updated });
    this.showReadme(n.id);
  }

  /** Shows the README in a dialog (also by hand: Soubor ▾ → Rešerše → README projektu). */
  showReadme(id = readmeNote(this.host.project())?.id) {
    const n = id ? noteById(this.host.project(), id) : undefined;
    if (!n) return void this.host.say('Projekt nemá README. Vytvořte poznámku a zaškrtněte u ní „README projektu“.');
    const key = this.memoKey();
    if (key) setNoteMemo(key, { readme: n.updated });
    const d = document.createElement('dialog');
    d.className = 'prompt-dialog rs-readme-dialog';
    d.setAttribute('aria-label', 'README projektu');
    const form = document.createElement('form');
    form.method = 'dialog';
    const h2 = h('h2', '', n.title || 'README projektu');
    const body = h('div', 'rs-readme-text', plainNote(plainLinks(n.text)));
    const acts = h('div', 'dlg-actions');
    const close = btn('btn', 'Zavřít');
    close.addEventListener('click', () => d.close('close'));
    const open = btn('btn primary', 'Otevřít v Rešerši');
    open.addEventListener('click', () => d.close('open'));
    acts.append(close, open);
    form.append(h('p', 'muted small', 'README projektu – co by měl vědět každý, kdo na projektu pracuje.'), h2, body, acts);
    d.append(form);
    describeDialog(d, h2.textContent === 'README projektu' ? [body] : [h2, body]); // it opens by itself to be read; the focus is on a button
    document.body.append(d);
    d.addEventListener('close', () => {
      const v = d.returnValue;
      d.remove();
      if (v === 'open') void Promise.resolve(this.host.showWorkspace?.()).then(() => this.focusNote(n.id));
    });
    if (typeof d.showModal === 'function') openModal(d);
    else d.setAttribute('open', '');
    open.focus();
  }

  // ------------------------------------------------------------------ templates (D-176)

  /** Built-in templates, then the project's own. */
  templateMenu(): MenuItem[] {
    const p = this.host.project();
    const ro = this.host.readOnly();
    const own = researchOf(p).notes.filter((n) => n.tpl);
    const items: MenuItem[] = NOTE_TEMPLATES.map((t) => ({ label: t.name, disabled: ro, action: () => this.addFrom(t) }));
    if (own.length) {
      items.push({ label: '', separator: true });
      for (const t of own) items.push({ label: noteName(t), disabled: ro, action: () => this.addFrom({ title: t.title, text: t.text, kind: t.kind, fm: t.fm }) });
    }
    items.push({ label: '', separator: true }, { label: 'Uložit vybranou poznámku jako šablonu', disabled: ro || !this.selNote || !!noteById(p, this.selNote ?? '')?.tpl, action: () => this.saveTemplate() });
    return items;
  }

  /** A new note from a template – one step of Zpět. */
  addFrom(seed: NoteSeed) {
    if (this.host.readOnly()) return;
    if (notesFull(this.host.project())) return this.host.say('Rešerše už má 5000 poznámek – víc jich mít nemůže.');
    let made: ResearchNote | null = null;
    this.edit((p) => {
      made = addFromTemplate(p, seed);
      // The README template makes the project's README – when it has none yet (one step).
      if (made && 'id' in seed && seed.id === 'readme' && !readmeNote(p)) setReadme(p, made.id, true, this.shared());
    });
    if (!made) return;
    const n: ResearchNote = made;
    if (this.filter !== 'all' && this.filter !== noteKindOf(n)) this.filter = 'all';
    this.query = '';
    this.show(n.id);
    this.render();
    this.root.querySelector<HTMLElement>('[data-pane="left"] [data-field="title"]')?.focus();
  }

  saveTemplate(id = this.selNote) {
    if (this.host.readOnly() || !id) return;
    if (notesFull(this.host.project())) return this.host.say('Rešerše už má 5000 poznámek – víc jich mít nemůže.');
    let made: ResearchNote | null = null;
    this.edit((p) => (made = saveAsTemplate(p, id)));
    if (made) this.host.say(`Šablona „${iso(noteName(made))}“ uložena do projektu. Najdete ji ve filtru „Šablony“ a v nabídce „Ze šablony“.`);
    this.render();
  }

  private showTemplates(anchor?: HTMLElement | null) {
    const b = (anchor ?? this.bar?.querySelector<HTMLElement>('.rs-from-tpl') ?? this.root.querySelector<HTMLElement>('.rs-from-tpl'))?.getBoundingClientRect();
    showContextMenu(b ? b.left : 80, b ? b.bottom + 4 : 80, this.templateMenu(), anchor ? { opener: anchor } : undefined);
  }

  /** Commands of linked notes for Soubor ▾ → Rešerše (and so the palette, Ctrl+K). */
  menuItems(here: boolean): MenuItem[] {
    const ro = this.host.readOnly();
    const n = this.selNote ? noteById(this.host.project(), this.selNote) : undefined;
    const isReadme = !!n && readmeNote(this.host.project())?.id === n.id;
    return [
      { label: 'Nová poznámka ze šablony…', disabled: ro, action: () => void Promise.resolve(here ? undefined : this.host.showWorkspace?.()).then(() => this.showTemplates()) },
      { label: 'Uložit poznámku jako šablonu', disabled: !here || ro || !n || !!n.tpl, action: () => this.saveTemplate() },
      { label: 'Následovat odkaz pod kurzorem', hint: RESEARCH_KEYS.follow, disabled: !here, action: () => this.followAtCaret(false) },
      { label: 'Otevřít odkaz vedle', hint: RESEARCH_KEYS.beside, disabled: !here, action: () => this.followAtCaret(true) },
      { label: this.selNote2 ? 'Zavřít poznámku vpravo' : 'Dvě poznámky vedle sebe', disabled: !here, action: () => this.toggleBeside() },
      { label: 'Předchozí navštívená poznámka', hint: RESEARCH_KEYS.back, disabled: !here, action: () => this.goBack() },
      { label: 'Další navštívená poznámka', hint: RESEARCH_KEYS.fwd, disabled: !here, action: () => this.goForward() },
      ...FILTERS.map((f): MenuItem => ({ label: `Filtr poznámek: ${f.label}`, disabled: !here, action: () => this.setFilter(f.id) })),
      { label: isReadme ? 'Zrušit README projektu u poznámky' : 'Nastavit poznámku jako README projektu', disabled: !here || ro || !n || !!n.tpl, action: () => n && this.setReadmeOf(n.id, !isReadme) },
      { label: 'Zobrazit README projektu', action: () => this.showReadme() },
      // The text of the note last edited (#352 part B): its format, lines and pictures.
      ...NOTE_COMMANDS.map((x): MenuItem => ({ label: `Text poznámky: ${x.label}`, hint: NOTE_KEYS[x.c], disabled: !here || ro || !this.edLive(), action: () => this.noteCommand(x.c) })),
      { label: 'Text poznámky: Vložit obrázek…', disabled: !here || ro || !this.edLive(), action: () => this.pickImage() },
    ];
  }

  /** The editor of the note last focused, while it is shown. */
  private edLive(): { ed: NoteEditor; id: string } | null {
    const l = this.lastEd;
    if (l && noteById(this.host.project(), l.id)) {
      // Drawn again meanwhile: the same note's editor now shown.
      const ed = l.ed.el.isConnected ? l.ed : this.editorFor(l.id);
      if (ed) return (this.lastEd = { ed, id: l.id });
    }
    // None focused yet (the workspace just opened): the text of the note shown on the left.
    const el = this.root.querySelector<HTMLElement>('[data-pane="left"] [data-field="text"]');
    const ed = editorOf(el);
    const id = el?.closest<HTMLElement>('[data-note]')?.dataset.note;
    return ed && id && noteById(this.host.project(), id) ? { ed, id } : null;
  }

  /** The editor of a note's text now shown (the one focused last when the note is shown twice). */
  private editorFor(id: string): NoteEditor | undefined {
    const all = Array.from(this.root.querySelectorAll<HTMLElement>('[data-note]')).filter((w) => w.dataset.note === id);
    for (const w of all) {
      const ed = editorOf(w.querySelector('[data-field="text"]'));
      if (ed) return ed;
    }
    return undefined;
  }

  /** A command of a note's text from the menu / palette: on the note last edited, the focus back in it. */
  noteCommand(c: NoteCommand) {
    const l = this.edLive();
    if (!l || this.host.readOnly()) return;
    l.ed.focus();
    l.ed.command(c);
  }

  /** Projects loaded into the workspace (each closes its notes). */
  private loads = 0;
  /** Taken when the user begins: whether what is chosen still holds (#775). */
  private holds = () => holdsHere((t) => this.host.say(t), () => this.host.readOnly());

  /** A picture chosen in a dialog, put in where the caret was in the note last edited. */
  pickImage() {
    const l = this.edLive();
    if (!l || this.host.readOnly()) return;
    const [at, was] = [l.ed.selectionStart, l.ed.value];
    const [here, loads] = [this.holds(), this.loads];
    void pickFiles(true).then((files) => files && this.addImages(l.ed, l.id, files, at, was, here, loads));
  }

  private setReadmeOf(id: string, on: boolean) {
    this.edit((p) => setReadme(p, id, on, this.shared()));
    if (on) this.host.say('Poznámka je README projektu – otevře se každému, kdo projekt otevře, když je nová nebo změněná.');
    this.render();
  }

  /** Follows the link where the caret was last in a note's text (from the menu / palette). */
  followAtCaret(beside: boolean) {
    const c = this.caret;
    const n = c ? noteById(this.host.project(), c.id) : undefined;
    const l = n && c ? linkAt(n.text, c.pos) : null;
    if (!l) return void this.host.say('Kurzor není na odkazu [[…]] v textu poznámky.');
    this.followName(l.name, beside);
  }

  /** Follows a `[[name]]` link: a note (beside when asked), a Bible entry; a missing name offers a new note. */
  followName(name: string, beside = false) {
    const t = linkResolver(this.host.project())(name);
    if (!t) {
      if (this.host.readOnly()) return void this.host.say(`Poznámka „${iso(name)}“ neexistuje.`);
      return this.createNamed(name);
    }
    if (t.k === 'note' && beside) return this.openBeside(t.id);
    this.follow(t);
  }

  /** A note for a link that names nothing yet (one step of Zpět). */
  private createNamed(name: string) {
    if (notesFull(this.host.project())) return this.host.say('Rešerše už má 5000 poznámek – víc jich mít nemůže.');
    let made: ResearchNote | undefined;
    const kind = isNoteKind(this.filter) ? this.filter : undefined;
    this.edit((p) => (made = addNote(p, { title: name.trim(), ...(kind ? { kind } : {}) })));
    if (!made) return;
    this.host.say(`Poznámka „${iso(name.trim())}“ vytvořena.`);
    this.query = '';
    this.show(made.id);
    this.render();
    this.root.querySelector<HTMLElement>('[data-pane="left"] [data-field="text"]')?.focus();
  }

  setVisible(v: boolean) {
    const was = this.visible;
    this.visible = v;
    if (!v) return;
    this.render();
    // Shown by Alt+9 / the switcher: its keys work at once (they listen inside the workspace).
    const a = document.activeElement;
    if (!was && (!a || a === document.body || !(a as HTMLElement).isConnected || (a as HTMLElement).offsetParent === null)) {
      (this.root.querySelector<HTMLElement>('.rs-item[aria-current="true"]') ?? this.root.querySelector<HTMLElement>('.rs-item') ?? this.root.querySelector<HTMLElement>('.rs-search'))?.focus();
    }
  }

  get isVisible() {
    return this.visible;
  }

  /** Data changed elsewhere (sync, Zpět in the editor): shown at once, what has the focus stays as it is (#696, D-246). */
  refresh() {
    // The focus between two fields (a title's `change` finishes its rename): decided once it arrives (#636).
    if (this.visible && leavingField(this.root)) {
      this.pending = true;
      return;
    }
    this.checkReadme();
    if (!this.visible) return;
    if (this.left.mark()) return;
    this.pending = true;
    // Typed here, or read-only switched under a field: drawn once the field is left.
    const a = typingTarget();
    if (a && this.root.contains(a) && a.matches(FIELD) && (this.own || this.drawnRo !== this.host.readOnly())) {
      syncActive(this.root);
      this.syncTexts();
      return;
    }
    // Never under the button being pressed or an open menu.
    // (Marked once more: a field gets the focus back only when a menu is closed, #763.)
    afterClick(() => this.pending && this.visible && !this.left.mark() && this.render(!this.own));
  }

  /**
   * The notes' texts shown but not being written in, as the project has them now (#572). At once, not on entry
   * as the other fields (`followProject`): redrawing the text under a click would lose the caret's place.
   * The one with the focus too, also while it is written in (#679, D-240): what was typed is in the project.
   */
  private syncTexts() {
    for (const w of this.root.querySelectorAll<HTMLElement>('[data-note]')) {
      const id = w.dataset.note!;
      const ed = editorOf(w.querySelector('[data-field="text"]'));
      const n = noteById(this.host.project(), id);
      if (!ed || !n) continue;
      const was = ed.value;
      if (!ed.receive({ text: n.text, spans: n.fm ?? [] })) continue;
      if (this.caret?.id === id) this.caret.pos = movedCaret(was, ed.value, this.caret.pos);
      const [links, tools] = ['.rs-textlinks', '.rs-fmt'].map((x) => w.querySelector<HTMLElement>(x));
      // (Not under a click on one of the links.)
      if (links) afterClick(() => links.isConnected && this.paintTextLinks(links, id));
      if (tools) this.paintFormat(tools, ed);
      if (this.sugg?.ta === ed) this.updateSuggest(ed, id);
    }
  }
  /** The note's text was typed in since it was entered (kept if the note is deleted meanwhile, #571). */
  private typedText = false;

  /** Shows a note (from the Bible's „Poznámky rešerše“, a conflict, a link …). */
  focusNote(id: string) {
    this.show(id);
    this.query = '';
    this.listed(id);
    if (this.visible) {
      this.render();
      this.root.querySelector<HTMLElement>('[data-field="title"]')?.focus();
    }
  }
  focusRef(id: string) {
    this.tab = 'refs';
    this.selRef = id;
    this.query = '';
    if (this.visible) {
      this.render();
      this.root.querySelector<HTMLElement>('[data-field="title"]')?.focus();
    }
  }

  undo() {
    if (this.host.readOnly()) return;
    this.step(this.history.undo(this.host.project()));
  }
  redo() {
    if (this.host.readOnly()) return;
    this.step(this.history.redo(this.host.project()));
  }
  /** Saved after an edit made here (it draws the view again too, #620). */
  private changed() {
    const was = this.own;
    this.own = true;
    try {
      this.left.quietly(() => this.host.change());
    } finally {
      this.own = was;
    }
  }
  private step(r: 'ok' | 'skipped' | 'none') {
    if (r === 'none') return;
    if (r === 'skipped') this.host.skipped();
    else this.changed();
    this.render();
  }

  // ------------------------------------------------------------------ edits

  /** An edit recorded as a step of the history (`group`: typing into one field joins). */
  edit(f: (p: Project) => unknown, group?: string, join = false): boolean {
    if (this.host.readOnly()) return false;
    // Another edit while a title is being changed (Ctrl+Enter in it): the rename's links first, in its step.
    if (this.renaming && group !== `title:${this.renaming.id}`) this.finishRename();
    const p = this.host.project();
    const before: ResearchEntries = researchEntries(p);
    f(p);
    const s = this.history.record(before, p, group, join);
    if (s) {
      // The README written here is read here (it never opens by itself for its writer).
      const r = readmeNote(p);
      const key = this.memoKey();
      if (r && key && s.after.has(`note:${r.id}`)) setNoteMemo(key, { readme: r.updated });
      this.changed();
    }
    return !!s;
  }

  /** The project's citation style (also from the print dialog) – a step of this history. */
  setStyle(style: CiteStyle) {
    this.edit((p) => setCiteStyle(p, style));
    this.refresh();
  }

  addNoteHere() {
    if (this.host.readOnly()) return;
    if (notesFull(this.host.project())) return this.host.say('Rešerše už má 5000 poznámek – víc jich mít nemůže.');
    let made: ResearchNote | undefined;
    // The kind of the filter shown (under „Šablony“ a new template) – the new note stays in the list.
    const kind = isNoteKind(this.filter) ? this.filter : undefined;
    const patch: Partial<ResearchNote> = { ...(kind ? { kind } : {}), ...(this.filter === 'tpl' ? { tpl: true as const } : {}) };
    // At the end of the list – where a new note is easy to find again (the list may be long).
    this.edit((p) => (made = addNote(p, patch)));
    if (!made) return;
    this.show(made.id);
    this.query = '';
    this.render();
    this.root.querySelector<HTMLElement>('[data-field="title"]')?.focus();
  }

  addRefHere() {
    if (this.host.readOnly()) return;
    if (refsFull(this.host.project())) return this.host.say('Rešerše už má 5000 zdrojů – víc jich mít nemůže.');
    let made: Reference | undefined;
    this.edit((p) => (made = addRef(p)));
    if (!made) return;
    this.tab = 'refs';
    this.selRef = made.id;
    this.query = '';
    this.render();
    this.root.querySelector<HTMLElement>('[data-field="title"]')?.focus();
  }

  private moveSelected(dir: -1 | 1) {
    if (this.tab !== 'notes' || !this.selNote) return;
    const id = this.selNote;
    // Past the next note the list shows (other kinds, templates and search misses are hidden).
    const shown = filterNotes(this.host.project(), this.query, this.filter);
    const target = shown[shown.findIndex((n) => n.id === id) + dir];
    if (!target) return;
    let ok = false;
    this.edit((p) => {
      const at = () => researchOf(p).notes.findIndex((n) => n.id === id);
      const goal = researchOf(p).notes.findIndex((n) => n.id === target.id);
      while (at() !== goal && moveNote(p, id, dir)) ok = true;
    });
    if (ok) {
      this.render();
      this.root.querySelector<HTMLElement>(`.rs-item[data-id="${CSS.escape(id)}"]`)?.focus();
    }
  }

  private async deleteSelected() {
    if (this.host.readOnly()) return;
    const p = this.host.project();
    if (this.tab === 'notes' && this.selNote) {
      const n = noteById(p, this.selNote);
      if (!n) return;
      const list = filterNotes(p, this.query, this.filter);
      const i = list.findIndex((x) => x.id === n.id);
      const next = list[i + 1] ?? list[i - 1];
      this.edit((q) => deleteNote(q, n.id));
      this.selNote = next?.id ?? null;
      if (this.selNote2 === n.id || this.selNote2 === this.selNote) this.selNote2 = null;
      this.host.say(`Poznámka „${iso(noteName(n))}“ smazána. Vrátíte ji přes Zpět (Ctrl+Z).`);
      this.render();
      this.root.querySelector<HTMLElement>(next ? `.rs-item[data-id="${CSS.escape(next.id)}"]` : '.rs-search')?.focus();
      return;
    }
    if (this.tab === 'refs' && this.selRef) {
      const r = refById(p, this.selRef);
      if (!r) return;
      // Read again after the question (#575): the citations a collaborator adds meanwhile go only when asked about.
      const uses = () => ({ ref: refById(this.host.project(), r.id), ...refUsage(this.host.project(), r.id), inText: textCiteUsage(this.host.project(), r.id).count });
      const first = uses();
      // Citations in the text of cards and Bible entries (#286, D-194) stay – those texts are never rewritten
      // (a colleague's edit of a card would be lost); they show „Smazaný zdroj“ until Zpět brings the source back.
      // D-149: a source cited in the script is deleted only when asked, and its citations go with it; notes
      // quoting it stay (without the source).
      if (first.cites.length || first.inText) {
        const answer = await askDelete({
          now: () => {
            const u = uses();
            // The notes and the citations in cards stay: only the source and its citations in the script would be lost.
            return u.ref && new Map<string, unknown>([['', u.ref], ...u.cites.map((c): [string, unknown] => [c.id, c])]);
          },
          text: () => {
            const { ref, cites, notes, inText } = uses();
            const name = iso(refName(ref ?? r));
            const n = cites.length;
            const textSay = inText ? ` ${inText === 1 ? 'Citace v kartičce nebo v Bibli zůstane' : inText < 5 ? `${inText} citace v kartičkách a v Bibli zůstanou` : `${inText} citací v kartičkách a v Bibli zůstane`} v textu s označením „Smazaný zdroj“.` : '';
            const notesSay = notes.length ? ` ${notes.length === 1 ? 'Poznámka, která z něj cituje, zůstane' : notes.length < 5 ? `${notes.length} poznámky, které z něj citují, zůstanou` : `${notes.length} poznámek, které z něj citují, zůstane`} (bez zdroje).` : '';
            return n
              ? `Zdroj „${name}“ je ve scénáři citovaný ${n === 1 ? '1×' : `${n}×`}. Smazat zdroj i ${n === 1 ? 'tuto citaci' : 'tyto citace'}? Text scénáře zůstane beze změny.${notesSay}${textSay} Vše vrátíte jedním Zpět.`
              : `Smazat zdroj „${name}“?${textSay} Vše vrátíte jedním Zpět.`;
          },
          labels: () => {
            const { cites, inText } = uses();
            return { ok: !cites.length ? 'Smazat zdroj' : inText ? 'Smazat zdroj a citace ve scénáři' : 'Smazat zdroj a citace', cancel: 'Zrušit' };
          },
          readOnly: () => this.host.readOnly(),
        });
        if (!goesOn(answer, (t) => this.host.say(t))) return;
      }
      const list = filterRefs(p, this.query);
      const i = list.findIndex((x) => x.id === r.id);
      const next = list[i + 1] ?? list[i - 1];
      this.edit((q) => deleteRef(q, r.id));
      this.selRef = next?.id ?? null;
      this.host.say(`Zdroj „${iso(refName(r))}“ smazán. Vrátíte ho přes Zpět (Ctrl+Z).`);
      this.render();
      this.root.querySelector<HTMLElement>(next ? `.rs-item[data-id="${CSS.escape(next.id)}"]` : '.rs-search')?.focus();
    }
  }

  /** Deletes the note open on the right (the left one stays; one step of Zpět). */
  private deleteBeside(id: string) {
    const n = noteById(this.host.project(), id);
    if (this.host.readOnly() || !n) return;
    this.edit((q) => deleteNote(q, id));
    this.selNote2 = null;
    this.host.say(`Poznámka „${iso(noteName(n))}“ smazána. Vrátíte ji přes Zpět (Ctrl+Z).`);
    this.render();
    this.root.querySelector<HTMLElement>('[data-pane="left"] [data-field="title"]')?.focus();
  }

  private onKey(e: KeyboardEvent) {
    const k = researchKey(e);
    if (!k) return;
    const t = e.target as Element | null;
    const noteEl = t instanceof Element ? t.closest('.rs-note-text') : null;
    const noteText = editorOf(noteEl) ?? null;
    // In a note's text: Ctrl/⌘+Enter on a link follows it, Alt+Enter opens it beside (D-176).
    if (noteText && (k === 'addNote' || k === 'beside')) {
      const l = linkAt(noteText.value, noteText.selectionStart);
      if (l) {
        e.preventDefault();
        e.stopPropagation();
        this.followName(l.name, k === 'beside');
        return;
      }
      if (k === 'beside') return;
    }
    if (k === 'beside') {
      if (this.tab !== 'notes') return;
      // On a note of the list / a link: opens it beside; elsewhere two notes side by side on / off.
      const item = t?.closest?.<HTMLElement>('.rs-item[data-id], [data-beside]');
      if (t?.closest?.(FIELD) && !item) return;
      e.preventDefault();
      e.stopPropagation();
      const id = item?.dataset.beside ?? (this.tab === 'notes' ? item?.dataset.id : undefined);
      if (id) this.openBeside(id);
      else this.toggleBeside();
      return;
    }
    // In a text field Ctrl+Z is the field's own – except a note's text, where it is the workspace's history
    // (a link chosen in the suggestion is a step of it, D-176); a list (select) has none: the workspace's.
    if ((k === 'undo' || k === 'redo') && !noteText && t?.closest?.('input, textarea')) return;
    // Alt+↑ / ↓ / Delete in a text field are the field's – only outside fields. Alt+← / → move by words only
    // on macOS (Option); elsewhere they work in a field too (after following a link the title is focused) and
    // never go back in the web browser's history.
    if ((k === 'up' || k === 'down' || k === 'del') && t?.closest?.(TEXT_FIELD)) return;
    // In the right note: Alt+Delete deletes that one; it is not moved (the list's order is the left one's).
    const rightNote = t?.closest?.<HTMLElement>('[data-pane="right"]')?.dataset.note;
    if (rightNote && (k === 'up' || k === 'down' || k === 'del')) {
      e.preventDefault();
      e.stopPropagation();
      if (k === 'del') this.deleteBeside(rightNote);
      return;
    }
    if ((k === 'back' || k === 'fwd') && MAC && t?.closest?.(TEXT_FIELD)) return;
    e.preventDefault();
    e.stopPropagation();
    this.run(k);
  }

  private onPageKey(e: KeyboardEvent) {
    if (!this.visible || e.defaultPrevented) return;
    const t = e.target instanceof Element ? e.target : null;
    if (t && (this.root.contains(t) || this.bar?.contains(t))) return; // the workspace's own listeners
    const k = researchKey(e);
    // Zpět / Znovu outside the workspace: the page's (the toolbar's ↶ / ↷ route them here).
    if (!k || k === 'undo' || k === 'redo') return;
    if (k === 'beside' && this.tab !== 'notes') return;
    if (!pageKeyFree(document, t as (Element & { isContentEditable?: boolean }) | null)) return;
    e.preventDefault();
    this.run(k);
  }

  /** A command of the workspace (keys, Soubor ▾ → Rešerše). */
  run(k: ResearchCommand) {
    if (k === 'undo' || k === 'redo') {
      this.history.seal();
      if (k === 'undo') this.undo();
      else this.redo();
      return;
    }
    if (k === 'find') {
      this.root.querySelector<HTMLInputElement>('.rs-search')?.focus();
      return;
    }
    if (k === 'back') return this.goBack();
    if (k === 'fwd') return this.goForward();
    if (k === 'beside') return this.toggleBeside();
    if (this.host.readOnly()) return;
    if (k === 'addNote') this.addNoteHere();
    else if (k === 'addRef') this.addRefHere();
    else if (k === 'up') this.moveSelected(-1);
    else if (k === 'down') this.moveSelected(1);
    else if (k === 'del') void this.deleteSelected();
  }

  // ------------------------------------------------------------------ import / export

  /** Picks an export of a reference manager and puts it into the research (one step of Zpět). */
  async importFile() {
    if (this.host.readOnly()) return;
    const here = this.holds();
    let file: { name: string; content: string } | null;
    try {
      file = await pickTextFile();
    } catch (e) {
      return void notify(errText(e));
    }
    if (!file || !here()) return;
    const format = detectFormat(file.name, file.content);
    if (!format) return void notify(`Soubor „${file.name}“ není CSL-JSON, BibTeX, RIS ani Markdown poznámek ze Zotera. V Zoteru zvolte Soubor → Exportovat knihovnu… a formát CSL JSON, BibTeX nebo RIS (se zaškrtnutým „Exportovat poznámky“).`);
    const parsed = parseImport(file.content, format);
    if (!parsed.refs.length && !parsed.quotes.length) return void notify(`Ze souboru „${file.name}“ se nenačetl žádný zdroj.${parsed.errors.length ? ` ${parsed.errors.slice(0, 3).join(' ')}` : ''}`);
    let mode: DuplicateMode = 'update';
    const refs = researchOf(this.host.project()).refs;
    const dups = parsed.refs.filter((x) => findDuplicate(refs, x.ref)).length;
    if (dups) {
      const choice = await chooseAction(
        'Zdroje už v rešerši jsou',
        `${dups} ${dups === 1 ? 'zdroj ze souboru už v rešerši je' : dups < 5 ? 'zdroje ze souboru už v rešerši jsou' : 'zdrojů ze souboru už v rešerši je'} (stejné DOI, ISBN, citační klíč nebo název, rok a autor). Co s nimi?`,
        [
          { value: 'update', label: 'Aktualizovat existující' },
          { value: 'add', label: 'Přidat jako nové' },
          { value: 'skip', label: 'Přeskočit' },
        ],
      );
      if (!choice) return;
      mode = choice as DuplicateMode;
    }
    if (!here()) return;
    let summary = '';
    this.edit((p) => (summary = importSummaryText(applyImport(p, parsed, mode))));
    this.tab = 'refs';
    this.render();
    this.host.say(`${summary} Celý import vrátíte jedním Zpět (Ctrl+Z).`);
  }

  /** Zotero (#285, D-193): import from the user's library, update, the connection in Nastavení. */
  private zoteroHost(): ZoteroHost {
    return {
      project: () => this.host.project(),
      readOnly: () => this.host.readOnly(),
      edit: (f) => this.edit(f),
      done: () => {
        this.tab = 'refs';
        this.render();
      },
      say: (t) => this.host.say(t),
      openSettings: () => openSettings(),
    };
  }

  zoteroMenu(): MenuItem[] {
    const ro = this.host.readOnly();
    return [
      { label: 'Import ze Zotera…', disabled: ro, action: () => void openZoteroImport(this.zoteroHost()) },
      { label: 'Aktualizovat ze Zotera', disabled: ro, action: () => void zoteroUpdate(this.zoteroHost()) },
      { label: 'Připojení k Zoteru (Nastavení)…', action: () => openSettings() },
    ];
  }

  exportMenu(): MenuItem[] {
    return [
      { label: 'PDF rešerše (poznámky a seznam zdrojů)…', hint: this.visible ? RESEARCH_KEYS.print : undefined, action: () => void this.exportPdf() },
      { label: 'Seznam zdrojů (.txt)…', action: () => void this.exportBibliography() },
      { label: 'Zdroje jako CSL-JSON (pro Zotero)…', action: () => void this.exportCsl() },
    ];
  }

  async exportPdf() {
    const p = withoutMarkers(this.host.project());
    const r = researchOf(p);
    if (!r.notes.length && !r.refs.length) return void notify('Rešerše je prázdná. Přidejte poznámky nebo zdroje v pracovišti Rešerše (Alt+9).');
    const title = p.meta.title || 'Bez názvu';
    await printPages(researchDocs(p, this.host.scenes(), (hh) => this.imageOf(hh)), { paper: p.pageSize === 'letter' ? 'letter' : 'a4', orientation: 'portrait', footer: `${title} · Rešerše`, created: new Date() });
  }

  private fileBase() {
    return (this.host.project().meta.title || 'Rešerše').replace(/[\\/:*?"<>|]/g, '');
  }

  async exportBibliography() {
    const p = withoutMarkers(this.host.project());
    if (!researchOf(p).refs.length) return void notify('Rešerše nemá žádné zdroje.');
    try {
      await saveTextFile(`${this.fileBase()} – zdroje.txt`, bibliographyText(p), { name: 'Text', extensions: ['txt'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${errText(e)}`);
    }
  }

  async exportCsl() {
    const p = withoutMarkers(this.host.project());
    if (!researchOf(p).refs.length) return void notify('Rešerše nemá žádné zdroje.');
    try {
      await saveTextFile(`${this.fileBase()} – zdroje.json`, toCslJson(researchOf(p).refs), { name: 'CSL JSON', extensions: ['json'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${errText(e)}`);
    }
  }

  /**
   * Hides the tools that do not fit the context bar into „Další ▾“ (#520, as the Beat Board – D-157), the
   * least used first; all are shown again when they fit. Only in the context bar (it scrolls, never wraps –
   * D-081); `active` = the focused element on a resize (after a render the render puts the focus back).
   */
  private fitBar(active: Element | null) {
    const more = this.moreBtn;
    const bar = this.bar?.closest<HTMLElement>('.bar-ctx');
    if (!more || !this.bar || !bar) return;
    for (const o of this.overflow) o.el.removeAttribute('data-overflow');
    more.hidden = true;
    // Not shown (another workspace): measured when it is shown again (the observer).
    if (!bar.clientWidth || !this.bar.getClientRects().length) return;
    const over = () => bar.scrollWidth > bar.clientWidth + 1;
    if (over()) {
      more.hidden = false;
      for (const o of this.overflow) {
        o.el.setAttribute('data-overflow', '');
        if (!over()) break;
      }
    }
    // A focused tool that went into the menu: the focus to „Další ▾“ (never lost on the page); a focused
    // „Další ▾“ no longer needed: the focus to the last tool it held, now back in the bar.
    if (this.overflow.some((o) => o.el.hasAttribute('data-overflow') && o.el === active)) more.focus({ preventScroll: true });
    else if (active === more && !more.hidden) {
      if (document.activeElement !== more) more.focus({ preventScroll: true });
    } else if (active === more) this.overflow[0]?.el.focus({ preventScroll: true });
  }

  /** „Další ▾“: the tools moved there, in the bar's order – the command palette offers them too (#302). */
  overflowItems(): MenuItem[] {
    const hidden = this.overflow.filter((o) => o.el.isConnected && o.el.hasAttribute('data-overflow'));
    hidden.sort((a, b) => (a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return hidden.flatMap((o) => o.items());
  }
  private moreItems(): MenuItem[] {
    return this.overflowItems();
  }

  // ------------------------------------------------------------------ render

  /** `around` = a change from elsewhere: what has the focus stays, all around it is drawn again (when it can't be, later). */
  private render(around = false) {
    const a = around ? typingTarget() : null;
    const at = a instanceof HTMLElement && this.root.contains(a) ? a : null;
    // A title field about to be redrawn (Ctrl+Enter in it, a click elsewhere): its rename is finished first.
    if (this.renaming && !(at?.dataset.field === 'title' && at.closest<HTMLElement>('[data-note]')?.dataset.note === this.renaming.id)) this.finishRename();
    this.pending = false;
    // (The names offered in the text being written stay with it.)
    if (!this.sugg?.ta.el.contains(at)) this.closeSuggest();
    const ro = (this.drawnRo = this.host.readOnly());
    const p = this.host.project();
    const r = researchOf(p);
    const scroll = [['.rs-main', '[data-note], [data-ref]'], ['.rs-list', '.rs-item'], ['.rs-main2', '[data-note]']].map(([box, items]) => holdScroll(this.root, box, items));
    const f = document.activeElement instanceof HTMLElement && (this.root.contains(document.activeElement) || this.bar?.contains(document.activeElement)) ? document.activeElement : null;
    const fEd = editorOf(f);
    const sel = f instanceof HTMLTextAreaElement || f instanceof HTMLInputElement ? [f.selectionStart, f.selectionEnd] : fEd ? [fEd.selectionStart, fEd.selectionEnd] : null;
    // (Notes and sources have fields of the same name: a caret in one never goes into the other's, #763.)
    const moved = this.drawnTab !== this.tab;
    const field = moved ? undefined : f?.dataset.field;
    this.drawnTab = this.tab;
    const back = f ? { id: f.dataset.id, field, label: f.getAttribute('aria-label'), pane: f.closest<HTMLElement>('[data-pane]')?.dataset.pane, sel } : null;
    if (this.selNote2 && (!noteById(p, this.selNote2) || this.selNote2 === this.selNote || this.tab !== 'notes')) this.selNote2 = this.tab === 'notes' ? null : this.selNote2;

    // Bar
    const tools = h('div', 'rs-tools');
    const addN = btn('btn rs-add-note', '+ Poznámka', `Nová poznámka (${RESEARCH_KEYS.addNote})`);
    addN.disabled = ro;
    addN.addEventListener('click', () => this.addNoteHere());
    const addR = btn('btn rs-add-ref', '+ Zdroj', `Nový zdroj (${RESEARCH_KEYS.addRef})`);
    addR.disabled = ro;
    addR.addEventListener('click', () => this.addRefHere());
    const imp = btn('btn rs-import', 'Import…', 'Importovat zdroje a citáty ze Zotera nebo jiného správce referencí (CSL-JSON, BibTeX, RIS, Markdown poznámek)');
    imp.disabled = ro;
    imp.addEventListener('click', () => void this.importFile());
    const style = h('select', 'bible-input rs-style');
    style.setAttribute('aria-label', 'Citační styl projektu');
    style.title = 'Citační styl projektu – platí pro citace ve scénáři, seznam zdrojů a export';
    for (const s of CITE_STYLES) style.append(opt(s.label, s.id));
    style.value = citeStyleOf(p);
    style.disabled = ro;
    style.addEventListener('change', () => this.setStyle(style.value as CiteStyle));
    const exp = btn('btn', 'Export ▾', `Export rešerše – PDF, seznam zdrojů, CSL-JSON (${RESEARCH_KEYS.print} = PDF)`);
    exp.setAttribute('aria-haspopup', 'menu');
    exp.addEventListener('click', () => {
      const b = exp.getBoundingClientRect();
      showContextMenu(b.left, b.bottom + 4, this.exportMenu(), { opener: exp });
    });
    const zot = btn('btn rs-zotero', 'Zotero ▾', 'Zotero – import zdrojů a citátů z vaší knihovny, aktualizace');
    zot.setAttribute('aria-haspopup', 'menu');
    zot.addEventListener('click', () => {
      const b = zot.getBoundingClientRect();
      showContextMenu(b.left, b.bottom + 4, this.zoteroMenu(), { opener: zot });
    });
    const fromTpl = btn('btn rs-from-tpl', 'Ze šablony ▾', 'Nová poznámka ze šablony (Postava, Místo, Rešerše, Schůzka, README a šablony projektu)');
    fromTpl.disabled = ro;
    fromTpl.setAttribute('aria-haspopup', 'menu');
    fromTpl.addEventListener('click', () => this.showTemplates(fromTpl));
    const prevB = btn('btn rs-back', '←', `Předchozí navštívená poznámka (${RESEARCH_KEYS.back})`);
    prevB.disabled = !this.visits.canBack(this.exists);
    prevB.addEventListener('click', () => this.goBack());
    const nextB = btn('btn rs-fwd', '→', `Další navštívená poznámka (${RESEARCH_KEYS.fwd})`);
    nextB.disabled = !this.visits.canForward(this.exists);
    nextB.addEventListener('click', () => this.goForward());
    const split = btn('btn rs-split-btn', '◫', `${this.selNote2 ? 'Zavřít poznámku vpravo' : 'Dvě poznámky vedle sebe'} (${RESEARCH_KEYS.beside})`);
    split.setAttribute('aria-pressed', String(!!this.selNote2));
    split.addEventListener('click', () => this.toggleBeside());
    // „Další ▾“ (#520): the tools that do not fit the context bar – the least used go first, Export last. Each
    // keeps its name, its shortcut (as the menu's hint) and its action; the bar still scrolls beyond that.
    this.overflow = [
      { el: zot, items: () => [{ label: 'Zotero', submenu: this.zoteroMenu() }] },
      { el: imp, items: () => [{ label: 'Import…', disabled: ro, action: () => void this.importFile() }] },
      {
        el: style,
        items: () => {
          const now = citeStyleOf(this.host.project());
          return [{ label: 'Citační styl', disabled: ro, submenu: ro ? undefined : CITE_STYLES.map((s): MenuItem => ({ label: `${s.id === now ? '✓ ' : ''}${s.label}`, action: () => this.setStyle(s.id) })) }];
        },
      },
      { el: split, items: () => [{ label: this.selNote2 ? 'Zavřít poznámku vpravo' : 'Dvě poznámky vedle sebe', hint: RESEARCH_KEYS.beside, action: () => this.toggleBeside() }] },
      { el: fromTpl, items: () => [{ label: 'Ze šablony', disabled: ro, submenu: ro ? undefined : this.templateMenu() }] },
      { el: exp, items: () => [{ label: 'Export', submenu: this.exportMenu() }] },
    ];
    const more = menuButton(btn('btn rs-more', 'Další ▾', 'Nástroje, které se do lišty nevešly'));
    more.hidden = true;
    more.addEventListener('click', () => {
      const b = more.getBoundingClientRect();
      showContextMenu(b.left, b.bottom + 4, this.moreItems(), { opener: more, label: 'Další nástroje' });
    });
    this.moreBtn = more;
    tools.append(prevB, nextB, addN, fromTpl, addR, imp, zot, split, style, exp, more);

    // Side: tabs, search, list
    const side = h('nav', 'rs-side');
    side.setAttribute('aria-label', 'Poznámky a zdroje');
    const seg = h('div', 'seg rs-tabs');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'Seznam');
    for (const [t, label, n] of [
      ['notes', 'Poznámky', r.notes.length],
      ['refs', 'Zdroje', r.refs.length],
    ] as const) {
      const b = btn('btn', `${label} (${n})`);
      b.dataset.tab = t;
      b.setAttribute('aria-pressed', String(this.tab === t));
      b.addEventListener('click', () => {
        this.tab = t;
        this.render();
        this.root.querySelector<HTMLElement>(`.rs-tabs [data-tab="${t}"]`)?.focus();
      });
      seg.append(b);
    }
    const search = h('input', 'bible-input rs-search');
    search.type = 'search';
    search.value = this.query;
    search.placeholder = this.tab === 'notes' ? 'Hledat v poznámkách…' : 'Hledat ve zdrojích…';
    search.setAttribute('aria-label', `${search.placeholder} (${RESEARCH_KEYS.find})`);
    search.title = `Hledat (${RESEARCH_KEYS.find})`;
    search.addEventListener('input', () => {
      this.query = search.value;
      // (The list drawn now: the field may have stayed when all around it was drawn again.)
      this.renderList(this.root.querySelector<HTMLElement>('.rs-list') ?? list);
    });
    const list = h('div', 'rs-list');
    list.setAttribute('role', 'list');
    side.append(seg);
    if (this.tab === 'notes') {
      // Kinds of notes (D-176): one filter with the search; „Šablony“ shows the project's templates.
      const kinds = h('div', 'rs-kinds');
      kinds.setAttribute('role', 'group');
      kinds.setAttribute('aria-label', 'Druh poznámek');
      for (const k of FILTERS) {
        const b = btn('rs-kind-btn', k.label, k.id === 'tpl' ? 'Šablony poznámek tohoto projektu' : `Zobrazit ${k.id === 'all' ? 'všechny poznámky' : `jen: ${k.label}`}`);
        b.dataset.filter = k.id;
        b.setAttribute('aria-pressed', String(this.filter === k.id));
        b.addEventListener('click', () => this.setFilter(k.id));
        kinds.append(b);
      }
      side.append(kinds);
    }
    side.append(search, list);
    this.renderList(list);

    // Main: the chosen note / source
    const main = h('section', 'rs-main');
    if (this.tab === 'notes') {
      const n = this.selNote ? noteById(p, this.selNote) : undefined;
      if (n) main.append(this.placed(this.noteDetail(n, ro, 'left'), 'rnote', n.id));
      else main.append(h('p', 'sn-empty', r.notes.length ? 'Vyberte poznámku vlevo.' : ro ? 'Rešerše nemá žádné poznámky.' : `Rešerše zatím nemá poznámky. Přidejte první tlačítkem „+ Poznámka“ (${RESEARCH_KEYS.addNote}), nebo importujte citáty ze Zotera („Import…“).`));
    } else {
      const x = this.selRef ? refById(p, this.selRef) : undefined;
      if (x) main.append(this.placed(this.refDetail(x, ro), 'rref', x.id));
      else main.append(h('p', 'sn-empty', r.refs.length ? 'Vyberte zdroj vlevo.' : ro ? 'Rešerše nemá žádné zdroje.' : `Rešerše zatím nemá zdroje. Přidejte zdroj („+ Zdroj“, ${RESEARCH_KEYS.addRef}) nebo importujte export ze Zotera (CSL-JSON, BibTeX, RIS).`));
    }

    const layout = h('div', 'rs-layout');
    layout.append(side, main);
    const n2 = this.tab === 'notes' && this.selNote2 ? noteById(p, this.selNote2) : undefined;
    let main2: HTMLElement | null = null;
    if (n2) {
      main2 = h('section', 'rs-main rs-main2');
      main2.setAttribute('aria-label', 'Poznámka vpravo');
      const close = btn('btn small-btn rs-close2', '×', `Zavřít poznámku vpravo (${RESEARCH_KEYS.beside})`);
      close.addEventListener('click', () => this.closeBeside());
      main2.append(close, this.placed(this.noteDetail(n2, ro, 'right'), 'rnote', n2.id));
      layout.append(main2);
      layout.classList.add('rs-split');
    }
    const fresh = h('div');
    fresh.append(...(this.bar ? [layout] : [tools, layout]));
    const home = () => focusView(this.root, 'Rešerše');
    if (around) {
      this.pending = !redrawKeeping(this.root, fresh, home);
      // The text being written has all that is around it now: its links lead where they lead now.
      const w = at?.closest('.rs-text-field')?.isConnected && at.closest<HTMLElement>('[data-note]');
      const links = w && w.querySelector<HTMLElement>('.rs-textlinks');
      if (w && links) this.paintTextLinks(links, w.dataset.note!);
      this.syncTexts();
    } else this.root.replaceChildren(...fresh.childNodes);
    if (this.bar) {
      if (around) {
        redrawBar(this.bar, tools, home);
        // The tool with the focus stayed itself.
        const b = typingTarget();
        if (b instanceof HTMLElement && this.bar.contains(b)) {
          for (const o of this.overflow) if (!o.el.isConnected) o.el = b;
          if (!more.isConnected) this.moreBtn = b as HTMLButtonElement;
        }
      } else this.bar.replaceChildren(...Array.from(tools.childNodes));
      this.fitBar(around ? document.activeElement : null);
      // The context bar's width (the window) and the slot's own (shown again after another workspace) change.
      if (!this.fitObserver && typeof ResizeObserver !== 'undefined') {
        this.fitObserver = new ResizeObserver(() => this.fitBar(document.activeElement));
        this.fitObserver.observe(this.bar);
        const ctx = this.bar.closest<HTMLElement>('.bar-ctx');
        if (ctx) this.fitObserver.observe(ctx);
      }
    }
    this.root.classList.toggle('read-only', ro);
    for (const put of scroll) put();
    if (!around && back && !(document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))) {
      const esc = (x: string) => CSS.escape(x);
      const scope = (back.pane ? this.root.querySelector<HTMLElement>(`[data-pane="${esc(back.pane)}"]`) : null) ?? this.root;
      const el =
        (back.field ? scope.querySelector<HTMLElement>(`[data-field="${esc(back.field)}"]`) : null) ??
        (back.id ? this.root.querySelector<HTMLElement>(`.rs-item[data-id="${esc(back.id)}"]`) : null) ??
        (back.label ? (this.bar ?? this.root).querySelector<HTMLElement>(`[aria-label="${esc(back.label)}"]`) : null) ??
        (moved ? this.root.querySelector<HTMLElement>(`.rs-tabs [data-tab="${this.tab}"]`) : null);
      // A tool of the bar now in „Další ▾“: the focus to „Další ▾“; „Další ▾“ no longer needed: to the tool
      // it held last, back in the bar (#520) – never lost on the page.
      const gone = !!el && (el.hidden || el.hasAttribute('data-overflow'));
      (gone ? (el === this.moreBtn ? this.overflow[0]?.el : this.moreBtn) : el)?.focus();
      // The caret where it was (Zpět in a note's text keeps the place).
      const ed = editorOf(el);
      if (back.sel && ed && back.sel[0] !== null) {
        const len = ed.value.length;
        ed.setSelectionRange(Math.min(back.sel[0], len), Math.min(back.sel[1] ?? back.sel[0], len));
      } else if (back.sel && (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) && back.sel[0] !== null) {
        const len = el.value.length;
        try {
          el.setSelectionRange(Math.min(back.sel[0], len), Math.min(back.sel[1] ?? back.sel[0], len));
        } catch {
          /* inputs without a selection */
        }
      }
    }
  }

  private renderList(list: HTMLElement) {
    const p = this.host.project();
    list.replaceChildren();
    if (this.tab === 'notes') {
      const notes = filterNotes(p, this.query, this.filter);
      const readme = readmeNote(p)?.id;
      for (const n of notes) {
        const b = btn('rs-item', '');
        b.dataset.id = n.id;
        b.setAttribute('role', 'listitem');
        b.title = `${noteName(n)} – Shift+klik nebo ${RESEARCH_KEYS.beside} otevře vedle`;
        if (n.id === this.selNote) b.setAttribute('aria-current', 'true');
        if (n.id === this.selNote2) b.classList.add('rs-beside');
        if (n.quote) b.append(h('span', 'rs-q', '❝'));
        b.append(h('span', 'rs-item-name', noteName(n)));
        const src = n.ref ? refById(p, n.ref) : undefined;
        const kind = `${n.id === readme ? 'README · ' : ''}${noteKindLabel(n)}`;
        b.append(h('span', `rs-item-sub rs-kind rs-kind-${n.tpl ? 'tpl' : noteKindOf(n)}`, src ? `${kind} · ${refName(src)}${n.page ? `, s. ${n.page}` : ''}` : kind));
        b.addEventListener('click', (e) => {
          if (e.shiftKey) return this.openBeside(n.id);
          this.show(n.id);
          this.render();
          this.root.querySelector<HTMLElement>(`.rs-item[data-id="${CSS.escape(n.id)}"]`)?.focus();
        });
        b.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          const ro = this.host.readOnly();
          const x = noteById(this.host.project(), n.id) ?? n; // as it is now
          const items: MenuItem[] = [
            // (The row as after a click – a field written in would hand its caret to the same field of this note, #763.)
            { label: 'Otevřít', action: () => (b.focus(), this.show(n.id), this.render()) },
            { label: 'Otevřít vedle', hint: RESEARCH_KEYS.beside, action: () => this.openBeside(n.id) },
          ];
          if (x.tpl) items.push({ label: 'Nová poznámka z této šablony', disabled: ro, action: () => this.addFrom({ title: x.title, text: x.text, kind: x.kind, fm: x.fm }) });
          else items.push({ label: 'Uložit jako šablonu', disabled: ro, action: () => this.saveTemplate(n.id) });
          showContextMenu(e.clientX, e.clientY, items, { opener: b });
        });
        list.append(b);
      }
      if (!notes.length && !this.query && this.filter !== 'all') list.append(h('p', 'muted small', this.filter === 'tpl' ? 'Projekt zatím nemá vlastní šablony. Uložte poznámku jako šablonu (Ze šablony ▾ → Uložit vybranou poznámku jako šablonu).' : 'Žádná poznámka tohoto druhu.'));
      if (!notes.length && this.query) list.append(h('p', 'muted small', 'Nic nenalezeno.'));
    } else {
      const refs = filterRefs(p, this.query);
      const cites = new Map<string, number>();
      const lost = new Map<string, number>();
      const blocks = new Map(p.blocks.map((b) => [b.id, b]));
      for (const c of researchOf(p).cites) {
        const b = blocks.get(c.blockId);
        // A citation whose text is no longer in the script: said in the list, not only in the source (G4).
        const m = b && anchorCite(b.text, c) ? cites : lost;
        m.set(c.ref, (m.get(c.ref) ?? 0) + 1);
      }
      const inText = textCiteCounts(p);
      for (const x of refs) {
        const b = btn('rs-item', '');
        b.dataset.id = x.id;
        b.setAttribute('role', 'listitem');
        if (x.id === this.selRef) b.setAttribute('aria-current', 'true');
        b.append(h('span', 'rs-item-name', refName(x)), h('span', 'rs-item-sub', `${refTypeLabel(x.type)}${cites.get(x.id) ? ` · ${cites.get(x.id)}× ve scénáři` : ''}${lost.get(x.id) ? ` · ${lost.get(x.id)}× bez ukotvení` : ''}${inText.get(x.id) ? ` · ${inText.get(x.id)}× v kartičkách a Bibli` : ''}`));
        b.addEventListener('click', () => {
          this.selRef = x.id;
          this.render();
          this.root.querySelector<HTMLElement>(`.rs-item[data-id="${CSS.escape(x.id)}"]`)?.focus();
        });
        list.append(b);
      }
      if (!refs.length && this.query) list.append(h('p', 'muted small', 'Nic nenalezeno.'));
    }
  }

  /** A labelled field (label around a single control). */
  private field(label: string, control: HTMLElement, wide = false): HTMLElement {
    const isControl = control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement || control instanceof HTMLSelectElement;
    const w = h(isControl ? 'label' : 'div', `rs-field${wide ? ' wide' : ''}`);
    w.append(h('span', 'rs-label', label), control);
    return w;
  }

  /** The fields know their place in the project (a conflict's record, #679). */
  private placed(wrap: HTMLElement, col: 'rnote' | 'rref', id: string): HTMLElement {
    for (const el of wrap.querySelectorAll<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>('input[data-field], textarea[data-field], select[data-field]')) fieldPlace(el, col, id, el.dataset.field!);
    return wrap;
  }

  private input(field: string, value: string, label: string, ro: boolean, max: number, on: (v: string) => void, now: () => string | undefined, area = false, after?: (was: string) => void): HTMLInputElement | HTMLTextAreaElement {
    const el = area ? h('textarea', 'bible-input') : h('input', 'bible-input');
    el.dataset.field = field;
    el.value = value;
    el.maxLength = max;
    el.disabled = ro;
    el.setAttribute('aria-label', label);
    if (area) (el as HTMLTextAreaElement).rows = field === 'text' ? 8 : 3;
    el.addEventListener('input', () => on(stripInvisible(el.value)));
    followProject(el, now, after);
    return el;
  }

  private noteDetail(n: ResearchNote, ro: boolean, pane: 'left' | 'right'): HTMLElement {
    const p = this.host.project();
    const id = n.id;
    const wrap = h('article', 'rs-detail');
    wrap.dataset.note = id;
    wrap.dataset.pane = pane;
    this.keepGoneTexts(wrap, 'rnote', n);
    const set = (patch: Partial<ResearchNote>, group?: string, join = false) => {
      if (!noteById(this.host.project(), id)) return void this.gone('Poznámku');
      this.edit((q) => updateNote(q, id, patch), group, join);
    };

    const noteNow = () => noteById(this.host.project(), id);
    // The title typed in one visit of the field is one step (with the links rewritten after it).
    const title = this.input('title', n.title, 'Název poznámky', ro, 200, (v) => {
      set({ title: v }, `title:${id}`, true);
      const item = this.root.querySelector(`.rs-item[data-id="${CSS.escape(id)}"] .rs-item-name`);
      const now = noteById(this.host.project(), id);
      if (item && now) item.textContent = noteName(now);
    }, () => noteNow()?.title, false, (was) => {
      // A collaborator's rename while the focus stands here: not this one's (its links are theirs to follow).
      if (this.renaming?.id === id && this.renaming.from === was) this.renaming.from = title.value;
    });
    title.classList.add('rs-title');
    (title as HTMLInputElement).placeholder = 'Název poznámky';
    // The note's language (#535, as its text): the device's spelling check only in its own language.
    setSpellcheck(title, systemSpellcheck(scriptLang(p)));
    // A renamed note: `[[old name]]` in other notes follows the new name – in the same step of Zpět (D-176).
    title.addEventListener('focus', () => {
      if (this.renaming?.id !== id) this.renaming = { id, from: noteById(this.host.project(), id)?.title ?? n.title };
    });
    title.addEventListener('change', () => this.finishRename());
    wrap.append(this.field('Název', title, true));
    // Kind, README, template (D-176)
    const meta = h('div', 'rs-row rs-meta');
    const kind = h('select', 'bible-input');
    kind.dataset.field = 'kind';
    kind.setAttribute('aria-label', 'Druh poznámky');
    for (const k of NOTE_KINDS) kind.append(opt(k.label, k.id));
    kind.value = noteKindOf(n);
    kind.disabled = ro;
    kind.addEventListener('change', () => {
      set({ kind: isNoteKind(kind.value) ? (kind.value as NoteKind) : undefined });
      // The note stays in the list (the filter shows its new kind).
      if (!n.tpl && this.filter !== 'all' && this.filter !== 'tpl') this.filter = noteKindOf({ kind: isNoteKind(kind.value) ? (kind.value as NoteKind) : undefined });
      this.render();
    });
    followProject(kind, () => {
      const x = noteNow();
      return x && noteKindOf(x);
    });
    meta.append(this.field('Druh', kind));
    if (n.tpl) {
      const use = btn('btn small-btn rs-use-tpl', 'Nová poznámka z této šablony');
      use.disabled = ro;
      use.addEventListener('click', () => {
        const x = noteNow() ?? n;
        this.addFrom({ title: x.title, text: x.text, kind: x.kind, fm: x.fm });
      });
      const tip = h('div', 'rs-tpl-note');
      tip.append(h('span', 'muted small', 'Šablona projektu – vidí ji všichni, kdo na projektu pracují. '), use);
      meta.append(tip);
    } else {
      const lab = h('label', 'rs-readme');
      const cb = h('input');
      cb.type = 'checkbox';
      cb.dataset.field = 'readme';
      // Two READMEs (set at once on two devices): the one that counts is checked – the first in the list.
      cb.checked = readmeNote(p)?.id === id;
      cb.disabled = ro;
      cb.addEventListener('change', () => this.setReadmeOf(id, cb.checked));
      lab.title = 'README se otevře každému, kdo projekt otevře, když je nové nebo se od posledního čtení změnilo';
      lab.append(cb, ' README projektu');
      meta.append(lab);
    }
    wrap.append(meta);
    const links2 = h('div', 'rs-textlinks');
    const tools = h('div', 'rs-fmt');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', 'Formát textu poznámky');
    const text: NoteEditor = new NoteEditor(
      { text: n.text, spans: n.fm ?? [] },
      {
        image: (hh) => this.imageOf(hh),
        change: (d, step) => {
          this.typedText = true;
          if (!noteById(this.host.project(), id)) return void this.gone('Poznámku');
          // A step of its own (Enter, a format, a picture, a paste) never joins the typing around it.
          if (step) this.history.seal();
          const was = noteById(this.host.project(), id)?.text;
          this.edit((q) => updateNote(q, id, { text: d.text, fm: d.spans.length ? d.spans : undefined }), `text:${id}`);
          wrote({ col: 'rnote', item: id, field: 'text' }, noteById(this.host.project(), id)?.text, was);
          if (step) this.history.seal();
          this.paintTextLinks(links2, id);
          this.caret = { id, pos: text.selectionStart };
          this.updateSuggest(text, id);
          this.paintFormat(tools, text);
        },
        images: (files, pos) => void this.addImages(text, id, files.map((f) => ({ name: f.name || 'obrázek', size: f.size, read: async () => f })), pos),
        clash: (kept, other) => clashed({ place: { col: 'rnote', item: id, field: 'text' }, kept, other }),
        say: (t) => this.host.say(t),
        readOnly: () => ro,
        max: RNOTE_TEXT_MAX,
        lang: () => scriptLang(this.host.project()),
      },
    );
    text.el.dataset.field = 'text';
    text.el.setAttribute('aria-label', 'Text poznámky');
    text.el.dataset.placeholder = 'Rešerše, fakta, nápady… [[ odkáže na jinou poznámku, # nadpis, - seznam, - [ ] úkol';
    text.el.title = `[[ = odkaz na poznámku nebo postavu · ${RESEARCH_KEYS.follow} nebo Ctrl+klik = následovat odkaz · ${RESEARCH_KEYS.beside} = otevřít odkaz vedle · obrázek vložíte přetažením nebo ze schránky`;
    text.el.addEventListener('focus', () => {
      this.lastEd = { ed: text, id };
      this.typedText = false;
      setTimeout(() => this.visible && text.el === document.activeElement && this.syncTexts(), 0);
    });
    text.el.addEventListener('blur', () => this.typedText && this.host.lost?.('rnote', n, 'text', text.value));
    if (!ro) this.paintTools(tools, text, id);
    this.wireText(text, id);
    const textField = h('div', 'rs-field wide rs-text-field');
    textField.append(h('span', 'rs-label', 'Text'), ...(ro ? [] : [tools]), text.el);
    // The text with its toolbar (and the names offered in it) and its links below are one: drawn again only together.
    textField.dataset.key = 'text';
    textField.dataset.together = '';
    keepWith(textField, links2);
    wrap.append(textField);
    this.paintTextLinks(links2, id);
    wrap.append(this.field('Odkazy v textu', links2, true));

    // Source + quotation
    const srcBox = h('fieldset', 'rs-source');
    srcBox.append(h('legend', '', 'Citát ze zdroje'));
    const sel = h('select', 'bible-input');
    sel.dataset.field = 'ref';
    sel.setAttribute('aria-label', 'Zdroj citátu');
    sel.append(opt('— bez zdroje —', ''));
    for (const x of researchOf(p).refs) sel.append(opt(refName(x), x.id));
    if (n.ref && !refById(p, n.ref)) sel.append(opt('Smazaný zdroj', n.ref));
    sel.value = n.ref ?? '';
    sel.disabled = ro;
    sel.addEventListener('change', () => {
      set({ ref: sel.value || undefined });
      this.render();
    });
    // An empty field of a note that is there is an empty text; a note that is gone is none.
    const textNow = (k: 'ref' | 'page' | 'quote') => () => {
      const x = noteNow();
      return x && (x[k] ?? '');
    };
    followProject(sel, textNow('ref'));
    const page = this.input('page', n.page ?? '', 'Strana ve zdroji', ro, LOCATOR_MAX, (v) => set({ page: v || undefined }, `page:${id}`), textNow('page'));
    (page as HTMLInputElement).placeholder = 'např. 12';
    const quote = this.input('quote', n.quote ?? '', 'Citát', ro, RNOTE_QUOTE_MAX, (v) => set({ quote: v || undefined }, `quote:${id}`), textNow('quote'), true);
    (quote as HTMLTextAreaElement).placeholder = 'Doslovný citát ze zdroje';
    setSpellcheck(quote, systemSpellcheck(scriptLang(p)));
    const row = h('div', 'rs-row');
    row.append(this.field('Zdroj', sel, true), this.field('Strana', page));
    srcBox.append(row, this.field('Citát', quote, true));
    const ref = n.ref ? refById(p, n.ref) : undefined;
    if (ref) {
      const cite = h('p', 'rs-preview');
      cite.append(h('span', 'muted small', 'Citace: '), document.createTextNode(citeOf(p, ref, n.page)));
      const open = btn('btn small-btn', 'Otevřít zdroj');
      open.dataset.key = `ref-${ref.id}`;
      open.addEventListener('click', () => this.focusRef(ref.id));
      cite.append(' ', open);
      srcBox.append(cite);
    }
    wrap.append(srcBox);

    // Links
    const links = h('div', 'rs-links');
    const scenes = this.host.scenes();
    const chips = h('div', 'rs-chips');
    for (const l of n.links) {
      const label = linkLabel(p, l, scenes);
      // A deleted scene / entry / note: hidden, the link kept (a collaborator may bring it back – D-149).
      if (label === null) continue;
      const chip = h('span', `rs-chip rs-chip-${l.k}`);
      const go = btn('rs-chip-go', `${l.k === 'ent' ? '◉ ' : l.k === 'scene' ? '▤ ' : '✎ '}${label}`, `Otevřít: ${label}`);
      go.dataset.key = `go-${l.k}-${l.id}`;
      go.addEventListener('click', () => this.follow(l));
      chip.append(go);
      if (!ro) {
        const x = btn('rs-chip-x', '×', `Zrušit propojení s „${label}“`);
        x.dataset.key = `x-${l.k}-${l.id}`;
        x.addEventListener('click', () => {
          this.edit((q) => removeLink(q, id, l));
          this.render();
          this.root.querySelector<HTMLElement>('[data-field="link"]')?.focus();
        });
        chip.append(x);
      }
      chips.append(chip);
    }
    if (!chips.childElementCount) chips.append(h('span', 'muted small', 'Zatím s ničím nepropojeno.'));
    links.append(chips);
    if (!ro) {
      const add = h('select', 'bible-input rs-link-add');
      add.dataset.field = 'link';
      add.setAttribute('aria-label', 'Propojit s postavou, místem, scénou nebo poznámkou');
      add.append(opt('Propojit s…', ''));
      const has = new Set(n.links.map((l) => `${l.k}:${l.id}`));
      const group = (label: string, items: { k: ResearchLink['k']; id: string; text: string }[]) => {
        const g = document.createElement('optgroup');
        g.label = label;
        for (const it of items) if (!has.has(`${it.k}:${it.id}`)) g.append(opt(it.text, `${it.k}:${it.id}`));
        if (g.childElementCount) add.append(g);
      };
      const ents = p.bible.entities;
      group('Postavy', ents.filter((e) => e.kind === 'character').map((e) => ({ k: 'ent' as const, id: e.id, text: e.name || 'Bez jména' })));
      group('Místa', ents.filter((e) => e.kind === 'location').map((e) => ({ k: 'ent' as const, id: e.id, text: e.name || 'Bez jména' })));
      group('Rekvizity', ents.filter((e) => e.kind === 'prop').map((e) => ({ k: 'ent' as const, id: e.id, text: e.name || 'Bez jména' })));
      group('Scény', scenes.map((s) => ({ k: 'scene' as const, id: s.id, text: `${s.label}. ${s.heading || 'bez záhlaví'}` })));
      group('Poznámky', researchOf(p).notes.filter((x) => x.id !== id && !x.tpl).map((x) => ({ k: 'note' as const, id: x.id, text: noteName(x) })));
      add.addEventListener('change', () => {
        const v = add.value;
        if (!v) return;
        const i = v.indexOf(':');
        const link = { k: v.slice(0, i) as ResearchLink['k'], id: v.slice(i + 1) };
        this.edit((q) => addLink(q, id, link));
        this.render();
        this.root.querySelector<HTMLElement>('[data-field="link"]')?.focus();
      });
      links.append(add);
    }
    wrap.append(this.field('Propojení', links, true));

    const bl = n.tpl ? [] : backlinks(p, 'note', id);
    if (bl.length) {
      const box = h('div', 'rs-backlinks');
      for (const x of bl) {
        const b = btn('btn small-btn', noteName(x), `Otevřít „${noteName(x)}“ (Shift+klik nebo ${RESEARCH_KEYS.beside} = vedle)`);
        b.dataset.beside = x.id;
        b.addEventListener('click', (e) => (e.shiftKey ? this.openBeside(x.id) : this.focusNote(x.id)));
        box.append(b);
      }
      wrap.append(this.field(`Odkazují sem (${bl.length})`, box, true));
    }

    if (!ro) {
      const acts = h('div', 'rs-acts');
      const up = btn('btn', '↑', `Posunout poznámku výš (${RESEARCH_KEYS.up})`);
      up.addEventListener('click', () => this.moveSelected(-1));
      const down = btn('btn', '↓', `Posunout poznámku níž (${RESEARCH_KEYS.down})`);
      down.addEventListener('click', () => this.moveSelected(1));
      const del = btn('btn danger', 'Smazat poznámku', `Smazat poznámku (${RESEARCH_KEYS.del})`);
      del.addEventListener('click', () => void (pane === 'right' ? this.deleteBeside(id) : this.deleteSelected()));
      if (pane === 'right') up.hidden = down.hidden = true;
      acts.append(up, down);
      if (!n.tpl) {
        const tpl = btn('btn rs-save-tpl', 'Uložit jako šablonu', 'Uložit poznámku jako šablonu projektu (název, text a druh)');
        tpl.addEventListener('click', () => this.saveTemplate(id));
        acts.append(tpl);
      }
      acts.append(h('span', 'spacer'), del);
      wrap.append(acts);
    }
    return wrap;
  }

  /** A title being changed: its name before (the links follow when the field is left or redrawn). */
  private renaming: { id: string; from: string } | null = null;

  /** A renamed note: `[[old name]]` in other notes follows the new name – in the title's step of Zpět (D-176). */
  private finishRename() {
    const r = this.renaming;
    this.renaming = null;
    const now = r ? noteById(this.host.project(), r.id) : undefined;
    if (!r || !now || now.tpl || now.title === r.from) return;
    const p = this.host.project();
    if (this.shared()) {
      // A shared project (D-176): other notes are never rewritten – the note keeps its former title.
      const old = fold(r.from.trim());
      const linking = researchOf(p).notes.filter((x) => x.id !== r.id && textLinks(x.text).some((l) => fold(l.name.trim()) === old)).length;
      this.edit((q) => rememberName(q, r.id, r.from), `title:${r.id}`, true);
      if (linking) this.host.say(`Odkazy [[${iso(r.from.trim())}]] vedou dál na tuto poznámku (ve sdíleném projektu se texty ostatních poznámek při přejmenování nemění).`);
      return;
    }
    let changed: string[] = [];
    this.edit((q) => (changed = renameLinks(q, r.id, r.from, now.title)), `title:${r.id}`, true);
    if (changed.length) this.host.say(`Odkazy na poznámku přepsány v ${changed.length === 1 ? '1 poznámce' : `${changed.length} poznámkách`} (vrátíte je jedním Zpět).`);
  }

  /** Typing into an item a collaborator deleted meanwhile: said once, never silently; kept as a conflict when the field is left (#571). */
  private keepGoneTexts(wrap: HTMLElement, col: 'rnote' | 'rref', was: { id: string }) {
    wrap.addEventListener('change', (e) => {
      const el = e.target;
      if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.dataset.field) this.host.lost?.(col, was, el.dataset.field, el.value);
    });
  }
  private goneSaid = '';
  private gone(what: 'Poznámku' | 'Zdroj') {
    const key = `${what}:${what === 'Zdroj' ? this.selRef : this.selNote}`;
    if (this.goneSaid === key) return;
    this.goneSaid = key;
    this.host.say(`${what} mezitím smazal kolega – až pole opustíte, najdete svůj text v seznamu Konflikty sloučení.`);
  }

  /** The `[[…]]` links of a note's text as chips: a link follows (Shift+klik beside), a missing name offers a new note. */
  private paintTextLinks(box: HTMLElement, id: string) {
    const p = this.host.project();
    const n = noteById(p, id);
    box.replaceChildren();
    if (!n) return;
    const resolve = linkResolver(p);
    const seen = new Set<string>();
    for (const l of textLinks(n.text)) {
      if (seen.size >= 50) {
        box.append(h('span', 'muted small', '… a další odkazy'));
        break;
      }
      const key = l.name.trim();
      const low = fold(key);
      if (seen.has(low)) continue;
      seen.add(low);
      const t = resolve(key);
      if (t) {
        // Led by a former title (a shared project's rename): where it leads is said.
        const target = t.k === 'note' ? noteById(p, t.id) : undefined;
        const via = target && fold(target.title.trim()) !== low ? noteName(target) : '';
        const b = btn(`rs-chip-go rs-textlink rs-chip-${t.k}`, `${t.k === 'ent' ? '◉ ' : '✎ '}${key}${via ? ` → ${via}` : ''}`, `Otevřít: ${via ? `„${via}“ (dřívější název „${key}“)` : key}${t.k === 'note' ? ' (Shift+klik = vedle)' : ''}`);
        if (t.k === 'note') b.dataset.beside = t.id;
        b.addEventListener('click', (e) => (e.shiftKey && t.k === 'note' ? this.openBeside(t.id) : this.follow(t)));
        box.append(b);
      } else {
        const ro = this.host.readOnly();
        const b = btn('rs-chip-go rs-textlink rs-missing', `＋ ${key}`, ro ? `Poznámka „${key}“ neexistuje` : `Poznámka „${key}“ neexistuje – vytvořit`);
        b.disabled = ro;
        b.addEventListener('click', () => this.createNamed(key));
        box.append(b);
      }
    }
    if (!box.childElementCount) box.append(h('span', 'muted small', 'Napište [[ a vyberte poznámku – odkaz se objeví tady.'));
  }

  /** A picture of a note: the project's or this window's copy (Zpět may bring back one no longer saved). */
  private imageOf(h: string): string | undefined {
    return this.host.images?.()?.[h] ?? rememberedImage(h);
  }

  /**
   * Pictures put into a note (#352 part B, Q4 a): each downscaled under MAX_IMAGE_BYTES (D-106), at most
   * NOTE_IMAGES_MAX different ones in a note and MAX_SCRIPT_IMAGE_BYTES of pictures in all notes together;
   * kept in the project's pictures, a line of the text shows each – one step of Zpět.
   */
  private async addImages(ed: NoteEditor, id: string, files: readonly PickedFile<Blob>[], pos: number, text = ed.value, here = this.holds(), loads = this.loads) {
    if (!files.length || !here()) return;
    const { out, refused } = await collectImages(files, (b, name) => downscale(b, NOTE_IMAGE_PX, name));
    if (refused.length) this.host.say(refused.join('\n'));
    if (!out.length || !here() || !noteById(this.host.project(), id)) return;
    // The workspace drawn again while the pictures were read (a collaborator's change): the note's editor now.
    if (!ed.el.isConnected) {
      // (Loaded again meanwhile: that closed the note, not the user.)
      if (loads !== this.loads && !this.editorFor(id)) this.focusNote(id);
      const now = this.editorFor(id);
      if (!now) return void this.host.say('Poznámka se mezitím zavřela – obrázek se nevložil.');
      ed = now;
    }
    const have = new Set(noteImages(ed.value));
    const fresh: string[] = [];
    const add: Record<string, string> = {};
    for (const d of out) {
      const h = imageAddress(d);
      if (!add[h]) fresh.push(h);
      add[h] = d;
    }
    const count = new Set([...have, ...fresh]).size;
    if (count > NOTE_IMAGES_MAX) return void this.host.say(`Do jedné poznámky jde vložit nejvýš ${NOTE_IMAGES_MAX} různých obrázků.`);
    // All the project's pictures together – the script's and the notes' (each once): one limit of the pictures
    // a shared document carries (D-084).
    const p = this.host.project();
    const all = new Set([...usedAddresses([...p.blocks, ...(p.stash?.paras ?? [])]), ...notePictures(researchOf(p).notes).map((x) => x.img.src)]);
    let bytes = 0;
    for (const h of all) bytes += dataUrlBytes(this.imageOf(h) ?? '');
    for (const h of fresh) if (!all.has(h)) bytes += dataUrlBytes(add[h]);
    if (bytes > MAX_SCRIPT_IMAGE_BYTES) return void this.host.say(`Obrázky projektu (ve scénáři i v poznámkách) smějí mít dohromady nejvýš ${Math.round(MAX_SCRIPT_IMAGE_BYTES / (1024 * 1024))} MB.`);
    for (const [h, d] of Object.entries(add)) rememberImage(h, d);
    this.host.addImages?.(add);
    ed.focus();
    ed.applyDoc(insertImages({ text: ed.value, spans: ed.spans }, movedCaret(text, ed.value, Math.min(pos, text.length)), fresh));
  }

  /** The toolbar of a note's text: format, lines, a picture – each with its key in the tooltip. */
  private paintTools(bar: HTMLElement, ed: NoteEditor, id: string) {
    for (const x of NOTE_COMMANDS) {
      const b = btn(`rs-fmt-btn rs-fmt-${x.c}`, x.glyph, `${x.label} (${NOTE_KEYS[x.c]})`);
      b.dataset.cmd = x.c;
      b.setAttribute('aria-pressed', 'false');
      // The selection stays in the text.
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        ed.command(x.c);
        this.paintFormat(bar, ed);
      });
      bar.append(b);
    }
    const img = btn('rs-fmt-btn rs-fmt-img', '🖼', 'Vložit obrázek (nebo ho přetáhněte či vložte ze schránky)');
    img.addEventListener('mousedown', (e) => e.preventDefault());
    img.addEventListener('click', () => {
      const [at, was] = [ed.selectionStart, ed.value];
      const [here, loads] = [this.holds(), this.loads];
      void pickFiles(true).then((files) => files && this.addImages(ed, id, files, at, was, here, loads));
    });
    bar.append(img);
    const sync = () => this.paintFormat(bar, ed);
    for (const ev of ['keyup', 'mouseup', 'focus', 'rs-format']) ed.el.addEventListener(ev, sync);
  }

  /** The toolbar's buttons pressed by the caret's line and format. */
  private paintFormat(bar: HTMLElement, ed: NoteEditor) {
    const kind = ed.kindHere();
    for (const b of Array.from(bar.querySelectorAll<HTMLElement>('[data-cmd]'))) {
      const c = b.dataset.cmd as NoteCommand;
      const on = c === 'bold' || c === 'italic' || c === 'underline' ? ed.hasMark(c) : c === 'todo' ? kind === 'todo' || kind === 'done' : kind === c;
      b.setAttribute('aria-pressed', String(on));
    }
  }

  /** A note's text: the `[[` suggestion, Ctrl/⌘+click on a link, the caret remembered (D-176). */
  private wireText(ta: NoteEditor, id: string) {
    const remember = () => (this.caret = { id, pos: ta.selectionStart });
    const el = ta.el;
    el.addEventListener('keyup', (e) => {
      remember();
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End') this.updateSuggest(ta, id);
    });
    el.addEventListener('click', (e) => {
      remember();
      if (!(e.ctrlKey || e.metaKey)) return this.updateSuggest(ta, id);
      const l = linkAt(ta.value, ta.selectionStart);
      if (!l) return;
      e.preventDefault();
      this.followName(l.name, e.shiftKey);
    });
    el.addEventListener('blur', () =>
      setTimeout(() => {
        if (this.sugg?.ta === ta) this.closeSuggest();
      }, 0),
    );
    el.addEventListener('keydown', (e) => {
      const sg = this.sugg;
      if (!sg || sg.ta !== ta || e.isComposing) return;
      const move = (d: number) => {
        sg.index = (sg.index + d + sg.items.length) % sg.items.length;
        this.paintSuggest();
      };
      if (e.key === 'ArrowDown' && !e.altKey) move(1);
      else if (e.key === 'ArrowUp' && !e.altKey) move(-1);
      else if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) this.chooseSuggest(sg.index);
      else if (e.key === 'Escape') this.closeSuggest();
      else return;
      e.preventDefault();
      e.stopPropagation();
    });
  }

  private updateSuggest(ta: NoteEditor, id: string) {
    if (this.host.readOnly()) return this.closeSuggest();
    const o = ta.selectionStart === ta.selectionEnd ? openLink(ta.value, ta.selectionStart) : null;
    if (!o) return this.closeSuggest();
    const p = this.host.project();
    // A name that does not exist yet: its link is written all the same (following it then creates the note).
    const typed = o.query.trim().replace(/\s+/g, ' ');
    const isNew = !!typed && !linkResolver(p)(typed);
    const items = suggest(p, o.query, id, (n) => noteKindLabel(n), (k) => ENT_LABEL[k] ?? 'Bible', isNew ? 7 : 8);
    if (isNew) items.push({ k: 'note', id: '', name: typed, sub: 'nová poznámka' });
    if (!items.length) return this.closeSuggest();
    let box = this.sugg?.ta === ta ? this.sugg.box : null;
    if (!box) {
      this.closeSuggest();
      box = h('div', 'rs-suggest');
      box.setAttribute('role', 'listbox');
      box.id = `rs-suggest-${id}`;
      box.setAttribute('aria-label', 'Odkaz na poznámku – šipky vybírají, Enter vloží, Esc zavře');
      ta.el.parentElement?.append(box);
      ta.el.setAttribute('aria-controls', box.id);
      ta.el.setAttribute('aria-expanded', 'true');
      ta.el.setAttribute('aria-autocomplete', 'list');
    }
    const keep = this.sugg?.ta === ta ? this.sugg.items[this.sugg.index]?.name : undefined;
    const index = Math.max(0, keep ? items.findIndex((x) => x.name === keep) : 0);
    this.sugg = { box, items, index, ta, id };
    this.paintSuggest();
  }

  private paintSuggest() {
    const sg = this.sugg;
    if (!sg) return;
    sg.box.replaceChildren();
    sg.items.forEach((it, i) => {
      const o = h('div', 'rs-suggest-item');
      o.id = `${sg.box.id}-${i}`;
      o.setAttribute('role', 'option');
      o.setAttribute('aria-selected', String(i === sg.index));
      o.append(h('span', 'rs-suggest-name', it.name), h('span', 'rs-suggest-sub', it.sub));
      // mousedown: before the text field loses the focus.
      o.addEventListener('mousedown', (e) => {
        e.preventDefault();
        this.chooseSuggest(i);
      });
      sg.box.append(o);
    });
    sg.ta.el.setAttribute('aria-activedescendant', `${sg.box.id}-${sg.index}`);
    sg.box.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Writes the chosen `[[Název]]` into the text – a step of the workspace's history (with the typing). */
  private chooseSuggest(i: number) {
    const sg = this.sugg;
    const it = sg?.items[i];
    if (!sg || !it) return;
    const ta = sg.ta;
    const caret = ta.selectionStart;
    const o = openLink(ta.value, caret);
    this.closeSuggest();
    if (!o) return;
    const r = insertLink(ta.value, o, caret, it.name);
    if (r.text.length > RNOTE_TEXT_MAX) return void this.host.say('Text poznámky je u konce délky – odkaz se už nevejde.');
    // The link is its own step of Zpět (typing before and after it are others); only the changed piece is
    // replaced, so the formatting around it stays where it is.
    const old = ta.value;
    let a = 0;
    while (a < old.length && a < r.text.length && old[a] === r.text[a]) a++;
    let b = 0;
    while (b < old.length - a && b < r.text.length - a && old[old.length - 1 - b] === r.text[r.text.length - 1 - b]) b++;
    ta.replaceRange(a, old.length - b, r.text.slice(a, r.text.length - b), r.caret, true);
  }

  private closeSuggest() {
    const sg = this.sugg;
    if (!sg) return;
    this.sugg = null;
    sg.box.remove();
    sg.ta.el.removeAttribute('aria-activedescendant');
    sg.ta.el.removeAttribute('aria-controls');
    sg.ta.el.setAttribute('aria-expanded', 'false');
  }

  private follow(l: ResearchLink) {
    if (l.k === 'note') this.focusNote(l.id);
    else if (l.k === 'scene') this.host.openScene(l.id);
    else this.host.openEntity(l.id);
  }

  private refDetail(x: Reference, ro: boolean): HTMLElement {
    const p = this.host.project();
    const id = x.id;
    const style = citeStyleOf(p);
    const wrap = h('article', 'rs-detail');
    wrap.dataset.ref = id;
    this.keepGoneTexts(wrap, 'rref', x);
    const set = (patch: Partial<Omit<Reference, 'id'>>, group?: string) => {
      if (!refById(this.host.project(), id)) return void this.gone('Zdroj');
      this.edit((q) => updateRef(q, id, patch), group);
      this.paintPreview(wrap, id);
    };

    const type = h('select', 'bible-input');
    type.dataset.field = 'type';
    type.setAttribute('aria-label', 'Druh zdroje');
    for (const t of REF_TYPES) type.append(opt(t.label, t.id));
    if (!REF_TYPES.some((t) => t.id === x.type)) type.append(opt('Jiný', x.type));
    type.value = x.type;
    type.disabled = ro;
    type.addEventListener('change', () => set({ type: type.value }));
    const refNow = () => refById(this.host.project(), id);
    followProject(type, () => refNow()?.type);
    const title = this.input('title', x.title, 'Název zdroje', ro, 1000, (v) => {
      set({ title: v }, `title:${id}`);
      const item = this.root.querySelector(`.rs-item[data-id="${CSS.escape(id)}"] .rs-item-name`);
      const now = refById(this.host.project(), id);
      if (item && now) item.textContent = refName(now);
    }, () => refNow()?.title);
    title.classList.add('rs-title');
    const row = h('div', 'rs-row');
    row.append(this.field('Druh', type), this.field('Název', title, true));
    wrap.append(row);

    const namesNow = (k: 'authors' | 'editors') => () => {
      const r = refNow();
      return r && namesToText(r[k]);
    };
    const authors = this.input('authors', namesToText(x.authors), 'Autoři – jeden na řádek: Příjmení, Jméno (instituce bez čárky)', ro, 20000, (v) => set({ authors: textToNames(v) }, `authors:${id}`), namesNow('authors'), true);
    (authors as HTMLTextAreaElement).placeholder = 'Novák, Jan\nNárodní filmový archiv';
    const editors = this.input('editors', namesToText(x.editors), 'Editoři – jeden na řádek: Příjmení, Jméno', ro, 20000, (v) => set({ editors: textToNames(v) }, `editors:${id}`), namesNow('editors'), true);
    const names = h('div', 'rs-row');
    names.append(this.field('Autoři (Příjmení, Jméno – jeden na řádek)', authors, true), this.field('Editoři', editors, true));
    wrap.append(names);

    const grid = h('div', 'rs-grid');
    for (const fdef of REF_FIELDS) {
      const el = this.input(fdef.key, String(x[fdef.key] ?? ''), fdef.label, ro, fdef.key === 'container' ? 1000 : 500, (v) => set({ [fdef.key]: v || undefined }, `${fdef.key}:${id}`), () => {
        const r = refNow();
        return r && String(r[fdef.key] ?? '');
      });
      if (fdef.hint) el.title = fdef.hint;
      grid.append(this.field(fdef.label, el, fdef.wide));
    }
    wrap.append(grid);

    const prev = h('div', 'rs-preview-box');
    // (A live part only once it is in the page: drawn again it isn't read again – #696.)
    setTimeout(() => prev.setAttribute('aria-live', 'polite'), 500);
    wrap.append(this.field(`Náhled (${CITE_STYLES.find((s) => s.id === style)?.label})`, prev, true));
    this.paintPreview(wrap, id, prev);

    // Where it is used
    const use = refUsage(p, id);
    const blocks = new Map(p.blocks.map((b) => [b.id, b]));
    const scenes = this.host.scenes();
    const order = new Map(p.blocks.map((b, i) => [b.id, i]));
    const cl = h('div', 'rs-uses');
    for (const c of [...use.cites].sort((a, b) => (order.get(a.blockId) ?? 1e9) - (order.get(b.blockId) ?? 1e9))) {
      const b = blocks.get(c.blockId);
      const at = b ? anchorCite(b.text, c) : null;
      const i = order.get(c.blockId);
      let scene = '';
      if (i !== undefined) for (const s of scenes) if (s.start <= i) scene = `Sc. ${s.label}`;
      const label = at && b ? `${scene ? `${scene}: ` : ''}„${clipText(b.text.slice(at.start, at.end), 80)}“${c.locator ? ` (${c.locator})` : ''}` : `Bez ukotvení – citovaný text „${clipText(c.quote, 60)}“ ve scénáři už není`;
      const go = btn('btn small-btn rs-use', label);
      go.disabled = !at;
      if (at) go.addEventListener('click', () => this.host.openCite(c));
      cl.append(go);
    }
    if (!use.cites.length) cl.append(h('span', 'muted small', 'Ve scénáři zatím citovaný není. Označte text ve scénáři a zvolte Vložit citaci (Ctrl+Shift+K).'));
    wrap.append(this.field(`Citace ve scénáři (${use.cites.length})`, cl, true));
    // Citations in the text of cards and Bible entries (#286, D-194).
    const tu = textCiteUsage(p, id);
    if (tu.count) {
      const tl = h('div', 'rs-uses');
      for (const bid of tu.beats) {
        const beat = p.beatBoard.beats.find((x) => x.id === bid);
        const b = btn('btn small-btn rs-use', `Kartička: ${iso(beat?.title.trim() || 'Bez názvu')}`);
        b.dataset.key = `beat-${bid}`;
        b.disabled = !this.host.openBeat;
        b.addEventListener('click', () => this.host.openBeat?.(bid));
        tl.append(b);
      }
      for (const eid of tu.entities) {
        const e = p.bible.entities.find((x) => x.id === eid);
        const b = btn('btn small-btn rs-use', `Bible: ${iso(e?.name.trim() || 'Bez názvu')}`);
        b.dataset.key = `ent-${eid}`;
        b.addEventListener('click', () => this.host.openEntity(eid));
        tl.append(b);
      }
      wrap.append(this.field(`Citace v kartičkách a Bibli (${tu.count})`, tl, true));
    }
    if (use.notes.length) {
      const nl = h('div', 'rs-uses');
      for (const n of use.notes) {
        const b = btn('btn small-btn', noteName(n));
        b.dataset.key = `note-${n.id}`;
        b.addEventListener('click', () => this.focusNote(n.id));
        nl.append(b);
      }
      wrap.append(this.field(`Citáty a poznámky (${use.notes.length})`, nl, true));
    }

    if (!ro) {
      const acts = h('div', 'rs-acts');
      const del = btn('btn danger', 'Smazat zdroj', `Smazat zdroj (${RESEARCH_KEYS.del})`);
      del.addEventListener('click', () => void this.deleteSelected());
      acts.append(h('span', 'spacer'), del);
      wrap.append(acts);
    }
    return wrap;
  }

  private paintPreview(wrap: HTMLElement, id: string, box = wrap.querySelector<HTMLElement>('.rs-preview-box')) {
    const p = this.host.project();
    const x = refById(p, id);
    if (!box || !x) return;
    const style = citeStyleOf(p);
    const entry = h('p', 'rs-bib');
    entry.append(...runsToNodes(entryOf(p, x)));
    const intext = h('p', 'muted small', `V textu: ${citeOf(p, x)}`);
    box.replaceChildren(entry, intext);
  }
}

/** Reads a reference manager's export the user picks (desktop: the system dialog; web: a file input). */
async function pickTextFile(): Promise<{ name: string; content: string } | null> {
  const tooBig = (name: string) => new Error(`Soubor „${name}“ je větší než 10 MB – takový export zdrojů se nenačte. Exportujte ze Zotera jen potřebnou kolekci.`);
  const filters = [{ name: 'Zdroje (CSL-JSON, BibTeX, RIS, Markdown)', extensions: ['json', 'bib', 'ris', 'md', 'txt'] }];
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    const path = await open({ multiple: false, directory: false, filters });
    if (!path || typeof path !== 'string') return null;
    if ((await fileSize(path)) > IMPORT_MAX_BYTES) throw tooBig(baseName(path));
    return { name: baseName(path), content: await readTextFile(path) };
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.bib,.ris,.md,.txt,application/json,text/plain';
    input.addEventListener('change', async () => {
      const f = input.files?.[0];
      try {
        if (f && f.size > IMPORT_MAX_BYTES) throw tooBig(f.name);
        resolve(f ? { name: f.name, content: await f.text() } : null);
      } catch (e) {
        reject(e);
      }
    });
    input.click();
  });
}
