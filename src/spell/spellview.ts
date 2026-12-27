/**
 * Spelling of the script (#303): misspelled words underlined in the editor (CSS Custom Highlight – the text
 * and its DOM are never touched), the panel „Pravopis“ stepping through them one by one (F7 / Shift+F7:
 * next / previous; Enter replace, Alt+I ignore, Alt+U learn), suggestions on a right-click, the learned
 * words of this device. After the last one the focus is in the script behind the word (#746): who goes on writing
 * writes there, while the panel's keys (Enter once more, Tab, Esc) still never reach the text. The checker runs in a worker started on the first check (client.ts); without it
 * (no dictionary for the language, no Highlight API, the worker failed, switched off) the WebView's own
 * spell check underlines as before.
 */
import { inPair } from '../textdiff';
import type { Block, Project } from '../types';
import type { ScriptEditor } from '../editor';
import { SCRIPT_LANGS, isScriptLang, scriptLangLabel, type ScriptLang } from '../scriptlang';
import type { MenuItem } from '../contextmenu';
import { SpellClient, type WorkerLike } from './client';
import { DICTS, SPELL_NOTICES, SPELL_WASM } from './dicts';
import { setSpellcheck, systemSpellcheck } from './system';
import {
  checkForm,
  loadLearned,
  matchCase,
  saveLearned,
  stepMiss,
  ignoreKey,
  nearestMiss,
  withLearned,
  withoutLearned,
  KeptKnown,
  ScriptMisses,
  LEARNED_KEY,
  type KnownWords,
  type Miss,
  type Place,
} from './words';

/** Shortcuts (tooltips, the File menu, the panel). */
export const SPELL_KEYS = { next: 'F7', prev: 'Shift+F7', replace: 'Enter', ignore: 'Alt+I', learn: 'Alt+U' } as const;
/** The device preference: underline misspelled words ('0' = off). */
export const SPELL_ON_KEY = 'aidraft.spell.on';
/** Delay of the re-check after an edit (typing goes on undisturbed). */
export const RECHECK_MS = 400;
/** Enter pressed again this soon after the last one still belongs to the panel (#746); the first one after the last fix longer. */
const ENTER_AGAIN_MS = 1000;
const ENTER_FIRST_MS = 5000;
/** Keys that alone write nothing and go nowhere. */
const MODIFIERS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock', 'NumLock', 'Fn']);
/** How long a right-click waits for suggestions before the menu opens without them. */
const MENU_WAIT_MS = 1000;

export interface SpellHost {
  editor: ScriptEditor;
  /** The script element (its `lang` and `spellcheck` attributes). */
  script: HTMLElement;
  panel: HTMLElement;
  project(): Project;
  lang(): ScriptLang;
  /** Sets the script's language (a project setting: saved like any change). */
  setLang(lang: ScriptLang): void;
  readOnly(): boolean;
  /** The place of the caret in the script (or where it last was). */
  caret(): Place | null;
  /** The scrolling element around the script (only the misses near its visible part are underlined). */
  viewport(): HTMLElement;
  /** The script has the focus (the word being typed is not underlined yet). */
  typing(): boolean;
  showPanel(open: boolean): void;
  restoreCaret(): void;
  say(text: string): void;
  storage(): Storage | null;
  /** Ctrl/⌘+Z / Y in the panel's field: the script's Zpět / Znovu (true = it was one of them). */
  historyKey(e: KeyboardEvent): boolean;
}

type HighlightCtor = new (...ranges: Range[]) => { priority: number };
const HL = (globalThis as unknown as { Highlight?: HighlightCtor }).Highlight;
const registry = (): Map<string, unknown> | null => {
  const r = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
  return HL && r ? r : null;
};

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function btn(cls: string, text: string, title: string): HTMLButtonElement {
  const b = h('button', cls, text);
  b.type = 'button';
  b.title = title;
  return b;
}

const spawn = (): WorkerLike => new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' }) as unknown as WorkerLike;
const abs = (u: string) => new URL(u, location.href).href;
/** Who underlines when the app's own check does not run (#506): the device's check only in its own language. */
const fallbackNote = (lang: ScriptLang): string => (systemSpellcheck(lang) ? 'podtrhává systémová kontrola' : 'kontrola zařízení je v jiném jazyce, nepodtrhává se nic');

