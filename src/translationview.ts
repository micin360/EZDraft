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
import { announce, describeDialog } from './announce';
import { ELEMENT_LABELS, TRANSLATION_TEXT_MAX, trId, type Block, type Project } from './types';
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
  trSpellcheck,
  trSpellOff,
  stateOf,
  TR_FULL_MSG,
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
import { ask, isTauri } from './fileio';
import { deviceSpellLang, setSpellcheck } from './spell/system';
import { typingTarget } from './focusreturn';
import { fieldPlace, followProject } from './livefield';
import { holdHeights, holdScroll, redrawBar, redrawKeeping, seenItems } from './redraw';
import { afterClick, focusView } from './leftbehind';
import { secretStore, SecretError, validSecret } from './secrets';
import {
  applyMt,
  appCall,
  asMtError,
  hasConsent,
  MT_PROVIDERS,
  mtErrorText,
  mtLabel,
  mtLang,
  mtProvider,
  sceneWork,
  sentState,
  setConsent,
  setMtProvider,
  translateItems,
  type MtCall,
  type MtProvider,
} from './mt';
import { showContextMenu, type MenuItem } from './contextmenu';
import { iso, clipText } from './shorttext';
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
  /** The project's key on this device (the consent to machine translation is kept per project); null = none yet. */
  projectKey(): string | null;
  /** The machine translation's call (tests give a fake service; the app's command by default). */
  mtCall?: MtCall;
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

/** Ids of the „changed original“ notes (a field is described by its own). */
let staleIds = 0;

/** How many rows are drawn at once; more come as the list scrolls (a long script stays quick). */
const CHUNK = 300;
/** … and at least so many below those on the screen, when the list is drawn again. */
const BELOW = 40;

export class TranslationView {
  readonly history = new TrHistory();
  private visible = false;
  private pending = false;
  private lang = '';
  private filter: TrFilter = 'all';
  private shown = CHUNK;
  /** The paragraph whose field had the focus last (commands from the palette act on it). */
  private lastRow: string | null = null;
  /** A machine translation is running (one at a time). */
  private busy = false;
  /** Bumped by another project: an answer arriving for the previous one is dropped. */
  private gen = 0;

