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
 */
import { CITE_STYLES, LOCATOR_MAX, REF_TYPES, RNOTE_QUOTE_MAX, RNOTE_TEXT_MAX, type Citation, type CiteStyle, type Project, type RefName, type Reference, type ResearchLink, type ResearchNote } from './types';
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
} from './research';
import { formatBibliography, formatInText, plain, type Run } from './citations';
import { applyImport, detectFormat, findDuplicate, IMPORT_MAX_BYTES, importSummaryText, parseImport, toCslJson, type DuplicateMode } from './refimport';
import { researchDocs, bibliographyText } from './researchreport';
import { textCiteCounts, textCiteUsage } from './textrefs';
import { printPages } from './printpages';
import { ask, baseName, fileSize, isTauri, notify, saveTextFile } from './fileio';
import { chooseAction } from './promptdialog';
import { withoutMarkers } from './conflicts';
import { showContextMenu, type MenuItem } from './contextmenu';
import { iso, stripInvisible } from './shorttext';
import { shortcutLetter } from './keys';
import { pageKeyFree } from './workspaces';

export interface ResearchViewHost {
  project(): Project;
  scenes(): SceneInfo[];
  /** Research changed (saved, synchronised). */
  change(): void;
  readOnly(): boolean;
  /** Zpět / Znovu skipped a step: a collaborator changed it meanwhile. */
  skipped(): void;
  say(text: string): void;
  openScene(sceneId: string): void;
  openEntity(entityId: string): void;
  /** Shows a citation in the script (selects its text). */
  openCite(c: Citation): void;
  /** Shows a Beat Board card (its text cites a source – #286, D-194). */
  openBeat?(beatId: string): void;
}

/** The key hints (one place: tooltips, menu, tests). */
export const RESEARCH_KEYS = {
  addNote: 'Ctrl+Enter',
  addRef: 'Ctrl+Shift+Enter',
  up: 'Alt+↑',
  down: 'Alt+↓',
  del: 'Alt+Delete',
  find: 'Ctrl+F',
  print: 'Ctrl+P',
} as const;