export class SpellCheck {
  isOpen = false;
  private clients = new Map<ScriptLang, SpellClient>();
  private learned: string[] = [];
  /** Ignored for the rest of this session (per language). */
  private ignored = new Map<ScriptLang, Set<string>>();
  private known: KnownWords | null = null;
  private blocks: Block[] = [];
  /** What was found, by paragraph: only the changed ones are checked again (#708). */
  private found = new ScriptMisses();
  private keptKnown = new KeptKnown();
  private scrollTimer = 0;
  private misses: Miss[] = [];
  private current: Miss | null = null;
  private timer = 0;
  private enabled = true;
  private suggestFor = '';
  /**
   * F7, or a replacement, before the misspellings were known: where to go once they are. An answer to that alone
   * (#724): once every word has its verdict, the script is written in or the panel is closed, it is over.
   */
  private pendingGo: { dir: 1 | -1; from: Place; moves: number; lang: ScriptLang } | null = null;
  /**
   * The last misspelling was put right from the panel and the focus went to the script (#746) – until something is
   * written there, or done elsewhere. `at`: when; `place`: where to; `enterAt`: the last Enter that was the panel's;
   * `first`: none since.
   */
  private handed: { at: number; place: { blockId: string; offset: number }; enterAt: number; first: boolean } | null = null;
  private handBack: { blockId: string; offset: number } | null = null;
  // The panel's parts.
  private status!: HTMLElement;
  private context!: HTMLElement;
  private input!: HTMLInputElement;
  private list!: HTMLElement;
  private langSel!: HTMLSelectElement;
  private replaceBtn!: HTMLButtonElement;
  private ignoreBtn!: HTMLButtonElement;
  private learnBtn!: HTMLButtonElement;
  private learnedBox!: HTMLDetailsElement;
  private onBox!: HTMLInputElement;

  constructor(private host: SpellHost) {
    const st = host.storage();
    this.learned = loadLearned(st);
    try {
      this.enabled = st?.getItem(SPELL_ON_KEY) !== '0';
    } catch {
      /* storage blocked: on */
    }
    // Words learned in another window of the app.
    window.addEventListener('storage', (e) => {
      if (e.key !== LEARNED_KEY) return;
      this.learned = loadLearned(this.host.storage());
      this.refresh(true);
    });
    this.build();
    const later = () => {
      clearTimeout(this.scrollTimer);
      this.scrollTimer = window.setTimeout(() => this.active() && this.underline(), 120);
    };
    host.viewport().addEventListener('scroll', later, { passive: true });
    // Writing goes on: the panel no longer goes anywhere by itself. (F7 in the script asks it to go.)
    for (const type of ['keydown', 'beforeinput', 'paste', 'drop'])
      host.script.addEventListener(type, (e) => {
        if (!/^F\d/.test((e as KeyboardEvent).key ?? '')) this.pendingGo = null;
      }, true);
    // The panel's keys after its last misspelling (#746): before the script and the app see them.
    document.addEventListener('keydown', (e) => this.handedKey(e), true);
    document.addEventListener('beforeinput', (e) => this.handedInput(e), true);
    for (const type of ['compositionstart', 'mousedown', 'paste', 'drop']) host.script.addEventListener(type, () => (this.handed = null), true);
    host.script.addEventListener('focusout', (e) => {
      const was = this.handed;
      this.handed = null;
      // One click too many on a button switched off meanwhile: the browser gives the focus to the panel around it.
      if (was && e.relatedTarget === host.panel && performance.now() - was.at < ENTER_AGAIN_MS) this.handBack = was.place;
    });
    host.panel.addEventListener('focus', () => {
      const place = this.handBack;
      this.handBack = null;
      if (place) this.handOver(place);
    });
    // Shown again (another workspace before), a narrower window: the visible part changed.
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(later).observe(host.viewport());
  }

  /** Underlining works here: a dictionary for the language, the Highlight API, switched on, not failed. */
  private active(lang = this.host.lang()): boolean {
    return this.enabled && !!registry() && !!DICTS[lang] && this.clients.get(lang)?.state !== 'failed';
  }

  private client(lang: ScriptLang): SpellClient | null {
    const files = DICTS[lang];
    if (!files) return null;
    let c = this.clients.get(lang);
    if (!c) {
      c = new SpellClient({ wasm: abs(SPELL_WASM), aff: abs(files.aff), dic: abs(files.dic) }, spawn, () => this.stateChanged(lang));
      this.clients.set(lang, c);
    }
    return c;
  }

  private stateChanged(lang: ScriptLang) {
    const c = this.clients.get(lang);
    if (c?.state === 'failed') this.host.say(`Kontrolu pravopisu (${scriptLangLabel(lang)}) se nepodařilo spustit – ${fallbackNote(lang)}. ${c.error}`);
    this.applyAttrs();
    this.refresh(true);
  }

