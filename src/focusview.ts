/**
 * Režim soustředění (#343, D-167): the Editor without the bars and panels. The global bar, the context
 * bar, the status bar with the scene panel and the open side panels are hidden; the pointer at an edge of
 * the window shows what is there for a while (over the text – the script never moves), Esc ends the mode.
 * „Jen piš dál“ hides and locks the earlier text (the lock itself is the editor's, focusmode.ts).
 *
 * Only on this device and only while the app runs (D-167 Q3 a): nothing of it goes into the project.
 * Messages (saving errors, conflicts, the lock of the project) are outside the hidden parts – always seen.
 */
import { edgeAt, escAction, PEEK_HIDE_MS, SIDE_DWELL_MS, statusAlert, type Edge } from './focusmode';
import { registerCommands } from './commands';
import { registerHelpTopic } from './helptopics';
import { getSetting, setSetting } from './settings';
import { applyIcons } from './icons';

export const FOCUS_KEY = 'Ctrl+Shift+F';

export interface FocusHost {
  readonly editor: {
    setWriteLock(on: boolean): void;
    readonly writeLocked: boolean;
    restoreCaret(): boolean;
    /** The paragraph with the caret stays where it is on the screen while `f` changes what is around the text (#794). */
    keepPlace(f: () => void): void;
  };
  /** The Editor alone is on screen (not the Beat Board with the script beside it). */
  inEditor(): boolean;
  /** The project can't be edited here (a viewer, a newer app's project, another window's lock). */
  readOnly(): boolean;
  /** A message in the notice bar (always seen); `stay` = until closed. */
  say(msg: string, stay?: boolean): void;
}

/** The statuses in the global bar whose errors are said while it is hidden (D-167: never lost unseen). */
const STATUSES = ['save-status', 'sync-status'] as const;
/** Bars above the page: another window's lock (D-071), the Drive trash (D-260), a newer version on Drive (D-272). */
const BANNERS = ['lock-banner', 'trash-banner', 'news-banner'] as const;