export type ResearchCommand = 'addNote' | 'addRef' | 'up' | 'down' | 'del' | 'find' | 'undo' | 'redo';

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
  const t = n.title || n.quote || n.text.split('\n')[0] || '';
  return t ? (t.length > 80 ? `${t.slice(0, 80)}…` : t) : 'Bez názvu';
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
  tab: 'notes' | 'refs' = 'notes';
  private selNote: string | null = null;
  private selRef: string | null = null;
  private query = '';

  constructor(
    private root: HTMLElement,
    private host: ResearchViewHost,
    private bar?: HTMLElement,
  ) {
    root.classList.add('research');
    root.addEventListener('keydown', (e) => this.onKey(e));
    bar?.addEventListener('keydown', (e) => this.onKey(e));
    // The focus outside the workspace (the page after Alt+9 or a click on a heading): its keys still work
    // while it is shown (#304); never in another field, a dialog, a menu or the hub.
    document.addEventListener('keydown', (e) => this.onPageKey(e));
    root.addEventListener('focusout', () =>
      setTimeout(() => {
        const a = document.activeElement;
        if (!a || !this.root.contains(a) || !a.matches('input, textarea, select')) {
          this.history.seal();
          if (this.pending) this.render();
        }
      }, 0),
    );
  }

  /** Another project: its own history, nothing chosen. */
  load() {
    this.history.clear();
    this.selNote = this.selRef = null;
    this.query = '';
    this.refresh();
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

  /** Data changed elsewhere (sync, Zpět in the editor). Typing in a field is never interrupted. */
  refresh() {
    if (!this.visible) return;
    const a = document.activeElement;
    if (a && this.root.contains(a) && a.matches('input, textarea, select')) {
      this.pending = true;
      return;
    }
    this.render();
  }

  /** Shows a note (from the Bible's „Poznámky rešerše“, a conflict …). */
  focusNote(id: string) {
    this.tab = 'notes';
    this.selNote = id;
    this.query = '';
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
  private step(r: 'ok' | 'skipped' | 'none') {
    if (r === 'none') return;
    if (r === 'skipped') this.host.skipped();
    else this.host.change();
    this.render();
  }

  // ------------------------------------------------------------------ edits

  /** An edit recorded as a step of the history (`group`: typing into one field joins). */
  edit(f: (p: Project) => unknown, group?: string): boolean {
    if (this.host.readOnly()) return false;
    const p = this.host.project();
    const before: ResearchEntries = researchEntries(p);
    f(p);
    const s = this.history.record(before, p, group);
    if (s) this.host.change();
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
    // At the end of the list – where a new note is easy to find again (the list may be long).
    this.edit((p) => (made = addNote(p)));
    if (!made) return;
    this.tab = 'notes';
    this.selNote = made.id;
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
    let ok = false;
    this.edit((p) => (ok = moveNote(p, id, dir)));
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
      const list = filterNotes(p, this.query);
      const i = list.findIndex((x) => x.id === n.id);
      const next = list[i + 1] ?? list[i - 1];
      this.edit((q) => deleteNote(q, n.id));
      this.selNote = next?.id ?? null;
      this.host.say(`Poznámka „${iso(noteName(n))}“ smazána. Vrátíte ji přes Zpět (Ctrl+Z).`);
      this.render();
      this.root.querySelector<HTMLElement>(next ? `.rs-item[data-id="${CSS.escape(next.id)}"]` : '.rs-search')?.focus();
      return;
    }
    if (this.tab === 'refs' && this.selRef) {
      const r = refById(p, this.selRef);
      if (!r) return;
      const use = refUsage(p, r.id);
      // Citations in the text of cards and Bible entries (#286, D-194) stay – those texts are never rewritten
      // (a colleague's edit of a card would be lost); they show „Smazaný zdroj“ until Zpět brings the source back.
      const inText = textCiteUsage(p, r.id).count;
      const textSay = inText ? ` ${inText === 1 ? 'Citace v kartičce nebo v Bibli zůstane' : `${inText} citace v kartičkách a v Bibli zůstanou`} v textu s označením „Smazaný zdroj“.` : '';
      // D-149: a source cited in the script is deleted only when asked, and its citations go with it; notes
      // quoting it stay (without the source).
      if (use.cites.length) {
        const n = use.cites.length;
        const notes = use.notes.length ? ` ${use.notes.length === 1 ? 'Poznámka, která z něj cituje, zůstane' : use.notes.length < 5 ? `${use.notes.length} poznámky, které z něj citují, zůstanou` : `${use.notes.length} poznámek, které z něj citují, zůstane`} (bez zdroje).` : '';
        const ok = await ask(`Zdroj „${iso(refName(r))}“ je ve scénáři citovaný ${n === 1 ? '1×' : `${n}×`}. Smazat zdroj i ${n === 1 ? 'tuto citaci' : 'tyto citace'}? Text scénáře zůstane beze změny.${notes}${textSay} Vše vrátíte jedním Zpět.`, { ok: 'Smazat zdroj a citace', cancel: 'Zrušit' }).catch(() => false);
        if (!ok) return;
      } else if (inText) {
        const ok = await ask(`Zdroj „${iso(refName(r))}“ je citovaný v textu kartiček nebo Bible (${inText}×). Smazat ho?${textSay} Vše vrátíte jedním Zpět.`, { ok: 'Smazat zdroj', cancel: 'Zrušit' }).catch(() => false);
        if (!ok) return;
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

  private onKey(e: KeyboardEvent) {
    const k = researchKey(e);
    if (!k) return;
    // In a text field Ctrl+Z is the field's own; a list (select) has none: the workspace's.
    if ((k === 'undo' || k === 'redo') && (e.target as Element | null)?.closest?.('input, textarea')) return;
    // Alt+↑ / ↓ in a text field move the caret on some systems – only outside fields.
    if ((k === 'up' || k === 'down' || k === 'del') && (e.target as Element | null)?.closest?.('input, textarea')) return;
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
    let file: { name: string; content: string } | null;
    try {
      file = await pickTextFile();
    } catch (e) {
      return void notify(e instanceof Error ? e.message : String(e));
    }
    if (!file) return;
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
    if (this.host.readOnly()) return;
    let summary = '';
    this.edit((p) => (summary = importSummaryText(applyImport(p, parsed, mode))));
    this.tab = 'refs';
    this.render();
    this.host.say(`${summary} Celý import vrátíte jedním Zpět (Ctrl+Z).`);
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
    await printPages(researchDocs(p, this.host.scenes()), { paper: p.pageSize === 'letter' ? 'letter' : 'a4', orientation: 'portrait', footer: `${title} · Rešerše`, created: new Date() });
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
      void notify(`Export se nezdařil.\n${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async exportCsl() {
    const p = withoutMarkers(this.host.project());
    if (!researchOf(p).refs.length) return void notify('Rešerše nemá žádné zdroje.');
    try {
      await saveTextFile(`${this.fileBase()} – zdroje.json`, toCslJson(researchOf(p).refs), { name: 'CSL JSON', extensions: ['json'] });
    } catch (e) {
      void notify(`Export se nezdařil.\n${e instanceof Error ? e.message : String(e)}`);
    }
  }

  // ------------------------------------------------------------------ render

  private render() {
    this.pending = false;
    const ro = this.host.readOnly();
    const p = this.host.project();
    const r = researchOf(p);
    const scroll = this.root.querySelector('.rs-main')?.scrollTop ?? 0;
    const listScroll = this.root.querySelector('.rs-list')?.scrollTop ?? 0;
    const f = document.activeElement instanceof HTMLElement && (this.root.contains(document.activeElement) || this.bar?.contains(document.activeElement)) ? document.activeElement : null;
    const back = f ? { id: f.dataset.id, field: f.dataset.field, label: f.getAttribute('aria-label') } : null;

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
    tools.append(addN, addR, imp, style, exp);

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
      this.renderList(list);
    });
    const list = h('div', 'rs-list');
    list.setAttribute('role', 'list');
    side.append(seg, search, list);
    this.renderList(list);

    // Main: the chosen note / source
    const main = h('section', 'rs-main');
    if (this.tab === 'notes') {
      const n = this.selNote ? noteById(p, this.selNote) : undefined;
      if (n) main.append(this.noteDetail(n, ro));
      else main.append(h('p', 'sn-empty', r.notes.length ? 'Vyberte poznámku vlevo.' : ro ? 'Rešerše nemá žádné poznámky.' : `Rešerše zatím nemá poznámky. Přidejte první tlačítkem „+ Poznámka“ (${RESEARCH_KEYS.addNote}), nebo importujte citáty ze Zotera („Import…“).`));
    } else {
      const x = this.selRef ? refById(p, this.selRef) : undefined;
      if (x) main.append(this.refDetail(x, ro));
      else main.append(h('p', 'sn-empty', r.refs.length ? 'Vyberte zdroj vlevo.' : ro ? 'Rešerše nemá žádné zdroje.' : `Rešerše zatím nemá zdroje. Přidejte zdroj („+ Zdroj“, ${RESEARCH_KEYS.addRef}) nebo importujte export ze Zotera (CSL-JSON, BibTeX, RIS).`));
    }

    const layout = h('div', 'rs-layout');
    layout.append(side, main);
    if (this.bar) {
      this.bar.replaceChildren(...Array.from(tools.childNodes));
      this.root.replaceChildren(layout);
    } else this.root.replaceChildren(tools, layout);
    this.root.classList.toggle('read-only', ro);
    main.scrollTop = scroll;
    list.scrollTop = listScroll;
    if (back && !(document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))) {
      const esc = (x: string) => CSS.escape(x);
      const el =
        (back.field ? this.root.querySelector<HTMLElement>(`[data-field="${esc(back.field)}"]`) : null) ??
        (back.id ? this.root.querySelector<HTMLElement>(`.rs-item[data-id="${esc(back.id)}"]`) : null) ??
        (back.label ? (this.bar ?? this.root).querySelector<HTMLElement>(`[aria-label="${esc(back.label)}"]`) : null);
      el?.focus();
    }
  }

  private renderList(list: HTMLElement) {
    const p = this.host.project();
    list.replaceChildren();
    if (this.tab === 'notes') {
      const notes = filterNotes(p, this.query);
      for (const n of notes) {
        const b = btn('rs-item', '');
        b.dataset.id = n.id;
        b.setAttribute('role', 'listitem');
        if (n.id === this.selNote) b.setAttribute('aria-current', 'true');
        if (n.quote) b.append(h('span', 'rs-q', '❝'));
        b.append(h('span', 'rs-item-name', noteName(n)));
        const src = n.ref ? refById(p, n.ref) : undefined;
        if (src) b.append(h('span', 'rs-item-sub', `${refName(src)}${n.page ? `, s. ${n.page}` : ''}`));
        b.addEventListener('click', () => {
          this.selNote = n.id;
          this.render();
          this.root.querySelector<HTMLElement>(`.rs-item[data-id="${CSS.escape(n.id)}"]`)?.focus();
        });
        list.append(b);
      }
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

  private input(field: string, value: string, label: string, ro: boolean, max: number, on: (v: string) => void, area = false): HTMLInputElement | HTMLTextAreaElement {
    const el = area ? h('textarea', 'bible-input') : h('input', 'bible-input');
    el.dataset.field = field;
    el.value = value;
    el.maxLength = max;
    el.disabled = ro;
    el.setAttribute('aria-label', label);
    if (area) (el as HTMLTextAreaElement).rows = field === 'text' ? 8 : 3;
    el.addEventListener('input', () => on(stripInvisible(el.value)));
    return el;
  }

  private noteDetail(n: ResearchNote, ro: boolean): HTMLElement {
    const p = this.host.project();
    const id = n.id;
    const wrap = h('article', 'rs-detail');
    wrap.dataset.note = id;
    const set = (patch: Partial<ResearchNote>, group?: string) => {
      if (!noteById(this.host.project(), id)) return void this.gone('Poznámku');
      this.edit((q) => updateNote(q, id, patch), group);
    };

    const title = this.input('title', n.title, 'Název poznámky', ro, 200, (v) => {
      set({ title: v }, `title:${id}`);
      const item = this.root.querySelector(`.rs-item[data-id="${CSS.escape(id)}"] .rs-item-name`);
      const now = noteById(this.host.project(), id);
      if (item && now) item.textContent = noteName(now);
    });
    title.classList.add('rs-title');
    (title as HTMLInputElement).placeholder = 'Název poznámky';
    wrap.append(this.field('Název', title, true));

    const text = this.input('text', n.text, 'Text poznámky', ro, RNOTE_TEXT_MAX, (v) => set({ text: v }, `text:${id}`), true);
    (text as HTMLTextAreaElement).placeholder = 'Rešerše, fakta, nápady…';
    wrap.append(this.field('Text', text, true));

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
    const page = this.input('page', n.page ?? '', 'Strana ve zdroji', ro, LOCATOR_MAX, (v) => set({ page: v || undefined }, `page:${id}`));
    (page as HTMLInputElement).placeholder = 'např. 12';
    const quote = this.input('quote', n.quote ?? '', 'Citát', ro, RNOTE_QUOTE_MAX, (v) => set({ quote: v || undefined }, `quote:${id}`), true);
    (quote as HTMLTextAreaElement).placeholder = 'Doslovný citát ze zdroje';
    const row = h('div', 'rs-row');
    row.append(this.field('Zdroj', sel, true), this.field('Strana', page));
    srcBox.append(row, this.field('Citát', quote, true));
    const ref = n.ref ? refById(p, n.ref) : undefined;
    if (ref) {
      const cite = h('p', 'rs-preview');
      cite.append(h('span', 'muted small', 'Citace: '), document.createTextNode(citeOf(p, ref, n.page)));
      const open = btn('btn small-btn', 'Otevřít zdroj');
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
      go.addEventListener('click', () => this.follow(l));
      chip.append(go);
      if (!ro) {
        const x = btn('rs-chip-x', '×', `Zrušit propojení s „${label}“`);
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
      group('Poznámky', researchOf(p).notes.filter((x) => x.id !== id).map((x) => ({ k: 'note' as const, id: x.id, text: noteName(x) })));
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

    const bl = backlinks(p, 'note', id);
    if (bl.length) {
      const box = h('div', 'rs-backlinks');
      for (const x of bl) {
        const b = btn('btn small-btn', noteName(x));
        b.addEventListener('click', () => this.focusNote(x.id));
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
      del.addEventListener('click', () => void this.deleteSelected());
      acts.append(up, down, h('span', 'spacer'), del);
      wrap.append(acts);
    }
    return wrap;
  }

  /** Typing into an item a collaborator deleted meanwhile: said once, never silently (the field is kept until left). */
  private goneSaid = '';
  private gone(what: 'Poznámku' | 'Zdroj') {
    const key = `${what}:${what === 'Zdroj' ? this.selRef : this.selNote}`;
    if (this.goneSaid === key) return;
    this.goneSaid = key;
    this.host.say(`${what} mezitím smazal kolega – co píšete, se neuloží. Text si zkopírujte (Ctrl+A, Ctrl+C), než pole opustíte.`);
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
    const title = this.input('title', x.title, 'Název zdroje', ro, 1000, (v) => {
      set({ title: v }, `title:${id}`);
      const item = this.root.querySelector(`.rs-item[data-id="${CSS.escape(id)}"] .rs-item-name`);
      const now = refById(this.host.project(), id);
      if (item && now) item.textContent = refName(now);
    });
    title.classList.add('rs-title');
    const row = h('div', 'rs-row');
    row.append(this.field('Druh', type), this.field('Název', title, true));
    wrap.append(row);

    const authors = this.input('authors', namesToText(x.authors), 'Autoři – jeden na řádek: Příjmení, Jméno (instituce bez čárky)', ro, 20000, (v) => set({ authors: textToNames(v) }, `authors:${id}`), true);
    (authors as HTMLTextAreaElement).placeholder = 'Novák, Jan\nNárodní filmový archiv';
    const editors = this.input('editors', namesToText(x.editors), 'Editoři – jeden na řádek: Příjmení, Jméno', ro, 20000, (v) => set({ editors: textToNames(v) }, `editors:${id}`), true);
    const names = h('div', 'rs-row');
    names.append(this.field('Autoři (Příjmení, Jméno – jeden na řádek)', authors, true), this.field('Editoři', editors, true));
    wrap.append(names);

    const grid = h('div', 'rs-grid');
    for (const fdef of REF_FIELDS) {
      const el = this.input(fdef.key, String(x[fdef.key] ?? ''), fdef.label, ro, fdef.key === 'container' ? 1000 : 500, (v) => set({ [fdef.key]: v || undefined }, `${fdef.key}:${id}`));
      if (fdef.hint) el.title = fdef.hint;
      grid.append(this.field(fdef.label, el, fdef.wide));
    }
    wrap.append(grid);

    const prev = h('div', 'rs-preview-box');
    prev.setAttribute('aria-live', 'polite');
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
      const label = at && b ? `${scene ? `${scene}: ` : ''}„${b.text.slice(at.start, at.end).slice(0, 80)}“${c.locator ? ` (${c.locator})` : ''}` : `Bez ukotvení – citovaný text „${c.quote.slice(0, 60)}“ ve scénáři už není`;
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
        b.disabled = !this.host.openBeat;
        b.addEventListener('click', () => this.host.openBeat?.(bid));
        tl.append(b);
      }
      for (const eid of tu.entities) {
        const e = p.bible.entities.find((x) => x.id === eid);
        const b = btn('btn small-btn rs-use', `Bible: ${iso(e?.name.trim() || 'Bez názvu')}`);
        b.addEventListener('click', () => this.host.openEntity(eid));
        tl.append(b);
      }
      wrap.append(this.field(`Citace v kartičkách a Bibli (${tu.count})`, tl, true));
    }
    if (use.notes.length) {
      const nl = h('div', 'rs-uses');
      for (const n of use.notes) {
        const b = btn('btn small-btn', noteName(n));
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