  /**
   * `lang` of the script; the WebView's own spell check only where ours does not run (no dictionary, no
   * Highlight API, the worker failed). Switched off = no underline at all.
   */
  private applyAttrs() {
    const lang = this.host.lang();
    if (this.host.script.lang !== lang) this.host.script.lang = lang;
    const own = this.active(lang) && this.clients.get(lang)?.state === 'ready';
    // The device's check only in its own language (#506, system.ts): never a Czech check over an English script.
    // Written only when it differs (#535, setSpellcheck): this runs after every edit.
    setSpellcheck(this.host.script, !own && this.enabled && systemSpellcheck(lang));
  }

  /** After an edit, another project or language: checked again a moment later (now = at once). */
  refresh(now = false) {
    clearTimeout(this.timer);
    this.applyAttrs();
    if (!this.active()) {
      this.clear();
      if (this.isOpen) this.render();
      return;
    }
    if (now) void this.run();
    else this.timer = window.setTimeout(() => void this.run(), RECHECK_MS);
  }

  private clear() {
    registry()?.delete('spell');
    registry()?.delete('spell-current');
    this.misses = [];
  }

  /** The words known without the dictionary; the same object as long as they are the same. */
  private knownNow(blocks: Block[], lang: ScriptLang): KnownWords {
    return (this.known = this.keptKnown.of(blocks, this.host.project().bible, this.learned, lang));
  }

  private async run() {
    const lang = this.host.lang();
    const c = this.client(lang);
    if (!c || !this.active(lang)) return this.clear();
    // Another language's checker is let go (its memory with it).
    for (const [l, other] of this.clients)
      if (l !== lang) {
        other.dispose();
        this.clients.delete(l);
      }
    const blocks = this.readBlocks();
    const known = this.knownNow(blocks, lang);
    this.paint(lang);
    if (await c.check(this.found.words(blocks, known, c))) if (this.host.lang() === lang) this.paint(lang);
  }

  /** The script as it is now (what was found forgets deleted elements). */
  private readBlocks(): Block[] {
    this.blocks = this.host.editor.getBlocks();
    this.found.tidy(this.blocks);
    return this.blocks;
  }

  /** The misspellings of the script as last read, and their underline (never the word being typed). */
  private paint(lang: ScriptLang) {
    const c = this.clients.get(lang);
    if (!registry() || !c || !this.known) return;
    this.misses = this.found.misses(this.blocks, this.known, c, this.ignored.get(lang));
    this.underline();
    // F7 came before the words were checked: now to the first misspelling from there.
    let want = this.pendingGo;
    // (Zpět, Znovu or another language since, from anywhere in the app: over as well.)
    if (want && (want.moves !== this.host.editor.historyMoves || want.lang !== lang)) this.pendingGo = want = null;
    if (want && !this.misses.length && c.state === 'ready' && !this.found.words(this.blocks, this.known, c).some((w) => c.verdict(w) === undefined)) this.pendingGo = null;
    if (want && this.isOpen && !this.current && this.misses.length) {
      this.pendingGo = null;
      const i = stepMiss(this.misses, want.from, want.dir);
      this.current = this.misses[i] ?? null;
      if (this.current) this.host.editor.blockEl(this.current.blockId)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      // (In the script only because nothing seemed to be left, and nothing written there: the panel goes on.)
      const inPanel = this.host.panel.contains(document.activeElement) || !!this.handed;
      this.markCurrent();
      this.render();
      if (inPanel) this.focusPanel();
      return;
    }
    this.markCurrent();
    if (this.isOpen) this.render();
  }