  constructor(
    private root: HTMLElement,
    private host: TranslationViewHost,
    private bar?: HTMLElement,
  ) {
    root.classList.add('translation');
    root.addEventListener('keydown', (e) => this.onKey(e));
    root.addEventListener('focusin', (e) => {
      const row = (e.target as Element | null)?.closest?.<HTMLElement>('.tr-row');
      if (row?.dataset.id) this.lastRow = row.dataset.id;
      // Another field while a redraw waits, or one whose original changed under the caret (a collaborator's change):
      // it shows the project's text before typing.
      if (row && e.target instanceof HTMLTextAreaElement && (this.pending || row.dataset.orig !== this.blockNow(row.dataset.id!)?.text)) this.syncRow(row, e.target);
    });
    bar?.addEventListener('keydown', (e) => this.onKey(e));
    // Keys pressed outside the workspace's fields while it is shown (the page after Alt+0).
    document.addEventListener('keydown', (e) => this.onPageKey(e));
    root.addEventListener('focusout', () =>
      setTimeout(() => {
        // The palette open over a field counts as typing there (src/focusreturn.ts, #535).
        const left = () => {
          const a = typingTarget();
          return !a || !this.root.contains(a) || !a.matches('textarea');
        };
        if (!left()) return;
        this.history.seal();
        if (this.pending) this.refresh();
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
    this.gen++;
    this.history.clear();
    this.lang = '';
    this.shown = CHUNK;
    this.lastRow = null;
    if (this.visible) this.render();
  }

  setVisible(v: boolean) {
    const was = this.visible;
    this.visible = v;
    if (!v) return;
    this.render();
    // Shown by Alt+0 / the switcher: „Další k překladu“ takes the focus (Enter starts; no field is typed into by surprise).
    const a = document.activeElement;
    if (!was && (!a || a === document.body || !(a as HTMLElement).isConnected || (a as HTMLElement).offsetParent === null)) {
      ((this.bar ?? this.root).querySelector<HTMLElement>('.tr-next') ?? this.root.querySelector<HTMLElement>('.tr-text'))?.focus();
    }
  }

  get isVisible() {
    return this.visible;
  }

  /** Data changed elsewhere (sync, the Editor): shown at once, what has the focus stays as it is (#696, D-246). */
  refresh() {
    if (!this.visible) return;
    this.pending = true;
    // Never under the button being pressed or an open menu.
    afterClick(() => this.pending && this.visible && this.render(true));
  }

  /** Read-only switched (another device's lock, a shared project's role): the fields follow at once. */
  setReadOnly(ro: boolean) {
    this.root.classList.toggle('read-only', ro);
    for (const ta of this.root.querySelectorAll<HTMLTextAreaElement>('.tr-text')) ta.readOnly = ro;
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('.tr-done')) b.disabled = ro;
  }

  /** The status bar's summary: how far the translation is. */
  statusText(): string {
    const p = this.host.project();
    const g = progress(p, this.language);
    if (!g.total) return `Překlad – ${langLabel(this.language)}`;
    return `${langLabel(this.language)}: přeloženo ${g.done} z ${g.total} ${g.total === 1 ? 'odstavce' : 'odstavců'}${g.stale ? ` · ${g.stale} se změněným originálem` : ''}`;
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
    // (f's result is the caller's: setTranslation's 'full' is read there.)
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
    const l = this.language;
    // The fingerprint of the original the row shows (a collaborator's change meanwhile keeps it „changed“).
    const b = { id, text: row.dataset.orig ?? this.blockNow(id)?.text ?? '' };
    const saved = () => trMap(this.host.project(), l).get(id)?.text ?? '';
    if (this.host.readOnly()) {
      ta.value = saved();
      ta.readOnly = true;
      return this.host.say('Projekt je teď jen pro čtení – překlad se neuložil.');
    }
    let r = false as boolean | 'full';
    this.edit([trId(l, id)], (p) => (r = setTranslation(p, l, b, ta.value)), `t:${l}:${id}`);
    if (r === 'full') {
      ta.value = saved();
      this.host.say(TR_FULL_MSG);
    }
    this.updateRow(row);
  }

  /** A drawn row brought up to the project (the original, the translation, its state) – before it is typed into. */
  private syncRow(row: HTMLElement, ta: HTMLTextAreaElement) {
    const id = row.dataset.id!;
    const b = this.blockNow(id);
    if (!b) return;
    row.dataset.orig = b.text;
    const src = row.querySelector<HTMLElement>('.tr-src');
    if (src) src.textContent = b.text;
    const t = trMap(this.host.project(), this.language).get(id)?.text ?? '';
    if (ta.value !== t) ta.value = t;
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
    const count = langIds(this.host.project(), l).length;
    if (!count) return this.host.say(`Projekt nemá překlad do jazyka ${langLabel(l)}.`);
    const ok = await ask(`Smazat celý překlad do jazyka ${langLabel(l)} (${count} ${count === 1 ? 'odstavec' : count < 5 ? 'odstavce' : 'odstavců'})? Originál scénáře se nemění. Vrátíte ho jedním Zpět.`, { ok: 'Smazat překlad', cancel: 'Zrušit' }).catch(() => false);
    if (!ok || this.host.readOnly()) return;
    this.history.seal();
    let n = 0;
    // The records as they are now (a collaborator's added meanwhile too – Zpět brings back every one deleted).
    this.edit(langIds(this.host.project(), l), (p) => (n = deleteLang(p, l)));
    this.render();
    if (n) this.host.say(`Překlad do jazyka ${langLabel(l)} smazán. Vrátíte ho přes Zpět (Ctrl+Z).`);
  }

  // ------------------------------------------------------------------ machine translation (D-196)

  /**
   * The part of the script a paragraph is in – a scene by its heading's id, the paragraphs before the first
   * scene, or the whole script without scenes; none given = the scene with something to translate first.
   */
  private sceneOf(at: string | undefined): { ref: string; label: string } | null {
    const p = this.host.project();
    const scenes = this.host.scenes();
    if (!scenes.length) return p.blocks.length ? { ref: '', label: 'celý scénář' } : null;
    const i = at ? p.blocks.findIndex((b) => b.id === at) : -1;
    if (i >= 0 && i < scenes[0].start) return { ref: ':intro', label: 'úvod před první scénou' };
    const hit = i >= 0 ? scenes.find((s) => i >= s.start && i < s.end) : undefined;
    const s = hit ?? scenes.find((x) => sceneWork(p, x, this.language, false).items.length) ?? scenes[0];
    return { ref: s.id, label: `scéna ${s.label}` };
  }

  /** The blocks of a part (`sceneOf`) as the script has them now (a collaborator may have moved them); null = gone. */
  private rangeOf(ref: string): { start: number; end: number } | null {
    const p = this.host.project();
    const scenes = this.host.scenes();
    if (ref === '') return scenes.length ? null : { start: 0, end: p.blocks.length };
    if (ref === ':intro') return scenes.length ? { start: 0, end: scenes[0].start } : null;
    const s = scenes.find((x) => x.id === ref);
    return s ? { start: s.start, end: s.end } : null;
  }

  /**
   * „Přeložit scénu strojově“: the scene of the paragraph with the focus goes to the chosen service (desktop,
   * the user's own key in the keychain), after a dialog naming the service, the scene and how much text; only
   * the paragraphs the dialog counted are sent; the answers come back as one step of Zpět.
   */
  async machineTranslate(at: string | undefined = this.lastRow ?? undefined) {
    if (!isTauri()) return this.host.say('Strojový překlad je v aplikaci pro Windows – na webu ho zatím nejde použít. Ručně překládat můžete i tady.');
    if (this.host.readOnly()) return this.host.say('Projekt je teď jen pro čtení.');
    if (this.busy) return this.host.say('Strojový překlad už běží.');
    // The project this run is for: any wait (the key, the dialog, the service) may see another one opened.
    const gen = this.gen;
    // (Its key may change meanwhile – saved, renamed, shared: still the same project, #591.)
    const project = this.host.project();
    const same = () => gen === this.gen && project === this.host.project();
    const l = this.language;
    const src = this.host.sourceLang();
    if (l.split('-')[0] === src.split('-')[0]) return this.host.say(`Jazyk překladu je stejný jako jazyk scénáře (${langLabel(src)}).`);
    const scene = this.sceneOf(at);
    if (!scene) return this.host.say('Scénář zatím nemá text k překladu – napište ho v Editoru (Alt+1).');
    this.busy = true;
    try {
      let provider = mtProvider();
      const ready = await this.keyReady(provider);
      if (ready === 'error') return;
      if (ready === 'no') {
        if (!(await this.mtSetup())) return;
        provider = mtProvider();
        if ((await this.keyReady(provider)) !== 'yes') return;
      }
      if (!same()) return this.host.say('Mezitím se otevřel jiný projekt – nic se neodeslalo.');
      if (!mtLang(provider, src, 'source') || !mtLang(provider, l, 'target')) return this.host.say(mtErrorText('rejected', provider));
      const range0 = this.rangeOf(scene.ref);
      if (!range0) return this.host.say('Scéna se mezitím změnila – zkuste to znovu.');
      const p0 = this.host.project();
      const all = sceneWork(p0, range0, l, true);
      const todo = sceneWork(p0, range0, l, false);
      if (!all.items.length) return this.host.say(all.tooLong ? `V části „${scene.label}“ jsou jen odstavce příliš dlouhé pro jeden požadavek (přes 30 000 znaků) – přeložte je ručně.` : `V části „${scene.label}“ není text k překladu.`);
      const key = this.host.projectKey();
      const choice = await mtConfirm({ provider, scene: scene.label, from: langLabel(src), to: langLabel(l), todo, all, consent: hasConsent(key, provider), remember: !!key });
      if (!choice) return;
      if (!same()) return this.host.say('Mezitím se otevřel jiný projekt – nic se neodeslalo.');
      if (this.host.readOnly()) return this.host.say('Projekt je mezitím jen pro čtení – nic se neodeslalo.');
      // Only what the dialog counted (by id), as the script has it now; more text than it said = asked again.
      const shown = choice.overwrite ? all : todo;
      const allowed = new Set(shown.items.map((x) => x.id));
      const range = this.rangeOf(scene.ref);
      const items = range ? sceneWork(this.host.project(), range, l, choice.overwrite).items.filter((x) => allowed.has(x.id)) : [];
      if (!items.length) return this.host.say(`V části „${scene.label}“ už není co přeložit.`);
      if (items.reduce((n, x) => n + [...x.text].length, 0) > shown.chars) return this.host.say('Scéna se mezitím změnila – zkuste to znovu, dialog ukáže, co odejde.');
      if (choice.consent) setConsent(this.host.projectKey(), provider, true);
      // The translations as sent: one changed while waiting (by hand, a collaborator) is kept.
      const sent = sentState(this.host.project(), l, items);
      this.root.classList.add('tr-busy');
      this.host.say(`Překládám (${mtLabel(provider)}): ${scene.label}, ${items.length} ${plural(items.length, 'odstavec', 'odstavce', 'odstavců')}…`);
      const got = await translateItems(items, provider, src, l, this.host.mtCall ?? appCall, (i, n) => n > 1 && this.host.say(`Překládám (${mtLabel(provider)}): část ${i + 1} z ${n}…`));
      if (!same()) return this.host.say('Mezitím se otevřel jiný projekt – strojový překlad se nepoužil.');
      if (this.host.readOnly()) return this.host.say('Projekt je mezitím jen pro čtení – strojový překlad se nepoužil.');
      this.history.seal();
      let r = 0 as number | 'full';
      this.edit(items.map((x) => trId(l, x.id)), (p) => (r = applyMt(p, l, items, got, choice.overwrite, sent)));
      this.history.seal();
      this.render();
      if (r === 'full') this.host.say(TR_FULL_MSG);
      else this.host.say(r ? `Strojově ${plural(r, 'přeložen', 'přeloženy', 'přeloženo')} ${r} ${plural(r, 'odstavec', 'odstavce', 'odstavců')} (${mtLabel(provider)}). Zpět (Ctrl+Z) vrátí celý překlad scény.` : 'Strojový překlad nic nezměnil.');
    } catch (e) {
      this.host.say(mtErrorText(asMtError(e).code, mtProvider()));
    } finally {
      this.busy = false;
      this.root.classList.remove('tr-busy');
    }
  }

  /** Whether the keychain has the key (a keychain error is said, false). */
  private async keyReady(provider: MtProvider): Promise<'yes' | 'no' | 'error'> {
    try {
      return (await secretStore().has('translate')) ? 'yes' : 'no';
    } catch (e) {
      this.host.say(e instanceof SecretError ? e.message : mtErrorText('no-key', provider));
      return 'error';
    }
  }

  /** „Strojový překlad – služba a klíč“: the service and its key (into the keychain, never back); true = a key is set. */
  async mtSetup(): Promise<boolean> {
    if (!isTauri()) {
      this.host.say('Strojový překlad je v aplikaci pro Windows – na webu ho zatím nejde použít.');
      return false;
    }
    const store = secretStore();
    const had = await store.has('translate').catch(() => false);
    const r = await mtKeyDialog(mtProvider(), had);
    if (!r) return false;
    try {
      if (r.action === 'delete') {
        await store.remove('translate');
        this.host.say('Klíč pro strojový překlad je smazaný z tohoto zařízení.');
        return false;
      }
      if (r.key) await store.set('translate', r.key);
      setMtProvider(r.provider);
      this.host.say(`Strojový překlad: ${mtLabel(r.provider)}${r.key ? ', klíč uložený v systémové klíčence tohoto zařízení' : ''}.`);
      return true;
    } catch (e) {
      this.host.say(e instanceof SecretError ? e.message : 'Klíč se nepodařilo uložit.');
      return false;
    }
  }

  /** The consent of this project (on this device) withdrawn: the next machine translation asks again. */
  mtForget() {
    const key = this.host.projectKey();
    for (const x of MT_PROVIDERS) setConsent(key, x.id, false);
    this.host.say('Před dalším strojovým překladem tohoto projektu se aplikace znovu zeptá na souhlas.');
  }

  /** The next paragraph to translate after the one with the focus (round); false = everything is translated. */
  next(): boolean {
    const p = this.host.project();
    const todo = trRows(p, this.language, 'todo');
    if (!todo.length && !trRows(p, this.language).length) {
      this.host.say('Scénář zatím nemá text k překladu – napište ho v Editoru (Alt+1).');
      return false;
    }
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
      { label: 'Přeložit scénu strojově…', disabled: this.host.readOnly(), action: () => void this.machineTranslate() },
      { label: 'Strojový překlad – služba a klíč…', action: () => void this.mtSetup() },
      { label: 'Strojový překlad: znovu se ptát na souhlas (tento projekt)', disabled: !MT_PROVIDERS.some((x) => hasConsent(this.host.projectKey(), x.id)), action: () => this.mtForget() },
      { label: '', separator: true },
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
    const ta = row.querySelector<HTMLTextAreaElement>('.tr-text');
    if (ta && stale) {
      if (state === 'stale') ta.setAttribute('aria-describedby', stale.id);
      else ta.removeAttribute('aria-describedby');
    }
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

    const mt = btn('btn tr-mt', 'Přeložit strojově…', isTauri() ? 'Přeložit scénu u kurzoru strojově – DeepL nebo Google s vaším klíčem; před odesláním se zeptá' : 'Strojový překlad je v aplikaci pro Windows');
    mt.addEventListener('click', () => void this.machineTranslate());

    const exp = btn('btn tr-export', 'Exportovat…', `Exportovat nebo vytisknout přeložený scénář (PDF, Final Draft, Fountain, text)`);
    exp.addEventListener('click', () => this.host.exportTranslation(this.language));

    const more = btn('btn tr-more', '⋯', 'Další akce překladu');
    more.setAttribute('aria-haspopup', 'menu');
    more.addEventListener('click', () => {
      const r = more.getBoundingClientRect();
      showContextMenu(r.left, r.bottom + 4, this.menu(), { opener: more });
    });
    // Reading a translation, choosing its language and exporting it are never refused – only the fields are read-only.
    return [label, filter, next, mt, exp, more];
  }

  /** The device's spelling check for a translation into `l` (#506): only in the device check's own language. */
  private spell(l: string): boolean {
    return trSpellcheck(l, deviceSpellLang());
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
    text.dir = 'auto';
    orig.append(go, text);

    const cell = h('div', 'tr-cell');
    const ta = h('textarea', 'tr-text');
    ta.value = r.tr?.text ?? '';
    ta.lang = l;
    ta.dir = isRtl(l) ? 'rtl' : 'auto';
    // The device's check only in its own languages (#506): never a Czech check over another language.
    setSpellcheck(ta, this.spell(l));
    ta.rows = Math.max(1, Math.min(12, r.block.text.split('\n').length));
    ta.readOnly = ro;
    ta.maxLength = TRANSLATION_TEXT_MAX;
    ta.setAttribute('aria-label', `Překlad – ${ELEMENT_LABELS[r.block.type]}: ${iso(r.block.text.length > 60 ? `${clipText(r.block.text, 60)}…` : r.block.text)}`);
    ta.title = `${TR_KEYS.next}: další k překladu · ↑ ↓ na kraji pole: sousední odstavec`;
    ta.addEventListener('input', () => this.typed(row, ta));
    const now = () => (this.blockNow(r.block.id) ? (trMap(this.host.project(), l).get(r.block.id)?.text ?? '') : undefined);
    followProject(fieldPlace(ta, 'tr', trId(l, r.block.id), 'text'), now, () => this.updateRow(row), { start: ta.value });
    const stale = h('div', 'tr-stale');
    stale.id = `tr-stale-${++staleIds}`;
    stale.setAttribute('role', 'note');
    if (r.state === 'stale') ta.setAttribute('aria-describedby', stale.id);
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

  /** `around` = a change from elsewhere: what has the focus stays, all around it is drawn again (when it can't be, later). */
  private render(around = false) {
    this.pending = false;
    const ro = this.host.readOnly();
    const p = this.host.project();
    const l = this.language;
    const src = this.host.sourceLang();
    const f = document.activeElement instanceof HTMLElement && (this.root.contains(document.activeElement) || this.bar?.contains(document.activeElement)) ? document.activeElement : null;
    const back = f ? { id: f.closest<HTMLElement>('.tr-row')?.dataset.id, label: f.getAttribute('aria-label'), sel: f instanceof HTMLTextAreaElement ? [f.selectionStart, f.selectionEnd] : null } : null;
    const seen = this.root.scrollTop > 0 ? seenItems(this.root, '.tr-row').map((x) => x.dataset.id) : [];
    const heights = holdHeights(this.root, '.tr-row');
    const scroll = holdScroll(this.root, '', '.tr-row');
    // The paragraph being translated: it stays in the list also when the filter would leave it out by now.
    const a = around ? typingTarget() : null;
    const at = a instanceof HTMLTextAreaElement && this.root.contains(a) ? a.closest<HTMLElement>('.tr-row') : null;
    const atOrig = at?.dataset.orig;

    const tools = this.renderBar(p);

    const head = h('div', 'tr-head');
    const trCol = h('div', 'tr-col', `Překlad – ${langLabel(l)}`);
    if (!this.spell(l)) trCol.append(h('span', 'tr-spell-off muted', trSpellOff(l, deviceSpellLang())));
    head.append(h('div', 'tr-col', `Originál – ${langLabel(src)}`), trCol);
    const list = h('div', 'tr-list');
    list.setAttribute('role', 'list');
    list.setAttribute('aria-label', `Odstavce scénáře a jejich překlad do jazyka ${langLabel(l)}`);
    let rows = trRows(p, l, this.filter);
    if (at && !rows.some((r) => r.block.id === at.dataset.id)) {
      const ids = new Set([...rows.map((r) => r.block.id), at.dataset.id]);
      rows = trRows(p, l).filter((r) => ids.has(r.block.id));
    }
    const shown = this.shown;
    // (Never fewer than down to it: paragraphs may have been added above.)
    if (at) this.shown = Math.max(this.shown, rows.findIndex((r) => r.block.id === at.dataset.id) + 1);
    // Nor fewer than down to what is on the screen: it stays there (another language, paragraphs added above – #713).
    if (seen.length) {
      const places = new Map(rows.map((r, i) => [r.block.id, i]));
      const last = Math.max(...seen.map((id) => places.get(id!) ?? -1));
      if (last >= 0) this.shown = Math.max(this.shown, last + 1 + BELOW);
    }
    const scenes = new Map(this.host.scenes().map((s) => [s.id, s]));
    for (const r of rows.slice(0, this.shown)) list.append(this.renderRow(r, scenes.get(r.block.id), ro, src, l));
    const body: HTMLElement[] = [head, list];
    if (!rows.length) {
      const all = trRows(p, l);
      body.push(h('p', 'sn-empty', !all.length ? 'Scénář zatím nemá text k překladu – napište ho v Editoru (Alt+1).' : this.filter === 'stale' ? 'Žádný přeložený odstavec nemá změněný originál.' : `Všechny odstavce jsou přeložené (${langLabel(l)}).`));
    } else if (rows.length > this.shown) body.push(h('p', 'tr-more-rows muted', `Další odstavce se ukážou při posunu dolů (${rows.length - this.shown}).`));

    const bar = h('div', 'tr-tools');
    bar.append(...tools);
    const fresh = h('div');
    fresh.append(...(this.bar ? [] : [bar]), ...body);
    if (around) {
      const home = () => focusView(this.root, 'Překlad');
      if (this.bar) redrawBar(this.bar, bar, home);
      this.pending = !redrawKeeping(this.root, fresh, home);
      if (this.pending) this.shown = shown; // (nothing was drawn: `more()` goes on from what is there)
      // What is typed on still belongs to the original it was begun for: the paragraph stays marked as changed.
      if (at?.isConnected && atOrig !== undefined) at.dataset.orig = atOrig;
    } else {
      this.bar?.replaceChildren(...tools);
      this.root.replaceChildren(...fresh.childNodes);
    }
    this.root.classList.toggle('read-only', ro);
    if (!this.pending) heights(); // (before the place: it is measured from them)
    scroll();
    if (!around && back && !(document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement))) {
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
    const p = this.host.project();
    // Appended, never drawn again: a field being typed in keeps its focus and text. What is left is what the filter has
    // after the last drawn paragraph, by the script's order – never by counts: the drawn rows may have left the filter
    // since (translated – the last one too), and a collaborator may have changed the script (#718). While a redraw waits
    // (`pending`), paragraphs added above or moved wait for it.
    let last = -1;
    for (let x = list.lastElementChild as HTMLElement | null; x && last < 0; x = x.previousElementSibling as HTMLElement | null) {
      const id = x.dataset.id;
      last = p.blocks.findIndex((b) => b.id === id);
    }
    let left = trRows(p, this.language, this.filter).filter((r) => r.index > last);
    if (left.length) {
      const drawn = new Set(Array.from(list.children, (x) => (x as HTMLElement).dataset.id));
      left = left.filter((r) => !drawn.has(r.block.id)); // (moved meanwhile: never twice)
      const scenes = new Map(this.host.scenes().map((s) => [s.id, s]));
      const ro = this.host.readOnly();
      const src = this.host.sourceLang();
      const next = left.slice(0, CHUNK);
      for (const r of next) list.append(this.renderRow(r, scenes.get(r.block.id), ro, src, this.language));
      this.shown = drawn.size + next.length;
      left = left.slice(CHUNK);
    }
    const note = this.root.querySelector<HTMLElement>('.tr-more-rows');
    if (note) {
      note.textContent = `Další odstavce se ukážou při posunu dolů (${left.length}).`;
      note.hidden = !left.length;
    }
  }
}

/** Fills the export dialog's „Text scénáře“ choice: the original and the project's translations (hidden when it has none). */
export function fillTextLangs(select: HTMLSelectElement, p: Project, source: string, chosen: string) {
  const langs = langsOf(p);
  select.replaceChildren(opt(`Originál (${langLabel(source)})`, ''));
  for (const l of langs) {
    const g = progress(p, l);
    select.append(opt(`Překlad – ${langLabel(l)} (${g.done} z ${g.total} ${g.total === 1 ? 'odstavce' : 'odstavců'})`, l));
  }
  select.value = langs.includes(chosen) ? chosen : '';
  const label = select.closest<HTMLElement>('label');
  if (label) label.hidden = !langs.length;
}

const plural = (n: number, one: string, few: string, many: string) => (n === 1 ? one : n >= 2 && n <= 4 ? few : many);

/** A modal form (the app's dialog look): resolves with `read()` on the confirming button, null on Zrušit / Esc. */
function formDialog<T>(cls: string, title: string, body: HTMLElement[], ok: string, read: (submitter: HTMLElement | null) => T | null, extra?: HTMLButtonElement, focus?: HTMLElement): Promise<T | null> {
  return new Promise((resolve) => {
    const d = h('dialog', `prompt-dialog ${cls}`);
    d.setAttribute('aria-label', title);
    let result: T | null = null;
    const form = h('form');
    form.method = 'dialog';
    const actions = h('div', 'dlg-actions');
    const cancel = btn('btn', 'Zrušit');
    cancel.addEventListener('click', () => d.close());
    const okBtn = h('button', 'btn primary', ok);
    okBtn.type = 'submit';
    // The extra action (Smazat klíč) is no submit button: Enter in a field submits with the first one – the
    // confirming one, never a deletion.
    if (extra) {
      extra.addEventListener('click', () => {
        result = read(extra);
        d.close();
      });
      actions.append(extra);
    }
    actions.append(cancel, okBtn);
    form.append(h('h2', '', title), ...body, actions);
    if (!focus) describeDialog(d, body.filter((x) => x.tagName === 'P')); // what is sent and the consent: the focus is past it
    d.append(form);
    document.body.append(d);
    form.addEventListener('submit', (e) => {
      const by = (e as SubmitEvent).submitter;
      if (by === okBtn) result = read(by);
      if (by === okBtn && result === null) e.preventDefault(); // not ready (an empty key): stays open
    });
    d.addEventListener('close', () => {
      d.remove();
      resolve(result);
    });
    d.showModal();
    // „Zrušit“ first (Enter on a checkbox would send the text) unless a field is to be filled in.
    (focus ?? cancel).focus();
  });
}

function check(label: string, on: boolean): [HTMLLabelElement, HTMLInputElement] {
  const l = h('label', 'check');
  const i = h('input');
  i.type = 'checkbox';
  i.checked = on;
  l.append(i, document.createTextNode(` ${label}`));
  return [l, i];
}

/**
 * Before sending: which service, which scene, how many paragraphs and characters go out, from and to which
 * language; „Přepsat i hotové překlady“; the first time in a project (per service) the consent itself.
 */
function mtConfirm(o: { provider: MtProvider; scene: string; from: string; to: string; todo: ReturnType<typeof sceneWork>; all: ReturnType<typeof sceneWork>; consent: boolean; remember: boolean }): Promise<{ overwrite: boolean; consent: boolean } | null> {
  const s = mtLabel(o.provider);
  const what = h('p', 'tr-mt-what');
  const say = (w: ReturnType<typeof sceneWork>) =>
    (what.textContent = w.items.length
      ? `Odejde ${w.items.length} ${plural(w.items.length, 'odstavec', 'odstavce', 'odstavců')} (${w.chars.toLocaleString('cs')} znaků) – ${o.scene}, z jazyka ${o.from} do jazyka ${o.to}.`
      : 'Nic k odeslání – všechno v této části je přeložené (pro nový překlad zaškrtněte Přepsat i hotové).');
  say(o.todo);
  const body: HTMLElement[] = [h('p', '', `Text přeloží služba ${s} na vašem účtu s vaším klíčem.`), what];
  const [owLabel, ow] = check(`Přepsat i hotové překlady (${o.all.done})`, false);
  ow.addEventListener('change', () => say(ow.checked ? o.all : o.todo));
  if (o.all.done) body.push(owLabel);
  const long = o.all.tooLong;
  if (long) body.push(h('p', 'muted', `${long} ${plural(long, 'odstavec je', 'odstavce jsou', 'odstavců je')} na jeden požadavek příliš ${plural(long, 'dlouhý', 'dlouhé', 'dlouhých')} – zůstanou k ručnímu překladu.`));
  if (!o.consent) {
    body.push(h('p', 'tr-mt-consent', `Souhlas: odeslaný text zpracuje ${s} podle svých podmínek; u bezplatných tarifů ho služba může uchovávat a používat ke zlepšování svých služeb – u důvěrného scénáře zvažte placený tarif. Posílá se jen text odstavců této části (bez poznámek, názvu a údajů projektu), nic se neposílá samo. Nad bezplatný limit může služba účtovat poplatky podle vašeho účtu.`));
    if (o.remember) body.push(h('p', 'muted', 'Souhlas si toto zařízení pamatuje u tohoto projektu (zrušíte ho v Překlad › ⋯). Spolupracovníci souhlasí každý sám.'));
  }
  return formDialog('tr-mt-dialog', 'Přeložit strojově', body, o.consent ? 'Přeložit' : 'Souhlasím a přeložit', () => ((ow.checked ? o.all : o.todo).items.length ? { overwrite: ow.checked, consent: !o.consent } : null));
}

/** The service and its key: the key goes straight into the keychain (never shown back – only „uložený“). */
function mtKeyDialog(current: MtProvider, hasKey: boolean): Promise<{ action: 'save' | 'delete'; provider: MtProvider; key: string } | null> {
  const sel = h('select', 'bible-input');
  for (const x of MT_PROVIDERS) sel.append(opt(x.label, x.id));
  sel.value = current;
  const selLabel = h('label', '', 'Služba ');
  selLabel.append(sel);
  const help = h('p', 'muted');
  const input = h('input', 'bible-input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.maxLength = 200;
  const keyLabel = h('label', '', 'Klíč API ');
  keyLabel.append(input);
  const state = h('p', 'muted');
  const update = () => {
    const p = sel.value as MtProvider;
    help.textContent = MT_PROVIDERS.find((x) => x.id === p)?.keyHelp ?? '';
    // A key belongs to one service: another service needs its own.
    const keep = hasKey && p === current;
    input.placeholder = keep ? 'uložený – nový jen pro výměnu' : 'vložte klíč';
    state.textContent = keep ? 'Klíč je uložený v systémové klíčence tohoto zařízení. Zpět se nezobrazuje.' : 'Klíč se uloží jen do systémové klíčenky tohoto zařízení (Správce pověření Windows) – ne do projektu, nastavení ani cloudu, a se spolupracovníky se nesdílí.';
  };
  sel.addEventListener('change', update);
  update();
  const del = hasKey ? btn('btn danger', 'Smazat klíč') : undefined;
  return formDialog('tr-mt-dialog', 'Strojový překlad – služba a klíč', [selLabel, help, keyLabel, state], 'Uložit', (by) => {
    const provider = sel.value as MtProvider;
    if (del && by === del) return { action: 'delete', provider, key: '' };
    const key = input.value.trim();
    if (!key && !(hasKey && provider === current)) {
      input.focus();
      return null;
    }
    if (key && !validSecret('translate', key)) {
      state.textContent = 'Klíč nemá správný tvar (8–200 znaků bez mezer a diakritiky) – zkontrolujte, že je vložený celý.';
      announce(state.textContent);
      input.focus();
      return null;
    }
    return { action: 'save', provider, key };
  }, del, input);
}