/** The side panels and the edge each shows at (D-088: ScriptNotes on the left, the others on the right). */
const PANELS: readonly (readonly [string, Edge])[] = [
  ['notes-panel', 'left'],
  ['breakdown-panel', 'right'],
  ['check-panel', 'right'],
  ['alts-panel', 'right'],
  ['stash-panel', 'right'],
  ['spell-panel', 'right'],
  ['conflicts-panel', 'right'],
];
/** The room between the corner's buttons and a panel. */
const GAP = 8;
const EDGES: readonly Edge[] = ['top', 'bottom', 'left', 'right'];

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export class FocusView {
  private on = false;
  /** Edges shown now (one by the pointer, all by the touch button). */
  private peeks = new Set<Edge>();
  private hideTimer = 0;
  /** Shown by the touch button: stays until tapped away (no pointer leaves it). */
  private pinned = false;
  /** The full screen was turned on by the mode (and is turned off with it). */
  private ownFullscreen = false;
  private float: HTMLElement | null = null;
  /** Panels, the chat, the find bar and the buttons shown, hidden or of another size: placed again (only while the mode is on). */
  private sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.on && this.place());
  private kwBtn: HTMLButtonElement | null = null;
  private barsBtn: HTMLButtonElement | null = null;
  /** The side edge the pointer rests at, and its timer (SIDE_DWELL_MS). */
  private edgeWait: Edge | null = null;
  private edgeTimer = 0;
  /** The error text said last per status (said once, again when it changes). */
  private alerted = new Map<string, string>();

  constructor(
    private host: FocusHost,
    private app: HTMLElement = document.getElementById('app')!,
    private button: HTMLElement | null = document.getElementById('btn-focus'),
  ) {
    document.addEventListener('pointermove', (e) => this.onPointer(e), { passive: true });
    window.addEventListener('resize', () => this.on && this.place());
    document.addEventListener('focusin', () => {
      this.keepIfFocused();
      if (this.on) this.place(); // (the find bar or the chat opened for the first time)
    });
    document.addEventListener('focusout', () => queueMicrotask(() => this.keepIfFocused()));
    // A tap into the script hides the bars shown by the touch button.
    document.getElementById('editor-view')?.addEventListener('pointerdown', () => {
      if (this.peeks.size) this.hidePeek();
    });
    // Typing quiets the corner's buttons; moving the pointer or a touch brings them back.
    document.getElementById('script')?.addEventListener('input', () => this.float?.classList.add('quiet'));
    document.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch') this.float?.classList.remove('quiet');
    }, { passive: true });
    // Another workspace (Alt+N, Ctrl+E, the switcher) ends the mode: it is the Editor's.
    new MutationObserver(() => {
      if (this.on && !this.host.inEditor()) this.exit();
    }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
    // A tucked panel closed meanwhile (another took its place) is not tucked any more: opened again, it shows.
    const panels = new MutationObserver((list) => {
      for (const m of list) {
        const p = m.target as HTMLElement;
        if (p.hidden) p.classList.remove('focus-tucked');
      }
      if (this.on) this.place();
    });
    for (const [id] of PANELS) {
      const p = document.getElementById(id);
      if (p) panels.observe(p, { attributes: true, attributeFilter: ['hidden'] });
    }
    // Saving / sending errors: their status is in the hidden global bar – said in the notice bar instead.
    const statuses = new MutationObserver(() => this.checkAlerts());
    for (const id of STATUSES) {
      const el = document.getElementById(id);
      if (el) statuses.observe(el, { attributes: true, attributeFilter: ['data-state', 'hidden'], childList: true, characterData: true, subtree: true });
    }
    // The bar of another window's lock (D-071) is above the page: the corner's buttons and panels stay below it.
    for (const id of BANNERS) {
      const banner = document.getElementById(id);
      if (banner) new MutationObserver(() => this.on && this.place()).observe(banner, { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true }); // a longer text is higher
    }
    registerCommands([
      { id: 'focus.toggle', label: 'Režim soustředění', group: 'Zobrazení', keys: FOCUS_KEY, keywords: 'focus bez rušení skrýt lišty panely zen', when: { views: ['editor'] }, enabled: () => this.host.inEditor(), run: () => this.toggle() },
      { id: 'focus.exit', label: 'Ukončit režim soustředění', group: 'Zobrazení', keys: 'Esc', keywords: 'focus', enabled: () => this.on, run: () => this.exit() },
      { id: 'focus.keepWriting', label: 'Jen piš dál (zapnout / vypnout)', group: 'Psaní', keywords: 'drunk mode psát dopředu skrýt zamknout dřívější text soustředění', when: { views: ['editor'], write: true }, enabled: () => this.host.inEditor(), run: () => this.toggleKeepWriting() },
      {
        id: 'focus.fullscreen',
        label: 'Režim soustředění na celou obrazovku (zapnout / vypnout)',
        group: 'Zobrazení',
        keywords: 'fullscreen celá obrazovka soustředění',
        run: () => {
          const v = getSetting('focusFullscreen') === 'on' ? 'off' : 'on';
          const stored = setSetting('focusFullscreen', v);
          this.host.say(`Režim soustředění ${v === 'on' ? 'přepne' : 'nepřepne'} na celou obrazovku.${stored ? '' : ' Volbu nešlo v zařízení uložit – platí do zavření aplikace.'}`);
        },
      },
    ]);
    registerHelpTopic({
      id: 'focus',
      title: 'Režim soustředění a Jen piš dál',
      keywords: 'focus zen soustředění drunk mode lišty panely celá obrazovka',
      lines: [
        `${FOCUS_KEY} nebo tlačítko s rámečkem za přiblížením v liště Editoru skryje lišty, panely a stavový řádek – zůstane jen scénář.`,
        'Myš u horního okraje ukáže lišty, u dolního stavový řádek s panelem scén, u levého a pravého otevřené panely. Tlačítko Lišty v rohu je ukáže všechny (i na dotyku a z klávesnice – Tab).',
        `Esc nebo ${FOCUS_KEY} režim ukončí; ukončí ho i přechod na jiné pracoviště. Paleta (Ctrl+K) i hledání fungují dál.`,
        'Jen piš dál (tlačítko v rohu, paleta) skryje a zamkne text nad prvkem, ve kterém píšete; předchozí prvek zůstane vidět ztlumeně. Opravovat jde jen aktuální prvek, Zpět funguje.',
        'Na celou obrazovku přepne režim, když to zapnete v Nastavení (Psaní scénáře) – jen v tomto zařízení.',
      ],
    });
  }

  get isOn(): boolean {
    return this.on;
  }

  toggle() {
    if (this.on) this.exit();
    else this.enter();
  }

  enter() {
    if (this.on) return;
    if (!this.host.inEditor()) {
      this.host.say('Režim soustředění je jen v Editoru (Alt+1).');
      return;
    }
    this.on = true;
    this.host.editor.keepPlace(() => this.show());
    if (getSetting('focusFullscreen') === 'on') void this.fullscreen(true);
    this.host.editor.restoreCaret();
  }
  private show() {
    // The open panels are tucked away: shown at their edge. A panel opened in the mode shows as usual.
    for (const [id, edge] of PANELS) {
      const p = document.getElementById(id);
      if (p && !p.hidden) {
        p.classList.add('focus-tucked');
        p.dataset.focusEdge = edge;
      }
    }
    this.app.classList.add('focus-mode');
    this.ensureFloat();
    this.float!.hidden = false;
    this.float!.classList.remove('quiet');
    this.syncButtons();
    for (const el of [this.float!, document.getElementById('toolbar')]) if (el) this.sizes?.observe(el);
    this.place();
    this.alerted.clear();
    this.checkAlerts();
  }

  exit() {
    if (!this.on) return;
    this.leave();
    if (this.host.inEditor()) this.host.editor.restoreCaret();
  }
  /** The mode ended, the focus left where it is (another workspace is coming). */
  leave() {
    if (!this.on) return;
    this.on = false;
    this.host.editor.keepPlace(() => this.hide());
    if (this.ownFullscreen) void this.fullscreen(false);
  }
  private hide() {
    clearTimeout(this.edgeTimer);
    this.edgeWait = null;
    this.hidePeek();
    if (this.host.editor.writeLocked) this.host.editor.setWriteLock(false);
    this.app.classList.remove('focus-mode');
    this.sizes?.disconnect();
    this.app.style.removeProperty('--focus-lb-h');
    for (const p of Array.from(document.querySelectorAll<HTMLElement>('[style*="--focus-drop"]'))) p.style.removeProperty('--focus-drop');
    for (const p of Array.from(document.querySelectorAll<HTMLElement>('.focus-tucked'))) {
      p.classList.remove('focus-tucked');
      delete p.dataset.focusEdge;
    }
    if (this.float) this.float.hidden = true;
    this.syncButtons();
  }

  /** „Jen piš dál“ on / off; on turns the focus mode on too. */
  toggleKeepWriting() {
    const ed = this.host.editor;
    if (ed.writeLocked) {
      ed.setWriteLock(false);
      this.syncButtons();
      this.host.editor.restoreCaret();
      this.host.say('Jen piš dál vypnuto – celý scénář je zase vidět.');
      return;
    }
    if (this.host.readOnly()) {
      this.host.say('Projekt je jen pro čtení – Jen piš dál tu nejde.');
      return;
    }
    // (In one: the bars going away move the text as well.)
    ed.keepPlace(() => {
      if (!this.on) this.enter();
      if (!this.on) return;
      ed.restoreCaret();
      ed.setWriteLock(true);
    });
    if (!this.on) return;
    this.syncButtons();
    this.host.say('Jen piš dál zapnuto – text nad prvkem, ve kterém píšete, je skrytý a zamčený.');
  }

  /** The editor ended the lock by itself (a search result or a scene in the hidden text, another project). */
  lockEnded(why: 'nav' | 'edit' | 'load') {
    this.syncButtons();
    if (!this.on) return;
    if (why === 'nav') this.host.say('Jen piš dál skončilo – přešli jste do dřívějšího textu.');
    if (why === 'edit') this.host.say('Jen piš dál skončilo – dřívější text se změnil z panelu.');
  }

  /** A saving / sending error appeared (or changed) while the bars are hidden: said, staying until closed. */
  private checkAlerts() {
    for (const id of STATUSES) {
      const el = document.getElementById(id);
      if (!el) continue;
      const state = el.hidden ? undefined : el.dataset.state;
      if (state !== 'error') {
        this.alerted.delete(id);
        continue;
      }
      const t = statusAlert(this.on, state, el.textContent ?? '', this.alerted.get(id));
      if (!t) continue;
      this.alerted.set(id, t);
      this.host.say(t, true);
    }
  }

  /**
   * The corner's buttons and the side panels start below the bars above the page, and the buttons never lie over a panel
   * shown (#781): they stand beside it, over the text – and where the window has no room for that, the panel starts below
   * them. So does the find bar, in the corner of the text. And nothing shown is under the revealed top bar.
   */
  private place() {
    const height = (id: string) => {
      const b = document.getElementById(id);
      return b && !b.hidden ? b.getBoundingClientRect().height || 0 : 0;
    };
    this.setVar('--focus-lb-h', BANNERS.reduce((n, id) => n + height(id), 0));
    if (this.peeks.size) this.setVar('--focus-tb-h', this.peeks.has('top') ? height('toolbar') : 0);
    const { float } = this;
    if (!float) return;
    const all: { el: HTMLElement; edge: Edge | null }[] = PANELS.flatMap(([id, edge]) => {
      const el = document.getElementById(id);
      return el ? [{ el, edge }] : [];
    });
    for (const el of document.querySelectorAll<HTMLElement>('.chat-panel')) all.push({ el, edge: 'right' });
    for (const el of document.querySelectorAll<HTMLElement>('.find-bar')) all.push({ el, edge: null });
    // Measured without what was set the last time – never taken away for it: a panel scrolled to its end would jump.
    const px = (el: HTMLElement, name: string) => parseFloat(el.style.getPropertyValue(name)) || 0;
    const put = (el: HTMLElement, name: string, v: number | null) => {
      const s = v === null ? '' : `${Math.round(v)}px`;
      if (el.style.getPropertyValue(name) === s) return;
      if (s) el.style.setProperty(name, s);
      else el.style.removeProperty(name);
    };
    const width = window.innerWidth;
    const f = float.getBoundingClientRect();
    const end = f.right + px(float, '--focus-rp-w'); // (in the corner)
    const shown: { el: HTMLElement; edge: Edge | null; left: number; right: number; top: number }[] = [];
    for (const { el, edge } of all) {
      this.sizes?.observe(el); // (the chat and the find bar are made later)
      if (el.hidden || (el.classList.contains('focus-tucked') && !(edge && this.peeks.has(edge)))) {
        put(el, '--focus-drop', null);
        continue;
      }
      const r = el.getBoundingClientRect();
      shown.push({ el, edge, left: r.left, right: r.right, top: r.top - px(el, '--focus-drop') });
    }
    // Those that start lower (the chat under a hidden bar) are not in the way.
    const beside = shown.filter((p) => p.top < f.bottom + GAP);
    const right = beside.filter((p) => p.edge === 'right');
    const from = Math.max(0, ...beside.filter((p) => p.edge === 'left').map((p) => p.right));
    const to = Math.min(width, ...right.map((p) => p.left));
    const move = to - from >= f.width + (width - end) + GAP ? width - to : 0;
    put(float, '--focus-rp-w', right.length ? move : null);
    // The revealed top bar lies over what is shown, too.
    const bar = this.peeks.has('top') ? height('toolbar') : 0;
    for (const p of shown) {
      const over = beside.includes(p) && p.left < end - move + GAP && p.right > end - move - f.width - GAP;
      const top = over ? f.bottom + GAP : bar;
      put(p.el, '--focus-drop', top > p.top ? top - p.top : null);
    }
  }

  /**
   * Esc, from the app's key handler after the panels had theirs: true = taken. Above it already: the
   * suggestions, the find bar and the panels (they mark the key handled), dialogs and menus.
   */
  esc(e: KeyboardEvent): boolean {
    if (e.key !== 'Escape' || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return false;
    const a = escAction({
      on: this.on,
      taken: e.defaultPrevented,
      modalOpen: !!document.querySelector('dialog[open], .ctx-menu') || document.body.classList.contains('hub-open'),
      peekFocused: this.peekHasFocus(),
    });
    if (a === 'none') return false;
    e.preventDefault();
    if (a === 'hidePeek') {
      this.hidePeek();
      this.host.editor.restoreCaret();
    } else this.exit();
    return true;
  }

  // ------------------------------------------------------------------ edges

  private onPointer(e: PointerEvent) {
    if (!this.on || e.pointerType === 'touch') return;
    this.float?.classList.remove('quiet');
    const edge = edgeAt(e.clientX, e.clientY, window.innerWidth, window.innerHeight);
    if (edge !== this.edgeWait) {
      clearTimeout(this.edgeTimer);
      this.edgeWait = null;
    }
    if (edge && this.canPeek(edge)) {
      if (edge === 'top' || edge === 'bottom') this.peek([edge]);
      else if (!(this.peeks.size === 1 && this.peeks.has(edge)) && this.edgeWait !== edge) {
        // A side panel only after a moment at the edge: passing by (the scroll bar) shows nothing.
        this.edgeWait = edge;
        this.edgeTimer = window.setTimeout(() => {
          this.edgeWait = null;
          if (this.on) this.peek([edge]);
        }, SIDE_DWELL_MS);
      } else this.cancelHide();
      return;
    }
    if (!this.peeks.size) return;
    const t = e.target instanceof Element ? e.target : null;
    if (this.pinned || (t && this.peekEls().some((el) => el.contains(t)))) this.cancelHide();
    else this.scheduleHide();
  }

  /** An edge has something to show: the bars and the status bar always, a side only with a tucked panel. */
  private canPeek(edge: Edge): boolean {
    if (edge === 'top' || edge === 'bottom') return true;
    return !!this.app.querySelector(`.focus-tucked[data-focus-edge="${edge}"]`);
  }

  private peek(edges: readonly Edge[], pinned = false) {
    this.cancelHide();
    this.pinned = pinned;
    this.peeks = new Set(edges);
    for (const x of EDGES) this.app.classList.toggle(`peek-${x}`, this.peeks.has(x));
    // What the revealed parts cover: the panels stay between the bars, the corner's buttons beside them.
    const h = (id: string) => document.getElementById(id)?.getBoundingClientRect().height || 0;
    const st = this.peeks.has('bottom') ? h('statusbar') : 0;
    this.setVar('--focus-st-h', st);
    this.setVar('--focus-bt-h', this.peeks.has('bottom') ? st + h('sidebar') : 0);
    this.place();
    if (this.barsBtn) this.barsBtn.setAttribute('aria-pressed', String(this.peeks.size > 1));
  }

  private hidePeek() {
    this.cancelHide();
    this.pinned = false;
    this.peeks.clear();
    for (const x of EDGES) this.app.classList.remove(`peek-${x}`);
    for (const v of ['--focus-st-h', '--focus-bt-h', '--focus-tb-h']) this.app.style.removeProperty(v);
    if (this.on) this.place();
    if (this.barsBtn) this.barsBtn.setAttribute('aria-pressed', 'false');
  }

  private setVar(name: string, px: number) {
    this.app.style.setProperty(name, `${Math.round(px)}px`);
  }

  private scheduleHide() {
    if (this.hideTimer || this.pinned || this.peekHasFocus()) return;
    this.hideTimer = window.setTimeout(() => {
      this.hideTimer = 0;
      if (!this.peekHasFocus()) this.hidePeek();
    }, PEEK_HIDE_MS);
  }

  private cancelHide() {
    clearTimeout(this.hideTimer);
    this.hideTimer = 0;
  }

  /** What the shown edges reveal. */
  private peekEls(): HTMLElement[] {
    const out: HTMLElement[] = [];
    const add = (id: string) => {
      const el = document.getElementById(id);
      if (el) out.push(el);
    };
    if (this.peeks.has('top')) add('toolbar');
    if (this.peeks.has('bottom')) {
      add('statusbar');
      add('sidebar');
    }
    for (const p of Array.from(this.app.querySelectorAll<HTMLElement>('.focus-tucked'))) {
      if (this.peeks.has(p.dataset.focusEdge as Edge)) out.push(p);
    }
    return out;
  }

  private peekHasFocus(): boolean {
    const a = document.activeElement;
    return !!a && this.peeks.size > 0 && this.peekEls().some((el) => el.contains(a));
  }

  /** A revealed bar keeps showing while the keyboard is in it; leaving it hides it after a while. */
  private keepIfFocused() {
    if (!this.peeks.size) return;
    if (this.peekHasFocus()) this.cancelHide();
    else this.scheduleHide();
  }

  // ------------------------------------------------------------------ the corner's buttons

  private ensureFloat() {
    if (this.float) return;
    const f = document.createElement('div');
    f.className = 'focus-float';
    f.setAttribute('role', 'group');
    f.setAttribute('aria-label', 'Režim soustředění');
    f.hidden = true;
    const btn = (cls: string, text: string, title: string, iconName?: string) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `btn ${cls}`;
      b.textContent = text;
      b.title = title;
      if (iconName) b.dataset.icon = iconName;
      // The caret stays in the script (a click on a button would take it).
      b.addEventListener('pointerdown', (e) => e.preventDefault());
      f.append(b);
      return b;
    };
    this.kwBtn = btn('focus-kw', 'Jen piš dál', 'Jen piš dál – skrýt a zamknout dřívější text (také v paletě Ctrl+K)', 'lock');
    this.kwBtn.setAttribute('aria-pressed', 'false');
    this.kwBtn.addEventListener('click', () => this.toggleKeepWriting());
    this.barsBtn = btn('focus-bars', 'Lišty', 'Ukázat lišty a panely (myší: okraj okna)', 'sidebar');
    this.barsBtn.setAttribute('aria-pressed', 'false');
    this.barsBtn.addEventListener('click', () => {
      if (this.peeks.size > 1) this.hidePeek();
      else this.peek(EDGES.filter((x) => this.canPeek(x)), true);
    });
    const exit = btn('focus-exit', 'Ukončit', `Ukončit režim soustředění (Esc / ${FOCUS_KEY})`, 'x');
    exit.setAttribute('aria-keyshortcuts', 'Escape');
    exit.addEventListener('click', () => this.exit());
    this.app.append(f);
    applyIcons(f);
    this.float = f;
  }

  private syncButtons() {
    this.button?.setAttribute('aria-pressed', String(this.on));
    const kw = this.host.editor.writeLocked;
    this.kwBtn?.setAttribute('aria-pressed', String(kw));
    if (this.kwBtn) this.kwBtn.disabled = !kw && this.host.readOnly();
  }

  // ------------------------------------------------------------------ the full screen (D-167 Q4)

  private async fullscreen(on: boolean) {
    try {
      if (isTauri()) {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        const w = getCurrentWindow();
        if (on) {
          if ((await w.isFullscreen()) || !this.on) return; // already the user's (left as it is), or ended meanwhile
          await w.setFullscreen(true);
          this.ownFullscreen = true;
          if (!this.on) void this.fullscreen(false); // ended while it was switching
        } else {
          this.ownFullscreen = false;
          await w.setFullscreen(false);
        }
        return;
      }
      if (on) {
        if (document.fullscreenElement || !document.documentElement.requestFullscreen) return;
        await document.documentElement.requestFullscreen();
        this.ownFullscreen = true;
        if (!this.on) void this.fullscreen(false); // ended while it was switching
      } else {
        this.ownFullscreen = false;
        if (document.fullscreenElement) await document.exitFullscreen();
      }
    } catch {
      this.ownFullscreen = false;
      if (on) this.host.say('Celou obrazovku se nepodařilo zapnout – režim soustředění běží v okně.');
    }
  }
}