  /**
   * Underlines the misses near the visible part of the script only (a screen above and below): a long
   * script with many misspellings never slows typing down with thousands of live ranges. Scrolling paints
   * the newly shown part a moment later.
   */
  private underline() {
    const reg = registry();
    if (!reg || !HL) return;
    const els = this.host.script.children;
    const view = this.host.viewport().getBoundingClientRect();
    // Not on screen (another workspace): painted when it is shown (the size observer below).
    if (!view.height) return void reg.set('spell', new HL());
    const margin = Math.max(400, view.height);
    // The elements are in reading order top to bottom: the first one reaching the band, by halving.
    let lo = 0;
    let hi = els.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (els[mid].getBoundingClientRect().bottom < view.top - margin) lo = mid + 1;
      else hi = mid;
    }
    const first = lo;
    const sel = this.host.typing() ? this.host.editor.selectionInfo() : null;
    const ranges: Range[] = [];
    let lastIndex = -1;
    let below = false;
    for (const m of this.misses) {
      if (m.index < first) continue;
      if (m.index !== lastIndex) {
        lastIndex = m.index;
        const el = els[m.index];
        below = !el || el.getBoundingClientRect().top > view.bottom + margin;
      }
      if (below) break;
      if (sel && sel.blockId === m.blockId && sel.start === sel.end && sel.start > m.start && sel.start <= m.end) continue;
      const r = this.host.editor.rangeFor(m.blockId, m.start, m.end);
      if (r && !r.collapsed) ranges.push(r);
    }
    reg.set('spell', new HL(...ranges));
  }

  // ------------------------------------------------------------------ panel

  private build() {
    const p = this.host.panel;
    p.classList.add('spell-panel');
    p.tabIndex = -1;
    const head = h('div', 'sn-head');
    head.append(h('strong', '', 'Pravopis'), h('span', 'spacer'));
    const close = btn('btn icon panel-close', '×', 'Zavřít panel (Esc)');
    close.setAttribute('aria-label', 'Zavřít panel Pravopis (Esc)');
    close.addEventListener('click', () => this.close());
    head.append(close);

    const langRow = h('label', 'sp-lang', 'Jazyk scénáře ');
    this.langSel = h('select');
    for (const l of SCRIPT_LANGS) {
      const o = h('option', '', l.label);
      o.value = l.id;
      this.langSel.append(o);
    }
    this.langSel.addEventListener('change', () => {
      const v = this.langSel.value;
      if (isScriptLang(v) && v !== this.host.lang()) {
        if (this.host.readOnly()) {
          this.langSel.value = this.host.lang();
          return this.host.say('Projekt je jen pro čtení – jazyk scénáře nejde změnit.');
        }
        this.host.setLang(v);
        this.current = null;
        this.refresh(true);
      }
    });
    langRow.append(this.langSel);

    this.status = h('p', 'sp-status');
    this.status.setAttribute('role', 'status');
    this.context = h('p', 'sp-context');

    const replRow = h('label', 'sp-repl', 'Nahradit za ');
    this.input = h('input');
    this.input.autocomplete = 'off';
    this.input.spellcheck = false;
    replRow.append(this.input);

    this.list = h('ul', 'sp-sugg');
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Návrhy');
    this.list.addEventListener('click', (e) => {
      const li = (e.target as HTMLElement).closest<HTMLElement>('li[data-word]');
      if (!li) return;
      this.pick(li.dataset.word!);
      this.input.focus();
    });
    this.list.addEventListener('dblclick', (e) => {
      if ((e.target as HTMLElement).closest('li[data-word]')) this.replace();
    });

    const acts = h('div', 'sp-actions');
    this.replaceBtn = btn('btn primary', 'Nahradit', `Nahradit vybraným návrhem (${SPELL_KEYS.replace})`);
    this.ignoreBtn = btn('btn', 'Ignorovat', `Ignorovat toto slovo, dokud je projekt otevřený (${SPELL_KEYS.ignore})`);
    this.learnBtn = btn('btn', 'Naučit', `Přidat slovo mezi naučená slova v tomto zařízení (${SPELL_KEYS.learn})`);
    const prev = btn('btn', '‹ Předchozí', `Předchozí chyba (${SPELL_KEYS.prev})`);
    const next = btn('btn', 'Další ›', `Další chyba – tuto přeskočit (${SPELL_KEYS.next})`);
    this.replaceBtn.addEventListener('click', () => this.act(() => this.replace()));
    this.ignoreBtn.addEventListener('click', () => this.act(() => this.ignore()));
    this.learnBtn.addEventListener('click', () => this.act(() => this.learn()));
    prev.addEventListener('click', () => this.step(-1));
    next.addEventListener('click', () => this.step(1));
    acts.append(this.replaceBtn, this.ignoreBtn, this.learnBtn, prev, next);

    this.learnedBox = h('details', 'sp-learned');
    this.learnedBox.addEventListener('toggle', () => this.renderLearned());

    const onRow = h('label', 'check sp-on');
    this.onBox = h('input');
    this.onBox.type = 'checkbox';
    this.onBox.checked = this.enabled;
    this.onBox.addEventListener('change', () => this.setEnabled(this.onBox.checked));
    onRow.append(this.onBox, document.createTextNode(' Podtrhávat chyby ve scénáři'));

    // What the check is made of, its licences and the dictionary's own licence text (read from the app).
    const about = h('details', 'sp-about');
    about.append(h('summary', '', 'O slovníku a licencích'));
    const notes = h('ul', 'sp-notices');
    for (const n of SPELL_NOTICES) notes.append(h('li', '', n));
    const text = h('pre', 'sp-license');
    about.append(notes, text);
    about.addEventListener('toggle', () => {
      if (!about.open) return;
      const files = DICTS[this.host.lang()];
      text.textContent = files ? 'Načítám licenci slovníku…' : '';
      if (files)
        void files
          .license()
          .then(
            (t) => (text.textContent = t),
            () => (text.textContent = 'Text licence se nepodařilo načíst.'),
          );
    });

    const body = h('div', 'sp-body');
    body.append(langRow, this.status, this.context, replRow, this.list, acts, this.learnedBox, onRow, about);
    p.replaceChildren(head, body);

    p.addEventListener('keydown', (e) => this.onKey(e));
  }

  private onKey(e: KeyboardEvent) {
    if (e.defaultPrevented) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      this.close();
      return;
    }
    // Zpět / Znovu of a replacement right from the panel (the field has nothing worth its own undo).
    if ((e.ctrlKey || e.metaKey) && this.host.historyKey(e)) {
      e.preventDefault();
      // The editor puts its caret back with the step: the keys stay with the panel.
      this.focusPanel();
      return;
    }
    const k = e.key.toLowerCase();
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyI' || k === 'i')) {
      e.preventDefault();
      this.ignore();
      return;
    }
    if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyU' || k === 'u')) {
      e.preventDefault();
      this.learn();
      return;
    }
    const inSugg = e.target === this.input || this.list.contains(e.target as Node);
    if (!inSugg) return;
    if (e.key === 'Enter' && !e.altKey && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      this.replace();
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && !e.altKey) {
      e.preventDefault();
      const items = [...this.list.querySelectorAll<HTMLElement>('li[data-word]')];
      if (!items.length) return;
      const at = items.findIndex((li) => li.getAttribute('aria-selected') === 'true');
      const to = at < 0 ? (e.key === 'ArrowDown' ? 0 : items.length - 1) : (at + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
      this.pick(items[to].dataset.word!);
    }
  }

  private pick(word: string) {
    this.input.value = word;
    for (const li of this.list.querySelectorAll<HTMLElement>('li[data-word]')) {
      const on = li.dataset.word === word;
      li.setAttribute('aria-selected', String(on));
      if (on) {
        this.input.setAttribute('aria-activedescendant', li.id);
        li.scrollIntoView({ block: 'nearest' });
      }
    }
  }

  open(v: boolean) {
    this.isOpen = v;
    this.handed = null;
    this.host.showPanel(v);
    if (!v) {
      this.current = null;
      this.pendingGo = null;
      registry()?.delete('spell-current');
      return;
    }
    // The checker starts with the panel at the latest (a script with no word to check never asks).
    if (this.active()) this.client(this.host.lang())?.warm();
    this.refresh(true);
    this.render();
  }

  toggle() {
    if (this.isOpen) this.close();
    else this.start(1);
  }

  /** Closes the panel: the caret back in the script (at the word gone to last). */
  close() {
    const cur = this.current;
    this.open(false);
    if (cur && this.host.editor.blockEl(cur.blockId)) this.host.editor.selectRange(cur.blockId, cur.start, cur.end);
    else this.host.restoreCaret();
  }

  /** F7 / Shift+F7: opens the panel at the next / previous misspelling from the caret, or steps on. */
  start(dir: 1 | -1) {
    if (!this.isOpen) {
      this.current = null;
      this.open(true);
      this.go(dir, this.host.caret() ?? { index: 0, offset: 0 });
    } else this.step(dir);
    // The keys of the panel (Enter, Alt+I, Alt+U, Esc) work right away – also when F7 came from the script.
    this.focusPanel();
  }

  /** Nothing left to put right: the focus and the caret go to the script; false = it takes no writing. */
  private handOver(place: { blockId: string; offset: number }): boolean {
    if (!this.host.editor.writeAt(place.blockId, place.offset)) return false;
    const now = performance.now();
    this.handed = { at: now, place, enterAt: now, first: true };
    return true;
  }

  /** What a button of the panel does – with the focus in the panel also where a click gives a button none. */
  private act(f: () => void) {
    if (!this.host.panel.contains(document.activeElement)) this.host.panel.focus();
    f();
  }

  /** What the script's right-click menu does to a word: the panel stays out of it, writing goes on behind the word. */
  private fromMenu(m: Miss, length: number, f: () => void) {
    f();
    this.host.editor.writeAt(m.blockId, m.start + length);
  }

  private focusPanel() {
    this.handed = null;
    if (!this.input.disabled) this.input.focus();
    else this.host.panel.focus();
  }

  step(dir: 1 | -1) {
    const from = this.current ? { index: this.current.index, offset: dir === 1 ? this.current.start + 1 : this.current.start } : (this.host.caret() ?? { index: 0, offset: 0 });
    this.go(dir, from);
  }

  /** `done`: the place behind the word just put right (or left as it is) – written on there when none is left. */
  private go(dir: 1 | -1, from: Place, done?: { blockId: string; offset: number }) {
    const inPanel = this.host.panel.contains(document.activeElement);
    this.repaintNow();
    const i = stepMiss(this.misses, from, dir);
    this.current = i < 0 ? null : this.misses[i];
    // Nothing yet while the dictionary loads or words are being checked: gone to when the answer comes.
    const c = this.clients.get(this.host.lang());
    this.pendingGo = !this.current && (!c || c.state !== 'ready' || c.busy) ? { dir, from, moves: this.host.editor.historyMoves, lang: this.host.lang() } : null;
    this.markCurrent();
    if (this.current) this.host.editor.blockEl(this.current.blockId)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    this.render();
    if (inPanel && !this.current && done && this.handOver(done)) return;
    // The field is disabled when nothing is left: the panel keeps the focus (Esc still closes it).
    const at = document.activeElement;
    if (inPanel && (!this.host.panel.contains(at) || (at as HTMLButtonElement).disabled)) this.focusPanel();
  }

  /** Enter after the last misspelling: held, pressed once more or in quick succession, it is still the panel's. */
  private enterIsPanels(repeat = false): boolean {
    const h = this.handed;
    if (!h) return false;
    const now = performance.now();
    if (!repeat && now - h.enterAt > (h.first ? ENTER_FIRST_MS : ENTER_AGAIN_MS)) return false;
    if (!repeat) h.first = false;
    h.enterAt = now;
    return true;
  }

  /** A key in the script right after the panel's last misspelling (#746). */
  private handedKey(e: KeyboardEvent) {
    // (Unidentified: a software keyboard – what it writes says `handedInput`.)
    if (!this.handed || MODIFIERS.has(e.key) || e.key === 'Unidentified') return;
    const mine = () => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
    const k = e.key.toLowerCase();
    if (!this.host.script.contains(e.target as Node) || e.isComposing) this.handed = null;
    else if (e.key === 'Escape') {
      mine();
      this.close();
    } else if (e.key === 'Enter' && this.enterIsPanels(e.repeat)) mine();
    // Any other key held since the panel (its press was not the script's).
    else if (e.repeat) mine();
    else if (e.altKey && !e.ctrlKey && !e.metaKey && (e.code === 'KeyI' || e.code === 'KeyU' || k === 'i' || k === 'u')) mine();
    else if (e.key === 'Tab' && plain) {
      mine();
      const stops = [...this.host.panel.querySelectorAll<HTMLElement>('button, input, select, summary')].filter((x) => !(x as HTMLButtonElement).disabled);
      this.handed = null;
      (e.shiftKey ? stops[stops.length - 1] : stops[0])?.focus();
    } else this.handed = null;
  }

  /** … and what a software keyboard sends without a usable key. */
  private handedInput(e: InputEvent) {
    if (!this.handed) return;
    if ((e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') && this.enterIsPanels()) {
      e.preventDefault();
      e.stopImmediatePropagation();
    } else this.handed = null;
  }

  /** The misses recomputed now (after a replacement, an ignored or learned word). */
  private repaintNow() {
    if (!this.active()) return;
    const lang = this.host.lang();
    this.knownNow(this.readBlocks(), lang);
    this.paint(lang);
  }

  private markCurrent() {
    const reg = registry();
    if (!reg || !HL) return;
    const c = this.current;
    // Still there with the same word (an edit elsewhere may have moved it: found again by its word).
    if (c) this.current = nearestMiss(this.misses, c);
    const r = this.current ? this.host.editor.rangeFor(this.current.blockId, this.current.start, this.current.end) : null;
    if (r) reg.set('spell-current', new HL(r));
    else reg.delete('spell-current');
  }

  private render() {
    if (!this.isOpen) return;
    const lang = this.host.lang();
    this.langSel.value = lang;
    this.langSel.disabled = this.host.readOnly();
    this.onBox.checked = this.enabled;
    const c = this.clients.get(lang);
    const cur = this.current;
    let msg: string;
    if (!this.enabled) msg = 'Kontrola pravopisu je vypnutá (zapnete ji níže).';
    else if (!DICTS[lang]) msg = `Pro jazyk ${scriptLangLabel(lang)} není přibalený slovník – ${fallbackNote(lang)}.`;
    else if (!registry()) msg = `Tento prohlížeč neumí vlastní podtržení – ${fallbackNote(lang)}.`;
    else if (!c || c.state === 'idle' || c.state === 'loading') msg = `Načítám slovník (${scriptLangLabel(lang)})…`;
    else if (c.state === 'failed') msg = `Kontrolu se nepodařilo spustit – ${fallbackNote(lang)}. ${c.error}`;
    else if (!this.misses.length) msg = 'Ve scénáři není žádná chyba v pravopisu.';
    else if (!cur) msg = `Chyb ve scénáři: ${this.misses.length}. Další najdete klávesou ${SPELL_KEYS.next}.`;
    else msg = `Chyba ${this.misses.indexOf(cur) + 1} z ${this.misses.length}`;
    this.status.textContent = msg;

    this.context.replaceChildren();
    const ro = this.host.readOnly();
    this.replaceBtn.disabled = !cur || ro;
    this.replaceBtn.title = ro ? 'Projekt je jen pro čtení' : `Nahradit vybraným návrhem (${SPELL_KEYS.replace})`;
    this.ignoreBtn.disabled = !cur;
    this.learnBtn.disabled = !cur;
    this.input.disabled = !cur || ro;
    if (!cur) {
      this.input.value = '';
      this.list.replaceChildren();
      this.suggestFor = '';
      this.renderLearned();
      return;
    }
    const text = this.host.editor.blockEl(cur.blockId)?.textContent ?? '';
    let a = Math.max(0, cur.start - 40);
    let b = Math.min(text.length, cur.end + 40);
    if (inPair(text, a)) a++;
    if (inPair(text, b)) b--;
    const mark = h('mark', '', text.slice(cur.start, cur.end));
    this.context.append(`${a > 0 ? '…' : ''}${text.slice(a, cur.start)}`, mark, `${text.slice(cur.end, b)}${b < text.length ? '…' : ''}`);
    const key = `${lang}\n${cur.word}`;
    if (this.suggestFor !== key) {
      this.suggestFor = key;
      this.input.value = cur.word;
      this.list.replaceChildren(h('li', 'sp-wait', 'Hledám návrhy…'));
      void this.client(lang)
        ?.suggest(checkForm(cur.word))
        .then((words) => {
          if (this.suggestFor !== key) return;
          this.list.replaceChildren();
          const shown = [...new Set(words.map((w) => matchCase(cur.word, w, lang)))];
          if (!shown.length) this.list.append(h('li', 'sp-none', 'Žádné návrhy – napište opravu do pole.'));
          shown.forEach((w, i) => {
            const li = h('li', '', w);
            li.dataset.word = w;
            li.id = `sp-s${i}`;
            li.setAttribute('role', 'option');
            li.setAttribute('aria-selected', 'false');
            this.list.append(li);
          });
          if (shown.length && this.input.value === cur.word) this.pick(shown[0]);
        });
    }
    this.renderLearned();
  }

  private renderLearned() {
    const box = this.learnedBox;
    const sum = h('summary', '', `Naučená slova v tomto zařízení (${this.learned.length})`);
    if (!box.open) return box.replaceChildren(sum);
    const ul = h('ul', 'sp-learned-list');
    for (const w of [...this.learned].sort((x, y) => x.localeCompare(y, 'cs'))) {
      const li = h('li');
      const rm = btn('btn icon-only', '×', `Zapomenout slovo „${w}“`);
      rm.setAttribute('aria-label', `Zapomenout slovo ${w}`);
      rm.addEventListener('click', () => {
        this.setLearned(withoutLearned(this.learned, w));
        // The word was known, never checked: asked about now.
        this.refresh(true);
        this.render();
        box.querySelector<HTMLElement>('.sp-learned-list button')?.focus();
      });
      li.append(h('span', '', w), rm);
      ul.append(li);
    }
    if (!this.learned.length) ul.append(h('li', 'sp-none', 'Zatím žádná.'));
    box.replaceChildren(sum, ul);
  }

  private setLearned(list: string[]) {
    this.learned = list;
    if (!saveLearned(this.host.storage(), list)) this.host.say('Naučená slova se nepodařilo uložit v tomto zařízení (úložiště prohlížeče je plné nebo zablokované).');
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    try {
      this.host.storage()?.setItem(SPELL_ON_KEY, on ? '1' : '0');
    } catch {
      /* storage blocked: for this session */
    }
    if (!on) {
      this.current = null;
      this.pendingGo = null;
    }
    this.refresh(true);
    this.render();
  }

  get on(): boolean {
    return this.enabled;
  }

  // ------------------------------------------------------------------ actions

  /** Replaces the current misspelling by the field's text as one undoable step of the editor. */
  replace(word?: string, m: Miss | null = this.current) {
    if (!m) return;
    if (this.host.readOnly()) return this.host.say('Projekt je jen pro čtení.');
    const repl = (word ?? this.input.value).trim();
    if (!repl || repl === m.word) return this.step(1);
    if (!this.host.editor.replaceText(m.blockId, m.start, m.end, m.word, repl)) {
      this.host.say('Text se mezitím změnil – chyby jsou znovu načtené.');
      this.repaintNow();
      return this.render();
    }
    // (Shown when the answer comes, #715: the check a moment later doesn't wait for a word already asked about.)
    void this.client(this.host.lang())
      ?.check([checkForm(repl)])
      .then((got) => got && this.repaintNow());
    const end = m.start + repl.length;
    if (m === this.current) this.go(1, { index: m.index, offset: end }, { blockId: m.blockId, offset: end });
  }

  ignore(m: Miss | null = this.current) {
    if (!m) return;
    const lang = this.host.lang();
    let set = this.ignored.get(lang);
    if (!set) this.ignored.set(lang, (set = new Set()));
    set.add(ignoreKey(m.word));
    if (m === this.current) this.go(1, { index: m.index, offset: m.start }, { blockId: m.blockId, offset: m.end });
    else this.repaintNow();
  }

  learn(m: Miss | null = this.current) {
    if (!m) return;
    this.setLearned(withLearned(this.learned, m.word));
    if (m === this.current) this.go(1, { index: m.index, offset: m.start }, { blockId: m.blockId, offset: m.end });
    else this.repaintNow();
  }

  /** The misspelling at a place of the script (a right-click), if any. */
  missAt(p: Place): Miss | null {
    if (!this.active()) return null;
    return this.misses.find((m) => m.index === p.index && p.offset >= m.start && p.offset <= m.end) ?? null;
  }

  /** The place of the script under a point of the screen (a right-click), null = none. */
  placeAt(x: number, y: number): Place | null {
    const d = document as Document & { caretPositionFromPoint?(x: number, y: number): { offsetNode: Node; offset: number } | null };
    let node: Node | null = null;
    let offset = 0;
    const pos = d.caretPositionFromPoint?.(x, y);
    if (pos) ({ offsetNode: node, offset } = pos);
    else {
      const r = document.caretRangeFromPoint?.(x, y);
      if (r) ({ startContainer: node, startOffset: offset } = r);
    }
    if (!node) return null;
    const el = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest<HTMLElement>('.el[data-id]');
    if (!el || !this.host.script.contains(el)) return null;
    const index = this.host.editor.blockOrder().get(el.dataset.id!);
    if (index === undefined) return null;
    const before = document.createRange();
    before.setStart(el, 0);
    try {
      before.setEnd(node, offset);
    } catch {
      return null;
    }
    return { index, offset: before.toString().length };
  }

  /** The right-click menu of a misspelled word: suggestions, learn, ignore, the panel (null = not one). */
  async menuFor(p: Place): Promise<MenuItem[] | null> {
    const m = this.missAt(p);
    if (!m) return null;
    const lang = this.host.lang();
    const c = this.client(lang);
    const timeout = new Promise<null>((r) => setTimeout(() => r(null), MENU_WAIT_MS));
    const words = c ? await Promise.race([c.suggest(checkForm(m.word)), timeout]) : [];
    const ro = this.host.readOnly();
    const items: MenuItem[] = [...new Set((words ?? []).map((w) => matchCase(m.word, w, lang)))].slice(0, 5).map((w) => ({ label: w, disabled: ro, action: () => this.fromMenu(m, w.length, () => this.replace(w, m)) }));
    // Not found in time (a long word): the panel shows them once they are.
    if (!items.length) items.push({ label: words ? 'Žádné návrhy' : 'Návrhy se ještě hledají – ukáže je Projít pravopis', disabled: true });
    items.push(
      { label: '', separator: true },
      { label: `Naučit „${m.word}“`, action: () => this.fromMenu(m, m.word.length, () => this.learn(m)) },
      { label: `Ignorovat „${m.word}“`, action: () => this.fromMenu(m, m.word.length, () => this.ignore(m)) },
      { label: 'Projít pravopis…', hint: SPELL_KEYS.next, action: () => this.start(1) },
    );
    return items;
  }

  /** Another project: its own ignored words start empty, the panel goes to its start. */
  projectChanged() {
    this.ignored.clear();
    this.handed = null;
    this.current = null;
    this.pendingGo = null;
    this.refresh(true);
  }
}
